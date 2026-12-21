import type {
  BenchmarkTask,
  HarnessAdapter,
  HarnessRunResult,
  HarnessTrialInput,
  TaskCategory,
  TranscriptEvent,
} from '../types'
import { applyOracleSolution } from '../sandbox'

/**
 * Deterministic mock harnesses for CI and for demonstrating the comparator.
 *
 * They touch the real sandbox exactly like an agent would (the oracle ones write the reference
 * solution into the repo, `baseline-noop` writes nothing), so pass/fail still comes from the real
 * verifier. Only the *trace* is synthesized — from a fixed per-profile cost model and a hash of
 * (harness, task, trial) — so two runs of the same matrix produce identical reports:
 *
 * - `oracle-lean`: few steps, warm prompt cache (≈90 % reads after step 1), small prompts.
 * - `oracle-bloated`: the same solutions with ~3× the prompt tokens per step (bigger system prompt,
 *   files re-sent every turn), ≈15 % cache reads, and three failed tool calls it has to retry —
 *   the "Harness Tax" case: same pass rate, Pareto-dominated on cost and time.
 * - `baseline-noop`: one model step, no edits — the 0 % floor proving no task passes untouched.
 */

/** Fixed mock price list (USD per token), close to a mid-tier frontier model. */
export const MOCK_PRICING = {
  input: 3 / 1_000_000,
  cacheRead: 0.3 / 1_000_000,
  output: 15 / 1_000_000,
} as const

export type MockProfileId = 'oracle-lean' | 'oracle-bloated' | 'baseline-noop'

export interface MockProfile {
  id: MockProfileId
  label: string
  solves: boolean
  /** Steps on top of the category base. */
  extraSteps: number
  /** Failed tool calls that are retried (each adds one step and one tool call). */
  toolRetries: number
  toolCallsPerStep: number
  systemPromptTokens: number
  /** Context growth per completed step (tool results, assistant turns). */
  perStepContextTokens: number
  completionTokensPerStep: number
  /** Share of the prompt read from cache on step 1 and on later steps. */
  firstStepCacheRate: number
  cacheRate: number
  ttftMs: number
  modelLatencyMs: number
  toolLatencyMs: number
  interStepGapMs: number
}

export const MOCK_PROFILES: Readonly<Record<MockProfileId, MockProfile>> = {
  'oracle-lean': {
    id: 'oracle-lean',
    label: 'Mock · oracle (lean harness)',
    solves: true,
    extraSteps: 0,
    toolRetries: 0,
    toolCallsPerStep: 1,
    systemPromptTokens: 3_000,
    perStepContextTokens: 1_500,
    completionTokensPerStep: 350,
    firstStepCacheRate: 0.5,
    cacheRate: 0.9,
    ttftMs: 600,
    modelLatencyMs: 1_800,
    toolLatencyMs: 250,
    interStepGapMs: 15,
  },
  'oracle-bloated': {
    id: 'oracle-bloated',
    label: 'Mock · oracle (bloated harness)',
    solves: true,
    extraSteps: 0,
    toolRetries: 3,
    toolCallsPerStep: 2,
    systemPromptTokens: 9_000,
    perStepContextTokens: 4_500,
    completionTokensPerStep: 700,
    firstStepCacheRate: 0.1,
    cacheRate: 0.15,
    ttftMs: 1_400,
    modelLatencyMs: 2_600,
    toolLatencyMs: 400,
    interStepGapMs: 120,
  },
  'baseline-noop': {
    id: 'baseline-noop',
    label: 'Mock · baseline (no edits)',
    solves: false,
    extraSteps: 0,
    toolRetries: 0,
    toolCallsPerStep: 0,
    systemPromptTokens: 3_000,
    perStepContextTokens: 0,
    completionTokensPerStep: 120,
    firstStepCacheRate: 0.5,
    cacheRate: 0.5,
    ttftMs: 500,
    modelLatencyMs: 900,
    toolLatencyMs: 0,
    interStepGapMs: 0,
  },
}

const CATEGORY_BASE_STEPS: Readonly<Record<TaskCategory, number>> = {
  bugfix: 4,
  refactor: 7,
  feature: 6,
  tooling: 5,
}

