import type { D1Database, D1PreparedStatement, D1Result, R2Bucket } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { readCloudflareBindings, resolveObjectBucket } from './cloudflare'
import { getDevice, prepareActiveDeviceCount, readDeviceId, readDeviceMetadata, touchDevice } from './authStore'
import { generatePasswordSalt, hashPassword, verifyPassword } from './authCrypto'
import { createSyncError } from './syncErrors'
import type { SubscriptionPlan } from './subscriptionStore'
import { getUserSubscription } from './subscriptionStore'
import { deleteStorageObject, putStorageObject, type StorageObjectMemory } from './storageObjectStore'
import { defineD1Schema, ensureD1Schema } from './d1Schema'

const SYNC_ITEMS_TABLE = 'sync_items_v1'
const SYNC_OPLOG_TABLE = 'sync_oplog_v1'
const SYNC_BLOBS_TABLE = 'sync_blobs_v1'
const SYNC_KEYRINGS_TABLE = 'sync_keyrings_v1'
const SYNC_QUOTAS_TABLE = 'sync_quotas_v1'
const SYNC_BLOB_CHUNKS_TABLE = 'sync_blob_chunks_v1'
const SYNC_BLOB_CHUNK_REFS_TABLE = 'sync_blob_chunk_refs_v1'
const SYNC_BLOB_UPLOAD_SESSIONS_TABLE = 'sync_blob_upload_sessions_v1'
const SYNC_BLOB_UPLOAD_REFS_TABLE = 'sync_blob_upload_refs_v1'
const SYNC_SESSIONS_TABLE = 'sync_sessions_v1'

export interface SyncQuotaLimits {
  storage_limit_bytes: number
  object_limit: number
  item_limit: number
  device_limit: number
}

const DEFAULT_QUOTAS: SyncQuotaLimits = {
  storage_limit_bytes: 1 * 1024 * 1024,
  object_limit: 50_000,
  item_limit: 1 * 1024 * 1024,
  device_limit: 3,
}

/**
 * Per-plan Cloud Sync quota matrix across all 5 `SubscriptionPlan` tiers.
 * Strictly monotonically increasing along `FREE < PLUS < PRO < TEAM < ENTERPRISE`.
 */
export const PLAN_SYNC_QUOTA_LIMITS: Record<SubscriptionPlan, SyncQuotaLimits> = {
  FREE: {
    storage_limit_bytes: 1 * 1024 * 1024, // 1 MiB
    object_limit: 50_000,
    item_limit: 1 * 1024 * 1024, // 1 MiB
    device_limit: 3,
  },
  PLUS: {
    storage_limit_bytes: 512 * 1024 * 1024, // 512 MiB
    object_limit: 100_000,
    item_limit: 5 * 1024 * 1024, // 5 MiB
    device_limit: 5,
  },
  PRO: {
    storage_limit_bytes: 2 * 1024 * 1024 * 1024, // 2 GiB
    object_limit: 250_000,
    item_limit: 10 * 1024 * 1024, // 10 MiB
    device_limit: 10,
  },
  TEAM: {
    storage_limit_bytes: 10 * 1024 * 1024 * 1024, // 10 GiB
    object_limit: 1_000_000,
    item_limit: 25 * 1024 * 1024, // 25 MiB
    device_limit: 25,
  },
  ENTERPRISE: {
    storage_limit_bytes: 50 * 1024 * 1024 * 1024, // 50 GiB
    object_limit: 5_000_000,
    item_limit: 50 * 1024 * 1024, // 50 MiB
    device_limit: 100,
  },
}

export function resolveSyncQuotaLimits(plan: SubscriptionPlan): SyncQuotaLimits {
  const configured = PLAN_SYNC_QUOTA_LIMITS[plan] ?? DEFAULT_QUOTAS
  return {
    storage_limit_bytes: configured.storage_limit_bytes,
    object_limit: configured.object_limit,
    item_limit: Math.min(configured.item_limit, configured.storage_limit_bytes),
    device_limit: configured.device_limit,
  }
}

function resolveQuotaLimits(plan: SubscriptionPlan): SyncQuotaLimits {
  return resolveSyncQuotaLimits(plan)
}

const SYNC_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7
export const MAX_CHUNKED_BLOB_CHUNKS = 128
export const MAX_CHUNKED_BLOB_BYTES = 128 * 1024 * 1024 // 128 MiB
const syncBlobMemoryStorage: StorageObjectMemory = new Map()

export type SyncErrorCode =
  | 'QUOTA_STORAGE_EXCEEDED'
  | 'QUOTA_OBJECT_EXCEEDED'
  | 'QUOTA_ITEM_EXCEEDED'
  | 'QUOTA_DEVICE_EXCEEDED'
  | 'SYNC_INVALID_CURSOR'
  | 'SYNC_INVALID_PAYLOAD'
  | 'SYNC_INVALID_TOKEN'
  | 'SYNC_TOKEN_EXPIRED'
  | 'DEVICE_NOT_AUTHORIZED'

export interface QuotaInfo {
  plan_tier: SubscriptionPlan
  limits: {
    storage_limit_bytes: number
    object_limit: number
    item_limit: number
    device_limit: number
  }
  usage: {
    used_storage_bytes: number
    used_objects: number
    used_devices: number
  }
}

export interface SyncItemInput {
  item_id: string
  type: string
  schema_version: number
  payload_enc?: string | null
  payload_ref?: string | null
  meta_plain?: Record<string, unknown> | null
  payload_size?: number | null
  updated_at: string
  deleted_at?: string | null
  op_seq: number
  op_hash: string
  op_type: 'upsert' | 'delete'
}

export interface SyncConflictItem {
  item_id: string
  server_updated_at: string
  server_device_id: string | null
}

export interface SyncOplogItem {
  cursor: number
  item_id: string
  op_seq: number
  op_hash: string
  op_type: 'upsert' | 'delete'
  updated_at: string
  device_id: string
}

export interface SyncItemOutput {
  item_id: string
  type: string
  schema_version: number
  payload_enc: string | null
  payload_ref: string | null
  meta_plain: Record<string, unknown> | null
  payload_size: number | null
  updated_at: string
  deleted_at: string | null
  device_id: string | null
}

function getD1Database(event: H3Event): D1Database | null {
  const bindings = readCloudflareBindings(event)
  return bindings?.DB ?? null
}

function requireDatabase(event: H3Event): D1Database {
  const db = getD1Database(event)
  if (!db)
    throw new Error('Cloudflare D1 database is not available.')
  return db
}

function getSyncBlobBucket(event?: H3Event | null): R2Bucket | null {
  return resolveObjectBucket(event)
}

/**
 * `sync_sessions_v1` predates its `last_*` columns. They used to be added by three ALTERs that ran on
 * every cold isolate and failed with "duplicate column" on every database that already had them.
 */
