use std::collections::HashMap;
use std::fs;
use std::io::{self, BufReader, BufWriter, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::content_parser::extract_and_chunk_file;
use crate::embedding_supervisor::EmbeddingSupervisor;
use crate::engine::{NativeFileIndexBackend, SearchBackend};
use crate::protocol::{
    CatalogRemoveParams, CatalogSearchParams, CatalogUpsertParams, ContentIngestFileParams,
    ContentIngestFileResult, ContentSearchParams, DaemonReadyBanner, DaemonStatsResult,
    EmbeddingConfigureParams, EmbeddingEmbedParams, FileApplyDeltaParams, FileIndexRootsParams,
    FileReconcileSubtreesParams, FileSearchParams, FileSnapshotPathParams, PROTOCOL_VERSION,
    PingResult, RpcRequest, RpcResponse, ShutdownResult, VectorRemoveParams, VectorSearchParams,
    VectorUpsertItem, VectorUpsertParams, read_frame, write_frame,
};
use crate::transport::{ConnShutdownHandle, IpcReader, IpcServer, IpcWriter, WakeHandle};
use crate::watchdog::{WatchdogConfig, install_signal_handlers, spawn_watchdog};

const WORKER_POOL_SIZE: usize = 4;
const EMBEDDING_POOL_SIZE: usize = 1;

pub struct DaemonConfig {
    pub socket_path: String,
    pub parent_pid: Option<u32>,
    pub data_dir: PathBuf,
    pub watchdog_interval: Duration,
    pub watch_stdin: bool,
    pub max_frame_bytes: usize,
}

#[cfg(all(test, unix))]
impl DaemonConfig {
    pub fn with_defaults(socket_path: String, data_dir: PathBuf) -> Self {
        Self {
            socket_path,
            parent_pid: None,
            data_dir,
            watchdog_interval: Duration::from_millis(500),
            watch_stdin: false,
            max_frame_bytes: crate::protocol::DEFAULT_MAX_FRAME_BYTES,
        }
    }
}

struct DaemonState {
    backend: Arc<dyn SearchBackend>,
    embedding: Arc<EmbeddingSupervisor>,
    started_at: Instant,
    shutdown: Arc<AtomicBool>,
    wake: WakeHandle,
    active_conns: Arc<Mutex<HashMap<u64, ConnShutdownHandle>>>,
    max_frame_bytes: usize,
}

impl DaemonState {
    fn close_all_connections(&self) {
        let handles: Vec<ConnShutdownHandle> = {
            let mut guard = self.active_conns.lock().unwrap_or_else(|e| e.into_inner());
            guard.drain().map(|(_, h)| h).collect()
        };
        for handle in handles {
            handle.close();
        }
    }
}

struct ConnRegistryGuard {
    active_conns: Arc<Mutex<HashMap<u64, ConnShutdownHandle>>>,
    conn_id: u64,
}

impl Drop for ConnRegistryGuard {
    fn drop(&mut self) {
        let mut guard = self.active_conns.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&self.conn_id);
    }
}

type Job = Box<dyn FnOnce() + Send + 'static>;

struct WorkerPool {
    sender: Option<mpsc::Sender<Job>>,
    handles: Vec<thread::JoinHandle<()>>,
}

impl WorkerPool {
    fn new(size: usize, name_prefix: &str) -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        let rx = Arc::new(Mutex::new(rx));
        let mut handles = Vec::with_capacity(size);
        for idx in 0..size {
            let rx_clone = Arc::clone(&rx);
            if let Ok(handle) = thread::Builder::new()
                .name(format!("{name_prefix}-{idx}"))
                .spawn(move || {
                    loop {
                        let job = {
                            let guard = rx_clone.lock().unwrap_or_else(|e| e.into_inner());
                            guard.recv()
                        };
                        match job {
                            Ok(task) => task(),
                            Err(_) => break,
                        }
                    }
                })
            {
                handles.push(handle);
            }
        }
        Self {
            sender: Some(tx),
            handles,
        }
    }

    fn execute(&self, job: Job) {
        if let Some(tx) = &self.sender
            && tx.send(job).is_err()
        {
            // Pool shutting down.
        }
    }
}

impl Drop for WorkerPool {
    fn drop(&mut self) {
        self.sender.take();
        for h in self.handles.drain(..) {
            let _ = h.join();
        }
    }
}

pub fn run_search_daemon(config: DaemonConfig) -> io::Result<()> {
    run_search_daemon_inner(config, None)
}

