/**
 * Shared plumbing for the Layer-2 zero-token agent harness benchmarks
 * (`agent-streaming-burst`, `agent-wire-hydration`, `agent-idle-cpu`, `agent-concurrency-resume`).
 *
 * - CLI flag parsing (`--scale quick|full`, `--out`, `--markdown-out`, `--compare`, ...)
 * - percentile / summary math
 * - `perf_hooks.monitorEventLoopDelay` wrapper
 * - real migrated temporary libSQL databases (`resources/db/migrations`) with query counting
 * - JSON + Markdown report artifacts (T3 `client-wire-benchmark.json` / `.md` style) and a
 *   `--compare <baseline.json>` regression reporter
 * - main-process boundary stubs for running real `src/main` modules under plain `tsx`
 *
 * Nothing here ever records prompt text, assistant text, tool output, secrets, or local user
 * paths: reports only carry counts, sizes, timings, and booleans, and `scrubReportText` replaces
 * the home / temp directories before anything is written.
 */

import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type { IntervalHistogram } from 'node:perf_hooks'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const BENCH_REPORT_SCHEMA_VERSION = 1

const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
export const CORE_APP_ROOT = path.resolve(scriptsDir, '..')
export const MIGRATIONS_FOLDER = path.join(CORE_APP_ROOT, 'resources', 'db', 'migrations')

// ---------------------------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------------------------

export type BenchScale = 'quick' | 'full'

export interface CommonBenchArgs {
  scale: BenchScale
  out: string | null
  markdownOut: string | null
  compare: string | null
  json: boolean
  failOnRegression: boolean
  tolerancePct: number
}

export function readFlag(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag)
  if (index >= 0 && index + 1 < argv.length && !argv[index + 1]!.startsWith('--')) {
    return argv[index + 1]
  }
  const prefixed = argv.find((value) => value.startsWith(`${flag}=`))
  return prefixed ? prefixed.slice(flag.length + 1) : undefined
}

export function readNumberFlag(
  argv: readonly string[],
  flag: string,
  fallback: number,
  { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, integer = true } = {}
): number {
  const raw = readFlag(argv, flag)
  if (raw === undefined) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  const bounded = Math.min(max, Math.max(min, parsed))
  return integer ? Math.floor(bounded) : bounded
}

export function parseCommonArgs(argv: readonly string[]): CommonBenchArgs {
  const scaleRaw = readFlag(argv, '--scale')
  const json = argv.includes('--json')
  if (json) routeConsoleToStderr()
  return {
    scale: scaleRaw === 'full' ? 'full' : 'quick',
    out: readFlag(argv, '--out') ?? null,
    markdownOut: readFlag(argv, '--markdown-out') ?? null,
    compare: readFlag(argv, '--compare') ?? null,
    json,
    failOnRegression: argv.includes('--fail-on-regression'),
    tolerancePct: readNumberFlag(argv, '--tolerance-pct', 15, { min: 0, integer: false })
  }
}

// ---------------------------------------------------------------------------------------------
// Math
// ---------------------------------------------------------------------------------------------

