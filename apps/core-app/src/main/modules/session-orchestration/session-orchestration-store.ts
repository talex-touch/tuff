import type { MainDatabase } from '../../db/db-write'
import { randomUUID } from 'node:crypto'
import {
  normalizeSessionPermissionLevel,
  SessionOrchestrationErrorCode,
  type OrchestrationArtifactKind,
  type OrchestrationArtifactMeta,
  type OrchestrationBoardClaimConflict,
  type OrchestrationBoardItem,
  type OrchestrationBoardStatus,
  type OrchestrationContextTransferRecord,
  type OrchestrationInboxAnswer,
  type OrchestrationInboxItem,
  type OrchestrationInboxKind,
  type OrchestrationInboxPayload,
  type OrchestrationInboxStatus,
  type OrchestrationInteractionMode,
  type OrchestrationListBoardRequest,
  type OrchestrationListInboxRequest,
  type OrchestrationListSessionsRequest,
  type OrchestrationOutputContractRecord,
  type OrchestrationProjectSummary,
  type OrchestrationSessionRole,
  type OrchestrationSessionState,
  type OrchestrationSessionWorktreeRecord,
  type OrchestrationTaskRecord,
  type OrchestrationTaskRecoveryPolicy,
  type OrchestrationTaskRole,
  type OrchestrationTaskStatus,
  type OrchestrationTransferAction,
  type OrchestrationTransferSourcePoint,
  type OrchestrationUpdateBoardRequest,
  type OrchestrationUpdateBoardResult,
  type OrchestrationVerificationPolicy,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL
} from 'drizzle-orm'
import { scheduleDbWrite } from '../../db/db-write'
import {
  conversationAttachments,
  conversationFileReviews,
  conversationMessages,
  conversations,
  conversationWorkspaces,
  orchestrationArtifacts,
  orchestrationBoardItems,
  orchestrationContextTransfers,
  orchestrationInboxItems,
  orchestrationOutputContracts,
  orchestrationRunGroupBudgets,
  orchestrationSchedules,
  orchestrationSessionWorktrees,
  orchestrationTasks,
  orchestrationWebhookDeliveries,
  projects
} from '../../db/schema'
import type { PersistedRunGroupBudgetState } from './budget-guard'
import { databaseModule } from '../database'
import {
  redactOrchestrationText,
  redactOrchestrationValue,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationClock
} from './errors'

export interface SessionOrchestrationStoreOptions {
  getDb?: () => MainDatabase | null
  scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
}

export interface CreateOrchestrationTaskInput {
  id?: string
  runGroupId: string
  parentSessionId: string
  childSessionId?: string | null
  awaitsParentSessionId?: string | null
  objective: string
  executorProfileId: string
  modelPreference?: string | null
  dependsOn?: string[]
  outputSchema?: Record<string, unknown> | null
  status?: OrchestrationTaskStatus
  hopDepth?: number
  clientRequestId?: string | null
  latestRunId?: string | null
  attemptCount?: number
  role?: OrchestrationTaskRole | null
  recoveryPolicy?: OrchestrationTaskRecoveryPolicy
  verificationPolicy?: OrchestrationVerificationPolicy | null
}

export interface UpdateOrchestrationTaskPatch {
  childSessionId?: string | null
  awaitsParentSessionId?: string | null
  structuredOutput?: unknown | null
  summary?: string | null
  artifactIds?: string[]
  status?: OrchestrationTaskStatus
  latestRunId?: string | null
  attemptCount?: number
  role?: OrchestrationTaskRole | null
  deliveredAt?: number | null
  recoveryPolicy?: OrchestrationTaskRecoveryPolicy
  verificationPolicy?: OrchestrationVerificationPolicy | null
  completedAt?: number | null
}

export interface ListOrchestrationTasksFilter {
  runGroupId?: string
  parentSessionId?: string
  childSessionId?: string
  awaitsParentSessionId?: string
  statuses?: readonly OrchestrationTaskStatus[]
  limit?: number
  unbounded?: boolean
}

export interface CreateOrchestrationInboxInput {
  id?: string
  sessionId: string
  taskId?: string | null
  kind: OrchestrationInboxKind
  payload: OrchestrationInboxPayload
}

export interface StoredOrchestrationSession {
  sessionId: string
  title: string
  projectId: string | null
  role: OrchestrationSessionRole
  parentSessionId: string | null
  rootRunGroupId: string | null
  executorProfileId: string
  executorKind: string
  model: string | null
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high' | 'max' | null
  permissionCeiling: SessionPermissionLevel
  worktreeId: string | null
  environmentId: string
  state: OrchestrationSessionState
  activeRunId: string | null
  pinned: boolean
  settled: boolean
  archived: boolean
  unread: boolean
  snoozedUntil: number | null
  pendingSettleOnTurnEnd: boolean
  interactionMode: OrchestrationInteractionMode
  providerOptions: Record<string, unknown>
  providerInstanceId: string | null
  createdAt: number
  updatedAt: number
  projectName?: string | null
}

export interface EnsureOrchestrationSessionInput {
  sessionId?: string
  title: string
  projectId?: string | null
  role: OrchestrationSessionRole
  parentSessionId?: string | null
  rootRunGroupId?: string | null
  executorProfileId: string
  executorKind: string
  model?: string | null
  permissionCeiling: SessionPermissionLevel
  worktreeId?: string | null
  environmentId?: string
  state?: OrchestrationSessionState
  activeRunId?: string | null
  interactionMode?: OrchestrationInteractionMode
  providerOptions?: Record<string, unknown>
  providerInstanceId?: string | null
}

export interface UpdateOrchestrationSessionPatch {
  title?: string
  role?: OrchestrationSessionRole
  parentSessionId?: string | null
  rootRunGroupId?: string | null
  executorProfileId?: string
  executorKind?: string
  model?: string | null
  reasoningEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | null
  permissionCeiling?: SessionPermissionLevel
  worktreeId?: string | null
  environmentId?: string
  state?: OrchestrationSessionState
  activeRunId?: string | null
  pinned?: boolean
  settled?: boolean
  archived?: boolean
  unread?: boolean
  snoozedUntil?: number | null
  pendingSettleOnTurnEnd?: boolean
  interactionMode?: OrchestrationInteractionMode
  providerOptions?: Record<string, unknown>
  providerInstanceId?: string | null
}

export interface StoredSessionMessage {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  status: 'complete' | 'streaming' | 'failed'
  meta: Record<string, unknown> | null
  seq: number
  createdAt: number
}

