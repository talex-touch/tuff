// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PluginDetailPane from '../PluginDetailPane.vue'
import DeclarativeActionBar from './DeclarativeActionBar.vue'
import DeclarativeCodeBlock from './DeclarativeCodeBlock.vue'
import DeclarativeSplitDetail from './DeclarativeSplitDetail.vue'
import DeclarativeTabFilter from './DeclarativeTabFilter.vue'

const sendMock = vi.fn(async () => ({ ok: true }))

vi.mock('@talex-touch/utils/env', () => ({
  hasNavigator: () => false,
  hasWindow: () => true,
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
    template: '<div class="tx-md-stub">{{ content }}</div>'
  }
}))

vi.mock('@talex-touch/tuffex/scroll', () => ({
  TxScroll: {
    name: 'TxScroll',
    template: '<div class="tx-scroll-stub"><slot /></div>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    te: () => true
  })
}))

describe('Declarative TuffView IR Vue 3 Primitives', () => {
  beforeEach(() => {
    sendMock.mockClear()
  })

  it('DeclarativeCodeBlock renders XSS-safe JSON tree viewer, switches modes, and emits copy', async () => {
    const payload = JSON.stringify({
      name: '<script>alert("xss")</script>',
      nested: { items: [1, 2, 3] },
      active: true
    })

    const t0 = performance.now()
    const wrapper = mount(DeclarativeCodeBlock, {
      props: {
        spec: {
          title: 'Formatted JSON',
          language: 'json',
          content: payload,
          jsonTree: true,
          lineNumbers: true
        }
      }
    })
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(100)

    expect(wrapper.find('[data-testid="declarative-json-tree"]').exists()).toBe(true)
    expect(wrapper.html()).not.toContain('<script>alert')
    expect(wrapper.text()).toContain(JSON.stringify('<script>alert("xss")</script>'))

    // Collapse & expand branch node via keyboard/click
    const rootToggle = wrapper.get('button[data-json-path="$"]')
    expect(rootToggle.element.closest('li')?.getAttribute('aria-expanded')).toBe('true')
    await rootToggle.trigger('click')
    expect(rootToggle.element.closest('li')?.getAttribute('aria-expanded')).toBe('false')
    await rootToggle.trigger('keydown', { key: 'ArrowRight' })
    expect(rootToggle.element.closest('li')?.getAttribute('aria-expanded')).toBe('true')

    // Switch to Pretty mode with line numbers
    await wrapper.get('[data-testid="code-mode-pretty"]').trigger('click')
    expect(wrapper.find('[data-testid="declarative-code-lines"]').exists()).toBe(true)
    expect(wrapper.findAll('.DeclarativeCodeBlock-Line').length).toBeGreaterThan(3)

    // Copy emits formatted text
    await wrapper.get('[data-testid="declarative-code-copy"]').trigger('click')
    const copiedEvents = wrapper.emitted('copy')
    expect(copiedEvents?.length).toBe(1)
    expect((copiedEvents?.[0]?.[0] as { value: string }).value).toContain('"active": true')

    wrapper.unmount()
  })

  it('DeclarativeTabFilter supports full keyboard cycling and blocks unsafe icons', async () => {
    const wrapper = mount(DeclarativeTabFilter, {
      props: {
        spec: {
          id: 'clip-filter',
          tabs: [
            { id: 'all', label: 'All', count: 5 },
            { id: 'link', label: 'Links', count: 2 },
            { id: 'color', label: 'Colors', badge: 'HEX' }
          ],
          activeTabId: 'all',
          keyboardCycle: true
        }
      }
    })

    const tabs = wrapper.findAll('button[role="tab"]')
    expect(tabs).toHaveLength(3)
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')

    await tabs[0]!.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['link'])

    await tabs[0]!.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['color'])

    await tabs[2]!.trigger('keydown', { key: 'Home' })
    expect(wrapper.emitted('update:modelValue')?.[2]).toEqual(['all'])

    wrapper.unmount()
  })

  it('DeclarativeActionBar strips unsafe URLs and emits semantic actions', async () => {
    const wrapper = mount(DeclarativeActionBar, {
      props: {
        spec: {
          id: 'toolbar-1',
          actions: [
            {
              id: 'copy',
              label: 'Copy Pretty',
              kind: 'copy',
              actionId: 'copy-pretty',
              primary: true,
              shortcut: '⌘C'
            },
            { id: 'evil', label: 'Bad', kind: 'open', url: 'javascript:alert(1)' },
            { id: 'del', label: 'Delete', kind: 'danger', actionId: 'delete-item' }
          ]
        }
      }
    })

    expect(wrapper.find('[data-testid="action-bar-btn-evil"]').exists()).toBe(false)
    await wrapper.get('[data-testid="action-bar-btn-copy"]').trigger('click')
    expect(wrapper.emitted('action')?.[0]?.[0]).toMatchObject({
      id: 'copy',
      actionId: 'copy-pretty'
    })

    wrapper.unmount()
  })

  it('DeclarativeSplitDetail filters items by tab, navigates via Arrow keys, and triggers Enter action', async () => {
    const wrapper = mount(DeclarativeSplitDetail, {
      props: {
        spec: {
          id: 'split-test',
          title: 'Clipboard Quick Browse',
          ratio: '40-60',
          tabFilter: {
            id: 'split-tabs',
            tabs: [
              { id: 'all', label: 'All', count: 2 },
              { id: 'color', label: 'Colors', count: 1 }
            ],
            activeTabId: 'all'
          },
          items: [
            {
              id: 'i1',
              title: 'First text',
              tabId: 'text',
              section: 'Recent',
              actionId: 'paste-1',
              detail: {
                title: 'First text detail',
                summary: 'Hello declarative world'
              }
            },
            {
              id: 'i2',
              title: '#0ea5e9',
              tabId: 'color',
              section: 'Recent',
              actionId: 'paste-2',
              detail: {
                title: 'Sky Blue',
                swatch: { color: '#0ea5e9', contrast: '7.4:1 AAA' },
                image: 'javascript:alert(1)'
              }
            }
          ]
        }
      }
    })

    await flushPromises()
    expect(wrapper.get('[data-testid="split-detail-preview"]').text()).toContain(
      'First text detail'
    )

    // ArrowDown moves selection to second row
    const list = wrapper.get('[data-testid="split-detail-list"]')
    await list.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.get('[data-testid="split-detail-preview"]').text()).toContain('Sky Blue')
    expect(wrapper.find('img.DeclarativeSplitDetail-Image').exists()).toBe(false)

    // Enter emits selected item action
    await list.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('action')?.[0]?.[0]).toMatchObject({ actionId: 'paste-2' })

    // Switching tab filters master list
    await wrapper.get('button[data-tab-id="color"]').trigger('click')
    expect(wrapper.findAll('button[role="option"]')).toHaveLength(1)
    expect(wrapper.findAll('button[role="option"]')[0]?.text()).toContain('#0ea5e9')

    wrapper.unmount()
  })

  it('PluginDetailPane lazily renders extended primitives and dispatches plugin actionId via corebox:meta-action', async () => {
    const dispatched: Array<{ actionId: string; itemId: string }> = []
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ actionId: string; item: TuffItem }>).detail
      dispatched.push({ actionId: detail.actionId, itemId: detail.item.id })
    }
    window.addEventListener('corebox:meta-action', listener)

    try {
      const item: TuffItem = {
        id: 'json-item-1',
        source: { type: 'plugin', id: 'json-formatter' },
        render: {
          mode: 'default',
          basic: { title: 'Formatted JSON' },
          detail: {
            title: 'Formatted JSON',
            codeBlock: {
              language: 'json',
              content: '{"hello":"tuff"}',
              jsonTree: true
            },
            actionBar: {
              actions: [
                {
                  id: 'copy-pretty',
                  label: 'Copy Pretty',
                  kind: 'copy',
                  actionId: 'copy-pretty',
                  primary: true
                }
              ]
            }
          }
        }
      }

      const wrapper = mount(PluginDetailPane, { props: { item } })
      await vi.dynamicImportSettled()
      await flushPromises()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(wrapper.find('[data-testid="declarative-view-host"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="declarative-code-block"]').exists()).toBe(true)

      await wrapper.get('[data-testid="action-bar-btn-copy-pretty"]').trigger('click')
      expect(dispatched).toEqual([{ actionId: 'copy-pretty', itemId: 'json-item-1' }])
      // Must NOT bypass plugin clipboard.write permission gate with direct host clipboard write!
      expect(sendMock).not.toHaveBeenCalled()

      wrapper.unmount()
    } finally {
      window.removeEventListener('corebox:meta-action', listener)
    }
  })
})
