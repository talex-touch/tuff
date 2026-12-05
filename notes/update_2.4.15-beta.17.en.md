# Tuff v2.4.15-beta.17 Release Notes

## Summary Notes

- Electron 43.8.13 Zero-Exemption Upgrade, Wave 0/1 Hardening & macOS Apple Silicon-Only Cutover (`#2413`, `#2414`): upgrades Electron to `43.8.13` with zero production audit allowlist exemptions (0 Critical/High advisories), hardens plugin sandboxing, widget provenance, A2A, tool gateway, and voice installer paths, preserves `tuff_native_file_index.node` in release bundles, and transitions macOS support exclusively to Apple Silicon (`arm64`).
- Declarative Plugin UI, Preferences Architecture & 11 Upgraded Plugins (`#2411`): delivers `TuffView` IR, declarative preferences schemas, `PluginPreferencesService`, MenuBar IPC, CoreBox declarative `Detail`/`Grid`/`Form`/`Ticker`/`EmptyState` views, revamped 3-tier `tuff create` scaffolds with manifest validation, and declarative UI + storage-denial resilience upgrades across 11 plugins.
- Third-Party `.tpex` Lifecycle & Official Plugin Consolidation (`#2414`): completes third-party `.tpex` install, update/rollback, secret cleanup on uninstall, and local archive preservation under `os.tmpdir()`, while removing retired `touch-code-snippets` and `touch-text-snippets` placeholders (consolidating official plugins to 39 under `touch-snippets`).
- Startup IPC Race Fix & Search Engine Modularization (`#2414`): resolves the packaged startup race where early renderer requests (`auth:session:get-state`, `herdr:runtime:get-snapshot`) could receive `no_handler` replies before foreground modules finished registering, and extracts telemetry and index-commit dispatchers out of `search-core.ts`.
- Nexus Razor Parity/Hardening & TuffEx `0.9.12`–`0.9.15` (`#2400`, `#2404`, `#2407`, `#2410`, `#2412`, `#2414`): completes `apps/nexus-api` route parity, CSRF same-origin enforcement, admin audit logging, and `nexus-console` CSRF/UI alignment, alongside TuffEx `0.9.15` / multi-framework `0.3.2` (207/207 parity, liquid morph `SurfaceMenu`, submenus, and `DemoStage`).

## What's Changed

- Electron 43.8.13, security hardening & zero-exemption dependency hygiene (`#2413`, `#2414`):
  - Upgrades Electron to `^43.8.13` (patching `GHSA-jr5w-w6x2-84p9`) and updates production dependencies including `cross-spawn@7.1.2`, `vue-i18n`/`@intlify/*@11.4.24`, `nuxt@4.6.4`, `dompurify@3.5.1`, and `hono@4.13.23`, keeping `.github/prod-audit-allowlist.json` at zero exemptions with zero Critical/High advisories.
  - Hardens CoreApp plugin sandbox, widget provenance, A2A, tool gateway, voice installer, and `tuff-cli` packaging hygiene; fixes Windows pnpm v11 `node-gyp` failures in `packages/tuff-native/binding.gyp` and preserves `tuff_native_file_index.node` in packaged builds.
- Startup IPC deferral barrier & CoreApp runtime fixes:
  - Adds a foreground-module readiness barrier (`waitUntilForegroundModulesLoaded`) on `TouchApp` so `channel-core` defers early renderer requests until both window boot and foreground module registration settle, eliminating packaged startup `no_handler` regressions for `auth:session:get-state` and `herdr:runtime:get-snapshot`.
  - Fixes IPC structured-clone errors, dynamic `tfile` root resolution, query leaks, and Surface Escape/focus handling; extracts `SearchTelemetryService` and `SearchIndexCommitDispatcher` from `search-core.ts`.
- Declarative plugin platform & third-party `.tpex` lifecycle (`#2411`, `#2414`):
  - Ships `TuffView` IR, declarative preferences, CoreBox declarative views, and audit fixes across 11 upgraded plugins.
  - Closes third-party `.tpex` install/uninstall secret cleanup and protects user-owned local plugin archives located under `os.tmpdir()` from installer cleanup.
  - Removes retired `touch-code-snippets` and `touch-text-snippets` placeholder directories, consolidating official plugins to `plugins/touch-snippets` (`41 -> 39`).
- Nexus Razor hardening & TuffEx / Intelligence UIKit (`#2400`, `#2404`, `#2407`, `#2410`, `#2412`, `#2414`):
  - Restores active production routes in `apps/nexus-api` (176 routes), adds cookie-auth same-origin CSRF middleware, passkey validation/rate-limiting, and admin audit logging across 11 mutation routes; fixes `apps/nexus-console` CSRF 403 retry, API key display, archived release listing, and post-deletion session cleanup; aligns `apps/tuff-web` legacy redirects and sitemaps.
  - Syncs high-ROI `intelligence-uikit` workflows and ships TuffEx `0.9.12`–`0.9.15` (`TxBorderBeam` upgrade, 5 visual/motion components, liquid morph `SurfaceMenu`, submenus, and `DemoStage`).

## Breaking Changes

- macOS Intel (`darwin/x64`) support is retired starting with `v2.4.15-beta.17`. macOS releases are built, signed, and notarized exclusively for Apple Silicon (`arm64`); Windows and Linux support remains unchanged.
