import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireAuth } from '../../../utils/auth'
import { resolveAuthProviderConfig } from '../../../utils/authOAuth'
import {
  getUserById,
  listPasskeys,
  listUserLinkedAccounts,
  unlinkAccount,
} from '../../../utils/authStore'

const OAUTH_PROVIDERS = new Set(['github', 'linuxdo'])

export default defineEventHandler(async (event) => {
  const auth = await requireAuth(event)
  const { userId } = auth
  const provider = (getRouterParam(event, 'provider') || '').toLowerCase()

  if (!OAUTH_PROVIDERS.has(provider)) {
    throw createError({ statusCode: 400, statusMessage: 'Unsupported provider' })
  }

  const linkedAccounts = await listUserLinkedAccounts(event, userId)
  const hasTargetLink = linkedAccounts.some(account => account.provider === provider)
  if (!hasTargetLink) {
    return { success: true, unlinked: false }
  }

  const remainingOauthCount = linkedAccounts.filter(account => account.provider !== provider).length
  const passkeys = await listPasskeys(event, userId)
  const user = auth.user ?? await getUserById(event, userId)

  const providers = resolveAuthProviderConfig(event)
  const emailProviderEnabled = Boolean(providers.email.from)
  const hasEmailFallback = Boolean(emailProviderEnabled && user?.emailState !== 'missing')

  if (!hasEmailFallback && passkeys.length === 0 && remainingOauthCount === 0) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Cannot unbind last sign-in method. Please add email, passkey, or another OAuth provider first.',
    })
  }

  await unlinkAccount(event, userId, provider)
  return { success: true, unlinked: true }
})
