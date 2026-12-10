// @vitest-environment node
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import TxMarkdownView from '../src/TxMarkdownView.vue'

describe('SSR dompurify@3 fail-closed safety for TxMarkdownView (node environment)', () => {
  it('renders TxMarkdownView without crashing or leaking unsafe markup', async () => {
    expect(typeof globalThis.window).toBe('undefined')

    const payload = 'Hello **world** <img src=x onerror=alert(1)>'
    const mdViewHtml = await renderToString(createSSRApp({
      render: () => h(TxMarkdownView, { content: payload, sanitize: true }),
    }))
    expect(mdViewHtml).not.toContain('onerror')
  })
})
