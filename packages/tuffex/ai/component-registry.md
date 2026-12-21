# TuffEx AI Component Registry (Core Quick Reference)

> Library: `@talex-touch/tuffex` v0.9.15 | Default Surface: `refraction` | Core Recommended: 45 | Total Indexed: 312

## Core Rules

- **Default surface is `refraction`**: all surface containers default to `refraction` and degrade cleanly to semantic `solid` (`fallbackMode: 'solid'`) when `@talex-touch/tuffex-fx` is not registered.
- **Live optical refraction**: call `registerTuffexFxSurface()` or wrap the app root in `<TxSurfaceProvider mode="refraction">` from `@talex-touch/tuffex-fx`; pass `surface="solid"` or `<TxSurfaceProvider mode="solid">` when an opaque surface is required.
- **Canonical vocabularies**:
  - `TxSize`: `xs | sm | md | lg` (never `small | medium | large | default | xlarge`)
  - `TxTone`: `neutral | primary | success | warning | danger | info`
  - `TxVariant`: `solid | soft | outline | ghost`
  - `TxValidationState`: `default | error | warning | success`
- **Zero custom CSS**: compose pages with `TxPageShell`, `TxPageHeader`, `TxSection`, `TxField`, `TxGrid` + `presetTuffex()` semantic UnoCSS utilities (`bg-tx-*`, `text-tx-*`, `border-tx-*`, `ring-tx-*`). Never use `dark:` prefixes or raw Tailwind colors.
- **Never nest `TxCard` inside `TxCard`**: group content with `TxSection` and whitespace.
- **Inspect full props on demand**: run `npx tuffex doc <ComponentName>` or `npx tuffex ls --tier <core|fx|ai|charts|editors|terminal|all>`.

## Modular Packages

| Package | Tier | Layer | Components | Purpose |
| --- | --- | --- | --- | --- |
| `@talex-touch/tuffex` | `core` | L1 | 170 | Base Vue 3 UI primitives and zero-CSS Layout Kit with default refraction surfaces (graceful solid fallback when FX is unregistered) and zero heavy dependencies. |
| `@talex-touch/tuffex-fx` | `fx` | L2 | 55 | Optical refraction/glass/liquid surfaces, TxSurfaceProvider refraction renderer, motion primitives, 3D, and device mockups. |
| `@talex-touch/tuffex-ai` | `ai` | L2 | 49 | AI-native chat lists, streaming markdown/text, tool-call cards, reasoning disclosures, approval cards, and agent traces. |
| `@talex-touch/tuffex-charts` | `charts` | L2 | 34 | D3-powered data visualizations and spark charts themed via --tx-* CSS custom properties. |
| `@talex-touch/tuffex-editors` | `editors` | L2 | 3 | CodeMirror 6 code editor and rich markdown editor components. |
| `@talex-touch/tuffex-terminal` | `terminal` | L2 | 1 | Xterm.js interactive terminal emulator component. |

## Core Recommended Components

### Layout Kit

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxField` | `label`, `forId`, `required`, `requiredLabel`, `hint`, `error` | `default`, `error`, `hint`, `label` |
| `TxFlex` | `direction` (row\|row-reverse\|column\|column-reverse), `gap`, `align`, `justify`, `wrap` (nowrap\|wrap\|wrap-reverse), `inline` | `default` |
| `TxGrid` | `variant` (2up\|3up\|4up\|2-1\|…), `cols`, `rows`, `gap`, `minItemWidth`, `justify` (start\|end\|center\|stretch) | `default` |
| `TxPageHeader` | `title`, `description`, `spacing` (compact\|base\|relaxed), `headingLevel`, `bordered`, `breadcrumbsLabel` | `default`, `actions`, `breadcrumbs`, `tabs` |
| `TxPageShell` | `title`, `description`, `maxWidth`, `padding` (none\|sm\|md\|lg), `padded`, `navLabel` | `default`, `actions`, `aside`, `filters`, `footer` |
| `TxSection` | `title`, `description`, `padded`, `surface` (refraction\|solid\|elevated\|recessed\|…), `spacing` (compact\|base\|relaxed), `headingLevel` | `default`, `actions`, `footer` |
| `TxStack` | `direction` (horizontal\|vertical), `gap`, `align`, `justify`, `wrap`, `inline` | `default` |

### Surfaces & Structure

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxCard` | `variant` (solid\|dashed\|plain), `surface` (solid\|elevated\|recessed\|refraction\|…), `fx` (mist\|balanced\|vivid), `shadow` (none\|soft\|medium), `size`, `radius` | `default`, `cover`, `footer`, `header` |
| `TxDivider` | `direction` (horizontal\|vertical), `dashed`, `textPlacement` (left\|center\|right), `gradient` (start\|end\|both) | `default` |

