# TuffEx Docs Sync

> A change under `packages/tuffex/packages/components/src/` (or any Layer 2 `packages/tuffex-{fx,ai,charts,editors,terminal}/src/`) is not finished when the tests pass. Every component has a standalone TuffEx docs page under `apps/tuffex-docs/` (deployed as Cloudflare Worker 2 **`tuffex-docs`** at `https://tuffex.tagzxia.com`, dev `:3210`) that **displays** it, the pages are hand-written prose, nothing regenerates them, and no gate reads them. These rules bind any prop/event/slot/DOM/class/ARIA/visual change to the docs that describe it.
>
> **2-Worker Razor topology**:
> - **Worker 1 (`tuff-nexus-api`, `tuff.tagzxia.com/*`)**: `apps/nexus-api` (dev `:3201`) + unified static assets from `apps/tuff-web` (dev `:3220`) and `apps/nexus-console` (dev `:3420`).
> - **Worker 2 (`tuffex-docs`, `tuffex.tagzxia.com`)**: `apps/tuffex-docs` (dev `:3210`, pure-SSG `.mdc -> Vue 3 SFC`, staged to `.dist-cf/`).
> - Legacy `apps/nexus/` (`:3200`) is retired and deleted.

---

## The failure this prevents

A prop is added, the component's own docs page is updated, and the docs of every **wrapper** component that forwards that prop keep describing the old behaviour. Nothing goes red. `check:doc-parity` counts zh/en sections, `check:demo-registry` checks wiring — neither notices that a paragraph now lies.

Landed instance: `loading` was added to `TxSwitch` (2026-08-30) and `TxBlockSwitch` was rewired to it. `switch.{zh,en}.mdc` was updated in full; `group-block.{zh,en}.mdc` got two table rows, and its `## 交互契约` bullets still described a spinner that no longer rendered and a row-dimming that no longer happened.

---

## Blast radius — resolve before writing any docs

```bash
COMP=switch   # directory name under packages/tuffex/packages/components/src/

# 1. The component's own pages (zh and en are separate files)
ls apps/tuffex-docs/content/docs/components/$COMP.{zh,en}.mdc

# 2. Wrappers — every tuffex component that renders it. Search by import path,
#    not tag name: tags get re-aliased. THIS is the step that gets skipped.
rg -l "\.\./\.\./$COMP'" packages/tuffex/packages/components/src --glob '*.vue'

# 3. Any docs page that names the component
rg -l "TuffSwitch|TxSwitch" apps/tuffex-docs/content/docs --glob '*.mdc'
```

Every wrapper from (2) owns its own `.zh.mdc` / `.en.mdc` and must be checked. `TxBlockSwitch` wrapping `TuffSwitch` is the canonical case. Hits from (3) are usually filler inside another component's demo — confirm they make no behavioural claim, then leave them.

---

## What goes stale

| Section (zh / en) | Goes stale when |
| --- | --- |
| `## 用法` / `## Usage` (`### <变体>` / `### <variant>`) | The change is user-visible. It needs its own demo section, not just a table row |
| `## API 参考` / `## API Reference` → `### 属性` / `### Props` / `Events` / `Slots` | A prop/event/slot is added, removed, renamed, or a default changes |
| `## 概述` / `## Overview` *(optional, complex components only)* | Non-obvious DOM, ARIA, focus-trap, keyboard, or blocking contract changes |
| `### 最佳实践` / `### Best Practices` (inside Usage) | There is now a right and a wrong way to drive the new state |
| CSS-variable table (inside `## API 参考` / `## API Reference`) | A `--tx-*` or component-local variable starts or stops being read |

The canonical page shape — section order, which section owns what, and the sidebar grouping above it — is [Nexus Docs Structure](./nexus-docs-structure.md).

