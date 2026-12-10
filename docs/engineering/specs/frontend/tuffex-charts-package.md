# TuffEx Charts Package (`@talex-touch/tuffex-charts`)

> **Status (Architecture v2)**: `@talex-touch/tuffex-charts` is a standalone Layer 2 workspace package at `packages/tuffex-charts`, part of the modular 3-layer TuffEx split (see [TuffEx Package Architecture](./tuffex-package-architecture.md)).
>
> - Houses `charts`, `spark-chart`, and `motion-metric` (`packages/tuffex-charts/src/`).
> - Exports root (`@talex-touch/tuffex-charts`), component subpaths (`@talex-touch/tuffex-charts/charts`, `@talex-touch/tuffex-charts/spark-chart`, `@talex-touch/tuffex-charts/motion-metric`), deep chart family subpaths (`@talex-touch/tuffex-charts/charts/src/*`), and CSS (`./style.css`, `./*/style.css`).
> - Reference sources for kumo-parity charts live in the `research/kumo-reference/` directory of archived task record [`08-30-tuffex-charts`](https://github.com/talex-touch/tuff/tree/0ca5b37b8c4a8e177b6dc0ac06f30e51c5ea748e/.trellis/tasks/archive/2026-08/08-30-tuffex-charts/research/kumo-reference) (kumo is MIT; attribute ports in code comments).

---

## Package Boundaries

- **Layer 2 unidirectional DAG**: depends **only** on `@talex-touch/tuffex-core` (Layer 0), `@talex-touch/tuffex` (Layer 1), `@talex-touch/utils`, and D3 micro-modules (`d3-array`, `d3-geo`, `d3-sankey`, `d3-scale`, `d3-shape`). Never imports sibling Layer 2 packages (`tuffex-fx`, `tuffex-ai`, `tuffex-editors`, `tuffex-terminal`).
- **ECharts is strictly an optional peer dependency**: the SVG D3 chart primitives, `TxSparkChart`, and `TxMotionMetric` require zero ECharts runtime; only the optional ECharts host wrappers (`TxEChart`, `TxHeatmapChart`, `charts/src/echart`) dynamically load `echarts` when installed by the consumer.
- **ESM-only build**: outputs `dist/index.js`, `dist/*/index.js`, `dist/charts/src/*/index.js`, `.d.ts` declarations, `dist/style.css`, and per-component `dist/*/style.css`.

## Theming Contract

- Components read colors **only** through `--tx-chart-*` and `--tx-*` variables, themed under both `.dark` and `[data-theme='dark']`. Theme observation uses `useAutoTheme` from `@talex-touch/tuffex/utils`. There is no `isDarkMode` prop anywhere — do not add one.
- `ChartPalette` (JS literals, kumo-compatible signatures with `isDark` params) exists for consumers outside chart components. `categoricalVar(i)` returns theme-following `var()` references for templates.
- Continuous color interpolation (choropleth ramp) happens in CSS via `color-mix(in oklab, …)` between `--tx-chart-map-scale-*` stops — never parse colors in JS for theming.

## Component Conventions

- Directory shape mirrors tuffex: `src/<component>/{index.ts, src/{TxX.vue, types.ts}, __tests__/}`; `Tx` prefix + `defineOptions({ name })`; barrel exports both value and types.
- **Vue Boolean-prop trap (bitten twice here):** an absent Boolean prop is cast to `false`, so `props.flag ?? auto` never reaches the auto branch. Tri-state props (`boolean | 'auto'`, default `'auto'`) are the established fix — `TxChartTooltip.open`, `TxSankeyChart.showNodeValues`.
- Generic SFCs (`generic="T"`, accessor props) compile to functions: `InstanceType<typeof comp>` does not apply (maps exports no `*Instance` types), and a deep `ref` holding `T` unwraps it (`UnwrapRef<T> ≠ T`) — use `shallowRef`.
- Interactive elements are semantic: a legend item with a click listener renders a native `<button type="button">`, never `div role="button"`.
- All components accept explicit `width` (SSR/tests — jsdom measures 0); interactive math (brush, roam, clustering, tooltip placement) lives in pure modules with unit tests.
- HTML-string formatters from kumo became slots everywhere (no XSS-escaping surface). Cluster/"+N more" wording is overridable via function props, per the no-i18n convention.

## Chart Context (custom layers)

`TxChart` provides `TxChartContext` (scales, plot rect, pointer, palette allocation, bar lane/stack layout) via `chartContextKey`; series/axes throw outside it. Bars: no `stack` → side-by-side lanes; shared `stack` key → stacked, with stacked totals feeding the auto y domain (stacked bar series deliberately report `y: null` extents).

## Known Divergences from kumo (intentional — don't "fix")

Registered in the parity appendix of the archived task record [`08-30-tuffex-charts/design.md`](https://github.com/talex-touch/tuff/blob/0ca5b37b8c4a8e177b6dc0ac06f30e51c5ea748e/.trellis/tasks/archive/2026-08/08-30-tuffex-charts/design.md) §12: no `echarts`/`isDarkMode`/`optionUpdateBehavior`/`onEvents` props; `enableLegendSelection` → `v-model:hidden-series` + `highlighted-series`; tooltip boundary simplified to container clamp + viewport flip; no transient out-of-brush dimming; hover emphasis that dims or recolours (series blur, sankey adjacency, choropleth blur) snaps instead of easing over `stateAnimation`, per the TuffEx hover rule — only geometric emphasis (arc shift, bubble scale) keeps 300ms `cubicOut`, and the ECharts host sets `stateAnimation.duration: 0`; `projection` takes a d3-geo instance (`null` = equirectangular); sankey cycles degrade to empty render + dev warning instead of throwing.

## Docs

Component documentation and interactive demos live in `apps/tuffex-docs/content/docs/components/` (charts / chart-colors / timeseries-chart / maps / sankey-chart / custom-chart / spark-chart / motion-metric × zh/en). Map demos fetch world GeoJSON from a CDN at runtime — the package ships no geo data by design.
