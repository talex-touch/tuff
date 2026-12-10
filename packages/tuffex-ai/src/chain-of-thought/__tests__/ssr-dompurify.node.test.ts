// @vitest-environment node
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import TxThinkingBody from '../src/TxThinkingBody.vue'

describe('SSR dompurify@3 fail-closed safety for TxThinkingBody (node environment)', () => {
  it('renders TxThinkingBody without crashing or leaking unsafe markup', async () => {
    expect(typeof globalThis.window).toBe('undefined')

    const payload = 'Hello **world** <img src=x onerror=alert(1)>'
    const thinkingHtml = await renderToString(createSSRApp({
      render: () => h(TxThinkingBody, { text: payload }),
    }))
    expect(thinkingHtml).not.toContain('onerror')
  })
})
