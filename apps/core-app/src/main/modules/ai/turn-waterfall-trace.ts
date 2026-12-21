import { createHash } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import process from 'node:process'
import { getRecentPerfEventLoopLag } from '../../utils/perf-context'

/**
 * Per-turn waterfall span telemetry for agent/chat workspace turns.
 *
 * Privacy contract: a trace carries ONLY non-PII metadata — opaque ids, a hashed conversation id,
 * sanitized executor/provider/model/tool identifiers, stable error codes, timings, counters and
 * token counts. It never receives prompt text, assistant text, tool inputs/outputs, file contents
 * or local paths: no method on this module accepts free text, and every identifier that reaches a
 * record goes through a strict allow-list sanitizer (anything that looks like a path or contains
 * whitespace collapses to a fixed placeholder).
 *
 * Overhead: every recording method is a single `Map` lookup that returns immediately when the
 * turn/run is not traced. Completed turns land in a bounded in-memory ring buffer; NDJSON export is
 * opt-in via `TUFF_TURN_TRACE_FILE`, appended asynchronously on a fail-soft promise queue.
 */

export const TURN_TRACE_SCHEMA_VERSION = 1 as const
export const TURN_TRACE_FILE_ENV = 'TUFF_TURN_TRACE_FILE'

const DEFAULT_RING_CAPACITY = 200
const MAX_ACTIVE_TURNS = 64
const MAX_STEPS_PER_TURN = 256
const MAX_TOOLS_PER_STEP = 256
const CONVERSATION_HASH_HEX_CHARS = 16

export type TurnTraceStatus = 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface TurnToolCallTrace {
  toolId: string
  /** Wall time the tool spent executing, excluding attributed approval wait. */
  durationMs: number
  approvalWaitMs: number
  isError: boolean
  errorCode: string | null
  outputBytes: number
  truncated: boolean
}

export interface TurnStepTrace {
  /** Step number as reported by the runtime (1-based). */
  step: number
  /**
   * Model request wall time. For Pi this is one `model.request` round trip; for third-party CLIs
   * (one opaque prompt stream per turn) it is the whole stream, including tools the CLI ran itself.
   */
  llmRequestMs: number
  llmTtftMs: number | null
  /** Sum of tool `durationMs` attributed to this step (parallel tools add up). */
  toolExecMs: number
  approvalWaitMs: number
  /** Host-observed idle between the previous step's last activity and this request (null on step 1). */
  interStepGapMs: number | null
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  cacheHitRatio: number | null
  toolCalls: TurnToolCallTrace[]
}

export interface TurnStreamHealth {
  mainLoopLagMaxMs: number
  coalescedFrames: number
  rawDeltas: number
  persistFlushCount: number
  persistMaxMs: number
}

export interface TurnWaterfallTrace extends TurnStreamHealth {
  schemaVersion: typeof TURN_TRACE_SCHEMA_VERSION
  turnId: string
  conversationIdHash: string
  executor: string
  provider: string | null
  model: string | null
  status: TurnTraceStatus
  errorCode: string | null
  recovered: boolean
  startedAt: number
  endedAt: number
  admitMs: number | null
  contextPrepMs: number
  runtimeReadyMs: number | null
  warmPoolHit: boolean | null
  ttftMs: number | null
  totalMs: number
  /** All approval wait in the turn (per-step waits plus any wait before the first step). */
  approvalWaitMs: number
  modelSteps: number
  toolCallCount: number
  steps: TurnStepTrace[]
}

export interface TurnStepUsage {
  promptTokens?: number
  completionTokens?: number
  cacheReadTokens?: number
}

export interface TurnToolEndInfo {
  isError: boolean
  errorCode?: string | null
  outputBytes?: number
  truncated?: boolean
}

export interface TurnBeginInput {
  turnId: string
  conversationId: string
  executor: string
  provider?: string | null
  model?: string | null
  /** Epoch ms when the user input was created; `admitMs` = begin time minus this. */
  admittedAt?: number
  recovered?: boolean
}

export interface TurnFinishInput {
  status: TurnTraceStatus
  errorCode?: string | null
  provider?: string | null
  model?: string | null
  ttftMs?: number | null
  rawDeltas?: number
}

