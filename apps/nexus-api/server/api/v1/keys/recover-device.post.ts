import { defineEventHandler, getHeader } from 'h3'
import type { H3Event } from 'h3'
import type { paths } from '../../../../types/sync-api'
import { requireAppAuth } from '../../../utils/auth'
import {
  consumeLoginToken,
  finalizeRecoveryAttempt,
  getDevice,
  listPasskeys,
  recordDeviceAuthAudit,
  reserveRecoveryAttempt,
} from '../../../utils/authStore'
import { resolveBoundAppDeviceId } from '../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../utils/syncErrors'
import { MAX_SYNC_CONTROL_JSON_BYTES, readBoundedJsonBody } from '../../../utils/syncRequestLimits'
import { recoverKeyrings } from '../../../utils/syncStoreV1'

type RecoverBody = paths['/api/v1/keys/recover-device']['post']['requestBody']['content']['application/json']
type RecoverResponse = paths['/api/v1/keys/recover-device']['post']['responses']['200']['content']['application/json']

async function requireStepUpIfPasskeyEnabled(event: H3Event, userId: string, deviceId: string) {
  const device = await getDevice(event, userId, deviceId)
  if (device?.trusted && !device.revokedAt)
    return

  const passkeys = await listPasskeys(event, userId)
  if (!passkeys || passkeys.length === 0)
    return

  const token = getHeader(event, 'x-login-token')
  if (!token)
    throw createSyncError('DEVICE_NOT_AUTHORIZED', 403, 'MF2A required')

  const user = await consumeLoginToken(event, token, 'passkey')
  if (!user || user.id !== userId)
    throw createSyncError('DEVICE_NOT_AUTHORIZED', 403, 'MF2A required')
}

export default defineEventHandler(async (event) => {
  const { userId, deviceId: tokenDeviceId } = await requireAppAuth(event)
  const deviceId = resolveBoundAppDeviceId(event, tokenDeviceId)

  await requireStepUpIfPasskeyEnabled(event, userId, deviceId)

  const body = await readBoundedJsonBody<RecoverBody>(event, MAX_SYNC_CONTROL_JSON_BYTES)
  const recoveryCode = typeof body?.recovery_code === 'string' ? body.recovery_code.trim() : ''
  if (!recoveryCode)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid payload')

  // Atomically reserve a recovery attempt slot before verifying the code so concurrent requests
  // cannot race past the per-device / per-user guessing limit (#904).
  const reservation = await reserveRecoveryAttempt(event, { userId, deviceId })
  if (!reservation.allowed || !reservation.reservationId) {
    await recordDeviceAuthAudit(event, {
      action: 'recover',
      status: 'blocked',
      userId,
      deviceId,
      reason: 'rate_limited',
    })
    throw createSyncError('DEVICE_NOT_AUTHORIZED', 429, 'Too many recovery attempts')
  }

  let keyrings
  try {
    keyrings = await recoverKeyrings(event, userId, { recoveryCode })
  }
  catch (error) {
    await finalizeRecoveryAttempt(event, reservation.reservationId, 'failed').catch(() => {})
    throw error
  }

  await finalizeRecoveryAttempt(event, reservation.reservationId, 'success')

  const response: RecoverResponse = { keyrings }
  return response
})
