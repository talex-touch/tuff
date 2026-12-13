import { defineEventHandler, getHeader, readBody } from 'h3'
import type { H3Event } from 'h3'
import type { paths } from '../../../../types/sync-api'
import { requireAppAuth } from '../../../utils/auth'
import { consumeLoginToken, getDevice, listPasskeys } from '../../../utils/authStore'
import { resolveBoundAppDeviceId } from '../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../utils/syncErrors'
import { issueDeviceKey } from '../../../utils/syncStoreV1'

type IssueBody = paths['/api/v1/keys/issue-device']['post']['requestBody']['content']['application/json']
type IssueResponse = paths['/api/v1/keys/issue-device']['post']['responses']['200']['content']['application/json']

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

  const body = await readBody<IssueBody>(event)
  const targetDeviceId = typeof body?.target_device_id === 'string' ? body.target_device_id.trim() : ''
  const keyType = typeof body?.key_type === 'string' ? body.key_type.trim() : ''
  const encryptedKey = typeof body?.encrypted_key === 'string' ? body.encrypted_key.trim() : ''
  const recoveryCodeHash = typeof body?.recovery_code_hash === 'string' ? body.recovery_code_hash.trim() : null
  if (!targetDeviceId || !keyType || !encryptedKey)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid payload')

  const result = await issueDeviceKey(event, userId, {
    targetDeviceId,
    keyType,
    encryptedKey,
    recoveryCodeHash,
  })

  const response: IssueResponse = { keyring_id: result.keyringId }
  return response
})