### Actions & Menus

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxButton` | `variant` (primary\|secondary\|ghost\|danger\|…), `size` (sm\|md\|lg), `block`, `type` (primary\|success\|warning\|danger\|…), `plain`, `dashed` | `default` |
| `TxContextMenu` | `modelValue`, `x`, `y`, `width`, `minWidth`, `maxWidth` | `default`, `menu`, `trigger` |
| `TxDropdownMenu` | `modelValue`, `placement` (top-start\|top-end\|bottom-start\|bottom-end\|…), `trigger` (click\|hover), `offset`, `closeOnSelect`, `activationFeedback` | `default`, `trigger` |
| `TxIcon` | `icon`, `name`, `alt`, `size`, `empty`, `colorful` | `empty` |

### Forms & Inputs

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxCheckbox` | `modelValue`, `disabled`, `loading`, `label`, `labelPlacement` (start\|end), `variant` (fill\|checkmark) | `default` |
| `TxForm` | `id`, `model`, `rules`, `schema`, `layout` (stacked\|side\|auto\|inline), `labelPosition` (left\|right\|top) | `default`, `draft` |
| `TxInput` | `modelValue`, `placeholder`, `type` (text\|password\|textarea\|date\|…), `disabled`, `readonly`, `clearable` | `prefix`, `suffix` |
| `TxRadioGroup` | `modelValue`, `disabled`, `type` (button\|standard\|card), `direction` (row\|column), `indicatorVariant` (solid\|outline\|blur\|glass\|…), `refraction` | `default` |
| `TxSearchInput` | `modelValue`, `placeholder`, `disabled`, `clearable`, `remote`, `searchDebounce` | — |
| `TxSelect` | `modelValue`, `placeholder`, `disabled`, `multiple`, `status` (default\|error\|warning), `eager` | `default`, `empty`, `footer`, `group`, `loading` |
| `TxSensitiveInput` | `modelValue`, `placeholder`, `size` (xs\|sm\|md\|lg), `status` (default\|error), `label`, `description` | — |
| `TxSlider` | `modelValue`, `min`, `max`, `step`, `disabled`, `active` | — |
| `TxSwitch` | `modelValue`, `disabled`, `loading`, `size` (small\|default\|large), `variant` (default\|blur\|glass\|refraction), `label` | `default` |
| `TxTextarea` | `modelValue`, `placeholder`, `rows`, `disabled`, `readonly`, `maxLength` | — |

### Data Display

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxAvatar` | `src`, `alt`, `name`, `icon`, `size`, `status` (online\|offline\|busy\|away) | `default`, `edit-trigger` |
| `TxBadge` | `variant` (default\|primary\|success\|warning\|…), `value`, `color`, `dot`, `open` | `default` |
| `TxDataTable` | `columns`, `data`, `rowKey`, `loading`, `loadingVariant` (overlay\|skeleton\|shimmer), `skeletonRows` | ``cell-${column.key}``, ``filter-${column.key}``, ``footer-${column.key}``, ``header-${column.key}``, `empty` |
| `TxDescriptions` | `columns`, `layout` (horizontal\|vertical), `size` (sm\|md), `emptyText`, `labelWidth` | `default` |
| `TxKbd` | `size` (sm\|md), `tone` (default\|primary) | `default` |
| `TxStatCard` | `value`, `label`, `iconClass`, `clickable`, `insight`, `variant` (default\|progress) | `label`, `meta`, `value` |
| `TxStatusBadge` | `text`, `icon`, `status` (success\|warning\|danger\|info\|…), `statusKey` (granted\|denied\|notDetermined\|unsupported), `size` (sm\|md), `os` (macos\|windows\|linux) | — |
| `TxTag` | `label`, `icon`, `color`, `background`, `border`, `size` (sm\|md) | `default` |

### Navigation

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxBreadcrumb` | `items`, `separatorIcon`, `ariaLabel` | — |
| `TxPagination` | `currentPage`, `pageSize`, `pageSizes`, `pageSizeLabel`, `total`, `totalPages` | `info` |
| `TxSidebarNav` | `items`, `groups`, `modelValue`, `query`, `workspace`, `workspaceLabel` | `footer`, `group-action`, `item-icon`, `workspace` |
| `TxSteps` | `direction` (horizontal\|vertical), `size` (small\|medium\|large), `active` | `default` |
| `TxTabs` | `modelValue`, `defaultValue`, `placement`, `offset`, `navMinWidth`, `navMaxWidth` | — |

### Feedback & Overlays