/** FNV-1a, for small deterministic per-trial variation. */
export function stableHash(text: string): number {
  let hash = 0x811C9DC5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function mockCostUsd(promptTokens: number, cacheReadTokens: number, completionTokens: number): number {
  return (
    (promptTokens - cacheReadTokens) * MOCK_PRICING.input
    + cacheReadTokens * MOCK_PRICING.cacheRead
    + completionTokens * MOCK_PRICING.output
  )
}

/** The synthesized trace of one mock trial; pure, so tests can recompute it. */
export function synthesizeMockTrace(
  profile: MockProfile,
  task: Pick<BenchmarkTask, 'id' | 'category'>,
  trial: number,
): HarnessRunResult {
  const jitter = stableHash(`${profile.id}:${task.id}:${trial}`) % 2
  const solveSteps = profile.solves
    ? CATEGORY_BASE_STEPS[task.category] + profile.extraSteps + jitter + profile.toolRetries
    : 1
  const transcript: TranscriptEvent[] = []
  const stepGapsMs: number[] = []
  let clock = 0
  let promptTokens = 0
  let cacheReadTokens = 0
  let completionTokens = 0
  let toolCalls = 0
  let toolErrors = 0
  let contextPeakTokens = 0
  let retriesLeft = profile.toolRetries
  for (let step = 1; step <= solveSteps; step++) {
    if (step > 1) {
      clock += profile.interStepGapMs
      stepGapsMs.push(profile.interStepGapMs)
    }
    const stepPrompt = profile.systemPromptTokens + (step - 1) * profile.perStepContextTokens
    const stepCache = Math.floor(stepPrompt * (step === 1 ? profile.firstStepCacheRate : profile.cacheRate))
    const stepCompletion = profile.completionTokensPerStep
    promptTokens += stepPrompt
    cacheReadTokens += stepCache
    completionTokens += stepCompletion
    contextPeakTokens = Math.max(contextPeakTokens, stepPrompt)
    transcript.push({ tMs: clock, kind: 'model_request', step })
    if (step === 1)
      transcript.push({ tMs: clock + profile.ttftMs, kind: 'first_token', step })
    clock += profile.modelLatencyMs
    transcript.push({
      tMs: clock,
      kind: 'model_response',
      step,
      promptTokens: stepPrompt,
      completionTokens: stepCompletion,
      cacheReadTokens: stepCache,
    })
    const isFinal = step === solveSteps
    if (isFinal)
      break
    for (let call = 0; call < profile.toolCallsPerStep; call++) {
      const failed = call === 0 && retriesLeft > 0 && step % 2 === 0
      if (failed)
        retriesLeft -= 1
      toolCalls += 1
      if (failed)
        toolErrors += 1
      const tool = call === 0 ? 'tuff_exec' : 'tuff_read_file'
      transcript.push({ tMs: clock, kind: 'tool_call', step, tool })
      clock += profile.toolLatencyMs
      transcript.push({ tMs: clock, kind: 'tool_result', step, tool, isError: failed, bytes: 512 + 64 * step })
    }
  }
  // Retries that did not land on an even step still cost a failed call.
  toolErrors += retriesLeft
  toolCalls += retriesLeft
  transcript.push({ tMs: clock, kind: 'final', step: solveSteps })
  return {
    status: 'completed',
    wallClockMs: clock,
    ttftMs: profile.ttftMs,
    stepGapsMs,
    modelSteps: solveSteps,
    toolCalls,
    toolErrors,
    promptTokens,
    completionTokens,
    cacheReadTokens,
    costUsd: mockCostUsd(promptTokens, cacheReadTokens, completionTokens),
    contextPeakBytes: contextPeakTokens * 4,
    transcript,
    provider: 'mock',
    model: 'mock-model',
    simulated: true,
  }
}

export class MockHarnessAdapter implements HarnessAdapter {
  readonly id: string
  readonly label: string
  readonly kind = 'mock' as const
  readonly profile: MockProfile

  constructor(profile: MockProfile) {
    this.profile = profile
    this.id = `mock:${profile.id}`
    this.label = profile.label
  }

  async available(): Promise<{ ok: boolean }> {
    return { ok: true }
  }

  async runTrial(input: HarnessTrialInput): Promise<HarnessRunResult> {
    if (input.signal.aborted) {
      return { ...synthesizeMockTrace(this.profile, input.task, input.trial), status: 'cancelled' }
    }
    if (this.profile.solves)
      await applyOracleSolution(input.sandbox)
    return synthesizeMockTrace(this.profile, input.task, input.trial)
  }
}

export function isMockProfileId(value: string): value is MockProfileId {
  return Object.prototype.hasOwnProperty.call(MOCK_PROFILES, value)
}

export function createMockAdapter(profileId: MockProfileId): MockHarnessAdapter {
  return new MockHarnessAdapter(MOCK_PROFILES[profileId])
}
