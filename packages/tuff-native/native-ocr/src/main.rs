mod base64;
#[cfg(any(target_os = "linux", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod linux_tesseract;

use std::collections::{HashMap, VecDeque};
#[cfg(not(target_os = "linux"))]
use std::ffi::{CStr, CString, c_void};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufWriter, Read, Write};
#[cfg(not(target_os = "linux"))]
use std::os::raw::{c_char, c_int};
use std::path::Path;
#[cfg(not(target_os = "linux"))]
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use serde::{Deserialize, Serialize};

const MAX_OCR_INPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_REQUEST_LINE_BYTES: usize = 24 * 1024 * 1024;
const MAX_BINARY_META_BYTES: usize = 64 * 1024;
const DEFAULT_MAX_BLOCKS: i32 = 120;
const BINARY_FRAME_MAGIC: &[u8; 4] = b"TOCR";
const OCR_WORKER_COUNT: usize = 2;

#[cfg(not(target_os = "linux"))]
#[repr(C)]
struct TuffOcrCBlock {
    text: *mut c_char,
    has_confidence: bool,
    confidence: f64,
    has_bounding_box: bool,
    bounding_box: [f64; 4],
}

#[cfg(not(target_os = "linux"))]
#[repr(C)]
struct TuffOcrCResult {
    ok: bool,
    text: *mut c_char,
    has_confidence: bool,
    confidence: f64,
    language: *mut c_char,
    blocks: *mut TuffOcrCBlock,
    block_count: usize,
    engine: *mut c_char,
    duration_ms: u64,
    error_code: *mut c_char,
    error_message: *mut c_char,
}

#[cfg(not(target_os = "linux"))]
impl Default for TuffOcrCResult {
    fn default() -> Self {
        Self {
            ok: false,
            text: ptr::null_mut(),
            has_confidence: false,
            confidence: 0.0,
            language: ptr::null_mut(),
            blocks: ptr::null_mut(),
            block_count: 0,
            engine: ptr::null_mut(),
            duration_ms: 0,
            error_code: ptr::null_mut(),
            error_message: ptr::null_mut(),
        }
    }
}

#[cfg(not(target_os = "linux"))]
type CancelCheckFn = extern "C" fn(*const c_void) -> bool;

#[cfg(not(target_os = "linux"))]
unsafe extern "C" {
    fn tuff_ocr_is_supported() -> bool;
    fn tuff_ocr_perform_v2(
        image_ptr: *const u8,
        image_len: usize,
        language_hint: *const c_char,
        include_layout: bool,
        max_blocks: c_int,
        quality_level: c_int,
        is_cancelled: Option<CancelCheckFn>,
        cancel_ctx: *const c_void,
        out: *mut TuffOcrCResult,
    );
    fn tuff_ocr_free_result(result: *mut TuffOcrCResult);
}

#[cfg(not(target_os = "linux"))]
extern "C" fn check_atomic_cancel(ctx: *const c_void) -> bool {
    if ctx.is_null() {
        return false;
    }
    // SAFETY: Caller passes `Arc::as_ptr(&flag)` kept alive for the full duration of the FFI call.
    let flag = unsafe { &*ctx.cast::<AtomicBool>() };
    flag.load(Ordering::Acquire)
}

#[cfg(not(target_os = "linux"))]
struct OcrResultGuard {
    inner: TuffOcrCResult,
}

#[cfg(not(target_os = "linux"))]
impl OcrResultGuard {
    fn new() -> Self {
        Self {
            inner: TuffOcrCResult::default(),
        }
    }
}

#[cfg(not(target_os = "linux"))]
impl Drop for OcrResultGuard {
    fn drop(&mut self) {
        unsafe {
            tuff_ocr_free_result(&mut self.inner);
        }
    }
}

