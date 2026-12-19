import { randomUUID } from 'node:crypto'
import {
  clampPermissionCeiling,
  isSessionPermissionLevel,
  isTerminalOrchestrationTaskStatus,
  SessionOrchestrationErrorCode,
  type OrchestrationCancelTaskRequest,
  type OrchestrationCancelTaskResult,
  type OrchestrationDelegateTaskRequest,
  type OrchestrationDelegateTaskResult,
  type OrchestrationExtendBudgetRequest,
  type OrchestrationExtendBudgetResult,
  type OrchestrationInboxItem,
  type OrchestrationInboxQuestionPayload,
  type OrchestrationTaskRecord,
  type OrchestrationTaskStatus,
  type OrchestrationTaskStatusResult,
  type OrchestrationTaskUpdatedPayload,
  type OrchestrationUpstreamTaskResult,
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
import type { HumanInboxService } from './human-inbox-service'
import { assertMonotonicPermissionCeiling, type SessionBusService } from './session-bus-service'
import type { SessionOrchestrationStore } from './session-orchestration-store'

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
  hooks?: TaskDagEngineHooks
}

interface PendingTaskLaunchSpec {
  permissionCeiling: SessionPermissionLevel
  worktree?: OrchestrationWorktreeSpec
  cwd?: string | null
  projectId?: string | null
  environmentId?: string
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
      'Respond by answering this inbox item so the blocked worker can resume.'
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
  private hooks: TaskDagEngineHooks

  private readonly launchSpecs = new Map<string, PendingTaskLaunchSpec>()
  private readonly parkedWakeups = new Map<string, ParkedWakeupEntry[]>()
  private readonly dispatchingTaskIds = new Set<string>()
  private readonly inflightDispatchesByParent = new Map<string, number>()

  constructor(options: TaskDagEngineOptions) {
    this.store = options.store
    this.budgetGuard = options.budgetGuard
    this.humanInbox = options.humanInbox
    this.sessionBus = options.sessionBus
    this.clock = options.clock ?? systemOrchestrationClock
    this.wakeupPolicy = options.wakeupPolicy ?? 'all_settled'
    this.hooks = options.hooks ?? {}
  }

  setHooks(hooks: TaskDagEngineHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  private emitTaskUpdated(
    task: OrchestrationTaskRecord,
    reason: OrchestrationTaskUpdatedPayload['reason']
  ): void {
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

    const environmentId = request.environmentId?.trim() || 'local'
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
      clientRequestId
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
      cwd: request.cwd ?? null,
      projectId: request.projectId ?? parentSession?.projectId ?? null,
      environmentId
    })

    this.emitTaskUpdated(createdResult.task, 'created')

