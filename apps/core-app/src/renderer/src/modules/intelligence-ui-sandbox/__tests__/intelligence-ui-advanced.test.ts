// @vitest-environment jsdom
import type {
  PartialSandboxUiState,
  SandboxUiFrameElementLike,
  SandboxUiSpec,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  parsePartialSandboxUiArgs,
  SANDBOX_UI_BRIDGE_CHANNEL
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import {
  applyIncrementalHtmlPatch,
  buildDivisionBoxDetachUrl,
  buildIncrementalStreamingShellSrcdoc,
  buildSandboxGuestBootstrapScript,
  buildSplitDiffRows,
  CoreBoxAiWidgetPinStore,
  createFinalSandboxDocument,
  createIntelligenceUiSandboxFactory,
  detectRasterMimeByMagicBytes,
  DivisionBoxDetachController,
  formatSandboxStateContextSummary,
  IncrementalSandboxArgsParser,
  inlineSafeRasterBytes,
  isAllowedSandboxLightboxImageSrc,
  isWorkspaceSafeImagePath,
  parseDivisionBoxDetachUrl,
  projectChartToCoreBoxWidget,
  projectOpenUiToCoreBoxWidget,
  projectSandboxSpecToCoreBoxWidget,
  rewriteSafeInlineEventHandlers,
  SANDBOX_MEDIA_MAX_INLINE_BYTES,
  SANDBOX_POOL_IDLE_SUSPEND_MS,
  SANDBOX_STATE_MAX_BYTES,
  SANDBOX_STATE_MAX_KEYS,
  SANDBOX_UI_INCREMENTAL_PATCH_MS,
  SandboxActionBridge,
  SandboxRemoteImageConsentStore,
  SandboxUiPersistentStateStore,
  SandboxUiPoolCoordinator
} from '../index'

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
  const event = new MessageEvent('message', { data, origin: 'null' })
  Object.defineProperty(event, 'source', { configurable: true, value: source })
  window.dispatchEvent(event)
}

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

function mockBlobsCapturingSources() {
  const sources: string[] = []
  let seq = 0
  const OrigBlob = globalThis.Blob
  const blobStub = vi.fn(function (parts?: BlobPart[], options?: BlobPropertyBag) {
    sources.push((parts ?? []).map((p) => String(p)).join(''))
    return new OrigBlob(parts, options)
  })
  vi.stubGlobal('Blob', blobStub)
  const createSpy = vi
    .spyOn(URL, 'createObjectURL')
    .mockImplementation(() => `blob:app://tuff/adv-${++seq}`)
  const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  const readLastNonce = (): string => {
    for (let i = sources.length - 1; i >= 0; i -= 1) {
      const m = /"nonce":"([^"]+)"/.exec(sources[i]!)
      if (m?.[1]) return m[1]
    }
    throw new Error('Could not find nonce in blob sources')
  }
  return {
    sources,
    createSpy,
    revokeSpy,
    readLastNonce,
    restore: () => vi.stubGlobal('Blob', OrigBlob)
  }
}

