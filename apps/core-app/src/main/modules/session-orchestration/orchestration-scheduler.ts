import type { MainDatabase } from '../../db/db-write'
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import {
  clampPermissionCeiling,
  comparePermissionLevel,
  isSessionPermissionLevel,
  SessionOrchestrationErrorCode,
  type OrchestrationScheduleDeleteRequest,
  type OrchestrationScheduleDeleteResult,
  type OrchestrationScheduleListRequest,
  type OrchestrationScheduleListResult,
  type OrchestrationScheduleRecord,
  type OrchestrationScheduleRunNowRequest,
  type OrchestrationScheduleRunNowResult,
  type OrchestrationScheduleSpec,
  type OrchestrationScheduleType,
  type OrchestrationScheduleUpsertRequest,
  type OrchestrationScheduleUpsertResult,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import { orchestrationSchedules } from '../../db/schema'
import {
  redactOrchestrationText,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'
import {
  assertMonotonicPermissionCeiling,
  DEFAULT_PI_EXECUTOR_PROFILE_ID,
  type SessionBusService
} from './session-bus-service'

const MIN_INTERVAL_SECONDS = 60
const MAX_FIXED_TIME_SCAN_DAYS = 14
const MAX_TIMER_DELAY_MS = 2_147_483_647 // 32-bit signed setTimeout ceiling (~24.8 days)

export interface OrchestrationSchedulerOptions {
  getDb: () => MainDatabase | null
  scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
  sessionBus: SessionBusService
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
  /** Base loopback/relay URL prefix for newly generated webhook URLs (shown once on creation). */
  getWebhookBaseUrl?: () => string
  /** Optional custom timer hooks for deterministic virtual-clock unit tests. */
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void
  onScheduleTriggered?: (event: {
    schedule: OrchestrationScheduleRecord
    sessionId: string
    runId: string | null
    triggeredAt: number
  }) => void
}

function parseTimeOfDay(timeOfDay: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeOfDay.trim())
  if (!match) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Invalid fixed_time timeOfDay '${timeOfDay}' (expected HH:MM)`
    )
  }
  const hour = Number.parseInt(match[1]!, 10)
  const minute = Number.parseInt(match[2]!, 10)
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Out-of-range fixed_time timeOfDay '${timeOfDay}'`
    )
  }
  return { hour, minute }
}

/**
 * Validates an `OrchestrationScheduleSpec` and computes the next epoch-ms fire time
 * strictly after `fromMs` (or `null` for webhook triggers and already-passed `once` triggers).
 */
