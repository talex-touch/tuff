import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { and, desc, eq, gt, gte, inArray, like, lte, notInArray, sql } from 'drizzle-orm'
import {
  resolveCurrentAuxDb,
  scheduleAuxWrite,
  scheduleDbWrite,
  type ScheduleOptions
} from './db-write'

/**
 * Largest number of keys to put in one composite-key lookup.
 *
 * Each key contributes two bound parameters (one per inArray), and SQLite refuses a statement past
 * SQLITE_MAX_VARIABLE_NUMBER — 32,766 by default. A user with 20,000 tracked items exceeded that
 * on a single call and the query failed outright rather than degrading (#653).
 */
const COMPOSITE_KEY_CHUNK_SIZE = 4000

function chunkKeys<T>(keys: T[], size = COMPOSITE_KEY_CHUNK_SIZE): T[][] {
  if (keys.length <= size) return [keys]

  const chunks: T[][] = []
  for (let index = 0; index < keys.length; index += size) {
    chunks.push(keys.slice(index, index + size))
  }
  return chunks
}
import * as schema from './schema'

export type CoreDatabase = LibSQLDatabase<typeof schema>

/** Minimal admitted history used for local recommendation scene recall. */
export interface RecommendationHistoryEvent {
  sourceId: string
  itemId: string
  sourceType: string
  timestamp: number
  previousApp?: string | null
  previousAppName?: string | null
}

const DAY_MS = 86_400_000

/** Safety net for the foreground-activity load: the table holds one row per app ever activated. */
const APP_FOREGROUND_ACTIVITY_READ_LIMIT = 2000

/** Local natural-day windows the behaviour reader reports. */
export const BEHAVIOR_WINDOW_30_DAYS_MS = 30 * DAY_MS
export const BEHAVIOR_WINDOW_7_DAYS_MS = 7 * DAY_MS
/** Half-life 14 days: an event contributes exp(-λ·ageDays) to the decayed score. */
export const BEHAVIOR_DECAY_LAMBDA = Math.LN2 / 14

export interface ExecuteRecordResult {
  /** True when this event was newly admitted; false when `eventId` had already been recorded. */
  accepted: boolean
  /** The committed `item_usage_stats` row (immediately-visible count), or null on a duplicate. */
  usageStats: typeof schema.itemUsageStats.$inferSelect | null
}

export interface UsageBehaviorRow {
  sourceId: string
  itemId: string
  /** Lifetime valid executes from `item_usage_stats` (kept; never derived from exposures). */
  executeCount: number
  /** Valid executes whose reliable timestamp falls in the last 30 local days. */
  executeCount30: number
  /** Valid executes whose reliable timestamp falls in the last 7 local days. */
  executeCount7: number
  /** Distinct local natural days with ≥1 valid execute in the last 30 days. */
  activeDays30: number
  /** Distinct local natural days with ≥1 valid execute in the last 7 days. */
  activeDays7: number
  /** Lifetime last valid execute (epoch ms), or null when the item has never been executed. */
  lastExecutedAt: number | null
  /** Σ exp(-λ·ageDays) over the window's executions; reliable dates only. */
  decayedExecuteScore30: number
  /** Executions per hour of day within the window, length 24. */
  hourDistribution30: number[]
  /** Executions per weekday (0 = Sunday) within the window, length 7. */
  dayOfWeekDistribution30: number[]
  /** Executions per time slot within the window. */
  timeSlotDistribution30: {
    morning: number
    afternoon: number
    evening: number
    night: number
  }
}

function behaviorKey(sourceId: string, itemId: string): string {
  return `${sourceId}\u0000${itemId}`
}

/** Local calendar day number, matching how scoring buckets a day. */
function toLocalDayKey(timestamp: Date): number {
  return Math.floor((timestamp.getTime() - timestamp.getTimezoneOffset() * 60_000) / DAY_MS)
}

function emptyBehaviorRow(sourceId: string, itemId: string): UsageBehaviorRow {
  return {
    sourceId,
    itemId,
    executeCount: 0,
    executeCount30: 0,
    executeCount7: 0,
    activeDays30: 0,
    activeDays7: 0,
    lastExecutedAt: null,
    decayedExecuteScore30: 0,
    hourDistribution30: Array.from({ length: 24 }, () => 0),
    dayOfWeekDistribution30: Array.from({ length: 7 }, () => 0),
    timeSlotDistribution30: { morning: 0, afternoon: 0, evening: 0, night: 0 }
  }
}

function addExecutionToBuckets(
  hour: number[],
  dayOfWeek: number[],
  timeSlot: UsageBehaviorRow['timeSlotDistribution30'],
  timestamp: Date
): void {
  const hourOfDay = timestamp.getHours()
  hour[hourOfDay] += 1
  dayOfWeek[timestamp.getDay()] += 1
  const slot =
    hourOfDay >= 6 && hourOfDay < 12
      ? 'morning'
      : hourOfDay >= 12 && hourOfDay < 18
        ? 'afternoon'
        : hourOfDay >= 18 && hourOfDay < 22
          ? 'evening'
          : 'night'
  timeSlot[slot] += 1
}

interface StoredTimeBuckets {
  hour: number[]
  dayOfWeek: number[]
  timeSlot: { morning: number; afternoon: number; evening: number; night: number }
}

