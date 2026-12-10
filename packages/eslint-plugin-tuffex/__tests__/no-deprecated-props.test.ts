import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-deprecated-props', () => {
  it('allows canonical TxSize, solid surfaces, TxSurfaceProvider mode="refraction", and non-TuffEx elements', () => {
    const validVue = `
<template>
  <TxSurfaceProvider mode="refraction">
    <TxCard size="md" surface="solid">
      <TxButton size="sm">Save</TxButton>
      <TxEmptyState size="lg" preset="no-data" />
      <input size="small" />
      <CustomBox size="medium" background="refraction" />
    </TxCard>
  </TxSurfaceProvider>
</template>
`
    expect(lintVue(validVue, 'no-deprecated-props')).toEqual([])

    const validTsx = `
export function View() {
  return (
    <TxSurfaceProvider mode="refraction">
      <TxCard size="md" surface="solid">
        <TxButton size="sm">OK</TxButton>
      </TxCard>
    </TxSurfaceProvider>
  )
}
`
    expect(lintTsx(validTsx, 'no-deprecated-props')).toEqual([])
  })

  it('flags legacy size spellings and per-component refraction/pure/flat overrides in Vue', () => {
    const invalidVue = `
<template>
  <div>
    <TxButton size="small">S</TxButton>
    <TxCard size="medium" background="refraction" />
    <TxModal surface="refraction" :model-value="true" />
    <TxDrawer :size="'large'" surface="pure" :visible="true" />
    <tx-empty-state size="default" />
    <TxTag size="xlarge" label="Big" />
    <TxCard background="flat" />
  </div>
</template>
`
    const msgs = lintVue(invalidVue, 'no-deprecated-props')
    expect(msgs.filter(m => m.messageId === 'deprecatedSize')).toHaveLength(5)
    expect(msgs.filter(m => m.messageId === 'deprecatedRefractionOverride')).toHaveLength(2)
    expect(msgs.filter(m => m.messageId === 'deprecatedSurfaceAlias')).toHaveLength(2)
    expect(msgs.some(m => m.message.includes('"sm"'))).toBe(true)
    expect(msgs.some(m => m.message.includes('"md"'))).toBe(true)
    expect(msgs.some(m => m.message.includes('"lg"'))).toBe(true)
    expect(msgs.some(m => m.message.includes('TxSurfaceProvider'))).toBe(true)
  })

  it('flags legacy props in TSX and respects allowRefractionProp option', () => {
    const invalidTsx = `
export function View() {
  return <TxCard size="large" background="refraction" />
}
`
    const msgs = lintTsx(invalidTsx, 'no-deprecated-props')
    expect(msgs.map(m => m.messageId)).toEqual(['deprecatedSize', 'deprecatedRefractionOverride'])

    const allowed = lintTsx(invalidTsx, 'no-deprecated-props', [{ allowRefractionProp: true }])
    expect(allowed.map(m => m.messageId)).toEqual(['deprecatedSize'])
  })
})
