use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tuff_native_file_index::arena::ArenaState;
use tuff_native_file_index::catalog::{
    CatalogItemInput as NativeCatalogItemInput, CatalogSearchOptions, UnifiedCatalog,
};
use tuff_native_file_index::content_index::{
    ContentChunkInput, ContentIndex, ContentSearchOptions, tokenize_content,
};
use tuff_native_file_index::scanner::{
    RawScannedEntry, ScanFilterConfig, ScanGroupedOutcome, ScannedDirGroup, scan_roots_bulk_grouped,
};
use tuff_native_file_index::scorer::{
    SearchArenaOptions, search_arena_candidates, verify_search_outcome,
};
use tuff_native_file_index::snapshot::{
    append_delta_wal, append_groups_wal, commit_snapshot_bytes, encode_snapshot_bytes,
    load_snapshot_standalone, wal_path_for_snapshot,
};
use tuff_native_file_index::vector_store::{
    VectorEntryInput, VectorSearchOptions, VectorStore as NativeVectorStore,
};

use crate::engine::SearchBackend;
use crate::protocol::{
    CatalogItemInput, CatalogMutationResult, CatalogRemoveParams, CatalogSearchMatch,
    CatalogSearchParams, CatalogSearchResult, CatalogStats, ContentSearchMatch,
    ContentSearchParams, ContentSearchResult, ContentStats, DeltaEntry, FileIndexStats,
    FileReconcileResult, FileSaveSnapshotResult, FileSearchMatchItem, FileSearchParams,
    FileSearchResult, ReconcileOptions, ScanFilterOptions, VectorMutationResult,
    VectorRemoveParams, VectorSearchMatch, VectorSearchParams, VectorSearchResult, VectorStats,
    VectorUpsertItem,
};

const BACKEND_NAME: &str = "native-file-index";
const MAX_VECTOR_DIM: usize = 8192;

#[derive(Debug, Clone)]
struct CatalogExtraMeta {
    id: String,
    source: String,
    subtitle: Option<String>,
    category: Option<String>,
    payload: Option<Value>,
    completion_boost: Option<f64>,
}

#[derive(Debug, Default)]
struct CatalogState {
    catalog: UnifiedCatalog,
    meta: HashMap<String, CatalogExtraMeta>,
}

#[derive(Debug, Clone)]
struct VectorExtraMeta {
    id: String,
    source: String,
    metadata: Option<Value>,
}

#[derive(Debug, Default)]
struct VectorState {
    store: NativeVectorStore,
    meta: HashMap<String, VectorExtraMeta>,
}

#[derive(Debug, Default)]
struct ContentState {
    index: ContentIndex,
    doc_paths: HashMap<String, String>,
}

enum BufferedFileMutation {
    Delta {
        upserts: Vec<RawScannedEntry>,
        removed_paths: Vec<String>,
        removed_prefixes: Vec<String>,
        had_wal_append: bool,
    },
    Reconcile {
        prefixes: Vec<String>,
        removed_paths: Vec<String>,
        groups: Vec<ScannedDirGroup>,
        extra_upserts: Vec<RawScannedEntry>,
        duration_ms: f64,
        had_wal_append: bool,
    },
}

struct InFlightScanGuard<'a> {
    slot: &'a Mutex<Option<Vec<BufferedFileMutation>>>,
}

impl Drop for InFlightScanGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

/// Production `SearchBackend` backed by the real `tuff-native-file-index` Rust engine:
/// - 24-byte `HotRecord` file arena + `TUFFIDX4` CRC32 snapshots + `TWL1` Delta WAL
/// - Multi-threaded `getattrlistbulk` / `readdir` directory scanner
/// - Lock-free `verifyExists` filesystem lstat verification
/// - `UnifiedCatalog` (apps/bookmarks/commands/quicklinks with pinyin + fzf + typo + frecency + pins)
/// - NEON/SIMD contiguous f32 `VectorStore`
/// - BM25 `ContentIndex` with camelCase + CJK bigram tokenization
///
/// Lock discipline:
/// - Strict lock hierarchy: `index_roots_lock` -> `wal_io_lock` -> `arena` -> `in_flight_scan`.
/// - Zero locks are ever held across filesystem scans, `lstat` verification, or WAL/snapshot disk I/O.
pub struct NativeFileIndexBackend {
    arena: RwLock<ArenaState>,
    index_roots_lock: Mutex<()>,
    in_flight_scan: Mutex<Option<Vec<BufferedFileMutation>>>,
    wal_io_lock: Mutex<()>,
    wal_pending_ops: AtomicU64,
    wal_bytes: AtomicU64,
    catalog: RwLock<CatalogState>,
    vectors: RwLock<VectorState>,
    content: RwLock<ContentState>,
}

impl Default for NativeFileIndexBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeFileIndexBackend {
    pub fn new() -> Self {
        Self {
            arena: RwLock::new(ArenaState::new()),
            index_roots_lock: Mutex::new(()),
            in_flight_scan: Mutex::new(None),
            wal_io_lock: Mutex::new(()),
            wal_pending_ops: AtomicU64::new(0),
            wal_bytes: AtomicU64::new(0),
            catalog: RwLock::new(CatalogState::default()),
            vectors: RwLock::new(VectorState::default()),
            content: RwLock::new(ContentState::default()),
        }
    }

    fn build_file_stats(&self, guard: &ArenaState) -> FileIndexStats {
        FileIndexStats {
            file_count: guard.active_files as u64,
            dir_count: guard.active_dirs as u64,
            active_count: (guard.active_files + guard.active_dirs) as u64,
            tombstone_count: guard.tombstones as u64,
            arena_bytes: guard.memory_bytes() as u64,
            last_scan_ms: guard.last_scan_ms,
            backend: BACKEND_NAME.to_string(),
            wal_pending_ops: self.wal_pending_ops.load(Ordering::Acquire),
            wal_bytes: self.wal_bytes.load(Ordering::Acquire),
        }
    }
}

