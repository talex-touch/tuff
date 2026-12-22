import type { DurableObjectState } from '@cloudflare/workers-types'

export const COMPANION_RELAY_MAX_FRAME_BYTES = 256 * 1024
export const COMPANION_RELAY_RING_SIZE = 64
export const COMPANION_RELAY_FRAME_TTL_MS = 2 * 60 * 1000
/** Control/default per-token rate limit (kept at 120/min for control-plane & pairing tests). */
export const COMPANION_RELAY_RATE_LIMIT = 120
/** Stream forwarding token-bucket sustained rate (900 frames/min = 15 frames/sec) + burst allowance (L076). */
export const COMPANION_RELAY_STREAM_RATE_LIMIT = 900
export const COMPANION_RELAY_STREAM_BURST = 90
export const COMPANION_RELAY_MAX_MOBILE_PEERS = 4
export const COMPANION_PAIRING_RATE_LIMIT = 10
export const COMPANION_RELAY_MEMBERSHIP_TTL_MS = 10 * 60 * 1000
export const COMPANION_RELAY_MAX_MEMBERSHIP_TTL_MS = 60 * 60 * 1000

export type CompanionRelayRole = 'host' | 'mobile'

export interface CompanionRelayEnvironment {
  COMPANION_RELAY?: DurableObjectNamespace
}

interface BufferedOpaqueFrame {
  data: string | ArrayBuffer
  createdAt: number
  sender: CompanionRelayRole
}

interface RoomPeer {
  id: string
  role: CompanionRelayRole
  socket: WebSocket
  token: string
  connectedAt: number
}

interface RelayMembership {
  role: CompanionRelayRole
  expiresAt: number
  deviceId?: string
}

interface HibernatingAttachment {
  peerId: string
  role: CompanionRelayRole
  token: string
}

function byteLength(data: string | ArrayBuffer | ArrayBufferView): number {
  if (typeof data === 'string') return new TextEncoder().encode(data).byteLength
  if (data instanceof ArrayBuffer) return data.byteLength
  return data.byteLength
}

function toForwardableData(data: string | ArrayBuffer | ArrayBufferView): string | ArrayBuffer {
  if (typeof data === 'string' || data instanceof ArrayBuffer) return data
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

function isHeartbeatPing(data: string | ArrayBuffer | ArrayBufferView): boolean {
  if (typeof data !== 'string' || data.length > 64) return false
  const trimmed = data.trim()
  if (trimmed === '{"kind":"ping"}' || trimmed === '{"type":"ping"}') return true
  if (!trimmed.startsWith('{"kind":"ping"') && !trimmed.startsWith('{"type":"ping"')) return false
  try {
    const parsed = JSON.parse(trimmed) as { kind?: unknown; type?: unknown }
    return parsed.kind === 'ping' || parsed.type === 'ping'
  } catch {
    return false
  }
}

export class OpaqueCompanionFrameRing {
  private readonly frames: BufferedOpaqueFrame[] = []

  push(data: string | ArrayBuffer, sender: CompanionRelayRole, now = Date.now()): void {
    this.prune(now)
    this.frames.push({ data, sender, createdAt: now })
    while (this.frames.length > COMPANION_RELAY_RING_SIZE) this.frames.shift()
  }

  recent(now = Date.now(), excludeSender?: CompanionRelayRole): Array<{ data: string | ArrayBuffer; sender: CompanionRelayRole }> {
    this.prune(now)
    return this.frames
      .filter(({ sender }) => sender !== excludeSender)
      .map(({ data, sender }) => ({ data, sender }))
  }

  private prune(now: number): void {
    while (this.frames[0] && now - this.frames[0].createdAt > COMPANION_RELAY_FRAME_TTL_MS) this.frames.shift()
  }
}

export class CompanionRelayRateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(private readonly maxHits = COMPANION_RELAY_RATE_LIMIT) {}

  allow(token: string, now = Date.now()): boolean {
    const recent = (this.hits.get(token) ?? []).filter((timestamp) => now - timestamp < 60_000)
    if (recent.length >= this.maxHits) {
      this.hits.set(token, recent)
      return false
    }
    recent.push(now)
    this.hits.set(token, recent)
    return true
  }
}

