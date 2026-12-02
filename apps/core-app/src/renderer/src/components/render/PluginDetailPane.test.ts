// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PluginDetailPane from './PluginDetailPane.vue'

const sendMock = vi.fn(async () => ({ ok: true }))

vi.mock('@talex-touch/utils/env', () => ({
  isElectronRenderer: () => true
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock
  })
}))

vi.mock('@talex-touch/tuffex/markdown-view', () => ({
  TxMarkdownView: {
    name: 'TxMarkdownView',
    props: ['content', 'sanitize'],
    template: '<div class="tx-md-stub" :data-sanitize="String(sanitize)">{{ content }}</div>'
  }
}))

vi.mock('@talex-touch/tuffex/scroll', () => ({
  TxScroll: {
    name: 'TxScroll',
    template: '<div class="tx-scroll-stub"><slot /></div>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

function createDetailItem(detail: NonNullable<TuffItem['render']['detail']>): TuffItem {
  return {
    id: 'detail-item-1',
    source: { type: 'plugin', id: 'touch-color-studio' },
    render: {
      mode: 'default',
      basic: { title: 'Ocean Blue' },
      detail
    }
  }
}

describe('PluginDetailPane', () => {
  beforeEach(() => {
    sendMock.mockClear()
  })

  it('renders color swatch with WCAG contrast, markdown, code copy, and copyable metadata', async () => {
    const item = createDetailItem({
      title: 'Sky 500',
      subtitle: 'Tailwind CSS Token',
      swatch: {
        color: '#0ea5e9',
        secondary: '#0369a1',
        contrast: '7.4:1 AAA',
        label: 'Primary / Dark'
      },
      markdown: 'Use for **primary** interactive accents.',
      code: {
        language: 'css',
        content: '--brand-sky: #0ea5e9;'
      },
      metadata: [
        { label: 'HEX', value: '#0ea5e9', color: '#0ea5e9', copyable: true },
        { label: 'OKLCH', value: 'oklch(0.685 0.169 237.3)', copyable: false }
      ]
    })

    const wrapper = mount(PluginDetailPane, { props: { item } })

    expect(wrapper.find('[data-testid="detail-swatch"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="detail-swatch-contrast"]').text()).toBe('7.4:1 AAA')
    expect(wrapper.get('.tx-md-stub').attributes('data-sanitize')).toBe('true')
    expect(wrapper.get('.tx-md-stub').text()).toContain('primary')
    expect(wrapper.get('[data-testid="detail-code"]').text()).toContain('--brand-sky: #0ea5e9;')

    await wrapper.get('[data-testid="detail-code-copy"]').trigger('click')
    expect(sendMock).toHaveBeenCalledWith(expect.anything(), { text: '--brand-sky: #0ea5e9;' })

    await wrapper.get('button[data-meta-label="HEX"]').trigger('click')
    expect(sendMock).toHaveBeenCalledWith(expect.anything(), { text: '#0ea5e9' })
    expect(wrapper.find('.PluginDetailPane-MetaDot').exists()).toBe(true)

    wrapper.unmount()
  })

  it('renders sanitized inline SVG strictly via dataUri img and blocks XSS SVG markup', () => {
    const safeItem = createDetailItem({
      title: 'Arrow Icon',
      svg: '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M4 12h16" stroke="#111"/></svg>'
    })

    const safeWrapper = mount(PluginDetailPane, { props: { item: safeItem } })
    const img = safeWrapper.find('img.PluginDetailPane-SvgImg')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
    expect(safeWrapper.find('svg').exists()).toBe(false)
    safeWrapper.unmount()

    const xssItem = createDetailItem({
      title: 'Evil SVG',
      svg: '<svg viewBox="0 0 24 24"><script>alert("xss")</script><circle cx="12" cy="12" r="6"/></svg>'
    })
    const xssWrapper = mount(PluginDetailPane, { props: { item: xssItem } })
    expect(xssWrapper.find('img.PluginDetailPane-SvgImg').exists()).toBe(false)
    expect(xssWrapper.find('.PluginDetailPane-SvgBlocked').exists()).toBe(true)
    expect(xssWrapper.html()).not.toContain('<script>')
    xssWrapper.unmount()
  })
})
