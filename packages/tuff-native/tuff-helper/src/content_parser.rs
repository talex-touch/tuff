use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::Path;

use flate2::read::ZlibDecoder;

pub const DEFAULT_MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
pub const HARD_MAX_FILE_BYTES: usize = 32 * 1024 * 1024;
pub const DEFAULT_CHUNK_SIZE: usize = 1000;
pub const DEFAULT_CHUNK_OVERLAP: usize = 150;
pub const MAX_CHUNKS_PER_FILE: usize = 512;
const MAX_PDF_STREAM_DECOMPRESSED: usize = 8 * 1024 * 1024;
const MAX_PDF_TOTAL_DECOMPRESSED: usize = 24 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ExtractedContent {
    pub mime_type: String,
    pub bytes_read: usize,
    pub char_count: usize,
    pub truncated: bool,
    pub chunks: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ParseError {
    pub code: &'static str,
    pub message: String,
}

impl ParseError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// Safely reads and extracts searchable text chunks from a regular file on disk.
/// - Refuses relative paths, NUL bytes, symlinks (`O_NOFOLLOW`), and non-regular files.
/// - Enforces strict byte caps on disk reads AND PDF FlateDecode decompression.
pub fn extract_and_chunk_file(
    raw_path: &str,
    max_bytes: Option<usize>,
    chunk_size: Option<usize>,
    chunk_overlap: Option<usize>,
) -> Result<ExtractedContent, ParseError> {
    if raw_path.is_empty() || raw_path.contains('\0') {
        return Err(ParseError::new(
            "ERR_CONTENT_INVALID_PATH",
            "invalid file path",
        ));
    }
    let path = Path::new(raw_path);
    if !path.is_absolute() {
        return Err(ParseError::new(
            "ERR_CONTENT_INVALID_PATH",
            "content ingestion requires an absolute file path",
        ));
    }

    let limit = max_bytes
        .unwrap_or(DEFAULT_MAX_FILE_BYTES)
        .clamp(1024, HARD_MAX_FILE_BYTES);

    let file = open_regular_nofollow(path)?;
    let meta = file
        .metadata()
        .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("fstat failed: {e}")))?;
    if !meta.is_file() {
        return Err(ParseError::new(
            "ERR_CONTENT_NOT_REGULAR_FILE",
            "target path is not a regular file",
        ));
    }

    let mut raw = Vec::with_capacity((meta.len() as usize).min(limit + 1));
    file.take((limit + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("read failed: {e}")))?;

    let mut truncated = false;
    if raw.len() > limit {
        raw.truncate(limit);
        truncated = true;
    }
    let bytes_read = raw.len();

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let (mime_type, text) = if raw.starts_with(b"%PDF-") || ext == "pdf" {
        if !raw.starts_with(b"%PDF-") {
            return Err(ParseError::new(
                "ERR_CONTENT_INVALID_PDF",
                "file has .pdf extension but lacks %PDF- header",
            ));
        }
        let extracted = extract_pdf_text(&raw);
        ("application/pdf".to_string(), extracted)
    } else if matches!(ext.as_str(), "html" | "htm" | "xhtml" | "xml" | "svg") {
        if looks_binary(&raw) {
            return Err(ParseError::new(
                "ERR_CONTENT_UNSUPPORTED_BINARY",
                "binary markup file is not supported for text indexing",
            ));
        }
        let decoded = String::from_utf8_lossy(&raw);
        let stripped = strip_markup_tags(&decoded);
        let mime = if matches!(ext.as_str(), "xml" | "svg") {
            "application/xml"
        } else {
            "text/html"
        };
        (mime.to_string(), stripped)
    } else {
        if looks_binary(&raw) {
            return Err(ParseError::new(
                "ERR_CONTENT_UNSUPPORTED_BINARY",
                format!("unsupported binary file: {}", path.display()),
            ));
        }
        let mime = classify_text_mime(&ext);
        let decoded = String::from_utf8_lossy(&raw).into_owned();
        (mime.to_string(), decoded)
    };

    let c_size = chunk_size.unwrap_or(DEFAULT_CHUNK_SIZE).clamp(128, 8192);
    let c_overlap = chunk_overlap
        .unwrap_or(DEFAULT_CHUNK_OVERLAP)
        .min(c_size / 2);

    let char_count = text.chars().count();
    let (chunks, chunk_truncated) = chunk_text_utf8(&text, c_size, c_overlap, MAX_CHUNKS_PER_FILE);

    Ok(ExtractedContent {
        mime_type,
        bytes_read,
        char_count,
        truncated: truncated || chunk_truncated,
        chunks,
    })
}