beforeEach(() => {
  document.documentElement.className = ''
  document.documentElement.removeAttribute('style')
  document.documentElement.removeAttribute('data-theme')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('L027: Track B incremental streaming DOM diff (zero 500ms srcdoc rebuild flicker)', () => {
  it('mounts streaming shell srcdoc ONCE across 20 deltas and applies patchHtml via postMessage', async () => {
    vi.useFakeTimers()
    const blobs = mockBlobsCapturingSources()
    const pool = new SandboxUiPoolCoordinator()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const specRef = ref<SandboxUiSpec | null>(null)
      const streamingRef = ref<PartialSandboxUiState | null>(null)

      const factory = createIntelligenceUiSandboxFactory({
        streamingMode: 'incremental',
        poolCoordinator: pool
      })
      const handle = scope.run(() =>
        factory({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: specRef,
          streaming: streamingRef
        })
      )!

      // Send 20 sequential incremental HTML streaming deltas
      let htmlAcc = ''
      for (let i = 1; i <= 20; i += 1) {
        htmlAcc += `<p data-key="row-${i}">Row ${i}</p>`
        streamingRef.value = parsePartialSandboxUiArgs(
          JSON.stringify({
            title: 'Live Stream',
            initialHeight: 320,
            css: '.row { padding: 4px; }',
            html: htmlAcc
          }),
          { generating: true }
        )
        await nextTick()
        vi.advanceTimersByTime(SANDBOX_UI_INCREMENTAL_PATCH_MS + 5)
      }

      // srcdoc mounted ONCE; remaining 19 chunks applied via patchHtml postMessage
      expect(handle.streamingSrcdocLoads.value).toBe(1)
      expect(handle.streamingPatchCount.value).toBeGreaterThanOrEqual(19)
      const patchCalls = contentWindow.postMessage.mock.calls.filter(
        ([msg]) => (msg as { type?: string }).type === 'patchHtml'
      )
      expect(patchCalls.length).toBeGreaterThanOrEqual(19)
    } finally {
      scope.stop()
      blobs.restore()
    }
  })

  it('morphs keyed DOM nodes preserving unchanged references, scroll position, and stripping scripts', () => {
    const root = document.createElement('div')
    applyIncrementalHtmlPatch(
      root,
      '<div data-key="a"><span id="keep">One</span></div><div data-key="b">Two</div>'
    )
    const keptNode = root.querySelector('#keep')!
    root.scrollTop = 120

    const stats = applyIncrementalHtmlPatch(
      root,
      '<div data-key="a"><span id="keep">One</span></div><div data-key="b">Two updated</div><script>alert(1)</script><button onclick="evil()">Safe</button>'
    )

    expect(root.querySelector('#keep')).toBe(keptNode)
    expect(root.scrollTop).toBe(120)
    expect(root.querySelector('script')).toBeNull()
    expect(root.querySelector('button')?.hasAttribute('onclick')).toBe(false)
    expect(stats.reused).toBeGreaterThan(0)
    expect(stats.durationMs).toBeLessThan(50)
  })
})

describe('L030: Offline visualization runtime blob injection & lifecycle', () => {
  it('injects requested offline library blob URLs after bootstrap and revokes 100% of them', () => {
    const blobs = mockBlobsCapturingSources()
    try {
      const built = createFinalSandboxDocument({
        spec: {
          title: 'Math + Chart',
          html: '<div id="app"></div>',
          jsFunctions: 'function boot() {}',
          jsExpressions: ['boot();'],
          libraries: ['echarts', 'katex']
        },
        theme: makeSampleTheme('dark'),
        nonce: 'nonce-lib-1'
      })

      expect(built.libraryBlobUrls).toHaveLength(2)
      const parsed = new DOMParser().parseFromString(built.srcdoc, 'text/html')
      const scripts = [...parsed.querySelectorAll('script')].map((s) => s.getAttribute('src'))
      expect(scripts).toEqual([
        built.bootstrapBlobUrl,
        built.libraryBlobUrls[0],
        built.libraryBlobUrls[1],
        built.userCodeBlobUrl
      ])

      built.revoke()
      expect(blobs.revokeSpy).toHaveBeenCalledTimes(4)
    } finally {
      blobs.restore()
    }
  })
})

describe('L031: Persistent widget state across virtualization/reloads & multi-turn context summary', () => {
  it('persists guestState with 300ms debounce, restores across remounts, scrubs secrets, and enforces bounds', async () => {
    vi.useFakeTimers()
    const backing = new Map<string, string>()
    const adapter = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v)
      },
      removeItem: (k: string) => {
        backing.delete(k)
      }
    }
    const store = new SandboxUiPersistentStateStore({ storage: adapter, debounceMs: 300 })
    const stateScope = { conversationId: 'conv-1', messageId: 'msg-1', toolCallId: 'call-1' }

    const blobs = mockBlobsCapturingSources()
    const pool = new SandboxUiPoolCoordinator()
    const onSendPrompt = vi.fn().mockResolvedValue(undefined)

    // Mount 1: guest writes state and sends prompt with attachState
    const scope1 = effectScope()
    const { frame: frame1, contentWindow: win1 } = makeFakeFrame()
    const factory = createIntelligenceUiSandboxFactory({
      stateScope,
      stateStore: store,
      poolCoordinator: pool
    })
    const handle1 = scope1.run(() =>
      factory({
        frame: ref<SandboxUiFrameElementLike | null>(frame1),
        spec: ref<SandboxUiSpec | null>({ title: 'Budget Planner', html: '<p>Calc</p>' }),
        handlers: { onSendPrompt }
      })
    )!
    const nonce1 = blobs.readLastNonce()
    dispatchMessageFrom(win1, {
      channel: SANDBOX_UI_BRIDGE_CHANNEL,
      nonce: nonce1,
      type: 'state',
      key: 'rate',
      value: 4.25
    })
    dispatchMessageFrom(win1, {
      channel: SANDBOX_UI_BRIDGE_CHANNEL,
      nonce: nonce1,
      type: 'sendPrompt',
      text: 'Explain this scenario',
      requestId: 'r-ctx',
      state: { rate: 4.25, apiKey: 'sk-1234567890abcdefghijklmnop' }
    })
    await Promise.resolve()

    expect(onSendPrompt).toHaveBeenCalledTimes(1)
    const sentPrompt = onSendPrompt.mock.calls[0]?.[0] as string
    expect(sentPrompt).toContain('Explain this scenario')
    expect(sentPrompt).toContain('4.25')
    expect(sentPrompt).not.toContain('sk-1234567890')

    // Debounced flush writes to persistent adapter
    expect(backing.size).toBe(0)
    vi.advanceTimersByTime(310)
    expect(backing.size).toBe(1)
    scope1.stop()

    // Remount after virtual scroll unmount using a fresh store reading from same backing storage
    const reloadedStore = new SandboxUiPersistentStateStore({ storage: adapter, debounceMs: 300 })
    const scope2 = effectScope()
    const { frame: frame2 } = makeFakeFrame()
    const factory2 = createIntelligenceUiSandboxFactory({
      stateScope,
      stateStore: reloadedStore,
      poolCoordinator: pool
    })
    const handle2 = scope2.run(() =>
      factory2({
        frame: ref<SandboxUiFrameElementLike | null>(frame2),
        spec: ref<SandboxUiSpec | null>({ title: 'Budget Planner', html: '<p>Calc</p>' })
      })
    )!
    expect(handle2.getStateSnapshot()).toEqual({ rate: 4.25 })

    // Verify 32 KiB and 64-key caps & prototype key rejection
    const oversized: Record<string, unknown> = {
      ['__proto__']: 'bad',
      huge: 'x'.repeat(SANDBOX_STATE_MAX_BYTES + 100)
    }
    for (let i = 0; i < SANDBOX_STATE_MAX_KEYS + 10; i += 1) {
      oversized[`k${i}`] = i
    }
    const res = reloadedStore.replace('bounds-test', oversized)
    expect(Object.keys(res.state).length).toBeLessThanOrEqual(SANDBOX_STATE_MAX_KEYS)
    expect(Object.prototype.hasOwnProperty.call(res.state, '__proto__')).toBe(false)
    expect(res.droppedKeys).toContain('huge')
    expect(formatSandboxStateContextSummary('Plan', { apiToken: 'secret', rate: 5 })).not.toContain(
      'secret'
    )

    expect(handle1.getStateSnapshot()).toEqual({ rate: 4.25 })
    scope2.stop()
    blobs.restore()
  })
})

