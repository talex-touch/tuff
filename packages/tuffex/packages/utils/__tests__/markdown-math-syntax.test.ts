import { Marked } from 'marked'
import { describe, expect, it } from 'vitest'
import {
  KATEX_018_BASE_CLASS,
  MAX_TEX_LENGTH,
  createMathExtension,
  hasKatex018Stylesheet,
  looksLikeInlineMath,
  type KatexStylesheetProbeDocument,
  type KatexStylesheetProbeElement,
} from '../markdown-math-syntax'

interface StubElement extends KatexStylesheetProbeElement {
  children: StubElement[]
  removed: boolean
}

function createStubDocument(): {
  doc: KatexStylesheetProbeDocument
  bodyChildren: StubElement[]
  created: StubElement[]
} {
  const bodyChildren: StubElement[] = []
  const created: StubElement[] = []

  const doc: KatexStylesheetProbeDocument = {
    body: {
      appendChild(child) {
        bodyChildren.push(child as StubElement)
        return child
      },
    },
    createElement() {
      const element: StubElement = {
        className: '',
        style: { cssText: '' },
        children: [],
        removed: false,
        appendChild(child) {
          element.children.push(child as StubElement)
          return child
        },
        remove() {
          element.removed = true
          const idx = bodyChildren.indexOf(element)
          if (idx >= 0)
            bodyChildren.splice(idx, 1)
        },
      }
      created.push(element)
      return element
    },
  }

  return { doc, bodyChildren, created }
}

describe('markdown-math-syntax', () => {
  it('accepts valid inline math and rejects prose/currency false positives', () => {
    expect(looksLikeInlineMath('x^2')).toBe(true)
    expect(looksLikeInlineMath('\\frac{a}{b}')).toBe(true)
    expect(looksLikeInlineMath('')).toBe(false)
    expect(looksLikeInlineMath(' x ')).toBe(false)
    expect(looksLikeInlineMath('x\ny')).toBe(false)
    expect(looksLikeInlineMath('42')).toBe(false)
    expect(looksLikeInlineMath('12.50')).toBe(false)
    expect(looksLikeInlineMath('x'.repeat(MAX_TEX_LENGTH + 1))).toBe(false)
  })

  it('parses block and inline math while preserving prose between prices', () => {
    const marked = new Marked({ gfm: true, breaks: true }).use(
      createMathExtension((token, displayMode) =>
        displayMode ? `<block>${token.text}</block>` : `<inline>${token.text}</inline>`,
      ),
    )

    expect(marked.parse('Energy is $E=mc^2$.')).toContain('<inline>E=mc^2</inline>')
    expect(marked.parse('$$\n\\sum_{i=1}^n i\n$$')).toContain('<block>\\sum_{i=1}^n i</block>')

    const currency = marked.parse('Costs $5 to $9 per seat') as string
    expect(currency).toContain('Costs $5 to $9 per seat')
    expect(currency).not.toContain('<inline>')
  })

  it('rejects oversized block math spans above MAX_TEX_LENGTH', () => {
    const marked = new Marked().use(
      createMathExtension((token, displayMode) =>
        displayMode ? `<block>${token.text}</block>` : `<inline>${token.text}</inline>`,
      ),
    )

    const oversized = `$$\n${'x'.repeat(MAX_TEX_LENGTH + 1)}\n$$`
    expect(marked.parse(oversized)).not.toContain('<block>')
  })
})

describe('hasKatex018Stylesheet', () => {
  it('returns false in SSR or when document/body/getComputedStyle is unavailable', () => {
    expect(hasKatex018Stylesheet(undefined, undefined)).toBe(false)
    expect(
      hasKatex018Stylesheet(
        { body: null, createElement: () => { throw new Error('should not run') } },
        () => ({ fontFamily: 'KaTeX_Main', display: 'inline-block' }),
      ),
    ).toBe(false)
  })

  it('rejects legacy KaTeX 0.16 stylesheets lacking .katex-base display: inline-block', () => {
    const { doc, bodyChildren, created } = createStubDocument()

    const result = hasKatex018Stylesheet(doc, (el) => {
      if (el.className === 'katex')
        return { fontFamily: 'KaTeX_Main, serif', display: 'inline' }
      if (el.className === KATEX_018_BASE_CLASS)
        return { fontFamily: 'KaTeX_Main, serif', display: 'inline' }
      return { fontFamily: 'sans-serif', display: 'inline' }
    })

    expect(result).toBe(false)
    expect(bodyChildren).toHaveLength(0)
    expect(created[0]?.removed).toBe(true)
  })

  it('returns true only when both KaTeX fontFamily and KaTeX 0.18 .katex-base inline-block rule are active', () => {
    const { doc, bodyChildren, created } = createStubDocument()

    const result = hasKatex018Stylesheet(doc, (el) => {
      if (el.className === 'katex')
        return { fontFamily: 'normal 1.21em KaTeX_Main, Times New Roman, serif', display: 'inline' }
      if (el.className === KATEX_018_BASE_CLASS)
        return { fontFamily: 'KaTeX_Main', display: 'inline-block' }
      return { fontFamily: 'sans-serif', display: 'inline' }
    })

    expect(result).toBe(true)
    expect(bodyChildren).toHaveLength(0)
    expect(created[0]?.removed).toBe(true)
  })

  it('always removes the DOM probe element even if getComputedStyle throws', () => {
    const { doc, bodyChildren, created } = createStubDocument()

    expect(() =>
      hasKatex018Stylesheet(doc, () => {
        throw new Error('computed style failure')
      }),
    ).toThrow('computed style failure')

    expect(bodyChildren).toHaveLength(0)
    expect(created[0]?.removed).toBe(true)
  })
})
