use std::collections::BTreeMap;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const LINUX_OCR_ENGINE: &str = "tesseract";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const LINUX_OCR_REASON_TESSERACT_MISSING: &str = "LINUX_OCR_TESSERACT_MISSING";
pub const LINUX_OCR_REASON_TESSDATA_MISSING: &str = "LINUX_OCR_TESSDATA_MISSING";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const LINUX_OCR_REASON_PROBE_FAILED: &str = "LINUX_OCR_PROBE_FAILED";
pub const LINUX_OCR_RECOVERY_HINT: &str = "Install Tesseract OCR: sudo apt install tesseract-ocr tesseract-ocr-chi-sim (Ubuntu/Debian) or sudo dnf install tesseract tesseract-langpack-chi_sim (Fedora)";

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedTsvBlock {
    pub text: String,
    pub confidence: Option<f64>,
    pub bounding_box: [f64; 4],
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedTsvResult {
    pub text: String,
    pub confidence: Option<f64>,
    pub blocks: Option<Vec<ParsedTsvBlock>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinuxTesseractProbe {
    pub supported: bool,
    pub binary: String,
    pub available_languages: Vec<String>,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
    pub recovery: Option<String>,
}

fn is_valid_tesseract_lang_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 32
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub fn parse_tesseract_list_langs(output: &str) -> Vec<String> {
    let mut langs = Vec::new();
    for raw_line in output.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Skip header lines such as:
        // `List of available languages in "/usr/share/tesseract-ocr/5/tessdata/" (3):`
        if trimmed.starts_with("List of available languages") || trimmed.ends_with(':') {
            continue;
        }
        if is_valid_tesseract_lang_token(trimmed) && !langs.iter().any(|item| item == trimmed) {
            langs.push(trimmed.to_string());
        }
    }
    langs
}

pub fn usable_recognition_languages(available_langs: &[String]) -> Vec<String> {
    available_langs
        .iter()
        .filter(|lang| lang.as_str() != "osd")
        .cloned()
        .collect()
}

fn map_single_language_token(raw: &str) -> Option<&'static str> {
    let normalized = raw.trim().to_ascii_lowercase().replace('_', "-");
    if normalized.is_empty() {
        return None;
    }

    match normalized.as_str() {
        "zh-hans" | "zh-cn" | "zh-sg" | "zh" | "chi-sim" => Some("chi_sim"),
        "zh-hant" | "zh-tw" | "zh-hk" | "zh-mo" | "chi-tra" => Some("chi_tra"),
        "en" | "en-us" | "en-gb" | "en-au" | "en-ca" | "eng" => Some("eng"),
        "ja" | "ja-jp" | "jpn" => Some("jpn"),
        "ko" | "ko-kr" | "kor" => Some("kor"),
        "fr" | "fr-fr" | "fr-ca" | "fra" => Some("fra"),
        "de" | "de-de" | "de-at" | "de-ch" | "deu" => Some("deu"),
        "es" | "es-es" | "es-mx" | "spa" => Some("spa"),
        "ru" | "ru-ru" | "rus" => Some("rus"),
        "pt" | "pt-br" | "pt-pt" | "por" => Some("por"),
        "it" | "it-it" | "ita" => Some("ita"),
        "ar" | "ar-sa" | "ara" => Some("ara"),
        _ => {
            if normalized.starts_with("zh-hans-") || normalized.starts_with("zh-cn-") {
                Some("chi_sim")
            } else if normalized.starts_with("zh-hant-")
                || normalized.starts_with("zh-tw-")
                || normalized.starts_with("zh-hk-")
            {
                Some("chi_tra")
            } else if normalized.starts_with("en-") {
                Some("eng")
            } else if normalized.starts_with("ja-") {
                Some("jpn")
            } else if normalized.starts_with("ko-") {
                Some("kor")
            } else if normalized.starts_with("fr-") {
                Some("fra")
            } else if normalized.starts_with("de-") {
                Some("deu")
            } else if normalized.starts_with("es-") {
                Some("spa")
            } else if normalized.starts_with("ru-") {
                Some("rus")
            } else if normalized.starts_with("pt-") {
                Some("por")
            } else if normalized.starts_with("it-") {
                Some("ita")
            } else if normalized.starts_with("ar-") {
                Some("ara")
            } else {
                None
            }
        }
    }
}

