import { describe, expect, it, vi } from 'vitest'
import { assertBenchReportShape } from './agent-bench-shared'
import {
  generateTranscripts,
  runConcurrencyResumeBenchmark,
  runDagDispatchBench,
  runResumePlanningBench,
  TRANSCRIPT_KINDS
} from './agent-concurrency-resume-benchmark'

// Mirrors `task-dag-engine.test.ts`: only Electron is a host boundary here; the store, budget
// guard, inbox, session bus, DAG engine, and planRunResume are the real implementations.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

describe('planRunResume benchmark (Part A)', () => {
  it('generates deterministic transcripts covering every kind with an oracle', () => {
    const first = generateTranscripts(64, 9)
    expect(JSON.stringify(generateTranscripts(64, 9))).toBe(JSON.stringify(first))
    expect(new Set(first.map((item) => item.kind))).toEqual(new Set(TRANSCRIPT_KINDS))
    for (const item of first) {
      if (item.kind.startsWith('corrupt-')) expect(item.expected).toBeNull()
      else expect(item.expected).not.toBeNull()
      expect(item.records.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('replays exactly the interrupted turns of 200+ transcripts with zero invalid replays', async () => {
    const result = await runResumePlanningBench(240, 0xbeef)
    expect(result.transcripts).toBe(240)
    expect(result.invalidReplays).toBe(0)
    expect(result.oracleMismatches).toBe(0)
    // 3 of 8 kinds are resumable, 5 are corrupted and must be rejected.
    expect(result.continuePlans).toBe(30)
    expect(result.replayPlans).toBe(60)
    expect(result.rejected).toBe(150)
    expect(result.plansPerSec).toBeGreaterThan(0)
    expect(result.planMicros.count).toBe(240)
  })
})

describe('TaskDagEngine CAS dispatch benchmark (Part B)', () => {
  it('dispatches every task exactly once under racing dispatchers on one engine', async () => {
    const result = await runDagDispatchBench({
      parents: 2,
      wavesPerParent: 2,
      tasksPerWave: 6,
      dispatchers: 4,
      maxConcurrentChildren: 2,
      engines: 1
    })
    expect(result.tasks).toBe(24)
    expect(result.dispatchCalls).toBe(24)
    expect(result.doubleDispatches).toBe(0)
    expect(result.droppedTasks).toBe(0)
    expect(result.droppedWakeups).toBe(0)
    expect(result.duplicateWakeups).toBe(0)
    expect(result.wakeups).toBe(4)
    expect(result.continuationDispatches).toBe(4)
    expect(result.concurrencyViolations).toBe(0)
    expect(result.maxObservedConcurrency).toBeGreaterThanOrEqual(1)
    expect(result.maxObservedConcurrency).toBeLessThanOrEqual(2)
    expect(result.completionErrors).toBe(0)
    expect(result.dispatchLatencyMs.count).toBe(24)
  }, 60_000)

  it('relies on the persisted CAS alone when two engines race the same rows', async () => {
    const result = await runDagDispatchBench({
      parents: 2,
      wavesPerParent: 2,
      tasksPerWave: 6,
      dispatchers: 4,
      maxConcurrentChildren: 3,
      engines: 2
    })
    expect(result.doubleDispatches).toBe(0)
    expect(result.dispatchCalls).toBe(result.tasks)
    expect(result.droppedTasks).toBe(0)
    expect(result.droppedWakeups).toBe(0)
    expect(result.duplicateWakeups).toBe(0)
    expect(result.casAttempts).toBeGreaterThanOrEqual(result.tasks)
    expect(result.casAttempts - result.casConflicts).toBe(result.tasks)
  }, 60_000)

  it('emits a schema-valid combined report', async () => {
    const report = await runConcurrencyResumeBenchmark({
      scale: 'custom',
      transcripts: 200,
      dag: {
        parents: 1,
        wavesPerParent: 2,
        tasksPerWave: 4,
        dispatchers: 3,
        maxConcurrentChildren: 2
      }
    })
    assertBenchReportShape(report)
    expect(report.ok, report.failures.join('; ')).toBe(true)
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual([
      'resume-planning',
      'dag-cas-dispatch',
      'dag-cas-cross-engine'
    ])
    expect(report.scenarios[1]!.invariants.concurrencyCapRespected).toBe(true)
    expect(report.scenarios[2]!.invariants.zeroDoubleDispatches).toBe(true)
  }, 60_000)
})