const SYNC_SCHEMA_V1 = defineD1Schema('sync-v1', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${SYNC_ITEMS_TABLE} (
        user_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        type TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        payload_enc TEXT,
        payload_ref TEXT,
        meta_plain TEXT,
        payload_size INTEGER,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        updated_by_device_id TEXT,
        PRIMARY KEY (user_id, item_id)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_OPLOG_TABLE} (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        op_seq INTEGER NOT NULL,
        op_hash TEXT NOT NULL,
        item_id TEXT NOT NULL,
        op_type TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_size INTEGER
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_BLOBS_TABLE} (
        user_id TEXT NOT NULL,
        blob_id TEXT NOT NULL,
        object_key TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content_type TEXT,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY (user_id, blob_id)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_BLOB_CHUNKS_TABLE} (
        user_id TEXT NOT NULL,
        chunk_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        object_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY (user_id, chunk_id),
        UNIQUE (user_id, sha256, size_bytes)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_BLOB_CHUNK_REFS_TABLE} (
        user_id TEXT NOT NULL,
        blob_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_id TEXT NOT NULL,
        PRIMARY KEY (user_id, blob_id, chunk_index)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE} (
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        logical_version TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        chunk_size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, session_id),
        UNIQUE (user_id, item_id, logical_version, payload_sha256)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_BLOB_UPLOAD_REFS_TABLE} (
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        PRIMARY KEY (user_id, session_id, chunk_index)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_KEYRINGS_TABLE} (
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        key_type TEXT NOT NULL,
        encrypted_key TEXT NOT NULL,
        recovery_code_hash TEXT,
        rotated_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, device_id, key_type)
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_QUOTAS_TABLE} (
        user_id TEXT PRIMARY KEY,
        storage_limit_bytes INTEGER NOT NULL,
        object_limit INTEGER NOT NULL,
        item_limit INTEGER NOT NULL,
        device_limit INTEGER NOT NULL,
        used_storage_bytes INTEGER NOT NULL,
        used_objects INTEGER NOT NULL,
        used_devices INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS ${SYNC_SESSIONS_TABLE} (
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        sync_token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_cursor INTEGER NOT NULL,
        last_push_at TEXT,
        last_pull_at TEXT,
        last_error_code TEXT,
        UNIQUE (user_id, device_id)
      )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_oplog_unique ON ${SYNC_OPLOG_TABLE}(user_id, device_id, op_seq)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_oplog_cursor ON ${SYNC_OPLOG_TABLE}(user_id, cursor)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_items_user_updated ON ${SYNC_ITEMS_TABLE}(user_id, updated_at)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_items_user_type ON ${SYNC_ITEMS_TABLE}(user_id, type)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_items_user_payload_ref_live ON ${SYNC_ITEMS_TABLE}(user_id, payload_ref) WHERE deleted_at IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_blobs_object ON ${SYNC_BLOBS_TABLE}(user_id, object_key)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_blobs_logical ON ${SYNC_BLOBS_TABLE}(user_id, item_id, logical_version) WHERE item_id IS NOT NULL AND logical_version IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_sync_blob_chunks_lookup ON ${SYNC_BLOB_CHUNKS_TABLE}(user_id, sha256, size_bytes, status)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_blob_chunk_refs_chunk ON ${SYNC_BLOB_CHUNK_REFS_TABLE}(user_id, chunk_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_blob_upload_refs_session ON ${SYNC_BLOB_UPLOAD_REFS_TABLE}(user_id, session_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_blob_upload_sessions_created ON ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}(user_id, created_at)`
  ],
  columns: [
    {
      table: SYNC_SESSIONS_TABLE,
      columns: [
        { name: 'last_push_at', ddl: 'last_push_at TEXT' },
        { name: 'last_pull_at', ddl: 'last_pull_at TEXT' },
        { name: 'last_error_code', ddl: 'last_error_code TEXT' },
      ],
    },
    {
      table: SYNC_BLOBS_TABLE,
      columns: [
        { name: 'item_id', ddl: 'item_id TEXT' },
        { name: 'logical_version', ddl: 'logical_version TEXT' },
        { name: 'last_referenced_at', ddl: 'last_referenced_at TEXT' },
      ],
    },
  ],
  backfills: [
    `UPDATE ${SYNC_ITEMS_TABLE}
     SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
     WHERE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS NOT NULL
       AND updated_at <> strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)`,
  ],
})

async function ensureSyncSchemaV1(db: D1Database) {
  await ensureD1Schema(db, SYNC_SCHEMA_V1)
}

function canonicalizeTimestamp(value?: string | null): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (!trimmed)
    return null
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed))
    return null
  // Match SQLite's `strftime('%Y-%m-%dT%H:%M:%fZ', ...)` millisecond rounding when >3 fractional
  // digits are present (JS `Date.parse` truncates sub-millisecond digits, SQLite rounds them).
  const subMsMatch = /\.(\d{3})(\d+)(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed)
  let ms = parsed
  if (subMsMatch) {
    const extraDigits = subMsMatch[2]!
    const half = Number(`0.${extraDigits}`)
    if (half >= 0.5)
      ms += 1
  }
  return new Date(ms).toISOString()
}

function isNewerUpdate(candidate: string, existing: string, candidateDeviceId: string, existingDeviceId: string | null) {
  const canonicalCandidate = canonicalizeTimestamp(candidate) ?? candidate
  const canonicalExisting = canonicalizeTimestamp(existing) ?? existing
  if (canonicalCandidate > canonicalExisting)
    return true
  if (canonicalCandidate < canonicalExisting)
    return false
  if (!existingDeviceId)
    return true
  return candidateDeviceId > existingDeviceId
}

export async function getOrInitQuota(event: H3Event, userId: string): Promise<QuotaInfo> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  // The plan beside one batch of the device count and the quota row; they were three reads in a row.
  const [subscription, [deviceResult, quotaResult]] = await Promise.all([
    getUserSubscription(event, userId),
    db.batch([
      prepareActiveDeviceCount(db, userId),
      db.prepare(`SELECT * FROM ${SYNC_QUOTAS_TABLE} WHERE user_id = ?`).bind(userId),
    ]),
  ])
  const plan = subscription.plan
  const limits = resolveQuotaLimits(plan)
  const deviceCount = Number((deviceResult?.results?.[0] as { total?: number } | undefined)?.total ?? 0)
  const row = (quotaResult?.results?.[0] ?? null) as Record<string, unknown> | null
  if (row) {
    const usage = {
      used_storage_bytes: Number(row.used_storage_bytes ?? 0),
      used_objects: Number(row.used_objects ?? 0),
      used_devices: deviceCount,
    }
    const storedLimits = {
      storage_limit_bytes: Number(row.storage_limit_bytes ?? DEFAULT_QUOTAS.storage_limit_bytes),
      object_limit: Number(row.object_limit ?? DEFAULT_QUOTAS.object_limit),
      item_limit: Number(row.item_limit ?? DEFAULT_QUOTAS.item_limit),
      device_limit: Number(row.device_limit ?? DEFAULT_QUOTAS.device_limit),
    }

    const shouldUpdateUsage = usage.used_devices !== Number(row.used_devices ?? 0)
    const shouldUpdateLimits = Object.keys(limits).some((key) => {
      const k = key as keyof typeof limits
      return limits[k] !== storedLimits[k]
    })

    if (shouldUpdateUsage || shouldUpdateLimits) {
      await db.prepare(`
        UPDATE ${SYNC_QUOTAS_TABLE}
        SET storage_limit_bytes = ?, object_limit = ?, item_limit = ?, device_limit = ?,
            used_devices = ?, updated_at = ?
        WHERE user_id = ?
      `).bind(
        limits.storage_limit_bytes,
        limits.object_limit,
        limits.item_limit,
        limits.device_limit,
        usage.used_devices,
        new Date().toISOString(),
        userId,
      ).run()
    }
    return {
      plan_tier: plan,
      limits,
      usage,
    }
  }

  const now = new Date().toISOString()
  const inserted = await db.prepare(`
    INSERT INTO ${SYNC_QUOTAS_TABLE}
    (user_id, storage_limit_bytes, object_limit, item_limit, device_limit, used_storage_bytes, used_objects, used_devices, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET used_devices = excluded.used_devices
    RETURNING used_storage_bytes, used_objects
  `).bind(
    userId,
    limits.storage_limit_bytes,
    limits.object_limit,
    limits.item_limit,
    limits.device_limit,
    0,
    0,
    deviceCount,
    now,
  ).first<SyncUsageRow>()

  return {
    plan_tier: plan,
    limits,
    usage: {
      used_storage_bytes: Number(inserted?.used_storage_bytes ?? 0),
      used_objects: Number(inserted?.used_objects ?? 0),
      used_devices: deviceCount,
    },
  }
}

/**
 * Checks a planned change against the user's quota. `knownQuota` is a quota the caller has already
 * read in this request; without it the quota is read here.
 */
export async function validateQuota(
  event: H3Event,
  userId: string,
  payload: { storageDelta: number, objectsDelta: number, itemSize?: number | null },
  knownQuota?: QuotaInfo,
) {
  const quota = knownQuota ?? await getOrInitQuota(event, userId)
  if (payload.itemSize && payload.itemSize > quota.limits.item_limit) {
    return { ok: false, code: 'QUOTA_ITEM_EXCEEDED' as SyncErrorCode, quota }
  }
  if (quota.usage.used_devices > quota.limits.device_limit) {
    return { ok: false, code: 'QUOTA_DEVICE_EXCEEDED' as SyncErrorCode, quota }
  }
  if (quota.usage.used_storage_bytes + payload.storageDelta > quota.limits.storage_limit_bytes) {
    return { ok: false, code: 'QUOTA_STORAGE_EXCEEDED' as SyncErrorCode, quota }
  }
  if (quota.usage.used_objects + payload.objectsDelta > quota.limits.object_limit) {
    return { ok: false, code: 'QUOTA_OBJECT_EXCEEDED' as SyncErrorCode, quota }
  }
  return { ok: true, code: null as SyncErrorCode | null, quota }
}

export async function handshakeSyncSession(event: H3Event, userId: string, deviceId: string) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const syncToken = randomUUID()
  const expiresAt = new Date(Date.now() + SYNC_TOKEN_TTL_MS).toISOString()
  // The server cursor is read by the statement that stores it; they were two round trips.
  const row = await db.prepare(`
    INSERT INTO ${SYNC_SESSIONS_TABLE} (user_id, device_id, sync_token, expires_at, last_cursor)
    SELECT ?1, ?2, ?3, ?4, COALESCE(MAX(cursor), 0) FROM ${SYNC_OPLOG_TABLE} WHERE user_id = ?1
    ON CONFLICT(user_id, device_id) DO UPDATE SET
      sync_token = excluded.sync_token,
      expires_at = excluded.expires_at,
      last_cursor = excluded.last_cursor
    RETURNING last_cursor
  `).bind(userId, deviceId, syncToken, expiresAt).first<{ last_cursor: number }>()
  const serverCursor = Number(row?.last_cursor ?? 0)

  return { syncToken, serverCursor, expiresAt }
}

export async function getSyncSession(event: H3Event, userId: string, deviceId: string, syncToken: string) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const row = await db.prepare(`
    SELECT sync_token, expires_at
    FROM ${SYNC_SESSIONS_TABLE}
    WHERE user_id = ? AND device_id = ?
  `).bind(userId, deviceId).first<{ sync_token: string, expires_at: string }>()

  if (!row || row.sync_token !== syncToken) {
    throw createSyncError('SYNC_INVALID_TOKEN', 400, 'Sync token invalid')
  }

  const expiresAt = new Date(row.expires_at).getTime()
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw createSyncError('SYNC_TOKEN_EXPIRED', 400, 'Sync token expired')
  }

  return { syncToken: row.sync_token, expiresAt: row.expires_at }
}

export async function markSyncSessionError(
  event: H3Event,
  userId: string,
  deviceId: string,
  syncToken: string,
  errorCode: string
): Promise<void> {
  if (errorCode === 'SYNC_INVALID_TOKEN' || errorCode === 'SYNC_TOKEN_EXPIRED')
    return
  const db = requireDatabase(event)
  await db.prepare(`
    UPDATE ${SYNC_SESSIONS_TABLE} SET last_error_code = ?
    WHERE user_id = ? AND device_id = ? AND sync_token = ?
  `).bind(errorCode, userId, deviceId, syncToken).run()
}

// Keep every JSON binding well below D1's 2 MB value limit.
// Paid D1 permits 1,000 queries per invocation; reserve 100 for schema/quota/session work.
const SYNC_PUSH_JSON_CHUNK_BYTES = 512 * 1024
const SYNC_PUSH_MAX_D1_BINDING_BYTES = 1_900_000
const SYNC_PUSH_D1_QUERY_BUDGET = 900

interface ExistingSyncItemRow {
  item_id: string
  updated_at: string
  updated_by_device_id: string | null
  payload_size: number | null
  payload_ref: string | null
  deleted_at: string | null
}

interface SyncUsageRow {
  used_storage_bytes: number
  used_objects: number
}

interface NormalizedSyncPushItem {
  item: SyncItemInput
  updatedAt: string
  deletedAt: string | null
  rawPayloadSize: number | null
}

interface SyncWriteCandidate {
  item: SyncItemInput
  updatedAt: string
  deletedAt: string | null
  payloadSize: number
  existing: ExistingSyncItemRow | null
}

interface SyncWriteRow {
  itemId: string
  type: string
  schemaVersion: number
  payloadEnc: string | null
  payloadRef: string | null
  metaPlain: string | null
  payloadSize: number
  updatedAt: string
  deletedAt: string | null
  opSeq: number
  opHash: string
  opType: 'upsert' | 'delete'
}

function serializeJsonChunks<T>(values: T[], maxSingleRowBytes?: number): string[] | null {
  if (!values.length)
    return []

  const chunks: string[] = []
  let rows: string[] = []
  let chunkBytes = 2

  const flush = () => {
    if (!rows.length)
      return
    chunks.push(`[${rows.join(',')}]`)
    rows = []
    chunkBytes = 2
  }

  for (const value of values) {
    const row = JSON.stringify(value)
    const separatorBytes = rows.length ? 1 : 0
    const rowBytes = Buffer.byteLength(row, 'utf8')
    if (maxSingleRowBytes !== undefined && rowBytes + 2 > maxSingleRowBytes)
      return null
    if (rows.length && chunkBytes + separatorBytes + rowBytes > SYNC_PUSH_JSON_CHUNK_BYTES)
      flush()
    rows.push(row)
    chunkBytes += (rows.length > 1 ? 1 : 0) + rowBytes
  }
  flush()
  return chunks
}

function readD1ResultRows<T>(result: unknown): T[] {
  if (!result || typeof result !== 'object' || !('results' in result))
    return []
  const rows = (result as { results?: unknown }).results
  return Array.isArray(rows) ? rows as T[] : []
}

async function preloadSyncPushState(
  db: D1Database,
  userId: string,
  deviceId: string,
  items: NormalizedSyncPushItem[],
  knownUsage?: SyncUsageRow,
): Promise<{
  existingItems: Map<string, ExistingSyncItemRow>
  existingOpSeqs: Set<number>
  blobs: Map<string, number>
  usage: SyncUsageRow
  queryCount: number
}> {
  const itemIdChunks = serializeJsonChunks(Array.from(new Set(items.map(({ item }) => item.item_id)))) ?? []
  const opSeqChunks = serializeJsonChunks(Array.from(new Set(items.map(({ item }) => item.op_seq)))) ?? []
  const itemStatements = itemIdChunks.map(chunk => db.prepare(`
    SELECT item_id, updated_at, updated_by_device_id, payload_size, deleted_at, payload_ref
    FROM ${SYNC_ITEMS_TABLE}
    WHERE user_id = ?2
      AND item_id IN (SELECT CAST(value AS TEXT) FROM json_each(?1))
  `).bind(chunk, userId))
  const oplogStatements = opSeqChunks.map(chunk => db.prepare(`
    SELECT op_seq
    FROM ${SYNC_OPLOG_TABLE}
    WHERE user_id = ?2
      AND device_id = ?3
      AND op_seq IN (SELECT CAST(value AS INTEGER) FROM json_each(?1))
  `).bind(chunk, userId, deviceId))
  const blobIds = items.flatMap(({ item }) => item.payload_ref ? [item.payload_ref.slice(5)] : [])
  const blobStatements = (serializeJsonChunks([...new Set(blobIds)]) ?? []).map(chunk => db.prepare(`
    SELECT blob_id, size_bytes FROM ${SYNC_BLOBS_TABLE}
    WHERE user_id = ?1 AND status IN ('staged', 'committed', 'ready')
      AND blob_id IN (SELECT value FROM json_each(?2))
  `).bind(userId, chunk))
  const statements = [...itemStatements, ...oplogStatements, ...blobStatements]
  if (!knownUsage) {
    statements.push(db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN payload_ref IS NULL THEN payload_size ELSE 0 END), 0)
        + (SELECT COALESCE(SUM(size_bytes), 0) FROM ${SYNC_BLOBS_TABLE} WHERE user_id = ?1 AND status <> 'deleted')
        + (
          SELECT COALESCE(SUM(c.size_bytes), 0)
          FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
          WHERE c.user_id = ?1
            AND (c.status IN ('uploading', 'ready', 'delete_failed') OR c.status LIKE 'deleting%')
            AND NOT EXISTS (
              SELECT 1
              FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
              JOIN ${SYNC_BLOBS_TABLE} AS b
                ON b.user_id = r.user_id AND b.blob_id = r.blob_id AND b.status <> 'deleted'
              WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
            )
        ) AS used_storage_bytes,
        COUNT(*)
        + (
          SELECT COUNT(*)
          FROM ${SYNC_BLOBS_TABLE} AS b
          WHERE b.user_id = ?1
            AND b.status = 'staged'
            AND NOT EXISTS (
              SELECT 1 FROM ${SYNC_ITEMS_TABLE} AS i
              WHERE i.user_id = ?1 AND i.deleted_at IS NULL AND i.payload_ref = 'blob:' || b.blob_id
            )
        ) AS used_objects
      FROM ${SYNC_ITEMS_TABLE} WHERE user_id = ?1 AND deleted_at IS NULL
    `).bind(userId))
  }

  if (statements.length >= SYNC_PUSH_D1_QUERY_BUDGET) {
    return {
      existingItems: new Map(),
      existingOpSeqs: new Set(),
      blobs: new Map(),
      usage: { used_storage_bytes: 0, used_objects: 0 },
      queryCount: statements.length,
    }
  }

  const results = statements.length ? await db.batch(statements) : []
  const existingItems = new Map<string, ExistingSyncItemRow>()
  const existingOpSeqs = new Set<number>()

  for (const result of results.slice(0, itemStatements.length)) {
    for (const row of readD1ResultRows<ExistingSyncItemRow>(result))
      existingItems.set(String(row.item_id), row)
  }

  const oplogOffset = itemStatements.length
  for (const result of results.slice(oplogOffset, oplogOffset + oplogStatements.length)) {
    for (const row of readD1ResultRows<{ op_seq: number }>(result))
      existingOpSeqs.add(Number(row.op_seq))
  }

  const blobs = new Map<string, number>()
  const blobOffset = oplogOffset + oplogStatements.length
  for (const result of results.slice(blobOffset, blobOffset + blobStatements.length)) {
    for (const row of readD1ResultRows<{ blob_id: string, size_bytes: number }>(result))
      blobs.set(`blob:${row.blob_id}`, Number(row.size_bytes))
  }
  const usageRows = readD1ResultRows<SyncUsageRow>(results.at(-1))
  const usage = knownUsage ?? usageRows[0] ?? { used_storage_bytes: 0, used_objects: 0 }
  return {
    existingItems,
    existingOpSeqs,
    blobs,
    usage: {
      used_storage_bytes: Number(usage.used_storage_bytes ?? 0),
      used_objects: Number(usage.used_objects ?? 0),
    },
    queryCount: statements.length,
  }
}

