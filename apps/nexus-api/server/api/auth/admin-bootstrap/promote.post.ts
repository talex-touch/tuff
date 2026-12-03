import { Buffer } from 'node:buffer'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createError, defineEventHandler, readBody, type H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { logAdminAudit } from '../../../utils/adminAuditStore'
import { requireSessionAuth } from '../../../utils/auth'
import { requireAuthCsrf } from '../../../utils/authCsrf'
import { getAdminBootstrapState, getUserById, promoteFirstUserToAdmin } from '../../../utils/authStore'
import { readCloudflareBindings } from '../../../utils/cloudflare'
import { enforceRateLimit } from '../../../utils/rateLimit'
import { hashIpForRateLimit, resolveRequestIp } from '../../../utils/requestIp'
import { selectRuntimeCredential } from '../../../utils/runtimeCredentialPolicy'

interface PromoteRequestBody {
  secret?: string
  csrfToken?: string
}

const PROMOTE_USER_RATE_LIMIT = { limit: 5, windowMs: 15 * 60_000 } as const
const PROMOTE_IP_RATE_LIMIT = { limit: 10, windowMs: 15 * 60_000 } as const

function toSafeBuffer(value: string) {
  return Buffer.from(value, 'utf8')
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(toSafeBuffer(left)).digest()
  const rightDigest = createHash('sha256').update(toSafeBuffer(right)).digest()
  return timingSafeEqual(leftDigest, rightDigest) && left.length === right.length
}

function getExpectedSecret(event: H3Event): string {
  const bindings = readCloudflareBindings(event)
  const config = useRuntimeConfig(event) as { adminBootstrap?: { secret?: string } }
  const rawSecret = selectRuntimeCredential(
    bindings,
    bindings?.ADMINSECRET || bindings?.ADMIN_SECRET,
    [config.adminBootstrap?.secret, process.env.ADMINSECRET, process.env.ADMIN_SECRET],
  )
  const secret = typeof rawSecret === 'string' ? rawSecret.trim() : ''
  if (!secret) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Admin bootstrap is not configured.',
    })
  }
  return secret
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireSessionAuth(event)
  const body = await readBody<PromoteRequestBody>(event)
  await requireAuthCsrf(event, body && typeof body === 'object' ? body as Record<string, unknown> : null)

  await enforceRateLimit(event, {
    key: `auth:admin-bootstrap:user:${userId}`,
    ...PROMOTE_USER_RATE_LIMIT,
  })
  const requestIp = resolveRequestIp(event)
  if (requestIp) {
    await enforceRateLimit(event, {
      key: `auth:admin-bootstrap:ip:${hashIpForRateLimit(requestIp)}`,
      ...PROMOTE_IP_RATE_LIMIT,
    })
  }

  const providedSecret = typeof body?.secret === 'string' ? body.secret : ''
  const expectedSecret = getExpectedSecret(event)

  if (!constantTimeEqual(providedSecret, expectedSecret)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Invalid admin bootstrap secret.',
    })
  }

  const currentState = await getAdminBootstrapState(event, userId)
  if (!currentState.requiresBootstrap) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Administrator already exists.',
    })
  }
  if (!currentState.isFirstUser) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Only the first active user can bootstrap administrator.',
    })
  }

  const promoted = await promoteFirstUserToAdmin(event, userId)
  if (!promoted) {
    const latestState = await getAdminBootstrapState(event, userId)
    if (!latestState.requiresBootstrap) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Administrator already exists.',
      })
    }
    throw createError({
      statusCode: 409,
      statusMessage: 'Admin bootstrap conditions no longer match.',
    })
  }

  const user = await getUserById(event, userId)
  if (!user) {
    throw createError({
      statusCode: 404,
      statusMessage: 'User not found.',
    })
  }

  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'user.role.bootstrap',
    targetType: 'user',
    targetId: user.id,
    targetLabel: user.email,
    metadata: {
      role: user.role,
    },
  })

  return {
    success: true,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
    },
  }
})
