import { describe, expect, it } from 'vitest'
import { ColorPreviewAbility } from './abilities/color-ability'
import { extractColorLiteralsFromText, parseColorLiteral, rgbToOklch } from './color-engine'

function ctx(text: string, locale: 'en-US' | 'zh-CN' = 'en-US') {
  return {
    query: { text, inputs: [] },
    signal: new AbortController().signal,
    locale
  }
}

describe('color-engine', () => {
  it('parses #RGB, #RGBA, #RRGGBB, and #RRGGBBAA accurately', () => {
    const shortHex = parseColorLiteral('#09f')
    expect(shortHex?.formats.hex).toBe('#0099FF')
    expect(shortHex?.formats.rgb).toBe('rgb(0, 153, 255)')
    expect(shortHex?.formats.hsl).toBe('hsl(204, 100%, 50%)')

    const alphaHex = parseColorLiteral('#3b82f680')
    expect(alphaHex?.formats.hex).toBe('#3B82F680')
    expect(alphaHex?.rgb.alpha).toBeCloseTo(128 / 255, 3)
    expect(alphaHex?.formats.rgb).toContain('rgba(59, 130, 246,')
    expect(alphaHex?.formats.oklch).toContain('/ ')

    const shortAlpha = parseColorLiteral('#f0a8')
    expect(shortAlpha?.formats.hex).toBe('#FF00AA88')
  })

  it('parses legacy and CSS Color 4 rgb/rgba/hsl/hsla syntax', () => {
    const modernRgb = parseColorLiteral('rgb(255 128 0 / 50%)')
    expect(modernRgb?.rgb).toEqual({ r: 255, g: 128, b: 0, alpha: 0.5 })
    expect(modernRgb?.formats.hex).toBe('#FF800080')

    const hslLegacy = parseColorLiteral('hsl(210, 100%, 50%)')
    expect(hslLegacy?.formats.hex).toBe('#0080FF')

    const hslTurn = parseColorLiteral('hsl(0.5turn 100% 50% / 0.25)')
    expect(hslTurn?.rgb.r).toBe(0)
    expect(hslTurn?.rgb.g).toBe(255)
    expect(hslTurn?.rgb.b).toBe(255)
    expect(hslTurn?.rgb.alpha).toBe(0.25)
  })

  it('performs accurate bidirectional sRGB <-> OKLCH conversion', () => {
    const white = rgbToOklch({ r: 255, g: 255, b: 255, alpha: 1 })
    expect(white.l).toBeCloseTo(1, 3)
    expect(white.c).toBeCloseTo(0, 3)

    const black = rgbToOklch({ r: 0, g: 0, b: 0, alpha: 1 })
    expect(black.l).toBeCloseTo(0, 3)
    expect(black.c).toBeCloseTo(0, 3)

    const red = parseColorLiteral('#ff0000')
    expect(red?.oklch.l).toBeCloseTo(0.628, 2)
    expect(red?.oklch.c).toBeCloseTo(0.2577, 2)
    expect(red?.oklch.h).toBeCloseTo(29.23, 1)

    const roundtrip = parseColorLiteral(red!.formats.oklch)
    expect(roundtrip).not.toBeNull()
    expect(Math.abs(roundtrip!.rgb.r - 255)).toBeLessThanOrEqual(1)
    expect(Math.abs(roundtrip!.rgb.g - 0)).toBeLessThanOrEqual(1)
    expect(Math.abs(roundtrip!.rgb.b - 0)).toBeLessThanOrEqual(1)
  })

  it('detects out-of-sRGB-gamut OKLCH colors and chroma-maps cleanly into sRGB', () => {
    const p3Green = parseColorLiteral('oklch(0.85 0.3 145)')
    expect(p3Green).not.toBeNull()
    expect(p3Green?.inSrgbGamut).toBe(false)
    expect(p3Green?.gamut).not.toBe('srgb')
    expect(p3Green?.rgb.r).toBeGreaterThanOrEqual(0)
    expect(p3Green?.rgb.g).toBeGreaterThan(200)
    expect(p3Green?.rgb.b).toBeLessThanOrEqual(255)
  })

  it('computes WCAG 2.1 contrast ratios and readable foreground recommendations', () => {
    const darkNavy = parseColorLiteral('#0f172a')
    expect(darkNavy?.contrast.onWhite.ratio).toBeGreaterThan(15)
    expect(darkNavy?.contrast.onWhite.grade).toBe('AAA')
    expect(darkNavy?.recommendedForeground).toBe('#FFFFFF')

    const lightYellow = parseColorLiteral('#fef08a')
    expect(lightYellow?.contrast.onBlack.ratio).toBeGreaterThan(15)
    expect(lightYellow?.recommendedForeground).toBe('#111111')
  })

  it('extracts embedded hex, rgb, hsl, and oklch literals from text', () => {
    const tokens = extractColorLiteralsFromText(
      'background: #1e293b; accent: oklch(0.65 0.2 250 / 0.8); border: hsla(210, 80%, 55%, 0.5);'
    )
    expect(tokens.map((item) => item.sourceFormat)).toEqual(['hex', 'oklch', 'hsl'])
  })

  it('rejects malformed color strings', () => {
    expect(parseColorLiteral('#12')).toBeNull()
    expect(parseColorLiteral('rgb(300, 0, 0)')).toBeNull()
    expect(parseColorLiteral('hsl(120, 150%, 50%)')).toBeNull()
    expect(parseColorLiteral('oklch(1.5 0.2 120)')).toBeNull()
    expect(parseColorLiteral('not-a-color')).toBeNull()
  })
})

describe('ColorPreviewAbility', () => {
  it('handles oklch inputs and explicit target conversions', async () => {
    const ability = new ColorPreviewAbility()
    expect(ability.canHandle({ text: 'oklch(0.65 0.2 250)' })).toBe(true)
    expect(ability.canHandle({ text: '#3b82f6 to oklch' })).toBe(true)

    const result = await ability.execute(ctx('#3b82f6 to oklch'))
    expect(result?.abilityId).toBe('preview.color')
    expect(result?.payload.primaryValue).toMatch(/^oklch\(/)
    expect(result?.payload.meta?.colorPreview).toEqual(
      expect.objectContaining({
        hex: '#3B82F6',
        inSrgbGamut: true,
        formats: expect.arrayContaining([
          expect.objectContaining({ id: 'hex', value: '#3B82F6' }),
          expect.objectContaining({ id: 'oklch' })
        ])
      })
    )
  })
})