function toSyncWriteRow(candidate: SyncWriteCandidate): SyncWriteRow {
  const { item, updatedAt, deletedAt, payloadSize, existing } = candidate
  const existingPayloadSize = Number(existing?.payload_size ?? 0)
  return {
    itemId: item.item_id,
    type: item.type,
    schemaVersion: item.schema_version,
    payloadEnc: item.payload_enc ?? null,
    payloadRef: item.payload_ref ?? null,
    metaPlain: item.meta_plain ? JSON.stringify(item.meta_plain) : null,
    payloadSize: item.op_type === 'delete' ? existingPayloadSize : payloadSize,
    updatedAt,
    deletedAt,
    opSeq: item.op_seq,
    opHash: item.op_hash,
    opType: item.op_type,
  }
}

function buildSyncOplogWriteStatement(
  db: D1Database,
  jsonRows: string,
  userId: string,
  deviceId: string
): D1PreparedStatement {
  const existingUpdatedExpr = `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', existing.updated_at), existing.updated_at)`
  return db.prepare(`
    WITH input AS (
      SELECT
        CAST(key AS INTEGER) AS input_order,
        CAST(json_extract(value, '$.opSeq') AS INTEGER) AS op_seq,
        CAST(json_extract(value, '$.opHash') AS TEXT) AS op_hash,
        CAST(json_extract(value, '$.itemId') AS TEXT) AS item_id,
        CAST(json_extract(value, '$.opType') AS TEXT) AS op_type,
        CAST(json_extract(value, '$.payloadRef') AS TEXT) AS payload_ref,
        CAST(json_extract(value, '$.updatedAt') AS TEXT) AS updated_at,
        CAST(json_extract(value, '$.payloadSize') AS INTEGER) AS payload_size
      FROM json_each(?1)
    )
    INSERT OR IGNORE INTO ${SYNC_OPLOG_TABLE}
      (user_id, device_id, op_seq, op_hash, item_id, op_type, updated_at, payload_size)
    SELECT ?2, ?3, input.op_seq, input.op_hash, input.item_id, input.op_type, input.updated_at, input.payload_size
    FROM input
    LEFT JOIN ${SYNC_ITEMS_TABLE} AS existing
      ON existing.user_id = ?2 AND existing.item_id = input.item_id
    WHERE (
      existing.item_id IS NULL
      OR input.updated_at > ${existingUpdatedExpr}
      OR (
        input.updated_at = ${existingUpdatedExpr}
        AND (existing.updated_by_device_id IS NULL OR ?3 > existing.updated_by_device_id)
      )
    )
    AND (
      input.op_type = 'delete'
      OR input.payload_ref IS NULL
      OR input.payload_ref NOT LIKE 'blob:%'
      OR EXISTS (
        SELECT 1 FROM ${SYNC_BLOBS_TABLE} AS b
        WHERE b.user_id = ?2
          AND b.blob_id = substr(input.payload_ref, 6)
          AND b.status IN ('staged', 'committed', 'ready')
      )
    )
    ORDER BY input.input_order
    RETURNING op_seq
  `).bind(jsonRows, userId, deviceId)
}

function buildSyncItemWriteStatement(
  db: D1Database,
  jsonRows: string,
  userId: string,
  deviceId: string
): D1PreparedStatement {
  const existingUpdatedExpr = `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${SYNC_ITEMS_TABLE}.updated_at), ${SYNC_ITEMS_TABLE}.updated_at)`
  return db.prepare(`
    WITH input AS (
      SELECT
        CAST(key AS INTEGER) AS input_order,
        CAST(json_extract(value, '$.itemId') AS TEXT) AS item_id,
        CAST(json_extract(value, '$.type') AS TEXT) AS type,
        CAST(json_extract(value, '$.schemaVersion') AS INTEGER) AS schema_version,
        CAST(json_extract(value, '$.payloadEnc') AS TEXT) AS payload_enc,
        CAST(json_extract(value, '$.payloadRef') AS TEXT) AS payload_ref,
        CAST(json_extract(value, '$.metaPlain') AS TEXT) AS meta_plain,
        CAST(json_extract(value, '$.payloadSize') AS INTEGER) AS payload_size,
        CAST(json_extract(value, '$.updatedAt') AS TEXT) AS updated_at,
        CAST(json_extract(value, '$.deletedAt') AS TEXT) AS deleted_at,
        CAST(json_extract(value, '$.opSeq') AS INTEGER) AS op_seq,
        CAST(json_extract(value, '$.opHash') AS TEXT) AS op_hash,
        CAST(json_extract(value, '$.opType') AS TEXT) AS op_type
      FROM json_each(?1)
    )
    INSERT INTO ${SYNC_ITEMS_TABLE} (
      user_id, item_id, type, schema_version, payload_enc, payload_ref, meta_plain, payload_size,
      updated_at, deleted_at, updated_by_device_id
    )
    SELECT ?2, input.item_id, input.type, input.schema_version, input.payload_enc, input.payload_ref,
           input.meta_plain, input.payload_size, input.updated_at, input.deleted_at, ?3
    FROM input
    JOIN ${SYNC_OPLOG_TABLE} AS oplog
      ON oplog.user_id = ?2
     AND oplog.device_id = ?3
     AND oplog.op_seq = input.op_seq
     AND oplog.op_hash = input.op_hash
     AND oplog.item_id = input.item_id
     AND oplog.op_type = input.op_type
     AND oplog.updated_at = input.updated_at
    ORDER BY input.input_order
    ON CONFLICT(user_id, item_id) DO UPDATE SET
      type = excluded.type,
      schema_version = excluded.schema_version,
      payload_enc = excluded.payload_enc,
      payload_ref = excluded.payload_ref,
      meta_plain = excluded.meta_plain,
      payload_size = excluded.payload_size,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at,
      updated_by_device_id = excluded.updated_by_device_id
    WHERE excluded.updated_at > ${existingUpdatedExpr}
       OR (
         excluded.updated_at = ${existingUpdatedExpr}
         AND (
           ${SYNC_ITEMS_TABLE}.updated_by_device_id IS NULL
           OR excluded.updated_by_device_id > ${SYNC_ITEMS_TABLE}.updated_by_device_id
         )
       )
  `).bind(jsonRows, userId, deviceId)
}

function buildSyncBlobCommitStatement(
  db: D1Database,
  jsonRows: string,
  userId: string,
  now: string
): D1PreparedStatement {
  return db.prepare(`
    UPDATE ${SYNC_BLOBS_TABLE}
    SET status = 'committed', last_referenced_at = ?3
    WHERE user_id = ?2
      AND status IN ('staged', 'committed', 'ready')
      AND blob_id IN (
        SELECT substr(CAST(json_extract(value, '$.payloadRef') AS TEXT), 6)
        FROM json_each(?1)
        WHERE CAST(json_extract(value, '$.opType') AS TEXT) = 'upsert'
          AND CAST(json_extract(value, '$.payloadRef') AS TEXT) LIKE 'blob:%'
      )
      AND EXISTS (
        SELECT 1 FROM ${SYNC_ITEMS_TABLE} AS i
        WHERE i.user_id = ?2
          AND i.deleted_at IS NULL
          AND i.payload_ref = 'blob:' || ${SYNC_BLOBS_TABLE}.blob_id
      )
  `).bind(jsonRows, userId, now)
}

function buildSyncQuotaReconcileStatement(
  db: D1Database,
  userId: string,
  now: string,
  enforceLimits = true,
): D1PreparedStatement {
  const storageExpr = enforceLimits
    ? 'CASE WHEN inline_bytes + blob_bytes + pending_chunk_bytes <= storage_limit_bytes THEN inline_bytes + blob_bytes + pending_chunk_bytes END'
    : 'inline_bytes + blob_bytes + pending_chunk_bytes'
  const objectsExpr = enforceLimits
    ? 'CASE WHEN live_objects + pending_blob_objects <= object_limit THEN live_objects + pending_blob_objects END'
    : 'live_objects + pending_blob_objects'
  return db.prepare(`
    UPDATE ${SYNC_QUOTAS_TABLE}
    SET used_storage_bytes = ${storageExpr},
        used_objects = ${objectsExpr},
        updated_at = ?2
    FROM (
      SELECT COALESCE(SUM(CASE WHEN payload_ref IS NULL THEN payload_size ELSE 0 END), 0) AS inline_bytes,
             COUNT(*) AS live_objects
      FROM ${SYNC_ITEMS_TABLE} WHERE user_id = ?1 AND deleted_at IS NULL
    ) CROSS JOIN (
      SELECT COALESCE(SUM(size_bytes), 0) AS blob_bytes
      FROM ${SYNC_BLOBS_TABLE}
      WHERE user_id = ?1 AND status IN ('staged', 'committed', 'ready', 'orphaned', 'delete_failed', 'deleting')
    ) CROSS JOIN (
      SELECT COUNT(*) AS pending_blob_objects
      FROM ${SYNC_BLOBS_TABLE} AS b
      WHERE b.user_id = ?1
        AND b.status = 'staged'
        AND NOT EXISTS (
          SELECT 1 FROM ${SYNC_ITEMS_TABLE} AS i
          WHERE i.user_id = ?1 AND i.deleted_at IS NULL AND i.payload_ref = 'blob:' || b.blob_id
        )
    ) CROSS JOIN (
      SELECT COALESCE(SUM(c.size_bytes), 0) AS pending_chunk_bytes
      FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
      WHERE c.user_id = ?1
        AND (c.status IN ('uploading', 'ready', 'delete_failed') OR c.status LIKE 'deleting%')
        AND NOT EXISTS (
          SELECT 1
          FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
          JOIN ${SYNC_BLOBS_TABLE} AS b
            ON b.user_id = r.user_id AND b.blob_id = r.blob_id AND b.status <> 'deleted'
          WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
        )
    )
    WHERE user_id = ?1
    RETURNING used_storage_bytes, used_objects
  `).bind(userId, now)
}

function buildSyncSessionPushStatement(
  db: D1Database,
  userId: string,
  deviceId: string,
  now: string
): D1PreparedStatement {
  return db.prepare(`
    UPDATE ${SYNC_SESSIONS_TABLE}
    SET last_cursor = COALESCE((SELECT MAX(cursor) FROM ${SYNC_OPLOG_TABLE} WHERE user_id = ?1), 0),
        last_push_at = ?3,
        last_error_code = NULL
    WHERE user_id = ?1 AND device_id = ?2
  `).bind(userId, deviceId, now)
}

function buildSyncCursorStatement(db: D1Database, userId: string): D1PreparedStatement {
  return db.prepare(`
    SELECT COALESCE(MAX(cursor), 0) AS cursor
    FROM ${SYNC_OPLOG_TABLE}
    WHERE user_id = ?
  `).bind(userId)
}

