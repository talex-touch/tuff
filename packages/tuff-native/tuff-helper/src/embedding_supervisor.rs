use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::protocol::{
    EMBEDDING_DEFAULT_DIM, EMBEDDING_MODEL_KEY, EmbeddingConfigureParams, EmbeddingEmbedResult,
    EmbeddingStatus,
};

const MAX_INPUT_CHARS: usize = 32_000;
const MAX_RESTARTS_PER_WINDOW: u32 = 5;
const RESTART_WINDOW: Duration = Duration::from_secs(60);
const BASE_BACKOFF_MS: u64 = 200;
const MAX_BACKOFF_MS: u64 = 5_000;
const DEFAULT_READY_TIMEOUT_MS: u64 = 20_000;
const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 60_000;
const MIN_TIMEOUT_MS: u64 = 100;
const MAX_READY_TIMEOUT_MS: u64 = 120_000;
const MAX_REQUEST_TIMEOUT_MS: u64 = 300_000;

#[derive(Debug, Clone)]
struct SupervisorConfig {
    helper_path: String,
    helper_sha256: Option<String>,
    model_directory: String,
    text_only: bool,
    expected_model: String,
    expected_revision: String,
    expected_runtime: String,
    expected_dtype: String,
    expected_dim: usize,
    ready_timeout: Duration,
    request_timeout: Duration,
}

