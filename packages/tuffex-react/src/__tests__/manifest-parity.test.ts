import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMPAT_REGISTRY, getCompatSummary } from '@talex-touch/tuffex-core'
import { describe, expect, it } from 'vitest'
import { REACT_COMPONENT_IDS, REACT_COMPONENTS_MANIFEST } from '../manifest'

const here = dirname(fileURLToPath(import.meta.url))

describe('tuffex-react manifest parity & metadata counts', () => {
  it('matches COMPAT_REGISTRY exported module count and keeps manifest header counts in sync', () => {
    const summary = getCompatSummary()
    expect(REACT_COMPONENT_IDS).toHaveLength(summary.total)
    expect(Object.keys(REACT_COMPONENTS_MANIFEST)).toHaveLength(COMPAT_REGISTRY.length)

    const compatIds = COMPAT_REGISTRY.map(entry => entry.id).sort()
    expect([...REACT_COMPONENT_IDS].sort()).toEqual(compatIds)

    const manifestSource = readFileSync(resolve(here, '../manifest.ts'), 'utf-8')
    expect(manifestSource).toContain(`Complete ${summary.total}-module manifest`)
    expect(manifestSource).toContain(`${summary.byCategory.base}/${summary.byCategory.base} Basics Suite`)
    expect(manifestSource).toContain(`${summary.byCategory.pro}/${summary.byCategory.pro} Pro Suite`)
    expect(manifestSource).toContain(`${summary.byCategory.ai}/${summary.byCategory.ai} AI Suite`)
  })
})
