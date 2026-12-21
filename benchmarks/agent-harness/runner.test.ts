import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import {
  buildExternalCliArgs,
  createClaudeStreamAccumulator,
  createCodexStreamAccumulator,
  createExternalCliAdapter,
  createPiStreamAccumulator,
} from './adapters/external-cli-adapter'
import { createMockAdapter } from './adapters/mock-adapter'
import {
  createOracleModelClient,
  createScriptedModelClient,
  createTuffPiAdapter,
} from './adapters/tuff-pi-adapter'
import {
  compareReports,
  dominates,
  paretoFrontier,
  passAtK,
  passPowK,
  renderMarkdown,
} from './compare'
import { renderHtmlReport } from './report-html'
import { parseCliArgs, runBenchmark, runTrial, selectTasks } from './runner'
import { ALL_TASKS, getTask } from './tasks/index'

describe('stats, pass@k / pass^k math, Pareto frontier & Harness Tax', () => {
  it('computes unbiased pass@k and pass^k accurately across edge cases', () => {
    expect(passAtK(3, 0, 3)).toBe(0)
    expect(passAtK(3, 1, 3)).toBe(1)
    expect(passAtK(3, 3, 3)).toBe(1)
    expect(passAtK(4, 1, 2)).toBeCloseTo(0.5, 6)
    expect(passAtK(0, 0, 1)).toBe(0)

    expect(passPowK(3, 0, 3)).toBe(0)
    expect(passPowK(3, 2, 3)).toBe(0)
    expect(passPowK(3, 3, 3)).toBe(1)
    expect(passPowK(4, 3, 2)).toBeCloseTo(0.5, 6) // C(3,2)/C(4,2) = 3/6
    expect(passPowK(0, 0, 1)).toBe(0)
  })

  it('computes Pareto dominance accurately', () => {
    expect(dominates({ id: 'a', quality: 1, cost: 0.1 }, { id: 'b', quality: 1, cost: 0.5 })).toBe(true)
    expect(dominates({ id: 'a', quality: 0.8, cost: 0.1 }, { id: 'b', quality: 1.0, cost: 0.5 })).toBe(false)
    const frontier = paretoFrontier([
      { id: 'cheap-good', quality: 0.8, cost: 0.1 },
      { id: 'pricey-great', quality: 1.0, cost: 0.4 },
      { id: 'dominated', quality: 0.8, cost: 0.3 },
      { id: 'strictly-worse', quality: 0.6, cost: 0.5 },
    ])
    expect([...frontier].sort()).toEqual(['cheap-good', 'pricey-great'])
  })

  it('selects stratified tasks across all 4 categories for numeric --tasks N', () => {
    const four = selectTasks('4', ALL_TASKS)
    expect(four).toHaveLength(4)
    expect(new Set(four.map(t => t.category)).size).toBe(4)

    const bugfixes = selectTasks('bugfix', ALL_TASKS)
    expect(bugfixes).toHaveLength(3)
    expect(bugfixes.every(t => t.category === 'bugfix')).toBe(true)
  })

  it('parses CLI flags cleanly and rejects invalid inputs', () => {
    const parsed = parseCliArgs([
      '--harness',
      'mock:oracle-lean,mock:oracle-bloated',
      '--model',
      'anthropic/claude-sonnet-4-5',
      '--tasks',
      '4',
      '--trials',
      '3',
      '--compare',
      'base.json',
      '--fail-on-regression',
    ])
    expect(parsed.harnesses).toEqual(['mock:oracle-lean', 'mock:oracle-bloated'])
    expect(parsed.model).toBe('anthropic/claude-sonnet-4-5')
    expect(parsed.trials).toBe(3)
    expect(parsed.failOnRegression).toBe(true)
    expect(() => parseCliArgs(['--trials', '0'])).toThrow(/positive integer/)
    expect(() => parseCliArgs(['--unknown'])).toThrow(/Unknown argument/)
  })
})

