import type {
  BenchmarkReport,
  BenchmarkTask,
  HarnessAdapter,
  HarnessSummary,
  HarnessTax,
  RegressionFinding,
  ReportComparison,
  TrialTraceMetrics,
} from './types'
import process from 'node:process'

/**
 * Turns trials into the numbers a harness comparison is read by.
 *
 * - pass@1 = mean over tasks of c/n; pass@k and pass^k use the unbiased estimators
 *   (Chen et al. 2021): pass@k = 1 − C(n−c, k)/C(n, k) (at least one of k passes) and
 *   pass^k = C(c, k)/C(n, k) (all k pass — the reliability a user feels), with k = n.
 * - Cost per pass = Σ cost / Σ passes: what one solved task costs, retries and failures included.
 * - Harness Tax = a harness's cost (tokens, time) per pass relative to the baseline harness on the
 *   same tasks and model; a multiplier of 3 means the harness spends 3× to deliver the same result.
 * - Pareto frontier: a harness is dominated when another one is at least as good on both axes and
 *   strictly better on one — (higher pass@1, lower cost per pass) and (higher pass@1, lower median
 *   wall clock). A harness that passes nothing is never on a frontier.
 */

export function binomial(n: number, k: number): number {
  if (k < 0 || k > n)
    return 0
  let result = 1
  for (let index = 1; index <= k; index++) result = (result * (n - k + index)) / index
  return result
}

/** Unbiased pass@k for one task with n trials and c passes. */
export function passAtK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0)
    return 0
  const kk = Math.min(k, n)
  if (n - c < kk)
    return 1
  return 1 - binomial(n - c, kk) / binomial(n, kk)
}

/** Unbiased pass^k for one task: the probability that k trials drawn from n all passed. */
export function passPowK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0)
    return 0
  const kk = Math.min(k, n)
  return binomial(c, kk) / binomial(n, kk)
}

/** Nearest-rank percentile on a copy; 0 for an empty list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0)
    return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank]!
}

export function median(values: readonly number[]): number {
  if (values.length === 0)
    return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

function ratio(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator === 0)
    return null
  return numerator / denominator
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

export interface HarnessInfo {
  id: string
  label: string
  kind: HarnessAdapter['kind']
  model?: string
  unavailableReason?: string
}

/** Aggregates one harness's trials. Pareto flags and Harness Tax are filled in by {@link summarizeAll}. */
export function summarizeHarness(info: HarnessInfo, trials: readonly TrialTraceMetrics[]): HarnessSummary {
  const byTask = new Map<string, TrialTraceMetrics[]>()
  for (const trial of trials) {
    const list = byTask.get(trial.taskId) ?? []
    list.push(trial)
    byTask.set(trial.taskId, list)
  }
  const k = Math.max(0, ...[...byTask.values()].map(list => list.length))
  let passAt1Total = 0
  let passAtKTotal = 0
  let passPowKTotal = 0
  for (const list of byTask.values()) {
    const n = list.length
    const c = list.filter(trial => trial.passed).length
    passAt1Total += n ? c / n : 0
    passAtKTotal += passAtK(n, c, k)
    passPowKTotal += passPowK(n, c, k)
  }
  const tasks = byTask.size
  const passes = trials.filter(trial => trial.passed).length
  const costKnown = trials.length > 0 && trials.every(trial => trial.costUsd !== null)
  const totalCostUsd = costKnown ? sum(trials.map(trial => trial.costUsd ?? 0)) : null
  const promptTokens = sum(trials.map(trial => trial.promptTokens))
  const completionTokens = sum(trials.map(trial => trial.completionTokens))
  const cacheReadTokens = sum(trials.map(trial => trial.cacheReadTokens))
  const toolCalls = sum(trials.map(trial => trial.toolCalls))
  const toolErrors = sum(trials.map(trial => trial.toolErrors))
  const ttfts = trials.flatMap(trial => (trial.ttftMs === null ? [] : [trial.ttftMs]))
  const gaps = trials.flatMap(trial =>
    trial.interStepGapP95Ms === null ? [] : [trial.interStepGapP95Ms],
  )
  const wallClocks = trials.map(trial => trial.wallClockMs)
  const count = trials.length || 1
  return {
    harnessId: info.id,
    label: info.label,
    kind: info.kind,
    ...(info.model ? { model: info.model } : {}),
    tasks,
    trials: trials.length,
    passes,
    k,
    passAt1: tasks ? passAt1Total / tasks : 0,
    passAtK: tasks ? passAtKTotal / tasks : 0,
    passPowK: tasks ? passPowKTotal / tasks : 0,
    totalCostUsd,
    costPerPassUsd: passes > 0 ? ratio(totalCostUsd, passes) : null,
    avgCostPerTrialUsd: trials.length ? ratio(totalCostUsd, trials.length) : null,
    medianWallClockMs: median(wallClocks),
    p95WallClockMs: percentile(wallClocks, 95),
    medianTtftMs: ttfts.length ? median(ttfts) : null,
    interStepGapP95Ms: gaps.length ? percentile(gaps, 95) : null,
    avgSteps: sum(trials.map(trial => trial.modelSteps)) / count,
    avgToolCalls: toolCalls / count,
    toolErrorRate: toolCalls ? toolErrors / toolCalls : 0,
    cacheHitRate: promptTokens ? cacheReadTokens / promptTokens : null,
    avgPromptTokens: promptTokens / count,
    avgCompletionTokens: completionTokens / count,
    tokensPerPass: passes ? (promptTokens + completionTokens) / passes : null,
    paretoOptimal: false,
    paretoOptimalTime: false,
    dominatedBy: [],
    harnessTax: null,
    ...(info.unavailableReason ? { unavailableReason: info.unavailableReason } : {}),
    simulated: trials.length > 0 && trials.every(trial => trial.simulated),
  }
}

