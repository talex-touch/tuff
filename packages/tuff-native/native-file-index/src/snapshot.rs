use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::arena::{
    ArenaState, ColdMeta, EXT_NONE, FLAG_HAS_LOWER, FLAG_HAS_PINYIN, FLAG_IS_ASCII, FLAG_IS_DIR,
    HotRecord, hash_dir_id_and_name,
};
use crate::scanner::{RawScannedEntry, ScannedDirGroup};
use crate::snapshot_v4::{
    MmapArenaBase, MmapLoadOptions, is_v4_mmap_snapshot_file, save_snapshot_v4,
    snapshot_file_is_v4_mmap,
};
use crate::string_pool::{NO_PARENT, compute_char_mask_bytes};

pub const SNAPSHOT_MAGIC_V3: &[u8; 8] = b"TUFFIDX3";
pub const SNAPSHOT_MAGIC_V4: &[u8; 8] = b"TUFFIDX4";
pub const SNAPSHOT_MAGIC: &[u8; 8] = SNAPSHOT_MAGIC_V4;
pub const WAL_FRAME_MAGIC: &[u8; 4] = b"TWL1";

const SNAPSHOT_VERSION_FLAGS: u32 = 1;
const SNAPSHOT_V3_HEADER_LEN: usize = 40;
const SNAPSHOT_V4_HEADER_LEN: usize = 44;
const WAL_FRAME_HEADER_LEN: usize = 16;
const WAL_FRAME_VERSION: u32 = 1;
const WIRE_FLAG_SAME_DIR: u8 = 0x80;
pub(crate) const MAX_SNAPSHOT_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_WAL_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_WAL_FRAME_PAYLOAD_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const MAX_SNAPSHOT_DIR_NODES: usize = 10_000_000;
pub(crate) const MAX_SNAPSHOT_RECORDS: usize = 20_000_000;
pub(crate) const MAX_SNAPSHOT_SLAB_BYTES: usize = 512 * 1024 * 1024;
const MIN_BYTES_PER_DIR_NODE: usize = 3;
const MIN_BYTES_PER_RECORD: usize = 6;

pub const DEFAULT_MAX_WAL_BYTES: u64 = 4 * 1024 * 1024;
pub const DEFAULT_MAX_WAL_FRAMES: u32 = 256;

static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0usize;
        while k < 8 {
            if (c & 1) != 0 {
                c = 0xEDB8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

#[inline]
pub fn crc32_update(mut crc: u32, bytes: &[u8]) -> u32 {
    crc = !crc;
    for &b in bytes {
        let idx = ((crc ^ (b as u32)) & 0xFF) as usize;
        crc = CRC32_TABLE[idx] ^ (crc >> 8);
    }
    !crc
}

#[inline]
pub fn crc32_ieee(bytes: &[u8]) -> u32 {
    crc32_update(0, bytes)
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct WalStats {
    pub wal_bytes: u64,
    pub frame_count: u32,
    pub total_ops: u32,
    pub snapshot_bytes: u64,
    pub needs_compaction: bool,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CompactSnapshotResult {
    pub compacted: bool,
    pub snapshot_bytes: u64,
    pub previous_wal_bytes: u64,
    pub previous_wal_frames: u32,
}

#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct SnapshotLoadInfo {
    pub active_count: usize,
    pub snapshot_version: u8,
    pub wal_frames_replayed: u32,
    pub wal_truncated_tail: bool,
    #[cfg_attr(feature = "serde", serde(default))]
    pub mmap_backed: bool,
    #[cfg_attr(feature = "serde", serde(default))]
    pub os_mmap: bool,
    #[cfg_attr(feature = "serde", serde(default))]
    pub format_name: String,
}

pub fn wal_path_for_snapshot(snapshot_path: &Path) -> PathBuf {
    let mut os = snapshot_path.as_os_str().to_os_string();
    os.push(".wal");
    PathBuf::from(os)
}

pub(crate) fn unique_temp_path(target_path: &Path) -> PathBuf {
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "snapshot".to_string());
    let tmp_name = format!("{file_name}.{pid}.{seq}.tmp");
    match target_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

pub(crate) fn write_atomic_durable(target_path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp_path = unique_temp_path(target_path);
    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&temp_path).map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    if let Err(err) = fs::rename(&temp_path, target_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err.to_string());
    }
    Ok(())
}

#[inline]
fn write_varint_u32(out: &mut Vec<u8>, mut val: u32) {
    while val >= 0x80 {
        out.push((val as u8) | 0x80);
        val >>= 7;
    }
    out.push(val as u8);
}

#[inline]
fn read_varint_u32(buf: &[u8], cursor: &mut usize) -> Result<u32, String> {
    let mut result = 0u32;
    let mut shift = 0u32;
    for _ in 0..5 {
        let &b = buf
            .get(*cursor)
            .ok_or_else(|| "Unexpected EOF reading varint".to_string())?;
        *cursor += 1;
        result |= ((b & 0x7F) as u32) << shift;
        if (b & 0x80) == 0 {
            return Ok(result);
        }
        shift += 7;
    }
    Err("Malformed varint in snapshot".to_string())
}

#[inline]
fn read_u32_le(buf: &[u8], cursor: &mut usize) -> Result<u32, String> {
    let slice = buf
        .get(*cursor..*cursor + 4)
        .ok_or_else(|| "Unexpected EOF reading u32".to_string())?;
    *cursor += 4;
    Ok(u32::from_le_bytes(slice.try_into().unwrap()))
}

#[inline]
fn read_f64_le(buf: &[u8], cursor: &mut usize) -> Result<f64, String> {
    let slice = buf
        .get(*cursor..*cursor + 8)
        .ok_or_else(|| "Unexpected EOF reading f64".to_string())?;
    *cursor += 8;
    Ok(f64::from_le_bytes(slice.try_into().unwrap()))
}

#[inline]
fn read_u8(buf: &[u8], cursor: &mut usize) -> Result<u8, String> {
    let &b = buf
        .get(*cursor)
        .ok_or_else(|| "Unexpected EOF reading u8".to_string())?;
    *cursor += 1;
    Ok(b)
}

#[inline]
fn read_slice<'a>(buf: &'a [u8], cursor: &mut usize, len: usize) -> Result<&'a [u8], String> {
    let end = cursor
        .checked_add(len)
        .ok_or_else(|| "Snapshot length overflow".to_string())?;
    let slice = buf
        .get(*cursor..end)
        .ok_or_else(|| "Unexpected EOF reading snapshot slice".to_string())?;
    *cursor = end;
    Ok(slice)
}

