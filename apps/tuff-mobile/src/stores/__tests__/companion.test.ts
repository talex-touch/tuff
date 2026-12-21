import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodePairingUri } from '@/protocol/pairing'
import { buildManualLanPairingPayload, LiveCompanionClient } from '@/services/companion-client'
import { useCompanionStore } from '@/stores/companion'

const VALID_X25519_PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

function mockLiveClientLifecycle() {
  const connectSpy = vi.spyOn(LiveCompanionClient.prototype, 'connect').mockResolvedValue({
    hostId: 'studio-host',
    hostName: 'Studio MacBook Pro',
    platform: 'darwin',
    appVersion: '2.4.18',
    protocolVersion: 1,
    transportMode: 'lan',
    keyFingerprint: '0000-0000-0000-0000',
    lanUrl: 'ws://127.0.0.1:43129/companion',
    roomId: 'room-live',
    latencyMs: 5,
    connectedAt: Date.now(),
  })
  const resumeSpy = vi.spyOn(LiveCompanionClient.prototype, 'resumeForeground').mockResolvedValue({
    replayed: 0,
    events: [],
  })
  const reqSpy = vi.spyOn(LiveCompanionClient.prototype, 'request').mockImplementation(async (method, params) => {
    if (method === 'sessions.list') {
      return {
        sessions: [
          {
            id: 'sess-lead',
            title: 'Lead Orchestration',
            role: 'lead',
            executor: 'Pi · Lead',
            status: 'running',
            updatedAt: Date.now(),
            pendingInboxCount: 1,
          },
          {
            id: 'sess-worker-claude',
            title: 'Worker Task',
            role: 'worker',
            executor: 'Claude Code',
            status: 'waiting_input',
            parentSessionId: 'sess-lead',
            updatedAt: Date.now(),
            pendingInboxCount: 1,
          },
        ],
        lastSeq: 3,
      }
    }
    if (method === 'inbox.list') {
      return {
        items: [
          {
            id: 'inbox-ask-1',
            sessionId: 'sess-worker-claude',
            sessionTitle: 'Worker Task',
            executor: 'Claude Code',
            kind: 'worker_ask',
            status: 'pending',
            title: 'Eviction strategy?',
            summary: 'Pick a cache eviction policy',
            options: [{ id: 'LRU', label: 'LRU' }, { id: 'ARC', label: 'ARC' }],
            createdAt: Date.now(),
          },
        ],
        pendingCount: 1,
      }
    }
    if (method === 'sessions.read') {
      return {
        messages: [
          {
            id: 'msg-1',
            sessionId: String(params?.sessionId ?? 'sess-lead'),
            role: 'assistant',
            content: 'Ready over E2EE.',
            createdAt: Date.now(),
          },
        ],
        lastSeq: 3,
      }
    }
    if (method === 'sessions.create') {
      return {
        session: {
          id: 'sess-created-1',
          title: String(params?.title ?? 'New Session'),
          role: 'worker',
          executor: String(params?.executor ?? 'Codex'),
          branch: typeof params?.branch === 'string' ? params.branch : undefined,
          status: 'idle',
          updatedAt: Date.now(),
          pendingInboxCount: 0,
        },
      }
    }
    if (method === 'notes.quickCapture') {
      return {
        note: {
          id: 'note-1',
          text: String(params?.content ?? ''),
          tags: Array.isArray(params?.tags) ? params.tags : [],
          createdAt: Date.now(),
          synced: true,
        },
      }
    }
    return {}
  })
  return {
    connectSpy,
    resumeSpy,
    reqSpy,
    restore() {
      reqSpy.mockRestore()
      resumeSpy.mockRestore()
      connectSpy.mockRestore()
    },
  }
}

