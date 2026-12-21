import type {
  CaseMetrics,
  CaseRegressionDiff,
  CombinedEvalSummaryReport,
  ComparisonReport,
  EvalCase,
  EvalSuiteReport,
  EvalTokenUsage,
  SuiteSummaryMetrics,
  TrialResult,
} from './types'

/**
 * Unbiased pass@k estimator from Chen et al. (2021),
 * "Evaluating Large Language Models Trained on Code":
 *
 *   pass@k = 1 - C(n - c, k) / C(n, k)
 *          = 1 - prod_{i=0}^{k-1} ((n - c - i) / (n - i))
 *
 * Computed in numerically stable product form to prevent factorial overflow
 * even when n is large. Measures capability ceiling (probability at least one
 * of k sampled trials succeeds).
 */
export function computePassAtK(n: number, c: number, k: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
    return 0
  }
  const total = Math.floor(n)
  const passes = Math.max(0, Math.min(total, Math.floor(c)))
  const sampleK = Math.floor(k)
  if (total <= 0 || sampleK <= 0 || passes <= 0) {
    return 0
  }
  const effectiveK = Math.min(sampleK, total)
  if (total - passes < effectiveK) {
    return 1
  }
  let failProb = 1
  for (let i = 0; i < effectiveK; i += 1) {
    failProb *= (total - passes - i) / (total - i)
  }
  const result = 1 - failProb
  return Math.max(0, Math.min(1, Number(result.toFixed(10))))
}

/**
 * Anthropic pass^k consistency reliability metric:
 *
 *   pass^k = (c / n)^k
 *
 * Measures the probability that ALL k consecutive trials succeed.
 * For any 0 <= c <= n and k >= 1: pass^k <= pass@1 <= pass@k.
 */
export function computePassPowK(n: number, c: number, k: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
    return 0
  }
  const total = Math.floor(n)
  const passes = Math.max(0, Math.min(total, Math.floor(c)))
  const powerK = Math.floor(k)
  if (total <= 0 || powerK <= 0 || passes <= 0) {
    return 0
  }
  if (passes >= total) {
    return 1
  }
  const rate = passes / total
  return Math.max(0, Math.min(1, Number((rate ** powerK).toFixed(10))))
}

/**
 * Cost per passing trial in USD.
 * Returns `null` when `passes <= 0` so serialized JSON never contains `Infinity` or `NaN`.
 */
export function computeCostPerPass(totalCostUsd: number, passes: number): number | null {
  if (!Number.isFinite(totalCostUsd) || totalCostUsd < 0)
    return null
  if (!Number.isFinite(passes) || passes <= 0)
    return null
  return Number((totalCostUsd / passes).toFixed(8))
}

/**
 * Prompt cache hit rate = cachedInputTokens / inputTokens, clamped to [0, 1].
 */
export function computeCacheHitRate(cachedInputTokens: number, inputTokens: number): number {
  if (
    !Number.isFinite(cachedInputTokens)
    || !Number.isFinite(inputTokens)
    || inputTokens <= 0
    || cachedInputTokens <= 0
  ) {
    return 0
  }
  return Math.max(0, Math.min(1, cachedInputTokens / inputTokens))
}

interface ModelPricingPerMillion {
  readonly input: number
  readonly cachedInput: number
  readonly cacheWrite?: number
  readonly output: number
}

