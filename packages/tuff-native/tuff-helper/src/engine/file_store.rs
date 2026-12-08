use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::protocol::{
    DeltaEntry, FileIndexStats, FileReconcileResult, FileSaveSnapshotResult, FileSearchMatchItem,
    FileSearchParams, FileSearchResult, ReconcileOptions, ScanFilterOptions,
};

const SNAPSHOT_MAGIC: &[u8; 8] = b"TUFFHSN1";
const WAL_MAGIC: &[u8; 4] = b"TWL1";
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FileEntry {
    path: String,
    dir: String,
    name: String,
    name_lower: String,
    path_lower: String,
    extension: String,
    is_dir: bool,
    mtime_sec: u32,
    char_mask: u64,
}

#[derive(Debug, Default)]
struct FileArenaInner {
    entries: Vec<FileEntry>,
    index_by_path: HashMap<String, usize>,
    file_count: u64,
    dir_count: u64,
    tombstone_count: u64,
    last_scan_ms: f64,
    wal_pending_ops: u64,
    wal_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct SnapshotPayload {
    entries: Vec<SnapshotEntry>,
    last_scan_ms: f64,
}

#[derive(Debug, Serialize, Deserialize)]
struct SnapshotEntry {
    dir: String,
    name: String,
    is_dir: bool,
    mtime_sec: u32,
}

#[derive(Debug, Serialize, Deserialize)]
struct WalDeltaRecord {
    upserts: Vec<DeltaEntry>,
    removed_paths: Vec<String>,
    removed_prefixes: Vec<String>,
}

pub struct FileIndexStore {
    inner: RwLock<FileArenaInner>,
    /// Serializes snapshot compaction and WAL appends without ever blocking `search()` readers.
    wal_io_lock: Mutex<()>,
}

impl Default for FileIndexStore {
    fn default() -> Self {
        Self::new()
    }
}

impl FileIndexStore {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(FileArenaInner::default()),
            wal_io_lock: Mutex::new(()),
        }
    }

    pub fn stats(&self) -> FileIndexStats {
        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        build_stats(&guard)
    }

    /// Scans roots completely OUTSIDE the index lock, then swaps entries under a brief write lock.
    pub fn index_roots(
        &self,
        roots: &[String],
        options: Option<&ScanFilterOptions>,
    ) -> Result<FileIndexStats, String> {
        let started = Instant::now();
        let filter = options.cloned().unwrap_or_default();
        let mut scanned = Vec::new();
        for root in roots {
            scan_directory_tree(Path::new(root), &filter, 0, &mut scanned);
        }
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

        let mut next = FileArenaInner {
            last_scan_ms: elapsed_ms,
            ..FileArenaInner::default()
        };
        for item in scanned {
            insert_entry(&mut next, item);
        }

        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        *guard = next;
        Ok(build_stats(&guard))
    }

    pub fn apply_delta(
        &self,
        upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        snapshot_path: Option<&str>,
    ) -> Result<FileIndexStats, String> {
        let _io_guard =
            snapshot_path.map(|_| self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner()));
        let wal_bytes_written = if let Some(snap) = snapshot_path {
            // Persist WAL record under `wal_io_lock`, strictly OUTSIDE `inner` RwLock.
            append_wal_record(
                Path::new(snap),
                &WalDeltaRecord {
                    upserts: upserts.to_vec(),
                    removed_paths: removed_paths.to_vec(),
                    removed_prefixes: removed_prefixes.to_vec(),
                },
            )
            .map_err(|e| format!("failed to append WAL: {e}"))?
        } else {
            0
        };

        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let _mutated = apply_delta_inner(&mut guard, upserts, removed_paths, removed_prefixes);
        if wal_bytes_written > 0 {
            guard.wal_pending_ops = guard.wal_pending_ops.saturating_add(1);
            guard.wal_bytes = guard.wal_bytes.saturating_add(wal_bytes_written);
        }
        Ok(build_stats(&guard))
    }

    /// Scans target subtrees OUTSIDE the write lock, then applies delta atomically.
    pub fn reconcile_subtrees(
        &self,
        dirs: &[String],
        extra_upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        options: Option<&ReconcileOptions>,
    ) -> Result<FileReconcileResult, String> {
        let scan_filter = options
            .and_then(|o| o.scan_options.clone())
            .unwrap_or_default();
        let mut scanned_entries = Vec::new();
        for dir in dirs {
            let p = Path::new(dir);
            if p.exists() {
                scan_directory_tree(p, &scan_filter, 0, &mut scanned_entries);
            }
        }
        let scanned_count = scanned_entries.len() as u64;

        let mut all_upserts: Vec<DeltaEntry> = scanned_entries
            .into_iter()
            .map(|e| DeltaEntry {
                dir: e.dir,
                name: e.name,
                is_dir: e.is_dir,
                mtime_sec: Some(e.mtime_sec),
            })
            .collect();
        all_upserts.extend_from_slice(extra_upserts);

        let mut effective_removed_prefixes: Vec<String> = removed_prefixes.to_vec();
        effective_removed_prefixes.extend(dirs.iter().cloned());

        let recent_cutoff = options.and_then(|o| o.recent_mtime_cutoff_sec);
        let settle_cutoff = options.and_then(|o| o.settle_mtime_cutoff_sec);
        let recent_cap = options
            .and_then(|o| o.recent_file_cap)
            .unwrap_or(16)
            .min(64);

        let mut new_recent = Vec::new();
        let mut settle_candidates = Vec::new();
        for item in &all_upserts {
            if item.is_dir {
                continue;
            }
            let full = join_dir_name(&item.dir, &item.name);
            let mtime = item.mtime_sec.unwrap_or(0);
            if let Some(cutoff) = recent_cutoff
                && mtime >= cutoff
                && new_recent.len() < recent_cap
                && novelty_eligible(&full, &item.name, options)
            {
                new_recent.push(full.clone());
            }
            if let Some(cutoff) = settle_cutoff
                && mtime >= cutoff
                && settle_candidates.len() < recent_cap
            {
                settle_candidates.push(full);
            }
        }

        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let mutated_count = apply_delta_inner(
            &mut guard,
            &all_upserts,
            removed_paths,
            &effective_removed_prefixes,
        );
        let stats = build_stats(&guard);

        Ok(FileReconcileResult {
            stats,
            scanned_count,
            mutated_count,
            new_recent_file_paths: new_recent,
            settle_candidate_paths: settle_candidates,
            wal_appended: false,
            persisted: true,
            persist_error: None,
        })
    }

    pub fn search(&self, params: &FileSearchParams) -> FileSearchResult {
        let started = Instant::now();
        let raw_query = params.query.trim();
        let limit = params.limit.unwrap_or(50).clamp(1, 500);
        let verify_exists = params.verify_exists.unwrap_or(false);
        let ext_filter: Option<HashSet<String>> = params.extensions.as_ref().map(|exts| {
            exts.iter()
                .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
                .collect()
        });
        let type_filter = params.type_filter.as_deref();

        let (candidates, total_indexed, bitmap_rejected, evaluated) = {
            let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
            let total_indexed = guard.entries.len() as u64;
            if raw_query.is_empty() || guard.entries.is_empty() {
                return FileSearchResult {
                    items: Vec::new(),
                    stale_paths: Vec::new(),
                    total_indexed,
                    bitmap_rejected: 0,
                    evaluated_candidates: 0,
                    duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                };
            }

            let query_lower = raw_query.to_lowercase();
            let tokens: Vec<&str> = query_lower.split_whitespace().collect();
            let has_path_sep = query_lower.contains('/') || query_lower.contains('\\');
            let query_mask = compute_char_mask(&query_lower);

            let mut bitmap_rejected = 0u64;
            let mut evaluated = 0u64;
            let mut scored: Vec<(f64, String, Vec<[usize; 2]>, &FileEntry)> = Vec::new();
            let collect_cap = if verify_exists {
                limit.saturating_mul(3).max(64)
            } else {
                limit
            };

            for entry in &guard.entries {
                if let Some(tf) = type_filter {
                    if tf == "file" && entry.is_dir {
                        continue;
                    }
                    if tf == "folder" && !entry.is_dir {
                        continue;
                    }
                }
                if let Some(exts) = &ext_filter
                    && !exts.contains(&entry.extension)
                {
                    continue;
                }
                if (entry.char_mask & query_mask) != query_mask {
                    bitmap_rejected += 1;
                    continue;
                }
                evaluated += 1;
                if let Some((score, kind, ranges)) =
                    score_file_entry(entry, &query_lower, &tokens, has_path_sep)
                {
                    scored.push((score, kind, ranges, entry));
                }
            }

            // Bounded Damerau-Levenshtein typo fallback when high-precision tiers returned < limit
            if scored.len() < limit
                && tokens.len() == 1
                && !has_path_sep
                && query_lower.chars().count() >= 3
            {
                let seen: HashSet<&str> = scored.iter().map(|s| s.3.path.as_str()).collect();
                let max_dist = if query_lower.chars().count() >= 6 {
                    2
                } else {
                    1
                };
                for entry in &guard.entries {
                    if seen.contains(entry.path.as_str()) {
                        continue;
                    }
                    if let Some(tf) = type_filter {
                        if tf == "file" && entry.is_dir {
                            continue;
                        }
                        if tf == "folder" && !entry.is_dir {
                            continue;
                        }
                    }
                    if let Some(exts) = &ext_filter
                        && !exts.contains(&entry.extension)
                    {
                        continue;
                    }
                    let stem = entry
                        .name_lower
                        .rsplit_once('.')
                        .map(|(s, _)| s)
                        .unwrap_or(&entry.name_lower);
                    if let Some(dist) = bounded_damerau_levenshtein(&query_lower, stem, max_dist) {
                        let score = 300.0 - (dist as f64) * 60.0 + recency_bonus(entry.mtime_sec);
                        scored.push((score, "typo".to_string(), Vec::new(), entry));
                    }
                }
            }

            scored.sort_by(|a, b| {
                b.0.total_cmp(&a.0)
                    .then_with(|| a.3.name.len().cmp(&b.3.name.len()))
                    .then_with(|| a.3.path.cmp(&b.3.path))
            });
            scored.truncate(collect_cap);

            let items: Vec<FileSearchMatchItem> = scored
                .into_iter()
                .map(
                    |(score, match_kind, matched_ranges, entry)| FileSearchMatchItem {
                        path: entry.path.clone(),
                        name: entry.name.clone(),
                        extension: entry.extension.clone(),
                        is_dir: entry.is_dir,
                        mtime_sec: entry.mtime_sec,
                        mtime_ms: u64::from(entry.mtime_sec) * 1000,
                        size: None,
                        ctime_ms: None,
                        verified: false,
                        score,
                        match_kind,
                        matched_ranges,
                    },
                )
                .collect();

            (items, total_indexed, bitmap_rejected, evaluated)
        };

        // Run optional `lstat` existence verification strictly OUTSIDE any RwLock!
        let mut stale_paths = Vec::new();
        let mut items = if verify_exists {
            let mut verified_items = Vec::with_capacity(limit.min(candidates.len()));
            for mut item in candidates {
                match fs::symlink_metadata(&item.path) {
                    Ok(meta) => {
                        item.verified = true;
                        item.size = Some(meta.len());
                        item.ctime_ms = meta
                            .created()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64);
                        verified_items.push(item);
                        if verified_items.len() >= limit {
                            break;
                        }
                    }
                    Err(_) => {
                        stale_paths.push(item.path);
                    }
                }
            }
            verified_items
        } else {
            candidates
        };
        items.truncate(limit);

        FileSearchResult {
            items,
            stale_paths,
            total_indexed,
            bitmap_rejected,
            evaluated_candidates: evaluated,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        }
    }

    /// Snapshots entries under brief read lock, then serializes + syncs + atomically renames OUTSIDE
    /// `inner` RwLock while holding `wal_io_lock` so no concurrent WAL delta can be lost on rotation.
    pub fn save_snapshot(&self, snapshot_path: &str) -> Result<FileSaveSnapshotResult, String> {
        let started = Instant::now();
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let payload = {
            let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
            SnapshotPayload {
                entries: guard
                    .entries
                    .iter()
                    .map(|e| SnapshotEntry {
                        dir: e.dir.clone(),
                        name: e.name.clone(),
                        is_dir: e.is_dir,
                        mtime_sec: e.mtime_sec,
                    })
                    .collect(),
                last_scan_ms: guard.last_scan_ms,
            }
        };

        let body =
            serde_json::to_vec(&payload).map_err(|e| format!("snapshot encode error: {e}"))?;
        let checksum = crc32fast::hash(&body);

        let dest = PathBuf::from(snapshot_path);
        if let Some(parent) = dest.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).map_err(|e| format!("create snapshot dir failed: {e}"))?;
        }
        let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp_path = dest.with_extension(format!("snap.{}.{}.tmp", std::process::id(), seq));

        let total_bytes = {
            let mut file = File::create(&temp_path)
                .map_err(|e| format!("create temp snapshot failed: {e}"))?;
            file.write_all(SNAPSHOT_MAGIC)
                .and_then(|_| file.write_all(&checksum.to_be_bytes()))
                .and_then(|_| file.write_all(&(body.len() as u64).to_be_bytes()))
                .and_then(|_| file.write_all(&body))
                .and_then(|_| file.sync_all())
                .map_err(|e| {
                    let _ = fs::remove_file(&temp_path);
                    format!("write snapshot failed: {e}")
                })?;
            (SNAPSHOT_MAGIC.len() + 4 + 8 + body.len()) as u64
        };

        fs::rename(&temp_path, &dest).map_err(|e| {
            let _ = fs::remove_file(&temp_path);
            format!("atomic snapshot rename failed: {e}")
        })?;

        // Clear compacted WAL file after successful full snapshot.
        let wal = wal_path_for(&dest);
        if wal.exists() {
            let _ = fs::remove_file(&wal);
        }

        {
            let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
            guard.wal_pending_ops = 0;
            guard.wal_bytes = 0;
        }

        Ok(FileSaveSnapshotResult {
            bytes_written: total_bytes,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            checksum,
        })
    }

    /// Reads, verifies CRC32, parses snapshot + WAL strictly OUTSIDE `inner` write lock, then O(1) swaps.
    pub fn load_snapshot(&self, snapshot_path: &str) -> Result<FileIndexStats, String> {
        let _io_guard = self.wal_io_lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = PathBuf::from(snapshot_path);
        let mut bytes = Vec::new();
        File::open(&path)
            .map_err(|e| format!("open snapshot failed: {e}"))?
            .read_to_end(&mut bytes)
            .map_err(|e| format!("read snapshot failed: {e}"))?;

        if bytes.len() < 20 || &bytes[..8] != SNAPSHOT_MAGIC {
            return Err("invalid snapshot magic header".to_string());
        }
        let expected_crc = u32::from_be_bytes(bytes[8..12].try_into().unwrap());
        let payload_len = u64::from_be_bytes(bytes[12..20].try_into().unwrap()) as usize;
        if bytes.len() != 20 + payload_len {
            return Err("snapshot truncated or length mismatch".to_string());
        }
        let body = &bytes[20..];
        let actual_crc = crc32fast::hash(body);
        if actual_crc != expected_crc {
            return Err(format!(
                "snapshot CRC32 mismatch: expected {expected_crc:#010x}, got {actual_crc:#010x}"
            ));
        }

        let payload: SnapshotPayload =
            serde_json::from_slice(body).map_err(|e| format!("snapshot decode failed: {e}"))?;

        let mut next = FileArenaInner {
            last_scan_ms: payload.last_scan_ms,
            ..FileArenaInner::default()
        };
        for item in payload.entries {
            insert_entry(
                &mut next,
                make_entry(&item.dir, &item.name, item.is_dir, item.mtime_sec),
            );
        }

        // Replay valid CRC32 delta WAL records if present.
        let wal = wal_path_for(&path);
        if wal.exists() {
            let (records, wal_len) = read_wal_records(&wal)?;
            for rec in &records {
                apply_delta_inner(
                    &mut next,
                    &rec.upserts,
                    &rec.removed_paths,
                    &rec.removed_prefixes,
                );
            }
            next.wal_pending_ops = records.len() as u64;
            next.wal_bytes = wal_len;
        }

        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        *guard = next;
        Ok(build_stats(&guard))
    }
}

