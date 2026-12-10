// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { MarkdownRenderer } from '../src/markdown-render'

describe('SSR dompurify@3 fail-closed safety for MarkdownRenderer (node environment)', () => {
  it('fails closed in node environment when sanitize is enabled', () => {
    expect(typeof globalThis.window).toBe('undefined')

    const payload = 'Hello **world** <img src=x onerror=alert(1)>'
    const renderer = new MarkdownRenderer({
      math: false,
      emoji: false,
      highlight: false,
      callouts: false,
      sanitize: true,
    })
    const { segments } = renderer.segment(payload)
    expect(segments.length).toBeGreaterThan(0)
    expect(renderer.blockHtml(segments[0]!)).toBe('')
  })
})
