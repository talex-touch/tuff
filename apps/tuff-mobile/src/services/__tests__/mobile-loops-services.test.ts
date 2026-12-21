import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useMobileGestures } from '@/composables/useMobileGestures'
import { useVoiceInput } from '@/composables/useVoiceInput'
import { CompanionProtocolError } from '@/protocol/types'
import { uploadEncryptedAttachment } from '@/services/attachment-uploader'
import { LiveCompanionClient } from '@/services/companion-client'
import { MobileTelemetryCollector, sanitizeErrorCode } from '@/services/mobile-telemetry'
import { CompanionOfflineOutbox } from '@/services/offline-outbox'
import {
  clearPwaWrappedCredentials,
  credentialStorageGet,
  credentialStorageSet,
  isPwaRememberBrowserEnabled,
  setPwaRememberBrowser,
} from '@/services/pwa-credential-store'
import { useCompanionStore } from '@/stores/companion'

describe('Mobile Companion Core Services (L077, L078, L091, L092, L095, L098)', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    await clearPwaWrappedCredentials()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps PWA credentials completely out of plaintext localStorage (L078)', async () => {
    expect(isPwaRememberBrowserEnabled()).toBe(false)
    await credentialStorageSet('tuff-mobile-paired-hosts-v1', JSON.stringify([{
      hostId: 'host-secret-1',
      relayToken: 'tok-super-secret',
      pairingCode: '987654',
    }]))

    // Zero sensitive values may ever appear in window.localStorage
    expect(window.localStorage.getItem('tuff-mobile-paired-hosts-v1')).toBeNull()
    expect(JSON.stringify(window.localStorage)).not.toContain('tok-super-secret')
    expect(JSON.stringify(window.localStorage)).not.toContain('987654')

    // Memory store still serves the active session
    const val = await credentialStorageGet('tuff-mobile-paired-hosts-v1')
    expect(val).toContain('host-secret-1')

    // Opt-in toggle persists only the boolean preference flag, never raw credentials
    await setPwaRememberBrowser(true)
    expect(isPwaRememberBrowserEnabled()).toBe(true)
    await credentialStorageSet('tuff-mobile-paired-hosts-v1', JSON.stringify([{ hostId: 'host-secret-2' }]))
    expect(JSON.stringify(window.localStorage)).not.toContain('host-secret-2')
  })

  it('queues offline messages in bounded FIFO outbox and auto-resyncs on COMPANION_CURSOR_EXPIRED (L077)', async () => {
    const outbox = new CompanionOfflineOutbox()
    await outbox.enqueue({
      clientRequestId: 'req-1',
      hostId: 'host-1',
      kind: 'sessions.send',
      sessionId: 'sess-1',
      content: 'first offline message',
      mode: 'send',
    })
    await outbox.enqueue({
      clientRequestId: 'req-2',
      hostId: 'host-1',
      kind: 'notes.quickCapture',
      content: 'offline note',
      tags: ['todo'],
    })
    expect(outbox.list('host-1')).toHaveLength(2)

    const deliveredOrder: string[] = []
    const flushRes = await outbox.flush('host-1', async (entry) => {
      deliveredOrder.push(entry.clientRequestId)
    })
    expect(flushRes).toEqual({ delivered: 2, failed: 0 })
    expect(deliveredOrder).toEqual(['req-1', 'req-2'])
    expect(outbox.list('host-1')).toHaveLength(0)

    // Verify store auto-recovery on COMPANION_CURSOR_EXPIRED
    vi.spyOn(LiveCompanionClient.prototype, 'connect').mockResolvedValue({
      hostId: 'host-resync',
      hostName: 'Resync Mac',
      platform: 'darwin',
      appVersion: '2.4.18',
      protocolVersion: 1,
      transportMode: 'lan',
      keyFingerprint: '1111-2222-3333-4444',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-r1',
      connectedAt: Date.now(),
    })
    const reqSpy = vi.spyOn(LiveCompanionClient.prototype, 'request').mockImplementation(async (method) => {
      if (method === 'sessions.list') {
        return {
          sessions: [{
            id: 'sess-r1',
            title: 'Resynced Session',
            role: 'lead',
            executor: 'Pi · Lead',
            status: 'idle',
            updatedAt: Date.now(),
          }],
          lastSeq: 42,
        }
      }
      if (method === 'sessions.read')
        return { messages: [{ id: 'm-latest', sessionId: 'sess-r1', role: 'assistant', content: 'Fresh snapshot', createdAt: Date.now() }], lastSeq: 42 }
      if (method === 'inbox.list')
        return { items: [], pendingCount: 0 }
      return {}
    })
    vi.spyOn(LiveCompanionClient.prototype, 'resumeForeground').mockRejectedValueOnce(
      new CompanionProtocolError('COMPANION_CURSOR_EXPIRED', 'Cursor expired on host'),
    )

    const store = useCompanionStore()
    await store.connectLive({
      v: 1,
      hostId: 'host-resync',
      hostName: 'Resync Mac',
      platform: 'darwin',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-r1',
      hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: '123456',
      expiresAt: Date.now() + 300_000,
    }, { silentToast: true })

    reqSpy.mockClear()
    await store.resumeForeground()
    expect(reqSpy).toHaveBeenCalledWith('sessions.list')
    expect(store.lastSeq).toBe(42)
    store.disconnectAndUnpair()
  })

  it('uploads real binary attachments in 160 KiB chunks with SHA-256 verification and enforces T3 size caps (L092)', async () => {
    const calls: Array<{ method: string, params: Record<string, unknown> }> = []
    const fakeClient = {
      request: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
        calls.push({ method, params })
        if (method === 'attachments.prepare')
          return { uploadId: 'up-1', attachmentId: 'att-server-1', chunkSizeBytes: 160 * 1024 }
        if (method === 'attachments.chunk')
          return { ok: true, receivedBytes: 100 }
        if (method === 'attachments.commit') {
          return {
            attachmentId: 'att-server-1',
            name: 'design.png',
            mimeType: 'image/png',
            sizeBytes: 340 * 1024,
            sha256: String(params.sha256),
            kind: 'image',
          }
        }
        return {}
      }),
    }

    const bytes = new Uint8Array(340 * 1024) // > 2 chunks at 160 KiB
    bytes.fill(0x5A)
    const file = new File([bytes], 'design.png', { type: 'image/png' })
    const progressSteps: number[] = []

    const receipt = await uploadEncryptedAttachment(fakeClient as never, file, {
      onProgress: p => progressSteps.push(p),
    })

    expect(receipt.attachmentId).toBe('att-server-1')
    expect(receipt.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(calls.filter(c => c.method === 'attachments.chunk')).toHaveLength(3)
    expect(progressSteps.at(-1)).toBe(1)

    // Oversized image (> 10 MiB) is rejected client-side before sending any frames
    const oversized = { size: 11 * 1024 * 1024, type: 'image/png', name: 'huge.png' } as File
    await expect(uploadEncryptedAttachment(fakeClient as never, oversized)).rejects.toThrow(/exceeds limit/)
  })

  it('records strictly allowlisted zero-PII telemetry, redacts secret-like error strings, and exports diagnostics (L098)', async () => {
    const collector = new MobileTelemetryCollector('ios')
    expect(sanitizeErrorCode('Failed with tuff://pair?d=SECRETTOKEN')).toBe('REDACTED_ERROR')
    expect(sanitizeErrorCode('Bearer eyJhbGciOiJIUzI1NiJ9')).toBe('REDACTED_ERROR')
    expect(sanitizeErrorCode('COMPANION_CURSOR_EXPIRED: stale')).toBe('COMPANION_CURSOR_EXPIRED')

    collector.record({
      eventType: 'connect_success',
      transportMode: 'lan',
      latencyMs: 18,
      hostId: 'my-private-host-id',
    })
    collector.record({
      eventType: 'rpc_error',
      errorCode: 'sk-live-secret1234567890',
      transportMode: 'relay',
      latencyMs: 92,
      hostId: 'my-private-host-id',
    })

    const exported = collector.exportRedactedDiagnosticBundle()
    expect(exported).toContain('zero-pii-allowlist-only')
    expect(exported).not.toContain('my-private-host-id')
    expect(exported).not.toContain('sk-live-secret1234567890')

    const parsed = JSON.parse(exported) as {
      summary: { totalEvents: number, errorCount: number, latencyP50Ms: number }
      events: Array<{ errorCode?: string }>
    }
    expect(parsed.summary.totalEvents).toBe(2)
    expect(parsed.summary.errorCount).toBe(1)
    expect(parsed.events[1]?.errorCode).toBe('REDACTED_ERROR')

    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    const flushed = await collector.flushToNexus('/api/telemetry/ingest', fetchMock as unknown as typeof fetch)
    expect(flushed).toEqual({ sent: 2, ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('streams audio chunks through remote ASR fallback when native/web SpeechRecognition is absent (L091)', async () => {
    const chunkSpy = vi.fn().mockResolvedValue({ transcript: 'Switch to LRU cache' })
    const finishSpy = vi.fn().mockResolvedValue({ transcript: 'Switch to LRU cache' })

    const fakeTrack = { stop: vi.fn() }
    const fakeStream = { getTracks: () => [fakeTrack] }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(fakeStream) },
    })

    class FakeMediaRecorder {
      state = 'inactive'
      ondataavailable: ((evt: { data: Blob }) => void) | null = null
      start(): void {
        this.state = 'recording'
        this.ondataavailable?.({ data: new Blob(['audio-chunk'], { type: 'audio/webm' }) })
      }
      stop(): void {
        this.state = 'inactive'
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder)

    let voiceApi!: ReturnType<typeof useVoiceInput>
    const HostComp = defineComponent({
      setup() {
        voiceApi = useVoiceInput({
          remoteAsr: () => ({ transcribeChunk: chunkSpy, finish: finishSpy }),
        })
        return () => null
      },
    })
    const wrapper = mount(HostComp)

    voiceApi.start('en-US')
    expect(voiceApi.engineKind.value).toBe('remote_asr')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(chunkSpy).toHaveBeenCalled()
    expect(voiceApi.transcript.value).toBe('Switch to LRU cache')

    const res = voiceApi.finish()
    expect(res?.transcript).toBe('Switch to LRU cache')
    expect(finishSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('fires left-edge swipe drawer gesture while ignoring horizontal scrollers marked data-no-edge-swipe (L095)', async () => {
    const onSwipe = vi.fn()
    const onPull = vi.fn()

    const TestComp = defineComponent({
      template: '<div ref="root"><div class="scroller" data-no-edge-swipe="true" /></div>',
      setup() {
        const root = ref<HTMLElement | null>(null)
        useMobileGestures({
          target: root,
          onEdgeSwipeRight: onSwipe,
          onPullRefresh: onPull,
        })
        return { root }
      },
    })
    const wrapper = mount(TestComp)
    const rootEl = wrapper.element as HTMLElement
    const scrollerEl = wrapper.find('.scroller').element as HTMLElement

    const fireTouch = (target: Element, type: string, clientX: number, clientY: number) => {
      const evt = new Event(type, { bubbles: true })
      Object.defineProperty(evt, 'touches', { value: [{ clientX, clientY }] })
      target.dispatchEvent(evt)
    }

    // 1. Inside data-no-edge-swipe -> ignored
    fireTouch(scrollerEl, 'touchstart', 10, 100)
    fireTouch(scrollerEl, 'touchmove', 95, 102)
    fireTouch(scrollerEl, 'touchend', 95, 102)
    expect(onSwipe).not.toHaveBeenCalled()

    // 2. From left edge on main canvas -> opens drawer
    fireTouch(rootEl, 'touchstart', 10, 100)
    fireTouch(rootEl, 'touchmove', 95, 104)
    fireTouch(rootEl, 'touchend', 95, 104)
    expect(onSwipe).toHaveBeenCalledTimes(1)

    // 3. Pull-to-refresh at scrollTop=0 -> triggers refresh
    fireTouch(rootEl, 'touchstart', 150, 40)
    fireTouch(rootEl, 'touchmove', 152, 130)
    fireTouch(rootEl, 'touchend', 152, 130)
    expect(onPull).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
