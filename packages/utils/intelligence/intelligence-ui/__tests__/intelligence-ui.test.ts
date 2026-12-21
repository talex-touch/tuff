import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import * as utilsRoot from '../../../index'
import { SANDBOX_UI_RESULT_PREFIX as AGENT_TOOLS_PREFIX } from '../../../transport/sdk/domains/agent-tools'
import {
  assembleStandaloneSandboxHtml,
  createHeightOscillationGuard,
  escapeScriptClose,
  escapeStyleClose,
  formatSandboxUiEnvelope,
  isAllowedExternalUrl,
  neutralizeViewportHeightCss,
  parsePartialSandboxUiArgs,
  parseSandboxUiEnvelope,
  processPartialHtml,
  SANDBOX_UI_BRIDGE_CHANNEL,
  SANDBOX_UI_DEFAULT_HEIGHT,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MAX_JS_EXPRESSIONS,
  SANDBOX_UI_MAX_PLACEHOLDERS,
  SANDBOX_UI_MAX_PROMPT_CHARS,
  SANDBOX_UI_MAX_SOURCE_CHARS,
  SANDBOX_UI_MIN_HEIGHT,
  SANDBOX_UI_RESULT_PREFIX,
  validateGuestBridgeMessage,
  validateSandboxUiSpec,
} from '../index'
import type { SandboxUiSpec } from '../index'

describe('TuffIntelligenceUI protocol constants & exports', () => {
  it('exposes the exact frozen constants and re-exports cleanly', () => {
    expect(SANDBOX_UI_RESULT_PREFIX).toBe('tuff:sandbox-ui:')
    expect(AGENT_TOOLS_PREFIX).toBe(SANDBOX_UI_RESULT_PREFIX)
    expect(utilsRoot.SANDBOX_UI_RESULT_PREFIX).toBe(SANDBOX_UI_RESULT_PREFIX)
    expect(SANDBOX_UI_MAX_SOURCE_CHARS).toBe(512 * 1024)
    expect(SANDBOX_UI_DEFAULT_HEIGHT).toBe(240)
    expect(SANDBOX_UI_MIN_HEIGHT).toBe(80)
    expect(SANDBOX_UI_MAX_INLINE_HEIGHT).toBe(760)
    expect(SANDBOX_UI_MAX_EXPANDED_HEIGHT).toBe(20000)
    expect(SANDBOX_UI_MAX_PROMPT_CHARS).toBe(4000)
    expect(SANDBOX_UI_MAX_PLACEHOLDERS).toBe(8)
    expect(SANDBOX_UI_MAX_JS_EXPRESSIONS).toBe(32)
    expect(SANDBOX_UI_BRIDGE_CHANNEL).toBe('tuff-intelligence-ui')
  })
})

