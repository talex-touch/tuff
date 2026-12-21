#!/usr/bin/env tsx
/**
 * Zero-token concurrency + resume benchmark (Layer 2).
 *
 * Part A - run resume planning: generates hundreds of deterministic multi-step pi agent run logs
 * (complete, stopped after tool results, interrupted mid tool-batch, final-answer turns, and
 * corrupted logs) and feeds each through the REAL `planRunResume` (`pi-agent-run-log.ts`). Every
 * plan is checked against an independent oracle computed by the generator, so "invalid replays"
 * (a replay where a continue was required, a wrong keep count, a corrupted log accepted, a kept
 * prefix with an unanswered tool call) are counted exactly.
 *
 * Part B - DAG dispatch under contention: drives the REAL `TaskDagEngine` + `SessionBusService` +
 * `SessionOrchestrationStore` against a real migrated temporary libSQL database. Many parent
 * sessions each own several waves (run groups) of ready tasks; every wave is attacked by several
 * concurrent `tryDispatchReadyTasks` callers while completions arrive asynchronously and drain
 * the next ready siblings. The benchmark asserts strictly zero double-dispatches, zero dropped
 * tasks, zero dropped or duplicated parent wakeups, and zero `maxConcurrentChildren` violations,
 * and reports CAS claim latency and ready -> dispatched latency.
 *
 * Usage (from apps/core-app):
 *   nice -n 10 pnpm exec tsx scripts/agent-concurrency-resume-benchmark.ts --scale quick \
 *     --out /tmp/concurrency.json --markdown-out /tmp/concurrency.md
 */

import type { PiRuntimeRunRecord } from '../src/main/modules/ai/pi-agent-runtime-protocol'
import type { BenchScale, BenchScenarioResult } from './agent-bench-shared'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import {
  createReport,
  createRng,
  createSerialWriteLane,
  createTempBenchDb,
  emitReport,
  flattenMetrics,
  installMainProcessBoundaryStubs,
  isEntrypoint,
  maybeGc,
  mib,
  nextTick,
  parseCommonArgs,
  randomInt,
  readNumberFlag,
  round,
  runCli,
  sampleMemory,
  summarize
} from './agent-bench-shared'

// =============================================================================================
// Part A - planRunResume
// =============================================================================================

export type TranscriptKind =
  | 'after-tool-results'
  | 'interrupted-tool-batch'
  | 'final-answer'
  | 'corrupt-orphan-result'
  | 'corrupt-error-turn'
  | 'corrupt-prompt-mismatch'
  | 'corrupt-double-assistant'
  | 'corrupt-bad-counters'

export const TRANSCRIPT_KINDS: readonly TranscriptKind[] = [
  'after-tool-results',
  'interrupted-tool-batch',
  'final-answer',
  'corrupt-orphan-result',
  'corrupt-error-turn',
  'corrupt-prompt-mismatch',
  'corrupt-double-assistant',
  'corrupt-bad-counters'
]

export interface TranscriptCase {
  kind: TranscriptKind
  prompt: string
  records: PiRuntimeRunRecord[]
  /** Oracle: `null` = must be rejected; otherwise the exact plan shape. */
  expected: null | { replay: boolean; keepCount: number; modelSteps: number }
}

function record(message: unknown, modelSteps: number, toolCalls: number): PiRuntimeRunRecord {
  return {
    message,
    modelSteps,
    toolCalls,
    usage: {
      promptTokens: modelSteps * 900,
      completionTokens: modelSteps * 120,
      totalTokens: modelSteps * 1020
    },
    costKnown: true
  } as unknown as PiRuntimeRunRecord
}

