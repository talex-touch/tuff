import { describe, expect, it } from 'vitest'
import {
  auditSensitiveInventoryCoverage,
  extractDrizzleTableNames,
  extractSecureStoreKeyLiterals,
  runInventoryCoverageCheck,
} from './check-sensitive-inventory-coverage.mjs'

describe('check-sensitive-inventory-coverage (L106)', () => {
  it('passes against current repository schema and sensitive-data-inventory.json', () => {
    const report = runInventoryCoverageCheck()
    expect(report.ok).toBe(true)
    expect(report.checkedTables).toBeGreaterThan(20)
    expect(report.uninventoriedTables).toEqual([])
    expect(report.uninventoriedSecureStoreKeys).toEqual([])
  })

  it('fails closed when a new Drizzle table or secure-store key prefix is missing from inventory', () => {
    const tables = extractDrizzleTableNames(`
      export const secretLeak = sqliteTable('untracked_secret_tokens', {})
    `)
    const keys = extractSecureStoreKeyLiterals(`
      await setSecureStoreValue(root, 'shadow.credential.v1', val)
    `)
    const report = auditSensitiveInventoryCoverage({
      inventory: {
        entries: [{ storageLocations: ['secure-store.json: vault.<entryId>'] }],
      },
      schemaTables: tables,
      secureStoreKeys: keys,
    })
    expect(report.ok).toBe(false)
    expect(report.uninventoriedTables).toContain('untracked_secret_tokens')
    expect(report.uninventoriedSecureStoreKeys).toContain('shadow.credential.v1')
  })
})
