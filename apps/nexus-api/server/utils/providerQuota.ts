import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { createError } from 'h3'
import { readCloudflareBindings } from './cloudflare'
import { defineD1Schema, ensureD1Schema } from './d1Schema'
import { getProviderRegistryEntry } from './providerRegistryStore'

const PROVIDER_QUOTA_COUNTERS_TABLE = 'ai_provider_quota_counters'

const PROVIDER_QUOTA_SCHEMA = defineD1Schema('ai-provider-quota-v1', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${PROVIDER_QUOTA_COUNTERS_TABLE} (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    `CREATE INDEX IF NOT EXISTS idx_ai_provider_quota_expires
      ON ${PROVIDER_QUOTA_COUNTERS_TABLE}(expires_at)`,
  ],
})

export interface ProviderQuotaConfig {
  requestsPerMinute?: number | null
  requestsPerDay?: number | null
  tokensPerDay?: number | null
}

export interface ProviderQuotaCheckOptions {
  /** Estimated tokens to reserve/check against `tokensPerDay`. Defaults to 0. */
  estimatedTokens?: number
  /**
   * When true (default), backing-store errors reject with HTTP 503
   * `INTELLIGENCE_PROVIDER_QUOTA_BACKEND_UNAVAILABLE` instead of silently failing open.
   */
  failClosed?: boolean
  /** Optional clock override for deterministic tests. */
  nowMs?: number
}

export type ProviderQuotaErrorCode
  = | 'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED'
    | 'INTELLIGENCE_PROVIDER_TOKEN_QUOTA_EXCEEDED'
    | 'INTELLIGENCE_PROVIDER_QUOTA_BACKEND_UNAVAILABLE'

export interface AtomicCounterConsumeResult {
  allowed: boolean
  count: number
}

/**
 * Tracks bucket keys atomically claimed by `assertIntelligenceProviderQuota` within the same
 * request `H3Event`, so an immediate `recordIntelligenceProviderRequest(event, providerId)`
 * does not double-count the same request while still recording post-response tokens.
 */
const requestClaimedBuckets = new WeakMap<H3Event, Set<string>>()

function markBucketClaimedForEvent(event: H3Event, bucketKey: string): void {
  let claimed = requestClaimedBuckets.get(event)
  if (!claimed) {
    claimed = new Set<string>()
    requestClaimedBuckets.set(event, claimed)
  }
  claimed.add(bucketKey)
}

function consumeEventClaimedBucket(event: H3Event, bucketKey: string): boolean {
  const claimed = requestClaimedBuckets.get(event)
  if (!claimed || !claimed.has(bucketKey))
    return false
  claimed.delete(bucketKey)
  return true
}

function parsePositiveLimit(value: unknown): number | null {
  if (value == null)
    return null
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0)
    return null
  return Math.floor(num)
}

function resolveFailClosed(event: H3Event, options?: ProviderQuotaCheckOptions): boolean {
  if (typeof options?.failClosed === 'boolean')
    return options.failClosed
  const raw = readCloudflareBindings(event)?.AI_PROVIDER_QUOTA_FAIL_CLOSED
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'false' || normalized === '0' || normalized === 'no')
      return false
    if (normalized === 'true' || normalized === '1' || normalized === 'yes')
      return true
  }
  return true
}

export function extractProviderQuotaConfig(
  metadata: Record<string, unknown> | null | undefined,
): ProviderQuotaConfig {
  const raw = metadata?.quota
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return {}
  const record = raw as Record<string, unknown>
  return {
    requestsPerMinute: parsePositiveLimit(record.requestsPerMinute ?? record.rpm),
    requestsPerDay: parsePositiveLimit(record.requestsPerDay ?? record.rpd),
    tokensPerDay: parsePositiveLimit(record.tokensPerDay ?? record.tpd),
  }
}

function minuteBucketKey(providerId: string, nowMs: number): string {
  const minute = Math.floor(nowMs / 60_000)
  return `ai-quota:rpm:${providerId}:${minute}`
}

function dayBucketKey(providerId: string, kind: 'req' | 'tok', nowMs: number): string {
  const day = new Date(nowMs).toISOString().slice(0, 10)
  return `ai-quota:${kind}:${providerId}:${day}`
}

