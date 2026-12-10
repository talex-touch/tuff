import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-deprecated-components', () => {
  it('allows canonical components in Vue templates, imports, and TSX', () => {
    const validVue = `
<script setup lang="ts">
import { TxCard, TxDrawer, TxDropdownMenu, TxEmptyState, TxModal, TxSelect } from '@talex-touch/tuffex'
</script>
<template>
  <TxCard>
    <TxSelect />
    <TxDropdownMenu />
    <TxEmptyState preset="no-data" />
    <TxModal :model-value="false" />
    <TxDrawer :visible="false" />
  </TxCard>
</template>
`
    expect(lintVue(validVue, 'no-deprecated-components')).toEqual([])

    const validTsx = `
import { TxModal, TxEmptyState } from '@talex-touch/tuffex'
export const View = () => <TxModal><TxEmptyState preset="empty" /></TxModal>
`
    expect(lintTsx(validTsx, 'no-deprecated-components')).toEqual([])
  })

  it('flags deprecated components in Vue imports, PascalCase tags, and kebab-case tags with exact replacement', () => {
    const invalidVue = `
<script setup lang="ts">
import { TxBlowDialog, TxFlatSelect, TxNoData } from '@talex-touch/tuffex'
</script>
<template>
  <div>
    <TxBlowDialog />
    <tx-bottom-dialog />
    <TxPopperDialog />
    <tx-flat-select />
    <TxFlatDropdown />
    <TxBlankSlate />
    <tx-no-data />
  </div>
</template>
`
    const msgs = lintVue(invalidVue, 'no-deprecated-components')
    // 3 deprecated imports + 7 deprecated template elements
    expect(msgs).toHaveLength(10)
    expect(msgs.every(m => m.messageId === 'deprecatedComponent')).toBe(true)
    expect(msgs.some(m => m.message.includes('TxBlowDialog') && m.message.includes('TxModal'))).toBe(true)
    expect(msgs.some(m => m.message.includes('tx-bottom-dialog') && m.message.includes('TxDrawer'))).toBe(true)
    expect(msgs.some(m => m.message.includes('TxPopperDialog') && m.message.includes('TxPopover'))).toBe(true)
    expect(msgs.some(m => m.message.includes('tx-flat-select') && m.message.includes('TxSelect'))).toBe(true)
    expect(msgs.some(m => m.message.includes('TxFlatDropdown') && m.message.includes('TxDropdownMenu'))).toBe(true)
    expect(msgs.some(m => m.message.includes('TxBlankSlate') && m.message.includes('TxEmptyState'))).toBe(true)
    expect(msgs.some(m => m.message.includes('tx-no-data') && m.message.includes('TxEmptyState'))).toBe(true)
  })

  it('flags deprecated components in TSX imports and JSX elements', () => {
    const invalidTsx = `
import { TxFlatDropdown, TxBlankSlate } from '@talex-touch/tuffex'
export function Demo() {
  return <><TxFlatDropdown /><TxBlankSlate /></>
}
`
    const msgs = lintTsx(invalidTsx, 'no-deprecated-components')
    expect(msgs).toHaveLength(4)
  })

  it('does not flag unrelated packages exporting same-named symbols', () => {
    const ts = `import { TxNoData } from 'some-other-lib'\nexport const x = TxNoData`
    expect(lintTsx(ts, 'no-deprecated-components')).toEqual([])
  })
})