describe('end-to-end controlled-variable benchmark runner & Pareto comparator', () => {
  it('runs all 12 tasks across mock:oracle-lean, mock:oracle-bloated, and mock:baseline-noop on real sandboxes', async () => {
    const report = await runBenchmark({
      adapters: [
        createMockAdapter('oracle-lean'),
        createMockAdapter('oracle-bloated'),
        createMockAdapter('baseline-noop'),
      ],
      tasks: ALL_TASKS,
      trials: 1,
      baselineHarnessId: 'mock:oracle-lean',
    })

    expect(report.tasks).toHaveLength(12)
    expect(report.trials).toHaveLength(36)

    const lean = report.summaries.find(s => s.harnessId === 'mock:oracle-lean')!
    const bloated = report.summaries.find(s => s.harnessId === 'mock:oracle-bloated')!
    const noop = report.summaries.find(s => s.harnessId === 'mock:baseline-noop')!

    // 1. baseline-noop: 0/12, null costPerPass (never Infinity/NaN), never Pareto-optimal.
    expect(noop.passes).toBe(0)
    expect(noop.passAt1).toBe(0)
    expect(noop.passPowK).toBe(0)
    expect(noop.costPerPassUsd).toBeNull()
    expect(noop.paretoOptimal).toBe(false)
    expect(noop.paretoOptimalTime).toBe(false)

    // 2. oracle-lean: 12/12, Pareto-optimal on both cost and time.
    expect(lean.passes).toBe(12)
    expect(lean.passAt1).toBe(1)
    expect(lean.passPowK).toBe(1)
    expect(lean.costPerPassUsd).toBeGreaterThan(0)
    expect(lean.cacheHitRate).toBeGreaterThan(0.75)
    expect(lean.toolErrorRate).toBe(0)
    expect(lean.paretoOptimal).toBe(true)
    expect(lean.paretoOptimalTime).toBe(true)
    expect(lean.dominatedBy).toEqual([])

    // 3. oracle-bloated: 12/12, Pareto-dominated by oracle-lean with measurable Harness Tax.
    expect(bloated.passes).toBe(12)
    expect(bloated.passAt1).toBe(1)
    expect(bloated.paretoOptimal).toBe(false)
    expect(bloated.paretoOptimalTime).toBe(false)
    expect(bloated.dominatedBy).toEqual(['mock:oracle-lean'])
    expect(bloated.cacheHitRate).toBeLessThan(0.25)
    expect(bloated.toolErrorRate).toBeGreaterThan(0)
    expect(bloated.harnessTax).not.toBeNull()
    expect(bloated.harnessTax!.baselineHarnessId).toBe('mock:oracle-lean')
    expect(bloated.harnessTax!.costMultiplier).toBeGreaterThan(5)
    expect(bloated.harnessTax!.tokenMultiplier).toBeGreaterThan(3)
    expect(bloated.harnessTax!.timeMultiplier).toBeGreaterThan(1.5)
    expect(bloated.harnessTax!.passDelta).toBe(0)
    expect(report.pareto.cost).toEqual(['mock:oracle-lean'])
    expect(report.pareto.time).toEqual(['mock:oracle-lean'])

    // 4. Regression comparator detects degradation when candidate drops pass rate / raises cost.
    const degraded = structuredClone(report)
    const degradedLean = degraded.summaries.find(s => s.harnessId === 'mock:oracle-lean')!
    degradedLean.passAt1 = 0.75
    degradedLean.costPerPassUsd = (lean.costPerPassUsd ?? 0) * 2
    const cmp = compareReports(report, degraded)
    expect(cmp.regressions.map(r => r.metric)).toEqual(
      expect.arrayContaining(['passAt1', 'costPerPassUsd']),
    )

    // 5. Markdown & standalone HTML Pareto report rendering (zero external URLs, valid SVG, XSS-safe).
    const md = renderMarkdown(report, cmp)
    expect(md).toContain('## Leaderboard')
    expect(md).toContain('## Harness Tax vs `mock:oracle-lean`')
    expect(md).toContain('## Per-task matrix')
    expect(md).toContain('## Regression check')

    const html = renderHtmlReport(report)
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html.match(/<svg\b/g)?.length).toBe(2)
    expect(html).toContain('Pareto frontier: pass@1 vs cost per pass')
    expect(html).toContain('Pareto frontier: pass@1 vs median wall clock')
    expect(html).toContain('<table id="metrics">')
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/)

    // 6. Privacy invariant: serialized report JSON has zero prompt text, code contents, or local paths.
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(homedir())
    expect(serialized).not.toContain(ALL_TASKS[0]!.prompt.slice(0, 40))
    expect(serialized).not.toContain('tuff-harness-')
  }, 120_000)

  it('escapes HTML-special characters in rendered HTML reports', () => {
    const html = renderHtmlReport({
      schemaVersion: 1,
      kind: 'tuff-agent-harness-benchmark',
      generatedAt: '2026-01-01T00:00:00.000Z',
      config: {
        harnesses: ['<script>alert(1)</script>'],
        model: 'x<img>',
        trials: 1,
        taskIds: ['t<1>'],
        baselineHarnessId: null,
      },
      environment: { node: 'v26', platform: 'darwin', arch: 'arm64' },
      tasks: [{ id: 't<1>', title: '<b>t</b>', category: 'bugfix', difficulty: 'easy' }],
      trials: [],
      summaries: [
        {
          harnessId: '<script>alert(1)</script>',
          label: 'bad',
          kind: 'mock',
          tasks: 1,
          trials: 1,
          passes: 1,
          k: 1,
          passAt1: 1,
          passAtK: 1,
          passPowK: 1,
          totalCostUsd: 0.01,
          costPerPassUsd: 0.01,
          avgCostPerTrialUsd: 0.01,
          medianWallClockMs: 100,
          p95WallClockMs: 100,
          medianTtftMs: 10,
          interStepGapP95Ms: 5,
          avgSteps: 1,
          avgToolCalls: 1,
          toolErrorRate: 0,
          cacheHitRate: 0.5,
          avgPromptTokens: 100,
          avgCompletionTokens: 10,
          tokensPerPass: 110,
          paretoOptimal: true,
          paretoOptimalTime: true,
          dominatedBy: [],
          harnessTax: null,
          simulated: true,
        },
      ],
      perTask: { 't<1>': { '<script>alert(1)</script>': { passes: 1, trials: 1 } } },
      pareto: { cost: ['<script>alert(1)</script>'], time: ['<script>alert(1)</script>'] },
    })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
})

