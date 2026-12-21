import type { CompanionStreamEvent, HumanInboxItem, PairingPayload } from '@/protocol/types'
import {
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  type CompanionEncryptedFrame,
  type CompanionHello,
} from '@talex-touch/utils/remote-companion'
import { describe, expect, it, vi } from 'vitest'
import { CompanionProtocolError } from '@/protocol/types'
import { LiveCompanionClient } from '@/services/companion-client'
import { MockHostEngine } from '@/services/mock-host-engine'

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe('MockHostEngine orchestration & safety invariants', () => {
  it('streams Lead Tuffer replies and supports mid-turn Steer interruption', async () => {
    const engine = new MockHostEngine({ streamChunkDelayMs: 6 })
    const events: CompanionStreamEvent[] = []
    engine.onEvent(evt => events.push(evt))

    const initial = await engine.call<{ sessions: Array<{ id: string }> }>('sessions.list')
    expect(initial.sessions.length).toBeGreaterThanOrEqual(3)

    await engine.call('sessions.send', {
      sessionId: 'sess-lead-tuffer',
      content: 'Audit relay room startup',
      mode: 'send',
    })

    // Interrupt mid-flight with a Steer directive
    await wait(30)
    await engine.call('sessions.send', {
      sessionId: 'sess-lead-tuffer',
      content: 'Focus on memory cap first',
      mode: 'steer',
    })

    await wait(320)

    const completeEvents = events.filter(e => e.type === 'message_complete')
    expect(completeEvents.some(e => e.payload.steered === true)).toBe(true)
    expect(events.some(e => e.type === 'message_delta')).toBe(true)
    expect(events.some(e => e.type === 'thinking_delta')).toBe(true)

    engine.dispose()
  })

  it('resumes blocked Claude worker and triggers Lead Tuffer continuation when worker_ask is answered', async () => {
    const engine = new MockHostEngine({ streamChunkDelayMs: 5 })
    const events: CompanionStreamEvent[] = []
    engine.onEvent(evt => events.push(evt))

    const inboxBefore = await engine.call<{ items: HumanInboxItem[], pendingCount: number }>('inbox.list', { status: 'pending' })
    expect(inboxBefore.pendingCount).toBe(3)

    const resolved = await engine.call<{ item: HumanInboxItem }>('inbox.resolve', {
      itemId: 'inbox-ask-2',
      decision: 'answer',
      selectedOptions: ['ARC'],
      text: 'ARC',
    })
    expect(resolved.item.status).toBe('resolved')
    expect(resolved.item.resolution?.selectedOptions).toEqual(['ARC'])

    await wait(450)

    const claudeEvents = events.filter(e => e.sessionId === 'sess-worker-claude')
    const leadEvents = events.filter(e => e.sessionId === 'sess-lead-tuffer')
    expect(claudeEvents.some(e => e.type === 'diff_summary')).toBe(true)
    expect(leadEvents.some(e => e.type === 'message_delta' && String(e.payload.delta).includes('ARC'))).toBe(true)

    engine.dispose()
  })

  it('hard-blocks resolving secret_vault_handoff on mobile', async () => {
    const engine = new MockHostEngine({ streamChunkDelayMs: 5 })
    await expect(engine.call('inbox.resolve', {
      itemId: 'inbox-vault-3',
      decision: 'approve',
    })).rejects.toThrowError(CompanionProtocolError)

    await expect(engine.call('inbox.resolve', {
      itemId: 'inbox-vault-3',
      decision: 'approve',
    })).rejects.toThrowError(/desktop-only/i)

    engine.dispose()
  })

  it('syncs quick capture notes into Recent Captures', async () => {
    const engine = new MockHostEngine()
    const res = await engine.call<{ note: { text: string, synced: boolean }, notes: Array<{ text: string }> }>('notes.quickCapture', {
      text: 'Verify Android edge-to-edge keyboard insets',
      tags: ['android', 'qa'],
    })
    expect(res.note.synced).toBe(true)
    expect(res.notes[0]?.text).toBe('Verify Android edge-to-edge keyboard insets')
    engine.dispose()
  })
})

