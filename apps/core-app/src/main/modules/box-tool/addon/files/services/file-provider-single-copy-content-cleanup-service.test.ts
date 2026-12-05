import { createClient, type Client, type InValue } from '@libsql/client'
import { FILE_CONTENT_CHUNKS_KEY, readFileContentChunks } from '@talex-touch/utils/search'
import { drizzle } from 'drizzle-orm/libsql'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../../../../db/schema'
import { createDbUtils } from '../../../../../db/utils'
import { sha256Hex } from '../../../search-engine/file-index-persistence-repository'
import { SearchIndexService } from '../../../search-engine/search-index-service'
import { searchIndexWriter } from '../../../search-engine/search-index-writer'
import { FILE_CONTENT_HASH_KEY } from '../constants'
import { buildFileContentMatch } from './file-content-match'
import { FileProviderBootPassService } from './file-provider-boot-pass-service'
import {
  FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION,
  FileProviderSingleCopyContentCleanupService
} from './file-provider-single-copy-content-cleanup-service'

const clients: Client[] = []
const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const client of clients.splice(0)) client.close()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function openLibsqlHome(
  name: string,
  options?: { incrementalAutoVacuum?: boolean; initFts?: boolean }
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tuff-single-copy-cleanup-'))
  tempDirs.push(dir)
  const dbPath = path.join(dir, `${name}.sqlite`)
  const client = createClient({ url: `file:${dbPath}` })
  clients.push(client)

  if (options?.incrementalAutoVacuum) {
    await client.execute('PRAGMA auto_vacuum = INCREMENTAL')
  }

  await client.executeMultiple(`
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      display_name TEXT,
      extension TEXT,
      size INTEGER,
      mtime INTEGER NOT NULL DEFAULT 0,
      ctime INTEGER NOT NULL DEFAULT 0,
      last_indexed_at INTEGER NOT NULL DEFAULT 0,
      is_dir INTEGER NOT NULL DEFAULT 0,
      type TEXT NOT NULL DEFAULT 'file',
      content TEXT,
      embedding_status TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE file_extensions (
      file_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT,
      PRIMARY KEY (file_id, key)
    );
    CREATE TABLE file_index_progress (
      file_id INTEGER NOT NULL PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      progress INTEGER NOT NULL DEFAULT 0,
      processed_bytes INTEGER,
      total_bytes INTEGER,
      last_error TEXT,
      started_at INTEGER,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE embeddings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      embedding BLOB NOT NULL,
      model TEXT NOT NULL,
      content_hash TEXT,
      created_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE keyword_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      item_id TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '',
      priority REAL NOT NULL DEFAULT 1.0
    );
  `)

  const db = drizzle(client, { schema })
  let searchIndex: SearchIndexService | undefined
  if (options?.initFts) {
    searchIndex = new SearchIndexService(db as never, {
      directMode: true,
      initializationMode: 'writer'
    })
    await searchIndex.warmup()
  } else {
    await client.executeMultiple(`
      CREATE TABLE search_index_meta (
        provider_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        keyword_hash TEXT NOT NULL DEFAULT '',
        fts_rowid INTEGER,
        document_hash TEXT,
        doc_id INTEGER,
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (provider_id, item_id)
      );
      CREATE VIRTUAL TABLE search_index USING fts5(
        item_id UNINDEXED,
        provider UNINDEXED,
        type UNINDEXED,
        title,
        title_compact,
        keywords,
        tags,
        path,
        content,
        tokenize = 'unicode61'
      );
    `)
  }

  return { dir, dbPath, client, db, searchIndex }
}

