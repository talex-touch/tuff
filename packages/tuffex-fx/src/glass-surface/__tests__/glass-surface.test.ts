import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWebKitBrowser, supportsBackdropFilter, supportsSVGFilters } from '../src/lens/support'
import TxGlassSurface from '../src/TxGlassSurface.vue'

const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(window.navigator, 'maxTouchPoints')

function stubNavigator(props: { userAgent?: string, platform?: string, maxTouchPoints?: number }) {
  if (props.userAgent !== undefined)
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(props.userAgent)
  if (props.platform !== undefined)
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(props.platform)
  if (props.maxTouchPoints !== undefined) {
    Object.defineProperty(window.navigator, 'maxTouchPoints', {
      configurable: true,
      get: () => props.maxTouchPoints,
    })
  }
}

function restoreMaxTouchPoints() {
  if (originalMaxTouchPoints)
    Object.defineProperty(window.navigator, 'maxTouchPoints', originalMaxTouchPoints)
  else
    delete (window.navigator as unknown as Record<string, unknown>).maxTouchPoints
}

function stubCoarsePointer(matches: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query.includes('pointer: coarse') ? matches : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

describe('txGlassSurface', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    restoreMaxTouchPoints()
  })

  it('normalizes numeric dimensions and renders slot content', () => {
    const wrapper = mount(TxGlassSurface, {
      props: {
        width: 320,
        height: 160,
        borderRadius: 18,
      },
      slots: {
        default: '<span>Glass content</span>',
      },
    })

    const style = wrapper.attributes('style')

    expect(style).toContain('width: 320px')
    expect(style).toContain('height: 160px')
    expect(style).toContain('border-radius: 18px')
    expect(wrapper.text()).toContain('Glass content')
  })

  it('uses solid fallback when backdrop-filter support is unavailable', () => {
    const wrapper = mount(TxGlassSurface, {
      props: {
        blur: 14,
      },
    })

    const style = wrapper.attributes('style')

    expect(style).toContain('background: rgb(var(--tx-surface-refraction-mask-rgb, 255 255 255) / 0.4)')
    expect(style).toContain('border: 1px solid')
  })

  it('forwards displacement channel props to SVG filter nodes', async () => {
    const wrapper = mount(TxGlassSurface, {
      props: {
        distortionScale: -120,
        redOffset: 1,
        greenOffset: 2,
        blueOffset: 3,
        xChannel: 'B',
        yChannel: 'R',
        displace: 0.8,
      },
    })

    await wrapper.vm.$nextTick()
    const maps = wrapper.findAll('feDisplacementMap')
    const blur = wrapper.find('feGaussianBlur')

    expect(maps[0].attributes('scale')).toBe('-119')
    expect(maps[1].attributes('scale')).toBe('-118')
    expect(maps[2].attributes('scale')).toBe('-117')
    expect(maps.every(map => map.attributes('xChannelSelector') === 'B')).toBe(true)
    expect(maps.every(map => map.attributes('yChannelSelector') === 'R')).toBe(true)
    expect(blur.attributes('stdDeviation')).toBe('0.8')
  })

  it.each([
    [
      'iOS WKWebView (Capacitor / embedded without Safari token)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      'iPhone',
      5,
    ],
    [
      'embedded WKWebView without iPhone or Safari token',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      'MacIntel',
      0,
    ],
    [
      'iOS Chrome (CriOS on WebKit)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
      'iPhone',
      5,
    ],
    [
      'iOS Firefox (FxiOS on WebKit)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15',
      'iPhone',
      5,
    ],
    [
      'iOS Edge (EdgiOS on WebKit)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.51 Mobile/15E148 Safari/604.1',
      'iPhone',
      5,
    ],
    [
      'iPadOS desktop-mode Safari / WKWebView',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      'MacIntel',
      5,
    ],
    [
      'macOS Safari',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      'MacIntel',
      0,
    ],
  ])('disables SVG backdrop filters for %s', (_label, userAgent, platform, maxTouchPoints) => {
    stubNavigator({ userAgent, platform, maxTouchPoints })
    vi.stubGlobal('CSS', { supports: () => true })

    expect(isWebKitBrowser(userAgent, platform, maxTouchPoints)).toBe(true)
    expect(supportsSVGFilters('probe')).toBe(false)
  })

  it.each([
    [
      'Desktop Chrome',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'MacIntel',
      0,
    ],
    [
      'Desktop Edge (Edg)',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      'Win32',
      0,
    ],
    [
      'Chromium',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/131.0.0.0 Safari/537.36',
      'Linux x86_64',
      0,
    ],
    [
      'Electron',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Tuff/2.4.15 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36',
      'MacIntel',
      0,
    ],
  ])('allows SVG backdrop filters on %s when CSS.supports matches', (_label, userAgent, platform, maxTouchPoints) => {
    stubNavigator({ userAgent, platform, maxTouchPoints })
    vi.stubGlobal('CSS', { supports: () => true })

    expect(isWebKitBrowser(userAgent, platform, maxTouchPoints)).toBe(false)
    expect(supportsSVGFilters('probe')).toBe(true)
  })

  it('checks both standard and -webkit-backdrop-filter in supportsBackdropFilter', () => {
    vi.stubGlobal('CSS', {
      supports: (prop: string, value: string) => prop === '-webkit-backdrop-filter' && value === 'blur(10px)',
    })
    expect(supportsBackdropFilter()).toBe(true)

    vi.stubGlobal('CSS', {
      supports: (prop: string, value: string) => prop === 'backdrop-filter' && value === 'blur(10px)',
    })
    expect(supportsBackdropFilter()).toBe(true)

    vi.stubGlobal('CSS', { supports: () => false })
    expect(supportsBackdropFilter()).toBe(false)
  })

  it('falls back to CSS blur on iOS WKWebView supporting only -webkit-backdrop-filter', () => {
    stubNavigator({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      platform: 'iPhone',
      maxTouchPoints: 5,
    })
    vi.stubGlobal('CSS', {
      supports: (prop: string) => prop === '-webkit-backdrop-filter',
    })

    const wrapper = mount(TxGlassSurface, { props: { blur: 14 } })
    const el = wrapper.element as HTMLElement

    expect(el.style.backdropFilter).toBe('blur(14px) saturate(1.8) brightness(1.06)')
    expect(el.style.backdropFilter).not.toContain('url(#')
    expect(wrapper.attributes('style')).toContain('/ 0.22)')
  })

  it('downgrades classic engine to lightweight CSS blur/solid surface when mobileSafe is enabled', async () => {
    stubNavigator({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    })
    vi.stubGlobal('CSS', { supports: () => true })

    const wrapper = mount(TxGlassSurface, { props: { mobileSafe: true, blur: 12 } })
    await wrapper.vm.$nextTick()

    expect(wrapper.classes()).toContain('is-mobile-safe')
    expect(wrapper.find('svg').exists()).toBe(false)
    expect((wrapper.element as HTMLElement).style.backdropFilter).toBe('blur(12px) saturate(1.8) brightness(1.06)')

    vi.stubGlobal('CSS', { supports: () => false })
    const solid = mount(TxGlassSurface, { props: { mobileSafe: true, blur: 12 } })
    expect(solid.find('svg').exists()).toBe(false)
    expect(solid.attributes('style')).toContain('/ 0.4)')
  })

  it('auto-downgrades classic engine on coarse-pointer mobile viewports', async () => {
    stubNavigator({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
    })
    vi.stubGlobal('CSS', { supports: () => true })
    stubCoarsePointer(true)

    const wrapper = mount(TxGlassSurface, { props: { blur: 10 } })
    await wrapper.vm.$nextTick()

    expect(wrapper.classes()).toContain('is-mobile-safe')
    expect(wrapper.find('svg').exists()).toBe(false)
    expect((wrapper.element as HTMLElement).style.backdropFilter).toBe('blur(10px) saturate(1.8) brightness(1.06)')
  })
})