fn open_regular_nofollow(path: &Path) -> Result<File, ParseError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .map_err(|e| {
                if e.raw_os_error() == Some(libc::ELOOP) {
                    ParseError::new(
                        "ERR_CONTENT_SYMLINK_REJECTED",
                        "refusing to follow symlink during content ingestion",
                    )
                } else {
                    ParseError::new("ERR_CONTENT_IO", format!("open failed: {e}"))
                }
            })
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

        // Open without following reparse points (symlinks/junctions), then verify the opened
        // handle's attributes atomically to eliminate check-then-open TOCTOU.
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("open failed: {e}")))?;
        let meta = file
            .metadata()
            .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("fstat failed: {e}")))?;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(ParseError::new(
                "ERR_CONTENT_SYMLINK_REJECTED",
                "refusing to follow symlink or reparse point during content ingestion",
            ));
        }
        if !meta.file_type().is_file() {
            return Err(ParseError::new(
                "ERR_CONTENT_NOT_REGULAR_FILE",
                "target path is not a regular file",
            ));
        }
        Ok(file)
    }
    #[cfg(all(not(unix), not(windows)))]
    {
        let meta = std::fs::symlink_metadata(path)
            .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("lstat failed: {e}")))?;
        if meta.file_type().is_symlink() {
            return Err(ParseError::new(
                "ERR_CONTENT_SYMLINK_REJECTED",
                "refusing to follow symlink during content ingestion",
            ));
        }
        OpenOptions::new()
            .read(true)
            .open(path)
            .map_err(|e| ParseError::new("ERR_CONTENT_IO", format!("open failed: {e}")))
    }
}

fn looks_binary(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(8192);
    if sample_len == 0 {
        return false;
    }
    let sample = &bytes[..sample_len];
    if sample.contains(&0) {
        return true;
    }
    let control_count = sample
        .iter()
        .filter(|&&b| b < 0x09 || (b > 0x0D && b < 0x20))
        .count();
    control_count * 10 > sample_len * 3
}

fn classify_text_mime(ext: &str) -> &'static str {
    match ext {
        "md" | "markdown" => "text/markdown",
        "json" | "jsonl" => "application/json",
        "rs" => "text/x-rust",
        "ts" | "tsx" | "mts" | "cts" => "text/typescript",
        "js" | "jsx" | "mjs" | "cjs" => "text/javascript",
        "py" => "text/x-python",
        "go" => "text/x-go",
        "yaml" | "yml" => "application/yaml",
        "toml" => "application/toml",
        "csv" => "text/csv",
        _ => "text/plain",
    }
}

/// UTF-8 safe overlapping text chunker that never slices mid-character.
pub fn chunk_text_utf8(
    text: &str,
    chunk_size: usize,
    chunk_overlap: usize,
    max_chunks: usize,
) -> (Vec<String>, bool) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return (Vec::new(), false);
    }

    let char_offsets: Vec<usize> = trimmed.char_indices().map(|(i, _)| i).collect();
    let total_chars = char_offsets.len();
    let byte_at = |char_idx: usize| -> usize {
        if char_idx >= total_chars {
            trimmed.len()
        } else {
            char_offsets[char_idx]
        }
    };

    let mut chunks = Vec::new();
    let mut start = 0usize;
    let mut truncated = false;

    while start < total_chars {
        if chunks.len() >= max_chunks {
            truncated = true;
            break;
        }
        let hard_end = (start + chunk_size).min(total_chars);
        let mut end = hard_end;

        if hard_end < total_chars {
            // Prefer splitting on a paragraph or whitespace boundary in the last 25% of the window.
            let search_floor = start + (chunk_size * 3 / 4);
            let slice = &trimmed[byte_at(search_floor)..byte_at(hard_end)];
            if let Some(rel) = slice
                .rfind("\n\n")
                .or_else(|| slice.rfind('\n'))
                .or_else(|| slice.rfind(' '))
            {
                let split_byte = byte_at(search_floor) + rel;
                if let Ok(idx) = char_offsets.binary_search(&split_byte)
                    && idx > start
                {
                    end = idx;
                }
            }
        }

        let segment = trimmed[byte_at(start)..byte_at(end)].trim();
        if !segment.is_empty() {
            chunks.push(segment.to_string());
        }

        if end >= total_chars {
            break;
        }
        let next_start = end.saturating_sub(chunk_overlap);
        start = if next_start <= start { end } else { next_start };
    }

    (chunks, truncated)
}

