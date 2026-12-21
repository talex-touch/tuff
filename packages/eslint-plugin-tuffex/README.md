# `@talex-touch/eslint-plugin-tuffex`

ESLint 9 flat-config guardrails for building product UIs with `@talex-touch/tuffex` and its modular Layer 2 packages.

## Usage (ESLint 9 Flat Config)

```js
import tuffex from '@talex-touch/eslint-plugin-tuffex'

export default [
  // ...your Vue / TypeScript flat config
  tuffex.configs.recommended, // or tuffex.configs.strict
]
```

## Rules

| Rule | Default (`recommended`) | Description |
| --- | --- | --- |
| `tuffex/no-primitive-colors` | `error` | Disallows hardcoded hex colors and raw Tailwind/UnoCSS palettes (`bg-blue-500`, `text-gray-600`, `bg-white`, `bg-[#fff]`); enforces `--tx-*` tokens and `presetTuffex()` utilities. |
| `tuffex/no-dark-variant` | `error` | Disallows redundant `dark:` prefixes; semantic `--tx-*` utilities adapt automatically across light, dark, and high-contrast themes. |
| `tuffex/no-deprecated-components` | `warn` (`error` in `strict`) | Reads `component-registry.json` to flag deprecated overlapping components (`TxBlowDialog`, `TxBottomDialog`, `TxFlatSelect`, `TxBlankSlate`, `TxNoData`, etc.) with exact replacements. |
| `tuffex/no-deprecated-props` | `warn` (`error` in `strict`) | Flags legacy `size="small\|medium\|large\|default\|xlarge"` and deprecated `pure` / `flat` surface aliases (canonical `refraction` and `solid` surfaces are allowed). |
| `tuffex/no-nested-cards` | `error` | Disallows `<TxCard>` nested inside `<TxCard>`; suggests `<TxSection>`, whitespace, or hairlines. |
| `tuffex/no-cross-layer-imports` | `error` | Enforces the unidirectional package DAG across `@talex-touch/tuffex*` and blocks deep internal source/dist imports. |
