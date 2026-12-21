---
name: tuffex-ui
description: >-
  Build product UIs with TuffEx (@talex-touch/tuffex) and its modular packages.
  Trigger when writing Vue pages, forms, tables, drawers, settings, or AI views
  consuming TuffEx. Enforces CLI discovery, Layout Kit, semantic tokens, default
  refraction surfaces, canonical prop vocabularies, and zero custom CSS.
---

# Building Product UIs with TuffEx

Ruleset strictly for **consuming** TuffEx in product code (not editing TuffEx library internals).

## 1. Query Before Writing

Never guess props, slots, or package imports. Inspect the generated registry first:

```bash
npx tuffex ls                   # Curated ~45 core AI-recommended components
npx tuffex ls --tier ai         # Optional tiers: fx | ai | charts | editors | terminal | all
npx tuffex doc TxDataTable      # Exact import, props, defaults, variants, slots, examples
npx tuffex blocks               # List zero-CSS copy-paste layout blocks
npx tuffex add page-crud        # Copy a block into src/components/tuffex-blocks
```

Machine-readable catalogs: `packages/tuffex/ai/component-registry.json`, `packages/tuffex/ai/component-registry.md`, and `/llms.txt`.

## 2. Modular Packages (Strict DAG)

Install `@talex-touch/tuffex` by default (Base + Layout Kit, zero heavy deps). Add Layer 2 packages only when needed:

| Package | Scope |
| --- | --- |
| `@talex-touch/tuffex` | Layout Kit, cards, buttons, forms, tables, modals, drawers, empty states |
| `@talex-touch/tuffex-fx` | Optical refraction renderer (`registerTuffexFxSurface` / `TxSurfaceProvider`), glass/liquid/motion/3D/mockups |
| `@talex-touch/tuffex-ai` | Chat, streaming markdown/text, tool calls, reasoning, approval cards |
| `@talex-touch/tuffex-charts` | D3 charts, spark charts, metric plots |
| `@talex-touch/tuffex-editors` | CodeMirror 6 code editor, rich markdown editor |
| `@talex-touch/tuffex-terminal` | Xterm.js terminal |

Layer 2 packages never import each other; never deep-import internal files across packages.

## 3. Surfaces: Default `refraction` (Automatic `solid` Fallback)

All surface containers (`TxCard`, `TxSection`, `TxModal`, `TxDrawer`, `TxDialog`, `TxPopover`, `TxSelect`, `TxDropdownMenu`, `TxCommandPalette`) default to `refraction` (`TX_DEFAULT_SURFACE_MODE = 'refraction'`). Call `registerTuffexFxSurface()` at app entry or wrap the root in `<TxSurfaceProvider mode="refraction">` from `@talex-touch/tuffex-fx` for live optical refraction; hosts without `@talex-touch/tuffex-fx` registered degrade gracefully and silently to semantic `solid` (`fallbackMode: 'solid'`). Override to `solid` only when explicitly confirmed.

```vue
<!-- Good: default refraction everywhere with FX registered at app root -->
<TxSurfaceProvider mode="refraction">
  <TxCard shadow="none" size="md">...</TxCard>
</TxSurfaceProvider>

<!-- Good: explicit override when an opaque surface is required -->
<TxCard surface="solid" shadow="none" size="md">...</TxCard>
```

## 4. Zero Custom CSS: Layout Kit + `presetTuffex()`

Build screens from `TxPageShell`, `TxPageHeader`, `TxSection`, `TxField`, `TxGrid`, `TxStack`, `TxFlex` plus `presetTuffex()` semantic UnoCSS utilities. Do not add `<style>` blocks in product pages for layout or colors.