function buildDeterministicBody(
  index: number,
  targetBytes: number
): {
  uniqueToken: string
  mixedCaseToken: string
  body: string
  chunks: Array<{ text: string; pageNumber: number }>
} {
  const uniqueToken = `plancdoc${String(index).padStart(3, '0')}`
  const mixedCaseToken = `PlancCase${String(index).padStart(3, '0')}`
  const leadParagraph = `Contract section for ${uniqueToken} (${mixedCaseToken}) covering tenant renewal terms.`
  const fillerUnit = `Clause paragraph reference ${index} compliance audit verification ledger buffer `
  const repeatCount = Math.max(
    1,
    Math.ceil((targetBytes - leadParagraph.length) / fillerUnit.length)
  )
  const pad = fillerUnit
    .repeat(repeatCount)
    .slice(0, Math.max(256, targetBytes - leadParagraph.length))
  const body = `${leadParagraph}\n\n${pad}`
  return {
    uniqueToken,
    mixedCaseToken,
    body,
    chunks: [
      { text: leadParagraph, pageNumber: 1 },
      { text: pad.slice(0, 1024), pageNumber: 2 }
    ]
  }
}

describe('FileProviderSingleCopyContentCleanupService', () => {
  it('measures real libSQL storage reduction across 120 files (5-30 KB each) with zero FTS/snippet drift', async () => {
    const fileCount = 120
    const primary = await openLibsqlHome('primary-measure')
    const search = await openLibsqlHome('search-measure', {
      incrementalAutoVacuum: true,
      initFts: true
    })

    const docs = Array.from({ length: fileCount }, (_, index) => {
      const targetBytes = 5 * 1024 + ((index * 7919) % (25 * 1024))
      return {
        id: index + 1,
        path: `/corpus/doc-${String(index).padStart(3, '0')}.md`,
        name: `doc-${String(index).padStart(3, '0')}.md`,
        ...buildDeterministicBody(index, targetBytes)
      }
    })

    await search.client.batch(
      docs.flatMap((doc) => [
        {
          sql: `INSERT INTO files (id, path, name, extension, size, mtime, ctime, last_indexed_at, is_dir, type, content, embedding_status)
                VALUES (?, ?, ?, '.md', ?, 1700000000, 1690000000, 1710000000, 0, 'file', ?, 'completed')`,
          args: [doc.id, doc.path, doc.name, doc.body.length, doc.body]
        },
        {
          sql: 'INSERT INTO file_extensions (file_id, key, value) VALUES (?, ?, ?)',
          args: [doc.id, FILE_CONTENT_CHUNKS_KEY, JSON.stringify(doc.chunks)]
        }
      ]),
      'write'
    )

    await search.searchIndex!.indexItems(
      docs.map((doc) => ({
        itemId: doc.path,
        providerId: 'file-provider',
        type: 'file',
        name: doc.name,
        path: doc.path,
        extension: '.md',
        content: doc.body
      }))
    )

    await search.client.executeMultiple('PRAGMA incremental_vacuum(10000);')
    await search.client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    const legacyBytes = (await stat(search.dbPath)).size
    const sampleIndices = [0, 42, 119]
    const beforeSearchIds = await Promise.all(
      sampleIndices.map((idx) =>
        search.searchIndex!.search('file-provider', docs[idx]!.uniqueToken, 10)
      )
    )
    const beforeSnippets = sampleIndices.map((idx) => {
      const doc = docs[idx]!
      return buildFileContentMatch(doc.chunks, doc.mixedCaseToken)
    })

    const execWriteSpy = vi
      .spyOn(searchIndexWriter, 'execWrite')
      .mockImplementation(async (statements) => {
        const batchResult = await search.client.batch(
          statements.map((stmt) => ({ sql: stmt.sql, args: stmt.args as InValue[] })),
          'write'
        )
        return batchResult.map((entry) => ({
          rowsAffected: Number(entry.rowsAffected ?? 0),
          lastInsertRowid: null,
          rows: []
        }))
      })

    const dbUtils = createDbUtils(primary.db, primary.db, {
      enabled: true,
      searchDb: search.db,
      writer: searchIndexWriter
    })

    const bootPass = new FileProviderBootPassService({
      sourceId: 'file-provider',
      getDbUtils: () => dbUtils,
      isShuttingDown: () => false,
      isSearchSplitEnabled: () => true,
      isRuntimeReady: () => true,
      getRuntimeMutationDelegate: () => ({}) as never,
      getMaintenance: () => ({ signal: new AbortController().signal }) as never,
      getWatchPaths: () => [],
      countIndexedRows: async () => fileCount,
      mapRecord: (row) => ({
        sourceId: 'file-provider',
        recordId: row.path,
        stableKey: row.path,
        kind: 'file',
        title: row.name,
        metadata: row.content ? { content: row.content } : undefined
      }),
      emitRecordBatch: async () => undefined,
      logInfo: () => undefined,
      logDebug: () => undefined,
      logWarn: () => undefined
    })

    const internal = bootPass as unknown as {
      singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService
    }
    const result = await internal.singleCopyContentCleanupService.run()
    expect(result).toEqual({
      status: 'completed',
      pages: 1,
      migrated: fileCount,
      skippedNoFts: 0,
      failed: 0
    })
    expect(execWriteSpy).toHaveBeenCalledTimes(1)

    // Reclaim freed overflow pages using `executeMultiple` (matching search-index-worker.ts).
    await search.client.executeMultiple('PRAGMA incremental_vacuum(10000);')
    await search.client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    const freelistRow = (await search.client.execute('PRAGMA freelist_count')).rows[0]
    expect(Number(freelistRow?.freelist_count ?? 0)).toBe(0)

    const singleCopyBytes = (await stat(search.dbPath)).size
    const savedBytes = legacyBytes - singleCopyBytes
    const reductionPct = Number(((savedBytes / legacyBytes) * 100).toFixed(2))
    console.info('[PlanC libSQL measurement]', {
      fileCount,
      legacyBytes,
      singleCopyBytes,
      savedBytes,
      reductionPct
    })

    expect(singleCopyBytes).toBeLessThan(legacyBytes)
    expect(savedBytes).toBeGreaterThan(750 * 1024)
    expect(reductionPct).toBeGreaterThan(30)

    const nonNullRows = (
      await search.client.execute('SELECT COUNT(*) AS cnt FROM files WHERE content IS NOT NULL')
    ).rows
    expect(Number(nonNullRows[0]?.cnt)).toBe(0)

    const storedHashes = (
      await search.client.execute({
        sql: 'SELECT file_id, value FROM file_extensions WHERE key = ? ORDER BY file_id ASC',
        args: [FILE_CONTENT_HASH_KEY]
      })
    ).rows
    expect(storedHashes).toHaveLength(fileCount)
    for (const idx of sampleIndices) {
      expect(storedHashes[idx]?.value).toBe(sha256Hex(docs[idx]!.body))
    }

    const reopenedSearch = search.searchIndex!

    // Zero FTS recall drift and zero snippet/candidate-hydration drift after files.content becomes NULL.
    const afterSearchIds = await Promise.all(
      sampleIndices.map((idx) => reopenedSearch.search('file-provider', docs[idx]!.uniqueToken, 10))
    )
    expect(afterSearchIds).toEqual(beforeSearchIds)

    for (let i = 0; i < sampleIndices.length; i++) {
      const idx = sampleIndices[i]!
      const doc = docs[idx]!
      const byPath = await reopenedSearch.loadFileCandidatesByPaths([doc.path])
      const byId = await reopenedSearch.loadFileCandidatesByIds([doc.id])
      expect(byPath.some((row) => row.file.content === doc.body.toLowerCase())).toBe(true)
      expect(byId.some((row) => row.file.content === doc.body.toLowerCase())).toBe(true)

      const chunkRow = byPath.find((row) => row.extensionKey === FILE_CONTENT_CHUNKS_KEY)
      const afterSnippet = buildFileContentMatch(
        readFileContentChunks(chunkRow?.extensionValue ?? null),
        doc.mixedCaseToken
      )
      expect(afterSnippet).toEqual(beforeSnippets[i])
      expect(afterSnippet?.snippet).toContain(doc.mixedCaseToken)
    }
  })

  it.each(['split', 'single'] as const)(
    'pages 250+ rows in LIMIT 200 slices on %s, preserves rows lacking fts_rowid, and gates v1 completion',
    async (topology) => {
      const primary = await openLibsqlHome(`primary-${topology}`)
      const search = topology === 'split' ? await openLibsqlHome(`search-${topology}`) : primary

      const convertibleCount = 250
      const batchStatements: Array<{ sql: string; args: InValue[] }> = []
      for (let id = 1; id <= convertibleCount; id++) {
        const filePath = `/paged/file-${id}.txt`
        const body = `paged body ${id}`
        batchStatements.push(
          {
            sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                  VALUES (?, ?, ?, 1, 1, 'file', ?)`,
            args: [id, filePath, `file-${id}.txt`, body]
          },
          {
            sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                  VALUES ('file-provider', ?, 'kw', ?)`,
            args: [filePath, id]
          }
        )
      }
      // Missing FTS copy (`fts_rowid IS NULL`) and absent meta row must NEVER lose `files.content`.
      batchStatements.push(
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (251, '/paged/null-fts.txt', 'null-fts.txt', 1, 1, 'file', 'keep-null-fts'),
                       (252, '/paged/no-meta.txt', 'no-meta.txt', 1, 1, 'file', 'keep-no-meta'),
                       (253, '/Applications/Sample.app', 'Sample.app', 1, 1, 'app', 'keep-app-row')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                VALUES ('file-provider', '/paged/null-fts.txt', 'kw', NULL)`,
          args: []
        }
      )
      await search.client.batch(batchStatements, 'write')

      const execWriteSpy = vi
        .spyOn(searchIndexWriter, 'execWrite')
        .mockImplementation(async (statements) => {
          const batchResult = await search.client.batch(
            statements.map((stmt) => ({ sql: stmt.sql, args: stmt.args as InValue[] })),
            'write'
          )
          return batchResult.map((entry) => ({
            rowsAffected: Number(entry.rowsAffected ?? 0),
            lastInsertRowid: null,
            rows: []
          }))
        })

      const dbUtils = createDbUtils(
        primary.db,
        primary.db,
        topology === 'split'
          ? { enabled: true, searchDb: search.db, writer: searchIndexWriter }
          : undefined
      )

      const bootPass = new FileProviderBootPassService({
        sourceId: 'file-provider',
        getDbUtils: () => dbUtils,
        isShuttingDown: () => false,
        isSearchSplitEnabled: () => topology === 'split',
        isRuntimeReady: () => true,
        getRuntimeMutationDelegate: () => ({}) as never,
        getMaintenance: () => ({ signal: new AbortController().signal }) as never,
        getWatchPaths: () => [],
        countIndexedRows: async () => convertibleCount,
        mapRecord: (row) => ({
          sourceId: 'file-provider',
          recordId: row.path,
          stableKey: row.path,
          kind: 'file',
          title: row.name
        }),
        emitRecordBatch: async () => undefined,
        logInfo: () => undefined,
        logDebug: () => undefined,
        logWarn: () => undefined
      })

      const internal = bootPass as unknown as {
        singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService
      }

      const firstRun = await internal.singleCopyContentCleanupService.run()
      expect(firstRun).toEqual({
        status: 'completed',
        pages: 2,
        migrated: 250,
        skippedNoFts: 2,
        failed: 0
      })
      if (topology === 'split') {
        expect(execWriteSpy).toHaveBeenCalledTimes(2)
      } else {
        expect(execWriteSpy).not.toHaveBeenCalled()
      }

      const unmigrated = (
        await search.client.execute(
          'SELECT id, type, content FROM files WHERE content IS NOT NULL ORDER BY id ASC'
        )
      ).rows
      expect(unmigrated).toEqual([
        { id: 251, type: 'file', content: 'keep-null-fts' },
        { id: 252, type: 'file', content: 'keep-no-meta' },
        { id: 253, type: 'app', content: 'keep-app-row' }
      ])
      expect(
        (
          await primary.client.execute(
            "SELECT value FROM config WHERE key = 'file_provider_single_copy_content_cleanup_version'"
          )
        ).rows
      ).toEqual([])

      // Once FTS rows appear for 251 and 252, the next run finishes migration and freezes v1.
      await search.client.batch(
        [
          {
            sql: "UPDATE search_index_meta SET fts_rowid = 251 WHERE provider_id = 'file-provider' AND item_id = '/paged/null-fts.txt'",
            args: []
          },
          {
            sql: "INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid) VALUES ('file-provider', '/paged/no-meta.txt', 'kw', 252)",
            args: []
          }
        ],
        'write'
      )

      const secondRun = await internal.singleCopyContentCleanupService.run()
      expect(secondRun).toEqual({
        status: 'completed',
        pages: 1,
        migrated: 2,
        skippedNoFts: 0,
        failed: 0
      })
      expect(
        (
          await primary.client.execute(
            "SELECT value FROM config WHERE key = 'file_provider_single_copy_content_cleanup_version'"
          )
        ).rows
      ).toEqual([{ value: String(FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION) }])

      const thirdRun = await internal.singleCopyContentCleanupService.run()
      expect(thirdRun).toEqual({
        status: 'skipped',
        reason: 'already-applied',
        pages: 0,
        migrated: 0,
        skippedNoFts: 0,
        failed: 0
      })
    }
  )

  it('refuses to clear files.content when a concurrent write replaced content before migratePage runs', async () => {
    const primary = await openLibsqlHome('primary-race')
    const dbUtils = createDbUtils(primary.db, primary.db)

    await primary.client.batch(
      [
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/race.txt', 'race.txt', 1, 1, 'file', 'stale snapshot body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                VALUES ('file-provider', '/race.txt', 'kw', 1)`,
          args: []
        }
      ],
      'write'
    )

    const bootPass = new FileProviderBootPassService({
      sourceId: 'file-provider',
      getDbUtils: () => dbUtils,
      isShuttingDown: () => false,
      isSearchSplitEnabled: () => false,
      isRuntimeReady: () => true,
      getRuntimeMutationDelegate: () => ({}) as never,
      getMaintenance: () => ({ signal: new AbortController().signal }) as never,
      getWatchPaths: () => [],
      countIndexedRows: async () => 1,
      mapRecord: (row) => ({
        sourceId: 'file-provider',
        recordId: row.path,
        stableKey: row.path,
        kind: 'file',
        title: row.name
      }),
      emitRecordBatch: async () => undefined,
      logInfo: () => undefined,
      logDebug: () => undefined,
      logWarn: () => undefined
    })

    const internal = bootPass as unknown as {
      migrateSingleCopyContentPage: (
        rows: Array<{ id: number; content: string }>
      ) => Promise<number>
    }

    await primary.client.execute("UPDATE files SET content = 'newer concurrent body' WHERE id = 1")

    const migrated = await internal.migrateSingleCopyContentPage([
      { id: 1, content: 'stale snapshot body' }
    ])
    expect(migrated).toBe(0)
    expect((await primary.client.execute('SELECT content FROM files WHERE id = 1')).rows).toEqual([
      { content: 'newer concurrent body' }
    ])
    expect(
      (
        await primary.client.execute({
          sql: 'SELECT value FROM file_extensions WHERE file_id = 1 AND key = ?',
          args: [FILE_CONTENT_HASH_KEY]
        })
      ).rows
    ).toEqual([])
  })

  it('runs single-copy cleanup before compactSearchIndex("boot-check") and preserves FTS content during keyword backfill', async () => {
    const home = await openLibsqlHome('boot-order', { initFts: true })
    await home.client.batch(
      [
        {
          sql: `INSERT INTO config (key, value) VALUES
                  ('file_provider_overlong_content_cleanup_version', '1'),
                  ('file_provider_legacy_extensions_cleanup_version', '1'),
                  ('file_provider_embedding_blob_version', '1')`,
          args: []
        },
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/boot/legacy.txt', 'legacy.txt', 1, 1, 'file', 'legacy body for boot order'),
                       (2, '/boot/planc.txt', 'planc.txt', 1, 1, 'file', NULL)`,
          args: []
        },
        {
          sql: 'INSERT INTO file_extensions (file_id, key, value) VALUES (?, ?, ?)',
          args: [2, FILE_CONTENT_HASH_KEY, sha256Hex('already migrated body')]
        }
      ],
      'write'
    )
    await home.searchIndex!.indexItems([
      {
        itemId: '/boot/legacy.txt',
        providerId: 'file-provider',
        type: 'file',
        name: 'legacy.txt',
        path: '/boot/legacy.txt',
        content: 'legacy body for boot order'
      },
      {
        itemId: '/boot/planc.txt',
        providerId: 'file-provider',
        type: 'file',
        name: 'planc.txt',
        path: '/boot/planc.txt',
        content: 'already migrated body'
      }
    ])

    const dbUtils = createDbUtils(home.db, home.db)
    const callOrder: string[] = []
    const emittedBatches: Array<Array<{ recordId: string; content?: string }>> = []
    let compactDone = false
    const compactSearchIndex = vi.fn(async (reason: string) => {
      callOrder.push(`compact:${reason}`)
      const remainingLegacy = (
        await home.client.execute(
          'SELECT COUNT(*) AS cnt FROM files WHERE id = 1 AND content IS NOT NULL'
        )
      ).rows
      expect(Number(remainingLegacy[0]?.cnt)).toBe(0)
      compactDone = true
    })

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'Date']
    })

    const bootPass = new FileProviderBootPassService({
      sourceId: 'file-provider',
      getDbUtils: () => dbUtils,
      isShuttingDown: () => false,
      isSearchSplitEnabled: () => false,
      isRuntimeReady: () => true,
      getRuntimeMutationDelegate: () => ({}) as never,
      getMaintenance: () =>
        ({
          signal: new AbortController().signal,
          compactSearchIndex
        }) as never,
      getWatchPaths: () => [],
      countIndexedRows: async () => 2,
      mapRecord: (row) => ({
        sourceId: 'file-provider',
        recordId: row.path,
        stableKey: row.path,
        kind: 'file',
        title: row.name,
        metadata: row.content ? { content: row.content } : undefined
      }),
      emitRecordBatch: async (batch) => {
        emittedBatches.push(
          batch.records.map((record) => ({
            recordId: record.recordId,
            content:
              typeof record.metadata?.content === 'string' ? record.metadata.content : undefined
          }))
        )
      },
      logInfo: () => undefined,
      logDebug: () => undefined,
      logWarn: () => undefined
    })

    const internal = bootPass as unknown as {
      scheduleKeywordSchemaBackfill: () => void
    }
    internal.scheduleKeywordSchemaBackfill()
    for (let step = 0; step < 30 && !compactDone; step += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
    }

    expect(compactDone).toBe(true)
    expect(compactSearchIndex).toHaveBeenCalledWith('boot-check')
    expect(callOrder).toEqual(['compact:boot-check'])
    expect(emittedBatches.flat()).toEqual(
      expect.arrayContaining([
        { recordId: '/boot/legacy.txt', content: 'legacy body for boot order' },
        { recordId: '/boot/planc.txt', content: 'already migrated body' }
      ])
    )
  })
})
