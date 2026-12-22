import type {
  AiAutomationDefinition,
  AiAutomationRunRecord,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord
} from '@talex-touch/utils/types/ai-orchestrator'
import type { FSWatcher } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { createLogger } from '../../utils/logger'
import { aiOrchestratorStore } from './ai-orchestrator-store'
import { normalizeAutomationPolicy } from './ai-automation-policy'
import { isAutoResumeOnStartupEnabled } from './auto-resume-setting'
import { isRunInterruptedControlError } from './pi-agent-runtime-control-error'

export type AiAutomationExecutor = (
  request: AiOrchestratorExecuteRequest,
  automationId: string
) => Promise<AiOrchestratorRunRecord>

interface ActiveAutomationRun {
  runId: string
  promise: Promise<void>
}

interface CoalescedAutomationTrigger {
  count: number
  payload?: Record<string, unknown>
  firstTriggeredAt: number
  lastTriggeredAt: number
}

const schedulerLog = createLogger('Intelligence').child('AiAutomationScheduler')
const MAX_AUTOMATION_RECOVERY_ATTEMPTS = 1
const MAX_SINGLE_TIMER_DELAY_MS = 2_147_483_647
const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60

interface ScheduledAutomationEntry {
  definition: AiAutomationDefinition
  nextFireAt: number
}

export type SystemResumeMissedPolicy = 'skip' | 'coalesce_once'

export interface AiAutomationApprovalBridge {
  onPendingApproval?: (input: {
    definition: AiAutomationDefinition
    run: AiAutomationRunRecord
  }) => void | Promise<void>
}

export function computeNextCronFireMs(expression: string, fromMs: number): number | null {
  if (!isValidCronExpression(expression)) return null
  // Start checking at the next whole minute strictly after `fromMs`.
  const startMinuteMs = Math.floor(fromMs / 60_000) * 60_000 + 60_000
  for (let step = 0; step < MAX_CRON_SEARCH_MINUTES; step += 1) {
    const candidateMs = startMinuteMs + step * 60_000
    if (cronMatches(expression, new Date(candidateMs))) {
      return candidateMs
    }
  }
  return null
}

function readAutomationRecoveryAttempts(run: AiAutomationRunRecord): number {
  const payload =
    run.payload && typeof run.payload === 'object' && !Array.isArray(run.payload)
      ? (run.payload as Record<string, unknown>)
      : null
  const recovery =
    payload?.recovery && typeof payload.recovery === 'object' && !Array.isArray(payload.recovery)
      ? (payload.recovery as Record<string, unknown>)
      : null
  const attempts = recovery?.attempts
  if (typeof attempts === 'number' && Number.isInteger(attempts) && attempts >= 0) {
    return Math.min(100, attempts)
  }
  return run.triggerType === 'recovery' ? 1 : 0
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
      const [startExpression, endExpression] = rangeExpression!.split('-')
      start = Number.parseInt(startExpression!, 10)
      end = endExpression ? Number.parseInt(endExpression, 10) : start
    }
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      return false
    }
    return value >= start && value <= end && (value - start) % step === 0
  })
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

function isValidCronExpression(expression: string): boolean {
  const fields = expression.trim().split(/\s+/)
  return (
    fields.length === 5 &&
    isValidCronField(fields[0]!, 0, 59) &&
    isValidCronField(fields[1]!, 0, 23) &&
    isValidCronField(fields[2]!, 1, 31) &&
    isValidCronField(fields[3]!, 1, 12) &&
    isValidCronField(fields[4]!, 0, 7)
  )
}

/**
 * Cron spells Sunday as both 0 and 7; Date.getDay() only ever reports 0, so a schedule written
 * `0 9 * * 7` matched nothing before (#772).
 */
function matchesDayOfWeek(day: number, expression: string): boolean {
  if (matchesCronField(day, expression, 0, 7)) return true
  return day === 0 && matchesCronField(7, expression, 0, 7)
}

