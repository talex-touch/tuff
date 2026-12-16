use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::time::Instant;

use crate::arena::{ArenaState, HotRecord};
use crate::cjk_pinyin::compute_pinyin_match_spans;
use crate::fzf::{
    FzfScratch, find_ascii_ci, merge_ranges_tuples, score_fzf_subsequence, score_typo_unicode,
    typo_budget_for_len,
};

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct NativeSearchMatchItem {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub is_dir: bool,
    pub mtime_sec: u32,
    pub mtime_ms: f64,
    pub score: f64,
    pub match_kind: String,
    pub matched_ranges: Vec<Vec<u32>>,
    pub size: Option<f64>,
    pub ctime_ms: Option<f64>,
    pub verified: bool,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct NativeSearchOutcome {
    pub items: Vec<NativeSearchMatchItem>,
    pub total_indexed: usize,
    pub bitmap_rejected: usize,
    pub evaluated_candidates: usize,
    pub duration_ms: f64,
    pub stale_paths: Vec<String>,
    #[cfg_attr(feature = "serde", serde(default))]
    pub cancelled: bool,
}

#[derive(Clone, Copy)]
pub(crate) struct HeapCandidate {
    pub idx: u32,
    pub score: f64,
    pub mtime_sec: u32,
    pub name_len: u16,
    pub match_kind: &'static str,
}

impl PartialEq for HeapCandidate {
    fn eq(&self, other: &Self) -> bool {
        self.score.total_cmp(&other.score) == Ordering::Equal
            && self.mtime_sec == other.mtime_sec
            && self.name_len == other.name_len
            && self.idx == other.idx
    }
}

impl Eq for HeapCandidate {}

impl PartialOrd for HeapCandidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapCandidate {
    fn cmp(&self, other: &Self) -> Ordering {
        // Inverted ordering: worst surviving item compares `Greater` so `BinaryHeap::peek()` is worst.
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| other.mtime_sec.cmp(&self.mtime_sec))
            .then_with(|| self.name_len.cmp(&other.name_len))
            .then_with(|| self.idx.cmp(&other.idx))
    }
}

#[inline]
pub(crate) fn push_top_k(heap: &mut BinaryHeap<HeapCandidate>, limit: usize, item: HeapCandidate) {
    if limit == 0 {
        return;
    }
    if heap.len() < limit {
        heap.push(item);
    } else if let Some(mut worst) = heap.peek_mut()
        && item < *worst
    {
        *worst = item;
    }
}

/// Returns the score floor required for `rec` to enter `heap`, or `None` if `rec` cannot
/// beat the current `limit`-th item even with a perfect `1.0` exact match score.
#[inline]
pub(crate) fn heap_min_needed_score(
    heap: &BinaryHeap<HeapCandidate>,
    limit: usize,
    rec: &HotRecord,
    idx: u32,
) -> Option<f64> {
    if heap.len() < limit {
        return Some(0.0);
    }
    let Some(w) = heap.peek() else {
        return Some(0.0);
    };
    if w.score >= 1.0
        && (rec.mtime_sec < w.mtime_sec
            || (rec.mtime_sec == w.mtime_sec
                && (rec.name_len > w.name_len || (rec.name_len == w.name_len && idx >= w.idx))))
    {
        return None;
    }
    Some(w.score)
}

#[inline]
pub fn utf16_len(s: &str) -> u32 {
    if s.is_ascii() {
        return s.len() as u32;
    }
    s.chars().map(|c| c.len_utf16() as u32).sum()
}

/// Unicode-safe case-insensitive substring highlight mapper.
/// NEVER slices `text` using byte offsets computed against `text.to_lowercase()` —
/// maps every byte of the folded string back to its original character's UTF-16 span
/// so case-fold length-changing characters like `'İ'` (`"i\u{0307}"`) never panic or misalign.
pub fn find_ci_utf16_range(text: &str, needle_lower: &str) -> Option<(u32, u32)> {
    if needle_lower.is_empty() || text.is_empty() {
        return None;
    }
    if text.is_ascii() && needle_lower.is_ascii() {
        let pos = find_ascii_ci(text.as_bytes(), needle_lower.as_bytes())?;
        return Some((pos as u32, (pos + needle_lower.len()) as u32));
    }

    let mut lower_buf = String::with_capacity(text.len() + 8);
    let mut byte_to_u16: Vec<(u32, u32)> = Vec::with_capacity(text.len() + 8);
    let mut u16_pos = 0u32;

    for ch in text.chars() {
        let u_len = ch.len_utf16() as u32;
        let orig_span = (u16_pos, u16_pos + u_len);
        for lc in ch.to_lowercase() {
            let mut enc = [0u8; 4];
            let encoded = lc.encode_utf8(&mut enc);
            lower_buf.push_str(encoded);
            for _ in 0..encoded.len() {
                byte_to_u16.push(orig_span);
            }
        }
        u16_pos += u_len;
    }

    let b_start = lower_buf.find(needle_lower)?;
    let b_end = b_start + needle_lower.len();
    if b_start >= byte_to_u16.len() || b_end == 0 || b_end > byte_to_u16.len() {
        return None;
    }
    Some((byte_to_u16[b_start].0, byte_to_u16[b_end - 1].1))
}

