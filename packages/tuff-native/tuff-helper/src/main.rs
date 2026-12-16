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

use serde_json::{Map, Value, json};

use daemon::{DaemonConfig, run_search_daemon};
use protocol::{DEFAULT_MAX_FRAME_BYTES, PROTOCOL_VERSION};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const CONSOLIDATION_CONTRACT_VERSION: u32 = 1;
const MACOS_BUNDLE_HELPER_RELATIVE_PATH: &str = "Contents/Helpers/tuff-helper";
const EXIT_CODE_USAGE: u8 = 2;
const EXIT_CODE_UNCONSOLIDATED_SUBCOMMAND: u8 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubcommandStatus {
    Ready,
    Planned,
}

impl SubcommandStatus {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Planned => "planned",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SubcommandSpec {
    name: &'static str,
    status: SubcommandStatus,
    transport: &'static str,
    standalone_fallback: Option<&'static str>,
    summary: &'static str,
}

/// Declarative subcommand dispatch registry for single-binary macOS helper consolidation
/// (`Contents/Helpers/tuff-helper`).
const SUBCOMMAND_REGISTRY: &[SubcommandSpec] = &[
    SubcommandSpec {
        name: "search-daemon",
        status: SubcommandStatus::Ready,
        transport: "uds-or-named-pipe-framed-json",
        standalone_fallback: None,
        summary: "Long-lived search, file index, catalog, content, vector, and embedding daemon",
    },
    SubcommandSpec {
        name: "ocr",
        status: SubcommandStatus::Planned,
        transport: "stdio-json",
        standalone_fallback: Some("tuff-native-ocr"),
        summary: "Native OCR extraction subcommand (Phase 3 consolidation target)",
    },
    SubcommandSpec {
        name: "translate",
        status: SubcommandStatus::Planned,
        transport: "stdio-json",
        standalone_fallback: Some("tuff-translate-helper"),
        summary: "Local translation helper subcommand (Phase 3 consolidation target)",
    },
    SubcommandSpec {
        name: "update",
        status: SubcommandStatus::Planned,
        transport: "cli-oneshot",
        standalone_fallback: Some("tuff-updater-helper"),
        summary: "Signed bundle update helper subcommand (Phase 3 consolidation target)",
    },
    SubcommandSpec {
        name: "browser-bridge",
        status: SubcommandStatus::Planned,
        transport: "native-messaging-stdio",
        standalone_fallback: Some("tuff-browser-bridge"),
        summary: "Browser extension native-messaging bridge (Phase 3 consolidation target)",
    },
];

fn lookup_subcommand(name: &str) -> Option<&'static SubcommandSpec> {
    SUBCOMMAND_REGISTRY.iter().find(|spec| spec.name == name)
}

