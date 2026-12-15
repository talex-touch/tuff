# Dependency & Security Triage Report (`#483`, Post-`v2.4.17-beta.2` Live Audit)

- **Date**: 2026-12-15
- **Baseline**: `origin/master` @ `e165403cd` (`v2.4.17-beta.2`, `#2462`)
- **Scope**: Live read-only triage of `pnpm audit --prod --json`, `node scripts/check-prod-audit.mjs`, full `pnpm audit --json` (prod + dev), KaTeX `0.18` CSS/extension alignment across TuffEx packages, and npm publish readiness of the 5 Layer 2 TuffEx vertical packages (`0.9.15`). No advisory payloads or exploit details are copied into this record.
- **Supersedes / Follows**: [`dependabot-triage-2026-11-27.md`](./dependabot-triage-2026-11-27.md) and PR `#2418` (`d573eee69`, 2026-12-06 `--prod` zero-advisory checkpoint).

---

## 1. Executive Summary

| Gate / Scope | Critical | High | Moderate | Low | Total | Status |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `node scripts/check-prod-audit.mjs` (Critical/High prod gate) | `0` | `0` | — | — | `0` | **PASS** (`0` allowlisted; `--self-test` 19/19 passed) |
| `pnpm audit --prod --json` (`totalDependencies`: 1,106 = 899 prod + 207 optional) | `0` | `0` | `1` | `1` | `2` | **0 Critical/High**; 2 newly-disclosed `protobufjs@7.6.5` advisories |
| `pnpm audit --json` non-prod delta (`+1,388` `totalDependencies` = `1,388` dev deps; category counters also grow by `+16` prod / `+143` optional due to overlapping graph counts) | `2` | `24` | `12` | `0` | `38` | Triaged below across 10 dev/build packages (1 bundled-renderer caveat) |
| `pnpm audit --json` full total (`totalDependencies`: 2,494; category counts: 915 prod / 1,388 dev / 350 optional, with overlap) | `2` | `24` | `13` | `1` | `40` | Documented remediation batches below; `pnpm-lock.yaml` left untouched here |

### Key Takeaways Since `2026-12-06` (`#2418`)

1. **Production Critical/High gate remains 100% green with zero exemptions**: `.github/prod-audit-allowlist.json` remains empty (`[]`), Electron `^43.8.13` stays clean, and `node scripts/check-prod-audit.mjs` passes with `0 Critical/High` advisories.
2. **2 newly-disclosed Moderate/Low `--prod` advisories appeared on `protobufjs@7.6.5`**: both are fixed in `protobufjs >=7.6.6` (single safe patch override in a dedicated lockfile PR).
3. **1 "dev-only" High advisory (`prosemirror-view@1.42.2`) is actually bundled into the CoreApp Electron renderer**: `@milkdown/*` is listed in `apps/core-app/package.json` `devDependencies`, which keeps it out of `pnpm audit --prod`, yet `FlatMarkdown.vue` imports `@milkdown/*` and is mounted in editable mode (`IntelligenceCapabilityInfo.vue`, `IntelligencePromptsPage.vue`, `PluginNew.vue`). Prioritize patching `prosemirror-view >=1.42.3` alongside `protobufjs >=7.6.6`.
4. **All other 37 dev-only advisories have zero shipped runtime reachability**: they live exclusively in test runners (`vitest`/`@vitest/mocker`/`tinypool`), packaging/native-build helpers (`electron-builder`/`node-gyp`/`tar`, `glob`), linters (`minimatch`), local Cloudflare Worker dev simulation (`wrangler`/`miniflare`/`sharp`), i18n build plugins (`@intlify/unplugin-vue-i18n`), and static Astro SVG optimization (`apps/reverse-proxy-design`).

---

## 2. Production Audit (`pnpm audit --prod --json`) — 2 Advisories (`0C / 0H / 1M / 1L`)

| Package | Installed | Advisories | Severity | Patched | Dependency Chain | Reachability & Fix Path |
| --- | --- | --- | --- | --- | --- | --- |
| `protobufjs` | `7.6.5` | `GHSA-vr58-973w-rrxh`, `GHSA-85hq-9rm8-3w8q` | `1` Mod, `1` Low | `>=7.6.6` | `apps/core-app -> @earendil-works/pi-agent-core / @earendil-works/pi-ai -> @google/genai -> protobufjs` | **Production transitive** inside Google GenAI SDK in CoreApp main process. **Safe patch fix**: add `protobufjs: 7.6.6` (or `>=7.6.6`) to `pnpm-workspace.yaml` `overrides` in a dedicated lockfile-update PR. |

