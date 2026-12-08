use std::collections::{HashMap, HashSet};
use std::sync::RwLock;
use std::time::Instant;

use crate::engine::file_store::find_unicode_safe_char_range;
use crate::protocol::{ContentSearchMatch, ContentSearchParams, ContentSearchResult, ContentStats};

#[derive(Debug, Clone)]
struct ChunkRecord {
    doc_id: String,
    path: String,
    chunk_index: usize,
    text: String,
    token_count: usize,
}

#[derive(Debug, Default)]
struct ContentIndexInner {
    chunks: Vec<Option<ChunkRecord>>,
    free_slots: Vec<usize>,
    doc_chunks: HashMap<String, Vec<usize>>,
    inverted: HashMap<String, Vec<(usize, u16)>>,
    active_chunks: usize,
}

pub struct ContentStore {
    inner: RwLock<ContentIndexInner>,
}

impl Default for ContentStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ContentStore {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(ContentIndexInner::default()),
        }
    }

    pub fn stats(&self) -> ContentStats {
        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        ContentStats {
            total_docs: guard.doc_chunks.len(),
            total_chunks: guard.active_chunks,
            total_terms: guard.inverted.len(),
        }
    }

    /// Replaces all indexed chunks for `doc_id`. Tokenization happens OUTSIDE the write lock.
    pub fn replace_document(&self, doc_id: String, path: String, chunks: Vec<String>) -> usize {
        let prepared: Vec<(ChunkRecord, HashMap<String, u16>)> = chunks
            .into_iter()
            .enumerate()
            .map(|(idx, text)| {
                let tf = tokenize_frequencies(&text);
                let token_count: usize = tf.values().map(|&c| usize::from(c)).sum();
                (
                    ChunkRecord {
                        doc_id: doc_id.clone(),
                        path: path.clone(),
                        chunk_index: idx,
                        text,
                        token_count,
                    },
                    tf,
                )
            })
            .collect();

        let count = prepared.len();
        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());

        // Remove previous chunks for this doc_id if any and return freed slots for reuse.
        if let Some(old_ids) = guard.doc_chunks.remove(&doc_id) {
            let old_set: HashSet<usize> = old_ids.into_iter().collect();
            for &cid in &old_set {
                if cid < guard.chunks.len() && guard.chunks[cid].take().is_some() {
                    guard.active_chunks = guard.active_chunks.saturating_sub(1);
                    guard.free_slots.push(cid);
                }
            }
            guard.inverted.retain(|_, postings| {
                postings.retain(|(cid, _)| !old_set.contains(cid));
                !postings.is_empty()
            });
        }

        let mut new_ids = Vec::with_capacity(count);
        for (rec, tf) in prepared {
            let cid = if let Some(slot) = guard.free_slots.pop() {
                guard.chunks[slot] = Some(rec);
                slot
            } else {
                let slot = guard.chunks.len();
                guard.chunks.push(Some(rec));
                slot
            };
            guard.active_chunks += 1;
            new_ids.push(cid);
            for (term, freq) in tf {
                guard.inverted.entry(term).or_default().push((cid, freq));
            }
        }
        if !new_ids.is_empty() {
            guard.doc_chunks.insert(doc_id, new_ids);
        }
        count
    }

    pub fn search(&self, params: &ContentSearchParams) -> ContentSearchResult {
        let started = Instant::now();
        let query_terms = tokenize_unique(&params.query);
        let limit = params.limit.unwrap_or(20).clamp(1, 100);

        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let total_docs = guard.doc_chunks.len();
        let total_chunks = guard.active_chunks;
        if query_terms.is_empty() || total_chunks == 0 {
            return ContentSearchResult {
                items: Vec::new(),
                total_docs,
                total_chunks,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        let n_docs = (total_chunks as f64).max(1.0);
        let mut scores: HashMap<usize, (f64, Vec<String>)> = HashMap::new();

        for term in &query_terms {
            if let Some(postings) = guard.inverted.get(term) {
                let df = postings.len() as f64;
                let idf = ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln().max(0.1);
                for &(cid, tf) in postings {
                    let Some(Some(chunk)) = guard.chunks.get(cid) else {
                        continue;
                    };
                    if let Some(prefix) = &params.path_prefix
                        && !chunk.path.starts_with(prefix.as_str())
                    {
                        continue;
                    }
                    let k1 = 1.2f64;
                    let tf_f = f64::from(tf);
                    let dl_norm = (chunk.token_count.max(1) as f64) / 120.0;
                    let bm25 = idf * (tf_f * (k1 + 1.0)) / (tf_f + k1 * (0.25 + 0.75 * dl_norm));
                    let entry = scores.entry(cid).or_insert_with(|| (0.0, Vec::new()));
                    entry.0 += bm25;
                    entry.1.push(term.clone());
                }
            }
        }

        let mut ranked: Vec<(usize, f64, Vec<String>)> = scores
            .into_iter()
            .map(|(cid, (mut sc, terms))| {
                // Boost chunks matching more distinct query terms.
                let coverage = terms.len() as f64 / query_terms.len() as f64;
                sc *= 1.0 + coverage;
                (cid, sc, terms)
            })
            .collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        ranked.truncate(limit);

        let items = ranked
            .into_iter()
            .filter_map(|(cid, score, matched_terms)| {
                let chunk = guard.chunks.get(cid)?.as_ref()?;
                let snippet = extract_snippet(&chunk.text, &matched_terms, 180);
                Some(ContentSearchMatch {
                    doc_id: chunk.doc_id.clone(),
                    path: chunk.path.clone(),
                    chunk_index: chunk.chunk_index,
                    score,
                    snippet,
                    matched_terms,
                })
            })
            .collect();

        ContentSearchResult {
            items,
            total_docs,
            total_chunks,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        }
    }
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

fn tokenize_frequencies(text: &str) -> HashMap<String, u16> {
    let mut tf: HashMap<String, u16> = HashMap::new();
    let mut ascii_buf = String::new();
    let mut prev_cjk: Option<char> = None;

    let flush_ascii = |buf: &mut String, map: &mut HashMap<String, u16>| {
        if buf.len() >= 2 {
            let key = std::mem::take(buf);
            let e = map.entry(key).or_insert(0);
            *e = e.saturating_add(1);
        } else {
            buf.clear();
        }
    };

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            prev_cjk = None;
            ascii_buf.push(ch.to_ascii_lowercase());
        } else if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut tf);
            let mut single = String::with_capacity(4);
            single.push(ch);
            let e = tf.entry(single).or_insert(0);
            *e = e.saturating_add(1);
            if let Some(prev) = prev_cjk {
                let mut bigram = String::with_capacity(8);
                bigram.push(prev);
                bigram.push(ch);
                let b = tf.entry(bigram).or_insert(0);
                *b = b.saturating_add(1);
            }
            prev_cjk = Some(ch);
        } else {
            flush_ascii(&mut ascii_buf, &mut tf);
            prev_cjk = None;
        }
    }
    flush_ascii(&mut ascii_buf, &mut tf);
    tf
}

