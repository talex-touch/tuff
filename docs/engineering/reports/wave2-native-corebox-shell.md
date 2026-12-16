# Wave-2 Optional macOS Native CoreBox Thin Shell

> Date: 2026-12-16
> Status: Wave-2 Foundation Delivered (Strictly Opt-In, Default OFF)
> Alignment: [`3.0-runtime-and-energy-decision-2026-10-21.md`](./3.0-runtime-and-energy-decision-2026-10-21.md) §5 (Reversible Native CoreBox Thin-Shell Experiment)

---

## 1. Summary

This deliverable implements the **reversible, strictly opt-in** macOS native CoreBox thin-shell foundation proposed in §5 of the 3.0 runtime decision:

- **Zero behavioral impact when disabled**: gated by `TUFF_NATIVE_COREBOX_SHELL=1` (default OFF). Electron CoreBox, main-process startup, and existing workspace builds are completely untouched unless explicitly opted in.
- **Zero external Cargo dependencies & zero workspace edits**: `packages/tuff-native/native-corebox-shell/` is a self-contained `[workspace]` crate written in pure Rust `std` + Objective-C (`AppKit` / `CoreGraphics` / `Foundation`). It builds 100% `--offline` without touching `packages/tuff-native/Cargo.toml` or `packages/tuff-native/Cargo.lock`.
- **Authenticated local kernel RPC bridge**: `apps/core-app/src/main/modules/box-tool/core-box/native-shell-bridge.ts` exposes `SearchEngineCore` over a `0600`-permissioned local Unix domain socket using newline-delimited JSON-RPC v1 with a per-session 256-bit bearer token and strict `256 KiB` frame bounds.

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Host["CoreApp Main Process (Node / Electron)"]
    SE["SearchEngineCore (Adapter)"]
    BR["NativeCoreBoxShellBridge (Opt-in: TUFF_NATIVE_COREBOX_SHELL=1)"]
    SE <-->|"startSearch / cancel / execute"| BR
  end

  UDS["Local Unix Domain Socket (0600, <=256 KiB NDJSON-RPC v1, 256-bit Bearer Token)"]
  BR <--> UDS

  subgraph Shell["tuff-native-corebox-shell (Standalone macOS Binary, 414 KiB)"]
    PROTO["protocol.rs (RpcClient / ReconnectSession)"]
    PANEL["panel.rs + macos_panel.m (Non-activating AppKit NSPanel)"]
    UDS <--> PROTO
    PROTO <-->|"dispatch_async(main_queue) / C ABI callbacks"| PANEL
  end
