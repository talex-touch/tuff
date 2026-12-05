# Tuff v2.4.15-beta.18 Release Notes

## Summary Notes

- Single-Copy Search Content Storage & Bounded Corrupt Snapshots (`#2416`): eliminates duplicate body writes to `files.content` by storing a SHA-256 `content_hash` in `file_extensions` and hydrating snippets from `search_index` FTS5 alongside a bounded boot-time cleanup pass, shrinking database size by 35.49% in the 120-file (5–30 KB) real libSQL benchmark (`5,320,704 B -> 3,432,448 B`, 0 freelist pages, 0 FTS drift), and caps `.corrupt*` recovery backups to at most the newest snapshot group (A8).
- Main-Process Architecture & Debt Reduction (`#2417`): introduces typed three-state `withOSAdapterResult` in `@talex-touch/utils` (adopted by `PlatformPermissionService` and `AppIndexEvidenceService`), upgrades `ISearchProvider` and `SearchProviderRegistry` with async activation states and retryable backoff, extracts four focused services cutting `app-provider.ts` / `plugin-module.ts` / `plugin.ts` by 1,223 code lines total with tightened `.github/module-size-ratchet.json`, and wires `LibsqlClientRegistry` for DB client/session ownership.
- macOS AX Window Focus, OCR-Translate Fallback Chain & AI Deepening (`#2419`): adds fail-closed per-window macOS AX enumeration and focus with structured Accessibility guidance in `touch-window-manager`, ships the `OCR -> translate` degraded chain (`ocr-text-fallback`), surfaces `#971` MCP disconnect reasons end-to-end in the Home UI, adds ContextHygiene P2/P3 TTL/usage decay and conflict supersession, `#970` tool-retry observability, and AI Wave B SSE/auth/channel matrix regression tests.
- Zero Production Audit Advisories & Engineering Hygiene (`#2418`): clears `pnpm audit --prod` advisories down to `0` (`5 -> 0` with zero exemptions), fixes three drifted packaged/visible probes (`#1775`), hardens `ensure-node-pty-helper.cjs` (`#1843`), aligns `apps/core-app/eslint.config.mjs` with zero-warning CI checks, and adds `.katex-base` CSS compatibility fallback in TuffEx MarkdownEditor.

## What's Changed

- Search storage single-copy deduplication & recovery hygiene (`#2416`):
  - Commits file content once via `search_index` FTS5 and records a `content_hash` digest inside `file_extensions` within the same `BEGIN IMMEDIATE` transaction while keeping `files.content` null for new rows and backward-compatible on reads.
  - Adds `FileProviderSingleCopyContentCleanupService` to incrementally migrate legacy `files.content` rows in 200-row pages only after verifying FTS5 presence, preventing startup stalls.
  - Prunes older `.corrupt*` database snapshot groups in `SearchIndexWriter`, retaining only the latest group.
- Main-process SRP splits, OS adapter contract & DB session registry (`#2417`):
  - Adds `withOSAdapterResult` (`supported` / `degraded` / `unsupported` + `reasonCode` / `recovery`) and consolidates `PlatformPermissionService` platform branches alongside updated `platform-branch-inventory.md` metrics.
  - Introduces explicit `SearchProviderRegistry` lifecycle states (`registered`, `loading`, `ready`, `degraded`, `stopped`, `destroyed`) and async `onActivate` / `onDeactivate` hooks with degraded startup retries.
  - Extracts `AppIndexEvidenceService`, `AppResolutionRetryService`, `PluginHostSupportService`, and `PluginStorageFileService` with tightened ratchets, and adds `LibsqlClientRegistry` session ownership tracking in `database/index.ts`.
- macOS AX focus, OCR-translate chain, MCP disconnect UI & AI hygiene (`#2419`):
  - Implements stable-identity per-window macOS Accessibility enumeration and focus (`fail closed` without array-index fallback), registers canonical `PLUGIN_BLOCKED_REASONS.PERMISSION_REQUIRED`, and updates `touch-window-manager` to present actionable Accessibility permission recovery in both list and action flows.
  - Ships `ocr-translate-fallback.ts` with explicit `translationMode: 'ocr-text-fallback'` (never mislabeled as layout-preserving `image.translate.e2e`), capability-binding-restricted fallback routing, `allowConfiguredFallback: false` enforcement across both unavailable and failure branches, `languageHints` mapping, and accurate local-system channel tracking.
  - Propagates `#971` MCP tool disconnect reasons through `ToolRegistry` -> `PiAgentRuntimeHost` -> `HomeMessageRow.vue` / `HomePreviewActivity.vue`, extends `ContextHygiene` with P2/P3 decay, conflict-key persistence, and tombstone-safe supersession, adds `#970` retry logging, and locks AI Wave B SSE/auth/channel coverage.
- Dependency security, probes, ESLint tightening & build heap fix (`#2418`):
  - Updates `glob@^14.0.6`, `readdir-glob@^4.0.0`, `katex@0.18.10`, `mermaid@^12.4.1`, and `@sentry/nuxt@10.65.0` to achieve 0 production audit advisories with 0 allowlist exemptions.
  - Raises the default V8 build heap limit from `6144` to `8192` MB in `build-target.js` and `build-and-release.yml` to prevent bundler chunk OOM, hardens `ensure-node-pty-helper.cjs` (`0o777 -> 0o755` normalization + `EROFS` fallback), fixes drifted probe selectors/channels (`#1775`), promotes `core-app` ESLint rules to `--max-warnings=0`, and checks `.katex-base` stylesheet compatibility before enabling KaTeX HTML in `TxMarkdownEditor`.