impl SearchBackend for NativeFileIndexBackend {
    fn backend_name(&self) -> &'static str {
        BACKEND_NAME
    }

    fn file_stats(&self) -> FileIndexStats {
        let guard = self.arena.read().unwrap_or_else(|e| e.into_inner());
        self.build_file_stats(&guard)
    }

    fn file_index_roots(
        &self,
        roots: &[String],
        options: Option<&ScanFilterOptions>,
    ) -> Result<FileIndexStats, String> {
        let config = to_scan_filter_config(options);
        // Serialize concurrent full scans while recording any incremental delta/reconcile RPCs
        // that commit while this lock-free disk walk is running, then replay them on top so full
        // scans never clobber newer acknowledged increments.
        let _scan_lock = self
            .index_roots_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        {
            let mut slot = self
                .in_flight_scan
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *slot = Some(Vec::new());
        }
        let _clear_guard = InFlightScanGuard {
            slot: &self.in_flight_scan,
        };

        // Disk scanning runs completely OUTSIDE `arena` and `wal_io_lock`.
        let outcome = scan_roots_bulk_grouped(roots, &config, None);

        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut guard = self.arena.write().unwrap_or_else(|e| e.into_inner());
        guard.replace_from_groups(outcome.groups, outcome.duration_ms);

        let buffered = {
            let mut slot = self
                .in_flight_scan
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            slot.take().unwrap_or_default()
        };
        let mut saw_concurrent_wal = false;
        for mutation in buffered {
            match mutation {
                BufferedFileMutation::Delta {
                    upserts,
                    removed_paths,
                    removed_prefixes,
                    had_wal_append,
                } => {
                    if had_wal_append {
                        saw_concurrent_wal = true;
                    }
                    if !removed_prefixes.is_empty() {
                        guard.remove_prefixes(&removed_prefixes);
                    }
                    for path in &removed_paths {
                        guard.remove_full_path(path);
                    }
                    for entry in &upserts {
                        guard.upsert(&entry.dir, &entry.name, entry.is_dir, entry.mtime_sec);
                    }
                    guard.compact_if_needed();
                }
                BufferedFileMutation::Reconcile {
                    prefixes,
                    removed_paths,
                    groups,
                    extra_upserts,
                    duration_ms,
                    had_wal_append,
                } => {
                    if had_wal_append {
                        saw_concurrent_wal = true;
                    }
                    guard.reconcile_groups(
                        &prefixes,
                        &removed_paths,
                        groups,
                        extra_upserts,
                        duration_ms,
                    );
                }
            }
        }
        if !saw_concurrent_wal {
            self.wal_pending_ops.store(0, Ordering::Release);
            self.wal_bytes.store(0, Ordering::Release);
        }
        Ok(self.build_file_stats(&guard))
    }

    fn file_apply_delta(
        &self,
        upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        snapshot_path: Option<&str>,
    ) -> Result<FileIndexStats, String> {
        let raw_upserts = delta_entries_to_raw(upserts);
        let has_changes =
            !raw_upserts.is_empty() || !removed_paths.is_empty() || !removed_prefixes.is_empty();

        // Strict lock hierarchy: acquire `wal_io_lock` BEFORE `arena`, and execute disk WAL append
        // completely OUTSIDE `arena` so concurrent `file_search()` readers stay unblocked.
        let _io_guard =
            snapshot_path.map(|_| self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner()));
        let appended_wal_bytes = if let Some(snap) = snapshot_path
            && has_changes
        {
            let wal_stats = append_delta_wal(
                Path::new(snap),
                &raw_upserts,
                removed_paths,
                removed_prefixes,
            )?;
            Some(wal_stats.wal_bytes)
        } else {
            None
        };

        let mut guard = self.arena.write().unwrap_or_else(|e| e.into_inner());
        if !removed_prefixes.is_empty() {
            guard.remove_prefixes(removed_prefixes);
        }
        for path in removed_paths {
            guard.remove_full_path(path);
        }
        for entry in &raw_upserts {
            guard.upsert(&entry.dir, &entry.name, entry.is_dir, entry.mtime_sec);
        }
        guard.compact_if_needed();

        if has_changes {
            let mut in_flight = self
                .in_flight_scan
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(buf) = in_flight.as_mut() {
                buf.push(BufferedFileMutation::Delta {
                    upserts: raw_upserts,
                    removed_paths: removed_paths.to_vec(),
                    removed_prefixes: removed_prefixes.to_vec(),
                    had_wal_append: appended_wal_bytes.is_some(),
                });
            }
        }

        if let Some(wal_bytes) = appended_wal_bytes {
            self.wal_pending_ops.fetch_add(1, Ordering::AcqRel);
            self.wal_bytes.store(wal_bytes, Ordering::Release);
        }
        Ok(self.build_file_stats(&guard))
    }

    fn file_reconcile_subtrees(
        &self,
        dirs: &[String],
        extra_upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        options: Option<&ReconcileOptions>,
    ) -> Result<FileReconcileResult, String> {
        let scan_config = to_scan_filter_config(options.and_then(|o| o.scan_options.as_ref()));

        // Step 1: Classify and scan target subtrees completely OUTSIDE any lock.
        let mut scannable_dirs = Vec::with_capacity(dirs.len());
        let mut absent_dirs = Vec::new();
        let mut unreadable_dirs = Vec::new();
        for dir in dirs {
            match fs::symlink_metadata(dir) {
                Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                    scannable_dirs.push(dir.clone());
                }
                Ok(_) => absent_dirs.push(dir.clone()),
                Err(err)
                    if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    absent_dirs.push(dir.clone());
                }
                Err(_) => unreadable_dirs.push(dir.clone()),
            }
        }

        let outcome = if scannable_dirs.is_empty() {
            ScanGroupedOutcome {
                groups: Vec::new(),
                file_count: 0,
                dir_count: 0,
                skipped_count: 0,
                error_count: 0,
                failed_roots: Vec::new(),
                duration_ms: 0.0,
                backend: if cfg!(target_os = "macos") {
                    "getattrlistbulk"
                } else {
                    "readdir"
                },
            }
        } else {
            scan_roots_bulk_grouped(&scannable_dirs, &scan_config, None)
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
                _ => unreadable_dirs.push(failed_dir.clone()),
            }
        }

        if !unreadable_dirs.is_empty() {
            return Err(format!(
                "Failed to read existing reconcile root(s): {}",
                unreadable_dirs.join(", ")
            ));
        }

        let mut prefixes = removed_prefixes.to_vec();
        for dir in &scannable_dirs {
            if !failed_root_set.contains(dir) {
                prefixes.push(dir.clone());
            }
        }
        prefixes.extend(absent_dirs.iter().cloned());

        let filtered_extra: Vec<RawScannedEntry> = extra_upserts
            .iter()
            .filter(|entry| {
                if absent_dirs.is_empty() {
                    return true;
                }
                let full_path = Path::new(&entry.dir)
                    .join(&entry.name)
                    .to_string_lossy()
                    .into_owned();
                !absent_dirs
                    .iter()
                    .any(|absent| path_matches_or_under(&full_path, absent))
            })
            .map(|entry| RawScannedEntry {
                dir: entry.dir.clone(),
                name: entry.name.clone(),
                is_dir: entry.is_dir,
                mtime_sec: entry.mtime_sec.unwrap_or(0),
            })
            .collect();

        let recent_cutoff = options.and_then(|o| o.recent_mtime_cutoff_sec);
        let settle_cutoff = options.and_then(|o| o.settle_mtime_cutoff_sec);
        let recent_cap = options
            .and_then(|o| o.recent_file_cap)
            .unwrap_or(16)
            .min(64);
        let novelty_filter = NoveltyFilter::from_options(options);

        let wal_snapshot_path = options
            .and_then(|o| o.wal_snapshot_path.as_deref())
            .filter(|s| !s.is_empty());

        let mut new_recent_file_paths = Vec::new();
        let mut settle_candidate_paths = Vec::new();

        // Strict lock hierarchy: acquire `wal_io_lock` BEFORE `arena.write()`, drop `arena.write()`,
        // then perform WAL disk append OUTSIDE `arena` so search readers stay unblocked.
        let _io_guard =
            wal_snapshot_path.map(|_| self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner()));

        let wal_backup = if wal_snapshot_path.is_some() {
            Some((outcome.groups.clone(), filtered_extra.clone()))
        } else {
            None
        };

        // Step 2: Apply reconciled groups atomically under a brief `arena.write()` guard.
        let (mut stats, apply_outcome) = {
            let mut guard = self.arena.write().unwrap_or_else(|e| e.into_inner());
            if (recent_cutoff.is_some() || settle_cutoff.is_some()) && recent_cap > 0 {
                for group in &outcome.groups {
                    for (name, is_dir, mtime_sec) in group.iter() {
                        if is_dir {
                            continue;
                        }
                        let recent_match = recent_cutoff.is_some_and(|cutoff| mtime_sec >= cutoff);
                        let settle_match = settle_cutoff.is_some_and(|cutoff| mtime_sec >= cutoff);
                        if !recent_match && !settle_match {
                            continue;
                        }
                        if !novelty_filter.is_eligible(&group.dir, name) {
                            continue;
                        }
                        let already_indexed = guard.has_dir_and_name(&group.dir, name);
                        if !already_indexed {
                            if recent_match && new_recent_file_paths.len() < recent_cap {
                                new_recent_file_paths.push(
                                    Path::new(&group.dir)
                                        .join(name)
                                        .to_string_lossy()
                                        .into_owned(),
                                );
                            }
                        } else if settle_match && settle_candidate_paths.len() < recent_cap {
                            settle_candidate_paths.push(
                                Path::new(&group.dir)
                                    .join(name)
                                    .to_string_lossy()
                                    .into_owned(),
                            );
                        }
                    }
                }
            }

            let in_flight_backup = {
                let in_flight = self
                    .in_flight_scan
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if in_flight.is_some() {
                    Some((outcome.groups.clone(), filtered_extra.clone()))
                } else {
                    None
                }
            };

            let apply = guard.reconcile_groups(
                &prefixes,
                removed_paths,
                outcome.groups,
                filtered_extra,
                outcome.duration_ms,
            );

            if let Some((groups_copy, extra_copy)) = in_flight_backup
                && apply.mutated_count > 0
            {
                let mut in_flight = self
                    .in_flight_scan
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(buf) = in_flight.as_mut() {
                    buf.push(BufferedFileMutation::Reconcile {
                        prefixes: prefixes.clone(),
                        removed_paths: removed_paths.to_vec(),
                        groups: groups_copy,
                        extra_upserts: extra_copy,
                        duration_ms: outcome.duration_ms,
                        had_wal_append: wal_snapshot_path.is_some(),
                    });
                }
            }

            (self.build_file_stats(&guard), apply)
        };

        let mut wal_appended = false;
        let mut persisted = true;
        let mut persist_error = None;
        if apply_outcome.mutated_count > 0
            && let Some(wal_snap) = wal_snapshot_path
            && let Some((wal_groups, wal_extra)) = wal_backup
        {
            match append_groups_wal(
                Path::new(wal_snap),
                &wal_groups,
                &wal_extra,
                removed_paths,
                &prefixes,
            ) {
                Ok(wal_stats) => {
                    wal_appended = true;
                    persisted = true;
                    self.wal_pending_ops.fetch_add(1, Ordering::AcqRel);
                    self.wal_bytes.store(wal_stats.wal_bytes, Ordering::Release);
                    stats.wal_pending_ops = self.wal_pending_ops.load(Ordering::Acquire);
                    stats.wal_bytes = wal_stats.wal_bytes;
                }
                Err(err) => {
                    wal_appended = false;
                    persisted = false;
                    persist_error = Some(err);
                }
            }
        }

        Ok(FileReconcileResult {
            stats,
            scanned_count: apply_outcome.scanned_count as u64,
            mutated_count: apply_outcome.mutated_count as u64,
            new_recent_file_paths,
            settle_candidate_paths,
            wal_appended,
            persisted,
            persist_error,
        })
    }

    fn file_search(&self, params: &FileSearchParams) -> FileSearchResult {
        let opts = SearchArenaOptions {
            limit: params.limit.unwrap_or(50).clamp(1, 500),
            extensions: params.extensions.clone(),
            type_filter: params.type_filter.clone(),
            enable_typo: true,
            verify_exists: params.verify_exists.unwrap_or(false),
            verify_filter: None,
        };

        // Phase 1: Pure in-memory arena scan under `arena.read()`, then drop lock immediately.
        let raw = {
            let guard = self.arena.read().unwrap_or_else(|e| e.into_inner());
            search_arena_candidates(&guard, &params.query, &opts)
        };

        // Phase 2: Filesystem `lstat` verification runs completely OUTSIDE any lock.
        let outcome = if opts.verify_exists {
            verify_search_outcome(raw, &opts)
        } else {
            raw
        };

        FileSearchResult {
            items: outcome
                .items
                .into_iter()
                .map(|item| FileSearchMatchItem {
                    path: item.path,
                    name: item.name,
                    extension: item.extension,
                    is_dir: item.is_dir,
                    mtime_sec: item.mtime_sec,
                    mtime_ms: item.mtime_ms.max(0.0) as u64,
                    size: item.size.map(|v| v.max(0.0) as u64),
                    ctime_ms: item.ctime_ms.map(|v| v.max(0.0) as u64),
                    verified: item.verified,
                    score: item.score,
                    match_kind: item.match_kind,
                    matched_ranges: convert_u32_ranges(item.matched_ranges),
                })
                .collect(),
            stale_paths: outcome.stale_paths,
            total_indexed: outcome.total_indexed as u64,
            bitmap_rejected: outcome.bitmap_rejected as u64,
            evaluated_candidates: outcome.evaluated_candidates as u64,
            duration_ms: outcome.duration_ms,
        }
    }

    fn file_save_snapshot(&self, snapshot_path: &str) -> Result<FileSaveSnapshotResult, String> {
        let started = Instant::now();
        // Strict lock hierarchy: `wal_io_lock` -> brief `arena.read()` -> drop `arena` -> disk fsync/rename.
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let encoded = {
            let guard = self.arena.read().unwrap_or_else(|e| e.into_inner());
            encode_snapshot_bytes(&guard)
        };
        let checksum = encoded
            .get(40..44)
            .and_then(|slice| slice.try_into().ok())
            .map(u32::from_le_bytes)
            .unwrap_or(0);
        let bytes_written = commit_snapshot_bytes(&encoded, Path::new(snapshot_path))? as u64;
        self.wal_pending_ops.store(0, Ordering::Release);
        self.wal_bytes.store(0, Ordering::Release);

        Ok(FileSaveSnapshotResult {
            bytes_written,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            checksum,
        })
    }

    fn file_load_snapshot(&self, snapshot_path: &str) -> Result<FileIndexStats, String> {
        // Strict lock hierarchy: acquire `wal_io_lock`, read/verify/decode snapshot + replay WAL
        // completely OUTSIDE `arena`, then swap under a brief `arena.write()`.
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = Path::new(snapshot_path);
        let (loaded, info) = load_snapshot_standalone(path)?;
        let wal_file_bytes = if info.wal_frames_replayed > 0 {
            fs::metadata(wal_path_for_snapshot(path))
                .map(|m| m.len())
                .unwrap_or(0)
        } else {
            0
        };

        let mut guard = self.arena.write().unwrap_or_else(|e| e.into_inner());
        *guard = loaded;
        self.wal_pending_ops
            .store(u64::from(info.wal_frames_replayed), Ordering::Release);
        self.wal_bytes.store(wal_file_bytes, Ordering::Release);
        Ok(self.build_file_stats(&guard))
    }

    fn catalog_stats(&self) -> CatalogStats {
        let guard = self.catalog.read().unwrap_or_else(|e| e.into_inner());
        let stats = guard.catalog.stats();
        CatalogStats {
            total_items: stats.total_items,
            sources: stats.source_counts.len(),
        }
    }

    fn catalog_upsert(&self, items: Vec<CatalogItemInput>) -> CatalogMutationResult {
        let affected = items.len();
        let mut prepared_native = Vec::with_capacity(affected);
        let mut prepared_meta = Vec::with_capacity(affected);

        for item in items {
            let key = composite_key(&item.source, &item.id);
            let mut keywords = Vec::with_capacity(item.aliases.len() + item.keywords.len());
            keywords.extend(item.aliases);
            keywords.extend(item.keywords);

            prepared_native.push(NativeCatalogItemInput {
                id: key.clone(),
                source: item.source.clone(),
                title: item.title,
                subtitle: item.subtitle.clone(),
                keywords,
                category: item.category.clone(),
                pinned: item.pinned,
                frecency: 0.0,
                usage_count: item.usage_count,
                last_used_ms: item.last_used_ms.map(|v| v as f64).unwrap_or(0.0),
                priority: 0.0,
            });
            prepared_meta.push((
                key,
                CatalogExtraMeta {
                    id: item.id,
                    source: item.source,
                    subtitle: item.subtitle,
                    category: item.category,
                    payload: item.payload,
                    completion_boost: item.completion_boost,
                },
            ));
        }

        let mut guard = self.catalog.write().unwrap_or_else(|e| e.into_inner());
        for (key, meta) in prepared_meta {
            guard.meta.insert(key, meta);
        }
        let total_items = guard.catalog.upsert_items(prepared_native);
        CatalogMutationResult {
            affected,
            total_items,
        }
    }

    fn catalog_remove(&self, params: &CatalogRemoveParams) -> CatalogMutationResult {
        let mut guard = self.catalog.write().unwrap_or_else(|e| e.into_inner());
        let affected = if params.ids.is_empty() {
            if let Some(src) = params.source.as_deref() {
                let removed = guard.catalog.clear_source(src);
                guard.meta.retain(|_, meta| meta.source != src);
                removed
            } else {
                0
            }
        } else {
            let id_set: HashSet<&str> = params.ids.iter().map(String::as_str).collect();
            let keys: Vec<String> = guard
                .meta
                .iter()
                .filter_map(|(key, meta)| {
                    let source_ok = params
                        .source
                        .as_deref()
                        .is_none_or(|src| meta.source == src);
                    if source_ok && id_set.contains(meta.id.as_str()) {
                        Some(key.clone())
                    } else {
                        None
                    }
                })
                .collect();
            let removed = guard.catalog.remove_items(&keys);
            for key in keys {
                guard.meta.remove(&key);
            }
            removed
        };

        let total_items = guard.catalog.stats().total_items;
        CatalogMutationResult {
            affected,
            total_items,
        }
    }

    fn catalog_search(&self, params: &CatalogSearchParams) -> CatalogSearchResult {
        let limit = params.limit.unwrap_or(30).clamp(1, 200);
        let now_ms = current_unix_ms() as f64;
        let guard = self.catalog.read().unwrap_or_else(|e| e.into_inner());
        let total_indexed = guard.meta.len();
        if params.query.trim().is_empty() || total_indexed == 0 {
            return CatalogSearchResult {
                items: Vec::new(),
                total_indexed,
                duration_ms: 0.0,
            };
        }

        let completion_boosts: Vec<(String, f64)> = guard
            .meta
            .iter()
            .filter_map(|(key, meta)| {
                let boost = meta.completion_boost?;
                if !boost.is_finite() || boost <= 0.0 {
                    return None;
                }
                let scaled = if boost > 1.0 {
                    (boost / 100.0).clamp(0.0, 0.35)
                } else {
                    boost.clamp(0.0, 0.35)
                };
                Some((key.clone(), scaled))
            })
            .collect();

        let fetch_limit = if params.category.is_some() {
            total_indexed.max(limit)
        } else {
            limit
        };
        let opts = CatalogSearchOptions {
            limit: fetch_limit,
            sources: params.sources.clone(),
            now_ms: Some(now_ms),
            enable_typo: true,
            pin_first: true,
            completion_boosts,
        };

        let outcome = guard.catalog.search(&params.query, &opts);
        let mut items = Vec::with_capacity(limit.min(outcome.items.len()));
        for hit in outcome.items {
            let Some(meta) = guard.meta.get(&hit.id) else {
                continue;
            };
            if let Some(expected_cat) = params.category.as_deref()
                && meta.category.as_deref() != Some(expected_cat)
            {
                continue;
            }
            items.push(CatalogSearchMatch {
                id: meta.id.clone(),
                source: meta.source.clone(),
                title: hit.title,
                subtitle: meta.subtitle.clone(),
                category: meta.category.clone(),
                pinned: hit.pinned,
                score: hit.score,
                match_kind: hit.match_kind,
                matched_ranges: convert_u32_ranges(hit.matched_ranges),
                payload: meta.payload.clone(),
            });
            if items.len() >= limit {
                break;
            }
        }

        CatalogSearchResult {
            items,
            total_indexed: outcome.total_items,
            duration_ms: outcome.duration_ms,
        }
    }

    fn vector_stats(&self) -> VectorStats {
        let guard = self.vectors.read().unwrap_or_else(|e| e.into_inner());
        let stats = guard.store.stats();
        VectorStats {
            total_vectors: stats.active_count,
            dimension: if stats.active_count == 0 {
                0
            } else {
                stats.dims
            },
            slab_bytes: stats.slab_bytes,
        }
    }

    fn vector_upsert(&self, items: Vec<VectorUpsertItem>) -> Result<VectorMutationResult, String> {
        if items.is_empty() {
            let stats = self.vector_stats();
            return Ok(VectorMutationResult {
                affected: 0,
                total_vectors: stats.total_vectors,
                dimension: stats.dimension,
            });
        }

        // Validate vector batch completely OUTSIDE the write lock.
        let first_dim = items[0].vector.len();
        if first_dim == 0 || first_dim > MAX_VECTOR_DIM {
            return Err(format!("invalid vector dimension: {first_dim}"));
        }
        let affected = items.len();
        let mut native_entries = Vec::with_capacity(affected);
        let mut meta_entries = Vec::with_capacity(affected);

        for item in items {
            if item.vector.len() != first_dim {
                return Err(format!(
                    "vector dimension mismatch in batch: expected {first_dim}, got {}",
                    item.vector.len()
                ));
            }
            validate_vector_slice(&item.vector)?;
            let key = composite_key(&item.source, &item.id);
            native_entries.push(VectorEntryInput {
                id: key.clone(),
                source_id: key.clone(),
                source_type: item.source.clone(),
                model: "default".to_string(),
                content_hash: None,
                vector: item.vector,
            });
            meta_entries.push((
                key,
                VectorExtraMeta {
                    id: item.id,
                    source: item.source,
                    metadata: item.metadata,
                },
            ));
        }

        let mut guard = self.vectors.write().unwrap_or_else(|e| e.into_inner());
        let current_active = guard.store.stats().active_count;
        if current_active == 0 {
            guard.store.clear();
        } else if guard.store.dims() != first_dim {
            return Err(format!(
                "vector store dimension mismatch: store has {}, got {first_dim}",
                guard.store.dims()
            ));
        }

        guard.store.upsert_batch(native_entries)?;
        for (key, meta) in meta_entries {
            guard.meta.insert(key, meta);
        }

        let stats = guard.store.stats();
        Ok(VectorMutationResult {
            affected,
            total_vectors: stats.active_count,
            dimension: stats.dims,
        })
    }

    fn vector_remove(&self, params: &VectorRemoveParams) -> VectorMutationResult {
        let mut guard = self.vectors.write().unwrap_or_else(|e| e.into_inner());
        if guard.store.stats().active_count == 0
            || (params.ids.is_empty() && params.source.is_none() && params.id_prefix.is_none())
        {
            let stats = guard.store.stats();
            return VectorMutationResult {
                affected: 0,
                total_vectors: stats.active_count,
                dimension: if stats.active_count == 0 {
                    0
                } else {
                    stats.dims
                },
            };
        }

        let id_set: HashSet<&str> = params.ids.iter().map(String::as_str).collect();
        let id_prefix = params.id_prefix.as_deref();
        let keys_to_remove: Vec<String> = guard
            .meta
            .iter()
            .filter_map(|(key, meta)| {
                let src_ok = params
                    .source
                    .as_deref()
                    .is_none_or(|src| meta.source == src);
                let id_ok = params.ids.is_empty() || id_set.contains(meta.id.as_str());
                let prefix_ok = id_prefix.is_none_or(|prefix| meta.id.starts_with(prefix));
                if src_ok && id_ok && prefix_ok {
                    Some(key.clone())
                } else {
                    None
                }
            })
            .collect();

        let mut affected = 0usize;
        for key in keys_to_remove {
            if guard.store.remove_by_id(&key) {
                affected += 1;
            }
            guard.meta.remove(&key);
        }

        if guard.store.stats().active_count == 0 {
            guard.store.clear();
        }
        let stats = guard.store.stats();
        VectorMutationResult {
            affected,
            total_vectors: stats.active_count,
            dimension: if stats.active_count == 0 {
                0
            } else {
                stats.dims
            },
        }
    }

    fn vector_search(&self, params: &VectorSearchParams) -> Result<VectorSearchResult, String> {
        validate_vector_slice(&params.vector)?;
        let limit = params.limit.unwrap_or(20).clamp(1, 200);
        let raw_min_score = params.min_score.unwrap_or(-1.0);
        let guard = self.vectors.read().unwrap_or_else(|e| e.into_inner());
        let active = guard.store.stats().active_count;
        if active == 0 {
            return Ok(VectorSearchResult {
                items: Vec::new(),
                total_scanned: 0,
                duration_ms: 0.0,
            });
        }
        if params.vector.len() != guard.store.dims() {
            return Err(format!(
                "query vector dimension mismatch: store has {}, got {}",
                guard.store.dims(),
                params.vector.len()
            ));
        }

        let single_source = match params.sources.as_deref() {
            Some([only]) => Some(only.clone()),
            _ => None,
        };
        let multi_source_filter: Option<HashSet<&str>> = match params.sources.as_deref() {
            Some(list) if list.len() > 1 => Some(list.iter().map(String::as_str).collect()),
            _ => None,
        };
        let fetch_limit = if multi_source_filter.is_some() {
            active.max(limit)
        } else {
            limit
        };

        // Native `VectorStore::search` rejects `score <= min_score`; relax slightly so exact ties
        // survive native scan and are filtered cleanly against `raw_min_score` below.
        let native_min_score = if params.min_score.is_some() {
            raw_min_score - 1e-6
        } else {
            f32::NEG_INFINITY
        };
        let opts = VectorSearchOptions {
            limit: fetch_limit,
            min_score: native_min_score,
            source_type: single_source,
            model: None,
            dedupe_by_source_id: false,
        };

        let outcome = guard.store.search(&params.vector, &opts)?;
        let mut items = Vec::with_capacity(limit.min(outcome.items.len()));
        for hit in outcome.items {
            if hit.score < raw_min_score {
                continue;
            }
            let Some(meta) = guard.meta.get(&hit.id) else {
                continue;
            };
            if let Some(ref filter) = multi_source_filter
                && !filter.contains(meta.source.as_str())
            {
                continue;
            }
            items.push(VectorSearchMatch {
                id: meta.id.clone(),
                source: meta.source.clone(),
                score: hit.score,
                metadata: meta.metadata.clone(),
            });
            if items.len() >= limit {
                break;
            }
        }

        Ok(VectorSearchResult {
            items,
            total_scanned: outcome.evaluated,
            duration_ms: outcome.duration_ms,
        })
    }

    fn content_stats(&self) -> ContentStats {
        let guard = self.content.read().unwrap_or_else(|e| e.into_inner());
        let stats = guard.index.stats();
        ContentStats {
            total_docs: stats.doc_count,
            total_chunks: stats.chunk_count,
            total_terms: stats.term_count,
        }
    }

    fn content_replace_document(&self, doc_id: String, path: String, chunks: Vec<String>) -> usize {
        let now_sec = (current_unix_ms() / 1000).min(u64::from(u32::MAX)) as u32;
        let inputs: Vec<ContentChunkInput> = chunks
            .into_iter()
            .enumerate()
            .map(|(idx, text)| ContentChunkInput {
                doc_id: doc_id.clone(),
                chunk_index: idx as u32,
                source_type: "file".to_string(),
                title: String::new(),
                text,
                mtime_sec: now_sec,
            })
            .collect();

        let mut guard = self.content.write().unwrap_or_else(|e| e.into_inner());
        guard.index.remove_document(&doc_id);
        let before = guard.index.stats().chunk_count;
        let after = guard.index.upsert_chunks(inputs);
        let inserted = after.saturating_sub(before);
        if inserted > 0 {
            guard.doc_paths.insert(doc_id, path);
        } else {
            guard.doc_paths.remove(&doc_id);
        }
        inserted
    }

    fn content_search(&self, params: &ContentSearchParams) -> ContentSearchResult {
        let limit = params.limit.unwrap_or(20).clamp(1, 100);
        let mut query_terms: Vec<String> = Vec::new();
        for tok in tokenize_content(&params.query) {
            if !query_terms.contains(&tok) {
                query_terms.push(tok);
            }
        }

        let guard = self.content.read().unwrap_or_else(|e| e.into_inner());
        let stats = guard.index.stats();
        if query_terms.is_empty() || stats.chunk_count == 0 {
            return ContentSearchResult {
                items: Vec::new(),
                total_docs: stats.doc_count,
                total_chunks: stats.chunk_count,
                duration_ms: 0.0,
            };
        }

        let fetch_limit = if params.path_prefix.is_some() {
            stats.chunk_count.max(limit)
        } else {
            limit
        };
        let opts = ContentSearchOptions {
            limit: fetch_limit,
            source_type: None,
            dedupe_by_doc_id: false,
            prefix_match: true,
            snippet_max_chars: 180,
        };
        let outcome = guard.index.search(&params.query, &opts);

        let mut items = Vec::with_capacity(limit.min(outcome.items.len()));
        for hit in outcome.items {
            let path = guard
                .doc_paths
                .get(&hit.doc_id)
                .cloned()
                .unwrap_or_else(|| hit.doc_id.clone());
            if let Some(prefix) = params.path_prefix.as_deref()
                && !path.starts_with(prefix)
            {
                continue;
            }
            let snippet_lower = hit.snippet.to_lowercase();
            let mut matched_terms: Vec<String> = query_terms
                .iter()
                .filter(|term| snippet_lower.contains(term.as_str()))
                .cloned()
                .collect();
            if matched_terms.is_empty() {
                matched_terms = query_terms.clone();
            }
            items.push(ContentSearchMatch {
                doc_id: hit.doc_id,
                path,
                chunk_index: hit.chunk_index as usize,
                score: hit.score,
                snippet: hit.snippet,
                matched_terms,
            });
            if items.len() >= limit {
                break;
            }
        }

        ContentSearchResult {
            items,
            total_docs: outcome.total_docs,
            total_chunks: outcome.total_chunks,
            duration_ms: outcome.duration_ms,
        }
    }
}