export interface SessionSearchFilter {
  projectId?: string | null
  environmentId?: string
  includeSubagents?: boolean
  allowedPermissionCeilings?: readonly SessionPermissionLevel[]
  limit?: number
  offset?: number
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

interface WorkspaceSettingsShape {
  mode: 'chat' | 'agent'
  profileId?: string
  providerId?: string
  model?: string
  reasoningEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max'
  autoContext?: boolean
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function parseStringArrayJson(raw: string | null | undefined): string[] {
  const parsed = parseJsonSafe<unknown>(raw, [])
  if (!Array.isArray(parsed)) return []
  return parsed.filter((item): item is string => typeof item === 'string')
}

function normalizeLimit(limit: number | undefined, fallback = 100, max = 500): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return fallback
  return Math.min(max, Math.floor(limit))
}

interface ParsedInboxCursor {
  pendingBucket: 0 | 1
  createdAt: number
  id: string
}

function encodeInboxCursor(row: { status: string; createdAt: number; id: string }): string {
  const bucket = row.status === 'pending' ? 0 : 1
  return `v1:${bucket}:${row.createdAt}:${row.id}`
}

function parseInboxCursor(raw: string | undefined): ParsedInboxCursor | null {
  if (typeof raw !== 'string') return null
  const match = /^v1:([01]):(\d+):(.+)$/.exec(raw.trim())
  if (!match) return null
  const pendingBucket = match[1] === '0' ? 0 : 1
  const createdAt = Number(match[2])
  const id = match[3]
  if (!Number.isSafeInteger(createdAt) || !id) return null
  return { pendingBucket, createdAt, id }
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as {
    message?: unknown
    code?: unknown
    cause?: { message?: unknown; code?: unknown }
  }
  const combined = [record.message, record.code, record.cause?.message, record.cause?.code]
    .filter((value) => value !== undefined && value !== null)
    .map(String)
    .join(' ')
  return /UNIQUE|SQLITE_CONSTRAINT/i.test(combined)
}

function mapTaskRow(row: typeof orchestrationTasks.$inferSelect): OrchestrationTaskRecord {
  return {
    id: row.id,
    runGroupId: row.runGroupId,
    parentSessionId: row.parentSessionId,
    childSessionId: row.childSessionId ?? null,
    awaitsParentSessionId: row.awaitsParentSessionId ?? null,
    objective: row.objective,
    executorProfileId: row.executorProfileId,
    modelPreference: row.modelPreference ?? null,
    dependsOn: parseStringArrayJson(row.dependsOnJson),
    outputSchema: parseJsonSafe<Record<string, unknown> | null>(row.outputSchemaJson, null),
    structuredOutput: parseJsonSafe<unknown | null>(row.structuredOutputJson, null),
    summary: row.summary ?? null,
    artifactIds: parseStringArrayJson(row.artifactIdsJson),
    status: row.status as OrchestrationTaskStatus,
    hopDepth: row.hopDepth,
    clientRequestId: row.clientRequestId ?? null,
    latestRunId: row.latestRunId ?? null,
    attemptCount: row.attemptCount,
    ...(row.role ? { role: row.role as OrchestrationTaskRole } : {}),
    ...(row.deliveredAt !== null && row.deliveredAt !== undefined
      ? { deliveredAt: row.deliveredAt }
      : {}),
    ...(row.recoveryPolicy
      ? { recoveryPolicy: row.recoveryPolicy as OrchestrationTaskRecoveryPolicy }
      : {}),
    ...(row.verificationPolicyJson
      ? {
          verificationPolicy: parseJsonSafe<OrchestrationVerificationPolicy | null>(
            row.verificationPolicyJson,
            null
          )
        }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt ?? null
  }
}

function mapInboxRow(row: typeof orchestrationInboxItems.$inferSelect): OrchestrationInboxItem {
  return {
    id: row.id,
    sessionId: row.sessionId,
    taskId: row.taskId ?? null,
    kind: row.kind as OrchestrationInboxKind,
    status: row.status as OrchestrationInboxStatus,
    payload: parseJsonSafe<OrchestrationInboxPayload>(row.payloadJson, {}),
    answer: parseJsonSafe<OrchestrationInboxAnswer | null>(row.answerJson, null),
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt ?? null
  }
}

function mapBoardRow(row: typeof orchestrationBoardItems.$inferSelect): OrchestrationBoardItem {
  return {
    scopeId: row.scopeId,
    key: row.key,
    status: row.status as OrchestrationBoardStatus,
    summary: row.summary,
    ownerSessionId: row.ownerSessionId ?? null,
    claimRepoBranch: row.claimRepoBranch ?? null,
    unblocks: parseStringArrayJson(row.unblocksJson),
    artifactIds: parseStringArrayJson(row.artifactIdsJson),
    updatedAt: row.updatedAt
  }
}

function mapArtifactRow(
  row: typeof orchestrationArtifacts.$inferSelect
): OrchestrationArtifactMeta {
  return {
    id: row.id,
    sessionId: row.sessionId,
    taskId: row.taskId ?? null,
    kind: row.kind as OrchestrationArtifactKind,
    title: row.title,
    relativePath: row.relativePath,
    byteSize: row.byteSize,
    sha256: row.sha256,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt ?? null
  }
}

function normalizeWorkspaceStatus(raw: string): OrchestrationSessionState {
  switch (raw) {
    case 'working':
    case 'running':
      return 'working'
    case 'waiting_human':
    case 'pending_approval':
      return 'waiting_human'
    case 'handed_off':
      return 'handed_off'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
    default:
      return 'idle'
  }
}

/**
 * Maps orchestration session states onto canonical `ConversationWorkspaceStatus` values so
 * `conversation_workspaces.status` never contains non-Workspace strings like `'working'`
 * or `'waiting_human'`.
 */
function toCanonicalWorkspaceStatus(
  state: OrchestrationSessionState
): 'idle' | 'running' | 'pending_approval' | 'failed' | 'cancelled' {
  switch (state) {
    case 'working':
      return 'running'
    case 'waiting_human':
      return 'pending_approval'
    case 'completed':
    case 'handed_off':
    case 'idle':
      return 'idle'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
  }
}

function normalizeSessionRole(raw: string | null | undefined): OrchestrationSessionRole {
  if (raw === 'lead' || raw === 'worker' || raw === 'peer') return raw
  return 'peer'
}

/**
 * Keep `conversation_workspaces.settings_json` strictly compatible with
 * `ConversationWorkspaceService`'s strict Zod schema (`mode`, `profileId`, `providerId`,
 * `model`, `reasoningEffort`, `autoContext`).
 */
function buildStrictWorkspaceSettingsJson(
  existingRaw: string | null | undefined,
  overrides: {
    profileId?: string
    model?: string | null
    reasoningEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | null
  }
): string {
  const parsed = parseJsonSafe<Record<string, unknown>>(existingRaw, {})
  const next: WorkspaceSettingsShape = {
    mode: parsed.mode === 'chat' ? 'chat' : 'agent'
  }
  const profileId =
    overrides.profileId ?? (typeof parsed.profileId === 'string' ? parsed.profileId : undefined)
  if (profileId) {
    next.profileId = profileId
  }
  const profileChanged =
    overrides.profileId !== undefined && overrides.profileId !== (parsed.profileId ?? 'default-pi')
  if (!profileChanged && typeof parsed.providerId === 'string' && parsed.providerId) {
    next.providerId = parsed.providerId
  }
  const model =
    overrides.model !== undefined
      ? (overrides.model ?? undefined)
      : !profileChanged && typeof parsed.model === 'string'
        ? parsed.model
        : undefined
  if (model) {
    next.model = model
  }
  const reasoningEffort =
    overrides.reasoningEffort !== undefined ? overrides.reasoningEffort : parsed.reasoningEffort
  if (
    reasoningEffort === 'auto' ||
    reasoningEffort === 'low' ||
    reasoningEffort === 'medium' ||
    reasoningEffort === 'high' ||
    reasoningEffort === 'max'
  ) {
    next.reasoningEffort = reasoningEffort
  }
  if (typeof parsed.autoContext === 'boolean') {
    next.autoContext = parsed.autoContext
  }
  return JSON.stringify(next)
}

function mapSessionRow(
  conv: typeof conversations.$inferSelect,
  ws: typeof conversationWorkspaces.$inferSelect,
  projectName?: string | null
): StoredOrchestrationSession {
  const settings = parseJsonSafe<Record<string, unknown>>(ws.settingsJson, {})
  const executorProfileId =
    typeof settings.profileId === 'string' && settings.profileId.trim()
      ? settings.profileId.trim()
      : 'default-pi'
  const model =
    typeof settings.model === 'string' && settings.model.trim() ? settings.model.trim() : null

  return {
    sessionId: conv.id,
    title: conv.title,
    projectId: conv.projectId ?? null,
    role: normalizeSessionRole(ws.sessionRole),
    parentSessionId: ws.parentSessionId ?? null,
    rootRunGroupId: ws.rootRunGroupId ?? null,
    executorProfileId,
    executorKind:
      ws.executorKind?.trim() ||
      (executorProfileId === 'default-pi' ? 'pi-core' : executorProfileId),
    model,
    reasoningEffort:
      settings.reasoningEffort === 'auto' ||
      settings.reasoningEffort === 'low' ||
      settings.reasoningEffort === 'medium' ||
      settings.reasoningEffort === 'high' ||
      settings.reasoningEffort === 'max'
        ? settings.reasoningEffort
        : null,
    permissionCeiling: normalizeSessionPermissionLevel(ws.permissionCeiling, 'review'),
    worktreeId: ws.worktreeId ?? null,
    environmentId: ws.environmentId?.trim() || 'local',
    state: normalizeWorkspaceStatus(ws.status),
    activeRunId: ws.runId ?? null,
    pinned: Boolean(ws.pinned),
    settled: Boolean(ws.settled),
    archived: Boolean(ws.archived),
    unread: Boolean(ws.unread),
    snoozedUntil: typeof ws.snoozedUntil === 'number' ? ws.snoozedUntil : null,
    pendingSettleOnTurnEnd: Boolean(ws.pendingSettleOnTurnEnd),
    interactionMode: ws.interactionMode === 'plan' ? 'plan' : 'default',
    providerOptions: parseJsonSafe<Record<string, unknown>>(ws.providerOptionsJson, {}),
    providerInstanceId: ws.providerInstanceId ?? null,
    createdAt: conv.createdAt,
    updatedAt: Math.max(conv.updatedAt, ws.updatedAt),
    projectName
  }
}

/**
 * Local-only SQLite SoT store for the Tuffer Session Control Plane.
 *
 * Contract compliance (`database-write-contracts.md` & `session-orchestration-contracts.md`):
 * - Every mutation flows exclusively through `scheduleDbWrite` on the primary lane.
 * - Zero nested `withSqliteRetry` inside scheduled writes.
 * - Live `getDb()` resolution at call time (never cached at constructor time).
 * - Tables remain strictly Local-Only (never queued into `conversation_sync_state`).
 */
export class SessionOrchestrationStore {
  private readonly getDb: () => MainDatabase | null
  private readonly scheduleWrite: <T>(label: string, op: () => Promise<T>) => Promise<T>
  private readonly clock: OrchestrationClock
  private getSecrets: () => readonly string[]
  private mutationRevision = 0
  private writeTail: Promise<void> = Promise.resolve()

  constructor(options: SessionOrchestrationStoreOptions = {}) {
    this.getDb = options.getDb ?? (() => databaseModule.getDb())
    const baseScheduleWrite =
      options.scheduleWrite ??
      (<T>(label: string, op: () => Promise<T>) =>
        scheduleDbWrite(label, op, { priority: 'interactive' }))
    this.scheduleWrite = async <T>(label: string, op: () => Promise<T>): Promise<T> => {
      const previous = this.writeTail
      let release!: () => void
      this.writeTail = new Promise<void>((resolve) => {
        release = resolve
      })
      await previous
      try {
        return await baseScheduleWrite(label, async () => {
          try {
            return await op()
          } finally {
            this.mutationRevision += 1
          }
        })
      } finally {
        release()
      }
    }
    this.clock = options.clock ?? systemOrchestrationClock
    this.getSecrets = options.getSecrets ?? (() => [])
  }

  getMutationRevision(): number {
    return this.mutationRevision
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.getSecrets = provider
  }

  getDatabase(): MainDatabase | null {
    return this.getDb()
  }

  runScheduledWrite<T>(label: string, op: () => Promise<T>): Promise<T> {
    return this.scheduleWrite(label, op)
  }

  private requireDb(): MainDatabase {
    const db = this.getDb()
    if (!db) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Primary database is not initialized'
      )
    }
    return db
  }

  // ===========================================================================
  // orchestration_tasks
  // ===========================================================================

  async createTask(
    input: CreateOrchestrationTaskInput
  ): Promise<{ task: OrchestrationTaskRecord; deduplicated: boolean }> {
    const normalizedClientReqId = input.clientRequestId?.trim() || null
    const now = this.clock.now()
    const id = input.id?.trim() || `task_${randomUUID()}`

    return await this.scheduleWrite('session-orchestration:create-task', async () => {
      const db = this.requireDb()

      if (normalizedClientReqId) {
        const existingRows = await db
          .select()
          .from(orchestrationTasks)
          .where(
            and(
              eq(orchestrationTasks.parentSessionId, input.parentSessionId),
              eq(orchestrationTasks.clientRequestId, normalizedClientReqId)
            )
          )
          .limit(1)
        if (existingRows[0]) {
          return { task: mapTaskRow(existingRows[0]), deduplicated: true }
        }
      }

      const row: typeof orchestrationTasks.$inferInsert = {
        id,
        runGroupId: input.runGroupId,
        parentSessionId: input.parentSessionId,
        childSessionId: input.childSessionId ?? null,
        awaitsParentSessionId: input.awaitsParentSessionId ?? null,
        objective: input.objective,
        executorProfileId: input.executorProfileId,
        modelPreference: input.modelPreference ?? null,
        dependsOnJson: JSON.stringify(input.dependsOn ?? []),
        outputSchemaJson: input.outputSchema ? JSON.stringify(input.outputSchema) : null,
        structuredOutputJson: null,
        summary: null,
        artifactIdsJson: '[]',
        status: input.status ?? 'pending',
        hopDepth: Math.max(0, Math.floor(input.hopDepth ?? 0)),
        clientRequestId: normalizedClientReqId,
        latestRunId: input.latestRunId ?? null,
        attemptCount: Math.max(0, Math.floor(input.attemptCount ?? 0)),
        role: input.role ?? null,
        deliveredAt: null,
        recoveryPolicy: input.recoveryPolicy ?? 'fail_closed',
        verificationPolicyJson: input.verificationPolicy
          ? JSON.stringify(input.verificationPolicy)
          : null,
        createdAt: now,
        updatedAt: now,
        completedAt: null
      }

      try {
        await db.insert(orchestrationTasks).values(row)
      } catch (error) {
        if (normalizedClientReqId && isUniqueConstraintError(error)) {
          const existingRows = await db
            .select()
            .from(orchestrationTasks)
            .where(
              and(
                eq(orchestrationTasks.parentSessionId, input.parentSessionId),
                eq(orchestrationTasks.clientRequestId, normalizedClientReqId)
              )
            )
            .limit(1)
          if (existingRows[0]) {
            return { task: mapTaskRow(existingRows[0]), deduplicated: true }
          }
        }
        throw error
      }

      const inserted = await db
        .select()
        .from(orchestrationTasks)
        .where(eq(orchestrationTasks.id, id))
        .limit(1)
      return { task: mapTaskRow(inserted[0]!), deduplicated: false }
    })
  }