function createQuotaError(
  statusCode: 429 | 503,
  code: ProviderQuotaErrorCode,
  message: string,
) {
  const error = createError({
    statusCode,
    statusMessage: message,
    data: { code },
  }) as ReturnType<typeof createError> & { code: ProviderQuotaErrorCode }
  error.code = code
  return error
}

function createQuotaExceededError(
  code: 'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED' | 'INTELLIGENCE_PROVIDER_TOKEN_QUOTA_EXCEEDED',
  message: string,
) {
  return createQuotaError(429, code, message)
}

function createQuotaBackendUnavailableError(message: string) {
  return createQuotaError(503, 'INTELLIGENCE_PROVIDER_QUOTA_BACKEND_UNAVAILABLE', message)
}

async function ensureProviderQuotaSchema(db: D1Database): Promise<void> {
  await ensureD1Schema(db, PROVIDER_QUOTA_SCHEMA)
}

function resolveQuotaDurableObject(event: H3Event): DurableObjectNamespace | null {
  const candidate = readCloudflareBindings(event)?.AI_PROVIDER_QUOTA_DO
  if (candidate && typeof candidate.idFromName === 'function' && typeof candidate.get === 'function')
    return candidate
  return null
}

async function consumeViaDurableObject(
  ns: DurableObjectNamespace,
  input: {
    bucketKey: string
    delta: number
    limit: number | null
    ttlSeconds: number
    nowMs: number
  },
): Promise<AtomicCounterConsumeResult> {
  const stub = ns.get(ns.idFromName(input.bucketKey))
  const response = await stub.fetch('https://ai-provider-quota.internal/consume', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok && response.status !== 429) {
    throw new Error(`Durable Object quota counter failed with status ${response.status}`)
  }
  const payload = await response.json() as { allowed?: unknown, count?: unknown }
  return {
    allowed: response.status === 429 ? false : Boolean(payload.allowed),
    count: Number(payload.count ?? 0),
  }
}

async function compensateViaDurableObject(
  ns: DurableObjectNamespace,
  input: { bucketKey: string, delta: number, nowMs: number },
): Promise<void> {
  const stub = ns.get(ns.idFromName(input.bucketKey))
  await stub.fetch('https://ai-provider-quota.internal/compensate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
}

async function readViaDurableObject(
  ns: DurableObjectNamespace,
  bucketKey: string,
  nowMs: number,
): Promise<number> {
  const stub = ns.get(ns.idFromName(bucketKey))
  const response = await stub.fetch('https://ai-provider-quota.internal/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bucketKey, nowMs }),
  })
  if (!response.ok) {
    throw new Error(`Durable Object quota read failed with status ${response.status}`)
  }
  const payload = await response.json() as { count?: unknown }
  return Number(payload.count ?? 0)
}

/**
 * Atomically checks and increments a counter in D1 using a single conditional UPSERT statement.
 * Under concurrent Workers requests, SQLite executes the conflict check and increment atomically,
 * returning a row ONLY when the resulting count is `<= limit`.
 */
