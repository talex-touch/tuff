// @vitest-environment jsdom

import type {
  BrowserSideState,
  BrowserViewportRequest
} from '@talex-touch/utils/transport/sdk/domains/browser'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

enableAutoUnmount(afterEach)

const browserMocks = vi.hoisted(() => ({
  sideNavigate: vi.fn(),
  sideBack: vi.fn(),
  sideForward: vi.fn(),
  sideReload: vi.fn(),
  sideStop: vi.fn(),
  sideSetViewport: vi.fn(async (_req: BrowserViewportRequest) => {}),
  onSideChanged: vi.fn(() => () => {}),
  onSideSnapshot: vi.fn(() => () => {})
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

vi.mock('vue-sonner', () => ({
  toast: toastMocks
}))

vi.mock('@talex-touch/utils/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/env')>()
  return {
    ...actual,
    isElectronRenderer: () => true
  }
})

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({})
}))

vi.mock('@talex-touch/utils/transport/sdk/domains/browser', () => ({
  createBrowserSdk: () => browserMocks
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    emits: ['click'],
    template: '<button type="button" @click="$emit(\'click\')"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/popover', () => ({
  TxPopover: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<div><div @click="$emit(\'update:modelValue\', !modelValue)"><slot name="reference" /></div><div v-if="modelValue"><slot /></div></div>'
  }
}))

import type { BrowserPageCapturePayload } from './browser-page-capture'
import {
  BROWSER_CAPTURE_MAX_BYTES,
  buildBrowserPageCapturePayload,
  isCapturableBrowserUrl,
  stripUnsafeHtmlFallback,
  stripUnsafeHtmlToText
} from './browser-page-capture'
import HomeSideBrowserPane from './HomeSideBrowserPane.vue'

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect
}

