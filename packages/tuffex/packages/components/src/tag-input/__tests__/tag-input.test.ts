import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mount } from '@vue/test-utils'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'
import TxTagInput from '../src/TxTagInput.vue'

const SFC = resolve(dirname(fileURLToPath(import.meta.url)), '../src/TxTagInput.vue')

function compileStyles(): string {
  const source = readFileSync(SFC, 'utf8')
  const blocks = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1] ?? '')
  return blocks
    .map(block => sass.compileString(block, { url: pathToFileURL(SFC), syntax: 'scss' }).css)
    .join('\n')
}

describe('txTagInput', () => {
  it('adds tag on Enter', async () => {
    const wrapper = mount(TxTagInput, {
      props: { modelValue: [] },
    })

    const input = wrapper.find('input')
    await input.setValue('foo')
    await input.trigger('keydown', { key: 'Enter' })

    const emitted = wrapper.emitted('update:modelValue')
    expect(emitted?.[0][0]).toEqual(['foo'])
  })

  it('removes tag on close', async () => {
    const wrapper = mount(TxTagInput, {
      props: { modelValue: ['foo'] },
    })

    await wrapper.find('.tx-tag__close').trigger('click')
    expect(wrapper.emitted('remove')?.[0][0]).toBe('foo')
  })

  it('splits on a "-" separator without crashing or eating characters', async () => {
    const wrapper = mount(TxTagInput, {
      props: { modelValue: [], separators: [',', '-', ' '] },
    })

    const input = wrapper.find('input')
    await input.setValue('a-b ')

    expect(wrapper.emitted('update:modelValue')?.[0][0]).toEqual(['a', 'b'])
  })

  it('removes only the clicked chip when duplicates are allowed', async () => {
    const wrapper = mount(TxTagInput, {
      props: { modelValue: ['foo', 'foo', 'bar'], allowDuplicates: true },
    })

    const closeButtons = wrapper.findAll('.tx-tag__close')
    await closeButtons[0].trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[0][0]).toEqual(['foo', 'bar'])
  })

  it('toggles has-tags class and marks rendered chips with tx-tag-input__tag', async () => {
    const wrapper = mount(TxTagInput, {
      props: { modelValue: [] },
    })

    expect(wrapper.find('.tx-tag-input').classes()).not.toContain('has-tags')
    expect(wrapper.findAll('.tx-tag-input__tag')).toHaveLength(0)

    await wrapper.setProps({ modelValue: ['stable', 'beta'] })
    expect(wrapper.find('.tx-tag-input').classes()).toContain('has-tags')
    expect(wrapper.findAll('.tx-tag-input__tag')).toHaveLength(2)

    await wrapper.setProps({ modelValue: [] })
    expect(wrapper.find('.tx-tag-input').classes()).not.toContain('has-tags')
  })

  it('matches TxSelect multi-tag inset, gap, height, and concentric radius contract', () => {
    const css = compileStyles()

    expect(css).toMatch(/\.tx-tag-input\s*\{[^}]*min-height:\s*32px;[^}]*border-radius:\s*12px;[^}]*padding:\s*4px 12px;/s)
    expect(css).toMatch(/\.tx-tag-input\.has-tags\s*\{[^}]*padding:\s*4px;/s)
    expect(css).toMatch(/\.tx-tag-input\.has-tags \.tx-tag-input__input\s*\{[^}]*padding:\s*0 8px 0 4px;/s)
    expect(css).toMatch(/\.tx-tag-input__tags\s*\{[^}]*gap:\s*4px;/s)
    expect(css).toMatch(/\.tx-tag-input__tag\s*\{[^}]*--tx-tag-height:\s*24px;[^}]*--tx-tag-radius:\s*8px;/s)
    expect(css).toMatch(/\.tx-tag-input__input\s*\{[^}]*height:\s*24px;[^}]*padding:\s*0;/s)
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
  })
})