#[derive(Debug, PartialEq, Eq)]
enum CliCommand<'a> {
    SearchDaemon(&'a [String]),
    Version,
    Capabilities,
    ReservedSubcommand(&'static SubcommandSpec),
    Help,
    MissingSubcommand,
    UnknownSubcommand(&'a str),
}

fn parse_cli_command(args: &[String]) -> CliCommand<'_> {
    let Some(subcommand) = args.first().map(String::as_str) else {
        return CliCommand::MissingSubcommand;
    };

    match subcommand {
        "version" | "--version" | "-V" => CliCommand::Version,
        "capabilities" => CliCommand::Capabilities,
        "--help" | "-h" | "help" => CliCommand::Help,
        other => match lookup_subcommand(other) {
            Some(spec) if spec.name == "search-daemon" => CliCommand::SearchDaemon(&args[1..]),
            Some(spec) => CliCommand::ReservedSubcommand(spec),
            None => CliCommand::UnknownSubcommand(other),
        },
    }
}

fn capabilities_payload() -> Value {
    let mut subcommands = Map::new();
    let mut contracts = Map::new();

    for spec in SUBCOMMAND_REGISTRY {
        subcommands.insert(
            spec.name.to_string(),
            Value::String(spec.status.as_str().to_string()),
        );
        contracts.insert(
            spec.name.to_string(),
            json!({
                "status": spec.status.as_str(),
                "transport": spec.transport,
                "standaloneFallback": spec.standalone_fallback,
                "summary": spec.summary,
            }),
        );
    }

    json!({
        "name": "tuff-helper",
        "version": VERSION,
        "protocolVersion": PROTOCOL_VERSION,
        "consolidationContractVersion": CONSOLIDATION_CONTRACT_VERSION,
        "bundleHelperPath": MACOS_BUNDLE_HELPER_RELATIVE_PATH,
        "platform": env::consts::OS,
        "arch": env::consts::ARCH,
        "subcommands": subcommands,
        "contracts": contracts,
    })
}

fn reserved_subcommand_error_payload(spec: &SubcommandSpec) -> Value {
    let fallback_hint = spec
        .standalone_fallback
        .map(|bin| format!("use standalone binary `{bin}` until migrated"))
        .unwrap_or_else(|| "use its standalone binary until migrated".to_string());

    json!({
        "ok": false,
        "code": "ERR_SUBCOMMAND_NOT_YET_CONSOLIDATED",
        "subcommand": spec.name,
        "status": spec.status.as_str(),
        "transport": spec.transport,
        "standaloneFallback": spec.standalone_fallback,
        "message": format!(
            "subcommand `{}` is reserved for Phase 3 helper consolidation; {fallback_hint}",
            spec.name
        ),
    })
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();

    match parse_cli_command(&args) {
        CliCommand::SearchDaemon(daemon_args) => run_search_daemon_cli(daemon_args),
        CliCommand::Version => {
            println!("tuff-helper {VERSION}");
            ExitCode::SUCCESS
        }
        CliCommand::Capabilities => {
            println!("{}", capabilities_payload());
            ExitCode::SUCCESS
        }
        CliCommand::ReservedSubcommand(spec) => {
            eprintln!("{}", reserved_subcommand_error_payload(spec));
            ExitCode::from(EXIT_CODE_UNCONSOLIDATED_SUBCOMMAND)
        }
        CliCommand::Help => {
            print_usage();
            ExitCode::SUCCESS
        }
        CliCommand::MissingSubcommand => {
            print_usage();
            ExitCode::from(EXIT_CODE_USAGE)
        }
        CliCommand::UnknownSubcommand(other) => {
            eprintln!("tuff-helper: unknown subcommand `{other}`");
            print_usage();
            ExitCode::from(EXIT_CODE_USAGE)
        }
    }
}

fn is_missing_or_flag_value(value: &str) -> bool {
    value.is_empty() || value.starts_with("--") || value == "-h"
}

fn parse_search_daemon_config(args: &[String]) -> Result<DaemonConfig, String> {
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
                let value = args
                    .get(i)
                    .filter(|v| !is_missing_or_flag_value(v))
                    .ok_or_else(|| {
                        "tuff-helper search-daemon: missing --socket value".to_string()
                    })?;
                socket_path = Some(value.clone());
            }
            "--parent-pid" => {
                i += 1;
                match args.get(i).and_then(|v| v.parse::<u32>().ok()) {
                    Some(pid) => parent_pid = Some(pid),
                    None => {
                        return Err(
                            "tuff-helper search-daemon: invalid --parent-pid value".to_string()
                        );
                    }
                }
            }
            "--data-dir" => {
                i += 1;
                let value = args
                    .get(i)
                    .filter(|v| !is_missing_or_flag_value(v))
                    .ok_or_else(|| {
                        "tuff-helper search-daemon: missing --data-dir value".to_string()
                    })?;
                data_dir = Some(PathBuf::from(value));
            }
            "--watchdog-ms" => {
                i += 1;
                match args.get(i).and_then(|v| v.parse::<u64>().ok()) {
                    Some(ms) => watchdog_ms = ms.clamp(25, 10_000),
                    None => {
                        return Err(
                            "tuff-helper search-daemon: invalid --watchdog-ms value".to_string()
                        );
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
                        return Err("tuff-helper search-daemon: invalid --max-frame-bytes value"
                            .to_string());
                    }
                }
            }
            unknown => {
                return Err(format!(
                    "tuff-helper search-daemon: unknown argument `{unknown}`"
                ));
            }
        }
        i += 1;
    }

    let Some(socket_path) = socket_path.filter(|s| !s.is_empty()) else {
        return Err("tuff-helper search-daemon: --socket <path> is required".to_string());
    };

    let data_dir = data_dir.unwrap_or_else(env::temp_dir);
    Ok(DaemonConfig {
        socket_path,
        parent_pid,
        data_dir,
        watchdog_interval: Duration::from_millis(watchdog_ms),
        watch_stdin,
        max_frame_bytes,
    })
}

