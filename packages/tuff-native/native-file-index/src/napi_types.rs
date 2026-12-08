use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};

use napi::bindgen_prelude::Function;
use napi::threadsafe_function::{ThreadsafeCallContext, ThreadsafeFunctionCallMode};
use napi::{Env, Error, Result, Status, Task};
use napi_derive::napi;

use crate::arena::ArenaState;
use crate::darwin_app::NativeFrontmostAppInfo;
use crate::darwin_spotlight::query_spotlight;
use crate::fsevents::{
    FsEventsVolumeCheckpoint, NativeFsEventItem, NativeStreamHandle, get_volume_checkpoint,
    start_stream,
};
use crate::scanner::{RawScannedEntry, ScanFilterConfig, scan_roots_bulk, scan_roots_bulk_grouped};
use crate::scorer::{NativeSearchMatchItem, search_arena};

#[napi(object)]
pub struct FileIndexCapabilities {
    pub supported: bool,
    pub platform: String,
    pub has_bulk_scanner: bool,
    pub has_native_fsevents: bool,
    pub has_native_spotlight: bool,
    pub has_native_frontmost_app: bool,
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
}

#[napi(object)]
pub struct JsSearchOptions {
    pub limit: Option<u32>,
    pub extensions: Option<Vec<String>>,
    pub type_filter: Option<String>,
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
}

#[napi(object)]
pub struct JsSearchResult {
    pub items: Vec<JsSearchMatchItem>,
    pub total_indexed: u32,
    pub bitmap_rejected: u32,
    pub evaluated_candidates: u32,
    pub duration_ms: f64,
}

#[napi(object)]
pub struct JsDeltaEntry {
    pub dir: String,
    pub name: String,
    pub is_dir: bool,
    pub mtime_sec: Option<u32>,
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
}

#[napi(object)]
pub struct JsArenaReconcileResult {
    pub stats: JsArenaIndexStats,
    pub scanned_count: u32,
    pub mutated_count: u32,
    pub new_recent_file_paths: Vec<String>,
    pub settle_candidate_paths: Vec<String>,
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

#[inline]
pub fn stats_from_arena(guard: &ArenaState, backend: &str) -> JsArenaIndexStats {
    JsArenaIndexStats {
        file_count: guard.active_files as u32,
        dir_count: guard.active_dirs as u32,
        active_count: (guard.active_files + guard.active_dirs) as u32,
        tombstone_count: guard.tombstones as u32,
        arena_bytes: guard.memory_bytes() as u32,
        last_scan_ms: guard.last_scan_ms,
        backend: backend.to_string(),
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

pub fn arena_read(state: &RwLock<ArenaState>) -> Result<RwLockReadGuard<'_, ArenaState>> {
    state
        .read()
        .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))
}

pub fn arena_write(state: &RwLock<ArenaState>) -> Result<RwLockWriteGuard<'_, ArenaState>> {
    state
        .write()
        .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))
}

