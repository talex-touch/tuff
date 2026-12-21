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
  CompanionThemeSyncState,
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
import { detectMobilePlatform } from '@/platform/native-bridge'
import {
  assertValidLanUrl,
  buildRelayWebSocketUrl,
  formatHostKeyFingerprint,
} from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import {
  CompanionE2EESession,
  type CompanionDeviceIdentityKeyPair,
  deriveSharedAesKey,
  detectCurveFromPublicKey,
  generateAuthNonce,
  generateE2EEKeyPair,
  isE2EEFrame,
  signDeviceChallenge,
} from './e2ee'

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
}

export interface LiveCompanionOptions {
  payload: PairingPayload
  transportPreference?: CompanionTransportPreference
  connectTimeoutMs?: number
  rpcTimeoutMs?: number
  deviceId?: string
  deviceIdentity?: CompanionDeviceIdentityKeyPair
  authMode?: 'pairing' | 'device_identity'
  deviceName?: string
  devicePlatform?: string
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

export function normalizeSessionStatus(rawStatus: unknown): SessionStatus {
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
  if (normalized.startsWith('profile:') || normalized === 'default-pi')
    return String(executor)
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
  if (kind.includes('omp'))
    return 'OMP'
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
    ...(typeof raw.executorProfileId === 'string' ? { executorProfileId: raw.executorProfileId } : {}),
    ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
    ...(typeof raw.reasoningEffort === 'string' ? { reasoningEffort: raw.reasoningEffort } : {}),
    ...(branch ? { branch } : {}),
    ...(worktree ? { worktree } : {}),
    ...(typeof raw.worktreeId === 'string' ? { worktreeId: raw.worktreeId } : {}),
    ...(typeof raw.worktreeDirty === 'boolean' ? { worktreeDirty: raw.worktreeDirty } : {}),
    ...(typeof raw.projectId === 'string' ? { projectId: raw.projectId } : {}),
    status,
    ...(typeof raw.parentSessionId === 'string' && raw.parentSessionId ? { parentSessionId: raw.parentSessionId } : {}),
    ...(typeof raw.taskId === 'string' && raw.taskId ? { taskId: raw.taskId } : {}),
    ...(typeof raw.runGroupId === 'string' && raw.runGroupId ? { runGroupId: raw.runGroupId } : {}),
    ...(Array.isArray(raw.dependsOn) ? { dependsOn: raw.dependsOn.map(String) } : {}),
    ...(typeof raw.hopDepth === 'number' ? { hopDepth: raw.hopDepth } : {}),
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

export function normalizeInboxItem(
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

  // Preserve authoritative resolvedBy from desktop vs mobile (L087).
  const serverResolvedBy: 'mobile' | 'desktop' =
    raw.resolvedBy === 'desktop'
      ? 'desktop'
      : raw.resolvedBy === 'mobile'
        ? 'mobile'
        : isRecord(raw.resolution) && raw.resolution.resolvedBy === 'desktop'
          ? 'desktop'
          : 'mobile'

  const resolution = isRecord(raw.resolution)
    ? {
        ...(raw.resolution as unknown as NonNullable<HumanInboxItem['resolution']>),
        resolvedBy: serverResolvedBy,
      }
    : status === 'resolved'
      ? {
          decision: rawStatus === 'withdrawn'
            ? ('deny' as const)
            : kind === 'permission_approval'
              ? ('approve' as const)
              : kind === 'budget_extension'
                ? ('extend_budget' as const)
                : ('answer' as const),
          resolvedBy: serverResolvedBy,
        }
      : undefined

  const commandInput = typeof raw.commandInput === 'string'
    ? raw.commandInput
    : typeof raw.command === 'string'
      ? raw.command
      : undefined
  const cwd = typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd.trim() : undefined
  const toolName = typeof raw.toolName === 'string'
    ? raw.toolName
    : kind === 'permission_approval'
      ? (commandInput || 'shell.exec')
      : undefined
  const risk = normalizeInboxRisk(raw)
  const question = typeof raw.question === 'string'
    ? raw.question
    : kind === 'worker_ask'
      ? String(raw.summary || raw.title || '')
      : undefined
  const allowCustom = typeof raw.allowCustom === 'boolean'
    ? raw.allowCustom
    : kind === 'worker_ask'
      ? true
      : undefined
  const multiple = typeof raw.multiple === 'boolean' ? raw.multiple : undefined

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
    ...(typeof raw.expiresAt === 'number' ? { expiresAt: raw.expiresAt } : {}),
    ...(toolName ? { toolName } : {}),
    ...(commandInput ? { commandInput } : {}),
    ...(cwd ? { cwd } : {}),
    ...(risk ? { risk } : {}),
    ...(question ? { question } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(multiple !== undefined ? { multiple } : {}),
    ...(allowCustom !== undefined ? { allowCustom } : {}),
    ...(typeof raw.vaultKeyName === 'string' ? { vaultKeyName: raw.vaultKeyName } : {}),
    ...(typeof raw.desktopOnlyReason === 'string' ? { desktopOnlyReason: raw.desktopOnlyReason } : {}),
    ...(resolution ? { resolution } : {}),
  }
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  startedAt: number
}

export class LiveCompanionClient implements CompanionTransportClient {
  private readonly payload: PairingPayload
  private readonly preference: CompanionTransportPreference
  private readonly connectTimeoutMs: number
  private readonly rpcTimeoutMs: number
  private readonly deviceName: string
  private readonly devicePlatform: string
  private readonly deviceIdentity?: CompanionDeviceIdentityKeyPair
  private assignedDeviceId?: string
  private authMode: 'pairing' | 'device_identity'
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
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private sendChain: Promise<void> = Promise.resolve()
  private recvChain: Promise<void> = Promise.resolve()
  private replayCollector: CompanionStreamEvent[] | null = null
  private pendingAuthContext = ''

  private readonly sessionCache = new Map<string, CompanionSession>()
  private readonly pendingRpcs = new Map<string, PendingRpc>()
  private readonly eventListeners = new Set<(event: CompanionStreamEvent) => void>()
  private readonly statusListeners = new Set<(status: CompanionConnectionStatus) => void>()

  constructor(options: LiveCompanionOptions) {
    this.payload = { ...options.payload }
    this.preference = options.transportPreference ?? 'auto'
    this.connectTimeoutMs = options.connectTimeoutMs ?? 4500
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 12_000
    this.assignedDeviceId = options.deviceId?.trim() || undefined
    this.deviceIdentity = options.deviceIdentity
    this.authMode = options.authMode ?? (this.assignedDeviceId && this.deviceIdentity ? 'device_identity' : 'pairing')
    const detectedPlatform = options.devicePlatform?.trim() || detectMobilePlatform()
    this.devicePlatform = detectedPlatform
    this.deviceName = options.deviceName?.trim()
      || (detectedPlatform === 'ios'
        ? 'Tuff Mobile (iOS)'
        : detectedPlatform === 'android'
          ? 'Tuff Mobile (Android)'
          : 'Tuff Mobile (Web)')
    this.wsFactory = options.webSocketFactory ?? (url => new WebSocket(url))
  }

  get mode(): CompanionTransportMode {
    return this.activeTransport
  }

  getDeviceId(): string | undefined {
    return this.assignedDeviceId
  }

  getLastSeq(): number {
    return this.lastSeq
  }

  updateRelayCredentials(next: { roomId?: string, relayUrl?: string, relayToken?: string }): void {
    if (next.roomId)
      this.payload.roomId = next.roomId
    if (next.relayUrl)
      this.payload.relayUrl = next.relayUrl
    if (next.relayToken)
      this.payload.relayToken = next.relayToken
  }

  async connect(): Promise<CompanionHostInfo> {
    this.intentionallyClosed = false
    this.clearReconnectTimer()
    this.emitStatus('connecting', null, null)

    const { endpoints, configError } = this.resolveCandidateEndpoints()
    if (!endpoints.length) {
      const err = configError ?? new CompanionProtocolError('NO_ENDPOINT', 'No LAN or Relay endpoint available for this host.')
      this.emitStatus('error', null, null, err.message)
      throw err
    }

    let lastError: Error | null = configError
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
        if (this.assignedDeviceId)
          hostInfo.deviceId = this.assignedDeviceId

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

        if (candidate.mode === 'relay')
          this.startHeartbeat()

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
    this.clearHeartbeat()
    this.rejectAllPending(new CompanionProtocolError('DISCONNECTED', 'Companion client disconnected.'))
    this.teardownSocket()
    this.emitStatus('disconnected', null, null)
  }

  async resumeForeground(afterSeq: number): Promise<{ replayed: number, events: CompanionStreamEvent[] }> {
    const cursor = Math.max(0, afterSeq)
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      await this.connect()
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
            : params.mode === 'restart'
              ? 'restart'
              : 'send'
        return {
          ...params,
          sessionId: String(params.sessionId ?? ''),
          message,
          mode,
          ...(Array.isArray(params.attachmentIds) ? { attachmentIds: params.attachmentIds } : {}),
          ...(typeof params.clientRequestId === 'string' ? { clientRequestId: params.clientRequestId } : {}),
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
          ...(typeof params.model === 'string' && params.model.trim() ? { model: params.model.trim() } : {}),
          ...(typeof params.reasoningEffort === 'string' && params.reasoningEffort.trim()
            ? { reasoningEffort: params.reasoningEffort.trim() }
            : {}),
          ...(typeof params.projectId === 'string' && params.projectId.trim() ? { projectId: params.projectId.trim() } : {}),
          ...(params.workspaceStrategy === 'new_worktree' || params.workspaceStrategy === 'reuse'
            ? { workspaceStrategy: params.workspaceStrategy }
            : {}),
          ...(typeof params.branch === 'string' && params.branch.trim() ? { branch: params.branch.trim() } : {}),
          ...(typeof params.baseRef === 'string' && params.baseRef.trim() ? { baseRef: params.baseRef.trim() } : {}),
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
          : params.decision === 'approve' || params.decision === 'extend_budget'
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
          ...(typeof params.remember === 'boolean' ? { remember: params.remember } : {}),
          ...(Array.isArray(params.selectedOptions) ? { selectedOptions: params.selectedOptions } : {}),
          ...(typeof params.text === 'string' && params.text.trim() ? { text: params.text.trim() } : {}),
          ...(wireKind ? { kind: wireKind } : {}),
          ...(typeof params.additionalAutoTurns === 'number' ? { additionalAutoTurns: params.additionalAutoTurns } : {}),
          ...(typeof params.biometricVerifiedAt === 'number' ? { biometricVerifiedAt: params.biometricVerifiedAt } : {}),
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
          tags,
          ...(title ? { title } : {}),
          ...(typeof params.sessionId === 'string' && params.sessionId ? { sessionId: params.sessionId } : {}),
          ...(Array.isArray(params.attachmentIds) ? { attachmentIds: params.attachmentIds } : {}),
          ...(typeof params.clientRequestId === 'string' ? { clientRequestId: params.clientRequestId } : {}),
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

      case 'sessions.search': {
        const rawList = isRecord(raw) && Array.isArray(raw.sessions) ? raw.sessions : []
        return {
          sessions: rawList.filter(isRecord).map(item => normalizeSession(item)),
        }
      }

      case 'sessions.read': {
        if (!isRecord(raw))
          return { messages: [], lastSeq: this.lastSeq, hasMore: false }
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
          hasMore: Boolean(raw.hasMore),
          ...(typeof raw.nextCursor === 'string' ? { nextCursor: raw.nextCursor } : {}),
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
            additionalAutoTurns: typeof requestParams.additionalAutoTurns === 'number'
              ? requestParams.additionalAutoTurns
              : undefined,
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
          const baseRelay = buildRelayWebSocketUrl(rawRelay, this.payload.roomId, relayToken)
          if (this.assignedDeviceId) {
            const parsed = new URL(baseRelay)
            parsed.searchParams.set('deviceId', this.assignedDeviceId)
            relay = parsed.toString()
          }
          else {
            relay = baseRelay
          }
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

  private async openTransportSocket(url: string, mode: 'lan' | 'relay'): Promise<void> {
    const curve = detectCurveFromPublicKey(this.payload.hostPublicKeyB64)
    const localKeyPair = await generateE2EEKeyPair(curve)

    const useDeviceIdentity =
      this.authMode === 'device_identity' && Boolean(this.assignedDeviceId && this.deviceIdentity)
    const authNonce = this.deviceIdentity ? generateAuthNonce(16) : undefined
    const authTimestamp = this.deviceIdentity ? Date.now() : undefined
    const authSignatureB64 =
      this.deviceIdentity && authNonce && authTimestamp
        ? await signDeviceChallenge(this.deviceIdentity.privateKey, {
            hostId: this.payload.hostId,
            roomId: this.payload.roomId,
            deviceId: this.assignedDeviceId || 'pending',
            ephemeralPublicKeyB64: localKeyPair.publicKeyB64,
            timestamp: authTimestamp,
            nonce: authNonce,
          })
        : undefined
    this.pendingAuthContext = useDeviceIdentity ? authNonce! : this.payload.pairingCode

    this.e2eeSession = null
    this.sendChain = Promise.resolve()
    this.recvChain = Promise.resolve()

    await new Promise<void>((resolve, reject) => {
      const ws = this.wsFactory(url)
      this.ws = ws
      let settled = false
      let handshakeComplete = false

      const finish = (error?: Error): void => {
        if (settled)
          return
        settled = true
        clearTimeout(timeout)
        if (error)
          reject(error)
        else
          resolve()
      }

      const timeout = setTimeout(() => {
        try {
          ws.close()
        }
        catch {
          // Ignore close error on timeout.
        }
        finish(new CompanionProtocolError('CONNECT_TIMEOUT', `Timed out connecting to ${mode} endpoint.`))
      }, this.connectTimeoutMs)

      ws.onopen = () => {
        const hello: CompanionHello = {
          kind: 'hello',
          v: 1,
          roomId: this.payload.roomId,
          pairingCode: useDeviceIdentity ? '' : this.payload.pairingCode,
          curve: localKeyPair.curve,
          publicKeyB64: localKeyPair.publicKeyB64,
          sender: 'mobile',
          deviceName: this.deviceName,
          devicePlatform: this.devicePlatform,
          authMode: useDeviceIdentity ? 'device_identity' : 'pairing',
          ...(this.assignedDeviceId ? { deviceId: this.assignedDeviceId } : {}),
          ...(this.deviceIdentity
            ? {
                identityPublicKeyB64: this.deviceIdentity.publicKeyB64,
                authTimestamp,
                authNonce,
                authSignatureB64,
              }
            : {}),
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
        const text = decodeSocketData(event.data)
        if (text.trim() === '{"kind":"pong"}')
          return
        if (!handshakeComplete) {
          void this.handleHandshakeAck(text, localKeyPair)
            .then(() => {
              handshakeComplete = true
              finish()
            })
            .catch((error) => {
              finish(error instanceof Error ? error : new CompanionProtocolError('HANDSHAKE_FAILED', String(error)))
            })
          return
        }
        this.recvChain = this.recvChain.then(() => this.handleIncomingMessage(text))
      }

      ws.onclose = () => {
        this.clearHeartbeat()
        if (!settled) {
          finish(new CompanionProtocolError('SOCKET_CLOSED', `WebSocket closed during ${mode} handshake.`))
          return
        }
        this.e2eeSession = null
        this.rejectAllPending(new CompanionProtocolError('SOCKET_CLOSED', 'Connection closed.'))
        if (!this.intentionallyClosed)
          this.scheduleReconnect()
      }
    })
  }

  private async handleHandshakeAck(
    text: string,
    localKeyPair: Awaited<ReturnType<typeof generateE2EEKeyPair>>,
  ): Promise<void> {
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

    if (typeof ack.deviceId === 'string' && ack.deviceId.trim()) {
      this.assignedDeviceId = ack.deviceId.trim()
      if (this.deviceIdentity)
        this.authMode = 'device_identity'
    }
    if (typeof ack.relayMobileToken === 'string' && ack.relayMobileToken.trim()) {
      this.payload.relayToken = ack.relayMobileToken.trim()
    }
    if (typeof ack.relayRoomId === 'string' && ack.relayRoomId.trim()) {
      this.payload.roomId = ack.relayRoomId.trim()
    }

    const sharedAes = await deriveSharedAesKey(
      localKeyPair,
      ack.publicKeyB64,
      this.payload.roomId,
      this.pendingAuthContext,
    )
    this.e2eeSession = new CompanionE2EESession(sharedAes, 'mobile')
  }

  private async handleIncomingMessage(text: string): Promise<void> {
    try {
      if (!this.e2eeSession)
        return
      const parsed = JSON.parse(text) as unknown
      if (!isE2EEFrame(parsed))
        return
      const decoded = await this.e2eeSession.decryptJson<Record<string, unknown>>(parsed)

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

      const rawEvent = decoded.kind === 'stream_event' && isRecord(decoded.event)
        ? decoded.event
        : decoded
      const evt = this.normalizeEvent(rawEvent)
      if (!evt)
        return

      if (evt.type === 'relay_token_renewed') {
        this.updateRelayCredentials({
          roomId: typeof evt.payload.roomId === 'string' ? evt.payload.roomId : undefined,
          relayUrl: typeof evt.payload.relayUrl === 'string' ? evt.payload.relayUrl : undefined,
          relayToken: typeof evt.payload.relayToken === 'string' ? evt.payload.relayToken : undefined,
        })
      }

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
      const theme = isRecord(remote?.theme)
        ? (remote.theme as unknown as CompanionThemeSyncState)
        : undefined
      return {
        hostId: typeof remote?.hostId === 'string' && remote.hostId ? remote.hostId : this.payload.hostId,
        hostName: typeof remote?.hostName === 'string' && remote.hostName ? remote.hostName : this.payload.hostName,
        platform: typeof remote?.platform === 'string' && remote.platform ? remote.platform : this.payload.platform,
        appVersion: typeof remote?.appVersion === 'string' && remote.appVersion ? remote.appVersion : '2.4.18',
        protocolVersion: 1,
        transportMode: this.activeTransport,
        keyFingerprint: remoteFingerprint,
        ...(typeof remote?.deviceId === 'string' ? { deviceId: remote.deviceId } : {}),
        ...(theme ? { theme } : {}),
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
        appVersion: '2.4.18',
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

  private startHeartbeat(): void {
    this.clearHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WS_OPEN) {
        try {
          this.ws.send('{"kind":"ping"}')
        }
        catch {
          // Ignore send errors; close event drives reconnect.
        }
      }
    }, 25_000)
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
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
    this.clearHeartbeat()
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
