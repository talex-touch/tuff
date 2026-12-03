import { defineEventHandler, readBody } from 'h3'
import { requireAuthCsrf } from '../../utils/authCsrf'
import { normalizeSafeCallbackUrl, resolveAuthBaseUrl } from '../../utils/authOAuth'
import { clearBrowserSessionCookies } from '../../utils/sessionJwt'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ callbackUrl?: string, csrfToken?: string }>(event).catch(() => null)
  await requireAuthCsrf(event, body && typeof body === 'object' ? body as Record<string, unknown> : null)

  clearBrowserSessionCookies(event)
  const baseUrl = resolveAuthBaseUrl(event)
  const url = normalizeSafeCallbackUrl(body?.callbackUrl, baseUrl, '/sign-in')
  return { ok: true, url }
})
