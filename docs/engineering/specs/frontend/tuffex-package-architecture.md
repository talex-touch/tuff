# TuffEx Modular Package Architecture (v2)

> Unidirectional 3-layer ESM-only package graph for the TuffEx Vue 3 component ecosystem, enforced by `packages/tuffex/scripts/audit-package-dag.mjs`.

---

## Layer Hierarchy (Strictly Unidirectional DAG)

```mermaid
flowchart TD
    L0["Layer 0: @talex-touch/tuffex-core\n(Headless state, vocab, surface contract, a11y/DOM)"]
    L1["Layer 1: @talex-touch/tuffex\n(Base + Layout Kit, solid default surface, ZERO heavy deps)"]
    FX["Layer 2: @talex-touch/tuffex-fx\n(Refraction, glass, liquid, motion, 3D, device-mockup)\ngsap + optional three"]
    AI["Layer 2: @talex-touch/tuffex-ai\n(Chat, agents, stream-markdown/text, tool-call, reasoning)\nmarked, dompurify + optional shiki/mermaid/katex"]
    CH["Layer 2: @talex-touch/tuffex-charts\n(D3 SVG charts, spark-chart, motion-metric)\nd3-* + optional echarts"]
    ED["Layer 2: @talex-touch/tuffex-editors\n(code-editor, markdown-editor)\n@codemirror/*, @lezer/highlight, yaml"]
    TM["Layer 2: @talex-touch/tuffex-terminal\n(terminal)\n@xterm/*"]

    L1 --> L0
    FX --> L1
    FX --> L0
    AI --> L1
    AI --> L0
    CH --> L1
    CH --> L0
    ED --> L1
    ED --> L0
    TM --> L1
    TM --> L0
```

### Hard Architectural Invariants

1. **Layer 0 (`@talex-touch/tuffex-core`)** never imports Layer 1 or Layer 2.
2. **Layer 1 (`@talex-touch/tuffex`)** is the default install (Base + Layout Kit: `TxPageShell`, `TxPageHeader`, `TxSection`, `TxField`, CSS-only `TxGrid`, `TxEmptyState`, plus core UI primitives). It **never** imports any Layer 2 package or component, and carries **zero** heavy runtime dependencies:
   - Banned from `@talex-touch/tuffex` manifests and sources: `@xterm/*`, `@codemirror/*`, `@lezer/*`, `d3-*`, `echarts`, `three`, `@types/three`, `gsap`, `shiki`, `@shikijs/*`, `mermaid`, `katex`, `yaml`, `@better-scroll/*`.
3. **Layer 2 packages are mutually independent**: `tuffex-fx`, `tuffex-ai`, `tuffex-charts`, `tuffex-editors`, and `tuffex-terminal` each depend **only** on Layer 0 (`@talex-touch/tuffex-core`) and Layer 1 (`@talex-touch/tuffex`), never on each other.
4. **Zero circular dependencies**: no direct 2-node (`A <-> B`) or multi-node strongly connected component (SCC) cycles inside any package.
5. **ESM-only distribution**: all packages ship `"type": "module"` ESM entries with `.d.ts` declarations and per-component `style.css` subpaths (no CommonJS `dist/lib` duplication).
6. **Linked versioning**: `@talex-touch/tuffex` and the 5 Layer 2 packages share linked release versions.

---

## Surface Provider Inversion (`solid` Default, `refraction` Opt-In)

Layer 1 defaults every container (`TxCard`, `TxDialog`, `TxModal`, `TxDrawer`, etc.) to `solid` (semantic `--tx-*` surface + 1px inset ring, zero `backdrop-filter` or SVG glass overhead).

Instead of Layer 1 importing refraction/glass renderers from Layer 2, `@talex-touch/tuffex/utils` exposes an inversion registry (`TxSurfaceProvider`, `useTxSurface()`, `registerTxSurfaceRenderer()`). Applications that want glass/refraction surfaces install `@talex-touch/tuffex-fx` and wrap their root in `<TxSurfaceProvider mode="refraction">` from `@talex-touch/tuffex-fx`, which registers the refraction/flow-light renderer at runtime.

