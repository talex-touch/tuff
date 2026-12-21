import type {
  CompanionHello,
  CompanionHelloAck,
} from '@talex-touch/utils/remote-companion'
import type {
  CompanionConnectionState,
  CompanionHostInfo,
  CompanionMessage,
  CompanionRpcMethod,
  CompanionRpcRequest,
  CompanionRpcResponse,
  CompanionSession,
  CompanionStreamEvent,
  CompanionTransportMode,
  CompanionTransportPreference,
  HumanInboxItem,
  InboxItemKind,
  InboxResolveParams,
  MessageVoiceClip,
  PairingPayload,
  QuickCaptureNote,
  SendMessageMode,
  SessionExecutor,
  SessionRole,
  SessionStatus,
} from '@/protocol/types'
import {
  assertValidLanUrl,
  buildRelayWebSocketUrl,
  formatHostKeyFingerprint,
} from '@/protocol/pairing'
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
  /** Head start (ms) given to direct LAN before starting CF Relay in parallel (Happy Eyeballs). */
  lanRaceHeadStartMs?: number
  /** Initial delay (ms) before probing direct LAN while connected over CF Relay. Set 0 to disable background auto-upgrade. */
  lanUpgradeInitialDelayMs?: number
  /** Interval (ms) for background direct-LAN upgrade probes while on CF Relay. */
  lanUpgradeIntervalMs?: number
  webSocketFactory?: (url: string) => WebSocket
}

const WS_OPEN = 1

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertInboxResolveAllowed(method: CompanionRpcMethod, params?: Record<string, unknown>): void {
  if (method !== 'inbox.resolve' || !params)
    return
  const p = params as Partial<InboxResolveParams>
  if (p.kind === 'secret_vault_handoff') {
    throw new CompanionProtocolError(
      'DESKTOP_ONLY_SECRET_VAULT',
      'DESKTOP_ONLY_SECRET_VAULT: Secret Vault handoffs are desktop-only and can never be resolved on mobile.',
    )
  }
}

function normalizeSessionStatus(rawStatus: unknown): SessionStatus {
  switch (rawStatus) {
    case 'idle':
    case 'running':
    case 'streaming':
    case 'waiting_input':
    case 'completed':
    case 'error':
      return rawStatus
    case 'working':
      return 'running'
    case 'waiting_human':
      return 'waiting_input'
    case 'failed':
    case 'cancelled':
      return 'error'
    default:
      return 'idle'
  }
}

function mapExecutorToProfileId(executor: unknown): string {
  const normalized = String(executor ?? '').toLowerCase()
  if (normalized.includes('claude'))
    return 'profile:cli:claude'
  if (normalized.includes('codex'))
    return 'profile:cli:codex'
  if (normalized.includes('omp'))
    return 'profile:cli:omp'
  return 'default-pi'
}

function normalizeExecutor(raw: Record<string, unknown>, role: SessionRole): SessionExecutor {
  if (typeof raw.executor === 'string' && raw.executor.trim())
    return raw.executor.trim()
  const kind = String(raw.executorKind ?? raw.executorProfileId ?? '').toLowerCase()
  if (kind.includes('claude'))
    return 'Claude Code'
  if (kind.includes('codex'))
    return 'Codex'
  if (kind.includes('pi') || !kind)
    return role === 'lead' ? 'Pi · Lead' : 'Pi'
  return String(raw.executorKind ?? raw.executorProfileId)
}

function normalizeSession(raw: Record<string, unknown>): CompanionSession {
  const status = normalizeSessionStatus(raw.status)
  const rawRole = raw.uiRole ?? raw.role
  const role: SessionRole = rawRole === 'lead' || rawRole === 'worker' || rawRole === 'recent'
    ? rawRole
    : typeof raw.parentSessionId === 'string' && raw.parentSessionId
      ? 'worker'
      : status === 'completed'
        ? 'recent'
        : 'lead'
  const executor = normalizeExecutor(raw, role)
  const branch = typeof raw.branch === 'string'
    ? raw.branch
    : typeof raw.worktreeBranch === 'string'
      ? raw.worktreeBranch
      : undefined
  const worktree = typeof raw.worktree === 'string'
    ? raw.worktree
    : typeof raw.projectName === 'string'
      ? raw.projectName
      : undefined
  const summary = typeof raw.summary === 'string'
    ? raw.summary
    : typeof raw.lastMessagePreview === 'string'
      ? raw.lastMessagePreview
      : undefined
  const pendingInboxCount = typeof raw.pendingInboxCount === 'number'
    ? raw.pendingInboxCount
    : typeof raw.unreadInboxCount === 'number'
      ? raw.unreadInboxCount
      : 0

  return {
    id: String(raw.id ?? ''),
    title: String(raw.title ?? 'Session'),
    role,
    executor,
    ...(branch ? { branch } : {}),
    ...(worktree ? { worktree } : {}),
    status,
    ...(typeof raw.parentSessionId === 'string' && raw.parentSessionId ? { parentSessionId: raw.parentSessionId } : {}),
    ...(summary ? { summary } : {}),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    ...(typeof raw.unreadCount === 'number' ? { unreadCount: raw.unreadCount } : {}),
    pendingInboxCount,
  }
}

