use std::fs::{self, File};
use std::io::Read;
use std::mem::{align_of, size_of};
use std::path::Path;
use std::sync::Mutex;

use crate::arena::{ArenaState, ColdMeta, ExtTable, FileStatMeta, HotRecord, hash_dir_id_and_name};
use crate::search_pool::SearchPool;
use crate::snapshot::{
    MAX_SNAPSHOT_DIR_NODES, MAX_SNAPSHOT_FILE_BYTES, MAX_SNAPSHOT_RECORDS, MAX_SNAPSHOT_SLAB_BYTES,
    SNAPSHOT_MAGIC_V4, commit_snapshot_bytes, crc32_ieee, crc32_update,
};
use crate::string_pool::{DirNode, EMPTY_BUCKET, FNV_OFFSET, FNV_PRIME, NO_PARENT, fnv1a_bytes};

pub const SNAPSHOT_V4_MMAP_VERSION: u32 = 2;
pub const MMAP_ALIGNMENT: usize = 64;
pub const MMAP_PRIMARY_HEADER_LEN: usize = 64;
pub const MMAP_SECTION_COUNT: usize = 12;
pub const MMAP_SECTION_TABLE_LEN: usize = MMAP_SECTION_COUNT * size_of::<SectionDesc>();
pub const MMAP_METADATA_LEN: usize = MMAP_PRIMARY_HEADER_LEN + MMAP_SECTION_TABLE_LEN;

pub const MMAP_FLAG_LITTLE_ENDIAN: u32 = 1 << 0;
pub const MMAP_FLAG_HAS_STAT_METAS: u32 = 1 << 1;
pub const MMAP_FLAG_HAS_COLD: u32 = 1 << 2;

const SEC_DIR_NODES: usize = 0;
const SEC_DIR_SLAB: usize = 1;
const SEC_DIR_BUCKETS: usize = 2;
const SEC_HOT_RECORDS: usize = 3;
const SEC_STAT_METAS: usize = 4;
const SEC_NAME_SLAB: usize = 5;
const SEC_COLD_METAS: usize = 6;
const SEC_COLD_SLAB: usize = 7;
const SEC_COLD_BUCKETS: usize = 8;
const SEC_RECORD_BUCKETS: usize = 9;
const SEC_EXT_TABLE: usize = 10;
const SEC_RESERVED: usize = 11;

const MAX_DIR_DEPTH: usize = 4096;
const PAYLOAD_HASH_BLOCK_BYTES: usize = 256 * 1024;
const PAYLOAD_HASH_PARALLEL_THRESHOLD: usize = 1024 * 1024;

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct MmapHeaderV4 {
    pub magic: [u8; 8],
    pub version: u32,
    pub flags: u32,
    pub file_size: u64,
    pub last_scan_ms: f64,
    pub dir_node_count: u32,
    pub record_count: u32,
    pub active_files: u32,
    pub active_dirs: u32,
    pub header_crc32: u32,
    pub spot_crc32: u32,
    pub payload_hash: u64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SectionDesc {
    pub offset: u64,
    pub byte_len: u32,
    pub count: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ColdBucket {
    pub rec_idx: u32,
    pub cold_idx: u32,
}

// Compile-time ABI layout invariants for zero-copy slices.
const _: () = {
    assert!(size_of::<MmapHeaderV4>() == 64);
    assert!(align_of::<MmapHeaderV4>() == 8);
    assert!(size_of::<SectionDesc>() == 16);
    assert!(MMAP_METADATA_LEN == 256);
    assert!(MMAP_METADATA_LEN.is_multiple_of(MMAP_ALIGNMENT));
    assert!(size_of::<DirNode>() == 32);
    assert!(align_of::<DirNode>() == 8);
    assert!(size_of::<HotRecord>() == 24);
    assert!(align_of::<HotRecord>() == 8);
    assert!(size_of::<FileStatMeta>() == 16);
    assert!(align_of::<FileStatMeta>() == 8);
    assert!(size_of::<ColdMeta>() == 20);
    assert!(align_of::<ColdMeta>() == 4);
    assert!(size_of::<ColdBucket>() == 8);
    assert!(align_of::<ColdBucket>() == 4);
};

#[derive(Debug, Clone, Copy)]
pub struct MmapLoadOptions {
    /// Verify full payload integrity checksum on mount (default: `true`).
    /// Header CRC32, section alignment/bounds, and section head/tail spot CRC32 are ALWAYS checked.
    pub verify_checksum: bool,
    /// Hint the OS page cache with `madvise(MADV_WILLNEED)` on Unix (default: `false` to preserve
    /// pure demand-paged startup memory).
    pub will_need: bool,
}

impl Default for MmapLoadOptions {
    fn default() -> Self {
        Self {
            verify_checksum: true,
            will_need: false,
        }
    }
}

#[repr(C, align(64))]
#[derive(Clone, Copy)]
struct Align64([u8; 64]);

struct AlignedBuffer {
    chunks: Vec<Align64>,
    byte_len: usize,
}

impl AlignedBuffer {
    fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let byte_len = bytes.len();
        let chunk_count = byte_len.div_ceil(64);
        let mut chunks = Vec::new();
        chunks
            .try_reserve_exact(chunk_count)
            .map_err(|e| format!("Aligned snapshot buffer allocation failed: {e}"))?;
        chunks.resize(chunk_count, Align64([0u8; 64]));
        if byte_len > 0 {
            // SAFETY: `chunks` holds `chunk_count * 64 >= byte_len` contiguous initialized bytes.
            let dst = unsafe {
                std::slice::from_raw_parts_mut(chunks.as_mut_ptr().cast::<u8>(), byte_len)
            };
            dst.copy_from_slice(bytes);
        }
        Ok(Self { chunks, byte_len })
    }

    #[inline]
    fn as_bytes(&self) -> &[u8] {
        if self.byte_len == 0 {
            return &[];
        }
        // SAFETY: `chunks` has `chunks.len() * 64 >= byte_len` valid initialized bytes.
        unsafe { std::slice::from_raw_parts(self.chunks.as_ptr().cast::<u8>(), self.byte_len) }
    }
}

#[cfg(unix)]
struct UnixMmap {
    ptr: *mut u8,
    len: usize,
}

#[cfg(unix)]
// SAFETY: Mapping is immutable `PROT_READ | MAP_PRIVATE` and uniquely owned by `MmapBacking`
// (shared only behind `Arc`), released strictly once in `Drop`.
unsafe impl Send for UnixMmap {}
#[cfg(unix)]
unsafe impl Sync for UnixMmap {}

#[cfg(unix)]
impl Drop for UnixMmap {
    fn drop(&mut self) {
        if !self.ptr.is_null() && self.len > 0 {
            // SAFETY: `ptr` and `len` were returned by a successful `libc::mmap` call.
            unsafe {
                let _ = libc::munmap(self.ptr.cast::<libc::c_void>(), self.len);
            }
        }
    }
}

#[cfg(unix)]
fn unix_page_size() -> usize {
    static PAGE_SIZE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *PAGE_SIZE.get_or_init(|| {
        // SAFETY: `sysconf(_SC_PAGESIZE)` is thread-safe and has no preconditions.
        let raw = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        if raw > 0 {
            let sz = raw as usize;
            if sz.is_power_of_two() && sz >= 4096 {
                return sz;
            }
        }
        4096
    })
}

#[cfg(unix)]
impl UnixMmap {
    fn open_readonly(path: &Path) -> Result<Self, String> {
        use std::os::fd::AsRawFd;

        let file = File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("TUFFIDX4 mmap snapshot path is not a regular file".to_string());
        }
        let file_len = meta.len();
        if file_len < MMAP_METADATA_LEN as u64 {
            return Err("Truncated TUFFIDX4 mmap snapshot file".to_string());
        }
        if file_len > MAX_SNAPSHOT_FILE_BYTES {
            return Err(format!(
                "Snapshot file exceeds maximum size: {file_len} > {MAX_SNAPSHOT_FILE_BYTES}"
            ));
        }
        let len = usize::try_from(file_len)
            .map_err(|_| "Snapshot file length overflows address space".to_string())?;
        // SAFETY: `fd` is a valid open regular file descriptor; `len > 0` matches exact `fstat`
        // length so every offset in `0..len` is within the file's backing inode.
        let raw_ptr = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_READ,
                libc::MAP_PRIVATE,
                file.as_raw_fd(),
                0,
            )
        };
        if raw_ptr == libc::MAP_FAILED || raw_ptr.is_null() {
            let err = std::io::Error::last_os_error();
            return Err(format!("mmap failed for TUFFIDX4 snapshot: {err}"));
        }
        let ptr = raw_ptr.cast::<u8>();
        if !(ptr as usize).is_multiple_of(MMAP_ALIGNMENT) {
            // SAFETY: Unmap immediately before failing closed.
            unsafe {
                let _ = libc::munmap(raw_ptr, len);
            }
            return Err("OS mmap returned unaligned base address".to_string());
        }
        // `file` drops here, closing the fd while the POSIX kernel retains the mapped inode
        // until `munmap` in `Drop`.
        Ok(Self { ptr, len })
    }

    #[inline]
    fn as_bytes(&self) -> &[u8] {
        // SAFETY: `self.ptr` points to `self.len` readable immutable bytes for `&self`'s lifetime.
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
    }

    fn advise_willneed_range_checked(
        &self,
        offset: usize,
        len: usize,
    ) -> Result<(), std::io::Error> {
        if len == 0 || offset >= self.len {
            return Ok(());
        }
        let clamped_len = len.min(self.len - offset);
        // Align start down to the runtime OS page size (e.g. 16 KiB on Apple Silicon,
        // 4 KiB on x86_64 Linux, 64 KiB on aarch64 64K kernels) so POSIX `madvise` never
        // fails with `EINVAL`.
        let page_mask = unix_page_size() - 1;
        let aligned_off = offset & !page_mask;
        let aligned_len = clamped_len + (offset - aligned_off);
        // SAFETY: `self.ptr` was returned by `libc::mmap` (OS-page-aligned) and
        // `aligned_off + aligned_len == offset + clamped_len <= self.len`.
        let rc = unsafe {
            let addr = self.ptr.add(aligned_off).cast::<libc::c_void>();
            libc::madvise(addr, aligned_len, libc::MADV_WILLNEED)
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    fn advise_willneed_range(&self, offset: usize, len: usize) {
        let _ = self.advise_willneed_range_checked(offset, len);
    }
}

enum MmapInner {
    #[cfg(unix)]
    Unix(UnixMmap),
    Buffered(AlignedBuffer),
}

/// Safe immutable 64-byte-aligned backing buffer (`libc::mmap` on Unix, aligned buffer fallback
/// on non-Unix or in-memory tests).
pub struct MmapBacking {
    inner: MmapInner,
}

impl std::fmt::Debug for MmapBacking {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MmapBacking")
            .field("len", &self.len())
            .field("is_os_mmap", &self.is_os_mmap())
            .finish()
    }
}