describe('LiveCompanionClient real E2EE transport failover & foreground resume', () => {
  it('fails over from LAN to authenticated E2EE Relay (?role=mobile&token=...) and resumes with afterSeq cursor', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const roomId = 'room-failover'
    const pairingCode = '123456'
    const relayToken = 'relay-mobile-token-xyz'
    const openedUrls: string[] = []
    const decryptedMethods: string[] = []

    class FakeEncryptedRelaySocket {
      static readonly OPEN = 1
      readyState = 0
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onclose: (() => void) | null = null
      private sessionKey: CryptoKey | null = null
      private hostSeq = 0
      private chain: Promise<void> = Promise.resolve()

      constructor(public url: string) {
        openedUrls.push(url)
        setTimeout(() => {
          if (url.startsWith('ws://192.168.')) {
            this.onerror?.()
          }
          else {
            this.readyState = FakeEncryptedRelaySocket.OPEN
            this.onopen?.()
          }
        }, 5)
      }

      send(data: string): void {
        this.chain = this.chain.then(async () => {
          const parsed = JSON.parse(data) as Record<string, unknown>
          if (parsed.kind === 'hello') {
            const hello = parsed as unknown as CompanionHello
            this.sessionKey = await deriveCompanionSessionKey(
              hostKeyPair.privateKey,
              hello.publicKeyB64,
              hello.curve,
              roomId,
              pairingCode,
            )
            this.onmessage?.({
              data: JSON.stringify({
                kind: 'hello_ack',
                v: 1,
                curve: hostKeyPair.curve,
                publicKeyB64: hostKeyPair.publicKeyB64,
              }),
            })
            return
          }

          if (!this.sessionKey)
            return
          const req = await decryptCompanionFrame(this.sessionKey, parsed as unknown as CompanionEncryptedFrame)
          decryptedMethods.push(String(req.method))

          const sendHostEncrypted = async (payload: Record<string, unknown>) => {
            this.hostSeq += 1
            const frame = await encryptCompanionFrame(this.sessionKey!, payload, this.hostSeq, 'host')
            this.onmessage?.({ data: JSON.stringify(frame) })
          }

          if (req.method === 'host.info') {
            await sendHostEncrypted({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: {
                hostId: 'h1',
                hostName: 'Desktop Host',
                platform: 'darwin',
                protocolVersion: 1,
                publicKeyFingerprint: formatKeyFingerprint(hostKeyPair.publicKeyB64),
              },
            })
          }
          else if (req.method === 'sessions.subscribe') {
            const afterSeq = Number((req.params as Record<string, unknown> | undefined)?.afterSeq ?? 0)
            if (afterSeq > 0) {
              await sendHostEncrypted({
                kind: 'stream_event',
                event: {
                  seq: 55,
                  sessionId: 's1',
                  timestamp: Date.now(),
                  type: 'message_delta',
                  payload: { messageId: 'm1', delta: 'resumed' },
                },
              })
            }
            await sendHostEncrypted({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: {
                subscribed: true,
                afterSeq,
                latestSeq: afterSeq > 0 ? 55 : 0,
              },
            })
          }
        })
      }

      close(): void {
        this.readyState = 3
      }
    }

    vi.stubGlobal('WebSocket', FakeEncryptedRelaySocket)

    const payload: PairingPayload = {
      v: 1,
      hostId: 'h1',
      hostName: 'Desktop Host',
      platform: 'darwin',
      lanUrl: 'ws://192.168.1.99:43120/companion',
      relayUrl: 'wss://relay.tuff.tagzxia.com',
      relayToken,
      roomId,
      hostPublicKeyB64: hostKeyPair.publicKeyB64,
      pairingCode,
      expiresAt: Date.now() + 60_000,
    }

    const client = new LiveCompanionClient({
      payload,
      webSocketFactory: url => new FakeEncryptedRelaySocket(url) as unknown as WebSocket,
    })

    const info = await client.connect()
    expect(info.transportMode).toBe('relay')
    expect(info.keyFingerprint).toBe(formatKeyFingerprint(hostKeyPair.publicKeyB64))
    expect(openedUrls[0]).toBe('ws://192.168.1.99:43120/companion')
    expect(openedUrls[1]).toBe(
      `wss://relay.tuff.tagzxia.com/api/v1/companion/relay/${roomId}?role=mobile&token=${relayToken}`,
    )

    // Secret vault resolve must be rejected client-side before sending any wire frame
    await expect(client.request('inbox.resolve', {
      itemId: 'vault-1',
      kind: 'secret_vault_handoff',
      decision: 'approve',
    })).rejects.toThrowError(/DESKTOP_ONLY_SECRET_VAULT/)

    const resumed = await client.resumeForeground(42)
    expect(resumed.replayed).toBe(1)
    expect(resumed.events[0]?.seq).toBe(55)
    expect(decryptedMethods).toEqual(['host.info', 'sessions.subscribe', 'sessions.subscribe'])

    client.disconnect()
    vi.unstubAllGlobals()
  })

  it('fails clearly with COMPANION_RELAY_TOKEN_MISSING when relay endpoint has no relayToken', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const client = new LiveCompanionClient({
      payload: {
        v: 1,
        hostId: 'h1',
        hostName: 'Desktop Host',
        platform: 'darwin',
        relayUrl: 'wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-no-tok',
        roomId: 'room-no-tok',
        hostPublicKeyB64: hostKeyPair.publicKeyB64,
        pairingCode: '123456',
        expiresAt: Date.now() + 60_000,
      },
      transportPreference: 'relay',
    })

    await expect(client.connect()).rejects.toMatchObject({
      code: 'COMPANION_RELAY_TOKEN_MISSING',
    })
  })

  it('connects quickly via CF Relay under Happy Eyeballs when LAN stalls, then seamlessly auto-upgrades to direct LAN once reachable', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const roomId = 'room-upgrade'
    const pairingCode = '654321'
    const relayToken = 'relay-mobile-upgrade-token'
    let lanReachable = false
    let relayClosedCount = 0
    const statusHistory: Array<{ state: string, mode: string | null }> = []

    class DualPathFakeSocket {
      static readonly OPEN = 1
      readyState = 0
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onclose: (() => void) | null = null
      private sessionKey: CryptoKey | null = null
      private hostSeq = 0
      private chain: Promise<void> = Promise.resolve()

      constructor(public url: string) {
        const isLan = url.startsWith('ws://100.77.')
        setTimeout(() => {
          if (isLan && !lanReachable) {
            // Simulate blackholed LAN packet (never opens before timeout)
            return
          }
          this.readyState = DualPathFakeSocket.OPEN
          this.onopen?.()
        }, isLan ? 8 : 10)
      }

      send(data: string): void {
        this.chain = this.chain.then(async () => {
          const parsed = JSON.parse(data) as Record<string, unknown>
          if (parsed.kind === 'hello') {
            const hello = parsed as unknown as CompanionHello
            this.sessionKey = await deriveCompanionSessionKey(
              hostKeyPair.privateKey,
              hello.publicKeyB64,
              hello.curve,
              roomId,
              pairingCode,
            )
            this.onmessage?.({
              data: JSON.stringify({
                kind: 'hello_ack',
                v: 1,
                curve: hostKeyPair.curve,
                publicKeyB64: hostKeyPair.publicKeyB64,
              }),
            })
            return
          }
          if (!this.sessionKey)
            return
          const req = await decryptCompanionFrame(this.sessionKey, parsed as unknown as CompanionEncryptedFrame)
          const reply = async (payload: Record<string, unknown>) => {
            this.hostSeq += 1
            const frame = await encryptCompanionFrame(this.sessionKey!, payload, this.hostSeq, 'host')
            this.onmessage?.({ data: JSON.stringify(frame) })
          }
          if (req.method === 'host.info') {
            await reply({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: {
                hostId: 'h-mesh',
                hostName: 'WorkMac Mesh',
                platform: 'darwin',
                protocolVersion: 1,
                publicKeyFingerprint: formatKeyFingerprint(hostKeyPair.publicKeyB64),
              },
            })
          }
          else if (req.method === 'sessions.subscribe') {
            await reply({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: { subscribed: true, latestSeq: 10 },
            })
          }
        })
      }

      close(): void {
        if (this.url.startsWith('wss://') && this.readyState !== 3)
          relayClosedCount += 1
        this.readyState = 3
      }
    }

    const client = new LiveCompanionClient({
      payload: {
        v: 1,
        hostId: 'h-mesh',
        hostName: 'WorkMac Mesh',
        platform: 'darwin',
        lanUrl: 'ws://100.77.28.193:43120/companion',
        relayUrl: 'wss://tuff.tagzxia.com',
        relayToken,
        roomId,
        hostPublicKeyB64: hostKeyPair.publicKeyB64,
        pairingCode,
        expiresAt: Date.now() + 60_000,
      },
      connectTimeoutMs: 4000,
      lanRaceHeadStartMs: 40,
      lanUpgradeInitialDelayMs: 60,
      lanUpgradeIntervalMs: 60,
      webSocketFactory: url => new DualPathFakeSocket(url) as unknown as WebSocket,
    })

    client.onStatusChange(s => statusHistory.push({ state: s.state, mode: s.transportMode }))

    const started = Date.now()
    const info = await client.connect()
    const elapsed = Date.now() - started

    // Connected fast via CF Relay without waiting 4000ms for stalled LAN
    expect(info.transportMode).toBe('relay')
    expect(elapsed).toBeLessThan(1500)

    // Now LAN / P2P mesh becomes reachable -> automatic background hot-swap upgrades to LAN!
    lanReachable = true
    const upgraded = await client.tryUpgradeRelayToLan()
    expect(upgraded).toBe(true)
    expect(client.mode).toBe('lan')
    expect(relayClosedCount).toBeGreaterThanOrEqual(1)
    expect(statusHistory.some(s => s.state === 'connected' && s.mode === 'relay')).toBe(true)
    expect(statusHistory.some(s => s.state === 'connected' && s.mode === 'lan')).toBe(true)

    client.disconnect()
  })
})
