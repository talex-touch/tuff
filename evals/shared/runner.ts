import type { EvalProviderKind } from './providers'
import type {
  ComparisonReport,
  EvalCase,
  EvalMessage,
  EvalSuiteDefinition,
  EvalSuiteReport,
  EvalToolCall,
  EvalToolResult,
  EvalTranscript,
  EvalTranscriptTurn,
  ModelAdapter,
  TrialResult,
} from './types'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { sanitizeReportReason } from './graders'
import { createModelAdapterFromConfig } from './providers'
import {
  compareSuiteReports,
  formatComparisonMarkdown,
  formatSuiteReportMarkdown,
  summarizeCaseTrials,
  summarizeSuiteMetrics,
  sumTokenUsage,
} from './stats'

export interface EvalCliOptions {
  readonly mock: boolean
  readonly mockFail: boolean
  readonly provider: EvalProviderKind
  readonly model?: string
  readonly trials: number
  readonly caseId?: string
  readonly suiteFilter?: string
  readonly outPath?: string
  readonly comparePath?: string
  readonly failOnRegression: boolean
  readonly json: boolean
  readonly quiet: boolean
}

export function parseEvalCliArgs(argv: readonly string[]): EvalCliOptions {
  let mock = false
  let mockFail = false
  let provider: EvalProviderKind | undefined
  let model: string | undefined
  let trials = 1
  let caseId: string | undefined
  let suiteFilter: string | undefined
  let outPath: string | undefined
  let comparePath: string | undefined
  let failOnRegression = false
  let json = false
  let quiet = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    const next = argv[i + 1]
    switch (arg) {
      case '--mock':
        mock = true
        break
      case '--mock-fail':
        mock = true
        mockFail = true
        break
      case '--provider':
        if (!next)
          throw new Error('--provider requires a value (mock|openai|anthropic|gemini)')
        if (next !== 'mock' && next !== 'openai' && next !== 'anthropic' && next !== 'gemini') {
          throw new Error(`Unsupported --provider '${next}' (expected mock|openai|anthropic|gemini)`)
        }
        provider = next
        i += 1
        break
      case '--model':
        if (!next)
          throw new Error('--model requires a model name')
        model = next
        i += 1
        break
      case '--trials': {
        if (!next)
          throw new Error('--trials requires a positive integer')
        const parsed = Number(next)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
          throw new Error(`Invalid --trials '${next}' (expected integer 1..100)`)
        }
        trials = parsed
        i += 1
        break
      }
      case '--case':
        if (!next)
          throw new Error('--case requires a case id')
        caseId = next
        i += 1
        break
      case '--suite':
        if (!next)
          throw new Error('--suite requires a suite id')
        suiteFilter = next
        i += 1
        break
      case '--out':
        if (!next)
          throw new Error('--out requires an output file path')
        outPath = next
        i += 1
        break
      case '--compare':
        if (!next)
          throw new Error('--compare requires a baseline report JSON path')
        comparePath = next
        i += 1
        break
      case '--fail-on-regression':
        failOnRegression = true
        break
      case '--json':
        json = true
        break
      case '--quiet':
        quiet = true
        break
      default:
        if (arg.startsWith('-')) {
          throw new Error(`Unknown CLI flag: ${arg}`)
        }
    }
  }

  const resolvedProvider: EvalProviderKind = mock ? 'mock' : (provider ?? 'mock')
  return {
    mock: resolvedProvider === 'mock',
    mockFail,
    provider: resolvedProvider,
    model,
    trials,
    caseId,
    suiteFilter,
    outPath,
    comparePath,
    failOnRegression,
    json,
    quiet,
  }
}

export async function runEvalCaseTranscript<TMeta>(
  suiteId: string,
  evalCase: EvalCase<TMeta>,
  adapter: ModelAdapter,
): Promise<EvalTranscript> {
  const maxTurns = evalCase.maxTurns ?? 6
  const messages: EvalMessage[] = [...evalCase.initialMessages]
  const turns: EvalTranscriptTurn[] = []
  const allToolCalls: EvalToolCall[] = []
  const allToolResults: EvalToolResult[] = []

  for (let turnIndex = 0; turnIndex < maxTurns; turnIndex += 1) {
    const response = await adapter.completeTurn({
      caseId: evalCase.id,
      turnIndex,
      systemPrompt: evalCase.systemPrompt,
      messages,
      tools: evalCase.tools,
    })

    const turnToolResults: EvalToolResult[] = []
    messages.push({
      role: 'assistant',
      content: response.assistantText,
      toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
    })

    for (const call of response.toolCalls) {
      allToolCalls.push(call)
      let toolResult: EvalToolResult
      if (evalCase.executeTool) {
        toolResult = await evalCase.executeTool(call, {
          turnIndex,
          priorCalls: [...allToolCalls],
          priorResults: [...allToolResults],
        })
      }
      else {
        toolResult = {
          toolCallId: call.id,
          toolName: call.name,
          output: JSON.stringify({ ok: true }),
          isError: false,
        }
      }
      turnToolResults.push(toolResult)
      allToolResults.push(toolResult)
      messages.push({
        role: 'tool',
        toolCallId: toolResult.toolCallId,
        toolName: toolResult.toolName,
        content: toolResult.output,
        isError: toolResult.isError,
      })
    }

    turns.push({
      turnIndex,
      response,
      toolResults: turnToolResults,
    })

    if (response.toolCalls.length === 0) {
      break
    }
  }

  const totalUsage = sumTokenUsage(
    turns.map(turn => turn.response.usage ?? { inputTokens: 0, outputTokens: 0 }),
  )
  const totalLatencyMs = turns.reduce((sum, turn) => sum + Math.max(0, turn.response.latencyMs), 0)
  const finalAssistantText = turns.at(-1)?.response.assistantText ?? ''
  const allAssistantText = turns
    .map(turn => turn.response.assistantText)
    .filter(Boolean)
    .join('\n')

  return {
    caseId: evalCase.id,
    suiteId,
    turns,
    allToolCalls,
    allToolResults,
    finalAssistantText,
    allAssistantText,
    totalUsage,
    totalLatencyMs,
  }
}