describe('L032: Structured invokeAction RPC with ToolGateway capability gating & audit log', () => {
  it('blocks undeclared or unactivated actions, forces fresh confirmation on write/execute (no remember), and logs audit events', async () => {
    const confirmAction = vi.fn(async (req) => ({
      approved: req.action.id !== 'denied_write',
      remember: true
    }))
    const executeAction = vi.fn(async (action, args) => ({
      executed: action.capability,
      received: args
    }))
    const bridge = new SandboxActionBridge({
      cardTitle: 'Deploy Board',
      declaredActions: [
        { id: 'refresh_status', capability: 'workspace.read', risk: 'read' },
        { id: 'write_config', capability: 'workspace.write', risk: 'write' },
        { id: 'denied_write', capability: 'workspace.delete', risk: 'execute' }
      ],
      confirmAction,
      executeAction
    })

    // Undeclared action -> blocked
    const undeclared = await bridge.invoke({
      requestId: 'a1',
      actionId: 'shell_exec',
      userActivated: true
    })
    expect(undeclared.ok).toBe(false)
    expect(undeclared.errorCode).toBe('NOT_DECLARED')

    // Missing userActivation -> blocked
    const noGesture = await bridge.invoke({
      requestId: 'a2',
      actionId: 'refresh_status',
      userActivated: false
    })
    expect(noGesture.ok).toBe(false)
    expect(noGesture.errorCode).toBe('NOT_USER_ACTIVATED')

    // Read action confirms once and remembers when approved with remember=true
    const r1 = await bridge.invoke({
      requestId: 'a3',
      actionId: 'refresh_status',
      args: { target: 'ci' },
      userActivated: true
    })
    expect(r1.ok).toBe(true)
    expect(confirmAction).toHaveBeenCalledTimes(1)
    expect(confirmAction.mock.calls[0]?.[0]?.allowRemember).toBe(true)

    const r2 = await bridge.invoke({
      requestId: 'a4',
      actionId: 'refresh_status',
      args: { target: 'ci' },
      userActivated: true
    })
    expect(r2.ok).toBe(true)
    expect(confirmAction).toHaveBeenCalledTimes(1) // remembered for read

    // Write action MUST NOT allow remember and MUST confirm every single time
    const w1 = await bridge.invoke({
      requestId: 'a5',
      actionId: 'write_config',
      args: { key: 'x' },
      userActivated: true
    })
    const w2 = await bridge.invoke({
      requestId: 'a6',
      actionId: 'write_config',
      args: { key: 'y' },
      userActivated: true
    })
    expect(w1.ok).toBe(true)
    expect(w2.ok).toBe(true)
    expect(confirmAction).toHaveBeenCalledTimes(3)
    expect(confirmAction.mock.calls[1]?.[0]?.allowRemember).toBe(false)
    expect(confirmAction.mock.calls[2]?.[0]?.allowRemember).toBe(false)

    // Denied action returns USER_DENIED
    const d1 = await bridge.invoke({
      requestId: 'a7',
      actionId: 'denied_write',
      userActivated: true
    })
    expect(d1.ok).toBe(false)
    expect(d1.errorCode).toBe('USER_DENIED')

    // Audit events use agent-tool-audit/v1
    const audits = bridge.getAuditEvents()
    expect(audits.length).toBeGreaterThanOrEqual(6)
    expect(audits.every((e) => e.schema === 'agent-tool-audit/v1')).toBe(true)
  })
})