/**
 * Token-bucket limiter designed for live E2EE LLM token streaming over the blind relay (L076):
 * allows short high-rate bursts while enforcing a smooth sustained frames/minute ceiling per token
 * without prematurely closing healthy streaming sessions with 1013.
 */
export class CompanionRelayTokenBucket {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>()
  private readonly refillPerMs: number

  constructor(
    private readonly sustainedPerMinute = COMPANION_RELAY_STREAM_RATE_LIMIT,
    private readonly burstCapacity = COMPANION_RELAY_STREAM_BURST
  ) {
    this.refillPerMs = Math.max(1, sustainedPerMinute) / 60_000
  }

  allow(token: string, now = Date.now(), cost = 1): boolean {
    const existing = this.buckets.get(token)
    const capacity = Math.max(this.burstCapacity, cost)
    if (!existing) {
      const remaining = capacity - cost
      this.buckets.set(token, { tokens: remaining, updatedAt: now })
      return remaining >= 0
    }
    const elapsed = Math.max(0, now - existing.updatedAt)
    const replenished = Math.min(capacity, existing.tokens + elapsed * this.refillPerMs)
    if (replenished < cost) {
      this.buckets.set(token, { tokens: replenished, updatedAt: now })
      return false
    }
    this.buckets.set(token, { tokens: replenished - cost, updatedAt: now })
    return true
  }

  prune(now = Date.now(), idleMs = 5 * 60_000): void {
    for (const [token, bucket] of this.buckets) {
      if (now - bucket.updatedAt > idleMs) this.buckets.delete(token)
    }
  }
}

export function validateOpaqueRelayFrame(data: string | ArrayBuffer | ArrayBufferView): void {
  if (byteLength(data) > COMPANION_RELAY_MAX_FRAME_BYTES) throw new Error('COMPANION_RELAY_FRAME_TOO_LARGE')
}

export class CompanionRelayRoom {
  private hostPeer: RoomPeer | null = null
  private readonly mobilePeers = new Map<string, RoomPeer>()
  private readonly tokens = new Map<string, RelayMembership>()
  private readonly streamLimiter = new CompanionRelayTokenBucket()

  constructor(private readonly state: DurableObjectState, private readonly env: CompanionRelayEnvironment) {
    void this.env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    this.pruneMemberships()
    if (url.pathname === '/membership' && request.method === 'POST') return await this.registerMembership(request)
    if (url.pathname === '/revoke' && request.method === 'POST') return await this.revokeMembership(request)
    if (url.pathname === '/stats' && request.method === 'GET') {
      this.hydrateHibernatedPeers()
      return Response.json({
        ok: true,
        hostConnected: this.hostPeer !== null,
        mobileCount: this.mobilePeers.size,
        activeMemberships: this.tokens.size
      })
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required', { status: 426 })
    }
    const token = url.searchParams.get('token') ?? ''
    const role = url.searchParams.get('role')
    const membership = this.tokens.get(token)
    if (!token || (role !== 'host' && role !== 'mobile') || membership?.role !== role || membership.expiresAt <= Date.now()) {
      return new Response('Unauthorized', { status: 401 })
    }

    const rawDeviceId = url.searchParams.get('deviceId')?.trim() || membership.deviceId || ''
    const peerId = role === 'host' ? 'host' : rawDeviceId || `mobile:${token}`

    if (role === 'host') {
      // Allow seamless host replacement after network flap / process restart without 409 deadlock.
      if (this.hostPeer) {
        try {
          this.hostPeer.socket.close(4001, 'replaced by newer host socket')
        } catch {
          /* already closed */
        }
        this.hostPeer = null
      }
    } else {
      const existingMobile = this.mobilePeers.get(peerId)
      if (existingMobile) {
        // Same mobile device reconnecting (e.g. Wi-Fi -> 5G handoff): cleanly replace stale socket.
        try {
          existingMobile.socket.close(4001, 'replaced by reconnecting mobile peer')
        } catch {
          /* already closed */
        }
        this.mobilePeers.delete(peerId)
      } else if (this.mobilePeers.size >= COMPANION_RELAY_MAX_MOBILE_PEERS) {
        return new Response('Max concurrent mobile peers reached', { status: 429 })
      }
    }

    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]

