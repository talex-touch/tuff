import type {
  CompanionConnectionState,
  CompanionHostInfo,
  CompanionRpcMethod,
  CompanionRpcRequest,
  CompanionRpcResponse,
  CompanionStreamEvent,
  CompanionTransportMode,
  CompanionTransportPreference,
  InboxResolveParams,
  PairingPayload,
} from '@/protocol/types'
import { buildRelayWebSocketUrl, computeKeyFingerprint } from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import {
  CompanionE2EESession,
  deriveSharedAesKey,
  detectCurveFromPublicKey,
  generateE2EEKeyPair,
  isE2EEFrame,
} from './e2ee'
import { MockHostEngine } from './mock-host-engine'

export interface CompanionConnectionStatus {
  state: CompanionConnectionState
  transportMode: CompanionTransportMode | null
  latencyMs: number | null
  error?: string
}

export interface CompanionTransportClient {
  readonly mode: CompanionTransportMode
  connect: () => Promise<CompanionHostInfo>
  disconnect: () => void
  resumeForeground: (afterSeq: number) => Promise<{ replayed: number, events: CompanionStreamEvent[] }>
  request: <TResult = unknown>(method: CompanionRpcMethod, params?: Record<string, unknown>) => Promise<TResult>
  onEvent: (listener: (event: CompanionStreamEvent) => void) => () => void
  onStatusChange: (listener: (status: CompanionConnectionStatus) => void) => () => void
  getQuickNotesSnapshot?: () => unknown[]
}

export interface LiveCompanionOptions {
  payload: PairingPayload
  transportPreference?: CompanionTransportPreference
  connectTimeoutMs?: number
  rpcTimeoutMs?: number
  /** Allow loopback plaintext JSON-RPC when `hostPublicKeyB64` is `'loopback-plain'` for automated E2E harnesses. */
  allowPlainLoopback?: boolean
  webSocketFactory?: (url: string) => WebSocket
}

function assertInboxResolveAllowed(method: CompanionRpcMethod, params?: Record<string, unknown>): void {
  if (method !== 'inbox.resolve' || !params)
    return
  const p = params as Partial<InboxResolveParams>
  if (p.kind === 'secret_vault_handoff') {
    throw new CompanionProtocolError(
      'SECRET_VAULT_DESKTOP_ONLY',
      'Secret Vault handoffs are desktop-only and can never be resolved on mobile.',
    )
  }
}

export class DemoCompanionClient implements CompanionTransportClient {
  readonly mode: CompanionTransportMode = 'demo'
  private readonly engine: MockHostEngine
  private readonly statusListeners = new Set<(status: CompanionConnectionStatus) => void>()

  constructor(engine = new MockHostEngine()) {
    this.engine = engine
  }

  async connect(): Promise<CompanionHostInfo> {
    this.notifyStatus({ state: 'connecting', transportMode: 'demo', latencyMs: null })
    const info = await this.engine.call<CompanionHostInfo>('host.info')
    this.notifyStatus({ state: 'connected', transportMode: 'demo', latencyMs: info.latencyMs ?? 12 })
    return info
  }

  disconnect(): void {
    this.engine.dispose()
    this.notifyStatus({ state: 'disconnected', transportMode: null, latencyMs: null })
  }

  async resumeForeground(afterSeq: number): Promise<{ replayed: number, events: CompanionStreamEvent[] }> {
    const res = await this.engine.call<{ replayed: number, events: CompanionStreamEvent[] }>('sessions.subscribe', { afterSeq })
    this.notifyStatus({ state: 'connected', transportMode: 'demo', latencyMs: 11 })
    return {
      replayed: res.replayed ?? 0,
      events: res.events ?? [],
    }
  }

  async request<TResult = unknown>(method: CompanionRpcMethod, params?: Record<string, unknown>): Promise<TResult> {
    assertInboxResolveAllowed(method, params)
    return this.engine.call<TResult>(method, params)
  }

  onEvent(listener: (event: CompanionStreamEvent) => void): () => void {
    return this.engine.onEvent(listener)
  }