---

## 3. Dev-Only Audit Triage (`pnpm audit --json` minus `--prod`) — 38 Advisories (`2C / 24H / 12M / 0L`)

| Priority | Package | Installed | Count & Severities | GHSA IDs | Patched | Dependency Chains (Workspace Roots) | Reachability Classification | Remediation Path |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **P1 (Shipped in renderer via `devDependencies`)** | `prosemirror-view` | `1.42.2` | `1` High | `GHSA-c8x8-7fp4-3x9w` | `>=1.42.3` | `apps/core-app -> @milkdown/{core,plugin-listener,preset-commonmark} -> @milkdown/prose -> prosemirror-view` (100 paths) | **Renderer-bundled (reachable on paste in editable `FlatMarkdown.vue`)**. Hidden from `--prod` only because `@milkdown/*` is declared under `devDependencies` in `apps/core-app/package.json` while Vite bundles it into `out/renderer`. | **Immediate patch override**: add `prosemirror-view: 1.42.3` (or `>=1.42.3`) to `pnpm-workspace.yaml` `overrides` (same lockfile PR as `protobufjs`), and consider migrating `FlatMarkdown.vue` to `@talex-touch/tuffex-editors` `TxMarkdownEditor` or moving active renderer deps out of `devDependencies`. |
| **P2 (Dev test runner & lint formatter batch)** | `tinypool` | `1.1.1`, `2.1.0` | `2` Critical | `GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr` | `>=2.1.2` | `.` & 30 workspaces `-> vitest@3.2.7 -> tinypool@1.1.1`; `@antfu/eslint-config -> @vitest/eslint-plugin -> vitest`; `@antfu/eslint-config -> eslint-plugin-format@1.5.0 -> oxfmt@0.35.0 -> tinypool@2.1.0` (52 paths) | **Dev/test/lint worker pool only**. Zero production/Electron/Worker reachability. | Coordinated **Vitest `3.2.7 -> 4.1.12+`** upgrade **plus** updating/overriding the `eslint-plugin-format@1.5.0 -> oxfmt@0.35.0 -> tinypool@2.1.0` chain so every resolved `tinypool` instance reaches `>=2.1.2`, verified with a fresh `pnpm audit --json`. |
| **P2 (Dev test runner major batch)** | `@vitest/mocker` | `3.2.7` | `2` Moderate | `GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8` | `>=4.1.12` | `.` & 30 workspaces `-> vitest@3.2.7 -> @vitest/mocker` (41 paths) | **Dev test runner only**. Zero production reachability. | Cleared together with the Vitest `3 -> 4.1.12+` upgrade batch above. |
| **P2 (Dev test runner major batch)** | `vitest` | `3.2.7` | `1` Moderate | `GHSA-82fw-gwwq-j7x9` | `>=4.1.11` | `.` & 30 workspaces `-> vitest@3.2.7` & `@antfu/eslint-config -> @vitest/eslint-plugin -> vitest` (41 paths) | **Dev test runner only**. Zero production reachability. | Cleared together with the Vitest `3 -> 4.1.12+` upgrade batch above. |
| **P3 (Dev build/packaging tool)** | `tar` | `7.5.21` | `18` High, `1` Moderate (`19` total) | `GHSA-343g-5v7x-x325`, `GHSA-3wwj-8j6r-q339`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-7c32-79xj-j3jp` (`>=8.0.2`), `GHSA-9239-v992-p74f`, `GHSA-9hmx-4f52-v64x`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-gvrf-jx37-rjv5`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-jmj2-9c5q-vw73`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ph3c-p786-j4rp` (`>=7.5.24`), `GHSA-qv2w-fc3h-pm27`, `GHSA-rgjp-p5j7-w36x`, `GHSA-wpwg-r92p-fjjh`, `GHSA-xm6h-2993-3ch9`, `GHSA-p96f-8xj2-g85p` (Mod) | `>=7.5.24` (1 High), `>=8.0.2` (18 others) | `apps/core-app -> electron-builder / electron-builder-squirrel-windows -> app-builder-lib / dmg-builder -> @electron/rebuild -> node-gyp -> tar`; `packages/tuff-native -> node-gyp -> tar` (8 paths) | **Dev packaging / native-addon build tool only**. `pnpm-workspace.yaml` already isolates `'@mapbox/node-pre-gyp>tar': 8.0.4` for `--prod` while keeping `tar: 7.5.21` because `node-gyp@11.5.0` calls `tar.extract()` removed in `tar@8`. Zero runtime reachability. | **Quick partial win**: bump `pnpm-workspace.yaml` `overrides.tar` `7.5.21 -> 7.5.24` (clears `GHSA-ph3c-p786-j4rp` safely). **Full closure**: upgrade `electron-builder` / `node-gyp` once upstream supports `tar@8`, then lift global `tar` override to `>=8.0.2`. |
| **P3 (Local CF Workers simulator)** | `sharp` | `0.34.5` | `3` High | `GHSA-f88m-g3jw-g9cj`, `GHSA-rgj7-g3m4-5g8c`, `GHSA-wq5f-xc86-pv6w` | `>=0.35.5` | `apps/{nexus-api,nexus-console,reverse-proxy-design,tuff-web,tuffex-docs} -> wrangler@4.107.1 -> miniflare -> sharp` (5 paths) | **Local Wrangler/Miniflare dev simulator only**. Production `apps/core-app` already ships `sharp@^0.35.5`; Cloudflare Workers do not bundle Miniflare. | Track `wrangler` (`catalog:dev`) update when Miniflare adopts `sharp@^0.35.5`, or validate scoped `'miniflare>sharp': '^0.35.5'` override. |
| **P3 (Build-time i18n plugin)** | `@intlify/shared` | `10.0.8` | `2` High, `1` Moderate (`3` total) | `GHSA-83rm-6c8r-g728`, `GHSA-9qc3-h48f-7h96`, `GHSA-786j-gfwp-vhm5` | None on `10.x` (fixed in `11.x`) | `apps/core-app -> @intlify/unplugin-vue-i18n -> @intlify/vue-i18n-extensions -> @intlify/shared`; `apps/tuffex-docs -> @nuxtjs/i18n -> @intlify/unplugin-vue-i18n` (2 paths) | **Build-time Vue/Nuxt i18n plugin only**. Runtime `vue-i18n` & `@intlify/shared@^11.0.0` are already pinned to `11.4.24` in `pnpm-workspace.yaml`. Zero runtime reachability. | Wait for `@intlify/unplugin-vue-i18n` / `@intlify/vue-i18n-extensions` to drop `@intlify/shared@10.x` in favor of `11.x` (do not force-override `10 -> 11` without verifying build-plugin ABI compatibility). |
| **P4 (Static design app build)** | `css-what` | `7.0.0` | `3` Moderate | `GHSA-2xp8-p559-r942`, `GHSA-4x64-245j-54h4`, `GHSA-9j36-46c5-8qff` | `>=8.1.0` | `apps/reverse-proxy-design -> astro -> svgo -> css-select / css-what` (2 paths) | **Build-time SVG optimizer in internal static Astro site only**. Zero runtime reachability. | Bump `astro` / `svgo` in `apps/reverse-proxy-design` or add `css-what: '>=8.1.0'` override after verifying `svgo` build. |
| **P4 (Dev build/test helpers)** | `glob` | `10.5.0`, `7.2.3` | `2` Moderate | `GHSA-3g3m-2fjr-6pw4`, `GHSA-c6wh-w8c3-cv3g` | `>=14.0.6` | `.`, `apps/{core-app,nexus-console}`, `packages/*`, `plugins/*` `-> @sentry/vite-plugin -> @sentry/bundler-plugin-core`, `@vue/test-utils -> js-beautify`, `electron-builder -> app-builder-lib`, `rimraf` (32 paths) | **Dev bundler/test/packaging CLI only**. `--prod` path is already cleared via `'@sentry/bundler-plugins>glob': ^14.0.6`. Zero runtime reachability. | Track upstream `@sentry/bundler-plugin-core`, `js-beautify`, `app-builder-lib`, and `rimraf` migrating off `glob@7/10` (avoid blind major override `7/10 -> 14` because `glob` v10+ changed default export & sync APIs). |
| **P4 (ESLint toolchain)** | `minimatch` | `10.2.5`, `9.0.9` | `2` Moderate | `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` | `>=11.0.8` | `.` & 25 workspaces `-> @antfu/eslint-config -> {@typescript-eslint/*, @unocss/eslint-plugin, @vitest/eslint-plugin, eslint-plugin-*}` (147 paths) | **Dev ESLint toolchain only**. `pnpm-workspace.yaml` already overrides `minimatch@^11.0.0: 11.0.10`. Zero runtime reachability. | Track `@typescript-eslint` / `@antfu/eslint-config` bumping `minimatch` to `^11.0.8`. |

