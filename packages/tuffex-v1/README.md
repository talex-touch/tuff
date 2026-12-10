# TuffEx 1.0 Foundation (`packages/tuffex-v1`)

Clean-slate multi-framework incubation workspace for **TuffEx 1.0**, built on the **Big-Tech Shared-Engine Pattern** (inspired by Zag.js, Ark UI, Adobe Spectrum, and Shoelace).

> Coexists cleanly with the frozen `0.9.x` `@talex-touch/tuffex*` line during incubation. Graduates to `@talex-touch/tuffex-*@1.0.0` once API parity and external release criteria are met.

## Architecture

| Layer | Package | License | Runtime Deps | Responsibility |
| --- | --- | --- | --- | --- |
| **L0-A** | `@talex-touch/tuffex-v1-tokens` | MIT | 0 | W3C DTCG single-source tokens, CSS `light-dark()`, order-independent `@layer`, Tailwind v4 & UnoCSS bridges, Shadow DOM `TOKENS_CSS`. |
| **L0-B** | `@talex-touch/tuffex-v1-styles` | MIT | 0 | 12 pure data-attribute CSS modules in `@layer base.tuffex` / `@layer components.tuffex` (zero `utilities` layer, zero `!important`, zero `:deep()`), plus `STYLES_CSS` for Shadow DOM. |
| **L0-C** | `@talex-touch/tuffex-v1-machines` | MIT | 0 | 64 headless prop-getters (`connect*()`), keyboard FSM transitions, 6 closed token vocabularies, structural surface isolation (`chrome` vs `content`), zero-dep Standard Schema v1 validation, AI Guardrail Registry, and zero-dep MCP Tooling Engine. |
| **L1-Vue** | `@talex-touch/tuffex-v1-vue` | MIT | `machines` | Ultra-thin Vue 3.5+ shell (64 components) with SSR-safe `provide/inject` context (`TxSurfaceProvider`, `TxField`). |
| **L1-React** | `@talex-touch/tuffex-v1-react` | MIT | `machines` | Ultra-thin pure React 18/19 shell (64 components) with **zero `@vue/reactivity`** and native React Context. |
| **L1-WC** | `@talex-touch/tuffex-v1-wc` | MIT | `machines`, `tokens`, `styles` | Pure Custom Elements v1 (64 elements) with real open Shadow DOM, singleton `adoptedStyleSheets`, CSS `::part()`, and `ElementInternals` form association (**zero Vue/React runtime**). |
| **Gate** | `@talex-touch/tuffex-v1-parity` | MIT (private) | Workspace only | Cross-framework parity test suite asserting identical DOM, ARIA, keyboard, surface isolation, MCP guardrails, and bundle hygiene across Vue 3, React 19, and Shadow DOM WC. |

## Core Invariants

1. **Default Solid + Structural Surface Isolation**: Content containers (`TxCard`, `TxStatCard`) default to opaque `solid` and stay opaque even under `<TxSurfaceProvider mode="refraction" scope="chrome">`; only floating chrome (`TxSelect`, `TxDialog`, `TxDrawer`, `TxPopover`, `TxTooltip`, `TxCombobox`, `TxDatePicker`, `TxCommandPalette`, `TxMenu`, `TxContextMenu`, `TxHoverCard`, `TxToast`) adopts `refraction`.
2. **Zero CSS-in-JS Runtime Coupling**: Built `.js` outputs never import `.css` files, keeping Node ESM, SSR, Vitest, and edge workers crash-free.
3. **Pure MIT & Zero Cross-Runtime Bloat**: React never pulls `@vue/reactivity`; Web Components never pull Vue or React.
4. **Complete 64-Component Core Suite (100% Vue 3 / React 19 / Shadow DOM WC Parity)**:
   - **Action & Surface (3)**: `TxButton`, `TxIconButton`, `TxCard`
   - **Forms & Inputs (19)**: `TxInput`, `TxTextarea`, `TxField`, `TxSwitch`, `TxCheckbox`, `TxRadioGroup`, `TxSelect`, `TxSlider`, `TxPinInput`, `TxForm` (Standard Schema v1), `TxSearchInput`, `TxNumberInput`, `TxSegmentedControl`, `TxCombobox`, `TxCalendar`, `TxDatePicker`, `TxColorSwatch`, `TxFileDropzone`, `TxStepper`
   - **Data & Display (15)**: `TxDataTable`, `TxTable`, `TxPagination`, `TxTree`, `TxTimeline`, `TxStatCard`, `TxStatusBadge`, `TxKbd`, `TxCode`, `TxLink`, `TxEmptyState`, `TxBadge`, `TxTag`, `TxAvatar`, `TxSkeleton`
   - **Feedback (3)**: `TxAlert`, `TxProgress`, `TxSpinner`
   - **Navigation & Floating Chrome Overlays (12)**: `TxTabs`, `TxAccordion`, `TxBreadcrumb`, `TxDialog`, `TxDrawer`, `TxPopover`, `TxTooltip`, `TxCommandPalette`, `TxMenu`, `TxContextMenu`, `TxHoverCard`, `TxToast`
   - **Layout & Typography (12)**: `TxAppShell`, `TxPage`, `TxPageHeader`, `TxSection`, `TxGrid`, `TxStack`, `TxDivider`, `TxHeading`, `TxText`, `TxCollapsible`, `TxScrollArea`, `TxSplitter`
5. **AI Guardrail Registry & Zero-Dependency MCP Engine**:
   - `buildTuffexV1Registry()` (64-component machine-readable schema), `validateTuffexV1Markup()`, and `TUFFEX_V1_MCP_TOOLS` / `handleTuffexV1McpToolCall()` (`tuffex_list_components`, `tuffex_get_component`, `tuffex_validate_sfc`, `tuffex_check_surface_isolation`) exported from `@talex-touch/tuffex-v1-machines`.
