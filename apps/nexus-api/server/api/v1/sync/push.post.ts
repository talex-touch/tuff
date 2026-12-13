import { defineEventHandler, getHeader, readBody } from 'h3'
import type { paths } from '../../../../types/sync-api'
import { requireAppAuth } from '../../../utils/auth'
import { resolveBoundAppDeviceId } from '../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../utils/syncErrors'
import {
  ensureDeviceForSync,
  getOrInitQuota,
  getSyncSession,
  markSyncSessionError,
  pushSyncItemsV1
} from '../../../utils/syncStoreV1'

type PushBody = paths['/api/v1/sync/push']['post']['requestBody']['content']['application/json']
type PushResponse = paths['/api/v1/sync/push']['post']['responses']['200']['content']['application/json']

export default defineEventHandler(async (event) => {
  const { userId, deviceId: tokenDeviceId } = await requireAppAuth(event)
  const deviceId = resolveBoundAppDeviceId(event, tokenDeviceId)

  const syncToken = getHeader(event, 'x-sync-token')
  if (!syncToken)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Missing sync token')

  try {
    await getSyncSession(event, userId, deviceId, syncToken)
    await ensureDeviceForSync(event, userId)

    // The quota read counts the active devices too, and the push checks against this same read:
    // the count and the quota were each read a second time before.
    const quota = await getOrInitQuota(event, userId)
    if (quota.usage.used_devices > quota.limits.device_limit)
      throw createSyncError('QUOTA_DEVICE_EXCEEDED', 403, 'Device limit exceeded')

    const body = await readBody<PushBody>(event)
    const items = Array.isArray(body?.items) ? body.items : null
    if (!items)
      throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid payload')

    const result = await pushSyncItemsV1(event, userId, deviceId, items, { quota })
    if ('errorCode' in result && result.errorCode) {
      const statusCode = result.errorCode.startsWith('QUOTA_') ? 403 : 400
      const statusMessage = result.errorMessage
        ?? (result.errorCode.startsWith('QUOTA_') ? 'Quota exceeded' : 'Invalid payload')
      throw createSyncError(result.errorCode, statusCode, statusMessage)
    }

    const response: PushResponse = {
      ack_cursor: result.ackCursor,
      conflicts: result.conflicts,
    }
    return response
  } catch (error) {
    const errorCode =
      error && typeof error === 'object' && 'data' in error
        ? String((error as { data?: { errorCode?: unknown } }).data?.errorCode ?? '')
        : ''
    if (errorCode) {
      await markSyncSessionError(event, userId, deviceId, syncToken, errorCode).catch(() => {})
    }
    throw error
  }
})
