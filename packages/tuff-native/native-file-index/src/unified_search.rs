use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::cjk_pinyin::{
    MAX_PINYIN_VARIANTS, build_pinyin_projection, compute_pinyin_match_spans, contains_cjk,
    match_pinyin_heteronym,
};
use crate::fzf::{
    FzfScratch, find_ascii_ci, merge_ranges_tuples, score_fzf_ascii, score_fzf_subsequence,
    score_typo_ascii_with_floor, score_typo_unicode, typo_budget_for_len,
};
use crate::search_pool::SearchPool;
use crate::string_pool::{Utf8Slab, compute_char_mask_bytes};
use crate::top_k::{find_ci_utf16_range, prefix_ci_utf16_len, utf16_len};

pub const PROVIDER_BIT_FILE: u64 = 1 << 0;
pub const PROVIDER_BIT_APP: u64 = 1 << 1;
pub const PROVIDER_BIT_PLUGIN_FEATURE: u64 = 1 << 2;
pub const PROVIDER_BIT_PLUGIN_ENTITY: u64 = 1 << 3;
pub const PROVIDER_BIT_COMMAND: u64 = 1 << 4;
pub const PROVIDER_BIT_CONVERSATION: u64 = 1 << 5;

pub const MAX_UNIFIED_SEARCH_LIMIT: usize = 500;
const MAX_UNIFIED_TOKENS: usize = 8;
const PARALLEL_SCAN_THRESHOLD: usize = 8_192;

// Exact Tuff scoring constants aligned with `apps/core-app/.../sort/tuff-sorter.ts`.
const MATCH_SCORE_MULTIPLIER: f64 = 20_000.0;
const FREQUENCY_SCORE_MULTIPLIER: f64 = 120_000.0;
const RECENCY_SCORE_MULTIPLIER: f64 = 500.0;
const KIND_SCORE_MULTIPLIER: f64 = 300.0;
const APP_TITLE_PREFIX_INTENT_BONUS: f64 = 480_000.0;
const APP_TITLE_SUBSTRING_INTENT_BONUS: f64 = 180_000.0;
const APP_EXACT_TOKEN_INTENT_BONUS: f64 = 6_200_000.0;
const APP_PREFIX_TOKEN_INTENT_BONUS: f64 = 5_700_000.0;
const MAX_META_PRIORITY: f64 = 500.0;
const LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP: f64 = 160.0;
const LOW_CONFIDENCE_FEATURE_FREQUENCY_CAP: f64 = 18.0;
const LOW_CONFIDENCE_FEATURE_RECENCY_CAP: f64 = 1.0;

const FILE_STEM_EXACT_MATCH_SCORE: f64 = 420.0;
const FILE_STEM_PREFIX_MATCH_SCORE: f64 = 250.0;
const FILE_STEM_SUBSTRING_MATCH_SCORE: f64 = 150.0;
const FILE_EXTENSION_ONLY_MATCH_SCORE: f64 = 40.0;

const FLAG_DELETED: u16 = 1 << 0;
const FLAG_PINNED: u16 = 1 << 1;
const FLAG_TITLE_ASCII: u16 = 1 << 2;
const FLAG_TITLE_HAS_PINYIN: u16 = 1 << 3;
const FLAG_SUBTITLE_ASCII: u16 = 1 << 4;
const FLAG_HAS_SUBTITLE: u16 = 1 << 5;