describe('L033: userActivation gate, burst tripwire, and full form inline event rewriting', () => {
  it('enforces userActivation in bootstrap script, rewrites onclick/oninput/onchange/onsubmit safely, and trips on burst abuse', () => {
    const script = buildSandboxGuestBootstrapScript({
      nonce: 'n-sec',
      initialTheme: makeSampleTheme('light'),
      hasUserScript: true,
      declaredClickFunctions: ['onNameInput', 'onSelectChange', 'onFormSubmit'],
      declaredActionIds: ['refresh_status'],
      enforceUserActivation: true
    })
    expect(script).toContain('Navigator.prototype')
    expect(script).toContain("'userActivation'")
    expect(script).toContain('requireUserActivation')
    expect(script).toContain('invokeAction')
    expect(script).toContain('data-tuff-input-fn')
    expect(script).toContain('data-tuff-change-fn')
    expect(script).toContain('data-tuff-submit-fn')

    const declared = new Set(['onNameInput', 'onSelectChange', 'onFormSubmit'])
    const html = [
      '<form onsubmit="onFormSubmit(event)">',
      '  <input oninput="onNameInput(this)" onchange="onSelectChange(1)" />',
      '  <button onclick="alert(1)">Unsafe</button>',
      '</form>'
    ].join('\n')
    const rewritten = rewriteSafeInlineEventHandlers(html, declared)
    expect(rewritten).toContain('data-tuff-submit-fn="onFormSubmit"')
    expect(rewritten).toContain('data-tuff-input-fn="onNameInput"')
    expect(rewritten).toContain('data-tuff-change-fn="onSelectChange"')
    expect(rewritten).toContain('onclick="alert(1)"')

    // Burst activationBlocked messages trip host into blocked state
    const blobs = mockBlobsCapturingSources()
    const pool = new SandboxUiPoolCoordinator()
    const scope = effectScope()
    try {
      const { frame, contentWindow } = makeFakeFrame()
      const factory = createIntelligenceUiSandboxFactory({ poolCoordinator: pool })
      const handle = scope.run(() =>
        factory({
          frame: ref<SandboxUiFrameElementLike | null>(frame),
          spec: ref<SandboxUiSpec | null>({ html: '<p>Test</p>' })
        })
      )!
      const nonce = blobs.readLastNonce()
      for (let i = 0; i < 5; i += 1) {
        dispatchMessageFrom(contentWindow, {
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce,
          type: 'activationBlocked',
          api: 'sendPrompt'
        })
      }
      expect(handle.status.value).toBe('blocked')
      expect(handle.srcdoc.value).toBe('')
    } finally {
      scope.stop()
      blobs.restore()
    }
  })
})