impl MmapBacking {
    pub fn open_file(path: &Path) -> Result<Self, String> {
        #[cfg(unix)]
        {
            Ok(Self {
                inner: MmapInner::Unix(UnixMmap::open_readonly(path)?),
            })
        }
        #[cfg(not(unix))]
        {
            Self::open_buffered(path)
        }
    }

    pub fn open_buffered(path: &Path) -> Result<Self, String> {
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("TUFFIDX4 snapshot path is not a regular file".to_string());
        }
        let file_len = meta.len();
        if file_len < MMAP_METADATA_LEN as u64 {
            return Err("Truncated TUFFIDX4 mmap snapshot file".to_string());
        }
        if file_len > MAX_SNAPSHOT_FILE_BYTES {
            return Err(format!(
                "Snapshot file exceeds maximum size: {file_len} > {MAX_SNAPSHOT_FILE_BYTES}"
            ));
        }
        let len = usize::try_from(file_len)
            .map_err(|_| "Snapshot file length overflows address space".to_string())?;
        let mut raw = Vec::new();
        raw.try_reserve_exact(len)
            .map_err(|e| format!("Snapshot read buffer allocation failed: {e}"))?;
        file.read_to_end(&mut raw).map_err(|e| e.to_string())?;
        if raw.len() != len {
            return Err("Snapshot file length changed during read".to_string());
        }
        Self::from_aligned_bytes(&raw)
    }

    pub fn from_aligned_bytes(bytes: &[u8]) -> Result<Self, String> {
        Ok(Self {
            inner: MmapInner::Buffered(AlignedBuffer::from_bytes(bytes)?),
        })
    }

    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        match &self.inner {
            #[cfg(unix)]
            MmapInner::Unix(m) => m.as_bytes(),
            MmapInner::Buffered(b) => b.as_bytes(),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.as_bytes().len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    pub fn is_os_mmap(&self) -> bool {
        #[cfg(unix)]
        {
            matches!(self.inner, MmapInner::Unix(_))
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    pub fn advise_willneed_range(&self, _offset: usize, _len: usize) {
        #[cfg(unix)]
        if let MmapInner::Unix(ref m) = self.inner {
            m.advise_willneed_range(_offset, _len);
        }
    }
}

/// Inspects the first 12 bytes of a snapshot file to determine whether it is a flat zero-copy
/// `TUFFIDX4` v2 mmap file (`Ok(true)`) or a legacy varint `TUFFIDX4` v1 / `TUFFIDX3` file (`Ok(false)`).
pub fn is_v4_mmap_snapshot_file(path: &Path) -> Result<bool, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut prefix = [0u8; 12];
    let n = file.read(&mut prefix).map_err(|e| e.to_string())?;
    if n < 12 {
        return Ok(false);
    }
    Ok(&prefix[0..8] == SNAPSHOT_MAGIC_V4
        && u32::from_le_bytes(prefix[8..12].try_into().unwrap()) == SNAPSHOT_V4_MMAP_VERSION)
}

#[inline]
fn align_up_64(n: usize) -> usize {
    (n + (MMAP_ALIGNMENT - 1)) & !(MMAP_ALIGNMENT - 1)
}

#[inline]
fn hash_block_4lane_fnv1a(block_idx: usize, block: &[u8]) -> u64 {
    let seed = (block_idx as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let mut h0 = FNV_OFFSET ^ seed;
    let mut h1 = FNV_OFFSET ^ seed.rotate_left(17);
    let mut h2 = FNV_OFFSET ^ seed.rotate_left(33);
    let mut h3 = FNV_OFFSET ^ seed.rotate_left(49);

    let mut chunks = block.chunks_exact(32);
    for chunk in &mut chunks {
        let w0 = u64::from_le_bytes(chunk[0..8].try_into().unwrap());
        let w1 = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        let w2 = u64::from_le_bytes(chunk[16..24].try_into().unwrap());
        let w3 = u64::from_le_bytes(chunk[24..32].try_into().unwrap());
        h0 = (h0 ^ w0).wrapping_mul(FNV_PRIME);
        h1 = (h1 ^ w1).wrapping_mul(FNV_PRIME);
        h2 = (h2 ^ w2).wrapping_mul(FNV_PRIME);
        h3 = (h3 ^ w3).wrapping_mul(FNV_PRIME);
    }
    let rem = chunks.remainder();
    let mut tail = FNV_OFFSET;
    for &b in rem {
        tail = (tail ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    let mut mixed = h0;
    mixed = (mixed ^ h1.rotate_left(13)).wrapping_mul(FNV_PRIME);
    mixed = (mixed ^ h2.rotate_left(29)).wrapping_mul(FNV_PRIME);
    mixed = (mixed ^ h3.rotate_left(47)).wrapping_mul(FNV_PRIME);
    (mixed ^ tail).wrapping_mul(FNV_PRIME)
}

/// Deterministic, order-preserving 64-bit payload integrity hash.
/// Splits payloads into 256 KiB blocks hashed with 4-lane word-wide FNV-1a (executed across
/// `SearchPool` when >= 1 MiB) and folds block digests deterministically.
pub fn compute_payload_hash_v4(payload: &[u8]) -> u64 {
    if payload.is_empty() {
        return FNV_OFFSET;
    }
    let num_blocks = payload.len().div_ceil(PAYLOAD_HASH_BLOCK_BYTES);
    if payload.len() < PAYLOAD_HASH_PARALLEL_THRESHOLD || num_blocks <= 1 {
        let mut combined = FNV_OFFSET ^ (payload.len() as u64);
        for block_idx in 0..num_blocks {
            let start = block_idx * PAYLOAD_HASH_BLOCK_BYTES;
            let end = (start + PAYLOAD_HASH_BLOCK_BYTES).min(payload.len());
            let bh = hash_block_4lane_fnv1a(block_idx, &payload[start..end]);
            combined = (combined ^ bh).wrapping_mul(FNV_PRIME);
        }
        return combined;
    }

    let digests: Vec<Mutex<u64>> = (0..num_blocks).map(|_| Mutex::new(0u64)).collect();
    let digests_ref = &digests;
    let pool = SearchPool::init_global();
    pool.scope_chunks(num_blocks, &|block_idx| {
        let start = block_idx * PAYLOAD_HASH_BLOCK_BYTES;
        let end = (start + PAYLOAD_HASH_BLOCK_BYTES).min(payload.len());
        let bh = hash_block_4lane_fnv1a(block_idx, &payload[start..end]);
        if let Ok(mut guard) = digests_ref[block_idx].lock() {
            *guard = bh;
        }
    });

    let mut combined = FNV_OFFSET ^ (payload.len() as u64);
    for slot in digests {
        let bh = slot.lock().map(|g| *g).unwrap_or(0);
        combined = (combined ^ bh).wrapping_mul(FNV_PRIME);
    }
    combined
}

/// Computes a fast boundary spot CRC32 touching ONLY the first & last 64 bytes of each
/// non-empty section plus the final 64 bytes of the file.
fn compute_spot_crc32(bytes: &[u8], sections: &[SectionDesc; MMAP_SECTION_COUNT]) -> u32 {
    let mut crc = 0u32;
    for desc in sections {
        if desc.byte_len == 0 {
            continue;
        }
        let start = desc.offset as usize;
        let len = desc.byte_len as usize;
        let Some(end) = start.checked_add(len) else {
            continue;
        };
        if end > bytes.len() {
            continue;
        }
        let head_end = (start + 64).min(end);
        crc = crc32_update(crc, &bytes[start..head_end]);
        let tail_start = end.saturating_sub(64).max(start);
        crc = crc32_update(crc, &bytes[tail_start..end]);
    }
    if bytes.len() >= 64 {
        crc = crc32_update(crc, &bytes[bytes.len() - 64..]);
    }
    crc
}

#[inline]
fn compute_header_crc32(metadata: &[u8]) -> u32 {
    debug_assert!(metadata.len() >= MMAP_METADATA_LEN);
    // Covers every byte of the 256-byte metadata block except `header_crc32` itself at [48..52]:
    // primary header [0..48], integrity fields [52..64] (`spot_crc32` + `payload_hash`), and
    // section directory [64..256].
    let crc = crc32_ieee(&metadata[0..48]);
    crc32_update(crc, &metadata[52..MMAP_METADATA_LEN])
}

fn read_header_from_bytes(bytes: &[u8]) -> Result<MmapHeaderV4, String> {
    if bytes.len() < MMAP_METADATA_LEN {
        return Err("Truncated TUFFIDX4 mmap header".to_string());
    }
    let mut magic = [0u8; 8];
    magic.copy_from_slice(&bytes[0..8]);
    Ok(MmapHeaderV4 {
        magic,
        version: u32::from_le_bytes(bytes[8..12].try_into().unwrap()),
        flags: u32::from_le_bytes(bytes[12..16].try_into().unwrap()),
        file_size: u64::from_le_bytes(bytes[16..24].try_into().unwrap()),
        last_scan_ms: f64::from_le_bytes(bytes[24..32].try_into().unwrap()),
        dir_node_count: u32::from_le_bytes(bytes[32..36].try_into().unwrap()),
        record_count: u32::from_le_bytes(bytes[36..40].try_into().unwrap()),
        active_files: u32::from_le_bytes(bytes[40..44].try_into().unwrap()),
        active_dirs: u32::from_le_bytes(bytes[44..48].try_into().unwrap()),
        header_crc32: u32::from_le_bytes(bytes[48..52].try_into().unwrap()),
        spot_crc32: u32::from_le_bytes(bytes[52..56].try_into().unwrap()),
        payload_hash: u64::from_le_bytes(bytes[56..64].try_into().unwrap()),
    })
}

fn read_sections_from_bytes(bytes: &[u8]) -> Result<[SectionDesc; MMAP_SECTION_COUNT], String> {
    if bytes.len() < MMAP_METADATA_LEN {
        return Err("Truncated TUFFIDX4 section directory".to_string());
    }
    let mut out = [SectionDesc::default(); MMAP_SECTION_COUNT];
    for (i, slot) in out.iter_mut().enumerate() {
        let base = MMAP_PRIMARY_HEADER_LEN + i * 16;
        *slot = SectionDesc {
            offset: u64::from_le_bytes(bytes[base..base + 8].try_into().unwrap()),
            byte_len: u32::from_le_bytes(bytes[base + 8..base + 12].try_into().unwrap()),
            count: u32::from_le_bytes(bytes[base + 12..base + 16].try_into().unwrap()),
        };
    }
    Ok(out)
}

fn write_header_and_sections(
    out: &mut [u8],
    header: &MmapHeaderV4,
    sections: &[SectionDesc; MMAP_SECTION_COUNT],
) {
    out[0..8].copy_from_slice(&header.magic);
    out[8..12].copy_from_slice(&header.version.to_le_bytes());
    out[12..16].copy_from_slice(&header.flags.to_le_bytes());
    out[16..24].copy_from_slice(&header.file_size.to_le_bytes());
    out[24..32].copy_from_slice(&header.last_scan_ms.to_le_bytes());
    out[32..36].copy_from_slice(&header.dir_node_count.to_le_bytes());
    out[36..40].copy_from_slice(&header.record_count.to_le_bytes());
    out[40..44].copy_from_slice(&header.active_files.to_le_bytes());
    out[44..48].copy_from_slice(&header.active_dirs.to_le_bytes());
    out[48..52].copy_from_slice(&header.header_crc32.to_le_bytes());
    out[52..56].copy_from_slice(&header.spot_crc32.to_le_bytes());
    out[56..64].copy_from_slice(&header.payload_hash.to_le_bytes());
    for (i, desc) in sections.iter().enumerate() {
        let base = MMAP_PRIMARY_HEADER_LEN + i * 16;
        out[base..base + 8].copy_from_slice(&desc.offset.to_le_bytes());
        out[base + 8..base + 12].copy_from_slice(&desc.byte_len.to_le_bytes());
        out[base + 12..base + 16].copy_from_slice(&desc.count.to_le_bytes());
    }
}

fn encode_ext_table(exts: &ExtTable) -> Vec<u8> {
    let mut entries: Vec<(&str, u16)> = exts.iter().collect();
    entries.sort_by_key(|(_, id)| *id);
    let mut buf = Vec::with_capacity(entries.len() * 12);
    for (ext, id) in entries {
        let b = ext.as_bytes();
        if b.len() > u16::MAX as usize {
            continue;
        }
        buf.extend_from_slice(&id.to_le_bytes());
        buf.extend_from_slice(&(b.len() as u16).to_le_bytes());
        buf.extend_from_slice(b);
    }
    buf
}

fn decode_ext_table(bytes: &[u8]) -> Result<ExtTable, String> {
    let mut cursor = 0usize;
    let mut entries: Vec<(String, u16)> = Vec::new();
    while cursor < bytes.len() {
        let hdr = bytes
            .get(cursor..cursor + 4)
            .ok_or_else(|| "Truncated ext_table entry in TUFFIDX4 mmap".to_string())?;
        cursor += 4;
        let id = u16::from_le_bytes(hdr[0..2].try_into().unwrap());
        let len = u16::from_le_bytes(hdr[2..4].try_into().unwrap()) as usize;
        if id == 0 || id >= crate::arena::EXT_OVERFLOW {
            return Err(format!("Invalid ext_id {id} in TUFFIDX4 mmap ext_table"));
        }
        let end = cursor
            .checked_add(len)
            .ok_or_else(|| "ext_table length overflow".to_string())?;
        let slice = bytes
            .get(cursor..end)
            .ok_or_else(|| "Truncated ext_table string in TUFFIDX4 mmap".to_string())?;
        cursor = end;
        let s = std::str::from_utf8(slice)
            .map_err(|_| "Invalid UTF-8 in TUFFIDX4 mmap ext_table".to_string())?;
        entries.push((s.to_owned(), id));
    }
    Ok(ExtTable::from_entries(entries))
}

fn build_cold_buckets(arena: &ArenaState) -> Vec<ColdBucket> {
    if arena.cold_map.is_empty() {
        return Vec::new();
    }
    let bucket_len = (arena.cold_map.len().saturating_mul(2))
        .checked_next_power_of_two()
        .unwrap_or(16)
        .max(16);
    let mut buckets = vec![
        ColdBucket {
            rec_idx: EMPTY_BUCKET,
            cold_idx: EMPTY_BUCKET,
        };
        bucket_len
    ];
    let mask = bucket_len - 1;
    let mut pairs: Vec<(u32, u32)> = arena.cold_map.iter().map(|(&r, &c)| (r, c)).collect();
    pairs.sort_unstable_by_key(|&(r, _)| r);
    for (rec_idx, cold_idx) in pairs {
        let mut slot = ((rec_idx.wrapping_mul(2_654_435_761)) as usize) & mask;
        while buckets[slot].rec_idx != EMPTY_BUCKET {
            slot = (slot + 1) & mask;
        }
        buckets[slot] = ColdBucket { rec_idx, cold_idx };
    }
    buckets
}

#[inline]
fn append_aligned_section(
    out: &mut Vec<u8>,
    src_bytes: &[u8],
    count: usize,
) -> Result<SectionDesc, String> {
    if src_bytes.is_empty() || count == 0 {
        return Ok(SectionDesc::default());
    }
    let pad = align_up_64(out.len()) - out.len();
    if pad > 0 {
        out.resize(out.len() + pad, 0);
    }
    let offset = out.len() as u64;
    let byte_len = u32::try_from(src_bytes.len())
        .map_err(|_| "TUFFIDX4 mmap section exceeds u32::MAX bytes".to_string())?;
    let count_u32 = u32::try_from(count)
        .map_err(|_| "TUFFIDX4 mmap section count exceeds u32::MAX".to_string())?;
    out.extend_from_slice(src_bytes);
    let tail_pad = align_up_64(out.len()) - out.len();
    if tail_pad > 0 {
        out.resize(out.len() + tail_pad, 0);
    }
    Ok(SectionDesc {
        offset,
        byte_len,
        count: count_u32,
    })
}

/// SAFETY: `T` must be `#[repr(C)]`, `Copy`, and contain NO uninitialized padding bytes.
/// All structs serialized (`DirNode`, `HotRecord`, `FileStatMeta`, `ColdMeta`, `ColdBucket`, `u32`)
/// have explicit zero-initialized `_pad` fields and compile-time size assertions above.
#[inline]
unsafe fn slice_as_bytes<T: Copy>(slice: &[T]) -> &[u8] {
    if slice.is_empty() {
        return &[];
    }
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), std::mem::size_of_val(slice)) }
}

/// Encodes an `ArenaState` (pure in-memory OR mmap-backed + CoW delta overlay) into a
/// deterministic, 64-byte-aligned, checksummed `TUFFIDX4` v2 zero-copy mmap binary buffer.
pub fn encode_snapshot_v4_bytes(arena: &ArenaState) -> Result<Vec<u8>, String> {
    // Fast path 1: unmodified mmap-backed arena with zero overlay changes.
    if let Some(ref base) = arena.mmap_base
        && arena.records.is_empty()
        && arena.tombstones == 0
        && arena.mmap_tombstones.is_empty()
        && base.last_scan_ms == arena.last_scan_ms
    {
        return Ok(base.raw_bytes().to_vec());
    }

    // Fast path 2: clean in-memory arena with zero tombstones (direct zero-rehash encoding).
    if arena.mmap_base.is_none() && arena.tombstones == 0 {
        return encode_clean_in_memory_v4(arena);
    }

    // General path: materialize active base + overlay entries cleanly with zero tombstones.
    let compacted = arena.materialize_compacted_copy();
    encode_clean_in_memory_v4(&compacted)
}

fn encode_clean_in_memory_v4(arena: &ArenaState) -> Result<Vec<u8>, String> {
    if !cfg!(target_endian = "little") {
        return Err("TUFFIDX4 mmap encoding requires little-endian host".to_string());
    }

    let cold_buckets = build_cold_buckets(arena);
    let ext_blob = encode_ext_table(&arena.exts);
    let has_stat_metas =
        !arena.stat_metas.is_empty() && arena.stat_metas.iter().any(|m| m.has_meta != 0);
    let padded_stats: Vec<FileStatMeta>;
    let stat_slice: &[FileStatMeta] = if !has_stat_metas {
        &[]
    } else if arena.stat_metas.len() == arena.records.len() {
        &arena.stat_metas
    } else {
        let mut v = vec![FileStatMeta::default(); arena.records.len()];
        let copy_len = arena.stat_metas.len().min(v.len());
        v[..copy_len].copy_from_slice(&arena.stat_metas[..copy_len]);
        padded_stats = v;
        &padded_stats
    };
    let dir_buckets: &[u32] = if arena.dirs.nodes.is_empty() {
        &[]
    } else {
        &arena.dirs.buckets
    };
    let record_buckets: &[u32] = if arena.records.is_empty() {
        &[]
    } else {
        &arena.record_buckets
    };

    let estimated_bytes = MMAP_METADATA_LEN
        + arena.dirs.nodes.len() * size_of::<DirNode>()
        + arena.dirs.slab.len()
        + std::mem::size_of_val(dir_buckets)
        + arena.records.len() * size_of::<HotRecord>()
        + std::mem::size_of_val(stat_slice)
        + arena.name_slab.len()
        + arena.cold_metas.len() * size_of::<ColdMeta>()
        + arena.cold_slab.len()
        + cold_buckets.len() * size_of::<ColdBucket>()
        + std::mem::size_of_val(record_buckets)
        + ext_blob.len()
        + MMAP_SECTION_COUNT * MMAP_ALIGNMENT;

    let mut out = Vec::with_capacity(estimated_bytes);
    out.resize(MMAP_METADATA_LEN, 0);

    let mut sections = [SectionDesc::default(); MMAP_SECTION_COUNT];
    // SAFETY: All serialized element types are `#[repr(C)]`, `Copy`, with zero implicit padding.
    sections[SEC_DIR_NODES] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(&arena.dirs.nodes) },
        arena.dirs.nodes.len(),
    )?;
    sections[SEC_DIR_SLAB] =
        append_aligned_section(&mut out, arena.dirs.slab.as_bytes(), arena.dirs.slab.len())?;
    sections[SEC_DIR_BUCKETS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(dir_buckets) },
        dir_buckets.len(),
    )?;
    sections[SEC_HOT_RECORDS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(&arena.records) },
        arena.records.len(),
    )?;
    sections[SEC_STAT_METAS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(stat_slice) },
        stat_slice.len(),
    )?;
    sections[SEC_NAME_SLAB] =
        append_aligned_section(&mut out, arena.name_slab.as_bytes(), arena.name_slab.len())?;
    sections[SEC_COLD_METAS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(&arena.cold_metas) },
        arena.cold_metas.len(),
    )?;
    sections[SEC_COLD_SLAB] =
        append_aligned_section(&mut out, arena.cold_slab.as_bytes(), arena.cold_slab.len())?;
    sections[SEC_COLD_BUCKETS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(&cold_buckets) },
        cold_buckets.len(),
    )?;
    sections[SEC_RECORD_BUCKETS] = append_aligned_section(
        &mut out,
        unsafe { slice_as_bytes(record_buckets) },
        record_buckets.len(),
    )?;
    sections[SEC_EXT_TABLE] = append_aligned_section(&mut out, &ext_blob, ext_blob.len())?;
    sections[SEC_RESERVED] = SectionDesc::default();

    let final_pad = align_up_64(out.len()) - out.len();
    if final_pad > 0 {
        out.resize(out.len() + final_pad, 0);
    }

    let mut flags = MMAP_FLAG_LITTLE_ENDIAN;
    if !stat_slice.is_empty() {
        flags |= MMAP_FLAG_HAS_STAT_METAS;
    }
    if !arena.cold_metas.is_empty() {
        flags |= MMAP_FLAG_HAS_COLD;
    }

    let spot_crc32 = compute_spot_crc32(&out, &sections);
    let payload_hash = compute_payload_hash_v4(&out[MMAP_METADATA_LEN..]);

    let header = MmapHeaderV4 {
        magic: *SNAPSHOT_MAGIC_V4,
        version: SNAPSHOT_V4_MMAP_VERSION,
        flags,
        file_size: out.len() as u64,
        last_scan_ms: if arena.last_scan_ms.is_finite() {
            arena.last_scan_ms
        } else {
            0.0
        },
        dir_node_count: arena.dirs.nodes.len() as u32,
        record_count: arena.records.len() as u32,
        active_files: arena.active_files as u32,
        active_dirs: arena.active_dirs as u32,
        header_crc32: 0,
        spot_crc32,
        payload_hash,
    };

    // Write header + sections, compute header_crc32 over [0..48] + [52..256], then patch [48..52].
    write_header_and_sections(&mut out[0..MMAP_METADATA_LEN], &header, &sections);
    let header_crc32 = compute_header_crc32(&out[0..MMAP_METADATA_LEN]);
    out[48..52].copy_from_slice(&header_crc32.to_le_bytes());
    Ok(out)
}