```

### Owned Files

| File | Responsibility |
|---|---|
| `apps/core-app/src/main/modules/box-tool/core-box/native-shell-bridge.ts` | Opt-in gate (`isNativeCoreBoxShellEnabled`), `NativeCoreBoxShellBridge` Unix socket server, `0600` permission enforcement, constant-time 256-bit auth, cooperative search cancellation, bounded item projection, and clean shutdown. Zero Electron runtime imports. |
| `apps/core-app/src/main/modules/box-tool/core-box/native-shell-bridge.test.ts` | Real Unix-socket unit and E2E test suite (opt-in OFF check, `0600` perms, `hello`/`ping`/`health`/`search`/`cancel`/`execute`/`show`/`hide`, unauthorized/timeout/oversized fail-closed guards, synchronous cache-hit & outbound frame bound checks). |
| `packages/tuff-native/native-corebox-shell/Cargo.toml` | Standalone `[workspace]` crate manifest with zero external dependencies and size-optimized release profile (`opt-level = "z"`, LTO, strip, `panic = "abort"`). |
| `packages/tuff-native/native-corebox-shell/build.rs` | macOS Objective-C compilation (`clang -fobjc-arc -Wall -Wextra -Werror`) and static archiving (`ar rcs`), linking only Apple OS frameworks (`AppKit`, `CoreGraphics`, `Foundation`, `libobjc`). |
| `packages/tuff-native/native-corebox-shell/src/json.rs` | Zero-dependency RFC 8259 JSON parser/serializer with bounded nesting depth (`64`) and full UTF-16 surrogate pair escape handling. |
| `packages/tuff-native/native-corebox-shell/src/protocol.rs` | Bounded-read NDJSON-RPC v1 client (`RpcClient`), exponential-backoff duplex `ReconnectSession`, and Unix-socket Rust unit tests. |
| `packages/tuff-native/native-corebox-shell/src/macos_panel.m` & `src/panel.rs` | Non-activating floating vibrancy `NSPanel` (`NSVisualEffectView` HUD material), native `NSTextField` input, native `NSTableView` result list with attributed match highlights, keyboard `↑`/`↓`/`↵`/`Esc`, and headless AppKit capability probe. |
| `packages/tuff-native/native-corebox-shell/src/lib.rs` & `src/main.rs` | CLI parser (`--socket`, `--token-fd`, `--token-env`, `--probe-only`, `--query`, `--limit`, `--start-hidden`), secure token ingestion, headless probe mode, and interactive panel loop. |

---

## 3. Wire Protocol Spec (NDJSON-RPC v1)

### 3.1 Framing & Bounds

- Transport: Local `AF_UNIX` `SOCK_STREAM` socket.
- Encoding: UTF-8 newline-delimited JSON (`\n` terminated; `\r\n` tolerated on input).
- Protocol version: `v = 1` (required on every frame).
- Maximum frame size: **`262,144` bytes (`256 KiB`)** enforced on both inbound reads (before parsing, fail-closed disconnect) and outbound event encoding (progressive binary-search item truncation with `"truncated": true`).

### 3.2 Request & Response Envelopes

Client request:
```json
{"v":1,"id":"req-1","type":"req","method":"search","params":{"query":"safari","limit":50}}
```

Server response (success):
```json
{"v":1,"id":"req-1","type":"res","ok":true,"result":{"searchId":"sess-1","cancelledPrevious":false}}
```

Server response (error):
```json
{"v":1,"id":"req-1","type":"res","ok":false,"error":{"code":"UNAUTHORIZED","message":"Invalid authentication token"}}
```

Server event push:
```json
{"v":1,"type":"event","event":"search.snapshot","payload":{"searchId":"sess-1","query":"safari","durationMs":2,"items":[...]}}
```

### 3.3 Supported RPC Methods

| Method | Auth Required | Params | Result | Notes |
|---|---|---|---|---|
| `hello` | Handshake (first frame) | `{ token, client?, clientVersion?, pid? }` | `{ protocolVersion: 1, sessionId, maxFrameBytes, capabilities }` | Must be first frame within `authTimeoutMs` (default 5s). Invalid token closes socket with `UNAUTHORIZED`. |
| `ping` / `health` | Yes | `{}` | `{ status: "ok", protocolVersion, uptimeMs, activeConnections, hasActiveSearch, visible, timestamp }` | Liveness & diagnostics probe. |
| `search` | Yes | `{ query: string, limit?: 1..200, activations?: [...] }` | `{ searchId, cancelledPrevious, previousSearchId? }` | Cooperatively cancels any previous in-flight search on the same connection before starting the new search. Streams `search.snapshot` -> `search.update`* -> `search.complete` (or `search.error`). |
| `cancel` | Yes | `{ searchId?: string }` | `{ cancelled: boolean, searchId: string \| null }` | Cancels the specified or current active search. |
| `execute` | Yes | `{ itemId: string, actionId?: string, eventId?: string }` | `{ executed, shouldHide, itemId, eventId, activatedProviders? }` | Resolves the full `TuffItem` & `TuffSearchResult` cached server-side for the connection; returns `ITEM_NOT_FOUND` if unknown/expired. |
| `show` | Yes | `{ reason?: string }` | `{ visible: boolean }` | Notifies host visibility handler and broadcasts `panel.visibility` to peer clients. |
| `hide` | Yes | `{ reason?: string, cancelSearch?: boolean }` | `{ visible: boolean }` | Cancels active search by default (`cancelSearch !== false`), notifies visibility handler, and broadcasts `panel.visibility` to peer clients. |

### 3.4 Server Push Events & Projected Item Schema

- `search.snapshot`: `{ searchId, query, durationMs, items: NativeShellItem[], truncated?: boolean }`
- `search.update`: `{ searchId, items: NativeShellItem[], truncated?: boolean }`
- `search.complete`: `{ searchId, cancelled: boolean, totalCount: number, durationMs: number }`
- `search.error`: `{ searchId, code, message }`
- `panel.visibility`: `{ visible: boolean, reason?: string }`

`NativeShellItem` (plain-text projection stripping HTML, rich render payloads, data-URL icons, and oversized metadata):
```json
{
  "id": "app:safari",
  "sourceId": "app-provider",
  "sourceType": "application",
  "kind": "app",
  "title": "Safari",
  "subtitle": "/Applications/Safari.app",
  "category": "app",
  "badge": "Applications",
  "score": 99.123,
  "highlights": [[0, 3]]
}
```

### 3.5 Error Codes

`UNAUTHORIZED`, `BAD_REQUEST`, `UNSUPPORTED_VERSION`, `FRAME_TOO_LARGE`, `METHOD_NOT_FOUND`, `ITEM_NOT_FOUND`, `SEARCH_FAILED`, `EXECUTE_FAILED`, `AUTH_TIMEOUT`, `TOO_MANY_CONNECTIONS`, `INTERNAL_ERROR`.

---

## 4. Security Model

1. **Default-OFF opt-in**: `isNativeCoreBoxShellEnabled()` returns `true` strictly when `process.env.TUFF_NATIVE_COREBOX_SHELL?.trim() === '1'`. When disabled, `NativeCoreBoxShellBridge.start()` returns `{ started: false, reason: 'disabled' }` without touching the filesystem or listening on any socket.
2. **`0600` local Unix socket isolation**:
   - Enforces `sun_path` length `<= 100` UTF-8 bytes.
   - Refuses to overwrite any pre-existing non-socket file (`lstat().isSocket()` guard).
   - Creates missing parent socket directories with mode `0700`.
   - Applies `chmod(socketPath, 0o600)` immediately on bind and verifies `(lstat.mode & 0o777) === 0o600` before reporting readiness.
   - Cleanly unlinks the socket on `stop()` and aborts all active searches.
3. **256-bit per-session bearer token**:
   - Generated via `crypto.randomBytes(32).toString('hex')` (64 hex chars).
   - Verified with SHA-256 + `crypto.timingSafeEqual` (constant-time, length-safe).
   - **Never passed on CLI argv**: the Rust binary explicitly rejects `--token` and only accepts `--token-fd <fd>` (read once up to 4 KiB and closed) or `--token-env <ENV>` (read and scrubbed via `std::env::remove_var` before spawning any threads).
4. **Fail-closed connection handling**:
   - Any non-`hello` method before authentication, bad token, wrong `v`, or `authTimeoutMs` expiration returns a structured error and immediately terminates the socket.
   - Any incoming line exceeding `256 KiB` is rejected prior to JSON parsing (`FRAME_TOO_LARGE`) and closes the connection.
   - Concurrent connections are capped (`maxConnections = 8` by default).

---

## 5. Measured Native Binary Metrics (`darwin/arm64`)

Measured on Apple Silicon (`arm64-apple-darwin`, `rustc 1.97.0`, Apple `clang 21.0.0`, release profile):

| Metric | Measured Result | Target / Reference |
|---|---|---|
| Release binary size (`target/release/tuff-native-corebox-shell`) | **`423,552` bytes (`413.6 KiB` / `0.40 MiB`)** | `< 5 MB` (12× under budget) |
| External Cargo crates | **`0`** (`--offline` clean build) | `0` external crates |
| Dynamic libraries (`otool -L`) | `AppKit`, `CoreGraphics`, `Foundation`, `CoreFoundation`, `libobjc.A.dylib`, `libSystem.B.dylib` | Zero Chromium / WebKit / Electron / Swift runtime |
| Cold startup + AppKit probe (`--probe-only`, 20 runs) | **min `3.17 ms` · p50 `3.77 ms` · avg `3.81 ms` · p95 `4.62 ms`** (in-process `0.05 ms`) | Electron CoreBox cold baseline: `3,429 ms` |
| Process memory (`--probe-only`, `/usr/bin/time -l`) | **Max RSS `5.36 MiB`** (`5,619,712` B), **Peak phys footprint `1.88 MiB`** (`1,966,488` B) | Electron Renderer+GPU idle median: `~410 MiB` |
| Cross-process E2E (`Node Bridge` <-> `Rust Binary`, `--query safari`) | **`7.05 ms`** (`--token-env`) / **`7.07 ms`** (`--token-fd 0`), incl. 5 ms simulated search (`~1–2 ms` RPC roundtrip) | Streaming `snapshot` + `update` + `complete` + Unicode verified |

> **Scope note**: Memory and startup figures above are for the headless `--probe-only` binary and headless Unix-socket RPC path (no WindowServer activation during automated verification). Interactive AppKit window RSS with WindowServer backing store will be higher than `5.36 MiB` (typically ~15–25 MiB for a single `NSVisualEffectView` `NSPanel`), still an order of magnitude below a Chromium renderer + GPU pair.

---

## 6. Build & Opt-In Run Guide

### 6.1 Build & Test Offline

```bash
# Rust + AppKit thin shell (100% offline, zero downloads)
cd packages/tuff-native/native-corebox-shell
nice -n 10 cargo test --offline
nice -n 10 cargo build --release --offline