fn wal_path_for(snapshot_path: &Path) -> PathBuf {
    let mut os = snapshot_path.as_os_str().to_os_string();
    os.push(".wal");
    PathBuf::from(os)
}

fn append_wal_record(snapshot_path: &Path, record: &WalDeltaRecord) -> io::Result<u64> {
    let wal_path = wal_path_for(snapshot_path);
    if let Some(parent) = wal_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let body = serde_json::to_vec(record)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    let crc = crc32fast::hash(&body);

    let mut frame = Vec::with_capacity(12 + body.len());
    frame.extend_from_slice(WAL_MAGIC);
    frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
    frame.extend_from_slice(&crc.to_be_bytes());
    frame.extend_from_slice(&body);

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&wal_path)?;
    file.write_all(&frame)?;
    file.flush()?;
    Ok(frame.len() as u64)
}

fn read_wal_records(wal_path: &Path) -> Result<(Vec<WalDeltaRecord>, u64), String> {
    let mut bytes = Vec::new();
    File::open(wal_path)
        .map_err(|e| format!("open WAL failed: {e}"))?
        .read_to_end(&mut bytes)
        .map_err(|e| format!("read WAL failed: {e}"))?;

    let mut records = Vec::new();
    let mut offset = 0usize;
    while offset + 12 <= bytes.len() {
        if &bytes[offset..offset + 4] != WAL_MAGIC {
            // Stop cleanly at corrupted/partial tail record.
            break;
        }
        let len = u32::from_be_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let expected_crc = u32::from_be_bytes(bytes[offset + 8..offset + 12].try_into().unwrap());
        let end = offset + 12 + len;
        if end > bytes.len() {
            break;
        }
        let body = &bytes[offset + 12..end];
        if crc32fast::hash(body) != expected_crc {
            break;
        }
        if let Ok(rec) = serde_json::from_slice::<WalDeltaRecord>(body) {
            records.push(rec);
        } else {
            break;
        }
        offset = end;
    }

    Ok((records, bytes.len() as u64))
}