export async function pushSyncItemsV1(
  event: H3Event,
  userId: string,
  deviceId: string,
  items: SyncItemInput[],
  options: {
    /** The quota the caller read in this request; the push checks against it instead of reading it again. */
    quota?: QuotaInfo
  } = {},
) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const conflicts: SyncConflictItem[] = []
  const invalidResult = async (errorCode: SyncErrorCode, errorMessage?: string) => ({
    errorCode,
    errorMessage,
    conflicts,
    ackCursor: await getServerCursor(db, userId),
    appliedStorageDelta: 0,
    appliedObjectsDelta: 0,
  })

  if (!Array.isArray(items))
    return invalidResult('SYNC_INVALID_PAYLOAD')

  const normalizedItems: NormalizedSyncPushItem[] = []
  for (const item of items) {
    if (
      !item
      || typeof item.item_id !== 'string'
      || !item.item_id
      || typeof item.type !== 'string'
      || !item.type
      || typeof item.op_hash !== 'string'
      || !item.op_hash
      || typeof item.updated_at !== 'string'
      || !item.updated_at
      || !Number.isFinite(Date.parse(item.updated_at))
      || !Number.isSafeInteger(item.op_seq)
      || !Number.isSafeInteger(item.schema_version)
      || (item.payload_enc != null && typeof item.payload_enc !== 'string')
      || (item.payload_ref != null && (typeof item.payload_ref !== 'string' || !item.payload_ref.startsWith('blob:') || item.payload_enc != null))
      || (item.deleted_at != null && typeof item.deleted_at !== 'string')
      || (item.op_type !== 'upsert' && item.op_type !== 'delete')
    ) {
      return invalidResult('SYNC_INVALID_PAYLOAD')
    }

    const updatedAt = canonicalizeTimestamp(item.updated_at)
    if (!updatedAt)
      return invalidResult('SYNC_INVALID_PAYLOAD')

    const trimmedDeletedAt = typeof item.deleted_at === 'string' ? item.deleted_at.trim() : ''
    let canonicalDeletedAt: string | null = null
    if (trimmedDeletedAt) {
      canonicalDeletedAt = canonicalizeTimestamp(trimmedDeletedAt)
      if (!canonicalDeletedAt)
        return invalidResult('SYNC_INVALID_PAYLOAD')
    }
    const deletedAt = item.op_type === 'delete'
      ? (canonicalDeletedAt ?? updatedAt)
      : canonicalDeletedAt

    const rawPayloadSize = item.payload_size == null ? null : Number(item.payload_size)
    if (rawPayloadSize != null && (!Number.isSafeInteger(rawPayloadSize) || rawPayloadSize < 0))
      return invalidResult('SYNC_INVALID_PAYLOAD')

    normalizedItems.push({
      item,
      updatedAt,
      deletedAt,
      rawPayloadSize,
    })
  }

  const preloaded = await preloadSyncPushState(db, userId, deviceId, normalizedItems, options.quota?.usage)
  if (preloaded.queryCount >= SYNC_PUSH_D1_QUERY_BUDGET)
    return invalidResult('SYNC_INVALID_PAYLOAD')

  const candidates: SyncWriteCandidate[] = []
  const projectedItems = new Map(preloaded.existingItems)
  const projectedOpSeqs = new Set(preloaded.existingOpSeqs)
  const affectedItemIds = new Set<string>()
  let maxItemSize: number | null = null

  for (const normalized of normalizedItems) {
    const { item, updatedAt, deletedAt, rawPayloadSize } = normalized
    if (projectedOpSeqs.has(item.op_seq))
      continue

    const existing = preloaded.existingItems.get(item.item_id) ?? null
    if (existing && !isNewerUpdate(updatedAt, existing.updated_at, deviceId, existing.updated_by_device_id)) {
      conflicts.push({
        item_id: item.item_id,
        server_updated_at: existing.updated_at,
        server_device_id: existing.updated_by_device_id ?? null,
      })
      continue
    }

    const existingPayloadSize = Number(existing?.payload_size ?? 0)
    const payloadSize = item.payload_ref
      ? preloaded.blobs.get(item.payload_ref)
      : Math.max(rawPayloadSize ?? 0, Buffer.byteLength(item.payload_enc ?? '', 'utf8'))
    if (payloadSize === undefined)
      return invalidResult('SYNC_INVALID_PAYLOAD')
    candidates.push({ item, updatedAt, deletedAt, payloadSize, existing })

    projectedOpSeqs.add(item.op_seq)

    const projected = projectedItems.get(item.item_id) ?? null
    if (projected && !isNewerUpdate(updatedAt, projected.updated_at, deviceId, projected.updated_by_device_id))
      continue

    const storedPayloadSize = item.op_type === 'delete' ? existingPayloadSize : payloadSize
    projectedItems.set(item.item_id, {
      item_id: item.item_id,
      updated_at: updatedAt,
      updated_by_device_id: deviceId,
      payload_size: Number.isFinite(storedPayloadSize) ? storedPayloadSize : null,
      payload_ref: item.payload_ref ?? null,
      deleted_at: deletedAt,
    })
    affectedItemIds.add(item.item_id)

    if (item.op_type === 'upsert' && (maxItemSize === null || payloadSize > maxItemSize))
      maxItemSize = payloadSize
  }

  let plannedStorageDelta = 0
  let plannedObjectsDelta = 0
  for (const itemId of affectedItemIds) {
    const before = preloaded.existingItems.get(itemId) ?? null
    const after = projectedItems.get(itemId) ?? null
    const beforeLive = Boolean(before && !before.deleted_at)
    const afterLive = Boolean(after && !after.deleted_at)
    if (beforeLive && !before?.payload_ref)
      plannedStorageDelta -= Number(before?.payload_size ?? 0)
    if (afterLive && !after?.payload_ref)
      plannedStorageDelta += Number(after?.payload_size ?? 0)
    if (!afterLive || !after?.payload_ref)
      plannedObjectsDelta += Number(afterLive) - Number(beforeLive)
  }

  const quotaCheck = await validateQuota(event, userId, {
    storageDelta: plannedStorageDelta,
    objectsDelta: plannedObjectsDelta,
    itemSize: maxItemSize,
  }, options.quota)
  if (!quotaCheck.ok)
    return invalidResult(quotaCheck.code ?? 'SYNC_INVALID_PAYLOAD')

  const writeChunks = serializeJsonChunks(candidates.map(toSyncWriteRow), SYNC_PUSH_MAX_D1_BINDING_BYTES)
  if (!writeChunks)
    return invalidResult('SYNC_INVALID_PAYLOAD', 'Inline payload exceeds D1 binding limit; upload as blob')
  const requiredBlobIds = Array.from(new Set(
    candidates
      .map(c => c.item.op_type === 'upsert' && c.item.payload_ref?.startsWith('blob:') ? c.item.payload_ref.slice(5) : null)
      .filter((id): id is string => Boolean(id)),
  ))
  const plannedQueryCount =
    preloaded.queryCount
    + (requiredBlobIds.length ? 1 : 0)
    + (writeChunks.length * 2)
    + (candidates.length ? writeChunks.length + 1 : 0)
    + 2
  if (plannedQueryCount > SYNC_PUSH_D1_QUERY_BUDGET)
    return invalidResult('SYNC_INVALID_PAYLOAD')

  const now = new Date().toISOString()
  const statements: D1PreparedStatement[] = []
  if (requiredBlobIds.length > 0) {
    // Atomically verify every referenced blob is still attachable before committing any row in
    // this batch. If GC claimed a blob after preload, the NOT NULL guard aborts the entire D1
    // transaction so the push is never partially committed.
    statements.push(db.prepare(`
      UPDATE ${SYNC_QUOTAS_TABLE}
      SET updated_at = CASE
        WHEN (
          SELECT COUNT(DISTINCT b.blob_id)
          FROM ${SYNC_BLOBS_TABLE} AS b
          WHERE b.user_id = ?1
            AND b.status IN ('staged', 'committed', 'ready')
            AND b.blob_id IN (SELECT CAST(value AS TEXT) FROM json_each(?2))
        ) = ?3
        THEN ?4
        ELSE NULL
      END
      WHERE user_id = ?1
    `).bind(userId, JSON.stringify(requiredBlobIds), requiredBlobIds.length, now))
  }
  const oplogStartIndex = statements.length
  for (const chunk of writeChunks)
    statements.push(buildSyncOplogWriteStatement(db, chunk, userId, deviceId))
  for (const chunk of writeChunks)
    statements.push(buildSyncItemWriteStatement(db, chunk, userId, deviceId))
  for (const chunk of writeChunks)
    statements.push(buildSyncBlobCommitStatement(db, chunk, userId, now))

  const quotaResultIndex = candidates.length ? statements.length : -1
  if (candidates.length)
    statements.push(buildSyncQuotaReconcileStatement(db, userId, now))
  statements.push(
    buildSyncSessionPushStatement(db, userId, deviceId, now),
    buildSyncCursorStatement(db, userId),
  )

  let results: D1Result[]
  try {
    results = await db.batch(statements)
  }
  catch (error: unknown) {
    const message = String(error)
    if (/NOT NULL constraint failed: sync_quotas_v1\.updated_at/.test(message))
      return invalidResult('SYNC_INVALID_PAYLOAD', 'Referenced blob is no longer available; upload again')
    const column = /NOT NULL constraint failed: sync_quotas_v1\.(used_objects|used_storage_bytes)/.exec(message)?.[1]
    if (column)
      throw createSyncError(column === 'used_objects' ? 'QUOTA_OBJECT_EXCEEDED' : 'QUOTA_STORAGE_EXCEEDED', 403, 'Quota exceeded')
    throw error
  }
  const insertedOpSeqs = new Set<number>()
  for (const oplogResult of results.slice(oplogStartIndex, oplogStartIndex + writeChunks.length)) {
    for (const row of readD1ResultRows<{ op_seq: number }>(oplogResult))
      insertedOpSeqs.add(Number(row.op_seq))
  }
  const missedCandidates = candidates.filter(candidate => !insertedOpSeqs.has(candidate.item.op_seq))
  if (missedCandidates.length > 0) {
    const missedOpSeqsJson = JSON.stringify(Array.from(new Set(missedCandidates.map(c => c.item.op_seq))))
    const missedItemIdsJson = JSON.stringify(Array.from(new Set(missedCandidates.map(c => c.item.item_id))))
    const verifyResults = await db.batch([
      db.prepare(`
        SELECT op_seq, op_hash, item_id, op_type, updated_at
        FROM ${SYNC_OPLOG_TABLE}
        WHERE user_id = ?2 AND device_id = ?3
          AND op_seq IN (SELECT CAST(value AS INTEGER) FROM json_each(?1))
      `).bind(missedOpSeqsJson, userId, deviceId),
      db.prepare(`
        SELECT item_id, updated_at, updated_by_device_id
        FROM ${SYNC_ITEMS_TABLE}
        WHERE user_id = ?2
          AND item_id IN (SELECT CAST(value AS TEXT) FROM json_each(?1))
      `).bind(missedItemIdsJson, userId),
    ])
    const existingOplogBySeq = new Map<number, { op_hash: string, item_id: string, op_type: string, updated_at: string }>()
    for (const row of readD1ResultRows<{ op_seq: number, op_hash: string, item_id: string, op_type: string, updated_at: string }>(verifyResults[0]))
      existingOplogBySeq.set(Number(row.op_seq), row)
    const serverItemsById = new Map<string, { item_id: string, updated_at: string, updated_by_device_id: string | null }>()
    for (const row of readD1ResultRows<{ item_id: string, updated_at: string, updated_by_device_id: string | null }>(verifyResults[1]))
      serverItemsById.set(String(row.item_id), row)
    for (const candidate of missedCandidates) {
      const replay = existingOplogBySeq.get(candidate.item.op_seq)
      if (
        replay
        && replay.op_hash === candidate.item.op_hash
        && replay.item_id === candidate.item.item_id
        && replay.op_type === candidate.item.op_type
        && (canonicalizeTimestamp(replay.updated_at) ?? replay.updated_at) === candidate.updatedAt
      ) {
        continue
      }
      const serverItem = serverItemsById.get(candidate.item.item_id)
      if (serverItem && !isNewerUpdate(candidate.updatedAt, serverItem.updated_at, deviceId, serverItem.updated_by_device_id)) {
        conflicts.push({
          item_id: candidate.item.item_id,
          server_updated_at: serverItem.updated_at,
          server_device_id: serverItem.updated_by_device_id ?? null,
        })
      }
    }
  }
  const cursorRows = readD1ResultRows<{ cursor: number }>(results.at(-1))
  const ackCursor = Number(cursorRows[0]?.cursor ?? 0)

  let appliedStorageDelta = 0
  let appliedObjectsDelta = 0
  if (quotaResultIndex >= 0) {
    const quotaRows = readD1ResultRows<SyncUsageRow>(results[quotaResultIndex])
    const finalUsage = quotaRows[0]
    if (finalUsage) {
      appliedStorageDelta = Number(finalUsage.used_storage_bytes ?? 0) - preloaded.usage.used_storage_bytes
      appliedObjectsDelta = Number(finalUsage.used_objects ?? 0) - preloaded.usage.used_objects
    }
  }

  try {
    await reconcileSyncBlobsV1(event, userId)
  } catch {
    // Blob GC is best-effort and must not turn a committed sync push into a failure.
  }
  return { conflicts, ackCursor, appliedStorageDelta, appliedObjectsDelta }
}
const SYNC_BLOB_STAGED_TTL_MS = 24 * 60 * 60 * 1000
const SYNC_BLOB_VERSION_RETENTION_MS = 24 * 60 * 60 * 1000
const SYNC_BLOB_DELETE_LEASE_MS = 5 * 60 * 1000
const SYNC_BLOB_GC_LIMIT = 64
async function reconcileStaleSyncBlobChunks(
  event: H3Event,
  userId: string,
  staleBefore: string,
  limit: number
): Promise<number> {
  const db = requireDatabase(event)
  const bucket = getSyncBlobBucket(event)
  if (!bucket) throw new Error('R2 bucket is not available.')
  const now = new Date()
  const abandonedBefore = new Date(now.getTime() - SYNC_BLOB_DELETE_LEASE_MS).toISOString()
  const staleSessions = `
    SELECT session_id
    FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}
    WHERE user_id = ?1 AND created_at < ?2
    ORDER BY created_at, session_id
    LIMIT ?3`
  const [, , chunks] = await db.batch([
    db.prepare(`DELETE FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} WHERE user_id = ?1 AND session_id IN (${staleSessions})`).bind(userId, staleBefore, limit),
    db.prepare(`DELETE FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE} WHERE user_id = ?1 AND session_id IN (${staleSessions})`).bind(userId, staleBefore, limit),
    db.prepare(`
      SELECT c.chunk_id, c.object_key
      FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
      WHERE c.user_id = ?1 AND c.created_at < ?2
        AND (
          c.status IN ('ready', 'delete_failed', 'uploading')
          OR (c.status LIKE 'deleting:%' AND substr(c.status, 10) < ?3)
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
          WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} AS r
          WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
        )
      ORDER BY c.created_at ASC
      LIMIT ?4
    `).bind(userId, staleBefore, abandonedBefore, limit),
  ])
  let deletedChunks = 0
  for (const chunk of readD1ResultRows<{ chunk_id: string, object_key: string }>(chunks)) {
    const claimStatus = `deleting:${new Date().toISOString()}`
    const claimed = await db.prepare(`
      UPDATE ${SYNC_BLOB_CHUNKS_TABLE}
      SET status = ?3
      WHERE user_id = ?1 AND chunk_id = ?2
        AND (
          status IN ('ready', 'delete_failed', 'uploading')
          OR (status LIKE 'deleting:%' AND substr(status, 10) < ?4)
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
          WHERE r.user_id = ?1 AND r.chunk_id = ?2
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} AS r
          WHERE r.user_id = ?1 AND r.chunk_id = ?2
        )
      RETURNING chunk_id
    `).bind(userId, chunk.chunk_id, claimStatus, abandonedBefore).first<{ chunk_id: string }>()
    if (!claimed)
      continue
    try {
      await deleteStorageObject({
        event,
        bucket,
        memoryStorage: syncBlobMemoryStorage,
        externalStorage: null,
        key: chunk.object_key,
        resourceType: 'sync-blob-chunk',
        governanceResourceId: `sync-blob-chunk:${chunk.chunk_id}`,
        actorId: userId,
      })
      await db.batch([
        db.prepare(`DELETE FROM ${SYNC_BLOB_CHUNKS_TABLE} WHERE user_id = ?1 AND chunk_id = ?2 AND status = ?3`).bind(userId, chunk.chunk_id, claimStatus),
        buildSyncQuotaReconcileStatement(db, userId, new Date().toISOString(), false),
      ])
    }
    catch (error) {
      await db.prepare(`
        UPDATE ${SYNC_BLOB_CHUNKS_TABLE}
        SET status = 'delete_failed'
        WHERE user_id = ?1 AND chunk_id = ?2 AND status = ?3
      `).bind(userId, chunk.chunk_id, claimStatus).run().catch(() => {})
      throw error
    }
    deletedChunks += 1
  }
  return deletedChunks
}