  async getTask(taskId: string): Promise<OrchestrationTaskRecord | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationTasks)
      .where(eq(orchestrationTasks.id, taskId))
      .limit(1)
    return rows[0] ? mapTaskRow(rows[0]) : null
  }

  async findTaskByClientRequest(
    parentSessionId: string,
    clientRequestId: string
  ): Promise<OrchestrationTaskRecord | null> {
    const trimmed = clientRequestId.trim()
    if (!trimmed) return null
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationTasks)
      .where(
        and(
          eq(orchestrationTasks.parentSessionId, parentSessionId),
          eq(orchestrationTasks.clientRequestId, trimmed)
        )
      )
      .limit(1)
    return rows[0] ? mapTaskRow(rows[0]) : null
  }

  async listTasks(filter: ListOrchestrationTasksFilter = {}): Promise<OrchestrationTaskRecord[]> {
    const db = this.requireDb()
    const conditions: SQL[] = []
    if (filter.runGroupId) {
      conditions.push(eq(orchestrationTasks.runGroupId, filter.runGroupId))
    }
    if (filter.parentSessionId) {
      conditions.push(eq(orchestrationTasks.parentSessionId, filter.parentSessionId))
    }
    if (filter.childSessionId) {
      conditions.push(eq(orchestrationTasks.childSessionId, filter.childSessionId))
    }
    if (filter.awaitsParentSessionId) {
      conditions.push(eq(orchestrationTasks.awaitsParentSessionId, filter.awaitsParentSessionId))
    }
    if (filter.statuses && filter.statuses.length > 0) {
      conditions.push(inArray(orchestrationTasks.status, [...filter.statuses]))
    }

    const query = db.select().from(orchestrationTasks)
    if (filter.unbounded) {
      const rows =
        conditions.length > 0
          ? await query
              .where(and(...conditions))
              .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
          : await query.orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
      return rows.map(mapTaskRow)
    }

    const limit = normalizeLimit(filter.limit, 200, 1000)
    const rows =
      conditions.length > 0
        ? await query
            .where(and(...conditions))
            .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
            .limit(limit)
        : await query
            .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
            .limit(limit)

    return rows.map(mapTaskRow)
  }

  /**
   * Lists tasks visible to `visibleSessionIds` applying visibility BEFORE the SQL limit
   * (or via keyset-paginated scanning when `visibleSessionIds` exceeds SQLite parameter safety
   * bounds) so arbitrarily many out-of-scope older tasks can never starve visible tasks.
   */
  async listVisibleTasks(filter: {
    runGroupId?: string
    parentSessionId?: string
    visibleSessionIds: ReadonlySet<string>
    limit?: number
  }): Promise<OrchestrationTaskRecord[]> {
    if (filter.visibleSessionIds.size === 0) return []
    if (filter.parentSessionId && !filter.visibleSessionIds.has(filter.parentSessionId)) {
      return []
    }
    const db = this.requireDb()
    const limit = normalizeLimit(filter.limit, 100, 500)
    const baseConditions: SQL[] = []
    if (filter.runGroupId) {
      baseConditions.push(eq(orchestrationTasks.runGroupId, filter.runGroupId))
    }
    if (filter.parentSessionId) {
      baseConditions.push(eq(orchestrationTasks.parentSessionId, filter.parentSessionId))
    }

    const visibleIds = Array.from(filter.visibleSessionIds)
    if (visibleIds.length <= 300) {
      const conditions: SQL[] = [
        ...baseConditions,
        ...(filter.parentSessionId
          ? []
          : [inArray(orchestrationTasks.parentSessionId, visibleIds)]),
        or(
          isNull(orchestrationTasks.childSessionId),
          inArray(orchestrationTasks.childSessionId, visibleIds)
        )!
      ]
      const rows = await db
        .select()
        .from(orchestrationTasks)
        .where(and(...conditions))
        .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
        .limit(limit)
      return rows.map(mapTaskRow)
    }

    const collected: OrchestrationTaskRecord[] = []
    const chunkSize = 500
    let lastCursor: { createdAt: number; id: string } | null = null
    while (collected.length < limit) {
      const conditions: SQL[] = [...baseConditions]
      if (lastCursor) {
        const after = or(
          gt(orchestrationTasks.createdAt, lastCursor.createdAt),
          and(
            eq(orchestrationTasks.createdAt, lastCursor.createdAt),
            gt(orchestrationTasks.id, lastCursor.id)
          )
        )
        if (after) conditions.push(after)
      }
      const query = db.select().from(orchestrationTasks)
      const rows =
        conditions.length > 0
          ? await query
              .where(and(...conditions))
              .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
              .limit(chunkSize)
          : await query
              .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
              .limit(chunkSize)
      if (rows.length === 0) break
      for (const row of rows) {
        const task = mapTaskRow(row)
        if (
          filter.visibleSessionIds.has(task.parentSessionId) &&
          (task.childSessionId === null || filter.visibleSessionIds.has(task.childSessionId))
        ) {
          collected.push(task)
          if (collected.length >= limit) break
        }
      }
      if (rows.length < chunkSize) break
      const tail = rows[rows.length - 1]!
      lastCursor = { createdAt: tail.createdAt, id: tail.id }
    }
    return collected
  }

  async updateTask(
    taskId: string,
    patch: UpdateOrchestrationTaskPatch
  ): Promise<OrchestrationTaskRecord | null> {
    const now = this.clock.now()
    return await this.scheduleWrite('session-orchestration:update-task', async () => {
      const db = this.requireDb()
      const existingRows = await db
        .select()
        .from(orchestrationTasks)
        .where(eq(orchestrationTasks.id, taskId))
        .limit(1)
      if (!existingRows[0]) return null

      const updates: Partial<typeof orchestrationTasks.$inferInsert> = {
        updatedAt: now
      }
      if (patch.childSessionId !== undefined) updates.childSessionId = patch.childSessionId
      if (patch.awaitsParentSessionId !== undefined) {
        updates.awaitsParentSessionId = patch.awaitsParentSessionId
      }
      if (patch.structuredOutput !== undefined) {
        updates.structuredOutputJson =
          patch.structuredOutput === null
            ? null
            : JSON.stringify(
                redactOrchestrationValue(patch.structuredOutput, this.getSecrets()).value
              )
      }
      if (patch.summary !== undefined) {
        updates.summary =
          patch.summary === null
            ? null
            : redactOrchestrationText(patch.summary, this.getSecrets()).text
      }
      if (patch.artifactIds !== undefined) {
        updates.artifactIdsJson = JSON.stringify(patch.artifactIds)
      }
      if (patch.status !== undefined) updates.status = patch.status
      if (patch.latestRunId !== undefined) updates.latestRunId = patch.latestRunId
      if (patch.attemptCount !== undefined) updates.attemptCount = patch.attemptCount
      if (patch.role !== undefined) updates.role = patch.role
      if (patch.deliveredAt !== undefined) updates.deliveredAt = patch.deliveredAt
      if (patch.recoveryPolicy !== undefined) updates.recoveryPolicy = patch.recoveryPolicy
      if (patch.verificationPolicy !== undefined) {
        updates.verificationPolicyJson = patch.verificationPolicy
          ? JSON.stringify(patch.verificationPolicy)
          : null
      }
      if (patch.completedAt !== undefined) updates.completedAt = patch.completedAt

      await db.update(orchestrationTasks).set(updates).where(eq(orchestrationTasks.id, taskId))

      const refreshed = await db
        .select()
        .from(orchestrationTasks)
        .where(eq(orchestrationTasks.id, taskId))
        .limit(1)
      return refreshed[0] ? mapTaskRow(refreshed[0]) : null
    })
  }

  /**
   * Atomic Compare-And-Swap task transition serialized through SQLite's single write lane.
   * Guarantees zero duplicate concurrent dispatches and rejects stale settlements from
   * superseded attempts/runs.
   */
  async transitionTaskAtomic(
    taskId: string,
    expectedStatuses: readonly OrchestrationTaskStatus[],
    patch: UpdateOrchestrationTaskPatch & { status: OrchestrationTaskStatus },
    guards?: {
      expectedLatestRunId?: string | null
      expectedAttemptCount?: number
    }
  ): Promise<{
    updated: boolean
    task: OrchestrationTaskRecord | null
    reason?: 'not_found' | 'status_mismatch' | 'stale_run' | 'stale_attempt'
  }> {
    const now = this.clock.now()
    return await this.scheduleWrite('session-orchestration:transition-task-cas', async () => {
      const db = this.requireDb()
      return await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(orchestrationTasks)
          .where(eq(orchestrationTasks.id, taskId))
          .limit(1)
        const existing = existingRows[0]
        if (!existing) {
          return { updated: false, task: null, reason: 'not_found' as const }
        }
        if (!expectedStatuses.includes(existing.status as OrchestrationTaskStatus)) {
          return {
            updated: false,
            task: mapTaskRow(existing),
            reason: 'status_mismatch' as const
          }
        }
        if (
          guards?.expectedAttemptCount !== undefined &&
          existing.attemptCount !== guards.expectedAttemptCount
        ) {
          return {
            updated: false,
            task: mapTaskRow(existing),
            reason: 'stale_attempt' as const
          }
        }
        if (
          guards?.expectedLatestRunId !== undefined &&
          existing.latestRunId !== guards.expectedLatestRunId
        ) {
          return {
            updated: false,
            task: mapTaskRow(existing),
            reason: 'stale_run' as const
          }
        }

        const updates: Partial<typeof orchestrationTasks.$inferInsert> = {
          status: patch.status,
          updatedAt: now
        }
        if (patch.childSessionId !== undefined) updates.childSessionId = patch.childSessionId
        if (patch.awaitsParentSessionId !== undefined) {
          updates.awaitsParentSessionId = patch.awaitsParentSessionId
        }
        if (patch.structuredOutput !== undefined) {
          updates.structuredOutputJson =
            patch.structuredOutput === null
              ? null
              : JSON.stringify(
                  redactOrchestrationValue(patch.structuredOutput, this.getSecrets()).value
                )
        }
        if (patch.summary !== undefined) {
          updates.summary =
            patch.summary === null
              ? null
              : redactOrchestrationText(patch.summary, this.getSecrets()).text
        }
        if (patch.artifactIds !== undefined) {
          updates.artifactIdsJson = JSON.stringify(patch.artifactIds)
        }
        if (patch.latestRunId !== undefined) updates.latestRunId = patch.latestRunId
        if (patch.attemptCount !== undefined) updates.attemptCount = patch.attemptCount
        if (patch.role !== undefined) updates.role = patch.role
        if (patch.deliveredAt !== undefined) updates.deliveredAt = patch.deliveredAt
        if (patch.recoveryPolicy !== undefined) updates.recoveryPolicy = patch.recoveryPolicy
        if (patch.verificationPolicy !== undefined) {
          updates.verificationPolicyJson = patch.verificationPolicy
            ? JSON.stringify(patch.verificationPolicy)
            : null
        }
        if (patch.completedAt !== undefined) updates.completedAt = patch.completedAt

        await tx
          .update(orchestrationTasks)
          .set(updates)
          .where(
            and(
              eq(orchestrationTasks.id, taskId),
              eq(orchestrationTasks.status, existing.status),
              eq(orchestrationTasks.attemptCount, existing.attemptCount)
            )
          )

        const refreshed = await tx
          .select()
          .from(orchestrationTasks)
          .where(eq(orchestrationTasks.id, taskId))
          .limit(1)
        return {
          updated: true,
          task: refreshed[0] ? mapTaskRow(refreshed[0]) : null
        }
      })
    })
  }

  /**
   * Atomically claims a settled invocation wave of awaited tasks for Reactive Wakeup delivery
   * by clearing `awaitsParentSessionId` inside one SQLite transaction.
   * Prevents duplicate concurrent parent wakeups and isolates each delegation wave across turns.
   */
  async claimAwaitedTasksForWakeup(params: {
    runGroupId: string
    parentSessionId: string
    policy: 'all_settled' | 'each_terminal'
    settledTaskId?: string
  }): Promise<OrchestrationTaskRecord[]> {
    const now = this.clock.now()
    return await this.scheduleWrite('session-orchestration:claim-wakeup-wave', async () => {
      const db = this.requireDb()
      return await db.transaction(async (tx) => {
        if (params.policy === 'each_terminal' && params.settledTaskId) {
          const rows = await tx
            .select()
            .from(orchestrationTasks)
            .where(
              and(
                eq(orchestrationTasks.id, params.settledTaskId),
                eq(orchestrationTasks.awaitsParentSessionId, params.parentSessionId)
              )
            )
            .limit(1)
          const row = rows[0]
          if (
            !row ||
            (row.status !== 'completed' && row.status !== 'failed' && row.status !== 'cancelled')
          ) {
            return []
          }
          await tx
            .update(orchestrationTasks)
            .set({ awaitsParentSessionId: null, updatedAt: now })
            .where(
              and(
                eq(orchestrationTasks.id, row.id),
                eq(orchestrationTasks.awaitsParentSessionId, params.parentSessionId)
              )
            )
          return [mapTaskRow({ ...row, awaitsParentSessionId: null, updatedAt: now })]
        }

        const awaitedRows = await tx
          .select()
          .from(orchestrationTasks)
          .where(
            and(
              eq(orchestrationTasks.runGroupId, params.runGroupId),
              eq(orchestrationTasks.awaitsParentSessionId, params.parentSessionId)
            )
          )
          .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))

        if (awaitedRows.length === 0) return []
        const hasNonTerminal = awaitedRows.some(
          (row) =>
            row.status !== 'completed' && row.status !== 'failed' && row.status !== 'cancelled'
        )
        if (hasNonTerminal) return []

        const ids = awaitedRows.map((row) => row.id)
        await tx
          .update(orchestrationTasks)
          .set({ awaitsParentSessionId: null, updatedAt: now })
          .where(
            and(
              inArray(orchestrationTasks.id, ids),
              eq(orchestrationTasks.awaitsParentSessionId, params.parentSessionId)
            )
          )
        return awaitedRows.map((row) =>
          mapTaskRow({ ...row, awaitsParentSessionId: null, updatedAt: now })
        )
      })
    })
  }

  /**
   * Restores `awaitsParentSessionId` on claimed wave tasks if parent continuation admission
   * fails (e.g. `WORKSPACE_QUEUE_FULL`), keeping the wakeup durably retryable.
   */
  async restoreAwaitedTasksForWakeup(
    taskIds: readonly string[],
    parentSessionId: string
  ): Promise<void> {
    if (taskIds.length === 0) return
    const now = this.clock.now()
    await this.scheduleWrite('session-orchestration:restore-wakeup-wave', async () => {
      const db = this.requireDb()
      await db
        .update(orchestrationTasks)
        .set({ awaitsParentSessionId: parentSessionId, updatedAt: now })
        .where(
          and(
            inArray(orchestrationTasks.id, [...taskIds]),
            isNull(orchestrationTasks.awaitsParentSessionId)
          )
        )
    })
  }

  async listPendingAwaitedTerminalTasks(): Promise<OrchestrationTaskRecord[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationTasks)
      .where(
        and(
          inArray(orchestrationTasks.status, ['completed', 'failed', 'cancelled']),
          isNotNull(orchestrationTasks.awaitsParentSessionId)
        )
      )
      .orderBy(asc(orchestrationTasks.createdAt), asc(orchestrationTasks.id))
    return rows.map(mapTaskRow)
  }

  async countTasksByParentAndStatus(
    parentSessionId: string,
    statuses: readonly OrchestrationTaskStatus[]
  ): Promise<number> {
    if (statuses.length === 0) return 0
    const db = this.requireDb()
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(orchestrationTasks)
      .where(
        and(
          eq(orchestrationTasks.parentSessionId, parentSessionId),
          inArray(orchestrationTasks.status, [...statuses])
        )
      )
    return Number(rows[0]?.count ?? 0)
  }

  async listDependentTasks(
    upstreamTaskId: string,
    runGroupId?: string
  ): Promise<OrchestrationTaskRecord[]> {
    const tasks = await this.listTasks({
      ...(runGroupId ? { runGroupId } : {}),
      limit: 1000
    })
    return tasks.filter((task) => task.dependsOn.includes(upstreamTaskId))
  }

  // ===========================================================================
  // orchestration_inbox_items
  // ===========================================================================

  async createInboxItem(input: CreateOrchestrationInboxInput): Promise<OrchestrationInboxItem> {
    const now = this.clock.now()
    const id = input.id?.trim() || `inbox_${randomUUID()}`

    return await this.scheduleWrite('session-orchestration:create-inbox', async () => {
      const db = this.requireDb()
      await db.insert(orchestrationInboxItems).values({
        id,
        sessionId: input.sessionId,
        taskId: input.taskId ?? null,
        kind: input.kind,
        status: 'pending',
        payloadJson: JSON.stringify(input.payload),
        answerJson: null,
        createdAt: now,
        resolvedAt: null
      })

      const rows = await db
        .select()
        .from(orchestrationInboxItems)
        .where(eq(orchestrationInboxItems.id, id))
        .limit(1)
      return mapInboxRow(rows[0]!)
    })
  }

  async getInboxItem(id: string): Promise<OrchestrationInboxItem | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationInboxItems)
      .where(eq(orchestrationInboxItems.id, id))
      .limit(1)
    return rows[0] ? mapInboxRow(rows[0]) : null
  }

  async listInboxItems(
    filter: OrchestrationListInboxRequest & { unbounded?: boolean } = {}
  ): Promise<{
    items: OrchestrationInboxItem[]
    pendingCount: number
    totalCount: number
    hasMore: boolean
    nextOffset: number | null
    nextCursor: string | null
  }> {
    const db = this.requireDb()
    const conditions: SQL[] = []
    if (filter.sessionId) {
      conditions.push(eq(orchestrationInboxItems.sessionId, filter.sessionId))
    }
    if (filter.taskId) {
      conditions.push(eq(orchestrationInboxItems.taskId, filter.taskId))
    }
    if (filter.kind) {
      conditions.push(eq(orchestrationInboxItems.kind, filter.kind))
    }
    if (filter.status) {
      conditions.push(eq(orchestrationInboxItems.status, filter.status))
    }

    const limit = normalizeLimit(filter.limit, 50, 500)
    const parsedCursor = filter.unbounded ? null : parseInboxCursor(filter.cursor)
    const offset =
      !parsedCursor &&
      typeof filter.offset === 'number' &&
      Number.isFinite(filter.offset) &&
      filter.offset > 0
        ? Math.floor(filter.offset)
        : 0
    const pendingConditions: SQL[] = [eq(orchestrationInboxItems.status, 'pending')]
    if (filter.sessionId) {
      pendingConditions.push(eq(orchestrationInboxItems.sessionId, filter.sessionId))
    }
    if (filter.taskId) {
      pendingConditions.push(eq(orchestrationInboxItems.taskId, filter.taskId))
    }
    if (filter.kind) {
      pendingConditions.push(eq(orchestrationInboxItems.kind, filter.kind))
    }

    const pendingFirstOrder = sql`CASE WHEN ${orchestrationInboxItems.status} = 'pending' THEN 0 ELSE 1 END`
    const itemConditions: SQL[] = [...conditions]
    if (parsedCursor) {
      const afterCursor = or(
        sql`(${pendingFirstOrder}) > ${parsedCursor.pendingBucket}`,
        and(
          sql`(${pendingFirstOrder}) = ${parsedCursor.pendingBucket}`,
          lt(orchestrationInboxItems.createdAt, parsedCursor.createdAt)
        ),
        and(
          sql`(${pendingFirstOrder}) = ${parsedCursor.pendingBucket}`,
          eq(orchestrationInboxItems.createdAt, parsedCursor.createdAt),
          gt(orchestrationInboxItems.id, parsedCursor.id)
        )
      )
      if (afterCursor) {
        itemConditions.push(afterCursor)
      }
    }

    const itemQuery =
      itemConditions.length > 0
        ? db
            .select()
            .from(orchestrationInboxItems)
            .where(and(...itemConditions))
            .orderBy(
              asc(pendingFirstOrder),
              desc(orchestrationInboxItems.createdAt),
              asc(orchestrationInboxItems.id)
            )
        : db
            .select()
            .from(orchestrationInboxItems)
            .orderBy(
              asc(pendingFirstOrder),
              desc(orchestrationInboxItems.createdAt),
              asc(orchestrationInboxItems.id)
            )

    const [rows, pendingRows, totalRows] = await Promise.all([
      filter.unbounded
        ? itemQuery
        : parsedCursor
          ? itemQuery.limit(limit + 1)
          : itemQuery.limit(limit + 1).offset(offset),
      db
        .select({ count: sql<number>`count(*)` })
        .from(orchestrationInboxItems)
        .where(and(...pendingConditions)),
      conditions.length > 0
        ? db
            .select({ count: sql<number>`count(*)` })
            .from(orchestrationInboxItems)
            .where(and(...conditions))
        : db.select({ count: sql<number>`count(*)` }).from(orchestrationInboxItems)
    ])

    const hasMore = !filter.unbounded && rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const lastRow = pageRows[pageRows.length - 1]
    return {
      items: pageRows.map(mapInboxRow),
      pendingCount: Number(pendingRows[0]?.count ?? 0),
      totalCount: Number(totalRows[0]?.count ?? pageRows.length),
      hasMore,
      nextOffset: hasMore && !parsedCursor ? offset + pageRows.length : null,
      nextCursor: hasMore && lastRow ? encodeInboxCursor(lastRow) : null
    }
  }

  async countPendingInboxItemsBySessions(
    sessionIds: readonly string[]
  ): Promise<Map<string, number>> {
    const uniqueIds = Array.from(
      new Set(sessionIds.map((id) => id.trim()).filter((id) => id.length > 0))
    )
    const counts = new Map<string, number>()
    if (uniqueIds.length === 0) return counts
    const db = this.requireDb()
    for (let i = 0; i < uniqueIds.length; i += 400) {
      const chunk = uniqueIds.slice(i, i + 400)
      const rows = await db
        .select({
          sessionId: orchestrationInboxItems.sessionId,
          count: sql<number>`count(*)`
        })
        .from(orchestrationInboxItems)
        .where(
          and(
            eq(orchestrationInboxItems.status, 'pending'),
            inArray(orchestrationInboxItems.sessionId, chunk)
          )
        )
        .groupBy(orchestrationInboxItems.sessionId)
      for (const row of rows) {
        counts.set(row.sessionId, Number(row.count ?? 0))
      }
    }
    return counts
  }

  async listTasksByChildSessions(
    sessionIds: readonly string[]
  ): Promise<Map<string, OrchestrationTaskRecord[]>> {
    const uniqueIds = Array.from(
      new Set(sessionIds.map((id) => id.trim()).filter((id) => id.length > 0))
    )
    const bySession = new Map<string, OrchestrationTaskRecord[]>()
    if (uniqueIds.length === 0) return bySession
    const db = this.requireDb()
    for (let i = 0; i < uniqueIds.length; i += 400) {
      const chunk = uniqueIds.slice(i, i + 400)
      const rows = await db
        .select()
        .from(orchestrationTasks)
        .where(inArray(orchestrationTasks.childSessionId, chunk))
        .orderBy(
          desc(orchestrationTasks.updatedAt),
          desc(orchestrationTasks.createdAt),
          asc(orchestrationTasks.id)
        )
      for (const row of rows) {
        const mapped = mapTaskRow(row)
        if (!mapped.childSessionId) continue
        const existing = bySession.get(mapped.childSessionId)
        if (existing) existing.push(mapped)
        else bySession.set(mapped.childSessionId, [mapped])
      }
    }
    return bySession
  }

  async countPendingInboxItems(sessionId?: string): Promise<number> {
    const db = this.requireDb()
    const condition = sessionId
      ? and(
          eq(orchestrationInboxItems.status, 'pending'),
          eq(orchestrationInboxItems.sessionId, sessionId)
        )
      : eq(orchestrationInboxItems.status, 'pending')
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(orchestrationInboxItems)
      .where(condition)
    return Number(rows[0]?.count ?? 0)
  }

  async resolveInboxItem(
    id: string,
    nextStatus: Exclude<OrchestrationInboxStatus, 'pending'>,
    answer: OrchestrationInboxAnswer | null
  ): Promise<{ updated: boolean; item: OrchestrationInboxItem | null }> {
    const resolvedAt = this.clock.now()
    return await this.scheduleWrite('session-orchestration:resolve-inbox', async () => {
      const db = this.requireDb()
      const currentRows = await db
        .select()
        .from(orchestrationInboxItems)
        .where(eq(orchestrationInboxItems.id, id))
        .limit(1)
      if (!currentRows[0]) {
        return { updated: false, item: null }
      }
      if (currentRows[0].status !== 'pending') {
        return { updated: false, item: mapInboxRow(currentRows[0]) }
      }

      const updatedRows = await db
        .update(orchestrationInboxItems)
        .set({
          status: nextStatus,
          answerJson: answer ? JSON.stringify(answer) : null,
          resolvedAt
        })
        .where(
          and(eq(orchestrationInboxItems.id, id), eq(orchestrationInboxItems.status, 'pending'))
        )
        .returning()

      if (updatedRows[0]) {
        return { updated: true, item: mapInboxRow(updatedRows[0]) }
      }

      const latest = await db
        .select()
        .from(orchestrationInboxItems)
        .where(eq(orchestrationInboxItems.id, id))
        .limit(1)
      return { updated: false, item: latest[0] ? mapInboxRow(latest[0]) : null }
    })
  }

  async reopenInboxItem(id: string): Promise<OrchestrationInboxItem | null> {
    return await this.scheduleWrite('session-orchestration:reopen-inbox', async () => {
      const db = this.requireDb()
      const updatedRows = await db
        .update(orchestrationInboxItems)
        .set({
          status: 'pending',
          answerJson: null,
          resolvedAt: null
        })
        .where(
          and(
            eq(orchestrationInboxItems.id, id),
            inArray(orchestrationInboxItems.status, ['answered', 'withdrawn'])
          )
        )
        .returning()
      if (updatedRows[0]) {
        return mapInboxRow(updatedRows[0])
      }
      const rows = await db
        .select()
        .from(orchestrationInboxItems)
        .where(eq(orchestrationInboxItems.id, id))
        .limit(1)
      return rows[0] ? mapInboxRow(rows[0]) : null
    })
  }

  // ===========================================================================
  // orchestration_board_items (atomic active claim_repo_branch conflict handling)
  // ===========================================================================

  async getBoardItem(scopeId: string, key: string): Promise<OrchestrationBoardItem | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationBoardItems)
      .where(
        and(eq(orchestrationBoardItems.scopeId, scopeId), eq(orchestrationBoardItems.key, key))
      )
      .limit(1)
    return rows[0] ? mapBoardRow(rows[0]) : null
  }

  async listBoardItems(
    filter: OrchestrationListBoardRequest = {}
  ): Promise<OrchestrationBoardItem[]> {
    const db = this.requireDb()
    const conditions: SQL[] = []
    if (filter.scopeId) {
      conditions.push(eq(orchestrationBoardItems.scopeId, filter.scopeId))
    }
    if (filter.status) {
      conditions.push(eq(orchestrationBoardItems.status, filter.status))
    }

    const query = db.select().from(orchestrationBoardItems)
    const rows =
      conditions.length > 0
        ? await query
            .where(and(...conditions))
            .orderBy(desc(orchestrationBoardItems.updatedAt), asc(orchestrationBoardItems.key))
        : await query.orderBy(
            desc(orchestrationBoardItems.updatedAt),
            asc(orchestrationBoardItems.key)
          )
    return rows.map(mapBoardRow)
  }

  async findActiveClaimHolder(claimRepoBranch: string): Promise<OrchestrationBoardItem | null> {
    const normalized = claimRepoBranch.trim()
    if (!normalized) return null
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationBoardItems)
      .where(
        and(
          eq(orchestrationBoardItems.claimRepoBranch, normalized),
          ne(orchestrationBoardItems.status, 'completed'),
          ne(orchestrationBoardItems.status, 'cancelled')
        )
      )
      .limit(1)
    return rows[0] ? mapBoardRow(rows[0]) : null
  }

  async upsertBoardItem(
    request: OrchestrationUpdateBoardRequest,
    options?: { throwOnConflict?: boolean }
  ): Promise<OrchestrationUpdateBoardResult> {
    const scopeId = request.scopeId.trim()
    const key = request.key.trim()
    if (!scopeId || !key) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Board item scopeId and key must be non-empty'
      )
    }

    const normalizedClaim =
      typeof request.claimRepoBranch === 'string' && request.claimRepoBranch.trim()
        ? request.claimRepoBranch.trim()
        : null
    const redactedSummary = redactOrchestrationText(request.summary ?? '', this.getSecrets()).text
    const now = this.clock.now()

    const result = await this.scheduleWrite('session-orchestration:upsert-board', async () => {
      const db = this.requireDb()
      try {
        await db
          .insert(orchestrationBoardItems)
          .values({
            scopeId,
            key,
            status: request.status,
            summary: redactedSummary,
            ownerSessionId: request.ownerSessionId ?? null,
            claimRepoBranch: normalizedClaim,
            unblocksJson: JSON.stringify(request.unblocks ?? []),
            artifactIdsJson: JSON.stringify(request.artifactIds ?? []),
            updatedAt: now
          })
          .onConflictDoUpdate({
            target: [orchestrationBoardItems.scopeId, orchestrationBoardItems.key],
            set: {
              status: request.status,
              summary: redactedSummary,
              ownerSessionId: request.ownerSessionId ?? null,
              claimRepoBranch: normalizedClaim,
              unblocksJson: JSON.stringify(request.unblocks ?? []),
              artifactIdsJson: JSON.stringify(request.artifactIds ?? []),
              updatedAt: now
            }
          })
      } catch (error) {
        if (normalizedClaim && isUniqueConstraintError(error)) {
          const holder = await this.findActiveClaimHolder(normalizedClaim)
          const conflict: OrchestrationBoardClaimConflict = {
            existingScopeId: holder?.scopeId ?? scopeId,
            existingKey: holder?.key ?? 'unknown',
            existingOwnerSessionId: holder?.ownerSessionId ?? null,
            claimRepoBranch: normalizedClaim
          }
          return { ok: false, conflict } satisfies OrchestrationUpdateBoardResult
        }
        throw error
      }

      const saved = await this.getBoardItem(scopeId, key)
      return { ok: true, item: saved! } satisfies OrchestrationUpdateBoardResult
    })

    if (!result.ok && options?.throwOnConflict) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.BoardClaimConflict,
        `Active claim conflict on '${result.conflict?.claimRepoBranch}' held by ${result.conflict?.existingScopeId}/${result.conflict?.existingKey}`,
        { conflict: result.conflict }
      )
    }

    return result
  }

  // ===========================================================================
  // orchestration_artifacts
  // ===========================================================================

  async insertArtifact(meta: OrchestrationArtifactMeta): Promise<OrchestrationArtifactMeta> {
    return await this.scheduleWrite('session-orchestration:insert-artifact', async () => {
      const db = this.requireDb()
      await db.insert(orchestrationArtifacts).values({
        id: meta.id,
        sessionId: meta.sessionId,
        taskId: meta.taskId,
        kind: meta.kind,
        title: meta.title,
        relativePath: meta.relativePath,
        byteSize: meta.byteSize,
        sha256: meta.sha256,
        createdAt: meta.createdAt,
        expiresAt: meta.expiresAt
      })
      return meta
    })
  }

  async getArtifact(id: string): Promise<OrchestrationArtifactMeta | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationArtifacts)
      .where(eq(orchestrationArtifacts.id, id))
      .limit(1)
    return rows[0] ? mapArtifactRow(rows[0]) : null
  }

  async listArtifacts(filter?: {
    sessionId?: string
    taskId?: string
    limit?: number
  }): Promise<OrchestrationArtifactMeta[]> {
    const db = this.requireDb()
    const conditions: SQL[] = []
    if (filter?.sessionId) {
      conditions.push(eq(orchestrationArtifacts.sessionId, filter.sessionId))
    }
    if (filter?.taskId) {
      conditions.push(eq(orchestrationArtifacts.taskId, filter.taskId))
    }
    const limit = normalizeLimit(filter?.limit, 200, 1000)
    const query = db.select().from(orchestrationArtifacts)
    const rows =
      conditions.length > 0
        ? await query
            .where(and(...conditions))
            .orderBy(desc(orchestrationArtifacts.createdAt), asc(orchestrationArtifacts.id))
            .limit(limit)
        : await query
            .orderBy(desc(orchestrationArtifacts.createdAt), asc(orchestrationArtifacts.id))
            .limit(limit)
    return rows.map(mapArtifactRow)
  }

  async listArtifactsByIds(ids: readonly string[]): Promise<OrchestrationArtifactMeta[]> {
    if (ids.length === 0) return []
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationArtifacts)
      .where(inArray(orchestrationArtifacts.id, [...ids]))
    const byId = new Map(rows.map((row) => [row.id, mapArtifactRow(row)]))
    return ids
      .map((id) => byId.get(id))
      .filter((item): item is OrchestrationArtifactMeta => item !== undefined)
  }

  async listAllArtifactsOldestFirst(): Promise<OrchestrationArtifactMeta[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationArtifacts)
      .orderBy(asc(orchestrationArtifacts.createdAt), asc(orchestrationArtifacts.id))
    return rows.map(mapArtifactRow)
  }

  async listExpiredArtifacts(nowMs: number): Promise<OrchestrationArtifactMeta[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationArtifacts)
      .where(lte(orchestrationArtifacts.expiresAt, nowMs))
    return rows.map(mapArtifactRow)
  }

  async sumArtifactBytes(): Promise<number> {
    const db = this.requireDb()
    const rows = await db
      .select({ total: sql<number>`coalesce(sum(${orchestrationArtifacts.byteSize}), 0)` })
      .from(orchestrationArtifacts)
    return Number(rows[0]?.total ?? 0)
  }

  async countArtifactsByRelativePath(relativePath: string): Promise<number> {
    const db = this.requireDb()
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(orchestrationArtifacts)
      .where(eq(orchestrationArtifacts.relativePath, relativePath))
    return Number(rows[0]?.count ?? 0)
  }

  async deleteArtifact(id: string): Promise<OrchestrationArtifactMeta | null> {
    return await this.scheduleWrite('session-orchestration:delete-artifact', async () => {
      const db = this.requireDb()
      const existing = await db
        .select()
        .from(orchestrationArtifacts)
        .where(eq(orchestrationArtifacts.id, id))
        .limit(1)
      if (!existing[0]) return null
      await db.delete(orchestrationArtifacts).where(eq(orchestrationArtifacts.id, id))
      return mapArtifactRow(existing[0])
    })
  }

  async deleteArtifactsByIds(ids: readonly string[]): Promise<OrchestrationArtifactMeta[]> {
    if (ids.length === 0) return []
    return await this.scheduleWrite('session-orchestration:delete-artifacts-batch', async () => {
      const db = this.requireDb()
      const existing = await db
        .select()
        .from(orchestrationArtifacts)
        .where(inArray(orchestrationArtifacts.id, [...ids]))
      if (existing.length === 0) return []
      await db.delete(orchestrationArtifacts).where(inArray(orchestrationArtifacts.id, [...ids]))
      return existing.map(mapArtifactRow)
    })
  }

  // ===========================================================================
  // conversation_workspaces orchestration metadata & conversation messages
  // ===========================================================================

  async ensureSessionRecord(
    input: EnsureOrchestrationSessionInput
  ): Promise<StoredOrchestrationSession> {
    const sessionId = input.sessionId?.trim() || `sess_${randomUUID()}`
    const now = this.clock.now()
    const title = input.title.trim() || 'Session'
    const environmentId = input.environmentId?.trim() || 'local'

    return await this.scheduleWrite('session-orchestration:ensure-session', async () => {
      const db = this.requireDb()
      await db.transaction(async (tx) => {
        const existingConv = await tx
          .select()
          .from(conversations)
          .where(eq(conversations.id, sessionId))
          .limit(1)

        if (!existingConv[0]) {
          await tx.insert(conversations).values({
            id: sessionId,
            projectId: input.projectId ?? null,
            title,
            createdAt: now,
            updatedAt: now
          })
        } else {
          await tx
            .update(conversations)
            .set({
              title,
              updatedAt: now
            })
            .where(eq(conversations.id, sessionId))
        }

        const existingWs = await tx
          .select()
          .from(conversationWorkspaces)
          .where(eq(conversationWorkspaces.conversationId, sessionId))
          .limit(1)

        const settingsJson = buildStrictWorkspaceSettingsJson(existingWs[0]?.settingsJson, {
          profileId: input.executorProfileId,
          model: input.model
        })

        if (!existingWs[0]) {
          await tx.insert(conversationWorkspaces).values({
            conversationId: sessionId,
            settingsJson,
            status: toCanonicalWorkspaceStatus(input.state ?? 'idle'),
            queueHeld: false,
            activeTurnId: null,
            runId: input.activeRunId ?? null,
            contextJson: null,
            pendingRunJson: null,
            revision: 0,
            updatedAt: now,
            sessionRole: input.role,
            parentSessionId: input.parentSessionId ?? null,
            rootRunGroupId: input.rootRunGroupId ?? null,
            executorKind: input.executorKind,
            permissionCeiling: input.permissionCeiling,
            worktreeId: input.worktreeId ?? null,
            environmentId,
            interactionMode: input.interactionMode ?? 'default',
            providerOptionsJson: JSON.stringify(input.providerOptions ?? {}),
            providerInstanceId: input.providerInstanceId ?? null
          })
        } else {
          const workspaceOwnsTurn = Boolean(existingWs[0].activeTurnId)
          await tx
            .update(conversationWorkspaces)
            .set({
              settingsJson,
              ...(!workspaceOwnsTurn && input.state !== undefined
                ? { status: toCanonicalWorkspaceStatus(input.state) }
                : {}),
              ...(!workspaceOwnsTurn && input.activeRunId !== undefined
                ? { runId: input.activeRunId }
                : {}),
              updatedAt: now,
              sessionRole: input.role,
              parentSessionId:
                input.parentSessionId !== undefined
                  ? input.parentSessionId
                  : existingWs[0].parentSessionId,
              rootRunGroupId:
                input.rootRunGroupId !== undefined
                  ? input.rootRunGroupId
                  : existingWs[0].rootRunGroupId,
              executorKind: input.executorKind,
              permissionCeiling: input.permissionCeiling,
              worktreeId:
                input.worktreeId !== undefined ? input.worktreeId : existingWs[0].worktreeId,
              environmentId,
              ...(input.interactionMode !== undefined
                ? { interactionMode: input.interactionMode }
                : {}),
              ...(input.providerOptions !== undefined
                ? { providerOptionsJson: JSON.stringify(input.providerOptions) }
                : {}),
              ...(input.providerInstanceId !== undefined
                ? { providerInstanceId: input.providerInstanceId }
                : {})
            })
            .where(eq(conversationWorkspaces.conversationId, sessionId))
        }
      })

      const saved = await this.getSessionRecord(sessionId)
      return saved!
    })
  }

  async getSessionRecord(sessionId: string): Promise<StoredOrchestrationSession | null> {
    const db = this.requireDb()
    const rows = await db
      .select({
        conv: conversations,
        ws: conversationWorkspaces
      })
      .from(conversationWorkspaces)
      .innerJoin(conversations, eq(conversations.id, conversationWorkspaces.conversationId))
      .where(eq(conversationWorkspaces.conversationId, sessionId))
      .limit(1)
    const row = rows[0]
    return row ? mapSessionRow(row.conv, row.ws) : null
  }

  async getSessionRecordsByIds(
    sessionIds: readonly string[]
  ): Promise<Map<string, StoredOrchestrationSession>> {
    const uniqueIds = Array.from(
      new Set(sessionIds.map((id) => id.trim()).filter((id) => id.length > 0))
    )
    const byId = new Map<string, StoredOrchestrationSession>()
    if (uniqueIds.length === 0) return byId
    const db = this.requireDb()
    for (let i = 0; i < uniqueIds.length; i += 400) {
      const chunk = uniqueIds.slice(i, i + 400)
      const rows = await db
        .select({
          conv: conversations,
          ws: conversationWorkspaces
        })
        .from(conversationWorkspaces)
        .innerJoin(conversations, eq(conversations.id, conversationWorkspaces.conversationId))
        .where(inArray(conversationWorkspaces.conversationId, chunk))
      for (const row of rows) {
        const mapped = mapSessionRow(row.conv, row.ws)
        byId.set(mapped.sessionId, mapped)
      }
    }
    return byId
  }

  async updateSessionMetadata(
    sessionId: string,
    patch: UpdateOrchestrationSessionPatch
  ): Promise<StoredOrchestrationSession | null> {
    const now = this.clock.now()
    return await this.scheduleWrite('session-orchestration:update-session', async () => {
      const db = this.requireDb()
      return await db.transaction(async (tx) => {
        const existingWsRows = await tx
          .select()
          .from(conversationWorkspaces)
          .where(eq(conversationWorkspaces.conversationId, sessionId))
          .limit(1)
        const existingWs = existingWsRows[0]
        if (!existingWs) return null

        if (patch.title !== undefined) {
          await tx
            .update(conversations)
            .set({ title: patch.title, updatedAt: now })
            .where(eq(conversations.id, sessionId))
        }

        const wsUpdates: Partial<typeof conversationWorkspaces.$inferInsert> = {
          updatedAt: now
        }
        if (
          patch.executorProfileId !== undefined ||
          patch.model !== undefined ||
          patch.reasoningEffort !== undefined
        ) {
          wsUpdates.settingsJson = buildStrictWorkspaceSettingsJson(existingWs.settingsJson, {
            profileId: patch.executorProfileId,
            model: patch.model,
            reasoningEffort: patch.reasoningEffort
          })
        }
        if (patch.role !== undefined) wsUpdates.sessionRole = patch.role
        if (patch.parentSessionId !== undefined) wsUpdates.parentSessionId = patch.parentSessionId
        if (patch.rootRunGroupId !== undefined) wsUpdates.rootRunGroupId = patch.rootRunGroupId
        if (patch.executorKind !== undefined) wsUpdates.executorKind = patch.executorKind
        if (patch.permissionCeiling !== undefined) {
          wsUpdates.permissionCeiling = patch.permissionCeiling
        }
        if (patch.worktreeId !== undefined) wsUpdates.worktreeId = patch.worktreeId
        if (patch.environmentId !== undefined) wsUpdates.environmentId = patch.environmentId
        if (patch.pinned !== undefined) wsUpdates.pinned = patch.pinned
        if (patch.settled !== undefined) wsUpdates.settled = patch.settled
        if (patch.archived !== undefined) wsUpdates.archived = patch.archived
        if (patch.unread !== undefined) wsUpdates.unread = patch.unread
        if (patch.snoozedUntil !== undefined) wsUpdates.snoozedUntil = patch.snoozedUntil
        if (patch.pendingSettleOnTurnEnd !== undefined) {
          wsUpdates.pendingSettleOnTurnEnd = patch.pendingSettleOnTurnEnd
        }
        if (patch.interactionMode !== undefined) wsUpdates.interactionMode = patch.interactionMode
        if (patch.providerOptions !== undefined) {
          wsUpdates.providerOptionsJson = JSON.stringify(patch.providerOptions)
        }
        if (patch.providerInstanceId !== undefined) {
          wsUpdates.providerInstanceId = patch.providerInstanceId
        }
        // ConversationWorkspaceService is the sole writer of `status` and `runId` while a turn
        // is active (`activeTurnId !== null`). Only update them when idle / unmanaged.
        const workspaceOwnsTurn = Boolean(existingWs.activeTurnId)
        if (!workspaceOwnsTurn) {
          if (patch.state !== undefined) {
            wsUpdates.status = toCanonicalWorkspaceStatus(patch.state)
          }
          if (patch.activeRunId !== undefined) {
            wsUpdates.runId = patch.activeRunId
          }
        }

        await tx
          .update(conversationWorkspaces)
          .set(wsUpdates)
          .where(eq(conversationWorkspaces.conversationId, sessionId))

        const refreshed = await tx
          .select({
            conv: conversations,
            ws: conversationWorkspaces
          })
          .from(conversationWorkspaces)
          .innerJoin(conversations, eq(conversations.id, conversationWorkspaces.conversationId))
          .where(eq(conversationWorkspaces.conversationId, sessionId))
          .limit(1)
        const row = refreshed[0]
        return row ? mapSessionRow(row.conv, row.ws) : null
      })
    })
  }

  async listSessionRecords(
    filter: OrchestrationListSessionsRequest & {
      offset?: number
      unbounded?: boolean
      statuses?: readonly string[]
      allowedPermissionCeilings?: readonly SessionPermissionLevel[]
    } = {}
  ): Promise<StoredOrchestrationSession[]> {
    const db = this.requireDb()
    const conditions: SQL[] = []
    if (filter.allowedPermissionCeilings) {
      if (filter.allowedPermissionCeilings.length === 0) return []
      conditions.push(
        inArray(conversationWorkspaces.permissionCeiling, [...filter.allowedPermissionCeilings])
      )
    }
    if (filter.projectId !== undefined) {
      conditions.push(
        filter.projectId === null
          ? isNull(conversations.projectId)
          : eq(conversations.projectId, filter.projectId)
      )
    }
    if (filter.rootRunGroupId) {
      conditions.push(eq(conversationWorkspaces.rootRunGroupId, filter.rootRunGroupId))
    }
    if (filter.parentSessionId) {
      conditions.push(eq(conversationWorkspaces.parentSessionId, filter.parentSessionId))
    }
    if (filter.role) {
      conditions.push(eq(conversationWorkspaces.sessionRole, filter.role))
    }
    if (filter.environmentId) {
      conditions.push(eq(conversationWorkspaces.environmentId, filter.environmentId))
    }
    if (filter.includeSubagents === false) {
      conditions.push(inArray(conversationWorkspaces.sessionRole, ['lead', 'peer']))
    }
    if (filter.status) {
      if (filter.status === 'working') {
        conditions.push(
          or(
            eq(conversationWorkspaces.status, 'working'),
            eq(conversationWorkspaces.status, 'running')
          )!
        )
      } else if (filter.status === 'waiting_human') {
        conditions.push(
          or(
            eq(conversationWorkspaces.status, 'waiting_human'),
            eq(conversationWorkspaces.status, 'pending_approval')
          )!
        )
      } else if (filter.status === 'completed' || filter.status === 'handed_off') {
        conditions.push(
          or(
            eq(conversationWorkspaces.status, filter.status),
            eq(conversationWorkspaces.status, 'idle')
          )!
        )
      } else {
        conditions.push(eq(conversationWorkspaces.status, filter.status))
      }
    }
    if (filter.statuses && filter.statuses.length > 0) {
      conditions.push(inArray(conversationWorkspaces.status, [...filter.statuses]))
    }
    if (filter.includeArchived !== true) {
      conditions.push(eq(conversationWorkspaces.archived, false))
    }
    if (typeof filter.settled === 'boolean') {
      conditions.push(eq(conversationWorkspaces.settled, filter.settled))
    }
    const nowMs = this.clock.now()
    if (filter.snoozed === true) {
      conditions.push(
        and(
          isNotNull(conversationWorkspaces.snoozedUntil),
          gt(conversationWorkspaces.snoozedUntil, nowMs)
        )!
      )
    } else if (filter.snoozed === false) {
      conditions.push(
        or(
          isNull(conversationWorkspaces.snoozedUntil),
          lte(conversationWorkspaces.snoozedUntil, nowMs)
        )!
      )
    }

    const baseQuery = db
      .select({
        conv: conversations,
        ws: conversationWorkspaces
      })
      .from(conversationWorkspaces)
      .innerJoin(conversations, eq(conversations.id, conversationWorkspaces.conversationId))

    if (filter.unbounded) {
      const rows =
        conditions.length > 0
          ? await baseQuery
              .where(and(...conditions))
              .orderBy(desc(conversationWorkspaces.updatedAt), asc(conversations.id))
          : await baseQuery.orderBy(desc(conversationWorkspaces.updatedAt), asc(conversations.id))
      return rows.map((row) => mapSessionRow(row.conv, row.ws))
    }

    const limit = normalizeLimit(filter.limit, 100, 500)
    const offset =
      typeof filter.offset === 'number' && Number.isFinite(filter.offset) && filter.offset > 0
        ? Math.floor(filter.offset)
        : 0

    const rows =
      conditions.length > 0
        ? await baseQuery
            .where(and(...conditions))
            .orderBy(desc(conversationWorkspaces.updatedAt), asc(conversations.id))
            .limit(limit)
            .offset(offset)
        : await baseQuery
            .orderBy(desc(conversationWorkspaces.updatedAt), asc(conversations.id))
            .limit(limit)
            .offset(offset)

    return rows.map((row) => mapSessionRow(row.conv, row.ws))
  }

  async listProjects(): Promise<OrchestrationProjectSummary[]> {
    const db = this.requireDb()
    const rows = await db
      .select({
        id: projects.id,
        name: projects.name,
        rootPath: projects.rootPath,
        activeSessionCount: sql<number>`coalesce(sum(case when ${conversationWorkspaces.status} in ('running', 'pending_approval') then 1 else 0 end), 0)`
      })
      .from(projects)
      .leftJoin(conversations, eq(conversations.projectId, projects.id))
      .leftJoin(conversationWorkspaces, eq(conversationWorkspaces.conversationId, conversations.id))
      .where(eq(projects.archived, false))
      .groupBy(projects.id, projects.name, projects.rootPath)
      .orderBy(asc(projects.name), asc(projects.id))
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      rootPath: row.rootPath,
      activeSessionCount: Number(row.activeSessionCount ?? 0)
    }))
  }

  async searchSessionRecords(
    query: string,
    filter: SessionSearchFilter = {}
  ): Promise<StoredOrchestrationSession[]> {
    const db = this.requireDb()
    const needle = query.trim()
    if (!needle) return []
    const escapedNeedle = escapeLikePattern(needle)
    const conditions: SQL[] = [
      inArray(conversationWorkspaces.status, [
        'idle',
        'running',
        'pending_approval',
        'working',
        'waiting_human'
      ]),
      or(
        sql`${conversations.title} LIKE ${`%${escapedNeedle}%`} ESCAPE '\\'`,
        sql`${projects.name} LIKE ${`%${escapedNeedle}%`} ESCAPE '\\'`
      )!
    ]
    if (filter.allowedPermissionCeilings) {
      if (filter.allowedPermissionCeilings.length === 0) return []
      conditions.push(
        inArray(conversationWorkspaces.permissionCeiling, [...filter.allowedPermissionCeilings])
      )
    }
    if (filter.projectId !== undefined) {
      conditions.push(
        filter.projectId === null
          ? isNull(conversations.projectId)
          : eq(conversations.projectId, filter.projectId)
      )
    }
    if (filter.environmentId) {
      conditions.push(eq(conversationWorkspaces.environmentId, filter.environmentId))
    }
    if (filter.includeSubagents !== true) {
      conditions.push(inArray(conversationWorkspaces.sessionRole, ['lead', 'peer']))
    }
    const offset =
      typeof filter.offset === 'number' && Number.isFinite(filter.offset) && filter.offset > 0
        ? Math.floor(filter.offset)
        : 0
    const rows = await db
      .select({ conv: conversations, ws: conversationWorkspaces, projectName: projects.name })
      .from(conversationWorkspaces)
      .innerJoin(conversations, eq(conversations.id, conversationWorkspaces.conversationId))
      .leftJoin(projects, eq(projects.id, conversations.projectId))
      .where(and(...conditions))
      .orderBy(desc(conversationWorkspaces.updatedAt), asc(conversations.id))
      .limit(normalizeLimit(filter.limit, 50, 200))
      .offset(offset)
    const seen = new Set<string>()
    return rows
      .map((row) => mapSessionRow(row.conv, row.ws, row.projectName))
      .filter((session) => !seen.has(session.sessionId) && seen.add(session.sessionId))
  }

  async listConversationMessages(
    sessionId: string,
    checkpointSeqOrOptions?: number | { checkpointSeq?: number; limitRecent?: number }
  ): Promise<StoredSessionMessage[]> {
    const db = this.requireDb()
    const checkpointSeq =
      typeof checkpointSeqOrOptions === 'number'
        ? checkpointSeqOrOptions
        : checkpointSeqOrOptions?.checkpointSeq
    const limitRecent =
      typeof checkpointSeqOrOptions === 'object' &&
      checkpointSeqOrOptions !== null &&
      typeof checkpointSeqOrOptions.limitRecent === 'number' &&
      Number.isFinite(checkpointSeqOrOptions.limitRecent) &&
      checkpointSeqOrOptions.limitRecent > 0
        ? Math.min(500, Math.floor(checkpointSeqOrOptions.limitRecent))
        : undefined
    const condition =
      typeof checkpointSeq === 'number' && Number.isFinite(checkpointSeq)
        ? and(
            eq(conversationMessages.conversationId, sessionId),
            lte(conversationMessages.seq, Math.floor(checkpointSeq))
          )
        : eq(conversationMessages.conversationId, sessionId)

    const rows =
      limitRecent !== undefined
        ? (
            await db
              .select()
              .from(conversationMessages)
              .where(condition)
              .orderBy(desc(conversationMessages.seq))
              .limit(limitRecent)
          ).reverse()
        : await db
            .select()
            .from(conversationMessages)
            .where(condition)
            .orderBy(asc(conversationMessages.seq))

    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversationId,
      role: row.role === 'assistant' ? 'assistant' : 'user',
      content: row.content,
      status: row.status === 'streaming' || row.status === 'failed' ? row.status : 'complete',
      meta: parseJsonSafe<Record<string, unknown> | null>(row.meta, null),
      seq: row.seq,
      createdAt: row.createdAt
    }))
  }

  async appendConversationMessage(
    sessionId: string,
    message: {
      id?: string
      role: 'user' | 'assistant'
      content: string
      status?: 'complete' | 'streaming' | 'failed'
      meta?: Record<string, unknown>
    }
  ): Promise<StoredSessionMessage> {
    const now = this.clock.now()
    const id = message.id?.trim() || `msg_${randomUUID()}`

    return await this.scheduleWrite('session-orchestration:append-message', async () => {
      const db = this.requireDb()
      const maxRows = await db
        .select({ maxSeq: sql<number>`coalesce(max(${conversationMessages.seq}), -1)` })
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, sessionId))
      const nextSeq = Number(maxRows[0]?.maxSeq ?? -1) + 1

      await db.insert(conversationMessages).values({
        id,
        conversationId: sessionId,
        role: message.role,
        content: message.content,
        status: message.status ?? 'complete',
        meta: message.meta ? JSON.stringify(message.meta) : null,
        seq: nextSeq,
        createdAt: now
      })

      await db.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, sessionId))

      return {
        id,
        conversationId: sessionId,
        role: message.role,
        content: message.content,
        status: message.status ?? 'complete',
        meta: message.meta ?? null,
        seq: nextSeq,
        createdAt: now
      }
    })
  }

  async copyConversationMessagesForFork(
    sourceSessionId: string,
    targetSessionId: string,
    checkpointSeq?: number
  ): Promise<number> {
    const sourceMessages = await this.listConversationMessages(sourceSessionId, checkpointSeq)
    if (sourceMessages.length === 0) return 0

    return await this.scheduleWrite('session-orchestration:fork-messages', async () => {
      const db = this.requireDb()
      await db.insert(conversationMessages).values(
        sourceMessages.map((msg, index) => ({
          id: `fork_${index}_${randomUUID().slice(0, 8)}`,
          conversationId: targetSessionId,
          role: msg.role,
          content: msg.content,
          status: msg.status,
          meta: msg.meta ? JSON.stringify(msg.meta) : null,
          seq: index,
          createdAt: msg.createdAt
        }))
      )
      return sourceMessages.length
    })
  }

  // ===========================================================================
  // orchestration_context_transfers & anchor resolution (L005)
  // ===========================================================================

  async recordContextTransfer(input: {
    id?: string
    action: OrchestrationTransferAction
    sourceSessionId: string
    targetSessionId: string
    sourcePoint?: OrchestrationTransferSourcePoint | null
    checkpointSeq?: number | null
    status?: 'completed' | 'failed'
    summary?: string | null
    artifactIds?: string[]
  }): Promise<OrchestrationContextTransferRecord> {
    const id = input.id?.trim() || `xfer_${randomUUID()}`
    const now = this.clock.now()
    const summary = input.summary
      ? redactOrchestrationText(input.summary, this.getSecrets()).text
      : null
    const artifactIds = input.artifactIds ?? []
    const status = input.status ?? 'completed'
    return await this.scheduleWrite('session-orchestration:record-transfer', async () => {
      const db = this.requireDb()
      await db.insert(orchestrationContextTransfers).values({
        id,
        action: input.action,
        sourceSessionId: input.sourceSessionId,
        targetSessionId: input.targetSessionId,
        sourcePointJson: input.sourcePoint ? JSON.stringify(input.sourcePoint) : null,
        checkpointSeq: input.checkpointSeq ?? null,
        status,
        summary,
        artifactIdsJson: JSON.stringify(artifactIds),
        createdAt: now
      })
      return {
        id,
        action: input.action,
        sourceSessionId: input.sourceSessionId,
        targetSessionId: input.targetSessionId,
        sourcePoint: input.sourcePoint ?? null,
        checkpointSeq: input.checkpointSeq ?? null,
        status,
        summary,
        artifactIds,
        createdAt: now
      }
    })
  }

  async listContextTransfers(
    sessionId: string,
    limit = 50
  ): Promise<OrchestrationContextTransferRecord[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationContextTransfers)
      .where(
        or(
          eq(orchestrationContextTransfers.sourceSessionId, sessionId),
          eq(orchestrationContextTransfers.targetSessionId, sessionId)
        )
      )
      .orderBy(desc(orchestrationContextTransfers.createdAt))
      .limit(normalizeLimit(limit, 50, 200))
    return rows.map((row) => ({
      id: row.id,
      action: row.action as OrchestrationTransferAction,
      sourceSessionId: row.sourceSessionId,
      targetSessionId: row.targetSessionId,
      sourcePoint: parseJsonSafe<OrchestrationTransferSourcePoint | null>(
        row.sourcePointJson,
        null
      ),
      checkpointSeq: row.checkpointSeq ?? null,
      status: row.status === 'failed' ? 'failed' : 'completed',
      summary: row.summary ?? null,
      artifactIds: parseStringArrayJson(row.artifactIdsJson),
      createdAt: row.createdAt
    }))
  }

  async resolveTransferAnchorSeq(
    sessionId: string,
    sourcePoint: OrchestrationTransferSourcePoint
  ): Promise<{ checkpointSeq: number | null; anchorMessageId: string | null }> {
    const messages = await this.listConversationMessages(sessionId)
    if (messages.length === 0) {
      return { checkpointSeq: null, anchorMessageId: null }
    }

    if (sourcePoint.type === 'latest_stable') {
      for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
        const msg = messages[idx]!
        if (msg.role === 'assistant' && msg.status === 'complete') {
          return { checkpointSeq: msg.seq, anchorMessageId: msg.id }
        }
      }
      const lastComplete = [...messages].reverse().find((m) => m.status === 'complete')
      return lastComplete
        ? { checkpointSeq: lastComplete.seq, anchorMessageId: lastComplete.id }
        : { checkpointSeq: null, anchorMessageId: null }
    }

    if (sourcePoint.type === 'run') {
      const targetRunId = sourcePoint.runId?.trim()
      if (!targetRunId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'sourcePoint.runId is required when sourcePoint.type is "run"'
        )
      }
      for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
        const msg = messages[idx]!
        const metaRunId = typeof msg.meta?.runId === 'string' ? msg.meta.runId : null
        const metaTurnId = typeof msg.meta?.turnId === 'string' ? msg.meta.turnId : null
        if (
          msg.status === 'complete' &&
          (metaRunId === targetRunId || metaTurnId === targetRunId)
        ) {
          return { checkpointSeq: msg.seq, anchorMessageId: msg.id }
        }
      }
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `No completed message found for run '${targetRunId}' in session '${sessionId}'`
      )
    }

    if (sourcePoint.type === 'checkpoint') {
      const checkpointId = sourcePoint.checkpointId?.trim()
      if (!checkpointId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'sourcePoint.checkpointId is required when sourcePoint.type is "checkpoint"'
        )
      }
      const directMsg = messages.find((m) => m.id === checkpointId && m.status === 'complete')
      if (directMsg) {
        return { checkpointSeq: directMsg.seq, anchorMessageId: directMsg.id }
      }
      const db = this.requireDb()
      const reviews = await db
        .select()
        .from(conversationFileReviews)
        .where(
          and(
            eq(conversationFileReviews.conversationId, sessionId),
            eq(conversationFileReviews.id, checkpointId)
          )
        )
        .limit(1)
      const review = reviews[0]
      if (review) {
        for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
          const msg = messages[idx]!
          const metaRunId = typeof msg.meta?.runId === 'string' ? msg.meta.runId : null
          const metaTurnId = typeof msg.meta?.turnId === 'string' ? msg.meta.turnId : null
          if (
            msg.status === 'complete' &&
            (metaRunId === review.runId || metaTurnId === review.turnId)
          ) {
            return { checkpointSeq: msg.seq, anchorMessageId: msg.id }
          }
        }
      }
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Checkpoint '${checkpointId}' was not found in session '${sessionId}'`
      )
    }

    return { checkpointSeq: null, anchorMessageId: null }
  }

  async getConversationAttachment(attachmentId: string): Promise<{
    id: string
    conversationId: string
    relativePath: string
    mimeType: string
    name: string | null
    size: number
    createdAt: number
  } | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(conversationAttachments)
      .where(eq(conversationAttachments.id, attachmentId))
      .limit(1)
    return rows[0] ?? null
  }

  // ===========================================================================
  // orchestration_output_contracts (L024 durable output schema & submissions)
  // ===========================================================================

  async upsertOutputContract(input: {
    id?: string
    sessionId: string
    runId?: string | null
    taskId?: string | null
    schema: Record<string, unknown>
    submitted?: unknown | null
    accepted?: boolean
  }): Promise<OrchestrationOutputContractRecord> {
    const baseNow = this.clock.now()
    const redactedSubmitted =
      input.submitted !== undefined && input.submitted !== null
        ? redactOrchestrationValue(input.submitted, this.getSecrets()).value
        : null
    return await this.scheduleWrite('session-orchestration:upsert-output-contract', async () => {
      const db = this.requireDb()
      const latestForSession = await db
        .select({ updatedAt: orchestrationOutputContracts.updatedAt })
        .from(orchestrationOutputContracts)
        .where(eq(orchestrationOutputContracts.sessionId, input.sessionId))
        .orderBy(desc(orchestrationOutputContracts.updatedAt))
        .limit(1)
      // Strictly monotonic `updatedAt` per session so same-ms successor runs never tie in `ORDER BY updated_at DESC`.
      const now =
        latestForSession[0] && latestForSession[0].updatedAt >= baseNow
          ? latestForSession[0].updatedAt + 1
          : baseNow
      const existing = input.id
        ? await db
            .select()
            .from(orchestrationOutputContracts)
            .where(eq(orchestrationOutputContracts.id, input.id))
            .limit(1)
        : input.runId
          ? await db
              .select()
              .from(orchestrationOutputContracts)
              .where(
                and(
                  eq(orchestrationOutputContracts.sessionId, input.sessionId),
                  eq(orchestrationOutputContracts.runId, input.runId)
                )
              )
              .limit(1)
          : await db
              .select()
              .from(orchestrationOutputContracts)
              .where(eq(orchestrationOutputContracts.sessionId, input.sessionId))
              .orderBy(desc(orchestrationOutputContracts.updatedAt))
              .limit(1)

      if (existing[0] && (input.id || !existing[0].accepted || input.accepted)) {
        const targetId = existing[0].id
        await db
          .update(orchestrationOutputContracts)
          .set({
            ...(input.runId !== undefined ? { runId: input.runId } : {}),
            ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
            schemaJson: JSON.stringify(input.schema),
            submittedJson:
              redactedSubmitted !== null
                ? JSON.stringify(redactedSubmitted)
                : existing[0].submittedJson,
            accepted: input.accepted ?? existing[0].accepted,
            updatedAt: now
          })
          .where(eq(orchestrationOutputContracts.id, targetId))
        return {
          id: targetId,
          sessionId: input.sessionId,
          runId: input.runId !== undefined ? input.runId : existing[0].runId,
          taskId: input.taskId !== undefined ? input.taskId : existing[0].taskId,
          schema: input.schema,
          submitted:
            redactedSubmitted !== null
              ? redactedSubmitted
              : parseJsonSafe<unknown | null>(existing[0].submittedJson, null),
          accepted: input.accepted ?? existing[0].accepted,
          createdAt: existing[0].createdAt,
          updatedAt: now
        }
      }

      const id = input.id?.trim() || `out_${randomUUID()}`
      await db.insert(orchestrationOutputContracts).values({
        id,
        sessionId: input.sessionId,
        runId: input.runId ?? null,
        taskId: input.taskId ?? null,
        schemaJson: JSON.stringify(input.schema),
        submittedJson: redactedSubmitted !== null ? JSON.stringify(redactedSubmitted) : null,
        accepted: input.accepted ?? false,
        createdAt: now,
        updatedAt: now
      })
      return {
        id,
        sessionId: input.sessionId,
        runId: input.runId ?? null,
        taskId: input.taskId ?? null,
        schema: input.schema,
        submitted: redactedSubmitted,
        accepted: input.accepted ?? false,
        createdAt: now,
        updatedAt: now
      }
    })
  }

  async getLatestOutputContract(
    sessionId: string,
    runId?: string | null
  ): Promise<OrchestrationOutputContractRecord | null> {
    const db = this.requireDb()
    const rows = runId
      ? await db
          .select()
          .from(orchestrationOutputContracts)
          .where(
            and(
              eq(orchestrationOutputContracts.sessionId, sessionId),
              eq(orchestrationOutputContracts.runId, runId)
            )
          )
          .orderBy(desc(orchestrationOutputContracts.updatedAt))
          .limit(1)
      : await db
          .select()
          .from(orchestrationOutputContracts)
          .where(eq(orchestrationOutputContracts.sessionId, sessionId))
          .orderBy(desc(orchestrationOutputContracts.updatedAt))
          .limit(1)
    const row = rows[0]
    if (!row) return null
    return {
      id: row.id,
      sessionId: row.sessionId,
      runId: row.runId ?? null,
      taskId: row.taskId ?? null,
      schema: parseJsonSafe<Record<string, unknown>>(row.schemaJson, {}),
      submitted: parseJsonSafe<unknown | null>(row.submittedJson, null),
      accepted: Boolean(row.accepted),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    }
  }

  // ===========================================================================
  // orchestration_session_worktrees (L010 multi-repo worktree bindings)
  // ===========================================================================

  async saveSessionWorktrees(
    sessionId: string,
    records: readonly OrchestrationSessionWorktreeRecord[]
  ): Promise<void> {
    if (records.length === 0) return
    await this.scheduleWrite('session-orchestration:save-session-worktrees', async () => {
      const db = this.requireDb()
      await db.transaction(async (tx) => {
        for (const record of records) {
          await tx
            .insert(orchestrationSessionWorktrees)
            .values({
              sessionId,
              repoRoot: record.repoRoot,
              worktreeId: record.worktreeId,
              worktreePath: record.worktreePath,
              branch: record.branch,
              primaryFlag: record.primaryFlag,
              createdAt: record.createdAt
            })
            .onConflictDoUpdate({
              target: [
                orchestrationSessionWorktrees.sessionId,
                orchestrationSessionWorktrees.repoRoot
              ],
              set: {
                worktreeId: record.worktreeId,
                worktreePath: record.worktreePath,
                branch: record.branch,
                primaryFlag: record.primaryFlag
              }
            })
        }
      })
    })
  }

  async listSessionWorktrees(sessionId: string): Promise<OrchestrationSessionWorktreeRecord[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationSessionWorktrees)
      .where(eq(orchestrationSessionWorktrees.sessionId, sessionId))
      .orderBy(
        desc(orchestrationSessionWorktrees.primaryFlag),
        asc(orchestrationSessionWorktrees.repoRoot)
      )
    return rows.map((row) => ({
      sessionId: row.sessionId,
      repoRoot: row.repoRoot,
      worktreeId: row.worktreeId,
      worktreePath: row.worktreePath,
      branch: row.branch,
      primaryFlag: Boolean(row.primaryFlag),
      createdAt: row.createdAt
    }))
  }

  async deleteSessionWorktree(sessionId: string, worktreeId: string): Promise<void> {
    await this.scheduleWrite('session-orchestration:delete-session-worktree', async () => {
      const db = this.requireDb()
      await db
        .delete(orchestrationSessionWorktrees)
        .where(
          and(
            eq(orchestrationSessionWorktrees.sessionId, sessionId),
            eq(orchestrationSessionWorktrees.worktreeId, worktreeId)
          )
        )
    })
  }

  // ===========================================================================
  // orchestration_run_group_budgets (L022 durable RunGroup budget & cost ledger)
  // ===========================================================================

  async upsertRunGroupBudget(
    runGroupId: string,
    state: PersistedRunGroupBudgetState
  ): Promise<void> {
    const normalizedId = runGroupId.trim()
    if (!normalizedId) return
    const updatedAt =
      typeof state.updatedAt === 'number' && Number.isFinite(state.updatedAt)
        ? Math.floor(state.updatedAt)
        : this.clock.now()
    await this.scheduleWrite('session-orchestration:upsert-budget', async () => {
      const db = this.requireDb()
      await db
        .insert(orchestrationRunGroupBudgets)
        .values({
          runGroupId: normalizedId,
          epoch: Math.max(0, Math.floor(state.epoch ?? 0)),
          autoTurnCount: Math.max(0, Math.floor(state.autoTurnsWithoutHuman ?? 0)),
          pingPongJson: '{}',
          policyJson: JSON.stringify(state.policy),
          totalInputTokens: Math.max(0, Math.floor(state.totalInputTokens ?? 0)),
          totalOutputTokens: Math.max(0, Math.floor(state.totalOutputTokens ?? 0)),
          estimatedCostUsd: Number(state.estimatedCostUsd ?? 0),
          maxTokens: state.maxTokens ?? null,
          maxCostUsd: state.maxCostUsd ?? null,
          updatedAt
        })
        .onConflictDoUpdate({
          target: orchestrationRunGroupBudgets.runGroupId,
          set: {
            epoch: Math.max(0, Math.floor(state.epoch ?? 0)),
            autoTurnCount: Math.max(0, Math.floor(state.autoTurnsWithoutHuman ?? 0)),
            policyJson: JSON.stringify(state.policy),
            totalInputTokens: Math.max(0, Math.floor(state.totalInputTokens ?? 0)),
            totalOutputTokens: Math.max(0, Math.floor(state.totalOutputTokens ?? 0)),
            estimatedCostUsd: Number(state.estimatedCostUsd ?? 0),
            maxTokens: state.maxTokens ?? null,
            maxCostUsd: state.maxCostUsd ?? null,
            updatedAt
          }
        })
    })
  }

  async listRunGroupBudgets(): Promise<Record<string, PersistedRunGroupBudgetState>> {
    const db = this.requireDb()
    const rows = await db.select().from(orchestrationRunGroupBudgets)
    const result: Record<string, PersistedRunGroupBudgetState> = {}
    for (const row of rows) {
      const policy = parseJsonSafe<PersistedRunGroupBudgetState['policy'] | null>(
        row.policyJson,
        null
      )
      if (!policy) continue
      result[row.runGroupId] = {
        epoch: row.epoch,
        autoTurnsWithoutHuman: row.autoTurnCount,
        policy,
        totalInputTokens: row.totalInputTokens,
        totalOutputTokens: row.totalOutputTokens,
        estimatedCostUsd: row.estimatedCostUsd,
        maxTokens: row.maxTokens ?? null,
        maxCostUsd: row.maxCostUsd ?? null,
        updatedAt: row.updatedAt
      }
    }
    return result
  }

  async clearAllOrchestrationData(): Promise<void> {
    await this.scheduleWrite('session-orchestration:clear-all', async () => {
      const db = this.requireDb()
      await db.transaction(async (tx) => {
        await tx.delete(orchestrationTasks)
        await tx.delete(orchestrationInboxItems)
        await tx.delete(orchestrationBoardItems)
        await tx.delete(orchestrationArtifacts)
        await tx.delete(orchestrationContextTransfers)
        await tx.delete(orchestrationSessionWorktrees)
        await tx.delete(orchestrationOutputContracts)
        await tx.delete(orchestrationRunGroupBudgets)
        await tx.delete(orchestrationSchedules)
        await tx.delete(orchestrationWebhookDeliveries)
      })
    })
  }
}
