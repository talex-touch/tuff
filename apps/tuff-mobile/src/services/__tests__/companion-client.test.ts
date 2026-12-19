import type { CompanionStreamEvent, HumanInboxItem, PairingPayload } from '@/protocol/types'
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

describe('LiveCompanionClient transport failover & foreground resume', () => {
  it('fails over from LAN to E2EE Relay and resumes with afterSeq cursor', async () => {
    const openedUrls: string[] = []
    const sentPayloads: string[] = []

    class FakeSocket {
      static readonly OPEN = 1
      readyState = 0
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onclose: (() => void) | null = null

      constructor(public url: string) {
        openedUrls.push(url)
        setTimeout(() => {
          if (url.startsWith('ws://192.168.')) {
            this.onerror?.()
          }
          else {
            this.readyState = FakeSocket.OPEN
            this.onopen?.()
          }
        }, 5)
      }

      send(data: string): void {
        sentPayloads.push(data)
        const parsed = JSON.parse(data) as Record<string, unknown>
        if (parsed.kind === 'hello') {
          this.onmessage?.({
            data: JSON.stringify({
              kind: 'hello_ack',
              v: 1,
              curve: parsed.curve,
              publicKeyB64: 'loopback-plain',
            }),
          })
          return
        }
        if (parsed.method === 'host.info') {
          this.onmessage?.({
            data: JSON.stringify({
              kind: 'rpc_response',
              id: parsed.id,
              ok: true,
              result: {
                hostId: 'h1',
                hostName: 'Desktop Host',
                platform: 'darwin',
                protocolVersion: 1,
                publicKeyFingerprint: 'AA11-BB22-CC33-DD44',
              },
            }),
          })
        }
        else if (parsed.method === 'sessions.subscribe') {
          const afterSeq = Number((parsed.params as Record<string, unknown> | undefined)?.afterSeq ?? 0)
          if (afterSeq > 0) {
            this.onmessage?.({
              data: JSON.stringify({
                kind: 'stream_event',
                event: {
                  seq: 55,
                  sessionId: 's1',
                  timestamp: Date.now(),
                  type: 'message_delta',
                  payload: { messageId: 'm1', delta: 'resumed' },
                },
              }),
            })
          }
          this.onmessage?.({
            data: JSON.stringify({
              kind: 'rpc_response',
              id: parsed.id,
              ok: true,
              result: {
                subscribed: true,
                afterSeq,
                latestSeq: afterSeq > 0 ? 55 : 0,
              },
            }),
          })
        }
      }

      close(): void {
        this.readyState = 3
      }
    }

    vi.stubGlobal('WebSocket', FakeSocket)

    const payload: PairingPayload = {
      v: 1,
      hostId: 'h1',
      hostName: 'Desktop Host',
      platform: 'macos',
      lanUrl: 'ws://192.168.1.99:47921',
      relayUrl: 'wss://relay.tuff.tagzxia.com',
      roomId: 'room-failover',
      hostPublicKeyB64: 'loopback-plain',
      pairingCode: '123456',
      expiresAt: Date.now() + 60_000,
    }

    const client = new LiveCompanionClient({
      payload,
      allowPlainLoopback: true,
      webSocketFactory: url => new FakeSocket(url) as unknown as WebSocket,
    })

    const info = await client.connect()
    expect(info.transportMode).toBe('relay')
    expect(openedUrls[0]).toBe('ws://192.168.1.99:47921')
    expect(openedUrls[1]).toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-failover')

    // Secret vault resolve must be rejected client-side before sending any wire frame
    await expect(client.request('inbox.resolve', {
      itemId: 'vault-1',
      kind: 'secret_vault_handoff',
      decision: 'approve',
    })).rejects.toThrowError(/desktop-only/i)

    const resumed = await client.resumeForeground(42)
    expect(resumed.replayed).toBe(1)
    expect(sentPayloads.some(p => p.includes('"sessions.subscribe"') && p.includes('"afterSeq":42'))).toBe(true)

    client.disconnect()
    vi.unstubAllGlobals()
  })
})
