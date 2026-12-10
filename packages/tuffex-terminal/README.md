# @talex-touch/tuffex-terminal

xterm.js-powered terminal emulator component (`TxTerminal`) for TuffEx (Vue 3).

## Architecture Layer

- **Layer 2** (optional Terminal add-on): depends only on `@talex-touch/tuffex-core` (Layer 0) and `@talex-touch/tuffex` (Layer 1).
- Never depends on sibling Layer 2 packages (`tuffex-fx`, `tuffex-ai`, `tuffex-charts`, `tuffex-editors`).
- Owns `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-image`, `@xterm/addon-webgl`.

## Installation

```bash
pnpm add @talex-touch/tuffex @talex-touch/tuffex-terminal
```
