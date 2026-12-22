import {
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  generateAuthNonce,
  generateCompanionKeyPair,
  signDeviceChallenge,
  type CompanionDeviceIdentityKeyPair
} from './crypto'
import type {
  CompanionEncryptedFrame,
  CompanionEventEnvelope,
  CompanionHello,
  CompanionHelloAck,
  CompanionRpcMethod,
  CompanionRpcRequest,
  CompanionRpcResponse,
  CompanionSessionSummary,
  CompanionStreamEvent,
  PairingPayload
} from './protocol'
import { buildCompanionRelayUrl, isCompanionEncryptedFrame } from './protocol'

type WebSocketLike = {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: CompanionSocketEvent) => void): void
}

interface CompanionSocketEvent {
  data?: unknown
}

type WebSocketFactory = (url: string) => WebSocketLike

function decodeSocketData(data: unknown): string {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (data instanceof Uint8Array) return new TextDecoder().decode(data)
  return String(data)
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface RemoteCompanionClientOptions {
  pairing: PairingPayload
  requestTimeoutMs?: number
  reconnect?: boolean
  deviceName?: string
  devicePlatform?: string
  /** Optional persistent ECDSA-P256 device identity for post-expiry reconnect & revocation (L075). */
  deviceId?: string
  deviceIdentity?: CompanionDeviceIdentityKeyPair
  authMode?: 'pairing' | 'device_identity'
  webSocketFactory?: WebSocketFactory
}

export class RemoteCompanionClient {
  private readonly pairing: PairingPayload
  private readonly requestTimeoutMs: number
  private readonly reconnectEnabled: boolean
  private readonly deviceName?: string
  private readonly devicePlatform?: string
  private readonly deviceIdentity?: CompanionDeviceIdentityKeyPair
  private authMode: 'pairing' | 'device_identity'
  private assignedDeviceId?: string
  private readonly webSocketFactory: WebSocketFactory
  private readonly listeners = new Map<string, Set<(event: CompanionStreamEvent) => void>>()
  private readonly pending = new Map<string, PendingRequest>()
  private replayGuard = new CompanionReplayGuard()
  private socket: WebSocketLike | null = null
  private keyPair: Awaited<ReturnType<typeof generateCompanionKeyPair>> | null = null
  private sessionKey: CryptoKey | null = null
  private pendingAuthContext = ''
  private sendSeq = 0
  private lastEventSeq = 0
  private sendChain: Promise<void> = Promise.resolve()
  private recvChain: Promise<void> = Promise.resolve()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private closedByUser = false
  private connectionPromise: Promise<void> | null = null

  constructor(options: RemoteCompanionClientOptions) {
    this.pairing = options.pairing
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000
    this.reconnectEnabled = options.reconnect !== false
    this.deviceName = options.deviceName?.trim() || undefined
    this.devicePlatform = options.devicePlatform?.trim() || undefined
    this.assignedDeviceId = options.deviceId?.trim() || undefined
    this.deviceIdentity = options.deviceIdentity
    this.authMode = options.authMode ?? (this.assignedDeviceId && this.deviceIdentity ? 'device_identity' : 'pairing')
    this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)
  }

  getDeviceId(): string | undefined {
    return this.assignedDeviceId
  }

  async connect(): Promise<void> {
    if (this.sessionKey && this.socket?.readyState === 1) return
    if (this.connectionPromise) return await this.connectionPromise
    this.closedByUser = false
    this.reconnectAttempt = 0
    this.connectionPromise = this.connectInternal().finally(() => {
      this.connectionPromise = null
    })
    return await this.connectionPromise
  }

  close(): void {
    this.closedByUser = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.socket?.close(1000, 'client closed')
    this.socket = null
    this.sessionKey = null
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('COMPANION_CLIENT_CLOSED'))
      this.pending.delete(id)
    }
  }

  onEvent(type: CompanionStreamEvent['type'] | '*', listener: (event: CompanionStreamEvent) => void): () => void {
    const current = this.listeners.get(type) ?? new Set()
    current.add(listener)
    this.listeners.set(type, current)
    return () => current.delete(listener)
  }

  async request<T = unknown>(method: CompanionRpcMethod, params: Record<string, unknown> = {}): Promise<T> {
    await this.connect()
    if (!this.sessionKey || !this.socket || this.socket.readyState !== 1) {
      throw new Error('COMPANION_NOT_CONNECTED')
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const request: CompanionRpcRequest = { kind: 'rpc_request', id, method, params }
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('COMPANION_REQUEST_TIMEOUT'))
      }, this.requestTimeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
    await this.sendEncrypted(request as unknown as Record<string, unknown>)
    return (await response) as T
  }

  async listSessions(): Promise<CompanionSessionSummary[]> {
    return await this.request<CompanionSessionSummary[]>('sessions.list')
  }

  async subscribe(afterSeq = this.lastEventSeq): Promise<void> {
    await this.request('sessions.subscribe', { afterSeq })
  }

  getLastEventSeq(): number {
    return this.lastEventSeq
  }

  private async connectInternal(): Promise<void> {
    const urls: string[] = []
    let lastError: unknown
    if (this.pairing.lanUrl) {
      urls.push(this.pairing.lanUrl)
    }
    if (this.pairing.relayUrl) {
      if (this.pairing.relayToken) {
        urls.push(
          buildCompanionRelayUrl(
            this.pairing.relayUrl,
            this.pairing.roomId,
            'mobile',
            this.pairing.relayToken,
            this.assignedDeviceId
          )
        )
      } else {
        lastError = new Error('COMPANION_RELAY_TOKEN_MISSING')
      }
    }
    for (const url of urls) {
      try {
        await this.connectTo(url)
        return
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('COMPANION_NO_ENDPOINT')
  }

  private async connectTo(url: string): Promise<void> {
    this.sendSeq = 0
    this.replayGuard = new CompanionReplayGuard()
    this.sendChain = Promise.resolve()
    this.recvChain = Promise.resolve()
    this.keyPair = await generateCompanionKeyPair()

    const useDeviceIdentity =
      this.authMode === 'device_identity' && Boolean(this.assignedDeviceId && this.deviceIdentity)
    const authNonce = this.deviceIdentity ? generateAuthNonce(16) : undefined
    const authTimestamp = this.deviceIdentity ? Date.now() : undefined
    const deviceIdForAuth = this.assignedDeviceId || 'pending'
    const authSignatureB64 =
      this.deviceIdentity && authNonce && authTimestamp
        ? await signDeviceChallenge(this.deviceIdentity.privateKey, {
            hostId: this.pairing.hostId,
            roomId: this.pairing.roomId,
            deviceId: deviceIdForAuth,
            ephemeralPublicKeyB64: this.keyPair.publicKeyB64,
            timestamp: authTimestamp,
            nonce: authNonce
          })
        : undefined
    this.pendingAuthContext = useDeviceIdentity ? authNonce! : this.pairing.pairingCode

    const socket = this.webSocketFactory(url)
    this.socket = socket

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let helloSent = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        error ? reject(error) : resolve()
      }
      const onOpen = (): void => {
        if (helloSent) return
        helloSent = true
        const hello: CompanionHello = {
          kind: 'hello',
          v: 1,
          roomId: this.pairing.roomId,
          pairingCode: useDeviceIdentity ? '' : this.pairing.pairingCode,
          curve: this.keyPair!.curve,
          publicKeyB64: this.keyPair!.publicKeyB64,
          sender: 'mobile',
          ...(this.deviceName ? { deviceName: this.deviceName } : {}),
          ...(this.devicePlatform ? { devicePlatform: this.devicePlatform } : {}),
          ...(useDeviceIdentity ? { authMode: 'device_identity' as const } : { authMode: 'pairing' as const }),
          ...(this.assignedDeviceId ? { deviceId: this.assignedDeviceId } : {}),
          ...(this.deviceIdentity
            ? {
                identityPublicKeyB64: this.deviceIdentity.publicKeyB64,
                authTimestamp,
                authNonce,
                authSignatureB64
              }
            : {})
        }
        socket.send(JSON.stringify(hello))
      }
      const onMessage = (event: CompanionSocketEvent): void => {
        if (this.sessionKey) {
          this.recvChain = this.recvChain.then(() => this.handleEncryptedMessage(event))
        } else {
          void this.handleHandshakeMessage(event, finish)
        }
      }
      const onError = (): void => finish(new Error('COMPANION_SOCKET_ERROR'))
      const onClose = (): void => {
        if (!settled) finish(new Error('COMPANION_SOCKET_CLOSED'))
        this.handleDisconnect()
      }
      socket.addEventListener('open', onOpen)
      socket.addEventListener('message', onMessage)
      socket.addEventListener('error', onError)
      socket.addEventListener('close', onClose)
      if (socket.readyState === 1) {
        onOpen()
      } else if (socket.readyState >= 2) {
        onClose()
      }
    })
    await this.subscribe(this.lastEventSeq)
  }

  private async handleHandshakeMessage(event: CompanionSocketEvent, finish: (error?: Error) => void): Promise<void> {
    try {
      const data = decodeSocketData(event.data)
      const message = JSON.parse(data) as CompanionHelloAck
      if (message.kind !== 'hello_ack' || message.v !== 1 || !this.keyPair) throw new Error('COMPANION_HANDSHAKE_REJECTED')
      if (message.publicKeyB64 !== this.pairing.hostPublicKeyB64 || message.curve !== this.keyPair.curve) {
        throw new Error('COMPANION_HOST_KEY_MISMATCH')
      }
      if (typeof message.deviceId === 'string' && message.deviceId.trim()) {
        this.assignedDeviceId = message.deviceId.trim()
        if (this.deviceIdentity) {
          this.authMode = 'device_identity'
        }
      }
      this.sessionKey = await deriveCompanionSessionKey(
        this.keyPair.privateKey,
        message.publicKeyB64,
        message.curve,
        this.pairing.roomId,
        this.pendingAuthContext
      )
      finish()
    } catch (error) {
      finish(error instanceof Error ? error : new Error('COMPANION_HANDSHAKE_REJECTED'))
    }
  }

  private async sendEncrypted(payload: Record<string, unknown>): Promise<void> {
    const task = this.sendChain.then(async () => {
      if (!this.sessionKey || !this.socket || this.socket.readyState !== 1) throw new Error('COMPANION_NOT_CONNECTED')
      this.sendSeq += 1
      const frame = await encryptCompanionFrame(this.sessionKey, payload, this.sendSeq, 'mobile')
      this.socket.send(JSON.stringify(frame))
    })
    this.sendChain = task.catch(() => {})
    return await task
  }

  private async handleEncryptedMessage(event: CompanionSocketEvent): Promise<void> {
    if (!this.sessionKey) return
    try {
      const data = decodeSocketData(event.data)
      const frame = JSON.parse(data) as CompanionEncryptedFrame
      if (!isCompanionEncryptedFrame(frame)) throw new Error('COMPANION_INVALID_FRAME')
      const payload = await decryptCompanionFrame(this.sessionKey, frame, this.replayGuard)
      if (payload.kind === 'rpc_response') this.resolveResponse(payload as unknown as CompanionRpcResponse)
      if (payload.kind === 'stream_event') this.emitEvent((payload as unknown as CompanionEventEnvelope).event)
    } catch {
      this.socket?.close(1008, 'invalid encrypted frame')
    }
  }

  private resolveResponse(response: CompanionRpcResponse): void {
    const pending = this.pending.get(response.id)
    if (!pending) return
    this.pending.delete(response.id)
    clearTimeout(pending.timer)
    if (response.ok) pending.resolve(response.result)
    else pending.reject(new Error(response.error?.message ?? 'COMPANION_RPC_FAILED'))
  }

  private emitEvent(event: CompanionStreamEvent): void {
    if (!Number.isSafeInteger(event.seq) || event.seq <= this.lastEventSeq) return
    this.lastEventSeq = event.seq
    this.listeners.get(event.type)?.forEach((listener) => listener(event))
    this.listeners.get('*')?.forEach((listener) => listener(event))
  }

  private handleDisconnect(): void {
    this.sessionKey = null
    if (this.closedByUser || !this.reconnectEnabled || this.reconnectTimer) return
    const delay = Math.min(30_000, 500 * 2 ** Math.min(6, this.reconnectAttempt))
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect().catch(() => this.handleDisconnect())
    }, delay)
  }
}
