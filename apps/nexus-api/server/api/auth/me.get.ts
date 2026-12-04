import { defineEventHandler } from 'h3'
import { hasAdminBootstrapSecret } from '../../utils/adminBootstrapSecret'
import { requireAuth } from '../../utils/auth'
import { ensureDeviceForRequest, getUserAccountOverview, getUserById } from '../../utils/authStore'
import { normalizeLocaleCode } from '../../utils/locale'

export default defineEventHandler(async (event) => {
  const auth = await requireAuth(event)
  if (auth.authSource !== 'session')
    await ensureDeviceForRequest(event, auth.userId)

  const user = auth.user ?? await getUserById(event, auth.userId)
  if (!user)
    return null

  const { passkeyCount, bootstrap } = await getUserAccountOverview(event, user)
  const bootstrapEnabled = hasAdminBootstrapSecret(event)

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    role: user.role,
    locale: normalizeLocaleCode(user.locale),
    emailVerified: Boolean(user.emailVerified),
    emailState: user.emailState,
    isRestricted: user.emailState !== 'verified',
    passkeyCount,
    adminBootstrap: {
      enabled: bootstrapEnabled,
      required: bootstrap.requiresBootstrap,
      canPromote: bootstrapEnabled && bootstrap.requiresBootstrap && bootstrap.isFirstUser,
      isFirstUser: bootstrap.isFirstUser,
    },
  }
})
