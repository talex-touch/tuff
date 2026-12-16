import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Marked } from 'marked'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

enableAutoUnmount(afterEach)

describe('optional peer "katex" resilience', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.doUnmock('katex')
    vi.doUnmock('dompurify')
    vi.restoreAllMocks()
  })

  it('imports root @talex-touch/tuffex-ai entry and parses stream markdown cleanly without "katex" installed', async () => {
    vi.doMock('katex', () => {
      throw Object.assign(new Error('Cannot find package \'katex\''), { code: 'ERR_MODULE_NOT_FOUND' })
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = await import('../../index')
    const { parseStreamMarkdown } = await import('../../stream-element/src/parse')

    expect(root.TxStreamMarkdown).toBeDefined()
    expect(root.StreamMarkdown).toBeDefined()

    // Lexing math tokens in TxStreamElement must never eagerly load or warn about katex.
    const parts = parseStreamMarkdown('Energy is $E=mc^2$.')
    expect(parts).toEqual([{ type: 'markdown', raw: 'Energy is $E=mc^2$.' }])
    expect(warnSpy).not.toHaveBeenCalled()
  }, 30_000)

  it('falls back to escaped TeX markup and warns once when "katex" is missing', async () => {
    vi.doMock('katex', () => {
      throw Object.assign(new Error('Cannot find package \'katex\''), { code: 'ERR_MODULE_NOT_FOUND' })
    })
    vi.doMock('dompurify', () => ({
      default: {
        sanitize: (html: string) => html,
      },
    }))

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { isKatexLoaded, loadKatex, mathExtension } = await import('../src/math-extension')
    const { default: TxStreamMarkdown } = await import('../src/TxStreamMarkdown.vue')

    expect(isKatexLoaded()).toBe(false)
    expect(await loadKatex()).toBeNull()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('Optional peer dependency "katex"')

    const marked = new Marked({ gfm: true, breaks: true }).use(mathExtension())
    const inlineHtml = marked.parse('Compare $x < y$ and $a > b$') as string
    expect(inlineHtml).toContain('tx-stream-md__math-inline')
    expect(inlineHtml).toContain('data-tx-math-fallback="katex"')
    expect(inlineHtml).toContain('x &lt; y')

    const blockHtml = marked.parse('$$\n\\sum_{i=1}^n i\n$$') as string
    expect(blockHtml).toContain('tx-stream-md__math-block')
    expect(blockHtml).toContain('<pre class="tx-stream-md__math-fallback"')

    const wrapper = mount(TxStreamMarkdown, {
      props: { content: 'Mass is $E=mc^2$.' },
    })
    await flushPromises()
    await nextTick()

    expect(wrapper.find('.tx-stream-md__math-inline').text()).toBe('E=mc^2')
    expect(wrapper.find('[data-tx-math-fallback="katex"]').exists()).toBe(true)
    // Repeated renders must not spam missing-peer warnings.
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })

  it('upgrades TxStreamMarkdown from fallback to KaTeX HTML automatically once katex loads', async () => {
    vi.doMock('dompurify', () => ({
      default: {
        sanitize: (html: string) => html,
      },
    }))

    const { isKatexLoaded } = await import('../src/math-extension')
    const { default: TxStreamMarkdown } = await import('../src/TxStreamMarkdown.vue')

    expect(isKatexLoaded()).toBe(false)

    const wrapper = mount(TxStreamMarkdown, {
      props: { content: 'Formula: $E=mc^2$' },
    })

    await vi.waitFor(() => {
      expect(wrapper.html()).toContain('class="katex"')
    })
    expect(isKatexLoaded()).toBe(true)
    expect(wrapper.find('[data-tx-math-fallback="katex"]').exists()).toBe(false)
  })
})
