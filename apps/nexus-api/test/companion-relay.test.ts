import { afterEach, describe, expect, it, vi } from 'vitest'
import pairingPost from '../server/api/v1/companion/pairing.post'
import pushNotifyPost from '../server/api/v1/companion/push/notify.post'
import pushRegisterPost from '../server/api/v1/companion/push/register.post'
import relayRenewPost from '../server/api/v1/companion/relay/renew.post'
import { createAppToken } from '../server/utils/auth'
import {
  assertZeroKnowledgePushBody,
  companionPushRegistry,
  isInQuietHours
} from '../server/utils/companionPush'
import {
  COMPANION_RELAY_MAX_FRAME_BYTES,
  COMPANION_RELAY_MAX_MOBILE_PEERS,
  CompanionRelayRateLimiter,
  CompanionRelayRoom,
  CompanionRelayTokenBucket,
  OpaqueCompanionFrameRing,
  validateOpaqueRelayFrame
} from '../server/utils/companionRelay'
import { createSqliteD1Database, createTestEvent, seedTestUser } from './helpers/test-runtime'

describe('companion blind relay primitives', () => {
  it('bounds opaque frames before forwarding', () => {
    expect(() => validateOpaqueRelayFrame(new Uint8Array(COMPANION_RELAY_MAX_FRAME_BYTES))).not.toThrow()
    expect(() => validateOpaqueRelayFrame(new Uint8Array(COMPANION_RELAY_MAX_FRAME_BYTES + 1))).toThrow('COMPANION_RELAY_FRAME_TOO_LARGE')
  })

  it('keeps only recent bounded ciphertext frames in memory', () => {
    const ring = new OpaqueCompanionFrameRing()
    for (let index = 0; index < 70; index += 1) ring.push(`frame-${index}`, 'host', 10_000 + index)
    expect(ring.recent(10_070)).toHaveLength(64)
    expect(ring.recent(10_070)[0]?.data).toBe('frame-6')
    expect(ring.recent(200_000)).toEqual([])
  })

  it('does not replay frames sent by the reconnecting role', () => {
    const ring = new OpaqueCompanionFrameRing()
    ring.push('host-frame', 'host', 10_000)
    ring.push('mobile-frame', 'mobile', 10_001)
    expect(ring.recent(10_001, 'mobile').map((frame) => frame.data)).toEqual(['host-frame'])
    expect(ring.recent(10_001, 'host').map((frame) => frame.data)).toEqual(['mobile-frame'])
  })

  it('rate limits each membership token independently', () => {
    const limiter = new CompanionRelayRateLimiter()
    let allowed = 0
    for (let index = 0; index < 130; index += 1) if (limiter.allow('token-a', 1_000 + index)) allowed += 1
    expect(allowed).toBe(120)
    expect(limiter.allow('token-b', 1_000)).toBe(true)
  })
})

describe('POST /api/v1/companion/pairing room hijack & auth hardening', () => {
  function createFakeRelayBinding() {
    const requestedRoomIds: string[] = []
    const memberships: Array<{ roomId: string; role: string; token: string }> = []
    const binding = {
      idFromName(name: string) {
        requestedRoomIds.push(name)
        return { name } as unknown as DurableObjectId
      },
      get(id: DurableObjectId) {
        const roomId = (id as unknown as { name: string }).name
        return {
          async fetch(_url: string, init?: RequestInit) {
            const payload = JSON.parse(String(init?.body ?? '{}')) as { role: string; token: string }
            memberships.push({ roomId, role: payload.role, token: payload.token })
            return Response.json({ ok: true })
          }
        }
      }
    } as unknown as DurableObjectNamespace
    return { binding, requestedRoomIds, memberships }
  }

  it('rejects unauthenticated pairing requests with 401', async () => {
    const db = createSqliteD1Database()
    const { binding, requestedRoomIds } = createFakeRelayBinding()
    const event = createTestEvent({
      db,
      method: 'POST',
      url: '/api/v1/companion/pairing',
      body: { roomId: 'victim-room-001' },
      env: { COMPANION_RELAY: binding } as never
    })

    await expect(pairingPost(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(requestedRoomIds).toEqual([])
  })

  it('always server-generates roomId and ignores caller-supplied roomId to prevent room hijacking', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'companion-host@example.test' })
    const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId: 'host-mac-1' })
    const { binding, requestedRoomIds, memberships } = createFakeRelayBinding()

    const makeAuthedEvent = (body: unknown) =>
      createTestEvent({
        db,
        method: 'POST',
        url: '/api/v1/companion/pairing',
        headers: { authorization: `Bearer ${token}` },
        body,
        env: { COMPANION_RELAY: binding } as never
      })

    const first = await pairingPost(makeAuthedEvent({ roomId: 'victim-room-001' }))
    const second = await pairingPost(makeAuthedEvent({ roomId: 'victim-room-001' }))

    expect(first.roomId).toMatch(/^room_[0-9a-f-]{36}$/)
    expect(second.roomId).toMatch(/^room_[0-9a-f-]{36}$/)
    expect(first.roomId).not.toBe('victim-room-001')
    expect(second.roomId).not.toBe('victim-room-001')
    expect(first.roomId).not.toBe(second.roomId)
    expect(first.hostToken).not.toBe(first.mobileToken)
    expect(first.relayUrl).toBe(`/api/v1/companion/relay/${encodeURIComponent(first.roomId)}`)

    expect(requestedRoomIds).toEqual([first.roomId, second.roomId])
    expect(requestedRoomIds).not.toContain('victim-room-001')
    expect(memberships.filter((m) => m.roomId === first.roomId).map((m) => m.role)).toEqual([
      'host',
      'mobile'
    ])
  })
})

