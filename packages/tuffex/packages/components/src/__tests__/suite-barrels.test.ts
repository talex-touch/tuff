import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest always runs from the tuffex package root (`pnpm -C packages/tuffex test`);
// import.meta.url is unreliable here (vite rewrites it root-relative).
const TUFFEX_ROOT = process.cwd()
const SRC_DIR = join(TUFFEX_ROOT, 'packages/components/src')
const PACKAGES_ROOT = resolve(TUFFEX_ROOT, '..')

const MODULAR_BARRELS = [
  { pkg: '@talex-touch/tuffex', path: join(SRC_DIR, 'components.ts'), minCount: 100 },
  { pkg: '@talex-touch/tuffex-fx', path: join(PACKAGES_ROOT, 'tuffex-fx/src/components.ts'), minCount: 40 },
  { pkg: '@talex-touch/tuffex-ai', path: join(PACKAGES_ROOT, 'tuffex-ai/src/components.ts'), minCount: 30 },
  { pkg: '@talex-touch/tuffex-charts', path: join(PACKAGES_ROOT, 'tuffex-charts/src/components.ts'), minCount: 3 },
  { pkg: '@talex-touch/tuffex-editors', path: join(PACKAGES_ROOT, 'tuffex-editors/src/components.ts'), minCount: 2 },
  { pkg: '@talex-touch/tuffex-terminal', path: join(PACKAGES_ROOT, 'tuffex-terminal/src/components.ts'), minCount: 1 },
] as const

function exportDirs(barrelPath: string): string[] {
  if (!existsSync(barrelPath))
    throw new Error(`suite-barrels: missing ${barrelPath} — cwd anchor broken?`)
  const source = readFileSync(barrelPath, 'utf-8')
  return [...source.matchAll(/^export \* from '\.\/([a-z0-9-]+)\/index'$/gm)].map(match => match[1]!)
}

describe('modular package barrels', () => {
  it('removed legacy monolithic base/pro/ai suite barrels from Layer 1', () => {
    for (const legacy of ['base/index.ts', 'pro/index.ts', 'ai/index.ts']) {
      expect(existsSync(join(SRC_DIR, legacy)), `legacy barrel ${legacy} should be removed`).toBe(false)
    }
  })

  it('parses export lines from every modular package barrel (positive control)', () => {
    for (const barrel of MODULAR_BARRELS) {
      expect(exportDirs(barrel.path).length, barrel.pkg).toBeGreaterThanOrEqual(barrel.minCount)
    }
  })

  it('partitions all components across the 6 modular packages with zero overlap and matches components-lifecycle.json', () => {
    const union: string[] = []
    for (const barrel of MODULAR_BARRELS) {
      union.push(...exportDirs(barrel.path))
    }

    expect(union.length, 'modular package barrels overlap').toBe(new Set(union).size)

    const lifecycle = JSON.parse(readFileSync(join(TUFFEX_ROOT, 'components-lifecycle.json'), 'utf-8'))
    const registered = Object.keys(lifecycle.components || {})
    expect([...union].sort(), 'modular package barrels drift from components-lifecycle.json').toEqual([...registered].sort())
  })
})
