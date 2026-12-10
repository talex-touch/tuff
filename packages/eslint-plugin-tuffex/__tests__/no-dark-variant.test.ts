import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-dark-variant', () => {
  it('allows semantic utilities and non-class strings containing dark', () => {
    const validVue = `
<script setup lang="ts">
const theme = 'dark'
const i18nKey = 'theme.dark:label'
</script>
<template>
  <div class="bg-tx-base text-tx-primary border-tx-line" :data-theme="theme">
    {{ i18nKey }}
  </div>
</template>
`
    expect(lintVue(validVue, 'no-dark-variant')).toEqual([])

    const validTsx = `
const mode = 'dark:auto'
export function View() {
  return <div className="bg-tx-canvas text-tx-regular">{mode}</div>
}
`
    expect(lintTsx(validTsx, 'no-dark-variant')).toEqual([])
  })

  it('flags dark: prefixes in static, dynamic, ternary, and object class bindings in Vue', () => {
    const invalidVue = `
<template>
  <div class="bg-tx-base dark:bg-tx-elevated md:dark:border-tx-strong">
    <span :class="active ? 'dark:text-tx-primary' : 'text-tx-regular'" />
    <span :class="{ 'hover:dark:opacity-90': true }" />
  </div>
</template>
`
    const msgs = lintVue(invalidVue, 'no-dark-variant')
    expect(msgs).toHaveLength(4)
    expect(msgs.every(m => m.messageId === 'noDarkVariant')).toBe(true)
  })

  it('flags dark: prefixes in TSX className and cn() helpers without duplicates', () => {
    const invalidTsx = `
export function Panel() {
  return <div className={cn('bg-tx-base dark:bg-tx-recessed', '!dark:text-tx-primary')} />
}
`
    const msgs = lintTsx(invalidTsx, 'no-dark-variant')
    expect(msgs).toHaveLength(2)
    expect(msgs.every(m => m.messageId === 'noDarkVariant')).toBe(true)
  })
})