/** Deterministic run-log generator with an independent oracle for each transcript. */
export function generateTranscripts(count: number, seed = 0xa11ce): TranscriptCase[] {
  const rng = createRng(seed)
  const cases: TranscriptCase[] = []
  for (let index = 0; index < count; index += 1) {
    const kind = TRANSCRIPT_KINDS[index % TRANSCRIPT_KINDS.length]!
    const prompt = `Objective #${index}: refactor module ${randomInt(rng, 1, 99)}`
    const steps = randomInt(rng, 1, 12)
    const records: PiRuntimeRunRecord[] = [
      record({ role: 'user', content: [{ type: 'text', text: prompt }] }, 0, 0)
    ]
    let modelSteps = 0
    let toolCalls = 0
    // Fully settled tool turns.
    for (let step = 0; step < steps; step += 1) {
      modelSteps += 1
      const calls = randomInt(rng, 1, 4)
      const ids = Array.from({ length: calls }, (_, call) => `tc-${index}-${step}-${call}`)
      records.push(
        record(
          {
            role: 'assistant',
            stopReason: 'toolUse',
            content: [
              { type: 'text', text: 'working' },
              ...ids.map((id) => ({ type: 'toolCall', id, name: 'read_file', arguments: {} }))
            ]
          },
          modelSteps,
          toolCalls
        )
      )
      for (const id of ids) {
        toolCalls += 1
        records.push(
          record(
            { role: 'toolResult', toolCallId: id, content: [{ type: 'text', text: 'ok' }] },
            modelSteps,
            toolCalls
          )
        )
      }
    }

    let expected: TranscriptCase['expected'] = null
    let casePrompt = prompt
    switch (kind) {
      case 'after-tool-results':
        expected = { replay: false, keepCount: records.length, modelSteps }
        break
      case 'interrupted-tool-batch': {
        modelSteps += 1
        const calls = randomInt(rng, 2, 5)
        const ids = Array.from({ length: calls }, (_, call) => `tc-${index}-tail-${call}`)
        const keepCount = records.length
        records.push(
          record(
            {
              role: 'assistant',
              stopReason: 'toolUse',
              content: ids.map((id) => ({
                type: 'toolCall',
                id,
                name: 'run_command',
                arguments: {}
              }))
            },
            modelSteps,
            toolCalls
          )
        )
        const answered = randomInt(rng, 0, calls - 1)
        for (let call = 0; call < answered; call += 1) {
          toolCalls += 1
          records.push(
            record(
              {
                role: 'toolResult',
                toolCallId: ids[call],
                content: [{ type: 'text', text: 'ok' }]
              },
              modelSteps,
              toolCalls
            )
          )
        }
        expected = { replay: true, keepCount, modelSteps: modelSteps - 1 }
        break
      }
      case 'final-answer': {
        modelSteps += 1
        const keepCount = records.length
        records.push(
          record(
            { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] },
            modelSteps,
            toolCalls
          )
        )
        expected = { replay: true, keepCount, modelSteps: modelSteps - 1 }
        break
      }
      case 'corrupt-orphan-result':
        records.push(
          record(
            { role: 'toolResult', toolCallId: `tc-unknown-${index}`, content: [] },
            modelSteps,
            toolCalls + 1
          )
        )
        break
      case 'corrupt-error-turn':
        records.push(
          record(
            { role: 'assistant', stopReason: 'error', content: [{ type: 'text', text: 'x' }] },
            modelSteps + 1,
            toolCalls
          )
        )
        break
      case 'corrupt-prompt-mismatch':
        casePrompt = `${prompt} (edited)`
        break
      case 'corrupt-double-assistant':
        records.push(
          record(
            { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'a' }] },
            modelSteps + 1,
            toolCalls
          )
        )
        records.push(
          record(
            { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'b' }] },
            modelSteps + 2,
            toolCalls
          )
        )
        break
      case 'corrupt-bad-counters': {
        const victim = 1 + randomInt(rng, 0, records.length - 2)
        ;(records[victim] as unknown as { modelSteps: number }).modelSteps = -1
        break
      }
    }
    cases.push({ kind, prompt: casePrompt, records, expected })
  }
  return cases
}

interface ToolMessage {
  role?: string
  toolCallId?: string
  content?: Array<{ type?: string; id?: string }>
}

/** Independent structural check: every kept toolResult answers a call opened earlier. */
function keptPrefixIsConsistent(messages: readonly unknown[]): boolean {
  const open = new Set<string>()
  for (const raw of messages) {
    const message = raw as ToolMessage
    if (message.role === 'assistant') {
      for (const block of message.content ?? []) {
        if (block?.type === 'toolCall' && typeof block.id === 'string') open.add(block.id)
      }
    } else if (message.role === 'toolResult') {
      if (!message.toolCallId || !open.delete(message.toolCallId)) return false
    }
  }
  return true
}

