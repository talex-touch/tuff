// @vitest-environment node
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import TxStreamMarkdown from '../src/TxStreamMarkdown.vue'

describe('SSR dompurify@3 fail-closed safety (node environment)', () => {
  it('renders TxStreamMarkdown without crashing or poisoning cache', async () => {
    expect(typeof globalThis.window).toBe('undefined')

    const payload = 'Hello **world** <img src=x onerror=alert(1)>'

    // Render TxStreamMarkdown twice across microtasks to confirm no cachedSanitizer poisoning.
    const streamHtml1 = await renderToString(createSSRApp({
      render: () => h(TxStreamMarkdown, { content: payload, sanitize: true }),
    }))
    await Promise.resolve()
    await Promise.resolve()
    const streamHtml2 = await renderToString(createSSRApp({
      render: () => h(TxStreamMarkdown, { content: payload, sanitize: true }),
    }))
    expect(streamHtml1).not.toContain('onerror')
    expect(streamHtml2).not.toContain('onerror')
  })
})