#[cfg(not(target_os = "linux"))]
unsafe fn opt_c_string(ptr: *const c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    Some(
        unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned(),
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperRequest {
    id: String,
    operation: String,
    #[serde(default)]
    target_id: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default)]
    image_base64: Option<String>,
    #[serde(default)]
    language_hint: Option<String>,
    #[serde(default)]
    include_layout: Option<bool>,
    #[serde(default)]
    max_blocks: Option<i32>,
    #[serde(default)]
    quality: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrBlockPayload {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bounding_box: Option<[f64; 4]>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HelperResponse {
    id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    supported: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocks: Option<Vec<OcrBlockPayload>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    engine: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<String>,
}

impl HelperResponse {
    fn error(id: String, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            supported: None,
            text: None,
            confidence: None,
            language: None,
            blocks: None,
            engine: None,
            duration_ms: None,
            code: Some(code.into()),
            message: Some(message.into()),
            reason_code: None,
            recovery: None,
        }
    }

    #[cfg(target_os = "linux")]
    fn error_with_diagnostics(
        id: String,
        code: impl Into<String>,
        message: impl Into<String>,
        reason_code: Option<String>,
        recovery: Option<String>,
    ) -> Self {
        Self {
            reason_code,
            recovery,
            ..Self::error(id, code, message)
        }
    }
}

fn open_regular_image_file(path: &Path) -> Result<(File, fs::Metadata), (&'static str, String)> {
    let link_meta = fs::symlink_metadata(path).map_err(|err| {
        (
            "ERR_OCR_FILE_READ_FAILED",
            format!("Failed to stat image file: {err}"),
        )
    })?;
    if link_meta.file_type().is_symlink() {
        return Err((
            "ERR_OCR_FILE_READ_FAILED",
            "OCR image path must not be a symbolic link".to_string(),
        ));
    }
    if !link_meta.is_file() {
        return Err((
            "ERR_OCR_FILE_READ_FAILED",
            "OCR image path is not a regular file".to_string(),
        ));
    }

    let mut open_options = OpenOptions::new();
    open_options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }

    let file = open_options.open(path).map_err(|err| {
        (
            "ERR_OCR_FILE_READ_FAILED",
            format!("Failed to open image file: {err}"),
        )
    })?;
    let meta = file.metadata().map_err(|err| {
        (
            "ERR_OCR_FILE_READ_FAILED",
            format!("Failed to stat image file: {err}"),
        )
    })?;
    if !meta.is_file() {
        return Err((
            "ERR_OCR_FILE_READ_FAILED",
            "OCR image path is not a regular file".to_string(),
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if link_meta.dev() != meta.dev() || link_meta.ino() != meta.ino() {
            return Err((
                "ERR_OCR_FILE_READ_FAILED",
                "OCR image file changed during open".to_string(),
            ));
        }
    }
    Ok((file, meta))
}

fn read_bounded_image_file(raw_path: &str) -> Result<Vec<u8>, (&'static str, String)> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err((
            "ERR_OCR_DECODE_FAILED",
            "Image filePath is empty".to_string(),
        ));
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err((
            "ERR_OCR_INVALID_REQUEST",
            "Image filePath must be an absolute path".to_string(),
        ));
    }

    let (file, meta) = open_regular_image_file(path)?;
    if meta.len() == 0 {
        return Err((
            "ERR_OCR_DECODE_FAILED",
            "Image payload is empty".to_string(),
        ));
    }
    if meta.len() > MAX_OCR_INPUT_BYTES as u64 {
        return Err((
            "ERR_OCR_DECODE_FAILED",
            format!(
                "Image file exceeds byte limit: {} > {MAX_OCR_INPUT_BYTES}",
                meta.len()
            ),
        ));
    }

    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take((MAX_OCR_INPUT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|err| {
            (
                "ERR_OCR_FILE_READ_FAILED",
                format!("Failed to read image file: {err}"),
            )
        })?;

    if bytes.is_empty() {
        return Err((
            "ERR_OCR_DECODE_FAILED",
            "Image payload is empty".to_string(),
        ));
    }
    if bytes.len() > MAX_OCR_INPUT_BYTES {
        return Err((
            "ERR_OCR_DECODE_FAILED",
            format!("Image file exceeds byte limit: {MAX_OCR_INPUT_BYTES}"),
        ));
    }

    Ok(bytes)
}

fn parse_quality_level(raw: Option<&str>) -> Result<i32, (&'static str, String)> {
    match raw.map(str::trim) {
        None | Some("") | Some("accurate") => Ok(0),
        Some("fast") => Ok(1),
        Some(other) => Err((
            "ERR_OCR_INVALID_REQUEST",
            format!("Unsupported OCR quality level: {other}"),
        )),
    }
}

fn validate_request_source(
    req: &HelperRequest,
    has_raw_bytes: bool,
) -> Result<(), (&'static str, String)> {
    if has_raw_bytes {
        return Ok(());
    }
    if let Some(raw_path) = req.file_path.as_deref() {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return Err((
                "ERR_OCR_DECODE_FAILED",
                "Image filePath is empty".to_string(),
            ));
        }
        if !Path::new(trimmed).is_absolute() {
            return Err((
                "ERR_OCR_INVALID_REQUEST",
                "Image filePath must be an absolute path".to_string(),
            ));
        }
        return Ok(());
    }
    if let Some(encoded) = req.image_base64.as_deref() {
        if encoded.trim().is_empty() {
            return Err((
                "ERR_OCR_DECODE_FAILED",
                "Image payload is empty".to_string(),
            ));
        }
        return Ok(());
    }
    Err((
        "ERR_OCR_INVALID_REQUEST",
        "OCR request requires filePath, binary image frame, or imageBase64".to_string(),
    ))
}