pub fn apply_arena_delta(
    guard: &mut ArenaState,
    upserts: Vec<JsDeltaEntry>,
    removed_paths: Vec<String>,
    removed_prefixes: Vec<String>,
) -> JsArenaIndexStats {
    guard.remove_prefixes(&removed_prefixes);
    drop(removed_prefixes);
    for p in removed_paths {
        guard.remove_full_path(&p);
    }
    for e in upserts {
        guard.upsert(&e.dir, &e.name, e.is_dir, e.mtime_sec.unwrap_or(0));
    }
    guard.compact_if_needed();
    stats_from_arena(guard, "delta")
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

    let tsfn = on_events
        .build_threadsafe_function::<Vec<JsFsEventItem>>()
        .weak::<true>()
        .max_queue_size::<256>()
        .build_callback(|ctx: ThreadsafeCallContext<Vec<JsFsEventItem>>| Ok(ctx.value))?;

    let primary_root = options.roots.first().cloned().unwrap_or_default();
    let stream_handle = start_stream(
        &options.roots,
        options.since_event_id.as_deref(),
        options.volume_uuid.as_deref(),
        options.latency_ms.unwrap_or(80.0),
        Box::new(move |events: Vec<NativeFsEventItem>| {
            let js_events: Vec<JsFsEventItem> = events
                .into_iter()
                .map(|e| JsFsEventItem {
                    event_id: e.event_id,
                    path: e.path,
                    kind: e.kind,
                    action: e.action,
                    flags: e.flags,
                    is_history_done: e.is_history_done,
                })
                .collect();
            let _ = tsfn.call(js_events, ThreadsafeFunctionCallMode::NonBlocking);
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
        Ok(JsBulkScanResult {
            entries: outcome
                .entries
                .into_iter()
                .map(|e| JsBulkScanEntry {
                    dir: e.dir,
                    name: e.name,
                    is_dir: e.is_dir,
                    mtime_sec: e.mtime_sec,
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
    pub state: Arc<RwLock<ArenaState>>,
    pub roots: Vec<String>,
    pub config: ScanFilterConfig,
}

impl Task for ArenaIndexTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let outcome = scan_roots_bulk_grouped(&self.roots, &self.config, None);
        let mut guard = self
            .state
            .write()
            .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))?;
        guard.replace_from_groups(outcome.groups, outcome.duration_ms);
        Ok(stats_from_arena(&guard, outcome.backend))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaSearchTask {
    pub state: Arc<RwLock<ArenaState>>,
    pub query: String,
    pub limit: usize,
    pub extensions: Option<Vec<String>>,
    pub type_filter: Option<String>,
}

impl Task for ArenaSearchTask {
    type Output = JsSearchResult;
    type JsValue = JsSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let guard = self
            .state
            .read()
            .map_err(|_| Error::new(Status::GenericFailure, "Arena lock poisoned"))?;
        let outcome = search_arena(
            &guard,
            &self.query,
            self.limit,
            self.extensions.as_ref(),
            self.type_filter.as_deref(),
        );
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
                })
                .collect(),
            total_indexed: outcome.total_indexed as u32,
            bitmap_rejected: outcome.bitmap_rejected as u32,
            evaluated_candidates: outcome.evaluated_candidates as u32,
            duration_ms: outcome.duration_ms,
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaApplyDeltaTask {
    pub state: Arc<RwLock<ArenaState>>,
    pub upserts: Vec<JsDeltaEntry>,
    pub removed_paths: Vec<String>,
    pub removed_prefixes: Vec<String>,
}

impl Task for ArenaApplyDeltaTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = arena_write(&self.state)?;
        Ok(apply_arena_delta(
            &mut guard,
            std::mem::take(&mut self.upserts),
            std::mem::take(&mut self.removed_paths),
            std::mem::take(&mut self.removed_prefixes),
        ))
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
    pub state: Arc<RwLock<ArenaState>>,
    pub dirs: Vec<String>,
    pub extra_upserts: Vec<JsDeltaEntry>,
    pub removed_paths: Vec<String>,
    pub removed_prefixes: Vec<String>,
    pub config: ScanFilterConfig,
    pub recent_mtime_cutoff_sec: Option<u32>,
    pub settle_mtime_cutoff_sec: Option<u32>,
    pub recent_file_cap: usize,
    pub novelty_filter: NoveltyEligibilityFilter,
}

impl Task for ArenaReconcileSubtreesTask {
    type Output = JsArenaReconcileResult;
    type JsValue = JsArenaReconcileResult;

    fn compute(&mut self) -> Result<Self::Output> {
        // Pre-classify each requested root before mutating the arena so an unreadable existing
        // subtree is never silently wiped while confirmed-absent subtrees are cleanly removed.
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

        // Scan outside the arena write lock so concurrent search() queries remain unblocked.
        let outcome = if scannable_dirs.is_empty() {
            crate::scanner::ScanGroupedOutcome {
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

        let mut guard = arena_write(&self.state)?;

        let groups = outcome.groups;
        let scan_duration_ms = outcome.duration_ms;
        let scan_backend = outcome.backend;

        let mut new_recent_file_paths: Vec<String> = Vec::new();
        let mut settle_candidate_paths: Vec<String> = Vec::new();
        let want_recent = self.recent_mtime_cutoff_sec.is_some();
        let want_settle = self.settle_mtime_cutoff_sec.is_some();
        if (want_recent || want_settle) && self.recent_file_cap > 0 {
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
                    let already_indexed = guard.has_dir_and_name(&group.dir, name);
                    if !already_indexed {
                        if recent_match && new_recent_file_paths.len() < self.recent_file_cap {
                            let full_path = Path::new(&group.dir)
                                .join(name)
                                .to_string_lossy()
                                .into_owned();
                            new_recent_file_paths.push(full_path);
                        }
                    } else if settle_match && settle_candidate_paths.len() < self.recent_file_cap {
                        let full_path = Path::new(&group.dir)
                            .join(name)
                            .to_string_lossy()
                            .into_owned();
                        settle_candidate_paths.push(full_path);
                    }
                }
            }
        }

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

        let apply_outcome = guard.reconcile_groups(
            &prefixes,
            &removed_paths,
            groups,
            filtered_extra_upserts,
            scan_duration_ms,
        );

        Ok(JsArenaReconcileResult {
            stats: stats_from_arena(&guard, scan_backend),
            scanned_count: apply_outcome.scanned_count as u32,
            mutated_count: apply_outcome.mutated_count as u32,
            new_recent_file_paths,
            settle_candidate_paths,
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaSaveSnapshotTask {
    pub state: Arc<RwLock<ArenaState>>,
    pub snapshot_path: PathBuf,
}

impl Task for ArenaSaveSnapshotTask {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<Self::Output> {
        let guard = arena_read(&self.state)?;
        let bytes = guard
            .save_snapshot(&self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(bytes as u32)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ArenaLoadSnapshotTask {
    pub state: Arc<RwLock<ArenaState>>,
    pub snapshot_path: PathBuf,
}

impl Task for ArenaLoadSnapshotTask {
    type Output = JsArenaIndexStats;
    type JsValue = JsArenaIndexStats;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut guard = arena_write(&self.state)?;
        guard
            .load_snapshot(&self.snapshot_path)
            .map_err(|e| Error::new(Status::GenericFailure, e))?;
        Ok(stats_from_arena(&guard, "snapshot"))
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