describe('parsePartialSandboxUiArgs', () => {
  it('returns safe defaults for empty, whitespace, or malformed inputs', () => {
    for (const bad of ['', '   ', '{', '{"', 'not-json', '[]']) {
      const state = parsePartialSandboxUiArgs(bad)
      expect(state.initialHeight).toBe(SANDBOX_UI_DEFAULT_HEIGHT)
      expect(state.placeholderMessages).toEqual([])
      expect(state.css).toBe('')
      expect(state.cssComplete).toBe(false)
      expect(state.html).toBe('')
      expect(state.previewHtml).toBe('')
      expect(state.htmlComplete).toBe(false)
      expect(state.jsFunctions).toBe('')
      expect(state.jsFunctionsComplete).toBe(false)
      expect(state.jsExpressions).toEqual([])
      expect(state.jsExpressionsComplete).toBe(false)
      expect(state.mode).toBe('inline')
      expect(state.generating).toBe(true)
      expect(state.hasPreview).toBe(false)
    }
  })

  it('parses progressively at every single character boundary without throwing', () => {
    const full = JSON.stringify({
      title: 'Pendulum Lab',
      initialHeight: 420,
      placeholderMessages: ['Setting up canvas', 'Wiring physics'],
      css: '.stage { display: grid; gap: 12px; }',
      html: '<div class="stage"><canvas id="sim"></canvas><button onclick="reset()">Reset</button></div>',
      jsFunctions: 'function reset() { console.log("reset"); }',
      jsExpressions: ['reset()'],
      mode: 'canvas',
    })

    let sawPreviewBeforeComplete = false
    for (let i = 0; i <= full.length; i++) {
      const slice = full.slice(0, i)
      const state = parsePartialSandboxUiArgs(slice, { generating: i < full.length })
      if (state.hasPreview && !state.htmlComplete) {
        sawPreviewBeforeComplete = true
        expect(state.cssComplete).toBe(true)
        expect(state.previewHtml.trim().length).toBeGreaterThan(0)
      }
      if (!state.cssComplete) {
        expect(state.hasPreview).toBe(false)
      }
    }
    expect(sawPreviewBeforeComplete).toBe(true)

    const finalState = parsePartialSandboxUiArgs(full, { generating: false })
    expect(finalState.title).toBe('Pendulum Lab')
    expect(finalState.initialHeight).toBe(420)
    expect(finalState.placeholderMessages).toEqual(['Setting up canvas', 'Wiring physics'])
    expect(finalState.css).toBe('.stage { display: grid; gap: 12px; }')
    expect(finalState.cssComplete).toBe(true)
    expect(finalState.htmlComplete).toBe(true)
    expect(finalState.jsFunctions).toBe('function reset() { console.log("reset"); }')
    expect(finalState.jsFunctionsComplete).toBe(true)
    expect(finalState.jsExpressions).toEqual(['reset()'])
    expect(finalState.jsExpressionsComplete).toBe(true)
    expect(finalState.mode).toBe('canvas')
    expect(finalState.generating).toBe(false)
    expect(finalState.hasPreview).toBe(true)
  })

  it('prevents partial number flicker while generating and clamps out-of-range heights', () => {
    const partialNum = parsePartialSandboxUiArgs('{"initialHeight": 3', { generating: true })
    expect(partialNum.initialHeight).toBe(SANDBOX_UI_DEFAULT_HEIGHT)

    const low = parsePartialSandboxUiArgs('{"initialHeight": 12,')
    expect(low.initialHeight).toBe(SANDBOX_UI_MIN_HEIGHT)

    const high = parsePartialSandboxUiArgs('{"initialHeight": 9999,')
    expect(high.initialHeight).toBe(SANDBOX_UI_MAX_INLINE_HEIGHT)
  })

  it('handles mid-string escapes, unicode escapes, and surrogate pairs cleanly', () => {
    expect(parsePartialSandboxUiArgs('{"css":"","html":"<p>Line 1\\').html).toBe('<p>Line 1')
    expect(parsePartialSandboxUiArgs('{"css":"","html":"<p>Line 1\\nLine 2').html).toBe('<p>Line 1\nLine 2')
    expect(parsePartialSandboxUiArgs('{"css":"","html":"<p>\\u00').html).toBe('<p>')
    expect(parsePartialSandboxUiArgs('{"css":"","html":"<p>\\u003').html).toBe('<p>')

    const decoded = parsePartialSandboxUiArgs(
      '{"css":"","html":"\\u003cp\\u003e\\uD83D\\uDE80 \\"Quoted\\"\\u003c/p\\u003e"}',
      { generating: false },
    )
    expect(decoded.html).toBe('<p>🚀 "Quoted"</p>')
    expect(decoded.htmlComplete).toBe(true)
    expect(decoded.hasPreview).toBe(true)
  })

  it('handles mid-array truncation and enforces array caps', () => {
    const midPlaceholders = parsePartialSandboxUiArgs(
      '{"placeholderMessages":["First step","Second st',
    )
    expect(midPlaceholders.placeholderMessages).toEqual(['First step'])

    const midExprs = parsePartialSandboxUiArgs(
      '{"css":"","html":"<div></div>","jsExpressions":["init()","step(',
    )
    expect(midExprs.jsExpressions).toEqual(['init()'])
    expect(midExprs.jsExpressionsComplete).toBe(false)

    const manyPlaceholders = Array.from({ length: 12 }, (_, idx) => `Step ${idx}`)
    const manyExprs = Array.from({ length: 40 }, (_, idx) => `run(${idx})`)
    const capped = parsePartialSandboxUiArgs(
      JSON.stringify({
        placeholderMessages: manyPlaceholders,
        css: '',
        html: '<div>ok</div>',
        jsExpressions: manyExprs,
      }),
      { generating: false },
    )
    expect(capped.placeholderMessages).toHaveLength(SANDBOX_UI_MAX_PLACEHOLDERS)
    expect(capped.jsExpressions).toHaveLength(SANDBOX_UI_MAX_JS_EXPRESSIONS)
    expect(capped.jsExpressionsComplete).toBe(true)
  })

  it('handles LLM key reordering (html before css) without FOUC and omitted optional keys', () => {
    const htmlFirstStreaming = parsePartialSandboxUiArgs(
      '{"html":"<div class=\\"card\\">Hello',
      { generating: true },
    )
    expect(htmlFirstStreaming.html).toBe('<div class="card">Hello')
    expect(htmlFirstStreaming.previewHtml).toBe('<div class="card">Hello</div>')
    expect(htmlFirstStreaming.cssComplete).toBe(false)
    expect(htmlFirstStreaming.hasPreview).toBe(false)

    const htmlFirstWithCss = parsePartialSandboxUiArgs(
      '{"html":"<div class=\\"card\\">Hello</div>","css":".card{padding:8px}"}',
      { generating: false },
    )
    expect(htmlFirstWithCss.cssComplete).toBe(true)
    expect(htmlFirstWithCss.hasPreview).toBe(true)

    const omittedCssComplete = parsePartialSandboxUiArgs(
      '{"html":"<p>Standalone</p>"}',
      { generating: false },
    )
    expect(omittedCssComplete.cssComplete).toBe(true)
    expect(omittedCssComplete.jsFunctionsComplete).toBe(true)
    expect(omittedCssComplete.jsExpressionsComplete).toBe(true)
    expect(omittedCssComplete.hasPreview).toBe(true)
  })

  it('skips unknown keys with nested objects/arrays and handles null optional fields', () => {
    const raw = JSON.stringify({
      description: 'Interactive demo',
      extraMeta: { nested: [1, true, false, null, { deep: 'ok' }] },
      css: null,
      html: '<section>Ready</section>',
      jsFunctions: null,
      jsExpressions: null,
    })
    const state = parsePartialSandboxUiArgs(raw, { generating: false })
    expect(state.cssComplete).toBe(true)
    expect(state.htmlComplete).toBe(true)
    expect(state.jsFunctionsComplete).toBe(true)
    expect(state.jsExpressionsComplete).toBe(true)
    expect(state.hasPreview).toBe(true)
  })
})

