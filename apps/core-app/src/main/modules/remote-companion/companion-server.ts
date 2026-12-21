import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  isCompanionEncryptedFrame,
  type CompanionEncryptedFrame,
  type CompanionEventEnvelope,
  type CompanionHello,
  type CompanionHelloAck,
  type CompanionKeyPair,
  type CompanionRpcRequest,
  type CompanionRpcResponse,
  type CompanionStreamEvent,
  type PairingPayload
} from '@talex-touch/utils/remote-companion'
import type { RemoteCompanionSessionAdapter } from './session-adapter'
import { type CompanionWebSocket, upgradeCompanionWebSocket } from './companion-websocket'

export const COMPANION_MAX_FRAME_BYTES = 256 * 1024
export const COMPANION_EVENT_RING_SIZE = 512

export type CompanionSocketTransport = 'lan' | 'relay'

export interface CompanionServerPairing {
  roomId: string
  pairingCode: string
  expiresAt: number
}

export interface CompanionEngineOptions {
  hostId: string
  hostName: string
  platform: PairingPayload['platform']
  hostKeyPair: CompanionKeyPair
  adapter: RemoteCompanionSessionAdapter
  pairing?: CompanionServerPairing | null
  isDeviceRevoked?: (fingerprint: string) => boolean
  onDevicePaired?: (device: {
    publicKeyB64: string
    fingerprint: string
    transport: CompanionSocketTransport
    deviceName?: string
    devicePlatform?: string
  }) => void
  onDeviceDisconnected?: (device: { fingerprint: string }) => void
  onLog?: (message: string, meta?: Record<string, unknown>) => void
}

export interface CompanionServerOptions extends CompanionEngineOptions {
  port: number
  bindAddress?: string
  advertisedHost?: string
}

export interface CompanionSessionEngine {
  setPairing(pairing: CompanionServerPairing | null): void
  attachSocket(socket: CompanionWebSocket, transport?: CompanionSocketTransport): void
  disconnectDevice(fingerprint: string): number
  publish(
    sessionId: string,
    type: CompanionStreamEvent['type'],
    payload: Record<string, unknown>
  ): CompanionStreamEvent
  closeAllClients(): void
}

export interface CompanionServerHandle extends CompanionSessionEngine {
  readonly port: number
  readonly url: string
  readonly healthUrl: string
  close(): Promise<void>
}

interface ConnectedMobile {
  socket: CompanionWebSocket
  transport: CompanionSocketTransport
  sessionKey: CryptoKey
  fingerprint: string
  sendSeq: number
  subscribed: boolean
  replayGuard: CompanionReplayGuard
  sendChain: Promise<void>
  recvChain: Promise<void>
}

function parseJson(data: Uint8Array): unknown {
  if (data.byteLength > COMPANION_MAX_FRAME_BYTES) throw new Error('COMPANION_FRAME_TOO_LARGE')
  return JSON.parse(new TextDecoder().decode(data)) as unknown
}

function isHello(value: unknown): value is CompanionHello {
  return Boolean(
    value &&
    typeof value === 'object' &&
    (value as Record<string, unknown>).kind === 'hello' &&
    (value as Record<string, unknown>).v === 1 &&
    (value as Record<string, unknown>).sender === 'mobile' &&
    typeof (value as Record<string, unknown>).roomId === 'string' &&
    typeof (value as Record<string, unknown>).pairingCode === 'string' &&
    typeof (value as Record<string, unknown>).curve === 'string' &&
    typeof (value as Record<string, unknown>).publicKeyB64 === 'string'
  )
}

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function rpcError(id: string, code: string, message: string): CompanionRpcResponse {
  return { kind: 'rpc_response', id, ok: false, error: { code, message } }
}

function getString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value.trim() : ''
}

function sanitizeHelloMeta(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  let stripped = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0x20 && code !== 0x7f) stripped += value[i]
  }
  const cleaned = stripped.trim()
  if (!cleaned) return undefined
  return cleaned.slice(0, maxLength)
}

export class BoundedCompanionEventRing {
  private readonly items: CompanionStreamEvent[] = []

  constructor(private readonly maxSize = COMPANION_EVENT_RING_SIZE) {}