export function cronMatches(expression: string, date: Date): boolean {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return false

  const dayOfMonthExpression = fields[2]!
  const dayOfWeekExpression = fields[4]!

  /*
   * POSIX unions the two day fields when both are restricted: `0 9 1 * 1` means "the 1st, and
   * every Monday", not "Mondays that happen to fall on the 1st" -- which is roughly once a year
   * instead of about five times a month. Only a literal `*` counts as unrestricted, matching
   * Vixie cron, so `1-31` is still a restriction.
   */
  const dayOfMonthMatches = matchesCronField(date.getDate(), dayOfMonthExpression, 1, 31)
  const dayOfWeekMatches = matchesDayOfWeek(date.getDay(), dayOfWeekExpression)
  const dayMatches =
    dayOfMonthExpression === '*' || dayOfWeekExpression === '*'
      ? dayOfMonthMatches && dayOfWeekMatches
      : dayOfMonthMatches || dayOfWeekMatches

  return (
    matchesCronField(date.getMinutes(), fields[0]!, 0, 59) &&
    matchesCronField(date.getHours(), fields[1]!, 0, 23) &&
    matchesCronField(date.getMonth() + 1, fields[3]!, 1, 12) &&
    dayMatches
  )
}

function validateDefinition(definition: AiAutomationDefinition): void {
  if (!definition.id || !definition.name.trim() || !definition.objective.trim()) {
    throw new Error('Automation id, name, and objective are required')
  }
  if (definition.trigger.type === 'interval' && definition.trigger.intervalMs < 1_000) {
    throw new Error('Automation interval must be at least 1000ms')
  }
  if (definition.trigger.type === 'cron' && !isValidCronExpression(definition.trigger.expression)) {
    throw new Error('Automation cron expression must contain five valid fields')
  }
  if (definition.trigger.type === 'file_event' && !definition.trigger.path.trim()) {
    throw new Error('File-event automation requires a path')
  }
  const policy = normalizeAutomationPolicy(definition, definition.policy)
  if (
    definition.approvalMode === 'preauthorized' &&
    !policy.allowedAgentProfileIds.includes(definition.profileId)
  ) {
    throw new Error('Preauthorized automation policy must allow its primary agent profile')
  }
}

export class AiAutomationScheduler {
  private executor: AiAutomationExecutor | null = null
  private autoResumeReader: (() => boolean) | null = null
  private approvalBridge: AiAutomationApprovalBridge | null = null
  private initialized = false
  private readonly triggerCleanup = new Map<string, () => void>()
  private readonly scheduledFires = new Map<string, ScheduledAutomationEntry>()
  private nextFireTimer: ReturnType<typeof setTimeout> | null = null
  private readonly activeRuns = new Map<string, ActiveAutomationRun>()
  private readonly missedTriggers = new Map<string, CoalescedAutomationTrigger>()
  private readonly lastCronMinute = new Map<string, string>()

  constructor(options?: {
    isAutoResumeEnabled?: () => boolean
    approvalBridge?: AiAutomationApprovalBridge
  }) {
    this.autoResumeReader = options?.isAutoResumeEnabled ?? null
    this.approvalBridge = options?.approvalBridge ?? null
  }

  setExecutor(executor: AiAutomationExecutor): void {
    this.executor = executor
  }

  setApprovalBridge(bridge: AiAutomationApprovalBridge | null): void {
    this.approvalBridge = bridge
  }

  /** Returns active timed-trigger timer count (strictly <= 1 across all N cron/interval jobs, L018). */
  getActiveTimerCount(): number {
    return this.nextFireTimer !== null ? 1 : 0
  }

  setAutoResumeReader(reader: (() => boolean) | null): void {
    this.autoResumeReader = reader
  }

  private isAutoResumeEnabled(): boolean {
    return this.autoResumeReader
      ? this.autoResumeReader() !== false
      : isAutoResumeOnStartupEnabled()
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    if (!this.executor) throw new Error('AI automation executor is not configured')
    this.initialized = true
    const definitions = await aiOrchestratorStore.listAutomations()
    for (const definition of definitions) this.installTrigger(definition)
    await this.recoverInterruptedRuns()
  }

  stopTriggers(): void {
    this.initialized = false
    if (this.nextFireTimer !== null) {
      clearTimeout(this.nextFireTimer)
      this.nextFireTimer = null
    }
    this.scheduledFires.clear()
    for (const cleanup of this.triggerCleanup.values()) cleanup()
    this.triggerCleanup.clear()
    this.lastCronMinute.clear()
    this.missedTriggers.clear()
  }