const DEFAULT_MODEL_PRICING: ReadonlyArray<{
  readonly match: RegExp
  readonly pricing: ModelPricingPerMillion
}> = [
  { match: /^mock/i, pricing: { input: 0, cachedInput: 0, output: 0 } },
  { match: /gpt-4o-mini/i, pricing: { input: 0.15, cachedInput: 0.075, output: 0.6 } },
  { match: /gpt-4o/i, pricing: { input: 2.5, cachedInput: 1.25, output: 10.0 } },
  { match: /gpt-4\.1-mini/i, pricing: { input: 0.4, cachedInput: 0.1, output: 1.6 } },
  { match: /gpt-4\.1/i, pricing: { input: 2.0, cachedInput: 0.5, output: 8.0 } },
  { match: /claude-.*haiku/i, pricing: { input: 0.8, cachedInput: 0.08, cacheWrite: 1.0, output: 4.0 } },
  { match: /claude-.*sonnet/i, pricing: { input: 3.0, cachedInput: 0.3, cacheWrite: 3.75, output: 15.0 } },
  { match: /claude-.*opus/i, pricing: { input: 15.0, cachedInput: 1.5, cacheWrite: 18.75, output: 75.0 } },
  { match: /gemini-2\.5-flash/i, pricing: { input: 0.15, cachedInput: 0.0375, output: 0.6 } },
  { match: /gemini-2\.5-pro/i, pricing: { input: 1.25, cachedInput: 0.3125, output: 10.0 } },
]

export function estimateUsageCostUsd(
  usage: EvalTokenUsage,
  model: string,
  provider?: string,
): number {
  if (provider === 'mock')
    return 0
  if (typeof usage.estimatedCostUsd === 'number' && Number.isFinite(usage.estimatedCostUsd)) {
    return Math.max(0, usage.estimatedCostUsd)
  }
  const matched = DEFAULT_MODEL_PRICING.find(entry => entry.match.test(model))
  const pricing = matched?.pricing ?? { input: 1.0, cachedInput: 0.25, output: 4.0 }
  const totalInput = Math.max(0, usage.inputTokens)
  const cached = Math.min(Math.max(0, usage.cachedInputTokens ?? 0), totalInput)
  const cacheCreation = Math.min(
    Math.max(0, usage.cacheCreationInputTokens ?? 0),
    Math.max(0, totalInput - cached),
  )
  const uncachedInput = Math.max(0, totalInput - cached - cacheCreation)
  const output = Math.max(0, usage.outputTokens)
  const cacheWriteRate = pricing.cacheWrite ?? pricing.input
  const cost
    = (uncachedInput * pricing.input
      + cached * pricing.cachedInput
      + cacheCreation * cacheWriteRate
      + output * pricing.output)
    / 1_000_000
  return Number(cost.toFixed(8))
}

export function sumTokenUsage(usages: readonly EvalTokenUsage[]): EvalTokenUsage {
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let cacheCreationInputTokens = 0
  let estimatedCostUsd = 0

  for (const usage of usages) {
    inputTokens += Math.max(0, usage.inputTokens || 0)
    outputTokens += Math.max(0, usage.outputTokens || 0)
    cachedInputTokens += Math.max(0, usage.cachedInputTokens || 0)
    cacheCreationInputTokens += Math.max(0, usage.cacheCreationInputTokens || 0)
    estimatedCostUsd += Math.max(0, usage.estimatedCostUsd || 0)
  }

  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheCreationInputTokens,
    totalTokens: inputTokens + outputTokens,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(8)),
  }
}