function parseJsonQuietly(raw: string | null | undefined): unknown {
  if (typeof raw !== 'string' || raw.length === 0) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function parseNumberArray(raw: string | null | undefined, length: number): number[] {
  const parsed = parseJsonQuietly(raw)
  if (!Array.isArray(parsed)) return Array.from({ length }, () => 0)
  return Array.from({ length }, (_, index) => {
    const value = parsed[index]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  })
}

function parseTimeSlot(raw: string | null | undefined): {
  morning: number
  afternoon: number
  evening: number
  night: number
} {
  const parsed = parseJsonQuietly(raw)
  const source =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  const read = (key: string): number => {
    const value = source?.[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  return {
    morning: read('morning'),
    afternoon: read('afternoon'),
    evening: read('evening'),
    night: read('night')
  }
}

/**
 * Folds one execution into the stored (possibly malformed/absent) `item_time_stats` columns.
 *
 * Read-modify-write rather than SQL-side arithmetic: the distributions are JSON arrays, and the
 * write is one row per executed item. The stored columns are re-read from the raw strings so a
 * corrupt row loses only the buckets it cannot parse, matching `parseStoredTimeBuckets`.
 */
function foldExecutionIntoStoredBuckets(
  existing:
    | { hourDistribution: string; dayOfWeekDistribution: string; timeSlotDistribution: string }
    | undefined,
  timestamp: Date
): StoredTimeBuckets {
  const buckets: StoredTimeBuckets = existing
    ? {
        hour: parseNumberArray(existing.hourDistribution, 24),
        dayOfWeek: parseNumberArray(existing.dayOfWeekDistribution, 7),
        timeSlot: parseTimeSlot(existing.timeSlotDistribution)
      }
    : {
        hour: Array.from({ length: 24 }, () => 0),
        dayOfWeek: Array.from({ length: 7 }, () => 0),
        timeSlot: { morning: 0, afternoon: 0, evening: 0, night: 0 }
      }
  addExecutionToBuckets(buckets.hour, buckets.dayOfWeek, buckets.timeSlot, timestamp)
  return buckets
}

function sanitizeRecommendationCacheValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('data:image/') && value.length > 512) {
      return ''
    }
    return value
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRecommendationCacheValue(item, seen))
  }

  if (!value || typeof value !== 'object') {
    return value
  }

  if (seen.has(value)) {
    return null
  }
  seen.add(value)

  const record = value as Record<string, unknown>
  const sanitized: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    sanitized[key] = sanitizeRecommendationCacheValue(item, seen)
  }

  const icon = sanitized.icon
  if (icon && typeof icon === 'object' && !Array.isArray(icon)) {
    const iconRecord = icon as Record<string, unknown>
    if (iconRecord.type === 'url' && iconRecord.value === '') {
      delete sanitized.icon
    }
  }

  return sanitized
}

export interface DbUtilsSplitContext {
  enabled: boolean
  searchDb: LibSQLDatabase<typeof schema>
  writer: {
    execWrite: (
      statements: Array<{ sql: string; args: unknown[] }>,
      mode?: 'single' | 'transaction'
    ) => Promise<unknown>
  }
}

