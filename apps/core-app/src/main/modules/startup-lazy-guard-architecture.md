# Startup Lazy-Load Resource Discipline & Post-v2.4.15 `tuff-helper` Consolidation Plan

## 1. Startup Lazy-Load Audit (`apps/core-app/src/main/index.ts`)

CoreBox is the **only** product window permitted to pre-warm at startup (`apps/core-app/AGENTS.md`).
Every optional / Beta feature must allocate **0 background timers**, **0 `PollingService` tasks**,
**0 eager helper processes / TCP listeners**, and **0 hidden renderer windows** while disabled.

| Feature | Main Modules | Default | Startup Audit Result | Enforcement / Notes |
| --- | --- | --- | --- | --- |
| `browserWorkspace` | `Browser`, `BrowserConnection` | Enabled (user opt-out) | **Fixed leak**: `BrowserConnectionModule.onInit` previously started `BrowserConnectionServer` whenever `installation.installed === true`, even with `browserWorkspace: false`. | `BrowserConnectionModule` now gates TCP listener startup on `enabled && installation.installed`, tears down the listener + endpoint when toggled off, and re-binds lazily on opt-in. `BrowserWorkspaceManager` creates zero `WebContentsView` guests until navigated. |
| `screenshot` | `ScreenshotSessionModule` | Disabled (`false`) | Pass | Registers transport handlers and a disabled shortcut (`enabled: false`). Zero windows, timers, polling, or helpers until triggered. |
| `voiceDictation` | `Voice`, `Assistant` | Disabled (`false`) | **Known follow-up tracked** | `CommandVoiceGestureController` and `GlobalDictationController` are properly gated. However, `VoiceModule.onInit` unconditionally schedules `retentionStartupTimer` (5s `setTimeout`) + `PollingService` task `voice-records.retention-cleanup` and runs `adoptInstalledSpeechModel()`. Deferred to post-merge cleanup because `voice-module.ts` is concurrently owned by `crash-fixer` in this wave; `StartupLazyGuard` flags `voice-records.retention-cleanup` whenever `voiceDictation` is disabled. |
| `omniPanel` | `OmniPanel` | Disabled (`false`) | Pass | Requires `dev.advancedSettings && betaFeatures.omniPanel`. When disabled, `uiohook-napi` is never loaded and `TouchWindow` is never created. |
| `secretVault` | `SecretVault` | Disabled (`false`) | Pass | Non-blocking storage check; zero loopback bridge, zero prompt window, zero timers when `betaFeatures.secretVault === false`. |
| `mcpHost` | `McpHost` | Disabled (`false`) | Pass | Registers host-only transport handlers; binds no loopback listener and mints no token until enabled. |
| `a2aHost` | `A2AHost` | Disabled (`false`) | Pass | Registers host-only transport handlers; binds no loopback listener and mints no token until enabled. |
| `macCalendar` | `MacCalendar` | Disabled (`false`) | Pass | Registers provider + host-only transport handlers; spawns zero `osascript` helpers and allocates zero tray timers unless BOTH `enabled` and `showInMenuBar` are true on macOS. |
| `macShortcuts` | `MacShortcuts` | Disabled (`false`) | Pass | Registers provider + host-only transport handlers; spawns zero `shortcuts` CLI processes at startup; lazy-discovers on first CoreBox search after opt-in. |
| `quickCamera` | `QuickCamera` | On-demand | Pass | Registers provider + host-only transport handlers; zero window pre-warming; destroys floating `TouchWindow` and releases all `MediaStreamTrack`s immediately on close. |
| `floatingNotes` | `FloatingNotes` | Disabled (`false`) | Contract registered | Enforced by `StartupLazyGuard`: zero autosave timers, zero sync polling, and zero hidden editor windows when disabled. |

---

## 2. Post-`v2.4.15` Single-Binary `tuff-helper` Consolidation Plan

### Problem Statement

As of `v2.4.15`, native macOS / cross-platform capabilities are fragmented across multiple separate
binaries, N-API addons, and ad-hoc OS script invocations:

