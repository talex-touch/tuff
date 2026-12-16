use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use napi::Either;
use napi::bindgen_prelude::{Float32Array, Function, Null};
use napi::threadsafe_function::{ThreadsafeCallContext, ThreadsafeFunctionCallMode};
use napi::{Env, Error, Result, Status, Task};
use napi_derive::napi;

use crate::arena::ArenaState;
use crate::catalog::{
    CatalogItemInput, CatalogSearchHit, CatalogSearchOptions, CatalogSearchOutcome, CatalogStats,
    UnifiedCatalog,
};
use crate::content_index::{
    ContentChunkInput, ContentIndex, ContentIndexStats, ContentSearchHit, ContentSearchOptions,
    ContentSearchOutcome,
};
use crate::darwin_app::NativeFrontmostAppInfo;
use crate::darwin_spotlight::query_spotlight;
use crate::fsevents::{
    FsEventsVolumeCheckpoint, NativeFsEventItem, NativeStreamHandle, get_volume_checkpoint,
    start_stream,
};
use crate::scanner::{RawScannedEntry, ScanFilterConfig, scan_roots_bulk, scan_roots_bulk_grouped};
use crate::scanner_io::scanner_backend_name;
use crate::scorer::{
    NativeSearchMatchItem, SearchArenaOptions, SearchVerifyFilter,
    search_arena_candidates_cancellable, verify_search_outcome_cancellable,
};
use crate::snapshot::{
    CompactSnapshotResult, SnapshotLoadInfo, WalStats, append_delta_wal, append_groups_wal,
    commit_snapshot_bytes, encode_snapshot_bytes, get_wal_stats, load_snapshot_mmap_standalone,
    load_snapshot_standalone, write_atomic_durable,
};
use crate::snapshot_v4::{MmapLoadOptions, encode_snapshot_v4_bytes, snapshot_file_is_v4_mmap};
use crate::unified_search::{
    SharedUnifiedSearchEngine, UnifiedArenaStats, UnifiedItemInput, UnifiedSearchHit,
    UnifiedSearchOptions, UnifiedSearchOutcome,
};
use crate::vector_store::{
    VectorBqSearchOptions, VectorEntryInput, VectorSearchHit, VectorSearchOptions,
    VectorSearchOutcome, VectorStore, VectorStoreStats,
};

pub type SharedArena = Arc<RwLock<Arc<ArenaState>>>;
pub type ActiveSearchMap = Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>;

const FLAG_USER_DROPPED: u32 = 0x0000_0002;

#[derive(Default)]
pub struct FsEventsOverflowCounters {
    pub dropped_events: AtomicU64,
    pub dropped_batches: AtomicU64,
    pub pending_signal: AtomicBool,
}

impl FsEventsOverflowCounters {
    pub fn reset(&self) {
        self.dropped_events.store(0, Ordering::Relaxed);
        self.dropped_batches.store(0, Ordering::Relaxed);
        self.pending_signal.store(false, Ordering::Release);
    }
}

#[napi(object)]
pub struct FileIndexCapabilities {
    pub supported: bool,
    pub platform: String,
    pub has_bulk_scanner: bool,
    pub has_native_fsevents: bool,
    pub has_native_spotlight: bool,
    pub has_native_frontmost_app: bool,
    pub has_delta_wal: bool,
    pub has_unified_catalog: bool,
    pub has_vector_store: bool,
    pub has_vector_index: bool,
    pub has_content_index: bool,
    pub has_mmap_snapshot: bool,
    pub has_unified_search_arena: bool,
    pub scanner_backend: String,
}

#[napi(object)]
pub struct JsFrontmostAppInfo {
    pub display_name: Option<String>,
    pub bundle_id: Option<String>,
    pub process_id: Option<i32>,
    pub executable_path: Option<String>,
    pub window_title: Option<String>,
}

#[napi(object)]
pub struct JsSpotlightHit {
    pub path: String,
    pub name: String,
    pub mtime_ms: f64,
    pub size: f64,
    pub is_dir: bool,
}

#[napi(object)]
pub struct JsScanFilterOptions {
    pub exclude_names: Option<Vec<String>>,
    pub context_dependent_names: Option<Vec<String>>,
    pub project_markers: Option<Vec<String>>,
    pub exclude_dir_suffixes: Option<Vec<String>>,
    pub exclude_hidden: Option<bool>,
    pub exclude_path_prefixes: Option<Vec<String>>,
    pub allow_path_prefixes: Option<Vec<String>>,
    pub max_depth: Option<u32>,
    pub include_dirs: Option<bool>,
    pub skip_linked_worktrees: Option<bool>,
    pub max_workers: Option<u32>,
}

#[napi(object)]
pub struct JsBulkScanEntry {
    pub dir: String,
    pub name: String,
    pub is_dir: bool,
    pub mtime_sec: u32,
    pub size: Option<f64>,
    pub ctime_sec: Option<u32>,
}

#[napi(object)]
pub struct JsBulkScanResult {
    pub entries: Vec<JsBulkScanEntry>,
    pub file_count: u32,
    pub dir_count: u32,
    pub skipped_count: u32,
    pub error_count: u32,
    pub duration_ms: f64,
    pub backend: String,
}

#[napi(object)]
pub struct JsArenaIndexStats {
    pub file_count: u32,
    pub dir_count: u32,
    pub active_count: u32,
    pub tombstone_count: u32,
    pub arena_bytes: u32,
    pub last_scan_ms: f64,
    pub backend: String,
    pub mmap_backed: Option<bool>,
    pub mmap_bytes: Option<f64>,
    pub overlay_count: Option<u32>,
    pub snapshot_format: Option<String>,
}

#[napi(object)]
pub struct JsSnapshotSaveOptions {
    pub format: Option<String>,
}

#[napi(object)]
pub struct JsMmapLoadOptions {
    pub verify_checksum: Option<bool>,
    pub will_need: Option<bool>,
}

#[napi(object)]
pub struct JsSearchOptions {
    pub limit: Option<u32>,
    pub extensions: Option<Vec<String>>,
    pub type_filter: Option<String>,
    pub enable_typo: Option<bool>,
    pub verify_exists: Option<bool>,
    pub watch_roots: Option<Vec<String>>,
    pub verify_filter: Option<JsScanFilterOptions>,
    pub candidate_pool_limit: Option<u32>,
    pub search_id: Option<f64>,
}

#[napi(object)]
pub struct JsSearchMatchItem {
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
    pub verified: Option<bool>,
}

#[napi(object)]
pub struct JsSearchResult {
    pub items: Vec<JsSearchMatchItem>,
    pub total_indexed: u32,
    pub bitmap_rejected: u32,
    pub evaluated_candidates: u32,
    pub duration_ms: f64,
    pub stale_paths: Vec<String>,
    pub cancelled: bool,
}

#[napi(object)]
pub struct JsDeltaEntry {
    pub dir: String,
    pub name: String,
    pub is_dir: bool,
    pub mtime_sec: Option<u32>,
    pub size: Option<f64>,
    pub ctime_sec: Option<u32>,
}

#[napi(object)]
pub struct JsWalStats {
    pub wal_bytes: f64,
    pub frame_count: u32,
    pub total_ops: u32,
    pub snapshot_bytes: f64,
    pub needs_compaction: bool,
}

#[napi(object)]
pub struct JsWalCompactOptions {
    pub max_wal_bytes: Option<f64>,
    pub max_wal_frames: Option<u32>,
    pub force: Option<bool>,
}

#[napi(object)]
pub struct JsCompactSnapshotResult {
    pub compacted: bool,
    pub snapshot_bytes: f64,
    pub previous_wal_bytes: f64,
    pub previous_wal_frames: u32,
}

#[napi(object)]
pub struct JsArenaReconcileOptions {
    pub scan_options: Option<JsScanFilterOptions>,
    pub recent_mtime_cutoff_sec: Option<u32>,
    pub settle_mtime_cutoff_sec: Option<u32>,
    pub recent_file_cap: Option<u32>,
    pub novelty_exclude_extensions: Option<Vec<String>>,
    pub novelty_exclude_basenames: Option<Vec<String>>,
    pub novelty_exclude_segments: Option<Vec<String>>,
    pub novelty_require_extension: Option<bool>,
    pub novelty_exclude_dotfiles: Option<bool>,
    pub wal_snapshot_path: Option<String>,
}

#[napi(object)]
pub struct JsArenaReconcileResult {
    pub stats: JsArenaIndexStats,
    pub scanned_count: u32,
    pub mutated_count: u32,
    pub new_recent_file_paths: Vec<String>,
    pub settle_candidate_paths: Vec<String>,
    pub wal_appended: bool,
    pub persisted: bool,
    pub persist_error: Option<String>,
}