describe('L034: Safe media resource inlining, path confinement, and remote image consent', () => {
  it('validates raster magic bytes, rejects traversal/.ssh/oversized/SVG, and gates remote https images by consent', () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1
    ])
    expect(detectRasterMimeByMagicBytes(pngHeader)).toBe('image/png')
    const inlined = inlineSafeRasterBytes(pngHeader)
    expect(inlined.ok).toBe(true)
    if (inlined.ok) {
      expect(inlined.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    }

    // Reject SVG/HTML masquerading as binary
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(detectRasterMimeByMagicBytes(svgBytes)).toBeNull()
    expect(inlineSafeRasterBytes(svgBytes).ok).toBe(false)

    // Reject > 4 MiB image
    const oversized = new Uint8Array(SANDBOX_MEDIA_MAX_INLINE_BYTES + 16)
    oversized.set(pngHeader)
    expect(inlineSafeRasterBytes(oversized).ok).toBe(false)

    // Path confinement & sensitive path blocking
    expect(isWorkspaceSafeImagePath('assets/chart.png', '/workspace/demo').allowed).toBe(true)
    expect(isWorkspaceSafeImagePath('../../etc/passwd', '/workspace/demo').allowed).toBe(false)
    expect(isWorkspaceSafeImagePath('.ssh/id_rsa', '/workspace/demo').allowed).toBe(false)

    // Remote image consent gating
    const consent = new SandboxRemoteImageConsentStore()
    const remoteUrl = 'https://cdn.example.com/report.png'
    expect(
      isAllowedSandboxLightboxImageSrc(remoteUrl, { consentStore: consent, sessionId: 's1' })
    ).toBe(false)
    expect(
      isAllowedSandboxLightboxImageSrc('data:image/svg+xml,<svg/>', { consentStore: consent })
    ).toBe(false)
    expect(
      isAllowedSandboxLightboxImageSrc('blob:app://tuff/chart-1', { consentStore: consent })
    ).toBe(true)

    consent.allowOnce(remoteUrl)
    expect(
      isAllowedSandboxLightboxImageSrc(remoteUrl, { consentStore: consent, sessionId: 's1' })
    ).toBe(true)
  })
})