  onStatusChange(listener: (status: CompanionConnectionStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  getQuickNotesSnapshot() {
    return this.engine.getQuickNotesSnapshot()
  }

  private notifyStatus(status: CompanionConnectionStatus): void {
    for (const listener of this.statusListeners)
      listener(status)
  }
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  startedAt: number
}

/**
 * Live WebSocket + E2EE Companion Client supporting direct LAN WebSocket
 * and Nexus E2EE Relay with automatic LAN -> Relay failover and foreground `afterSeq` resume.
 */
export class LiveCompanionClient implements CompanionTransportClient {
  private readonly payload: PairingPayload
  private readonly preference: CompanionTransportPreference
  private readonly connectTimeoutMs: number
  private readonly rpcTimeoutMs: number
  private readonly allowPlainLoopback: boolean
  private readonly wsFactory: (url: string) => WebSocket

  private ws: WebSocket | null = null
  private e2eeSession: CompanionE2EESession | null = null
  private activeTransport: CompanionTransportMode = 'lan'
  private state: CompanionConnectionState = 'disconnected'
  private latencyMs: number | null = null
  private rpcCounter = 0
  private lastSeq = 0
  private intentionallyClosed = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  private readonly pendingRpcs = new Map<string, PendingRpc>()
  private readonly eventListeners = new Set<(event: CompanionStreamEvent) => void>()
  private readonly statusListeners = new Set<(status: CompanionConnectionStatus) => void>()

  constructor(options: LiveCompanionOptions) {
    this.payload = options.payload
    this.preference = options.transportPreference ?? 'auto'
    this.connectTimeoutMs = options.connectTimeoutMs ?? 4500
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 12_000
    this.allowPlainLoopback = options.allowPlainLoopback ?? false
    this.wsFactory = options.webSocketFactory ?? (url => new WebSocket(url))
  }

  get mode(): CompanionTransportMode {
    return this.activeTransport
  }

  async connect(): Promise<CompanionHostInfo> {
    this.intentionallyClosed = false
    this.clearReconnectTimer()
    this.emitStatus('connecting', null, null)

    const endpoints = this.resolveCandidateEndpoints()
    if (!endpoints.length) {
      const err = new CompanionProtocolError('NO_ENDPOINT', 'No LAN or Relay endpoint available for this host.')
      this.emitStatus('error', null, null, err.message)
      throw err
    }

    let lastError: Error | null = null
    for (const candidate of endpoints) {
      try {
        await this.openTransportSocket(candidate.url, candidate.mode)
        this.activeTransport = candidate.mode
        this.reconnectAttempts = 0
        const started = performance.now()
        const hostInfo = await this.fetchHostInfoSafe()
        this.latencyMs = Math.max(1, Math.round(performance.now() - started))
        hostInfo.transportMode = candidate.mode
        hostInfo.latencyMs = this.latencyMs
        this.emitStatus('connected', candidate.mode, this.latencyMs)
        return hostInfo
      }
      catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        this.teardownSocket()
      }
    }

    const message = lastError?.message || 'Failed to connect via LAN or Relay.'
    this.emitStatus('error', null, null, message)
    throw new CompanionProtocolError('CONNECT_FAILED', message)
  }

  disconnect(): void {
    this.intentionallyClosed = true
    this.clearReconnectTimer()
    this.rejectAllPending(new CompanionProtocolError('DISCONNECTED', 'Companion client disconnected.'))
    this.teardownSocket()
    this.emitStatus('disconnected', null, null)
  }

  async resumeForeground(afterSeq: number): Promise<{ replayed: number, events: CompanionStreamEvent[] }> {
    const cursor = Math.max(afterSeq, this.lastSeq)
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      await this.connect()
    }
    const res = await this.request<{ replayed?: number, events?: CompanionStreamEvent[], lastSeq?: number }>(
      'sessions.subscribe',
      { afterSeq: cursor },
    )
    if (typeof res.lastSeq === 'number' && res.lastSeq > this.lastSeq)
      this.lastSeq = res.lastSeq
    return {
      replayed: res.replayed ?? res.events?.length ?? 0,
      events: res.events ?? [],
    }
  }

  async request<TResult = unknown>(method: CompanionRpcMethod, params?: Record<string, unknown>): Promise<TResult> {
    assertInboxResolveAllowed(method, params)

    const socket = this.ws
    if (!socket || socket.readyState !== WebSocket.OPEN)
      throw new CompanionProtocolError('NOT_CONNECTED', 'Companion transport is not connected.')

    const id = `rpc-${++this.rpcCounter}-${Date.now().toString(36)}`
    const req: CompanionRpcRequest = { id, method, params }

    const wirePayload = this.e2eeSession
      ? JSON.stringify(await this.e2eeSession.encryptJson(req))
      : JSON.stringify(req)

    return new Promise<TResult>((resolve, reject) => {
      const startedAt = performance.now()
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id)
        reject(new CompanionProtocolError('RPC_TIMEOUT', `RPC timed out: ${method}`))
      }, this.rpcTimeoutMs)