/** Nearest-rank percentile over an unsorted sample; `null` for an empty sample. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!
}

export interface DistributionSummary {
  count: number
  min: number | null
  mean: number | null
  p50: number | null
  p95: number | null
  p99: number | null
  max: number | null
}

export function summarize(values: readonly number[]): DistributionSummary {
  if (values.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null }
  }
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  let sum = 0
  for (const value of values) {
    if (value < min) min = value
    if (value > max) max = value
    sum += value
  }
  return {
    count: values.length,
    min: round(min),
    mean: round(sum / values.length),
    p50: round(percentile(values, 50)!),
    p95: round(percentile(values, 95)!),
    p99: round(percentile(values, 99)!),
    max: round(max)
  }
}

export function round(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return value
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export const mib = (bytes: number): number => round(bytes / 1024 / 1024, 2)

export function safeRatio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? round(numerator / denominator) : null
}

/** Deterministic 32-bit PRNG (mulberry32) so workloads are reproducible from a seed. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

export const nextTick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// ---------------------------------------------------------------------------------------------
// Event loop + memory
// ---------------------------------------------------------------------------------------------

export interface EventLoopLagSummary {
  p50: number | null
  p95: number | null
  p99: number | null
  max: number | null
  mean: number | null
}

export interface EventLoopMonitor {
  stop: () => EventLoopLagSummary
}

const nsToMs = (value: number): number | null =>
  Number.isFinite(value) && value > 0 ? round(value / 1e6) : value === 0 ? 0 : null

/** Wraps `perf_hooks.monitorEventLoopDelay`; values are reported in milliseconds. */
export function startEventLoopMonitor(resolutionMs = 5): EventLoopMonitor {
  const histogram: IntervalHistogram = monitorEventLoopDelay({
    resolution: Math.max(1, resolutionMs)
  })
  histogram.enable()
  let stopped: EventLoopLagSummary | null = null
  return {
    stop: () => {
      if (stopped) return stopped
      histogram.disable()
      stopped =
        histogram.count === 0
          ? { p50: null, p95: null, p99: null, max: null, mean: null }
          : {
              p50: nsToMs(histogram.percentile(50)),
              p95: nsToMs(histogram.percentile(95)),
              p99: nsToMs(histogram.percentile(99)),
              max: nsToMs(histogram.max),
              mean: nsToMs(histogram.mean)
            }
      return stopped
    }
  }
}

export interface MemorySample {
  rss: number
  heapUsed: number
}

export function sampleMemory(): MemorySample {
  const usage = process.memoryUsage()
  return { rss: usage.rss, heapUsed: usage.heapUsed }
}

export function maybeGc(): void {
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc === 'function') gc()
}

/** Counts of live libuv resources by type (`process.getActiveResourcesInfo`). */
export function activeResourceCounts(): Record<string, number> {
  const counts: Record<string, number> = {}
  const info =
    typeof process.getActiveResourcesInfo === 'function' ? process.getActiveResourcesInfo() : []
  for (const type of info) counts[type] = (counts[type] ?? 0) + 1
  return counts
}

export function totalResources(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, value) => sum + value, 0)
}

// ---------------------------------------------------------------------------------------------
// Temporary migrated libSQL databases
// ---------------------------------------------------------------------------------------------

export type BenchSchema = typeof import('../src/main/db/schema')
export type BenchDatabase = LibSQLDatabase<BenchSchema>

export interface TempBenchDb {
  dir: string
  dbPath: string
  client: Client
  db: BenchDatabase
  schema: BenchSchema
  /** Number of `client.execute` / `client.batch` statements issued since the last reset. */
  queryCount: () => number
  resetQueryCount: () => void
  close: () => void
}

/**
 * Creates a real libSQL file in a fresh temp directory, applies the production migrations
 * (`resources/db/migrations`), and wraps `client.execute` / `client.batch` with a statement
 * counter so callers can prove query-count scaling (N+1 vs batched).
 */
