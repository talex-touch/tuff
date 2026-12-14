import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import process from 'node:process'
import { eq } from 'drizzle-orm'
import * as schema from '../../db/schema'
import { parseSqliteCount } from './wal-maintenance'

export const AUX_MIGRATION_MARKER_KEY = 'db.aux.migration.v2.complete'

export const DB_AUX_DISABLED_DEPRECATION_CODE = 'DB_AUX_DISABLED_DEPRECATED'
export const DB_AUX_LEGACY_COPY_DEPRECATION_CODE = 'DB_AUX_LEGACY_COPY_OVERRIDE_DEPRECATED'

/**
 * Tables copied once from legacy single-file `database.db` into `database-aux.db`
 * when upgrading pre-aux profiles. Isolated in this compatibility bridge so the
 * legacy primary->aux copy path can be retired in one stroke after cutover.
 */
export const AUX_COPY_TABLES = [
  'analytics_snapshots',
  'plugin_analytics',
  'analytics_report_queue',
  'telemetry_upload_stats',
  'recommendation_cache',
  'recommendation_exposure_daily',
  'clipboard_history',
  'clipboard_history_meta',
  'ocr_jobs',
  'ocr_results',
  'config',
  'voice_insights_state',
  'voice_insight_days',
  'voice_insight_captures',
  'voice_polish_telemetry',
  'voice_recognition_records'
] as const

export interface AuxCompatDeprecationNotice {
  code: string
  envVar: 'TUFF_DB_AUX_ENABLED' | 'TUFF_DB_AUX_LEGACY_COPY'
  rawValue: string
  message: string
}

export interface AuxCompatPolicy {
  auxEnabled: boolean
  legacyCopyEnabled: boolean
  deprecationNotices: AuxCompatDeprecationNotice[]
}

export interface AuxCompatLogger {
  info: (message: string, options?: { meta?: Record<string, unknown> }) => void
  warn: (message: string, options?: { error?: unknown; meta?: Record<string, unknown> }) => void
}

export interface AuxCompatMigrationResult {
  phase: 'skipped-unavailable' | 'skipped-disabled' | 'skipped-marker' | 'completed'
  copiedTables: number
}

function parseExplicitBoolean(rawValue: string, defaultValue: boolean): boolean {
  const normalized = rawValue.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false
  return defaultValue
}

/**
 * Evaluates legacy `database-aux.db` compatibility / rollback environment overrides
 * and collects structured deprecation notices whenever legacy overrides are explicitly set.
 */
export function resolveAuxCompatPolicy(
  env: NodeJS.ProcessEnv = process.env,
  runtimeAuxEnabled?: boolean
): AuxCompatPolicy {
  const deprecationNotices: AuxCompatDeprecationNotice[] = []

  const rawAuxEnabled = env.TUFF_DB_AUX_ENABLED
  const envAuxEnabled =
    rawAuxEnabled !== undefined && rawAuxEnabled.trim().length > 0
      ? parseExplicitBoolean(rawAuxEnabled, true)
      : true
  const auxEnabled = runtimeAuxEnabled ?? envAuxEnabled

  if (rawAuxEnabled !== undefined && rawAuxEnabled.trim().length > 0 && !envAuxEnabled) {
    deprecationNotices.push({
      code: DB_AUX_DISABLED_DEPRECATION_CODE,
      envVar: 'TUFF_DB_AUX_ENABLED',
      rawValue: rawAuxEnabled.trim(),
      message:
        'DEPRECATED: TUFF_DB_AUX_ENABLED=0 forces auxiliary tables back onto primary database.db and is scheduled for removal'
    })
  }

  const rawLegacyCopy = env.TUFF_DB_AUX_LEGACY_COPY
  let legacyCopyEnabled = true
  if (rawLegacyCopy !== undefined && rawLegacyCopy.trim().length > 0) {
    legacyCopyEnabled = parseExplicitBoolean(rawLegacyCopy, true)
    deprecationNotices.push({
      code: DB_AUX_LEGACY_COPY_DEPRECATION_CODE,
      envVar: 'TUFF_DB_AUX_LEGACY_COPY',
      rawValue: rawLegacyCopy.trim(),
      message:
        'DEPRECATED: TUFF_DB_AUX_LEGACY_COPY overrides the primary->aux compatibility migration bridge and will be removed once legacy copy retires'
    })
  }

  return {
    auxEnabled,
    legacyCopyEnabled,
    deprecationNotices
  }
}

export function reportAuxCompatDeprecations(
  log: Pick<AuxCompatLogger, 'warn'>,
  policy: AuxCompatPolicy
): void {
  for (const notice of policy.deprecationNotices) {
    log.warn(notice.message, {
      meta: {
        deprecationCode: notice.code,
        envVar: notice.envVar,
        rawValue: notice.rawValue,
        auxEnabled: policy.auxEnabled,
        legacyCopyEnabled: policy.legacyCopyEnabled
      }
    })
  }
}

