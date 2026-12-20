import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import * as schema from '../../db/schema'
import { readSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import { OrchestrationBudgetGuard } from './budget-guard'
import { createHostHumanCaller, type OrchestrationCallerContext } from './errors'
import { HumanInboxService } from './human-inbox-service'
import {
  buildBuiltinExecutorDescriptors,
  SessionBusService,
  type SessionDispatchRequest,
  type SessionExecutionAdapter
} from './session-bus-service'
import { SessionOrchestrationStore } from './session-orchestration-store'
import { TaskDagEngine, type ReactiveWakeupEvent } from './task-dag-engine'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

describe('TaskDagEngine (upstream injection, reactive wakeup, cascade cancel)', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let clockMs: number
  let store: SessionOrchestrationStore
  let budgetGuard: OrchestrationBudgetGuard
  let humanInbox: HumanInboxService
  let sessionBus: SessionBusService
  let dag: TaskDagEngine

  let dispatches: SessionDispatchRequest[]
  let cancelledRuns: string[]
  let revokedTokens: string[]
  let dirtyWorktrees: Set<string>
  let releasedWorktrees: string[]
  let wakeupEvents: ReactiveWakeupEvent[]

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-dag-'))
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    clockMs = 1_790_000_000_000

    dispatches = []
    cancelledRuns = []
    revokedTokens = []
    dirtyWorktrees = new Set()
    releasedWorktrees = []
    wakeupEvents = []

    let writeTail: Promise<unknown> = Promise.resolve()
    store = new SessionOrchestrationStore({
      getDb: () => db,
      scheduleWrite: async <T>(_label: string, op: () => Promise<T>): Promise<T> => {
        const next = writeTail.then(op, op)
        writeTail = next.then(
          () => undefined,
          () => undefined
        )
        return await next
      },
      clock: { now: () => clockMs }
    })
    budgetGuard = new OrchestrationBudgetGuard({
      defaultPolicy: {
        maxHopDepth: 4,
        maxAutoTurnsWithoutHuman: 12,
        maxConcurrentChildren: 2,
        maxPingPongTurns: 3
      }
    })
    humanInbox = new HumanInboxService({ store })

    let runSeq = 0
    let wtSeq = 0
    const adapter: SessionExecutionAdapter = {
      async listExecutors(envId = 'local') {
        return buildBuiltinExecutorDescriptors(envId)
      },
      async dispatchSession(request) {
        dispatches.push(request)
        runSeq += 1
        return { accepted: true, mode: request.mode, runId: request.runId ?? `run-${runSeq}` }
      },
      async cancelRun(runId) {
        cancelledRuns.push(runId)
        return true
      },
      async acquireWorktree(options) {
        wtSeq += 1
        return {
          worktreeId: `wt-${wtSeq}`,
          worktreePath: join(tmpDir, `wt-${wtSeq}`),
          branch: `tuff/${options.slug ?? `wt-${wtSeq}`}`
        }
      },
      async releaseWorktreeIfClean(worktreeId) {
        if (dirtyWorktrees.has(worktreeId)) {
          return { removed: false, dirty: true }
        }
        releasedWorktrees.push(worktreeId)
        return { removed: true, dirty: false }
      },
      async revokeSessionToken(sessionId) {
        revokedTokens.push(sessionId)
      }
    }

    sessionBus = new SessionBusService({
      store,
      budgetGuard,
      humanInbox,
      adapter,
      clock: { now: () => clockMs }
    })

    dag = new TaskDagEngine({
      store,
      budgetGuard,
      humanInbox,
      sessionBus,
      clock: { now: () => clockMs },
      hooks: {
        onParentWakeup: (event) => {
          wakeupEvents.push(event)
        }
      }
    })

    humanInbox.setHooks({
      onTaskWaitingHuman: async (taskId) => {
        await dag.markTaskWaitingHuman(taskId)
      },
      onParentQuestionAsked: async (item) => {
        await dag.handleParentQuestionAsked(item)
      },
      onQuestionAnswered: async (item) => {
        if (!item.taskId) return null
        const resumed = await dag.resumeTaskFromHuman(item.taskId, item)
        return resumed?.id ?? null
      }
    })

    await store.ensureSessionRecord({
      sessionId: 'sess-lead',
      title: 'Lead Tuffer',
      role: 'lead',
      rootRunGroupId: 'rg-main',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write'
    })
  })

  afterEach(async () => {
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  const leadCaller = (): OrchestrationCallerContext => ({
    kind: 'session',
    sessionId: 'sess-lead',
    runGroupId: 'rg-main',
    permissionCeiling: 'workspace-write',
    hopDepth: 0
  })

  it('runs Lead -> T1(Claude) -> T2(Codex dependsOn=[T1] + outputSchema), injects upstream artifacts/output, and wakes Lead only after DAG settles', async () => {
    const t1Res = await dag.delegateTask(leadCaller(), {
      objective: 'Refactor search cache in isolated worktree',
      executorProfileId: 'profile:cli:claude',
      worktree: { slug: 'cache-refactor' },
      cwd: tmpDir,
      clientRequestId: 'req-t1'
    })
    expect(t1Res.deduplicated).toBe(false)
    expect(t1Res.status).toBe('dispatched')
    expect(t1Res.childSessionId).toBeTruthy()

    // Duplicate (parentSessionId, clientRequestId) returns identical task without re-dispatching.
    const t1Dup = await dag.delegateTask(leadCaller(), {
      objective: 'Duplicate request',
      executorProfileId: 'profile:cli:claude',
      clientRequestId: 'req-t1'
    })
    expect(t1Dup.deduplicated).toBe(true)
    expect(t1Dup.taskId).toBe(t1Res.taskId)
    expect(dispatches).toHaveLength(1)
    expect(readSchedulerProfileAuthority(dispatches[0]!.invokeOptions)).toBe('profile:cli:claude')

    // Delegate T2 depending on T1 with strict outputSchema.
    clockMs += 1000
    const reviewSchema = {
      type: 'object',
      required: ['approved', 'findings'],
      additionalProperties: false,
      properties: {
        approved: { type: 'boolean' },
        findings: { type: 'array', items: { type: 'string' } }
      }
    }
    const t2Res = await dag.delegateTask(leadCaller(), {
      objective: 'Review cache refactor diff',
      executorProfileId: 'profile:cli:codex',
      dependsOn: [t1Res.taskId],
      outputSchema: reviewSchema,
      clientRequestId: 'req-t2'
    })
    expect(t2Res.status).toBe('pending')
    expect(dispatches).toHaveLength(1) // T2 waits for T1.

    // T1 completes with summary, structuredOutput, and artifactIds.
    await dag.completeTask(t1Res.taskId, {
      summary: 'Refactored LRU cache and passed unit tests',
      structuredOutput: { filesChanged: 3 },
      artifactIds: ['art_diff_01', 'art_test_02']
    })

    // Lead MUST NOT wake prematurely while T2 is still running.
    expect(wakeupEvents).toHaveLength(0)
    expect(revokedTokens).toContain(t1Res.childSessionId)

    // T2 was automatically promoted pending -> ready -> dispatched with T1 upstream injection!
    expect(dispatches).toHaveLength(2)
    const t2Dispatch = dispatches[1]!
    expect(t2Dispatch.taskId).toBe(t2Res.taskId)
    expect(readSchedulerProfileAuthority(t2Dispatch.invokeOptions)).toBe('profile:cli:codex')
    expect(t2Dispatch.upstreamTasks).toEqual([
      {
        taskId: t1Res.taskId,
        status: 'completed',
        summary: 'Refactored LRU cache and passed unit tests',
        structuredOutput: { filesChanged: 3 },
        artifactIds: ['art_diff_01', 'art_test_02']
      }
    ])
    expect(t2Dispatch.prompt).toContain('art_diff_01')
    expect(t2Dispatch.prompt).toContain('filesChanged')

    const t2Task = await store.getTask(t2Res.taskId)
    expect(t2Task?.status).toBe('dispatched')

    // Completing T2 without satisfying outputSchema MUST fail closed!
    await expect(dag.completeTask(t2Res.taskId, { summary: 'Looks good' })).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.OutputSchemaValidationFailed
    })

    // Submitting invalid structured output returns field-level errors and does NOT accept.
    const t2Caller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: t2Task!.childSessionId!,
      runGroupId: 'rg-main',
      permissionCeiling: 'workspace-write',
      hopDepth: 1
    }
    const invalidSubmit = await sessionBus.submitOutput(t2Caller, {
      json: { approved: 'yes', extra: 1 }
    })
    expect(invalidSubmit.accepted).toBe(false)
    expect(invalidSubmit.validationErrors?.length).toBeGreaterThanOrEqual(2)

    // Submitting valid structured output allows T2 completion!
    const validSubmit = await sessionBus.submitOutput(t2Caller, {
      json: { approved: true, findings: [] }
    })
    expect(validSubmit.accepted).toBe(true)

    await dag.completeTask(t2Res.taskId, {
      summary: 'Review passed with zero findings',
      artifactIds: ['art_review_03']
    })

    // Terminal tasks reject any further transitions.
    await expect(dag.transitionTask(t2Res.taskId, 'dispatched')).rejects.toMatchObject({
      code: 'INVALID_TASK_TRANSITION'
    })

    // Lead is now woken via Reactive Wakeup / Invocation Continuation with BOTH T1 & T2 results!
    expect(wakeupEvents).toHaveLength(1)
    expect(wakeupEvents[0]?.reason).toBe('tasks_settled')
    expect(wakeupEvents[0]?.parentSessionId).toBe('sess-lead')
    expect(wakeupEvents[0]?.settledTasks).toHaveLength(2)

    const leadWakeupDispatch = dispatches[2]!
    expect(leadWakeupDispatch.sessionId).toBe('sess-lead')
    expect(leadWakeupDispatch.dispatchKind).toBe('continuation_wakeup')
    expect(leadWakeupDispatch.upstreamTasks?.map((t) => t.taskId)).toEqual([
      t1Res.taskId,
      t2Res.taskId
    ])
  })

  it('rejects self-dependency and batch cycles, and propagates upstream failures fail-closed', async () => {
    await expect(
      dag.delegateTask(leadCaller(), {
        taskId: 'self-loop',
        objective: 'Self cycle',
        executorProfileId: 'default-pi',
        dependsOn: ['self-loop']
      })
    ).rejects.toMatchObject({ code: 'TASK_CYCLE_DETECTED' })

    expect(() =>
      dag.validateBatchAcyclic([
        { id: 'A', dependsOn: ['B'] },
        { id: 'B', dependsOn: ['C'] },
        { id: 'C', dependsOn: ['A'] }
      ])
    ).toThrowError(/TASK_CYCLE_DETECTED/)

    const t1 = await dag.delegateTask(leadCaller(), {
      objective: 'Upstream task that fails',
      executorProfileId: 'default-pi'
    })
    const t2 = await dag.delegateTask(leadCaller(), {
      objective: 'Downstream task',
      executorProfileId: 'default-pi',
      dependsOn: [t1.taskId]
    })

    await dag.failTask(t1.taskId, 'Build failed')
    const t2After = await store.getTask(t2.taskId)
    expect(t2After?.status).toBe('failed')
    expect(t2After?.summary).toContain(t1.taskId)
    expect(wakeupEvents).toHaveLength(1)
  })

  it('decouples waiting_human from running stale timeout and wakes parent on child parent-targeted ask', async () => {
    const t1 = await dag.delegateTask(leadCaller(), {
      objective: 'Ask parent before modifying schema',
      executorProfileId: 'profile:cli:claude'
    })
    const workerCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: t1.childSessionId!,
      runGroupId: 'rg-main',
      permissionCeiling: 'workspace-write',
      hopDepth: 1
    }

    const { inboxItem } = await humanInbox.askQuestion(workerCaller, {
      question: 'Use integer or text PK?',
      options: ['integer', 'text'],
      target: 'parent',
      blocking: true
    })

    expect((await store.getTask(t1.taskId))?.status).toBe('waiting_human')
    expect(await dag.isTaskExemptFromStaleTimeout(t1.taskId)).toBe(true)
    expect(wakeupEvents).toHaveLength(1)
    expect(wakeupEvents[0]?.reason).toBe('child_question')

    // Parent answers -> worker task resumes to dispatched and receives answer dispatch.
    const answerRes = await humanInbox.answerInboxQuestion(leadCaller(), {
      inboxItemId: inboxItem.id,
      selectedOptions: ['text']
    })
    expect(answerRes.resumedTaskId).toBe(t1.taskId)
    expect((await store.getTask(t1.taskId))?.status).toBe('dispatched')
    expect(await dag.isTaskExemptFromStaleTimeout(t1.taskId)).toBe(false)
    expect(dispatches.at(-1)?.dispatchKind).toBe('human_answer')
    expect(dispatches.at(-1)?.sessionId).toBe(t1.childSessionId)
  })

  it('queues ready tasks beyond maxConcurrentChildren and drains them as slots open', async () => {
    const t1 = await dag.delegateTask(leadCaller(), {
      objective: 'Slot 1',
      executorProfileId: 'default-pi'
    })
    const t2 = await dag.delegateTask(leadCaller(), {
      objective: 'Slot 2',
      executorProfileId: 'default-pi'
    })
    const t3 = await dag.delegateTask(leadCaller(), {
      objective: 'Slot 3 queued',
      executorProfileId: 'default-pi'
    })

    expect(t1.status).toBe('dispatched')
    expect(t2.status).toBe('dispatched')
    expect(t3.status).toBe('ready') // maxConcurrentChildren is 2!

    await dag.completeTask(t1.taskId, { summary: 'Done 1' })
    expect((await store.getTask(t3.taskId))?.status).toBe('dispatched')
  })

  it('cascade-cancels descendants + dependents, cancels runs, revokes tokens, and preserves dirty worktrees while cleaning clean ones', async () => {
    // Allow 4 concurrent children so all test tasks dispatch.
    budgetGuard.extendBudget(createHostHumanCaller(), {
      runGroupId: 'rg-main',
      maxConcurrentChildren: 4
    })

    const root = await dag.delegateTask(leadCaller(), {
      objective: 'Root task with dirty worktree',
      executorProfileId: 'profile:cli:claude',
      worktree: { slug: 'dirty-root' },
      cwd: tmpDir
    })
    const rootSession = await store.getSessionRecord(root.childSessionId!)
    dirtyWorktrees.add(rootSession!.worktreeId!)

    // Grandchild task spawned by root's child session with a clean worktree.
    const grandchild = await dag.delegateTask(
      {
        kind: 'session',
        sessionId: root.childSessionId!,
        runGroupId: 'rg-main',
        permissionCeiling: 'workspace-write',
        hopDepth: 1
      },
      {
        objective: 'Grandchild task with clean worktree',
        executorProfileId: 'profile:cli:codex',
        worktree: { slug: 'clean-grandchild' },
        cwd: tmpDir
      }
    )
    const grandchildSession = await store.getSessionRecord(grandchild.childSessionId!)

    // Downstream dependent on root.
    const downstream = await dag.delegateTask(leadCaller(), {
      objective: 'Downstream dependent',
      executorProfileId: 'default-pi',
      dependsOn: [root.taskId]
    })

    // Add a pending question on grandchild to verify it gets withdrawn cleanly.
    const { inboxItem } = await humanInbox.askQuestion(
      {
        kind: 'session',
        sessionId: grandchild.childSessionId!,
        runGroupId: 'rg-main',
        permissionCeiling: 'workspace-write',
        hopDepth: 2
      },
      { question: 'Need info?', target: 'human', blocking: true }
    )

    const cancelRes = await dag.cancelTask(createHostHumanCaller(), {
      taskId: root.taskId,
      reason: 'User aborted'
    })

    expect(cancelRes.cancelledTaskIds.sort()).toEqual(
      [root.taskId, grandchild.taskId, downstream.taskId].sort()
    )
    expect(cancelRes.cancelledRunIds).toHaveLength(2)
    expect(cancelledRuns).toHaveLength(2)

    // Both session tokens revoked.
    expect(revokedTokens).toContain(root.childSessionId)
    expect(revokedTokens).toContain(grandchild.childSessionId)

    // Clean worktree released; dirty worktree preserved!
    expect(releasedWorktrees).toContain(grandchildSession!.worktreeId)
    expect(releasedWorktrees).not.toContain(rootSession!.worktreeId)

    // Pending question automatically withdrawn.
    expect((await humanInbox.getInboxItem(inboxItem.id))?.status).toBe('withdrawn')
  })

  it('parks wakeup when auto-turn budget exhausts and resumes cleanly upon human extendBudgetAndResume', async () => {
    const tightBudget = new OrchestrationBudgetGuard({
      defaultPolicy: { maxAutoTurnsWithoutHuman: 1 }
    })
    const tightBus = new SessionBusService({
      store,
      budgetGuard: tightBudget,
      humanInbox,
      adapter: sessionBus.getAdapter()
    })
    const tightWakeups: ReactiveWakeupEvent[] = []
    const tightDag = new TaskDagEngine({
      store,
      budgetGuard: tightBudget,
      humanInbox,
      sessionBus: tightBus,
      hooks: {
        onParentWakeup: (ev) => {
          tightWakeups.push(ev)
        }
      }
    })

    // Consumes the 1 allowed auto turn to dispatch T1.
    const t1 = await tightDag.delegateTask(leadCaller(), {
      objective: 'Tight budget task',
      executorProfileId: 'default-pi'
    })
    expect(t1.status).toBe('dispatched')

    // Completing T1 tries to wake Lead -> hits budget limit -> creates budget_escalation in inbox!
    await tightDag.completeTask(t1.taskId, { summary: 'Done' })
    expect(tightWakeups).toHaveLength(0)

    const inboxList = await humanInbox.listInbox({ kind: 'budget_escalation', status: 'pending' })
    expect(inboxList.items).toHaveLength(1)

    // Human extends budget -> resolves escalation and replays parked wakeup!
    const extended = await tightDag.extendBudgetAndResume(createHostHumanCaller(), {
      runGroupId: 'rg-main',
      inboxItemId: inboxList.items[0]!.id,
      additionalAutoTurns: 5
    })
    expect(extended.policy.maxAutoTurnsWithoutHuman).toBe(6)
    expect(tightWakeups).toHaveLength(1)
    expect((await humanInbox.getInboxItem(inboxList.items[0]!.id))?.status).toBe('answered')
  })

  it('enforces atomic CAS dispatch claim, stale-attempt rejection, per-wave wakeup isolation, cancel-last wakeup, and blocking ask pause/resume/withdraw', async () => {
    // 1. Atomic CAS claim: two concurrent tryDispatchReadyTasks calls on one ready task dispatch it exactly once.
    const manualTask = await store.createTask({
      id: 'task-cas-1',
      runGroupId: 'rg-cas',
      parentSessionId: 'sess-lead',
      awaitsParentSessionId: 'sess-lead',
      objective: 'Single dispatch under concurrency',
      executorProfileId: 'default-pi',
      status: 'ready',
      hopDepth: 1
    })
    const dispatchCountBefore = dispatches.length
    const [r1, r2] = await Promise.all([
      dag.tryDispatchReadyTasks('sess-lead', 'rg-cas'),
      dag.tryDispatchReadyTasks('sess-lead', 'rg-cas')
    ])
    expect([...r1, ...r2]).toEqual([manualTask.task.id])
    expect(dispatches.length - dispatchCountBefore).toBe(1)

    // 2. Blocking worker_ask pauses active run, resume allocates fresh runId/attemptCount, and stale settlement is ignored!
    const dispatchedBeforeAsk = (await store.getTask(manualTask.task.id))!
    const firstRunId = dispatchedBeforeAsk.latestRunId!
    const firstAttempt = dispatchedBeforeAsk.attemptCount
    expect(firstRunId).toBeTruthy()
    expect(firstAttempt).toBe(1)

    await dag.markTaskWaitingHuman(manualTask.task.id)
    // Wait one tick for deferred setImmediate pause of the old active run.
    await new Promise((resolve) => setImmediate(resolve))
    expect(cancelledRuns).toContain(firstRunId)

    const { inboxItem: askItem } = await humanInbox.askQuestion(
      {
        kind: 'session',
        sessionId: dispatchedBeforeAsk.childSessionId!,
        runGroupId: 'rg-cas',
        permissionCeiling: 'workspace-write',
        hopDepth: 1
      },
      {
        question: 'Proceed with plan A?',
        target: 'human',
        blocking: true,
        taskId: manualTask.task.id
      }
    )
    const resumed = await dag.resumeTaskFromHuman(manualTask.task.id, {
      ...askItem,
      status: 'answered',
      answer: { text: 'Yes', answeredBy: 'human' }
    })
    expect(resumed?.status).toBe('dispatched')
    expect(resumed?.attemptCount).toBe(2)
    expect(resumed?.latestRunId).not.toBe(firstRunId)

    // Late stale settlement from firstRunId MUST be rejected cleanly without completing the resumed task!
    await dag.completeTask(
      manualTask.task.id,
      { summary: 'Stale old attempt completion' },
      { expectedRunId: firstRunId, expectedAttemptCount: firstAttempt }
    )
    expect((await store.getTask(manualTask.task.id))?.status).toBe('dispatched')

    // Withdrawing a blocking question also unsticks a waiting_human task via resumeTaskFromWithdrawal.
    await dag.markTaskWaitingHuman(manualTask.task.id, { pauseActiveRun: false })
    await humanInbox.withdrawPendingForTask(manualTask.task.id, 'Resolved autonomously')
    const resumedAfterWithdraw = await dag.resumeTaskFromWithdrawal(manualTask.task.id, {
      ...askItem,
      status: 'withdrawn',
      answer: { text: 'Resolved autonomously', answeredBy: 'parent' }
    })
    expect(resumedAfterWithdraw?.status).toBe('dispatched')
    expect(resumedAfterWithdraw?.attemptCount).toBe(3)

    // Complete task with current attempt -> Wave 1 wakes Lead once with [task-cas-1].
    const wakeupsBeforeWave = wakeupEvents.length
    const latestBeforeComplete = (await store.getTask(manualTask.task.id))!
    await dag.completeTask(
      manualTask.task.id,
      { summary: 'Wave 1 done' },
      { expectedRunId: latestBeforeComplete.latestRunId! }
    )
    expect(wakeupEvents.length).toBe(wakeupsBeforeWave + 1)
    expect(wakeupEvents.at(-1)?.settledTasks?.map((t) => t.taskId)).toEqual([manualTask.task.id])

    // 3. Wave 2 in the SAME runGroupId wakes with ONLY Wave 2 tasks (no Wave 1 leakage),
    //    AND cancelling the last remaining awaited task triggers parent wakeup!
    const wave2A = await dag.delegateTask(
      { ...leadCaller(), runGroupId: 'rg-cas' },
      { objective: 'Wave 2 task A', executorProfileId: 'default-pi' }
    )
    const wave2B = await dag.delegateTask(
      { ...leadCaller(), runGroupId: 'rg-cas' },
      { objective: 'Wave 2 task B', executorProfileId: 'default-pi' }
    )
    await dag.completeTask(wave2A.taskId, { summary: 'A finished' })
    // B is still dispatched -> Lead not woken yet.
    expect(wakeupEvents.length).toBe(wakeupsBeforeWave + 1)

    // Cancelling the LAST remaining awaited task (wave2B) MUST converge and wake Lead with [wave2A, wave2B]!
    await dag.cancelTask(createHostHumanCaller(), { taskId: wave2B.taskId, reason: 'Stop B' })
    expect(wakeupEvents.length).toBe(wakeupsBeforeWave + 2)
    expect(
      wakeupEvents
        .at(-1)
        ?.settledTasks?.map((t) => t.taskId)
        .sort()
    ).toEqual([wave2A.taskId, wave2B.taskId].sort())
  })

  it('requires authoritative task scope before cancelTask and fails closed during pre-child-session dispatch window (Thread 27, CWE-862)', async () => {
    const envAParent = await store.ensureSessionRecord({
      sessionId: 'sess-env-a-parent',
      title: 'Env A Parent',
      role: 'lead',
      rootRunGroupId: 'rg-env-a',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write',
      environmentId: 'env-a',
      state: 'idle'
    })

    // 1. Task with reserved `childSessionId` whose child session row does NOT exist yet!
    const preCreatedTask = await store.createTask({
      id: 'task-reserved-child-missing',
      runGroupId: 'rg-env-a',
      parentSessionId: envAParent.sessionId,
      childSessionId: 'sess-reserved-not-created-yet',
      objective: 'Mid-dispatch task before child session insert',
      executorProfileId: 'default-pi',
      status: 'dispatched'
    })
    expect(await store.getSessionRecord('sess-reserved-not-created-yet')).toBeNull()

    // Foreign environment caller MUST fail closed (resolves authoritative env from parentSession)!
    await expect(
      dag.cancelTask(
        {
          kind: 'session',
          sessionId: 'sess-env-b-attacker',
          environmentId: 'env-b',
          permissionCeiling: 'full',
          hopDepth: 0
        },
        { taskId: preCreatedTask.task.id, reason: 'Cross-env attack' }
      )
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.UnauthorizedCaller })
    expect((await store.getTask(preCreatedTask.task.id))?.status).toBe('dispatched')

    // 2. Orphan task whose child AND parent sessions do not exist -> scoped caller MUST fail closed!
    const orphanTask = await store.createTask({
      id: 'task-orphan-unverifiable-env',
      runGroupId: 'rg-orphan',
      parentSessionId: 'sess-nonexistent-parent',
      childSessionId: 'sess-nonexistent-child',
      objective: 'Orphan task',
      executorProfileId: 'default-pi',
      status: 'dispatched'
    })
    await expect(
      dag.cancelTask(
        {
          kind: 'session',
          sessionId: 'sess-env-b-attacker',
          environmentId: 'env-b',
          permissionCeiling: 'full',
          hopDepth: 0
        },
        { taskId: orphanTask.task.id, reason: 'Orphan attack' }
      )
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.UnauthorizedCaller })
    expect((await store.getTask(orphanTask.task.id))?.status).toBe('dispatched')

    // 3. Matching authoritative environment + sufficient ceiling CAN cancel the reserved-child task.
    const allowedCancel = await dag.cancelTask(
      {
        kind: 'session',
        sessionId: envAParent.sessionId,
        environmentId: 'env-a',
        permissionCeiling: 'workspace-write',
        hopDepth: 0
      },
      { taskId: preCreatedTask.task.id, reason: 'Authorized cancel' }
    )
    expect(allowedCancel.cancelledTaskIds).toContain(preCreatedTask.task.id)
    expect((await store.getTask(preCreatedTask.task.id))?.status).toBe('cancelled')
  })
})
