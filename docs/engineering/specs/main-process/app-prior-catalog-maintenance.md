# App Prior & Semantic Catalog Monthly Maintenance Handbook

> Purpose: Operational governance, 30-day AI refresh SOP, negative-control collision checklist, zero-vocabulary-loss verification, and signed CDN / offline baseline sync runbook for `AppPriorCatalog`.
> Related specs:
> - [app-prior-catalog-ranking-prd.md](../../../plan-prd/03-features/search/app-prior-catalog-ranking-prd.md)
> - [app-semantic-catalog-contracts.md](./app-semantic-catalog-contracts.md)
> - [recommendation-freshness-contracts.md](./recommendation-freshness-contracts.md)
> - [search-hotpath-contracts.md](./search-hotpath-contracts.md)
> - [PRD-QUALITY-BASELINE.md](../../../plan-prd/PRD-QUALITY-BASELINE.md) (§4.10)
> - [catalog-service-boundary.md](../../catalog-service-boundary.md)
> - [AGENTS.md](../../../../AGENTS.md) (`## Standing Maintenance Cadences`)

## Status Board (Machine-Parsed Source of Truth)

The table below is parsed by [scripts/check-app-catalog-freshness.mjs](../../../../scripts/check-app-catalog-freshness.mjs) (`pnpm check:app-catalog-freshness`) and verified against `packages/utils/search/app-catalog/catalog-meta.ts` whenever that file exists. Keep keys and ISO dates (`YYYY-MM-DD`) strictly synchronized.

| Field | Value |
| --- | --- |
| `catalogVersion` | `1` |
| `revision` | `2026-12` |
| `lastReviewedAt` | `2026-12-19` |
| `nextReviewDueAt` | `2027-01-18` |
| `reviewCycleDays` | `30` |
| `hotUpdateRepo` | `talex-touch/tuff-app-catalog` |
| Built-in offline baseline | `packages/utils/search/app-catalog/` (`catalog-meta.ts` + `category-vocabulary.ts` + 8 domain `shards/*.ts`) |
| CDN mirror chain | Primary Tuff/Cloudflare CDN (`cdn.tuff.tagzxia.com`) → jsDelivr (`@dist`) → GitHub Raw (`dist`) |

## AI Reminder Trigger Contract

- Whenever the current UTC date is `>= nextReviewDueAt` (every **30 days**), AI agents MUST follow [AGENTS.md](../../../../AGENTS.md) (`## Standing Maintenance Cadences`) and concisely remind the user to run the monthly refresh SOP below.
- Never start unrequested catalog edits automatically; wait for user confirmation, then create a dedicated task branch `task/chore/app-catalog-refresh-YYYY-MM` from `origin/master`.
- Run `pnpm check:app-catalog-freshness` (non-blocking exit 0 on PRs) locally and `pnpm check:app-catalog-freshness -- --strict` in scheduled monthly CI (exits 1 when overdue so GitHub Actions can open a refresh reminder issue).

## Monthly AI Refresh SOP (8 Steps)

1. **Incremental App Discovery (Past 30 Days)**
   - Audit emerging or fast-growing desktop apps across **macOS (`arm64`)**, **Windows**, and **Linux**, spanning all 7 region buckets (`GLOBAL`, `CN`, `HK_TW`, `US_GLOBAL`, `JP`, `KR`, `EU`) and all 7 persona profiles (`general`, `developer`, `designer`, `product_ops`, `creator`, `student_researcher`, `gamer_entertainment`).
   - Prioritize high-frequency categories: AI coding/assistants, IDEs, terminals, browsers, IM/meetings, design/creative tools, office/notes, media, and daily system utilities.
   - Add new entries into the matching shard under `packages/utils/search/app-catalog/shards/` (and the corresponding JSON shard in `talex-touch/tuff-app-catalog`).

2. **Rename & Cross-Platform Identity Drift Audit**
   - Verify identifiers for flagship apps that renamed packages, executables, or distribution formats:
     - **macOS**: reverse-DNS `bundleIds` and `.app` `appNames` (e.g. Setapp / Homebrew Cask variants).
     - **Windows**: exact `.exe` `executables` (e.g. WeChat 4.x `Weixin.exe` alongside legacy `WeChat.exe`), Microsoft Store / MSIX `aumids`, and Start Menu `shortcutNames`.
     - **Linux**: XDG `.desktop` IDs, Flatpak reverse-DNS IDs (e.g. `com.slack.Slack`, `md.obsidian.Obsidian`), Snap IDs, and executable `binaries`.
   - Retain legacy identifiers alongside new ones so users who have not upgraded the third-party app still match reliably.

