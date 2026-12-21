import { createError, defineEventHandler, readBody } from 'h3'
import { requireAppAuth } from '../../../../utils/auth'
import {
  assertZeroKnowledgePushBody,
  companionPushRegistry
} from '../../../../utils/companionPush'
import { CompanionRelayRateLimiter } from '../../../../utils/companionRelay'

const pushNotifyLimiter = new CompanionRelayRateLimiter(60)

export default defineEventHandler(async (event) => {
  const auth = await requireAppAuth(event)
  if (!pushNotifyLimiter.allow(`push:${auth.userId}`)) {
    throw createError({ statusCode: 429, statusMessage: 'Companion push rate limit exceeded' })
  }

  const rawBody = await readBody(event)
  let parsed: ReturnType<typeof assertZeroKnowledgePushBody>
  try {
    parsed = assertZeroKnowledgePushBody(rawBody)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'COMPANION_PUSH_INVALID_PAYLOAD'
    throw createError({ statusCode: 400, statusMessage: message })
  }

  const dispatches = await companionPushRegistry.dispatch(
    auth.userId,
    parsed.hostId,
    {
      eventKind: parsed.eventKind,
      hostIdHash: parsed.hostIdHash,
      pendingCount: parsed.pendingCount,
      ...(parsed.activeWorkerCount !== undefined
        ? { activeWorkerCount: parsed.activeWorkerCount }
        : {}),
      ...(parsed.phaseTag ? { phaseTag: parsed.phaseTag } : {}),
      badge: parsed.badge,
      timestamp: parsed.timestamp
    },
    { targetDeviceIds: parsed.targetDeviceIds }
  )

  return {
    ok: true,
    dispatched: dispatches.filter((d) => d.delivered).length,
    suppressed: dispatches.filter((d) => d.suppressedByQuietHours).length,
    records: dispatches
  }
})
