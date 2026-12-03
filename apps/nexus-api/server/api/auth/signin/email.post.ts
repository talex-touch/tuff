import { createError, defineEventHandler, readBody } from 'h3'
import { requireAuthCsrf } from '../../../utils/authCsrf'
import { normalizeSafeCallbackUrl, resolveAuthBaseUrl } from '../../../utils/authOAuth'
import { createVerificationToken, getUserByEmail } from '../../../utils/authStore'
import { sendEmail } from '../../../utils/email'
import { enforceRateLimit } from '../../../utils/rateLimit'
import { hashIpForRateLimit, resolveRequestIp } from '../../../utils/requestIp'

const SIGNIN_EMAIL_IP_LIMIT = { limit: 10, windowMs: 10 * 60_000 } as const
const SIGNIN_EMAIL_TARGET_LIMIT = { limit: 5, windowMs: 15 * 60_000 } as const

export default defineEventHandler(async (event) => {
  const body = await readBody<{ email?: string, callbackUrl?: string, csrfToken?: string }>(event).catch(() => null)
  await requireAuthCsrf(event, body && typeof body === 'object' ? body as Record<string, unknown> : null)

  const requestIp = resolveRequestIp(event)
  if (requestIp) {
    await enforceRateLimit(event, {
      key: `auth:signin-email:ip:${hashIpForRateLimit(requestIp)}`,
      ...SIGNIN_EMAIL_IP_LIMIT,
    })
  }

  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Valid email is required.' })
  }

  await enforceRateLimit(event, {
    key: `auth:signin-email:target:${email}`,
    ...SIGNIN_EMAIL_TARGET_LIMIT,
  })

  const baseUrl = resolveAuthBaseUrl(event)
  const existing = await getUserByEmail(event, email)
  if (existing && existing.status !== 'active' && existing.status !== 'deletion_pending') {
    // Return uniform 200 without issuing a token or sending mail to prevent account status enumeration.
    return {
      ok: true,
      url: `${baseUrl}/verify-waiting`,
    }
  }

  const callbackUrl = normalizeSafeCallbackUrl(body?.callbackUrl, baseUrl, '/dashboard')
  const token = await createVerificationToken(event, email, 24 * 60 * 60 * 1000)

  const magicUrl = new URL('/api/auth/callback/email', baseUrl)
  magicUrl.searchParams.set('email', email)
  magicUrl.searchParams.set('token', token)
  magicUrl.searchParams.set('callbackUrl', callbackUrl)

  await sendEmail(
    {
      to: email,
      subject: 'Sign in to Tuff',
      html: `<p>Click the link to sign in:</p><p><a href="${magicUrl.toString()}">${magicUrl.toString()}</a></p>`,
      action: 'auth.email.magic_link',
      resourceType: 'auth_session',
    },
    event,
  )

  return {
    ok: true,
    url: `${baseUrl}/verify-waiting`,
  }
})
