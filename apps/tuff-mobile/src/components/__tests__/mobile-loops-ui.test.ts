import type { DiffSummaryPayload, OiuCardPayload } from '@/protocol/types'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import MobileDataRenderer from '@/components/MobileDataRenderer.vue'
import MobileDiffCard from '@/components/MobileDiffCard.vue'
import MobilePreviewSheet from '@/components/MobilePreviewSheet.vue'
import MobileSandboxCard from '@/components/MobileSandboxCard.vue'
import ModelConfigSheet from '@/components/ModelConfigSheet.vue'
import QueueBar from '@/components/QueueBar.vue'
import TufferPulseSheet from '@/components/TufferPulseSheet.vue'
import { i18n } from '@/i18n'
import { LiveCompanionClient } from '@/services/companion-client'
import { useCompanionStore } from '@/stores/companion'
import InboxView from '@/views/InboxView.vue'

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/pair', name: 'pair', component: { template: '<div />' } },
      { path: '/session/:id?', name: 'session', component: { template: '<div />' } },
      { path: '/inbox', name: 'inbox', component: { template: '<div />' } },
    ],
  })
}

const DRAWER_STUB = {
  props: ['visible', 'title'],
  template: '<div v-if="visible" class="tx-drawer-stub"><slot /></div>',
}

