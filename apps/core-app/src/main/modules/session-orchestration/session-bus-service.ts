import type { IntelligenceInvokeOptions } from '@talex-touch/tuff-intelligence'
import type { AiRuntimeProviderId } from '@talex-touch/utils/types/ai-orchestrator'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import {
  clampPermissionCeiling,
  comparePermissionLevel,
  isSessionPermissionLevel,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  SessionOrchestrationErrorCode,
  type OrchestrationConfigureSessionRequest,
  type OrchestrationConfigureSessionResult,
  type OrchestrationBoardUpdatedPayload,
  type OrchestrationCapabilitiesSnapshot,
  type OrchestrationExecutorCapability,
  type OrchestrationGetCapabilitiesRequest,
  type OrchestrationGetWorktreeDiffRequest,
  type OrchestrationGetWorktreeDiffResult,
  type OrchestrationListBoardRequest,
  type OrchestrationListBoardResult,
  type OrchestrationListSessionsRequest,
  type OrchestrationListSessionsResult,
  type OrchestrationListProjectsResult,
  type OrchestrationReadSessionRequest,
  type OrchestrationReadSessionResult,
  type OrchestrationSearchSessionsResult,
  type OrchestrationSearchSessionsRequest,
  type OrchestrationScheduleCreateRequest,
  type OrchestrationScheduleCreateResult,
  type OrchestrationSendMode,
  type OrchestrationSendSessionRequest,
  type OrchestrationSendSessionResult,
  type OrchestrationSessionRole,
  type OrchestrationSessionState,
  type OrchestrationSessionSummary,
  type OrchestrationSessionUpdatedPayload,
  type OrchestrationSpawnSessionRequest,
  type OrchestrationSpawnSessionResult,
  type OrchestrationSubmitOutputRequest,
  type OrchestrationSubmitOutputResult,
  type OrchestrationTransferSessionRequest,
  type OrchestrationTransferSessionResult,
  type OrchestrationWaitSessionRequest,
  type OrchestrationWaitSessionResult,
  type OrchestrationUpdateBoardRequest,
  type OrchestrationUpdateBoardResult,
  type OrchestrationUpstreamTaskResult,
  type OrchestrationWorktreeChangedFile,
  type OrchestrationWorktreeDiffSummary,
  type OrchestrationWorktreeHandoffRequest,
  type OrchestrationWorktreeHandoffResult,
  type OrchestrationWorktreeSpec,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import {
  CLI_DRIVER_REGISTRY,
  resolveCliProfileKind,
  resolveCliRuntimeProviderForKind,
  resolveCliRuntimeProviderForProfile
} from '../ai/cli-runtime/driver-resolver'
import { markSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import { gitWorktreeManager, isGitWorktreeError } from '../ai/worktree'
import type { OrchestrationBudgetGuard } from './budget-guard'
import {
  redactOrchestrationText,
  redactOrchestrationValue,
  SessionOrchestrationError,
  sliceBoundedUtf16,
  systemOrchestrationClock,
  validateJsonSchema,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'
import type { HumanInboxService } from './human-inbox-service'
import { ORCHESTRATION_GUIDE_SUMMARY } from './orchestration-skill-doc'
import type {
  SessionOrchestrationStore,
  StoredOrchestrationSession
} from './session-orchestration-store'

export const DEFAULT_PI_EXECUTOR_PROFILE_ID = 'default-pi'

export interface SessionExecutorDescriptor extends OrchestrationExecutorCapability {}

export interface SessionDispatchRequest {
  sessionId: string
  taskId?: string | null
  /** Optional pre-allocated authoritative run ID shared across task, run, and worktree lease. */
  runId?: string | null
  runGroupId: string
  /** Explicit scheduler profile ID — NEVER inferred from model name. */
  executorProfileId: string
  /** Main-only Symbol authority options attached via `markSchedulerProfileAuthority`. */
  invokeOptions: IntelligenceInvokeOptions
  model?: string | null
  prompt: string
  mode: OrchestrationSendMode
  permissionCeiling: SessionPermissionLevel
  cwd?: string | null
  worktreeId?: string | null
  worktreePath?: string | null
  upstreamTasks?: OrchestrationUpstreamTaskResult[]
  outputSchema?: Record<string, unknown> | null
  freshContext?: boolean
  hopDepth: number
  /** Discriminates normal sends vs reactive wakeup / human answer continuations. */
  dispatchKind?: 'initial' | 'send' | 'task' | 'continuation_wakeup' | 'human_answer'
}

export interface SessionDispatchResult {
  accepted: boolean
  mode: OrchestrationSendMode
  runId?: string | null
  queueId?: string | null
}

export interface SessionWorktreeAcquisition {
  worktreeId: string
  worktreePath: string
  branch: string
}

export interface SessionScheduleRecord {
  scheduleId: string
  targetSessionId: string
  memo: string
  runAt: number | null
  cron: string | null
  nextRunAt: number | null
  createdAt: number
}

/**
 * Pluggable L3 execution boundary injected into `SessionBusService`.
 *
 * Keeps unit tests 100% hermetic while allowing PR 2C wiring to bind live
 * `PiAgentRuntimeHost` / `CliAgentRuntimeHost` / `AiCliOrchestrator` / `mcp-host` token hooks
 * without touching control-plane logic.
 */
export interface SessionExecutionAdapter {
  listExecutors: (environmentId?: string) => Promise<SessionExecutorDescriptor[]>
  dispatchSession: (request: SessionDispatchRequest) => Promise<SessionDispatchResult>
  cancelRun?: (runId: string, reason?: string) => Promise<boolean>
  /** Optional liveness check used by startup crash reconciliation. */
  isRunActive?: (runId: string) => boolean
  hasQueuedSessionInput?: (sessionId: string) => boolean | Promise<boolean>
  getLatestAssistantSummary?: (sessionId: string) => Promise<string | null>
  readSessionContent?: (sessionId: string, view: 'messages' | 'activity') => Promise<string>
  acquireWorktree?: (options: {
    sessionId: string
    runId?: string
    repoRoot: string
    baseRef?: string
    slug?: string
  }) => Promise<SessionWorktreeAcquisition>
  releaseWorktreeIfClean?: (worktreeId: string) => Promise<{ removed: boolean; dirty: boolean }>
  getWorktreeInfo?: (
    worktreeId: string
  ) => Promise<{ branch: string | null; path: string | null } | null>
  getWorktreeDiff?: (
    worktreeId: string,
    options?: { maxBytes?: number }
  ) => Promise<{
    worktreeId: string
    branch: string
    dirty: boolean
    changedFiles: OrchestrationWorktreeChangedFile[]
    patch: string
    truncated: boolean
    byteLength: number
  }>
  revokeSessionToken?: (sessionId: string) => Promise<void> | void
  createSchedule?: (
    request: OrchestrationScheduleCreateRequest
  ) => Promise<OrchestrationScheduleCreateResult>
}

export interface SessionBusHooks {
  onSessionUpdated?: (payload: OrchestrationSessionUpdatedPayload) => void
  onBoardUpdated?: (payload: OrchestrationBoardUpdatedPayload) => void
}

export interface SessionBusServiceOptions {
  store: SessionOrchestrationStore
  budgetGuard: OrchestrationBudgetGuard
  humanInbox: HumanInboxService
  adapter?: SessionExecutionAdapter
  isEnabled?: () => boolean
  getDefaultLeadExecutorProfileId?: () => string
  storeArtifact?: (input: {
    sessionId: string
    taskId?: string | null
    kind: 'diff' | 'report' | 'log' | 'json' | 'markdown' | 'text'
    title: string
    content: string
  }) => Promise<{ artifact: { id: string } }>
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
  hooks?: SessionBusHooks
}

const VALID_SEND_MODES: ReadonlySet<string> = new Set(['auto', 'queue', 'steer', 'restart'])
const MAX_IDEMPOTENCY_CACHE_ENTRIES = 1024

function runtimeProviderForCliProfile(profileId: string): AiRuntimeProviderId {
  if (profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID) return 'pi-core'
  return resolveCliRuntimeProviderForProfile(profileId)
}

function executorKindForProfile(profileId: string): string {
  if (profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID) return 'pi-core'
  const kind = resolveCliProfileKind(profileId)
  return kind ?? profileId
}

export function buildBuiltinExecutorDescriptors(
  environmentId = 'local'
): SessionExecutorDescriptor[] {
  const piDescriptor: SessionExecutorDescriptor = {
    profileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
    label: 'Tuff Pi (Built-in)',
    executorKind: 'pi-core',
    runtimeProvider: 'pi-core',
    available: true,
    models: [],
    supportsWorktree: true,
    supportsSteer: true,
    environmentId
  }

  const cliDescriptors: SessionExecutorDescriptor[] = Object.values(CLI_DRIVER_REGISTRY).map(
    (entry) => {
      const runtimeProvider: AiRuntimeProviderId = resolveCliRuntimeProviderForKind(entry.kind)
      return {
        profileId: entry.profileId,
        label: entry.displayName,
        executorKind: entry.kind,
        runtimeProvider,
        available: true,
        models: Object.values(entry.defaultModelByProtocol).filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        supportsWorktree: true,
        // Per Phase 1C (`claude-stream-client.ts` = false, `acp-client.ts` defaults false until
        // negotiated `_meta.steering.supported === true`), only `codex` app-server defaults true
        // among external CLIs; other CLIs stay false until live probing confirms steering.
        supportsSteer: entry.kind === 'codex',
        environmentId
      }
    }
  )

  return [piDescriptor, ...cliDescriptors]
}

/**
 * Fail-closed production sentinel adapter installed before `wireDefaultSessionOrchestrationRuntime`
 * completes (or after a wiring failure). Never pretends a dispatch or cancellation succeeded.
 */
export function createUnwiredSessionExecutionAdapter(
  reason = 'ORCHESTRATION_RUNTIME_NOT_READY: Session orchestration runtime has not finished wiring'
): SessionExecutionAdapter {
  return {
    async listExecutors(environmentId = 'local') {
      if (environmentId !== 'local') return []
      return buildBuiltinExecutorDescriptors(environmentId).map((descriptor) => ({
        ...descriptor,
        available: false,
        readinessStage: 'unavailable' as const,
        unavailableReason: reason
      }))
    },
    async dispatchSession() {
      throw new SessionOrchestrationError(SessionOrchestrationErrorCode.Disabled, reason)
    },
    async cancelRun() {
      return false
    }
  }
}

/**
 * Hermetic test-only fallback execution adapter wired to `CLI_DRIVER_REGISTRY` and `gitWorktreeManager`.
 * Production (`SessionOrchestrationModule({ autoWire: true })`) NEVER installs this adapter; it starts
 * fail-closed with {@link createUnwiredSessionExecutionAdapter} until live wiring binds.
 */
export function createDefaultSessionExecutionAdapter(
  store: SessionOrchestrationStore
): SessionExecutionAdapter {
  return {
    async listExecutors(environmentId = 'local') {
      return buildBuiltinExecutorDescriptors(environmentId)
    },
    async dispatchSession(request) {
      await store.appendConversationMessage(request.sessionId, {
        role: 'user',
        content: request.prompt,
        status: 'complete',
        meta: {
          orchestrationDispatchKind: request.dispatchKind ?? 'send',
          executorProfileId: request.executorProfileId,
          runGroupId: request.runGroupId,
          ...(request.taskId ? { taskId: request.taskId } : {})
        }
      })
      const runId = `run_${randomUUID()}`
      return {
        accepted: true,
        mode: request.mode,
        runId,
        queueId: request.mode === 'queue' ? `queue_${randomUUID()}` : null
      }
    },
    async cancelRun() {
      return true
    },
    async acquireWorktree(options) {
      try {
        const lease = await gitWorktreeManager.acquireWorktree({
          runId: options.runId ?? `orch_${randomUUID()}`,
          conversationId: options.sessionId,
          repoRoot: options.repoRoot,
          ...(options.baseRef ? { baseRef: options.baseRef } : {}),
          ...(options.slug ? { branchPrefix: `tuff/${options.slug}` } : {})
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef
        }
      } catch (error) {
        const message = isGitWorktreeError(error)
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error)
        throw new SessionOrchestrationError(SessionOrchestrationErrorCode.WorktreeError, message)
      }
    },
    async releaseWorktreeIfClean(worktreeId) {
      try {
        const status = await gitWorktreeManager.inspectWorktree(worktreeId)
        if (status.dirty) {
          return { removed: false, dirty: true }
        }
        const result = await gitWorktreeManager.releaseWorktree(worktreeId, { force: false })
        return { removed: result.removed, dirty: false }
      } catch (error) {
        if (isGitWorktreeError(error) && error.code === 'WORKTREE_DIRTY') {
          return { removed: false, dirty: true }
        }
        return { removed: false, dirty: false }
      }
    },
    async getWorktreeInfo(worktreeId) {
      const lease = gitWorktreeManager.getLease(worktreeId)
      if (!lease) return null
      return {
        branch: lease.branchName ?? lease.baseRef,
        path: lease.worktreePath
      }
    }
  }
}

/**
 * Enforces `AGENTS.md` scheduler-decides-executor invariant:
 * - Only explicit registered scheduler profile IDs (`default-pi` or `profile:cli:<kind>` or an
 *   explicitly declared descriptor in `availableExecutors`) are accepted.
 * - Never infers a third-party CLI from model names or provider strings.
 */
export function validateExplicitExecutorProfile(
  executorProfileId: unknown,
  availableExecutors?: readonly SessionExecutorDescriptor[]
): {
  profileId: string
  executorKind: string
  runtimeProvider: AiRuntimeProviderId
  descriptor: SessionExecutorDescriptor | null
} {
  if (typeof executorProfileId !== 'string' || !executorProfileId.trim()) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorProfileInvalid,
      'Explicit executorProfileId is required (e.g. default-pi or profile:cli:claude); executor is never inferred from model name'
    )
  }

  const normalized = executorProfileId.trim()
  const matchedDescriptor =
    availableExecutors?.find((entry) => entry.profileId === normalized) ?? null

  const isBuiltinPi = normalized === DEFAULT_PI_EXECUTOR_PROFILE_ID
  const cliKind = resolveCliProfileKind(normalized)

  if (!isBuiltinPi && !cliKind && !matchedDescriptor) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorProfileInvalid,
      `Unknown or unauthorized executorProfileId '${normalized}'. Must be '${DEFAULT_PI_EXECUTOR_PROFILE_ID}' or a registered 'profile:cli:<kind>' scheduler profile.`
    )
  }

  if (matchedDescriptor && !matchedDescriptor.available) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorUnavailable,
      matchedDescriptor.unavailableReason || `Executor '${normalized}' is currently unavailable`
    )
  }

  return {
    profileId: normalized,
    executorKind: matchedDescriptor?.executorKind ?? executorKindForProfile(normalized),
    runtimeProvider: matchedDescriptor?.runtimeProvider ?? runtimeProviderForCliProfile(normalized),
    descriptor: matchedDescriptor
  }
}

