# Tuff v2.4.16-beta.4 Release Notes

## Summary Notes

- Plugin Feature Global Shortcuts & CoreBox UI-Mode Isolation (`#2443`): adds configurable `toggle`, `activate`, and `event` shortcut trigger modes (defaulting UI and box features to `toggle`, while `event` dispatches shortcut context directly to plugins), syncs provider activation state as executable `TuffItem` entries to CoreBox, cancels pending searches on external activation, and suppresses global search snapshots and ghost completion while a plugin `webcontent` view is active.
- High-Risk `window.widget` Permission Consent & Overlay Surface Fix (`#2443`): replaces hardcoded in-process widget plugin whitelists and install-source locks with an explicit high-risk `window.widget` permission gate featuring live grant/revoke restoration and async revocation-race guards, unblocking updates for plugins such as `touch-snippets`; fixes TuffEx `.tx-base-surface` CSS specificity so `TxFlipOverlay`, `TxModal`, and `TxCommandPalette` backdrop surfaces never collapse to transparent backgrounds.
- Lightweight `json-formatter` on `TxCodeEditor` & Clearer Static Scan Limit Errors (`#2443`): migrates `json-formatter` from Monaco Editor to `@talex-touch/tuffex` `TxCodeEditor` (CodeMirror 6) with Code/Tree preview, MutationObserver scroll sync, and gated `clipboard.read` paste, shrinking the `.tpex` package from ~14 MiB to ~1.04 MB; splits total-byte scan overflow from generic scan blocks with accurate single-file and total-size messages.

## What's Changed

- TuffEx overlay surface layering (`#2443`):
  - Moves `.tx-base-surface { position: relative }` into `:where(.tx-base-surface)` so host backdrop layers stay anchored regardless of CSS chunk load order, and qualifies overlay surface selectors in `TxFlipOverlay`, `TxModal`, and `TxCommandPalette` with regression test coverage.
- In-process widget high-risk permission lifecycle (`#2443`):
  - Registers high-risk, non-default-granted `window.widget` in `@talex-touch/utils` permission registry, `PermissionGuard`, `scripts/validate-plugins.mjs`, and CoreApp permission UI/locales, and declares it in `touch-intelligence` and `touch-translation`.
  - Removes hardcoded `TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES` whitelist and install provenance locks in `widget-manager`, `plugin-resolver`, `dev-plugin-installer`, and renderer `widget-registry`, enforcing fail-closed manifest declaration + runtime grant checks with `permission-granted` provenance.
  - Emits `permissionIds` in `PermissionGrantedEvent` across single, multiple, and session grants so re-granting `window.widget` restores widgets live, and revalidates consent + per-plugin release generation after every `await` in `WidgetManager` to prevent mid-compile registration races after revocation.
- CoreBox global feature shortcuts & UI-mode search suppression (`#2443`):
  - Adds `FeatureShortcutMode` (`toggle` | `activate` | `event`), `TuffQuery.shortcut`, and `CoreBoxEvents.provider.activationChanged`.
  - Syncs `pluginFeaturesAdapter.createTuffItem` activations into CoreBox before/after opening `webcontent` or `push` features (with rollback on `null` view load, thrown error, or `accepted: false`), defaults UI/box features to `toggle`, and exposes `event` mode for plugin-driven SDK logic.
  - Suppresses global search requests, clears `loading`, and hides completion text when `hideResults: true` is active; calls `cancelPendingSearch()` before applying external activations so late empty-query snapshots cannot overwrite shortcut activations.
- `json-formatter` migration & `.tpex` scan-limit clarity (`#2443`):
  - Replaces `monaco-editor` with `@talex-touch/tuffex/code-editor` (`TxCodeEditor`) plus bundled `icon` and `code-editor` stylesheets, preserving JSON/YAML linting, diff editing, scroll sync via `MutationObserver`, capture-phase `clipboard.read`-gated paste, and automatic Code-mode reset when switching to XML output (~1.04 MB `.tpex`, passes static scan without waivers).
  - Emits `PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED` on total-byte overflow in `scanPluginPackage` (retaining `PLUGIN_SCAN_INPUT_LIMIT_EXCEEDED` for file count) and maps both single-file (`2 MiB`) and total-size (`16 MiB`) limits cleanly across store and local drop-install error flows.
- Test stability (`#2443`):
  - Replaces `setImmediate` spin waits in `file-provider-native-index-service.full-scan.test.ts` with deterministic Promise barriers.
