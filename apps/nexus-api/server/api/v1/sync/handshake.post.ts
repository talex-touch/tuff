import { defineEventHandler } from 'h3'
import type { paths } from '../../../../types/sync-api'
import { requireAppAuth } from '../../../utils/auth'
import {
  countActiveDevices,
  touchDevice,
  readDeviceMetadata,
  revokeInactiveDevicesAndCountActive,
  revokeOldestDevices
} from '../../../utils/authStore'
import { resolveBoundAppDeviceId } from '../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../utils/syncErrors'
import { getOrInitQuota, handshakeSyncSession, reconcileSyncBlobsV1 } from '../../../utils/syncStoreV1'

type HandshakeResponse = paths['/api/v1/sync/handshake']['post']['responses']['200']['content']['application/json']

const DEVICE_INACTIVE_DAYS = 30
const DEVICE_INACTIVE_MS = 1000 * 60 * 60 * 24 * DEVICE_INACTIVE_DAYS

export default defineEventHandler(async (event) => {
  const { userId, deviceId: tokenDeviceId } = await requireAppAuth(event)
  const deviceId = resolveBoundAppDeviceId(event, tokenDeviceId)

  await touchDevice(event, userId, deviceId, readDeviceMetadata(event))

  let quota = await getOrInitQuota(event, userId)
  const inactive = await revokeInactiveDevicesAndCountActive(event, userId, {
    inactiveBefore: new Date(Date.now() - DEVICE_INACTIVE_MS).toISOString(),
    keepDeviceId: deviceId
  })
  const evictedDevices = [...inactive.evicted]
  // Counted again only when the oldest devices were revoked; otherwise the count above still holds.
  let finalDeviceCount = inactive.activeCount
  if (inactive.activeCount > quota.limits.device_limit) {
    evictedDevices.push(
      ...(await revokeOldestDevices(event, userId, {
        limit: quota.limits.device_limit,
        keepDeviceId: deviceId
      }))
    )
    finalDeviceCount = await countActiveDevices(event, userId)
  }
  if (finalDeviceCount > quota.limits.device_limit) {
    throw createSyncError('QUOTA_DEVICE_EXCEEDED', 403, 'Device limit exceeded')
  }
  quota.usage.used_devices = finalDeviceCount

  const session = await handshakeSyncSession(event, userId, deviceId)
  let shouldRefreshQuota = false
  try {
    const gc = await reconcileSyncBlobsV1(event, userId)
    shouldRefreshQuota = gc.deleted > 0 || gc.deletedChunks > 0
  } catch {
    // Reconciliation is best-effort and must not prevent a device from syncing,
    // but partial cleanup may already have updated stored quota before throwing.
    shouldRefreshQuota = true
  }
  if (shouldRefreshQuota) {
    try {
      quota = await getOrInitQuota(event, userId)
      quota.usage.used_devices = finalDeviceCount
    } catch {
      // Keep the pre-cleanup quota fallback if refresh itself fails.
    }
  }

  const response: HandshakeResponse = {
    sync_token: session.syncToken,
    sync_token_expires_at: session.expiresAt,
    server_cursor: session.serverCursor,
    device_id: deviceId,
    quotas: quota,
    evicted_devices: evictedDevices.map((device) => ({
      device_id: device.id,
      device_name: device.deviceName,
      platform: device.platform,
      last_seen_at: device.lastSeenAt
    })),
  }
  return response
})