#[napi(object)]
pub struct JsFsEventsCheckpoint {
    pub supported: bool,
    pub volume_uuid: Option<String>,
    pub current_event_id: Option<String>,
}

#[napi(object)]
pub struct JsFsEventItem {
    pub event_id: String,
    pub path: String,
    pub kind: String,
    pub action: String,
    pub flags: u32,
    pub is_history_done: bool,
}

#[napi(object)]
pub struct JsFsEventsStartOptions {
    pub roots: Vec<String>,
    pub since_event_id: Option<String>,
    pub volume_uuid: Option<String>,
    pub latency_ms: Option<f64>,
}

#[napi(object)]
pub struct JsFsEventsStartResult {
    pub replaying_since_when: bool,
    pub checkpoint: JsFsEventsCheckpoint,
}

#[napi(object)]
pub struct JsFsEventsOverflowStats {
    pub dropped_events: f64,
    pub dropped_batches: f64,
}

// --- NativeUnifiedCatalog N-API types ---

#[napi(object)]
pub struct JsCatalogItemInput {
    pub id: String,
    pub source: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub keywords: Option<Vec<String>>,
    pub category: Option<String>,
    pub pinned: Option<bool>,
    pub frecency: Option<f64>,
    pub usage_count: Option<u32>,
    pub last_used_ms: Option<f64>,
    pub priority: Option<f64>,
}

#[napi(object)]
pub struct JsCatalogBoostEntry {
    pub id: String,
    pub boost: f64,
}

#[napi(object)]
pub struct JsCatalogSearchOptions {
    pub limit: Option<u32>,
    pub sources: Option<Vec<String>>,
    pub now_ms: Option<f64>,
    pub enable_typo: Option<bool>,
    pub pin_first: Option<bool>,
    pub completion_boosts: Option<Vec<JsCatalogBoostEntry>>,
}

#[napi(object)]
pub struct JsCatalogSearchHit {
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

#[napi(object)]
pub struct JsCatalogSearchResult {
    pub items: Vec<JsCatalogSearchHit>,
    pub total_items: u32,
    pub evaluated: u32,
    pub duration_ms: f64,
}

#[napi(object)]
pub struct JsCatalogStats {
    pub total_items: u32,
    pub pinned_count: u32,
    pub source_counts: HashMap<String, u32>,
    pub memory_bytes: f64,
}

// --- NativeVectorStore N-API types ---

#[napi(object)]
pub struct JsVectorEntryInput {
    pub id: String,
    pub source_id: String,
    pub source_type: String,
    pub model: String,
    pub content_hash: Option<String>,
    pub vector: Either<Float32Array, Vec<f64>>,
}

#[napi(object)]
pub struct JsVectorSearchOptions {
    pub limit: Option<u32>,
    pub min_score: Option<f64>,
    pub source_type: Option<String>,
    pub model: Option<String>,
    pub dedupe_by_source_id: Option<bool>,
    pub rerank_candidates: Option<u32>,
    pub exact_only: Option<bool>,
}

#[napi(object)]
pub struct JsVectorSearchHit {
    pub id: String,
    pub source_id: String,
    pub source_type: String,
    pub model: String,
    pub content_hash: Option<String>,
    pub score: f64,
}

#[napi(object)]
pub struct JsVectorSearchResult {
    pub items: Vec<JsVectorSearchHit>,
    pub total_vectors: u32,
    pub evaluated: u32,
    pub duration_ms: f64,
    pub cancelled: bool,
}

#[napi(object)]
pub struct JsVectorStats {
    pub total_slots: u32,
    pub active_count: u32,
    pub dims: u32,
    pub slab_bytes: f64,
    pub bq_bytes: f64,
}

// --- NativeContentIndex N-API types ---

#[napi(object)]
pub struct JsContentChunkInput {
    pub doc_id: String,
    pub chunk_index: u32,
    pub source_type: String,
    pub title: String,
    pub text: String,
    pub mtime_sec: Option<u32>,
}

#[napi(object)]
pub struct JsContentSearchOptions {
    pub limit: Option<u32>,
    pub source_type: Option<String>,
    pub dedupe_by_doc_id: Option<bool>,
    pub prefix_match: Option<bool>,
    pub snippet_max_chars: Option<u32>,
}

#[napi(object)]
pub struct JsContentSearchHit {
    pub doc_id: String,
    pub chunk_index: u32,
    pub source_type: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
    pub mtime_sec: u32,
    pub matched_ranges: Vec<Vec<u32>>,
}

#[napi(object)]
pub struct JsContentSearchResult {
    pub items: Vec<JsContentSearchHit>,
    pub total_docs: u32,
    pub total_chunks: u32,
    pub evaluated_chunks: u32,
    pub duration_ms: f64,
}

#[napi(object)]
pub struct JsContentIndexStats {
    pub doc_count: u32,
    pub chunk_count: u32,
    pub term_count: u32,
    pub memory_bytes: f64,
}

// --- UnifiedSearchArena N-API types ---

#[napi(object)]
pub struct JsUnifiedItemInput {
    pub id: String,
    pub provider_bit: Option<f64>,
    pub title: String,
    pub subtitle: Option<Either<String, Null>>,
    pub path: Option<Either<String, Null>>,
    pub aliases: Option<Vec<String>>,
    pub keywords: Option<Vec<String>>,
    pub kind_bias: Option<f64>,
    pub usage_score: Option<f64>,
    pub recency_ms: Option<f64>,
    pub pinned: Option<bool>,
    pub completion_count: Option<u32>,
}

#[napi(object)]
pub struct JsUnifiedSearchOptions {
    pub provider_mask: Option<f64>,
    pub limit: Option<u32>,
    pub min_score: Option<f64>,
    pub now_ms: Option<f64>,
    pub enable_typo: Option<bool>,
    pub pin_first: Option<bool>,
    pub search_id: Option<f64>,
}

#[napi(object)]
pub struct JsUnifiedSearchHit {
    pub id: String,
    pub provider_bit: f64,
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

#[napi(object)]
pub struct JsUnifiedSearchResult {
    pub items: Vec<JsUnifiedSearchHit>,
    pub total_indexed: u32,
    pub evaluated_candidates: u32,
    pub bitmap_rejected: u32,
    pub duration_ms: f64,
    pub cancelled: bool,
}

#[napi(object)]
pub struct JsUnifiedArenaStats {
    pub total_items: u32,
    pub pinned_count: u32,
    pub provider_counts: HashMap<String, u32>,
    pub active_provider_mask: f64,
    pub memory_bytes: f64,
}

// --- Conversion helpers ---

pub fn to_scan_config(options: Option<JsScanFilterOptions>) -> ScanFilterConfig {
    let Some(opt) = options else {
        return ScanFilterConfig::default();
    };
    let to_lower_set = |items: Option<Vec<String>>| -> HashSet<String> {
        items
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.to_lowercase())
            .collect()
    };
    let to_lower_vec = |items: Option<Vec<String>>| -> Vec<String> {
        items
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.to_lowercase())
            .collect()
    };
    ScanFilterConfig {
        exclude_names: to_lower_set(opt.exclude_names),
        context_dependent_names: to_lower_set(opt.context_dependent_names),
        project_markers: to_lower_set(opt.project_markers),
        exclude_dir_suffixes: to_lower_vec(opt.exclude_dir_suffixes),
        exclude_hidden: opt.exclude_hidden.unwrap_or(false),
        exclude_path_prefixes: opt.exclude_path_prefixes.unwrap_or_default(),
        allow_path_prefixes: opt.allow_path_prefixes.unwrap_or_default(),
        max_depth: opt.max_depth.unwrap_or(24) as usize,
        include_dirs: opt.include_dirs.unwrap_or(true),
        skip_linked_worktrees: opt.skip_linked_worktrees.unwrap_or(true),
        max_workers: opt.max_workers.map(|w| w as usize),
    }
}