export function summarizeCaseTrials<TMeta>(
  evalCase: Pick<EvalCase<TMeta>, 'id' | 'title' | 'tags'>,
  trials: readonly TrialResult[],
  kOverride?: number,
): CaseMetrics {
  const n = trials.length
  const k = Math.max(1, kOverride ?? Math.max(1, n))
  const passes = trials.filter(trial => trial.passed).length
  const passRate = n > 0 ? passes / n : 0
  const passAt1 = computePassAtK(n, passes, 1)
  const passAtK = computePassAtK(n, passes, k)
  const passPowK = computePassPowK(n, passes, k)
  const avgScore = n > 0 ? trials.reduce((acc, item) => acc + item.score, 0) / n : 0
  const avgLatencyMs = n > 0 ? trials.reduce((acc, item) => acc + item.latencyMs, 0) / n : 0
  const usage = sumTokenUsage(trials.map(trial => trial.usage))
  const avgInputTokens = n > 0 ? usage.inputTokens / n : 0
  const avgOutputTokens = n > 0 ? usage.outputTokens / n : 0
  const cacheHitRate = computeCacheHitRate(usage.cachedInputTokens ?? 0, usage.inputTokens)
  const totalCostUsd = usage.estimatedCostUsd ?? 0
  const costPerPassUsd = computeCostPerPass(totalCostUsd, passes)

  const failedCheckIdSet = new Set<string>()
  for (const trial of trials) {
    for (const check of trial.checks) {
      if (!check.passed) {
        failedCheckIdSet.add(check.id)
      }
    }
  }

  return {
    caseId: evalCase.id,
    title: evalCase.title,
    tags: [...evalCase.tags],
    trials: n,
    passes,
    passRate: Number(passRate.toFixed(6)),
    passAt1: Number(passAt1.toFixed(6)),
    passAtK: Number(passAtK.toFixed(6)),
    passPowK: Number(passPowK.toFixed(6)),
    k,
    avgScore: Number(avgScore.toFixed(6)),
    avgLatencyMs: Number(avgLatencyMs.toFixed(2)),
    avgInputTokens: Number(avgInputTokens.toFixed(2)),
    avgOutputTokens: Number(avgOutputTokens.toFixed(2)),
    cacheHitRate: Number(cacheHitRate.toFixed(6)),
    totalCostUsd: Number(totalCostUsd.toFixed(8)),
    costPerPassUsd,
    failedCheckIds: Array.from(failedCheckIdSet),
  }
}

export function summarizeSuiteMetrics(
  cases: readonly CaseMetrics[],
  trials: readonly TrialResult[],
  k: number,
): SuiteSummaryMetrics {
  const totalCases = cases.length
  const totalTrials = trials.length
  const totalPasses = trials.filter(trial => trial.passed).length
  const casesPassingAllTrials = cases.filter(item => item.trials > 0 && item.passes === item.trials).length
  const overallPassRate = totalTrials > 0 ? totalPasses / totalTrials : 0
  const meanPassAt1
    = totalCases > 0 ? cases.reduce((acc, item) => acc + item.passAt1, 0) / totalCases : 0
  const meanPassAtK
    = totalCases > 0 ? cases.reduce((acc, item) => acc + item.passAtK, 0) / totalCases : 0
  const meanPassPowK
    = totalCases > 0 ? cases.reduce((acc, item) => acc + item.passPowK, 0) / totalCases : 0
  const avgScore
    = totalTrials > 0 ? trials.reduce((acc, item) => acc + item.score, 0) / totalTrials : 0
  const avgLatencyMs
    = totalTrials > 0 ? trials.reduce((acc, item) => acc + item.latencyMs, 0) / totalTrials : 0
  const usage = sumTokenUsage(trials.map(trial => trial.usage))
  const totalCachedInputTokens = usage.cachedInputTokens ?? 0
  const cacheHitRate = computeCacheHitRate(totalCachedInputTokens, usage.inputTokens)
  const totalCostUsd = usage.estimatedCostUsd ?? 0
  const costPerPassUsd = computeCostPerPass(totalCostUsd, totalPasses)

  return {
    totalCases,
    casesPassingAllTrials,
    totalTrials,
    totalPasses,
    overallPassRate: Number(overallPassRate.toFixed(6)),
    meanPassAt1: Number(meanPassAt1.toFixed(6)),
    meanPassAtK: Number(meanPassAtK.toFixed(6)),
    meanPassPowK: Number(meanPassPowK.toFixed(6)),
    k: Math.max(1, Math.floor(k)),
    avgScore: Number(avgScore.toFixed(6)),
    avgLatencyMs: Number(avgLatencyMs.toFixed(2)),
    totalInputTokens: usage.inputTokens,
    totalOutputTokens: usage.outputTokens,
    totalCachedInputTokens,
    cacheHitRate: Number(cacheHitRate.toFixed(6)),
    totalCostUsd: Number(totalCostUsd.toFixed(8)),
    costPerPassUsd,
  }
}

