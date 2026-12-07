import { describe, expect, it } from 'vitest'
import { parseSafeInlineTokens, parseSafeMarkdownBlocks } from './markdown-preview'

describe('Floating Notes safe Markdown AST parser', () => {
  it('parses headings, lists, code blocks, emphasis and safe https links without v-html', () => {
    const blocks = parseSafeMarkdownBlocks(
      [
        '# Note Title',
        '',
        'Hello **world** and `code` with [docs](https://tuff.tagzxia.com).',
        '- Bullet item',
        '> Quoted line',
        '```ts',
        'const x = 1',
        '```'
      ].join('\n')
    )

    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1 })
    expect(blocks[1]).toEqual({
      kind: 'paragraph',
      inlines: [
        { kind: 'text', text: 'Hello ' },
        { kind: 'strong', text: 'world' },
        { kind: 'text', text: ' and ' },
        { kind: 'code', text: 'code' },
        { kind: 'text', text: ' with ' },
        { kind: 'link', text: 'docs', href: 'https://tuff.tagzxia.com' },
        { kind: 'text', text: '.' }
      ]
    })
    expect(blocks[2]).toMatchObject({ kind: 'list-item', ordered: false })
    expect(blocks[3]).toMatchObject({ kind: 'blockquote' })
    expect(blocks[4]).toEqual({ kind: 'code-block', language: 'ts', code: 'const x = 1' })
  })

  it('neutralizes javascript: URLs, embedded-credential URLs, and raw HTML tags as harmless text tokens', () => {
    const tokens = parseSafeInlineTokens(
      '<img src=x onerror=alert(1)> [click](javascript:alert(1)) [cred](https://user:pass@example.com/secret)'
    )
    expect(tokens.some((token) => token.kind === 'link')).toBe(false)
    expect(tokens.map((token) => token.text).join('')).toContain('<img src=x onerror=alert(1)>')
    expect(tokens.map((token) => token.text).join('')).toContain('click')
    expect(tokens.map((token) => token.text).join('')).toContain('cred')
  })
})
