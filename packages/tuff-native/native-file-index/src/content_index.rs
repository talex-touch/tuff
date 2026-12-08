use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fs;
use std::path::Path;
use std::time::Instant;

use crate::fzf::merge_ranges_tuples;
use crate::snapshot::{crc32_ieee, crc32_update, write_atomic_durable};
use crate::top_k::find_ci_utf16_range;

pub const CONTENT_SNAPSHOT_MAGIC: &[u8; 8] = b"TUFFCNT1";
const CONTENT_SNAPSHOT_HEADER_LEN: usize = 20;
const MAX_TOKEN_BYTES: usize = 64;
const MAX_TOKENS_PER_CHUNK: usize = 4096;
const MAX_PREFIX_TERMS_EXPANDED: usize = 64;

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ContentChunkInput {
    pub doc_id: String,
    pub chunk_index: u32,
    pub source_type: String,
    pub title: String,
    pub text: String,
    pub mtime_sec: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ContentSearchOptions {
    pub limit: usize,
    pub source_type: Option<String>,
    pub dedupe_by_doc_id: bool,
    pub prefix_match: bool,
    pub snippet_max_chars: usize,
}

impl Default for ContentSearchOptions {
    fn default() -> Self {
        Self {
            limit: 20,
            source_type: None,
            dedupe_by_doc_id: true,
            prefix_match: true,
            snippet_max_chars: 160,
        }
    }
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ContentSearchHit {
    pub doc_id: String,
    pub chunk_index: u32,
    pub source_type: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
    pub mtime_sec: u32,
    pub matched_ranges: Vec<Vec<u32>>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ContentSearchOutcome {
    pub items: Vec<ContentSearchHit>,
    pub total_docs: usize,
    pub total_chunks: usize,
    pub evaluated_chunks: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ContentIndexStats {
    pub doc_count: usize,
    pub chunk_count: usize,
    pub term_count: usize,
    pub memory_bytes: usize,
}

#[derive(Debug, Clone)]
struct ChunkRecord {
    doc_id: String,
    chunk_index: u32,
    source_type: String,
    title: String,
    text: String,
    mtime_sec: u32,
    token_len: u32,
    deleted: bool,
}

#[derive(Debug, Clone, Copy)]
struct Posting {
    chunk_id: u32,
    tf: u16,
}

#[derive(Clone, Copy)]
struct ScoredChunk {
    chunk_id: u32,
    score: f64,
    mtime_sec: u32,
}

impl PartialEq for ScoredChunk {
    fn eq(&self, other: &Self) -> bool {
        self.score.total_cmp(&other.score) == Ordering::Equal && self.chunk_id == other.chunk_id
    }
}

impl Eq for ScoredChunk {}

impl PartialOrd for ScoredChunk {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ScoredChunk {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| other.mtime_sec.cmp(&self.mtime_sec))
            .then_with(|| self.chunk_id.cmp(&other.chunk_id))
    }
}

#[inline]
fn is_cjk_char(ch: char) -> bool {
    let cp = ch as u32;
    (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x3040..=0x30FF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
}

/// Tokenizes mixed Latin/code identifiers (with camelCase splitting) and CJK text
/// (emitting both unigrams and adjacent bigrams for precision CJK search).
pub fn tokenize_content(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut word = String::new();
    let mut prev_cjk: Option<char> = None;

    let flush_word = |w: &mut String, out: &mut Vec<String>| {
        if w.is_empty() || out.len() >= MAX_TOKENS_PER_CHUNK {
            w.clear();
            return;
        }
        let lower_full = w.to_lowercase();
        if lower_full.len() <= MAX_TOKEN_BYTES {
            out.push(lower_full);
        }
        // Emit camelCase sub-tokens for ASCII identifiers like `SearchEngine` -> `search`, `engine`.
        if w.is_ascii() && w.len() >= 4 {
            let bytes = w.as_bytes();
            let mut seg_start = 0usize;
            let mut has_split = false;
            for i in 1..bytes.len() {
                let split = bytes[i - 1].is_ascii_lowercase() && bytes[i].is_ascii_uppercase();
                if split {
                    has_split = true;
                    if i > seg_start && out.len() < MAX_TOKENS_PER_CHUNK {
                        out.push(w[seg_start..i].to_ascii_lowercase());
                    }
                    seg_start = i;
                }
            }
            if has_split && seg_start < bytes.len() && out.len() < MAX_TOKENS_PER_CHUNK {
                out.push(w[seg_start..].to_ascii_lowercase());
            }
        }
        w.clear();
    };

    for ch in text.chars() {
        if tokens.len() >= MAX_TOKENS_PER_CHUNK {
            break;
        }
        if is_cjk_char(ch) {
            flush_word(&mut word, &mut tokens);
            if tokens.len() < MAX_TOKENS_PER_CHUNK {
                tokens.push(ch.to_string());
            }
            if let Some(prev) = prev_cjk
                && tokens.len() < MAX_TOKENS_PER_CHUNK
            {
                let mut bi = String::with_capacity(8);
                bi.push(prev);
                bi.push(ch);
                tokens.push(bi);
            }
            prev_cjk = Some(ch);
        } else if ch.is_alphanumeric() {
            prev_cjk = None;
            if word.len() < MAX_TOKEN_BYTES {
                word.push(ch);
            }
        } else {
            prev_cjk = None;
            flush_word(&mut word, &mut tokens);
        }
    }
    flush_word(&mut word, &mut tokens);
    tokens
}

fn extract_snippet_and_ranges(
    text: &str,
    query_lower: &str,
    query_tokens: &[String],
    max_chars: usize,
) -> (String, Vec<Vec<u32>>) {
    if text.is_empty() {
        return (String::new(), Vec::new());
    }
    let max_c = max_chars.clamp(40, 512);
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_c {
        let ranges = highlight_snippet_ranges(text, query_lower, query_tokens);
        return (text.to_owned(), ranges);
    }

    // Map each folded byte back to its exact original char index so case-expanding
    // Unicode characters like 'İ' ("i\u{0307}") never misalign or panic on slice bounds.
    let mut lower_text = String::with_capacity(text.len() + 16);
    let mut byte_to_char_idx: Vec<usize> = Vec::with_capacity(text.len() + 16);
    for (orig_ci, &ch) in chars.iter().enumerate() {
        for lc in ch.to_lowercase() {
            let mut enc = [0u8; 4];
            let encoded = lc.encode_utf8(&mut enc);
            lower_text.push_str(encoded);
            for _ in 0..encoded.len() {
                byte_to_char_idx.push(orig_ci);
            }
        }
    }

    let match_byte = lower_text.find(query_lower).or_else(|| {
        query_tokens
            .iter()
            .filter_map(|tok| lower_text.find(tok.as_str()))
            .min()
    });

    let center_char = match_byte
        .and_then(|b| byte_to_char_idx.get(b).copied())
        .unwrap_or(0)
        .min(chars.len());

    let half = max_c / 3;
    let start_c = center_char.saturating_sub(half);
    let end_c = (start_c + max_c).min(chars.len());
    let adjusted_start = end_c.saturating_sub(max_c);

    let mut snippet = String::with_capacity(max_c * 2 + 8);
    if adjusted_start > 0 {
        snippet.push_str("...");
    }
    for &ch in &chars[adjusted_start..end_c] {
        if matches!(ch, '\n' | '\r' | '\t') {
            snippet.push(' ');
        } else {
            snippet.push(ch);
        }
    }
    if end_c < chars.len() {
        snippet.push_str("...");
    }

    let ranges = highlight_snippet_ranges(&snippet, query_lower, query_tokens);
    (snippet, ranges)
}

fn highlight_snippet_ranges(
    snippet: &str,
    query_lower: &str,
    query_tokens: &[String],
) -> Vec<Vec<u32>> {
    if let Some((s, e)) = find_ci_utf16_range(snippet, query_lower) {
        return vec![vec![s, e]];
    }
    let mut spans: Vec<(u32, u32)> = Vec::new();
    for tok in query_tokens {
        if let Some((s, e)) = find_ci_utf16_range(snippet, tok) {
            spans.push((s, e));
        }
    }
    merge_ranges_tuples(&mut spans)
}

/// Lightweight in-memory/snapshot BM25 inverted token + chunk store for extracted
/// text/PDF/code chunks (<10ms query latency).
#[derive(Debug, Default)]
pub struct ContentIndex {
    chunks: Vec<ChunkRecord>,
    postings: HashMap<String, Vec<Posting>>,
    doc_chunks: HashMap<String, Vec<u32>>,
    active_chunks: usize,
    deleted_chunks: usize,
    total_token_len: u64,
}

impl ContentIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.chunks.clear();
        self.postings.clear();
        self.doc_chunks.clear();
        self.active_chunks = 0;
        self.deleted_chunks = 0;
        self.total_token_len = 0;
    }

    pub fn compact_if_needed(&mut self) {
        if self.deleted_chunks == 0 {
            return;
        }
        if self.deleted_chunks < 64 && self.deleted_chunks * 4 < self.chunks.len() {
            return;
        }
        self.compact();
    }

    pub fn compact(&mut self) {
        if self.deleted_chunks == 0 {
            return;
        }
        let mut live_inputs = Vec::with_capacity(self.active_chunks);
        for chunk in self.chunks.drain(..) {
            if !chunk.deleted {
                live_inputs.push(ContentChunkInput {
                    doc_id: chunk.doc_id,
                    chunk_index: chunk.chunk_index,
                    source_type: chunk.source_type,
                    title: chunk.title,
                    text: chunk.text,
                    mtime_sec: chunk.mtime_sec,
                });
            }
        }
        self.postings.clear();
        self.doc_chunks.clear();
        self.active_chunks = 0;
        self.deleted_chunks = 0;
        self.total_token_len = 0;
        self.upsert_chunks(live_inputs);
    }

    pub fn remove_document(&mut self, doc_id: &str) -> usize {
        let Some(ids) = self.doc_chunks.remove(doc_id) else {
            return 0;
        };
        let mut removed = 0usize;
        for cid in ids {
            if let Some(chunk) = self.chunks.get_mut(cid as usize)
                && !chunk.deleted
            {
                chunk.deleted = true;
                chunk.text.clear();
                chunk.text.shrink_to_fit();
                self.active_chunks = self.active_chunks.saturating_sub(1);
                self.deleted_chunks += 1;
                self.total_token_len = self.total_token_len.saturating_sub(chunk.token_len as u64);
                removed += 1;
            }
        }
        self.compact_if_needed();
        removed
    }

    pub fn upsert_document(
        &mut self,
        doc_id: String,
        source_type: String,
        title: String,
        chunks: Vec<String>,
        mtime_sec: u32,
    ) -> usize {
        self.remove_document(&doc_id);
        let inputs: Vec<ContentChunkInput> = chunks
            .into_iter()
            .enumerate()
            .map(|(idx, text)| ContentChunkInput {
                doc_id: doc_id.clone(),
                chunk_index: idx as u32,
                source_type: source_type.clone(),
                title: title.clone(),
                text,
                mtime_sec,
            })
            .collect();
        self.upsert_chunks(inputs)
    }

    pub fn upsert_chunks(&mut self, inputs: Vec<ContentChunkInput>) -> usize {
        for input in inputs {
            if input.doc_id.is_empty() || input.text.trim().is_empty() {
                continue;
            }
            let mut tf_map: HashMap<String, u16> = HashMap::new();
            let title_tokens = tokenize_content(&input.title);
            let body_tokens = tokenize_content(&input.text);
            let token_len = (title_tokens.len() + body_tokens.len()) as u32;
            if token_len == 0 {
                continue;
            }
            for tok in title_tokens {
                let c = tf_map.entry(tok).or_insert(0);
                *c = c.saturating_add(2);
            }
            for tok in body_tokens {
                let c = tf_map.entry(tok).or_insert(0);
                *c = c.saturating_add(1);
            }

            let chunk_id = self.chunks.len() as u32;
            self.doc_chunks
                .entry(input.doc_id.clone())
                .or_default()
                .push(chunk_id);
            self.chunks.push(ChunkRecord {
                doc_id: input.doc_id,
                chunk_index: input.chunk_index,
                source_type: input.source_type,
                title: input.title,
                text: input.text,
                mtime_sec: input.mtime_sec,
                token_len,
                deleted: false,
            });
            self.active_chunks += 1;
            self.total_token_len += token_len as u64;

            for (term, tf) in tf_map {
                self.postings
                    .entry(term)
                    .or_default()
                    .push(Posting { chunk_id, tf });
            }
        }
        self.active_chunks
    }

    pub fn stats(&self) -> ContentIndexStats {
        let mut memory_bytes = std::mem::size_of::<Self>()
            + self.chunks.capacity() * std::mem::size_of::<ChunkRecord>()
            + self.postings.capacity() * (std::mem::size_of::<String>() + 32);
        for c in &self.chunks {
            if !c.deleted {
                memory_bytes += c.doc_id.capacity()
                    + c.source_type.capacity()
                    + c.title.capacity()
                    + c.text.capacity();
            }
        }
        for (term, list) in &self.postings {
            memory_bytes += term.capacity() + list.capacity() * std::mem::size_of::<Posting>();
        }
        ContentIndexStats {
            doc_count: self.doc_chunks.len(),
            chunk_count: self.active_chunks,
            term_count: self.postings.len(),
            memory_bytes,
        }
    }

    pub fn search(&self, query: &str, options: &ContentSearchOptions) -> ContentSearchOutcome {
        let started = Instant::now();
        let trimmed = query.trim();
        if trimmed.is_empty() || options.limit == 0 || self.active_chunks == 0 {
            return ContentSearchOutcome {
                items: Vec::new(),
                total_docs: self.doc_chunks.len(),
                total_chunks: self.active_chunks,
                evaluated_chunks: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        let query_lower = trimmed.to_lowercase();
        let raw_tokens = tokenize_content(trimmed);
        if raw_tokens.is_empty() {
            return ContentSearchOutcome {
                items: Vec::new(),
                total_docs: self.doc_chunks.len(),
                total_chunks: self.active_chunks,
                evaluated_chunks: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        // Deduplicate query tokens while preserving order.
        let mut query_tokens: Vec<String> = Vec::with_capacity(raw_tokens.len());
        for t in raw_tokens {
            if !query_tokens.iter().any(|existing| existing == &t) {
                query_tokens.push(t);
            }
        }

        let n_docs = (self.active_chunks as f64).max(1.0);
        let avg_dl = ((self.total_token_len as f64) / n_docs).max(1.0);
        let k1 = 1.2f64;
        let b = 0.75f64;
        let source_filter = options.source_type.as_deref();

        // Accumulate BM25 score + matched query token count per chunk_id.
        let mut scores: HashMap<u32, (f64, u32)> = HashMap::new();
        let last_idx = query_tokens.len().saturating_sub(1);

        for (ti, tok) in query_tokens.iter().enumerate() {
            let mut matched_terms: Vec<(&[Posting], f64)> = Vec::new();
            if let Some(list) = self.postings.get(tok.as_str()) {
                matched_terms.push((list.as_slice(), 1.0));
            }
            if options.prefix_match
                && ti == last_idx
                && tok.len() >= 3
                && tok.is_ascii()
                && matched_terms.is_empty()
            {
                let mut expanded = 0usize;
                for (term, list) in &self.postings {
                    if term.len() > tok.len() && term.starts_with(tok.as_str()) {
                        matched_terms.push((list.as_slice(), 0.75));
                        expanded += 1;
                        if expanded >= MAX_PREFIX_TERMS_EXPANDED {
                            break;
                        }
                    }
                }
            }

            let mut seen_in_tok: HashMap<u32, f64> = HashMap::new();
            for (list, weight) in matched_terms {
                let df = list.len() as f64;
                let idf = ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln().max(0.1);
                for post in list {
                    let chunk = &self.chunks[post.chunk_id as usize];
                    if chunk.deleted {
                        continue;
                    }
                    if let Some(sf) = source_filter
                        && chunk.source_type != sf
                    {
                        continue;
                    }
                    let tf = post.tf as f64;
                    let dl = (chunk.token_len as f64).max(1.0);
                    let bm25 = idf * (tf * (k1 + 1.0)) / (tf + k1 * (1.0 - b + b * (dl / avg_dl)));
                    let weighted = bm25 * weight;
                    let slot = seen_in_tok.entry(post.chunk_id).or_insert(0.0);
                    if weighted > *slot {
                        *slot = weighted;
                    }
                }
            }

            for (cid, term_score) in seen_in_tok {
                let entry = scores.entry(cid).or_insert((0.0, 0));
                entry.0 += term_score;
                entry.1 += 1;
            }
        }

        let evaluated_chunks = scores.len();
        let limit = options.limit.min(500);
        let token_total = query_tokens.len() as f64;
        let mut heap: BinaryHeap<ScoredChunk> = BinaryHeap::with_capacity(limit + 1);

        if options.dedupe_by_doc_id {
            // Reduce to the single highest-scoring chunk per `doc_id` BEFORE selecting top-K
            // so a multi-chunk document can never crowd out distinct matching documents.
            let mut best_by_doc: HashMap<&str, ScoredChunk> =
                HashMap::with_capacity(scores.len().min(4096));
            for (cid, (raw_bm25, hits)) in scores {
                let chunk = &self.chunks[cid as usize];
                let coverage = (hits as f64) / token_total;
                let mut score = raw_bm25 * (0.55 + 0.45 * coverage);
                if query_tokens.len() >= 2 && chunk.text.to_lowercase().contains(&query_lower) {
                    score *= 1.25;
                }
                let cand = ScoredChunk {
                    chunk_id: cid,
                    score,
                    mtime_sec: chunk.mtime_sec,
                };
                match best_by_doc.get_mut(chunk.doc_id.as_str()) {
                    Some(existing) => {
                        if cand < *existing {
                            *existing = cand;
                        }
                    }
                    None => {
                        best_by_doc.insert(chunk.doc_id.as_str(), cand);
                    }
                }
            }
            for cand in best_by_doc.into_values() {
                if heap.len() < limit {
                    heap.push(cand);
                } else if let Some(mut worst) = heap.peek_mut()
                    && cand < *worst
                {
                    *worst = cand;
                }
            }
        } else {
            for (cid, (raw_bm25, hits)) in scores {
                let chunk = &self.chunks[cid as usize];
                let coverage = (hits as f64) / token_total;
                let mut score = raw_bm25 * (0.55 + 0.45 * coverage);
                if query_tokens.len() >= 2 && chunk.text.to_lowercase().contains(&query_lower) {
                    score *= 1.25;
                }
                let cand = ScoredChunk {
                    chunk_id: cid,
                    score,
                    mtime_sec: chunk.mtime_sec,
                };
                if heap.len() < limit {
                    heap.push(cand);
                } else if let Some(mut worst) = heap.peek_mut()
                    && cand < *worst
                {
                    *worst = cand;
                }
            }
        }

        let sorted = heap.into_sorted_vec();
        let mut items = Vec::with_capacity(limit.min(sorted.len()));

        for cand in sorted {
            let chunk = &self.chunks[cand.chunk_id as usize];
            let (snippet, matched_ranges) = extract_snippet_and_ranges(
                &chunk.text,
                &query_lower,
                &query_tokens,
                options.snippet_max_chars,
            );
            items.push(ContentSearchHit {
                doc_id: chunk.doc_id.clone(),
                chunk_index: chunk.chunk_index,
                source_type: chunk.source_type.clone(),
                title: chunk.title.clone(),
                snippet,
                score: cand.score,
                mtime_sec: chunk.mtime_sec,
                matched_ranges,
            });
            if items.len() >= limit {
                break;
            }
        }

        ContentSearchOutcome {
            items,
            total_docs: self.doc_chunks.len(),
            total_chunks: self.active_chunks,
            evaluated_chunks,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        }
    }

    pub fn encode_snapshot_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(CONTENT_SNAPSHOT_HEADER_LEN + self.active_chunks * 256);
        out.resize(CONTENT_SNAPSHOT_HEADER_LEN, 0);

        let mut written = 0u32;
        for chunk in &self.chunks {
            if chunk.deleted {
                continue;
            }
            written += 1;
            write_str(&mut out, &chunk.doc_id);
            out.extend_from_slice(&chunk.chunk_index.to_le_bytes());
            write_str(&mut out, &chunk.source_type);
            write_str(&mut out, &chunk.title);
            write_str(&mut out, &chunk.text);
            out.extend_from_slice(&chunk.mtime_sec.to_le_bytes());
        }

        out[0..8].copy_from_slice(CONTENT_SNAPSHOT_MAGIC);
        out[8..12].copy_from_slice(&1u32.to_le_bytes());
        out[12..16].copy_from_slice(&written.to_le_bytes());
        let crc = crc32_update(crc32_ieee(&out[0..16]), &out[CONTENT_SNAPSHOT_HEADER_LEN..]);
        out[16..20].copy_from_slice(&crc.to_le_bytes());
        out
    }

    pub fn save_snapshot(&self, path: &Path) -> Result<usize, String> {
        let out = self.encode_snapshot_bytes();
        write_atomic_durable(path, &out)?;
        Ok(out.len())
    }

    pub fn load_snapshot(&mut self, path: &Path) -> Result<ContentIndexStats, String> {
        let raw = fs::read(path).map_err(|e| e.to_string())?;
        if raw.len() < CONTENT_SNAPSHOT_HEADER_LEN || &raw[0..8] != CONTENT_SNAPSHOT_MAGIC {
            return Err("Invalid TUFFCNT1 content index snapshot header".to_string());
        }
        let version = u32::from_le_bytes(raw[8..12].try_into().unwrap());
        if version != 1 {
            return Err(format!("Unsupported TUFFCNT1 version: {version}"));
        }
        let stored_crc = u32::from_le_bytes(raw[16..20].try_into().unwrap());
        let computed_crc =
            crc32_update(crc32_ieee(&raw[0..16]), &raw[CONTENT_SNAPSHOT_HEADER_LEN..]);
        if stored_crc != computed_crc {
            return Err("TUFFCNT1 snapshot CRC32 checksum mismatch".to_string());
        }
        let count = u32::from_le_bytes(raw[12..16].try_into().unwrap()) as usize;
        if count > 2_000_000 {
            return Err("TUFFCNT1 chunk count exceeds safe limit".to_string());
        }
        // Validate minimum encoded chunk size (4 length-prefixed strings + 2 u32s = 24 bytes) before allocation.
        let remaining = raw.len().saturating_sub(CONTENT_SNAPSHOT_HEADER_LEN);
        let min_payload_bytes = count
            .checked_mul(24)
            .ok_or_else(|| "TUFFCNT1 payload size overflow".to_string())?;
        if min_payload_bytes > remaining {
            return Err("TUFFCNT1 header count exceeds remaining file size".to_string());
        }

        let mut cursor = CONTENT_SNAPSHOT_HEADER_LEN;
        let mut inputs = Vec::new();
        inputs
            .try_reserve(count)
            .map_err(|e| format!("TUFFCNT1 allocation failed: {e}"))?;
        for _ in 0..count {
            let doc_id = read_str(&raw, &mut cursor)?;
            let chunk_index = read_u32(&raw, &mut cursor)?;
            let source_type = read_str(&raw, &mut cursor)?;
            let title = read_str(&raw, &mut cursor)?;
            let text = read_str(&raw, &mut cursor)?;
            let mtime_sec = read_u32(&raw, &mut cursor)?;
            inputs.push(ContentChunkInput {
                doc_id,
                chunk_index,
                source_type,
                title,
                text,
                mtime_sec,
            });
        }

        let mut next = ContentIndex::new();
        next.upsert_chunks(inputs);
        *self = next;
        Ok(self.stats())
    }
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    out.extend_from_slice(&(b.len() as u32).to_le_bytes());
    out.extend_from_slice(b);
}

fn read_u32(raw: &[u8], cursor: &mut usize) -> Result<u32, String> {
    let s = raw
        .get(*cursor..*cursor + 4)
        .ok_or_else(|| "Unexpected EOF reading TUFFCNT1 u32".to_string())?;
    *cursor += 4;
    Ok(u32::from_le_bytes(s.try_into().unwrap()))
}

fn read_str(raw: &[u8], cursor: &mut usize) -> Result<String, String> {
    let len = read_u32(raw, cursor)? as usize;
    let end = cursor
        .checked_add(len)
        .ok_or_else(|| "TUFFCNT1 string length overflow".to_string())?;
    let bytes = raw
        .get(*cursor..end)
        .ok_or_else(|| "Unexpected EOF reading TUFFCNT1 string".to_string())?;
    *cursor = end;
    String::from_utf8(bytes.to_vec()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_code_and_cjk_chunks_ranks_bm25_extracts_snippets_and_persists() {
        let mut idx = ContentIndex::new();
        idx.upsert_document(
            "/docs/arch.md".into(),
            "markdown".into(),
            "SearchEngine Architecture".into(),
            vec![
                "The Rust SearchEngine uses an in-memory arena and SIMD cosine recall.".into(),
                "Delta WAL framing guarantees sub-2ms incremental persistence.".into(),
            ],
            1000,
        );
        idx.upsert_document(
            "/docs/cn.pdf".into(),
            "pdf".into(),
            "重庆架构说明".into(),
            vec!["本文档介绍混合搜索引擎与本地向量召回架构设计。".into()],
            2000,
        );

        let opts = ContentSearchOptions::default();
        let r1 = idx.search("SIMD cosine", &opts);
        assert_eq!(r1.items.len(), 1);
        assert_eq!(r1.items[0].doc_id, "/docs/arch.md");
        assert!(r1.items[0].snippet.contains("SIMD cosine"));

        let r2 = idx.search("向量召回", &opts);
        assert_eq!(r2.items.len(), 1);
        assert_eq!(r2.items[0].doc_id, "/docs/cn.pdf");

        let r3 = idx.search("architect", &opts);
        assert_eq!(r3.items.len(), 1);
        assert_eq!(r3.items[0].doc_id, "/docs/arch.md");

        let snap = std::env::temp_dir().join(format!("tuffcnt1-test-{}.bin", std::process::id()));
        idx.save_snapshot(&snap).unwrap();
        let mut loaded = ContentIndex::new();
        loaded.load_snapshot(&snap).unwrap();
        assert_eq!(loaded.stats().doc_count, 2);
        assert_eq!(loaded.stats().chunk_count, 3);
        let r4 = loaded.search("Delta WAL", &opts);
        assert_eq!(r4.items.len(), 1);
        assert_eq!(r4.items[0].chunk_index, 1);

        let _ = fs::remove_file(&snap);
    }

    #[test]
    fn snippet_handles_case_expanding_unicode_and_repeated_reingest_compacts() {
        let mut idx = ContentIndex::new();
        let expanding = format!("{} needle_token trailing text", "İ".repeat(220));
        idx.upsert_document(
            "/docs/turkish.txt".into(),
            "text".into(),
            "Turkish".into(),
            vec![expanding],
            100,
        );
        let res = idx.search("needle_token", &ContentSearchOptions::default());
        assert_eq!(res.items.len(), 1);
        assert!(res.items[0].snippet.contains("needle_token"));
        assert!(!res.items[0].matched_ranges.is_empty());

        for i in 0..100u32 {
            idx.upsert_document(
                "/docs/churn.txt".into(),
                "text".into(),
                "Churn".into(),
                vec![format!("version_{i} payload body")],
                100 + i,
            );
        }
        assert!(
            idx.chunks.len() < 70,
            "expected tombstone compaction to bound chunk slots (got {})",
            idx.chunks.len()
        );
        assert_eq!(idx.stats().chunk_count, 2);
    }

    #[test]
    fn rejects_crafted_content_snapshot_header_with_inflated_count_without_allocating() {
        let bad = std::env::temp_dir().join(format!(
            "tuffcnt1-inflated-header-{}.bin",
            std::process::id()
        ));
        let mut header = vec![0u8; CONTENT_SNAPSHOT_HEADER_LEN];
        header[0..8].copy_from_slice(CONTENT_SNAPSHOT_MAGIC);
        header[8..12].copy_from_slice(&1u32.to_le_bytes());
        header[12..16].copy_from_slice(&1_500_000u32.to_le_bytes());
        let crc = crc32_ieee(&header[0..16]);
        header[16..20].copy_from_slice(&crc.to_le_bytes());
        fs::write(&bad, &header).unwrap();

        let mut idx = ContentIndex::new();
        let err = idx.load_snapshot(&bad).unwrap_err();
        assert!(err.contains("remaining file size"));
        let _ = fs::remove_file(&bad);
    }

    #[test]
    fn dedupe_by_doc_id_never_crowds_out_second_document_and_handles_high_limit() {
        let mut idx = ContentIndex::new();
        // Doc A has 12 chunks all strongly matching "rust".
        let doc_a_chunks: Vec<String> = (0..12)
            .map(|i| format!("rust rust rust engine architecture chunk {i}"))
            .collect();
        idx.upsert_document(
            "/docs/a.md".into(),
            "file".into(),
            "Doc A".into(),
            doc_a_chunks,
            100,
        );
        // Doc B has 1 chunk matching "rust".
        idx.upsert_document(
            "/docs/b.md".into(),
            "file".into(),
            "Doc B".into(),
            vec!["notes about rust indexing".into()],
            90,
        );

        let res = idx.search(
            "rust",
            &ContentSearchOptions {
                limit: 2,
                source_type: Some("file".into()),
                dedupe_by_doc_id: true,
                prefix_match: true,
                ..Default::default()
            },
        );
        assert_eq!(res.items.len(), 2);
        assert_eq!(res.items[0].doc_id, "/docs/a.md");
        assert_eq!(res.items[1].doc_id, "/docs/b.md");

        let res_high = idx.search(
            "rust",
            &ContentSearchOptions {
                limit: 500,
                source_type: Some("file".into()),
                dedupe_by_doc_id: true,
                prefix_match: true,
                ..Default::default()
            },
        );
        assert_eq!(res_high.items.len(), 2);
    }
}
