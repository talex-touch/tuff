import { and, eq, inArray, sql } from 'drizzle-orm'
import { type DbWritePriority, type ScheduleOptions } from '../../../../../db/db-write-scheduler'
import { scheduleDbWrite } from '../../../../../db/db-write'
import {
  config as configSchema,
  fileExtensions,
  files as filesSchema
} from '../../../../../db/schema'
import type { CoreDatabase, DbUtils } from '../../../../../db/utils'
import {
  APP_DISPLAY_NAME_QUALITY_EXTENSION_KEY,
  APP_ENTRY_ENABLED_EXTENSION_KEY,
  buildManagedEntryExtensions,
  normalizeAppDisplayNameQuality,
  syncScannedAppExtensions,
  upsertAppExtensions,
  type AppDiscoveryKind,
  type AppExtensionInsert,
  type AppExtensionSyncOptions,
  type AppFileWriteDb
} from '../app-index-metadata'
import type { ScannedAppInfo } from '../app-types'
import {
  isProbablyCorruptedDisplayName,
  normalizeDisplayName,
  resolveDisplayName,
  shouldUpdateDisplayName
} from '../display-name-sync-utils'

export type DbAppRecord = typeof filesSchema.$inferSelect

export const APP_CATALOG_COMMIT_CHUNK_SIZE = 50
const SQLITE_IN_CHUNK_SIZE = 200

function chunkItems<T>(items: readonly T[], size = SQLITE_IN_CHUNK_SIZE): T[][] {
  if (items.length <= size) return items.length > 0 ? [[...items]] : []
  const chunks: T[][] = []
  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size))
  }
  return chunks
}

export const APP_INDEX_PERSISTENCE_LABELS = {
  backfillAdd: 'app-provider.backfill-add',
  backfillUpdate: 'app-provider.backfill-update',
  batchAdd: 'app-provider.batch-add',
  batchUpdate: 'app-provider.batch-update',
  batchDelete: 'app-provider.batch-delete',
  entryAdd: 'app-provider.entry-add',
  entryUpdate: 'app-provider.entry-update',
  realtimeDelete: 'app-provider.realtime-delete',
  mdlsUpdate: 'app-provider.mdls-update',
  mdlsDelete: 'app-provider.mdls-delete',
  manualRebuildClear: 'app-provider.manual-rebuild-clear',
  iconPointerRepair: 'app-provider.icon-pointer-repair',
  iconHydrateBatch: 'app-provider.icon-hydrate-batch',
  managedEntryUpdate: 'app-managed-entry.update',
  managedEntryInsert: 'app-managed-entry.insert',
  managedEntryRemove: 'app-managed-entry.remove',
  managedEntrySetEnabled: 'app-managed-entry.set-enabled',
  userAliasesPersist: 'app-user-alias.persist',
  shortcutSave: 'app-shortcut.save'
} as const

export interface AppCatalogMetadataUpdate {
  fileId: number
  app: ScannedAppInfo
  existingDisplayName: string | null
  existingDisplayNameQuality?: ScannedAppInfo['displayNameQuality']
  existingExtensions: Record<string, string | null>
  existingName?: string
}

export interface AppIconPointerRepairBatch {
  upserts: ReadonlyArray<AppExtensionInsert>
  staleIconFileIds: readonly number[]
}

export interface AppHydratedIconEntry {
  appInfo: Pick<ScannedAppInfo, 'path'>
  icon: string
}

export interface AppManagedEntryUpsertInput {
  existingFile?: DbAppRecord
  appInfo: ScannedAppInfo
  displayName: string
  enabled: boolean
}

export interface AppManagedEntryUpsertResult {
  status: 'added' | 'updated'
  file: DbAppRecord
  extensions: AppExtensionInsert[]
}

export interface AppCatalogEntryUpsertOptions {
  managedEntry?: boolean
  discovery?: AppDiscoveryKind
  existingFile?: DbAppRecord
  existingExtensions?: Record<string, string | null>
}

export interface AppIndexPersistencePort {
  upsertScannedAppAdditions(
    label: string,
    apps: readonly ScannedAppInfo[],
    options?: {
      signal?: AbortSignal
      onChunkProcessed?: (processed: number, total: number) => void
    }
  ): Promise<void>

  updateScannedAppMetadata(
    label: string,
    updates: readonly AppCatalogMetadataUpdate[],
    options?: {
      signal?: AbortSignal
      onChunkProcessed?: (processed: number, total: number) => void
    }
  ): Promise<void>

