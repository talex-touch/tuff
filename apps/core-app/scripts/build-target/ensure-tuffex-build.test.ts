import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)

const { REQUIRED_TUFFEX_PACKAGES, ensureTuffexBuild, shouldSkipTuffexBuild } =
  require('../ensure-tuffex-build.cjs') as {
    REQUIRED_TUFFEX_PACKAGES: Array<{ name: string; dir: string; artifacts: string[] }>
    ensureTuffexBuild: (options: {
      env?: Record<string, string | undefined>
      workspaceRoot: string
      runPackageBuild?: (packageName: string) => void
    }) => { built: boolean; skipped: boolean; reason: string }
    shouldSkipTuffexBuild: (options: {
      env?: Record<string, string | undefined>
      workspaceRoot: string
    }) => { skip: boolean; reason: string }
  }

const tempRoots: string[] = []
const EXPECTED_PACKAGES = REQUIRED_TUFFEX_PACKAGES.map((pkg) => pkg.name)

function createWorkspaceFixture(withBuiltArtifacts: boolean): string {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'tuff-ensure-tuffex-'))
  tempRoots.push(workspaceRoot)
  if (withBuiltArtifacts) {
    for (const pkg of REQUIRED_TUFFEX_PACKAGES) {
      for (const rel of pkg.artifacts) {
        const full = path.join(workspaceRoot, pkg.dir, rel)
        mkdirSync(path.dirname(full), { recursive: true })
        writeFileSync(full, 'export {}\n')
      }
    }
  }
  return workspaceRoot
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('ensureTuffexBuild', () => {
  it('builds the @talex-touch/tuffex package suite for standalone local runs when TUFF_SKIP_TUFFEX_BUILD is unset', () => {
    const workspaceRoot = createWorkspaceFixture(true)
    const builtPackages: string[] = []

    const result = ensureTuffexBuild({
      env: {},
      workspaceRoot,
      runPackageBuild: (pkg) => builtPackages.push(pkg)
    })

    expect(result).toEqual({ built: true, skipped: false, reason: 'flag-not-set' })
    expect(builtPackages).toEqual(EXPECTED_PACKAGES)
  })

  it('reuses prebuilt @talex-touch/tuffex suite artifacts when TUFF_SKIP_TUFFEX_BUILD=1 and dist exists', () => {
    const workspaceRoot = createWorkspaceFixture(true)
    const builtPackages: string[] = []

    const result = ensureTuffexBuild({
      env: { TUFF_SKIP_TUFFEX_BUILD: '1' },
      workspaceRoot,
      runPackageBuild: (pkg) => builtPackages.push(pkg)
    })

    expect(result).toEqual({ built: false, skipped: true, reason: 'prebuilt-artifacts-present' })
    expect(builtPackages).toEqual([])
  })

  it('still builds the @talex-touch/tuffex package suite when TUFF_SKIP_TUFFEX_BUILD=1 but dist artifacts are missing', () => {
    const workspaceRoot = createWorkspaceFixture(false)
    const builtPackages: string[] = []

    expect(
      shouldSkipTuffexBuild({ env: { TUFF_SKIP_TUFFEX_BUILD: 'true' }, workspaceRoot })
    ).toEqual({ skip: false, reason: 'artifacts-missing' })

    const result = ensureTuffexBuild({
      env: { TUFF_SKIP_TUFFEX_BUILD: 'true' },
      workspaceRoot,
      runPackageBuild: (pkg) => builtPackages.push(pkg)
    })

    expect(result).toEqual({ built: true, skipped: false, reason: 'artifacts-missing' })
    expect(builtPackages).toEqual(EXPECTED_PACKAGES)
  })
})
