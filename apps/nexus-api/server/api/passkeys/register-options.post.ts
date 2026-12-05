import { Buffer } from 'node:buffer'
import { createError, defineEventHandler } from 'h3'
import { requireSessionAuth } from '../../utils/auth'
import { resolveAuthBaseUrl } from '../../utils/authOAuth'
import { createWebAuthnChallenge, getUserById } from '../../utils/authStore'

export default defineEventHandler(async (event) => {
  const auth = await requireSessionAuth(event)
  const { userId } = auth
  const user = auth.user ?? await getUserById(event, userId)
  if (!user) {
    throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  }

  const origin = resolveAuthBaseUrl(event)
  if (!origin) {
    throw createError({ statusCode: 500, statusMessage: 'AUTH_ORIGIN missing.' })
  }
  const rpId = new URL(origin).hostname
  const challenge = await createWebAuthnChallenge(event, { userId, type: 'register', ttlMs: 1000 * 60 * 5 })

  return {
    challenge,
    rp: {
      name: 'Tuff',
      id: rpId
    },
    user: {
      id: Buffer.from(user.id).toString('base64url'),
      name: user.email,
      displayName: user.name || user.email
    },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    attestation: 'none',
    timeout: 60000,
    authenticatorSelection: {
      userVerification: 'preferred'
    }
  }
})