fn load_request_bytes(
    req: &HelperRequest,
    raw_bytes: Option<Vec<u8>>,
) -> Result<Vec<u8>, (&'static str, String)> {
    if let Some(bytes) = raw_bytes {
        if bytes.is_empty() {
            return Err((
                "ERR_OCR_DECODE_FAILED",
                "Image payload is empty".to_string(),
            ));
        }
        if bytes.len() > MAX_OCR_INPUT_BYTES {
            return Err((
                "ERR_OCR_DECODE_FAILED",
                format!("Image payload exceeds byte limit: {MAX_OCR_INPUT_BYTES}"),
            ));
        }
        return Ok(bytes);
    }
    if let Some(file_path) = req.file_path.as_deref() {
        return read_bounded_image_file(file_path);
    }
    if let Some(encoded) = req.image_base64.as_deref() {
        let bytes = base64::decode_with_limit(encoded, MAX_OCR_INPUT_BYTES)
            .map_err(|err| ("ERR_OCR_DECODE_FAILED", err.to_string()))?;
        if bytes.is_empty() {
            return Err((
                "ERR_OCR_DECODE_FAILED",
                "Image payload is empty".to_string(),
            ));
        }
        return Ok(bytes);
    }
    Err((
        "ERR_OCR_INVALID_REQUEST",
        "OCR request requires filePath, binary image frame, or imageBase64".to_string(),
    ))
}

