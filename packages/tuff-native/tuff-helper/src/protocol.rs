use std::io::{self, Read, Write};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const EMBEDDING_MODEL_KEY: &str = "google/embeddinggemma-2@bfcd298762cc34d0357ece5ebdd31791a3a374d8/llama.cpp-vectors1/text-q8_0+mmproj-q8_0/dim768";
pub const EMBEDDING_DEFAULT_DIM: usize = 768;

/// Read a single 4-byte big-endian length-prefixed frame.
/// Returns `Ok(None)` on clean EOF at a frame boundary.
pub fn read_frame<R: Read>(reader: &mut R, max_frame_bytes: usize) -> io::Result<Option<Vec<u8>>> {
    let mut header = [0u8; 4];
    let mut read = 0usize;
    while read < 4 {
        match reader.read(&mut header[read..]) {
            Ok(0) => {
                if read == 0 {
                    return Ok(None);
                }
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "truncated RPC frame length header",
                ));
            }
            Ok(n) => read += n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }

    let len = u32::from_be_bytes(header) as usize;
    if len == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "empty RPC frame payload",
        ));
    }
    if len > max_frame_bytes {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("RPC frame length {len} exceeds maximum {max_frame_bytes}"),
        ));
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

/// Write a single 4-byte big-endian length-prefixed frame and flush.
pub fn write_frame<W: Write>(
    writer: &mut W,
    payload: &[u8],
    max_frame_bytes: usize,
) -> io::Result<()> {
    if payload.is_empty() || payload.len() > max_frame_bytes {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "RPC response frame size {} out of bounds (1..={max_frame_bytes})",
                payload.len()
            ),
        ));
    }
    let len_bytes = (payload.len() as u32).to_be_bytes();
    writer.write_all(&len_bytes)?;
    writer.write_all(payload)?;
    writer.flush()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcErrorPayload {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcErrorPayload>,
}

impl RpcResponse {
    pub fn ok<T: Serialize>(id: u64, value: T) -> Self {
        match serde_json::to_value(value) {
            Ok(v) => Self {
                id,
                ok: true,
                result: Some(v),
                error: None,
            },
            Err(err) => Self::err(id, "ERR_SERIALIZE", err.to_string()),
        }
    }

