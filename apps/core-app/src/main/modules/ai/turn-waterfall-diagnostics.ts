import type { OperationalErrorContextValue } from '@talex-touch/utils'
import type { OperationalErrorService } from '../observability/operational-error-service'
import type { TurnBottleneck, TurnWaterfallTrace } from './turn-waterfall-trace'
import { Buffer } from 'node:buffer'
import { operationalErrorService } from '../observability/operational-error-service'
import {
  computeTurnSummary,
  diagnoseTurnBottlenecks,
  getRecentTurnTraces,
  TURN_TRACE_SCHEMA_VERSION
} from './turn-waterfall-trace'

/**
 * Layer 1 Turn Waterfall in-app diagnostics, §3.3 threshold alerting, and zero-PII NDJSON export.
 *
 * Strictly host-only: plugin callers are rejected fail-closed with `HOST_ONLY_CAPABILITY`.
 */

export const HARNESS_DIAGNOSTIC_THRESHOLDS = Object.freeze({
  interStepGapP95Ms: 80,
  multiStepCacheHitRateMin: 0.7,
  warmPoolHitRateMin: 0.9,
  toolErrorRateMax: 0.15,
  mainLoopLagP95Ms: 50
})

export const HARNESS_ALERT_CODES = Object.freeze({
  INTER_STEP_GAP_P95_HIGH: 'AGENT_HARNESS_INTER_STEP_GAP_P95_HIGH',
  MULTI_STEP_CACHE_HIT_LOW: 'AGENT_HARNESS_CACHE_HIT_RATE_LOW',
  WARM_POOL_HIT_RATE_LOW: 'AGENT_HARNESS_WARM_POOL_HIT_RATE_LOW',
  TOOL_ERROR_RATE_HIGH: 'AGENT_HARNESS_TOOL_ERROR_RATE_HIGH',
  MAIN_LOOP_LAG_P95_HIGH: 'AGENT_HARNESS_MAIN_LOOP_LAG_P95_HIGH'
})

export type HarnessAlertMetric =
  | 'interStepGapMsP95'
  | 'multiStepCacheHitRate'
  | 'warmPoolHitRate'
  | 'toolErrorRate'
  | 'mainLoopLagMaxMsP95'

export interface HarnessThresholdAlert {
  code: string
  metric: HarnessAlertMetric
  executor: string
  observed: number
  threshold: number
  comparator: '>' | '<'
  sampleCount: number
}

export interface ExecutorWaterfallMetrics {
  executor: string
  turnCount: number
  completedCount: number
  failedCount: number
  interStepGapP50Ms: number | null
  interStepGapP95Ms: number | null
  ttftP50Ms: number | null
  ttftP95Ms: number | null
  totalP50Ms: number | null
  totalP95Ms: number | null
  mainLoopLagP95Ms: number | null
  multiStepCacheHitRate: number | null
  warmPoolHitRate: number | null
  toolErrorRate: number | null
  toolCallCount: number
  toolErrorCount: number
}

export interface TurnDiagnosticRow {
  turnId: string
  conversationIdHash: string
  executor: string
  provider: string | null
  model: string | null
  status: TurnWaterfallTrace['status']
  startedAt: number
  totalMs: number
  contextPrepMs: number
  runtimeReadyMs: number | null
  ttftMs: number | null
  llmRequestMs: number
  toolExecMs: number
  interStepGapMaxMs: number
  mainLoopLagMaxMs: number
  warmPoolHit: boolean | null
  multiStepCacheHitRatio: number | null
  toolCalls: number
  toolErrors: number
  bottlenecks: TurnBottleneck[]
}

export interface TurnWaterfallDiagnosticsSnapshot {
  schemaVersion: typeof TURN_TRACE_SCHEMA_VERSION
  generatedAt: number
  sampleCount: number
  thresholds: typeof HARNESS_DIAGNOSTIC_THRESHOLDS
  overall: ExecutorWaterfallMetrics
  byExecutor: ExecutorWaterfallMetrics[]
  activeAlerts: HarnessThresholdAlert[]
  recentTurns: TurnDiagnosticRow[]
}

export interface AnonymizedTraceExportResult {
  schemaVersion: typeof TURN_TRACE_SCHEMA_VERSION
  ndjson: string
  lineCount: number
  bytes: number
  verifiedZeroPii: true
}

export interface DiagnosticsCallerContext {
  plugin?: unknown
  sender?: unknown
  isHost?: boolean
}

export interface TurnWaterfallDiagnosticsOptions {
  getTraces?: (limit?: number) => TurnWaterfallTrace[]
  errorService?: Pick<OperationalErrorService, 'report'>
  now?: () => number
  alertDedupeWindowMs?: number
}

