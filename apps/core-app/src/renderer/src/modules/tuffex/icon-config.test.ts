// @vitest-environment jsdom
import { TX_ICON_CONFIG_KEY, TxIcon } from '@talex-touch/tuffex/icon'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import {
  createCoreAppIconConfig,
  encodeIconGlyphMaskUrl,
  resetCoreAppClassGlyphCacheForTesting,
  resolveCoreAppClassGlyph,
  setCompiledIconClassesForTesting
} from './icon-config'

const sendMock = vi.fn()
const useTransportMock = vi.fn(() => ({
  send: sendMock
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => useTransportMock()
}))

describe('renderer icon-config classGlyph runtime resolver', () => {
  afterEach(() => {
    vi.useRealTimers()
    sendMock.mockReset()
    useTransportMock.mockReset()
    useTransportMock.mockImplementation(() => ({ send: sendMock }))
    resetCoreAppClassGlyphCacheForTesting()
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('uses zero-IPC fast path when a global glyph rule already exists for the exact class', () => {
    const style = document.createElement('style')
    style.textContent =
      '.i-ri-home-line { --un-icon: url("data:image/svg+xml;utf8,%3Csvg/%3E"); display: inline-block; }'
    document.head.appendChild(style)

    expect(resolveCoreAppClassGlyph('i-ri-home-line')).toBeNull()
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('uses zero-IPC fast path from build-time compiled manifest even when file:// stylesheets throw SecurityError', () => {
    setCompiledIconClassesForTesting(['i-ri-home-line', 'i-ri-fire-line'])

    const fakeStyleSheet = {
      get cssRules(): CSSRuleList {
        throw new DOMException('Cannot access rules', 'SecurityError')
      }
    } as unknown as CSSStyleSheet
    const spy = vi.spyOn(document, 'styleSheets', 'get').mockReturnValue({
      length: 1,
      0: fakeStyleSheet,
      item: () => fakeStyleSheet
    } as unknown as StyleSheetList)

    try {
      expect(resolveCoreAppClassGlyph('i-ri-home-line')).toBeNull()
      expect(resolveCoreAppClassGlyph('i-ri-fire-line')).toBeNull()
      expect(sendMock).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('does not short-circuit on appearance-only, descendant, or unprefixed class mismatches', async () => {
    const style = document.createElement('style')
    style.textContent = [
      '.i-ri-home-line { --un-icon: url("data:image/svg+xml;utf8,%3Csvg/%3E"); }',
      '.i-ri-rocket-2-line { color: red; }',
      '.plugin-widget .i-ri-star-line { --un-icon: url("data:image/svg+xml;utf8,%3Csvg/%3E"); }'
    ].join('\n')
    document.head.appendChild(style)

    sendMock.mockResolvedValueOnce({
      glyphs: {
        'i-ri-home-line': { w: 24, h: 24, body: '<path d="M1 1"/>' },
        'i-ri-rocket-2-line': { w: 24, h: 24, body: '<path d="M2 2"/>' },
        'i-ri-star-line': { w: 24, h: 24, body: '<path d="M3 3"/>' }
      }
    })

    // In-flight returns null so any CSS-styled icon renders immediately without being blanked
    // by an empty <svg>, then reactively upgrades once the batched IPC resolves.
    expect(resolveCoreAppClassGlyph('ri-home-line')).toBeNull()
    expect(resolveCoreAppClassGlyph('i-ri-rocket-2-line')).toBeNull()
    expect(resolveCoreAppClassGlyph('i-ri-star-line')).toBeNull()

    await Promise.resolve()
    await nextTick()

    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(resolveCoreAppClassGlyph('ri-home-line')?.maskUrl).toContain('data:image/svg+xml;utf8,')
    expect(resolveCoreAppClassGlyph('i-ri-rocket-2-line')?.maskUrl).toContain(
      'data:image/svg+xml;utf8,'
    )
    expect(resolveCoreAppClassGlyph('i-ri-star-line')?.maskUrl).toContain(
      'data:image/svg+xml;utf8,'
    )
  })

  it('recovers already-mounted TxIcon instances after transient transport setup and send failures', async () => {
    vi.useFakeTimers()

    // Attempt 1: transport setup throws.
    useTransportMock.mockImplementationOnce(() => {
      throw new Error('transport not ready')
    })
    // Attempt 2: transport send rejects.
    sendMock.mockRejectedValueOnce(new Error('ipc disconnected'))
    // Attempt 3: transport recovers and resolves the glyph.
    sendMock.mockResolvedValueOnce({
      glyphs: {
        'i-ri-refresh-line': { w: 24, h: 24, body: '<path d="M4 4"/>' }
      }
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      render: () => h(TxIcon, { name: 'i-ri-refresh-line' })
    })
    app.provide(TX_ICON_CONFIG_KEY, createCoreAppIconConfig())
    app.mount(host)

    try {
      // Flush initial microtask batch (transport setup failure).
      await Promise.resolve()
      await nextTick()
      expect(host.querySelector('.tuff-icon__svg-mask')).toBeNull()

      // First scheduled retry (150ms): transport send rejects.
      await vi.advanceTimersByTimeAsync(150)
      await nextTick()
      expect(sendMock).toHaveBeenCalledTimes(1)
      expect(host.querySelector('.tuff-icon__svg-mask')).toBeNull()

      // Second scheduled retry (300ms): transport succeeds and mounted TxIcon updates reactively.
      await vi.advanceTimersByTimeAsync(300)
      await nextTick()
      expect(sendMock).toHaveBeenCalledTimes(2)
      const maskEl = host.querySelector('.tuff-icon__svg-mask') as HTMLElement | null
      expect(maskEl).not.toBeNull()
      expect(maskEl?.getAttribute('style') ?? '').toContain('data:image/svg+xml;utf8,')
    } finally {
      app.unmount()
    }
  })

  it('ignores non-iconify or compound class strings without triggering IPC', () => {
    expect(resolveCoreAppClassGlyph('custom-badge-icon')).toBeNull()
    expect(resolveCoreAppClassGlyph('i-ri-home-line text-sm')).toBeNull()
    expect(resolveCoreAppClassGlyph('')).toBeNull()
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('coalesces multiple unseen icons into one microtask-batched IPC and caches mask URLs', async () => {
    sendMock.mockResolvedValueOnce({
      glyphs: {
        'i-ri-rocket-2-line': {
          w: 24,
          h: 24,
          body: '<path fill="currentColor" d="M1 1h22v22H1z"/>'
        },
        'i-carbon-circle-filled': { w: 32, h: 32, body: '<circle cx="16" cy="16" r="10"/>' },
        'i-ri-unknown-xyz': null
      }
    })

    const p1 = resolveCoreAppClassGlyph('i-ri-rocket-2-line')
    const p2 = resolveCoreAppClassGlyph('i-carbon-circle-filled')
    const p3 = resolveCoreAppClassGlyph('i-ri-unknown-xyz')

    // In-flight returns null instead of an empty SVG path so existing CSS rules are never blanked.
    expect(p1).toBeNull()
    expect(p2).toBeNull()
    expect(p3).toBeNull()

    await Promise.resolve()
    await nextTick()

    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0]?.[1]).toEqual({
      classes: ['i-ri-rocket-2-line', 'i-carbon-circle-filled', 'i-ri-unknown-xyz']
    })

    const resolved1 = resolveCoreAppClassGlyph('i-ri-rocket-2-line')
    const resolved2 = resolveCoreAppClassGlyph('i-carbon-circle-filled')
    const resolved3 = resolveCoreAppClassGlyph('i-ri-unknown-xyz')

    expect(resolved1?.maskUrl).toContain('data:image/svg+xml;utf8,')
    expect(decodeURIComponent(resolved1?.maskUrl ?? '')).toContain('viewBox="0 0 24 24"')
    expect(decodeURIComponent(resolved2?.maskUrl ?? '')).toContain('viewBox="0 0 32 32"')
    expect(decodeURIComponent(resolved2?.maskUrl ?? '')).toContain('<circle')
    expect(resolved3).toBeNull()
    // Cached — zero additional IPC calls.
    expect(sendMock).toHaveBeenCalledTimes(1)
  })

  it('escapes single quotes when encoding SVG mask URLs', () => {
    const url = encodeIconGlyphMaskUrl({
      w: 24,
      h: 24,
      body: `<path d='M0 0h24v24H0z'/>`
    })
    expect(url).not.toContain("'")
    expect(url).toContain('%27')
  })
})
