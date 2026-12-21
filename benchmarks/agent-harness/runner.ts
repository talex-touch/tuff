#!/usr/bin/env node
import type { HarnessInfo } from './compare'
import type { SandboxOptions } from './sandbox'
/**
 * Controlled-variable agent harness benchmark runner.
 *
 *   nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
 *     --harness mock:oracle-lean,mock:oracle-bloated,mock:baseline-noop --trials 2 --tasks 4
 *
 *   # Same model, different harnesses (the controlled variable is the harness):
 *   nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
 *     --harness tuff-pi,claude,codex --model anthropic/claude-sonnet-4-5 --trials 3 --tasks all
 *
 * Every trial gets a fresh temp git sandbox; the hidden verifier decides pass/fail after the
 * harness exits; reports (JSON, Markdown, self-contained HTML) never contain prompt/model text,
 * tool payloads or local paths. See README.md in this directory.
 */
import type {
  BenchmarkReport,
  BenchmarkTask,
  HarnessAdapter,
  HarnessRunResult,
  TaskCategory,
  TrialTraceMetrics,
} from './types'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createMockAdapter, isMockProfileId } from './adapters/mock-adapter'
import { buildReport, compareReports, formatUsd, percentile, renderMarkdown } from './compare'
import { renderHtmlReport } from './report-html'
import { createSandbox } from './sandbox'
import { ALL_TASKS } from './tasks/index'
import { TASK_CATEGORIES } from './types'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_RUNS_DIR = join(HERE, 'runs')
const DEFAULT_AGENT_TIMEOUT_MS = 15 * 60_000
/** How long a harness gets to wind down after its abort signal fires before the verifier runs. */
const ABORT_GRACE_MS = 5_000

// ---------------------------------------------------------------------------------------------
// Task selection
// ---------------------------------------------------------------------------------------------

/**
 * `all` | a number N (stratified: round-robin over categories, so `--tasks 4` is one per category)
 * | a comma list of task ids and/or category names.
 */
export function selectTasks(spec: string | undefined, tasks: readonly BenchmarkTask[] = ALL_TASKS): BenchmarkTask[] {
  if (!spec || spec === 'all')
    return [...tasks]
  if (/^\d+$/.test(spec)) {
    const wanted = Number.parseInt(spec, 10)
    const buckets = TASK_CATEGORIES.map(category => tasks.filter(task => task.category === category))
    const others = tasks.filter(task => !TASK_CATEGORIES.includes(task.category))
    if (others.length)
      buckets.push(others)
    const picked: BenchmarkTask[] = []
    for (let round = 0; picked.length < wanted && buckets.some(bucket => bucket.length > round); round++) {
      for (const bucket of buckets) {
        if (picked.length >= wanted)
          break
        const task = bucket[round]
        if (task)
          picked.push(task)
      }
    }
    return tasks.filter(task => picked.includes(task))
  }
  const picked: BenchmarkTask[] = []
  for (const part of spec.split(',').map(value => value.trim()).filter(Boolean)) {
    const matches = TASK_CATEGORIES.includes(part as TaskCategory)
      ? tasks.filter(task => task.category === part)
      : tasks.filter(task => task.id === part)
    if (matches.length === 0)
      throw new Error(`Unknown task or category: ${part}`)
    for (const task of matches) {
      if (!picked.includes(task))
        picked.push(task)
    }
  }
  return picked
}

// ---------------------------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------------------------

export interface AdapterFactoryOptions {
  model?: string
  /** Per-harness model override, `claude=claude-sonnet-4-5,codex=gpt-5-codex`. */
  modelMap?: Record<string, string>
}

export async function createAdapter(spec: string, options: AdapterFactoryOptions = {}): Promise<HarnessAdapter> {
  const model = options.modelMap?.[spec] ?? options.model
  if (spec.startsWith('mock:')) {
    const profile = spec.slice('mock:'.length)
    if (!isMockProfileId(profile))
      throw new Error(`Unknown mock harness: ${spec}`)
    return createMockAdapter(profile)
  }
  if (spec === 'tuff-pi') {
    const { createTuffPiAdapter } = await import('./adapters/tuff-pi-adapter')
    return createTuffPiAdapter({ model })
  }
  if (spec === 'claude' || spec === 'codex' || spec === 'pi' || spec === 'omp') {
    const { createExternalCliAdapter } = await import('./adapters/external-cli-adapter')
    return createExternalCliAdapter(spec, { model })
  }
  throw new Error(`Unknown harness: ${spec} (expected mock:<profile>, tuff-pi, claude, codex, pi or omp)`)
}