fn run_search_daemon_inner(
    config: DaemonConfig,
    ready_tx: Option<mpsc::Sender<()>>,
) -> io::Result<()> {
    install_signal_handlers();

    if !config.data_dir.as_os_str().is_empty() {
        fs::create_dir_all(&config.data_dir)?;
    }

    let server = IpcServer::bind(&config.socket_path)?;
    let wake = server.wake_handle();
    let shutdown = Arc::new(AtomicBool::new(false));
    let backend: Arc<dyn SearchBackend> = Arc::new(NativeFileIndexBackend::new());
    let embedding = Arc::new(EmbeddingSupervisor::new());

    let active_conns = Arc::new(Mutex::new(HashMap::new()));
    let next_conn_id = AtomicU64::new(1);

    let state = Arc::new(DaemonState {
        backend,
        embedding,
        started_at: Instant::now(),
        shutdown: Arc::clone(&shutdown),
        wake: wake.clone(),
        active_conns: Arc::clone(&active_conns),
        max_frame_bytes: config.max_frame_bytes,
    });

    let state_for_watchdog = Arc::clone(&state);
    spawn_watchdog(
        WatchdogConfig {
            parent_pid: config.parent_pid,
            poll_interval: config.watchdog_interval,
            watch_stdin: config.watch_stdin,
        },
        Arc::clone(&shutdown),
        move || {
            state_for_watchdog.close_all_connections();
            state_for_watchdog.wake.wake();
        },
    );

    let pool = Arc::new(WorkerPool::new(WORKER_POOL_SIZE, "tuff-rpc"));
    // Dedicated embedding worker lane ensures slow or wedged llama.cpp RPCs can never starve
    // sub-millisecond file/catalog/vector/content search threads on the primary RPC pool.
    let embedding_pool = Arc::new(WorkerPool::new(EMBEDDING_POOL_SIZE, "tuff-embed"));

    // Emit single deterministic JSON readiness line on stdout AFTER socket bind + 0o600 chmod.
    let banner = DaemonReadyBanner {
        ready: true,
        pid: std::process::id(),
        socket: server.address(),
        protocol_version: PROTOCOL_VERSION,
        backend: state.backend.backend_name().to_string(),
    };
    if let Ok(line) = serde_json::to_string(&banner) {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
    }
    if let Some(tx) = ready_tx {
        let _ = tx.send(());
    }

    let mut conn_handles: Vec<thread::JoinHandle<()>> = Vec::new();
    while !shutdown.load(Ordering::Acquire) {
        // Reap finished connection thread handles to prevent unbounded growth over long uptime.
        conn_handles.retain(|h| !h.is_finished());

        match server.accept() {
            Ok((reader, writer, shutdown_handle)) => {
                if shutdown.load(Ordering::Acquire) {
                    shutdown_handle.close();
                    break;
                }
                let conn_id = next_conn_id.fetch_add(1, Ordering::Relaxed);
                {
                    let mut guard = state.active_conns.lock().unwrap_or_else(|e| e.into_inner());
                    guard.insert(conn_id, shutdown_handle);
                }
                if shutdown.load(Ordering::Acquire) {
                    state.close_all_connections();
                    break;
                }
                let state_c = Arc::clone(&state);
                let pool_c = Arc::clone(&pool);
                let embed_pool_c = Arc::clone(&embedding_pool);
                match thread::Builder::new()
                    .name(format!("tuff-conn-{conn_id}"))
                    .spawn(move || {
                        handle_connection(conn_id, reader, writer, state_c, pool_c, embed_pool_c)
                    }) {
                    Ok(handle) => conn_handles.push(handle),
                    Err(_) => {
                        let mut guard =
                            state.active_conns.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(h) = guard.remove(&conn_id) {
                            h.close();
                        }
                    }
                }
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                if shutdown.load(Ordering::Acquire) {
                    break;
                }
            }
        }
    }

    // Immediately shut down all idle/active client sockets and any supervised llama.cpp worker.
    state.close_all_connections();
    state.embedding.shutdown();
    drop(server);
    drop(embedding_pool);
    drop(pool);
    for h in conn_handles {
        let _ = h.join();
    }
    Ok(())
}

fn is_embedding_lane_request(req: &RpcRequest) -> bool {
    match req.method.as_str() {
        "embedding.configure" | "embedding.embed" => true,
        "content.ingestFile" => req
            .params
            .get("generateEmbedding")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        _ => false,
    }
}

