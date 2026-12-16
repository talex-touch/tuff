import { and, eq, gt, inArray } from 'drizzle-orm'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { dbWriteScheduler } from '../../../../../db/db-write-scheduler'
import { scheduleDbWrite, type ScheduleOptions } from '../../../../../db/db-write'
import type * as schema from '../../../../../db/schema'
import { files as filesSchema, fileTypeIs } from '../../../../../db/schema'
import { createDbUtils, type DbUtils } from '../../../../../db/utils'
import {
  searchIndexWriter,
  type FilePersistencePort
} from '../../../search-engine/search-index-writer'
import type { ExecWriteResult } from '../../../search-engine/workers/search-index-worker-types'
import type { EmbeddingDbRouting } from '../embedding-service'
import type { WorkerStatusSnapshot } from '../workers/worker-status'
import type { FileProviderReconciliationDbRecord } from './file-provider-reconciliation-run-service'

export type FileRow = typeof filesSchema.$inferSelect
export type FileInsertRow = typeof filesSchema.$inferInsert

export interface FilePersistenceDatabaseManager {
  getDb: () => LibSQLDatabase<typeof schema>
  getSearchDb: () => LibSQLDatabase<typeof schema>
  getSearchDatabaseFilePath: () => string
  isSearchSplitEnabled: () => boolean
}

export type SearchIndexWriteExecutor = (
  statements: Array<{ sql: string; args: unknown[] }>,
  mode?: 'single' | 'transaction'
) => Promise<ExecWriteResult[]>

export interface FilePersistenceRouterDeps {
  getDatabaseManager: () => FilePersistenceDatabaseManager | null | undefined
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
  logError: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
  execSearchIndexWrite?: SearchIndexWriteExecutor
  schedulePrimaryDbWrite?: <T>(
    label: string,
    operation: () => Promise<T>,
    options?: ScheduleOptions
  ) => Promise<T>
  waitForPrimaryDbCapacity?: (maxQueued: number) => Promise<void>
  createSplitAwareDbUtils?: typeof createDbUtils
}

/**
 * Cohesive persistence & split-DB topology router for `FileProvider`.
 *
 * Centralizes:
 * 1. Per-call split-DB resolution (never captured at construction; avoids split-brain).
 * 2. `FilePersistencePort` readiness caching and lifecycle management.
 * 3. Split-aware primary-lane vs worker-owned write/capacity gating.
 * 4. Same-home file reads through `dbUtils.getFileIndexReadDb()` so search-DB
 *    persistence only ever consumes search-DB row IDs under split mode.
 */
export class FilePersistenceRouter {
  private port: FilePersistencePort | null = null
  private portGeneration = 0
  private portReady: Promise<boolean> | null = null
  private readonly execSearchIndexWriteImpl: SearchIndexWriteExecutor
  private readonly schedulePrimaryDbWriteImpl: NonNullable<
    FilePersistenceRouterDeps['schedulePrimaryDbWrite']
  >
  private readonly waitForPrimaryDbCapacityImpl: NonNullable<
    FilePersistenceRouterDeps['waitForPrimaryDbCapacity']
  >
  private readonly createSplitAwareDbUtilsImpl: typeof createDbUtils

  constructor(private readonly deps: FilePersistenceRouterDeps) {
    this.execSearchIndexWriteImpl =
      deps.execSearchIndexWrite ??
      (async (statements, mode) => await searchIndexWriter.execWrite(statements, mode))
    this.schedulePrimaryDbWriteImpl = deps.schedulePrimaryDbWrite ?? scheduleDbWrite
    this.waitForPrimaryDbCapacityImpl =
      deps.waitForPrimaryDbCapacity ??
      (async (maxQueued) => dbWriteScheduler.waitForCapacity(maxQueued))
    this.createSplitAwareDbUtilsImpl = deps.createSplitAwareDbUtils ?? createDbUtils
  }

  /**
   * Split topology resolved PER CALL (never captured): whether the file-index
   * tables live in the worker-owned `search-index.db`.
   */
  public isSearchSplitEnabled(): boolean {
    return Boolean(this.deps.getDatabaseManager()?.isSearchSplitEnabled())
  }