function createDbUtilsInternal(
  db: LibSQLDatabase<typeof schema>,
  auxDb: LibSQLDatabase<typeof schema>,
  split?: DbUtilsSplitContext
) {
  // When the search split is enabled, the file-index tables live in
  // search-index.db: reads come from the worker's file (searchDb) and writes are
  // forwarded to the worker — its sole writer — via execWrite. Off → writes route
  // through the primary single-writer scheduler (`scheduleDbWrite`, reentrant when
  // a caller already holds a scheduled write slot) so rollback never leaks
  // policy-free direct writes onto `database.db`. See issue #295.
  const readDb = split?.enabled ? split.searchDb : db
  const runWrite = async (
    label: string,
    queryFactory: () => { toSQL: () => { sql: string; params: unknown[] } },
    options?: ScheduleOptions
  ): Promise<unknown> => {
    if (split?.enabled) {
      const compiled = queryFactory().toSQL()
      return await split.writer.execWrite([{ sql: compiled.sql, args: compiled.params }], 'single')
    }
    return await scheduleDbWrite(
      label,
      async () => await (queryFactory() as unknown as Promise<unknown>),
      options
    )
  }

  return {
    getDb: () => db,
    /**
     * The aux handle `scheduleAuxWrite` targets RIGHT NOW (live resolution),
     * falling back to the construction-time capture only before DatabaseModule
     * registers the resolver (unit tests). A dbUtils instance is typically
     * created during module init — before the background aux init completes —
     * so the captured handle can be the primary fallback for the whole process
     * lifetime while aux-owned writes (plugin_analytics, clipboard_history,
     * recommendation_cache) land on the real aux file: reads through this
     * getter stay coherent with that write home (R3 stale-capture defect).
     */
    getAuxDb: () => resolveCurrentAuxDb()?.db ?? auxDb,
    /**
     * The split-aware read home for FILE-INDEX domain state (files rows written
     * by the worker, scan_progress, keyword coverage). Any read that feeds an
     * index-write decision (scan gating, integrity counts, migration streaming)
     * must use this handle so it reads the SAME home the worker writes —
     * reading the primary while the worker writes search-index.db was the
     * V1 split-validation blocker (stale primary state said "already
     * indexed/scanned" and no data ever reached the search file). Falls back to
     * the primary db when the split is off (byte-identical behavior).
     */
    getFileIndexReadDb: () => readDb,

    // Files
    async addFile(file: typeof schema.files.$inferInsert) {
      return runWrite('db-utils.files.add', () => db.insert(schema.files).values(file).returning())
    },
    async getFileByPath(path: string) {
      return readDb.select().from(schema.files).where(eq(schema.files.path, path)).get()
    },
    async updateFile(path: string, data: Partial<typeof schema.files.$inferInsert>) {
      return runWrite('db-utils.files.update', () =>
        db.update(schema.files).set(data).where(eq(schema.files.path, path)).returning()
      )
    },
    async getAllFiles() {
      return readDb.select().from(schema.files)
    },
    async getFilesByType(type: string) {
      return readDb.select().from(schema.files).where(eq(schema.files.type, type))
    },
    async getFilesByPaths(paths: string[]) {
      if (paths.length === 0) return []
      return readDb.select().from(schema.files).where(inArray(schema.files.path, paths))
    },

    /**
     * Files created on disk after `createdAfter`, newest first.
     *
     * `files.ctime` holds the filesystem birth time (`stats.birthtime ?? stats.ctime`), not the
     * index time — which is what makes this usable as a freshness signal: re-indexing an old
     * folder does not make its files look new.
     *
     * Bounded in SQL rather than filtered in JS. The app catalog can afford `getFilesByType('app')`
     * and a JS filter; the file index cannot — it is routinely tens of thousands of rows, and this
     * runs on the empty-query path.
     *
     * `idx_files_is_dir_ctime` turns it into an index range read that stops at `limit`; without it
     * the LIMIT bounded nothing — a SCAN plus a temp B-tree sort, synchronous on the main thread.
     * Only the columns the caller reads: `content` sits in overflow pages a `SELECT *` would load.
     */
    async getRecentlyCreatedFiles(createdAfter: Date, limit: number) {
      if (limit <= 0) return []
      return readDb
        .select({
          path: schema.files.path,
          size: schema.files.size,
          isDir: schema.files.isDir,
          ctime: schema.files.ctime
        })
        .from(schema.files)
        .where(and(eq(schema.files.isDir, false), gte(schema.files.ctime, createdAfter)))
        .orderBy(desc(schema.files.ctime))
        .limit(limit)
    },

    async getFilesByBundleIds(bundleIds: string[]) {
      if (bundleIds.length === 0) return []

      const extensionRecords = await readDb
        .select()
        .from(schema.fileExtensions)
        .where(
          and(
            eq(schema.fileExtensions.key, 'bundleId'),
            inArray(schema.fileExtensions.value, bundleIds)
          )
        )

      if (extensionRecords.length === 0) return []

      const fileIds = extensionRecords.map((ext) => ext.fileId)
      return readDb.select().from(schema.files).where(inArray(schema.files.id, fileIds))
    },
    async clearFilesByType(type: string) {
      return runWrite('db-utils.files.clear-by-type', () =>
        db.delete(schema.files).where(eq(schema.files.type, type))
      )
    },

    // File Extensions
    async addFileExtension(fileId: number, key: string, value: string) {
      return runWrite('db-utils.file-extensions.upsert', () =>
        db
          .insert(schema.fileExtensions)
          .values({ fileId, key, value })
          .onConflictDoUpdate({
            target: [schema.fileExtensions.fileId, schema.fileExtensions.key],
            set: { value }
          })
      )
    },
    async addFileExtensions(extensions: { fileId: number; key: string; value: string }[]) {
      if (extensions.length === 0) return
      return runWrite('db-utils.file-extensions.upsert', () =>
        db
          .insert(schema.fileExtensions)
          .values(extensions)
          .onConflictDoUpdate({
            target: [schema.fileExtensions.fileId, schema.fileExtensions.key],
            set: { value: sql`excluded.value` }
          })
      )
    },
    async getLegacyFileIconPage(afterId: number, limit: number) {
      // Page only identifiers and lengths; never materialize a page of Base64.
      return readDb
        .select({
          fileId: schema.fileExtensions.fileId,
          valueLength: sql<number>`length(${schema.fileExtensions.value})`
        })
        .from(schema.fileExtensions)
        .innerJoin(schema.files, eq(schema.files.id, schema.fileExtensions.fileId))
        .where(
          and(
            gt(schema.fileExtensions.fileId, afterId),
            schema.fileTypeIs('file'),
            eq(schema.fileExtensions.key, 'icon'),
            like(schema.fileExtensions.value, 'data:image/png;base64,%')
          )
        )
        .orderBy(schema.fileExtensions.fileId)
        .limit(limit)
    },
    async getLegacyFileIconValue(fileId: number, maxLength: number): Promise<string | null> {
      const rows = await readDb
        .select({ value: schema.fileExtensions.value })
        .from(schema.fileExtensions)
        .innerJoin(schema.files, eq(schema.files.id, schema.fileExtensions.fileId))
        .where(
          and(
            eq(schema.fileExtensions.fileId, fileId),
            eq(schema.files.type, 'file'),
            eq(schema.fileExtensions.key, 'icon'),
            like(schema.fileExtensions.value, 'data:image/png;base64,%'),
            lte(sql`length(${schema.fileExtensions.value})`, maxLength)
          )
        )
        .limit(1)
      return rows[0]?.value ?? null
    },
    async replaceFileIconValue(
      fileId: number,
      previousValue: string,
      iconPath: string
    ): Promise<boolean> {
      const result = await runWrite('db-utils.file-extensions.replace-icon', () =>
        db
          .update(schema.fileExtensions)
          .set({ value: iconPath })
          .where(
            and(
              eq(schema.fileExtensions.fileId, fileId),
              eq(schema.fileExtensions.key, 'icon'),
              eq(schema.fileExtensions.value, previousValue),
              inArray(
                schema.fileExtensions.fileId,
                db
                  .select({ id: schema.files.id })
                  .from(schema.files)
                  .where(eq(schema.files.type, 'file'))
              )
            )
          )
      )
      const statement = Array.isArray(result) ? result[0] : result
      return Boolean(
        statement &&
        typeof statement === 'object' &&
        'rowsAffected' in statement &&
        Number(statement.rowsAffected) > 0
      )
    },
    async getFileExtensionsByFileIds(fileIds: number[], keys?: string[]) {
      if (fileIds.length === 0) return []
      const filters = [inArray(schema.fileExtensions.fileId, fileIds)]
      if (keys && keys.length > 0) {
        filters.push(inArray(schema.fileExtensions.key, keys))
      }
      const condition = filters.length === 1 ? filters[0] : and(...filters)
      return readDb
        .select({
          fileId: schema.fileExtensions.fileId,
          key: schema.fileExtensions.key,
          value: schema.fileExtensions.value
        })
        .from(schema.fileExtensions)
        .where(condition)
    },
    async getFileExtensions(fileId: number) {
      return readDb
        .select()
        .from(schema.fileExtensions)
        .where(eq(schema.fileExtensions.fileId, fileId))
    },
    /**
     * @deprecated Use SearchIndexWorkerClient.removeFileExtensions() instead.
     *
     * Direct main-thread writes to file_extensions bypass the single-writer
     * architecture and can cause SQLITE_BUSY under contention. The worker is
     * now the sole writer for file-index domain.
     *
     * Migration: replace `dbUtils.removeFileExtensions(fileId, keys)` with
     * `searchIndexWorker.removeFileExtensions(fileId, keys)`.
     */
    async removeFileExtensions(fileId: number, keys: string[]) {
      if (keys.length === 0) return
      return runWrite('db-utils.file-extensions.remove', () =>
        db
          .delete(schema.fileExtensions)
          .where(
            and(eq(schema.fileExtensions.fileId, fileId), inArray(schema.fileExtensions.key, keys))
          )
      )
    },

    async setFileIndexProgress(
      fileId: number,
      data: Partial<Omit<typeof schema.fileIndexProgress.$inferInsert, 'fileId'>>
    ) {
      const updatePayload = {
        ...data,
        updatedAt: data.updatedAt ?? new Date()
      }

      return runWrite('db-utils.file-index-progress.set', () =>
        db
          .insert(schema.fileIndexProgress)
          .values({ fileId, ...updatePayload })
          .onConflictDoUpdate({
            target: schema.fileIndexProgress.fileId,
            set: {
              ...updatePayload
            }
          })
      )
    },

    /**
     * Durably records that these files still owe content enrichment. Existing
     * rows in any non-pending state are flipped back to pending — including a
     * stale `processing` row left over from a previous version of a changed
     * file, so the new version is re-selected by resume. Brand-new files have no
     * progress row and are already covered by the resume query's `IS NULL`
     * branch. Split-aware: with the search split on this forwards to the worker
     * (the sole writer of search-index.db).
     */
    async markFileEnrichmentPending(fileIds: number[], updatedAt: Date = new Date()) {
      const uniqueIds = Array.from(
        new Set(fileIds.filter((fileId) => Number.isInteger(fileId) && fileId > 0))
      )
      if (uniqueIds.length === 0) return
      for (const chunk of chunkKeys(uniqueIds)) {
        await runWrite('db-utils.file-index-progress.mark-pending', () =>
          db
            .update(schema.fileIndexProgress)
            .set({ status: 'pending', progress: 0, lastError: null, updatedAt })
            .where(
              and(
                inArray(schema.fileIndexProgress.fileId, chunk),
                notInArray(schema.fileIndexProgress.status, ['pending'])
              )
            )
        )
      }
    },

    async getFileIndexProgressByFileIds(fileIds: number[]) {
      if (fileIds.length === 0) return []
      return readDb
        .select()
        .from(schema.fileIndexProgress)
        .where(inArray(schema.fileIndexProgress.fileId, fileIds))
    },

    async getFileIndexProgressByPaths(paths: string[]) {
      if (paths.length === 0) return []
      return readDb
        .select({
          path: schema.files.path,
          progress: schema.fileIndexProgress.progress,
          status: schema.fileIndexProgress.status,
          processedBytes: schema.fileIndexProgress.processedBytes,
          totalBytes: schema.fileIndexProgress.totalBytes,
          updatedAt: schema.fileIndexProgress.updatedAt,
          lastError: schema.fileIndexProgress.lastError
        })
        .from(schema.files)
        .leftJoin(schema.fileIndexProgress, eq(schema.files.id, schema.fileIndexProgress.fileId))
        .where(inArray(schema.files.path, paths))
    },

    // Wallpaper Assets
    async getWallpaperAssetByHash(hash: string) {
      return db
        .select()
        .from(schema.wallpaperAssets)
        .where(eq(schema.wallpaperAssets.hash, hash))
        .get()
    },
    async upsertWallpaperAsset(asset: typeof schema.wallpaperAssets.$inferInsert) {
      return db
        .insert(schema.wallpaperAssets)
        .values(asset)
        .onConflictDoUpdate({
          target: schema.wallpaperAssets.hash,
          set: {
            originalPath: asset.originalPath,
            storedPath: asset.storedPath,
            type: asset.type,
            size: asset.size,
            ext: asset.ext,
            createdAt: asset.createdAt
          }
        })
        .returning()
    },

    // Embeddings
    async addEmbedding(embedding: typeof schema.embeddings.$inferInsert) {
      return runWrite('db-utils.embeddings.add', () =>
        db.insert(schema.embeddings).values(embedding).returning()
      )
    },

    // Usage Logs
    async addUsageLog(log: typeof schema.usageLogs.$inferInsert) {
      return db.insert(schema.usageLogs).values(log).returning()
    },
    async addUsageLogs(logs: Array<typeof schema.usageLogs.$inferInsert>) {
      if (logs.length === 0) return []
      return db.insert(schema.usageLogs).values(logs).returning()
    },
    async incrementUsageTrendDaily(sourceId: string, itemId: string, timestamp = new Date()) {
      const day = Math.floor(timestamp.getTime() / 86_400_000)
      return db
        .insert(schema.usageTrendDaily)
        .values({
          sourceId,
          itemId,
          day,
          executeCount: 1,
          updatedAt: timestamp
        })
        .onConflictDoUpdate({
          target: [
            schema.usageTrendDaily.sourceId,
            schema.usageTrendDaily.itemId,
            schema.usageTrendDaily.day
          ],
          set: {
            executeCount: sql`${schema.usageTrendDaily.executeCount} + 1`,
            updatedAt: timestamp
          }
        })
    },

    // Usage Summary
    async incrementUsageSummary(itemId: string) {
      return db
        .insert(schema.usageSummary)
        .values({ itemId, clickCount: 1, lastUsed: new Date() })
        .onConflictDoUpdate({
          target: schema.usageSummary.itemId,
          set: {
            clickCount: sql`${schema.usageSummary.clickCount} + 1`,
            lastUsed: new Date()
          }
        })
    },
    async getUsageSummaryByItemIds(itemIds: string[]) {
      if (itemIds.length === 0) return []
      return db
        .select()
        .from(schema.usageSummary)
        .where(inArray(schema.usageSummary.itemId, itemIds))
    },

    // Item Usage Stats (source + item 组合键统计)
    async incrementUsageStats(
      sourceId: string,
      itemId: string,
      sourceType: string,
      type: 'search' | 'execute' | 'cancel'
    ) {
      const now = new Date()
      const updateFields = {
        updatedAt: now,
        ...(type === 'search'
          ? {
              searchCount: sql`${schema.itemUsageStats.searchCount} + 1`,
              lastSearched: now
            }
          : {}),
        ...(type === 'execute'
          ? {
              executeCount: sql`${schema.itemUsageStats.executeCount} + 1`,
              lastExecuted: now
            }
          : {}),
        ...(type === 'cancel'
          ? {
              cancelCount: sql`${schema.itemUsageStats.cancelCount} + 1`,
              lastCancelled: now
            }
          : {})
      }

      return db
        .insert(schema.itemUsageStats)
        .values({
          sourceId,
          itemId,
          sourceType,
          searchCount: type === 'search' ? 1 : 0,
          executeCount: type === 'execute' ? 1 : 0,
          cancelCount: type === 'cancel' ? 1 : 0,
          lastSearched: type === 'search' ? now : null,
          lastExecuted: type === 'execute' ? now : null,
          lastCancelled: type === 'cancel' ? now : null,
          createdAt: now,
          updatedAt: now
        })
        .onConflictDoUpdate({
          target: [schema.itemUsageStats.sourceId, schema.itemUsageStats.itemId],
          set: updateFields
        })
    },

    async getUsageStatsBatch(keys: Array<{ sourceId: string; itemId: string }>) {
      if (keys.length === 0) return []

      // 构建 OR 条件查询
      const conditions = keys.map((key) =>
        and(
          eq(schema.itemUsageStats.sourceId, key.sourceId),
          eq(schema.itemUsageStats.itemId, key.itemId)
        )
      )

      // SQLite 的 IN 查询对复合键支持不好，使用 OR 条件
      if (conditions.length === 1) {
        return db.select().from(schema.itemUsageStats).where(conditions[0])
      }

      // 对于多个条件，使用 sql 模板构建查询
      const sourceIds = keys.map((k) => k.sourceId)
      const itemIds = keys.map((k) => k.itemId)

      // 使用 IN 查询优化（预过滤），分批以免超出 SQLite 的绑定参数上限
      const chunks = chunkKeys(keys)
      if (chunks.length === 1) {
        return db
          .select()
          .from(schema.itemUsageStats)
          .where(
            and(
              inArray(schema.itemUsageStats.sourceId, sourceIds),
              inArray(schema.itemUsageStats.itemId, itemIds)
            )
          )
      }

      const rows: Array<typeof schema.itemUsageStats.$inferSelect> = []
      for (const chunk of chunks) {
        const batch = await db
          .select()
          .from(schema.itemUsageStats)
          .where(
            and(
              inArray(
                schema.itemUsageStats.sourceId,
                chunk.map((key) => key.sourceId)
              ),
              inArray(
                schema.itemUsageStats.itemId,
                chunk.map((key) => key.itemId)
              )
            )
          )
        rows.push(...batch)
      }
      return rows
    },

    async getUsageStatsBySource(sourceId: string) {
      return db
        .select()
        .from(schema.itemUsageStats)
        .where(eq(schema.itemUsageStats.sourceId, sourceId))
    },

    /** No partial sample may claim an exact source preference or a cross-day habit. */
    async getRecommendationHistory(now = Date.now()): Promise<RecommendationHistoryEvent[]> {
      const maxEvents = 10_000
      const rows = await db
        .select({
          sourceId: schema.executeEvents.sourceId,
          itemId: schema.executeEvents.itemId,
          sourceType: schema.executeEvents.sourceType,
          timestamp: schema.executeEvents.timestamp,
          context: schema.usageLogs.context
        })
        .from(schema.executeEvents)
        .leftJoin(schema.usageLogs, eq(schema.executeEvents.eventId, schema.usageLogs.eventId))
        .where(
          and(
            gte(schema.executeEvents.timestamp, new Date(now - BEHAVIOR_WINDOW_30_DAYS_MS)),
            lte(schema.executeEvents.timestamp, new Date(now))
          )
        )
        .orderBy(desc(schema.executeEvents.timestamp))
        .limit(maxEvents + 1)
      if (rows.length > maxEvents) return []
      return rows.map((row) => {
        const rawContext = parseJsonQuietly(row.context)
        const context =
          rawContext && typeof rawContext === 'object'
            ? (rawContext as Record<string, unknown>)
            : undefined
        return {
          sourceId: row.sourceId,
          itemId: row.itemId,
          sourceType: row.sourceType,
          timestamp: row.timestamp.getTime(),
          previousApp: typeof context?.prevApp === 'string' ? context.prevApp : null,
          previousAppName: typeof context?.prevAppName === 'string' ? context.prevAppName : null
        }
      })
    },

    /**
     * Behaviour facts for a batch of item keys — the same numbers counting, display and ranking
     * must agree on (R2).
     *
     * Two bounded reads, never a history scan:
     * - the accepted ledger (`usage_execute_events`) is the admission source. Its rows carry the
     *   authoritative `timestamp` and are the reason this read can name a real acceptance instant:
     *   every accepted action writes exactly one ledger row and one log row in the same
     *   transaction, so a ledger row IS the fact.
     * - lifetime `executeCount` comes from `item_usage_stats`, the kept aggregate (never re-derived
     *   from exposures, never decremented by retention).
     *
     * The ledger is the ONLY dated source. Window counts, distinct local days, decay, the
     * distributions and `lastExecutedAt` all come from it, so a legacy row written by the old
     * AppProvider path — logged *before* the path check and the launch — is preserved as a lifetime
     * fact but can never contribute a dated habit signal, however recent its timestamp looks. That
     * is the R9 rule: keep the fact, refuse to promote it to evidence. No backfill; a legacy action
     * is admitted only if a future re-notification carries its `eventId`.
     *
     * `usage_trend_daily.day` is UTC-floored and cannot answer "local natural day", so it is
     * deliberately not consulted.
     *
     * A key with lifetime executes but none accepted inside the window still returns a row (window
     * fields zeroed, `lastExecutedAt: null`) so a caller can tell "has history" from a cold start.
     * Rows come back in the requested order; a key with no evidence at all is returned with zeros.
     */
    async getUsageBehaviorBatch(
      keys: Array<{ sourceId: string; itemId: string }>,
      now = Date.now()
    ): Promise<UsageBehaviorRow[]> {
      if (keys.length === 0) return []

      const cumulative = new Map<string, { executeCount: number }>()
      const windowed = new Map<string, UsageBehaviorRow>()

      for (const key of keys) {
        windowed.set(
          behaviorKey(key.sourceId, key.itemId),
          emptyBehaviorRow(key.sourceId, key.itemId)
        )
      }

      const cutoff30 = new Date(now - BEHAVIOR_WINDOW_30_DAYS_MS)

      // Lifetime counters: one composite-IN read, chunked for the bound-parameter ceiling.
      for (const chunk of chunkKeys(keys)) {
        const rows = await db
          .select({
            sourceId: schema.itemUsageStats.sourceId,
            itemId: schema.itemUsageStats.itemId,
            executeCount: schema.itemUsageStats.executeCount
          })
          .from(schema.itemUsageStats)
          .where(
            and(
              inArray(
                schema.itemUsageStats.sourceId,
                chunk.map((key) => key.sourceId)
              ),
              inArray(
                schema.itemUsageStats.itemId,
                chunk.map((key) => key.itemId)
              )
            )
          )
        for (const row of rows) {
          cumulative.set(behaviorKey(row.sourceId, row.itemId), {
            executeCount: Number(row.executeCount ?? 0)
          })
        }
      }

      // Dated facts: accepted ledger rows inside the window, by `retainedIdx (timestamp, eventId)`.
      // The source/item filter narrows to the requested keys; a collision across sources cannot
      // cross-attribute because the composite key is filtered below as well.
      const events: Array<{ sourceId: string; itemId: string; timestamp: Date | null }> = []
      for (const chunk of chunkKeys(keys)) {
        const chunkEvents = await db
          .select({
            sourceId: schema.executeEvents.sourceId,
            itemId: schema.executeEvents.itemId,
            timestamp: schema.executeEvents.timestamp
          })
          .from(schema.executeEvents)
          .where(
            and(
              gte(schema.executeEvents.timestamp, cutoff30),
              inArray(schema.executeEvents.sourceId, [
                ...new Set(chunk.map((key) => key.sourceId))
              ]),
              inArray(schema.executeEvents.itemId, [...new Set(chunk.map((key) => key.itemId))])
            )
          )
        events.push(...chunkEvents)
      }

      const seenDays30 = new Map<string, Set<number>>()
      const seenDays7 = new Map<string, Set<number>>()
      const cutoff7 = now - BEHAVIOR_WINDOW_7_DAYS_MS

      for (const event of events) {
        const key = behaviorKey(event.sourceId, event.itemId)
        const row = windowed.get(key)
        if (!row || !event.timestamp) continue
        const executedAt = event.timestamp.getTime()
        if (executedAt > now || executedAt < now - BEHAVIOR_WINDOW_30_DAYS_MS) continue

        const dayKey = toLocalDayKey(event.timestamp)
        const ageDays = (now - executedAt) / DAY_MS

        row.executeCount30 += 1
        row.decayedExecuteScore30 += Math.exp(-BEHAVIOR_DECAY_LAMBDA * ageDays)
        addExecutionToBuckets(
          row.hourDistribution30,
          row.dayOfWeekDistribution30,
          row.timeSlotDistribution30,
          event.timestamp
        )
        // In-window acceptance implies recency evidence, and only in-window: a key whose
        // acceptance is older than the window keeps `lastExecutedAt: null` rather than claiming a
        // recency the window cannot support.
        if (row.lastExecutedAt === null || executedAt > row.lastExecutedAt) {
          row.lastExecutedAt = executedAt
        }
        if (executedAt >= cutoff7) {
          row.executeCount7 += 1
          const days7 = seenDays7.get(key) ?? new Set<number>()
          days7.add(dayKey)
          seenDays7.set(key, days7)
        }
        const days30 = seenDays30.get(key) ?? new Set<number>()
        days30.add(dayKey)
        seenDays30.set(key, days30)
      }

      for (const [key, row] of windowed) {
        const days30 = seenDays30.get(key)
        row.activeDays30 = days30 ? days30.size : 0
        const days7 = seenDays7.get(key)
        row.activeDays7 = days7 ? days7.size : 0
        row.decayedExecuteScore30 = Math.round(row.decayedExecuteScore30 * 1e6) / 1e6
      }

      return keys.map((key) => {
        const composite = behaviorKey(key.sourceId, key.itemId)
        const row = windowed.get(composite)!
        const lifetime = cumulative.get(composite)
        row.executeCount = lifetime?.executeCount ?? 0
        return row
      })
    },

    /**
     * Per-app foreground instants the OS activation tracker persisted, newest first.
     *
     * Bounded by `since` and `limit`: the table holds one row per app ever activated, and the
     * tracker only loads the window it may still claim as "last used".
     */
    async getAppForegroundActivity(
      since: Date,
      limit = APP_FOREGROUND_ACTIVITY_READ_LIMIT
    ): Promise<Array<{ appKey: string; lastActiveAt: number }>> {
      const rows = await db
        .select({
          appKey: schema.appForegroundActivity.appKey,
          lastActiveAt: schema.appForegroundActivity.lastActiveAt
        })
        .from(schema.appForegroundActivity)
        .where(gte(schema.appForegroundActivity.lastActiveAt, since))
        .orderBy(desc(schema.appForegroundActivity.lastActiveAt))
        .limit(limit)
      return rows.map((row) => ({ appKey: row.appKey, lastActiveAt: row.lastActiveAt.getTime() }))
    },

    /**
     * Upserts the tracker's latest per-app foreground instants in one statement.
     *
     * The tracker is the only writer and holds the latest value in memory, so a row is replaced
     * rather than merged: `MAX()` would pin a future instant forever after a clock correction.
     */
    async saveAppForegroundActivity(
      rows: Array<{ appKey: string; lastActiveAt: number }>
    ): Promise<void> {
      if (rows.length === 0) return
      await scheduleDbWrite(
        'usage.foreground.flush',
        async () => {
          await db
            .insert(schema.appForegroundActivity)
            .values(
              rows.map((row) => ({ appKey: row.appKey, lastActiveAt: new Date(row.lastActiveAt) }))
            )
            .onConflictDoUpdate({
              target: schema.appForegroundActivity.appKey,
              set: { lastActiveAt: sql`excluded.last_active_at` }
            })
        },
        { priority: 'background' }
      )
    },

    /**
     * Persist one accepted major action in a single interactive transaction (R1/R2/R7).
     *
     * The `usage_execute_events` insert is the admission gate AND the dedupe: a retried or
     * re-notified action carries the same `eventId`, the conflict does nothing, and the method
     * returns `{ accepted: false }` without touching any counter. Only when a row is actually
     * created do the log row, the cumulative counters, the summary and the daily trend get
     * written — all inside the same transaction, so a failure past the gate rolls the whole thing
     * back and leaves no partial or falsely-successful state.
     *
     * A failure rejects (the caller decides whether the user action may still stand); a duplicate
     * resolves with `accepted: false`, which is not an error.
     */
    async recordExecuteTransaction(input: {
      eventId: string
      sourceId: string
      itemId: string
      sourceType: string
      sessionId: string | null
      timestamp: Date
      context: string
    }): Promise<ExecuteRecordResult> {
      const { eventId, sourceId, itemId, sourceType, sessionId, timestamp, context } = input
      return scheduleDbWrite(
        'usage.execute.record',
        async () =>
          await db.transaction(async (tx) => {
            const inserted = await tx
              .insert(schema.executeEvents)
              .values({
                eventId,
                sourceId,
                itemId,
                sourceType,
                timestamp,
                day: Math.floor(timestamp.getTime() / DAY_MS)
              })
              .onConflictDoNothing({ target: schema.executeEvents.eventId })
              .returning({ eventId: schema.executeEvents.eventId })
            if (inserted.length === 0) return { accepted: false, usageStats: null }

            await tx.insert(schema.usageLogs).values({
              sessionId,
              itemId,
              source: sourceId,
              action: 'execute',
              keyword: '',
              timestamp,
              context,
              eventId
            })

            const [usageStatsRow] = await tx
              .insert(schema.itemUsageStats)
              .values({
                sourceId,
                itemId,
                sourceType,
                executeCount: 1,
                lastExecuted: timestamp,
                createdAt: timestamp,
                updatedAt: timestamp
              })
              .onConflictDoUpdate({
                target: [schema.itemUsageStats.sourceId, schema.itemUsageStats.itemId],
                set: {
                  sourceType,
                  executeCount: sql`${schema.itemUsageStats.executeCount} + 1`,
                  lastExecuted: timestamp,
                  updatedAt: timestamp
                }
              })
              .returning()

            await tx
              .insert(schema.usageSummary)
              .values({ itemId, clickCount: 1, lastUsed: timestamp })
              .onConflictDoUpdate({
                target: schema.usageSummary.itemId,
                set: {
                  clickCount: sql`${schema.usageSummary.clickCount} + 1`,
                  lastUsed: timestamp
                }
              })

            const day = Math.floor(timestamp.getTime() / DAY_MS)
            await tx
              .insert(schema.usageTrendDaily)
              .values({ sourceId, itemId, day, executeCount: 1, updatedAt: timestamp })
              .onConflictDoUpdate({
                target: [
                  schema.usageTrendDaily.sourceId,
                  schema.usageTrendDaily.itemId,
                  schema.usageTrendDaily.day
                ],
                set: {
                  executeCount: sql`${schema.usageTrendDaily.executeCount} + 1`,
                  updatedAt: timestamp
                }
              })

            // Same-transaction fold into `item_time_stats`: the hour/weekday/slot
            // distributions describe the same execution as the counts above, so a
            // rollback must not leave one advanced without the other.
            const existingBuckets = await tx
              .select({
                hourDistribution: schema.itemTimeStats.hourDistribution,
                dayOfWeekDistribution: schema.itemTimeStats.dayOfWeekDistribution,
                timeSlotDistribution: schema.itemTimeStats.timeSlotDistribution
              })
              .from(schema.itemTimeStats)
              .where(
                and(
                  eq(schema.itemTimeStats.sourceId, sourceId),
                  eq(schema.itemTimeStats.itemId, itemId)
                )
              )
              .get()
            const folded = foldExecutionIntoStoredBuckets(existingBuckets, timestamp)
            const serializedBuckets = {
              hourDistribution: JSON.stringify(folded.hour),
              dayOfWeekDistribution: JSON.stringify(folded.dayOfWeek),
              timeSlotDistribution: JSON.stringify(folded.timeSlot),
              lastUpdated: timestamp
            }
            await tx
              .insert(schema.itemTimeStats)
              .values({ sourceId, itemId, ...serializedBuckets })
              .onConflictDoUpdate({
                target: [schema.itemTimeStats.sourceId, schema.itemTimeStats.itemId],
                set: serializedBuckets
              })

            return { accepted: true, usageStats: usageStatsRow ?? null }
          }),
        { priority: 'interactive' }
      )
    },

    // Item Time Stats
    async getItemTimeStatsBatch(keys: Array<{ sourceId: string; itemId: string }>) {
      if (keys.length === 0) return []

      const sourceIds = keys.map((k) => k.sourceId)
      const itemIds = keys.map((k) => k.itemId)

      // Same bound-parameter ceiling as getUsageStatsBatch — identical shape, two definitions apart.
      const chunks = chunkKeys(keys)
      if (chunks.length === 1) {
        return db
          .select()
          .from(schema.itemTimeStats)
          .where(
            and(
              inArray(schema.itemTimeStats.sourceId, sourceIds),
              inArray(schema.itemTimeStats.itemId, itemIds)
            )
          )
      }

      const rows: Array<typeof schema.itemTimeStats.$inferSelect> = []
      for (const chunk of chunks) {
        const batch = await db
          .select()
          .from(schema.itemTimeStats)
          .where(
            and(
              inArray(
                schema.itemTimeStats.sourceId,
                chunk.map((key) => key.sourceId)
              ),
              inArray(
                schema.itemTimeStats.itemId,
                chunk.map((key) => key.itemId)
              )
            )
          )
        rows.push(...batch)
      }
      return rows
    },

    /**
     * Time stats for scoring, newest first and bounded.
     *
     * Unbounded before: every cold recommend() read the whole table, parsed each row and passed one
     * key per row into a composite lookup, so the work grew with lifetime item count (#653).
     * Ordering by lastUpdated keeps the rows most likely to win a time slot; the tail it drops is
     * items the user has not touched in a long time, which is a trade-off rather than a free win.
     */
    async getAllItemTimeStats(limit = 2000) {
      return db
        .select()
        .from(schema.itemTimeStats)
        .orderBy(desc(schema.itemTimeStats.lastUpdated))
        .limit(limit)
    },

    // Recommendation Cache
    async getRecommendationCache(cacheKey: string) {
      // Read the SAME home setRecommendationCache targets right now (live
      // resolution — the construction-time auxDb capture may still be the
      // primary fallback, which would make the cache silently write-only:
      // writes on real aux, reads pinned to the primary). Then fall back to
      // the primary db for legacy rows written during the fallback window.
      const liveAuxDb = resolveCurrentAuxDb()?.db ?? auxDb
      const cached = await liveAuxDb
        .select()
        .from(schema.recommendationCache)
        .where(eq(schema.recommendationCache.cacheKey, cacheKey))
        .get()
      if (cached) return cached
      if (liveAuxDb === db) return null
      return db
        .select()
        .from(schema.recommendationCache)
        .where(eq(schema.recommendationCache.cacheKey, cacheKey))
        .get()
    },

    async setRecommendationCache(cacheKey: string, items: unknown[], expiresAt: Date) {
      const sanitizedItems = sanitizeRecommendationCacheValue(items, new WeakSet()) as unknown[]
      const recommendedItems = JSON.stringify(sanitizedItems)
      const createdAt = new Date()

      // recommendation_cache is an aux-owned hot table: resolve the handle at
      // enqueue time (scheduleAuxWrite) instead of using the auxDb captured at
      // createDbUtils() time, which may still be the primary fallback when the
      // dbUtils instance was constructed before the background aux init.
      return scheduleAuxWrite(
        'recommendation.cache',
        (db) =>
          db
            .insert(schema.recommendationCache)
            .values({
              cacheKey,
              recommendedItems,
              createdAt,
              expiresAt
            })
            .onConflictDoUpdate({
              target: schema.recommendationCache.cacheKey,
              set: {
                recommendedItems,
                createdAt,
                expiresAt
              }
            }),
        {
          priority: 'best_effort',
          dropPolicy: 'latest_wins',
          budgetKey: `recommendation.cache:${cacheKey}`,
          maxQueueWaitMs: 8000
        }
      )
    },

    async cleanExpiredRecommendationCache() {
      const now = new Date()
      // Previously a scheduler-bypassing direct delete; route through the
      // single-writer queue like every other main-process write.
      return scheduleAuxWrite(
        'recommendation.cache.clean',
        (db) =>
          db
            .delete(schema.recommendationCache)
            .where(sql`${schema.recommendationCache.expiresAt} < ${now.getTime()}`),
        { priority: 'best_effort', dropPolicy: 'drop' }
      )
    },

    // Plugin Data
    async getPluginData(pluginId: string, key: string) {
      return db
        .select()
        .from(schema.pluginData)
        .where(and(eq(schema.pluginData.pluginId, pluginId), eq(schema.pluginData.key, key)))
        .get()
    },
    async listPluginData(pluginId: string) {
      return db
        .select({ key: schema.pluginData.key, value: schema.pluginData.value })
        .from(schema.pluginData)
        .where(eq(schema.pluginData.pluginId, pluginId))
        .orderBy(schema.pluginData.key)
    },
    async countPluginData(pluginId: string): Promise<number> {
      const result = await db
        .select({ count: sql<number>`COUNT(*)` })
        .from(schema.pluginData)
        .where(eq(schema.pluginData.pluginId, pluginId))
        .get()
      return Number(result?.count ?? 0)
    },
    async setPluginData(pluginId: string, key: string, value: unknown) {
      const stringValue = JSON.stringify(value)
      return scheduleDbWrite(
        'plugin-data.set',
        () =>
          db
            .insert(schema.pluginData)
            .values({ pluginId, key, value: stringValue })
            .onConflictDoUpdate({
              target: [schema.pluginData.pluginId, schema.pluginData.key],
              set: { value: stringValue }
            }),
        { priority: 'interactive' }
      )
    },
    async deletePluginData(pluginId: string, key?: string) {
      return scheduleDbWrite(
        'plugin-data.delete',
        () => {
          if (key) {
            return db
              .delete(schema.pluginData)
              .where(and(eq(schema.pluginData.pluginId, pluginId), eq(schema.pluginData.key, key)))
          }
          return db.delete(schema.pluginData).where(eq(schema.pluginData.pluginId, pluginId))
        },
        { priority: 'interactive' }
      )
    },

    // Pinned Items
    async pinItem(sourceId: string, itemId: string, sourceType: string) {
      return scheduleDbWrite(
        'pinned-items.pin',
        () =>
          db.transaction(async (tx) => {
            const maxOrderResult = await tx
              .select({ maxOrder: sql<number>`MAX(${schema.pinnedItems.order})` })
              .from(schema.pinnedItems)
              .get()
            const nextOrder = (maxOrderResult?.maxOrder ?? -1) + 1

            return tx
              .insert(schema.pinnedItems)
              .values({
                sourceId,
                itemId,
                sourceType,
                pinnedAt: new Date(),
                order: nextOrder
              })
              .onConflictDoNothing()
          }),
        { priority: 'interactive' }
      )
    },

    async unpinItem(sourceId: string, itemId: string) {
      return scheduleDbWrite(
        'pinned-items.unpin',
        () =>
          db
            .delete(schema.pinnedItems)
            .where(
              and(eq(schema.pinnedItems.sourceId, sourceId), eq(schema.pinnedItems.itemId, itemId))
            ),
        { priority: 'interactive' }
      )
    },

    async isPinned(sourceId: string, itemId: string) {
      const result = await db
        .select()
        .from(schema.pinnedItems)
        .where(
          and(eq(schema.pinnedItems.sourceId, sourceId), eq(schema.pinnedItems.itemId, itemId))
        )
        .get()
      return !!result
    },

    async getAllPinnedItems() {
      return db.select().from(schema.pinnedItems).orderBy(schema.pinnedItems.order)
    },

    async togglePin(sourceId: string, itemId: string, sourceType: string) {
      return scheduleDbWrite(
        'pinned-items.toggle',
        () =>
          db.transaction(async (tx) => {
            const existing = await tx
              .select({ sourceId: schema.pinnedItems.sourceId })
              .from(schema.pinnedItems)
              .where(
                and(
                  eq(schema.pinnedItems.sourceId, sourceId),
                  eq(schema.pinnedItems.itemId, itemId)
                )
              )
              .get()
            if (existing) {
              await tx
                .delete(schema.pinnedItems)
                .where(
                  and(
                    eq(schema.pinnedItems.sourceId, sourceId),
                    eq(schema.pinnedItems.itemId, itemId)
                  )
                )
              return false
            }

            const maxOrderResult = await tx
              .select({ maxOrder: sql<number>`MAX(${schema.pinnedItems.order})` })
              .from(schema.pinnedItems)
              .get()
            const nextOrder = (maxOrderResult?.maxOrder ?? -1) + 1
            await tx
              .insert(schema.pinnedItems)
              .values({
                sourceId,
                itemId,
                sourceType,
                pinnedAt: new Date(),
                order: nextOrder
              })
              .onConflictDoNothing()
            return true
          }),
        { priority: 'interactive' }
      )
    }
  }
}

export type DbUtils = ReturnType<typeof createDbUtilsInternal>

export function createDbUtils(
  db: LibSQLDatabase<typeof schema>,
  auxDb?: LibSQLDatabase<typeof schema>,
  split?: DbUtilsSplitContext
): DbUtils {
  return createDbUtilsInternal(db, auxDb ?? db, split)
}