/// Encodes the arena into a complete `TUFFIDX4` checksummed varint binary buffer in memory
/// (can run under `RwLock::read` and be released before disk `sync_all` + rename).
pub fn encode_snapshot_bytes(arena: &ArenaState) -> Vec<u8> {
    if arena.mmap_base.is_some() {
        let materialized = arena.materialize_compacted_copy();
        return encode_in_memory_snapshot_bytes(&materialized);
    }
    encode_in_memory_snapshot_bytes(arena)
}

fn encode_in_memory_snapshot_bytes(arena: &ArenaState) -> Vec<u8> {
    let active_count = arena.active_files + arena.active_dirs;
    let estimated_bytes = SNAPSHOT_V4_HEADER_LEN
        + arena.dirs.slab.len()
        + arena.dirs.len() * 5
        + active_count * 34
        + arena.cold_slab.len();
    let mut out = Vec::with_capacity(estimated_bytes);
    out.resize(SNAPSHOT_V4_HEADER_LEN, 0);

    // 1. Directory slab + compact DirNode table (parents always precede children)
    out.extend_from_slice(arena.dirs.slab.as_bytes());
    for node in &arena.dirs.nodes {
        write_varint_u32(&mut out, node.parent.wrapping_add(1));
        write_varint_u32(&mut out, node.seg_len as u32);
        out.push(node.sep);
    }

    // 2. Active records (delta-compressed dir_id + inline cold metadata only when present)
    let mut prev_dir_id = u32::MAX;
    let mut written_records = 0u32;
    let mut total_name_bytes = 0u32;
    let mut total_cold_bytes = 0u32;

    for (rec_idx, rec) in arena.records.iter().enumerate() {
        if rec.is_deleted() {
            continue;
        }
        written_records += 1;
        let same_dir = rec.dir_id == prev_dir_id;
        let wire_flags = ((rec.flags as u8) & 0x1D) | if same_dir { WIRE_FLAG_SAME_DIR } else { 0 };
        out.push(wire_flags);
        if !same_dir {
            write_varint_u32(&mut out, rec.dir_id);
            prev_dir_id = rec.dir_id;
        }
        out.extend_from_slice(&rec.mtime_sec.to_le_bytes());

        let name_bytes = arena.name_bytes(rec);
        write_varint_u32(&mut out, name_bytes.len() as u32);
        out.extend_from_slice(name_bytes);
        total_name_bytes = total_name_bytes.saturating_add(name_bytes.len() as u32);

        if rec.has_cold() {
            let meta = arena.cold_meta(rec_idx).copied().unwrap_or(ColdMeta {
                lower_off: 0,
                py_init_off: 0,
                py_full_off: 0,
                lower_len: 0,
                py_init_len: 0,
                py_full_len: 0,
                _pad: 0,
            });
            if rec.has_lower() {
                let lb = arena.cold_slab.get_bytes(meta.lower_off, meta.lower_len);
                write_varint_u32(&mut out, lb.len() as u32);
                out.extend_from_slice(lb);
                total_cold_bytes = total_cold_bytes.saturating_add(lb.len() as u32);
            }
            if rec.has_pinyin() {
                let ib = arena
                    .cold_slab
                    .get_bytes(meta.py_init_off, meta.py_init_len);
                let fb = arena
                    .cold_slab
                    .get_bytes(meta.py_full_off, meta.py_full_len);
                write_varint_u32(&mut out, ib.len() as u32);
                out.extend_from_slice(ib);
                write_varint_u32(&mut out, fb.len() as u32);
                out.extend_from_slice(fb);
                total_cold_bytes = total_cold_bytes
                    .saturating_add(ib.len() as u32)
                    .saturating_add(fb.len() as u32);
            }
        }
    }

    // Patch 44-byte TUFFIDX4 header in place (header[0..40] + crc32[40..44])
    out[0..8].copy_from_slice(SNAPSHOT_MAGIC_V4);
    out[8..12].copy_from_slice(&SNAPSHOT_VERSION_FLAGS.to_le_bytes());
    out[12..20].copy_from_slice(&arena.last_scan_ms.to_le_bytes());
    out[20..24].copy_from_slice(&(arena.dirs.len() as u32).to_le_bytes());
    out[24..28].copy_from_slice(&(arena.dirs.slab.len() as u32).to_le_bytes());
    out[28..32].copy_from_slice(&written_records.to_le_bytes());
    out[32..36].copy_from_slice(&total_name_bytes.to_le_bytes());
    out[36..40].copy_from_slice(&total_cold_bytes.to_le_bytes());

    let crc = crc32_update(crc32_ieee(&out[0..40]), &out[SNAPSHOT_V4_HEADER_LEN..]);
    out[40..44].copy_from_slice(&crc.to_le_bytes());
    out
}

/// Durably writes pre-encoded snapshot bytes via unique temp path + `sync_all()` + atomic rename
/// and removes any superseded `<snapshot_path>.wal`. Caller should hold any WAL I/O serializer.
pub fn commit_snapshot_bytes(bytes: &[u8], snapshot_path: &Path) -> Result<usize, String> {
    write_atomic_durable(snapshot_path, bytes)?;
    let wal_path = wal_path_for_snapshot(snapshot_path);
    let _ = fs::remove_file(&wal_path);
    Ok(bytes.len())
}

pub fn save_snapshot(arena: &ArenaState, snapshot_path: &Path) -> Result<usize, String> {
    let out = encode_snapshot_bytes(arena);
    commit_snapshot_bytes(&out, snapshot_path)
}

fn encode_wal_frame_parts<'a, I>(
    upserts_iter: I,
    upsert_count: usize,
    removed_paths: &[String],
    removed_prefixes: &[String],
) -> Vec<u8>
where
    I: Iterator<Item = (&'a str, &'a str, bool, u32)>,
{
    let mut payload = Vec::with_capacity(
        64 + removed_prefixes.len() * 32 + removed_paths.len() * 48 + upsert_count * 64,
    );
    write_varint_u32(&mut payload, removed_prefixes.len() as u32);
    for p in removed_prefixes {
        let b = p.as_bytes();
        write_varint_u32(&mut payload, b.len() as u32);
        payload.extend_from_slice(b);
    }

    write_varint_u32(&mut payload, removed_paths.len() as u32);
    for p in removed_paths {
        let b = p.as_bytes();
        write_varint_u32(&mut payload, b.len() as u32);
        payload.extend_from_slice(b);
    }

    write_varint_u32(&mut payload, upsert_count as u32);
    for (dir, name, is_dir, mtime_sec) in upserts_iter {
        payload.push(u8::from(is_dir));
        payload.extend_from_slice(&mtime_sec.to_le_bytes());
        let db = dir.as_bytes();
        let nb = name.as_bytes();
        write_varint_u32(&mut payload, db.len() as u32);
        payload.extend_from_slice(db);
        write_varint_u32(&mut payload, nb.len() as u32);
        payload.extend_from_slice(nb);
    }

    let crc = crc32_ieee(&payload);
    let mut frame = Vec::with_capacity(WAL_FRAME_HEADER_LEN + payload.len());
    frame.extend_from_slice(WAL_FRAME_MAGIC);
    frame.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    frame.extend_from_slice(&crc.to_le_bytes());
    frame.extend_from_slice(&WAL_FRAME_VERSION.to_le_bytes());
    frame.extend_from_slice(&payload);
    frame
}