fn build_stats(inner: &FileArenaInner) -> FileIndexStats {
    let arena_bytes: u64 = inner
        .entries
        .iter()
        .map(|e| (e.path.len() + e.name.len() + e.name_lower.len() + 64) as u64)
        .sum();
    FileIndexStats {
        file_count: inner.file_count,
        dir_count: inner.dir_count,
        active_count: inner.entries.len() as u64,
        tombstone_count: inner.tombstone_count,
        arena_bytes,
        last_scan_ms: inner.last_scan_ms,
        backend: "builtin-rust".to_string(),
        wal_pending_ops: inner.wal_pending_ops,
        wal_bytes: inner.wal_bytes,
    }
}

fn join_dir_name(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        return name.to_string();
    }
    let trimmed = dir.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        format!("/{name}")
    } else {
        format!("{trimmed}/{name}")
    }
}

fn make_entry(dir: &str, name: &str, is_dir: bool, mtime_sec: u32) -> FileEntry {
    let path = join_dir_name(dir, name);
    let name_lower = name.to_lowercase();
    let path_lower = path.to_lowercase();
    let extension = if is_dir {
        String::new()
    } else {
        name.rsplit_once('.')
            .filter(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_default()
    };
    let char_mask = compute_char_mask(&path_lower);
    FileEntry {
        path,
        dir: dir.to_string(),
        name: name.to_string(),
        name_lower,
        path_lower,
        extension,
        is_dir,
        mtime_sec,
        char_mask,
    }
}

fn insert_entry(inner: &mut FileArenaInner, entry: FileEntry) -> bool {
    if let Some(&idx) = inner.index_by_path.get(&entry.path) {
        let existing = &mut inner.entries[idx];
        let changed = existing.mtime_sec != entry.mtime_sec || existing.is_dir != entry.is_dir;
        if existing.is_dir != entry.is_dir {
            if existing.is_dir {
                inner.dir_count = inner.dir_count.saturating_sub(1);
                inner.file_count += 1;
            } else {
                inner.file_count = inner.file_count.saturating_sub(1);
                inner.dir_count += 1;
            }
        }
        *existing = entry;
        return changed;
    }

    let idx = inner.entries.len();
    if entry.is_dir {
        inner.dir_count += 1;
    } else {
        inner.file_count += 1;
    }
    inner.index_by_path.insert(entry.path.clone(), idx);
    inner.entries.push(entry);
    true
}

fn apply_delta_inner(
    inner: &mut FileArenaInner,
    upserts: &[DeltaEntry],
    removed_paths: &[String],
    removed_prefixes: &[String],
) -> u64 {
    let mut mutated = 0u64;
    let remove_set: HashSet<&str> = removed_paths.iter().map(String::as_str).collect();
    let normalized_prefixes: Vec<String> = removed_prefixes
        .iter()
        .filter(|p| !p.is_empty())
        .map(|p| {
            let trimmed = p.trim_end_matches(['/', '\\']);
            if trimmed.is_empty() {
                "/".to_string()
            } else {
                format!("{trimmed}/")
            }
        })
        .collect();

    if !remove_set.is_empty() || !normalized_prefixes.is_empty() {
        let before = inner.entries.len();
        inner.entries.retain(|entry| {
            if remove_set.contains(entry.path.as_str()) {
                return false;
            }
            for prefix in &normalized_prefixes {
                let exact = prefix.trim_end_matches('/');
                if entry.path == exact || entry.path.starts_with(prefix) {
                    return false;
                }
            }
            true
        });
        let removed = before.saturating_sub(inner.entries.len());
        if removed > 0 {
            mutated += removed as u64;
            rebuild_lookup(inner);
        }
    }

    for up in upserts {
        let entry = make_entry(&up.dir, &up.name, up.is_dir, up.mtime_sec.unwrap_or(0));
        if insert_entry(inner, entry) {
            mutated += 1;
        }
    }

    mutated
}

fn rebuild_lookup(inner: &mut FileArenaInner) {
    inner.index_by_path.clear();
    inner.file_count = 0;
    inner.dir_count = 0;
    for (idx, entry) in inner.entries.iter().enumerate() {
        inner.index_by_path.insert(entry.path.clone(), idx);
        if entry.is_dir {
            inner.dir_count += 1;
        } else {
            inner.file_count += 1;
        }
    }
}

fn scan_directory_tree(
    dir: &Path,
    filter: &ScanFilterOptions,
    depth: u32,
    out: &mut Vec<FileEntry>,
) {
    if let Some(max_depth) = filter.max_depth
        && depth > max_depth
    {
        return;
    }
    let dir_str = dir.to_string_lossy();
    let dir_excluded = is_path_excluded(&dir_str, filter);
    if dir_excluded && !has_allowed_descendant(&dir_str, filter) {
        return;
    }

    let read_dir = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };

    let has_project_marker = !filter.context_dependent_names.is_empty()
        && filter
            .project_markers
            .iter()
            .any(|marker| dir.join(marker).exists());

    for entry in read_dir.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if filter.exclude_hidden.unwrap_or(true) && name.starts_with('.') {
            continue;
        }
        if filter.exclude_names.iter().any(|ex| ex == name.as_ref()) {
            continue;
        }

        let path = entry.path();
        let path_str = path.to_string_lossy();
        let child_excluded = is_path_excluded(&path_str, filter);
        let child_has_allowed = child_excluded && has_allowed_descendant(&path_str, filter);
        if child_excluded && !child_has_allowed {
            continue;
        }

        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }

        let is_dir = meta.is_dir();
        if is_dir {
            if has_project_marker
                && filter
                    .context_dependent_names
                    .iter()
                    .any(|n| n == name.as_ref())
            {
                continue;
            }
            if filter
                .exclude_dir_suffixes
                .iter()
                .any(|sfx| name.ends_with(sfx.as_str()))
            {
                continue;
            }
            if filter.skip_linked_worktrees.unwrap_or(true) && is_linked_git_worktree(&path) {
                continue;
            }
        }

        let mtime_sec = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs().min(u32::MAX as u64) as u32)
            .unwrap_or(0);

        if !child_excluded && (!is_dir || filter.include_dirs.unwrap_or(true)) {
            out.push(make_entry(&dir_str, &name, is_dir, mtime_sec));
        }

        if is_dir {
            scan_directory_tree(&path, filter, depth + 1, out);
        }
    }
}