describe('tuffPiAdapter (real @earendil-works/pi-agent-core loop)', () => {
  it('solves a real benchmark task end-to-end through pi-agent-core + sandbox tools + prompt-cache normalization', async () => {
    const adapter = createTuffPiAdapter({ client: createOracleModelClient() })
    expect((await adapter.available()).ok).toBe(true)

    const task = getTask('bugfix-utf16-truncate')
    const trial = await runTrial(adapter, task, 1)

    expect(trial.passed).toBe(true)
    expect(trial.reward).toBe(1)
    expect(trial.status).toBe('completed')
    expect(trial.modelSteps).toBe(3)
    expect(trial.toolCalls).toBe(2) // tuff_list_files + tuff_write_file
    expect(trial.toolErrors).toBe(0)
    expect(trial.promptTokens).toBeGreaterThan(0)
    expect(trial.cacheHitRate).toBeGreaterThan(0)
    expect(trial.contextPeakBytes).toBeGreaterThan(0)
    expect(trial.diff.files).toEqual(['src/truncate.ts'])
    // Privacy: structural transcript only, no source code or user paths.
    const json = JSON.stringify(trial)
    expect(json).not.toContain(homedir())
    expect(json).not.toContain('Array.from(text)')
  })

  it('tracks tool errors and recovery cleanly when a tool call fails before succeeding', async () => {
    let seenCacheKey: string | undefined
    const client = createScriptedModelClient('error-recovery', [
      (req) => {
        seenCacheKey = req.promptCacheKey
        return {
          toolCalls: [{ name: 'tuff_read_file', arguments: { path: 'src/does-not-exist.ts' } }],
          usage: { promptTokens: 200, completionTokens: 20, totalTokens: 220, cost: 0.001 },
        }
      },
      (req) => {
        expect(req.promptCacheKey).toBe(seenCacheKey)
        return {
          toolCalls: [
            {
              name: 'tuff_write_file',
              arguments: {
                path: 'src/truncate.ts',
                content: req.sandbox.task.oracleSolution.files!['src/truncate.ts']!,
              },
            },
          ],
          usage: { promptTokens: 300, completionTokens: 50, totalTokens: 350, cacheReadTokens: 180, cost: 0.0015 },
        }
      },
      () => ({
        text: 'Fixed.',
        usage: { promptTokens: 350, completionTokens: 10, totalTokens: 360, cacheReadTokens: 280, cost: 0.0005 },
      }),
    ])

    const adapter = createTuffPiAdapter({ client })
    const trial = await runTrial(adapter, getTask('bugfix-utf16-truncate'), 1)
    expect(seenCacheKey).toMatch(/^tuff-pc-[0-9a-f]{32}$/)
    expect(trial.passed).toBe(true)
    expect(trial.modelSteps).toBe(3)
    expect(trial.toolCalls).toBe(2)
    expect(trial.toolErrors).toBe(1)
    expect(trial.promptTokens).toBe(850)
    expect(trial.cacheReadTokens).toBe(460)
    expect(trial.costUsd).toBeCloseTo(0.003, 6)
    expect(trial.interStepGapP95Ms).not.toBeNull()
  })
})

