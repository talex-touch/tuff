import { defineEventHandler } from 'h3'
import { requireAuth } from '../../utils/auth'
import { listDevices } from '../../utils/authStore'
import { readCloudflareBindings } from '../../utils/cloudflare'

const STALE_SYNC_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000

interface SyncSessionRow {
  device_id: string
  last_cursor: number
  last_push_at: string | null
  last_pull_at: string | null
  last_error_code: string | null
  expires_at: string
}

interface SyncQuotaRow {
  storage_limit_bytes: number
  used_storage_bytes: number
}

interface DeviceStorageRow {
  device_id: string | null
  used_bytes: number | null
}

function resolveLatestTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return Date.parse(a) >= Date.parse(b) ? a : b
}

function resolveDeviceSyncStatus(params: {
  revokedAt: string | null
  lastSyncedAt: string | null
  lastErrorCode: string | null
}): 'healthy' | 'stale' | 'error' | 'evicted' | 'never' {
  if (params.revokedAt)
    return 'evicted'
  if (params.lastErrorCode)
    return 'error'
  if (!params.lastSyncedAt)
    return 'never'
  const syncedMs = Date.parse(params.lastSyncedAt)
  if (!Number.isFinite(syncedMs))
    return 'never'
  return Date.now() - syncedMs > STALE_SYNC_THRESHOLD_MS ? 'stale' : 'healthy'
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireAuth(event)
  const devices = await listDevices(event, userId)
  const db = readCloudflareBindings(event)?.DB
  if (!db || devices.length === 0)
    return devices

  const sessionsByDevice = new Map<string, SyncSessionRow>()
  const bytesByDevice = new Map<string, number>()
  let quotaLimitBytes: number | null = null
  let totalUsedBytes: number | null = null

  try {
    const [sessionsRes, quotaRes, perDeviceBytesRes] = await Promise.all([
      db.prepare(`
        SELECT device_id, last_cursor, last_push_at, last_pull_at, last_error_code, expires_at
        FROM sync_sessions_v1
        WHERE user_id = ?1
      `).bind(userId).all<SyncSessionRow>().catch(() => ({ results: [] as SyncSessionRow[] })),
      db.prepare(`
        SELECT storage_limit_bytes, used_storage_bytes
        FROM sync_quotas_v1
        WHERE user_id = ?1
        LIMIT 1
      `).bind(userId).first<SyncQuotaRow>().catch(() => null),
      db.prepare(`
        SELECT updated_by_device_id AS device_id, COALESCE(SUM(payload_size), 0) AS used_bytes
        FROM sync_items_v1
        WHERE user_id = ?1 AND deleted_at IS NULL
        GROUP BY updated_by_device_id
      `).bind(userId).all<DeviceStorageRow>().catch(() => ({ results: [] as DeviceStorageRow[] })),
    ])

    for (const row of sessionsRes.results ?? []) {
      sessionsByDevice.set(row.device_id, row)
    }
    if (quotaRes) {
      quotaLimitBytes = Number(quotaRes.storage_limit_bytes ?? 0) || null
      totalUsedBytes = Number(quotaRes.used_storage_bytes ?? 0)
    }
    for (const row of perDeviceBytesRes.results ?? []) {
      if (row.device_id) {
        bytesByDevice.set(row.device_id, Number(row.used_bytes ?? 0))
      }
    }
  }
  catch {
    // Sync tables are optional for accounts that have never initialized cloud sync.
  }

  return devices.map((device) => {
    const session = sessionsByDevice.get(device.id)
    const lastPushAt = session?.last_push_at ?? null
    const lastPullAt = session?.last_pull_at ?? null
    const lastSyncedAt = resolveLatestTimestamp(lastPushAt, lastPullAt)
    const syncErrorCode = session?.last_error_code ?? null
    const syncStatus = resolveDeviceSyncStatus({
      revokedAt: device.revokedAt,
      lastSyncedAt,
      lastErrorCode: syncErrorCode,
    })
    const deviceBytes = bytesByDevice.get(device.id) ?? 0
    const denominator = quotaLimitBytes && quotaLimitBytes > 0
      ? quotaLimitBytes
      : (totalUsedBytes && totalUsedBytes > 0 ? totalUsedBytes : null)
    const quotaSharePercent = denominator
      ? Math.round((deviceBytes / denominator) * 1000) / 10
      : null

    return {
      ...device,
      lastSyncedAt,
      lastPushAt,
      lastPullAt,
      syncCursor: session ? Number(session.last_cursor ?? 0) : null,
      syncStatus,
      syncErrorCode,
      quotaUsedBytes: deviceBytes,
      quotaLimitBytes,
      quotaSharePercent,
      evictionReason: device.revokedAt
        ? (syncErrorCode || 'revoked_or_evicted')
        : null,
    }
  })
})