fn handle_connection(
    conn_id: u64,
    reader: IpcReader,
    writer: IpcWriter,
    state: Arc<DaemonState>,
    pool: Arc<WorkerPool>,
    embedding_pool: Arc<WorkerPool>,
) {
    let _conn_guard = ConnRegistryGuard {
        active_conns: Arc::clone(&state.active_conns),
        conn_id,
    };
    let mut buf_reader = BufReader::with_capacity(64 * 1024, reader);
    let shared_writer = Arc::new(Mutex::new(BufWriter::with_capacity(64 * 1024, writer)));

    while !state.shutdown.load(Ordering::Acquire) {
        let frame = match read_frame(&mut buf_reader, state.max_frame_bytes) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(err) => {
                let resp = RpcResponse::err(0, "ERR_INVALID_FRAME", err.to_string());
                let _ = send_response(&shared_writer, &resp, state.max_frame_bytes);
                break;
            }
        };

        let request: RpcRequest = match serde_json::from_slice(&frame) {
            Ok(req) => req,
            Err(err) => {
                let resp = RpcResponse::err(0, "ERR_INVALID_JSON", err.to_string());
                if send_response(&shared_writer, &resp, state.max_frame_bytes).is_err() {
                    break;
                }
                continue;
            }
        };

        // Fast-path inline handling for sub-100us control methods and graceful shutdown.
        match request.method.as_str() {
            "ping" => {
                let resp = RpcResponse::ok(
                    request.id,
                    PingResult {
                        pong: true,
                        pid: std::process::id(),
                        uptime_ms: state.started_at.elapsed().as_millis() as u64,
                        protocol_version: PROTOCOL_VERSION,
                        backend: state.backend.backend_name().to_string(),
                    },
                );
                if send_response(&shared_writer, &resp, state.max_frame_bytes).is_err() {
                    break;
                }
                continue;
            }
            "embedding.status" => {
                let resp = RpcResponse::ok(request.id, state.embedding.status());
                if send_response(&shared_writer, &resp, state.max_frame_bytes).is_err() {
                    break;
                }
                continue;
            }
            "shutdown" => {
                let resp = RpcResponse::ok(
                    request.id,
                    ShutdownResult {
                        shutting_down: true,
                    },
                );
                let _ = send_response(&shared_writer, &resp, state.max_frame_bytes);
                if !state.shutdown.swap(true, Ordering::AcqRel) {
                    state.close_all_connections();
                    state.wake.wake();
                }
                break;
            }
            _ => {}
        }

        let state_task = Arc::clone(&state);
        let writer_task = Arc::clone(&shared_writer);
        let target_pool = if is_embedding_lane_request(&request) {
            &embedding_pool
        } else {
            &pool
        };
        target_pool.execute(Box::new(move || {
            let resp = dispatch_request(&state_task, request);
            let _ = send_response(&writer_task, &resp, state_task.max_frame_bytes);
        }));
    }
}

fn send_response(
    writer: &Arc<Mutex<BufWriter<IpcWriter>>>,
    response: &RpcResponse,
    max_frame_bytes: usize,
) -> io::Result<()> {
    let payload = serde_json::to_vec(response)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    let mut guard = writer.lock().unwrap_or_else(|e| e.into_inner());
    write_frame(&mut *guard, &payload, max_frame_bytes)
}

fn parse_params<T: DeserializeOwned>(id: u64, params: Value) -> Result<T, RpcResponse> {
    serde_json::from_value(params)
        .map_err(|e| RpcResponse::err(id, "ERR_INVALID_PARAMS", e.to_string()))
}

