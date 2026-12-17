// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import {
  encodeIconGlyphMaskUrl,
  resetCoreAppClassGlyphCacheForTesting,
  resolveCoreAppClassGlyph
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
    sendMock.mockReset()
    useTransportMock.mockReset()
    useTransportMock.mockImplementation(() => ({ send: sendMock }))
    resetCoreAppClassGlyphCacheForTesting()
    document.head.innerHTML = ''
  })

  it('uses zero-IPC fast path when a global glyph rule already exists for the exact class', () => {
    const style = document.createElement('style')
    style.textContent =
      '.i-ri-home-line { --un-icon: url("data:image/svg+xml;utf8,%3Csvg/%3E"); display: inline-block; }'
    document.head.appendChild(style)

    expect(resolveCoreAppClassGlyph('i-ri-home-line')).toBeNull()
    expect(sendMock).not.toHaveBeenCalled()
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

    // Unprefixed `ri-home-line` cannot rely on `.i-ri-home-line` CSS fallback.
    expect(resolveCoreAppClassGlyph('ri-home-line')).toEqual({ d: '' })
    // Appearance-only rule does not define a glyph.
    expect(resolveCoreAppClassGlyph('i-ri-rocket-2-line')).toEqual({ d: '' })
    // Descendant/scoped rule does not define a global glyph.
    expect(resolveCoreAppClassGlyph('i-ri-star-line')).toEqual({ d: '' })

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

  it('keeps transient transport failures retryable up to bounded retries', async () => {
    useTransportMock.mockImplementationOnce(() => {
      throw new Error('transport not ready')
    })

    expect(resolveCoreAppClassGlyph('i-ri-refresh-line')).toEqual({ d: '' })
    await Promise.resolve()
    await nextTick()

    // Second attempt: send rejects transiently.
    sendMock.mockRejectedValueOnce(new Error('ipc disconnected'))
    expect(resolveCoreAppClassGlyph('i-ri-refresh-line')).toEqual({ d: '' })
    await Promise.resolve()
    await nextTick()
    expect(sendMock).toHaveBeenCalledTimes(1)

    // Third attempt: transport recovered and resolves the glyph.
    sendMock.mockResolvedValueOnce({
      glyphs: {
        'i-ri-refresh-line': { w: 24, h: 24, body: '<path d="M4 4"/>' }
      }
    })
    expect(resolveCoreAppClassGlyph('i-ri-refresh-line')).toEqual({ d: '' })
    await Promise.resolve()
    await nextTick()

    expect(sendMock).toHaveBeenCalledTimes(2)
    expect(resolveCoreAppClassGlyph('i-ri-refresh-line')?.maskUrl).toContain(
      'data:image/svg+xml;utf8,'
    )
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

    // Pending empty path avoids a blank square flash while IPC is in-flight.
    expect(p1).toEqual({ d: '' })
    expect(p2).toEqual({ d: '' })
    expect(p3).toEqual({ d: '' })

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
