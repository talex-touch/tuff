use std::collections::{BinaryHeap, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Instant, UNIX_EPOCH};

use crate::arena::{ArenaState, EXT_NONE, EXT_OVERFLOW, ExtTable, HotRecord, compute_char_mask};
use crate::cjk_pinyin::match_pinyin_heteronym;
use crate::fzf::{
    FzfScratch, find_ascii_ci, is_subsequence_ascii, score_fzf_ascii, score_fzf_subsequence,
    score_typo_ascii_with_floor, score_typo_unicode, typo_budget_for_len,
};
use crate::scanner_io::is_linked_worktree_git_file;
use crate::search_pool::SearchPool;
use crate::snapshot_v4::MmapArenaBase;
use crate::top_k::{HeapCandidate, build_search_outcome, heap_min_needed_score, push_top_k};

pub use crate::top_k::{NativeSearchMatchItem, NativeSearchOutcome};

pub const MAX_SEARCH_LIMIT: usize = 500;
const DEFAULT_VERIFY_POOL_CAP: usize = 512;

/// Zero-cost monomorphized slice view unifying pure in-memory overlay records and
/// zero-copy `TUFFIDX4` v2 `mmap` base records with dense tombstone bitsets.
trait ArenaSliceView: Sync {
    fn records(&self) -> &[HotRecord];
    fn is_record_deleted(&self, rec: &HotRecord, local_idx: usize) -> bool;
    fn index_offset(&self) -> u32;
    fn name_bytes(&self, rec: &HotRecord) -> &[u8];
    fn name_str(&self, rec: &HotRecord) -> &str;
    fn lower_str(&self, rec: &HotRecord, local_idx: usize) -> &str;
    fn py_init_str(&self, rec: &HotRecord, local_idx: usize) -> &str;
    fn py_full_str(&self, rec: &HotRecord, local_idx: usize) -> &str;
    fn dir_path_mask(&self, dir_id: u32) -> u64;
    fn write_dir_to(&self, dir_id: u32, out: &mut String);
    fn exts(&self) -> &ExtTable;
}

struct OverlaySliceView<'a> {
    arena: &'a ArenaState,
    offset: u32,
}

impl ArenaSliceView for OverlaySliceView<'_> {
    #[inline]
    fn records(&self) -> &[HotRecord] {
        &self.arena.records
    }
    #[inline]
    fn is_record_deleted(&self, rec: &HotRecord, _local_idx: usize) -> bool {
        rec.is_deleted()
    }
    #[inline]
    fn index_offset(&self) -> u32 {
        self.offset
    }
    #[inline]
    fn name_bytes(&self, rec: &HotRecord) -> &[u8] {
        self.arena.name_bytes(rec)
    }
    #[inline]
    fn name_str(&self, rec: &HotRecord) -> &str {
        self.arena.name_str(rec)
    }
    #[inline]
    fn lower_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.arena.lower_str(rec, local_idx)
    }
    #[inline]
    fn py_init_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.arena.py_init_str(rec, local_idx)
    }
    #[inline]
    fn py_full_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.arena.py_full_str(rec, local_idx)
    }
    #[inline]
    fn dir_path_mask(&self, dir_id: u32) -> u64 {
        self.arena.dirs.path_mask(dir_id)
    }
    #[inline]
    fn write_dir_to(&self, dir_id: u32, out: &mut String) {
        self.arena.dirs.write_dir_to(dir_id, out);
    }
    #[inline]
    fn exts(&self) -> &ExtTable {
        &self.arena.exts
    }
}

struct MmapSliceView<'a> {
    base: &'a MmapArenaBase,
    tombstones: &'a [u64],
}

impl ArenaSliceView for MmapSliceView<'_> {
    #[inline]
    fn records(&self) -> &[HotRecord] {
        self.base.records()
    }
    #[inline]
    fn is_record_deleted(&self, rec: &HotRecord, local_idx: usize) -> bool {
        if rec.is_deleted() {
            return true;
        }
        if !self.tombstones.is_empty() {
            let word = local_idx >> 6;
            if let Some(&bits) = self.tombstones.get(word) {
                return (bits & (1u64 << (local_idx & 63))) != 0;
            }
        }
        false
    }
    #[inline]
    fn index_offset(&self) -> u32 {
        0
    }
    #[inline]
    fn name_bytes(&self, rec: &HotRecord) -> &[u8] {
        self.base.name_bytes(rec)
    }
    #[inline]
    fn name_str(&self, rec: &HotRecord) -> &str {
        self.base.name_str(rec)
    }
    #[inline]
    fn lower_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.base.lower_str(rec, local_idx)
    }
    #[inline]
    fn py_init_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.base.py_init_str(rec, local_idx)
    }
    #[inline]
    fn py_full_str(&self, rec: &HotRecord, local_idx: usize) -> &str {
        self.base.py_full_str(rec, local_idx)
    }
    #[inline]
    fn dir_path_mask(&self, dir_id: u32) -> u64 {
        self.base.dir_path_mask(dir_id)
    }
    #[inline]
    fn write_dir_to(&self, dir_id: u32, out: &mut String) {
        self.base.write_dir_to(dir_id, out);
    }
    #[inline]
    fn exts(&self) -> &ExtTable {
        &self.base.exts
    }
}

#[derive(Default)]
struct SharedTierBudget {
    exact_hits: AtomicUsize,
    prefix_hits: AtomicUsize,
    above_085_hits: AtomicUsize,
    above_072_hits: AtomicUsize,
}

