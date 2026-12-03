import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resetMermaidRendererForTest,
  sanitizeMermaidSvg,
} from './mermaid-renderer'

afterEach(() => {
  resetMermaidRendererForTest()
  vi.restoreAllMocks()
})

describe('mermaid-renderer security hardening', () => {
  it('strips active tags, inline event handlers, dangerous hrefs, and unsafe styles from SVG', () => {
    const malicious = [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
      '<script>alert("xss")</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<a href="javascript:alert(2)" xlink:href="javascript:alert(3)" onclick="alert(4)">',
      '<rect width="10" height="10" style="fill:red;background:url(javascript:alert(5))" />',
      '</a>',
      '<g><text x="10" y="20">Safe Node</text></g>',
      '</svg>',
    ].join('')

    const sanitized = sanitizeMermaidSvg(malicious)
    expect(sanitized).toContain('<svg')
    expect(sanitized).toContain('Safe Node')
    expect(sanitized).not.toMatch(/<script/i)
    expect(sanitized).not.toMatch(/<iframe/i)
    expect(sanitized).not.toMatch(/onload\s*=/i)
    expect(sanitized).not.toMatch(/onclick\s*=/i)
    expect(sanitized).not.toMatch(/javascript:/i)
    expect(sanitized).not.toMatch(/url\s*\(/i)
  })

  it('rejects non-SVG root payloads', () => {
    expect(sanitizeMermaidSvg('<div onclick="alert(1)">not svg</div>')).toBe('')
    expect(sanitizeMermaidSvg('<script>alert(1)</script>')).toBe('')
    expect(sanitizeMermaidSvg('')).toBe('')
  })

  it('uses global DOMPurify when available before structural SVG sanitization', () => {
    const sanitizeSpy = vi.fn((input: string) => input.replace(/<script[\s\S]*?<\/script>/gi, ''))
    const original = (globalThis as Record<string, unknown>).DOMPurify
    ;(globalThis as Record<string, unknown>).DOMPurify = { sanitize: sanitizeSpy }
    try {
      const out = sanitizeMermaidSvg('<svg><script>alert(1)</script><g onclick="x()"><text>OK</text></g></svg>')
      expect(sanitizeSpy).toHaveBeenCalledTimes(1)
      expect(out).toContain('OK')
      expect(out).not.toContain('<script')
      expect(out).not.toContain('onclick')
    }
    finally {
      if (original === undefined)
        delete (globalThis as Record<string, unknown>).DOMPurify
      else
        ;(globalThis as Record<string, unknown>).DOMPurify = original
    }
  })

  it('initializes mermaid with securityLevel: strict in source contract', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const source = readFileSync(resolve(__dirname, 'mermaid-renderer.ts'), 'utf8')
    expect(source).toContain(`securityLevel: 'strict'`)
    expect(source).not.toContain(`securityLevel: 'loose'`)
  })
})
