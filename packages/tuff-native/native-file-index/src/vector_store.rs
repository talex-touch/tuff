use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::time::Instant;

use crate::search_pool::SearchPool;
use crate::snapshot::{crc32_ieee, crc32_update, write_atomic_durable};

pub const VECTOR_SNAPSHOT_MAGIC: &[u8; 8] = b"TUFFVEC1";
const VECTOR_SNAPSHOT_HEADER_LEN: usize = 24;
const DEFAULT_VECTOR_DIMS: usize = 768;
const FILTER_TAG_OVERFLOW: u16 = u16::MAX;
const BQ_MIN_ACTIVE_VECTORS: usize = 2048;
const BQ_MIN_DIMS: usize = 64;
const CANCEL_CHECK_STRIDE: usize = 1024;

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorEntryInput {
    pub id: String,
    pub source_id: String,
    pub source_type: String,
    pub model: String,
    pub content_hash: Option<String>,
    pub vector: Vec<f32>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorSearchOptions {
    pub limit: usize,
    pub min_score: f32,
    pub source_type: Option<String>,
    pub model: Option<String>,
    pub dedupe_by_source_id: bool,
}

impl Default for VectorSearchOptions {
    fn default() -> Self {
        Self {
            limit: 20,
            min_score: 0.3,
            source_type: None,
            model: None,
            dedupe_by_source_id: true,
        }
    }
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorSearchHit {
    pub id: String,
    pub source_id: String,
    pub source_type: String,
    pub model: String,
    pub content_hash: Option<String>,
    pub score: f32,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorBqSearchOptions {
    pub rerank_candidates: Option<usize>,
    pub exact_only: bool,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorSearchOutcome {
    pub items: Vec<VectorSearchHit>,
    pub total_vectors: usize,
    pub evaluated: usize,
    pub duration_ms: f64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorStoreStats {
    pub total_slots: usize,
    pub active_count: usize,
    pub dims: usize,
    pub slab_bytes: usize,
    pub bq_bytes: usize,
}

#[derive(Debug, Clone)]
struct VectorSlotMeta {
    id: String,
    source_id: String,
    source_type: String,
    model: String,
    content_hash: Option<String>,
    deleted: bool,
    valid_norm: bool,
}

#[derive(Clone, Copy)]
struct ScoredSlot {
    slot: usize,
    score: f32,
}

impl PartialEq for ScoredSlot {
    fn eq(&self, other: &Self) -> bool {
        self.score.total_cmp(&other.score) == Ordering::Equal && self.slot == other.slot
    }
}

impl Eq for ScoredSlot {}

impl PartialOrd for ScoredSlot {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ScoredSlot {
    fn cmp(&self, other: &Self) -> Ordering {
        // Inverted for min-heap via BinaryHeap so `peek()` is the lowest surviving score.
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| self.slot.cmp(&other.slot))
    }
}

const MAX_VECTOR_SEARCH_LIMIT: usize = 500;

#[inline]
fn is_better_scored_slot(candidate: ScoredSlot, incumbent: ScoredSlot) -> bool {
    match candidate.score.total_cmp(&incumbent.score) {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => candidate.slot < incumbent.slot,
    }
}

/// Maintains the exact top-`limit` distinct `source_id`s in O(limit) memory while rejecting
/// sub-threshold chunks in O(1) without touching the map.
fn insert_deduped_source<'a>(
    best_by_source: &mut HashMap<&'a str, ScoredSlot>,
    worst: &mut Option<(&'a str, ScoredSlot)>,
    limit: usize,
    source_id: &'a str,
    cand: ScoredSlot,
) {
    if limit == 0 {
        return;
    }
    if best_by_source.len() >= limit
        && let Some((_, w)) = *worst
        && !is_better_scored_slot(cand, w)
    {
        return;
    }

    if let Some(existing) = best_by_source.get_mut(source_id) {
        if !is_better_scored_slot(cand, *existing) {
            return;
        }
        *existing = cand;
        if worst.is_some_and(|(w_src, _)| w_src == source_id) {
            *worst = find_worst_source(best_by_source);
        }
        return;
    }

    if best_by_source.len() < limit {
        best_by_source.insert(source_id, cand);
        if best_by_source.len() == limit {
            *worst = find_worst_source(best_by_source);
        }
        return;
    }

    if let Some((w_src, _)) = *worst {
        best_by_source.remove(w_src);
    }
    best_by_source.insert(source_id, cand);
    *worst = find_worst_source(best_by_source);
}

fn find_worst_source<'a>(
    best_by_source: &HashMap<&'a str, ScoredSlot>,
) -> Option<(&'a str, ScoredSlot)> {
    let mut worst: Option<(&'a str, ScoredSlot)> = None;
    for (&src, &slot) in best_by_source {
        match worst {
            None => worst = Some((src, slot)),
            Some((_, cur)) if is_better_scored_slot(cur, slot) => worst = Some((src, slot)),
            _ => {}
        }
    }
    worst
}

#[inline]
fn push_scored_slot(heap: &mut BinaryHeap<ScoredSlot>, cap: usize, item: ScoredSlot) {
    if cap == 0 {
        return;
    }
    if heap.len() < cap {
        heap.push(item);
    } else if let Some(mut worst) = heap.peek_mut()
        && item < *worst
    {
        *worst = item;
    }
}

/// Hardware-accelerated (NEON on aarch64, 8-wide unrolled auto-vectorized elsewhere)
/// dot product between two equal-length `f32` slices.
#[inline]
pub fn dot_product_f32_simd(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    let len = a.len().min(b.len());

    #[cfg(target_arch = "aarch64")]
    {
        // SAFETY: NEON (`asimd`) is mandatory on all 64-bit ARM targets (including Apple Silicon).
        unsafe {
            use std::arch::aarch64::{vaddq_f32, vaddvq_f32, vdupq_n_f32, vfmaq_f32, vld1q_f32};
            let mut acc0 = vdupq_n_f32(0.0);
            let mut acc1 = vdupq_n_f32(0.0);
            let mut acc2 = vdupq_n_f32(0.0);
            let mut acc3 = vdupq_n_f32(0.0);

            let ap = a.as_ptr();
            let bp = b.as_ptr();
            let mut i = 0usize;
            while i + 16 <= len {
                let a0 = vld1q_f32(ap.add(i));
                let b0 = vld1q_f32(bp.add(i));
                acc0 = vfmaq_f32(acc0, a0, b0);

                let a1 = vld1q_f32(ap.add(i + 4));
                let b1 = vld1q_f32(bp.add(i + 4));
                acc1 = vfmaq_f32(acc1, a1, b1);

                let a2 = vld1q_f32(ap.add(i + 8));
                let b2 = vld1q_f32(bp.add(i + 8));
                acc2 = vfmaq_f32(acc2, a2, b2);

                let a3 = vld1q_f32(ap.add(i + 12));
                let b3 = vld1q_f32(bp.add(i + 12));
                acc3 = vfmaq_f32(acc3, a3, b3);
                i += 16;
            }
            while i + 4 <= len {
                let av = vld1q_f32(ap.add(i));
                let bv = vld1q_f32(bp.add(i));
                acc0 = vfmaq_f32(acc0, av, bv);
                i += 4;
            }

            let sum01 = vaddq_f32(acc0, acc1);
            let sum23 = vaddq_f32(acc2, acc3);
            let mut total = vaddvq_f32(vaddq_f32(sum01, sum23));
            while i < len {
                total += *ap.add(i) * *bp.add(i);
                i += 1;
            }
            total
        }
    }

    #[cfg(not(target_arch = "aarch64"))]
    {
        let mut s0 = 0.0f32;
        let mut s1 = 0.0f32;
        let mut s2 = 0.0f32;
        let mut s3 = 0.0f32;
        let mut s4 = 0.0f32;
        let mut s5 = 0.0f32;
        let mut s6 = 0.0f32;
        let mut s7 = 0.0f32;
        let mut i = 0usize;
        while i + 8 <= len {
            s0 += a[i] * b[i];
            s1 += a[i + 1] * b[i + 1];
            s2 += a[i + 2] * b[i + 2];
            s3 += a[i + 3] * b[i + 3];
            s4 += a[i + 4] * b[i + 4];
            s5 += a[i + 5] * b[i + 5];
            s6 += a[i + 6] * b[i + 6];
            s7 += a[i + 7] * b[i + 7];
            i += 8;
        }
        let mut total = ((s0 + s1) + (s2 + s3)) + ((s4 + s5) + (s6 + s7));
        while i < len {
            total += a[i] * b[i];
            i += 1;
        }
        total
    }
}

#[inline]
fn is_cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|flag| flag.load(AtomicOrdering::Relaxed))
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct BqCandidate {
    dist: u32,
    slot: u32,
}

impl PartialOrd for BqCandidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for BqCandidate {
    fn cmp(&self, other: &Self) -> Ordering {
        // Max-heap by Hamming distance so `peek()` is the worst (largest-distance) candidate.
        self.dist
            .cmp(&other.dist)
            .then_with(|| self.slot.cmp(&other.slot))
    }
}

/// Encodes an FP32 vector into 1-bit Binary Quantization (`v[i] > 0.0 -> 1`, else `0`).
/// Returns the number of set bits (popcount) of the encoded signature.
#[inline]
pub fn encode_bq_into(src: &[f32], dst: &mut [u64]) -> u32 {
    let words = dst.len();
    let mut popcnt = 0u32;
    let mut word_idx = 0usize;
    for chunk in src.chunks(64) {
        if word_idx >= words {
            break;
        }
        let mut bits = 0u64;
        for (bit_idx, &v) in chunk.iter().enumerate() {
            if v > 0.0 {
                bits |= 1u64 << bit_idx;
            }
        }
        dst[word_idx] = bits;
        popcnt += bits.count_ones();
        word_idx += 1;
    }
    while word_idx < words {
        dst[word_idx] = 0;
        word_idx += 1;
    }
    popcnt
}

/// Hardware-accelerated Hamming distance between two 1-bit quantized vectors.
/// Uses ARM64 NEON (`veorq_u8` + `vcntq_u8` + `vpadalq_u8`) on Apple Silicon / aarch64
/// and 4-wide unrolled `POPCNT` / SWAR elsewhere.
#[inline]
pub fn hamming_distance_bq(a: &[u64], b: &[u64]) -> u32 {
    debug_assert_eq!(a.len(), b.len());
    let words = a.len().min(b.len());

    #[cfg(target_arch = "aarch64")]
    {
        // SAFETY: NEON (`asimd`) is mandatory on all 64-bit ARM targets.
        unsafe {
            use std::arch::aarch64::{
                vaddq_u16, vaddvq_u32, vcntq_u8, vdupq_n_u16, veorq_u8, vld1q_u8, vpadalq_u8,
                vpaddlq_u16,
            };
            let byte_len = words * 8;
            let ap = a.as_ptr().cast::<u8>();
            let bp = b.as_ptr().cast::<u8>();
            let mut acc0 = vdupq_n_u16(0);
            let mut acc1 = vdupq_n_u16(0);
            let mut i = 0usize;
            // 32 bytes (256 bits) per loop -> 768d (96 bytes) finishes in 3 iterations.
            while i + 32 <= byte_len {
                let x0 = veorq_u8(vld1q_u8(ap.add(i)), vld1q_u8(bp.add(i)));
                let x1 = veorq_u8(vld1q_u8(ap.add(i + 16)), vld1q_u8(bp.add(i + 16)));
                acc0 = vpadalq_u8(acc0, vcntq_u8(x0));
                acc1 = vpadalq_u8(acc1, vcntq_u8(x1));
                i += 32;
            }
            if i + 16 <= byte_len {
                let x0 = veorq_u8(vld1q_u8(ap.add(i)), vld1q_u8(bp.add(i)));
                acc0 = vpadalq_u8(acc0, vcntq_u8(x0));
                i += 16;
            }
            let sum_u32 = vpaddlq_u16(vaddq_u16(acc0, acc1));
            let mut total = vaddvq_u32(sum_u32);
            if i < byte_len {
                total += (*a.get_unchecked(words - 1) ^ *b.get_unchecked(words - 1)).count_ones();
            }
            total
        }
    }

    #[cfg(not(target_arch = "aarch64"))]
    {
        let mut s0 = 0u32;
        let mut s1 = 0u32;
        let mut s2 = 0u32;
        let mut s3 = 0u32;
        let mut i = 0usize;
        while i + 4 <= words {
            s0 += (a[i] ^ b[i]).count_ones();
            s1 += (a[i + 1] ^ b[i + 1]).count_ones();
            s2 += (a[i + 2] ^ b[i + 2]).count_ones();
            s3 += (a[i + 3] ^ b[i + 3]).count_ones();
            i += 4;
        }
        let mut total = (s0 + s1) + (s2 + s3);
        while i < words {
            total += (a[i] ^ b[i]).count_ones();
            i += 1;
        }
        total
    }
}

#[inline]
fn pack_filter_tag(source_type_id: u16, model_id: u16) -> u32 {
    ((source_type_id as u32) << 16) | (model_id as u32)
}

#[inline]
fn intern_filter_tag(map: &mut HashMap<String, u16>, value: &str) -> u16 {
    if let Some(&id) = map.get(value) {
        return id;
    }
    let next_id = map.len();
    if next_id >= FILTER_TAG_OVERFLOW as usize {
        return FILTER_TAG_OVERFLOW;
    }
    let id = next_id as u16;
    map.insert(value.to_owned(), id);
    id
}

#[inline]
fn normalize_vector_into(src: &[f32], dst: &mut [f32]) -> bool {
    if src.len() != dst.len() || src.is_empty() {
        return false;
    }
    let norm_sq = dot_product_f32_simd(src, src);
    if !norm_sq.is_finite() || norm_sq <= 1e-12 {
        dst.fill(0.0);
        return false;
    }
    let inv_norm = 1.0f32 / norm_sq.sqrt();
    if !inv_norm.is_finite() {
        dst.fill(0.0);
        return false;
    }
    for (d, &s) in dst.iter_mut().zip(src.iter()) {
        *d = if s.is_finite() { s * inv_norm } else { 0.0 };
    }
    true
}

/// Contiguous `f32` unit-vector slab paired with a 1-bit Binary Quantization slab
/// (96 bytes/vector at 768d) for sub-millisecond ARM64 NEON / SWAR Hamming pre-filtering
/// followed by exact FP32 NEON cosine reranking.
#[derive(Debug)]
pub struct VectorStore {
    dims: usize,
    bq_words: usize,
    slab: Vec<f32>,
    bq_slab: Vec<u64>,
    slot_active: Vec<u8>,
    slot_filter_tags: Vec<u32>,
    source_type_ids: HashMap<String, u16>,
    model_ids: HashMap<String, u16>,
    metas: Vec<VectorSlotMeta>,
    id_to_slot: HashMap<String, usize>,
    free_slots: Vec<usize>,
    active_count: usize,
}

impl Default for VectorStore {
    fn default() -> Self {
        Self::new(DEFAULT_VECTOR_DIMS)
    }
}

impl VectorStore {
    pub fn new(dims: usize) -> Self {
        let dims = if dims == 0 { DEFAULT_VECTOR_DIMS } else { dims };
        Self {
            dims,
            bq_words: dims.div_ceil(64),
            slab: Vec::new(),
            bq_slab: Vec::new(),
            slot_active: Vec::new(),
            slot_filter_tags: Vec::new(),
            source_type_ids: HashMap::new(),
            model_ids: HashMap::new(),
            metas: Vec::new(),
            id_to_slot: HashMap::new(),
            free_slots: Vec::new(),
            active_count: 0,
        }
    }

    pub fn dims(&self) -> usize {
        self.dims
    }

    pub fn clear(&mut self) {
        self.slab.clear();
        self.bq_slab.clear();
        self.slot_active.clear();
        self.slot_filter_tags.clear();
        self.source_type_ids.clear();
        self.model_ids.clear();
        self.metas.clear();
        self.id_to_slot.clear();
        self.free_slots.clear();
        self.active_count = 0;
    }

    pub fn upsert(&mut self, entry: VectorEntryInput) -> Result<bool, String> {
        if entry.id.is_empty() {
            return Err("Vector entry id cannot be empty".to_string());
        }
        if entry.vector.len() != self.dims {
            if self.metas.is_empty() && !entry.vector.is_empty() {
                self.dims = entry.vector.len();
                self.bq_words = self.dims.div_ceil(64);
            } else {
                return Err(format!(
                    "Vector dimension mismatch: expected {}, got {}",
                    self.dims,
                    entry.vector.len()
                ));
            }
        }

        let st_id = intern_filter_tag(&mut self.source_type_ids, &entry.source_type);
        let model_id = intern_filter_tag(&mut self.model_ids, &entry.model);
        let filter_tag = pack_filter_tag(st_id, model_id);

        if let Some(&slot) = self.id_to_slot.get(&entry.id) {
            let offset = slot * self.dims;
            let bq_offset = slot * self.bq_words;
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
            if valid_norm {
                encode_bq_into(
                    &self.slab[offset..offset + self.dims],
                    &mut self.bq_slab[bq_offset..bq_offset + self.bq_words],
                );
            } else {
                self.bq_slab[bq_offset..bq_offset + self.bq_words].fill(0);
            }
            let meta = &mut self.metas[slot];
            if meta.deleted {
                meta.deleted = false;
                self.active_count += 1;
            }
            meta.source_id = entry.source_id;
            meta.source_type = entry.source_type;
            meta.model = entry.model;
            meta.content_hash = entry.content_hash;
            meta.valid_norm = valid_norm;
            self.slot_active[slot] = u8::from(valid_norm);
            self.slot_filter_tags[slot] = filter_tag;
            return Ok(false);
        }

        let slot = if let Some(reused) = self.free_slots.pop() {
            let offset = reused * self.dims;
            let bq_offset = reused * self.bq_words;
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
            if valid_norm {
                encode_bq_into(
                    &self.slab[offset..offset + self.dims],
                    &mut self.bq_slab[bq_offset..bq_offset + self.bq_words],
                );
            } else {
                self.bq_slab[bq_offset..bq_offset + self.bq_words].fill(0);
            }
            self.metas[reused] = VectorSlotMeta {
                id: entry.id.clone(),
                source_id: entry.source_id,
                source_type: entry.source_type,
                model: entry.model,
                content_hash: entry.content_hash,
                deleted: false,
                valid_norm,
            };
            self.slot_active[reused] = u8::from(valid_norm);
            self.slot_filter_tags[reused] = filter_tag;
            reused
        } else {
            let slot = self.metas.len();
            let offset = self.slab.len();
            let bq_offset = self.bq_slab.len();
            self.slab.resize(offset + self.dims, 0.0);
            self.bq_slab.resize(bq_offset + self.bq_words, 0);
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
            if valid_norm {
                encode_bq_into(
                    &self.slab[offset..offset + self.dims],
                    &mut self.bq_slab[bq_offset..bq_offset + self.bq_words],
                );
            }
            self.metas.push(VectorSlotMeta {
                id: entry.id.clone(),
                source_id: entry.source_id,
                source_type: entry.source_type,
                model: entry.model,
                content_hash: entry.content_hash,
                deleted: false,
                valid_norm,
            });
            self.slot_active.push(u8::from(valid_norm));
            self.slot_filter_tags.push(filter_tag);
            slot
        };

        self.id_to_slot.insert(entry.id, slot);
        self.active_count += 1;
        Ok(true)
    }

    pub fn upsert_batch(&mut self, entries: Vec<VectorEntryInput>) -> Result<usize, String> {
        if self.metas.is_empty()
            && let Some(first) = entries.first()
            && !first.vector.is_empty()
        {
            self.dims = first.vector.len();
            self.bq_words = self.dims.div_ceil(64);
        }
        let extra = entries.len().saturating_sub(self.free_slots.len());
        if extra > 0 {
            self.slab.reserve(extra * self.dims);
            self.bq_slab.reserve(extra * self.bq_words);
            self.slot_active.reserve(extra);
            self.slot_filter_tags.reserve(extra);
            self.metas.reserve(extra);
        }
        for entry in entries {
            self.upsert(entry)?;
        }
        Ok(self.active_count)
    }

    pub fn remove_by_id(&mut self, id: &str) -> bool {
        if let Some(slot) = self.id_to_slot.remove(id) {
            let meta = &mut self.metas[slot];
            if !meta.deleted {
                meta.deleted = true;
                meta.valid_norm = false;
                self.slot_active[slot] = 0;
                self.active_count = self.active_count.saturating_sub(1);
                self.free_slots.push(slot);
                return true;
            }
        }
        false
    }

    pub fn remove_batch(&mut self, ids: &[String]) -> usize {
        let mut removed = 0usize;
        for id in ids {
            if self.remove_by_id(id) {
                removed += 1;
            }
        }
        removed
    }

    pub fn remove_by_source_id(&mut self, source_id: &str) -> usize {
        let mut removed = 0usize;
        for (slot, meta) in self.metas.iter_mut().enumerate() {
            if !meta.deleted && meta.source_id == source_id {
                self.id_to_slot.remove(&meta.id);
                meta.deleted = true;
                meta.valid_norm = false;
                self.slot_active[slot] = 0;
                self.active_count = self.active_count.saturating_sub(1);
                self.free_slots.push(slot);
                removed += 1;
            }
        }
        removed
    }

    pub fn compact(&mut self) {
        if self.free_slots.is_empty() {
            return;
        }
        let mut next_slab = Vec::with_capacity(self.active_count * self.dims);
        let mut next_bq_slab = Vec::with_capacity(self.active_count * self.bq_words);
        let mut next_active = Vec::with_capacity(self.active_count);
        let mut next_tags = Vec::with_capacity(self.active_count);
        let mut next_source_type_ids = HashMap::new();
        let mut next_model_ids = HashMap::new();
        let mut next_metas = Vec::with_capacity(self.active_count);
        let mut next_map = HashMap::with_capacity(self.active_count);
        for (slot, meta) in self.metas.drain(..).enumerate() {
            if meta.deleted {
                continue;
            }
            let new_slot = next_metas.len();
            let offset = slot * self.dims;
            let bq_offset = slot * self.bq_words;
            next_slab.extend_from_slice(&self.slab[offset..offset + self.dims]);
            next_bq_slab.extend_from_slice(&self.bq_slab[bq_offset..bq_offset + self.bq_words]);
            next_active.push(u8::from(meta.valid_norm));
            let st_id = intern_filter_tag(&mut next_source_type_ids, &meta.source_type);
            let m_id = intern_filter_tag(&mut next_model_ids, &meta.model);
            next_tags.push(pack_filter_tag(st_id, m_id));
            next_map.insert(meta.id.clone(), new_slot);
            next_metas.push(meta);
        }
        self.slab = next_slab;
        self.bq_slab = next_bq_slab;
        self.slot_active = next_active;
        self.slot_filter_tags = next_tags;
        self.source_type_ids = next_source_type_ids;
        self.model_ids = next_model_ids;
        self.metas = next_metas;
        self.id_to_slot = next_map;
        self.free_slots.clear();
        self.active_count = self.metas.len();
    }

    pub fn stats(&self) -> VectorStoreStats {
        VectorStoreStats {
            total_slots: self.metas.len(),
            active_count: self.active_count,
            dims: self.dims,
            slab_bytes: self.slab.capacity() * std::mem::size_of::<f32>(),
            bq_bytes: self.bq_slab.capacity() * std::mem::size_of::<u64>(),
        }
    }

    #[inline]
    fn resolve_filter_ids(
        &self,
        options: &VectorSearchOptions,
    ) -> Option<(Option<u16>, Option<u16>)> {
        let st_id = match options.source_type.as_deref() {
            Some(st) => match self.source_type_ids.get(st) {
                Some(&id) => Some(id),
                None => {
                    if self.source_type_ids.len() < FILTER_TAG_OVERFLOW as usize {
                        return None;
                    }
                    Some(FILTER_TAG_OVERFLOW)
                }
            },
            None => None,
        };
        let model_id = match options.model.as_deref() {
            Some(m) => match self.model_ids.get(m) {
                Some(&id) => Some(id),
                None => {
                    if self.model_ids.len() < FILTER_TAG_OVERFLOW as usize {
                        return None;
                    }
                    Some(FILTER_TAG_OVERFLOW)
                }
            },
            None => None,
        };
        Some((st_id, model_id))
    }

    #[inline]
    fn slot_matches_filter(
        &self,
        slot: usize,
        st_id: Option<u16>,
        model_id: Option<u16>,
        src_filter: Option<&str>,
        model_filter: Option<&str>,
    ) -> bool {
        if st_id.is_none() && model_id.is_none() {
            return true;
        }
        let packed = self.slot_filter_tags[slot];
        if let Some(expected_st) = st_id {
            let tag_st = (packed >> 16) as u16;
            if tag_st != expected_st {
                return false;
            }
            if expected_st == FILTER_TAG_OVERFLOW
                && src_filter.is_some_and(|st| self.metas[slot].source_type != st)
            {
                return false;
            }
        }
        if let Some(expected_m) = model_id {
            let tag_m = (packed & 0xFFFF) as u16;
            if tag_m != expected_m {
                return false;
            }
            if expected_m == FILTER_TAG_OVERFLOW
                && model_filter.is_some_and(|m| self.metas[slot].model != m)
            {
                return false;
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn scan_bq_slot_range(
        &self,
        q_bq: &[u64],
        st_id: Option<u16>,
        model_id: Option<u16>,
        src_filter: Option<&str>,
        model_filter: Option<&str>,
        cap: usize,
        start: usize,
        end: usize,
        cancel: Option<&AtomicBool>,
    ) -> (usize, Vec<BqCandidate>) {
        let mut evaluated = 0usize;
        let mut heap: BinaryHeap<BqCandidate> = BinaryHeap::with_capacity(cap.min(2048) + 1);
        let mut worst_dist = u32::MAX;
        let bq_words = self.bq_words;
        let has_filter = st_id.is_some() || model_id.is_some();

        for slot in start..end {
            if ((slot - start) & (CANCEL_CHECK_STRIDE - 1)) == 0 && is_cancelled(cancel) {
                break;
            }
            if self.slot_active[slot] == 0 {
                continue;
            }
            if has_filter
                && !self.slot_matches_filter(slot, st_id, model_id, src_filter, model_filter)
            {
                continue;
            }
            evaluated += 1;
            let off = slot * bq_words;
            let dist = hamming_distance_bq(q_bq, &self.bq_slab[off..off + bq_words]);
            if heap.len() == cap {
                if dist >= worst_dist {
                    continue;
                }
                if let Some(mut top) = heap.peek_mut() {
                    *top = BqCandidate {
                        dist,
                        slot: slot as u32,
                    };
                }
                if let Some(top) = heap.peek() {
                    worst_dist = top.dist;
                }
            } else {
                heap.push(BqCandidate {
                    dist,
                    slot: slot as u32,
                });
                if heap.len() == cap
                    && let Some(top) = heap.peek()
                {
                    worst_dist = top.dist;
                }
            }
        }
        (evaluated, heap.into_vec())
    }

    #[allow(clippy::too_many_arguments)]
    fn scan_slot_range(
        &self,
        q_norm: &[f32],
        options: &VectorSearchOptions,
        st_id: Option<u16>,
        model_id: Option<u16>,
        heap_cap: usize,
        start: usize,
        end: usize,
        cancel: Option<&AtomicBool>,
    ) -> (usize, BinaryHeap<ScoredSlot>) {
        let mut evaluated = 0usize;
        let mut heap: BinaryHeap<ScoredSlot> = BinaryHeap::with_capacity(heap_cap.min(256) + 1);
        let dims = self.dims;
        let min_score = options.min_score;
        let src_filter = options.source_type.as_deref();
        let model_filter = options.model.as_deref();
        let has_filter = st_id.is_some() || model_id.is_some();

        for slot in start..end {
            if ((slot - start) & (CANCEL_CHECK_STRIDE - 1)) == 0 && is_cancelled(cancel) {
                break;
            }
            if self.slot_active[slot] == 0 {
                continue;
            }
            if has_filter
                && !self.slot_matches_filter(slot, st_id, model_id, src_filter, model_filter)
            {
                continue;
            }
            evaluated += 1;
            let off = slot * dims;
            let score = dot_product_f32_simd(q_norm, &self.slab[off..off + dims]);
            if !score.is_finite() || score <= min_score {
                continue;
            }
            if heap.len() == heap_cap
                && let Some(worst) = heap.peek()
                && score <= worst.score
            {
                continue;
            }
            push_scored_slot(&mut heap, heap_cap, ScoredSlot { slot, score });
        }
        (evaluated, heap)
    }

    #[allow(clippy::too_many_arguments)]
    fn scan_slot_range_deduped<'a>(
        &'a self,
        q_norm: &[f32],
        options: &VectorSearchOptions,
        st_id: Option<u16>,
        model_id: Option<u16>,
        limit: usize,
        start: usize,
        end: usize,
        cancel: Option<&AtomicBool>,
    ) -> (usize, HashMap<&'a str, ScoredSlot>) {
        let mut evaluated = 0usize;
        let mut best_by_source: HashMap<&'a str, ScoredSlot> =
            HashMap::with_capacity(limit.min(512));
        let mut worst: Option<(&'a str, ScoredSlot)> = None;
        let dims = self.dims;
        let source_filter = options.source_type.as_deref();
        let model_filter = options.model.as_deref();
        let min_score = options.min_score;
        let has_filter = st_id.is_some() || model_id.is_some();

        for slot in start..end {
            if ((slot - start) & (CANCEL_CHECK_STRIDE - 1)) == 0 && is_cancelled(cancel) {
                break;
            }
            if self.slot_active[slot] == 0 {
                continue;
            }
            if has_filter
                && !self.slot_matches_filter(slot, st_id, model_id, source_filter, model_filter)
            {
                continue;
            }
            evaluated += 1;
            let off = slot * dims;
            let score = dot_product_f32_simd(q_norm, &self.slab[off..off + dims]);
            if !score.is_finite() || score <= min_score {
                continue;
            }
            let cand = ScoredSlot { slot, score };
            if best_by_source.len() >= limit
                && let Some((_, w)) = worst
                && !is_better_scored_slot(cand, w)
            {
                continue;
            }
            insert_deduped_source(
                &mut best_by_source,
                &mut worst,
                limit,
                self.metas[slot].source_id.as_str(),
                cand,
            );
        }
        (evaluated, best_by_source)
    }

    pub fn search(
        &self,
        query_vector: &[f32],
        options: &VectorSearchOptions,
    ) -> Result<VectorSearchOutcome, String> {
        self.search_with_bq_options(
            query_vector,
            options,
            &VectorBqSearchOptions::default(),
            None,
        )
    }

    pub fn search_with_bq_options(
        &self,
        query_vector: &[f32],
        options: &VectorSearchOptions,
        bq_options: &VectorBqSearchOptions,
        cancel: Option<&AtomicBool>,
    ) -> Result<VectorSearchOutcome, String> {
        let started = Instant::now();
        let limit = options.limit.min(MAX_VECTOR_SEARCH_LIMIT);
        if is_cancelled(cancel) {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: true,
            });
        }
        if limit == 0 || self.active_count == 0 {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: false,
            });
        }
        if query_vector.len() != self.dims {
            return Err(format!(
                "Query vector dimension mismatch: expected {}, got {}",
                self.dims,
                query_vector.len()
            ));
        }

        let Some((st_id, model_id)) = self.resolve_filter_ids(options) else {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: false,
            });
        };

        let mut q_norm = vec![0.0f32; self.dims];
        if !normalize_vector_into(query_vector, &mut q_norm) {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: false,
            });
        }

        let total_slots = self.metas.len();
        let mut q_bq = vec![0u64; self.bq_words];
        let q_popcnt = encode_bq_into(&q_norm, &mut q_bq) as usize;
        let min_pop = (self.dims / 16).max(4);
        let use_bq_prefilter = !bq_options.exact_only
            && self.active_count > BQ_MIN_ACTIVE_VECTORS
            && self.dims >= BQ_MIN_DIMS
            && q_popcnt >= min_pop
            && q_popcnt <= self.dims.saturating_sub(min_pop);

        let (evaluated, raw_sorted) = if use_bq_prefilter {
            let rerank_k = bq_options
                .rerank_candidates
                .unwrap_or_else(|| {
                    if options.dedupe_by_source_id {
                        limit.saturating_mul(32).clamp(512, 1536)
                    } else {
                        limit.saturating_mul(24).clamp(384, 1024)
                    }
                })
                .max(limit)
                .min(total_slots);

            let num_chunks = 8usize.min((total_slots / 2048).max(1));
            let chunk_size = total_slots.div_ceil(num_chunks);
            let src_filter = options.source_type.as_deref();
            let model_filter = options.model.as_deref();

            let (total_eval, mut candidates) = if num_chunks <= 1 {
                self.scan_bq_slot_range(
                    &q_bq,
                    st_id,
                    model_id,
                    src_filter,
                    model_filter,
                    rerank_k,
                    0,
                    total_slots,
                    cancel,
                )
            } else {
                let chunk_results: Vec<Mutex<(usize, Vec<BqCandidate>)>> = (0..num_chunks)
                    .map(|_| Mutex::new((0, Vec::new())))
                    .collect();
                let pool = SearchPool::init_global();
                let q_bq_ref = q_bq.as_slice();
                let results_ref = &chunk_results;

                pool.scope_chunks_cancellable(num_chunks, cancel, &|chunk_idx| {
                    let start = chunk_idx * chunk_size;
                    let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                    if start >= end {
                        return;
                    }
                    let (ev, local_cands) = self.scan_bq_slot_range(
                        q_bq_ref,
                        st_id,
                        model_id,
                        src_filter,
                        model_filter,
                        rerank_k,
                        start,
                        end,
                        cancel,
                    );
                    if let Ok(mut guard) = results_ref[chunk_idx].lock() {
                        *guard = (ev, local_cands);
                    }
                });

                let mut total_eval = 0usize;
                let mut merged = Vec::with_capacity(num_chunks * rerank_k.min(256));
                for slot in chunk_results {
                    if let Ok(mut guard) = slot.lock() {
                        total_eval += guard.0;
                        merged.append(&mut guard.1);
                    }
                }
                (total_eval, merged)
            };

            if is_cancelled(cancel) {
                return Ok(VectorSearchOutcome {
                    items: Vec::new(),
                    total_vectors: self.active_count,
                    evaluated: total_eval,
                    duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                    cancelled: true,
                });
            }

            if candidates.len() > rerank_k {
                candidates.select_nth_unstable(rerank_k);
                candidates.truncate(rerank_k);
            }

            // Stage 2: Exact FP32 NEON cosine rerank on top-`rerank_k` Hamming candidates.
            let dims = self.dims;
            let min_score = options.min_score;
            let winners = if options.dedupe_by_source_id {
                let mut best_by_source: HashMap<&str, ScoredSlot> =
                    HashMap::with_capacity(limit.min(512));
                let mut worst: Option<(&str, ScoredSlot)> = None;
                for cand in &candidates {
                    let slot = cand.slot as usize;
                    let off = slot * dims;
                    let score = dot_product_f32_simd(&q_norm, &self.slab[off..off + dims]);
                    if !score.is_finite() || score <= min_score {
                        continue;
                    }
                    let scored = ScoredSlot { slot, score };
                    insert_deduped_source(
                        &mut best_by_source,
                        &mut worst,
                        limit,
                        self.metas[slot].source_id.as_str(),
                        scored,
                    );
                }
                let mut sorted: Vec<ScoredSlot> = best_by_source.into_values().collect();
                sorted.sort_unstable();
                sorted
            } else {
                let mut heap: BinaryHeap<ScoredSlot> =
                    BinaryHeap::with_capacity(limit.min(512) + 1);
                for cand in &candidates {
                    let slot = cand.slot as usize;
                    let off = slot * dims;
                    let score = dot_product_f32_simd(&q_norm, &self.slab[off..off + dims]);
                    if !score.is_finite() || score <= min_score {
                        continue;
                    }
                    push_scored_slot(&mut heap, limit, ScoredSlot { slot, score });
                }
                heap.into_sorted_vec()
            };
            (total_eval, winners)
        } else if options.dedupe_by_source_id {
            if total_slots < 2048 {
                let (ev, best_map) = self.scan_slot_range_deduped(
                    &q_norm,
                    options,
                    st_id,
                    model_id,
                    limit,
                    0,
                    total_slots,
                    cancel,
                );
                let mut winners: Vec<ScoredSlot> = best_map.into_values().collect();
                winners.sort_unstable();
                (ev, winners)
            } else {
                let num_chunks = 12usize.min((total_slots / 512).max(1));
                let chunk_size = total_slots.div_ceil(num_chunks);
                let chunk_results: Vec<Mutex<(usize, Vec<ScoredSlot>)>> = (0..num_chunks)
                    .map(|_| Mutex::new((0, Vec::new())))
                    .collect();

                let pool = SearchPool::init_global();
                let q_ref = q_norm.as_slice();
                let results_ref = &chunk_results;

                pool.scope_chunks_cancellable(num_chunks, cancel, &|chunk_idx| {
                    let start = chunk_idx * chunk_size;
                    let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                    if start >= end {
                        return;
                    }
                    let (ev, local_map) = self.scan_slot_range_deduped(
                        q_ref, options, st_id, model_id, limit, start, end, cancel,
                    );
                    if let Ok(mut guard) = results_ref[chunk_idx].lock() {
                        *guard = (ev, local_map.into_values().collect());
                    }
                });

                let mut total_eval = 0usize;
                let mut merged_by_source: HashMap<&str, ScoredSlot> =
                    HashMap::with_capacity(limit.min(512));
                let mut merged_worst: Option<(&str, ScoredSlot)> = None;
                for slot in chunk_results {
                    if let Ok(mut guard) = slot.lock() {
                        total_eval += guard.0;
                        for cand in guard.1.drain(..) {
                            let src = self.metas[cand.slot].source_id.as_str();
                            insert_deduped_source(
                                &mut merged_by_source,
                                &mut merged_worst,
                                limit,
                                src,
                                cand,
                            );
                        }
                    }
                }
                let mut winners: Vec<ScoredSlot> = merged_by_source.into_values().collect();
                winners.sort_unstable();
                (total_eval, winners)
            }
        } else if total_slots < 2048 {
            let (ev, heap) = self.scan_slot_range(
                &q_norm,
                options,
                st_id,
                model_id,
                limit,
                0,
                total_slots,
                cancel,
            );
            (ev, heap.into_sorted_vec())
        } else {
            let num_chunks = 12usize.min((total_slots / 512).max(1));
            let chunk_size = total_slots.div_ceil(num_chunks);
            let chunk_results: Vec<Mutex<(usize, Vec<ScoredSlot>)>> = (0..num_chunks)
                .map(|_| Mutex::new((0, Vec::new())))
                .collect();

            let pool = SearchPool::init_global();
            let q_ref = q_norm.as_slice();
            let results_ref = &chunk_results;

            pool.scope_chunks_cancellable(num_chunks, cancel, &|chunk_idx| {
                let start = chunk_idx * chunk_size;
                let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                if start >= end {
                    return;
                }
                let (ev, local_heap) = self
                    .scan_slot_range(q_ref, options, st_id, model_id, limit, start, end, cancel);
                if let Ok(mut guard) = results_ref[chunk_idx].lock() {
                    *guard = (ev, local_heap.into_vec());
                }
            });

            let mut total_eval = 0usize;
            let mut merged = BinaryHeap::with_capacity(limit.min(512) + 1);
            for slot in chunk_results {
                if let Ok(mut guard) = slot.lock() {
                    total_eval += guard.0;
                    for cand in guard.1.drain(..) {
                        push_scored_slot(&mut merged, limit, cand);
                    }
                }
            }
            (total_eval, merged.into_sorted_vec())
        };

        if is_cancelled(cancel) {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                cancelled: true,
            });
        }

        let mut items = Vec::with_capacity(limit.min(raw_sorted.len()));
        for cand in raw_sorted {
            let meta = &self.metas[cand.slot];
            items.push(VectorSearchHit {
                id: meta.id.clone(),
                source_id: meta.source_id.clone(),
                source_type: meta.source_type.clone(),
                model: meta.model.clone(),
                content_hash: meta.content_hash.clone(),
                score: cand.score,
            });
            if items.len() >= limit {
                break;
            }
        }

        Ok(VectorSearchOutcome {
            items,
            total_vectors: self.active_count,
            evaluated,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            cancelled: false,
        })
    }

    pub fn encode_snapshot_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(
            VECTOR_SNAPSHOT_HEADER_LEN + self.active_count * (self.dims * 4 + 96),
        );
        out.resize(VECTOR_SNAPSHOT_HEADER_LEN, 0);

        let mut written = 0u32;
        for (slot, meta) in self.metas.iter().enumerate() {
            if meta.deleted {
                continue;
            }
            written += 1;
            write_len_str(&mut out, &meta.id);
            write_len_str(&mut out, &meta.source_id);
            write_len_str(&mut out, &meta.source_type);
            write_len_str(&mut out, &meta.model);
            match meta.content_hash.as_deref() {
                Some(h) => {
                    out.push(1);
                    write_len_str(&mut out, h);
                }
                None => out.push(0),
            }
            out.push(u8::from(meta.valid_norm));
            let off = slot * self.dims;
            for &v in &self.slab[off..off + self.dims] {
                out.extend_from_slice(&v.to_le_bytes());
            }
        }

        out[0..8].copy_from_slice(VECTOR_SNAPSHOT_MAGIC);
        out[8..12].copy_from_slice(&1u32.to_le_bytes());
        out[12..16].copy_from_slice(&(self.dims as u32).to_le_bytes());
        out[16..20].copy_from_slice(&written.to_le_bytes());
        let crc = crc32_update(crc32_ieee(&out[0..20]), &out[VECTOR_SNAPSHOT_HEADER_LEN..]);
        out[20..24].copy_from_slice(&crc.to_le_bytes());
        out
    }

    pub fn save_snapshot(&self, path: &Path) -> Result<usize, String> {
        let out = self.encode_snapshot_bytes();
        write_atomic_durable(path, &out)?;
        Ok(out.len())
    }

    pub fn load_snapshot(&mut self, path: &Path) -> Result<VectorStoreStats, String> {
        let raw = fs::read(path).map_err(|e| e.to_string())?;
        if raw.len() < VECTOR_SNAPSHOT_HEADER_LEN || &raw[0..8] != VECTOR_SNAPSHOT_MAGIC {
            return Err("Invalid TUFFVEC1 vector snapshot header".to_string());
        }
        let version = u32::from_le_bytes(raw[8..12].try_into().unwrap());
        if version != 1 {
            return Err(format!("Unsupported TUFFVEC1 version: {version}"));
        }
        let stored_crc = u32::from_le_bytes(raw[20..24].try_into().unwrap());
        let computed_crc =
            crc32_update(crc32_ieee(&raw[0..20]), &raw[VECTOR_SNAPSHOT_HEADER_LEN..]);
        if stored_crc != computed_crc {
            return Err("TUFFVEC1 snapshot CRC32 checksum mismatch".to_string());
        }

        let dims = u32::from_le_bytes(raw[12..16].try_into().unwrap()) as usize;
        let count = u32::from_le_bytes(raw[16..20].try_into().unwrap()) as usize;
        if dims == 0 || dims > 16_384 || count > 5_000_000 {
            return Err("TUFFVEC1 header dimensions/count out of safe range".to_string());
        }
        // Validate minimum payload byte size before allocating slabs so crafted headers cannot OOM.
        let remaining = raw.len().saturating_sub(VECTOR_SNAPSHOT_HEADER_LEN);
        let min_entry_bytes = dims
            .checked_mul(4)
            .and_then(|v| v.checked_add(18))
            .ok_or_else(|| "TUFFVEC1 entry size overflow".to_string())?;
        let min_payload_bytes = count
            .checked_mul(min_entry_bytes)
            .ok_or_else(|| "TUFFVEC1 payload size overflow".to_string())?;
        if min_payload_bytes > remaining {
            return Err("TUFFVEC1 header count exceeds remaining file size".to_string());
        }

        let mut next = VectorStore::new(dims);
        let slab_floats = count
            .checked_mul(dims)
            .ok_or_else(|| "TUFFVEC1 slab capacity overflow".to_string())?;
        let bq_total_words = count
            .checked_mul(next.bq_words)
            .ok_or_else(|| "TUFFVEC1 BQ slab capacity overflow".to_string())?;
        next.slab
            .try_reserve(slab_floats)
            .map_err(|e| format!("TUFFVEC1 slab allocation failed: {e}"))?;
        next.bq_slab
            .try_reserve(bq_total_words)
            .map_err(|e| format!("TUFFVEC1 BQ slab allocation failed: {e}"))?;
        next.slot_active
            .try_reserve(count)
            .map_err(|e| format!("TUFFVEC1 active flags allocation failed: {e}"))?;
        next.slot_filter_tags
            .try_reserve(count)
            .map_err(|e| format!("TUFFVEC1 filter tags allocation failed: {e}"))?;
        next.metas
            .try_reserve(count)
            .map_err(|e| format!("TUFFVEC1 metas allocation failed: {e}"))?;
        next.id_to_slot
            .try_reserve(count)
            .map_err(|e| format!("TUFFVEC1 map allocation failed: {e}"))?;

        let mut cursor = VECTOR_SNAPSHOT_HEADER_LEN;
        for _ in 0..count {
            let id = read_len_str(&raw, &mut cursor)?;
            let source_id = read_len_str(&raw, &mut cursor)?;
            let source_type = read_len_str(&raw, &mut cursor)?;
            let model = read_len_str(&raw, &mut cursor)?;
            let has_hash = read_byte(&raw, &mut cursor)?;
            let content_hash = if has_hash != 0 {
                Some(read_len_str(&raw, &mut cursor)?)
            } else {
                None
            };
            let valid_norm = read_byte(&raw, &mut cursor)? != 0;

            let vec_bytes_len = dims
                .checked_mul(4)
                .ok_or_else(|| "Vector byte length overflow".to_string())?;
            let end = cursor
                .checked_add(vec_bytes_len)
                .ok_or_else(|| "Vector cursor overflow".to_string())?;
            let vslice = raw
                .get(cursor..end)
                .ok_or_else(|| "Unexpected EOF reading vector data".to_string())?;
            cursor = end;

            let slot = next.metas.len();
            let slab_start = next.slab.len();
            for &chunk in vslice.as_chunks::<4>().0 {
                next.slab.push(f32::from_le_bytes(chunk));
            }
            let bq_start = next.bq_slab.len();
            next.bq_slab.resize(bq_start + next.bq_words, 0);
            if valid_norm {
                encode_bq_into(
                    &next.slab[slab_start..slab_start + dims],
                    &mut next.bq_slab[bq_start..bq_start + next.bq_words],
                );
            }
            let st_id = intern_filter_tag(&mut next.source_type_ids, &source_type);
            let m_id = intern_filter_tag(&mut next.model_ids, &model);
            next.slot_active.push(u8::from(valid_norm));
            next.slot_filter_tags.push(pack_filter_tag(st_id, m_id));
            next.id_to_slot.insert(id.clone(), slot);
            next.metas.push(VectorSlotMeta {
                id,
                source_id,
                source_type,
                model,
                content_hash,
                deleted: false,
                valid_norm,
            });
            next.active_count += 1;
        }

        *self = next;
        Ok(self.stats())
    }
}