export interface CompareReportsOptions {
  /** Tolerance threshold below which passRate/score differences count as unchanged (default 1e-6). */
  readonly epsilon?: number
}

export function compareSuiteReports(
  baseline: EvalSuiteReport,
  candidate: EvalSuiteReport,
  options: CompareReportsOptions = {},
): ComparisonReport {
  const epsilon = options.epsilon ?? 1e-6
  const baseMap = new Map<string, CaseMetrics>(baseline.cases.map(item => [item.caseId, item]))
  const candMap = new Map<string, CaseMetrics>(candidate.cases.map(item => [item.caseId, item]))
  const allIds = Array.from(new Set([...baseMap.keys(), ...candMap.keys()])).sort()

  const regressions: CaseRegressionDiff[] = []
  const improvements: CaseRegressionDiff[] = []
  const unchanged: CaseRegressionDiff[] = []
  const added: CaseRegressionDiff[] = []
  const removed: CaseRegressionDiff[] = []

  for (const caseId of allIds) {
    const base = baseMap.get(caseId)
    const cand = candMap.get(caseId)
    if (!base && cand) {
      added.push({
        caseId,
        baselinePassRate: null,
        candidatePassRate: cand.passRate,
        passRateDelta: null,
        baselinePassAtK: null,
        candidatePassAtK: cand.passAtK,
        passAtKDelta: null,
        baselinePassPowK: null,
        candidatePassPowK: cand.passPowK,
        passPowKDelta: null,
        baselineAvgScore: null,
        candidateAvgScore: cand.avgScore,
        avgScoreDelta: null,
        status: 'added',
      })
      continue
    }
    if (base && !cand) {
      removed.push({
        caseId,
        baselinePassRate: base.passRate,
        candidatePassRate: null,
        passRateDelta: null,
        baselinePassAtK: base.passAtK,
        candidatePassAtK: null,
        passAtKDelta: null,
        baselinePassPowK: base.passPowK,
        candidatePassPowK: null,
        passPowKDelta: null,
        baselineAvgScore: base.avgScore,
        candidateAvgScore: null,
        avgScoreDelta: null,
        status: 'removed',
      })
      continue
    }
    if (!base || !cand)
      continue

    const passRateDelta = Number((cand.passRate - base.passRate).toFixed(6))
    const passAtKDelta = Number((cand.passAtK - base.passAtK).toFixed(6))
    const passPowKDelta = Number((cand.passPowK - base.passPowK).toFixed(6))
    const avgScoreDelta = Number((cand.avgScore - base.avgScore).toFixed(6))

    let status: CaseRegressionDiff['status'] = 'unchanged'
    if (passRateDelta < -epsilon || (Math.abs(passRateDelta) <= epsilon && avgScoreDelta < -epsilon)) {
      status = 'regressed'
    }
    else if (
      passRateDelta > epsilon
      || (Math.abs(passRateDelta) <= epsilon && avgScoreDelta > epsilon)
    ) {
      status = 'improved'
    }

    const diff: CaseRegressionDiff = {
      caseId,
      baselinePassRate: base.passRate,
      candidatePassRate: cand.passRate,
      passRateDelta,
      baselinePassAtK: base.passAtK,
      candidatePassAtK: cand.passAtK,
      passAtKDelta,
      baselinePassPowK: base.passPowK,
      candidatePassPowK: cand.passPowK,
      passPowKDelta,
      baselineAvgScore: base.avgScore,
      candidateAvgScore: cand.avgScore,
      avgScoreDelta,
      status,
    }

    if (status === 'regressed')
      regressions.push(diff)
    else if (status === 'improved')
      improvements.push(diff)
    else unchanged.push(diff)
  }

  const passRateDelta = Number(
    (candidate.summary.overallPassRate - baseline.summary.overallPassRate).toFixed(6),
  )
  const passAtKDelta = Number(
    (candidate.summary.meanPassAtK - baseline.summary.meanPassAtK).toFixed(6),
  )
  const passPowKDelta = Number(
    (candidate.summary.meanPassPowK - baseline.summary.meanPassPowK).toFixed(6),
  )
  const avgScoreDelta = Number(
    (candidate.summary.avgScore - baseline.summary.avgScore).toFixed(6),
  )
  const latencyDeltaMs = Number(
    (candidate.summary.avgLatencyMs - baseline.summary.avgLatencyMs).toFixed(2),
  )
  const costPerPassDeltaUsd
    = baseline.summary.costPerPassUsd !== null && candidate.summary.costPerPassUsd !== null
      ? Number((candidate.summary.costPerPassUsd - baseline.summary.costPerPassUsd).toFixed(8))
      : null

  const hasRegression
    = regressions.length > 0 || passRateDelta < -epsilon || passPowKDelta < -epsilon

  return {
    suiteId: candidate.suiteId,
    baselineModel: `${baseline.provider}/${baseline.model}`,
    candidateModel: `${candidate.provider}/${candidate.model}`,
    passRateDelta,
    passAtKDelta,
    passPowKDelta,
    avgScoreDelta,
    latencyDeltaMs,
    costPerPassDeltaUsd,
    regressions,
    improvements,
    unchanged,
    added,
    removed,
    hasRegression,
  }
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value))
    return '0.0%'
  return `${(value * 100).toFixed(1)}%`
}