interface ParetoPoint {
  id: string
  quality: number
  cost: number
}

/** Ids of the non-dominated points (maximize quality, minimize cost). */
export function paretoFrontier(points: readonly ParetoPoint[]): Set<string> {
  const frontier = new Set<string>()
  for (const point of points) {
    const dominated = points.some(other => dominates(other, point))
    if (!dominated)
      frontier.add(point.id)
  }
  return frontier
}

export function dominates(a: ParetoPoint, b: ParetoPoint): boolean {
  if (a.id === b.id)
    return false
  return a.quality >= b.quality && a.cost <= b.cost && (a.quality > b.quality || a.cost < b.cost)
}

function costPoint(summary: HarnessSummary): ParetoPoint | null {
  if (summary.passes === 0 || summary.costPerPassUsd === null)
    return null
  return { id: summary.harnessId, quality: summary.passAt1, cost: summary.costPerPassUsd }
}

function timePoint(summary: HarnessSummary): ParetoPoint | null {
  if (summary.passes === 0)
    return null
  return { id: summary.harnessId, quality: summary.passAt1, cost: summary.medianWallClockMs }
}

export function computeHarnessTax(summary: HarnessSummary, baseline: HarnessSummary): HarnessTax {
  return {
    baselineHarnessId: baseline.harnessId,
    costMultiplier: ratio(summary.costPerPassUsd, baseline.costPerPassUsd),
    tokenMultiplier: ratio(summary.tokensPerPass, baseline.tokensPerPass),
    timeMultiplier: ratio(summary.medianWallClockMs || null, baseline.medianWallClockMs || null),
    passDelta: summary.passAt1 - baseline.passAt1,
  }
}

/**
 * The baseline harness for Harness Tax: the requested one, else the first listed harness that
 * passed anything (a harness that never passes has no cost per pass to compare against).
 */
export function pickBaseline(summaries: readonly HarnessSummary[], requested?: string): HarnessSummary | null {
  if (requested) {
    const found = summaries.find(summary => summary.harnessId === requested)
    if (!found)
      throw new Error(`Unknown baseline harness: ${requested}`)
    return found
  }
  return summaries.find(summary => summary.passes > 0) ?? null
}

export function summarizeAll(
  infos: readonly HarnessInfo[],
  trials: readonly TrialTraceMetrics[],
  options: { baselineHarnessId?: string } = {},
): { summaries: HarnessSummary[], baseline: HarnessSummary | null, pareto: BenchmarkReport['pareto'] } {
  const summaries = infos.map(info =>
    summarizeHarness(
      info,
      trials.filter(trial => trial.harnessId === info.id),
    ),
  )
  const costPoints = summaries.flatMap((summary) => {
    const point = costPoint(summary)
    return point ? [point] : []
  })
  const timePoints = summaries.flatMap((summary) => {
    const point = timePoint(summary)
    return point ? [point] : []
  })
  const costFrontier = paretoFrontier(costPoints)
  const timeFrontier = paretoFrontier(timePoints)
  for (const summary of summaries) {
    summary.paretoOptimal = costFrontier.has(summary.harnessId)
    summary.paretoOptimalTime = timeFrontier.has(summary.harnessId)
    const self = costPoint(summary)
    summary.dominatedBy = self
      ? costPoints.filter(other => dominates(other, self)).map(other => other.id)
      : costPoints.map(other => other.id)
  }
  const baseline = pickBaseline(summaries, options.baselineHarnessId)
  if (baseline) {
    for (const summary of summaries) summary.harnessTax = computeHarnessTax(summary, baseline)
  }
  return {
    summaries,
    baseline,
    pareto: {
      cost: summaries.filter(s => s.paretoOptimal).map(s => s.harnessId),
      time: summaries.filter(s => s.paretoOptimalTime).map(s => s.harnessId),
    },
  }
}