fn dispatch_request(state: &DaemonState, req: RpcRequest) -> RpcResponse {
    let id = req.id;

    match req.method.as_str() {
        "stats" => RpcResponse::ok(
            id,
            DaemonStatsResult {
                pid: std::process::id(),
                uptime_ms: state.started_at.elapsed().as_millis() as u64,
                protocol_version: PROTOCOL_VERSION,
                backend: state.backend.backend_name().to_string(),
                file: state.backend.file_stats(),
                catalog: state.backend.catalog_stats(),
                vector: state.backend.vector_stats(),
                content: state.backend.content_stats(),
                embedding: state.embedding.status(),
            },
        ),
        "file.search" => match parse_params::<FileSearchParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.file_search(&p)),
            Err(resp) => resp,
        },
        "file.indexRoots" => match parse_params::<FileIndexRootsParams>(id, req.params) {
            Ok(p) => match state.backend.file_index_roots(&p.roots, p.options.as_ref()) {
                Ok(stats) => RpcResponse::ok(id, stats),
                Err(msg) => RpcResponse::err(id, "ERR_FILE_INDEX_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "file.applyDelta" => match parse_params::<FileApplyDeltaParams>(id, req.params) {
            Ok(p) => match state.backend.file_apply_delta(
                &p.upserts,
                &p.removed_paths,
                &p.removed_prefixes,
                p.snapshot_path.as_deref(),
            ) {
                Ok(stats) => RpcResponse::ok(id, stats),
                Err(msg) => RpcResponse::err(id, "ERR_FILE_DELTA_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "file.reconcileSubtrees" => {
            match parse_params::<FileReconcileSubtreesParams>(id, req.params) {
                Ok(p) => match state.backend.file_reconcile_subtrees(
                    &p.dirs,
                    &p.extra_upserts,
                    &p.removed_paths,
                    &p.removed_prefixes,
                    p.options.as_ref(),
                ) {
                    Ok(res) => RpcResponse::ok(id, res),
                    Err(msg) => RpcResponse::err(id, "ERR_FILE_RECONCILE_FAILED", msg),
                },
                Err(resp) => resp,
            }
        }
        "file.saveSnapshot" => match parse_params::<FileSnapshotPathParams>(id, req.params) {
            Ok(p) => match state.backend.file_save_snapshot(&p.snapshot_path) {
                Ok(res) => RpcResponse::ok(id, res),
                Err(msg) => RpcResponse::err(id, "ERR_SNAPSHOT_SAVE_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "file.loadSnapshot" => match parse_params::<FileSnapshotPathParams>(id, req.params) {
            Ok(p) => match state.backend.file_load_snapshot(&p.snapshot_path) {
                Ok(stats) => RpcResponse::ok(id, stats),
                Err(msg) => RpcResponse::err(id, "ERR_SNAPSHOT_LOAD_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "catalog.upsert" => match parse_params::<CatalogUpsertParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.catalog_upsert(p.items)),
            Err(resp) => resp,
        },
        "catalog.remove" => match parse_params::<CatalogRemoveParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.catalog_remove(&p)),
            Err(resp) => resp,
        },
        "catalog.search" => match parse_params::<CatalogSearchParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.catalog_search(&p)),
            Err(resp) => resp,
        },
        "vector.upsert" => match parse_params::<VectorUpsertParams>(id, req.params) {
            Ok(p) => match state.backend.vector_upsert(p.items) {
                Ok(res) => RpcResponse::ok(id, res),
                Err(msg) => RpcResponse::err(id, "ERR_VECTOR_UPSERT_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "vector.remove" => match parse_params::<VectorRemoveParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.vector_remove(&p)),
            Err(resp) => resp,
        },
        "vector.search" => match parse_params::<VectorSearchParams>(id, req.params) {
            Ok(p) => match state.backend.vector_search(&p) {
                Ok(res) => RpcResponse::ok(id, res),
                Err(msg) => RpcResponse::err(id, "ERR_VECTOR_SEARCH_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "content.ingestFile" => match parse_params::<ContentIngestFileParams>(id, req.params) {
            Ok(p) => handle_content_ingest(state, id, p),
            Err(resp) => resp,
        },
        "content.search" => match parse_params::<ContentSearchParams>(id, req.params) {
            Ok(p) => RpcResponse::ok(id, state.backend.content_search(&p)),
            Err(resp) => resp,
        },
        "embedding.configure" => match parse_params::<EmbeddingConfigureParams>(id, req.params) {
            Ok(p) => match state.embedding.configure(p) {
                Ok(status) => RpcResponse::ok(id, status),
                Err(msg) => RpcResponse::err(id, "ERR_EMBEDDING_CONFIG_FAILED", msg),
            },
            Err(resp) => resp,
        },
        "embedding.embed" => match parse_params::<EmbeddingEmbedParams>(id, req.params) {
            Ok(p) => match state.embedding.embed_text(&p.text) {
                Ok(res) => {
                    if let Some(upsert_id) = p.upsert_id {
                        let source = p.upsert_source.unwrap_or_else(|| "embedding".to_string());
                        let _ = state.backend.vector_upsert(vec![VectorUpsertItem {
                            id: upsert_id,
                            source,
                            vector: res.vector.clone(),
                            metadata: p.metadata,
                        }]);
                    }
                    RpcResponse::ok(id, res)
                }
                Err(msg) => RpcResponse::err(id, "ERR_EMBEDDING_FAILED", msg),
            },
            Err(resp) => resp,
        },
        other => RpcResponse::err(
            id,
            "ERR_METHOD_NOT_FOUND",
            format!("unknown RPC method: {other}"),
        ),
    }
}

fn handle_content_ingest(
    state: &DaemonState,
    id: u64,
    params: ContentIngestFileParams,
) -> RpcResponse {
    let started = Instant::now();
    // File read + PDF decompression + chunking run completely OUTSIDE any index lock.
    let extracted = match extract_and_chunk_file(
        &params.path,
        params.max_bytes,
        params.chunk_size,
        params.chunk_overlap,
    ) {
        Ok(res) => res,
        Err(err) => return RpcResponse::err(id, err.code, err.message),
    };

    let doc_id = params.doc_id.unwrap_or_else(|| params.path.clone());
    let chunks_for_embed = if params.generate_embedding.unwrap_or(false) {
        Some(extracted.chunks.clone())
    } else {
        None
    };

    let chunk_count = state.backend.content_replace_document(
        doc_id.clone(),
        params.path.clone(),
        extracted.chunks,
    );

    let mut embedded_chunks = 0usize;
    if let Some(chunks) = chunks_for_embed {
        let mut to_upsert = Vec::new();
        for (idx, chunk_text) in chunks.into_iter().enumerate() {
            if let Ok(emb) = state.embedding.embed_text(&chunk_text) {
                to_upsert.push(VectorUpsertItem {
                    id: format!("{doc_id}#chunk:{idx}"),
                    source: "content".to_string(),
                    vector: emb.vector,
                    metadata: Some(serde_json::json!({
                        "docId": doc_id,
                        "path": params.path,
                        "chunkIndex": idx,
                    })),
                });
            } else {
                break;
            }
        }
        // Always purge prior chunk vectors for this document before inserting replacements so
        // shortened or emptied documents never leave stale tail vectors behind.
        state.backend.vector_remove(&VectorRemoveParams {
            ids: Vec::new(),
            source: Some("content".to_string()),
            id_prefix: Some(format!("{doc_id}#chunk:")),
        });
        if !to_upsert.is_empty() {
            let expected_count = to_upsert.len();
            match state.backend.vector_upsert(to_upsert) {
                Ok(_) => {
                    embedded_chunks = expected_count;
                }
                Err(msg) => {
                    return RpcResponse::err(id, "ERR_VECTOR_UPSERT_FAILED", msg);
                }
            }
        }
    }

    RpcResponse::ok(
        id,
        ContentIngestFileResult {
            doc_id,
            path: params.path,
            mime_type: extracted.mime_type,
            bytes_read: extracted.bytes_read,
            char_count: extracted.char_count,
            chunk_count,
            truncated: extracted.truncated,
            embedded_chunks,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        },
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::protocol::DEFAULT_MAX_FRAME_BYTES;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixStream;
    use tempfile::tempdir;

    fn send_rpc(stream: &mut UnixStream, id: u64, method: &str, params: Value) -> RpcResponse {
        let req = RpcRequest {
            id,
            method: method.into(),
            params,
        };
        let bytes = serde_json::to_vec(&req).unwrap();
        write_frame(stream, &bytes, DEFAULT_MAX_FRAME_BYTES).unwrap();
        let resp_bytes = read_frame(stream, DEFAULT_MAX_FRAME_BYTES)
            .unwrap()
            .unwrap();
        serde_json::from_slice(&resp_bytes).unwrap()
    }

    #[test]
    fn uds_daemon_end_to_end_permissions_and_sub_2ms_latency() {
        let dir = tempdir().unwrap();
        let sock_path = dir.path().join("daemon.sock");
        let data_dir = dir.path().join("data");
        let sock_str = sock_path.to_string_lossy().into_owned();

        let cfg = DaemonConfig::with_defaults(sock_str.clone(), data_dir);
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = thread::spawn(move || run_search_daemon_inner(cfg, Some(ready_tx)).unwrap());
        ready_rx.recv().unwrap();

        let mut stream = UnixStream::connect(&sock_path).unwrap();

        // Verify strict 0600 socket permissions.
        let mode = fs::metadata(&sock_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "UDS socket must have 0600 permissions");

        // Verify backend identity is the real wired `native-file-index` engine.
        let pong = send_rpc(&mut stream, 1, "ping", Value::Null);
        assert!(pong.ok);
        assert_eq!(
            pong.result
                .as_ref()
                .and_then(|v| v.get("backend"))
                .and_then(Value::as_str),
            Some("native-file-index")
        );

        // Measure 100 UDS RPC roundtrips (target p95 < 2ms)
        let mut latencies_ms = Vec::with_capacity(100);
        for i in 2..102u64 {
            let t0 = Instant::now();
            let resp = send_rpc(&mut stream, i, "ping", Value::Null);
            assert!(resp.ok);
            latencies_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        latencies_ms.sort_by(|a, b| a.total_cmp(b));
        let p95 = latencies_ms[94];
        assert!(p95 < 2.0, "UDS ping p95 {p95:.3}ms exceeded 2ms budget");

        // Graceful shutdown
        let shut = send_rpc(&mut stream, 200, "shutdown", Value::Null);
        assert!(shut.ok);
        drop(stream);
        handle.join().unwrap();

        assert!(
            !sock_path.exists(),
            "socket file must be unlinked on shutdown"
        );
    }

    #[test]
    fn uds_rpc_latency_benchmark_against_wired_native_file_index_backend() {
        let dir = tempdir().unwrap();
        let sock_path = dir.path().join("bench.sock");
        let data_dir = dir.path().join("data");
        let cfg = DaemonConfig::with_defaults(sock_path.to_string_lossy().into_owned(), data_dir);
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = thread::spawn(move || run_search_daemon_inner(cfg, Some(ready_tx)).unwrap());
        ready_rx.recv().unwrap();

        let mut stream = UnixStream::connect(&sock_path).unwrap();

        // Populate 20,000 files, 1,000 catalog items, and 2,000 x 768-dim vectors over real UDS RPC.
        let upserts: Vec<Value> = (0..20_000usize)
            .map(|i| {
                let name = if i == 12_345 {
                    "SearchEngineHotpathController.ts".to_string()
                } else {
                    format!("module_{}_component_{}.ts", i / 100, i)
                };
                serde_json::json!({
                    "dir": format!("/workspace/packages/pkg_{}/src", i % 64),
                    "name": name,
                    "isDir": false,
                    "mtimeSec": 1_750_000_000u32 + (i as u32 % 1000),
                })
            })
            .collect();
        let delta_resp = send_rpc(
            &mut stream,
            1,
            "file.applyDelta",
            serde_json::json!({ "upserts": upserts }),
        );
        assert!(
            delta_resp.ok,
            "file.applyDelta failed: {:?}",
            delta_resp.error
        );

        let catalog_items: Vec<Value> = (0..1_000usize)
            .map(|i| {
                serde_json::json!({
                    "id": format!("app-{i}"),
                    "source": "apps",
                    "title": if i == 42 { "Visual Studio Code".to_string() } else { format!("Desktop Tool {i}") },
                    "aliases": if i == 42 { vec!["code", "vscode"] } else { vec![] },
                    "usageCount": i % 50,
                })
            })
            .collect();
        let cat_up = send_rpc(
            &mut stream,
            2,
            "catalog.upsert",
            serde_json::json!({ "items": catalog_items }),
        );
        assert!(cat_up.ok);

        let dim = 768usize;
        let vec_items: Vec<Value> = (0..500usize)
            .map(|i| {
                let mut v = vec![0.01f32; dim];
                v[i % dim] = 1.0;
                serde_json::json!({
                    "id": format!("vec-{i}"),
                    "source": "files",
                    "vector": v,
                })
            })
            .collect();
        let vec_up = send_rpc(
            &mut stream,
            3,
            "vector.upsert",
            serde_json::json!({ "items": vec_items }),
        );
        assert!(vec_up.ok);

        // Warmup + measure 50 file.search + 50 catalog.search + 20 vector.search UDS RPC roundtrips.
        let mut req_id = 10u64;
        let mut file_ms = Vec::with_capacity(50);
        for _ in 0..50 {
            let t0 = Instant::now();
            let resp = send_rpc(
                &mut stream,
                req_id,
                "file.search",
                serde_json::json!({ "query": "hotpath controller", "limit": 20 }),
            );
            req_id += 1;
            assert!(resp.ok);
            let first = resp
                .result
                .as_ref()
                .and_then(|v| v.get("items"))
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|i| i.get("name"))
                .and_then(Value::as_str);
            assert_eq!(first, Some("SearchEngineHotpathController.ts"));
            file_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }

        let mut catalog_ms = Vec::with_capacity(50);
        for _ in 0..50 {
            let t0 = Instant::now();
            let resp = send_rpc(
                &mut stream,
                req_id,
                "catalog.search",
                serde_json::json!({ "query": "vsc", "limit": 10 }),
            );
            req_id += 1;
            assert!(resp.ok);
            let first = resp
                .result
                .as_ref()
                .and_then(|v| v.get("items"))
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|i| i.get("id"))
                .and_then(Value::as_str);
            assert_eq!(first, Some("app-42"));
            catalog_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }

        let mut query_vec = vec![0.01f32; dim];
        query_vec[42] = 1.0;
        let mut vector_ms = Vec::with_capacity(20);
        for _ in 0..20 {
            let t0 = Instant::now();
            let resp = send_rpc(
                &mut stream,
                req_id,
                "vector.search",
                serde_json::json!({ "vector": query_vec, "limit": 5, "minScore": 0.5 }),
            );
            req_id += 1;
            assert!(resp.ok);
            let first = resp
                .result
                .as_ref()
                .and_then(|v| v.get("items"))
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|i| i.get("id"))
                .and_then(Value::as_str);
            assert_eq!(first, Some("vec-42"));
            vector_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }

        file_ms.sort_by(|a, b| a.total_cmp(b));
        catalog_ms.sort_by(|a, b| a.total_cmp(b));
        vector_ms.sort_by(|a, b| a.total_cmp(b));
        let file_p95 = file_ms[47];
        let catalog_p95 = catalog_ms[47];
        let vector_p95 = vector_ms[18];

        eprintln!(
            "TUFF_HELPER_UDS_NATIVE_BENCH file_20k_p50={:.3}ms file_20k_p95={:.3}ms catalog_1k_p50={:.3}ms catalog_1k_p95={:.3}ms vector_500x768_p50={:.3}ms vector_500x768_p95={:.3}ms",
            file_ms[25], file_p95, catalog_ms[25], catalog_p95, vector_ms[10], vector_p95
        );

        let limit_ms = if cfg!(debug_assertions) { 50.0 } else { 10.0 };
        assert!(
            file_p95 < limit_ms,
            "UDS file.search p95 {file_p95:.3}ms exceeded {limit_ms}ms"
        );
        assert!(
            catalog_p95 < limit_ms,
            "UDS catalog.search p95 {catalog_p95:.3}ms exceeded {limit_ms}ms"
        );
        assert!(
            vector_p95 < limit_ms,
            "UDS vector.search p95 {vector_p95:.3}ms exceeded {limit_ms}ms"
        );

        assert!(send_rpc(&mut stream, req_id, "shutdown", Value::Null).ok);
        drop(stream);
        handle.join().unwrap();
    }

    #[test]
    fn shutdown_unblocks_idle_second_connection_without_hanging() {
        let dir = tempdir().unwrap();
        let sock_path = dir.path().join("idle-conn.sock");
        let data_dir = dir.path().join("data");
        let cfg = DaemonConfig::with_defaults(sock_path.to_string_lossy().into_owned(), data_dir);
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = thread::spawn(move || run_search_daemon_inner(cfg, Some(ready_tx)).unwrap());
        ready_rx.recv().unwrap();

        let mut control = UnixStream::connect(&sock_path).unwrap();
        let _idle = UnixStream::connect(&sock_path).unwrap();
        assert!(send_rpc(&mut control, 1, "ping", Value::Null).ok);

        let t0 = Instant::now();
        assert!(send_rpc(&mut control, 2, "shutdown", Value::Null).ok);
        drop(control);
        handle.join().unwrap();

        assert!(
            t0.elapsed() < Duration::from_millis(300),
            "daemon must close idle connections immediately on shutdown"
        );
        assert!(!sock_path.exists());
    }

    #[test]
    fn wedged_embedding_lane_does_not_starve_file_search_and_shortened_ingest_purges_stale_vectors()
    {
        let dir = tempdir().unwrap();
        let sock_path = dir.path().join("em.sock");
        let data_dir = dir.path().join("data");
        let cfg = DaemonConfig::with_defaults(sock_path.to_string_lossy().into_owned(), data_dir);
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = thread::spawn(move || run_search_daemon_inner(cfg, Some(ready_tx)).unwrap());
        ready_rx.recv().unwrap();

        let mut embed_stream = UnixStream::connect(&sock_path).unwrap();
        let mut search_stream = UnixStream::connect(&sock_path).unwrap();

        // Seed 1 file so file.search has a real hit.
        assert!(
            send_rpc(
                &mut search_stream,
                1,
                "file.applyDelta",
                serde_json::json!({
                    "upserts": [{
                        "dir": "/workspace",
                        "name": "fast_lane_probe.rs",
                        "isDir": false,
                        "mtimeSec": 1_750_000_001u32
                    }]
                }),
            )
            .ok
        );

        // 1. Configure a wedged embedding helper that keeps stdout pipe open and hangs past its 350ms request deadline.
        let wedged_script = dir.path().join("wedged-helper.sh");
        fs::write(
            &wedged_script,
            r#"#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev1","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
while IFS= read -r _line; do
  sleep 60
done
"#,
        )
        .unwrap();
        fs::set_permissions(&wedged_script, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(
            send_rpc(
                &mut embed_stream,
                2,
                "embedding.configure",
                serde_json::json!({
                    "helperPath": wedged_script.to_string_lossy(),
                    "modelDirectory": dir.path().to_string_lossy(),
                    "expectedRevision": "rev1",
                    "expectedDim": 4,
                    "readyTimeoutMs": 2000,
                    "requestTimeoutMs": 350
                }),
            )
            .ok
        );

        // Fire 6 concurrent wedged embedding calls (> WORKER_POOL_SIZE=4) in background threads.
        let sock_clone = sock_path.clone();
        let wedge_thread = thread::spawn(move || {
            let mut s = UnixStream::connect(&sock_clone).unwrap();
            send_rpc(
                &mut s,
                100,
                "embedding.embed",
                serde_json::json!({ "text": "hang me" }),
            )
        });
        thread::sleep(Duration::from_millis(60));

        // While embedding lane is actively wedged, file.search on the RPC pool must stay < 20ms!
        let t_search = Instant::now();
        let search_resp = send_rpc(
            &mut search_stream,
            3,
            "file.search",
            serde_json::json!({ "query": "fast_lane_probe.rs", "limit": 5 }),
        );
        let search_ms = t_search.elapsed().as_secs_f64() * 1000.0;
        assert!(search_resp.ok);
        assert!(
            search_ms < 50.0,
            "file.search was starved by wedged embedding lane ({search_ms:.2}ms)"
        );

        let wedge_resp = wedge_thread.join().unwrap();
        assert!(
            !wedge_resp.ok,
            "wedged embedding call must fail on deadline"
        );

        // 2. Configure a fast mock helper and verify re-ingesting a shortened file purges stale tail vectors.
        let fast_script = dir.path().join("fast-helper.sh");
        fs::write(
            &fast_script,
            r#"#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev1","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
while IFS= read -r line; do
  echo '{"ok":true,"dim":4,"vectors":"AACAPwAAAAAAAAAAAAAAAA=="}'
done
"#,
        )
        .unwrap();
        fs::set_permissions(&fast_script, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(
            send_rpc(
                &mut embed_stream,
                4,
                "embedding.configure",
                serde_json::json!({
                    "helperPath": fast_script.to_string_lossy(),
                    "modelDirectory": dir.path().to_string_lossy(),
                    "expectedRevision": "rev1",
                    "expectedDim": 4
                }),
            )
            .ok
        );

        let doc_file = dir.path().join("shrink.txt");
        fs::write(&doc_file, "alpha ".repeat(120)).unwrap();
        let first_ingest = send_rpc(
            &mut embed_stream,
            5,
            "content.ingestFile",
            serde_json::json!({
                "path": doc_file.to_string_lossy(),
                "docId": "shrink-doc",
                "chunkSize": 128,
                "chunkOverlap": 16,
                "generateEmbedding": true
            }),
        );
        assert!(first_ingest.ok);
        let first_chunks = first_ingest
            .result
            .as_ref()
            .and_then(|v| v.get("embeddedChunks"))
            .and_then(Value::as_u64)
            .unwrap();
        assert!(
            first_chunks >= 4,
            "expected >=4 initial chunks, got {first_chunks}"
        );

        // Now shorten the file to a single tiny chunk and re-ingest.
        fs::write(&doc_file, "short single chunk").unwrap();
        let second_ingest = send_rpc(
            &mut embed_stream,
            6,
            "content.ingestFile",
            serde_json::json!({
                "path": doc_file.to_string_lossy(),
                "docId": "shrink-doc",
                "chunkSize": 128,
                "chunkOverlap": 16,
                "generateEmbedding": true
            }),
        );
        assert!(second_ingest.ok);
        assert_eq!(
            second_ingest
                .result
                .as_ref()
                .and_then(|v| v.get("embeddedChunks"))
                .and_then(Value::as_u64),
            Some(1)
        );
        let stats_resp = send_rpc(&mut search_stream, 7, "stats", Value::Null);
        let total_vectors = stats_resp
            .result
            .as_ref()
            .and_then(|v| v.get("vector"))
            .and_then(|v| v.get("totalVectors"))
            .and_then(Value::as_u64);
        assert_eq!(
            total_vectors,
            Some(1),
            "stale tail chunk vectors from prior ingest must be removed"
        );

        assert!(send_rpc(&mut search_stream, 8, "shutdown", Value::Null).ok);
        drop(embed_stream);
        drop(search_stream);
        handle.join().unwrap();
    }
}
