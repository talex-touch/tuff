# Tuff v2.4.17-beta.8 Release Notes

## Summary Notes

- Top-Bar Dual Workspace Context & Session Metrics Icons (`#2496`): replaces the legacy overflow turn-info menu across Home and the top tab strip with dedicated Workspace Context & Actions (host/folder reveal, local editor detection & launch, package & SQLite-persisted custom project scripts, Git branch/worktree/commit/PR status & initialization, context meter, and remote Herdr isolation) and Session Token Totals (`TxAiTurnMetricsCard`) controls.
- Cross-Space MCP Parity & Seamless Mid-Session CLI Handoff (`#2494`): expands orchestrator MCP tooling (`tuff_project_list`, `tuff_session_list/search/read/wait/configure`, `freshContext`) with strict environment-scoped authorization, and introduces portable cross-vendor handoff packets, per-session watermarks, Pi history sanitization, and inline provider-switch boundary chips.
- Cross-Platform App Prior Catalog & Two-Stage Ranking (`#2495`): adds a signed CDN-updatable app prior and semantic catalog runtime backed by SQLite, two-stage `tuff-sorter` ranking with experience-first cold-start recommendations, and dedicated App Prior Ranking settings and IPC controls.
- File Index Path Casing & Clipboard Realtime Freshness (`#2493`): preserves real NFC path casing across native FSEvents and recommendation pipelines with legacy entry self-healing, adds bounded ephemeral image thumbnails and observed-download retention, and stabilizes clipboard thumbnail/capture freshness.

## What's Changed

- Top-Bar Dual Workspace Context & Session Metrics Menus (`#2496`):
  - **Workspace Context Host & SDK**: adds `WorkspaceGitEvents.{init, workspaceContext, openInEditor}` with host-only handlers, installed editor discovery and unbuffered `spawn` launching, package-manager `run` script discovery, hardened `isConfirmedNonGitDirectory` probe checks for malformed/broken/bare Git states, and SQLite-backed `StorageList.WORKSPACE_PROJECT_SCRIPTS` persistence.
  - **Dual-Icon Header & Terminal Safety**: retires `HomeTurnInfoMenu.vue`, mounts `HomeWorkspaceContextMenu` and `HomeSessionMetricsMenu` (reusing exported `TxAiTurnMetricsCard`) in both `HomeTopBar` and `BrowserTabStrip`, isolates remote Herdr sessions from local probes/actions, and fails closed on missing or unrepresentable terminal `cwd`.
- Cross-Space MCP Orchestration & Mid-Session CLI Handoff (`#2494`):
  - **Cross-Space Session MCP Controls**: adds `tuff_project_list`, `tuff_session_search`, `tuff_session_wait`, `tuff_session_configure`, and `freshContext` support with environment/project scope enforcement, secret-safe redacted search/read outputs, and reactive wait wakeups.
  - **Portable CLI Handoff & History Sanitizer**: delivers deterministic cold/warm A→B→A CLI handoff, watermark tracking, cross-vendor thinking/signature cleaning in `pi-history-sanitizer`, and inline provider-handoff boundary chips in Home conversation rows.
- Cross-Platform App Prior Catalog, Two-Stage Ranking & Signed CDN Hot-Update (`#2495`):
  - **Catalog Core & SQLite Runtime**: ships `@talex-touch/utils` cross-platform prior/semantic catalog rules, `0062_app_prior_catalog_packs.sql` SQLite storage, signed CDN hot-update background sync, and monthly refresh governance checks.
  - **Two-Stage Ranking & Settings**: integrates prior context into `tuff-sorter` two-stage ranking and cold-start recommendation grids alongside typed transport events and Settings UI controls.
- File Index Real Path Casing & Clipboard Realtime Freshness (`#2493`):
  - **Native File Index & Recommendations**: preserves NFC casing end-to-end across `NativeFileArena` FSEvents, native bridge, and recommendation queries, adds bounded ephemeral thumbnails, and retains newly downloaded files with preserved old mtimes via an observed-files ring buffer.
  - **Clipboard Capture & Preview Hardening**: preserves clipboard thumbnails in `useClipboardChannel`, fixes consecutive image captures and live change eligibility across baseline merges, and rejects symlinked preview ancestors.
