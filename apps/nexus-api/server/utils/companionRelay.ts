import type { DurableObjectState } from '@cloudflare/workers-types'

export const COMPANION_RELAY_MAX_FRAME_BYTES = 256 * 1024
export const COMPANION_RELAY_RING_SIZE = 64
export const COMPANION_RELAY_FRAME_TTL_MS = 2 * 60 * 1000
export const COMPANION_RELAY_RATE_LIMIT = 120
export const COMPANION_PAIRING_RATE_LIMIT = 10
export const COMPANION_RELAY_MEMBERSHIP_TTL_MS = 10 * 60 * 1000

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
  role: CompanionRelayRole
  socket: WebSocket
  token: string
}

interface RelayMembership {
  role: CompanionRelayRole
  expiresAt: number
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

export function validateOpaqueRelayFrame(data: string | ArrayBuffer | ArrayBufferView): void {
  if (byteLength(data) > COMPANION_RELAY_MAX_FRAME_BYTES) throw new Error('COMPANION_RELAY_FRAME_TOO_LARGE')
}

export class CompanionRelayRoom {
  private readonly peers = new Map<CompanionRelayRole, RoomPeer>()
  private readonly tokens = new Map<string, RelayMembership>()
  private readonly limiter = new CompanionRelayRateLimiter()

  constructor(private readonly state: DurableObjectState, private readonly env: CompanionRelayEnvironment) {
    void this.state
    void this.env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    this.pruneMemberships()
    if (url.pathname === '/membership' && request.method === 'POST') return await this.registerMembership(request)
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket upgrade required', { status: 426 })
    const token = url.searchParams.get('token') ?? ''
    const role = url.searchParams.get('role')
    const membership = this.tokens.get(token)
    if (!token || (role !== 'host' && role !== 'mobile') || membership?.role !== role || membership.expiresAt <= Date.now()) return new Response('Unauthorized', { status: 401 })
    if (this.peers.has(role)) return new Response('Peer already connected', { status: 409 })
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    server.accept()
    const peer: RoomPeer = { role, socket: server, token }
    this.peers.set(role, peer)
    // Do NOT replay stale buffered frames on accept(): reconnecting peers must complete a fresh
    // E2EE hello/hello_ack handshake first, after which sessions.subscribe(afterSeq) performs
    // authoritative post-handshake event replay on the Desktop host.
    server.addEventListener('message', (event) => {
      const data = event.data as string | ArrayBuffer | ArrayBufferView
      try { validateOpaqueRelayFrame(data) } catch { server.close(1009, 'frame too large'); return }
      if (!this.limiter.allow(token)) { server.close(1013, 'rate limit'); return }
      const forwardable = toForwardableData(data)
      const other = role === 'host' ? this.peers.get('mobile') : this.peers.get('host')
      if (other?.socket.readyState === WebSocket.OPEN) {
        try { other.socket.send(forwardable) } catch { /* peer disconnected */ }
      }
    })
    const cleanup = () => { if (this.peers.get(role)?.socket === server) this.peers.delete(role) }
    server.addEventListener('close', cleanup)
    server.addEventListener('error', cleanup)
    return new Response(null, { status: 101, webSocket: client })
  }

  private async registerMembership(request: Request): Promise<Response> {
    const body = await request.json() as { token?: unknown; role?: unknown; expiresAt?: unknown }
    const now = Date.now()
    const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt)
      ? Math.min(body.expiresAt, now + COMPANION_RELAY_MEMBERSHIP_TTL_MS)
      : now + COMPANION_RELAY_MEMBERSHIP_TTL_MS
    if (
      typeof body.token !== 'string'
      || body.token.length < 16
      || body.token.length > 256
      || (body.role !== 'host' && body.role !== 'mobile')
      || expiresAt <= now
    ) return new Response('Invalid membership', { status: 400 })
    this.tokens.set(body.token, { role: body.role, expiresAt })
    return Response.json({ ok: true })
  }

  private pruneMemberships(now = Date.now()): void {
    for (const [token, membership] of this.tokens) {
      if (membership.expiresAt <= now) this.tokens.delete(token)
    }
  }
}