fn append_wal_frame_bytes(snapshot_path: &Path, frame: &[u8]) -> Result<WalStats, String> {
    let wal_path = wal_path_for_snapshot(snapshot_path);
    if let Some(parent) = wal_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&wal_path)
        .map_err(|e| e.to_string())?;
    file.write_all(frame).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())?;
    let wal_bytes = file
        .metadata()
        .map(|m| m.len())
        .unwrap_or(frame.len() as u64);
    let snapshot_bytes = fs::metadata(snapshot_path).map(|m| m.len()).unwrap_or(0);
    // Avoid re-scanning the entire WAL file on every append hot path (<2ms SLA).
    Ok(WalStats {
        wal_bytes,
        frame_count: 1,
        total_ops: 0,
        snapshot_bytes,
        needs_compaction: wal_bytes >= DEFAULT_MAX_WAL_BYTES,
    })
}

/// Appends a CRC32-framed incremental delta record to `<snapshot_path>.wal` (<2ms).
pub fn append_delta_wal(
    snapshot_path: &Path,
    upserts: &[RawScannedEntry],
    removed_paths: &[String],
    removed_prefixes: &[String],
) -> Result<WalStats, String> {
    if upserts.is_empty() && removed_paths.is_empty() && removed_prefixes.is_empty() {
        return get_wal_stats(snapshot_path, None, None);
    }
    let frame = encode_wal_frame_parts(
        upserts
            .iter()
            .map(|e| (e.dir.as_str(), e.name.as_str(), e.is_dir, e.mtime_sec)),
        upserts.len(),
        removed_paths,
        removed_prefixes,
    );
    let mut stats = append_wal_frame_bytes(snapshot_path, &frame)?;
    stats.total_ops = (upserts.len() + removed_paths.len() + removed_prefixes.len()) as u32;
    Ok(stats)
}

/// Appends reconciled directory groups + extra upserts + removals directly to `<snapshot_path>.wal`.
pub fn append_groups_wal(
    snapshot_path: &Path,
    groups: &[ScannedDirGroup],
    extra_upserts: &[RawScannedEntry],
    removed_paths: &[String],
    removed_prefixes: &[String],
) -> Result<WalStats, String> {
    let group_entry_count: usize = groups.iter().map(ScannedDirGroup::len).sum();
    let total_upserts = group_entry_count + extra_upserts.len();
    if total_upserts == 0 && removed_paths.is_empty() && removed_prefixes.is_empty() {
        return get_wal_stats(snapshot_path, None, None);
    }
    let iter = groups
        .iter()
        .flat_map(|g| {
            let dir = g.dir.as_str();
            g.iter()
                .map(move |(name, is_dir, mtime)| (dir, name, is_dir, mtime))
        })
        .chain(
            extra_upserts
                .iter()
                .map(|e| (e.dir.as_str(), e.name.as_str(), e.is_dir, e.mtime_sec)),
        );
    let frame = encode_wal_frame_parts(iter, total_upserts, removed_paths, removed_prefixes);
    let mut stats = append_wal_frame_bytes(snapshot_path, &frame)?;
    stats.total_ops = (total_upserts + removed_paths.len() + removed_prefixes.len()) as u32;
    Ok(stats)
}

fn scan_wal_frames(wal_bytes: &[u8]) -> (u32, u32, bool) {
    let mut cursor = 0usize;
    let mut frames = 0u32;
    let mut ops = 0u32;
    let mut truncated_tail = false;

    while cursor < wal_bytes.len() {
        if cursor + WAL_FRAME_HEADER_LEN > wal_bytes.len() {
            truncated_tail = true;
            break;
        }
        if &wal_bytes[cursor..cursor + 4] != WAL_FRAME_MAGIC {
            truncated_tail = true;
            break;
        }
        let payload_len =
            u32::from_le_bytes(wal_bytes[cursor + 4..cursor + 8].try_into().unwrap()) as usize;
        let expected_crc =
            u32::from_le_bytes(wal_bytes[cursor + 8..cursor + 12].try_into().unwrap());
        let version = u32::from_le_bytes(wal_bytes[cursor + 12..cursor + 16].try_into().unwrap());
        if version != WAL_FRAME_VERSION || payload_len > MAX_WAL_FRAME_PAYLOAD_BYTES {
            truncated_tail = true;
            break;
        }
        let payload_start = cursor + WAL_FRAME_HEADER_LEN;
        let Some(payload_end) = payload_start.checked_add(payload_len) else {
            truncated_tail = true;
            break;
        };
        if payload_end > wal_bytes.len() {
            truncated_tail = true;
            break;
        }
        let payload = &wal_bytes[payload_start..payload_end];
        if crc32_ieee(payload) != expected_crc {
            truncated_tail = true;
            break;
        }

        // Count ops quickly inside valid frame
        let mut pcur = 0usize;
        let frame_ok = (|| -> Result<u32, String> {
            let mut count = 0u32;
            let rp_cnt = read_varint_u32(payload, &mut pcur)?;
            for _ in 0..rp_cnt {
                let l = read_varint_u32(payload, &mut pcur)? as usize;
                let _ = read_slice(payload, &mut pcur, l)?;
            }
            count = count.saturating_add(rp_cnt);

            let rm_cnt = read_varint_u32(payload, &mut pcur)?;
            for _ in 0..rm_cnt {
                let l = read_varint_u32(payload, &mut pcur)? as usize;
                let _ = read_slice(payload, &mut pcur, l)?;
            }
            count = count.saturating_add(rm_cnt);

            let up_cnt = read_varint_u32(payload, &mut pcur)?;
            for _ in 0..up_cnt {
                let _flags = read_u8(payload, &mut pcur)?;
                let _mtime = read_u32_le(payload, &mut pcur)?;
                let dl = read_varint_u32(payload, &mut pcur)? as usize;
                let _ = read_slice(payload, &mut pcur, dl)?;
                let nl = read_varint_u32(payload, &mut pcur)? as usize;
                let _ = read_slice(payload, &mut pcur, nl)?;
            }
            count = count.saturating_add(up_cnt);
            Ok(count)
        })();

        match frame_ok {
            Ok(frame_ops) => {
                frames = frames.saturating_add(1);
                ops = ops.saturating_add(frame_ops);
                cursor = payload_end;
            }
            Err(_) => {
                truncated_tail = true;
                break;
            }
        }
    }

    (frames, ops, truncated_tail)
}

