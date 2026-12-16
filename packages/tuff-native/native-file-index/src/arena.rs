use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use crate::cjk_pinyin::{build_pinyin_projection, contains_cjk};
use crate::scanner::{RawScannedEntry, ScannedDirGroup};
use crate::snapshot_v4::MmapArenaBase;
use crate::string_pool::{DirTable, Utf8Slab, compute_char_mask_bytes, fnv1a_bytes};

const EMPTY_BUCKET: u32 = u32::MAX;
pub const EXT_NONE: u16 = 0;
pub const EXT_OVERFLOW: u16 = 1023;
const EXT_MAX_INTERNED: usize = 1022;

pub const FLAG_IS_DIR: u16 = 1 << 0;
pub const FLAG_DELETED: u16 = 1 << 1;
pub const FLAG_IS_ASCII: u16 = 1 << 2;
pub const FLAG_HAS_LOWER: u16 = 1 << 3;
pub const FLAG_HAS_PINYIN: u16 = 1 << 4;
pub const FLAG_RECONCILE_PENDING: u16 = 1 << 5;
const EXT_ID_SHIFT: u16 = 6;
const EXT_ID_MASK: u16 = 0x03FF;

#[inline]
pub fn compute_char_mask(s: &str) -> u64 {
    compute_char_mask_bytes(s.as_bytes())
}

#[inline]
pub fn hash_dir_id_and_name(dir_id: u32, name_bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in dir_id.to_le_bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h ^= 0xff;
    h = h.wrapping_mul(0x0100_0000_01b3);
    for &b in name_bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Compact 24-byte hot search record packed for CPU L2/SLC cache residency.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct HotRecord {
    pub char_mask: u64,
    pub mtime_sec: u32,
    pub dir_id: u32,
    pub name_off: u32,
    pub name_len: u16,
    pub flags: u16,
}

impl HotRecord {
    #[inline]
    pub fn pack_flags(
        is_dir: bool,
        deleted: bool,
        is_ascii: bool,
        has_lower: bool,
        has_pinyin: bool,
        ext_id: u16,
    ) -> u16 {
        let mut f = 0u16;
        if is_dir {
            f |= FLAG_IS_DIR;
        }
        if deleted {
            f |= FLAG_DELETED;
        }
        if is_ascii {
            f |= FLAG_IS_ASCII;
        }
        if has_lower {
            f |= FLAG_HAS_LOWER;
        }
        if has_pinyin {
            f |= FLAG_HAS_PINYIN;
        }
        f | ((ext_id & EXT_ID_MASK) << EXT_ID_SHIFT)
    }

    #[inline]
    pub fn is_dir(&self) -> bool {
        (self.flags & FLAG_IS_DIR) != 0
    }

    #[inline]
    pub fn is_deleted(&self) -> bool {
        (self.flags & FLAG_DELETED) != 0
    }

    #[inline]
    pub fn is_ascii(&self) -> bool {
        (self.flags & FLAG_IS_ASCII) != 0
    }

    #[inline]
    pub fn has_lower(&self) -> bool {
        (self.flags & FLAG_HAS_LOWER) != 0
    }

    #[inline]
    pub fn has_pinyin(&self) -> bool {
        (self.flags & FLAG_HAS_PINYIN) != 0
    }

    #[inline]
    pub fn has_cold(&self) -> bool {
        (self.flags & (FLAG_HAS_LOWER | FLAG_HAS_PINYIN)) != 0
    }

    #[inline]
    pub fn ext_id(&self) -> u16 {
        (self.flags >> EXT_ID_SHIFT) & EXT_ID_MASK
    }

    #[inline]
    pub fn set_deleted(&mut self, deleted: bool) {
        if deleted {
            self.flags |= FLAG_DELETED;
        } else {
            self.flags &= !FLAG_DELETED;
        }
    }

    #[inline]
    pub fn set_is_dir(&mut self, is_dir: bool) {
        if is_dir {
            self.flags |= FLAG_IS_DIR;
        } else {
            self.flags &= !FLAG_IS_DIR;
        }
    }

    #[inline]
    pub fn set_ext_id(&mut self, ext_id: u16) {
        self.flags = (self.flags & 0x003F) | ((ext_id & EXT_ID_MASK) << EXT_ID_SHIFT);
    }

    #[inline]
    pub fn is_reconcile_pending(&self) -> bool {
        (self.flags & FLAG_RECONCILE_PENDING) != 0
    }

    #[inline]
    pub fn set_reconcile_pending(&mut self, pending: bool) {
        if pending {
            self.flags |= FLAG_RECONCILE_PENDING;
        } else {
            self.flags &= !FLAG_RECONCILE_PENDING;
        }
    }
}

/// Cold metadata stored ONLY for non-ASCII filenames with case-folding or CJK pinyin.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct ColdMeta {
    pub lower_off: u32,
    pub py_init_off: u32,
    pub py_full_off: u32,
    pub lower_len: u16,
    pub py_init_len: u16,
    pub py_full_len: u16,
    pub _pad: u16,
}

/// Cold filesystem stat metadata (`size`, `ctime_sec`) kept outside `HotRecord` so the
/// 24-byte hot scan stride stays L2-resident while Top-K hits still expose exact metadata.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FileStatMeta {
    pub size: u64,
    pub ctime_sec: u32,
    pub has_meta: u8,
    pub _pad: [u8; 3],
}

#[derive(Debug, Clone, Default)]
pub struct ExtTable {
    map: HashMap<String, u16>,
}

impl ExtTable {
    pub fn clear(&mut self) {
        self.map.clear();
    }

    #[inline]
    pub fn is_full(&self) -> bool {
        self.map.len() >= EXT_MAX_INTERNED
    }

    #[inline]
    pub fn lookup_lower(&self, lower_ext: &str) -> Option<u16> {
        self.map.get(lower_ext).copied()
    }

    pub fn intern_file_name_ext(&mut self, name: &str) -> u16 {
        let Some((_, ext)) = name.rsplit_once('.') else {
            return EXT_NONE;
        };
        if ext.is_empty() {
            return EXT_NONE;
        }
        if ext.is_ascii() && ext.len() <= 32 {
            let mut buf = [0u8; 32];
            for (i, &b) in ext.as_bytes().iter().enumerate() {
                buf[i] = b.to_ascii_lowercase();
            }
            // SAFETY: `ext` is pure ASCII and lowercase ASCII bytes are valid UTF-8.
            let lower = unsafe { std::str::from_utf8_unchecked(&buf[..ext.len()]) };
            if let Some(&id) = self.map.get(lower) {
                return id;
            }
            if self.map.len() < EXT_MAX_INTERNED {
                let id = (self.map.len() as u16) + 1;
                self.map.insert(lower.to_owned(), id);
                return id;
            }
            return EXT_OVERFLOW;
        }
        let lower = ext.to_lowercase();
        if let Some(&id) = self.map.get(&lower) {
            return id;
        }
        if self.map.len() < EXT_MAX_INTERNED {
            let id = (self.map.len() as u16) + 1;
            self.map.insert(lower, id);
            return id;
        }
        EXT_OVERFLOW
    }

    pub fn memory_bytes(&self) -> usize {
        self.map.capacity() * (std::mem::size_of::<String>() + std::mem::size_of::<u16>() + 8)
    }

    pub fn shrink_to_fit(&mut self) {
        self.map.shrink_to_fit();
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, u16)> {
        self.map.iter().map(|(k, &v)| (k.as_str(), v))
    }

