# Tuff v2.4.15-beta.16 Release Notes

## Summary Notes

- Secret Vault Broker Phase 1, A2A Host & 5-Launcher Import (`#2377`, `#2389`): adds the main-process Secret Vault Broker (`0059_secret_vault`, encrypted storage, loopback bridge, blind runner, redactor, Settings UI, and zero-plaintext `tuff vault` CLI), wires `a2a-host` into startup/SDK/Settings UI with loopback interop tests, and ships the 5-launcher import engine (Alfred, Raycast, uTools, Rubick, HapiGo).
- Memory Governance P2, Agent Runtime Recovery & Main-Process Decoupling (`#2349`, `#2368`, `#2374`, `#2386`, `#2389`): adds `0058_intelligence_memory_scope_ref` workspace/project scoped memory isolation, converges `AppProvider` mutations onto `AppIndexPersistenceService` (R9), decouples main-process modules into a strict lower-triangular 8x8 axiomatic design matrix, adds the bounded Working trace panel, and recovers agent runtime SQLite startup and file-index watch loops.
- Security Hardening, Store Redesign & CoreBox M3 (`#2355`–`#2361`, `#2366`–`#2367`, `#2370`, `#2372`–`#2373`, `#2385`): hardens plugin/IPC/SSRF/SQLite/native/widget-sandbox/CSP boundaries across CoreApp, Nexus, and shared packages; unifies the CoreBox M3 footer with MetaK and plugin README tabs; redesigns Store with default GitHub/NPM sources and SDK unbundling; scopes browser workspace tabs by Space; and bumps `cross-spawn` to `7.1.0`.
- Nexus Razor Decoupling, Console & i18n Cleanup (`#2362`, `#2369`, `#2371`, `#2389`): splits Nexus into `nexus-api`, `tuff-web`, and `nexus-console` Workers; moves AI provider configuration to a live-testable drawer; resolves query-string console route redirect loops; and removes Chinese `t()` fallbacks in Nexus with a CJK coverage guard.
- TuffEx Multi-Framework Suite (`0.9.7`–`0.9.11`), TuffEx Docs SSG & OIDC Publishing (`#2343`–`#2348`, `#2350`–`#2353`, `#2363`–`#2365`, `#2378`–`#2384`, `#2387`–`#2388`): delivers 99/99 Basics Suite and Pro Suite in React and Web Components, ships `TxDeviceMockup`, `TxDistortionWave`, `TxVoiceRing`, `TxPixelField`, `TxMotionButton`, `TxMetricCard`, `TxNeonText`, and `TxDataMosaic`, splits TuffEx docs into Nuxt SSG at `/tuffex/*`, moves TuffEx npm publishing to OIDC-only trusted publishing, and resolves Linux release AppImage smoke path extraction.

## What's Changed

- Wave 2 convergence: Secret Vault Broker Phase 1, A2A Host, 5-Launcher Import, Memory P2, Nexus i18n & Indexing R9 (`#2377`, `#2389`):
  - Implements Secret Vault Broker Phase 1 (`0059_secret_vault` SQLite tables, encrypted `crypto-store`, loopback `bridge-server`, isolated `prompt-window`, `blind-runner`, `env-file-writer`, output `redactor`, `SettingSecretVault.vue`, MCP vault isolation tests, and thin zero-plaintext `tuff vault` CLI); packaged/interactive OS-level acceptance remains tracked in `docs/engineering/reports/wave2-release-readiness-2026-12-01.md`.
  - Wires `a2a-host` into CoreApp startup, typed renderer SDK (`use-a2a-host-sdk`), `SettingA2aHost.vue`, and loopback interop tests; converges external CLI runtime sessions, turn metrics, and `LocalKnowledgeEngine` local embedding hybrid recall.
  - Ships discovery, parsers, target writer, typed SDK, and `SettingLauncherImport.vue` for importing workflows/snippets/quicklinks from Alfred, Raycast, uTools, Rubick, and HapiGo.
  - Adds `0058_intelligence_memory_scope_ref` migration enforcing fail-closed workspace/project scope isolation, atomic replace, and tombstone preservation.
  - Removes Chinese `t()` fallback strings across Nexus, backfills translation keys, and enforces the CJK fallback coverage guard.
  - Converges `AppProvider` DB mutations onto typed `AppIndexPersistenceService` (R9) while keeping `app-provider.ts` under the module size ratchet.
- CoreApp architecture, startup recovery & runtime stability (`#2349`, `#2366`–`#2368`, `#2372`–`#2374`, `#2386`):
  - Decouples main-process modules into a strict lower-triangular 8x8 MIT Axiomatic Design matrix (`secret-vault` in DP2 Security, `launcher-import` in DP5 Plugin, zero upper-triangular dependencies).
  - Recovers agent runtime SQLite busy states at startup, preserves installed CLI profiles, stops build-output file-index watch storms, eliminates `beforeunload` storage save storms, and enriches event-loop lag attribution.
  - Adds bounded Working trace panel with streaming tool/markdown/effort updates, scopes browser workspace tabs per Space with hardened workspace file previews, unifies the CoreBox M3 footer with MetaK and `TxTabs` README pane, and ships the redesigned Store with default GitHub and NPM Registry sources.
- Security hardening across CoreApp, Nexus, plugins & CI (`#2355`–`#2361`, `#2385`):
  - Hardens plugin isolation, network SSRF checks, updater handoff, archive extraction, IPC guards, AI/CLI/MCP boundaries, SQLite/WAL, BoxTool launch/search paths, native capabilities, voice runtime, clipboard, widget sandbox/CSP/SVG sanitization, and Nexus auth/device binding/billing/admin controls.
  - Bumps `cross-spawn` to `7.1.0` for `GHSA-ghv9-86vm-4v8m`.
- Nexus Razor decoupling & Console updates (`#2362`, `#2369`, `#2371`):
  - Decouples Nexus into `nexus-api`, `tuff-web`, and `nexus-console` Cloudflare Workers, switches AI provider config to a drawer with model fetch/live test and protocol auto-adaptation, and eliminates query-string console 404 locale redirect loops.
- TuffEx (`0.9.7`–`0.9.11`), TDS CI gate, TuffEx Docs & release infrastructure (`#2324`, `#2343`–`#2348`, `#2350`–`#2353`, `#2363`–`#2365`, `#2378`–`#2384`, `#2387`–`#2389`):
  - Ships 99/99 Basics Suite and Pro Suite across `tuffex-core`, `tuffex-react`, and `tuffex-wc`, plus `TxDeviceMockup`, `TxDistortionWave`, `TxVoiceRing`, `TxPixelField`, `TxMotionButton`, `TxMetricCard`, `TxNeonText` (`0.9.10`), and `TxDataMosaic` (`0.9.11`).
  - Splits TuffEx documentation into Nuxt SSG under `/tuffex/*`, adds TDS CI token gate and shared theme SDK, migrates TuffEx npm publishing to OIDC-only trusted publishing with auto-resolving token watch alerts, and resolves `APPIMAGE` via `realpath` prior to extraction in the Linux release smoke job.
