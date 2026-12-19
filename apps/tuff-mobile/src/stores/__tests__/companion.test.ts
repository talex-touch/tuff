import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encodePairingUri } from '@/protocol/pairing'
import { buildManualLanPairingPayload, LiveCompanionClient } from '@/services/companion-client'
import { useCompanionStore } from '@/stores/companion'

describe('useCompanionStore lifecycle & session orchestration', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('connects in demo mode, switches sessions, creates custom sessions, and captures quick notes', async () => {
    const store = useCompanionStore()
    const leadId = await store.connectDemo(true)

    expect(store.isConnected).toBe(true)
    expect(store.transportMode).toBe('demo')
    expect(store.activeSessionId).toBe(leadId)
    expect(store.leadSessions.length).toBe(1)
    expect(store.workerSessions.length).toBe(2)
    expect(store.pendingInboxCount).toBe(3)

    // Switch to Claude worker session
    await store.selectSession('sess-worker-claude')
    expect(store.activeSession?.executor).toBe('Claude Code')
    expect(store.activeMessages.length).toBeGreaterThanOrEqual(2)

    // Create a new session
    const created = await store.createSession({
      title: 'Mobile Haptics Polish',
      executor: 'Codex',
      branch: 'task/feat/mobile-haptics',
    })
    expect(created).not.toBeNull()
    expect(store.activeSessionId).toBe(created!.id)

    // Quick capture note
    const note = await store.captureQuickNote('Check iPhone 17 Pro bottom safe-area inset', ['ios'])
    expect(note?.synced).toBe(true)
    expect(store.quickNotes[0]?.text).toContain('iPhone 17 Pro')

    // Foreground resume completes cleanly
    await store.resumeForeground()
    expect(store.isConnected).toBe(true)

    // Disconnect & unpair clears state cleanly
    store.disconnectAndUnpair()
    expect(store.isConnected).toBe(false)
    expect(store.isPaired).toBe(false)
    expect(store.sessions).toHaveLength(0)
  })

  it('auto-connects via ?demo=1 query parameter and builds loopback payload cleanly', async () => {
    const store = useCompanionStore()
    window.history.replaceState({}, '', '/?demo=1')
    const sessionId = await store.connectFromUrlQuery()
    expect(sessionId).toBe('sess-lead-tuffer')
    expect(store.isConnected).toBe(true)
    window.history.replaceState({}, '', '/')

    const validX25519Pub = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const manual = buildManualLanPairingPayload('ws://127.0.0.1:43120/companion', '987654', validX25519Pub)
    expect(manual.lanUrl).toBe('ws://127.0.0.1:43120/companion')
    expect(manual.pairingCode).toBe('987654')
    expect(manual.hostPublicKeyB64).toBe(validX25519Pub)
    expect(() => buildManualLanPairingPayload('ws://127.0.0.1:43120/companion', '987654', '')).toThrow()
    expect(() => buildManualLanPairingPayload('ws://8.8.8.8:43120/companion', '987654', validX25519Pub)).toThrow()
  })

  it('auto-pairs via ?pairUri=...&autoConnect=1 query parameter', async () => {
    const store = useCompanionStore()
    const uri = encodePairingUri({
      v: 1,
      hostId: 'demo-host',
      hostName: 'Studio MacBook Pro',
      platform: 'darwin',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-query-pair',
      hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: '424242',
      expiresAt: Date.now() + 300_000,
    })

    const connectSpy = vi.spyOn(LiveCompanionClient.prototype, 'connect').mockResolvedValue({
      hostId: 'demo-host',
      hostName: 'Studio MacBook Pro',
      platform: 'darwin',
      appVersion: '2.4.17',
      protocolVersion: 1,
      transportMode: 'lan',
      keyFingerprint: '0000-0000-0000-0000',
      lanUrl: 'ws://127.0.0.1:43129/companion',
      roomId: 'room-query-pair',
      latencyMs: 5,
      connectedAt: Date.now(),
    })
    const reqSpy = vi.spyOn(LiveCompanionClient.prototype, 'request').mockImplementation(async (method) => {
      if (method === 'sessions.list') {
        return {
          sessions: [{
            id: 'demo-session',
            title: 'Tuff Mobile Companion Rollout',
            role: 'lead',
            executor: 'Pi · Lead',
            status: 'running',
            updatedAt: Date.now(),
            pendingInboxCount: 0,
          }],
          lastSeq: 0,
        }
      }
      if (method === 'inbox.list')
        return { items: [], pendingCount: 0 }
      if (method === 'sessions.read')
        return { messages: [], lastSeq: 0 }
      return {}
    })

    window.history.replaceState({}, '', `/?pairUri=${encodeURIComponent(uri)}&autoConnect=1`)
    const sessionId = await store.connectFromUrlQuery()
    expect(sessionId).toBe('demo-session')
    expect(store.isConnected).toBe(true)
    expect(store.transportMode).toBe('lan')
    expect(store.activeHost?.hostName).toBe('Studio MacBook Pro')
    expect(connectSpy).toHaveBeenCalledTimes(1)

    window.history.replaceState({}, '', '/')
    reqSpy.mockRestore()
    connectSpy.mockRestore()
    store.disconnectAndUnpair()
  })
})
