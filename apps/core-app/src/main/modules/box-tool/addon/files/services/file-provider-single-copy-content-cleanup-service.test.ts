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
      unmatched: 0,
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
        unmatched: 0,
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
        unmatched: 0,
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
        unmatched: 0,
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

  it.each(['shared', 'split'] as const)(
    'migrates legacy files.content rows containing embedded NUL bytes on %s using exact BLOB hex matching',
    async (topology) => {
      const primary = await openLibsqlHome(`primary-nul-${topology}`)
      const search = topology === 'split' ? await openLibsqlHome(`search-nul-${topology}`) : primary
      const rawBody = '前缀中文-before-nul\0suffix-after-nul-测试-1234567890'
      const rawBytes = Buffer.from(rawBody, 'utf8')
      const rawHex = rawBytes.toString('hex').toUpperCase()
      expect(sha256Hex(rawBytes)).toBe(sha256Hex(rawBody))

      await search.client.batch(
        [
          {
            sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                  VALUES (1, '/nul-doc.bin', 'nul-doc.bin', 1, 1, 'file', CAST(X'${rawHex}' AS TEXT))`,
            args: []
          },
          {
            sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                  VALUES ('file-provider', '/nul-doc.bin', 'kw', 1)`,
            args: []
          }
        ],
        'write'
      )

      // Confirm SQLite stored the full NUL-containing payload in `TEXT` and confirm whether
      // libSQL's plain TEXT read truncates at the first NUL byte.
      const storedCheck = (
        await search.client.execute(
          'SELECT length(CAST(content AS BLOB)) AS byteLen, hex(CAST(content AS BLOB)) AS rawHex FROM files WHERE id = 1'
        )
      ).rows[0]
      expect(Number(storedCheck?.byteLen)).toBe(rawBytes.length)
      expect(String(storedCheck?.rawHex)).toBe(rawHex)

      const execWriteSpy = vi
        .spyOn(searchIndexWriter, 'execWrite')
        .mockImplementation(async (statements) => {
          const batchResult = await search.client.batch(
            statements.map((stmt) => ({
              sql: stmt.sql,
              args: stmt.args as InValue[]
            })),
            'write'
          )
          return batchResult.map((entry) => ({
            rowsAffected: entry.rowsAffected,
            lastInsertRowid:
              entry.lastInsertRowid === undefined ? null : String(entry.lastInsertRowid),
            rows: entry.rows.map((row) => ({ ...row }))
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
        singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService
      }
      const result = await internal.singleCopyContentCleanupService.run()
      expect(result).toEqual({
        status: 'completed',
        pages: 1,
        migrated: 1,
        skippedNoFts: 0,
        unmatched: 0,
        failed: 0
      })
      if (topology === 'split') {
        expect(execWriteSpy).toHaveBeenCalledTimes(1)
      }
      expect((await search.client.execute('SELECT content FROM files WHERE id = 1')).rows).toEqual([
        { content: null }
      ])
      expect(
        (
          await search.client.execute({
            sql: 'SELECT value FROM file_extensions WHERE file_id = 1 AND key = ?',
            args: [FILE_CONTENT_HASH_KEY]
          })
        ).rows
      ).toEqual([{ value: sha256Hex(rawBytes) }])
      expect(
        (
          await primary.client.execute(
            "SELECT value FROM config WHERE key = 'file_provider_single_copy_content_cleanup_version'"
          )
        ).rows
      ).toEqual([{ value: String(FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION) }])

      // Also verify lowercase `contentHex` normalization in migrateSingleCopyContentPage.
      const lowerBody = '小写十六进制\0lowercase-hex-body'
      const lowerBytes = Buffer.from(lowerBody, 'utf8')
      const lowerHex = lowerBytes.toString('hex').toLowerCase()
      await search.client.batch(
        [
          {
            sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                  VALUES (2, '/nul-lower.bin', 'nul-lower.bin', 1, 1, 'file', CAST(X'${lowerHex.toUpperCase()}' AS TEXT))`,
            args: []
          },
          {
            sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                  VALUES ('file-provider', '/nul-lower.bin', 'kw', 2)`,
            args: []
          }
        ],
        'write'
      )
      const internalMigrate = bootPass as unknown as {
        migrateSingleCopyContentPage: (
          rows: Array<{ id: number; contentHex?: string }>
        ) => Promise<number>
      }
      expect(
        await internalMigrate.migrateSingleCopyContentPage([{ id: 2, contentHex: lowerHex }])
      ).toBe(1)
      expect((await search.client.execute('SELECT content FROM files WHERE id = 2')).rows).toEqual([
        { content: null }
      ])
      expect(
        (
          await search.client.execute({
            sql: 'SELECT value FROM file_extensions WHERE file_id = 2 AND key = ?',
            args: [FILE_CONTENT_HASH_KEY]
          })
        ).rows
      ).toEqual([{ value: sha256Hex(lowerBody) }])
    }
  )

  it('tracks unmatched rows and refuses to freeze v1 when migratePage affects fewer rows than convertible', async () => {
    const primary = await openLibsqlHome('primary-unmatched')
    await primary.client.batch(
      [
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/u/one.txt', 'one.txt', 1, 1, 'file', 'body one'),
                       (2, '/u/two.txt', 'two.txt', 1, 1, 'file', 'body two')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid)
                VALUES ('file-provider', '/u/one.txt', 'kw', 1),
                       ('file-provider', '/u/two.txt', 'kw', 2)`,
          args: []
        }
      ],
      'write'
    )

    const dbUtils = createDbUtils(primary.db, primary.db)
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = []
    const bootPass = new FileProviderBootPassService({
      sourceId: 'file-provider',
      getDbUtils: () => dbUtils,
      isShuttingDown: () => false,
      isSearchSplitEnabled: () => false,
      isRuntimeReady: () => true,
      getRuntimeMutationDelegate: () => ({}) as never,
      getMaintenance: () => ({ signal: new AbortController().signal }) as never,
      getWatchPaths: () => [],
      countIndexedRows: async () => 2,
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
      logWarn: (message, _error, meta) => {
        warnings.push({ message, meta })
      }
    })

    const internal = bootPass as unknown as {
      loadSingleCopyContentPage: (
        afterId: number,
        limit: number
      ) => Promise<Array<{ id: number; contentHex?: string; hasFtsCopy: boolean }>>
      migrateSingleCopyContentPage: (
        rows: Array<{ id: number; contentHex?: string }>
      ) => Promise<number>
      singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService
    }

    const originalLoad = internal.loadSingleCopyContentPage.bind(bootPass)
    let mutated = false
    const setAppliedVersion = vi.fn(async () => undefined)
    const service = new FileProviderSingleCopyContentCleanupService({
      getAppliedVersion: async () => null,
      setAppliedVersion,
      isReady: () => true,
      loadPage: async (afterId, limit) => {
        const page = await originalLoad(afterId, limit)
        if (!mutated && page.length > 0) {
          mutated = true
          // Simulate a concurrent write replacing row 2 after snapshot read and before migratePage.
          await primary.client.execute(
            "UPDATE files SET content = 'concurrently updated body' WHERE id = 2"
          )
        }
        return page
      },
      migratePage: (rows) => internal.migrateSingleCopyContentPage(rows),
      waitForWriteCapacity: async () => undefined,
      yieldBetweenPages: async () => undefined,
      logInfo: () => undefined,
      logWarn: (message, _error, meta) => {
        warnings.push({ message, meta })
      }
    })

    const result = await service.run()
    expect(result).toEqual({
      status: 'completed',
      pages: 1,
      migrated: 1,
      skippedNoFts: 0,
      unmatched: 1,
      failed: 0
    })
    expect(setAppliedVersion).not.toHaveBeenCalled()
    expect(warnings.some((entry) => entry.meta?.unmatched === 1)).toBe(true)
    expect(
      (await primary.client.execute('SELECT id, content FROM files ORDER BY id ASC')).rows
    ).toEqual([
      { id: 1, content: null },
      { id: 2, content: 'concurrently updated body' }
    ])
  })

  it('defers single-copy cleanup and compaction while document-locators is pending, then completes and freezes v1 on orphan-safe retry', async () => {
    const home = await openLibsqlHome('locators-gate', { initFts: true })
    await home.client.batch(
      [
        {
          sql: `INSERT INTO config (key, value) VALUES
                  ('file_provider_keyword_schema_version', '999'),
                  ('file_provider_overlong_content_cleanup_version', '1'),
                  ('file_provider_legacy_extensions_cleanup_version', '1'),
                  ('file_provider_embedding_blob_version', '1')`,
          args: []
        },
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/legacy/indexed.txt', 'indexed.txt', 1, 1, 'file', 'legacy fts body'),
                       (2, '/legacy/orphan.txt', 'orphan.txt', 1, 1, 'file', 'orphan keeps content')`,
          args: []
        },
        // Legacy 2.4.14 shape: search_index holds the FTS row, but search_index_meta has fts_rowid = NULL
        // and document-locators has not reached cursor = -1 yet.
        {
          sql: `INSERT INTO search_index (item_id, provider, type, title, title_compact, keywords, tags, path, content)
                VALUES ('/legacy/indexed.txt', 'file-provider', 'file', 'indexed.txt', 'indexedtxt', '', '', '/legacy/indexed.txt', 'legacy fts body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid, updated_at)
                VALUES ('file-provider', '/legacy/indexed.txt', 'kw', NULL, 1)`,
          args: []
        }
      ],
      'write'
    )

    const dbUtils = createDbUtils(home.db, home.db)
    const compactReasons: string[] = []
    const compactSearchIndex = vi.fn(async (reason: string) => {
      compactReasons.push(reason)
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
      scheduleKeywordSchemaBackfill: () => void
      singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService
      singleCopyLocatorsRetryTimer: NodeJS.Timeout | null
    }

    // Direct check while document-locators is still pending: zero page scans, v1 not stamped.
    const pendingRun = await internal.singleCopyContentCleanupService.run()
    expect(pendingRun).toEqual({
      status: 'skipped',
      reason: 'locators-pending',
      pages: 0,
      migrated: 0,
      skippedNoFts: 0,
      unmatched: 0,
      failed: 0
    })

    // Boot chain sees locators-pending: defers compactSearchIndex instead of compacting prematurely.
    // Startup degrade window is 120s, so advance up to 150s in bounded 5s virtual steps.
    internal.scheduleKeywordSchemaBackfill()
    for (let step = 0; step < 30 && internal.singleCopyLocatorsRetryTimer === null; step += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(internal.singleCopyLocatorsRetryTimer).not.toBeNull()
    expect(compactReasons).toEqual([])
    expect(
      (await home.client.execute('SELECT id, content FROM files ORDER BY id ASC')).rows
    ).toEqual([
      { id: 1, content: 'legacy fts body' },
      { id: 2, content: 'orphan keeps content' }
    ])

    // IndexMaintenanceRunner finishes backfilling document-locators (cursor = -1).
    let backfilled = false
    for (let step = 0; step < 8 && !backfilled; step += 1) {
      backfilled = (await home.searchIndex!.backfillDocumentLocators(64)).done
    }
    expect(backfilled).toBe(true)

    // Bounded retry fires after 60s: indexed row migrates, orphan keeps content, v1 freezes, compaction runs once.
    for (let step = 0; step < 20 && compactReasons.length === 0; step += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(compactReasons).toEqual(['boot-check'])
    expect(
      (await home.client.execute('SELECT id, content FROM files ORDER BY id ASC')).rows
    ).toEqual([
      { id: 1, content: null },
      { id: 2, content: 'orphan keeps content' }
    ])
    expect(
      (
        await home.client.execute({
          sql: 'SELECT value FROM file_extensions WHERE file_id = 1 AND key = ?',
          args: [FILE_CONTENT_HASH_KEY]
        })
      ).rows
    ).toEqual([{ value: sha256Hex('legacy fts body') }])
    expect(
      (
        await home.client.execute(
          "SELECT value FROM config WHERE key = 'file_provider_single_copy_content_cleanup_version'"
        )
      ).rows
    ).toEqual([{ value: String(FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION) }])
    bootPass.cancel()
  })

  it('clears armed locators retry timer on cancel() and runs compaction once after retry exhaustion', async () => {
    const home = await openLibsqlHome('locators-cancel-and-exhaust', { initFts: true })
    await home.client.batch(
      [
        {
          sql: `INSERT INTO config (key, value) VALUES
                  ('file_provider_keyword_schema_version', '999'),
                  ('file_provider_overlong_content_cleanup_version', '1'),
                  ('file_provider_legacy_extensions_cleanup_version', '1'),
                  ('file_provider_embedding_blob_version', '1')`,
          args: []
        },
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/legacy/stuck.txt', 'stuck.txt', 1, 1, 'file', 'stuck legacy body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index (item_id, provider, type, title, title_compact, keywords, tags, path, content)
                VALUES ('/legacy/stuck.txt', 'file-provider', 'file', 'stuck.txt', 'stucktxt', '', '', '/legacy/stuck.txt', 'stuck legacy body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid, updated_at)
                VALUES ('file-provider', '/legacy/stuck.txt', 'kw', NULL, 1)`,
          args: []
        }
      ],
      'write'
    )

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'Date']
    })

    const dbUtils = createDbUtils(home.db, home.db)
    const makeBootPass = (compactSearchIndex: (reason: string) => Promise<void>) =>
      new FileProviderBootPassService({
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

    // 1. cancel() disarms the pending retry timer so compaction never fires after teardown.
    const cancelCompact = vi.fn(async () => undefined)
    const cancelPass = makeBootPass(cancelCompact)
    const cancelInternal = cancelPass as unknown as {
      scheduleKeywordSchemaBackfill: () => void
      singleCopyLocatorsRetryTimer: NodeJS.Timeout | null
    }
    cancelInternal.scheduleKeywordSchemaBackfill()
    for (
      let step = 0;
      step < 30 && cancelInternal.singleCopyLocatorsRetryTimer === null;
      step += 1
    ) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(cancelInternal.singleCopyLocatorsRetryTimer).not.toBeNull()
    cancelPass.cancel()
    expect(cancelInternal.singleCopyLocatorsRetryTimer).toBeNull()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(cancelCompact).not.toHaveBeenCalled()

    // 2. When document-locators never completes, bounded 5 retries exhaust and compact runs once.
    const exhaustCompact = vi.fn(async () => undefined)
    const exhaustPass = makeBootPass(exhaustCompact)
    const exhaustInternal = exhaustPass as unknown as {
      scheduleKeywordSchemaBackfill: () => void
      singleCopyLocatorsRetryTimer: NodeJS.Timeout | null
      singleCopyLocatorsRetries: number
    }
    exhaustInternal.scheduleKeywordSchemaBackfill()
    for (let step = 0; step < 90 && exhaustCompact.mock.calls.length === 0; step += 1) {
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(exhaustInternal.singleCopyLocatorsRetries).toBe(5)
    expect(exhaustInternal.singleCopyLocatorsRetryTimer).toBeNull()
    expect(exhaustCompact).toHaveBeenCalledTimes(1)
    expect(exhaustCompact).toHaveBeenCalledWith('boot-check')
    // Advancing further must not re-arm retries or double-compact.
    await vi.advanceTimersByTimeAsync(180_000)
    expect(exhaustCompact).toHaveBeenCalledTimes(1)
    exhaustPass.cancel()
  })

  it('waits for the rest of the boot maintenance chain before running deferred compaction when retry finishes early', async () => {
    const home = await openLibsqlHome('locators-retry-before-chain', { initFts: true })
    await home.client.batch(
      [
        {
          sql: `INSERT INTO config (key, value) VALUES
                  ('file_provider_keyword_schema_version', '999'),
                  ('file_provider_overlong_content_cleanup_version', '1'),
                  ('file_provider_legacy_extensions_cleanup_version', '1'),
                  ('file_provider_embedding_blob_version', '1')`,
          args: []
        },
        {
          sql: `INSERT INTO files (id, path, name, mtime, ctime, type, content)
                VALUES (1, '/legacy/slow-chain.txt', 'slow-chain.txt', 1, 1, 'file', 'slow chain body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index (item_id, provider, type, title, title_compact, keywords, tags, path, content)
                VALUES ('/legacy/slow-chain.txt', 'file-provider', 'file', 'slow-chain.txt', 'slowchaintxt', '', '', '/legacy/slow-chain.txt', 'slow chain body')`,
          args: []
        },
        {
          sql: `INSERT INTO search_index_meta (provider_id, item_id, keyword_hash, fts_rowid, updated_at)
                VALUES ('file-provider', '/legacy/slow-chain.txt', 'kw', NULL, 1)`,
          args: []
        }
      ],
      'write'
    )

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'Date']
    })

    let resolveStaleCleanup!: (summary: {
      orphanedRemoved: number
      staleModelRemoved: number
      requeuedFiles: number
    }) => void
    const staleCleanupPromise = new Promise<{
      orphanedRemoved: number
      staleModelRemoved: number
      requeuedFiles: number
    }>((resolve) => {
      resolveStaleCleanup = resolve
    })
    let staleCleanupStarted = false
    const compactSearchIndex = vi.fn(async () => undefined)
    const dbUtils = createDbUtils(home.db, home.db)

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
      getEmbeddingService: () => ({
        cleanupStaleEmbeddings: () => {
          staleCleanupStarted = true
          return staleCleanupPromise
        }
      }),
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
      scheduleKeywordSchemaBackfill: () => void
      singleCopyLocatorsRetryTimer: NodeJS.Timeout | null
    }

    internal.scheduleKeywordSchemaBackfill()
    for (
      let step = 0;
      step < 30 && (!staleCleanupStarted || internal.singleCopyLocatorsRetryTimer === null);
      step += 1
    ) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(staleCleanupStarted).toBe(true)
    expect(internal.singleCopyLocatorsRetryTimer).not.toBeNull()

    // Finish document-locators while runStaleEmbeddingCleanup is still in flight, then advance past the 60s retry.
    let backfilled = false
    for (let step = 0; step < 8 && !backfilled; step += 1) {
      backfilled = (await home.searchIndex!.backfillDocumentLocators(64)).done
    }
    expect(backfilled).toBe(true)

    for (let step = 0; step < 15 && internal.singleCopyLocatorsRetryTimer !== null; step += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    await vi.advanceTimersByTimeAsync(1_000)

    // Retry migrated the row and stamped v1, yet compaction MUST wait until stale embedding cleanup completes.
    expect((await home.client.execute('SELECT content FROM files WHERE id = 1')).rows).toEqual([
      { content: null }
    ])
    expect(compactSearchIndex).not.toHaveBeenCalled()

    // Now finish runStaleEmbeddingCleanup: compaction fires exactly once.
    resolveStaleCleanup({ orphanedRemoved: 0, staleModelRemoved: 0, requeuedFiles: 0 })
    for (let step = 0; step < 10 && compactSearchIndex.mock.calls.length === 0; step += 1) {
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(compactSearchIndex).toHaveBeenCalledTimes(1)
    expect(compactSearchIndex).toHaveBeenCalledWith('boot-check')
    bootPass.cancel()
  })

  it('treats transient DB errors in document-locators check as pending with warning while allowing missing-table schemas', async () => {
    const warnings: Array<{ message: string; error: unknown }> = []
    const makeBootPass = (readDbAll: () => Promise<unknown[]>) =>
      new FileProviderBootPassService({
        sourceId: 'file-provider',
        getDbUtils: () =>
          ({
            getFileIndexReadDb: () => ({ all: readDbAll })
          }) as never,
        isShuttingDown: () => false,
        isSearchSplitEnabled: () => false,
        isRuntimeReady: () => true,
        getRuntimeMutationDelegate: () => ({}) as never,
        getMaintenance: () => ({ signal: new AbortController().signal }) as never,
        getWatchPaths: () => [],
        countIndexedRows: async () => 0,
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
        logWarn: (message, error) => {
          warnings.push({ message, error })
        }
      })

    // 1. Minimal schema missing search_index_maintenance_progress (wrapped in Drizzle-style cause) -> 'ready', no warning.
    const missingProgressPass = makeBootPass(async () => {
      throw new Error('Failed query: SELECT cursor FROM search_index_maintenance_progress', {
        cause: new Error('SQLITE_ERROR: no such table: search_index_maintenance_progress')
      })
    })
    const getMissingProgressState = (
      missingProgressPass as unknown as {
        getSingleCopyDocumentLocatorsState: () => Promise<string>
      }
    ).getSingleCopyDocumentLocatorsState.bind(missingProgressPass)
    expect(await getMissingProgressState()).toBe('ready')
    expect(warnings).toHaveLength(0)

    // 2. Minimal schema missing search_index on the second probe -> 'ready', no warning.
    let probeCall = 0
    const missingFtsPass = makeBootPass(async () => {
      probeCall += 1
      if (probeCall === 1) return []
      throw new Error('SQLITE_ERROR: no such table: search_index')
    })
    const getMissingFtsState = (
      missingFtsPass as unknown as {
        getSingleCopyDocumentLocatorsState: () => Promise<string>
      }
    ).getSingleCopyDocumentLocatorsState.bind(missingFtsPass)
    expect(await getMissingFtsState()).toBe('ready')
    expect(warnings).toHaveLength(0)

    // 3. Transient SQLITE_BUSY on query 1 -> logs warning and returns 'pending'.
    const busyQuery1Pass = makeBootPass(async () => {
      throw new Error('Failed query: SELECT cursor FROM search_index_maintenance_progress', {
        cause: new Error('SQLITE_BUSY: database is locked')
      })
    })
    const getBusyQuery1State = (
      busyQuery1Pass as unknown as {
        getSingleCopyDocumentLocatorsState: () => Promise<string>
      }
    ).getSingleCopyDocumentLocatorsState.bind(busyQuery1Pass)
    expect(await getBusyQuery1State()).toBe('pending')
    expect(warnings).toHaveLength(1)

    // 4. Transient SQLITE_BUSY on query 2 -> logs warning and returns 'pending'.
    let busyProbeCall = 0
    const busyQuery2Pass = makeBootPass(async () => {
      busyProbeCall += 1
      if (busyProbeCall === 1) return []
      throw new Error('SQLITE_BUSY: database is locked')
    })
    const getBusyQuery2State = (
      busyQuery2Pass as unknown as {
        getSingleCopyDocumentLocatorsState: () => Promise<string>
      }
    ).getSingleCopyDocumentLocatorsState.bind(busyQuery2Pass)
    expect(await getBusyQuery2State()).toBe('pending')
    expect(warnings).toHaveLength(2)
  })
})