  public setPort(port: FilePersistencePort | null): void {
    this.portGeneration += 1
    this.port = port
    this.portReady = null
  }

  public getPort(): FilePersistencePort | null {
    return this.port
  }

  public getPortGeneration(): number {
    return this.portGeneration
  }

  public requirePort(): FilePersistencePort {
    if (!this.port) {
      throw new Error('FILE_PERSISTENCE_PORT_UNAVAILABLE')
    }
    return this.port
  }

  public hasPendingWork(): boolean {
    return this.port?.hasPendingWork() ?? false
  }

  public async getPortStatus(): Promise<WorkerStatusSnapshot | null> {
    return this.port ? await this.port.getStatus() : null
  }

  public async drainPort(timeoutMs: number): Promise<void> {
    if (!this.port) return
    await this.port.drain(timeoutMs)
  }

  private createPortReady(port: FilePersistencePort, generation: number): Promise<boolean> {
    const readyPromise = port
      .waitUntilReady()
      .then(() => this.port === port && this.portGeneration === generation)
      .catch((error) => {
        this.deps.logError('File persistence port readiness failed', error)
        if (this.portReady === readyPromise && this.portGeneration === generation) {
          this.portReady = null
        }
        return false
      })
    return readyPromise
  }

  /**
   * Acquires the current `FilePersistencePort` only after its own generation's
   * readiness resolves without intervening port replacement or detachment.
   *
   * Callers that mutate row IDs MUST use the returned port instance directly so
   * a stale wait resolved for a replaced port can never authorize writes against
   * a newer port.
   */
  public async acquireReadyPort(
    reason: string,
    expectedGeneration?: number
  ): Promise<FilePersistencePort | null> {
    const port = this.port
    if (!port) {
      this.deps.logWarn('File persistence port operation skipped: port unavailable', undefined, {
        reason
      })
      return null
    }
    const generation = this.portGeneration
    if (expectedGeneration !== undefined && generation !== expectedGeneration) {
      this.deps.logWarn(
        'File persistence port operation skipped: stale port generation',
        undefined,
        {
          reason,
          expectedGeneration,
          currentGeneration: generation
        }
      )
      return null
    }
    this.portReady ??= this.createPortReady(port, generation)
    const ready = await this.portReady
    if (
      !ready ||
      this.port !== port ||
      this.portGeneration !== generation ||
      (expectedGeneration !== undefined && this.portGeneration !== expectedGeneration)
    ) {
      this.deps.logWarn(
        'File persistence port operation skipped: readiness unavailable',
        undefined,
        {
          reason
        }
      )
      return null
    }
    return port
  }

  public async ensurePortReady(reason: string): Promise<boolean> {
    return (await this.acquireReadyPort(reason)) !== null
  }

  public async execSearchIndexWrite(
    statements: Array<{ sql: string; args: unknown[] }>,
    mode?: 'single' | 'transaction'
  ): Promise<ExecWriteResult[]> {
    return await this.execSearchIndexWriteImpl(statements, mode)
  }

  public createDbUtils(databaseManager: FilePersistenceDatabaseManager): DbUtils {
    return this.createSplitAwareDbUtilsImpl(databaseManager.getDb(), undefined, {
      enabled: databaseManager.isSearchSplitEnabled(),
      searchDb: databaseManager.getSearchDb(),
      writer: searchIndexWriter
    })
  }

  /**
   * Split-aware database routing for `EmbeddingService`, resolved per call so
   * late topology fallbacks cannot leave embeddings writing to a stale file.
   */
  public createEmbeddingRouting(
    databaseManager: FilePersistenceDatabaseManager
  ): Pick<
    EmbeddingDbRouting,
    'isSplitEnabled' | 'getReadDb' | 'getDatabasePath' | 'getPrimaryDb' | 'execWrite'
  > {
    return {
      isSplitEnabled: () => databaseManager.isSearchSplitEnabled(),
      getReadDb: () => databaseManager.getSearchDb(),
      getDatabasePath: () => databaseManager.getSearchDatabaseFilePath(),
      getPrimaryDb: () => databaseManager.getDb(),
      execWrite: async (statements, mode) => await this.execSearchIndexWrite(statements, mode)
    }
  }