export interface TurnRecorderOptions {
  now?: () => number
  /** Returns the most recent event-loop lag sample (defaults to `getRecentPerfEventLoopLag`). */
  lagProvider?: () => { lagMs: number; at: number } | null
  capacity?: number
  /** NDJSON destination; defaults to `process.env.TUFF_TURN_TRACE_FILE` read at finish time. */
  traceFile?: () => string | undefined
  appendLine?: (file: string, line: string) => Promise<void>
}

interface OpenTool {
  toolId: string
  startedAt: number
  approvalWaitMs: number
  stepIndex: number
}

interface MutableStep extends TurnStepTrace {
  startedAt: number
  llmEndedAt: number | null
}

interface ActiveTurn {
  turnId: string
  conversationIdHash: string
  executor: string
  provider: string | null
  model: string | null
  recovered: boolean
  startedAt: number
  admitMs: number | null
  contextPrepMs: number
  runtimeReadyMs: number | null
  warmPoolHit: boolean | null
  steps: MutableStep[]
  openTools: Map<string, OpenTool>
  lastActivityAt: number | null
  pendingApprovalSince: number | null
  unattributedApprovalMs: number
  runIds: Set<string>
  stream: TurnStreamHealth
}

// ---------------------------------------------------------------------------------------------
// Sanitizers (allow-lists; anything else collapses to a fixed placeholder)
// ---------------------------------------------------------------------------------------------

const TOOL_ID_PATTERN = /^[\w.:-]{1,64}$/
const IDENT_PATTERN = /^[\w.:@+-][\w.:@+/-]{0,95}$/
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/
const ERROR_CODE_PREFIX_PATTERN = /^([A-Z][A-Z0-9_]{1,63})(?::|$)/
const TURN_ID_PATTERN = /^[\w.:-]{1,128}$/
const HOME_PATH_SEGMENT_PATTERN = /(?:^|\/)(?:Users|home|root|tmp|var|private|Volumes|mnt)\//i
/** `user@host.tld` shapes; `@` alone stays legal for version-pinned ids like `claude-sonnet-4@20250514`. */
const EMAIL_SHAPE_PATTERN = /[^@/]+@[^@/]*\.[a-z]{2,}/i

/** Tool ids such as `file.read`, `bash`, `tuff_session_send`; CLI titles with spaces/paths collapse. */
export function sanitizeTraceToolId(value: unknown): string {
  return typeof value === 'string' && TOOL_ID_PATTERN.test(value) ? value : 'tool'
}

/** Executor/provider/model identifiers. Rejects anything path-like or containing whitespace. */
export function sanitizeTraceIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !IDENT_PATTERN.test(trimmed)) return null
  if (trimmed.includes('..') || trimmed.includes('//')) return null
  if (HOME_PATH_SEGMENT_PATTERN.test(trimmed)) return null
  if (EMAIL_SHAPE_PATTERN.test(trimmed) || (trimmed.match(/@/g)?.length ?? 0) > 1) return null
  return trimmed
}

/** Stable upper-snake error codes only (`TOOL_EXECUTION_FAILED: ...` → `TOOL_EXECUTION_FAILED`). */
export function sanitizeTraceErrorCode(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  if (ERROR_CODE_PATTERN.test(value)) return value
  const match = ERROR_CODE_PREFIX_PATTERN.exec(value)
  return match ? match[1]! : 'ERROR'
}

export function hashConversationId(conversationId: string): string {
  return createHash('sha256')
    .update(`tuff-turn-trace:${conversationId}`)
    .digest('hex')
    .slice(0, CONVERSATION_HASH_HEX_CHARS)
}

function safeTurnId(value: string): string {
  return TURN_ID_PATTERN.test(value)
    ? value
    : createHash('sha256').update(value).digest('hex').slice(0, 32)
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value))
}

/**
 * Prompt-cache hit ratio for one usage report. Providers disagree on whether `promptTokens`
 * includes cached tokens: when `cacheRead <= prompt` the cached share of prompt is used, otherwise
 * the prompt count is assumed to exclude the cache and the ratio is `cache / (prompt + cache)`.
 */
