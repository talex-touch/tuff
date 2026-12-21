import { describe, expect, it } from 'vitest'
import {
  buildReport,
  cacheRatio,
  compareMetrics,
  computeMetrics,
  diagnose,
  distribution,
  main,
  parseArgs,
  parseTraceLines,
  percentile,
  renderMarkdown,
  renderText
} from './agent-turn-trace-report.mjs'

interface FixtureStep {
  step: number
  interStepGapMs?: number | null
  promptTokens?: number
  cacheReadTokens?: number
  tools?: Array<{ isError?: boolean; truncated?: boolean }>
}

function trace(overrides: Record<string, unknown> = {}, steps: FixtureStep[] = []) {
  return {
    schemaVersion: 1,
    turnId: `t-${Math.random().toString(36).slice(2)}`,
    conversationIdHash: '0123456789abcdef',
    executor: 'pi',
    provider: 'openai',
    model: 'gpt-5',
    status: 'completed',
    errorCode: null,
    recovered: false,
    startedAt: 1,
    endedAt: 2,
    admitMs: 1,
    contextPrepMs: 20,
    runtimeReadyMs: 5,
    warmPoolHit: true,
    ttftMs: 400,
    totalMs: 2000,
    approvalWaitMs: 0,
    modelSteps: steps.length,
    toolCallCount: 0,
    mainLoopLagMaxMs: 0,
    coalescedFrames: 10,
    rawDeltas: 30,
    persistFlushCount: 3,
    persistMaxMs: 10,
    ...overrides,
    steps: steps.map((step) => ({
      step: step.step,
      llmRequestMs: 100,
      llmTtftMs: 50,
      toolExecMs: 0,
      approvalWaitMs: 0,
      interStepGapMs: step.interStepGapMs ?? (step.step === 1 ? null : 10),
      promptTokens: step.promptTokens ?? 1000,
      completionTokens: 10,
      cacheReadTokens: step.cacheReadTokens ?? (step.step >= 2 ? 900 : 0),
      cacheHitRatio: null,
      toolCalls: (step.tools ?? []).map((tool) => ({
        toolId: 'bash',
        durationMs: 5,
        approvalWaitMs: 0,
        isError: tool.isError === true,
        errorCode: tool.isError ? 'TOOL_EXECUTION_FAILED' : null,
        outputBytes: 10,
        truncated: tool.truncated === true
      }))
    }))
  }
}

const toNdjson = (traces: unknown[]) => traces.map((t) => JSON.stringify(t)).join('\n')

describe('percentile', () => {
  it('uses nearest-rank on sorted finite values', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i) // 100..1 unsorted
    expect(percentile(values, 50)).toBe(50)
    expect(percentile(values, 95)).toBe(95)
    expect(percentile(values, 99)).toBe(99)
    expect(percentile(values, 100)).toBe(100)
    expect(percentile(values, 0)).toBe(1)
    expect(percentile([7], 99)).toBe(7)
    expect(percentile([3, 1, 2], 50)).toBe(2)
    expect(percentile([], 50)).toBeNull()
    expect(percentile([Number.NaN, null as unknown as number, 4], 50)).toBe(4)
  })
})

describe('distribution', () => {
  it('handles sample sets far beyond the argument-spread limit', () => {
    const values = Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 300_000)
    const d = distribution(values)
    expect(d.count).toBe(300_000)
    expect(d.max).toBe(299_999)
    expect(d.p50).toBe(149_999)
    expect(d.p99).toBe(296_999)
  })
})

describe('cacheRatio', () => {
  it('matches the recorder cache rule', () => {
    expect(cacheRatio(1000, 700)).toBeCloseTo(0.7)
    expect(cacheRatio(100, 300)).toBeCloseTo(0.75)
    expect(cacheRatio(0, 0)).toBeNull()
  })
})