const ALIAS_FLAG_ASCII: u16 = 1 << 0;
const ALIAS_FLAG_PINYIN: u16 = 1 << 1;

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct UnifiedItemInput {
    pub id: String,
    pub provider_bit: u64,
    pub title: String,
    pub subtitle: Option<String>,
    pub aliases: Vec<String>,
    pub kind_bias: Option<f64>,
    pub usage_score: f64,
    pub recency_ms: f64,
    pub pinned: bool,
    pub completion_count: u16,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct UnifiedSearchOptions {
    pub provider_mask: u64,
    pub limit: usize,
    pub min_score: f64,
    pub now_ms: Option<f64>,
    pub enable_typo: bool,
    pub pin_first: bool,
}

impl Default for UnifiedSearchOptions {
    fn default() -> Self {
        Self {
            provider_mask: u64::MAX,
            limit: 50,
            min_score: 0.0,
            now_ms: None,
            enable_typo: true,
            pin_first: true,
        }
    }
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct UnifiedSearchHit {
    pub id: String,
    pub provider_bit: u64,
    pub title: String,
    pub subtitle: String,
    pub score: f64,
    pub match_score: f64,
    pub match_kind: String,
    pub matched_ranges: Vec<Vec<u32>>,
    pub pinned: bool,
    pub kind_bias: f64,
    pub usage_score: f64,
    pub recency_ms: f64,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct UnifiedSearchOutcome {
    pub items: Vec<UnifiedSearchHit>,
    pub total_indexed: usize,
    pub evaluated_candidates: usize,
    pub bitmap_rejected: usize,
    pub duration_ms: f64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct UnifiedArenaStats {
    pub total_items: usize,
    pub pinned_count: usize,
    pub provider_counts: HashMap<u64, usize>,
    pub active_provider_mask: u64,
    pub memory_bytes: usize,
}

/// 48-byte hot scan descriptor packed contiguously for CPU L2 cache residency.
/// Non-matching items are rejected via `provider_bit` + `combined_mask` without touching slabs.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct HotUnifiedRecord {
    pub provider_bit: u64,
    pub combined_mask: u64,
    pub title_mask: u64,
    pub title_off: u32,
    pub title_len: u16,
    pub flags: u16,
    pub alias_start: u32,
    pub alias_count: u16,
    pub completion_count: u16,
    pub kind_bias: f32,
    pub usage_score: f32,
}

const _: () = {
    assert!(std::mem::size_of::<HotUnifiedRecord>() == 48);
};

impl HotUnifiedRecord {
    #[inline]
    pub fn is_deleted(&self) -> bool {
        (self.flags & FLAG_DELETED) != 0
    }

    #[inline]
    pub fn is_pinned(&self) -> bool {
        (self.flags & FLAG_PINNED) != 0
    }

    #[inline]
    pub fn title_is_ascii(&self) -> bool {
        (self.flags & FLAG_TITLE_ASCII) != 0
    }

    #[inline]
    pub fn title_has_pinyin(&self) -> bool {
        (self.flags & FLAG_TITLE_HAS_PINYIN) != 0
    }

    #[inline]
    pub fn subtitle_is_ascii(&self) -> bool {
        (self.flags & FLAG_SUBTITLE_ASCII) != 0
    }

    #[inline]
    pub fn has_subtitle(&self) -> bool {
        (self.flags & FLAG_HAS_SUBTITLE) != 0
    }

    #[inline]
    fn set_deleted(&mut self, deleted: bool) {
        if deleted {
            self.flags |= FLAG_DELETED;
        } else {
            self.flags &= !FLAG_DELETED;
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct UnifiedItemMeta {
    id_off: u32,
    id_len: u16,
    subtitle_len: u16,
    subtitle_off: u32,
    subtitle_lower_off: u32,
    subtitle_lower_len: u16,
    title_lower_len: u16,
    title_lower_off: u32,
    title_compact_off: u32,
    title_compact_len: u16,
    py_init_len: u16,
    py_init_off: u32,
    py_full_off: u32,
    py_full_len: u16,
    _pad: u16,
    subtitle_mask: u64,
    recency_ms: f64,
}

#[derive(Debug, Clone, Copy)]
struct IndexedAlias {
    mask: u64,
    lower_off: u32,
    lower_len: u16,
    flags: u16,
    py_init_off: u32,
    py_init_len: u16,
    py_full_len: u16,
    py_full_off: u32,
}

impl IndexedAlias {
    #[inline]
    fn is_ascii(&self) -> bool {
        (self.flags & ALIAS_FLAG_ASCII) != 0
    }

    #[inline]
    fn has_pinyin(&self) -> bool {
        (self.flags & ALIAS_FLAG_PINYIN) != 0
    }
}

#[inline]
fn default_kind_bias_for_provider(provider_bit: u64) -> f64 {
    match provider_bit {
        PROVIDER_BIT_APP => 12.0,
        PROVIDER_BIT_PLUGIN_FEATURE => 12.0,
        PROVIDER_BIT_COMMAND => 11.0,
        PROVIDER_BIT_PLUGIN_ENTITY => 8.0,
        PROVIDER_BIT_FILE => 6.0,
        PROVIDER_BIT_CONVERSATION => 5.0,
        _ => 4.0,
    }
}

#[inline]
fn frequency_weight_factor(provider_bit: u64) -> f64 {
    match provider_bit {
        PROVIDER_BIT_PLUGIN_FEATURE => 1.35,
        PROVIDER_BIT_COMMAND => 1.2,
        _ => 1.0,
    }
}

#[inline]
fn clamp_kind_bias(provider_bit: u64, raw: Option<f64>) -> f32 {
    let base = default_kind_bias_for_provider(provider_bit);
    let val = match raw {
        Some(v) if v.is_finite() => v.clamp(0.0, base + MAX_META_PRIORITY),
        _ => base,
    };
    val as f32
}

#[inline]
fn is_word_delimiter_byte(b: u8) -> bool {
    matches!(
        b,
        b' ' | b'-'
            | b'.'
            | b'_'
            | b'/'
            | b'\\'
            | b'('
            | b')'
            | b'['
            | b']'
            | b'{'
            | b'}'
            | b':'
            | b'+'
            | b'\t'
            | b'\n'
            | b'\r'
    )
}

#[inline]
fn is_word_delimiter_char(ch: char) -> bool {
    if ch.is_ascii() {
        is_word_delimiter_byte(ch as u8)
    } else {
        ch.is_whitespace()
    }
}

fn has_word_prefix_match(text_lower: &str, needle_lower: &str) -> bool {
    if needle_lower.len() < 2 || needle_lower.chars().any(is_word_delimiter_char) {
        return false;
    }
    let bytes = text_lower.as_bytes();
    let mut search_from = 0usize;
    while let Some(rel) = text_lower[search_from..].find(needle_lower) {
        let pos = search_from + rel;
        if pos == 0 {
            return true;
        }
        if bytes[pos - 1].is_ascii() {
            if is_word_delimiter_byte(bytes[pos - 1]) {
                return true;
            }
        } else if let Some(prev_ch) = text_lower[..pos].chars().next_back()
            && is_word_delimiter_char(prev_ch)
        {
            return true;
        }
        search_from = pos + needle_lower.len().max(1);
        while search_from < text_lower.len() && !text_lower.is_char_boundary(search_from) {
            search_from += 1;
        }
    }
    false
}

#[inline]
fn compute_recency_points(recency_ms: f64, now_ms: f64) -> f64 {
    if !recency_ms.is_finite() || recency_ms <= 0.0 {
        return 0.0;
    }
    if recency_ms >= 1_000_000_000.0 {
        // Epoch millisecond timestamp -> smooth exponential decay in [0..10]
        let age_days = if now_ms > recency_ms {
            (now_ms - recency_ms) / 86_400_000.0
        } else {
            0.0
        };
        10.0 * (-0.05 * age_days).exp()
    } else {
        recency_ms.clamp(0.0, 100.0)
    }
}

#[inline]
fn current_wall_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[inline]
fn is_cancelled(cancel_flag: Option<&AtomicBool>) -> bool {
    cancel_flag.is_some_and(|f| f.load(AtomicOrdering::Acquire))
}

#[derive(Debug, Clone, Default)]
pub struct UnifiedArenaState {
    records: Vec<HotUnifiedRecord>,
    metas: Vec<UnifiedItemMeta>,
    aliases: Vec<IndexedAlias>,
    text_slab: Utf8Slab,
    cold_slab: Utf8Slab,
    id_index: HashMap<(u64, String), u32>,
    provider_counts: HashMap<u64, usize>,
    active_count: usize,
    tombstones: usize,
    pinned_count: usize,
    active_provider_mask: u64,
}

impl UnifiedArenaState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_capacity(items: usize) -> Self {
        Self {
            records: Vec::with_capacity(items),
            metas: Vec::with_capacity(items),
            aliases: Vec::with_capacity(items * 2),
            text_slab: Utf8Slab::with_capacity(items * 48),
            cold_slab: Utf8Slab::with_capacity(items * 48),
            id_index: HashMap::with_capacity(items),
            provider_counts: HashMap::new(),
            active_count: 0,
            tombstones: 0,
            pinned_count: 0,
            active_provider_mask: 0,
        }
    }

    #[inline]
    fn id_str(&self, meta: &UnifiedItemMeta) -> &str {
        self.text_slab.get_str(meta.id_off, meta.id_len)
    }

    #[inline]
    fn title_str(&self, rec: &HotUnifiedRecord) -> &str {
        self.text_slab.get_str(rec.title_off, rec.title_len)
    }

    #[inline]
    fn subtitle_str(&self, meta: &UnifiedItemMeta) -> &str {
        if meta.subtitle_len == 0 {
            return "";
        }
        self.text_slab.get_str(meta.subtitle_off, meta.subtitle_len)
    }

    #[inline]
    fn subtitle_lower_str(&self, meta: &UnifiedItemMeta) -> &str {
        if meta.subtitle_lower_len == 0 {
            return "";
        }
        self.cold_slab
            .get_str(meta.subtitle_lower_off, meta.subtitle_lower_len)
    }

    #[inline]
    fn title_lower_str(&self, meta: &UnifiedItemMeta) -> &str {
        self.cold_slab
            .get_str(meta.title_lower_off, meta.title_lower_len)
    }

    #[inline]
    fn title_compact_str(&self, meta: &UnifiedItemMeta) -> &str {
        self.cold_slab
            .get_str(meta.title_compact_off, meta.title_compact_len)
    }

    #[inline]
    fn title_py_init_str(&self, meta: &UnifiedItemMeta) -> &str {
        if meta.py_init_len == 0 {
            return "";
        }
        self.cold_slab.get_str(meta.py_init_off, meta.py_init_len)
    }

    #[inline]
    fn title_py_full_str(&self, meta: &UnifiedItemMeta) -> &str {
        if meta.py_full_len == 0 {
            return "";
        }
        self.cold_slab.get_str(meta.py_full_off, meta.py_full_len)
    }

    #[inline]
    fn item_aliases(&self, rec: &HotUnifiedRecord) -> &[IndexedAlias] {
        if rec.alias_count == 0 {
            return &[];
        }
        let start = rec.alias_start as usize;
        let end = start + rec.alias_count as usize;
        self.aliases.get(start..end).unwrap_or(&[])
    }

    #[inline]
    fn alias_lower_str(&self, a: &IndexedAlias) -> &str {
        self.cold_slab.get_str(a.lower_off, a.lower_len)
    }

    #[inline]
    fn alias_py_init_str(&self, a: &IndexedAlias) -> &str {
        if a.py_init_len == 0 {
            return "";
        }
        self.cold_slab.get_str(a.py_init_off, a.py_init_len)
    }

    #[inline]
    fn alias_py_full_str(&self, a: &IndexedAlias) -> &str {
        if a.py_full_len == 0 {
            return "";
        }
        self.cold_slab.get_str(a.py_full_off, a.py_full_len)
    }

    fn append_item(&mut self, input: UnifiedItemInput) -> bool {
        if input.id.is_empty() || input.provider_bit == 0 || input.id.len() > u16::MAX as usize {
            return false;
        }
        if input.title.len() > u16::MAX as usize {
            return false;
        }

        // Tombstone any pre-existing entry with the same `(provider_bit, id)`.
        let key = (input.provider_bit, input.id.clone());
        if let Some(&old_idx) = self.id_index.get(&key) {
            self.mark_slot_deleted(old_idx as usize);
        }

        let Some((id_off, id_len)) = self.text_slab.append_str(&input.id) else {
            return false;
        };
        let Some((title_off, title_len)) = self.text_slab.append_str(&input.title) else {
            return false;
        };

        let title_lower = input.title.to_lowercase();
        let title_compact: String = title_lower.chars().filter(|c| !c.is_whitespace()).collect();
        let title_is_ascii = input.title.is_ascii();
        let mut title_mask = compute_char_mask_bytes(title_lower.as_bytes());
        let Some((title_lower_off, title_lower_len)) = self.cold_slab.append_str(&title_lower)
        else {
            return false;
        };
        let Some((title_compact_off, title_compact_len)) =
            self.cold_slab.append_str(&title_compact)
        else {
            return false;
        };

        let mut py_init_off = 0u32;
        let mut py_init_len = 0u16;
        let mut py_full_off = 0u32;
        let mut py_full_len = 0u16;
        let mut title_has_pinyin = false;
        if !title_is_ascii && contains_cjk(&input.title) {
            let proj = build_pinyin_projection(&input.title);
            if proj.has_cjk
                && let (Some((io, il)), Some((fo, fl))) = (
                    self.cold_slab.append_str(&proj.initials),
                    self.cold_slab.append_str(&proj.full),
                )
            {
                py_init_off = io;
                py_init_len = il;
                py_full_off = fo;
                py_full_len = fl;
                title_has_pinyin = true;
                title_mask |= compute_char_mask_bytes(proj.full.as_bytes());
            }
        }

        let raw_sub = input.subtitle.as_deref().unwrap_or("").trim();
        let (
            subtitle_off,
            subtitle_len,
            subtitle_lower_off,
            subtitle_lower_len,
            subtitle_is_ascii,
            subtitle_mask,
        ) = if !raw_sub.is_empty() && raw_sub.len() <= u16::MAX as usize {
            let sub_lower = raw_sub.to_lowercase();
            let sub_ascii = raw_sub.is_ascii();
            let sub_mask = compute_char_mask_bytes(sub_lower.as_bytes());
            match (
                self.text_slab.append_str(raw_sub),
                self.cold_slab.append_str(&sub_lower),
            ) {
                (Some((so, sl)), Some((slo, sll))) => (so, sl, slo, sll, sub_ascii, sub_mask),
                _ => (0, 0, 0, 0, true, 0),
            }
        } else {
            (0, 0, 0, 0, true, 0)
        };

        let mut combined_mask = title_mask | subtitle_mask;
        let alias_start = self.aliases.len() as u32;
        let mut alias_count = 0u16;
        let mut seen_aliases: HashSet<String> = HashSet::with_capacity(input.aliases.len());
        for raw_alias in input.aliases {
            let trimmed = raw_alias.trim();
            if trimmed.is_empty() || trimmed.len() > u16::MAX as usize {
                continue;
            }
            let lower = trimmed.to_lowercase();
            if !seen_aliases.insert(lower.clone()) {
                continue;
            }
            let Some((lower_off, lower_len)) = self.cold_slab.append_str(&lower) else {
                break;
            };
            let is_ascii = lower.is_ascii();
            let mut mask = compute_char_mask_bytes(lower.as_bytes());
            let mut a_flags = if is_ascii { ALIAS_FLAG_ASCII } else { 0 };
            let mut a_py_init_off = 0u32;
            let mut a_py_init_len = 0u16;
            let mut a_py_full_off = 0u32;
            let mut a_py_full_len = 0u16;
            if !is_ascii && contains_cjk(trimmed) {
                let proj = build_pinyin_projection(trimmed);
                if proj.has_cjk
                    && let (Some((io, il)), Some((fo, fl))) = (
                        self.cold_slab.append_str(&proj.initials),
                        self.cold_slab.append_str(&proj.full),
                    )
                {
                    a_py_init_off = io;
                    a_py_init_len = il;
                    a_py_full_off = fo;
                    a_py_full_len = fl;
                    a_flags |= ALIAS_FLAG_PINYIN;
                    mask |= compute_char_mask_bytes(proj.full.as_bytes());
                }
            }
            combined_mask |= mask;
            self.aliases.push(IndexedAlias {
                mask,
                lower_off,
                lower_len,
                flags: a_flags,
                py_init_off: a_py_init_off,
                py_init_len: a_py_init_len,
                py_full_len: a_py_full_len,
                py_full_off: a_py_full_off,
            });
            alias_count = alias_count.saturating_add(1);
            if alias_count == u16::MAX {
                break;
            }
        }

        let mut flags = 0u16;
        if input.pinned {
            flags |= FLAG_PINNED;
        }
        if title_is_ascii {
            flags |= FLAG_TITLE_ASCII;
        }
        if title_has_pinyin {
            flags |= FLAG_TITLE_HAS_PINYIN;
        }
        if subtitle_is_ascii {
            flags |= FLAG_SUBTITLE_ASCII;
        }
        if subtitle_len > 0 {
            flags |= FLAG_HAS_SUBTITLE;
        }

        let usage_score = if input.usage_score.is_finite() && input.usage_score > 0.0 {
            input.usage_score as f32
        } else {
            0.0
        };
        let recency_ms = if input.recency_ms.is_finite() && input.recency_ms > 0.0 {
            input.recency_ms
        } else {
            0.0
        };
        let kind_bias = clamp_kind_bias(input.provider_bit, input.kind_bias);

        let slot_idx = self.records.len() as u32;
        self.records.push(HotUnifiedRecord {
            provider_bit: input.provider_bit,
            combined_mask,
            title_mask,
            title_off,
            title_len,
            flags,
            alias_start,
            alias_count,
            completion_count: input.completion_count,
            kind_bias,
            usage_score,
        });
        self.metas.push(UnifiedItemMeta {
            id_off,
            id_len,
            subtitle_len,
            subtitle_off,
            subtitle_lower_off,
            subtitle_lower_len,
            title_lower_len,
            title_lower_off,
            title_compact_off,
            title_compact_len,
            py_init_len,
            py_init_off,
            py_full_off,
            py_full_len,
            _pad: 0,
            subtitle_mask,
            recency_ms,
        });

        self.id_index.insert(key, slot_idx);
        *self.provider_counts.entry(input.provider_bit).or_insert(0) += 1;
        self.active_provider_mask |= input.provider_bit;
        self.active_count += 1;
        if input.pinned {
            self.pinned_count += 1;
        }
        true
    }

    fn mark_slot_deleted(&mut self, slot_idx: usize) -> bool {
        let Some(rec) = self.records.get_mut(slot_idx) else {
            return false;
        };
        if rec.is_deleted() {
            return false;
        }
        let provider_bit = rec.provider_bit;
        let was_pinned = rec.is_pinned();
        rec.set_deleted(true);
        self.tombstones += 1;
        self.active_count = self.active_count.saturating_sub(1);
        if was_pinned {
            self.pinned_count = self.pinned_count.saturating_sub(1);
        }
        if let Some(cnt) = self.provider_counts.get_mut(&provider_bit) {
            *cnt = cnt.saturating_sub(1);
            if *cnt == 0 {
                self.provider_counts.remove(&provider_bit);
                self.active_provider_mask = self
                    .provider_counts
                    .keys()
                    .copied()
                    .fold(0u64, |acc, b| acc | b);
            }
        }
        true
    }

    pub fn upsert_provider_items(&mut self, provider_bit: u64, items: Vec<UnifiedItemInput>) {
        if provider_bit == 0 {
            return;
        }
        for mut item in items {
            item.provider_bit = provider_bit;
            self.append_item(item);
        }
        if self.needs_compaction() {
            *self = self.build_compacted(None);
        }
    }

    pub fn remove_provider_items(&mut self, provider_bit: u64, ids: &[String]) -> usize {
        if provider_bit == 0 || ids.is_empty() {
            return 0;
        }
        let mut removed = 0usize;
        for id in ids {
            if let Some(slot_idx) = self.id_index.remove(&(provider_bit, id.clone()))
                && self.mark_slot_deleted(slot_idx as usize)
            {
                removed += 1;
            }
        }
        if self.needs_compaction() {
            *self = self.build_compacted(None);
        }
        removed
    }

    pub fn clear_provider(&mut self, provider_bit: u64) -> usize {
        if provider_bit == 0 {
            return 0;
        }
        let prev = self
            .provider_counts
            .get(&provider_bit)
            .copied()
            .unwrap_or(0);
        if prev == 0 {
            return 0;
        }
        *self = self.build_compacted(Some(provider_bit));
        prev
    }

    pub fn replace_provider_items(&self, provider_bit: u64, items: Vec<UnifiedItemInput>) -> Self {
        let mut next = self.build_compacted(Some(provider_bit));
        if provider_bit != 0 {
            next.records.reserve(items.len());
            next.metas.reserve(items.len());
            for mut item in items {
                item.provider_bit = provider_bit;
                next.append_item(item);
            }
        }
        next
    }

    fn needs_compaction(&self) -> bool {
        !self.records.is_empty() && self.tombstones * 4 >= self.records.len()
    }

    /// Rebuilds a zero-tombstone copy, optionally omitting every item matching `exclude_provider_bit`.
    fn build_compacted(&self, exclude_provider_bit: Option<u64>) -> Self {
        let keep_est = match exclude_provider_bit {
            Some(bit) => self
                .active_count
                .saturating_sub(self.provider_counts.get(&bit).copied().unwrap_or(0)),
            None => self.active_count,
        };
        if keep_est == 0 {
            return Self::new();
        }
        let mut next = Self::with_capacity(keep_est);
        for (idx, rec) in self.records.iter().enumerate() {
            if rec.is_deleted() {
                continue;
            }
            if exclude_provider_bit == Some(rec.provider_bit) {
                continue;
            }
            let meta = &self.metas[idx];
            let id = self.id_str(meta).to_owned();
            let title = self.title_str(rec).to_owned();
            let subtitle = if rec.has_subtitle() {
                Some(self.subtitle_str(meta).to_owned())
            } else {
                None
            };
            let aliases = self
                .item_aliases(rec)
                .iter()
                .map(|a| self.alias_lower_str(a).to_owned())
                .collect();
            next.append_item(UnifiedItemInput {
                id,
                provider_bit: rec.provider_bit,
                title,
                subtitle,
                aliases,
                kind_bias: Some(rec.kind_bias as f64),
                usage_score: rec.usage_score as f64,
                recency_ms: meta.recency_ms,
                pinned: rec.is_pinned(),
                completion_count: rec.completion_count,
            });
        }
        next
    }

    pub fn memory_bytes(&self) -> usize {
        self.records.capacity() * std::mem::size_of::<HotUnifiedRecord>()
            + self.metas.capacity() * std::mem::size_of::<UnifiedItemMeta>()
            + self.aliases.capacity() * std::mem::size_of::<IndexedAlias>()
            + self.text_slab.capacity()
            + self.cold_slab.capacity()
            + self.id_index.capacity() * (std::mem::size_of::<(u64, String)>() + 16)
    }

    pub fn stats(&self) -> UnifiedArenaStats {
        UnifiedArenaStats {
            total_items: self.active_count,
            pinned_count: self.pinned_count,
            provider_counts: self.provider_counts.clone(),
            active_provider_mask: self.active_provider_mask,
            memory_bytes: self.memory_bytes(),
        }
    }

    pub fn search_cancellable(
        &self,
        query: &str,
        options: &UnifiedSearchOptions,
        cancel_flag: Option<&AtomicBool>,
    ) -> UnifiedSearchOutcome {
        let started = Instant::now();
        if is_cancelled(cancel_flag) {
            return UnifiedSearchOutcome {
                items: Vec::new(),
                total_indexed: self.active_count,
                evaluated_candidates: 0,
                bitmap_rejected: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: true,
            };
        }

        let limit = options.limit.min(MAX_UNIFIED_SEARCH_LIMIT);
        let provider_mask = options.provider_mask;
        if limit == 0 || provider_mask == 0 || self.active_count == 0 {
            return UnifiedSearchOutcome {
                items: Vec::new(),
                total_indexed: self.active_count,
                evaluated_candidates: 0,
                bitmap_rejected: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: false,
            };
        }
        if (self.active_provider_mask & provider_mask) == 0 {
            return UnifiedSearchOutcome {
                items: Vec::new(),
                total_indexed: self.active_count,
                evaluated_candidates: 0,
                bitmap_rejected: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: false,
            };
        }

        let trimmed = query.trim();
        let q_lower = trimmed.to_lowercase();
        let now_ms = options.now_ms.unwrap_or_else(current_wall_ms);
        let min_score = if options.min_score.is_nan() {
            0.0
        } else {
            options.min_score
        };

        // Empty query: pinned first, then highest usage/recency/kindBias items.
        if q_lower.is_empty() {
            let mut heap: BinaryHeap<UnifiedHeapItem> =
                BinaryHeap::with_capacity(limit.min(256) + 1);
            let mut evaluated = 0usize;
            for (idx, rec) in self.records.iter().enumerate() {
                if (idx & 511) == 0 && is_cancelled(cancel_flag) {
                    return UnifiedSearchOutcome {
                        items: Vec::new(),
                        total_indexed: self.active_count,
                        evaluated_candidates: evaluated,
                        bitmap_rejected: 0,
                        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                        cancelled: true,
                    };
                }
                if rec.is_deleted() || (rec.provider_bit & provider_mask) == 0 {
                    continue;
                }
                evaluated += 1;
                let meta = &self.metas[idx];
                let freq = (rec.usage_score as f64).max(0.0).ln_1p()
                    * frequency_weight_factor(rec.provider_bit);
                let recency_pts = compute_recency_points(meta.recency_ms, now_ms);
                let final_score = freq * FREQUENCY_SCORE_MULTIPLIER
                    + recency_pts * RECENCY_SCORE_MULTIPLIER
                    + (rec.kind_bias as f64) * KIND_SCORE_MULTIPLIER;
                if final_score < min_score {
                    continue;
                }
                push_unified_top_k(
                    &mut heap,
                    limit,
                    UnifiedHeapItem {
                        slot_idx: idx as u32,
                        pinned_tier: options.pin_first && rec.is_pinned(),
                        final_score,
                        match_score: 0.0,
                        recency_ms: meta.recency_ms,
                        title_len: rec.title_len,
                        match_kind: "empty",
                    },
                );
            }
            return self.materialize_outcome(
                heap.into_sorted_vec(),
                "",
                &[],
                0,
                evaluated,
                started,
            );
        }

        let q_is_ascii = q_lower.is_ascii();
        let q_chars: Vec<char> = q_lower.chars().collect();
        let q_mask = compute_char_mask_bytes(q_lower.as_bytes());
        let tokens: Vec<UnifiedQueryToken> = q_lower
            .split_whitespace()
            .take(MAX_UNIFIED_TOKENS)
            .map(|t| UnifiedQueryToken {
                lower: t.to_owned(),
                chars: t.chars().collect(),
                is_ascii: t.is_ascii(),
                mask: compute_char_mask_bytes(t.as_bytes()),
            })
            .collect();
        let combined_tokens_mask = tokens.iter().fold(0u64, |acc, t| acc | t.mask);
        let q_dot_index = q_lower.rfind('.');
        let q_ext_key = q_lower.strip_prefix('.').unwrap_or(&q_lower);

        let params = UnifiedScanParams {
            q_lower: &q_lower,
            q_chars: &q_chars,
            q_is_ascii,
            q_mask,
            combined_tokens_mask,
            q_dot_index,
            q_ext_key,
            tokens: &tokens,
            provider_mask,
            limit,
            min_score,
            now_ms,
            pin_first: options.pin_first,
            cancel_flag,
        };

        let total_slots = self.records.len();
        let (bitmap_rejected, mut evaluated, mut top_k) = if total_slots < PARALLEL_SCAN_THRESHOLD {
            let (rej, ev, heap) = self.scan_range(&params, 0, total_slots);
            (rej, ev, heap.into_sorted_vec())
        } else {
            let num_chunks = 8usize.min((total_slots / 1024).max(1));
            let chunk_size = total_slots.div_ceil(num_chunks);
            let chunk_results: Vec<Mutex<(usize, usize, Vec<UnifiedHeapItem>)>> = (0..num_chunks)
                .map(|_| Mutex::new((0, 0, Vec::new())))
                .collect();
            let pool = SearchPool::init_global();
            let chunk_ref = &chunk_results;
            let params_ref = &params;

            pool.scope_chunks_cancellable(num_chunks, cancel_flag, &|chunk_idx| {
                let start = chunk_idx * chunk_size;
                let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                if start >= end {
                    return;
                }
                let (rej, ev, local_heap) = self.scan_range(params_ref, start, end);
                if let Ok(mut guard) = chunk_ref[chunk_idx].lock() {
                    *guard = (rej, ev, local_heap.into_vec());
                }
            });

            let mut total_rej = 0usize;
            let mut total_ev = 0usize;
            let mut merged = BinaryHeap::with_capacity(limit.min(256) + 1);
            for slot in chunk_results {
                if let Ok(mut guard) = slot.lock() {
                    total_rej += guard.0;
                    total_ev += guard.1;
                    for item in guard.2.drain(..) {
                        push_unified_top_k(&mut merged, limit, item);
                    }
                }
            }
            (total_rej, total_ev, merged.into_sorted_vec())
        };

        if is_cancelled(cancel_flag) {
            return UnifiedSearchOutcome {
                items: Vec::new(),
                total_indexed: self.active_count,
                evaluated_candidates: evaluated,
                bitmap_rejected,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: true,
            };
        }

        // Bounded Damerau-Levenshtein typo tolerance fallback when top_k has remaining slots.
        let max_dist = typo_budget_for_len(q_chars.len());
        if options.enable_typo && tokens.len() < 2 && max_dist > 0 && top_k.len() < limit {
            let remaining = limit - top_k.len();
            let already: HashSet<u32> = top_k.iter().map(|h| h.slot_idx).collect();
            let (typo_ev, typo_hits) =
                self.scan_typo_fallback(&params, max_dist, &already, remaining);
            evaluated += typo_ev;
            if !typo_hits.is_empty() {
                let mut merged = BinaryHeap::with_capacity(limit.min(256) + 1);
                for item in top_k {
                    push_unified_top_k(&mut merged, limit, item);
                }
                for item in typo_hits {
                    push_unified_top_k(&mut merged, limit, item);
                }
                top_k = merged.into_sorted_vec();
            }
        }

        if is_cancelled(cancel_flag) {
            return UnifiedSearchOutcome {
                items: Vec::new(),
                total_indexed: self.active_count,
                evaluated_candidates: evaluated,
                bitmap_rejected,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: true,
            };
        }

        self.materialize_outcome(
            top_k,
            &q_lower,
            &q_chars,
            bitmap_rejected,
            evaluated,
            started,
        )
    }

    fn scan_range(
        &self,
        params: &UnifiedScanParams<'_>,
        start: usize,
        end: usize,
    ) -> (usize, usize, BinaryHeap<UnifiedHeapItem>) {
        let mut rejected = 0usize;
        let mut evaluated = 0usize;
        let mut scratch = FzfScratch::new();
        let mut heap: BinaryHeap<UnifiedHeapItem> =
            BinaryHeap::with_capacity(params.limit.min(256) + 1);
        let is_multi = params.tokens.len() >= 2;
        let req_mask = if is_multi {
            params.combined_tokens_mask
        } else {
            params.q_mask
        };

        for (idx, rec) in self.records.iter().enumerate().take(end).skip(start) {
            if (idx & 511) == 0 && is_cancelled(params.cancel_flag) {
                break;
            }
            if rec.is_deleted() || (rec.provider_bit & params.provider_mask) == 0 {
                continue;
            }
            if (rec.combined_mask & req_mask) != req_mask {
                rejected += 1;
                continue;
            }
            evaluated += 1;
            let meta = &self.metas[idx];
            let Some(eval) = self.evaluate_item(rec, meta, params, &mut scratch) else {
                continue;
            };
            let final_score = self.compute_tuff_score(rec, meta, &eval, params);
            if final_score < params.min_score {
                continue;
            }
            push_unified_top_k(
                &mut heap,
                params.limit,
                UnifiedHeapItem {
                    slot_idx: idx as u32,
                    pinned_tier: params.pin_first && rec.is_pinned(),
                    final_score,
                    match_score: eval.unit_score,
                    recency_ms: meta.recency_ms,
                    title_len: rec.title_len,
                    match_kind: eval.match_kind,
                },
            );
        }

        (rejected, evaluated, heap)
    }

    fn scan_typo_fallback(
        &self,
        params: &UnifiedScanParams<'_>,
        max_dist: usize,
        already: &HashSet<u32>,
        remaining: usize,
    ) -> (usize, Vec<UnifiedHeapItem>) {
        let total_slots = self.records.len();
        if total_slots < PARALLEL_SCAN_THRESHOLD {
            let (ev, heap) =
                self.scan_typo_range(params, max_dist, already, remaining, 0, total_slots);
            return (ev, heap.into_sorted_vec());
        }
        let num_chunks = 8usize.min((total_slots / 2048).max(1));
        let chunk_size = total_slots.div_ceil(num_chunks);
        let chunk_results: Vec<Mutex<(usize, Vec<UnifiedHeapItem>)>> = (0..num_chunks)
            .map(|_| Mutex::new((0, Vec::new())))
            .collect();
        let pool = SearchPool::init_global();
        let chunk_ref = &chunk_results;

        pool.scope_chunks_cancellable(num_chunks, params.cancel_flag, &|chunk_idx| {
            let start = chunk_idx * chunk_size;
            let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
            if start >= end {
                return;
            }
            let (ev, local_heap) =
                self.scan_typo_range(params, max_dist, already, remaining, start, end);
            if let Ok(mut guard) = chunk_ref[chunk_idx].lock() {
                *guard = (ev, local_heap.into_vec());
            }
        });

        let mut total_ev = 0usize;
        let mut merged = BinaryHeap::with_capacity(remaining.min(256) + 1);
        for slot in chunk_results {
            if let Ok(mut guard) = slot.lock() {
                total_ev += guard.0;
                for item in guard.1.drain(..) {
                    push_unified_top_k(&mut merged, remaining, item);
                }
            }
        }
        (total_ev, merged.into_sorted_vec())
    }

    fn scan_typo_range(
        &self,
        params: &UnifiedScanParams<'_>,
        max_dist: usize,
        already: &HashSet<u32>,
        remaining: usize,
        start: usize,
        end: usize,
    ) -> (usize, BinaryHeap<UnifiedHeapItem>) {
        let mut evaluated = 0usize;
        let mut heap: BinaryHeap<UnifiedHeapItem> =
            BinaryHeap::with_capacity(remaining.min(256) + 1);
        let q_bytes = params.q_lower.as_bytes();
        let min_len = q_bytes.len().saturating_sub(max_dist).max(1) as u16;

        for (idx, rec) in self.records.iter().enumerate().take(end).skip(start) {
            if (idx & 511) == 0 && is_cancelled(params.cancel_flag) {
                break;
            }
            if rec.is_deleted() || (rec.provider_bit & params.provider_mask) == 0 {
                continue;
            }
            // Fast 2-instruction bitmask reject against title + aliases (subtitle is not typo-matched).
            let title_ok = rec.title_len >= min_len
                && (params.q_mask & !rec.title_mask).count_ones() as usize <= max_dist;
            let has_aliases = rec.alias_count > 0;
            if !title_ok
                && (!has_aliases
                    || (params.q_mask & !rec.combined_mask).count_ones() as usize > max_dist)
            {
                continue;
            }
            let idx_u32 = idx as u32;
            if already.contains(&idx_u32) {
                continue;
            }
            evaluated += 1;
            let meta = &self.metas[idx];
            let mut best_typo: Option<f64> = None;

            if title_ok {
                let s = if rec.title_is_ascii() && params.q_is_ascii {
                    score_typo_ascii_with_floor(
                        self.title_str(rec).as_bytes(),
                        q_bytes,
                        max_dist,
                        0.0,
                    )
                    .map(|(v, _, _)| v)
                } else {
                    score_typo_unicode(self.title_str(rec), params.q_chars, max_dist, false)
                        .map(|(v, _)| v)
                };
                if let Some(v) = s {
                    best_typo = Some(v);
                }
            }

            if has_aliases {
                let floor = best_typo.unwrap_or(0.0);
                for alias in self.item_aliases(rec) {
                    if alias.lower_len < min_len
                        || (params.q_mask & !alias.mask).count_ones() as usize > max_dist
                    {
                        continue;
                    }
                    let a_lower = self.alias_lower_str(alias);
                    let s = if alias.is_ascii() && params.q_is_ascii {
                        score_typo_ascii_with_floor(a_lower.as_bytes(), q_bytes, max_dist, floor)
                            .map(|(v, _, _)| v * 0.97)
                    } else {
                        score_typo_unicode(a_lower, params.q_chars, max_dist, false)
                            .map(|(v, _)| v * 0.97)
                    };
                    if let Some(v) = s
                        && best_typo.is_none_or(|b| v > b)
                    {
                        best_typo = Some(v);
                    }
                }
            }

            let Some(typo_score) = best_typo else {
                continue;
            };
            let match_points = if rec.provider_bit == PROVIDER_BIT_FILE {
                75.0 + typo_score * 85.0
            } else {
                (80.0 + typo_score * 80.0).min(LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP)
            };
            let eval = MatchEval {
                match_points,
                unit_score: typo_score,
                match_kind: "typo",
                direct_title_match: false,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE,
            };
            let final_score = self.compute_tuff_score(rec, meta, &eval, params);
            if final_score < params.min_score {
                continue;
            }
            push_unified_top_k(
                &mut heap,
                remaining,
                UnifiedHeapItem {
                    slot_idx: idx_u32,
                    pinned_tier: params.pin_first && rec.is_pinned(),
                    final_score,
                    match_score: typo_score,
                    recency_ms: meta.recency_ms,
                    title_len: rec.title_len,
                    match_kind: "typo",
                },
            );
        }

        (evaluated, heap)
    }

    fn evaluate_item(
        &self,
        rec: &HotUnifiedRecord,
        meta: &UnifiedItemMeta,
        params: &UnifiedScanParams<'_>,
        scratch: &mut FzfScratch,
    ) -> Option<MatchEval> {
        if params.tokens.len() >= 2 {
            // Check literal full-query hit first (e.g. "Visual Studio" matching "Visual Studio Code")
            if let Some(direct) = self.evaluate_single_token(
                rec,
                meta,
                params.q_lower,
                params.q_chars,
                params.q_is_ascii,
                params.q_mask,
                params.q_dot_index,
                params.q_ext_key,
                scratch,
            ) {
                return Some(direct);
            }

            let mut unit_sum = 0.0f64;
            let mut title_hits = 0usize;
            for tok in params.tokens {
                let hit = self.evaluate_single_token(
                    rec,
                    meta,
                    &tok.lower,
                    &tok.chars,
                    tok.is_ascii,
                    tok.mask,
                    tok.lower.rfind('.'),
                    tok.lower.strip_prefix('.').unwrap_or(&tok.lower),
                    scratch,
                )?;
                unit_sum += hit.unit_score;
                if hit.direct_title_match {
                    title_hits += 1;
                }
            }
            let n = params.tokens.len() as f64;
            let avg = unit_sum / n;
            let unit_score = if title_hits == params.tokens.len() {
                (0.84 + avg * 0.12).min(0.96)
            } else if title_hits > 0 {
                (0.76 + avg * 0.12).min(0.90)
            } else {
                (0.68 + avg * 0.08).min(0.78)
            };
            let match_points = if rec.provider_bit == PROVIDER_BIT_FILE {
                180.0 + unit_score * 90.0
            } else if title_hits == params.tokens.len() {
                520.0 + unit_score * 240.0
            } else if title_hits > 0 {
                340.0 + unit_score * 160.0
            } else {
                220.0 + unit_score * 80.0
            };
            return Some(MatchEval {
                match_points,
                unit_score,
                match_kind: "multi_token",
                direct_title_match: title_hits > 0,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                    && title_hits == 0,
            });
        }

        self.evaluate_single_token(
            rec,
            meta,
            params.q_lower,
            params.q_chars,
            params.q_is_ascii,
            params.q_mask,
            params.q_dot_index,
            params.q_ext_key,
            scratch,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_single_token(
        &self,
        rec: &HotUnifiedRecord,
        meta: &UnifiedItemMeta,
        q_lower: &str,
        q_chars: &[char],
        q_is_ascii: bool,
        q_mask: u64,
        q_dot_index: Option<usize>,
        q_ext_key: &str,
        scratch: &mut FzfScratch,
    ) -> Option<MatchEval> {
        let is_file = rec.provider_bit == PROVIDER_BIT_FILE;
        let is_app = rec.provider_bit == PROVIDER_BIT_APP;
        let title_raw = self.title_str(rec);
        let title_lower = self.title_lower_str(meta);
        let title_compact = self.title_compact_str(meta);

        let mut best: Option<MatchEval> = None;
        let mut alias_exact = false;
        let mut alias_prefix = false;
        let mut direct_title_match = false;
        let mut title_prefix_or_word_prefix = false;

        // 1. Title evaluation
        if (rec.title_mask & q_mask) == q_mask {
            if title_lower == q_lower || (!is_file && title_compact == q_lower) {
                direct_title_match = true;
                title_prefix_or_word_prefix = true;
                best = Some(MatchEval {
                    match_points: 1000.0,
                    unit_score: 1.0,
                    match_kind: "exact",
                    direct_title_match: true,
                    title_prefix_or_word_prefix: true,
                    alias_exact: false,
                    alias_prefix: false,
                    low_confidence_feature: false,
                });
            } else if is_file {
                if let Some(ev) = self.evaluate_file_title(
                    rec,
                    meta,
                    title_raw,
                    title_lower,
                    q_lower,
                    q_chars,
                    q_is_ascii,
                    q_dot_index,
                    q_ext_key,
                    scratch,
                ) {
                    direct_title_match = ev.direct_title_match;
                    title_prefix_or_word_prefix = ev.title_prefix_or_word_prefix;
                    best = Some(ev);
                }
            } else {
                let title_len = title_lower.len().max(1) as f64;
                let len_reward = ((q_lower.len() as f64) / title_len).min(1.0) * 100.0;
                if title_lower.starts_with(q_lower) || title_compact.starts_with(q_lower) {
                    direct_title_match = true;
                    title_prefix_or_word_prefix = true;
                    best = Some(MatchEval {
                        match_points: (900.0 + len_reward).min(990.0),
                        unit_score: 0.97,
                        match_kind: "prefix",
                        direct_title_match: true,
                        title_prefix_or_word_prefix: true,
                        alias_exact: false,
                        alias_prefix: false,
                        low_confidence_feature: false,
                    });
                } else if let Some(pos) = title_lower.find(q_lower) {
                    direct_title_match = true;
                    let is_wp = has_word_prefix_match(title_lower, q_lower);
                    title_prefix_or_word_prefix = is_wp;
                    let (pts, kind, unit) = if is_wp {
                        (500.0 + len_reward, "word_prefix", 0.94)
                    } else {
                        (
                            300.0 + len_reward,
                            "substring",
                            (0.92 - (pos as f64) * 0.002).max(0.82),
                        )
                    };
                    best = Some(MatchEval {
                        match_points: pts,
                        unit_score: unit,
                        match_kind: kind,
                        direct_title_match: true,
                        title_prefix_or_word_prefix: is_wp,
                        alias_exact: false,
                        alias_prefix: false,
                        low_confidence_feature: false,
                    });
                } else if rec.title_has_pinyin()
                    && q_is_ascii
                    && let Some((ps, kind)) = score_pinyin_strings(
                        title_raw,
                        self.title_py_init_str(meta),
                        self.title_py_full_str(meta),
                        q_lower,
                    )
                {
                    let pts = if kind == "pinyin_initial" {
                        340.0 + ps * 160.0
                    } else {
                        380.0 + ps * 180.0
                    };
                    best = Some(MatchEval {
                        match_points: pts,
                        unit_score: ps,
                        match_kind: kind,
                        direct_title_match: false,
                        title_prefix_or_word_prefix: false,
                        alias_exact: false,
                        alias_prefix: false,
                        low_confidence_feature: false,
                    });
                } else {
                    let fzf_opt = if rec.title_is_ascii() && q_is_ascii {
                        score_fzf_ascii(title_raw.as_bytes(), q_lower.as_bytes(), false, scratch)
                            .map(|(s, _)| s)
                    } else {
                        score_fzf_subsequence(title_raw, q_chars, q_lower, false, scratch)
                            .map(|(s, _)| s)
                    };
                    if let Some(fz) = fzf_opt {
                        let pts = (100.0 + fz * 60.0).min(LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP);
                        best = Some(MatchEval {
                            match_points: pts,
                            unit_score: fz * 0.85,
                            match_kind: "fuzzy",
                            direct_title_match: false,
                            title_prefix_or_word_prefix: false,
                            alias_exact: false,
                            alias_prefix: false,
                            low_confidence_feature: false,
                        });
                    }
                }
            }
        }

        // 2. Alias / keyword evaluation (always scan aliases for apps to capture exact/prefix
        // intent bonuses matching `tuff-sorter.ts`!).
        let need_alias_scan = is_app || best.is_none_or(|b| b.match_points < 500.0);
        if need_alias_scan {
            for alias in self.item_aliases(rec) {
                if (alias.mask & q_mask) != q_mask {
                    continue;
                }
                let a_lower = self.alias_lower_str(alias);
                if a_lower == q_lower {
                    alias_exact = true;
                    let cand = MatchEval {
                        match_points: 260.0,
                        unit_score: 0.95,
                        match_kind: "alias_exact",
                        direct_title_match,
                        title_prefix_or_word_prefix,
                        alias_exact: true,
                        alias_prefix,
                        low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                            && !direct_title_match,
                    };
                    if best.is_none_or(|b| cand.match_points > b.match_points) {
                        best = Some(cand);
                    }
                    if is_app {
                        break;
                    }
                    continue;
                }
                if a_lower.starts_with(q_lower) {
                    alias_prefix = true;
                    let cand = MatchEval {
                        match_points: 240.0,
                        unit_score: 0.90,
                        match_kind: "alias_prefix",
                        direct_title_match,
                        title_prefix_or_word_prefix,
                        alias_exact,
                        alias_prefix: true,
                        low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                            && !direct_title_match,
                    };
                    if best.is_none_or(|b| cand.match_points > b.match_points) {
                        best = Some(cand);
                    }
                    continue;
                }
                if a_lower.contains(q_lower) {
                    let cand = MatchEval {
                        match_points: 180.0,
                        unit_score: 0.82,
                        match_kind: "substring",
                        direct_title_match,
                        title_prefix_or_word_prefix,
                        alias_exact,
                        alias_prefix,
                        low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                            && !direct_title_match,
                    };
                    if best.is_none_or(|b| cand.match_points > b.match_points) {
                        best = Some(cand);
                    }
                    continue;
                }
                if alias.has_pinyin()
                    && q_is_ascii
                    && let Some((ps, kind)) = score_pinyin_strings(
                        a_lower,
                        self.alias_py_init_str(alias),
                        self.alias_py_full_str(alias),
                        q_lower,
                    )
                {
                    let cand = MatchEval {
                        match_points: 200.0 + ps * 40.0,
                        unit_score: ps * 0.96,
                        match_kind: kind,
                        direct_title_match,
                        title_prefix_or_word_prefix,
                        alias_exact,
                        alias_prefix,
                        low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                            && !direct_title_match,
                    };
                    if best.is_none_or(|b| cand.match_points > b.match_points) {
                        best = Some(cand);
                    }
                    continue;
                }
                if best.is_none_or(|b| b.match_points < 170.0) {
                    let fz_opt = if alias.is_ascii() && q_is_ascii {
                        score_fzf_ascii(a_lower.as_bytes(), q_lower.as_bytes(), false, scratch)
                            .map(|(s, _)| s)
                    } else {
                        score_fzf_subsequence(a_lower, q_chars, q_lower, false, scratch)
                            .map(|(s, _)| s)
                    };
                    if let Some(fz) = fz_opt {
                        let cand = MatchEval {
                            match_points: (110.0 + fz * 60.0).min(170.0),
                            unit_score: fz * 0.80,
                            match_kind: "fuzzy",
                            direct_title_match,
                            title_prefix_or_word_prefix,
                            alias_exact,
                            alias_prefix,
                            low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                                && !direct_title_match,
                        };
                        if best.is_none_or(|b| cand.match_points > b.match_points) {
                            best = Some(cand);
                        }
                    }
                }
            }
        }

        // Propagate app alias intent flags even when title already won `best`.
        if let Some(ref mut b) = best {
            b.alias_exact |= alias_exact;
            b.alias_prefix |= alias_prefix;
            b.direct_title_match |= direct_title_match;
            b.title_prefix_or_word_prefix |= title_prefix_or_word_prefix;
        }

        // 3. Subtitle / path fallback
        if best.is_none_or(|b| b.match_points < 220.0)
            && rec.has_subtitle()
            && (meta.subtitle_mask & q_mask) == q_mask
        {
            let sub_lower = self.subtitle_lower_str(meta);
            let sub_hit = if sub_lower.starts_with(q_lower) {
                Some((if is_file { 200.0 } else { 220.0 }, 0.78))
            } else if rec.subtitle_is_ascii() && q_is_ascii {
                find_ascii_ci(sub_lower.as_bytes(), q_lower.as_bytes())
                    .map(|_| (if is_file { 170.0 } else { 180.0 }, 0.74))
            } else if sub_lower.contains(q_lower) {
                Some((if is_file { 170.0 } else { 180.0 }, 0.74))
            } else {
                None
            };
            if let Some((pts, unit)) = sub_hit
                && best.is_none_or(|b| pts > b.match_points)
            {
                best = Some(MatchEval {
                    match_points: pts,
                    unit_score: unit,
                    match_kind: "path",
                    direct_title_match,
                    title_prefix_or_word_prefix,
                    alias_exact,
                    alias_prefix,
                    low_confidence_feature: rec.provider_bit == PROVIDER_BIT_PLUGIN_FEATURE
                        && !direct_title_match,
                });
            }
        }

        best
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_file_title(
        &self,
        rec: &HotUnifiedRecord,
        meta: &UnifiedItemMeta,
        title_raw: &str,
        title_lower: &str,
        q_lower: &str,
        q_chars: &[char],
        q_is_ascii: bool,
        q_dot_index: Option<usize>,
        q_ext_key: &str,
        scratch: &mut FzfScratch,
    ) -> Option<MatchEval> {
        let (stem, ext) = match title_lower.rfind('.') {
            Some(pos) if pos > 0 && pos + 1 < title_lower.len() => {
                (&title_lower[..pos], &title_lower[pos + 1..])
            }
            _ => (title_lower, ""),
        };

        let use_stem_prefix =
            q_dot_index.is_some_and(|di| di > 0 && !ext.is_empty() && &q_lower[di + 1..] == ext);
        let stem_key = match (use_stem_prefix, q_dot_index) {
            (true, Some(di)) => &q_lower[..di],
            _ => q_lower,
        };

        if stem == stem_key {
            return Some(MatchEval {
                match_points: FILE_STEM_EXACT_MATCH_SCORE,
                unit_score: 0.98,
                match_kind: "exact",
                direct_title_match: true,
                title_prefix_or_word_prefix: true,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        if stem.starts_with(stem_key) || has_word_prefix_match(stem, stem_key) {
            return Some(MatchEval {
                match_points: FILE_STEM_PREFIX_MATCH_SCORE,
                unit_score: 0.95,
                match_kind: "prefix",
                direct_title_match: true,
                title_prefix_or_word_prefix: true,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        if stem.contains(stem_key) {
            return Some(MatchEval {
                match_points: FILE_STEM_SUBSTRING_MATCH_SCORE,
                unit_score: 0.86,
                match_kind: "substring",
                direct_title_match: true,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        if rec.title_has_pinyin()
            && q_is_ascii
            && let Some((ps, kind)) = score_pinyin_strings(
                title_raw,
                self.title_py_init_str(meta),
                self.title_py_full_str(meta),
                q_lower,
            )
        {
            return Some(MatchEval {
                match_points: if kind == "pinyin_initial" {
                    170.0 + ps * 70.0
                } else {
                    200.0 + ps * 90.0
                },
                unit_score: ps,
                match_kind: kind,
                direct_title_match: false,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        if !ext.is_empty() && !q_ext_key.is_empty() && ext.starts_with(q_ext_key) {
            return Some(MatchEval {
                match_points: FILE_EXTENSION_ONLY_MATCH_SCORE,
                unit_score: 0.45,
                match_kind: "extension",
                direct_title_match: false,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        let fz_opt = if rec.title_is_ascii() && q_is_ascii {
            score_fzf_ascii(title_raw.as_bytes(), q_lower.as_bytes(), false, scratch)
                .map(|(s, _)| s)
        } else {
            score_fzf_subsequence(title_raw, q_chars, q_lower, false, scratch).map(|(s, _)| s)
        };
        if let Some(fz) = fz_opt {
            return Some(MatchEval {
                match_points: 90.0 + fz * 110.0,
                unit_score: fz * 0.85,
                match_kind: "fuzzy",
                direct_title_match: false,
                title_prefix_or_word_prefix: false,
                alias_exact: false,
                alias_prefix: false,
                low_confidence_feature: false,
            });
        }
        None
    }

    #[inline]
    fn compute_tuff_score(
        &self,
        rec: &HotUnifiedRecord,
        meta: &UnifiedItemMeta,
        eval: &MatchEval,
        params: &UnifiedScanParams<'_>,
    ) -> f64 {
        let mut app_intent_bonus = 0.0f64;
        if rec.provider_bit == PROVIDER_BIT_APP && params.q_lower.len() >= 2 {
            if eval.direct_title_match {
                app_intent_bonus += if eval.title_prefix_or_word_prefix {
                    APP_TITLE_PREFIX_INTENT_BONUS
                } else {
                    APP_TITLE_SUBSTRING_INTENT_BONUS
                };
            }
            if eval.alias_exact {
                app_intent_bonus += APP_EXACT_TOKEN_INTENT_BONUS;
            } else if !eval.direct_title_match && eval.alias_prefix {
                app_intent_bonus += APP_PREFIX_TOKEN_INTENT_BONUS;
            }
        }

        let mut freq_raw = (rec.usage_score as f64).max(0.0);
        let mut recency_pts = compute_recency_points(meta.recency_ms, params.now_ms);
        if eval.low_confidence_feature {
            freq_raw = freq_raw.min(LOW_CONFIDENCE_FEATURE_FREQUENCY_CAP);
            recency_pts = recency_pts.min(LOW_CONFIDENCE_FEATURE_RECENCY_CAP);
        }

        let completion_boost = 1.0 + ((rec.completion_count as f64) * 0.1).min(0.5);
        let frequency_weighted = freq_raw.ln_1p() * frequency_weight_factor(rec.provider_bit);

        eval.match_points * MATCH_SCORE_MULTIPLIER * completion_boost
            + frequency_weighted * FREQUENCY_SCORE_MULTIPLIER
            + recency_pts * RECENCY_SCORE_MULTIPLIER
            + (rec.kind_bias as f64) * KIND_SCORE_MULTIPLIER
            + app_intent_bonus
    }

    fn materialize_outcome(
        &self,
        top_k: Vec<UnifiedHeapItem>,
        q_lower: &str,
        q_chars: &[char],
        bitmap_rejected: usize,
        evaluated: usize,
        started: Instant,
    ) -> UnifiedSearchOutcome {
        let mut scratch = FzfScratch::new();
        let mut items = Vec::with_capacity(top_k.len());
        for cand in top_k {
            let idx = cand.slot_idx as usize;
            let rec = &self.records[idx];
            let meta = &self.metas[idx];
            let title = self.title_str(rec);
            let matched_ranges = if q_lower.is_empty() {
                Vec::new()
            } else {
                compute_unified_ranges(
                    title,
                    self.title_lower_str(meta),
                    self.title_compact_str(meta),
                    rec.title_has_pinyin(),
                    cand.match_kind,
                    q_lower,
                    q_chars,
                    &mut scratch,
                )
            };
            items.push(UnifiedSearchHit {
                id: self.id_str(meta).to_owned(),
                provider_bit: rec.provider_bit,
                title: title.to_owned(),
                subtitle: self.subtitle_str(meta).to_owned(),
                score: cand.final_score,
                match_score: cand.match_score,
                match_kind: cand.match_kind.to_string(),
                matched_ranges,
                pinned: rec.is_pinned(),
                kind_bias: rec.kind_bias as f64,
                usage_score: rec.usage_score as f64,
                recency_ms: meta.recency_ms,
            });
        }
        UnifiedSearchOutcome {
            items,
            total_indexed: self.active_count,
            evaluated_candidates: evaluated,
            bitmap_rejected,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            cancelled: false,
        }
    }
}

struct UnifiedQueryToken {
    lower: String,
    chars: Vec<char>,
    is_ascii: bool,
    mask: u64,
}

struct UnifiedScanParams<'a> {
    q_lower: &'a str,
    q_chars: &'a [char],
    q_is_ascii: bool,
    q_mask: u64,
    combined_tokens_mask: u64,
    q_dot_index: Option<usize>,
    q_ext_key: &'a str,
    tokens: &'a [UnifiedQueryToken],
    provider_mask: u64,
    limit: usize,
    min_score: f64,
    now_ms: f64,
    pin_first: bool,
    cancel_flag: Option<&'a AtomicBool>,
}

#[derive(Clone, Copy)]
struct MatchEval {
    match_points: f64,
    unit_score: f64,
    match_kind: &'static str,
    direct_title_match: bool,
    title_prefix_or_word_prefix: bool,
    alias_exact: bool,
    alias_prefix: bool,
    low_confidence_feature: bool,
}

#[derive(Clone, Copy)]
struct UnifiedHeapItem {
    slot_idx: u32,
    pinned_tier: bool,
    final_score: f64,
    match_score: f64,
    recency_ms: f64,
    title_len: u16,
    match_kind: &'static str,
}

impl PartialEq for UnifiedHeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.pinned_tier == other.pinned_tier
            && self.final_score.total_cmp(&other.final_score) == Ordering::Equal
            && self.match_score.total_cmp(&other.match_score) == Ordering::Equal
            && self.recency_ms.total_cmp(&other.recency_ms) == Ordering::Equal
            && self.title_len == other.title_len
            && self.slot_idx == other.slot_idx
    }
}

impl Eq for UnifiedHeapItem {}

impl PartialOrd for UnifiedHeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for UnifiedHeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        // Inverted for min-heap via BinaryHeap: worst item compares `Greater`.
        other
            .pinned_tier
            .cmp(&self.pinned_tier)
            .then_with(|| other.final_score.total_cmp(&self.final_score))
            .then_with(|| other.match_score.total_cmp(&self.match_score))
            .then_with(|| other.recency_ms.total_cmp(&self.recency_ms))
            .then_with(|| self.title_len.cmp(&other.title_len))
            .then_with(|| self.slot_idx.cmp(&other.slot_idx))
    }
}

#[inline]
fn push_unified_top_k(heap: &mut BinaryHeap<UnifiedHeapItem>, limit: usize, item: UnifiedHeapItem) {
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

fn score_pinyin_strings(
    raw: &str,
    py_init: &str,
    py_full: &str,
    q_lower: &str,
) -> Option<(f64, &'static str)> {
    if py_init.is_empty() {
        return None;
    }
    for v in py_init.split('|') {
        if v == q_lower {
            return Some((0.93, "pinyin_initial"));
        }
        if v.starts_with(q_lower) {
            return Some((0.91, "pinyin_initial"));
        }
        if v.contains(q_lower) {
            return Some((0.84, "pinyin_initial"));
        }
    }
    for v in py_full.split('|') {
        if v == q_lower {
            return Some((0.93, "pinyin"));
        }
        if v.starts_with(q_lower) {
            return Some((0.90, "pinyin"));
        }
        if v.contains(q_lower) {
            return Some((0.82, "pinyin"));
        }
    }
    if py_full.bytes().filter(|&b| b == b'|').count() + 1 >= MAX_PINYIN_VARIANTS
        && let Some((s, _)) = match_pinyin_heteronym(raw, q_lower, false)
    {
        return Some((s, "pinyin"));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn compute_unified_ranges(
    title: &str,
    title_lower: &str,
    title_compact: &str,
    title_has_pinyin: bool,
    match_kind: &'static str,
    q_lower: &str,
    q_chars: &[char],
    scratch: &mut FzfScratch,
) -> Vec<Vec<u32>> {
    match match_kind {
        "exact" => {
            if title_lower == q_lower || title_compact == q_lower {
                let len = utf16_len(title);
                if len > 0 {
                    return vec![vec![0, len]];
                }
            }
            find_ci_utf16_range(title, q_lower)
                .map(|(s, e)| vec![vec![s, e]])
                .unwrap_or_default()
        }
        "prefix" => {
            if title_lower.starts_with(q_lower) {
                let end = prefix_ci_utf16_len(title, q_lower);
                if end > 0 {
                    return vec![vec![0, end]];
                }
            }
            find_ci_utf16_range(title, q_lower)
                .map(|(s, e)| vec![vec![s, e]])
                .unwrap_or_default()
        }
        "word_prefix" | "substring" | "alias_exact" | "alias_prefix" | "extension" => {
            find_ci_utf16_range(title, q_lower)
                .map(|(s, e)| vec![vec![s, e]])
                .unwrap_or_default()
        }
        "pinyin" | "pinyin_initial" => compute_pinyin_match_spans(title, q_lower),
        "fuzzy" => score_fzf_subsequence(title, q_chars, q_lower, true, scratch)
            .map(|(_, ranges)| ranges)
            .unwrap_or_default(),
        "multi_token" => {
            let mut spans: Vec<(u32, u32)> = Vec::new();
            for tok in q_lower.split_whitespace().take(MAX_UNIFIED_TOKENS) {
                if let Some((s, e)) = find_ci_utf16_range(title, tok) {
                    spans.push((s, e));
                } else if title_has_pinyin && tok.is_ascii() {
                    for r in compute_pinyin_match_spans(title, tok) {
                        if r.len() == 2 {
                            spans.push((r[0], r[1]));
                        }
                    }
                } else {
                    let tc: Vec<char> = tok.chars().collect();
                    if let Some((_, ranges)) = score_fzf_subsequence(title, &tc, tok, true, scratch)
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
            let max_dist = typo_budget_for_len(q_chars.len());
            score_typo_unicode(title, q_chars, max_dist, true)
                .map(|(_, ranges)| ranges)
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// Lock-free (`Arc<RwLock<Arc<UnifiedArenaState>>>`) unified multi-provider search engine.
/// Searches take a ~20 ns `Arc::clone` snapshot and run completely lock-free across `SearchPool`.
#[derive(Clone)]
pub struct SharedUnifiedSearchEngine {
    pub state: Arc<RwLock<Arc<UnifiedArenaState>>>,
    pub write_lock: Arc<Mutex<()>>,
}

impl Default for SharedUnifiedSearchEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SharedUnifiedSearchEngine {
    pub fn new() -> Self {
        Self {
            state: Arc::new(RwLock::new(Arc::new(UnifiedArenaState::new()))),
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn snapshot(&self) -> Result<Arc<UnifiedArenaState>, String> {
        let guard = self
            .state
            .read()
            .map_err(|_| "UnifiedSearchArena lock poisoned".to_string())?;
        Ok(Arc::clone(&*guard))
    }

    pub fn swap(&self, next: UnifiedArenaState) -> Result<Arc<UnifiedArenaState>, String> {
        let next_arc = Arc::new(next);
        let mut guard = self
            .state
            .write()
            .map_err(|_| "UnifiedSearchArena lock poisoned".to_string())?;
        *guard = Arc::clone(&next_arc);
        Ok(next_arc)
    }

    pub fn replace_provider_items(
        &self,
        provider_bit: u64,
        items: Vec<UnifiedItemInput>,
    ) -> Result<UnifiedArenaStats, String> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let current = self.snapshot()?;
        let next = current.replace_provider_items(provider_bit, items);
        let installed = self.swap(next)?;
        Ok(installed.stats())
    }

    pub fn upsert_provider_items(
        &self,
        provider_bit: u64,
        items: Vec<UnifiedItemInput>,
    ) -> Result<UnifiedArenaStats, String> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut guard = self
            .state
            .write()
            .map_err(|_| "UnifiedSearchArena lock poisoned".to_string())?;
        if let Some(arena_mut) = Arc::get_mut(&mut *guard) {
            arena_mut.upsert_provider_items(provider_bit, items);
            return Ok(arena_mut.stats());
        }
        let snap = Arc::clone(&*guard);
        drop(guard);
        let mut cloned = (*snap).clone();
        cloned.upsert_provider_items(provider_bit, items);
        let installed = self.swap(cloned)?;
        Ok(installed.stats())
    }

    pub fn remove_provider_items(
        &self,
        provider_bit: u64,
        ids: &[String],
    ) -> Result<UnifiedArenaStats, String> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut guard = self
            .state
            .write()
            .map_err(|_| "UnifiedSearchArena lock poisoned".to_string())?;
        if let Some(arena_mut) = Arc::get_mut(&mut *guard) {
            arena_mut.remove_provider_items(provider_bit, ids);
            return Ok(arena_mut.stats());
        }
        let snap = Arc::clone(&*guard);
        drop(guard);
        let mut cloned = (*snap).clone();
        cloned.remove_provider_items(provider_bit, ids);
        let installed = self.swap(cloned)?;
        Ok(installed.stats())
    }

    pub fn clear_provider(&self, provider_bit: u64) -> Result<UnifiedArenaStats, String> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let current = self.snapshot()?;
        let next = current.replace_provider_items(provider_bit, Vec::new());
        let installed = self.swap(next)?;
        Ok(installed.stats())
    }

    pub fn clear(&self) -> Result<(), String> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self.swap(UnifiedArenaState::new())?;
        Ok(())
    }

    pub fn search(
        &self,
        query: &str,
        options: &UnifiedSearchOptions,
        cancel_flag: Option<&AtomicBool>,
    ) -> Result<UnifiedSearchOutcome, String> {
        let snap = self.snapshot()?;
        Ok(snap.search_cancellable(query, options, cancel_flag))
    }

    pub fn stats(&self) -> Result<UnifiedArenaStats, String> {
        let snap = self.snapshot()?;
        Ok(snap.stats())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_item(id: &str, provider_bit: u64, title: &str) -> UnifiedItemInput {
        UnifiedItemInput {
            id: id.to_string(),
            provider_bit,
            title: title.to_string(),
            subtitle: None,
            aliases: Vec::new(),
            kind_bias: None,
            usage_score: 0.0,
            recency_ms: 0.0,
            pinned: false,
            completion_count: 0,
        }
    }

    #[test]
    fn multi_provider_ranking_tie_breaking_masks_pinyin_typo_and_cancellation() {
        let engine = SharedUnifiedSearchEngine::new();
        let now_ms = 1_700_000_000_000.0;

        let mut vscode = mk_item("app:vscode", PROVIDER_BIT_APP, "Visual Studio Code");
        vscode.aliases = vec!["vscode".into(), "code".into(), "editor".into()];
        vscode.usage_score = 40.0;
        vscode.recency_ms = now_ms - 60_000.0;

        let mut chrome = mk_item("app:chrome", PROVIDER_BIT_APP, "Google Chrome");
        chrome.aliases = vec!["browser".into()];
        chrome.recency_ms = now_ms - 3_600_000.0;

        let mut md_app = mk_item("app:mdview", PROVIDER_BIT_APP, "MD Viewer");
        md_app.recency_ms = now_ms - 10_000.0;

        engine
            .replace_provider_items(PROVIDER_BIT_APP, vec![vscode, chrome, md_app])
            .unwrap();

        let mut readme = mk_item("file:/docs/README.md", PROVIDER_BIT_FILE, "README.md");
        readme.subtitle = Some("/Users/dev/docs".into());
        readme.recency_ms = now_ms;

        let mut vscode_note = mk_item("file:/docs/vscode.txt", PROVIDER_BIT_FILE, "vscode.txt");
        vscode_note.subtitle = Some("/Users/dev/notes".into());
        vscode_note.recency_ms = now_ms;

        let mut cn_doc = mk_item("file:/docs/cq.pdf", PROVIDER_BIT_FILE, "重庆银行对账单.pdf");
        cn_doc.subtitle = Some("/Users/dev/finance".into());
        cn_doc.recency_ms = now_ms;

        engine
            .replace_provider_items(PROVIDER_BIT_FILE, vec![readme, vscode_note, cn_doc])
            .unwrap();

        let mut feat = mk_item("feat:json", PROVIDER_BIT_PLUGIN_FEATURE, "JSON Formatter");
        feat.aliases = vec!["json".into(), "format".into()];
        feat.usage_score = 15.0;
        feat.completion_count = 3;
        engine
            .replace_provider_items(PROVIDER_BIT_PLUGIN_FEATURE, vec![feat])
            .unwrap();

        let mut cmd = mk_item("cmd:reload", PROVIDER_BIT_COMMAND, "Reload Window");
        cmd.pinned = true;
        cmd.aliases = vec!["vscode".into()];
        engine
            .replace_provider_items(PROVIDER_BIT_COMMAND, vec![cmd])
            .unwrap();

        let mut conv = mk_item(
            "conv:arch",
            PROVIDER_BIT_CONVERSATION,
            "Wave-2 Mmap Architecture",
        );
        conv.subtitle = Some("Rust zero-copy snapshot discussion".into());
        engine
            .replace_provider_items(PROVIDER_BIT_CONVERSATION, vec![conv])
            .unwrap();

        // Extensible >32-bit custom provider bit (bit 40)
        let custom_bit: u64 = 1u64 << 40;
        let custom = mk_item("ext:40", custom_bit, "Custom Provider Action");
        engine
            .replace_provider_items(custom_bit, vec![custom])
            .unwrap();

        let stats = engine.stats().unwrap();
        assert_eq!(stats.total_items, 10);
        assert_eq!(stats.pinned_count, 1);
        assert_eq!(stats.provider_counts.get(&PROVIDER_BIT_APP), Some(&3));
        assert_eq!(stats.provider_counts.get(&custom_bit), Some(&1));

        // 1. Pinned command partitions above unpinned hits when `pin_first: true`
        let res_vscode = engine
            .search(
                "vscode",
                &UnifiedSearchOptions {
                    now_ms: Some(now_ms),
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert!(res_vscode.items.len() >= 3);
        assert_eq!(res_vscode.items[0].id, "cmd:reload");
        assert!(res_vscode.items[0].pinned);
        // App exact alias intent outranks file stem match!
        assert_eq!(res_vscode.items[1].id, "app:vscode");
        assert_eq!(res_vscode.items[2].id, "file:/docs/vscode.txt");

        // 2. `pin_first: false` orders purely by Tuff score (app exact alias beats command alias)
        let unpinned_order = engine
            .search(
                "vscode",
                &UnifiedSearchOptions {
                    now_ms: Some(now_ms),
                    pin_first: false,
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(unpinned_order.items[0].id, "app:vscode");

        // 3. File extension-only hit (`README.md` for "md") ranks below app title prefix ("Markdown Preview")
        let md_res = engine
            .search(
                "md",
                &UnifiedSearchOptions {
                    now_ms: Some(now_ms),
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert!(md_res.items.len() >= 2);
        assert_eq!(md_res.items[0].id, "app:mdview");

        // 4. Provider mask isolates exact provider subset (including bit 40!)
        let custom_only = engine
            .search(
                "custom",
                &UnifiedSearchOptions {
                    provider_mask: custom_bit,
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(custom_only.items.len(), 1);
        assert_eq!(custom_only.items[0].provider_bit, custom_bit);

        let zero_mask = engine
            .search(
                "vscode",
                &UnifiedSearchOptions {
                    provider_mask: 0,
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert!(zero_mask.items.is_empty());

        // 5. CJK heteronym pinyin + UTF-16 highlight ranges
        let py = engine
            .search("chongqingyinxing", &UnifiedSearchOptions::default(), None)
            .unwrap();
        assert_eq!(py.items.len(), 1);
        assert_eq!(py.items[0].id, "file:/docs/cq.pdf");
        assert_eq!(py.items[0].matched_ranges, vec![vec![0, 4]]);

        // 6. Typo tolerance ("chrone" -> "Google Chrome")
        let typo = engine
            .search("chrone", &UnifiedSearchOptions::default(), None)
            .unwrap();
        assert!(
            typo.items
                .iter()
                .any(|h| h.id == "app:chrome" && h.match_kind == "typo")
        );

        // 7. `min_score` filter enforced strictly
        let high_min = engine
            .search(
                "vscode",
                &UnifiedSearchOptions {
                    min_score: 50_000_000.0,
                    ..UnifiedSearchOptions::default()
                },
                None,
            )
            .unwrap();
        assert!(high_min.items.is_empty());

        // 8. Cooperative cancel token immediately aborts search
        let cancel = AtomicBool::new(true);
        let aborted = engine
            .search("vscode", &UnifiedSearchOptions::default(), Some(&cancel))
            .unwrap();
        assert!(aborted.cancelled);
        assert!(aborted.items.is_empty());

        // 9. Upsert + remove preserves other providers cleanly
        let mut new_cmd = mk_item("cmd:palette", PROVIDER_BIT_COMMAND, "Command Palette");
        new_cmd.usage_score = 10.0;
        engine
            .upsert_provider_items(PROVIDER_BIT_COMMAND, vec![new_cmd])
            .unwrap();
        let after_rm = engine
            .remove_provider_items(PROVIDER_BIT_COMMAND, &["cmd:reload".into()])
            .unwrap();
        assert_eq!(after_rm.pinned_count, 0);
        assert_eq!(
            after_rm.provider_counts.get(&PROVIDER_BIT_COMMAND),
            Some(&1)
        );
        assert_eq!(after_rm.provider_counts.get(&PROVIDER_BIT_APP), Some(&3));
    }

    #[test]
    fn concurrent_lock_free_readers_and_live_provider_mutations() {
        let engine = Arc::new(SharedUnifiedSearchEngine::new());
        let initial: Vec<UnifiedItemInput> = (0..500)
            .map(|i| {
                mk_item(
                    &format!("app:{i}"),
                    PROVIDER_BIT_APP,
                    &format!("App Item {i}"),
                )
            })
            .collect();
        engine
            .replace_provider_items(PROVIDER_BIT_APP, initial)
            .unwrap();

        let done = Arc::new(AtomicBool::new(false));
        let mut handles = Vec::new();
        for t in 0..4 {
            let eng = Arc::clone(&engine);
            let done_flag = Arc::clone(&done);
            handles.push(std::thread::spawn(move || {
                let opts = UnifiedSearchOptions {
                    limit: 20,
                    ..UnifiedSearchOptions::default()
                };
                let mut queries = 0usize;
                while !done_flag.load(AtomicOrdering::Acquire) || queries < 50 {
                    let res = eng
                        .search(&format!("item {}", (t + queries) % 100), &opts, None)
                        .unwrap();
                    assert!(!res.cancelled);
                    queries += 1;
                }
            }));
        }

        for round in 0..20 {
            let batch: Vec<UnifiedItemInput> = (0..50)
                .map(|i| {
                    mk_item(
                        &format!("cmd:{round}:{i}"),
                        PROVIDER_BIT_COMMAND,
                        &format!("Command Action {round} {i}"),
                    )
                })
                .collect();
            engine
                .replace_provider_items(PROVIDER_BIT_COMMAND, batch)
                .unwrap();
        }
        done.store(true, AtomicOrdering::Release);
        for h in handles {
            h.join().expect("reader thread succeeded");
        }
        assert_eq!(engine.stats().unwrap().total_items, 550);
    }

    #[test]
    fn benchmark_unified_search_arena_qps_and_sub_2ms_latency() {
        let engine = SharedUnifiedSearchEngine::new();
        let now_ms = 1_700_000_000_000.0;

        // Populate 6,000 realistic items across all 6 local providers:
        // 300 apps + 500 plugin features + 400 plugin entities + 300 commands + 500 conversations + 4,000 files
        let mut apps = Vec::with_capacity(300);
        for i in 0..300usize {
            let mut item = mk_item(
                &format!("app:{i}"),
                PROVIDER_BIT_APP,
                if i == 7 {
                    "Visual Studio Code"
                } else if i == 19 {
                    "Google Chrome"
                } else if i == 42 {
                    "微信企业版"
                } else {
                    "Productivity Studio"
                },
            );
            if i != 7 && i != 19 && i != 42 {
                item.title = format!("Desktop Utility App {i}");
            }
            item.aliases = vec![
                if i == 7 {
                    "vscode".into()
                } else {
                    format!("app{i}")
                },
                format!("bundle.id.app{i}"),
            ];
            item.usage_score = (i % 50) as f64;
            item.recency_ms = now_ms - ((i as f64) * 3_600_000.0);
            item.pinned = i == 7;
            apps.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_APP, apps)
            .unwrap();

        let mut features = Vec::with_capacity(500);
        for i in 0..500usize {
            let mut item = mk_item(
                &format!("feat:{i}"),
                PROVIDER_BIT_PLUGIN_FEATURE,
                &format!("Plugin Feature Tool {i}"),
            );
            item.aliases = vec![format!("pf{i}"), "plugin".into()];
            item.usage_score = (i % 20) as f64;
            features.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_PLUGIN_FEATURE, features)
            .unwrap();

        let mut entities = Vec::with_capacity(400);
        for i in 0..400usize {
            let mut item = mk_item(
                &format!("ent:{i}"),
                PROVIDER_BIT_PLUGIN_ENTITY,
                &format!("Workspace Entity Record {i}"),
            );
            item.subtitle = Some(format!("collection-{}/item-{i}", i % 20));
            entities.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_PLUGIN_ENTITY, entities)
            .unwrap();

        let mut commands = Vec::with_capacity(300);
        for i in 0..300usize {
            let mut item = mk_item(
                &format!("cmd:{i}"),
                PROVIDER_BIT_COMMAND,
                &format!("DivisionBox Command {i}"),
            );
            item.aliases = vec![format!("cmd{i}"), "action".into()];
            commands.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_COMMAND, commands)
            .unwrap();

        let mut conversations = Vec::with_capacity(500);
        for i in 0..500usize {
            let mut item = mk_item(
                &format!("conv:{i}"),
                PROVIDER_BIT_CONVERSATION,
                &format!("AI Conversation Thread {i}"),
            );
            item.subtitle = Some(format!("Architecture notes topic {}", i % 40));
            conversations.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_CONVERSATION, conversations)
            .unwrap();

        let mut files = Vec::with_capacity(4_000);
        for i in 0..4_000usize {
            let mut item = mk_item(
                &format!("file:{i}"),
                PROVIDER_BIT_FILE,
                if i == 1234 {
                    "quarterly-report-2026.pdf".into()
                } else if i == 2345 {
                    "重庆架构设计方案.md".into()
                } else {
                    format!("service-module-{}-{}.ts", i % 250, i)
                }
                .as_str(),
            );
            item.subtitle = Some(format!("/Users/dev/Workspace/pkg-{}", i % 80));
            item.recency_ms = now_ms - ((i as f64) * 60_000.0);
            files.push(item);
        }
        engine
            .replace_provider_items(PROVIDER_BIT_FILE, files)
            .unwrap();
        assert_eq!(engine.stats().unwrap().total_items, 6_000);

        let queries = [
            "vscode",
            "visual code",
            "chrome",
            "weixin",
            "chongqingjiagou",
            "quarterly report",
            "divisionbox",
            "plugin feature",
            "architecture notes",
            "service-module-42",
        ];
        let opts = UnifiedSearchOptions {
            limit: 30,
            now_ms: Some(now_ms),
            ..UnifiedSearchOptions::default()
        };

        // Warmup
        for q in &queries {
            let res = engine.search(q, &opts, None).unwrap();
            assert!(!res.items.is_empty(), "query '{q}' must hit");
        }

        let iterations = 400usize;
        let mut latencies = Vec::with_capacity(iterations);
        let wall_start = Instant::now();
        for i in 0..iterations {
            let q = queries[i % queries.len()];
            let res = engine.search(q, &opts, None).unwrap();
            assert!(!res.items.is_empty());
            latencies.push(res.duration_ms);
        }
        let wall_sec = wall_start.elapsed().as_secs_f64();
        let qps = (iterations as f64) / wall_sec.max(1e-9);
        latencies.sort_by(|a, b| a.total_cmp(b));
        let p50 = latencies[latencies.len() / 2];
        let p95 = latencies[((latencies.len() - 1) as f64 * 0.95).ceil() as usize];
        let max_ms = *latencies.last().unwrap_or(&0.0);

        eprintln!(
            "[BENCH] UnifiedSearchArena (6k items, 6 providers): p50={p50:.3}ms p95={p95:.3}ms max={max_ms:.3}ms throughput={qps:.0} QPS"
        );

        #[cfg(not(debug_assertions))]
        {
            assert!(
                p95 < 2.0,
                "UnifiedSearchArena p95 ({p95:.3}ms) exceeded 2.0ms target"
            );
            assert!(
                qps > 2_000.0,
                "UnifiedSearchArena throughput ({qps:.0} QPS) fell below 2,000 QPS target"
            );
        }
    }
}