export function validateAndComputeNextScheduleFire(
  spec: OrchestrationScheduleSpec,
  fromMs: number
): number | null {
  if (!spec || typeof spec !== 'object' || typeof spec.type !== 'string') {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      'schedule spec object with valid type is required'
    )
  }

  if (spec.type === 'interval') {
    if (
      typeof spec.intervalSeconds !== 'number' ||
      !Number.isFinite(spec.intervalSeconds) ||
      spec.intervalSeconds < MIN_INTERVAL_SECONDS
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `interval schedule requires intervalSeconds >= ${MIN_INTERVAL_SECONDS}`
      )
    }
    return fromMs + Math.floor(spec.intervalSeconds) * 1000
  }

  if (spec.type === 'once') {
    if (typeof spec.runAt !== 'number' || !Number.isFinite(spec.runAt) || spec.runAt <= 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'once schedule requires a positive epoch-ms runAt timestamp'
      )
    }
    return Math.floor(spec.runAt)
  }

  if (spec.type === 'fixed_time') {
    const { hour, minute } = parseTimeOfDay(spec.timeOfDay)
    const offsetMinutes =
      typeof spec.timezoneOffsetMinutes === 'number' && Number.isFinite(spec.timezoneOffsetMinutes)
        ? Math.floor(spec.timezoneOffsetMinutes)
        : 0
    const allowedDays =
      Array.isArray(spec.weekdays) && spec.weekdays.length > 0
        ? new Set(
            spec.weekdays.map((d) => {
              if (!Number.isInteger(d) || d < 0 || d > 6) {
                throw new SessionOrchestrationError(
                  SessionOrchestrationErrorCode.InvalidInput,
                  `Invalid weekday '${String(d)}' (must be 0..6)`
                )
              }
              return d
            })
          )
        : null

    const shiftedNow = fromMs + offsetMinutes * 60_000
    const baseDate = new Date(shiftedNow)
    const startOfDayUtc = Date.UTC(
      baseDate.getUTCFullYear(),
      baseDate.getUTCMonth(),
      baseDate.getUTCDate()
    )

    for (let dayOffset = 0; dayOffset <= MAX_FIXED_TIME_SCAN_DAYS; dayOffset += 1) {
      const candidateShifted =
        startOfDayUtc + dayOffset * 86_400_000 + hour * 3_600_000 + minute * 60_000
      if (candidateShifted <= shiftedNow) continue
      const candidateDay = new Date(candidateShifted).getUTCDay()
      if (allowedDays && !allowedDays.has(candidateDay)) continue
      return candidateShifted - offsetMinutes * 60_000
    }
    return null
  }

  if (spec.type === 'webhook') {
    if (Array.isArray(spec.filters) && spec.filters.length > 16) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'webhook schedule supports at most 16 filters'
      )
    }
    if (
      spec.maxDeliveryAgeMinutes !== undefined &&
      (!Number.isFinite(spec.maxDeliveryAgeMinutes) ||
        spec.maxDeliveryAgeMinutes < 1 ||
        spec.maxDeliveryAgeMinutes > 1440)
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'webhook maxDeliveryAgeMinutes must be between 1 and 1440'
      )
    }
    if (
      spec.dedupe?.coalesceWindowSeconds !== undefined &&
      (!Number.isFinite(spec.dedupe.coalesceWindowSeconds) ||
        spec.dedupe.coalesceWindowSeconds < 10 ||
        spec.dedupe.coalesceWindowSeconds > 3600)
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'webhook coalesceWindowSeconds must be between 10 and 3600'
      )
    }
    return null
  }

  throw new SessionOrchestrationError(
    SessionOrchestrationErrorCode.InvalidInput,
    `Unsupported schedule type '${String((spec as { type?: unknown }).type)}'`
  )
}

