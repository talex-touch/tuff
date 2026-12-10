import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-nested-cards', () => {
  it('allows single TxCard, sibling TxCards, TxSection inside TxCard, and TxCardItem inside TxCard', () => {
    const validVue = `
<template>
  <TxGrid variant="2up">
    <TxCard>
      <TxSection title="Group">
        <TxCardItem title="Row 1" />
      </TxSection>
    </TxCard>
    <TxCard>Sibling card</TxCard>
  </TxGrid>
</template>
`
    expect(lintVue(validVue, 'no-nested-cards')).toEqual([])

    const validTsx = `
export function Grid() {
  return (
    <div>
      <TxCard><TxSection>Body</TxSection></TxCard>
      <TxCard>Sibling</TxCard>
    </div>
  )
}
`
    expect(lintTsx(validTsx, 'no-nested-cards')).toEqual([])
  })

  it('flags direct and deeply nested TxCard (PascalCase and kebab-case) in Vue templates', () => {
    const invalidVue = `
<template>
  <TxCard>
    <div class="p-4">
      <TxCard>Direct/deep nested</TxCard>
      <tx-card>Kebab nested</tx-card>
    </div>
  </TxCard>
</template>
`
    const msgs = lintVue(invalidVue, 'no-nested-cards')
    expect(msgs).toHaveLength(2)
    expect(msgs.every(m => m.messageId === 'nestedCard')).toBe(true)
    expect(msgs[0].message).toContain('<TxSection>')
  })

  it('flags nested TxCard in TSX', () => {
    const invalidTsx = `
export function Bad() {
  return (
    <TxCard>
      <section>
        <TxCard>Inner</TxCard>
      </section>
    </TxCard>
  )
}
`
    const msgs = lintTsx(invalidTsx, 'no-nested-cards')
    expect(msgs).toHaveLength(1)
    expect(msgs[0].messageId).toBe('nestedCard')
  })
})