fn composite_key(source: &str, id: &str) -> String {
    format!("{source}\0{id}")
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn delta_entries_to_raw(entries: &[DeltaEntry]) -> Vec<RawScannedEntry> {
    entries
        .iter()
        .map(|entry| RawScannedEntry {
            dir: entry.dir.clone(),
            name: entry.name.clone(),
            is_dir: entry.is_dir,
            mtime_sec: entry.mtime_sec.unwrap_or(0),
        })
        .collect()
}

fn to_scan_filter_config(options: Option<&ScanFilterOptions>) -> ScanFilterConfig {
    let Some(opt) = options else {
        return ScanFilterConfig::default();
    };
    ScanFilterConfig {
        exclude_names: opt.exclude_names.iter().map(|s| s.to_lowercase()).collect(),
        context_dependent_names: opt
            .context_dependent_names
            .iter()
            .map(|s| s.to_lowercase())
            .collect(),
        project_markers: opt
            .project_markers
            .iter()
            .map(|s| s.to_lowercase())
            .collect(),
        exclude_dir_suffixes: opt
            .exclude_dir_suffixes
            .iter()
            .map(|s| s.to_lowercase())
            .collect(),
        exclude_hidden: opt.exclude_hidden.unwrap_or(false),
        exclude_path_prefixes: opt.exclude_path_prefixes.clone(),
        allow_path_prefixes: opt.allow_path_prefixes.clone(),
        max_depth: opt.max_depth.unwrap_or(24) as usize,
        include_dirs: opt.include_dirs.unwrap_or(true),
        skip_linked_worktrees: opt.skip_linked_worktrees.unwrap_or(true),
        max_workers: opt.max_workers.map(|w| w as usize),
    }
}

fn convert_u32_ranges(ranges: Vec<Vec<u32>>) -> Vec<[usize; 2]> {
    ranges
        .into_iter()
        .filter_map(|span| {
            if span.len() >= 2 {
                Some([span[0] as usize, span[1] as usize])
            } else {
                None
            }
        })
        .collect()
}

fn validate_vector_slice(vec: &[f32]) -> Result<(), String> {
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
    Ok(())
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

#[derive(Default)]
struct NoveltyFilter {
    exclude_extensions: HashSet<String>,
    exclude_basenames: HashSet<String>,
    exclude_segments: HashSet<String>,
    require_extension: bool,
    exclude_dotfiles: bool,
}

impl NoveltyFilter {
    fn from_options(options: Option<&ReconcileOptions>) -> Self {
        let Some(opt) = options else {
            return Self::default();
        };
        Self {
            exclude_extensions: opt
                .novelty_exclude_extensions
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            exclude_basenames: opt
                .novelty_exclude_basenames
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            exclude_segments: opt
                .novelty_exclude_segments
                .iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            require_extension: opt.novelty_require_extension.unwrap_or(false),
            exclude_dotfiles: opt.novelty_exclude_dotfiles.unwrap_or(false),
        }
    }

    fn is_eligible(&self, dir: &str, name: &str) -> bool {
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn native_backend_file_index_snapshot_wal_verify_and_reconcile() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("workspace");
        let comp = root.join("components");
        fs::create_dir_all(&comp).unwrap();
        let button_path = comp.join("ReactButton.tsx");
        let guide_path = comp.join("ArchitectureGuide.md");
        fs::write(&button_path, "export const ReactButton = () => null").unwrap();
        fs::write(&guide_path, "# Architecture").unwrap();

        let backend = NativeFileIndexBackend::new();
        assert_eq!(backend.backend_name(), "native-file-index");

        let indexed = backend
            .file_index_roots(&[root.to_string_lossy().into_owned()], None)
            .unwrap();
        assert_eq!(indexed.file_count, 2);
        assert_eq!(indexed.backend, "native-file-index");

        // Multi-token + extension filter + lock-free verifyExists
        let search = backend.file_search(&FileSearchParams {
            query: "react button".into(),
            limit: Some(10),
            extensions: Some(vec!["tsx".into()]),
            type_filter: Some("file".into()),
            verify_exists: Some(true),
        });
        assert_eq!(search.items.len(), 1);
        assert_eq!(search.items[0].name, "ReactButton.tsx");
        assert!(search.items[0].verified);
        assert!(search.items[0].size.unwrap_or(0) > 0);
        assert!(search.stale_paths.is_empty());

        // Save real TUFFIDX4 checksummed snapshot + append TWL1 Delta WAL + reload
        let snap_path = dir.path().join("arena.snap");
        let snap_str = snap_path.to_string_lossy().into_owned();
        let saved = backend.file_save_snapshot(&snap_str).unwrap();
        assert!(saved.bytes_written > 44);
        assert_ne!(saved.checksum, 0);
        let raw_snap = fs::read(&snap_path).unwrap();
        assert_eq!(&raw_snap[0..8], b"TUFFIDX4");

        let delta_stats = backend
            .file_apply_delta(
                &[DeltaEntry {
                    dir: comp.to_string_lossy().into_owned(),
                    name: "DeltaLive.rs".into(),
                    is_dir: false,
                    mtime_sec: Some(1_750_000_000),
                }],
                &[],
                &[],
                Some(&snap_str),
            )
            .unwrap();
        assert_eq!(delta_stats.wal_pending_ops, 1);
        assert!(delta_stats.wal_bytes > 0);

        let restored = NativeFileIndexBackend::new();
        let loaded = restored.file_load_snapshot(&snap_str).unwrap();
        assert!(loaded.file_count >= 3);
        assert_eq!(loaded.wal_pending_ops, 1);

        // Stale synthetic file must be flagged on verifyExists=true
        let stale_check = restored.file_search(&FileSearchParams {
            query: "DeltaLive".into(),
            limit: Some(5),
            extensions: None,
            type_filter: None,
            verify_exists: Some(true),
        });
        assert!(stale_check.items.is_empty());
        assert_eq!(stale_check.stale_paths.len(), 1);

        // Reconcile subtrees picks up new disk file and prunes synthetic stale entry
        fs::write(comp.join("ReconciledFile.ts"), "export const ok = true").unwrap();
        let reconciled = restored
            .file_reconcile_subtrees(&[comp.to_string_lossy().into_owned()], &[], &[], &[], None)
            .unwrap();
        assert!(reconciled.scanned_count >= 3);
        assert!(reconciled.mutated_count >= 1);
    }

    #[test]
    fn native_backend_catalog_vector_and_content_engines_end_to_end() {
        let backend = NativeFileIndexBackend::new();

        // 1. UnifiedCatalog with pins, aliases, pinyin, and category filter
        let up = backend.catalog_upsert(vec![
            CatalogItemInput {
                id: "app-vscode".into(),
                source: "apps".into(),
                title: "Visual Studio Code".into(),
                subtitle: Some("/Applications/Visual Studio Code.app".into()),
                aliases: vec!["code".into()],
                keywords: vec!["editor".into()],
                category: Some("dev".into()),
                pinned: false,
                usage_count: 15,
                last_used_ms: None,
                completion_boost: Some(20.0),
                payload: Some(serde_json::json!({ "bundleId": "com.microsoft.VSCode" })),
            },
            CatalogItemInput {
                id: "ql-vsc".into(),
                source: "quicklinks".into(),
                title: "VSC Reference".into(),
                subtitle: None,
                aliases: vec![],
                keywords: vec![],
                category: Some("docs".into()),
                pinned: true,
                usage_count: 1,
                last_used_ms: None,
                completion_boost: None,
                payload: None,
            },
            CatalogItemInput {
                id: "app-wechat".into(),
                source: "apps".into(),
                title: "微信".into(),
                subtitle: None,
                aliases: vec![],
                keywords: vec![],
                category: Some("chat".into()),
                pinned: false,
                usage_count: 5,
                last_used_ms: None,
                completion_boost: None,
                payload: None,
            },
        ]);
        assert_eq!(up.total_items, 3);

        let cat = backend.catalog_search(&CatalogSearchParams {
            query: "vsc".into(),
            limit: Some(5),
            sources: None,
            category: None,
        });
        let ids: Vec<&str> = cat.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["ql-vsc", "app-vscode"]);
        assert_eq!(
            cat.items[1].payload,
            Some(serde_json::json!({ "bundleId": "com.microsoft.VSCode" }))
        );

        let pinyin = backend.catalog_search(&CatalogSearchParams {
            query: "wx".into(),
            limit: Some(5),
            sources: None,
            category: None,
        });
        assert_eq!(
            pinyin.items.first().map(|i| i.id.as_str()),
            Some("app-wechat")
        );

        let cat_filtered = backend.catalog_search(&CatalogSearchParams {
            query: "vsc".into(),
            limit: Some(5),
            sources: None,
            category: Some("dev".into()),
        });
        assert_eq!(cat_filtered.items.len(), 1);
        assert_eq!(cat_filtered.items[0].id, "app-vscode");

        // 2. 768-dim NEON SIMD VectorStore
        let dim = 768usize;
        let make_vec = |hot: usize| {
            let mut v = vec![0.01f32; dim];
            v[hot] = 1.0;
            v
        };
        let v_up = backend
            .vector_upsert(vec![
                VectorUpsertItem {
                    id: "v1".into(),
                    source: "files".into(),
                    vector: make_vec(10),
                    metadata: Some(serde_json::json!({ "tag": "alpha" })),
                },
                VectorUpsertItem {
                    id: "v2".into(),
                    source: "notes".into(),
                    vector: make_vec(20),
                    metadata: Some(serde_json::json!({ "tag": "beta" })),
                },
            ])
            .unwrap();
        assert_eq!(v_up.dimension, 768);
        assert_eq!(v_up.total_vectors, 2);

        let v_res = backend
            .vector_search(&VectorSearchParams {
                vector: make_vec(20),
                limit: Some(2),
                min_score: Some(0.5),
                sources: Some(vec!["files".into(), "notes".into()]),
            })
            .unwrap();
        assert_eq!(v_res.items[0].id, "v2");
        assert!(v_res.items[0].score > 0.99);
        assert_eq!(
            v_res.items[0].metadata,
            Some(serde_json::json!({ "tag": "beta" }))
        );

        let v_rm = backend.vector_remove(&VectorRemoveParams {
            ids: vec!["v1".into()],
            source: Some("files".into()),
            id_prefix: None,
        });
        assert_eq!(v_rm.total_vectors, 1);

        // 3. BM25 ContentIndex (English camelCase + CJK + path prefix filter)
        let chunks_a = backend.content_replace_document(
            "doc-1".into(),
            "/docs/arch.md".into(),
            vec![
                "TuffHelper runs out-of-process with UnixDomainSockets.".into(),
                "支持中文全文检索与架构设计文档。".into(),
            ],
        );
        assert_eq!(chunks_a, 2);

        let en = backend.content_search(&ContentSearchParams {
            query: "domain sockets".into(),
            limit: Some(5),
            path_prefix: Some("/docs/".into()),
        });
        assert_eq!(en.items.len(), 1);
        assert_eq!(en.items[0].path, "/docs/arch.md");
        assert_eq!(en.items[0].chunk_index, 0);

        let zh = backend.content_search(&ContentSearchParams {
            query: "全文检索".into(),
            limit: Some(5),
            path_prefix: None,
        });
        assert_eq!(zh.items.len(), 1);
        assert_eq!(zh.items[0].chunk_index, 1);
    }

    #[test]
    fn full_scan_replays_concurrent_delta_and_reconcile_persists_wal_honestly() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("workspace");
        for d in 0..25 {
            let sub = root.join(format!("dir_{d}"));
            fs::create_dir_all(&sub).unwrap();
            for i in 0..40 {
                fs::write(sub.join(format!("seed_{i}.txt")), "seed").unwrap();
            }
        }
        let backend = std::sync::Arc::new(NativeFileIndexBackend::new());
        let root_str = root.to_string_lossy().into_owned();

        // Simulate an in-flight scan by spawning a full scan and waiting until `in_flight_scan`
        // is armed before committing a concurrent delta for a synthetic path not on disk.
        let b_scan = std::sync::Arc::clone(&backend);
        let root_clone = root_str.clone();
        let scan_thread = std::thread::spawn(move || {
            b_scan.file_index_roots(&[root_clone], None).unwrap();
        });
        let spin_start = Instant::now();
        while backend
            .in_flight_scan
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_none()
            && spin_start.elapsed() < std::time::Duration::from_secs(2)
        {
            std::thread::yield_now();
        }
        let synthetic_delta = DeltaEntry {
            dir: root_str.clone(),
            name: "concurrent_live_delta.rs".into(),
            is_dir: false,
            mtime_sec: Some(1_750_000_999),
        };
        backend
            .file_apply_delta(&[synthetic_delta], &[], &[], None)
            .unwrap();
        scan_thread.join().unwrap();

        let found = backend.file_search(&FileSearchParams {
            query: "concurrent_live_delta.rs".into(),
            limit: Some(5),
            extensions: None,
            type_filter: None,
            verify_exists: Some(false),
        });
        assert_eq!(
            found.items.len(),
            1,
            "concurrent delta committed during full scan must survive scan commit"
        );

        // Verify reconcile_subtrees WAL persistence succeeds on valid path and reports persisted=false on unwritable path.
        let snap = dir.path().join("reconcile.tuffidx4");
        backend.file_save_snapshot(&snap.to_string_lossy()).unwrap();
        fs::write(root.join("new_reconcile_file.md"), "hello").unwrap();
        let ok_rec = backend
            .file_reconcile_subtrees(
                std::slice::from_ref(&root_str),
                &[],
                &[],
                &[],
                Some(&ReconcileOptions {
                    wal_snapshot_path: Some(snap.to_string_lossy().into_owned()),
                    ..Default::default()
                }),
            )
            .unwrap();
        assert!(ok_rec.wal_appended);
        assert!(ok_rec.persisted);
        assert!(ok_rec.persist_error.is_none());

        // Reload snapshot into fresh backend and confirm WAL-reconciled file survived restart.
        let reloaded = NativeFileIndexBackend::new();
        reloaded
            .file_load_snapshot(&snap.to_string_lossy())
            .unwrap();
        let after_restart = reloaded.file_search(&FileSearchParams {
            query: "new_reconcile_file.md".into(),
            limit: Some(5),
            extensions: None,
            type_filter: None,
            verify_exists: Some(false),
        });
        assert_eq!(after_restart.items.len(), 1);

        // Unwritable snapshot path (parent is a regular file, not a directory) must report persisted=false honestly.
        let blocking_file = dir.path().join("blocking-regular-file");
        fs::write(&blocking_file, "not a dir").unwrap();
        fs::write(root.join("fail_persist.md"), "world").unwrap();
        let bad_rec = backend
            .file_reconcile_subtrees(
                &[root_str],
                &[],
                &[],
                &[],
                Some(&ReconcileOptions {
                    wal_snapshot_path: Some(
                        blocking_file
                            .join("snap.bin")
                            .to_string_lossy()
                            .into_owned(),
                    ),
                    ..Default::default()
                }),
            )
            .unwrap();
        assert!(!bad_rec.wal_appended);
        assert!(!bad_rec.persisted);
        assert!(bad_rec.persist_error.is_some());
    }
}