3. **Weight Recalibration & Deprecation Lifecycle**
   - Review `globalBase`, `platforms`, `regions`, and `personas` scores (all strictly bounded in `[0, 100]`; set unsupported platforms to `0` or omit).
   - For declining, rebranded, or sunset apps, lower prior weights and mark `status: 'deprecated'` with `replacedBy: '<canonicalId>'`. Keep historical proper-noun aliases intact so users searching legacy names never lose recall.
   - Spot-check ranking invariants: CN general (`WeChat`/`QQ`/`WPS` > `WhatsApp`/`Slack`), US developer (`Slack`/`VS Code`/`Cursor` > `WeChat`/`QQ`), designer (`Figma`/`Photoshop` > `Font Book`/`VLC`), JP (`LINE`), KR (`KakaoTalk`/`Bandizip`), win32 (`Everything`/`7-Zip`/`PotPlayer`), linux (`Konsole`/`GIMP`/`LibreOffice`).

4. **Zero-Vocabulary-Loss Verification**
   - Enforce [app-semantic-catalog-contracts.md](./app-semantic-catalog-contracts.md):
     - No word placed in the wrong locale array (`en` / `zh` / `ja` / `ko`).
     - Zero trailing-`s` entries in `NON_PLURALIZABLE_ALIASES`.
     - Mechanically verify `old-alias-set ⊆ new-alias-set` against the committed baseline before any release (commands below).

5. **Negative-Control Collision & Matcher Safety Regression**
   - Run the full negative-control collision suite below.
   - Confirm no bare generic single-token needles (`mail`, `warp`, `spark`, `arc`, `rio`, `wave`, `kitty`, `cmd`, `wt`, `hyper`) are introduced without platform qualification or explicit `excludeNeedles`.
   - Confirm matcher never reads parent directory path segments or free-text `description`.

6. **Bump Version, Dates & Revision Log**
   - Increment `catalogVersion` monotonically (`v(N) -> v(N+1)`).
   - Set `revision` to `YYYY-MM`, `lastReviewedAt` to today (`YYYY-MM-DD`), and `nextReviewDueAt` to `lastReviewedAt + reviewCycleDays` (30 UTC days).
   - Update ALL three places atomically:
     1. Status Board table at the top of this file;
     2. `packages/utils/search/app-catalog/catalog-meta.ts`;
     3. Revision Log table at the bottom of this file.
   - Run `pnpm check:app-catalog-freshness -- --strict` to confirm zero drift and green status.

7. **Publish Signed Hot-Update Pack (`talex-touch/tuff-app-catalog`)**
   - Follow the CDN publish steps below to open a PR in `talex-touch/tuff-app-catalog`, pass CI validation, sign `v1/latest.json` with the release signing key (`keyId: 'release-v1'`, verified by [release-signing-public.pem](../../../../apps/core-app/resources/keys/release-signing-public.pem)), publish the content-addressed pack `v1/packs/<catalogVersion>/<payloadSha256>.json`, and verify all 3 CDN mirrors serve matching bytes and valid `ETag` / `304` responses.

8. **Sync Built-In Offline Baseline into Main Repo (`talex-touch/tuff`)**
   - Sync the verified catalog snapshot into `packages/utils/search/app-catalog/` on branch `task/chore/app-catalog-refresh-YYYY-MM`.
   - Run scoped tests, typecheck, lint, and `pnpm check:app-catalog-freshness -- --strict`, then open a PR into `master` so the next CoreApp release ships the updated offline baseline (`effectiveCatalog = max(builtinBaseline, verifiedRemote)` prevents any downgrade).

## Negative-Control Collision Checklist

Every monthly refresh MUST verify that none of the following non-matching apps false-match unrelated catalog entries:

| Synthetic / Real Probe App | Forbidden False Match | Guard Rule Enforced |
| --- | --- | --- |
| `Cloudflare WARP` (`com.cloudflare.1dot1dot1dot1.macos`, `Cloudflare WARP.exe`) | `app.dev.warp` (Warp Terminal) | `excludeNeedles` (`cloudflare warp`) + platform-qualified `bundleId` / basename |
| `Spark AR Studio` / `Apache Spark` | Spark Mail (`email` category) | Never use bare `spark` needle; qualify by bundleId / full app name / `excludeNeedles` |
| `Mailchimp` | Apple Mail / generic `email` | Never use bare `mail` single-token needle; bind proper-noun aliases to `com.apple.mail` |
| `Angry Birds Rio` | `app.dev.rio` (Rio Terminal) | Never use bare `rio` needle; require exact terminal basename / desktopId / bundleId |
| `HyperX NGENUITY` | `app.dev.hyper` (Hyper Terminal) | Exact token boundary + qualified terminal identifier (`co.zeit.hyper` / `Hyper.app`) |
| `/Users/tim/Applications/MyApp.app` (displayName `MyApp`) | `app.im.tim` (Tencent TIM) | Matcher inspects identity fields only; parent directory segments and free-text `description` are never matched |
| `Arc Raiders` / `The Unarchiver` | `app.browser.arc` (Arc Browser) | Qualified `company.thebrowser.Browser` / `Arc.app` / `Arc.exe` — never bare `arc` |
| `Hello Kitty` / `Wavebox` / unrelated `cmd`/`wt` helpers | `kitty` / `wave` / `cmd` / `wt` terminals | Platform-scoped Tier 1 (`bundleId`/`aumid`/`desktopId`) or Tier 2 exact executable basename |

