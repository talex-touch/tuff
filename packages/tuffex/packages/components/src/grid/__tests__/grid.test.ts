import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { TX_GRID_DEFAULTS, TX_GRID_VARIANTS, TxGrid, TxGridItem } from '../index'

function setWindowWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
  window.dispatchEvent(new Event('resize'))
}

describe('txGrid', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders fixed columns, rows, gaps, alignment, and slot content', () => {
    const wrapper = mount(TxGrid, {
      props: {
        cols: 3,
        rows: 2,
        gap: { row: 12, col: '1rem' },
        justify: 'center',
        align: 'end',
      },
      slots: {
        default: '<span class="grid-content">Item</span>',
      },
    })

    const style = wrapper.find('.tx-grid').attributes('style')
    expect(style).toContain('display: grid;')
    expect(style).toContain('grid-template-columns: repeat(3, minmax(0, 1fr));')
    expect(style).toContain('grid-template-rows: repeat(2, minmax(0, 1fr));')
    expect(style).toContain('row-gap: 12px;')
    expect(style).toContain('column-gap: 1rem;')
    expect(style).toContain('justify-items: center;')
    expect(style).toContain('align-items: end;')
    expect(wrapper.find('.grid-content').text()).toBe('Item')
  })

  it('uses min item width before explicit columns', () => {
    const wrapper = mount(TxGrid, {
      props: {
        cols: 4,
        minItemWidth: '180px',
      },
    })

    expect(wrapper.find('.tx-grid').attributes('style')).toContain(
      'grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));',
    )
  })

  it('resolves responsive columns and gaps from window width', async () => {
    setWindowWidth(700)
    const wrapper = mount(TxGrid, {
      props: {
        cols: { xs: 1, sm: 2, md: 3, lg: 4 },
        gap: { xs: 8, sm: 12, md: 16, lg: 20 },
      },
    })

    expect(wrapper.find('.tx-grid').attributes('style')).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(wrapper.find('.tx-grid').attributes('style')).toContain('row-gap: 12px;')

    setWindowWidth(1100)
    await nextTick()

    expect(wrapper.find('.tx-grid').attributes('style')).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));')
    expect(wrapper.find('.tx-grid').attributes('style')).toContain('row-gap: 20px;')
  })

  it('cascades responsive values to the nearest smaller breakpoint, not a distant one', async () => {
    setWindowWidth(1400)
    const wrapper = mount(TxGrid, {
      props: {
        cols: { sm: 2, md: 3, lg: 4 },
        gap: { sm: 8, md: 12, lg: 20 },
      },
    })

    // xl viewport with no xl declared: the nearest smaller breakpoint is lg
    // (4 cols / 20px gap). The value must not shrink to a distant md as the
    // viewport grows.
    const style = wrapper.find('.tx-grid').attributes('style')
    expect(style).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));')
    expect(style).toContain('row-gap: 20px;')
    expect(style).not.toContain('repeat(3, minmax(0, 1fr))')
  })

  it('removes the resize listener on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(TxGrid)

    wrapper.unmount()

    expect(add).toHaveBeenCalledWith('resize', expect.any(Function), { passive: true })
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it('renders grid item spans with clamped minimums and self alignment', () => {
    const wrapper = mount(TxGridItem, {
      props: {
        colSpan: 0,
        rowSpan: -2,
        justifySelf: 'start',
        alignSelf: 'center',
      },
      slots: {
        default: 'Cell',
      },
    })

    const style = wrapper.find('.tx-grid-item').attributes('style')
    expect(style).toContain('grid-column: span 1 / span 1;')
    expect(style).toContain('grid-row: span 1 / span 1;')
    expect(style).toContain('justify-self: start;')
    expect(style).toContain('align-self: center;')
    expect(wrapper.text()).toBe('Cell')
  })

  it('registers grid components through install', () => {
    const app = { component: vi.fn() }

    TxGrid.install?.(app as any)
    TxGridItem.install?.(app as any)

    expect(app.component).toHaveBeenCalledWith('TxGrid', TxGrid)
    expect(app.component).toHaveBeenCalledWith('TxGridItem', TxGridItem)
  })

  it('exports Kumo-style variant schema and defaults for CSS-only responsive presets', () => {
    expect(TX_GRID_DEFAULTS).toEqual({ gap: 'md' })
    expect(Object.keys(TX_GRID_VARIANTS.variant)).toEqual(['2up', '3up', '4up', '2-1', '1-2', 'side-by-side'])
    expect(Object.keys(TX_GRID_VARIANTS.gap)).toEqual(['none', 'xs', 'sm', 'md', 'lg', 'xl'])
  })

  it('renders CSS-only responsive presets with gap tokens and attaches zero window resize listeners', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')

    for (const variant of ['2up', '3up', '4up', '2-1', '1-2', 'side-by-side'] as const) {
      const wrapper = mount(TxGrid, {
        props: {
          variant,
          gap: 'lg',
        },
      })

      const el = wrapper.find('.tx-grid')
      expect(el.classes()).toContain('tx-grid--preset')
      expect(el.classes()).toContain(`tx-grid--variant-${variant}`)
      expect(el.classes()).toContain('tx-grid--gap-lg')
      expect(el.attributes('data-variant')).toBe(variant)
      expect(el.attributes('data-gap')).toBe('lg')
      // Preset mode must not inline JS-computed grid-template-columns
      expect(el.attributes('style') ?? '').not.toContain('grid-template-columns')
      wrapper.unmount()
    }

    expect(add).not.toHaveBeenCalledWith('resize', expect.any(Function), expect.anything())
    expect(remove).not.toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it('supports semantic gap tokens in legacy numeric cols mode too', () => {
    const wrapper = mount(TxGrid, {
      props: {
        cols: 2,
        gap: 'sm',
      },
    })

    const style = wrapper.find('.tx-grid').attributes('style')
    expect(style).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(style).toContain('row-gap: 8px;')
    expect(style).toContain('column-gap: 8px;')
  })
})
