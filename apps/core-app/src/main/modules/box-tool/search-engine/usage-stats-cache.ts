import type * as schema from '../../../db/schema'
import type { UsageBehaviorRow } from '../../../db/utils'
import { performance } from 'node:perf_hooks'
import { createLogger } from '../../../utils/logger'

const usageStatsCacheLog = createLogger('UsageStatsCache')

const DEFAULT_BEHAVIOR_TTL_MS = 5 * 60 * 1000
const DEFAULT_BEHAVIOR_ABSENCE_TTL_MS = 60 * 1000

/**
 * Usage stats cache entry
 */
interface CacheEntry {
  /** null marks a key the database is known not to have — see markAbsent. */
  data: typeof schema.itemUsageStats.$inferSelect | null
  timestamp: number
}

interface BehaviorCacheEntry {
  /** null marks a key known to have no dated execution behavior inside the window. */
  data: UsageBehaviorRow | null
  timestamp: number
}

/**
 * LRU Cache for usage stats to optimize query performance
 */
export class UsageStatsCache {
  private cache = new Map<string, CacheEntry>()
  private behaviorCache = new Map<string, BehaviorCacheEntry>()
  private readonly maxSize: number
  private readonly ttl: number // Time to live in milliseconds

  /** Negative entries expire sooner than real rows; see markAbsent. */
  private readonly absenceTtl: number
  private readonly behaviorTtl: number
  private readonly behaviorAbsenceTtl: number

  /**
   * Bumped by `invalidate`/`clear`. A caller that read the database captures it before awaiting
   * and passes it back to `setBatch`; a write whose generation no longer matches is dropped.
   *
   * Without this, the read-modify-cache sequence raced the execute path: a batch read issued just
   * before a commit could land its now-stale rows AFTER `invalidate`, re-seeding the pre-execute
   * count with a fresh timestamp — the exact "cache refresh restored an old value" failure R2/AC3
   * forbids.
   */
  private generation = 0

  constructor(
    maxSize = 10000,
    ttl = 15 * 60 * 1000,
    absenceTtl = 30 * 1000,
    behaviorTtl = DEFAULT_BEHAVIOR_TTL_MS,
    behaviorAbsenceTtl = DEFAULT_BEHAVIOR_ABSENCE_TTL_MS
  ) {
    // 15 minutes default TTL
    this.maxSize = maxSize
    this.ttl = ttl
    this.absenceTtl = absenceTtl
    this.behaviorTtl = behaviorTtl
    this.behaviorAbsenceTtl = behaviorAbsenceTtl
  }

  /** The current invalidation generation; pass to `setBatch` to make a write conditional. */
  getGeneration(): number {
    return this.generation
  }

  /**
   * Generate cache key from sourceId and itemId
   */
  getKey(sourceId: string, itemId: string): string {
    return `${sourceId}:${itemId}`
  }

  /**
   * Get usage stats from cache
   */
  get(sourceId: string, itemId: string): typeof schema.itemUsageStats.$inferSelect | null {
    const key = this.getKey(sourceId, itemId)
    const entry = this.cache.get(key)

    if (!entry) {
      return null
    }

    // Check if entry is expired
    const now = Date.now()
    if (now - entry.timestamp > this.absenceTtlFor(entry)) {
      this.cache.delete(key)
      return null
    }

    // Move to end (LRU)
    this.cache.delete(key)
    this.cache.set(key, entry)

    return entry.data
  }

  /**
   * Batch get usage stats from cache
   */
  getBatch(
    keys: Array<{ sourceId: string; itemId: string }>
  ): Map<string, typeof schema.itemUsageStats.$inferSelect> {
    const result = new Map<string, typeof schema.itemUsageStats.$inferSelect>()
    const now = Date.now()
    const missingKeys: Array<{ sourceId: string; itemId: string }> = []

    for (const { sourceId, itemId } of keys) {
      const key = this.getKey(sourceId, itemId)
      const entry = this.cache.get(key)

      if (entry && now - entry.timestamp <= this.absenceTtlFor(entry)) {
        // A tombstone is a hit for "do not query again", but not a row to return.
        if (entry.data) result.set(key, entry.data)
        // Move to end (LRU)
        this.cache.delete(key)
        this.cache.set(key, entry)
      } else {
        if (entry) {
          // Remove expired entry
          this.cache.delete(key)
        }
        missingKeys.push({ sourceId, itemId })
      }
    }

    return result
  }

  /**
   * Set usage stats in cache
   */
  set(sourceId: string, itemId: string, data: typeof schema.itemUsageStats.$inferSelect): void {
    const key = this.getKey(sourceId, itemId)
    const entry: CacheEntry = {
      data,
      timestamp: Date.now()
    }

    // If cache is full, remove oldest entry
    if (this.cache.size >= this.maxSize && !this.cache.has(key)) {
      const firstKey = this.cache.keys().next().value
      if (firstKey) {
        this.cache.delete(firstKey)
      }
    }

    // Remove existing entry if present, then add to end
    this.cache.delete(key)
    this.cache.set(key, entry)
  }

