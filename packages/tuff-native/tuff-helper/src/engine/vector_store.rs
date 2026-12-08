use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::sync::RwLock;
use std::time::Instant;

use serde_json::Value;

use crate::protocol::{
    VectorMutationResult, VectorRemoveParams, VectorSearchMatch, VectorSearchParams,
    VectorSearchResult, VectorStats, VectorUpsertItem,
};

#[derive(Debug, Clone)]
struct VectorEntryMeta {
    id: String,
    source: String,
    metadata: Option<Value>,
}

#[derive(Debug, Default)]
struct VectorSlabInner {
    dim: usize,
    /// Contiguous L2-normalized f32 slab (`len == metas.len() * dim`).
    slab: Vec<f32>,
    metas: Vec<VectorEntryMeta>,
    index_by_key: HashMap<String, usize>,
}

#[derive(Debug, Clone, Copy)]
struct MinScored {
    score: f32,
    slot: usize,
}

impl PartialEq for MinScored {
    fn eq(&self, other: &Self) -> bool {
        self.score.to_bits() == other.score.to_bits() && self.slot == other.slot
    }
}

impl Eq for MinScored {}

impl PartialOrd for MinScored {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for MinScored {
    fn cmp(&self, other: &Self) -> Ordering {
        // Reverse order for min-heap so `peek()` is the smallest score in top-K.
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| other.slot.cmp(&self.slot))
    }
}

pub struct VectorStore {
    inner: RwLock<VectorSlabInner>,
}

impl Default for VectorStore {
    fn default() -> Self {
        Self::new()
    }
}

impl VectorStore {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(VectorSlabInner::default()),
        }
    }

    pub fn stats(&self) -> VectorStats {
        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        VectorStats {
            total_vectors: guard.metas.len(),
            dimension: guard.dim,
            slab_bytes: guard.slab.len() * std::mem::size_of::<f32>(),
        }
    }

    pub fn upsert(&self, items: Vec<VectorUpsertItem>) -> Result<VectorMutationResult, String> {
        if items.is_empty() {
            let s = self.stats();
            return Ok(VectorMutationResult {
                affected: 0,
                total_vectors: s.total_vectors,
                dimension: s.dimension,
            });
        }

        // Normalize and validate vectors OUTSIDE the write lock.
        let mut prepared = Vec::with_capacity(items.len());
        let first_dim = items[0].vector.len();
        if first_dim == 0 || first_dim > 8192 {
            return Err(format!("invalid vector dimension: {first_dim}"));
        }
        for item in items {
            if item.vector.len() != first_dim {
                return Err(format!(
                    "vector dimension mismatch in batch: expected {first_dim}, got {}",
                    item.vector.len()
                ));
            }
            let normalized = normalize_vector(&item.vector)?;
            prepared.push((item.id, item.source, item.metadata, normalized));
        }

        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        if guard.dim == 0 {
            guard.dim = first_dim;
        } else if guard.dim != first_dim {
            return Err(format!(
                "vector store dimension mismatch: store has {}, got {first_dim}",
                guard.dim
            ));
        }

        let dim = guard.dim;
        let affected = prepared.len();
        for (id, source, metadata, normalized) in prepared {
            let key = vector_key(&source, &id);
            if let Some(&slot) = guard.index_by_key.get(&key) {
                let start = slot * dim;
                guard.slab[start..start + dim].copy_from_slice(&normalized);
                guard.metas[slot].metadata = metadata;
            } else {
                let slot = guard.metas.len();
                guard.slab.extend_from_slice(&normalized);
                guard.metas.push(VectorEntryMeta {
                    id,
                    source,
                    metadata,
                });
                guard.index_by_key.insert(key, slot);
            }
        }

        Ok(VectorMutationResult {
            affected,
            total_vectors: guard.metas.len(),
            dimension: guard.dim,
        })
    }

    pub fn remove(&self, params: &VectorRemoveParams) -> VectorMutationResult {
        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let before = guard.metas.len();
        let dim = guard.dim;
        if before == 0 || dim == 0 {
            return VectorMutationResult {
                affected: 0,
                total_vectors: 0,
                dimension: dim,
            };
        }

        let id_set: HashSet<&str> = params.ids.iter().map(String::as_str).collect();
        let id_prefix = params.id_prefix.as_deref();
        let mut remove_slots = Vec::new();
        for (slot, meta) in guard.metas.iter().enumerate() {
            let src_ok = params.source.as_deref().is_none_or(|s| meta.source == s);
            let id_ok = params.ids.is_empty() || id_set.contains(meta.id.as_str());
            let prefix_ok = id_prefix.is_none_or(|prefix| meta.id.starts_with(prefix));
            if src_ok
                && id_ok
                && prefix_ok
                && (params.source.is_some() || !params.ids.is_empty() || id_prefix.is_some())
            {
                remove_slots.push(slot);
            }
        }

        // Swap-remove from highest index downward to keep slot indices valid.
        remove_slots.sort_unstable_by(|a, b| b.cmp(a));
        for slot in remove_slots {
            let last_slot = guard.metas.len() - 1;
            let removed_key = vector_key(&guard.metas[slot].source, &guard.metas[slot].id);
            guard.index_by_key.remove(&removed_key);

            if slot != last_slot {
                let last_start = last_slot * dim;
                let dst_start = slot * dim;
                for i in 0..dim {
                    guard.slab[dst_start + i] = guard.slab[last_start + i];
                }
                let moved = guard.metas.pop().unwrap();
                let moved_key = vector_key(&moved.source, &moved.id);
                guard.metas[slot] = moved;
                guard.index_by_key.insert(moved_key, slot);
            } else {
                guard.metas.pop();
            }
            let new_slab_len = guard.metas.len() * dim;
            guard.slab.truncate(new_slab_len);
        }

        if guard.metas.is_empty() {
            guard.dim = 0;
        }

        VectorMutationResult {
            affected: before.saturating_sub(guard.metas.len()),
            total_vectors: guard.metas.len(),
            dimension: guard.dim,
        }
    }

    pub fn search(&self, params: &VectorSearchParams) -> Result<VectorSearchResult, String> {
        let started = Instant::now();
        let query = normalize_vector(&params.vector)?;
        let limit = params.limit.unwrap_or(20).clamp(1, 200);
        let min_score = params.min_score.unwrap_or(-1.0);
        let source_filter: Option<HashSet<&str>> = params
            .sources
            .as_ref()
            .map(|s| s.iter().map(String::as_str).collect());

        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let total = guard.metas.len();
        if total == 0 {
            return Ok(VectorSearchResult {
                items: Vec::new(),
                total_scanned: 0,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            });
        }
        if query.len() != guard.dim {
            return Err(format!(
                "query vector dimension mismatch: store has {}, got {}",
                guard.dim,
                query.len()
            ));
        }

        let dim = guard.dim;
        let mut heap: BinaryHeap<MinScored> = BinaryHeap::with_capacity(limit + 1);
        let mut scanned = 0usize;

        for (slot, meta) in guard.metas.iter().enumerate() {
            if let Some(sf) = &source_filter
                && !sf.contains(meta.source.as_str())
            {
                continue;
            }
            scanned += 1;
            let start = slot * dim;
            let score = dot_product_simd(&query, &guard.slab[start..start + dim]);
            if score < min_score {
                continue;
            }
            if heap.len() < limit {
                heap.push(MinScored { score, slot });
            } else if let Some(&min_top) = heap.peek()
                && score > min_top.score
            {
                heap.pop();
                heap.push(MinScored { score, slot });
            }
        }

        let mut top: Vec<MinScored> = heap.into_vec();
        top.sort_by(|a, b| b.score.total_cmp(&a.score));

        let items = top
            .into_iter()
            .map(|entry| {
                let meta = &guard.metas[entry.slot];
                VectorSearchMatch {
                    id: meta.id.clone(),
                    source: meta.source.clone(),
                    score: entry.score,
                    metadata: meta.metadata.clone(),
                }
            })
            .collect();

        Ok(VectorSearchResult {
            items,
            total_scanned: scanned,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        })
    }
}