async function consumeViaD1AtomicUpsert(
  db: D1Database,
  input: {
    bucketKey: string
    delta: number
    limit: number | null
    ttlSeconds: number
    nowMs: number
  },
): Promise<AtomicCounterConsumeResult> {
  await ensureProviderQuotaSchema(db)
  const safeDelta = Math.max(0, Math.floor(input.delta))
  const expiresAt = input.nowMs + Math.max(1, Math.floor(input.ttlSeconds)) * 1000
  const updatedAt = new Date(input.nowMs).toISOString()

  if (input.limit !== null) {
    const safeLimit = Math.floor(input.limit)
    if (safeDelta > safeLimit) {
      const current = await readViaD1(db, input.bucketKey, input.nowMs)
      return { allowed: false, count: current }
    }
    const row = await db.prepare(`
      INSERT INTO ${PROVIDER_QUOTA_COUNTERS_TABLE} (bucket_key, count, expires_at, updated_at)
      VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(bucket_key) DO UPDATE SET
        count = CASE
          WHEN ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at <= ?5 THEN excluded.count
          ELSE ${PROVIDER_QUOTA_COUNTERS_TABLE}.count + excluded.count
        END,
        expires_at = CASE
          WHEN ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at <= ?5 THEN excluded.expires_at
          ELSE ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at
        END,
        updated_at = excluded.updated_at
      WHERE (CASE
        WHEN ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at <= ?5 THEN excluded.count
        ELSE ${PROVIDER_QUOTA_COUNTERS_TABLE}.count + excluded.count
      END) <= ?6
      RETURNING count
    `).bind(
      input.bucketKey,
      safeDelta,
      expiresAt,
      updatedAt,
      input.nowMs,
      safeLimit,
    ).first<{ count: number }>()

    if (!row) {
      const current = await readViaD1(db, input.bucketKey, input.nowMs)
      return { allowed: false, count: current }
    }
    return { allowed: true, count: Number(row.count) }
  }

  const row = await db.prepare(`
    INSERT INTO ${PROVIDER_QUOTA_COUNTERS_TABLE} (bucket_key, count, expires_at, updated_at)
    VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(bucket_key) DO UPDATE SET
      count = CASE
        WHEN ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at <= ?5 THEN excluded.count
        ELSE ${PROVIDER_QUOTA_COUNTERS_TABLE}.count + excluded.count
      END,
      expires_at = CASE
        WHEN ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at <= ?5 THEN excluded.expires_at
        ELSE ${PROVIDER_QUOTA_COUNTERS_TABLE}.expires_at
      END,
      updated_at = excluded.updated_at
    RETURNING count
  `).bind(
    input.bucketKey,
    safeDelta,
    expiresAt,
    updatedAt,
    input.nowMs,
  ).first<{ count: number }>()

  return { allowed: true, count: Number(row?.count ?? safeDelta) }
}

async function compensateViaD1(
  db: D1Database,
  input: { bucketKey: string, delta: number, nowMs: number },
): Promise<void> {
  await ensureProviderQuotaSchema(db)
  const safeDelta = Math.max(0, Math.floor(input.delta))
  if (safeDelta <= 0)
    return
  await db.prepare(`
    UPDATE ${PROVIDER_QUOTA_COUNTERS_TABLE}
    SET count = MAX(0, count - ?2), updated_at = ?3
    WHERE bucket_key = ?1 AND expires_at > ?4
  `).bind(
    input.bucketKey,
    safeDelta,
    new Date(input.nowMs).toISOString(),
    input.nowMs,
  ).run()
}

async function readViaD1(
  db: D1Database,
  bucketKey: string,
  nowMs: number,
): Promise<number> {
  await ensureProviderQuotaSchema(db)
  const row = await db.prepare(`
    SELECT count
    FROM ${PROVIDER_QUOTA_COUNTERS_TABLE}
    WHERE bucket_key = ?1 AND expires_at > ?2
    LIMIT 1
  `).bind(bucketKey, nowMs).first<{ count?: number }>()
  return Number(row?.count ?? 0)
}

async function atomicConsumeBucket(
  event: H3Event,
  input: {
    bucketKey: string
    delta: number
    limit: number | null
    ttlSeconds: number
    nowMs: number
  },
  failClosed: boolean,
): Promise<AtomicCounterConsumeResult> {
  const durableObject = resolveQuotaDurableObject(event)
  if (durableObject) {
    try {
      return await consumeViaDurableObject(durableObject, input)
    }
    catch (error) {
      if (failClosed) {
        throw createQuotaBackendUnavailableError(
          'Provider quota Durable Object store is unavailable.',
        )
      }
      console.warn('[providerQuota] Durable Object counter failed in fail-open mode:', error)
      return { allowed: true, count: 0 }
    }
  }

  const db = readCloudflareBindings(event)?.DB
  if (!db) {
    if (failClosed) {
      throw createQuotaBackendUnavailableError('Provider quota D1 database is unavailable.')
    }
    return { allowed: true, count: 0 }
  }

  try {
    return await consumeViaD1AtomicUpsert(db, input)
  }
  catch (error) {
    if (failClosed) {
      throw createQuotaBackendUnavailableError('Provider quota D1 store failed.')
    }
    console.warn('[providerQuota] D1 atomic quota counter failed in fail-open mode:', error)
    return { allowed: true, count: 0 }
  }
}

