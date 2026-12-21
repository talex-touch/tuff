# @talex-touch/tuffex-fx

Refraction, liquid glass, flow-light, motion, 3D shaders, visual stage effects, and device-mockup components for TuffEx (Vue 3).

## Architecture Layer

- **Layer 2** (optional FX add-on): depends only on `@talex-touch/tuffex-core` (Layer 0) and `@talex-touch/tuffex` (Layer 1).
- Never depends on sibling Layer 2 packages (`tuffex-ai`, `tuffex-charts`, `tuffex-editors`, `tuffex-terminal`).
- Owns `gsap` and optional peer `three`.

## Refraction Surface Provider (Default Surface)

Default surface across `@talex-touch/tuffex` is `refraction`, with automatic graceful fallback to semantic `solid` when `@talex-touch/tuffex-fx` is not registered. Register the FX surface renderer once at app entry (`registerTuffexFxSurface()`) or wrap your app root in `<TxSurfaceProvider>` from `@talex-touch/tuffex-fx` to render live optical refraction across descendant `TxCard`, `TxSection`, `TxDialog`, `TxModal`, and `TxDrawer` containers:

```vue
<script setup lang="ts">
import { TxSurfaceProvider } from '@talex-touch/tuffex-fx'
</script>

<template>
  <TxSurfaceProvider mode="refraction">
    <AppShell />
  </TxSurfaceProvider>
</template>
```

## Installation

```bash
pnpm add @talex-touch/tuffex @talex-touch/tuffex-fx
```