pub fn map_language_hint_to_tesseract(
    language_hint: Option<&str>,
    available_langs: &[String],
) -> String {
    let usable = usable_recognition_languages(available_langs);
    let mut mapped = Vec::new();

    if let Some(hint) = language_hint {
        for raw_part in hint.split([',', '+', ';', ' ']) {
            let trimmed = raw_part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let candidate = if let Some(known) = map_single_language_token(trimmed) {
                known.to_string()
            } else if is_valid_tesseract_lang_token(trimmed) {
                trimmed.to_string()
            } else {
                continue;
            };
            if !mapped.iter().any(|item| item == &candidate) {
                mapped.push(candidate);
            }
        }
    }

    if !usable.is_empty() {
        let matched: Vec<String> = mapped
            .into_iter()
            .filter(|lang| usable.iter().any(|avail| avail == lang))
            .collect();
        if !matched.is_empty() {
            return matched.join("+");
        }
        if usable.iter().any(|lang| lang == "eng") {
            return "eng".to_string();
        }
        return usable[0].clone();
    }

    if !mapped.is_empty() {
        return mapped.join("+");
    }

    "eng".to_string()
}

pub fn build_tesseract_args(input_path: &str, language: Option<&str>) -> Vec<String> {
    let mut args = vec![input_path.to_string(), "stdout".to_string()];
    if let Some(lang) = language.map(str::trim).filter(|value| !value.is_empty()) {
        args.push("-l".to_string());
        args.push(lang.to_string());
    }
    args.push("--psm".to_string());
    args.push("3".to_string());
    args.push("tsv".to_string());
    args
}

pub fn resolve_tesseract_binary(
    env_override: Option<&str>,
) -> Result<String, (&'static str, String)> {
    let Some(raw) = env_override
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok("tesseract".to_string());
    };
    if raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err((
            "ERR_OCR_INVALID_REQUEST",
            "TUFF_TESSERACT_PATH contains invalid control characters".to_string(),
        ));
    }
    if raw != "tesseract" && !raw.starts_with('/') {
        return Err((
            "ERR_OCR_INVALID_REQUEST",
            "TUFF_TESSERACT_PATH must be 'tesseract' or an absolute path".to_string(),
        ));
    }
    Ok(raw.to_string())
}

fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3000..=0x303F
            | 0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
    )
}

pub fn join_line_words(words: &[String]) -> String {
    let mut out = String::new();
    for word in words {
        if word.is_empty() {
            continue;
        }
        if !out.is_empty() {
            let prev_cjk = out.chars().last().is_some_and(is_cjk_char);
            let next_cjk = word.chars().next().is_some_and(is_cjk_char);
            if !(prev_cjk && next_cjk) {
                out.push(' ');
            }
        }
        out.push_str(word);
    }
    out
}

#[derive(Default)]
struct LineAccumulator {
    words: Vec<String>,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    has_box: bool,
    conf_sum: f64,
    conf_count: usize,
}