async function compensateBucket(
  event: H3Event,
  input: { bucketKey: string, delta: number, nowMs: number },
): Promise<void> {
  const durableObject = resolveQuotaDurableObject(event)
  if (durableObject) {
    try {
      await compensateViaDurableObject(durableObject, input)
    }
    catch (error) {
      console.warn('[providerQuota] Durable Object compensation failed:', error)
    }
    return
  }

  const db = readCloudflareBindings(event)?.DB
  if (!db)
    return
  try {
    await compensateViaD1(db, input)
  }
  catch (error) {
    console.warn('[providerQuota] D1 compensation failed:', error)
  }
}

export async function readProviderQuotaCounter(
  event: H3Event,
  bucketKey: string,
  options?: Pick<ProviderQuotaCheckOptions, 'failClosed' | 'nowMs'>,
): Promise<number> {
  const nowMs = options?.nowMs ?? Date.now()
  const failClosed = resolveFailClosed(event, options)

  const durableObject = resolveQuotaDurableObject(event)
  if (durableObject) {
    try {
      return await readViaDurableObject(durableObject, bucketKey, nowMs)
    }
    catch (error) {
      if (failClosed) {
        throw createQuotaBackendUnavailableError(
          'Provider quota Durable Object store is unavailable.',
        )
      }
      console.warn('[providerQuota] Durable Object read failed in fail-open mode:', error)
      return 0
    }
  }

  const db = readCloudflareBindings(event)?.DB
  if (!db) {
    if (failClosed) {
      throw createQuotaBackendUnavailableError('Provider quota D1 database is unavailable.')
    }
    return 0
  }

  try {
    return await readViaD1(db, bucketKey, nowMs)
  }
  catch (error) {
    if (failClosed) {
      throw createQuotaBackendUnavailableError('Provider quota D1 store failed.')
    }
    console.warn('[providerQuota] D1 read failed in fail-open mode:', error)
    return 0
  }
}

/**
 * Atomically enforces cohesive quota limits stored on `provider_registry.metadata.quota`.
 * Uses single-statement conditional D1 UPSERT (or Durable Object when bound) so concurrent
 * bursts never exceed `requestsPerMinute`, `requestsPerDay`, or `tokensPerDay`.
 */
