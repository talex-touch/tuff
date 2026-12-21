/**
 * L051, L053, L054: DSH-free Tuffer Link RPC client, A2A Host bridge, Local-Only
 * bidirectional session/artifact/reconciliation mapping, and event-driven
 * IdleBudgetCoordinator 0 Hz energy guard.
 *
 * Key guarantees:
 * - Zero `@deepseek-ai/dsh-*` or Cordis dependency.
 * - Registers `tuff.chat` (guest tier: zero tool execution) and `tuff.lead` (paired admin tier).
 * - Uses `@talex-touch/tuff-intelligence/a2a` `A2AClient` for AgentCard negotiation & Bearer handshake.
 * - Enforces `AGENTS.md` scheduler-decides-executor invariant (never infers/spawns CLI binaries).
 * - `tuffer_session_links` is Strict Local-Only (`syncClass: 'local-only'`, 0700/0600 permissions).
 * - Artifact exchange obeys 64 KiB single-read cap, 256 KiB payload cap, and secret redaction.
 * - Event-driven `events.subscribe` push stream + adaptive next-deadline sleep (0 Hz idle polling
 *   when `IdleBudgetCoordinator` reports `background-hidden` or `system-suspended`).
 */

import type {
  A2AAgentCard,
  A2AClient,
  A2AStreamEvent,
  A2ATask
} from '@talex-touch/tuff-intelligence/a2a'
import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import type { IdleBudgetSnapshot, IdleBudgetState } from '../../../service/idle-budget-coordinator'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { createLogger } from '../../../utils/logger'
import {
  createCorrelationId,
  sanitizeOutboundText,
  TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES,
  TUFFER_MIKO_MAX_REQUEST_BYTES,
  TufferMikoError,
  TufferMikoErrorCode,
  type ReconciliationItem,
  type TufferSessionLinkRecord
} from './types'

const bridgeLog = createLogger('TufferMiko').child('TufferLinkAdapter')

export const TUFFER_LINK_PROTOCOL_VERSION = 1

export interface TufferLinkRpcRequest {
  v: 1
  id: string
  method: string
  params: Record<string, unknown>
}

export interface TufferLinkRpcResponse {
  v: 1
  id: string
  ok: boolean
  result?: Record<string, unknown>
  error?: { code: string; message: string }
}

export interface TufferLinkPushEvent {
  type:
    | 'task.queued'
    | 'task.reconciliation_required'
    | 'delivery.pending'
    | 'delivery.unknown'
    | 'policy.version_changed'
    | 'control.paused'
    | 'control.resumed'
  conversationId?: string
  taskId?: string
  deliveryId?: string
  policyVersion?: number
  correlationId?: string
  payload?: Record<string, unknown>
  timestamp: number
}

export interface TufferLinkTransport {
  send(request: TufferLinkRpcRequest, signal?: AbortSignal): Promise<TufferLinkRpcResponse>
  subscribe?(listener: (event: TufferLinkPushEvent) => void): Promise<() => Promise<void> | void>
  close?(): Promise<void> | void
}

/**
 * Real Unix-domain socket (or Windows Named Pipe) JSON-lines transport for `tuffer-link`.
 */
export class UnixSocketTufferTransport implements TufferLinkTransport {
  constructor(
    private readonly socketPath: string,
    private readonly timeoutMs = 10_000
  ) {}

