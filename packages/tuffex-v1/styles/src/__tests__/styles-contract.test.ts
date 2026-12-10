import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildStyles } from '../../scripts/build-styles.mjs'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

describe('@talex-touch/tuffex-v1-styles static CSS contract', () => {
  const { combinedCss, chunks } = buildStyles(pkgRoot)

  it('wraps every module in @layer and never declares a utilities layer', () => {
    for (const [name, css] of Object.entries(chunks)) {
      expect(css, `${name}.css must use @layer`).toMatch(/@layer\s+(?:base|components)\.tuffex\s*\{/)
    }
    expect(combinedCss).not.toMatch(/@layer\s[^;]+\butilities\b/)
  })

  it('enforces zero bare hex/rgba literals, zero !important, zero scoped hashes, zero hardcoded z-index >= 100, and zero hover color transitions', () => {
    const withoutComments = combinedCss.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(withoutComments).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(withoutComments).not.toMatch(/\brgba?\s*\(/i)
    expect(withoutComments).not.toContain('!important')
    expect(withoutComments).not.toMatch(/\[data-v-|:deep\(/)
    expect(withoutComments).not.toMatch(/\bfont-weight:\s*(?:700|bold)\b/i)

    // No hardcoded numeric z-index >= 100 (must reference var(--tx-z-*))
    for (const match of withoutComments.matchAll(/\bz-index\s*:\s*(\d+)/g)) {
      expect(Number(match[1])).toBeLessThan(100)
    }

    // No color/background-color/border-color inside transition declarations (instant 0ms hover rule)
    for (const match of withoutComments.matchAll(/\btransition\s*:([^;]+);/g)) {
      expect(match[1]).not.toMatch(/\b(?:background-color|border-color|color|all)\b/i)
    }
  })
})