describe('parseTraceLines', () => {
  it('skips blank, malformed and unsupported-schema lines', () => {
    const text = [
      JSON.stringify(trace()),
      '',
      '   ',
      '{not json',
      '[1,2,3]',
      'null',
      JSON.stringify({ ...trace(), schemaVersion: 2 }),
      JSON.stringify(trace({ executor: 'codex' }))
    ].join('\r\n')
    const parsed = parseTraceLines(text)
    expect(parsed.traces).toHaveLength(2)
    expect(parsed.malformed).toBe(3)
    expect(parsed.unsupported).toBe(1)
    expect(parsed.traces.map((t: { executor: string }) => t.executor)).toEqual(['pi', 'codex'])
  })

  it('handles empty input', () => {
    const parsed = parseTraceLines('')
    expect(parsed.traces).toEqual([])
    const report = buildReport(parsed)
    expect(report.metrics.turns).toBe(0)
    expect(report.metrics.latency.totalMs.p95).toBeNull()
    expect(report.metrics.warmPoolHitRate).toBeNull()
    expect(report.warnings).toEqual([])
    expect(renderMarkdown(report)).toContain('No thresholds crossed.')
  })

  it('tolerates traces with missing/invalid fields', () => {
    const parsed = parseTraceLines(
      JSON.stringify({ schemaVersion: 1, steps: [null, { step: 'x', toolCalls: [null, {}] }] })
    )
    const metrics = computeMetrics(parsed.traces)
    expect(metrics.turns).toBe(1)
    expect(metrics.toolCalls).toBe(1)
    expect(metrics.byExecutor).toBeUndefined()
    expect(parsed.traces[0].executor).toBe('unknown')
  })
})

describe('computeMetrics', () => {
  it('computes rates, averages and step >= 2 cache hit rate', () => {
    const traces = parseTraceLines(
      toNdjson([
        trace({ warmPoolHit: true }, [
          { step: 1, promptTokens: 1000, cacheReadTokens: 0, tools: [{}, { isError: true }] },
          { step: 2, promptTokens: 1000, cacheReadTokens: 800, tools: [{ truncated: true }] }
        ]),
        trace({ warmPoolHit: false, executor: 'claude' }, [
          { step: 1, promptTokens: 2000, cacheReadTokens: 1000, tools: [{}] }
        ]),
        trace({ warmPoolHit: null })
      ])
    ).traces
    const metrics = computeMetrics(traces)
    expect(metrics.turns).toBe(3)
    expect(metrics.warmPoolHitRate).toBe(0.5)
    expect(metrics.cacheHitRate).toBeCloseTo(1800 / 4000)
    expect(metrics.multiStepCacheHitRate).toBeCloseTo(0.8)
    expect(metrics.toolErrorRate).toBe(0.25)
    expect(metrics.truncatedToolRate).toBe(0.25)
    expect(metrics.avgModelSteps).toBe(1)
    expect(metrics.avgToolCalls).toBeCloseTo(4 / 3)
    expect(metrics.latency.interStepGapMs.count).toBe(1)
    expect(metrics.statusCounts).toEqual({ completed: 3 })
  })
})

describe('diagnose', () => {
  it('emits concrete threshold warnings', () => {
    const traces = parseTraceLines(
      toNdjson(
        Array.from({ length: 20 }, (_, i) =>
          trace({ warmPoolHit: i % 2 === 0, mainLoopLagMaxMs: 120 }, [
            { step: 1, tools: [{ isError: true }, {}] },
            { step: 2, interStepGapMs: 150, cacheReadTokens: 100 }
          ])
        )
      )
    ).traces
    const warnings = diagnose(computeMetrics(traces))
    const byCode = Object.fromEntries(warnings.map((w: { code: string }) => [w.code, w]))
    expect(byCode.INTER_STEP_GAP_P95_HIGH).toMatchObject({ value: 150, threshold: 80 })
    expect(byCode.MULTI_STEP_CACHE_LOW).toMatchObject({ threshold: 0.7 })
    expect(byCode.WARM_POOL_HIT_LOW).toMatchObject({ value: 0.5, threshold: 0.9 })
    expect(byCode.TOOL_ERROR_RATE_HIGH).toMatchObject({ value: 0.5, threshold: 0.15 })
    expect(byCode.MAIN_LOOP_LAG_HIGH).toMatchObject({ value: 120, threshold: 50 })
    expect(byCode.TTFT_SLOW).toBeUndefined()
  })

  it('stays quiet on healthy traces', () => {
    const traces = parseTraceLines(
      toNdjson(Array.from({ length: 10 }, () => trace({}, [{ step: 1 }, { step: 2 }])))
    ).traces
    expect(diagnose(computeMetrics(traces))).toEqual([])
  })
})