    const useHibernation =
      typeof (this.state as unknown as { acceptWebSocket?: (ws: WebSocket, tags?: string[]) => void })
        ?.acceptWebSocket === 'function'

    if (useHibernation) {
      ;(this.state as unknown as { acceptWebSocket: (ws: WebSocket, tags?: string[]) => void }).acceptWebSocket(
        server,
        [role, peerId]
      )
      const attachable = server as unknown as { serializeAttachment?: (val: HibernatingAttachment) => void }
      attachable.serializeAttachment?.({ peerId, role, token })
    } else {
      server.accept()
    }

    const peer: RoomPeer = { id: peerId, role, socket: server, token, connectedAt: Date.now() }
    if (role === 'host') {
      this.hostPeer = peer
    } else {
      this.mobilePeers.set(peerId, peer)
    }

    // Do NOT replay stale buffered frames on accept(): reconnecting peers must complete a fresh
    // E2EE hello/hello_ack handshake first, after which sessions.subscribe(afterSeq) performs
    // authoritative post-handshake event replay on the Desktop host.
    if (!useHibernation) {
      server.addEventListener('message', (event) => {
        this.handleSocketMessage(peer, event.data as string | ArrayBuffer | ArrayBufferView)
      })
      const cleanup = () => this.removePeer(peer)
      server.addEventListener('close', cleanup)
      server.addEventListener('error', cleanup)
    }