fn replay_wal_into(arena: &mut ArenaState, wal_path: &Path) -> Result<(u32, bool, u64), String> {
    let meta = match fs::metadata(wal_path) {
        Ok(m) if m.is_file() => m,
        _ => return Ok((0, false, 0)),
    };
    if meta.len() == 0 {
        return Ok((0, false, 0));
    }
    if meta.len() > MAX_WAL_FILE_BYTES {
        return Err(format!(
            "WAL file exceeds maximum safe size: {} > {MAX_WAL_FILE_BYTES}",
            meta.len()
        ));
    }

    let raw = fs::read(wal_path).map_err(|e| e.to_string())?;
    let mut cursor = 0usize;
    let mut replayed_frames = 0u32;
    let mut truncated_tail = false;

    while cursor < raw.len() {
        if cursor + WAL_FRAME_HEADER_LEN > raw.len() {
            truncated_tail = true;
            break;
        }
        if &raw[cursor..cursor + 4] != WAL_FRAME_MAGIC {
            truncated_tail = true;
            break;
        }
        let payload_len =
            u32::from_le_bytes(raw[cursor + 4..cursor + 8].try_into().unwrap()) as usize;
        let expected_crc = u32::from_le_bytes(raw[cursor + 8..cursor + 12].try_into().unwrap());
        let version = u32::from_le_bytes(raw[cursor + 12..cursor + 16].try_into().unwrap());
        if version != WAL_FRAME_VERSION || payload_len > MAX_WAL_FRAME_PAYLOAD_BYTES {
            truncated_tail = true;
            break;
        }
        let payload_start = cursor + WAL_FRAME_HEADER_LEN;
        let Some(payload_end) = payload_start.checked_add(payload_len) else {
            truncated_tail = true;
            break;
        };
        if payload_end > raw.len() {
            truncated_tail = true;
            break;
        }
        let payload = &raw[payload_start..payload_end];
        if crc32_ieee(payload) != expected_crc {
            truncated_tail = true;
            break;
        }

        // Parse entire frame first before mutating arena so partial parse failures never half-apply.
        type ParsedWalFrame<'a> = (Vec<String>, Vec<String>, Vec<(&'a str, &'a str, bool, u32)>);
        let parsed = (|| -> Result<ParsedWalFrame<'_>, String> {
            let mut pcur = 0usize;
            let rp_cnt = read_varint_u32(payload, &mut pcur)? as usize;
            let mut removed_prefixes = Vec::with_capacity(rp_cnt.min(1024));
            for _ in 0..rp_cnt {
                let l = read_varint_u32(payload, &mut pcur)? as usize;
                let s = std::str::from_utf8(read_slice(payload, &mut pcur, l)?)
                    .map_err(|e| e.to_string())?;
                removed_prefixes.push(s.to_owned());
            }

            let rm_cnt = read_varint_u32(payload, &mut pcur)? as usize;
            let mut removed_paths = Vec::with_capacity(rm_cnt.min(1024));
            for _ in 0..rm_cnt {
                let l = read_varint_u32(payload, &mut pcur)? as usize;
                let s = std::str::from_utf8(read_slice(payload, &mut pcur, l)?)
                    .map_err(|e| e.to_string())?;
                removed_paths.push(s.to_owned());
            }

            let up_cnt = read_varint_u32(payload, &mut pcur)? as usize;
            let mut upserts = Vec::with_capacity(up_cnt.min(4096));
            for _ in 0..up_cnt {
                let flags = read_u8(payload, &mut pcur)?;
                let mtime_sec = read_u32_le(payload, &mut pcur)?;
                let dl = read_varint_u32(payload, &mut pcur)? as usize;
                let dir = std::str::from_utf8(read_slice(payload, &mut pcur, dl)?)
                    .map_err(|e| e.to_string())?;
                let nl = read_varint_u32(payload, &mut pcur)? as usize;
                let name = std::str::from_utf8(read_slice(payload, &mut pcur, nl)?)
                    .map_err(|e| e.to_string())?;
                upserts.push((dir, name, (flags & 1) != 0, mtime_sec));
            }
            Ok((removed_prefixes, removed_paths, upserts))
        })();

        match parsed {
            Ok((removed_prefixes, removed_paths, upserts)) => {
                if !removed_prefixes.is_empty() {
                    arena.remove_prefixes(&removed_prefixes);
                }
                for p in &removed_paths {
                    arena.remove_full_path(p);
                }
                for (dir, name, is_dir, mtime_sec) in upserts {
                    arena.upsert(dir, name, is_dir, mtime_sec);
                }
                replayed_frames = replayed_frames.saturating_add(1);
                cursor = payload_end;
            }
            Err(_) => {
                truncated_tail = true;
                break;
            }
        }
    }

    if replayed_frames > 0 {
        arena.compact_if_needed();
    }

    Ok((replayed_frames, truncated_tail, cursor as u64))
}