      this.pendingRpcs.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
        startedAt,
      })

      try {
        socket.send(wirePayload)
      }
      catch (error) {
        clearTimeout(timer)
        this.pendingRpcs.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  onEvent(listener: (event: CompanionStreamEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  onStatusChange(listener: (status: CompanionConnectionStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  private resolveCandidateEndpoints(): Array<{ mode: 'lan' | 'relay', url: string }> {
    const out: Array<{ mode: 'lan' | 'relay', url: string }> = []
    const lan = this.payload.lanUrl?.trim()
    const relay = this.payload.relayUrl?.trim()
      ? buildRelayWebSocketUrl(this.payload.relayUrl.trim(), this.payload.roomId)
      : undefined

    if (this.preference === 'lan') {
      if (lan)
        out.push({ mode: 'lan', url: lan })
      return out
    }
    if (this.preference === 'relay') {
      if (relay)
        out.push({ mode: 'relay', url: relay })
      return out
    }
    if (lan)
      out.push({ mode: 'lan', url: lan })
    if (relay)
      out.push({ mode: 'relay', url: relay })
    return out
  }

  private async openTransportSocket(url: string, mode: 'lan' | 'relay'): Promise<void> {
    const usePlain = this.allowPlainLoopback && this.payload.hostPublicKeyB64 === 'loopback-plain'
    let localKeyPair: Awaited<ReturnType<typeof generateE2EEKeyPair>> | null = null

    if (!usePlain) {
      const curve = detectCurveFromPublicKey(this.payload.hostPublicKeyB64)
      localKeyPair = await generateE2EEKeyPair(curve)
      const sharedAes = await deriveSharedAesKey(localKeyPair, this.payload.hostPublicKeyB64, this.payload.roomId)
      this.e2eeSession = new CompanionE2EESession(sharedAes, 'mobile')
    }
    else {
      this.e2eeSession = null
    }

    await new Promise<void>((resolve, reject) => {
      const ws = this.wsFactory(url)
      this.ws = ws
      let settled = false

      const timeout = setTimeout(() => {
        if (settled)
          return
        settled = true
        try {
          ws.close()
        }
        catch {
          // Ignore close error on timeout.
        }
        reject(new CompanionProtocolError('CONNECT_TIMEOUT', `Timed out connecting to ${mode} endpoint.`))
      }, this.connectTimeoutMs)

      ws.onopen = () => {
        if (settled)
          return
        settled = true
        clearTimeout(timeout)

        // Send initial handshake hello carrying pairingCode + ephemeral mobile public key.
        try {
          ws.send(JSON.stringify({
            type: 'hello',
            v: 1,
            role: 'mobile',
            roomId: this.payload.roomId,
            pairingCode: this.payload.pairingCode,
            mobilePublicKeyB64: localKeyPair?.publicKeyB64 ?? null,
            curve: localKeyPair?.curve ?? null,
          }))
        }
        catch {
          // Ignore if server doesn't require hello.
        }
        resolve()
      }

      ws.onerror = () => {
        if (settled)
          return
        settled = true
        clearTimeout(timeout)
        reject(new CompanionProtocolError('SOCKET_ERROR', `WebSocket error on ${mode} endpoint.`))
      }

      ws.onmessage = (event) => {
        void this.handleIncomingMessage(event.data)
      }

      ws.onclose = () => {
        if (!settled) {
          settled = true
          clearTimeout(timeout)
          reject(new CompanionProtocolError('SOCKET_CLOSED', `WebSocket closed during ${mode} handshake.`))
          return
        }
        this.rejectAllPending(new CompanionProtocolError('SOCKET_CLOSED', 'Connection closed.'))
        if (!this.intentionallyClosed)
          this.scheduleReconnect()
      }
    })
  }

  private async handleIncomingMessage(rawData: unknown): Promise<void> {
    try {
      const text = typeof rawData === 'string'
        ? rawData
        : rawData instanceof ArrayBuffer
          ? new TextDecoder().decode(rawData)
          : String(rawData)

      const parsed = JSON.parse(text) as unknown
      const decoded = isE2EEFrame(parsed) && this.e2eeSession
        ? await this.e2eeSession.decryptJson<Record<string, unknown>>(parsed)
        : (parsed as Record<string, unknown>)

      if (!decoded || typeof decoded !== 'object')
        return

      // RPC response frame
      if (typeof decoded.id === 'string' && typeof decoded.ok === 'boolean') {
        const resp = decoded as unknown as CompanionRpcResponse
        const pending = this.pendingRpcs.get(resp.id)
        if (!pending)
          return
        clearTimeout(pending.timer)
        this.pendingRpcs.delete(resp.id)
        this.latencyMs = Math.max(1, Math.round(performance.now() - pending.startedAt))

        if (resp.ok)
          pending.resolve(resp.result)
        else
          pending.reject(new CompanionProtocolError(resp.error?.code || 'RPC_ERROR', resp.error?.message || 'Host RPC failed'))
        return
      }

      // Stream event frame
      if (typeof decoded.seq === 'number' && typeof decoded.type === 'string' && typeof decoded.sessionId === 'string') {
        const evt = decoded as unknown as CompanionStreamEvent
        if (evt.seq > this.lastSeq)
          this.lastSeq = evt.seq
        for (const listener of this.eventListeners)
          listener(evt)
      }
    }
    catch {
      // Malformed or undecryptable frames are safely dropped without crashing the UI.
    }
  }

  private async fetchHostInfoSafe(): Promise<CompanionHostInfo> {
    const fingerprint = await computeKeyFingerprint(this.payload.hostPublicKeyB64)
    try {
      const remote = await this.request<Partial<CompanionHostInfo>>('host.info')
      return {
        hostId: remote.hostId || this.payload.hostId,
        hostName: remote.hostName || this.payload.hostName,
        platform: remote.platform || this.payload.platform,
        appVersion: remote.appVersion || '2.4.17',
        protocolVersion: 1,
        transportMode: this.activeTransport,
        keyFingerprint: remote.keyFingerprint || fingerprint,
        lanUrl: this.payload.lanUrl,
        relayUrl: this.payload.relayUrl,
        roomId: this.payload.roomId,
        connectedAt: Date.now(),
      }
    }
    catch {
      return {
        hostId: this.payload.hostId,
        hostName: this.payload.hostName,
        platform: this.payload.platform,
        appVersion: '2.4.17',
        protocolVersion: 1,
        transportMode: this.activeTransport,
        keyFingerprint: fingerprint,
        lanUrl: this.payload.lanUrl,
        relayUrl: this.payload.relayUrl,
        roomId: this.payload.roomId,
        connectedAt: Date.now(),
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.intentionallyClosed || this.reconnectTimer)
      return
    this.reconnectAttempts += 1
    const delayMs = Math.min(12_000, 900 * (2 ** Math.min(this.reconnectAttempts - 1, 4)))
    this.emitStatus('reconnecting', this.activeTransport, this.latencyMs)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
        .then(() => this.resumeForeground(this.lastSeq))
        .catch(() => {
          this.scheduleReconnect()
        })
    }, delayMs)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private teardownSocket(): void {
    if (this.ws) {
      try {
        this.ws.onopen = null
        this.ws.onmessage = null
        this.ws.onerror = null
        this.ws.onclose = null
        this.ws.close()
      }
      catch {
        // Ignore teardown close errors.
      }
      this.ws = null
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [, pending] of this.pendingRpcs) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingRpcs.clear()
  }

  private emitStatus(
    state: CompanionConnectionState,
    transportMode: CompanionTransportMode | null,
    latencyMs: number | null,
    error?: string,
  ): void {
    this.state = state
    for (const listener of this.statusListeners)
      listener({ state, transportMode, latencyMs, error })
  }
}

export function buildLoopbackPairingPayload(hostUrl: string, pairingCode: string, hostPublicKeyB64?: string): PairingPayload {
  return {
    v: 1,
    hostId: `loopback-${hostUrl.replace(/[^a-z0-9]/gi, '').slice(-12) || 'local'}`,
    hostName: 'Local Tuff Host',
    platform: 'macos',
    lanUrl: hostUrl,
    roomId: `local-${pairingCode || 'dev'}`,
    hostPublicKeyB64: hostPublicKeyB64 || 'loopback-plain',
    pairingCode: pairingCode || '000000',
    expiresAt: Date.now() + 3_600_000,
  }
}