  push(event: CompanionStreamEvent): void {
    this.items.push(event)
    while (this.items.length > this.maxSize) this.items.shift()
  }

  after(seq: number): CompanionStreamEvent[] {
    return this.items.filter((event) => event.seq > seq)
  }

  get firstSeq(): number | null {
    return this.items[0]?.seq ?? null
  }

  get lastSeq(): number {
    return this.items.at(-1)?.seq ?? 0
  }
}

/**
 * Transport-agnostic E2EE companion session engine shared by both direct LAN WebSockets
 * and the outbound Nexus blind relay WebSocket client.
 */
export function createCompanionSessionEngine(
  options: CompanionEngineOptions
): CompanionSessionEngine {
  let pairing = options.pairing ?? null
  let eventSeq = 0
  const eventRing = new BoundedCompanionEventRing()
  const clients = new Set<ConnectedMobile>()

  const sendEncrypted = (
    client: ConnectedMobile,
    payload: Record<string, unknown>
  ): Promise<void> => {
    const task = client.sendChain.then(async () => {
      if (client.socket.readyState !== 1) return
      client.sendSeq += 1
      const frame = await encryptCompanionFrame(client.sessionKey, payload, client.sendSeq, 'host')
      if (client.socket.readyState !== 1) return
      client.socket.sendText(JSON.stringify(frame))
    })
    client.sendChain = task.catch(() => {})
    return task
  }

  const sendResponse = async (
    client: ConnectedMobile,
    response: CompanionRpcResponse
  ): Promise<void> => {
    await sendEncrypted(client, response as unknown as Record<string, unknown>)
  }

  const broadcast = (event: CompanionStreamEvent): void => {
    const envelope: CompanionEventEnvelope = { kind: 'stream_event', event }
    for (const client of clients) {
      if (!client.subscribed) continue
      void sendEncrypted(client, envelope as unknown as Record<string, unknown>)
    }
  }

  const resolveRpc = async (
    client: ConnectedMobile,
    request: CompanionRpcRequest
  ): Promise<void> => {
    const params = request.params && typeof request.params === 'object' ? request.params : {}
    try {
      let result: unknown
      switch (request.method) {
        case 'host.info':
          result = {
            hostId: options.hostId,
            hostName: options.hostName,
            platform: options.platform,
            protocolVersion: 1,
            publicKeyFingerprint: formatKeyFingerprint(options.hostKeyPair.publicKeyB64)
          }
          break
        case 'sessions.list':
          result = await options.adapter.listSessions()
          break
        case 'sessions.read':
          result = await options.adapter.readSession(
            getString(params, 'sessionId'),
            params.view === 'activity' ? 'activity' : 'messages',
            getString(params, 'cursor') || undefined
          )
          break
        case 'sessions.subscribe': {
          const afterSeq = Number(params.afterSeq ?? 0)
          if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
            throw new Error('COMPANION_INVALID_CURSOR')
          if (eventRing.firstSeq !== null && afterSeq < eventRing.firstSeq - 1)
            throw new Error('COMPANION_CURSOR_EXPIRED')
          client.subscribed = true
          for (const event of eventRing.after(afterSeq)) {
            await sendEncrypted(client, { kind: 'stream_event', event })
          }
          result = { subscribed: true, afterSeq, latestSeq: eventRing.lastSeq }
          break
        }
        case 'sessions.send':
          result = await options.adapter.sendSession(
            getString(params, 'sessionId'),
            getString(params, 'message') || getString(params, 'content'),
            params.mode === 'steer' ? 'steer' : params.mode === 'queue' ? 'queue' : 'send'
          )
          break
        case 'sessions.create':
          result = await options.adapter.createSession({
            title: getString(params, 'title') || 'Mobile session',
            ...(getString(params, 'initialPrompt') || getString(params, 'prompt')
              ? { initialPrompt: getString(params, 'initialPrompt') || getString(params, 'prompt') }
              : {}),
            executorProfileId: getString(params, 'executorProfileId') || 'default-pi',
            ...(getString(params, 'parentSessionId')
              ? { parentSessionId: getString(params, 'parentSessionId') }
              : {}),
            ...(getString(params, 'branch') ? { branch: getString(params, 'branch') } : {}),
            ...(getString(params, 'executor') ? { executor: getString(params, 'executor') } : {})
          })
          break
        case 'sessions.cancel':
          result = await options.adapter.cancelSession(
            getString(params, 'sessionId'),
            getString(params, 'reason') || undefined
          )
          break
        case 'inbox.list':
          result = await options.adapter.listInbox({
            ...(getString(params, 'sessionId')
              ? { sessionId: getString(params, 'sessionId') }
              : {}),
            ...(params.status === 'pending' ||
            params.status === 'answered' ||
            params.status === 'withdrawn' ||
            params.status === 'expired'
              ? { status: params.status }
              : {})
          })
          break
        case 'inbox.resolve': {
          if (params.kind === 'secret_vault_handoff') throw new Error('DESKTOP_ONLY_SECRET_VAULT')
          result = await options.adapter.resolveInbox({
            inboxItemId: getString(params, 'inboxItemId') || getString(params, 'itemId'),
            approved: params.approved === true,
            ...(getString(params, 'text') ? { text: getString(params, 'text') } : {}),
            ...(Array.isArray(params.selectedOptions)
              ? {
                  selectedOptions: params.selectedOptions.filter(
                    (item): item is string => typeof item === 'string'
                  )
                }
              : {}),
            ...(typeof params.additionalAutoTurns === 'number' &&
            Number.isSafeInteger(params.additionalAutoTurns)
              ? { additionalAutoTurns: params.additionalAutoTurns }
              : {})
          })
          break
        }
        case 'notes.quickCapture':
          result = await options.adapter.quickCapture(
            getString(params, 'content') || getString(params, 'text'),
            getString(params, 'title') || undefined
          )
          break
        default:
          throw new Error('COMPANION_METHOD_NOT_FOUND')
      }
      await sendResponse(client, { kind: 'rpc_response', id: request.id, ok: true, result })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await sendResponse(client, rpcError(request.id, message, message))
    }
  }

  const attachSocket = (
    socket: CompanionWebSocket,
    transport: CompanionSocketTransport = 'lan'
  ): void => {
    let client: ConnectedMobile | null = null
    const reject = (code: number, reason: string): void => {
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({ fingerprint: client.fingerprint })
        client = null
      }
      try {
        socket.close(code, reason)
      } catch {
        /* already closed */
      }
    }

    const startHandshake = (hello: CompanionHello): void => {
      if (!pairing || pairing.expiresAt <= Date.now()) {
        reject(1008, 'pairing required')
        return
      }
      if (
        hello.roomId !== pairing.roomId ||
        !constantTimeEquals(hello.pairingCode, pairing.pairingCode) ||
        hello.curve !== options.hostKeyPair.curve
      ) {
        reject(1008, 'pairing rejected')
        return
      }
      let fingerprint: string
      try {
        fingerprint = formatKeyFingerprint(hello.publicKeyB64)
      } catch {
        reject(1008, 'invalid public key')
        return
      }
      if (options.isDeviceRevoked?.(fingerprint)) {
        reject(1008, 'device revoked')
        return
      }
      // On persistent relay sockets, detach any prior mobile peer before re-handshaking.
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({ fingerprint: client.fingerprint })
        client = null
      }
      const activePairing = pairing
      void deriveCompanionSessionKey(
        options.hostKeyPair.privateKey,
        hello.publicKeyB64,
        hello.curve,
        activePairing.roomId,
        activePairing.pairingCode
      )
        .then((sessionKey) => {
          if (socket.readyState !== 1) return
          if (options.isDeviceRevoked?.(fingerprint)) {
            reject(1008, 'device revoked')
            return
          }
          const connected: ConnectedMobile = {
            socket,
            transport,
            sessionKey,
            fingerprint,
            sendSeq: 0,
            subscribed: false,
            replayGuard: new CompanionReplayGuard(),
            sendChain: Promise.resolve(),
            recvChain: Promise.resolve()
          }
          client = connected
          clients.add(connected)
          const ack: CompanionHelloAck = {
            kind: 'hello_ack',
            v: 1,
            curve: options.hostKeyPair.curve,
            publicKeyB64: options.hostKeyPair.publicKeyB64
          }
          socket.sendText(JSON.stringify(ack))
          const deviceName = sanitizeHelloMeta(hello.deviceName, 80)
          const devicePlatform = sanitizeHelloMeta(hello.devicePlatform, 32)
          options.onDevicePaired?.({
            publicKeyB64: hello.publicKeyB64,
            fingerprint,
            transport,
            ...(deviceName ? { deviceName } : {}),
            ...(devicePlatform ? { devicePlatform } : {})
          })
        })
        .catch(() => reject(1008, 'handshake rejected'))
    }

    const onMessage = (data: Uint8Array): void => {
      try {
        const parsed = parseJson(data)
        if (!client || (transport === 'relay' && isHello(parsed))) {
          if (!isHello(parsed)) {
            reject(1008, 'pairing required')
            return
          }
          startHandshake(parsed)
          return
        }
        if (!isCompanionEncryptedFrame(parsed)) {
          reject(1008, 'encrypted frame required')
          return
        }
        if (parsed.sender !== 'mobile') {
          reject(1008, 'reflected frame rejected')
          return
        }
        const activeClient = client
        activeClient.recvChain = activeClient.recvChain
          .then(async () => {
            if (!clients.has(activeClient)) return
            const payload = await decryptCompanionFrame(
              activeClient.sessionKey,
              parsed as CompanionEncryptedFrame,
              activeClient.replayGuard
            )
            void resolveRpc(activeClient, payload as unknown as CompanionRpcRequest)
          })
          .catch(() => reject(1008, 'invalid encrypted frame'))
      } catch {
        reject(1009, 'invalid frame')
      }
    }

    socket.onMessage(onMessage)
    socket.onClose(() => {
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({ fingerprint: client.fingerprint })
        client = null
      }
    })
  }

  return {
    setPairing(next) {
      pairing = next
    },
    attachSocket,
    disconnectDevice(fingerprint: string) {
      let disconnected = 0
      for (const connected of [...clients]) {
        if (connected.fingerprint !== fingerprint) continue
        clients.delete(connected)
        connected.socket.close(1008, 'device revoked')
        disconnected += 1
      }
      return disconnected
    },
    publish(sessionId, type, payload) {
      const event: CompanionStreamEvent = {
        seq: ++eventSeq,
        sessionId,
        timestamp: Date.now(),
        type,
        payload
      }
      eventRing.push(event)
      broadcast(event)
      return event
    },
    closeAllClients() {
      for (const connected of [...clients]) {
        clients.delete(connected)
        connected.socket.close(1001, 'server closed')
      }
    }
  }
}