#[cfg(target_os = "linux")]
fn handle_ocr_request(
    req: HelperRequest,
    raw_bytes: Option<Vec<u8>>,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> HelperResponse {
    if cancel_flag
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return HelperResponse::error(req.id, "OCR_PROCESS_ABORTED", "OCR request was cancelled");
    }

    let has_raw = raw_bytes.as_ref().is_some_and(|b| !b.is_empty());
    if let Err((code, message)) = validate_request_source(&req, has_raw) {
        return HelperResponse::error(req.id, code, message);
    }

    if let Err((code, message)) = parse_quality_level(req.quality.as_deref()) {
        return HelperResponse::error(req.id, code, message);
    }

    if let Some(lang) = req.language_hint.as_deref()
        && lang.contains('\0')
    {
        return HelperResponse::error(
            req.id,
            "ERR_OCR_INVALID_REQUEST",
            "languageHint contains an invalid NUL byte",
        );
    }

    let image_bytes = match load_request_bytes(&req, raw_bytes) {
        Ok(bytes) => bytes,
        Err((code, message)) => return HelperResponse::error(req.id, code, message),
    };

    if cancel_flag
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return HelperResponse::error(req.id, "OCR_PROCESS_ABORTED", "OCR request was cancelled");
    }

    let include_layout = req.include_layout.unwrap_or(false);
    let max_blocks = req.max_blocks.unwrap_or(DEFAULT_MAX_BLOCKS).max(0) as usize;

    match linux_tesseract::runtime::execute_tesseract_ocr(
        &image_bytes,
        req.language_hint.as_deref(),
        include_layout,
        max_blocks,
    ) {
        Ok(output) => HelperResponse {
            id: req.id,
            ok: true,
            supported: None,
            text: Some(output.parsed.text),
            confidence: output.parsed.confidence,
            language: Some(output.language),
            blocks: output.parsed.blocks.map(|blocks| {
                blocks
                    .into_iter()
                    .map(|block| OcrBlockPayload {
                        text: block.text,
                        confidence: block.confidence,
                        bounding_box: Some(block.bounding_box),
                    })
                    .collect()
            }),
            engine: Some(linux_tesseract::LINUX_OCR_ENGINE.to_string()),
            duration_ms: Some(output.duration_ms),
            code: None,
            message: None,
            reason_code: None,
            recovery: None,
        },
        Err((code, message, reason_code, recovery)) => {
            HelperResponse::error_with_diagnostics(req.id, code, message, reason_code, recovery)
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn handle_ocr_request(
    req: HelperRequest,
    raw_bytes: Option<Vec<u8>>,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> HelperResponse {
    if cancel_flag
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return HelperResponse::error(req.id, "OCR_PROCESS_ABORTED", "OCR request was cancelled");
    }

    let has_raw = raw_bytes.as_ref().is_some_and(|b| !b.is_empty());
    if let Err((code, message)) = validate_request_source(&req, has_raw) {
        return HelperResponse::error(req.id, code, message);
    }

    let quality_level = match parse_quality_level(req.quality.as_deref()) {
        Ok(level) => level,
        Err((code, message)) => return HelperResponse::error(req.id, code, message),
    };

    let language_c = match req.language_hint.as_deref().map(str::trim) {
        Some(lang) if !lang.is_empty() => match CString::new(lang) {
            Ok(c) => Some(c),
            Err(_) => {
                return HelperResponse::error(
                    req.id,
                    "ERR_OCR_INVALID_REQUEST",
                    "languageHint contains an invalid NUL byte",
                );
            }
        },
        _ => None,
    };

    if !unsafe { tuff_ocr_is_supported() } {
        return HelperResponse::error(
            req.id,
            "ERR_OCR_UNSUPPORTED_PLATFORM",
            "Native OCR is not supported on this platform",
        );
    }

    let image_bytes = match load_request_bytes(&req, raw_bytes) {
        Ok(bytes) => bytes,
        Err((code, message)) => return HelperResponse::error(req.id, code, message),
    };

    if cancel_flag
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return HelperResponse::error(req.id, "OCR_PROCESS_ABORTED", "OCR request was cancelled");
    }

    let include_layout = req.include_layout.unwrap_or(false);
    let max_blocks = req.max_blocks.unwrap_or(DEFAULT_MAX_BLOCKS).max(0);
    let (cancel_cb, cancel_ctx) = match cancel_flag.as_ref() {
        Some(flag) => (
            Some(check_atomic_cancel as CancelCheckFn),
            Arc::as_ptr(flag).cast::<c_void>(),
        ),
        None => (None, ptr::null()),
    };

    let mut guard = OcrResultGuard::new();
    unsafe {
        tuff_ocr_perform_v2(
            image_bytes.as_ptr(),
            image_bytes.len(),
            language_c.as_ref().map_or(ptr::null(), |c| c.as_ptr()),
            include_layout,
            max_blocks,
            quality_level as c_int,
            cancel_cb,
            cancel_ctx,
            &mut guard.inner,
        );
    }

    let raw = &guard.inner;
    if !raw.ok {
        let code = unsafe { opt_c_string(raw.error_code) }
            .unwrap_or_else(|| "ERR_OCR_RECOGNIZE_FAILED".to_string());
        let message = unsafe { opt_c_string(raw.error_message) }
            .unwrap_or_else(|| "Native OCR recognition failed".to_string());
        return HelperResponse::error(req.id, code, message);
    }

    let blocks = if !raw.blocks.is_null() && raw.block_count > 0 {
        let slice = unsafe { std::slice::from_raw_parts(raw.blocks, raw.block_count) };
        let mapped = slice
            .iter()
            .filter_map(|block| {
                let text = unsafe { opt_c_string(block.text) }?;
                Some(OcrBlockPayload {
                    text,
                    confidence: block.has_confidence.then_some(block.confidence),
                    bounding_box: block.has_bounding_box.then_some(block.bounding_box),
                })
            })
            .collect::<Vec<_>>();
        Some(mapped)
    } else {
        None
    };

    HelperResponse {
        id: req.id,
        ok: true,
        supported: None,
        text: Some(unsafe { opt_c_string(raw.text) }.unwrap_or_default()),
        confidence: raw.has_confidence.then_some(raw.confidence),
        language: unsafe { opt_c_string(raw.language) },
        blocks,
        engine: Some(
            unsafe { opt_c_string(raw.engine) }.unwrap_or_else(|| "apple-vision".to_string()),
        ),
        duration_ms: Some(raw.duration_ms),
        code: None,
        message: None,
        reason_code: None,
        recovery: None,
    }
}

fn handle_ping_request(id: String) -> HelperResponse {
    #[cfg(target_os = "linux")]
    {
        let probe = linux_tesseract::runtime::probe_tesseract_support();
        HelperResponse {
            id,
            ok: true,
            supported: Some(probe.supported),
            text: None,
            confidence: None,
            language: None,
            blocks: None,
            engine: Some(linux_tesseract::LINUX_OCR_ENGINE.to_string()),
            duration_ms: None,
            code: None,
            message: probe.reason,
            reason_code: probe.reason_code,
            recovery: probe.recovery,
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        HelperResponse {
            id,
            ok: true,
            supported: Some(unsafe { tuff_ocr_is_supported() }),
            text: None,
            confidence: None,
            language: None,
            blocks: None,
            engine: None,
            duration_ms: None,
            code: None,
            message: None,
            reason_code: None,
            recovery: None,
        }
    }
}

#[cfg(test)]
fn dispatch_line(line: &str) -> (Option<HelperResponse>, bool) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return (None, false);
    }

    let req: HelperRequest = match serde_json::from_str(trimmed) {
        Ok(parsed) => parsed,
        Err(err) => {
            return (
                Some(HelperResponse::error(
                    String::new(),
                    "ERR_OCR_INVALID_REQUEST",
                    format!("Malformed OCR request JSON: {err}"),
                )),
                false,
            );
        }
    };

    match req.operation.as_str() {
        "ping" => (Some(handle_ping_request(req.id)), false),
        "ocr" => (Some(handle_ocr_request(req, None, None)), false),
        "cancel" => (
            Some(HelperResponse {
                id: req.id,
                ok: true,
                supported: None,
                text: None,
                confidence: None,
                language: None,
                blocks: None,
                engine: None,
                duration_ms: None,
                code: None,
                message: None,
                reason_code: None,
                recovery: None,
            }),
            false,
        ),
        "shutdown" => (
            Some(HelperResponse {
                id: req.id,
                ok: true,
                supported: None,
                text: None,
                confidence: None,
                language: None,
                blocks: None,
                engine: None,
                duration_ms: None,
                code: None,
                message: None,
                reason_code: None,
                recovery: None,
            }),
            true,
        ),
        other => (
            Some(HelperResponse::error(
                req.id,
                "ERR_OCR_INVALID_REQUEST",
                format!("Unsupported OCR helper operation: {other}"),
            )),
            false,
        ),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum BoundedLineStatus {
    Eof,
    Line,
    TooLong,
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<BoundedLineStatus> {
    out.clear();
    let mut read_any = false;
    let mut exceeded = false;

    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if !read_any {
                BoundedLineStatus::Eof
            } else if exceeded {
                BoundedLineStatus::TooLong
            } else {
                BoundedLineStatus::Line
            });
        }
        read_any = true;

        let newline_pos = available.iter().position(|&b| b == b'\n');
        let consume_len = newline_pos.map_or(available.len(), |pos| pos + 1);

        if !exceeded {
            if out.len().saturating_add(consume_len) > max_bytes {
                exceeded = true;
                out.clear();
            } else {
                out.extend_from_slice(&available[..consume_len]);
            }
        }

        reader.consume(consume_len);
        if newline_pos.is_some() {
            return Ok(if exceeded {
                BoundedLineStatus::TooLong
            } else {
                BoundedLineStatus::Line
            });
        }
    }
}

