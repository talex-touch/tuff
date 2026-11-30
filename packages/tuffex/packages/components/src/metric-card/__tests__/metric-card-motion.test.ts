import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const SFC = resolve(dirname(fileURLToPath(import.meta.url)), '../src/TxMetricCard.vue')
const REDUCED = '@media (prefers-reduced-motion: reduce)'

interface Rule {
  selectors: string[]
  declarations: Map<string, string>
  media: string | null
}

function compileStyles(): string {
  const source = readFileSync(SFC, 'utf8')
  const blocks = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1] ?? '')
  expect(blocks.length).toBeGreaterThan(0)
  return blocks
    .map(block => sass.compileString(block, { url: pathToFileURL(SFC), syntax: 'scss' }).css)
    .join('\n')
}

function parseRules(css: string): Rule[] {
  const rules: Rule[] = []
  const atRules: string[] = []
  let prelude = ''
  let i = 0
  while (i < css.length) {
    const char = css[i++]!
    if (char === '{') {
      const head = prelude.trim()
      prelude = ''
      if (head.startsWith('@')) {
        atRules.push(head)
        continue
      }
      const end = css.indexOf('}', i)
      const declarations = new Map<string, string>()
      for (const part of css.slice(i, end).split(';')) {
        const colon = part.indexOf(':')
        if (colon > 0)
          declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim())
      }
      rules.push({ selectors: head.split(',').map(s => s.trim()), declarations, media: atRules.at(-1) ?? null })
      i = end + 1
    }
    else if (char === '}') {
      atRules.pop()
      prelude = ''
    }
    else {
      prelude += char
    }
  }
  return rules
}

function transitioned(rule: Rule): string[] {
  const shorthand = rule.declarations.get('transition')
  if (!shorthand || shorthand === 'none')
    return []
  return shorthand.split(',').map(item => item.trim().split(/\s+/)[0]!).filter(Boolean)
}

const css = compileStyles()
const rules = parseRules(css)
const reducedSelectors = new Set(
  rules
    .filter(rule => rule.media === REDUCED && rule.declarations.get('transition') === 'none')
    .flatMap(rule => rule.selectors),
)

describe('TxMetricCard compiled style contract', () => {
  it('never transitions colour, background, border, or box-shadow', () => {
    for (const rule of rules) {
      const forbidden = transitioned(rule).filter(prop =>
        /^(?:all|color|background(?:-color)?|border(?:-color)?|box-shadow|fill|stroke)$/.test(prop),
      )
      expect(forbidden, rule.selectors.join(', ')).toEqual([])
    }
  })

  it('guards every declared transition with a prefers-reduced-motion: reduce stop', () => {
    const transitioning = rules.filter(rule => rule.media !== REDUCED && transitioned(rule).length > 0)
    expect(transitioning.length).toBeGreaterThan(0)
    for (const rule of transitioning) {
      for (const selector of rule.selectors)
        expect(reducedSelectors.has(selector), `missing reduced-motion stop for ${selector}`).toBe(true)
    }
  })

  it('forbids bold / 700 weights and restricts letter-spacing to display numerals', () => {
    for (const rule of rules) {
      const weight = rule.declarations.get('font-weight') ?? ''
      expect(weight, rule.selectors.join(', ')).not.toMatch(/\b700\b|^bold$/)
      if (rule.declarations.has('letter-spacing')) {
        expect(rule.selectors.every(sel => sel.includes('__value')), rule.selectors.join(', ')).toBe(true)
      }
    }
  })
})
