import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  assertBenchReportShape,
  compareReports,
  createReport,
  metricDirection,
  percentile,
  renderMarkdown,
  scrubReportText,
  summarize
} from './agent-bench-shared'
import {
  planStreamWorkload,
  runStreamingBurstBenchmark,
  runStreamingScenario
} from './agent-streaming-burst-benchmark'

// Same host boundaries `workspace-message-assembler.consumer.test.ts` isolates; the coalescer,
// assembler, runtime sanitizer, wire merge helpers, and libSQL persistence all stay real.
vi.mock('../src/main/modules/sentry/sentry-service', () => {
  const service = {
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  }
  return {
    SentryServiceModule: class {},
    getSentryService: vi.fn(() => service),
    setSentryServiceInstance: vi.fn()
  }
})
vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn(),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))
vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false, windows: false, macOS: false, linux: false }
}))
vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp'),
    isPackaged: false,
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: vi.fn(() => false),
      getSwitchValue: vi.fn(() => '')
    }
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  powerMonitor: { on: vi.fn(), off: vi.fn(), getSystemIdleTime: vi.fn(() => 0) },
  utilityProcess: {}
}))
vi.mock('../src/main/modules/ai/agents', () => ({ agentManager: {}, toolRegistry: {} }))
vi.mock('../src/main/modules/ai/intelligence-sdk', () => ({ tuffIntelligence: {} }))
vi.mock('../src/main/modules/ai/intelligence-mcp-registry', () => ({
  intelligenceMcpRegistry: {}
}))
vi.mock('../src/main/modules/tool-gateway', () => ({ toolGatewayModule: {} }))

describe('agent streaming burst benchmark', () => {
  it('plans byte-identical workloads from the same seed and consistent expectations', () => {
    const shape = { rounds: 3, burstSize: 16 }
    const first = planStreamWorkload(42, shape)
    const second = planStreamWorkload(42, shape)
    const other = planStreamWorkload(43, shape)

    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(JSON.stringify(first)).not.toBe(JSON.stringify(other))

    const text = first.events.filter((event) => event.type === 'text')
    const thinking = first.events.filter((event) => event.type === 'thinking')
    expect(text).toHaveLength(first.textDeltas)
    expect(thinking).toHaveLength(first.thinkingDeltas)
    expect(text.map((event) => (event.type === 'text' ? event.delta : '')).join('')).toBe(
      first.expectedText
    )
    expect(first.toolCalls).toBe(3)
    expect(first.expectedText).toContain('```ts')
    expect(first.expectedText).toContain('```diff')
    // Bursts are bounded: no run of more than `burstSize` deltas without a yield.
    let run = 0
    for (const event of first.events) {
      if (event.type === 'text' || event.type === 'thinking') run += 1
      else run = 0
      expect(run).toBeLessThanOrEqual(shape.burstSize)
    }
  })

  it('drives the real coalescer -> assembler -> wire -> libSQL pipeline with exact parity', async () => {
    const shape = { rounds: 2, burstSize: 16 }
    const result = await runStreamingScenario({ streams: 3, shape, burstGapMs: 1, seed: 7 })
    const expectedDeltas = [0, 1, 2]
      .map((index) => planStreamWorkload(7 + index * 7919, shape))
      .reduce((sum, workload) => sum + workload.textDeltas + workload.thinkingDeltas, 0)

    for (const [name, passed] of Object.entries(result.invariants)) {
      expect(passed, name).toBe(true)
    }
    expect(result.counters.rawDeltas).toBe(expectedDeltas)
    expect(result.counters.emittedFrames).toBeGreaterThan(0)
    expect(result.counters.emittedFrames).toBeLessThanOrEqual(result.counters.rawDeltas)
    expect(result.counters.persistWrites).toBeGreaterThanOrEqual(3)
    expect(result.metrics.coalesceRatio).toBeGreaterThanOrEqual(1)
    for (const key of [
      'throughputDeltasPerSec',
      'throughputBytesPerSec',
      'eventLoopLagMs.p50',
      'eventLoopLagMs.p95',
      'eventLoopLagMs.p99',
      'eventLoopLagMs.max',
      'persistWriteMs.p50',
      'persistWriteMs.p95',
      'persistWriteMs.max',
      'heapDeltaMiB',
      'rssDeltaMiB'
    ]) {
      expect(typeof result.metrics[key], key).toBe('number')
    }
  }, 60_000)

  it('emits a schema-valid report that compares cleanly against itself', async () => {
    const report = await runStreamingBurstBenchmark({
      scale: 'quick',
      streamCounts: [1, 2],
      burstGapMs: 1
    })
    assertBenchReportShape(report)
    expect(report.ok, report.failures.join('; ')).toBe(true)
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual(['streams-1', 'streams-2'])
    const comparison = compareReports(report, report)
    expect(comparison.regressions).toHaveLength(0)
    const markdown = renderMarkdown(report, comparison)
    expect(markdown).toContain('| metric | streams-1 | streams-2 |')
    expect(markdown).toContain('Comparison vs baseline')
    // Reports carry metrics only - never generated text content.
    expect(JSON.stringify(report)).not.toContain('coalescer.push')
  }, 60_000)
})