describe('externalCliAdapter stream parsers & subprocess harness', () => {
  it('parses Claude stream-json with additive 3-bucket prompt tokens, cache hit rate, tool errors & cost', () => {
    const acc = createClaudeStreamAccumulator()
    acc.ingest('not json noise', 1)
    acc.ingest(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_start', message: { model: 'claude-sonnet-4-5' } },
      }),
      10,
    )
    acc.ingest(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Checking...' } },
      }),
      45,
    )
    acc.ingest(
      JSON.stringify({
        type: 'assistant',
        message: {
          model: 'claude-sonnet-4-5',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/secret/path' } }],
          usage: { input_tokens: 100, cache_creation_input_tokens: 900, cache_read_input_tokens: 0, output_tokens: 30 },
        },
      }),
      100,
    )
    acc.ingest(
      JSON.stringify({
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: 'ENOENT /secret/path' }],
        },
      }),
      130,
    )
    acc.ingest(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_start', message: { model: 'claude-sonnet-4-5' } },
      }),
      155,
    )
    acc.ingest(
      JSON.stringify({
        type: 'result',
        model: 'claude-sonnet-4-5',
        is_error: false,
        num_turns: 2,
        total_cost_usd: 0.0142,
        usage: {
          input_tokens: 200,
          cache_creation_input_tokens: 900,
          cache_read_input_tokens: 1900,
          output_tokens: 120,
        },
      }),
      300,
    )
    const run = acc.finalize(310, 0, false)
    expect(run.status).toBe('completed')
    expect(run.model).toBe('claude-sonnet-4-5')
    expect(run.ttftMs).toBe(45)
    expect(run.modelSteps).toBe(2)
    expect(run.toolCalls).toBe(1)
    expect(run.toolErrors).toBe(1)
    expect(run.stepGapsMs).toEqual([25])
    expect(run.promptTokens).toBe(3000) // 200 + 900 + 1900
    expect(run.cacheReadTokens).toBe(1900)
    expect(run.completionTokens).toBe(120)
    expect(run.costUsd).toBeCloseTo(0.0142, 6)
    expect(JSON.stringify(run.transcript)).not.toContain('/secret/path')
  })

  it('parses Codex exec --json with OpenAI non-additive cached_input_tokens accounting', () => {
    const acc = createCodexStreamAccumulator()
    acc.ingest(JSON.stringify({ type: 'turn.started' }), 5)
    acc.ingest(JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } }), 50)
    acc.ingest(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', exit_code: 1, status: 'failed', aggregated_output: 'fail' },
      }),
      90,
    )
    acc.ingest(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Fixed it.' } }), 140)
    acc.ingest(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 80 },
      }),
      160,
    )
    const run = acc.finalize(165, 0, false)
    expect(run.status).toBe('completed')
    expect(run.modelSteps).toBe(1)
    expect(run.toolCalls).toBe(1)
    expect(run.toolErrors).toBe(1)
    expect(run.ttftMs).toBe(140)
    expect(run.promptTokens).toBe(2000) // NOT 3500!
    expect(run.cacheReadTokens).toBe(1500)
    expect(run.completionTokens).toBe(80)
  })

  it('parses Pi / OMP --mode json streams with additive input+cacheRead+cacheWrite and tool results', () => {
    const acc = createPiStreamAccumulator('pi')
    acc.ingest(JSON.stringify({ type: 'message_start', message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5' } }), 10)
    acc.ingest(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ok' } }), 30)
    acc.ingest(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_end', toolCall: { id: 'c1', name: 'bash' } } }), 60)
    acc.ingest(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          usage: { input: 50, cacheRead: 800, cacheWrite: 150, output: 40, cost: { total: 0.005 } },
        },
      }),
      80,
    )
    acc.ingest(
      JSON.stringify({
        type: 'message_end',
        message: { role: 'toolResult', toolName: 'bash', isError: false, content: [{ type: 'text', text: 'ok' }] },
      }),
      120,
    )
    const run = acc.finalize(130, 0, false)
    expect(run.status).toBe('completed')
    expect(run.provider).toBe('anthropic')
    expect(run.model).toBe('claude-sonnet-4-5')
    expect(run.ttftMs).toBe(30)
    expect(run.toolCalls).toBe(1)
    expect(run.toolErrors).toBe(0)
    expect(run.promptTokens).toBe(1000)
    expect(run.cacheReadTokens).toBe(800)
    expect(run.completionTokens).toBe(40)
    expect(run.costUsd).toBeCloseTo(0.005, 6)
  })

  it('builds valid headless flags for all 4 external CLIs and executes a stub subprocess against a real sandbox', async () => {
    expect(buildExternalCliArgs('claude', { prompt: 'hi', repoDir: '/r', model: 'm' })).toContain('stream-json')
    expect(buildExternalCliArgs('codex', { prompt: 'hi', repoDir: '/r', model: 'm' })).toContain('--json')
    expect(buildExternalCliArgs('pi', { prompt: 'hi', repoDir: '/r', model: 'm' })).toContain('--mode')
    expect(buildExternalCliArgs('omp', { prompt: 'hi', repoDir: '/r', model: 'm' })).toContain('--no-rules')

    const stubDir = await mkdtemp(join(tmpdir(), 'tuff-cli-stub-'))
    try {
      const task = getTask('bugfix-utf16-truncate')
      const fixed = task.oracleSolution.files!['src/truncate.ts']!
      const stubScript = join(stubDir, 'fake-claude.mjs')
      await writeFile(
        stubScript,
        [
          `#!${process.execPath}`,
          `import { writeFileSync } from 'node:fs'`,
          `writeFileSync('src/truncate.ts', ${JSON.stringify(fixed)})`,
          `console.log(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { model: 'stub-m' } } }))`,
          `console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } } }))`,
          `console.log(JSON.stringify({ type: 'result', is_error: false, num_turns: 1, total_cost_usd: 0.002, usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 400, output_tokens: 25 } }))`,
        ].join('\n'),
        'utf8',
      )
      await chmod(stubScript, 0o755)
      const adapter = createExternalCliAdapter('claude', {
        executable: stubScript,
        buildArgs: () => [],
      })
      expect((await adapter.available()).ok).toBe(true)
      const trial = await runTrial(adapter, task, 1)
      expect(trial.passed).toBe(true)
      expect(trial.promptTokens).toBe(500)
      expect(trial.cacheReadTokens).toBe(400)
      expect(trial.cacheHitRate).toBeCloseTo(0.8, 5)
      expect(trial.costUsd).toBeCloseTo(0.002, 6)
    }
    finally {
      await rm(stubDir, { recursive: true, force: true })
    }
  })
})