    pub fn from_entries(entries: Vec<(String, u16)>) -> Self {
        let mut map = HashMap::with_capacity(entries.len());
        for (ext, id) in entries {
            map.insert(ext, id);
        }
        Self { map }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpsertOutcome {
    Ignored,
    RevivedPendingUnchanged,
    RevivedPendingChanged,
    UpdatedUnchanged,
    UpdatedChanged,
    Inserted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconcileGroupsOutcome {
    pub scanned_count: usize,
    pub mutated_count: usize,
}

#[derive(Debug, Clone)]
pub struct ArenaState {
    pub dirs: DirTable,
    pub records: Vec<HotRecord>,
    pub stat_metas: Vec<FileStatMeta>,
    pub name_slab: Utf8Slab,
    pub cold_slab: Utf8Slab,
    pub cold_metas: Vec<ColdMeta>,
    pub cold_map: HashMap<u32, u32>,
    pub record_buckets: Vec<u32>,
    pub exts: ExtTable,
    /// Optional zero-copy read-only `TUFFIDX4` v2 mmap base. When `Some`, the in-memory
    /// fields above act as a CoW delta overlay for live additions/updates while
    /// `mmap_tombstones` marks deleted or overridden base record indices.
    pub mmap_base: Option<Arc<MmapArenaBase>>,
    /// Dense 1-bit-per-record tombstone bitset over `mmap_base.records()`.
    /// Shared behind `Arc` so concurrent CoW cloning copies at most `ceil(base_len / 8)` bytes.
    pub mmap_tombstones: Arc<Vec<u64>>,
    /// Transient bitset used solely inside `reconcile_groups_without_compaction` to revive
    /// unchanged base records in place without copying them into the delta overlay.
    pub mmap_reconcile_pending: Vec<u64>,
    pub active_files: usize,
    pub active_dirs: usize,
    pub tombstones: usize,
    pub last_scan_ms: f64,
}

impl Default for ArenaState {
    fn default() -> Self {
        Self::new()
    }
}

impl ArenaState {
    pub fn new() -> Self {
        Self {
            dirs: DirTable::with_capacity(4096),
            records: Vec::with_capacity(32768),
            stat_metas: Vec::new(),
            name_slab: Utf8Slab::with_capacity(1024 * 1024),
            cold_slab: Utf8Slab::with_capacity(64 * 1024),
            cold_metas: Vec::new(),
            cold_map: HashMap::new(),
            record_buckets: vec![EMPTY_BUCKET; 65536],
            exts: ExtTable::default(),
            mmap_base: None,
            mmap_tombstones: Arc::new(Vec::new()),
            mmap_reconcile_pending: Vec::new(),
            active_files: 0,
            active_dirs: 0,
            tombstones: 0,
            last_scan_ms: 0.0,
        }
    }

    /// Zero-allocation placeholder used to drop old buffers before allocating a replacement arena.
    pub fn empty() -> Self {
        Self {
            dirs: DirTable::empty(),
            records: Vec::new(),
            stat_metas: Vec::new(),
            name_slab: Utf8Slab::default(),
            cold_slab: Utf8Slab::default(),
            cold_metas: Vec::new(),
            cold_map: HashMap::new(),
            record_buckets: Vec::new(),
            exts: ExtTable::default(),
            mmap_base: None,
            mmap_tombstones: Arc::new(Vec::new()),
            mmap_reconcile_pending: Vec::new(),
            active_files: 0,
            active_dirs: 0,
            tombstones: 0,
            last_scan_ms: 0.0,
        }
    }

    /// Mounts a validated zero-copy `MmapArenaBase` with an empty CoW delta overlay (zero record copies).
    pub fn from_mmap_base(base: Arc<MmapArenaBase>) -> Self {
        let active_files = base.active_files;
        let active_dirs = base.active_dirs;
        let last_scan_ms = base.last_scan_ms;
        Self {
            dirs: DirTable::empty(),
            records: Vec::new(),
            stat_metas: Vec::new(),
            name_slab: Utf8Slab::default(),
            cold_slab: Utf8Slab::default(),
            cold_metas: Vec::new(),
            cold_map: HashMap::new(),
            record_buckets: Vec::new(),
            exts: ExtTable::default(),
            mmap_base: Some(base),
            mmap_tombstones: Arc::new(Vec::new()),
            mmap_reconcile_pending: Vec::new(),
            active_files,
            active_dirs,
            tombstones: 0,
            last_scan_ms,
        }
    }

    pub fn with_exact_capacity(
        expected_records: usize,
        expected_name_bytes: usize,
        expected_dirs: usize,
    ) -> Self {
        let bucket_len = expected_records
            .saturating_mul(2)
            .checked_next_power_of_two()
            .unwrap_or(65536)
            .max(16);
        Self {
            dirs: DirTable::with_capacity(expected_dirs.max(16)),
            records: Vec::with_capacity(expected_records),
            stat_metas: Vec::new(),
            name_slab: Utf8Slab::with_capacity(expected_name_bytes.max(1024)),
            cold_slab: Utf8Slab::with_capacity(if expected_records > 0 { 4096 } else { 0 }),
            cold_metas: Vec::new(),
            cold_map: HashMap::new(),
            record_buckets: vec![EMPTY_BUCKET; bucket_len],
            exts: ExtTable::default(),
            mmap_base: None,
            mmap_tombstones: Arc::new(Vec::new()),
            mmap_reconcile_pending: Vec::new(),
            active_files: 0,
            active_dirs: 0,
            tombstones: 0,
            last_scan_ms: 0.0,
        }
    }

    pub fn shrink_to_fit(&mut self) {
        self.dirs.shrink_to_fit();
        self.records.shrink_to_fit();
        self.stat_metas.shrink_to_fit();
        self.name_slab.shrink_to_fit();
        self.cold_slab.shrink_to_fit();
        self.cold_metas.shrink_to_fit();
        self.cold_map.shrink_to_fit();
        self.exts.shrink_to_fit();

        let needed_buckets = self
            .records
            .len()
            .saturating_mul(2)
            .checked_next_power_of_two()
            .unwrap_or(self.record_buckets.len())
            .max(16);
        if needed_buckets < self.record_buckets.len() && self.record_buckets.len() > 65536 {
            self.record_buckets = vec![EMPTY_BUCKET; needed_buckets];
            self.rehash_record_buckets();
        } else {
            self.record_buckets.shrink_to_fit();
        }
    }

    pub fn shrink_oversized_if_needed(&mut self) {
        let records_bloated = self.records.capacity() > 65_536
            && self.records.capacity() > self.records.len().saturating_add(self.records.len() / 2);
        let slab_bloated = self.name_slab.capacity() > 2 * 1024 * 1024
            && self.name_slab.capacity()
                > self
                    .name_slab
                    .len()
                    .saturating_add(self.name_slab.len() / 2);
        let buckets_bloated = self.record_buckets.len() > 65_536
            && self.records.len().saturating_mul(4) <= self.record_buckets.len();
        if records_bloated || slab_bloated || buckets_bloated {
            self.shrink_to_fit();
        }
    }

    pub fn clear(&mut self) {
        self.dirs.clear();
        self.records.clear();
        self.stat_metas.clear();
        self.name_slab.clear();
        self.cold_slab.clear();
        self.cold_metas.clear();
        self.cold_map.clear();
        self.record_buckets.fill(EMPTY_BUCKET);
        self.exts.clear();
        self.mmap_base = None;
        self.mmap_tombstones = Arc::new(Vec::new());
        self.mmap_reconcile_pending.clear();
        self.active_files = 0;
        self.active_dirs = 0;
        self.tombstones = 0;
        self.last_scan_ms = 0.0;
    }

    #[inline]
    pub fn is_mmap_backed(&self) -> bool {
        self.mmap_base.is_some()
    }

    #[inline]
    pub fn mmap_bytes(&self) -> usize {
        self.mmap_base.as_ref().map_or(0, |b| b.map_len())
    }

    #[inline]
    pub fn mmap_record_count(&self) -> usize {
        self.mmap_base.as_ref().map_or(0, |b| b.records().len())
    }

    #[inline]
    pub fn total_record_slots(&self) -> usize {
        self.mmap_record_count() + self.records.len()
    }

    #[inline]
    pub fn overlay_active_count(&self) -> usize {
        self.records.iter().filter(|r| !r.is_deleted()).count()
    }

    #[inline]
    pub fn is_mmap_tombstoned(&self, base_idx: usize) -> bool {
        let word_idx = base_idx >> 6;
        self.mmap_tombstones
            .get(word_idx)
            .is_some_and(|w| (w & (1u64 << (base_idx & 63))) != 0)
    }

    #[inline]
    fn is_mmap_reconcile_pending(&self, base_idx: usize) -> bool {
        let word_idx = base_idx >> 6;
        self.mmap_reconcile_pending
            .get(word_idx)
            .is_some_and(|w| (w & (1u64 << (base_idx & 63))) != 0)
    }

    fn set_mmap_tombstone(&mut self, base_idx: usize, mark_pending: bool) -> bool {
        let Some(ref base) = self.mmap_base else {
            return false;
        };
        let base_len = base.records().len();
        let Some(rec) = base.records().get(base_idx) else {
            return false;
        };
        let is_dir = rec.is_dir();
        if rec.is_deleted() || self.is_mmap_tombstoned(base_idx) {
            return false;
        }
        let word_count = base_len.div_ceil(64);
        let word_idx = base_idx >> 6;
        let bit = 1u64 << (base_idx & 63);
        let words = Arc::make_mut(&mut self.mmap_tombstones);
        if words.len() < word_count {
            words.resize(word_count, 0);
        }
        words[word_idx] |= bit;
        if mark_pending {
            if self.mmap_reconcile_pending.len() < word_count {
                self.mmap_reconcile_pending.resize(word_count, 0);
            }
            self.mmap_reconcile_pending[word_idx] |= bit;
        }
        self.tombstones += 1;
        if is_dir {
            self.active_dirs = self.active_dirs.saturating_sub(1);
        } else {
            self.active_files = self.active_files.saturating_sub(1);
        }
        true
    }

    fn clear_mmap_pending_bit(&mut self, base_idx: usize) {
        let word_idx = base_idx >> 6;
        if let Some(w) = self.mmap_reconcile_pending.get_mut(word_idx) {
            *w &= !(1u64 << (base_idx & 63));
        }
    }

    fn revive_mmap_pending(&mut self, base_idx: usize) {
        let Some(ref base) = self.mmap_base else {
            return;
        };
        let Some(rec) = base.records().get(base_idx) else {
            return;
        };
        let is_dir = rec.is_dir();
        let word_idx = base_idx >> 6;
        let bit = 1u64 << (base_idx & 63);
        if self.is_mmap_tombstoned(base_idx) {
            let words = Arc::make_mut(&mut self.mmap_tombstones);
            if let Some(w) = words.get_mut(word_idx) {
                *w &= !bit;
            }
            self.tombstones = self.tombstones.saturating_sub(1);
            if is_dir {
                self.active_dirs += 1;
            } else {
                self.active_files += 1;
            }
        }
        self.clear_mmap_pending_bit(base_idx);
    }

    pub fn memory_bytes(&self) -> usize {
        self.records.capacity() * std::mem::size_of::<HotRecord>()
            + self.stat_metas.capacity() * std::mem::size_of::<FileStatMeta>()
            + self.name_slab.capacity()
            + self.cold_slab.capacity()
            + self.cold_metas.capacity() * std::mem::size_of::<ColdMeta>()
            + self.cold_map.capacity() * 12
            + self.record_buckets.capacity() * std::mem::size_of::<u32>()
            + self.dirs.memory_bytes()
            + self.exts.memory_bytes()
            + self.mmap_tombstones.capacity() * std::mem::size_of::<u64>()
            + self
                .mmap_base
                .as_ref()
                .map_or(0, |b| b.heap_overhead_bytes())
    }

    #[inline]
    pub fn stat_meta(&self, rec_idx: usize) -> Option<FileStatMeta> {
        self.stat_metas
            .get(rec_idx)
            .copied()
            .filter(|meta| meta.has_meta != 0)
    }

    #[inline]
    fn set_stat_meta(&mut self, rec_idx: usize, size: u64, ctime_sec: u32, has_meta: bool) {
        if !has_meta {
            if let Some(slot) = self.stat_metas.get_mut(rec_idx) {
                *slot = FileStatMeta::default();
            }
            return;
        }
        if self.stat_metas.len() <= rec_idx {
            self.stat_metas
                .resize(self.records.len().max(rec_idx + 1), FileStatMeta::default());
        }
        self.stat_metas[rec_idx] = FileStatMeta {
            size,
            ctime_sec,
            has_meta: 1,
            _pad: [0; 3],
        };
    }

    #[inline]
    pub fn name_bytes(&self, rec: &HotRecord) -> &[u8] {
        self.name_slab.get_bytes(rec.name_off, rec.name_len)
    }

    #[inline]
    pub fn name_str(&self, rec: &HotRecord) -> &str {
        self.name_slab.get_str(rec.name_off, rec.name_len)
    }

    #[inline]
    pub fn full_path_char_mask(&self, rec: &HotRecord) -> u64 {
        rec.char_mask | self.dirs.path_mask(rec.dir_id)
    }

    #[inline]
    pub fn cold_meta(&self, rec_idx: usize) -> Option<&ColdMeta> {
        let cold_idx = *self.cold_map.get(&(rec_idx as u32))?;
        self.cold_metas.get(cold_idx as usize)
    }

    #[inline]
    pub fn lower_str(&self, rec: &HotRecord, rec_idx: usize) -> &str {
        if !rec.has_lower() {
            return self.name_str(rec);
        }
        if let Some(meta) = self.cold_meta(rec_idx)
            && meta.lower_len > 0
        {
            return self.cold_slab.get_str(meta.lower_off, meta.lower_len);
        }
        self.name_str(rec)
    }

    #[inline]
    pub fn py_init_str(&self, rec: &HotRecord, rec_idx: usize) -> &str {
        if !rec.has_pinyin() {
            return "";
        }
        let Some(meta) = self.cold_meta(rec_idx) else {
            return "";
        };
        if meta.py_init_len == 0 {
            return "";
        }
        self.cold_slab.get_str(meta.py_init_off, meta.py_init_len)
    }

    #[inline]
    pub fn py_full_str(&self, rec: &HotRecord, rec_idx: usize) -> &str {
        if !rec.has_pinyin() {
            return "";
        }
        let Some(meta) = self.cold_meta(rec_idx) else {
            return "";
        };
        if meta.py_full_len == 0 {
            return "";
        }
        self.cold_slab.get_str(meta.py_full_off, meta.py_full_len)
    }

    pub fn try_reserve_additional_records(&mut self, additional: usize) -> Result<(), String> {
        self.records
            .try_reserve(additional)
            .map_err(|e| format!("Arena records allocation failed: {e}"))?;
        let name_est = additional
            .checked_mul(24)
            .ok_or_else(|| "Arena name_slab reservation overflow".to_string())?;
        self.name_slab.try_reserve(name_est)?;
        let projected_total = self.records.len().saturating_add(additional);
        let doubled = projected_total
            .checked_mul(2)
            .ok_or_else(|| "Arena record_buckets capacity overflow".to_string())?;
        let needed_buckets = doubled
            .checked_next_power_of_two()
            .ok_or_else(|| "Arena record_buckets power-of-two overflow".to_string())?
            .max(16);
        if needed_buckets > self.record_buckets.len() {
            self.record_buckets
                .try_reserve(needed_buckets - self.record_buckets.len())
                .map_err(|e| format!("Arena record_buckets allocation failed: {e}"))?;
            self.record_buckets.resize(needed_buckets, EMPTY_BUCKET);
            self.rehash_record_buckets();
        }
        Ok(())
    }

    pub fn try_reserve_for_records(&mut self, expected: usize) -> Result<(), String> {
        let additional = expected.saturating_sub(self.records.len());
        self.try_reserve_additional_records(additional)
    }

    pub fn reserve_additional_records(&mut self, additional: usize) {
        let _ = self.try_reserve_additional_records(additional);
    }

    pub fn reserve_for_records(&mut self, expected: usize) {
        let _ = self.try_reserve_for_records(expected);
    }

    pub fn replace_all(&mut self, entries: Vec<RawScannedEntry>, scan_ms: f64) {
        let total_name_bytes: usize = entries.iter().map(|e| e.name.len()).sum();
        let entry_count = entries.len();
        *self = ArenaState::empty();
        *self = ArenaState::with_exact_capacity(entry_count, total_name_bytes, 64);
        self.last_scan_ms = scan_ms;
        for entry in entries {
            self.upsert(&entry.dir, &entry.name, entry.is_dir, entry.mtime_sec);
        }
        self.shrink_to_fit();
    }

    /// Replaces the entire arena directly from directory-grouped scan batches,
    /// freeing old buffers first and interning each directory only once per group.
    pub fn replace_from_groups(&mut self, groups: Vec<ScannedDirGroup>, scan_ms: f64) {
        let total_entries: usize = groups.iter().map(ScannedDirGroup::len).sum();
        let total_name_bytes: usize = groups.iter().map(ScannedDirGroup::name_bytes_len).sum();
        let est_dirs = groups.len().max(64);
        // Drop existing buffers before allocating the replacement arena to avoid 2x peak RSS.
        *self = ArenaState::empty();
        *self = ArenaState::with_exact_capacity(total_entries, total_name_bytes, est_dirs);
        self.last_scan_ms = scan_ms;
        for group in groups {
            if group.is_empty() {
                continue;
            }
            let Ok(dir_id) = self.dirs.try_intern_dir(&group.dir) else {
                continue;
            };
            for (name, is_dir, mtime_sec, size, ctime_sec, has_meta) in group.iter_with_meta() {
                self.upsert_with_dir_id_and_meta_tracked(
                    dir_id, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
                );
            }
        }
        self.shrink_to_fit();
    }

    /// Upserts directory-grouped scan batches into the existing arena without
    /// clearing unrelated roots, interning each directory only once per group.
    pub fn upsert_from_groups(&mut self, groups: &[ScannedDirGroup]) -> usize {
        let mut upserted = 0usize;
        let total_entries: usize = groups.iter().map(ScannedDirGroup::len).sum();
        let expected_net_new = total_entries.saturating_sub(self.tombstones);
        if expected_net_new > 0 {
            self.reserve_additional_records(expected_net_new);
        }
        if self.dirs.is_empty() && !groups.is_empty() {
            self.dirs.reserve_buckets_for(groups.len());
        }
        for group in groups {
            if group.is_empty() {
                continue;
            }
            if self.mmap_base.is_some() {
                for (name, is_dir, mtime_sec, size, ctime_sec, has_meta) in group.iter_with_meta() {
                    let _ = self.upsert_with_path_and_meta_tracked(
                        &group.dir, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
                    );
                    upserted += 1;
                }
                continue;
            }
            let Ok(dir_id) = self.dirs.try_intern_dir(&group.dir) else {
                continue;
            };
            for (name, is_dir, mtime_sec, size, ctime_sec, has_meta) in group.iter_with_meta() {
                self.upsert_with_dir_id_and_meta_tracked(
                    dir_id, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
                );
                upserted += 1;
            }
        }
        upserted
    }

    /// Reconciles invalidated prefixes against freshly scanned directory groups in place,
    /// consuming and dropping `groups`/`extra_upserts` before compaction so peak RSS never
    /// holds scanned batches alongside a compaction copy and unchanged revivals never
    /// over-reserve buffers or report spurious mutations.
    pub fn reconcile_groups(
        &mut self,
        removed_prefixes: &[String],
        removed_paths: &[String],
        groups: Vec<ScannedDirGroup>,
        extra_upserts: Vec<RawScannedEntry>,
        scan_ms: f64,
    ) -> ReconcileGroupsOutcome {
        let outcome = self.reconcile_groups_without_compaction(
            removed_prefixes,
            removed_paths,
            groups,
            extra_upserts,
            scan_ms,
        );
        self.compact_if_needed();
        outcome
    }

    /// Reconciles invalidated prefixes and freshly scanned directory groups without running
    /// tombstone compaction inline, allowing callers to run `build_compacted_clone()` off-lock.
    pub fn reconcile_groups_without_compaction(
        &mut self,
        removed_prefixes: &[String],
        removed_paths: &[String],
        groups: Vec<ScannedDirGroup>,
        extra_upserts: Vec<RawScannedEntry>,
        scan_ms: f64,
    ) -> ReconcileGroupsOutcome {
        let mut pending_marked = self.remove_prefixes_internal(removed_prefixes, true);
        for p in removed_paths {
            pending_marked += usize::from(self.remove_full_path_internal(p, true));
        }

        let total_entries: usize = groups.iter().map(ScannedDirGroup::len).sum();
        let expected_net_new = total_entries.saturating_sub(pending_marked);
        if expected_net_new > 0 {
            self.reserve_additional_records(expected_net_new);
        }
        if self.dirs.is_empty() && !groups.is_empty() {
            self.dirs.reserve_buckets_for(groups.len());
        }

        let mut scanned_count = 0usize;
        let mut revived_pending = 0usize;
        let mut mutated_count = 0usize;

        for group in groups {
            if group.is_empty() {
                continue;
            }
            if self.mmap_base.is_some() {
                for (name, is_dir, mtime_sec, size, ctime_sec, has_meta) in group.iter_with_meta() {
                    scanned_count += 1;
                    match self.upsert_with_path_and_meta_tracked(
                        &group.dir, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
                    ) {
                        UpsertOutcome::RevivedPendingUnchanged => revived_pending += 1,
                        UpsertOutcome::RevivedPendingChanged => {
                            revived_pending += 1;
                            mutated_count += 1;
                        }
                        UpsertOutcome::UpdatedChanged | UpsertOutcome::Inserted => {
                            mutated_count += 1;
                        }
                        UpsertOutcome::UpdatedUnchanged | UpsertOutcome::Ignored => {}
                    }
                }
                continue;
            }
            let Ok(dir_id) = self.dirs.try_intern_dir(&group.dir) else {
                continue;
            };
            for (name, is_dir, mtime_sec, size, ctime_sec, has_meta) in group.iter_with_meta() {
                scanned_count += 1;
                match self.upsert_with_dir_id_and_meta_tracked(
                    dir_id, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
                ) {
                    UpsertOutcome::RevivedPendingUnchanged => revived_pending += 1,
                    UpsertOutcome::RevivedPendingChanged => {
                        revived_pending += 1;
                        mutated_count += 1;
                    }
                    UpsertOutcome::UpdatedChanged | UpsertOutcome::Inserted => {
                        mutated_count += 1;
                    }
                    UpsertOutcome::UpdatedUnchanged | UpsertOutcome::Ignored => {}
                }
            }
            // Each `group` is dropped at loop end before moving on or compacting.
        }

        for entry in extra_upserts {
            match self.upsert_tracked(&entry.dir, &entry.name, entry.is_dir, entry.mtime_sec) {
                UpsertOutcome::RevivedPendingUnchanged => revived_pending += 1,
                UpsertOutcome::RevivedPendingChanged => {
                    revived_pending += 1;
                    mutated_count += 1;
                }
                UpsertOutcome::UpdatedChanged | UpsertOutcome::Inserted => {
                    mutated_count += 1;
                }
                UpsertOutcome::UpdatedUnchanged | UpsertOutcome::Ignored => {}
            }
        }

        let net_pending_removed = pending_marked.saturating_sub(revived_pending);
        mutated_count += net_pending_removed;
        if net_pending_removed > 0 {
            for rec in &mut self.records {
                if rec.is_reconcile_pending() {
                    rec.set_reconcile_pending(false);
                }
            }
        }
        self.mmap_reconcile_pending.clear();

        self.last_scan_ms = scan_ms;

        ReconcileGroupsOutcome {
            scanned_count,
            mutated_count,
        }
    }

    pub fn has_dir_and_name(&self, dir: &str, name: &str) -> bool {
        if let Some(dir_id) = self.dirs.lookup(dir) {
            let key_hash = hash_dir_id_and_name(dir_id, name.as_bytes());
            if let Some(idx) = self.find_record_bucket(dir_id, name.as_bytes(), key_hash) {
                return !self.records[idx as usize].is_deleted();
            }
        }
        if let Some(ref base) = self.mmap_base
            && let Some(base_idx) = base.lookup_dir_and_name(dir, name)
        {
            return !base.records()[base_idx].is_deleted() && !self.is_mmap_tombstoned(base_idx);
        }
        false
    }

    pub fn upsert(&mut self, dir: &str, name: &str, is_dir: bool, mtime_sec: u32) {
        let _ = self.upsert_tracked(dir, name, is_dir, mtime_sec);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_with_path_and_meta_tracked(
        &mut self,
        dir: &str,
        name: &str,
        is_dir: bool,
        mtime_sec: u32,
        size: u64,
        ctime_sec: u32,
        has_meta: bool,
    ) -> UpsertOutcome {
        if name.is_empty() || name.len() > u16::MAX as usize {
            return UpsertOutcome::Ignored;
        }
        let mut mmap_was_pending = false;
        let mut mmap_existed_live = false;
        if let Some(ref base) = self.mmap_base
            && let Some(base_idx) = base.lookup_dir_and_name(dir, name)
        {
            let base_rec = base.records()[base_idx];
            if !base_rec.is_deleted() {
                let is_tombstoned = self.is_mmap_tombstoned(base_idx);
                let is_pending = self.is_mmap_reconcile_pending(base_idx);
                let meta_matches = !has_meta
                    || base
                        .stat_meta(base_idx)
                        .is_some_and(|m| m.size == size && m.ctime_sec == ctime_sec);
                let unchanged =
                    base_rec.is_dir() == is_dir && base_rec.mtime_sec == mtime_sec && meta_matches;

                if is_pending {
                    if unchanged {
                        self.revive_mmap_pending(base_idx);
                        return UpsertOutcome::RevivedPendingUnchanged;
                    }
                    self.clear_mmap_pending_bit(base_idx);
                    mmap_was_pending = true;
                } else if !is_tombstoned {
                    if unchanged {
                        return UpsertOutcome::UpdatedUnchanged;
                    }
                    self.set_mmap_tombstone(base_idx, false);
                    mmap_existed_live = true;
                }
            }
        }

        let Ok(dir_id) = self.dirs.try_intern_dir(dir) else {
            return UpsertOutcome::Ignored;
        };
        let outcome = self.upsert_with_dir_id_and_meta_tracked(
            dir_id, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
        );
        if mmap_was_pending {
            UpsertOutcome::RevivedPendingChanged
        } else if mmap_existed_live && matches!(outcome, UpsertOutcome::Inserted) {
            UpsertOutcome::UpdatedChanged
        } else {
            outcome
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_with_meta(
        &mut self,
        dir: &str,
        name: &str,
        is_dir: bool,
        mtime_sec: u32,
        size: u64,
        ctime_sec: u32,
        has_meta: bool,
    ) {
        let _ = self.upsert_with_path_and_meta_tracked(
            dir, name, is_dir, mtime_sec, size, ctime_sec, has_meta,
        );
    }

    pub fn upsert_tracked(
        &mut self,
        dir: &str,
        name: &str,
        is_dir: bool,
        mtime_sec: u32,
    ) -> UpsertOutcome {
        self.upsert_with_path_and_meta_tracked(dir, name, is_dir, mtime_sec, 0, 0, false)
    }

    pub fn upsert_with_dir_id(&mut self, dir_id: u32, name: &str, is_dir: bool, mtime_sec: u32) {
        let _ = self.upsert_with_dir_id_tracked(dir_id, name, is_dir, mtime_sec);
    }

    pub fn upsert_with_dir_id_tracked(
        &mut self,
        dir_id: u32,
        name: &str,
        is_dir: bool,
        mtime_sec: u32,
    ) -> UpsertOutcome {
        self.upsert_with_dir_id_and_meta_tracked(dir_id, name, is_dir, mtime_sec, 0, 0, false)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_with_dir_id_and_meta_tracked(
        &mut self,
        dir_id: u32,
        name: &str,
        is_dir: bool,
        mtime_sec: u32,
        size: u64,
        ctime_sec: u32,
        has_meta: bool,
    ) -> UpsertOutcome {
        if name.is_empty() || name.len() > u16::MAX as usize {
            return UpsertOutcome::Ignored;
        }
        let key_hash = hash_dir_id_and_name(dir_id, name.as_bytes());
        if let Some(existing_idx) = self.find_record_bucket(dir_id, name.as_bytes(), key_hash) {
            let ext_id = if is_dir {
                EXT_NONE
            } else {
                self.exts.intern_file_name_ext(name)
            };
            let existing_slot = existing_idx as usize;
            let existing = &mut self.records[existing_slot];
            let was_deleted = existing.is_deleted();
            let was_pending = existing.is_reconcile_pending();
            let prev_is_dir = existing.is_dir();
            let prev_mtime = existing.mtime_sec;
            if was_pending {
                existing.set_reconcile_pending(false);
            }
            if was_deleted {
                existing.set_deleted(false);
                self.tombstones = self.tombstones.saturating_sub(1);
                if is_dir {
                    self.active_dirs += 1;
                } else {
                    self.active_files += 1;
                }
            } else if prev_is_dir != is_dir {
                if prev_is_dir {
                    self.active_dirs = self.active_dirs.saturating_sub(1);
                    self.active_files += 1;
                } else {
                    self.active_files = self.active_files.saturating_sub(1);
                    self.active_dirs += 1;
                }
            }
            existing.set_is_dir(is_dir);
            existing.set_ext_id(ext_id);
            existing.mtime_sec = mtime_sec;
            if has_meta {
                self.set_stat_meta(existing_slot, size, ctime_sec, true);
            }
            let metadata_changed = prev_is_dir != is_dir || prev_mtime != mtime_sec;
            return if was_pending {
                if metadata_changed {
                    UpsertOutcome::RevivedPendingChanged
                } else {
                    UpsertOutcome::RevivedPendingUnchanged
                }
            } else if was_deleted || metadata_changed {
                UpsertOutcome::UpdatedChanged
            } else {
                UpsertOutcome::UpdatedUnchanged
            };
        }

        let Some((name_off, name_len)) = self.name_slab.append_str(name) else {
            return UpsertOutcome::Ignored;
        };

        let is_ascii = name.is_ascii();
        // HotRecord.char_mask stores pure filename + lowercase + pinyin bits so non-path
        // scans maintain high bitmap selectivity; full ancestor directory bits live on
        // `DirNode.path_mask` and are combined with per-dir caching in `scorer.rs`.
        let mut char_mask = compute_char_mask_bytes(name.as_bytes());
        let mut has_lower = false;
        let mut has_pinyin = false;

        if !is_ascii {
            let mut lower_off = 0u32;
            let mut lower_len = 0u16;
            let mut py_init_off = 0u32;
            let mut py_init_len = 0u16;
            let mut py_full_off = 0u32;
            let mut py_full_len = 0u16;

            let lower = name.to_lowercase();
            if lower != name
                && let Some((off, len)) = self.cold_slab.append_str(&lower)
            {
                lower_off = off;
                lower_len = len;
                has_lower = true;
                char_mask |= compute_char_mask_bytes(lower.as_bytes());
            }

            if contains_cjk(name) {
                let proj = build_pinyin_projection(name);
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
                    has_pinyin = true;
                    char_mask |= compute_char_mask_bytes(proj.full.as_bytes());
                }
            }

            if has_lower || has_pinyin {
                let cold_idx = self.cold_metas.len() as u32;
                self.cold_metas.push(ColdMeta {
                    lower_off,
                    py_init_off,
                    py_full_off,
                    lower_len,
                    py_init_len,
                    py_full_len,
                    _pad: 0,
                });
                self.cold_map.insert(self.records.len() as u32, cold_idx);
            }
        }

        let ext_id = if is_dir {
            EXT_NONE
        } else {
            self.exts.intern_file_name_ext(name)
        };

        let idx = self.records.len() as u32;
        self.records.push(HotRecord {
            char_mask,
            mtime_sec,
            dir_id,
            name_off,
            name_len,
            flags: HotRecord::pack_flags(is_dir, false, is_ascii, has_lower, has_pinyin, ext_id),
        });
        if has_meta || !self.stat_metas.is_empty() {
            self.set_stat_meta(idx as usize, size, ctime_sec, has_meta);
        }
        self.insert_record_bucket(idx, key_hash);
        if is_dir {
            self.active_dirs += 1;
        } else {
            self.active_files += 1;
        }
        UpsertOutcome::Inserted
    }

    pub fn has_full_path(&self, full_path: &str) -> bool {
        let p = Path::new(full_path);
        let Some(name_os) = p.file_name() else {
            return false;
        };
        let dir = p.parent().map(|d| d.to_string_lossy()).unwrap_or_default();
        let name = name_os.to_string_lossy();
        self.has_dir_and_name(&dir, &name)
    }

    pub fn remove_full_path(&mut self, full_path: &str) -> bool {
        self.remove_full_path_internal(full_path, false)
    }

    fn remove_full_path_internal(&mut self, full_path: &str, mark_pending: bool) -> bool {
        let p = Path::new(full_path);
        let Some(name_os) = p.file_name() else {
            return false;
        };
        let dir = p.parent().map(|d| d.to_string_lossy()).unwrap_or_default();
        let name = name_os.to_string_lossy();
        let mut removed = false;
        if let Some(dir_id) = self.dirs.lookup(&dir) {
            let key_hash = hash_dir_id_and_name(dir_id, name.as_bytes());
            if let Some(idx) = self.find_record_bucket(dir_id, name.as_bytes(), key_hash) {
                let rec = &mut self.records[idx as usize];
                if !rec.is_deleted() {
                    rec.set_deleted(true);
                    if mark_pending {
                        rec.set_reconcile_pending(true);
                    }
                    self.tombstones += 1;
                    if rec.is_dir() {
                        self.active_dirs = self.active_dirs.saturating_sub(1);
                    } else {
                        self.active_files = self.active_files.saturating_sub(1);
                    }
                    removed = true;
                }
            }
        }
        if let Some(base_idx) = self
            .mmap_base
            .as_ref()
            .and_then(|b| b.lookup_dir_and_name(&dir, &name))
            && self.set_mmap_tombstone(base_idx, mark_pending)
        {
            removed = true;
        }
        removed
    }

    pub fn remove_prefix(&mut self, prefix_path: &str) -> usize {
        self.remove_prefix_slices(&[prefix_path], false)
    }

    /// Removes all records under any of `prefix_paths` in a single pass over
    /// `self.dirs` and a single pass over `self.records`, avoiding O(P * N)
    /// scans when reconciling multiple invalidated subtrees.
    pub fn remove_prefixes(&mut self, prefix_paths: &[String]) -> usize {
        self.remove_prefixes_internal(prefix_paths, false)
    }

    fn remove_prefixes_internal(&mut self, prefix_paths: &[String], mark_pending: bool) -> usize {
        if prefix_paths.is_empty() {
            return 0;
        }
        let slices: Vec<&str> = prefix_paths.iter().map(String::as_str).collect();
        self.remove_prefix_slices(&slices, mark_pending)
    }

    fn remove_prefix_slices(&mut self, prefix_paths: &[&str], mark_pending: bool) -> usize {
        if prefix_paths.is_empty() {
            return 0;
        }
        let mut seen_cleans: HashSet<&str> = HashSet::with_capacity(prefix_paths.len());
        let mut cleans: Vec<&str> = Vec::with_capacity(prefix_paths.len());
        let mut has_root_clean = false;
        let mut known_clean_ids: Vec<u32> = Vec::new();
        let mut fallback_cleans: Vec<&str> = Vec::new();

        for raw in prefix_paths {
            let clean = raw.trim_end_matches(['/', '\\']);
            if !seen_cleans.insert(clean) {
                continue;
            }
            cleans.push(clean);
            if clean.is_empty() {
                has_root_clean = true;
            } else if let Some(clean_id) = self.dirs.lookup(clean) {
                known_clean_ids.push(clean_id);
            } else {
                fallback_cleans.push(clean);
            }
        }

        let mut affected_dirs = HashSet::new();
        let mut dir_buf = String::new();
        let min_fallback_len = fallback_cleans
            .iter()
            .map(|c| c.len())
            .min()
            .unwrap_or(usize::MAX);

        for dir_id in 0..self.dirs.len() {
            let d_id = dir_id as u32;
            if has_root_clean
                && (self.dirs.full_len(d_id) == 0 || self.dirs.starts_with_slash(d_id))
            {
                affected_dirs.insert(d_id);
                continue;
            }
            if known_clean_ids
                .iter()
                .any(|&clean_id| self.dirs.is_self_or_ancestor(d_id, clean_id))
            {
                affected_dirs.insert(d_id);
                continue;
            }
            if !fallback_cleans.is_empty() && self.dirs.full_len(d_id) >= min_fallback_len {
                self.dirs.write_dir_to(d_id, &mut dir_buf);
                let matched = fallback_cleans.iter().any(|clean| {
                    dir_buf == *clean
                        || (dir_buf.starts_with(clean)
                            && matches!(
                                dir_buf.as_bytes().get(clean.len()),
                                Some(b'/') | Some(b'\\')
                            ))
                });
                if matched {
                    affected_dirs.insert(d_id);
                }
            }
        }

        let mut removed = 0usize;
        for clean in &cleans {
            if !clean.is_empty() {
                removed += usize::from(self.remove_full_path_internal(clean, mark_pending));
            }
        }
        if !affected_dirs.is_empty() {
            for rec in &mut self.records {
                if !rec.is_deleted() && affected_dirs.contains(&rec.dir_id) {
                    rec.set_deleted(true);
                    if mark_pending {
                        rec.set_reconcile_pending(true);
                    }
                    self.tombstones += 1;
                    removed += 1;
                    if rec.is_dir() {
                        self.active_dirs = self.active_dirs.saturating_sub(1);
                    } else {
                        self.active_files = self.active_files.saturating_sub(1);
                    }
                }
            }
        }

        // Also tombstone any matching records in the immutable `mmap_base`.
        if let Some(base) = self.mmap_base.as_ref().map(Arc::clone) {
            let mut base_known_ids: Vec<u32> = Vec::new();
            let mut base_fallback_cleans: Vec<&str> = Vec::new();
            for &clean in &cleans {
                if clean.is_empty() {
                    continue;
                }
                if let Some(cid) = base.lookup_dir(clean) {
                    base_known_ids.push(cid);
                } else {
                    base_fallback_cleans.push(clean);
                }
            }
            let min_base_fallback = base_fallback_cleans
                .iter()
                .map(|c| c.len())
                .min()
                .unwrap_or(usize::MAX);
            let mut base_affected_dirs = HashSet::new();
            let base_dir_count = base.dir_nodes().len();
            for dir_id in 0..base_dir_count {
                let d_id = dir_id as u32;
                if has_root_clean && (base.dir_full_len(d_id) == 0 || base.starts_with_slash(d_id))
                {
                    base_affected_dirs.insert(d_id);
                    continue;
                }
                if base_known_ids
                    .iter()
                    .any(|&cid| base.is_self_or_ancestor(d_id, cid))
                {
                    base_affected_dirs.insert(d_id);
                    continue;
                }
                if !base_fallback_cleans.is_empty() && base.dir_full_len(d_id) >= min_base_fallback
                {
                    base.write_dir_to(d_id, &mut dir_buf);
                    let matched = base_fallback_cleans.iter().any(|clean| {
                        dir_buf == *clean
                            || (dir_buf.starts_with(clean)
                                && matches!(
                                    dir_buf.as_bytes().get(clean.len()),
                                    Some(b'/') | Some(b'\\')
                                ))
                    });
                    if matched {
                        base_affected_dirs.insert(d_id);
                    }
                }
            }
            if !base_affected_dirs.is_empty() {
                for (base_idx, rec) in base.records().iter().enumerate() {
                    if !rec.is_deleted()
                        && base_affected_dirs.contains(&rec.dir_id)
                        && self.set_mmap_tombstone(base_idx, mark_pending)
                    {
                        removed += 1;
                    }
                }
            }
        }
        removed
    }

    pub fn needs_compaction(&self) -> bool {
        let total = self.total_record_slots();
        total > 0 && self.tombstones * 6 >= total
    }

    /// Materializes all active (non-tombstoned) records from both `mmap_base` and the CoW delta
    /// overlay into a clean, zero-tombstone in-memory `ArenaState`.
    pub fn materialize_compacted_copy(&self) -> ArenaState {
        let active_count = self.active_files + self.active_dirs;
        if active_count == 0 {
            let mut next = ArenaState::new();
            next.last_scan_ms = self.last_scan_ms;
            return next;
        }

        let mut active_name_bytes = 0usize;
        if let Some(ref base) = self.mmap_base {
            for (idx, rec) in base.records().iter().enumerate() {
                if !rec.is_deleted() && !self.is_mmap_tombstoned(idx) {
                    active_name_bytes += rec.name_len as usize;
                }
            }
        }
        for rec in &self.records {
            if !rec.is_deleted() {
                active_name_bytes += rec.name_len as usize;
            }
        }
        let base_dirs = self.mmap_base.as_ref().map_or(0, |b| b.dir_nodes().len());
        let est_dirs = (base_dirs + self.dirs.len()).min(active_count).max(64);
        let mut next = ArenaState::with_exact_capacity(active_count, active_name_bytes, est_dirs);
        next.last_scan_ms = self.last_scan_ms;

        let mut dir_buf = String::new();
        if let Some(ref base) = self.mmap_base {
            let mut last_old_dir = u32::MAX;
            let mut last_new_dir = u32::MAX;
            for (old_idx, rec) in base.records().iter().enumerate() {
                if rec.is_deleted() || self.is_mmap_tombstoned(old_idx) {
                    continue;
                }
                let new_dir_id = if rec.dir_id == last_old_dir {
                    last_new_dir
                } else {
                    base.write_dir_to(rec.dir_id, &mut dir_buf);
                    match next.dirs.try_intern_dir(&dir_buf) {
                        Ok(id) => {
                            last_old_dir = rec.dir_id;
                            last_new_dir = id;
                            id
                        }
                        Err(_) => continue,
                    }
                };
                let name = base.name_str(rec);
                if let Some(meta) = base.stat_meta(old_idx) {
                    next.upsert_with_dir_id_and_meta_tracked(
                        new_dir_id,
                        name,
                        rec.is_dir(),
                        rec.mtime_sec,
                        meta.size,
                        meta.ctime_sec,
                        true,
                    );
                } else {
                    next.upsert_with_dir_id(new_dir_id, name, rec.is_dir(), rec.mtime_sec);
                }
            }
        }

        let mut last_old_dir = u32::MAX;
        let mut last_new_dir = u32::MAX;
        for (old_idx, rec) in self.records.iter().enumerate() {
            if rec.is_deleted() {
                continue;
            }
            let new_dir_id = if rec.dir_id == last_old_dir {
                last_new_dir
            } else {
                self.dirs.write_dir_to(rec.dir_id, &mut dir_buf);
                match next.dirs.try_intern_dir(&dir_buf) {
                    Ok(id) => {
                        last_old_dir = rec.dir_id;
                        last_new_dir = id;
                        id
                    }
                    Err(_) => continue,
                }
            };
            let name = self.name_str(rec);
            if let Some(meta) = self.stat_meta(old_idx) {
                next.upsert_with_dir_id_and_meta_tracked(
                    new_dir_id,
                    name,
                    rec.is_dir(),
                    rec.mtime_sec,
                    meta.size,
                    meta.ctime_sec,
                    true,
                );
            } else {
                next.upsert_with_dir_id(new_dir_id, name, rec.is_dir(), rec.mtime_sec);
            }
        }
        next.shrink_to_fit();
        next
    }

    /// Builds a compacted copy of `self` without mutating `&self`, allowing callers
    /// using Arc-swap / CoW snapshots to compact off-lock without blocking concurrent readers.
    pub fn build_compacted_clone(&self) -> Option<ArenaState> {
        if !self.needs_compaction() {
            return None;
        }
        Some(self.materialize_compacted_copy())
    }

    pub fn compact_if_needed(&mut self) {
        if self.total_record_slots() == 0 {
            self.shrink_oversized_if_needed();
            return;
        }
        if !self.needs_compaction() {
            // Preserve standard Vec geometric growth headroom on additive incremental inserts
            // and small deltas; only reclaim capacity on real contraction/compaction paths.
            return;
        }
        if let Some(next) = self.build_compacted_clone() {
            *self = ArenaState::empty();
            *self = next;
        }
    }

    #[inline]
    pub fn find_record_bucket(&self, dir_id: u32, name_bytes: &[u8], key_hash: u64) -> Option<u32> {
        if self.record_buckets.is_empty() {
            return None;
        }
        let mask = self.record_buckets.len() - 1;
        let mut slot = (key_hash as usize) & mask;
        loop {
            let idx = self.record_buckets[slot];
            if idx == EMPTY_BUCKET {
                return None;
            }
            let rec = &self.records[idx as usize];
            if rec.dir_id == dir_id && self.name_bytes(rec) == name_bytes {
                return Some(idx);
            }
            slot = (slot + 1) & mask;
        }
    }

    #[inline]
    pub fn insert_record_bucket(&mut self, rec_idx: u32, key_hash: u64) {
        if (self.records.len() * 2) > self.record_buckets.len() {
            let new_len = (self.record_buckets.len() * 2).max(16);
            self.record_buckets.resize(new_len, EMPTY_BUCKET);
            self.rehash_record_buckets();
            return;
        }
        let mask = self.record_buckets.len() - 1;
        let mut slot = (key_hash as usize) & mask;
        while self.record_buckets[slot] != EMPTY_BUCKET {
            slot = (slot + 1) & mask;
        }
        self.record_buckets[slot] = rec_idx;
    }

    fn rehash_record_buckets(&mut self) {
        self.record_buckets.fill(EMPTY_BUCKET);
        let mask = self.record_buckets.len() - 1;
        for (idx, rec) in self.records.iter().enumerate() {
            let name_bytes = self.name_slab.get_bytes(rec.name_off, rec.name_len);
            let key_hash = hash_dir_id_and_name(rec.dir_id, name_bytes);
            let mut slot = (key_hash as usize) & mask;
            while self.record_buckets[slot] != EMPTY_BUCKET {
                slot = (slot + 1) & mask;
            }
            self.record_buckets[slot] = idx as u32;
        }
    }

    pub fn save_snapshot(&self, snapshot_path: &Path) -> Result<usize, String> {
        crate::snapshot::save_snapshot(self, snapshot_path)
    }

    pub fn save_snapshot_v4(&self, snapshot_path: &Path) -> Result<usize, String> {
        crate::snapshot_v4::save_snapshot_v4(self, snapshot_path)
    }

    pub fn load_snapshot(&mut self, snapshot_path: &Path) -> Result<usize, String> {
        crate::snapshot::load_snapshot(self, snapshot_path)
    }

    pub fn load_snapshot_mmap(
        &mut self,
        snapshot_path: &Path,
        options: crate::snapshot_v4::MmapLoadOptions,
    ) -> Result<usize, String> {
        let (next, info) = crate::snapshot::load_snapshot_mmap_standalone(snapshot_path, options)?;
        *self = next;
        Ok(info.active_count)
    }

    pub fn load_snapshot_standalone(
        snapshot_path: &Path,
    ) -> Result<(Self, crate::snapshot::SnapshotLoadInfo), String> {
        crate::snapshot::load_snapshot_standalone(snapshot_path)
    }

    pub fn load_snapshot_mmap_standalone(
        snapshot_path: &Path,
        options: crate::snapshot_v4::MmapLoadOptions,
    ) -> Result<(Self, crate::snapshot::SnapshotLoadInfo), String> {
        crate::snapshot::load_snapshot_mmap_standalone(snapshot_path, options)
    }
}

#[inline]
pub fn fnv1a_str(s: &str) -> u64 {
    fnv1a_bytes(s.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_record_size_is_24_bytes_and_handles_upsert_delete_has_path_and_compact() {
        assert_eq!(std::mem::size_of::<HotRecord>(), 24);

        let mut arena = ArenaState::new();
        arena.upsert("/Users/dev/project", "index.ts", false, 100);
        arena.upsert("/Users/dev/project/sub", "App.tsx", false, 200);
        arena.upsert("/Users/dev/project", "sub", true, 150);
        arena.upsert("/Users/dev/project/other", "keep.md", false, 300);

        assert!(arena.has_full_path("/Users/dev/project/index.ts"));
        assert!(arena.has_full_path("/Users/dev/project/sub/App.tsx"));
        assert!(!arena.has_full_path("/Users/dev/project/missing.ts"));

        // Prefix removal removes `/Users/dev/project/sub` and its children
        let removed = arena.remove_prefix("/Users/dev/project/sub");
        assert_eq!(removed, 2);
        assert!(!arena.has_full_path("/Users/dev/project/sub/App.tsx"));
        assert!(!arena.has_full_path("/Users/dev/project/sub"));
        assert!(arena.has_full_path("/Users/dev/project/index.ts"));

        // Force compaction
        arena.compact_if_needed();
        assert_eq!(arena.tombstones, 0);
        assert!(arena.has_full_path("/Users/dev/project/index.ts"));
        assert!(arena.has_full_path("/Users/dev/project/other/keep.md"));
        assert!(!arena.has_full_path("/Users/dev/project/sub/App.tsx"));

        // Re-upsert updates mtime cleanly
        arena.upsert("/Users/dev/project", "index.ts", false, 999);
        assert_eq!(arena.active_files, 2);
        assert!(arena.has_full_path("/Users/dev/project/index.ts"));
    }

    #[test]
    fn skips_lower_and_pinyin_slabs_for_pure_ascii() {
        let mut arena = ArenaState::new();
        arena.upsert("/tmp", "hello-world.ts", false, 1);
        assert_eq!(arena.cold_slab.len(), 0);
        assert_eq!(arena.cold_metas.len(), 0);

        arena.upsert("/tmp", "重庆报告.pdf", false, 2);
        assert_eq!(arena.cold_metas.len(), 1);
        // "重庆报告.pdf".to_lowercase() == "重庆报告.pdf", so lower is NOT duplicated
        assert!(!arena.records[1].has_lower());
        assert!(arena.records[1].has_pinyin());

        arena.upsert("/tmp", "重庆Report.pdf", false, 3);
        assert_eq!(arena.cold_metas.len(), 2);
        assert!(arena.records[2].has_lower());
        assert!(arena.records[2].has_pinyin());
    }

    #[test]
    fn remove_prefixes_and_upsert_from_groups_reconcile_in_single_pass() {
        use crate::scanner::ScannedGroupEntry;

        let mut arena = ArenaState::new();
        arena.upsert("/root/a", "old-a.ts", false, 10);
        arena.upsert("/root/a/deep", "nested.ts", false, 10);
        arena.upsert("/root/b", "old-b.ts", false, 10);
        arena.upsert("/root/c", "keep.ts", false, 10);

        let removed = arena.remove_prefixes(&[
            "/root/a".to_string(),
            "/root/a/deep".to_string(),
            "/root/b/".to_string(),
        ]);
        assert_eq!(removed, 3);
        assert!(!arena.has_full_path("/root/a/old-a.ts"));
        assert!(!arena.has_full_path("/root/a/deep/nested.ts"));
        assert!(!arena.has_full_path("/root/b/old-b.ts"));
        assert!(arena.has_full_path("/root/c/keep.ts"));

        let upserted = arena.upsert_from_groups(&[ScannedDirGroup::from_entries(
            "/root/a".to_string(),
            vec![ScannedGroupEntry {
                name: "fresh-a.ts".to_string(),
                is_dir: false,
                mtime_sec: 20,
            }],
        )]);
        assert_eq!(upserted, 1);
        assert!(arena.has_dir_and_name("/root/a", "fresh-a.ts"));
        assert!(arena.has_full_path("/root/c/keep.ts"));
    }

    #[test]
    fn upsert_from_groups_reserves_additional_not_double_capacity() {
        use crate::scanner::ScannedGroupEntry;

        let mut arena = ArenaState::new();
        for i in 0..2000 {
            arena.upsert("/root/existing", &format!("file-{i}.txt"), false, 10);
        }
        arena.records.shrink_to_fit();
        let before_cap = arena.records.capacity();
        assert_eq!(before_cap, 2000);

        arena.upsert_from_groups(&[ScannedDirGroup::from_entries(
            "/root/batch".to_string(),
            vec![ScannedGroupEntry {
                name: "one.txt".to_string(),
                is_dir: false,
                mtime_sec: 20,
            }],
        )]);
        // Only 1 additional record was requested (not 2001 additional), so standard Vec growth
        // stays well below 4001 and certainly does not reserve 2000 extra on top of existing len.
        assert!(arena.records.capacity() <= 4000);
        assert_eq!(arena.records.len(), 2001);
    }

    #[test]
    fn reconcile_groups_revives_unchanged_root_without_growing_capacity_or_reporting_mutations() {
        use crate::scanner::ScannedGroupEntry;

        let build_groups = || -> Vec<ScannedDirGroup> {
            (0..20)
                .map(|d| {
                    let entries = (0..500)
                        .map(|f| ScannedGroupEntry {
                            name: format!("item-{f}.txt"),
                            is_dir: false,
                            mtime_sec: 1_700_000_000,
                        })
                        .collect();
                    ScannedDirGroup::from_entries(format!("/watch/dir-{d}"), entries)
                })
                .collect()
        };

        let mut arena = ArenaState::new();
        arena.replace_from_groups(build_groups(), 10.0);
        let before_records_cap = arena.records.capacity();
        let before_buckets_len = arena.record_buckets.len();
        let before_slab_cap = arena.name_slab.capacity();

        let outcome =
            arena.reconcile_groups(&["/watch".to_string()], &[], build_groups(), vec![], 5.0);

        assert_eq!(outcome.scanned_count, 10_000);
        assert_eq!(outcome.mutated_count, 0);
        assert_eq!(arena.active_files, 10_000);
        assert_eq!(arena.tombstones, 0);
        assert_eq!(arena.records.capacity(), before_records_cap);
        assert_eq!(arena.record_buckets.len(), before_buckets_len);
        assert_eq!(arena.name_slab.capacity(), before_slab_cap);
        assert!(arena.records.iter().all(|rec| !rec.is_reconcile_pending()));
    }

    #[test]
    fn reconcile_groups_counts_mutations_and_reclaims_memory_after_mass_delete() {
        use crate::scanner::ScannedGroupEntry;

        let mut initial_groups = Vec::new();
        for d in 0..40 {
            let entries = (0..1000)
                .map(|f| ScannedGroupEntry {
                    name: format!("large-file-name-{d}-{f}.txt"),
                    is_dir: false,
                    mtime_sec: 100,
                })
                .collect();
            initial_groups.push(ScannedDirGroup::from_entries(
                format!("/watch/dir-{d}"),
                entries,
            ));
        }

        let mut arena = ArenaState::new();
        arena.replace_from_groups(initial_groups, 12.0);
        assert_eq!(arena.active_files, 40_000);
        let peak_bytes = arena.memory_bytes();

        // Keep 200 files in dir-0 (with 1 mtime change) + 1 brand-new file; delete 39,800.
        let mut kept_entries: Vec<ScannedGroupEntry> = (0..200)
            .map(|f| ScannedGroupEntry {
                name: format!("large-file-name-0-{f}.txt"),
                is_dir: false,
                mtime_sec: if f == 0 { 200 } else { 100 },
            })
            .collect();
        kept_entries.push(ScannedGroupEntry {
            name: "brand-new.md".to_string(),
            is_dir: false,
            mtime_sec: 300,
        });
        let next_groups = vec![ScannedDirGroup::from_entries(
            "/watch/dir-0".to_string(),
            kept_entries,
        )];

        let outcome =
            arena.reconcile_groups(&["/watch".to_string()], &[], next_groups, vec![], 3.0);

        assert_eq!(outcome.scanned_count, 201);
        assert_eq!(outcome.mutated_count, 39_800 + 1 + 1);
        assert_eq!(arena.active_files, 201);
        assert_eq!(arena.tombstones, 0);
        assert!(arena.records.iter().all(|rec| !rec.is_reconcile_pending()));
        assert!(
            arena.memory_bytes() < peak_bytes / 2,
            "expected compacted arena ({}) to reclaim >50% of peak memory ({peak_bytes})",
            arena.memory_bytes()
        );
        assert!(arena.has_full_path("/watch/dir-0/brand-new.md"));
        assert!(!arena.has_full_path("/watch/dir-1/large-file-name-1-0.txt"));
    }

    #[test]
    fn compact_if_needed_and_replace_from_groups_reclaim_oversized_buffers() {
        use crate::scanner::ScannedGroupEntry;

        let mut arena = ArenaState::new();
        for i in 0..40_000 {
            arena.upsert("/watch/bulk", &format!("doc-{i}.txt"), false, 10);
        }
        let peak_bytes = arena.memory_bytes();

        // Deleting everything and compacting returns arena to fresh baseline.
        arena.remove_prefix("/watch/bulk");
        arena.compact_if_needed();
        assert_eq!(arena.active_files, 0);
        assert_eq!(arena.tombstones, 0);
        assert!(arena.records.is_empty());

        // Replacing a large dataset with a tiny dataset also shrinks buffers cleanly.
        for i in 0..40_000 {
            arena.upsert("/watch/bulk", &format!("doc-{i}.txt"), false, 10);
        }
        arena.replace_from_groups(
            vec![ScannedDirGroup::from_entries(
                "/watch/small".to_string(),
                vec![ScannedGroupEntry {
                    name: "only.md".to_string(),
                    is_dir: false,
                    mtime_sec: 42,
                }],
            )],
            1.0,
        );
        assert_eq!(arena.active_files, 1);
        assert!(
            arena.memory_bytes() < peak_bytes / 4,
            "expected replaced arena ({}) to shrink well below peak ({peak_bytes})",
            arena.memory_bytes()
        );
    }

    #[test]
    fn incremental_inserts_after_bulk_scan_retain_headroom_while_mass_delete_reclaims_memory() {
        use crate::scanner::ScannedGroupEntry;

        let initial_groups: Vec<ScannedDirGroup> = (0..70)
            .map(|d| {
                let entries = (0..1000)
                    .map(|f| ScannedGroupEntry {
                        name: format!("bulk-doc-{d}-{f}.txt"),
                        is_dir: false,
                        mtime_sec: 100,
                    })
                    .collect();
                ScannedDirGroup::from_entries(format!("/watch/bulk-{d}"), entries)
            })
            .collect();

        let mut arena = ArenaState::new();
        arena.replace_from_groups(initial_groups, 15.0);
        assert_eq!(arena.records.len(), 70_000);
        assert_eq!(arena.records.capacity(), 70_000);

        // First additive incremental insert triggers Vec growth above the 65,536 threshold;
        // compact_if_needed must NOT shrink capacity back down to len.
        arena.upsert("/watch/live", "delta-0.txt", false, 200);
        arena.compact_if_needed();
        assert_eq!(arena.records.len(), 70_001);
        let cap_after_first = arena.records.capacity();
        assert!(
            cap_after_first > arena.records.len(),
            "expected incremental insert to retain Vec headroom (cap={cap_after_first}, len={})",
            arena.records.len()
        );

        // Subsequent small additive deltas reuse that headroom with zero grow/shrink thrashing.
        for i in 1..=100 {
            arena.upsert("/watch/live", &format!("delta-{i}.txt"), false, 200 + i);
            arena.compact_if_needed();
            assert_eq!(arena.records.capacity(), cap_after_first);
        }
        assert_eq!(arena.records.len(), 70_101);
        let peak_bytes = arena.memory_bytes();

        // Mass-delete compaction still reclaims memory cleanly.
        let prefixes_to_delete: Vec<String> = (0..65).map(|d| format!("/watch/bulk-{d}")).collect();
        let removed = arena.remove_prefixes(&prefixes_to_delete);
        assert_eq!(removed, 65_000);
        arena.compact_if_needed();
        assert_eq!(arena.tombstones, 0);
        assert_eq!(arena.active_files, 5_101);
        assert!(
            arena.records.capacity() < cap_after_first / 2,
            "expected mass-delete compaction to shrink records capacity ({} vs {cap_after_first})",
            arena.records.capacity()
        );
        assert!(
            arena.memory_bytes() < peak_bytes / 2,
            "expected mass-delete compaction ({}) to reclaim >50% of peak bytes ({peak_bytes})",
            arena.memory_bytes()
        );
        assert!(arena.has_full_path("/watch/live/delta-100.txt"));
        assert!(arena.has_full_path("/watch/bulk-69/bulk-doc-69-0.txt"));
        assert!(!arena.has_full_path("/watch/bulk-0/bulk-doc-0-0.txt"));
    }

    #[test]
    fn reconcile_groups_tracks_exact_removed_paths_with_pending_revival_semantics() {
        let mut arena = ArenaState::new();
        arena.upsert("/outside", "same.md", false, 100);
        arena.upsert("/outside", "changed.md", false, 100);
        arena.upsert("/outside", "gone.md", false, 100);
        arena.upsert("/outside", "keep.md", false, 100);

        // 1. Exact remove + identical extra_upsert => 0 mutations.
        let same_outcome = arena.reconcile_groups(
            &[],
            &["/outside/same.md".to_string()],
            vec![],
            vec![RawScannedEntry {
                dir: "/outside".to_string(),
                name: "same.md".to_string(),
                is_dir: false,
                mtime_sec: 100,
            }],
            1.0,
        );
        assert_eq!(same_outcome.mutated_count, 0);
        assert!(arena.has_full_path("/outside/same.md"));
        assert_eq!(arena.active_files, 4);
        assert_eq!(arena.tombstones, 0);
        assert!(arena.records.iter().all(|rec| !rec.is_reconcile_pending()));

        // 2. Exact remove + changed-metadata extra_upsert => 1 mutation (not 2).
        let changed_outcome = arena.reconcile_groups(
            &[],
            &["/outside/changed.md".to_string()],
            vec![],
            vec![RawScannedEntry {
                dir: "/outside".to_string(),
                name: "changed.md".to_string(),
                is_dir: false,
                mtime_sec: 200,
            }],
            1.0,
        );
        assert_eq!(changed_outcome.mutated_count, 1);
        assert!(arena.has_full_path("/outside/changed.md"));
        assert_eq!(arena.active_files, 4);
        assert_eq!(arena.tombstones, 0);
        assert!(arena.records.iter().all(|rec| !rec.is_reconcile_pending()));

        // 3. Exact remove only => 1 mutation, record removed cleanly with pending flag cleared.
        let remove_only_outcome =
            arena.reconcile_groups(&[], &["/outside/gone.md".to_string()], vec![], vec![], 1.0);
        assert_eq!(remove_only_outcome.mutated_count, 1);
        assert!(!arena.has_full_path("/outside/gone.md"));
        assert!(arena.has_full_path("/outside/keep.md"));
        assert_eq!(arena.active_files, 3);
        assert!(arena.records.iter().all(|rec| !rec.is_reconcile_pending()));
    }
}
