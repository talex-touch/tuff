# @talex-touch/tuffex-charts

SVG D3-powered chart primitives, spark charts, motion metrics, and optional ECharts host wrappers for TuffEx (Vue 3).

## Architecture Layer

- **Layer 2** (optional Charts add-on): depends only on `@talex-touch/tuffex-core` (Layer 0) and `@talex-touch/tuffex` (Layer 1).
- Never depends on sibling Layer 2 packages (`tuffex-fx`, `tuffex-ai`, `tuffex-editors`, `tuffex-terminal`).
- Owns `d3-array`, `d3-geo`, `d3-sankey`, `d3-scale`, `d3-shape`, with optional peer `echarts`.

## Installation

```bash
pnpm add @talex-touch/tuffex @talex-touch/tuffex-charts
```
