import fsPromises from 'node:fs/promises'
import { sleep } from '@talex-touch/utils'
import chalk from 'chalk'
import { eq } from 'drizzle-orm'
import { config as configSchema } from '../../../../../db/schema'
import type { DbUtils } from '../../../../../db/utils'
import { logApp } from '../app-provider-log'
import { LogStyle } from '../app-utils'
import type { AppIndexPersistencePort } from './app-index-persistence-service'

export const MISSING_ICON_CONFIG_KEY = 'app_provider_missing_icon_apps'
export const PENDING_DELETION_CONFIG_KEY = 'app_provider_pending_deletion'
export const BACKFILL_LAST_RUN_CONFIG_KEY = 'app_provider_last_backfill'
export const FULL_SYNC_LAST_RUN_CONFIG_KEY = 'app_provider_last_full_sync'
export const MDLS_LAST_SCAN_CONFIG_KEY = 'app_provider_last_mdls_scan'
export const MDLS_LAST_LOCALE_CONFIG_KEY = 'app_provider_last_mdls_locale'
export const FULL_SYNC_PERSIST_RETRY_BASE_DELAY_MS = 200
export const DELETION_GRACE_PERIOD_MS = 3 * 60 * 1000 // 3 minutes grace period
export const DELETION_MIN_MISS_COUNT = 2 // Must be missing for at least 2 scans

export interface PendingDeletionEntry {
  id: number
  path: string
  uniqueId: string
  firstMissedAt: number
  missCount: number
}

export interface MissingAppCandidate {
  id: number
  path: string
  uniqueId: string
}

export interface AppIndexStateStoreDeps {
  getDbUtils: () => DbUtils | null
  persistence: Pick<AppIndexPersistencePort, 'setConfigValue'>
  getFullSyncPersistRetry: () => number
  getConfigTimestamp?: (key: string) => Promise<number | null>
  setConfigTimestamp?: (key: string, timestamp: number) => Promise<boolean>
  pathExists?: (targetPath: string) => boolean | Promise<boolean>
  now?: () => number
  delay?: (ms: number) => Promise<void>
  log?: typeof logApp
}

/**
 * Persisted config-table state and grace-period deletion ledger for `AppProvider`.
 * All config writes flow through `AppIndexPersistencePort.setConfigValue` so single-writer
 * SQLite guarantees remain intact.
 */
export class AppIndexStateStore {
  public volatileLastBackfillTime: number | null = null
  public volatileLastFullSyncTime: number | null = null

  private readonly pathExists: (targetPath: string) => boolean | Promise<boolean>
  private readonly now: () => number
  private readonly delay: (ms: number) => Promise<void>
  private readonly log: typeof logApp

  constructor(private readonly deps: AppIndexStateStoreDeps) {
    this.pathExists =
      deps.pathExists ??
      ((targetPath: string) =>
        fsPromises
          .access(targetPath)
          .then(() => true)
          .catch(() => false))
    this.now = deps.now ?? Date.now
    this.delay =
      deps.delay ??
      (async (ms) => {
        await sleep(ms)
      })
    this.log = deps.log ?? logApp
  }

  public async getConfigNumber(key: string): Promise<number | null> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return null

    try {
      const db = dbUtils.getDb()
      const result = await db.select().from(configSchema).where(eq(configSchema.key, key)).limit(1)

      if (result.length > 0 && result[0].value) {
        const parsed = Number.parseInt(result[0].value, 10)
        if (!Number.isNaN(parsed)) return parsed
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`Failed to read config ${key}: ${message}`, LogStyle.warning)
    }