function normalizeInboxKind(rawKind: unknown): InboxItemKind {
  switch (rawKind) {
    case 'permission_approval':
    case 'worker_ask':
    case 'budget_extension':
    case 'secret_vault_handoff':
      return rawKind
    case 'human_question':
      return 'worker_ask'
    case 'budget_escalation':
      return 'budget_extension'
    default:
      return 'worker_ask'
  }
}

function normalizeInboxRisk(raw: Record<string, unknown>): 'read' | 'write' | 'execute' | undefined {
  if (raw.risk === 'read' || raw.risk === 'write' || raw.risk === 'execute')
    return raw.risk
  if (raw.riskLevel === 'low')
    return 'read'
  if (raw.riskLevel === 'medium')
    return 'write'
  if (raw.riskLevel === 'high')
    return 'execute'
  return undefined
}

function normalizeInboxItem(
  raw: Record<string, unknown>,
  lookupSession: (sessionId: string) => CompanionSession | undefined,
): HumanInboxItem {
  const sessionId = String(raw.sessionId ?? '')
  const session = lookupSession(sessionId)
  const kind = normalizeInboxKind(raw.kind)
  const rawStatus = String(raw.status ?? 'pending')
  const status: 'pending' | 'resolved' = rawStatus === 'pending' ? 'pending' : 'resolved'
  const options = Array.isArray(raw.options)
    ? raw.options
        .filter((opt): opt is Record<string, unknown> => isRecord(opt) && typeof opt.id === 'string')
        .map(opt => ({
          id: String(opt.id),
          label: typeof opt.label === 'string' ? opt.label : String(opt.id),
          ...(typeof opt.description === 'string' ? { description: opt.description } : {}),
        }))
    : undefined

  const resolution = isRecord(raw.resolution)
    ? (raw.resolution as unknown as HumanInboxItem['resolution'])
    : status === 'resolved'
      ? {
          decision: rawStatus === 'withdrawn' ? ('deny' as const) : (kind === 'permission_approval' ? ('approve' as const) : ('answer' as const)),
          resolvedBy: 'mobile' as const,
        }
      : undefined

  const commandInput = typeof raw.commandInput === 'string'
    ? raw.commandInput
    : typeof raw.command === 'string'
      ? raw.command
      : undefined
  const toolName = typeof raw.toolName === 'string'
    ? raw.toolName
    : kind === 'permission_approval'
      ? 'shell.exec'
      : undefined
  const risk = normalizeInboxRisk(raw)
  const question = typeof raw.question === 'string'
    ? raw.question
    : kind === 'worker_ask'
      ? String(raw.title ?? '')
      : undefined
  const allowCustom = typeof raw.allowCustom === 'boolean'
    ? raw.allowCustom
    : kind === 'worker_ask'
      ? true
      : undefined

  return {
    id: String(raw.id ?? ''),
    sessionId,
    sessionTitle: typeof raw.sessionTitle === 'string' ? raw.sessionTitle : (session?.title ?? sessionId),
    executor: typeof raw.executor === 'string' ? raw.executor : (session?.executor ?? 'Agent'),
    ...(typeof raw.branch === 'string'
      ? { branch: raw.branch }
      : session?.branch
        ? { branch: session.branch }
        : {}),
    kind,
    status,
    title: String(raw.title ?? ''),
    summary: String(raw.summary ?? ''),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    ...(typeof raw.resolvedAt === 'number' ? { resolvedAt: raw.resolvedAt } : {}),
    ...(toolName ? { toolName } : {}),
    ...(commandInput ? { commandInput } : {}),
    ...(risk ? { risk } : {}),
    ...(question ? { question } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(allowCustom !== undefined ? { allowCustom } : {}),
    ...(typeof raw.vaultKeyName === 'string' ? { vaultKeyName: raw.vaultKeyName } : {}),
    ...(typeof raw.desktopOnlyReason === 'string' ? { desktopOnlyReason: raw.desktopOnlyReason } : {}),
    ...(resolution ? { resolution } : {}),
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
 * Live WebSocket + E2EE Companion Client speaking the canonical
 * `@talex-touch/utils/remote-companion` protocol:
 * - X25519 / P-256 ECDH + HKDF-SHA256 (`tuff:remote-companion:v1:<roomId>:<pairingCode>`)
 * - AES-256-GCM frames with JSON AAD `{"v":1,"seq":...,"sender":...}`
 * - `hello` -> `hello_ack` MITM-pinned handshake
 * - `rpc_request` / `rpc_response` + `{ kind: 'stream_event', event }`
 * - Direct LAN WebSocket with automatic LAN -> E2EE Relay failover & foreground `afterSeq` resume.
 */
export class LiveCompanionClient implements CompanionTransportClient {
  private readonly payload: PairingPayload
  private readonly preference: CompanionTransportPreference
  private readonly connectTimeoutMs: number
  private readonly rpcTimeoutMs: number
  private readonly lanRaceHeadStartMs: number
  private readonly lanUpgradeInitialDelayMs: number
  private readonly lanUpgradeIntervalMs: number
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
  private lanUpgradeTimer: ReturnType<typeof setTimeout> | null = null
  private lanUpgradeInFlight = false
  private sendChain: Promise<void> = Promise.resolve()
  private recvChain: Promise<void> = Promise.resolve()
  private replayCollector: CompanionStreamEvent[] | null = null

  private readonly sessionCache = new Map<string, CompanionSession>()
  private readonly pendingRpcs = new Map<string, PendingRpc>()
  private readonly eventListeners = new Set<(event: CompanionStreamEvent) => void>()
  private readonly statusListeners = new Set<(status: CompanionConnectionStatus) => void>()

  constructor(options: LiveCompanionOptions) {
    this.payload = options.payload
    this.preference = options.transportPreference ?? 'auto'
    this.connectTimeoutMs = options.connectTimeoutMs ?? 4500
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 12_000
    this.lanRaceHeadStartMs = options.lanRaceHeadStartMs ?? 600
    this.lanUpgradeInitialDelayMs = options.lanUpgradeInitialDelayMs ?? 4_000
    this.lanUpgradeIntervalMs = options.lanUpgradeIntervalMs ?? 20_000
    this.wsFactory = options.webSocketFactory ?? (url => new WebSocket(url))
  }

  get mode(): CompanionTransportMode {
    return this.activeTransport
  }

  getLastSeq(): number {
    return this.lastSeq
  }

  async connect(): Promise<CompanionHostInfo> {
    this.intentionallyClosed = false
    this.clearReconnectTimer()
    this.clearLanUpgradeTimer()
    this.emitStatus('connecting', null, null)

    const { endpoints, configError } = this.resolveCandidateEndpoints()
    if (!endpoints.length) {
      const err = configError ?? new CompanionProtocolError('NO_ENDPOINT', 'No LAN or Relay endpoint available for this host.')
      this.emitStatus('error', null, null, err.message)
      throw err
    }

    try {
      const established = await this.connectCandidatesHappyEyeballs(endpoints)
      this.attachEstablishedSocket(established)
      this.activeTransport = established.mode
      this.reconnectAttempts = 0

      const started = performance.now()
      const hostInfo = await this.fetchHostInfoSafe()
      this.latencyMs = Math.max(1, Math.round(performance.now() - started))
      hostInfo.transportMode = established.mode
      hostInfo.latencyMs = this.latencyMs

      // Subscribe to live stream events immediately so server pushes frames over E2EE.
      const sub = await this.sendRawRpc<Record<string, unknown>>('sessions.subscribe', {
        afterSeq: this.lastSeq,
      })
      const latestSeq = typeof sub?.latestSeq === 'number'
        ? sub.latestSeq
        : typeof sub?.lastSeq === 'number'
          ? sub.lastSeq
          : 0
      if (latestSeq > this.lastSeq)
        this.lastSeq = latestSeq

      this.emitStatus('connected', established.mode, this.latencyMs)
      if (established.mode === 'relay')
        this.scheduleLanUpgradeProbe(this.lanUpgradeInitialDelayMs)
      return hostInfo
    }
    catch (error) {
      this.teardownSocket()
      const message = (error instanceof Error ? error.message : String(error))
        || configError?.message
        || 'Failed to connect via LAN or Relay.'
      this.emitStatus('error', null, null, message)
      throw new CompanionProtocolError('CONNECT_FAILED', message)
    }
  }

  disconnect(): void {
    this.intentionallyClosed = true
    this.clearReconnectTimer()
    this.clearLanUpgradeTimer()
    this.rejectAllPending(new CompanionProtocolError('DISCONNECTED', 'Companion client disconnected.'))
    this.teardownSocket()
    this.emitStatus('disconnected', null, null)
  }

  async resumeForeground(afterSeq: number): Promise<{ replayed: number, events: CompanionStreamEvent[] }> {
    const cursor = Math.max(0, afterSeq)
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      await this.connect()
    }
    else if (this.activeTransport === 'relay' && this.preference === 'auto') {
      // Returned to foreground (e.g. switched back to Wi-Fi): opportunistically upgrade to direct LAN.
      void this.tryUpgradeRelayToLan()
    }

    const collected: CompanionStreamEvent[] = []
    this.replayCollector = collected
    try {
      const res = await this.sendRawRpc<Record<string, unknown>>('sessions.subscribe', {
        afterSeq: cursor,
      })

      const seenSeq = new Set(collected.map(e => e.seq))
      const inlineEvents = Array.isArray(res?.events) ? res.events : []
      for (const rawEvt of inlineEvents) {
        if (!isRecord(rawEvt))
          continue
        const normalized = this.normalizeEvent(rawEvt)
        if (normalized && !seenSeq.has(normalized.seq)) {
          seenSeq.add(normalized.seq)
          collected.push(normalized)
          if (normalized.seq > this.lastSeq)
            this.lastSeq = normalized.seq
        }
      }

      const latestSeq = typeof res?.latestSeq === 'number'
        ? res.latestSeq
        : typeof res?.lastSeq === 'number'
          ? res.lastSeq
          : 0
      if (latestSeq > this.lastSeq)
        this.lastSeq = latestSeq

      collected.sort((a, b) => a.seq - b.seq)
      return {
        replayed: collected.length || (typeof res?.replayed === 'number' ? res.replayed : 0),
        events: collected,
      }
    }
    finally {
      this.replayCollector = null
    }
  }

  async request<TResult = unknown>(method: CompanionRpcMethod, params?: Record<string, unknown>): Promise<TResult> {
    assertInboxResolveAllowed(method, params)
    const wireParams = this.prepareWireParams(method, params ?? {})
    const raw = await this.sendRawRpc<unknown>(method, wireParams)
    return this.normalizeRpcResult(method, raw, params ?? {}) as TResult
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

  private async sendRawRpc<TResult = unknown>(
    method: CompanionRpcMethod,
    params: Record<string, unknown>,
  ): Promise<TResult> {
    const socket = this.ws
    if (!socket || socket.readyState !== WS_OPEN)
      throw new CompanionProtocolError('NOT_CONNECTED', 'Companion transport is not connected.')

    const id = `rpc-${++this.rpcCounter}-${Date.now().toString(36)}`
    const req: CompanionRpcRequest = {
      kind: 'rpc_request',
      id,
      method,
      params,
    }

    const responsePromise = new Promise<TResult>((resolve, reject) => {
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
    })

    const sendTask = this.sendChain.then(async () => {
      const activeSocket = this.ws
      if (!activeSocket || activeSocket.readyState !== WS_OPEN || !this.e2eeSession)
        throw new CompanionProtocolError('NOT_CONNECTED', 'Companion E2EE transport is not connected.')
      const wirePayload = JSON.stringify(await this.e2eeSession.encryptJson(req))
      activeSocket.send(wirePayload)
    })
    this.sendChain = sendTask.catch(() => {})

    try {
      await sendTask
    }
    catch (error) {
      const pending = this.pendingRpcs.get(id)
      if (pending) {
        clearTimeout(pending.timer)
        this.pendingRpcs.delete(id)
      }
      throw error instanceof Error ? error : new Error(String(error))
    }

    return await responsePromise
  }

  private prepareWireParams(method: CompanionRpcMethod, params: Record<string, unknown>): Record<string, unknown> {
    switch (method) {
      case 'sessions.send': {
        const voiceClip = params.voiceClip as MessageVoiceClip | undefined
        const message = String(params.message ?? params.content ?? voiceClip?.transcript ?? '').trim()
        const mode: SendMessageMode = params.mode === 'steer'
          ? 'steer'
          : params.mode === 'queue'
            ? 'queue'
            : 'send'
        return {
          ...params,
          sessionId: String(params.sessionId ?? ''),
          message,
          mode,
        }
      }

      case 'sessions.create': {
        const initialPrompt = String(params.initialPrompt ?? params.prompt ?? '').trim()
        const executorProfileId = typeof params.executorProfileId === 'string' && params.executorProfileId.trim()
          ? params.executorProfileId.trim()
          : mapExecutorToProfileId(params.executor)
        return {
          ...params,
          title: String(params.title ?? '').trim() || 'Mobile session',
          executorProfileId,
          ...(initialPrompt ? { initialPrompt } : {}),
        }
      }

      case 'inbox.list': {
        const out: Record<string, unknown> = {}
        if (typeof params.sessionId === 'string' && params.sessionId.trim())
          out.sessionId = params.sessionId.trim()
        if (
          params.status === 'pending'
          || params.status === 'answered'
          || params.status === 'withdrawn'
          || params.status === 'expired'
        ) {
          out.status = params.status
        }
        return out
      }

      case 'inbox.resolve': {
        const inboxItemId = String(params.inboxItemId ?? params.itemId ?? '').trim()
        const approved = typeof params.approved === 'boolean'
          ? params.approved
          : params.decision === 'approve'
        const wireKind = params.kind === 'worker_ask'
          ? 'human_question'
          : params.kind === 'budget_extension'
            ? 'budget_escalation'
            : typeof params.kind === 'string'
              ? params.kind
              : undefined
        return {
          inboxItemId,
          approved,
          ...(Array.isArray(params.selectedOptions) ? { selectedOptions: params.selectedOptions } : {}),
          ...(typeof params.text === 'string' && params.text.trim() ? { text: params.text.trim() } : {}),
          ...(wireKind ? { kind: wireKind } : {}),
          ...(typeof params.additionalAutoTurns === 'number' ? { additionalAutoTurns: params.additionalAutoTurns } : {}),
        }
      }

      case 'notes.quickCapture': {
        const content = String(params.content ?? params.text ?? '').trim()
        const tags = Array.isArray(params.tags)
          ? params.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean)
          : []
        const title = typeof params.title === 'string' && params.title.trim()
          ? params.title.trim()
          : tags.length > 0
            ? tags.map(t => `#${t}`).join(' ')
            : undefined
        return {
          content,
          ...(title ? { title } : {}),
        }
      }

      default:
        return params
    }
  }

  private normalizeRpcResult(
    method: CompanionRpcMethod,
    raw: unknown,
    requestParams: Record<string, unknown>,
  ): unknown {
    switch (method) {
      case 'sessions.list': {
        const rawList = Array.isArray(raw)
          ? raw
          : isRecord(raw) && Array.isArray(raw.sessions)
            ? raw.sessions
            : []
        const sessions = rawList
          .filter(isRecord)
          .map(item => normalizeSession(item))
        this.sessionCache.clear()
        for (const sess of sessions)
          this.sessionCache.set(sess.id, sess)
        const lastSeq = isRecord(raw) && typeof raw.lastSeq === 'number'
          ? raw.lastSeq
          : this.lastSeq
        return { sessions, lastSeq }
      }

      case 'sessions.read': {
        if (!isRecord(raw))
          return { messages: [], lastSeq: this.lastSeq }
        const sessionId = String(raw.sessionId ?? requestParams.sessionId ?? '')
        const session = isRecord(raw.session)
          ? normalizeSession(raw.session)
          : this.sessionCache.get(sessionId)
        if (session)
          this.sessionCache.set(session.id, session)

        let messages: CompanionMessage[]
        if (Array.isArray(raw.messages)) {
          messages = raw.messages as CompanionMessage[]
        }
        else if (typeof raw.content === 'string' && raw.content.trim()) {
          messages = [
            {
              id: `msg-read-${sessionId || 'session'}`,
              sessionId,
              role: 'assistant',
              authorName: session?.title ?? 'Tuff Host',
              executor: session?.executor ?? 'Pi',
              content: raw.content,
              createdAt: session?.updatedAt ?? Date.now(),
            },
          ]
        }
        else {
          messages = []
        }

        return {
          ...(session ? { session } : {}),
          messages,
          lastSeq: typeof raw.lastSeq === 'number' ? raw.lastSeq : this.lastSeq,
          ...(typeof raw.content === 'string' ? { content: raw.content } : {}),
        }
      }

      case 'sessions.create': {
        if (isRecord(raw) && isRecord(raw.session)) {
          const session = normalizeSession(raw.session)
          this.sessionCache.set(session.id, session)
          return { ...raw, session }
        }
        if (isRecord(raw) && typeof raw.id === 'string') {
          const session = normalizeSession(raw)
          this.sessionCache.set(session.id, session)
          return { sessionId: session.id, session }
        }
        return raw
      }

      case 'inbox.list': {
        const rawList = Array.isArray(raw)
          ? raw
          : isRecord(raw) && Array.isArray(raw.items)
            ? raw.items
            : []
        const items = rawList
          .filter(isRecord)
          .map(item => normalizeInboxItem(item, id => this.sessionCache.get(id)))
        return {
          items,
          pendingCount: items.filter(i => i.status === 'pending').length,
        }
      }

      case 'inbox.resolve': {
        const rawItem = isRecord(raw) && isRecord(raw.item) ? raw.item : isRecord(raw) ? raw : null
        if (!rawItem)
          return { item: null }
        const normalized = normalizeInboxItem(rawItem, id => this.sessionCache.get(id))
        if (!normalized.resolution && typeof requestParams.decision === 'string') {
          normalized.resolution = {
            decision: requestParams.decision as NonNullable<HumanInboxItem['resolution']>['decision'],
            selectedOptions: Array.isArray(requestParams.selectedOptions)
              ? (requestParams.selectedOptions as string[])
              : undefined,
            text: typeof requestParams.text === 'string' ? requestParams.text : undefined,
            remember: typeof requestParams.remember === 'boolean' ? requestParams.remember : undefined,
            resolvedBy: 'mobile',
          }
        }
        return { item: normalized }
      }

      case 'notes.quickCapture': {
        if (isRecord(raw) && isRecord(raw.note))
          return raw
        const obj = isRecord(raw) ? raw : {}
        const tags = Array.isArray(requestParams.tags)
          ? requestParams.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean)
          : []
        const note: QuickCaptureNote = {
          id: typeof obj.id === 'string' ? obj.id : `note-${Date.now()}`,
          text: typeof obj.content === 'string'
            ? obj.content
            : String(requestParams.content ?? requestParams.text ?? ''),
          tags,
          sessionId: typeof requestParams.sessionId === 'string' ? requestParams.sessionId : undefined,
          createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
          synced: true,
        }
        return { note }
      }

      default:
        return raw
    }
  }

  private resolveCandidateEndpoints(): {
    endpoints: Array<{ mode: 'lan' | 'relay', url: string }>
    configError: CompanionProtocolError | null
  } {
    const out: Array<{ mode: 'lan' | 'relay', url: string }> = []
    let configError: CompanionProtocolError | null = null

    const rawLan = this.payload.lanUrl?.trim()
    let lan: string | undefined
    if (rawLan) {
      try {
        lan = assertValidLanUrl(rawLan)
      }
      catch (error) {
        configError = error instanceof CompanionProtocolError
          ? error
          : new CompanionProtocolError('PAIRING_PAYLOAD_INVALID_LANURL', String(error))
      }
    }

    const rawRelay = this.payload.relayUrl?.trim()
    let relay: string | undefined
    if (rawRelay) {
      const relayToken = this.payload.relayToken?.trim()
      if (!relayToken) {
        configError = new CompanionProtocolError(
          'COMPANION_RELAY_TOKEN_MISSING',
          'Relay endpoint requires a pairing relayToken for authentication.',
        )
      }
      else {
        try {
          relay = buildRelayWebSocketUrl(rawRelay, this.payload.roomId, relayToken)
        }
        catch (error) {
          configError = error instanceof CompanionProtocolError
            ? error
            : new CompanionProtocolError('PAIRING_PAYLOAD_INVALID_RELAYURL', String(error))
        }
      }
    }

    if (this.preference === 'lan') {
      if (lan)
        out.push({ mode: 'lan', url: lan })
      return { endpoints: out, configError }
    }
    if (this.preference === 'relay') {
      if (relay)
        out.push({ mode: 'relay', url: relay })
      return { endpoints: out, configError }
    }
    if (lan)
      out.push({ mode: 'lan', url: lan })
    if (relay)
      out.push({ mode: 'relay', url: relay })
    return { endpoints: out, configError }
  }

  private async connectCandidatesHappyEyeballs(
    endpoints: Array<{ mode: 'lan' | 'relay', url: string }>,
  ): Promise<{
    ws: WebSocket
    session: CompanionE2EESession
    mode: 'lan' | 'relay'
    handshakeLatencyMs: number
  }> {
    if (endpoints.length === 1) {
      const only = endpoints[0]!
      return this.establishEncryptedSocket(only.url, only.mode, this.connectTimeoutMs)
    }

    const lanCandidate = endpoints.find(e => e.mode === 'lan')
    const relayCandidate = endpoints.find(e => e.mode === 'relay')
    if (!lanCandidate || !relayCandidate) {
      const first = endpoints[0]!
      return this.establishEncryptedSocket(first.url, first.mode, this.connectTimeoutMs)
    }

    // Happy Eyeballs: start direct LAN first; if it fails or hasn't finished E2EE handshake
    // within `lanRaceHeadStartMs`, start CF Relay in parallel and take the first winner.
    return await new Promise((resolve, reject) => {
      let winner: { ws: WebSocket, session: CompanionE2EESession, mode: 'lan' | 'relay', handshakeLatencyMs: number } | null = null
      let relayStarted = false
      let settledCount = 0
      let totalLaunched = 1
      let lastError: Error | null = null
      let staggerTimer: ReturnType<typeof setTimeout> | null = null

      const cleanupTimer = () => {
        if (staggerTimer) {
          clearTimeout(staggerTimer)
          staggerTimer = null
        }
      }

      const closeQuietly = (ws: WebSocket) => {
        try {
          ws.onopen = null
          ws.onmessage = null
          ws.onerror = null
          ws.onclose = null
          ws.close()
        }
        catch {
          // Ignore close errors on losing race socket.
        }
      }

      const handleSuccess = (conn: { ws: WebSocket, session: CompanionE2EESession, mode: 'lan' | 'relay', handshakeLatencyMs: number }) => {
        if (winner) {
          closeQuietly(conn.ws)
          return
        }
        winner = conn
        cleanupTimer()
        resolve(conn)
      }

      const handleFailure = (error: unknown, isLan: boolean) => {
        lastError = error instanceof Error ? error : new Error(String(error))
        settledCount += 1
        if (winner)
          return
        if (isLan && !relayStarted) {
          cleanupTimer()
          startRelay()
          return
        }
        if (settledCount >= totalLaunched) {
          cleanupTimer()
          reject(lastError)
        }
      }

      const startRelay = () => {
        if (relayStarted || winner)
          return
        relayStarted = true
        totalLaunched += 1
        void this.establishEncryptedSocket(relayCandidate.url, 'relay', this.connectTimeoutMs)
          .then(handleSuccess)
          .catch(err => handleFailure(err, false))
      }

      staggerTimer = setTimeout(() => {
        staggerTimer = null
        startRelay()
      }, Math.max(0, this.lanRaceHeadStartMs))

      void this.establishEncryptedSocket(lanCandidate.url, 'lan', this.connectTimeoutMs)
        .then(handleSuccess)
        .catch(err => handleFailure(err, true))
    })
  }

  private async establishEncryptedSocket(
    url: string,
    mode: 'lan' | 'relay',
    timeoutMs: number,
  ): Promise<{
    ws: WebSocket
    session: CompanionE2EESession
    mode: 'lan' | 'relay'
    handshakeLatencyMs: number
  }> {
    const curve = detectCurveFromPublicKey(this.payload.hostPublicKeyB64)
    const localKeyPair = await generateE2EEKeyPair(curve)
    const startedAt = performance.now()

    return await new Promise((resolve, reject) => {
      const ws = this.wsFactory(url)
      let settled = false

      const finish = (error?: Error, session?: CompanionE2EESession): void => {
        if (settled)
          return
        settled = true
        clearTimeout(timeout)
        if (error || !session) {
          try {
            ws.onopen = null
            ws.onmessage = null
            ws.onerror = null
            ws.onclose = null
            ws.close()
          }
          catch {
            // Ignore close errors.
          }
          reject(error ?? new CompanionProtocolError('HANDSHAKE_FAILED', 'Handshake failed.'))
        }
        else {
          resolve({
            ws,
            session,
            mode,
            handshakeLatencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
          })
        }
      }

      const timeout = setTimeout(() => {
        finish(new CompanionProtocolError('CONNECT_TIMEOUT', `Timed out connecting to ${mode} endpoint.`))
      }, timeoutMs)

      ws.onopen = () => {
        const hello: CompanionHello = {
          kind: 'hello',
          v: 1,
          roomId: this.payload.roomId,
          pairingCode: this.payload.pairingCode,
          curve: localKeyPair.curve,
          publicKeyB64: localKeyPair.publicKeyB64,
          sender: 'mobile',
        }
        try {
          ws.send(JSON.stringify(hello))
        }
        catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      }

      ws.onerror = () => {
        finish(new CompanionProtocolError('SOCKET_ERROR', `WebSocket error on ${mode} endpoint.`))
      }

      ws.onmessage = (event) => {
        void this.parseHandshakeAck(event.data, localKeyPair)
          .then(session => finish(undefined, session))
          .catch(error => finish(error instanceof Error ? error : new CompanionProtocolError('HANDSHAKE_FAILED', String(error))))
      }

      ws.onclose = () => {
        finish(new CompanionProtocolError('SOCKET_CLOSED', `WebSocket closed during ${mode} handshake.`))
      }
    })
  }

  private attachEstablishedSocket(conn: {
    ws: WebSocket
    session: CompanionE2EESession
    mode: 'lan' | 'relay'
  }): void {
    const previousWs = this.ws
    if (previousWs && previousWs !== conn.ws) {
      try {
        previousWs.onopen = null
        previousWs.onmessage = null
        previousWs.onerror = null
        previousWs.onclose = null
        previousWs.close()
      }
      catch {
        // Ignore teardown close errors on superseded socket.
      }
    }

    this.ws = conn.ws
    this.e2eeSession = conn.session
    this.sendChain = Promise.resolve()
    this.recvChain = Promise.resolve()

    conn.ws.onmessage = (event) => {
      if (this.ws !== conn.ws)
        return
      this.recvChain = this.recvChain.then(() => this.handleIncomingMessage(event.data))
    }

    conn.ws.onerror = () => {
      // Handled by onclose lifecycle.
    }

    conn.ws.onclose = () => {
      if (this.ws !== conn.ws)
        return
      this.e2eeSession = null
      this.clearLanUpgradeTimer()
      this.rejectAllPending(new CompanionProtocolError('SOCKET_CLOSED', 'Connection closed.'))
      if (!this.intentionallyClosed)
        this.scheduleReconnect()
    }
  }

  private scheduleLanUpgradeProbe(delayMs: number): void {
    this.clearLanUpgradeTimer()
    if (
      this.intentionallyClosed
      || this.preference !== 'auto'
      || this.activeTransport !== 'relay'
      || this.lanUpgradeInitialDelayMs <= 0
      || !this.payload.lanUrl?.trim()
    ) {
      return
    }
    this.lanUpgradeTimer = setTimeout(() => {
      this.lanUpgradeTimer = null
      void this.tryUpgradeRelayToLan()
    }, delayMs)
  }

  private clearLanUpgradeTimer(): void {
    if (this.lanUpgradeTimer) {
      clearTimeout(this.lanUpgradeTimer)
      this.lanUpgradeTimer = null
    }
  }

  /**
   * Probes direct LAN (or P2P CGNAT mesh) while currently running over Cloudflare Relay.
   * If direct E2EE handshake succeeds, atomically hot-swaps to LAN with zero dropped events.
   */
  async tryUpgradeRelayToLan(): Promise<boolean> {
    if (
      this.intentionallyClosed
      || this.lanUpgradeInFlight
      || this.preference !== 'auto'
      || this.activeTransport !== 'relay'
      || this.state !== 'connected'
    ) {
      return false
    }

    const rawLan = this.payload.lanUrl?.trim()
    if (!rawLan)
      return false

    let lanUrl: string
    try {
      lanUrl = assertValidLanUrl(rawLan)
    }
    catch {
      return false
    }

    this.lanUpgradeInFlight = true
    try {
      const probeTimeout = Math.min(2500, this.connectTimeoutMs)
      const direct = await this.establishEncryptedSocket(lanUrl, 'lan', probeTimeout)
      if (this.intentionallyClosed || this.activeTransport !== 'relay') {
        try {
          direct.ws.close()
        }
        catch {
          // Ignore close errors.
        }
        return false
      }

      // Wait for any in-flight relay sends to drain before atomically swapping to LAN.
      await this.sendChain.catch(() => {})
      this.attachEstablishedSocket(direct)
      this.activeTransport = 'lan'
      this.latencyMs = direct.handshakeLatencyMs
      this.clearLanUpgradeTimer()

      const sub = await this.sendRawRpc<Record<string, unknown>>('sessions.subscribe', {
        afterSeq: this.lastSeq,
      })
      const latestSeq = typeof sub?.latestSeq === 'number'
        ? sub.latestSeq
        : typeof sub?.lastSeq === 'number'
          ? sub.lastSeq
          : 0
      if (latestSeq > this.lastSeq)
        this.lastSeq = latestSeq

      this.emitStatus('connected', 'lan', this.latencyMs)
      return true
    }
    catch {
      if (!this.intentionallyClosed && this.activeTransport === 'relay' && this.lanUpgradeIntervalMs > 0)
        this.scheduleLanUpgradeProbe(this.lanUpgradeIntervalMs)
      return false
    }
    finally {
      this.lanUpgradeInFlight = false
    }
  }

  private async parseHandshakeAck(
    rawData: unknown,
    localKeyPair: Awaited<ReturnType<typeof generateE2EEKeyPair>>,
  ): Promise<CompanionE2EESession> {
    const text = decodeSocketData(rawData)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    }
    catch {
      throw new CompanionProtocolError('HANDSHAKE_FAILED', 'Invalid handshake response from host.')
    }

    const ack = parsed as Partial<CompanionHelloAck>
    if (ack.kind !== 'hello_ack' || ack.v !== 1) {
      throw new CompanionProtocolError('HANDSHAKE_REJECTED', 'Host rejected companion hello handshake.')
    }

    if (ack.curve !== localKeyPair.curve || ack.publicKeyB64 !== this.payload.hostPublicKeyB64) {
      throw new CompanionProtocolError(
        'HOST_KEY_MISMATCH',
        'Host public key or curve does not match the paired QR identity.',
      )
    }

    const sharedAes = await deriveSharedAesKey(
      localKeyPair,
      ack.publicKeyB64,
      this.payload.roomId,
      this.payload.pairingCode,
    )
    return new CompanionE2EESession(sharedAes, 'mobile')
  }

  private async handleIncomingMessage(rawData: unknown): Promise<void> {
    try {
      if (!this.e2eeSession)
        return
      const text = decodeSocketData(rawData)
      const parsed = JSON.parse(text) as unknown
      if (!isE2EEFrame(parsed))
        return
      const decoded = await this.e2eeSession.decryptJson<Record<string, unknown>>(parsed)

      // RPC response envelope (`kind === 'rpc_response'` or `{ id, ok }`)
      if (
        (decoded.kind === 'rpc_response' || typeof decoded.ok === 'boolean')
        && typeof decoded.id === 'string'
        && typeof decoded.ok === 'boolean'
      ) {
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

      // Stream event envelope (`{ kind: 'stream_event', event }` or flat stream event)
      const rawEvent = decoded.kind === 'stream_event' && isRecord(decoded.event)
        ? decoded.event
        : decoded
      const evt = this.normalizeEvent(rawEvent)
      if (!evt)
        return

      if (evt.seq > this.lastSeq)
        this.lastSeq = evt.seq
      if (this.replayCollector)
        this.replayCollector.push(evt)
      for (const listener of this.eventListeners)
        listener(evt)
    }
    catch {
      // Malformed or undecryptable frames are safely dropped without crashing the UI.
    }
  }

  private normalizeEvent(raw: Record<string, unknown>): CompanionStreamEvent | null {
    if (typeof raw.seq !== 'number' || typeof raw.type !== 'string' || typeof raw.sessionId !== 'string')
      return null

    const rawPayload = isRecord(raw.payload) ? { ...raw.payload } : {}
    const type = raw.type as CompanionStreamEvent['type']

    if (type === 'status_change' && rawPayload.status !== undefined) {
      rawPayload.status = normalizeSessionStatus(rawPayload.status)
    }
    else if (type === 'message_delta' && rawPayload.delta === undefined && typeof rawPayload.text === 'string') {
      rawPayload.delta = rawPayload.text
    }
    else if (type === 'message_complete' && rawPayload.content === undefined && typeof rawPayload.text === 'string') {
      rawPayload.content = rawPayload.text
    }
    else if ((type === 'inbox_created' || type === 'inbox_resolved') && isRecord(rawPayload.item)) {
      rawPayload.item = normalizeInboxItem(rawPayload.item, id => this.sessionCache.get(id))
    }

    return {
      seq: raw.seq,
      sessionId: raw.sessionId,
      timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now(),
      type,
      payload: rawPayload,
    }
  }

  private async fetchHostInfoSafe(): Promise<CompanionHostInfo> {
    const fallbackFingerprint = formatHostKeyFingerprint(this.payload.hostPublicKeyB64)
    try {
      const remote = await this.sendRawRpc<Record<string, unknown>>('host.info', {})
      const remoteFingerprint = typeof remote?.keyFingerprint === 'string' && remote.keyFingerprint
        ? remote.keyFingerprint
        : typeof remote?.publicKeyFingerprint === 'string' && remote.publicKeyFingerprint
          ? remote.publicKeyFingerprint
          : fallbackFingerprint
      return {
        hostId: typeof remote?.hostId === 'string' && remote.hostId ? remote.hostId : this.payload.hostId,
        hostName: typeof remote?.hostName === 'string' && remote.hostName ? remote.hostName : this.payload.hostName,
        platform: typeof remote?.platform === 'string' && remote.platform ? remote.platform : this.payload.platform,
        appVersion: typeof remote?.appVersion === 'string' && remote.appVersion ? remote.appVersion : '2.4.17',
        protocolVersion: 1,
        transportMode: this.activeTransport,
        keyFingerprint: remoteFingerprint,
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
        keyFingerprint: fallbackFingerprint,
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
    this.e2eeSession = null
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

function decodeSocketData(rawData: unknown): string {
  if (typeof rawData === 'string')
    return rawData
  if (rawData instanceof ArrayBuffer)
    return new TextDecoder().decode(rawData)
  if (rawData instanceof Uint8Array)
    return new TextDecoder().decode(rawData)
  return String(rawData)
}

export function buildManualLanPairingPayload(
  hostUrl: string,
  pairingCode: string,
  hostPublicKeyB64: string,
  roomId?: string,
): PairingPayload {
  const validatedLanUrl = assertValidLanUrl(hostUrl)
  const cleanKey = hostPublicKeyB64.trim()
  if (!cleanKey) {
    throw new CompanionProtocolError(
      'MISSING_HOST_PUBLIC_KEY',
      'A valid Host Public Key is required for E2EE manual LAN pairing.',
    )
  }
  // Validates curve length (32B X25519 or 65B P-256) eagerly before attempting connection.
  detectCurveFromPublicKey(cleanKey)
  return {
    v: 1,
    hostId: `lan-${validatedLanUrl.replace(/[^a-z0-9]/gi, '').slice(-12) || 'local'}`,
    hostName: 'Local Tuff Host',
    platform: 'darwin',
    lanUrl: validatedLanUrl,
    roomId: roomId?.trim() || `local-${pairingCode.trim() || 'dev'}`,
    hostPublicKeyB64: cleanKey,
    pairingCode: pairingCode.trim(),
    expiresAt: Date.now() + 3_600_000,
  }
}