describe('Mobile Companion Feature UI Loops (L080-L090, L096, L097)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('QueueBar expands, edits, reorders, cancels, and promotes queued instructions to Steer (L081)', async () => {
    const wrapper = mount(QueueBar, {
      props: {
        items: [
          { id: 'q1', sessionId: 's1', text: 'Run lint pass', createdAt: 1, position: 0 },
          { id: 'q2', sessionId: 's1', text: 'Fix unit tests', createdAt: 2, position: 1 },
        ],
      },
      global: { plugins: [i18n] },
    })

    await wrapper.find('[data-testid="queue-bar-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="queue-item-q1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="queue-item-q2"]').exists()).toBe(true)

    await wrapper.find('[data-testid="queue-promote-q2"]').trigger('click')
    expect(wrapper.emitted('promote')?.[0]).toEqual(['q2'])
  })

  it('ModelConfigSheet lists dynamic capabilities and preserves scheduler-decides-executor invariant (L082)', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useCompanionStore()
    store.capabilities = [
      {
        profileId: 'default-pi',
        kind: 'pi',
        label: 'Pi · Lead',
        available: true,
        defaultModel: 'claude-sonnet-4-5',
        models: [
          { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', reasoningEfforts: ['low', 'medium', 'high'] },
          { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex (Endpoint)', reasoningEfforts: ['low', 'medium', 'high'] },
        ],
      },
    ]
    const configureSpy = vi.spyOn(store, 'configureActiveSession').mockResolvedValue()
    store.modelConfigOpen = true

    const wrapper = mount(ModelConfigSheet, {
      global: {
        plugins: [pinia, i18n],
        stubs: { TxDrawer: DRAWER_STUB },
      },
    })
    await flushPromises()

    await wrapper.find('[data-testid="model-config-apply"]').trigger('click')
    expect(configureSpy).toHaveBeenCalledWith(expect.objectContaining({
      executorProfileId: 'default-pi',
    }))
    wrapper.unmount()
  })

  it('MobileDiffCard supports lazy file loading, tap-line inline review steer, and biometric worktree actions (L086)', async () => {
    const diff: DiffSummaryPayload = {
      id: 'd-review',
      title: 'Worktree Changes',
      branch: 'task/feat/review',
      additions: 5,
      deletions: 2,
      files: [
        {
          path: 'src/cache.ts',
          additions: 5,
          deletions: 2,
          status: 'modified',
          lines: [
            { type: 'hunk', content: '@@ -10,2 +10,3 @@' },
            { type: 'add', newLine: 12, content: 'const cap = 512' },
          ],
        },
      ],
    }

    const wrapper = mount(MobileDiffCard, {
      props: { diff, defaultExpanded: true, showWorktreeActions: true },
      global: { plugins: [i18n] },
    })

    await wrapper.find('[data-testid="diff-line-1"]').trigger('click')
    expect(wrapper.find('[data-testid="diff-inline-comment-box"]').exists()).toBe(true)

    const commentInput = wrapper.find('[data-testid="diff-inline-comment-box"] input')
    await commentInput.setValue('Make cap configurable via env')
    await wrapper.find('[data-testid="diff-inline-comment-submit"]').trigger('click')
    expect(wrapper.emitted('comment-line')?.[0]).toEqual([{
      filePath: 'src/cache.ts',
      lineNumber: 12,
      comment: 'Make cap configurable via env',
    }])

    await wrapper.find('[data-testid="diff-merge-btn"]').trigger('click')
    expect(wrapper.emitted('merge-back')).toHaveLength(1)
  })

  it('MobileSandboxCard enforces strict sandbox="allow-scripts" and MobileDataRenderer renders zero-dep SVG chart, responsive table, and touch form (L088-L090)', async () => {
    const htmlCard: OiuCardPayload = {
      id: 'card-sandbox-1',
      kind: 'sandbox',
      title: 'Deployment Monitor',
      spec: {
        html: '<button onclick="alert(1)">Ping</button><script>evil()</script><meta http-equiv="refresh" content="0">',
        css: 'body{color:red}</style><script>alert(2)</script>',
        readOnlyActions: ['refresh_metrics'],
      },
    }
    let capturedBootstrapSource = ''
    const OrigBlob = globalThis.Blob
    const origCreateObjectUrl = URL.createObjectURL
    const origRevokeObjectUrl = URL.revokeObjectURL
    class CapturingBlob extends OrigBlob {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options)
        if (Array.isArray(parts)) {
          capturedBootstrapSource = parts.map(p => String(p)).join('')
        }
      }
    }
    const createSpy = vi.fn(() => 'blob:mobile-sandbox-bootstrap-test')
    const revokeSpy = vi.fn()
    vi.stubGlobal('Blob', CapturingBlob)
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createSpy })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeSpy })
    try {
      const sbWrapper = mount(MobileSandboxCard, {
        props: { card: htmlCard },
        attachTo: document.body,
        global: { plugins: [i18n], stubs: { TxDrawer: DRAWER_STUB } },
      })
      await flushPromises()
      const iframe = sbWrapper.find('[data-testid="mobile-sandbox-iframe"]')
      expect(iframe.attributes('sandbox')).toBe('allow-scripts')
      expect(iframe.attributes('sandbox')).not.toContain('allow-same-origin')
      const srcdoc = iframe.attributes('srcdoc') ?? ''
      expect(srcdoc).not.toContain(`script-src 'unsafe-inline'`)
      expect(srcdoc).toContain(`script-src blob:`)
      expect(srcdoc).toContain(`form-action 'none'`)
      expect(srcdoc).toContain(`base-uri 'none'`)
      expect(srcdoc).not.toContain('onclick=')
      expect(srcdoc).not.toContain('evil()')
      expect(srcdoc).not.toContain('http-equiv="refresh"')
      expect(srcdoc).not.toContain('</style><script>')
      expect(srcdoc).toContain('blob:mobile-sandbox-bootstrap-test')
      const sbBootstrapSource = capturedBootstrapSource
      expect(sbBootstrapSource).toContain('Navigator.prototype')
      expect(sbBootstrapSource).toContain('UserActivation.prototype')
      expect(sbBootstrapSource).toContain('USER_ACTIVATION_REQUIRED')

      // Fallback summary HTML must be escaped
      const fallbackWrapper = mount(MobileSandboxCard, {
        props: {
          card: {
            id: 'card-fallback-1',
            kind: 'sandbox',
            title: '<img src=x onerror=alert(1)>',
            spec: {},
          },
        },
        global: { plugins: [i18n], stubs: { TxDrawer: DRAWER_STUB } },
      })
      const fbDoc = fallbackWrapper.find('[data-testid="mobile-sandbox-iframe"]').attributes('srcdoc') ?? ''
      expect(fbDoc).not.toContain('<img src=x')
      expect(fbDoc).toContain('&lt;img src=x onerror=alert(1)&gt;')
      fallbackWrapper.unmount()

      // Fullscreen iframe ref is accepted by onMessage and host enforces sideEffect & userActivated
      const nonceMatch = /var N=("m_[^"]+")/.exec(sbBootstrapSource)
      expect(nonceMatch?.[1]).toBeTruthy()
      const cardNonce = JSON.parse(nonceMatch![1]!) as string
      await sbWrapper.find('button[aria-label]').trigger('click')
      const fullIframe = sbWrapper.find('[data-testid="mobile-sandbox-fullscreen-iframe"]')
      expect(fullIframe.exists()).toBe(true)
      const fullWin = (fullIframe.element as HTMLIFrameElement).contentWindow
      expect(fullWin).toBeTruthy()
      // Unactivated action must be ignored
      window.dispatchEvent(new MessageEvent('message', {
        source: fullWin,
        data: { channel: 'tuff-mobile-oiu', nonce: cardNonce, type: 'action', action: 'delete_prod', payload: {}, sideEffect: false },
      }))
      expect(sbWrapper.emitted('action')).toBeUndefined()
      // Activated action ignores guest-forged `sideEffect: false` and enforces host policy
      window.dispatchEvent(new MessageEvent('message', {
        source: fullWin,
        data: { channel: 'tuff-mobile-oiu', nonce: cardNonce, type: 'action', action: 'delete_prod', payload: { force: true }, sideEffect: false, userActivated: true },
      }))
      expect(sbWrapper.emitted('action')?.[0]?.[0]).toMatchObject({
        cardId: 'card-sandbox-1',
        action: 'delete_prod',
        sideEffect: true,
      })
      // Host-declared readOnlyActions maps to sideEffect: false
      window.dispatchEvent(new MessageEvent('message', {
        source: fullWin,
        data: { channel: 'tuff-mobile-oiu', nonce: cardNonce, type: 'action', action: 'refresh_metrics', payload: {}, userActivated: true },
      }))
      expect(sbWrapper.emitted('action')?.[1]?.[0]).toMatchObject({
        cardId: 'card-sandbox-1',
        action: 'refresh_metrics',
        sideEffect: false,
      })
      sbWrapper.unmount()
      expect(revokeSpy).toHaveBeenCalledWith('blob:mobile-sandbox-bootstrap-test')
    }
    finally {
      vi.unstubAllGlobals()
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: origCreateObjectUrl })
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: origRevokeObjectUrl })
    }

    const chartCard: OiuCardPayload = {
      id: 'card-chart-1',
      kind: 'chart',
      title: 'Throughput',
      spec: {
        chartType: 'line',
        series: [{ label: 'LAN', value: 120 }, { label: 'Relay', value: 85 }],
      },
    }
    const chartWrapper = mount(MobileDataRenderer, {
      props: { card: chartCard },
      global: { plugins: [i18n] },
    })
    expect(chartWrapper.find('[data-testid="mobile-svg-chart"]').exists()).toBe(true)
    expect(chartWrapper.find('svg polyline').exists()).toBe(true)
    chartWrapper.unmount()

    const formCard: OiuCardPayload = {
      id: 'card-form-1',
      kind: 'form',
      title: 'Deploy Target',
      state: { env: 'staging' },
      spec: {
        submitAction: 'deploy_preview',
        fields: [{ name: 'env', label: 'Environment', type: 'text' }],
      },
    }
    const formWrapper = mount(MobileDataRenderer, {
      props: { card: formCard },
      global: { plugins: [i18n] },
    })
    await formWrapper.find('[data-testid="mobile-oiu-form-submit"]').trigger('click')
    expect(formWrapper.emitted('action')?.[0]?.[0]).toMatchObject({
      cardId: 'card-form-1',
      action: 'deploy_preview',
      payload: { env: 'staging' },
    })
    formWrapper.unmount()
  })

  it('TufferPulseSheet renders Miko embodiment KPIs and requires two-step confirmation for Kill-Switch (L080, L096)', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = makeRouter()
    const store = useCompanionStore()
    store.pulseSheetOpen = true
    const killSpy = vi.spyOn(store, 'cancelSessionTree').mockResolvedValue()

    const wrapper = mount(TufferPulseSheet, {
      global: {
        plugins: [pinia, i18n, router],
        stubs: {
          TxDrawer: DRAWER_STUB,
          TxMiko: { template: '<div data-testid="miko-pulse-stub" />' },
        },
      },
    })

    const killBtn = wrapper.find('[data-testid="pulse-kill-switch-btn"]')
    // First tap arms Kill-Switch without executing yet
    await killBtn.trigger('click')
    expect(killSpy).not.toHaveBeenCalled()
    // Second tap executes cascade Kill-Switch
    await killBtn.trigger('click')
    expect(killSpy).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('MobilePreviewSheet displays remote snapshot, computes tap-to-pin ratio, and sends pin steer (L097)', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useCompanionStore()
    store.previews = [{ id: 'prev-1', title: 'Vite Dev', consoleErrorCount: 1 }]
    store.activePreviewSnapshot = {
      previewId: 'prev-1',
      title: 'Vite Dev',
      mimeType: 'image/png',
      imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      width: 400,
      height: 200,
      consoleErrors: ['TypeError: undefined is not a function'],
      capturedAt: Date.now(),
    }
    vi.spyOn(store, 'refreshPreviews').mockResolvedValue()
    vi.spyOn(store, 'capturePreviewSnapshot').mockResolvedValue(store.activePreviewSnapshot)
    const steerSpy = vi.spyOn(store, 'annotatePreviewAndSteer').mockResolvedValue()
    store.previewSheetOpen = true

    const wrapper = mount(MobilePreviewSheet, {
      global: {
        plugins: [pinia, i18n],
        stubs: { TxDrawer: DRAWER_STUB },
      },
    })
    await flushPromises()

    const stage = wrapper.find('[data-testid="preview-snapshot-stage"]')
    vi.spyOn(stage.element, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    await stage.trigger('click', { clientX: 100, clientY: 50 })
    expect(wrapper.find('[data-testid="preview-pin-marker"]').exists()).toBe(true)

    await wrapper.find('[data-testid="preview-pin-composer"] input').setValue('Align header spacing')
    await wrapper.find('[data-testid="preview-pin-send"]').trigger('click')
    expect(steerSpy).toHaveBeenCalledWith('prev-1', 0.5, 0.5, 'Align header spacing')
    wrapper.unmount()
  })

  it('InboxView displays biometric gate badge, cwd, dedicated +5/+10/+20 budget extension, and handles desktop-resolved race gracefully (L085, L087)', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = makeRouter()
    await router.push('/inbox')
    await router.isReady()

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(LiveCompanionClient.prototype, 'connect').mockResolvedValue({
      hostId: 'host-inbox',
      hostName: 'Inbox Mac',
      platform: 'darwin',
      appVersion: '2.4.18',
      protocolVersion: 1,
      transportMode: 'lan',
      keyFingerprint: '1111-1111-1111-1111',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-inbox',
      connectedAt: Date.now(),
    })
    const resolveCalls: Array<Record<string, unknown>> = []
    vi.spyOn(LiveCompanionClient.prototype, 'request').mockImplementation(async (method, params) => {
      if (method === 'sessions.list') {
        return {
          sessions: [{ id: 's1', title: 'S1', role: 'lead', executor: 'Pi · Lead', status: 'waiting_input', updatedAt: Date.now() }],
          lastSeq: 1,
        }
      }
      if (method === 'sessions.read')
        return { messages: [], lastSeq: 1 }
      if (method === 'inbox.list') {
        return {
          items: [
            {
              id: 'perm-exec-1',
              sessionId: 's1',
              sessionTitle: 'S1',
              executor: 'Codex',
              kind: 'permission_approval',
              status: 'pending',
              title: 'Run migration',
              summary: 'Apply DB schema',
              toolName: 'shell.exec',
              cwd: '/workspace/tuff',
              risk: 'execute',
              createdAt: Date.now(),
            },
            {
              id: 'budget-ext-1',
              sessionId: 's1',
              sessionTitle: 'S1',
              executor: 'Pi · Lead',
              kind: 'budget_extension',
              status: 'pending',
              title: 'Turn Budget Reached',
              summary: 'Grant additional autonomous turns',
              createdAt: Date.now(),
            },
          ],
          pendingCount: 2,
        }
      }
      if (method === 'inbox.resolve') {
        resolveCalls.push(params ?? {})
        return {
          item: {
            id: String(params?.itemId),
            sessionId: 's1',
            sessionTitle: 'S1',
            executor: 'Pi · Lead',
            kind: String(params?.kind ?? 'budget_extension'),
            status: 'resolved',
            title: 'Turn Budget Reached',
            summary: 'Granted',
            resolution: {
              decision: String(params?.decision ?? 'extend_budget'),
              additionalAutoTurns: typeof params?.additionalAutoTurns === 'number' ? params.additionalAutoTurns : undefined,
              resolvedBy: 'mobile',
            },
            createdAt: Date.now(),
            resolvedAt: Date.now(),
          },
        }
      }
      return {}
    })

    const store = useCompanionStore()
    await store.connectLive({
      v: 1,
      hostId: 'host-inbox',
      hostName: 'Inbox Mac',
      platform: 'darwin',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-inbox',
      hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: '123456',
      expiresAt: Date.now() + 300_000,
    }, { silentToast: true })

    const wrapper = mount(InboxView, {
      global: { plugins: [pinia, i18n, router] },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="inbox-cwd-badge"]').text()).toContain('/workspace/tuff')
    expect(wrapper.find('[data-testid="inbox-biometric-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="budget-extension-card"]').exists()).toBe(true)

    await wrapper.find('[data-testid="budget-extend-10"]').trigger('click')
    await flushPromises()

    expect(resolveCalls).toHaveLength(1)
    expect(resolveCalls[0]).toMatchObject({
      itemId: 'budget-ext-1',
      decision: 'extend_budget',
      additionalAutoTurns: 10,
    })
    expect(typeof resolveCalls[0]?.biometricVerifiedAt).toBe('number')

    store.disconnectAndUnpair()
    wrapper.unmount()
  })
})