fn run_search_daemon_cli(args: &[String]) -> ExitCode {
    let config = match parse_search_daemon_config(args) {
        Ok(cfg) => cfg,
        Err(msg) => {
            eprintln!("{msg}");
            return ExitCode::from(EXIT_CODE_USAGE);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn to_args(slice: &[&str]) -> Vec<String> {
        slice.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn cli_dispatch_routes_ready_planned_and_builtin_commands() {
        assert_eq!(parse_cli_command(&[]), CliCommand::MissingSubcommand);

        let search_args = to_args(&["search-daemon", "--socket", "/tmp/t.sock"]);
        assert_eq!(
            parse_cli_command(&search_args),
            CliCommand::SearchDaemon(&search_args[1..])
        );

        for flag in ["version", "--version", "-V"] {
            assert_eq!(parse_cli_command(&to_args(&[flag])), CliCommand::Version);
        }
        assert_eq!(
            parse_cli_command(&to_args(&["capabilities"])),
            CliCommand::Capabilities
        );
        for flag in ["help", "--help", "-h"] {
            assert_eq!(parse_cli_command(&to_args(&[flag])), CliCommand::Help);
        }

        for reserved in ["ocr", "translate", "update", "browser-bridge"] {
            let reserved_args = to_args(&[reserved, "--ping"]);
            let cmd = parse_cli_command(&reserved_args);
            match cmd {
                CliCommand::ReservedSubcommand(spec) => {
                    assert_eq!(spec.name, reserved);
                    assert_eq!(spec.status, SubcommandStatus::Planned);
                    assert!(spec.standalone_fallback.is_some());
                }
                other => panic!("expected ReservedSubcommand for `{reserved}`, got {other:?}"),
            }
        }

        let unknown = to_args(&["nonexistent"]);
        assert_eq!(
            parse_cli_command(&unknown),
            CliCommand::UnknownSubcommand("nonexistent")
        );
    }

    #[test]
    fn capabilities_payload_exposes_consolidation_contract_and_legacy_subcommands() {
        let caps = capabilities_payload();
        assert_eq!(caps["name"], "tuff-helper");
        assert_eq!(caps["version"], VERSION);
        assert_eq!(caps["protocolVersion"], PROTOCOL_VERSION);
        assert_eq!(
            caps["consolidationContractVersion"],
            CONSOLIDATION_CONTRACT_VERSION
        );
        assert_eq!(caps["bundleHelperPath"], MACOS_BUNDLE_HELPER_RELATIVE_PATH);

        assert_eq!(caps["subcommands"]["search-daemon"], "ready");
        assert_eq!(caps["subcommands"]["ocr"], "planned");
        assert_eq!(caps["subcommands"]["translate"], "planned");
        assert_eq!(caps["subcommands"]["update"], "planned");
        assert_eq!(caps["subcommands"]["browser-bridge"], "planned");

        assert_eq!(
            caps["contracts"]["search-daemon"]["transport"],
            "uds-or-named-pipe-framed-json"
        );
        assert!(caps["contracts"]["search-daemon"]["standaloneFallback"].is_null());
        assert_eq!(
            caps["contracts"]["ocr"]["standaloneFallback"],
            "tuff-native-ocr"
        );
        assert_eq!(
            caps["contracts"]["browser-bridge"]["transport"],
            "native-messaging-stdio"
        );
    }

    #[test]
    fn reserved_subcommand_error_payload_preserves_machine_readable_contract() {
        let spec = lookup_subcommand("ocr").expect("ocr spec must exist");
        let payload = reserved_subcommand_error_payload(spec);
        assert_eq!(payload["ok"], false);
        assert_eq!(payload["code"], "ERR_SUBCOMMAND_NOT_YET_CONSOLIDATED");
        assert_eq!(payload["subcommand"], "ocr");
        assert_eq!(payload["status"], "planned");
        assert_eq!(payload["standaloneFallback"], "tuff-native-ocr");
        assert!(
            payload["message"]
                .as_str()
                .expect("message string")
                .contains("tuff-native-ocr")
        );
        assert_eq!(EXIT_CODE_UNCONSOLIDATED_SUBCOMMAND, 3);
    }

    #[test]
    fn search_daemon_config_parses_clamps_and_validates_bounds() {
        let args = to_args(&[
            "--socket",
            "/tmp/tuff.sock",
            "--parent-pid",
            "4242",
            "--data-dir",
            "/tmp/tuff-data",
            "--watchdog-ms",
            "5",
            "--watch-stdin",
            "--max-frame-bytes",
            "8192",
        ]);
        let cfg = parse_search_daemon_config(&args).expect("valid args");
        assert_eq!(cfg.socket_path, "/tmp/tuff.sock");
        assert_eq!(cfg.parent_pid, Some(4242));
        assert_eq!(cfg.data_dir, PathBuf::from("/tmp/tuff-data"));
        assert_eq!(cfg.watchdog_interval, Duration::from_millis(25));
        assert!(cfg.watch_stdin);
        assert_eq!(cfg.max_frame_bytes, 8192);

        let upper_clamped = parse_search_daemon_config(&to_args(&[
            "--socket",
            "/tmp/a.sock",
            "--watchdog-ms",
            "99999",
        ]))
        .expect("clamped watchdog");
        assert_eq!(
            upper_clamped.watchdog_interval,
            Duration::from_millis(10_000)
        );

        assert!(parse_search_daemon_config(&[]).is_err());
        assert!(parse_search_daemon_config(&to_args(&["--socket"])).is_err());
        assert!(
            parse_search_daemon_config(&to_args(&[
                "--socket",
                "/tmp/a.sock",
                "--parent-pid",
                "abc"
            ]))
            .is_err()
        );
        assert!(
            parse_search_daemon_config(&to_args(&[
                "--socket",
                "/tmp/a.sock",
                "--max-frame-bytes",
                "1024"
            ]))
            .is_err()
        );
        assert!(
            parse_search_daemon_config(&to_args(&["--socket", "/tmp/a.sock", "--data-dir"]))
                .is_err()
        );
        assert!(parse_search_daemon_config(&to_args(&["--socket", "--watch-stdin"])).is_err());
        assert!(
            parse_search_daemon_config(&to_args(&[
                "--socket",
                "/tmp/a.sock",
                "--data-dir",
                "--parent-pid",
                "42"
            ]))
            .is_err()
        );
        assert!(
            parse_search_daemon_config(&to_args(&["--socket", "/tmp/a.sock", "--bogus"])).is_err()
        );
    }
}