export function computeCacheHitRatio(promptTokens: number, cacheReadTokens: number): number | null {
  const prompt = nonNegative(promptTokens)
  const cache = nonNegative(cacheReadTokens)
  if (prompt === 0 && cache === 0) return null
  const ratio = cache <= prompt ? cache / prompt : cache / (prompt + cache)
  return Math.round(ratio * 1000) / 1000
}

/**
 * Byte size / truncation marker of a tool result, inspected locally and never stored. Accepts the
 * shapes runtimes emit: a string, `{ content: [{ type: 'text', text }] }`, or a JSON value.
 */
export function measureToolOutput(value: unknown): { outputBytes: number; truncated: boolean } {
  let text = ''
  if (typeof value === 'string') {
    text = value
  } else if (
    value &&
    typeof value === 'object' &&
    'content' in value &&
    Array.isArray((value as { content: unknown }).content)
  ) {
    for (const block of (value as { content: unknown[] }).content) {
      if (
        block &&
        typeof block === 'object' &&
        typeof (block as { text?: unknown }).text === 'string'
      )
        text += (block as { text: string }).text
    }
  } else if (value !== undefined && value !== null) {
    try {
      text = JSON.stringify(value) ?? ''
    } catch {
      text = ''
    }
  }
  return {
    outputBytes: Buffer.byteLength(text, 'utf8'),
    truncated: text.endsWith('[truncated]') || text.includes('…[truncated]')
  }
}

// ---------------------------------------------------------------------------------------------
// Pure analysis helpers
// ---------------------------------------------------------------------------------------------

export interface TurnTraceSummary {
  modelSteps: number
  toolCalls: number
  toolErrors: number
  truncatedTools: number
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  cacheHitRatio: number | null
  multiStepCacheHitRatio: number | null
  interStepGapMaxMs: number
  interStepGapTotalMs: number
  toolExecMs: number
  approvalWaitMs: number
  llmRequestMs: number
}

export function computeTurnSummary(trace: Pick<TurnWaterfallTrace, 'steps'>): TurnTraceSummary {
  let toolCalls = 0
  let toolErrors = 0
  let truncatedTools = 0
  let promptTokens = 0
  let completionTokens = 0
  let cacheReadTokens = 0
  let multiPrompt = 0
  let multiCache = 0
  let gapMax = 0
  let gapTotal = 0
  let toolExecMs = 0
  let approvalWaitMs = 0
  let llmRequestMs = 0
  for (const step of trace.steps) {
    toolCalls += step.toolCalls.length
    for (const tool of step.toolCalls) {
      if (tool.isError) toolErrors += 1
      if (tool.truncated) truncatedTools += 1
    }
    promptTokens += step.promptTokens
    completionTokens += step.completionTokens
    cacheReadTokens += step.cacheReadTokens
    if (step.step >= 2) {
      multiPrompt += step.promptTokens
      multiCache += step.cacheReadTokens
    }
    if (typeof step.interStepGapMs === 'number') {
      gapMax = Math.max(gapMax, step.interStepGapMs)
      gapTotal += step.interStepGapMs
    }
    toolExecMs += step.toolExecMs
    approvalWaitMs += step.approvalWaitMs
    llmRequestMs += step.llmRequestMs
  }
  return {
    modelSteps: trace.steps.length,
    toolCalls,
    toolErrors,
    truncatedTools,
    promptTokens,
    completionTokens,
    cacheReadTokens,
    cacheHitRatio: computeCacheHitRatio(promptTokens, cacheReadTokens),
    multiStepCacheHitRatio: computeCacheHitRatio(multiPrompt, multiCache),
    interStepGapMaxMs: gapMax,
    interStepGapTotalMs: gapTotal,
    toolExecMs,
    approvalWaitMs,
    llmRequestMs
  }
}

export const TURN_BOTTLENECK_THRESHOLDS = Object.freeze({
  interStepGapMs: 80,
  multiStepCacheHitRatio: 0.7,
  toolErrorRate: 0.15,
  mainLoopLagMaxMs: 50,
  contextPrepMs: 500,
  runtimeReadyMs: 1500,
  persistMaxMs: 100,
  ttftMs: 3000
})

export interface TurnBottleneck {
  code: string
  value: number
  threshold: number
}

