import type { Client } from '@libsql/client'
import type { FileIndexStats } from '@talex-touch/utils/transport/events/types'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type { SQL } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { eq, sql } from 'drizzle-orm'
import {
  SEARCH_KEYWORD_SCHEMA_VERSION,
  foldSearchText,
  hasHanCharacter,
  isSearchKeywordValid,
  normalizeSearchText,
  quoteFtsToken
} from '@talex-touch/utils/search'
import { dbWriteScheduler } from '../../../db/db-write-scheduler'
import { scheduleDbWrite } from '../../../db/db-write'
import * as schema from '../../../db/schema'
import { withSqliteRetry } from '../../../db/sqlite-retry'
import { createLogger } from '../../../utils/logger'
import { AdaptiveBatchScheduler } from './adaptive-batch-scheduler'
import {
  SearchIndexDocumentStore,
  buildSearchIndexDocumentHash,
  type SearchIndexDocument,
  type SearchIndexDocumentState,
  type SearchIndexWriteTx
} from './search-index-document-store'
import {
  deleteKeywordPostings,
  deleteProviderKeywordPostings,
  isKeywordPostingsRetiredProvider,
  keywordRowsSource,
  writeKeywordPostings
} from './search-index-keyword-postings'
import {
  SqliteFileIndexPersistenceRepository,
  type UpsertFileRecord
} from './file-index-persistence-repository'
import {
  readFileSubtreeBound,
  readFileSubtreePage,
  type FileSubtreeBound,
  type FileSubtreePageRow
} from './file-subtree-reads'
import {
  IndexMaintenanceDeferredError,
  indexMaintenanceContext,
  type IndexMaintenanceNotification,
  type IndexMaintenanceSlice
} from './index-maintenance-context'

const WORD_SPLIT_REGEX = /[\s\-_]+/g
const PATH_SPLIT_REGEX = /[\\/]+/
const NGRAM_PREFIX = 'ng:'
const NGRAM_MIN_WORD_LENGTH = 3
const NGRAM_SOURCE_MIN_PRIORITY = 1.1
const NGRAM_MAX_SOURCE_KEYWORDS = 96
const NGRAM_MAX_ENTRIES_PER_ITEM = 256
const ZERO_RESULT_DIAGNOSTIC_THROTTLE_MS = 30_000
const SUBSEQUENCE_SCAN_LIMIT_DEFAULT = 2000
const SUBSEQUENCE_SCAN_LIMIT_MAX = 2000
const SUBSEQUENCE_LIKE_ESCAPE_CHAR = '\\'
const SQLITE_LIKE_WILDCARD_REGEX = /[%_\\]/g
const searchIndexLog = createLogger('SearchIndex')

export interface SearchIndexRuntimeLogger {
  logSearchPhase: (phase: string, detail?: string) => void
  indexSearchStart: (providerId: string, query: string, limit: number) => void
  indexSearchEmpty: () => void
  indexSearchExecuting: () => void
  indexSearchComplete: (resultCount: number, durationMs: number) => void
}

export const noopSearchIndexRuntimeLogger: SearchIndexRuntimeLogger = {
  logSearchPhase: () => {},
  indexSearchStart: () => {},
  indexSearchEmpty: () => {},
  indexSearchExecuting: () => {},
  indexSearchComplete: () => {}
}

/**
 * Generate character n-grams for a word.
 * Used for fuzzy recall: query n-grams are matched against indexed n-grams
 * to find candidate items, which are then filtered by edit distance.
 */
function generateNgrams(word: string, n = 2): string[] {
  if (word.length < n) return []
  const ngrams: string[] = []
  for (let i = 0; i <= word.length - n; i++) {
    ngrams.push(NGRAM_PREFIX + word.substring(i, i + n))
  }
  return ngrams
}

