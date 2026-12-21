// @vitest-environment node
import type {
  CompanionMessage,
  CompanionSession,
  CompanionStreamEvent,
  HumanInboxItem,
  QuickCaptureNote,
} from '@/protocol/types'
import {
  encodePairingUri,
  formatKeyFingerprint,
  generateCompanionKeyPair,
} from '@talex-touch/utils/remote-companion'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePairingUri } from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import { LiveCompanionClient } from '@/services/companion-client'
import {
  createTestCompanionAdapter,
  startTestCompanionHost,
  TEST_INBOX_APPROVAL_ID,
  TEST_INBOX_QUESTION_ID,
  TEST_INBOX_SECRET_VAULT_ID,
  TEST_LEAD_SESSION_ID,
  TEST_WORKER_SESSION_ID,
  type TestCompanionHost,
} from '../../../../core-app/src/main/modules/remote-companion/__tests__/test-host-harness'
import { createCompanionSessionEngine } from '../../../../core-app/src/main/modules/remote-companion/companion-server'
import {
  CompanionRelayClient,
  type RelayWebSocketLike,
} from '../../../../core-app/src/main/modules/remote-companion/relay-client'
import { CompanionRelayRoom } from '../../../../nexus-api/server/utils/companionRelay'

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, intervalMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate())
      return
    await wait(intervalMs)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for E2EE stream condition`)
}

describe('Cross-Layer Real E2EE Interop (LiveCompanionClient <-> CompanionServer)', () => {
  let host: TestCompanionHost | null = null
  let client: LiveCompanionClient | null = null

  afterEach(async () => {
    client?.disconnect()
    client = null
    await host?.server.close()
    host = null
  })

  it('completes full E2EE lifecycle: pairing URI -> host.info -> sessions -> live steer -> afterSeq resume -> inbox -> secret vault guard -> quickCapture', async () => {
    host = await startTestCompanionHost({ port: 0, streamChunkDelayMs: 12 })

    // 1. Parse canonical tuff://pair?d=... URI
    const parsedPairing = parsePairingUri(host.pairingUri)
    expect(parsedPairing.lanUrl).toBe(host.server.url)
    expect(parsedPairing.roomId).toBe(host.pairing.roomId)
    expect(parsedPairing.pairingCode).toBe(host.pairing.pairingCode)

    // 2. Connect LiveCompanionClient over REAL WebSocket + REAL X25519/HKDF-SHA256/AES-256-GCM E2EE
    client = new LiveCompanionClient({
      payload: parsedPairing,
      connectTimeoutMs: 5000,
      rpcTimeoutMs: 5000,
    })

    const receivedEvents: CompanionStreamEvent[] = []
    client.onEvent(event => receivedEvents.push(event))

    const hostInfo = await client.connect()
    expect(hostInfo.hostId).toBe('test-desktop-host')
    expect(hostInfo.transportMode).toBe('lan')
    expect(hostInfo.keyFingerprint).toBe(host.keyFingerprint)

    // 3. sessions.list + inbox.list (concurrent over E2EE to prove send/recv serialization)
    const [sessionsRes, inboxRes] = await Promise.all([
      client.request<{ sessions: CompanionSession[], lastSeq: number }>('sessions.list'),
      client.request<{ items: HumanInboxItem[], pendingCount: number }>('inbox.list', { status: 'all' }),
    ])

    expect(sessionsRes.sessions.map(s => s.id)).toEqual(
      expect.arrayContaining([TEST_LEAD_SESSION_ID, TEST_WORKER_SESSION_ID]),
    )
    const workerSession = sessionsRes.sessions.find(s => s.id === TEST_WORKER_SESSION_ID)
    expect(workerSession?.executor).toBe('Claude Code')
    expect(workerSession?.branch).toBe('task/feat/worker')
    expect(workerSession?.status).toBe('waiting_input')

    const readRes = await client.request<{ session?: CompanionSession, messages: CompanionMessage[] }>(
      'sessions.read',
      { sessionId: TEST_LEAD_SESSION_ID },
    )
    expect(readRes.messages.length).toBeGreaterThanOrEqual(2)

    // 4. sessions.send + live mid-turn Steer over REAL E2EE WebSocket
    await client.request('sessions.send', {
      sessionId: TEST_LEAD_SESSION_ID,
      message: 'Audit relay room ring buffer',
      mode: 'send',
    })

    await waitFor(() =>
      receivedEvents.some(e => e.sessionId === TEST_LEAD_SESSION_ID && (e.type === 'thinking_delta' || e.type === 'message_delta')),
    )

    await client.request('sessions.send', {
      sessionId: TEST_LEAD_SESSION_ID,
      message: 'Focus on memory bounds first',
      mode: 'steer',
    })

    await waitFor(() =>
      receivedEvents.some(e => e.sessionId === TEST_LEAD_SESSION_ID && e.type === 'message_complete' && e.payload.steered === true)
      && receivedEvents.some(
        e => e.sessionId === TEST_LEAD_SESSION_ID
          && e.type === 'message_complete'
          && e.payload.steered !== true
          && String(e.payload.content ?? '').includes('Focus on memory bounds first'),
      ),
    )

    // 5. sessions.subscribe(afterSeq) replay over REAL E2EE
    const latestSeqBeforeReplay = client.getLastSeq()
    expect(latestSeqBeforeReplay).toBeGreaterThan(2)
    const replayed = await client.resumeForeground(latestSeqBeforeReplay - 2)
    expect(replayed.replayed).toBeGreaterThanOrEqual(2)
    expect(replayed.events.map(e => e.seq)).toEqual([latestSeqBeforeReplay - 1, latestSeqBeforeReplay])

    // 6. inbox.list + inbox.resolve (permission approval + worker_ask choice + DESKTOP_ONLY_SECRET_VAULT)
    expect(inboxRes.pendingCount).toBe(3)
    expect(inboxRes.items.map(i => i.kind)).toEqual(
      expect.arrayContaining(['permission_approval', 'worker_ask', 'secret_vault_handoff']),
    )

    // 6a. Approve permission_approval
    const approvalRes = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
      itemId: TEST_INBOX_APPROVAL_ID,
      kind: 'permission_approval',
      decision: 'approve',
    })
    expect(approvalRes.item.status).toBe('resolved')

    // 6b. Answer worker_ask -> resumes worker over E2EE stream
    const choiceRes = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
      itemId: TEST_INBOX_QUESTION_ID,
      kind: 'worker_ask',
      decision: 'answer',
      selectedOptions: ['ARC'],
      text: 'ARC',
    })
    expect(choiceRes.item.status).toBe('resolved')

    await waitFor(() =>
      receivedEvents.some(
        e => e.sessionId === TEST_WORKER_SESSION_ID
          && e.type === 'message_complete'
          && String(e.payload.content ?? '').includes('ARC'),
      ),
    )

    // 6c. Secret Vault fail-closed: client-side rejection when kind is provided
    await expect(
      client.request('inbox.resolve', {
        itemId: TEST_INBOX_SECRET_VAULT_ID,
        kind: 'secret_vault_handoff',
        decision: 'approve',
      }),
    ).rejects.toThrowError(/DESKTOP_ONLY_SECRET_VAULT/)

    // 6d. Secret Vault fail-closed: server-side rejection over REAL E2EE even when kind is omitted
    await expect(
      client.request('inbox.resolve', {
        inboxItemId: TEST_INBOX_SECRET_VAULT_ID,
        approved: true,
      }),
    ).rejects.toMatchObject({
      name: CompanionProtocolError.name,
      code: 'DESKTOP_ONLY_SECRET_VAULT',
    })

    // 7. notes.quickCapture over REAL E2EE
    const captureRes = await client.request<{ note: QuickCaptureNote }>('notes.quickCapture', {
      content: 'Verified real X25519 + AES-256-GCM E2EE interop end-to-end',
      tags: ['e2ee', 'mobile'],
    })
    expect(captureRes.note.synced).toBe(true)
    expect(captureRes.note.text).toBe('Verified real X25519 + AES-256-GCM E2EE interop end-to-end')
    expect(captureRes.note.id).toBeTruthy()
  })

  it('completes end-to-end E2EE handshake, RPC, and streaming across blind CompanionRelayRoom (Mobile <-> Nexus Relay <-> Desktop)', async () => {
    class BridgedSocket {
      static readonly OPEN = 1
      readyState = 0
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: (() => void) | null = null
      peer: BridgedSocket | null = null
      private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>()

      accept(): void {
        this.readyState = 1
      }

      open(): void {
        this.readyState = 1
        this.onopen?.()
        for (const fn of this.listeners.get('open') ?? []) fn({})
      }

      send(data: string | ArrayBuffer): void {
        if (this.readyState !== 1)
          return
        const target = this.peer
        if (!target || target.readyState !== 1)
          return
        if (typeof data === 'string')
          relayObservedPayloads.push(data)
        queueMicrotask(() => {
          target.onmessage?.({ data })
          for (const fn of target.listeners.get('message') ?? []) fn({ data })
        })
      }

      close(): void {
        if (this.readyState === 3)
          return
        this.readyState = 3
        this.onclose?.()
        for (const fn of this.listeners.get('close') ?? []) fn({})
        const target = this.peer
        if (target && target.readyState !== 3) {
          target.readyState = 3
          target.onclose?.()
          for (const fn of target.listeners.get('close') ?? []) fn({})
        }
      }

      addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
        const set = this.listeners.get(type) ?? new Set()
        set.add(listener)
        this.listeners.set(type, set)
      }
    }

    const relayObservedPayloads: string[] = []
    class FakeWebSocketPair {
      0: BridgedSocket
      1: BridgedSocket
      constructor() {
        const clientEnd = new BridgedSocket()
        const serverEnd = new BridgedSocket()
        clientEnd.peer = serverEnd
        serverEnd.peer = clientEnd
        this[0] = clientEnd
        this[1] = serverEnd
      }
    }

    const OrigResponse = globalThis.Response
    vi.stubGlobal('WebSocketPair', FakeWebSocketPair)
    vi.stubGlobal(
      'Response',
      class extends OrigResponse {
        readonly webSocket?: unknown
        constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
          super(body, init?.status === 101 ? { ...init, status: 200 } : init)
          this.webSocket = init?.webSocket
        }
      },
    )

    let relayClient: CompanionRelayClient | null = null
    let relayAdapter: ReturnType<typeof createTestCompanionAdapter> | null = null
    try {
      const relayRoom = new CompanionRelayRoom({} as never, {})
      const roomId = 'room_relay-e2ee-test'
      const hostToken = 'host-secret-relay-token-01'
      const mobileToken = 'mobile-secret-relay-token-02'
      const pairingCode = '778899'
      const expiresAt = Date.now() + 60_000

      await relayRoom.fetch(
        new Request('https://companion-relay/membership', {
          method: 'POST',
          body: JSON.stringify({ token: hostToken, role: 'host', expiresAt }),
        }),
      )
      await relayRoom.fetch(
        new Request('https://companion-relay/membership', {
          method: 'POST',
          body: JSON.stringify({ token: mobileToken, role: 'mobile', expiresAt }),
        }),
      )

      const connectViaRelayRoom = (url: string): BridgedSocket => {
        const parsed = new URL(url)
        const proxy = new BridgedSocket()
        void relayRoom
          .fetch(
            new Request(`https://companion-relay/ws${parsed.search}`, {
              headers: { Upgrade: 'websocket' },
            }),
          )
          .then((res) => {
            const clientEnd = (res as unknown as { webSocket?: BridgedSocket }).webSocket
            if (!clientEnd) {
              proxy.close()
              return
            }
            proxy.peer = clientEnd.peer
            if (clientEnd.peer)
              clientEnd.peer.peer = proxy
            proxy.open()
          })
        return proxy
      }

      const hostKeyPair = await generateCompanionKeyPair()
      let engine!: ReturnType<typeof createCompanionSessionEngine>
      relayAdapter = createTestCompanionAdapter(
        (sessionId, type, payload) => engine.publish(sessionId, type, payload),
        { streamChunkDelayMs: 8 },
      )
      engine = createCompanionSessionEngine({
        hostId: 'desktop-relay-host',
        hostName: 'Relay Mac Studio',
        platform: 'darwin',
        hostKeyPair,
        adapter: relayAdapter,
        pairing: { roomId, pairingCode, expiresAt },
      })

      const relayEndpoint = `wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/${roomId}`
      const hostConnected = new Promise<void>((resolve) => {
        relayClient = new CompanionRelayClient({
          endpoint: relayEndpoint,
          roomId,
          token: hostToken,
          role: 'host',
          reconnect: false,
          webSocketFactory: url => connectViaRelayRoom(url) as unknown as RelayWebSocketLike,
          onSocketOpen: (socket) => {
            engine.attachSocket(socket, 'relay')
            resolve()
          },
        })
      })
      relayClient.connect()
      await hostConnected

      const uri = encodePairingUri({
        v: 1,
        hostId: 'desktop-relay-host',
        hostName: 'Relay Mac Studio',
        platform: 'darwin',
        relayUrl: relayEndpoint,
        relayToken: mobileToken,
        roomId,
        hostPublicKeyB64: hostKeyPair.publicKeyB64,
        pairingCode,
        expiresAt,
      })
      const parsed = parsePairingUri(uri)
      expect(parsed.relayToken).toBe(mobileToken)

      const seenRelayUrls: string[] = []
      client = new LiveCompanionClient({
        payload: parsed,
        transportPreference: 'relay',
        webSocketFactory: (url) => {
          seenRelayUrls.push(url)
          return connectViaRelayRoom(url) as unknown as WebSocket
        },
      })

      const streamEvents: CompanionStreamEvent[] = []
      client.onEvent(evt => streamEvents.push(evt))

      const info = await client.connect()
      expect(info.transportMode).toBe('relay')
      expect(info.hostName).toBe('Relay Mac Studio')
      expect(info.keyFingerprint).toBe(formatKeyFingerprint(hostKeyPair.publicKeyB64))
      expect(seenRelayUrls[0]).toBe(
        `${relayEndpoint}?role=mobile&token=${mobileToken}`,
      )

      const sessionsRes = await client.request<{ sessions: CompanionSession[] }>('sessions.list')
      expect(sessionsRes.sessions.some(s => s.id === TEST_LEAD_SESSION_ID)).toBe(true)

      await client.request('sessions.send', {
        sessionId: TEST_LEAD_SESSION_ID,
        message: 'Top-secret mobile relay command 99123',
        mode: 'send',
      })

      await waitFor(() =>
        streamEvents.some(
          e => e.sessionId === TEST_LEAD_SESSION_ID
            && e.type === 'message_complete'
            && String(e.payload.content ?? '').includes('Top-secret mobile relay command 99123'),
        ),
      )

      // Zero-knowledge blind relay assertion: plaintext RPC & prompt NEVER appeared on the relay wire!
      const nonHandshakeFrames = relayObservedPayloads.filter(
        text => !text.includes('"kind":"hello"') && !text.includes('"kind":"hello_ack"'),
      )
      expect(nonHandshakeFrames.length).toBeGreaterThan(4)
      for (const frameText of nonHandshakeFrames) {
        expect(frameText).not.toContain('Top-secret mobile relay command 99123')
        expect(frameText).not.toContain('sessions.send')
        expect(frameText).not.toContain('host.info')
        const parsedFrame = JSON.parse(frameText) as Record<string, unknown>
        expect(parsedFrame.v).toBe(1)
        expect(typeof parsedFrame.iv).toBe('string')
        expect(typeof parsedFrame.ct).toBe('string')
      }
    }
    finally {
      client?.disconnect()
      client = null
      relayClient?.close()
      relayAdapter?.dispose()
      vi.unstubAllGlobals()
    }
  })
})
