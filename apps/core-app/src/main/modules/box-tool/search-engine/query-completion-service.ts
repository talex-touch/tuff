import type { TuffItem } from '@talex-touch/utils'
import type { DbUtils } from '../../../db/utils'
import { desc, sql } from 'drizzle-orm'
import * as schema from '../../../db/schema'
import { scheduleDbWrite } from '../../../db/db-write'
import { createLogger } from '../../../utils/logger'

const log = createLogger('QueryCompletionService')
const MIN_COMPLETION_QUERY_LENGTH = 2

/**
 * Upper bound on rows pulled into JS for scoring. The final ranking is computed
 * in JS (frequency x recency x match quality), so the SQL LIMIT cannot simply be
 * `limit` — that would hand the JS sort a different candidate set than the one it
 * is meant to rank. The scan is ordered by the terms that dominate the score so
 * the strongest candidates fall inside the window.
 */
const COMPLETION_SCAN_LIMIT = 200
const PREFIX_CACHE_MAX_SIZE = 500
const PREFIX_CACHE_TTL_MS = 5 * 60 * 1_000
const WARM_SNAPSHOT_MAX_ROWS = 5_000

interface CachedCompletionRow {
  prefix: string
  sourceId: string
  itemId: string
  completionCount: number
  lastCompleted: Date
  avgQueryLength: number
}

interface PrefixCacheEntry {
  rows: CachedCompletionRow[]
  scanLimit: number
  truncated: boolean
  cachedAt: number
}

/**
 * Exclusive UTF-8/BINARY upper bound for B-Tree prefix range scans (`prefix >= p AND prefix < succ(p)`).
 * Increments the last non-max Unicode scalar value and skips the UTF-16 surrogate gap (0xD800-0xDFFF)
 * so UTF-8 encoding never receives an invalid lone surrogate.
 */
export function computePrefixSuccessor(prefix: string): string | null {
  const characters = Array.from(prefix)
  for (let index = characters.length - 1; index >= 0; index -= 1) {
    const codePoint = characters[index].codePointAt(0)!
    if (codePoint < 0x10ffff) {
      const nextCodePoint = codePoint === 0xd7ff ? 0xe000 : codePoint + 1
      return characters.slice(0, index).join('') + String.fromCodePoint(nextCodePoint)
    }
  }
  return null
}

function comparePrefixBinary(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function lowerBoundByPrefix(rows: readonly CachedCompletionRow[], target: string): number {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].prefix < target) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export interface CompletionSuggestion {
  sourceId: string
  itemId: string
  prefix: string
  completionCount: number
  lastCompleted: Date
  score: number
}

/**
 * Service for tracking query prefixes and executed items to enable smart auto-completion
 * Records search query → execute action associations for intelligent suggestions
 */
export class QueryCompletionService {
  private stats = {
    totalRecorded: 0,
    totalInjected: 0,
    avgRecordTime: 0,
    avgInjectTime: 0
  }

  /** Per-prefix bounded LRU cache for zero-SQLite repeat and refined keystrokes. */
  private readonly prefixCache = new Map<string, PrefixCacheEntry>()
  /** Optional startup-warmed sorted table snapshot for zero-SQLite reads even on first keystroke. */
  private warmRows: CachedCompletionRow[] | null = null
  private warmComplete = false
  private warmupPromise: Promise<void> | null = null
  private cacheGeneration = 0

  constructor(private dbUtils: DbUtils) {}

  /** Normalize query prefix: lowercase, trim, max 20 chars */
  private normalizePrefix(query: string): string {
    return query.toLowerCase().trim().slice(0, 20)
  }