export function buildReport(params: {
  tasks: readonly BenchmarkTask[]
  harnesses: readonly HarnessInfo[]
  trials: readonly TrialTraceMetrics[]
  trialsPerTask: number
  model?: string
  baselineHarnessId?: string
  generatedAt?: Date
}): BenchmarkReport {
  const { summaries, baseline, pareto } = summarizeAll(params.harnesses, params.trials, {
    baselineHarnessId: params.baselineHarnessId,
  })
  const perTask: BenchmarkReport['perTask'] = {}
  for (const task of params.tasks) {
    perTask[task.id] = {}
    for (const harness of params.harnesses) {
      const list = params.trials.filter(t => t.taskId === task.id && t.harnessId === harness.id)
      perTask[task.id]![harness.id] = {
        passes: list.filter(trial => trial.passed).length,
        trials: list.length,
      }
    }
  }
  return {
    schemaVersion: 1,
    kind: 'tuff-agent-harness-benchmark',
    generatedAt: (params.generatedAt ?? new Date()).toISOString(),
    config: {
      harnesses: params.harnesses.map(harness => harness.id),
      ...(params.model ? { model: params.model } : {}),
      trials: params.trialsPerTask,
      taskIds: params.tasks.map(task => task.id),
      baselineHarnessId: baseline?.harnessId ?? null,
    },
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    tasks: params.tasks.map(task => ({
      id: task.id,
      title: task.title,
      category: task.category,
      difficulty: task.difficulty,
    })),
    trials: [...params.trials],
    summaries,
    perTask,
    pareto,
  }
}

/** Regression thresholds for `--compare`: a candidate worse than these is a regression. */
export const REGRESSION_THRESHOLDS = {
  passAt1Drop: 0.05,
  costPerPassIncrease: 0.2,
  medianWallClockIncrease: 0.25,
  cacheHitRateDrop: 0.1,
  toolErrorRateIncrease: 0.1,
} as const

