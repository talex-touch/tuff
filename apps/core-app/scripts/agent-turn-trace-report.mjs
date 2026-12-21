#!/usr/bin/env node
/**
 * Agent turn waterfall trace report.
 *
 *   node apps/core-app/scripts/agent-turn-trace-report.mjs <trace.jsonl> \
 *     [--baseline <base.jsonl>] [--json] [--markdown] [--out <file>]
 *
 * Reads NDJSON written by `turn-waterfall-trace.ts` (set `TUFF_TURN_TRACE_FILE` before launching
 * CoreApp), computes latency percentiles, cache / warm-pool / tool health rates, a per-executor
 * breakdown and actionable bottleneck warnings, and — with `--baseline` — regression deltas.
 *
 * Self-contained (no dependencies). Traces carry no prompt/assistant/tool text by construction;
 * this report only ever reads numeric fields, enums and sanitized identifiers.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const SUPPORTED_SCHEMA_VERSION = 1

export const LATENCY_METRICS = Object.freeze([
  'contextPrepMs',
  'runtimeReadyMs',
  'ttftMs',
  'interStepGapMs',
  'totalMs',
  'persistMaxMs',
  'mainLoopLagMaxMs'
])

export const THRESHOLDS = Object.freeze({
  interStepGapP95Ms: 80,
  multiStepCacheHitRate: 0.7,
  warmPoolHitRate: 0.9,
  toolErrorRate: 0.15,
  truncatedToolRate: 0.1,
  mainLoopLagP95Ms: 50,
  contextPrepP95Ms: 500,
  runtimeReadyP95Ms: 1500,
  ttftP95Ms: 3000,
  persistMaxP95Ms: 100
})

/** A candidate is a regression when a "lower is better" percentile grows past both bounds. */
export const REGRESSION_TOLERANCE = Object.freeze({ relative: 0.1, absoluteMs: 5, rate: 0.05 })

const isNum = (value) => typeof value === 'number' && Number.isFinite(value)

/** Parses NDJSON text, skipping blank, malformed and unsupported-schema lines (counted). */
export function parseTraceLines(text) {
  const traces = []
  let malformed = 0
  let unsupported = 0
  let blank = 0
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      blank += 1
      continue
    }
    let value
    try {
      value = JSON.parse(line)
    } catch {
      malformed += 1
      continue
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      malformed += 1
      continue
    }
    if (value.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
      unsupported += 1
      continue
    }
    traces.push(normalizeTrace(value))
  }
  return { traces, malformed, unsupported, blank }
}

function normalizeTrace(value) {
  const steps = Array.isArray(value.steps)
    ? value.steps
        .filter((step) => step && typeof step === 'object')
        .map((step) => ({
          step: isNum(step.step) ? step.step : 0,
          llmRequestMs: isNum(step.llmRequestMs) ? step.llmRequestMs : null,
          interStepGapMs: isNum(step.interStepGapMs) ? step.interStepGapMs : null,
          promptTokens: isNum(step.promptTokens) ? Math.max(0, step.promptTokens) : 0,
          cacheReadTokens: isNum(step.cacheReadTokens) ? Math.max(0, step.cacheReadTokens) : 0,
          toolCalls: Array.isArray(step.toolCalls)
            ? step.toolCalls
                .filter((tool) => tool && typeof tool === 'object')
                .map((tool) => ({
                  isError: tool.isError === true,
                  truncated: tool.truncated === true
                }))
            : []
        }))
    : []
  return {
    executor: typeof value.executor === 'string' && value.executor ? value.executor : 'unknown',
    status: typeof value.status === 'string' ? value.status : 'unknown',
    contextPrepMs: isNum(value.contextPrepMs) ? value.contextPrepMs : null,
    runtimeReadyMs: isNum(value.runtimeReadyMs) ? value.runtimeReadyMs : null,
    ttftMs: isNum(value.ttftMs) ? value.ttftMs : null,
    totalMs: isNum(value.totalMs) ? value.totalMs : null,
    persistMaxMs: isNum(value.persistMaxMs) ? value.persistMaxMs : null,
    mainLoopLagMaxMs: isNum(value.mainLoopLagMaxMs) ? value.mainLoopLagMaxMs : null,
    warmPoolHit: typeof value.warmPoolHit === 'boolean' ? value.warmPoolHit : null,
    steps
  }
}

