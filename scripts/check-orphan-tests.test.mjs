import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'vitest'
import {
  COVERAGE,
  coverageFor,
  findOrphans,
  findTestFiles,
  isGeneratedBuildDirectory,
  KNOWN_ORPHANS,
  partitionKnown,
} from './check-orphan-tests.mjs'

function withTempRepo(run) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'orphan-tests-'))
  try {
    return run(root)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('check-orphan-tests blind-spot guards', () => {
  it('traverses authored build/ source directories while skipping generated node-gyp build/ output', () => {
    withTempRepo((root) => {
      mkdirSync(path.join(root, 'apps/tuff-web/build'), { recursive: true })
      writeFileSync(path.join(root, 'apps/tuff-web/build/scaffold.test.ts'), 'export {}\n')

      mkdirSync(path.join(root, 'packages/tuff-native/build/Release'), { recursive: true })
      writeFileSync(path.join(root, 'packages/tuff-native/build/config.gypi'), '{}\n')
      writeFileSync(path.join(root, 'packages/tuff-native/build/Release/artifact.test.js'), 'export {}\n')

      assert.equal(isGeneratedBuildDirectory(path.join(root, 'apps/tuff-web/build')), false)
      assert.equal(isGeneratedBuildDirectory(path.join(root, 'packages/tuff-native/build')), true)

      const found = findTestFiles(root)
      assert.deepEqual(found, ['apps/tuff-web/build/scaffold.test.ts'])
    })
  })

  it('does not hide apps/core-app/scripts/search-index-stress behind the blanket apps/core-app root', () => {
    const stressFile = 'apps/core-app/scripts/search-index-stress/monitor/sample.test.ts'
    const normalFile = 'apps/core-app/src/main/example.test.ts'

    assert.equal(coverageFor(stressFile, COVERAGE), undefined)
    assert.equal(coverageFor(normalFile, COVERAGE)?.root, 'apps/core-app')

    const orphans = findOrphans([stressFile, normalFile], COVERAGE)
    assert.deepEqual(orphans, [stressFile])

    const partitioned = partitionKnown(orphans, KNOWN_ORPHANS)
    assert.deepEqual(partitioned.unexpected, [])
    assert.deepEqual(partitioned.staleEntries, [])
  })

  it('covers apps/tuff-web/build/scaffold.test.ts through nexus-razor-ci.yml', () => {
    const entry = coverageFor('apps/tuff-web/build/scaffold.test.ts', COVERAGE)
    assert.equal(entry?.root, 'apps/tuff-web')
    assert.equal(entry?.workflow, '.github/workflows/nexus-razor-ci.yml')
  })

  it('ratchets prefix-based KNOWN_ORPHANS entries so empty exemptions fail as stale', () => {
    const known = [{ prefix: 'apps/core-app/scripts/search-index-stress', reason: 'x'.repeat(50) }]
    assert.deepEqual(partitionKnown([], known), {
      unexpected: [],
      staleEntries: ['apps/core-app/scripts/search-index-stress'],
    })
  })
})