export function compareReports(baseline: BenchmarkReport, candidate: BenchmarkReport): ReportComparison {
  const findings: RegressionFinding[] = []
  for (const current of candidate.summaries) {
    const previous = baseline.summaries.find(summary => summary.harnessId === current.harnessId)
    if (!previous)
      continue
    const push = (
      metric: RegressionFinding['metric'],
      before: number | null,
      after: number | null,
      isRegression: (before: number, after: number) => boolean,
    ): void => {
      const delta = before !== null && after !== null ? after - before : null
      findings.push({
        harnessId: current.harnessId,
        metric,
        baseline: before,
        candidate: after,
        delta,
        regression: before !== null && after !== null ? isRegression(before, after) : before !== null && after === null && metric === 'costPerPassUsd',
      })
    }
    push('passAt1', previous.passAt1, current.passAt1, (b, a) => b - a > REGRESSION_THRESHOLDS.passAt1Drop)
    push('costPerPassUsd', previous.costPerPassUsd, current.costPerPassUsd, (b, a) => b > 0 && (a - b) / b > REGRESSION_THRESHOLDS.costPerPassIncrease)
    push('medianWallClockMs', previous.medianWallClockMs, current.medianWallClockMs, (b, a) => b > 0 && (a - b) / b > REGRESSION_THRESHOLDS.medianWallClockIncrease)
    push('cacheHitRate', previous.cacheHitRate, current.cacheHitRate, (b, a) => b - a > REGRESSION_THRESHOLDS.cacheHitRateDrop)
    push('toolErrorRate', previous.toolErrorRate, current.toolErrorRate, (b, a) => a - b > REGRESSION_THRESHOLDS.toolErrorRateIncrease)
  }
  return { findings, regressions: findings.filter(finding => finding.regression) }
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

export function formatPercent(value: number | null): string {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`
}

export function formatUsd(value: number | null): string {
  if (value === null)
    return '—'
  if (value === 0)
    return '$0'
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(3)}`
}

export function formatMs(value: number | null): string {
  if (value === null)
    return '—'
  return value >= 10_000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`
}

export function formatMultiplier(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(2)}×`
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

export function renderMarkdown(report: BenchmarkReport, comparison?: ReportComparison): string {
  const lines: string[] = []
  const baseline = report.config.baselineHarnessId
  lines.push('# Agent Harness Benchmark')
  lines.push('')
  lines.push(
    `Tasks: ${report.tasks.length} · trials/task: ${report.config.trials} · model: ${report.config.model ?? 'harness default'} · baseline: ${baseline ?? '—'} · ${report.generatedAt}`,
  )
  if (report.summaries.some(summary => summary.simulated)) {
    lines.push('')
    lines.push('> Mock harness traces are simulated (deterministic cost model); pass/fail is still verified on real sandboxes.')
  }
  lines.push('')
  lines.push('## Leaderboard')
  lines.push('')
  lines.push('| Harness | pass@1 | pass^k | Cost/pass | Median time | Avg steps | Tool err | Cache hit | Harness Tax (cost) | Pareto (cost / time) |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |')
  const ranked = [...report.summaries].sort(
    (a, b) => b.passAt1 - a.passAt1 || (a.costPerPassUsd ?? Infinity) - (b.costPerPassUsd ?? Infinity),
  )
  for (const s of ranked) {
    const pareto = `${s.paretoOptimal ? '★' : '·'} / ${s.paretoOptimalTime ? '★' : '·'}`
    const tax = s.harnessTax && s.harnessId !== baseline ? formatMultiplier(s.harnessTax.costMultiplier) : s.harnessId === baseline ? 'baseline' : '—'
    lines.push(
      `| ${escapeCell(s.harnessId)}${s.unavailableReason ? ' (unavailable)' : ''} | ${formatPercent(s.passAt1)} | ${formatPercent(s.passPowK)} | ${formatUsd(s.costPerPassUsd)} | ${formatMs(s.medianWallClockMs)} | ${s.avgSteps.toFixed(1)} | ${formatPercent(s.toolErrorRate)} | ${formatPercent(s.cacheHitRate)} | ${tax} | ${pareto} |`,
    )
  }
  const taxed = report.summaries.filter(s => s.harnessTax && s.harnessId !== baseline)
  if (taxed.length) {
    lines.push('')
    lines.push(`## Harness Tax vs \`${baseline}\``)
    lines.push('')
    lines.push('| Harness | Cost × | Tokens × | Time × | Δ pass@1 | Dominated by |')
    lines.push('| --- | ---: | ---: | ---: | ---: | --- |')
    for (const s of taxed) {
      const tax = s.harnessTax!
      lines.push(
        `| ${escapeCell(s.harnessId)} | ${formatMultiplier(tax.costMultiplier)} | ${formatMultiplier(tax.tokenMultiplier)} | ${formatMultiplier(tax.timeMultiplier)} | ${(tax.passDelta * 100).toFixed(1)} pp | ${s.dominatedBy.join(', ') || '—'} |`,
      )
    }
  }
  lines.push('')
  lines.push('## Per-task matrix (passes / trials)')
  lines.push('')
  lines.push(`| Task | Category | ${report.config.harnesses.map(escapeCell).join(' | ')} |`)
  lines.push(`| --- | --- | ${report.config.harnesses.map(() => ':---:').join(' | ')} |`)
  for (const task of report.tasks) {
    const cells = report.config.harnesses.map((harnessId) => {
      const cell = report.perTask[task.id]?.[harnessId]
      if (!cell || cell.trials === 0)
        return '—'
      const mark = cell.passes === cell.trials ? '✅' : cell.passes === 0 ? '❌' : '⚠️'
      return `${mark} ${cell.passes}/${cell.trials}`
    })
    lines.push(`| ${escapeCell(task.id)} | ${task.category} | ${cells.join(' | ')} |`)
  }
  if (comparison) {
    lines.push('')
    lines.push('## Regression check')
    lines.push('')
    if (comparison.regressions.length === 0) {
      lines.push('No regressions against the baseline report.')
    }
    else {
      lines.push('| Harness | Metric | Baseline | Candidate | Δ |')
      lines.push('| --- | --- | ---: | ---: | ---: |')
      for (const finding of comparison.regressions) {
        lines.push(
          `| ${escapeCell(finding.harnessId)} | ${finding.metric} | ${finding.baseline ?? '—'} | ${finding.candidate ?? '—'} | ${finding.delta === null ? '—' : finding.delta.toFixed(4)} |`,
        )
      }
    }
  }
  lines.push('')
  return lines.join('\n')
}