/// Encodes and durably commits a flat 64-byte-aligned `TUFFIDX4` v2 mmap snapshot, removing any
/// superseded sibling `.wal` file atomically.
pub fn save_snapshot_v4(arena: &ArenaState, snapshot_path: &Path) -> Result<usize, String> {
    let encoded = encode_snapshot_v4_bytes(arena)?;
    commit_snapshot_bytes(&encoded, snapshot_path)
}

/// Validated, zero-copy, read-only `TUFFIDX4` v2 mmap arena backing.
///
/// All typed table slices (`DirNode[]`, `HotRecord[]`, `FileStatMeta[]`, `ColdMeta[]`,
/// `ColdBucket[]`, `u32[]` hash tables) and UTF-8 slabs are read directly from the mapped file
/// with ZERO heap copies, strict bounds checking, and parent-cycle/probe-loop guards.
#[derive(Debug)]
pub struct MmapArenaBase {
    backing: MmapBacking,
    sections: [SectionDesc; MMAP_SECTION_COUNT],
    pub exts: ExtTable,
    pub active_files: usize,
    pub active_dirs: usize,
    pub last_scan_ms: f64,
}

impl MmapArenaBase {
    pub fn open(path: &Path, options: MmapLoadOptions) -> Result<Self, String> {
        let backing = MmapBacking::open_file(path)?;
        Self::from_backing(backing, options)
    }