/**
 * Enforces strict monotonic permission ceiling (`read-only < review < workspace-write < full`).
 * Fail-closed with `PERMISSION_ESCALATION_FORBIDDEN` whenever `requested > callerCeiling`.
 */
export function assertMonotonicPermissionCeiling(
  requested: SessionPermissionLevel,
  callerCeiling: SessionPermissionLevel,
  contextLabel = 'target'
): void {
  if (comparePermissionLevel(requested, callerCeiling) > 0) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.PermissionEscalationForbidden,
      `Permission escalation forbidden: ${contextLabel} permission '${requested}' exceeds caller ceiling '${callerCeiling}'`,
      { requested, callerCeiling }
    )
  }
}

function isValidCronField(expression: string, min: number, max: number): boolean {
  const parts = expression.split(',')
  if (parts.length === 0) return false
  return parts.every((part) => {
    const trimmed = part.trim()
    if (!trimmed) return false
    const segments = trimmed.split('/')
    if (segments.length > 2) return false
    const [rangeExpression, stepExpression] = segments
    if (stepExpression !== undefined) {
      if (!/^\d+$/.test(stepExpression)) return false
      const step = Number.parseInt(stepExpression, 10)
      if (step <= 0) return false
    }
    if (rangeExpression === '*') return true
    const rangeMatch = /^(\d+)(?:-(\d+))?$/.exec(rangeExpression || '')
    if (!rangeMatch) return false
    const start = Number.parseInt(rangeMatch[1]!, 10)
    const end = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : start
    return start >= min && end <= max && start <= end
  })
}

function matchesCronField(value: number, expression: string, min: number, max: number): boolean {
  return expression.split(',').some((part) => {
    const trimmed = part.trim()
    if (!trimmed) return false
    const [rangeExpression, stepExpression] = trimmed.split('/')
    const step = stepExpression ? Number.parseInt(stepExpression, 10) : 1
    if (!Number.isFinite(step) || step <= 0) return false
    let start = min
    let end = max
    if (rangeExpression !== '*') {
      const [startExpr, endExpr] = rangeExpression!.split('-')
      start = Number.parseInt(startExpr!, 10)
      end = endExpr ? Number.parseInt(endExpr, 10) : start
    }
    return value >= start && value <= end && (value - start) % step === 0
  })
}