function selectNgramSeeds(ngrams: readonly string[], maxSeeds = 8): string[] {
  const unique = [...new Set(ngrams)]
  if (unique.length <= maxSeeds) return unique
  return unique
    .map((keyword, index) => {
      const gram = keyword.slice(NGRAM_PREFIX.length)
      const numeric = /\d/u.test(gram) ? 4 : 0
      const separator = /[^\p{L}\p{N}]/u.test(gram) ? 2 : 0
      const edgeDistance = Math.min(index, unique.length - index - 1)
      return { keyword, index, score: numeric + separator - edgeDistance / unique.length }
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, maxSeeds)
    .map((entry) => entry.keyword)
}

export interface SearchIndexKeyword {
  value: string
  priority?: number
}

export interface SearchIndexItem {
  itemId: string
  providerId: string
  type: string
  name: string
  displayName?: string | null
  description?: string | null
  path?: string | null
  extension?: string | null
  aliases?: SearchIndexKeyword[]
  keywords?: SearchIndexKeyword[]
  tags?: string[]
  content?: string | null
  /**
   * `false` keeps the description and path out of the keyword rows; the FTS `path` column still
   * matches them. Files set it: there the description is the path, and the rows for ancestor
   * directories and path fragments were 29% of all file keyword rows (2026-10-20), while flooding
   * the unordered 200-row keyword lookup with whole folders.
   */
  indexPathKeywords?: boolean
}

export interface SearchIndexProviderReplacementSummary {
  removedItems: number
  indexedItems: number
}

export interface LoadedFileCandidateRow {
  file: typeof schema.files.$inferSelect
  extensionKey: string | null
  extensionValue: string | null
}

interface RawLoadedFileRow {
  id: number
  path: string
  name: string
  displayName: string | null
  extension: string | null
  size: number | null
  mtime: number | string
  ctime: number | string
  lastIndexedAt: number | string
  isDir: number | boolean
  type: string
  content: string | null
  embeddingStatus: string
}

/** A `files` row as deferred enrichment recovery hands it to the indexing scheduler. */
export type FileEnrichmentPageRow = Pick<
  typeof schema.files.$inferSelect,
  'id' | 'path' | 'name' | 'displayName' | 'extension' | 'size' | 'mtime' | 'ctime'
>

/**
 * A `files` timestamp from a raw read. `mtime`, `ctime` and `last_indexed_at` are drizzle
 * `mode: 'timestamp'` columns, stored as whole seconds; drizzle's own select multiplies them out,
 * so a raw read has to as well. Candidate hydration read them as milliseconds from 2026-10-13 to
 * 2026-10-22: every row it loaded was dated January 1970, scored 0 for recency, and found the icon
 * and thumbnail metadata written from the real dates stale.
 */
function fileTimestampFromSeconds(value: number | string | null | undefined): Date {
  return new Date(Number(value || 0) * 1000)
}

interface PreparedIndexDocument extends SearchIndexDocument {
  keywordEntries: SearchIndexKeyword[]
}

interface StagedIndexDocumentRow {
  sequence: number
  document: string
}

interface ProviderReplacementOutcomeRow {
  removedItems: number
  indexedItems: number
}

type SearchIndexLogAction = 'index' | 'remove' | 'removeByProvider'

interface SearchIndexLogBucket {
  count: number
  items: number
  totalDurationMs: number
  maxDurationMs: number
  windowStartedAt: number
  flushTimer: ReturnType<typeof setTimeout> | null
}

interface SearchIndexColumnInfo {
  name: string
}

export type SearchIndexInitializationMode = 'writer' | 'reader'

export interface SearchIndexReadinessGate {
  waitUntilReady(): Promise<void>
}

export interface SearchIndexReadExecutor {
  all<T>(query: SQL, signal?: AbortSignal): Promise<T[]>
}

export interface SearchIndexServiceOptions {
  /** Bypass the main-thread write scheduler on the dedicated writer thread. */
  directMode?: boolean
  logger?: SearchIndexRuntimeLogger
  initializationMode?: SearchIndexInitializationMode
  readiness?: SearchIndexReadinessGate
  readExecutor?: SearchIndexReadExecutor
  /** Evaluated when a scheduled maintenance slice actually starts, never while holding a slot. */
  canRunMaintenance?: () => boolean
  /** Reconnect callback invoked on SQLITE_BUSY in directMode (reapplies per-connection PRAGMAs). */
  onBusyReconnect?: () => void | Promise<void>
}

export class SearchIndexService {
  private initialized = false
  private initializationPromise: Promise<void> | null = null
  private pinyinModule: typeof import('pinyin-pro') | null = null
  private pinyinPromise: Promise<typeof import('pinyin-pro')> | null = null
  private readonly directMode: boolean
  private readonly runtimeLogger: SearchIndexRuntimeLogger
  private readonly initializationMode: SearchIndexInitializationMode
  private readonly readiness?: SearchIndexReadinessGate
  private readonly readExecutor?: SearchIndexReadExecutor
  private readonly documentStore: SearchIndexDocumentStore
  private readonly canRunMaintenance?: () => boolean
  private readonly onBusyReconnect?: () => void | Promise<void>
  private filePersistenceRepository: SqliteFileIndexPersistenceRepository | null = null
  private readonly zeroResultDiagnosticAt = new Map<string, number>()
  /**
   * Provider coverage is stable while this service owns the single writer: every indexed
   * document has a matching primary-keyed meta row. A false value preserves the legacy
   * delete-before-insert path for profiles whose FTS rows predate search_index_meta.
   */
  private readonly providerMetaCoverageComplete = new Map<string, boolean>()
  private readonly logWindowMs = 12_000
  private readonly slowLogThresholdMs = 1_500
  private readonly indexLogBucket = this.createLogBucket()
  private readonly removeLogBucket = this.createLogBucket()
  private readonly removeByProviderLogBucket = this.createLogBucket()

  /** AIMD adaptive batch scheduler for indexItems — persists across calls. */
  private readonly indexBatchScheduler = new AdaptiveBatchScheduler({
    initialSize: 3,
    maxSize: 20,
    targetMs: 300,
    minSize: 2,
    ssthresh: 12
  })

  /** True if the FTS5 table was dropped and recreated during initialization (schema migration). */
  public didMigrate = false

  constructor(
    private readonly db: LibSQLDatabase<typeof schema>,
    options?: SearchIndexServiceOptions
  ) {
    this.directMode = options?.directMode ?? false
    this.runtimeLogger = options?.logger ?? noopSearchIndexRuntimeLogger
    this.initializationMode = options?.initializationMode ?? 'writer'
    this.onBusyReconnect = options?.onBusyReconnect
    this.readiness = options?.readiness
    this.readExecutor = options?.readExecutor
    this.documentStore = new SearchIndexDocumentStore(db)
    this.canRunMaintenance = options?.canRunMaintenance
  }

  async warmup(): Promise<void> {
    if (this.initializationMode === 'reader') {
      await this.ensureInitialized()
      return
    }
    await this.scheduleWrite('search-index.warmup', () => this.ensureInitialized())
  }

  async waitUntilReadable(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    await this.readAll(sql`SELECT item_id FROM search_index LIMIT 1`, signal)
  }

  private async readAll<T>(query: SQL, signal?: AbortSignal): Promise<T[]> {
    signal?.throwIfAborted()
    const rows = this.readExecutor
      ? await this.readExecutor.all<T>(query, signal)
      : await this.db.all<T>(query)
    signal?.throwIfAborted()
    return rows
  }

  async repair(): Promise<void> {
    if (this.initializationMode !== 'writer') {
      throw new Error('SEARCH_INDEX_REPAIR_REQUIRES_WRITER')
    }
    await this.scheduleWrite('search-index.repair', async () => {
      await this.repairSearchIndexFtsTables()
      this.providerMetaCoverageComplete.clear()
      this.didMigrate = true
      this.initialized = false
      this.initializationPromise = null
      await this.ensureInitialized()
    })
  }

  /**
   * Schedule a write operation. In directMode (worker thread — no scheduler,
   * off the main thread) retry locally with withSqliteRetry; otherwise go
   * through the shared write queue, whose scheduler owns SQLITE_BUSY retry.
   */
  private async scheduleWrite<T>(label: string, operation: () => Promise<T>): Promise<T> {
    if (this.directMode) {
      const client = (this.db as LibSQLDatabase<typeof schema> & { $client?: Client }).$client
      return withSqliteRetry(operation, {
        label,
        onBusy: this.onBusyReconnect ?? (client ? () => client.reconnect() : undefined)
      })
    }
    return scheduleDbWrite(label, operation)
  }

  private createLogBucket(): SearchIndexLogBucket {
    return {
      count: 0,
      items: 0,
      totalDurationMs: 0,
      maxDurationMs: 0,
      windowStartedAt: Date.now(),
      flushTimer: null
    }
  }

  private getLogBucket(action: SearchIndexLogAction): SearchIndexLogBucket {
    switch (action) {
      case 'index':
        return this.indexLogBucket
      case 'remove':
        return this.removeLogBucket
      case 'removeByProvider':
        return this.removeByProviderLogBucket
    }
  }

  private getLogLabel(action: SearchIndexLogAction): string {
    switch (action) {
      case 'index':
        return 'Indexed'
      case 'remove':
        return 'Removed'
      case 'removeByProvider':
        return 'removeByProvider'
    }
  }

  private flushLogBucket(action: SearchIndexLogAction): void {
    const bucket = this.getLogBucket(action)
    if (bucket.count === 0) {
      return
    }
    if (bucket.flushTimer) {
      clearTimeout(bucket.flushTimer)
      bucket.flushTimer = null
    }
    const windowMs = Math.max(1, Date.now() - bucket.windowStartedAt)
    const avgMs = bucket.totalDurationMs / Math.max(1, bucket.count)
    const avgItems = bucket.items / Math.max(1, bucket.count)
    searchIndexLog.debug(`${this.getLogLabel(action)} summary`, {
      meta: {
        action: this.getLogLabel(action),
        calls: bucket.count,
        items: bucket.items,
        avgItems: Number(avgItems.toFixed(1)),
        avgMs: Math.round(avgMs),
        maxMs: Math.round(bucket.maxDurationMs),
        windowMs
      }
    })
    bucket.count = 0
    bucket.items = 0
    bucket.totalDurationMs = 0
    bucket.maxDurationMs = 0
    bucket.windowStartedAt = Date.now()
  }

  private scheduleLogFlush(action: SearchIndexLogAction): void {
    const bucket = this.getLogBucket(action)
    if (bucket.flushTimer) {
      return
    }
    const elapsed = Date.now() - bucket.windowStartedAt
    const delay = Math.max(0, this.logWindowMs - elapsed)
    bucket.flushTimer = setTimeout(() => {
      bucket.flushTimer = null
      this.flushLogBucket(action)
    }, delay)
    if (typeof bucket.flushTimer.unref === 'function') {
      bucket.flushTimer.unref()
    }
  }

  private recordOperationLog(
    action: SearchIndexLogAction,
    items: number,
    durationMs: number,
    extra?: string
  ): void {
    const bucket = this.getLogBucket(action)
    const now = Date.now()
    if (bucket.count === 0) {
      bucket.windowStartedAt = now
    }
    bucket.count += 1
    bucket.items += items
    bucket.totalDurationMs += durationMs
    bucket.maxDurationMs = Math.max(bucket.maxDurationMs, durationMs)

    if (durationMs >= this.slowLogThresholdMs) {
      searchIndexLog.debug(`${this.getLogLabel(action)} slow batch`, {
        meta: {
          action: this.getLogLabel(action),
          items,
          durationMs: Math.round(durationMs),
          extra
        }
      })
    }

    if (now - bucket.windowStartedAt >= this.logWindowMs) {
      this.flushLogBucket(action)
      return
    }
    this.scheduleLogFlush(action)
  }

  async indexItems(items: SearchIndexItem[]): Promise<void> {
    if (items.length === 0) return
    const start = performance.now()

    await this.scheduleWrite('search-index.ensure', () => this.ensureInitialized())

    const preparedDocs = await this.prepareDocuments(items)
    const metaCoverageByProvider = await this.scheduleWrite('search-index.metaCoverage', () =>
      this.resolveProviderMetaCoverage(preparedDocs)
    )

    // Adaptive batching: use AIMD scheduler to find the optimal batch size
    // that keeps each transaction close to the target duration (~500ms).
    let i = 0
    while (i < preparedDocs.length) {
      const batchSize = this.indexBatchScheduler.currentSize
      const batch = preparedDocs.slice(i, i + batchSize)
      i += batch.length

      if (!this.directMode) {
        await dbWriteScheduler.waitForCapacity(6)
      }
      const batchStart = performance.now()
      await this.scheduleWrite('search-index.indexBatch', () =>
        this.db.transaction(
          async (tx) => {
            const states = await this.documentStore.loadDocuments(tx, batch, metaCoverageByProvider)
            for (const doc of batch) {
              await this.applyDocument(tx, doc, states.get(doc.providerId)!.get(doc.itemId)!)
            }
          },
          { behavior: 'immediate' }
        )
      )
      const elapsed = performance.now() - batchStart
      this.indexBatchScheduler.recordDuration(elapsed)

      // Pacing delay: sleep proportional to batch duration to prevent
      // cascading event loop stalls from rapid FTS5 transactions.
      if (!this.directMode) {
        const pacingMs = Math.max(80, Math.round(elapsed * 0.75))
        await new Promise<void>((resolve) => setTimeout(resolve, pacingMs))
      } else {
        // In directMode (worker thread): yield briefly between batches to
        // release the SQLite write lock.  This allows main-thread services
        // (UsageSummaryService, etc.) to acquire the lock between worker
        // transactions, preventing SQLITE_BUSY (code 5) errors.
        const yieldMs = Math.max(20, Math.round(elapsed * 0.1))
        await new Promise<void>((resolve) => setTimeout(resolve, yieldMs))
      }
    }

    this.recordOperationLog('index', items.length, performance.now() - start)
  }

  async applyProviderItems(
    providerId: string,
    items: SearchIndexItem[],
    legacyItemIds: readonly string[] = []
  ): Promise<SearchIndexProviderReplacementSummary> {
    const maintenance = indexMaintenanceContext.getStore() === true
    const { documents: preparedDocs, retiredItemIds } = await this.prepareProviderDocuments(
      providerId,
      items,
      legacyItemIds
    )
    const start = performance.now()
    await this.scheduleWrite('search-index.ensure', () => this.ensureInitialized())
    const removedItems = await this.scheduleWrite('search-index.applyProviderItems', async () => {
      if (maintenance && this.canRunMaintenance?.() === false)
        throw new IndexMaintenanceDeferredError()
      const metaCoverageComplete = await this.hasCompleteProviderMetaCoverage(providerId)
      return await this.db.transaction(
        async (tx) => {
          const summary = await this.applyPreparedProviderItems(
            tx,
            providerId,
            preparedDocs,
            retiredItemIds,
            metaCoverageComplete
          )
          return summary.removedItems
        },
        { behavior: 'immediate' }
      )
    })
    this.recordOperationLog(
      'index',
      preparedDocs.length,
      performance.now() - start,
      `provider=${providerId} retired=${String(removedItems)}`
    )
    return { removedItems, indexedItems: preparedDocs.length }
  }

  async persistAndApplyProviderItems(
    records: UpsertFileRecord[],
    providerId: string,
    items: SearchIndexItem[],
    legacyItemIds: readonly string[] = []
  ): Promise<
    SearchIndexProviderReplacementSummary & {
      persistedCount: number
      persistDurationMs: number
      applyDurationMs: number
    }
  > {
    const maintenance = indexMaintenanceContext.getStore() === true
    const { documents, retiredItemIds } = await this.prepareProviderDocuments(
      providerId,
      items,
      legacyItemIds
    )
    await this.scheduleWrite('search-index.ensure', () => this.ensureInitialized())
    return await this.scheduleWrite('search-index.persist-and-apply', async () => {
      if (maintenance && this.canRunMaintenance?.() === false)
        throw new IndexMaintenanceDeferredError()
      const coverage = await this.hasCompleteProviderMetaCoverage(providerId)
      return await this.db.transaction(
        async (tx) => {
          const persistStarted = performance.now()
          const repository = (this.filePersistenceRepository ??=
            new SqliteFileIndexPersistenceRepository(this.db))
          const persisted = await repository.upsertFilesInTransaction(tx, records)
          const persistDurationMs = performance.now() - persistStarted
          const applyStarted = performance.now()
          const summary = await this.applyPreparedProviderItems(
            tx,
            providerId,
            documents,
            retiredItemIds,
            coverage
          )
          return {
            ...summary,
            persistedCount: persisted.length,
            persistDurationMs,
            applyDurationMs: performance.now() - applyStarted
          }
        },
        { behavior: 'immediate' }
      )
    })
  }

  private async prepareProviderDocuments(
    providerId: string,
    items: SearchIndexItem[],
    legacyItemIds: readonly string[]
  ): Promise<{ documents: PreparedIndexDocument[]; retiredItemIds: string[] }> {
    if (items.some((item) => item.providerId !== providerId))
      throw new Error(`SEARCH_INDEX_PROVIDER_MISMATCH:${providerId}`)
    const current = new Set(items.map((item) => item.itemId))
    const retiredItemIds = [...new Set(legacyItemIds)].filter(
      (id) => id.length > 0 && !current.has(id)
    )
    return { documents: await this.prepareDocuments(items), retiredItemIds }
  }

  private async applyPreparedProviderItems(
    tx: SearchIndexWriteTx,
    providerId: string,
    documents: PreparedIndexDocument[],
    retiredItemIds: readonly string[],
    coverage: boolean
  ): Promise<SearchIndexProviderReplacementSummary> {
    const removedItems = await this.documentStore.remove(tx, providerId, retiredItemIds, coverage)
    const states = await this.documentStore.loadDocuments(
      tx,
      documents,
      new Map([[providerId, coverage]])
    )
    for (const document of documents) {
      await this.applyDocument(tx, document, states.get(providerId)!.get(document.itemId)!)
    }
    return { removedItems, indexedItems: documents.length }
  }

  async beginProviderReplacement(providerId: string, replacementId: string): Promise<void> {
    if (replacementId.length === 0) {
      throw new Error(`SEARCH_INDEX_REPLACEMENT_ID_REQUIRED:${providerId}`)
    }
    await this.scheduleWrite('search-index.beginProviderReplacement', async () => {
      await this.ensureInitialized()
      await this.db.run(sql`
        DELETE FROM search_index_replacement_outcome
        WHERE provider_id = ${providerId} AND replacement_id <> ${replacementId}
      `)
      const outcome = await this.db.all<ProviderReplacementOutcomeRow>(sql`
        SELECT removed_items AS removedItems, indexed_items AS indexedItems
        FROM search_index_replacement_outcome
        WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
        LIMIT 1
      `)
      if (outcome.length > 0) return
      await this.db.run(
        sql`DELETE FROM search_index_replacement_stage WHERE provider_id = ${providerId}`
      )
    })
  }

  async stageProviderReplacementItems(
    providerId: string,
    replacementId: string,
    items: SearchIndexItem[]
  ): Promise<number> {
    if (items.length === 0) return 0
    if (items.some((item) => item.providerId !== providerId)) {
      throw new Error(`SEARCH_INDEX_PROVIDER_MISMATCH:${providerId}`)
    }
    const preparedDocs = await this.prepareDocuments(items)
    return await this.scheduleWrite('search-index.stageProviderReplacement', () =>
      this.db.transaction(
        async (tx) => {
          const outcome = await tx.all<ProviderReplacementOutcomeRow>(sql`
            SELECT removed_items AS removedItems, indexed_items AS indexedItems
            FROM search_index_replacement_outcome
            WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
            LIMIT 1
          `)
          if (outcome.length > 0) return 0
          for (const doc of preparedDocs) {
            await tx.run(sql`
              INSERT INTO search_index_replacement_stage (replacement_id, provider_id, document)
              VALUES (${replacementId}, ${providerId}, ${JSON.stringify(doc)})
            `)
          }
          return preparedDocs.length
        },
        { behavior: 'immediate' }
      )
    )
  }

  async commitProviderReplacement(
    providerId: string,
    replacementId: string
  ): Promise<SearchIndexProviderReplacementSummary> {
    const start = performance.now()
    const summary = await this.scheduleWrite('search-index.commitProviderReplacement', () =>
      this.db.transaction(
        async (tx) => {
          const existing = await tx.all<ProviderReplacementOutcomeRow>(sql`
            SELECT removed_items AS removedItems, indexed_items AS indexedItems
            FROM search_index_replacement_outcome
            WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
            LIMIT 1
          `)
          if (existing.length > 0) return existing[0]

          const current = await tx.all<{ removedItems: number }>(sql`
            SELECT COUNT(*) AS removedItems
            FROM search_index
            WHERE provider = ${providerId}
          `)
          const removedItems = Number(current[0]?.removedItems ?? 0)
          await tx.run(sql`DELETE FROM search_index WHERE provider = ${providerId}`)
          await tx
            .delete(schema.keywordMappings)
            .where(eq(schema.keywordMappings.providerId, providerId))
          await deleteProviderKeywordPostings(tx, providerId)
          await tx
            .delete(schema.searchIndexMeta)
            .where(eq(schema.searchIndexMeta.providerId, providerId))
          let lastSequence = 0
          let indexedItems = 0
          while (true) {
            const rows = await tx.all<StagedIndexDocumentRow>(sql`
              SELECT sequence, document
              FROM search_index_replacement_stage
              WHERE replacement_id = ${replacementId}
                AND provider_id = ${providerId}
                AND sequence > ${lastSequence}
              ORDER BY sequence
              LIMIT 50
            `)
            if (rows.length === 0) break
            const documents = rows.map((row) => {
              const doc = JSON.parse(row.document) as PreparedIndexDocument
              if (doc.providerId !== providerId) {
                throw new Error(`SEARCH_INDEX_STAGED_PROVIDER_MISMATCH:${providerId}`)
              }
              if (typeof doc.documentHash !== 'string')
                doc.documentHash = buildSearchIndexDocumentHash(doc)
              return doc
            })
            const states = await this.documentStore.loadDocuments(
              tx,
              documents,
              new Map([[providerId, true]])
            )
            for (const doc of documents) {
              await this.applyDocument(tx, doc, states.get(providerId)!.get(doc.itemId)!)
            }
            indexedItems += documents.length
            lastSequence = rows[rows.length - 1].sequence
          }
          await tx.run(sql`
            DELETE FROM search_index_replacement_stage
            WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
          `)
          await tx.run(sql`
            INSERT INTO search_index_replacement_outcome (
              replacement_id, provider_id, removed_items, indexed_items
            ) VALUES (${replacementId}, ${providerId}, ${removedItems}, ${indexedItems})
          `)
          return { removedItems, indexedItems }
        },
        { behavior: 'immediate' }
      )
    )
    this.providerMetaCoverageComplete.set(providerId, true)
    this.recordOperationLog(
      'index',
      summary.indexedItems,
      performance.now() - start,
      `staged-replace provider=${providerId} removed=${String(summary.removedItems)}`
    )
    return summary
  }

  async getProviderReplacementOutcome(
    providerId: string,
    replacementId: string
  ): Promise<SearchIndexProviderReplacementSummary | null> {
    return await this.scheduleWrite('search-index.getProviderReplacementOutcome', async () => {
      await this.ensureInitialized()
      const outcomes = await this.db.all<ProviderReplacementOutcomeRow>(sql`
        SELECT removed_items AS removedItems, indexed_items AS indexedItems
        FROM search_index_replacement_outcome
        WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
        LIMIT 1
      `)
      return outcomes[0] ?? null
    })
  }

  async abortProviderReplacement(providerId: string, replacementId: string): Promise<void> {
    await this.scheduleWrite('search-index.abortProviderReplacement', async () => {
      await this.db.run(sql`
        DELETE FROM search_index_replacement_stage
        WHERE replacement_id = ${replacementId} AND provider_id = ${providerId}
      `)
    })
  }

  async removeProviderItems(providerId: string, itemIds: string[]): Promise<number> {
    if (itemIds.length === 0) return 0
    const start = performance.now()
    let removedItems = 0

    const BATCH_SIZE = 10
    for (let i = 0; i < itemIds.length; i += BATCH_SIZE) {
      const batch = itemIds.slice(i, i + BATCH_SIZE)
      const removedInBatch = await this.scheduleWrite(
        'search-index.removeProviderBatch',
        async () => {
          await this.ensureInitialized()
          return await this.db.transaction(
            async (tx) => await this.removeProviderItemsInTransaction(tx, providerId, batch),
            { behavior: 'immediate' }
          )
        }
      )
      removedItems += removedInBatch
    }
    this.recordOperationLog(
      'remove',
      removedItems,
      performance.now() - start,
      `provider=${providerId}`
    )
    return removedItems
  }

  /** The caller owns the transaction, so file rows and derived documents can commit together. */
  async removeProviderItemsInTransaction(
    tx: SearchIndexWriteTx,
    providerId: string,
    itemIds: readonly string[]
  ): Promise<number> {
    return await this.documentStore.remove(tx, providerId, itemIds, false)
  }

  async backfillDocumentLocators(limit = 64): Promise<{ processed: number; done: boolean }> {
    return await this.scheduleWrite('search-index.document-locators', async () => {
      if (this.canRunMaintenance?.() === false) return { processed: 0, done: false }
      await this.ensureInitialized()
      const result = await this.documentStore.backfill(limit)
      if (result.done) this.providerMetaCoverageComplete.clear()
      return result
    })
  }

  async cleanupOrphanKeywords(sourceId: string, limit = 64): Promise<number> {
    return await this.scheduleWrite('search-index.orphan-keywords', async () => {
      if (this.canRunMaintenance?.() === false) return 0
      await this.ensureInitialized()
      if (isKeywordPostingsRetiredProvider(sourceId)) {
        return (await this.documentStore.cleanupRetiredProviderPostings(sourceId, limit)).removed
      }
      return (await this.documentStore.cleanupOrphanKeywords(sourceId, limit)).removed
    })
  }

  async runIndexMaintenanceSlice(sourceId: string, limit = 64): Promise<IndexMaintenanceSlice> {
    return await this.scheduleWrite('search-index.maintenance-slice', async () => {
      if (this.canRunMaintenance?.() === false) {
        return { processed: 0, done: false, deferred: true, notifications: [] }
      }
      await this.ensureInitialized()
      const pending = await this.documentStore.pendingMaintenanceNotifications()
      if (pending.length > 0)
        return { processed: 0, done: false, deferred: false, notifications: pending }
      if (isKeywordPostingsRetiredProvider(sourceId)) {
        const retired = await this.documentStore.cleanupRetiredProviderPostings(sourceId, limit)
        if (!retired.done || retired.processed > 0) {
          return {
            processed: retired.processed,
            done: false,
            deferred: false,
            notifications: await this.documentStore.pendingMaintenanceNotifications()
          }
        }
      }
      const mapping = await this.documentStore.backfill(limit)
      if (mapping.done) this.providerMetaCoverageComplete.clear()
      if (!mapping.done || mapping.processed > 0) {
        return {
          processed: mapping.processed,
          done: false,
          deferred: false,
          notifications: await this.documentStore.pendingMaintenanceNotifications()
        }
      }
      const legacy = await this.documentStore.migrateLegacyKeywords(limit)
      if (!legacy.done) {
        return {
          processed: legacy.processed,
          done: false,
          deferred: false,
          notifications: await this.documentStore.pendingMaintenanceNotifications()
        }
      }
      const keywords = await this.documentStore.cleanupOrphanKeywords(sourceId, limit)
      return {
        processed: keywords.processed,
        done: keywords.done,
        deferred: false,
        notifications: await this.documentStore.pendingMaintenanceNotifications()
      }
    })
  }

  async acknowledgeIndexMaintenanceCommit(
    notification: IndexMaintenanceNotification
  ): Promise<void> {
    await this.scheduleWrite('search-index.maintenance-ack', async () => {
      await this.ensureInitialized()
      await this.documentStore.acknowledgeMaintenanceNotification(notification)
    })
  }

  /**
   * Returns the number of rows in the FTS5 index for a given provider.
   * Useful for detecting an empty index after a failed migration.
   */
  async countByProvider(providerId: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const rows = await this.readAll<{ cnt: number }>(
      sql`SELECT count(*) as cnt FROM search_index WHERE provider = ${providerId}`,
      signal
    )
    signal?.throwIfAborted()
    return rows[0]?.cnt ?? 0
  }

  /**
   * The same row count as {@link countByProvider}, answered from `search_index_meta`.
   *
   * `provider` is an UNINDEXED FTS5 column, so `countByProvider` walks the entire content table:
   * 250–340ms on a large file index, on the single read worker that every CoreBox query and
   * commit-visibility barrier also waits for. The meta table holds one row per indexed document
   * under a `(provider_id, item_id)` primary key, which turns the count into a short index range.
   *
   * Every write path keeps the two in step (`applyDocument`, removals, replacement commits), but
   * meta rows can outlive FTS rows when the FTS table itself is wiped or rebuilt, and rows written
   * before meta existed have none. The FTS decides wherever meta cannot be trusted:
   * - an empty FTS table makes every meta row an orphan, so the answer is 0;
   * - a provider with no meta rows gets the exact FTS count, until the locator backfill has given
   *   every FTS row a meta row (`document-locators` done, the same mark the writer trusts). From
   *   then on no meta rows means no documents, and the exact count would only walk the whole
   *   content table to say 0: 31s cold on a 7.6GB index, ten times the fast lane's deadline.
   */
  async countByProviderViaMeta(providerId: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const rows = await this.readAll<{
      metaRows: number
      ftsHasRows: number
      locatorsComplete: number
    }>(
      sql`SELECT
            (SELECT count(*) FROM search_index_meta WHERE provider_id = ${providerId}) AS metaRows,
            EXISTS (SELECT 1 FROM search_index LIMIT 1) AS ftsHasRows,
            EXISTS (SELECT 1 FROM search_index_maintenance_progress
                     WHERE task = 'document-locators' AND cursor = -1) AS locatorsComplete`,
      signal
    )
    signal?.throwIfAborted()
    if (!Number(rows[0]?.ftsHasRows ?? 0)) return 0
    const metaRows = Number(rows[0]?.metaRows ?? 0)
    if (metaRows > 0 || Number(rows[0]?.locatorsComplete ?? 0)) return metaRows
    return await this.countByProvider(providerId, signal)
  }

  /**
   * The provider's FTS rows that a meta locator (`fts_rowid`) points at, for decisions that act on
   * the answer.
   *
   * Every meta row is checked against the FTS row it locates, so meta that outlived its documents
   * counts nothing and the answer can only fall short of {@link countByProvider}, never exceed it.
   * It falls short only for FTS rows the locator backfill has not reached yet, and a low count reads
   * as "unhealthy": at worst one backfill too many, never one missed. The exact count walks the whole
   * content table — 31s cold on a 7.6GB index, past the read worker's 15s deadline — while this is a
   * primary-key range plus one rowid probe per row (17ms there, same 202 rows).
   */
  async countByProviderViaLocators(providerId: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const rows = await this.readAll<{ cnt: number }>(
      sql`SELECT count(*) AS cnt
            FROM search_index_meta AS metadata
            CROSS JOIN search_index AS document
           WHERE metadata.provider_id = ${providerId}
             AND metadata.fts_rowid IS NOT NULL
             AND document.rowid = metadata.fts_rowid
             AND document.provider = metadata.provider_id
             AND document.item_id = metadata.item_id`,
      signal
    )
    signal?.throwIfAborted()
    return Number(rows[0]?.cnt ?? 0)
  }

  /**
   * The file index's health numbers, answered by the read worker in one statement.
   *
   * They used to be six queries on the main-thread connection, where the local libSQL binding runs
   * synchronously: 340ms of blocked event loop per diagnostics poll on a cold 7.6GB index. Every
   * subquery is a covering-index range, so the single round trip costs what the six did, off-thread.
   * `completedFiles` includes `truncated`: those files are indexed as far as their output budget
   * reached, which makes them done, not failed.
   */
  async readFileIndexStats(signal?: AbortSignal): Promise<FileIndexStats> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const rows = await this.readAll<Record<keyof FileIndexStats, number>>(
      sql`SELECT
            (SELECT count(*) FROM files WHERE type = 'file') AS totalFiles,
            (SELECT count(*) FROM file_index_progress WHERE status = 'failed') AS failedFiles,
            (SELECT count(*) FROM file_index_progress WHERE status = 'skipped') AS skippedFiles,
            (SELECT count(*) FROM file_index_progress
              WHERE status IN ('completed', 'truncated')) AS completedFiles,
            (SELECT count(*) FROM files
              WHERE type = 'file' AND embedding_status = 'completed') AS embeddingCompletedFiles,
            (SELECT count(*) FROM embeddings WHERE source_type = 'file') AS embeddingRows`,
      signal
    )
    signal?.throwIfAborted()
    const row = rows[0]
    return {
      totalFiles: Number(row?.totalFiles ?? 0),
      failedFiles: Number(row?.failedFiles ?? 0),
      skippedFiles: Number(row?.skippedFiles ?? 0),
      completedFiles: Number(row?.completedFiles ?? 0),
      embeddingCompletedFiles: Number(row?.embeddingCompletedFiles ?? 0),
      embeddingRows: Number(row?.embeddingRows ?? 0)
    }
  }

  async removeByProvider(providerId: string): Promise<number> {
    const start = performance.now()
    const removedItems = await this.scheduleWrite('search-index.removeByProvider', async () => {
      await this.ensureInitialized()
      return await this.db.transaction(
        async (tx) => {
          const result = await tx.run(sql`DELETE FROM search_index WHERE provider = ${providerId}`)
          await tx
            .delete(schema.keywordMappings)
            .where(eq(schema.keywordMappings.providerId, providerId))
          await deleteProviderKeywordPostings(tx, providerId)
          await tx
            .delete(schema.searchIndexMeta)
            .where(eq(schema.searchIndexMeta.providerId, providerId))
          await tx
            .delete(schema.searchIndexPendingCommits)
            .where(eq(schema.searchIndexPendingCommits.sourceId, providerId))
          await tx
            .delete(schema.searchIndexFileMaintenance)
            .where(eq(schema.searchIndexFileMaintenance.sourceId, providerId))
          const pendingPrefix = `index-maintenance-commit/${encodeURIComponent(providerId)}/`
          await tx.run(sql`DELETE FROM search_index_maintenance_progress
          WHERE task=${`orphan-keywords:${JSON.stringify(providerId)}`}
            OR (task >= ${pendingPrefix} AND task < ${`${pendingPrefix}￿`})`)
          return Number(result.rowsAffected ?? 0)
        },
        { behavior: 'immediate' }
      )
    })
    this.providerMetaCoverageComplete.set(providerId, true)
    this.recordOperationLog(
      'removeByProvider',
      removedItems,
      performance.now() - start,
      `provider=${providerId}`
    )
    return removedItems
  }

  async search(
    providerId: string,
    ftsQuery: string,
    limit = 50,
    signal?: AbortSignal,
    options: { includeContent?: boolean } = {}
  ): Promise<Array<{ itemId: string; score: number }>> {
    signal?.throwIfAborted()
    const searchLogger = this.runtimeLogger
    searchLogger.logSearchPhase('FTS Search', `Provider: ${providerId}, Query: "${ftsQuery}"`)
    searchLogger.indexSearchStart(providerId, ftsQuery, limit)
    const start = performance.now()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const trimmed = ftsQuery.trim()
    if (!trimmed) {
      searchLogger.indexSearchEmpty()
      return []
    }

    const ftsMatchExpr = this.buildFtsMatchExpr(trimmed, options.includeContent !== false)
    searchLogger.indexSearchExecuting()
    const rows = await this.readAll<{ item_id: string; score: number }>(
      sql`SELECT item_id, rank as score FROM search_index WHERE provider = ${providerId} AND search_index MATCH ${ftsMatchExpr} AND rank MATCH 'bm25()' ORDER BY rank LIMIT ${limit}`,
      signal
    )
    signal?.throwIfAborted()
    const results = rows.map((row) => ({ itemId: row.item_id, score: row.score }))
    signal?.throwIfAborted()
    searchLogger.indexSearchComplete(results.length, performance.now() - start)

    if (results.length === 0 && this.shouldEmitZeroResultDiagnostic(providerId)) {
      searchIndexLog.warn('FTS search returned zero results', {
        meta: {
          providerId,
          queryLength: ftsMatchExpr.length
        }
      })
    }

    searchIndexLog.debug('Search completed', {
      meta: {
        providerId,
        limit,
        resultCount: results.length,
        durationMs: Math.round(performance.now() - start)
      }
    })
    return results
  }

  private shouldEmitZeroResultDiagnostic(providerId: string): boolean {
    const now = Date.now()
    const lastAt = this.zeroResultDiagnosticAt.get(providerId) ?? 0
    if (now - lastAt < ZERO_RESULT_DIAGNOSTIC_THROTTLE_MS) {
      return false
    }
    this.zeroResultDiagnosticAt.set(providerId, now)
    return true
  }

  /**
   * Offload candidate file row hydration from Electron main thread to read worker.
   * Splits `files` (+ FTS content) from `file_extensions` into two bounded queries so
   * `files.content` is read and serialized over worker IPC once per file instead of once
   * per extension row.
   */
  async loadFileCandidatesByPaths(
    paths: string[],
    signal?: AbortSignal
  ): Promise<LoadedFileCandidateRow[]> {
    const uniquePaths = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)))
    if (uniquePaths.length === 0) return []
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()

    const query = sql`
      SELECT
        f.id AS id,
        f.path AS path,
        f.name AS name,
        f.display_name AS displayName,
        f.extension AS extension,
        f.size AS size,
        f.mtime AS mtime,
        f.ctime AS ctime,
        f.last_indexed_at AS lastIndexedAt,
        f.is_dir AS isDir,
        f.type AS type,
        COALESCE(f.content, NULLIF(si.content, '')) AS content,
        f.embedding_status AS embeddingStatus
      FROM files f
      LEFT JOIN search_index_meta sim ON sim.provider_id = 'file-provider' AND sim.item_id = f.path
      LEFT JOIN search_index si ON si.rowid = sim.fts_rowid
      WHERE (+f.type = 'file' OR +f.type = 'directory')
        AND f.path IN (${sql.join(
          uniquePaths.map((p) => sql`${p}`),
          sql`, `
        )})
    `
    const fileRows = await this.readAll<RawLoadedFileRow>(query, signal)
    return await this.hydrateFileCandidateExtensions(fileRows, signal)
  }

  /**
   * Offload semantic recall candidate row hydration from Electron main thread to read worker.
   * Splits `files` (+ FTS content) from `file_extensions` to avoid N-way content duplication.
   */
  async loadFileCandidatesByIds(
    ids: number[],
    signal?: AbortSignal
  ): Promise<LoadedFileCandidateRow[]> {
    const uniqueIds = Array.from(new Set(ids.filter((id) => Number.isInteger(id))))
    if (uniqueIds.length === 0) return []
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()

    const query = sql`
      SELECT
        f.id AS id,
        f.path AS path,
        f.name AS name,
        f.display_name AS displayName,
        f.extension AS extension,
        f.size AS size,
        f.mtime AS mtime,
        f.ctime AS ctime,
        f.last_indexed_at AS lastIndexedAt,
        f.is_dir AS isDir,
        f.type AS type,
        COALESCE(f.content, NULLIF(si.content, '')) AS content,
        f.embedding_status AS embeddingStatus
      FROM files f
      LEFT JOIN search_index_meta sim ON sim.provider_id = 'file-provider' AND sim.item_id = f.path
      LEFT JOIN search_index si ON si.rowid = sim.fts_rowid
      WHERE +f.type = 'file'
        AND f.id IN (${sql.join(
          uniqueIds.map((id) => sql`${id}`),
          sql`, `
        )})
    `
    const fileRows = await this.readAll<RawLoadedFileRow>(query, signal)
    return await this.hydrateFileCandidateExtensions(fileRows, signal)
  }

  private async hydrateFileCandidateExtensions(
    fileRows: RawLoadedFileRow[],
    signal?: AbortSignal
  ): Promise<LoadedFileCandidateRow[]> {
    signal?.throwIfAborted()
    if (fileRows.length === 0) return []

    const fileIds = Array.from(new Set(fileRows.map((row) => row.id)))
    const extensionRows = await this.readAll<{
      fileId: number
      extensionKey: string | null
      extensionValue: string | null
    }>(
      sql`
        SELECT
          fe.file_id AS fileId,
          fe.key AS extensionKey,
          fe.value AS extensionValue
        FROM file_extensions fe
        WHERE fe.file_id IN (${sql.join(
          fileIds.map((id) => sql`${id}`),
          sql`, `
        )})
      `,
      signal
    )
    signal?.throwIfAborted()

    const extensionsByFileId = new Map<
      number,
      Array<{ extensionKey: string | null; extensionValue: string | null }>
    >()
    for (const extRow of extensionRows) {
      const id = Number(extRow.fileId)
      let bucket = extensionsByFileId.get(id)
      if (!bucket) {
        bucket = []
        extensionsByFileId.set(id, bucket)
      }
      bucket.push({
        extensionKey: extRow.extensionKey ?? null,
        extensionValue: extRow.extensionValue ?? null
      })
    }

    const hydrated: LoadedFileCandidateRow[] = []
    for (const row of fileRows) {
      const file: LoadedFileCandidateRow['file'] = {
        id: row.id,
        path: row.path,
        name: row.name,
        displayName: row.displayName ?? null,
        extension: row.extension ?? null,
        size: row.size ?? null,
        mtime: fileTimestampFromSeconds(row.mtime),
        ctime: fileTimestampFromSeconds(row.ctime),
        lastIndexedAt: fileTimestampFromSeconds(row.lastIndexedAt),
        isDir: Boolean(row.isDir),
        type: row.type,
        content: row.content ?? null,
        embeddingStatus: (row.embeddingStatus as 'none' | 'pending' | 'completed') || 'none'
      }
      const exts = extensionsByFileId.get(row.id)
      if (exts && exts.length > 0) {
        for (const ext of exts) {
          hydrated.push({
            file,
            extensionKey: ext.extensionKey,
            extensionValue: ext.extensionValue
          })
        }
      } else {
        hydrated.push({
          file,
          extensionKey: null,
          extensionValue: null
        })
      }
    }
    return hydrated
  }

  /**
   * One keyset page of deferred enrichment recovery, read by the read worker: `type = 'file'` rows
   * after `afterId` that satisfy `predicate`, in id order. `predicate` takes what drizzle's
   * `.where()` takes and may name columns of `files` and of the LEFT JOINed `file_index_progress`;
   * drizzle qualifies them by table name, which is why neither table is aliased here.
   *
   * The page used to be read on the main-thread connection, where the local libSQL binding runs
   * synchronously. A predicate on `files.extension` (every lane while image embedding is
   * unavailable) cannot be answered from `idx_files_type`, so a page that finds nothing walks the
   * table from `afterId` to its end: 5.1s of blocked event loop cold on the 7.6GB dev index and
   * 32ms warm. Here the walk costs the main thread 4ms and holds this service's read lane instead.
   */
  async readFileEnrichmentPage(
    predicate: SQL | undefined,
    afterId: number,
    limit: number,
    signal?: AbortSignal
  ): Promise<FileEnrichmentPageRow[]> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const rows = await this.readAll<{
      id: number
      path: string
      name: string
      displayName: string | null
      extension: string | null
      size: number | null
      mtime: number
      ctime: number
    }>(
      sql`SELECT files.id AS id, files.path AS path, files.name AS name,
            files.display_name AS displayName, files.extension AS extension, files.size AS size,
            files.mtime AS mtime, files.ctime AS ctime
          FROM files
          LEFT JOIN file_index_progress ON file_index_progress.file_id = files.id
          WHERE files.type = 'file' AND files.id > ${afterId}
            ${predicate ? sql`AND (${predicate})` : sql.empty()}
          ORDER BY files.id
          LIMIT ${limit}`,
      signal
    )
    signal?.throwIfAborted()
    return rows.map((row) => ({
      id: row.id,
      path: row.path,
      name: row.name,
      displayName: row.displayName ?? null,
      extension: row.extension ?? null,
      size: row.size ?? null,
      mtime: fileTimestampFromSeconds(row.mtime),
      ctime: fileTimestampFromSeconds(row.ctime)
    }))
  }

  /**
   * The bound and page strategy of one watched subtree's missing-file sweep, read by the read
   * worker (`file-subtree-reads.ts`). Its main-thread predecessor ordered and sorted every file row
   * of the scope: 6.7s of blocked event loop on a cold 6.4GB index for a home-directory scope.
   */
  async readFileSubtreeBound(scope: string, signal?: AbortSignal): Promise<FileSubtreeBound> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    return await readFileSubtreeBound(
      <T>(query: SQL, abort?: AbortSignal) => this.readAll<T>(query, abort),
      scope,
      signal
    )
  }

  async readFileSubtreePage(
    scope: string,
    small: boolean,
    afterId: number,
    throughId: number,
    limit: number,
    signal?: AbortSignal
  ): Promise<FileSubtreePageRow[]> {
    signal?.throwIfAborted()
    await this.ensureInitialized()
    signal?.throwIfAborted()
    return await readFileSubtreePage(
      <T>(query: SQL, abort?: AbortSignal) => this.readAll<T>(query, abort),
      scope,
      small,
      afterId,
      throughId,
      limit,
      signal
    )
  }

  /**
   * Batch lookup of stored keywords, from the postings and the draining legacy table alike.
   * Returns a map of keyword -> matching itemIds with priorities.
   * Uses WHERE IN (...) for efficiency instead of multiple single queries.
   */
  async lookupByKeywords(
    providerId: string,
    keywords: string[],
    limit = 200,
    signal?: AbortSignal
  ): Promise<Map<string, Array<{ itemId: string; priority: number }>>> {
    signal?.throwIfAborted()
    if (keywords.length === 0) return new Map()
    await this.ensureInitialized()
    signal?.throwIfAborted()

    const rows = await this.readAll<{ keyword: string; itemId: string; priority: number }>(
      sql`SELECT keyword AS keyword, item_id AS itemId, priority AS priority
          FROM ${keywordRowsSource()} km
          WHERE keyword IN (${sql.join(
            keywords.map((keyword) => sql`${keyword}`),
            sql`, `
          )})
            AND provider_id = ${providerId}
          LIMIT ${limit}`,
      signal
    )
    signal?.throwIfAborted()

    const result = new Map<string, Array<{ itemId: string; priority: number }>>()
    for (const row of rows) {
      const existing = result.get(row.keyword)
      if (existing) {
        existing.push({ itemId: row.itemId, priority: row.priority })
      } else {
        result.set(row.keyword, [{ itemId: row.itemId, priority: row.priority }])
      }
    }
    signal?.throwIfAborted()
    return result
  }

  /**
   * Prefix lookup: find items whose keywords start with the given prefix.
   * Useful for single-character or short queries (e.g. "f" matches "feishu", "fs").
   * Uses SQL LIKE for prefix matching on the keyword column.
   */
  async lookupByKeywordPrefix(
    providerId: string,
    prefix: string,
    limit = 200,
    signal?: AbortSignal
  ): Promise<Array<{ itemId: string; keyword: string; priority: number }>> {
    signal?.throwIfAborted()
    if (!prefix) return []
    await this.ensureInitialized()
    signal?.throwIfAborted()

    // Escaped like the subsequence sibling below. Concatenating raw user text let
    // '%' and '_' through as wildcards: typing '%' produced '%%' and matched every
    // keyword row for the provider (#663).
    // All writer paths persist lowercase keywords. LIKE alone cannot use the
    // BINARY index for its case-insensitive prefix and scans the entire provider.
    const normalizedPrefix = prefix.toLowerCase()
    const upperBound = prefixSuccessor(normalizedPrefix)
    const prefixRange =
      upperBound === null
        ? sql`km.keyword >= ${normalizedPrefix}`
        : sql`km.keyword >= ${normalizedPrefix} AND km.keyword < ${upperBound}`
    const likePattern = `${escapeLikeWildcards(normalizedPrefix)}%`
    const rows = await this.readAll<{ itemId: string; keyword: string; priority: number }>(
      sql`SELECT km.item_id AS itemId, km.keyword AS keyword, km.priority AS priority
          FROM ${keywordRowsSource()} km
          WHERE km.keyword LIKE ${likePattern} ESCAPE ${SUBSEQUENCE_LIKE_ESCAPE_CHAR}
            AND km.provider_id = ${providerId}
            AND ${prefixRange}
            AND km.keyword NOT LIKE 'ng:%'
          LIMIT ${limit}`,
      signal
    )

    signal?.throwIfAborted()

    return rows
  }

  /**
   * Subsequence matching: find items whose keywords contain the query
   * as a character subsequence (e.g. "nte" matches "netease").
   * SQLite first applies the same subsequence shape as a bounded LIKE
   * prefilter, keeping the hot search path from scoring arbitrary provider
   * keyword rows in JS.
   */
  async lookupBySubsequence(
    providerId: string,
    query: string,
    limit = 100,
    scanLimit = SUBSEQUENCE_SCAN_LIMIT_DEFAULT,
    signal?: AbortSignal
  ): Promise<Array<{ itemId: string; keyword: string; priority: number }>> {
    signal?.throwIfAborted()
    const lowerQuery = query.trim().toLowerCase()
    const resultLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 100
    if (resultLimit === 0) return []
    if (lowerQuery.length < 2) return []
    await this.ensureInitialized()
    signal?.throwIfAborted()

    const requestedScanLimit = Number.isFinite(scanLimit)
      ? Math.max(0, Math.floor(scanLimit))
      : SUBSEQUENCE_SCAN_LIMIT_DEFAULT
    const effectiveScanLimit = Math.min(
      SUBSEQUENCE_SCAN_LIMIT_MAX,
      Math.max(resultLimit, requestedScanLimit)
    )
    const likePattern = buildSubsequenceLikePattern(lowerQuery)
    const [firstCharacter] = Array.from(lowerQuery)
    if (!firstCharacter) return []
    const prefixUpperBound = `${firstCharacter}\uffff`

    const candidates = sql`provider_id = ${providerId}
            AND keyword >= ${firstCharacter}
            AND keyword < ${prefixUpperBound}
            AND keyword NOT LIKE 'ng:%'
            AND length(keyword) >= ${lowerQuery.length}
            AND keyword LIKE ${likePattern} ESCAPE ${SUBSEQUENCE_LIKE_ESCAPE_CHAR}
          ORDER BY length(keyword) ASC, priority DESC, keyword ASC
          LIMIT ${effectiveScanLimit}`
    // Each layout is cut to the scan limit before the union, and the postings before their join:
    // only the rows that survive the cut pay for the item id lookup.
    const rows = await this.readAll<{ item_id: string; keyword: string; priority: number }>(
      sql`SELECT item_id, keyword, priority FROM (
            SELECT m.item_id AS item_id, s.keyword AS keyword, s.priority AS priority
            FROM (SELECT doc_id, keyword, priority FROM search_keyword_postings
                  WHERE ${candidates}) s
            JOIN search_index_meta m ON m.doc_id = s.doc_id AND m.provider_id = ${providerId}
            UNION ALL
            SELECT * FROM (SELECT item_id, keyword, priority FROM keyword_mappings
                           WHERE ${candidates})
          )
          ORDER BY length(keyword) ASC, priority DESC, keyword ASC
          LIMIT ${effectiveScanLimit}`,
      signal
    )

    signal?.throwIfAborted()

    const matches: Array<{ itemId: string; keyword: string; priority: number; score: number }> = []
    for (const row of rows) {
      const score = subsequenceScore(lowerQuery, row.keyword)
      if (score > 0) {
        matches.push({
          itemId: row.item_id,
          keyword: row.keyword,
          priority: row.priority,
          score
        })
      }
    }
    signal?.throwIfAborted()

    matches.sort(
      (a, b) =>
        b.score - a.score ||
        b.priority - a.priority ||
        a.keyword.length - b.keyword.length ||
        a.keyword.localeCompare(b.keyword)
    )
    const results = matches.slice(0, resultLimit).map(({ itemId, keyword, priority }) => ({
      itemId,
      keyword,
      priority
    }))
    signal?.throwIfAborted()
    return results
  }

  /**
   * N-gram fuzzy recall: find candidate items by matching query n-grams
   * against indexed n-grams in the keyword postings.
   * Returns itemIds ranked by n-gram overlap count.
   */
  async lookupByNgrams(
    providerId: string,
    query: string,
    limit = 50,
    signal?: AbortSignal
  ): Promise<Array<{ itemId: string; overlapCount: number }>> {
    signal?.throwIfAborted()
    const resultLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 50
    if (resultLimit === 0) return []
    const seeds = selectNgramSeeds(generateNgrams(query.toLowerCase(), 2))
    if (seeds.length === 0) return []

    await this.ensureInitialized()
    signal?.throwIfAborted()

    // Single-roundtrip per-seed + per-arm bounded multi-seek: each seed and storage layout arm
    // enforces its own `LIMIT ${resultLimit}` so a popular bigram in `search_keyword_postings`
    // can never starve later seeds or legacy `keyword_mappings` rows while keeping every real
    // table access on an exact index seek.
    const seedArms = seeds.map(
      (seed) =>
        sql`SELECT itemId, seed FROM (
              SELECT m.item_id AS itemId, p.keyword AS seed
              FROM search_keyword_postings p
              JOIN search_index_meta m ON m.doc_id = p.doc_id AND m.provider_id = p.provider_id
              WHERE p.provider_id = ${providerId}
                AND p.keyword = ${seed}
              LIMIT ${resultLimit}
            )
            UNION ALL
            SELECT itemId, seed FROM (
              SELECT item_id AS itemId, keyword AS seed
              FROM keyword_mappings INDEXED BY idx_keyword_mappings_provider_keyword
              WHERE provider_id = ${providerId}
                AND keyword = ${seed}
              LIMIT ${resultLimit}
            )`
    )
    const rows = await this.readAll<{ itemId: string; seed: string }>(
      sql.join(seedArms, sql` UNION ALL `),
      signal
    )
    signal?.throwIfAborted()

    const matchedSeedsByItem = new Map<string, Set<string>>()
    for (const row of rows) {
      let matched = matchedSeedsByItem.get(row.itemId)
      if (!matched) {
        matched = new Set()
        matchedSeedsByItem.set(row.itemId, matched)
      }
      matched.add(row.seed)
    }

    return [...matchedSeedsByItem]
      .map(([itemId, matched]) => ({ itemId, overlapCount: matched.size }))
      .sort(
        (left, right) =>
          right.overlapCount - left.overlapCount || left.itemId.localeCompare(right.itemId)
      )
      .slice(0, resultLimit)
  }

  /** The stored keywords of the given items, n-grams included, in no particular order. */
  async listItemKeywords(
    providerId: string,
    itemIds: readonly string[],
    limit = 800,
    signal?: AbortSignal
  ): Promise<Array<{ itemId: string; keyword: string; priority: number }>> {
    signal?.throwIfAborted()
    if (itemIds.length === 0) return []
    await this.ensureInitialized()
    signal?.throwIfAborted()
    const ids = sql.join(
      itemIds.map((itemId) => sql`${itemId}`),
      sql`, `
    )
    // `+p.provider_id` keeps the provider out of the postings index choice: without statistics
    // SQLite otherwise walks every posting of the provider and looks each one up in meta.
    return await this.readAll<{ itemId: string; keyword: string; priority: number }>(
      sql`SELECT m.item_id AS itemId, p.keyword AS keyword, p.priority AS priority
          FROM search_index_meta m
          JOIN search_keyword_postings p ON p.doc_id = m.doc_id AND +p.provider_id = m.provider_id
          WHERE m.provider_id = ${providerId} AND m.item_id IN (${ids})
          UNION ALL
          SELECT item_id AS itemId, keyword AS keyword, priority AS priority
          FROM keyword_mappings
          WHERE provider_id = ${providerId} AND item_id IN (${ids})
          LIMIT ${limit}`,
      signal
    )
  }

  /**
   * Preload pinyin-pro module eagerly to avoid cold-start latency on first search.
   */
  async preheatPinyin(): Promise<void> {
    try {
      await this.loadPinyinModule()
    } catch {
      // Swallow - non-critical
    }
  }

  /**
   * Build an optimized FTS5 MATCH expression based on query characteristics.
   * All tokens get prefix matching (*) for better recall.
   * - Single short query (≤2 chars): simple prefix search
   * - Multi-word queries (>3 words): NEAR grouping for proximity relevance
   * - Default (1-3 words): prefix search with implicit AND via FTS5
   */
  private buildFtsMatchExpr(query: string, includeContent = true): string {
    // Every token is quoted before it reaches MATCH: this is the only place the
    // query text becomes FTS5 syntax, so quoting here keeps user input out of
    // the operator/column-filter positions regardless of the caller.
    const words = query.split(WORD_SPLIT_REGEX).filter((w) => w.length > 0)
    let expression: string
    if (words.length === 0) {
      expression = quoteFtsToken(query)
    } else if (words.length === 1) {
      expression = `${quoteFtsToken(words[0])}*`
    } else if (words.length > 3) {
      const escaped = words.map(quoteFtsToken).join(' ')
      expression = `NEAR(${escaped}, 10)`
    } else {
      expression = words.map((word) => `${quoteFtsToken(word)}*`).join(' ')
    }
    if (includeContent) return expression
    return `{title title_compact keywords tags path} : (${expression})`
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return
    if (this.initializationPromise) return await this.initializationPromise

    const initialization = this.initialize()
    this.initializationPromise = initialization
    try {
      await initialization
    } catch (error) {
      if (this.initializationPromise === initialization) {
        this.initializationPromise = null
      }
      throw error
    }
  }

  private async initialize(): Promise<void> {
    const initStart = performance.now()
    if (this.initializationMode === 'reader') {
      if (!this.readiness) throw new Error('SEARCH_INDEX_READER_READINESS_REQUIRED')
      await this.readiness.waitUntilReady()
      await this.verifySearchIndexSchema()
    } else {
      await this.prepareSearchIndexSchema()
    }

    this.initialized = true
    searchIndexLog.info('Initialization completed', {
      meta: {
        durationMs: Math.round(performance.now() - initStart),
        mode: this.initializationMode
      }
    })
  }

  private async prepareSearchIndexSchema(): Promise<void> {
    const createdSearchIndex = await this.createSearchIndexTable()
    await this.createFileFtsTable()
    await this.documentStore.prepareSchema()
    if (createdSearchIndex) await this.documentStore.reset()
    await this.createKeywordMappingIndexes()
    await this.createProviderReplacementTables()
  }

  private async createProviderReplacementTables(): Promise<void> {
    await this.db.run(sql`
      CREATE TABLE IF NOT EXISTS search_index_replacement_stage (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        replacement_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        document TEXT NOT NULL
      )
    `)
    await this.db.run(sql`
      CREATE INDEX IF NOT EXISTS idx_search_index_replacement_stage_lookup
      ON search_index_replacement_stage(replacement_id, provider_id, sequence)
    `)
    await this.db.run(sql`
      CREATE TABLE IF NOT EXISTS search_index_replacement_outcome (
        replacement_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        removed_items INTEGER NOT NULL,
        indexed_items INTEGER NOT NULL,
        PRIMARY KEY(replacement_id, provider_id)
      )
    `)
  }

  private async verifySearchIndexSchema(): Promise<void> {
    const columns = await this.readSearchIndexColumns()
    const columnNames = new Set(columns.map((column) => column.name))
    const missingColumns = ['item_id', 'provider', 'content'].filter(
      (column) => !columnNames.has(column)
    )
    if (missingColumns.length > 0) {
      throw new Error(`SEARCH_INDEX_SCHEMA_NOT_READY:${missingColumns.join(',')}`)
    }
  }

  /** @returns true when the FTS table did not exist and was created empty by this call. */
  private async createSearchIndexTable(): Promise<boolean> {
    const tableInfo = await this.readSearchIndexColumns()
    const hasContent = tableInfo.some((col) => col.name === 'content')

    if (tableInfo.length > 0 && !hasContent) {
      throw new Error('SEARCH_INDEX_SCHEMA_INCOMPATIBLE:missing-content')
    }

    await this.db.run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
      item_id UNINDEXED,
      provider UNINDEXED,
      type UNINDEXED,
      title,
      title_compact,
      keywords,
      tags,
      path,
      content,
      prefix = '2 3',
      tokenize = 'unicode61 remove_diacritics 2'
    )`)
    return tableInfo.length === 0
  }

  private async readSearchIndexColumns(): Promise<SearchIndexColumnInfo[]> {
    return await this.db.all<SearchIndexColumnInfo>(
      sql`SELECT name FROM pragma_table_xinfo('search_index')`
    )
  }

  private async dropSearchIndexFtsTables(): Promise<void> {
    await this.db.run(sql`DROP TABLE IF EXISTS search_index`)
  }

  private async repairSearchIndexFtsTables(): Promise<void> {
    try {
      await this.dropSearchIndexFtsTables()
      return
    } catch (error) {
      searchIndexLog.warn(
        'Failed to drop search_index virtual table; clearing FTS5 shadow tables',
        {
          error,
          meta: this.toSqliteErrorMeta(error)
        }
      )
    }

    const shadowTables = [
      'search_index_data',
      'search_index_idx',
      'search_index_content',
      'search_index_docsize',
      'search_index_config'
    ]
    for (const table of shadowTables) {
      await this.db.run(sql.raw(`DROP TABLE IF EXISTS ${table}`))
    }
    await this.dropSearchIndexFtsTables()
  }

  private toSqliteErrorMeta(error: unknown): Record<string, string | number | boolean | null> {
    const meta: Record<string, string | number | boolean | null> = {}
    if (!error || typeof error !== 'object') {
      meta.error = String(error)
      return meta
    }
    const record = error as {
      code?: unknown
      rawCode?: unknown
      message?: unknown
      cause?: unknown
    }
    if (typeof record.code === 'string') meta.code = record.code
    if (typeof record.rawCode === 'number') meta.rawCode = record.rawCode
    if (typeof record.message === 'string') meta.message = record.message
    if (record.cause instanceof Error) {
      meta.cause = record.cause.message
    } else if (record.cause !== undefined) {
      meta.cause = String(record.cause)
    }
    return meta
  }

  private async createFileFtsTable(): Promise<void> {
    await this.db.run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS file_fts USING fts5(
      name,
      content='files',
      content_rowid='id',
      tokenize = 'porter unicode61'
    )`)
  }

  private async createKeywordMappingIndexes(): Promise<void> {
    // Kept while `keyword_mappings` drains into `search_keyword_postings` (A10 gradual mover and
    // downgrade/re-upgrade safety): pinned by `lookupByNgrams` (`INDEXED BY`) and used by the
    // dual-read exact/prefix/subsequence arms. Once drained, each empty index takes one root page.
    await this.db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_keyword_mappings_provider_keyword ON keyword_mappings(provider_id, keyword)`
    )
    // Serves `listItemKeywords`, `writeKeywordPostings`, `remove`, and `moveLegacyKeywords` item
    // probes while `keyword_mappings` drains; also prefix-covers `(provider_id)` and
    // `(provider_id, item_id)`. Unused `idx_keyword_mappings_keyword`,
    // `idx_keyword_mappings_provider_item`, and `idx_keyword_mappings_provider_cursor` are dropped
    // asynchronously in `SearchIndexWriter.retireRedundantIndexes`.
    await this.db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_keyword_mappings_provider_item_keyword ON keyword_mappings(provider_id, item_id, keyword)`
    )
  }

  private async applyDocument(
    tx: SearchIndexWriteTx,
    doc: PreparedIndexDocument,
    state: SearchIndexDocumentState
  ): Promise<void> {
    const retiredPostings = isKeywordPostingsRetiredProvider(doc.providerId)
    const hadLegacyKeywordHash = Boolean(state.meta?.keywordHash)
    const shouldUpdateKeywords = !retiredPostings && state.meta?.keywordHash !== doc.keywordHash
    const docId = await this.documentStore.apply(tx, doc, state)
    if (retiredPostings) {
      if (hadLegacyKeywordHash) {
        await deleteKeywordPostings(tx, [docId])
        await tx.run(
          sql`DELETE FROM keyword_mappings WHERE provider_id = ${doc.providerId} AND item_id = ${doc.itemId}`
        )
      }
      return
    }
    if (shouldUpdateKeywords) {
      await writeKeywordPostings(
        tx,
        { providerId: doc.providerId, itemId: doc.itemId, docId },
        this.toKeywordPriorityMap(doc.keywordEntries)
      )
    }
  }

  private async resolveProviderMetaCoverage(
    docs: readonly PreparedIndexDocument[]
  ): Promise<Map<string, boolean>> {
    const coverage = new Map<string, boolean>()
    for (const doc of docs) {
      if (coverage.has(doc.providerId)) continue
      coverage.set(doc.providerId, await this.hasCompleteProviderMetaCoverage(doc.providerId))
    }
    return coverage
  }

  private async hasCompleteProviderMetaCoverage(providerId: string): Promise<boolean> {
    const cached = this.providerMetaCoverageComplete.get(providerId)
    if (cached !== undefined) return cached

    const rows = await this.db.all<{ hasMissingMeta: number }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM search_index AS indexed
        WHERE indexed.provider = ${providerId}
          AND NOT EXISTS (
            SELECT 1
            FROM search_index_meta AS meta
            WHERE meta.provider_id = indexed.provider
              AND meta.item_id = indexed.item_id
          )
        LIMIT 1
      ) AS hasMissingMeta
    `)
    const complete = Number(rows[0]?.hasMissingMeta ?? 0) === 0
    this.providerMetaCoverageComplete.set(providerId, complete)
    return complete
  }

  private toKeywordPriorityMap(entries: SearchIndexKeyword[]): Map<string, number> {
    const map = new Map<string, number>()
    for (const entry of entries) {
      const value = entry.value.trim().toLowerCase()
      if (!value) continue
      const priority = entry.priority ?? 1
      const existing = map.get(value)
      if (existing === undefined || priority > existing) {
        map.set(value, priority)
      }
    }
    return map
  }

  private buildKeywordHash(entries: SearchIndexKeyword[]): string {
    const normalized = Array.from(this.toKeywordPriorityMap(entries).entries()).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    // The schema version is part of the hash so that changing keyword generation
    // invalidates every stored hash: the normal delta path then rewrites the
    // mappings of every item a source re-emits, without a manual rebuild. The
    // check is independent of mtime, but a source that only re-emits changed
    // items (files) still leaves untouched items on the old rules — see
    // SEARCH_KEYWORD_SCHEMA_VERSION.
    const raw = [
      `schema:${SEARCH_KEYWORD_SCHEMA_VERSION}`,
      ...normalized.map(([keyword, priority]) => `${keyword}:${priority.toFixed(4)}`)
    ].join('\n')
    return createHash('sha1').update(raw).digest('hex')
  }

  private async prepareDocuments(items: SearchIndexItem[]): Promise<PreparedIndexDocument[]> {
    const preparedDocs: PreparedIndexDocument[] = []
    for (let index = 0; index < items.length; index += 1) {
      preparedDocs.push(await this.prepareDocument(items[index]))
      if (!this.directMode && (index + 1) % 3 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }
    return preparedDocs
  }

  private async prepareDocument(item: SearchIndexItem): Promise<PreparedIndexDocument> {
    const keywordMap = new Map<string, number>()

    const titleSource = item.displayName || item.name
    const normalizedTitle = titleSource.toLowerCase().trim()
    const cleanTitle = normalizeSearchText(normalizedTitle)

    this.appendKeyword(keywordMap, normalizedTitle, 1.25)
    if (cleanTitle && cleanTitle !== normalizedTitle) {
      this.appendKeyword(keywordMap, cleanTitle, 1.25)
    }

    const extClean = (item.extension || '').replace(/^\./, '').trim().toLowerCase()

    // Split tokens from both clean and raw titles to ensure dotted words (e.g., budget.xlsx -> budget) are extracted
    const titleTokens = new Set([
      ...this.splitWords(cleanTitle),
      ...this.splitWords(normalizedTitle)
    ])
    for (const token of titleTokens) {
      const isExt = extClean && token.toLowerCase() === extClean
      // Non-extension filename tokens receive 1.15 >= NGRAM_SOURCE_MIN_PRIORITY (1.1),
      // making them eligible for n-gram generation and enabling typo recall (B9).
      this.appendKeyword(keywordMap, token, isExt ? 1.0 : 1.15)
    }

    const nameCompact = (cleanTitle || normalizedTitle).replace(/\s+/g, '')
    if (nameCompact.length > 1) {
      // Compact form without spaces receives 1.1 >= NGRAM_SOURCE_MIN_PRIORITY to generate bigrams across token boundaries
      this.appendKeyword(keywordMap, nameCompact, 1.1)
    }

    const retiredPostings = isKeywordPostingsRetiredProvider(item.providerId)

    // For retired-postings providers (file-provider), Rust NativeFileArena owns filename/pinyin/fuzzy
    // recall; skip SQLite keyword posting & n-gram expansion completely while preserving FTS5 fields.
    if (retiredPostings) {
      const ftsKeywordTerms: string[] = []
      if (item.extension) {
        const ext = item.extension.trim().toLowerCase()
        if (ext) {
          ftsKeywordTerms.push(ext)
          const extNoDot = ext.replace(/^\./, '')
          if (extNoDot && extNoDot !== ext) ftsKeywordTerms.push(extNoDot)
        }
      }
      if (item.aliases) {
        for (const alias of item.aliases) {
          const normalized = alias.value.trim().toLowerCase()
          if (normalized) ftsKeywordTerms.push(normalized)
        }
      }
      if (item.keywords) {
        for (const keyword of item.keywords) {
          const normalized = keyword.value.trim().toLowerCase()
          if (normalized) ftsKeywordTerms.push(normalized)
        }
      }
      const tags = (item.tags || []).map((tag) => tag.toLowerCase()).join(' ')
      const document: PreparedIndexDocument = {
        itemId: item.itemId,
        providerId: item.providerId,
        type: item.type,
        title: titleSource,
        titleCompact: nameCompact,
        keywords: ftsKeywordTerms.join(' '),
        tags,
        path: item.path?.toLowerCase() ?? '',
        content: item.content?.toLowerCase() ?? '',
        keywordEntries: [],
        keywordHash: '',
        documentHash: ''
      }
      document.documentHash = buildSearchIndexDocumentHash(document)
      return document
    }

    const acronym = this.generateAcronym(titleSource)
    if (acronym) {
      this.appendKeyword(keywordMap, acronym, 1.35)
    }

    // 为所有文件名生成拼音索引（不仅限于中文）
    if (hasHanCharacter(titleSource)) {
      // 中文：生成完整拼音和首字母
      const { full, first } = await this.generatePinyin(titleSource)
      if (full) this.appendKeyword(keywordMap, full, 1.15)
      if (first) this.appendKeyword(keywordMap, first, 1.2)
    } else {
      // 英文：生成首字母缩写作为拼音（如果还没有生成过）
      // 这样可以支持通过拼音首字母搜索英文文件名
      // 例如 "My Document" 可以通过 "md" 搜索到
      if (!acronym || acronym.length <= 1) {
        // 如果acronym已经存在且长度>1，说明是多词缩写，已经添加过了
        // 否则，为单词文件名生成首字母
        const firstLetter = normalizedTitle.charAt(0)
        if (isSearchKeywordValid(firstLetter)) {
          this.appendKeyword(keywordMap, firstLetter, 1.1)
        }
      }
    }

    const secondaryName = item.name.toLowerCase().trim()
    if (secondaryName && secondaryName !== normalizedTitle) {
      const cleanSecondary = normalizeSearchText(secondaryName)
      this.appendKeyword(keywordMap, secondaryName, 1.1)
      if (cleanSecondary && cleanSecondary !== secondaryName) {
        this.appendKeyword(keywordMap, cleanSecondary, 1.1)
      }
      const secondaryTokens = new Set([
        ...this.splitWords(cleanSecondary),
        ...this.splitWords(secondaryName)
      ])
      for (const token of secondaryTokens) {
        const isExt = extClean && token.toLowerCase() === extClean
        this.appendKeyword(keywordMap, token, isExt ? 0.95 : 1.1)
      }
    }

    const indexPathKeywords = item.indexPathKeywords !== false
    if (item.description && indexPathKeywords) {
      const descLower = item.description.toLowerCase().trim()
      if (descLower) {
        for (const token of this.splitWords(descLower)) {
          this.appendKeyword(keywordMap, token, 0.9)
        }
      }
    }

    if (item.path && indexPathKeywords) {
      const pathLower = item.path.toLowerCase()
      const pathTokens = this.splitPath(pathLower)
      for (const token of pathTokens) {
        this.appendKeyword(keywordMap, token, 1.0)
      }
      // Also index the full path as a single keyword for path-fragment searches
      this.appendKeyword(keywordMap, pathLower, 0.7)
    }

    if (item.extension) {
      const ext = item.extension.trim().toLowerCase()
      if (ext) {
        this.appendKeyword(keywordMap, ext, 1.05)
        // Also add the extension without the leading dot (e.g. "txt" for ".txt")
        // so that plain searches like "txt" can match a stored keyword
        const extNoDot = ext.replace(/^\./, '')
        if (extNoDot && extNoDot !== ext) {
          this.appendKeyword(keywordMap, extNoDot, 1.0)
        }
      }
    }

    if (item.aliases) {
      for (const alias of item.aliases) {
        const { value, priority } = alias
        const normalized = value.trim().toLowerCase()
        if (!normalized) continue
        this.appendKeyword(keywordMap, normalized, priority ?? 1.4)
      }
    }

    if (item.keywords) {
      for (const keyword of item.keywords) {
        const { value, priority } = keyword
        const normalized = value.trim().toLowerCase()
        if (!normalized) continue
        this.appendKeyword(keywordMap, normalized, priority ?? 1.1)
      }
    }

    this.appendFoldedKeywordTwins(keywordMap)

    const keywordEntries = Array.from(keywordMap.entries())
      .map(([value, priority]) => ({ value, priority }))
      .filter(({ value }) => isSearchKeywordValid(value))

    // Generate n-gram entries with hard limits to avoid write amplification.
    // We prefer higher-priority keywords (title/alias-like terms) as n-gram sources.
    // Spaced keywords (full titles, paths, bundle ids) stay out: they are exact
    // and prefix lookup keys, and feeding whole phrases here would multiply the
    // n-gram rows without adding recall the compact form does not already give.
    const ngramSources = keywordEntries
      .filter(
        ({ value, priority }) =>
          priority >= NGRAM_SOURCE_MIN_PRIORITY &&
          value.length >= NGRAM_MIN_WORD_LENGTH &&
          !value.includes(' ') &&
          !value.startsWith(NGRAM_PREFIX)
      )
      .sort((left, right) => {
        if (right.priority !== left.priority) return right.priority - left.priority
        return left.value < right.value ? -1 : left.value > right.value ? 1 : 0
      })
      .slice(0, NGRAM_MAX_SOURCE_KEYWORDS)

    const ngramSet = new Set<string>()
    for (const { value } of ngramSources) {
      for (const ngram of generateNgrams(value, 2)) {
        ngramSet.add(ngram)
        if (ngramSet.size >= NGRAM_MAX_ENTRIES_PER_ITEM) {
          break
        }
      }
      if (ngramSet.size >= NGRAM_MAX_ENTRIES_PER_ITEM) {
        break
      }
    }
    const ngramEntries: SearchIndexKeyword[] = Array.from(ngramSet).map((ng) => ({
      value: ng,
      priority: 0.5
    }))

    // Combine regular keywords with n-gram entries for storage in the keyword postings
    const allKeywordEntries = [...keywordEntries, ...ngramEntries]

    const tags = (item.tags || []).map((tag) => tag.toLowerCase()).join(' ')
    const keywordField = keywordEntries.map((entry) => entry.value).join(' ')
    const keywordHash = this.buildKeywordHash(allKeywordEntries)

    const document: PreparedIndexDocument = {
      itemId: item.itemId,
      providerId: item.providerId,
      type: item.type,
      title: titleSource,
      titleCompact: nameCompact,
      keywords: keywordField,
      tags,
      path: item.path?.toLowerCase() ?? '',
      content: item.content?.toLowerCase() ?? '',
      keywordEntries: allKeywordEntries,
      keywordHash,
      documentHash: ''
    }
    document.documentHash = buildSearchIndexDocumentHash(document)
    return document
  }

  private appendKeyword(store: Map<string, number>, keyword: string, priority: number): void {
    // Characters outside the keyword charset are cleaned to spaces rather than
    // vetoing the whole keyword, so spaced aliases, full titles, dotted
    // extensions and non-Latin scripts all survive.
    const normalized = normalizeSearchText(keyword)
    if (!normalized) return
    const existing = store.get(normalized) ?? 0
    if (priority > existing) {
      store.set(normalized, priority)
    }
  }

  /**
   * Store the diacritic-folded twin of every accented keyword, so that a file
   * named `résumé.pdf` is reachable by typing either `résumé` or `resume`.
   * Keywords that fold onto themselves add nothing.
   */
  private appendFoldedKeywordTwins(store: Map<string, number>): void {
    for (const [keyword, priority] of Array.from(store.entries())) {
      const folded = foldSearchText(keyword)
      if (!folded || folded === keyword) continue
      this.appendKeyword(store, folded, priority)
    }
  }

  private splitWords(text: string): string[] {
    return text
      .split(WORD_SPLIT_REGEX)
      .map((token) => token.trim())
      .filter((token) => token.length > 1)
  }

  private splitPath(path?: string): string[] {
    if (!path) return []
    return path
      .split(PATH_SPLIT_REGEX)
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 1)
  }

  private generateAcronym(text: string): string {
    const words = text
      .split(WORD_SPLIT_REGEX)
      .map((word) => word.trim())
      .filter((word) => word.length > 0)

    if (words.length <= 1) return ''

    return words.map((word) => word.charAt(0).toLowerCase()).join('')
  }

  private async generatePinyin(text: string): Promise<{ full: string; first: string }> {
    const module = await this.loadPinyinModule()
    const full = module.pinyin(text, { toneType: 'none' }).replace(/\s/g, '').toLowerCase()
    const first = module
      .pinyin(text, { pattern: 'first', toneType: 'none' })
      .replace(/\s/g, '')
      .toLowerCase()

    return { full, first }
  }

  /**
   * Eagerly preload the pinyin-pro module to avoid cold-start latency
   * on the first search. Call this during initialization.
   */
  preloadPinyin(): void {
    if (this.pinyinModule || this.pinyinPromise) return
    const start = performance.now()
    this.pinyinPromise = import('pinyin-pro')
    this.pinyinPromise
      .then((mod) => {
        this.pinyinModule = mod
        searchIndexLog.debug('pinyin-pro preloaded', {
          meta: { durationMs: Math.round(performance.now() - start) }
        })
      })
      .catch(() => {
        /* swallow; caller handles */
      })
  }

  private async loadPinyinModule(): Promise<typeof import('pinyin-pro')> {
    if (this.pinyinModule) return this.pinyinModule
    if (!this.pinyinPromise) {
      const start = performance.now()
      this.pinyinPromise = import('pinyin-pro')
      this.pinyinPromise
        .then(() => {
          searchIndexLog.debug('pinyin-pro module loaded', {
            meta: { durationMs: Math.round(performance.now() - start) }
          })
        })
        .catch(() => {
          /* swallow log; caller handles */
        })
    }
    this.pinyinModule = await this.pinyinPromise
    return this.pinyinModule
  }
}

/**
 * Score how well `query` matches `target` as a character subsequence.
 * Returns 0 if not a subsequence, otherwise a score in (0, 1].
 * Prefers: consecutive matches, matches at word boundaries, shorter targets.
 * E.g. "nte" in "netease" → matches n(0) t(2) e(3), score > 0
 */
function subsequenceScore(query: string, target: string): number {
  const qLen = query.length
  const tLen = target.length
  if (qLen === 0 || tLen === 0 || qLen > tLen) return 0

  let qi = 0
  let consecutive = 0
  let maxConsecutive = 0

  for (let ti = 0; ti < tLen && qi < qLen; ti++) {
    if (target[ti] === query[qi]) {
      qi++
      consecutive++
      if (consecutive > maxConsecutive) maxConsecutive = consecutive
    } else {
      consecutive = 0
    }
  }

  if (qi < qLen) return 0 // not a subsequence

  // Score: ratio of matched chars + bonus for consecutive runs + penalty for target length
  const coverage = qLen / tLen
  const consecutiveBonus = maxConsecutive / qLen
  return coverage * 0.5 + consecutiveBonus * 0.5
}

/** Exclusive UTF-8/BINARY upper bound; unlike a U+FFFF suffix, includes astral continuations. */
function prefixSuccessor(prefix: string): string | null {
  const characters = Array.from(prefix)
  for (let index = characters.length - 1; index >= 0; index--) {
    const codePoint = characters[index].codePointAt(0)!
    if (codePoint < 0x10ffff) {
      return characters.slice(0, index).join('') + String.fromCodePoint(codePoint + 1)
    }
  }
  return null
}

/**
 * Neutralises SQLite LIKE metacharacters so user text is matched literally.
 * Callers must pair this with `ESCAPE ${SUBSEQUENCE_LIKE_ESCAPE_CHAR}`.
 */
function escapeLikeWildcards(value: string): string {
  return value.replace(
    SQLITE_LIKE_WILDCARD_REGEX,
    (match) => `${SUBSEQUENCE_LIKE_ESCAPE_CHAR}${match}`
  )
}

function buildSubsequenceLikePattern(query: string): string {
  let pattern = '%'
  for (const char of query) {
    pattern += escapeLikeWildcards(char)
    pattern += '%'
  }
  return pattern
}