# Headless capability probe (never steals focus)
./target/release/tuff-native-corebox-shell --probe-only

# TypeScript bridge unit/E2E tests, typecheck & lint
cd ../../../apps/core-app
nice -n 10 pnpm run typecheck:node
nice -n 10 pnpm exec eslint --max-warnings=0 \
  src/main/modules/box-tool/core-box/native-shell-bridge.ts \
  src/main/modules/box-tool/core-box/native-shell-bridge.test.ts
nice -n 10 pnpm exec vitest run \
  src/main/modules/box-tool/core-box/native-shell-bridge.test.ts \
  src/main/modules/box-tool/core-box/core-box-import-cycle.test.ts
```

### 6.2 Launch Native Shell Against a Running Bridge

```bash
# Headless RPC smoke against an active bridge socket (pass token via env or fd, never argv)
TUFF_SHELL_TOKEN="<64-hex-token>" \
  ./packages/tuff-native/native-corebox-shell/target/release/tuff-native-corebox-shell \
  --probe-only \
  --socket /tmp/tuff-cb-....sock \
  --token-env TUFF_SHELL_TOKEN \
  --query "safari"

# Interactive floating AppKit NSPanel (macOS desktop session)
TUFF_SHELL_TOKEN="<64-hex-token>" \
  ./packages/tuff-native/native-corebox-shell/target/release/tuff-native-corebox-shell \
  --socket /tmp/tuff-cb-....sock \
  --token-env TUFF_SHELL_TOKEN
