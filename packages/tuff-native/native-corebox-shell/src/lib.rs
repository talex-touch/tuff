//! Standalone optional macOS AppKit `NSPanel` thin shell for Tuff CoreBox.
//!
//! Zero external crates — pure Rust `std` + macOS `AppKit`/`CoreGraphics`/`Foundation`.

pub mod json;
pub mod panel;
pub mod protocol;

use std::fs::File;
use std::io::Read;
use std::os::unix::io::FromRawFd;
use std::path::PathBuf;

pub const DEFAULT_SEARCH_LIMIT: usize = 50;
const MAX_TOKEN_READ_BYTES: u64 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenSource {
    Fd(i32),
    Env(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliConfig {
    pub socket_path: Option<PathBuf>,
    pub token_source: Option<TokenSource>,
    pub probe_only: bool,
    pub query: Option<String>,
    pub limit: usize,
    pub start_hidden: bool,
    pub show_help: bool,
    pub show_version: bool,
}

impl Default for CliConfig {
    fn default() -> Self {
        Self {
            socket_path: None,
            token_source: None,
            probe_only: false,
            query: None,
            limit: DEFAULT_SEARCH_LIMIT,
            start_hidden: false,
            show_help: false,
            show_version: false,
        }
    }
}

pub fn parse_cli_args<I, S>(args: I) -> Result<CliConfig, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut cfg = CliConfig::default();
    let mut iter = args.into_iter();
    // Skip argv[0].
    let _ = iter.next();

    while let Some(raw) = iter.next() {
        let arg = raw.as_ref();
        match arg {
            "--help" | "-h" => cfg.show_help = true,
            "--version" | "-V" => cfg.show_version = true,
            "--probe-only" => cfg.probe_only = true,
            "--start-hidden" => cfg.start_hidden = true,
            "--socket" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--socket requires a path argument".to_string())?;
                cfg.socket_path = Some(PathBuf::from(val.as_ref()));
            }
            "--token-fd" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--token-fd requires a file descriptor integer".to_string())?;
                let fd: i32 = val
                    .as_ref()
                    .parse()
                    .map_err(|_| format!("invalid --token-fd integer: {}", val.as_ref()))?;
                if fd < 0 {
                    return Err("--token-fd must be non-negative".to_string());
                }
                cfg.token_source = Some(TokenSource::Fd(fd));
            }
            "--token-env" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--token-env requires an environment variable name".to_string())?;
                let name = val.as_ref().trim();
                if name.is_empty() {
                    return Err("--token-env requires a non-empty variable name".to_string());
                }
                cfg.token_source = Some(TokenSource::Env(name.to_string()));
            }
            "--token" => {
                return Err(
                    "passing bearer token via --token argv is forbidden; use --token-fd or --token-env"
                        .to_string(),
                );
            }
            "--query" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--query requires a string argument".to_string())?;
                cfg.query = Some(val.as_ref().to_string());
            }
            "--limit" => {
                let val = iter
                    .next()
                    .ok_or_else(|| "--limit requires an integer argument".to_string())?;
                let parsed: usize = val
                    .as_ref()
                    .parse()
                    .map_err(|_| format!("invalid --limit integer: {}", val.as_ref()))?;
                cfg.limit = parsed.clamp(1, 200);
            }
            other => {
                return Err(format!("unknown argument: {other}"));
            }
        }
    }

    if !cfg.show_help && !cfg.show_version && !cfg.probe_only {
        if cfg.socket_path.is_none() {
            return Err("--socket <path> is required unless --probe-only is set".to_string());
        }
        if cfg.token_source.is_none() {
            return Err(
                "--token-fd <fd> or --token-env <env> is required unless --probe-only is set"
                    .to_string(),
            );
        }
    }

    if cfg.probe_only && cfg.socket_path.is_some() && cfg.token_source.is_none() {
        return Err(
            "--token-fd <fd> or --token-env <env> is required when --socket is passed with --probe-only"
                .to_string(),
        );
    }

    Ok(cfg)
}

/// Reads the session bearer token from either an inherited Unix file descriptor or an
/// environment variable (immediately scrubbing the env var before spawning any threads).
pub fn read_token(source: &TokenSource) -> Result<String, String> {
    let raw = match source {
        TokenSource::Fd(fd) => {
            let file = unsafe { File::from_raw_fd(*fd) };
            let mut limited = file.take(MAX_TOKEN_READ_BYTES);
            let mut buf = String::new();
            limited
                .read_to_string(&mut buf)
                .map_err(|e| format!("failed to read token from fd {fd}: {e}"))?;
            buf
        }
        TokenSource::Env(name) => {
            let val = std::env::var(name)
                .map_err(|_| format!("token environment variable `{name}` is not set"))?;
            // Called on the single startup thread before any worker threads are spawned.
            unsafe {
                std::env::remove_var(name);
            }
            val
        }
    };
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Err("bearer token is empty".to_string());
    }
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::io::IntoRawFd;

    #[test]
    fn parses_probe_only_and_rejects_plaintext_argv_token() {
        let probe = parse_cli_args(["tuff-native-corebox-shell", "--probe-only"]).unwrap();
        assert!(probe.probe_only);
        assert!(probe.socket_path.is_none());

        let err = parse_cli_args([
            "tuff-native-corebox-shell",
            "--socket",
            "/tmp/a.sock",
            "--token",
            "secret",
        ])
        .unwrap_err();
        assert!(err.contains("forbidden"));

        let ok = parse_cli_args([
            "tuff-native-corebox-shell",
            "--socket",
            "/tmp/a.sock",
            "--token-fd",
            "3",
            "--start-hidden",
            "--limit",
            "25",
        ])
        .unwrap();
        assert_eq!(ok.socket_path, Some(PathBuf::from("/tmp/a.sock")));
        assert_eq!(ok.token_source, Some(TokenSource::Fd(3)));
        assert!(ok.start_hidden);
        assert_eq!(ok.limit, 25);
    }

    #[test]
    fn reads_token_from_fd_and_scrubs_token_env() {
        // 1. --token-fd via a real OS file descriptor.
        let path = PathBuf::from(format!("/tmp/tuff-token-fd-test-{}.txt", std::process::id()));
        {
            let mut f = File::create(&path).unwrap();
            writeln!(f, "deadbeef0123456789abcdef01234567").unwrap();
        }
        let read_file = File::open(&path).unwrap();
        let raw_fd = read_file.into_raw_fd();
        let tok_from_fd = read_token(&TokenSource::Fd(raw_fd)).unwrap();
        assert_eq!(tok_from_fd, "deadbeef0123456789abcdef01234567");
        let _ = std::fs::remove_file(&path);

        // 2. --token-env reads and scrubs the variable.
        let env_key = format!("TUFF_TEST_NATIVE_SHELL_TOKEN_{}", std::process::id());
        unsafe {
            std::env::set_var(&env_key, "  cafebabe9876543210fedcba98765432  \n");
        }
        let tok_from_env = read_token(&TokenSource::Env(env_key.clone())).unwrap();
        assert_eq!(tok_from_env, "cafebabe9876543210fedcba98765432");
        assert!(
            std::env::var(&env_key).is_err(),
            "token env variable must be scrubbed immediately after reading"
        );
    }
}