describe('processPartialHtml', () => {
  it('strips complete and incomplete style/script/head tags and extracts body content', () => {
    const raw = '<!DOCTYPE html><html><head><style>.x{}</style><script>alert(1)</script></head><body><main><p>Safe</p><script>evil('
    expect(processPartialHtml(raw)).toBe('<main><p>Safe</p></main>')
  })

  it('strips incomplete trailing tags, comments, and HTML entities', () => {
    expect(processPartialHtml('<div>Hello &amp')).toBe('<div>Hello </div>')
    expect(processPartialHtml('<div>Hello &#x1F')).toBe('<div>Hello </div>')
    expect(processPartialHtml('<div>Hello &amp; world</div>')).toBe('<div>Hello &amp; world</div>')
    expect(processPartialHtml('<div>Text <!-- unfinished')).toBe('<div>Text </div>')
    expect(processPartialHtml('<div><span>ok</span><button class="pri')).toBe('<div><span>ok</span></div>')
  })

  it('auto-closes non-void tags in LIFO order while ignoring void and self-closing tags', () => {
    const raw = '<div title="a > b"><img src="x.png"><br><svg><g><rect width="10" /><circle cx="5"'
    expect(processPartialHtml(raw)).toBe(
      '<div title="a > b"><img src="x.png"><br><svg><g><rect width="10" /></g></svg></div>',
    )
  })

  it('caps tag auto-closing depth to guard against pathological nesting', () => {
    const deep = '<div>'.repeat(100)
    const closed = processPartialHtml(deep)
    const closingMatches = closed.match(/<\/div>/g) ?? []
    expect(closingMatches).toHaveLength(64)
  })
})

