use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use crate::search_pool::SearchPool;
use crate::snapshot::{crc32_ieee, crc32_update, write_atomic_durable};

pub const VECTOR_SNAPSHOT_MAGIC: &[u8; 8] = b"TUFFVEC1";
const VECTOR_SNAPSHOT_HEADER_LEN: usize = 24;
const DEFAULT_VECTOR_DIMS: usize = 768;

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

#[derive(Debug, Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorSearchOutcome {
    pub items: Vec<VectorSearchHit>,
    pub total_vectors: usize,
    pub evaluated: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct VectorStoreStats {
    pub total_slots: usize,
    pub active_count: usize,
    pub dims: usize,
    pub slab_bytes: usize,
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

/// Contiguous `f32` unit-vector slab with SIMD cosine similarity and binary top-K heap.
/// Pre-normalizes inserted vectors so search executes pure hardware FMA dot products.
#[derive(Debug)]
pub struct VectorStore {
    dims: usize,
    slab: Vec<f32>,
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
        Self {
            dims: if dims == 0 { DEFAULT_VECTOR_DIMS } else { dims },
            slab: Vec::new(),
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
            } else {
                return Err(format!(
                    "Vector dimension mismatch: expected {}, got {}",
                    self.dims,
                    entry.vector.len()
                ));
            }
        }

        if let Some(&slot) = self.id_to_slot.get(&entry.id) {
            let offset = slot * self.dims;
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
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
            return Ok(false);
        }

        let slot = if let Some(reused) = self.free_slots.pop() {
            let offset = reused * self.dims;
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
            self.metas[reused] = VectorSlotMeta {
                id: entry.id.clone(),
                source_id: entry.source_id,
                source_type: entry.source_type,
                model: entry.model,
                content_hash: entry.content_hash,
                deleted: false,
                valid_norm,
            };
            reused
        } else {
            let slot = self.metas.len();
            let offset = self.slab.len();
            self.slab.resize(offset + self.dims, 0.0);
            let valid_norm =
                normalize_vector_into(&entry.vector, &mut self.slab[offset..offset + self.dims]);
            self.metas.push(VectorSlotMeta {
                id: entry.id.clone(),
                source_id: entry.source_id,
                source_type: entry.source_type,
                model: entry.model,
                content_hash: entry.content_hash,
                deleted: false,
                valid_norm,
            });
            slot
        };

        self.id_to_slot.insert(entry.id, slot);
        self.active_count += 1;
        Ok(true)
    }

    pub fn upsert_batch(&mut self, entries: Vec<VectorEntryInput>) -> Result<usize, String> {
        let extra = entries.len().saturating_sub(self.free_slots.len());
        if extra > 0 {
            self.slab.reserve(extra * self.dims);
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
                self.active_count = self.active_count.saturating_sub(1);
                self.free_slots.push(slot);
                return true;
            }
        }
        false
    }

    pub fn remove_by_source_id(&mut self, source_id: &str) -> usize {
        let mut removed = 0usize;
        for (slot, meta) in self.metas.iter_mut().enumerate() {
            if !meta.deleted && meta.source_id == source_id {
                self.id_to_slot.remove(&meta.id);
                meta.deleted = true;
                meta.valid_norm = false;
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
        let mut next_metas = Vec::with_capacity(self.active_count);
        let mut next_map = HashMap::with_capacity(self.active_count);
        for (slot, meta) in self.metas.drain(..).enumerate() {
            if meta.deleted {
                continue;
            }
            let new_slot = next_metas.len();
            let offset = slot * self.dims;
            next_slab.extend_from_slice(&self.slab[offset..offset + self.dims]);
            next_map.insert(meta.id.clone(), new_slot);
            next_metas.push(meta);
        }
        self.slab = next_slab;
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
        }
    }

    fn scan_slot_range(
        &self,
        q_norm: &[f32],
        options: &VectorSearchOptions,
        heap_cap: usize,
        start: usize,
        end: usize,
    ) -> (usize, BinaryHeap<ScoredSlot>) {
        let mut evaluated = 0usize;
        let mut heap: BinaryHeap<ScoredSlot> = BinaryHeap::with_capacity(heap_cap.min(256) + 1);
        let dims = self.dims;
        let min_score = options.min_score;
        let src_filter = options.source_type.as_deref();
        let model_filter = options.model.as_deref();

        for slot in start..end {
            let meta = &self.metas[slot];
            if meta.deleted || !meta.valid_norm {
                continue;
            }
            if let Some(st) = src_filter
                && meta.source_type != st
            {
                continue;
            }
            if let Some(m) = model_filter
                && meta.model != m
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

    fn scan_slot_range_deduped<'a>(
        &'a self,
        q_norm: &[f32],
        options: &VectorSearchOptions,
        limit: usize,
        start: usize,
        end: usize,
    ) -> (usize, HashMap<&'a str, ScoredSlot>) {
        let mut evaluated = 0usize;
        let mut best_by_source: HashMap<&'a str, ScoredSlot> =
            HashMap::with_capacity(limit.min(512));
        let mut worst: Option<(&'a str, ScoredSlot)> = None;
        let dims = self.dims;
        let source_filter = options.source_type.as_deref();
        let model_filter = options.model.as_deref();
        let min_score = options.min_score;

        for (slot, meta) in self.metas.iter().enumerate().take(end).skip(start) {
            if meta.deleted || !meta.valid_norm {
                continue;
            }
            if let Some(sf) = source_filter
                && meta.source_type != sf
            {
                continue;
            }
            if let Some(mf) = model_filter
                && meta.model != mf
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
                meta.source_id.as_str(),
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
        let started = Instant::now();
        let limit = options.limit.min(MAX_VECTOR_SEARCH_LIMIT);
        if limit == 0 || self.active_count == 0 {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            });
        }
        if query_vector.len() != self.dims {
            return Err(format!(
                "Query vector dimension mismatch: expected {}, got {}",
                self.dims,
                query_vector.len()
            ));
        }

        let mut q_norm = vec![0.0f32; self.dims];
        if !normalize_vector_into(query_vector, &mut q_norm) {
            return Ok(VectorSearchOutcome {
                items: Vec::new(),
                total_vectors: self.active_count,
                evaluated: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            });
        }

        let total_slots = self.metas.len();
        let (evaluated, raw_sorted) = if options.dedupe_by_source_id {
            if total_slots < 2048 {
                let (ev, best_map) =
                    self.scan_slot_range_deduped(&q_norm, options, limit, 0, total_slots);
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

                pool.scope_chunks(num_chunks, &|chunk_idx| {
                    let start = chunk_idx * chunk_size;
                    let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                    if start >= end {
                        return;
                    }
                    let (ev, local_map) =
                        self.scan_slot_range_deduped(q_ref, options, limit, start, end);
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
            let (ev, heap) = self.scan_slot_range(&q_norm, options, limit, 0, total_slots);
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

            pool.scope_chunks(num_chunks, &|chunk_idx| {
                let start = chunk_idx * chunk_size;
                let end = ((chunk_idx + 1) * chunk_size).min(total_slots);
                if start >= end {
                    return;
                }
                let (ev, local_heap) = self.scan_slot_range(q_ref, options, limit, start, end);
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
        next.slab
            .try_reserve(slab_floats)
            .map_err(|e| format!("TUFFVEC1 slab allocation failed: {e}"))?;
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
            for chunk in vslice.chunks_exact(4) {
                next.slab
                    .push(f32::from_le_bytes(chunk.try_into().unwrap()));
            }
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
}