    return new Response(null, { status: 101, webSocket: client })
  }

  /** Cloudflare Durable Object WebSocket Hibernation hook. */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.hydrateHibernatedPeers()
    const peer = this.resolveHibernatedPeer(ws)
    if (!peer) {
      ws.close(1008, 'unknown peer')
      return
    }
    this.handleSocketMessage(peer, message)
  }

  /** Cloudflare Durable Object WebSocket Hibernation close hook. */
  async webSocketClose(ws: WebSocket): Promise<void> {
    this.hydrateHibernatedPeers()
    const peer = this.resolveHibernatedPeer(ws)
    if (peer) this.removePeer(peer)
  }

  /** Cloudflare Durable Object WebSocket Hibernation error hook. */
  async webSocketError(ws: WebSocket): Promise<void> {
    this.hydrateHibernatedPeers()
    const peer = this.resolveHibernatedPeer(ws)
    if (peer) this.removePeer(peer)
  }

  /**
   * Hydrates all live hibernated sockets tracked by DurableObjectState.getWebSockets()
   * so forwarding, stats, and revocation never drop frames to peers that have not yet spoken
   * since wakeup.
   */
  private hydrateHibernatedPeers(): void {
    const getWebSockets = (this.state as unknown as { getWebSockets?: () => WebSocket[] })
      ?.getWebSockets
    if (typeof getWebSockets !== 'function') return
    for (const sock of getWebSockets.call(this.state)) {
      this.resolveHibernatedPeer(sock)
    }
  }

  private resolveHibernatedPeer(ws: WebSocket): RoomPeer | null {
    if (this.hostPeer?.socket === ws) return this.hostPeer
    for (const peer of this.mobilePeers.values()) {
      if (peer.socket === ws) return peer
    }
    const readable = ws as unknown as { deserializeAttachment?: () => HibernatingAttachment | null }
    const meta = readable.deserializeAttachment?.()
    if (!meta) return null
    const restored: RoomPeer = {
      id: meta.peerId,
      role: meta.role,
      socket: ws,
      token: meta.token,
      connectedAt: Date.now()
    }
    if (meta.role === 'host') this.hostPeer = restored
    else this.mobilePeers.set(meta.peerId, restored)
    return restored
  }

  private handleSocketMessage(peer: RoomPeer, data: string | ArrayBuffer | ArrayBufferView): void {
    if (isHeartbeatPing(data)) {
      if (peer.socket.readyState === WebSocket.OPEN) {
        try {
          peer.socket.send('{"kind":"pong"}')
        } catch {
          /* peer closed */
        }
      }
      return
    }
    try {
      validateOpaqueRelayFrame(data)
    } catch {
      peer.socket.close(1009, 'frame too large')
      return
    }
    if (!this.streamLimiter.allow(peer.token)) {
      peer.socket.close(1013, 'rate limit')
      return
    }
    const forwardable = toForwardableData(data)
    if (peer.role === 'host') {
      // Blind fan-out to all connected mobile peers; each mobile decrypts only frames matching its session key.
      for (const mobile of this.mobilePeers.values()) {
        if (mobile.socket.readyState === WebSocket.OPEN) {
          try {
            mobile.socket.send(forwardable)
          } catch {
            /* mobile peer disconnected */
          }
        }
      }
      return
    }
    if (this.hostPeer?.socket.readyState === WebSocket.OPEN) {
      try {
        this.hostPeer.socket.send(forwardable)
      } catch {
        /* host disconnected */
      }
    }
  }

  private removePeer(peer: RoomPeer): void {
    if (peer.role === 'host') {
      if (this.hostPeer?.socket === peer.socket) this.hostPeer = null
      return
    }
    const current = this.mobilePeers.get(peer.id)
    if (current?.socket === peer.socket) {
      this.mobilePeers.delete(peer.id)
    }
  }

  private async registerMembership(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      token?: unknown
      role?: unknown
      expiresAt?: unknown
      deviceId?: unknown
    }
    const now = Date.now()
    const expiresAt =
      typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt)
        ? Math.min(body.expiresAt, now + COMPANION_RELAY_MAX_MEMBERSHIP_TTL_MS)
        : now + COMPANION_RELAY_MEMBERSHIP_TTL_MS
    if (
      typeof body.token !== 'string' ||
      body.token.length < 16 ||
      body.token.length > 256 ||
      (body.role !== 'host' && body.role !== 'mobile') ||
      expiresAt <= now
    ) {
      return new Response('Invalid membership', { status: 400 })
    }
    const deviceId =
      typeof body.deviceId === 'string' && body.deviceId.trim().length > 0 && body.deviceId.length <= 128
        ? body.deviceId.trim()
        : undefined
    this.tokens.set(body.token, { role: body.role, expiresAt, ...(deviceId ? { deviceId } : {}) })
    return Response.json({ ok: true, expiresAt })
  }

  private async revokeMembership(request: Request): Promise<Response> {
    this.hydrateHibernatedPeers()
    const body = (await request.json()) as { token?: unknown; deviceId?: unknown }
    let revoked = 0
    if (typeof body.token === 'string' && body.token) {
      if (this.tokens.delete(body.token)) revoked += 1
      if (this.hostPeer?.token === body.token) {
        try {
          this.hostPeer.socket.close(1008, 'membership revoked')
        } catch {
          /* ignore */
        }
        this.hostPeer = null
      }
      for (const [id, peer] of this.mobilePeers) {
        if (peer.token === body.token) {
          try {
            peer.socket.close(1008, 'membership revoked')
          } catch {
            /* ignore */
          }
          this.mobilePeers.delete(id)
        }
      }
    }
    if (typeof body.deviceId === 'string' && body.deviceId.trim()) {
      const targetDevice = body.deviceId.trim()
      for (const [token, mem] of this.tokens) {
        if (mem.deviceId === targetDevice) {
          this.tokens.delete(token)
          revoked += 1
        }
      }
      const peer = this.mobilePeers.get(targetDevice)
      if (peer) {
        try {
          peer.socket.close(1008, 'device revoked')
        } catch {
          /* ignore */
        }
        this.mobilePeers.delete(targetDevice)
      }
    }
    return Response.json({ ok: true, revoked })
  }

  private pruneMemberships(now = Date.now()): void {
    for (const [token, membership] of this.tokens) {
      if (membership.expiresAt <= now) this.tokens.delete(token)
    }
    this.streamLimiter.prune(now)
  }
}