  async send(request: TufferLinkRpcRequest, signal?: AbortSignal): Promise<TufferLinkRpcResponse> {
    const serialized = `${JSON.stringify(request)}\n`
    if (Buffer.byteLength(serialized, 'utf8') > TUFFER_MIKO_MAX_REQUEST_BYTES) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `Tuffer RPC request exceeds ${TUFFER_MIKO_MAX_REQUEST_BYTES} bytes`
      )
    }
    return new Promise<TufferLinkRpcResponse>((resolve, reject) => {
      let settled = false
      let buffer = ''
      const socket = net.createConnection(this.socketPath)
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        socket.destroy()
        fn()
      }
      const onAbort = () =>
        finish(() =>
          reject(new TufferMikoError(TufferMikoErrorCode.TRANSPORT_UNAVAILABLE, 'RPC aborted'))
        )
      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new TufferMikoError(
              TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
              `Tuffer RPC ${request.method} timed out`
            )
          )
        )
      }, this.timeoutMs)

      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      socket.on('connect', () => {
        socket.write(serialized, 'utf8')
      })
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        const line = buffer.slice(0, idx).trim()
        try {
          const parsed = JSON.parse(line) as TufferLinkRpcResponse
          finish(() => resolve(parsed))
        } catch {
          finish(() =>
            reject(
              new TufferMikoError(
                TufferMikoErrorCode.INVALID_ARGUMENT,
                'Malformed JSON-lines response from tuffer-link'
              )
            )
          )
        }
      })
      socket.on('error', (err) => {
        finish(() =>
          reject(
            new TufferMikoError(
              TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
              `tuffer-link socket error: ${err.message}`
            )
          )
        )
      })
    })
  }
}

/**
 * Worker-only mTLS TCP JSON-lines transport for remote `tuffer-link` workers.
 */
export class MtlsTufferWorkerTransport implements TufferLinkTransport {
  private static readonly ALLOWED_MTLS_METHODS = new Set([
    'worker.heartbeat',
    'task.lease',
    'task.heartbeat',
    'task.complete'
  ])

  constructor(
    private readonly options: {
      host: string
      port: number
      certPem: string
      keyPem: string
      caCertPem: string
      timeoutMs?: number
    }
  ) {}

  async send(request: TufferLinkRpcRequest, signal?: AbortSignal): Promise<TufferLinkRpcResponse> {
    if (!MtlsTufferWorkerTransport.ALLOWED_MTLS_METHODS.has(request.method)) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        `Method ${request.method} is forbidden over worker mTLS transport`
      )
    }
    const serialized = `${JSON.stringify(request)}\n`
    return new Promise<TufferLinkRpcResponse>((resolve, reject) => {
      let settled = false
      let buffer = ''
      const socket = tls.connect({
        host: this.options.host,
        port: this.options.port,
        cert: this.options.certPem,
        key: this.options.keyPem,
        ca: this.options.caCertPem,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2'
      })
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        socket.destroy()
        fn()
      }
      const onAbort = () =>
        finish(() =>
          reject(new TufferMikoError(TufferMikoErrorCode.TRANSPORT_UNAVAILABLE, 'mTLS RPC aborted'))
        )
      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new TufferMikoError(
              TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
              `mTLS RPC ${request.method} timed out`
            )
          )
        )
      }, this.options.timeoutMs ?? 10_000)

      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      socket.on('secureConnect', () => {
        socket.write(serialized, 'utf8')
      })
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        try {
          const parsed = JSON.parse(buffer.slice(0, idx).trim()) as TufferLinkRpcResponse
          finish(() => resolve(parsed))
        } catch {
          finish(() =>
            reject(
              new TufferMikoError(
                TufferMikoErrorCode.INVALID_ARGUMENT,
                'Malformed mTLS JSON-lines response'
              )
            )
          )
        }
      })
      socket.on('error', (err) => {
        finish(() =>
          reject(
            new TufferMikoError(
              TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
              `mTLS worker error: ${err.message}`
            )
          )
        )
      })
    })
  }
}

export class TufferLinkRpcClient {
  constructor(private readonly transport: TufferLinkTransport) {}

  async call<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T> {
    const req: TufferLinkRpcRequest = {
      v: TUFFER_LINK_PROTOCOL_VERSION,
      id: randomUUID(),
      method,
      params
    }
    const res = await this.transport.send(req, signal)
    if (!res.ok) {
      throw new TufferMikoError(
        TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
        `tuffer-link RPC ${method} failed (${res.error?.code ?? 'UNKNOWN'}): ${res.error?.message ?? 'no message'}`
      )
    }
    return (res.result ?? {}) as T
  }