export async function reconcileSyncBlobsV1(
  event: H3Event,
  userId: string,
  requestedLimit = SYNC_BLOB_GC_LIMIT
): Promise<{ markedOrphaned: number, deleted: number, deleteFailed: number, deletedChunks: number }> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const bucket = getSyncBlobBucket(event)
  if (!bucket)
    throw new Error('R2 bucket is not available.')

  const limit = Math.min(Math.max(Math.floor(requestedLimit) || SYNC_BLOB_GC_LIMIT, 1), SYNC_BLOB_GC_LIMIT)
  const now = new Date()
  const nowIso = now.toISOString()
  const versionStaleBefore = new Date(now.getTime() - SYNC_BLOB_VERSION_RETENTION_MS).toISOString()
  const staleBefore = new Date(now.getTime() - SYNC_BLOB_STAGED_TTL_MS).toISOString()
  const [markResult, candidates] = await db.batch([
    db.prepare(`
      UPDATE ${SYNC_BLOBS_TABLE}
      SET status = 'orphaned', last_referenced_at = created_at
      WHERE user_id = ?1
        AND status IN ('staged', 'committed', 'ready')
        AND NOT EXISTS (
          SELECT 1
          FROM ${SYNC_ITEMS_TABLE}
          WHERE user_id = ?1
            AND deleted_at IS NULL
            AND payload_ref = 'blob:' || ${SYNC_BLOBS_TABLE}.blob_id
        )
        AND (
          (status IN ('committed', 'ready') AND created_at < ?2)
          OR (status = 'staged' AND created_at < ?3)
        )
    `).bind(userId, versionStaleBefore, staleBefore),
    db.prepare(`
      SELECT blob_id, object_key
      FROM ${SYNC_BLOBS_TABLE}
      WHERE user_id = ?1
        AND status IN ('orphaned', 'delete_failed')
        AND COALESCE(last_referenced_at, created_at) < ?2
      ORDER BY COALESCE(last_referenced_at, created_at) ASC
      LIMIT ?3
    `).bind(userId, staleBefore, limit),
  ])

  let deleted = 0
  let deleteFailed = 0
  for (const candidate of readD1ResultRows<{ blob_id: string, object_key: string }>(candidates)) {
    const claimed = await db.prepare(`
      UPDATE ${SYNC_BLOBS_TABLE}
      SET status = 'deleting', last_referenced_at = ?3
      WHERE user_id = ?1 AND blob_id = ?2
        AND status IN ('orphaned', 'delete_failed')
        AND NOT EXISTS (
          SELECT 1
          FROM ${SYNC_ITEMS_TABLE}
          WHERE user_id = ?1 AND deleted_at IS NULL AND payload_ref = 'blob:' || ?2
        )
      RETURNING blob_id
    `).bind(userId, candidate.blob_id, nowIso).first<{ blob_id: string }>()
    if (!claimed) {
      await db.prepare(`
        UPDATE ${SYNC_BLOBS_TABLE}
        SET status = 'committed', last_referenced_at = ?3
        WHERE user_id = ?1 AND blob_id = ?2 AND status IN ('orphaned', 'delete_failed')
          AND EXISTS (
            SELECT 1
            FROM ${SYNC_ITEMS_TABLE}
            WHERE user_id = ?1 AND deleted_at IS NULL AND payload_ref = 'blob:' || ?2
          )
      `).bind(userId, candidate.blob_id, nowIso).run()
      continue
    }

    try {
      if (candidate.object_key.startsWith('chunks:')) {
        await db.batch([
          db.prepare(`DELETE FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} WHERE user_id = ?1 AND blob_id = ?2`).bind(userId, candidate.blob_id),
          db.prepare(`
            UPDATE ${SYNC_BLOBS_TABLE}
            SET status = 'deleted', logical_version = NULL
            WHERE user_id = ?1 AND blob_id = ?2 AND status = 'deleting'
          `).bind(userId, candidate.blob_id),
          buildSyncQuotaReconcileStatement(db, userId, nowIso, false),
        ])
      } else {
        await deleteStorageObject({
          event,
          bucket,
          memoryStorage: syncBlobMemoryStorage,
          externalStorage: null,
          key: candidate.object_key,
          resourceType: 'sync-blob',
          governanceResourceId: `sync-blob:${candidate.blob_id}`,
          actorId: userId,
        })
        await db.batch([
          db.prepare(`
            UPDATE ${SYNC_BLOBS_TABLE}
            SET status = 'deleted', logical_version = NULL
            WHERE user_id = ?1 AND blob_id = ?2 AND status = 'deleting'
          `).bind(userId, candidate.blob_id),
          buildSyncQuotaReconcileStatement(db, userId, nowIso, false),
        ])
      }
      deleted += 1
    } catch {
      await db.prepare(`
        UPDATE ${SYNC_BLOBS_TABLE}
        SET status = 'delete_failed', last_referenced_at = ?
        WHERE user_id = ? AND blob_id = ? AND status = 'deleting'
      `).bind(nowIso, userId, candidate.blob_id).run()
      deleteFailed += 1
    }
  }

  const deletedChunks = await reconcileStaleSyncBlobChunks(event, userId, staleBefore, limit)
  return {
    markedOrphaned: Number(markResult.meta?.changes ?? 0),
    deleted,
    deleteFailed,
    deletedChunks,
  }
}

async function getServerCursor(db: D1Database, userId: string) {
  const row = await db.prepare(`SELECT MAX(cursor) AS cursor FROM ${SYNC_OPLOG_TABLE} WHERE user_id = ?`).bind(userId).first()
  return Number(row?.cursor ?? 0)
}

export async function pullSyncItemsV1(
  event: H3Event,
  userId: string,
  deviceId: string,
  cursor: number,
  limit: number
) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const safeLimit = Math.min(Math.max(limit, 1), 200)
  const fallbackCursor = Math.max(0, Math.floor(cursor))
  // The page, its items and the session's new cursor in one round trip and one transaction; they were
  // three. The items were read with an `IN` list of the page's item ids — past 99 distinct items, more
  // parameters than D1 binds, with the 200-entry default page. They are the page's own subquery now.
  const page = `
    SELECT cursor, item_id
    FROM ${SYNC_OPLOG_TABLE}
    WHERE user_id = ?1 AND cursor > ?2
    ORDER BY cursor ASC
    LIMIT ?3`
  const [oplogResult, itemResult] = await db.batch([
    db.prepare(`
      SELECT cursor, item_id, op_seq, op_hash, op_type, updated_at, device_id
      FROM ${SYNC_OPLOG_TABLE}
      WHERE user_id = ?1 AND cursor > ?2
      ORDER BY cursor ASC
      LIMIT ?3
    `).bind(userId, cursor, safeLimit),
    db.prepare(`
      SELECT * FROM ${SYNC_ITEMS_TABLE}
      WHERE user_id = ?1 AND item_id IN (SELECT item_id FROM (${page}))
    `).bind(userId, cursor, safeLimit),
    db.prepare(`
      UPDATE ${SYNC_SESSIONS_TABLE}
      SET last_cursor = COALESCE((SELECT MAX(cursor) FROM (${page})), ?4),
        last_pull_at = ?5,
        last_error_code = NULL
      WHERE user_id = ?1 AND device_id = ?6
    `).bind(userId, cursor, safeLimit, fallbackCursor, new Date().toISOString(), deviceId),
  ])

  const oplog = ((oplogResult?.results ?? []) as Array<Record<string, unknown>>).map(row => ({
    cursor: Number(row.cursor),
    item_id: row.item_id as string,
    op_seq: Number(row.op_seq),
    op_hash: row.op_hash as string,
    op_type: row.op_type as 'upsert' | 'delete',
    updated_at: row.updated_at as string,
    device_id: row.device_id as string,
  })) as SyncOplogItem[]

  const items: SyncItemOutput[] = ((itemResult?.results ?? []) as Array<Record<string, unknown>>).map(row => ({
    item_id: row.item_id as string,
    type: row.type as string,
    schema_version: Number(row.schema_version),
    payload_enc: row.payload_enc as string | null,
    payload_ref: row.payload_ref as string | null,
    meta_plain: row.meta_plain ? JSON.parse(row.meta_plain as string) : null,
    payload_size: row.payload_size == null ? null : Number(row.payload_size),
    updated_at: row.updated_at as string,
    deleted_at: row.deleted_at as string | null,
    device_id: row.updated_by_device_id as string | null,
  }))

  const lastOplog = oplog.at(-1)
  const nextCursor = lastOplog ? lastOplog.cursor : cursor
  return { items, oplog, nextCursor }
}

interface SyncBlobUploadOptions {
  itemId?: string
  logicalVersion?: string
  sha256?: string
  sizeBytes?: number
}