fn is_linked_git_worktree(dir: &Path) -> bool {
    let git_path = dir.join(".git");
    match fs::symlink_metadata(&git_path) {
        Ok(meta) => meta.is_file(),
        Err(_) => false,
    }
}

#[inline]
fn is_prefix_match(path: &str, prefix: &str) -> bool {
    if path == prefix {
        return true;
    }
    let prefix_clean = prefix.trim_end_matches(['/', '\\']);
    if prefix_clean.is_empty() {
        return path.starts_with('/');
    }
    if !path.starts_with(prefix_clean) {
        return false;
    }
    matches!(
        path.as_bytes().get(prefix_clean.len()),
        None | Some(b'/') | Some(b'\\')
    )
}

/// Canonical `scanner.rs` semantics: `allow_path_prefixes` overrides `exclude_path_prefixes`
/// with strict path-separator boundary matching (never excluding unrelated sibling trees).
fn is_path_excluded(path: &str, filter: &ScanFilterOptions) -> bool {
    if filter.exclude_path_prefixes.is_empty() {
        return false;
    }
    if filter
        .allow_path_prefixes
        .iter()
        .any(|allow| !allow.is_empty() && is_prefix_match(path, allow))
    {
        return false;
    }
    filter
        .exclude_path_prefixes
        .iter()
        .any(|ex| !ex.is_empty() && is_prefix_match(path, ex))
}