**Glisse-inspired concise component doc contract (`D2`):**
- **Never include `## 技术实现` / `## Technologies` / `## Technical Implementation` / `## Implementation & Extended Concepts`.** The sidebar and `<TuffDocSourceLink />` already link to the GitHub source; internal CSS percentages, DOM class inventories, and implementation trivia do not belong on public reference docs.
- **Keep `## 概述` / `## Overview` minimal (`D2`)**: omit it completely on straightforward display, layout, and primitive components. Only include it on genuinely complex stateful, overlay, keyboard, or focus-trapping components, strictly capped at **≤ 3 crisp, one-line bullets** that never repeat Demo subtitles or API table rows.
- **Keep every page scannable and terse**: concise H1 + 1-sentence subtitle → Usage Demos → API Reference (Props / Events / Slots / CSS Variables only when relevant).

zh and en stay section-for-section identical in count and order. `check:doc-parity` enforces the count and heading-depth sequence; matching prose is on the author.

Record rejected designs in the commit message or an engineering report under `docs/engineering/reports/`, not on the public page (the docs pages are kept to Apple-style reference copy since 2026-10-08). "Keeping the checkbox fill and drawing a white ring on it was tried first and is invisible on a light page" is what stops the next person re-trying it.

---

## Placement: place it, do not append it

Appending to the end of a section, table, or bullet list is the default and is almost always wrong. These lists are ordered by meaning and readers skim the first two items. Read the whole list, then decide where the item belongs.

- **Demo sections** — group by kind. A new state (`loading`) sits beside the other states (`disabled`), not after the composition/slot examples.
- **Props table** — mirror `defineProps` order and keep siblings adjacent: `loading` directly after `disabled`, never at the bottom under `ariaLabel`.
- **Best Practices** — put the new rule next to the rule it qualifies or contradicts. A `loading` rule belongs beside the `disabled` rule, or right after the bullet claiming the control is "immediate", because that is the claim it amends. Layout and styling tips stay last.
- **Overview** (was Interaction Contract) — follow the control flow the component actually runs: model/precedence → blocking rules → keyboard/ARIA → degradation, so a blocking rule sits with the other blocking rules.

Adjacency is the point: two rules about one concept must read together. An item with no natural neighbour means the section needs a new grouping, not a longer tail.

If every line you added landed at the bottom of its list, you never considered placement.

---

## Demos

A table row is not a display. A user-visible change ships:

1. `apps/tuffex-docs/app/components/content/demos/<Comp><Variant>Demo.vue` — follow the neighbours: `useI18n()` plus a `labels` / `copy` computed with `zh` and `en` branches, `<style scoped>` last. Clear timers and listeners in `onBeforeUnmount`; these demos live on a long-lived docs page.
2. One alphabetical line in `apps/tuffex-docs/app/components/content/demo-registry.ts`.
3. A `:::TuffDemoWrapper{demo="<Name>Demo" code-lang="vue"}` block in **both** `.zh.mdc` and `.en.mdc` under `apps/tuffex-docs/content/docs/components/`.

The `code:` block inside the mdc is an idealized snippet, not the literal demo source — existing demos carry i18n scaffolding the snippet omits. Keep it readable, keep it truthful about props and behaviour.