interface SyncBlobRecord {
  blob_id: string
  object_key: string
  sha256: string
  size_bytes: number
  content_type: string | null
  storage_channel?: string
  storage_provider?: string
}
export async function findExistingSyncBlob(
  event: H3Event,
  userId: string,
  itemId?: string,
  logicalVersion?: string,
  expected?: Pick<SyncBlobUploadOptions, 'sha256' | 'sizeBytes'>
) {
  const normalizedItemId = itemId?.trim() || ''
  const normalizedLogicalVersion = logicalVersion?.trim() || ''
  if (!normalizedItemId || !normalizedLogicalVersion) return null

  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const existing = await db.prepare(`
    SELECT blob_id, object_key, sha256, size_bytes, content_type
    FROM ${SYNC_BLOBS_TABLE}
    WHERE user_id = ?1 AND item_id = ?2 AND logical_version IN (?3, ?3 || '#' || ?4)
      AND (?4 IS NULL OR sha256 = ?4)
      AND status IN ('staged', 'committed', 'ready')
    LIMIT 1
  `).bind(userId, normalizedItemId, normalizedLogicalVersion, expected?.sha256 ?? null).first<SyncBlobRecord>()
  if (!existing) return null
  if (expected?.sha256 && existing.sha256 !== expected.sha256) return null
  if (expected?.sizeBytes !== undefined && Number(existing.size_bytes) !== expected.sizeBytes) return null

  return {
    blobId: existing.blob_id,
    objectKey: existing.object_key,
    sha256: existing.sha256,
    sizeBytes: Number(existing.size_bytes),
    storageChannel: 'existing',
    storageProvider: 'existing',
    uploadRetry: undefined,
    deduplicated: true
  }
}

function stageBlobStatements(
  db: D1Database,
  userId: string,
  blob: { blobId: string, objectKey: string, sha256: string, sizeBytes: number, contentType: string, itemId: string | null, logicalVersion: string | null },
) {
  const now = new Date().toISOString()
  return [
    db.prepare(`
      INSERT OR IGNORE INTO ${SYNC_BLOBS_TABLE}
        (user_id, blob_id, object_key, sha256, size_bytes, content_type, created_at, status, item_id, logical_version)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'staged', ?8,
        CASE WHEN EXISTS (
          SELECT 1 FROM ${SYNC_BLOBS_TABLE}
          WHERE user_id = ?1 AND item_id = ?8 AND logical_version = ?9 AND sha256 <> ?4
        ) THEN ?9 || '#' || ?4 ELSE ?9 END
      FROM ${SYNC_QUOTAS_TABLE}
      WHERE user_id = ?1 AND ?5 <= item_limit
        AND used_storage_bytes + ?5 <= storage_limit_bytes
        AND used_objects + 1 <= object_limit
    `).bind(userId, blob.blobId, blob.objectKey, blob.sha256, blob.sizeBytes, blob.contentType, now, blob.itemId, blob.logicalVersion),
    db.prepare(`
      UPDATE ${SYNC_QUOTAS_TABLE}
      SET used_storage_bytes = used_storage_bytes + ?1, used_objects = used_objects + 1, updated_at = ?2
      WHERE user_id = ?3 AND EXISTS (
        SELECT 1 FROM ${SYNC_BLOBS_TABLE} WHERE user_id = ?3 AND blob_id = ?4
      )
    `).bind(blob.sizeBytes, now, userId, blob.blobId),
  ]
}

export async function uploadSyncBlob(
  event: H3Event,
  userId: string,
  file: File,
  options: SyncBlobUploadOptions = {}
) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const bucket = getSyncBlobBucket(event)
  if (!bucket)
    throw new Error('R2 bucket is not available.')

  const itemId = options.itemId?.trim() || null
  const logicalVersion = options.logicalVersion?.trim() || null
  const existing = await findExistingSyncBlob(
    event,
    userId,
    itemId ?? undefined,
    logicalVersion ?? undefined,
    options
  )
  if (existing) return existing

  const quota = await validateQuota(event, userId, { storageDelta: file.size, objectsDelta: 1, itemSize: file.size })
  if (!quota.ok)
    throw createSyncError(quota.code!, 403, 'Quota exceeded')

  const arrayBuffer = await file.arrayBuffer()
  const sizeBytes = Number(file.size || arrayBuffer.byteLength)
  const blobId = randomUUID()
  const objectKey = `${userId}/${blobId}`
  const contentType = file.type || 'application/octet-stream'
  const stored = await putStorageObject({
    event,
    bucket,
    memoryStorage: syncBlobMemoryStorage,
    externalStorage: null,
    key: objectKey,
    data: Buffer.from(arrayBuffer),
    contentType,
    resourceType: 'sync-blob',
    governanceResourceId: `sync-blob:${blobId}`,
    actorId: userId,
  })
  let staged = false
  try {
    if ((options.sha256 && stored.sha256 !== options.sha256)
      || (options.sizeBytes !== undefined && options.sizeBytes !== sizeBytes)) {
      throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Blob content does not match its declared hash or size')
    }
    const blob = { blobId, objectKey, sha256: stored.sha256, sizeBytes, contentType, itemId, logicalVersion }
    const [insert] = await db.batch(stageBlobStatements(db, userId, blob))
    staged = insert.meta.changes > 0
    if (!staged) {
      const winner = await findExistingSyncBlob(event, userId, options.itemId, options.logicalVersion, blob)
      if (winner)
        return winner
      const latest = await validateQuota(event, userId, { storageDelta: sizeBytes, objectsDelta: 1, itemSize: sizeBytes })
      if (!latest.ok)
        throw createSyncError(latest.code!, 403, 'Quota exceeded')
      throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Blob version unavailable')
    }
    return {
      blobId,
      objectKey,
      sha256: stored.sha256,
      sizeBytes,
      storageChannel: stored.storageChannel,
      storageProvider: stored.storageProvider,
      uploadRetry: stored.uploadRetry,
      deduplicated: false,
    }
  }
  finally {
    if (!staged) {
      await deleteStorageObject({
        event,
        bucket,
        memoryStorage: syncBlobMemoryStorage,
        externalStorage: null,
        key: objectKey,
        resourceType: 'sync-blob',
        governanceResourceId: `sync-blob:${blobId}`,
        actorId: userId,
      }).catch(() => {})
    }
  }
}

export interface SyncBlobChunkDescriptor {
  index: number
  sha256: string
  sizeBytes: number
}

export interface SyncBlobChunkPrepareResult {
  action: 'reuse' | 'upload'
  blob?: { blobId: string, objectKey: string, sha256: string, sizeBytes: number }
  sessionId?: string
  missing: SyncBlobChunkDescriptor[]
}

export async function prepareSyncBlobChunks(
  event: H3Event,
  userId: string,
  options: {
    itemId: string
    logicalVersion: string
    sha256: string
    sizeBytes: number
    chunkSize: number
    chunks: SyncBlobChunkDescriptor[]
  }
): Promise<SyncBlobChunkPrepareResult> {
  if (options.chunks.length > MAX_CHUNKED_BLOB_CHUNKS || options.sizeBytes > MAX_CHUNKED_BLOB_BYTES) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Chunked blob exceeds maximum allowed size')
  }

  const existing = await findExistingSyncBlob(event, userId, options.itemId, options.logicalVersion, {
    sha256: options.sha256,
    sizeBytes: options.sizeBytes
  })
  if (existing) {
    return {
      action: 'reuse',
      blob: {
        blobId: existing.blobId,
        objectKey: existing.objectKey,
        sha256: existing.sha256,
        sizeBytes: existing.sizeBytes
      },
      missing: []
    }
  }

  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)

  const uniqueChunkKeys = Array.from(new Set(options.chunks.map(chunk => chunk.sha256)))
  const pendingRow = uniqueChunkKeys.length
    ? await db.prepare(`
        SELECT COALESCE(SUM(c.size_bytes), 0) AS total
        FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
        WHERE c.user_id = ?1
          AND c.status IN ('uploading', 'ready', 'delete_failed')
          AND c.sha256 IN (SELECT CAST(value AS TEXT) FROM json_each(?2))
          AND NOT EXISTS (
            SELECT 1
            FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
            JOIN ${SYNC_BLOBS_TABLE} AS b
              ON b.user_id = r.user_id AND b.blob_id = r.blob_id AND b.status <> 'deleted'
            WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
          )
      `).bind(userId, JSON.stringify(uniqueChunkKeys)).first<{ total?: number | string }>()
    : null
  const alreadyPendingBytes = Number(pendingRow?.total ?? 0)

  const quotaCheck = await validateQuota(event, userId, {
    storageDelta: Math.max(0, options.sizeBytes - alreadyPendingBytes),
    objectsDelta: 1,
    itemSize: options.sizeBytes,
  })
  if (!quotaCheck.ok) {
    throw createSyncError(quotaCheck.code!, 403, 'Quota exceeded')
  }
  const identity = [userId, options.itemId, options.logicalVersion, options.sha256]
  const sessionQuery = `
    SELECT session_id FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}
    WHERE user_id = ?1 AND item_id = ?2 AND logical_version = ?3 AND payload_sha256 = ?4`
  const [session, , , missing] = await db.batch([
    db.prepare(`
      INSERT INTO ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}
        (user_id, item_id, logical_version, payload_sha256, session_id, size_bytes, chunk_size, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT(user_id, item_id, logical_version, payload_sha256) DO UPDATE SET
        size_bytes = excluded.size_bytes, chunk_size = excluded.chunk_size, created_at = excluded.created_at
      RETURNING session_id
    `).bind(...identity, randomUUID(), options.sizeBytes, options.chunkSize, new Date().toISOString()),
    db.prepare(`
      DELETE FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE}
      WHERE user_id = ?1 AND session_id = (${sessionQuery})
    `).bind(...identity),
    db.prepare(`
      INSERT INTO ${SYNC_BLOB_UPLOAD_REFS_TABLE}
        (user_id, session_id, chunk_index, chunk_id, sha256, size_bytes)
      SELECT ?1, (${sessionQuery}), json_extract(entry.value, '$.index'), COALESCE(chunk.chunk_id, ''),
             json_extract(entry.value, '$.sha256'), json_extract(entry.value, '$.sizeBytes')
      FROM json_each(?5) AS entry
      LEFT JOIN ${SYNC_BLOB_CHUNKS_TABLE} AS chunk ON chunk.user_id = ?1 AND chunk.status = 'ready'
        AND chunk.sha256 = json_extract(entry.value, '$.sha256')
        AND chunk.size_bytes = json_extract(entry.value, '$.sizeBytes')
    `).bind(...identity, JSON.stringify(options.chunks)),
    db.prepare(`
      SELECT chunk_index AS "index", sha256, size_bytes AS sizeBytes FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE}
      WHERE user_id = ?1 AND session_id = (${sessionQuery}) AND chunk_id = ''
      ORDER BY chunk_index
    `).bind(...identity),
  ])
  const sessionId = readD1ResultRows<{ session_id: string }>(session)[0].session_id
  return { action: 'upload', sessionId, missing: readD1ResultRows<SyncBlobChunkDescriptor>(missing) }
}