export interface ResumeBenchResult {
  transcripts: number
  records: number
  continuePlans: number
  replayPlans: number
  rejected: number
  invalidReplays: number
  oracleMismatches: number
  planMicros: ReturnType<typeof summarize>
  plansPerSec: number | null
  heapDeltaMiB: number
  byKind: Record<string, number>
}

export async function runResumePlanningBench(
  count: number,
  seed?: number
): Promise<ResumeBenchResult> {
  const { planRunResume } = await import('../src/main/modules/ai/pi-agent-run-log')
  const cases = generateTranscripts(count, seed)
  const records = cases.reduce((sum, item) => sum + item.records.length, 0)
  // Warm the function so JIT tiering is not attributed to the first transcript.
  for (const item of cases.slice(0, Math.min(16, cases.length)))
    planRunResume(item.records, item.prompt)

  maybeGc()
  const before = sampleMemory()
  const micros: number[] = []
  let continuePlans = 0
  let replayPlans = 0
  let rejected = 0
  let invalidReplays = 0
  let oracleMismatches = 0
  const byKind: Record<string, number> = {}
  const startedAt = performance.now()
  for (const item of cases) {
    const t0 = performance.now()
    const plan = planRunResume(item.records, item.prompt)
    micros.push((performance.now() - t0) * 1000)
    byKind[item.kind] = (byKind[item.kind] ?? 0) + 1
    if (!plan) {
      rejected += 1
      if (item.expected !== null) oracleMismatches += 1
      continue
    }
    if (plan.replay === undefined) continuePlans += 1
    else replayPlans += 1
    const expected = item.expected
    if (!expected) {
      // A corrupted log produced a plan: replaying it would re-run tools on garbage state.
      invalidReplays += 1
      oracleMismatches += 1
      continue
    }
    const replayMessage = plan.replay as ToolMessage | undefined
    const shapeOk =
      (plan.replay !== undefined) === expected.replay &&
      plan.keepCount === expected.keepCount &&
      plan.messages.length === expected.keepCount &&
      plan.counters.modelSteps === expected.modelSteps &&
      (replayMessage === undefined || replayMessage.role === 'assistant')
    const prefixOk = keptPrefixIsConsistent(plan.messages)
    if (!shapeOk || !prefixOk) {
      oracleMismatches += 1
      if (plan.replay !== undefined) invalidReplays += 1
    }
  }
  const elapsedMs = performance.now() - startedAt
  const after = sampleMemory()
  return {
    transcripts: cases.length,
    records,
    continuePlans,
    replayPlans,
    rejected,
    invalidReplays,
    oracleMismatches,
    planMicros: summarize(micros),
    plansPerSec: elapsedMs > 0 ? round((cases.length / elapsedMs) * 1000, 1) : null,
    heapDeltaMiB: mib(after.heapUsed - before.heapUsed),
    byKind
  }
}

// =============================================================================================
// Part B - TaskDagEngine CAS dispatch under contention
// =============================================================================================

export interface DagDispatchOptions {
  parents: number
  wavesPerParent: number
  tasksPerWave: number
  /** Concurrent `tryDispatchReadyTasks` callers fired per wave. */
  dispatchers: number
  maxConcurrentChildren?: number
  /**
   * Independent `TaskDagEngine` instances racing on the same SQLite rows. With 1 engine the
   * in-process claim set serializes callers; with 2+ the persisted CAS is the only guard against
   * double-dispatch (e.g. a replay racing a live engine).
   */
  engines?: number
}

export interface DagDispatchResult {
  tasks: number
  waves: number
  dispatchCalls: number
  doubleDispatches: number
  droppedTasks: number
  expectedWakeups: number
  wakeups: number
  continuationDispatches: number
  droppedWakeups: number
  duplicateWakeups: number
  concurrencyViolations: number
  maxObservedConcurrency: number
  casAttempts: number
  casConflicts: number
  casClaimMs: ReturnType<typeof summarize>
  dispatchLatencyMs: ReturnType<typeof summarize>
  completionErrors: number
  durationMs: number
}

