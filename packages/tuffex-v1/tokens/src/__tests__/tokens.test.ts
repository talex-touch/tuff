import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildTokens } from '../../scripts/build-tokens.mjs'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrastRatio(hexA: string, hexB: string): number {
  const la = luminance(hexA)
  const lb = luminance(hexB)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

describe('@talex-touch/tuffex-v1-tokens', () => {
  it('compiles W3C DTCG tokens to order-independent @layer CSS with native light-dark()', () => {
    const { tokenCount, tokensCss, tailwindCss } = buildTokens(pkgRoot)
    expect(tokenCount).toBeGreaterThanOrEqual(40)
    expect(tokensCss).toContain('@layer theme, base, components;')
    // Must NEVER declare `utilities` so Tailwind v4 / UnoCSS utilities always win regardless of import order
    expect(tokensCss).not.toMatch(/@layer\s[^;]+\butilities\b/)
    expect(tokensCss).toContain('light-dark(#0052cc, #60a5fa)')
    expect(tokensCss).toContain('superellipse(1.78)')
    expect(tokensCss).toContain('@media (forced-colors: active)')
    expect(tokensCss).toContain('[data-contrast="high"]')
    expect(tailwindCss).toContain('@theme')
    expect(tailwindCss).toContain('--color-tx-primary')
    // Must not carry legacy Element #409eff or --tx-bui-* tokens
    expect(tokensCss).not.toContain('#409eff')
    expect(tokensCss).not.toContain('--tx-bui-')
  })

  it('meets WCAG 2.1 AA (>= 4.5:1) contrast for all text and solid semantic tone pairs in both light and dark', () => {
    const dtcg = JSON.parse(readFileSync(resolve(pkgRoot, 'tokens.dtcg.json'), 'utf8'))
    const lightSurfaces = [
      dtcg.color.surface.solid.$value.light,
      dtcg.color.surface.recessed.$value.light,
      dtcg.color.surface.subtle.$value.light,
    ]
    const darkSurfaces = [
      dtcg.color.surface.solid.$value.dark,
      dtcg.color.surface.recessed.$value.dark,
      dtcg.color.surface.subtle.$value.dark,
    ]

    for (const inkKey of ['primary', 'regular', 'secondary'] as const) {
      const pair = dtcg.color.text[inkKey].$value
      for (const bg of lightSurfaces)
        expect(contrastRatio(pair.light, bg), `light text.${inkKey} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      for (const bg of darkSurfaces)
        expect(contrastRatio(pair.dark, bg), `dark text.${inkKey} on ${bg}`).toBeGreaterThanOrEqual(4.5)
    }

    const tonePairs = [
      ['primary', 'onPrimary'],
      ['success', 'onSuccess'],
      ['warning', 'onWarning'],
      ['danger', 'onDanger'],
      ['info', 'onInfo'],
    ] as const

    for (const [fillKey, inkKey] of tonePairs) {
      const fill = dtcg.color.tone[fillKey].$value
      const ink = dtcg.color.tone[inkKey].$value
      expect(contrastRatio(fill.light, ink.light), `light ${fillKey}/${inkKey}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(fill.dark, ink.dark), `dark ${fillKey}/${inkKey}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