pub fn to_search_options(options: Option<JsSearchOptions>) -> SearchArenaOptions {
    let Some(opt) = options else {
        return SearchArenaOptions::default();
    };
    let verify_exists = opt.verify_exists.unwrap_or(false);
    let verify_filter = if verify_exists {
        let cfg = to_scan_config(opt.verify_filter);
        Some(SearchVerifyFilter {
            watch_roots: opt.watch_roots.unwrap_or_default(),
            exclude_names: cfg.exclude_names,
            context_dependent_names: cfg.context_dependent_names,
            project_markers: cfg.project_markers,
            exclude_dir_suffixes: cfg.exclude_dir_suffixes,
            exclude_hidden: cfg.exclude_hidden,
            exclude_path_prefixes: cfg.exclude_path_prefixes,
            allow_path_prefixes: cfg.allow_path_prefixes,
            skip_linked_worktrees: cfg.skip_linked_worktrees,
            candidate_pool_limit: opt.candidate_pool_limit.map(|v| v as usize),
        })
    } else {
        None
    };
    SearchArenaOptions {
        limit: (opt.limit.unwrap_or(50) as usize).min(crate::scorer::MAX_SEARCH_LIMIT),
        extensions: opt.extensions,
        type_filter: opt.type_filter,
        enable_typo: opt.enable_typo.unwrap_or(true),
        verify_exists,
        verify_filter,
    }
}

#[inline]
pub fn to_js_wal_stats(s: WalStats) -> JsWalStats {
    JsWalStats {
        wal_bytes: s.wal_bytes as f64,
        frame_count: s.frame_count,
        total_ops: s.total_ops,
        snapshot_bytes: s.snapshot_bytes as f64,
        needs_compaction: s.needs_compaction,
    }
}

#[inline]
pub fn to_js_compact_result(r: CompactSnapshotResult) -> JsCompactSnapshotResult {
    JsCompactSnapshotResult {
        compacted: r.compacted,
        snapshot_bytes: r.snapshot_bytes as f64,
        previous_wal_bytes: r.previous_wal_bytes as f64,
        previous_wal_frames: r.previous_wal_frames,
    }
}

pub fn to_catalog_input(item: JsCatalogItemInput) -> CatalogItemInput {
    CatalogItemInput {
        id: item.id,
        source: item.source,
        title: item.title,
        subtitle: item.subtitle,
        keywords: item.keywords.unwrap_or_default(),
        category: item.category,
        pinned: item.pinned.unwrap_or(false),
        frecency: item.frecency.unwrap_or(0.0),
        usage_count: item.usage_count.unwrap_or(0),
        last_used_ms: item.last_used_ms.unwrap_or(0.0),
        priority: item.priority.unwrap_or(0.0),
    }
}

pub fn to_catalog_search_options(options: Option<JsCatalogSearchOptions>) -> CatalogSearchOptions {
    let Some(opt) = options else {
        return CatalogSearchOptions::default();
    };
    CatalogSearchOptions {
        limit: opt.limit.unwrap_or(50) as usize,
        sources: opt.sources,
        now_ms: opt.now_ms,
        enable_typo: opt.enable_typo.unwrap_or(true),
        pin_first: opt.pin_first.unwrap_or(true),
        completion_boosts: opt
            .completion_boosts
            .unwrap_or_default()
            .into_iter()
            .map(|b| (b.id, b.boost))
            .collect(),
    }
}

pub fn to_js_catalog_result(out: CatalogSearchOutcome) -> JsCatalogSearchResult {
    JsCatalogSearchResult {
        items: out
            .items
            .into_iter()
            .map(|h: CatalogSearchHit| JsCatalogSearchHit {
                id: h.id,
                source: h.source,
                title: h.title,
                score: h.score,
                match_score: h.match_score,
                frecency_score: h.frecency_score,
                completion_boost: h.completion_boost,
                pinned: h.pinned,
                match_kind: h.match_kind,
                matched_ranges: h.matched_ranges,
            })
            .collect(),
        total_items: out.total_items as u32,
        evaluated: out.evaluated as u32,
        duration_ms: out.duration_ms,
    }
}

pub fn to_js_catalog_stats(s: CatalogStats) -> JsCatalogStats {
    JsCatalogStats {
        total_items: s.total_items as u32,
        pinned_count: s.pinned_count as u32,
        source_counts: s
            .source_counts
            .into_iter()
            .map(|(k, v)| (k, v as u32))
            .collect(),
        memory_bytes: s.memory_bytes as f64,
    }
}

pub fn either_vec_to_f32(v: Either<Float32Array, Vec<f64>>) -> Vec<f32> {
    match v {
        Either::A(arr) => arr.as_ref().to_vec(),
        Either::B(nums) => nums.into_iter().map(|x| x as f32).collect(),
    }
}

pub fn to_vector_input(item: JsVectorEntryInput) -> VectorEntryInput {
    VectorEntryInput {
        id: item.id,
        source_id: item.source_id,
        source_type: item.source_type,
        model: item.model,
        content_hash: item.content_hash,
        vector: either_vec_to_f32(item.vector),
    }
}

pub fn to_vector_search_options(
    options: Option<JsVectorSearchOptions>,
) -> (VectorSearchOptions, VectorBqSearchOptions) {
    let Some(opt) = options else {
        return (
            VectorSearchOptions::default(),
            VectorBqSearchOptions::default(),
        );
    };
    (
        VectorSearchOptions {
            limit: opt.limit.unwrap_or(20) as usize,
            min_score: opt.min_score.unwrap_or(0.3) as f32,
            source_type: opt.source_type,
            model: opt.model,
            dedupe_by_source_id: opt.dedupe_by_source_id.unwrap_or(true),
        },
        VectorBqSearchOptions {
            rerank_candidates: opt.rerank_candidates.map(|v| v as usize),
            exact_only: opt.exact_only.unwrap_or(false),
        },
    )
}

pub fn to_js_vector_result(out: VectorSearchOutcome) -> JsVectorSearchResult {
    JsVectorSearchResult {
        items: out
            .items
            .into_iter()
            .map(|h: VectorSearchHit| JsVectorSearchHit {
                id: h.id,
                source_id: h.source_id,
                source_type: h.source_type,
                model: h.model,
                content_hash: h.content_hash,
                score: h.score as f64,
            })
            .collect(),
        total_vectors: out.total_vectors as u32,
        evaluated: out.evaluated as u32,
        duration_ms: out.duration_ms,
        cancelled: out.cancelled,
    }
}

pub fn to_js_vector_stats(s: VectorStoreStats) -> JsVectorStats {
    JsVectorStats {
        total_slots: s.total_slots as u32,
        active_count: s.active_count as u32,
        dims: s.dims as u32,
        slab_bytes: s.slab_bytes as f64,
        bq_bytes: s.bq_bytes as f64,
    }
}

pub fn to_content_chunk_input(item: JsContentChunkInput) -> ContentChunkInput {
    ContentChunkInput {
        doc_id: item.doc_id,
        chunk_index: item.chunk_index,
        source_type: item.source_type,
        title: item.title,
        text: item.text,
        mtime_sec: item.mtime_sec.unwrap_or(0),
    }
}

pub fn to_content_search_options(options: Option<JsContentSearchOptions>) -> ContentSearchOptions {
    let Some(opt) = options else {
        return ContentSearchOptions::default();
    };
    ContentSearchOptions {
        limit: opt.limit.unwrap_or(20) as usize,
        source_type: opt.source_type,
        dedupe_by_doc_id: opt.dedupe_by_doc_id.unwrap_or(true),
        prefix_match: opt.prefix_match.unwrap_or(true),
        snippet_max_chars: opt.snippet_max_chars.unwrap_or(160) as usize,
    }
}

pub fn to_js_content_result(out: ContentSearchOutcome) -> JsContentSearchResult {
    JsContentSearchResult {
        items: out
            .items
            .into_iter()
            .map(|h: ContentSearchHit| JsContentSearchHit {
                doc_id: h.doc_id,
                chunk_index: h.chunk_index,
                source_type: h.source_type,
                title: h.title,
                snippet: h.snippet,
                score: h.score,
                mtime_sec: h.mtime_sec,
                matched_ranges: h.matched_ranges,
            })
            .collect(),
        total_docs: out.total_docs as u32,
        total_chunks: out.total_chunks as u32,
        evaluated_chunks: out.evaluated_chunks as u32,
        duration_ms: out.duration_ms,
    }
}

pub fn to_js_content_stats(s: ContentIndexStats) -> JsContentIndexStats {
    JsContentIndexStats {
        doc_count: s.doc_count as u32,
        chunk_count: s.chunk_count as u32,
        term_count: s.term_count as u32,
        memory_bytes: s.memory_bytes as f64,
    }
}

#[inline]
pub fn stats_from_arena(guard: &ArenaState, backend: &str) -> JsArenaIndexStats {
    stats_from_arena_with_load_info(guard, backend, None)
}

