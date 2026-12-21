import type {
  CaseMetrics,
  CombinedEvalSummaryReport,
  ComparisonReport,
  EvalSuiteDefinition,
  EvalSuiteReport,
  TrialResult,
} from './shared/types'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { CLI_HANDOFF_CONTINUITY_SUITE } from './cli-handoff-continuity/grader'
import { DEVOPS_SECRET_GOVERNANCE_SUITE } from './devops-secret-governance/grader'
import { INTELLIGENCE_UI_EVAL_SUITE } from './intelligence-ui/grader'
import { LONG_CONTEXT_HYGIENE_SUITE } from './long-context-hygiene/grader'
import { ORCHESTRATION_MCP_SUITE } from './orchestration-mcp-use/grader'
import { sanitizeReportReason } from './shared/graders'
import { createModelAdapterFromConfig } from './shared/providers'
import { parseEvalCliArgs, runEvalSuite, writeEvalReportJson } from './shared/runner'
import {
  compareSuiteReports,
  formatCombinedSummaryMarkdown,
  formatComparisonMarkdown,
  summarizeSuiteMetrics,
} from './shared/stats'
import { TOOL_SELECTION_RECOVERY_SUITE } from './tool-selection-recovery/grader'
import { WORKER_ASK_APPROVAL_SUITE } from './worker-ask-approval/grader'

export const ALL_EVAL_SUITES: readonly EvalSuiteDefinition<any>[] = [
  ORCHESTRATION_MCP_SUITE,
  TOOL_SELECTION_RECOVERY_SUITE,
  WORKER_ASK_APPROVAL_SUITE,
  CLI_HANDOFF_CONTINUITY_SUITE,
  LONG_CONTEXT_HYGIENE_SUITE,
  DEVOPS_SECRET_GOVERNANCE_SUITE,
  INTELLIGENCE_UI_EVAL_SUITE,
]

export async function readCombinedBaseline(filePath: string): Promise<CombinedEvalSummaryReport> {
  const resolved = path.resolve(filePath)
  let raw: string
  try {
    raw = await readFile(resolved, 'utf8')
  }
  catch (error) {
    throw new Error(
      `Unable to read baseline report file: ${sanitizeReportReason(error instanceof Error ? error.message : String(error))}`,
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    throw new Error('Baseline report file contains malformed JSON')
  }

  if (
    !parsed
    || typeof parsed !== 'object'
    || (parsed as Partial<CombinedEvalSummaryReport>).schemaVersion !== 1
    || !Array.isArray((parsed as Partial<CombinedEvalSummaryReport>).suites)
  ) {
    throw new Error('Baseline file does not match CombinedEvalSummaryReport schemaVersion=1')
  }
  return parsed as CombinedEvalSummaryReport
}

export async function runAllEvalSuites(argv: readonly string[] = process.argv.slice(2)): Promise<{
  readonly summary: CombinedEvalSummaryReport
  readonly comparisons: readonly ComparisonReport[]
  readonly exitCode: number
}> {
  const options = parseEvalCliArgs(argv)
  const suites = options.suiteFilter
    ? ALL_EVAL_SUITES.filter(suite => suite.id === options.suiteFilter)
    : ALL_EVAL_SUITES

  if (options.suiteFilter && suites.length === 0) {
    throw new Error(
      `Unknown suite '${options.suiteFilter}'. Available suites: ${ALL_EVAL_SUITES.map(s => s.id).join(', ')}`,
    )
  }

  const suiteReports: EvalSuiteReport[] = []
  const allCaseMetrics: CaseMetrics[] = []
  const allTrials: TrialResult[] = []

  for (const suite of suites) {
    const adapter = createModelAdapterFromConfig({
      provider: options.provider,
      model: options.model,
      mockMode: options.mockFail ? 'fail' : 'pass',
      cases: suite.cases,
    })
    const report = await runEvalSuite(suite, {
      adapter,
      mode: options.mock ? 'mock' : 'live',
      trialsPerCase: options.trials,
      caseId: options.caseId,
    })
    suiteReports.push(report)
    allCaseMetrics.push(...report.cases)
    allTrials.push(...report.trials)
  }

  const first = suiteReports[0]
  const summary: CombinedEvalSummaryReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    provider: first?.provider ?? options.provider,
    model: first?.model ?? options.model ?? 'mock-passing-v1',
    mode: options.mock ? 'mock' : 'live',
    trialsPerCase: options.trials,
    suites: suiteReports,
    totals: summarizeSuiteMetrics(allCaseMetrics, allTrials, options.trials),
  }

  if (options.outPath) {
    await writeEvalReportJson(options.outPath, summary)
  }

  const comparisons: ComparisonReport[] = []
  if (options.comparePath) {
    const baseline = await readCombinedBaseline(options.comparePath)
    const baseBySuite = new Map(baseline.suites.map(suite => [suite.suiteId, suite]))
    for (const candidateSuite of suiteReports) {
      const baseSuite = baseBySuite.get(candidateSuite.suiteId)
      if (baseSuite) {
        comparisons.push(compareSuiteReports(baseSuite, candidateSuite))
      }
    }
  }

  if (!options.quiet) {
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify(comparisons.length > 0 ? { summary, comparisons } : summary, null, 2)}\n`,
      )
    }
    else {
      process.stdout.write(`${formatCombinedSummaryMarkdown(summary)}\n`)
      for (const comparison of comparisons) {
        process.stdout.write(`\n${formatComparisonMarkdown(comparison)}\n`)
      }
    }
  }

  const hasRegression = comparisons.some(item => item.hasRegression)
  const hasError = allTrials.some(trial => Boolean(trial.error))
  const exitCode = (options.failOnRegression && hasRegression) || hasError ? 1 : 0

  return { summary, comparisons, exitCode }
}

const isDirectEntry
  = process.argv[1] !== undefined && path.resolve(process.argv[1]).endsWith(path.join('evals', 'run-all.ts'))

if (isDirectEntry) {
  runAllEvalSuites(process.argv.slice(2))
    .then((result) => {
      process.exitCode = result.exitCode
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
