pub mod arena;
pub mod catalog;
pub mod cjk_pinyin;
pub mod cjk_pinyin_table;
pub mod content_index;
pub mod darwin_app;
pub mod darwin_spotlight;
pub mod fsevents;
pub mod fzf;
#[cfg(feature = "napi-bindings")]
pub mod napi_types;
pub mod scanner;
mod scanner_io;
pub mod scorer;
mod search_pool;
pub mod snapshot;
pub mod snapshot_v4;
pub mod string_pool;
pub mod top_k;
pub mod unified_search;
pub mod vector_store;

#[cfg(test)]
mod sla_benchmarks;

#[cfg(all(target_os = "macos", feature = "linkedit-align-pad"))]
unsafe extern "C" {
    static kCFCoreFoundationVersionString: [u8; 1];
}

/// Preserves an external data relocation into CoreFoundation when `linkedit-align-pad` is enabled
/// to work around Apple `ld` LINKEDIT string-pool alignment issues (matching `native-screenshot`).
#[inline(never)]
pub fn touch_linkedit_align_pad() -> u8 {
    #[cfg(all(target_os = "macos", feature = "linkedit-align-pad"))]
    {
        // SAFETY: Process-lifetime CoreFoundation symbol; volatile read prevents DCE.
        unsafe {
            std::ptr::read_volatile(std::ptr::addr_of!(kCFCoreFoundationVersionString).cast())
        }
    }
    #[cfg(not(all(target_os = "macos", feature = "linkedit-align-pad")))]
    {
        1
    }
}