fn strip_markup_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut i = 0usize;
    let mut in_tag = false;

    while i < bytes.len() {
        if !in_tag && bytes[i] == b'<' {
            // Skip <script>...</script> and <style>...</style> blocks completely.
            if lower[i..].starts_with("<script") {
                if let Some(end_rel) = lower[i..].find("</script>") {
                    i += end_rel + "</script>".len();
                    out.push(' ');
                    continue;
                }
            } else if lower[i..].starts_with("<style")
                && let Some(end_rel) = lower[i..].find("</style>")
            {
                i += end_rel + "</style>".len();
                out.push(' ');
                continue;
            }
            in_tag = true;
            out.push(' ');
            i += 1;
            continue;
        }
        if in_tag {
            if bytes[i] == b'>' {
                in_tag = false;
            }
            i += 1;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

/// Pure-Rust bounded PDF text extractor supporting uncompressed and `/FlateDecode` streams,
/// literal/hex strings, `Tj`/`TJ`/`'`/`"` text operators, UTF-16BE BOM, and `/ToUnicode` CMaps.
pub fn extract_pdf_text(pdf_bytes: &[u8]) -> String {
    let mut decoded_streams: Vec<Vec<u8>> = Vec::new();
    let mut total_decompressed = 0usize;

    let mut pos = 0usize;
    while let Some(rel) = find_subslice(&pdf_bytes[pos..], b"stream") {
        let kw_pos = pos + rel;
        // Verify keyword boundary before `stream`
        if kw_pos > 0 && pdf_bytes[kw_pos - 1].is_ascii_alphanumeric() {
            pos = kw_pos + 6;
            continue;
        }
        let mut data_start = kw_pos + 6;
        if pdf_bytes.get(data_start) == Some(&b'\r')
            && pdf_bytes.get(data_start + 1) == Some(&b'\n')
        {
            data_start += 2;
        } else if pdf_bytes.get(data_start) == Some(&b'\n')
            || pdf_bytes.get(data_start) == Some(&b'\r')
        {
            data_start += 1;
        } else {
            pos = kw_pos + 6;
            continue;
        }

        let Some(end_rel) = find_subslice(&pdf_bytes[data_start..], b"endstream") else {
            break;
        };
        let mut data_end = data_start + end_rel;
        while data_end > data_start && matches!(pdf_bytes[data_end - 1], b'\n' | b'\r') {
            data_end -= 1;
        }

        let header_start = kw_pos.saturating_sub(512);
        let dict_window = &pdf_bytes[header_start..kw_pos];
        let is_flate = find_subslice(dict_window, b"FlateDecode").is_some();
        let stream_slice = &pdf_bytes[data_start..data_end];

        if is_flate {
            if total_decompressed < MAX_PDF_TOTAL_DECOMPRESSED {
                let remaining_budget = (MAX_PDF_TOTAL_DECOMPRESSED - total_decompressed)
                    .min(MAX_PDF_STREAM_DECOMPRESSED);
                let mut decoder = ZlibDecoder::new(stream_slice).take(remaining_budget as u64);
                let mut out = Vec::new();
                if decoder.read_to_end(&mut out).is_ok() && !out.is_empty() {
                    total_decompressed += out.len();
                    decoded_streams.push(out);
                }
            }
        } else if !stream_slice.is_empty() && stream_slice.len() <= MAX_PDF_STREAM_DECOMPRESSED {
            decoded_streams.push(stream_slice.to_vec());
        }

        pos = data_start + end_rel + 9;
    }

    // Pass 1: collect any ToUnicode CMap mappings across streams.
    let mut cmap: HashMap<u32, String> = HashMap::new();
    for stream in &decoded_streams {
        if find_subslice(stream, b"beginbfchar").is_some()
            || find_subslice(stream, b"beginbfrange").is_some()
        {
            parse_tounicode_cmap(&String::from_utf8_lossy(stream), &mut cmap);
        }
    }

    // Pass 2: extract text from BT ... ET content streams.
    let mut result = String::new();
    for stream in &decoded_streams {
        if find_subslice(stream, b"BT").is_some() {
            extract_text_from_content_stream(stream, &cmap, &mut result);
        }
    }

    // Fallback: if the PDF had inline uncompressed BT..ET outside streams.
    if result.trim().is_empty() && find_subslice(pdf_bytes, b"BT").is_some() {
        extract_text_from_content_stream(pdf_bytes, &cmap, &mut result);
    }

    result.trim().to_string()
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn parse_tounicode_cmap(text: &str, cmap: &mut HashMap<u32, String>) {
    let lines: Vec<&str> = text.lines().collect();
    let mut mode = 0u8; // 1 = bfchar, 2 = bfrange
    for raw in lines {
        let line = raw.trim();
        if line.contains("beginbfchar") {
            mode = 1;
            continue;
        }
        if line.contains("endbfchar") || line.contains("endbfrange") {
            mode = 0;
            continue;
        }
        if line.contains("beginbfrange") {
            mode = 2;
            continue;
        }
        let hex_tokens: Vec<&str> = extract_angle_hex_tokens(line);
        if mode == 1 && hex_tokens.len() >= 2 {
            if let (Ok(code), Some(decoded)) = (
                u32::from_str_radix(hex_tokens[0], 16),
                decode_utf16be_hex(hex_tokens[1]),
            ) {
                cmap.insert(code, decoded);
            }
        } else if mode == 2
            && hex_tokens.len() >= 3
            && let (Ok(start), Ok(end), Ok(mut dst)) = (
                u32::from_str_radix(hex_tokens[0], 16),
                u32::from_str_radix(hex_tokens[1], 16),
                u32::from_str_radix(hex_tokens[2], 16),
            )
        {
            let span = end.saturating_sub(start).min(256);
            for offset in 0..=span {
                if let Some(ch) = char::from_u32(dst) {
                    cmap.insert(start + offset, ch.to_string());
                }
                dst = dst.saturating_add(1);
            }
        }
    }
}

fn extract_angle_hex_tokens(line: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut rest = line;
    while let Some(open) = rest.find('<') {
        let after = &rest[open + 1..];
        if let Some(close) = after.find('>') {
            let inner = after[..close].trim();
            if !inner.is_empty() && inner.bytes().all(|b| b.is_ascii_hexdigit()) {
                tokens.push(inner);
            }
            rest = &after[close + 1..];
        } else {
            break;
        }
    }
    tokens
}

fn decode_utf16be_hex(hex: &str) -> Option<String> {
    let bytes = hex_to_bytes(hex);
    if bytes.is_empty() {
        return None;
    }
    if bytes.len() >= 2 && bytes.len().is_multiple_of(2) {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_be_bytes(c))
            .collect();
        return Some(String::from_utf16_lossy(&units));
    }
    Some(bytes.into_iter().map(char::from).collect())
}

fn hex_to_bytes(hex: &str) -> Vec<u8> {
    let filtered: Vec<u8> = hex.bytes().filter(|b| b.is_ascii_hexdigit()).collect();
    let mut out = Vec::with_capacity(filtered.len().div_ceil(2));
    let mut i = 0usize;
    while i < filtered.len() {
        let hi = hex_nibble(filtered[i]);
        let lo = if i + 1 < filtered.len() {
            hex_nibble(filtered[i + 1])
        } else {
            0
        };
        out.push((hi << 4) | lo);
        i += 2;
    }
    out
}

fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => 10 + (b - b'a'),
        b'A'..=b'F' => 10 + (b - b'A'),
        _ => 0,
    }
}