/** Single-turn bottleneck flags (the report CLI applies the same thresholds to percentiles). */
export function diagnoseTurnBottlenecks(trace: TurnWaterfallTrace): TurnBottleneck[] {
  const t = TURN_BOTTLENECK_THRESHOLDS
  const summary = computeTurnSummary(trace)
  const findings: TurnBottleneck[] = []
  const flag = (code: string, value: number | null, threshold: number, above = true): void => {
    if (value === null || !Number.isFinite(value)) return
    if (above ? value > threshold : value < threshold) findings.push({ code, value, threshold })
  }
  flag(
    'INTER_STEP_GAP_HIGH',
    summary.modelSteps > 1 ? summary.interStepGapMaxMs : null,
    t.interStepGapMs
  )
  flag('MULTI_STEP_CACHE_LOW', summary.multiStepCacheHitRatio, t.multiStepCacheHitRatio, false)
  flag(
    'TOOL_ERROR_RATE_HIGH',
    summary.toolCalls > 0 ? summary.toolErrors / summary.toolCalls : null,
    t.toolErrorRate
  )
  flag('MAIN_LOOP_LAG_HIGH', trace.mainLoopLagMaxMs, t.mainLoopLagMaxMs)
  flag('CONTEXT_PREP_SLOW', trace.contextPrepMs, t.contextPrepMs)
  flag('RUNTIME_READY_SLOW', trace.runtimeReadyMs, t.runtimeReadyMs)
  flag('PERSIST_FLUSH_SLOW', trace.persistMaxMs, t.persistMaxMs)
  flag('TTFT_SLOW', trace.ttftMs, t.ttftMs)
  if (trace.warmPoolHit === false) findings.push({ code: 'WARM_POOL_MISS', value: 0, threshold: 1 })
  return findings
}

// ---------------------------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------------------------

async function defaultAppendLine(file: string, line: string): Promise<void> {
  await appendFile(file, line, { encoding: 'utf8' })
}

export class TurnWaterfallRecorder {
  private readonly clock: () => number
  private readonly lagProvider: () => { lagMs: number; at: number } | null
  private readonly capacity: number
  private readonly traceFile: () => string | undefined
  private readonly appendLine: (file: string, line: string) => Promise<void>
  private readonly active = new Map<string, ActiveTurn>()
  private readonly runToTurn = new Map<string, string>()
  private readonly ring: TurnWaterfallTrace[] = []
  private writeQueue: Promise<void> = Promise.resolve()
  private writeFailures = 0

  constructor(options: TurnRecorderOptions = {}) {
    this.clock = options.now ?? Date.now
    this.lagProvider = options.lagProvider ?? getRecentPerfEventLoopLag
    this.capacity = Math.max(1, Math.floor(options.capacity ?? DEFAULT_RING_CAPACITY))
    this.traceFile = options.traceFile ?? (() => process.env[TURN_TRACE_FILE_ENV] || undefined)
    this.appendLine = options.appendLine ?? defaultAppendLine
  }

  now(): number {
    return this.clock()
  }

  isTurnActive(turnId: string): boolean {
    return this.active.has(turnId)
  }

  isRunTraced(runId: string): boolean {
    return this.runToTurn.has(runId)
  }

  begin(input: TurnBeginInput): void {
    if (!input.turnId) return
    const startedAt = this.clock()
    this.dropTurn(input.turnId)
    while (this.active.size >= MAX_ACTIVE_TURNS) {
      const oldest = this.active.keys().next().value
      if (oldest === undefined) break
      this.dropTurn(oldest)
    }
    const admittedAt = input.admittedAt
    this.active.set(input.turnId, {
      turnId: safeTurnId(input.turnId),
      conversationIdHash: hashConversationId(input.conversationId),
      executor: sanitizeTraceIdentifier(input.executor) ?? 'unknown',
      provider: sanitizeTraceIdentifier(input.provider),
      model: sanitizeTraceIdentifier(input.model),
      recovered: input.recovered === true,
      startedAt,
      admitMs:
        !input.recovered && typeof admittedAt === 'number' && Number.isFinite(admittedAt)
          ? roundMs(startedAt - admittedAt)
          : null,
      contextPrepMs: 0,
      runtimeReadyMs: null,
      warmPoolHit: null,
      steps: [],
      openTools: new Map(),
      lastActivityAt: null,
      pendingApprovalSince: null,
      unattributedApprovalMs: 0,
      runIds: new Set(),
      stream: {
        mainLoopLagMaxMs: 0,
        coalescedFrames: 0,
        rawDeltas: 0,
        persistFlushCount: 0,
        persistMaxMs: 0
      }
    })
  }

