/**
 * Task-suite self check: every task must FAIL on its untouched fixture and PASS once its oracle
 * solution is applied, on a real temp git sandbox. Used by the tests and by task authors:
 *
 *   nice -n 10 pnpm exec tsx benchmarks/agent-harness/tasks/self-check.ts [task-id …]
 */
import type { BenchmarkTask, VerifierResult } from '../types'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { withSandbox } from '../sandbox'

export interface TaskSelfCheck {
  taskId: string
  baseline: VerifierResult
  oracle: VerifierResult
  ok: boolean
}

export async function selfCheckTask(task: BenchmarkTask): Promise<TaskSelfCheck> {
  const baseline = await withSandbox(task, sandbox => sandbox.verify())
  const oracle = await withSandbox(task, async (sandbox) => {
    await sandbox.applyOracle()
    return await sandbox.verify()
  })
  return { taskId: task.id, baseline, oracle, ok: !baseline.passed && oracle.passed }
}

async function main(): Promise<void> {
  const { ALL_TASKS } = await import('./index')
  const wanted = new Set(process.argv.slice(2))
  const tasks = wanted.size ? ALL_TASKS.filter(task => wanted.has(task.id)) : ALL_TASKS
  let failures = 0
  for (const task of tasks) {
    const result = await selfCheckTask(task)
    if (!result.ok)
      failures += 1
    process.stdout.write(
      `${result.ok ? 'ok  ' : 'FAIL'} ${task.id.padEnd(36)} baseline=${result.baseline.passed ? 'PASS(!)' : 'fail'} oracle=${result.oracle.passed ? 'pass' : 'FAIL(!)'}\n`,
    )
    if (result.baseline.passed)
      process.stdout.write('     baseline unexpectedly passed\n')
    if (!result.oracle.passed)
      process.stdout.write(`     oracle: ${result.oracle.failureSummary ?? 'no output'}\n`)
    if (!result.baseline.passed)
      process.stdout.write(`     baseline: ${result.baseline.failureSummary ?? ''}\n`)
  }
  process.stdout.write(`${tasks.length - failures}/${tasks.length} tasks self-check OK\n`)
  process.exitCode = failures ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