/** Nearest-rank percentile on a numeric array (p in [0, 100]); null for empty input. */
export function percentile(values, p) {
  return percentileOfSorted(
    values.filter(isNum).sort((a, b) => a - b),
    p
  )
}

function percentileOfSorted(sorted, p) {
  if (sorted.length === 0) return null
  if (p <= 0) return sorted[0]
  if (p >= 100) return sorted[sorted.length - 1]
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]
}

/** Sorts once; no argument spreading, so arbitrarily large sample sets are safe. */
export function distribution(values) {
  const sorted = values.filter(isNum).sort((a, b) => a - b)
  return {
    count: sorted.length,
    p50: percentileOfSorted(sorted, 50),
    p95: percentileOfSorted(sorted, 95),
    p99: percentileOfSorted(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : null
  }
}

/** Same rule as `computeCacheHitRatio` in turn-waterfall-trace.ts. */
export function cacheRatio(promptTokens, cacheReadTokens) {
  if (promptTokens <= 0 && cacheReadTokens <= 0) return null
  return cacheReadTokens <= promptTokens
    ? cacheReadTokens / promptTokens
    : cacheReadTokens / (promptTokens + cacheReadTokens)
}

const rate = (numerator, denominator) => (denominator > 0 ? numerator / denominator : null)

/** Aggregates a set of normalized traces into the report metric block. */
export function computeMetrics(traces) {
  const latencies = Object.fromEntries(LATENCY_METRICS.map((metric) => [metric, []]))
  let warmKnown = 0
  let warmHits = 0
  let prompt = 0
  let cache = 0
  let multiPrompt = 0
  let multiCache = 0
  let toolCalls = 0
  let toolErrors = 0
  let truncated = 0
  let modelSteps = 0
  const statusCounts = {}
  for (const trace of traces) {
    statusCounts[trace.status] = (statusCounts[trace.status] ?? 0) + 1
    for (const metric of LATENCY_METRICS) {
      if (metric !== 'interStepGapMs') latencies[metric].push(trace[metric])
    }
    if (trace.warmPoolHit !== null) {
      warmKnown += 1
      if (trace.warmPoolHit) warmHits += 1
    }
    modelSteps += trace.steps.length
    for (const step of trace.steps) {
      if (step.interStepGapMs !== null) latencies.interStepGapMs.push(step.interStepGapMs)
      prompt += step.promptTokens
      cache += step.cacheReadTokens
      if (step.step >= 2) {
        multiPrompt += step.promptTokens
        multiCache += step.cacheReadTokens
      }
      for (const tool of step.toolCalls) {
        toolCalls += 1
        if (tool.isError) toolErrors += 1
        if (tool.truncated) truncated += 1
      }
    }
  }
  return {
    turns: traces.length,
    statusCounts,
    latency: Object.fromEntries(
      LATENCY_METRICS.map((metric) => [metric, distribution(latencies[metric])])
    ),
    warmPoolHitRate: rate(warmHits, warmKnown),
    cacheHitRate: cacheRatio(prompt, cache),
    multiStepCacheHitRate: cacheRatio(multiPrompt, multiCache),
    toolErrorRate: rate(toolErrors, toolCalls),
    truncatedToolRate: rate(truncated, toolCalls),
    avgModelSteps: rate(modelSteps, traces.length),
    avgToolCalls: rate(toolCalls, traces.length),
    toolCalls
  }
}

/** Actionable warnings with the concrete threshold each one crossed. */
export function diagnose(metrics, thresholds = THRESHOLDS) {
  const warnings = []
  const above = (code, value, threshold, advice) => {
    if (isNum(value) && value > threshold) warnings.push({ code, value, threshold, advice })
  }
  const below = (code, value, threshold, advice) => {
    if (isNum(value) && value < threshold) warnings.push({ code, value, threshold, advice })
  }
  const l = metrics.latency
  above(
    'INTER_STEP_GAP_P95_HIGH',
    l.interStepGapMs.p95,
    thresholds.interStepGapP95Ms,
    'Host/worker loop overhead between model steps: check tool result persistence, onRecord awaits and IPC round trips.'
  )
  below(
    'MULTI_STEP_CACHE_LOW',
    metrics.multiStepCacheHitRate,
    thresholds.multiStepCacheHitRate,
    'Prompt cache misses on follow-up steps: keep system prompt/tool schema byte-stable and avoid reordering history.'
  )
  below(
    'WARM_POOL_HIT_LOW',
    metrics.warmPoolHitRate,
    thresholds.warmPoolHitRate,
    'Cold runtime starts: pre-warm the Pi worker / CLI client pool and check idle-TTL evictions.'
  )
  above(
    'TOOL_ERROR_RATE_HIGH',
    metrics.toolErrorRate,
    thresholds.toolErrorRate,
    'Tool calls failing often: inspect error codes per tool and tighten tool schemas/descriptions.'
  )
  above(
    'TRUNCATED_TOOL_RATE_HIGH',
    metrics.truncatedToolRate,
    thresholds.truncatedToolRate,
    'Tool outputs hit the size cap: add pagination/filters so models do not re-request truncated data.'
  )
  above(
    'MAIN_LOOP_LAG_HIGH',
    l.mainLoopLagMaxMs.p95,
    thresholds.mainLoopLagP95Ms,
    'Main-process event loop stalled during turns: look for synchronous work on the streaming path.'
  )
  above(
    'CONTEXT_PREP_SLOW',
    l.contextPrepMs.p95,
    thresholds.contextPrepP95Ms,
    'Context preparation is slow: profile retrieval/packaging in intelligence-context-execution.'
  )
  above(
    'RUNTIME_READY_SLOW',
    l.runtimeReadyMs.p95,
    thresholds.runtimeReadyP95Ms,
    'Runtime readiness is slow: driver resolution, worker fork or CLI handshake dominates first token.'
  )
  above(
    'TTFT_SLOW',
    l.ttftMs.p95,
    thresholds.ttftP95Ms,
    'Time to first token is slow: compare with runtimeReadyMs/contextPrepMs to locate the stage.'
  )
  above(
    'PERSIST_FLUSH_SLOW',
    l.persistMaxMs.p95,
    thresholds.persistMaxP95Ms,
    'Message persistence flushes are slow: check SQLite write contention on the conversation DB.'
  )
  return warnings
}

function regressionFor(metric, base, candidate, higherIsWorse = true) {
  if (!isNum(base) || !isNum(candidate)) return null
  const delta = candidate - base
  const relative = base !== 0 ? delta / Math.abs(base) : null
  return { metric, base, candidate, delta, relative, higherIsWorse }
}

/** Baseline-vs-candidate deltas; `regressions` lists only changes beyond tolerance. */
export function compareMetrics(base, candidate, tolerance = REGRESSION_TOLERANCE) {
  const deltas = []
  for (const metric of LATENCY_METRICS) {
    for (const p of ['p50', 'p95', 'p99']) {
      const entry = regressionFor(
        `${metric}.${p}`,
        base.latency[metric][p],
        candidate.latency[metric][p]
      )
      if (entry) deltas.push(entry)
    }
  }
  for (const [metric, higherIsWorse] of [
    ['warmPoolHitRate', false],
    ['cacheHitRate', false],
    ['multiStepCacheHitRate', false],
    ['toolErrorRate', true],
    ['truncatedToolRate', true],
    ['avgModelSteps', true],
    ['avgToolCalls', true]
  ]) {
    const entry = regressionFor(metric, base[metric], candidate[metric], higherIsWorse)
    if (entry) deltas.push(entry)
  }
  const regressions = deltas.filter((entry) => {
    const worse = entry.higherIsWorse ? entry.delta : -entry.delta
    if (worse <= 0) return false
    if (entry.metric.includes('.')) {
      return (
        worse > tolerance.absoluteMs &&
        (entry.relative === null || Math.abs(entry.relative) > tolerance.relative)
      )
    }
    if (entry.metric.startsWith('avg')) {
      return entry.relative === null || Math.abs(entry.relative) > tolerance.relative
    }
    return worse > tolerance.rate
  })
  return { deltas, regressions }
}

/** Full report for one trace set (plus optional baseline). */
export function buildReport(parsed, baselineParsed) {
  const metrics = computeMetrics(parsed.traces)
  const byExecutor = {}
  const groups = new Map()
  for (const trace of parsed.traces) {
    const list = groups.get(trace.executor) ?? []
    list.push(trace)
    groups.set(trace.executor, list)
  }
  for (const [executor, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    byExecutor[executor] = computeMetrics(list)
  }
  const report = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    input: {
      turns: parsed.traces.length,
      malformedLines: parsed.malformed,
      unsupportedLines: parsed.unsupported
    },
    metrics,
    byExecutor,
    warnings: diagnose(metrics),
    thresholds: THRESHOLDS
  }
  if (baselineParsed) {
    const baseMetrics = computeMetrics(baselineParsed.traces)
    report.baseline = {
      input: {
        turns: baselineParsed.traces.length,
        malformedLines: baselineParsed.malformed,
        unsupportedLines: baselineParsed.unsupported
      },
      metrics: baseMetrics,
      comparison: compareMetrics(baseMetrics, metrics)
    }
  }
  return report
}

const fmtMs = (value) => (isNum(value) ? `${Math.round(value)}ms` : '–')
const fmtRate = (value) => (isNum(value) ? `${(value * 100).toFixed(1)}%` : '–')
const fmtNum = (value) => (isNum(value) ? value.toFixed(2) : '–')
const fmtDelta = (entry) => {
  const isRate = !entry.metric.includes('.') && !entry.metric.startsWith('avg')
  const sign = entry.delta > 0 ? '+' : ''
  const abs = isRate
    ? `${sign}${(entry.delta * 100).toFixed(1)}pp`
    : entry.metric.startsWith('avg')
      ? `${sign}${entry.delta.toFixed(2)}`
      : `${sign}${Math.round(entry.delta)}ms`
  const rel = isNum(entry.relative) ? ` (${sign}${(entry.relative * 100).toFixed(1)}%)` : ''
  return `${abs}${rel}`
}

export function renderMarkdown(report) {
  const out = []
  const m = report.metrics
  out.push('# Agent Turn Waterfall Report', '')
  out.push(
    `Turns: **${report.input.turns}** · malformed lines: ${report.input.malformedLines} · unsupported schema: ${report.input.unsupportedLines}`,
    ''
  )
  out.push(
    '## Latency',
    '',
    '| Metric | n | P50 | P95 | P99 | Max |',
    '| --- | ---: | ---: | ---: | ---: | ---: |'
  )
  for (const metric of LATENCY_METRICS) {
    const d = m.latency[metric]
    out.push(
      `| ${metric} | ${d.count} | ${fmtMs(d.p50)} | ${fmtMs(d.p95)} | ${fmtMs(d.p99)} | ${fmtMs(d.max)} |`
    )
  }
  out.push('', '## Rates', '', '| Metric | Value |', '| --- | ---: |')
  out.push(`| warmPoolHitRate | ${fmtRate(m.warmPoolHitRate)} |`)
  out.push(`| cacheHitRate | ${fmtRate(m.cacheHitRate)} |`)
  out.push(`| multiStepCacheHitRate (step ≥ 2) | ${fmtRate(m.multiStepCacheHitRate)} |`)
  out.push(`| toolErrorRate | ${fmtRate(m.toolErrorRate)} |`)
  out.push(`| truncatedToolRate | ${fmtRate(m.truncatedToolRate)} |`)
  out.push(`| avg modelSteps | ${fmtNum(m.avgModelSteps)} |`)
  out.push(`| avg toolCalls | ${fmtNum(m.avgToolCalls)} |`)
  out.push('', '## By executor', '')
  out.push(
    '| Executor | Turns | TTFT P95 | Total P95 | Gap P95 | Warm pool | Cache (multi-step) | Tool errors |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  )
  for (const [executor, e] of Object.entries(report.byExecutor)) {
    out.push(
      `| ${executor} | ${e.turns} | ${fmtMs(e.latency.ttftMs.p95)} | ${fmtMs(e.latency.totalMs.p95)} | ${fmtMs(e.latency.interStepGapMs.p95)} | ${fmtRate(e.warmPoolHitRate)} | ${fmtRate(e.multiStepCacheHitRate)} | ${fmtRate(e.toolErrorRate)} |`
    )
  }
  out.push('', '## Bottlenecks', '')
  if (report.warnings.length === 0) out.push('No thresholds crossed.')
  for (const w of report.warnings) {
    const isRate = w.threshold <= 1
    const value = isRate ? fmtRate(w.value) : fmtMs(w.value)
    const threshold = isRate ? fmtRate(w.threshold) : fmtMs(w.threshold)
    out.push(`- **${w.code}**: ${value} (threshold ${threshold}) — ${w.advice}`)
  }
  if (report.baseline) {
    const { comparison } = report.baseline
    out.push('', `## Baseline comparison (baseline turns: ${report.baseline.input.turns})`, '')
    if (comparison.regressions.length === 0) out.push('No regressions beyond tolerance.')
    else {
      out.push('| Regression | Baseline | Candidate | Delta |', '| --- | ---: | ---: | ---: |')
      for (const entry of comparison.regressions) {
        const isRate = !entry.metric.includes('.') && !entry.metric.startsWith('avg')
        const f = isRate ? fmtRate : entry.metric.startsWith('avg') ? fmtNum : fmtMs
        out.push(
          `| ${entry.metric} | ${f(entry.base)} | ${f(entry.candidate)} | ${fmtDelta(entry)} |`
        )
      }
    }
  }
  return `${out.join('\n')}\n`
}

export function renderText(report) {
  const out = []
  const m = report.metrics
  out.push(
    `Agent turn waterfall: ${report.input.turns} turns (malformed ${report.input.malformedLines}, unsupported ${report.input.unsupportedLines})`
  )
  for (const metric of LATENCY_METRICS) {
    const d = m.latency[metric]
    out.push(
      `  ${metric.padEnd(18)} n=${String(d.count).padStart(4)}  p50=${fmtMs(d.p50).padStart(8)}  p95=${fmtMs(d.p95).padStart(8)}  p99=${fmtMs(d.p99).padStart(8)}`
    )
  }
  out.push(
    `  warmPoolHitRate=${fmtRate(m.warmPoolHitRate)} cacheHitRate=${fmtRate(m.cacheHitRate)} multiStepCacheHitRate=${fmtRate(m.multiStepCacheHitRate)}`,
    `  toolErrorRate=${fmtRate(m.toolErrorRate)} truncatedToolRate=${fmtRate(m.truncatedToolRate)} avgModelSteps=${fmtNum(m.avgModelSteps)} avgToolCalls=${fmtNum(m.avgToolCalls)}`
  )
  for (const [executor, e] of Object.entries(report.byExecutor)) {
    out.push(
      `  [${executor}] turns=${e.turns} ttftP95=${fmtMs(e.latency.ttftMs.p95)} totalP95=${fmtMs(e.latency.totalMs.p95)} warm=${fmtRate(e.warmPoolHitRate)} toolErr=${fmtRate(e.toolErrorRate)}`
    )
  }
  if (report.warnings.length === 0) out.push('No bottleneck thresholds crossed.')
  for (const w of report.warnings) {
    out.push(`WARN ${w.code}: value=${fmtNum(w.value)} threshold=${w.threshold} — ${w.advice}`)
  }
  if (report.baseline) {
    const { regressions } = report.baseline.comparison
    out.push(`Baseline: ${report.baseline.input.turns} turns, ${regressions.length} regression(s)`)
    for (const entry of regressions) out.push(`REGRESSION ${entry.metric}: ${fmtDelta(entry)}`)
  }
  return `${out.join('\n')}\n`
}

export function parseArgs(argv) {
  const options = { input: null, baseline: null, json: false, markdown: false, out: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--markdown' || arg === '--md') options.markdown = true
    else if (arg === '--baseline') options.baseline = argv[++i] ?? null
    else if (arg === '--out') options.out = argv[++i] ?? null
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`)
    else if (!options.input) options.input = arg
    else throw new Error(`Unexpected argument: ${arg}`)
  }
  return options
}

const USAGE =
  'Usage: node apps/core-app/scripts/agent-turn-trace-report.mjs <trace.jsonl> [--baseline <base.jsonl>] [--json] [--markdown] [--out <file>]\n'

export function main(argv = process.argv.slice(2), io = {}) {
  const read = io.readFile ?? ((file) => readFileSync(file, 'utf8'))
  const write = io.writeFile ?? ((file, data) => writeFileSync(file, data, 'utf8'))
  const stdout = io.stdout ?? ((data) => process.stdout.write(data))
  const stderr = io.stderr ?? ((data) => process.stderr.write(data))
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    stderr(`${error.message}\n${USAGE}`)
    return 2
  }
  if (options.help) {
    stdout(USAGE)
    return 0
  }
  if (!options.input) {
    stderr(USAGE)
    return 2
  }
  let report
  try {
    const parsed = parseTraceLines(read(options.input))
    const baseline = options.baseline ? parseTraceLines(read(options.baseline)) : undefined
    report = buildReport(parsed, baseline)
  } catch (error) {
    stderr(`Failed to read trace input: ${error.code ?? error.message}\n`)
    return 1
  }
  const output = options.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : options.markdown
      ? renderMarkdown(report)
      : renderText(report)
  if (options.out) write(options.out, output)
  else stdout(output)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