  addContextPrep(turnId: string, durationMs: number): void {
    const turn = this.active.get(turnId)
    if (turn) turn.contextPrepMs += roundMs(durationMs)
  }

  setExecutor(turnId: string, executor: string): void {
    const turn = this.active.get(turnId)
    if (turn) turn.executor = sanitizeTraceIdentifier(executor) ?? turn.executor
  }

  bindRun(turnId: string, runId: string): void {
    const turn = this.active.get(turnId)
    if (!turn || !runId) return
    turn.runIds.add(runId)
    this.runToTurn.set(runId, turnId)
  }

  /** First readiness report wins: re-executions after approval are not cold starts of the turn. */
  markRuntimeReady(runId: string, info: { runtimeReadyMs: number; warmPoolHit: boolean }): void {
    const turn = this.turnForRun(runId)
    if (!turn || turn.runtimeReadyMs !== null) return
    turn.runtimeReadyMs = roundMs(info.runtimeReadyMs)
    turn.warmPoolHit = info.warmPoolHit
  }

  beginStep(runId: string, step: number): void {
    const turn = this.turnForRun(runId)
    if (!turn || turn.steps.length >= MAX_STEPS_PER_TURN) return
    const at = this.clock()
    this.closeOpenStepLlm(turn, at)
    turn.steps.push({
      step: Number.isInteger(step) && step > 0 ? step : turn.steps.length + 1,
      startedAt: at,
      llmEndedAt: null,
      llmRequestMs: 0,
      llmTtftMs: null,
      toolExecMs: 0,
      approvalWaitMs: 0,
      interStepGapMs: turn.lastActivityAt === null ? null : roundMs(at - turn.lastActivityAt),
      promptTokens: 0,
      completionTokens: 0,
      cacheReadTokens: 0,
      cacheHitRatio: null,
      toolCalls: []
    })
  }

  markStepFirstToken(runId: string): void {
    const step = this.currentStep(runId)
    if (step && step.llmTtftMs === null && step.llmEndedAt === null) {
      step.llmTtftMs = roundMs(this.clock() - step.startedAt)
    }
  }

  /** Ends the model request of the current step. Idempotent; a later call may still add usage. */
  endStepLlm(runId: string, usage?: TurnStepUsage): void {
    const turn = this.turnForRun(runId)
    const step = turn?.steps.at(-1)
    if (!turn || !step) return
    if (step.llmEndedAt === null) {
      const at = this.clock()
      step.llmEndedAt = at
      step.llmRequestMs = roundMs(at - step.startedAt)
      turn.lastActivityAt = Math.max(turn.lastActivityAt ?? 0, at)
    }
    if (usage) this.applyUsage(step, usage)
  }

  beginTool(runId: string, toolCallId: string, toolId: string): void {
    const turn = this.turnForRun(runId)
    if (!turn || !toolCallId || turn.openTools.has(toolCallId)) return
    turn.openTools.set(toolCallId, {
      toolId: sanitizeTraceToolId(toolId),
      startedAt: this.clock(),
      approvalWaitMs: 0,
      stepIndex: Math.max(0, turn.steps.length - 1)
    })
  }

  addToolApprovalWait(runId: string, toolCallId: string | undefined, durationMs: number): void {
    const turn = this.turnForRun(runId)
    if (!turn) return
    const ms = roundMs(durationMs)
    const open = toolCallId ? turn.openTools.get(toolCallId) : undefined
    if (open) open.approvalWaitMs += ms
    else this.addStepApproval(turn, ms)
  }