impl SharedTierBudget {
    #[inline]
    fn record(&self, score: f64, limit: usize) {
        if score >= 1.0 {
            if self.exact_hits.load(Ordering::Relaxed) < limit {
                self.exact_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.prefix_hits.load(Ordering::Relaxed) < limit {
                self.prefix_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.above_085_hits.load(Ordering::Relaxed) < limit {
                self.above_085_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.above_072_hits.load(Ordering::Relaxed) < limit {
                self.above_072_hits.fetch_add(1, Ordering::Relaxed);
            }
        } else if score >= 0.97 {
            if self.prefix_hits.load(Ordering::Relaxed) < limit {
                self.prefix_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.above_085_hits.load(Ordering::Relaxed) < limit {
                self.above_085_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.above_072_hits.load(Ordering::Relaxed) < limit {
                self.above_072_hits.fetch_add(1, Ordering::Relaxed);
            }
        } else if score > 0.85 {
            if self.above_085_hits.load(Ordering::Relaxed) < limit {
                self.above_085_hits.fetch_add(1, Ordering::Relaxed);
            }
            if self.above_072_hits.load(Ordering::Relaxed) < limit {
                self.above_072_hits.fetch_add(1, Ordering::Relaxed);
            }
        } else if score > 0.72 && self.above_072_hits.load(Ordering::Relaxed) < limit {
            self.above_072_hits.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    fn floor_for(&self, limit: usize) -> f64 {
        // Sound global lower bounds that preserve same-tier tiebreaks (`mtime_sec` / `name_len`)
        // while allowing every worker chunk to skip provably unreachable lower tiers immediately.
        if self.exact_hits.load(Ordering::Relaxed) >= limit {
            0.971
        } else if self.prefix_hits.load(Ordering::Relaxed) >= limit {
            0.921
        } else if self.above_085_hits.load(Ordering::Relaxed) >= limit {
            0.851
        } else if self.above_072_hits.load(Ordering::Relaxed) >= limit {
            0.721
        } else {
            0.0
        }
    }
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct SearchVerifyFilter {
    pub watch_roots: Vec<String>,
    pub exclude_names: HashSet<String>,
    pub context_dependent_names: HashSet<String>,
    pub project_markers: HashSet<String>,
    pub exclude_dir_suffixes: Vec<String>,
    pub exclude_hidden: bool,
    pub exclude_path_prefixes: Vec<String>,
    pub allow_path_prefixes: Vec<String>,
    pub skip_linked_worktrees: bool,
    pub candidate_pool_limit: Option<usize>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct SearchArenaOptions {
    pub limit: usize,
    pub extensions: Option<Vec<String>>,
    pub type_filter: Option<String>,
    pub enable_typo: bool,
    pub verify_exists: bool,
    pub verify_filter: Option<SearchVerifyFilter>,
}

impl Default for SearchArenaOptions {
    fn default() -> Self {
        Self {
            limit: 50,
            extensions: None,
            type_filter: None,
            enable_typo: true,
            verify_exists: false,
            verify_filter: None,
        }
    }
}

struct ExtFilterMask<'a> {
    list: &'a [String],
    bits: [u64; 16],
    has_overflow: bool,
    is_empty: bool,
}

impl<'a> ExtFilterMask<'a> {
    fn from_exts(exts: &ExtTable, list: &'a [String]) -> Self {
        let mut bits = [0u64; 16];
        let mut has_overflow = false;
        let arena_exts_full = exts.is_full();
        for ext in list {
            if let Some(id) = exts.lookup_lower(ext) {
                let idx = (id as usize) >> 6;
                let bit = (id as usize) & 63;
                bits[idx] |= 1u64 << bit;
            } else if arena_exts_full {
                has_overflow = true;
            }
        }
        Self {
            list,
            bits,
            has_overflow,
            is_empty: list.is_empty(),
        }
    }

    #[inline]
    fn matches<V: ArenaSliceView>(&self, view: &V, rec: &HotRecord, rec_idx: usize) -> bool {
        if rec.is_dir() || self.is_empty {
            return false;
        }
        let ext_id = rec.ext_id();
        if ext_id == EXT_NONE {
            return false;
        }
        if ext_id == EXT_OVERFLOW {
            if !self.has_overflow {
                return false;
            }
            let name_lower = view.lower_str(rec, rec_idx);
            let ext = name_lower.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
            return self.list.iter().any(|allowed| allowed == ext);
        }
        let idx = (ext_id as usize) >> 6;
        let bit = (ext_id as usize) & 63;
        (self.bits[idx] & (1u64 << bit)) != 0
    }
}

struct WorkerScratch {
    fzf: FzfScratch,
    dir_buf: String,
    path_buf: String,
    lower_buf: String,
}

impl WorkerScratch {
    fn new() -> Self {
        Self {
            fzf: FzfScratch::new(),
            dir_buf: String::with_capacity(256),
            path_buf: String::with_capacity(256),
            lower_buf: String::with_capacity(256),
        }
    }
}

#[inline]
fn matches_record_filters<V: ArenaSliceView>(
    view: &V,
    rec: &HotRecord,
    rec_idx: usize,
    ext_mask: Option<&ExtFilterMask<'_>>,
    type_filter: Option<&str>,
) -> bool {
    if view.is_record_deleted(rec, rec_idx) {
        return false;
    }
    if let Some(tf) = type_filter {
        if tf == "folder" && !rec.is_dir() {
            return false;
        }
        if tf == "file" && rec.is_dir() {
            return false;
        }
    }
    if let Some(mask) = ext_mask {
        return mask.matches(view, rec, rec_idx);
    }
    true
}

#[inline]
fn contains_ci(
    haystack: &str,
    needle_lower: &str,
    needle_is_ascii: bool,
    lower_scratch: &mut String,
) -> bool {
    if haystack.is_ascii() && needle_is_ascii {
        return find_ascii_ci(haystack.as_bytes(), needle_lower.as_bytes()).is_some();
    }
    lower_scratch.clear();
    for ch in haystack.chars() {
        for lc in ch.to_lowercase() {
            lower_scratch.push(lc);
        }
    }
    lower_scratch.contains(needle_lower)
}

#[inline]
fn is_cancelled(cancel_flag: Option<&AtomicBool>) -> bool {
    cancel_flag.is_some_and(|flag| flag.load(Ordering::Acquire))
}

#[inline]
fn is_subsequence_ci(
    haystack: &str,
    needle_lower: &str,
    needle_chars: &[char],
    needle_is_ascii: bool,
) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    if haystack.is_ascii() && needle_is_ascii {
        return is_subsequence_ascii(haystack.as_bytes(), needle_lower.as_bytes());
    }
    if !needle_chars.is_empty() {
        let mut qi = 0usize;
        let q_len = needle_chars.len();
        for ch in haystack.chars() {
            for lc in ch.to_lowercase() {
                if lc == needle_chars[qi] {
                    qi += 1;
                    if qi == q_len {
                        return true;
                    }
                }
            }
        }
        return false;
    }
    // Defensive fallback if `needle_chars` was left empty for a non-empty `needle_lower`.
    let mut needle_iter = needle_lower.chars();
    let Some(mut expected) = needle_iter.next() else {
        return true;
    };
    for ch in haystack.chars() {
        for lc in ch.to_lowercase() {
            if lc == expected {
                match needle_iter.next() {
                    Some(next) => expected = next,
                    None => return true,
                }
            }
        }
    }
    false
}

#[inline]
fn rsplit_dot_bytes(bytes: &[u8]) -> &[u8] {
    match bytes.iter().rposition(|&b| b == b'.') {
        Some(pos) => &bytes[..pos],
        None => bytes,
    }
}

struct QueryToken {
    lower: String,
    chars: Vec<char>,
    is_ascii: bool,
    is_path: bool,
    mask: u64,
}

struct PathSplit {
    dir_prefix: String,
    dir_prefix_chars: Vec<char>,
    dir_prefix_ascii: bool,
    dir_prefix_mask: u64,
    tail_part: String,
    tail_chars: Vec<char>,
    tail_ascii: bool,
    tail_mask: u64,
}

struct QueryScanParams<'a> {
    q_lower: &'a str,
    q_chars: &'a [char],
    q_is_ascii: bool,
    is_path_query: bool,
    q_mask: u64,
    path_split: Option<PathSplit>,
    tokens: Vec<QueryToken>,
    limit: usize,
    type_filter: Option<&'a str>,
    budget: SharedTierBudget,
    cancel_flag: Option<&'a AtomicBool>,
}

fn score_pinyin_for_record<V: ArenaSliceView>(
    view: &V,
    rec: &HotRecord,
    rec_idx: usize,
    q_lower: &str,
) -> Option<f64> {
    let py_init_raw = view.py_init_str(rec, rec_idx);
    if !py_init_raw.is_empty() {
        for variant in py_init_raw.split('|') {
            if variant.starts_with(q_lower) {
                return Some(0.90);
            }
            if variant.contains(q_lower) {
                return Some(0.84);
            }
        }
        let py_full_raw = view.py_full_str(rec, rec_idx);
        for full_var in py_full_raw.split('|') {
            if full_var.starts_with(q_lower) {
                return Some(0.90);
            }
            if full_var.contains(q_lower) {
                return Some(0.82);
            }
        }
        // Fallback exact bounded DP for names with >4 heteronyms where stored variants were capped.
        if py_full_raw.bytes().filter(|&b| b == b'|').count() + 1
            >= crate::cjk_pinyin::MAX_PINYIN_VARIANTS
            && let Some((score, _)) = match_pinyin_heteronym(view.name_str(rec), q_lower, false)
        {
            return Some(score);
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn score_name_against_token<V: ArenaSliceView>(
    view: &V,
    rec: &HotRecord,
    rec_idx: usize,
    tok_lower: &str,
    tok_chars: &[char],
    tok_is_ascii: bool,
    min_needed_score: f64,
    scratch: &mut WorkerScratch,
) -> Option<(f64, &'static str)> {
    if rec.is_ascii() && tok_is_ascii {
        let name_b = view.name_bytes(rec);
        let q_b = tok_lower.as_bytes();
        let stem_b = rsplit_dot_bytes(name_b);
        if name_b.eq_ignore_ascii_case(q_b) || stem_b.eq_ignore_ascii_case(q_b) {
            return Some((1.0, "exact"));
        }
        if min_needed_score > 0.97 {
            return None;
        }
        if name_b.len() >= q_b.len() && name_b[..q_b.len()].eq_ignore_ascii_case(q_b) {
            return Some((0.97, "prefix"));
        }
        if min_needed_score > 0.92 {
            return None;
        }
        if let Some(byte_pos) = find_ascii_ci(name_b, q_b) {
            let pos_penalty = (byte_pos as f64) * 0.0015;
            let s = (0.92 - pos_penalty).max(0.80);
            return Some((s, "substring"));
        }
        if min_needed_score > 0.85 {
            return None;
        }
        if let Some((fzf_score, _)) = score_fzf_ascii(name_b, q_b, false, &mut scratch.fzf) {
            return Some((fzf_score * 0.85, "fuzzy"));
        }
    } else if !rec.is_ascii() {
        let name = view.name_str(rec);
        let name_lower = view.lower_str(rec, rec_idx);
        let stem_lower = name_lower
            .rsplit_once('.')
            .map(|(s, _)| s)
            .unwrap_or(name_lower);

        if name_lower == tok_lower || stem_lower == tok_lower {
            return Some((1.0, "exact"));
        }
        if min_needed_score > 0.97 {
            return None;
        }
        if name_lower.starts_with(tok_lower) {
            return Some((0.97, "prefix"));
        }
        if min_needed_score > 0.92 {
            return None;
        }
        if let Some(byte_pos) = name_lower.find(tok_lower) {
            let pos_penalty = (byte_pos as f64) * 0.0015;
            let s = (0.92 - pos_penalty).max(0.80);
            return Some((s, "substring"));
        }

        if min_needed_score > 0.90 {
            return None;
        }
        if rec.has_pinyin()
            && tok_is_ascii
            && let Some(py_score) = score_pinyin_for_record(view, rec, rec_idx, tok_lower)
        {
            return Some((py_score, "pinyin"));
        }

        if min_needed_score > 0.85 {
            return None;
        }
        if let Some((fzf_score, _)) =
            score_fzf_subsequence(name, tok_chars, tok_lower, false, &mut scratch.fzf)
        {
            return Some((fzf_score * 0.85, "fuzzy"));
        }
    }
    None
}

#[inline]
fn normalize_slashes_in_place(buf: &mut String) {
    if buf.as_bytes().contains(&b'\\') {
        // SAFETY: replacing ASCII `\` (0x5C) with `/` (0x2F) always preserves valid UTF-8.
        for b in unsafe { buf.as_bytes_mut() } {
            if *b == b'\\' {
                *b = b'/';
            }
        }
    }
}

#[inline]
fn write_search_dir_to<V: ArenaSliceView>(view: &V, dir_id: u32, out: &mut String) {
    view.write_dir_to(dir_id, out);
    normalize_slashes_in_place(out);
}

fn append_full_path_into(dir_buf: &str, name: &str, out: &mut String) {
    out.clear();
    out.push_str(dir_buf);
    if !out.is_empty() && !out.ends_with('/') {
        out.push('/');
    }
    out.push_str(name);
}

fn score_path_against_query(
    name: &str,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    scratch: &mut WorkerScratch,
) -> Option<f64> {
    append_full_path_into(&scratch.dir_buf, name, &mut scratch.path_buf);
    if let Some((path_score, _)) =
        score_fzf_subsequence(&scratch.path_buf, q_chars, q_lower, false, &mut scratch.fzf)
    {
        return Some(path_score * 0.72);
    }
    if contains_ci(
        &scratch.path_buf,
        q_lower,
        q_is_ascii,
        &mut scratch.lower_buf,
    ) {
        return Some(0.70);
    }
    None
}

fn score_dir_buffer_against_query(
    dir_or_path: &str,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    fzf: &mut FzfScratch,
    lower_buf: &mut String,
) -> Option<f64> {
    if let Some((path_score, _)) = score_fzf_subsequence(dir_or_path, q_chars, q_lower, false, fzf)
    {
        return Some(path_score * 0.72);
    }
    if contains_ci(dir_or_path, q_lower, q_is_ascii, lower_buf) {
        return Some(0.70);
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn eval_multi_token_record<V: ArenaSliceView>(
    view: &V,
    rec: &HotRecord,
    rec_idx: usize,
    params: &QueryScanParams<'_>,
    dir_token_hits: u64,
    dir_loaded: &mut bool,
    min_needed_score: f64,
    scratch: &mut WorkerScratch,
) -> Option<(f64, &'static str)> {
    // 1. Check literal space-containing filename match first (e.g. "My Report.pdf" for "my report")
    if !params.is_path_query
        && (rec.char_mask & params.q_mask) == params.q_mask
        && let Some(hit) = score_name_against_token(
            view,
            rec,
            rec_idx,
            params.q_lower,
            params.q_chars,
            params.q_is_ascii,
            min_needed_score,
            scratch,
        )
    {
        return Some(hit);
    }

    if min_needed_score > 0.95 {
        return None;
    }

    let mut score_sum = 0.0f64;
    let mut name_matched_count = 0usize;
    let token_count = params.tokens.len();

    for (ti, tok) in params.tokens.iter().enumerate() {
        let mut tok_score: Option<f64> = None;

        if !tok.is_path
            && (rec.char_mask & tok.mask) == tok.mask
            && let Some((s, _)) = score_name_against_token(
                view,
                rec,
                rec_idx,
                &tok.lower,
                &tok.chars,
                tok.is_ascii,
                0.0,
                scratch,
            )
        {
            tok_score = Some(s);
            name_matched_count += 1;
        }

        if tok_score.is_none() {
            if !tok.is_path && ti < 64 && ((dir_token_hits >> ti) & 1) != 0 {
                tok_score = Some(0.76);
            } else if !tok.is_path && ti >= 64 {
                if !*dir_loaded {
                    write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                    *dir_loaded = true;
                }
                if contains_ci(
                    &scratch.dir_buf,
                    &tok.lower,
                    tok.is_ascii,
                    &mut scratch.lower_buf,
                ) || is_subsequence_ci(&scratch.dir_buf, &tok.lower, &tok.chars, tok.is_ascii)
                {
                    tok_score = Some(0.76);
                }
            } else if tok.is_path {
                if !*dir_loaded {
                    write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                    *dir_loaded = true;
                }
                if let Some(ps) = score_path_against_query(
                    view.name_str(rec),
                    &tok.lower,
                    &tok.chars,
                    tok.is_ascii,
                    scratch,
                ) {
                    tok_score = Some(ps);
                }
            }
        }

        score_sum += tok_score?;
    }

    let avg = score_sum / (token_count as f64);
    let final_score = if name_matched_count == token_count {
        (0.82 + avg * 0.13).min(0.95)
    } else if name_matched_count > 0 {
        (0.75 + avg * 0.13).min(0.89)
    } else {
        (0.70 + avg * 0.04).min(0.74)
    };

    if final_score < min_needed_score {
        return None;
    }
    Some((final_score, "multi_token"))
}

fn scan_record_range<V: ArenaSliceView>(
    view: &V,
    params: &QueryScanParams<'_>,
    ext_mask: Option<&ExtFilterMask<'_>>,
    start: usize,
    end: usize,
) -> (usize, usize, BinaryHeap<HeapCandidate>) {
    let mut rejected = 0usize;
    let mut evaluated = 0usize;
    let mut scratch = WorkerScratch::new();
    let mut heap: BinaryHeap<HeapCandidate> = BinaryHeap::with_capacity(params.limit.min(512) + 1);
    let records = view.records();
    let idx_offset = view.index_offset();

    let is_multi_token = params.tokens.len() >= 2;

    // Per-directory 1-entry cache exploiting contiguous directory grouping in `ArenaState`.
    let mut cached_dir_id: u32 = u32::MAX;
    let mut cached_dir_mask: u64 = 0;
    // Single-token non-path cache: -1 = unchecked, 0 = false, 1 = true
    let mut cached_dir_contains_q: i8 = -1;
    let mut cached_dir_fallback_score: Option<Option<f64>> = None;
    // Path-query cache
    let mut cached_dir_has_prefix: bool = false;
    let mut cached_dir_matches_full: bool = false;
    let mut cached_dir_path_score: Option<f64> = None;
    // Multi-token cache (first 64 tokens cached in bitmask; tokens >= 64 evaluated inline)
    let mut cached_dir_token_hits: u64 = 0;
    let mut cached_required_name_mask: u64 = 0;
    let mut cached_dir_written: bool = false;

    for (idx, rec) in records.iter().enumerate().take(end).skip(start) {
        if (idx & 1023) == 0 && is_cancelled(params.cancel_flag) {
            break;
        }
        if view.is_record_deleted(rec, idx) {
            continue;
        }
        let global_idx = idx_offset + (idx as u32);

        if is_multi_token {
            if rec.dir_id != cached_dir_id {
                cached_dir_id = rec.dir_id;
                cached_dir_mask = view.dir_path_mask(rec.dir_id);
                cached_dir_token_hits = 0;
                cached_required_name_mask = 0;
                cached_dir_written = false;

                for (ti, tok) in params.tokens.iter().enumerate() {
                    if tok.is_path {
                        continue;
                    }
                    if (cached_dir_mask & tok.mask) == tok.mask {
                        if !cached_dir_written {
                            write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                            cached_dir_written = true;
                        }
                        if contains_ci(
                            &scratch.dir_buf,
                            &tok.lower,
                            tok.is_ascii,
                            &mut scratch.lower_buf,
                        ) || is_subsequence_ci(
                            &scratch.dir_buf,
                            &tok.lower,
                            &tok.chars,
                            tok.is_ascii,
                        ) {
                            if ti < 64 {
                                cached_dir_token_hits |= 1u64 << ti;
                            }
                            continue;
                        }
                    }
                    cached_required_name_mask |= tok.mask;
                }
            }

            if (rec.char_mask & cached_required_name_mask) != cached_required_name_mask {
                rejected += 1;
                continue;
            }
            if params.is_path_query {
                let combined_mask = rec.char_mask | cached_dir_mask;
                let mut path_ok = true;
                for tok in &params.tokens {
                    if tok.is_path && (combined_mask & tok.mask) != tok.mask {
                        path_ok = false;
                        break;
                    }
                }
                if !path_ok {
                    rejected += 1;
                    continue;
                }
            }

            evaluated += 1;
            let Some(local_min) = heap_min_needed_score(&heap, params.limit, rec, global_idx)
            else {
                continue;
            };
            let min_needed = local_min.max(params.budget.floor_for(params.limit));
            if !matches_record_filters(view, rec, idx, ext_mask, params.type_filter) {
                continue;
            }
            if let Some((score, match_kind)) = eval_multi_token_record(
                view,
                rec,
                idx,
                params,
                cached_dir_token_hits,
                &mut cached_dir_written,
                min_needed,
                &mut scratch,
            ) {
                params.budget.record(score, params.limit);
                push_top_k(
                    &mut heap,
                    params.limit,
                    HeapCandidate {
                        idx: global_idx,
                        score,
                        mtime_sec: rec.mtime_sec,
                        name_len: rec.name_len,
                        match_kind,
                    },
                );
            }
            continue;
        }

        if params.is_path_query {
            if rec.dir_id != cached_dir_id {
                cached_dir_id = rec.dir_id;
                cached_dir_mask = view.dir_path_mask(rec.dir_id);
                cached_dir_written = false;
                cached_dir_has_prefix = false;
                cached_dir_matches_full = false;
                cached_dir_path_score = None;

                if let Some(ref ps) = params.path_split
                    && (cached_dir_mask & ps.dir_prefix_mask) == ps.dir_prefix_mask
                {
                    if ps.dir_prefix.is_empty() {
                        cached_dir_has_prefix = (cached_dir_mask & (1u64 << 40)) != 0;
                    } else {
                        write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                        cached_dir_written = true;
                        cached_dir_has_prefix = is_subsequence_ci(
                            &scratch.dir_buf,
                            &ps.dir_prefix,
                            &ps.dir_prefix_chars,
                            ps.dir_prefix_ascii,
                        );
                    }
                    if cached_dir_has_prefix {
                        if ps.tail_part.is_empty() {
                            // Query ends with `/` or `\` (e.g. `repo-1/`): score ONCE per directory
                            // against `dir + sep` instead of running DP per file across millions of rows.
                            if !cached_dir_written {
                                write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                                cached_dir_written = true;
                            }
                            append_full_path_into(&scratch.dir_buf, "", &mut scratch.path_buf);
                            if is_subsequence_ci(
                                &scratch.path_buf,
                                params.q_lower,
                                params.q_chars,
                                params.q_is_ascii,
                            ) {
                                cached_dir_matches_full = true;
                                cached_dir_path_score = score_dir_buffer_against_query(
                                    &scratch.path_buf,
                                    params.q_lower,
                                    params.q_chars,
                                    params.q_is_ascii,
                                    &mut scratch.fzf,
                                    &mut scratch.lower_buf,
                                );
                            }
                        } else if (cached_dir_mask & params.q_mask) == params.q_mask {
                            if !cached_dir_written {
                                write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                                cached_dir_written = true;
                            }
                            if is_subsequence_ci(
                                &scratch.dir_buf,
                                params.q_lower,
                                params.q_chars,
                                params.q_is_ascii,
                            ) {
                                cached_dir_matches_full = true;
                                cached_dir_path_score = score_dir_buffer_against_query(
                                    &scratch.dir_buf,
                                    params.q_lower,
                                    params.q_chars,
                                    params.q_is_ascii,
                                    &mut scratch.fzf,
                                    &mut scratch.lower_buf,
                                );
                            }
                        }
                    }
                }
            }

            if !cached_dir_has_prefix {
                rejected += 1;
                continue;
            }
            let ps_ref = params.path_split.as_ref();
            let tail_empty = ps_ref.is_some_and(|p| p.tail_part.is_empty());
            if tail_empty {
                if !cached_dir_matches_full {
                    rejected += 1;
                    continue;
                }
            } else {
                if !cached_dir_matches_full {
                    let tail_mask = ps_ref.map(|p| p.tail_mask).unwrap_or(0);
                    if (rec.char_mask & tail_mask) != tail_mask {
                        rejected += 1;
                        continue;
                    }
                }
                if ((rec.char_mask | cached_dir_mask) & params.q_mask) != params.q_mask {
                    rejected += 1;
                    continue;
                }
            }

            evaluated += 1;
            let Some(min_needed) = heap_min_needed_score(&heap, params.limit, rec, global_idx)
            else {
                continue;
            };
            if min_needed > 0.72 {
                continue;
            }
            if !matches_record_filters(view, rec, idx, ext_mask, params.type_filter) {
                continue;
            }

            let score_opt = if tail_empty {
                cached_dir_path_score
            } else {
                let name = view.name_str(rec);
                let tail_matches_name = ps_ref.is_some_and(|ps| {
                    (rec.char_mask & ps.tail_mask) == ps.tail_mask
                        && is_subsequence_ci(name, &ps.tail_part, &ps.tail_chars, ps.tail_ascii)
                });
                if !tail_matches_name {
                    // Only directory itself matched the full query — reuse the cached per-dir score.
                    if cached_dir_matches_full {
                        cached_dir_path_score
                    } else {
                        None
                    }
                } else {
                    if !cached_dir_written {
                        write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                        cached_dir_written = true;
                    }
                    score_path_against_query(
                        name,
                        params.q_lower,
                        params.q_chars,
                        params.q_is_ascii,
                        &mut scratch,
                    )
                }
            };

            if let Some(score) = score_opt
                && score >= min_needed
            {
                push_top_k(
                    &mut heap,
                    params.limit,
                    HeapCandidate {
                        idx: global_idx,
                        score,
                        mtime_sec: rec.mtime_sec,
                        name_len: rec.name_len,
                        match_kind: "path",
                    },
                );
            }
            continue;
        }

        // Fast single-token non-path query path
        let global_floor = params.budget.floor_for(params.limit);
        let name_pass = (rec.char_mask & params.q_mask) == params.q_mask;
        if !name_pass {
            // If local heap OR global shared tier budget already exceeds max path score (0.72), skip in O(1).
            if global_floor > 0.72
                || (heap.len() >= params.limit && heap.peek().is_some_and(|w| w.score > 0.72))
            {
                rejected += 1;
                continue;
            }
            if rec.dir_id != cached_dir_id {
                cached_dir_id = rec.dir_id;
                cached_dir_mask = view.dir_path_mask(rec.dir_id);
                cached_dir_contains_q = -1;
                cached_dir_fallback_score = None;
                cached_dir_written = false;
            }
            if (cached_dir_mask & params.q_mask) != params.q_mask {
                rejected += 1;
                continue;
            }
            if cached_dir_contains_q < 0 {
                write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                cached_dir_written = true;
                cached_dir_contains_q = i8::from(contains_ci(
                    &scratch.dir_buf,
                    params.q_lower,
                    params.q_is_ascii,
                    &mut scratch.lower_buf,
                ));
            }
            if cached_dir_contains_q == 0 {
                rejected += 1;
                continue;
            }
        }

        evaluated += 1;
        let Some(local_min) = heap_min_needed_score(&heap, params.limit, rec, global_idx) else {
            continue;
        };
        let min_needed = local_min.max(global_floor);
        if !matches_record_filters(view, rec, idx, ext_mask, params.type_filter) {
            continue;
        }

        let mut hit = if name_pass {
            score_name_against_token(
                view,
                rec,
                idx,
                params.q_lower,
                params.q_chars,
                params.q_is_ascii,
                min_needed,
                &mut scratch,
            )
        } else {
            None
        };

        if hit.is_none() && min_needed <= 0.72 {
            if rec.dir_id != cached_dir_id {
                cached_dir_id = rec.dir_id;
                cached_dir_mask = view.dir_path_mask(rec.dir_id);
                cached_dir_contains_q = -1;
                cached_dir_fallback_score = None;
                cached_dir_written = false;
            }
            if (cached_dir_mask & params.q_mask) == params.q_mask {
                if cached_dir_contains_q < 0 {
                    write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                    cached_dir_written = true;
                    cached_dir_contains_q = i8::from(contains_ci(
                        &scratch.dir_buf,
                        params.q_lower,
                        params.q_is_ascii,
                        &mut scratch.lower_buf,
                    ));
                }
                if cached_dir_contains_q == 1 {
                    // Directory itself contains the query verbatim: compute its path score ONCE per
                    // directory instead of running Smith-Waterman DP per file across 2.35M entries.
                    let dir_score = match cached_dir_fallback_score {
                        Some(s) => s,
                        None => {
                            if !cached_dir_written {
                                write_search_dir_to(view, rec.dir_id, &mut scratch.dir_buf);
                                cached_dir_written = true;
                            }
                            let s = score_dir_buffer_against_query(
                                &scratch.dir_buf,
                                params.q_lower,
                                params.q_chars,
                                params.q_is_ascii,
                                &mut scratch.fzf,
                                &mut scratch.lower_buf,
                            );
                            cached_dir_fallback_score = Some(s);
                            s
                        }
                    };
                    if let Some(ps) = dir_score
                        && ps >= min_needed
                    {
                        hit = Some((ps, "path"));
                    }
                }
            }
        }

        if let Some((score, match_kind)) = hit {
            params.budget.record(score, params.limit);
            push_top_k(
                &mut heap,
                params.limit,
                HeapCandidate {
                    idx: global_idx,
                    score,
                    mtime_sec: rec.mtime_sec,
                    name_len: rec.name_len,
                    match_kind,
                },
            );
        }
    }

    (rejected, evaluated, heap)
}

#[allow(clippy::too_many_arguments)]
fn scan_typo_range<V: ArenaSliceView>(
    view: &V,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    q_mask: u64,
    max_dist: usize,
    ext_mask: Option<&ExtFilterMask<'_>>,
    type_filter: Option<&str>,
    already_matched: &HashSet<u32>,
    remaining_limit: usize,
    cancel_flag: Option<&AtomicBool>,
    start: usize,
    end: usize,
) -> (usize, BinaryHeap<HeapCandidate>) {
    let mut evaluated = 0usize;
    let mut heap: BinaryHeap<HeapCandidate> =
        BinaryHeap::with_capacity(remaining_limit.min(256) + 1);
    let q_bytes = q_lower.as_bytes();
    let min_name_len = q_bytes.len().saturating_sub(max_dist).max(1) as u16;
    let records = view.records();
    let idx_offset = view.index_offset();

    for (idx, rec) in records.iter().enumerate().take(end).skip(start) {
        if (idx & 1023) == 0 && is_cancelled(cancel_flag) {
            break;
        }
        if view.is_record_deleted(rec, idx) || rec.name_len < min_name_len {
            continue;
        }
        let min_needed = if heap.len() >= remaining_limit {
            heap.peek().map(|w| w.score).unwrap_or(0.0)
        } else {
            0.0
        };
        let eff_max_dist = if min_needed > 0.58 {
            max_dist.min(1)
        } else {
            max_dist
        };
        // Any string within Damerau-Levenshtein distance `eff_max_dist` can miss at most
        // `eff_max_dist` distinct character bits from `q_mask`. Rejects >95% in 2 instructions.
        if (q_mask & !rec.char_mask).count_ones() as usize > eff_max_dist {
            continue;
        }
        let global_idx = idx_offset + (idx as u32);
        if already_matched.contains(&global_idx) {
            continue;
        }
        if !matches_record_filters(view, rec, idx, ext_mask, type_filter) {
            continue;
        }
        evaluated += 1;
        let score = if rec.is_ascii() && q_is_ascii {
            score_typo_ascii_with_floor(view.name_bytes(rec), q_bytes, eff_max_dist, min_needed)
                .map(|(s, _, _)| s)
        } else {
            score_typo_unicode(view.name_str(rec), q_chars, eff_max_dist, false).map(|(s, _)| s)
        };
        if let Some(s) = score {
            push_top_k(
                &mut heap,
                remaining_limit,
                HeapCandidate {
                    idx: global_idx,
                    score: s,
                    mtime_sec: rec.mtime_sec,
                    name_len: rec.name_len,
                    match_kind: "typo",
                },
            );
        }
    }
    (evaluated, heap)
}

fn scan_view_parallel<V: ArenaSliceView>(
    view: &V,
    params: &QueryScanParams<'_>,
    ext_lower: Option<&[String]>,
    fetch_limit: usize,
    merged_heap: &mut BinaryHeap<HeapCandidate>,
) -> (usize, usize) {
    let total_records = view.records().len();
    if total_records == 0 {
        return (0, 0);
    }
    let ext_mask = ext_lower.map(|list| ExtFilterMask::from_exts(view.exts(), list));
    if total_records < 16_384 {
        let (rejected, eval, heap) =
            scan_record_range(view, params, ext_mask.as_ref(), 0, total_records);
        for item in heap.into_vec() {
            push_top_k(merged_heap, fetch_limit, item);
        }
        return (rejected, eval);
    }

    let num_chunks = 12usize.min((total_records / 4096).max(1));
    let chunk_size = total_records.div_ceil(num_chunks);
    let chunk_results: Vec<Mutex<(usize, usize, Vec<HeapCandidate>)>> = (0..num_chunks)
        .map(|_| Mutex::new((0, 0, Vec::new())))
        .collect();

    let pool = SearchPool::init_global();
    let chunk_results_ref = &chunk_results;
    let ext_ref = ext_mask.as_ref();

    pool.scope_chunks_cancellable(num_chunks, params.cancel_flag, &|chunk_idx| {
        let start = chunk_idx * chunk_size;
        let end = ((chunk_idx + 1) * chunk_size).min(total_records);
        if start >= end {
            return;
        }
        let (local_rejected, local_eval, local_heap) =
            scan_record_range(view, params, ext_ref, start, end);
        if let Ok(mut guard) = chunk_results_ref[chunk_idx].lock() {
            *guard = (local_rejected, local_eval, local_heap.into_vec());
        }
    });

    let mut total_rejected = 0usize;
    let mut total_eval = 0usize;
    for slot in chunk_results {
        if let Ok(mut guard) = slot.lock() {
            total_rejected += guard.0;
            total_eval += guard.1;
            for item in guard.2.drain(..) {
                push_top_k(merged_heap, fetch_limit, item);
            }
        }
    }
    (total_rejected, total_eval)
}

#[allow(clippy::too_many_arguments)]
fn scan_typo_view_parallel<V: ArenaSliceView>(
    view: &V,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    q_mask: u64,
    max_typo_dist: usize,
    ext_lower: Option<&[String]>,
    type_filter: Option<&str>,
    matched_set: &HashSet<u32>,
    remaining_limit: usize,
    cancel_flag: Option<&AtomicBool>,
    merged: &mut BinaryHeap<HeapCandidate>,
) -> usize {
    let total_records = view.records().len();
    if total_records == 0 {
        return 0;
    }
    let ext_mask = ext_lower.map(|list| ExtFilterMask::from_exts(view.exts(), list));
    if total_records < 16_384 {
        let (ev, h) = scan_typo_range(
            view,
            q_lower,
            q_chars,
            q_is_ascii,
            q_mask,
            max_typo_dist,
            ext_mask.as_ref(),
            type_filter,
            matched_set,
            remaining_limit,
            cancel_flag,
            0,
            total_records,
        );
        for item in h.into_vec() {
            push_top_k(merged, remaining_limit, item);
        }
        return ev;
    }

    let num_chunks = 12usize.min((total_records / 4096).max(1));
    let chunk_size = total_records.div_ceil(num_chunks);
    let chunk_results: Vec<Mutex<(usize, Vec<HeapCandidate>)>> = (0..num_chunks)
        .map(|_| Mutex::new((0, Vec::new())))
        .collect();

    let pool = SearchPool::init_global();
    let chunk_results_ref = &chunk_results;
    let ext_ref = ext_mask.as_ref();

    pool.scope_chunks_cancellable(num_chunks, cancel_flag, &|chunk_idx| {
        let start = chunk_idx * chunk_size;
        let end = ((chunk_idx + 1) * chunk_size).min(total_records);
        if start >= end {
            return;
        }
        let (ev, local_heap) = scan_typo_range(
            view,
            q_lower,
            q_chars,
            q_is_ascii,
            q_mask,
            max_typo_dist,
            ext_ref,
            type_filter,
            matched_set,
            remaining_limit,
            cancel_flag,
            start,
            end,
        );
        if let Ok(mut guard) = chunk_results_ref[chunk_idx].lock() {
            *guard = (ev, local_heap.into_vec());
        }
    });

    let mut total_ev = 0usize;
    for slot in chunk_results {
        if let Ok(mut guard) = slot.lock() {
            total_ev += guard.0;
            for item in guard.1.drain(..) {
                push_top_k(merged, remaining_limit, item);
            }
        }
    }
    total_ev
}

fn scan_filter_only_view<V: ArenaSliceView>(
    view: &V,
    ext_lower: Option<&[String]>,
    type_filter: Option<&str>,
    fetch_limit: usize,
    cancel_flag: Option<&AtomicBool>,
    heap: &mut BinaryHeap<HeapCandidate>,
) -> (usize, bool) {
    let ext_mask = ext_lower.map(|list| ExtFilterMask::from_exts(view.exts(), list));
    let idx_offset = view.index_offset();
    let mut evaluated = 0usize;
    for (idx, rec) in view.records().iter().enumerate() {
        if (idx & 1023) == 0 && is_cancelled(cancel_flag) {
            return (evaluated, true);
        }
        if !matches_record_filters(view, rec, idx, ext_mask.as_ref(), type_filter) {
            continue;
        }
        evaluated += 1;
        if heap.len() == fetch_limit
            && let Some(worst) = heap.peek()
            && (rec.mtime_sec < worst.mtime_sec
                || (rec.mtime_sec == worst.mtime_sec && rec.name_len >= worst.name_len))
        {
            continue;
        }
        push_top_k(
            heap,
            fetch_limit,
            HeapCandidate {
                idx: idx_offset + (idx as u32),
                score: 0.4,
                mtime_sec: rec.mtime_sec,
                name_len: rec.name_len,
                match_kind: "filter",
            },
        );
    }
    (evaluated, false)
}

#[inline]
fn is_path_prefix_match(path: &str, prefix: &str) -> bool {
    if path == prefix {
        return true;
    }
    let clean = prefix.trim_end_matches(['/', '\\']);
    if clean.is_empty() {
        return path.starts_with('/');
    }
    if !path.starts_with(clean) {
        return false;
    }
    matches!(
        path.as_bytes().get(clean.len()),
        None | Some(b'/') | Some(b'\\')
    )
}

fn is_project_search_boundary(dir: &Path) -> bool {
    let normalized = dir.to_string_lossy().replace('\\', "/");
    let segments: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return true;
    }
    if segments.len() == 1 && segments[0].len() == 2 && segments[0].as_bytes()[1] == b':' {
        return true;
    }
    if normalized.starts_with('/')
        && segments.len() == 2
        && (segments[0].eq_ignore_ascii_case("users") || segments[0].eq_ignore_ascii_case("home"))
    {
        return true;
    }
    if segments.len() == 3
        && segments[0].len() == 2
        && segments[0].as_bytes()[1] == b':'
        && segments[1].eq_ignore_ascii_case("users")
    {
        return true;
    }
    false
}

struct VerifyPolicyCache<'a> {
    filter: &'a SearchVerifyFilter,
    dir_excluded: HashMap<PathBuf, bool>,
    dir_entries: HashMap<PathBuf, Option<Vec<String>>>,
}

impl<'a> VerifyPolicyCache<'a> {
    fn new(filter: &'a SearchVerifyFilter) -> Self {
        Self {
            filter,
            dir_excluded: HashMap::new(),
            dir_entries: HashMap::new(),
        }
    }

    fn resolve_watch_root(&self, full_path: &str) -> Option<&str> {
        let mut best: Option<&str> = None;
        for root in &self.filter.watch_roots {
            if root.is_empty() {
                continue;
            }
            if is_path_prefix_match(full_path, root) && best.is_none_or(|b| root.len() > b.len()) {
                best = Some(root.as_str());
            }
        }
        best
    }

    fn is_allowed_by_prefix(&self, path_str: &str) -> bool {
        self.filter
            .allow_path_prefixes
            .iter()
            .any(|allow| is_path_prefix_match(path_str, allow))
    }

    fn is_excluded_by_prefix(&self, path_str: &str) -> bool {
        if self.filter.exclude_path_prefixes.is_empty() {
            return false;
        }
        if self.is_allowed_by_prefix(path_str) {
            return false;
        }
        self.filter
            .exclude_path_prefixes
            .iter()
            .any(|ex| is_path_prefix_match(path_str, ex))
    }

    fn read_dir_lower_names(&mut self, dir: &Path) -> Option<&[String]> {
        if !self.dir_entries.contains_key(dir) {
            let names = fs::read_dir(dir).ok().map(|rd| {
                rd.flatten()
                    .map(|e| e.file_name().to_string_lossy().to_lowercase())
                    .collect::<Vec<String>>()
            });
            self.dir_entries.insert(dir.to_path_buf(), names);
        }
        self.dir_entries.get(dir).and_then(|v| v.as_deref())
    }

    fn dir_has_project_marker(&mut self, dir: &Path) -> bool {
        if self.filter.project_markers.is_empty() {
            return false;
        }
        let markers = &self.filter.project_markers;
        let Some(names) = self.read_dir_lower_names(dir) else {
            return false;
        };
        names.iter().any(|n| markers.contains(n.as_str()))
    }

    fn ancestor_has_project_marker(&mut self, start_dir: &Path) -> bool {
        if self.filter.project_markers.is_empty() {
            return false;
        }
        let mut cur = start_dir.to_path_buf();
        while !is_project_search_boundary(&cur) {
            if self.dir_has_project_marker(&cur) {
                return true;
            }
            let Some(parent) = cur.parent() else {
                break;
            };
            if parent == cur {
                break;
            }
            cur = parent.to_path_buf();
        }
        false
    }

    fn is_directory_excluded(&mut self, dir: &Path, matched_root: Option<&Path>) -> bool {
        if let Some(root) = matched_root
            && (dir == root || !dir.starts_with(root))
        {
            return false;
        }
        if let Some(&cached) = self.dir_excluded.get(dir) {
            return cached;
        }

        let excluded = self.eval_directory_excluded(dir, matched_root);
        self.dir_excluded.insert(dir.to_path_buf(), excluded);
        excluded
    }

    fn eval_directory_excluded(&mut self, dir: &Path, matched_root: Option<&Path>) -> bool {
        let dir_str = dir.to_string_lossy();
        let dir_is_allowed = self.is_allowed_by_prefix(&dir_str);
        if self.is_excluded_by_prefix(&dir_str) {
            return true;
        }

        if let Some(parent) = dir.parent()
            && parent != dir
        {
            // Do not walk past an explicit `allow_path_prefixes` boundary into an excluded
            // ancestor (e.g., `~/Library/Mobile Documents` inside excluded `~/Library`).
            let parent_crosses_allow_boundary =
                dir_is_allowed && !self.is_allowed_by_prefix(&parent.to_string_lossy());
            if !parent_crosses_allow_boundary && self.is_directory_excluded(parent, matched_root) {
                return true;
            }
        }

        if let Some(name_os) = dir.file_name() {
            let name = name_os.to_string_lossy();
            if self.filter.exclude_hidden && name.starts_with('.') {
                return true;
            }
            let lower = name.to_lowercase();
            if self.filter.exclude_names.contains(&lower) {
                return true;
            }
            if self
                .filter
                .exclude_dir_suffixes
                .iter()
                .any(|suf| lower.ends_with(suf.as_str()))
            {
                return true;
            }

            if self.filter.skip_linked_worktrees {
                let git_file = dir.join(".git");
                if git_file.is_file()
                    && let Some(git_str) = git_file.to_str()
                    && is_linked_worktree_git_file(git_str)
                {
                    return true;
                }
            }

            if self.filter.context_dependent_names.contains(&lower)
                && let Some(parent) = dir.parent()
            {
                let parent_readable = self.read_dir_lower_names(parent).is_some();
                if !parent_readable {
                    return true;
                }
                if self.dir_has_project_marker(parent) {
                    return true;
                }
                if let Some(grandparent) = parent.parent()
                    && self.ancestor_has_project_marker(grandparent)
                {
                    return true;
                }
            }
        }

        false
    }

    fn is_candidate_excluded(&mut self, full_path: &str, name: &str, is_dir: bool) -> bool {
        if self.is_excluded_by_prefix(full_path) {
            return true;
        }
        if self.filter.exclude_hidden && name.starts_with('.') {
            return true;
        }
        let lower_name = name.to_lowercase();
        if self.filter.exclude_names.contains(&lower_name) {
            return true;
        }
        let matched_root = self.resolve_watch_root(full_path).map(PathBuf::from);
        let p = Path::new(full_path);
        let start_dir = if is_dir {
            p
        } else {
            match p.parent() {
                Some(parent) => {
                    if self.is_allowed_by_prefix(full_path)
                        && !self.is_allowed_by_prefix(&parent.to_string_lossy())
                    {
                        return false;
                    }
                    parent
                }
                None => return false,
            }
        };
        self.is_directory_excluded(start_dir, matched_root.as_deref())
    }
}

/// Runs live filesystem verification (`lstat` + excluded-ancestor / project-marker filtering)
/// against pre-built search candidates **without** holding any `ArenaState` lock.
pub fn verify_search_outcome(
    raw: NativeSearchOutcome,
    options: &SearchArenaOptions,
) -> NativeSearchOutcome {
    verify_search_outcome_cancellable(raw, options, None)
}

pub fn verify_search_outcome_cancellable(
    raw: NativeSearchOutcome,
    options: &SearchArenaOptions,
    cancel_flag: Option<&AtomicBool>,
) -> NativeSearchOutcome {
    if raw.cancelled || is_cancelled(cancel_flag) {
        return NativeSearchOutcome {
            items: Vec::new(),
            total_indexed: raw.total_indexed,
            bitmap_rejected: raw.bitmap_rejected,
            evaluated_candidates: raw.evaluated_candidates,
            duration_ms: raw.duration_ms,
            stale_paths: Vec::new(),
            cancelled: true,
        };
    }
    let verify_started = Instant::now();
    let limit = options.limit;
    let ext_lower: Option<Vec<String>> = options.extensions.as_ref().map(|list| {
        list.iter()
            .map(|e| e.trim().trim_start_matches('.').to_lowercase())
            .filter(|e| !e.is_empty())
            .collect()
    });
    let type_filter = options.type_filter.as_deref();
    let mut items = Vec::with_capacity(limit.min(raw.items.len()));
    let mut stale_paths = raw.stale_paths;
    let mut policy_cache = options.verify_filter.as_ref().map(VerifyPolicyCache::new);

    for mut item in raw.items {
        if is_cancelled(cancel_flag) {
            return NativeSearchOutcome {
                items: Vec::new(),
                total_indexed: raw.total_indexed,
                bitmap_rejected: raw.bitmap_rejected,
                evaluated_candidates: raw.evaluated_candidates,
                duration_ms: raw.duration_ms + verify_started.elapsed().as_secs_f64() * 1000.0,
                stale_paths: Vec::new(),
                cancelled: true,
            };
        }
        if items.len() >= limit {
            break;
        }

        let meta = match fs::symlink_metadata(&item.path) {
            Ok(m) => m,
            Err(err) => {
                if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) {
                    stale_paths.push(item.path);
                }
                continue;
            }
        };

        if meta.file_type().is_symlink() {
            stale_paths.push(item.path);
            continue;
        }

        let live_is_dir = meta.is_dir();
        if let Some(tf) = type_filter {
            if tf == "folder" && !live_is_dir {
                continue;
            }
            if tf == "file" && live_is_dir {
                continue;
            }
        }

        let extension = if live_is_dir {
            String::new()
        } else {
            item.name
                .rsplit_once('.')
                .map(|(_, e)| format!(".{}", e.to_lowercase()))
                .unwrap_or_default()
        };

        if let Some(ref allowed_exts) = ext_lower
            && !allowed_exts.is_empty()
        {
            if live_is_dir {
                continue;
            }
            let ext_no_dot = extension.trim_start_matches('.');
            if !allowed_exts.iter().any(|allowed| allowed == ext_no_dot) {
                continue;
            }
        }

        if let Some(ref mut cache) = policy_cache
            && cache.is_candidate_excluded(&item.path, &item.name, live_is_dir)
        {
            continue;
        }

        let live_mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(item.mtime_ms);
        let live_mtime_sec = (live_mtime_ms / 1000.0).floor().clamp(0.0, u32::MAX as f64) as u32;
        let live_ctime_ms = meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64() * 1000.0)
            .or(Some(live_mtime_ms));
        let live_size = if live_is_dir { 0.0 } else { meta.len() as f64 };

        item.is_dir = live_is_dir;
        item.extension = extension;
        item.mtime_sec = live_mtime_sec;
        item.mtime_ms = live_mtime_ms;
        item.size = Some(live_size);
        item.ctime_ms = live_ctime_ms;
        item.verified = true;
        items.push(item);
    }

    NativeSearchOutcome {
        items,
        total_indexed: raw.total_indexed,
        bitmap_rejected: raw.bitmap_rejected,
        evaluated_candidates: raw.evaluated_candidates,
        duration_ms: raw.duration_ms + verify_started.elapsed().as_secs_f64() * 1000.0,
        stale_paths,
        cancelled: false,
    }
}

pub fn search_arena(
    arena: &ArenaState,
    query: &str,
    limit: usize,
    extensions: Option<&Vec<String>>,
    type_filter: Option<&str>,
) -> NativeSearchOutcome {
    let options = SearchArenaOptions {
        limit,
        extensions: extensions.cloned(),
        type_filter: type_filter.map(str::to_owned),
        enable_typo: true,
        verify_exists: false,
        verify_filter: None,
    };
    search_arena_with_options(arena, query, &options)
}

/// Pure in-memory search phase: scores and collects candidates (sized to `candidate_pool_limit`
/// when `options.verify_exists` is set) without performing any filesystem I/O. Callers holding
/// an `RwLockReadGuard<ArenaState>` should drop the guard before calling [`verify_search_outcome`].
pub fn search_arena_candidates(
    arena: &ArenaState,
    query: &str,
    options: &SearchArenaOptions,
) -> NativeSearchOutcome {
    search_arena_candidates_cancellable(arena, query, options, None)
}

pub fn search_arena_candidates_cancellable(
    arena: &ArenaState,
    query: &str,
    options: &SearchArenaOptions,
    cancel_flag: Option<&AtomicBool>,
) -> NativeSearchOutcome {
    let started = Instant::now();
    if is_cancelled(cancel_flag) {
        return NativeSearchOutcome {
            items: Vec::new(),
            total_indexed: arena.active_files + arena.active_dirs,
            bitmap_rejected: 0,
            evaluated_candidates: 0,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            stale_paths: Vec::new(),
            cancelled: true,
        };
    }
    let trimmed = query.trim();
    let limit = options.limit.min(MAX_SEARCH_LIMIT);
    let ext_lower: Option<Vec<String>> = options.extensions.as_ref().map(|list| {
        list.iter()
            .map(|e| e.trim().trim_start_matches('.').to_lowercase())
            .filter(|e| !e.is_empty())
            .collect()
    });
    let type_filter = options.type_filter.as_deref();
    let has_filter = ext_lower.as_ref().is_some_and(|v| !v.is_empty()) || type_filter.is_some();

    if (trimmed.is_empty() && !has_filter) || limit == 0 || arena.total_record_slots() == 0 {
        return NativeSearchOutcome {
            items: Vec::new(),
            total_indexed: arena.active_files + arena.active_dirs,
            bitmap_rejected: 0,
            evaluated_candidates: 0,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            stale_paths: Vec::new(),
            cancelled: false,
        };
    }

    let max_pool = DEFAULT_VERIFY_POOL_CAP.max(limit);
    let fetch_limit = if options.verify_exists {
        options
            .verify_filter
            .as_ref()
            .and_then(|f| f.candidate_pool_limit)
            .unwrap_or_else(|| limit.saturating_mul(3).clamp(limit, max_pool))
            .clamp(limit, max_pool)
    } else {
        limit
    };

    let base_len = arena.mmap_record_count();
    let overlay_view = OverlaySliceView {
        arena,
        offset: base_len as u32,
    };
    let mmap_view = arena.mmap_base.as_deref().map(|base| MmapSliceView {
        base,
        tombstones: arena.mmap_tombstones.as_slice(),
    });
    let ext_slice = ext_lower.as_deref();

    if trimmed.is_empty() {
        let mut evaluated = 0usize;
        let mut heap: BinaryHeap<HeapCandidate> =
            BinaryHeap::with_capacity(fetch_limit.min(256) + 1);
        if let Some(ref mv) = mmap_view {
            let (ev, cancelled) = scan_filter_only_view(
                mv,
                ext_slice,
                type_filter,
                fetch_limit,
                cancel_flag,
                &mut heap,
            );
            evaluated += ev;
            if cancelled {
                return NativeSearchOutcome {
                    items: Vec::new(),
                    total_indexed: arena.active_files + arena.active_dirs,
                    bitmap_rejected: 0,
                    evaluated_candidates: evaluated,
                    duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                    stale_paths: Vec::new(),
                    cancelled: true,
                };
            }
        }
        let (ev, cancelled) = scan_filter_only_view(
            &overlay_view,
            ext_slice,
            type_filter,
            fetch_limit,
            cancel_flag,
            &mut heap,
        );
        evaluated += ev;
        if cancelled {
            return NativeSearchOutcome {
                items: Vec::new(),
                total_indexed: arena.active_files + arena.active_dirs,
                bitmap_rejected: 0,
                evaluated_candidates: evaluated,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                stale_paths: Vec::new(),
                cancelled: true,
            };
        }
        let top_k = heap.into_sorted_vec();
        return build_search_outcome(arena, top_k, "", &[], 0, evaluated, started);
    }

    let is_path_query = trimmed.contains('/') || trimmed.contains('\\');
    let q_lower = if is_path_query {
        trimmed.to_lowercase().replace('\\', "/")
    } else {
        trimmed.to_lowercase()
    };
    let q_is_ascii = q_lower.is_ascii();
    // Always populate char vectors (even for ASCII queries) so matching against non-ASCII
    // filenames or ancestor directories never sees an empty slice in Unicode fuzzy/typo paths.
    let q_chars: Vec<char> = q_lower.chars().collect();

    let tokens: Vec<QueryToken> = q_lower
        .split_whitespace()
        .map(|part| {
            let is_ascii = part.is_ascii();
            let chars: Vec<char> = part.chars().collect();
            QueryToken {
                lower: part.to_owned(),
                chars,
                is_ascii,
                is_path: part.contains('/') || part.contains('\\'),
                mask: compute_char_mask(part),
            }
        })
        .collect();

    let path_split = if is_path_query && tokens.len() < 2 {
        q_lower
            .rsplit_once(['/', '\\'])
            .map(|(dir_part, tail_part)| {
                let dir_ascii = dir_part.is_ascii();
                let dir_chars: Vec<char> = dir_part.chars().collect();
                let tail_ascii = tail_part.is_ascii();
                let tail_chars: Vec<char> = tail_part.chars().collect();
                PathSplit {
                    dir_prefix: dir_part.to_owned(),
                    dir_prefix_chars: dir_chars,
                    dir_prefix_ascii: dir_ascii,
                    dir_prefix_mask: compute_char_mask(dir_part),
                    tail_part: tail_part.to_owned(),
                    tail_chars,
                    tail_ascii,
                    tail_mask: compute_char_mask(tail_part),
                }
            })
    } else {
        None
    };

    let q_mask = compute_char_mask(&q_lower);
    let params = QueryScanParams {
        q_lower: &q_lower,
        q_chars: &q_chars,
        q_is_ascii,
        is_path_query,
        q_mask,
        path_split,
        tokens,
        limit: fetch_limit,
        type_filter,
        budget: SharedTierBudget::default(),
        cancel_flag,
    };

    let mut bitmap_rejected = 0usize;
    let mut evaluated = 0usize;
    let mut merged_heap = BinaryHeap::with_capacity(fetch_limit.min(256) + 1);
    if let Some(ref mv) = mmap_view {
        let (r, e) = scan_view_parallel(mv, &params, ext_slice, fetch_limit, &mut merged_heap);
        bitmap_rejected += r;
        evaluated += e;
    }
    if !arena.records.is_empty() && !is_cancelled(cancel_flag) {
        let (r, e) = scan_view_parallel(
            &overlay_view,
            &params,
            ext_slice,
            fetch_limit,
            &mut merged_heap,
        );
        bitmap_rejected += r;
        evaluated += e;
    }
    let mut top_k = merged_heap.into_sorted_vec();

    if is_cancelled(cancel_flag) {
        return NativeSearchOutcome {
            items: Vec::new(),
            total_indexed: arena.active_files + arena.active_dirs,
            bitmap_rejected,
            evaluated_candidates: evaluated,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            stale_paths: Vec::new(),
            cancelled: true,
        };
    }

    // Bounded Damerau-Levenshtein typo tolerance fallback tier when higher tiers return < fetch_limit items.
    let max_typo_dist = typo_budget_for_len(q_chars.len());
    if options.enable_typo
        && !is_path_query
        && params.tokens.len() < 2
        && max_typo_dist > 0
        && top_k.len() < fetch_limit
    {
        let remaining_limit = fetch_limit - top_k.len();
        let matched_set: HashSet<u32> = top_k.iter().map(|c| c.idx).collect();
        let typo_chars: &[char] = &q_chars;
        let mut merged_typo = BinaryHeap::with_capacity(remaining_limit.min(256) + 1);

        if let Some(ref mv) = mmap_view {
            evaluated += scan_typo_view_parallel(
                mv,
                &q_lower,
                typo_chars,
                q_is_ascii,
                q_mask,
                max_typo_dist,
                ext_slice,
                type_filter,
                &matched_set,
                remaining_limit,
                cancel_flag,
                &mut merged_typo,
            );
        }
        if !arena.records.is_empty() && !is_cancelled(cancel_flag) {
            evaluated += scan_typo_view_parallel(
                &overlay_view,
                &q_lower,
                typo_chars,
                q_is_ascii,
                q_mask,
                max_typo_dist,
                ext_slice,
                type_filter,
                &matched_set,
                remaining_limit,
                cancel_flag,
                &mut merged_typo,
            );
        }
        top_k.extend(merged_typo.into_sorted_vec());
    }

    if is_cancelled(cancel_flag) {
        return NativeSearchOutcome {
            items: Vec::new(),
            total_indexed: arena.active_files + arena.active_dirs,
            bitmap_rejected,
            evaluated_candidates: evaluated,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            stale_paths: Vec::new(),
            cancelled: true,
        };
    }

    build_search_outcome(
        arena,
        top_k,
        &q_lower,
        &q_chars,
        bitmap_rejected,
        evaluated,
        started,
    )
}

pub fn search_arena_with_options(
    arena: &ArenaState,
    query: &str,
    options: &SearchArenaOptions,
) -> NativeSearchOutcome {
    search_arena_with_options_cancellable(arena, query, options, None)
}

pub fn search_arena_with_options_cancellable(
    arena: &ArenaState,
    query: &str,
    options: &SearchArenaOptions,
    cancel_flag: Option<&AtomicBool>,
) -> NativeSearchOutcome {
    let raw = search_arena_candidates_cancellable(arena, query, options, cancel_flag);
    if options.verify_exists {
        verify_search_outcome_cancellable(raw, options, cancel_flag)
    } else {
        raw
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::RawScannedEntry;

    #[test]
    fn matches_exact_fuzzy_pinyin_utf16_ranges_and_mtime_ms() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: "/Users/dev/project".into(),
                    name: "file-provider-search-result-service.ts".into(),
                    is_dir: false,
                    mtime_sec: 100,
                },
                RawScannedEntry {
                    dir: "/Users/dev/docs".into(),
                    name: "重庆架构方案😀.md".into(),
                    is_dir: false,
                    mtime_sec: 200,
                },
                RawScannedEntry {
                    dir: "/Users/dev/docs".into(),
                    name: "😀重庆报告.pdf".into(),
                    is_dir: false,
                    mtime_sec: 250,
                },
            ],
            1.0,
        );

        let fzf = search_arena(&arena, "fpsr", 10, None, None);
        assert_eq!(fzf.items.len(), 1);
        assert_eq!(fzf.items[0].name, "file-provider-search-result-service.ts");
        assert_eq!(fzf.items[0].mtime_sec, 100);
        assert_eq!(fzf.items[0].mtime_ms, 100_000.0);

        let cq = search_arena(&arena, "cq", 10, None, None);
        assert_eq!(cq.items.len(), 2);
        let first = cq
            .items
            .iter()
            .find(|i| i.name == "重庆架构方案😀.md")
            .unwrap();
        assert_eq!(first.matched_ranges, vec![vec![0, 2]]);
        assert_eq!(first.mtime_ms, 200_000.0);
        let emoji_lead = cq
            .items
            .iter()
            .find(|i| i.name == "😀重庆报告.pdf")
            .unwrap();
        assert_eq!(emoji_lead.matched_ranges, vec![vec![2, 4]]);
        assert_eq!(emoji_lead.mtime_ms, 250_000.0);

        let full_cq = search_arena(&arena, "chongqing", 10, None, None);
        assert_eq!(full_cq.items.len(), 2);
        let hit = full_cq
            .items
            .iter()
            .find(|i| i.name == "😀重庆报告.pdf")
            .unwrap();
        assert_eq!(hit.matched_ranges, vec![vec![2, 4]]);
    }

    #[test]
    fn matches_multi_segment_ancestor_path_queries_without_false_negatives() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: "/Users/dev/project/sub".into(),
                    name: "foo.ts".into(),
                    is_dir: false,
                    mtime_sec: 500,
                },
                RawScannedEntry {
                    dir: "/Users/dev/other/sub".into(),
                    name: "foo.ts".into(),
                    is_dir: false,
                    mtime_sec: 600,
                },
            ],
            1.0,
        );

        let res = search_arena(&arena, "project/foo", 10, None, None);
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].path, "/Users/dev/project/sub/foo.ts");
        assert_eq!(res.items[0].match_kind, "path");
    }

    #[test]
    fn matches_multi_token_and_typo_tolerance_and_unicode_casefold_safely() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: "/Users/dev/ui".into(),
                    name: "ReactButton.tsx".into(),
                    is_dir: false,
                    mtime_sec: 100,
                },
                RawScannedEntry {
                    dir: "/Users/dev/src/react".into(),
                    name: "Button.tsx".into(),
                    is_dir: false,
                    mtime_sec: 120,
                },
                RawScannedEntry {
                    dir: "/Users/dev/src/vue".into(),
                    name: "Button.tsx".into(),
                    is_dir: false,
                    mtime_sec: 130,
                },
                RawScannedEntry {
                    dir: "/Users/dev/docs".into(),
                    name: "quarterly-report.pdf".into(),
                    is_dir: false,
                    mtime_sec: 140,
                },
                RawScannedEntry {
                    dir: "/Users/dev/bank".into(),
                    name: "重庆银行对账单.pdf".into(),
                    is_dir: false,
                    mtime_sec: 150,
                },
                RawScannedEntry {
                    dir: "/Users/dev/tr".into(),
                    name: "İabc.txt".into(),
                    is_dir: false,
                    mtime_sec: 160,
                },
                RawScannedEntry {
                    dir: "/Users/dev/tr".into(),
                    name: "İé.txt".into(),
                    is_dir: false,
                    mtime_sec: 170,
                },
            ],
            1.0,
        );

        // Multi-token AND query matches both single-filename and dir+filename
        let mt = search_arena(&arena, "react button", 10, None, None);
        assert_eq!(mt.items.len(), 2);
        let paths: Vec<&str> = mt.items.iter().map(|i| i.path.as_str()).collect();
        assert!(paths.contains(&"/Users/dev/ui/ReactButton.tsx"));
        assert!(paths.contains(&"/Users/dev/src/react/Button.tsx"));
        assert!(!paths.contains(&"/Users/dev/src/vue/Button.tsx"));

        // Bounded Damerau-Levenshtein typo fallback
        let typo = search_arena(&arena, "reprot", 10, None, None);
        assert!(
            typo.items
                .iter()
                .any(|i| i.name == "quarterly-report.pdf" && i.match_kind == "typo"),
            "typo fallback should match quarterly-report.pdf for 'reprot'"
        );

        // Multi-heteronym CJK pinyin
        let bank = search_arena(&arena, "chongqingyinxing", 10, None, None);
        assert_eq!(bank.items.len(), 1);
        assert_eq!(bank.items[0].name, "重庆银行对账单.pdf");
        assert_eq!(bank.items[0].matched_ranges, vec![vec![0, 4]]);

        // Unicode length-changing case-fold ('İ') highlight must never panic
        let tr1 = search_arena(&arena, "abc", 10, None, None);
        assert_eq!(tr1.items.len(), 1);
        assert_eq!(tr1.items[0].matched_ranges, vec![vec![1, 4]]);

        let tr2 = search_arena(&arena, "İ", 10, None, None);
        assert_eq!(tr2.items.len(), 2);
        for item in &tr2.items {
            assert_eq!(item.matched_ranges, vec![vec![0, 1]]);
        }
    }

    #[test]
    fn verify_exists_filters_missing_symlinks_and_project_excluded_ancestors() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("tuff-verify-search-{}-{nanos}", std::process::id()));
        let proj = root.join("my-rust-proj");
        fs::create_dir_all(proj.join("target")).unwrap();
        fs::create_dir_all(proj.join("src")).unwrap();
        fs::write(proj.join("Cargo.toml"), "[package]").unwrap();
        fs::write(proj.join("src/report.rs"), "fn main() {}").unwrap();
        fs::write(proj.join("target/report.bin"), "bin").unwrap();

        let mut arena = ArenaState::new();
        arena.upsert(&proj.join("src").to_string_lossy(), "report.rs", false, 100);
        arena.upsert(
            &proj.join("target").to_string_lossy(),
            "report.bin",
            false,
            100,
        );
        arena.upsert(
            &proj.join("src").to_string_lossy(),
            "deleted-report.rs",
            false,
            100,
        );

        let mut vf = SearchVerifyFilter::default();
        vf.watch_roots.push(root.to_string_lossy().into_owned());
        vf.context_dependent_names.insert("target".into());
        vf.project_markers.insert("cargo.toml".into());
        vf.skip_linked_worktrees = true;

        let res = search_arena_with_options(
            &arena,
            "report",
            &SearchArenaOptions {
                limit: 10,
                extensions: None,
                type_filter: None,
                enable_typo: true,
                verify_exists: true,
                verify_filter: Some(vf),
            },
        );

        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].name, "report.rs");
        assert!(res.items[0].verified);
        assert!(res.items[0].size.unwrap_or(0.0) > 0.0);
        assert_eq!(res.stale_paths.len(), 1);
        assert!(res.stale_paths[0].ends_with("deleted-report.rs"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_exists_preserves_allow_path_prefixes_under_excluded_parent_and_uses_live_is_dir() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "tuff-verify-allow-prefix-{}-{nanos}",
            std::process::id()
        ));
        let library = root.join("Library");
        let icloud_dir = library.join("Mobile Documents").join("com~apple~CloudDocs");
        let icloud_hidden = icloud_dir.join(".hidden");
        let caches_dir = library.join("Caches");
        let docs_dir = root.join("docs");
        fs::create_dir_all(&icloud_dir).unwrap();
        fs::create_dir_all(&icloud_hidden).unwrap();
        fs::create_dir_all(&caches_dir).unwrap();
        fs::create_dir_all(&docs_dir).unwrap();

        fs::write(icloud_dir.join("notes.pdf"), "icloud-notes-body").unwrap();
        fs::write(icloud_hidden.join("notes.pdf"), "hidden-in-icloud").unwrap();
        fs::write(caches_dir.join("notes.pdf"), "cached-notes").unwrap();
        // Indexed as a directory, but on disk it is a regular file.
        fs::write(docs_dir.join("morphed.txt"), "now-a-regular-file").unwrap();

        let mut arena = ArenaState::new();
        arena.upsert(&icloud_dir.to_string_lossy(), "notes.pdf", false, 100);
        arena.upsert(&icloud_hidden.to_string_lossy(), "notes.pdf", false, 110);
        arena.upsert(&caches_dir.to_string_lossy(), "notes.pdf", false, 120);
        arena.upsert(&docs_dir.to_string_lossy(), "morphed.txt", true, 130);

        let mut vf = SearchVerifyFilter::default();
        vf.watch_roots.push(root.to_string_lossy().into_owned());
        vf.exclude_hidden = true;
        vf.exclude_path_prefixes
            .push(library.to_string_lossy().into_owned());
        vf.allow_path_prefixes.push(
            library
                .join("Mobile Documents")
                .to_string_lossy()
                .into_owned(),
        );

        let res = search_arena_with_options(
            &arena,
            "notes.pdf",
            &SearchArenaOptions {
                limit: 10,
                extensions: None,
                type_filter: None,
                enable_typo: true,
                verify_exists: true,
                verify_filter: Some(vf.clone()),
            },
        );
        assert_eq!(res.items.len(), 1);
        assert_eq!(
            res.items[0].path,
            icloud_dir.join("notes.pdf").to_string_lossy()
        );
        assert!(res.items[0].verified);

        // Live filesystem type (`is_dir = false`) must override stale indexed `is_dir = true`.
        let morphed = search_arena_with_options(
            &arena,
            "morphed.txt",
            &SearchArenaOptions {
                limit: 10,
                extensions: None,
                type_filter: None,
                enable_typo: true,
                verify_exists: true,
                verify_filter: Some(vf.clone()),
            },
        );
        assert_eq!(morphed.items.len(), 1);
        assert!(!morphed.items[0].is_dir);
        assert_eq!(morphed.items[0].extension, ".txt");
        assert_eq!(morphed.items[0].size, Some(18.0));

        // Folder-only filter must reject the entry once live stat reveals it is a regular file.
        let morphed_folder_only = search_arena_with_options(
            &arena,
            "morphed.txt",
            &SearchArenaOptions {
                limit: 10,
                extensions: None,
                type_filter: Some("folder".into()),
                enable_typo: true,
                verify_exists: true,
                verify_filter: Some(vf),
            },
        );
        assert!(morphed_folder_only.items.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn bounded_top_k_heap_matches_full_sort_and_recency_scan() {
        let mut arena = ArenaState::new();
        let mut entries = Vec::with_capacity(20_003);
        for i in 0..20_000u32 {
            let name = if i % 17 == 0 {
                format!("report_alpha_{i}.md")
            } else if i % 13 == 0 {
                format!("report_{i:05}_summary.ts")
            } else {
                format!("unrelated_item_{i}.txt")
            };
            entries.push(RawScannedEntry {
                dir: format!("/Users/dev/dir_{}", i % 50),
                name,
                is_dir: false,
                mtime_sec: (i * 37) % 10_000,
            });
        }
        entries.push(RawScannedEntry {
            dir: "/Users/dev/a".into(),
            name: "report.md".into(),
            is_dir: false,
            mtime_sec: 5000,
        });
        entries.push(RawScannedEntry {
            dir: "/Users/dev/b".into(),
            name: "report".into(),
            is_dir: false,
            mtime_sec: 5000,
        });
        entries.push(RawScannedEntry {
            dir: "/Users/dev/c".into(),
            name: "report.ts".into(),
            is_dir: false,
            mtime_sec: 9000,
        });

        arena.replace_all(entries, 1.0);

        let top15 = search_arena(&arena, "report", 15, None, None);
        let all = search_arena(&arena, "report", 5000, None, None);
        assert_eq!(top15.items.len(), 15);
        assert_eq!(top15.items[0].name, "report.ts");
        assert_eq!(top15.items[0].mtime_ms, 9_000_000.0);
        assert_eq!(top15.items[1].name, "report");

        let top_paths: Vec<&str> = top15.items.iter().map(|i| i.path.as_str()).collect();
        let all_paths: Vec<&str> = all.items.iter().take(15).map(|i| i.path.as_str()).collect();
        assert_eq!(top_paths, all_paths);

        // Empty-query recency scan (extension + typeFilter)
        let md_top5 = search_arena(&arena, "", 5, Some(&vec![".md".to_string()]), Some("file"));
        assert_eq!(md_top5.items.len(), 5);
        for w in md_top5.items.windows(2) {
            assert!(w[0].mtime_ms >= w[1].mtime_ms);
            assert_eq!(w[0].mtime_ms, (w[0].mtime_sec as f64) * 1000.0);
            assert_eq!(w[0].extension, ".md");
        }

        // Empty-query typeFilter-only recency scan (`listRecentFiles` hot path)
        let recent_files = search_arena(&arena, "", 10, None, Some("file"));
        assert_eq!(recent_files.items.len(), 10);
        for w in recent_files.items.windows(2) {
            assert!(w[0].mtime_ms >= w[1].mtime_ms);
        }
    }

    #[test]
    fn high_limit_with_verify_exists_does_not_panic_and_enforces_ninth_token() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: "/Users/dev/a/b/c/d".into(),
                    name: "e_f_g_h_zebra.md".into(),
                    is_dir: false,
                    mtime_sec: 1000,
                },
                RawScannedEntry {
                    dir: "/Users/dev/a/b/c/d".into(),
                    name: "e_f_g_h_other.md".into(),
                    is_dir: false,
                    mtime_sec: 2000,
                },
            ],
            1.0,
        );

        // 9-token query: previously silently dropped tokens past #8.
        let res = search_arena(&arena, "a b c d e f g h zebra", 500, None, None);
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].name, "e_f_g_h_zebra.md");

        // limit = 500 with verify_exists = true previously panicked in clamp(min, max).
        let verified = search_arena_with_options(
            &arena,
            "zebra",
            &SearchArenaOptions {
                limit: 500,
                extensions: None,
                type_filter: None,
                enable_typo: true,
                verify_exists: true,
                verify_filter: None,
            },
        );
        assert!(verified.items.is_empty());
        assert_eq!(verified.stale_paths.len(), 1);
    }

    #[test]
    fn windows_backslash_paths_match_forward_and_backslash_queries() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: r"C:\Users\runner\AppData\Local\Temp\project\sub".into(),
                    name: "foo.ts".into(),
                    is_dir: false,
                    mtime_sec: 1000,
                },
                RawScannedEntry {
                    dir: r"C:\Users\runner\repo-1".into(),
                    name: "bar.rs".into(),
                    is_dir: false,
                    mtime_sec: 2000,
                },
            ],
            1.0,
        );

        let fwd = search_arena(&arena, "project/foo", 10, None, None);
        assert_eq!(fwd.items.len(), 1);
        assert_eq!(
            fwd.items[0].path,
            r"C:\Users\runner\AppData\Local\Temp\project\sub\foo.ts"
        );

        let bwd = search_arena(&arena, r"project\foo", 10, None, None);
        assert_eq!(bwd.items.len(), 1);
        assert_eq!(bwd.items[0].name, "foo.ts");

        let multi_seg = search_arena(&arena, "project/sub/foo", 10, None, None);
        assert_eq!(multi_seg.items.len(), 1);
        assert_eq!(multi_seg.items[0].name, "foo.ts");

        let trailing_fwd = search_arena(&arena, "repo-1/", 10, None, None);
        assert_eq!(trailing_fwd.items.len(), 1);
        assert_eq!(trailing_fwd.items[0].name, "bar.rs");

        let trailing_bwd = search_arena(&arena, r"repo-1\", 10, None, None);
        assert_eq!(trailing_bwd.items.len(), 1);
        assert_eq!(trailing_bwd.items[0].name, "bar.rs");

        let multi_tok = search_arena(&arena, "project/sub foo", 10, None, None);
        assert_eq!(multi_tok.items.len(), 1);
        assert_eq!(multi_tok.items[0].name, "foo.ts");
    }

    #[test]
    fn ascii_queries_match_non_ascii_filenames_and_paths_with_fuzzy_typo_and_cancellation() {
        let mut arena = ArenaState::new();
        arena.replace_all(
            vec![
                RawScannedEntry {
                    dir: "/Users/dev/文档/项目A".into(),
                    name: "季度FooBar报告.pdf".into(),
                    is_dir: false,
                    mtime_sec: 100,
                },
                RawScannedEntry {
                    dir: "/Users/dev/中文目录/core-app".into(),
                    name: "😀search_index_v2.ts".into(),
                    is_dir: false,
                    mtime_sec: 200,
                },
                RawScannedEntry {
                    dir: "/Users/dev/docs".into(),
                    name: "设计-report.md".into(),
                    is_dir: false,
                    mtime_sec: 300,
                },
                RawScannedEntry {
                    dir: "/Users/dev/apps/core-app/src".into(),
                    name: "search-index-service.ts".into(),
                    is_dir: false,
                    mtime_sec: 400,
                },
            ],
            1.0,
        );

        // (a) ASCII fuzzy query against CJK + ASCII filename (previously returned 0 due to empty q_chars!)
        let fb = search_arena(&arena, "fbr", 10, None, None);
        assert!(
            fb.items
                .iter()
                .any(|i| i.name == "季度FooBar报告.pdf" && i.match_kind == "fuzzy"),
            "ASCII fuzzy 'fbr' must match non-ASCII filename '季度FooBar报告.pdf', got {:?}",
            fb.items
        );
        let fb_hit = fb
            .items
            .iter()
            .find(|i| i.name == "季度FooBar报告.pdf")
            .unwrap();
        assert!(!fb_hit.matched_ranges.is_empty());

        // (a2) ASCII fuzzy against emoji-prefixed filename with exact UTF-16 ranges
        let si = search_arena(&arena, "siv2", 10, None, None);
        assert!(
            si.items.iter().any(|i| i.name == "😀search_index_v2.ts"),
            "ASCII fuzzy 'siv2' must match emoji filename, got {:?}",
            si.items
        );

        // (a3) ASCII typo query against non-ASCII filename (previously skipped due to empty typo_chars!)
        let typo = search_arena(&arena, "reprot", 10, None, None);
        assert!(
            typo.items
                .iter()
                .any(|i| i.name == "设计-report.md" && i.match_kind == "typo"),
            "ASCII typo 'reprot' must match non-ASCII filename '设计-report.md', got {:?}",
            typo.items
        );

        // (a4) ASCII path query against non-ASCII ancestor directory
        let path_non_ascii = search_arena(&arena, "core-app/siv2", 10, None, None);
        assert_eq!(path_non_ascii.items.len(), 1);
        assert_eq!(path_non_ascii.items[0].name, "😀search_index_v2.ts");

        // (b) Multi-segment path query across deep ancestors
        let deep_path = search_arena(&arena, "apps/core-app/search", 10, None, None);
        assert_eq!(deep_path.items.len(), 1);
        assert_eq!(deep_path.items[0].name, "search-index-service.ts");

        // (c) Multi-term space-separated AND matching across ASCII & non-ASCII
        let mt = search_arena(&arena, "search index", 10, None, None);
        assert_eq!(mt.items.len(), 2);
        let mt_cjk = search_arena(&arena, "文档 fbr", 10, None, None);
        assert_eq!(mt_cjk.items.len(), 1);
        assert_eq!(mt_cjk.items[0].name, "季度FooBar报告.pdf");

        // (d) Cooperative AtomicBool cancellation exits immediately
        let cancel = AtomicBool::new(true);
        let aborted = search_arena_with_options_cancellable(
            &arena,
            "search",
            &SearchArenaOptions::default(),
            Some(&cancel),
        );
        assert!(aborted.cancelled);
        assert!(aborted.items.is_empty());
    }
}
