import { defineEventHandler, getQuery, sendRedirect } from 'h3'
import {
  buildSignInErrorRedirect,
  issueBrowserSessionForUser,
  normalizeSafeCallbackUrl,
  resolveAuthBaseUrl,
} from '../../../utils/authOAuth'
import {
  createUser,
  getUserByEmail,
  restorePendingDeletionIfWithinWindow,
  setEmailVerified,
  useVerificationToken,
} from '../../../utils/authStore'
import { enforceRateLimit } from '../../../utils/rateLimit'
import { hashIpForRateLimit, resolveRequestIp } from '../../../utils/requestIp'

const EMAIL_CALLBACK_IP_LIMIT = { limit: 20, windowMs: 10 * 60_000 } as const
const EMAIL_CALLBACK_EMAIL_LIMIT = { limit: 10, windowMs: 10 * 60_000 } as const

export default defineEventHandler(async (event) => {
  const baseUrl = resolveAuthBaseUrl(event)
  const requestIp = resolveRequestIp(event)
  if (requestIp) {
    await enforceRateLimit(event, {
      key: `auth:callback-email:ip:${hashIpForRateLimit(requestIp)}`,
      ...EMAIL_CALLBACK_IP_LIMIT,
    })
  }

  const query = getQuery(event)
  const email = typeof query.email === 'string' ? query.email.trim().toLowerCase() : ''
  const token = typeof query.token === 'string' ? query.token.trim() : ''
  const callbackUrl = normalizeSafeCallbackUrl(query.callbackUrl, baseUrl, '/dashboard')

  if (!email || !token)
    return sendRedirect(event, buildSignInErrorRedirect(baseUrl, 'Verification'), 302)

  await enforceRateLimit(event, {
    key: `auth:callback-email:target:${email}`,
    ...EMAIL_CALLBACK_EMAIL_LIMIT,
  })

  const verified = await useVerificationToken(event, email, token)
  if (!verified)
    return sendRedirect(event, buildSignInErrorRedirect(baseUrl, 'Verification'), 302)

  let user = await getUserByEmail(event, email)
  if (user) {
    user = await restorePendingDeletionIfWithinWindow(event, user.id)
    if (!user || user.status !== 'active')
      return sendRedirect(event, buildSignInErrorRedirect(baseUrl, 'AccessDenied'), 302)
    if (user.emailState !== 'verified') {
      await setEmailVerified(event, user.id)
      user = await getUserByEmail(event, email) ?? user
    }
  }
  else {
    user = await createUser(event, {
      email,
      name: null,
      emailVerified: new Date().toISOString(),
      emailState: 'verified',
    })
  }

  await issueBrowserSessionForUser(event, user, 'email')
  return sendRedirect(event, callbackUrl, 302)
})