    pub fn err(id: u64, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            result: None,
            error: Some(RpcErrorPayload {
                code: code.into(),
                message: message.into(),
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonReadyBanner {
    pub ready: bool,
    pub pid: u32,
    pub socket: String,
    pub protocol_version: u32,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingResult {
    pub pong: bool,
    pub pid: u32,
    pub uptime_ms: u64,
    pub protocol_version: u32,
    pub backend: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIndexStats {
    pub file_count: u64,
    pub dir_count: u64,
    pub active_count: u64,
    pub tombstone_count: u64,
    pub arena_bytes: u64,
    pub last_scan_ms: f64,
    pub backend: String,
    pub wal_pending_ops: u64,
    pub wal_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogStats {
    pub total_items: usize,
    pub sources: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorStats {
    pub total_vectors: usize,
    pub dimension: usize,
    pub slab_bytes: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentStats {
    pub total_docs: usize,
    pub total_chunks: usize,
    pub total_terms: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingStatus {
    pub available: bool,
    pub configured: bool,
    pub running: bool,
    pub ready: bool,
    pub helper_path: Option<String>,
    pub model_directory: Option<String>,
    pub model_key: String,
    pub dimension: usize,
    pub text_only: bool,
    pub restart_count: u32,
    pub last_error: Option<String>,
}

impl Default for EmbeddingStatus {
    fn default() -> Self {
        Self {
            available: false,
            configured: false,
            running: false,
            ready: false,
            helper_path: None,
            model_directory: None,
            model_key: EMBEDDING_MODEL_KEY.to_string(),
            dimension: EMBEDDING_DEFAULT_DIM,
            text_only: true,
            restart_count: 0,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatsResult {
    pub pid: u32,
    pub uptime_ms: u64,
    pub protocol_version: u32,
    pub backend: String,
    pub file: FileIndexStats,
    pub catalog: CatalogStats,
    pub vector: VectorStats,
    pub content: ContentStats,
    pub embedding: EmbeddingStatus,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFilterOptions {
    #[serde(default)]
    pub exclude_names: Vec<String>,
    #[serde(default)]
    pub context_dependent_names: Vec<String>,
    #[serde(default)]
    pub project_markers: Vec<String>,
    #[serde(default)]
    pub exclude_dir_suffixes: Vec<String>,
    pub exclude_hidden: Option<bool>,
    #[serde(default)]
    pub exclude_path_prefixes: Vec<String>,
    #[serde(default)]
    pub allow_path_prefixes: Vec<String>,
    pub max_depth: Option<u32>,
    pub include_dirs: Option<bool>,
    pub skip_linked_worktrees: Option<bool>,
    pub max_workers: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIndexRootsParams {
    pub roots: Vec<String>,
    #[serde(default)]
    pub options: Option<ScanFilterOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchParams {
    pub query: String,
    pub limit: Option<usize>,
    pub extensions: Option<Vec<String>>,
    pub type_filter: Option<String>,
    pub verify_exists: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchMatchItem {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub is_dir: bool,
    pub mtime_sec: u32,
    pub mtime_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ctime_ms: Option<u64>,
    #[serde(default)]
    pub verified: bool,
    pub score: f64,
    pub match_kind: String,
    pub matched_ranges: Vec<[usize; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResult {
    pub items: Vec<FileSearchMatchItem>,
    #[serde(default)]
    pub stale_paths: Vec<String>,
    pub total_indexed: u64,
    pub bitmap_rejected: u64,
    pub evaluated_candidates: u64,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeltaEntry {
    pub dir: String,
    pub name: String,
    pub is_dir: bool,
    pub mtime_sec: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileApplyDeltaParams {
    #[serde(default)]
    pub upserts: Vec<DeltaEntry>,
    #[serde(default)]
    pub removed_paths: Vec<String>,
    #[serde(default)]
    pub removed_prefixes: Vec<String>,
    #[serde(default)]
    pub snapshot_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileOptions {
    pub scan_options: Option<ScanFilterOptions>,
    pub recent_mtime_cutoff_sec: Option<u32>,
    pub settle_mtime_cutoff_sec: Option<u32>,
    pub recent_file_cap: Option<usize>,
    #[serde(default)]
    pub novelty_exclude_extensions: Vec<String>,
    #[serde(default)]
    pub novelty_exclude_basenames: Vec<String>,
    #[serde(default)]
    pub novelty_exclude_segments: Vec<String>,
    pub novelty_require_extension: Option<bool>,
    pub novelty_exclude_dotfiles: Option<bool>,
    #[serde(default)]
    pub wal_snapshot_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReconcileSubtreesParams {
    #[serde(default)]
    pub dirs: Vec<String>,
    #[serde(default)]
    pub extra_upserts: Vec<DeltaEntry>,
    #[serde(default)]
    pub removed_paths: Vec<String>,
    #[serde(default)]
    pub removed_prefixes: Vec<String>,
    #[serde(default)]
    pub options: Option<ReconcileOptions>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReconcileResult {
    pub stats: FileIndexStats,
    pub scanned_count: u64,
    pub mutated_count: u64,
    pub new_recent_file_paths: Vec<String>,
    pub settle_candidate_paths: Vec<String>,
    #[serde(default)]
    pub wal_appended: bool,
    #[serde(default = "default_true")]
    pub persisted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persist_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSnapshotPathParams {
    pub snapshot_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSaveSnapshotResult {
    pub bytes_written: u64,
    pub duration_ms: f64,
    pub checksum: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItemInput {
    pub id: String,
    pub source: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub usage_count: u32,
    #[serde(default)]
    pub last_used_ms: Option<u64>,
    #[serde(default)]
    pub completion_boost: Option<f64>,
    #[serde(default)]
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogUpsertParams {
    pub items: Vec<CatalogItemInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRemoveParams {
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogMutationResult {
    pub affected: usize,
    pub total_items: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSearchParams {
    pub query: String,
    pub limit: Option<usize>,
    pub sources: Option<Vec<String>>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSearchMatch {
    pub id: String,
    pub source: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub pinned: bool,
    pub score: f64,
    pub match_kind: String,
    pub matched_ranges: Vec<[usize; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSearchResult {
    pub items: Vec<CatalogSearchMatch>,
    pub total_indexed: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorUpsertItem {
    pub id: String,
    pub source: String,
    pub vector: Vec<f32>,
    #[serde(default)]
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorUpsertParams {
    pub items: Vec<VectorUpsertItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorRemoveParams {
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub id_prefix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorMutationResult {
    pub affected: usize,
    pub total_vectors: usize,
    pub dimension: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorSearchParams {
    pub vector: Vec<f32>,
    pub limit: Option<usize>,
    pub min_score: Option<f32>,
    pub sources: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorSearchMatch {
    pub id: String,
    pub source: String,
    pub score: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorSearchResult {
    pub items: Vec<VectorSearchMatch>,
    pub total_scanned: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentIngestFileParams {
    pub path: String,
    #[serde(default)]
    pub doc_id: Option<String>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
    #[serde(default)]
    pub chunk_size: Option<usize>,
    #[serde(default)]
    pub chunk_overlap: Option<usize>,
    #[serde(default)]
    pub generate_embedding: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentIngestFileResult {
    pub doc_id: String,
    pub path: String,
    pub mime_type: String,
    pub bytes_read: usize,
    pub char_count: usize,
    pub chunk_count: usize,
    pub truncated: bool,
    pub embedded_chunks: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchParams {
    pub query: String,
    pub limit: Option<usize>,
    pub path_prefix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchMatch {
    pub doc_id: String,
    pub path: String,
    pub chunk_index: usize,
    pub score: f64,
    pub snippet: String,
    pub matched_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchResult {
    pub items: Vec<ContentSearchMatch>,
    pub total_docs: usize,
    pub total_chunks: usize,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingConfigureParams {
    pub helper_path: String,
    #[serde(default)]
    pub helper_sha256: Option<String>,
    pub model_directory: String,
    #[serde(default)]
    pub text_only: Option<bool>,
    #[serde(default)]
    pub expected_model: Option<String>,
    #[serde(default)]
    pub expected_revision: Option<String>,
    #[serde(default)]
    pub expected_runtime: Option<String>,
    #[serde(default)]
    pub expected_dtype: Option<String>,
    #[serde(default)]
    pub expected_dim: Option<usize>,
    #[serde(default)]
    pub ready_timeout_ms: Option<u64>,
    #[serde(default)]
    pub request_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingEmbedParams {
    pub text: String,
    #[serde(default)]
    pub upsert_id: Option<String>,
    #[serde(default)]
    pub upsert_source: Option<String>,
    #[serde(default)]
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingEmbedResult {
    pub vector: Vec<f32>,
    pub dimension: usize,
    pub model_key: String,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShutdownResult {
    pub shutting_down: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn frame_roundtrip_and_bounds() {
        let mut buf = Vec::new();
        let req = RpcRequest {
            id: 42,
            method: "ping".into(),
            params: Value::Null,
        };
        let bytes = serde_json::to_vec(&req).unwrap();
        write_frame(&mut buf, &bytes, DEFAULT_MAX_FRAME_BYTES).unwrap();

        let mut cursor = Cursor::new(buf);
        let decoded = read_frame(&mut cursor, DEFAULT_MAX_FRAME_BYTES)
            .unwrap()
            .unwrap();
        let parsed: RpcRequest = serde_json::from_slice(&decoded).unwrap();
        assert_eq!(parsed.id, 42);
        assert_eq!(parsed.method, "ping");
        assert!(
            read_frame(&mut cursor, DEFAULT_MAX_FRAME_BYTES)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn frame_rejects_oversize_and_zero_length() {
        let zero = [0u8; 4];
        let err = read_frame(&mut Cursor::new(zero), 1024).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);

        let too_big = (2048u32).to_be_bytes();
        let err = read_frame(&mut Cursor::new(too_big), 1024).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }
}