#[inline]
pub fn stats_from_arena_with_load_info(
    guard: &ArenaState,
    backend: &str,
    load_info: Option<&SnapshotLoadInfo>,
) -> JsArenaIndexStats {
    let mmap_backed = guard.is_mmap_backed();
    JsArenaIndexStats {
        file_count: guard.active_files as u32,
        dir_count: guard.active_dirs as u32,
        active_count: (guard.active_files + guard.active_dirs) as u32,
        tombstone_count: guard.tombstones as u32,
        arena_bytes: guard.memory_bytes().min(u32::MAX as usize) as u32,
        last_scan_ms: guard.last_scan_ms,
        backend: backend.to_string(),
        mmap_backed: Some(mmap_backed),
        mmap_bytes: Some(guard.mmap_bytes() as f64),
        overlay_count: Some(guard.overlay_active_count() as u32),
        snapshot_format: load_info.map(|info| info.format_name.clone()),
    }
}

#[inline]
pub fn snapshot_save_uses_v4_mmap(options: &Option<JsSnapshotSaveOptions>) -> bool {
    options
        .as_ref()
        .and_then(|o| o.format.as_deref())
        .is_some_and(|fmt| fmt.eq_ignore_ascii_case("v4") || fmt.eq_ignore_ascii_case("mmap"))
}

#[inline]
pub fn to_mmap_load_options(options: Option<JsMmapLoadOptions>) -> MmapLoadOptions {
    let Some(opt) = options else {
        return MmapLoadOptions::default();
    };
    MmapLoadOptions {
        verify_checksum: opt.verify_checksum.unwrap_or(true),
        will_need: opt.will_need.unwrap_or(false),
    }
}

#[inline]
pub fn js_f64_to_u64_bits(val: f64) -> u64 {
    if !val.is_finite() || val <= 0.0 {
        return 0;
    }
    const MAX_JS_SAFE_INT: f64 = 9_007_199_254_740_991.0;
    val.min(MAX_JS_SAFE_INT).floor() as u64
}

#[inline]
fn nullable_string(value: Option<Either<String, Null>>) -> Option<String> {
    match value {
        Some(Either::A(s)) => Some(s),
        _ => None,
    }
}

pub fn to_unified_item_input(
    item: JsUnifiedItemInput,
    override_provider_bit: Option<u64>,
) -> UnifiedItemInput {
    let provider_bit = override_provider_bit
        .unwrap_or_else(|| item.provider_bit.map(js_f64_to_u64_bits).unwrap_or(0));
    let subtitle = nullable_string(item.subtitle).or_else(|| nullable_string(item.path));
    let mut aliases = item.aliases.unwrap_or_default();
    if let Some(keywords) = item.keywords {
        aliases.extend(keywords);
    }
    UnifiedItemInput {
        id: item.id,
        provider_bit,
        title: item.title,
        subtitle,
        aliases,
        kind_bias: item.kind_bias,
        usage_score: item.usage_score.unwrap_or(0.0),
        recency_ms: item.recency_ms.unwrap_or(0.0),
        pinned: item.pinned.unwrap_or(false),
        completion_count: item.completion_count.unwrap_or(0).min(u16::MAX as u32) as u16,
    }
}

pub fn to_unified_search_options(options: Option<JsUnifiedSearchOptions>) -> UnifiedSearchOptions {
    let Some(opt) = options else {
        return UnifiedSearchOptions::default();
    };
    UnifiedSearchOptions {
        provider_mask: opt
            .provider_mask
            .map(js_f64_to_u64_bits)
            .unwrap_or(u64::MAX),
        limit: (opt.limit.unwrap_or(50) as usize)
            .min(crate::unified_search::MAX_UNIFIED_SEARCH_LIMIT),
        min_score: opt.min_score.unwrap_or(0.0),
        now_ms: opt.now_ms,
        enable_typo: opt.enable_typo.unwrap_or(true),
        pin_first: opt.pin_first.unwrap_or(true),
    }
}

pub fn to_js_unified_result(out: UnifiedSearchOutcome) -> JsUnifiedSearchResult {
    JsUnifiedSearchResult {
        items: out
            .items
            .into_iter()
            .map(|h: UnifiedSearchHit| JsUnifiedSearchHit {
                id: h.id,
                provider_bit: h.provider_bit as f64,
                title: h.title,
                subtitle: h.subtitle,
                score: h.score,
                match_score: h.match_score,
                match_kind: h.match_kind,
                matched_ranges: h.matched_ranges,
                pinned: h.pinned,
                kind_bias: h.kind_bias,
                usage_score: h.usage_score,
                recency_ms: h.recency_ms,
            })
            .collect(),
        total_indexed: out.total_indexed as u32,
        evaluated_candidates: out.evaluated_candidates as u32,
        bitmap_rejected: out.bitmap_rejected as u32,
        duration_ms: out.duration_ms,
        cancelled: out.cancelled,
    }
}

pub fn to_js_unified_stats(s: UnifiedArenaStats) -> JsUnifiedArenaStats {
    JsUnifiedArenaStats {
        total_items: s.total_items as u32,
        pinned_count: s.pinned_count as u32,
        provider_counts: s
            .provider_counts
            .into_iter()
            .map(|(bit, cnt)| (bit.to_string(), cnt as u32))
            .collect(),
        active_provider_mask: s.active_provider_mask as f64,
        memory_bytes: s.memory_bytes as f64,
    }
}

pub fn delta_to_raw(entries: Vec<JsDeltaEntry>) -> Vec<RawScannedEntry> {
    entries
        .into_iter()
        .map(|e| RawScannedEntry {
            dir: e.dir,
            name: e.name,
            is_dir: e.is_dir,
            mtime_sec: e.mtime_sec.unwrap_or(0),
        })
        .collect()
}

/// Acquires a lock-free `Arc<ArenaState>` snapshot in ~20ns, immediately dropping the RwLock guard.
pub fn arena_snapshot(state: &RwLock<Arc<ArenaState>>) -> Result<Arc<ArenaState>> {
    let guard = state
        .read()
        .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))?;
    Ok(Arc::clone(&*guard))
}

/// Atomically installs a pre-built `ArenaState` under the write lock in ~20ns.
pub fn arena_swap(state: &RwLock<Arc<ArenaState>>, next: ArenaState) -> Result<Arc<ArenaState>> {
    let next_arc = Arc::new(next);
    let mut guard = state
        .write()
        .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))?;
    *guard = Arc::clone(&next_arc);
    Ok(next_arc)
}

/// Applies a mutation with CoW semantics: mutates in-place only when no concurrent reader holds
/// an `Arc<ArenaState>` snapshot (`strong_count == 1`), otherwise clones and mutates completely
/// off-lock and atomically swaps the `Arc` pointer. Callers MUST hold `write_lock`.
pub fn arena_mutate_cow_locked<F, R>(
    state: &RwLock<Arc<ArenaState>>,
    mutate: F,
) -> Result<(R, bool)>
where
    F: FnOnce(&mut ArenaState) -> R,
{
    let mut guard = state
        .write()
        .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))?;
    if let Some(arena_mut) = Arc::get_mut(&mut *guard) {
        let res = mutate(arena_mut);
        let needs_compact = arena_mut.needs_compaction();
        return Ok((res, needs_compact));
    }
    let snap = Arc::clone(&*guard);
    drop(guard);
    let mut cloned = (*snap).clone();
    let res = mutate(&mut cloned);
    let needs_compact = cloned.needs_compaction();
    arena_swap(state, cloned)?;
    Ok((res, needs_compact))
}

/// Runs tombstone compaction off-lock (building a compacted clone and atomically swapping the
/// `Arc<ArenaState>`) so concurrent `search()` readers are never blocked. Callers MUST hold `write_lock`.
pub fn arena_compact_if_needed_locked(state: &RwLock<Arc<ArenaState>>) -> Result<Arc<ArenaState>> {
    let current = arena_snapshot(state)?;
    let Some(compacted) = current.build_compacted_clone() else {
        return Ok(current);
    };
    arena_swap(state, compacted)
}

pub fn apply_arena_delta_without_compaction(
    guard: &mut ArenaState,
    upserts: Vec<JsDeltaEntry>,
    removed_paths: Vec<String>,
    removed_prefixes: Vec<String>,
) {
    guard.remove_prefixes(&removed_prefixes);
    drop(removed_prefixes);
    for p in removed_paths {
        guard.remove_full_path(&p);
    }
    for e in upserts {
        if e.size.is_some() || e.ctime_sec.is_some() {
            guard.upsert_with_meta(
                &e.dir,
                &e.name,
                e.is_dir,
                e.mtime_sec.unwrap_or(0),
                e.size.unwrap_or(0.0).max(0.0) as u64,
                e.ctime_sec.unwrap_or(0),
                true,
            );
        } else {
            guard.upsert(&e.dir, &e.name, e.is_dir, e.mtime_sec.unwrap_or(0));
        }
    }
}

