import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CalculationHistoryStore } from './calculation-history'

const tempDirs: string[] = []

function makeTempFile(name = 'calc-history.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-calc-history-'))
  tempDirs.push(dir)
  return path.join(dir, name)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('CalculationHistoryStore', () => {
  it('enforces a bounded ring buffer and persists atomically across reloads', () => {
    const filePath = makeTempFile()
    let now = 1_700_000_000_000
    const store = new CalculationHistoryStore({
      storagePath: filePath,
      maxEntries: 3,
      now: () => {
        now += 1000
        return now
      }
    })

    store.record({ expression: '1 + 1', result: '2', abilityId: 'preview.expression.basic' })
    store.record({ expression: '2 + 2', result: '4', abilityId: 'preview.expression.basic' })
    store.record({ expression: '3 + 3', result: '6', abilityId: 'preview.expression.basic' })
    store.record({ expression: '4 + 4', result: '8', abilityId: 'preview.expression.basic' })

    expect(store.size()).toBe(3)
    expect(store.list().map((item) => item.expression)).toEqual(['4 + 4', '3 + 3', '2 + 2'])

    const reloaded = new CalculationHistoryStore({ storagePath: filePath, maxEntries: 3 })
    expect(reloaded.list().map((item) => item.result)).toEqual(['8', '6', '4'])
  })

  it('deduplicates identical entries by bumping to the top', () => {
    let now = 1000
    const store = new CalculationHistoryStore({ now: () => (now += 1000) })
    store.record({ expression: '2 + 2', result: '4', abilityId: 'preview.expression.basic' })
    store.record({ expression: '10 * 5', result: '50', abilityId: 'preview.expression.basic' })
    store.record({ expression: '2 + 2', result: '4', abilityId: 'preview.expression.basic' })

    expect(store.size()).toBe(2)
    expect(store.getLatest()?.expression).toBe('2 + 2')
  })

  it('recalls previous numeric answers via ans, last, and $1..$9 safely', () => {
    const store = new CalculationHistoryStore()
    store.record({ expression: '5 - 10', result: '-5', abilityId: 'preview.expression.basic' })
    store.record({ expression: '#3b82f6', result: '#3B82F6', abilityId: 'preview.color' })
    store.record({ expression: '100 / 4', result: '25', abilityId: 'preview.expression.basic' })

    // Latest numeric answer skips non-numeric color hex
    expect(store.resolveRecallReferences('ans * 2')).toEqual({
      resolved: '25 * 2',
      substituted: true
    })
    expect(store.resolveRecallReferences('$1 + $2')).toEqual({
      resolved: '25 + (-5)',
      substituted: true
    })
    expect(store.resolveRecallReferences('2 + 2')).toEqual({
      resolved: '2 + 2',
      substituted: false
    })
  })

  it('searches, removes, and clears entries cleanly and recovers from corrupt JSON', () => {
    const filePath = makeTempFile()
    fs.writeFileSync(filePath, '{corrupt json', 'utf8')
    const store = new CalculationHistoryStore({ storagePath: filePath })
    expect(store.list()).toEqual([])

    const first = store.record({
      expression: '100 USD to CNY',
      result: '725',
      abilityId: 'preview.currency'
    })
    store.record({
      expression: 'H2O',
      result: '18.015',
      primaryUnit: 'g/mol',
      abilityId: 'preview.chemistry.molar-mass'
    })

    expect(store.search('usd')).toHaveLength(1)
    expect(store.search('g/mol')).toHaveLength(1)
    expect(store.removeById(first!.id)).toBe(true)
    expect(store.size()).toBe(1)

    store.clear()
    expect(store.size()).toBe(0)
  })
})