  upsertAppEntry(
    appInfo: ScannedAppInfo,
    options?: AppCatalogEntryUpsertOptions
  ): Promise<'added' | 'updated'>

  upsertManagedEntry(input: AppManagedEntryUpsertInput): Promise<AppManagedEntryUpsertResult | null>

  setManagedEntryEnabled(fileId: number, enabled: boolean): Promise<void>

  deleteAppRecords(
    label: string,
    fileIds: readonly number[],
    options?: { priority?: DbWritePriority }
  ): Promise<number>

  repairIconPointers(batch: AppIconPointerRepairBatch): Promise<void>

  persistHydratedIcons(entries: readonly AppHydratedIconEntry[]): Promise<Set<string>>

  setConfigValue(
    key: string,
    value: string,
    options?: { priority?: DbWritePriority; label?: string }
  ): Promise<boolean>
}

type AppTransactionDb = Pick<CoreDatabase, 'insert' | 'update' | 'delete' | 'select'>

export interface SqliteAppIndexPersistenceServiceOptions {
  getDbUtils: () => DbUtils | null
  scheduleWrite?: <T>(
    label: string,
    operation: () => Promise<T>,
    options?: ScheduleOptions
  ) => Promise<T>
  syncScannedAppExtensions?: (
    fileId: number,
    app: ScannedAppInfo,
    writer?: AppFileWriteDb,
    existingExtensions?: Readonly<Record<string, string | null>>,
    options?: AppExtensionSyncOptions
  ) => Promise<void>
}

const EMPTY_APP_EXTENSION_MAP: Readonly<Record<string, string | null>> = {}

function resolveScannedDisplayName(app: Pick<ScannedAppInfo, 'displayName' | 'name'>): string {
  return resolveDisplayName(app.displayName, app.name)
}

export function buildScannedAppUpdateData(
  update: AppCatalogMetadataUpdate
): Partial<typeof filesSchema.$inferInsert> {
  const { app: appInfo, existingDisplayName, existingDisplayNameQuality } = update
  const updateData: Partial<typeof filesSchema.$inferInsert> = {
    path: appInfo.path,
    mtime: appInfo.lastModified
  }

  if (update.existingName !== undefined) {
    updateData.name = isProbablyCorruptedDisplayName(appInfo.name)
      ? update.existingName
      : appInfo.name
  }

  const nextDisplayName = normalizeDisplayName(resolveScannedDisplayName(appInfo))
  if (
    shouldUpdateDisplayName(existingDisplayName, nextDisplayName, {
      currentQuality: existingDisplayNameQuality,
      incomingQuality: appInfo.displayNameQuality
    })
  ) {
    updateData.displayName = nextDisplayName
  }
  return updateData
}

/**
 * Single-writer SQLite persistence service for the primary-homed application catalog.
 *
 * By topology contract (`database-write-contracts.md`), `files` rows of type `'app'`, their
 * `file_extensions`, and app-provider `config` rows stay on the primary database (`database.db`)
 * under both `TUFF_DB_SEARCH_SPLIT_ENABLED=1` and `=0`, while search-index projections are pushed
 * into the worker-owned index via `IndexedSourceRuntime`.
 *
 * Every mutation enters the primary `dbWriteScheduler` lane (`scheduleDbWrite`) with atomic
 * `BEGIN IMMEDIATE` transaction boundaries and zero inner `withSqliteRetry` sleeping while holding
 * the write queue.
 */
export class SqliteAppIndexPersistenceService implements AppIndexPersistencePort {
  private readonly scheduleWrite: NonNullable<
    SqliteAppIndexPersistenceServiceOptions['scheduleWrite']
  >

  constructor(private readonly options: SqliteAppIndexPersistenceServiceOptions) {
    this.scheduleWrite = options.scheduleWrite ?? scheduleDbWrite
  }

  private runMutation<T>(
    label: string,
    operation: () => Promise<T>,
    priority: DbWritePriority = 'background'
  ): Promise<T> {
    // Busy retry is owned by DbWriteScheduler (delayed re-enqueue); never wrap inner withSqliteRetry.
    return this.scheduleWrite(label, operation, { priority, dropPolicy: 'none' })
  }

  private async runImmediateTransaction<T>(
    db: CoreDatabase,
    operation: (tx: AppTransactionDb, extensionWriter: AppFileWriteDb | undefined) => Promise<T>
  ): Promise<T> {
    if (typeof db.transaction === 'function') {
      return await db.transaction(
        async (transaction) =>
          await operation(
            transaction as unknown as AppTransactionDb,
            transaction as unknown as AppFileWriteDb
          ),
        { behavior: 'immediate' }
      )
    }
    return await operation(db as unknown as AppTransactionDb, undefined)
  }