  /**
   * Warm the in-memory completion snapshot off the keystroke hot path so `injectCompletionWeights`
   * serves suggestions purely from RAM (<0.1ms, zero main-thread SQLite reads).
   */
  async warmup(): Promise<void> {
    if (this.warmRows !== null) return
    if (this.warmupPromise) return this.warmupPromise

    const generation = this.cacheGeneration
    const task = (async () => {
      try {
        const db = this.dbUtils.getDb()
        const rows = await db
          .select()
          .from(schema.queryCompletions)
          .orderBy(
            desc(schema.queryCompletions.completionCount),
            desc(schema.queryCompletions.lastCompleted)
          )
          .limit(WARM_SNAPSHOT_MAX_ROWS)
          .all()

        if (generation !== this.cacheGeneration) return

        if (rows.length >= WARM_SNAPSHOT_MAX_ROWS) {
          this.warmRows = null
          this.warmComplete = false
          return
        }

        const normalized: CachedCompletionRow[] = rows.map((record) => ({
          prefix: record.prefix,
          sourceId: record.sourceId,
          itemId: record.itemId,
          completionCount: record.completionCount,
          lastCompleted: record.lastCompleted,
          avgQueryLength: record.avgQueryLength
        }))
        normalized.sort((a, b) => comparePrefixBinary(a.prefix, b.prefix))
        this.warmRows = normalized
        this.warmComplete = true
      } catch (error) {
        log.warn('Failed to warm query completion cache', { error })
      }
    })().finally(() => {
      if (this.warmupPromise === task) {
        this.warmupPromise = null
      }
    })

    this.warmupPromise = task
    return task
  }

  /** Invalidate all in-memory completion caches (e.g. after retention cleanup or index reset). */
  invalidateCache(): void {
    this.cacheGeneration += 1
    this.prefixCache.clear()
    this.warmRows = null
    this.warmComplete = false
  }

  private upsertWarmRow(row: CachedCompletionRow): void {
    if (!this.warmRows || !this.warmComplete) return
    const start = lowerBoundByPrefix(this.warmRows, row.prefix)
    for (let index = start; index < this.warmRows.length; index += 1) {
      const existing = this.warmRows[index]
      if (existing.prefix !== row.prefix) break
      if (existing.sourceId === row.sourceId && existing.itemId === row.itemId) {
        this.warmRows[index] = row
        return
      }
    }
    if (this.warmRows.length >= WARM_SNAPSHOT_MAX_ROWS) {
      this.warmRows = null
      this.warmComplete = false
      return
    }
    this.warmRows.splice(start, 0, row)
  }

  private invalidateCachedPrefixesFor(recordedPrefix: string): void {
    for (const cachedPrefix of Array.from(this.prefixCache.keys())) {
      if (recordedPrefix.startsWith(cachedPrefix)) {
        this.prefixCache.delete(cachedPrefix)
      }
    }
  }

  private getFromPrefixCache(
    prefix: string,
    requiredScanLimit: number,
    now: number
  ): CachedCompletionRow[] | null {
    const exact = this.prefixCache.get(prefix)
    if (exact) {
      const age = now - exact.cachedAt
      if (age >= 0 && age <= PREFIX_CACHE_TTL_MS) {
        if (!exact.truncated || requiredScanLimit <= exact.scanLimit) {
          this.prefixCache.delete(prefix)
          this.prefixCache.set(prefix, exact)
          return exact.rows
        }
      } else {
        this.prefixCache.delete(prefix)
      }
    }

    // If a shorter prefix was cached completely (not truncated at scan cap), every row matching
    // this longer prefix is already contained in that shorter prefix's cached set.
    for (let len = prefix.length - 1; len >= MIN_COMPLETION_QUERY_LENGTH; len -= 1) {
      const parentPrefix = prefix.slice(0, len)
      const parent = this.prefixCache.get(parentPrefix)
      if (!parent) continue
      const age = now - parent.cachedAt
      if (age < 0 || age > PREFIX_CACHE_TTL_MS) {
        this.prefixCache.delete(parentPrefix)
        continue
      }
      if (parent.truncated) continue

      const filtered = parent.rows.filter((row) => row.prefix.startsWith(prefix))
      this.setPrefixCache(prefix, {
        rows: filtered,
        scanLimit: requiredScanLimit,
        truncated: false,
        cachedAt: now
      })
      return filtered
    }

    return null
  }

  private setPrefixCache(prefix: string, entry: PrefixCacheEntry): void {
    if (this.prefixCache.size >= PREFIX_CACHE_MAX_SIZE && !this.prefixCache.has(prefix)) {
      const oldest = this.prefixCache.keys().next().value
      if (oldest !== undefined) {
        this.prefixCache.delete(oldest)
      }
    }
    this.prefixCache.delete(prefix)
    this.prefixCache.set(prefix, entry)
  }

