import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { createSandbox, withSandbox } from './sandbox'
import { ALL_TASKS } from './tasks/index'
import { TASK_CATEGORIES } from './types'

describe('sandbox isolation, cleanup and state-based verification', () => {
  it('initializes an isolated git repo, computes diff stats, refuses escapes, and cleans up in finally', async () => {
    const task = ALL_TASKS[0]!
    let capturedRoot = ''
    await withSandbox(task, async (sandbox) => {
      capturedRoot = sandbox.root
      expect(existsSync(sandbox.repoDir)).toBe(true)
      expect(sandbox.initialCommit).toMatch(/^[0-9a-f]{40}$/)

      // Path containment: traversal and .git writes must be refused.
      expect(() => sandbox.resolveInRepo('../escape.txt')).toThrow(/PATH_OUTSIDE_SANDBOX/)
      expect(() => sandbox.resolveInRepo('.git/HEAD')).toThrow(/PATH_OUTSIDE_SANDBOX/)
      expect(() => sandbox.resolveInRepo('/etc/passwd')).toThrow(/PATH_OUTSIDE_SANDBOX/)

      // Initial diff is empty.
      const before = await sandbox.diffStats()
      expect(before.filesChanged).toBe(0)

      // Applying oracle solution changes files and updates diff stats.
      await sandbox.applyOracle()
      const after = await sandbox.diffStats()
      expect(after.filesChanged).toBeGreaterThan(0)
      expect(after.insertions + after.deletions).toBeGreaterThan(0)
    })
    expect(capturedRoot).not.toBe('')
    expect(existsSync(capturedRoot)).toBe(false)
  })

  it('strictly removes temp directory even when the trial callback throws', async () => {
    const task = ALL_TASKS[0]!
    let leakedRoot = ''
    await expect(
      withSandbox(task, async (sandbox) => {
        leakedRoot = sandbox.root
        expect(existsSync(leakedRoot)).toBe(true)
        throw new Error('simulated agent crash')
      }),
    ).rejects.toThrow('simulated agent crash')
    expect(existsSync(leakedRoot)).toBe(false)
  })

  it('redacts sandbox, verifier, and local user paths from failure summaries', async () => {
    const task = ALL_TASKS[0]!
    const sandbox = await createSandbox(task)
    try {
      const result = await sandbox.verify()
      expect(result.passed).toBe(false)
      expect(result.reward).toBe(0)
      if (result.failureSummary) {
        expect(result.failureSummary).not.toContain(sandbox.root)
        expect(result.failureSummary).not.toContain(homedir())
      }
      const redacted = sandbox.redact(`err at ${sandbox.repoDir}/a.ts and ${homedir()}/secret`)
      expect(redacted).not.toContain(sandbox.repoDir)
      expect(redacted).not.toContain(homedir())
    }
    finally {
      await sandbox.cleanup()
    }
    expect(sandbox.isCleaned).toBe(true)
    expect(existsSync(sandbox.root)).toBe(false)
  })
})

describe('built-in 12-task suite baseline vs oracle integrity', () => {
  it('defines exactly 12 unique tasks with 3 per category', () => {
    expect(ALL_TASKS).toHaveLength(12)
    const ids = new Set(ALL_TASKS.map(task => task.id))
    expect(ids.size).toBe(12)
    for (const category of TASK_CATEGORIES) {
      const inCategory = ALL_TASKS.filter(task => task.category === category)
      expect(inCategory, `category ${category}`).toHaveLength(3)
    }
  })

  it('proves every one of the 12 tasks FAILS untouched (0/12) and PASSES with its oracle (12/12)', async () => {
    let baselinePasses = 0
    let oraclePasses = 0

    for (const task of ALL_TASKS) {
      const baseline = await withSandbox(task, sandbox => sandbox.verify())
      if (baseline.passed)
        baselinePasses += 1
      expect(baseline.passed, `baseline unexpectedly passed for ${task.id}`).toBe(false)
      expect(baseline.reward, `baseline reward for ${task.id}`).toBe(0)

      const oracle = await withSandbox(task, async (sandbox) => {
        await sandbox.applyOracle()
        return await sandbox.verify()
      })
      if (oracle.passed)
        oraclePasses += 1
      expect(
        oracle.passed,
        `oracle failed for ${task.id}: ${oracle.failureSummary ?? 'no summary'}`,
      ).toBe(true)
      expect(oracle.reward, `oracle reward for ${task.id}`).toBe(1)
    }

    expect(baselinePasses).toBe(0)
    expect(oraclePasses).toBe(12)
  }, 120_000)
})