export async function assertIntelligenceProviderQuota(
  event: H3Event,
  providerId: string,
  _channel?: string,
  options?: ProviderQuotaCheckOptions,
): Promise<void> {
  const db = readCloudflareBindings(event)?.DB
  const durableObject = resolveQuotaDurableObject(event)
  const failClosed = resolveFailClosed(event, options)

  if (!db && !durableObject) {
    if (failClosed && options?.failClosed === true) {
      throw createQuotaBackendUnavailableError('Provider quota backing store is unavailable.')
    }
    return
  }

  const provider = db
    ? await getProviderRegistryEntry(event, providerId).catch(() => null)
    : null
  if (!provider)
    return

  const quota = extractProviderQuotaConfig(provider.metadata)
  const nowMs = options?.nowMs ?? Date.now()
  const estimatedTokens = Math.max(0, Math.floor(options?.estimatedTokens ?? 0))

  // Check token quota first before claiming request slots so over-token calls never burn RPM/RPD.
  if (quota.tokensPerDay) {
    const tokKey = dayBucketKey(provider.id, 'tok', nowMs)
    if (estimatedTokens > 0) {
      const tokRes = await atomicConsumeBucket(
        event,
        {
          bucketKey: tokKey,
          delta: estimatedTokens,
          limit: quota.tokensPerDay,
          ttlSeconds: 86400 + 3600,
          nowMs,
        },
        failClosed,
      )
      if (!tokRes.allowed) {
        throw createQuotaExceededError(
          'INTELLIGENCE_PROVIDER_TOKEN_QUOTA_EXCEEDED',
          `Provider ${provider.displayName} exceeded its daily token quota.`,
        )
      }
    }
    else {
      const usedTokens = await readProviderQuotaCounter(event, tokKey, { failClosed, nowMs })
      if (usedTokens >= quota.tokensPerDay) {
        throw createQuotaExceededError(
          'INTELLIGENCE_PROVIDER_TOKEN_QUOTA_EXCEEDED',
          `Provider ${provider.displayName} exceeded its daily token quota.`,
        )
      }
    }
  }

  let claimedRpmKey: string | null = null

  if (quota.requestsPerMinute) {
    const rpmKey = minuteBucketKey(provider.id, nowMs)
    const rpmRes = await atomicConsumeBucket(
      event,
      {
        bucketKey: rpmKey,
        delta: 1,
        limit: quota.requestsPerMinute,
        ttlSeconds: 120,
        nowMs,
      },
      failClosed,
    )
    if (!rpmRes.allowed) {
      throw createQuotaExceededError(
        'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED',
        `Provider ${provider.displayName} exceeded its per-minute request quota.`,
      )
    }
    claimedRpmKey = rpmKey
    markBucketClaimedForEvent(event, rpmKey)
  }

  if (quota.requestsPerDay) {
    const rpdKey = dayBucketKey(provider.id, 'req', nowMs)
    const rpdRes = await atomicConsumeBucket(
      event,
      {
        bucketKey: rpdKey,
        delta: 1,
        limit: quota.requestsPerDay,
        ttlSeconds: 86400 + 3600,
        nowMs,
      },
      failClosed,
    )
    if (!rpdRes.allowed) {
      if (claimedRpmKey) {
        consumeEventClaimedBucket(event, claimedRpmKey)
        await compensateBucket(event, { bucketKey: claimedRpmKey, delta: 1, nowMs })
      }
      throw createQuotaExceededError(
        'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED',
        `Provider ${provider.displayName} exceeded its daily request quota.`,
      )
    }
    markBucketClaimedForEvent(event, rpdKey)
  }
}

export async function recordIntelligenceProviderRequest(
  event: H3Event,
  providerId: string,
  _channel?: string,
  tokens = 0,
  options?: Pick<ProviderQuotaCheckOptions, 'failClosed' | 'nowMs'>,
): Promise<void> {
  const db = readCloudflareBindings(event)?.DB
  const durableObject = resolveQuotaDurableObject(event)
  if (!db && !durableObject) {
    if (options?.failClosed === true) {
      throw createQuotaBackendUnavailableError('Provider quota backing store is unavailable.')
    }
    return
  }

  const nowMs = options?.nowMs ?? Date.now()
  const failClosed = resolveFailClosed(event, options)
  const rpmKey = minuteBucketKey(providerId, nowMs)
  const rpdKey = dayBucketKey(providerId, 'req', nowMs)
  const tasks: Array<Promise<unknown>> = []

  // Skip buckets already atomically claimed during `assertIntelligenceProviderQuota` on this event.
  if (!consumeEventClaimedBucket(event, rpmKey)) {
    tasks.push(
      atomicConsumeBucket(
        event,
        { bucketKey: rpmKey, delta: 1, limit: null, ttlSeconds: 120, nowMs },
        failClosed,
      ),
    )
  }
  if (!consumeEventClaimedBucket(event, rpdKey)) {
    tasks.push(
      atomicConsumeBucket(
        event,
        { bucketKey: rpdKey, delta: 1, limit: null, ttlSeconds: 86400 + 3600, nowMs },
        failClosed,
      ),
    )
  }
  if (tokens > 0) {
    const tokKey = dayBucketKey(providerId, 'tok', nowMs)
    tasks.push(
      atomicConsumeBucket(
        event,
        { bucketKey: tokKey, delta: Math.floor(tokens), limit: null, ttlSeconds: 86400 + 3600, nowMs },
        failClosed,
      ),
    )
  }

  if (tasks.length > 0) {
    await Promise.all(tasks)
  }
}

/**
 * Kept as a backwards-compatible test helper. Atomic counters live in D1 / Durable Objects
 * with zero isolate-local memory fallback.
 */
export function clearProviderQuotaMemoryForTest(): void {
  // No-op: volatile isolate memory counters have been eliminated.
}
