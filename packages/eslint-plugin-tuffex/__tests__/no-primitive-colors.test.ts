import { describe, expect, it } from 'vitest'
import { lintTsx, lintVue } from './helpers'

describe('tuffex/no-primitive-colors', () => {
  it('allows semantic presetTuffex() utilities, CSS tokens, and var(--tx-*, #fallback)', () => {
    const validVue = `
<template>
  <div class="bg-tx-base text-tx-primary border-tx-line ring-tx-focus">
    <a href="#section-1" class="text-sm text-tx-subtle bg-transparent">Jump</a>
    <TxTag label="Active" color="var(--tx-color-success, #67c23a)" />
    <div :style="{ color: 'var(--tx-text-color-regular, #606266)' }" />
    <span :class="{ 'bg-tx-tint text-tx-danger': isError }" />
  </div>
</template>
`
    expect(lintVue(validVue, 'no-primitive-colors')).toEqual([])

    const validTsx = `
const hashId = '#abc123'
const url = 'https://example.com/#ff00ff'
const styles = { color: 'var(--tx-text-color-primary, #303133)', padding: '12px' }
export function View() {
  return <div className="bg-tx-elevated text-tx-regular border-tx-strong" style={styles}>{hashId}{url}</div>
}
`
    expect(lintTsx(validTsx, 'no-primitive-colors')).toEqual([])
  })

  it('flags raw Tailwind/UnoCSS color palettes and white/black utilities in Vue templates', () => {
    const invalidVue = `
<template>
  <div class="bg-blue-500 text-gray-600 border-slate-200 hover:bg-white">
    <span :class="active ? 'text-emerald-700' : 'bg-zinc-100'" />
    <p :class="{ 'ring-red-500/50': hasError }" />
  </div>
</template>
`
    const msgs = lintVue(invalidVue, 'no-primitive-colors')
    expect(msgs.map(m => m.messageId)).toEqual([
      'primitiveUtility',
      'primitiveUtility',
      'primitiveUtility',
      'primitiveUtility',
      'primitiveUtility',
      'primitiveUtility',
      'primitiveUtility',
    ])
  })

  it('flags arbitrary hex/rgb utilities and hardcoded hex in style and color props', () => {
    const invalidVue = `
<template>
  <div class="bg-[#1e293b] text-[rgb(255,0,0)]" style="color: #333; background-color: #ffffff">
    <div :style="{ borderColor: '#dcdfe6' }" />
    <TxTag label="Raw" color="#f56c6c" />
  </div>
</template>
`
    const msgs = lintVue(invalidVue, 'no-primitive-colors')
    expect(msgs.filter(m => m.messageId === 'primitiveUtility')).toHaveLength(2)
    expect(msgs.filter(m => m.messageId === 'hexColor')).toHaveLength(4)
  })

  it('flags primitive colors in TSX className, style objects, and cn() helpers without duplicates', () => {
    const invalidTsx = `
const cls = cn('flex gap-2 bg-indigo-500', { 'text-neutral-700': true })
export function View() {
  return (
    <div className={cn('text-black bg-[#ff00aa]')} style={{ backgroundColor: '#112233' }}>
      {cls}
    </div>
  )
}
`
    const msgs = lintTsx(invalidTsx, 'no-primitive-colors')
    // Expect exactly 5 unique reports: bg-indigo-500, text-neutral-700, text-black, bg-[#ff00aa], #112233
    expect(msgs).toHaveLength(5)
    expect(msgs.filter(m => m.messageId === 'primitiveUtility')).toHaveLength(4)
    expect(msgs.filter(m => m.messageId === 'hexColor')).toHaveLength(1)
  })

  it('respects allowHexInVarFallback: false option', () => {
    const vue = `<template><div style="color: var(--tx-text-color-primary, #303133)" /></template>`
    expect(lintVue(vue, 'no-primitive-colors')).toEqual([])
    const strictMsgs = lintVue(vue, 'no-primitive-colors', [{ allowHexInVarFallback: false }])
    expect(strictMsgs).toHaveLength(1)
    expect(strictMsgs[0].messageId).toBe('hexColor')
  })
})