enum IncomingFrame {
    Eof,
    Request {
        meta_json: String,
        raw_bytes: Option<Vec<u8>>,
    },
    Error {
        code: &'static str,
        message: String,
        fatal: bool,
    },
}

fn read_next_frame<R: BufRead>(
    reader: &mut R,
    line_buf: &mut Vec<u8>,
) -> io::Result<IncomingFrame> {
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(IncomingFrame::Eof);
        }
        let first = available[0];
        if first == b'\n' || first == b'\r' {
            reader.consume(1);
            continue;
        }
        if first == BINARY_FRAME_MAGIC[0] {
            let mut magic = [0u8; 4];
            if let Err(err) = reader.read_exact(&mut magic) {
                if err.kind() == io::ErrorKind::UnexpectedEof {
                    return Ok(IncomingFrame::Eof);
                }
                return Err(err);
            }
            if &magic != BINARY_FRAME_MAGIC {
                return Ok(IncomingFrame::Error {
                    code: "ERR_OCR_INVALID_REQUEST",
                    message: "Invalid binary OCR frame magic header".to_string(),
                    fatal: true,
                });
            }
            let mut meta_len_buf = [0u8; 4];
            reader.read_exact(&mut meta_len_buf)?;
            let meta_len = u32::from_le_bytes(meta_len_buf) as usize;
            if meta_len == 0 || meta_len > MAX_BINARY_META_BYTES {
                return Ok(IncomingFrame::Error {
                    code: "ERR_OCR_INVALID_REQUEST",
                    message: format!("Binary OCR metadata length out of bounds: {meta_len}"),
                    fatal: true,
                });
            }
            let mut meta_bytes = vec![0u8; meta_len];
            reader.read_exact(&mut meta_bytes)?;

            let mut raw_len_buf = [0u8; 4];
            reader.read_exact(&mut raw_len_buf)?;
            let raw_len = u32::from_le_bytes(raw_len_buf) as usize;
            if raw_len > MAX_OCR_INPUT_BYTES {
                return Ok(IncomingFrame::Error {
                    code: "ERR_OCR_DECODE_FAILED",
                    message: format!(
                        "Binary OCR image payload exceeds byte limit: {raw_len} > {MAX_OCR_INPUT_BYTES}"
                    ),
                    fatal: true,
                });
            }
            let raw_bytes = if raw_len > 0 {
                let mut raw = vec![0u8; raw_len];
                reader.read_exact(&mut raw)?;
                Some(raw)
            } else {
                None
            };

            let meta_json = match String::from_utf8(meta_bytes) {
                Ok(text) => text,
                Err(_) => {
                    return Ok(IncomingFrame::Error {
                        code: "ERR_OCR_INVALID_REQUEST",
                        message: "Binary OCR metadata is not valid UTF-8".to_string(),
                        fatal: false,
                    });
                }
            };
            return Ok(IncomingFrame::Request {
                meta_json,
                raw_bytes,
            });
        }

        // Backwards-compatible NDJSON line framing.
        match read_bounded_line(reader, line_buf, MAX_REQUEST_LINE_BYTES)? {
            BoundedLineStatus::Eof => return Ok(IncomingFrame::Eof),
            BoundedLineStatus::TooLong => {
                return Ok(IncomingFrame::Error {
                    code: "ERR_OCR_INVALID_REQUEST",
                    message: format!(
                        "OCR request line exceeds maximum length of {MAX_REQUEST_LINE_BYTES} bytes"
                    ),
                    fatal: false,
                });
            }
            BoundedLineStatus::Line => match std::str::from_utf8(line_buf) {
                Ok(line) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    return Ok(IncomingFrame::Request {
                        meta_json: trimmed.to_string(),
                        raw_bytes: None,
                    });
                }
                Err(_) => {
                    return Ok(IncomingFrame::Error {
                        code: "ERR_OCR_INVALID_REQUEST",
                        message: "OCR request line is not valid UTF-8".to_string(),
                        fatal: false,
                    });
                }
            },
        }
    }
}