describe('CSS/JS escaping and viewport-height CSS neutralization', () => {
  it('escapes </style case-insensitively and </script + <!-- in JS', () => {
    expect(escapeStyleClose('.a { content: "</STYLE></style>"; }')).toBe(
      '.a { content: "<\\/style><\\/style>"; }',
    )
    expect(escapeScriptClose('const x = "</SCRIPT><!-- comment";')).toBe(
      'const x = "<\\/script>\\u003c!-- comment";',
    )
  })

  it('neutralizes vh/dvh/svh/lvh units and html/body height: 100% without touching descendant or line-height rules', () => {
    const css = [
      'html, body { height: 100%; min-height: 100%; line-height: 100%; margin: 0; }',
      '.hero { height: 100vh; min-height: 100dvh !important; max-height: 100svh; }',
      '.split { height: calc(100lvh - 40px); padding-top: 10vh; }',
      'body .chart { height: 100%; }',
      '.card-body { height: 100%; }',
    ].join('\n')

    const { css: safeCss, warnings } = neutralizeViewportHeightCss(css)
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    expect(safeCss).toContain('html, body { height: auto; min-height: auto; line-height: 100%; margin: 0; }')
    expect(safeCss).toContain('.hero { height: auto; min-height: auto !important; max-height: none; }')
    expect(safeCss).toContain('.split { height: calc(600px - 40px); padding-top: 60px; }')
    expect(safeCss).toContain('body .chart { height: 100%; }')
    expect(safeCss).toContain('.card-body { height: 100%; }')
  })
})