1. **Standalone helper binaries**:
   - `tuff-native-ocr` (Rust binary in `packages/tuff-native/native-ocr`)
   - `tuff-browser-bridge` (Rust native-messaging bridge in `packages/tuff-native/native-browser-bridge`)
   - macOS Swift translation helper (`packages/tuff-native/native-translation`)
2. **In-process N-API `.node` addons** (`packages/tuff-native/`):
   - `native-screenshot` (ScreenCaptureKit / display capture)
   - `native-audio` (mic capture + Fn/Globe HID tap)
   - `native-file-index` (fast filesystem scan)
3. **Ad-hoc macOS CLI / JXA spawns**:
   - `osascript -l JavaScript` (EventKit calendar read, Accessibility / window-ax probes)
   - `shortcuts` CLI (`list` / `run`)

This fragmentation multiplies code-signing/notarization entries, duplicates Tokio/runtime startup
overhead, increases `.app` bundle size, and complicates macOS TCC permission attribution across
separate executables.

### Target Architecture: Single-Binary `tuff-helper`

Consolidate out-of-process native helpers into **one** signed, notarized binary shipped inside
`Tuff.app/Contents/Helpers/tuff-helper` (and `resources/bin/tuff-helper.exe` on Windows /
`tuff-helper` on Linux) with strict subcommand dispatch:

- `tuff-helper ocr --stdio-ndjson`: persistent worker spawned on first OCR call; auto-exits after
  `120s` idle TTL.
- `tuff-helper translate --stdio-ndjson`: macOS Translation framework bridge; spawned on first
  translate request; idle-TTL exit.
- `tuff-helper calendar --window-ms <start> <end>`: direct EventKit Swift/ObjC bridge replacing
  `osascript -l JavaScript` (~15ms vs ~250ms JXA cold start), still respecting fail-closed
  `EKAuthorizationStatus` without prompting on background probes.
- `tuff-helper ax --stdio-ndjson`: macOS Accessibility (`AXUIElement` / `AXMenuBar` / window frames)
  bounded worker isolating CoreGraphics/AX calls from Electron's main thread.
- `tuff-helper browser-bridge`: native-messaging stdio mode registered in browser manifests.

### Core Design Invariants

1. **Zero eager startup daemons**: Main process NEVER spawns `tuff-helper` during `app.whenReady()`.
   Every subcommand spawns lazily on first user invocation of an opted-in feature.
2. **Idle-TTL self-termination**: Long-lived stdio workers (`ocr`, `translate`, `ax`) self-exit
   after an idle window (default `90s–120s`) and clean up automatically if parent stdin closes
   (orphan protection via EOF detection).
3. **Versioned NDJSON framing with parent-owned deadlines**: Every request carries `{ id, op,
   deadlineMs, payload }` and emits `{ id, ok, code, data }`; main process enforces bounded timeout
   (`SIGTERM` -> grace -> `SIGKILL`) matching `background-task-timeout-contracts.md`.
4. **Unified macOS TCC & Notarization identity**: One Mach-O universal/arm64 executable signed with
   Hardened Runtime inherits Tuff's responsible-process TCC attribution cleanly.
5. **Keep latency-critical / zero-copy paths in N-API**: `native-file-index` and low-latency
   `native-audio` PCM streaming remain N-API `.node` bindings where IPC serialization would regress
   throughput; `native-screenshot` stays crash-isolated behind explicit boundary validation.

### Phased Rollout After `v2.4.15`

- **Phase 1 (v2.5.0-alpha)**: Introduce `packages/tuff-native/tuff-helper` multi-subcommand Rust
  entrypoint wrapping existing `native-ocr` + `native-browser-bridge` crates (zero protocol breaks;
  old binary names become thin dispatch aliases during transition).
- **Phase 2 (v2.5.0-beta)**: Link macOS Swift/ObjC static libraries (`calendar`, `translate`, `ax`)
  into `tuff-helper` via `build.rs` on `darwin/arm64`, migrating `mac-calendar` off `osascript` JXA.
- **Phase 3 (v2.5.0)**: Remove legacy standalone helper binaries from `electron-builder.yml`
  packaging after packaged notarized arm64 + Windows + Linux smoke tests pass.