export async function runDagDispatchBench(options: DagDispatchOptions): Promise<DagDispatchResult> {
  installMainProcessBoundaryStubs()
  const [
    { SessionOrchestrationStore },
    { SessionBusService, buildBuiltinExecutorDescriptors },
    { OrchestrationBudgetGuard },
    { HumanInboxService },
    { TaskDagEngine }
  ] = await Promise.all([
    import('../src/main/modules/session-orchestration/session-orchestration-store'),
    import('../src/main/modules/session-orchestration/session-bus-service'),
    import('../src/main/modules/session-orchestration/budget-guard'),
    import('../src/main/modules/session-orchestration/human-inbox-service'),
    import('../src/main/modules/session-orchestration/task-dag-engine')
  ])

  const maxConcurrentChildren = Math.min(8, Math.max(1, options.maxConcurrentChildren ?? 4))
  // Every dispatch plus the settle wakeup consumes one auto turn per run group (hard cap 64).
  const tasksPerWave = Math.min(60, Math.max(1, options.tasksPerWave))
  const bench = await createTempBenchDb('dag-dispatch')
  const lane = createSerialWriteLane()
  const clock = { now: () => Date.now() }
  const dispatchCountByTask = new Map<string, number>()
  const readyAtByTask = new Map<string, number>()
  const dispatchLatency: number[] = []
  const inflightByParent = new Map<string, number>()
  const wakeupsByWave = new Map<string, number>()
  const pendingCompletions = new Set<Promise<void>>()
  let maxObservedConcurrency = 0
  let concurrencyViolations = 0
  let completionErrors = 0
  let dispatchCalls = 0
  let continuationDispatches = 0
  const taskParent = new Map<string, string>()

  try {
    const store = new SessionOrchestrationStore({
      getDb: () => bench.db,
      scheduleWrite: lane.schedule,
      clock
    })
    // Measure the real CAS claim (`ready -> dispatched`) path without changing its behavior, and
    // release the observed concurrency slot exactly when a `dispatched -> completed` CAS lands.
    const casClaimMs: number[] = []
    let casAttempts = 0
    let casConflicts = 0
    const originalCas = store.transitionTaskAtomic.bind(store)
    store.transitionTaskAtomic = (async (
      ...args: Parameters<typeof store.transitionTaskAtomic>
    ) => {
      const isClaim =
        args[1].length === 1 && args[1][0] === 'ready' && args[2].status === 'dispatched'
      const startedAt = performance.now()
      const result = await originalCas(...args)
      if (isClaim) {
        casAttempts += 1
        casClaimMs.push(performance.now() - startedAt)
        if (!result.updated) casConflicts += 1
      } else if (args[2].status === 'completed' && result.updated) {
        const parentId = taskParent.get(args[0])
        if (parentId) inflightByParent.set(parentId, (inflightByParent.get(parentId) ?? 1) - 1)
      }
      return result
    }) as typeof store.transitionTaskAtomic

    const budgetGuard = new OrchestrationBudgetGuard({
      defaultPolicy: {
        maxHopDepth: 4,
        maxAutoTurnsWithoutHuman: 64,
        maxConcurrentChildren,
        maxPingPongTurns: 3
      }
    })
    const humanInbox = new HumanInboxService({ store })
    let dag!: InstanceType<typeof TaskDagEngine>

    const sessionBus = new SessionBusService({
      store,
      budgetGuard,
      humanInbox,
      clock,
      adapter: {
        async listExecutors(environmentId = 'local') {
          return buildBuiltinExecutorDescriptors(environmentId)
        },
        async dispatchSession(request) {
          const taskId = request.taskId ?? ''
          if (taskId) {
            dispatchCalls += 1
            dispatchCountByTask.set(taskId, (dispatchCountByTask.get(taskId) ?? 0) + 1)
            const readyAt = readyAtByTask.get(taskId)
            if (readyAt !== undefined) dispatchLatency.push(performance.now() - readyAt)
            const parentId = taskParent.get(taskId)
            if (parentId) {
              const inflight = (inflightByParent.get(parentId) ?? 0) + 1
              inflightByParent.set(parentId, inflight)
              if (inflight > maxObservedConcurrency) maxObservedConcurrency = inflight
              if (inflight > maxConcurrentChildren) concurrencyViolations += 1
            }
            const runId = request.runId ?? `run-${taskId}`
            // The "child agent" finishes asynchronously; its completion drains ready siblings.
            const completion = (async () => {
              await nextTick()
              await nextTick()
              const current = await store.getTask(taskId)
              await dag.completeTask(
                taskId,
                { summary: 'synthetic completion' },
                { expectedRunId: runId, expectedAttemptCount: current?.attemptCount }
              )
            })().catch(() => {
              completionErrors += 1
            })
            pendingCompletions.add(completion)
            void completion.finally(() => pendingCompletions.delete(completion))
            return { accepted: true, mode: request.mode, runId }
          }
          // Control-plane continuation (the parent's reactive wakeup turn).
          continuationDispatches += 1
          return {
            accepted: true,
            mode: request.mode,
            runId: request.runId ?? `run-continuation-${continuationDispatches}`
          }
        }
      }
    })
    const engineCount = Math.max(1, Math.floor(options.engines ?? 1))
    const engines = Array.from(
      { length: engineCount },
      () =>
        new TaskDagEngine({
          store,
          budgetGuard,
          humanInbox,
          sessionBus,
          clock,
          hooks: {
            onParentWakeup: (event) => {
              const key = `${event.parentSessionId}\0${event.runGroupId}`
              wakeupsByWave.set(key, (wakeupsByWave.get(key) ?? 0) + 1)
            }
          }
        })
    )
    dag = engines[0]!

    const waves: Array<{ parentId: string; runGroupId: string; taskIds: string[] }> = []
    for (let parent = 0; parent < options.parents; parent += 1) {
      const parentId = `sess-parent-${parent}`
      await store.ensureSessionRecord({
        sessionId: parentId,
        title: `Parent ${parent}`,
        role: 'lead',
        rootRunGroupId: `rg-${parent}-0`,
        executorProfileId: 'default-pi',
        executorKind: 'pi-core',
        permissionCeiling: 'workspace-write'
      })
      for (let wave = 0; wave < options.wavesPerParent; wave += 1) {
        const runGroupId = `rg-${parent}-${wave}`
        const taskIds: string[] = []
        for (let task = 0; task < tasksPerWave; task += 1) {
          const id = `task-${parent}-${wave}-${task}`
          await store.createTask({
            id,
            runGroupId,
            parentSessionId: parentId,
            awaitsParentSessionId: parentId,
            objective: 'synthetic contended dispatch',
            executorProfileId: 'default-pi',
            status: 'ready',
            hopDepth: 1
          })
          taskIds.push(id)
          taskParent.set(id, parentId)
        }
        waves.push({ parentId, runGroupId, taskIds })
      }
    }

    const startedAt = performance.now()
    // Fire every wave at once; each wave is attacked by `dispatchers` concurrent callers.
    await Promise.all(
      waves.map(async (wave) => {
        const readyAt = performance.now()
        for (const id of wave.taskIds) readyAtByTask.set(id, readyAt)
        await Promise.all(
          Array.from({ length: Math.max(1, options.dispatchers) }, (_, caller) =>
            engines[caller % engines.length]!.tryDispatchReadyTasks(wave.parentId, wave.runGroupId)
          )
        )
      })
    )
    // Let asynchronous completions (and the sibling drains they trigger) settle.
    for (let guard = 0; guard < 100_000 && pendingCompletions.size > 0; guard += 1) {
      await Promise.all([...pendingCompletions])
    }
    await lane.drain()
    const durationMs = performance.now() - startedAt

    const finalTasks = await store.listTasks({ unbounded: true })
    const completed = finalTasks.filter((task) => task.status === 'completed').length
    const totalTasks = waves.length * tasksPerWave
    let doubleDispatches = 0
    for (const count of dispatchCountByTask.values()) if (count > 1) doubleDispatches += count - 1
    let droppedWakeups = 0
    let duplicateWakeups = 0
    for (const wave of waves) {
      const count = wakeupsByWave.get(`${wave.parentId}\0${wave.runGroupId}`) ?? 0
      if (count === 0) droppedWakeups += 1
      if (count > 1) duplicateWakeups += count - 1
    }
    const wakeups = [...wakeupsByWave.values()].reduce((sum, value) => sum + value, 0)
    return {
      tasks: totalTasks,
      waves: waves.length,
      dispatchCalls,
      doubleDispatches,
      droppedTasks: totalTasks - completed,
      expectedWakeups: waves.length,
      wakeups,
      continuationDispatches,
      droppedWakeups,
      duplicateWakeups,
      concurrencyViolations,
      maxObservedConcurrency,
      casAttempts,
      casConflicts,
      casClaimMs: summarize(casClaimMs),
      dispatchLatencyMs: summarize(dispatchLatency),
      completionErrors,
      durationMs: round(durationMs)
    }
  } finally {
    await Promise.allSettled([...pendingCompletions])
    await lane.drain().catch(() => undefined)
    bench.close()
  }
}