#[cfg(feature = "napi-bindings")]
mod napi_exports {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, RwLock};

    use napi::Either;
    use napi::bindgen_prelude::{AsyncTask, Float32Array, Function};
    use napi::{Env, Error, Result, Status};
    use napi_derive::napi;

    use crate::arena::ArenaState;
    use crate::catalog::UnifiedCatalog;
    use crate::content_index::ContentIndex;
    use crate::darwin_app::get_frontmost_application;
    use crate::fsevents::{NativeStreamHandle, get_volume_checkpoint};
    use crate::napi_types::{
        ActiveSearchMap, ArenaAppendWalTask, ArenaApplyDeltaTask, ArenaCompactSnapshotTask,
        ArenaCompactTask, ArenaIndexTask, ArenaLoadMmapSnapshotTask, ArenaLoadSnapshotTask,
        ArenaReconcileSubtreesTask, ArenaSaveSnapshotTask, ArenaSearchTask, BulkScanTask,
        CatalogSearchTask, ContentSearchTask, FileIndexCapabilities, FsEventsOverflowCounters,
        JsArenaIndexStats, JsArenaReconcileOptions, JsCatalogItemInput, JsCatalogSearchOptions,
        JsCatalogSearchResult, JsCatalogStats, JsContentChunkInput, JsContentIndexStats,
        JsContentSearchOptions, JsContentSearchResult, JsDeltaEntry, JsFrontmostAppInfo,
        JsFsEventItem, JsFsEventsCheckpoint, JsFsEventsOverflowStats, JsFsEventsStartOptions,
        JsFsEventsStartResult, JsMmapLoadOptions, JsScanFilterOptions, JsSearchOptions,
        JsSnapshotSaveOptions, JsUnifiedArenaStats, JsUnifiedItemInput, JsUnifiedSearchOptions,
        JsUnifiedSearchResult, JsVectorEntryInput, JsVectorSearchOptions, JsVectorSearchResult,
        JsVectorStats, JsWalCompactOptions, JsWalStats, NoveltyEligibilityFilter, SharedArena,
        SpotlightQueryTask, UnifiedClearProviderTask, UnifiedRemoveProviderTask,
        UnifiedReplaceProviderTask, UnifiedSearchTask, UnifiedUpsertProviderTask,
        VectorCompactTask, VectorLoadSnapshotTask, VectorRemoveBatchTask, VectorRemoveBySourceTask,
        VectorSaveSnapshotTask, VectorSearchTask, VectorUpsertBatchTask, apply_arena_delta_cow,
        arena_snapshot, arena_swap, delta_to_raw, either_vec_to_f32, js_f64_to_u64_bits,
        snapshot_save_uses_v4_mmap, start_fsevents_watcher, stats_from_arena,
        stats_from_arena_with_load_info, stop_fsevents_watcher, to_catalog_input,
        to_catalog_search_options, to_content_chunk_input, to_content_search_options,
        to_js_catalog_result, to_js_catalog_stats, to_js_checkpoint, to_js_content_result,
        to_js_content_stats, to_js_frontmost_app, to_js_unified_result, to_js_unified_stats,
        to_js_vector_result, to_js_vector_stats, to_js_wal_stats, to_mmap_load_options,
        to_scan_config, to_search_options, to_unified_item_input, to_unified_search_options,
        to_vector_input, to_vector_search_options,
    };
    use crate::scanner_io::scanner_backend_name;
    use crate::snapshot::{
        append_delta_wal, commit_snapshot_bytes, encode_snapshot_bytes, get_wal_stats,
        load_snapshot_mmap_standalone, load_snapshot_standalone, write_atomic_durable,
    };
    use crate::snapshot_v4::encode_snapshot_v4_bytes;
    use crate::unified_search::SharedUnifiedSearchEngine;
    use crate::vector_store::VectorStore;

    #[napi]
    pub struct NativeCancelToken {
        flag: Arc<AtomicBool>,
    }

    impl Default for NativeCancelToken {
        fn default() -> Self {
            Self::new()
        }
    }

    impl NativeCancelToken {
        pub(crate) fn shared_flag(&self) -> Arc<AtomicBool> {
            Arc::clone(&self.flag)
        }
    }

    #[napi]
    impl NativeCancelToken {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                flag: Arc::new(AtomicBool::new(false)),
            }
        }

        #[napi]
        pub fn cancel(&self) {
            self.flag.store(true, Ordering::Release);
        }

        #[napi]
        pub fn is_cancelled(&self) -> bool {
            self.flag.load(Ordering::Acquire)
        }

        #[napi]
        pub fn reset(&self) {
            self.flag.store(false, Ordering::Release);
        }
    }

    #[napi]
    pub fn get_file_index_capabilities() -> FileIndexCapabilities {
        let _ = crate::touch_linkedit_align_pad();
        let is_mac = cfg!(target_os = "macos");
        FileIndexCapabilities {
            supported: true,
            platform: std::env::consts::OS.to_string(),
            // Rust multi-threaded bulk scanner runs on all platforms
            // (`getattrlistbulk` on macOS, `FindFirstFileExW` on Windows, parallel `readdir` on Linux).
            has_bulk_scanner: true,
            has_native_fsevents: is_mac,
            has_native_spotlight: is_mac,
            has_native_frontmost_app: is_mac,
            has_delta_wal: true,
            has_unified_catalog: true,
            has_vector_store: true,
            has_vector_index: true,
            has_content_index: true,
            has_mmap_snapshot: true,
            has_unified_search_arena: true,
            scanner_backend: scanner_backend_name().to_string(),
        }
    }

    #[napi]
    pub fn get_frontmost_application_darwin() -> Option<JsFrontmostAppInfo> {
        get_frontmost_application().map(to_js_frontmost_app)
    }

    #[napi]
    pub fn query_spotlight_native(
        query: String,
        roots: Vec<String>,
        limit: Option<u32>,
        timeout_ms: Option<u32>,
    ) -> AsyncTask<SpotlightQueryTask> {
        AsyncTask::new(SpotlightQueryTask {
            query,
            roots,
            limit: limit.unwrap_or(150).min(500) as usize,
            timeout_ms: timeout_ms.unwrap_or(500) as u64,
        })
    }

    #[napi]
    pub fn scan_directory_bulk(
        roots: Vec<String>,
        options: Option<JsScanFilterOptions>,
    ) -> AsyncTask<BulkScanTask> {
        AsyncTask::new(BulkScanTask {
            roots,
            config: to_scan_config(options),
        })
    }

    #[napi]
    pub fn get_fsevents_volume_checkpoint(root_path: String) -> JsFsEventsCheckpoint {
        to_js_checkpoint(get_volume_checkpoint(&root_path))
    }

    #[napi]
    pub struct NativeFileArena {
        state: SharedArena,
        write_lock: Arc<Mutex<()>>,
        wal_io_lock: Arc<Mutex<()>>,
        active_searches: ActiveSearchMap,
    }

    impl Default for NativeFileArena {
        fn default() -> Self {
            Self::new()
        }
    }

    #[napi]
    impl NativeFileArena {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                state: Arc::new(RwLock::new(Arc::new(ArenaState::new()))),
                write_lock: Arc::new(Mutex::new(())),
                wal_io_lock: Arc::new(Mutex::new(())),
                active_searches: Arc::new(Mutex::new(HashMap::new())),
            }
        }

        #[napi]
        pub fn index_roots(
            &self,
            roots: Vec<String>,
            options: Option<JsScanFilterOptions>,
        ) -> AsyncTask<ArenaIndexTask> {
            AsyncTask::new(ArenaIndexTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                roots,
                config: to_scan_config(options),
            })
        }

        #[napi]
        pub fn replace_entries(
            &self,
            entries: Vec<JsDeltaEntry>,
            scan_ms: Option<f64>,
        ) -> Result<JsArenaIndexStats> {
            let total_name_bytes: usize = entries.iter().map(|e| e.name.len()).sum();
            let mut built = ArenaState::with_exact_capacity(entries.len(), total_name_bytes, 64);
            built.last_scan_ms = scan_ms.unwrap_or(0.0);
            for e in entries {
                if e.size.is_some() || e.ctime_sec.is_some() {
                    built.upsert_with_meta(
                        &e.dir,
                        &e.name,
                        e.is_dir,
                        e.mtime_sec.unwrap_or(0),
                        e.size.unwrap_or(0.0).max(0.0) as u64,
                        e.ctime_sec.unwrap_or(0),
                        true,
                    );
                } else {
                    built.upsert(&e.dir, &e.name, e.is_dir, e.mtime_sec.unwrap_or(0));
                }
            }
            built.shrink_to_fit();
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
            let installed = arena_swap(&self.state, built)?;
            Ok(stats_from_arena(&installed, "memory"))
        }

        #[napi]
        pub fn apply_delta(
            &self,
            upserts: Vec<JsDeltaEntry>,
            removed_paths: Vec<String>,
            removed_prefixes: Vec<String>,
        ) -> Result<JsArenaIndexStats> {
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            apply_arena_delta_cow(
                &self.state,
                &self.write_lock,
                upserts,
                removed_paths,
                removed_prefixes,
            )
        }

        #[napi]
        pub fn apply_delta_async(
            &self,
            upserts: Vec<JsDeltaEntry>,
            removed_paths: Vec<String>,
            removed_prefixes: Vec<String>,
        ) -> AsyncTask<ArenaApplyDeltaTask> {
            AsyncTask::new(ArenaApplyDeltaTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                upserts,
                removed_paths,
                removed_prefixes,
            })
        }

        #[napi]
        pub fn compact_if_needed_async(&self) -> AsyncTask<ArenaCompactTask> {
            AsyncTask::new(ArenaCompactTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
            })
        }

        #[napi]
        pub fn reconcile_subtrees(
            &self,
            dirs: Vec<String>,
            extra_upserts: Vec<JsDeltaEntry>,
            removed_paths: Vec<String>,
            removed_prefixes: Vec<String>,
            options: Option<JsArenaReconcileOptions>,
        ) -> AsyncTask<ArenaReconcileSubtreesTask> {
            let (
                scan_options,
                recent_mtime_cutoff_sec,
                settle_mtime_cutoff_sec,
                recent_file_cap,
                novelty_filter,
                wal_snapshot_path,
            ) = match options {
                Some(opt) => (
                    opt.scan_options,
                    opt.recent_mtime_cutoff_sec,
                    opt.settle_mtime_cutoff_sec,
                    opt.recent_file_cap.unwrap_or(16).min(64) as usize,
                    NoveltyEligibilityFilter::from_options(
                        opt.novelty_exclude_extensions,
                        opt.novelty_exclude_basenames,
                        opt.novelty_exclude_segments,
                        opt.novelty_require_extension,
                        opt.novelty_exclude_dotfiles,
                    ),
                    opt.wal_snapshot_path.map(PathBuf::from),
                ),
                None => (
                    None,
                    None,
                    None,
                    0,
                    NoveltyEligibilityFilter::default(),
                    None,
                ),
            };
            let mut config = to_scan_config(scan_options);
            if config.max_workers.is_none() {
                config.max_workers = Some(2);
            }
            AsyncTask::new(ArenaReconcileSubtreesTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                dirs,
                extra_upserts,
                removed_paths,
                removed_prefixes,
                config,
                recent_mtime_cutoff_sec,
                settle_mtime_cutoff_sec,
                recent_file_cap,
                novelty_filter,
                wal_snapshot_path,
            })
        }

        #[napi]
        pub fn has_path(&self, full_path: String) -> Result<bool> {
            let snap = arena_snapshot(&self.state)?;
            Ok(snap.has_full_path(&full_path))
        }

        #[napi]
        pub fn search(
            &self,
            query: String,
            options: Option<JsSearchOptions>,
            cancel_token: Option<&NativeCancelToken>,
        ) -> AsyncTask<ArenaSearchTask> {
            let search_id = options
                .as_ref()
                .and_then(|o| o.search_id)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v as u64);
            let cancel = match (cancel_token, search_id) {
                (Some(tok), _) => Some(tok.shared_flag()),
                (None, Some(_)) => Some(Arc::new(AtomicBool::new(false))),
                (None, None) => None,
            };
            let active_searches = if let (Some(id), Some(flag)) = (search_id, cancel.as_ref()) {
                if let Ok(mut guard) = self.active_searches.lock()
                    && let Some(prev) = guard.insert(id, Arc::clone(flag))
                    && !Arc::ptr_eq(&prev, flag)
                {
                    prev.store(true, Ordering::Release);
                }
                Some(Arc::clone(&self.active_searches))
            } else {
                None
            };
            AsyncTask::new(ArenaSearchTask {
                state: Arc::clone(&self.state),
                query,
                options: to_search_options(options),
                cancel,
                search_id,
                active_searches,
            })
        }

        #[napi]
        pub fn cancel_search(&self, search_id: f64) -> bool {
            if !search_id.is_finite() || search_id < 0.0 {
                return false;
            }
            let id = search_id as u64;
            if let Ok(mut guard) = self.active_searches.lock()
                && let Some(flag) = guard.remove(&id)
            {
                flag.store(true, Ordering::Release);
                return true;
            }
            false
        }

        #[napi]
        pub fn cancel_all_searches(&self) -> u32 {
            if let Ok(mut guard) = self.active_searches.lock() {
                let count = guard.len() as u32;
                for (_, flag) in guard.drain() {
                    flag.store(true, Ordering::Release);
                }
                return count;
            }
            0
        }

        #[napi]
        pub fn save_snapshot(
            &self,
            snapshot_path: String,
            options: Option<JsSnapshotSaveOptions>,
        ) -> Result<u32> {
            let use_v4_mmap = snapshot_save_uses_v4_mmap(&options);
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let snap = arena_snapshot(&self.state)?;
            let encoded = if use_v4_mmap {
                encode_snapshot_v4_bytes(&snap)
                    .map_err(|e| Error::new(Status::GenericFailure, e))?
            } else {
                encode_snapshot_bytes(&snap)
            };
            drop(snap);
            let bytes = commit_snapshot_bytes(&encoded, &PathBuf::from(snapshot_path))
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(bytes as u32)
        }

        #[napi]
        pub fn save_snapshot_async(
            &self,
            snapshot_path: String,
            options: Option<JsSnapshotSaveOptions>,
        ) -> AsyncTask<ArenaSaveSnapshotTask> {
            let use_v4_mmap = snapshot_save_uses_v4_mmap(&options);
            AsyncTask::new(ArenaSaveSnapshotTask {
                state: Arc::clone(&self.state),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
                use_v4_mmap,
            })
        }

        #[napi]
        pub fn save_snapshot_v4(&self, snapshot_path: String) -> Result<u32> {
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let snap = arena_snapshot(&self.state)?;
            let encoded = encode_snapshot_v4_bytes(&snap)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            drop(snap);
            let bytes = commit_snapshot_bytes(&encoded, &PathBuf::from(snapshot_path))
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(bytes as u32)
        }

        #[napi]
        pub fn save_snapshot_v4_async(
            &self,
            snapshot_path: String,
        ) -> AsyncTask<ArenaSaveSnapshotTask> {
            AsyncTask::new(ArenaSaveSnapshotTask {
                state: Arc::clone(&self.state),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
                use_v4_mmap: true,
            })
        }

        #[napi]
        pub fn load_snapshot(&self, snapshot_path: String) -> Result<JsArenaIndexStats> {
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let (loaded, info) = load_snapshot_standalone(&PathBuf::from(snapshot_path))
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

        #[napi]
        pub fn load_snapshot_async(
            &self,
            snapshot_path: String,
        ) -> AsyncTask<ArenaLoadSnapshotTask> {
            AsyncTask::new(ArenaLoadSnapshotTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
            })
        }

        #[napi]
        pub fn load_snapshot_mmap(
            &self,
            snapshot_path: String,
            options: Option<JsMmapLoadOptions>,
        ) -> Result<JsArenaIndexStats> {
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let (loaded, info) = load_snapshot_mmap_standalone(
                &PathBuf::from(snapshot_path),
                to_mmap_load_options(options),
            )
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

        #[napi]
        pub fn load_snapshot_mmap_async(
            &self,
            snapshot_path: String,
            options: Option<JsMmapLoadOptions>,
        ) -> AsyncTask<ArenaLoadMmapSnapshotTask> {
            AsyncTask::new(ArenaLoadMmapSnapshotTask {
                state: Arc::clone(&self.state),
                write_lock: Arc::clone(&self.write_lock),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
                options: to_mmap_load_options(options),
            })
        }

        #[napi]
        pub fn append_delta_wal(
            &self,
            snapshot_path: String,
            upserts: Vec<JsDeltaEntry>,
            removed_paths: Vec<String>,
            removed_prefixes: Vec<String>,
        ) -> AsyncTask<ArenaAppendWalTask> {
            AsyncTask::new(ArenaAppendWalTask {
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
                upserts,
                removed_paths,
                removed_prefixes,
            })
        }

        #[napi]
        pub fn append_delta_wal_sync(
            &self,
            snapshot_path: String,
            upserts: Vec<JsDeltaEntry>,
            removed_paths: Vec<String>,
            removed_prefixes: Vec<String>,
        ) -> Result<JsWalStats> {
            let raw = delta_to_raw(upserts);
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let stats = append_delta_wal(
                &PathBuf::from(snapshot_path),
                &raw,
                &removed_paths,
                &removed_prefixes,
            )
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_wal_stats(stats))
        }

        #[napi]
        pub fn compact_snapshot_if_needed(
            &self,
            snapshot_path: String,
            options: Option<JsWalCompactOptions>,
        ) -> AsyncTask<ArenaCompactSnapshotTask> {
            let (max_wal_bytes, max_wal_frames, force) = match options {
                Some(opt) => (
                    opt.max_wal_bytes.map(|v| v.max(0.0) as u64),
                    opt.max_wal_frames,
                    opt.force.unwrap_or(false),
                ),
                None => (None, None, false),
            };
            AsyncTask::new(ArenaCompactSnapshotTask {
                state: Arc::clone(&self.state),
                wal_io_lock: Arc::clone(&self.wal_io_lock),
                snapshot_path: PathBuf::from(snapshot_path),
                max_wal_bytes,
                max_wal_frames,
                force,
            })
        }

        #[napi]
        pub fn get_wal_stats(
            &self,
            snapshot_path: String,
            options: Option<JsWalCompactOptions>,
        ) -> Result<JsWalStats> {
            let max_wal_bytes = options
                .as_ref()
                .and_then(|o| o.max_wal_bytes)
                .map(|v| v.max(0.0) as u64);
            let max_wal_frames = options.as_ref().and_then(|o| o.max_wal_frames);
            let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
            let stats = get_wal_stats(&PathBuf::from(snapshot_path), max_wal_bytes, max_wal_frames)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_wal_stats(stats))
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsArenaIndexStats> {
            let snap = arena_snapshot(&self.state)?;
            let backend = if snap.is_mmap_backed() {
                if snap.overlay_active_count() > 0 || snap.tombstones > 0 {
                    "mmap-overlay"
                } else {
                    "mmap"
                }
            } else {
                "memory"
            };
            Ok(stats_from_arena(&snap, backend))
        }
    }

    #[napi]
    pub struct NativeFsEventsWatcher {
        handle: Arc<Mutex<Option<NativeStreamHandle>>>,
        overflow: Arc<FsEventsOverflowCounters>,
        cleanup_registered: AtomicBool,
    }

    impl Default for NativeFsEventsWatcher {
        fn default() -> Self {
            Self::new()
        }
    }

    impl Drop for NativeFsEventsWatcher {
        fn drop(&mut self) {
            let _ = stop_fsevents_watcher(&self.handle);
        }
    }

    #[napi]
    impl NativeFsEventsWatcher {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                handle: Arc::new(Mutex::new(None)),
                overflow: Arc::new(FsEventsOverflowCounters::default()),
                cleanup_registered: AtomicBool::new(false),
            }
        }

        #[napi]
        pub fn start(
            &self,
            env: Env,
            options: JsFsEventsStartOptions,
            on_events: Function<'_, Vec<JsFsEventItem>, ()>,
        ) -> Result<JsFsEventsStartResult> {
            start_fsevents_watcher(
                env,
                &self.handle,
                &self.overflow,
                &self.cleanup_registered,
                options,
                on_events,
            )
        }

        #[napi]
        pub fn stop(&self) -> Result<()> {
            stop_fsevents_watcher(&self.handle)
        }

        #[napi]
        pub fn is_running(&self) -> Result<bool> {
            let guard = self
                .handle
                .lock()
                .map_err(|_| Error::new(Status::GenericFailure, "Watcher lock poisoned"))?;
            Ok(guard.is_some())
        }

        #[napi]
        pub fn get_dropped_event_count(&self) -> f64 {
            self.overflow.dropped_events.load(Ordering::Relaxed) as f64
        }

        #[napi]
        pub fn take_dropped_event_count(&self) -> f64 {
            self.overflow.dropped_events.swap(0, Ordering::AcqRel) as f64
        }

        #[napi]
        pub fn get_overflow_stats(&self) -> JsFsEventsOverflowStats {
            JsFsEventsOverflowStats {
                dropped_events: self.overflow.dropped_events.load(Ordering::Relaxed) as f64,
                dropped_batches: self.overflow.dropped_batches.load(Ordering::Relaxed) as f64,
            }
        }
    }

    #[napi]
    pub struct NativeUnifiedCatalog {
        state: Arc<RwLock<UnifiedCatalog>>,
    }

    impl Default for NativeUnifiedCatalog {
        fn default() -> Self {
            Self::new()
        }
    }

    #[napi]
    impl NativeUnifiedCatalog {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                state: Arc::new(RwLock::new(UnifiedCatalog::new())),
            }
        }

        #[napi]
        pub fn upsert_items(&self, items: Vec<JsCatalogItemInput>) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            let count = guard.upsert_items(items.into_iter().map(to_catalog_input).collect());
            Ok(count as u32)
        }

        #[napi]
        pub fn replace_source(
            &self,
            source: String,
            items: Vec<JsCatalogItemInput>,
        ) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            let count =
                guard.replace_source(&source, items.into_iter().map(to_catalog_input).collect());
            Ok(count as u32)
        }

        #[napi]
        pub fn remove_items(&self, ids: Vec<String>) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            Ok(guard.remove_items(&ids) as u32)
        }

        #[napi]
        pub fn clear_source(&self, source: String) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            Ok(guard.clear_source(&source) as u32)
        }

        #[napi]
        pub fn clear(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            guard.clear();
            Ok(())
        }

        #[napi]
        pub fn set_pinned(&self, id: String, pinned: bool) -> Result<bool> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            Ok(guard.set_pinned(&id, pinned))
        }

        #[napi]
        pub fn update_usage(
            &self,
            id: String,
            usage_count: u32,
            last_used_ms: f64,
            frecency: Option<f64>,
        ) -> Result<bool> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            Ok(guard.update_usage(&id, usage_count, last_used_ms, frecency))
        }

        #[napi]
        pub fn record_completion(&self, prefix: String, id: String, weight: f64) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            guard.record_completion(&prefix, &id, weight);
            Ok(())
        }

        #[napi]
        pub fn clear_completions(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            guard.clear_completions();
            Ok(())
        }

        #[napi]
        pub fn search(
            &self,
            query: String,
            options: Option<JsCatalogSearchOptions>,
        ) -> Result<JsCatalogSearchResult> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            let opts = to_catalog_search_options(options);
            Ok(to_js_catalog_result(guard.search(&query, &opts)))
        }

        #[napi]
        pub fn search_async(
            &self,
            query: String,
            options: Option<JsCatalogSearchOptions>,
        ) -> AsyncTask<CatalogSearchTask> {
            AsyncTask::new(CatalogSearchTask {
                state: Arc::clone(&self.state),
                query,
                options: to_catalog_search_options(options),
            })
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsCatalogStats> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "Catalog lock poisoned"))?;
            Ok(to_js_catalog_stats(guard.stats()))
        }
    }

    #[napi]
    pub struct NativeVectorStore {
        state: Arc<RwLock<VectorStore>>,
    }

    #[napi]
    impl NativeVectorStore {
        #[napi(constructor)]
        pub fn new(dims: Option<u32>) -> Self {
            Self {
                state: Arc::new(RwLock::new(VectorStore::new(dims.unwrap_or(768) as usize))),
            }
        }

        #[napi]
        pub fn upsert(&self, item: JsVectorEntryInput) -> Result<bool> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            guard
                .upsert(to_vector_input(item))
                .map_err(|e| Error::new(Status::GenericFailure, e))
        }

        #[napi]
        pub fn upsert_batch(&self, items: Vec<JsVectorEntryInput>) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            let count = guard
                .upsert_batch(items.into_iter().map(to_vector_input).collect())
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(count as u32)
        }

        #[napi]
        pub fn upsert_batch_async(
            &self,
            items: Vec<JsVectorEntryInput>,
        ) -> AsyncTask<VectorUpsertBatchTask> {
            AsyncTask::new(VectorUpsertBatchTask {
                state: Arc::clone(&self.state),
                entries: items.into_iter().map(to_vector_input).collect(),
            })
        }

        #[napi]
        pub fn remove_by_id(&self, id: String) -> Result<bool> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            Ok(guard.remove_by_id(&id))
        }

        #[napi]
        pub fn remove_batch(&self, ids: Vec<String>) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            Ok(guard.remove_batch(&ids) as u32)
        }

        #[napi]
        pub fn remove_batch_async(&self, ids: Vec<String>) -> AsyncTask<VectorRemoveBatchTask> {
            AsyncTask::new(VectorRemoveBatchTask {
                state: Arc::clone(&self.state),
                ids,
            })
        }

        #[napi]
        pub fn remove_by_source_id(&self, source_id: String) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            Ok(guard.remove_by_source_id(&source_id) as u32)
        }

        #[napi]
        pub fn clear(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            guard.clear();
            Ok(())
        }

        #[napi]
        pub fn compact(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            guard.compact();
            Ok(())
        }

        #[napi]
        pub fn search(
            &self,
            query_vector: Either<Float32Array, Vec<f64>>,
            options: Option<JsVectorSearchOptions>,
        ) -> Result<JsVectorSearchResult> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            let qv = either_vec_to_f32(query_vector);
            let (opts, bq_opts) = to_vector_search_options(options);
            let outcome = guard
                .search_with_bq_options(&qv, &opts, &bq_opts, None)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_vector_result(outcome))
        }

        #[napi]
        pub fn search_async(
            &self,
            query_vector: Either<Float32Array, Vec<f64>>,
            options: Option<JsVectorSearchOptions>,
            cancel_token: Option<&NativeCancelToken>,
        ) -> AsyncTask<VectorSearchTask> {
            let (opts, bq_opts) = to_vector_search_options(options);
            AsyncTask::new(VectorSearchTask {
                state: Arc::clone(&self.state),
                query_vector: either_vec_to_f32(query_vector),
                options: opts,
                bq_options: bq_opts,
                cancel: cancel_token.map(NativeCancelToken::shared_flag),
            })
        }

        #[napi]
        pub fn save_snapshot(&self, snapshot_path: String) -> Result<u32> {
            let encoded = {
                let guard = self
                    .state
                    .read()
                    .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
                guard.encode_snapshot_bytes()
            };
            write_atomic_durable(&PathBuf::from(snapshot_path), &encoded)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(encoded.len() as u32)
        }

        #[napi]
        pub fn save_snapshot_async(
            &self,
            snapshot_path: String,
        ) -> AsyncTask<VectorSaveSnapshotTask> {
            AsyncTask::new(VectorSaveSnapshotTask {
                state: Arc::clone(&self.state),
                snapshot_path: PathBuf::from(snapshot_path),
            })
        }

        #[napi]
        pub fn load_snapshot(&self, snapshot_path: String) -> Result<JsVectorStats> {
            let mut next = VectorStore::new(768);
            let stats = next
                .load_snapshot(&PathBuf::from(snapshot_path))
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            *guard = next;
            Ok(to_js_vector_stats(stats))
        }

        #[napi]
        pub fn load_snapshot_async(
            &self,
            snapshot_path: String,
        ) -> AsyncTask<VectorLoadSnapshotTask> {
            AsyncTask::new(VectorLoadSnapshotTask {
                state: Arc::clone(&self.state),
                snapshot_path: PathBuf::from(snapshot_path),
            })
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsVectorStats> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            Ok(to_js_vector_stats(guard.stats()))
        }
    }

    #[napi]
    pub struct NativeVectorIndex {
        state: Arc<RwLock<VectorStore>>,
    }

    #[napi]
    impl NativeVectorIndex {
        #[napi(constructor)]
        pub fn new(dims: Option<u32>) -> Self {
            Self {
                state: Arc::new(RwLock::new(VectorStore::new(dims.unwrap_or(768) as usize))),
            }
        }

        #[napi]
        pub fn upsert_batch(
            &self,
            items: Vec<JsVectorEntryInput>,
        ) -> AsyncTask<VectorUpsertBatchTask> {
            AsyncTask::new(VectorUpsertBatchTask {
                state: Arc::clone(&self.state),
                entries: items.into_iter().map(to_vector_input).collect(),
            })
        }

        #[napi]
        pub fn remove_batch(&self, ids: Vec<String>) -> AsyncTask<VectorRemoveBatchTask> {
            AsyncTask::new(VectorRemoveBatchTask {
                state: Arc::clone(&self.state),
                ids,
            })
        }

        #[napi]
        pub fn remove_by_source_id(
            &self,
            source_id: String,
        ) -> AsyncTask<VectorRemoveBySourceTask> {
            AsyncTask::new(VectorRemoveBySourceTask {
                state: Arc::clone(&self.state),
                source_id,
            })
        }

        #[napi]
        pub fn search(
            &self,
            query_vector: Either<Float32Array, Vec<f64>>,
            options: Option<JsVectorSearchOptions>,
            cancel_token: Option<&NativeCancelToken>,
        ) -> AsyncTask<VectorSearchTask> {
            let (opts, bq_opts) = to_vector_search_options(options);
            AsyncTask::new(VectorSearchTask {
                state: Arc::clone(&self.state),
                query_vector: either_vec_to_f32(query_vector),
                options: opts,
                bq_options: bq_opts,
                cancel: cancel_token.map(NativeCancelToken::shared_flag),
            })
        }

        #[napi]
        pub fn search_sync(
            &self,
            query_vector: Either<Float32Array, Vec<f64>>,
            options: Option<JsVectorSearchOptions>,
        ) -> Result<JsVectorSearchResult> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            let qv = either_vec_to_f32(query_vector);
            let (opts, bq_opts) = to_vector_search_options(options);
            let outcome = guard
                .search_with_bq_options(&qv, &opts, &bq_opts, None)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_vector_result(outcome))
        }

        #[napi]
        pub fn save_snapshot(&self, snapshot_path: String) -> AsyncTask<VectorSaveSnapshotTask> {
            AsyncTask::new(VectorSaveSnapshotTask {
                state: Arc::clone(&self.state),
                snapshot_path: PathBuf::from(snapshot_path),
            })
        }

        #[napi]
        pub fn load_snapshot(&self, snapshot_path: String) -> AsyncTask<VectorLoadSnapshotTask> {
            AsyncTask::new(VectorLoadSnapshotTask {
                state: Arc::clone(&self.state),
                snapshot_path: PathBuf::from(snapshot_path),
            })
        }

        #[napi]
        pub fn compact(&self) -> AsyncTask<VectorCompactTask> {
            AsyncTask::new(VectorCompactTask {
                state: Arc::clone(&self.state),
            })
        }

        #[napi]
        pub fn clear(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            guard.clear();
            Ok(())
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsVectorStats> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "VectorStore lock poisoned"))?;
            Ok(to_js_vector_stats(guard.stats()))
        }
    }

    #[napi]
    pub struct NativeContentIndex {
        state: Arc<RwLock<ContentIndex>>,
    }

    impl Default for NativeContentIndex {
        fn default() -> Self {
            Self::new()
        }
    }

    #[napi]
    impl NativeContentIndex {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                state: Arc::new(RwLock::new(ContentIndex::new())),
            }
        }

        #[napi]
        pub fn upsert_document(
            &self,
            doc_id: String,
            source_type: String,
            title: String,
            chunks: Vec<String>,
            mtime_sec: Option<u32>,
        ) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            let count =
                guard.upsert_document(doc_id, source_type, title, chunks, mtime_sec.unwrap_or(0));
            Ok(count as u32)
        }

        #[napi]
        pub fn upsert_chunks(&self, chunks: Vec<JsContentChunkInput>) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            let count =
                guard.upsert_chunks(chunks.into_iter().map(to_content_chunk_input).collect());
            Ok(count as u32)
        }

        #[napi]
        pub fn remove_document(&self, doc_id: String) -> Result<u32> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            Ok(guard.remove_document(&doc_id) as u32)
        }

        #[napi]
        pub fn clear(&self) -> Result<()> {
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            guard.clear();
            Ok(())
        }

        #[napi]
        pub fn search(
            &self,
            query: String,
            options: Option<JsContentSearchOptions>,
        ) -> Result<JsContentSearchResult> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            let opts = to_content_search_options(options);
            Ok(to_js_content_result(guard.search(&query, &opts)))
        }

        #[napi]
        pub fn search_async(
            &self,
            query: String,
            options: Option<JsContentSearchOptions>,
        ) -> AsyncTask<ContentSearchTask> {
            AsyncTask::new(ContentSearchTask {
                state: Arc::clone(&self.state),
                query,
                options: to_content_search_options(options),
            })
        }

        #[napi]
        pub fn save_snapshot(&self, snapshot_path: String) -> Result<u32> {
            let encoded = {
                let guard = self.state.read().map_err(|_| {
                    Error::new(Status::GenericFailure, "ContentIndex lock poisoned")
                })?;
                guard.encode_snapshot_bytes()
            };
            write_atomic_durable(&PathBuf::from(snapshot_path), &encoded)
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(encoded.len() as u32)
        }

        #[napi]
        pub fn load_snapshot(&self, snapshot_path: String) -> Result<JsContentIndexStats> {
            let mut next = ContentIndex::new();
            let stats = next
                .load_snapshot(&PathBuf::from(snapshot_path))
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            let mut guard = self
                .state
                .write()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            *guard = next;
            Ok(to_js_content_stats(stats))
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsContentIndexStats> {
            let guard = self
                .state
                .read()
                .map_err(|_| Error::new(Status::GenericFailure, "ContentIndex lock poisoned"))?;
            Ok(to_js_content_stats(guard.stats()))
        }
    }

    #[napi]
    pub struct UnifiedSearchArena {
        engine: SharedUnifiedSearchEngine,
        active_searches: ActiveSearchMap,
    }

    impl Default for UnifiedSearchArena {
        fn default() -> Self {
            Self::new()
        }
    }

    #[napi]
    impl UnifiedSearchArena {
        #[napi(constructor)]
        pub fn new() -> Self {
            Self {
                engine: SharedUnifiedSearchEngine::new(),
                active_searches: Arc::new(Mutex::new(HashMap::new())),
            }
        }

        #[napi]
        pub fn replace_provider_items_async(
            &self,
            provider_bit: f64,
            items: Vec<JsUnifiedItemInput>,
        ) -> AsyncTask<UnifiedReplaceProviderTask> {
            let bit = js_f64_to_u64_bits(provider_bit);
            let mapped = items
                .into_iter()
                .map(|item| to_unified_item_input(item, Some(bit)))
                .collect();
            AsyncTask::new(UnifiedReplaceProviderTask {
                engine: self.engine.clone(),
                provider_bit: bit,
                items: mapped,
            })
        }

        #[napi]
        pub fn upsert_provider_items_async(
            &self,
            provider_bit: f64,
            items: Vec<JsUnifiedItemInput>,
        ) -> AsyncTask<UnifiedUpsertProviderTask> {
            let bit = js_f64_to_u64_bits(provider_bit);
            let mapped = items
                .into_iter()
                .map(|item| to_unified_item_input(item, Some(bit)))
                .collect();
            AsyncTask::new(UnifiedUpsertProviderTask {
                engine: self.engine.clone(),
                provider_bit: bit,
                items: mapped,
            })
        }

        #[napi]
        pub fn remove_provider_items_async(
            &self,
            provider_bit: f64,
            ids: Vec<String>,
        ) -> AsyncTask<UnifiedRemoveProviderTask> {
            AsyncTask::new(UnifiedRemoveProviderTask {
                engine: self.engine.clone(),
                provider_bit: js_f64_to_u64_bits(provider_bit),
                ids,
            })
        }

        #[napi]
        pub fn clear_provider_async(
            &self,
            provider_bit: f64,
        ) -> AsyncTask<UnifiedClearProviderTask> {
            AsyncTask::new(UnifiedClearProviderTask {
                engine: self.engine.clone(),
                provider_bit: js_f64_to_u64_bits(provider_bit),
            })
        }

        #[napi]
        pub fn clear(&self) -> Result<()> {
            self.engine
                .clear()
                .map_err(|e| Error::new(Status::GenericFailure, e))
        }

        #[napi]
        pub fn search(
            &self,
            query: String,
            options: Option<JsUnifiedSearchOptions>,
            cancel_token: Option<&NativeCancelToken>,
        ) -> AsyncTask<UnifiedSearchTask> {
            let search_id = options
                .as_ref()
                .and_then(|o| o.search_id)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v as u64);
            let cancel = match (cancel_token, search_id) {
                (Some(tok), _) => Some(tok.shared_flag()),
                (None, Some(_)) => Some(Arc::new(AtomicBool::new(false))),
                (None, None) => None,
            };
            let active_searches = if let (Some(id), Some(flag)) = (search_id, cancel.as_ref()) {
                if let Ok(mut guard) = self.active_searches.lock()
                    && let Some(prev) = guard.insert(id, Arc::clone(flag))
                    && !Arc::ptr_eq(&prev, flag)
                {
                    prev.store(true, Ordering::Release);
                }
                Some(Arc::clone(&self.active_searches))
            } else {
                None
            };
            AsyncTask::new(UnifiedSearchTask {
                engine: self.engine.clone(),
                query,
                options: to_unified_search_options(options),
                cancel,
                search_id,
                active_searches,
            })
        }

        #[napi]
        pub fn search_sync(
            &self,
            query: String,
            options: Option<JsUnifiedSearchOptions>,
            cancel_token: Option<&NativeCancelToken>,
        ) -> Result<JsUnifiedSearchResult> {
            let opts = to_unified_search_options(options);
            let cancel = cancel_token.map(NativeCancelToken::shared_flag);
            let out = self
                .engine
                .search(&query, &opts, cancel.as_deref())
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_unified_result(out))
        }

        #[napi]
        pub fn cancel_search(&self, search_id: f64) -> bool {
            if !search_id.is_finite() || search_id < 0.0 {
                return false;
            }
            let id = search_id as u64;
            if let Ok(mut guard) = self.active_searches.lock()
                && let Some(flag) = guard.remove(&id)
            {
                flag.store(true, Ordering::Release);
                return true;
            }
            false
        }

        #[napi]
        pub fn cancel_all_searches(&self) -> u32 {
            if let Ok(mut guard) = self.active_searches.lock() {
                let count = guard.len() as u32;
                for (_, flag) in guard.drain() {
                    flag.store(true, Ordering::Release);
                }
                return count;
            }
            0
        }

        #[napi]
        pub fn get_stats(&self) -> Result<JsUnifiedArenaStats> {
            let stats = self
                .engine
                .stats()
                .map_err(|e| Error::new(Status::GenericFailure, e))?;
            Ok(to_js_unified_stats(stats))
        }
    }
}

#[cfg(feature = "napi-bindings")]
pub use napi_exports::*;