describe('CompanionRelayRoom blind forwarding without pre-handshake replay collision', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('forwards live opaque frames between host and mobile without dumping stale frames on reconnect', async () => {
    class MockRelaySocket {
      readyState = 1
      readonly sent: Array<string | ArrayBuffer> = []
      private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>()

      accept(): void {}

      send(data: string | ArrayBuffer): void {
        this.sent.push(data)
      }

      close(): void {
        this.readyState = 3
        for (const fn of this.listeners.get('close') ?? []) fn({})
      }

      addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
        const set = this.listeners.get(type) ?? new Set()
        set.add(listener)
        this.listeners.set(type, set)
      }

      emitMessage(data: string | ArrayBuffer): void {
        for (const fn of this.listeners.get('message') ?? []) fn({ data })
      }
    }

    const createdServers: MockRelaySocket[] = []
    class MockWebSocketPair {
      0: MockRelaySocket
      1: MockRelaySocket
      constructor() {
        const client = new MockRelaySocket()
        const server = new MockRelaySocket()
        createdServers.push(server)
        this[0] = client
        this[1] = server
      }
    }

    vi.stubGlobal('WebSocketPair', MockWebSocketPair)
    vi.stubGlobal('WebSocket', { OPEN: 1 })
    const OrigResponse = globalThis.Response
    vi.stubGlobal(
      'Response',
      class extends OrigResponse {
        constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
          super(body, init?.status === 101 ? { ...init, status: 200 } : init)
        }
      }
    )

    const room = new CompanionRelayRoom({} as never, {})
    const hostToken = 'host-token-1234567890'
    const mobileToken = 'mobile-token-1234567890'
    const expiresAt = Date.now() + 60_000

    await room.fetch(
      new Request('https://companion-relay/membership', {
        method: 'POST',
        body: JSON.stringify({ token: hostToken, role: 'host', expiresAt })
      })
    )
    await room.fetch(
      new Request('https://companion-relay/membership', {
        method: 'POST',
        body: JSON.stringify({ token: mobileToken, role: 'mobile', expiresAt })
      })
    )

    // Host connects and emits an opaque frame while mobile is offline (stale frame)
    await room.fetch(
      new Request(`https://companion-relay/ws?role=host&token=${hostToken}`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    const hostServerSocket = createdServers[0]!
    hostServerSocket.emitMessage('{"v":1,"iv":"stale","ct":"stale","seq":1,"sender":"host"}')

    // Mobile connects -> must receive ZERO stale pre-handshake frames on accept()
    await room.fetch(
      new Request(`https://companion-relay/ws?role=mobile&token=${mobileToken}`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    const mobileServerSocket1 = createdServers[1]!
    expect(mobileServerSocket1.sent).toEqual([])

    // Live handshake & frames forward cleanly between peers
    mobileServerSocket1.emitMessage('{"kind":"hello","v":1}')
    expect(hostServerSocket.sent).toEqual(['{"kind":"hello","v":1}'])
    hostServerSocket.emitMessage('{"kind":"hello_ack","v":1}')
    expect(mobileServerSocket1.sent).toEqual(['{"kind":"hello_ack","v":1}'])

    // Mobile disconnects and reconnects -> still receives ZERO stale pre-handshake frames
    mobileServerSocket1.close()
    await room.fetch(
      new Request(`https://companion-relay/ws?role=mobile&token=${mobileToken}`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    const mobileServerSocket2 = createdServers[2]!
    expect(mobileServerSocket2.sent).toEqual([])
  })

  it('supports high-throughput streaming token bucket, multi-mobile concurrency, stale replacement, ping/pong, and revoke (L076)', async () => {
    const bucket = new CompanionRelayTokenBucket()
    // 90 burst frames pass immediately at t=0
    for (let i = 0; i < 90; i += 1) {
      expect(bucket.allow('stream-tok', 10_000)).toBe(true)
    }
    // 91st frame at exact same ms is throttled, then refills at 15 frames/sec (900/min)
    expect(bucket.allow('stream-tok', 10_000)).toBe(false)
    expect(bucket.allow('stream-tok', 10_200)).toBe(true)

    class MockRelaySocket {
      readyState = 1
      closedCode: number | null = null
      readonly sent: Array<string | ArrayBuffer> = []
      private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>()

      accept(): void {}
      send(data: string | ArrayBuffer): void {
        this.sent.push(data)
      }
      close(code = 1000): void {
        this.closedCode = code
        this.readyState = 3
        for (const fn of this.listeners.get('close') ?? []) fn({})
      }
      addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
        const set = this.listeners.get(type) ?? new Set()
        set.add(listener)
        this.listeners.set(type, set)
      }
      emitMessage(data: string | ArrayBuffer): void {
        for (const fn of this.listeners.get('message') ?? []) fn({ data })
      }
    }

    const createdServers: MockRelaySocket[] = []
    class MockWebSocketPair {
      0: MockRelaySocket
      1: MockRelaySocket
      constructor() {
        const client = new MockRelaySocket()
        const server = new MockRelaySocket()
        createdServers.push(server)
        this[0] = client
        this[1] = server
      }
    }

    vi.stubGlobal('WebSocketPair', MockWebSocketPair)
    vi.stubGlobal('WebSocket', { OPEN: 1 })
    const OrigResponse = globalThis.Response
    vi.stubGlobal(
      'Response',
      class extends OrigResponse {
        constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
          super(body, init?.status === 101 ? { ...init, status: 200 } : init)
        }
      }
    )

    const room = new CompanionRelayRoom({} as never, {})
    const expiresAt = Date.now() + 60_000
    const hostTok = 'host-token-multi-1234567890'
    const mobTok = 'mobile-token-multi-1234567890'
    await room.fetch(
      new Request('https://companion-relay/membership', {
        method: 'POST',
        body: JSON.stringify({ token: hostTok, role: 'host', expiresAt })
      })
    )
    await room.fetch(
      new Request('https://companion-relay/membership', {
        method: 'POST',
        body: JSON.stringify({ token: mobTok, role: 'mobile', expiresAt })
      })
    )

    // Connect host + 4 concurrent mobile devices (COMPANION_RELAY_MAX_MOBILE_PEERS)
    await room.fetch(
      new Request(`https://companion-relay/ws?role=host&token=${hostTok}`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    const hostSock = createdServers[0]!

    for (let i = 1; i <= COMPANION_RELAY_MAX_MOBILE_PEERS; i += 1) {
      const res = await room.fetch(
        new Request(`https://companion-relay/ws?role=mobile&token=${mobTok}&deviceId=dev-${i}`, {
          headers: { Upgrade: 'websocket' }
        })
      )
      expect(res.status).toBe(200)
    }

    // Reconnecting an existing deviceId replaces the stale socket instead of 409 deadlock
    const dev1Original = createdServers[1]!
    const reconnectRes = await room.fetch(
      new Request(`https://companion-relay/ws?role=mobile&token=${mobTok}&deviceId=dev-1`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    expect(reconnectRes.status).toBe(200)
    expect(dev1Original.closedCode).toBe(4001)

    // A 5th distinct mobile peer is bounded with 429
    const fifthRes = await room.fetch(
      new Request(`https://companion-relay/ws?role=mobile&token=${mobTok}&deviceId=dev-5`, {
        headers: { Upgrade: 'websocket' }
      })
    )
    expect(fifthRes.status).toBe(429)

    // Relay ping/pong keepalive responds locally without forwarding to peer
    const dev1Replacement = createdServers[createdServers.length - 1]!
    dev1Replacement.emitMessage(JSON.stringify({ kind: 'ping', ts: 12345 }))
    expect(dev1Replacement.sent.some((m) => String(m).includes('"kind":"pong"'))).toBe(true)
    expect(hostSock.sent).toEqual([])

    // Revoking device closes active socket with 1008
    const revokeRes = await room.fetch(
      new Request('https://companion-relay/revoke', {
        method: 'POST',
        body: JSON.stringify({ deviceId: 'dev-1' })
      })
    )
    expect(revokeRes.status).toBe(200)
    expect(dev1Replacement.closedCode).toBe(1008)
  })
})

describe('POST /api/v1/companion/relay/renew & zero-knowledge push (L076, L084, L093)', () => {
  afterEach(() => {
    companionPushRegistry.clear()
    vi.restoreAllMocks()
  })

  it('renews relay room membership tokens with capped 60m TTL when authenticated (L076)', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'renew-host@example.test' })
    const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId: 'host-mac-renew' })
    const forwarded: Array<{ role: string; expiresAt: number }> = []
    const binding = {
      idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
      get: () => ({
        async fetch(_url: string, init?: RequestInit) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { role: string; expiresAt: number }
          forwarded.push({ role: body.role, expiresAt: body.expiresAt })
          return Response.json({ ok: true })
        }
      })
    } as unknown as DurableObjectNamespace

    const event = createTestEvent({
      db,
      method: 'POST',
      url: '/api/v1/companion/relay/renew',
      headers: { authorization: `Bearer ${token}` },
      body: { roomId: 'room_12345678-1234-4123-8123-1234567890ab', ttlMs: 999_999_999 },
      env: { COMPANION_RELAY: binding } as never
    })
    const res = await relayRenewPost(event)
    expect(res.roomId).toBe('room_12345678-1234-4123-8123-1234567890ab')
    expect(res.hostToken).toBeTruthy()
    expect(res.mobileToken).toBeTruthy()
    expect(res.expiresAt - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000 + 5_000)
    expect(forwarded.map((f) => f.role)).toEqual(['host', 'mobile'])
  })

  it('registers zero-knowledge push endpoints, enforces forbidden plaintext rejection, and honors quiet hours (L084, L093)', async () => {
    const hostIdHash = '0123456789abcdef0123456789abcdef'
    expect(() =>
      assertZeroKnowledgePushBody({
        hostId: 'host-1',
        hostIdHash,
        eventKind: 'inbox_pending',
        prompt: 'delete production db'
      })
    ).toThrow('COMPANION_PUSH_ZERO_KNOWLEDGE_VIOLATION')
    expect(() =>
      assertZeroKnowledgePushBody({
        hostId: 'host-1',
        hostIdHash,
        eventKind: 'inbox_pending',
        command: 'rm -rf /'
      })
    ).toThrow('COMPANION_PUSH_ZERO_KNOWLEDGE_VIOLATION')

    const qh = { enabled: true, startHour: 22, endHour: 7, tzOffsetMinutes: 0 }
    expect(isInQuietHours(qh, Date.UTC(2026, 11, 21, 23, 0))).toBe(true)
    expect(isInQuietHours(qh, Date.UTC(2026, 11, 21, 3, 0))).toBe(true)
    expect(isInQuietHours(qh, Date.UTC(2026, 11, 21, 14, 0))).toBe(false)

    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'push-user@example.test' })
    const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId: 'host-mac-push' })

    const regRes = await pushRegisterPost(
      createTestEvent({
        db,
        method: 'POST',
        url: '/api/v1/companion/push/register',
        headers: { authorization: `Bearer ${token}` },
        body: {
          deviceId: 'dev-iphone-9',
          hostId: 'host-studio-9',
          platform: 'ios',
          pushToken: 'apns-token-abcdef1234567890'
        }
      })
    )
    expect(regRes.ok).toBe(true)

    const notifyRes = await pushNotifyPost(
      createTestEvent({
        db,
        method: 'POST',
        url: '/api/v1/companion/push/notify',
        headers: { authorization: `Bearer ${token}` },
        body: {
          hostId: 'host-studio-9',
          hostIdHash,
          eventKind: 'inbox_pending',
          pendingCount: 2,
          activeWorkerCount: 1,
          phaseTag: 'waiting_approval'
        }
      })
    )
    expect(notifyRes.ok).toBe(true)
    expect(notifyRes.dispatched).toBe(1)

    // Plaintext secret/command in push notify is rejected with 400
    await expect(
      pushNotifyPost(
        createTestEvent({
          db,
          method: 'POST',
          url: '/api/v1/companion/push/notify',
          headers: { authorization: `Bearer ${token}` },
          body: {
            hostId: 'host-studio-9',
            hostIdHash,
            eventKind: 'inbox_pending',
            secret: 'sk-live-supersecret'
          }
        })
      )
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('hydrates all hibernated sockets on wakeup before forwarding and closes live host socket on host token revocation (Pass 8)', async () => {
    class HibernatingMockSocket {
      readyState = 1
      closedCode: number | null = null
      closedReason: string | null = null
      readonly sent: Array<string | ArrayBuffer> = []
      private attachment: unknown = null

      serializeAttachment(val: unknown): void {
        this.attachment = val
      }
      deserializeAttachment(): unknown {
        return this.attachment
      }
      send(data: string | ArrayBuffer): void {
        this.sent.push(data)
      }
      close(code = 1000, reason = ''): void {
        this.closedCode = code
        this.closedReason = reason
        this.readyState = 3
      }
    }

    const acceptedSockets: HibernatingMockSocket[] = []
    const hostWs = new HibernatingMockSocket()
    const mobileWs = new HibernatingMockSocket()
    hostWs.serializeAttachment({ peerId: 'host', role: 'host', token: 'host-hiber-token-123456' })
    mobileWs.serializeAttachment({
      peerId: 'dev-hiber-1',
      role: 'mobile',
      token: 'mobile-hiber-token-123456'
    })
    acceptedSockets.push(hostWs, mobileWs)

    // Fresh DO instance simulating wakeup from hibernation (in-memory hostPeer & mobilePeers start empty)
    const state = {
      acceptWebSocket: (ws: HibernatingMockSocket) => acceptedSockets.push(ws),
      getWebSockets: () => acceptedSockets.filter((s) => s.readyState === 1)
    }
    vi.stubGlobal('WebSocket', { OPEN: 1 })
    const room = new CompanionRelayRoom(state as never, {})

    // Register host membership so revokeMembership counts it as active
    await room.fetch(
      new Request('https://companion-relay/membership', {
        method: 'POST',
        body: JSON.stringify({
          token: 'host-hiber-token-123456',
          role: 'host',
          expiresAt: Date.now() + 60_000
        })
      })
    )

    // Mobile speaks FIRST after hibernation wakeup -> host must ALSO be hydrated so frame is NOT dropped
    await room.webSocketMessage(
      mobileWs as unknown as WebSocket,
      '{"v":1,"iv":"aa","ct":"bb","seq":1,"sender":"mobile"}'
    )
    expect(hostWs.sent).toEqual(['{"v":1,"iv":"aa","ct":"bb","seq":1,"sender":"mobile"}'])

    // Stats endpoint also reflects hydrated peers
    const statsRes = await room.fetch(new Request('https://companion-relay/stats'))
    expect(await statsRes.json()).toMatchObject({
      ok: true,
      hostConnected: true,
      mobileCount: 1
    })

    // Revoking host token must close and clear the live host WebSocket immediately
    const revokeRes = await room.fetch(
      new Request('https://companion-relay/revoke', {
        method: 'POST',
        body: JSON.stringify({ token: 'host-hiber-token-123456' })
      })
    )
    expect(await revokeRes.json()).toMatchObject({ ok: true, revoked: 1 })
    expect(hostWs.closedCode).toBe(1008)
    expect(hostWs.closedReason).toBe('membership revoked')

    const statsAfter = await room.fetch(new Request('https://companion-relay/stats'))
    expect(await statsAfter.json()).toMatchObject({
      ok: true,
      hostConnected: false,
      mobileCount: 1
    })
  })
})