/// Cancellable per-operation watchdog that kills `child_pid` if a blocking pipe read exceeds
/// its deadline, unblocking `BufReader::read_line()` promptly without leaking background threads.
struct ChildDeadlineGuard {
    state: Arc<(Mutex<bool>, Condvar)>,
    timed_out: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl ChildDeadlineGuard {
    fn start(child_pid: u32, active_pid_slot: Option<&AtomicU32>, timeout: Duration) -> Self {
        let state = Arc::new((Mutex::new(false), Condvar::new()));
        let timed_out = Arc::new(AtomicBool::new(false));
        let state_bg = Arc::clone(&state);
        let timed_out_bg = Arc::clone(&timed_out);
        let _ = active_pid_slot;
        let handle = thread::Builder::new()
            .name("tuff-embed-deadline".into())
            .spawn(move || {
                let (lock, cvar) = &*state_bg;
                let mut cancelled = lock.lock().unwrap_or_else(|e| e.into_inner());
                let deadline = Instant::now() + timeout;
                while !*cancelled {
                    let now = Instant::now();
                    if now >= deadline {
                        timed_out_bg.store(true, Ordering::Release);
                        force_kill_pid(child_pid);
                        break;
                    }
                    let (guard, wait_res) = cvar
                        .wait_timeout(cancelled, deadline.saturating_duration_since(now))
                        .unwrap_or_else(|e| e.into_inner());
                    cancelled = guard;
                    if wait_res.timed_out() && !*cancelled {
                        timed_out_bg.store(true, Ordering::Release);
                        force_kill_pid(child_pid);
                        break;
                    }
                }
            })
            .ok();
        Self {
            state,
            timed_out,
            handle,
        }
    }

    fn did_timeout(&self) -> bool {
        self.timed_out.load(Ordering::Acquire)
    }
}

impl Drop for ChildDeadlineGuard {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.state;
        {
            let mut cancelled = lock.lock().unwrap_or_else(|e| e.into_inner());
            *cancelled = true;
            cvar.notify_one();
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

struct LiveWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    dim: usize,
}

impl LiveWorker {
    fn shutdown(mut self) {
        let pid = self.child.id();
        drop(self.stdin);
        force_kill_pid(pid);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct WorkerState {
    config: Option<SupervisorConfig>,
    worker: Option<LiveWorker>,
    restart_timestamps: Vec<Instant>,
    restart_count: u32,
    next_allowed_start: Option<Instant>,
    last_error: Option<String>,
}

/// Supervises the pinned out-of-process `llama.cpp` (`digup worker`) embedding binary
/// directly from Rust — never reimplementing GGUF inference in Rust.
pub struct EmbeddingSupervisor {
    worker_lock: Mutex<WorkerState>,
    status_snapshot: Mutex<EmbeddingStatus>,
    /// Live child PID tracked outside `worker_lock` so `shutdown()` can terminate a wedged
    /// subprocess immediately without waiting on blocking `stdout.read_line()`.
    active_child_pid: AtomicU32,
    shutting_down: AtomicBool,
}

impl Default for EmbeddingSupervisor {
    fn default() -> Self {
        Self::new()
    }
}

impl EmbeddingSupervisor {
    pub fn new() -> Self {
        Self {
            worker_lock: Mutex::new(WorkerState {
                config: None,
                worker: None,
                restart_timestamps: Vec::new(),
                restart_count: 0,
                next_allowed_start: None,
                last_error: None,
            }),
            status_snapshot: Mutex::new(EmbeddingStatus::default()),
            active_child_pid: AtomicU32::new(0),
            shutting_down: AtomicBool::new(false),
        }
    }

    /// Lock-free (wrt subprocess I/O) status snapshot for sub-millisecond `embedding.status` RPC.
    pub fn status(&self) -> EmbeddingStatus {
        self.status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn configure(&self, params: EmbeddingConfigureParams) -> Result<EmbeddingStatus, String> {
        if !Path::new(&params.helper_path).is_absolute() {
            return Err("embedding helper path must be absolute".to_string());
        }
        if !Path::new(&params.model_directory).is_absolute() {
            return Err("embedding model directory must be absolute".to_string());
        }
        if let Some(sha) = &params.helper_sha256
            && (sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("embedding helperSha256 must be a 64-character hex digest".to_string());
        }

        let cfg = SupervisorConfig {
            helper_path: params.helper_path,
            helper_sha256: params.helper_sha256.map(|s| s.to_ascii_lowercase()),
            model_directory: params.model_directory,
            text_only: params.text_only.unwrap_or(true),
            expected_model: params
                .expected_model
                .unwrap_or_else(|| "google/embeddinggemma-2".to_string()),
            expected_revision: params
                .expected_revision
                .unwrap_or_else(|| "bfcd298762cc34d0357ece5ebdd31791a3a374d8".to_string()),
            expected_runtime: params
                .expected_runtime
                .unwrap_or_else(|| "llama.cpp-vectors1".to_string()),
            expected_dtype: params
                .expected_dtype
                .unwrap_or_else(|| "text-q8_0+mmproj-q8_0".to_string()),
            expected_dim: params.expected_dim.unwrap_or(EMBEDDING_DEFAULT_DIM),
            ready_timeout: Duration::from_millis(
                params
                    .ready_timeout_ms
                    .unwrap_or(DEFAULT_READY_TIMEOUT_MS)
                    .clamp(MIN_TIMEOUT_MS, MAX_READY_TIMEOUT_MS),
            ),
            request_timeout: Duration::from_millis(
                params
                    .request_timeout_ms
                    .unwrap_or(DEFAULT_REQUEST_TIMEOUT_MS)
                    .clamp(MIN_TIMEOUT_MS, MAX_REQUEST_TIMEOUT_MS),
            ),
        };

        let mut guard = self.worker_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.active_child_pid.store(0, Ordering::Release);
        if let Some(old) = guard.worker.take() {
            old.shutdown();
        }
        self.shutting_down.store(false, Ordering::Release);
        guard.config = Some(cfg);
        guard.restart_timestamps.clear();
        guard.next_allowed_start = None;
        guard.last_error = None;
        let status = compute_status(&guard);
        *self
            .status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = status.clone();
        Ok(status)
    }

    /// Generates an embedding vector via the supervised `llama.cpp` child subprocess.
    pub fn embed_text(&self, text: &str) -> Result<EmbeddingEmbedResult, String> {
        let started = Instant::now();
        if text.is_empty() {
            return Err("embedding input text cannot be empty".to_string());
        }
        if text.chars().count() > MAX_INPUT_CHARS {
            return Err(format!(
                "embedding input exceeds {MAX_INPUT_CHARS} characters"
            ));
        }

        let mut guard = self.worker_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_worker_started(&mut guard)?;
        let request_timeout = guard
            .config
            .as_ref()
            .map(|c| c.request_timeout)
            .unwrap_or(Duration::from_millis(DEFAULT_REQUEST_TIMEOUT_MS));

        let result: Result<EmbeddingEmbedResult, String> = (|| {
            let worker = guard
                .worker
                .as_mut()
                .ok_or_else(|| "embedding worker not running".to_string())?;
            let child_pid = worker.child.id();
            let id = worker.next_id;
            worker.next_id += 1;

            let req = json!({
                "id": id,
                "op": "text",
                "inputs": [text],
            });
            let mut line = serde_json::to_string(&req)
                .map_err(|e| format!("encode embedding request failed: {e}"))?;
            line.push('\n');

            let deadline = ChildDeadlineGuard::start(child_pid, None, request_timeout);
            worker
                .stdin
                .write_all(line.as_bytes())
                .and_then(|_| worker.stdin.flush())
                .map_err(|e| {
                    if deadline.did_timeout() {
                        format!(
                            "embedding request timed out after {}ms",
                            request_timeout.as_millis()
                        )
                    } else {
                        format!("write to embedding worker failed: {e}")
                    }
                })?;

            let mut resp_line = String::new();
            let n = worker.stdout.read_line(&mut resp_line).map_err(|e| {
                if deadline.did_timeout() {
                    format!(
                        "embedding request timed out after {}ms",
                        request_timeout.as_millis()
                    )
                } else {
                    format!("read from embedding worker failed: {e}")
                }
            })?;
            let timed_out = deadline.did_timeout();
            drop(deadline);
            if timed_out {
                return Err(format!(
                    "embedding request timed out after {}ms",
                    request_timeout.as_millis()
                ));
            }
            if n == 0 {
                return Err("embedding worker closed stdout unexpectedly".to_string());
            }

            let parsed: Value = serde_json::from_str(resp_line.trim())
                .map_err(|e| format!("invalid JSON from embedding worker: {e}"))?;
            if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
                let msg = parsed
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("embedding worker returned error");
                return Err(msg.to_string());
            }

            let dim = parsed
                .get("dim")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(worker.dim);
            if dim != worker.dim {
                return Err(format!(
                    "embedding dimension mismatch: expected {}, got {dim}",
                    worker.dim
                ));
            }
            let encoded = parsed
                .get("vectors")
                .and_then(Value::as_str)
                .ok_or_else(|| "embedding worker response missing vectors".to_string())?;
            let vector = decode_base64_f32_vector(encoded, dim)?;
            Ok(EmbeddingEmbedResult {
                dimension: dim,
                vector,
                model_key: EMBEDDING_MODEL_KEY.to_string(),
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            })
        })();

        if let Err(err) = &result {
            self.active_child_pid.store(0, Ordering::Release);
            if let Some(old) = guard.worker.take() {
                old.shutdown();
            }
            record_crash(&mut guard, err.clone());
        } else {
            guard.last_error = None;
        }
        *self
            .status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = compute_status(&guard);
        result
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        // Immediately kill any live child OUTSIDE `worker_lock` to unblock any in-flight read_line().
        let pid = self.active_child_pid.swap(0, Ordering::SeqCst);
        if pid > 0 {
            force_kill_pid(pid);
        }
        let mut guard = self.worker_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.active_child_pid.store(0, Ordering::SeqCst);
        if let Some(worker) = guard.worker.take() {
            worker.shutdown();
        }
        *self
            .status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = compute_status(&guard);
    }

    fn ensure_worker_started(&self, state: &mut WorkerState) -> Result<(), String> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err("embedding supervisor is shutting down".to_string());
        }
        if let Some(worker) = state.worker.as_mut() {
            match worker.child.try_wait() {
                Ok(None) => return Ok(()),
                Ok(Some(status)) => {
                    self.active_child_pid.store(0, Ordering::Release);
                    let old = state.worker.take().unwrap();
                    old.shutdown();
                    record_crash(state, format!("embedding worker exited ({status})"));
                }
                Err(e) => {
                    self.active_child_pid.store(0, Ordering::Release);
                    let old = state.worker.take().unwrap();
                    old.shutdown();
                    record_crash(state, format!("embedding worker poll error: {e}"));
                }
            }
        }

        let cfg = state
            .config
            .clone()
            .ok_or_else(|| "embedding helper is not configured".to_string())?;

        if let Some(next_ok) = state.next_allowed_start
            && Instant::now() < next_ok
        {
            return Err("embedding worker in restart backoff cooldown".to_string());
        }

        let helper_path = Path::new(&cfg.helper_path);
        verify_helper_executable(helper_path)?;
        if let Some(expected_sha) = &cfg.helper_sha256 {
            let actual = sha256_file_hex(helper_path)?;
            if actual != *expected_sha {
                let msg = "embedding helper SHA-256 checksum mismatch".to_string();
                state.last_error = Some(msg.clone());
                *self
                    .status_snapshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
                return Err(msg);
            }
        }

        let mut cmd = Command::new(&cfg.helper_path);
        cmd.arg("worker");
        if cfg.text_only {
            cmd.arg("--text-only");
        }
        // Strip dynamic-linker & Electron run-as-node env vars before spawning child.
        cmd.env_remove("ELECTRON_RUN_AS_NODE");
        cmd.env_remove("NODE_OPTIONS");
        for (k, _) in std::env::vars() {
            if k.starts_with("DYLD_") {
                cmd.env_remove(&k);
            }
        }
        cmd.env("DIGUP_MODELS", &cfg.model_directory);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Place the embedding worker in its own process group so deadline/shutdown kills
            // terminate any spawned grandchildren and immediately close inherited stdout pipes.
            unsafe {
                cmd.pre_exec(|| {
                    libc::setpgid(0, 0);
                    Ok(())
                });
            }
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn llama.cpp embedding helper: {e}"))?;
        let child_pid = child.id();
        // Dekker pair (SeqCst) with `shutdown()` prevents ARM64 Store-Load reordering.
        self.active_child_pid.store(child_pid, Ordering::SeqCst);
        if self.shutting_down.load(Ordering::SeqCst) {
            self.active_child_pid.store(0, Ordering::SeqCst);
            let _ = child.kill();
            let _ = child.wait();
            return Err("embedding supervisor is shutting down".to_string());
        }
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "embedding worker missing stdin pipe".to_string())?;
        let stdout_raw = child
            .stdout
            .take()
            .ok_or_else(|| "embedding worker missing stdout pipe".to_string())?;
        let mut stdout = BufReader::new(stdout_raw);