export async function createTempBenchDb(
  prefix: string,
  options: { migrate?: boolean } = {}
): Promise<TempBenchDb> {
  const [{ createClient }, { drizzle }, { migrate }, schema] = await Promise.all([
    import('@libsql/client'),
    import('drizzle-orm/libsql'),
    import('drizzle-orm/libsql/migrator'),
    import('../src/main/db/schema')
  ])
  const dir = mkdtempSync(path.join(os.tmpdir(), `tuff-${prefix}-`))
  const dbPath = path.join(dir, 'bench.sqlite')
  const client = createClient({ url: `file:${dbPath}` })
  let queries = 0
  const originalExecute = client.execute.bind(client)
  const originalBatch = client.batch.bind(client)
  ;(client as { execute: unknown }).execute = (...args: Parameters<Client['execute']>) => {
    queries += 1
    return originalExecute(...args)
  }
  ;(client as { batch: unknown }).batch = (...args: Parameters<Client['batch']>) => {
    queries += 1
    return originalBatch(...args)
  }
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    try {
      client.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  try {
    await originalExecute('PRAGMA journal_mode = WAL')
    await originalExecute('PRAGMA synchronous = NORMAL')
    const db = drizzle(client, { schema })
    if (options.migrate !== false) {
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
    }
    queries = 0
    return {
      dir,
      dbPath,
      client,
      db,
      schema,
      queryCount: () => queries,
      resetQueryCount: () => {
        queries = 0
      },
      close
    }
  } catch (error) {
    close()
    throw error
  }
}

/** Serial write lane mirroring `scheduleDbWrite` (one writer at a time, failures isolated). */
export function createSerialWriteLane(): {
  schedule: <T>(label: string, op: () => Promise<T>) => Promise<T>
  drain: () => Promise<void>
} {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    schedule: <T>(_label: string, op: () => Promise<T>): Promise<T> => {
      const next = tail.then(op, op)
      tail = next.then(
        () => undefined,
        () => undefined
      )
      return next
    },
    drain: async () => {
      await tail
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Main-process boundary stubs (CLI only; Vitest files use `vi.mock` for the same boundaries)
// ---------------------------------------------------------------------------------------------

let boundaryStubsInstalled = false

/**
 * Lets real `src/main` modules load under plain `tsx` without Electron.
 *
 * Only the host boundaries that `workspace-message-assembler.consumer.test.ts` isolates are
 * replaced (Electron, Sentry, Mica, agent registry, intelligence SDK, MCP registry), plus the
 * tool-gateway module singleton (CoreBox/search stack, renderer assets); every module
 * a benchmark measures - coalescer, assembler, sanitizer, stores, DAG engine, MCP host server -
 * stays the real implementation. Skipped under Vitest, where test files `vi.mock` instead.
 */
export function installMainProcessBoundaryStubs(): void {
  if (boundaryStubsInstalled || process.env.VITEST) return
  boundaryStubsInstalled = true

  const noop = (): undefined => undefined
  const permissive = <T extends object>(base: T): T =>
    new Proxy(base, {
      get(target, property, receiver) {
        if (property in target) return Reflect.get(target, property, receiver)
        if (typeof property === 'symbol' || property === 'then') return undefined
        return noop
      }
    })

  const electronStub = {
    app: permissive({
      isPackaged: false,
      isReady: () => false,
      getPath: () => os.tmpdir(),
      getAppPath: () => CORE_APP_ROOT,
      getName: () => 'TuffBench',
      getVersion: () => '0.0.0-bench',
      getLocale: () => 'en-US',
      whenReady: () => new Promise<void>(() => undefined),
      commandLine: permissive({ hasSwitch: () => false, getSwitchValue: () => '' })
    }),
    BrowserWindow: Object.assign(class BrowserWindow {}, { getAllWindows: () => [] }),
    ipcMain: permissive({}),
    MessageChannelMain: class MessageChannelMain {},
    powerMonitor: permissive({ getSystemIdleTime: () => 0, isOnBatteryPower: () => false }),
    nativeTheme: permissive({ shouldUseDarkColors: false }),
    screen: permissive({}),
    shell: permissive({}),
    clipboard: permissive({ readText: () => '', availableFormats: () => [] }),
    dialog: permissive({}),
    systemPreferences: permissive({}),
    safeStorage: permissive({ isEncryptionAvailable: () => false }),
    utilityProcess: permissive({}),
    protocol: permissive({}),
    session: permissive({}),
    net: permissive({})
  }
  const sentryStub = permissive({
    getCurrentScope: () => permissive({}),
    flush: async () => true
  })
  const sentryServiceStub = {
    SentryServiceModule: class SentryServiceModule {},
    getSentryService: () => permissive({ isTelemetryEnabled: () => false, isEnabled: () => false }),
    setSentryServiceInstance: noop
  }
  const packageStubs: Record<string, unknown> = {
    electron: electronStub,
    '@sentry/electron': sentryStub,
    '@sentry/electron/main': sentryStub,
    '@electron-toolkit/utils': {
      is: { dev: false, windows: false, macOS: false, linux: false }
    },
    'talex-mica-electron': {
      IS_WINDOWS_11: false,
      WIN10: false,
      MicaBrowserWindow: class MicaBrowserWindow {},
      useMicaElectron: noop
    }
  }
  const relativeStubs: Array<[suffix: string, exports: unknown]> = [
    ['/src/main/modules/sentry/sentry-service', sentryServiceStub],
    ['/src/main/modules/ai/agents', { agentManager: {}, toolRegistry: {} }],
    ['/src/main/modules/ai/intelligence-sdk', { tuffIntelligence: {} }],
    ['/src/main/modules/ai/intelligence-mcp-registry', { intelligenceMcpRegistry: {} }],
    // The tool-gateway module singleton drags in CoreBox + the whole search stack (AppProvider,
    // renderer SVG assets). The runtime host only touches it inside run methods the benchmarks
    // never call; `tool-gateway/gateway-server` itself stays real.
    ['/src/main/modules/tool-gateway', { toolGatewayModule: {} }]
  ]

  const loader = Module as unknown as {
    _load: (request: string, parent: { filename?: string } | null, isMain: boolean) => unknown
  }
  const originalLoad = loader._load
  loader._load = function benchBoundaryLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(packageStubs, request)) return packageStubs[request]
    if (request.startsWith('.')) {
      const parentDir = parent?.filename ? path.dirname(parent.filename) : scriptsDir
      const normalized = path
        .resolve(parentDir, request)
        .replace(/\\/g, '/')
        .replace(/(\/index)?\.(ts|js|mjs|cjs)$/, '')
      for (const [suffix, exports] of relativeStubs) {
        if (normalized.endsWith(suffix)) return exports
      }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

export type MetricValue = number | null

export interface BenchScenarioResult {
  id: string
  label: string
  metrics: Record<string, MetricValue>
  invariants: Record<string, boolean>
}

export interface BenchReport {
  schemaVersion: number
  benchmark: string
  scale: BenchScale | 'custom'
  generatedAt: string
  environment: {
    node: string
    platform: string
    arch: string
    cpuCount: number
    cpuModel: string
    totalMemMiB: number
  }
  config: Record<string, string | number | boolean | null>
  scenarios: BenchScenarioResult[]
  ok: boolean
  failures: string[]
  notes: string[]
}

export function benchEnvironment(): BenchReport['environment'] {
  const cpus = os.cpus()
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCount: cpus.length,
    cpuModel: cpus[0]?.model?.trim() ?? 'unknown',
    totalMemMiB: mib(os.totalmem())
  }
}

export function createReport(
  benchmark: string,
  scale: BenchReport['scale'],
  config: BenchReport['config'],
  scenarios: BenchScenarioResult[],
  notes: string[] = []
): BenchReport {
  const failures: string[] = []
  for (const scenario of scenarios) {
    for (const [name, passed] of Object.entries(scenario.invariants)) {
      if (!passed) failures.push(`${scenario.id}: ${name}`)
    }
  }
  return {
    schemaVersion: BENCH_REPORT_SCHEMA_VERSION,
    benchmark,
    scale,
    generatedAt: new Date().toISOString(),
    environment: benchEnvironment(),
    config,
    scenarios,
    ok: failures.length === 0,
    failures,
    notes
  }
}

/** Throws when a report does not match the shared schema (used by tests and `--compare`). */
export function assertBenchReportShape(value: unknown): asserts value is BenchReport {
  const report = value as Partial<BenchReport> | null
  const problems: string[] = []
  if (!report || typeof report !== 'object') throw new Error('report: not an object')
  if (report.schemaVersion !== BENCH_REPORT_SCHEMA_VERSION) problems.push('schemaVersion')
  if (typeof report.benchmark !== 'string' || !report.benchmark) problems.push('benchmark')
  if (typeof report.generatedAt !== 'string') problems.push('generatedAt')
  if (typeof report.ok !== 'boolean') problems.push('ok')
  if (!Array.isArray(report.failures)) problems.push('failures')
  if (!Array.isArray(report.scenarios) || report.scenarios.length === 0) {
    problems.push('scenarios')
  } else {
    for (const scenario of report.scenarios) {
      if (typeof scenario?.id !== 'string') problems.push('scenario.id')
      if (!scenario?.metrics || typeof scenario.metrics !== 'object') {
        problems.push(`${scenario?.id}.metrics`)
        continue
      }
      for (const [key, metric] of Object.entries(scenario.metrics)) {
        if (metric !== null && (typeof metric !== 'number' || Number.isNaN(metric))) {
          problems.push(`${scenario.id}.metrics.${key}`)
        }
      }
      for (const [key, invariant] of Object.entries(scenario.invariants ?? {})) {
        if (typeof invariant !== 'boolean') problems.push(`${scenario.id}.invariants.${key}`)
      }
    }
  }
  if (problems.length > 0) throw new Error(`invalid bench report: ${problems.join(', ')}`)
}

/** Flattens a nested numeric summary into `prefix.key` metric entries. */
export function flattenMetrics(
  prefix: string,
  value: Record<string, number | null>
): Record<string, MetricValue> {
  const flat: Record<string, MetricValue> = {}
  for (const [key, metric] of Object.entries(value)) {
    flat[`${prefix}.${key}`] = metric === null || Number.isFinite(metric) ? metric : null
  }
  return flat
}

export type MetricDirection = 'lower' | 'higher' | 'info'

export function metricDirection(name: string): MetricDirection {
  if (/throughput|PerSec|coalesceRatio|plansPerSec|opsPerSec/i.test(name)) return 'higher'
  if (
    /(Ms|MiB|Bytes|bytes|cpu|Cpu|lag|Lag|queries|Queries|handles|Handles|Pct|violations|double|dropped|invalid|duplicate)(\.|$)/.test(
      name
    ) ||
    /\.(p50|p95|p99|max|mean)$/.test(name)
  ) {
    return 'lower'
  }
  return 'info'
}

export interface ComparisonRow {
  scenario: string
  metric: string
  baseline: number
  current: number
  deltaPct: number | null
  direction: MetricDirection
  verdict: 'regression' | 'improvement' | 'unchanged' | 'info'
}

export interface ComparisonResult {
  baselineGeneratedAt: string
  tolerancePct: number
  rows: ComparisonRow[]
  regressions: ComparisonRow[]
  improvements: ComparisonRow[]
}

/**
 * Compares two reports metric-by-metric. A metric regresses when it moves in its "worse"
 * direction by more than `tolerancePct` (and by more than a tiny absolute floor, so 0.01 ms
 * jitter on a 0.02 ms baseline is not a 50% regression).
 */
export function compareReports(
  baseline: BenchReport,
  current: BenchReport,
  tolerancePct = 15,
  absoluteFloor = 0.05
): ComparisonResult {
  const rows: ComparisonRow[] = []
  const baselineById = new Map(baseline.scenarios.map((scenario) => [scenario.id, scenario]))
  for (const scenario of current.scenarios) {
    const previous = baselineById.get(scenario.id)
    if (!previous) continue
    for (const [metric, value] of Object.entries(scenario.metrics)) {
      const before = previous.metrics[metric]
      if (typeof value !== 'number' || typeof before !== 'number') continue
      const direction = metricDirection(metric)
      const denom = Math.abs(before)
      const deltaPct = denom === 0 ? (value === 0 ? 0 : null) : ((value - before) / denom) * 100
      let verdict: ComparisonRow['verdict'] = 'info'
      if (direction !== 'info') {
        const worse = direction === 'lower' ? value - before : before - value
        const pct =
          denom === 0
            ? worse > 0
              ? Number.POSITIVE_INFINITY
              : worse < 0
                ? Number.NEGATIVE_INFINITY
                : 0
            : (worse / denom) * 100
        if (Math.abs(value - before) <= absoluteFloor) verdict = 'unchanged'
        else if (pct > tolerancePct) verdict = 'regression'
        else if (pct < -tolerancePct) verdict = 'improvement'
        else verdict = 'unchanged'
      }
      rows.push({
        scenario: scenario.id,
        metric,
        baseline: before,
        current: value,
        deltaPct: deltaPct === null ? null : round(deltaPct, 1),
        direction,
        verdict
      })
    }
  }
  return {
    baselineGeneratedAt: baseline.generatedAt,
    tolerancePct,
    rows,
    regressions: rows.filter((row) => row.verdict === 'regression'),
    improvements: rows.filter((row) => row.verdict === 'improvement')
  }
}

const formatMetric = (value: MetricValue | undefined): string =>
  value === null || value === undefined ? '—' : String(value)

export function renderMarkdown(report: BenchReport, comparison?: ComparisonResult | null): string {
  const lines: string[] = []
  lines.push(`# ${report.benchmark} benchmark`)
  lines.push('')
  lines.push(
    `- Generated: ${report.generatedAt}  \n- Scale: \`${report.scale}\`  \n- Result: ${
      report.ok ? '✅ all invariants hold' : `❌ ${report.failures.length} invariant failure(s)`
    }`
  )
  const env = report.environment
  lines.push(
    `- Environment: Node ${env.node} · ${env.platform}/${env.arch} · ${env.cpuCount}× ${env.cpuModel} · ${env.totalMemMiB} MiB`
  )
  const configEntries = Object.entries(report.config)
  if (configEntries.length > 0) {
    lines.push(
      `- Config: ${configEntries.map(([key, value]) => `\`${key}=${String(value)}\``).join(' ')}`
    )
  }
  lines.push('')

  const ids = report.scenarios.map((scenario) => scenario.id)
  const metricNames: string[] = []
  for (const scenario of report.scenarios) {
    for (const metric of Object.keys(scenario.metrics)) {
      if (!metricNames.includes(metric)) metricNames.push(metric)
    }
  }
  lines.push('## Metrics')
  lines.push('')
  lines.push(`| metric | ${ids.join(' | ')} |`)
  lines.push(`| --- | ${ids.map(() => '---:').join(' | ')} |`)
  for (const metric of metricNames) {
    lines.push(
      `| ${metric} | ${report.scenarios
        .map((scenario) => formatMetric(scenario.metrics[metric]))
        .join(' | ')} |`
    )
  }
  lines.push('')

  lines.push('## Invariants')
  lines.push('')
  for (const scenario of report.scenarios) {
    const entries = Object.entries(scenario.invariants)
    if (entries.length === 0) continue
    lines.push(
      `- **${scenario.id}** (${scenario.label}): ${entries
        .map(([name, passed]) => `${passed ? '✅' : '❌'} ${name}`)
        .join(' · ')}`
    )
  }
  lines.push('')

  if (report.notes.length > 0) {
    lines.push('## Notes')
    lines.push('')
    for (const note of report.notes) lines.push(`- ${note}`)
    lines.push('')
  }

  if (comparison) {
    lines.push('## Comparison vs baseline')
    lines.push('')
    lines.push(
      `Baseline generated ${comparison.baselineGeneratedAt}; tolerance ±${comparison.tolerancePct}%. ` +
        `${comparison.regressions.length} regression(s), ${comparison.improvements.length} improvement(s).`
    )
    lines.push('')
    const interesting = comparison.rows.filter((row) => row.verdict !== 'info')
    if (interesting.length > 0) {
      lines.push('| scenario | metric | baseline | current | Δ% | verdict |')
      lines.push('| --- | --- | ---: | ---: | ---: | --- |')
      for (const row of interesting) {
        const icon =
          row.verdict === 'regression' ? '🔴' : row.verdict === 'improvement' ? '🟢' : '⚪'
        lines.push(
          `| ${row.scenario} | ${row.metric} | ${row.baseline} | ${row.current} | ${
            row.deltaPct === null ? '—' : row.deltaPct
          } | ${icon} ${row.verdict} |`
        )
      }
      lines.push('')
    }
  }
  return `${lines.join('\n')}\n`
}

const stripTrailingSep = (value: string): string => value.replace(/[\\/]+$/, '')
const MACOS_USER_TMP_RE = /\/(?:private\/)?var\/folders\/[^/\s"'`]+\/[^/\s"'`]+\/T(?=[/\s"'`]|$)/g

/** Replaces the home and temp directories so no local user path is ever persisted. */
export function scrubReportText(text: string): string {
  let scrubbed = text
  const tmpRaw = stripTrailingSep(os.tmpdir())
  const replacements: Array<[string, string]> = []
  try {
    const tmpReal = stripTrailingSep(realpathSync(os.tmpdir()))
    if (tmpReal && tmpReal !== tmpRaw) replacements.push([tmpReal, '<tmp>'])
  } catch {
    // Ignore if tmpdir cannot be resolved.
  }
  if (tmpRaw) replacements.push([tmpRaw, '<tmp>'])
  const home = stripTrailingSep(os.homedir())
  if (home) replacements.push([home, '<home>'])
  for (const [needle, replacement] of replacements) {
    if (needle.length > 1) scrubbed = scrubbed.split(needle).join(replacement)
  }
  return scrubbed.replace(MACOS_USER_TMP_RE, '<tmp>')
}

export function loadBaselineReport(file: string): BenchReport {
  const parsed: unknown = JSON.parse(readFileSync(path.resolve(file), 'utf8'))
  assertBenchReportShape(parsed)
  return parsed
}

export interface EmitReportResult {
  comparison: ComparisonResult | null
  exitCode: number
}

/**
 * Writes `--out` JSON / `--markdown-out` Markdown, prints a summary (or the raw JSON with
 * `--json`), applies `--compare`, and returns the exit code the CLI should use.
 */
export function emitReport(report: BenchReport, args: CommonBenchArgs): EmitReportResult {
  assertBenchReportShape(report)
  let comparison: ComparisonResult | null = null
  if (args.compare) {
    comparison = compareReports(loadBaselineReport(args.compare), report, args.tolerancePct)
  }
  const json = scrubReportText(
    `${JSON.stringify(comparison ? { ...report, comparison } : report, null, 2)}\n`
  )
  const markdown = scrubReportText(renderMarkdown(report, comparison))
  if (args.out) {
    mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
    writeFileSync(path.resolve(args.out), json, 'utf8')
  }
  if (args.markdownOut) {
    mkdirSync(path.dirname(path.resolve(args.markdownOut)), { recursive: true })
    writeFileSync(path.resolve(args.markdownOut), markdown, 'utf8')
  }
  if (args.json) {
    process.stdout.write(json)
  } else {
    process.stdout.write(markdown)
    if (args.out)
      process.stdout.write(`JSON report -> ${scrubReportText(path.resolve(args.out))}\n`)
    if (args.markdownOut) {
      process.stdout.write(
        `Markdown report -> ${scrubReportText(path.resolve(args.markdownOut))}\n`
      )
    }
  }
  let exitCode = report.ok ? 0 : 1
  if (comparison && args.failOnRegression && comparison.regressions.length > 0) exitCode = 1
  return { comparison, exitCode }
}

/**
 * With `--json`, stdout must carry nothing but the report: route `console.log/info/debug`
 * (module-load logs from real main-process modules) to stderr.
 */
export function routeConsoleToStderr(): void {
  const toStderr = (...values: unknown[]): void => {
    process.stderr.write(
      `${values.map((value) => (typeof value === 'string' ? value : String(value))).join(' ')}\n`
    )
  }
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
}

/** True when `metaUrl` is the module `node`/`tsx` was asked to run. */
export function isEntrypoint(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}

/** Runs a CLI main, mapping its result (or a thrown error) onto `process.exitCode`. */
export function runCli(main: () => Promise<number>): void {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      console.error(
        scrubReportText(error instanceof Error ? (error.stack ?? error.message) : String(error))
      )
      process.exitCode = 1
    })
}
