import type { Client } from '@libsql/client'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { loggerWarnMock, loggerInfoMock, loggerErrorMock, loggerDebugMock } = vi.hoisted(() => ({
  loggerWarnMock: vi.fn(),
  loggerInfoMock: vi.fn(),
  loggerErrorMock: vi.fn(),
  loggerDebugMock: vi.fn()
}))

vi.mock('../../utils/logger', () => {
  const logger = {
    warn: loggerWarnMock,
    info: loggerInfoMock,
    error: loggerErrorMock,
    debug: loggerDebugMock,
    child: vi.fn()
  }
  logger.child.mockReturnValue(logger)
  return {
    createLogger: vi.fn(() => logger)
  }
})

import {
  APP_CONFIG_LEGACY_BACKEND_DEPRECATION_CODE,
  APP_CONFIG_LEGACY_MIRROR_DEPRECATION_CODE,
  ApplicationConfigRepository,
  readStartupAppConfig,
  resolveAppConfigBackend,
  resolveAppConfigLegacyMirrorEnabled
} from './app-config-repository'

const MIGRATION_URL = new URL(
  '../../../../resources/db/migrations/0029_app_config_sot.sql',
  import.meta.url
)

describe('ApplicationConfigRepository legacy mirror retirement & rollback bridge', () => {
  let rootDir = ''
  let legacyRoot = ''
  let databasePath = ''
  let client: Client | null = null

  beforeEach(async () => {
    vi.clearAllMocks()
    rootDir = await mkdtemp(path.join(tmpdir(), 'tuff-app-config-repo-'))
    legacyRoot = path.join(rootDir, 'config')
    databasePath = path.join(rootDir, 'app-config.sqlite')
    await mkdir(legacyRoot, { recursive: true })
    client = createClient({ url: `file:${databasePath}` })
    const migration = await readFile(MIGRATION_URL, 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.execute(statement)
    }
  })

  afterEach(async () => {
    client?.close()
    client = null
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it('defaults to SQLite SoT with legacy dual-write mirror enabled (for pre-ready readers and rollback) and no deprecation warnings', async () => {
    expect(resolveAppConfigBackend({})).toBe('sqlite')
    expect(resolveAppConfigLegacyMirrorEnabled({})).toBe(true)
    expect(loggerWarnMock).not.toHaveBeenCalled()

    const repository = new ApplicationConfigRepository({
      client,
      legacyRoot,
      env: {}
    })
    expect(repository.isLegacyMirrorEnabled()).toBe(true)

    const init = await repository.initialize()
    expect(init.backend).toBe('sqlite')

    // Pre-ready startup reader contract (e.g., sentry-config.json opt-out must stay mirrored on disk).
    await repository.persist({
      key: 'sentry-config.json',
      serialized: JSON.stringify({ enabled: false }),
      revision: 1,
      deleted: false
    })

    const rows = await client!.execute({
      sql: 'SELECT value, revision, deleted FROM app_config_entries WHERE key = ?',
      args: ['sentry-config.json']
    })
    expect(rows.rows).toHaveLength(1)
    expect(JSON.parse(String(rows.rows[0]!.value))).toEqual({ enabled: false })
    const sentryMirrorPath = path.join(legacyRoot, 'sentry-config.json')
    expect(existsSync(sentryMirrorPath)).toBe(true)
    expect(JSON.parse(await readFile(sentryMirrorPath, 'utf8'))).toEqual({ enabled: false })

    // Rollback contract: updates and deletes stay mirrored so SQLite init failure never resurrects deleted keys.
    await repository.persist({
      key: 'ephemeral.json',
      serialized: JSON.stringify({ temp: true }),
      revision: 1,
      deleted: false
    })
    expect(existsSync(path.join(legacyRoot, 'ephemeral.json'))).toBe(true)

    await repository.persist({
      key: 'ephemeral.json',
      serialized: '{}',
      revision: 2,
      deleted: true
    })
    expect(existsSync(path.join(legacyRoot, 'ephemeral.json'))).toBe(false)

    // Simulate restart where SQLite initialization fails and repository falls back to legacy JSON files.
    const brokenClient = {
      execute: vi.fn(async () => {
        throw new Error('SQLITE_CORRUPT')
      })
    } as unknown as Client
    const fallbackRepo = new ApplicationConfigRepository({
      client: brokenClient,
      legacyRoot,
      env: {}
    })
    const fallbackInit = await fallbackRepo.initialize()
    expect(fallbackInit.backend).toBe('legacy')
    expect(fallbackInit.fallbackReason).toBe('sqlite-initialization-failed')
    expect(fallbackRepo.getRecord('sentry-config.json')?.data).toEqual({ enabled: false })
    expect(fallbackRepo.getRecord('ephemeral.json')).toBeNull()
    expect(loggerWarnMock).not.toHaveBeenCalled()
  })

  it('emits structured deprecation warnings when TALEX_CONFIG_LEGACY_MIRROR is explicitly overridden', async () => {
    const disabledOverride = resolveAppConfigLegacyMirrorEnabled({
      TALEX_CONFIG_LEGACY_MIRROR: '0'
    })
    expect(disabledOverride).toBe(false)
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.stringContaining('DEPRECATED: TALEX_CONFIG_LEGACY_MIRROR'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: APP_CONFIG_LEGACY_MIRROR_DEPRECATION_CODE,
          envVar: 'TALEX_CONFIG_LEGACY_MIRROR',
          rawValue: '0',
          enabled: false
        })
      })
    )

    loggerWarnMock.mockClear()
    const repository = new ApplicationConfigRepository({
      client,
      legacyRoot,
      env: { TALEX_CONFIG_LEGACY_MIRROR: '0' }
    })
    expect(repository.isLegacyMirrorEnabled()).toBe(false)
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.stringContaining('DEPRECATED: TALEX_CONFIG_LEGACY_MIRROR'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: APP_CONFIG_LEGACY_MIRROR_DEPRECATION_CODE,
          envVar: 'TALEX_CONFIG_LEGACY_MIRROR',
          rawValue: '0',
          enabled: false
        })
      })
    )

    await repository.initialize()
    await repository.persist({
      key: 'app-setting.ini',
      serialized: JSON.stringify({ mirror: false }),
      revision: 2,
      deleted: false
    })

    const mirrorPath = path.join(legacyRoot, 'app-setting.ini')
    expect(existsSync(mirrorPath)).toBe(false)
  })

  it('preserves explicit TALEX_CONFIG_STORAGE_BACKEND=legacy rollback while emitting a structured deprecation warning', async () => {
    const legacyFile = path.join(legacyRoot, 'app-setting.ini')
    await writeFile(legacyFile, JSON.stringify({ rollback: 'from-legacy' }), 'utf8')

    const repository = new ApplicationConfigRepository({
      client,
      legacyRoot,
      env: { TALEX_CONFIG_STORAGE_BACKEND: 'legacy' }
    })

    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.stringContaining('DEPRECATED: TALEX_CONFIG_STORAGE_BACKEND=legacy'),
      expect.objectContaining({
        meta: expect.objectContaining({
          deprecationCode: APP_CONFIG_LEGACY_BACKEND_DEPRECATION_CODE,
          envVar: 'TALEX_CONFIG_STORAGE_BACKEND',
          value: 'legacy'
        })
      })
    )
    expect(repository.isLegacyMirrorEnabled()).toBe(false)

    const init = await repository.initialize()
    expect(init.backend).toBe('legacy')
    expect(repository.getRecord('app-setting.ini')?.data).toEqual({ rollback: 'from-legacy' })

    await repository.persist({
      key: 'app-setting.ini',
      serialized: JSON.stringify({ rollback: 'updated' }),
      revision: 2,
      deleted: false
    })
    expect(JSON.parse(await readFile(legacyFile, 'utf8'))).toEqual({ rollback: 'updated' })

    const startup = await readStartupAppConfig({
      databasePath,
      legacyRoot,
      key: 'app-setting.ini',
      env: { TALEX_CONFIG_STORAGE_BACKEND: 'legacy' }
    })
    expect(startup).toEqual({
      settings: { rollback: 'updated' },
      source: 'legacy',
      fallbackReason: 'explicit-legacy-backend'
    })
  })
})