pub fn parse_tesseract_tsv(
    tsv: &str,
    include_layout: bool,
    max_blocks: usize,
) -> Result<ParsedTsvResult, (&'static str, String)> {
    let mut lines_by_key: BTreeMap<(i32, i32, i32, i32), LineAccumulator> = BTreeMap::new();

    for (line_idx, raw_line) in tsv.lines().enumerate() {
        if raw_line.trim().is_empty() {
            continue;
        }
        if line_idx == 0 && raw_line.starts_with("level\t") {
            continue;
        }

        let cols: Vec<&str> = raw_line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }

        let Ok(level) = cols[0].trim().parse::<i32>() else {
            continue;
        };
        if level != 5 {
            continue;
        }

        let word_text = cols[11..].join("\t");
        let trimmed_word = word_text.trim();
        if trimmed_word.is_empty() {
            continue;
        }

        let page_num = cols[1].trim().parse::<i32>().unwrap_or(0);
        let block_num = cols[2].trim().parse::<i32>().unwrap_or(0);
        let par_num = cols[3].trim().parse::<i32>().unwrap_or(0);
        let line_num = cols[4].trim().parse::<i32>().unwrap_or(0);
        let left = cols[6].trim().parse::<f64>().unwrap_or(0.0);
        let top = cols[7].trim().parse::<f64>().unwrap_or(0.0);
        let width = cols[8].trim().parse::<f64>().unwrap_or(0.0).max(0.0);
        let height = cols[9].trim().parse::<f64>().unwrap_or(0.0).max(0.0);
        let conf = cols[10].trim().parse::<f64>().ok();

        let acc = lines_by_key
            .entry((page_num, block_num, par_num, line_num))
            .or_default();
        acc.words.push(trimmed_word.to_string());

        let right = left + width;
        let bottom = top + height;
        if !acc.has_box {
            acc.min_x = left;
            acc.min_y = top;
            acc.max_x = right;
            acc.max_y = bottom;
            acc.has_box = true;
        } else {
            acc.min_x = acc.min_x.min(left);
            acc.min_y = acc.min_y.min(top);
            acc.max_x = acc.max_x.max(right);
            acc.max_y = acc.max_y.max(bottom);
        }

        if let Some(c) = conf.filter(|v| v.is_finite() && *v >= 0.0) {
            acc.conf_sum += (c / 100.0).clamp(0.0, 1.0);
            acc.conf_count += 1;
        }
    }

    let mut text_lines = Vec::new();
    let mut blocks = Vec::new();
    let mut total_conf_sum = 0.0;
    let mut total_conf_count = 0usize;

    for acc in lines_by_key.into_values() {
        let line_text = join_line_words(&acc.words);
        if line_text.is_empty() {
            continue;
        }
        let line_conf = if acc.conf_count > 0 {
            Some(acc.conf_sum / acc.conf_count as f64)
        } else {
            None
        };
        total_conf_sum += acc.conf_sum;
        total_conf_count += acc.conf_count;
        text_lines.push(line_text.clone());

        if include_layout && (max_blocks == 0 || blocks.len() < max_blocks) {
            blocks.push(ParsedTsvBlock {
                text: line_text,
                confidence: line_conf,
                bounding_box: [
                    acc.min_x,
                    acc.min_y,
                    (acc.max_x - acc.min_x).max(0.0),
                    (acc.max_y - acc.min_y).max(0.0),
                ],
            });
        }
    }

    if text_lines.is_empty() {
        return Err((
            "ERR_OCR_RECOGNIZE_FAILED",
            "Linux Tesseract OCR recognized no text in the image".to_string(),
        ));
    }

    let confidence = if total_conf_count > 0 {
        Some(total_conf_sum / total_conf_count as f64)
    } else {
        None
    };

    Ok(ParsedTsvResult {
        text: text_lines.join("\n"),
        confidence,
        blocks: if include_layout && !blocks.is_empty() {
            Some(blocks)
        } else {
            None
        },
    })
}

pub fn build_probe_from_list_langs(
    binary: String,
    exit_ok: bool,
    combined_output: &str,
) -> LinuxTesseractProbe {
    if !exit_ok {
        return LinuxTesseractProbe {
            supported: false,
            binary,
            available_languages: Vec::new(),
            reason: Some("tesseract-list-langs-failed".to_string()),
            reason_code: Some(LINUX_OCR_REASON_TESSDATA_MISSING.to_string()),
            recovery: Some(LINUX_OCR_RECOVERY_HINT.to_string()),
        };
    }

    let available_languages = parse_tesseract_list_langs(combined_output);
    let usable = usable_recognition_languages(&available_languages);
    if usable.is_empty() {
        return LinuxTesseractProbe {
            supported: false,
            binary,
            available_languages,
            reason: Some("tesseract-no-languages".to_string()),
            reason_code: Some(LINUX_OCR_REASON_TESSDATA_MISSING.to_string()),
            recovery: Some(LINUX_OCR_RECOVERY_HINT.to_string()),
        };
    }

    LinuxTesseractProbe {
        supported: true,
        binary,
        available_languages,
        reason: None,
        reason_code: None,
        recovery: None,
    }
}