  /**
   * Runs a write directly when split is active (because `dbUtils` forwards to
   * the worker-owned search DB), or queues it on the primary DB write lane when
   * split is off.
   */
  public runSplitAwareDbWrite<T>(label: string, operation: () => Promise<T>): Promise<T> {
    return this.isSearchSplitEnabled()
      ? operation()
      : this.schedulePrimaryDbWriteImpl(label, operation)
  }

  /**
   * Unconditionally schedules a write on the primary DB write lane (e.g.
   * primary-homed opener associations or split-off reset fallbacks).
   */
  public schedulePrimaryDbWrite<T>(
    label: string,
    operation: () => Promise<T>,
    options?: ScheduleOptions
  ): Promise<T> {
    return this.schedulePrimaryDbWriteImpl(label, operation, options)
  }

  public async waitForPrimaryWriteCapacity(maxQueued: number): Promise<void> {
    if (!this.isSearchSplitEnabled()) {
      await this.waitForPrimaryDbCapacityImpl(maxQueued)
    }
  }

  public async waitForCacheWriteCapacity(maxQueued: number, label: string): Promise<boolean> {
    if (this.isSearchSplitEnabled()) {
      return true
    }
    try {
      await this.waitForPrimaryDbCapacityImpl(maxQueued)
      return true
    } catch (error) {
      this.deps.logWarn('Skipped cache write after DB backpressure failure', error, { label })
      return false
    }
  }

  /**
   * Same-home read for incremental write planning (insert-vs-update and row IDs
   * fed into worker-side `updateFileMetadata`). Must read from `getFileIndexReadDb()`
   * so search-home writes never receive primary-home row IDs.
   */
  public async readExistingRowsByPaths(
    dbUtils: Pick<DbUtils, 'getFileIndexReadDb'> | null,
    paths: string[]
  ): Promise<FileRow[]> {
    if (!dbUtils || paths.length === 0) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(inArray(filesSchema.path, paths))
  }

  /** Same-home read of `type = 'file'` rows matching the given paths. */
  public async readFileRowsByPaths(
    dbUtils: Pick<DbUtils, 'getFileIndexReadDb'> | null,
    paths: string[]
  ): Promise<FileRow[]> {
    if (!dbUtils || paths.length === 0) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(and(fileTypeIs('file'), inArray(filesSchema.path, paths)))
  }

  /** Same-home read of `files` rows matching the given IDs. */
  public async readRowsByIds(
    dbUtils: Pick<DbUtils, 'getFileIndexReadDb'> | null,
    ids: number[]
  ): Promise<FileRow[]> {
    if (!dbUtils || ids.length === 0) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(inArray(filesSchema.id, ids))
  }

  /** Same-home keyset page for schema-migration snapshot streaming. */
  public async readFileSnapshotPage(
    dbUtils: Pick<DbUtils, 'getFileIndexReadDb'>,
    afterId: number,
    limit: number
  ): Promise<FileRow[]> {
    return await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(and(eq(filesSchema.type, 'file'), gt(filesSchema.id, afterId)))
      .orderBy(filesSchema.id)
      .limit(limit)
  }

  /** Same-home projection read for reconciliation diffing and update/delete IDs. */
  public async readReconciliationFilesByPaths(
    dbUtils: Pick<DbUtils, 'getFileIndexReadDb'>,
    paths: string[]
  ): Promise<FileProviderReconciliationDbRecord[]> {
    if (paths.length === 0) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select({
        id: filesSchema.id,
        path: filesSchema.path,
        mtime: filesSchema.mtime,
        ctime: filesSchema.ctime,
        size: filesSchema.size,
        lastIndexedAt: filesSchema.lastIndexedAt
      })
      .from(filesSchema)
      .where(and(fileTypeIs('file'), inArray(filesSchema.path, paths)))
  }
}