    pub fn open_buffered(path: &Path, options: MmapLoadOptions) -> Result<Self, String> {
        let backing = MmapBacking::open_buffered(path)?;
        Self::from_backing(backing, options)
    }

    pub fn from_aligned_bytes(bytes: &[u8], options: MmapLoadOptions) -> Result<Self, String> {
        let backing = MmapBacking::from_aligned_bytes(bytes)?;
        Self::from_backing(backing, options)
    }

    pub fn from_backing(backing: MmapBacking, options: MmapLoadOptions) -> Result<Self, String> {
        if !cfg!(target_endian = "little") {
            return Err("TUFFIDX4 mmap snapshots require little-endian host".to_string());
        }
        let bytes = backing.as_bytes();
        let map_len = bytes.len();
        if map_len < MMAP_METADATA_LEN {
            return Err("Truncated TUFFIDX4 mmap snapshot".to_string());
        }
        if !map_len.is_multiple_of(MMAP_ALIGNMENT) {
            return Err(format!(
                "Unaligned TUFFIDX4 mmap file length: {map_len} is not a multiple of {MMAP_ALIGNMENT}"
            ));
        }
        let base_addr = bytes.as_ptr() as usize;
        if !base_addr.is_multiple_of(MMAP_ALIGNMENT) {
            return Err("TUFFIDX4 mmap base pointer is not 64-byte aligned".to_string());
        }

        let header = read_header_from_bytes(bytes)?;
        if &header.magic != SNAPSHOT_MAGIC_V4 {
            return Err(
                "Invalid or unsupported snapshot header (expected TUFFIDX4 or TUFFIDX3)"
                    .to_string(),
            );
        }
        if header.version != SNAPSHOT_V4_MMAP_VERSION {
            return Err(format!(
                "Unsupported TUFFIDX4 mmap version: {} (expected {SNAPSHOT_V4_MMAP_VERSION})",
                header.version
            ));
        }
        let known_flags = MMAP_FLAG_LITTLE_ENDIAN | MMAP_FLAG_HAS_STAT_METAS | MMAP_FLAG_HAS_COLD;
        if (header.flags & MMAP_FLAG_LITTLE_ENDIAN) == 0 {
            return Err("TUFFIDX4 mmap snapshot endianness flag mismatch".to_string());
        }
        if (header.flags & !known_flags) != 0 {
            return Err(format!(
                "TUFFIDX4 mmap snapshot contains unsupported flags: 0x{:08x}",
                header.flags
            ));
        }
        if header.file_size != map_len as u64 {
            return Err(format!(
                "TUFFIDX4 mmap truncated or size mismatch (header={}, actual={map_len})",
                header.file_size
            ));
        }
        if !header.last_scan_ms.is_finite() {
            return Err("TUFFIDX4 mmap header contains non-finite last_scan_ms".to_string());
        }

        // 1. Header + Section Directory CRC32 check (<1us)
        let computed_header_crc = compute_header_crc32(&bytes[0..MMAP_METADATA_LEN]);
        if computed_header_crc != header.header_crc32 {
            return Err(format!(
                "TUFFIDX4 mmap header CRC32 mismatch (stored=0x{:08x}, computed=0x{computed_header_crc:08x})",
                header.header_crc32
            ));
        }

        // 2. Count & limit checks
        let dir_node_count = header.dir_node_count as usize;
        let record_count = header.record_count as usize;
        let active_files = header.active_files as usize;
        let active_dirs = header.active_dirs as usize;
        if dir_node_count > MAX_SNAPSHOT_DIR_NODES || record_count > MAX_SNAPSHOT_RECORDS {
            return Err("TUFFIDX4 mmap header counts exceed safe limits".to_string());
        }
        if active_files.checked_add(active_dirs) != Some(record_count) {
            return Err("TUFFIDX4 mmap active_files + active_dirs != record_count".to_string());
        }

        // 3. Validate all 12 section descriptors (alignment, non-overlap, exact element byte size)
        let sections = read_sections_from_bytes(bytes)?;
        let elem_sizes: [(usize, usize, &str); MMAP_SECTION_COUNT] = [
            (size_of::<DirNode>(), align_of::<DirNode>(), "dir_nodes"),
            (1, 1, "dir_slab"),
            (size_of::<u32>(), align_of::<u32>(), "dir_buckets"),
            (
                size_of::<HotRecord>(),
                align_of::<HotRecord>(),
                "hot_records",
            ),
            (
                size_of::<FileStatMeta>(),
                align_of::<FileStatMeta>(),
                "stat_metas",
            ),
            (1, 1, "name_slab"),
            (size_of::<ColdMeta>(), align_of::<ColdMeta>(), "cold_metas"),
            (1, 1, "cold_slab"),
            (
                size_of::<ColdBucket>(),
                align_of::<ColdBucket>(),
                "cold_buckets",
            ),
            (size_of::<u32>(), align_of::<u32>(), "record_buckets"),
            (1, 1, "ext_table"),
            (1, 1, "reserved"),
        ];

        let mut min_next_offset = MMAP_METADATA_LEN as u64;
        for (idx, desc) in sections.iter().enumerate() {
            let (elem_size, elem_align, name) = elem_sizes[idx];
            if idx == SEC_RESERVED {
                if desc.offset != 0 || desc.byte_len != 0 || desc.count != 0 {
                    return Err("TUFFIDX4 mmap reserved section must be empty".to_string());
                }
                continue;
            }
            if desc.byte_len == 0 {
                if desc.offset != 0 || desc.count != 0 {
                    return Err(format!(
                        "TUFFIDX4 mmap empty section '{name}' has non-zero offset/count"
                    ));
                }
                continue;
            }
            if desc.offset < min_next_offset {
                return Err(format!(
                    "TUFFIDX4 mmap section '{name}' overlaps prior section or header"
                ));
            }
            if !(desc.offset as usize).is_multiple_of(MMAP_ALIGNMENT) {
                return Err(format!(
                    "TUFFIDX4 mmap section '{name}' offset {} is not 64-byte aligned",
                    desc.offset
                ));
            }
            let expected_bytes = (desc.count as usize)
                .checked_mul(elem_size)
                .ok_or_else(|| format!("TUFFIDX4 mmap section '{name}' byte length overflow"))?;
            if expected_bytes != desc.byte_len as usize {
                return Err(format!(
                    "TUFFIDX4 mmap section '{name}' byte_len {} != count * elem_size ({expected_bytes})",
                    desc.byte_len
                ));
            }
            let end_u64 = desc
                .offset
                .checked_add(desc.byte_len as u64)
                .ok_or_else(|| format!("TUFFIDX4 mmap section '{name}' end overflow"))?;
            if end_u64 > map_len as u64 {
                return Err(format!(
                    "TUFFIDX4 mmap section '{name}' exceeds file bounds ({end_u64} > {map_len})"
                ));
            }
            if !base_addr
                .wrapping_add(desc.offset as usize)
                .is_multiple_of(elem_align)
            {
                return Err(format!(
                    "TUFFIDX4 mmap section '{name}' pointer is misaligned for element alignment {elem_align}"
                ));
            }
            min_next_offset = align_up_64(end_u64 as usize) as u64;
        }

        // Cross-section semantic bounds
        if sections[SEC_DIR_NODES].count as usize != dir_node_count {
            return Err("TUFFIDX4 mmap dir_nodes count disagrees with header".to_string());
        }
        if sections[SEC_HOT_RECORDS].count as usize != record_count {
            return Err("TUFFIDX4 mmap hot_records count disagrees with header".to_string());
        }
        let stat_count = sections[SEC_STAT_METAS].count as usize;
        if stat_count != 0 && stat_count != record_count {
            return Err("TUFFIDX4 mmap stat_metas count must be 0 or record_count".to_string());
        }
        if sections[SEC_DIR_SLAB].byte_len as usize > MAX_SNAPSHOT_SLAB_BYTES
            || sections[SEC_NAME_SLAB].byte_len as usize > MAX_SNAPSHOT_SLAB_BYTES
            || sections[SEC_COLD_SLAB].byte_len as usize > MAX_SNAPSHOT_SLAB_BYTES
        {
            return Err("TUFFIDX4 mmap slab exceeds MAX_SNAPSHOT_SLAB_BYTES".to_string());
        }

        let dir_bucket_count = sections[SEC_DIR_BUCKETS].count as usize;
        if dir_node_count > 0 && (dir_bucket_count == 0 || !dir_bucket_count.is_power_of_two()) {
            return Err("TUFFIDX4 mmap dir_buckets must be non-empty power of two".to_string());
        }
        if dir_node_count == 0 && dir_bucket_count != 0 {
            return Err("TUFFIDX4 mmap dir_buckets non-empty with zero dirs".to_string());
        }

        let rec_bucket_count = sections[SEC_RECORD_BUCKETS].count as usize;
        if record_count > 0 && (rec_bucket_count == 0 || !rec_bucket_count.is_power_of_two()) {
            return Err("TUFFIDX4 mmap record_buckets must be non-empty power of two".to_string());
        }
        if record_count == 0 && rec_bucket_count != 0 {
            return Err("TUFFIDX4 mmap record_buckets non-empty with zero records".to_string());
        }

        let cold_count = sections[SEC_COLD_METAS].count as usize;
        let cold_bucket_count = sections[SEC_COLD_BUCKETS].count as usize;
        if cold_count > 0 && (cold_bucket_count == 0 || !cold_bucket_count.is_power_of_two()) {
            return Err("TUFFIDX4 mmap cold_buckets must be non-empty power of two".to_string());
        }
        if cold_count == 0 && cold_bucket_count != 0 {
            return Err("TUFFIDX4 mmap cold_buckets non-empty with zero cold metas".to_string());
        }

        // 4. Section head/tail + file-tail spot CRC32 check (always enforced, ~20us)
        let computed_spot_crc = compute_spot_crc32(bytes, &sections);
        if computed_spot_crc != header.spot_crc32 {
            return Err(format!(
                "TUFFIDX4 mmap spot CRC32 mismatch (stored=0x{:08x}, computed=0x{computed_spot_crc:08x})",
                header.spot_crc32
            ));
        }

        // 5. Optional OS prefetch hint (async kernel hint)
        if options.will_need {
            // Prefetch hot search sections (`DirNode[]` + `HotRecord[]`) first.
            let dir_desc = sections[SEC_DIR_NODES];
            if dir_desc.byte_len > 0 {
                backing.advise_willneed_range(dir_desc.offset as usize, dir_desc.byte_len as usize);
            }
            let rec_desc = sections[SEC_HOT_RECORDS];
            if rec_desc.byte_len > 0 {
                backing.advise_willneed_range(rec_desc.offset as usize, rec_desc.byte_len as usize);
            }
        }

        // 6. Optional full-payload parallel 4-lane FNV-1a integrity verification (~0.4-1.0ms @ 262k)
        if options.verify_checksum {
            let computed_hash = compute_payload_hash_v4(&bytes[MMAP_METADATA_LEN..]);
            if computed_hash != header.payload_hash {
                return Err(format!(
                    "TUFFIDX4 mmap payload checksum mismatch (stored=0x{:016x}, computed=0x{computed_hash:016x})",
                    header.payload_hash
                ));
            }
        }

        // 7. Decode tiny interned extension table (<4 KB)
        let ext_desc = sections[SEC_EXT_TABLE];
        let exts = if ext_desc.byte_len > 0 {
            let start = ext_desc.offset as usize;
            let end = start + ext_desc.byte_len as usize;
            decode_ext_table(&bytes[start..end])?
        } else {
            ExtTable::default()
        };

        Ok(Self {
            backing,
            sections,
            exts,
            active_files,
            active_dirs,
            last_scan_ms: header.last_scan_ms,
        })
    }