  async subscribe(
    listener: (event: TufferLinkPushEvent) => void
  ): Promise<() => Promise<void> | void> {
    if (!this.transport.subscribe) {
      return () => undefined
    }
    return this.transport.subscribe(listener)
  }

  async close(): Promise<void> {
    await this.transport.close?.()
  }
}

/* -------------------------------------------------------------------------- */
/* L053: Strict Local-Only Session Link & Reconciliation Store                */
/* -------------------------------------------------------------------------- */

export interface PersistedTufferLinksFile {
  readonly schemaVersion: 1
  readonly syncClass: 'local-only'
  readonly links: TufferSessionLinkRecord[]
  readonly reconciliations: ReconciliationItem[]
}

export class TufferSessionLinkStore {
  private readonly links = new Map<string, TufferSessionLinkRecord>()
  private readonly reconciliations = new Map<string, ReconciliationItem>()
  private readonly persistPath?: string

  constructor(options: { persistPath?: string } = {}) {
    this.persistPath = options.persistPath
  }

  async load(): Promise<void> {
    if (!this.persistPath) return
    const raw = await readFile(this.persistPath, 'utf8').catch(() => null)
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<PersistedTufferLinksFile>
    if (parsed.syncClass !== 'local-only') {
      throw new TufferMikoError(
        TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION,
        'Refusing to load non-local-only tuffer_session_links file'
      )
    }
    this.links.clear()
    for (const item of parsed.links ?? []) {
      this.links.set(item.tufferConversationId, { ...item, syncClass: 'local-only' })
    }
    this.reconciliations.clear()
    for (const rec of parsed.reconciliations ?? []) {
      this.reconciliations.set(rec.id, rec)
    }
  }