        let mut ready_line = String::new();
        let ready_deadline = ChildDeadlineGuard::start(child_pid, None, cfg.ready_timeout);
        let read_res = stdout.read_line(&mut ready_line);
        let ready_timed_out = ready_deadline.did_timeout();
        drop(ready_deadline);
        if ready_timed_out || read_res.is_err() || ready_line.trim().is_empty() {
            self.active_child_pid.store(0, Ordering::Release);
            let _ = child.kill();
            let _ = child.wait();
            let msg = if ready_timed_out {
                format!(
                    "embedding worker readiness timed out after {}ms",
                    cfg.ready_timeout.as_millis()
                )
            } else {
                "embedding worker exited before emitting readiness banner".to_string()
            };
            record_crash(state, msg.clone());
            *self
                .status_snapshot
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
            return Err(msg);
        }

        let banner: Value = match serde_json::from_str(ready_line.trim()) {
            Ok(v) => v,
            Err(e) => {
                self.active_child_pid.store(0, Ordering::Release);
                let _ = child.kill();
                let _ = child.wait();
                let msg = format!("embedding worker emitted malformed readiness JSON: {e}");
                record_crash(state, msg.clone());
                *self
                    .status_snapshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
                return Err(msg);
            }
        };

        if banner.get("ready").and_then(Value::as_bool) != Some(true) {
            self.active_child_pid.store(0, Ordering::Release);
            let _ = child.kill();
            let _ = child.wait();
            let msg = banner
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("embedding worker reported ready=false")
                .to_string();
            record_crash(state, msg.clone());
            *self
                .status_snapshot
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
            return Err(msg);
        }

