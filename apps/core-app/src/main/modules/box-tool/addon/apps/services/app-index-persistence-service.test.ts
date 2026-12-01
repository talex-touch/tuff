/**
 * Sealed real-libSQL tests for Track D3 / R9 AppProvider persistence convergence:
 *
 * 1. Split-on (`TUFF_DB_SEARCH_SPLIT_ENABLED` runtime mode: primary `database.db` + search
 *    `search-index.db`) vs split-off (`=0` shared `database.db`) parity across add, update,
 *    managed-entry upsert/toggle/remove, icon hydrate/repair, delete, and rebuild.
 * 2. Atomic `BEGIN IMMEDIATE` transaction rollback: a mid-transaction `file_extensions` failure
 *    leaves zero orphaned `files` rows.
 * 3. Real second-connection `SQLITE_BUSY` recovery without head-of-line blocking: the busy write
 *    is parked by `DbWriteScheduler` (with reconnect recovery), allowing an unrelated scheduled
 *    task to run immediately and release the lock before the retried write commits.
 * 4. Rollback `dbUtils` (split off) routes `runWrite` mutations through `dbWriteScheduler` rather
 *    than leaking policy-free direct writes onto `database.db`.
 * 5. Connection / FD handle stability across 60 repeated write batches (mirroring B8).
 *
 * Uses only temporary `fs.mkdtemp` libSQL files and synthetic rows; zero `sleep`, zero Electron.
 */
import { createClient, type Client, type Transaction } from '@libsql/client'
import { execFileSync } from 'node:child_process'
import { readdirSync, readlinkSync } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DbWriteScheduler, dbWriteScheduler } from '../../../../../db/db-write-scheduler'
import * as schema from '../../../../../db/schema'
import { isSqliteBusyError } from '../../../../../db/sqlite-retry'
import { createDbUtils, type CoreDatabase, type DbUtils } from '../../../../../db/utils'
import { SearchIndexStoreAdapter } from '../../../search-engine/indexing-store-adapter'
import {
  noopSearchIndexRuntimeLogger,
  SearchIndexService
} from '../../../search-engine/search-index-service'
import {
  LegacySearchIndexWriter,
  SourceScopedIndexWriterRouter,
  type SearchIndexPhysicalWriter
} from '../../../search-engine/search-index-writer'
import {
  APP_ENTRY_ENABLED_EXTENSION_KEY,
  APP_ENTRY_SOURCE_EXTENSION_KEY,
  APP_INSTALLED_AT_EXTENSION_KEY,
  isAppEntryEnabledExtensionMap,
  resolveAppItemId,
  resolveAppItemIds
} from '../app-index-metadata'
import type { ScannedAppInfo } from '../app-types'
import {
  APP_INDEX_PERSISTENCE_LABELS,
  SqliteAppIndexPersistenceService,
  type DbAppRecord
} from './app-index-persistence-service'
import { AppIndexedSourceRecordMapper } from './app-index-record-sync-service'
import { AppManagedEntryService } from './app-managed-entry-service'

const APP_SOURCE_ID = 'app-provider'
const CONNECTION_DB_FILE = 'app-index-connection-handles.sqlite'
const WRITE_BATCH_ITERATIONS = 60

const CATALOG_DDL = [
  `CREATE TABLE files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    display_name TEXT,
    extension TEXT,
    size INTEGER,
    mtime INTEGER NOT NULL,
    ctime INTEGER NOT NULL,
    last_indexed_at INTEGER NOT NULL DEFAULT 0,
    is_dir INTEGER NOT NULL DEFAULT 0,
    type TEXT NOT NULL DEFAULT 'file',
    content TEXT,
    embedding_status TEXT NOT NULL DEFAULT 'none'
  )`,
  `CREATE TABLE file_extensions (
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT,
    PRIMARY KEY (file_id, key)
  )`,
  `CREATE TABLE config (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT
  )`,
  `CREATE TABLE keyword_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    keyword TEXT NOT NULL,
    item_id TEXT NOT NULL,
    provider_id TEXT NOT NULL DEFAULT '',
    priority REAL NOT NULL DEFAULT 1.0
  )`,
  `CREATE TABLE search_index_meta (
    provider_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    keyword_hash TEXT NOT NULL,
    fts_rowid INTEGER,
    document_hash TEXT,
    doc_id INTEGER,
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    PRIMARY KEY (provider_id, item_id)
  )`,
  `CREATE UNIQUE INDEX idx_search_index_meta_doc_id
    ON search_index_meta(doc_id) WHERE doc_id IS NOT NULL`,
  `CREATE TABLE search_keyword_postings (
    provider_id TEXT NOT NULL,
    keyword TEXT NOT NULL,
    doc_id INTEGER NOT NULL,
    priority REAL NOT NULL DEFAULT 1.0,
    PRIMARY KEY (provider_id, keyword, doc_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX idx_search_keyword_postings_doc
    ON search_keyword_postings(doc_id, priority)`,
  `CREATE TABLE search_index_maintenance_progress (
    task TEXT PRIMARY KEY NOT NULL,
    cursor INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE search_index_pending_commits (
    commit_id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL,
    deleted_records TEXT NOT NULL,
    removed_indexed_items INTEGER NOT NULL
  )`,
  `CREATE TABLE search_index_file_maintenance (
    task_id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    file_path TEXT NOT NULL,
    expected_record TEXT,
    cursor INTEGER NOT NULL DEFAULT 0
  )`
]