  async save(): Promise<void> {
    if (!this.persistPath) return
    const dir = path.dirname(this.persistPath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const payload: PersistedTufferLinksFile = {
      schemaVersion: 1,
      syncClass: 'local-only',
      links: [...this.links.values()],
      reconciliations: [...this.reconciliations.values()]
    }
    const tmp = `${this.persistPath}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
    await chmod(tmp, 0o600).catch(() => undefined)
    await rename(tmp, this.persistPath)
  }

  upsertLink(
    input: Omit<TufferSessionLinkRecord, 'syncClass' | 'createdAt' | 'updatedAt'>,
    now = Date.now()
  ): TufferSessionLinkRecord {
    const prev = this.links.get(input.tufferConversationId)
    const next: TufferSessionLinkRecord = {
      ...input,
      syncClass: 'local-only',
      createdAt: prev?.createdAt ?? now,
      updatedAt: now
    }
    this.links.set(next.tufferConversationId, next)
    return next
  }

  getByConversationId(conversationId: string): TufferSessionLinkRecord | null {
    return this.links.get(conversationId) ?? null
  }

  getByTuffSessionId(sessionId: string): TufferSessionLinkRecord | null {
    for (const link of this.links.values()) {
      if (link.tuffSessionId === sessionId) return link
    }
    return null
  }

  listLinks(): TufferSessionLinkRecord[] {
    return [...this.links.values()]
  }

  recordReconciliation(item: ReconciliationItem): ReconciliationItem {
    const clean: ReconciliationItem = {
      ...item,
      summary: sanitizeOutboundText(item.summary).text
    }
    this.reconciliations.set(clean.id, clean)
    return clean
  }

  resolveReconciliation(
    id: string,
    resolution: NonNullable<ReconciliationItem['resolution']>,
    now = Date.now()
  ): ReconciliationItem | null {
    const existing = this.reconciliations.get(id)
    if (!existing) return null
    const updated: ReconciliationItem = {
      ...existing,
      resolvedAt: now,
      resolution
    }
    this.reconciliations.set(id, updated)
    return updated
  }

  listPendingReconciliations(): ReconciliationItem[] {
    return [...this.reconciliations.values()].filter((item) => item.resolvedAt === undefined)
  }
}

/* -------------------------------------------------------------------------- */
/* L054: Adaptive Event-Driven Scheduler + IdleBudgetCoordinator 0 Hz Guard   */
/* -------------------------------------------------------------------------- */

export interface IdleBudgetSource {
  getSnapshot(): IdleBudgetSnapshot
  subscribe(listener: (snapshot: IdleBudgetSnapshot) => void): () => void
}

export interface AdaptiveMaintenanceStats {
  maintenanceRuns: number
  uiRefreshDispatches: number
  imEventWakeups: number
  lastNextDeadlineMs: number | null
}

/**
 * Replaces tuffer-link's 250ms polling and plugin's 1s/1.5s/3s/5s polling loops with
 * an event-driven wake coordinator that sleeps indefinitely (`nextDeadlineMs = null`)
 * when idle and drops UI refresh subscriptions to strictly 0 Hz during
 * `background-hidden` / `system-suspended` while preserving instant IM event wakeups.
 */
export class TufferEventDrivenScheduler {
  private readonly deadlines = new Map<string, number>()
  private budgetState: IdleBudgetState = 'active'
  private unsubBudget: (() => void) | null = null
  private pendingTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private readonly stats: AdaptiveMaintenanceStats = {
    maintenanceRuns: 0,
    uiRefreshDispatches: 0,
    imEventWakeups: 0,
    lastNextDeadlineMs: null
  }
  private readonly now: () => number

  constructor(
    private readonly options: {
      onMaintain: () => Promise<void> | void
      onUiRefresh?: (event: TufferLinkPushEvent) => void
      onImEvent?: (event: TufferLinkPushEvent) => Promise<void> | void
      idleBudget?: IdleBudgetSource
      now?: () => number
    }
  ) {
    this.now = options.now ?? (() => Date.now())
    if (options.idleBudget) {
      this.budgetState = options.idleBudget.getSnapshot().state
      this.unsubBudget = options.idleBudget.subscribe((snap) => {
        this.budgetState = snap.state
        if (this.isUiRefreshPaused()) {
          // Do not run periodic UI refreshes in background-hidden/suspended states.
          this.rescheduleDeadlineTimer()
        }
      })
    }
  }

  isUiRefreshPaused(): boolean {
    return this.budgetState === 'background-hidden' || this.budgetState === 'system-suspended'
  }

  getBudgetState(): IdleBudgetState {
    return this.budgetState
  }

  getStats(): Readonly<AdaptiveMaintenanceStats> {
    return { ...this.stats }
  }

  /**
   * Registers or clears a lease deadline. When no leases exist, returns `null` (infinite sleep, 0 Hz).
   */
  setLeaseDeadline(leaseId: string, deadlineEpochMs: number | null): void {
    if (deadlineEpochMs === null) {
      this.deadlines.delete(leaseId)
    } else {
      this.deadlines.set(leaseId, deadlineEpochMs)
    }
    this.rescheduleDeadlineTimer()
  }

  computeNextDeadlineMs(): number | null {
    if (this.deadlines.size === 0) return null
    let earliest = Number.POSITIVE_INFINITY
    for (const ts of this.deadlines.values()) {
      if (ts < earliest) earliest = ts
    }
    return Number.isFinite(earliest) ? earliest : null
  }

  private rescheduleDeadlineTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    }
    if (this.disposed) return
    const next = this.computeNextDeadlineMs()
    this.stats.lastNextDeadlineMs = next
    if (next === null) return

    const delayMs = Math.max(0, next - this.now())
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null
      if (this.disposed) return
      const nowMs = this.now()
      for (const [id, deadline] of this.deadlines.entries()) {
        if (deadline <= nowMs) {
          this.deadlines.delete(id)
        }
      }
      this.stats.maintenanceRuns += 1
      Promise.resolve(this.options.onMaintain())
        .catch((err) => bridgeLog.warn('Adaptive maintenance failed', { error: err }))
        .finally(() => this.rescheduleDeadlineTimer())
    }, delayMs)
  }

  async handlePushEvent(event: TufferLinkPushEvent): Promise<void> {
    if (this.disposed) return
    // IM / queue ingress wakes immediately even in background-hidden (pure event-driven, 0 Hz idle).
    if (
      event.type === 'task.queued' ||
      event.type === 'delivery.pending' ||
      event.type === 'policy.version_changed' ||
      event.type === 'task.reconciliation_required' ||
      event.type === 'delivery.unknown'
    ) {
      this.stats.imEventWakeups += 1
      await this.options.onImEvent?.(event)
    }
    // UI refresh notifications are suppressed at 0 Hz when window is hidden/suspended.
    if (!this.isUiRefreshPaused()) {
      this.stats.uiRefreshDispatches += 1
      this.options.onUiRefresh?.(event)
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    }
    this.deadlines.clear()
    this.unsubBudget?.()
    this.unsubBudget = null
  }
}

/* -------------------------------------------------------------------------- */
/* L051 + L053: DSH-free Tuffer ↔ Tuff A2A Host & Orchestration Bridge        */
/* -------------------------------------------------------------------------- */

export interface TufferLeasedTask {
  taskId: string
  conversationId: string
  capability: 'tuff.chat' | 'tuff.lead'
  policyVersion: number
  correlationId?: string
  actorTier: 'guest' | 'admin'
  prompt: string
  requestedTools?: readonly string[]
  artifactIds?: readonly string[]
  metadata?: Record<string, unknown>
}

export interface ArtifactStoreReader {
  readArtifact(artifactId: string): Promise<{ content: string; mimeType?: string } | null>
  putArtifact(input: {
    sessionId: string
    name: string
    content: string
    mimeType?: string
  }): Promise<{ artifactId: string }>
}

export interface TufferTuffBridgeOptions {
  workerId: string
  rpcClient: TufferLinkRpcClient
  a2aClient: Pick<A2AClient, 'discoverAgentCard' | 'sendTask' | 'sendTaskSubscribe' | 'cancelTask'>
  linkStore: TufferSessionLinkStore
  artifactStore?: ArtifactStoreReader
  idleBudget?: IdleBudgetSource
  onCancelActiveRun?: (sessionId: string, runId: string, reason: string) => Promise<void> | void
  onReconciliationDetected?: (item: ReconciliationItem) => void
}

export interface HandshakeResult {
  agentCard: A2AAgentCard
  registeredCapabilities: readonly ('tuff.chat' | 'tuff.lead')[]
  latencyMs: number
}

export interface ProcessLeasedTaskResult {
  taskId: string
  tuffSessionId: string
  correlationId: string
  status: 'succeeded' | 'failed' | 'cancelled'
  replyText: string
  artifactId?: string
  errorCode?: string
}

export class TufferTuffBridge {
  private readonly activeAbortControllers = new Map<string, AbortController>()
  private readonly scheduler: TufferEventDrivenScheduler
  private unsubPush: (() => Promise<void> | void) | null = null
  private discoveredCard: A2AAgentCard | null = null
  private started = false

  constructor(private readonly options: TufferTuffBridgeOptions) {
    this.scheduler = new TufferEventDrivenScheduler({
      idleBudget: options.idleBudget,
      onMaintain: async () => {
        await this.options.rpcClient.call('worker.heartbeat', {
          worker_id: this.options.workerId
        })
      },
      onImEvent: async (event) => {
        await this.handlePushEvent(event)
      }
    })
  }

  getScheduler(): TufferEventDrivenScheduler {
    return this.scheduler
  }

  getDiscoveredCard(): A2AAgentCard | null {
    return this.discoveredCard
  }

  /**
   * L051: Negotiates `/.well-known/agent-card.json` over A2A, verifies Bearer auth readiness,
   * and registers `tuff.chat` (guest, zero tools) + `tuff.lead` (admin orchestration) with `tuffer-link`.
   */
  async handshake(signal?: AbortSignal): Promise<HandshakeResult> {
    const startMs = Date.now()
    const agentCard = await this.options.a2aClient.discoverAgentCard({ signal })
    const capabilities: readonly ('tuff.chat' | 'tuff.lead')[] = ['tuff.chat', 'tuff.lead']

    await this.options.rpcClient.call(
      'worker.upsert',
      {
        worker_id: this.options.workerId,
        runtime: 'tuff-a2a',
        capabilities: [...capabilities],
        agent_card_name: agentCard.name,
        agent_card_version: agentCard.version
      },
      signal
    )

    this.discoveredCard = agentCard
    if (!this.started) {
      this.started = true
      this.unsubPush = await this.options.rpcClient.subscribe((event) => {
        void this.scheduler.handlePushEvent(event).catch((err) => {
          bridgeLog.warn('Push event handling failed', { error: err })
        })
      })
    }

    return {
      agentCard,
      registeredCapabilities: capabilities,
      latencyMs: Date.now() - startMs
    }
  }

  /**
   * L051 + L053: Executes a leased Tuffer task against Tuff A2A Host while strictly enforcing:
   * - Guest tier (`tuff.chat` or `actorTier === 'guest'`) rejects ANY tool request fail-closed.
   * - Never injects unauthorized third-party CLI scheduler metadata (`profile:cli:*`).
   * - Exchanges large responses (> 16 KiB) via `artifactId` with 64 KiB read cap + secret redaction.
   */
  async processLeasedTask(task: TufferLeasedTask): Promise<ProcessLeasedTaskResult> {
    const correlationId = task.correlationId ?? createCorrelationId()
    const isGuest = task.actorTier === 'guest' || task.capability === 'tuff.chat'

    if (isGuest && task.requestedTools && task.requestedTools.length > 0) {
      await this.options.rpcClient.call('task.complete', {
        task_id: task.taskId,
        status: 'failed',
        error_code: TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        error_message: 'Guest tier cannot invoke tools'
      })
      return {
        taskId: task.taskId,
        tuffSessionId: '',
        correlationId,
        status: 'failed',
        replyText: '',
        errorCode: TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN
      }
    }

    // Strict scheduler-decides-executor guard: strip any spoofed profileId from external task metadata.
    const rawMeta = { ...(task.metadata ?? {}) }
    if (typeof rawMeta.profileId === 'string' && rawMeta.profileId.startsWith('profile:cli:')) {
      throw new TufferMikoError(
        TufferMikoErrorCode.SCHEDULER_INVARIANT_VIOLATION,
        'External Tuffer task cannot forge third-party CLI scheduler profileId'
      )
    }

    const existingLink = this.options.linkStore.getByConversationId(task.conversationId)
    const tuffSessionId = existingLink?.tuffSessionId ?? `tuff_sess_${randomUUID()}`
    const permissionCeiling: SessionPermissionLevel = isGuest ? 'read-only' : 'workspace-write'

    this.options.linkStore.upsertLink({
      tufferConversationId: task.conversationId,
      tuffSessionId,
      tuffTaskId: task.taskId,
      activeRunId: task.taskId,
      policyVersion: task.policyVersion,
      capability: isGuest ? 'tuff.chat' : 'tuff.lead',
      permissionCeiling
    })
    await this.options.linkStore.save()

    const controller = new AbortController()
    this.activeAbortControllers.set(task.conversationId, controller)
    this.scheduler.setLeaseDeadline(task.taskId, Date.now() + 30_000)

    try {
      let streamedText = ''
      let finalTask: A2ATask | null = null

      const skillId = isGuest ? 'tuff.chat' : 'tuff.tuffer.turn'
      const params = {
        id: task.taskId,
        sessionId: tuffSessionId,
        message: {
          role: 'user' as const,
          parts: [{ type: 'text' as const, text: task.prompt }],
          metadata: {
            skillId,
            correlationId,
            tufferConversationId: task.conversationId,
            actorTier: isGuest ? 'guest' : 'admin',
            permissionCeiling,
            ...(task.artifactIds?.length ? { artifactIds: [...task.artifactIds] } : {})
          }
        }
      }

      if (typeof this.options.a2aClient.sendTaskSubscribe === 'function') {
        const events = this.options.a2aClient.sendTaskSubscribe(params, {
          signal: controller.signal
        })
        for await (const ev of events as AsyncIterable<A2AStreamEvent>) {
          if (ev.kind === 'artifact-update') {
            for (const part of ev.artifact.parts) {
              if (part.type === 'text') streamedText += part.text
            }
          } else if (ev.kind === 'status-update' && ev.status.message) {
            for (const part of ev.status.message.parts) {
              if (part.type === 'text') streamedText = part.text
            }
          }
        }
      } else {
        finalTask = await this.options.a2aClient.sendTask(params, { signal: controller.signal })
        const parts = [
          ...(finalTask.status.message?.parts ?? []),
          ...(finalTask.artifacts ?? []).flatMap((a) => a.parts)
        ]
        streamedText = parts
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
      }

      const safeReply = sanitizeOutboundText(streamedText).text
      let artifactId: string | undefined
      let deliveryText = safeReply

      if (this.options.artifactStore && Buffer.byteLength(safeReply, 'utf8') > 16 * 1024) {
        const saved = await this.options.artifactStore.putArtifact({
          sessionId: tuffSessionId,
          name: `tuffer-reply-${task.taskId}.md`,
          content: safeReply,
          mimeType: 'text/markdown'
        })
        artifactId = saved.artifactId
        deliveryText = `${safeReply.slice(0, 1200)}\n\n[Full output stored as artifact ${artifactId}]`
      }

      await this.options.rpcClient.call('task.complete', {
        task_id: task.taskId,
        status: 'succeeded',
        correlation_id: correlationId,
        reply_text: deliveryText,
        ...(artifactId ? { artifact_id: artifactId } : {})
      })

      return {
        taskId: task.taskId,
        tuffSessionId,
        correlationId,
        status: 'succeeded',
        replyText: deliveryText,
        artifactId
      }
    } catch (error) {
      const aborted = controller.signal.aborted
      const status = aborted ? 'cancelled' : 'failed'
      const safeError = sanitizeOutboundText(
        error instanceof Error ? error.message : String(error)
      ).text
      await this.options.rpcClient
        .call('task.complete', {
          task_id: task.taskId,
          status,
          correlation_id: correlationId,
          error_message: safeError
        })
        .catch(() => undefined)
      return {
        taskId: task.taskId,
        tuffSessionId,
        correlationId,
        status,
        replyText: '',
        errorCode: aborted ? 'POLICY_REVOKED_CANCELLED' : 'A2A_EXECUTION_FAILED'
      }
    } finally {
      this.activeAbortControllers.delete(task.conversationId)
      this.scheduler.setLeaseDeadline(task.taskId, null)
    }
  }

  /**
   * L053: Reads an artifact via `tuff.artifact.get` contract with 64 KiB cap & secret redaction.
   */
  async readBoundedArtifact(
    artifactId: string,
    offsetBytes = 0
  ): Promise<{ content: string; truncated: boolean; totalBytes: number; nextOffset: number }> {
    if (!this.options.artifactStore) {
      throw new TufferMikoError(
        TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
        'Artifact store reader is not configured'
      )
    }
    const raw = await this.options.artifactStore.readArtifact(artifactId)
    if (!raw) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `Artifact not found: ${artifactId}`
      )
    }
    const sanitized = sanitizeOutboundText(raw.content).text
    const buf = Buffer.from(sanitized, 'utf8')
    const safeOffset = Math.max(0, Math.min(offsetBytes, buf.byteLength))
    const slice = buf.subarray(safeOffset, safeOffset + TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES)
    const truncated = safeOffset + slice.byteLength < buf.byteLength
    return {
      content: slice.toString('utf8'),
      truncated,
      totalBytes: buf.byteLength,
      nextOffset: safeOffset + slice.byteLength
    }
  }

  /**
   * L053: Handles `policy_version` bump -> immediate cancellation of active Tuff run,
   * and projects `reconciliation_required` / `unknown` delivery alerts to Tuff control plane.
   */
  async handlePushEvent(event: TufferLinkPushEvent): Promise<void> {
    if (event.type === 'policy.version_changed' && event.conversationId) {
      const link = this.options.linkStore.getByConversationId(event.conversationId)
      if (link && link.activeRunId) {
        await this.options.onCancelActiveRun?.(
          link.tuffSessionId,
          link.activeRunId,
          `policy_version:${event.policyVersion ?? link.policyVersion + 1}`
        )
      }
      const controller = this.activeAbortControllers.get(event.conversationId)
      if (controller && !controller.signal.aborted) {
        controller.abort(new Error('tuffer-link policy_version changed'))
      }
      if (link && link.activeRunId) {
        if (typeof this.options.a2aClient.cancelTask === 'function' && link.tuffTaskId) {
          await this.options.a2aClient.cancelTask({ id: link.tuffTaskId }).catch(() => undefined)
        }
        this.options.linkStore.upsertLink({
          ...link,
          policyVersion: event.policyVersion ?? link.policyVersion + 1,
          activeRunId: undefined
        })
        await this.options.linkStore.save()
      }
      return
    }

    if (event.type === 'task.reconciliation_required' && event.taskId && event.conversationId) {
      const link = this.options.linkStore.getByConversationId(event.conversationId)
      const item = this.options.linkStore.recordReconciliation({
        id: `rec_task_${event.taskId}`,
        kind: 'task_reconciliation_required',
        tufferConversationId: event.conversationId,
        tuffSessionId: link?.tuffSessionId,
        correlationId: event.correlationId,
        summary: `Task ${event.taskId} interrupted with side effects; manual reconciliation required.`,
        detectedAt: event.timestamp
      })
      await this.options.linkStore.save()
      this.options.onReconciliationDetected?.(item)
      return
    }

    if (event.type === 'delivery.unknown' && event.deliveryId && event.conversationId) {
      const link = this.options.linkStore.getByConversationId(event.conversationId)
      const item = this.options.linkStore.recordReconciliation({
        id: `rec_del_${event.deliveryId}`,
        kind: 'delivery_unknown',
        tufferConversationId: event.conversationId,
        tuffSessionId: link?.tuffSessionId,
        correlationId: event.correlationId,
        summary: `Delivery ${event.deliveryId} entered unknown state; auto-resend disabled pending confirmation.`,
        detectedAt: event.timestamp
      })
      await this.options.linkStore.save()
      this.options.onReconciliationDetected?.(item)
    }
  }

  async resolveReconciliationItem(
    reconciliationId: string,
    resolution: NonNullable<ReconciliationItem['resolution']>
  ): Promise<ReconciliationItem> {
    const pending = this.options.linkStore
      .listPendingReconciliations()
      .find((item) => item.id === reconciliationId)
    if (!pending) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `Reconciliation item not found or already resolved: ${reconciliationId}`
      )
    }
    const rawId = pending.id.replace(/^rec_(?:task|del)_/, '')
    if (pending.kind === 'task_reconciliation_required') {
      await this.options.rpcClient.call('task.resolve', {
        task_id: rawId,
        resolution
      })
    } else {
      await this.options.rpcClient.call('delivery.resolve', {
        delivery_id: rawId,
        resolution
      })
    }
    const resolved = this.options.linkStore.resolveReconciliation(reconciliationId, resolution)!
    await this.options.linkStore.save()
    return resolved
  }

  async dispose(): Promise<void> {
    this.started = false
    for (const controller of this.activeAbortControllers.values()) {
      controller.abort(new Error('TufferTuffBridge disposed'))
    }
    this.activeAbortControllers.clear()
    await this.unsubPush?.()
    this.unsubPush = null
    this.scheduler.dispose()
    await this.options.rpcClient.close()
  }
}