fn vector_key(source: &str, id: &str) -> String {
    format!("{source}\0{id}")
}

fn normalize_vector(vec: &[f32]) -> Result<Vec<f32>, String> {
    if vec.is_empty() {
        return Err("vector cannot be empty".to_string());
    }
    let mut sum_sq = 0.0f64;
    for &v in vec {
        if !v.is_finite() {
            return Err("vector contains non-finite value".to_string());
        }
        sum_sq += f64::from(v) * f64::from(v);
    }
    if sum_sq <= 0.0 || !sum_sq.is_finite() {
        return Err("vector has zero L2 norm".to_string());
    }
    let inv_norm = (1.0 / sum_sq.sqrt()) as f32;
    Ok(vec.iter().map(|&v| v * inv_norm).collect())
}

/// 8-wide unrolled inner product optimized for LLVM NEON/AVX2 auto-vectorization.
#[inline]
pub fn dot_product_simd(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut s4 = 0.0f32;
    let mut s5 = 0.0f32;
    let mut s6 = 0.0f32;
    let mut s7 = 0.0f32;

    let chunks_a = a.chunks_exact(8);
    let chunks_b = b.chunks_exact(8);
    let rem_a = chunks_a.remainder();
    let rem_b = chunks_b.remainder();

    for (ca, cb) in chunks_a.zip(chunks_b) {
        s0 += ca[0] * cb[0];
        s1 += ca[1] * cb[1];
        s2 += ca[2] * cb[2];
        s3 += ca[3] * cb[3];
        s4 += ca[4] * cb[4];
        s5 += ca[5] * cb[5];
        s6 += ca[6] * cb[6];
        s7 += ca[7] * cb[7];
    }

    let mut total = ((s0 + s1) + (s2 + s3)) + ((s4 + s5) + (s6 + s7));
    for (&xa, &xb) in rem_a.iter().zip(rem_b.iter()) {
        total += xa * xb;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vector_store_768d_accuracy_and_speed() {
        let store = VectorStore::new();
        let dim = 768usize;
        let mut items = Vec::with_capacity(2000);
        for i in 0..2000usize {
            let mut v = vec![0.01f32; dim];
            v[i % dim] = 1.0;
            v[(i * 7) % dim] += 0.5;
            items.push(VectorUpsertItem {
                id: format!("doc-{i}"),
                source: "files".into(),
                vector: v,
                metadata: None,
            });
        }
        store.upsert(items).unwrap();

        let mut q = vec![0.01f32; dim];
        q[42] = 1.0;
        q[(42 * 7) % dim] += 0.5;
        let res = store
            .search(&VectorSearchParams {
                vector: q,
                limit: Some(5),
                min_score: Some(0.5),
                sources: None,
            })
            .unwrap();
        assert_eq!(res.items[0].id, "doc-42");
        assert!(res.items[0].score > 0.999);
        assert!(res.duration_ms < 10.0);
    }
}
