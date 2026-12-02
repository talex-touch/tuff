// @vitest-environment jsdom
import type { TuffContainerLayout, TuffItem } from '@talex-touch/utils'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import BoxGrid from './BoxGrid.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

describe('BoxGrid declarative visual grid mode', () => {
  it('renders swatch tiles, sanitized SVG tiles, declarative columns, and item-level section headers', () => {
    const items: TuffItem[] = [
      {
        id: 'swatch-1',
        source: { type: 'plugin', id: 'touch-color-studio' },
        section: { id: 'palette', title: 'Brand Palette' },
        render: {
          mode: 'default',
          basic: {
            title: 'Sky 500',
            accessory: '#0EA5E9',
            icon: { type: 'swatch', value: '#0ea5e9', shape: 'rounded' }
          }
        }
      },
      {
        id: 'svg-1',
        source: { type: 'plugin', id: 'touch-icon-search' },
        section: { id: 'icons', title: 'Vector Icons' },
        render: {
          mode: 'default',
          basic: {
            title: 'Star',
            icon: {
              type: 'svg',
              value:
                '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="8"/></svg>'
            }
          }
        }
      }
    ]

    const layout: TuffContainerLayout = {
      mode: 'grid',
      declarative: {
        mode: 'grid',
        columns: 4,
        aspectRatio: '4:3',
        fit: 'contain'
      }
    }

    const wrapper = mount(BoxGrid, {
      props: {
        items,
        layout,
        focus: 0,
        availableWidth: 640
      }
    })

    expect(wrapper.find('.BoxGridContainer.is-declarative').exists()).toBe(true)
    expect(wrapper.findAll('.BoxGridTitle').map((el) => el.text())).toEqual([
      'Brand Palette',
      'Vector Icons'
    ])
    expect(wrapper.find('[data-testid="grid-item-swatch"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="grid-item-svg"]').attributes('src')).toMatch(
      /^data:image\/svg\+xml;charset=utf-8,/
    )
    expect(wrapper.find('[data-testid="grid-item-stage"]').attributes('style')).toContain(
      'aspect-ratio: 4 / 3'
    )

    wrapper.unmount()
  })
})