export async function uploadSyncBlobChunk(
  event: H3Event,
  userId: string,
  sessionId: string,
  chunk: SyncBlobChunkDescriptor,
  file: File
): Promise<{ chunkId: string, sha256: string, sizeBytes: number }> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const expected = await db.prepare(`
    SELECT sha256, size_bytes, chunk_id
    FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE}
    WHERE user_id = ? AND session_id = ? AND chunk_index = ?
  `).bind(userId, sessionId, chunk.index).first<{ sha256: string, size_bytes: number, chunk_id: string }>()
  if (!expected || expected.sha256 !== chunk.sha256 || Number(expected.size_bytes) !== chunk.sizeBytes) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Unknown or invalid upload chunk')
  }
  if (expected.chunk_id) {
    return { chunkId: expected.chunk_id, sha256: expected.sha256, sizeBytes: Number(expected.size_bytes) }
  }

  const bytes = Buffer.from(await file.arrayBuffer())
  const actualSha256 = createHash('sha256').update(bytes).digest('hex')
  if (bytes.byteLength !== chunk.sizeBytes || actualSha256 !== chunk.sha256) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Upload chunk does not match its hash or size')
  }
  const existing = await db.prepare(`
    SELECT chunk_id, object_key, status
    FROM ${SYNC_BLOB_CHUNKS_TABLE}
    WHERE user_id = ? AND sha256 = ? AND size_bytes = ?
    LIMIT 1
  `).bind(userId, chunk.sha256, chunk.sizeBytes).first<{ chunk_id: string, object_key: string, status: string }>()
  let chunkId = existing?.status === 'ready' ? existing.chunk_id : undefined
  if (!chunkId) {
    if (existing?.status === 'uploading' || existing?.status?.startsWith('deleting')) {
      throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Upload chunk is temporarily busy; retry')
    }
    // Ensure quota row exists and check limit before atomically reserving pending chunk storage in D1.
    const quotaCheck = await validateQuota(event, userId, {
      storageDelta: existing?.status === 'delete_failed' ? 0 : chunk.sizeBytes,
      objectsDelta: 0,
    })
    if (!quotaCheck.ok) {
      throw createSyncError(quotaCheck.code!, 403, 'Quota exceeded')
    }
    chunkId = chunk.sha256
    const objectKey = `${userId}/sync-chunks/${chunk.sha256}`
    const bucket = getSyncBlobBucket(event)
    if (!bucket) throw new Error('R2 bucket is not available.')
    const reserveNow = new Date().toISOString()

    let reservedNew = false
    if (existing?.status === 'delete_failed') {
      const reclaimed = await db.prepare(`
        UPDATE ${SYNC_BLOB_CHUNKS_TABLE}
        SET status = 'uploading', created_at = ?3
        WHERE user_id = ?1 AND chunk_id = ?2 AND status = 'delete_failed'
        RETURNING chunk_id
      `).bind(userId, chunkId, reserveNow).first<{ chunk_id: string }>()
      if (!reclaimed) {
        throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Upload chunk state changed; retry')
      }
      reservedNew = true
    }
    else {
      const [reserveResult] = await db.batch([
        db.prepare(`
          INSERT OR IGNORE INTO ${SYNC_BLOB_CHUNKS_TABLE}
            (user_id, chunk_id, sha256, size_bytes, object_key, created_at, status)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'uploading'
          FROM ${SYNC_QUOTAS_TABLE}
          WHERE user_id = ?1 AND used_storage_bytes + ?4 <= storage_limit_bytes
          RETURNING chunk_id
        `).bind(userId, chunkId, chunk.sha256, chunk.sizeBytes, objectKey, reserveNow),
        buildSyncQuotaReconcileStatement(db, userId, reserveNow),
      ]).catch((error: unknown) => {
        const column = /NOT NULL constraint failed: sync_quotas_v1\.(used_objects|used_storage_bytes)/.exec(String(error))?.[1]
        if (column)
          throw createSyncError(column === 'used_objects' ? 'QUOTA_OBJECT_EXCEEDED' : 'QUOTA_STORAGE_EXCEEDED', 403, 'Quota exceeded')
        throw error
      })
      reservedNew = readD1ResultRows<{ chunk_id: string }>(reserveResult).length > 0
      if (!reservedNew) {
        const current = await db.prepare(`
          SELECT chunk_id, status
          FROM ${SYNC_BLOB_CHUNKS_TABLE}
          WHERE user_id = ?1 AND sha256 = ?2 AND size_bytes = ?3
          LIMIT 1
        `).bind(userId, chunk.sha256, chunk.sizeBytes).first<{ chunk_id: string, status: string }>()
        if (current?.status === 'ready') {
          chunkId = current.chunk_id
        }
        else if (current) {
          throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Upload chunk is temporarily busy; retry')
        }
        else {
          throw createSyncError('QUOTA_STORAGE_EXCEEDED', 403, 'Quota exceeded')
        }
      }
    }

    if (reservedNew) {
      let wroteR2 = false
      try {
        await putStorageObject({
          event,
          bucket,
          memoryStorage: syncBlobMemoryStorage,
          externalStorage: null,
          key: objectKey,
          data: bytes,
          contentType: file.type || 'application/octet-stream',
          resourceType: 'sync-blob-chunk',
          governanceResourceId: `sync-blob-chunk:${chunkId}`,
          actorId: userId,
        })
        wroteR2 = true
        await db.prepare(`
          UPDATE ${SYNC_BLOB_CHUNKS_TABLE}
          SET status = 'ready'
          WHERE user_id = ?1 AND chunk_id = ?2 AND status = 'uploading'
        `).bind(userId, chunkId).run()
      }
      catch (error) {
        let shouldReleaseRow = !wroteR2
        if (wroteR2) {
          try {
            await deleteStorageObject({
              event,
              bucket,
              memoryStorage: syncBlobMemoryStorage,
              externalStorage: null,
              key: objectKey,
              resourceType: 'sync-blob-chunk',
              governanceResourceId: `sync-blob-chunk:${chunkId}`,
              actorId: userId,
            })
            shouldReleaseRow = true
          }
          catch {
            // Keep the chunk row charged as `delete_failed` so future GC sweeps can retry
            // removing the orphaned R2 object rather than leaking uncharged storage.
            await db.prepare(`
              UPDATE ${SYNC_BLOB_CHUNKS_TABLE}
              SET status = 'delete_failed'
              WHERE user_id = ?1 AND chunk_id = ?2 AND status = 'uploading'
            `).bind(userId, chunkId).run().catch(() => {})
          }
        }
        if (shouldReleaseRow) {
          await db.batch([
            db.prepare(`
              DELETE FROM ${SYNC_BLOB_CHUNKS_TABLE}
              WHERE user_id = ?1 AND chunk_id = ?2 AND status = 'uploading'
            `).bind(userId, chunkId),
            buildSyncQuotaReconcileStatement(db, userId, new Date().toISOString(), false),
          ]).catch(() => {})
        }
        throw error
      }
    }
  }
  const linked = await db.prepare(`
    UPDATE ${SYNC_BLOB_UPLOAD_REFS_TABLE}
    SET chunk_id = ?1
    WHERE user_id = ?2 AND session_id = ?3 AND chunk_index = ?4 AND sha256 = ?5 AND size_bytes = ?6
      AND EXISTS (
        SELECT 1 FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
        WHERE c.user_id = ?2 AND c.chunk_id = ?1 AND c.status = 'ready'
      )
    RETURNING chunk_id
  `).bind(chunkId, userId, sessionId, chunk.index, chunk.sha256, chunk.sizeBytes).first<{ chunk_id: string }>()
  if (!linked) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Upload chunk or session is no longer ready; retry')
  }
  return { chunkId, sha256: chunk.sha256, sizeBytes: chunk.sizeBytes }
}

export async function commitSyncBlobChunks(
  event: H3Event,
  userId: string,
  sessionId: string
) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const session = await db.prepare(`
    SELECT item_id, logical_version, payload_sha256, size_bytes
    FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}
    WHERE user_id = ? AND session_id = ?
  `).bind(userId, sessionId).first<{
    item_id: string
    logical_version: string
    payload_sha256: string
    size_bytes: number
  }>()
  if (!session) throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Upload session not found')

  const expectedSizeBytes = Number(session.size_bytes)
  if (!Number.isSafeInteger(expectedSizeBytes) || expectedSizeBytes <= 0 || expectedSizeBytes > MAX_CHUNKED_BLOB_BYTES) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Chunked blob exceeds maximum allowed size')
  }

  const [expectedRefCountRow, refs] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS total
      FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE}
      WHERE user_id = ? AND session_id = ?
    `).bind(userId, sessionId).first<{ total?: number | string }>(),
    db.prepare(`
      SELECT r.chunk_index, r.chunk_id, r.sha256, r.size_bytes, c.object_key
      FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} AS r
      JOIN ${SYNC_BLOB_CHUNKS_TABLE} AS c
        ON c.user_id = r.user_id AND c.chunk_id = r.chunk_id AND c.status = 'ready'
      WHERE r.user_id = ? AND r.session_id = ?
      ORDER BY r.chunk_index ASC
    `).bind(userId, sessionId).all<{
      chunk_index: number
      chunk_id: string
      sha256: string
      size_bytes: number
      object_key: string
    }>(),
  ])
  const readyRefs = refs.results ?? []
  const expectedRefCount = Number(expectedRefCountRow?.total ?? 0)
  if (
    !readyRefs.length
    || readyRefs.length > MAX_CHUNKED_BLOB_CHUNKS
    || readyRefs.length !== expectedRefCount
    || readyRefs.some((ref, idx) => Number(ref.chunk_index) !== idx)
  ) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Not all upload chunks are ready')
  }

  const existingBeforeHash = await findExistingSyncBlob(event, userId, session.item_id, session.logical_version, {
    sha256: session.payload_sha256,
    sizeBytes: expectedSizeBytes
  })
  if (existingBeforeHash) {
    await db.batch([
      db.prepare(`DELETE FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} WHERE user_id = ? AND session_id = ?`).bind(userId, sessionId),
      db.prepare(`DELETE FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE} WHERE user_id = ? AND session_id = ?`).bind(userId, sessionId),
    ])
    return existingBeforeHash
  }

  const uniqueCommitChunkIds = Array.from(new Set(readyRefs.map(ref => ref.chunk_id)))
  const commitPendingRow = await db.prepare(`
    SELECT COALESCE(SUM(c.size_bytes), 0) AS total
    FROM ${SYNC_BLOB_CHUNKS_TABLE} AS c
    WHERE c.user_id = ?1
      AND c.chunk_id IN (SELECT CAST(value AS TEXT) FROM json_each(?2))
      AND (c.status IN ('uploading', 'ready', 'delete_failed') OR c.status LIKE 'deleting%')
      AND NOT EXISTS (
        SELECT 1
        FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
        JOIN ${SYNC_BLOBS_TABLE} AS b
          ON b.user_id = r.user_id AND b.blob_id = r.blob_id AND b.status <> 'deleted'
        WHERE r.user_id = c.user_id AND r.chunk_id = c.chunk_id
      )
  `).bind(userId, JSON.stringify(uniqueCommitChunkIds)).first<{ total?: number | string }>()
  const commitPendingBytes = Number(commitPendingRow?.total ?? 0)

  const quotaCheck = await validateQuota(event, userId, {
    storageDelta: Math.max(0, expectedSizeBytes - commitPendingBytes),
    objectsDelta: 1,
    itemSize: expectedSizeBytes,
  })
  if (!quotaCheck.ok) {
    throw createSyncError(quotaCheck.code!, 403, 'Quota exceeded')
  }

  const bucket = getSyncBlobBucket(event)
  if (!bucket) throw new Error('R2 bucket is not available.')

  // Incrementally stream-hash every chunk so peak memory stays bounded to a single chunk
  // instead of concatenating the entire blob in Cloudflare Workers' 128 MiB isolate.
  const hasher = createHash('sha256')
  let totalBytes = 0
  for (const ref of readyRefs) {
    const object = await bucket.get(ref.object_key)
    if (!object) throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Upload chunk is unavailable')

    let chunkBytes = 0
    if (object.body && typeof (object.body as ReadableStream<Uint8Array>).getReader === 'function') {
      const reader = (object.body as ReadableStream<Uint8Array>).getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            hasher.update(value)
            chunkBytes += value.byteLength
            if (totalBytes + chunkBytes > expectedSizeBytes) {
              await reader.cancel().catch(() => {})
              throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Chunked payload exceeds declared size')
            }
          }
        }
      }
      finally {
        reader.releaseLock()
      }
    }
    else {
      const chunkBuffer = new Uint8Array(await object.arrayBuffer())
      hasher.update(chunkBuffer)
      chunkBytes = chunkBuffer.byteLength
    }

    if (chunkBytes !== Number(ref.size_bytes)) {
      throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Upload chunk size mismatch')
    }
    totalBytes += chunkBytes
  }

  const payloadSha256 = hasher.digest('hex')
  if (totalBytes !== expectedSizeBytes || payloadSha256 !== session.payload_sha256) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Chunked payload does not match its manifest')
  }

  const blobId = randomUUID()
  const chunkRefPayload = JSON.stringify(
    readyRefs.map(ref => ({ chunkIndex: ref.chunk_index, chunkId: ref.chunk_id })),
  )

  const commitNow = new Date().toISOString()
  // Commit the blob, link chunk refs (converting pending chunk reservations to blob storage),
  // reconcile and enforce quota atomically, and delete the upload session in one D1 batch.
  const batchResults = await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO ${SYNC_BLOBS_TABLE}
        (user_id, blob_id, object_key, sha256, size_bytes, content_type, created_at, status, item_id, logical_version)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'staged', ?8,
        CASE WHEN EXISTS (
          SELECT 1 FROM ${SYNC_BLOBS_TABLE}
          WHERE user_id = ?1 AND item_id = ?8 AND logical_version = ?9 AND sha256 <> ?4
        ) THEN ?9 || '#' || ?4 ELSE ?9 END
      FROM ${SYNC_QUOTAS_TABLE}
      WHERE user_id = ?1 AND ?5 <= item_limit
        AND EXISTS (
          SELECT 1 FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE} AS s
          WHERE s.user_id = ?1 AND s.session_id = ?10
        )
        AND (
          SELECT COUNT(*)
          FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE} AS r
          JOIN ${SYNC_BLOB_CHUNKS_TABLE} AS c
            ON c.user_id = r.user_id AND c.chunk_id = r.chunk_id AND c.status = 'ready'
          WHERE r.user_id = ?1 AND r.session_id = ?10
        ) = ?11
      RETURNING blob_id
    `).bind(userId, blobId, `chunks:${blobId}`, payloadSha256, totalBytes, 'text/plain;charset=utf-8', commitNow, session.item_id, session.logical_version, sessionId, readyRefs.length),
    db.prepare(`
      INSERT INTO ${SYNC_BLOB_CHUNK_REFS_TABLE} (user_id, blob_id, chunk_index, chunk_id)
      SELECT
        ?1,
        ?2,
        CAST(json_extract(value, '$.chunkIndex') AS INTEGER),
        CAST(json_extract(value, '$.chunkId') AS TEXT)
      FROM json_each(?3)
      WHERE EXISTS (
        SELECT 1 FROM ${SYNC_BLOBS_TABLE}
        WHERE user_id = ?1 AND blob_id = ?2
      )
    `).bind(userId, blobId, chunkRefPayload),
    buildSyncQuotaReconcileStatement(db, userId, commitNow),
    db.prepare(`
      DELETE FROM ${SYNC_BLOB_UPLOAD_REFS_TABLE}
      WHERE user_id = ?1 AND session_id = ?2
        AND EXISTS (
          SELECT 1 FROM ${SYNC_BLOBS_TABLE}
          WHERE user_id = ?1 AND blob_id = ?3
        )
    `).bind(userId, sessionId, blobId),
    db.prepare(`
      DELETE FROM ${SYNC_BLOB_UPLOAD_SESSIONS_TABLE}
      WHERE user_id = ?1 AND session_id = ?2
        AND EXISTS (
          SELECT 1 FROM ${SYNC_BLOBS_TABLE}
          WHERE user_id = ?1 AND blob_id = ?3
        )
    `).bind(userId, sessionId, blobId),
  ]).catch((error: unknown) => {
    const column = /NOT NULL constraint failed: sync_quotas_v1\.(used_objects|used_storage_bytes)/.exec(String(error))?.[1]
    if (column)
      throw createSyncError(column === 'used_objects' ? 'QUOTA_OBJECT_EXCEEDED' : 'QUOTA_STORAGE_EXCEEDED', 403, 'Quota exceeded')
    throw error
  })

  const insertedBlob = readD1ResultRows<{ blob_id: string }>(batchResults[0]).length
  if (insertedBlob < 1) {
    const winner = await findExistingSyncBlob(event, userId, session.item_id, session.logical_version, {
      sha256: payloadSha256,
      sizeBytes: totalBytes,
    })
    if (winner)
      return winner
    const latestQuota = await validateQuota(event, userId, {
      storageDelta: Math.max(0, totalBytes - commitPendingBytes),
      objectsDelta: 1,
      itemSize: totalBytes,
    })
    if (!latestQuota.ok)
      throw createSyncError(latestQuota.code!, 403, 'Quota exceeded')
    throw createSyncError('SYNC_INVALID_PAYLOAD', 409, 'Blob version unavailable')
  }

  return {
    blobId,
    objectKey: `chunks:${blobId}`,
    sha256: payloadSha256,
    sizeBytes: totalBytes,
    storageChannel: 'r2-chunks',
    storageProvider: 'r2',
    uploadRetry: undefined,
    deduplicated: false
  }
}

