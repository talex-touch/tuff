import { randomUUID } from 'node:crypto'
import { createError, defineEventHandler, readBody } from 'h3'
import { requireAppAuth } from '../../../../utils/auth'
import { readCloudflareBindings } from '../../../../utils/cloudflare'
import {
  COMPANION_PAIRING_RATE_LIMIT,
  COMPANION_RELAY_MAX_MEMBERSHIP_TTL_MS,
  CompanionRelayRateLimiter
} from '../../../../utils/companionRelay'
import { resolveRequestIp } from '../../../../utils/requestIp'

const renewRateLimiter = new CompanionRelayRateLimiter(COMPANION_PAIRING_RATE_LIMIT * 3)

export default defineEventHandler(async (event) => {
  const auth = await requireAppAuth(event)
  const rateLimitKey = `${auth.userId}:${resolveRequestIp(event) ?? 'unknown'}`
  if (!renewRateLimiter.allow(rateLimitKey)) {
    throw createError({ statusCode: 429, statusMessage: 'Companion relay renew rate limit exceeded' })
  }

  const body = (await readBody(event)) as { roomId?: unknown; deviceId?: unknown; ttlMs?: unknown } | null
  const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : ''
  if (!roomId || !/^room_[A-Za-z0-9._:-]{8,128}$/.test(roomId)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid roomId for renewal' })
  }

  const binding = (
    readCloudflareBindings(event) as unknown as { COMPANION_RELAY?: DurableObjectNamespace } | undefined
  )?.COMPANION_RELAY
  if (!binding) {
    throw createError({ statusCode: 503, statusMessage: 'Companion relay is unavailable' })
  }

  const requestedTtl =
    typeof body?.ttlMs === 'number' && Number.isFinite(body.ttlMs)
      ? Math.max(60_000, Math.min(body.ttlMs, COMPANION_RELAY_MAX_MEMBERSHIP_TTL_MS))
      : COMPANION_RELAY_MAX_MEMBERSHIP_TTL_MS
  const deviceId =
    typeof body?.deviceId === 'string' && body.deviceId.trim().length > 0 && body.deviceId.length <= 128
      ? body.deviceId.trim()
      : undefined

  const stub = binding.get(binding.idFromName(roomId))
  const hostToken = randomUUID()
  const mobileToken = randomUUID()
  const expiresAt = Date.now() + requestedTtl

  for (const [token, role] of [
    [hostToken, 'host'],
    [mobileToken, 'mobile']
  ] as const) {
    const response = await stub.fetch('https://companion-relay/membership', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        role,
        expiresAt,
        ...(role === 'mobile' && deviceId ? { deviceId } : {})
      })
    })
    if (!response.ok) {
      throw createError({ statusCode: 503, statusMessage: 'Relay membership renewal failed' })
    }
  }

  return {
    v: 1,
    roomId,
    hostToken,
    mobileToken,
    expiresAt,
    relayUrl: `/api/v1/companion/relay/${encodeURIComponent(roomId)}`
  }
})
