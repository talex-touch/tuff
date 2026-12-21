import { randomUUID } from 'node:crypto'
import {
  clampPermissionCeiling,
  isSessionPermissionLevel,
  isTerminalOrchestrationTaskStatus,
  ORCHESTRATION_TASK_RECOVERY_POLICIES,
  ORCHESTRATION_TASK_ROLES,
  SessionOrchestrationErrorCode,
  type OrchestrationAttachmentRef,
  type OrchestrationCancelTaskRequest,
  type OrchestrationCancelTaskResult,
  type OrchestrationDelegateTaskRequest,
  type OrchestrationDelegateTaskResult,
  type OrchestrationExtendBudgetRequest,
  type OrchestrationExtendBudgetResult,
  type OrchestrationInboxItem,
  type OrchestrationInboxQuestionPayload,
  type OrchestrationInteractionMode,
  type OrchestrationResultRunSummary,
  type OrchestrationTaskRecord,
  type OrchestrationTaskRecoveryPolicy,
  type OrchestrationTaskRole,
  type OrchestrationTaskStatus,
  type OrchestrationTaskStatusResult,
  type OrchestrationTaskUpdatedPayload,
  type OrchestrationTaskWorkState,
  type OrchestrationUpstreamTaskResult,
  type OrchestrationVerificationPolicy,
  type OrchestrationWorkspaceStrategy,
  type OrchestrationWorktreeSpec,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import type { OrchestrationBudgetGuard } from './budget-guard'
import {
  assertValidOutputSchema,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'
import { isBlockingInboxItem, type HumanInboxService } from './human-inbox-service'
import { assertMonotonicPermissionCeiling, type SessionBusService } from './session-bus-service'
import type { SessionOrchestrationStore } from './session-orchestration-store'
import {
  buildAuthorAutoFixPrompt,
  buildIndependentVerifierPrompt,
  normalizeVerificationPolicy,
  parseVerifierVerdict,
  resolveVerifierPermissionCeiling,
  VERIFIER_VERDICT_SCHEMA
} from './verifier-pipeline'

/**
 * Authoritative Task state machine transitions (`session-orchestration-contracts.md` §6.2).
 * Terminal states (`completed`, `failed`, `cancelled`) have zero outgoing transitions.
 */
export const ALLOWED_TASK_TRANSITIONS: Readonly<
  Record<OrchestrationTaskStatus, readonly OrchestrationTaskStatus[]>
> = Object.freeze({
  pending: ['ready', 'cancelled', 'failed'],
  ready: ['dispatched', 'cancelled', 'failed'],
  dispatched: ['waiting_human', 'completed', 'failed', 'cancelled'],
  waiting_human: ['dispatched', 'cancelled', 'failed'],
  completed: [],
  failed: [],
  cancelled: []
})

export function canTransitionTaskStatus(
  from: OrchestrationTaskStatus,
  to: OrchestrationTaskStatus
): boolean {
  return ALLOWED_TASK_TRANSITIONS[from].includes(to)
}

export function assertValidTaskTransition(
  from: OrchestrationTaskStatus,
  to: OrchestrationTaskStatus,
  taskId?: string
): void {
  if (!canTransitionTaskStatus(from, to)) {
    throw new SessionOrchestrationError(
      'INVALID_TASK_TRANSITION',
      `Illegal task state transition '${from}' -> '${to}'${taskId ? ` for task '${taskId}'` : ''}`,
      { from, to, ...(taskId ? { taskId } : {}) }
    )
  }
}

export interface ReactiveWakeupEvent {
  reason: 'tasks_settled' | 'child_question'
  parentSessionId: string
  runGroupId: string
  settledTasks?: OrchestrationUpstreamTaskResult[]
  questionItem?: OrchestrationInboxItem
}

export interface TaskDagEngineHooks {
  onTaskUpdated?: (payload: OrchestrationTaskUpdatedPayload) => void
  onParentWakeup?: (event: ReactiveWakeupEvent) => Promise<void> | void
}

export interface TaskDagEngineOptions {
  store: SessionOrchestrationStore
  budgetGuard: OrchestrationBudgetGuard
  humanInbox: HumanInboxService
  sessionBus: SessionBusService
  clock?: OrchestrationClock
  /**
   * Controls when a parent session is woken on child task settlement:
   * - `all_settled` (default, PRD §2.3.4): wait until all awaited tasks for that parent in the
   *   `runGroupId` reach terminal state (after promoting ready downstream dependents first).
   * - `each_terminal`: wake parent immediately on each terminal awaited task.
   */
  wakeupPolicy?: 'all_settled' | 'each_terminal'
  isEnabled?: () => boolean
  hooks?: TaskDagEngineHooks
}

interface PendingTaskLaunchSpec {
  permissionCeiling: SessionPermissionLevel
  worktree?: OrchestrationWorktreeSpec
  workspaceStrategy?: OrchestrationWorkspaceStrategy
  cwd?: string | null
  projectId?: string | null
  environmentId?: string
  interactionMode?: OrchestrationInteractionMode
  providerOptions?: Record<string, unknown>
  providerInstanceId?: string
  attachments?: OrchestrationAttachmentRef[]
}

interface PendingVerificationContext {
  authorTaskId: string
  authorSummary: string
  authorStructuredOutput: unknown
  authorArtifactIds: string[]
  fixRound: number
  maxFixRounds: number
  policy: OrchestrationVerificationPolicy
}

interface ParkedWakeupEntry {
  parentSessionId: string
  runGroupId: string
  reason: 'tasks_settled' | 'child_question'
  settledTasks?: OrchestrationUpstreamTaskResult[]
  questionItem?: OrchestrationInboxItem
}

function buildUpstreamContextPrompt(
  objective: string,
  upstreamTasks: readonly OrchestrationUpstreamTaskResult[],
  outputSchema: Record<string, unknown> | null
): string {
  const sections: string[] = [`Objective:\n${objective}`]

  if (upstreamTasks.length > 0) {
    sections.push(
      `Upstream Completed Tasks (structured handoff):\n${JSON.stringify(
        { upstreamTasks },
        null,
        2
      )}`
    )
  }

  if (outputSchema) {
    sections.push(
      `Required Structured Output Schema (submit via tuff_session_submit_output):\n${JSON.stringify(
        outputSchema,
        null,
        2
      )}`
    )
  }

  return sections.join('\n\n')
}

function buildParentWakeupPrompt(event: ReactiveWakeupEvent): string {
  if (event.reason === 'child_question' && event.questionItem) {
    const payload = event.questionItem.payload as OrchestrationInboxQuestionPayload
    return [
      '[Orchestration Reactive Wakeup: Child Question]',
      JSON.stringify(
        {
          inboxItemId: event.questionItem.id,
          childSessionId: event.questionItem.sessionId,
          taskId: event.questionItem.taskId,
          question: payload.question,
          options: payload.options ?? [],
          multiple: payload.multiple === true
        },
        null,
        2
      ),
      'Respond by calling `tuff_question_answer` with this `inboxItemId` so the blocked worker can resume.'
    ].join('\n')
  }

  return [
    '[Orchestration Invocation Continuation: Delegated Tasks Settled]',
    JSON.stringify(
      {
        runGroupId: event.runGroupId,
        settledTasks: event.settledTasks ?? []
      },
      null,
      2
    )
  ].join('\n')
}

function toUpstreamResult(task: OrchestrationTaskRecord): OrchestrationUpstreamTaskResult {
  return {
    taskId: task.id,
    status: task.status,
    summary: task.summary,
    structuredOutput: task.structuredOutput,
    artifactIds: [...task.artifactIds]
  }
}

/**
 * Persistent asynchronous Task DAG & Reactive Wakeup Engine.
 *
 * Implements `session-orchestration-contracts.md` §6:
 * - Non-blocking `delegateTask` with `(parentSessionId, clientRequestId)` idempotency.
 * - Strict state machine (`pending -> ready -> dispatched -> waiting_human -> completed|failed|cancelled`).
 * - Acyclic dependency validation (DFS cycle detection).
 * - Automatic upstream `{ taskId, status, summary, structuredOutput, artifactIds }` injection
 *   into downstream tasks as soon as all `dependsOn` complete.
 * - Fail-closed downstream propagation when upstream tasks fail or cancel.
 * - Reactive Wakeup / Invocation Continuation when awaited tasks settle or child asks parent.
 * - `waiting_human` decoupled from running stale timeout.
 * - Cascading `cancelTask` across descendants, dependents, active runs, tokens, and clean worktrees.
 */
export class TaskDagEngine {
  private readonly store: SessionOrchestrationStore
  private readonly budgetGuard: OrchestrationBudgetGuard
  private readonly humanInbox: HumanInboxService
  private readonly sessionBus: SessionBusService
  private readonly clock: OrchestrationClock
  private readonly wakeupPolicy: 'all_settled' | 'each_terminal'
  private readonly isEnabledFn: () => boolean
  private hooks: TaskDagEngineHooks

  private readonly launchSpecs = new Map<string, PendingTaskLaunchSpec>()
  private readonly parkedWakeups = new Map<string, ParkedWakeupEntry[]>()
  private readonly dispatchingTaskIds = new Set<string>()
  private readonly inflightDispatchesByParent = new Map<string, number>()
  private readonly inProcessRunIds = new Set<string>()
  private readonly taskStateWaiters = new Set<() => void>()
  private readonly pendingVerifications = new Map<string, PendingVerificationContext>()
  private readonly authorFixRounds = new Map<string, number>()
  private readonly verifiedAuthorTaskIds = new Set<string>()

  constructor(options: TaskDagEngineOptions) {
    this.store = options.store
    this.budgetGuard = options.budgetGuard
    this.humanInbox = options.humanInbox
    this.sessionBus = options.sessionBus
    this.clock = options.clock ?? systemOrchestrationClock
    this.wakeupPolicy = options.wakeupPolicy ?? 'all_settled'
    this.isEnabledFn = options.isEnabled ?? (() => true)
    this.hooks = options.hooks ?? {}
  }

  isDispatchingTask(taskId: string): boolean {
    return this.dispatchingTaskIds.has(taskId)
  }

  isInProcessRun(runId: string | null | undefined): boolean {
    return Boolean(runId && this.inProcessRunIds.has(runId))
  }

  hasParkedWakeups(parentSessionId: string): boolean {
    for (const entries of this.parkedWakeups.values()) {
      if (entries.some((entry) => entry.parentSessionId === parentSessionId)) {
        return true
      }
    }
    return false
  }

  /**
   * Recursively counts non-terminal descendant tasks spawned by `rootSessionId` or any of its
   * child sessions so nested delegation trees (`Lead -> Mid -> Leaf`) never settle prematurely (L019).
   */
  async countPendingDescendantTasks(rootSessionId: string): Promise<number> {
    const visitedSessions = new Set<string>([rootSessionId])
    const queue: string[] = [rootSessionId]
    let pendingCount = 0

    while (queue.length > 0) {
      const currentSessionId = queue.shift()!
      const children = await this.store.listTasks({
        parentSessionId: currentSessionId,
        limit: 200
      })
      for (const child of children) {
        if (!isTerminalOrchestrationTaskStatus(child.status)) {
          pendingCount += 1
        }
        if (child.childSessionId && !visitedSessions.has(child.childSessionId)) {
          visitedSessions.add(child.childSessionId)
          queue.push(child.childSessionId)
        }
      }
    }

    return pendingCount
  }

  private notifyTaskStateWaiters(): void {
    for (const wake of this.taskStateWaiters) {
      try {
        wake()
      } catch {
        // Waiter callbacks must never break DAG progression.
      }
    }
  }

  private buildResultRunSummary(task: OrchestrationTaskRecord): OrchestrationResultRunSummary {
    const state =
      task.status === 'completed'
        ? 'completed'
        : task.status === 'failed'
          ? 'failed'
          : task.status === 'cancelled'
            ? 'cancelled'
            : task.status === 'waiting_human'
              ? 'waiting_human'
              : 'working'
    return {
      runId: task.latestRunId ?? null,
      sessionId: task.childSessionId ?? task.parentSessionId,
      state,
      summary: task.summary ?? null,
      structuredOutput: task.structuredOutput ?? null,
      artifactIds: [...task.artifactIds],
      completedAt: task.completedAt ?? null
    }
  }

  setHooks(hooks: TaskDagEngineHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  private emitTaskUpdated(
    task: OrchestrationTaskRecord,
    reason: OrchestrationTaskUpdatedPayload['reason']
  ): void {
    this.notifyTaskStateWaiters()
    try {
      this.hooks.onTaskUpdated?.({ task, reason })
    } catch {
      // Broadcast errors must not derail DAG progression.
    }
  }

  /**
   * Validates that adding edges `candidateTaskId -> dependsOn` introduces no cycle in the DAG.
   * Performs full DFS over persisted dependencies in SQLite.
   */
  async assertNoCycle(candidateTaskId: string, dependsOn: readonly string[]): Promise<void> {
    if (dependsOn.length === 0) return

    const visited = new Set<string>()
    const stack: string[] = []

    for (const depId of dependsOn) {
      if (depId === candidateTaskId) {
        throw new SessionOrchestrationError(
          'TASK_CYCLE_DETECTED',
          `Task '${candidateTaskId}' cannot depend on itself`,
          { taskId: candidateTaskId, dependsOn }
        )
      }
      stack.push(depId)
    }

    while (stack.length > 0) {
      const currentId = stack.pop()!
      if (currentId === candidateTaskId) {
        throw new SessionOrchestrationError(
          'TASK_CYCLE_DETECTED',
          `Dependency cycle detected involving task '${candidateTaskId}'`,
          { taskId: candidateTaskId, dependsOn }
        )
      }
      if (visited.has(currentId)) continue
      visited.add(currentId)

      const node = await this.store.getTask(currentId)
      if (!node) continue
      for (const nextDep of node.dependsOn) {
        if (nextDep === candidateTaskId) {
          throw new SessionOrchestrationError(
            'TASK_CYCLE_DETECTED',
            `Dependency cycle detected involving task '${candidateTaskId}' via '${currentId}'`,
            { taskId: candidateTaskId, cycleThrough: currentId }
          )
        }
        if (!visited.has(nextDep)) {
          stack.push(nextDep)
        }
      }
    }
  }

  /**
   * Explicitly validates an arbitrary adjacency graph of tasks (e.g. batch DAG registration)
   * for cycles before creation.
   */
  validateBatchAcyclic(edges: ReadonlyArray<{ id: string; dependsOn?: readonly string[] }>): void {
    const graph = new Map<string, readonly string[]>()
    for (const edge of edges) {
      graph.set(edge.id, edge.dependsOn ?? [])
    }

    const state = new Map<string, 0 | 1 | 2>() // 0=unvisited, 1=visiting, 2=done
    const dfs = (nodeId: string): void => {
      const current = state.get(nodeId) ?? 0
      if (current === 1) {
        throw new SessionOrchestrationError(
          'TASK_CYCLE_DETECTED',
          `Cycle detected in task DAG at '${nodeId}'`,
          { taskId: nodeId }
        )
      }
      if (current === 2) return
      state.set(nodeId, 1)
      for (const dep of graph.get(nodeId) ?? []) {
        dfs(dep)
      }
      state.set(nodeId, 2)
    }

    for (const nodeId of graph.keys()) {
      dfs(nodeId)
    }
  }

  async delegateTask(
    caller: OrchestrationCallerContext,
    request: OrchestrationDelegateTaskRequest & {
      taskId?: string
      cwd?: string | null
      projectId?: string | null
      awaitsParent?: boolean
    }
  ): Promise<OrchestrationDelegateTaskResult> {
    const parentSessionId = caller.sessionId?.trim()
    if (!parentSessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'delegateTask requires an authoritative caller sessionId'
      )
    }

    const clientRequestId = request.clientRequestId?.trim() || null
    if (clientRequestId) {
      const existing = await this.store.findTaskByClientRequest(parentSessionId, clientRequestId)
      if (existing) {
        return {
          taskId: existing.id,
          childSessionId: existing.childSessionId,
          status: existing.status,
          task: existing,
          deduplicated: true
        }
      }
    }

    const objective = typeof request.objective === 'string' ? request.objective.trim() : ''
    if (!objective) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Task objective must be non-empty'
      )
    }

    const callerEnv = caller.environmentId?.trim() || undefined
    const requestedEnv = request.environmentId?.trim()
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot delegate a task in environment '${requestedEnv}'`
      )
    }
    const environmentId = requestedEnv || callerEnv || 'local'
    const resolvedExecutor = await this.sessionBus.resolveExplicitExecutor(
      request.executorProfileId,
      environmentId
    )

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
        'delegated task'
      )
    }
    const effectiveCeiling = clampPermissionCeiling(
      request.permissionMode,
      caller.permissionCeiling
    )

    const parentSession = await this.store.getSessionRecord(parentSessionId)
    const runGroupId = caller.runGroupId ?? parentSession?.rootRunGroupId ?? `rg_${randomUUID()}`
    const nextHopDepth = caller.hopDepth + 1

    const hopCheck = this.budgetGuard.checkHopDepth(runGroupId, nextHopDepth, {
      sessionId: parentSessionId
    })
    if (!hopCheck.allowed) {
      await this.humanInbox.createBudgetEscalation({
        sessionId: parentSessionId,
        payload: {
          runGroupId,
          reason: 'hop_depth',
          currentCount: hopCheck.currentCount,
          limit: hopCheck.limit,
          summary: hopCheck.message ?? 'Delegation hop depth exceeded'
        }
      })
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HopDepthExceeded,
        hopCheck.message ?? 'Delegation hop depth exceeded',
        { runGroupId, currentCount: hopCheck.currentCount, limit: hopCheck.limit }
      )
    }

    const dependsOn = Array.from(
      new Set(
        (request.dependsOn ?? [])
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter(Boolean)
      )
    )

    const taskId = request.taskId?.trim() || `task_${randomUUID()}`
    await this.assertNoCycle(taskId, dependsOn)

    let allDepsCompleted = true
    for (const depId of dependsOn) {
      const depTask = await this.store.getTask(depId)
      if (!depTask) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.TaskNotFound,
          `Upstream dependency task '${depId}' not found`
        )
      }
      if (depTask.status === 'failed' || depTask.status === 'cancelled') {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Cannot depend on upstream task '${depId}' in terminal state '${depTask.status}'`
        )
      }
      if (depTask.status !== 'completed') {
        allDepsCompleted = false
      }
    }

    let normalizedRole: OrchestrationTaskRole | null = null
    if (request.role !== undefined && request.role !== null) {
      if (!(ORCHESTRATION_TASK_ROLES as readonly string[]).includes(request.role)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Invalid task role '${String(request.role)}'`
        )
      }
      normalizedRole = request.role
    }

    let normalizedRecoveryPolicy: OrchestrationTaskRecoveryPolicy = 'fail_closed'
    if (request.recoveryPolicy !== undefined) {
      if (
        !(ORCHESTRATION_TASK_RECOVERY_POLICIES as readonly string[]).includes(
          request.recoveryPolicy
        )
      ) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Invalid recoveryPolicy '${String(request.recoveryPolicy)}'`
        )
      }
      normalizedRecoveryPolicy = request.recoveryPolicy
    }

    const normalizedVerification = normalizeVerificationPolicy(request.verificationPolicy)
    if (normalizedVerification) {
      await this.sessionBus.resolveExplicitExecutor(
        normalizedVerification.verifierProfileId,
        environmentId
      )
    }

    const createdResult = await this.store.createTask({
      id: taskId,
      runGroupId,
      parentSessionId,
      awaitsParentSessionId: request.awaitsParent === false ? null : parentSessionId,
      objective,
      executorProfileId: resolvedExecutor.profileId,
      modelPreference: request.model?.trim() || null,
      dependsOn,
      outputSchema: request.outputSchema ?? null,
      status: 'pending',
      hopDepth: nextHopDepth,
      clientRequestId,
      role: normalizedRole,
      recoveryPolicy: normalizedRecoveryPolicy,
      verificationPolicy: normalizedVerification
    })

    if (createdResult.deduplicated) {
      return {
        taskId: createdResult.task.id,
        childSessionId: createdResult.task.childSessionId,
        status: createdResult.task.status,
        task: createdResult.task,
        deduplicated: true
      }
    }

    this.launchSpecs.set(createdResult.task.id, {
      permissionCeiling: effectiveCeiling,
      worktree: request.worktree,
      workspaceStrategy: request.workspaceStrategy,
      cwd: request.cwd ?? null,
      projectId: request.projectId ?? parentSession?.projectId ?? null,
      environmentId,
      interactionMode: request.interactionMode,
      providerOptions: request.providerOptions,
      providerInstanceId: request.providerInstanceId,
      attachments: request.attachments
    })

    this.emitTaskUpdated(createdResult.task, 'created')

    if (allDepsCompleted) {
      await this.transitionTask(createdResult.task.id, 'ready')
      await this.tryDispatchReadyTasks(parentSessionId, runGroupId)
    }

    if (request.mode === 'wait') {
      const timeoutMs = Math.min(45_000, Math.max(100, Math.floor(request.timeoutMs ?? 30_000)))
      const startedAt = this.clock.now()
      let latest = (await this.store.getTask(createdResult.task.id)) ?? createdResult.task

      while (
        !isTerminalOrchestrationTaskStatus(latest.status) &&
        latest.status !== 'waiting_human' &&
        this.clock.now() - startedAt < timeoutMs
      ) {
        const remainingMs = Math.max(1, timeoutMs - (this.clock.now() - startedAt))
        await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined
          const wake = (): void => {
            if (timer !== undefined) clearTimeout(timer)
            this.taskStateWaiters.delete(wake)
            resolve()
          }
          this.taskStateWaiters.add(wake)
          timer = setTimeout(wake, Math.min(50, remainingMs))
        })
        latest = (await this.store.getTask(createdResult.task.id)) ?? latest
      }

      if (isTerminalOrchestrationTaskStatus(latest.status)) {
        return {
          taskId: latest.id,
          childSessionId: latest.childSessionId,
          status: latest.status,
          task: latest,
          deduplicated: false,
          settled: true,
          timedOut: false,
          waitingReason: null,
          resultRun: this.buildResultRunSummary(latest)
        }
      }

      if (latest.status === 'waiting_human') {
        return {
          taskId: latest.id,
          childSessionId: latest.childSessionId,
          status: latest.status,
          task: latest,
          deduplicated: false,
          settled: false,
          timedOut: false,
          waitingReason: 'waiting_human',
          resultRun: null
        }
      }

      // Timeout NEVER cancels the child task: caller can poll via `task_status` or await wakeup.
      return {
        taskId: latest.id,
        childSessionId: latest.childSessionId,
        status: latest.status,
        task: latest,
        deduplicated: false,
        settled: false,
        timedOut: true,
        waitingReason: 'timeout',
        resultRun: null
      }
    }

    const currentTask = (await this.store.getTask(createdResult.task.id)) ?? createdResult.task
    return {
      taskId: currentTask.id,
      childSessionId: currentTask.childSessionId,
      status: currentTask.status,
      task: currentTask,
      deduplicated: false
    }
  }

  async getTaskStatus(taskId: string): Promise<OrchestrationTaskStatusResult> {
    let task = await this.store.getTask(taskId)
    if (!task) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    let workState: OrchestrationTaskWorkState = 'working'
    if (isTerminalOrchestrationTaskStatus(task.status)) {
      workState = 'result_available'
      if (task.deliveredAt === undefined || task.deliveredAt === null) {
        const deliveredAt = this.clock.now()
        const updated = await this.store.updateTask(task.id, { deliveredAt })
        if (updated) {
          task = updated
        }
      }
    } else if (task.childSessionId) {
      const pendingDescendants = await this.countPendingDescendantTasks(task.childSessionId)
      if (pendingDescendants > 0 || this.hasParkedWakeups(task.childSessionId)) {
        workState = 'waiting_for_children'
      }
    }

    const artifacts = await this.store.listArtifactsByIds(task.artifactIds)
    return {
      task: { ...task, workState },
      artifacts,
      workState,
      deliveredAt: task.deliveredAt ?? null
    }
  }

  async isTaskExemptFromStaleTimeout(taskId: string): Promise<boolean> {
    const task = await this.store.getTask(taskId)
    return task?.status === 'waiting_human'
  }

  async transitionTask(
    taskId: string,
    nextStatus: OrchestrationTaskStatus,
    patch: {
      childSessionId?: string | null
      summary?: string | null
      structuredOutput?: unknown | null
      artifactIds?: string[]
      latestRunId?: string | null
      attemptCount?: number
      completedAt?: number | null
    } = {}
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    assertValidTaskTransition(existing.status, nextStatus, taskId)

    const updated = await this.store.updateTask(taskId, {
      ...patch,
      status: nextStatus,
      ...(isTerminalOrchestrationTaskStatus(nextStatus) && patch.completedAt === undefined
        ? { completedAt: this.clock.now() }
        : {})
    })

    if (!updated) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' disappeared during transition`
      )
    }

    const reason: OrchestrationTaskUpdatedPayload['reason'] =
      nextStatus === 'completed'
        ? 'completed'
        : nextStatus === 'cancelled'
          ? 'cancelled'
          : 'status_changed'
    this.emitTaskUpdated(updated, reason)
    return updated
  }

  private async collectUpstreamResults(
    dependsOn: readonly string[]
  ): Promise<OrchestrationUpstreamTaskResult[]> {
    const results: OrchestrationUpstreamTaskResult[] = []
    for (const depId of dependsOn) {
      const dep = await this.store.getTask(depId)
      if (dep) {
        results.push(toUpstreamResult(dep))
      }
    }
    return results
  }

  /**
   * Dispatches queued `ready` tasks for a parent session up to `maxConcurrentChildren`
   * and `maxAutoTurnsWithoutHuman`, using atomic SQLite CAS claims (`ready -> dispatched`)
   * with pre-allocated `childSessionId` and `runId` so concurrent callers can never
   * double-dispatch the same task and worktree leases share the authoritative run ID.
   */
  async tryDispatchReadyTasks(parentSessionId: string, runGroupId: string): Promise<string[]> {
    const readyTasks = await this.store.listTasks({
      parentSessionId,
      runGroupId,
      statuses: ['ready'],
      limit: 100
    })
    if (readyTasks.length === 0) return []

    const dispatchedIds: string[] = []

    for (const task of readyTasks) {
      if (this.dispatchingTaskIds.has(task.id)) {
        continue
      }

      const [latestTask, dbActiveCount] = await Promise.all([
        this.store.getTask(task.id),
        this.store.countTasksByParentAndStatus(parentSessionId, ['dispatched'])
      ])
      if (!latestTask || latestTask.status !== 'ready' || this.dispatchingTaskIds.has(task.id)) {
        continue
      }

      const inflightCount = this.inflightDispatchesByParent.get(parentSessionId) ?? 0
      const concurrencyCheck = this.budgetGuard.checkConcurrentChildren(
        runGroupId,
        dbActiveCount + inflightCount
      )
      if (!concurrencyCheck.allowed) {
        break
      }

      // Synchronously claim this task and its concurrency slot before any further awaits
      // so concurrent `tryDispatchReadyTasks` calls can never double-dispatch or overshoot
      // `maxConcurrentChildren`.
      this.dispatchingTaskIds.add(task.id)
      this.inflightDispatchesByParent.set(parentSessionId, inflightCount + 1)
      let slotReleased = false
      const releaseInflightSlot = (): void => {
        if (slotReleased) return
        slotReleased = true
        const remaining = (this.inflightDispatchesByParent.get(parentSessionId) ?? 1) - 1
        if (remaining <= 0) {
          this.inflightDispatchesByParent.delete(parentSessionId)
        } else {
          this.inflightDispatchesByParent.set(parentSessionId, remaining)
        }
      }

      let budgetExhausted = false
      let claimedTask: OrchestrationTaskRecord | null = null
      try {
        const usageBeforeClaim = this.budgetGuard.getUsage(runGroupId)
        if (
          usageBeforeClaim.autoTurnsWithoutHuman >= usageBeforeClaim.policy.maxAutoTurnsWithoutHuman
        ) {
          const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
            sessionId: parentSessionId,
            taskId: latestTask.id
          })
          await this.humanInbox.createBudgetEscalation({
            sessionId: parentSessionId,
            taskId: latestTask.id,
            payload: {
              runGroupId,
              reason: 'auto_turns',
              currentCount: turnCheck.currentCount,
              limit: turnCheck.limit,
              summary: turnCheck.message ?? 'Automated turn budget exceeded before dispatching task'
            }
          })
          budgetExhausted = true
        } else {
          const preallocatedChildSessionId =
            latestTask.childSessionId?.trim() || `sess_${randomUUID()}`
          const preallocatedRunId = `orch_run_${randomUUID()}`
          const nextAttemptCount = latestTask.attemptCount + 1

          this.inProcessRunIds.add(preallocatedRunId)
          const claim = await this.store.transitionTaskAtomic(
            latestTask.id,
            ['ready'],
            {
              status: 'dispatched',
              childSessionId: preallocatedChildSessionId,
              latestRunId: preallocatedRunId,
              attemptCount: nextAttemptCount
            },
            { expectedAttemptCount: latestTask.attemptCount }
          )
          if (!claim.updated || !claim.task) {
            this.inProcessRunIds.delete(preallocatedRunId)
          } else {
            // Persisted `dispatched` row now accounts for the concurrency slot.
            releaseInflightSlot()
            const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
              sessionId: parentSessionId,
              taskId: latestTask.id
            })
            if (!turnCheck.allowed) {
              this.inProcessRunIds.delete(preallocatedRunId)
              // Roll back claim to ready ONLY if this exact attempt still owns the dispatched row
              // (never requeue a task that was cancelled concurrently).
              const rollback = await this.store.transitionTaskAtomic(
                latestTask.id,
                ['dispatched'],
                {
                  status: 'ready',
                  latestRunId: latestTask.latestRunId,
                  attemptCount: latestTask.attemptCount,
                  childSessionId: latestTask.childSessionId
                },
                {
                  expectedLatestRunId: preallocatedRunId,
                  expectedAttemptCount: nextAttemptCount
                }
              )
              if (rollback.updated) {
                await this.humanInbox.createBudgetEscalation({
                  sessionId: parentSessionId,
                  taskId: latestTask.id,
                  payload: {
                    runGroupId,
                    reason: 'auto_turns',
                    currentCount: turnCheck.currentCount,
                    limit: turnCheck.limit,
                    summary:
                      turnCheck.message ?? 'Automated turn budget exceeded before dispatching task'
                  }
                })
              }
              budgetExhausted = true
            } else {
              claimedTask = claim.task
              this.emitTaskUpdated(claimedTask, 'status_changed')

              const upstreamTasks = await this.collectUpstreamResults(latestTask.dependsOn)
              const spec = this.launchSpecs.get(latestTask.id)
              const parentSession = await this.store.getSessionRecord(parentSessionId)
              const permissionCeiling: SessionPermissionLevel =
                spec?.permissionCeiling ?? parentSession?.permissionCeiling ?? 'review'

              const prompt = buildUpstreamContextPrompt(
                latestTask.objective,
                upstreamTasks,
                latestTask.outputSchema
              )

              const claimedAttempt = claimedTask.attemptCount
              const dispatch = await this.sessionBus.dispatchTaskExecution({
                taskId: latestTask.id,
                runGroupId: latestTask.runGroupId,
                parentSessionId: latestTask.parentSessionId,
                existingChildSessionId: preallocatedChildSessionId,
                runId: preallocatedRunId,
                title: latestTask.objective.slice(0, 72),
                objective: latestTask.objective,
                prompt,
                executorProfileId: latestTask.executorProfileId,
                model: latestTask.modelPreference,
                permissionCeiling,
                cwd: spec?.cwd ?? null,
                projectId: spec?.projectId ?? parentSession?.projectId ?? null,
                worktree: spec?.worktree,
                environmentId: spec?.environmentId ?? 'local',
                upstreamTasks,
                outputSchema: latestTask.outputSchema,
                hopDepth: latestTask.hopDepth,
                assertClaimValid: async () => {
                  const latest = await this.store.getTask(latestTask.id)
                  return Boolean(
                    latest &&
                    latest.status === 'dispatched' &&
                    latest.latestRunId === preallocatedRunId &&
                    latest.attemptCount === claimedAttempt
                  )
                }
              })

              const resolvedRunId = dispatch.runId ?? preallocatedRunId
              if (resolvedRunId !== preallocatedRunId) {
                this.inProcessRunIds.add(resolvedRunId)
              }
              if (
                dispatch.childSessionId !== preallocatedChildSessionId ||
                resolvedRunId !== preallocatedRunId
              ) {
                const synced = await this.store.transitionTaskAtomic(
                  latestTask.id,
                  ['dispatched'],
                  {
                    status: 'dispatched',
                    childSessionId: dispatch.childSessionId,
                    latestRunId: resolvedRunId
                  },
                  { expectedAttemptCount: claimedTask.attemptCount }
                )
                if (synced.updated && synced.task) {
                  this.emitTaskUpdated(synced.task, 'status_changed')
                }
              }
              dispatchedIds.push(latestTask.id)
            }
          }
        }
      } catch (error) {
        // Release the inflight capacity slot BEFORE failTask drains waiting ready siblings,
        // while keeping `dispatchingTaskIds` held until failure cleanup completes.
        releaseInflightSlot()
        const current = await this.store.getTask(latestTask.id)
        if (current && !isTerminalOrchestrationTaskStatus(current.status)) {
          const message = error instanceof Error ? error.message : String(error)
          await this.failTask(
            latestTask.id,
            `Dispatch failed: ${message}`,
            undefined,
            claimedTask ? { expectedAttemptCount: claimedTask.attemptCount } : undefined
          )
        }
      } finally {
        releaseInflightSlot()
        this.dispatchingTaskIds.delete(task.id)
      }

      if (budgetExhausted) {
        break
      }
    }

    return dispatchedIds
  }

  /**
   * Unified post-terminal convergence shared across `completeTask`, `failTask`, and `cancelTask`:
   * cleans child session state/tokens, promotes or cascades dependents, drains ready siblings,
   * and triggers atomic parent Reactive Wakeup when the invocation wave settles.
   */
  private async convergeTerminalTask(
    settledTask: OrchestrationTaskRecord,
    options: {
      promoteDependents?: boolean
      propagateFailure?: boolean
      triggerParentWakeup?: boolean
      skipParentDrain?: boolean
    }
  ): Promise<void> {
    this.launchSpecs.delete(settledTask.id)
    if (settledTask.latestRunId) {
      this.inProcessRunIds.delete(settledTask.latestRunId)
    }

    if (options.promoteDependents) {
      await this.promoteReadyDependents(settledTask)
    }
    if (options.propagateFailure) {
      await this.propagateUpstreamFailure(settledTask)
    }
    if (!options.skipParentDrain) {
      await this.tryDispatchReadyTasks(settledTask.parentSessionId, settledTask.runGroupId)
    }
    if (options.triggerParentWakeup !== false) {
      await this.maybeTriggerParentWakeup(settledTask)
    }
  }

  /**
   * Marks a dispatched task as `completed`, enforces `outputSchema` when declared,
   * validates optional `expectedRunId`/`expectedAttemptCount` guards against stale settlements,
   * promotes downstream dependents, frees concurrency slots, and triggers Reactive Wakeup.
   */
  async completeTask(
    taskId: string,
    result: {
      summary?: string | null
      structuredOutput?: unknown
      artifactIds?: string[]
    } = {},
    guards?: {
      expectedRunId?: string
      expectedAttemptCount?: number
    }
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    if (guards) {
      if (
        (guards.expectedRunId !== undefined && existing.latestRunId !== guards.expectedRunId) ||
        (guards.expectedAttemptCount !== undefined &&
          existing.attemptCount !== guards.expectedAttemptCount) ||
        existing.status !== 'dispatched'
      ) {
        return existing
      }
    } else {
      assertValidTaskTransition(existing.status, 'completed', taskId)
    }

    let structuredOutput =
      result.structuredOutput !== undefined ? result.structuredOutput : existing.structuredOutput

    if (existing.outputSchema) {
      if (structuredOutput === null || structuredOutput === undefined) {
        if (existing.childSessionId) {
          const submitted = this.sessionBus.getSubmittedOutputForSession(existing.childSessionId)
          if (submitted?.accepted) {
            structuredOutput = submitted.output
          }
        }
      }
      if (structuredOutput === null || structuredOutput === undefined) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.OutputSchemaValidationFailed,
          `Task '${taskId}' declares outputSchema; call tuff_session_submit_output with valid JSON before completing`
        )
      }
      assertValidOutputSchema(existing.outputSchema, structuredOutput)
    }

    const artifactIds =
      result.artifactIds !== undefined
        ? Array.from(new Set(result.artifactIds))
        : existing.artifactIds

    // L021: Author task with `verificationPolicy` MUST pass an independent read-only/review
    // Verifier task before settling to Lead.
    if (
      existing.verificationPolicy &&
      !this.pendingVerifications.has(existing.id) &&
      !this.verifiedAuthorTaskIds.has(existing.id)
    ) {
      await this.spawnIndependentVerifierForAuthor({
        authorTask: existing,
        authorSummary: result.summary ?? existing.summary ?? 'Author turn completed',
        authorStructuredOutput: structuredOutput ?? null,
        authorArtifactIds: artifactIds
      })
      return (await this.store.getTask(existing.id)) ?? existing
    }

    const transition = await this.store.transitionTaskAtomic(
      taskId,
      ['dispatched'],
      {
        status: 'completed',
        summary: result.summary ?? existing.summary ?? 'Completed',
        structuredOutput: structuredOutput ?? null,
        artifactIds,
        completedAt: this.clock.now()
      },
      {
        ...(guards?.expectedRunId !== undefined
          ? { expectedLatestRunId: guards.expectedRunId }
          : {}),
        ...(guards?.expectedAttemptCount !== undefined
          ? { expectedAttemptCount: guards.expectedAttemptCount }
          : {})
      }
    )

    if (!transition.updated || !transition.task) {
      if (guards) {
        return transition.task ?? existing
      }
      assertValidTaskTransition(transition.task?.status ?? existing.status, 'completed', taskId)
      return transition.task ?? existing
    }

    const completed = transition.task
    this.verifiedAuthorTaskIds.delete(completed.id)
    this.authorFixRounds.delete(completed.id)
    this.emitTaskUpdated(completed, 'completed')

    if (completed.childSessionId) {
      this.sessionBus.clearExpectedOutputSchema(completed.childSessionId)
      const updatedSession = await this.sessionBus.updateSessionState(completed.childSessionId, {
        state: 'completed',
        activeRunId: null
      })
      if (updatedSession) {
        await this.sessionBus.getAdapter().revokeSessionToken?.(completed.childSessionId)
      }
    }

    // L021: If this was an independent Verifier task, adjudicate the verdict and either
    // settle the Author to Lead (PASS) or bounce defects back to Author / trip maxFixRounds!
    const verificationCtx = this.pendingVerifications.get(completed.id)
    if (verificationCtx) {
      this.pendingVerifications.delete(completed.id)
      await this.handleVerifierCompleted(completed, verificationCtx)
      return completed
    }

    await this.convergeTerminalTask(completed, {
      promoteDependents: true,
      triggerParentWakeup: true
    })

    return completed
  }

  /**
   * L021: Spawns an independent Verifier task with clean context and non-escalating
   * permission ceiling (`<= min('review', authorCeiling)`), keeping Lead un-woken.
   */
  private async spawnIndependentVerifierForAuthor(params: {
    authorTask: OrchestrationTaskRecord
    authorSummary: string
    authorStructuredOutput: unknown
    authorArtifactIds: string[]
  }): Promise<OrchestrationTaskRecord> {
    const policy = normalizeVerificationPolicy(params.authorTask.verificationPolicy)!
    const fixRound = this.authorFixRounds.get(params.authorTask.id) ?? 0
    const maxFixRounds = policy.maxFixRounds ?? 2
    const authorSpec = this.launchSpecs.get(params.authorTask.id)
    const authorSession = params.authorTask.childSessionId
      ? await this.store.getSessionRecord(params.authorTask.childSessionId)
      : null
    const authorCeiling: SessionPermissionLevel =
      authorSpec?.permissionCeiling ?? authorSession?.permissionCeiling ?? 'review'
    const verifierCeiling = resolveVerifierPermissionCeiling(authorCeiling)
    const authorWorktreePath = authorSession?.worktreeId
      ? ((await this.sessionBus.getAdapter().getWorktreeInfo?.(authorSession.worktreeId))?.path ??
        null)
      : null

    const verifierPrompt = buildIndependentVerifierPrompt({
      authorTask: params.authorTask,
      policy,
      authorSummary: params.authorSummary,
      artifactIds: params.authorArtifactIds,
      worktreePath: authorWorktreePath,
      roundNumber: fixRound + 1
    })
    const verifierSchema = policy.outputSchema ?? VERIFIER_VERDICT_SCHEMA
    const verifierTaskId = `verify_${params.authorTask.id}_r${fixRound + 1}_${randomUUID().slice(0, 8)}`
    const environmentId = authorSpec?.environmentId ?? authorSession?.environmentId ?? 'local'
    const resolvedVerifier = await this.sessionBus.resolveExplicitExecutor(
      policy.verifierProfileId,
      environmentId
    )

    const created = await this.store.createTask({
      id: verifierTaskId,
      runGroupId: params.authorTask.runGroupId,
      parentSessionId: params.authorTask.parentSessionId,
      awaitsParentSessionId: null, // Verifier NEVER wakes Lead directly!
      objective: verifierPrompt,
      executorProfileId: resolvedVerifier.profileId,
      modelPreference: policy.verifierModel ?? null,
      dependsOn: [],
      outputSchema: verifierSchema,
      status: 'pending',
      hopDepth: params.authorTask.hopDepth,
      role: 'review',
      recoveryPolicy: 'fail_closed'
    })

    this.pendingVerifications.set(created.task.id, {
      authorTaskId: params.authorTask.id,
      authorSummary: params.authorSummary,
      authorStructuredOutput: params.authorStructuredOutput,
      authorArtifactIds: [...params.authorArtifactIds],
      fixRound,
      maxFixRounds,
      policy
    })

    this.launchSpecs.set(created.task.id, {
      permissionCeiling: verifierCeiling,
      cwd: authorWorktreePath ?? authorSpec?.cwd ?? null,
      projectId: authorSpec?.projectId ?? authorSession?.projectId ?? null,
      environmentId
    })
    this.emitTaskUpdated(created.task, 'created')

    // Transition directly ready -> dispatched so Verifier cannot deadlock when maxConcurrentChildren === 1.
    await this.transitionTask(created.task.id, 'ready')
    const verifierChildSessionId = `sess_${randomUUID()}`
    const verifierRunId = `orch_run_${randomUUID()}`
    this.inProcessRunIds.add(verifierRunId)
    const claim = await this.store.transitionTaskAtomic(
      created.task.id,
      ['ready'],
      {
        status: 'dispatched',
        childSessionId: verifierChildSessionId,
        latestRunId: verifierRunId,
        attemptCount: 1
      },
      { expectedAttemptCount: 0 }
    )
    if (!claim.updated || !claim.task) {
      this.inProcessRunIds.delete(verifierRunId)
      return created.task
    }

    this.emitTaskUpdated(claim.task, 'status_changed')
    await this.sessionBus.dispatchTaskExecution({
      taskId: created.task.id,
      runGroupId: params.authorTask.runGroupId,
      parentSessionId: params.authorTask.parentSessionId,
      existingChildSessionId: verifierChildSessionId,
      runId: verifierRunId,
      title: `Verify: ${params.authorTask.objective.slice(0, 60)}`,
      objective: verifierPrompt,
      prompt: buildUpstreamContextPrompt(verifierPrompt, [], verifierSchema),
      executorProfileId: resolvedVerifier.profileId,
      model: policy.verifierModel ?? null,
      permissionCeiling: verifierCeiling,
      cwd: authorWorktreePath ?? authorSpec?.cwd ?? null,
      projectId: authorSpec?.projectId ?? authorSession?.projectId ?? null,
      environmentId,
      upstreamTasks: [],
      outputSchema: verifierSchema,
      hopDepth: params.authorTask.hopDepth
    })

    return (await this.store.getTask(created.task.id)) ?? claim.task
  }

  /**
   * L021: Processes an independent Verifier's structured verdict.
   * - PASS: marks Author completed with merged evidence & wakes Lead ONCE.
   * - REJECT: dispatches auto-fix prompt back to Author without waking Lead while
   *   `fixRound < maxFixRounds` and budget permits; trips circuit breaker otherwise.
   */
  private async handleVerifierCompleted(
    verifierTask: OrchestrationTaskRecord,
    ctx: PendingVerificationContext
  ): Promise<void> {
    this.launchSpecs.delete(verifierTask.id)
    if (verifierTask.latestRunId) {
      this.inProcessRunIds.delete(verifierTask.latestRunId)
    }

    const authorTask = await this.store.getTask(ctx.authorTaskId)
    if (!authorTask || isTerminalOrchestrationTaskStatus(authorTask.status)) {
      return
    }

    const verdict = parseVerifierVerdict(verifierTask.structuredOutput)
    const mergedArtifacts = Array.from(
      new Set([...ctx.authorArtifactIds, ...verifierTask.artifactIds])
    )

    if (verdict.passed) {
      this.verifiedAuthorTaskIds.add(authorTask.id)
      const verifiedSummary = verdict.summary
        ? `${ctx.authorSummary}\n[Verified] ${verdict.summary}`
        : ctx.authorSummary
      await this.completeTask(authorTask.id, {
        summary: verifiedSummary,
        structuredOutput: ctx.authorStructuredOutput,
        artifactIds: mergedArtifacts
      })
      return
    }

    const nextFixRound = ctx.fixRound + 1
    if (nextFixRound <= ctx.maxFixRounds && authorTask.childSessionId) {
      const turnCheck = this.budgetGuard.consumeAutoTurn(authorTask.runGroupId, {
        sessionId: authorTask.childSessionId,
        taskId: authorTask.id,
        summary: `Verifier auto-fix round ${nextFixRound}/${ctx.maxFixRounds} for task '${authorTask.id}'`
      })
      if (turnCheck.allowed) {
        this.authorFixRounds.set(authorTask.id, nextFixRound)
        const fixRunId = `orch_run_${randomUUID()}`
        this.inProcessRunIds.add(fixRunId)
        const bumped = await this.store.transitionTaskAtomic(
          authorTask.id,
          ['dispatched'],
          {
            status: 'dispatched',
            latestRunId: fixRunId,
            attemptCount: authorTask.attemptCount + 1,
            artifactIds: mergedArtifacts
          },
          { expectedAttemptCount: authorTask.attemptCount }
        )
        if (bumped.updated && bumped.task) {
          this.emitTaskUpdated(bumped.task, 'status_changed')
          const fixPrompt = buildAuthorAutoFixPrompt({
            taskId: authorTask.id,
            fixRound: nextFixRound,
            maxFixRounds: ctx.maxFixRounds,
            verdict
          })
          await this.sessionBus.dispatchControlPlaneContinuation({
            targetSessionId: authorTask.childSessionId,
            runGroupId: authorTask.runGroupId,
            taskId: authorTask.id,
            runId: fixRunId,
            prompt: fixPrompt,
            dispatchKind: 'continuation_wakeup'
          })
          return
        }
        this.inProcessRunIds.delete(fixRunId)
      } else {
        await this.humanInbox.createBudgetEscalation({
          sessionId: authorTask.parentSessionId,
          taskId: authorTask.id,
          payload: {
            runGroupId: authorTask.runGroupId,
            reason: turnCheck.reason ?? 'auto_turns',
            currentCount: turnCheck.currentCount,
            limit: turnCheck.limit,
            summary:
              turnCheck.message ??
              `Verifier auto-fix loop halted by budget ceiling for task '${authorTask.id}'`
          }
        })
      }
    }

    this.authorFixRounds.delete(authorTask.id)
    const defectText =
      verdict.defects
        .map((d) => (d.file ? `${d.file}: ${d.description}` : d.description))
        .join('; ') ||
      verdict.summary ||
      'Verification criteria not met'
    await this.failTask(
      authorTask.id,
      `VERIFICATION_FAILED after ${ctx.fixRound}/${ctx.maxFixRounds} fix round(s): ${defectText}`,
      mergedArtifacts
    )
  }

  /**
   * Marks a task as `failed`, validates optional attempt/run guards against stale settlements,
   * fail-closed propagates failure to dependent pending tasks, frees concurrency slots,
   * and wakes the awaiting parent.
   */
  async failTask(
    taskId: string,
    errorSummary: string,
    artifactIds?: string[],
    guards?: {
      expectedRunId?: string
      expectedAttemptCount?: number
    }
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    if (guards) {
      if (
        (guards.expectedRunId !== undefined && existing.latestRunId !== guards.expectedRunId) ||
        (guards.expectedAttemptCount !== undefined &&
          existing.attemptCount !== guards.expectedAttemptCount) ||
        isTerminalOrchestrationTaskStatus(existing.status)
      ) {
        return existing
      }
    } else if (isTerminalOrchestrationTaskStatus(existing.status)) {
      assertValidTaskTransition(existing.status, 'failed', taskId)
    }

    const transition = await this.store.transitionTaskAtomic(
      taskId,
      ['pending', 'ready', 'dispatched', 'waiting_human'],
      {
        status: 'failed',
        summary: errorSummary || 'Task failed',
        ...(artifactIds ? { artifactIds } : {}),
        completedAt: this.clock.now()
      },
      {
        ...(guards?.expectedRunId !== undefined
          ? { expectedLatestRunId: guards.expectedRunId }
          : {}),
        ...(guards?.expectedAttemptCount !== undefined
          ? { expectedAttemptCount: guards.expectedAttemptCount }
          : {})
      }
    )

    if (!transition.updated || !transition.task) {
      if (guards) {
        return transition.task ?? existing
      }
      assertValidTaskTransition(transition.task?.status ?? existing.status, 'failed', taskId)
      return transition.task ?? existing
    }

    const failed = transition.task
    this.emitTaskUpdated(failed, 'status_changed')

    if (failed.childSessionId) {
      this.sessionBus.clearExpectedOutputSchema(failed.childSessionId)
      await this.sessionBus.updateSessionState(failed.childSessionId, {
        state: 'failed',
        activeRunId: null
      })
      await this.sessionBus.getAdapter().revokeSessionToken?.(failed.childSessionId)
    }
    await this.humanInbox.withdrawPendingForTask(failed.id, `Task failed: ${errorSummary}`)

    await this.convergeTerminalTask(failed, {
      propagateFailure: true,
      triggerParentWakeup: true
    })

    return failed
  }

  private async promoteReadyDependents(upstreamTask: OrchestrationTaskRecord): Promise<void> {
    const dependents = await this.store.listDependentTasks(upstreamTask.id, upstreamTask.runGroupId)
    const parentsToDrain = new Set<string>()

    for (const dependent of dependents) {
      if (dependent.status !== 'pending') continue
      let allCompleted = true
      for (const depId of dependent.dependsOn) {
        const dep = await this.store.getTask(depId)
        if (!dep || dep.status !== 'completed') {
          allCompleted = false
          break
        }
      }
      if (allCompleted) {
        await this.transitionTask(dependent.id, 'ready')
        parentsToDrain.add(dependent.parentSessionId)
      }
    }

    for (const parentId of parentsToDrain) {
      await this.tryDispatchReadyTasks(parentId, upstreamTask.runGroupId)
    }
  }

  private async propagateUpstreamFailure(failedUpstream: OrchestrationTaskRecord): Promise<void> {
    const queue: OrchestrationTaskRecord[] = [failedUpstream]
    const visited = new Set<string>([failedUpstream.id])

    while (queue.length > 0) {
      const current = queue.shift()!
      const dependents = await this.store.listDependentTasks(current.id, current.runGroupId)
      for (const dependent of dependents) {
        if (visited.has(dependent.id)) continue
        visited.add(dependent.id)
        if (dependent.status === 'pending' || dependent.status === 'ready') {
          const blocked = await this.transitionTask(dependent.id, 'failed', {
            summary: `Blocked by failed upstream task '${current.id}'`,
            completedAt: this.clock.now()
          })
          this.launchSpecs.delete(blocked.id)
          queue.push(blocked)
        }
      }
    }
  }

  /**
   * Transitions a dispatched task into `waiting_human` (decoupled from running stale timeout)
   * and schedules pausing the current active worker attempt once the in-flight `worker_ask`
   * call settles, preventing runaway token burn while preserving fast-answer races.
   */
  async markTaskWaitingHuman(
    taskId: string,
    options: { pauseActiveRun?: boolean } = {}
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }
    if (existing.status === 'waiting_human') {
      return existing
    }

    const transition = await this.store.transitionTaskAtomic(
      taskId,
      ['dispatched'],
      { status: 'waiting_human' },
      { expectedAttemptCount: existing.attemptCount }
    )
    if (!transition.updated || !transition.task) {
      const latest = transition.task ?? existing
      if (latest.status === 'waiting_human') return latest
      assertValidTaskTransition(latest.status, 'waiting_human', taskId)
      return latest
    }

    const updated = transition.task
    this.emitTaskUpdated(updated, 'status_changed')

    if (updated.childSessionId) {
      await this.sessionBus.updateSessionState(updated.childSessionId, {
        state: 'waiting_human',
        activeRunId: null
      })
    }

    // Pause the currently running attempt asynchronously after the `tuff_worker_ask` MCP response
    // returns, ONLY if the task is still parked in `waiting_human` on the same runId/attemptCount.
    const pausedRunId = updated.latestRunId
    const pausedAttemptCount = updated.attemptCount
    if (options.pauseActiveRun !== false && pausedRunId) {
      setImmediate(() => {
        void (async () => {
          const latest = await this.store.getTask(taskId).catch(() => null)
          if (
            !latest ||
            latest.status !== 'waiting_human' ||
            latest.latestRunId !== pausedRunId ||
            latest.attemptCount !== pausedAttemptCount
          ) {
            return
          }
          await this.sessionBus
            .getAdapter()
            .cancelRun?.(pausedRunId, 'Paused waiting for human or parent answer')
            .catch(() => undefined)
        })()
      })
    }

    return updated
  }

  /**
   * Resumes a `waiting_human` task after its inbox question is answered, allocating a fresh
   * `runId` and incrementing `attemptCount` atomically so late settlements from the paused
   * prior attempt are rejected as stale.
   */
  async resumeTaskFromHuman(
    taskId: string,
    answeredItem: OrchestrationInboxItem
  ): Promise<OrchestrationTaskRecord | null> {
    if (!isBlockingInboxItem(answeredItem)) {
      return null
    }
    const existing = await this.store.getTask(taskId)
    if (!existing || existing.status !== 'waiting_human') {
      return null
    }
    // Keep the task parked while another blocking inbox item remains pending.
    if (await this.humanInbox.isTaskWaitingHuman(taskId, answeredItem.id)) {
      return null
    }

    const resumeRunId = `orch_run_${randomUUID()}`
    const nextAttemptCount = existing.attemptCount + 1
    this.inProcessRunIds.add(resumeRunId)
    const transition = await this.store.transitionTaskAtomic(
      taskId,
      ['waiting_human'],
      {
        status: 'dispatched',
        latestRunId: resumeRunId,
        attemptCount: nextAttemptCount
      },
      { expectedAttemptCount: existing.attemptCount }
    )
    if (!transition.updated || !transition.task) {
      this.inProcessRunIds.delete(resumeRunId)
      return null
    }

    const resumed = transition.task
    this.emitTaskUpdated(resumed, 'status_changed')

    if (resumed.childSessionId) {
      const answeredItems = await this.store.listInboxItems({
        taskId,
        status: 'answered',
        unbounded: true
      })
      const supplementalGuidance = answeredItems.items.filter(
        (item) => item.id !== answeredItem.id && !isBlockingInboxItem(item) && item.answer
      )
      const promptParts = [
        `[Inbox Answer for ${answeredItem.id}]`,
        JSON.stringify(answeredItem.answer ?? {}, null, 2)
      ]
      for (const extra of supplementalGuidance) {
        promptParts.push(
          `\n[Supplemental Guidance for ${extra.id}]`,
          JSON.stringify(extra.answer ?? {}, null, 2)
        )
      }
      const answerPrompt = promptParts.join('\n')
      try {
        const dispatch = await this.sessionBus.dispatchControlPlaneContinuation({
          targetSessionId: resumed.childSessionId,
          runGroupId: resumed.runGroupId,
          taskId: resumed.id,
          runId: resumeRunId,
          prompt: answerPrompt,
          dispatchKind: 'human_answer'
        })
        if (dispatch.runId && dispatch.runId !== resumeRunId) {
          this.inProcessRunIds.add(dispatch.runId)
          await this.store.transitionTaskAtomic(
            resumed.id,
            ['dispatched'],
            { status: 'dispatched', latestRunId: dispatch.runId },
            { expectedAttemptCount: resumed.attemptCount }
          )
        }
      } catch (error) {
        this.inProcessRunIds.delete(resumeRunId)
        // Roll back ONLY if this exact resume attempt still owns the dispatched row
        // (never overwrite a concurrent cancellation with waiting_human).
        const rollback = await this.store
          .transitionTaskAtomic(
            taskId,
            ['dispatched'],
            {
              status: 'waiting_human',
              latestRunId: existing.latestRunId,
              attemptCount: existing.attemptCount
            },
            {
              expectedLatestRunId: resumeRunId,
              expectedAttemptCount: resumed.attemptCount
            }
          )
          .catch(() => ({ updated: false, task: null }))
        if (rollback.updated && rollback.task) {
          this.emitTaskUpdated(rollback.task, 'status_changed')
          await this.sessionBus
            .updateSessionState(resumed.childSessionId, { state: 'waiting_human' })
            .catch(() => undefined)
        }
        throw error
      }
    }
    return (await this.store.getTask(taskId)) ?? resumed
  }

  /**
   * Resumes a `waiting_human` task if its blocking question is withdrawn and no other blocking
   * pending inbox items remain for that task.
   */
  async resumeTaskFromWithdrawal(
    taskId: string,
    withdrawnItem: OrchestrationInboxItem
  ): Promise<OrchestrationTaskRecord | null> {
    if (!isBlockingInboxItem(withdrawnItem)) {
      return null
    }
    const existing = await this.store.getTask(taskId)
    if (!existing || existing.status !== 'waiting_human') {
      return null
    }

    const stillPending = await this.humanInbox.isTaskWaitingHuman(taskId, withdrawnItem.id)
    if (stillPending) {
      return null
    }

    const resumeRunId = `orch_run_${randomUUID()}`
    const nextAttemptCount = existing.attemptCount + 1
    this.inProcessRunIds.add(resumeRunId)
    const transition = await this.store.transitionTaskAtomic(
      taskId,
      ['waiting_human'],
      {
        status: 'dispatched',
        latestRunId: resumeRunId,
        attemptCount: nextAttemptCount
      },
      { expectedAttemptCount: existing.attemptCount }
    )
    if (!transition.updated || !transition.task) {
      this.inProcessRunIds.delete(resumeRunId)
      return null
    }

    const resumed = transition.task
    this.emitTaskUpdated(resumed, 'status_changed')

    if (resumed.childSessionId) {
      const answeredItems = await this.store.listInboxItems({
        taskId,
        status: 'answered',
        unbounded: true
      })
      const supplementalGuidance = answeredItems.items.filter(
        (item) => !isBlockingInboxItem(item) && item.answer
      )
      const reason =
        withdrawnItem.answer && typeof withdrawnItem.answer.text === 'string'
          ? withdrawnItem.answer.text
          : 'Question withdrawn'
      const promptParts = [
        `[Inbox Question Withdrawn for ${withdrawnItem.id}]`,
        `Reason: ${reason}`,
        'Proceed with your assigned objective without waiting for this question.'
      ]
      for (const extra of supplementalGuidance) {
        promptParts.push(
          `\n[Supplemental Guidance for ${extra.id}]`,
          JSON.stringify(extra.answer ?? {}, null, 2)
        )
      }
      const withdrawPrompt = promptParts.join('\n')
      try {
        const dispatch = await this.sessionBus.dispatchControlPlaneContinuation({
          targetSessionId: resumed.childSessionId,
          runGroupId: resumed.runGroupId,
          taskId: resumed.id,
          runId: resumeRunId,
          prompt: withdrawPrompt,
          dispatchKind: 'human_answer'
        })
        if (dispatch.runId && dispatch.runId !== resumeRunId) {
          this.inProcessRunIds.add(dispatch.runId)
          await this.store.transitionTaskAtomic(
            resumed.id,
            ['dispatched'],
            { status: 'dispatched', latestRunId: dispatch.runId },
            { expectedAttemptCount: resumed.attemptCount }
          )
        }
      } catch (error) {
        this.inProcessRunIds.delete(resumeRunId)
        const rollback = await this.store
          .transitionTaskAtomic(
            taskId,
            ['dispatched'],
            {
              status: 'waiting_human',
              latestRunId: existing.latestRunId,
              attemptCount: existing.attemptCount
            },
            {
              expectedLatestRunId: resumeRunId,
              expectedAttemptCount: resumed.attemptCount
            }
          )
          .catch(() => ({ updated: false, task: null }))
        if (rollback.updated && rollback.task) {
          this.emitTaskUpdated(rollback.task, 'status_changed')
          await this.sessionBus
            .updateSessionState(resumed.childSessionId, { state: 'waiting_human' })
            .catch(() => undefined)
        }
        throw error
      }
    }
    return (await this.store.getTask(taskId)) ?? resumed
  }

  /**
   * Reactive Wakeup when a child task asks its parent coordinator (`tuff_worker_ask(target='parent')`).
   */
  async handleParentQuestionAsked(questionItem: OrchestrationInboxItem): Promise<void> {
    let parentSessionId: string | null = null
    let runGroupId: string | null = null

    if (questionItem.taskId) {
      const task = await this.store.getTask(questionItem.taskId)
      if (task) {
        parentSessionId = task.awaitsParentSessionId ?? task.parentSessionId
        runGroupId = task.runGroupId
      }
    }
    if (!parentSessionId) {
      const session = await this.store.getSessionRecord(questionItem.sessionId)
      parentSessionId = session?.parentSessionId ?? null
      runGroupId = runGroupId ?? session?.rootRunGroupId ?? null
    }
    if (!parentSessionId) return

    const effectiveRunGroupId = runGroupId ?? `rg_${parentSessionId}`
    await this.triggerParentWakeup({
      reason: 'child_question',
      parentSessionId,
      runGroupId: effectiveRunGroupId,
      questionItem
    })
  }

  private async maybeTriggerParentWakeup(settledTask: OrchestrationTaskRecord): Promise<void> {
    const parentSessionId = settledTask.awaitsParentSessionId
    if (!parentSessionId) return
    // Do not claim or deliver parent continuations while session orchestration is disabled;
    // leave `awaitsParentSessionId` intact so delivery remains eligible once re-enabled.
    if (!this.isEnabledFn()) return

    const claimedWave = await this.store.claimAwaitedTasksForWakeup({
      runGroupId: settledTask.runGroupId,
      parentSessionId,
      policy: this.wakeupPolicy,
      settledTaskId: settledTask.id
    })
    if (claimedWave.length === 0) return

    try {
      await this.triggerParentWakeup({
        reason: 'tasks_settled',
        parentSessionId,
        runGroupId: settledTask.runGroupId,
        settledTasks: claimedWave.map(toUpstreamResult)
      })
    } catch (error) {
      // Restore the wait markers so a transient parent admission failure (e.g. WORKSPACE_QUEUE_FULL)
      // leaves the settled wave durably retryable instead of silently lost.
      await this.store
        .restoreAwaitedTasksForWakeup(
          claimedWave.map((task) => task.id),
          parentSessionId
        )
        .catch(() => undefined)
      throw error
    }
  }

  /**
   * Replays any terminal awaited task waves whose parent wakeup was deferred (e.g. while
   * disabled or after a transient queue-full rejection).
   */
  async replayPendingWakeups(): Promise<number> {
    if (!this.isEnabledFn()) return 0
    const pending = await this.store.listPendingAwaitedTerminalTasks()
    let delivered = 0
    const seenAllSettled = new Set<string>()
    for (const task of pending) {
      const parentId = task.awaitsParentSessionId
      if (!parentId) continue
      if (this.wakeupPolicy === 'all_settled') {
        const key = `${task.runGroupId}\0${parentId}`
        if (seenAllSettled.has(key)) continue
        seenAllSettled.add(key)
      }
      try {
        await this.maybeTriggerParentWakeup(task)
        delivered += 1
      } catch {
        // Wait markers remain restored in SQLite for future retry.
      }
    }
    return delivered
  }

  private async triggerParentWakeup(event: ReactiveWakeupEvent): Promise<void> {
    const budgetCheck = this.budgetGuard.consumeAutoTurn(event.runGroupId, {
      sessionId: event.parentSessionId,
      summary: `Reactive wakeup for '${event.parentSessionId}' exceeded maxAutoTurnsWithoutHuman`
    })

    if (!budgetCheck.allowed) {
      const existingParked = this.parkedWakeups.get(event.runGroupId) ?? []
      existingParked.push({
        parentSessionId: event.parentSessionId,
        runGroupId: event.runGroupId,
        reason: event.reason,
        settledTasks: event.settledTasks,
        questionItem: event.questionItem
      })
      this.parkedWakeups.set(event.runGroupId, existingParked)

      await this.humanInbox.createBudgetEscalation({
        sessionId: event.parentSessionId,
        payload: {
          runGroupId: event.runGroupId,
          reason: 'auto_turns',
          currentCount: budgetCheck.currentCount,
          limit: budgetCheck.limit,
          summary: budgetCheck.message ?? 'Automated wakeup budget exceeded'
        }
      })
      return
    }

    if (this.hooks.onParentWakeup) {
      await this.hooks.onParentWakeup(event)
    }

    const parentSession = await this.store.getSessionRecord(event.parentSessionId)
    if (parentSession) {
      await this.sessionBus.dispatchControlPlaneContinuation({
        targetSessionId: event.parentSessionId,
        runGroupId: event.runGroupId,
        prompt: buildParentWakeupPrompt(event),
        upstreamTasks: event.settledTasks,
        dispatchKind: 'continuation_wakeup'
      })
    }
  }

  /**
   * Cascading `tuff_task_cancel`:
   * - Cancels target task, all descendant subtasks (spawned by child sessions), and all
   *   downstream dependent tasks in the same run group.
   * - Cancels active runs, revokes per-session tokens, withdraws pending inbox items, and
   *   releases clean worktrees only (preserving dirty worktrees).
   */
  async cancelTask(
    caller: OrchestrationCallerContext,
    request: OrchestrationCancelTaskRequest,
    options?: {
      expectedRunId?: string
      expectedAttemptCount?: number
    }
  ): Promise<OrchestrationCancelTaskResult> {
    const taskId = request.taskId?.trim()
    if (!taskId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'taskId is required'
      )
    }

    const rootTask = await this.store.getTask(taskId)
    if (!rootTask) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    const callerEnv = caller.environmentId?.trim() || undefined
    if (caller.kind === 'session' || callerEnv) {
      const [childSession, parentSession] = await Promise.all([
        rootTask.childSessionId ? this.store.getSessionRecord(rootTask.childSessionId) : null,
        this.store.getSessionRecord(rootTask.parentSessionId)
      ])
      const launchSpec = this.launchSpecs.get(rootTask.id)

      const authoritativeEnv =
        childSession?.environmentId?.trim() ||
        launchSpec?.environmentId?.trim() ||
        parentSession?.environmentId?.trim() ||
        undefined

      if (callerEnv) {
        if (!authoritativeEnv) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.UnauthorizedCaller,
            `Cannot verify authoritative environment for task '${taskId}'; refusing cancellation`
          )
        }
        if (authoritativeEnv !== callerEnv) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.UnauthorizedCaller,
            `Caller environment '${callerEnv}' cannot cancel task '${taskId}' in environment '${authoritativeEnv}'`
          )
        }
      }

      if (caller.kind === 'session') {
        const authoritativeCeiling =
          childSession?.permissionCeiling ??
          launchSpec?.permissionCeiling ??
          parentSession?.permissionCeiling
        if (!authoritativeCeiling) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.UnauthorizedCaller,
            `Cannot verify authoritative permission ceiling for task '${taskId}'; refusing cancellation`
          )
        }
        assertMonotonicPermissionCeiling(
          authoritativeCeiling,
          caller.permissionCeiling,
          `task '${taskId}'`
        )
      }
    }

    const groupTasks = await this.store.listTasks({
      runGroupId: rootTask.runGroupId,
      limit: 1000
    })

    // Collect full cascade set: target + descendants (by childSessionId -> parentSessionId) + dependents (by dependsOn).
    const cascadeMap = new Map<string, OrchestrationTaskRecord>()
    const queue: OrchestrationTaskRecord[] = [rootTask]
    cascadeMap.set(rootTask.id, rootTask)

    while (queue.length > 0) {
      const current = queue.shift()!
      for (const candidate of groupTasks) {
        if (cascadeMap.has(candidate.id)) continue
        const isDescendant =
          Boolean(current.childSessionId) && candidate.parentSessionId === current.childSessionId
        const isDependent = candidate.dependsOn.includes(current.id)
        if (isDescendant || isDependent) {
          cascadeMap.set(candidate.id, candidate)
          queue.push(candidate)
        }
      }
    }

    const cancelledTaskIds: string[] = []
    const cancelledRunIds: string[] = []
    const cancelledChildSessionIds = new Set<string>()
    const cancelledTasks: OrchestrationTaskRecord[] = []
    const affectedParents = new Set<string>()
    const reason = request.reason?.trim() || 'Cancelled'
    const adapter = this.sessionBus.getAdapter()

    for (const task of cascadeMap.values()) {
      if (isTerminalOrchestrationTaskStatus(task.status)) continue

      const isRoot = task.id === rootTask.id
      const rootGuards =
        isRoot && (options?.expectedRunId || typeof options?.expectedAttemptCount === 'number')
          ? {
              ...(options.expectedRunId ? { expectedLatestRunId: options.expectedRunId } : {}),
              ...(typeof options.expectedAttemptCount === 'number'
                ? { expectedAttemptCount: options.expectedAttemptCount }
                : {})
            }
          : undefined

      const transition = await this.store.transitionTaskAtomic(
        task.id,
        ['pending', 'ready', 'dispatched', 'waiting_human'],
        {
          status: 'cancelled',
          summary: reason,
          completedAt: this.clock.now()
        },
        rootGuards
      )
      if (!transition.updated || !transition.task) {
        // If a run-guarded root cancellation lost ownership to a newer attempt/status,
        // stop immediately and never cascade into replacement work or dependents.
        if (isRoot && rootGuards) {
          return {
            taskId: rootTask.id,
            cancelledTaskIds: [],
            cancelledRunIds: []
          }
        }
        continue
      }

      const cancelled = transition.task
      if (cancelled.latestRunId) {
        this.inProcessRunIds.delete(cancelled.latestRunId)
      }
      this.emitTaskUpdated(cancelled, 'cancelled')
      cancelledTaskIds.push(cancelled.id)
      cancelledTasks.push(cancelled)
      affectedParents.add(cancelled.parentSessionId)
      this.launchSpecs.delete(cancelled.id)

      if (cancelled.latestRunId && adapter.cancelRun) {
        const confirmed = await adapter.cancelRun(cancelled.latestRunId, reason).catch(() => false)
        if (confirmed === true) {
          cancelledRunIds.push(cancelled.latestRunId)
        }
      }

      if (cancelled.childSessionId) {
        cancelledChildSessionIds.add(cancelled.childSessionId)
        this.sessionBus.clearExpectedOutputSchema(cancelled.childSessionId)
        const sessionRecord = await this.store.getSessionRecord(cancelled.childSessionId)
        await this.sessionBus.updateSessionState(cancelled.childSessionId, {
          state: 'cancelled',
          activeRunId: null
        })
        await adapter.revokeSessionToken?.(cancelled.childSessionId)

        // Only release clean worktrees; preserve dirty worktrees with uncommitted changes.
        if (sessionRecord?.worktreeId && adapter.releaseWorktreeIfClean) {
          await adapter.releaseWorktreeIfClean(sessionRecord.worktreeId)
        }
      }

      await this.humanInbox.withdrawPendingForTask(cancelled.id, reason)
    }

    // Drain any queued ready tasks for unaffected siblings.
    for (const parentId of affectedParents) {
      if (!cancelledChildSessionIds.has(parentId)) {
        await this.tryDispatchReadyTasks(parentId, rootTask.runGroupId)
      }
    }

    // Unified convergence: if cancelling these tasks settled the last remaining awaited tasks
    // for a surviving parent session, trigger its Reactive Wakeup so it never hangs forever!
    const notifiedParents = new Set<string>()
    for (const cancelled of cancelledTasks) {
      const awaitingParent = cancelled.awaitsParentSessionId
      if (!awaitingParent || cancelledChildSessionIds.has(awaitingParent)) {
        continue
      }
      if (this.wakeupPolicy === 'all_settled') {
        if (notifiedParents.has(awaitingParent)) continue
        notifiedParents.add(awaitingParent)
      }
      await this.maybeTriggerParentWakeup(cancelled)
    }

    return {
      taskId: rootTask.id,
      cancelledTaskIds,
      cancelledRunIds
    }
  }

  /**
   * Human-only budget extension + automatic drain of queued ready tasks and parked wakeups.
   */
  async extendBudgetAndResume(
    caller: OrchestrationCallerContext,
    request: OrchestrationExtendBudgetRequest
  ): Promise<OrchestrationExtendBudgetResult> {
    const policy = this.budgetGuard.extendBudget(caller, request)

    if (request.inboxItemId) {
      const existing = await this.humanInbox.getInboxItem(request.inboxItemId)
      if (existing && existing.status === 'pending' && existing.kind === 'budget_escalation') {
        await this.humanInbox.resolveBudgetEscalation(
          caller,
          request.inboxItemId,
          request.additionalAutoTurns
        )
      }
    }

    // Resume queued ready tasks in this runGroup.
    const readyTasks = await this.store.listTasks({
      runGroupId: request.runGroupId,
      statuses: ['ready'],
      limit: 200
    })
    const parents = new Set(readyTasks.map((t) => t.parentSessionId))
    const resumedTaskIds: string[] = []
    for (const parentId of parents) {
      const dispatched = await this.tryDispatchReadyTasks(parentId, request.runGroupId)
      resumedTaskIds.push(...dispatched)
    }

    // Replay any parked reactive wakeups for this runGroup.
    const parked = this.parkedWakeups.get(request.runGroupId)
    if (parked && parked.length > 0) {
      this.parkedWakeups.delete(request.runGroupId)
      for (const entry of parked) {
        await this.triggerParentWakeup(entry)
      }
    }

    return {
      runGroupId: request.runGroupId,
      policy,
      resumedTaskIds
    }
  }
}