function validateAndComputeNextCronRun(cron: string, fromMs: number): number | null {
  const fields = cron.trim().split(/\s+/)
  if (
    fields.length !== 5 ||
    !isValidCronField(fields[0]!, 0, 59) ||
    !isValidCronField(fields[1]!, 0, 23) ||
    !isValidCronField(fields[2]!, 1, 31) ||
    !isValidCronField(fields[3]!, 1, 12) ||
    !isValidCronField(fields[4]!, 0, 7)
  ) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Invalid 5-field cron expression '${cron}'`
    )
  }

  // Search up to 366 days ahead in 1-minute increments (bounded loop).
  const startMinute = Math.floor(fromMs / 60_000) * 60_000 + 60_000
  const maxSteps = 366 * 24 * 60
  for (let step = 0; step < maxSteps; step += 1) {
    const candidateMs = startMinute + step * 60_000
    const date = new Date(candidateMs)
    const dow = date.getUTCDay()
    if (
      matchesCronField(date.getUTCMinutes(), fields[0]!, 0, 59) &&
      matchesCronField(date.getUTCHours(), fields[1]!, 0, 23) &&
      matchesCronField(date.getUTCDate(), fields[2]!, 1, 31) &&
      matchesCronField(date.getUTCMonth() + 1, fields[3]!, 1, 12) &&
      (matchesCronField(dow, fields[4]!, 0, 7) ||
        (dow === 0 && matchesCronField(7, fields[4]!, 0, 7)))
    ) {
      return candidateMs
    }
  }
  return null
}

function parseWorktreeSpec(spec: OrchestrationWorktreeSpec | undefined): {
  enabled: boolean
  baseRef?: string
  slug?: string
} {
  if (!spec) return { enabled: false }
  if (spec === true) return { enabled: true }
  return {
    enabled: true,
    ...(typeof spec.baseRef === 'string' && spec.baseRef.trim()
      ? { baseRef: spec.baseRef.trim() }
      : {}),
    ...(typeof spec.slug === 'string' && spec.slug.trim() ? { slug: spec.slug.trim() } : {})
  }
}

function rememberBounded<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > MAX_IDEMPOTENCY_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

interface PendingOutputExpectation {
  schema: Record<string, unknown>
  taskId: string | null
  submittedOutput: unknown | null
  accepted: boolean
}

function reverseSessionContent(content: string, view: 'messages' | 'activity'): string {
  if (view === 'activity') {
    try {
      const parsed = JSON.parse(content) as { tasks?: unknown[]; inbox?: unknown[] }
      if (Array.isArray(parsed.tasks)) parsed.tasks.reverse()
      if (Array.isArray(parsed.inbox)) parsed.inbox.reverse()
      return JSON.stringify(parsed, null, 2)
    } catch {
      return content
    }
  }
  const entries = content.match(/(?:^|\n\n)(\[#\d+ [^\]]+\] [\s\S]*?)(?=\n\n\[#\d+ [^\]]+\] |$)/g)
  if (!entries) return content
  return entries
    .map((entry) => entry.replace(/^\n\n/, ''))
    .reverse()
    .join('\n\n')
}

/**
 * L2 Session Control Plane peer & lifecycle bus.
 *
 * Implements:
 * - `getCapabilities`, `spawnSession`, `listSessions`, `readSession`,
 *   `sendSession` (`auto|queue|steer|restart` + `outputSchema`), `submitOutput`,
 *   `transferSession` (`fork|merge_back`), `worktreeHandoff`, `scheduleCreate`,
 *   `listBoard`, `updateBoard`.
 * - Strict `AGENTS.md` scheduler-decides-executor enforcement with `markSchedulerProfileAuthority`.
 * - Strict monotonic permission ceiling (`target <= caller`, else `PERMISSION_ESCALATION_FORBIDDEN`).
 */
export class SessionBusService {
  private readonly store: SessionOrchestrationStore
  private readonly budgetGuard: OrchestrationBudgetGuard
  private readonly humanInbox: HumanInboxService
  private adapter: SessionExecutionAdapter
  private isEnabledFn: () => boolean
  private readonly getDefaultLeadExecutorProfileIdFn: () => string
  private readonly storeArtifactFn?: SessionBusServiceOptions['storeArtifact']
  private readonly clock: OrchestrationClock
  private getSecrets: () => readonly string[]
  private hooks: SessionBusHooks

  private readonly spawnIdempotency = new Map<string, OrchestrationSpawnSessionResult>()
  private readonly sendIdempotency = new Map<string, OrchestrationSendSessionResult>()
  private readonly pendingOutputSchemas = new Map<string, PendingOutputExpectation>()
  private readonly worktreeMetaCache = new Map<
    string,
    { branch: string | null; path: string | null }
  >()
  private readonly sessionCwdCache = new Map<string, string>()
  private readonly handedOffSessions = new Map<
    string,
    { address?: string; mode?: string; handedOffAt: number }
  >()
  private readonly waiters = new Set<() => void>()
  private handoffRevision = 0

  private getSummaryRevision(): number {
    return this.store.getMutationRevision() + this.handoffRevision
  }

  constructor(options: SessionBusServiceOptions) {
    this.store = options.store
    this.budgetGuard = options.budgetGuard
    this.humanInbox = options.humanInbox
    this.adapter = options.adapter ?? createDefaultSessionExecutionAdapter(options.store)
    this.isEnabledFn = options.isEnabled ?? (() => true)
    this.getDefaultLeadExecutorProfileIdFn =
      options.getDefaultLeadExecutorProfileId ?? (() => DEFAULT_PI_EXECUTOR_PROFILE_ID)
    this.storeArtifactFn = options.storeArtifact
    this.clock = options.clock ?? systemOrchestrationClock
    this.getSecrets = options.getSecrets ?? (() => [])
    this.hooks = options.hooks ?? {}
  }

  setAdapter(adapter: SessionExecutionAdapter): void {
    this.adapter = adapter
  }

  getAdapter(): SessionExecutionAdapter {
    return this.adapter
  }

  setHooks(hooks: SessionBusHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.getSecrets = provider
  }

  setEnabledProvider(provider: () => boolean): void {
    this.isEnabledFn = provider
  }

  getSessionCwd(sessionId: string): string | null {
    return this.sessionCwdCache.get(sessionId) ?? null
  }

  getSubmittedOutputForSession(
    sessionId: string
  ): { accepted: boolean; output: unknown | null } | null {
    const entry = this.pendingOutputSchemas.get(sessionId)
    if (!entry) return null
    return { accepted: entry.accepted, output: entry.submittedOutput }
  }

  registerExpectedOutputSchema(
    sessionId: string,
    schema: Record<string, unknown>,
    taskId: string | null = null
  ): void {
    this.pendingOutputSchemas.set(sessionId, {
      schema,
      taskId,
      submittedOutput: null,
      accepted: false
    })
  }

  clearExpectedOutputSchema(sessionId: string): void {
    this.pendingOutputSchemas.delete(sessionId)
  }

  listSchedules(_targetSessionId?: string): SessionScheduleRecord[] {
    return []
  }

  private resolveCallerEnvironmentId(caller?: OrchestrationCallerContext): string | undefined {
    const envId = caller?.environmentId?.trim()
    return envId || undefined
  }

  private canAccessSession(
    session: Pick<StoredOrchestrationSession, 'permissionCeiling' | 'environmentId'>,
    caller: OrchestrationCallerContext
  ): boolean {
    if (comparePermissionLevel(session.permissionCeiling, caller.permissionCeiling) > 0) {
      return false
    }
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    if (callerEnv && session.environmentId !== callerEnv) {
      return false
    }
    return true
  }

  private assertSessionAccessible(
    session: Pick<StoredOrchestrationSession, 'permissionCeiling' | 'environmentId'>,
    caller: OrchestrationCallerContext,
    subject: string
  ): void {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    if (callerEnv && session.environmentId !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot access ${subject} in environment '${session.environmentId}'`
      )
    }
    assertMonotonicPermissionCeiling(session.permissionCeiling, caller.permissionCeiling, subject)
  }

  private emitSessionUpdated(
    session: OrchestrationSessionSummary,
    reason: OrchestrationSessionUpdatedPayload['reason']
  ): void {
    for (const wake of this.waiters) wake()
    try {
      this.hooks.onSessionUpdated?.({ session, reason })
    } catch {
      // Broadcast errors must not abort control-plane operations.
    }
  }

  private emitBoardUpdated(
    item: OrchestrationBoardUpdatedPayload['item'],
    reason: OrchestrationBoardUpdatedPayload['reason']
  ): void {
    try {
      this.hooks.onBoardUpdated?.({ item, reason })
    } catch {
      // Broadcast errors must not abort control-plane operations.
    }
  }

  async resolveExplicitExecutor(
    executorProfileId: unknown,
    environmentId = 'local'
  ): Promise<{
    profileId: string
    executorKind: string
    runtimeProvider: AiRuntimeProviderId
    descriptor: SessionExecutorDescriptor | null
  }> {
    const executors = await this.adapter.listExecutors(environmentId)
    return validateExplicitExecutorProfile(executorProfileId, executors)
  }

  private projectSessionSummary(
    record: StoredOrchestrationSession,
    pendingInboxCount: number,
    activeTask: { id: string; status: string } | null,
    latestTask: { id: string; status: string } | null,
    worktreeInfo: { branch: string | null; path: string | null } | null,
    summaryRevision: number
  ): OrchestrationSessionSummary {
    let projectedState: OrchestrationSessionState = record.state
    if (
      this.handedOffSessions.has(record.sessionId) &&
      projectedState !== 'failed' &&
      projectedState !== 'cancelled' &&
      projectedState !== 'completed'
    ) {
      projectedState = 'handed_off'
    } else if (
      (pendingInboxCount > 0 || activeTask?.status === 'waiting_human') &&
      projectedState !== 'failed' &&
      projectedState !== 'cancelled'
    ) {
      projectedState = 'waiting_human'
    } else if (activeTask?.status === 'dispatched' && projectedState === 'idle') {
      projectedState = 'working'
    } else if (projectedState === 'idle' && !activeTask && latestTask?.status === 'completed') {
      projectedState = 'completed'
    }

    return {
      sessionId: record.sessionId,
      title: record.title,
      projectId: record.projectId,
      role: record.role,
      parentSessionId: record.parentSessionId,
      rootRunGroupId: record.rootRunGroupId,
      executorProfileId: record.executorProfileId,
      executorKind: record.executorKind,
      runtimeProvider: runtimeProviderForCliProfile(record.executorProfileId),
      permissionCeiling: record.permissionCeiling,
      worktreeId: record.worktreeId,
      worktreeBranch: worktreeInfo?.branch ?? null,
      worktreePath: worktreeInfo?.path ?? null,
      environmentId: record.environmentId,
      state: projectedState,
      activeTaskId: activeTask?.id ?? null,
      activeRunId: record.activeRunId,
      pendingInboxCount,
      summaryRevision,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  async buildSessionSummary(
    record: StoredOrchestrationSession
  ): Promise<OrchestrationSessionSummary> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const revBefore = this.getSummaryRevision()
      const currentRecord = (await this.store.getSessionRecord(record.sessionId)) ?? record
      const [pendingInboxCount, activeTasks, latestChildTasks, worktreeInfo] = await Promise.all([
        this.store.countPendingInboxItems(currentRecord.sessionId),
        this.store.listTasks({
          childSessionId: currentRecord.sessionId,
          statuses: ['dispatched', 'waiting_human', 'ready', 'pending'],
          limit: 1
        }),
        currentRecord.state === 'idle'
          ? this.store.listTasks({
              childSessionId: currentRecord.sessionId,
              limit: 1
            })
          : Promise.resolve([]),
        this.resolveWorktreeMeta(currentRecord.worktreeId)
      ])
      const revAfter = this.getSummaryRevision()
      if (revBefore === revAfter || attempt === 2) {
        return this.projectSessionSummary(
          currentRecord,
          pendingInboxCount,
          activeTasks[0] ?? null,
          latestChildTasks[0] ?? null,
          worktreeInfo,
          revBefore
        )
      }
    }
    // Unreachable, satisfies strict return typing.
    return this.projectSessionSummary(record, 0, null, null, null, this.getSummaryRevision())
  }

  /**
   * Batch-projects session summaries in O(1) SQLite queries (1 session batch read + 1 grouped
   * inbox count + 1 `IN (...)` task lookup + deduplicated worktree metadata) inside a
   * revision-checked read so stale session records can never be stamped with a newer revision.
   */
  async buildSessionSummariesBatch(
    records: readonly StoredOrchestrationSession[]
  ): Promise<OrchestrationSessionSummary[]> {
    if (records.length === 0) return []
    const sessionIds = records.map((record) => record.sessionId)

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const revBefore = this.getSummaryRevision()
      const freshById = await this.store.getSessionRecordsByIds(sessionIds)
      const currentRecords = records.map((record) => freshById.get(record.sessionId) ?? record)
      const uniqueWorktreeIds = Array.from(
        new Set(
          currentRecords
            .map((record) => record.worktreeId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
        )
      )
      const [pendingCounts, tasksByChildSession, worktreeEntries] = await Promise.all([
        this.store.countPendingInboxItemsBySessions(sessionIds),
        this.store.listTasksByChildSessions(sessionIds),
        Promise.all(
          uniqueWorktreeIds.map(
            async (worktreeId) => [worktreeId, await this.resolveWorktreeMeta(worktreeId)] as const
          )
        )
      ])
      const revAfter = this.getSummaryRevision()
      if (revBefore === revAfter || attempt === 2) {
        const worktreeById = new Map(worktreeEntries)
        const activeStatuses = new Set(['dispatched', 'waiting_human', 'ready', 'pending'])

        return currentRecords.map((record) => {
          const childTasks = tasksByChildSession.get(record.sessionId) ?? []
          const activeTask = childTasks.find((task) => activeStatuses.has(task.status)) ?? null
          const latestTask = childTasks[0] ?? null
          return this.projectSessionSummary(
            record,
            pendingCounts.get(record.sessionId) ?? 0,
            activeTask,
            latestTask,
            record.worktreeId ? (worktreeById.get(record.worktreeId) ?? null) : null,
            revBefore
          )
        })
      }
    }
    return []
  }

  /**
   * Updates persisted session state/run metadata and emits `sessionUpdated` push broadcast so
   * 0 Hz push-only renderer surfaces stay synchronized across all task lifecycle transitions.
   */
  async updateSessionState(
    sessionId: string,
    patch: { state: OrchestrationSessionState; activeRunId?: string | null },
    reason: OrchestrationSessionUpdatedPayload['reason'] = 'state_changed'
  ): Promise<StoredOrchestrationSession | null> {
    if (patch.state === 'handed_off') {
      this.handedOffSessions.set(sessionId, { handedOffAt: this.clock.now() })
      this.handoffRevision += 1
    } else if (this.handedOffSessions.delete(sessionId)) {
      this.handoffRevision += 1
    }
    const updated = await this.store.updateSessionMetadata(sessionId, patch)
    if (updated) {
      const summary = await this.buildSessionSummary(updated)
      const effectiveSummary =
        patch.state === 'completed' && summary.state === 'idle'
          ? { ...summary, state: 'completed' as const }
          : summary
      this.emitSessionUpdated(effectiveSummary, reason)
    }
    return updated
  }

  isSessionHandedOff(sessionId: string): boolean {
    return this.handedOffSessions.has(sessionId)
  }

  async markSessionHandedOff(
    sessionId: string,
    meta?: { address?: string; mode?: string }
  ): Promise<StoredOrchestrationSession | null> {
    this.handedOffSessions.set(sessionId, {
      ...(meta?.address ? { address: meta.address } : {}),
      ...(meta?.mode ? { mode: meta.mode } : {}),
      handedOffAt: this.clock.now()
    })
    this.handoffRevision += 1
    const existing = await this.store.getSessionRecord(sessionId)
    if (!existing) return null
    const updated = await this.store.updateSessionMetadata(sessionId, {
      state: 'handed_off',
      activeRunId: null
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }
    return updated
  }

  async clearSessionHandedOff(sessionId: string): Promise<void> {
    const existed = this.handedOffSessions.delete(sessionId)
    if (!existed) return
    this.handoffRevision += 1
    const existing = await this.store.getSessionRecord(sessionId)
    if (existing) {
      this.emitSessionUpdated(await this.buildSessionSummary(existing), 'state_changed')
    }
  }

  private async resolveWorktreeMeta(
    worktreeId: string | null
  ): Promise<{ branch: string | null; path: string | null } | null> {
    if (!worktreeId) return null
    const cached = this.worktreeMetaCache.get(worktreeId)
    if (cached) return cached
    if (this.adapter.getWorktreeInfo) {
      const info = await this.adapter.getWorktreeInfo(worktreeId)
      if (info) {
        this.worktreeMetaCache.set(worktreeId, info)
        return info
      }
    }
    return null
  }

  // ===========================================================================
  // Control Plane Actions
  // ===========================================================================

  async getCapabilities(
    caller: OrchestrationCallerContext,
    request?: OrchestrationGetCapabilitiesRequest
  ): Promise<OrchestrationCapabilitiesSnapshot> {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request?.environmentId?.trim()
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot query capabilities for environment '${requestedEnv}'`
      )
    }
    const environmentId = callerEnv || requestedEnv || 'local'
    const executors = await this.adapter.listExecutors(environmentId)
    return {
      protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      guideResourceUri: ORCHESTRATION_GUIDE_RESOURCE_URI,
      guideSummary: ORCHESTRATION_GUIDE_SUMMARY,
      enabled: this.isEnabledFn(),
      environmentId,
      defaultLeadExecutorProfileId: this.getDefaultLeadExecutorProfileIdFn(),
      callerPermissionCeiling: caller.permissionCeiling,
      budgetPolicy: this.budgetGuard.getPolicy(caller.runGroupId),
      executors,
      generatedAt: this.clock.now()
    }
  }

  async spawnSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationSpawnSessionRequest
  ): Promise<OrchestrationSpawnSessionResult> {
    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.spawnIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) {
        return { ...cached, deduplicated: true }
      }
    }

    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request.environmentId?.trim()
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot spawn a session in environment '${requestedEnv}'`
      )
    }
    const environmentId = requestedEnv || callerEnv || 'local'
    const resolved = await this.resolveExplicitExecutor(request.executorProfileId, environmentId)

    if (request.permissionMode !== undefined) {
      if (!isSessionPermissionLevel(request.permissionMode)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Invalid permissionMode '${String(request.permissionMode)}'`
        )
      }
      assertMonotonicPermissionCeiling(
        request.permissionMode,
        caller.permissionCeiling,
        'spawned session'
      )
    }
    const effectiveCeiling = clampPermissionCeiling(
      request.permissionMode,
      caller.permissionCeiling
    )

    const parentSessionId =
      caller.kind === 'session'
        ? (caller.sessionId ?? null)
        : (request.parentSessionId ?? caller.sessionId ?? null)
    const runGroupId =
      request.rootRunGroupId?.trim() ||
      caller.runGroupId ||
      (parentSessionId
        ? (await this.store.getSessionRecord(parentSessionId))?.rootRunGroupId
        : null) ||
      `rg_${randomUUID()}`

    const nextHopDepth = caller.kind === 'session' ? caller.hopDepth + 1 : 0
    if (caller.kind === 'session') {
      const hopCheck = this.budgetGuard.checkHopDepth(runGroupId, nextHopDepth, {
        sessionId: caller.sessionId
      })
      if (!hopCheck.allowed) {
        if (caller.sessionId) {
          await this.humanInbox.createBudgetEscalation({
            sessionId: caller.sessionId,
            payload: {
              runGroupId,
              reason: 'hop_depth',
              currentCount: hopCheck.currentCount,
              limit: hopCheck.limit,
              summary: hopCheck.message ?? 'Delegation hop depth exceeded'
            }
          })
        }
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.HopDepthExceeded,
          hopCheck.message ?? 'Delegation hop depth exceeded',
          { runGroupId, currentCount: hopCheck.currentCount, limit: hopCheck.limit }
        )
      }
      if (parentSessionId) {
        const activeChildren = await this.store.countTasksByParentAndStatus(parentSessionId, [
          'dispatched'
        ])
        this.budgetGuard.assertConcurrentChildren(runGroupId, activeChildren)
      }
    }

    const sessionId = `sess_${randomUUID()}`
    const initialPrompt = request.initialPrompt?.trim()
    const preallocatedRunId = initialPrompt ? `orch_run_${randomUUID()}` : null
    let worktreeId: string | null = null
    let worktreePath: string | null = null
    let worktreeBranch: string | null = null

    const worktreeSpec = parseWorktreeSpec(request.worktree)
    if (worktreeSpec.enabled) {
      if (!this.adapter.acquireWorktree) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.WorktreeError,
          'Worktree acquisition is not supported by the active execution adapter'
        )
      }
      const repoRoot = request.cwd?.trim()
      if (!repoRoot) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.WorktreeError,
          'cwd (git repository root) is required when requesting a worktree'
        )
      }
      const acquired = await this.adapter.acquireWorktree({
        sessionId,
        ...(preallocatedRunId ? { runId: preallocatedRunId } : {}),
        repoRoot,
        baseRef: worktreeSpec.baseRef,
        slug: worktreeSpec.slug
      })
      worktreeId = acquired.worktreeId
      worktreePath = acquired.worktreePath
      worktreeBranch = acquired.branch
      this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })
    }

    const role: OrchestrationSessionRole =
      request.role ?? (caller.kind === 'session' ? 'worker' : 'peer')

    const stored = await this.store.ensureSessionRecord({
      sessionId,
      title: request.title?.trim() || 'Orchestrated Session',
      projectId: request.projectId ?? null,
      role,
      parentSessionId,
      rootRunGroupId: runGroupId,
      executorProfileId: resolved.profileId,
      executorKind: resolved.executorKind,
      model: request.model?.trim() || null,
      permissionCeiling: effectiveCeiling,
      worktreeId,
      environmentId,
      state: 'idle'
    })

    const resolvedSessionCwd = worktreePath ?? request.cwd?.trim() ?? null
    if (resolvedSessionCwd) {
      this.sessionCwdCache.set(sessionId, resolvedSessionCwd)
    }

    let activeRunId: string | null = null
    if (initialPrompt) {
      const invokeOptions = markSchedulerProfileAuthority(
        {
          metadata: {
            profileId: resolved.profileId,
            sessionId,
            runGroupId
          }
        },
        resolved.profileId
      )
      const dispatch = await this.adapter.dispatchSession({
        sessionId,
        ...(preallocatedRunId ? { runId: preallocatedRunId } : {}),
        runGroupId,
        executorProfileId: resolved.profileId,
        invokeOptions,
        model: request.model?.trim() || null,
        prompt: initialPrompt,
        mode: 'auto',
        permissionCeiling: effectiveCeiling,
        cwd: worktreePath ?? request.cwd?.trim() ?? null,
        worktreeId,
        worktreePath,
        hopDepth: nextHopDepth,
        dispatchKind: 'initial'
      })
      activeRunId = dispatch.runId ?? null
      await this.store.updateSessionMetadata(sessionId, {
        state: dispatch.accepted ? 'working' : 'idle',
        activeRunId
      })
    }

    const freshRecord = (await this.store.getSessionRecord(sessionId)) ?? stored
    const summary = await this.buildSessionSummary(freshRecord)
    this.emitSessionUpdated(summary, 'created')

    const result: OrchestrationSpawnSessionResult = {
      sessionId,
      session: summary,
      worktreePath,
      worktreeBranch,
      deduplicated: false
    }

    if (clientRequestId) {
      rememberBounded(this.spawnIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }

    return result
  }

  /**
   * Internal helper used by `TaskDagEngine` to materialize an isolated child session
   * (clean context — zero raw parent history copied) and dispatch it with explicit
   * Main-only scheduler authority (`markSchedulerProfileAuthority`).
   */
  async dispatchTaskExecution(params: {
    taskId: string
    runGroupId: string
    parentSessionId: string
    existingChildSessionId?: string | null
    /** Optional pre-allocated authoritative run ID shared between worktree lease, task, and run. */
    runId?: string | null
    title: string
    objective: string
    prompt: string
    executorProfileId: string
    model?: string | null
    permissionCeiling: SessionPermissionLevel
    cwd?: string | null
    projectId?: string | null
    worktree?: OrchestrationWorktreeSpec
    environmentId?: string
    upstreamTasks?: OrchestrationUpstreamTaskResult[]
    outputSchema?: Record<string, unknown> | null
    hopDepth: number
    /** Re-checks that the caller's atomic task claim is still active before persisting/admitting. */
    assertClaimValid?: () => Promise<boolean>
  }): Promise<{
    childSessionId: string
    runId: string | null
    worktreeId: string | null
    worktreePath: string | null
    worktreeBranch: string | null
  }> {
    const environmentId = params.environmentId?.trim() || 'local'
    const resolved = await this.resolveExplicitExecutor(params.executorProfileId, environmentId)

    const effectiveRunId = params.runId?.trim() || `orch_run_${randomUUID()}`
    let childSessionId = params.existingChildSessionId?.trim() || ''
    let worktreeId: string | null = null
    let newlyAcquiredWorktreeId: string | null = null
    let worktreePath: string | null = null
    let worktreeBranch: string | null = null

    const releaseAcquiredWorktree = async (): Promise<void> => {
      if (!newlyAcquiredWorktreeId) return
      const targetId = newlyAcquiredWorktreeId
      newlyAcquiredWorktreeId = null
      this.worktreeMetaCache.delete(targetId)
      await this.adapter.releaseWorktreeIfClean?.(targetId).catch(() => undefined)
    }

    const existingSession = childSessionId
      ? await this.store.getSessionRecord(childSessionId)
      : null

    if (!existingSession) {
      if (!childSessionId) {
        childSessionId = `sess_${randomUUID()}`
      }
      const worktreeSpec = parseWorktreeSpec(params.worktree)
      if (worktreeSpec.enabled && this.adapter.acquireWorktree) {
        const repoRoot = params.cwd?.trim()
        if (!repoRoot) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeError,
            'cwd (git repository root) is required when delegating a task with worktree isolation'
          )
        }
        const acquired = await this.adapter.acquireWorktree({
          sessionId: childSessionId,
          runId: effectiveRunId,
          repoRoot,
          baseRef: worktreeSpec.baseRef,
          slug: worktreeSpec.slug ?? `task-${params.taskId.slice(-8)}`
        })
        worktreeId = acquired.worktreeId
        newlyAcquiredWorktreeId = acquired.worktreeId
        worktreePath = acquired.worktreePath
        worktreeBranch = acquired.branch
        this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })
      }

      // If the task claim was cancelled/superseded while worktree setup ran, clean up the
      // newly acquired worktree and abort BEFORE creating the worker record or admitting a turn.
      if (params.assertClaimValid && !(await params.assertClaimValid())) {
        await releaseAcquiredWorktree()
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Task '${params.taskId}' dispatch claim lost ownership before session creation`
        )
      }

      const created = await this.store.ensureSessionRecord({
        sessionId: childSessionId,
        title: params.title,
        projectId: params.projectId ?? null,
        role: 'worker',
        parentSessionId: params.parentSessionId,
        rootRunGroupId: params.runGroupId,
        executorProfileId: resolved.profileId,
        executorKind: resolved.executorKind,
        model: params.model ?? null,
        permissionCeiling: params.permissionCeiling,
        worktreeId,
        environmentId,
        state: 'idle'
      })
      this.emitSessionUpdated(await this.buildSessionSummary(created), 'created')
    } else {
      worktreeId = existingSession.worktreeId ?? null
      const meta = await this.resolveWorktreeMeta(worktreeId)
      worktreePath = meta?.path ?? null
      worktreeBranch = meta?.branch ?? null
    }

    if (params.assertClaimValid && !(await params.assertClaimValid())) {
      await releaseAcquiredWorktree()
      if (!existingSession && childSessionId) {
        await this.updateSessionState(childSessionId, {
          state: 'cancelled',
          activeRunId: null
        }).catch(() => undefined)
      }
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Task '${params.taskId}' dispatch claim lost ownership before workspace admission`
      )
    }

    if (params.outputSchema) {
      this.registerExpectedOutputSchema(childSessionId, params.outputSchema, params.taskId)
    }

    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: childSessionId,
          taskId: params.taskId,
          runGroupId: params.runGroupId
        }
      },
      resolved.profileId
    )

    const taskCwd = worktreePath ?? params.cwd ?? null
    if (taskCwd) {
      this.sessionCwdCache.set(childSessionId, taskCwd)
    }

    const dispatch = await this.adapter.dispatchSession({
      sessionId: childSessionId,
      taskId: params.taskId,
      runId: effectiveRunId,
      runGroupId: params.runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: params.model ?? null,
      prompt: params.prompt,
      mode: 'auto',
      permissionCeiling: params.permissionCeiling,
      cwd: taskCwd,
      worktreeId,
      worktreePath,
      upstreamTasks: params.upstreamTasks,
      outputSchema: params.outputSchema ?? null,
      hopDepth: params.hopDepth,
      dispatchKind: 'task'
    })

    const updated = await this.store.updateSessionMetadata(childSessionId, {
      state: 'working',
      activeRunId: dispatch.runId ?? null
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    return {
      childSessionId,
      runId: dispatch.runId ?? null,
      worktreeId,
      worktreePath,
      worktreeBranch
    }
  }

  /**
   * Internal helper used by `TaskDagEngine` to deliver a Reactive Wakeup / Invocation Continuation
   * or human answer to a session with Main-only scheduler authority.
   */
  async dispatchControlPlaneContinuation(params: {
    targetSessionId: string
    runGroupId: string
    prompt: string
    taskId?: string | null
    runId?: string | null
    upstreamTasks?: OrchestrationUpstreamTaskResult[]
    dispatchKind: 'continuation_wakeup' | 'human_answer'
  }): Promise<SessionDispatchResult> {
    const target = await this.store.getSessionRecord(params.targetSessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${params.targetSessionId}' not found for continuation`
      )
    }

    const resolved = await this.resolveExplicitExecutor(
      target.executorProfileId,
      target.environmentId
    )
    const worktreeMeta = await this.resolveWorktreeMeta(target.worktreeId)
    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: target.sessionId,
          runGroupId: params.runGroupId,
          ...(params.taskId ? { taskId: params.taskId } : {})
        }
      },
      resolved.profileId
    )

    const mode: OrchestrationSendMode =
      target.state === 'working' && resolved.descriptor?.supportsSteer ? 'steer' : 'auto'

    const dispatch = await this.adapter.dispatchSession({
      sessionId: target.sessionId,
      taskId: params.taskId ?? null,
      ...(params.runId ? { runId: params.runId } : {}),
      runGroupId: params.runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: target.model,
      prompt: params.prompt,
      mode,
      permissionCeiling: target.permissionCeiling,
      cwd:
        worktreeMeta?.path ??
        this.sessionCwdCache.get(target.sessionId) ??
        (target.parentSessionId ? this.sessionCwdCache.get(target.parentSessionId) : undefined) ??
        null,
      worktreeId: target.worktreeId,
      worktreePath: worktreeMeta?.path ?? null,
      upstreamTasks: params.upstreamTasks,
      hopDepth: 0,
      dispatchKind: params.dispatchKind
    })

    const updated = await this.store.updateSessionMetadata(target.sessionId, {
      state: 'working',
      activeRunId: dispatch.runId ?? target.activeRunId
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    return dispatch
  }

  async listSessions(
    caller: OrchestrationCallerContext,
    request?: OrchestrationListSessionsRequest
  ): Promise<OrchestrationListSessionsResult> {
    const callerSession = caller.sessionId
      ? await this.store.getSessionRecord(caller.sessionId)
      : null
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request?.environmentId?.trim()
    // Environment isolation boundary: `allProjects: true` widens project scope ONLY and MUST NEVER
    // widen `environmentId`. Fail closed if a scoped caller asks for a foreign environment.
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      return { sessions: [], tasks: [], nextCursor: null }
    }
    const scopedRequest: OrchestrationListSessionsRequest = {
      ...(request ?? {}),
      ...(callerEnv ? { environmentId: callerEnv } : {})
    }
    if (request?.allProjects === true) {
      delete scopedRequest.projectId
    } else if (request?.projectId === undefined && caller.kind === 'session') {
      scopedRequest.projectId = callerSession?.projectId ?? null
    }
    const normalizedTitleNeedle = scopedRequest.titleContains?.trim().toLocaleLowerCase() || ''
    delete scopedRequest.titleContains
    const offset =
      typeof scopedRequest.cursor === 'string' && /^\d+$/.test(scopedRequest.cursor)
        ? Number(scopedRequest.cursor)
        : 0
    const secrets = this.getSecrets()
    const redactSessions = (
      sessions: OrchestrationSessionSummary[]
    ): OrchestrationSessionSummary[] =>
      sessions.map((session) => ({
        ...session,
        title: redactOrchestrationText(session.title, secrets).text,
        worktreeBranch: session.worktreeBranch
          ? redactOrchestrationText(session.worktreeBranch, secrets).text
          : null
      }))
    const canSee = (session: StoredOrchestrationSession): boolean =>
      this.canAccessSession(session, caller)
    // Filter `titleContains` in-memory AFTER redaction so probing raw secret substrings in
    // titles never acts as a secret oracle (and Unicode case-folding stays consistent).
    const matchesTitle = (session: StoredOrchestrationSession): boolean => {
      if (!normalizedTitleNeedle) return true
      return redactOrchestrationText(session.title, secrets)
        .text.toLocaleLowerCase()
        .includes(normalizedTitleNeedle)
    }

    const requestedLimit =
      typeof scopedRequest.limit === 'number' &&
      Number.isFinite(scopedRequest.limit) &&
      scopedRequest.limit > 0
        ? Math.min(500, Math.floor(scopedRequest.limit))
        : 100

    const hasSessionNarrowingFilter =
      scopedRequest.role !== undefined ||
      scopedRequest.includeSubagents === false ||
      Boolean(normalizedTitleNeedle) ||
      scopedRequest.status !== undefined ||
      Boolean(scopedRequest.rootRunGroupId) ||
      Boolean(scopedRequest.parentSessionId)

    const resolveTaskVisibleIds = async (
      fallbackVisibleRecords: readonly StoredOrchestrationSession[]
    ): Promise<Set<string>> => {
      if (!hasSessionNarrowingFilter) {
        return new Set(fallbackVisibleRecords.map((record) => record.sessionId))
      }
      // Task visibility depends strictly on project + environment + caller permission ceiling,
      // NOT on role/includeSubagents/titleContains/status display filters (otherwise listing with
      // `includeSubagents: false` or `role: 'lead'` would hide the lead's delegated worker tasks).
      const scopeRecords = await this.store.listSessionRecords({
        ...(scopedRequest.projectId !== undefined ? { projectId: scopedRequest.projectId } : {}),
        ...(scopedRequest.environmentId ? { environmentId: scopedRequest.environmentId } : {}),
        includeSubagents: true,
        status: undefined,
        unbounded: true
      })
      return new Set(scopeRecords.filter(canSee).map((record) => record.sessionId))
    }

    const fetchTasks = async (fallbackVisibleRecords: readonly StoredOrchestrationSession[]) => {
      const [tasks, taskVisibleIds] = await Promise.all([
        this.store.listTasks({
          ...(scopedRequest.rootRunGroupId ? { runGroupId: scopedRequest.rootRunGroupId } : {}),
          ...(scopedRequest.parentSessionId
            ? { parentSessionId: scopedRequest.parentSessionId }
            : {}),
          // Fetch full safe cap before scoping by visible session IDs so higher-privilege or
          // cross-project tasks cannot fill SQL `limit` and starve visible tasks.
          limit: 500
        }),
        resolveTaskVisibleIds(fallbackVisibleRecords)
      ])
      return tasks
        .filter(
          (task) =>
            taskVisibleIds.has(task.parentSessionId) &&
            (task.childSessionId === null || taskVisibleIds.has(task.childSessionId))
        )
        .slice(0, requestedLimit)
    }

    const requestedStatus = scopedRequest.status
    const needsProjectedStatusFilter =
      requestedStatus === 'working' ||
      requestedStatus === 'waiting_human' ||
      requestedStatus === 'completed' ||
      requestedStatus === 'handed_off'

    if (!needsProjectedStatusFilter) {
      const sessionRecords = await this.store.listSessionRecords({
        ...scopedRequest,
        limit: undefined,
        offset: undefined,
        unbounded: true
      })
      const visibleRecords = sessionRecords.filter(
        (record) => canSee(record) && matchesTitle(record)
      )
      const [tasks, allSessions] = await Promise.all([
        fetchTasks(visibleRecords),
        this.buildSessionSummariesBatch(visibleRecords)
      ])
      const filteredSessions = requestedStatus
        ? allSessions.filter((session) => session.state === requestedStatus)
        : allSessions
      const page = filteredSessions.slice(offset, offset + requestedLimit)
      const hasMore = offset + page.length < filteredSessions.length
      return {
        sessions: redactSessions(page),
        tasks,
        nextCursor: hasMore ? String(offset + page.length) : null
      }
    }

    // Projected states (`working` from active task, `waiting_human` from pending inbox,
    // `completed` from terminal child task on an idle workspace, `handed_off` from live
    // handoff state) cannot be pre-filtered in SQL. Capture a single consistent SQLite snapshot,
    // filter by ceiling/environment/redacted title, batch-project chunks until `offset + limit + 1`
    // matches are collected, and emit `nextCursor` consistently with the non-projected branch.
    const snapshot = await this.store.listSessionRecords({
      ...scopedRequest,
      status: undefined,
      unbounded: true
    })
    const visibleSnapshot = snapshot.filter((record) => canSee(record) && matchesTitle(record))
    const targetMatchCount = offset + requestedLimit + 1
    const scanProjectedSessions = async (): Promise<OrchestrationSessionSummary[]> => {
      const matched: OrchestrationSessionSummary[] = []
      const chunkSize = 50
      for (
        let i = 0;
        i < visibleSnapshot.length && matched.length < targetMatchCount;
        i += chunkSize
      ) {
        const chunk = visibleSnapshot.slice(i, i + chunkSize)
        const summaries = await this.buildSessionSummariesBatch(chunk)
        for (const summary of summaries) {
          if (summary.state === requestedStatus) {
            matched.push(summary)
            if (matched.length >= targetMatchCount) break
          }
        }
      }
      return matched
    }

    const [matchedSessions, tasks] = await Promise.all([
      scanProjectedSessions(),
      fetchTasks(visibleSnapshot)
    ])
    const page = matchedSessions.slice(offset, offset + requestedLimit)
    const hasMore = matchedSessions.length > offset + page.length
    return {
      sessions: redactSessions(page),
      tasks,
      nextCursor: hasMore ? String(offset + page.length) : null
    }
  }

  async listProjects(
    caller?: OrchestrationCallerContext
  ): Promise<OrchestrationListProjectsResult> {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const secrets = this.getSecrets()
    const [rawProjects, sessionRecords] = await Promise.all([
      this.store.listProjects(),
      this.store.listSessionRecords({
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents: true,
        unbounded: true
      })
    ])
    const visibleRecords = caller
      ? sessionRecords.filter((record) => this.canAccessSession(record, caller))
      : sessionRecords
    const summaries = await this.buildSessionSummariesBatch(visibleRecords)
    const activeCountByProjectId = new Map<string, number>()
    const visibleProjectIds = new Set<string>()
    for (const summary of summaries) {
      if (!summary.projectId) continue
      visibleProjectIds.add(summary.projectId)
      if (summary.state === 'working' || summary.state === 'waiting_human') {
        activeCountByProjectId.set(
          summary.projectId,
          (activeCountByProjectId.get(summary.projectId) ?? 0) + 1
        )
      }
    }
    // Non-local environments only see projects that have visible sessions in that environment so
    // remote tokens never enumerate unrelated local host project paths.
    const scopedProjects =
      callerEnv && callerEnv !== 'local'
        ? rawProjects.filter((project) => visibleProjectIds.has(project.id))
        : rawProjects
    return {
      projects: scopedProjects.map((project) => ({
        id: project.id,
        name: redactOrchestrationText(project.name, secrets).text,
        rootPath: redactOrchestrationText(project.rootPath, secrets).text,
        activeSessionCount: activeCountByProjectId.get(project.id) ?? 0
      }))
    }
  }

  async searchSessions(
    caller: OrchestrationCallerContext,
    request: OrchestrationSearchSessionsRequest
  ): Promise<OrchestrationSearchSessionsResult> {
    const callerSession = caller.sessionId
      ? await this.store.getSessionRecord(caller.sessionId)
      : null
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const projectId =
      request.allProjects === true
        ? undefined
        : request.projectId !== undefined
          ? request.projectId
          : caller.kind === 'session'
            ? (callerSession?.projectId ?? null)
            : undefined
    const includeSubagents = request.includeSubagents === true
    const targetLimit = Math.min(50, Math.max(1, Math.floor(request.limit ?? 50)))
    const canSee = (record: StoredOrchestrationSession): boolean =>
      this.canAccessSession(record, caller)
    const [rawRecords, rawBranchCandidates, allProjects] = await Promise.all([
      this.store.searchSessionRecords(request.query, {
        projectId,
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents,
        limit: targetLimit
      }),
      this.store.listSessionRecords({
        projectId,
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents,
        limit: 500,
        statuses: ['idle', 'running', 'pending_approval', 'working', 'waiting_human']
      }),
      this.store.listProjects()
    ])
    const records = rawRecords.filter(canSee)
    const branchCandidates = rawBranchCandidates.filter(canSee)
    const candidateById = new Map<string, StoredOrchestrationSession>()
    for (const record of records) candidateById.set(record.sessionId, record)
    for (const record of branchCandidates) {
      if (!candidateById.has(record.sessionId)) {
        candidateById.set(record.sessionId, record)
      }
    }
    const summaries = await this.buildSessionSummariesBatch(Array.from(candidateById.values()))
    const secrets = this.getSecrets()
    const redactedProjectNameById = new Map<string, string>()
    for (const project of allProjects) {
      redactedProjectNameById.set(project.id, redactOrchestrationText(project.name, secrets).text)
    }
    const normalizedQuery = request.query.trim().toLocaleLowerCase()
    const entries = summaries.map((session) => {
      const titleResult = redactOrchestrationText(session.title, secrets)
      const branchResult = session.worktreeBranch
        ? redactOrchestrationText(session.worktreeBranch, secrets)
        : null
      const record = candidateById.get(session.sessionId)
      const redactedProjectName = record?.projectName
        ? redactOrchestrationText(record.projectName, secrets).text
        : session.projectId
          ? (redactedProjectNameById.get(session.projectId) ?? null)
          : null
      const redactedTitle = titleResult.text
      const redactedBranch = branchResult ? branchResult.text : null
      const titleMatches = redactedTitle.toLocaleLowerCase().includes(normalizedQuery)
      const branchMatches = redactedBranch?.toLocaleLowerCase().includes(normalizedQuery) ?? false
      const projectMatches =
        redactedProjectName?.toLocaleLowerCase().includes(normalizedQuery) ?? false
      return {
        matched: titleMatches || branchMatches || projectMatches,
        session: {
          ...session,
          title: redactedTitle,
          worktreeBranch: redactedBranch
        }
      }
    })

    // Scan remaining non-metadata candidates in small bounded chunks (and bound per-session reads
    // to the 200 most recent messages) with early exit once `targetLimit` total matches are found.
    const matchedIds = new Set(
      entries.filter((entry) => entry.matched).map((entry) => entry.session.sessionId)
    )
    if (matchedIds.size < targetLimit) {
      const pendingMessageCandidates = entries.filter((entry) => !entry.matched)
      const batchSize = 16
      for (
        let i = 0;
        i < pendingMessageCandidates.length && matchedIds.size < targetLimit;
        i += batchSize
      ) {
        const batch = pendingMessageCandidates.slice(i, i + batchSize)
        const batchResults = await Promise.all(
          batch.map(async (entry) => {
            const messages = await this.store.listConversationMessages(entry.session.sessionId, {
              limitRecent: 200
            })
            return {
              sessionId: entry.session.sessionId,
              matched: messages.some((message) =>
                redactOrchestrationText(message.content, secrets)
                  .text.toLocaleLowerCase()
                  .includes(normalizedQuery)
              )
            }
          })
        )
        for (const result of batchResults) {
          if (result.matched) {
            matchedIds.add(result.sessionId)
            if (matchedIds.size >= targetLimit) break
          }
        }
      }
    }

    const sessionsWithMessages = entries
      .filter((entry) => matchedIds.has(entry.session.sessionId))
      .slice(0, targetLimit)
      .map((entry) => entry.session)
    return { sessions: sessionsWithMessages }
  }

  async readSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationReadSessionRequest
  ): Promise<OrchestrationReadSessionResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' read`)

    const view: 'messages' | 'activity' = request.view === 'activity' ? 'activity' : 'messages'
    let rawContent: string

    if (this.adapter.readSessionContent) {
      rawContent = await this.adapter.readSessionContent(sessionId, view)
      if (request.newestFirst) rawContent = reverseSessionContent(rawContent, view)
    } else if (view === 'messages') {
      let messages = await this.store.listConversationMessages(sessionId)
      if (request.newestFirst) messages = messages.reverse()
      rawContent = messages.map((msg) => `[#${msg.seq} ${msg.role}] ${msg.content}`).join('\n\n')
    } else {
      const [tasks, inbox] = await Promise.all([
        this.store.listTasks({ childSessionId: sessionId, limit: 100 }),
        this.store.listInboxItems({ sessionId, limit: 100 })
      ])
      if (request.newestFirst) {
        tasks.reverse()
        inbox.items.reverse()
      }
      rawContent = JSON.stringify(
        {
          sessionId,
          state: session.state,
          tasks: tasks.map((t) => ({
            id: t.id,
            status: t.status,
            summary: t.summary,
            artifactIds: t.artifactIds
          })),
          inbox: inbox.items.map((item) => ({
            id: item.id,
            kind: item.kind,
            status: item.status
          }))
        },
        null,
        2
      )
    }

    const redacted = redactOrchestrationText(rawContent, this.getSecrets()).text
    const requestedMaxChars =
      typeof request.maxChars === 'number' &&
      Number.isFinite(request.maxChars) &&
      request.maxChars > 0
        ? Math.floor(request.maxChars)
        : ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    const boundedMaxChars = Math.min(
      requestedMaxChars,
      ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    )
    const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
    const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff
    const alignEndBoundary = (pos: number): number => {
      const clamped = Math.max(0, Math.min(redacted.length, Math.floor(pos)))
      if (
        clamped > 0 &&
        clamped < redacted.length &&
        isLowSurrogate(redacted.charCodeAt(clamped)) &&
        isHighSurrogate(redacted.charCodeAt(clamped - 1))
      ) {
        return clamped - 1
      }
      return clamped
    }
    const alignStartBoundary = (pos: number, maxEnd: number): number => {
      const clamped = Math.max(0, Math.min(maxEnd, Math.floor(pos)))
      if (
        clamped > 0 &&
        clamped < maxEnd &&
        isLowSurrogate(redacted.charCodeAt(clamped)) &&
        isHighSurrogate(redacted.charCodeAt(clamped - 1))
      ) {
        return clamped + 1 < maxEnd ? clamped + 1 : clamped - 1
      }
      return clamped
    }

    const rawCursor = typeof request.cursor === 'string' ? request.cursor.trim() : ''
    const beforeCursorMatch = /^before:(\d+)$/.exec(rawCursor)
    const windowCursorMatch = /^window:(\d+):(\d+)$/.exec(rawCursor)
    const isBackwardMode =
      Boolean(beforeCursorMatch) ||
      (!rawCursor && request.beforePosition !== undefined && request.afterPosition === undefined)
    const isBoundedWindowMode =
      Boolean(windowCursorMatch) ||
      (!beforeCursorMatch &&
        request.beforePosition !== undefined &&
        (request.afterPosition !== undefined || rawCursor.length > 0))

    if (isBackwardMode) {
      const rawEnd = beforeCursorMatch
        ? Number.parseInt(beforeCursorMatch[1]!, 10)
        : request.beforePosition!
      const end = alignEndBoundary(rawEnd)
      let start = alignStartBoundary(Math.max(0, end - boundedMaxChars), end)
      while (start < end) {
        const candidate = redacted.slice(start, end)
        if (
          Buffer.byteLength(candidate, 'utf8') <= ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
        ) {
          break
        }
        const code = redacted.charCodeAt(start)
        start += isHighSurrogate(code) && start + 1 < end ? 2 : 1
      }
      return {
        sessionId,
        view,
        content: redacted.slice(start, end),
        nextCursor: start > 0 ? `before:${start}` : null,
        truncated: start > 0 || end < redacted.length,
        totalChars: redacted.length
      }
    }

    if (isBoundedWindowMode) {
      const rawWinEnd = windowCursorMatch
        ? Number.parseInt(windowCursorMatch[2]!, 10)
        : request.beforePosition!
      const rawWinStart = windowCursorMatch
        ? Number.parseInt(windowCursorMatch[1]!, 10)
        : rawCursor
          ? Number.parseInt(rawCursor, 10)
          : request.afterPosition!
      const winEnd = alignEndBoundary(rawWinEnd)
      const winStart = alignStartBoundary(Number.isFinite(rawWinStart) ? rawWinStart : 0, winEnd)
      const windowSlice = redacted.slice(winStart, winEnd)
      const bounded = sliceBoundedUtf16(
        windowSlice,
        0,
        boundedMaxChars,
        ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
      )
      return {
        sessionId,
        view,
        content: bounded.content,
        nextCursor:
          bounded.nextOffset !== null ? `window:${winStart + bounded.nextOffset}:${winEnd}` : null,
        truncated: winStart > 0 || winEnd < redacted.length || bounded.truncated,
        totalChars: redacted.length
      }
    }

    const parsedCursor = rawCursor ? Number.parseInt(rawCursor, 10) : (request.afterPosition ?? 0)
    const slice = sliceBoundedUtf16(
      redacted,
      Number.isFinite(parsedCursor) ? parsedCursor : 0,
      boundedMaxChars,
      ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    )

    return {
      sessionId,
      view,
      content: slice.content,
      nextCursor: slice.nextOffset !== null ? String(slice.nextOffset) : null,
      truncated: slice.truncated,
      totalChars: slice.totalChars
    }
  }

  async waitSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationWaitSessionRequest,
    signal?: AbortSignal
  ): Promise<OrchestrationWaitSessionResult> {
    const sessionId = request.sessionId.trim()
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' wait`)
    const explicitRunId = request.runId?.trim() || null
    let observedRunId: string | null = explicitRunId ?? session.activeRunId
    const timeoutMs = Math.min(30000, Math.max(0, Math.floor(request.timeoutMs ?? 30000)))
    const startedAt = this.clock.now()
    const isQueued = async (): Promise<boolean> => {
      if (await this.adapter.hasQueuedSessionInput?.(sessionId)) return true
      const tasks = await this.store.listTasks({
        childSessionId: sessionId,
        statuses: ['pending', 'ready', 'dispatched'],
        limit: 1
      })
      return tasks.length > 0
    }
    const isProjectedWaitingHuman = async (
      latest: StoredOrchestrationSession | null
    ): Promise<boolean> => {
      if (!latest) return false
      if (latest.state === 'waiting_human') return true
      const summary = await this.buildSessionSummary(latest)
      return summary.state === 'waiting_human'
    }
    const hasWork = async (): Promise<boolean> => {
      if (request.untilOutput && this.getSubmittedOutputForSession(sessionId)?.accepted)
        return false
      const latest = await this.store.getSessionRecord(sessionId)
      if (!explicitRunId && latest?.activeRunId) {
        observedRunId = latest.activeRunId
      }
      if (await isProjectedWaitingHuman(latest)) return false
      const liveRunId = explicitRunId ?? latest?.activeRunId ?? null
      if (liveRunId && this.adapter.isRunActive?.(liveRunId)) return true
      if (await isQueued()) return true
      if (explicitRunId) {
        return Boolean(latest?.state === 'working' && latest.activeRunId === explicitRunId)
      }
      return Boolean(latest?.state === 'working')
    }
    if (signal?.aborted) {
      throw new DOMException('The wait was aborted', 'AbortError')
    }
    let active = await hasWork()
    while (active && this.clock.now() - startedAt < timeoutMs) {
      if (signal?.aborted) throw new DOMException('The wait was aborted', 'AbortError')
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let abort: () => void
        const wake = () => {
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(wake)
          signal?.removeEventListener('abort', abort)
          resolve()
        }
        abort = () => {
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(wake)
          reject(new DOMException('The wait was aborted', 'AbortError'))
        }
        this.waiters.add(wake)
        signal?.addEventListener('abort', abort, { once: true })
        timer = setTimeout(
          wake,
          Math.min(250, Math.max(1, timeoutMs - (this.clock.now() - startedAt)))
        )
      })
      active = await hasWork()
    }
    const latest = (await this.store.getSessionRecord(sessionId)) ?? session
    const latestSummary = await this.buildSessionSummary(latest)
    const effectiveState = latestSummary.state
    const waitingHuman = effectiveState === 'waiting_human'
    const output = this.getSubmittedOutputForSession(sessionId)
    const settled = !waitingHuman && (!active || Boolean(request.untilOutput && output?.accepted))
    const reportedRunId = explicitRunId ?? latest.activeRunId ?? observedRunId
    const summaryRaw =
      (await this.adapter.getLatestAssistantSummary?.(sessionId)) ??
      (await this.store.listConversationMessages(sessionId))
        .filter((message) => message.role === 'assistant')
        .at(-1)?.content ??
      null
    const latestAssistantSummary = summaryRaw
      ? sliceBoundedUtf16(
          redactOrchestrationText(summaryRaw, this.getSecrets()).text,
          0,
          4000,
          4000
        ).content
      : null
    const structuredOutput = output?.accepted
      ? redactOrchestrationValue(output.output, this.getSecrets()).value
      : null
    return {
      settled,
      state: effectiveState,
      runId: reportedRunId,
      latestAssistantSummary,
      structuredOutput,
      next: waitingHuman
        ? 'Waiting for human or parent guidance. Resume after answering the pending inbox item.'
        : settled
          ? null
          : `Timed out after ${timeoutMs}ms. Call tuff_session_wait again with runId '${reportedRunId ?? ''}'.`
    }
  }

  async configureSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationConfigureSessionRequest
  ): Promise<OrchestrationConfigureSessionResult> {
    const sessionId = request.sessionId?.trim() || caller.sessionId
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required'
      )
    }
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' configure`)
    const hasUpdates =
      request.executorProfileId !== undefined ||
      request.model !== undefined ||
      request.reasoningEffort !== undefined
    if (!hasUpdates) {
      const summary = await this.buildSessionSummary(session)
      return {
        session: summary,
        executorProfileId: session.executorProfileId,
        model: session.model,
        reasoningEffort: session.reasoningEffort,
        permissionCeiling: session.permissionCeiling
      }
    }
    const executorProfileId = request.executorProfileId?.trim() || session.executorProfileId
    const resolved = await this.resolveExplicitExecutor(executorProfileId, session.environmentId)
    const updated = await this.store.updateSessionMetadata(sessionId, {
      executorProfileId: resolved.profileId,
      executorKind: executorKindForProfile(resolved.profileId),
      ...(request.model !== undefined ? { model: request.model } : {}),
      ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {})
    })
    if (!updated) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    const summary = await this.buildSessionSummary(updated)
    this.emitSessionUpdated(summary, 'updated')
    return {
      session: summary,
      executorProfileId: updated.executorProfileId,
      model: updated.model,
      reasoningEffort: updated.reasoningEffort,
      permissionCeiling: updated.permissionCeiling
    }
  }

  async sendSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationSendSessionRequest
  ): Promise<OrchestrationSendSessionResult> {
    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.sendIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) {
        return { ...cached, deduplicated: true }
      }
    }

    const sessionId = request.sessionId?.trim()
    const message = typeof request.message === 'string' ? request.message.trim() : ''
    if (!sessionId || !message) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId and non-empty message are required'
      )
    }

    const requestedMode =
      request.freshContext === true && request.mode === 'steer' ? 'auto' : (request.mode ?? 'auto')
    if (!VALID_SEND_MODES.has(requestedMode)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Invalid send mode '${String(requestedMode)}'`
      )
    }

    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${sessionId}' not found`
      )
    }

    // Strict environment isolation + monotonic permission ceiling.
    this.assertSessionAccessible(target, caller, `target session '${sessionId}'`)

    const runGroupId = target.rootRunGroupId ?? caller.runGroupId ?? `rg_${target.sessionId}`

    if (caller.kind === 'human') {
      this.budgetGuard.recordHumanInput(runGroupId)
    } else if (
      caller.kind === 'session' &&
      caller.sessionId &&
      caller.sessionId !== target.sessionId
    ) {
      const pingCheck = this.budgetGuard.checkAndRecordSessionExchange({
        runGroupId,
        fromSessionId: caller.sessionId,
        toSessionId: target.sessionId,
        hasProgress: false
      })
      if (!pingCheck.allowed) {
        await this.humanInbox.createBudgetEscalation({
          sessionId: caller.sessionId,
          payload: {
            runGroupId,
            reason: 'ping_pong',
            currentCount: pingCheck.currentCount,
            limit: pingCheck.limit,
            summary: pingCheck.message ?? 'Ping-pong exchange loop detected'
          }
        })
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.PingPongDetected,
          pingCheck.message ?? 'Ping-pong exchange loop detected'
        )
      }

      const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
        sessionId: caller.sessionId
      })
      if (!turnCheck.allowed) {
        await this.humanInbox.createBudgetEscalation({
          sessionId: caller.sessionId,
          payload: {
            runGroupId,
            reason: 'auto_turns',
            currentCount: turnCheck.currentCount,
            limit: turnCheck.limit,
            summary: turnCheck.message ?? 'Automated turn budget exceeded'
          }
        })
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.BudgetExceeded,
          turnCheck.message ?? 'Automated turn budget exceeded'
        )
      }
    }

    const resolved = await this.resolveExplicitExecutor(
      target.executorProfileId,
      target.environmentId
    )
    // Fail-closed: if descriptor is absent or does not advertise steering, treat as false.
    const supportsSteer = resolved.descriptor?.supportsSteer === true

    let effectiveMode: OrchestrationSendMode = requestedMode
    if (requestedMode === 'auto') {
      if (target.state === 'working') {
        effectiveMode = supportsSteer ? 'steer' : 'queue'
      } else {
        effectiveMode = 'auto'
      }
    } else if (requestedMode === 'steer' && !supportsSteer) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Executor '${resolved.profileId}' does not support mid-turn steering (supportsSteer=false); use mode='queue' or mode='auto'`
      )
    } else if (requestedMode === 'restart' && target.activeRunId && this.adapter.cancelRun) {
      await this.adapter.cancelRun(target.activeRunId, 'restarted by session_send(mode=restart)')
    }
    if (request.freshContext === true && effectiveMode === 'steer') {
      effectiveMode = 'queue'
    }

    if (request.outputSchema) {
      const activeTasks = await this.store.listTasks({
        childSessionId: target.sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      this.registerExpectedOutputSchema(
        target.sessionId,
        request.outputSchema,
        activeTasks[0]?.id ?? null
      )
    }

    const worktreeMeta = await this.resolveWorktreeMeta(target.worktreeId)
    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: target.sessionId,
          runGroupId
        }
      },
      resolved.profileId
    )

    const dispatch = await this.adapter.dispatchSession({
      sessionId: target.sessionId,
      runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: target.model,
      prompt: message,
      mode: effectiveMode,
      permissionCeiling: target.permissionCeiling,
      cwd:
        worktreeMeta?.path ??
        this.sessionCwdCache.get(target.sessionId) ??
        (target.parentSessionId ? this.sessionCwdCache.get(target.parentSessionId) : undefined) ??
        null,
      worktreeId: target.worktreeId,
      worktreePath: worktreeMeta?.path ?? null,
      outputSchema: request.outputSchema ?? null,
      freshContext: request.freshContext === true,
      hopDepth: caller.hopDepth,
      dispatchKind: 'send'
    })

    const updated = await this.store.updateSessionMetadata(target.sessionId, {
      state: dispatch.accepted ? 'working' : target.state,
      activeRunId: dispatch.runId ?? target.activeRunId
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    const result: OrchestrationSendSessionResult = {
      sessionId: target.sessionId,
      accepted: dispatch.accepted,
      mode: dispatch.mode,
      runId: dispatch.runId ?? null,
      queueId: dispatch.queueId ?? null,
      deduplicated: false
    }

    if (clientRequestId) {
      rememberBounded(this.sendIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }

    return result
  }

  /**
   * Validates structured JSON output against the active session/task `outputSchema`.
   * Returns `{ accepted: false, validationErrors }` with exact field paths on mismatch so the
   * model can retry without erroneously marking the task completed.
   */
  async submitOutput(
    caller: OrchestrationCallerContext,
    request: OrchestrationSubmitOutputRequest
  ): Promise<OrchestrationSubmitOutputResult> {
    const sessionId = caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'submitOutput requires an authenticated calling sessionId'
      )
    }

    const pending = this.pendingOutputSchemas.get(sessionId)
    let schema = pending?.schema ?? null
    let taskId = pending?.taskId ?? null

    if (!schema) {
      const tasks = await this.store.listTasks({
        childSessionId: sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      const activeTask = tasks[0]
      if (activeTask?.outputSchema) {
        schema = activeTask.outputSchema
        taskId = activeTask.id
      }
    }

    if (!schema) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `No active outputSchema is registered for session '${sessionId}'`
      )
    }

    const validationErrors = validateJsonSchema(schema, request.json)
    if (validationErrors.length > 0) {
      return {
        accepted: false,
        validationErrors
      }
    }

    if (pending) {
      pending.submittedOutput = request.json
      pending.accepted = true
    } else {
      this.pendingOutputSchemas.set(sessionId, {
        schema,
        taskId,
        submittedOutput: request.json,
        accepted: true
      })
    }

    for (const wake of this.waiters) wake()

    if (taskId) {
      await this.store.updateTask(taskId, {
        structuredOutput: request.json
      })
    }

    return { accepted: true }
  }

  async transferSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationTransferSessionRequest
  ): Promise<OrchestrationTransferSessionResult> {
    const sourceSessionId = request.sourceSessionId?.trim()
    if (!sourceSessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sourceSessionId is required'
      )
    }

    const source = await this.store.getSessionRecord(sourceSessionId)
    if (!source) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Source session '${sourceSessionId}' not found`
      )
    }

    this.assertSessionAccessible(source, caller, `source session '${sourceSessionId}'`)

    if (request.action === 'fork') {
      const newSessionId = `sess_${randomUUID()}`
      const effectiveCeiling = clampPermissionCeiling(
        source.permissionCeiling,
        caller.permissionCeiling
      )

      const created = await this.store.ensureSessionRecord({
        sessionId: newSessionId,
        title: `${source.title} (Fork)`,
        projectId: source.projectId,
        role: source.role === 'lead' ? 'peer' : source.role,
        parentSessionId: source.sessionId,
        rootRunGroupId: source.rootRunGroupId,
        executorProfileId: source.executorProfileId,
        executorKind: source.executorKind,
        model: source.model,
        permissionCeiling: effectiveCeiling,
        worktreeId: null,
        environmentId: source.environmentId,
        state: 'idle'
      })

      const transferredMessageCount = await this.store.copyConversationMessagesForFork(
        source.sessionId,
        newSessionId,
        request.checkpointSeq
      )

      this.emitSessionUpdated(await this.buildSessionSummary(created), 'created')

      return {
        action: 'fork',
        sourceSessionId: source.sessionId,
        targetSessionId: newSessionId,
        transferredMessageCount
      }
    }

    if (request.action === 'merge_back') {
      const targetSessionId = request.targetSessionId?.trim() || source.parentSessionId
      if (!targetSessionId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'merge_back requires targetSessionId or a source session with parentSessionId'
        )
      }

      const target = await this.store.getSessionRecord(targetSessionId)
      if (!target) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.SessionNotFound,
          `Target session '${targetSessionId}' not found`
        )
      }

      this.assertSessionAccessible(target, caller, `target session '${targetSessionId}'`)

      const artifactIds = Array.isArray(request.artifactIds)
        ? request.artifactIds.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0
          )
        : []

      // 1. Derive a real summary from explicit input -> latest child task summary -> latest assistant output.
      let rawSummary = request.summary?.trim() || ''
      const sourceTasks = await this.store.listTasks({ childSessionId: source.sessionId, limit: 1 })
      const latestTask = sourceTasks[0] ?? null
      if (!rawSummary && latestTask?.summary?.trim()) {
        rawSummary = latestTask.summary.trim()
      }
      if (!rawSummary) {
        const recentMessages = await this.store.listConversationMessages(source.sessionId, 20)
        for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
          const msg = recentMessages[idx]
          if (msg?.role === 'assistant' && msg.content.trim()) {
            rawSummary = msg.content.trim().slice(0, 1200)
            break
          }
        }
      }
      if (!rawSummary) {
        rawSummary = `Summary from "${source.title || source.sessionId}"`
      }
      const summaryText = redactOrchestrationText(rawSummary, this.getSecrets()).text

      // 2. Inspect real Git worktree diff when the source session owns an isolated worktree.
      let worktreeDiffSummary: OrchestrationWorktreeDiffSummary | null = null
      if (source.worktreeId && this.adapter.getWorktreeDiff) {
        try {
          const diff = await this.adapter.getWorktreeDiff(source.worktreeId)
          worktreeDiffSummary = {
            worktreeId: diff.worktreeId,
            branch: diff.branch,
            dirty: diff.dirty,
            changedFileCount: diff.changedFiles.length,
            changedFiles: diff.changedFiles.slice(0, 50)
          }
          if (diff.patch.trim() && this.storeArtifactFn) {
            const redactedPatch = redactOrchestrationText(diff.patch, this.getSecrets()).text
            const stored = await this.storeArtifactFn({
              sessionId: source.sessionId,
              taskId: latestTask?.id ?? null,
              kind: 'diff',
              title: `Worktree diff (${diff.branch})`,
              content: redactedPatch
            })
            if (stored?.artifact?.id && !artifactIds.includes(stored.artifact.id)) {
              artifactIds.push(stored.artifact.id)
            }
          }
        } catch {
          // Worktree may already have been released or removed; keep summary transfer honest.
        }
      }

      const lines: string[] = [`[Summary from ${source.title || source.sessionId}]`, summaryText]
      if (worktreeDiffSummary) {
        const fileList = worktreeDiffSummary.changedFiles
          .slice(0, 10)
          .map((file) => `${file.status} ${file.path}`)
          .join(', ')
        lines.push(
          worktreeDiffSummary.changedFileCount > 0
            ? `Worktree (${worktreeDiffSummary.branch}): ${worktreeDiffSummary.changedFileCount} changed file(s)${fileList ? ` — ${fileList}` : ''}`
            : `Worktree (${worktreeDiffSummary.branch}): clean working tree (no file changes)`
        )
      }
      if (artifactIds.length > 0) {
        lines.push(`Attachments: ${artifactIds.join(', ')}`)
      }
      const mergeMessage = lines.join('\n')

      await this.store.appendConversationMessage(target.sessionId, {
        role: 'assistant',
        content: mergeMessage,
        status: 'complete',
        meta: {
          orchestrationTransfer: 'merge_back',
          sourceSessionId: source.sessionId,
          artifactIds,
          ...(worktreeDiffSummary ? { worktreeDiff: worktreeDiffSummary } : {})
        }
      })

      const refreshedTarget = (await this.store.getSessionRecord(target.sessionId)) ?? target
      this.emitSessionUpdated(await this.buildSessionSummary(refreshedTarget), 'updated')

      return {
        action: 'merge_back',
        sourceSessionId: source.sessionId,
        targetSessionId: target.sessionId,
        transferredMessageCount: 1,
        summary: summaryText,
        artifactIds,
        worktreeDiff: worktreeDiffSummary
      }
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Unsupported transfer action '${String(request.action)}'`
    )
  }

  async getWorktreeDiff(
    caller: OrchestrationCallerContext,
    request: OrchestrationGetWorktreeDiffRequest
  ): Promise<OrchestrationGetWorktreeDiffResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required to inspect a worktree diff'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)

    if (!session.worktreeId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        `Session '${sessionId}' does not have an attached isolated worktree`
      )
    }
    if (!this.adapter.getWorktreeDiff) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree diff inspection is not configured on the execution adapter'
      )
    }

    const maxBytes =
      typeof request.maxBytes === 'number' && Number.isFinite(request.maxBytes)
        ? Math.min(256 * 1024, Math.max(1024, Math.floor(request.maxBytes)))
        : 128 * 1024
    const diff = await this.adapter.getWorktreeDiff(session.worktreeId, { maxBytes })
    const redactedPatch = redactOrchestrationText(diff.patch, this.getSecrets()).text
    return {
      sessionId,
      worktreeId: diff.worktreeId,
      branch: diff.branch,
      dirty: diff.dirty,
      changedFiles: diff.changedFiles,
      patch: redactedPatch,
      truncated: diff.truncated,
      byteLength: Buffer.byteLength(redactedPatch, 'utf8')
    }
  }

  async worktreeHandoff(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorktreeHandoffRequest & { sessionId?: string; repoRoot?: string }
  ): Promise<OrchestrationWorktreeHandoffResult> {
    const sessionId =
      caller.kind === 'session'
        ? caller.sessionId?.trim()
        : (request.sessionId ?? caller.sessionId)?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'sessionId is required for worktree handoff'
      )
    }

    const slug = request.slug?.trim()
    if (!slug) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Worktree handoff requires a non-empty slug'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)

    if (!this.adapter.acquireWorktree) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree acquisition is not configured on the execution adapter'
      )
    }

    const existingWorktreeMeta = await this.resolveWorktreeMeta(session.worktreeId)
    const repoRoot =
      request.repoRoot?.trim() || existingWorktreeMeta?.path || this.sessionCwdCache.get(sessionId)
    if (!repoRoot) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'repoRoot is required to acquire a handoff worktree'
      )
    }

    const acquired = await this.adapter.acquireWorktree({
      sessionId,
      repoRoot,
      baseRef: request.baseRef?.trim() || undefined,
      slug
    })
    this.worktreeMetaCache.set(acquired.worktreeId, {
      branch: acquired.branch,
      path: acquired.worktreePath
    })
    this.sessionCwdCache.set(sessionId, acquired.worktreePath)

    const updated = await this.store.updateSessionMetadata(sessionId, {
      worktreeId: acquired.worktreeId
    })

    if (request.continuationPrompt?.trim()) {
      const resolved = await this.resolveExplicitExecutor(
        session.executorProfileId,
        session.environmentId
      )
      const runGroupId = session.rootRunGroupId ?? caller.runGroupId ?? `rg_${sessionId}`
      const invokeOptions = markSchedulerProfileAuthority(
        {
          metadata: {
            profileId: resolved.profileId,
            sessionId,
            runGroupId,
            worktreeId: acquired.worktreeId
          }
        },
        resolved.profileId
      )
      await this.adapter.dispatchSession({
        sessionId,
        runGroupId,
        executorProfileId: resolved.profileId,
        invokeOptions,
        model: session.model,
        prompt: request.continuationPrompt.trim(),
        mode: 'auto',
        permissionCeiling: session.permissionCeiling,
        cwd: acquired.worktreePath,
        worktreeId: acquired.worktreeId,
        worktreePath: acquired.worktreePath,
        hopDepth: caller.hopDepth,
        dispatchKind: 'send'
      })
    }

    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')
    }

    return {
      sessionId,
      worktreeId: acquired.worktreeId,
      worktreePath: acquired.worktreePath,
      branch: acquired.branch
    }
  }

  async scheduleCreate(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleCreateRequest
  ): Promise<OrchestrationScheduleCreateResult> {
    const targetSessionId = request.targetSessionId?.trim()
    const memo = typeof request.memo === 'string' ? request.memo.trim() : ''
    if (!targetSessionId || !memo) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'targetSessionId and non-empty memo are required for scheduleCreate'
      )
    }

    const hasRunAt = typeof request.runAt === 'number' && Number.isFinite(request.runAt)
    const cron =
      typeof request.cron === 'string' && request.cron.trim() ? request.cron.trim() : null
    if (!hasRunAt && !cron) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'scheduleCreate requires either runAt (epoch ms) or a 5-field cron expression'
      )
    }

    const target = await this.store.getSessionRecord(targetSessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${targetSessionId}' not found`
      )
    }

    this.assertSessionAccessible(target, caller, `target session '${targetSessionId}'`)

    const now = this.clock.now()
    if (!hasRunAt) {
      validateAndComputeNextCronRun(cron!, now)
    }
    const redactedMemo = redactOrchestrationText(memo, this.getSecrets()).text

    if (this.adapter.createSchedule) {
      return await this.adapter.createSchedule({
        targetSessionId,
        memo: redactedMemo,
        ...(hasRunAt ? { runAt: Math.floor(request.runAt!) } : {}),
        ...(cron ? { cron } : {})
      })
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.Disabled,
      'ORCHESTRATION_SCHEDULE_UNAVAILABLE: Scheduled orchestration wakeups require a persistent scheduler adapter'
    )
  }

  async listBoard(request?: OrchestrationListBoardRequest): Promise<OrchestrationListBoardResult> {
    const items = await this.store.listBoardItems(request)
    return { items }
  }

  async updateBoard(
    caller: OrchestrationCallerContext,
    request: OrchestrationUpdateBoardRequest,
    options?: { throwOnConflict?: boolean }
  ): Promise<OrchestrationUpdateBoardResult> {
    const previous = await this.store.getBoardItem(request.scopeId.trim(), request.key.trim())
    const ownerSessionId =
      caller.kind === 'session'
        ? (caller.sessionId ?? null)
        : (request.ownerSessionId ?? caller.sessionId ?? null)

    const result = await this.store.upsertBoardItem(
      {
        ...request,
        ownerSessionId
      },
      options
    )

    if (result.ok && result.item) {
      let reason: OrchestrationBoardUpdatedPayload['reason'] = previous ? 'updated' : 'created'
      if (
        result.item.claimRepoBranch &&
        result.item.status !== 'completed' &&
        result.item.status !== 'cancelled'
      ) {
        if (
          !previous?.claimRepoBranch ||
          previous.claimRepoBranch !== result.item.claimRepoBranch
        ) {
          reason = 'claimed'
        }
      } else if (
        previous?.claimRepoBranch &&
        (!result.item.claimRepoBranch ||
          result.item.status === 'completed' ||
          result.item.status === 'cancelled')
      ) {
        reason = 'released'
      }
      this.emitBoardUpdated(result.item, reason)
    }

    return result
  }
}
