# @talex-touch/tuffex-editors

CodeMirror-powered code editor and rich/source markdown editor components for TuffEx (Vue 3).

## Architecture Layer

- **Layer 2** (optional Editors add-on): depends only on `@talex-touch/tuffex-core` (Layer 0) and `@talex-touch/tuffex` (Layer 1).
- Never depends on sibling Layer 2 packages (`tuffex-fx`, `tuffex-ai`, `tuffex-charts`, `tuffex-terminal`).
- Owns `@codemirror/*`, `@lezer/highlight`, `yaml`, `marked`, `dompurify`, with optional peers `katex` and `shiki`.

## Installation

```bash
pnpm add @talex-touch/tuffex @talex-touch/tuffex-editors
```
