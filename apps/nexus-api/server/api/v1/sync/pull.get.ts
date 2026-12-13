import { defineEventHandler, getHeader, getQuery } from 'h3'
import type { paths } from '../../../../types/sync-api'
import { requireAppAuth } from '../../../utils/auth'
import { resolveBoundAppDeviceId } from '../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../utils/syncErrors'
import { getSyncSession, markSyncSessionError, pullSyncItemsV1 } from '../../../utils/syncStoreV1'

type PullResponse = paths['/api/v1/sync/pull']['get']['responses']['200']['content']['application/json']

export default defineEventHandler(async (event) => {
  const { userId, deviceId: tokenDeviceId } = await requireAppAuth(event)
  const deviceId = resolveBoundAppDeviceId(event, tokenDeviceId)

  const syncToken = getHeader(event, 'x-sync-token')
  if (!syncToken)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Missing sync token')

  try {
    await getSyncSession(event, userId, deviceId, syncToken)

    const query = getQuery(event)
    const cursorValue = Number(query.cursor ?? 0)
    const limitValue = Number(query.limit ?? 200)
    if (!Number.isSafeInteger(cursorValue) || cursorValue < 0)
      throw createSyncError('SYNC_INVALID_CURSOR', 400, 'Invalid cursor')
    if (!Number.isSafeInteger(limitValue) || limitValue < 1)
      throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid page size')

    const result = await pullSyncItemsV1(event, userId, deviceId, cursorValue, limitValue)
    const response: PullResponse = {
      items: result.items,
      oplog: result.oplog,
      next_cursor: result.nextCursor,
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
