// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  buildSandboxedFrameSrcdoc,
  getFrameIframeSandbox,
  getFrameScreenWorldRect,
  iframeLocalRectToFrameBodyRect,
  iframeLocalRectToScreenRect,
  iframeLocalRectToWorldRect,
  resolveFrameBezelInset,
  sanitizeSvgSourceFallback,
  sanitizeSvgSourceForInspect,
  worldRectToScreenRect
} from './canvas-geometry'
import {
  consumeDeferredNotes,
  createDeferredNote,
  DEFERRED_NOTE_ID_PREFIX,
  DEFERRED_NOTE_TEXT_PREFIX,
  encodeDeferredNoteAsSessionNote,
  enqueueDeferredNote,
  formatDeferredNotesForAiPrompt,
  packSessionNotesWithDeferred,
  partitionSessionNotes,
  removeDeferredNote,
  removeDeferredNotesByIds,
  removeDeferredNotesForArtboard,
  resolveElementAskAction
} from './deferred-notes'
import {
  buildInspectBridgeInnerScript,
  buildInspectBridgeOuterRelayScript,
  computeElementSelector,
  createInspectNonce,
  describeInspectElement,
  extractElementTextSnippet,
  formatElementAskPrompt,
  TDS_CANVAS_INSPECT_CHANNEL,
  validateInspectBridgeMessage
} from './element-selection'
import type { TdsCanvasFrame, TdsCanvasNote, TdsCanvasSelectedElement } from './types'

function makeFrame(overrides: Partial<TdsCanvasFrame> = {}): TdsCanvasFrame {
  return {
    id: 'artboard-1',
    title: 'Checkout Mobile',
    kind: 'html',
    source: '<!doctype html><html><body><button id="pay">Pay</button></body></html>',
    deviceId: 'iphone-17-pro',
    orientation: 'portrait',
    showShell: true,
    x: 120,
    y: 80,
    ...overrides
  }
}

describe('canvas-geometry element coordinate mapping', () => {
  it('maps iframe-local rects across bezel chrome, artboard world offset, zoom, and pan', () => {
    // iPhone 17 Pro: 402x874, bezel 10
    const phone = makeFrame({
      id: 'phone-1',
      deviceId: 'iphone-17-pro',
      showShell: true,
      x: 100,
      y: 200
    })
    expect(resolveFrameBezelInset(phone)).toBe(10)
    expect(getFrameScreenWorldRect(phone)).toEqual({
      x: 110,
      y: 210,
      width: 402,
      height: 874
    })

    const local = { x: 24, y: 80, width: 160, height: 44 }
    expect(iframeLocalRectToFrameBodyRect(local, phone)).toEqual({
      x: 34,
      y: 90,
      width: 160,
      height: 44
    })
    expect(iframeLocalRectToWorldRect(local, phone)).toEqual({
      x: 134,
      y: 290,
      width: 160,
      height: 44
    })

    const view = { k: 0.5, tx: 50, ty: 30 }
    expect(worldRectToScreenRect({ x: 134, y: 290, width: 160, height: 44 }, view)).toEqual({
      x: 117,
      y: 175,
      width: 80,
      height: 22
    })
    expect(iframeLocalRectToScreenRect(local, phone, view)).toEqual({
      x: 117,
      y: 175,
      width: 80,
      height: 22
    })
  })

  it('handles frameless, responsive, landscape, and out-of-bounds clamping safely', () => {
    const frameless = makeFrame({
      deviceId: 'iphone-17-pro',
      showShell: false,
      orientation: 'landscape',
      x: 40,
      y: 60
    })
    expect(resolveFrameBezelInset(frameless)).toBe(0)
    // Landscape flips 402x874 -> 874x402
    expect(getFrameScreenWorldRect(frameless)).toEqual({
      x: 40,
      y: 60,
      width: 874,
      height: 402
    })

    // Clamps partially off-screen element to logical viewport bounds by default
    const clipped = iframeLocalRectToFrameBodyRect(
      { x: -20, y: 380, width: 100, height: 60 },
      frameless
    )
    expect(clipped).toEqual({ x: 0, y: 380, width: 80, height: 22 })

    // Unclamped preserves raw geometry
    const unclamped = iframeLocalRectToFrameBodyRect(
      { x: -20, y: 380, width: 100, height: 60 },
      frameless,
      { clampToScreen: false }
    )
    expect(unclamped).toEqual({ x: -20, y: 380, width: 100, height: 60 })

    // Responsive frame has zero bezel and explicit width/height
    const responsive = makeFrame({
      deviceId: 'responsive',
      width: 640,
      height: 480,
      x: 10,
      y: 20
    })
    expect(iframeLocalRectToWorldRect({ x: 5, y: 15, width: 100, height: 40 }, responsive)).toEqual(
      {
        x: 15,
        y: 35,
        width: 100,
        height: 40
      }
    )

    // Non-finite numbers degrade safely to 0 without emitting NaN
    expect(
      iframeLocalRectToWorldRect(
        { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: -10, height: Number.NaN },
        responsive
      )
    ).toEqual({ x: 10, y: 20, width: 0, height: 0 })
  })
})