```

---

## 7. Reversible Integration Path into `CoreBoxModule`

Per §5 of the 3.0 decision, integrating this shell into `CoreBoxModule` (`apps/core-app/src/main/modules/box-tool/core-box/index.ts`) requires only a single guarded block — and rolling it back deletes one file + one crate directory with zero fallout to Electron CoreBox:

```ts
// Inside CoreBoxModule.onInit (opt-in only; skipped completely unless TUFF_NATIVE_COREBOX_SHELL=1):
import {
  createOptInNativeCoreBoxShellBridge,
  type NativeCoreBoxShellBridge
} from './native-shell-bridge'

this.nativeShellBridge = createOptInNativeCoreBoxShellBridge({
  searchAdapter: {
    startSearch: (query, context) => SearchEngineCore.getInstance().startSearch(query, context),
    cancelSearch: (searchId, caller) => SearchEngineCore.getInstance().cancelSearch(searchId, caller),
    executeItem: async ({ item, searchResult, actionId, eventId }) => {
      // Delegate to the existing SearchEngineCore item execution handler
      await executeCoreBoxItem({ item, searchResult, actionId, eventId })
      return { executed: true, shouldHide: true }
    }
  },
  visibilityHandler: {
    setVisible: (visible) => {
      this.nativeShellVisible = visible
    },
    isVisible: () => this.nativeShellVisible
  }
})

if (this.nativeShellBridge) {
  const started = await this.nativeShellBridge.start()
  if (started.started) {
    // Spawn tuff-native-corebox-shell with --socket started.socketPath and
    // pass started.authToken over an inherited pipe (--token-fd 3) or scrubbed env (--token-env).
    // On global shortcut toggle, call this.nativeShellBridge.broadcastVisibility(!visible, 'shortcut').
  }
}

// Inside CoreBoxModule.onDestroy:
await this.nativeShellBridge?.stop()
this.nativeShellBridge = null
```

When `TUFF_NATIVE_COREBOX_SHELL` is unset or anything other than `1`, `createOptInNativeCoreBoxShellBridge(...)` returns `null`, `CoreBoxModule` takes the unmodified Electron window path, and no socket, child process, or timer is created.
