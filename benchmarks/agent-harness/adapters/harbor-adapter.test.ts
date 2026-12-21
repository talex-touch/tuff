import type { BenchmarkTask, TrialTraceMetrics } from '../types'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withSandbox } from '../sandbox'
import { ALL_TASKS } from '../tasks/index'
import {
  exportHarborTasks,
  fromHarborTrialResult,
  importHarborTasks,
  parseToml,
  serializeToml,
  toAtifTrajectory,
  toHarborTrialResult,
} from './harbor-adapter'
import { MOCK_PROFILES, synthesizeMockTrace } from './mock-adapter'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'tuff-harbor-test-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeSampleTrial(task: BenchmarkTask, overrides: Partial<TrialTraceMetrics> = {}): TrialTraceMetrics {
  const run = synthesizeMockTrace(MOCK_PROFILES['oracle-bloated'], task, 2)
  return {
    harnessId: 'mock:oracle-bloated',
    taskId: task.id,
    category: task.category,
    trial: 2,
    status: run.status,
    passed: true,
    reward: 1,
    wallClockMs: run.wallClockMs,
    ttftMs: run.ttftMs,
    interStepGapP95Ms: 120,
    modelSteps: run.modelSteps,
    toolCalls: run.toolCalls,
    toolErrors: run.toolErrors,
    promptTokens: run.promptTokens,
    completionTokens: run.completionTokens,
    cacheReadTokens: run.cacheReadTokens,
    cacheHitRate: run.promptTokens > 0 ? run.cacheReadTokens / run.promptTokens : null,
    costUsd: run.costUsd,
    contextPeakBytes: run.contextPeakBytes,
    diff: { filesChanged: 2, insertions: 42, deletions: 7, files: ['src/index.ts', 'package.json'] },
    verifier: { exitCode: 0, timedOut: false, durationMs: 315 },
    transcript: run.transcript,
    provider: run.provider,
    model: run.model,
    simulated: true,
    ...overrides,
  }
}

describe('harbor-adapter TOML serializer & parser', () => {
  it('round-trips scalars, arrays, escapes, and nested tables', () => {
    const original = {
      version: '1.0',
      enabled: true,
      disabled: false,
      count: 42,
      ratio: 3.25,
      note: 'line1\nline2\t"quoted" \\ slash',
      metadata: {
        author_name: 'tuff-bench',
        difficulty: 'hard',
        category: 'tooling',
        tags: ['esm', 'package-exports', 'quotes "here"'],
        tuff_task_id: 'tooling-esm-exports',
        title: 'Fix exports: a "tricky" case',
      },
      verifier: { timeout_sec: 60 },
      agent: { timeout_sec: 300.5 },
      environment: {
        build_timeout_sec: 600,
        cpus: 2,
        memory_mb: 2048,
        storage_mb: 4096,
      },
    }
    const serialized = serializeToml(original)
    expect(parseToml(serialized)).toEqual(original)
  })

  it('parses comments, multiline strings, literal strings, multiline arrays, and inline tables', () => {
    const raw = [
      '# Harbor task config',
      'version = "1.0" # inline comment',
      '',
      '[metadata]',
      'author_name = \'Laude Institute\'',
      'description = """',
      'First line with # not a comment',
      'Second line with "quotes" and \\n newline',
      '"""',
      'raw_block = \'\'\'',
      'C:\\Users\\literal\\path',
      '\'\'\'',
      'tags = [',
      '  "alpha", # first tag',
      '  "beta",',
      ']',
      'nested.flag = true',
      'inline = { cpus = 4, label = "fast" }',
      '',
      '[verifier]',
      'timeout_sec = 120.0',
    ].join('\n')
    const parsed = parseToml(raw)
    expect(parsed.version).toBe('1.0')
    expect(parsed.metadata).toEqual({
      author_name: 'Laude Institute',
      description: 'First line with # not a comment\nSecond line with "quotes" and \n newline\n',
      raw_block: 'C:\\Users\\literal\\path\n',
      tags: ['alpha', 'beta'],
      nested: { flag: true },
      inline: { cpus: 4, label: 'fast' },
    })
    expect(parsed.verifier).toEqual({ timeout_sec: 120 })
  })
})