/**
 * A blob to stream to its owner: the R2 body is handed through rather than read whole into the
 * isolate first. `byteLength` is the stored object's own size, for `Content-Length`.
 */
export async function getSyncBlob(event: H3Event, userId: string, blobId: string): Promise<{
  body: ReadableStream<Uint8Array>
  byteLength: number
  contentType: string
  sha256: string
  sizeBytes: number
  objectKey: string
} | null> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const bucket = getSyncBlobBucket(event)
  if (!bucket)
    throw new Error('R2 bucket is not available.')

  const row = await db.prepare(`
    SELECT object_key, sha256, size_bytes, content_type
    FROM ${SYNC_BLOBS_TABLE}
    WHERE user_id = ? AND blob_id = ? AND status <> 'deleted'
  `).bind(userId, blobId).first<{ object_key: string, sha256: string, size_bytes: number, content_type: string | null }>()

  if (!row)
    return null
  if (row.object_key.startsWith('chunks:')) {
    const refs = await db.prepare(`
      SELECT r.chunk_index, c.object_key
      FROM ${SYNC_BLOB_CHUNK_REFS_TABLE} AS r
      JOIN ${SYNC_BLOB_CHUNKS_TABLE} AS c
        ON c.user_id = r.user_id AND c.chunk_id = r.chunk_id AND c.status = 'ready'
      WHERE r.user_id = ? AND r.blob_id = ?
      ORDER BY r.chunk_index ASC
    `).bind(userId, blobId).all<{ chunk_index: number, object_key: string }>()
    if (!refs.results?.length || refs.results.some((ref, index) => ref.chunk_index !== index)) return null
    let index = 0
    let remaining = Number(row.size_bytes)
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await bucket.get(refs.results[index++].object_key)
        if (!chunk)
          throw new Error('Sync Blob chunk is unavailable.')
        const bytes = new Uint8Array(await chunk.arrayBuffer())
        remaining -= bytes.byteLength
        if (remaining < 0 || (index === refs.results.length && remaining !== 0))
          throw new Error('Sync Blob chunk size mismatch.')
        controller.enqueue(bytes)
        if (index === refs.results.length)
          controller.close()
      }
    })
    return {
      body,
      byteLength: Number(row.size_bytes),
      contentType: row.content_type || 'application/octet-stream',
      sha256: row.sha256,
      sizeBytes: Number(row.size_bytes),
      objectKey: row.object_key,
    }
  }


  const object = await bucket.get(row.object_key)
  if (!object)
    return null

  const contentType = row.content_type || object.httpMetadata?.contentType || 'application/octet-stream'
  const sizeBytes = Number(row.size_bytes ?? object.size)

  return {
    body: object.body as unknown as ReadableStream<Uint8Array>,
    byteLength: object.size,
    contentType,
    sha256: row.sha256,
    sizeBytes,
    objectKey: row.object_key,
  }
}

export async function registerKey(event: H3Event, userId: string, deviceId: string, payload: { keyType: string, encryptedKey: string, recoveryCodeHash?: string | null }) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const now = new Date().toISOString()
  const recoveryCodeHash = await maybeHashRecoveryCode(payload.recoveryCodeHash)
  await db.prepare(`
    INSERT INTO ${SYNC_KEYRINGS_TABLE} (user_id, device_id, key_type, encrypted_key, recovery_code_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, key_type) DO UPDATE SET
      encrypted_key = excluded.encrypted_key,
      recovery_code_hash = COALESCE(excluded.recovery_code_hash, ${SYNC_KEYRINGS_TABLE}.recovery_code_hash),
      created_at = excluded.created_at
  `).bind(userId, deviceId, payload.keyType, payload.encryptedKey, recoveryCodeHash, now).run()

  return { keyringId: `${userId}:${deviceId}:${payload.keyType}` }
}

export async function rotateKey(event: H3Event, userId: string, deviceId: string, payload: { keyType: string, encryptedKey: string }) {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)
  const rotatedAt = new Date().toISOString()
  await db.prepare(`
    INSERT INTO ${SYNC_KEYRINGS_TABLE} (user_id, device_id, key_type, encrypted_key, rotated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, key_type) DO UPDATE SET
      encrypted_key = excluded.encrypted_key,
      rotated_at = excluded.rotated_at
  `).bind(userId, deviceId, payload.keyType, payload.encryptedKey, rotatedAt, rotatedAt).run()

  return { rotatedAt }
}

export interface KeyringMeta {
  keyring_id: string
  device_id: string
  key_type: string
  rotated_at: string | null
  created_at: string
  has_recovery_code: boolean
}

export interface KeyringSecret {
  keyring_id: string
  device_id: string
  key_type: string
  encrypted_key: string
  rotated_at: string | null
  created_at: string
}

export async function listKeyrings(event: H3Event, userId: string): Promise<KeyringMeta[]> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)

  const result = await db.prepare(`
    SELECT device_id, key_type, rotated_at, created_at, recovery_code_hash
    FROM ${SYNC_KEYRINGS_TABLE}
    WHERE user_id = ?
    ORDER BY created_at DESC
  `).bind(userId).all<{ device_id: string, key_type: string, rotated_at: string | null, created_at: string, recovery_code_hash: string | null }>()

  return (result.results ?? []).map(row => ({
    keyring_id: `${userId}:${row.device_id}:${row.key_type}`,
    device_id: row.device_id,
    key_type: row.key_type,
    rotated_at: row.rotated_at ?? null,
    created_at: row.created_at,
    has_recovery_code: Boolean(row.recovery_code_hash),
  }))
}

export async function issueDeviceKey(
  event: H3Event,
  userId: string,
  payload: { targetDeviceId: string, keyType: string, encryptedKey: string, recoveryCodeHash?: string | null }
): Promise<{ keyringId: string }> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)

  const targetDevice = await getDevice(event, userId, payload.targetDeviceId)
  if (!targetDevice || targetDevice.revokedAt) {
    throw createSyncError('DEVICE_NOT_AUTHORIZED', 403, 'Target device is not available')
  }

  const now = new Date().toISOString()
  const recoveryCodeHash = await maybeHashRecoveryCode(payload.recoveryCodeHash)
  await db.prepare(`
    INSERT INTO ${SYNC_KEYRINGS_TABLE} (user_id, device_id, key_type, encrypted_key, recovery_code_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, key_type) DO UPDATE SET
      encrypted_key = excluded.encrypted_key,
      recovery_code_hash = COALESCE(excluded.recovery_code_hash, ${SYNC_KEYRINGS_TABLE}.recovery_code_hash),
      created_at = excluded.created_at
  `).bind(
    userId,
    payload.targetDeviceId,
    payload.keyType,
    payload.encryptedKey,
    recoveryCodeHash,
    now,
  ).run()

  return { keyringId: `${userId}:${payload.targetDeviceId}:${payload.keyType}` }
}

async function verifyRecoveryCode(recoveryCode: string, stored: string): Promise<boolean> {
  const [hash, salt] = stored.split(':')
  if (!hash || !salt)
    return false
  return verifyPassword(recoveryCode, salt, hash)
}

export async function recoverKeyrings(
  event: H3Event,
  userId: string,
  payload: { recoveryCode: string }
): Promise<KeyringSecret[]> {
  const db = requireDatabase(event)
  await ensureSyncSchemaV1(db)

  const result = await db.prepare(`
    SELECT device_id, key_type, encrypted_key, rotated_at, created_at, recovery_code_hash
    FROM ${SYNC_KEYRINGS_TABLE}
    WHERE user_id = ?
  `).bind(userId).all<{ device_id: string, key_type: string, encrypted_key: string, rotated_at: string | null, created_at: string, recovery_code_hash: string | null }>()

  const rows = result.results ?? []
  const candidates = rows.filter(row => typeof row.recovery_code_hash === 'string' && row.recovery_code_hash.length > 0)

  let matchedDeviceId: string | null = null
  for (const row of candidates) {
    if (await verifyRecoveryCode(payload.recoveryCode, row.recovery_code_hash!)) {
      matchedDeviceId = row.device_id
      break
    }
  }

  if (!matchedDeviceId) {
    throw createSyncError('DEVICE_NOT_AUTHORIZED', 403, 'Invalid recovery code')
  }

  // Only the device whose code matched. This used to map over every row for the user, so
  // knowing one device's recovery code — written down, screenshotted, or leaked from an old
  // machine — handed back the encrypted key material of the entire fleet, including devices
  // with a different recovery code or none at all (#904).
  //
  // Every key_type of the matched device is returned, because the code is stored per keyring
  // row and a device's keyring is only useful complete.
  return rows
    .filter(row => row.device_id === matchedDeviceId)
    .map(row => ({
    keyring_id: `${userId}:${row.device_id}:${row.key_type}`,
    device_id: row.device_id,
    key_type: row.key_type,
    encrypted_key: row.encrypted_key,
    rotated_at: row.rotated_at ?? null,
    created_at: row.created_at,
  }))
}

async function maybeHashRecoveryCode(recoveryCodeHash?: string | null) {
  if (!recoveryCodeHash)
    return null
  const salt = generatePasswordSalt()
  const hash = await hashPassword(recoveryCodeHash, salt)
  return `${hash}:${salt}`
}

export async function ensureDeviceForSync(event: H3Event, userId: string) {
  const deviceId = readDeviceId(event)
  if (!deviceId)
    return null
  return touchDevice(event, userId, deviceId, readDeviceMetadata(event))
}