  /**
   * Batch set usage stats, optionally conditional on the generation captured before the read.
   *
   * When `generation` is provided and no longer current, every entry is dropped: an invalidation
   * (typically an accepted execute) happened while this batch was in flight, so the rows describe
   * a state that no longer holds.
   */
  setBatch(stats: (typeof schema.itemUsageStats.$inferSelect)[], generation?: number): void {
    if (generation !== undefined && generation !== this.generation) return
    for (const stat of stats) {
      this.set(stat.sourceId, stat.itemId, stat)
    }
  }

  /**
   * Records that the database has no row for these keys.
   *
   * Without this, a search returning items the user has never executed re-queried every one of
   * them on every debounced keystroke — a batch of misses that returns zero rows, on the
   * interactive path (#658).
   *
   * Held for a shorter window than a real row: an absent key becomes present the first time the
   * user runs the item, and although executeItem invalidates the key directly, the short TTL keeps
   * the damage bounded if any future writer forgets to.
   */
  markAbsent(keys: Array<{ sourceId: string; itemId: string }>): void {
    const timestamp = Date.now()

    for (const { sourceId, itemId } of keys) {
      const key = this.getKey(sourceId, itemId)
      if (this.cache.size >= this.maxSize && !this.cache.has(key)) {
        const firstKey = this.cache.keys().next().value
        if (firstKey) this.cache.delete(firstKey)
      }
      this.cache.delete(key)
      this.cache.set(key, { data: null, timestamp })
    }
  }

  /** Whether this key is cached as known-absent and still inside the negative TTL. */
  isKnownAbsent(sourceId: string, itemId: string): boolean {
    const entry = this.cache.get(this.getKey(sourceId, itemId))
    if (!entry || entry.data !== null) return false
    return Date.now() - entry.timestamp <= this.absenceTtl
  }

  private absenceTtlFor(entry: CacheEntry): number {
    return entry.data === null ? this.absenceTtl : this.ttl
  }

  private behaviorTtlFor(entry: BehaviorCacheEntry): number {
    if (!entry.data || (entry.data.executeCount <= 0 && entry.data.executeCount30 <= 0)) {
      return this.behaviorAbsenceTtl
    }
    return this.behaviorTtl
  }

  private writeBehaviorEntry(key: string, data: UsageBehaviorRow | null, timestamp: number): void {
    if (this.behaviorCache.size >= this.maxSize && !this.behaviorCache.has(key)) {
      const oldest = this.behaviorCache.keys().next().value
      if (oldest !== undefined) {
        this.behaviorCache.delete(oldest)
      }
    }
    this.behaviorCache.delete(key)
    this.behaviorCache.set(key, { data, timestamp })
  }

  getBehaviorBatch(
    keys: ReadonlyArray<{ sourceId: string; itemId: string }>,
    now = Date.now()
  ): {
    hits: Map<string, UsageBehaviorRow>
    missingKeys: Array<{ sourceId: string; itemId: string }>
  } {
    const hits = new Map<string, UsageBehaviorRow>()
    const missingKeys: Array<{ sourceId: string; itemId: string }> = []
    const seenMissing = new Set<string>()

    for (const key of keys) {
      const composite = this.getKey(key.sourceId, key.itemId)
      const entry = this.behaviorCache.get(composite)
      if (entry) {
        const age = now - entry.timestamp
        if (age >= 0 && age <= this.behaviorTtlFor(entry)) {
          this.behaviorCache.delete(composite)
          this.behaviorCache.set(composite, entry)
          if (entry.data) {
            hits.set(composite, entry.data)
          }
          continue
        }
        this.behaviorCache.delete(composite)
      }

      if (!seenMissing.has(composite)) {
        seenMissing.add(composite)
        missingKeys.push({ sourceId: key.sourceId, itemId: key.itemId })
      }
    }

    return { hits, missingKeys }
  }

  setBehaviorBatch(rows: readonly UsageBehaviorRow[], generation?: number, now = Date.now()): void {
    if (generation !== undefined && generation !== this.generation) return
    for (const row of rows) {
      this.writeBehaviorEntry(this.getKey(row.sourceId, row.itemId), row, now)
    }
  }

  markBehaviorAbsent(
    keys: ReadonlyArray<{ sourceId: string; itemId: string }>,
    generation?: number,
    now = Date.now()
  ): void {
    if (generation !== undefined && generation !== this.generation) return
    for (const key of keys) {
      this.writeBehaviorEntry(this.getKey(key.sourceId, key.itemId), null, now)
    }
  }

  /**
   * Invalidate cache entry (both cumulative stats and dated behavior evidence)
   */
  invalidate(sourceId: string, itemId: string): void {
    const key = this.getKey(sourceId, itemId)
    this.cache.delete(key)
    this.behaviorCache.delete(key)
    this.generation += 1
  }

  /**
   * Clear all cache entries
   */
  clear(): void {
    this.cache.clear()
    this.behaviorCache.clear()
    this.generation += 1
  }

  /**
   * Get cache statistics
   */
  getStats(): {
    size: number
    maxSize: number
    hitRate: number
    hits: number
    misses: number
  } {
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hitRate: 0, // Will be calculated by caller if needed
      hits: 0, // Will be tracked by caller if needed
      misses: 0 // Will be tracked by caller if needed
    }
  }
}