describe('agent bench shared report pipeline', () => {
  it('computes nearest-rank percentiles and summaries', () => {
    expect(percentile([], 50)).toBeNull()
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3)
    expect(percentile([5, 1, 3, 2, 4], 100)).toBe(5)
    expect(percentile([5, 1, 3, 2, 4], 0)).toBe(1)
    const summary = summarize([10, 20, 30, 40])
    expect(summary).toMatchObject({ count: 4, min: 10, max: 40, mean: 25, p50: 20 })
    expect(summarize([]).p95).toBeNull()
  })

  it('classifies metric directions and flags regressions beyond tolerance', () => {
    expect(metricDirection('throughputDeltasPerSec')).toBe('higher')
    expect(metricDirection('persistWriteMs.p95')).toBe('lower')
    expect(metricDirection('page25.queries')).toBe('lower')
    expect(metricDirection('rawDeltas')).toBe('info')

    const make = (metrics: Record<string, number>) =>
      createReport('demo', 'quick', {}, [
        { id: 's', label: 's', metrics, invariants: { ok: true } }
      ])
    const baseline = make({
      'lagMs.p95': 10,
      throughputDeltasPerSec: 1000,
      rawDeltas: 5,
      heapDeltaMiB: -6.79,
      rssDeltaMiB: -1.77
    })
    const current = make({
      'lagMs.p95': 20,
      throughputDeltasPerSec: 2000,
      rawDeltas: 9,
      heapDeltaMiB: -1.77,
      rssDeltaMiB: -6.79
    })
    const comparison = compareReports(baseline, current, 15)
    expect(comparison.regressions.map((row) => row.metric)).toEqual(['lagMs.p95', 'heapDeltaMiB'])
    expect(comparison.improvements.map((row) => row.metric)).toEqual([
      'throughputDeltasPerSec',
      'rssDeltaMiB'
    ])
    expect(comparison.rows.find((row) => row.metric === 'heapDeltaMiB')?.deltaPct).toBeCloseTo(
      73.9,
      1
    )
    expect(comparison.rows.find((row) => row.metric === 'rssDeltaMiB')?.deltaPct).toBeCloseTo(
      -283.6,
      1
    )
    expect(comparison.rows.find((row) => row.metric === 'rawDeltas')?.verdict).toBe('info')
  })

  it('rejects malformed reports and scrubs local paths', () => {
    expect(() => assertBenchReportShape({ schemaVersion: 1 })).toThrow(/invalid bench report/)
    const failing = createReport('demo', 'quick', {}, [
      { id: 's', label: 's', metrics: { a: 1 }, invariants: { holds: false } }
    ])
    expect(failing.ok).toBe(false)
    expect(failing.failures).toEqual(['s: holds'])
    expect(scrubReportText(`${os.homedir()}/secret/file`)).toBe('<home>/secret/file')
    expect(scrubReportText(path.join(os.tmpdir(), 'bench.json'))).toBe('<tmp>/bench.json')
    expect(scrubReportText(path.resolve(os.tmpdir()))).toBe('<tmp>')
    expect(scrubReportText('/var/folders/aa/bb123/T/run/idle.json')).toBe('<tmp>/run/idle.json')
  })
})