fn has_allowed_descendant(dir_path: &str, filter: &ScanFilterOptions) -> bool {
    filter
        .allow_path_prefixes
        .iter()
        .any(|allow| !allow.is_empty() && is_prefix_match(allow, dir_path) && allow != dir_path)
}

fn novelty_eligible(full_path: &str, name: &str, options: Option<&ReconcileOptions>) -> bool {
    let Some(opt) = options else {
        return true;
    };
    if opt.novelty_exclude_dotfiles.unwrap_or(true) && name.starts_with('.') {
        return false;
    }
    if opt.novelty_exclude_basenames.iter().any(|b| b == name) {
        return false;
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    if opt.novelty_require_extension.unwrap_or(false) && ext.is_empty() {
        return false;
    }
    if opt
        .novelty_exclude_extensions
        .iter()
        .any(|e| e.trim_start_matches('.').eq_ignore_ascii_case(&ext))
    {
        return false;
    }
    if opt
        .novelty_exclude_segments
        .iter()
        .any(|seg| full_path.split(['/', '\\']).any(|part| part == seg))
    {
        return false;
    }
    true
}

pub fn compute_char_mask(s: &str) -> u64 {
    let mut mask = 0u64;
    for b in s.bytes() {
        let bit = match b {
            b'a'..=b'z' => b - b'a',
            b'A'..=b'Z' => b - b'A',
            b'0'..=b'9' => 26 + (b - b'0'),
            b'.' => 36,
            b'_' => 37,
            b'-' => 38,
            b'/' | b'\\' => 39,
            b' ' => continue,
            _ if b >= 0x80 => 40 + (b % 24),
            _ => continue,
        };
        mask |= 1u64 << bit;
    }
    mask
}

fn recency_bonus(mtime_sec: u32) -> f64 {
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let age_days = now.saturating_sub(u64::from(mtime_sec)) as f64 / 86_400.0;
    40.0 / (1.0 + age_days * 0.15)
}

fn score_file_entry(
    entry: &FileEntry,
    query_lower: &str,
    tokens: &[&str],
    has_path_sep: bool,
) -> Option<(f64, String, Vec<[usize; 2]>)> {
    let bonus = recency_bonus(entry.mtime_sec);
    if has_path_sep {
        let needle = query_lower.replace('\\', "/");
        if let Some(pos) = entry.path_lower.find(&needle) {
            let score = 780.0 - (pos as f64 * 0.2).min(120.0) + bonus;
            return Some((score, "path".to_string(), Vec::new()));
        }
        let segments: Vec<&str> = needle.split('/').filter(|s| !s.is_empty()).collect();
        if !segments.is_empty() && segments.iter().all(|seg| entry.path_lower.contains(seg)) {
            return Some((640.0 + bonus, "path-segments".to_string(), Vec::new()));
        }
        return None;
    }

    if tokens.len() > 1 {
        let mut all_in_name = true;
        let mut ranges = Vec::new();
        for token in tokens {
            if let Some(range) = find_unicode_safe_char_range(&entry.name, token) {
                ranges.push(range);
            } else if entry.path_lower.contains(token) {
                all_in_name = false;
            } else {
                return None;
            }
        }
        let base = if all_in_name { 760.0 } else { 620.0 };
        return Some((base + bonus, "multi-token".to_string(), ranges));
    }

    if entry.name_lower == query_lower {
        let len = entry.name.chars().count();
        return Some((1000.0 + bonus, "exact".to_string(), vec![[0, len]]));
    }
    let stem_lower = entry
        .name_lower
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(&entry.name_lower);
    if stem_lower == query_lower {
        let len = query_lower.chars().count();
        return Some((960.0 + bonus, "exact-stem".to_string(), vec![[0, len]]));
    }
    if entry.name_lower.starts_with(query_lower) {
        let len = query_lower.chars().count();
        return Some((880.0 + bonus, "prefix".to_string(), vec![[0, len]]));
    }
    if let Some(range) = find_unicode_safe_char_range(&entry.name, query_lower) {
        let score = 720.0 - (range[0] as f64 * 2.0).min(100.0) + bonus;
        return Some((score, "substring".to_string(), vec![range]));
    }
    if let Some(ranges) = fuzzy_subsequence_ranges(&entry.name, query_lower) {
        let span =
            ranges.last().map(|r| r[1]).unwrap_or(0) - ranges.first().map(|r| r[0]).unwrap_or(0);
        let compactness = (query_lower.chars().count() as f64 / span.max(1) as f64) * 120.0;
        return Some((480.0 + compactness + bonus, "fuzzy".to_string(), ranges));
    }
    if entry.path_lower.contains(query_lower) {
        return Some((420.0 + bonus, "path".to_string(), Vec::new()));
    }
    None
}

/// Computes character-index highlight range `[start_char, end_char)` safely even when Unicode
/// case-folding changes byte length (e.g., Turkish `İ` -> `i\u{307}`).
pub fn find_unicode_safe_char_range(haystack: &str, needle_lower: &str) -> Option<[usize; 2]> {
    let needle_chars: Vec<char> = needle_lower.chars().collect();
    if needle_chars.is_empty() {
        return None;
    }
    // Map each lowercased char back to its original character index in `haystack`.
    let mut folded_chars: Vec<char> = Vec::with_capacity(haystack.len());
    let mut orig_indices: Vec<usize> = Vec::with_capacity(haystack.len());
    for (orig_idx, ch) in haystack.chars().enumerate() {
        for lc in ch.to_lowercase() {
            folded_chars.push(lc);
            orig_indices.push(orig_idx);
        }
    }
    if needle_chars.len() > folded_chars.len() {
        return None;
    }
    for start in 0..=(folded_chars.len() - needle_chars.len()) {
        if folded_chars[start..start + needle_chars.len()] == needle_chars[..] {
            let orig_start = orig_indices[start];
            let orig_end = orig_indices[start + needle_chars.len() - 1] + 1;
            return Some([orig_start, orig_end]);
        }
    }
    None
}

pub fn fuzzy_subsequence_ranges(haystack: &str, needle_lower: &str) -> Option<Vec<[usize; 2]>> {
    let needle: Vec<char> = needle_lower.chars().collect();
    if needle.is_empty() {
        return None;
    }
    let mut ranges: Vec<[usize; 2]> = Vec::new();
    let mut ni = 0usize;
    for (orig_idx, ch) in haystack.chars().enumerate() {
        let mut matched = false;
        for lc in ch.to_lowercase() {
            if ni < needle.len() && lc == needle[ni] {
                ni += 1;
                matched = true;
            }
        }
        if matched {
            if let Some(last) = ranges.last_mut()
                && last[1] == orig_idx
            {
                last[1] = orig_idx + 1;
            } else {
                ranges.push([orig_idx, orig_idx + 1]);
            }
            if ni == needle.len() {
                return Some(ranges);
            }
        }
    }
    None
}

pub fn bounded_damerau_levenshtein(a: &str, b: &str, max_dist: usize) -> Option<usize> {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let n = ac.len();
    let m = bc.len();
    if n.abs_diff(m) > max_dist || n > 64 || m > 64 {
        return None;
    }
    let mut prev2 = vec![0usize; m + 1];
    let mut prev = (0..=m).collect::<Vec<_>>();
    let mut curr = vec![0usize; m + 1];

    for i in 1..=n {
        curr[0] = i;
        let mut row_min = i;
        for j in 1..=m {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            let mut val = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && ac[i - 1] == bc[j - 2] && ac[i - 2] == bc[j - 1] {
                val = val.min(prev2[j - 2] + 1);
            }
            curr[j] = val;
            row_min = row_min.min(val);
        }
        if row_min > max_dist {
            return None;
        }
        std::mem::swap(&mut prev2, &mut prev);
        std::mem::swap(&mut prev, &mut curr);
    }

    let dist = prev[m];
    (dist <= max_dist).then_some(dist)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn unicode_safe_highlight_handles_case_expanding_characters() {
        // Turkish capital dotted I (`İ`) expands when lowercased and previously could panic byte slicing.
        let range = find_unicode_safe_char_range("İstanbul_Report.pdf", "report");
        assert!(range.is_some());
        let [s, e] = range.unwrap();
        let chars: Vec<char> = "İstanbul_Report.pdf".chars().collect();
        let slice: String = chars[s..e].iter().collect();
        assert_eq!(slice, "Report");
    }

    #[test]
    fn index_search_delta_snapshot_and_wal_roundtrip() {
        let dir = tempdir().unwrap();
        let sub = dir.path().join("project/sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(
            sub.join("ReactButton.tsx"),
            "export const Button = () => null",
        )
        .unwrap();
        fs::write(sub.join("notes.md"), "hello").unwrap();

        let store = FileIndexStore::new();
        let stats = store
            .index_roots(&[dir.path().to_string_lossy().into_owned()], None)
            .unwrap();
        assert!(stats.file_count >= 2);

        // Multi-segment ancestor path query + multi-token AND query + typo tolerance
        let path_hit = store.search(&FileSearchParams {
            query: "project/react".into(),
            limit: Some(10),
            extensions: None,
            type_filter: Some("file".into()),
            verify_exists: Some(true),
        });
        assert_eq!(path_hit.items.len(), 1);
        assert_eq!(path_hit.items[0].name, "ReactButton.tsx");

        let multi = store.search(&FileSearchParams {
            query: "react button".into(),
            limit: Some(10),
            extensions: Some(vec!["tsx".into()]),
            type_filter: None,
            verify_exists: None,
        });
        assert_eq!(multi.items.len(), 1);

        let snap_path = dir.path().join("index.tuffsnap");
        let saved = store.save_snapshot(snap_path.to_str().unwrap()).unwrap();
        assert!(saved.bytes_written > 20);

        // Append delta WAL record and reload into a fresh store
        store
            .apply_delta(
                &[DeltaEntry {
                    dir: sub.to_string_lossy().into_owned(),
                    name: "DeltaAdded.rs".into(),
                    is_dir: false,
                    mtime_sec: Some(1_700_000_000),
                }],
                &[],
                &[],
                snap_path.to_str(),
            )
            .unwrap();

        let reloaded = FileIndexStore::new();
        reloaded.load_snapshot(snap_path.to_str().unwrap()).unwrap();
        let delta_hit = reloaded.search(&FileSearchParams {
            query: "DeltaAdded".into(),
            limit: Some(10),
            extensions: None,
            type_filter: None,
            verify_exists: None,
        });
        assert_eq!(delta_hit.items.len(), 1);
    }

    #[test]
    fn allow_path_prefixes_overrides_exclusions_with_boundary_safety() {
        let root = tempdir().unwrap();
        let desktop = root.path().join("Desktop");
        let library = root.path().join("Library");
        let library_caches = library.join("Caches");
        let icloud = library.join("Mobile Documents");
        let library2 = root.path().join("Library2");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&library_caches).unwrap();
        fs::create_dir_all(&icloud).unwrap();
        fs::create_dir_all(&library2).unwrap();

        fs::write(desktop.join("todo.txt"), "ok").unwrap();
        fs::write(library_caches.join("cache.bin"), "skip").unwrap();
        fs::write(icloud.join("cloud_doc.md"), "keep").unwrap();
        fs::write(library2.join("sibling.txt"), "keep").unwrap();

        let filter = ScanFilterOptions {
            exclude_path_prefixes: vec![library.to_string_lossy().into_owned()],
            allow_path_prefixes: vec![icloud.to_string_lossy().into_owned()],
            ..ScanFilterOptions::default()
        };

        let store = FileIndexStore::new();
        store
            .index_roots(&[root.path().to_string_lossy().into_owned()], Some(&filter))
            .unwrap();

        let names: HashSet<String> = store
            .inner
            .read()
            .unwrap()
            .entries
            .iter()
            .map(|e| e.name.clone())
            .collect();
        assert!(
            names.contains("todo.txt"),
            "Desktop must not be excluded by allow_path_prefixes"
        );
        assert!(
            names.contains("sibling.txt"),
            "Library2 must not match Library prefix"
        );
        assert!(
            names.contains("cloud_doc.md"),
            "allowed descendant under excluded Library must be indexed"
        );
        assert!(
            !names.contains("cache.bin"),
            "Library/Caches must remain excluded"
        );
    }

    #[test]
    fn concurrent_save_snapshot_and_apply_delta_never_loses_wal_records() {
        use std::sync::Arc;

        let dir = tempdir().unwrap();
        let snap = dir.path().join("concurrent.snap");
        let snap_str = snap.to_string_lossy().into_owned();
        let store = Arc::new(FileIndexStore::new());

        store
            .apply_delta(
                &[DeltaEntry {
                    dir: "/tmp".into(),
                    name: "seed.txt".into(),
                    is_dir: false,
                    mtime_sec: Some(1_700_000_000),
                }],
                &[],
                &[],
                Some(&snap_str),
            )
            .unwrap();

        let store_snap = Arc::clone(&store);
        let snap_for_saver = snap_str.clone();
        let saver = std::thread::spawn(move || {
            for _ in 0..8 {
                store_snap.save_snapshot(&snap_for_saver).unwrap();
            }
        });

        let store_delta = Arc::clone(&store);
        let snap_for_delta = snap_str.clone();
        let writer = std::thread::spawn(move || {
            for i in 0..24u32 {
                store_delta
                    .apply_delta(
                        &[DeltaEntry {
                            dir: "/tmp".into(),
                            name: format!("delta_{i:02}.rs"),
                            is_dir: false,
                            mtime_sec: Some(1_700_000_000 + i),
                        }],
                        &[],
                        &[],
                        Some(&snap_for_delta),
                    )
                    .unwrap();
            }
        });

        saver.join().unwrap();
        writer.join().unwrap();

        let reloaded = FileIndexStore::new();
        reloaded.load_snapshot(&snap_str).unwrap();
        let indexed: HashSet<String> = reloaded
            .inner
            .read()
            .unwrap()
            .entries
            .iter()
            .map(|e| e.name.clone())
            .collect();
        assert!(indexed.contains("seed.txt"));
        for i in 0..24u32 {
            let expected = format!("delta_{i:02}.rs");
            assert!(
                indexed.contains(&expected),
                "missing WAL entry {expected} after concurrent save_snapshot"
            );
        }
    }
}