    #[inline]
    pub fn raw_bytes(&self) -> &[u8] {
        self.backing.as_bytes()
    }

    #[inline]
    pub fn map_len(&self) -> usize {
        self.backing.len()
    }

    #[inline]
    pub fn is_os_mmap(&self) -> bool {
        self.backing.is_os_mmap()
    }

    pub fn advise_willneed_all(&self) {
        self.backing.advise_willneed_range(0, self.backing.len());
    }

    #[inline]
    pub fn heap_overhead_bytes(&self) -> usize {
        size_of::<Self>() + self.exts.memory_bytes()
    }

    #[inline]
    fn typed_slice<T: Copy>(&self, sec_idx: usize) -> &[T] {
        let desc = self.sections[sec_idx];
        if desc.count == 0 || desc.byte_len == 0 {
            return &[];
        }
        let bytes = self.backing.as_bytes();
        let start = desc.offset as usize;
        // SAFETY: Validated in `from_backing`: `start + desc.byte_len <= bytes.len()`,
        // `desc.byte_len == desc.count * size_of::<T>()`, and pointer is aligned to `align_of::<T>()`.
        unsafe {
            let ptr = bytes.as_ptr().add(start).cast::<T>();
            std::slice::from_raw_parts(ptr, desc.count as usize)
        }
    }

    #[inline]
    fn byte_slice(&self, sec_idx: usize) -> &[u8] {
        let desc = self.sections[sec_idx];
        if desc.byte_len == 0 {
            return &[];
        }
        let start = desc.offset as usize;
        let end = start + desc.byte_len as usize;
        self.backing.as_bytes().get(start..end).unwrap_or(&[])
    }

    #[inline]
    pub fn dir_nodes(&self) -> &[DirNode] {
        self.typed_slice(SEC_DIR_NODES)
    }

    #[inline]
    pub fn dir_slab(&self) -> &[u8] {
        self.byte_slice(SEC_DIR_SLAB)
    }

    #[inline]
    pub fn dir_buckets(&self) -> &[u32] {
        self.typed_slice(SEC_DIR_BUCKETS)
    }

    #[inline]
    pub fn records(&self) -> &[HotRecord] {
        self.typed_slice(SEC_HOT_RECORDS)
    }

    #[inline]
    pub fn stat_metas(&self) -> &[FileStatMeta] {
        self.typed_slice(SEC_STAT_METAS)
    }

    #[inline]
    pub fn name_slab(&self) -> &[u8] {
        self.byte_slice(SEC_NAME_SLAB)
    }

    #[inline]
    pub fn cold_metas(&self) -> &[ColdMeta] {
        self.typed_slice(SEC_COLD_METAS)
    }

    #[inline]
    pub fn cold_slab(&self) -> &[u8] {
        self.byte_slice(SEC_COLD_SLAB)
    }

    #[inline]
    pub fn cold_buckets(&self) -> &[ColdBucket] {
        self.typed_slice(SEC_COLD_BUCKETS)
    }

    #[inline]
    pub fn record_buckets(&self) -> &[u32] {
        self.typed_slice(SEC_RECORD_BUCKETS)
    }

    #[inline]
    pub fn name_bytes(&self, rec: &HotRecord) -> &[u8] {
        let start = rec.name_off as usize;
        let Some(end) = start.checked_add(rec.name_len as usize) else {
            return &[];
        };
        self.name_slab().get(start..end).unwrap_or(&[])
    }

    #[inline]
    pub fn name_str(&self, rec: &HotRecord) -> &str {
        std::str::from_utf8(self.name_bytes(rec)).unwrap_or("")
    }

    #[inline]
    pub fn stat_meta(&self, rec_idx: usize) -> Option<FileStatMeta> {
        self.stat_metas()
            .get(rec_idx)
            .copied()
            .filter(|m| m.has_meta != 0)
    }

    #[inline]
    pub fn cold_meta(&self, rec_idx: usize) -> Option<&ColdMeta> {
        let buckets = self.cold_buckets();
        if buckets.is_empty() {
            return None;
        }
        let target = rec_idx as u32;
        let mask = buckets.len() - 1;
        let mut slot = ((target.wrapping_mul(2_654_435_761)) as usize) & mask;
        for _ in 0..buckets.len() {
            let b = buckets[slot];
            if b.rec_idx == EMPTY_BUCKET {
                return None;
            }
            if b.rec_idx == target {
                return self.cold_metas().get(b.cold_idx as usize);
            }
            slot = (slot + 1) & mask;
        }
        None
    }

    #[inline]
    fn cold_str(&self, off: u32, len: u16) -> &str {
        if len == 0 {
            return "";
        }
        let start = off as usize;
        let Some(end) = start.checked_add(len as usize) else {
            return "";
        };
        self.cold_slab()
            .get(start..end)
            .and_then(|b| std::str::from_utf8(b).ok())
            .unwrap_or("")
    }