// =============================================================================================
// Report
// =============================================================================================

export const CONCURRENCY_SCALES: Record<
  BenchScale,
  { transcripts: number; dag: DagDispatchOptions }
> = {
  quick: {
    transcripts: 240,
    dag: {
      parents: 4,
      wavesPerParent: 3,
      tasksPerWave: 12,
      dispatchers: 4,
      maxConcurrentChildren: 4
    }
  },
  full: {
    transcripts: 2400,
    dag: {
      parents: 8,
      wavesPerParent: 6,
      tasksPerWave: 24,
      dispatchers: 8,
      maxConcurrentChildren: 4
    }
  }
}

export function dagScenario(
  id: string,
  dag: DagDispatchResult,
  options: DagDispatchOptions
): BenchScenarioResult {
  const engines = Math.max(1, Math.floor(options.engines ?? 1))
  const invariants: Record<string, boolean> = {
    zeroDoubleDispatches: dag.doubleDispatches === 0,
    everyTaskDispatchedOnce: dag.dispatchCalls === dag.tasks,
    zeroDroppedTasks: dag.droppedTasks === 0,
    zeroDroppedWakeups: dag.droppedWakeups === 0,
    zeroDuplicateWakeups: dag.duplicateWakeups === 0,
    oneContinuationPerWave: dag.continuationDispatches === dag.waves,
    zeroCompletionErrors: dag.completionErrors === 0
  }
  // `maxConcurrentChildren` is enforced by one engine's in-process slot accounting plus the
  // persisted `dispatched` count; it is a single-engine contract, so a cross-engine race only
  // reports any overshoot as a metric while still requiring zero double-dispatch via the CAS.
  if (engines === 1) invariants.concurrencyCapRespected = dag.concurrencyViolations === 0
  return {
    id,
    label: `${engines} engine${engines === 1 ? '' : 's'}: ${dag.waves} waves × ${options.tasksPerWave} tasks, ${options.dispatchers} racing dispatchers`,
    metrics: {
      engines,
      tasks: dag.tasks,
      waves: dag.waves,
      dispatchers: options.dispatchers,
      dispatchCalls: dag.dispatchCalls,
      doubleDispatches: dag.doubleDispatches,
      droppedTasks: dag.droppedTasks,
      wakeups: dag.wakeups,
      continuationDispatches: dag.continuationDispatches,
      droppedWakeups: dag.droppedWakeups,
      duplicateWakeups: dag.duplicateWakeups,
      concurrencyViolations: dag.concurrencyViolations,
      maxObservedConcurrency: dag.maxObservedConcurrency,
      casAttempts: dag.casAttempts,
      casConflicts: dag.casConflicts,
      ...flattenMetrics('casClaimMs', {
        p50: dag.casClaimMs.p50,
        p95: dag.casClaimMs.p95,
        max: dag.casClaimMs.max
      }),
      ...flattenMetrics('dispatchLatencyMs', {
        p50: dag.dispatchLatencyMs.p50,
        p95: dag.dispatchLatencyMs.p95,
        max: dag.dispatchLatencyMs.max
      }),
      completionErrors: dag.completionErrors,
      durationMs: dag.durationMs
    },
    invariants
  }
}