export async function startCompanionServer(
  options: CompanionServerOptions
): Promise<CompanionServerHandle> {
  const engine = createCompanionSessionEngine(options)
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (path === '/health') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*'
      })
      response.end(JSON.stringify({ ok: true, hostId: options.hostId, version: 1, running: true }))
      return
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: 'NOT_FOUND' }))
  })

  server.on('upgrade', (request, socket, head) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (path !== '/companion') {
      socket.destroy()
      return
    }
    try {
      engine.attachSocket(
        upgradeCompanionWebSocket(request, socket as import('node:net').Socket, head),
        'lan'
      )
    } catch {
      socket.destroy()
    }
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.port, options.bindAddress ?? '127.0.0.1')
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : options.port
  const host =
    options.advertisedHost ??
    (options.bindAddress === '0.0.0.0' ? '127.0.0.1' : (options.bindAddress ?? '127.0.0.1'))
  options.onLog?.('Remote companion LAN server listening', { port })
  return {
    port,
    url: `ws://${host}:${port}/companion`,
    healthUrl: `http://${host}:${port}/health`,
    setPairing: (next) => engine.setPairing(next),
    attachSocket: (socket, transport) => engine.attachSocket(socket, transport),
    disconnectDevice: (fingerprint) => engine.disconnectDevice(fingerprint),
    publish: (sessionId, type, payload) => engine.publish(sessionId, type, payload),
    closeAllClients: () => engine.closeAllClients(),
    async close() {
      engine.closeAllClients()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