fn decode_pdf_bytes(bytes: &[u8], cmap: &HashMap<u32, String>) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_be_bytes(c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if !cmap.is_empty() {
        // Try 2-byte glyph codes first if even length and any match exists.
        if bytes.len() >= 2 && bytes.len().is_multiple_of(2) {
            let mut hits = 0usize;
            let mut mapped = String::new();
            for &chunk in bytes.as_chunks::<2>().0 {
                let code = u32::from(u16::from_be_bytes(chunk));
                if let Some(s) = cmap.get(&code) {
                    mapped.push_str(s);
                    hits += 1;
                }
            }
            if hits > 0 {
                return mapped;
            }
        }
        let mut hits = 0usize;
        let mut mapped = String::new();
        for &b in bytes {
            if let Some(s) = cmap.get(&u32::from(b)) {
                mapped.push_str(s);
                hits += 1;
            } else if (0x20..0x7F).contains(&b) {
                mapped.push(char::from(b));
            }
        }
        if hits > 0 {
            return mapped;
        }
    }

    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_string();
    }
    bytes
        .iter()
        .map(|&b| {
            if b >= 0x20 || matches!(b, b'\n' | b'\r' | b'\t') {
                char::from(b)
            } else {
                ' '
            }
        })
        .collect()
}

fn parse_pdf_literal_string(stream: &[u8], start: usize) -> (Vec<u8>, usize) {
    let mut out = Vec::new();
    let mut i = start + 1; // skip '('
    let mut depth = 1usize;

    while i < stream.len() && depth > 0 {
        let b = stream[i];
        if b == b'\\' {
            i += 1;
            if i >= stream.len() {
                break;
            }
            match stream[i] {
                b'n' => out.push(b'\n'),
                b'r' => out.push(b'\r'),
                b't' => out.push(b'\t'),
                b'b' => out.push(0x08),
                b'f' => out.push(0x0C),
                b'(' | b')' | b'\\' => out.push(stream[i]),
                b'\r' => {
                    if stream.get(i + 1) == Some(&b'\n') {
                        i += 1;
                    }
                }
                b'\n' => {}
                b'0'..=b'7' => {
                    let mut val = u32::from(stream[i] - b'0');
                    for _ in 0..2 {
                        if let Some(&next) = stream.get(i + 1)
                            && (b'0'..=b'7').contains(&next)
                        {
                            i += 1;
                            val = (val << 3) | u32::from(next - b'0');
                        } else {
                            break;
                        }
                    }
                    out.push((val & 0xFF) as u8);
                }
                other => out.push(other),
            }
            i += 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
            out.push(b);
        } else if b == b')' {
            depth -= 1;
            if depth > 0 {
                out.push(b);
            }
        } else {
            out.push(b);
        }
        i += 1;
    }

    (out, i)
}