// ---------------------------------------------------------------------------------------------
// Trials
// ---------------------------------------------------------------------------------------------

function errorCodeOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const match = /^([A-Z][A-Z0-9_]{2,})\b/.exec(message)
  return match ? match[1]! : 'ADAPTER_ERROR'
}

function emptyRun(status: HarnessRunResult['status'], errorCode: string, wallClockMs: number): HarnessRunResult {
  return {
    status,
    errorCode,
    wallClockMs,
    ttftMs: null,
    stepGapsMs: [],
    modelSteps: 0,
    toolCalls: 0,
    toolErrors: 0,
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    costUsd: null,
    contextPeakBytes: null,
    transcript: [],
  }
}

export interface TrialOptions {
  model?: string
  timeoutMs?: number
  sandboxOptions?: SandboxOptions
}

/**
 * One trial: fresh sandbox → harness (bounded by the timeout, then an abort grace) → verifier on
 * the final state → diff stats → sandbox removed. Never throws for harness failures: they become
 * a failed trial with an error code.
 */
export async function runTrial(
  adapter: HarnessAdapter,
  task: BenchmarkTask,
  trial: number,
  options: TrialOptions = {},
): Promise<TrialTraceMetrics> {
  const sandbox = await createSandbox(task, options.sandboxOptions)
  try {
    const timeoutMs = options.timeoutMs ?? task.agentTimeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS
    const controller = new AbortController()
    const started = performance.now()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    let graceTimer: NodeJS.Timeout | undefined
    let run: HarnessRunResult
    try {
      const attempt = adapter
        .runTrial({ task, sandbox, trial, model: options.model, timeoutMs, signal: controller.signal })
        .catch((error: unknown) => emptyRun('failed', errorCodeOf(error), performance.now() - started))
      const abandoned = new Promise<HarnessRunResult>((resolveAbandon) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            graceTimer = setTimeout(
              () => resolveAbandon(emptyRun('timeout', 'TIMEOUT', performance.now() - started)),
              ABORT_GRACE_MS,
            )
          },
          { once: true },
        )
      })
      run = await Promise.race([attempt, abandoned])
    }
    finally {
      clearTimeout(timer)
      if (graceTimer)
        clearTimeout(graceTimer)
    }
    if (timedOut && run.status !== 'timeout')
      run = { ...run, status: 'timeout', errorCode: 'TIMEOUT' }
    const verifier = await sandbox.verify()
    const diff = await sandbox.diffStats()
    const { passed, reward, ...verifierRest } = verifier
    return {
      harnessId: adapter.id,
      taskId: task.id,
      category: task.category,
      trial,
      status: run.status,
      ...(run.errorCode ? { errorCode: run.errorCode } : {}),
      passed,
      reward,
      wallClockMs: run.wallClockMs,
      ttftMs: run.ttftMs,
      interStepGapP95Ms: run.stepGapsMs.length ? percentile(run.stepGapsMs, 95) : null,
      modelSteps: run.modelSteps,
      toolCalls: run.toolCalls,
      toolErrors: run.toolErrors,
      promptTokens: run.promptTokens,
      completionTokens: run.completionTokens,
      cacheReadTokens: run.cacheReadTokens,
      cacheHitRate: run.promptTokens > 0 ? run.cacheReadTokens / run.promptTokens : null,
      costUsd: run.costUsd,
      contextPeakBytes: run.contextPeakBytes,
      diff,
      verifier: verifierRest,
      transcript: run.transcript,
      ...(run.provider ? { provider: run.provider } : {}),
      ...(run.model ? { model: run.model } : {}),
      simulated: run.simulated === true,
    }
  }
  finally {
    await sandbox.cleanup()
  }
}

export interface BenchmarkOptions extends TrialOptions {
  adapters: readonly HarnessAdapter[]
  tasks: readonly BenchmarkTask[]
  trials: number
  baselineHarnessId?: string
  /** Trials run at once (default 1: this runs next to a developer's machine). */
  concurrency?: number
  onTrial?: (trial: TrialTraceMetrics) => void
  onSkip?: (adapter: HarnessAdapter, reason: string) => void
}

