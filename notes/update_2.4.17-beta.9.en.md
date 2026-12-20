# Tuff v2.4.17-beta.9 Release Notes

## Summary Notes

- Release Build Heap Hardening: raises the Node.js V8 heap limit to 8192 MB for `electron-vite build`, `vue-tsc`, and `Build and Release` CI jobs (`Release Quality` and cross-platform packaging), fixing the 4 GB OOM failure that blocked publishing `beta.7` and `beta.8`.
- CoreBox Launcher Widgets & Unified Widgets SDK (`#2490`, `#2492`): ships the opt-in Beta empty-query CoreBox widget row (`betaFeatures.coreBoxWidgets`), 12 built-in host widgets, Settings Widget Gallery with 4 presets and local privacy storage, and the 3-layer `@talex-touch/utils` Launcher Widgets SDK.
- File Index Path Casing & Clipboard Realtime Freshness (`#2493`): preserves real NFC path casing across native FSEvents and recommendation pipelines with legacy self-healing, adds bounded ephemeral thumbnails for Arena-backed images, retains newly downloaded files with old `mtime`, and fixes CoreBox clipboard suffix thumbnail/live-capture freshness.
- Cross-Platform App Prior Catalog, Cross-Space MCP & Dual Top-Bar Menus (`#2494`, `#2495`, `#2496`): delivers the 507-app signed CDN-updatable prior catalog with two-stage `tuff-sorter` ranking, cross-space MCP orchestration and portable mid-session CLI handoff, and dedicated Workspace Context & Session Metrics top-bar menus.

## What's Changed

- Release CI & Build Stability:
  - **8 GB V8 Heap for Typecheck & Vite Packaging**: invokes `vue-tsc` and `electron-vite build` with `--max-old-space-size=8192` in `apps/core-app/package.json` and exports `NODE_OPTIONS=--max-old-space-size=8192` in `.github/workflows/build-and-release.yml` (`release-quality` and all `build-and-release` runners) to prevent Exit 134 OOM crashes during secondary CoreBox bundle builds.
- CoreBox Launcher Widgets (`#2490`, `#2492`):
  - **Widgets Runtime & Gallery**: includes the opt-in CoreBox top widget strip, 12 built-in adapters (`DP7 Surface`), Widget Gallery (`/setting/general?panel=widgets`), and beta-default exports in slim CoreBox entry shims.
- File Preview, Native Indexing & Clipboard Suffix (`#2493`):
  - **Path Casing & Ephemeral Thumbnails**: separates real NFC paths from case-folded comparison keys in `NativeFileArena` FSEvents, native bridge, and recommendation queries; generates bounded LRU thumbnails for Arena-only images; keeps observed downloads with old server `mtime` visible while preserving `modifiedAfterMs` gating on static entries.
  - **Clipboard Capture & Preview Security**: preserves thumbnails in `useClipboardChannel`, captures consecutive distinct images and startup `image/tiff` signatures cleanly, preserves live-change eligibility and timestamps across baseline merges, and rejects symlinked preview ancestors.
- App Prior Catalog, Cross-Space Orchestration & Workspace Header (`#2494`, `#2495`, `#2496`):
  - **App Prior Catalog (`#2495`)**: ships SQLite migration `0062_app_prior_catalog_packs.sql`, signed CDN hot-update runtime, two-stage `tuff-sorter` ranking, cold-start prior grid, and Settings UI controls.
  - **Cross-Space MCP & Workspace Context (`#2494`, `#2496`)**: ships cross-space session MCP tools, portable CLI handoff packets with history sanitization, and the dual Workspace Context & Session Metrics header menus.
