use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tuff_native_corebox_shell::json::JsonValue;
use tuff_native_corebox_shell::panel::{
    NativePanel, PanelEventHandler, PanelHandle, probe_capabilities,
};
use tuff_native_corebox_shell::protocol::{
    DEFAULT_CLIENT_NAME, DEFAULT_CLIENT_VERSION, PROTOCOL_VERSION, ReconnectSession, RpcClient,
    ServerEvent, SessionNotification, ShellItem,
};
use tuff_native_corebox_shell::{CliConfig, parse_cli_args, read_token};

const USAGE: &str = "\
tuff-native-corebox-shell (optional macOS AppKit NSPanel thin shell)

USAGE:
  tuff-native-corebox-shell --socket <path> (--token-fd <fd> | --token-env <ENV>) [OPTIONS]
  tuff-native-corebox-shell --probe-only [--socket <path> (--token-fd <fd> | --token-env <ENV>) [--query <text>]]

OPTIONS:
  --socket <path>       Path to authenticated 0600 CoreBox Unix domain socket
  --token-fd <fd>       Read 256-bit bearer token once from inherited Unix file descriptor
  --token-env <ENV>     Read 256-bit bearer token from environment variable (scrubbed on startup)
  --probe-only          Headless capability and optional RPC probe (never opens a window)
  --query <text>        Execute a streaming search query during --probe-only with --socket
  --limit <n>           Maximum results per search query (1..=200, default: 50)
  --start-hidden        Keep NSPanel hidden until host sends panel.visibility event
  -h, --help            Print usage information
  -V, --version         Print version
";

struct UiState {
    active_search_id: Option<String>,
    items: Vec<ShellItem>,
}

struct ShellBridgeHandler {
    session: Arc<Mutex<Option<ReconnectSession>>>,
    panel: PanelHandle,
    limit: usize,
}

impl PanelEventHandler for ShellBridgeHandler {
    fn on_query_change(&self, query: &str) {
        if let Ok(guard) = self.session.lock()
            && let Some(session) = guard.as_ref()
        {
            let _ = session.send_search(query, self.limit);
        }
    }

    fn on_execute(&self, item_id: &str) {
        if let Ok(guard) = self.session.lock()
            && let Some(session) = guard.as_ref()
        {
            let _ = session.send_execute(item_id);
        }
        self.panel.set_visible(false);
    }

    fn on_escape(&self) {
        if let Ok(guard) = self.session.lock()
            && let Some(session) = guard.as_ref()
        {
            let _ = session.send_cancel(None);
            let _ = session.send_hide("escape");
        }
    }

    fn on_visibility_change(&self, visible: bool) {
        if !visible
            && let Ok(guard) = self.session.lock()
            && let Some(session) = guard.as_ref()
        {
            let _ = session.send_hide("resign");
        }
    }
}

fn run_probe_only(cfg: &CliConfig, started: Instant) -> Result<(), String> {
    let caps = probe_capabilities();
    let mut report = JsonValue::object();
    report.insert("ok".to_string(), JsonValue::Bool(true));
    report.insert("mode".to_string(), JsonValue::String("probe-only".to_string()));
    report.insert(
        "client".to_string(),
        JsonValue::String(DEFAULT_CLIENT_NAME.to_string()),
    );
    report.insert(
        "version".to_string(),
        JsonValue::String(DEFAULT_CLIENT_VERSION.to_string()),
    );
    report.insert(
        "protocolVersion".to_string(),
        JsonValue::Number(PROTOCOL_VERSION as f64),
    );
    report.insert(
        "platform".to_string(),
        JsonValue::String(caps.platform.to_string()),
    );
    report.insert(
        "appkitAvailable".to_string(),
        JsonValue::Bool(caps.all_available()),
    );

    if let Some(socket_path) = &cfg.socket_path {
        let token_src = cfg
            .token_source
            .as_ref()
            .ok_or_else(|| "missing token source for --socket probe".to_string())?;
        let token = read_token(token_src)?;
        let mut client =
            RpcClient::connect_and_hello(socket_path, &token, Some(Duration::from_secs(5)))
                .map_err(|e| e.to_string())?;
        let health = client.ping().map_err(|e| e.to_string())?;

        let mut rpc_obj = JsonValue::object();
        rpc_obj.insert("connected".to_string(), JsonValue::Bool(true));
        rpc_obj.insert(
            "sessionId".to_string(),
            JsonValue::String(client.hello_info.session_id.clone()),
        );
        rpc_obj.insert("healthStatus".to_string(), JsonValue::String(health.status));
        rpc_obj.insert(
            "maxFrameBytes".to_string(),
            JsonValue::Number(client.hello_info.max_frame_bytes as f64),
        );

        if let Some(query) = &cfg.query {
            let ack = client
                .search(query, cfg.limit)
                .map_err(|e| e.to_string())?;
            let (items, cancelled, duration_ms) = client
                .collect_search_results(&ack.search_id)
                .map_err(|e| e.to_string())?;
            let titles: Vec<JsonValue> = items
                .iter()
                .map(|i| JsonValue::String(i.title.clone()))
                .collect();
            let mut search_obj = JsonValue::object();
            search_obj.insert("searchId".to_string(), JsonValue::String(ack.search_id));
            search_obj.insert("query".to_string(), JsonValue::String(query.clone()));
            search_obj.insert("itemCount".to_string(), JsonValue::Number(items.len() as f64));
            search_obj.insert("cancelled".to_string(), JsonValue::Bool(cancelled));
            search_obj.insert("durationMs".to_string(), JsonValue::Number(duration_ms as f64));
            search_obj.insert("titles".to_string(), JsonValue::Array(titles));
            rpc_obj.insert("search".to_string(), JsonValue::Object(search_obj));
        }

        client.shutdown();
        report.insert("rpc".to_string(), JsonValue::Object(rpc_obj));
    }

    let elapsed_us = started.elapsed().as_micros() as f64;
    report.insert(
        "elapsedMs".to_string(),
        JsonValue::Number((elapsed_us / 1000.0 * 100.0).round() / 100.0),
    );
    println!("{}", JsonValue::Object(report).to_json_string());
    Ok(())
}