| Component | Key Props | Slots |
| --- | --- | --- |
| `TxAlert` | `type` (info\|success\|warning\|error), `title`, `message`, `closable`, `showIcon`, `closeLabel` | `default`, `title` |
| `TxDrawer` | `title`, `visible`, `size`, `full`, `direction` (left\|right\|top\|bottom), `showHeader` | `default`, `footer`, `header` |
| `TxEmptyState` | `preset` (empty\|no-data\|no-selection\|search-empty\|…), `variant` (empty\|no-data\|no-selection\|search-empty\|…), `title`, `description`, `icon`, `iconSize` | `actions`, `description`, `icon`, `title` |
| `TxModal` | `modelValue`, `title`, `width`, `fullscreen`, `closeLabel`, `surface` | `default`, `footer`, `header` |
| `TxPopover` | `modelValue`, `disabled`, `eager`, `placement` (top\|top-start\|top-end\|bottom\|…), `offset`, `width` | `default`, `reference` |
| `TxSkeleton` | `loading`, `variant` (text\|rect\|circle), `width`, `height`, `radius`, `lines` | `default` |
| `TxSpinner` | `size`, `strokeWidth`, `variant` (ring\|spokes), `fallback`, `visible`, `label` | — |
| `TxToastHost` | `position`, `visibleToasts`, `expand`, `gap`, `offset`, `swipeToDismiss` | — |
| `TxTooltip` | `modelValue`, `content`, `disabled`, `trigger` (hover\|click\|focus\|manual), `openDelay`, `closeDelay` | `default`, `content` |

## Copy-Paste Layout Blocks (`npx tuffex add <block>`)

| Block | File | Description |
| --- | --- | --- |
| `page-crud` | `page-crud/CrudResourcePage.vue` | Full list-filter-inspect-create resource management page built with TxPageShell, TxPageHeader, TxSection, TxDataTable, TxDrawer, and TxEmptyState with zero custom CSS. |
| `settings-page` | `settings-page/SettingsPage.vue` | Structured multi-section application settings page with form validation, responsive 2-up grids, save/reset bar, and danger zone using TxPageShell, TxSection, TxField, and TxGrid. |
| `detail-drawer` | `detail-drawer/DetailDrawer.vue` | Slide-over resource inspector with read-only metadata summary, inline edit mode, validation, and sticky footer actions built from TxDrawer, TxSection, TxDescriptions, and TxField. |
| `ai-workspace` | `ai-workspace/AiWorkspacePage.vue` | Three-pane AI assistant workspace with thread list navigation, starter prompts, conversation viewport, prompt composer, and inspectable context/trace aside panel. |

## Deprecated Components (Do Not Use)

| Deprecated | Use Instead | Reason |
| --- | --- | --- |
| `TModal` | `TxModal` | Legacy unprefixed modal alias; use TxModal. |
| `TuffProgress` | `TxProgressBar` | Legacy minimal progress component superseded by TxProgressBar. |
| `TxBlankSlate` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="empty" />. |
| `TxBlowDialog` | `TxModal` | Overlapping legacy dialog; use TxModal with default refraction surface or TxSurfaceProvider. |
| `TxBottomDialog` | `TxDrawer` | Overlapping legacy bottom dialog; use TxDrawer (direction="bottom") or TxModal. |
| `TxEmpty` | `TxEmptyState` | Legacy empty placeholder superseded by <TxEmptyState preset="empty" />. |
| `TxErrorState` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="error" />. |
| `TxFlatDropdown` | `TxDropdownMenu` | Legacy flat dropdown; use canonical TxDropdownMenu with keyboard navigation and activation feedback. |
| `TxFlatRadio` | `TxRadioGroup` | Legacy flat radio group; use canonical TxRadioGroup. |
| `TxFlatRadioItem` | `TxRadio` | Legacy flat radio item; use canonical TxRadio inside TxRadioGroup. |
| `TxFlatSelect` | `TxSelect` | Legacy flat select variant; use canonical TxSelect. |
| `TxFlatSelectItem` | `TxSelectItem` | Legacy flat select item; use TxSelectItem inside TxSelect. |
| `TxGridLayout` | `TxGrid` | Overlapping grid wrapper superseded by TxGrid with CSS-only responsive presets. |
| `TxGuideState` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="guide" />. |
| `TxLoadingState` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="loading" /> or TxSkeleton. |
| `TxNoData` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="no-data" />. |
| `TxNoSelection` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="no-selection" />. |
| `TxOfflineState` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="offline" />. |
| `TxPermissionState` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="permission" />. |
| `TxPopperDialog` | `TxPopover` | Overlapping legacy anchored dialog; use TxPopover for anchored floating surfaces. |
| `TxProgress` | `TxProgressBar` | Legacy minimal progress alias superseded by TxProgressBar. |
| `TxSearchEmpty` | `TxEmptyState` | Thin preset wrapper superseded by <TxEmptyState preset="search-empty" />. |
| `TxTouchTip` | `TxTooltip` | Overlapping legacy tip dialog; use TxTooltip for hints or TxModal for confirmations. |