describe('validateSandboxUiSpec and envelopes', () => {
  it('validates a complete spec, clamps initialHeight, and neutralizes viewport CSS', () => {
    const res = validateSandboxUiSpec({
      title: '  Solar Simulator  ',
      initialHeight: 1500,
      placeholderMessages: ['Loading'],
      css: 'body { height: 100%; } .stage { min-height: 100vh; }',
      html: '<div class="stage">Ready</div>',
      jsFunctions: 'function tick() {}',
      jsExpressions: ['tick()'],
      mode: 'inline',
      description: 'Orbital mechanics widget',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.spec.title).toBe('Solar Simulator')
    expect(res.spec.initialHeight).toBe(SANDBOX_UI_MAX_INLINE_HEIGHT)
    expect(res.spec.css).not.toContain('100vh')
    expect(res.spec.css).not.toContain('height: 100%')
    expect(res.warnings.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects invalid payloads, oversized source, and excess array items', () => {
    expect(validateSandboxUiSpec(null).ok).toBe(false)
    expect(validateSandboxUiSpec({ html: '   ' }).ok).toBe(false)
    expect(validateSandboxUiSpec({ html: '<p>ok</p>', mode: 'popup' }).ok).toBe(false)
    expect(validateSandboxUiSpec({ html: '<p>ok</p>', initialHeight: Number.NaN }).ok).toBe(false)
    expect(validateSandboxUiSpec({ html: '<p>ok</p>', css: 123 }).ok).toBe(false)
    expect(
      validateSandboxUiSpec({
        html: '<p>ok</p>',
        placeholderMessages: Array.from({ length: SANDBOX_UI_MAX_PLACEHOLDERS + 1 }, () => 'x'),
      }).ok,
    ).toBe(false)
    expect(
      validateSandboxUiSpec({
        html: '<p>ok</p>',
        jsExpressions: Array.from({ length: SANDBOX_UI_MAX_JS_EXPRESSIONS + 1 }, () => 'x()'),
      }).ok,
    ).toBe(false)
    expect(
      validateSandboxUiSpec({
        html: 'a'.repeat(SANDBOX_UI_MAX_SOURCE_CHARS + 1),
      }).ok,
    ).toBe(false)
  })

  it('round-trips valid envelopes and rejects corrupted ones', () => {
    const spec: SandboxUiSpec = {
      title: 'Demo',
      html: '<div>Hi</div>',
      mode: 'inline',
    }
    const envelope = formatSandboxUiEnvelope(spec)
    expect(envelope.startsWith(SANDBOX_UI_RESULT_PREFIX)).toBe(true)
    expect(parseSandboxUiEnvelope(envelope)).toEqual(spec)
    expect(parseSandboxUiEnvelope('tuff:widget:{}')).toBeNull()
    expect(parseSandboxUiEnvelope(`${SANDBOX_UI_RESULT_PREFIX}{broken`)).toBeNull()
    expect(parseSandboxUiEnvelope(`${SANDBOX_UI_RESULT_PREFIX}{}`)).toBeNull()
  })
})

describe('isAllowedExternalUrl and validateGuestBridgeMessage', () => {
  it('strictly allows http/https URLs and rejects dangerous schemes', () => {
    expect(isAllowedExternalUrl('https://example.com/docs?q=1#top')).toBe(true)
    expect(isAllowedExternalUrl('http://example.org')).toBe(true)
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('blob:https://example.com/123')).toBe(false)
    expect(isAllowedExternalUrl('vbscript:msgbox(1)')).toBe(false)
    expect(isAllowedExternalUrl('mailto:user@example.com')).toBe(false)
    expect(isAllowedExternalUrl('//evil.example.com')).toBe(false)
    expect(isAllowedExternalUrl('https://example.com/\nfoo')).toBe(false)
  })

  it('validates guest bridge messages strictly against channel, nonce, and bounds', () => {
    const nonce = 'nonce-abc-123'
    const base = { channel: SANDBOX_UI_BRIDGE_CHANNEL, nonce }

    // Reject spoofed channel / nonce / unknown type
    expect(validateGuestBridgeMessage({ ...base, type: 'ready' }, '')).toBeNull()
    expect(validateGuestBridgeMessage({ ...base, channel: 'other', type: 'ready' }, nonce)).toBeNull()
    expect(validateGuestBridgeMessage({ ...base, nonce: 'wrong', type: 'ready' }, nonce)).toBeNull()
    expect(validateGuestBridgeMessage({ ...base, type: 'eval' }, nonce)).toBeNull()

    // Valid ready & height
    expect(validateGuestBridgeMessage({ ...base, type: 'ready' }, nonce)).toEqual({ ...base, type: 'ready' })
    expect(validateGuestBridgeMessage({ ...base, type: 'height', height: 320.2 }, nonce)).toEqual({
      ...base,
      type: 'height',
      height: 321,
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'height', height: 999999 }, nonce)).toEqual({
      ...base,
      type: 'height',
      height: SANDBOX_UI_MAX_EXPANDED_HEIGHT,
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'height', height: -10 }, nonce)).toBeNull()
    expect(validateGuestBridgeMessage({ ...base, type: 'height', height: Number.POSITIVE_INFINITY }, nonce)).toBeNull()

    // sendPrompt bounds
    expect(validateGuestBridgeMessage({ ...base, type: 'sendPrompt', text: '  Explain step 2  ', requestId: 'req-1' }, nonce))
      .toEqual({ ...base, type: 'sendPrompt', text: 'Explain step 2', requestId: 'req-1' })
    expect(validateGuestBridgeMessage({ ...base, type: 'sendPrompt', text: '   ' }, nonce)).toBeNull()
    expect(
      validateGuestBridgeMessage({ ...base, type: 'sendPrompt', text: 'x'.repeat(SANDBOX_UI_MAX_PROMPT_CHARS + 1) }, nonce),
    ).toBeNull()

    // openLink URL allowlist
    expect(validateGuestBridgeMessage({ ...base, type: 'openLink', url: 'https://tuff.tagzxia.com' }, nonce)).toEqual({
      ...base,
      type: 'openLink',
      url: 'https://tuff.tagzxia.com',
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'openLink', url: 'javascript:alert(1)' }, nonce)).toBeNull()

    // copy, fullscreen, imageClick, error, state
    expect(validateGuestBridgeMessage({ ...base, type: 'copy', text: 'copied text' }, nonce)).toEqual({
      ...base,
      type: 'copy',
      text: 'copied text',
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'copy', text: 'a'.repeat(70000) }, nonce)).toBeNull()

    expect(validateGuestBridgeMessage({ ...base, type: 'fullscreen', requested: true }, nonce)).toEqual({
      ...base,
      type: 'fullscreen',
      requested: true,
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'fullscreen', requested: 'yes' }, nonce)).toBeNull()

    expect(
      validateGuestBridgeMessage({ ...base, type: 'imageClick', src: 'data:image/png;base64,AAAA', alt: 'Chart' }, nonce),
    ).toEqual({ ...base, type: 'imageClick', src: 'data:image/png;base64,AAAA', alt: 'Chart' })
    expect(
      validateGuestBridgeMessage({ ...base, type: 'imageClick', src: 'data:text/html,<svg onload=1>' }, nonce),
    ).toBeNull()

    expect(
      validateGuestBridgeMessage({
        ...base,
        type: 'error',
        error: { message: 'Boom', line: 12, column: 4, kind: 'runtime', extra: 'ignored' },
      }, nonce),
    ).toEqual({
      ...base,
      type: 'error',
      error: { message: 'Boom', line: 12, column: 4, kind: 'runtime' },
    })

    expect(validateGuestBridgeMessage({ ...base, type: 'state', key: 'tab', value: { active: 2 } }, nonce)).toEqual({
      ...base,
      type: 'state',
      key: 'tab',
      value: { active: 2 },
    })
    expect(validateGuestBridgeMessage({ ...base, type: 'state', key: '__proto__', value: {} }, nonce)).toBeNull()
    expect(validateGuestBridgeMessage({ ...base, type: 'state', key: 'big', value: 'x'.repeat(40000) }, nonce)).toBeNull()
  })
})