#[cfg(target_os = "linux")]
pub mod runtime {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Instant, SystemTime, UNIX_EPOCH};

    static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

    struct TempImageFile {
        path: PathBuf,
    }

    impl TempImageFile {
        fn create(bytes: &[u8]) -> Result<Self, (&'static str, String)> {
            let unique_nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
            let file_name = format!(
                "tuff-native-ocr-{}-{}-{}.img",
                std::process::id(),
                unique_nanos,
                seq
            );
            let path = std::env::temp_dir().join(file_name);

            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .map_err(|err| {
                    (
                        "ERR_OCR_FILE_READ_FAILED",
                        format!("Failed to stage temporary OCR image: {err}"),
                    )
                })?;
            file.write_all(bytes).map_err(|err| {
                let _ = fs::remove_file(&path);
                (
                    "ERR_OCR_FILE_READ_FAILED",
                    format!("Failed to write temporary OCR image: {err}"),
                )
            })?;
            file.flush().map_err(|err| {
                let _ = fs::remove_file(&path);
                (
                    "ERR_OCR_FILE_READ_FAILED",
                    format!("Failed to flush temporary OCR image: {err}"),
                )
            })?;
            Ok(Self { path })
        }
    }

    impl Drop for TempImageFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }

    fn attach_pdeathsig(cmd: &mut Command) {
        // Ensure tesseract cannot survive as an orphan if the parent kills tuff-native-ocr on timeout/abort.
        unsafe {
            cmd.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                Ok(())
            });
        }
    }

    pub fn probe_tesseract_support() -> LinuxTesseractProbe {
        let env_override = std::env::var("TUFF_TESSERACT_PATH").ok();
        let binary = match resolve_tesseract_binary(env_override.as_deref()) {
            Ok(bin) => bin,
            Err((_, message)) => {
                return LinuxTesseractProbe {
                    supported: false,
                    binary: "tesseract".to_string(),
                    available_languages: Vec::new(),
                    reason: Some(message),
                    reason_code: Some(LINUX_OCR_REASON_PROBE_FAILED.to_string()),
                    recovery: Some(LINUX_OCR_RECOVERY_HINT.to_string()),
                };
            }
        };

        let mut cmd = Command::new(&binary);
        cmd.arg("--list-langs")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        attach_pdeathsig(&mut cmd);

        let output = match cmd.output() {
            Ok(out) => out,
            Err(err) => {
                let reason = match err.kind() {
                    std::io::ErrorKind::NotFound => "tesseract-not-installed".to_string(),
                    std::io::ErrorKind::PermissionDenied => "tesseract-not-executable".to_string(),
                    _ => format!("tesseract-probe-failed: {err}"),
                };
                return LinuxTesseractProbe {
                    supported: false,
                    binary,
                    available_languages: Vec::new(),
                    reason: Some(reason),
                    reason_code: Some(LINUX_OCR_REASON_TESSERACT_MISSING.to_string()),
                    recovery: Some(LINUX_OCR_RECOVERY_HINT.to_string()),
                };
            }
        };

        let mut combined = String::from_utf8_lossy(&output.stdout).into_owned();
        if !output.stderr.is_empty() {
            combined.push('\n');
            combined.push_str(&String::from_utf8_lossy(&output.stderr));
        }

        build_probe_from_list_langs(binary, output.status.success(), &combined)
    }

    pub struct LinuxOcrExecutionOutput {
        pub parsed: ParsedTsvResult,
        pub language: String,
        pub duration_ms: u64,
    }

    pub type LinuxOcrError = (&'static str, String, Option<String>, Option<String>);

    pub fn execute_tesseract_ocr(
        image_bytes: &[u8],
        language_hint: Option<&str>,
        include_layout: bool,
        max_blocks: usize,
    ) -> Result<LinuxOcrExecutionOutput, LinuxOcrError> {
        let probe = probe_tesseract_support();
        if !probe.supported {
            let reason = probe
                .reason
                .unwrap_or_else(|| "tesseract-not-installed".to_string());
            let recovery = probe
                .recovery
                .unwrap_or_else(|| LINUX_OCR_RECOVERY_HINT.to_string());
            return Err((
                "ERR_OCR_ENGINE_UNAVAILABLE",
                format!("Native OCR unavailable on linux: {reason} ({recovery})"),
                probe.reason_code,
                Some(recovery),
            ));
        }

        let staged =
            TempImageFile::create(image_bytes).map_err(|(code, msg)| (code, msg, None, None))?;
        let resolved_lang =
            map_language_hint_to_tesseract(language_hint, &probe.available_languages);
        let input_path = staged.path.to_string_lossy().into_owned();
        let args = build_tesseract_args(&input_path, Some(&resolved_lang));

        let started_at = Instant::now();
        let mut cmd = Command::new(&probe.binary);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        attach_pdeathsig(&mut cmd);

        let output = cmd.output().map_err(|err| {
            (
                "ERR_OCR_ENGINE_UNAVAILABLE",
                format!("Native OCR unavailable on linux: failed to invoke tesseract ({err})"),
                Some(LINUX_OCR_REASON_TESSERACT_MISSING.to_string()),
                Some(LINUX_OCR_RECOVERY_HINT.to_string()),
            )
        })?;
        let duration_ms = started_at.elapsed().as_millis() as u64;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let lower = stderr.to_ascii_lowercase();
            let code = if lower.contains("pixread")
                || lower.contains("failed to read")
                || lower.contains("cannot read")
                || lower.contains("unsupported image")
                || lower.contains("error in pix")
            {
                "ERR_OCR_DECODE_FAILED"
            } else {
                "ERR_OCR_RECOGNIZE_FAILED"
            };
            let message = if stderr.is_empty() {
                format!("Linux Tesseract OCR exited with status {}", output.status)
            } else {
                format!("Linux Tesseract OCR failed: {stderr}")
            };
            return Err((code, message, None, None));
        }

        let tsv = String::from_utf8_lossy(&output.stdout);
        let parsed = parse_tesseract_tsv(&tsv, include_layout, max_blocks)
            .map_err(|(code, msg)| (code, msg, None, None))?;

        Ok(LinuxOcrExecutionOutput {
            parsed,
            language: resolved_lang,
            duration_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tesseract_list_langs_output() {
        let output = "\
List of available languages in \"/usr/share/tesseract-ocr/5/tessdata/\" (4):
chi_sim
eng
jpn
osd
";
        let langs = parse_tesseract_list_langs(output);
        assert_eq!(langs, vec!["chi_sim", "eng", "jpn", "osd"]);
        assert_eq!(
            usable_recognition_languages(&langs),
            vec!["chi_sim", "eng", "jpn"]
        );
    }

    #[test]
    fn maps_bcp47_and_multi_language_hints_safely() {
        let avail = vec!["chi_sim".to_string(), "eng".to_string(), "osd".to_string()];
        assert_eq!(
            map_language_hint_to_tesseract(Some("zh-Hans"), &avail),
            "chi_sim"
        );
        assert_eq!(
            map_language_hint_to_tesseract(Some("zh-CN"), &avail),
            "chi_sim"
        );
        assert_eq!(map_language_hint_to_tesseract(Some("en-US"), &avail), "eng");
        assert_eq!(
            map_language_hint_to_tesseract(Some("zh-Hans,en"), &avail),
            "chi_sim+eng"
        );
        // Unavailable language falls back cleanly to installed eng.
        assert_eq!(map_language_hint_to_tesseract(Some("ja-JP"), &avail), "eng");
        // Shell/flag injection attempts are dropped and fall back safely.
        assert_eq!(
            map_language_hint_to_tesseract(Some("eng;rm -rf /"), &avail),
            "eng"
        );
        assert_eq!(
            map_language_hint_to_tesseract(Some("--config=foo"), &avail),
            "eng"
        );
        // Without available list, maps known BCP-47 hints directly.
        assert_eq!(
            map_language_hint_to_tesseract(Some("zh-TW"), &[]),
            "chi_tra"
        );
        assert_eq!(map_language_hint_to_tesseract(None, &[]), "eng");
    }

    #[test]
    fn parses_tesseract_tsv_lines_confidence_and_bounding_boxes() {
        let tsv = concat!(
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n",
            "1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t\n",
            "4\t1\t1\t1\t1\t0\t10\t20\t200\t30\t-1\t\n",
            "5\t1\t1\t1\t1\t1\t10\t20\t80\t30\t96.0\tHello\n",
            "5\t1\t1\t1\t1\t2\t100\t22\t110\t28\t92.0\tWorld\n",
            "5\t1\t1\t1\t2\t1\t12\t60\t40\t32\t88.0\t你\n",
            "5\t1\t1\t1\t2\t2\t54\t60\t42\t32\t90.0\t好\n",
        );

        let result = parse_tesseract_tsv(tsv, true, 120).expect("parsed tsv");
        assert_eq!(result.text, "Hello World\n你好");
        let conf = result.confidence.expect("overall confidence");
        assert!((conf - 0.915).abs() < 1e-6);

        let blocks = result.blocks.expect("blocks");
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].text, "Hello World");
        assert_eq!(blocks[0].bounding_box, [10.0, 20.0, 200.0, 30.0]);
        assert!((blocks[0].confidence.unwrap() - 0.94).abs() < 1e-6);

        assert_eq!(blocks[1].text, "你好");
        assert_eq!(blocks[1].bounding_box, [12.0, 60.0, 84.0, 32.0]);
        assert!((blocks[1].confidence.unwrap() - 0.89).abs() < 1e-6);

        // Respects include_layout = false and max_blocks cap.
        let no_layout = parse_tesseract_tsv(tsv, false, 120).expect("no layout");
        assert!(no_layout.blocks.is_none());

        let capped = parse_tesseract_tsv(tsv, true, 1).expect("capped");
        assert_eq!(capped.blocks.unwrap().len(), 1);
    }

    #[test]
    fn fails_closed_on_empty_tsv_or_missing_tessdata_probe() {
        let empty_tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\t\n";
        let err = parse_tesseract_tsv(empty_tsv, true, 120).unwrap_err();
        assert_eq!(err.0, "ERR_OCR_RECOGNIZE_FAILED");
        assert!(err.1.contains("Linux Tesseract OCR"));

        let osd_only = build_probe_from_list_langs(
            "tesseract".to_string(),
            true,
            "List of available languages (1):\nosd\n",
        );
        assert!(!osd_only.supported);
        assert_eq!(
            osd_only.reason_code.as_deref(),
            Some(LINUX_OCR_REASON_TESSDATA_MISSING)
        );
        assert!(
            osd_only
                .recovery
                .as_deref()
                .unwrap()
                .contains("tesseract-ocr")
        );
        assert_eq!(LINUX_OCR_ENGINE, "tesseract");
        assert_eq!(
            LINUX_OCR_REASON_TESSERACT_MISSING,
            "LINUX_OCR_TESSERACT_MISSING"
        );
        assert_eq!(LINUX_OCR_REASON_PROBE_FAILED, "LINUX_OCR_PROBE_FAILED");
    }

    #[test]
    fn validates_tesseract_binary_override_and_argv() {
        assert_eq!(resolve_tesseract_binary(None).unwrap(), "tesseract");
        assert_eq!(
            resolve_tesseract_binary(Some("/usr/bin/tesseract")).unwrap(),
            "/usr/bin/tesseract"
        );
        assert!(resolve_tesseract_binary(Some("./relative-bin")).is_err());
        assert!(resolve_tesseract_binary(Some("/usr/bin/tesseract\nmalicious")).is_err());

        let args = build_tesseract_args("/tmp/sample.png", Some("chi_sim+eng"));
        assert_eq!(
            args,
            vec![
                "/tmp/sample.png",
                "stdout",
                "-l",
                "chi_sim+eng",
                "--psm",
                "3",
                "tsv"
            ]
        );
    }
}
