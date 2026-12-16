//! Authenticated local Unix domain socket NDJSON-RPC v1 client for Tuff CoreBox.
//!
//! Wire-compatible with `apps/core-app/src/main/modules/box-tool/core-box/native-shell-bridge.ts`.

use crate::json::{JsonValue, parse_json};
use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::io::{self, BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub const PROTOCOL_VERSION: u64 = 1;
pub const MAX_FRAME_BYTES: usize = 256 * 1024;
pub const DEFAULT_CLIENT_NAME: &str = "tuff-native-corebox-shell";
pub const DEFAULT_CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, PartialEq)]
pub struct ShellItem {
    pub id: String,
    pub source_id: String,
    pub source_type: String,
    pub kind: Option<String>,
    pub title: String,
    pub subtitle: Option<String>,
    pub category: Option<String>,
    pub badge: Option<String>,
    pub score: Option<f64>,
    pub highlights: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelloInfo {
    pub protocol_version: u64,
    pub session_id: String,
    pub max_frame_bytes: usize,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HealthInfo {
    pub status: String,
    pub uptime_ms: u64,
    pub active_connections: u64,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchAck {
    pub search_id: String,
    pub cancelled_previous: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CancelAck {
    pub cancelled: bool,
    pub search_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecuteAck {
    pub executed: bool,
    pub should_hide: bool,
    pub item_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcErrorPayload {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ServerEvent {
    SearchSnapshot {
        search_id: String,
        query: String,
        duration_ms: u64,
        items: Vec<ShellItem>,
        truncated: bool,
    },
    SearchUpdate {
        search_id: String,
        items: Vec<ShellItem>,
        truncated: bool,
    },
    SearchComplete {
        search_id: String,
        cancelled: bool,
        total_count: u64,
        duration_ms: u64,
    },
    SearchError {
        search_id: Option<String>,
        code: String,
        message: String,
    },
    PanelVisibility {
        visible: bool,
        reason: Option<String>,
    },
    Unknown {
        event: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct RpcResponse {
    pub id: Option<String>,
    pub ok: bool,
    pub result: Option<JsonValue>,
    pub error: Option<RpcErrorPayload>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ServerMessage {
    Response(RpcResponse),
    Event(ServerEvent),
}

#[derive(Debug)]
pub enum ProtocolError {
    Io(io::Error),
    FrameTooLarge { limit: usize },
    InvalidUtf8,
    InvalidJson(String),
    ProtocolViolation(String),
    Rpc(RpcErrorPayload),
    Closed,
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ProtocolError::Io(e) => write!(f, "I/O error: {e}"),
            ProtocolError::FrameTooLarge { limit } => {
                write!(f, "frame exceeded maximum allowed size ({limit} bytes)")
            }
            ProtocolError::InvalidUtf8 => write!(f, "frame is not valid UTF-8"),
            ProtocolError::InvalidJson(msg) => write!(f, "invalid JSON frame: {msg}"),
            ProtocolError::ProtocolViolation(msg) => write!(f, "protocol violation: {msg}"),
            ProtocolError::Rpc(err) => write!(f, "RPC error {}: {}", err.code, err.message),
            ProtocolError::Closed => write!(f, "Unix socket connection closed"),
        }
    }
}

impl std::error::Error for ProtocolError {}

impl From<io::Error> for ProtocolError {
    fn from(value: io::Error) -> Self {
        ProtocolError::Io(value)
    }
}

/// Reads a single newline-delimited UTF-8 line without ever allocating more than `max_bytes`.
pub fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<String>, ProtocolError> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            if buf.len() > max_bytes {
                return Err(ProtocolError::FrameTooLarge { limit: max_bytes });
            }
            let s = String::from_utf8(buf).map_err(|_| ProtocolError::InvalidUtf8)?;
            return Ok(Some(s.trim_end_matches('\r').to_string()));
        }

        if let Some(newline_pos) = available.iter().position(|&b| b == b'\n') {
            let total_with_newline = buf.len() + newline_pos + 1;
            if total_with_newline > max_bytes {
                reader.consume(newline_pos + 1);
                return Err(ProtocolError::FrameTooLarge { limit: max_bytes });
            }
            buf.extend_from_slice(&available[..newline_pos]);
            reader.consume(newline_pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            let s = String::from_utf8(buf).map_err(|_| ProtocolError::InvalidUtf8)?;
            return Ok(Some(s));
        }

        let chunk_len = available.len();
        if buf.len() + chunk_len > max_bytes {
            reader.consume(chunk_len);
            return Err(ProtocolError::FrameTooLarge { limit: max_bytes });
        }
        buf.extend_from_slice(available);
        reader.consume(chunk_len);
    }
}

pub fn encode_request(
    id: &str,
    method: &str,
    params: BTreeMap<String, JsonValue>,
) -> Result<String, ProtocolError> {
    let mut root = JsonValue::object();
    root.insert("v".to_string(), JsonValue::Number(PROTOCOL_VERSION as f64));
    root.insert("id".to_string(), JsonValue::String(id.to_string()));
    root.insert("type".to_string(), JsonValue::String("req".to_string()));
    root.insert("method".to_string(), JsonValue::String(method.to_string()));
    root.insert("params".to_string(), JsonValue::Object(params));

    let mut line = JsonValue::Object(root).to_json_string();
    line.push('\n');
    if line.len() > MAX_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge {
            limit: MAX_FRAME_BYTES,
        });
    }
    Ok(line)
}

pub fn parse_server_message(raw_line: &str) -> Result<ServerMessage, ProtocolError> {
    let value = parse_json(raw_line).map_err(|e| ProtocolError::InvalidJson(e.to_string()))?;
    let version = value.get("v").and_then(JsonValue::as_u64);
    if version != Some(PROTOCOL_VERSION) {
        return Err(ProtocolError::ProtocolViolation(format!(
            "unexpected protocol version: {version:?}"
        )));
    }
    let msg_type = value
        .get("type")
        .and_then(JsonValue::as_str)
        .ok_or_else(|| ProtocolError::ProtocolViolation("missing message type".to_string()))?;

    match msg_type {
        "res" => {
            let id = match value.get("id") {
                Some(JsonValue::String(s)) => Some(s.clone()),
                Some(JsonValue::Number(n)) => Some((*n as i64).to_string()),
                _ => None,
            };
            let ok = value
                .get("ok")
                .and_then(JsonValue::as_bool)
                .ok_or_else(|| ProtocolError::ProtocolViolation("missing res.ok".to_string()))?;
            let result = value.get("result").cloned();
            let error = value.get("error").and_then(|err_val| {
                let code = err_val
                    .get("code")
                    .and_then(JsonValue::as_str)
                    .unwrap_or("INTERNAL_ERROR")
                    .to_string();
                let message = err_val
                    .get("message")
                    .and_then(JsonValue::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(RpcErrorPayload { code, message })
            });
            Ok(ServerMessage::Response(RpcResponse {
                id,
                ok,
                result,
                error,
            }))
        }
        "event" => {
            let event_name = value
                .get("event")
                .and_then(JsonValue::as_str)
                .ok_or_else(|| {
                    ProtocolError::ProtocolViolation("missing event name".to_string())
                })?;
            let payload = value.get("payload");
            Ok(ServerMessage::Event(parse_event(event_name, payload)))
        }
        other => Err(ProtocolError::ProtocolViolation(format!(
            "unknown message type: {other}"
        ))),
    }
}

fn parse_event(name: &str, payload: Option<&JsonValue>) -> ServerEvent {
    let empty = JsonValue::Null;
    let p = payload.unwrap_or(&empty);
    match name {
        "search.snapshot" => ServerEvent::SearchSnapshot {
            search_id: p
                .get("searchId")
                .and_then(JsonValue::as_str)
                .unwrap_or_default()
                .to_string(),
            query: p
                .get("query")
                .and_then(JsonValue::as_str)
                .unwrap_or_default()
                .to_string(),
            duration_ms: p.get("durationMs").and_then(JsonValue::as_u64).unwrap_or(0),
            items: parse_items(p.get("items")),
            truncated: p
                .get("truncated")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
        },
        "search.update" => ServerEvent::SearchUpdate {
            search_id: p
                .get("searchId")
                .and_then(JsonValue::as_str)
                .unwrap_or_default()
                .to_string(),
            items: parse_items(p.get("items")),
            truncated: p
                .get("truncated")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
        },
        "search.complete" => ServerEvent::SearchComplete {
            search_id: p
                .get("searchId")
                .and_then(JsonValue::as_str)
                .unwrap_or_default()
                .to_string(),
            cancelled: p
                .get("cancelled")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
            total_count: p.get("totalCount").and_then(JsonValue::as_u64).unwrap_or(0),
            duration_ms: p.get("durationMs").and_then(JsonValue::as_u64).unwrap_or(0),
        },
        "search.error" => ServerEvent::SearchError {
            search_id: p
                .get("searchId")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            code: p
                .get("code")
                .and_then(JsonValue::as_str)
                .unwrap_or("SEARCH_FAILED")
                .to_string(),
            message: p
                .get("message")
                .and_then(JsonValue::as_str)
                .unwrap_or("Search failed")
                .to_string(),
        },
        "panel.visibility" => ServerEvent::PanelVisibility {
            visible: p
                .get("visible")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
            reason: p
                .get("reason")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
        },
        other => ServerEvent::Unknown {
            event: other.to_string(),
        },
    }
}

fn parse_items(value: Option<&JsonValue>) -> Vec<ShellItem> {
    let Some(arr) = value.and_then(JsonValue::as_array) else {
        return Vec::new();
    };
    let mut items = Vec::with_capacity(arr.len());
    for entry in arr {
        let Some(id) = entry.get("id").and_then(JsonValue::as_str) else {
            continue;
        };
        let title = entry
            .get("title")
            .and_then(JsonValue::as_str)
            .unwrap_or(id)
            .to_string();
        let mut highlights = Vec::new();
        if let Some(hl_arr) = entry.get("highlights").and_then(JsonValue::as_array) {
            for pair in hl_arr {
                if let Some(coords) = pair.as_array()
                    && coords.len() == 2
                    && let (Some(start), Some(end)) =
                        (coords[0].as_u64(), coords[1].as_u64())
                    && end > start
                {
                    highlights.push((start as usize, end as usize));
                }
            }
        }
        items.push(ShellItem {
            id: id.to_string(),
            source_id: entry
                .get("sourceId")
                .and_then(JsonValue::as_str)
                .unwrap_or("unknown")
                .to_string(),
            source_type: entry
                .get("sourceType")
                .and_then(JsonValue::as_str)
                .unwrap_or("system")
                .to_string(),
            kind: entry
                .get("kind")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            title,
            subtitle: entry
                .get("subtitle")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            category: entry
                .get("category")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            badge: entry
                .get("badge")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            score: entry.get("score").and_then(JsonValue::as_f64),
            highlights,
        });
    }
    items
}

/// Synchronous authenticated RPC client used for `--probe-only`, scripted smoke checks,
/// and deterministic unit tests.
pub struct RpcClient {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
    next_id: u64,
    max_frame_bytes: usize,
    pending_events: VecDeque<ServerEvent>,
    pub hello_info: HelloInfo,
}

impl RpcClient {
    pub fn connect_and_hello(
        socket_path: &Path,
        token: &str,
        io_timeout: Option<Duration>,
    ) -> Result<Self, ProtocolError> {
        let writer = UnixStream::connect(socket_path)?;
        writer.set_read_timeout(io_timeout)?;
        writer.set_write_timeout(io_timeout)?;
        let reader_stream = writer.try_clone()?;

        let mut client = Self {
            writer,
            reader: BufReader::new(reader_stream),
            next_id: 0,
            max_frame_bytes: MAX_FRAME_BYTES,
            pending_events: VecDeque::new(),
            hello_info: HelloInfo {
                protocol_version: PROTOCOL_VERSION,
                session_id: String::new(),
                max_frame_bytes: MAX_FRAME_BYTES,
                capabilities: Vec::new(),
            },
        };

        let mut params = JsonValue::object();
        params.insert("token".to_string(), JsonValue::String(token.to_string()));
        params.insert(
            "client".to_string(),
            JsonValue::String(DEFAULT_CLIENT_NAME.to_string()),
        );
        params.insert(
            "clientVersion".to_string(),
            JsonValue::String(DEFAULT_CLIENT_VERSION.to_string()),
        );
        params.insert("pid".to_string(), JsonValue::Number(std::process::id() as f64));

        let result = client.request("hello", params)?;
        let protocol_version = result
            .get("protocolVersion")
            .and_then(JsonValue::as_u64)
            .unwrap_or(PROTOCOL_VERSION);
        let session_id = result
            .get("sessionId")
            .and_then(JsonValue::as_str)
            .unwrap_or_default()
            .to_string();
        let max_frame_bytes = result
            .get("maxFrameBytes")
            .and_then(JsonValue::as_u64)
            .map(|n| (n as usize).min(MAX_FRAME_BYTES))
            .unwrap_or(MAX_FRAME_BYTES);
        let capabilities = result
            .get("capabilities")
            .and_then(JsonValue::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(JsonValue::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        client.max_frame_bytes = max_frame_bytes;
        client.hello_info = HelloInfo {
            protocol_version,
            session_id,
            max_frame_bytes,
            capabilities,
        };
        Ok(client)
    }

    pub fn ping(&mut self) -> Result<HealthInfo, ProtocolError> {
        let res = self.request("ping", JsonValue::object())?;
        Ok(HealthInfo {
            status: res
                .get("status")
                .and_then(JsonValue::as_str)
                .unwrap_or("unknown")
                .to_string(),
            uptime_ms: res.get("uptimeMs").and_then(JsonValue::as_u64).unwrap_or(0),
            active_connections: res
                .get("activeConnections")
                .and_then(JsonValue::as_u64)
                .unwrap_or(0),
            visible: res
                .get("visible")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
        })
    }

    pub fn search(&mut self, query: &str, limit: usize) -> Result<SearchAck, ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("query".to_string(), JsonValue::String(query.to_string()));
        params.insert("limit".to_string(), JsonValue::Number(limit as f64));
        let res = self.request("search", params)?;
        Ok(SearchAck {
            search_id: res
                .get("searchId")
                .and_then(JsonValue::as_str)
                .unwrap_or_default()
                .to_string(),
            cancelled_previous: res
                .get("cancelledPrevious")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
        })
    }

    pub fn cancel(&mut self, search_id: Option<&str>) -> Result<CancelAck, ProtocolError> {
        let mut params = JsonValue::object();
        if let Some(sid) = search_id {
            params.insert("searchId".to_string(), JsonValue::String(sid.to_string()));
        }
        let res = self.request("cancel", params)?;
        Ok(CancelAck {
            cancelled: res
                .get("cancelled")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
            search_id: res
                .get("searchId")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
        })
    }

    pub fn execute(
        &mut self,
        item_id: &str,
        action_id: Option<&str>,
    ) -> Result<ExecuteAck, ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("itemId".to_string(), JsonValue::String(item_id.to_string()));
        if let Some(aid) = action_id {
            params.insert("actionId".to_string(), JsonValue::String(aid.to_string()));
        }
        let res = self.request("execute", params)?;
        Ok(ExecuteAck {
            executed: res
                .get("executed")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false),
            should_hide: res
                .get("shouldHide")
                .and_then(JsonValue::as_bool)
                .unwrap_or(true),
            item_id: res
                .get("itemId")
                .and_then(JsonValue::as_str)
                .unwrap_or(item_id)
                .to_string(),
        })
    }

    pub fn show(&mut self, reason: &str) -> Result<bool, ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("reason".to_string(), JsonValue::String(reason.to_string()));
        let res = self.request("show", params)?;
        Ok(res
            .get("visible")
            .and_then(JsonValue::as_bool)
            .unwrap_or(true))
    }

    pub fn hide(&mut self, reason: &str) -> Result<bool, ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("reason".to_string(), JsonValue::String(reason.to_string()));
        let res = self.request("hide", params)?;
        Ok(res
            .get("visible")
            .and_then(JsonValue::as_bool)
            .unwrap_or(false))
    }

    pub fn next_event(&mut self) -> Result<ServerEvent, ProtocolError> {
        if let Some(buffered) = self.pending_events.pop_front() {
            return Ok(buffered);
        }
        loop {
            match self.read_message()? {
                ServerMessage::Event(ev) => return Ok(ev),
                ServerMessage::Response(_) => continue,
            }
        }
    }

    /// Collects all streamed items (`search.snapshot` + `search.update`) until `search.complete`
    /// or `search.error` arrives for `search_id`.
    pub fn collect_search_results(
        &mut self,
        search_id: &str,
    ) -> Result<(Vec<ShellItem>, bool, u64), ProtocolError> {
        let mut items = Vec::new();
        loop {
            match self.next_event()? {
                ServerEvent::SearchSnapshot {
                    search_id: sid,
                    items: batch,
                    ..
                } if sid == search_id => {
                    items = batch;
                }
                ServerEvent::SearchUpdate {
                    search_id: sid,
                    items: batch,
                    ..
                } if sid == search_id => {
                    items.extend(batch);
                }
                ServerEvent::SearchComplete {
                    search_id: sid,
                    cancelled,
                    duration_ms,
                    ..
                } if sid == search_id => {
                    return Ok((items, cancelled, duration_ms));
                }
                ServerEvent::SearchError {
                    search_id: sid,
                    code,
                    message,
                } if sid.as_deref() == Some(search_id) => {
                    return Err(ProtocolError::Rpc(RpcErrorPayload { code, message }));
                }
                _ => {}
            }
        }
    }

    pub fn request(
        &mut self,
        method: &str,
        params: BTreeMap<String, JsonValue>,
    ) -> Result<JsonValue, ProtocolError> {
        self.next_id += 1;
        let req_id = format!("req-{}", self.next_id);
        let wire = encode_request(&req_id, method, params)?;
        self.writer.write_all(wire.as_bytes())?;
        self.writer.flush()?;

        loop {
            match self.read_message()? {
                ServerMessage::Event(ev) => {
                    self.pending_events.push_back(ev);
                }
                ServerMessage::Response(res) => {
                    if res.id.as_deref() == Some(req_id.as_str()) || res.id.is_none() {
                        if res.ok {
                            return Ok(res.result.unwrap_or(JsonValue::Null));
                        }
                        let err = res.error.unwrap_or(RpcErrorPayload {
                            code: "INTERNAL_ERROR".to_string(),
                            message: "Unknown RPC error".to_string(),
                        });
                        return Err(ProtocolError::Rpc(err));
                    }
                }
            }
        }
    }

    pub fn read_message(&mut self) -> Result<ServerMessage, ProtocolError> {
        loop {
            let Some(line) = read_bounded_line(&mut self.reader, self.max_frame_bytes)? else {
                return Err(ProtocolError::Closed);
            };
            if line.is_empty() {
                continue;
            }
            return parse_server_message(&line);
        }
    }

    pub fn shutdown(self) {
        let _ = self.writer.shutdown(Shutdown::Both);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SessionNotification {
    Connected(HelloInfo),
    Event(ServerEvent),
    Disconnected(String),
}

/// Persistent duplex RPC session with automatic exponential-backoff reconnection
/// and thread-safe command sending for the interactive macOS `NSPanel` thin shell.
pub struct ReconnectSession {
    writer: Arc<Mutex<Option<UnixStream>>>,
    shutdown_flag: Arc<AtomicBool>,
    req_seq: AtomicU64,
    worker: Option<JoinHandle<()>>,
}

impl ReconnectSession {
    pub fn spawn<F>(socket_path: PathBuf, token: String, on_notify: F) -> Self
    where
        F: Fn(SessionNotification) + Send + 'static,
    {
        let writer: Arc<Mutex<Option<UnixStream>>> = Arc::new(Mutex::new(None));
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let writer_bg = Arc::clone(&writer);
        let shutdown_bg = Arc::clone(&shutdown_flag);

        let worker = thread::spawn(move || {
            let mut backoff_ms = 100u64;
            while !shutdown_bg.load(Ordering::Acquire) {
                match Self::connect_once(&socket_path, &token, &writer_bg) {
                    Ok((hello, mut reader, mut buffered_events)) => {
                        backoff_ms = 100;
                        on_notify(SessionNotification::Connected(hello.clone()));
                        while let Some(ev) = buffered_events.pop_front() {
                            on_notify(SessionNotification::Event(ev));
                        }
                        loop {
                            if shutdown_bg.load(Ordering::Acquire) {
                                break;
                            }
                            match read_bounded_line(&mut reader, hello.max_frame_bytes) {
                                Ok(Some(line)) => {
                                    if line.is_empty() {
                                        continue;
                                    }
                                    match parse_server_message(&line) {
                                        Ok(ServerMessage::Event(ev)) => {
                                            on_notify(SessionNotification::Event(ev));
                                        }
                                        Ok(ServerMessage::Response(_)) => {}
                                        Err(err) => {
                                            on_notify(SessionNotification::Disconnected(
                                                err.to_string(),
                                            ));
                                            break;
                                        }
                                    }
                                }
                                Ok(None) => {
                                    on_notify(SessionNotification::Disconnected(
                                        "server closed socket".to_string(),
                                    ));
                                    break;
                                }
                                Err(ProtocolError::Io(ref io_err))
                                    if matches!(
                                        io_err.kind(),
                                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                                    ) =>
                                {
                                    continue;
                                }
                                Err(err) => {
                                    on_notify(SessionNotification::Disconnected(err.to_string()));
                                    break;
                                }
                            }
                        }
                        Self::clear_writer(&writer_bg);
                    }
                    Err(err) => {
                        on_notify(SessionNotification::Disconnected(err.to_string()));
                        // Do not spin aggressively on permanent authentication failure.
                        if matches!(err, ProtocolError::Rpc(ref e) if e.code == "UNAUTHORIZED") {
                            break;
                        }
                    }
                }

                // Interruptible exponential backoff sleep.
                let mut waited = 0u64;
                while waited < backoff_ms && !shutdown_bg.load(Ordering::Acquire) {
                    let step = (backoff_ms - waited).min(50);
                    thread::sleep(Duration::from_millis(step));
                    waited += step;
                }
                backoff_ms = (backoff_ms * 2).min(2_000);
            }
            Self::clear_writer(&writer_bg);
        });

        Self {
            writer,
            shutdown_flag,
            req_seq: AtomicU64::new(1),
            worker: Some(worker),
        }
    }

    fn connect_once(
        socket_path: &Path,
        token: &str,
        writer_slot: &Arc<Mutex<Option<UnixStream>>>,
    ) -> Result<(HelloInfo, BufReader<UnixStream>, VecDeque<ServerEvent>), ProtocolError> {
        let client =
            RpcClient::connect_and_hello(socket_path, token, Some(Duration::from_secs(5)))?;
        // Use a short poll timeout on the steady-state reader so shutdown never blocks indefinitely.
        // Ignore EINVAL if the peer already closed the socket right after `hello` (EOF follows next).
        let _ = client
            .reader
            .get_ref()
            .set_read_timeout(Some(Duration::from_millis(250)));
        let hello = client.hello_info;
        if let Ok(mut guard) = writer_slot.lock() {
            *guard = Some(client.writer);
        }
        Ok((hello, client.reader, client.pending_events))
    }

    fn clear_writer(writer_slot: &Arc<Mutex<Option<UnixStream>>>) {
        if let Ok(mut guard) = writer_slot.lock()
            && let Some(stream) = guard.take()
        {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }

    fn send_command(
        &self,
        method: &str,
        params: BTreeMap<String, JsonValue>,
    ) -> Result<(), ProtocolError> {
        let id = format!("ui-{}", self.req_seq.fetch_add(1, Ordering::Relaxed));
        let wire = encode_request(&id, method, params)?;
        let mut guard = self
            .writer
            .lock()
            .map_err(|_| ProtocolError::Closed)?;
        let stream = guard.as_mut().ok_or(ProtocolError::Closed)?;
        stream.write_all(wire.as_bytes())?;
        stream.flush()?;
        Ok(())
    }

    pub fn send_search(&self, query: &str, limit: usize) -> Result<(), ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("query".to_string(), JsonValue::String(query.to_string()));
        params.insert("limit".to_string(), JsonValue::Number(limit as f64));
        self.send_command("search", params)
    }

    pub fn send_cancel(&self, search_id: Option<&str>) -> Result<(), ProtocolError> {
        let mut params = JsonValue::object();
        if let Some(sid) = search_id {
            params.insert("searchId".to_string(), JsonValue::String(sid.to_string()));
        }
        self.send_command("cancel", params)
    }

    pub fn send_execute(&self, item_id: &str) -> Result<(), ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("itemId".to_string(), JsonValue::String(item_id.to_string()));
        self.send_command("execute", params)
    }

    pub fn send_show(&self, reason: &str) -> Result<(), ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("reason".to_string(), JsonValue::String(reason.to_string()));
        self.send_command("show", params)
    }

    pub fn send_hide(&self, reason: &str) -> Result<(), ProtocolError> {
        let mut params = JsonValue::object();
        params.insert("reason".to_string(), JsonValue::String(reason.to_string()));
        self.send_command("hide", params)
    }

    pub fn shutdown(mut self) {
        self.shutdown_flag.store(true, Ordering::Release);
        Self::clear_writer(&self.writer);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for ReconnectSession {
    fn drop(&mut self) {
        self.shutdown_flag.store(true, Ordering::Release);
        Self::clear_writer(&self.writer);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;
    use std::sync::mpsc;

    fn temp_sock_path(label: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        PathBuf::from(format!("/tmp/tuff-rs-{}-{}-{}.sock", label, std::process::id(), n))
    }

    fn cleanup_sock(path: &Path) {
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn hello_search_stream_cancel_execute_and_health_roundtrip() {
        let sock_path = temp_sock_path("e2e");
        cleanup_sock(&sock_path);
        let listener = UnixListener::bind(&sock_path).expect("bind mock unix socket");
        let expected_token = "a".repeat(64);
        let server_token = expected_token.clone();

        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept client");
            let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
            let mut authenticated = false;

            while let Ok(Some(line)) = read_bounded_line(&mut reader, MAX_FRAME_BYTES) {
                let req = parse_json(&line).expect("valid client JSON");
                let id = req.get("id").and_then(JsonValue::as_str).unwrap_or("");
                let method = req.get("method").and_then(JsonValue::as_str).unwrap_or("");
                let params = req.get("params");

                match method {
                    "hello" => {
                        let tok = params
                            .and_then(|p| p.get("token"))
                            .and_then(JsonValue::as_str)
                            .unwrap_or("");
                        assert_eq!(tok, server_token);
                        authenticated = true;
                        let resp = format!(
                            r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"protocolVersion":1,"sessionId":"s-1","maxFrameBytes":262144,"capabilities":["search.stream","search.cancel","item.execute"]}}}}"#
                        );
                        writeln!(stream, "{resp}").unwrap();
                    }
                    "ping" => {
                        assert!(authenticated);
                        let resp = format!(
                            r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"status":"ok","uptimeMs":42,"activeConnections":1,"visible":false}}}}"#
                        );
                        writeln!(stream, "{resp}").unwrap();
                    }
                    "search" => {
                        assert!(authenticated);
                        let q = params
                            .and_then(|p| p.get("query"))
                            .and_then(JsonValue::as_str)
                            .unwrap_or("");
                        let resp = format!(
                            r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"searchId":"srch-1","cancelledPrevious":false}}}}"#
                        );
                        writeln!(stream, "{resp}").unwrap();
                        let snap = format!(
                            r#"{{"v":1,"type":"event","event":"search.snapshot","payload":{{"searchId":"srch-1","query":"{q}","durationMs":2,"items":[{{"id":"app:safari","sourceId":"app-provider","sourceType":"application","title":"Safari","subtitle":"/Applications/Safari.app","badge":"App","score":98.5,"highlights":[[0,3]]}}]}}}}"#
                        );
                        writeln!(stream, "{snap}").unwrap();
                        let upd = r#"{"v":1,"type":"event","event":"search.update","payload":{"searchId":"srch-1","items":[{"id":"file:notes","sourceId":"file-provider","sourceType":"file","title":"Safari Notes.md","subtitle":"/tmp/notes.md"}]}}"#;
                        writeln!(stream, "{upd}").unwrap();
                        let done = r#"{"v":1,"type":"event","event":"search.complete","payload":{"searchId":"srch-1","cancelled":false,"totalCount":2,"durationMs":5}}"#;
                        writeln!(stream, "{done}").unwrap();
                    }
                    "cancel" => {
                        let resp = format!(
                            r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"cancelled":true,"searchId":"srch-1"}}}}"#
                        );
                        writeln!(stream, "{resp}").unwrap();
                    }
                    "execute" => {
                        let item_id = params
                            .and_then(|p| p.get("itemId"))
                            .and_then(JsonValue::as_str)
                            .unwrap_or("");
                        assert_eq!(item_id, "app:safari");
                        let resp = format!(
                            r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"executed":true,"shouldHide":true,"itemId":"{item_id}"}}}}"#
                        );
                        writeln!(stream, "{resp}").unwrap();
                    }
                    _ => break,
                }
                stream.flush().unwrap();
            }
        });

        let mut client =
            RpcClient::connect_and_hello(&sock_path, &expected_token, Some(Duration::from_secs(2)))
                .expect("connect and hello");
        assert_eq!(client.hello_info.session_id, "s-1");
        assert_eq!(client.hello_info.max_frame_bytes, MAX_FRAME_BYTES);

        let health = client.ping().expect("ping");
        assert_eq!(health.status, "ok");
        assert_eq!(health.uptime_ms, 42);

        let ack = client.search("saf", 20).expect("search");
        assert_eq!(ack.search_id, "srch-1");
        let (items, cancelled, duration_ms) = client
            .collect_search_results(&ack.search_id)
            .expect("collect stream");
        assert!(!cancelled);
        assert_eq!(duration_ms, 5);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "app:safari");
        assert_eq!(items[0].highlights, vec![(0, 3)]);
        assert_eq!(items[1].id, "file:notes");

        let cancel_ack = client.cancel(Some("srch-1")).expect("cancel");
        assert!(cancel_ack.cancelled);

        let exec_ack = client.execute("app:safari", None).expect("execute");
        assert!(exec_ack.executed);
        assert!(exec_ack.should_hide);

        client.shutdown();
        server.join().unwrap();
        cleanup_sock(&sock_path);
    }

    #[test]
    fn rejects_unauthorized_handshake_and_oversized_frames() {
        // 1. Unauthorized handshake.
        let sock_auth = temp_sock_path("unauth");
        cleanup_sock(&sock_auth);
        let listener = UnixListener::bind(&sock_auth).unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let _ = read_bounded_line(&mut reader, MAX_FRAME_BYTES);
            writeln!(
                stream,
                r#"{{"v":1,"id":"req-1","type":"res","ok":false,"error":{{"code":"UNAUTHORIZED","message":"bad token"}}}}"#
            )
            .unwrap();
        });

        let err = RpcClient::connect_and_hello(&sock_auth, "wrong", Some(Duration::from_secs(2)))
            .err()
            .expect("should reject wrong token");
        assert!(matches!(err, ProtocolError::Rpc(ref e) if e.code == "UNAUTHORIZED"));
        server.join().unwrap();
        cleanup_sock(&sock_auth);

        // 2. Oversized inbound frame rejected fail-closed without unbounded allocation.
        let huge = format!("{}\n", "x".repeat(MAX_FRAME_BYTES + 128));
        let mut cursor = io::Cursor::new(huge.into_bytes());
        let frame_err = read_bounded_line(&mut cursor, MAX_FRAME_BYTES).unwrap_err();
        assert!(matches!(frame_err, ProtocolError::FrameTooLarge { .. }));
    }

    #[test]
    fn reconnect_session_recovers_after_disconnect_and_shuts_down_cleanly() {
        let sock_path = temp_sock_path("reconn");
        cleanup_sock(&sock_path);
        let listener = UnixListener::bind(&sock_path).unwrap();
        let token = "b".repeat(64);

        let server = thread::spawn(move || {
            for attempt in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let line = read_bounded_line(&mut reader, MAX_FRAME_BYTES)
                    .unwrap()
                    .unwrap();
                let req = parse_json(&line).unwrap();
                let id = req.get("id").and_then(JsonValue::as_str).unwrap_or("");
                writeln!(
                    stream,
                    r#"{{"v":1,"id":"{id}","type":"res","ok":true,"result":{{"protocolVersion":1,"sessionId":"attempt-{attempt}","maxFrameBytes":262144}}}}"#
                )
                .unwrap();
                if attempt == 0 {
                    // Drop first connection immediately to force automatic reconnect.
                    drop(stream);
                } else {
                    writeln!(
                        stream,
                        r#"{{"v":1,"type":"event","event":"panel.visibility","payload":{{"visible":true,"reason":"shortcut"}}}}"#
                    )
                    .unwrap();
                    stream.flush().unwrap();
                    // Wait for client shutdown.
                    let _ = read_bounded_line(&mut reader, MAX_FRAME_BYTES);
                }
            }
        });

        let (tx, rx) = mpsc::channel();
        let session = ReconnectSession::spawn(sock_path.clone(), token, move |note| {
            let _ = tx.send(note);
        });

        let mut saw_attempt_0 = false;
        let mut saw_attempt_1 = false;
        let mut saw_visibility = false;
        let mut notes = Vec::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < deadline && !(saw_attempt_0 && saw_attempt_1 && saw_visibility) {
            if let Ok(note) = rx.recv_timeout(Duration::from_millis(200)) {
                notes.push(note.clone());
                match note {
                    SessionNotification::Connected(info) if info.session_id == "attempt-0" => {
                        saw_attempt_0 = true;
                    }
                    SessionNotification::Connected(info) if info.session_id == "attempt-1" => {
                        saw_attempt_1 = true;
                    }
                    SessionNotification::Event(ServerEvent::PanelVisibility { visible: true, .. }) => {
                        saw_visibility = true;
                    }
                    _ => {}
                }
            }
        }

        assert!(saw_attempt_0, "expected initial connection; notes={notes:?}");
        assert!(saw_attempt_1, "expected automatic reconnect; notes={notes:?}");
        assert!(saw_visibility, "expected visibility event after reconnect; notes={notes:?}");

        session.shutdown();
        server.join().unwrap();
        cleanup_sock(&sock_path);
    }
}