fn write_len_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    out.extend_from_slice(&(b.len() as u32).to_le_bytes());
    out.extend_from_slice(b);
}

fn read_byte(raw: &[u8], cursor: &mut usize) -> Result<u8, String> {
    let &b = raw
        .get(*cursor)
        .ok_or_else(|| "Unexpected EOF reading vector snapshot byte".to_string())?;
    *cursor += 1;
    Ok(b)
}

fn read_len_str(raw: &[u8], cursor: &mut usize) -> Result<String, String> {
    let len_slice = raw
        .get(*cursor..*cursor + 4)
        .ok_or_else(|| "Unexpected EOF reading vector snapshot string len".to_string())?;
    *cursor += 4;
    let len = u32::from_le_bytes(len_slice.try_into().unwrap()) as usize;
    let end = cursor
        .checked_add(len)
        .ok_or_else(|| "Vector snapshot string length overflow".to_string())?;
    let bytes = raw
        .get(*cursor..end)
        .ok_or_else(|| "Unexpected EOF reading vector snapshot string".to_string())?;
    *cursor = end;
    String::from_utf8(bytes.to_vec()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simd_cosine_top_k_dedupes_sources_and_roundtrips_snapshot() {
        let mut store = VectorStore::new(8);
        store
            .upsert_batch(vec![
                VectorEntryInput {
                    id: "doc1#p1".into(),
                    source_id: "/docs/a.pdf".into(),
                    source_type: "file".into(),
                    model: "gemma2".into(),
                    content_hash: Some("h1".into()),
                    vector: vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                },
                VectorEntryInput {
                    id: "doc1#p2".into(),
                    source_id: "/docs/a.pdf".into(),
                    source_type: "file".into(),
                    model: "gemma2".into(),
                    content_hash: Some("h1".into()),
                    vector: vec![0.9, 0.4, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                },
                VectorEntryInput {
                    id: "doc2#p1".into(),
                    source_id: "/docs/b.pdf".into(),
                    source_type: "file".into(),
                    model: "gemma2".into(),
                    content_hash: Some("h2".into()),
                    vector: vec![0.7, 0.7, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                },
                VectorEntryInput {
                    id: "doc3#p1".into(),
                    source_id: "/docs/c.pdf".into(),
                    source_type: "file".into(),
                    model: "other".into(),
                    content_hash: None,
                    vector: vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                },
            ])
            .unwrap();

        let opts = VectorSearchOptions {
            limit: 5,
            min_score: 0.3,
            source_type: Some("file".into()),
            model: Some("gemma2".into()),
            dedupe_by_source_id: true,
        };
        let res = store
            .search(&[1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], &opts)
            .unwrap();
        assert_eq!(res.items.len(), 2);
        assert_eq!(res.items[0].source_id, "/docs/a.pdf");
        assert!((res.items[0].score - 1.0).abs() < 1e-5);
        assert_eq!(res.items[1].source_id, "/docs/b.pdf");
        assert!((res.items[1].score - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-4);

        let snap = std::env::temp_dir().join(format!("tuffvec1-test-{}.bin", std::process::id()));
        store.save_snapshot(&snap).unwrap();
        let mut loaded = VectorStore::new(8);
        loaded.load_snapshot(&snap).unwrap();
        assert_eq!(loaded.stats().active_count, 4);
        let res2 = loaded
            .search(&[1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], &opts)
            .unwrap();
        assert_eq!(res2.items.len(), 2);
        assert_eq!(res2.items[0].source_id, "/docs/a.pdf");
        let _ = fs::remove_file(&snap);
    }

    #[test]
    fn rejects_crafted_vector_snapshot_header_with_inflated_count_without_allocating() {
        let bad = std::env::temp_dir().join(format!(
            "tuffvec1-inflated-header-{}.bin",
            std::process::id()
        ));
        let mut header = vec![0u8; VECTOR_SNAPSHOT_HEADER_LEN];
        header[0..8].copy_from_slice(VECTOR_SNAPSHOT_MAGIC);
        header[8..12].copy_from_slice(&1u32.to_le_bytes());
        header[12..16].copy_from_slice(&768u32.to_le_bytes());
        header[16..20].copy_from_slice(&1_000_000u32.to_le_bytes());
        let crc = crc32_ieee(&header[0..20]);
        header[20..24].copy_from_slice(&crc.to_le_bytes());
        fs::write(&bad, &header).unwrap();

        let mut store = VectorStore::new(768);
        let err = store.load_snapshot(&bad).unwrap_err();
        assert!(err.contains("remaining file size"));
        let _ = fs::remove_file(&bad);
    }

    #[test]
    fn dedupe_by_source_id_never_crowds_out_second_file_and_handles_high_limit() {
        let mut store = VectorStore::new(4);
        let mut entries = Vec::new();
        // 12 high-scoring chunks for file A (more than 4x limit=2).
        for p in 0..12 {
            entries.push(VectorEntryInput {
                id: format!("a#p{p}"),
                source_id: "/docs/a.pdf".into(),
                source_type: "file".into(),
                model: "gemma2".into(),
                content_hash: Some(format!("hash-a-{p}")),
                vector: vec![1.0, (p as f32) * 0.01, 0.0, 0.0],
            });
        }
        // 1 lower-but-qualifying chunk for file B.
        entries.push(VectorEntryInput {
            id: "b#p0".into(),
            source_id: "/docs/b.pdf".into(),
            source_type: "file".into(),
            model: "gemma2".into(),
            content_hash: Some("hash-b-0".into()),
            vector: vec![0.8, 0.6, 0.0, 0.0],
        });
        store.upsert_batch(entries).unwrap();

        let opts = VectorSearchOptions {
            limit: 2,
            min_score: 0.5,
            source_type: Some("file".into()),
            model: Some("gemma2".into()),
            dedupe_by_source_id: true,
        };
        let res = store.search(&[1.0, 0.0, 0.0, 0.0], &opts).unwrap();
        assert_eq!(res.items.len(), 2);
        assert_eq!(res.items[0].source_id, "/docs/a.pdf");
        assert_eq!(res.items[0].id, "a#p0");
        assert_eq!(res.items[1].source_id, "/docs/b.pdf");
        assert_eq!(res.items[1].id, "b#p0");

        // High limit (500) must not panic in clamp bounds.
        let high = VectorSearchOptions { limit: 500, ..opts };
        let res_high = store.search(&[1.0, 0.0, 0.0, 0.0], &high).unwrap();
        assert_eq!(res_high.items.len(), 2);
    }

    fn pseudo_unit_vec(seed: u64, dims: usize) -> Vec<f32> {
        let mut s = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15).wrapping_add(1);
        let mut out = Vec::with_capacity(dims);
        for _ in 0..dims {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            // Map to [-1.0, 1.0)
            let v = ((s >> 40) as f32) * (1.0 / (1u32 << 23) as f32) - 1.0;
            out.push(v);
        }
        out
    }

    #[test]
    fn bq_hamming_matches_scalar_reference_across_dimensions() {
        for dims in [64usize, 128, 192, 384, 768, 777, 1024, 1536] {
            let words = dims.div_ceil(64);
            let a = pseudo_unit_vec(101 + dims as u64, dims);
            let b = pseudo_unit_vec(202 + dims as u64, dims);
            let mut ba = vec![0u64; words];
            let mut bb = vec![0u64; words];
            encode_bq_into(&a, &mut ba);
            encode_bq_into(&b, &mut bb);
            let scalar: u32 = ba
                .iter()
                .zip(bb.iter())
                .map(|(x, y)| (x ^ y).count_ones())
                .sum();
            assert_eq!(hamming_distance_bq(&ba, &bb), scalar, "dims={dims}");
        }
    }

    #[test]
    fn bq_prefilter_achieves_high_recall_and_supports_remove_batch_and_cancel() {
        let dims = 768usize;
        let count = 50_000usize;
        let mut store = VectorStore::new(dims);
        let query = pseudo_unit_vec(42, dims);

        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            let mut v = pseudo_unit_vec(10_000 + i as u64, dims);
            // Plant 20 genuine semantic neighbors across the corpus with strong cosine similarity.
            if i < 20 {
                let mix = 0.55 + (i as f32) * 0.02;
                for (dst, &q) in v.iter_mut().zip(query.iter()) {
                    *dst = *dst * (1.0 - mix) + q * mix;
                }
            }
            entries.push(VectorEntryInput {
                id: format!("v-{i}"),
                source_id: format!("/corpus/doc-{i}.md"),
                source_type: "file".into(),
                model: "gemma2".into(),
                content_hash: None,
                vector: v,
            });
        }
        store.upsert_batch(entries).unwrap();
        assert_eq!(store.stats().bq_bytes, count * 96);

        let opts = VectorSearchOptions {
            limit: 10,
            min_score: 0.1,
            source_type: Some("file".into()),
            model: Some("gemma2".into()),
            dedupe_by_source_id: true,
        };

        let exact = store
            .search_with_bq_options(
                &query,
                &opts,
                &VectorBqSearchOptions {
                    rerank_candidates: None,
                    exact_only: true,
                },
                None,
            )
            .unwrap();
        // Warm up thread pool once, then measure median of 5 BQ searches.
        let _ = store.search(&query, &opts).unwrap();
        let mut durations = Vec::with_capacity(5);
        let mut bq = None;
        for _ in 0..5 {
            let res = store.search(&query, &opts).unwrap();
            durations.push(res.duration_ms);
            bq = Some(res);
        }
        durations.sort_by(|a, b| a.total_cmp(b));
        let median_ms = durations[durations.len() / 2];
        let bq = bq.unwrap();

        let exact_ids: std::collections::HashSet<&str> =
            exact.items.iter().map(|h| h.id.as_str()).collect();
        let overlap = bq
            .items
            .iter()
            .filter(|h| exact_ids.contains(h.id.as_str()))
            .count();
        let recall = overlap as f64 / exact_ids.len().max(1) as f64;
        eprintln!(
            "[vector_store 50k x 768d] exact={:.3}ms bq_median={:.3}ms recall@10={:.3}",
            exact.duration_ms, median_ms, recall
        );
        assert!(
            recall >= 0.99,
            "Expected >=99% Recall@10, got {:.3} (overlap {}/{})",
            recall,
            overlap,
            exact_ids.len()
        );
        #[cfg(not(debug_assertions))]
        assert!(
            median_ms < 2.0,
            "Expected sub-millisecond (or <2ms under load) 50k x 768d BQ scan in release, got {:.3}ms",
            median_ms
        );

        // Verify remove_batch & cooperative cancellation.
        let removed = store.remove_batch(&["v-19".into(), "v-18".into(), "missing".into()]);
        assert_eq!(removed, 2);
        assert_eq!(store.stats().active_count, count - 2);

        let cancel = AtomicBool::new(true);
        let cancelled = store
            .search_with_bq_options(
                &query,
                &opts,
                &VectorBqSearchOptions::default(),
                Some(&cancel),
            )
            .unwrap();
        assert!(cancelled.cancelled);
        assert!(cancelled.items.is_empty());
    }
}
