import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { exportHarborTasks, importHarborTasks } from '../adapters/harbor-adapter'
import { HARBOR_EXTERNAL_TASKS } from './harbor-external-suite'
import { selfCheckTask } from './self-check'

describe('harbor external 10-task engineering suite', () => {
  it('contains 10 uniquely identified self-contained tasks', () => {
    expect(HARBOR_EXTERNAL_TASKS).toHaveLength(10)
    const ids = new Set(HARBOR_EXTERNAL_TASKS.map(task => task.id))
    expect(ids.size).toBe(10)
  })

  it('verifies 0/10 baseline pass and 10/10 oracle pass inside isolated sandboxes', async () => {
    const results = await Promise.all(HARBOR_EXTERNAL_TASKS.map(task => selfCheckTask(task)))
    const baselinePasses = results.filter(r => r.baseline.passed).map(r => r.taskId)
    const oracleFailures = results.filter(r => !r.oracle.passed).map(r => `${r.taskId}: ${r.oracle.failureSummary ?? 'failed'}`)

    expect(baselinePasses).toEqual([])
    expect(oracleFailures).toEqual([])
    expect(results.every(r => r.ok)).toBe(true)
  }, 60_000)

  it('round-trips all 10 tasks losslessly through Harbor exportHarborTasks -> importHarborTasks', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tuff-harbor-ext-roundtrip-'))
    try {
      const writtenDirs = await exportHarborTasks(HARBOR_EXTERNAL_TASKS, tmpDir)
      expect(writtenDirs).toHaveLength(10)

      const imported = await importHarborTasks(tmpDir)
      expect(imported).toHaveLength(10)

      const byId = new Map(imported.map(task => [task.id, task]))
      for (const original of HARBOR_EXTERNAL_TASKS) {
        const roundTripped = byId.get(original.id)
        expect(roundTripped, `missing imported task ${original.id}`).toBeDefined()
        expect(roundTripped!.title).toBe(original.title)
        expect(roundTripped!.category).toBe(original.category)
        expect(roundTripped!.difficulty).toBe(original.difficulty)
        expect(Object.keys(roundTripped!.files).sort()).toEqual(Object.keys(original.files).sort())
      }
    }
    finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  }, 30_000)
})