Semantic utilities (auto-adapt across light, dark, and high-contrast themes):
- **Surfaces**: `bg-tx-canvas`, `bg-tx-base`, `bg-tx-elevated`, `bg-tx-recessed`, `bg-tx-tint`
- **Ink**: `text-tx-primary`, `text-tx-regular`, `text-tx-subtle`, `text-tx-muted`, `text-tx-danger`, `text-tx-success`, `text-tx-warning`, `text-tx-info`
- **Lines/Rings**: `border-tx-line`, `border-tx-strong`, `ring-tx-line`, `ring-tx-focus`

```vue
<!-- Good: semantic tokens, no dark:, no <style>, TxSection instead of nested TxCard -->
<TxPageShell padded>
  <template #header>
    <TxPageHeader title="API tokens" description="Manage workspace credentials." />
  </template>
  <TxSection title="Active keys" padded>
    <TxGrid variant="2up" gap="md">
      <TxField label="Token name" for-id="tok-name" required>
        <TxInput id="tok-name" v-model="name" />
      </TxField>
    </TxGrid>
  </TxSection>
</TxPageShell>

<!-- Avoid: primitive colors, dark: prefix, hex literal, nested TxCard -->
<TxCard class="bg-white dark:bg-slate-900 border-[#e5e7eb]">
  <TxCard class="text-gray-600 bg-blue-500">...</TxCard>
</TxCard>
```

## 5. Canonical Prop Vocabularies

| Vocabulary | Good | Avoid |
| --- | --- | --- |
| `TxSize` | `'xs' \| 'sm' \| 'md' \| 'lg'` | `'mini'`, `'small'`, `'medium'`, `'default'`, `'large'`, `'xlarge'`, `'xl'` |
| `TxTone` | `'neutral' \| 'primary' \| 'success' \| 'warning' \| 'danger' \| 'info'` | `'muted'`, `'brand'`, `'destructive'`, `'warn'` |
| `TxVariant` | `'solid' \| 'soft' \| 'outline' \| 'ghost'` | `'filled'`, `'outlined'`, `'bordered'`, `'minimal'` |
| `TxValidationState` | `'default' \| 'error' \| 'warning' \| 'success'` | `'invalid'`, `'valid'`, `'danger'` |

## 6. Deprecated Overlapping Components

| Avoid | Use Instead |
| --- | --- |
| `TxBlowDialog`, `TModal` | `TxModal` |
| `TxBottomDialog` | `TxDrawer` (`direction="bottom"`) or `TxModal` |
| `TxPopperDialog` / `TxTouchTip` | `TxPopover` / `TxTooltip` |
| `TxFlatSelect` / `TxFlatDropdown` / `TxFlatRadio` | `TxSelect` / `TxDropdownMenu` / `TxRadioGroup` |
| `TxBlankSlate`, `TxEmpty`, `TxNoData`, `TxNoSelection`, `TxSearchEmpty`, `TxErrorState`, `TxOfflineState`, `TxPermissionState`, `TxLoadingState`, `TxGuideState` | `TxEmptyState` (`preset="..."`) |
| `TuffProgress` / `TxGridLayout` | `TxProgressBar` / `TxGrid` |

## 7. Structure, A11y & Guardrails

- **No nested `TxCard`**: group with `TxSection`, spacing, or `border-tx-line`.
- **Overlays**: toggle `TxModal` (`v-model`) and `TxDrawer` (`v-model:visible`) via props—never root `v-if`.
- **Loading**: use `TxDataTable` `loading-variant="skeleton"` or `TxSkeleton`; never hand-roll pulse divs.
- **Type & Layout**: 13–14px (`text-sm`) body, 12px (`text-xs`) helper, `font-semibold` headings, never `font-bold` on prose; put `min-w-0` on truncating flex/grid children; use `<TxButton>` or `<button type="button">` instead of clickable `<div>`.
- **ESLint**: enable `@talex-touch/eslint-plugin-tuffex` (`recommended`) to enforce all 6 rules (`no-primitive-colors`, `no-dark-variant`, `no-deprecated-components`, `no-deprecated-props`, `no-nested-cards`, `no-cross-layer-imports`).