/**
 * Cached wrapper for DbUtils.getUsageStatsBatch
 */
export async function getUsageStatsBatchCached(
  dbUtils: {
    getUsageStatsBatch: (
      keys: Array<{ sourceId: string; itemId: string }>
    ) => Promise<(typeof schema.itemUsageStats.$inferSelect)[]>
  },
  cache: UsageStatsCache,
  keys: Array<{ sourceId: string; itemId: string }>
): Promise<(typeof schema.itemUsageStats.$inferSelect)[]> {
  const start = performance.now()

  // Get cached entries
  const cached = cache.getBatch(keys)

  // Find missing keys
  // Keys the database is already known not to have are not misses — re-querying them is what made
  // a fresh result set cost a full round trip on every keystroke (#658).
  const missingKeys = keys.filter(
    ({ sourceId, itemId }) =>
      !cached.has(cache.getKey(sourceId, itemId)) && !cache.isKnownAbsent(sourceId, itemId)
  )

  // If all keys are cached, return immediately
  if (missingKeys.length === 0) {
    const result: (typeof schema.itemUsageStats.$inferSelect)[] = []
    for (const { sourceId, itemId } of keys) {
      const key = cache.getKey(sourceId, itemId)
      const stat = cached.get(key)
      if (stat) {
        result.push(stat)
      }
    }
    usageStatsCacheLog.debug('All stats retrieved from cache', {
      meta: { count: keys.length, durationMs: Math.round(performance.now() - start) }
    })
    return result
  }

  // Fetch missing keys from database
  const generation = cache.getGeneration()
  const dbResults = await dbUtils.getUsageStatsBatch(missingKeys)

  // Cache the results — dropped wholesale if an invalidation (an accepted execute) landed while
  // this read was in flight, so a stale batch can never re-seed the key that just changed.
  cache.setBatch(dbResults, generation)

  // And remember the ones it did not return, so the next keystroke does not ask again. Gated on
  // the same generation: an absent tombstone for a key that was just executed is the same stale
  // answer in negative form.
  const returned = new Set(dbResults.map((stat) => cache.getKey(stat.sourceId, stat.itemId)))
  if (generation === cache.getGeneration()) {
    cache.markAbsent(
      missingKeys.filter(({ sourceId, itemId }) => !returned.has(cache.getKey(sourceId, itemId)))
    )
  }

  // Combine cached and database results
  const resultMap = new Map<string, typeof schema.itemUsageStats.$inferSelect>()

  // Add cached entries
  for (const [key, value] of cached.entries()) {
    resultMap.set(key, value)
  }

  // Add database results
  for (const stat of dbResults) {
    const key = cache.getKey(stat.sourceId, stat.itemId)
    resultMap.set(key, stat)
  }

  // Return in the same order as requested keys
  const result: (typeof schema.itemUsageStats.$inferSelect)[] = []
  for (const { sourceId, itemId } of keys) {
    const key = cache.getKey(sourceId, itemId)
    const stat = resultMap.get(key)
    if (stat) {
      result.push(stat)
    }
  }

  const duration = performance.now() - start
  const cacheHitCount = cached.size
  const cacheMissCount = missingKeys.length
  usageStatsCacheLog.debug('Retrieved usage stats', {
    meta: {
      count: keys.length,
      cacheHitCount,
      cacheMissCount,
      durationMs: Math.round(duration)
    }
  })

  return result
}

/**
 * Cached wrapper for `DbUtils.getUsageBehaviorBatch`, backed by the unified `UsageStatsCache`
 * generation and LRU eviction lifecycle so execute invalidations drop both stats and behavior
 * atomically.
 */
export async function getUsageBehaviorBatchCached(
  dbUtils: {
    getUsageBehaviorBatch: (
      keys: Array<{ sourceId: string; itemId: string }>
    ) => Promise<UsageBehaviorRow[]>
  },
  cache: UsageStatsCache,
  keys: ReadonlyArray<{ sourceId: string; itemId: string }>
): Promise<Map<string, UsageBehaviorRow>> {
  if (keys.length === 0) return new Map()

  const { hits, missingKeys } = cache.getBehaviorBatch(keys)
  if (missingKeys.length === 0) {
    return hits
  }

  const generation = cache.getGeneration()
  const fetched = await dbUtils.getUsageBehaviorBatch(missingKeys)
  const fetchedAt = Date.now()
  const returnedKeys = new Set<string>()

  for (const row of fetched) {
    const composite = cache.getKey(row.sourceId, row.itemId)
    returnedKeys.add(composite)
    hits.set(composite, row)
  }

  if (generation === cache.getGeneration()) {
    cache.setBehaviorBatch(fetched, generation, fetchedAt)
    const absentKeys = missingKeys.filter(
      ({ sourceId, itemId }) => !returnedKeys.has(cache.getKey(sourceId, itemId))
    )
    if (absentKeys.length > 0) {
      cache.markBehaviorAbsent(absentKeys, generation, fetchedAt)
    }
  }

  return hits
}