fn tokenize_unique(query: &str) -> Vec<String> {
    let mut keys: Vec<String> = tokenize_frequencies(query).into_keys().collect();
    keys.sort();
    keys
}

fn extract_snippet(text: &str, matched_terms: &[String], max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.trim().to_string();
    }
    let mut best_char_pos = 0usize;
    for term in matched_terms {
        if let Some([start_char, _]) = find_unicode_safe_char_range(text, term.as_str()) {
            best_char_pos = start_char.min(chars.len());
            break;
        }
    }
    let start = best_char_pos.min(chars.len()).saturating_sub(max_chars / 3);
    let end = (start + max_chars).min(chars.len());
    let mut snippet: String = chars[start..end].iter().collect();
    snippet = snippet.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        snippet.insert(0, '…');
    }
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_store_indexes_english_and_cjk_chunks() {
        let store = ContentStore::new();
        store.replace_document(
            "doc-1".into(),
            "/tmp/arch.md".into(),
            vec![
                "Tuff helper daemon runs out-of-process with Unix Domain Sockets.".into(),
                "支持中文全文检索与架构设计文档。".into(),
            ],
        );

        let en = store.search(&ContentSearchParams {
            query: "unix domain sockets".into(),
            limit: Some(5),
            path_prefix: None,
        });
        assert_eq!(en.items.len(), 1);
        assert_eq!(en.items[0].chunk_index, 0);

        let zh = store.search(&ContentSearchParams {
            query: "全文检索".into(),
            limit: Some(5),
            path_prefix: None,
        });
        assert_eq!(zh.items.len(), 1);
        assert_eq!(zh.items[0].chunk_index, 1);
    }

    #[test]
    fn extract_snippet_handles_case_expanding_unicode_without_panicking() {
        let text = format!("{} needle target phrase", "İ".repeat(220));
        let snippet = extract_snippet(&text, &["needle".to_string()], 80);
        assert!(snippet.contains("needle"));
    }

    #[test]
    fn replace_document_reuses_freed_chunk_slots_without_unbounded_growth() {
        let store = ContentStore::new();
        for i in 0..50usize {
            store.replace_document(
                "doc-churn".into(),
                "/tmp/churn.txt".into(),
                vec![format!("revision {i} alpha"), format!("revision {i} beta")],
            );
        }
        let guard = store.inner.read().unwrap();
        assert_eq!(guard.active_chunks, 2);
        assert_eq!(
            guard.chunks.len(),
            2,
            "chunk backing vector must reuse freed slots across re-ingestions"
        );
    }
}
