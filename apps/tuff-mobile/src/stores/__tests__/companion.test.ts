import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildLoopbackPairingPayload } from '@/services/companion-client'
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

    const loopback = buildLoopbackPairingPayload('ws://127.0.0.1:47921', '987654')
    expect(loopback.lanUrl).toBe('ws://127.0.0.1:47921')
    expect(loopback.pairingCode).toBe('987654')
    expect(loopback.hostPublicKeyB64).toBe('loopback-plain')
  })
})