describe('L036 + L037: DivisionBox detach & CoreBox declarative widget pinning', () => {
  it('enforces host-only DivisionBox detach, 5-session LRU eviction, bidirectional state sync, and zero leaked listeners', async () => {
    const store = new SandboxUiPersistentStateStore({ storage: null, debounceMs: 0 })
    const synced: Array<{ sessionId: string; state: Record<string, unknown> }> = []
    const closed: string[] = []
    const controller = new DivisionBoxDetachController({
      stateStore: store,
      maxSessions: 5,
      transport: {
        syncStateToWindow: (sessionId, state) => {
          synced.push({ sessionId, state })
        },
        closeFloatingWindow: (sessionId) => {
          closed.push(sessionId)
        }
      }
    })

    // Reject non-host origin
    const denied = await controller.detach({
      origin: 'guest',
      conversationId: 'c1',
      messageId: 'm1',
      toolCallId: 'p1',
      title: 'Calc',
      spec: { html: '<p>Calc</p>' }
    })
    expect(denied.ok).toBe(false)

    const url = buildDivisionBoxDetachUrl({
      conversationId: 'c1',
      messageId: 'm1',
      toolCallId: 'p1'
    })
    expect(parseDivisionBoxDetachUrl(url)).toEqual({
      conversationId: 'c1',
      messageId: 'm1',
      toolCallId: 'p1'
    })

    // Detach 6 cards -> max 5 active, oldest evicted
    let firstSessionId = ''
    for (let i = 1; i <= 6; i += 1) {
      const res = await controller.detach({
        origin: 'host',
        conversationId: 'c1',
        messageId: `m${i}`,
        toolCallId: `p${i}`,
        title: `Card ${i}`,
        spec: { html: `<p>${i}</p>` }
      })
      expect(res.ok).toBe(true)
      if (i === 1 && res.ok) firstSessionId = res.session.sessionId
    }
    expect(controller.listActive()).toHaveLength(5)
    expect(closed).toContain(firstSessionId)

    // Bidirectional state sync from floating window back to store
    const activeSession = controller.listActive()[0]!
    expect(controller.applyStateFromFloatingWindow(activeSession.sessionId, 'zoom', 1.5)).toBe(true)
    expect(store.get(activeSession.stateKey)).toEqual({ zoom: 1.5 })
    expect(synced.some((item) => item.state.zoom === 1.5)).toBe(true)

    await controller.closeAll()
    expect(controller.listActive()).toHaveLength(0)
    expect(controller.getActiveListenerCount()).toBe(0)
  })

  it('projects Chart/OpenUI/Sandbox cards onto zero-iframe CoreBox widgets with 4-card cap and privacy masking', () => {
    const store = new CoreBoxAiWidgetPinStore()
    const chartBody = projectChartToCoreBoxWidget({
      type: 'line',
      title: 'MRR',
      labels: ['Jan', 'Feb', 'Mar'],
      series: [{ name: 'MRR', values: [100, 120, 145] }]
    })
    expect(chartBody.kind).toBe('sparkline')
    expect(chartBody.trend).toBe('up')

    const openUiBody = projectOpenUiToCoreBoxWidget('root = MetricCard("ARR", "$1.4M")')
    expect(openUiBody).toEqual({ kind: 'metric', title: 'ARR', primaryValue: '$1.4M' })

    const sandboxBody = projectSandboxSpecToCoreBoxWidget(
      { title: 'Sim', html: '<div/>' },
      { rpm: 3200 }
    )
    expect(sandboxBody.kind).toBe('list')

    // Non-host rejected
    expect(
      store.pin({
        origin: 'guest',
        conversationId: 'c1',
        messageId: 'm1',
        toolCallId: 't1',
        body: chartBody
      }).ok
    ).toBe(false)

    // Pin 5 cards -> capped at 4 with oldest replaced, 0 iframes, 0 timers
    for (let i = 1; i <= 5; i += 1) {
      const pinned = store.pin({
        origin: 'host',
        conversationId: 'c1',
        messageId: `m${i}`,
        toolCallId: `t${i}`,
        body: { ...chartBody, title: `KPI ${i}` }
      })
      expect(pinned.ok).toBe(true)
      if (pinned.ok) {
        expect(pinned.card.iframeCount).toBe(0)
        expect(pinned.card.activeTimerCount).toBe(0)
      }
    }
    expect(store.list()).toHaveLength(4)
    expect(store.list()[0]?.title).toBe('KPI 2')

    // Privacy masking works
    const id = store.list()[0]!.id
    expect(store.setPrivacyMask(id, true)).toBe(true)
    expect(store.list()[0]?.body.privacyMasked).toBe(true)
  })
})