  private queryWarmSnapshot(prefix: string): CachedCompletionRow[] | null {
    if (!this.warmRows || !this.warmComplete) return null
    const start = lowerBoundByPrefix(this.warmRows, prefix)
    if (start >= this.warmRows.length) return []
    const matched: CachedCompletionRow[] = []
    for (let index = start; index < this.warmRows.length; index += 1) {
      const row = this.warmRows[index]
      if (!row.prefix.startsWith(prefix)) break
      matched.push(row)
    }
    return matched
  }

  private scoreRows(
    rows: readonly CachedCompletionRow[],
    prefix: string,
    limit: number,
    now: number
  ): CompletionSuggestion[] {
    if (rows.length === 0) return []

    const suggestions = rows.map((record) => {
      let score = record.completionCount * 10

      const daysSinceLastUsed = (now - record.lastCompleted.getTime()) / (1000 * 3600 * 24)
      const recencyFactor = Math.exp(-0.05 * daysSinceLastUsed)
      score *= recencyFactor

      const denominator =
        record.avgQueryLength > 0 ? record.avgQueryLength : Math.max(prefix.length, 1)
      const matchQuality = prefix.length / denominator
      score *= 1 + matchQuality * 0.5

      return {
        sourceId: record.sourceId,
        itemId: record.itemId,
        prefix: record.prefix,
        completionCount: record.completionCount,
        lastCompleted: record.lastCompleted,
        score
      }
    })

    return suggestions.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  /** Record a query completion when user executes an item after search */
  async recordCompletion(query: string, item: TuffItem): Promise<void> {
    if (!query || !item.id) return

    const start = performance.now()
    const db = this.dbUtils.getDb()
    const prefix = this.normalizePrefix(query)
    const queryLength = query.length
    const label = 'query-completions.record'

    try {
      let updatedRow: CachedCompletionRow | null = null
      await scheduleDbWrite(label, async () => {
        const existing = await db
          .select()
          .from(schema.queryCompletions)
          .where(
            sql`${schema.queryCompletions.prefix} = ${prefix}
                  AND ${schema.queryCompletions.sourceId} = ${item.source.id}
                  AND ${schema.queryCompletions.itemId} = ${item.id}`
          )
          .get()

        const nowDate = new Date()
        if (existing) {
          const newCount = existing.completionCount + 1
          const newAvgLength =
            (existing.avgQueryLength * existing.completionCount + queryLength) / newCount

          await db
            .update(schema.queryCompletions)
            .set({
              completionCount: newCount,
              lastCompleted: nowDate,
              avgQueryLength: newAvgLength
            })
            .where(sql`id = ${existing.id}`)

          updatedRow = {
            prefix,
            sourceId: item.source.id,
            itemId: item.id,
            completionCount: newCount,
            lastCompleted: nowDate,
            avgQueryLength: newAvgLength
          }
          return
        }

        await db.insert(schema.queryCompletions).values({
          prefix,
          sourceId: item.source.id,
          itemId: item.id,
          completionCount: 1,
          lastCompleted: nowDate,
          avgQueryLength: queryLength,
          createdAt: nowDate
        })

        updatedRow = {
          prefix,
          sourceId: item.source.id,
          itemId: item.id,
          completionCount: 1,
          lastCompleted: nowDate,
          avgQueryLength: queryLength
        }
      })

      this.cacheGeneration += 1
      if (updatedRow) {
        this.upsertWarmRow(updatedRow)
      }
      this.invalidateCachedPrefixesFor(prefix)

      const duration = performance.now() - start
      this.stats.totalRecorded++
      this.stats.avgRecordTime =
        (this.stats.avgRecordTime * (this.stats.totalRecorded - 1) + duration) /
        this.stats.totalRecorded

      log.debug('Recorded completion', {
        meta: { prefix, itemId: item.id, sourceId: item.source.id }
      })
    } catch (error) {
      log.error('Failed to record completion', { error })
    }
  }

  /** Get completion suggestions for a query prefix, sorted by frequency and recency */
  async getSuggestions(query: string, limit = 10): Promise<CompletionSuggestion[]> {
    if (!query || query.trim().length < MIN_COMPLETION_QUERY_LENGTH) return []

    const timer = log.time('getSuggestions')
    const prefix = this.normalizePrefix(query)
    const now = Date.now()
    const scanLimit = Math.max(limit, COMPLETION_SCAN_LIMIT)

    try {
      const warmMatches = this.queryWarmSnapshot(prefix)
      if (warmMatches !== null) {
        timer.end('debug', { level: 'debug' })
        return this.scoreRows(warmMatches, prefix, limit, now)
      }

      const cachedRows = this.getFromPrefixCache(prefix, scanLimit, now)
      if (cachedRows !== null) {
        timer.end('debug', { level: 'debug' })
        return this.scoreRows(cachedRows, prefix, limit, now)
      }

      const db = this.dbUtils.getDb()
      const generation = this.cacheGeneration
      const upperBound = computePrefixSuccessor(prefix)

      // B-Tree index-friendly binary range scan (`prefix >= ? AND prefix < ?`) instead of LIKE.
      // Treats `%`, `_`, `\` literally by construction and remains bounded by `scanLimit` (#664).
      const prefixCondition =
        upperBound !== null
          ? sql`${schema.queryCompletions.prefix} >= ${prefix} AND ${schema.queryCompletions.prefix} < ${upperBound}`
          : sql`${schema.queryCompletions.prefix} >= ${prefix}`

      const results = await db
        .select()
        .from(schema.queryCompletions)
        .where(prefixCondition)
        .orderBy(
          desc(schema.queryCompletions.completionCount),
          desc(schema.queryCompletions.lastCompleted)
        )
        .limit(scanLimit)
        .all()

      const rows: CachedCompletionRow[] = results.map((record) => ({
        prefix: record.prefix,
        sourceId: record.sourceId,
        itemId: record.itemId,
        completionCount: record.completionCount,
        lastCompleted: record.lastCompleted,
        avgQueryLength: record.avgQueryLength
      }))

      if (generation === this.cacheGeneration) {
        this.setPrefixCache(prefix, {
          rows,
          scanLimit,
          truncated: rows.length >= scanLimit,
          cachedAt: now
        })
      }

      if (rows.length === 0) {
        timer.end('debug', {
          level: 'debug'
        })
        return []
      }

      timer.end('debug', {
        level: 'debug'
      })
      return this.scoreRows(rows, prefix, limit, now)
    } catch (error) {
      log.error('Failed to get suggestions', { error })
      return []
    }
  }

  /** Inject completion weights into search results based on historical completion data */
  async injectCompletionWeights(query: string, items: TuffItem[]): Promise<void> {
    if (!query || query.trim().length < MIN_COMPLETION_QUERY_LENGTH || items.length === 0) return

    const start = performance.now()

    try {
      const suggestions = await this.getSuggestions(query, 50)
      if (suggestions.length === 0) return

      const suggestionMap = new Map(suggestions.map((s) => [`${s.sourceId}:${s.itemId}`, s]))

      let injectedCount = 0
      for (const item of items) {
        const key = `${item.source.id}:${item.id}`
        const suggestion = suggestionMap.get(key)

        if (suggestion) {
          if (!item.meta) item.meta = {}

          // The ranker (tuff-sorter) reads this to apply a bounded match boost.
          // Do NOT mutate item.scoring.match here: tuff-sorter recomputes the
          // match score from scratch and never reads scoring.match, so writing
          // it had no effect on ranking.
          item.meta.completion = {
            count: suggestion.completionCount,
            lastCompleted: suggestion.lastCompleted.toISOString(),
            score: suggestion.score
          }

          injectedCount++
        }
      }

      const duration = performance.now() - start
      this.stats.totalInjected++
      this.stats.avgInjectTime =
        (this.stats.avgInjectTime * (this.stats.totalInjected - 1) + duration) /
        this.stats.totalInjected

      log.debug('Injected completion weights', {
        meta: { injectedCount, totalSuggestions: suggestions.length }
      })
    } catch (error) {
      log.error('Failed to inject completion weights', { error })
    }
  }

  getStats() {
    return { ...this.stats }
  }
}