fn truncate_wal_to_valid_offset(wal_path: &Path, valid_bytes: u64) -> Result<(), String> {
    let file = OpenOptions::new()
        .write(true)
        .open(wal_path)
        .map_err(|e| e.to_string())?;
    file.set_len(valid_bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}

pub fn get_wal_stats(
    snapshot_path: &Path,
    max_wal_bytes: Option<u64>,
    max_wal_frames: Option<u32>,
) -> Result<WalStats, String> {
    let wal_path = wal_path_for_snapshot(snapshot_path);
    let snapshot_bytes = fs::metadata(snapshot_path).map(|m| m.len()).unwrap_or(0);
    let byte_limit = max_wal_bytes.unwrap_or(DEFAULT_MAX_WAL_BYTES);
    let frame_limit = max_wal_frames.unwrap_or(DEFAULT_MAX_WAL_FRAMES);

    let meta = match fs::metadata(&wal_path) {
        Ok(m) if m.is_file() => m,
        _ => {
            return Ok(WalStats {
                wal_bytes: 0,
                frame_count: 0,
                total_ops: 0,
                snapshot_bytes,
                needs_compaction: false,
            });
        }
    };
    let wal_bytes = meta.len();
    if wal_bytes == 0 {
        return Ok(WalStats {
            wal_bytes: 0,
            frame_count: 0,
            total_ops: 0,
            snapshot_bytes,
            needs_compaction: false,
        });
    }
    if wal_bytes > MAX_WAL_FILE_BYTES {
        return Ok(WalStats {
            wal_bytes,
            frame_count: u32::MAX,
            total_ops: 0,
            snapshot_bytes,
            needs_compaction: true,
        });
    }

    let raw = fs::read(&wal_path).map_err(|e| e.to_string())?;
    let (frame_count, total_ops, truncated_tail) = scan_wal_frames(&raw);
    let needs_compaction = wal_bytes >= byte_limit || frame_count >= frame_limit || truncated_tail;
    Ok(WalStats {
        wal_bytes,
        frame_count,
        total_ops,
        snapshot_bytes,
        needs_compaction,
    })
}

pub fn compact_snapshot_if_needed(
    arena: &ArenaState,
    snapshot_path: &Path,
    max_wal_bytes: Option<u64>,
    max_wal_frames: Option<u32>,
    force: bool,
) -> Result<CompactSnapshotResult, String> {
    let stats = get_wal_stats(snapshot_path, max_wal_bytes, max_wal_frames)?;
    let snapshot_missing = stats.snapshot_bytes == 0;
    if !force && !snapshot_missing && !stats.needs_compaction {
        return Ok(CompactSnapshotResult {
            compacted: false,
            snapshot_bytes: stats.snapshot_bytes,
            previous_wal_bytes: stats.wal_bytes,
            previous_wal_frames: stats.frame_count,
        });
    }

    let written = if snapshot_file_is_v4_mmap(snapshot_path) || arena.is_mmap_backed() {
        save_snapshot_v4(arena, snapshot_path)?
    } else {
        save_snapshot(arena, snapshot_path)?
    };
    Ok(CompactSnapshotResult {
        compacted: true,
        snapshot_bytes: written as u64,
        previous_wal_bytes: stats.wal_bytes,
        previous_wal_frames: stats.frame_count,
    })
}

/// Reads and mounts a flat zero-copy `TUFFIDX4` v2 mmap snapshot, transparently falling back
/// to legacy varint `TUFFIDX4` v1 or `TUFFIDX3` snapshots, and replays any sibling `<snapshot>.wal`
/// frames completely outside any lock.
pub fn load_snapshot_mmap_standalone(
    snapshot_path: &Path,
    options: MmapLoadOptions,
) -> Result<(ArenaState, SnapshotLoadInfo), String> {
    let meta = fs::metadata(snapshot_path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Snapshot path is not a regular file".to_string());
    }
    if meta.len() > MAX_SNAPSHOT_FILE_BYTES {
        return Err(format!(
            "Snapshot file exceeds maximum size: {} > {MAX_SNAPSHOT_FILE_BYTES}",
            meta.len()
        ));
    }

    if is_v4_mmap_snapshot_file(snapshot_path)? {
        let base = Arc::new(MmapArenaBase::open(snapshot_path, options)?);
        let os_mmap = base.is_os_mmap();
        let mut next = ArenaState::from_mmap_base(base);

        // Replay any append-only WAL frames directly into the CoW delta overlay without copying
        // the mmap base.
        let wal_path = wal_path_for_snapshot(snapshot_path);
        let (wal_frames_replayed, wal_truncated_tail, wal_valid_bytes) =
            replay_wal_into(&mut next, &wal_path)?;
        if wal_truncated_tail {
            truncate_wal_to_valid_offset(&wal_path, wal_valid_bytes)?;
        }

        let active_count = next.active_files + next.active_dirs;
        return Ok((
            next,
            SnapshotLoadInfo {
                active_count,
                snapshot_version: 4,
                wal_frames_replayed,
                wal_truncated_tail,
                mmap_backed: true,
                os_mmap,
                format_name: "tuffidx4-mmap".to_string(),
            },
        ));
    }

    load_snapshot_varint_standalone(snapshot_path)
}

/// Reads and parses a `TUFFIDX4` (zero-copy mmap v2 OR CRC32 varint v1) or backward-compatible
/// `TUFFIDX3` snapshot plus any sibling `<snapshot>.wal` frames completely outside any lock.
pub fn load_snapshot_standalone(
    snapshot_path: &Path,
) -> Result<(ArenaState, SnapshotLoadInfo), String> {
    load_snapshot_mmap_standalone(snapshot_path, MmapLoadOptions::default())
}

fn load_snapshot_varint_standalone(
    snapshot_path: &Path,
) -> Result<(ArenaState, SnapshotLoadInfo), String> {
    let meta = fs::metadata(snapshot_path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Snapshot path is not a regular file".to_string());
    }
    if meta.len() > MAX_SNAPSHOT_FILE_BYTES {
        return Err(format!(
            "Snapshot file exceeds maximum size: {} > {MAX_SNAPSHOT_FILE_BYTES}",
            meta.len()
        ));
    }

    let raw = fs::read(snapshot_path).map_err(|e| e.to_string())?;
    if raw.len() < SNAPSHOT_V3_HEADER_LEN {
        return Err(
            "Invalid or unsupported snapshot header (expected TUFFIDX4 or TUFFIDX3)".to_string(),
        );
    }

    let magic = &raw[0..8];
    let snapshot_version = if magic == SNAPSHOT_MAGIC_V4 {
        if raw.len() < SNAPSHOT_V4_HEADER_LEN {
            return Err("Truncated TUFFIDX4 snapshot header".to_string());
        }
        let stored_crc = u32::from_le_bytes(raw[40..44].try_into().unwrap());
        let computed_crc = crc32_update(crc32_ieee(&raw[0..40]), &raw[SNAPSHOT_V4_HEADER_LEN..]);
        if stored_crc != computed_crc {
            return Err(format!(
                "TUFFIDX4 snapshot CRC32 checksum mismatch (stored=0x{stored_crc:08x}, computed=0x{computed_crc:08x})"
            ));
        }
        4u8
    } else if magic == SNAPSHOT_MAGIC_V3 {
        3u8
    } else {
        return Err(
            "Invalid or unsupported snapshot header (expected TUFFIDX4 or TUFFIDX3)".to_string(),
        );
    };

    let mut cursor = 8usize;
    let version_flags = read_u32_le(&raw, &mut cursor)?;
    if version_flags != SNAPSHOT_VERSION_FLAGS {
        return Err(format!(
            "Unsupported TUFFIDX{snapshot_version} snapshot version flags: {version_flags}"
        ));
    }
    let last_scan_ms = read_f64_le(&raw, &mut cursor)?;
    let dir_node_count = read_u32_le(&raw, &mut cursor)? as usize;
    let dir_slab_len = read_u32_le(&raw, &mut cursor)? as usize;
    let record_count = read_u32_le(&raw, &mut cursor)? as usize;
    let name_slab_len = read_u32_le(&raw, &mut cursor)? as usize;
    let cold_slab_len = read_u32_le(&raw, &mut cursor)? as usize;
    if snapshot_version == 4 {
        // Advance past verified 4-byte CRC32 field
        cursor += 4;
    }

    if dir_node_count > MAX_SNAPSHOT_DIR_NODES || record_count > MAX_SNAPSHOT_RECORDS {
        return Err("Snapshot header counts exceed safe limits".to_string());
    }
    if dir_slab_len > MAX_SNAPSHOT_SLAB_BYTES
        || name_slab_len > MAX_SNAPSHOT_SLAB_BYTES
        || cold_slab_len > MAX_SNAPSHOT_SLAB_BYTES
    {
        return Err("Snapshot slab lengths exceed safe limits".to_string());
    }

    let remaining = raw.len().saturating_sub(cursor);
    let min_dir_bytes = dir_node_count
        .checked_mul(MIN_BYTES_PER_DIR_NODE)
        .ok_or_else(|| "Snapshot directory node size overflow".to_string())?;
    let min_rec_bytes = record_count
        .checked_mul(MIN_BYTES_PER_RECORD)
        .ok_or_else(|| "Snapshot record size overflow".to_string())?;
    let min_payload_bytes = dir_slab_len
        .checked_add(min_dir_bytes)
        .and_then(|v| v.checked_add(min_rec_bytes))
        .ok_or_else(|| "Snapshot payload size overflow".to_string())?;
    if min_payload_bytes > remaining {
        return Err("Snapshot header counts exceed remaining file size".to_string());
    }
    let total_inline_slab_bytes = name_slab_len
        .checked_add(cold_slab_len)
        .ok_or_else(|| "Snapshot inline slab size overflow".to_string())?;
    if total_inline_slab_bytes > remaining {
        return Err("Snapshot slab lengths exceed remaining file size".to_string());
    }

    let dir_slab_bytes = read_slice(&raw, &mut cursor, dir_slab_len)?;
    std::str::from_utf8(dir_slab_bytes).map_err(|e| e.to_string())?;

    let mut next = ArenaState::new();
    next.last_scan_ms = last_scan_ms;
    next.dirs.slab.try_reserve(dir_slab_len)?;
    next.dirs.slab.extend_raw_validated(dir_slab_bytes);
    next.dirs
        .nodes
        .try_reserve(dir_node_count)
        .map_err(|e| format!("Snapshot DirNode allocation failed: {e}"))?;
    next.dirs.try_reserve_buckets_for(dir_node_count)?;

    let mut seg_off = 0usize;
    for i in 0..dir_node_count {
        let parent_enc = read_varint_u32(&raw, &mut cursor)?;
        let parent = parent_enc.wrapping_sub(1);
        if parent != NO_PARENT && (parent as usize) >= i {
            return Err("Invalid DirNode parent ordering in snapshot".to_string());
        }
        let seg_len_u32 = read_varint_u32(&raw, &mut cursor)?;
        if seg_len_u32 > u16::MAX as u32 {
            return Err("DirNode segment length exceeds u16::MAX".to_string());
        }
        let seg_len = seg_len_u32 as usize;
        let seg_end = seg_off
            .checked_add(seg_len)
            .ok_or_else(|| "DirNode segment offset overflow".to_string())?;
        if seg_end > dir_slab_len {
            return Err("DirNode segment out of dir_slab bounds".to_string());
        }
        let sep = read_u8(&raw, &mut cursor)?;
        next.dirs
            .push_snapshot_node(parent, seg_off as u32, seg_len as u16, sep)?;
        seg_off = seg_end;
    }

    next.try_reserve_for_records(record_count)?;
    if name_slab_len > next.name_slab.capacity() {
        next.name_slab
            .try_reserve(name_slab_len.saturating_sub(next.name_slab.len()))?;
    }
    if cold_slab_len > 0 {
        next.cold_slab.try_reserve(cold_slab_len)?;
    }

    let mut prev_dir_id = u32::MAX;
    for _ in 0..record_count {
        let wire_flags = read_u8(&raw, &mut cursor)?;
        let same_dir = (wire_flags & WIRE_FLAG_SAME_DIR) != 0;
        let dir_id = if same_dir {
            if prev_dir_id == u32::MAX {
                return Err("Invalid SAME_DIR flag on first snapshot record".to_string());
            }
            prev_dir_id
        } else {
            let d = read_varint_u32(&raw, &mut cursor)?;
            if (d as usize) >= dir_node_count {
                return Err("Record dir_id out of bounds in snapshot".to_string());
            }
            prev_dir_id = d;
            d
        };

        let mtime_sec = read_u32_le(&raw, &mut cursor)?;
        let name_len_u32 = read_varint_u32(&raw, &mut cursor)?;
        if name_len_u32 == 0 || name_len_u32 > u16::MAX as u32 {
            return Err("Invalid record name length in snapshot".to_string());
        }
        let name_bytes = read_slice(&raw, &mut cursor, name_len_u32 as usize)?;

        let is_dir = (wire_flags & (FLAG_IS_DIR as u8)) != 0;
        let is_ascii = (wire_flags & (FLAG_IS_ASCII as u8)) != 0;
        let has_lower = (wire_flags & (FLAG_HAS_LOWER as u8)) != 0;
        let has_pinyin = (wire_flags & (FLAG_HAS_PINYIN as u8)) != 0;

        let name_str = if is_ascii {
            if !name_bytes.is_ascii() {
                return Err("Non-ASCII bytes in ASCII-flagged snapshot record".to_string());
            }
            // SAFETY: Verified `name_bytes.is_ascii()` above.
            unsafe { std::str::from_utf8_unchecked(name_bytes) }
        } else {
            std::str::from_utf8(name_bytes).map_err(|e| e.to_string())?
        };

        let (name_off, name_len) = next
            .name_slab
            .append_str(name_str)
            .ok_or_else(|| "name_slab capacity exceeded loading snapshot".to_string())?;

        // Pure name + lower + pinyin mask; full ancestor dir bits live on `DirNode.path_mask`.
        let mut char_mask = compute_char_mask_bytes(name_bytes);
        if has_lower || has_pinyin {
            let mut lower_off = 0u32;
            let mut lower_len = 0u16;
            let mut py_init_off = 0u32;
            let mut py_init_len = 0u16;
            let mut py_full_off = 0u32;
            let mut py_full_len = 0u16;

            if has_lower {
                let len = read_varint_u32(&raw, &mut cursor)? as usize;
                let lb = read_slice(&raw, &mut cursor, len)?;
                let ls = std::str::from_utf8(lb).map_err(|e| e.to_string())?;
                let (o, l) = next
                    .cold_slab
                    .append_str(ls)
                    .ok_or_else(|| "cold_slab overflow".to_string())?;
                lower_off = o;
                lower_len = l;
                char_mask |= compute_char_mask_bytes(lb);
            }
            if has_pinyin {
                let i_len = read_varint_u32(&raw, &mut cursor)? as usize;
                let ib = read_slice(&raw, &mut cursor, i_len)?;
                let is = std::str::from_utf8(ib).map_err(|e| e.to_string())?;
                let (io, il) = next
                    .cold_slab
                    .append_str(is)
                    .ok_or_else(|| "cold_slab overflow".to_string())?;
                py_init_off = io;
                py_init_len = il;

                let f_len = read_varint_u32(&raw, &mut cursor)? as usize;
                let fb = read_slice(&raw, &mut cursor, f_len)?;
                let fs = std::str::from_utf8(fb).map_err(|e| e.to_string())?;
                let (fo, fl) = next
                    .cold_slab
                    .append_str(fs)
                    .ok_or_else(|| "cold_slab overflow".to_string())?;
                py_full_off = fo;
                py_full_len = fl;
                char_mask |= compute_char_mask_bytes(fb);
            }

            let cold_idx = next.cold_metas.len() as u32;
            next.cold_metas.push(ColdMeta {
                lower_off,
                py_init_off,
                py_full_off,
                lower_len,
                py_init_len,
                py_full_len,
                _pad: 0,
            });
            next.cold_map.insert(next.records.len() as u32, cold_idx);
        }

        let ext_id = if is_dir {
            EXT_NONE
        } else {
            next.exts.intern_file_name_ext(name_str)
        };

        let rec_idx = next.records.len() as u32;
        next.records.push(HotRecord {
            char_mask,
            mtime_sec,
            dir_id,
            name_off,
            name_len,
            flags: HotRecord::pack_flags(is_dir, false, is_ascii, has_lower, has_pinyin, ext_id),
        });
        let key_hash = hash_dir_id_and_name(dir_id, name_bytes);
        next.insert_record_bucket(rec_idx, key_hash);
        if is_dir {
            next.active_dirs += 1;
        } else {
            next.active_files += 1;
        }
    }

    // Replay any append-only WAL frames persisted after this base snapshot.
    let wal_path = wal_path_for_snapshot(snapshot_path);
    let (wal_frames_replayed, wal_truncated_tail, wal_valid_bytes) =
        replay_wal_into(&mut next, &wal_path)?;
    if wal_truncated_tail {
        // Truncate corrupt/partial tail immediately (caller holds `wal_io_lock`) so subsequent
        // WAL appends land cleanly at `wal_valid_bytes` and are never shadowed on later restarts.
        truncate_wal_to_valid_offset(&wal_path, wal_valid_bytes)?;
    }

    next.shrink_to_fit();
    let active_count = next.active_files + next.active_dirs;
    Ok((
        next,
        SnapshotLoadInfo {
            active_count,
            snapshot_version,
            wal_frames_replayed,
            wal_truncated_tail,
            mmap_backed: false,
            os_mmap: false,
            format_name: if snapshot_version == 4 {
                "tuffidx4-varint".to_string()
            } else {
                "tuffidx3".to_string()
            },
        },
    ))
}

pub fn load_snapshot(arena: &mut ArenaState, snapshot_path: &Path) -> Result<usize, String> {
    let (next, info) = load_snapshot_standalone(snapshot_path)?;
    *arena = next;
    Ok(info.active_count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_ieee_matches_standard_check_vector() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_update(crc32_ieee(b"1234"), b"56789"), 0xCBF4_3926);
    }

    #[test]
    fn round_trips_tuffidx4_snapshot_detects_corruption_and_reads_legacy_tuffidx3() {
        let tmp = std::env::temp_dir().join(format!("tuffidx4-test-{}.bin", std::process::id()));
        let v3_tmp =
            std::env::temp_dir().join(format!("tuffidx3-compat-{}.bin", std::process::id()));
        let legacy =
            std::env::temp_dir().join(format!("tuffidx2-legacy-{}.bin", std::process::id()));

        let mut arena = ArenaState::new();
        arena.last_scan_ms = 12.5;
        arena.upsert("/Users/dev/docs", "重庆Report😀.md", false, 100);
        arena.upsert("/Users/dev/docs", "deleted.txt", false, 150);
        arena.upsert("/Users/dev/src", "main.rs", false, 200);
        arena.upsert("/Users/dev", "src", true, 50);
        arena.remove_full_path("/Users/dev/docs/deleted.txt");
        assert_eq!(arena.tombstones, 1);

        let bytes = arena.save_snapshot(&tmp).expect("save_snapshot succeeds");
        assert!(bytes > SNAPSHOT_V4_HEADER_LEN);
        let raw_v4 = fs::read(&tmp).unwrap();
        assert_eq!(&raw_v4[0..8], SNAPSHOT_MAGIC_V4);

        let (loaded, info) =
            load_snapshot_standalone(&tmp).expect("load_snapshot_standalone succeeds");
        assert_eq!(info.snapshot_version, 4);
        assert_eq!(info.active_count, 3);
        assert_eq!(loaded.tombstones, 0);
        assert_eq!(loaded.active_files, 2);
        assert_eq!(loaded.active_dirs, 1);
        assert_eq!(loaded.last_scan_ms, 12.5);
        assert!(loaded.has_full_path("/Users/dev/docs/重庆Report😀.md"));
        assert!(loaded.has_full_path("/Users/dev/src/main.rs"));
        assert!(loaded.has_full_path("/Users/dev/src"));
        assert!(!loaded.has_full_path("/Users/dev/docs/deleted.txt"));

        // Corrupt 1 byte in payload -> CRC32 must reject
        let mut bad_crc = raw_v4.clone();
        let last_idx = bad_crc.len() - 1;
        bad_crc[last_idx] ^= 0xFF;
        fs::write(&tmp, &bad_crc).unwrap();
        let crc_err = load_snapshot_standalone(&tmp).unwrap_err();
        assert!(crc_err.contains("CRC32"));

        // Construct valid TUFFIDX3 (strip 4-byte CRC at offset 40..44 and change magic to TUFFIDX3)
        let mut v3_bytes = Vec::with_capacity(raw_v4.len() - 4);
        v3_bytes.extend_from_slice(SNAPSHOT_MAGIC_V3);
        v3_bytes.extend_from_slice(&raw_v4[8..40]);
        v3_bytes.extend_from_slice(&raw_v4[44..]);
        fs::write(&v3_tmp, &v3_bytes).unwrap();
        let (loaded_v3, v3_info) =
            load_snapshot_standalone(&v3_tmp).expect("backward-compatible TUFFIDX3 must load");
        assert_eq!(v3_info.snapshot_version, 3);
        assert_eq!(v3_info.active_count, 3);
        assert!(loaded_v3.has_full_path("/Users/dev/docs/重庆Report😀.md"));

        // Reject legacy TUFFIDX2 magic cleanly
        fs::write(&legacy, b"TUFFIDX2\x00\x00\x00\x00").unwrap();
        let mut bad = ArenaState::new();
        let err = bad.load_snapshot(&legacy).unwrap_err();
        assert!(err.contains("TUFFIDX3"));

        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&v3_tmp);
        let _ = fs::remove_file(&legacy);
    }

    #[test]
    fn delta_wal_appends_replays_survives_torn_tail_and_compacts() {
        let snap =
            std::env::temp_dir().join(format!("tuffidx4-wal-test-{}.bin", std::process::id()));
        let wal = wal_path_for_snapshot(&snap);
        let _ = fs::remove_file(&snap);
        let _ = fs::remove_file(&wal);

        let mut arena = ArenaState::new();
        arena.upsert("/Users/dev/proj", "keep.ts", false, 100);
        arena.upsert("/Users/dev/proj", "remove-me.ts", false, 110);
        arena.upsert("/Users/dev/old", "wiped.ts", false, 120);
        arena.save_snapshot(&snap).expect("base save");

        // Append frame 1: add new file + remove one file + remove prefix
        append_delta_wal(
            &snap,
            &[RawScannedEntry {
                dir: "/Users/dev/proj".into(),
                name: "added-via-wal.rs".into(),
                is_dir: false,
                mtime_sec: 999,
            }],
            &["/Users/dev/proj/remove-me.ts".into()],
            &["/Users/dev/old".into()],
        )
        .expect("wal append 1");

        // Append frame 2: add another file
        append_delta_wal(
            &snap,
            &[RawScannedEntry {
                dir: "/Users/dev/proj/sub".into(),
                name: "nested-wal.md".into(),
                is_dir: false,
                mtime_sec: 1001,
            }],
            &[],
            &[],
        )
        .expect("wal append 2");

        let stats = get_wal_stats(&snap, Some(1024 * 1024), Some(10)).unwrap();
        assert_eq!(stats.frame_count, 2);
        assert_eq!(stats.total_ops, 4);
        assert!(!stats.needs_compaction);

        // Simulate power-loss torn tail bytes appended to WAL
        {
            let mut f = OpenOptions::new().append(true).open(&wal).unwrap();
            f.write_all(b"TWL1\xFF\x00\x00\x00corrupt").unwrap();
        }

        // Load standalone: replays both valid frames and truncates the torn tail in place
        let (replayed, info) = load_snapshot_standalone(&snap).expect("load + replay wal");
        assert_eq!(info.wal_frames_replayed, 2);
        assert!(info.wal_truncated_tail);
        assert!(replayed.has_full_path("/Users/dev/proj/keep.ts"));
        assert!(replayed.has_full_path("/Users/dev/proj/added-via-wal.rs"));
        assert!(replayed.has_full_path("/Users/dev/proj/sub/nested-wal.md"));
        assert!(!replayed.has_full_path("/Users/dev/proj/remove-me.ts"));
        assert!(!replayed.has_full_path("/Users/dev/old/wiped.ts"));

        // Appending a valid frame AFTER torn-tail recovery without immediate compaction must survive
        // a second restart (proving the torn tail was truncated and does not shadow subsequent frames).
        let post_recovery_upserts = vec![RawScannedEntry {
            dir: "/Users/dev/proj".into(),
            name: "after-torn-tail.ts".into(),
            is_dir: false,
            mtime_sec: 4000,
        }];
        append_delta_wal(&snap, &post_recovery_upserts, &[], &[]).expect("wal append 3");
        let (replayed2, info2) =
            load_snapshot_standalone(&snap).expect("second restart preserves post-tail frame");
        assert_eq!(info2.wal_frames_replayed, 3);
        assert!(!info2.wal_truncated_tail);
        assert!(replayed2.has_full_path("/Users/dev/proj/after-torn-tail.ts"));

        // Compact snapshot removes WAL once frame threshold is met and folds all changes into base TUFFIDX4
        let post_recovery_stats = get_wal_stats(&snap, Some(1024 * 1024), Some(10)).unwrap();
        assert_eq!(post_recovery_stats.frame_count, 3);
        assert!(!post_recovery_stats.needs_compaction);

        let compacted = compact_snapshot_if_needed(&replayed2, &snap, None, Some(2), false)
            .expect("compact on post-recovery wal");
        assert!(compacted.compacted);
        assert!(!wal.exists());

        let (post_compact, post_info) = load_snapshot_standalone(&snap).unwrap();
        assert_eq!(post_info.wal_frames_replayed, 0);
        assert!(!post_info.wal_truncated_tail);
        assert!(post_compact.has_full_path("/Users/dev/proj/added-via-wal.rs"));
        assert!(post_compact.has_full_path("/Users/dev/proj/sub/nested-wal.md"));
        assert!(post_compact.has_full_path("/Users/dev/proj/after-torn-tail.ts"));

        let _ = fs::remove_file(&snap);
        let _ = fs::remove_file(&wal);
    }

    #[test]
    fn rejects_corrupt_snapshot_with_inflated_header_counts_without_allocating() {
        let corrupt = std::env::temp_dir().join(format!(
            "tuffidx3-corrupt-header-{}.bin",
            std::process::id()
        ));
        let mut header = vec![0u8; SNAPSHOT_V3_HEADER_LEN];
        header[0..8].copy_from_slice(SNAPSHOT_MAGIC_V3);
        header[8..12].copy_from_slice(&SNAPSHOT_VERSION_FLAGS.to_le_bytes());
        // Inflate dir_node_count, record_count, name_slab_len, cold_slab_len to u32::MAX
        header[20..24].copy_from_slice(&u32::MAX.to_le_bytes());
        header[24..28].copy_from_slice(&0u32.to_le_bytes());
        header[28..32].copy_from_slice(&u32::MAX.to_le_bytes());
        header[32..36].copy_from_slice(&u32::MAX.to_le_bytes());
        header[36..40].copy_from_slice(&u32::MAX.to_le_bytes());
        fs::write(&corrupt, &header).unwrap();

        let mut arena = ArenaState::new();
        let err = arena.load_snapshot(&corrupt).unwrap_err();
        assert!(err.contains("exceed"));

        // Also reject smaller counts that still exceed the remaining file size.
        header[20..24].copy_from_slice(&1000u32.to_le_bytes());
        header[28..32].copy_from_slice(&1000u32.to_le_bytes());
        header[32..36].copy_from_slice(&1000u32.to_le_bytes());
        header[36..40].copy_from_slice(&1000u32.to_le_bytes());
        fs::write(&corrupt, &header).unwrap();

        let err2 = arena.load_snapshot(&corrupt).unwrap_err();
        assert!(err2.contains("remaining file size"));

        let _ = fs::remove_file(&corrupt);
    }
}