describe('createHeightOscillationGuard', () => {
  it('clamps bounds, applies hysteresis, and allows rapid monotonic growth', () => {
    const guard = createHeightOscillationGuard({ min: 80, max: 760, hysteresisPx: 2 })
    expect(guard.accept(40, 0)).toBe(80)
    expect(guard.accept(81, 10)).toBeNull() // within 2px hysteresis
    expect(guard.accept(82, 20)).toBeNull() // still <= 2px hysteresis
    expect(guard.accept(200, 30)).toBe(200)
    expect(guard.accept(350, 40)).toBe(350)
    expect(guard.accept(520, 50)).toBe(520)
    expect(guard.accept(900, 60)).toBe(760)
    expect(guard.accept(950, 70)).toBeNull() // clamped delta is 0
    expect(guard.accept(Number.NaN, 80)).toBeNull()
  })

  it('trips circuit-breaker on rapid up/down oscillation and recovers on reset()', () => {
    const guard = createHeightOscillationGuard({
      min: 80,
      max: 760,
      hysteresisPx: 2,
      maxDirectionFlips: 3,
      windowMs: 1000,
    })

    expect(guard.accept(300, 100)).toBe(300)
    expect(guard.accept(340, 150)).toBe(340) // dir +1
    expect(guard.accept(300, 200)).toBe(300) // flip 1 (dir -1)
    expect(guard.accept(340, 250)).toBe(340) // flip 2 (dir +1)
    expect(guard.accept(300, 300)).toBeNull() // flip 3 -> circuit breaker trips!
    expect(guard.accept(450, 350)).toBeNull() // stays tripped until reset()

    guard.reset()
    expect(guard.accept(450, 400)).toBe(450)
  })

  it('does not trip when legitimate direction changes occur outside windowMs', () => {
    const guard = createHeightOscillationGuard({
      maxDirectionFlips: 3,
      windowMs: 500,
    })
    expect(guard.accept(200, 0)).toBe(200)
    expect(guard.accept(300, 100)).toBe(300)
    expect(guard.accept(200, 200)).toBe(200) // flip 1
    expect(guard.accept(300, 1200)).toBe(300) // flip 1 pruned (>500ms)
    expect(guard.accept(200, 2400)).toBe(200) // still well spaced
    expect(guard.accept(300, 3600)).toBe(300)
  })
})