async function runPool<T>(jobs: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results: T[] = Array.from({ length: jobs.length })
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, async () => {
    while (next < jobs.length) {
      const index = next++
      results[index] = await jobs[index]!()
    }
  })
  await Promise.all(workers)
  return results
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  if (!Number.isInteger(options.trials) || options.trials < 1)
    throw new Error('--trials must be a positive integer')
  const infos: HarnessInfo[] = []
  const jobs: Array<() => Promise<TrialTraceMetrics>> = []
  for (const adapter of options.adapters) {
    const availability = await adapter.available()
    infos.push({
      id: adapter.id,
      label: adapter.label,
      kind: adapter.kind,
      ...(options.model ? { model: options.model } : {}),
      ...(availability.ok ? {} : { unavailableReason: availability.reason ?? 'unavailable' }),
    })
    if (!availability.ok) {
      options.onSkip?.(adapter, availability.reason ?? 'unavailable')
      continue
    }
    for (const task of options.tasks) {
      for (let trial = 1; trial <= options.trials; trial++) {
        jobs.push(async () => {
          const result = await runTrial(adapter, task, trial, options)
          options.onTrial?.(result)
          return result
        })
      }
    }
  }
  const trials = await runPool(jobs, options.concurrency ?? 1)
  return buildReport({
    tasks: options.tasks,
    harnesses: infos,
    trials,
    trialsPerTask: options.trials,
    model: options.model,
    baselineHarnessId: options.baselineHarnessId,
  })
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

export interface CliOptions {
  harnesses: string[]
  model?: string
  modelMap: Record<string, string>
  tasks?: string
  trials: number
  out?: string
  markdownOut?: string
  htmlOut?: string
  compare?: string
  failOnRegression: boolean
  baseline?: string
  timeoutMs?: number
  concurrency: number
  importHarbor?: string
  exportHarbor?: string
  listTasks: boolean
  help: boolean
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    harnesses: [],
    modelMap: {},
    trials: 1,
    failOnRegression: false,
    concurrency: 1,
    listTasks: false,
    help: false,
  }
  const takeValue = (index: number, flag: string): string => {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--'))
      throw new Error(`${flag} needs a value`)
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const value = (): string => {
      if (inline !== undefined)
        return inline
      const next = takeValue(index, flag)
      index += 1
      return next
    }
    switch (flag) {
      case '--harness':
      case '--harnesses':
        options.harnesses.push(...value().split(',').map(v => v.trim()).filter(Boolean))
        break
      case '--model':
        options.model = value()
        break
      case '--model-map':
        for (const pair of value().split(',')) {
          const [harness, model] = pair.split('=')
          if (harness && model)
            options.modelMap[harness.trim()] = model.trim()
        }
        break
      case '--tasks':
        options.tasks = value()
        break
      case '--trials':
        options.trials = Number.parseInt(value(), 10)
        break
      case '--out':
        options.out = value()
        break
      case '--markdown-out':
        options.markdownOut = value()
        break
      case '--html-out':
        options.htmlOut = value()
        break
      case '--compare':
        options.compare = value()
        break
      case '--fail-on-regression':
        options.failOnRegression = true
        break
      case '--baseline':
        options.baseline = value()
        break
      case '--timeout-ms':
        options.timeoutMs = Number.parseInt(value(), 10)
        break
      case '--concurrency':
        options.concurrency = Math.max(1, Number.parseInt(value(), 10) || 1)
        break
      case '--import-harbor':
        options.importHarbor = value()
        break
      case '--export-harbor':
        options.exportHarbor = value()
        break
      case '--list-tasks':
        options.listTasks = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!Number.isInteger(options.trials) || options.trials < 1)
    throw new Error('--trials must be a positive integer')
  return options
}

export const USAGE = `Usage: tsx benchmarks/agent-harness/runner.ts [options]

  --harness <list>        mock:oracle-lean, mock:oracle-bloated, mock:baseline-noop, tuff-pi,
                          claude, codex, pi, omp (comma-separated; default: the three mocks)
  --model <id>            Model held constant across harnesses (e.g. anthropic/claude-sonnet-4-5)
  --model-map <h=m,...>   Per-harness model spelling when CLIs name the same model differently
  --tasks <spec>          all | N (stratified across categories) | ids and/or categories
  --trials <k>            Trials per task (pass^k uses k; default 1)
  --out <file.json>       JSON report (default: runs/<timestamp>/report.json)
  --markdown-out <file>   Markdown leaderboard (default: next to the JSON)
  --html-out <file>       Self-contained HTML Pareto report (default: next to the JSON)
  --compare <file.json>   Compare against an earlier report and list regressions
  --fail-on-regression    Exit 1 when --compare finds a regression
  --baseline <harness>    Harness Tax baseline (default: first harness that passed anything)
  --timeout-ms <ms>       Per-trial agent timeout (default: task budget or 15 min)
  --concurrency <n>       Trials in parallel (default 1)
  --import-harbor <dir>   Run Harbor / Terminal-Bench task directories instead of the built-in suite
  --export-harbor <dir>   Export the selected tasks as Harbor task directories and exit
  --list-tasks            Print the task suite and exit
`