fn run_interactive(cfg: &CliConfig) -> Result<(), String> {
    let caps = probe_capabilities();
    if !caps.all_available() {
        return Err(format!(
            "native AppKit NSPanel shell requires macOS AppKit (platform={})",
            caps.platform
        ));
    }

    let socket_path = cfg
        .socket_path
        .clone()
        .ok_or_else(|| "missing --socket".to_string())?;
    let token = read_token(
        cfg.token_source
            .as_ref()
            .ok_or_else(|| "missing token source".to_string())?,
    )?;

    let session_slot: Arc<Mutex<Option<ReconnectSession>>> = Arc::new(Mutex::new(None));
    let ui_state = Arc::new(Mutex::new(UiState {
        active_search_id: None,
        items: Vec::new(),
    }));

    // Create panel with a deferred handle holder so callbacks can hide the panel on execute.
    let handler_slot: Arc<Mutex<Option<Arc<ShellBridgeHandler>>>> = Arc::new(Mutex::new(None));
    struct DeferredHandler(Arc<Mutex<Option<Arc<ShellBridgeHandler>>>>);
    impl PanelEventHandler for DeferredHandler {
        fn on_query_change(&self, query: &str) {
            if let Ok(guard) = self.0.lock()
                && let Some(h) = guard.as_ref()
            {
                h.on_query_change(query);
            }
        }
        fn on_execute(&self, item_id: &str) {
            if let Ok(guard) = self.0.lock()
                && let Some(h) = guard.as_ref()
            {
                h.on_execute(item_id);
            }
        }
        fn on_escape(&self) {
            if let Ok(guard) = self.0.lock()
                && let Some(h) = guard.as_ref()
            {
                h.on_escape();
            }
        }
        fn on_visibility_change(&self, visible: bool) {
            if let Ok(guard) = self.0.lock()
                && let Some(h) = guard.as_ref()
            {
                h.on_visibility_change(visible);
            }
        }
    }

    let panel = NativePanel::create(
        Arc::new(DeferredHandler(Arc::clone(&handler_slot))),
        !cfg.start_hidden,
    );
    let handle = panel.handle();

    if let Ok(mut guard) = handler_slot.lock() {
        *guard = Some(Arc::new(ShellBridgeHandler {
            session: Arc::clone(&session_slot),
            panel: handle,
            limit: cfg.limit,
        }));
    }

    let session = ReconnectSession::spawn(socket_path, token, move |note| match note {
        SessionNotification::Connected(info) => {
            handle.set_status(&format!("Connected ({})", info.session_id));
        }
        SessionNotification::Disconnected(reason) => {
            handle.set_status(&format!("Reconnecting ({reason})..."));
        }
        SessionNotification::Event(event) => match event {
            ServerEvent::SearchSnapshot {
                search_id,
                duration_ms,
                items,
                ..
            } => {
                if let Ok(mut st) = ui_state.lock() {
                    st.active_search_id = Some(search_id);
                    st.items = items;
                    let status = format!("{} results · {} ms", st.items.len(), duration_ms);
                    handle.set_items(&st.items, &status);
                }
            }
            ServerEvent::SearchUpdate {
                search_id, items, ..
            } => {
                if let Ok(mut st) = ui_state.lock()
                    && st.active_search_id.as_deref() == Some(search_id.as_str())
                {
                    st.items.extend(items);
                    let status = format!("{} results", st.items.len());
                    handle.set_items(&st.items, &status);
                }
            }
            ServerEvent::SearchComplete {
                search_id,
                cancelled,
                total_count,
                duration_ms,
            } => {
                if let Ok(st) = ui_state.lock()
                    && st.active_search_id.as_deref() == Some(search_id.as_str())
                    && !cancelled
                {
                    handle.set_status(&format!("{total_count} results · {duration_ms} ms"));
                }
            }
            ServerEvent::SearchError { message, .. } => {
                handle.set_status(&format!("Search error: {message}"));
            }
            ServerEvent::PanelVisibility { visible, .. } => {
                handle.set_visible(visible);
            }
            ServerEvent::Unknown { .. } => {}
        },
    });

    if let Ok(mut guard) = session_slot.lock() {
        *guard = Some(session);
    }

    panel.run();

    if let Ok(mut guard) = session_slot.lock()
        && let Some(active) = guard.take()
    {
        active.shutdown();
    }
    Ok(())
}

fn main() -> ExitCode {
    let started = Instant::now();
    let cfg = match parse_cli_args(std::env::args()) {
        Ok(c) => c,
        Err(msg) => {
            eprintln!("error: {msg}");
            return ExitCode::from(2);
        }
    };

    if cfg.show_help {
        print!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    if cfg.show_version {
        println!("{DEFAULT_CLIENT_NAME} {DEFAULT_CLIENT_VERSION}");
        return ExitCode::SUCCESS;
    }

    let result = if cfg.probe_only {
        run_probe_only(&cfg, started)
    } else {
        run_interactive(&cfg)
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            let mut err_obj = JsonValue::object();
            err_obj.insert("ok".to_string(), JsonValue::Bool(false));
            err_obj.insert("error".to_string(), JsonValue::String(msg));
            eprintln!("{}", JsonValue::Object(err_obj).to_json_string());
            ExitCode::from(1)
        }
    }
}