  endTool(runId: string, toolCallId: string, info: TurnToolEndInfo): void {
    const turn = this.turnForRun(runId)
    const open = turn?.openTools.get(toolCallId)
    if (!turn || !open) return
    turn.openTools.delete(toolCallId)
    const at = this.clock()
    const step = turn.steps[open.stepIndex]
    turn.lastActivityAt = Math.max(turn.lastActivityAt ?? 0, at)
    if (!step || step.toolCalls.length >= MAX_TOOLS_PER_STEP) return
    const durationMs = roundMs(at - open.startedAt - open.approvalWaitMs)
    step.toolCalls.push({
      toolId: open.toolId,
      durationMs,
      approvalWaitMs: open.approvalWaitMs,
      isError: info.isError === true,
      errorCode: info.isError ? (sanitizeTraceErrorCode(info.errorCode) ?? 'ERROR') : null,
      outputBytes: roundMs(nonNegative(info.outputBytes)),
      truncated: info.truncated === true
    })
    step.toolExecMs += durationMs
    step.approvalWaitMs += open.approvalWaitMs
  }

  /** A run paused on a durable approval (`pending_approval`) — wait accrues until resolved. */
  markApprovalPending(turnId: string): void {
    const turn = this.active.get(turnId)
    if (turn && turn.pendingApprovalSince === null) turn.pendingApprovalSince = this.clock()
  }

  markApprovalResolved(turnId: string): void {
    const turn = this.active.get(turnId)
    if (!turn || turn.pendingApprovalSince === null) return
    const at = this.clock()
    this.addStepApproval(turn, roundMs(at - turn.pendingApprovalSince))
    turn.pendingApprovalSince = null
    turn.lastActivityAt = at
  }

  recordStreamFrame(turnId: string): void {
    const turn = this.active.get(turnId)
    if (turn) turn.stream.coalescedFrames += 1
  }

  recordPersist(turnId: string, durationMs: number): void {
    const turn = this.active.get(turnId)
    if (!turn) return
    turn.stream.persistFlushCount += 1
    turn.stream.persistMaxMs = Math.max(turn.stream.persistMaxMs, roundMs(durationMs))
    this.sampleLagInto(turn)
  }

  sampleLag(turnId: string): void {
    const turn = this.active.get(turnId)
    if (turn) this.sampleLagInto(turn)
  }