  /**
   * Handles OS sleep/resume (`powerMonitor.on('resume')`) without busy polling (L018):
   * detects timed automations whose `nextFireAt <= now`, either skips or coalesces once
   * (honoring `maxDeliveryAgeMs`), advances their `nextFireAt`, and re-arms the single timer.
   */
  async handleSystemResume(
    policy: SystemResumeMissedPolicy = 'coalesce_once',
    maxDeliveryAgeMs = 24 * 60 * 60 * 1000
  ): Promise<{ triggeredIds: string[]; skippedIds: string[] }> {
    const now = Date.now()
    const triggeredIds: string[] = []
    const skippedIds: string[] = []

    for (const [id, entry] of this.scheduledFires.entries()) {
      if (entry.nextFireAt > now) continue
      const overdueMs = now - entry.nextFireAt
      const trigger = entry.definition.trigger
      const nextFireAt =
        trigger.type === 'interval'
          ? now + trigger.intervalMs
          : trigger.type === 'cron'
            ? computeNextCronFireMs(trigger.expression, now)
            : null
      if (nextFireAt === null) {
        this.scheduledFires.delete(id)
      } else {
        entry.nextFireAt = nextFireAt
      }

      if (policy === 'skip' || overdueMs > maxDeliveryAgeMs) {
        skippedIds.push(id)
        continue
      }

      triggeredIds.push(id)
      const triggerType = trigger.type === 'cron' ? 'cron' : 'interval'
      await this.enqueue(
        entry.definition,
        triggerType,
        entry.definition.approvalMode === 'preauthorized',
        { resumedFromSleep: true, overdueMs }
      ).catch((error) => schedulerLog.error(`Resume automation ${id} failed`, { error }))
    }

    this.rearmSingleNextFireTimer()
    return { triggeredIds, skippedIds }
  }

  async stop(): Promise<void> {
    this.stopTriggers()
    await Promise.allSettled(Array.from(this.activeRuns.values()).map((run) => run.promise))
    this.activeRuns.clear()
  }

  async list(): Promise<AiAutomationDefinition[]> {
    return await aiOrchestratorStore.listAutomations()
  }

  async save(definition: AiAutomationDefinition): Promise<AiAutomationDefinition> {
    validateDefinition(definition)
    const saved = await aiOrchestratorStore.saveAutomation(definition)
    this.uninstallTrigger(saved.id)
    if (this.initialized) this.installTrigger(saved)
    return saved
  }

  async delete(automationId: string): Promise<boolean> {
    this.uninstallTrigger(automationId)
    return await aiOrchestratorStore.deleteAutomation(automationId)
  }

  async runNow(
    automationId: string,
    approved = true,
    payload?: Record<string, unknown>
  ): Promise<AiAutomationRunRecord> {
    const definition = await aiOrchestratorStore.getAutomation(automationId)
    if (!definition) throw new Error(`Automation ${automationId} not found`)
    return await this.enqueue(definition, 'manual', approved, payload)
  }

  async approve(runId: string): Promise<AiAutomationRunRecord> {
    const run = await aiOrchestratorStore.getAutomationRun(runId)
    if (!run) throw new Error(`Automation run ${runId} not found`)
    if (run.status !== 'pending_approval') {
      throw new Error(`Automation run ${runId} is not pending approval`)
    }
    const definition = await aiOrchestratorStore.getAutomation(run.automationId)
    if (!definition) throw new Error(`Automation ${run.automationId} not found`)
    if (run.policyVersion !== definition.policy.version) {
      await aiOrchestratorStore.updateAutomationRun(run.id, {
        status: 'cancelled',
        error: 'Automation policy changed while approval was pending',
        completedAt: Date.now()
      })
      throw new Error('Automation policy changed; create a new run for approval')
    }
    await aiOrchestratorStore.updateAutomationRun(run.id, {
      status: 'queued',
      approved: true,
      payload: run.payload,
      error: '',
      approvalReason: ''
    })
    const approvedRun = {
      ...run,
      status: 'queued' as const,
      approved: true,
      payload: run.payload,
      approvalReason: undefined,
      updatedAt: Date.now()
    }
    this.executeExisting(definition, approvedRun)
    return approvedRun
  }

