import { describe, expect, it } from 'vitest'
import { detectClipboardColorsFromText, detectClipboardItemColor } from './clipboard-color-detector'

describe('clipboard-color-detector', () => {
  it('detects standalone hex, rgb, hsl, and oklch clipboard text literals', () => {
    const oklch = detectClipboardColorsFromText('oklch(0.6231 0.188 259.81)')
    expect(oklch).not.toBeNull()
    expect(oklch?.isStandaloneColor).toBe(true)
    expect(oklch?.primary.hex).toBe('#3B82F6')
    expect(oklch?.primary.formats.map((f) => f.id)).toEqual(['hex', 'rgb', 'hsl', 'oklch'])
    expect(oklch?.metaPatch.color).toBe('#3B82F6')

    const hsla = detectClipboardColorsFromText('hsla(210, 100%, 50%, 0.5)')
    expect(hsla?.isStandaloneColor).toBe(true)
    expect(hsla?.primary.hex).toBe('#0080FF80')
    expect(hsla?.primary.alpha).toBe(0.5)
  })

  it('extracts multiple embedded color tokens from CSS snippets', () => {
    const css = 'border: 1px solid #09f; color: rgba(15, 23, 42, 0.9); fill: oklch(0.72 0.19 145);'
    const detected = detectClipboardColorsFromText(css)
    expect(detected?.isStandaloneColor).toBe(false)
    expect(detected?.tokens).toHaveLength(3)
    expect(detected?.metaPatch.palette).toHaveLength(3)
    expect(detected?.tokens.map((token) => token.sourceFormat)).toEqual(['hex', 'rgb', 'oklch'])
  })

  it('skips non-text items, retention-protected secrets, and oversized payloads', () => {
    expect(detectClipboardItemColor({ type: 'image', content: '#ff0000' })).toBeNull()
    expect(
      detectClipboardItemColor({
        type: 'text',
        content: '#ff0000',
        retentionProtected: true
      })
    ).toBeNull()
    expect(detectClipboardColorsFromText('#ff0000 ' + 'x'.repeat(20_000))).toBeNull()
  })
})
