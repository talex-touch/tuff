// @vitest-environment jsdom
import type {
  PartialSandboxUiState,
  SandboxUiFrameElementLike,
  SandboxUiSpec,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  parsePartialSandboxUiArgs,
  SANDBOX_UI_BRIDGE_CHANNEL,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MIN_HEIGHT
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import {
  buildFinalSandboxSrcdoc,
  buildFramelessBaseStylesheet,
  buildSandboxGuestBootstrapScript,
  buildSandboxUserCodeScript,
  buildSideCanvasSandboxHtml,
  buildStreamingPreviewSrcdoc,
  captureHostThemeSnapshot,
  createFinalSandboxDocument,
  extractDeclaredFunctionNames,
  observeHostThemeChanges,
  rewriteSafeInlineClickHandlers,
  SANDBOX_UI_FINAL_CSP,
  SANDBOX_UI_SEND_PROMPT_COOLDOWN_MS,
  SANDBOX_UI_STREAMING_CSP,
  SANDBOX_UI_STREAMING_THROTTLE_MS,
  useIntelligenceUiSandbox
} from '../index'

const BOOTSTRAP_BLOB = 'blob:app://tuff/00000000-0000-0000-0000-000000000010'
const USER_BLOB = 'blob:app://tuff/00000000-0000-0000-0000-000000000020'

function makeSampleTheme(appearance: 'light' | 'dark' = 'light'): SandboxUiThemeSnapshot {
  return {
    appearance,
    reducedMotion: false,
    vars: {
      '--background': appearance === 'dark' ? '#141414' : '#ffffff',
      '--foreground': appearance === 'dark' ? '#f5f5f7' : '#1d1d1f',
      '--primary': appearance === 'dark' ? '#4e9ae6' : '#2b7fd9',
      '--border': appearance === 'dark' ? '#333335' : '#e5e5e5'
    }
  }
}

function makeFakeFrame() {
  const posted: Array<{ message: unknown; targetOrigin: string }> = []
  const contentWindow = {
    postMessage: vi.fn((message: unknown, targetOrigin: string) => {
      posted.push({ message, targetOrigin })
    })
  }
  const frame: SandboxUiFrameElementLike = { contentWindow }
  return { frame, contentWindow, posted }
}

function dispatchMessageFrom(source: unknown, data: unknown): void {
  const event = new MessageEvent('message', {
    data,
    origin: 'null'
  })
  Object.defineProperty(event, 'source', {
    configurable: true,
    value: source
  })
  window.dispatchEvent(event)
}

beforeEach(() => {
  document.documentElement.className = ''
  document.documentElement.removeAttribute('style')
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-reduced-motion')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sandbox-theme-bridge', () => {
  it('maps TuffEx --tx-* computed CSS variables onto T3 and OIU token vocabularies', () => {
    document.documentElement.classList.add('dark')
    document.documentElement.style.setProperty('--tx-bg-color-page', '#111214')
    document.documentElement.style.setProperty('--tx-bg-color', '#1a1b1f')
    document.documentElement.style.setProperty('--tx-text-color-primary', '#fafafa')
    document.documentElement.style.setProperty('--tx-text-color-secondary', '#9ca3af')
    document.documentElement.style.setProperty('--tx-border-color', '#2d3038')
    document.documentElement.style.setProperty('--tx-color-primary', '#5b9df9')
    document.documentElement.style.setProperty('--tx-color-danger', '#ef4444')
    document.documentElement.style.setProperty('--tx-color-warning', '#f59e0b')
    document.documentElement.style.setProperty('--tx-color-success', '#22c55e')
    document.documentElement.style.setProperty('--tx-border-radius-base', '12px')

    const snapshot = captureHostThemeSnapshot()
    expect(snapshot.appearance).toBe('dark')
    expect(snapshot.vars['--background']).toBe('#111214')
    expect(snapshot.vars['--card']).toBe('#1a1b1f')
    expect(snapshot.vars['--foreground']).toBe('#fafafa')
    expect(snapshot.vars['--muted-foreground']).toBe('#9ca3af')
    expect(snapshot.vars['--border']).toBe('#2d3038')
    expect(snapshot.vars['--primary']).toBe('#5b9df9')
    expect(snapshot.vars['--ring']).toBe('#5b9df9')
    expect(snapshot.vars['--destructive']).toBe('#ef4444')
    expect(snapshot.vars['--warning']).toBe('#f59e0b')
    expect(snapshot.vars['--success']).toBe('#22c55e')
    expect(snapshot.vars['--radius']).toBe('12px')

    // Required T3 semantic tokens & charts
    for (const token of [
      '--popover',
      '--popover-foreground',
      '--muted',
      '--secondary',
      '--secondary-foreground',
      '--primary-foreground',
      '--accent',
      '--accent-foreground',
      '--accent-surface',
      '--destructive-foreground',
      '--destructive-surface',
      '--warning-foreground',
      '--warning-surface',
      '--success-foreground',
      '--info',
      '--info-foreground',
      '--code-background',
      '--chart-1',
      '--chart-2',
      '--chart-3',
      '--chart-4',
      '--chart-5',
      '--chart-6',
      '--font-sans',
      '--font-mono'
    ]) {
      expect(snapshot.vars[token]).toBeTruthy()
    }

    // Required OIU compatibility tokens
    expect(snapshot.vars['--color-background-primary']).toBe('#111214')
    expect(snapshot.vars['--color-background-secondary']).toBe('#1a1b1f')
    expect(snapshot.vars['--color-text-primary']).toBe('#fafafa')
    expect(snapshot.vars['--color-text-secondary']).toBe('#9ca3af')
    expect(snapshot.vars['--color-border-primary']).toBe('#2d3038')
    expect(snapshot.vars['--border-radius-lg']).toBe('12px')
  })

  it('builds T3 frameless base stylesheet with transparent outer canvas, 8px gutter, anti-shake rule, and OIU SVG ramps', () => {
    const css = buildFramelessBaseStylesheet(makeSampleTheme('light'))
    expect(css).toContain('padding: 8px;')
    expect(css).toContain('background: transparent;')
    expect(css).toContain('html, body { height: auto !important; min-height: 0 !important; }')
    for (const ramp of [
      '.c-purple',
      '.c-teal',
      '.c-coral',
      '.c-pink',
      '.c-gray',
      '.c-blue',
      '.c-green',
      '.c-amber',
      '.c-red'
    ]) {
      expect(css).toContain(ramp)
      expect(css).toContain(`html[data-theme="dark"] ${ramp}`)
    }

    const previewCss = buildFramelessBaseStylesheet(makeSampleTheme('light'), {
      streamingPreview: true
    })
    expect(previewCss).toContain('pointer-events: none !important')
  })

  it('notifies observeHostThemeChanges when html class or data-theme mutates', async () => {
    const changes: SandboxUiThemeSnapshot[] = []
    const stop = observeHostThemeChanges((next) => {
      changes.push(next)
    })

    document.documentElement.classList.add('dark')
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(changes.length).toBe(1)
    expect(changes[0]?.appearance).toBe('dark')

    // Setting an unrelated attribute or repeating same theme should not emit duplicates.
    document.documentElement.setAttribute('data-theme', 'dark')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(changes.length).toBe(1)

    document.documentElement.setAttribute('data-theme', 'light')
    document.documentElement.classList.remove('dark')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(changes.length).toBe(2)
    expect(changes[1]?.appearance).toBe('light')

    stop()
  })
})

describe('sandbox-html-document & CSP hardening', () => {
  it('enforces strict CSP meta first in head with connect-src none, script-src blob:, zero inline script, </style> escape, and 100vh neutralization', () => {
    const spec: SandboxUiSpec = {
      title: 'Interactive Demo',
      css: 'html, body { height: 100vh; min-height: 100%; } .x::after { content: "</style><script>alert(1)</script>"; }',
      html: '<div><button onclick="inc(1)">Go</button><script>alert("injected")</script></div>',
      jsFunctions: 'function inc(n) { return n + 1; }',
      jsExpressions: ['inc(0);']
    }

    const doc = buildFinalSandboxSrcdoc(spec, makeSampleTheme('dark'), BOOTSTRAP_BLOB, USER_BLOB)

    // CSP meta is the first element in <head>
    const headInner = doc.slice(doc.indexOf('<head>') + '<head>'.length).trimStart()
    expect(
      headInner.startsWith(
        `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_FINAL_CSP}">`
      )
    ).toBe(true)
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain('script-src blob:')
    expect(doc).toContain("connect-src 'none'")
    expect(doc).toContain("form-action 'none'")
    expect(doc).toContain("base-uri 'none'")
    expect(doc).not.toContain('unsafe-eval')
    expect(doc).not.toMatch(/script-src[^;"]*'unsafe-inline'/)

    // Escaped </style> and neutralized 100vh / height: 100%
    expect(doc).toContain('<\\/style')
    expect(doc).not.toMatch(/height:\s*100vh/i)
    expect(doc).not.toMatch(/min-height:\s*100%/i)

    // Zero inline <script> bodies — parsed via real HTML DOMParser so CSS `</style><script>` breakout attempts are verified harmless
    const parsed = new DOMParser().parseFromString(doc, 'text/html')
    const scriptEls = [...parsed.querySelectorAll('script')]
    expect(scriptEls).toHaveLength(2)
    expect(scriptEls[0]?.getAttribute('src')).toBe(BOOTSTRAP_BLOB)
    expect(scriptEls[0]?.textContent).toBe('')
    expect(scriptEls[1]?.getAttribute('src')).toBe(USER_BLOB)
    expect(scriptEls[1]?.textContent).toBe('')

    // Safe declared onclick handler rewritten to data-tuff-click-fn
    expect(doc).toContain('data-tuff-click-fn="inc"')
    expect(doc).toContain('data-tuff-click-args="[1]"')
    expect(doc).not.toContain('alert("injected")')
  })

  it('rejects non-blob script URLs, blocks comment/string spoofing, and preserves attributes and code text during click handler rewrite', () => {
    const spec: SandboxUiSpec = { html: '<button onclick="alert(1)">Bad</button>' }
    expect(() =>
      buildFinalSandboxSrcdoc(spec, makeSampleTheme(), 'https://evil.example/a.js')
    ).toThrow('blob:')
    expect(() =>
      buildFinalSandboxSrcdoc(spec, makeSampleTheme(), 'blob:ok" onload="alert(1)')
    ).toThrow('blob:')

    // Comment and string spoofing must NOT extract `open`, `fetch`, or `evil`
    const spoofedJs = [
      '// function open() {}',
      '/* function fetch() {} */',
      'const msg = "function evil() {}";',
      "const msg2 = 'window.alert = function() {}';",
      'function safeFn(label, n) { return label + n; }'
    ].join('\n')
    const extracted = extractDeclaredFunctionNames(spoofedJs)
    expect(extracted).toEqual(['safeFn'])

    const declared = new Set(extracted)
    const trickyHtml = [
      '<div title="demo onclick=\'safeFn()\'">Title attr</div>',
      '<code>onclick="safeFn()"</code>',
      '<textarea>onclick="safeFn()"</textarea>',
      '<!-- <button onclick="safeFn()">commented</button> -->',
      '<button onclick="alert(1)">Bad</button>',
      '<button class="btn" onclick="safeFn(\'ok\', 2)" data-id="1">Good</button>'
    ].join('\n')

    const rewritten = rewriteSafeInlineClickHandlers(trickyHtml, declared)

    // Attribute breakout prevented; title attribute remains intact
    expect(rewritten).toContain('<div title="demo onclick=\'safeFn()\'">Title attr</div>')
    // Text nodes, textarea, and comments untouched
    expect(rewritten).toContain('<code>onclick="safeFn()"</code>')
    expect(rewritten).toContain('<textarea>onclick="safeFn()"</textarea>')
    expect(rewritten).toContain('<!-- <button onclick="safeFn()">commented</button> -->')
    // Undeclared handler left untouched (blocked by strict CSP)
    expect(rewritten).toContain('<button onclick="alert(1)">Bad</button>')
    // Legitimate button rewritten cleanly with sibling attributes preserved
    expect(rewritten).toContain(
      '<button class="btn" data-tuff-click-fn="safeFn" data-tuff-click-args="[&quot;ok&quot;,2]" data-id="1">Good</button>'
    )
    // Verify DOM structure is intact with zero attribute breakout
    const parsed = new DOMParser().parseFromString(rewritten, 'text/html')
    expect(parsed.querySelector('div')?.getAttribute('title')).toBe("demo onclick='safeFn()'")
    expect(parsed.querySelector('div')?.hasAttribute('data-tuff-click-fn')).toBe(false)
    expect(parsed.querySelector('code')?.textContent).toBe('onclick="safeFn()"')
    expect(parsed.querySelector('button.btn')?.getAttribute('data-tuff-click-fn')).toBe('safeFn')
    expect(parsed.querySelector('button.btn')?.getAttribute('data-id')).toBe('1')
  })

  it('builds Side Canvas HTML with script-src blob: CSP and zero unsafe-inline script allowance', () => {
    const html = buildSideCanvasSandboxHtml(
      {
        title: 'Canvas App',
        html: '<div id="app">Ready</div>',
        jsFunctions: 'function boot() {}',
        jsExpressions: ['boot();']
      },
      makeSampleTheme('dark')
    )
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_FINAL_CSP}">`
    )
    expect(html).toContain('script-src blob:')
    expect(html).not.toMatch(/script-src[^;"]*'unsafe-inline'/)
  })

  it('emits ZERO <script> tags and enforces script-src none in streaming preview srcdoc', () => {
    const partial = parsePartialSandboxUiArgs(
      JSON.stringify({
        title: 'Live Chart',
        css: '.box { height: 100vh; } </style><script>alert(1)</script>',
        html: '<div class="box"><h3>Loading</h3><script>evil()</script>'
      }),
      { generating: true }
    )

    const preview = buildStreamingPreviewSrcdoc(partial, makeSampleTheme('light'))
    expect(preview).toContain(SANDBOX_UI_STREAMING_CSP)
    expect(preview).toContain("script-src 'none'")
    const parsedPreview = new DOMParser().parseFromString(preview, 'text/html')
    expect(parsedPreview.querySelectorAll('script')).toHaveLength(0)
    expect(preview).not.toContain('evil()')
    expect(preview).toContain('pointer-events: none !important')
    expect(preview).toContain('<\\/style')
    expect(preview).not.toMatch(/height:\s*100vh/i)
  })

  it('generates guest bootstrap script with T3 anchor/fullscreen/image interception and OIU Websandbox compat', () => {
    const script = buildSandboxGuestBootstrapScript({
      nonce: 'nonce-abc',
      initialTheme: makeSampleTheme('light'),
      hasUserScript: true,
      declaredClickFunctions: ['selectTab'],
      initialState: { count: 42 }
    })
    expect(script).toContain(JSON.stringify(SANDBOX_UI_BRIDGE_CHANNEL))
    expect(script).toContain('"nonce-abc"')
    expect(script).toContain('"initialState":{"count":42}')
    expect(script).toContain('window.tuffUI')
    expect(script).toContain('window.Websandbox')
    expect(script).toContain('requestFullscreen')
    expect(script).toContain('securitypolicyviolation')
    expect(script).toContain('unhandledrejection')
    expect(script).toContain('imageClick')
    expect(script).toContain("event.key === 'Escape'")
    expect(script).not.toContain('new Function(')

    const userCode = buildSandboxUserCodeScript(
      { jsFunctions: 'function selectTab(x) { return x; }', jsExpressions: ['selectTab("a");'] },
      'nonce-abc'
    )
    expect(userCode).toContain('function selectTab(x)')
    expect(userCode).toContain('selectTab("a");')
    expect(userCode).toContain('__tuffUiCompleteUserScript')
    expect(buildSandboxUserCodeScript({}, 'nonce-abc')).toBeNull()
  })

  it('creates and idempotently revokes both bootstrap and userCode blob URLs', () => {
    let seq = 0
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      seq += 1
      return `blob:app://tuff/blob-${seq}`
    })
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const built = createFinalSandboxDocument({
      spec: {
        html: '<p>Hello</p>',
        jsFunctions: 'function greet() {}',
        jsExpressions: ['greet();']
      },
      theme: makeSampleTheme(),
      nonce: 'n-1'
    })

    expect(createSpy).toHaveBeenCalledTimes(2)
    expect(built.bootstrapBlobUrl).toBe('blob:app://tuff/blob-1')
    expect(built.userCodeBlobUrl).toBe('blob:app://tuff/blob-2')

    built.revoke()
    built.revoke()
    expect(revokeSpy).toHaveBeenCalledTimes(2)
    expect(revokeSpy).toHaveBeenCalledWith('blob:app://tuff/blob-1')
    expect(revokeSpy).toHaveBeenCalledWith('blob:app://tuff/blob-2')
  })
})

describe('useIntelligenceUiSandbox lifecycle & security', () => {
  function mockBlobsCapturingSources() {
    const sources: string[] = []
    let seq = 0
    const OrigBlob = globalThis.Blob
    const blobStub = vi.fn(function (parts?: BlobPart[], options?: BlobPropertyBag) {
      const text = (parts ?? []).map((p) => String(p)).join('')
      sources.push(text)
      return new OrigBlob(parts, options)
    })
    vi.stubGlobal('Blob', blobStub)
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      seq += 1
      return `blob:app://tuff/unit-${seq}`
    })
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const readLastNonce = (): string => {
      for (let i = sources.length - 1; i >= 0; i--) {
        const match = /"nonce":"([^"]+)"/.exec(sources[i]!)
        if (match?.[1]) return match[1]
      }
      throw new Error('Could not locate nonce in generated bootstrap script')
    }
    return {
      sources,
      createSpy,
      revokeSpy,
      readLastNonce,
      restore: () => {
        vi.stubGlobal('Blob', OrigBlob)
      }
    }
  }

  it('transitions placeholder -> throttled streaming (with phase-boundary flush) -> loading -> ready and revokes blobs on unmount', async () => {
    vi.useFakeTimers()
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const frameRef = ref<SandboxUiFrameElementLike | null>(frame)
      const specRef = ref<SandboxUiSpec | null>(null)
      const streamingRef = ref<PartialSandboxUiState | null>(
        parsePartialSandboxUiArgs('{"initialHeight":300,"placeholderMessages":["Building…"]', {
          generating: true
        })
      )

      const handle = scope.run(() =>
        useIntelligenceUiSandbox({
          frame: frameRef,
          spec: specRef,
          streaming: streamingRef
        })
      )!

      expect(handle.status.value).toBe('placeholder')
      expect(handle.height.value).toBe(300)
      expect(handle.srcdoc.value).toBe('')

      // Phase boundary: cssComplete + first HTML chunk flushes immediately with zero scripts
      streamingRef.value = parsePartialSandboxUiArgs(
        '{"initialHeight":300,"css":".a{color:red}","html":"<div class=\\"a\\">Step 1',
        { generating: true }
      )
      await nextTick()
      expect(handle.status.value).toBe('streaming')
      expect(handle.srcdoc.value).toContain('Step 1')
      expect(handle.srcdoc.value).not.toMatch(/<script\b/i)

      // Rapid subsequent HTML chunk is throttled until SANDBOX_UI_STREAMING_THROTTLE_MS
      streamingRef.value = parsePartialSandboxUiArgs(
        '{"initialHeight":300,"css":".a{color:red}","html":"<div class=\\"a\\">Step 1 + Step 2',
        { generating: true }
      )
      await nextTick()
      expect(handle.srcdoc.value).not.toContain('Step 2')

      vi.advanceTimersByTime(SANDBOX_UI_STREAMING_THROTTLE_MS)
      expect(handle.srcdoc.value).toContain('Step 2')

      // Transition to final spec -> loading -> ready
      specRef.value = {
        title: 'Final Card',
        initialHeight: 320,
        html: '<div class="a">Done</div>',
        jsFunctions: 'function init() {}',
        jsExpressions: ['init();']
      }
      await nextTick()
      expect(handle.status.value).toBe('loading')
      expect(blobs.createSpy).toHaveBeenCalledTimes(2)

      const nonce = blobs.readLastNonce()
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'ready'
      })
      expect(handle.status.value).toBe('ready')
      expect(blobs.revokeSpy).toHaveBeenCalledTimes(2)
      // Host immediately synced current theme on ready
      expect(contentWindow.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce,
          type: 'theme'
        }),
        '*'
      )
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('pushes live host theme changes via postMessage WITHOUT reloading srcdoc', async () => {
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const specRef = ref<SandboxUiSpec | null>({ html: '<p>Stateful</p>' })
      const handle = scope.run(() =>
        useIntelligenceUiSandbox({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: specRef
        })
      )!

      const initialSrcdoc = handle.srcdoc.value
      const nonce = blobs.readLastNonce()
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'ready'
      })
      contentWindow.postMessage.mockClear()

      document.documentElement.classList.add('dark')
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(handle.srcdoc.value).toBe(initialSrcdoc)
      expect(contentWindow.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce,
          type: 'theme',
          theme: expect.objectContaining({ appearance: 'dark' })
        }),
        '*'
      )
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('ignores spoofed postMessages (wrong source or wrong nonce) and rejects javascript: links while allowing https:// links', () => {
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const otherWindow = { postMessage: vi.fn() }
      const onOpenLink = vi.fn()
      const onSendPrompt = vi.fn()

      const handle = scope.run(() =>
        useIntelligenceUiSandbox({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: ref<SandboxUiSpec | null>({ html: '<p>Test</p>' }),
          handlers: { onOpenLink, onSendPrompt }
        })
      )!

      const nonce = blobs.readLastNonce()

      // Spoofed source window
      dispatchMessageFrom(otherWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'openLink',
        url: 'https://example.com'
      })
      expect(onOpenLink).not.toHaveBeenCalled()

      // Spoofed nonce from right window
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce: 'wrong-nonce',
        type: 'openLink',
        url: 'https://example.com'
      })
      expect(onOpenLink).not.toHaveBeenCalled()

      // javascript: link from right window + right nonce -> rejected
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'openLink',
        url: 'javascript:alert(1)'
      })
      expect(onOpenLink).not.toHaveBeenCalled()

      // Valid https:// link -> forwarded
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'openLink',
        url: 'https://tuff.tagzxia.com/docs'
      })
      expect(onOpenLink).toHaveBeenCalledTimes(1)
      expect(onOpenLink).toHaveBeenCalledWith('https://tuff.tagzxia.com/docs')
      expect(handle.status.value).toBe('loading')
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('enforces single-flight and cooldown rate limiting on sendPrompt', async () => {
    vi.useFakeTimers()
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      let resolveFirst!: () => void
      const onSendPrompt = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve
          })
      )

      scope.run(() =>
        useIntelligenceUiSandbox({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: ref<SandboxUiSpec | null>({ html: '<p>Prompt</p>' }),
          handlers: { onSendPrompt }
        })
      )

      const nonce = blobs.readLastNonce()

      // First prompt accepted
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'sendPrompt',
        text: 'Analyze Q1',
        requestId: 'r1'
      })
      await Promise.resolve()
      expect(onSendPrompt).toHaveBeenCalledTimes(1)

      // Concurrent prompt while in-flight rejected
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'sendPrompt',
        text: 'Analyze Q2',
        requestId: 'r2'
      })
      expect(onSendPrompt).toHaveBeenCalledTimes(1)
      expect(contentWindow.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'actionResult',
          requestId: 'r2',
          ok: false
        }),
        '*'
      )

      // Resolve first prompt, still within cooldown window -> rejected
      resolveFirst()
      for (let i = 0; i < 6; i++) await Promise.resolve()

      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'sendPrompt',
        text: 'Analyze Q3',
        requestId: 'r3'
      })
      expect(onSendPrompt).toHaveBeenCalledTimes(1)

      // After cooldown expires -> accepted
      vi.advanceTimersByTime(SANDBOX_UI_SEND_PROMPT_COOLDOWN_MS + 10)
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'sendPrompt',
        text: 'Analyze Q4',
        requestId: 'r4'
      })
      for (let i = 0; i < 6; i++) await Promise.resolve()
      expect(onSendPrompt).toHaveBeenCalledTimes(2)
      expect(onSendPrompt).toHaveBeenLastCalledWith('Analyze Q4')
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('clamps height by mode, trips oscillation circuit-breaker, handles ready timeout & CSP blocked status, and cleans up blobs on unmount', () => {
    vi.useFakeTimers()
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const modeRef = ref<'inline' | 'canvas'>('inline')
      const specRef = ref<SandboxUiSpec | null>({ html: '<p>Resize</p>' })

      const handle = scope.run(() =>
        useIntelligenceUiSandbox({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: specRef,
          mode: modeRef,
          readyTimeoutMs: 5000
        })
      )!

      const nonce = blobs.readLastNonce()

      // Clamped to inline max (760) and min (80)
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'height',
        height: 5000
      })
      expect(handle.height.value).toBe(SANDBOX_UI_MAX_INLINE_HEIGHT)

      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce,
        type: 'height',
        height: 10
      })
      expect(handle.height.value).toBe(SANDBOX_UI_MIN_HEIGHT)

      // Rapid back-and-forth oscillation trips circuit-breaker
      for (const h of [300, 200, 320, 210, 340, 220, 500]) {
        dispatchMessageFrom(contentWindow, {
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce,
          type: 'height',
          height: h
        })
      }
      expect(handle.height.value).not.toBe(500)

      // Ready timeout after 5000ms
      vi.advanceTimersByTime(5000)
      expect(handle.status.value).toBe('timedOut')
      expect(handle.errors.value.some((e) => e.kind === 'timeout')).toBe(true)
      expect(blobs.revokeSpy).toHaveBeenCalledTimes(1)

      // Reload resets timeout/guard and expands ceiling in canvas mode
      modeRef.value = 'canvas'
      handle.reload()
      expect(handle.status.value).toBe('loading')
      const nextNonce = blobs.readLastNonce()
      expect(nextNonce).not.toBe(nonce)

      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce: nextNonce,
        type: 'height',
        height: 3000
      })
      expect(handle.height.value).toBe(3000)
      expect(handle.height.value).toBeLessThanOrEqual(SANDBOX_UI_MAX_EXPANDED_HEIGHT)

      // CSP error moves status to 'blocked'
      dispatchMessageFrom(contentWindow, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce: nextNonce,
        type: 'error',
        error: { message: 'Blocked by sandbox CSP: connect-src', kind: 'csp' }
      })
      expect(handle.status.value).toBe('blocked')
      expect(handle.errorMessage.value).toContain('connect-src')
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('revokes active blob URLs when scope is disposed before ready', () => {
    const blobs = mockBlobsCapturingSources()
    const scope = effectScope()
    try {
      const { frame } = makeFakeFrame()
      scope.run(() =>
        useIntelligenceUiSandbox({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: ref<SandboxUiSpec | null>({
            html: '<p>Pending</p>',
            jsFunctions: 'function x() {}'
          })
        })
      )
      expect(blobs.createSpy).toHaveBeenCalledTimes(2)
      expect(blobs.revokeSpy).not.toHaveBeenCalled()

      scope.stop()
      expect(blobs.revokeSpy).toHaveBeenCalledTimes(2)
    } finally {
      blobs.restore()
    }
  })
})