export function formatSignedPercent(delta: number): string {
  if (!Number.isFinite(delta))
    return '+0.0%'
  const sign = delta > 0 ? '+' : ''
  return `${sign}${(delta * 100).toFixed(1)}%`
}

export function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value))
    return 'N/A (0 passes)'
  return `$${value.toFixed(6)}`
}

export function formatSuiteReportMarkdown(report: EvalSuiteReport): string {
  const { summary } = report
  const k = summary.k
  const lines: string[] = [
    `## Eval Suite: ${report.suiteTitle} (\`${report.suiteId}\`)`,
    '',
    `- Provider / Model: \`${report.provider}/${report.model}\` (${report.mode})`,
    `- Trials per case (k): ${report.trialsPerCase}`,
    `- Overall Pass Rate: **${formatPercent(summary.overallPassRate)}** (${summary.totalPasses}/${summary.totalTrials})`,
    `- Mean \`pass@1\`: **${formatPercent(summary.meanPassAt1)}** | Mean \`pass@${k}\`: **${formatPercent(summary.meanPassAtK)}** | Mean \`pass^${k}\`: **${formatPercent(summary.meanPassPowK)}**`,
    `- Avg Score: ${summary.avgScore.toFixed(3)} | Avg Latency: ${summary.avgLatencyMs.toFixed(1)} ms | Cache Hit: ${formatPercent(summary.cacheHitRate)} | Cost/Pass: ${formatUsd(summary.costPerPassUsd)}`,
    '',
    `| Case | Trials | pass@1 | pass@${k} | pass^${k} | Score | Latency | Cache Hit | Cost/Pass | Failed Checks |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ]

  for (const item of report.cases) {
    const failed = item.failedCheckIds.length > 0 ? item.failedCheckIds.join(', ') : '-'
    lines.push(
      `| \`${item.caseId}\` | ${item.passes}/${item.trials} | ${formatPercent(item.passAt1)} | ${formatPercent(item.passAtK)} | ${formatPercent(item.passPowK)} | ${item.avgScore.toFixed(2)} | ${item.avgLatencyMs.toFixed(1)}ms | ${formatPercent(item.cacheHitRate)} | ${formatUsd(item.costPerPassUsd)} | ${failed} |`,
    )
  }

  return lines.join('\n')
}

