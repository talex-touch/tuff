// @vitest-environment node
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TxStreamMarkdown } from '../components/ai-agent/stream-markdown'
import { TxMarkdownView } from '../components/TxMarkdownView'
import { isSafeSsrUrl, sanitizeHtmlForSsr } from '../utils/ssr-markdown-sanitize'

describe('txMarkdownView SSR fail-closed sanitization', () => {
  it('fails closed during SSR when sanitize is enabled instead of leaking non-script XSS vectors', () => {
    expect(typeof globalThis.window).toBe('undefined')

    const xssPayload = [
      '<img src=x onerror=alert(1)>',
      '<svg onload=alert(2)></svg>',
      '<iframe srcdoc="<script>alert(3)</script>"></iframe>',
      '<a href="javascript:alert(4)">click</a>',
    ].join('\n')

    const markup = renderToStaticMarkup(createElement(TxMarkdownView, { content: xssPayload }))
    expect(markup).toContain('<div class="markdown-body"></div>')
    expect(markup).not.toContain('onerror')
    expect(markup).not.toContain('onload')
    expect(markup).not.toContain('srcdoc')
    expect(markup).not.toContain('javascript:')
  })

  it('renders SSR-safe Markdown HTML for TxMarkdownView instead of blank output while stripping dangerous links & raw HTML', () => {
    expect(typeof globalThis.window).toBe('undefined')

    const content = [
      '# TuffEx SSR',
      '',
      'Supports **bold**, *italic*, `inline code`, [Docs](https://tuff.tagzxia.com), and [Trap](javascript:alert(1)).',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '- item one',
      '- item two',
    ].join('\n')

    const markup = renderToStaticMarkup(createElement(TxMarkdownView, { content }))
    expect(markup).toContain('<h1>TuffEx SSR</h1>')
    expect(markup).toContain('<strong>bold</strong>')
    expect(markup).toContain('<em>italic</em>')
    expect(markup).toContain('<code>inline code</code>')
    expect(markup).toContain('<a href="https://tuff.tagzxia.com">Docs</a>')
    expect(markup).toContain('<a>Trap</a>')
    expect(markup).toContain('<li>item one</li>')
    expect(markup).not.toContain('javascript:')
    expect(markup).not.toContain('onerror')
    expect(markup).not.toContain('<img')
  })

  it('renders SSR-safe Markdown HTML for TxStreamMarkdown without blank output or XSS leaks', () => {
    expect(typeof globalThis.window).toBe('undefined')

    const content = [
      '## Streaming Title',
      '',
      'Read [Guide](https://tuff.tagzxia.com/docs) or [Unsafe](javascript:alert(9)).',
      '',
      '<svg id="injected-xss" onload=alert(2)></svg>',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| Core | Ready |',
      '',
      '```ts',
      'export const answer = 42',
      '```',
    ].join('\n')

    const markup = renderToStaticMarkup(createElement(TxStreamMarkdown, { content, sanitize: true }))
    expect(markup).toContain('<h2>Streaming Title</h2>')
    expect(markup).toContain('href="https://tuff.tagzxia.com/docs"')
    expect(markup).toContain('rel="noopener noreferrer"')
    expect(markup).toContain('tx-stream-md__table-wrap')
    expect(markup).toContain('<td>Ready</td>')
    expect(markup).toContain('export const answer = 42')
    expect(markup).not.toContain('javascript:')
    expect(markup).not.toContain('onload')
    expect(markup).not.toContain('injected-xss')
  })

  it('sanitizes obfuscated URL schemes, event attributes, and executable elements in sanitizeHtmlForSsr', () => {
    expect(isSafeSsrUrl('https://tuff.tagzxia.com')).toBe(true)
    expect(isSafeSsrUrl('/docs/start')).toBe(true)
    expect(isSafeSsrUrl('#heading')).toBe(true)
    expect(isSafeSsrUrl('mailto:hi@example.com')).toBe(true)
    expect(isSafeSsrUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeSsrUrl('java&#x09;script:alert(1)')).toBe(false)
    expect(isSafeSsrUrl('&#106;avascript:alert(1)')).toBe(false)
    expect(isSafeSsrUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeSsrUrl('//evil.example/payload')).toBe(false)

    const dirty = [
      '<script>window.__pwn = 1</script>',
      '<style>body{display:none}</style>',
      '<iframe srcdoc="<script>alert(1)</script>">fallback</iframe>',
      '<p onclick="alert(1)" style="color:red">Hello <a href="java&#x09;script:alert(2)" target="_blank">link</a></p>',
      '<img src="https://tuff.tagzxia.com/logo.png" onerror="alert(3)" alt="Logo">',
      '<input type="text" value="nope"><input type="checkbox" checked>',
    ].join('')

    const clean = sanitizeHtmlForSsr(dirty)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('__pwn')
    expect(clean).not.toContain('<style')
    expect(clean).not.toContain('<iframe')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('style=')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('type="text"')
    expect(clean).toContain('<p>Hello <a target="_blank" rel="noopener noreferrer">link</a></p>')
    expect(clean).toContain('<img src="https://tuff.tagzxia.com/logo.png" alt="Logo">')
    expect(clean).toContain('<input type="checkbox" disabled="" checked="">')
  })
})