function escapeSqlPath(filePath: string): string {
  return filePath.replace(/'/g, "''")
}

async function getTableCount(
  executor: Pick<Client, 'execute'>,
  tableName: string
): Promise<number> {
  const rs = await executor.execute(`SELECT count(*) as cnt FROM ${tableName}`)
  const first = (rs.rows?.[0] ?? null) as Record<string, unknown> | null
  if (!first) return 0
  return parseSqliteCount(first.cnt ?? first['count(*)'])
}

/**
 * Column names of `tableName`, in that database's physical order.
 *
 * The aux copy used to be `SELECT *`, which is positional. Physical order is set by the
 * migration history, not by schema.ts: `ALTER TABLE ... ADD COLUMN` appends, so `next_retry_at`
 * (0001), `plugin_version` (0007) and `retention_protected` (0008) sit last in the main
 * database while the freshly written aux DDL places them mid-table. Copying positionally wrote
 * those values into whichever column happened to share the index (#637).
 */
async function getTableColumns(
  executor: Pick<Client, 'execute'>,
  tableName: string,
  schemaName?: string
): Promise<string[]> {
  const pragma = schemaName
    ? `PRAGMA ${schemaName}.table_info(${tableName})`
    : `PRAGMA table_info(${tableName})`
  const rs = await executor.execute(pragma)
  return (rs.rows ?? [])
    .map((row) => (row as unknown as Record<string, unknown>).name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
}

/**
 * @deprecated Isolated legacy primary->aux hot-table compatibility migration bridge.
 *
 * Keeps the one-time copy from primary `database.db` into `database-aux.db` (and its marker in
 * `schema.config`) decoupled from `DatabaseModule` core lifecycle so it can be deleted in one
 * stroke after the legacy primary-table upgrade window closes.
 */
export class AuxCompatMigrationBridge {
  async hasMigrationMarker(primaryDb: LibSQLDatabase<typeof schema> | null): Promise<boolean> {
    if (!primaryDb) return false
    try {
      const row = await primaryDb
        .select({ value: schema.config.value })
        .from(schema.config)
        .where(eq(schema.config.key, AUX_MIGRATION_MARKER_KEY))
        .get()
      return !!row
    } catch {
      return false
    }
  }

  async markMigrationCompleted(
    primaryDb: LibSQLDatabase<typeof schema> | null,
    auxDbPath: string
  ): Promise<void> {
    if (!primaryDb) return
    const payload = JSON.stringify({
      migratedAt: Date.now(),
      auxDbPath
    })
    await primaryDb
      .insert(schema.config)
      .values({
        key: AUX_MIGRATION_MARKER_KEY,
        value: payload
      })
      .onConflictDoUpdate({
        target: schema.config.key,
        set: {
          value: payload
        }
      })
  }

  async migrateHotTablesToAux(options: {
    auxClient: Client | null
    primaryDb: LibSQLDatabase<typeof schema> | null
    mainDbPath: string
    auxDbPath: string
    env?: NodeJS.ProcessEnv
    log: AuxCompatLogger
  }): Promise<AuxCompatMigrationResult> {
    const { auxClient, primaryDb, mainDbPath, auxDbPath, log } = options
    if (!auxClient || !primaryDb || !mainDbPath) {
      return { phase: 'skipped-unavailable', copiedTables: 0 }
    }

    const policy = resolveAuxCompatPolicy(options.env)
    reportAuxCompatDeprecations(log, policy)

    // Always check the completion marker BEFORE honoring legacyCopyEnabled=false:
    // an already-migrated profile can safely activate database-aux.db without copying,
    // whereas an unmarked profile with copying disabled must NOT activate an unmigrated aux DB.
    const marked = await this.hasMigrationMarker(primaryDb)
    if (marked) {
      log.info('Aux hot tables migration marker detected; skipping data copy')
      return { phase: 'skipped-marker', copiedTables: 0 }
    }

    if (!policy.legacyCopyEnabled) {
      log.warn(
        'Aux legacy hot-table copy bridge disabled by TUFF_DB_AUX_LEGACY_COPY for unmigrated profile; retaining primary routing'
      )
      return { phase: 'skipped-disabled', copiedTables: 0 }
    }

    const escapedMainPath = escapeSqlPath(mainDbPath)
    let copiedTables = 0
    await auxClient.execute(`ATTACH DATABASE '${escapedMainPath}' AS coredb`)
    try {
      const tx = await auxClient.transaction('write')
      try {
        for (const table of AUX_COPY_TABLES) {
          // Copy by name, never positionally. Only columns the two schemas share are moved; one
          // side having an extra column is survivable, silently shifting values is not.
          const targetColumns = await getTableColumns(tx, table)
          const sourceColumns = await getTableColumns(tx, table, 'coredb')
          const shared = targetColumns.filter((column) => sourceColumns.includes(column))
          if (shared.length === 0) {
            log.warn(`Aux migration found no shared columns for ${table}; skipping copy`, {
              meta: { targetColumns, sourceColumns }
            })
            continue
          }
          if (shared.length !== targetColumns.length || shared.length !== sourceColumns.length) {
            log.warn(`Aux migration copying a column subset for ${table}`, {
              meta: {
                copied: shared.length,
                targetOnly: targetColumns.filter((c) => !sourceColumns.includes(c)),
                sourceOnly: sourceColumns.filter((c) => !targetColumns.includes(c))
              }
            })
          }
          const columnList = shared.map((column) => `"${column}"`).join(', ')
          await tx.execute(
            `INSERT OR IGNORE INTO ${table} (${columnList}) SELECT ${columnList} FROM coredb.${table}`
          )
          copiedTables += 1
          const sourceCount = await getTableCount(tx, `coredb.${table}`)
          const targetCount = await getTableCount(tx, table)
          if (targetCount < sourceCount) {
            log.warn(`Aux migration verification mismatch for ${table}`, {
              meta: { sourceCount, targetCount }
            })
          }
        }
        await tx.commit()
      } catch (copyError) {
        await tx.rollback().catch(() => undefined)
        throw copyError
      } finally {
        tx.close()
      }
      await this.markMigrationCompleted(primaryDb, auxDbPath)
      log.info('Aux hot tables migration completed', {
        meta: { tables: AUX_COPY_TABLES.length, copiedTables }
      })
      return { phase: 'completed', copiedTables }
    } finally {
      try {
        await auxClient.execute('DETACH DATABASE coredb')
      } catch (error) {
        log.warn('Failed to detach coredb after aux migration', { error })
      }
    }
  }
}
