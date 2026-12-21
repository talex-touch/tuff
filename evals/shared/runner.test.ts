import type { EvalSuiteDefinition } from './types'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readCombinedBaseline } from '../run-all'
import { composeGraderResults, gradeToolCallSequence } from './graders'
import { AnthropicAdapter, MockModelAdapter } from './providers'
import {
  executeSuiteCli,
  parseEvalCliArgs,
  readEvalSuiteReportJson,
  runEvalSuite,
} from './runner'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tuff-evals-runner-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

const MINI_SUITE: EvalSuiteDefinition<{ expectedTool: string }> = {
  id: 'mini-smoke',
  title: 'Mini Smoke Suite',
  description: 'Minimal deterministic suite verifying runner CLI, trials, out, and compare.',
  cases: [
    {
      id: 'mini-01',
      title: 'Calls required tool then stops',
      description: 'Verifies multi-turn tool call execution and privacy-safe report persistence.',
      tags: ['smoke'],
      systemPrompt: 'SENSITIVE_SYSTEM_PROMPT_MARKER do not persist me',
      initialMessages: [{ role: 'user', content: 'SENSITIVE_USER_PROMPT_MARKER /Users/alice/private' }],
      tools: [
        {
          name: 'tuff_orch_capabilities',
          description: 'Inspect capabilities',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
      executeTool: call => ({
        toolCallId: call.id,
        toolName: call.name,
        output: 'SENSITIVE_RAW_TOOL_OUTPUT_MARKER',
        isError: false,
      }),
      metadata: { expectedTool: 'tuff_orch_capabilities' },
      mockScript: {
        pass: [
          { toolCalls: [{ name: 'tuff_orch_capabilities', arguments: {} }] },
          { assistantText: 'SENSITIVE_ASSISTANT_REPLY_MARKER completed cleanly.' },
        ],
        fail: [
          { assistantText: 'Skipped tool call completely.' },
        ],
      },
    },
  ],
  grade: (evalCase, transcript) =>
    composeGraderResults([
      gradeToolCallSequence(transcript, {
        requiredTools: [evalCase.metadata.expectedTool],
        minCalls: 1,
      }),
    ]),
}

describe('evals/shared/runner', () => {
  it('parses CLI arguments and rejects invalid flags', () => {
    const parsed = parseEvalCliArgs([
      '--mock',
      '--trials',
      '3',
      '--case',
      'mini-01',
      '--out',
      'evals/runs/out.json',
      '--compare',
      'evals/runs/base.json',
      '--fail-on-regression',
    ])
    expect(parsed.mock).toBe(true)
    expect(parsed.trials).toBe(3)
    expect(parsed.caseId).toBe('mini-01')
    expect(parsed.failOnRegression).toBe(true)

    expect(() => parseEvalCliArgs(['--trials', '0'])).toThrow(/Invalid --trials/)
    expect(() => parseEvalCliArgs(['--provider', 'invalid'])).toThrow(/Unsupported --provider/)
    expect(() => parseEvalCliArgs(['--bogus-flag'])).toThrow(/Unknown CLI flag/)
  })

  it('runs multiple trials, writes privacy-safe JSON reports, and detects regressions on --compare', async () => {
    const dir = await makeTempDir()
    const baselinePath = path.join(dir, 'baseline.json')
    const candidatePath = path.join(dir, 'candidate.json')
    const outputLines: string[] = []

    const baseRes = await executeSuiteCli(
      MINI_SUITE,
      ['--mock', '--trials', '3', '--out', baselinePath],
      { stdout: text => outputLines.push(text) },
    )
    expect(baseRes.exitCode).toBe(0)
    expect(baseRes.report.summary.totalTrials).toBe(3)
    expect(baseRes.report.summary.overallPassRate).toBe(1)
    expect(baseRes.report.summary.meanPassAtK).toBe(1)
    expect(baseRes.report.summary.meanPassPowK).toBe(1)

    // Privacy invariant: persisted JSON must never contain raw prompt, assistant reply, raw tool output, or local paths
    const rawReportText = await readFile(baselinePath, 'utf8')
    expect(rawReportText).not.toContain('SENSITIVE_SYSTEM_PROMPT_MARKER')
    expect(rawReportText).not.toContain('SENSITIVE_USER_PROMPT_MARKER')
    expect(rawReportText).not.toContain('SENSITIVE_RAW_TOOL_OUTPUT_MARKER')
    expect(rawReportText).not.toContain('SENSITIVE_ASSISTANT_REPLY_MARKER')
    expect(rawReportText).not.toContain('/Users/alice')

    // Candidate running adversarial --mock-fail against passing baseline must trip --fail-on-regression
    const regRes = await executeSuiteCli(
      MINI_SUITE,
      [
        '--mock-fail',
        '--trials',
        '2',
        '--out',
        candidatePath,
        '--compare',
        baselinePath,
        '--fail-on-regression',
        '--quiet',
      ],
    )
    expect(regRes.report.summary.overallPassRate).toBe(0)
    expect(regRes.report.summary.costPerPassUsd).toBeNull()
    expect(regRes.comparison?.hasRegression).toBe(true)
    expect(regRes.exitCode).toBe(1)
  })

  it('throws clear errors on missing caseId or malformed baseline JSON', async () => {
    const adapter = new MockModelAdapter({ cases: MINI_SUITE.cases, mode: 'pass' })
    await expect(
      runEvalSuite(MINI_SUITE, { adapter, mode: 'mock', caseId: 'does-not-exist' }),
    ).rejects.toThrow(/not found/)

    const dir = await makeTempDir()
    const badJsonPath = path.join(dir, 'malformed.json')
    await writeFile(badJsonPath, '{ not valid json', 'utf8')
    await expect(readEvalSuiteReportJson(badJsonPath)).rejects.toThrow(/malformed JSON/)
    await expect(readCombinedBaseline(badJsonPath)).rejects.toThrow(/malformed JSON/)

    const missingPath = '/Users/alice/private/nonexistent-baseline.json'
    try {
      await readCombinedBaseline(missingPath)
      expect.unreachable('readCombinedBaseline must reject missing files')
    }
    catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      expect(msg).toContain('Unable to read baseline report file:')
      expect(msg).toContain('<local-user-path>')
      expect(msg).not.toContain('/Users/alice')
    }
  })

  it('includes Anthropic cache_creation_input_tokens in inputTokens, totalTokens, and cost', async () => {
    const mockFetch: typeof fetch = async () =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'ok' }],
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 2000,
            cache_read_input_tokens: 7000,
            output_tokens: 500,
          },
        }),
      }) as Response

    const adapter = new AnthropicAdapter({
      apiKey: 'test-key-not-real',
      model: 'claude-sonnet-4-20250514',
      fetchImpl: mockFetch,
    })
    const res = await adapter.completeTurn({
      caseId: 'mini-01',
      turnIndex: 0,
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    })

    expect(res.usage?.inputTokens).toBe(10_000)
    expect(res.usage?.cachedInputTokens).toBe(7_000)
    expect(res.usage?.cacheCreationInputTokens).toBe(2_000)
    expect(res.usage?.outputTokens).toBe(500)
    expect(res.usage?.totalTokens).toBe(10_500)
    // (1000 * 3.0 + 7000 * 0.3 + 2000 * 3.75 + 500 * 15.0) / 1e6 = 0.0201
    expect(res.usage?.estimatedCostUsd).toBeCloseTo(0.0201, 6)
  })
})