  private installTrigger(definition: AiAutomationDefinition): void {
    if (!definition.enabled) return
    const trigger = definition.trigger
    if (trigger.type === 'startup') {
      const timer = setTimeout(() => {
        void this.enqueue(definition, 'startup', definition.approvalMode === 'preauthorized').catch(
          (error) => schedulerLog.error(`Startup automation ${definition.id} failed`, { error })
        )
      }, 0)
      this.triggerCleanup.set(definition.id, () => clearTimeout(timer))
      return
    }
    if (trigger.type === 'interval') {
      const nextFireAt = Date.now() + trigger.intervalMs
      this.scheduledFires.set(definition.id, { definition, nextFireAt })
      this.rearmSingleNextFireTimer()
      this.triggerCleanup.set(definition.id, () => {
        this.scheduledFires.delete(definition.id)
        this.rearmSingleNextFireTimer()
      })
      return
    }
    if (trigger.type === 'cron') {
      const nextFireAt = computeNextCronFireMs(trigger.expression, Date.now())
      if (nextFireAt !== null) {
        this.scheduledFires.set(definition.id, { definition, nextFireAt })
        this.rearmSingleNextFireTimer()
        this.triggerCleanup.set(definition.id, () => {
          this.scheduledFires.delete(definition.id)
          this.rearmSingleNextFireTimer()
        })
      }
      return
    }

    const debounceMs = Math.max(50, trigger.debounceMs ?? 300)
    let debounceTimer: NodeJS.Timeout | null = null
    const watchedPath = resolve(definition.cwd || process.cwd(), trigger.path)
    let watcher: FSWatcher
    try {
      watcher = watch(watchedPath, (eventType, filename) => {
        const acceptedEvents = trigger.events ?? ['change', 'rename']
        if (!acceptedEvents.includes(eventType)) return
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          debounceTimer = null
          void this.enqueue(definition, 'file_event', definition.approvalMode === 'preauthorized', {
            eventType,
            filename: filename?.toString(),
            watchedPath
          }).catch((error) =>
            schedulerLog.error(`File automation ${definition.id} failed`, { error })
          )
        }, debounceMs)
      })
      watcher.on('error', (error) => {
        schedulerLog.warn(`File automation watcher ${definition.id} failed`, { error })
      })
    } catch (error) {
      schedulerLog.warn(`Unable to watch ${watchedPath} for automation ${definition.id}`, { error })
      return
    }
    this.triggerCleanup.set(definition.id, () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      watcher.close()
    })
  }

  private rearmSingleNextFireTimer(): void {
    if (this.nextFireTimer !== null) {
      clearTimeout(this.nextFireTimer)
      this.nextFireTimer = null
    }
    if (!this.initialized || this.scheduledFires.size === 0) return

    let earliest: number | null = null
    for (const entry of this.scheduledFires.values()) {
      if (earliest === null || entry.nextFireAt < earliest) {
        earliest = entry.nextFireAt
      }
    }
    if (earliest === null) return

    const delayMs = Math.min(MAX_SINGLE_TIMER_DELAY_MS, Math.max(0, earliest - Date.now()))
    const handle = setTimeout(() => {
      this.nextFireTimer = null
      this.fireDueScheduledAutomations()
    }, delayMs)
    handle.unref?.()
    this.nextFireTimer = handle
  }

  private fireDueScheduledAutomations(): void {
    if (!this.initialized) return
    const now = Date.now()
    const nowDate = new Date(now)
    const minuteKey = `${nowDate.getFullYear()}-${nowDate.getMonth()}-${nowDate.getDate()}-${nowDate.getHours()}-${nowDate.getMinutes()}`

    for (const [id, entry] of Array.from(this.scheduledFires.entries())) {
      if (entry.nextFireAt > now) continue
      const def = entry.definition
      const trigger = def.trigger
      if (trigger.type === 'interval') {
        entry.nextFireAt = now + trigger.intervalMs
        void this.enqueue(def, 'interval', def.approvalMode === 'preauthorized').catch((error) =>
          schedulerLog.error(`Interval automation ${def.id} failed`, { error })
        )
      } else if (trigger.type === 'cron') {
        const nextFire = computeNextCronFireMs(trigger.expression, now)
        if (nextFire === null) {
          this.scheduledFires.delete(id)
        } else {
          entry.nextFireAt = nextFire
        }
        if (this.lastCronMinute.get(def.id) !== minuteKey) {
          this.lastCronMinute.set(def.id, minuteKey)
          void this.enqueue(def, 'cron', def.approvalMode === 'preauthorized').catch((error) =>
            schedulerLog.error(`Cron automation ${def.id} failed`, { error })
          )
        }
      }
    }

    this.rearmSingleNextFireTimer()
  }

  private uninstallTrigger(automationId: string): void {
    this.triggerCleanup.get(automationId)?.()
    this.triggerCleanup.delete(automationId)
    this.scheduledFires.delete(automationId)
    this.lastCronMinute.delete(automationId)
    this.rearmSingleNextFireTimer()
  }

  private async enqueue(
    definition: AiAutomationDefinition,
    triggerType: AiAutomationRunRecord['triggerType'],
    approved: boolean,
    payload?: Record<string, unknown>,
    initialMissedCount = 0
  ): Promise<AiAutomationRunRecord> {
    const active = this.activeRuns.get(definition.id)
    if (active) {
      const now = Date.now()
      const previous = this.missedTriggers.get(definition.id)
      const missed: CoalescedAutomationTrigger = {
        count: (previous?.count ?? 0) + 1,
        payload,
        firstTriggeredAt: previous?.firstTriggeredAt ?? now,
        lastTriggeredAt: now
      }
      this.missedTriggers.set(definition.id, missed)
      await aiOrchestratorStore.updateAutomationRun(active.runId, {
        missedCount: missed.count,
        payload: {
          ...(payload ?? {}),
          coalesced: {
            missedCount: missed.count,
            firstTriggeredAt: missed.firstTriggeredAt,
            lastTriggeredAt: missed.lastTriggeredAt
          }
        }
      })
      const current = await aiOrchestratorStore.getAutomationRun(active.runId)
      if (!current) throw new Error(`Active automation run ${active.runId} not found`)
      return current
    }

    const now = Date.now()
    const policy = normalizeAutomationPolicy(definition, definition.policy)
    const runsInWindow = await aiOrchestratorStore.countAutomationRunsSince(
      definition.id,
      now - policy.windowMs
    )
    const explicitApproval = triggerType === 'manual' && approved
    const approvalReason =
      !explicitApproval && definition.approvalMode === 'manual'
        ? 'Automation requires manual approval'
        : !explicitApproval && !policy.allowedAgentProfileIds.includes(definition.profileId)
          ? `Agent profile ${definition.profileId} is outside the automation policy`
          : !explicitApproval && runsInWindow >= policy.maxRunsPerWindow
            ? `Automation exceeded ${policy.maxRunsPerWindow} runs per policy window`
            : undefined
    const requiresApproval = Boolean(approvalReason)
    const run: AiAutomationRunRecord = {
      id: randomUUID(),
      automationId: definition.id,
      triggerType,
      status: requiresApproval ? 'pending_approval' : 'queued',
      approved: approved && !requiresApproval,
      missedCount: initialMissedCount,
      payload,
      approvalReason,
      policyVersion: policy.version,
      createdAt: now,
      updatedAt: now
    }
    await aiOrchestratorStore.createAutomationRun(run)
    if (requiresApproval) {
      void Promise.resolve(this.approvalBridge?.onPendingApproval?.({ definition, run })).catch(
        () => undefined
      )
    } else {
      this.executeExisting(definition, run)
    }
    return run
  }

  private executeExisting(definition: AiAutomationDefinition, run: AiAutomationRunRecord): void {
    if (!this.executor) throw new Error('AI automation executor is not configured')
    const promise = this.executeRun(definition, run).finally(() => {
      this.activeRuns.delete(definition.id)
      const missed = this.missedTriggers.get(definition.id)
      this.missedTriggers.delete(definition.id)
      if (missed && this.initialized) {
        void this.enqueue(
          definition,
          run.triggerType,
          run.approved,
          {
            ...(missed.payload ?? {}),
            coalesced: {
              missedCount: missed.count,
              firstTriggeredAt: missed.firstTriggeredAt,
              lastTriggeredAt: missed.lastTriggeredAt
            },
            ...(run.triggerType === 'recovery' ? { recovery: { attempts: 0 } } : {})
          },
          missed.count
        ).catch((error) =>
          schedulerLog.error(`Coalesced automation ${definition.id} failed`, { error })
        )
      }
    })
    this.activeRuns.set(definition.id, { runId: run.id, promise })
  }

  private async executeRun(
    definition: AiAutomationDefinition,
    run: AiAutomationRunRecord
  ): Promise<void> {
    if (!this.executor) return
    const startedAt = Date.now()
    await aiOrchestratorStore.updateAutomationRun(run.id, {
      status: 'running',
      startedAt
    })
    try {
      const policy = normalizeAutomationPolicy(definition, definition.policy)
      const orchestratorRun = await this.executor(
        {
          objective: definition.objective,
          input: definition.input,
          profileId: definition.profileId,
          cwd: definition.cwd,
          timeoutMs: Math.min(definition.timeoutMs ?? policy.timeoutMs, policy.timeoutMs),
          approved: run.approved,
          allowedToolIds: policy.allowedToolIds,
          budget: policy.budget,
          metadata: {
            ...(definition.metadata ?? {}),
            automationRunId: run.id,
            triggerType: run.triggerType,
            triggerPayload: run.payload,
            automationPolicy: policy
          }
        },
        definition.id
      )
      if (!this.initialized && orchestratorRun.status === 'interrupted') {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          orchestratorRunId: orchestratorRun.id,
          status: 'interrupted',
          error: 'Host restarted during execution'
        })
        return
      }
      await aiOrchestratorStore.updateAutomationRun(run.id, {
        orchestratorRunId: orchestratorRun.id,
        status: orchestratorRun.status,
        error: orchestratorRun.error ?? '',
        completedAt: Date.now()
      })
    } catch (error) {
      if (!this.initialized && isRunInterruptedControlError(error)) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'interrupted',
          error: 'Host restarted during execution'
        })
        return
      }
      await aiOrchestratorStore.updateAutomationRun(run.id, {
        status: 'failed',
        error: toErrorMessage(error),
        completedAt: Date.now()
      })
    }
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const runs = await aiOrchestratorStore.listRecoverableAutomationRuns()
    const autoResumeEnabled = this.isAutoResumeEnabled()
    for (const run of runs) {
      if (run.completedAt !== undefined) {
        continue
      }
      if (!autoResumeEnabled) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'interrupted',
          error: 'Auto-resume on startup is disabled',
          completedAt: Date.now()
        })
        continue
      }
      const recoveryAttempts = readAutomationRecoveryAttempts(run)
      if (recoveryAttempts >= MAX_AUTOMATION_RECOVERY_ATTEMPTS) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'interrupted',
          error: 'Automation recovery limit reached',
          completedAt: Date.now()
        })
        continue
      }
      const definition = await aiOrchestratorStore.getAutomation(run.automationId)
      if (!definition || !definition.enabled) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'cancelled',
          error: 'Automation was removed or disabled before recovery',
          completedAt: Date.now()
        })
        continue
      }
      if (run.policyVersion !== definition.policy.version) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'cancelled',
          error: 'Automation policy changed before recovery',
          completedAt: Date.now()
        })
        continue
      }
      if (definition.approvalMode === 'manual' && !run.approved) {
        await aiOrchestratorStore.updateAutomationRun(run.id, {
          status: 'pending_approval',
          triggerType: 'recovery'
        })
        continue
      }
      const nextPayload: Record<string, unknown> = {
        ...(run.payload ?? {}),
        recovery: {
          attempts: recoveryAttempts + 1,
          recoveredAt: Date.now()
        }
      }
      await aiOrchestratorStore.updateAutomationRun(run.id, {
        status: 'queued',
        triggerType: 'recovery',
        payload: nextPayload,
        error: ''
      })
      this.executeExisting(definition, {
        ...run,
        triggerType: 'recovery',
        status: 'queued',
        payload: nextPayload,
        updatedAt: Date.now()
      })
    }
  }
}

export const aiAutomationScheduler = new AiAutomationScheduler()