describe('compareMetrics / baseline', () => {
  it('reports regressions beyond tolerance and ignores improvements/noise', () => {
    const base = computeMetrics(
      parseTraceLines(
        toNdjson(
          Array.from({ length: 10 }, () =>
            trace({ ttftMs: 400, totalMs: 2000 }, [{ step: 1 }, { step: 2 }])
          )
        )
      ).traces
    )
    const candidate = computeMetrics(
      parseTraceLines(
        toNdjson(
          Array.from({ length: 10 }, () =>
            trace({ ttftMs: 600, totalMs: 1500, contextPrepMs: 22, warmPoolHit: false }, [
              { step: 1 },
              { step: 2, cacheReadTokens: 500 }
            ])
          )
        )
      ).traces
    )
    const { regressions, deltas } = compareMetrics(base, candidate)
    const names = regressions.map((r: { metric: string }) => r.metric)
    expect(names).toContain('ttftMs.p95')
    expect(names).toContain('warmPoolHitRate')
    expect(names).toContain('multiStepCacheHitRate')
    expect(names).not.toContain('totalMs.p95') // improvement
    expect(names).not.toContain('contextPrepMs.p95') // +2ms is within absolute tolerance
    const ttft = deltas.find((d: { metric: string }) => d.metric === 'ttftMs.p95')
    expect(ttft).toMatchObject({ base: 400, candidate: 600, delta: 200, relative: 0.5 })
  })

  it('renders baseline sections in markdown and text', () => {
    const baseline = parseTraceLines(toNdjson([trace({ ttftMs: 100 })]))
    const candidate = parseTraceLines(toNdjson([trace({ ttftMs: 900 })]))
    const report = buildReport(candidate, baseline)
    expect(report.baseline.comparison.regressions.length).toBeGreaterThan(0)
    expect(renderMarkdown(report)).toContain('## Baseline comparison')
    expect(renderMarkdown(report)).toContain('ttftMs.p95')
    expect(renderText(report)).toContain('REGRESSION ttftMs.p95: +800ms (+800.0%)')
  })
})

describe('buildReport', () => {
  it('includes a per-executor breakdown', () => {
    const report = buildReport(
      parseTraceLines(
        toNdjson([
          trace({ executor: 'pi' }),
          trace({ executor: 'codex', warmPoolHit: false }),
          trace({ executor: 'codex' })
        ])
      )
    )
    expect(Object.keys(report.byExecutor)).toEqual(['codex', 'pi'])
    expect(report.byExecutor.codex.turns).toBe(2)
    expect(report.byExecutor.codex.warmPoolHitRate).toBe(0.5)
    expect(renderMarkdown(report)).toContain('| codex | 2 |')
  })
})

describe('CLI', () => {
  function run(argv: string[], files: Record<string, string>) {
    const out: string[] = []
    const err: string[] = []
    const written: Record<string, string> = {}
    const code = main(argv, {
      readFile: (file: string) => {
        if (!(file in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return files[file]
      },
      writeFile: (file: string, data: string) => {
        written[file] = data
      },
      stdout: (data: string) => out.push(data),
      stderr: (data: string) => err.push(data)
    })
    return { code, out: out.join(''), err: err.join(''), written }
  }

  it('parses arguments', () => {
    expect(
      parseArgs(['a.jsonl', '--baseline', 'b.jsonl', '--json', '--out', 'r.json'])
    ).toMatchObject({
      input: 'a.jsonl',
      baseline: 'b.jsonl',
      json: true,
      out: 'r.json'
    })
    expect(() => parseArgs(['--bogus'])).toThrow('Unknown option')
  })

  it('emits JSON, markdown and text reports', () => {
    const files = { 'c.jsonl': toNdjson([trace()]), 'b.jsonl': toNdjson([trace()]) }
    const json = run(['c.jsonl', '--baseline', 'b.jsonl', '--json'], files)
    expect(json.code).toBe(0)
    const parsed = JSON.parse(json.out)
    expect(parsed.metrics.turns).toBe(1)
    expect(parsed.baseline.metrics.turns).toBe(1)
    expect(run(['c.jsonl', '--markdown'], files).out).toContain('# Agent Turn Waterfall Report')
    expect(run(['c.jsonl'], files).out).toContain('Agent turn waterfall: 1 turns')
    const toFile = run(['c.jsonl', '--markdown', '--out', 'report.md'], files)
    expect(toFile.out).toBe('')
    expect(toFile.written['report.md']).toContain('## Latency')
  })

  it('fails cleanly on usage errors and unreadable input without echoing paths', () => {
    expect(run([], {}).code).toBe(2)
    const missing = run(['/Users/alice/missing.jsonl'], {})
    expect(missing.code).toBe(1)
    expect(missing.err).toContain('ENOENT')
    expect(missing.err).not.toContain('/Users/alice')
  })
})