describe('harbor-adapter export & import round-trip', () => {
  it(
    'exports all 12 built-in tasks, re-imports them faithfully, and verifies baseline fail / oracle pass',
    async () => {
      expect(ALL_TASKS.length).toBe(12)
      const outDir = await makeTempDir('tuff-harbor-export-')
      const written = await exportHarborTasks(ALL_TASKS, outDir)
      expect(written.length).toBe(ALL_TASKS.length)

      // Spot-check Harbor on-disk layout for the first task.
      const firstDir = written[0]!
      expect(await readFile(join(firstDir, 'instruction.md'), 'utf8')).toBe(ALL_TASKS[0]!.prompt)
      const dockerfile = await readFile(join(firstDir, 'environment', 'Dockerfile'), 'utf8')
      expect(dockerfile).toContain('FROM node:24-bookworm-slim')
      expect(dockerfile).toContain('WORKDIR /app')
      expect(dockerfile).toContain('COPY workspace/ /app/')
      expect((await stat(join(firstDir, 'solution', 'solve.sh'))).mode & 0o111).not.toBe(0)
      expect((await stat(join(firstDir, 'tests', 'test.sh'))).mode & 0o111).not.toBe(0)

      // Re-import the whole exported directory and verify metadata + files + prompt.
      const imported = await importHarborTasks(outDir)
      expect(imported.length).toBe(ALL_TASKS.length)
      const byId = new Map(imported.map(task => [task.id, task]))

      for (const orig of ALL_TASKS) {
        const roundTripped = byId.get(orig.id)
        expect(roundTripped, `missing imported task ${orig.id}`).toBeDefined()
        expect(roundTripped!.source).toBe('harbor')
        expect(roundTripped!.title).toBe(orig.title)
        expect(roundTripped!.prompt).toBe(orig.prompt)
        expect(roundTripped!.files).toEqual(orig.files)
        expect(roundTripped!.category).toBe(orig.category)
        expect(roundTripped!.difficulty).toBe(orig.difficulty)
        expect(roundTripped!.tags).toEqual([...orig.tags])
        expect(roundTripped!.verifier.rewardFile).toBe('reward.txt')
        expect(roundTripped!.verifier.command).toEqual(['bash', '{verifierDir}/test.sh'])
        expect(roundTripped!.oracleSolution.shell).toContain(`cd "\${TUFF_BENCH_REPO:-/app}"`)
      }

      // Single-directory import works too.
      const single = await importHarborTasks(firstDir)
      expect(single.length).toBe(1)
      expect(single[0]!.id).toBe(ALL_TASKS[0]!.id)

      // Run EVERY imported task in a real temp sandbox: untouched fails (reward 0), oracle solve.sh passes (reward 1).
      for (const task of imported) {
        const baseline = await withSandbox(task, sandbox => sandbox.verify())
        expect(baseline.passed, `baseline unexpectedly passed for ${task.id}`).toBe(false)
        expect(baseline.reward, `baseline reward for ${task.id}`).toBe(0)

        const oracle = await withSandbox(task, async (sandbox) => {
          await sandbox.applyOracle()
          return await sandbox.verify()
        })
        expect(oracle.passed, `oracle failed for ${task.id}: ${oracle.failureSummary ?? ''}`).toBe(true)
        expect(oracle.reward, `oracle reward for ${task.id}`).toBe(1)
      }
    },
    180_000,
  )

  it('handles oracle file deletes, non-newline files, heredoc collisions, oracle shell, and re-export', async () => {
    const trickyTask: BenchmarkTask = {
      id: 'tooling-tricky-oracle',
      title: 'Handle deletes, special chars, and re-export',
      category: 'tooling',
      difficulty: 'easy',
      tags: ['edge-case'],
      prompt: 'Fix the files.',
      files: {
        'obsolete.txt': 'remove me\n',
        'data.txt': 'old\n',
      },
      verifier: {
        files: {
          'check.mjs': `${[
            'import assert from "node:assert/strict"',
            'import { existsSync, readFileSync } from "node:fs"',
            'import { join } from "node:path"',
            'const repo = process.env.TUFF_BENCH_REPO',
            'assert.equal(existsSync(join(repo, "obsolete.txt")), false)',
            'assert.equal(readFileSync(join(repo, "no-nl.txt"), "utf8"), "raw $HOME \'quote\'")',
            'assert.equal(readFileSync(join(repo, "sub/eof.txt"), "utf8"), "__TUFF_ORACLE_EOF__\\nok\\n")',
            'assert.equal(readFileSync(join(repo, "empty.txt"), "utf8"), "")',
            'assert.equal(readFileSync(join(repo, "from-shell.txt"), "utf8"), "shell-ok\\n")',
          ].join('\n')}\n`,
        },
        command: ['node', '{verifierDir}/check.mjs'],
      },
      oracleSolution: {
        files: {
          'obsolete.txt': null,
          'no-nl.txt': 'raw $HOME \'quote\'',
          'sub/eof.txt': '__TUFF_ORACLE_EOF__\nok\n',
          'empty.txt': '',
        },
        shell: 'printf "shell-ok\\n" > from-shell.txt',
      },
    }

    const dir1 = await makeTempDir('tuff-harbor-tricky-1-')
    await exportHarborTasks([trickyTask], dir1)
    const [imported1] = await importHarborTasks(dir1)
    expect(imported1).toBeDefined()

    // Re-exporting an imported Harbor task should not wrap test.sh recursively.
    const dir2 = await makeTempDir('tuff-harbor-tricky-2-')
    await exportHarborTasks([imported1!], dir2)
    const [imported2] = await importHarborTasks(dir2)

    const baseline = await withSandbox(imported2!, sandbox => sandbox.verify())
    expect(baseline.passed).toBe(false)
    const oracle = await withSandbox(imported2!, async (sandbox) => {
      await sandbox.applyOracle()
      return await sandbox.verify()
    })
    expect(oracle.passed, oracle.failureSummary).toBe(true)
    expect(oracle.reward).toBe(1)
  })

  it('imports a Harbor task whose files sit directly under environment/ (minus Dockerfile/compose)', async () => {
    const dir = await makeTempDir('tuff-harbor-env-fallback-')
    await mkdir(join(dir, 'environment', 'src'), { recursive: true })
    await mkdir(join(dir, 'tests'), { recursive: true })
    await writeFile(join(dir, 'instruction.md'), 'Update src/flag.txt to ok.', 'utf8')
    await writeFile(
      join(dir, 'task.toml'),
      serializeToml({
        version: '1.0',
        metadata: { category: 'unknown-custom-category', difficulty: 'easy', tags: ['custom'] },
        verifier: { timeout_sec: 30 },
        agent: { timeout_sec: 120 },
      }),
      'utf8',
    )
    await writeFile(join(dir, 'environment', 'Dockerfile'), 'FROM node:24\n', 'utf8')
    await writeFile(join(dir, 'environment', 'docker-compose.yaml'), 'services: {}\n', 'utf8')
    await writeFile(join(dir, 'environment', 'src', 'flag.txt'), 'broken\n', 'utf8')
    await writeFile(join(dir, 'tests', 'test.sh'), '#!/usr/bin/env bash\necho 1 > "$HARBOR_VERIFIER_LOGS_DIR/reward.txt"\n', 'utf8')

    const [task] = await importHarborTasks(dir)
    expect(task!.category).toBe('tooling')
    expect(task!.difficulty).toBe('easy')
    expect(task!.agentTimeoutMs).toBe(120_000)
    expect(task!.verifier.timeoutMs).toBe(30_000)
    expect(task!.files).toEqual({ 'src/flag.txt': 'broken\n' })
  })
})