describe('HomeSideBrowserPane viewport presets', () => {
  const originalRaf = window.requestAnimationFrame
  const originalCancelRaf = window.cancelAnimationFrame
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true })
    let nextRafId = 1
    const cancelled = new Set<number>()
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++
      queueMicrotask(() => {
        if (!cancelled.has(id)) cb(0)
      })
      return id
    }) as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = vi.fn((id: number) => {
      cancelled.add(id)
    })

    const state: BrowserSideState = {
      revision: 1,
      url: 'https://example.com',
      title: 'Example',
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null
    }
    browserMocks.sideNavigate.mockResolvedValue(state)
  })

  afterEach(() => {
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCancelRaf
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
  })

  it('constrains and centers sideSetViewport bounds when a device preset is active and restores full bounds on reset', async () => {
    const wrapper = mount(HomeSideBrowserPane, {
      props: {
        url: 'https://example.com',
        active: true
      }
    })
    await flushPromises()

    const stageRect = makeRect(200, 60, 900, 920)
    const viewportEl = wrapper.get('[data-testid="side-browser-viewport"]').element as HTMLElement
    const frameHostEl = wrapper.get('.HomeSideBrowserPane-FrameHost').element as HTMLElement
    vi.spyOn(viewportEl, 'getBoundingClientRect').mockReturnValue(stageRect)
    vi.spyOn(frameHostEl, 'getBoundingClientRect').mockReturnValue(stageRect)

    // 1. Default Responsive mode uses full viewport bounds
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('[data-testid="side-browser-viewport-badge"]').exists()).toBe(false)
    expect(browserMocks.sideSetViewport).toHaveBeenLastCalledWith({
      visible: true,
      bounds: { x: 200, y: 60, width: 900, height: 920 }
    })

    // 2. Select iPhone 17 Pro (402x874) -> centers inside 900x920 stage
    await wrapper.get('[data-testid="side-browser-viewport-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="side-browser-viewport-option-iphone-17-pro"]').trigger('click')
    await flushPromises()

    const badge = wrapper.get('[data-testid="side-browser-viewport-badge"]')
    expect(badge.text()).toContain('iPhone 17 Pro')
    expect(badge.text()).toContain('402×874')
    expect(wrapper.get('[data-testid="side-browser-viewport"]').classes()).toContain(
      'is-constrained'
    )
    expect(browserMocks.sideSetViewport).toHaveBeenLastCalledWith({
      visible: true,
      bounds: {
        x: 200 + Math.floor((900 - 402) / 2),
        y: 60 + Math.floor((920 - 874) / 2),
        width: 402,
        height: 874
      }
    })

    // 3. Flip to landscape (874x402) -> updates bounds passed to sideSetViewport
    await wrapper.get('[data-testid="side-browser-viewport-rotate"]').trigger('click')
    await flushPromises()
    expect(badge.text()).toContain('874×402')
    expect(browserMocks.sideSetViewport).toHaveBeenLastCalledWith({
      visible: true,
      bounds: {
        x: 200 + Math.floor((900 - 874) / 2),
        y: 60 + Math.floor((920 - 402) / 2),
        width: 874,
        height: 402
      }
    })

    // 4. Select Desktop HD (1440x900) -> safely clamps to 900x900 within available stage
    await wrapper.get('[data-testid="side-browser-viewport-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="side-browser-viewport-option-desktop-hd"]').trigger('click')
    await flushPromises()
    expect(browserMocks.sideSetViewport).toHaveBeenLastCalledWith({
      visible: true,
      bounds: {
        x: 200,
        y: 60 + Math.floor((920 - 900) / 2),
        width: 900,
        height: 900
      }
    })

    // 5. Reset back to Responsive -> restores full stage bounds
    await wrapper.get('[data-testid="side-browser-viewport-reset"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="side-browser-viewport-badge"]').exists()).toBe(false)
    expect(browserMocks.sideSetViewport).toHaveBeenLastCalledWith({
      visible: true,
      bounds: { x: 200, y: 60, width: 900, height: 920 }
    })
  })

  it('filters side browser viewport presets by bilingual search and excludes watch/paper categories', async () => {
    const wrapper = mount(HomeSideBrowserPane, {
      props: {
        url: 'https://example.com',
        active: true
      }
    })
    await flushPromises()

    await wrapper.get('[data-testid="side-browser-viewport-trigger"]').trigger('click')
    await flushPromises()

    // Phone / Tablet / Desktop presets are available; Watch and Paper are excluded from side browser
    expect(wrapper.find('[data-testid="side-browser-viewport-option-iphone-17"]').exists()).toBe(
      true
    )
    expect(wrapper.find('[data-testid="side-browser-viewport-option-ipad-pro-11"]').exists()).toBe(
      true
    )
    expect(wrapper.find('[data-testid="side-browser-viewport-option-desktop-hd"]').exists()).toBe(
      true
    )
    expect(
      wrapper.find('[data-testid="side-browser-viewport-option-apple-watch-46"]').exists()
    ).toBe(false)
    expect(wrapper.find('[data-testid="side-browser-viewport-option-a4"]').exists()).toBe(false)

    // Bilingual CN search narrows to tablets
    await wrapper.get('[data-testid="side-browser-viewport-search"]').setValue('平板')
    await flushPromises()
    expect(wrapper.find('[data-testid="side-browser-viewport-option-ipad-pro-11"]').exists()).toBe(
      true
    )
    expect(wrapper.find('[data-testid="side-browser-viewport-option-iphone-17"]').exists()).toBe(
      false
    )
  })
})