---

## 4. Recommended Lockfile Remediation Batches (Commands Only — Not Executed in W9)

Because `pnpm-lock.yaml` was kept untouched in this audit batch, execute these in two small, isolated PRs:

### Batch A — Low-Risk Patch Overrides (Clears `2/2` `--prod` + `1` renderer-bundled High + `1` `tar` High = **4 advisories**)

Add/update in `pnpm-workspace.yaml` `overrides`:

```yaml
overrides:
  protobufjs: 7.6.6
  prosemirror-view: 1.42.3
  tar: 7.5.24
```

Then refresh lockfile and verify:

```bash
pnpm install
node scripts/check-prod-audit.mjs --self-test
node scripts/check-prod-audit.mjs
nice -n 10 pnpm audit --prod --json
nice -n 10 pnpm -C apps/core-app run typecheck
```

Expected `--prod` result after Batch A: **`0C / 0H / 0M / 0L` (0 total)**.

### Batch B — Vitest `3 -> 4.1.12+` + `oxfmt`/`tinypool` Upgrade (Targets `2` Critical `tinypool` + `3` Moderate `vitest`/`@vitest/mocker` = **5 advisories**)

1. Bump `vitest` in `pnpm-workspace.yaml` `catalog` (`^3.2.7 -> ^4.1.12`) and aligned workspace `package.json` entries (plus `@vitest/eslint-plugin` via `@antfu/eslint-config` if needed).
2. Also resolve the separate lint-formatter chain `eslint-plugin-format@1.5.0 -> oxfmt@0.35.0 -> tinypool@2.1.0` (either by upgrading `@antfu/eslint-config` / `eslint-plugin-format` / `oxfmt` to a release that pulls `tinypool >=2.1.2`, or validating a scoped `'oxfmt>tinypool': '>=2.1.2'` override) — upgrading Vitest alone leaves `tinypool@2.1.0` behind.
3. Re-run `pnpm install`, `nice -n 10 pnpm test:targeted`, `nice -n 10 pnpm test:scripts`, package Vitest suites, ESLint formatting checks, and a **fresh full `pnpm audit --json`** to confirm `0` remaining `tinypool`/`vitest`/`@vitest/mocker` advisories before claiming closure.