        let info = banner.get("info").and_then(Value::as_object);
        let identity_ok = info.is_some_and(|m| {
            m.get("model").and_then(Value::as_str) == Some(cfg.expected_model.as_str())
                && m.get("revision").and_then(Value::as_str) == Some(cfg.expected_revision.as_str())
                && m.get("runtime").and_then(Value::as_str) == Some(cfg.expected_runtime.as_str())
                && m.get("dtype").and_then(Value::as_str) == Some(cfg.expected_dtype.as_str())
                && m.get("dim").and_then(Value::as_u64) == Some(cfg.expected_dim as u64)
                && m.get("text_only").and_then(Value::as_bool) == Some(cfg.text_only)
        });
        if !identity_ok {
            self.active_child_pid.store(0, Ordering::Release);
            let _ = child.kill();
            let _ = child.wait();
            let msg =
                "embedding worker model identity mismatch with pinned vector space".to_string();
            record_crash(state, msg.clone());
            *self
                .status_snapshot
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
            return Err(msg);
        }

        state.worker = Some(LiveWorker {
            child,
            stdin,
            stdout,
            next_id: 1,
            dim: cfg.expected_dim,
        });
        state.last_error = None;
        *self
            .status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = compute_status(state);
        Ok(())
    }
}

impl Drop for EmbeddingSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(unix)]
fn force_kill_pid(pid: u32) {
    if pid > 1 {
        unsafe {
            libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
}

#[cfg(windows)]
fn force_kill_pid(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    if pid == 0 {
        return;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            TerminateProcess(handle, 1);
            CloseHandle(handle);
        }
    }
}

fn record_crash(state: &mut WorkerState, message: String) {
    let now = Instant::now();
    state
        .restart_timestamps
        .retain(|t| now.saturating_duration_since(*t) <= RESTART_WINDOW);
    state.restart_timestamps.push(now);
    state.restart_count = state.restart_count.saturating_add(1);
    state.last_error = Some(message);

    let recent = state.restart_timestamps.len() as u32;
    if recent >= MAX_RESTARTS_PER_WINDOW {
        state.next_allowed_start = Some(now + Duration::from_secs(30));
    } else {
        let shift = recent.saturating_sub(1).min(5);
        let delay = (BASE_BACKOFF_MS.saturating_mul(1u64 << shift)).min(MAX_BACKOFF_MS);
        state.next_allowed_start = Some(now + Duration::from_millis(delay));
    }
}

fn verify_helper_executable(path: &Path) -> Result<(), String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("embedding helper not accessible: {e}"))?;
    if !meta.is_file() {
        return Err("embedding helper is not a regular file".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if (meta.permissions().mode() & 0o111) == 0 {
            return Err("embedding helper is not executable".to_string());
        }
    }
    Ok(())
}

