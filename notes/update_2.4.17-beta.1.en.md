# Tuff v2.4.17-beta.1 Release Notes

## Summary Notes

- `stage` Beta Channel Caught Up to the `v2.4.16` Stable Baseline: opens the `v2.4.17` pre-release cycle carrying the full `v2.4.16` release baseline, including the rotated `nexus-plugin-attestation-2026-12` official plugin trust root (`#2452`), the complete 5-vertical TuffEx publish chain and isolated `/v1` docs preview (`#2454`), the restored classic dark Nexus Console auth UI (`#2451`), and native file-index CI timing stability fixes (`#2455`).
- Cloudflare Production Topology Consolidated from 6 Workers to 2 (`#2456`): unifies public SSG web/docs (`apps/tuff-web`), Console SPA (`apps/nexus-console`), and Nitro API (`apps/nexus-api`) under a single `tuff-nexus-api` Worker on `tuff.tagzxia.com/*`, keeps `tuffex-docs` as the dedicated root SSG Worker on `tuffex.tagzxia.com` with CORS-enabled search indexes, and consolidates all four scheduled tasks onto a single `*/5 * * * *` cron trigger with per-task leases and error isolation.
- Retired Legacy `apps/nexus` Monolith, Root `wrangler.toml`, and Internal Console Redirect Hop (`#2457`): removes ~332k lines of retired monolith code and 386 legacy lockfile packages (eliminating transitive `glob@11.1.0`), migrates applicable Intelligence unit tests into `apps/nexus-api` and plugin SDK examples into `apps/tuff-web/examples/`, and fetches `/_console` directly in `consoleSpa.ts`.

## What's Changed

- Cloudflare Workers 6-to-2 consolidation and single-cron task isolation (`#2456`):
  - Adds unified Cloudflare static asset staging (`stage-unified-cf-assets.mjs`) and Console SPA shell middleware (`console-spa.ts`) in `apps/nexus-api`, serving public SSG pages and `/tuffex* -> https://tuffex.tagzxia.com/*` 301 redirects directly at the edge while routing `/api/*` and Console prefixes through `run_worker_first`.
  - Consolidates `maintenance:asr`, `exchange:refresh`, `maintenance:retention`, and `maintenance:privacy-deletions` onto a single `*/5 * * * *` Cloudflare Cron Trigger within the Free-plan 5-cron account cap, preserving 5-minute ASR settlement recovery while self-gating lower-frequency tasks via TTL/D1 leases and isolating task errors from the shared `waitUntil` aggregate.
  - Promotes `apps/tuffex-docs` to a single root-base `tuffex-docs` Worker on `tuffex.tagzxia.com`, emits `Access-Control-Allow-Origin: *` for `/search-index.*.json` and `/llms.txt`, and makes TDS Inspector primitive links base-path-aware.
- Legacy `apps/nexus` removal, workspace slimming, and canonical `/_console` fetch (`#2457`):
  - Deletes `apps/nexus/`, legacy root `wrangler.toml`, unused `patches/nitro-cloudflare-dev@0.2.2.patch`, `scripts/patch-nuxt-content-serialize.mjs`, and `scripts/nexus-dev-supervisor.mjs`, pruning 386 legacy packages from `pnpm-lock.yaml` (removing transitive `glob@11.1.0`) and removing unused `better-sqlite3` and `unrs-resolver` entries from `allowBuilds`.
  - Migrates `asrTranscriptionService.test.ts`, `sceneOrchestrator.billing.test.ts`, and `tuffIntelligenceProviderAdapters.test.ts` to `apps/nexus-api/server/utils/` with updated Intelligence CI gates, moves plugin SDK examples to `apps/tuff-web/examples/`, and retargets TuffEx package-size import audits to `apps/tuff-web/app` and `apps/nexus-console/src`.
  - Updates `CONSOLE_SPA_SHELL_ASSET_PATH` in `apps/nexus-api/server/utils/consoleSpa.ts` from `/_console/index.html` to `/_console` so `ASSETS.fetch()` resolves the Console SPA shell directly under `html_handling: "drop-trailing-slash"` without an internal 307 hop.
- Beta channel catch-up (`#2451`, `#2452`, `#2453`, `#2454`, `#2455`):
  - Fast-forwards `stage` through the complete `v2.4.16` stable baseline so beta testers upgrading from `v2.4.16-beta.4` receive the rotated plugin trust root and all recent fixes in a clean lineage.