    if (allDepsCompleted) {
      await this.transitionTask(createdResult.task.id, 'ready')
      await this.tryDispatchReadyTasks(parentSessionId, runGroupId)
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
    const task = await this.store.getTask(taskId)
    if (!task) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }
    const artifacts = await this.store.listArtifactsByIds(task.artifactIds)
    return { task, artifacts }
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
   * and `maxAutoTurnsWithoutHuman`, automatically assembling upstream task results.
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
      // so concurrent `tryDispatchReadyTasks` calls (e.g. sibling completion during worktree
      // setup) can never double-dispatch the same ready task or overshoot maxConcurrentChildren.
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
      try {
        const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
          sessionId: parentSessionId,
          taskId: latestTask.id
        })
        if (!turnCheck.allowed) {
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

          const dispatch = await this.sessionBus.dispatchTaskExecution({
            taskId: latestTask.id,
            runGroupId: latestTask.runGroupId,
            parentSessionId: latestTask.parentSessionId,
            existingChildSessionId: latestTask.childSessionId,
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
            hopDepth: latestTask.hopDepth
          })

          await this.transitionTask(latestTask.id, 'dispatched', {
            childSessionId: dispatch.childSessionId,
            latestRunId: dispatch.runId,
            attemptCount: latestTask.attemptCount + 1
          })
          // Persisted `dispatched` row now accounts for the concurrency slot.
          releaseInflightSlot()
          dispatchedIds.push(latestTask.id)
        }
      } catch (error) {
        // Release the inflight capacity slot BEFORE failTask drains waiting ready siblings,
        // while keeping `dispatchingTaskIds` held until failure cleanup completes.
        releaseInflightSlot()
        const current = await this.store.getTask(latestTask.id)
        if (current && !isTerminalOrchestrationTaskStatus(current.status)) {
          const message = error instanceof Error ? error.message : String(error)
          await this.failTask(latestTask.id, `Dispatch failed: ${message}`)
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
   * Marks a dispatched task as `completed`, enforces `outputSchema` when declared,
   * automatically promotes & injects upstream results into dependent ready tasks,
   * frees concurrency slots, and triggers Reactive Wakeup on `awaitsParentSessionId`.
   */
  async completeTask(
    taskId: string,
    result: {
      summary?: string | null
      structuredOutput?: unknown
      artifactIds?: string[]
    } = {}
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    assertValidTaskTransition(existing.status, 'completed', taskId)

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

    const completed = await this.transitionTask(taskId, 'completed', {
      summary: result.summary ?? existing.summary ?? 'Completed',
      structuredOutput: structuredOutput ?? null,
      artifactIds,
      completedAt: this.clock.now()
    })

    if (completed.childSessionId) {
      this.sessionBus.clearExpectedOutputSchema(completed.childSessionId)
      const updatedSession = await this.sessionBus.updateSessionState(completed.childSessionId, {
        state: 'completed',
        activeRunId: null
      })
      if (updatedSession) {
        // Revoke ephemeral per-session token on completion.
        await this.sessionBus.getAdapter().revokeSessionToken?.(completed.childSessionId)
      }
    }

    this.launchSpecs.delete(completed.id)

    // 1. Promote downstream dependents and inject upstream results before checking parent wakeup.
    await this.promoteReadyDependents(completed)

    // 2. Drain any queued sibling ready tasks now that a concurrency slot opened.
    await this.tryDispatchReadyTasks(completed.parentSessionId, completed.runGroupId)

    // 3. Trigger Reactive Wakeup / Invocation Continuation when awaited tasks settle.
    await this.maybeTriggerParentWakeup(completed)

    return completed
  }

  /**
   * Marks a task as `failed`, fail-closed propagates failure to dependent pending tasks,
   * frees concurrency slots, and wakes the awaiting parent.
   */
  async failTask(
    taskId: string,
    errorSummary: string,
    artifactIds?: string[]
  ): Promise<OrchestrationTaskRecord> {
    const existing = await this.store.getTask(taskId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.TaskNotFound,
        `Task '${taskId}' not found`
      )
    }

    if (isTerminalOrchestrationTaskStatus(existing.status)) {
      assertValidTaskTransition(existing.status, 'failed', taskId)
    }

    const failed = await this.transitionTask(taskId, 'failed', {
      summary: errorSummary || 'Task failed',
      ...(artifactIds ? { artifactIds } : {}),
      completedAt: this.clock.now()
    })

    if (failed.childSessionId) {
      this.sessionBus.clearExpectedOutputSchema(failed.childSessionId)
      await this.sessionBus.updateSessionState(failed.childSessionId, {
        state: 'failed',
        activeRunId: null
      })
      await this.sessionBus.getAdapter().revokeSessionToken?.(failed.childSessionId)
    }
    await this.humanInbox.withdrawPendingForTask(failed.id, `Task failed: ${errorSummary}`)
    this.launchSpecs.delete(failed.id)

    // Fail-closed cascade to pending downstream dependents.
    await this.propagateUpstreamFailure(failed)

    await this.tryDispatchReadyTasks(failed.parentSessionId, failed.runGroupId)
    await this.maybeTriggerParentWakeup(failed)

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
   * Transitions a dispatched task into `waiting_human` (decoupled from running stale timeout).
   */
  async markTaskWaitingHuman(taskId: string): Promise<OrchestrationTaskRecord> {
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
    const updated = await this.transitionTask(taskId, 'waiting_human')
    if (updated.childSessionId) {
      await this.sessionBus.updateSessionState(updated.childSessionId, {
        state: 'waiting_human'
      })
    }
    return updated
  }

  /**
   * Resumes a `waiting_human` task after its inbox question is answered.
   */
  async resumeTaskFromHuman(
    taskId: string,
    answeredItem: OrchestrationInboxItem
  ): Promise<OrchestrationTaskRecord | null> {
    const existing = await this.store.getTask(taskId)
    if (!existing || existing.status !== 'waiting_human') {
      return null
    }

    const resumed = await this.transitionTask(taskId, 'dispatched')
    if (resumed.childSessionId) {
      const answerPrompt = [
        `[Inbox Answer for ${answeredItem.id}]`,
        JSON.stringify(answeredItem.answer ?? {}, null, 2)
      ].join('\n')
      try {
        await this.sessionBus.dispatchControlPlaneContinuation({
          targetSessionId: resumed.childSessionId,
          runGroupId: resumed.runGroupId,
          taskId: resumed.id,
          prompt: answerPrompt,
          dispatchKind: 'human_answer'
        })
      } catch (error) {
        // Roll back task & child session state to waiting_human so the human can retry once
        // workspace queue capacity or runtime availability recovers.
        const reverted = await this.store
          .updateTask(taskId, { status: 'waiting_human' })
          .catch(() => null)
        if (reverted) {
          this.emitTaskUpdated(reverted, 'status_changed')
        }
        await this.sessionBus
          .updateSessionState(resumed.childSessionId, { state: 'waiting_human' })
          .catch(() => undefined)
        throw error
      }
    }
    return resumed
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

    const awaitedTasks = await this.store.listTasks({
      runGroupId: settledTask.runGroupId,
      awaitsParentSessionId: parentSessionId,
      limit: 500
    })

    if (this.wakeupPolicy === 'all_settled') {
      const hasNonTerminal = awaitedTasks.some(
        (task) => !isTerminalOrchestrationTaskStatus(task.status)
      )
      if (hasNonTerminal) return
    }

    const settledList =
      this.wakeupPolicy === 'all_settled'
        ? awaitedTasks.map(toUpstreamResult)
        : [toUpstreamResult(settledTask)]

    await this.triggerParentWakeup({
      reason: 'tasks_settled',
      parentSessionId,
      runGroupId: settledTask.runGroupId,
      settledTasks: settledList
    })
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
    request: OrchestrationCancelTaskRequest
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

    if (caller.kind === 'session' && rootTask.childSessionId) {
      const childSession = await this.store.getSessionRecord(rootTask.childSessionId)
      if (childSession) {
        assertMonotonicPermissionCeiling(
          childSession.permissionCeiling,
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
    const affectedParents = new Set<string>()
    const reason = request.reason?.trim() || 'Cancelled'
    const adapter = this.sessionBus.getAdapter()

    for (const task of cascadeMap.values()) {
      if (isTerminalOrchestrationTaskStatus(task.status)) continue

      await this.transitionTask(task.id, 'cancelled', {
        summary: reason,
        completedAt: this.clock.now()
      })
      cancelledTaskIds.push(task.id)
      affectedParents.add(task.parentSessionId)
      this.launchSpecs.delete(task.id)

      if (task.latestRunId) {
        if (adapter.cancelRun) {
          await adapter.cancelRun(task.latestRunId, reason)
        }
        cancelledRunIds.push(task.latestRunId)
      }

      if (task.childSessionId) {
        this.sessionBus.clearExpectedOutputSchema(task.childSessionId)
        const sessionRecord = await this.store.getSessionRecord(task.childSessionId)
        await this.sessionBus.updateSessionState(task.childSessionId, {
          state: 'cancelled',
          activeRunId: null
        })
        await adapter.revokeSessionToken?.(task.childSessionId)

        // Only release clean worktrees; preserve dirty worktrees with uncommitted changes.
        if (sessionRecord?.worktreeId && adapter.releaseWorktreeIfClean) {
          await adapter.releaseWorktreeIfClean(sessionRecord.worktreeId)
        }
      }

      await this.humanInbox.withdrawPendingForTask(task.id, reason)
    }

    // Drain any queued ready tasks for unaffected siblings.
    for (const parentId of affectedParents) {
      await this.tryDispatchReadyTasks(parentId, rootTask.runGroupId)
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