const DEFAULT_ALERT_DEDUPE_WINDOW_MS = 5 * 60_000

const PII_FORBIDDEN_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'UNIX_HOME_PATH', pattern: /(?:\/Users\/|\/home\/|~\/)/ },
  { name: 'WINDOWS_USER_PATH', pattern: /[A-Za-z]:\\Users\\/ },
  { name: 'BEARER_TOKEN', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i },
  { name: 'OPENAI_KEY', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'GITHUB_TOKEN', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/ },
  { name: 'EMAIL_ADDRESS', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ }
]

const FORBIDDEN_TRACE_FIELDS = new Set([
  'prompt',
  'promptText',
  'messages',
  'content',
  'response',
  'responseText',
  'toolInput',
  'toolOutput',
  'arguments',
  'apiKey',
  'authorization',
  'cookie',
  'password',
  'filePath',
  'cwd'
])

/** Enforces host-only access to diagnostics snapshots and NDJSON exports. */
export function assertHostDiagnosticsCaller(context?: DiagnosticsCallerContext): void {
  if (!context) return
  if (context.plugin !== undefined && context.plugin !== null) {
    throw new Error('HOST_ONLY_CAPABILITY')
  }
  if (context.isHost === false) {
    throw new Error('HOST_ONLY_CAPABILITY')
  }
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Nearest-rank percentile matching `agent-turn-trace-report.mjs`. */
export function computePercentile(values: readonly number[], p: number): number | null {
  const sorted = values.filter(isFiniteNum).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  if (sorted.length === 1) return sorted[0]!
  const clamped = Math.max(0, Math.min(100, p))
  const rank = Math.ceil((clamped / 100) * sorted.length)
  const index = Math.max(0, Math.min(sorted.length - 1, rank - 1))
  return sorted[index]!
}

function roundRate(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

export function aggregateExecutorMetrics(
  executor: string,
  traces: readonly TurnWaterfallTrace[]
): ExecutorWaterfallMetrics {
  const interStepGaps: number[] = []
  const ttfts: number[] = []
  const totals: number[] = []
  const mainLoopLags: number[] = []

  let completedCount = 0
  let failedCount = 0
  let multiPromptTokens = 0
  let multiCacheReadTokens = 0
  let warmPoolSamples = 0
  let warmPoolHits = 0
  let toolCallCount = 0
  let toolErrorCount = 0

  for (const trace of traces) {
    if (trace.status === 'completed') completedCount += 1
    else if (trace.status === 'failed') failedCount += 1

    if (isFiniteNum(trace.ttftMs)) ttfts.push(trace.ttftMs)
    if (isFiniteNum(trace.totalMs)) totals.push(trace.totalMs)
    if (isFiniteNum(trace.mainLoopLagMaxMs)) mainLoopLags.push(trace.mainLoopLagMaxMs)

    if (typeof trace.warmPoolHit === 'boolean') {
      warmPoolSamples += 1
      if (trace.warmPoolHit) warmPoolHits += 1
    }

    for (const step of trace.steps) {
      if (isFiniteNum(step.interStepGapMs)) interStepGaps.push(step.interStepGapMs)
      if (step.step >= 2) {
        multiPromptTokens += Math.max(0, step.promptTokens)
        multiCacheReadTokens += Math.max(0, step.cacheReadTokens)
      }
      for (const tool of step.toolCalls) {
        toolCallCount += 1
        if (tool.isError) toolErrorCount += 1
      }
    }
  }

  let multiStepCacheHitRate: number | null = null
  if (multiPromptTokens > 0 || multiCacheReadTokens > 0) {
    const ratio =
      multiCacheReadTokens <= multiPromptTokens
        ? multiCacheReadTokens / multiPromptTokens
        : multiCacheReadTokens / (multiPromptTokens + multiCacheReadTokens)
    multiStepCacheHitRate = roundRate(ratio)
  }

  return {
    executor,
    turnCount: traces.length,
    completedCount,
    failedCount,
    interStepGapP50Ms: computePercentile(interStepGaps, 50),
    interStepGapP95Ms: computePercentile(interStepGaps, 95),
    ttftP50Ms: computePercentile(ttfts, 50),
    ttftP95Ms: computePercentile(ttfts, 95),
    totalP50Ms: computePercentile(totals, 50),
    totalP95Ms: computePercentile(totals, 95),
    mainLoopLagP95Ms: computePercentile(mainLoopLags, 95),
    multiStepCacheHitRate,
    warmPoolHitRate: warmPoolSamples > 0 ? roundRate(warmPoolHits / warmPoolSamples) : null,
    toolErrorRate: toolCallCount > 0 ? roundRate(toolErrorCount / toolCallCount) : null,
    toolCallCount,
    toolErrorCount
  }
}

export function evaluateWaterfallThresholds(
  metrics: ExecutorWaterfallMetrics,
  thresholds = HARNESS_DIAGNOSTIC_THRESHOLDS
): HarnessThresholdAlert[] {
  const alerts: HarnessThresholdAlert[] = []
  if (
    metrics.interStepGapP95Ms !== null &&
    metrics.interStepGapP95Ms > thresholds.interStepGapP95Ms
  ) {
    alerts.push({
      code: HARNESS_ALERT_CODES.INTER_STEP_GAP_P95_HIGH,
      metric: 'interStepGapMsP95',
      executor: metrics.executor,
      observed: metrics.interStepGapP95Ms,
      threshold: thresholds.interStepGapP95Ms,
      comparator: '>',
      sampleCount: metrics.turnCount
    })
  }
  if (
    metrics.multiStepCacheHitRate !== null &&
    metrics.multiStepCacheHitRate < thresholds.multiStepCacheHitRateMin
  ) {
    alerts.push({
      code: HARNESS_ALERT_CODES.MULTI_STEP_CACHE_HIT_LOW,
      metric: 'multiStepCacheHitRate',
      executor: metrics.executor,
      observed: metrics.multiStepCacheHitRate,
      threshold: thresholds.multiStepCacheHitRateMin,
      comparator: '<',
      sampleCount: metrics.turnCount
    })
  }
  if (metrics.warmPoolHitRate !== null && metrics.warmPoolHitRate < thresholds.warmPoolHitRateMin) {
    alerts.push({
      code: HARNESS_ALERT_CODES.WARM_POOL_HIT_RATE_LOW,
      metric: 'warmPoolHitRate',
      executor: metrics.executor,
      observed: metrics.warmPoolHitRate,
      threshold: thresholds.warmPoolHitRateMin,
      comparator: '<',
      sampleCount: metrics.turnCount
    })
  }
  if (metrics.toolErrorRate !== null && metrics.toolErrorRate > thresholds.toolErrorRateMax) {
    alerts.push({
      code: HARNESS_ALERT_CODES.TOOL_ERROR_RATE_HIGH,
      metric: 'toolErrorRate',
      executor: metrics.executor,
      observed: metrics.toolErrorRate,
      threshold: thresholds.toolErrorRateMax,
      comparator: '>',
      sampleCount: metrics.toolCallCount
    })
  }
  if (metrics.mainLoopLagP95Ms !== null && metrics.mainLoopLagP95Ms > thresholds.mainLoopLagP95Ms) {
    alerts.push({
      code: HARNESS_ALERT_CODES.MAIN_LOOP_LAG_P95_HIGH,
      metric: 'mainLoopLagMaxMsP95',
      executor: metrics.executor,
      observed: metrics.mainLoopLagP95Ms,
      threshold: thresholds.mainLoopLagP95Ms,
      comparator: '>',
      sampleCount: metrics.turnCount
    })
  }
  return alerts
}

/**
 * Verifies an NDJSON trace payload contains zero user paths, secrets, emails, or free-text keys.
 */
export function assertZeroPiiNdjson(ndjson: string): void {
  for (const { name, pattern } of PII_FORBIDDEN_PATTERNS) {
    if (pattern.test(ndjson)) {
      throw new Error(`TRACE_EXPORT_PII_DETECTED:${name}`)
    }
  }
  for (const line of ndjson.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    for (const key of Object.keys(parsed)) {
      if (FORBIDDEN_TRACE_FIELDS.has(key)) {
        throw new Error(`TRACE_EXPORT_FORBIDDEN_FIELD:${key}`)
      }
    }
  }
}

function toDiagnosticRow(trace: TurnWaterfallTrace): TurnDiagnosticRow {
  const summary = computeTurnSummary(trace)
  return {
    turnId: trace.turnId,
    conversationIdHash: trace.conversationIdHash,
    executor: trace.executor,
    provider: trace.provider,
    model: trace.model,
    status: trace.status,
    startedAt: trace.startedAt,
    totalMs: trace.totalMs,
    contextPrepMs: trace.contextPrepMs,
    runtimeReadyMs: trace.runtimeReadyMs,
    ttftMs: trace.ttftMs,
    llmRequestMs: summary.llmRequestMs,
    toolExecMs: summary.toolExecMs,
    interStepGapMaxMs: summary.interStepGapMaxMs,
    mainLoopLagMaxMs: trace.mainLoopLagMaxMs,
    warmPoolHit: trace.warmPoolHit,
    multiStepCacheHitRatio: summary.multiStepCacheHitRatio,
    toolCalls: summary.toolCalls,
    toolErrors: summary.toolErrors,
    bottlenecks: diagnoseTurnBottlenecks(trace)
  }
}

export class TurnWaterfallDiagnosticsService {
  private readonly getTracesFn: (limit?: number) => TurnWaterfallTrace[]
  private readonly errorService: Pick<OperationalErrorService, 'report'>
  private readonly now: () => number
  private readonly alertDedupeWindowMs: number
  private readonly lastReportedAt = new Map<string, number>()

  constructor(options: TurnWaterfallDiagnosticsOptions = {}) {
    this.getTracesFn = options.getTraces ?? getRecentTurnTraces
    this.errorService = options.errorService ?? operationalErrorService
    this.now = options.now ?? Date.now
    this.alertDedupeWindowMs = options.alertDedupeWindowMs ?? DEFAULT_ALERT_DEDUPE_WINDOW_MS
  }

  getSnapshot(
    options: { limit?: number; executor?: string } = {},
    caller?: DiagnosticsCallerContext
  ): TurnWaterfallDiagnosticsSnapshot {
    assertHostDiagnosticsCaller(caller)
    const rawTraces = this.getTracesFn(options.limit)
    const filtered = options.executor
      ? rawTraces.filter((trace) => trace.executor === options.executor)
      : rawTraces

    const overall = aggregateExecutorMetrics(options.executor ?? 'all', filtered)
    const grouped = new Map<string, TurnWaterfallTrace[]>()
    for (const trace of filtered) {
      const bucket = grouped.get(trace.executor) ?? []
      bucket.push(trace)
      grouped.set(trace.executor, bucket)
    }

    const byExecutor = Array.from(grouped.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([executor, traces]) => aggregateExecutorMetrics(executor, traces))

    const activeAlerts = evaluateWaterfallThresholds(overall)

    return {
      schemaVersion: TURN_TRACE_SCHEMA_VERSION,
      generatedAt: this.now(),
      sampleCount: filtered.length,
      thresholds: HARNESS_DIAGNOSTIC_THRESHOLDS,
      overall,
      byExecutor,
      activeAlerts,
      recentTurns: filtered.slice(-50).reverse().map(toDiagnosticRow)
    }
  }

  evaluateAndReportThresholds(
    tracesOverride?: readonly TurnWaterfallTrace[],
    executorLabel = 'all'
  ): {
    alerts: HarnessThresholdAlert[]
    reportedCodes: string[]
    suppressedCodes: string[]
  } {
    const traces = tracesOverride ?? this.getTracesFn()
    const metrics = aggregateExecutorMetrics(executorLabel, traces)
    const alerts = evaluateWaterfallThresholds(metrics)
    const now = this.now()
    const reportedCodes: string[] = []
    const suppressedCodes: string[] = []

    for (const alert of alerts) {
      const dedupeKey = `${alert.executor}:${alert.code}`
      const last = this.lastReportedAt.get(dedupeKey)
      if (last !== undefined && now - last < this.alertDedupeWindowMs) {
        suppressedCodes.push(alert.code)
        continue
      }
      this.lastReportedAt.set(dedupeKey, now)
      const context: Record<string, OperationalErrorContextValue> = {
        executor: alert.executor,
        metric: alert.metric,
        observed: alert.observed,
        threshold: alert.threshold,
        sampleCount: alert.sampleCount
      }
      this.errorService.report({
        domain: 'agent-harness',
        operation: 'turn-waterfall-diagnostics',
        code: alert.code,
        severity: 'warning',
        retryable: false,
        userImpact: 'degraded',
        publicMessage: `Agent harness threshold exceeded (${alert.code})`,
        dedupeWindowMs: this.alertDedupeWindowMs,
        captureDetail: false,
        error: new Error(alert.code),
        context
      })
      reportedCodes.push(alert.code)
    }

    return { alerts, reportedCodes, suppressedCodes }
  }

  exportAnonymizedNdjson(
    options: { limit?: number; executor?: string } = {},
    caller?: DiagnosticsCallerContext
  ): AnonymizedTraceExportResult {
    assertHostDiagnosticsCaller(caller)
    const rawTraces = this.getTracesFn(options.limit)
    const filtered = options.executor
      ? rawTraces.filter((trace) => trace.executor === options.executor)
      : rawTraces
    const lines = filtered.map((trace) => JSON.stringify(trace))
    const ndjson = lines.length > 0 ? `${lines.join('\n')}\n` : ''
    assertZeroPiiNdjson(ndjson)
    return {
      schemaVersion: TURN_TRACE_SCHEMA_VERSION,
      ndjson,
      lineCount: lines.length,
      bytes: Buffer.byteLength(ndjson, 'utf8'),
      verifiedZeroPii: true
    }
  }

  resetAlertState(): void {
    this.lastReportedAt.clear()
  }
}

export const turnWaterfallDiagnosticsService = new TurnWaterfallDiagnosticsService()