  private syncExtensions(
    dbUtils: DbUtils,
    fileId: number,
    app: ScannedAppInfo,
    writer?: AppFileWriteDb,
    existingExtensions?: Readonly<Record<string, string | null>>,
    options?: AppExtensionSyncOptions
  ): Promise<void> {
    if (this.options.syncScannedAppExtensions) {
      return this.options.syncScannedAppExtensions(
        fileId,
        app,
        writer,
        existingExtensions,
        options
      )
    }
    return syncScannedAppExtensions(fileId, app, dbUtils, writer, existingExtensions, options)
  }

  public async upsertScannedAppAdditions(
    label: string,
    apps: readonly ScannedAppInfo[],
    options?: {
      signal?: AbortSignal
      onChunkProcessed?: (processed: number, total: number) => void
    }
  ): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    if (apps.length === 0 || !dbUtils) return
    const db = dbUtils.getDb()
    const signal = options?.signal

    for (let offset = 0; offset < apps.length; offset += APP_CATALOG_COMMIT_CHUNK_SIZE) {
      signal?.throwIfAborted()
      const chunk = apps.slice(offset, offset + APP_CATALOG_COMMIT_CHUNK_SIZE)

      await this.runMutation(label, async () => {
        await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
          for (const appInfo of chunk) {
            signal?.throwIfAborted()
            if (!appInfo) continue
            const [insertedFile] = await tx
              .insert(filesSchema)
              .values({
                path: appInfo.path,
                name: appInfo.name,
                displayName: resolveScannedDisplayName(appInfo),
                type: 'app' as const,
                mtime: appInfo.lastModified,
                ctime: new Date()
              })
              .onConflictDoUpdate({
                target: filesSchema.path,
                set: {
                  name: sql`excluded.name`,
                  displayName: sql`excluded.display_name`,
                  mtime: sql`excluded.mtime`
                }
              })
              .returning()

            if (insertedFile) {
              await this.syncExtensions(
                dbUtils,
                insertedFile.id,
                appInfo,
                extensionWriter,
                EMPTY_APP_EXTENSION_MAP
              )
            }
          }
        })
      })

      options?.onChunkProcessed?.(offset + chunk.length, apps.length)
    }
  }

  public async updateScannedAppMetadata(
    label: string,
    updates: readonly AppCatalogMetadataUpdate[],
    options?: {
      signal?: AbortSignal
      onChunkProcessed?: (processed: number, total: number) => void
    }
  ): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    if (updates.length === 0 || !dbUtils) return
    const db = dbUtils.getDb()
    const signal = options?.signal

    for (let offset = 0; offset < updates.length; offset += APP_CATALOG_COMMIT_CHUNK_SIZE) {
      signal?.throwIfAborted()
      const chunk = updates.slice(offset, offset + APP_CATALOG_COMMIT_CHUNK_SIZE)

      await this.runMutation(label, async () => {
        await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
          for (const update of chunk) {
            signal?.throwIfAborted()
            const { fileId, app: appInfo } = update
            await tx
              .update(filesSchema)
              .set(buildScannedAppUpdateData(update))
              .where(eq(filesSchema.id, fileId))
            await this.syncExtensions(
              dbUtils,
              fileId,
              appInfo,
              extensionWriter,
              update.existingExtensions
            )
          }
        })
      })

      options?.onChunkProcessed?.(offset + chunk.length, updates.length)
    }
  }

  public async upsertAppEntry(
    appInfo: ScannedAppInfo,
    options: AppCatalogEntryUpsertOptions = {}
  ): Promise<'added' | 'updated'> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) throw new Error('APP_INDEX_DATABASE_UNAVAILABLE')

    const db = dbUtils.getDb()
    const priority: DbWritePriority = options.managedEntry === true ? 'interactive' : 'background'

    if (options.existingFile) {
      const existingFile = options.existingFile
      const existingExtensions = options.existingExtensions ?? {}
      const updateData: Partial<typeof filesSchema.$inferInsert> = {
        name: isProbablyCorruptedDisplayName(appInfo.name) ? existingFile.name : appInfo.name,
        mtime: appInfo.lastModified,
        lastIndexedAt: new Date()
      }

      const normalizedDisplayName = normalizeDisplayName(resolveScannedDisplayName(appInfo))
      if (
        shouldUpdateDisplayName(existingFile.displayName, normalizedDisplayName, {
          currentQuality: normalizeAppDisplayNameQuality(
            existingExtensions[APP_DISPLAY_NAME_QUALITY_EXTENSION_KEY]
          ),
          incomingQuality: appInfo.displayNameQuality
        })
      ) {
        updateData.displayName = normalizedDisplayName
      }

      await this.runMutation(
        APP_INDEX_PERSISTENCE_LABELS.entryUpdate,
        async () => {
          await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
            await tx.update(filesSchema).set(updateData).where(eq(filesSchema.id, existingFile.id))
            if (options.managedEntry === true) {
              await upsertAppExtensions(
                extensionWriter,
                dbUtils,
                buildManagedEntryExtensions(existingFile.id, appInfo, true)
              )
            } else {
              await this.syncExtensions(
                dbUtils,
                existingFile.id,
                appInfo,
                extensionWriter,
                existingExtensions,
                { discovery: options.discovery, insertedRow: false }
              )
            }
          })
        },
        priority
      )

      return 'updated'
    }

    await this.runMutation(
      APP_INDEX_PERSISTENCE_LABELS.entryAdd,
      async () => {
        await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
          const [inserted] = await tx
            .insert(filesSchema)
            .values({
              path: appInfo.path,
              name: appInfo.name,
              displayName: resolveScannedDisplayName(appInfo),
              type: 'app' as const,
              mtime: appInfo.lastModified,
              ctime: new Date(),
              lastIndexedAt: new Date()
            })
            .returning()

          if (inserted) {
            if (options.managedEntry === true) {
              await upsertAppExtensions(
                extensionWriter,
                dbUtils,
                buildManagedEntryExtensions(inserted.id, appInfo, true)
              )
            } else {
              await this.syncExtensions(
                dbUtils,
                inserted.id,
                appInfo,
                extensionWriter,
                EMPTY_APP_EXTENSION_MAP,
                { discovery: options.discovery, insertedRow: true }
              )
            }
          }
        })
      },
      priority
    )

    return 'added'
  }

  public async upsertManagedEntry(
    input: AppManagedEntryUpsertInput
  ): Promise<AppManagedEntryUpsertResult | null> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) return null
    const db = dbUtils.getDb()
    const { existingFile, appInfo, displayName, enabled } = input

    if (existingFile) {
      const nextExtensions = buildManagedEntryExtensions(existingFile.id, appInfo, enabled)
      await this.runMutation(
        APP_INDEX_PERSISTENCE_LABELS.managedEntryUpdate,
        async () => {
          await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
            await tx
              .update(filesSchema)
              .set({ name: appInfo.name, displayName, mtime: appInfo.lastModified })
              .where(eq(filesSchema.id, existingFile.id))
            await upsertAppExtensions(extensionWriter, dbUtils, nextExtensions)
          })
        },
        'interactive'
      )

      return {
        status: 'updated',
        file: {
          ...existingFile,
          name: appInfo.name,
          displayName,
          mtime: appInfo.lastModified
        },
        extensions: nextExtensions
      }
    }

    return await this.runMutation(
      APP_INDEX_PERSISTENCE_LABELS.managedEntryInsert,
      async () => {
        return await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
          const [insertedFile] = await tx
            .insert(filesSchema)
            .values({
              path: appInfo.path,
              name: appInfo.name,
              displayName,
              type: 'app' as const,
              mtime: appInfo.lastModified,
              ctime: new Date()
            })
            .returning()
          if (!insertedFile) return null

          const nextExtensions = buildManagedEntryExtensions(insertedFile.id, appInfo, enabled)
          await upsertAppExtensions(extensionWriter, dbUtils, nextExtensions)
          return {
            status: 'added' as const,
            file: insertedFile,
            extensions: nextExtensions
          }
        })
      },
      'interactive'
    )
  }

  public async setManagedEntryEnabled(fileId: number, enabled: boolean): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) throw new Error('APP_INDEX_DATABASE_UNAVAILABLE')
    const db = dbUtils.getDb()
    const value = enabled ? '1' : '0'

    await this.runMutation(
      APP_INDEX_PERSISTENCE_LABELS.managedEntrySetEnabled,
      async () => {
        await this.runImmediateTransaction(db, async (_tx, extensionWriter) => {
          await upsertAppExtensions(extensionWriter, dbUtils, [
            { fileId, key: APP_ENTRY_ENABLED_EXTENSION_KEY, value }
          ])
        })
      },
      'interactive'
    )
  }

  public async deleteAppRecords(
    label: string,
    fileIds: readonly number[],
    options?: { priority?: DbWritePriority }
  ): Promise<number> {
    const dbUtils = this.options.getDbUtils()
    const uniqueIds = Array.from(
      new Set(fileIds.filter((fileId) => Number.isSafeInteger(fileId) && fileId > 0))
    )
    if (!dbUtils || uniqueIds.length === 0) return 0

    const db = dbUtils.getDb()
    let deletedCount = uniqueIds.length
    await this.runMutation(
      label,
      async () => {
        await this.runImmediateTransaction(db, async (tx) => {
          let targetIds = uniqueIds
          if (typeof tx.select === 'function') {
            const verifiedAppIds: number[] = []
            for (const idChunk of chunkItems(uniqueIds)) {
              const appRows = await tx
                .select({ id: filesSchema.id })
                .from(filesSchema)
                .where(and(eq(filesSchema.type, 'app'), inArray(filesSchema.id, idChunk)))
              for (const row of appRows) {
                verifiedAppIds.push(row.id)
              }
            }
            targetIds = verifiedAppIds
          }
          deletedCount = targetIds.length
          if (targetIds.length === 0) return

          for (const idChunk of chunkItems(targetIds)) {
            await tx.delete(fileExtensions).where(inArray(fileExtensions.fileId, idChunk))
            await tx
              .delete(filesSchema)
              .where(and(eq(filesSchema.type, 'app'), inArray(filesSchema.id, idChunk)))
          }
        })
      },
      options?.priority ?? 'background'
    )
    return deletedCount
  }

  public async repairIconPointers(batch: AppIconPointerRepairBatch): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils || (batch.upserts.length === 0 && batch.staleIconFileIds.length === 0)) {
      return
    }

    const db = dbUtils.getDb()
    const upserts = [...batch.upserts]
    const staleIconFileIds = [...batch.staleIconFileIds]

    await this.runMutation(APP_INDEX_PERSISTENCE_LABELS.iconPointerRepair, async () => {
      await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
        const writer = extensionWriter ?? tx
        if (upserts.length > 0) {
          await upsertAppExtensions(writer, dbUtils, upserts)
        }
        if (staleIconFileIds.length > 0) {
          for (const idChunk of chunkItems(staleIconFileIds)) {
            await writer
              .delete(fileExtensions)
              .where(and(eq(fileExtensions.key, 'icon'), inArray(fileExtensions.fileId, idChunk)))
          }
        }
      })
    })
  }

  public async persistHydratedIcons(
    entries: readonly AppHydratedIconEntry[]
  ): Promise<Set<string>> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils || entries.length === 0) return new Set()

    const entriesByPath = new Map(entries.map((entry) => [entry.appInfo.path, entry]))
    const paths = [...entriesByPath.keys()]
    const db = dbUtils.getDb()

    return await this.runMutation(APP_INDEX_PERSISTENCE_LABELS.iconHydrateBatch, async () => {
      return await this.runImmediateTransaction(db, async (tx, extensionWriter) => {
        const selector = typeof tx.select === 'function' ? tx : db
        const rows: Array<{ id: number; path: string }> = []
        for (const pathChunk of chunkItems(paths)) {
          const chunkRows = await selector
            .select({ id: filesSchema.id, path: filesSchema.path })
            .from(filesSchema)
            .where(and(eq(filesSchema.type, 'app'), inArray(filesSchema.path, pathChunk)))
          rows.push(...chunkRows)
        }
        const extensions = rows.flatMap((row) => {
          const entry = entriesByPath.get(row.path)
          return entry ? [{ fileId: row.id, key: 'icon', value: entry.icon }] : []
        })
        if (extensions.length === 0) return new Set<string>()
        await upsertAppExtensions(extensionWriter ?? tx, dbUtils, extensions)
        return new Set(rows.map((row) => row.path))
      })
    })
  }

  public async setConfigValue(
    key: string,
    value: string,
    options?: { priority?: DbWritePriority; label?: string }
  ): Promise<boolean> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) return false

    const db = dbUtils.getDb()
    const label = options?.label ?? `app-provider.config.${key}`
    await this.runMutation(
      label,
      async () => {
        await db
          .insert(configSchema)
          .values({ key, value })
          .onConflictDoUpdate({
            target: configSchema.key,
            set: { value }
          })
      },
      options?.priority ?? 'background'
    )
    return true
  }
}