function mapScheduleRow(
  row: typeof orchestrationSchedules.$inferSelect
): OrchestrationScheduleRecord {
  let parsedSpec: OrchestrationScheduleSpec
  try {
    parsedSpec = JSON.parse(row.scheduleJson) as OrchestrationScheduleSpec
  } catch {
    parsedSpec = { type: 'interval', intervalSeconds: 3600 }
  }
  return {
    id: row.id,
    projectId: row.projectId ?? null,
    boundSessionId: row.boundSessionId ?? null,
    title: row.title,
    prompt: row.prompt,
    scheduleType: row.scheduleType as OrchestrationScheduleType,
    schedule: parsedSpec,
    bindToCurrentThread: Boolean(row.bindToCurrentThread),
    freshSession: Boolean(row.freshSession),
    enabled: Boolean(row.enabled),
    executorProfileId: row.executorProfileId,
    modelPreference: row.modelPreference ?? null,
    permissionCeiling: row.permissionCeiling as SessionPermissionLevel,
    environmentId: row.environmentId,
    nextRunAt: row.nextRunAt ?? null,
    lastRunAt: row.lastRunAt ?? null,
    lastRunSessionId: row.lastRunSessionId ?? null,
    webhookId: row.webhookId ?? null,
    clientRequestId: row.clientRequestId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/**
 * Persistent Session-Level Orchestration Scheduler (L016).
 *
 * Uses a **Single Next-Fire Timer** (`activeTimerCount <= 1`, 0 Hz when idle) backed by
 * SQLite `orchestration_schedules`. Strictly preserves caller permission ceilings,
 * explicit `executorProfileId`, `clientRequestId` idempotency, `bindToCurrentThread` vs
 * new-thread / `freshSession` isolation, and cold-restart recovery.
 */
export class OrchestrationSchedulerService {
  private readonly getDb: () => MainDatabase | null
  private readonly scheduleWrite: <T>(label: string, op: () => Promise<T>) => Promise<T>
  private readonly sessionBus: SessionBusService
  private readonly clock: OrchestrationClock
  private readonly getSecrets: () => readonly string[]
  private readonly getWebhookBaseUrl: () => string
  private readonly setTimeoutFn: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => void
  private readonly onScheduleTriggered?: OrchestrationSchedulerOptions['onScheduleTriggered']

  private nextFireTimer: ReturnType<typeof setTimeout> | null = null
  private nextFireScheduledAt: number | null = null
  private disposed = false
  private firingInFlight = false

  constructor(options: OrchestrationSchedulerOptions) {
    this.getDb = options.getDb
    this.scheduleWrite = options.scheduleWrite ?? (async (_label, op) => await op())
    this.sessionBus = options.sessionBus
    this.clock = options.clock ?? systemOrchestrationClock
    this.getSecrets = options.getSecrets ?? (() => [])
    this.getWebhookBaseUrl =
      options.getWebhookBaseUrl ?? (() => 'http://127.0.0.1:0/orchestration/webhooks')
    this.setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms))
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((h) => clearTimeout(h))
    this.onScheduleTriggered = options.onScheduleTriggered
  }

  private requireDb(): MainDatabase {
    const db = this.getDb()
    if (!db) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.Disabled,
        'Database is not initialized for orchestration schedules'
      )
    }
    return db
  }

  getActiveTimerCount(): number {
    return this.nextFireTimer !== null ? 1 : 0
  }

  getNextScheduledFireAt(): number | null {
    return this.nextFireScheduledAt
  }

  async recoverOnStartup(): Promise<{ armedCount: number; nextRunAt: number | null }> {
    this.disposed = false
    const db = this.getDb()
    if (!db) return { armedCount: 0, nextRunAt: null }
    await this.processDueSchedules()
    if (this.disposed) return { armedCount: 0, nextRunAt: null }
    const rows = await db
      .select()
      .from(orchestrationSchedules)
      .where(eq(orchestrationSchedules.enabled, true))
    return { armedCount: rows.length, nextRunAt: this.nextFireScheduledAt }
  }

  dispose(): void {
    this.disposed = true
    if (this.nextFireTimer !== null) {
      this.clearTimeoutFn(this.nextFireTimer)
      this.nextFireTimer = null
      this.nextFireScheduledAt = null
    }
  }

  async upsertSchedule(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleUpsertRequest
  ): Promise<OrchestrationScheduleUpsertResult> {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Scheduling requires at least 'workspace-write' permission (caller ceiling: '${caller.permissionCeiling}')`
      )
    }

    const title = request.title?.trim()
    const prompt = request.prompt?.trim()
    if (!title || !prompt) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'title and prompt are required for schedule upsert'
      )
    }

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
        'scheduled task'
      )
    }
    const effectiveCeiling = clampPermissionCeiling(
      request.permissionMode,
      caller.permissionCeiling
    )

    const environmentId = request.environmentId?.trim() || caller.environmentId || 'local'
    const executorProfileId = request.executorProfileId?.trim() || DEFAULT_PI_EXECUTOR_PROFILE_ID
    await this.sessionBus.resolveExplicitExecutor(executorProfileId, environmentId)

    const now = this.clock.now()
    const enabled = request.enabled !== false
    const nextRunAt = enabled ? validateAndComputeNextScheduleFire(request.schedule, now) : null
    if (!enabled) {
      // Still validate the spec even when saved paused.
      validateAndComputeNextScheduleFire(request.schedule, now)
    }

    const boundSessionId = caller.sessionId?.trim() || null
    const clientRequestId = request.clientRequestId?.trim() || null

    if (clientRequestId && !request.scheduleId) {
      const db = this.requireDb()
      const existingRows = boundSessionId
        ? await db
            .select()
            .from(orchestrationSchedules)
            .where(
              and(
                eq(orchestrationSchedules.boundSessionId, boundSessionId),
                eq(orchestrationSchedules.clientRequestId, clientRequestId)
              )
            )
            .limit(1)
        : await db
            .select()
            .from(orchestrationSchedules)
            .where(eq(orchestrationSchedules.clientRequestId, clientRequestId))
            .limit(1)
      if (existingRows[0]) {
        return {
          schedule: mapScheduleRow(existingRows[0]),
          webhookUrl: null,
          deduplicated: true
        }
      }
    }

    const redactedTitle = redactOrchestrationText(title, this.getSecrets()).text
    const redactedPrompt = redactOrchestrationText(prompt, this.getSecrets()).text
    const scheduleId = request.scheduleId?.trim() || `sched_${randomUUID()}`

    const result = await this.scheduleWrite('session-orchestration:upsert-schedule', async () => {
      const db = this.requireDb()
      const existing = await db
        .select()
        .from(orchestrationSchedules)
        .where(eq(orchestrationSchedules.id, scheduleId))
        .limit(1)

      if (existing[0]) {
        const current = mapScheduleRow(existing[0])
        if (comparePermissionLevel(current.permissionCeiling, caller.permissionCeiling) > 0) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.PermissionEscalationForbidden,
            `Cannot modify schedule '${scheduleId}' whose permissionCeiling '${current.permissionCeiling}' exceeds caller ceiling '${caller.permissionCeiling}'`
          )
        }
        const webhookId =
          request.schedule.type === 'webhook'
            ? (current.webhookId ?? `wh_${randomUUID().replace(/-/g, '')}`)
            : null
        await db
          .update(orchestrationSchedules)
          .set({
            ...(request.projectId !== undefined ? { projectId: request.projectId } : {}),
            title: redactedTitle,
            prompt: redactedPrompt,
            scheduleType: request.schedule.type,
            scheduleJson: JSON.stringify(request.schedule),
            bindToCurrentThread:
              request.bindToCurrentThread !== undefined
                ? request.bindToCurrentThread
                : current.bindToCurrentThread,
            freshSession:
              request.freshSession !== undefined ? request.freshSession : current.freshSession,
            enabled,
            executorProfileId,
            modelPreference:
              request.model !== undefined ? request.model?.trim() || null : current.modelPreference,
            permissionCeiling: effectiveCeiling,
            environmentId,
            nextRunAt,
            webhookId,
            updatedAt: now
          })
          .where(eq(orchestrationSchedules.id, scheduleId))

        const updatedRows = await db
          .select()
          .from(orchestrationSchedules)
          .where(eq(orchestrationSchedules.id, scheduleId))
          .limit(1)
        return {
          schedule: mapScheduleRow(updatedRows[0]!),
          // Never re-expose webhookUrl on update; only shown once on initial creation (L017).
          webhookUrl: null as string | null
        }
      }

      const webhookId =
        request.schedule.type === 'webhook' ? `wh_${randomUUID().replace(/-/g, '')}` : null

      await db.insert(orchestrationSchedules).values({
        id: scheduleId,
        projectId: request.projectId ?? null,
        boundSessionId,
        title: redactedTitle,
        prompt: redactedPrompt,
        scheduleType: request.schedule.type,
        scheduleJson: JSON.stringify(request.schedule),
        bindToCurrentThread: request.bindToCurrentThread === true,
        freshSession: request.freshSession === true,
        enabled,
        executorProfileId,
        modelPreference: request.model?.trim() || null,
        permissionCeiling: effectiveCeiling,
        environmentId,
        nextRunAt,
        lastRunAt: null,
        lastRunSessionId: null,
        webhookId,
        clientRequestId,
        createdAt: now,
        updatedAt: now
      })

      const createdRows = await db
        .select()
        .from(orchestrationSchedules)
        .where(eq(orchestrationSchedules.id, scheduleId))
        .limit(1)
      const created = mapScheduleRow(createdRows[0]!)
      const webhookUrl = webhookId
        ? `${this.getWebhookBaseUrl().replace(/\/+$/, '')}/${webhookId}`
        : null
      return { schedule: created, webhookUrl }
    })

    await this.rearmNextFireTimer()
    return {
      schedule: result.schedule,
      ...(result.webhookUrl ? { webhookUrl: result.webhookUrl } : {}),
      deduplicated: false
    }
  }

  async listSchedules(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleListRequest = {}
  ): Promise<OrchestrationScheduleListResult> {
    const db = this.requireDb()
    const conditions = []
    if (request.projectId !== undefined) {
      conditions.push(
        request.projectId === null
          ? eq(orchestrationSchedules.projectId, '')
          : eq(orchestrationSchedules.projectId, request.projectId)
      )
    }
    if (request.enabledOnly === true) {
      conditions.push(eq(orchestrationSchedules.enabled, true))
    }

    const rows =
      conditions.length > 0 && request.projectId !== null
        ? await db
            .select()
            .from(orchestrationSchedules)
            .where(and(...conditions))
            .orderBy(desc(orchestrationSchedules.updatedAt), asc(orchestrationSchedules.id))
        : await db
            .select()
            .from(orchestrationSchedules)
            .orderBy(desc(orchestrationSchedules.updatedAt), asc(orchestrationSchedules.id))

    const callerEnv = caller.environmentId?.trim() || 'local'
    const schedules = rows.map(mapScheduleRow).filter((s) => {
      if (request.projectId === null && s.projectId !== null) return false
      if (request.enabledOnly === true && !s.enabled) return false
      if (s.environmentId !== callerEnv) return false
      return comparePermissionLevel(s.permissionCeiling, caller.permissionCeiling) <= 0
    })

    return { schedules }
  }

  async getSchedule(scheduleId: string): Promise<OrchestrationScheduleRecord | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationSchedules)
      .where(eq(orchestrationSchedules.id, scheduleId.trim()))
      .limit(1)
    return rows[0] ? mapScheduleRow(rows[0]) : null
  }

  async getScheduleByWebhookId(webhookId: string): Promise<OrchestrationScheduleRecord | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationSchedules)
      .where(eq(orchestrationSchedules.webhookId, webhookId.trim()))
      .limit(1)
    return rows[0] ? mapScheduleRow(rows[0]) : null
  }

  async deleteSchedule(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleDeleteRequest
  ): Promise<OrchestrationScheduleDeleteResult> {
    const scheduleId = request.scheduleId?.trim()
    if (!scheduleId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'scheduleId is required'
      )
    }
    const existing = await this.getSchedule(scheduleId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ScheduleNotFound,
        `Schedule '${scheduleId}' not found`
      )
    }
    if (comparePermissionLevel(existing.permissionCeiling, caller.permissionCeiling) > 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Caller ceiling '${caller.permissionCeiling}' cannot delete schedule with ceiling '${existing.permissionCeiling}'`
      )
    }

    await this.scheduleWrite('session-orchestration:delete-schedule', async () => {
      const db = this.requireDb()
      await db.delete(orchestrationSchedules).where(eq(orchestrationSchedules.id, scheduleId))
    })

    await this.rearmNextFireTimer()
    return { scheduleId, deleted: true }
  }

  async runScheduleNow(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleRunNowRequest,
    extraPromptSuffix?: string
  ): Promise<OrchestrationScheduleRunNowResult> {
    const scheduleId = request.scheduleId?.trim()
    if (!scheduleId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'scheduleId is required'
      )
    }
    const schedule = await this.getSchedule(scheduleId)
    if (!schedule) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ScheduleNotFound,
        `Schedule '${scheduleId}' not found`
      )
    }
    if (comparePermissionLevel(schedule.permissionCeiling, caller.permissionCeiling) > 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Caller ceiling '${caller.permissionCeiling}' cannot run schedule with ceiling '${schedule.permissionCeiling}'`
      )
    }
    return await this.executeSchedule(schedule, extraPromptSuffix)
  }

  /**
   * Executes a single schedule strictly using its persisted `permissionCeiling` and
   * `executorProfileId` (never escalating above creator authority).
   */
  async executeSchedule(
    schedule: OrchestrationScheduleRecord,
    extraPromptSuffix?: string
  ): Promise<OrchestrationScheduleRunNowResult> {
    const now = this.clock.now()
    const effectivePrompt = extraPromptSuffix
      ? `${schedule.prompt}\n\n${extraPromptSuffix}`
      : schedule.prompt

    const scheduleCaller: OrchestrationCallerContext = {
      kind: 'human',
      permissionCeiling: schedule.permissionCeiling,
      hopDepth: 0,
      environmentId: schedule.environmentId
    }

    let targetSessionId: string
    let runId: string | null = null

    if (schedule.bindToCurrentThread && schedule.boundSessionId) {
      const sent = await this.sessionBus.sendSession(scheduleCaller, {
        sessionId: schedule.boundSessionId,
        message: effectivePrompt,
        mode: 'auto',
        freshContext: schedule.freshSession
      })
      targetSessionId = sent.sessionId
      runId = sent.runId ?? null
    } else {
      const spawned = await this.sessionBus.spawnSession(scheduleCaller, {
        title: schedule.title,
        executorProfileId: schedule.executorProfileId,
        ...(schedule.modelPreference ? { model: schedule.modelPreference } : {}),
        projectId: schedule.projectId,
        role: 'peer',
        permissionMode: schedule.permissionCeiling,
        environmentId: schedule.environmentId,
        initialPrompt: effectivePrompt
      })
      targetSessionId = spawned.sessionId
      runId = spawned.session.activeRunId
    }

    const nextRunAt =
      schedule.scheduleType === 'once'
        ? null
        : schedule.enabled
          ? validateAndComputeNextScheduleFire(schedule.schedule, now)
          : null
    const nextEnabled = schedule.scheduleType === 'once' ? false : schedule.enabled

    await this.scheduleWrite('session-orchestration:mark-schedule-fired', async () => {
      const db = this.requireDb()
      await db
        .update(orchestrationSchedules)
        .set({
          lastRunAt: now,
          lastRunSessionId: targetSessionId,
          nextRunAt,
          enabled: nextEnabled,
          updatedAt: now
        })
        .where(eq(orchestrationSchedules.id, schedule.id))
    })

    const refreshed = (await this.getSchedule(schedule.id)) ?? schedule
    this.onScheduleTriggered?.({
      schedule: refreshed,
      sessionId: targetSessionId,
      runId,
      triggeredAt: now
    })

    return {
      scheduleId: schedule.id,
      sessionId: targetSessionId,
      runId,
      triggeredAt: now
    }
  }

  /**
   * Fires all enabled timed schedules whose `nextRunAt <= clock.now()`, then re-arms
   * the single next-fire timer for the earliest upcoming `nextRunAt`.
   */
  async processDueSchedules(): Promise<OrchestrationScheduleRunNowResult[]> {
    if (this.disposed || this.firingInFlight) return []
    this.firingInFlight = true
    const results: OrchestrationScheduleRunNowResult[] = []
    try {
      const db = this.getDb()
      if (!db) return results
      const now = this.clock.now()
      const rows = await db
        .select()
        .from(orchestrationSchedules)
        .where(eq(orchestrationSchedules.enabled, true))
        .orderBy(asc(orchestrationSchedules.nextRunAt))

      for (const row of rows) {
        if (row.nextRunAt === null || row.nextRunAt > now) continue
        const schedule = mapScheduleRow(row)
        try {
          const outcome = await this.executeSchedule(schedule)
          results.push(outcome)
        } catch {
          // Advance nextRunAt on failure so a broken schedule never busy-loops.
          const fallbackNext =
            schedule.scheduleType === 'once'
              ? null
              : validateAndComputeNextScheduleFire(schedule.schedule, now)
          await this.scheduleWrite('session-orchestration:schedule-advance-on-error', async () => {
            await db
              .update(orchestrationSchedules)
              .set({
                nextRunAt: fallbackNext,
                enabled: schedule.scheduleType === 'once' ? false : schedule.enabled,
                updatedAt: now
              })
              .where(eq(orchestrationSchedules.id, schedule.id))
          })
        }
      }
    } finally {
      this.firingInFlight = false
      if (!this.disposed) {
        await this.rearmNextFireTimer().catch(() => undefined)
      }
    }
    return results
  }

  /**
   * Re-arms the single global `setTimeout` for the earliest upcoming enabled schedule.
   * Zero timers remain armed when no timed schedules are enabled (0 Hz idle discipline).
   */
  async rearmNextFireTimer(): Promise<void> {
    if (this.nextFireTimer !== null) {
      this.clearTimeoutFn(this.nextFireTimer)
      this.nextFireTimer = null
      this.nextFireScheduledAt = null
    }
    if (this.disposed) return
    const db = this.getDb()
    if (!db) return

    let rows: Array<{ nextRunAt: number | null }>
    try {
      rows = await db
        .select({ nextRunAt: orchestrationSchedules.nextRunAt })
        .from(orchestrationSchedules)
        .where(eq(orchestrationSchedules.enabled, true))
    } catch {
      return
    }
    if (this.disposed) return

    let earliest: number | null = null
    for (const row of rows) {
      if (typeof row.nextRunAt !== 'number') continue
      if (earliest === null || row.nextRunAt < earliest) {
        earliest = row.nextRunAt
      }
    }
    if (earliest === null) return

    const now = this.clock.now()
    const delayMs = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, earliest - now))
    this.nextFireScheduledAt = earliest
    const handle = this.setTimeoutFn(() => {
      this.nextFireTimer = null
      this.nextFireScheduledAt = null
      void this.processDueSchedules()
    }, delayMs)
    if (handle && typeof (handle as { unref?: () => void }).unref === 'function') {
      ;(handle as { unref: () => void }).unref()
    }
    this.nextFireTimer = handle
  }
}
