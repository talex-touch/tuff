use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::time::Instant;

use crate::cjk_pinyin::{
    MAX_PINYIN_VARIANTS, build_pinyin_projection, contains_cjk, match_pinyin_heteronym,
};
use crate::fzf::{
    FzfScratch, find_ascii_ci, merge_ranges_tuples, score_fzf_ascii, score_fzf_subsequence,
    score_typo_ascii, score_typo_unicode, typo_budget_for_len,
};
use crate::string_pool::compute_char_mask_bytes;
use crate::top_k::{find_ci_utf16_range, prefix_ci_utf16_len, utf16_len};

const MAX_CATALOG_TOKENS: usize = 8;

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatalogItemInput {
    pub id: String,
    pub source: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub keywords: Vec<String>,
    pub category: Option<String>,
    pub pinned: bool,
    pub frecency: f64,
    pub usage_count: u32,
    pub last_used_ms: f64,
    pub priority: f64,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatalogSearchOptions {
    pub limit: usize,
    pub sources: Option<Vec<String>>,
    pub now_ms: Option<f64>,
    pub enable_typo: bool,
    pub pin_first: bool,
    pub completion_boosts: Vec<(String, f64)>,
}

impl Default for CatalogSearchOptions {
    fn default() -> Self {
        Self {
            limit: 50,
            sources: None,
            now_ms: None,
            enable_typo: true,
            pin_first: true,
            completion_boosts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatalogSearchHit {
    pub id: String,
    pub source: String,
    pub title: String,
    pub score: f64,
    pub match_score: f64,
    pub frecency_score: f64,
    pub completion_boost: f64,
    pub pinned: bool,
    pub match_kind: String,
    pub matched_ranges: Vec<Vec<u32>>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatalogSearchOutcome {
    pub items: Vec<CatalogSearchHit>,
    pub total_items: usize,
    pub evaluated: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatalogStats {
    pub total_items: usize,
    pub pinned_count: usize,
    pub source_counts: HashMap<String, usize>,
    pub memory_bytes: usize,
}

#[derive(Debug, Clone)]
struct IndexedKeyword {
    lower: String,
    is_ascii: bool,
    mask: u64,
    py_init: String,
    py_full: String,
    has_pinyin: bool,
}

#[derive(Debug, Clone)]
struct CatalogEntry {
    id: String,
    source: String,
    title: String,
    title_lower: String,
    title_compact: String,
    title_is_ascii: bool,
    title_mask: u64,
    title_py_init: String,
    title_py_full: String,
    title_has_pinyin: bool,
    subtitle_lower: String,
    subtitle_is_ascii: bool,
    subtitle_mask: u64,
    keywords: Vec<IndexedKeyword>,
    combined_mask: u64,
    category: Option<String>,
    pinned: bool,
    frecency: f64,
    usage_count: u32,
    last_used_ms: f64,
    priority: f64,
}

impl CatalogEntry {
    fn from_input(input: CatalogItemInput) -> Self {
        let title_lower = input.title.to_lowercase();
        let title_compact: String = title_lower.chars().filter(|c| !c.is_whitespace()).collect();
        let title_is_ascii = input.title.is_ascii();
        let mut title_mask = compute_char_mask_bytes(title_lower.as_bytes());
        let (title_py_init, title_py_full, title_has_pinyin) =
            if !title_is_ascii && contains_cjk(&input.title) {
                let proj = build_pinyin_projection(&input.title);
                if proj.has_cjk {
                    title_mask |= compute_char_mask_bytes(proj.full.as_bytes());
                    (proj.initials, proj.full, true)
                } else {
                    (String::new(), String::new(), false)
                }
            } else {
                (String::new(), String::new(), false)
            };

        let subtitle_lower = input
            .subtitle
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let subtitle_is_ascii = subtitle_lower.is_ascii();
        let subtitle_mask = compute_char_mask_bytes(subtitle_lower.as_bytes());

        let mut combined_mask = title_mask | subtitle_mask;
        let mut seen_kw = HashSet::with_capacity(input.keywords.len());
        let mut keywords = Vec::with_capacity(input.keywords.len());
        for raw_kw in input.keywords {
            let trimmed = raw_kw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_lowercase();
            if !seen_kw.insert(lower.clone()) {
                continue;
            }
            let is_ascii = lower.is_ascii();
            let mut mask = compute_char_mask_bytes(lower.as_bytes());
            let (py_init, py_full, has_pinyin) = if !is_ascii && contains_cjk(trimmed) {
                let proj = build_pinyin_projection(trimmed);
                if proj.has_cjk {
                    mask |= compute_char_mask_bytes(proj.full.as_bytes());
                    (proj.initials, proj.full, true)
                } else {
                    (String::new(), String::new(), false)
                }
            } else {
                (String::new(), String::new(), false)
            };
            combined_mask |= mask;
            keywords.push(IndexedKeyword {
                lower,
                is_ascii,
                mask,
                py_init,
                py_full,
                has_pinyin,
            });
        }

        Self {
            id: input.id,
            source: input.source,
            title: input.title,
            title_lower,
            title_compact,
            title_is_ascii,
            title_mask,
            title_py_init,
            title_py_full,
            title_has_pinyin,
            subtitle_lower,
            subtitle_is_ascii,
            subtitle_mask,
            keywords,
            combined_mask,
            category: input.category,
            pinned: input.pinned,
            frecency: if input.frecency.is_finite() && input.frecency > 0.0 {
                input.frecency
            } else {
                0.0
            },
            usage_count: input.usage_count,
            last_used_ms: if input.last_used_ms.is_finite() {
                input.last_used_ms
            } else {
                0.0
            },
            priority: if input.priority.is_finite() {
                input.priority
            } else {
                0.0
            },
        }
    }

    fn effective_frecency(&self, now_ms: f64) -> f64 {
        if self.frecency > 0.0 {
            return self.frecency;
        }
        if self.usage_count == 0 {
            return 0.0;
        }
        let age_days = if self.last_used_ms > 0.0 && now_ms > self.last_used_ms {
            (now_ms - self.last_used_ms) / 86_400_000.0
        } else {
            0.0
        };
        (self.usage_count as f64).ln_1p() * (-0.05 * age_days).exp()
    }

    fn approx_memory_bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.id.capacity()
            + self.source.capacity()
            + self.title.capacity()
            + self.title_lower.capacity()
            + self.title_compact.capacity()
            + self.title_py_init.capacity()
            + self.title_py_full.capacity()
            + self.subtitle_lower.capacity()
            + self.category.as_ref().map_or(0, String::capacity)
            + self
                .keywords
                .iter()
                .map(|k| {
                    std::mem::size_of::<IndexedKeyword>()
                        + k.lower.capacity()
                        + k.py_init.capacity()
                        + k.py_full.capacity()
                })
                .sum::<usize>()
    }
}

#[derive(Clone, Copy)]
struct CatalogHeapItem {
    entry_idx: usize,
    pinned_tier: bool,
    final_score: f64,
    match_score: f64,
    frecency_score: f64,
    completion_boost: f64,
    match_kind: &'static str,
}

impl PartialEq for CatalogHeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.pinned_tier == other.pinned_tier
            && self.final_score.total_cmp(&other.final_score) == Ordering::Equal
            && self.entry_idx == other.entry_idx
    }
}

impl Eq for CatalogHeapItem {}

impl PartialOrd for CatalogHeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for CatalogHeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        // Inverted for min-heap via BinaryHeap: worst item compares `Greater`.
        other
            .pinned_tier
            .cmp(&self.pinned_tier)
            .then_with(|| other.final_score.total_cmp(&self.final_score))
            .then_with(|| other.match_score.total_cmp(&self.match_score))
            .then_with(|| self.entry_idx.cmp(&other.entry_idx))
    }
}

fn push_catalog_top_k(heap: &mut BinaryHeap<CatalogHeapItem>, limit: usize, item: CatalogHeapItem) {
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

fn score_pinyin_strings(raw: &str, py_init: &str, py_full: &str, q_lower: &str) -> Option<f64> {
    if py_init.is_empty() {
        return None;
    }
    for v in py_init.split('|') {
        if v == q_lower {
            return Some(0.93);
        }
        if v.starts_with(q_lower) {
            return Some(0.91);
        }
        if v.contains(q_lower) {
            return Some(0.84);
        }
    }
    for v in py_full.split('|') {
        if v == q_lower {
            return Some(0.93);
        }
        if v.starts_with(q_lower) {
            return Some(0.90);
        }
        if v.contains(q_lower) {
            return Some(0.82);
        }
    }
    if py_full.bytes().filter(|&b| b == b'|').count() + 1 >= MAX_PINYIN_VARIANTS
        && let Some((s, _)) = match_pinyin_heteronym(raw, q_lower, false)
    {
        return Some(s);
    }
    None
}

fn score_single_token_on_entry(
    entry: &CatalogEntry,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    q_mask: u64,
    scratch: &mut FzfScratch,
) -> Option<(f64, &'static str)> {
    let mut best: Option<(f64, &'static str)> = None;
    #[inline]
    fn update_best(best: &mut Option<(f64, &'static str)>, score: f64, kind: &'static str) {
        if best.is_none_or(|(bs, _)| score > bs) {
            *best = Some((score, kind));
        }
    }

    // 1. Title evaluation (highest weight)
    if (entry.title_mask & q_mask) == q_mask {
        if entry.title_lower == q_lower || entry.title_compact == q_lower {
            return Some((1.0, "exact"));
        }
        if entry.title_lower.starts_with(q_lower) || entry.title_compact.starts_with(q_lower) {
            update_best(&mut best, 0.97, "prefix");
        } else if let Some(pos) = entry.title_lower.find(q_lower) {
            let s = (0.92 - (pos as f64) * 0.002).max(0.82);
            update_best(&mut best, s, "substring");
        } else if entry.title_has_pinyin
            && q_is_ascii
            && let Some(ps) = score_pinyin_strings(
                &entry.title,
                &entry.title_py_init,
                &entry.title_py_full,
                q_lower,
            )
        {
            update_best(&mut best, ps, "pinyin");
        } else if entry.title_is_ascii && q_is_ascii {
            if let Some((fz, _)) =
                score_fzf_ascii(entry.title.as_bytes(), q_lower.as_bytes(), false, scratch)
            {
                update_best(&mut best, fz * 0.85, "fuzzy");
            }
        } else if let Some((fz, _)) =
            score_fzf_subsequence(&entry.title, q_chars, q_lower, false, scratch)
        {
            update_best(&mut best, fz * 0.85, "fuzzy");
        }
    }

    if best.is_some_and(|(s, _)| s >= 0.97) {
        return best;
    }

    // 2. Keywords / aliases evaluation
    for kw in &entry.keywords {
        if (kw.mask & q_mask) != q_mask {
            continue;
        }
        if kw.lower == q_lower {
            return Some((0.99, "exact"));
        }
        if kw.lower.starts_with(q_lower) {
            update_best(&mut best, 0.95, "prefix");
            continue;
        }
        if let Some(pos) = kw.lower.find(q_lower) {
            let s = (0.90 - (pos as f64) * 0.002).max(0.80);
            update_best(&mut best, s, "substring");
            continue;
        }
        if kw.has_pinyin
            && q_is_ascii
            && let Some(ps) = score_pinyin_strings(&kw.lower, &kw.py_init, &kw.py_full, q_lower)
        {
            update_best(&mut best, ps * 0.98, "pinyin");
            continue;
        }
        if kw.is_ascii && q_is_ascii {
            if let Some((fz, _)) =
                score_fzf_ascii(kw.lower.as_bytes(), q_lower.as_bytes(), false, scratch)
            {
                update_best(&mut best, fz * 0.82, "fuzzy");
            }
        } else if let Some((fz, _)) =
            score_fzf_subsequence(&kw.lower, q_chars, q_lower, false, scratch)
        {
            update_best(&mut best, fz * 0.82, "fuzzy");
        }
    }

    // 3. Subtitle fallback
    if best.is_none_or(|(s, _)| s < 0.78)
        && !entry.subtitle_lower.is_empty()
        && (entry.subtitle_mask & q_mask) == q_mask
    {
        if entry.subtitle_lower.starts_with(q_lower) {
            update_best(&mut best, 0.78, "substring");
        } else if entry.subtitle_is_ascii && q_is_ascii {
            if find_ascii_ci(entry.subtitle_lower.as_bytes(), q_lower.as_bytes()).is_some() {
                update_best(&mut best, 0.74, "substring");
            }
        } else if entry.subtitle_lower.contains(q_lower) {
            update_best(&mut best, 0.74, "substring");
        }
    }

    best
}

fn score_typo_on_entry(
    entry: &CatalogEntry,
    q_lower: &str,
    q_chars: &[char],
    q_is_ascii: bool,
    q_mask: u64,
    max_dist: usize,
) -> Option<f64> {
    let mut best: Option<f64> = None;

    if (q_mask & !entry.title_mask).count_ones() as usize <= max_dist {
        let s = if entry.title_is_ascii && q_is_ascii {
            score_typo_ascii(entry.title.as_bytes(), q_lower.as_bytes(), max_dist)
                .map(|(s, _, _)| s)
        } else {
            score_typo_unicode(&entry.title, q_chars, max_dist, false).map(|(s, _)| s)
        };
        if let Some(v) = s {
            best = Some(v);
        }
    }

    for kw in &entry.keywords {
        if (q_mask & !kw.mask).count_ones() as usize > max_dist {
            continue;
        }
        let s = if kw.is_ascii && q_is_ascii {
            score_typo_ascii(kw.lower.as_bytes(), q_lower.as_bytes(), max_dist)
                .map(|(s, _, _)| s * 0.97)
        } else {
            score_typo_unicode(&kw.lower, q_chars, max_dist, false).map(|(s, _)| s * 0.97)
        };
        if let Some(v) = s
            && best.is_none_or(|b| v > b)
        {
            best = Some(v);
        }
    }

    best
}

fn compute_title_ranges(
    entry: &CatalogEntry,
    match_kind: &'static str,
    q_lower: &str,
    q_chars: &[char],
    scratch: &mut FzfScratch,
) -> Vec<Vec<u32>> {
    match match_kind {
        "exact" => {
            if entry.title_lower == q_lower || entry.title_compact == q_lower {
                let len = utf16_len(&entry.title);
                if len > 0 {
                    return vec![vec![0, len]];
                }
            }
            find_ci_utf16_range(&entry.title, q_lower)
                .map(|(s, e)| vec![vec![s, e]])
                .unwrap_or_default()
        }
        "prefix" => {
            if entry.title_lower.starts_with(q_lower) {
                let end = prefix_ci_utf16_len(&entry.title, q_lower);
                if end > 0 {
                    return vec![vec![0, end]];
                }
            }
            find_ci_utf16_range(&entry.title, q_lower)
                .map(|(s, e)| vec![vec![s, e]])
                .unwrap_or_default()
        }
        "substring" => find_ci_utf16_range(&entry.title, q_lower)
            .map(|(s, e)| vec![vec![s, e]])
            .unwrap_or_default(),
        "pinyin" => crate::cjk_pinyin::compute_pinyin_match_spans(&entry.title, q_lower),
        "fuzzy" => score_fzf_subsequence(&entry.title, q_chars, q_lower, true, scratch)
            .map(|(_, ranges)| ranges)
            .unwrap_or_default(),
        "multi_token" => {
            let mut spans: Vec<(u32, u32)> = Vec::new();
            for tok in q_lower.split_whitespace().take(MAX_CATALOG_TOKENS) {
                if let Some((s, e)) = find_ci_utf16_range(&entry.title, tok) {
                    spans.push((s, e));
                } else if entry.title_has_pinyin && tok.is_ascii() {
                    for r in crate::cjk_pinyin::compute_pinyin_match_spans(&entry.title, tok) {
                        if r.len() == 2 {
                            spans.push((r[0], r[1]));
                        }
                    }
                } else {
                    let tc: Vec<char> = if tok.is_ascii() {
                        Vec::new()
                    } else {
                        tok.chars().collect()
                    };
                    if let Some((_, ranges)) =
                        score_fzf_subsequence(&entry.title, &tc, tok, true, scratch)
                    {
                        for r in ranges {
                            if r.len() == 2 {
                                spans.push((r[0], r[1]));
                            }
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
            score_typo_unicode(&entry.title, &chars_vec, max_dist, true)
                .map(|(_, ranges)| ranges)
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// High-speed in-memory unified catalog for apps, bookmarks, quicklinks, static plugin
/// features, and commands. Delivers sub-1ms top-K search with multi-token, pinyin, fzf,
/// typo tolerance, frecency, completion boost, and pin partitioning.
#[derive(Debug, Default)]
pub struct UnifiedCatalog {
    entries: Vec<CatalogEntry>,
    id_to_index: HashMap<String, usize>,
    /// prefix_lower -> (item_id -> completion weight)
    completions: HashMap<String, HashMap<String, f64>>,
}

impl UnifiedCatalog {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn upsert_items(&mut self, items: Vec<CatalogItemInput>) -> usize {
        for item in items {
            let entry = CatalogEntry::from_input(item);
            if let Some(&idx) = self.id_to_index.get(&entry.id) {
                self.entries[idx] = entry;
            } else {
                let idx = self.entries.len();
                self.id_to_index.insert(entry.id.clone(), idx);
                self.entries.push(entry);
            }
        }
        self.entries.len()
    }

    pub fn replace_source(&mut self, source: &str, items: Vec<CatalogItemInput>) -> usize {
        self.clear_source(source);
        self.upsert_items(items)
    }

    pub fn remove_items(&mut self, ids: &[String]) -> usize {
        let mut removed = 0usize;
        for id in ids {
            if let Some(idx) = self.id_to_index.remove(id) {
                removed += 1;
                let last_idx = self.entries.len() - 1;
                self.entries.swap_remove(idx);
                if idx < last_idx {
                    let moved_id = self.entries[idx].id.clone();
                    self.id_to_index.insert(moved_id, idx);
                }
            }
        }
        removed
    }

    pub fn clear_source(&mut self, source: &str) -> usize {
        let before = self.entries.len();
        self.entries.retain(|e| e.source != source);
        let removed = before - self.entries.len();
        if removed > 0 {
            self.rebuild_index();
        }
        removed
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.id_to_index.clear();
    }

    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> bool {
        if let Some(&idx) = self.id_to_index.get(id) {
            self.entries[idx].pinned = pinned;
            true
        } else {
            false
        }
    }

    pub fn update_usage(
        &mut self,
        id: &str,
        usage_count: u32,
        last_used_ms: f64,
        frecency: Option<f64>,
    ) -> bool {
        if let Some(&idx) = self.id_to_index.get(id) {
            let e = &mut self.entries[idx];
            e.usage_count = usage_count;
            if last_used_ms.is_finite() {
                e.last_used_ms = last_used_ms;
            }
            if let Some(f) = frecency {
                e.frecency = if f.is_finite() && f > 0.0 { f } else { 0.0 };
            }
            true
        } else {
            false
        }
    }

    pub fn record_completion(&mut self, prefix: &str, id: &str, weight: f64) {
        let key = prefix.trim().to_lowercase();
        if key.is_empty() || id.is_empty() || !weight.is_finite() {
            return;
        }
        self.completions
            .entry(key)
            .or_default()
            .insert(id.to_owned(), weight.clamp(0.0, 1.0));
    }

    pub fn clear_completions(&mut self) {
        self.completions.clear();
    }

    fn rebuild_index(&mut self) {
        self.id_to_index.clear();
        self.id_to_index.reserve(self.entries.len());
        for (idx, entry) in self.entries.iter().enumerate() {
            self.id_to_index.insert(entry.id.clone(), idx);
        }
    }

    pub fn stats(&self) -> CatalogStats {
        let mut pinned_count = 0usize;
        let mut source_counts: HashMap<String, usize> = HashMap::new();
        let mut memory_bytes = std::mem::size_of::<Self>()
            + self.id_to_index.capacity() * (std::mem::size_of::<String>() + 16);
        for entry in &self.entries {
            if entry.pinned {
                pinned_count += 1;
            }
            *source_counts.entry(entry.source.clone()).or_insert(0) += 1;
            memory_bytes += entry.approx_memory_bytes();
        }
        CatalogStats {
            total_items: self.entries.len(),
            pinned_count,
            source_counts,
            memory_bytes,
        }
    }

    pub fn search(&self, query: &str, options: &CatalogSearchOptions) -> CatalogSearchOutcome {
        let started = Instant::now();
        let limit = options.limit;
        if limit == 0 || self.entries.is_empty() {
            return CatalogSearchOutcome {
                items: Vec::new(),
                total_items: self.entries.len(),
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        let trimmed = query.trim();
        let q_lower = trimmed.to_lowercase();
        let source_filter: Option<HashSet<&str>> = options
            .sources
            .as_ref()
            .filter(|v| !v.is_empty())
            .map(|v| v.iter().map(String::as_str).collect());
        let now_ms = options.now_ms.unwrap_or(0.0);

        // Merge stored prefix completion boosts + per-query completion boosts.
        let mut boost_map: HashMap<&str, f64> = HashMap::new();
        if !q_lower.is_empty() {
            if let Some(exact_map) = self.completions.get(&q_lower) {
                for (id, &w) in exact_map {
                    boost_map.insert(id.as_str(), w);
                }
            }
            for (prefix, map) in &self.completions {
                if prefix.len() > q_lower.len() && prefix.starts_with(&q_lower) {
                    let decay = (q_lower.len() as f64 / prefix.len() as f64).clamp(0.4, 0.95);
                    for (id, &w) in map {
                        let scaled = w * decay;
                        let entry = boost_map.entry(id.as_str()).or_insert(0.0);
                        if scaled > *entry {
                            *entry = scaled;
                        }
                    }
                }
            }
        }
        for (id, w) in &options.completion_boosts {
            if w.is_finite() && *w > 0.0 {
                let entry = boost_map.entry(id.as_str()).or_insert(0.0);
                if *w > *entry {
                    *entry = *w;
                }
            }
        }

        let mut heap: BinaryHeap<CatalogHeapItem> = BinaryHeap::with_capacity(limit.min(256) + 1);
        let mut evaluated = 0usize;

        // Empty query: return pinned items first, then highest frecency/priority items.
        if q_lower.is_empty() {
            for (idx, entry) in self.entries.iter().enumerate() {
                if let Some(ref sf) = source_filter
                    && !sf.contains(entry.source.as_str())
                {
                    continue;
                }
                evaluated += 1;
                let frec = entry.effective_frecency(now_ms);
                let comp = boost_map
                    .get(entry.id.as_str())
                    .copied()
                    .unwrap_or(0.0)
                    .clamp(0.0, 0.35);
                let final_score = 0.5
                    + (frec.ln_1p() * 0.08).clamp(0.0, 0.35)
                    + comp
                    + entry.priority.clamp(-0.1, 0.1);
                push_catalog_top_k(
                    &mut heap,
                    limit,
                    CatalogHeapItem {
                        entry_idx: idx,
                        pinned_tier: options.pin_first && entry.pinned,
                        final_score,
                        match_score: 0.5,
                        frecency_score: frec,
                        completion_boost: comp,
                        match_kind: "browse",
                    },
                );
            }
            let sorted = heap.into_sorted_vec();
            let items = sorted
                .into_iter()
                .map(|c| {
                    let e = &self.entries[c.entry_idx];
                    CatalogSearchHit {
                        id: e.id.clone(),
                        source: e.source.clone(),
                        title: e.title.clone(),
                        score: c.final_score,
                        match_score: c.match_score,
                        frecency_score: c.frecency_score,
                        completion_boost: c.completion_boost,
                        pinned: e.pinned,
                        match_kind: c.match_kind.to_string(),
                        matched_ranges: Vec::new(),
                    }
                })
                .collect();
            return CatalogSearchOutcome {
                items,
                total_items: self.entries.len(),
                evaluated,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        let q_is_ascii = q_lower.is_ascii();
        let q_chars: Vec<char> = if q_is_ascii {
            Vec::new()
        } else {
            q_lower.chars().collect()
        };
        let q_mask = compute_char_mask_bytes(q_lower.as_bytes());

        struct Tok<'a> {
            lower: &'a str,
            chars: Vec<char>,
            is_ascii: bool,
            mask: u64,
        }
        let tokens: Vec<Tok<'_>> = q_lower
            .split_whitespace()
            .take(MAX_CATALOG_TOKENS)
            .map(|t| {
                let is_ascii = t.is_ascii();
                Tok {
                    lower: t,
                    chars: if is_ascii {
                        Vec::new()
                    } else {
                        t.chars().collect()
                    },
                    is_ascii,
                    mask: compute_char_mask_bytes(t.as_bytes()),
                }
            })
            .collect();
        let is_multi_token = tokens.len() >= 2;
        let all_tokens_mask: u64 = tokens.iter().fold(0u64, |acc, t| acc | t.mask);

        let mut scratch = FzfScratch::new();
        let mut matched_indices: HashSet<usize> = HashSet::new();

        for (idx, entry) in self.entries.iter().enumerate() {
            if let Some(ref sf) = source_filter
                && !sf.contains(entry.source.as_str())
            {
                continue;
            }

            let req_mask = if is_multi_token {
                all_tokens_mask
            } else {
                q_mask
            };
            if (entry.combined_mask & req_mask) != req_mask {
                continue;
            }
            evaluated += 1;

            let hit = if is_multi_token {
                // Check literal phrase first, then multi-token AND across title/keywords/subtitle
                let literal = if (entry.combined_mask & q_mask) == q_mask {
                    score_single_token_on_entry(
                        entry,
                        &q_lower,
                        &q_chars,
                        q_is_ascii,
                        q_mask,
                        &mut scratch,
                    )
                } else {
                    None
                };
                if literal.is_some_and(|(s, _)| s >= 0.92) {
                    literal
                } else {
                    let mut sum = 0.0;
                    let mut ok = true;
                    for tok in &tokens {
                        if let Some((s, _)) = score_single_token_on_entry(
                            entry,
                            tok.lower,
                            &tok.chars,
                            tok.is_ascii,
                            tok.mask,
                            &mut scratch,
                        ) {
                            sum += s;
                        } else {
                            ok = false;
                            break;
                        }
                    }
                    if ok {
                        let avg = sum / (tokens.len() as f64);
                        let mt_score = (0.78 + avg * 0.16).min(0.95);
                        match literal {
                            Some((ls, lk)) if ls >= mt_score => Some((ls, lk)),
                            _ => Some((mt_score, "multi_token")),
                        }
                    } else {
                        literal
                    }
                }
            } else {
                score_single_token_on_entry(
                    entry,
                    &q_lower,
                    &q_chars,
                    q_is_ascii,
                    q_mask,
                    &mut scratch,
                )
            };

            if let Some((match_score, match_kind)) = hit {
                let frec = entry.effective_frecency(now_ms);
                let frec_bonus = (frec.ln_1p() * 0.04).clamp(0.0, 0.15);
                let comp = boost_map
                    .get(entry.id.as_str())
                    .copied()
                    .unwrap_or(0.0)
                    .clamp(0.0, 0.35);
                let final_score = match_score + frec_bonus + comp + entry.priority.clamp(-0.1, 0.1);
                matched_indices.insert(idx);
                push_catalog_top_k(
                    &mut heap,
                    limit,
                    CatalogHeapItem {
                        entry_idx: idx,
                        pinned_tier: options.pin_first && entry.pinned,
                        final_score,
                        match_score,
                        frecency_score: frec,
                        completion_boost: comp,
                        match_kind,
                    },
                );
            }
        }

        // Typo fallback tier when higher tiers return fewer than `limit` items.
        let q_char_len = if q_is_ascii {
            q_lower.len()
        } else {
            q_chars.len()
        };
        let max_dist = typo_budget_for_len(q_char_len);
        if options.enable_typo && !is_multi_token && max_dist > 0 && heap.len() < limit {
            for (idx, entry) in self.entries.iter().enumerate() {
                if matched_indices.contains(&idx) {
                    continue;
                }
                if let Some(ref sf) = source_filter
                    && !sf.contains(entry.source.as_str())
                {
                    continue;
                }
                if (q_mask & !entry.combined_mask).count_ones() as usize > max_dist {
                    continue;
                }
                evaluated += 1;
                if let Some(match_score) =
                    score_typo_on_entry(entry, &q_lower, &q_chars, q_is_ascii, q_mask, max_dist)
                {
                    let frec = entry.effective_frecency(now_ms);
                    let frec_bonus = (frec.ln_1p() * 0.04).clamp(0.0, 0.15);
                    let comp = boost_map
                        .get(entry.id.as_str())
                        .copied()
                        .unwrap_or(0.0)
                        .clamp(0.0, 0.35);
                    let final_score =
                        match_score + frec_bonus + comp + entry.priority.clamp(-0.1, 0.1);
                    push_catalog_top_k(
                        &mut heap,
                        limit,
                        CatalogHeapItem {
                            entry_idx: idx,
                            pinned_tier: options.pin_first && entry.pinned,
                            final_score,
                            match_score,
                            frecency_score: frec,
                            completion_boost: comp,
                            match_kind: "typo",
                        },
                    );
                }
            }
        }

        let sorted = heap.into_sorted_vec();
        let items = sorted
            .into_iter()
            .map(|c| {
                let e = &self.entries[c.entry_idx];
                let ranges =
                    compute_title_ranges(e, c.match_kind, &q_lower, &q_chars, &mut scratch);
                CatalogSearchHit {
                    id: e.id.clone(),
                    source: e.source.clone(),
                    title: e.title.clone(),
                    score: c.final_score,
                    match_score: c.match_score,
                    frecency_score: c.frecency_score,
                    completion_boost: c.completion_boost,
                    pinned: e.pinned,
                    match_kind: c.match_kind.to_string(),
                    matched_ranges: ranges,
                }
            })
            .collect();

        CatalogSearchOutcome {
            items,
            total_items: self.entries.len(),
            evaluated,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_item(id: &str, source: &str, title: &str, keywords: &[&str]) -> CatalogItemInput {
        CatalogItemInput {
            id: id.into(),
            source: source.into(),
            title: title.into(),
            subtitle: None,
            keywords: keywords.iter().map(|s| (*s).to_string()).collect(),
            category: None,
            pinned: false,
            frecency: 0.0,
            usage_count: 0,
            last_used_ms: 0.0,
            priority: 0.0,
        }
    }

    #[test]
    fn supports_exact_pinyin_multi_token_typo_frecency_completion_and_pin_partition() {
        let mut cat = UnifiedCatalog::new();
        let mut wechat = mk_item(
            "app:wechat",
            "app",
            "微信",
            &["WeChat", "com.tencent.xinWeChat"],
        );
        wechat.usage_count = 40;
        wechat.last_used_ms = 1_700_000_000_000.0;

        let mut pinned_cmd = mk_item(
            "cmd:wx-note",
            "command",
            "微信快捷笔记",
            &["wechat quick note"],
        );
        pinned_cmd.pinned = true;

        let vscode = mk_item(
            "app:vscode",
            "app",
            "Visual Studio Code",
            &["code", "editor", "com.microsoft.VSCode"],
        );
        let chrome = mk_item("app:chrome", "app", "Google Chrome", &["browser"]);
        let bank_bm = mk_item("bm:cqyh", "bookmark", "重庆银行官网", &["bank"]);

        cat.upsert_items(vec![wechat, pinned_cmd, vscode, chrome, bank_bm]);

        // Pin partition puts pinned match strictly before higher-score unpinned match
        let opts = CatalogSearchOptions {
            now_ms: Some(1_700_000_000_000.0),
            ..CatalogSearchOptions::default()
        };
        let wx = cat.search("wx", &opts);
        assert_eq!(wx.items.len(), 2);
        assert_eq!(wx.items[0].id, "cmd:wx-note");
        assert!(wx.items[0].pinned);
        assert_eq!(wx.items[1].id, "app:wechat");

        // Multi-heteronym pinyin
        let bank = cat.search("chongqingyinxing", &opts);
        assert_eq!(bank.items.len(), 1);
        assert_eq!(bank.items[0].id, "bm:cqyh");
        assert_eq!(bank.items[0].matched_ranges, vec![vec![0, 4]]);

        // Multi-token AND
        let vsc = cat.search("visual code", &opts);
        assert_eq!(vsc.items.len(), 1);
        assert_eq!(vsc.items[0].id, "app:vscode");

        // Typo tolerance
        let chr = cat.search("chrone", &opts);
        assert!(
            chr.items
                .iter()
                .any(|h| h.id == "app:chrome" && h.match_kind == "typo")
        );

        // Completion boost promotes chosen item above high-frecency unpinned rivals while pin partition keeps pinned first
        cat.record_completion("ch", "app:chrome", 0.30);
        let boosted_pinned = cat.search("ch", &opts);
        assert_eq!(boosted_pinned.items[0].id, "cmd:wx-note");
        assert_eq!(boosted_pinned.items[1].id, "app:chrome");
        assert!(boosted_pinned.items[1].completion_boost >= 0.25);

        let boosted_unpinned = cat.search(
            "ch",
            &CatalogSearchOptions {
                pin_first: false,
                ..opts.clone()
            },
        );
        assert_eq!(boosted_unpinned.items[0].id, "app:chrome");
        assert!(boosted_unpinned.items[0].completion_boost >= 0.25);

        // Source replacement removes only that source
        cat.replace_source("bookmark", vec![]);
        assert_eq!(cat.stats().total_items, 4);
    }
}