## Zero-Vocabulary-Loss Check Commands

Run all commands with `nice -n 10` per shared-machine discipline in [AGENTS.md](../../../../AGENTS.md):

```bash
# 1. Run @talex-touch/utils App Prior Catalog unit tests (schema, zero-loss, negative controls, region/persona math)
nice -n 10 pnpm --filter @talex-touch/utils exec vitest run __tests__/search/app-prior-catalog.test.ts

# 2. Run CoreApp semantic catalog regression tests (pluralization, EMAIL/DOWNLOAD hits & negative controls)
nice -n 10 pnpm --filter @talex-touch/core-app exec vitest run src/main/modules/box-tool/addon/apps/app-semantic-catalog.test.ts

# 3. Verify documentation <-> catalog-meta.ts date & version consistency + freshness
pnpm check:app-catalog-freshness -- --strict

# 4. Mechanical git baseline diff check whenever restructuring category vocabulary or shards
#    (asserts every alias compiled from HEAD's app-semantic-catalog.ts remains present in the new compiled set)
git show HEAD:apps/core-app/src/main/modules/box-tool/addon/apps/app-semantic-catalog.ts > /tmp/prev-app-semantic-catalog.ts
# Compare compiled alias sets via the app-prior-catalog zero-loss test fixture, then remove /tmp/prev-app-semantic-catalog.ts
```

## CDN Publish & Offline Baseline Sync Runbook

### 1. Remote Hot-Update Publish (`talex-touch/tuff-app-catalog`)
1. Export or update `catalog-meta.json`, `vocabulary/categories.json`, and `shards/*.json` in `talex-touch/tuff-app-catalog` on a PR branch.
2. Confirm `pr-check.yml` passes:
   - Strict JSON Schema validation (`schema/app-prior-catalog.v1.schema.json`),
   - All weights within `[0, 100]` and valid `AppPriorCatalogPackV1` fields (`contractVersion: 1`, `type: 'app-prior-catalog'`, `schemaVersion: 1`),
   - Uncompressed pack byte size `<= 512 KiB` (target compressed transfer `<= 45 KiB` gzip/br),
   - Zero-vocabulary-loss and negative-control tests green.
3. Merge PR to `main` so `publish-catalog.yml` runs:
   - Compiles content-addressed pack `v1/packs/<catalogVersion>/<payloadSha256>.json`,
   - Generates `v1/latest.json` (`<= 8 KiB`) signed via RSA-SHA256 (`keyId: 'release-v1'`, corresponding to CoreApp's pinned [release-signing-public.pem](../../../../apps/core-app/resources/keys/release-signing-public.pem)),
   - Pushes `dist` branch (serving Mirror 2 jsDelivr & Mirror 3 GitHub Raw) and uploads to Mirror 1 Tuff/Cloudflare R2/Pages CDN.
4. Post-publish smoke check across all 3 mirrors:
   - `GET v1/latest.json` returns HTTP 200 with identical `catalogVersion` and `payloadSha256`, and returns HTTP `304 Not Modified` when re-queried with `If-None-Match`.
   - `GET v1/packs/<catalogVersion>/<payloadSha256>.json` SHA-256 matches `manifest.payloadSha256` byte-for-byte.
   - Verify no external redirect `artifactUrl` is relied on (clients derive the pack path purely from hardcoded mirror allowlist + signed `(catalogVersion, payloadSha256)`).

### 2. Main Repo Offline Baseline Sync (`talex-touch/tuff`)
1. Create branch `task/chore/app-catalog-refresh-YYYY-MM` from `origin/master`.
2. Sync `packages/utils/search/app-catalog/` (`catalog-meta.ts`, `category-vocabulary.ts`, `shards/*.ts`) to match the published `catalogVersion` and `revision`.
3. Update the Status Board table and append a new row to the Revision Log below.
4. Run verification:
   ```bash
   pnpm check:app-catalog-freshness -- --strict
   nice -n 10 pnpm --filter @talex-touch/utils test
   nice -n 10 pnpm --filter @talex-touch/core-app run typecheck:node
   git diff --check
   ```
5. Open a PR into `master`. Because CoreApp computes `effectiveCatalog = max(builtinBaseline, verifiedSqliteRemote)` on startup, upgrading CoreApp never downgrades an already hot-updated client, and rolling back remote packs always restores a complete offline baseline.

## Revision Log

| Date | Catalog Version / Revision | Summary |
| --- | --- | --- |
| 2026-12-19 | v1 (2026-12) | Initial baseline: cross-platform App Prior & Semantic Catalog schema (`AppPriorCatalogPackV1`), 8 domain shards (macOS/Windows/Linux × 7 regions × 7 personas), 8-step monthly AI refresh SOP, negative-control collision checklist, and freshness guard script (`pnpm check:app-catalog-freshness`). |
