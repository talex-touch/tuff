mod content_parser;
mod daemon;
mod embedding_supervisor;
mod engine;
mod protocol;
mod transport;
mod watchdog;

use std::env;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::json;

use daemon::{DaemonConfig, run_search_daemon};
use protocol::{DEFAULT_MAX_FRAME_BYTES, PROTOCOL_VERSION};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let Some(subcommand) = args.first().map(String::as_str) else {
        print_usage();
        return ExitCode::from(2);
    };

    match subcommand {
        "search-daemon" => run_search_daemon_cli(&args[1..]),
        "version" | "--version" | "-V" => {
            println!("tuff-helper {VERSION}");
            ExitCode::SUCCESS
        }
        "capabilities" => {
            let caps = json!({
                "name": "tuff-helper",
                "version": VERSION,
                "protocolVersion": PROTOCOL_VERSION,
                "platform": env::consts::OS,
                "arch": env::consts::ARCH,
                "subcommands": {
                    "search-daemon": "ready",
                    "ocr": "planned",
                    "translate": "planned",
                    "update": "planned",
                    "browser-bridge": "planned"
                }
            });
            println!("{caps}");
            ExitCode::SUCCESS
        }
        "ocr" | "translate" | "update" | "browser-bridge" => {
            let payload = json!({
                "ok": false,
                "code": "ERR_SUBCOMMAND_NOT_YET_CONSOLIDATED",
                "subcommand": subcommand,
                "message": format!("subcommand `{subcommand}` is reserved for Phase 3 helper consolidation; use its standalone binary until migrated"),
            });
            eprintln!("{payload}");
            ExitCode::from(3)
        }
        "--help" | "-h" | "help" => {
            print_usage();
            ExitCode::SUCCESS
        }
        other => {
            eprintln!("tuff-helper: unknown subcommand `{other}`");
            print_usage();
            ExitCode::from(2)
        }
    }
}

fn run_search_daemon_cli(args: &[String]) -> ExitCode {
    let mut socket_path: Option<String> = None;
    let mut parent_pid: Option<u32> = None;
    let mut data_dir: Option<PathBuf> = None;
    let mut watchdog_ms: u64 = 500;
    let mut watch_stdin = false;
    let mut max_frame_bytes = DEFAULT_MAX_FRAME_BYTES;

    let mut i = 0usize;
    while i < args.len() {
        match args[i].as_str() {
            "--socket" => {
                i += 1;
                socket_path = args.get(i).cloned();
            }
            "--parent-pid" => {
                i += 1;
                match args.get(i).and_then(|v| v.parse::<u32>().ok()) {
                    Some(pid) => parent_pid = Some(pid),
                    None => {
                        eprintln!("tuff-helper search-daemon: invalid --parent-pid value");
                        return ExitCode::from(2);
                    }
                }
            }
            "--data-dir" => {
                i += 1;
                data_dir = args.get(i).map(PathBuf::from);
            }
            "--watchdog-ms" => {
                i += 1;
                match args.get(i).and_then(|v| v.parse::<u64>().ok()) {
                    Some(ms) => watchdog_ms = ms.clamp(25, 10_000),
                    None => {
                        eprintln!("tuff-helper search-daemon: invalid --watchdog-ms value");
                        return ExitCode::from(2);
                    }
                }
            }
            "--watch-stdin" => {
                watch_stdin = true;
            }
            "--max-frame-bytes" => {
                i += 1;
                match args.get(i).and_then(|v| v.parse::<usize>().ok()) {
                    Some(n) if (4096..=64 * 1024 * 1024).contains(&n) => max_frame_bytes = n,
                    _ => {
                        eprintln!("tuff-helper search-daemon: invalid --max-frame-bytes value");
                        return ExitCode::from(2);
                    }
                }
            }
            unknown => {
                eprintln!("tuff-helper search-daemon: unknown argument `{unknown}`");
                return ExitCode::from(2);
            }
        }
        i += 1;
    }

    let Some(socket_path) = socket_path.filter(|s| !s.is_empty()) else {
        eprintln!("tuff-helper search-daemon: --socket <path> is required");
        return ExitCode::from(2);
    };

    let data_dir = data_dir.unwrap_or_else(env::temp_dir);
    let config = DaemonConfig {
        socket_path,
        parent_pid,
        data_dir,
        watchdog_interval: Duration::from_millis(watchdog_ms),
        watch_stdin,
        max_frame_bytes,
    };

    match run_search_daemon(config) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("tuff-helper search-daemon fatal error: {err}");
            ExitCode::FAILURE
        }
    }
}

fn print_usage() {
    eprintln!(
        "Usage: tuff-helper <subcommand> [options]\n\
         \n\
         Subcommands:\n\
           search-daemon --socket <path> --parent-pid <pid> --data-dir <dir> [--watchdog-ms <ms>] [--watch-stdin]\n\
           version\n\
           capabilities\n\
           ocr | translate | update | browser-bridge  (reserved for Phase 3 consolidation)"
    );
}
