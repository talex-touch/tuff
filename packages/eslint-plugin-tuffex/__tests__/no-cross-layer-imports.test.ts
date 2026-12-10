import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-cross-layer-imports', () => {
  it('allows valid DAG imports across consumer apps and Layer 1/2 packages', () => {
    // Consumer app importing from Layer 1 and multiple Layer 2 public entrypoints
    const consumer = `
import { TxCard, TxPageShell } from '@talex-touch/tuffex'
import { TxSurfaceProvider } from '@talex-touch/tuffex-fx'
import { TxChatList } from '@talex-touch/tuffex-ai'
import { TxChart } from '@talex-touch/tuffex-charts'
export { TxCard, TxPageShell, TxSurfaceProvider, TxChatList, TxChart }
`
    expect(lintTsx(consumer, 'no-cross-layer-imports', [], 'apps/nexus-console/src/App.ts')).toEqual([])

    // Layer 2 importing Layer 0 and Layer 1 is valid
    const layer2Valid = `
import { TX_DEFAULT_SURFACE_MODE } from '@talex-touch/tuffex-core'
import { TxButton } from '@talex-touch/tuffex'
export { TX_DEFAULT_SURFACE_MODE, TxButton }
`
    expect(lintTsx(layer2Valid, 'no-cross-layer-imports', [], 'packages/tuffex-ai/src/chat/index.ts')).toEqual([])

    // Layer 1 importing Layer 0 is valid
    const layer1Valid = `import { normalizeTxSize } from '@talex-touch/tuffex-core'\nexport { normalizeTxSize }`
    expect(lintTsx(layer1Valid, 'no-cross-layer-imports', [], 'packages/tuffex/packages/components/src/card/index.ts')).toEqual([])

    // Relative consumer imports referencing directories with a `tuffex-` prefix (e.g. `tuffex add` default dir)
    const consumerBlocks = `
import CrudResourcePage from '../components/tuffex-blocks/CrudResourcePage.vue'
import CustomPanel from '../../tuffex-custom/CustomPanel.vue'
export { CrudResourcePage, CustomPanel }
`
    expect(lintTsx(consumerBlocks, 'no-cross-layer-imports', [], 'apps/nexus-console/src/views/ItemsView.ts')).toEqual([])
  })

  it('blocks Layer 0 -> Layer 1/2 upward imports', () => {
    const code = `
import { TxButton } from '@talex-touch/tuffex'
import { TxGlassSurface } from '@talex-touch/tuffex-fx'
export { TxButton, TxGlassSurface }
`
    const msgs = lintTsx(code, 'no-cross-layer-imports', [], 'packages/tuffex-core/src/index.ts')
    expect(msgs).toHaveLength(2)
    expect(msgs.every(m => m.messageId === 'upwardImport')).toBe(true)
  })

  it('blocks Layer 1 -> Layer 2 upward imports (including Vue SFC scripts & dynamic imports)', () => {
    const vueCode = `
<script setup lang="ts">
import { TxGlassSurface } from '@talex-touch/tuffex-fx'
const loadAi = () => import('@talex-touch/tuffex-ai')
</script>
<template><TxGlassSurface /></template>
`
    const msgs = lintVue(vueCode, 'no-cross-layer-imports', [], 'packages/tuffex/packages/components/src/card/TxCard.vue')
    expect(msgs).toHaveLength(2)
    expect(msgs.every(m => m.messageId === 'upwardImport')).toBe(true)
  })

  it('blocks lateral Layer 2 <-> Layer 2 imports via filename or explicit currentPackage option', () => {
    const code = `
import { TxTextMorph } from '@talex-touch/tuffex-fx'
export { TxChart } from '@talex-touch/tuffex-charts'
export { TxTextMorph }
`
    const msgs = lintTsx(code, 'no-cross-layer-imports', [], 'packages/tuffex-ai/src/tool-call/index.ts')
    expect(msgs).toHaveLength(2)
    expect(msgs.every(m => m.messageId === 'lateralLayer2Import')).toBe(true)

    const viaOption = lintTsx(
      `import { TxTerminal } from '@talex-touch/tuffex-terminal'\nexport { TxTerminal }`,
      'no-cross-layer-imports',
      [{ currentPackage: '@talex-touch/tuffex-editors' }],
      'virtual/file.ts',
    )
    expect(viaOption).toHaveLength(1)
    expect(viaOption[0].messageId).toBe('lateralLayer2Import')
  })

  it('blocks deep internal source/dist imports and relative cross-package escapes everywhere', () => {
    const code = `
import TxCard from '@talex-touch/tuffex/packages/components/src/card/src/TxCard.vue'
import { foo } from '@talex-touch/tuffex-fx/src/glass-surface'
import { bar } from '../../../tuffex-ai/src/chat'
export { TxCard, foo, bar }
`
    const msgs = lintTsx(code, 'no-cross-layer-imports', [], 'apps/nexus-console/src/Bad.ts')
    expect(msgs.map(m => m.messageId)).toEqual([
      'deepInternalImport',
      'deepInternalImport',
      'relativeCrossPackageImport',
    ])
  })
})
