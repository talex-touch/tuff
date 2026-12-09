# @talex-touch/tuffex-ai

AI-native Vue 3 components for TuffEx: chat, agent traces, streaming markdown & text, reasoning disclosures, tool-call cards, approval cards, and conversation streams.

## Architecture Layer

- **Layer 2** (optional AI add-on): depends only on `@talex-touch/tuffex-core` (Layer 0) and `@talex-touch/tuffex` (Layer 1).
- Never depends on sibling Layer 2 packages (`tuffex-fx`, `tuffex-charts`, `tuffex-editors`, `tuffex-terminal`).
- Owns `marked` and `dompurify`, with optional peers `shiki`, `@shikijs/engine-javascript`, `mermaid`, and `katex`.

## Installation

```bash
pnpm add @talex-touch/tuffex @talex-touch/tuffex-ai
```