describe('element-selection selector determinism, snippet safety, and nonce/source validation', () => {
  it('computes deterministic selectors for IDs, data-testid, nested elements, and SVG shapes', () => {
    const doc = document.implementation.createHTMLDocument('Test')
    doc.body.innerHTML = `
      <main id="checkout">
        <section class="hero-card data-v-123abc css-9f8e7d">
          <h1 data-testid="hero-title">Checkout Now</h1>
          <div class="cta-row">
            <button class="btn primary">Cancel</button>
            <button class="btn primary">Continue to Payment</button>
          </div>
          <svg id="brand-svg" xmlns="http://www.w3.org/2000/svg">
            <g class="marks"><rect width="10" height="10" /><rect width="20" height="20" /></g>
          </svg>
        </section>
      </main>
    `

    const mainEl = doc.getElementById('checkout')!
    expect(computeElementSelector(mainEl)).toBe('#checkout')

    const titleEl = doc.querySelector('[data-testid="hero-title"]')!
    expect(computeElementSelector(titleEl)).toBe('h1[data-testid="hero-title"]')

    const secondBtn = doc.querySelectorAll('button')[1]!
    const btnSelector = computeElementSelector(secondBtn)
    expect(btnSelector).toContain('button.btn.primary:nth-of-type(2)')
    expect(btnSelector).not.toContain('data-v-')
    expect(btnSelector).not.toContain('css-9f8e7d')
    expect(doc.querySelector(btnSelector)).toBe(secondBtn)

    const secondRect = doc.querySelectorAll('rect')[1]!
    const svgSelector = computeElementSelector(secondRect)
    expect(svgSelector).toContain('rect:nth-of-type(2)')
    expect(doc.querySelector(svgSelector)).toBe(secondRect)

    const described = describeInspectElement(secondBtn, 'art-1')
    expect(described.artboardId).toBe('art-1')
    expect(described.tagName).toBe('button')
    expect(described.textSnippet).toBe('Continue to Payment')
  })

  it('extracts safe text snippets and never leaks password input values', () => {
    const doc = document.implementation.createHTMLDocument('Snippet')
    doc.body.innerHTML = `
      <input id="pw" type="password" value="super-secret-123" placeholder="Enter password" />
      <input id="sub" type="submit" value="Sign In" />
      <img id="pic" alt="Hero preview image" />
      <p id="long">${'word '.repeat(60)}</p>
    `

    const pwSnippet = extractElementTextSnippet(doc.getElementById('pw')!)
    expect(pwSnippet).toBe('Enter password')
    expect(pwSnippet).not.toContain('super-secret-123')

    expect(extractElementTextSnippet(doc.getElementById('sub')!)).toBe('Sign In')
    expect(extractElementTextSnippet(doc.getElementById('pic')!)).toBe('Hero preview image')

    const longSnippet = extractElementTextSnippet(doc.getElementById('long')!, 32)
    expect(longSnippet.length).toBeLessThanOrEqual(32)
    expect(longSnippet.endsWith('…')).toBe(true)
  })

  it('enforces strict per-artboard nonce and event.source === iframe.contentWindow verification', () => {
    const tokenA = createInspectNonce()
    const tokenB = createInspectNonce()
    expect(tokenA).not.toBe(tokenB)
    expect(tokenA.length).toBeGreaterThanOrEqual(16)

    const winA = { name: 'iframe-a' } as unknown as Window
    const winB = { name: 'iframe-b' } as unknown as Window
    const context = {
      expectedTokensByArtboardId: new Map([
        ['art-a', tokenA],
        ['art-b', tokenB]
      ]),
      iframeWindowsByArtboardId: new Map<string, Window | null>([
        ['art-a', winA],
        ['art-b', winB]
      ])
    }

    const validPayload = {
      channel: TDS_CANVAS_INSPECT_CHANNEL,
      type: 'select',
      artboardId: 'art-a',
      token: tokenA,
      element: {
        artboardId: 'art-a',
        selector: '#pay-btn',
        tagName: 'BUTTON',
        textSnippet: 'Pay   now\n\tplease',
        rect: { x: 12.34, y: 40.56, width: 120, height: 44 }
      }
    }

    // 1. Valid source + valid nonce -> accepted and normalized
    const accepted = validateInspectBridgeMessage({ data: validPayload, source: winA }, context)
    expect(accepted).toEqual({
      channel: TDS_CANVAS_INSPECT_CHANNEL,
      type: 'select',
      artboardId: 'art-a',
      token: tokenA,
      element: {
        artboardId: 'art-a',
        selector: '#pay-btn',
        tagName: 'button',
        textSnippet: 'Pay now please',
        rect: { x: 12.3, y: 40.6, width: 120, height: 44 }
      }
    })

    // 2. Spoofed source (iframe B impersonating artboard A even with stolen token) -> rejected
    expect(validateInspectBridgeMessage({ data: validPayload, source: winB }, context)).toBeNull()

    // 3. Host window / null source -> rejected
    expect(validateInspectBridgeMessage({ data: validPayload, source: window }, context)).toBeNull()
    expect(validateInspectBridgeMessage({ data: validPayload, source: null }, context)).toBeNull()

    // 4. Wrong nonce from legitimate source -> rejected
    expect(
      validateInspectBridgeMessage(
        { data: { ...validPayload, token: tokenB }, source: winA },
        context
      )
    ).toBeNull()

    // 5. Wrong channel -> rejected
    expect(
      validateInspectBridgeMessage(
        { data: { ...validPayload, channel: 'other:v1' }, source: winA },
        context
      )
    ).toBeNull()

    // 6. Malformed tag / negative rect / NaN rect -> rejected
    expect(
      validateInspectBridgeMessage(
        {
          data: {
            ...validPayload,
            element: { ...validPayload.element, tagName: '<script>alert(1)</script>' }
          },
          source: winA
        },
        context
      )
    ).toBeNull()
    expect(
      validateInspectBridgeMessage(
        {
          data: {
            ...validPayload,
            element: { ...validPayload.element, rect: { x: 0, y: 0, width: -1, height: 10 } }
          },
          source: winA
        },
        context
      )
    ).toBeNull()

    // 7. Valid escape & leave signals pass when authenticated
    expect(
      validateInspectBridgeMessage(
        {
          data: {
            channel: TDS_CANVAS_INSPECT_CHANNEL,
            type: 'escape',
            artboardId: 'art-a',
            token: tokenA
          },
          source: winA
        },
        context
      )
    ).toEqual({
      channel: TDS_CANVAS_INSPECT_CHANNEL,
      type: 'escape',
      artboardId: 'art-a',
      token: tokenA
    })
  })

  it('builds XSS-safe bridge scripts and injects blob URLs into sandboxed HTML & SVG srcdoc only when inspectBridge is active', () => {
    const hostileId = 'frame"</script><script>alert(1)</script>'
    const innerScript = buildInspectBridgeInnerScript(hostileId, 'tok-123')
    const outerScript = buildInspectBridgeOuterRelayScript(hostileId, 'tok-123')
    expect(innerScript).not.toContain('</script>')
    expect(outerScript).not.toContain('</script>')

    // Without inspectBridge: SVG stays sandbox="" with zero scripts
    expect(getFrameIframeSandbox('svg')).toBe('')
    expect(getFrameIframeSandbox('svg', { inspect: true })).toBe('allow-scripts')

    const createdUrls: string[] = []
    const htmlWithBridge = buildSandboxedFrameSrcdoc(
      '<!doctype html><body><button>Go</button><script>window.__user=1</script></body>',
      'html',
      undefined,
      {
        rewriteInlineScripts: true,
        createScriptBlobUrl: () => `blob:app://inspect/b-${createdUrls.length + 1}`,
        onBlobUrl: (url) => createdUrls.push(url),
        inspectBridge: { artboardId: 'art-1', token: 'tok-abc' }
      }
    )
    // 1 user script + 1 inner bridge + 1 outer relay = 3 tracked blob URLs
    expect(createdUrls).toEqual([
      'blob:app://inspect/b-1',
      'blob:app://inspect/b-2',
      'blob:app://inspect/b-3'
    ])
    expect(htmlWithBridge).toContain("default-src 'none'")
    expect(htmlWithBridge).not.toContain('allow-same-origin')
    expect(htmlWithBridge).toContain('blob:app://inspect/b-2')
    expect(htmlWithBridge).toContain('blob:app://inspect/b-3')

    // SVG with inspectBridge strips user <script> tags and injects ONLY host bridge blobs
    const svgUrls: string[] = []
    const svgWithBridge = buildSandboxedFrameSrcdoc(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="20" height="20"/></svg>',
      'svg',
      undefined,
      {
        rewriteInlineScripts: true,
        createScriptBlobUrl: () => `blob:app://svg-inspect/s-${svgUrls.length + 1}`,
        onBlobUrl: (url) => svgUrls.push(url),
        inspectBridge: { artboardId: 'svg-1', token: 'tok-svg' }
      }
    )
    expect(svgUrls).toEqual(['blob:app://svg-inspect/s-1', 'blob:app://svg-inspect/s-2'])
    expect(svgWithBridge).not.toContain('alert(1)')
    expect(svgWithBridge).not.toContain('allow-same-origin')
    expect(svgWithBridge).toContain('sandbox="allow-scripts"')
  })

  it('strips self-closing scripts, nested scripts, trailing-junk closing tags, event handlers, SMIL script animations, and javascript: URIs from SVG in inspect mode', () => {
    const hostileSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)" viewBox="0 0 100 100">',
      '  <script href="blob:evil-1" />',
      '  <script xlink:href="blob:evil-2" />',
      '  <script>alert("pair")</script foo>',
      '  <set attributeName="href" to="javascript:alert(3)" />',
      '  <animate attributeName="onload" values="alert(4)" />',
      '  <a href="javascript:alert(5)" xlink:href="  &#106;avascript:alert(6)">',
      '    <rect id="safe-rect" width="40" height="40" fill="#2b7fd9" onclick="alert(7)" onbegin="alert(8)" />',
      '  </a>',
      '</svg>'
    ].join('\n')

    const nestedSvg =
      '<svg xmlns="http://www.w3.org/2000/svg"><scr<script>ipt>alert(9)</script><circle cx="20" cy="20" r="10" onerror="alert(10)"/></svg>'

    for (const sanitize of [sanitizeSvgSourceForInspect, sanitizeSvgSourceFallback]) {
      const cleaned = sanitize(hostileSvg)
      expect(cleaned).not.toMatch(/<script\b/i)
      expect(cleaned).not.toMatch(/\bon(?:load|click|begin|error)\s*=/i)
      expect(cleaned).not.toMatch(/javascript:/i)
      expect(cleaned).not.toContain('blob:evil-1')
      expect(cleaned).not.toContain('blob:evil-2')
      expect(cleaned).not.toContain('alert("pair")')
      expect(cleaned).toContain('safe-rect')

      const cleanedNested = sanitize(nestedSvg)
      expect(cleanedNested).not.toMatch(/<script\b/i)
      expect(cleanedNested).not.toMatch(/\bonerror\s*=/i)
      expect(cleanedNested).not.toContain('<scr')
    }

    // End-to-end through buildSandboxedFrameSrcdoc with inspectBridge enabled
    const srcdoc = buildSandboxedFrameSrcdoc(hostileSvg, 'svg', undefined, {
      rewriteInlineScripts: true,
      createScriptBlobUrl: () => 'blob:app://svg-inspect/bridge',
      inspectBridge: { artboardId: 'svg-sec', token: 'tok-sec' }
    })
    expect(srcdoc).toContain('safe-rect')
    expect(srcdoc).not.toContain('onload=')
    expect(srcdoc).not.toContain('onclick=')
    expect(srcdoc).not.toContain('onbegin=')
    expect(srcdoc).not.toContain('javascript:')
    expect(srcdoc).not.toContain('blob:evil-1')
    expect(srcdoc).not.toContain('blob:evil-2')
    expect(srcdoc).toContain('blob:app://svg-inspect/bridge')
  })

  it('executes the generated inner inspect bridge script cleanly and emits valid select/escape postMessages', () => {
    const innerCode = buildInspectBridgeInnerScript('art-exec-1', 'tok-exec-999')
    const outerCode = buildInspectBridgeOuterRelayScript('art-exec-1', 'tok-exec-999')
    // Both scripts parse cleanly as valid JS syntax
    expect(() => new Function(innerCode)).not.toThrow()
    expect(() => new Function(outerCode)).not.toThrow()

    // Execute inner bridge against a real sandboxed jsdom iframe document
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    try {
      const iframeWin = iframe.contentWindow! as Window & typeof globalThis
      const iframeDoc = iframe.contentDocument!
      iframeDoc.open()
      iframeDoc.write(
        '<!doctype html><html><body><section id="card"><button class="cta">Launch App</button></section></body></html>'
      )
      iframeDoc.close()

      const posted: Array<{ msg: unknown; origin: string }> = []
      const fakeParent = {
        postMessage(msg: unknown, origin: string) {
          posted.push({ msg, origin })
        }
      }
      Object.defineProperty(iframeWin, 'parent', { configurable: true, value: fakeParent })

      // Run generated bridge inside iframe window
      const runner = new iframeWin.Function(innerCode)
      runner.call(iframeWin)

      const btn = iframeDoc.querySelector('button.cta')!
      btn.getBoundingClientRect = () =>
        ({
          left: 18,
          top: 42,
          width: 110,
          height: 36,
          right: 128,
          bottom: 78,
          x: 18,
          y: 42,
          toJSON: () => ({})
        }) as DOMRect

      const clickEvent = new iframeWin.MouseEvent('click', { bubbles: true, cancelable: true })
      btn.dispatchEvent(clickEvent)
      expect(clickEvent.defaultPrevented).toBe(true)

      const selectMsg = posted.find(
        (entry) => (entry.msg as { type?: string })?.type === 'select'
      )?.msg
      const validated = validateInspectBridgeMessage(
        { data: selectMsg, source: iframeWin },
        {
          expectedTokensByArtboardId: new Map([['art-exec-1', 'tok-exec-999']]),
          iframeWindowsByArtboardId: new Map([['art-exec-1', iframeWin]])
        }
      )
      expect(validated).toEqual({
        channel: TDS_CANVAS_INSPECT_CHANNEL,
        type: 'select',
        artboardId: 'art-exec-1',
        token: 'tok-exec-999',
        element: {
          artboardId: 'art-exec-1',
          selector: '#card > button.cta',
          tagName: 'button',
          textSnippet: 'Launch App',
          rect: { x: 18, y: 42, width: 110, height: 36 }
        }
      })

      // Pressing Escape inside the iframe forwards an authenticated escape message
      iframeDoc.dispatchEvent(
        new iframeWin.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
      const escapeMsg = posted.find(
        (entry) => (entry.msg as { type?: string })?.type === 'escape'
      )?.msg
      expect(
        validateInspectBridgeMessage(
          { data: escapeMsg, source: iframeWin },
          {
            expectedTokensByArtboardId: new Map([['art-exec-1', 'tok-exec-999']]),
            iframeWindowsByArtboardId: new Map([['art-exec-1', iframeWin]])
          }
        )
      ).toEqual({
        channel: TDS_CANVAS_INSPECT_CHANNEL,
        type: 'escape',
        artboardId: 'art-exec-1',
        token: 'tok-exec-999'
      })
    } finally {
      iframe.remove()
    }
  })

  it('formats structured element ask prompt with artboard device metadata and element details', () => {
    const frame = makeFrame({ title: 'Pricing Hero', deviceId: 'iphone-17-pro' })
    const prompt = formatElementAskPrompt(
      {
        artboardId: frame.id,
        selector: '#cta-btn',
        tagName: 'button',
        textSnippet: 'Upgrade Pro',
        rect: { x: 24, y: 640, width: 354, height: 48 },
        prompt: 'Increase vertical padding and make border radius pill-shaped'
      },
      frame
    )
    expect(prompt).toContain('Pricing Hero')
    expect(prompt).toContain('iPhone 17 Pro 402×874')
    expect(prompt).toContain('<button> (`#cta-btn`)')
    expect(prompt).toContain('(24px, 640px, 354×48px)')
    expect(prompt).toContain('"Upgrade Pro"')
    expect(prompt).toContain('Increase vertical padding and make border radius pill-shaped')
  })
})