---

## 5. KaTeX `0.18` Alignment Verification (`#483` Follow-Up)

PR `#2446` moved `stream-markdown` from `packages/tuffex/packages/components/src/stream-markdown` to `packages/tuffex-ai/src/stream-markdown` and `markdown-editor` to `packages/tuffex-editors/src/markdown-editor`, while keeping shared syntax helpers in `packages/tuffex/packages/utils/markdown-math-syntax.ts` (Layer 1, zero heavy deps).

Live audit findings on `katex@0.18.10` + `dompurify@3.5.1`:

1. **Version alignment**: `pnpm-workspace.yaml`, `apps/core-app`, `apps/tuff-web`, `apps/tuffex-docs`, `packages/tuffex-ai`, and `packages/tuffex-editors` all align on `katex: ~0.18.10`.
2. **KaTeX `0.18` DOM & DOMPurify contract (`stream-markdown/src/math-extension.ts`)**:
   - `katex.renderToString(..., { output: 'html' })` emits KaTeX `0.18` markup (`.katex > .katex-html > .katex-base > .katex-strut` + inline positioning styles) that passes through real `DOMPurify 3.5.1` completely intact.
   - `output: 'mathml'` **must not** be passed directly into default `DOMPurify.sanitize()` in `TxStreamMarkdown.vue`: DOMPurify strips `<semantics>` and `<annotation>` tags while preserving the raw TeX text inside `<annotation>`, duplicating unformatted LaTeX beside the MathML formula.
   - `TxStreamMarkdown.vue` explicitly documents that host apps must import KaTeX `0.18` CSS (`katex/dist/katex.min.css`, which defines `.katex .katex-base { display: inline-block }`).
