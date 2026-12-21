import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditR5ThinReExports,
  evaluatePlatformBranchRatchet,
  parsePlatformBranchInventoryBaseline,
  scanPlatformBranches,
} from './check-platform-branch-ratchet.mjs'

describe('platform branch ratchet & R5 thin re-export audit (L117)', () => {
  it('parses the latest baseline table from docs/engineering/platform-branch-inventory.md', () => {
    const inventoryMd = fs.readFileSync(
      path.resolve(process.cwd(), 'docs/engineering/platform-branch-inventory.md'),
      'utf8',
    )
    const baseline = parsePlatformBranchInventoryBaseline(inventoryMd)
    expect(baseline.comparisonBranches).toBe(301)
    expect(baseline.switchBranches).toBe(2)
    expect(baseline.totalBranches).toBe(303)
    expect(baseline.totalOccurrences).toBe(430)
  })

  it('fails CI when a net new uncategorized raw process.platform branch is introduced', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-platform-ratchet-'))
    try {
      const inventoryPath = path.join(tmpDir, 'platform-branch-inventory.md')
      const mainSrcDir = path.join(tmpDir, 'src', 'main')
      const filesDir = path.join(mainSrcDir, 'modules', 'box-tool', 'addon', 'files')
      fs.mkdirSync(filesDir, { recursive: true })

      fs.writeFileSync(
        inventoryPath,
        [
          '| 用途 | 次数 | 说明 |',
          '|---|--:|---|',
          '| 比较（`===` / `!==`） | **2** | 基准 |',
          '| `switch (process.platform)` | **0** | 基准 |',
          '| **合计** | **2** | 基准 |',
        ].join('\n'),
      )

      // Baseline-compliant: 2 raw comparison branches + 1 dataPass (not a branch) + 1 comment (ignored)
      fs.writeFileSync(
        path.join(mainSrcDir, 'service.ts'),
        [
          '// process.platform === "darwin" comment is ignored',
          'export const meta = { platform: process.platform }',
          'export const isMac = process.platform === "darwin"',
          'export const isWin = process.platform === "win32"',
        ].join('\n'),
      )
      // Test files must be ignored by ratchet
      fs.writeFileSync(
        path.join(mainSrcDir, 'service.test.ts'),
        'export const testBranch = process.platform === "linux"\n',
      )

      const ok = evaluatePlatformBranchRatchet({ inventoryPath, mainSrcDir, filesAddonDir: filesDir })
      expect(ok.passed).toBe(true)
      expect(ok.live.totalBranches).toBe(2)
      expect(ok.live.dataPassOccurrences).toBe(1)

      // Introduce 1 net new uncategorized raw process.platform branch -> ratchet fails
      fs.writeFileSync(
        path.join(mainSrcDir, 'new-feature.ts'),
        'export const bad = process.platform === "linux" ? 1 : 0\n',
      )
      const regressed = evaluatePlatformBranchRatchet({
        inventoryPath,
        mainSrcDir,
        filesAddonDir: filesDir,
      })
      expect(regressed.passed).toBe(false)
      expect(regressed.deltaFromBaseline.uncategorizedRawBranches).toBe(1)
      expect(
        regressed.failures.some((f: string) => f.startsWith('R6_UNCATEGORIZED_BRANCH_RATCHET_EXCEEDED')),
      ).toBe(true)
    }
    finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('audits R5 thin re-export drift and catches duplicate re-export collisions', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-r5-reexport-'))
    try {
      fs.writeFileSync(path.join(tmpDir, 'real-module.ts'), 'export function work() { return 1 }\n')
      fs.writeFileSync(path.join(tmpDir, 'barrel-a.ts'), 'export { work } from \'./real-module\'\n')
      fs.writeFileSync(path.join(tmpDir, 'barrel-b.ts'), 'export { work } from \'./real-module\'\n')

      const audit = auditR5ThinReExports(tmpDir, { maxThinReExportFiles: 5 })
      expect(audit.passed).toBe(false)
      expect(audit.thinReExportFiles).toHaveLength(2)
      expect(audit.duplicateSymbolCollisions).toEqual([
        { symbol: 'work', files: ['barrel-a.ts', 'barrel-b.ts'] },
      ])
    }
    finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('scans the live CoreApp main source cleanly with documented boundary awareness', () => {
    const liveScan = scanPlatformBranches(path.resolve(process.cwd(), 'apps/core-app/src/main'))
    expect(liveScan.scannedFiles).toBeGreaterThan(100)
    expect(liveScan.totalBranches).toBeGreaterThan(0)
    expect(liveScan.uncategorizedRawBranches).toBeLessThan(liveScan.totalBranches)

    const liveResult = evaluatePlatformBranchRatchet()
    expect(liveResult.passed).toBe(true)
  })
})