pub fn apply_arena_delta_cow(
    state: &RwLock<Arc<ArenaState>>,
    write_lock: &Mutex<()>,
    upserts: Vec<JsDeltaEntry>,
    removed_paths: Vec<String>,
    removed_prefixes: Vec<String>,
) -> Result<JsArenaIndexStats> {
    let _write_guard = write_lock.lock().unwrap_or_else(|e| e.into_inner());
    let (_, needs_compact) = arena_mutate_cow_locked(state, |arena| {
        apply_arena_delta_without_compaction(arena, upserts, removed_paths, removed_prefixes);
    })?;
    let final_snap = if needs_compact {
        arena_compact_if_needed_locked(state)?
    } else {
        arena_snapshot(state)?
    };
    Ok(stats_from_arena(&final_snap, "delta"))
}

pub fn to_js_frontmost_app(app: NativeFrontmostAppInfo) -> JsFrontmostAppInfo {
    JsFrontmostAppInfo {
        display_name: app.display_name,
        bundle_id: app.bundle_id,
        process_id: app.process_id,
        executable_path: app.executable_path,
        window_title: app.window_title,
    }
}

pub fn to_js_checkpoint(ck: FsEventsVolumeCheckpoint) -> JsFsEventsCheckpoint {
    JsFsEventsCheckpoint {
        supported: ck.supported,
        volume_uuid: ck.volume_uuid,
        current_event_id: ck.current_event_id,
    }
}

pub fn start_fsevents_watcher(
    env: Env,
    handle: &Arc<Mutex<Option<NativeStreamHandle>>>,
    overflow: &Arc<FsEventsOverflowCounters>,
    cleanup_registered: &AtomicBool,
    options: JsFsEventsStartOptions,
    on_events: Function<'_, Vec<JsFsEventItem>, ()>,
) -> Result<JsFsEventsStartResult> {
    if cleanup_registered
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        let weak_handle = Arc::downgrade(handle);
        if let Err(err) = env.add_env_cleanup_hook(weak_handle, |weak| {
            if let Some(strong) = weak.upgrade() {
                let _ = stop_fsevents_watcher(&strong);
            }
        }) {
            cleanup_registered.store(false, Ordering::Release);
            return Err(err);
        }
    }

    let mut guard = handle
        .lock()
        .map_err(|_| Error::new(Status::GenericFailure, "Watcher lock poisoned"))?;
    if let Some(prev) = guard.take() {
        prev.stop();
    }
    overflow.reset();

    let tsfn = on_events
        .build_threadsafe_function::<Vec<JsFsEventItem>>()
        .weak::<true>()
        .max_queue_size::<512>()
        .build_callback(|ctx: ThreadsafeCallContext<Vec<JsFsEventItem>>| Ok(ctx.value))?;

    let primary_root = options.roots.first().cloned().unwrap_or_default();
    let roots_for_overflow = options.roots.clone();
    let overflow_cb = Arc::clone(overflow);

    let stream_handle = start_stream(
        &options.roots,
        options.since_event_id.as_deref(),
        options.volume_uuid.as_deref(),
        options.latency_ms.unwrap_or(80.0),
        Box::new(move |events: Vec<NativeFsEventItem>| {
            let orig_len = events.len();
            let had_overflow = overflow_cb.pending_signal.swap(false, Ordering::AcqRel);
            let mut js_events: Vec<JsFsEventItem> = Vec::with_capacity(
                orig_len
                    + if had_overflow {
                        roots_for_overflow.len()
                    } else {
                        0
                    },
            );
            if had_overflow {
                for root in &roots_for_overflow {
                    js_events.push(JsFsEventItem {
                        event_id: "0".to_string(),
                        path: root.clone(),
                        kind: "dir".to_string(),
                        action: "must-scan".to_string(),
                        flags: FLAG_USER_DROPPED,
                        is_history_done: false,
                    });
                }
            }
            for e in events {
                js_events.push(JsFsEventItem {
                    event_id: e.event_id,
                    path: e.path,
                    kind: e.kind,
                    action: e.action,
                    flags: e.flags,
                    is_history_done: e.is_history_done,
                });
            }
            let status = tsfn.call(js_events, ThreadsafeFunctionCallMode::NonBlocking);
            if status != Status::Ok {
                overflow_cb
                    .dropped_events
                    .fetch_add(orig_len as u64, Ordering::Relaxed);
                overflow_cb.dropped_batches.fetch_add(1, Ordering::Relaxed);
                overflow_cb.pending_signal.store(true, Ordering::Release);
            }
        }),
    )
    .map_err(|e| Error::new(Status::GenericFailure, e))?;

    let replaying = stream_handle.replaying_since_when;
    *guard = Some(stream_handle);
    Ok(JsFsEventsStartResult {
        replaying_since_when: replaying,
        checkpoint: to_js_checkpoint(get_volume_checkpoint(&primary_root)),
    })
}

pub fn stop_fsevents_watcher(handle: &Mutex<Option<NativeStreamHandle>>) -> Result<()> {
    let mut guard = handle.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = guard.take() {
        prev.stop();
    }
    Ok(())
}

// --- Async Tasks ---

pub struct SpotlightQueryTask {
    pub query: String,
    pub roots: Vec<String>,
    pub limit: usize,
    pub timeout_ms: u64,
}

impl Task for SpotlightQueryTask {
    type Output = Vec<JsSpotlightHit>;
    type JsValue = Vec<JsSpotlightHit>;