function timestamp(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
}

async function writeOutput(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const options = parseCliArgs(argv)
  if (options.help) {
    process.stdout.write(USAGE)
    return 0
  }
  let suite: readonly BenchmarkTask[] = ALL_TASKS
  if (options.importHarbor) {
    const { importHarborTasks } = await import('./adapters/harbor-adapter')
    suite = await importHarborTasks(resolve(options.importHarbor))
  }
  const tasks = selectTasks(options.tasks, suite)
  if (options.listTasks) {
    for (const task of tasks) process.stdout.write(`${task.id.padEnd(38)} ${task.category.padEnd(9)} ${task.difficulty.padEnd(7)} ${task.title}\n`)
    return 0
  }
  if (options.exportHarbor) {
    const { exportHarborTasks } = await import('./adapters/harbor-adapter')
    const written = await exportHarborTasks(tasks, resolve(options.exportHarbor))
    process.stdout.write(`Exported ${written.length} Harbor tasks to ${options.exportHarbor}\n`)
    return 0
  }
  const harnessSpecs = options.harnesses.length
    ? options.harnesses
    : ['mock:oracle-lean', 'mock:oracle-bloated', 'mock:baseline-noop']
  const adapters: HarnessAdapter[] = []
  for (const spec of harnessSpecs) adapters.push(await createAdapter(spec, { model: options.model, modelMap: options.modelMap }))

  process.stderr.write(
    `Running ${tasks.length} task(s) × ${options.trials} trial(s) × ${adapters.length} harness(es)${options.model ? ` · model ${options.model}` : ''}\n`,
  )
  const report = await runBenchmark({
    adapters,
    tasks,
    trials: options.trials,
    model: options.model,
    timeoutMs: options.timeoutMs,
    concurrency: options.concurrency,
    baselineHarnessId: options.baseline,
    onSkip: (adapter, reason) => process.stderr.write(`  skip ${adapter.id}: ${reason}\n`),
    onTrial: trial =>
      process.stderr.write(
        `  ${trial.passed ? 'PASS' : 'fail'} ${trial.harnessId.padEnd(20)} ${trial.taskId.padEnd(36)} #${trial.trial} ${String(trial.modelSteps).padStart(2)} steps ${formatUsd(trial.costUsd).padStart(8)}${trial.errorCode ? ` ${trial.errorCode}` : ''}\n`,
      ),
  })

  let comparison
  if (options.compare) {
    const baselineReport = JSON.parse(await readFile(resolve(options.compare), 'utf8')) as BenchmarkReport
    comparison = compareReports(baselineReport, report)
  }
  const jsonPath = resolve(options.out ?? join(DEFAULT_RUNS_DIR, timestamp(), 'report.json'))
  const stem = jsonPath.replace(/\.json$/i, '')
  const markdownPath = resolve(options.markdownOut ?? `${stem}.md`)
  const htmlPath = resolve(options.htmlOut ?? `${stem}.html`)
  const markdown = renderMarkdown(report, comparison)
  await writeOutput(jsonPath, `${JSON.stringify(report, null, 2)}\n`)
  await writeOutput(markdownPath, markdown)
  await writeOutput(htmlPath, renderHtmlReport(report))
  process.stdout.write(`\n${markdown}\n`)
  const shown = (path: string): string => path.replace(`${process.cwd()}/`, '')
  process.stdout.write(`Reports: ${shown(jsonPath)} · ${shown(markdownPath)} · ${shown(htmlPath)}\n`)
  if (comparison && comparison.regressions.length > 0) {
    process.stderr.write(`${comparison.regressions.length} regression(s) against ${options.compare}\n`)
    if (options.failOnRegression)
      return 1
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => {
      process.exitCode = code
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`)
      process.exitCode = 2
    },
  )
}
