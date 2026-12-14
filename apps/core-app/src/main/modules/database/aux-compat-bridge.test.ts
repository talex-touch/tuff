import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { describe, expect, it, vi } from 'vitest'
import type * as schema from '../../db/schema'
import {
  AUX_COPY_TABLES,
  AUX_MIGRATION_MARKER_KEY,
  AuxCompatMigrationBridge,
  DB_AUX_DISABLED_DEPRECATION_CODE,
  DB_AUX_LEGACY_COPY_DEPRECATION_CODE,
  reportAuxCompatDeprecations,
  resolveAuxCompatPolicy
} from './aux-compat-bridge'

describe('AuxCompatMigrationBridge & legacy env deprecation gating', () => {
  it('defaults to aux enabled + legacy copy enabled with zero deprecation notices', () => {
    const policy = resolveAuxCompatPolicy({})
    expect(policy).toEqual({
      auxEnabled: true,
      legacyCopyEnabled: true,
      deprecationNotices: []
    })

    const log = { warn: vi.fn() }
    reportAuxCompatDeprecations(log, policy)
    expect(log.warn).not.toHaveBeenCalled()
    expect(AUX_COPY_TABLES.length).toBeGreaterThan(0)
    expect(AUX_MIGRATION_MARKER_KEY).toBe('db.aux.migration.v2.complete')
  })

  it('emits structured deprecation notices when TUFF_DB_AUX_ENABLED=0 or TUFF_DB_AUX_LEGACY_COPY is set', () => {
    const policy = resolveAuxCompatPolicy({
      TUFF_DB_AUX_ENABLED: '0',
      TUFF_DB_AUX_LEGACY_COPY: '0'
    })

    expect(policy.auxEnabled).toBe(false)
    expect(policy.legacyCopyEnabled).toBe(false)
    expect(policy.deprecationNotices.map((item) => item.code)).toEqual([
      DB_AUX_DISABLED_DEPRECATION_CODE,
      DB_AUX_LEGACY_COPY_DEPRECATION_CODE
    ])

    const log = { warn: vi.fn() }
    reportAuxCompatDeprecations(log, policy)
    expect(log.warn).toHaveBeenCalledTimes(2)
    expect(log.warn).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('DEPRECATED: TUFF_DB_AUX_ENABLED=0'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: DB_AUX_DISABLED_DEPRECATION_CODE,
          envVar: 'TUFF_DB_AUX_ENABLED',
          rawValue: '0'
        })
      })
    )
    expect(log.warn).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('DEPRECATED: TUFF_DB_AUX_LEGACY_COPY'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: DB_AUX_LEGACY_COPY_DEPRECATION_CODE,
          envVar: 'TUFF_DB_AUX_LEGACY_COPY',
          rawValue: '0'
        })
      })
    )
  })

  it('skips ATTACH and hot-table copy when TUFF_DB_AUX_LEGACY_COPY=0 on an unmarked profile', async () => {
    const bridge = new AuxCompatMigrationBridge()
    const markerSpy = vi.spyOn(bridge, 'hasMigrationMarker').mockResolvedValue(false)
    const auxClient = {
      execute: vi.fn()
    } as unknown as Client
    const primaryDb = {} as LibSQLDatabase<typeof schema>
    const log = { info: vi.fn(), warn: vi.fn() }

    const result = await bridge.migrateHotTablesToAux({
      auxClient,
      primaryDb,
      mainDbPath: '/tmp/database.db',
      auxDbPath: '/tmp/database-aux.db',
      env: { TUFF_DB_AUX_LEGACY_COPY: '0' },
      log
    })

    expect(markerSpy).toHaveBeenCalledWith(primaryDb)
    expect(result).toEqual({ phase: 'skipped-disabled', copiedTables: 0 })
    expect(auxClient.execute).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('DEPRECATED: TUFF_DB_AUX_LEGACY_COPY'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: DB_AUX_LEGACY_COPY_DEPRECATION_CODE
        })
      })
    )
  })

  it('returns skipped-marker before legacyCopyEnabled=false when the profile is already migrated', async () => {
    const bridge = new AuxCompatMigrationBridge()
    vi.spyOn(bridge, 'hasMigrationMarker').mockResolvedValue(true)

    const auxClient = {
      execute: vi.fn()
    } as unknown as Client
    const primaryDb = {} as LibSQLDatabase<typeof schema>
    const log = { info: vi.fn(), warn: vi.fn() }

    const result = await bridge.migrateHotTablesToAux({
      auxClient,
      primaryDb,
      mainDbPath: '/tmp/database.db',
      auxDbPath: '/tmp/database-aux.db',
      env: { TUFF_DB_AUX_LEGACY_COPY: '0' },
      log
    })

    expect(result).toEqual({ phase: 'skipped-marker', copiedTables: 0 })
    expect(auxClient.execute).not.toHaveBeenCalled()
  })

  it('skips ATTACH and hot-table copy when the migration completion marker is already present', async () => {
    const bridge = new AuxCompatMigrationBridge()
    vi.spyOn(bridge, 'hasMigrationMarker').mockResolvedValue(true)

    const auxClient = {
      execute: vi.fn()
    } as unknown as Client
    const primaryDb = {} as LibSQLDatabase<typeof schema>
    const log = { info: vi.fn(), warn: vi.fn() }

    const result = await bridge.migrateHotTablesToAux({
      auxClient,
      primaryDb,
      mainDbPath: '/tmp/database.db',
      auxDbPath: '/tmp/database-aux.db',
      env: {},
      log
    })

    expect(result).toEqual({ phase: 'skipped-marker', copiedTables: 0 })
    expect(auxClient.execute).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })
})