    fn compute(&mut self) -> Result<Self::Output> {
        let hits = query_spotlight(&self.query, &self.roots, self.limit, self.timeout_ms)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(hits
            .into_iter()
            .map(|h| JsSpotlightHit {
                path: h.path,
                name: h.name,
                mtime_ms: h.mtime_ms,
                size: h.size,
                is_dir: h.is_dir,
            })
            .collect())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct BulkScanTask {
    pub roots: Vec<String>,
    pub config: ScanFilterConfig,
}

impl Task for BulkScanTask {
    type Output = JsBulkScanResult;
    type JsValue = JsBulkScanResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let outcome = scan_roots_bulk(&self.roots, &self.config, None);
        let metas = outcome.entry_metas;
        Ok(JsBulkScanResult {
            entries: outcome
                .entries
                .into_iter()
                .enumerate()
                .map(|(idx, e)| {
                    let meta = metas.get(idx).copied().filter(|m| m.has_meta);
                    JsBulkScanEntry {
                        dir: e.dir,
                        name: e.name,
                        is_dir: e.is_dir,
                        mtime_sec: e.mtime_sec,
                        size: meta.map(|m| m.size as f64),
                        ctime_sec: meta.map(|m| m.ctime_sec),
                    }
                })
                .collect(),
            file_count: outcome.file_count as u32,
            dir_count: outcome.dir_count as u32,
            skipped_count: outcome.skipped_count as u32,
            error_count: outcome.error_count as u32,
            duration_ms: outcome.duration_ms,
            backend: outcome.backend.to_string(),
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaIndexTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub roots: Vec<String>,
    pub config: ScanFilterConfig,
}

impl Task for ArenaIndexTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let outcome = scan_roots_bulk_grouped(&self.roots, &self.config, None);
        let mut built = ArenaState::empty();
        built.replace_from_groups(outcome.groups, outcome.duration_ms);
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let installed = arena_swap(&self.state, built)?;
        Ok(stats_from_arena(&installed, outcome.backend))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaSearchTask {
    pub state: SharedArena,
    pub query: String,
    pub options: SearchArenaOptions,
    pub cancel: Option<Arc<AtomicBool>>,
    pub search_id: Option<u64>,
    pub active_searches: Option<ActiveSearchMap>,
}

impl Drop for ArenaSearchTask {
    fn drop(&mut self) {
        if let (Some(id), Some(map), Some(flag)) = (
            self.search_id,
            self.active_searches.as_ref(),
            self.cancel.as_ref(),
        ) && let Ok(mut guard) = map.lock()
            && guard.get(&id).is_some_and(|cur| Arc::ptr_eq(cur, flag))
        {
            guard.remove(&id);
        }
    }
}

impl Task for ArenaSearchTask {
    type Output = JsSearchResult;
    type JsValue = JsSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        // Clone `Arc<ArenaState>` under a ~20ns read lock and drop the lock IMMEDIATELY so
        // searches run 100% lock-free and never contend with compaction, deltas, or snapshot I/O.
        let snapshot = arena_snapshot(&self.state)?;
        let raw = search_arena_candidates_cancellable(
            &snapshot,
            &self.query,
            &self.options,
            self.cancel.as_deref(),
        );
        // Drop the `Arc<ArenaState>` snapshot before running any filesystem `lstat` verification.
        drop(snapshot);

        let outcome = if self.options.verify_exists && !raw.cancelled {
            verify_search_outcome_cancellable(raw, &self.options, self.cancel.as_deref())
        } else {
            raw
        };
        Ok(JsSearchResult {
            items: outcome
                .items
                .into_iter()
                .map(|item: NativeSearchMatchItem| JsSearchMatchItem {
                    path: item.path,
                    name: item.name,
                    extension: item.extension,
                    is_dir: item.is_dir,
                    mtime_sec: item.mtime_sec,
                    mtime_ms: item.mtime_ms,
                    score: item.score,
                    match_kind: item.match_kind,
                    matched_ranges: item.matched_ranges,
                    size: item.size,
                    ctime_ms: item.ctime_ms,
                    verified: if item.verified { Some(true) } else { None },
                })
                .collect(),
            total_indexed: outcome.total_indexed as u32,
            bitmap_rejected: outcome.bitmap_rejected as u32,
            evaluated_candidates: outcome.evaluated_candidates as u32,
            duration_ms: outcome.duration_ms,
            stale_paths: outcome.stale_paths,
            cancelled: outcome.cancelled,
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaApplyDeltaTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub upserts: Vec<JsDeltaEntry>,
    pub removed_paths: Vec<String>,
    pub removed_prefixes: Vec<String>,
}

impl Task for ArenaApplyDeltaTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        apply_arena_delta_cow(
            &self.state,
            &self.write_lock,
            std::mem::take(&mut self.upserts),
            std::mem::take(&mut self.removed_paths),
            std::mem::take(&mut self.removed_prefixes),
        )
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaCompactTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
}

impl Task for ArenaCompactTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let snap = arena_compact_if_needed_locked(&self.state)?;
        Ok(stats_from_arena(&snap, "compact"))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaAppendWalTask {
    pub wal_io_lock: Arc<Mutex<()>>,
    pub snapshot_path: PathBuf,
    pub upserts: Vec<JsDeltaEntry>,
    pub removed_paths: Vec<String>,
    pub removed_prefixes: Vec<String>,
}

impl Task for ArenaAppendWalTask {
    type Output = JsWalStats;
    type JsValue = JsWalStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let raw = delta_to_raw(std::mem::take(&mut self.upserts));
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let stats = append_delta_wal(
            &self.snapshot_path,
            &raw,
            &self.removed_paths,
            &self.removed_prefixes,
        )
        .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_wal_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaCompactSnapshotTask {
    pub state: SharedArena,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub snapshot_path: PathBuf,
    pub max_wal_bytes: Option<u64>,
    pub max_wal_frames: Option<u32>,
    pub force: bool,
}

impl Task for ArenaCompactSnapshotTask {
    type Output = JsCompactSnapshotResult;
    type JsValue = JsCompactSnapshotResult;

    fn compute(&mut self) -> Result<Self::Output> {
        // Strict lock hierarchy: acquire `wal_io_lock` BEFORE snapshotting the `Arc<ArenaState>`
        // (~20ns), then encode + fsync completely off-lock so readers & writers never block.
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let stats = get_wal_stats(&self.snapshot_path, self.max_wal_bytes, self.max_wal_frames)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        let snapshot_missing = stats.snapshot_bytes == 0;
        if !self.force && !snapshot_missing && !stats.needs_compaction {
            return Ok(to_js_compact_result(CompactSnapshotResult {
                compacted: false,
                snapshot_bytes: stats.snapshot_bytes,
                previous_wal_bytes: stats.wal_bytes,
                previous_wal_frames: stats.frame_count,
            }));
        }
        let snap = arena_snapshot(&self.state)?;
        let use_v4_mmap = snapshot_file_is_v4_mmap(&self.snapshot_path) || snap.is_mmap_backed();
        let encoded = if use_v4_mmap {
            encode_snapshot_v4_bytes(&snap).map_err(|e| Error::new(Status::GenericFailure, e))?
        } else {
            encode_snapshot_bytes(&snap)
        };
        drop(snap);
        let written = commit_snapshot_bytes(&encoded, &self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_compact_result(CompactSnapshotResult {
            compacted: true,
            snapshot_bytes: written as u64,
            previous_wal_bytes: stats.wal_bytes,
            previous_wal_frames: stats.frame_count,
        }))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[derive(Default)]
pub struct NoveltyEligibilityFilter {
    pub exclude_extensions: HashSet<String>,
    pub exclude_basenames: HashSet<String>,
    pub exclude_segments: HashSet<String>,
    pub require_extension: bool,
    pub exclude_dotfiles: bool,
}

impl NoveltyEligibilityFilter {
    pub fn from_options(
        exclude_extensions: Option<Vec<String>>,
        exclude_basenames: Option<Vec<String>>,
        exclude_segments: Option<Vec<String>>,
        require_extension: Option<bool>,
        exclude_dotfiles: Option<bool>,
    ) -> Self {
        Self {
            exclude_extensions: exclude_extensions
                .unwrap_or_default()
                .into_iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            exclude_basenames: exclude_basenames
                .unwrap_or_default()
                .into_iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            exclude_segments: exclude_segments
                .unwrap_or_default()
                .into_iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            require_extension: require_extension.unwrap_or(false),
            exclude_dotfiles: exclude_dotfiles.unwrap_or(false),
        }
    }

    pub fn is_eligible(&self, dir: &str, name: &str) -> bool {
        if self.exclude_extensions.is_empty()
            && self.exclude_basenames.is_empty()
            && self.exclude_segments.is_empty()
            && !self.require_extension
            && !self.exclude_dotfiles
        {
            return true;
        }
        let lower_name = name.to_ascii_lowercase();
        if lower_name.is_empty() || self.exclude_basenames.contains(&lower_name) {
            return false;
        }
        if self.exclude_dotfiles && lower_name.starts_with('.') {
            return false;
        }
        let ext = match lower_name.rfind('.') {
            Some(pos) if pos > 0 && pos + 1 < lower_name.len() => Some(&lower_name[pos..]),
            _ => None,
        };
        if self.require_extension && ext.is_none() {
            return false;
        }
        if let Some(ext_str) = ext
            && self.exclude_extensions.contains(ext_str)
        {
            return false;
        }
        if self.exclude_dotfiles || !self.exclude_segments.is_empty() {
            for seg in dir.split(['/', '\\']) {
                if seg.is_empty() {
                    continue;
                }
                let lower_seg = seg.to_ascii_lowercase();
                if self.exclude_dotfiles && lower_seg.starts_with('.') {
                    return false;
                }
                if self.exclude_segments.contains(&lower_seg) {
                    return false;
                }
            }
        }
        true
    }
}

fn path_matches_or_under(full_path: &str, prefix: &str) -> bool {
    let clean_path = full_path.trim_end_matches(['/', '\\']);
    let clean_prefix = prefix.trim_end_matches(['/', '\\']);
    if clean_prefix.is_empty() {
        return false;
    }
    if clean_path == clean_prefix {
        return true;
    }
    clean_path
        .strip_prefix(clean_prefix)
        .is_some_and(|rest| rest.starts_with('/') || rest.starts_with('\\'))
}

pub struct ArenaReconcileSubtreesTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub dirs: Vec<String>,
    pub extra_upserts: Vec<JsDeltaEntry>,
    pub removed_paths: Vec<String>,
    pub removed_prefixes: Vec<String>,
    pub config: ScanFilterConfig,
    pub recent_mtime_cutoff_sec: Option<u32>,
    pub settle_mtime_cutoff_sec: Option<u32>,
    pub recent_file_cap: usize,
    pub novelty_filter: NoveltyEligibilityFilter,
    pub wal_snapshot_path: Option<PathBuf>,
}

impl Task for ArenaReconcileSubtreesTask {
    type Output = JsArenaReconcileResult;
    type JsValue = JsArenaReconcileResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut scannable_dirs: Vec<String> = Vec::with_capacity(self.dirs.len());
        let mut absent_dirs: Vec<String> = Vec::new();
        let mut unreadable_dirs: Vec<String> = Vec::new();
        for dir in &self.dirs {
            match fs::symlink_metadata(dir) {
                Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                    scannable_dirs.push(dir.clone());
                }
                Ok(_) => {
                    absent_dirs.push(dir.clone());
                }
                Err(err)
                    if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    absent_dirs.push(dir.clone());
                }
                Err(_) => {
                    unreadable_dirs.push(dir.clone());
                }
            }
        }

        let outcome = if scannable_dirs.is_empty() {
            crate::scanner::ScanGroupedOutcome {
                groups: Vec::new(),
                file_count: 0,
                dir_count: 0,
                skipped_count: 0,
                error_count: 0,
                failed_roots: Vec::new(),
                duration_ms: 0.0,
                backend: scanner_backend_name(),
            }
        } else {
            scan_roots_bulk_grouped(&scannable_dirs, &self.config, None)
        };

        let failed_root_set: HashSet<String> = outcome.failed_roots.into_iter().collect();
        for failed_dir in &failed_root_set {
            match fs::symlink_metadata(failed_dir) {
                Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() => {
                    absent_dirs.push(failed_dir.clone());
                }
                Err(err)
                    if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    absent_dirs.push(failed_dir.clone());
                }
                _ => {
                    unreadable_dirs.push(failed_dir.clone());
                }
            }
        }

        if !unreadable_dirs.is_empty() {
            return Err(Error::new(
                Status::GenericFailure,
                format!(
                    "Failed to read existing reconcile root(s): {}",
                    unreadable_dirs.join(", ")
                ),
            ));
        }

        let groups = outcome.groups;
        let scan_duration_ms = outcome.duration_ms;
        let scan_backend = outcome.backend;

        let mut prefixes = std::mem::take(&mut self.removed_prefixes);
        for dir in &scannable_dirs {
            if !failed_root_set.contains(dir) {
                prefixes.push(dir.clone());
            }
        }
        prefixes.extend(absent_dirs.iter().cloned());

        let removed_paths = std::mem::take(&mut self.removed_paths);
        let filtered_extra_upserts: Vec<RawScannedEntry> = std::mem::take(&mut self.extra_upserts)
            .into_iter()
            .filter(|e| {
                if absent_dirs.is_empty() {
                    return true;
                }
                let entry_full = Path::new(&e.dir)
                    .join(&e.name)
                    .to_string_lossy()
                    .into_owned();
                !absent_dirs
                    .iter()
                    .any(|absent| path_matches_or_under(&entry_full, absent))
            })
            .map(|e| RawScannedEntry {
                dir: e.dir,
                name: e.name,
                is_dir: e.is_dir,
                mtime_sec: e.mtime_sec.unwrap_or(0),
            })
            .collect();

        // Snapshot WAL entries before `reconcile_groups` consumes `groups` (for bounded deltas <=50k).
        // Larger reconciles (>50k entries) atomically commit a fresh checksummed `TUFFIDX4` snapshot
        // under `wal_io_lock` so durability is never silently skipped.
        let total_group_entries: usize = groups.iter().map(|g| g.len()).sum();
        let wal_backup = if self.wal_snapshot_path.is_some() && total_group_entries <= 50_000 {
            Some((groups.clone(), filtered_extra_upserts.clone()))
        } else {
            None
        };

        let mut new_recent_file_paths: Vec<String> = Vec::new();
        let mut settle_candidate_paths: Vec<String> = Vec::new();

        // Strict lock hierarchy: `wal_io_lock -> write_lock -> state` (state held only for swaps
        // or short in-place mutation; compaction + snapshot encoding always run off `state` lock).
        let _io_guard = self
            .wal_snapshot_path
            .as_ref()
            .map(|_| self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner()));

        let (stats, apply_outcome, full_snapshot_bytes) = {
            let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
            let want_recent = self.recent_mtime_cutoff_sec.is_some();
            let want_settle = self.settle_mtime_cutoff_sec.is_some();
            if (want_recent || want_settle) && self.recent_file_cap > 0 {
                let pre_snap = arena_snapshot(&self.state)?;
                for group in &groups {
                    for (name, is_dir, mtime_sec) in group.iter() {
                        if is_dir {
                            continue;
                        }
                        let recent_match = self
                            .recent_mtime_cutoff_sec
                            .is_some_and(|cutoff| mtime_sec >= cutoff);
                        let settle_match = self
                            .settle_mtime_cutoff_sec
                            .is_some_and(|cutoff| mtime_sec >= cutoff);
                        if !recent_match && !settle_match {
                            continue;
                        }
                        if !self.novelty_filter.is_eligible(&group.dir, name) {
                            continue;
                        }
                        let already_indexed = pre_snap.has_dir_and_name(&group.dir, name);
                        if !already_indexed {
                            if recent_match && new_recent_file_paths.len() < self.recent_file_cap {
                                let full_path = Path::new(&group.dir)
                                    .join(name)
                                    .to_string_lossy()
                                    .into_owned();
                                new_recent_file_paths.push(full_path);
                            }
                        } else if settle_match
                            && settle_candidate_paths.len() < self.recent_file_cap
                        {
                            let full_path = Path::new(&group.dir)
                                .join(name)
                                .to_string_lossy()
                                .into_owned();
                            settle_candidate_paths.push(full_path);
                        }
                    }
                }
            }

            let (apply_outcome, needs_compact) = arena_mutate_cow_locked(&self.state, |guard| {
                guard.reconcile_groups_without_compaction(
                    &prefixes,
                    &removed_paths,
                    groups,
                    filtered_extra_upserts,
                    scan_duration_ms,
                )
            })?;

            let post_snap = if needs_compact {
                arena_compact_if_needed_locked(&self.state)?
            } else {
                arena_snapshot(&self.state)?
            };
            drop(_write_guard);

            let encoded_full = if apply_outcome.mutated_count > 0
                && let Some(ref snap_path) = self.wal_snapshot_path
                && wal_backup.is_none()
            {
                if snapshot_file_is_v4_mmap(snap_path) || post_snap.is_mmap_backed() {
                    Some(
                        encode_snapshot_v4_bytes(&post_snap)
                            .map_err(|e| Error::new(Status::GenericFailure, e))?,
                    )
                } else {
                    Some(encode_snapshot_bytes(&post_snap))
                }
            } else {
                None
            };
            (
                stats_from_arena(&post_snap, scan_backend),
                apply_outcome,
                encoded_full,
            )
        };

        // Persist incremental WAL (or full snapshot for >50k mutations) OUTSIDE `arena_write`
        // while still holding `_io_guard` to prevent any WAL-vs-snapshot interleaving race.
        // Never swallow disk errors: surface exact durability outcome so callers only advance
        // FSEvents checkpoints once persistence succeeds.
        let mut wal_appended = false;
        let mut persisted = true;
        let mut persist_error: Option<String> = None;

        if apply_outcome.mutated_count > 0
            && let Some(wal_snap) = self.wal_snapshot_path.as_ref()
        {
            if let Some((wal_groups, wal_extra)) = wal_backup {
                match append_groups_wal(
                    wal_snap,
                    &wal_groups,
                    &wal_extra,
                    &removed_paths,
                    &prefixes,
                ) {
                    Ok(_) => {
                        wal_appended = true;
                        persisted = true;
                    }
                    Err(err) => {
                        wal_appended = false;
                        persisted = false;
                        persist_error = Some(err);
                    }
                }
            } else if let Some(encoded) = full_snapshot_bytes {
                match commit_snapshot_bytes(&encoded, wal_snap) {
                    Ok(_) => {
                        wal_appended = false;
                        persisted = true;
                    }
                    Err(err) => {
                        wal_appended = false;
                        persisted = false;
                        persist_error = Some(err);
                    }
                }
            }
        }

        Ok(JsArenaReconcileResult {
            stats,
            scanned_count: apply_outcome.scanned_count as u32,
            mutated_count: apply_outcome.mutated_count as u32,
            new_recent_file_paths,
            settle_candidate_paths,
            wal_appended,
            persisted,
            persist_error,
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaSaveSnapshotTask {
    pub state: SharedArena,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub snapshot_path: PathBuf,
    pub use_v4_mmap: bool,
}

impl Task for ArenaSaveSnapshotTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let snap = arena_snapshot(&self.state)?;
        let encoded = if self.use_v4_mmap {
            encode_snapshot_v4_bytes(&snap).map_err(|e| Error::new(Status::GenericFailure, e))?
        } else {
            encode_snapshot_bytes(&snap)
        };
        drop(snap);
        let bytes = commit_snapshot_bytes(&encoded, &self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(bytes as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaLoadSnapshotTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub snapshot_path: PathBuf,
}

impl Task for ArenaLoadSnapshotTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        // Hold `wal_io_lock` across snapshot decode + WAL replay + final O(1) Arc swap
        // while keeping `state` free during disk I/O so `search()` readers stay unblocked.
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let (loaded, info) = load_snapshot_standalone(&self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        let backend = if info.mmap_backed {
            if info.os_mmap {
                "snapshot-mmap"
            } else {
                "snapshot-mmap-fallback"
            }
        } else {
            "snapshot"
        };
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let installed = arena_swap(&self.state, loaded)?;
        Ok(stats_from_arena_with_load_info(
            &installed,
            backend,
            Some(&info),
        ))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaLoadMmapSnapshotTask {
    pub state: SharedArena,
    pub write_lock: Arc<Mutex<()>>,
    pub wal_io_lock: Arc<Mutex<()>>,
    pub snapshot_path: PathBuf,
    pub options: MmapLoadOptions,
}

impl Task for ArenaLoadMmapSnapshotTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let (loaded, info) = load_snapshot_mmap_standalone(&self.snapshot_path, self.options)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        let backend = if info.mmap_backed {
            if info.os_mmap {
                "snapshot-mmap"
            } else {
                "snapshot-mmap-fallback"
            }
        } else {
            "snapshot"
        };
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let installed = arena_swap(&self.state, loaded)?;
        Ok(stats_from_arena_with_load_info(
            &installed,
            backend,
            Some(&info),
        ))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct UnifiedReplaceProviderTask {
    pub engine: SharedUnifiedSearchEngine,
    pub provider_bit: u64,
    pub items: Vec<UnifiedItemInput>,
}

impl Task for UnifiedReplaceProviderTask {
    type Output = JsUnifiedArenaStats;
    type JsValue = JsUnifiedArenaStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let stats = self
            .engine
            .replace_provider_items(self.provider_bit, std::mem::take(&mut self.items))
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_unified_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct UnifiedUpsertProviderTask {
    pub engine: SharedUnifiedSearchEngine,
    pub provider_bit: u64,
    pub items: Vec<UnifiedItemInput>,
}

impl Task for UnifiedUpsertProviderTask {
    type Output = JsUnifiedArenaStats;
    type JsValue = JsUnifiedArenaStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let stats = self
            .engine
            .upsert_provider_items(self.provider_bit, std::mem::take(&mut self.items))
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_unified_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct UnifiedRemoveProviderTask {
    pub engine: SharedUnifiedSearchEngine,
    pub provider_bit: u64,
    pub ids: Vec<String>,
}

impl Task for UnifiedRemoveProviderTask {
    type Output = JsUnifiedArenaStats;
    type JsValue = JsUnifiedArenaStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let stats = self
            .engine
            .remove_provider_items(self.provider_bit, &self.ids)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_unified_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct UnifiedClearProviderTask {
    pub engine: SharedUnifiedSearchEngine,
    pub provider_bit: u64,
}

impl Task for UnifiedClearProviderTask {
    type Output = JsUnifiedArenaStats;
    type JsValue = JsUnifiedArenaStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let stats = self
            .engine
            .clear_provider(self.provider_bit)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_unified_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct UnifiedSearchTask {
    pub engine: SharedUnifiedSearchEngine,
    pub query: String,
    pub options: UnifiedSearchOptions,
    pub cancel: Option<Arc<AtomicBool>>,
    pub search_id: Option<u64>,
    pub active_searches: Option<ActiveSearchMap>,
}

impl Drop for UnifiedSearchTask {
    fn drop(&mut self) {
        if let (Some(id), Some(map), Some(flag)) = (
            self.search_id,
            self.active_searches.as_ref(),
            self.cancel.as_ref(),
        ) && let Ok(mut guard) = map.lock()
            && guard.get(&id).is_some_and(|cur| Arc::ptr_eq(cur, flag))
        {
            guard.remove(&id);
        }
    }
}

impl Task for UnifiedSearchTask {
    type Output = JsUnifiedSearchResult;
    type JsValue = JsUnifiedSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let out = self
            .engine
            .search(&self.query, &self.options, self.cancel.as_deref())
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_unified_result(out))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct CatalogSearchTask {
    pub state: Arc<RwLock<UnifiedCatalog>>,
    pub query: String,
    pub options: CatalogSearchOptions,
}

impl Task for CatalogSearchTask {
    type Output = JsCatalogSearchResult;
    type JsValue = JsCatalogSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let guard = self
            .state
            .read()
            .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
        Ok(to_js_catalog_result(
            guard.search(&self.query, &self.options),
        ))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorSearchTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub query_vector: Vec<f32>,
    pub options: VectorSearchOptions,
    pub bq_options: VectorBqSearchOptions,
    pub cancel: Option<Arc<AtomicBool>>,
}

impl Task for VectorSearchTask {
    type Output = JsVectorSearchResult;
    type JsValue = JsVectorSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let guard = self
            .state
            .read()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        let outcome = guard
            .search_with_bq_options(
                &self.query_vector,
                &self.options,
                &self.bq_options,
                self.cancel.as_deref(),
            )
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(to_js_vector_result(outcome))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorUpsertBatchTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub entries: Vec<VectorEntryInput>,
}

impl Task for VectorUpsertBatchTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        let count = guard
            .upsert_batch(std::mem::take(&mut self.entries))
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(count as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorRemoveBatchTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub ids: Vec<String>,
}

impl Task for VectorRemoveBatchTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        Ok(guard.remove_batch(&self.ids) as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorRemoveBySourceTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub source_id: String,
}

impl Task for VectorRemoveBySourceTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        Ok(guard.remove_by_source_id(&self.source_id) as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorCompactTask {
    pub state: Arc<RwLock<VectorStore>>,
}

impl Task for VectorCompactTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        guard.compact();
        Ok(())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorSaveSnapshotTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub snapshot_path: PathBuf,
}

impl Task for VectorSaveSnapshotTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let encoded = {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            guard.encode_snapshot_bytes()
        };
        write_atomic_durable(&self.snapshot_path, &encoded)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(encoded.len() as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct VectorLoadSnapshotTask {
    pub state: Arc<RwLock<VectorStore>>,
    pub snapshot_path: PathBuf,
}

impl Task for VectorLoadSnapshotTask {
    type Output = JsVectorStats;
    type JsValue = JsVectorStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut next = VectorStore::new(768);
        let stats = next
            .load_snapshot(&self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
        *guard = next;
        Ok(to_js_vector_stats(stats))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ContentSearchTask {
    pub state: Arc<RwLock<ContentIndex>>,
    pub query: String,
    pub options: ContentSearchOptions,
}

impl Task for ContentSearchTask {
    type Output = JsContentSearchResult;
    type JsValue = JsContentSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let guard = self
            .state
            .read()
            .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
        Ok(to_js_content_result(
            guard.search(&self.query, &self.options),
        ))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        JsScanFilterOptions, NoveltyEligibilityFilter, path_matches_or_under, to_scan_config,
    };

    #[test]
    fn to_scan_config_preserves_optional_max_workers() {
        assert_eq!(to_scan_config(None).max_workers, None);
        let opts = JsScanFilterOptions {
            exclude_names: None,
            context_dependent_names: None,
            project_markers: None,
            exclude_dir_suffixes: None,
            exclude_hidden: None,
            exclude_path_prefixes: None,
            allow_path_prefixes: None,
            max_depth: None,
            include_dirs: None,
            skip_linked_worktrees: None,
            max_workers: Some(2),
        };
        assert_eq!(to_scan_config(Some(opts)).max_workers, Some(2));
    }

    #[test]
    fn novelty_filter_excludes_noise_before_candidate_cap() {
        let filter = NoveltyEligibilityFilter::from_options(
            Some(vec![".log".to_string(), ".tmp".to_string()]),
            Some(vec![".ds_store".to_string()]),
            Some(vec!["node_modules".to_string(), "logs".to_string()]),
            Some(true),
            Some(true),
        );

        assert!(!filter.is_eligible("/watch/docs", "app.log"));
        assert!(!filter.is_eligible("/watch/docs", ".env"));
        assert!(!filter.is_eligible("/watch/docs", "README"));
        assert!(!filter.is_eligible("/watch/.git/objects", "report.pdf"));
        assert!(!filter.is_eligible("/watch/logs", "report.pdf"));
        assert!(filter.is_eligible("/watch/docs", "report.pdf"));
    }

    #[test]
    fn path_matches_or_under_respects_directory_boundaries() {
        assert!(path_matches_or_under("/watch/a", "/watch/a"));
        assert!(path_matches_or_under("/watch/a/", "/watch/a"));
        assert!(path_matches_or_under("/watch/a/child.txt", "/watch/a"));
        assert!(!path_matches_or_under("/watch/ab", "/watch/a"));
        assert!(!path_matches_or_under("/watch/ab/child.txt", "/watch/a"));
    }
}