```vue
<script setup lang="ts">
import { TxSurfaceProvider } from '@talex-touch/tuffex-fx'
</script>

<template>
  <TxSurfaceProvider mode="refraction">
    <RouterView />
  </TxSurfaceProvider>
</template>
```

Without `@talex-touch/tuffex-fx` registered, explicit `surface="refraction"` degrades cleanly to CSS solid/elevated surface with a dev-only warning.

---

## Package Ownership Summary

| Layer | Package | Path | Component Count | Heavy / Domain Dependencies |
| ----- | ------- | ---- | --------------- | --------------------------- |
| 0 | `@talex-touch/tuffex-core` | `packages/tuffex-core` | Headless primitives & contracts | `@floating-ui/dom`, `@vue/reactivity` |
| 1 | `@talex-touch/tuffex` | `packages/tuffex` | 119 (101 base + 4 Layout Kit + 14 zero-heavy primitives) | `@floating-ui/vue`, `marked`, `dompurify` (ZERO heavy deps) |
| 2 | `@talex-touch/tuffex-fx` | `packages/tuffex-fx` | 49 + refraction `TxSurfaceProvider` | `gsap`, optional peer `three` |
| 2 | `@talex-touch/tuffex-ai` | `packages/tuffex-ai` | 37 | `marked`, `dompurify`, optional peers `shiki`, `@shikijs/engine-javascript`, `mermaid`, `katex` |
| 2 | `@talex-touch/tuffex-charts` | `packages/tuffex-charts` | 3 (`charts`, `spark-chart`, `motion-metric`) | `d3-array`, `d3-geo`, `d3-sankey`, `d3-scale`, `d3-shape`, optional peer `echarts` |
| 2 | `@talex-touch/tuffex-editors` | `packages/tuffex-editors` | 2 (`code-editor`, `markdown-editor`) | `@codemirror/*`, `@lezer/highlight`, `yaml`, `marked`, `dompurify`, optional peers `katex`, `shiki` |
| 2 | `@talex-touch/tuffex-terminal` | `packages/tuffex-terminal` | 1 (`terminal`) | `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-image`, `@xterm/addon-webgl` |

---

## Shared Leaf Utilities in `@talex-touch/tuffex/utils`

To preserve strict mutual independence across Layer 2 packages without code duplication, pure framework-light helpers live in Layer 1 (`packages/tuffex/packages/utils/`) and are exported from `@talex-touch/tuffex/utils`:

- `useAutoTheme` — reactive light/dark observer used by charts, matrix-loader, thinking-orb, and stream-markdown
- `segmentWords` — `Intl.Segmenter` word tokenizer used by `stream-text`, `motion-text`, `neon-text`, and `markdown-editor`
- `cjkEmphasisExtension` & `createMathExtension` — zero-runtime-dep `marked` extensions shared by `stream-markdown` and `markdown-editor`
- `animation/spring` (`stepSpring`, `springSteps`, `resolveTransition`) — spring physics math shared by Layer 1, `tuffex-fx`, and `tuffex-charts`
- `surface-provider` (`TxSurfaceProvider`, `useTxSurface`, `registerTxSurfaceRenderer`) — surface inversion contract
- `unocss-preset` (`presetTuffex`) — official UnoCSS semantic utility preset

---

## Automated Enforcement

Run the static DAG gate (and its 14-case self-test) from `packages/tuffex`:

```bash
pnpm -C packages/tuffex run audit:dag
pnpm -C packages/tuffex run audit:dag:self-test
```

The gate fails CI if any package violates layer direction, introduces a Layer 2 <-> Layer 2 edge, introduces any direct or multi-node component cycle, or re-introduces a banned heavy dependency into `@talex-touch/tuffex`.