3. **Shared Layer 1 stylesheet probe added**: `hasKatex018Stylesheet()` and `KATEX_018_BASE_CLASS` are now exported from `packages/tuffex/packages/utils/markdown-math-syntax.ts` (zero runtime dependencies, passes `audit:dag`) with dedicated unit tests in `packages/tuffex/packages/utils/__tests__/markdown-math-syntax.test.ts` pinning SSR, unstyled, legacy `0.16`, and compatible `0.18` stylesheet detection plus math delimiter guards.
4. **First-time npm publish caveat for `@talex-touch/tuffex-ai` (and `@talex-touch/tuffex-fx`)**:
   - `packages/tuffex-ai/package.json` marks `katex` as an optional peer (`peerDependenciesMeta.katex.optional: true`), yet `dist/index.js` statically reaches `dist/stream-markdown/src/math-extension.js` (`import katex from 'katex'`). Likewise, `packages/tuffex-fx/package.json` marks `three` as an optional peer while `dist/index.js` statically reaches `dist/image-generation/src/engine/renderer.js` (`import * as THREE from 'three'`). External consumers importing root entries without those peers will fail ESM resolution until those two modules switch to dynamic `import()` (or consumers install the peer / use narrower subpaths).

---

## 6. Disposition for `#483`

- **Keep `#483` OPEN** until Batch A (`protobufjs >=7.6.6`, `prosemirror-view >=1.42.3`, `tar >=7.5.24`) restores `pnpm audit --prod` to `0/0/0/0` and closes the renderer-bundled `prosemirror-view` High, and Batch B (`vitest 4.1.12+` plus resolving `eslint-plugin-format -> oxfmt -> tinypool >=2.1.2`, verified by a fresh `pnpm audit --json`) clears the 2 dev-only Critical alerts.

---

## 7. Post-Remediation Verification (2026-12-15, Batch A + Batch B)

- **Commits**:
  - **Batch A** (`7cc11ef60`): `pnpm-workspace.yaml` `overrides` (`protobufjs: 7.6.6`, `prosemirror-view: 1.42.3`, `tar: 7.5.24`; preserving `'@mapbox/node-pre-gyp>tar': 8.0.4`) + `pnpm-lock.yaml` refresh.
  - **Batch B** (`d11f3e2af`): `vitest` catalog `^3.2.7 -> ^4.1.12`, `overrides.vitest: 'catalog:'`, `overrides['oxfmt>tinypool']: '>=2.1.2'`, 17 aligned workspace `package.json` manifests (including `@vitest/coverage-v8: ^4.1.12` in `packages/utils`), `pnpm-lock.yaml` refresh, and 5 Vitest 4 compatibility fixes (`apps/core-app/vitest.config.ts`, `packages/test/vitest.config.ts`, `edge-fade-mask.test.ts`, `picker.test.ts`, `WordLyricScroller.test.ts`).

### Live Audit Results After Batch A + Batch B

| Gate / Scope | Critical | High | Moderate | Low | Total | Status |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `node scripts/check-prod-audit.mjs` (`--self-test` 19/19) | `0` | `0` | — | — | `0` | **PASS** (`0` allowlisted) |
| `pnpm audit --prod --json` (`totalDependencies`: 1,106 = 899 prod + 207 optional) | `0` | `0` | `0` | `0` | `0` | **0/0/0/0 CLEAN** (`protobufjs@7.6.6`) |
| `pnpm audit --json` full total (`totalDependencies`: 2,483; 915 prod / 1,377 dev / 350 optional, with overlap) | `0` | `26` | `9` | `0` | `35` | **0 Critical**, **0 shipped-runtime advisories**; 35 dev/build-only advisories remain |

### Resolved Versions & Cleared Advisories

- **Cleared (`9` baseline advisories across 5 packages)**:
  - `protobufjs@7.6.6` (cleared `GHSA-vr58-973w-rrxh`, `GHSA-85hq-9rm8-3w8q` — `--prod` restored to `0/0/0/0`).
  - `prosemirror-view@1.42.3` (cleared renderer-bundled High `GHSA-c8x8-7fp4-3x9w`).
  - `tar@7.5.24` (cleared `GHSA-ph3c-p786-j4rp` while keeping `node-gyp@11.5.0` on `7.x` and `'@mapbox/node-pre-gyp>tar': 8.0.4` intact).
  - `vitest@4.1.12` & `@vitest/*@4.1.12` (single resolved Vitest 4.1.12 graph across all 83 workspace projects; cleared `GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8`, and `tinypool@1.1.1`).
  - `tinypool@2.2.0` via `'oxfmt>tinypool': '>=2.1.2'` (single resolved `tinypool` across lockfile; cleared Critical `GHSA-5gmw-xhrv-c9v3` and `GHSA-85c8-ppgw-ccpr`; live `oxfmt@0.35.0` `format()` smoke verified).
