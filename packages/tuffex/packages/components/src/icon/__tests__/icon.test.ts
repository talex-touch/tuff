import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import TxIcon from '../src/TxIcon.vue'
import TxStatusIcon from '../src/TxStatusIcon.vue'
import { TX_ICON_CONFIG_KEY } from '../src/types'

describe('txIcon', () => {
  it('renders name shorthand as class or builtin icons', () => {
    const classIcon = mount(TxIcon, {
      props: { name: 'i-ri-home-line', alt: 'Home', size: 20 },
    })

    expect(classIcon.attributes('role')).toBe('img')
    expect(classIcon.attributes('title')).toBe('Home')
    expect(classIcon.attributes('data-icon-type')).toBe('class')
    expect(classIcon.find('i').classes()).toContain('i-ri-home-line')
    expect(classIcon.attributes('style')).toContain('font-size: 20px')

    const themedIcon = mount(TxIcon, {
      props: { name: 'i-ri-home-line' },
      attrs: { style: '--icon-color: rgb(1, 2, 3);' },
    })

    expect(themedIcon.attributes('style')).toContain('--icon-color: rgb(1, 2, 3)')
    expect(themedIcon.attributes('style')).toContain('color: var(--icon-color, currentColor)')

    const coloredIcon = mount(TxIcon, {
      props: { icon: { type: 'class', value: 'i-ri-home-line', color: '#22c55e' } },
    })

    expect(coloredIcon.attributes('style')).toContain('color: rgb(34, 197, 94)')

    const builtin = mount(TxIcon, {
      props: { name: 'close' },
    })

    expect(builtin.attributes('data-icon-type')).toBe('builtin')
    expect(builtin.find('svg').exists()).toBe(true)
    expect(builtin.find('path').attributes('d')).not.toContain('4.954.95')

    const halfStar = mount(TxIcon, {
      props: { name: 'star-half' },
    })

    const halfStarPath = halfStar.find('path').attributes('d')
    expect(halfStarPath).toContain('M12 2v15.77')
    expect(halfStarPath).not.toContain('V2z')
  })

  it('draws a resolved class glyph with its non-square viewBox and falls back to CSS classes', () => {
    const resolved = mount(TxIcon, {
      props: { icon: { type: 'class', value: 'runtime-wide-glyph' } },
      global: {
        provide: {
          [TX_ICON_CONFIG_KEY as symbol]: {
            classGlyph: (className: string) => className === 'runtime-wide-glyph'
              ? { d: 'M0 0H32V16H0Z', viewBox: '0 0 32 16' }
              : null,
          },
        },
      },
    })

    expect(resolved.find('svg').attributes('viewBox')).toBe('0 0 32 16')
    expect(resolved.find('path').attributes('d')).toBe('M0 0H32V16H0Z')
    expect(resolved.find('i').exists()).toBe(false)

    const unresolved = mount(TxIcon, {
      props: { icon: { type: 'class', value: 'host-only-glyph' } },
      global: {
        provide: {
          [TX_ICON_CONFIG_KEY as symbol]: {
            classGlyph: () => null,
          },
        },
      },
    })

    expect(unresolved.find('i').classes()).toContain('host-only-glyph')
    expect(unresolved.find('svg').exists()).toBe(false)

    const maskDataUri = 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http://www.w3.org/2000/svg%22%20viewBox%3D%220%200%2032%2032%22%3E%3Ccircle%20cx%3D%2216%22%20cy%3D%2216%22%20r%3D%228%22/%3E%3C/svg%3E'
    const maskResolved = mount(TxIcon, {
      props: { icon: { type: 'class', value: 'i-carbon-circle-filled' } },
      global: {
        provide: {
          [TX_ICON_CONFIG_KEY as symbol]: {
            classGlyph: (className: string) => className === 'i-carbon-circle-filled'
              ? { maskUrl: maskDataUri }
              : null,
          },
        },
      },
    })

    expect(maskResolved.find('.tuff-icon__svg-mask').exists()).toBe(true)
    expect(maskResolved.find('.tuff-icon__svg-mask').attributes('style')).toContain('mask-image')
    expect(maskResolved.find('svg').exists()).toBe(false)
    expect(maskResolved.find('i').exists()).toBe(false)
  })

  it('hides decorative icons (no alt) from the a11y tree instead of exposing a nameless image', () => {
    // alt defaults to '' — a decorative icon must drop role="img"/title and become aria-hidden,
    // otherwise screen readers announce an unlabeled graphic.
    const decorative = mount(TxIcon, { props: { name: 'i-ri-home-line' } })
    expect(decorative.attributes('role')).toBeUndefined()
    expect(decorative.attributes('title')).toBeUndefined()
    expect(decorative.attributes('aria-hidden')).toBe('true')

    // With an alt it is a labelled image and stays in the a11y tree.
    const labelled = mount(TxIcon, { props: { name: 'i-ri-home-line', alt: 'Home' } })
    expect(labelled.attributes('role')).toBe('img')
    expect(labelled.attributes('title')).toBe('Home')
    expect(labelled.attributes('aria-hidden')).toBeUndefined()
  })

  it('renders emoji, empty, loading, and error states', () => {
    expect(mount(TxIcon, { props: { icon: { type: 'emoji', value: 'A' } } }).text()).toBe('A')
    expect(mount(TxIcon, { props: { empty: '/empty.png' } }).find('img').attributes('src')).toBe('/empty.png')
    expect(mount(TxIcon, { props: { icon: { type: 'class', value: 'i-ri-home-line', status: 'loading' } } }).find('.tuff-icon__loading').exists()).toBe(true)
    expect(mount(TxIcon, { props: { icon: { type: 'class', value: 'i-ri-home-line', status: 'error' } } }).find('.tuff-icon__error').exists()).toBe(true)
  })

  it('lets a named empty slot replace the image fallback while retaining caller attrs', () => {
    const wrapper = mount(TxIcon, {
      props: {
        alt: 'Missing logo',
        empty: '/fallback-logo.png',
      },
      attrs: {
        class: 'caller-icon',
        'aria-label': 'Plugin logo unavailable',
      },
      slots: {
        empty: '<strong data-testid="custom-empty">No logo</strong>',
      },
    })

    expect(wrapper.classes()).toContain('caller-icon')
    expect(wrapper.attributes('aria-label')).toBe('Plugin logo unavailable')
    expect(wrapper.get('[data-testid="custom-empty"]').text()).toBe('No logo')
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('shows the empty fallback after a URL icon fails to load', async () => {
    const wrapper = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: 'tfile:///missing-app.png', colorful: true },
        empty: '/fallback-logo.png',
      },
    })

    expect(wrapper.find('.tuff-icon__loading').exists()).toBe(true)
    await wrapper.get('img[src="tfile:///missing-app.png"]').trigger('error')

    expect(wrapper.find('.tuff-icon__loading').exists()).toBe(false)
    expect(wrapper.get('img[src="/fallback-logo.png"]').exists()).toBe(true)
  })

  it('resolves file and local url values through injected config', () => {
    const wrapper = mount(TxIcon, {
      props: {
        icon: { type: 'file', value: '/icons/app.png' },
      },
      global: {
        provide: {
          [TX_ICON_CONFIG_KEY as symbol]: {
            fileProtocol: 'tfile://',
          },
        },
      },
    })

    expect(wrapper.find('img').attributes('src')).toBe('tfile:///icons/app.png')
  })

  it('uses svg fetcher for mask mode and preserves colors from source colorful flag', async () => {
    const svgFetcher = vi.fn(async () => '<svg viewBox="0 0 1 1"></svg>')
    const mask = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: '/icon.svg?plugin=demo#icon' },
        svgFetcher,
      },
    })

    await vi.waitFor(() => {
      expect(mask.find('.tuff-icon__svg-mask').exists()).toBe(true)
    })
    expect(svgFetcher).toHaveBeenCalledWith('/icon.svg?plugin=demo#icon')

    const colorful = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: '/color.svg', colorful: true },
        svgFetcher,
      },
    })

    expect(colorful.find('img').attributes('src')).toBe('/color.svg')
    expect(colorful.find('.tuff-icon__svg-mask').exists()).toBe(false)
  })

  it('recognizes svg data urls as theme-color mask candidates', async () => {
    const dataUrl = 'data:image/svg+xml;utf8,<svg viewBox="0 0 1 1"><path d=\'M0 0h1\'/></svg>'
    const svgFetcher = vi.fn(async () => '<svg viewBox="0 0 1 1"></svg>')
    const wrapper = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: dataUrl },
        svgFetcher,
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.find('.tuff-icon__svg-mask').exists()).toBe(true)
    })
    const maskStyle = wrapper.find('.tuff-icon__svg-mask').attributes('style') ?? ''
    expect(maskStyle).toContain('%27')
    expect(svgFetcher).not.toHaveBeenCalled()
  })

  it('keeps multi-color svg as image in theme-color mode', async () => {
    const svgFetcher = vi.fn(async () => '<svg><rect fill="#0F172A"/><path stroke="#60A5FA" d="M0 0h1v1"/></svg>')
    const wrapper = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: '/brand.svg' },
        svgFetcher,
      },
    })

    await vi.waitFor(() => {
      expect(svgFetcher).toHaveBeenCalledWith('/brand.svg')
    })
    expect(wrapper.find('img').attributes('src')).toBe('/brand.svg')
    expect(wrapper.find('.tuff-icon__svg-mask').exists()).toBe(false)
  })

  it('renders status indicator with computed sizing', () => {
    const wrapper = mount(TxStatusIcon, {
      props: {
        name: 'i-ri-home-line',
        size: 24,
        tone: 'success',
      },
    })

    expect(wrapper.find('.tx-status-icon__indicator').classes()).toContain('is-success')
    expect(wrapper.attributes('style')).toContain('--tx-status-icon-size: 24px')
    expect(wrapper.attributes('style')).toContain('--tx-status-indicator-size: 8px')
  })

  it('ignores a slow in-flight svg fetch once the url changes', async () => {
    const resolvers: Array<(svg: string) => void> = []
    const svgFetcher = vi.fn(
      (_url: string) => new Promise<string>((resolve) => {
        resolvers.push(resolve)
      }),
    )

    const wrapper = mount(TxIcon, {
      props: {
        icon: { type: 'url', value: '/first.svg' },
        svgFetcher,
      },
    })
    await nextTick()

    await wrapper.setProps({ icon: { type: 'url', value: '/second.svg' } })
    await nextTick()

    expect(resolvers).toHaveLength(2)

    // Settle the newer request first, then let the superseded one land late.
    // The svg reaches the DOM percent-encoded inside the mask url, so these
    // alphanumeric markers survive verbatim.
    resolvers[1]!('<svg viewBox="0 0 1 1"><title>SECONDMARK</title></svg>')
    await vi.waitFor(() => {
      expect(wrapper.find('.tuff-icon__svg-mask').exists()).toBe(true)
    })

    resolvers[0]!('<svg viewBox="0 0 1 1"><title>FIRSTMARK</title></svg>')
    await nextTick()
    await nextTick()

    const style = wrapper.find('.tuff-icon__svg-mask').attributes('style') ?? ''
    expect(style).toContain('SECONDMARK')
    expect(style).not.toContain('FIRSTMARK')
  })

  it('renders validated color swatches and rejects invalid css color injection', () => {
    const rounded = mount(TxIcon, {
      props: { icon: { type: 'swatch', value: '#3b82f6', shape: 'circle' }, size: 24 },
    })
    const swatchEl = rounded.find('.tuff-icon__swatch')
    expect(swatchEl.exists()).toBe(true)
    expect(swatchEl.classes()).toContain('is-circle')
    expect(swatchEl.attributes('style')).toContain('rgb(59, 130, 246)')

    const split = mount(TxIcon, {
      props: {
        icon: { type: 'swatch', value: '#111827', secondary: '#f8fafc', shape: 'split' },
      },
    })
    expect(split.find('.tuff-icon__swatch.is-split').attributes('style')).toContain('linear-gradient')

    const injected = mount(TxIcon, {
      props: { icon: { type: 'swatch', value: 'red; background:url(javascript:alert(1))' } },
    })
    expect(injected.find('.tuff-icon__swatch').exists()).toBe(false)
    expect(injected.find('.tuff-icon__error').exists()).toBe(true)
  })

  it('renders sanitized inline svg via dataUri img and blocks xss svg markup', () => {
    const safeSvg = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="8" fill="#10b981"/></svg>'
    const wrapper = mount(TxIcon, {
      props: { icon: { type: 'svg', value: safeSvg }, alt: 'Status' },
    })
    const img = wrapper.find('img.tuff-icon__inline-svg')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)

    const xss = mount(TxIcon, {
      props: {
        icon: {
          type: 'svg',
          value: '<svg viewBox="0 0 24 24"><script>alert(1)</script><path d="M0 0h1"/></svg>',
        },
      },
    })
    expect(xss.find('img.tuff-icon__inline-svg').exists()).toBe(false)
    expect(xss.find('.tuff-icon__error').exists()).toBe(true)
  })
})
