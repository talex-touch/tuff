import { createError, defineEventHandler, readBody } from 'h3'
import { requireAppAuth } from '../../../../utils/auth'
import {
  companionPushRegistry,
  type CompanionPushPlatform,
  type CompanionPushQuietHours
} from '../../../../utils/companionPush'

const VALID_PLATFORMS = new Set<CompanionPushPlatform>(['ios', 'android', 'web'])

export default defineEventHandler(async (event) => {
  const auth = await requireAppAuth(event)
  const body = (await readBody(event)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid push registration body' })
  }

  const hostId = typeof body.hostId === 'string' ? body.hostId.trim() : ''
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
  const platform = body.platform as CompanionPushPlatform
  const unregister = body.unregister === true

  if (!hostId || !deviceId) {
    throw createError({ statusCode: 400, statusMessage: 'hostId and deviceId are required' })
  }

  if (unregister) {
    const removed = companionPushRegistry.unregister(auth.userId, hostId, deviceId)
    return { ok: true, removed }
  }

  if (!VALID_PLATFORMS.has(platform)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid push platform' })
  }

  const pushToken = typeof body.pushToken === 'string' ? body.pushToken.trim() : undefined
  const activityPushToken =
    typeof body.activityPushToken === 'string' ? body.activityPushToken.trim() : undefined
  const webPushEndpoint =
    typeof body.webPushEndpoint === 'string' ? body.webPushEndpoint.trim() : undefined

  if (!pushToken && !activityPushToken && !webPushEndpoint) {
    throw createError({ statusCode: 400, statusMessage: 'At least one push token or endpoint is required' })
  }

  let quietHours: CompanionPushQuietHours | undefined
  if (body.quietHours && typeof body.quietHours === 'object') {
    const qh = body.quietHours as Record<string, unknown>
    if (
      typeof qh.enabled === 'boolean' &&
      typeof qh.startHour === 'number' &&
      typeof qh.endHour === 'number'
    ) {
      quietHours = {
        enabled: qh.enabled,
        startHour: Math.floor(qh.startHour),
        endHour: Math.floor(qh.endHour),
        ...(typeof qh.tzOffsetMinutes === 'number' ? { tzOffsetMinutes: Math.floor(qh.tzOffsetMinutes) } : {})
      }
    }
  }

  const saved = companionPushRegistry.register({
    userId: auth.userId,
    hostId,
    deviceId,
    platform,
    ...(pushToken ? { pushToken } : {}),
    ...(activityPushToken ? { activityPushToken } : {}),
    ...(webPushEndpoint ? { webPushEndpoint } : {}),
    ...(quietHours ? { quietHours } : {}),
    updatedAt: Date.now()
  })

  return {
    ok: true,
    deviceId: saved.deviceId,
    platform: saved.platform,
    updatedAt: saved.updatedAt
  }
})