  finish(turnId: string, input: TurnFinishInput): TurnWaterfallTrace | null {
    const turn = this.active.get(turnId)
    if (!turn) return null
    const endedAt = this.clock()
    if (turn.pendingApprovalSince !== null) {
      this.addStepApproval(turn, roundMs(endedAt - turn.pendingApprovalSince))
      turn.pendingApprovalSince = null
    }
    this.closeOpenStepLlm(turn, endedAt)
    this.sampleLagInto(turn)
    this.dropTurn(turnId)

    const steps: TurnStepTrace[] = turn.steps.map((step) => ({
      step: step.step,
      llmRequestMs: step.llmRequestMs,
      llmTtftMs: step.llmTtftMs,
      toolExecMs: step.toolExecMs,
      approvalWaitMs: step.approvalWaitMs,
      interStepGapMs: step.interStepGapMs,
      promptTokens: step.promptTokens,
      completionTokens: step.completionTokens,
      cacheReadTokens: step.cacheReadTokens,
      cacheHitRatio: step.cacheHitRatio,
      toolCalls: step.toolCalls.map((tool) => ({ ...tool }))
    }))
    const ttft = input.ttftMs
    const record: TurnWaterfallTrace = {
      schemaVersion: TURN_TRACE_SCHEMA_VERSION,
      turnId: turn.turnId,
      conversationIdHash: turn.conversationIdHash,
      executor: turn.executor,
      provider: sanitizeTraceIdentifier(input.provider) ?? turn.provider,
      model: sanitizeTraceIdentifier(input.model) ?? turn.model,
      status: input.status,
      errorCode: input.status === 'completed' ? null : sanitizeTraceErrorCode(input.errorCode),
      recovered: turn.recovered,
      startedAt: turn.startedAt,
      endedAt,
      admitMs: turn.admitMs,
      contextPrepMs: turn.contextPrepMs,
      runtimeReadyMs: turn.runtimeReadyMs,
      warmPoolHit: turn.warmPoolHit,
      ttftMs: typeof ttft === 'number' && Number.isFinite(ttft) ? roundMs(ttft) : null,
      totalMs: roundMs(endedAt - turn.startedAt),
      approvalWaitMs:
        turn.unattributedApprovalMs + steps.reduce((sum, step) => sum + step.approvalWaitMs, 0),
      modelSteps: steps.length,
      toolCallCount: steps.reduce((sum, step) => sum + step.toolCalls.length, 0),
      steps,
      mainLoopLagMaxMs: turn.stream.mainLoopLagMaxMs,
      coalescedFrames: turn.stream.coalescedFrames,
      rawDeltas: roundMs(nonNegative(input.rawDeltas)),
      persistFlushCount: turn.stream.persistFlushCount,
      persistMaxMs: turn.stream.persistMaxMs
    }
    this.ring.push(record)
    if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity)
    this.export(record)
    return record
  }

  /** Most recent completed turns, oldest first (copies). */
  getRecent(limit = this.capacity): TurnWaterfallTrace[] {
    const count = Math.max(0, Math.min(limit, this.ring.length))
    return this.ring.slice(this.ring.length - count).map((trace) => structuredClone(trace))
  }

  /** Resolves once queued NDJSON appends settle (tests / graceful shutdown). */
  flush(): Promise<void> {
    return this.writeQueue
  }

  get exportFailures(): number {
    return this.writeFailures
  }

  reset(): void {
    this.active.clear()
    this.runToTurn.clear()
    this.ring.length = 0
  }

  private export(record: TurnWaterfallTrace): void {
    let file: string | undefined
    try {
      file = this.traceFile()
    } catch {
      file = undefined
    }
    if (!file) return
    let line: string
    try {
      line = `${JSON.stringify(record)}\n`
    } catch {
      return
    }
    this.writeQueue = this.writeQueue
      .then(() => this.appendLine(file!, line))
      .catch(() => {
        this.writeFailures += 1
      })
  }

  private turnForRun(runId: string): ActiveTurn | undefined {
    const turnId = this.runToTurn.get(runId)
    return turnId === undefined ? undefined : this.active.get(turnId)
  }

  private currentStep(runId: string): MutableStep | undefined {
    return this.turnForRun(runId)?.steps.at(-1)
  }

  private closeOpenStepLlm(turn: ActiveTurn, at: number): void {
    const step = turn.steps.at(-1)
    if (step && step.llmEndedAt === null) {
      step.llmEndedAt = at
      step.llmRequestMs = roundMs(at - step.startedAt)
    }
  }

  private applyUsage(step: MutableStep, usage: TurnStepUsage): void {
    step.promptTokens = nonNegative(usage.promptTokens)
    step.completionTokens = nonNegative(usage.completionTokens)
    step.cacheReadTokens = nonNegative(usage.cacheReadTokens)
    step.cacheHitRatio = computeCacheHitRatio(step.promptTokens, step.cacheReadTokens)
  }

  private addStepApproval(turn: ActiveTurn, ms: number): void {
    const step = turn.steps.at(-1)
    if (step) step.approvalWaitMs += ms
    else turn.unattributedApprovalMs += ms
  }

  private sampleLagInto(turn: ActiveTurn): void {
    let lag: { lagMs: number; at: number } | null = null
    try {
      lag = this.lagProvider()
    } catch {
      lag = null
    }
    if (lag && lag.at >= turn.startedAt && Number.isFinite(lag.lagMs)) {
      turn.stream.mainLoopLagMaxMs = Math.max(turn.stream.mainLoopLagMaxMs, roundMs(lag.lagMs))
    }
  }

  private dropTurn(turnId: string): void {
    const turn = this.active.get(turnId)
    if (!turn) return
    for (const runId of turn.runIds) {
      if (this.runToTurn.get(runId) === turnId) this.runToTurn.delete(runId)
    }
    this.active.delete(turnId)
  }
}

/** Process-wide recorder used by the workspace runner and runtime hosts. */
export const turnWaterfall = new TurnWaterfallRecorder()

/** Recent completed turn traces from the process-wide ring buffer (oldest first). */
export function getRecentTurnTraces(limit?: number): TurnWaterfallTrace[] {
  return turnWaterfall.getRecent(limit)
}