fn compute_status(state: &WorkerState) -> EmbeddingStatus {
    let configured = state.config.is_some();
    let available = state
        .config
        .as_ref()
        .is_some_and(|c| verify_helper_executable(Path::new(&c.helper_path)).is_ok());
    let running = state.worker.is_some();
    EmbeddingStatus {
        available,
        configured,
        running,
        ready: running,
        helper_path: state.config.as_ref().map(|c| c.helper_path.clone()),
        model_directory: state.config.as_ref().map(|c| c.model_directory.clone()),
        model_key: EMBEDDING_MODEL_KEY.to_string(),
        dimension: state
            .config
            .as_ref()
            .map(|c| c.expected_dim)
            .unwrap_or(EMBEDDING_DEFAULT_DIM),
        text_only: state.config.as_ref().map(|c| c.text_only).unwrap_or(true),
        restart_count: state.restart_count,
        last_error: state.last_error.clone(),
    }
}

/// Decodes a base64-encoded little-endian f32 vector and validates length, finiteness, and norm.
pub fn decode_base64_f32_vector(encoded: &str, expected_dim: usize) -> Result<Vec<f32>, String> {
    let bytes = decode_base64(encoded)?;
    let expected_bytes = expected_dim
        .checked_mul(4)
        .ok_or_else(|| "dimension overflow".to_string())?;
    if bytes.len() != expected_bytes {
        return Err(format!(
            "base64 vector byte length mismatch: expected {expected_bytes}, got {}",
            bytes.len()
        ));
    }
    let mut vec = Vec::with_capacity(expected_dim);
    let mut norm_sq = 0.0f64;
    for chunk in bytes.chunks_exact(4) {
        let val = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        if !val.is_finite() {
            return Err("embedding helper returned non-finite float".to_string());
        }
        norm_sq += f64::from(val) * f64::from(val);
        vec.push(val);
    }
    if norm_sq <= 0.0 || !norm_sq.is_finite() {
        return Err("embedding helper returned zero-norm vector".to_string());
    }
    Ok(vec)
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return Err("invalid base64 length".to_string());
    }
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for quad in bytes.chunks_exact(4) {
        let a = b64_val(quad[0])?;
        let b = b64_val(quad[1])?;
        out.push((a << 2) | (b >> 4));
        if quad[2] != b'=' {
            let c = b64_val(quad[2])?;
            out.push((b << 4) | (c >> 2));
            if quad[3] != b'=' {
                let d = b64_val(quad[3])?;
                out.push((c << 6) | d);
            }
        } else if quad[3] != b'=' {
            return Err("invalid base64 padding".to_string());
        }
    }
    Ok(out)
}

fn b64_val(b: u8) -> Result<u8, String> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(format!("invalid base64 byte: {b}")),
    }
}