describe('assembleStandaloneSandboxHtml', () => {
  it('emits a self-contained HTML document with strict CSP, escaped CSS/JS, tokens, and offline stubs', () => {
    const html = assembleStandaloneSandboxHtml(
      {
        title: 'Wave <Lab> & "Demo"',
        css: 'body { height: 100%; } .break { content: "</STYLE>"; min-height: 100vh; }',
        html: '<div id="app"><button onclick="ping()">Ping</button></div>',
        jsFunctions: 'function ping() { return "</script><!-- safe"; }',
        jsExpressions: ['ping()'],
      },
      {
        appearance: 'dark',
        reducedMotion: true,
        vars: {
          '--tx-color-primary': '#38bdf8',
          '--bad-injection': 'red; } </style><script>evil()</script>',
          'not-a-var': 'ignored',
        },
      },
    )

    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('data-theme="dark"')
    expect(html).toContain('data-reduced-motion="true"')
    expect(html).toContain("Content-Security-Policy")
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("connect-src 'none'")
    expect(html).toContain("form-action 'none'")
    expect(html).toContain("base-uri 'none'")
    expect(html).toContain('<title>Wave &lt;Lab&gt; &amp; &quot;Demo&quot;</title>')
    expect(html).toContain('--tx-color-primary: #38bdf8;')
    expect(html).not.toContain('not-a-var')
    expect(html).not.toContain('</STYLE>')
    expect(html).not.toContain('min-height: 100vh')
    expect(html).toContain('<\\/style>')
    expect(html).toContain('<\\/script>')
    expect(html).toContain('\\u003c!--')
    expect(html).toContain('window.tuffUI')
    expect(html).toContain('window.Websandbox')
    expect(html).toContain('function ping()')
    expect(html).toContain('ping()')
  })

  it('keeps linear performance and syntax/selector fidelity across ReDoS, CSS strings, .5vh, canvas height, and /u regexes', () => {
    // 1. Linear-time CSS scan on 32 KiB unclosed/braceless comment (no quadratic ReDoS)
    const startCss = Date.now()
    const bigCss = `/*${'x'.repeat(32768)}*/`
    const normalizedBig = neutralizeViewportHeightCss(bigCss)
    expect(normalizedBig.css).toBe(bigCss)
    expect(Date.now() - startCss).toBeLessThan(200)

    // 2. Preserves qualified descendant selectors (`body.dark .chart`) while normalizing root (`body.dark`)
    const descCss = neutralizeViewportHeightCss(
      'body.dark .chart { height: 100%; } :root[data-theme="dark"] .panel { min-height: 100%; } body.dark { height: 100%; }',
    )
    expect(descCss.css).toContain('body.dark .chart { height: 100%; }')
    expect(descCss.css).toContain(':root[data-theme="dark"] .panel { min-height: 100%; }')
    expect(descCss.css).toContain('body.dark { height: auto; }')

    // 3. Leading-dot `.5vh`, signed `-50vh`, mixed nested CSS, deep nesting cap, and string/URL preservation
    const vhCss = neutralizeViewportHeightCss(
      '.pad { padding: .5vh; transform: translateY(-50vh); } .label::after { content: "100vh"; } .bg { background: url(https://ex.test/100vh.png); } .card { height: 100vh; & .child { color: red; } }',
    )
    expect(vhCss.css).toContain('padding: 3px;')
    expect(vhCss.css).toContain('translateY(-300px)')
    expect(vhCss.css).toContain('content: "100vh";')
    expect(vhCss.css).toContain('url(https://ex.test/100vh.png)')
    expect(vhCss.css).toContain('.card { height: auto; & .child { color: red; } }')
    const deepNested = `${'.a{'.repeat(200)}height:100vh;${'}'.repeat(200)}`
    expect(() => neutralizeViewportHeightCss(deepNested)).not.toThrow()

    // 3b. State message normalizes JSON form (e.g. Date -> ISO string)
    const sampleDate = new Date('2026-12-21T00:00:00.000Z')
    const normalizedState = validateGuestBridgeMessage(
      { channel: SANDBOX_UI_BRIDGE_CHANNEL, nonce: 'n-date', type: 'state', key: 'at', value: sampleDate },
      'n-date',
    )
    expect(normalizedState).toEqual({
      channel: SANDBOX_UI_BRIDGE_CHANNEL,
      nonce: 'n-date',
      type: 'state',
      key: 'at',
      value: '2026-12-21T00:00:00.000Z',
    })

    // 4. Linear-time partial HTML scan on repeated `x < y` text
    const startHtml = Date.now()
    const mathHtml = `<pre>${'x < y\n'.repeat(16384)}</pre>`
    expect(processPartialHtml(mathHtml)).toBe(mathHtml)
    expect(Date.now() - startHtml).toBeLessThan(200)

    // 5. Canvas mode clamps initialHeight to canvas ceiling even if initialHeight precedes mode
    const canvasParsed = parsePartialSandboxUiArgs('{"initialHeight":1200,"mode":"canvas","css":"","html":"<div>ok</div>"}', {
      generating: false,
    })
    expect(canvasParsed.initialHeight).toBe(1200)

    // 6. escapeScriptClose keeps `/<!--.*?-->/gu` valid JS
    const escapedRegexJs = escapeScriptClose('function strip(s) { return s.replace(/<!--.*?-->/gu, ""); }')
    expect(escapedRegexJs).not.toContain('<!--')
    expect(runInNewContext(`${escapedRegexJs}; strip("a<!--x-->b");`)).toBe('ab')

    // 7. Offline export openLink accepts `{ url }` object argument
    const exported = assembleStandaloneSandboxHtml({ html: '<p>ok</p>' })
    expect(exported).toContain('typeof input === "object" && typeof input.url === "string"')
  })
})