- **Remaining 35 Dev/Build-Only Advisories (`0C / 26H / 9M / 0L`, zero production reachability)**:
  - `tar@7.5.24`: `21` High, `1` Moderate (`22` total; all require `>=8.0.0` / `>=8.0.2`). Note: `4` newly-published `tar <8.0.0` High advisories (`GHSA-25mm-r35j-6hgm`, `GHSA-6wwr-g865-f46r`, `GHSA-98v3-7xjr-fg83`, `GHSA-72fp-85cc-g945`) entered the live GHSA feed between the pre- and post-remediation scans.
  - `sharp@0.34.5` (`wrangler`/`miniflare` local dev simulator): `3` High.
  - `@intlify/shared@10.0.8` (`@intlify/unplugin-vue-i18n` build plugin): `2` High, `1` Moderate.
  - `css-what@7.0.0` (`apps/reverse-proxy-design` static Astro SVGO): `3` Moderate.
  - `glob@10.5.0,7.2.3` (dev build/test/packaging helpers): `2` Moderate.
  - `minimatch@10.2.5,9.0.9` (ESLint toolchain): `2` Moderate.

### Runtime & Test Verification (`vitest@4.1.12`, `nice -n 10`, No Electron Launch)

- `pnpm test:scripts` (`vitest.workspace-scripts.config.mjs`): `35/35` files (`399/399` tests) PASS.
- `packages/tuffex-v1/{machines,parity,styles,tokens}`: `1/1` (`8`), `4/4` (`25`), `1/1` (`2`), `1/1` (`2`) PASS.
- `apps/core-app` targeted unit suites (tool-gateway, mcp-host, auth sync-preferences, plugin-loaders, channel common, useAgentTools, omni-panel, global-shortcon, shortcut-trigger, `PrivacyDataSection`): `20/20` targeted files (`382/382` tests) PASS; renderer sweep excluding unbuilt vertical `dist/` entries (`356/356` files, `3,325` tests) PASS.
- `packages/tuffex`: `198/198` files (`2,164/2,164` tests, including fixed `edge-fade-mask.test.ts` + `picker.test.ts` `41/41`) PASS.
- Workspace & plugin suites: `packages/test` (`30/30`), `packages/utils` targeted + `polling-service`/`stream-client-error-cleanup` (`5/5`, `86/86`), `packages/pi-extension-tuff` (`1/1`, `28`), `packages/tuff-cli-core` (`12/12`, `88`), `packages/tuff-cli` (`6/6`), `packages/tuff-intelligence` (`16/16`, `93`), `packages/tuff-voice` (`9/9`, `114`), `packages/tuffex-react` (`15/15`, `199`), `packages/tuffex-wc` (`9/9`, `49`), `packages/eslint-plugin-tuffex` (`7/7`, `26`), `packages/unplugin-export-plugin` (`1/1`, `3`), `apps/nexus-api` (`21/21`, `162`), `apps/nexus-console` (`api-contract` `1/1`, `7`), `apps/tuff-web` (`2/2`, `19`), `plugins/clipboard-history` (`8/8`, `166`), `plugins/json-formatter` (`3/3`, `14`), `plugins/touch-music` (`3/3`, `14` + `5/5` `node:test`), `plugins/touch-translation` PASS.
- ESLint (`--max-warnings=0`) on all 5 edited Vitest config/test files and live `oxfmt@0.35.0` -> `tinypool@2.2.0` `format()` smoke: PASS.
- **Updated `#483` disposition**: Both Batch A and Batch B are implemented and verified (`--prod` `0/0/0/0`, full audit `0` Critical, `0` shipped-runtime advisories). Keep `#483` tracking only residual upstream dev-toolchain follow-ups (`tar@8` once `node-gyp` supports it, `wrangler`/`miniflare` `sharp`, `@intlify/unplugin-vue-i18n`, `minimatch`/`glob`/`css-what`) after PR merge.