export async function runConcurrencyResumeBenchmark(input: {
  scale: BenchScale | 'custom'
  transcripts: number
  dag: DagDispatchOptions
  seed?: number
}) {
  const resume = await runResumePlanningBench(input.transcripts, input.seed)
  const singleEngine = { ...input.dag, engines: 1 }
  const crossEngine = { ...input.dag, engines: 2 }
  const single = await runDagDispatchBench(singleEngine)
  const cross = await runDagDispatchBench(crossEngine)
  const scenarios: BenchScenarioResult[] = [
    {
      id: 'resume-planning',
      label: `planRunResume over ${resume.transcripts} transcripts`,
      metrics: {
        transcripts: resume.transcripts,
        records: resume.records,
        continuePlans: resume.continuePlans,
        replayPlans: resume.replayPlans,
        rejected: resume.rejected,
        invalidReplays: resume.invalidReplays,
        oracleMismatches: resume.oracleMismatches,
        plansPerSec: resume.plansPerSec,
        ...flattenMetrics('planMicros', {
          p50: resume.planMicros.p50,
          p95: resume.planMicros.p95,
          max: resume.planMicros.max
        }),
        heapDeltaMiB: resume.heapDeltaMiB
      },
      invariants: {
        atLeast200Transcripts: resume.transcripts >= 200 || input.scale === 'custom',
        zeroInvalidReplays: resume.invalidReplays === 0,
        planMatchesOracle: resume.oracleMismatches === 0,
        coversEveryKind:
          Object.keys(resume.byKind).length === TRANSCRIPT_KINDS.length ||
          resume.transcripts < TRANSCRIPT_KINDS.length
      }
    },
    dagScenario('dag-cas-dispatch', single, singleEngine),
    dagScenario('dag-cas-cross-engine', cross, crossEngine)
  ]
  return createReport(
    'agent-concurrency-resume',
    input.scale,
    {
      transcripts: input.transcripts,
      parents: input.dag.parents,
      wavesPerParent: input.dag.wavesPerParent,
      tasksPerWave: input.dag.tasksPerWave,
      dispatchers: input.dag.dispatchers,
      maxConcurrentChildren: input.dag.maxConcurrentChildren ?? 4
    },
    scenarios,
    [
      'planRunResume plans are checked against a generator oracle; corrupted logs must be rejected.',
      'CAS claim timing wraps SessionOrchestrationStore.transitionTaskAtomic without altering it (includes serial write-lane queueing).',
      'dag-cas-cross-engine races two independent TaskDagEngine instances on the same rows, so only the persisted CAS prevents double-dispatch.'
    ]
  )
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const args = parseCommonArgs(argv)
  const defaults = CONCURRENCY_SCALES[args.scale]
  const dag: DagDispatchOptions = {
    parents: readNumberFlag(argv, '--parents', defaults.dag.parents, { min: 1 }),
    wavesPerParent: readNumberFlag(argv, '--waves', defaults.dag.wavesPerParent, { min: 1 }),
    tasksPerWave: readNumberFlag(argv, '--tasks-per-wave', defaults.dag.tasksPerWave, {
      min: 1,
      max: 60
    }),
    dispatchers: readNumberFlag(argv, '--dispatchers', defaults.dag.dispatchers, { min: 1 }),
    maxConcurrentChildren: readNumberFlag(
      argv,
      '--max-concurrent',
      defaults.dag.maxConcurrentChildren ?? 4,
      {
        min: 1,
        max: 8
      }
    )
  }
  const transcripts = readNumberFlag(argv, '--transcripts', defaults.transcripts, { min: 1 })
  const custom =
    transcripts !== defaults.transcripts || JSON.stringify(dag) !== JSON.stringify(defaults.dag)
  const report = await runConcurrencyResumeBenchmark({
    scale: custom ? 'custom' : args.scale,
    transcripts,
    dag,
    seed: readNumberFlag(argv, '--seed', 0xa11ce)
  })
  return emitReport(report, args).exitCode
}

if (isEntrypoint(import.meta.url)) {
  runCli(main)
}
