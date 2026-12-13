# Tuff v2.4.17-beta.2 Release Notes

## Summary Notes

- End-to-End CloudSync Restoration & Hardening (`#2460`): restores all 19 CoreApp/CloudSync endpoints in `apps/nexus-api` (`/api/v1/devices/attest`, `/api/v1/sync/*`, `/api/v1/keys/*`, `/api/v1/quotas*`, `/api/subscription/status`, and `/api/credits/summary`), hardens D1 atomic quota/push accounting, chunk reservations, GC leases, and Nitro Cloudflare streaming request byte limits, and upgrades the CoreApp sync engine and `CloudSyncSDK` for reliable auth refresh and concurrent edit safety.
- Plugin Center Refactor & Install UX Polish (`#2461`): removes the legacy Plugin Docs tab, eliminates tab-switch end-of-animation flicker across Plugin Center views, refactors Published Management and Installed Plugins views, unifies Market action pill sizing and download progress display, and prompts users to enable a plugin immediately after installation or update.
- Workspace Sidebar & Update Lifecycle Fixes (`#2461`): moves the Herdr PTY fallback notice into the Herdr Space yellow info icon popover to keep the sidebar clean, and guards `UpdateService` against stale `UpdateLifecycleConflictError` rejections during manual update checks.

## What's Changed

- CloudSync & CoreApp `nexus-api` route restoration and end-to-end hardening (`#2460`):
  - Restores the 19 CoreApp/CloudSync routes, supporting stores, and CORS allowances (`X-Sync-Token`, `X-Content-Sha256`) in `apps/nexus-api`, backed by a narrow allowlist in architecture guards and end-to-end Miniflare Worker verification.
  - Hardens server-side D1 quota and sync push consistency with atomic batch guards, pending chunk storage reservations, GC claim leases before R2 deletion, recovery rate-limit slot reservation, and pre-buffer Nitro Cloudflare Worker request body size enforcement.
  - Hardens `CloudSyncSDK` (`packages/utils/cloud-sync/cloud-sync-sdk.ts`) and CoreApp `auth` / `sync` modules with abort-aware 401 token refresh, single credential refresh ownership, preservation of pending blob edits across snapshot pulls, unloaded-plugin guards for exact-file deletions, and mutation-version dirty-state tracking.
- Plugin Center UI refactor, install/update prompt, and desktop UX polish (`#2461`):
  - Removes the redundant Plugin Docs tab (`StoreDocs.vue`, redirecting `/store/docs` to `/store`) and replaces abrupt view swaps with a GPU-composited `.store-tab-stage` transition to eliminate the end-of-switch flash.
  - Refactors Published Management (`StorePublisher.vue`) and Installed Plugins (`Plugin.vue`, `PluginListModule.vue`, `PluginItem.vue`) for clearer hierarchy and consistent spacing.
  - Unifies `queued` and `awaiting-confirmation` Market action pill sizing via `StoreInstallButton`, removes the `"下载中"` label during downloads in favor of a progress fill with tabular percentage, and adds a post-install / post-update confirmation prompt (`Enable now` / `Not now`) to activate newly installed or updated plugins directly.
  - Moves the `herdr-core` local PTY fallback notice into the Herdr Space yellow info icon popover (`ShellHerdrSpace.vue`) and ensures `UpdateService.finishCheckWithoutUpdate` handles stale lifecycle state cleanly without surfacing `UpdateLifecycleConflictError`.