describe('deferred-notes state machine, queue lifecycle, and encrypted session codec', () => {
  const sampleSelection: TdsCanvasSelectedElement = {
    artboardId: 'artboard-1',
    selector: 'section.hero > button.cta',
    tagName: 'button',
    textSnippet: 'Start Free Trial',
    rect: { x: 32, y: 420, width: 220, height: 44 }
  }

  it('routes idle asks immediately and routes busy or force-queued edits into deferred notes', () => {
    expect(
      resolveElementAskAction({
        selection: sampleSelection,
        prompt: '   ',
        agentBusy: false
      })
    ).toBeNull()

    const idle = resolveElementAskAction({
      selection: sampleSelection,
      prompt: 'Use subtle refraction shadow',
      agentBusy: false
    })
    expect(idle?.mode).toBe('ask')
    if (idle?.mode === 'ask') {
      expect(idle.payload).toMatchObject({
        artboardId: 'artboard-1',
        selector: 'section.hero > button.cta',
        tagName: 'button',
        prompt: 'Use subtle refraction shadow'
      })
    }

    const busy = resolveElementAskAction({
      selection: sampleSelection,
      prompt: 'Bump font weight to semibold',
      agentBusy: true,
      id: 'def-busy-1',
      createdAt: 1700000001000
    })
    expect(busy?.mode).toBe('defer')
    if (busy?.mode === 'defer') {
      expect(busy.note).toMatchObject({
        id: 'def-busy-1',
        artboardId: 'artboard-1',
        selector: 'section.hero > button.cta',
        prompt: 'Bump font weight to semibold',
        createdAt: 1700000001000
      })
    }

    const manualQueue = resolveElementAskAction({
      selection: sampleSelection,
      prompt: 'Queue even while idle',
      agentBusy: false,
      forceQueue: true,
      id: 'def-manual-1'
    })
    expect(manualQueue?.mode).toBe('defer')
  })

  it('consumes deferred notes only when idle and supports per-artboard and batch queue operations', () => {
    const frames = [
      makeFrame({ id: 'art-1', title: 'Home Screen', deviceId: 'iphone-17-pro' }),
      makeFrame({ id: 'art-2', title: 'Settings', deviceId: 'desktop-hd' })
    ]
    const n1 = createDeferredNote({
      id: 'q1',
      artboardId: 'art-1',
      selector: '#hero-h1',
      tagName: 'h1',
      textSnippet: 'Welcome',
      rect: { x: 16, y: 64, width: 320, height: 36 },
      prompt: 'Tighten letter spacing',
      createdAt: 100
    })
    const n2 = createDeferredNote({
      id: 'q2',
      artboardId: 'art-2',
      selector: 'nav > a:nth-of-type(2)',
      tagName: 'a',
      textSnippet: 'Billing',
      rect: { x: 20, y: 120, width: 90, height: 28 },
      prompt: 'Highlight active state',
      createdAt: 200
    })

    let queue = enqueueDeferredNote([], n1)
    queue = enqueueDeferredNote(queue, n2)
    expect(queue).toHaveLength(2)

    // Refuses to consume while agent is busy
    const busyAttempt = consumeDeferredNotes(queue, frames, { agentBusy: true })
    expect(busyAttempt.consumed).toBe(false)
    expect(busyAttempt.reason).toBe('agent-busy')
    expect(busyAttempt.remaining).toHaveLength(2)

    // Single-artboard consume leaves other artboard's queued note intact
    const singleConsume = consumeDeferredNotes(queue, frames, {
      agentBusy: false,
      artboardId: 'art-1'
    })
    expect(singleConsume.consumed).toBe(true)
    expect(singleConsume.payload.noteIds).toEqual(['q1'])
    expect(singleConsume.payload.prompt).toContain('Home Screen')
    expect(singleConsume.payload.prompt).toContain('#hero-h1')
    expect(singleConsume.payload.prompt).toContain('Tighten letter spacing')
    expect(singleConsume.remaining.map((n) => n.id)).toEqual(['q2'])

    // Full consume drains remaining notes cleanly
    const fullConsume = consumeDeferredNotes(singleConsume.remaining, frames, { agentBusy: false })
    expect(fullConsume.consumed).toBe(true)
    expect(fullConsume.payload.noteIds).toEqual(['q2'])
    expect(fullConsume.remaining).toEqual([])

    expect(formatDeferredNotesForAiPrompt([], frames)).toEqual({
      prompt: '',
      noteIds: [],
      notes: []
    })
    expect(removeDeferredNote(queue, 'q1').map((n) => n.id)).toEqual(['q2'])
    expect(removeDeferredNotesByIds(queue, ['q2']).map((n) => n.id)).toEqual(['q1'])
    expect(removeDeferredNotesForArtboard(queue, 'art-1').map((n) => n.id)).toEqual(['q2'])
  })

  it('round-trips deferred notes cleanly inside TdsCanvasNote wire records without polluting pin notes', () => {
    const frames = [makeFrame({ id: 'art-1', deviceId: 'iphone-17-pro' })]
    const pinNote: TdsCanvasNote = {
      id: 'pin-1',
      frameId: 'art-1',
      xRatio: 0.4,
      yRatio: 0.2,
      text: 'Standard pin note',
      resolved: false,
      createdAt: 10
    }
    const deferred = createDeferredNote({
      id: 'def-1',
      artboardId: 'art-1',
      selector: 'header > button.menu',
      tagName: 'button',
      textSnippet: 'Menu',
      rect: { x: 16, y: 20, width: 40, height: 40 },
      prompt: 'Switch icon to outline style',
      createdAt: 20
    })

    const encodedSingle = encodeDeferredNoteAsSessionNote(
      deferred,
      new Map(frames.map((f) => [f.id, f]))
    )
    expect(encodedSingle.id).toBe(`${DEFERRED_NOTE_ID_PREFIX}def-1`)
    expect(encodedSingle.text.startsWith(DEFERRED_NOTE_TEXT_PREFIX)).toBe(true)
    expect(encodedSingle.text.length).toBeLessThan(8192)
    expect(encodedSingle.xRatio).toBeGreaterThanOrEqual(0)
    expect(encodedSingle.xRatio).toBeLessThanOrEqual(1)

    const packed = packSessionNotesWithDeferred([pinNote], [deferred], frames)
    expect(packed).toHaveLength(2)

    // Corrupt encoded entry is safely dropped without leaking raw JSON into pin notes
    const corruptWire: TdsCanvasNote = {
      id: `${DEFERRED_NOTE_ID_PREFIX}bad`,
      frameId: 'art-1',
      xRatio: 0.5,
      yRatio: 0.5,
      text: `${DEFERRED_NOTE_TEXT_PREFIX}{not-valid-json`,
      resolved: false,
      createdAt: 30
    }

    const partitioned = partitionSessionNotes([...packed, corruptWire])
    expect(partitioned.pinNotes).toEqual([pinNote])
    expect(partitioned.deferredNotes).toEqual([deferred])
  })
})