describe('useCompanionStore lifecycle & deep-link pairing (real LiveCompanionClient only)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    window.history.replaceState({}, '', '/')
    vi.restoreAllMocks()
  })

  it('connects live, switches sessions, creates sessions, captures notes, and disconnects cleanly', async () => {
    const mocks = mockLiveClientLifecycle()
    const store = useCompanionStore()

    const leadId = await store.connectLive({
      v: 1,
      hostId: 'studio-host',
      hostName: 'Studio MacBook Pro',
      platform: 'darwin',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-live',
      hostPublicKeyB64: VALID_X25519_PUB,
      pairingCode: '424242',
      expiresAt: Date.now() + 300_000,
    }, { silentToast: true })

    expect(store.isConnected).toBe(true)
    expect(store.transportMode).toBe('lan')
    expect(store.activeSessionId).toBe(leadId)
    expect(store.leadSessions.length).toBe(1)
    expect(store.workerSessions.length).toBe(1)
    expect(store.pendingInboxCount).toBe(1)

    await store.selectSession('sess-worker-claude')
    expect(store.activeSession?.executor).toBe('Claude Code')
    expect(store.activeMessages.length).toBe(1)

    const created = await store.createSession({
      title: 'Mobile Haptics Polish',
      executor: 'Codex',
      branch: 'task/feat/mobile-haptics',
    })
    expect(created).not.toBeNull()
    expect(store.activeSessionId).toBe(created!.id)

    const note = await store.captureQuickNote('Check iPhone bottom safe-area inset', ['ios'])
    expect(note?.synced).toBe(true)
    expect(store.quickNotes[0]?.text).toContain('safe-area')

    await store.resumeForeground()
    expect(store.isConnected).toBe(true)

    store.disconnectAndUnpair()
    expect(store.isConnected).toBe(false)
    expect(store.isPaired).toBe(false)
    expect(store.sessions).toHaveLength(0)

    mocks.restore()
  })

  it('ignores removed ?demo=1 query param and validates manual LAN payload strictly', async () => {
    const store = useCompanionStore()
    window.history.replaceState({}, '', '/?demo=1')
    const sessionId = await store.connectFromUrlQuery()
    expect(sessionId).toBeNull()
    expect(store.isConnected).toBe(false)

    const manual = buildManualLanPairingPayload('ws://127.0.0.1:43120/companion', '987654', VALID_X25519_PUB)
    expect(manual.lanUrl).toBe('ws://127.0.0.1:43120/companion')
    expect(manual.pairingCode).toBe('987654')
    expect(manual.hostPublicKeyB64).toBe(VALID_X25519_PUB)
    expect(() => buildManualLanPairingPayload('ws://127.0.0.1:43120/companion', '987654', '')).toThrow()
    expect(() => buildManualLanPairingPayload('ws://8.8.8.8:43120/companion', '987654', VALID_X25519_PUB)).toThrow()
  })

  it('auto-pairs via ?pairUri=...&autoConnect=1, direct ?d=... universal link, and tuff://pair?d=... deep link', async () => {
    const mocks = mockLiveClientLifecycle()
    const store = useCompanionStore()
    const uri = encodePairingUri({
      v: 1,
      hostId: 'studio-host',
      hostName: 'Studio MacBook Pro',
      platform: 'darwin',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-query-pair',
      hostPublicKeyB64: VALID_X25519_PUB,
      pairingCode: '424242',
      expiresAt: Date.now() + 300_000,
    })
    const encodedData = new URL(uri).searchParams.get('d')!

    // 1. ?pairUri=...&autoConnect=1
    window.history.replaceState({}, '', `/?pairUri=${encodeURIComponent(uri)}&autoConnect=1`)
    const sid1 = await store.connectFromUrlQuery()
    expect(sid1).toBe('sess-lead')
    expect(store.transportMode).toBe('lan')
    store.disconnectAndUnpair()

    // 2. Direct /pair?d=... universal link
    window.history.replaceState({}, '', `/pair?d=${encodeURIComponent(encodedData)}`)
    const sid2 = await store.connectFromUrlQuery()
    expect(sid2).toBe('sess-lead')
    expect(store.isConnected).toBe(true)
    store.disconnectAndUnpair()

    // 3. Native Capacitor appUrlOpen deep link (`tuff://pair?d=...`)
    const sid3 = await store.connectFromDeepLink(uri, { silentToast: true })
    expect(sid3).toBe('sess-lead')
    expect(store.isConnected).toBe(true)
    expect(mocks.connectSpy).toHaveBeenCalledTimes(3)

    store.disconnectAndUnpair()
    mocks.restore()
  })
})