describe('HomeSideBrowserPane page capture to chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const state: BrowserSideState = {
      revision: 1,
      url: 'https://docs.example.com/guide',
      title: 'Tuff Guide',
      favicon: 'https://docs.example.com/favicon.ico',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null
    }
    browserMocks.sideNavigate.mockResolvedValue(state)
  })

  it('strips scripts/styles and caps captured context safely within the 8 KB UTF-8 budget', () => {
    expect(isCapturableBrowserUrl('https://example.com')).toBe(true)
    expect(isCapturableBrowserUrl('about:blank')).toBe(false)
    expect(isCapturableBrowserUrl('javascript:alert(1)')).toBe(false)
    expect(isCapturableBrowserUrl('')).toBe(false)

    const sanitized = stripUnsafeHtmlToText(
      '<h1>Title</h1><style>.x{color:red}</style><script>alert("xss")</script><p>Hello &amp; welcome</p>'
    )
    expect(sanitized).toBe('Title\nHello & welcome')

    // Regression: single-pass entity decoding (no double-unescaping of &amp;lt;script&amp;gt;)
    expect(stripUnsafeHtmlToText('<p>&amp;lt;script&amp;gt;safe&amp;lt;/script&amp;gt;</p>')).toBe(
      '&lt;script&gt;safe&lt;/script&gt;'
    )
    expect(
      stripUnsafeHtmlFallback('<p>&amp;lt;script&amp;gt;safe&amp;lt;/script&amp;gt;</p>')
    ).toBe('&lt;script&gt;safe&lt;/script&gt;')

    // Regression: closing tags with trailing whitespace, unclosed scripts, and nested tag tricks
    expect(stripUnsafeHtmlToText('<p>Before</p><script>evil()</script ><p>After</p>')).toBe(
      'Before\nAfter'
    )
    expect(stripUnsafeHtmlFallback('<p>Before</p><script>evil()</script ><p>After</p>')).toBe(
      'Before\nAfter'
    )
    expect(stripUnsafeHtmlToText('<p>Keep</p><script>unclosed()')).toBe('Keep')
    expect(stripUnsafeHtmlFallback('<p>Keep</p><script>unclosed()')).toBe('Keep')
    expect(stripUnsafeHtmlToText('<scr<script></script>ipt>evil()</script>Visible')).not.toContain(
      '<script>'
    )
    expect(stripUnsafeHtmlFallback('<scr<script></script>ipt>evil()</script>Visible')).toBe(
      'Visible'
    )

    const largeExcerpt = '中文内容🚀 '.repeat(2000)
    const payload = buildBrowserPageCapturePayload({
      url: 'https://docs.example.com/guide',
      title: 'Tuff Guide',
      selectedText: 'Key takeaway',
      visibleText: largeExcerpt
    })

    expect(payload.truncated).toBe(true)
    expect(payload.byteLength).toBeLessThanOrEqual(BROWSER_CAPTURE_MAX_BYTES)
    expect(new TextEncoder().encode(payload.formattedContext).length).toBeLessThanOrEqual(
      BROWSER_CAPTURE_MAX_BYTES
    )
    expect(payload.selectedText).toBe('Key takeaway')
    expect(payload.excerpt).toBeTruthy()
    expect(payload.metadataOnly).toBe(false)

    // Regression: plain-text selectedText / visibleText must preserve angle-bracket generics like List<T>
    const genericPayload = buildBrowserPageCapturePayload({
      url: 'https://docs.example.com/ts',
      title: 'TypeScript Generics',
      selectedText: 'Use List<T> and Map<K, V>',
      visibleText: 'Array<string> vs Record<string, unknown>'
    })
    expect(genericPayload.selectedText).toBe('Use List<T> and Map<K, V>')
    expect(genericPayload.excerpt).toBe('Array<string> vs Record<string, unknown>')
  })

  it('emits structured capture-page payload on click and sanitizes extracted html', async () => {
    const wrapper = mount(HomeSideBrowserPane, {
      props: {
        url: 'https://docs.example.com/guide',
        active: true,
        captureContent: async () => ({
          selectedText: 'Highlighted snippet',
          html: '<script>bad()</script><style>body{}</style><p>Visible paragraph</p>'
        })
      }
    })
    await flushPromises()

    const btn = wrapper.get('[data-testid="side-browser-capture-btn"]')
    expect(btn.attributes('disabled')).toBeUndefined()

    await btn.trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('capture-page')
    expect(emitted).toHaveLength(1)
    const payload = emitted![0]![0] as BrowserPageCapturePayload
    expect(payload.url).toBe('https://docs.example.com/guide')
    expect(payload.title).toBe('Tuff Guide')
    expect(payload.selectedText).toBe('Highlighted snippet')
    expect(payload.excerpt).toBe('Visible paragraph')
    expect(payload.formattedContext).not.toContain('bad()')
    expect(payload.metadataOnly).toBe(false)
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
  })

  it('handles empty page, cross-origin errors, and loading state gracefully without blocking', async () => {
    // 1. Empty URL disables capture button
    const emptyWrapper = mount(HomeSideBrowserPane, {
      props: { url: '', active: true }
    })
    await flushPromises()
    expect(
      emptyWrapper.get('[data-testid="side-browser-capture-btn"]').attributes('disabled')
    ).toBeDefined()
    emptyWrapper.unmount()

    // 2. Cross-origin SecurityError falls back cleanly to metadata-only capture
    const crossOriginWrapper = mount(HomeSideBrowserPane, {
      props: {
        url: 'https://docs.example.com/guide',
        active: true,
        captureContent: async () => {
          throw new DOMException('Blocked a frame with origin', 'SecurityError')
        }
      }
    })
    await flushPromises()
    await crossOriginWrapper.get('[data-testid="side-browser-capture-btn"]').trigger('click')
    await flushPromises()

    const crossPayload = crossOriginWrapper.emitted(
      'capture-page'
    )![0]![0] as BrowserPageCapturePayload
    expect(crossPayload.url).toBe('https://docs.example.com/guide')
    expect(crossPayload.title).toBe('Tuff Guide')
    expect(crossPayload.metadataOnly).toBe(true)
    expect(toastMocks.info).toHaveBeenCalledTimes(1)
    crossOriginWrapper.unmount()

    // 3. Loading page captures partial metadata cleanly with info feedback
    toastMocks.info.mockClear()
    browserMocks.sideNavigate.mockResolvedValue({
      revision: 2,
      url: 'https://docs.example.com/slow',
      title: 'Slow Page',
      favicon: null,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      error: null
    })
    const loadingWrapper = mount(HomeSideBrowserPane, {
      props: { url: 'https://docs.example.com/slow', active: true }
    })
    await flushPromises()
    await loadingWrapper.get('[data-testid="side-browser-capture-btn"]').trigger('click')
    await flushPromises()

    const loadingPayload = loadingWrapper.emitted(
      'capture-page'
    )![0]![0] as BrowserPageCapturePayload
    expect(loadingPayload.loading).toBe(true)
    expect(loadingPayload.url).toBe('https://docs.example.com/slow')
    expect(toastMocks.info).toHaveBeenCalledTimes(1)
    loadingWrapper.unmount()

    // 4. Non-cross-origin metadata-only capture reports info fallback instead of full-body success
    toastMocks.info.mockClear()
    toastMocks.success.mockClear()
    browserMocks.sideNavigate.mockResolvedValue({
      revision: 3,
      url: 'https://docs.example.com/meta-only',
      title: 'Meta Only',
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null
    })
    const metaOnlyWrapper = mount(HomeSideBrowserPane, {
      props: { url: 'https://docs.example.com/meta-only', active: true }
    })
    await flushPromises()
    await metaOnlyWrapper.get('[data-testid="side-browser-capture-btn"]').trigger('click')
    await flushPromises()
    const metaPayload = metaOnlyWrapper.emitted('capture-page')![0]![0] as BrowserPageCapturePayload
    expect(metaPayload.metadataOnly).toBe(true)
    expect(toastMocks.info).toHaveBeenCalledTimes(1)
    expect(toastMocks.success).not.toHaveBeenCalled()
    metaOnlyWrapper.unmount()
  })
})