    return null
  }

  public async getConfigTimestamp(key: string): Promise<number | null> {
    return this.getConfigNumber(key)
  }

  public async setConfigValue(key: string, value: string): Promise<boolean> {
    if (!this.deps.getDbUtils()) return false

    try {
      return await this.deps.persistence.setConfigValue(key, value)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`Failed to persist config ${key}: ${message}`, LogStyle.warning)
      return false
    }
  }

  public async setConfigTimestamp(key: string, timestamp: number): Promise<boolean> {
    return this.setConfigValue(key, timestamp.toString())
  }

  private readTimestamp(key: string): Promise<number | null> {
    return this.deps.getConfigTimestamp
      ? this.deps.getConfigTimestamp(key)
      : this.getConfigTimestamp(key)
  }

  private writeTimestamp(key: string, timestamp: number): Promise<boolean> {
    return this.deps.setConfigTimestamp
      ? this.deps.setConfigTimestamp(key, timestamp)
      : this.setConfigTimestamp(key, timestamp)
  }

  public async setLastBackfillTime(timestamp: number): Promise<void> {
    this.volatileLastBackfillTime = timestamp
    await this.writeTimestamp(BACKFILL_LAST_RUN_CONFIG_KEY, timestamp)
  }

  public async getLastBackfillTime(): Promise<number | null> {
    const persisted = await this.readTimestamp(BACKFILL_LAST_RUN_CONFIG_KEY)
    if (persisted && this.volatileLastBackfillTime) {
      return Math.max(persisted, this.volatileLastBackfillTime)
    }
    return persisted ?? this.volatileLastBackfillTime
  }

  public async getLastFullSyncTime(): Promise<number | null> {
    const persisted = await this.readTimestamp(FULL_SYNC_LAST_RUN_CONFIG_KEY)
    if (persisted && this.volatileLastFullSyncTime) {
      return Math.max(persisted, this.volatileLastFullSyncTime)
    }
    return persisted ?? this.volatileLastFullSyncTime
  }

  public async setLastFullSyncTime(timestamp: number): Promise<void> {
    this.volatileLastFullSyncTime = timestamp

    const retryCount = Math.max(1, this.deps.getFullSyncPersistRetry())
    for (let attempt = 0; attempt < retryCount; attempt++) {
      const persisted = await this.writeTimestamp(FULL_SYNC_LAST_RUN_CONFIG_KEY, timestamp)
      if (persisted) {
        return
      }
      if (attempt < retryCount - 1) {
        const delayMs = FULL_SYNC_PERSIST_RETRY_BASE_DELAY_MS * (attempt + 1)
        await this.delay(delayMs)
      }
    }

    this.log(
      `Failed to persist full sync timestamp after ${retryCount} attempts, using in-memory fallback`,
      LogStyle.warning
    )
  }

  public async getLastScanTime(): Promise<number | null> {
    return this.readTimestamp(MDLS_LAST_SCAN_CONFIG_KEY)
  }

  public async setLastScanTime(timestamp: number): Promise<void> {
    await this.writeTimestamp(MDLS_LAST_SCAN_CONFIG_KEY, timestamp)
  }

  public async getLastMdlsLocale(): Promise<string | null> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return null
    const db = dbUtils.getDb()
    const result = await db
      .select({ value: configSchema.value })
      .from(configSchema)
      .where(eq(configSchema.key, MDLS_LAST_LOCALE_CONFIG_KEY))
      .limit(1)
    return result[0]?.value ?? null
  }

  public async setLastMdlsLocale(locale: string): Promise<void> {
    await this.setConfigValue(MDLS_LAST_LOCALE_CONFIG_KEY, locale)
  }

  public async getKnownMissingIconApps(): Promise<Set<string>> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return new Set()

    const db = dbUtils.getDb()

    try {
      const result = await db
        .select({ value: configSchema.value })
        .from(configSchema)
        .where(eq(configSchema.key, MISSING_ICON_CONFIG_KEY))
        .limit(1)

      const rawValue = result[0]?.value
      if (!rawValue) return new Set()

      const parsed = JSON.parse(rawValue)
      if (!Array.isArray(parsed)) return new Set()

      const ids = parsed.filter(
        (item): item is string => typeof item === 'string' && item.length > 0
      )
      return new Set(ids)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(
        `Failed to load missing icon config, continuing without cache: ${message}`,
        LogStyle.warning
      )
      return new Set()
    }
  }

  public async saveKnownMissingIconApps(appIds: Set<string>): Promise<void> {
    if (!this.deps.getDbUtils()) return

    const serializedIds = JSON.stringify(Array.from(appIds))

    await this.setConfigValue(MISSING_ICON_CONFIG_KEY, serializedIds)
  }

  public async getPendingDeletions(): Promise<Map<string, PendingDeletionEntry>> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return new Map()

    const db = dbUtils.getDb()

    try {
      const result = await db
        .select({ value: configSchema.value })
        .from(configSchema)
        .where(eq(configSchema.key, PENDING_DELETION_CONFIG_KEY))
        .limit(1)

      const rawValue = result[0]?.value
      if (!rawValue) return new Map()

      const parsed = JSON.parse(rawValue) as PendingDeletionEntry[]
      if (!Array.isArray(parsed)) return new Map()

      return new Map(parsed.map((entry) => [entry.uniqueId, entry]))
    } catch (error) {
      this.log(
        `Failed to load pending deletions: ${error instanceof Error ? error.message : String(error)}`,
        LogStyle.warning
      )
      return new Map()
    }
  }

  public async savePendingDeletions(entries: Map<string, PendingDeletionEntry>): Promise<void> {
    if (!this.deps.getDbUtils()) return

    const serialized = JSON.stringify(Array.from(entries.values()))

    await this.setConfigValue(PENDING_DELETION_CONFIG_KEY, serialized)
  }

  public async clearPendingDeletions(): Promise<void> {
    await this.savePendingDeletions(new Map())
  }

  public async processAppsForDeletion(missingApps: MissingAppCandidate[]): Promise<number[]> {
    const now = this.now()
    const pendingDeletions = await this.getPendingDeletions()
    const confirmedDeleteIds: number[] = []
    let pendingUpdated = false

    for (const app of missingApps) {
      // First check if file actually exists on disk (async to keep main thread non-blocking)
      if (await this.pathExists(app.path)) {
        // File exists, remove from pending if present
        if (pendingDeletions.has(app.uniqueId)) {
          this.log(
            `App reappeared, removing from pending deletion: ${chalk.green(app.path)}`,
            LogStyle.info
          )
          pendingDeletions.delete(app.uniqueId)
          pendingUpdated = true
        }
        continue
      }

      // File doesn't exist, check pending status
      const existing = pendingDeletions.get(app.uniqueId)

      if (!existing) {
        // First time missing, add to pending
        this.log(
          `App missing (1st time), adding to pending deletion: ${chalk.yellow(app.path)}`,
          LogStyle.info
        )
        pendingDeletions.set(app.uniqueId, {
          id: app.id,
          path: app.path,
          uniqueId: app.uniqueId,
          firstMissedAt: now,
          missCount: 1
        })
        pendingUpdated = true
      } else {
        // Already pending, increment miss count
        existing.missCount++
        pendingUpdated = true

        const elapsed = now - existing.firstMissedAt
        const graceExpired = elapsed >= DELETION_GRACE_PERIOD_MS
        const minMissCountReached = existing.missCount >= DELETION_MIN_MISS_COUNT

        if (graceExpired && minMissCountReached) {
          // Grace period expired and min miss count reached, confirm deletion
          this.log(
            `App confirmed for deletion (missed ${existing.missCount} times, ${(elapsed / 1000).toFixed(0)}s elapsed): ${chalk.red(app.path)}`,
            LogStyle.warning
          )
          confirmedDeleteIds.push(app.id)
          pendingDeletions.delete(app.uniqueId)
        } else {
          this.log(
            `App still in grace period (missed ${existing.missCount} times, ${(elapsed / 1000).toFixed(0)}s/${(DELETION_GRACE_PERIOD_MS / 1000).toFixed(0)}s): ${chalk.yellow(app.path)}`,
            LogStyle.info
          )
        }
      }
    }

    if (pendingUpdated) {
      await this.savePendingDeletions(pendingDeletions)
    }

    return confirmedDeleteIds
  }
}