describe('L047 + L048 + L049: Split Diff, 20-card Pool Coordinator & Incremental Args Memoization', () => {
  it('enforces single shared theme MutationObserver, <=4 active iframes across 20 cards, and 15s offscreen suspension', () => {
    vi.useFakeTimers()
    const blobs = mockBlobsCapturingSources()
    const pool = new SandboxUiPoolCoordinator({
      maxActiveFrames: 4,
      idleSuspendMs: SANDBOX_POOL_IDLE_SUSPEND_MS
    })
    const scopes: Array<ReturnType<typeof effectScope>> = []
    const handles: Array<ReturnType<ReturnType<typeof createIntelligenceUiSandboxFactory>>> = []
    const wins: Array<ReturnType<typeof makeFakeFrame>['contentWindow']> = []

    try {
      for (let i = 0; i < 20; i += 1) {
        vi.advanceTimersByTime(10)
        const s = effectScope()
        const { frame, contentWindow } = makeFakeFrame()
        const factory = createIntelligenceUiSandboxFactory({ poolCoordinator: pool })
        const h = s.run(() =>
          factory({
            frame: ref<SandboxUiFrameElementLike | null>(frame),
            spec: ref<SandboxUiSpec | null>({
              title: `Card ${i}`,
              initialHeight: 300,
              html: `<p>${i}</p>`
            })
          })
        )!
        scopes.push(s)
        handles.push(h)
        wins.push(contentWindow)
      }

      // Single global MutationObserver across all 20 cards
      expect(pool.getThemeObserverMountCount()).toBe(1)
      // Hard concurrent active iframe cap <= 4
      expect(pool.getActiveCount()).toBeLessThanOrEqual(4)
      expect(handles.filter((h) => !h.suspended.value)).toHaveLength(4)

      // Mark the latest active card ready so readyTimer does not expire before the 15s idle window
      const activeHandle = handles[handles.length - 1]!
      const activeWin = wins[wins.length - 1]!
      dispatchMessageFrom(activeWin, {
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce: blobs.readLastNonce(),
        type: 'ready'
      })
      expect(activeHandle.status.value).toBe('ready')
      expect(activeHandle.suspended.value).toBe(false)

      // Offscreen suspension after 15s preserves cached height and clears srcdoc
      activeHandle.reportVisibility(false)
      vi.advanceTimersByTime(SANDBOX_POOL_IDLE_SUSPEND_MS + 50)
      expect(activeHandle.suspended.value).toBe(true)
      expect(activeHandle.srcdoc.value).toBe('')
      expect(activeHandle.height.value).toBe(300)

      // Returning into viewport wakes immediately with zero height shift
      activeHandle.reportVisibility(true)
      expect(activeHandle.suspended.value).toBe(false)
      expect(activeHandle.srcdoc.value).toContain('Card 19')
      expect(activeHandle.height.value).toBe(300)
    } finally {
      for (const s of scopes) s.stop()
      blobs.restore()
    }
  })

  it('memoizes unchanged streaming args and converts unified diffs into paired Split Diff rows', () => {
    const parser = new IncrementalSandboxArgsParser()
    const chunk = '{"title":"Perf","css":".a{}","html":"<div>Hi'
    const first = parser.parse(chunk, { generating: true })
    const second = parser.parse(chunk, { generating: true })
    expect(second).toBe(first)
    expect(parser.getStats()).toEqual({ parseCount: 1, cacheHitCount: 1 })

    const diff = [
      '@@ -10,3 +10,3 @@',
      ' const a = 1',
      '-const b = 2',
      '+const b = 3',
      ' return a + b'
    ].join('\n')
    const rows = buildSplitDiffRows(diff)
    expect(rows).toHaveLength(3)
    expect(rows[1]).toEqual({
      leftLineNumber: 11,
      leftText: 'const b = 2',
      leftKind: 'removed',
      rightLineNumber: 11,
      rightText: 'const b = 3',
      rightKind: 'added'
    })
  })

  it('Pass 3 security: snapshots native userActivation getters, gates tuffUI.copy, and sanitizes streaming shell initialBody', () => {
    const bootstrap = buildSandboxGuestBootstrapScript({
      nonce: 'nonce-sec-1',
      initialTheme: { appearance: 'dark', reducedMotion: false, vars: {} },
      hasUserScript: true,
      declaredActionIds: ['run_audit'],
      enforceUserActivation: true
    })

    // Bootstrap snapshots native Navigator.prototype.userActivation + UserActivation.prototype.isActive + Function.prototype.call
    expect(bootstrap).toContain(
      "Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation')"
    )
    expect(bootstrap).toContain(
      "Object.getOwnPropertyDescriptor(UserActivation.prototype, 'isActive')"
    )
    expect(bootstrap).toContain('Function.prototype.call')
    // tuffUI.copy enforces requireUserActivation('copy')
    expect(bootstrap).toContain("requireUserActivation('copy')")

    // Streaming shell strips dangerous tags & inline handlers from initialBody before first patchHtml
    const partialState = parsePartialSandboxUiArgs(
      JSON.stringify({
        title: 'Safe Stream',
        css: '.a { color: inherit; }',
        html: '<div>Hello</div><meta http-equiv="refresh" content="0;url=https://evil.example"><iframe src="https://evil.example"></iframe><object data="x"></object><embed src="y"><base href="https://evil.example"><form action="https://evil.example"><button onclick="steal()">Go</button></form>'
      }),
      { generating: true }
    )
    const shell = buildIncrementalStreamingShellSrcdoc(
      partialState,
      { appearance: 'dark', reducedMotion: false, vars: {} },
      'blob:morph-test'
    )
    expect(shell).toContain('<div>Hello</div>')
    expect(shell).not.toContain('http-equiv="refresh"')
    expect(shell).not.toContain('<iframe')
    expect(shell).not.toContain('<object')
    expect(shell).not.toContain('<embed')
    expect(shell).not.toContain('<base')
    expect(shell).not.toContain('<form')
    expect(shell).not.toContain('onclick=')
  })
})