/// Unicode-safe case-insensitive prefix highlight length in UTF-16 code units.
pub fn prefix_ci_utf16_len(text: &str, prefix_lower: &str) -> u32 {
    if prefix_lower.is_empty() || text.is_empty() {
        return 0;
    }
    if text.is_ascii() && prefix_lower.is_ascii() {
        return prefix_lower.len().min(text.len()) as u32;
    }
    if let Some((0, end)) = find_ci_utf16_range(text, prefix_lower) {
        return end;
    }
    // Fallback: advance original chars while their folded byte lengths cover `prefix_lower.len()`.
    let mut folded_bytes = 0usize;
    let mut u16_pos = 0u32;
    for ch in text.chars() {
        let u_len = ch.len_utf16() as u32;
        for lc in ch.to_lowercase() {
            folded_bytes += lc.len_utf8();
        }
        u16_pos += u_len;
        if folded_bytes >= prefix_lower.len() {
            break;
        }
    }
    u16_pos
}

pub(crate) fn compute_match_ranges(
    name: &str,
    has_pinyin: bool,
    match_kind: &'static str,
    q_lower: &str,
    q_chars: &[char],
    scratch: &mut FzfScratch,
) -> Vec<Vec<u32>> {
    match match_kind {
        "exact" => {
            let name_u16_len = utf16_len(name);
            if name_u16_len > 0 {
                vec![vec![0, name_u16_len]]
            } else {
                Vec::new()
            }
        }
        "prefix" => {
            let hl_len = prefix_ci_utf16_len(name, q_lower);
            if hl_len > 0 {
                vec![vec![0, hl_len]]
            } else {
                Vec::new()
            }
        }
        "substring" => find_ci_utf16_range(name, q_lower)
            .map(|(s, e)| vec![vec![s, e]])
            .unwrap_or_default(),
        "pinyin" => compute_pinyin_match_spans(name, q_lower),
        "fuzzy" => {
            let owned_chars: Vec<char>;
            let chars_slice = if !q_chars.is_empty() {
                q_chars
            } else {
                owned_chars = q_lower.chars().collect();
                &owned_chars
            };
            score_fzf_subsequence(name, chars_slice, q_lower, true, scratch)
                .map(|(_, ranges)| ranges)
                .unwrap_or_default()
        }
        "multi_token" => {
            let mut spans: Vec<(u32, u32)> = Vec::new();
            for tok in q_lower.split_whitespace() {
                if let Some((s, e)) = find_ci_utf16_range(name, tok) {
                    spans.push((s, e));
                    continue;
                }
                if has_pinyin && tok.is_ascii() {
                    let py_ranges = compute_pinyin_match_spans(name, tok);
                    if !py_ranges.is_empty() {
                        for r in py_ranges {
                            if r.len() == 2 {
                                spans.push((r[0], r[1]));
                            }
                        }
                        continue;
                    }
                }
                let tok_chars: Vec<char> = tok.chars().collect();
                if let Some((_, fzf_ranges)) =
                    score_fzf_subsequence(name, &tok_chars, tok, true, scratch)
                {
                    for r in fzf_ranges {
                        if r.len() == 2 {
                            spans.push((r[0], r[1]));
                        }
                    }
                }
            }
            merge_ranges_tuples(&mut spans)
        }
        "typo" => {
            let chars_vec: Vec<char> = if !q_chars.is_empty() {
                q_chars.to_vec()
            } else {
                q_lower.chars().collect()
            };
            let max_dist = typo_budget_for_len(chars_vec.len());
            score_typo_unicode(name, &chars_vec, max_dist, true)
                .map(|(_, ranges)| ranges)
                .unwrap_or_default()
        }
        "path" => {
            if let Some((_, tail)) = q_lower.rsplit_once(['/', '\\'])
                && !tail.is_empty()
            {
                if let Some((s, e)) = find_ci_utf16_range(name, tail) {
                    return vec![vec![s, e]];
                }
                let tail_chars: Vec<char> = tail.chars().collect();
                if let Some((_, ranges)) =
                    score_fzf_subsequence(name, &tail_chars, tail, true, scratch)
                {
                    return ranges;
                }
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

pub(crate) fn build_search_outcome(
    arena: &ArenaState,
    top_k: Vec<HeapCandidate>,
    q_lower: &str,
    q_chars: &[char],
    bitmap_rejected: usize,
    evaluated: usize,
    started: Instant,
) -> NativeSearchOutcome {
    let mut fzf_scratch = FzfScratch::new();
    let mut items = Vec::with_capacity(top_k.len());
    let base_len = arena.mmap_record_count();

    for cand in top_k {
        let global_idx = cand.idx as usize;
        let (rec, name_str, full_path, stat_meta) = if global_idx < base_len {
            let Some(ref base) = arena.mmap_base else {
                continue;
            };
            let Some(rec) = base.records().get(global_idx) else {
                continue;
            };
            let name_str = base.name_str(rec);
            let full_path = base.build_full_path(rec.dir_id, name_str);
            let stat_meta = base.stat_meta(global_idx);
            (*rec, name_str, full_path, stat_meta)
        } else {
            let rec_idx = global_idx - base_len;
            let Some(rec) = arena.records.get(rec_idx) else {
                continue;
            };
            let name_str = arena.name_str(rec);
            let full_path = arena.dirs.build_full_path(rec.dir_id, name_str);
            let stat_meta = arena.stat_meta(rec_idx);
            (*rec, name_str, full_path, stat_meta)
        };
        let name = name_str.to_owned();
        let extension = if rec.is_dir() {
            String::new()
        } else {
            name.rsplit_once('.')
                .map(|(_, e)| format!(".{}", e.to_lowercase()))
                .unwrap_or_default()
        };
        let matched_ranges = compute_match_ranges(
            name_str,
            rec.has_pinyin(),
            cand.match_kind,
            q_lower,
            q_chars,
            &mut fzf_scratch,
        );
        let (size, ctime_ms) = match stat_meta {
            Some(meta) => (
                Some(if rec.is_dir() { 0.0 } else { meta.size as f64 }),
                Some(if meta.ctime_sec > 0 {
                    (meta.ctime_sec as f64) * 1000.0
                } else {
                    (rec.mtime_sec as f64) * 1000.0
                }),
            ),
            None => (None, None),
        };
        items.push(NativeSearchMatchItem {
            path: full_path,
            name,
            extension,
            is_dir: rec.is_dir(),
            mtime_sec: rec.mtime_sec,
            mtime_ms: (rec.mtime_sec as f64) * 1000.0,
            score: cand.score,
            match_kind: cand.match_kind.to_string(),
            matched_ranges,
            size,
            ctime_ms,
            verified: false,
        });
    }

    NativeSearchOutcome {
        items,
        total_indexed: arena.active_files + arena.active_dirs,
        bitmap_rejected,
        evaluated_candidates: evaluated,
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        stale_paths: Vec::new(),
        cancelled: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unicode_highlight_slicing_never_panics_on_length_changing_case_folds() {
        // Turkish 'İ' (U+0130, 2 UTF-8 bytes) folds to "i\u{0307}" (3 UTF-8 bytes).
        assert_eq!(
            find_ci_utf16_range("İabc.txt", "abc"),
            Some((1, 4)),
            "substring after 'İ' must align to original UTF-16 offsets"
        );
        assert_eq!(
            find_ci_utf16_range("İé.txt", &"İ".to_lowercase()),
            Some((0, 1)),
            "prefix match on 'İ' before multibyte 'é' must not panic"
        );
        assert_eq!(prefix_ci_utf16_len("İé.txt", &"İ".to_lowercase()), 1);
        assert_eq!(
            find_ci_utf16_range("😀İst.pdf", &"İst".to_lowercase()),
            Some((2, 5)),
            "surrogate pair before 'İ' must preserve UTF-16 offsets"
        );
        // German 'ẞ' (U+1E9E, 3 UTF-8 bytes) folds to "ß" (2 UTF-8 bytes).
        assert_eq!(find_ci_utf16_range("STRAẞE.md", "ße"), Some((4, 6)));
    }
}