async function openRealSqliteFile(
  filePath: string,
  options?: { timeout?: number }
): Promise<{ client: Client; db: CoreDatabase }> {
  const client = createClient({
    url: `file:${filePath}`,
    timeout: options?.timeout ?? 2_000
  })
  await client.execute('PRAGMA journal_mode = WAL')
  await client.execute('PRAGMA foreign_keys = ON')
  for (const ddl of CATALOG_DDL) {
    await client.execute(ddl)
  }
  return { client, db: drizzle(client, { schema }) }
}

function makeScannedApp(
  overrides: Partial<ScannedAppInfo> & { path: string; name: string }
): ScannedAppInfo {
  const { path, name, ...rest } = overrides
  return {
    name,
    displayName: name,
    fileName: name,
    path,
    icon: '',
    bundleId: `com.test.${name.toLowerCase().replace(/\s+/g, '')}`,
    uniqueId: `bundle:com.test.${name.toLowerCase().replace(/\s+/g, '')}`,
    stableId: `bundle:com.test.${name.toLowerCase().replace(/\s+/g, '')}`,
    launchKind: 'path',
    launchTarget: path,
    lastModified: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-10-01T00:00:00Z'),
    ...rest
  }
}

function toExtensionMap(
  records: ReadonlyArray<{ key: string; value: string | null }>
): Record<string, string | null> {
  return records.reduce<Record<string, string | null>>((acc, row) => {
    acc[row.key] = row.value
    return acc
  }, {})
}

function mapDbAppToScannedInfo(
  row: DbAppRecord & { extensions: Record<string, string | null> }
): ScannedAppInfo {
  return {
    name: row.name,
    displayName: row.displayName ?? row.name,
    fileName: row.name,
    path: row.path,
    icon: row.extensions.icon ?? '',
    bundleId: row.extensions.bundleId ?? '',
    uniqueId: row.extensions.appIdentity ?? row.path,
    stableId: row.extensions.appIdentity ?? row.path,
    launchKind: (row.extensions.launchKind as ScannedAppInfo['launchKind']) ?? 'path',
    launchTarget: row.extensions.launchTarget ?? row.path,
    lastModified: row.mtime
  }
}

function createWorkerRuntimeWriter(service: SearchIndexService): SearchIndexPhysicalWriter {
  return {
    mode: 'runtime',
    indexItems: async (sourceId, items, legacyItemIds = []) => {
      const summary = await service.applyProviderItems(sourceId, items, legacyItemIds)
      return summary.removedItems + summary.indexedItems
    },
    beginSourceReplacement: async (sourceId, replacementId) => {
      await service.beginProviderReplacement(sourceId, replacementId)
    },
    stageSourceReplacement: async (sourceId, replacementId, items) => {
      return await service.stageProviderReplacementItems(sourceId, replacementId, items)
    },
    commitSourceReplacement: async (sourceId, replacementId) => {
      return await service.commitProviderReplacement(sourceId, replacementId)
    },
    abortSourceReplacement: async (sourceId, replacementId) => {
      await service.abortProviderReplacement(sourceId, replacementId)
    },
    removeProviderItems: async (sourceId, itemIds) => {
      return await service.removeProviderItems(sourceId, [...itemIds])
    },
    clearSource: async (sourceId) => {
      return await service.removeByProvider(sourceId)
    },
    cleanupSource: async (sourceId) => {
      return await service.cleanupOrphanKeywords(sourceId)
    },
    countSource: async (sourceId) => {
      return await service.countByProvider(sourceId)
    },
    drain: async () => undefined
  }
}

interface TopologyHarness {
  mode: 'split' | 'shared'
  directory: string
  primaryClient: Client
  primaryDb: CoreDatabase
  searchClient: Client | null
  searchDb: CoreDatabase
  dbUtils: DbUtils
  scheduler: DbWriteScheduler
  persistence: SqliteAppIndexPersistenceService
  managedEntries: AppManagedEntryService
  searchIndex: SearchIndexService
  storeAdapter: SearchIndexStoreAdapter
  mapper: AppIndexedSourceRecordMapper
  fetchExtensions: (
    rows: DbAppRecord[]
  ) => Promise<Array<DbAppRecord & { extensions: Record<string, string | null> }>>
  pushRecord: (app: ScannedAppInfo, reason: string) => Promise<void>
  pushDeletes: (itemIds: readonly string[], reason: string) => Promise<void>
  buildRecord: (app: ScannedAppInfo) => Promise<{
    sourceId: string
    recordId: string
    stableKey: string
    kind: 'app'
    title: string
    path: string
    icon: string
    keywords: string[]
    tags: string[]
    search: Awaited<ReturnType<AppIndexedSourceRecordMapper['map']>>['search']
  }>
  close: () => Promise<void>
}