struct OcrJob {
    request: HelperRequest,
    raw_bytes: Option<Vec<u8>>,
    cancel_flag: Arc<AtomicBool>,
}

struct WorkerQueue {
    jobs: VecDeque<OcrJob>,
    closed: bool,
}

fn write_response_locked<W: Write>(writer: &Mutex<BufWriter<W>>, resp: &HelperResponse) -> bool {
    let Ok(mut guard) = writer.lock() else {
        return false;
    };
    if serde_json::to_writer(&mut *guard, resp).is_err() {
        return false;
    }
    guard.write_all(b"\n").is_ok() && guard.flush().is_ok()
}

fn run_session<R: BufRead, W: Write + Send + 'static>(reader: &mut R, writer: W) {
    let shared_writer = Arc::new(Mutex::new(BufWriter::new(writer)));
    let cancel_map: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let queue_state = Arc::new((
        Mutex::new(WorkerQueue {
            jobs: VecDeque::new(),
            closed: false,
        }),
        Condvar::new(),
    ));

    let mut workers = Vec::with_capacity(OCR_WORKER_COUNT);
    for worker_idx in 0..OCR_WORKER_COUNT {
        let q = Arc::clone(&queue_state);
        let w = Arc::clone(&shared_writer);
        let cmap = Arc::clone(&cancel_map);
        let handle = thread::Builder::new()
            .name(format!("tuff-ocr-worker-{worker_idx}"))
            .spawn(move || {
                loop {
                    let job = {
                        let (lock, cvar) = &*q;
                        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
                        while state.jobs.is_empty() && !state.closed {
                            state = cvar.wait(state).unwrap_or_else(|e| e.into_inner());
                        }
                        if let Some(job) = state.jobs.pop_front() {
                            job
                        } else {
                            break;
                        }
                    };

                    let req_id = job.request.id.clone();
                    let response = handle_ocr_request(
                        job.request,
                        job.raw_bytes,
                        Some(Arc::clone(&job.cancel_flag)),
                    );
                    if let Ok(mut guard) = cmap.lock() {
                        guard.remove(&req_id);
                    }
                    if !write_response_locked(&w, &response) {
                        break;
                    }
                }
            })
            .expect("spawn ocr worker thread");
        workers.push(handle);
    }

    let mut line_buf = Vec::new();
    while let Ok(frame) = read_next_frame(reader, &mut line_buf) {
        match frame {
            IncomingFrame::Eof => break,
            IncomingFrame::Error {
                code,
                message,
                fatal,
            } => {
                let err_resp = HelperResponse::error(String::new(), code, message);
                let _ = write_response_locked(&shared_writer, &err_resp);
                if fatal {
                    break;
                }
            }
            IncomingFrame::Request {
                meta_json,
                raw_bytes,
            } => {
                let req: HelperRequest = match serde_json::from_str(&meta_json) {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        let err_resp = HelperResponse::error(
                            String::new(),
                            "ERR_OCR_INVALID_REQUEST",
                            format!("Malformed OCR request JSON: {err}"),
                        );
                        if !write_response_locked(&shared_writer, &err_resp) {
                            break;
                        }
                        continue;
                    }
                };

                match req.operation.as_str() {
                    "ping" => {
                        let resp = handle_ping_request(req.id);
                        if !write_response_locked(&shared_writer, &resp) {
                            break;
                        }
                    }
                    "cancel" => {
                        let target = req.target_id.as_deref().unwrap_or(req.id.as_str());
                        if let Ok(guard) = cancel_map.lock()
                            && let Some(flag) = guard.get(target)
                        {
                            flag.store(true, Ordering::Release);
                        }
                        let resp = HelperResponse {
                            id: req.id,
                            ok: true,
                            supported: None,
                            text: None,
                            confidence: None,
                            language: None,
                            blocks: None,
                            engine: None,
                            duration_ms: None,
                            code: None,
                            message: None,
                            reason_code: None,
                            recovery: None,
                        };
                        if !write_response_locked(&shared_writer, &resp) {
                            break;
                        }
                    }
                    "shutdown" => {
                        if let Ok(guard) = cancel_map.lock() {
                            for flag in guard.values() {
                                flag.store(true, Ordering::Release);
                            }
                        }
                        let resp = HelperResponse {
                            id: req.id,
                            ok: true,
                            supported: None,
                            text: None,
                            confidence: None,
                            language: None,
                            blocks: None,
                            engine: None,
                            duration_ms: None,
                            code: None,
                            message: None,
                            reason_code: None,
                            recovery: None,
                        };
                        let _ = write_response_locked(&shared_writer, &resp);
                        break;
                    }
                    "ocr" => {
                        let has_raw = raw_bytes.as_ref().is_some_and(|b| !b.is_empty());
                        if let Err((code, message)) = validate_request_source(&req, has_raw) {
                            let err_resp = HelperResponse::error(req.id, code, message);
                            if !write_response_locked(&shared_writer, &err_resp) {
                                break;
                            }
                            continue;
                        }
                        if let Err((code, message)) = parse_quality_level(req.quality.as_deref()) {
                            let err_resp = HelperResponse::error(req.id, code, message);
                            if !write_response_locked(&shared_writer, &err_resp) {
                                break;
                            }
                            continue;
                        }
                        let cancel_flag = Arc::new(AtomicBool::new(false));
                        if let Ok(mut guard) = cancel_map.lock() {
                            guard.insert(req.id.clone(), Arc::clone(&cancel_flag));
                        }
                        let (lock, cvar) = &*queue_state;
                        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
                        state.jobs.push_back(OcrJob {
                            request: req,
                            raw_bytes,
                            cancel_flag,
                        });
                        cvar.notify_one();
                    }
                    other => {
                        let err_resp = HelperResponse::error(
                            req.id,
                            "ERR_OCR_INVALID_REQUEST",
                            format!("Unsupported OCR helper operation: {other}"),
                        );
                        if !write_response_locked(&shared_writer, &err_resp) {
                            break;
                        }
                    }
                }
            }
        }
    }

    {
        let (lock, cvar) = &*queue_state;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        state.closed = true;
        cvar.notify_all();
    }
    for handle in workers {
        let _ = handle.join();
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    run_session(&mut reader, stdout);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn handles_ping_and_shutdown_operations() {
        let (ping_resp, exit_after_ping) = dispatch_line(r#"{"id":"1","operation":"ping"}"#);
        assert!(!exit_after_ping);
        let ping_resp = ping_resp.expect("ping response");
        assert!(ping_resp.ok);
        assert!(ping_resp.supported.is_some());

        let (shutdown_resp, exit_after_shutdown) =
            dispatch_line(r#"{"id":"2","operation":"shutdown"}"#);
        assert!(exit_after_shutdown);
        assert!(shutdown_resp.expect("shutdown response").ok);
    }

    #[test]
    fn rejects_relative_file_paths_and_empty_base64() {
        let (rel_resp, _) =
            dispatch_line(r#"{"id":"3","operation":"ocr","filePath":"relative/a.png"}"#);
        let rel_resp = rel_resp.expect("response");
        assert!(!rel_resp.ok);
        assert_eq!(rel_resp.code.as_deref(), Some("ERR_OCR_INVALID_REQUEST"));

        let (empty_resp, _) = dispatch_line(r#"{"id":"4","operation":"ocr","imageBase64":""}"#);
        let empty_resp = empty_resp.expect("response");
        assert!(!empty_resp.ok);
        assert_eq!(empty_resp.code.as_deref(), Some("ERR_OCR_DECODE_FAILED"));
    }

    #[test]
    fn rejects_invalid_image_bytes_via_c_ffi_cleanly() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_path = std::env::temp_dir().join(format!("tuff-native-ocr-test-{unique}.png"));
        std::fs::write(&temp_path, b"not-a-valid-png").unwrap();

        let req = serde_json::json!({
            "id": "5",
            "operation": "ocr",
            "filePath": temp_path.to_string_lossy(),
            "includeLayout": true
        })
        .to_string();

        let (resp, _) = dispatch_line(&req);
        let _ = std::fs::remove_file(&temp_path);

        let resp = resp.expect("response");
        assert!(!resp.ok);
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        assert_eq!(resp.code.as_deref(), Some("ERR_OCR_DECODE_FAILED"));
        #[cfg(target_os = "linux")]
        assert!(matches!(
            resp.code.as_deref(),
            Some(
                "ERR_OCR_DECODE_FAILED" | "ERR_OCR_RECOGNIZE_FAILED" | "ERR_OCR_ENGINE_UNAVAILABLE"
            )
        ));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        assert_eq!(resp.code.as_deref(), Some("ERR_OCR_UNSUPPORTED_PLATFORM"));
    }

    #[test]
    fn bounded_line_reader_rejects_oversized_lines_and_recovers() {
        let input = b"{\"id\":\"too-long-payload\"}\n{\"id\":\"ok\",\"operation\":\"ping\"}\n";
        let mut cursor = io::Cursor::new(&input[..]);
        let mut buf = Vec::new();

        assert_eq!(
            read_bounded_line(&mut cursor, &mut buf, 16).unwrap(),
            BoundedLineStatus::TooLong
        );
        assert!(buf.is_empty());

        assert_eq!(
            read_bounded_line(&mut cursor, &mut buf, 64).unwrap(),
            BoundedLineStatus::Line
        );
        assert_eq!(
            std::str::from_utf8(&buf).unwrap(),
            "{\"id\":\"ok\",\"operation\":\"ping\"}\n"
        );
        assert_eq!(
            read_bounded_line(&mut cursor, &mut buf, 64).unwrap(),
            BoundedLineStatus::Eof
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_and_directory_paths_before_reading() {
        use std::os::unix::fs::symlink;

        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let target = std::env::temp_dir().join(format!("tuff-ocr-real-{unique}.png"));
        let link = std::env::temp_dir().join(format!("tuff-ocr-link-{unique}.png"));
        std::fs::write(&target, b"pngdata").unwrap();
        symlink(&target, &link).unwrap();

        let err = read_bounded_image_file(&link.to_string_lossy()).unwrap_err();
        assert_eq!(err.0, "ERR_OCR_FILE_READ_FAILED");
        assert!(err.1.contains("symbolic link"));

        let dir_err = read_bounded_image_file(&std::env::temp_dir().to_string_lossy()).unwrap_err();
        assert_eq!(dir_err.0, "ERR_OCR_FILE_READ_FAILED");
        assert!(dir_err.1.contains("regular file"));

        let _ = std::fs::remove_file(&link);
        let _ = std::fs::remove_file(&target);
    }

    fn encode_binary_tocr_frame(meta: &serde_json::Value, raw: &[u8]) -> Vec<u8> {
        let meta_bytes = serde_json::to_vec(meta).unwrap();
        let mut buf = Vec::with_capacity(12 + meta_bytes.len() + raw.len());
        buf.extend_from_slice(BINARY_FRAME_MAGIC);
        buf.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
        buf.extend_from_slice(&meta_bytes);
        buf.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        buf.extend_from_slice(raw);
        buf
    }

    #[test]
    fn binary_tocr_framing_passes_zero_base64_raw_bytes_and_quality_and_cancel() {
        let mut wire = Vec::new();
        wire.extend_from_slice(&encode_binary_tocr_frame(
            &serde_json::json!({ "id": "p1", "operation": "ping" }),
            &[],
        ));
        wire.extend_from_slice(&encode_binary_tocr_frame(
            &serde_json::json!({
                "id": "ocr-fast",
                "operation": "ocr",
                "quality": "fast",
                "includeLayout": false
            }),
            b"not-a-valid-png",
        ));
        wire.extend_from_slice(&encode_binary_tocr_frame(
            &serde_json::json!({
                "id": "ocr-bad-q",
                "operation": "ocr",
                "quality": "turbo"
            }),
            b"bytes",
        ));
        wire.extend_from_slice(&encode_binary_tocr_frame(
            &serde_json::json!({ "id": "c1", "operation": "cancel", "targetId": "ocr-fast" }),
            &[],
        ));
        wire.extend_from_slice(&encode_binary_tocr_frame(
            &serde_json::json!({ "id": "s1", "operation": "shutdown" }),
            &[],
        ));

        let shared_out = Arc::new(Mutex::new(Vec::<u8>::new()));
        struct SharedVecWriter(Arc<Mutex<Vec<u8>>>);
        impl Write for SharedVecWriter {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        let mut cursor = io::Cursor::new(wire);
        run_session(&mut cursor, SharedVecWriter(Arc::clone(&shared_out)));

        let out_str = String::from_utf8(shared_out.lock().unwrap().clone()).unwrap();
        let responses: HashMap<String, serde_json::Value> = out_str
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let v: serde_json::Value = serde_json::from_str(l).unwrap();
                (v["id"].as_str().unwrap().to_string(), v)
            })
            .collect();

        assert_eq!(responses["p1"]["ok"], true);
        assert_eq!(responses["c1"]["ok"], true);
        assert_eq!(responses["s1"]["ok"], true);
        assert_eq!(responses["ocr-bad-q"]["ok"], false);
        assert_eq!(responses["ocr-bad-q"]["code"], "ERR_OCR_INVALID_REQUEST");
        // ocr-fast either fails decode or was cancelled before decode
        assert_eq!(responses["ocr-fast"]["ok"], false);
        let code = responses["ocr-fast"]["code"].as_str().unwrap();
        assert!(
            matches!(
                code,
                "ERR_OCR_DECODE_FAILED"
                    | "ERR_OCR_RECOGNIZE_FAILED"
                    | "ERR_OCR_ENGINE_UNAVAILABLE"
                    | "OCR_PROCESS_ABORTED"
                    | "ERR_OCR_UNSUPPORTED_PLATFORM"
            ),
            "unexpected code: {code}"
        );
    }
}