- **`TuffDemoWrapper` does not isolate a demo from the article's prose styles.** `github-markdown.css` and the `.docs-prose` rules in `pages/docs/[...slug].vue` style every bare `p`, `ul`, `li`, `h3`, `a`, `table` and `[type=button]` that is not inside `.not-prose`. A demo that renders its own bare elements marks its root `not-prose`; otherwise it picks up prose margins and sizes in the column and loses them the moment it is teleported, so the layout jumps.
- **The docs page's code scripts skip `.not-prose` too** (since 2026-09-24). Inline-code click-to-copy (`getInlineCodeElement`), `enhanceInlineCode`, `enhanceCodeBlocks` in `pages/docs/[...slug].vue` and `plugins/highlight.client.ts` all exclude that subtree. Before, clicking inline code inside a live demo wrote it to the reader's clipboard and toasted, and a demo mounted before the enhancers ran got `role=button` on its inline code, a `.docs-code-header` inside its `pre` and highlight.js markup. A new enhancer on that page must keep the exclusion.
- **Code blocks follow the page theme** (since `b0f820ec9`, 2026-10-23). `TuffCodeBlockRenderer.vue` paints every colour through the `--tuff-code-*` variables declared on `.tuff-code-block`: TuffEx's light fill, border and text tokens by default, the near-black panel under `.dark` / `[data-theme='dark']`. That covers ordinary `:::TuffCodeBlock` blocks, the install card (a one-line `pnpm add` / `pnpm dlx` block rendered as a package-manager switch, rules in `utils/docs-install-command.ts`), the import snippet written right after it, which joins that card, and a demo's `code:` panel, which is transparent over the wrapper's `--tuff-demo-code-bg-*`. The hljs token colours belong to the same palette (GitHub light, GitHub dark), so the `github-dark` sheet `CodeRenderer.vue` loads from the CDN does not colour these blocks. A new part reads one of the variables, or adds one to both the light and the dark block; do not hard-code white ink, and do not put `data-theme="dark"` back on the install card — until then it carried one and stayed dark on the light page. Plain fenced code outside `TuffCodeBlock` is styled by the page from `--docs-code-bg` / `--docs-code-border`. A template that keeps its code dark in both themes scopes that itself ([Nexus Docs Templates](./nexus-docs-templates.md) → always-dark surfaces).
- **`public/geo/world-countries.geo.json` must keep d3-geo winding** (clockwise exterior rings). One counter-clockwise ring turns that feature into "the sphere minus the island", and `TxBubbleMap` / `TxChoroplethMap` paint the whole map in land colour, with no coastlines. Bermuda did this until 2026-09-25. Check with `d3.geoArea(feature) > 2 * Math.PI` after editing the file.
- **The wrapper mounts a demo 240px before it scrolls in** (`DEMO_LAZY_ROOT_MARGIN`). Scripted playback started in `onMounted` is often half over when the reader arrives; start it on visibility (`TemplateFrame`'s `@enter`, or an IntersectionObserver of your own).
- **Nexus components and stateful utils must use one TuffEx implementation per mode.** Production and default development resolve auto-registered components, explicit subpath imports and `/utils` from dist. `NUXT_TUFFEX_SOURCE=true` switches all of them to source for component work. Do not split Toast queues or overlay allocators between source and dist, and do not bridge duplicate state. Verify Toast and overlays in a production preview; a development screenshot alone cannot prove the production boundary.
- **Do not wrap `TxSelect` in a `<label>`** until `10-02-tuffex-select-label-double-toggle` lands. A click on the arrow reaches the anchor twice when a wrapping label forwards it to the input. Use an adjacent `<label for>` with the select's `id`, or pass `aria-label` / `aria-labelledby` directly: TxSelect forwards them to its combobox. Multiple selects retain their container-based combobox and should use an accessible-name attribute rather than native label-for association.
- Page-level compositions belong in the Templates tab, not in a component page: see [Nexus Docs Templates](./nexus-docs-templates.md).

---

## Gallery specimens

`apps/tuffex-docs/app/components/docs/DocsComponentsGallery.vue` renders one live cell per component on each suite overview page. What the cells rely on:

- **Every stage's `<ClientOnly>` is `DocsGallerySpecimen.vue`**, bound to that name by a local import at the top of the gallery's `<script setup>`. It renders Nuxt's `ClientOnly`, keys the slot on a counter, and adds the hover/focus reset button (`.docs-gallery__replay`, label `docs.demo.reset`) that bumps it. A new cell written with a plain `<ClientOnly>` directly inside `.docs-gallery__stage` gets the button; importing Nuxt's `ClientOnly` into the gallery would silently take it off every cell.
- **Reset remounts the slot and nothing else.** CSS animations and `appear` transitions on the remounted nodes replay. The gallery's own refs (`switchOn`, an open flag) and any timer started in the gallery's `onMounted` survive. A specimen driven by state — a loop, an auto-advance, a scripted scroll — lives in its own component under `docs/gallery/` and starts that in its own `onMounted`, so a reset restarts it. `useGalleryLoop(step, intervalMs, firstDelayMs)` in `gallery/use-gallery-loop.ts` does this and skips readers who ask for reduced motion.
- **Text behind `aria-live` does not loop.** `TxTextTransformer` announces every change; its cell advances once on mount and then waits for the Next button.
- **Teleported content cannot read `--docs-*`.** Those tokens live on `.docs-root`; a TxModal or TxFlipOverlay body renders under `<body>`, where `var(--docs-muted)` is invalid and the property falls back to inheritance. Use `--tx-*` inside anything that teleports.
- **The docs article is a containing block for `position: fixed`.** `.docs-prose` carries `content-visibility: auto` (`pages/docs/[...slug].vue`), which implies layout containment. A fixed overlay rendered in place is laid out against the whole article instead of the viewport — TxFlipOverlay's card centred on the article and focusing it scrolled the page 870px, until it teleported (2026-09-23). An overlay shown in docs has to teleport.
- **Icon classes named inside tuffex are invisible to the docs site in dev.** `apps/tuffex-docs` (and `apps/tuff-web`) resolve tuffex from `dist/*.js`, which their UnoCSS pipelines do not scan, and install only `carbon` and `logos` — `ri` is kept out on purpose. A component that draws icons by class exports them from a plain `.ts` module, and `apps/tuffex-docs/uno.config.ts` spreads that into `safelist` with the module listed in `configDeps`: `markdown-editor/src/toolbar-icons.ts` → `MARKDOWN_EDITOR_ICON_CLASSES` is the worked case. A class Uno cannot generate renders as a `currentColor` square — the preflight sizes every `i-*` box and TxIcon fills it, waiting for a mask that never arrives.
- **A test that measures one token's CSS passes `safelist: false`.** `uno.generate(token)` appends every safelisted rule by default, so a length check reads non-zero as soon as the config has a safelist.

---

## Gates and their traps

```bash
# Worker 2 — apps/tuffex-docs (dev :3210, deployed to `tuffex-docs` / tuffex.tagzxia.com)
node apps/tuffex-docs/scripts/checks/check-demo-registry.mjs
node apps/tuffex-docs/scripts/checks/check-mdc-fences.mjs
node apps/tuffex-docs/scripts/checks/check-doc-parity.mjs
nice -n 10 pnpm -C apps/tuffex-docs exec vitest run          # compiles & validates all .mdc -> Vue SFCs
nice -n 10 pnpm -C apps/tuffex-docs run generate             # builds static SSG + stages .dist-cf/

# Worker 1 — apps/tuff-web (dev :3220) + apps/nexus-console (dev :3420) -> unified `tuff-nexus-api`
nice -n 10 pnpm -C apps/tuff-web test
nice -n 10 pnpm -C apps/nexus-console test
nice -n 10 pnpm -C apps/nexus-console typecheck
nice -n 10 pnpm -C apps/nexus-api run stage:unified-cf       # stages .dist-cf-unified/ for Worker 1
```

- `apps/tuffex-docs` and `apps/tuff-web` resolve `@talex-touch/tuffex/<sub>` through `packages/tuffex/dist/` by default (`NUXT_TUFFEX_SOURCE=true` switches dev to source). A source-only change is invisible to dist-backed dev servers and `vue-tsc` until the TuffEx packages are rebuilt (`pnpm tuffex:build:all` or `pnpm -C packages/tuffex run build`).
- **Optical refraction surfaces require registering `@talex-touch/tuffex-fx`.** Both `apps/tuffex-docs/app/plugins/tuffex-fx.client.ts` and `apps/tuff-web/app/plugins/tuffex-fx.client.ts` call `registerTuffexFxSurface()` on client boot so default `refraction` surfaces render optically instead of silently degrading to `solid`.
- **A raw `TxEChart` option does not register its series.** The registry is `packages/tuffex-charts/src/charts/src/echart/src/core/loader.ts` (`core.use([...])`), not the `EChartsOption` type union. Passing an unregistered type produces an initialized empty host, without the missing-runtime note. Sunburst is registered there; new raw series must be registered before mounting, then smoke-checked with the real canvas and hover tooltip. Recompile the loader consumed by `apps/tuffex-docs` before verifying — source-only registration leaves its dist-backed page blank.
- **A build is not always enough: a running docs dev server keeps what it loaded.**
  - After rebuilding `packages/tuffex/dist`, a running `apps/tuffex-docs` dev server (`:3210`) can keep serving the old component scope id (`data-v-*`) and the `dist/es/style-deps.json` snapshot read once in `tuffexOnDemandStylePlugin`'s `buildStart`.
  - After a rebuild that adds a component or changes style dependencies, restart the dev server (`pnpm -C apps/tuffex-docs run dev` on `:3210`) before judging the page, and confirm the element's `data-v-*` matches `dist/es/<dir>/style.css`.
- **Avoid running `nuxt prepare` / `pnpm install` while a Nuxt dev server (`:3210` or `:3220`) is live.** `nuxt typecheck` triggers `nuxt prepare` and rewrites `.nuxt/`. For a read-only typecheck while a dev server is up, run `nice -n 10 pnpm -C apps/tuffex-docs exec vue-tsc --noEmit -p .nuxt/tsconfig.app.json` (or stop the server first).
- **The tuffex dist build can trigger pnpm verify-deps unless disabled:**
  ```bash
  npm_config_verify_deps_before_run=false pnpm_config_verify_deps_before_run=false \
    nice -n 10 pnpm -C packages/tuffex run build
  ```
- **Restarting `:3210` / `:3220`: wait for the port to clear.** Killing `nuxt dev` can leave a child worker briefly holding the port so a restarted server silently binds `:3000` / `:3001`. Confirm `lsof -nP -iTCP:3210 -sTCP:LISTEN` (or `:3220`) is empty before starting a new instance.
- **Icon-name check against the installed Carbon set** (`check-icon-collections` only checks collection prefixes, not individual glyph names):
  ```bash
  cd apps/tuffex-docs && node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(require.resolve('@iconify-json/carbon/icons.json'),'utf8'));let bad=0;for(const f of process.argv.slice(1))for(const m of fs.readFileSync(f,'utf8').matchAll(/i-carbon-([a-z0-9-]+)/g))if(!d.icons[m[1]]&&!(d.aliases||{})[m[1]]){bad++;console.log(f+': '+m[0])}process.exit(bad?1:0)" <files>
  ```
- **Self-closing PascalCase component tags in `.mdc` are closed at compile time.** `apps/tuffex-docs/modules/remark-close-component-tags.ts` (and the equivalent in `apps/tuff-web/modules/`) rewrites self-closing PascalCase tags like `<TuffDocSourceLink />` into explicit pairs before HTML parsing so trailing prose sections are never swallowed; lowercase tags (`<i class="…" />`) are untouched.
- **Frontmatter YAML traps.** An unquoted `: ` inside a frontmatter value (`description: A launcher: search and preview`) breaks YAML parsing and drops the page into the misc bucket even when fence and parity checks pass. Quote any value containing `: `; verify the compiled navigation via `pnpm -C apps/tuffex-docs exec vitest run build/scaffold.test.ts`.

---

## Verify the rendered page

Docs are a display; confirm the page shows the change rather than assuming the file edit was enough.

- Start the standalone docs server (`pnpm -C apps/tuffex-docs run dev`, listening on `http://127.0.0.1:3210/en` / `/zh`) or preview the staged `.dist-cf/` static build (`pnpm -C apps/tuffex-docs run preview`), and verify the updated section and live demo render cleanly without hydration warnings.
- For a pure visual change, SSR-render the real component against the built CSS and screenshot it headless (`renderToString` from `packages/tuffex` so bare `vue` resolves, plus `dist/es/<comp>/style.css` and compiled `packages/components/style/variables.scss`). Pause animations in the harness (`animation-play-state: paused` with a negative `animation-delay`) so the still frame is readable.
- **Re-render the SSR body after every rebuild.** Scoped styles are keyed by a `data-v-<hash>` that changes with the SFC. Reusing HTML from the previous build leaves only unscoped rules matching and the component renders as giant unstyled boxes. Assert the body hash and CSS hash match before judging the screenshot.
- **Frame-driven SVG geometry is verified from sampled frames, not screenshots** (`TxFusionSurface`). Record `path.getAttribute('d')` and inline transforms across rAF frames rather than relying on a single delayed screenshot.