export interface RunEvalSuiteOptions {
  readonly adapter: ModelAdapter
  readonly mode: 'mock' | 'live'
  readonly trialsPerCase?: number
  readonly caseId?: string
}

export async function runEvalSuite<TMeta>(
  suite: EvalSuiteDefinition<TMeta>,
  options: RunEvalSuiteOptions,
): Promise<EvalSuiteReport> {
  const trialsPerCase = Math.max(1, Math.floor(options.trialsPerCase ?? 1))
  const selectedCases = options.caseId
    ? suite.cases.filter(item => item.id === options.caseId)
    : suite.cases

  if (options.caseId && selectedCases.length === 0) {
    throw new Error(`Case '${options.caseId}' not found in suite '${suite.id}'`)
  }

  const allTrials: TrialResult[] = []
  const caseMetrics = []

  for (const evalCase of selectedCases) {
    const caseTrials: TrialResult[] = []
    for (let trialIndex = 0; trialIndex < trialsPerCase; trialIndex += 1) {
      try {
        const transcript = await runEvalCaseTranscript(suite.id, evalCase, options.adapter)
        const graded = await suite.grade(evalCase, transcript)
        const sanitizedChecks = graded.checks.map(check => ({
          ...check,
          reason: sanitizeReportReason(check.reason),
        }))
        const trial: TrialResult = {
          caseId: evalCase.id,
          trialIndex,
          passed: graded.passed,
          score: graded.score,
          checks: sanitizedChecks,
          toolCallNames: transcript.allToolCalls.map(call => call.name),
          toolCallCount: transcript.allToolCalls.length,
          turnCount: transcript.turns.length,
          latencyMs: transcript.totalLatencyMs,
          usage: transcript.totalUsage,
        }
        caseTrials.push(trial)
        allTrials.push(trial)
      }
      catch (error) {
        const message = sanitizeReportReason(
          error instanceof Error ? error.message : String(error),
        )
        const trial: TrialResult = {
          caseId: evalCase.id,
          trialIndex,
          passed: false,
          score: 0,
          checks: [
            {
              id: 'runner_execution_error',
              passed: false,
              score: 0,
              category: 'runner',
              reason: message,
            },
          ],
          toolCallNames: [],
          toolCallCount: 0,
          turnCount: 0,
          latencyMs: 0,
          usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
          error: message,
        }
        caseTrials.push(trial)
        allTrials.push(trial)
      }
    }
    caseMetrics.push(summarizeCaseTrials(evalCase, caseTrials, trialsPerCase))
  }

  return {
    schemaVersion: 1,
    suiteId: suite.id,
    suiteTitle: suite.title,
    generatedAt: new Date().toISOString(),
    provider: options.adapter.provider,
    model: options.adapter.model,
    mode: options.mode,
    trialsPerCase,
    summary: summarizeSuiteMetrics(caseMetrics, allTrials, trialsPerCase),
    cases: caseMetrics,
    trials: allTrials,
  }
}

export async function writeEvalReportJson(
  outPath: string,
  payload: unknown,
): Promise<void> {
  const resolved = path.resolve(outPath)
  await mkdir(path.dirname(resolved), { recursive: true })
  await writeFile(resolved, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

export async function readEvalSuiteReportJson(filePath: string): Promise<EvalSuiteReport> {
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
    || (parsed as { schemaVersion?: unknown }).schemaVersion !== 1
    || !Array.isArray((parsed as { cases?: unknown }).cases)
    || !(parsed as { summary?: unknown }).summary
  ) {
    throw new Error('Baseline report JSON does not match EvalSuiteReport schemaVersion=1')
  }

  return parsed as EvalSuiteReport
}

export interface ExecuteSuiteCliResult {
  readonly report: EvalSuiteReport
  readonly comparison: ComparisonReport | null
  readonly exitCode: number
}

export async function executeSuiteCli<TMeta>(
  suite: EvalSuiteDefinition<TMeta>,
  argv: readonly string[] = process.argv.slice(2),
  io: {
    readonly stdout?: (text: string) => void
    readonly stderr?: (text: string) => void
    readonly adapterOverride?: ModelAdapter
  } = {},
): Promise<ExecuteSuiteCliResult> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(`${text}\n`))
  const options = parseEvalCliArgs(argv)
  const adapter
    = io.adapterOverride
      ?? createModelAdapterFromConfig({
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

  if (options.outPath) {
    await writeEvalReportJson(options.outPath, report)
  }

  let comparison: ComparisonReport | null = null
  if (options.comparePath) {
    const baseline = await readEvalSuiteReportJson(options.comparePath)
    comparison = compareSuiteReports(baseline, report)
  }

  if (!options.quiet) {
    if (options.json) {
      stdout(JSON.stringify(comparison ? { report, comparison } : report, null, 2))
    }
    else {
      stdout(formatSuiteReportMarkdown(report))
      if (comparison) {
        stdout('')
        stdout(formatComparisonMarkdown(comparison))
      }
    }
  }

  const exitCode
    = options.failOnRegression && comparison?.hasRegression
      ? 1
      : report.trials.some(trial => Boolean(trial.error))
        ? 1
        : 0

  return { report, comparison, exitCode }
}