    #[inline]
    pub fn lower_str(&self, rec: &HotRecord, rec_idx: usize) -> &str {
        if !rec.has_lower() {
            return self.name_str(rec);
        }
        if let Some(meta) = self.cold_meta(rec_idx)
            && meta.lower_len > 0
        {
            let s = self.cold_str(meta.lower_off, meta.lower_len);
            if !s.is_empty() {
                return s;
            }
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
        self.cold_str(meta.py_init_off, meta.py_init_len)
    }

    #[inline]
    pub fn py_full_str(&self, rec: &HotRecord, rec_idx: usize) -> &str {
        if !rec.has_pinyin() {
            return "";
        }
        let Some(meta) = self.cold_meta(rec_idx) else {
            return "";
        };
        self.cold_str(meta.py_full_off, meta.py_full_len)
    }

    #[inline]
    fn dir_seg_bytes_checked(&self, node: &DirNode) -> Option<&[u8]> {
        let start = node.seg_off as usize;
        let end = start.checked_add(node.seg_len as usize)?;
        self.dir_slab().get(start..end)
    }

    #[inline]
    fn dir_seg_bytes(&self, node: &DirNode) -> &[u8] {
        self.dir_seg_bytes_checked(node).unwrap_or(&[])
    }

    #[inline]
    fn dir_seg_str(&self, node: &DirNode) -> &str {
        std::str::from_utf8(self.dir_seg_bytes(node)).unwrap_or("")
    }

    #[inline]
    pub fn dir_path_mask(&self, dir_id: u32) -> u64 {
        self.dir_nodes()
            .get(dir_id as usize)
            .map(|n| n.path_mask)
            .unwrap_or(0)
    }

    #[inline]
    pub fn dir_full_len(&self, dir_id: u32) -> usize {
        self.dir_nodes()
            .get(dir_id as usize)
            .map(|n| n.full_len as usize)
            .unwrap_or(0)
    }

    #[inline]
    pub fn dir_ends_with_sep(&self, dir_id: u32) -> bool {
        let Some(node) = self.dir_nodes().get(dir_id as usize) else {
            return false;
        };
        matches!(self.dir_seg_bytes(node).last(), Some(b'/') | Some(b'\\'))
    }

    pub fn dir_equals(&self, mut dir_id: u32, target: &str) -> bool {
        let nodes = self.dir_nodes();
        let Some(first) = nodes.get(dir_id as usize) else {
            return false;
        };
        let mut target = target.as_bytes();
        if first.full_len as usize != target.len() {
            return false;
        }
        for _ in 0..MAX_DIR_DEPTH {
            let Some(node) = nodes.get(dir_id as usize) else {
                return false;
            };
            let Some(seg) = self.dir_seg_bytes_checked(node) else {
                return false;
            };
            if !target.ends_with(seg) {
                return false;
            }
            target = &target[..target.len() - seg.len()];
            if node.parent == NO_PARENT {
                return node.sep == 0 && target.is_empty();
            }
            if node.sep != 0 {
                if !matches!(node.sep, b'/' | b'\\') || target.last() != Some(&node.sep) {
                    return false;
                }
                target = &target[..target.len() - 1];
            }
            dir_id = node.parent;
        }
        false
    }

    pub fn lookup_dir(&self, dir: &str) -> Option<u32> {
        let nodes = self.dir_nodes();
        let buckets = self.dir_buckets();
        if nodes.is_empty() || buckets.is_empty() {
            return None;
        }
        let hash = fnv1a_bytes(dir.as_bytes());
        let mask = buckets.len() - 1;
        let mut slot = (hash as usize) & mask;
        for _ in 0..buckets.len() {
            let idx = buckets[slot];
            if idx == EMPTY_BUCKET {
                return None;
            }
            let node = nodes.get(idx as usize)?;
            if node.full_hash == hash && self.dir_equals(idx, dir) {
                return Some(idx);
            }
            slot = (slot + 1) & mask;
        }
        None
    }

    pub fn write_dir_to(&self, dir_id: u32, out: &mut String) {
        out.clear();
        let nodes = self.dir_nodes();
        let Some(leaf) = nodes.get(dir_id as usize) else {
            return;
        };
        out.reserve((leaf.full_len as usize).min(65_536));

        let mut stack_buf = [0u32; 48];
        let mut stack_len = 0usize;
        let mut overflow: Option<Vec<u32>> = None;

        let mut cur = dir_id;
        let mut steps = 0usize;
        while cur != NO_PARENT && steps < MAX_DIR_DEPTH {
            let Some(node) = nodes.get(cur as usize) else {
                break;
            };
            if let Some(ref mut vec) = overflow {
                vec.push(cur);
            } else if stack_len < stack_buf.len() {
                stack_buf[stack_len] = cur;
                stack_len += 1;
            } else {
                let mut vec = Vec::with_capacity(64);
                vec.extend_from_slice(&stack_buf);
                vec.push(cur);
                overflow = Some(vec);
            }
            cur = node.parent;
            steps += 1;
        }

        let chain: &[u32] = match overflow {
            Some(ref vec) => vec.as_slice(),
            None => &stack_buf[..stack_len],
        };
        for &id in chain.iter().rev() {
            if let Some(node) = nodes.get(id as usize) {
                if matches!(node.sep, b'/' | b'\\') {
                    out.push(node.sep as char);
                }
                out.push_str(self.dir_seg_str(node));
            }
        }
    }

    pub fn build_full_path(&self, dir_id: u32, name: &str) -> String {
        let dir_len = self.dir_full_len(dir_id);
        if dir_len == 0 {
            return name.to_owned();
        }
        let ends_sep = self.dir_ends_with_sep(dir_id);
        let cap = dir_len
            .min(65_536)
            .saturating_add(usize::from(!ends_sep))
            .saturating_add(name.len());
        let mut out = String::with_capacity(cap);
        self.write_dir_to(dir_id, &mut out);
        if !ends_sep {
            let sep = if out.contains('\\') && !out.contains('/') {
                '\\'
            } else {
                '/'
            };
            out.push(sep);
        }
        out.push_str(name);
        out
    }

    pub fn is_self_or_ancestor(&self, mut dir_id: u32, ancestor_id: u32) -> bool {
        let nodes = self.dir_nodes();
        let Some(anc) = nodes.get(ancestor_id as usize) else {
            return false;
        };
        let anc_len = anc.full_len;
        for _ in 0..MAX_DIR_DEPTH {
            if dir_id == NO_PARENT {
                return false;
            }
            if dir_id == ancestor_id {
                return true;
            }
            let Some(node) = nodes.get(dir_id as usize) else {
                return false;
            };
            if node.full_len <= anc_len {
                return false;
            }
            dir_id = node.parent;
        }
        false
    }

    pub fn starts_with_slash(&self, mut dir_id: u32) -> bool {
        let nodes = self.dir_nodes();
        for _ in 0..MAX_DIR_DEPTH {
            if dir_id == NO_PARENT {
                return false;
            }
            let Some(node) = nodes.get(dir_id as usize) else {
                return false;
            };
            if node.parent == NO_PARENT {
                return self.dir_seg_bytes(node).first() == Some(&b'/');
            }
            if let Some(p) = nodes.get(node.parent as usize)
                && p.full_len == 0
            {
                return node.sep == b'/';
            }
            dir_id = node.parent;
        }
        false
    }

    pub fn lookup_dir_and_name(&self, dir: &str, name: &str) -> Option<usize> {
        let dir_id = self.lookup_dir(dir)?;
        let buckets = self.record_buckets();
        let records = self.records();
        if buckets.is_empty() || records.is_empty() {
            return None;
        }
        let name_bytes = name.as_bytes();
        let key_hash = hash_dir_id_and_name(dir_id, name_bytes);
        let mask = buckets.len() - 1;
        let mut slot = (key_hash as usize) & mask;
        for _ in 0..buckets.len() {
            let idx = buckets[slot];
            if idx == EMPTY_BUCKET {
                return None;
            }
            let rec = records.get(idx as usize)?;
            if rec.dir_id == dir_id && self.name_bytes(rec) == name_bytes {
                return Some(idx as usize);
            }
            slot = (slot + 1) & mask;
        }
        None
    }

    pub fn lookup_full_path(&self, full_path: &str) -> Option<usize> {
        let p = Path::new(full_path);
        let name_os = p.file_name()?;
        let dir = p.parent().map(|d| d.to_string_lossy()).unwrap_or_default();
        let name = name_os.to_string_lossy();
        self.lookup_dir_and_name(&dir, &name)
    }
}

/// Checks if a snapshot file exists and is a flat zero-copy `TUFFIDX4` v2 snapshot.
pub fn snapshot_file_is_v4_mmap(snapshot_path: &Path) -> bool {
    if !fs::metadata(snapshot_path)
        .is_ok_and(|m| m.is_file() && m.len() >= MMAP_METADATA_LEN as u64)
    {
        return false;
    }
    is_v4_mmap_snapshot_file(snapshot_path).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    use crate::scanner::{RawScannedEntry, ScannedDirGroup, ScannedGroupEntry};
    use crate::scorer::{SearchArenaOptions, search_arena, search_arena_with_options};
    use crate::snapshot::{
        SNAPSHOT_MAGIC_V3, append_delta_wal, encode_snapshot_bytes, load_snapshot_mmap_standalone,
        load_snapshot_standalone, wal_path_for_snapshot,
    };

    fn unique_test_path(tag: &str) -> std::path::PathBuf {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "tuffidx4-mmap-{tag}-{}-{id}.bin",
            std::process::id()
        ))
    }

    #[test]
    fn round_trips_tuffidx4_mmap_with_cow_overlay_wal_reconcile_and_v3_fallback() {
        let snap_v4 = unique_test_path("roundtrip-v4");
        let snap_v3 = unique_test_path("roundtrip-v3");
        let wal_v4 = wal_path_for_snapshot(&snap_v4);
        let _ = fs::remove_file(&snap_v4);
        let _ = fs::remove_file(&snap_v3);
        let _ = fs::remove_file(&wal_v4);

        let mut arena = ArenaState::new();
        arena.last_scan_ms = 7.25;
        arena.upsert_with_meta(
            "/Users/dev/docs",
            "重庆银行Report😀.pdf",
            false,
            300,
            4096,
            250,
            true,
        );
        arena.upsert_with_meta(
            "/Users/dev/src",
            "file-provider-search.rs",
            false,
            400,
            1024,
            350,
            true,
        );
        arena.upsert_with_meta("/Users/dev/src", "stale.ts", false, 100, 512, 90, true);
        arena.upsert("/Users/dev/old", "gone.md", false, 50);
        arena.upsert("/Users/dev", "src", true, 200);
        arena.upsert("/Users/dev/docs", "İabc.txt", false, 150);

        let written = save_snapshot_v4(&arena, &snap_v4).expect("save_snapshot_v4 succeeds");
        assert!(written >= MMAP_METADATA_LEN);
        assert!(written.is_multiple_of(MMAP_ALIGNMENT));
        assert!(is_v4_mmap_snapshot_file(&snap_v4).unwrap());

        // Mount zero-copy mmap
        let (mut mounted, info) = load_snapshot_mmap_standalone(
            &snap_v4,
            MmapLoadOptions {
                verify_checksum: true,
                will_need: true,
            },
        )
        .expect("mmap mount succeeds");
        assert!(info.mmap_backed);
        assert_eq!(info.format_name, "tuffidx4-mmap");
        assert_eq!(info.active_count, 6);
        assert_eq!(mounted.active_files, 5);
        assert_eq!(mounted.active_dirs, 1);
        assert_eq!(mounted.last_scan_ms, 7.25);
        assert_eq!(
            mounted.records.len(),
            0,
            "cold mmap load must have 0 overlay records"
        );
        assert!(mounted.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));
        assert!(mounted.has_full_path("/Users/dev/src/file-provider-search.rs"));
        assert!(mounted.has_full_path("/Users/dev/src"));

        // Verify search features directly over zero-copy mmap (pinyin, fzf, ext filter, stat meta, unicode)
        let py = search_arena(&mounted, "chongqingyinxing", 10, None, None);
        assert_eq!(py.items.len(), 1);
        assert_eq!(py.items[0].name, "重庆银行Report😀.pdf");
        assert_eq!(py.items[0].size, Some(4096.0));
        assert_eq!(py.items[0].ctime_ms, Some(250_000.0));
        assert_eq!(py.items[0].matched_ranges, vec![vec![0, 4]]);

        let fzf = search_arena(&mounted, "fps", 10, None, None);
        assert!(
            fzf.items
                .iter()
                .any(|i| i.name == "file-provider-search.rs")
        );

        let ext_res = search_arena(&mounted, "", 10, Some(&vec!["pdf".into()]), Some("file"));
        assert_eq!(ext_res.items.len(), 1);
        assert_eq!(ext_res.items[0].name, "重庆银行Report😀.pdf");

        let tr_res = search_arena(&mounted, "abc", 10, None, None);
        assert_eq!(tr_res.items.len(), 1);
        assert_eq!(tr_res.items[0].matched_ranges, vec![vec![1, 4]]);

        // Verify buffered fallback produces identical results
        let buffered_base = Arc::new(
            MmapArenaBase::open_buffered(&snap_v4, MmapLoadOptions::default())
                .expect("buffered mount succeeds"),
        );
        assert!(!buffered_base.is_os_mmap());
        let buffered_arena = ArenaState::from_mmap_base(buffered_base);
        let buf_py = search_arena(&buffered_arena, "chongqingyinxing", 10, None, None);
        assert_eq!(buf_py.items.len(), 1);
        assert_eq!(buf_py.items[0].path, py.items[0].path);

        // CoW isolation: snapshot Arc before mutating overlay
        let reader_snap = Arc::new(mounted.clone());

        // Live CoW mutations on mmap base: add new file, update existing file, delete file & prefix
        mounted.upsert_with_meta(
            "/Users/dev/live",
            "fresh-overlay.rs",
            false,
            900,
            2048,
            880,
            true,
        );
        mounted.upsert_with_meta(
            "/Users/dev/src",
            "file-provider-search.rs",
            false,
            999,
            8192,
            950,
            true,
        );
        assert!(mounted.remove_full_path("/Users/dev/src/stale.ts"));
        assert_eq!(mounted.remove_prefix("/Users/dev/old"), 1);

        // Old reader snapshot still sees pre-mutation state!
        assert!(reader_snap.has_full_path("/Users/dev/src/stale.ts"));
        assert!(reader_snap.has_full_path("/Users/dev/old/gone.md"));
        assert!(!reader_snap.has_full_path("/Users/dev/live/fresh-overlay.rs"));

        // Mutated arena merges mmap base + CoW overlay accurately (no duplicates for updated file!)
        assert!(mounted.is_mmap_backed());
        assert!(!mounted.has_full_path("/Users/dev/src/stale.ts"));
        assert!(!mounted.has_full_path("/Users/dev/old/gone.md"));
        assert!(mounted.has_full_path("/Users/dev/live/fresh-overlay.rs"));
        assert!(mounted.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));
        assert_eq!(mounted.active_files, 4);

        let merged_rs = search_arena(&mounted, "", 20, Some(&vec!["rs".into()]), Some("file"));
        assert_eq!(merged_rs.items.len(), 2);
        let updated_hit = merged_rs
            .items
            .iter()
            .find(|i| i.name == "file-provider-search.rs")
            .expect("updated file present");
        assert_eq!(updated_hit.mtime_sec, 999);
        assert_eq!(updated_hit.size, Some(8192.0));
        assert!(merged_rs.items.iter().any(|i| i.name == "fresh-overlay.rs"));

        let stale_search = search_arena(&mounted, "stale", 10, None, None);
        assert!(stale_search.items.is_empty());

        // Typo fallback merges mmap base + overlay
        let typo = search_arena_with_options(
            &mounted,
            "fresh-overlya",
            &SearchArenaOptions {
                limit: 10,
                enable_typo: true,
                ..SearchArenaOptions::default()
            },
        );
        assert!(typo.items.iter().any(|i| i.name == "fresh-overlay.rs"));

        // Reconciling an unchanged mmap directory revives base records in place (0 mutations, 0 overlay growth)
        let overlay_before = mounted.records.len();
        let rec_out = mounted.reconcile_groups_without_compaction(
            &["/Users/dev/docs".into()],
            &[],
            vec![ScannedDirGroup::from_entries(
                "/Users/dev/docs".into(),
                vec![
                    ScannedGroupEntry {
                        name: "重庆银行Report😀.pdf".into(),
                        is_dir: false,
                        mtime_sec: 300,
                    },
                    ScannedGroupEntry {
                        name: "İabc.txt".into(),
                        is_dir: false,
                        mtime_sec: 150,
                    },
                ],
            )],
            vec![],
            1.0,
        );
        assert_eq!(rec_out.mutated_count, 0);
        assert_eq!(mounted.records.len(), overlay_before);
        assert!(mounted.is_mmap_backed());
        assert!(mounted.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));

        // Compaction folds tombstones + overlay cleanly into a 0-tombstone arena
        mounted.compact_if_needed();
        assert_eq!(mounted.tombstones, 0);
        assert_eq!(mounted.active_files, 4);
        assert_eq!(mounted.active_dirs, 1);
        assert!(mounted.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));
        assert!(mounted.has_full_path("/Users/dev/live/fresh-overlay.rs"));
        assert!(!mounted.has_full_path("/Users/dev/src/stale.ts"));

        // Append WAL on top of TUFFIDX4 v2 mmap snapshot -> reload replays into CoW overlay while staying mmap-backed!
        append_delta_wal(
            &snap_v4,
            &[RawScannedEntry {
                dir: "/Users/dev/wal".into(),
                name: "wal-delta.rs".into(),
                is_dir: false,
                mtime_sec: 1234,
            }],
            &["/Users/dev/src/stale.ts".into()],
            &[],
        )
        .expect("wal append");
        let (wal_mounted, wal_info) =
            load_snapshot_mmap_standalone(&snap_v4, MmapLoadOptions::default())
                .expect("mmap + wal reload succeeds");
        assert!(wal_info.mmap_backed);
        assert_eq!(wal_info.wal_frames_replayed, 1);
        assert!(wal_mounted.has_full_path("/Users/dev/wal/wal-delta.rs"));
        assert!(!wal_mounted.has_full_path("/Users/dev/src/stale.ts"));
        assert!(wal_mounted.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));

        // Re-save compacted TUFFIDX4 v2 folds overlay & tombstones cleanly to 0 tombstones
        let resaved_bytes = save_snapshot_v4(&wal_mounted, &snap_v4).expect("resave v4 succeeds");
        assert!(resaved_bytes >= MMAP_METADATA_LEN);
        assert!(!wal_v4.exists());
        let (clean, _) = load_snapshot_standalone(&snap_v4).expect("clean reload");
        assert!(clean.is_mmap_backed());
        assert_eq!(clean.tombstones, 0);
        assert_eq!(clean.records.len(), 0);
        assert!(clean.has_full_path("/Users/dev/wal/wal-delta.rs"));
        assert!(!clean.has_full_path("/Users/dev/src/stale.ts"));

        // Backward-compatible TUFFIDX3 fallback through `load_snapshot_mmap_standalone`
        let raw_v4_varint = encode_snapshot_bytes(&arena);
        let mut raw_v3 = Vec::with_capacity(raw_v4_varint.len() - 4);
        raw_v3.extend_from_slice(SNAPSHOT_MAGIC_V3);
        raw_v3.extend_from_slice(&raw_v4_varint[8..40]);
        raw_v3.extend_from_slice(&raw_v4_varint[44..]);
        fs::write(&snap_v3, &raw_v3).unwrap();
        let (v3_loaded, v3_info) =
            load_snapshot_mmap_standalone(&snap_v3, MmapLoadOptions::default())
                .expect("TUFFIDX3 fallback succeeds");
        assert!(!v3_info.mmap_backed);
        assert_eq!(v3_info.snapshot_version, 3);
        assert_eq!(v3_info.format_name, "tuffidx3");
        assert!(v3_loaded.has_full_path("/Users/dev/docs/重庆银行Report😀.pdf"));

        let _ = fs::remove_file(&snap_v4);
        let _ = fs::remove_file(&snap_v3);
        let _ = fs::remove_file(&wal_v4);
    }

    #[test]
    fn fails_closed_on_truncated_corrupt_unaligned_and_overlapping_tuffidx4_files() {
        let path = unique_test_path("corrupt");
        let mut arena = ArenaState::new();
        for i in 0..200 {
            arena.upsert("/Users/dev/proj", &format!("file-{i}.rs"), false, 100 + i);
        }
        let valid = encode_snapshot_v4_bytes(&arena).expect("encode valid v4");
        assert!(valid.len() > MMAP_METADATA_LEN + 256);

        // 1. Truncated files at various lengths (0, 8, 12, 64, 255, valid.len() - 64)
        for trunc in [0usize, 8, 12, 64, 255, valid.len() - 64] {
            fs::write(&path, &valid[..trunc]).unwrap();
            assert!(
                load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).is_err(),
                "truncated length {trunc} must fail closed"
            );
        }

        // 2. Unaligned trailing bytes (not multiple of 64)
        let mut unaligned = valid.clone();
        unaligned.extend_from_slice(b"1234567");
        fs::write(&path, &unaligned).unwrap();
        let err = load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).unwrap_err();
        assert!(
            err.contains("Unaligned"),
            "expected Unaligned error, got: {err}"
        );

        // 3. Single-bit flip in header (including spot_crc32/payload_hash at [52..64]) -> header CRC32 rejection
        for bit_off in [36usize, 52usize, 56usize] {
            let mut bad_hdr = valid.clone();
            bad_hdr[bit_off] ^= 0x01;
            fs::write(&path, &bad_hdr).unwrap();
            let err = load_snapshot_mmap_standalone(
                &path,
                MmapLoadOptions {
                    verify_checksum: false,
                    will_need: false,
                },
            )
            .unwrap_err();
            assert!(
                err.contains("CRC32"),
                "expected header CRC32 error at byte {bit_off}, got: {err}"
            );
        }

        // 4. Single-bit flip in file tail -> spot CRC32 rejection
        let mut bad_tail = valid.clone();
        let last = bad_tail.len() - 1;
        bad_tail[last] ^= 0x80;
        fs::write(&path, &bad_tail).unwrap();
        let err = load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).unwrap_err();
        assert!(
            err.contains("spot CRC32"),
            "expected spot CRC32 error, got: {err}"
        );

        // 5. Single-bit flip in middle of payload -> full payload checksum rejection
        let mut bad_mid = valid.clone();
        let mid = MMAP_METADATA_LEN + (bad_mid.len() - MMAP_METADATA_LEN) / 2;
        bad_mid[mid] ^= 0x40;
        fs::write(&path, &bad_mid).unwrap();
        let err = load_snapshot_mmap_standalone(
            &path,
            MmapLoadOptions {
                verify_checksum: true,
                will_need: false,
            },
        )
        .unwrap_err();
        assert!(
            err.contains("checksum") || err.contains("CRC32"),
            "expected checksum error, got: {err}"
        );

        // 6. Crafted unaligned section offset with recomputed header CRC -> alignment check rejects!
        let mut bad_sec = valid.clone();
        let mut sections = read_sections_from_bytes(&bad_sec).unwrap();
        sections[SEC_HOT_RECORDS].offset += 8; // breaks 64-byte alignment
        let mut hdr = read_header_from_bytes(&bad_sec).unwrap();
        write_header_and_sections(&mut bad_sec[0..MMAP_METADATA_LEN], &hdr, &sections);
        hdr.header_crc32 = compute_header_crc32(&bad_sec[0..MMAP_METADATA_LEN]);
        bad_sec[48..52].copy_from_slice(&hdr.header_crc32.to_le_bytes());
        fs::write(&path, &bad_sec).unwrap();
        let err = load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).unwrap_err();
        assert!(
            err.contains("aligned"),
            "expected alignment error, got: {err}"
        );

        // 7. Crafted overlapping sections with recomputed header CRC -> overlap check rejects!
        let mut overlap = valid.clone();
        let mut sections2 = read_sections_from_bytes(&overlap).unwrap();
        sections2[SEC_NAME_SLAB].offset = sections2[SEC_HOT_RECORDS].offset;
        let mut hdr2 = read_header_from_bytes(&overlap).unwrap();
        write_header_and_sections(&mut overlap[0..MMAP_METADATA_LEN], &hdr2, &sections2);
        hdr2.header_crc32 = compute_header_crc32(&overlap[0..MMAP_METADATA_LEN]);
        overlap[48..52].copy_from_slice(&hdr2.header_crc32.to_le_bytes());
        fs::write(&path, &overlap).unwrap();
        let err = load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).unwrap_err();
        assert!(
            err.contains("overlaps"),
            "expected overlap error, got: {err}"
        );

        // 8. Legacy TUFFIDX2 rejected cleanly
        fs::write(&path, b"TUFFIDX2\x00\x00\x00\x00").unwrap();
        let err = load_snapshot_mmap_standalone(&path, MmapLoadOptions::default()).unwrap_err();
        assert!(err.contains("TUFFIDX3"));

        // 9. Empty arena round-trips cleanly through TUFFIDX4 mmap
        let empty_arena = ArenaState::new();
        let empty_bytes = save_snapshot_v4(&empty_arena, &path).expect("save empty v4");
        assert_eq!(empty_bytes, MMAP_METADATA_LEN);
        let (empty_loaded, empty_info) =
            load_snapshot_mmap_standalone(&path, MmapLoadOptions::default())
                .expect("load empty v4");
        assert!(empty_info.mmap_backed);
        assert_eq!(empty_loaded.active_files, 0);
        assert_eq!(empty_loaded.active_dirs, 0);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn corrupted_middle_dir_node_non_ascii_sep_never_panics_in_demand_paged_mode() {
        let path = unique_test_path("corrupt-dir-sep");
        let mut arena = ArenaState::new();
        for i in 0..48 {
            arena.upsert(
                &format!("/Users/dev/d{i}/中"),
                &format!("f{i}.txt"),
                false,
                100 + i,
            );
        }
        let mut raw = encode_snapshot_v4_bytes(&arena).expect("encode valid v4");
        let sections = read_sections_from_bytes(&raw).expect("read sections");
        let dir_sec = sections[SEC_DIR_NODES];
        let dir_start = dir_sec.offset as usize;
        let dir_end = dir_start + dir_sec.byte_len as usize;

        // Locate middle DirNodes strictly outside the first/last 64-byte spot-CRC windows.
        let clean_base = MmapArenaBase::from_aligned_bytes(&raw, MmapLoadOptions::default())
            .expect("clean mount");
        let target_dir = "/Users/dev/d24/中";
        let target_dir_id = clean_base
            .lookup_dir(target_dir)
            .expect("lookup target dir") as usize;
        let oob_dir_id = clean_base
            .lookup_dir("/Users/dev/d25/中")
            .expect("lookup oob dir") as usize;

        let target_off = dir_start + target_dir_id * size_of::<DirNode>();
        let oob_off = dir_start + oob_dir_id * size_of::<DirNode>();
        assert!(target_off >= dir_start + 64 && target_off + size_of::<DirNode>() <= dir_end - 64);
        assert!(oob_off >= dir_start + 64 && oob_off + size_of::<DirNode>() <= dir_end - 64);

        // 1. Corrupt target DirNode: seg_len = 0, sep = 0xAD (trailing UTF-8 byte of '中').
        //    Previously `MmapArenaBase::dir_equals` sliced `&target[..target.len() - 1]` inside
        //    '中', causing a UTF-8 char-boundary panic / SIGABRT across FFI!
        raw[target_off + 12..target_off + 14].copy_from_slice(&0u16.to_le_bytes()); // seg_len = 0
        raw[target_off + 14] = 0xAD; // trailing byte of '中' (E4 B8 AD)

        // 2. Corrupt second middle DirNode with huge full_len and OOB seg_off/seg_len.
        raw[oob_off + 4..oob_off + 8].copy_from_slice(&u32::MAX.to_le_bytes()); // seg_off = OOB
        raw[oob_off + 8..oob_off + 12].copy_from_slice(&u32::MAX.to_le_bytes()); // full_len = 4 GiB
        raw[oob_off + 12..oob_off + 14].copy_from_slice(&16u16.to_le_bytes()); // seg_len = 16

        fs::write(&path, &raw).unwrap();

        // Demand-paged mount (`verify_checksum: false`) succeeds because mid-section bytes are
        // outside header + spot-CRC windows, and every query must fail safely with ZERO panic.
        let (mounted, info) = load_snapshot_mmap_standalone(
            &path,
            MmapLoadOptions {
                verify_checksum: false,
                will_need: false,
            },
        )
        .expect("demand-paged mount succeeds");
        assert!(info.mmap_backed);
        assert!(!mounted.has_full_path("/Users/dev/d24/中/f24.txt"));
        assert!(!mounted.has_full_path("/Users/dev/d25/中/f25.txt"));

        let base = mounted.mmap_base.as_ref().expect("mmap base present");
        assert!(base.lookup_dir(target_dir).is_none());
        assert!(!base.dir_equals(target_dir_id as u32, target_dir));
        assert!(!base.dir_equals(oob_dir_id as u32, "/Users/dev/d25/中"));

        // Reconstructing corrupted paths must not OOM or panic.
        let mut dir_buf = String::new();
        base.write_dir_to(target_dir_id as u32, &mut dir_buf);
        let built = base.build_full_path(oob_dir_id as u32, "f25.txt");
        assert!(built.ends_with("f25.txt"));

        // Search across the corrupted demand-paged arena must also complete without panic.
        let _ = search_arena(&mounted, "f24", 10, None, None);

        // Full checksum verification still rejects the mid-section corruption immediately.
        assert!(
            load_snapshot_mmap_standalone(
                &path,
                MmapLoadOptions {
                    verify_checksum: true,
                    will_need: false,
                },
            )
            .is_err()
        );

        let _ = fs::remove_file(&path);
    }

    #[cfg(unix)]
    #[test]
    fn unix_madvise_willneed_aligns_to_runtime_os_page_size() {
        let path = unique_test_path("madvise-pagesize");
        let mut arena = ArenaState::new();
        for d in 0..80 {
            for f in 0..10 {
                arena.upsert(
                    &format!("/Users/dev/workspace/module-{d}"),
                    &format!("source-file-{f}.rs"),
                    false,
                    100 + d * 10 + f,
                );
            }
        }
        save_snapshot_v4(&arena, &path).expect("save v4");
        let mmap = UnixMmap::open_readonly(&path).expect("open unix mmap");
        let page_size = unix_page_size();
        assert!(page_size.is_power_of_two() && page_size >= 4096);

        let sections = read_sections_from_bytes(mmap.as_bytes()).expect("read sections");
        let hot = sections[SEC_HOT_RECORDS];
        assert!(hot.byte_len > 0);
        // Verify unaligned-to-16KiB offsets (e.g. 4096 and section offsets) succeed without EINVAL!
        if mmap.len > 4096 {
            mmap.advise_willneed_range_checked(4096, 128)
                .expect("madvise on 4096-byte offset must align to OS page size without EINVAL");
        }
        mmap.advise_willneed_range_checked(hot.offset as usize, hot.byte_len as usize)
            .expect("madvise on SEC_HOT_RECORDS must succeed without EINVAL");

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn benchmark_tuffidx4_mmap_cold_load_262k_records_under_2ms() {
        let dir_count = 5_243usize;
        let files_per_dir = 50usize; // 262,150 records
        let exts = [
            "ts", "tsx", "rs", "md", "pdf", "json", "png", "swift", "py", "txt",
        ];
        let mut groups = Vec::with_capacity(dir_count);
        for d in 0..dir_count {
            let dir = format!("/Users/dev/Workspace/org-{}/repo-{}/sub-{d}", d % 8, d % 64);
            let mut entries = Vec::with_capacity(files_per_dir);
            for f in 0..files_per_dir {
                let g = d * files_per_dir + f;
                let name = if g == 131_072 {
                    "quarterly-report-target.pdf".to_string()
                } else if g == 200_000 {
                    "重庆架构设计.md".to_string()
                } else {
                    format!("module-{}-{f}.{}", g % 997, exts[g % exts.len()])
                };
                entries.push(ScannedGroupEntry {
                    name,
                    is_dir: false,
                    mtime_sec: 1_700_000_000 + (g as u32 % 86_400),
                });
            }
            groups.push(ScannedDirGroup::from_entries(dir, entries));
        }

        let mut arena = ArenaState::new();
        arena.replace_from_groups(groups, 42.0);
        assert_eq!(arena.active_files, 262_150);

        let snap_v4 = unique_test_path("bench-262k-v4");
        let snap_v3 = unique_test_path("bench-262k-v3");
        let _ = fs::remove_file(&snap_v4);
        let _ = fs::remove_file(&snap_v3);

        let v4_bytes = save_snapshot_v4(&arena, &snap_v4).expect("save v4 262k");
        let raw_v4_varint = encode_snapshot_bytes(&arena);
        let mut raw_v3 = Vec::with_capacity(raw_v4_varint.len() - 4);
        raw_v3.extend_from_slice(SNAPSHOT_MAGIC_V3);
        raw_v3.extend_from_slice(&raw_v4_varint[8..40]);
        raw_v3.extend_from_slice(&raw_v4_varint[44..]);
        fs::write(&snap_v3, &raw_v3).unwrap();
        drop(arena);

        // Warm SearchPool threads before timing
        let _ = SearchPool::init_global();

        // 1. Measure legacy TUFFIDX3 cold parse
        let t_v3 = Instant::now();
        let (v3_arena, _) = load_snapshot_standalone(&snap_v3).expect("load v3 262k");
        let v3_ms = t_v3.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(v3_arena.active_files, 262_150);
        drop(v3_arena);

        // 2. Measure TUFFIDX4 mmap cold load (demand-paged header+spot verification)
        let t_dp = Instant::now();
        let (dp_arena, dp_info) = load_snapshot_mmap_standalone(
            &snap_v4,
            MmapLoadOptions {
                verify_checksum: false,
                will_need: false,
            },
        )
        .expect("mmap demand-paged load 262k");
        let dp_ms = t_dp.elapsed().as_secs_f64() * 1000.0;
        assert!(dp_info.mmap_backed);
        assert_eq!(dp_arena.active_files, 262_150);
        let hit = search_arena(&dp_arena, "quarterly-report-target", 10, None, None);
        assert_eq!(hit.items.len(), 1);
        assert_eq!(hit.items[0].name, "quarterly-report-target.pdf");
        let hit_cn = search_arena(&dp_arena, "chongqingjiagou", 10, None, None);
        assert_eq!(hit_cn.items.len(), 1);
        assert_eq!(hit_cn.items[0].name, "重庆架构设计.md");
        drop(dp_arena);

        // 3. Measure TUFFIDX4 mmap cold load WITH full parallel payload checksum
        let t_full = Instant::now();
        let (full_arena, _) = load_snapshot_mmap_standalone(
            &snap_v4,
            MmapLoadOptions {
                verify_checksum: true,
                will_need: false,
            },
        )
        .expect("mmap full-checksum load 262k");
        let full_ms = t_full.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(full_arena.active_files, 262_150);
        let heap_kb = full_arena.memory_bytes() as f64 / 1024.0;
        drop(full_arena);

        eprintln!(
            "[BENCH] 262k records: TUFFIDX3 parse={v3_ms:.2}ms | TUFFIDX4 mmap demand-paged={dp_ms:.3}ms | TUFFIDX4 mmap full-checksum={full_ms:.3}ms | file={:.2} MiB | rust_heap={heap_kb:.1} KiB",
            v4_bytes as f64 / (1024.0 * 1024.0)
        );

        let _ = fs::remove_file(&snap_v4);
        let _ = fs::remove_file(&snap_v3);

        #[cfg(not(debug_assertions))]
        {
            assert!(
                dp_ms < 2.0,
                "TUFFIDX4 mmap demand-paged cold load ({dp_ms:.3}ms) exceeded 2.0ms target"
            );
            assert!(
                full_ms < 5.0,
                "TUFFIDX4 mmap full-checksum cold load ({full_ms:.3}ms) exceeded 5.0ms ceiling"
            );
        }
    }
}
