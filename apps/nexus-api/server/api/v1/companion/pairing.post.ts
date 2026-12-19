import { randomUUID } from 'node:crypto'
import { createError, defineEventHandler } from 'h3'
import { requireAppAuth } from '../../../utils/auth'
import { readCloudflareBindings } from '../../../utils/cloudflare'
import {
  COMPANION_PAIRING_RATE_LIMIT,
  COMPANION_RELAY_MEMBERSHIP_TTL_MS,
  CompanionRelayRateLimiter
} from '../../../utils/companionRelay'
import { resolveRequestIp } from '../../../utils/requestIp'

export { CompanionRelayRoom } from '../../../server'

const pairingRateLimiter = new CompanionRelayRateLimiter(COMPANION_PAIRING_RATE_LIMIT)

function getRelayBinding(
  event: Parameters<typeof readCloudflareBindings>[0]
): DurableObjectNamespace {
  const binding = (
    readCloudflareBindings(event) as unknown as { COMPANION_RELAY?: DurableObjectNamespace } | undefined
  )?.COMPANION_RELAY
  if (!binding) throw createError({ statusCode: 503, statusMessage: 'Companion relay is unavailable' })
  return binding
}

export default defineEventHandler(async (event) => {
  const auth = await requireAppAuth(event)
  const rateLimitKey = `${auth.userId}:${resolveRequestIp(event) ?? 'unknown'}`
  if (!pairingRateLimiter.allow(rateLimitKey)) {
    throw createError({ statusCode: 429, statusMessage: 'Companion pairing rate limit exceeded' })
  }

  // Always server-generate roomId (never trust caller-supplied roomId) so existing rooms cannot be targeted or DoS'd.
  const roomId = `room_${randomUUID()}`
  const binding = getRelayBinding(event)
  const stub = binding.get(binding.idFromName(roomId))
  const hostToken = randomUUID()
  const mobileToken = randomUUID()
  const expiresAt = Date.now() + COMPANION_RELAY_MEMBERSHIP_TTL_MS
  for (const [token, role] of [
    [hostToken, 'host'],
    [mobileToken, 'mobile']
  ] as const) {
    const response = await stub.fetch('https://companion-relay/membership', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, role, expiresAt })
    })
    if (!response.ok) {
      throw createError({ statusCode: 503, statusMessage: 'Relay membership registration failed' })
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