describe('harbor-adapter legacy Terminal-Bench (task.yaml) import', () => {
  it('imports a legacy task.yaml fixture and runs its verifier + solution.sh in a sandbox', async () => {
    const parent = await makeTempDir('tuff-tb-legacy-')
    const taskDir = join(parent, 'legacy-fix-greeting')
    await mkdir(join(taskDir, 'workspace'), { recursive: true })
    await mkdir(join(taskDir, 'tests'), { recursive: true })

    await writeFile(
      join(taskDir, 'task.yaml'),
      [
        'instruction: Fix greeting.txt so it says "hello world".',
        'difficulty: easy',
        'category: bugfix',
        'tags:',
        '  - shell',
        '  - legacy',
        'max_agent_timeout_sec: 180',
        'max_test_timeout_sec: 45',
        '',
      ].join('\n'),
      'utf8',
    )
    await writeFile(join(taskDir, 'workspace', 'greeting.txt'), 'goodbye\n', 'utf8')
    await writeFile(
      join(taskDir, 'tests', 'check.mjs'),
      [
        'import assert from "node:assert/strict"',
        'import { readFileSync } from "node:fs"',
        'import { join } from "node:path"',
        'const text = readFileSync(join(process.env.TUFF_BENCH_REPO, "greeting.txt"), "utf8").trim()',
        'assert.equal(text, "hello world")',
        '',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      join(taskDir, 'run-tests.sh'),
      ['#!/usr/bin/env bash', 'set -euo pipefail', 'node "$TEST_DIR/check.mjs"', ''].join('\n'),
      'utf8',
    )
    await writeFile(
      join(taskDir, 'solution.sh'),
      ['#!/usr/bin/env bash', 'set -euo pipefail', `cd "\${TUFF_BENCH_REPO:-/app}"`, 'echo "hello world" > greeting.txt', ''].join('\n'),
      'utf8',
    )

    const tasks = await importHarborTasks(parent)
    expect(tasks.length).toBe(1)
    const task = tasks[0]!
    expect(task.id).toBe('legacy-fix-greeting')
    expect(task.source).toBe('terminal-bench')
    expect(task.category).toBe('bugfix')
    expect(task.difficulty).toBe('easy')
    expect(task.tags).toEqual(['shell', 'legacy'])
    expect(task.agentTimeoutMs).toBe(180_000)
    expect(task.verifier.timeoutMs).toBe(45_000)
    expect(task.verifier.command).toEqual([
      'env',
      'TEST_DIR={verifierDir}/tests',
      'bash',
      '{verifierDir}/run-tests.sh',
    ])
    expect(task.files).toEqual({ 'greeting.txt': 'goodbye\n' })

    const baseline = await withSandbox(task, sandbox => sandbox.verify())
    expect(baseline.passed).toBe(false)
    expect(baseline.reward).toBe(0)

    const oracle = await withSandbox(task, async (sandbox) => {
      await sandbox.applyOracle()
      return await sandbox.verify()
    })
    expect(oracle.passed, oracle.failureSummary).toBe(true)
    expect(oracle.reward).toBe(1)
  })
})

describe('harbor-adapter ATIF trajectory & Harbor TrialResult conversion', () => {
  it('converts a trial trace to ATIF-v1.8 with exact metric totals and zero free text', () => {
    const task = ALL_TASKS[0]!
    const trial = makeSampleTrial(task)
    const atif = toAtifTrajectory(trial, {
      startedAt: '2026-01-01T00:00:00.000Z',
      agentVersion: '2.5.0',
    })

    expect(atif.schema_version).toBe('ATIF-v1.8')
    expect(atif.agent.name).toBe(trial.harnessId)
    expect(atif.agent.version).toBe('2.5.0')
    expect(atif.agent.model_name).toBe(trial.model)
    expect(atif.steps.length).toBe(trial.modelSteps)

    // Sequential 1-based step_id, empty messages/args/contents (privacy invariant).
    let sumPrompt = 0
    let sumCompletion = 0
    let sumCached = 0
    for (let i = 0; i < atif.steps.length; i++) {
      const step = atif.steps[i]!
      expect(step.step_id).toBe(i + 1)
      expect(step.source).toBe('agent')
      expect(step.message).toBe('')
      expect(step.timestamp).toMatch(/^2026-01-01T00:00:/)
      sumPrompt += step.metrics?.prompt_tokens ?? 0
      sumCompletion += step.metrics?.completion_tokens ?? 0
      sumCached += step.metrics?.cached_tokens ?? 0
      for (const call of step.tool_calls ?? []) {
        expect(call.arguments).toEqual({})
        expect(call.function_name.length).toBeGreaterThan(0)
      }
      for (const obs of step.observation?.results ?? []) {
        expect(obs.content).toBe('')
        expect(obs.source_call_id).toMatch(/^call_/)
      }
    }

    expect(sumPrompt).toBe(trial.promptTokens)
    expect(sumCompletion).toBe(trial.completionTokens)
    expect(sumCached).toBe(trial.cacheReadTokens)
    expect(atif.final_metrics.total_prompt_tokens).toBe(trial.promptTokens)
    expect(atif.final_metrics.total_completion_tokens).toBe(trial.completionTokens)
    expect(atif.final_metrics.total_cached_tokens).toBe(trial.cacheReadTokens)
    expect(atif.final_metrics.total_cost_usd).toBe(trial.costUsd)
    expect(atif.final_metrics.total_steps).toBe(atif.steps.length)

    // Empty transcript still yields at least one ATIF step.
    const emptyAtif = toAtifTrajectory(makeSampleTrial(task, { transcript: [], status: 'unavailable', errorCode: 'CLI_NOT_FOUND' }))
    expect(emptyAtif.steps.length).toBe(1)
    expect(emptyAtif.steps[0]!.step_id).toBe(1)
    expect(emptyAtif.steps[0]!.message).toBe('')
  })

  it('round-trips TrialTraceMetrics through Harbor result.json (both object and external JSON)', () => {
    const task = ALL_TASKS[6]!
    const trial = makeSampleTrial(task, {
      status: 'completed',
      passed: true,
      reward: 1,
      costUsd: 0.0425,
    })

    const harbor = toHarborTrialResult(trial, task, { startedAt: '2026-01-01T00:00:00.000Z' })
    expect(harbor.schema_version).toBe(1)
    expect(harbor.task_name).toBe(task.id)
    expect(harbor.agent_result?.n_input_tokens).toBe(trial.promptTokens)
    expect(harbor.agent_result?.n_cache_tokens).toBe(trial.cacheReadTokens)
    expect(harbor.agent_result?.n_output_tokens).toBe(trial.completionTokens)
    expect(harbor.agent_result?.cost_usd).toBe(0.0425)
    expect(harbor.verifier_result?.rewards?.reward).toBe(1)
    expect(harbor.exception_info).toBeNull()

    const restored = fromHarborTrialResult(JSON.stringify(harbor))
    expect(restored.harnessId).toBe(trial.harnessId)
    expect(restored.taskId).toBe(trial.taskId)
    expect(restored.category).toBe(trial.category)
    expect(restored.trial).toBe(trial.trial)
    expect(restored.status).toBe(trial.status)
    expect(restored.passed).toBe(true)
    expect(restored.reward).toBe(1)
    expect(restored.promptTokens).toBe(trial.promptTokens)
    expect(restored.completionTokens).toBe(trial.completionTokens)
    expect(restored.cacheReadTokens).toBe(trial.cacheReadTokens)
    expect(restored.cacheHitRate).toBe(trial.cacheHitRate)
    expect(restored.costUsd).toBe(0.0425)
    expect(restored.wallClockMs).toBe(trial.wallClockMs)
    expect(restored.modelSteps).toBe(trial.modelSteps)
    expect(restored.toolCalls).toBe(trial.toolCalls)
    expect(restored.toolErrors).toBe(trial.toolErrors)
    expect(restored.diff).toEqual(trial.diff)
    expect(restored.verifier).toEqual(trial.verifier)
    expect(restored.provider).toBe(trial.provider)
    expect(restored.model).toBe(trial.model)

    // External Harbor result.json without Tuff metadata still converts cleanly.
    const external = fromHarborTrialResult({
      schema_version: 1,
      id: '00000000-0000-4000-a000-000000000001',
      task_name: 'external-tb-task',
      trial_name: 'external-tb-task__claude__t3',
      trial_uri: 'file:///runs/external',
      task_id: { path: 'external-tb-task' },
      source: 'harbor',
      task_checksum: 'deadbeef',
      config: {
        task: { path: 'external-tb-task' },
        agent: { name: 'claude-code', model_name: 'claude-sonnet-4' },
      },
      agent_info: {
        name: 'claude-code',
        version: '1.2.3',
        model_info: { name: 'claude-sonnet-4', provider: 'anthropic' },
      },
      agent_result: {
        n_input_tokens: 10_000,
        n_cache_tokens: 8_000,
        n_output_tokens: 1_200,
        cost_usd: 0.025,
        metadata: null,
      },
      verifier_result: { rewards: { reward: 0 } },
      exception_info: {
        exception_type: 'AgentTimeoutError',
        exception_message: 'Timed out after 300s',
        exception_traceback: '',
        occurred_at: '2026-01-01T00:05:00.000Z',
      },
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:05:02.000Z',
      agent_execution: {
        started_at: '2026-01-01T00:00:00.000Z',
        finished_at: '2026-01-01T00:05:00.000Z',
      },
      verifier: {
        started_at: '2026-01-01T00:05:00.000Z',
        finished_at: '2026-01-01T00:05:02.000Z',
      },
    })
    expect(external.harnessId).toBe('claude-code')
    expect(external.taskId).toBe('external-tb-task')
    expect(external.trial).toBe(3)
    expect(external.status).toBe('timeout')
    expect(external.errorCode).toBe('AgentTimeoutError')
    expect(external.passed).toBe(false)
    expect(external.reward).toBe(0)
    expect(external.promptTokens).toBe(10_000)
    expect(external.cacheReadTokens).toBe(8_000)
    expect(external.completionTokens).toBe(1_200)
    expect(external.cacheHitRate).toBeCloseTo(0.8)
    expect(external.costUsd).toBe(0.025)
    expect(external.wallClockMs).toBe(300_000)
    expect(external.verifier.durationMs).toBe(2_000)
    expect(external.provider).toBe('anthropic')
    expect(external.model).toBe('claude-sonnet-4')
  })
})