async function createTopologyHarness(mode: 'split' | 'shared'): Promise<TopologyHarness> {
  const directory = await mkdtemp(join(tmpdir(), `app-index-r9-${mode}-`))
  const primary = await openRealSqliteFile(join(directory, 'database.db'))
  const search =
    mode === 'split' ? await openRealSqliteFile(join(directory, 'search-index.db')) : null
  const searchDb = search ? search.db : primary.db

  const scheduler = new DbWriteScheduler()
  const dbUtils = createDbUtils(primary.db)

  const searchIndex = new SearchIndexService(searchDb, {
    logger: noopSearchIndexRuntimeLogger,
    directMode: mode === 'split',
    initializationMode: 'writer'
  })
  await searchIndex.warmup()

  const runtimeWriter = createWorkerRuntimeWriter(searchIndex)
  const legacyWriter = new LegacySearchIndexWriter(searchIndex)
  const router = new SourceScopedIndexWriterRouter({
    runtime: runtimeWriter,
    legacy: legacyWriter,
    defaultMode: mode === 'split' ? 'runtime' : 'legacy',
    visibilityBarrier: {
      waitUntilReadable: async () => await searchIndex.waitUntilReadable()
    }
  })
  const storeAdapter = new SearchIndexStoreAdapter(router)

  const mapper = new AppIndexedSourceRecordMapper({
    generateKeywords: async (app) => {
      const terms = new Set<string>()
      for (const value of [app.displayName, app.name, ...(app.alternateNames ?? [])]) {
        if (!value) continue
        const normalized = value.trim().toLowerCase()
        if (normalized.length > 1) terms.add(normalized)
        for (const token of normalized.split(/\s+/)) {
          if (token.length > 1) terms.add(token)
        }
      }
      return terms
    },
    getAliases: () => [],
    resolveToolSourceIds: () => []
  })

  const persistence = new SqliteAppIndexPersistenceService({
    getDbUtils: () => dbUtils,
    scheduleWrite: (label, op, options) => scheduler.schedule(label, op, options)
  })

  const buildRecord: TopologyHarness['buildRecord'] = async (app) => {
    const mapped = await mapper.map(app)
    return {
      sourceId: APP_SOURCE_ID,
      recordId: mapped.itemId,
      stableKey: mapped.itemId,
      kind: 'app',
      title: app.displayName || app.name,
      path: app.path,
      icon: app.icon,
      keywords: mapped.search.keywords?.map((entry) => entry.value) ?? [],
      tags: mapped.tags,
      search: mapped.search
    }
  }

  const pushRecord = async (app: ScannedAppInfo, reason: string): Promise<void> => {
    await storeAdapter.applyDelta({
      sourceId: APP_SOURCE_ID,
      action: 'change',
      record: await buildRecord(app),
      path: app.path,
      reason
    })
  }

  const pushDeletes = async (itemIds: readonly string[], reason: string): Promise<void> => {
    await storeAdapter.applyDeltas(
      Array.from(new Set(itemIds.filter(Boolean))).map((stableKey) => ({
        sourceId: APP_SOURCE_ID,
        action: 'delete' as const,
        stableKey,
        reason
      }))
    )
  }

  const fetchExtensions: TopologyHarness['fetchExtensions'] = async (rows) => {
    const out: Array<DbAppRecord & { extensions: Record<string, string | null> }> = []
    for (const row of rows) {
      const extRows = await primary.db
        .select()
        .from(schema.fileExtensions)
        .where(eq(schema.fileExtensions.fileId, row.id))
      out.push({ ...row, extensions: toExtensionMap(extRows) })
    }
    return out
  }

  const managedEntries = new AppManagedEntryService({
    getDbUtils: () => dbUtils,
    persistence,
    fetchExtensions,
    mapDbAppToScannedInfo,
    toExtensionMap,
    syncKeywords: async (app) => await pushRecord(app, 'app-managed-entry-upsert'),
    removeIndexedItems: async (itemIds) => await pushDeletes(itemIds, 'app-managed-entry-delete'),
    syncIndexedState: async (app, extensions) => {
      if (extensions && isAppEntryEnabledExtensionMap(extensions)) {
        await pushRecord(app, 'app-managed-entry-enabled')
      } else {
        await pushDeletes(resolveAppItemIds(app), 'app-managed-entry-disabled')
      }
    }
  })

  return {
    mode,
    directory,
    primaryClient: primary.client,
    primaryDb: primary.db,
    searchClient: search?.client ?? null,
    searchDb,
    dbUtils,
    scheduler,
    persistence,
    managedEntries,
    searchIndex,
    storeAdapter,
    mapper,
    fetchExtensions,
    pushRecord,
    pushDeletes,
    buildRecord,
    close: async () => {
      await scheduler.drain()
      search?.client.close()
      primary.client.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
}

function countOpenDbHandles(dbFileName: string): number {
  const targets: string[] = []
  if (process.platform === 'linux') {
    const fdDirectory = `/proc/${process.pid}/fd`
    for (const fd of readdirSync(fdDirectory)) {
      try {
        targets.push(readlinkSync(join(fdDirectory, fd)))
      } catch {
        // Closed between listing and readlink.
      }
    }
  } else {
    const output = execFileSync('lsof', ['-p', String(process.pid), '-Fnft'], { encoding: 'utf8' })
    const handles = new Set<string>()
    let currentFd: string | null = null
    for (const line of output.split('\n')) {
      const field = line.charAt(0)
      if (field === 'f') {
        currentFd = line.slice(1)
      } else if (field === 'p' || field === 'F') {
        currentFd = null
      } else if (field === 'n' && currentFd !== null) {
        handles.add(`${currentFd}:${line.slice(1)}`)
      }
    }
    targets.push(...handles)
  }
  return targets.filter((target) => target.endsWith(dbFileName)).length
}

async function runFullLifecycleSnapshot(harness: TopologyHarness, manualScriptPath: string) {
  // Seed an unrelated type='file' row to prove app mutations never touch non-app rows.
  await harness.primaryClient.execute({
    sql: `INSERT INTO files (path, name, type, mtime, ctime) VALUES (?, ?, 'file', 1000, 1000)`,
    args: ['/synthetic/ordinary-doc.txt', 'ordinary-doc.txt']
  })
  const nonAppRow = (
    await harness.primaryClient.execute(
      `SELECT id FROM files WHERE path = '/synthetic/ordinary-doc.txt'`
    )
  ).rows[0] as unknown as { id: number }
  await harness.primaryClient.execute({
    sql: `INSERT INTO file_extensions (file_id, key, value) VALUES (?, 'summary', 'keep-non-app-ext')`,
    args: [nonAppRow.id]
  })

  // 1. Add scanned apps + push search batch.
  const alpha = makeScannedApp({
    name: 'Alpha Studio',
    displayName: 'Alpha Studio',
    path: '/Applications/Alpha Studio.app',
    alternateNames: ['AlphaIDE'],
    icon: '/cache/app-icons/alpha-v1.png'
  })
  const beta = makeScannedApp({
    name: 'Beta Notes',
    displayName: 'Beta Notes',
    path: '/Applications/Beta Notes.app'
  })
  const gamma = makeScannedApp({
    name: 'Gamma Mail',
    displayName: 'Gamma Mail',
    path: '/Applications/Gamma Mail.app'
  })

  await harness.persistence.upsertScannedAppAdditions(APP_INDEX_PERSISTENCE_LABELS.backfillAdd, [
    alpha,
    beta,
    gamma
  ])
  await harness.storeAdapter.applyBatch({
    sourceId: APP_SOURCE_ID,
    records: await Promise.all([alpha, beta, gamma].map((app) => harness.buildRecord(app))),
    done: true
  })

  // 2. Update scanned metadata (clear alternateNames, update displayName, keep installedAt).
  const [alphaRow] = await harness.fetchExtensions(
    await harness.primaryDb.select().from(schema.files).where(eq(schema.files.path, alpha.path))
  )
  const originalInstalledAt = alphaRow!.extensions[APP_INSTALLED_AT_EXTENSION_KEY]
  expect(originalInstalledAt).toBe(String(alpha.createdAt!.getTime()))

  const alphaUpdated: ScannedAppInfo = {
    ...alpha,
    displayName: 'Alpha Pro Studio',
    alternateNames: [],
    createdAt: new Date('2026-12-01T00:00:00Z'),
    lastModified: new Date('2026-11-15T00:00:00Z')
  }
  await harness.persistence.updateScannedAppMetadata(APP_INDEX_PERSISTENCE_LABELS.backfillUpdate, [
    {
      fileId: alphaRow!.id,
      app: alphaUpdated,
      existingDisplayName: alphaRow!.displayName,
      existingExtensions: alphaRow!.extensions,
      existingName: alphaRow!.name
    }
  ])
  await harness.pushRecord(alphaUpdated, 'app-provider-update')

  // 3. Managed entry atomic upsert + disable + re-enable.
  const manualAdded = await harness.managedEntries.upsert({
    path: manualScriptPath,
    displayName: 'Deploy Tool',
    launchKind: 'shortcut'
  })
  expect(manualAdded.success).toBe(true)
  expect(manualAdded.status).toBe('added')

  const disabled = await harness.managedEntries.setEnabled(manualScriptPath, false)
  expect(disabled.success).toBe(true)
  const searchWhileDisabled = await harness.searchIndex.search(APP_SOURCE_ID, 'deploy', 20)
  expect(searchWhileDisabled.map((hit) => hit.itemId)).not.toContain(manualScriptPath)

  const reenabled = await harness.managedEntries.setEnabled(manualScriptPath, true)
  expect(reenabled.success).toBe(true)
  const searchAfterReenable = await harness.searchIndex.search(APP_SOURCE_ID, 'deploy', 20)
  expect(searchAfterReenable.map((hit) => hit.itemId)).toContain(manualScriptPath)

  // 4. Icon hydrate (with a concurrently-missing app path) + icon pointer repair; FTS delta = 0.
  const ftsCountBeforeIcon = await harness.searchIndex.countByProvider(APP_SOURCE_ID)
  const hydratedPaths = await harness.persistence.persistHydratedIcons([
    { appInfo: { path: beta.path }, icon: '/cache/app-icons/beta-v1.png' },
    { appInfo: { path: '/Applications/AlreadyRemoved.app' }, icon: '/cache/app-icons/ghost.png' }
  ])
  expect([...hydratedPaths]).toEqual([beta.path])

  const [betaRow] = await harness.primaryDb
    .select()
    .from(schema.files)
    .where(eq(schema.files.path, beta.path))
  await harness.persistence.repairIconPointers({
    upserts: [{ fileId: betaRow!.id, key: 'icon', value: '/cache/app-icons/beta-v2.png' }],
    staleIconFileIds: [alphaRow!.id]
  })
  expect(await harness.searchIndex.countByProvider(APP_SOURCE_ID)).toBe(ftsCountBeforeIcon)

  // 5. Delete one scanned app (plus verify non-app row ID AND its extensions are fenced out and survive).
  const [gammaRow] = await harness.primaryDb
    .select()
    .from(schema.files)
    .where(eq(schema.files.path, gamma.path))
  const deletedAppCount = await harness.persistence.deleteAppRecords(
    APP_INDEX_PERSISTENCE_LABELS.batchDelete,
    [gammaRow!.id, nonAppRow.id]
  )
  expect(deletedAppCount).toBe(1)
  const nonAppExtensionsAfterDelete = await harness.primaryClient.execute({
    sql: `SELECT key, value FROM file_extensions WHERE file_id = ?`,
    args: [nonAppRow.id]
  })
  expect(nonAppExtensionsAfterDelete.rows).toHaveLength(1)
  expect((nonAppExtensionsAfterDelete.rows[0] as unknown as { value: string }).value).toBe(
    'keep-non-app-ext'
  )
  await harness.pushDeletes(resolveAppItemIds(gamma), 'app-provider-delete')

  // 6. Rebuild: clear scanned apps, preserve manual entry, re-add scanned apps, replace search index.
  const allAppsBeforeRebuild = await harness.fetchExtensions(
    await harness.dbUtils.getFilesByType('app')
  )
  const scannedIds = allAppsBeforeRebuild
    .filter((row) => row.extensions[APP_ENTRY_SOURCE_EXTENSION_KEY] !== 'manual')
    .map((row) => row.id)
  await harness.persistence.deleteAppRecords(
    APP_INDEX_PERSISTENCE_LABELS.manualRebuildClear,
    scannedIds,
    { priority: 'interactive' }
  )

  const remainingAppsAfterClear = await harness.dbUtils.getFilesByType('app')
  expect(remainingAppsAfterClear.map((row) => row.path)).toEqual([manualScriptPath])

  await harness.persistence.upsertScannedAppAdditions(APP_INDEX_PERSISTENCE_LABELS.batchAdd, [
    alphaUpdated,
    beta
  ])
  const finalCatalog = await harness.fetchExtensions(await harness.dbUtils.getFilesByType('app'))
  const searchableRecords = await Promise.all(
    finalCatalog
      .filter((row) => isAppEntryEnabledExtensionMap(row.extensions))
      .map((row) => harness.buildRecord(mapDbAppToScannedInfo(row)))
  )
  await harness.storeAdapter.replaceSource(APP_SOURCE_ID, searchableRecords)

  // Verify topology invariants.
  const nonAppStillExists = await harness.primaryClient.execute(
    `SELECT COUNT(*) AS cnt FROM files WHERE path = '/synthetic/ordinary-doc.txt' AND type = 'file'`
  )
  expect(Number((nonAppStillExists.rows[0] as unknown as { cnt: number }).cnt)).toBe(1)

  if (harness.mode === 'split') {
    const searchAppRows = await harness.searchClient!.execute(
      `SELECT COUNT(*) AS cnt FROM files WHERE type = 'app'`
    )
    expect(Number((searchAppRows.rows[0] as unknown as { cnt: number }).cnt)).toBe(0)
    const primarySearchIndexRows = await harness.primaryClient.execute(
      `SELECT COUNT(*) AS cnt FROM search_index_meta WHERE provider_id = ?`,
      [APP_SOURCE_ID]
    )
    expect(Number((primarySearchIndexRows.rows[0] as unknown as { cnt: number }).cnt)).toBe(0)
  }

  const alphaSearch = await harness.searchIndex.search(APP_SOURCE_ID, 'alpha pro', 20)
  const betaSearch = await harness.searchIndex.search(APP_SOURCE_ID, 'beta', 20)
  const gammaSearch = await harness.searchIndex.search(APP_SOURCE_ID, 'gamma', 20)
  const deploySearch = await harness.searchIndex.search(APP_SOURCE_ID, 'deploy', 20)

  const normalizedCatalog = finalCatalog
    .map((row) => ({
      path: row.path,
      name: row.name,
      displayName: row.displayName,
      entrySource: row.extensions[APP_ENTRY_SOURCE_EXTENSION_KEY] ?? null,
      entryEnabled: row.extensions[APP_ENTRY_ENABLED_EXTENSION_KEY] ?? null,
      installedAt: row.extensions[APP_INSTALLED_AT_EXTENSION_KEY] ?? null,
      alternateNames: row.extensions.alternateNames ?? null
    }))
    .sort((left, right) => left.path.localeCompare(right.path))

  return {
    catalog: normalizedCatalog,
    indexedCount: await harness.searchIndex.countByProvider(APP_SOURCE_ID),
    alphaHits: alphaSearch.map((hit) => hit.itemId).sort(),
    betaHits: betaSearch.map((hit) => hit.itemId).sort(),
    gammaHits: gammaSearch.map((hit) => hit.itemId).sort(),
    deployHits: deploySearch.map((hit) => hit.itemId).sort()
  }
}

describe('SqliteAppIndexPersistenceService (real libSQL R9 convergence)', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    vi.restoreAllMocks()
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('preserves full split-on vs split-off (=0) parity across add, update, managed entry, icon hydrate, delete, and rebuild', async () => {
    const scriptDir = await mkdtemp(join(tmpdir(), 'app-index-r9-script-'))
    const manualScriptPath = join(scriptDir, 'deploy-tool.sh')
    await writeFile(manualScriptPath, '#!/bin/sh\nexit 0\n', 'utf8')
    cleanups.push(async () => await rm(scriptDir, { recursive: true, force: true }))

    const splitHarness = await createTopologyHarness('split')
    cleanups.push(splitHarness.close)
    const sharedHarness = await createTopologyHarness('shared')
    cleanups.push(sharedHarness.close)

    const splitSnapshot = await runFullLifecycleSnapshot(splitHarness, manualScriptPath)
    const sharedSnapshot = await runFullLifecycleSnapshot(sharedHarness, manualScriptPath)

    expect(splitSnapshot).toEqual(sharedSnapshot)
    expect(splitSnapshot.indexedCount).toBe(3)
    expect(splitSnapshot.alphaHits).toEqual([
      resolveAppItemId({
        stableId: 'bundle:com.test.alphastudio',
        path: '/Applications/Alpha Studio.app'
      })
    ])
    expect(splitSnapshot.betaHits).toEqual([
      resolveAppItemId({
        stableId: 'bundle:com.test.betanotes',
        path: '/Applications/Beta Notes.app'
      })
    ])
    expect(splitSnapshot.gammaHits).toEqual([])
    expect(splitSnapshot.deployHits).toEqual([manualScriptPath])
  })

  it('rolls back files insert atomically when file_extensions write fails mid-transaction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'app-index-r9-atomic-'))
    const { client, db } = await openRealSqliteFile(join(directory, 'database.db'))
    cleanups.push(async () => {
      client.close()
      await rm(directory, { recursive: true, force: true })
    })

    await client.execute(`
      CREATE TRIGGER fail_manual_extension_insert
      BEFORE INSERT ON file_extensions
      WHEN NEW.key = 'entrySource'
      BEGIN
        SELECT RAISE(ABORT, 'simulated-extension-failure');
      END
    `)

    const scheduler = new DbWriteScheduler()
    const dbUtils = createDbUtils(db)
    const persistence = new SqliteAppIndexPersistenceService({
      getDbUtils: () => dbUtils,
      scheduleWrite: (label, op, options) => scheduler.schedule(label, op, options)
    })

    const failure = await persistence
      .upsertManagedEntry({
        appInfo: makeScannedApp({
          name: 'Broken Manual',
          path: '/Users/demo/bin/broken.sh',
          bundleId: '',
          uniqueId: '/Users/demo/bin/broken.sh',
          stableId: '/Users/demo/bin/broken.sh',
          launchKind: 'shortcut'
        }),
        displayName: 'Broken Manual',
        enabled: true
      })
      .then(
        () => null,
        (error: unknown) => error as { message?: string; cause?: { message?: string } }
      )

    expect(failure).toBeTruthy()
    expect(`${failure?.message ?? ''} ${failure?.cause?.message ?? ''}`).toContain(
      'simulated-extension-failure'
    )

    const filesCount = await client.execute('SELECT COUNT(*) AS cnt FROM files')
    const extCount = await client.execute('SELECT COUNT(*) AS cnt FROM file_extensions')
    expect(Number((filesCount.rows[0] as unknown as { cnt: number }).cnt)).toBe(0)
    expect(Number((extCount.rows[0] as unknown as { cnt: number }).cnt)).toBe(0)
  })

  it('persists single-entry watch upserts and config keys atomically with watch install-time semantics', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'app-index-r9-entry-'))
    const { client, db } = await openRealSqliteFile(join(directory, 'database.db'))
    cleanups.push(async () => {
      client.close()
      await rm(directory, { recursive: true, force: true })
    })

    const scheduler = new DbWriteScheduler()
    const dbUtils = createDbUtils(db)
    const persistence = new SqliteAppIndexPersistenceService({
      getDbUtils: () => dbUtils,
      scheduleWrite: (label, op, options) => scheduler.schedule(label, op, options)
    })

    const watchedApp = makeScannedApp({
      name: 'FreshApp',
      displayName: 'FreshApp',
      path: '/Applications/FreshApp.app',
      createdAt: undefined
    })

    const firstStatus = await persistence.upsertAppEntry(watchedApp, { discovery: 'watch' })
    expect(firstStatus).toBe('added')

    const existing = await dbUtils.getFileByPath(watchedApp.path)
    expect(existing).toBeTruthy()
    const initialExtensions = toExtensionMap(await dbUtils.getFileExtensions(existing!.id))
    const initialInstalledAt = Number(initialExtensions[APP_INSTALLED_AT_EXTENSION_KEY])
    expect(Number.isFinite(initialInstalledAt) && initialInstalledAt > 0).toBe(true)

    const secondStatus = await persistence.upsertAppEntry(
      { ...watchedApp, displayName: 'FreshApp Pro', icon: '/cache/app-icons/fresh.png' },
      {
        discovery: 'watch',
        existingFile: existing!,
        existingExtensions: initialExtensions
      }
    )
    expect(secondStatus).toBe('updated')

    const updated = await dbUtils.getFileByPath(watchedApp.path)
    const updatedExtensions = toExtensionMap(await dbUtils.getFileExtensions(existing!.id))
    expect(updated?.displayName).toBe('FreshApp Pro')
    expect(updatedExtensions.icon).toBe('/cache/app-icons/fresh.png')
    expect(updatedExtensions[APP_INSTALLED_AT_EXTENSION_KEY]).toBe(String(initialInstalledAt))

    expect(await persistence.setConfigValue('app_provider_last_backfill', '1700000123')).toBe(true)
    expect(await persistence.setConfigValue('app_provider_last_backfill', '1700000456')).toBe(true)
    const configRow = await client.execute({
      sql: 'SELECT value FROM config WHERE key = ?',
      args: ['app_provider_last_backfill']
    })
    expect(configRow.rows[0]?.value).toBe('1700000456')
  })

  it('recovers from real SQLITE_BUSY via delayed scheduler re-enqueue without blocking unrelated writes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'app-index-r9-busy-'))
    const dbPath = join(directory, 'database.db')
    const writer = await openRealSqliteFile(dbPath, { timeout: 50 })
    const lockClient = createClient({ url: `file:${dbPath}`, timeout: 50 })
    await lockClient.execute('PRAGMA journal_mode = WAL')
    let lockTx: Transaction | null = null

    cleanups.push(async () => {
      await lockTx?.rollback().catch(() => undefined)
      writer.client.close()
      lockClient.close()
      await rm(directory, { recursive: true, force: true })
    })

    const scheduler = new DbWriteScheduler()
    const events: string[] = []
    let releaseQueued = false

    const persistence = new SqliteAppIndexPersistenceService({
      getDbUtils: () => createDbUtils(writer.db),
      scheduleWrite: (label, operation, options) =>
        scheduler.schedule(
          label,
          async () => {
            try {
              return await operation()
            } catch (error) {
              if (isSqliteBusyError(error)) {
                events.push('busy-reconnect')
                writer.client.reconnect()
                await writer.client.execute('PRAGMA journal_mode = WAL')
                await writer.client.execute('PRAGMA foreign_keys = ON')
                if (!releaseQueued) {
                  releaseQueued = true
                  // While the busy task is parked for delayed re-enqueue, enqueue an unrelated
                  // task on the SAME primary lane. If busy backoff slept inside the queue head,
                  // this task could never run to release the lock.
                  void scheduler.schedule(
                    'unrelated.release-lock',
                    async () => {
                      events.push('unrelated-task-ran')
                      if (lockTx) {
                        await lockTx.rollback()
                        lockTx = null
                      }
                    },
                    { priority: 'background', dropPolicy: 'none' }
                  )
                }
              }
              throw error
            }
          },
          {
            ...options,
            busyRetries: 6,
            busyBaseDelayMs: 5,
            busyMaxDelayMs: 10
          }
        )
    })

    lockTx = await lockClient.transaction('write')
    const result = await persistence.upsertManagedEntry({
      appInfo: makeScannedApp({
        name: 'Recovered App',
        path: '/Users/demo/bin/recovered.sh',
        bundleId: '',
        uniqueId: '/Users/demo/bin/recovered.sh',
        stableId: '/Users/demo/bin/recovered.sh',
        launchKind: 'shortcut'
      }),
      displayName: 'Recovered App',
      enabled: true
    })
    events.push('managed-entry-committed')

    expect(result?.status).toBe('added')
    expect(events[0]).toBe('busy-reconnect')
    expect(events).toContain('unrelated-task-ran')
    expect(events.indexOf('unrelated-task-ran')).toBeLessThan(
      events.indexOf('managed-entry-committed')
    )

    const storedFiles = await writer.client.execute(
      `SELECT path, display_name FROM files WHERE path = '/Users/demo/bin/recovered.sh'`
    )
    const storedExts = await writer.client.execute(
      `SELECT key, value FROM file_extensions WHERE file_id = ?`,
      [result!.file.id]
    )
    expect(storedFiles.rows).toHaveLength(1)
    expect(storedExts.rows.some((row) => row.key === 'entrySource' && row.value === 'manual')).toBe(
      true
    )
    await scheduler.drain()
    expect(scheduler.getStats().lanes.primary.queued).toBe(0)
    expect(scheduler.getStats().lanes.primary.processing).toBe(false)
  })

  it('routes non-split dbUtils writes through dbWriteScheduler instead of policy-free direct queries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'app-index-r9-dbutils-'))
    const { client, db } = await openRealSqliteFile(join(directory, 'database.db'))
    cleanups.push(async () => {
      client.close()
      await rm(directory, { recursive: true, force: true })
    })

    await client.execute({
      sql: `INSERT INTO files (id, path, name, type, mtime, ctime) VALUES (1, '/Applications/Test.app', 'Test', 'app', 1, 1)`
    })

    const scheduleSpy = vi.spyOn(dbWriteScheduler, 'schedule')
    const dbUtils = createDbUtils(db)

    await dbUtils.addFileExtensions([{ fileId: 1, key: 'bundleId', value: 'com.test.app' }])
    await dbUtils.addFileExtension(1, 'icon', '/cache/test.png')
    await dbUtils.removeFileExtensions(1, ['icon'])

    expect(scheduleSpy.mock.calls.map(([label]) => label)).toEqual([
      'db-utils.file-extensions.upsert',
      'db-utils.file-extensions.upsert',
      'db-utils.file-extensions.remove'
    ])
    const remaining = await dbUtils.getFileExtensions(1)
    expect(remaining).toEqual([{ fileId: 1, key: 'bundleId', value: 'com.test.app' }])
  })

  it('keeps libSQL file descriptors bounded across 60 repeated app catalog write batches (B8 parity)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'app-index-r9-handles-'))
    const dbPath = join(directory, CONNECTION_DB_FILE)
    const { client, db } = await openRealSqliteFile(dbPath)
    cleanups.push(async () => {
      client.close()
      await rm(directory, { recursive: true, force: true })
    })

    const scheduler = new DbWriteScheduler()
    const dbUtils = createDbUtils(db)
    const persistence = new SqliteAppIndexPersistenceService({
      getDbUtils: () => dbUtils,
      scheduleWrite: (label, op, options) => scheduler.schedule(label, op, options)
    })

    const baseApps = [
      makeScannedApp({ name: 'HandleOne', path: '/Applications/HandleOne.app' }),
      makeScannedApp({ name: 'HandleTwo', path: '/Applications/HandleTwo.app' }),
      makeScannedApp({ name: 'HandleThree', path: '/Applications/HandleThree.app' })
    ]

    // Warm-up: acquire pooled connection before taking baseline FD count.
    await persistence.upsertScannedAppAdditions(APP_INDEX_PERSISTENCE_LABELS.batchAdd, baseApps)
    const before = countOpenDbHandles(CONNECTION_DB_FILE)

    // Probe self-check so FD counter cannot silently report zero.
    const probe = await open(dbPath, 'r')
    const withProbe = countOpenDbHandles(CONNECTION_DB_FILE)
    await probe.close()

    const seededRows = await db.select().from(schema.files)
    const firstRow = seededRows[0]!
    for (let iteration = 0; iteration < WRITE_BATCH_ITERATIONS; iteration += 1) {
      await persistence.upsertScannedAppAdditions(APP_INDEX_PERSISTENCE_LABELS.batchAdd, baseApps)
      await persistence.persistHydratedIcons([
        { appInfo: { path: baseApps[0]!.path }, icon: `/cache/app-icons/iter-${iteration}.png` }
      ])
      await persistence.repairIconPointers({
        upserts: [
          {
            fileId: firstRow.id,
            key: 'icon',
            value: `/cache/app-icons/repaired-${iteration}.png`
          }
        ],
        staleIconFileIds: []
      })
      await persistence.setConfigValue(
        'app_provider_last_full_sync',
        String(1_700_000_000 + iteration)
      )
    }
    const after = countOpenDbHandles(CONNECTION_DB_FILE)

    expect(
      withProbe,
      `probe handle on ${CONNECTION_DB_FILE} not observed: before=${before}, withProbe=${withProbe}`
    ).toBe(before + 1)
    expect(
      after,
      `open handles on ${CONNECTION_DB_FILE}: ${before} before vs ${after} after ${WRITE_BATCH_ITERATIONS} write rounds`
    ).toBeLessThanOrEqual(before + 2)
  })
})