fn extract_text_from_content_stream(stream: &[u8], cmap: &HashMap<u32, String>, out: &mut String) {
    let mut i = 0usize;
    let mut in_bt = false;
    let mut pending_str: Option<String> = None;
    let mut pending_array: Option<String> = None;

    while i < stream.len() {
        let b = stream[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'%' {
            while i < stream.len() && stream[i] != b'\n' && stream[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if !in_bt {
            if stream[i..].starts_with(b"BT")
                && (i == 0 || !stream[i - 1].is_ascii_alphanumeric())
                && stream
                    .get(i + 2)
                    .is_none_or(|c| c.is_ascii_whitespace() || *c == b'/')
            {
                in_bt = true;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }

        if b == b'(' {
            let (raw, next_i) = parse_pdf_literal_string(stream, i);
            pending_str = Some(decode_pdf_bytes(&raw, cmap));
            i = next_i;
            continue;
        }
        if b == b'<'
            && stream.get(i + 1) != Some(&b'<')
            && let Some(close_rel) = stream[i + 1..].iter().position(|&c| c == b'>')
        {
            let hex_str = std::str::from_utf8(&stream[i + 1..i + 1 + close_rel]).unwrap_or("");
            let raw = hex_to_bytes(hex_str);
            pending_str = Some(decode_pdf_bytes(&raw, cmap));
            i = i + 2 + close_rel;
            continue;
        }
        if b == b'[' {
            let mut arr_text = String::new();
            i += 1;
            while i < stream.len() && stream[i] != b']' {
                if stream[i] == b'(' {
                    let (raw, next_i) = parse_pdf_literal_string(stream, i);
                    arr_text.push_str(&decode_pdf_bytes(&raw, cmap));
                    i = next_i;
                } else if stream[i] == b'<' && stream.get(i + 1) != Some(&b'<') {
                    if let Some(close_rel) = stream[i + 1..].iter().position(|&c| c == b'>') {
                        let hex_str =
                            std::str::from_utf8(&stream[i + 1..i + 1 + close_rel]).unwrap_or("");
                        arr_text.push_str(&decode_pdf_bytes(&hex_to_bytes(hex_str), cmap));
                        i = i + 2 + close_rel;
                    } else {
                        i += 1;
                    }
                } else if stream[i] == b'-' || stream[i].is_ascii_digit() {
                    let num_start = i;
                    i += 1;
                    while i < stream.len() && (stream[i].is_ascii_digit() || stream[i] == b'.') {
                        i += 1;
                    }
                    if let Ok(val) = std::str::from_utf8(&stream[num_start..i])
                        .unwrap_or("")
                        .parse::<f64>()
                        && val <= -120.0
                        && !arr_text.ends_with(' ')
                    {
                        arr_text.push(' ');
                    }
                } else {
                    i += 1;
                }
            }
            if i < stream.len() && stream[i] == b']' {
                i += 1;
            }
            pending_array = Some(arr_text);
            continue;
        }

        // Parse operator token
        let tok_start = i;
        while i < stream.len()
            && !stream[i].is_ascii_whitespace()
            && !matches!(
                stream[i],
                b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'/' | b'%'
            )
        {
            i += 1;
        }
        if i == tok_start {
            i += 1;
            continue;
        }
        match &stream[tok_start..i] {
            b"ET" => {
                in_bt = false;
                pending_str = None;
                pending_array = None;
                if !out.ends_with('\n') && !out.is_empty() {
                    out.push('\n');
                }
            }
            b"Tj" | b"'" | b"\"" => {
                if let Some(s) = pending_str.take() {
                    out.push_str(&s);
                    if &stream[tok_start..i] != b"Tj" {
                        out.push('\n');
                    }
                }
            }
            b"TJ" => {
                if let Some(s) = pending_array.take() {
                    out.push_str(&s);
                }
            }
            b"T*" | b"Td" | b"TD" | b"Tm"
                if !out.ends_with('\n') && !out.ends_with(' ') && !out.is_empty() =>
            {
                out.push('\n');
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::ZlibEncoder;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn extracts_compressed_flate_pdf_and_chunks_safely() {
        let dir = tempdir().unwrap();
        let pdf_path = dir.path().join("sample.pdf");

        let content_stream =
            b"BT /F1 12 Tf (Hello Tuff PDF) Tj T* [(Out) -180 (of) -180 (Process)] TJ ET";
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(content_stream).unwrap();
        let compressed = encoder.finish().unwrap();

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ");
        pdf.extend_from_slice(compressed.len().to_string().as_bytes());
        pdf.extend_from_slice(b" >>\nstream\n");
        pdf.extend_from_slice(&compressed);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        std::fs::write(&pdf_path, pdf).unwrap();

        let extracted =
            extract_and_chunk_file(pdf_path.to_str().unwrap(), None, Some(256), Some(32)).unwrap();
        assert_eq!(extracted.mime_type, "application/pdf");
        assert_eq!(extracted.chunks.len(), 1);
        assert!(extracted.chunks[0].contains("Hello Tuff PDF"));
        assert!(extracted.chunks[0].contains("Out of Process"));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinks_and_binary_files() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("secret.txt");
        let link = dir.path().join("link.txt");
        std::fs::write(&target, "secret data").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let err = extract_and_chunk_file(link.to_str().unwrap(), None, None, None).unwrap_err();
        assert_eq!(err.code, "ERR_CONTENT_SYMLINK_REJECTED");

        let bin = dir.path().join("blob.bin");
        std::fs::write(&bin, [0u8, 1, 2, 3, 0, 255]).unwrap();
        let bin_err = extract_and_chunk_file(bin.to_str().unwrap(), None, None, None).unwrap_err();
        assert_eq!(bin_err.code, "ERR_CONTENT_UNSUPPORTED_BINARY");
    }

    #[test]
    fn utf8_chunker_handles_cjk_and_emoji_without_panicking() {
        let text = "中文测试🚀".repeat(120);
        let (chunks, truncated) = chunk_text_utf8(&text, 150, 30, 64);
        assert!(!truncated);
        assert!(chunks.len() >= 4);
        for chunk in chunks {
            assert!(!chunk.is_empty());
        }
    }
}
