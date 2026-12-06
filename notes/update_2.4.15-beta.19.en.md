# Tuff v2.4.15-beta.19 Release Notes

## Summary Notes

- CoreBox Empty-Query Recommendation Freshness & Native FSEvents Refresh (`#2421`): prevents older unused applications from starving newly created screenshots/files in exploration slots, wires a 3-second fast invalidation lane for real macOS native FSEvents deltas (including two-step zero-byte screenshot flushes), and preserves empty-query focus during refreshes.
- Plan C NUL-Byte Cleanup Hardening, Enrichment Cooldown & Packaged Probes (`#2422`, `#2423`): reads and hashes legacy `files.content` via `hex(CAST(f.content AS BLOB))` and `Uint8Array` digests so embedded NUL-byte rows migrate cleanly with an `unmatched === 0` version guard and `document-locators` readiness gating; stops idle zero-row startup probes from arming the 45-second enrichment cooldown so post-rollback `content_hash` enrichment starts immediately.
- Rust Screenshot Compose Quality & Overlay UI Polish (`#2423`): upgrades Rust `compose` rounded corners, borders, and inner shadows to O(perimeter) anti-aliased signed-distance-field rendering; resolves Retina 2x annotation canvas scaling, replaces Electron-unsupported `window.prompt()` with an inline canvas text input, restores Undo/Redo button reactivity and single-entry move history, wires all advertised annotation shortcuts and Shift snapping, and prevents loupe/toolbar/badge edge clipping.

## What's Changed

- CoreBox recommendations & macOS native file index deltas (`#2421`):
  - Admits exploration candidates ordered by `firstSeenAt` descending with a 48-hour cold-start tie-break so fresh screenshots and downloads are not displaced by older unused apps.
  - Adds `NativeFsDeltaSummary` in `NativeIndexFsEventsController` and a 3-second `freshFileCommitInvalidation` lane in `SearchIndexCommitDispatcher` to catch two-step 0-byte screenshot creation within the 60-second settle window while keeping deletes, logs, and old-file edits quiet.
  - Eliminates a same-second Drizzle cache invalidation race and preserves empty-query focus in `useSearch.ts`.
- Plan C storage cleanup, enrichment pacing & packaged probes (`#2422`, `#2423`):
  - Hardens `FileProviderSingleCopyContentCleanupService` with `hex(CAST(f.content AS BLOB))` reads, `unmatched === 0` v1 freeze guard, `document-locators` readiness checks with bounded unref retry, and coordinated deferred `boot-check` compaction.
  - Updates `FileProviderEnrichmentResumeService` so empty startup probes (`scheduled === 0`) do not burn the 45-second round cooldown, allowing immediate enrichment after base-scan commits (plus at most one immediate follow-up on mid-probe arrivals).
  - Includes `file_extensions` in `search-split-app-evidence.ts` quiescence progress, propagates canonical explicit watch roots for path rebasing, and filters overlay windows out of `login-recovery-probe`.
- Rust screenshot compose & overlay editor polish (`#2423`):
  - Rewrites `apply_effects` in `packages/tuff-native/native-screenshot/src/compose.rs` using an O(perimeter) rounded-rectangle SDF for smooth sub-pixel anti-aliased corners, borders that wrap cleanly around rounded corners without double-blending square corners, quadratic inner shadow falloff, and zeroed RGB on transparent pixels.
  - Refines `ScreenshotOverlay.vue` and extracts `screenshot-overlay-helpers.ts`: sizes the inline edit container in local DIP while preserving full Retina backing resolution and scaled stroke/font/mosaic/hit-test metrics; adds an inline floating text `<input>` replacing `window.prompt()`; adds reactive revision tracking for Undo/Redo buttons; previews drags and records one undo entry per completed move while ignoring zero-span clicks; guards editable controls from global hotkeys; wires `V/R/O/A/L/P/T/M`, `Shift` 15-degree/1:1 constraints, `Cmd/Ctrl+C/S`, and double-click confirm; corrects edge pixel sampling and color readout in the magnifier loupe; adds `ResizeObserver`-backed toolbar sizing, top-edge style capsule/badge flipping, `0/8/16px` corner-radius presets with live preview, and copy confirmation feedback.
- Release documentation & backlog sync (`#2422`, `#2423`):
  - Aligns README, audit, and roadmap records with the macOS Apple Silicon (`arm64`) policy, hosted SLSA OIDC provenance verification, and Nexus Razor production route counts, and logs single multi-call `tuff-helper` consolidation (retaining `Tuff.app` as the sole macOS TCC permission owner) in `TODO-BACKLOG-LONG-TERM.md`.
