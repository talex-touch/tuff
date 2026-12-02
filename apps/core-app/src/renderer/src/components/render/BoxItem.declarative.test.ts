// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import BoxItem from './BoxItem.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('~/modules/openers', () => ({
  getOpenerByExtension: () => null,
  useOpenerAutoResolve: () => {}
}))

vi.mock('./ItemSubtitle.vue', () => ({
  default: { name: 'ItemSubtitle', template: '<span class="subtitle-stub" />' }
}))

describe('BoxItem declarative rendering', () => {
  it('renders swatch icon, tags, plugin accessory, and host-ticked ticker', () => {
    const item: TuffItem = {
      id: 'color-1',
      source: { type: 'plugin', id: 'touch-color-studio' },
      render: {
        mode: 'default',
        basic: {
          title: 'Indigo 500',
          icon: { type: 'swatch', value: '#6366f1', secondary: '#4338ca', shape: 'split' },
          tags: [{ text: 'AAA', color: '#10b981' }, { text: 'Tailwind' }],
          accessory: '#6366F1'
        },
        ticker: {
          kind: 'totp-period',
          periodSec: 30
        }
      }
    }

    const wrapper = mount(BoxItem, {
      props: { item, active: false, render: item.render }
    })

    const swatch = wrapper.get('[data-testid="box-item-swatch"]')
    expect(swatch.classes()).toContain('is-split')
    expect(swatch.attributes('style')).toContain('linear-gradient')

    const tags = wrapper.findAll('.BoxItemTag')
    expect(tags.map((el) => el.text())).toEqual(['AAA', 'Tailwind'])
    expect(wrapper.get('[data-testid="box-item-accessory"]').text()).toBe('#6366F1')
    expect(wrapper.find('.PluginHostTicker').exists()).toBe(true)

    wrapper.unmount()
  })

  it('renders sanitized inline SVG via img dataUri and blocks XSS payloads fail-closed', () => {
    const safeItem: TuffItem = {
      id: 'svg-safe',
      source: { type: 'plugin', id: 'touch-icon-search' },
      render: {
        mode: 'default',
        basic: {
          title: 'Check Icon',
          icon: {
            type: 'svg',
            value:
              '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M5 13l4 4L19 7"/></svg>'
          }
        }
      }
    }

    const safeWrapper = mount(BoxItem, {
      props: { item: safeItem, active: false, render: safeItem.render }
    })
    const img = safeWrapper.get('[data-testid="box-item-svg"]')
    expect(img.element.tagName).toBe('IMG')
    expect(img.attributes('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
    safeWrapper.unmount()

    const evilItem: TuffItem = {
      id: 'svg-evil',
      source: { type: 'plugin', id: 'touch-icon-search' },
      render: {
        mode: 'default',
        basic: {
          title: 'Evil Icon',
          icon: {
            type: 'svg',
            value: '<svg viewBox="0 0 24 24"><script>alert(1)</script></svg>'
          }
        }
      }
    }

    const evilWrapper = mount(BoxItem, {
      props: { item: evilItem, active: false, render: evilItem.render }
    })
    expect(evilWrapper.find('[data-testid="box-item-svg"]').exists()).toBe(false)
    expect(evilWrapper.html()).not.toContain('<script>')
    evilWrapper.unmount()
  })

  it('hides redundant SourceBadge in compact split-view or scoped plugin mode while keeping ticker and accessory', () => {
    const item: TuffItem = {
      id: 'api-1',
      source: { type: 'plugin', id: 'plugin-features', name: 'touch-api-lens' },
      render: {
        mode: 'default',
        basic: {
          title: 'Send POST https://api.github.com/repos/talex-touch/tuff',
          accessory: 'POST'
        },
        ticker: {
          kind: 'totp-period',
          periodSec: 30
        }
      }
    }

    const fullWrapper = mount(BoxItem, {
      props: { item, active: false, render: item.render, quickKey: '⌘1' }
    })
    expect(fullWrapper.find('.SourceBadge').exists()).toBe(true)
    fullWrapper.unmount()

    const compactWrapper = mount(BoxItem, {
      props: { item, active: false, render: item.render, quickKey: '⌘1', compact: true }
    })
    expect(compactWrapper.classes()).toContain('is-compact')
    expect(compactWrapper.find('.SourceBadge').exists()).toBe(false)
    expect(compactWrapper.get('[data-testid="box-item-accessory"]').text()).toBe('POST')
    expect(compactWrapper.find('.PluginHostTicker').exists()).toBe(true)
    expect(compactWrapper.get('.QuickKeyPill').text()).toBe('⌘1')
    compactWrapper.unmount()

    const scopedWrapper = mount(BoxItem, {
      props: { item, active: false, render: item.render, hideSourceBadge: true }
    })
    expect(scopedWrapper.find('.SourceBadge').exists()).toBe(false)
    scopedWrapper.unmount()
  })
})