/// Pure-Rust SHA-256 (FIPS 180-4) over a single open file descriptor (zero extra crypto crates).
pub fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("open for sha256 failed: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("read for sha256 failed: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Sha256 {
    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            let take = need.min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let block: [u8; 64] = data[..64].try_into().unwrap();
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 32] {
        let total_bits = self.total_bits;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&total_bits.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes(block[i * 4..i * 4 + 4].try_into().unwrap());
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sha256_matches_nist_abc_vector() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("abc.txt");
        std::fs::write(&file, b"abc").unwrap();
        assert_eq!(
            sha256_file_hex(&file).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[cfg(unix)]
    #[test]
    fn supervises_fake_llama_worker_and_decodes_vectors() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempdir().unwrap();
        let script = dir.path().join("fake-digup.sh");
        // Emit 4-dim f32 vector [1.0, 0.0, 0.0, 0.0] => 00 00 80 3f 00... => base64 "AACAPwAAAAAAAAAAAAAAAA=="
        std::fs::write(
            &script,
            r#"#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev1","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
while IFS= read -r line; do
  echo '{"id":1,"ok":true,"dim":4,"count":1,"vectors":"AACAPwAAAAAAAAAAAAAAAA=="}'
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let sha = sha256_file_hex(&script).unwrap();
        let sup = EmbeddingSupervisor::new();
        let status = sup
            .configure(EmbeddingConfigureParams {
                helper_path: script.to_string_lossy().into_owned(),
                helper_sha256: Some(sha),
                model_directory: dir.path().to_string_lossy().into_owned(),
                text_only: Some(true),
                expected_model: None,
                expected_revision: Some("rev1".into()),
                expected_runtime: None,
                expected_dtype: None,
                expected_dim: Some(4),
                ready_timeout_ms: None,
                request_timeout_ms: None,
            })
            .unwrap();
        assert!(status.available);
        assert!(status.configured);

        let res = sup.embed_text("hello world").unwrap();
        assert_eq!(res.dimension, 4);
        assert!((res.vector[0] - 1.0).abs() < 1e-6);
        assert!(sup.status().ready);

        sup.shutdown();
        assert!(!sup.status().running);
    }

    #[cfg(unix)]
    #[test]
    fn shutdown_preempts_hung_worker_without_deadlocking() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        let dir = tempdir().unwrap();
        let script = dir.path().join("hung-digup.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev1","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
exec cat >/dev/null
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let sup = Arc::new(EmbeddingSupervisor::new());
        sup.configure(EmbeddingConfigureParams {
            helper_path: script.to_string_lossy().into_owned(),
            helper_sha256: None,
            model_directory: dir.path().to_string_lossy().into_owned(),
            text_only: Some(true),
            expected_model: None,
            expected_revision: Some("rev1".into()),
            expected_runtime: None,
            expected_dtype: None,
            expected_dim: Some(4),
            ready_timeout_ms: None,
            request_timeout_ms: None,
        })
        .unwrap();

        let sup_embed = Arc::clone(&sup);
        let embed_thread = std::thread::spawn(move || sup_embed.embed_text("block forever"));

        while sup.active_child_pid.load(Ordering::Acquire) == 0 {
            std::thread::yield_now();
        }

        let t0 = Instant::now();
        sup.shutdown();
        let shutdown_ms = t0.elapsed().as_millis();
        let embed_result = embed_thread.join().unwrap();

        assert!(
            embed_result.is_err(),
            "hung embed_text must fail when supervisor shuts down"
        );
        assert!(
            shutdown_ms < 300,
            "shutdown must preempt hung worker quickly, took {shutdown_ms}ms"
        );
    }

    #[cfg(unix)]
    #[test]
    fn server_side_deadline_kills_wedged_embedding_worker_promptly() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempdir().unwrap();
        let script = dir.path().join("wedged-embed.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev1","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
while IFS= read -r _line; do
  sleep 60
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let sup = EmbeddingSupervisor::new();
        sup.configure(EmbeddingConfigureParams {
            helper_path: script.to_string_lossy().into_owned(),
            helper_sha256: None,
            model_directory: dir.path().to_string_lossy().into_owned(),
            text_only: Some(true),
            expected_model: None,
            expected_revision: Some("rev1".into()),
            expected_runtime: None,
            expected_dtype: None,
            expected_dim: Some(4),
            ready_timeout_ms: Some(1_000),
            request_timeout_ms: Some(250),
        })
        .unwrap();

        let t0 = Instant::now();
        let err = sup.embed_text("will wedge").unwrap_err();
        let elapsed_ms = t0.elapsed().as_millis();
        assert!(
            err.contains("timed out"),
            "expected timeout error, got: {err}"
        );
        assert!(
            elapsed_ms < 1_500,
            "deadline must kill wedged worker promptly, took {elapsed_ms}ms"
        );
        assert!(!sup.status().running);
    }
}