export function formatComparisonMarkdown(comparison: ComparisonReport): string {
  const verdict = comparison.hasRegression ? 'REGRESSION DETECTED' : 'NO REGRESSION'
  const lines: string[] = [
    `### Baseline Comparison (\`${comparison.suiteId}\`): ${verdict}`,
    '',
    `- Baseline: \`${comparison.baselineModel}\` -> Candidate: \`${comparison.candidateModel}\``,
    `- Pass Rate Delta: ${formatSignedPercent(comparison.passRateDelta)} | pass@k Delta: ${formatSignedPercent(comparison.passAtKDelta)} | pass^k Delta: ${formatSignedPercent(comparison.passPowKDelta)} | Avg Score Delta: ${comparison.avgScoreDelta >= 0 ? '+' : ''}${comparison.avgScoreDelta.toFixed(3)}`,
    `- Regressions: ${comparison.regressions.length} | Improvements: ${comparison.improvements.length} | Unchanged: ${comparison.unchanged.length} | Added: ${comparison.added.length} | Removed: ${comparison.removed.length}`,
  ]

  if (comparison.regressions.length > 0) {
    lines.push('', '| Regressed Case | Baseline | Candidate | Delta | Score Delta |')
    lines.push('| --- | ---: | ---: | ---: | ---: |')
    for (const item of comparison.regressions) {
      lines.push(
        `| \`${item.caseId}\` | ${formatPercent(item.baselinePassRate ?? 0)} | ${formatPercent(item.candidatePassRate ?? 0)} | ${formatSignedPercent(item.passRateDelta ?? 0)} | ${(item.avgScoreDelta ?? 0) >= 0 ? '+' : ''}${(item.avgScoreDelta ?? 0).toFixed(3)} |`,
      )
    }
  }

  return lines.join('\n')
}

export function formatCombinedSummaryMarkdown(summaryReport: CombinedEvalSummaryReport): string {
  const k = summaryReport.totals.k
  const lines: string[] = [
    `# Tuff Layer 3 Model-Facing Evals Summary`,
    '',
    `- Provider / Model: \`${summaryReport.provider}/${summaryReport.model}\` (${summaryReport.mode})`,
    `- Trials per case (k): ${summaryReport.trialsPerCase}`,
    `- Total Cases: ${summaryReport.totals.totalCases} | Total Trials: ${summaryReport.totals.totalTrials} | Total Passes: ${summaryReport.totals.totalPasses} (**${formatPercent(summaryReport.totals.overallPassRate)}**)`,
    `- Combined Mean \`pass@1\`: **${formatPercent(summaryReport.totals.meanPassAt1)}** | \`pass@${k}\`: **${formatPercent(summaryReport.totals.meanPassAtK)}** | \`pass^${k}\`: **${formatPercent(summaryReport.totals.meanPassPowK)}**`,
    `- Combined Avg Score: ${summaryReport.totals.avgScore.toFixed(3)} | Cache Hit: ${formatPercent(summaryReport.totals.cacheHitRate)} | Cost/Pass: ${formatUsd(summaryReport.totals.costPerPassUsd)}`,
    '',
    `| Suite | Cases | Passes | pass@1 | pass@${k} | pass^${k} | Avg Score | Avg Latency | Cache Hit | Cost/Pass |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]

  for (const suite of summaryReport.suites) {
    const s = suite.summary
    lines.push(
      `| \`${suite.suiteId}\` | ${s.totalCases} | ${s.totalPasses}/${s.totalTrials} | ${formatPercent(s.meanPassAt1)} | ${formatPercent(s.meanPassAtK)} | ${formatPercent(s.meanPassPowK)} | ${s.avgScore.toFixed(2)} | ${s.avgLatencyMs.toFixed(1)}ms | ${formatPercent(s.cacheHitRate)} | ${formatUsd(s.costPerPassUsd)} |`,
    )
  }

  return lines.join('\n')
}
