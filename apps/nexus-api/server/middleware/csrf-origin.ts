import { defineEventHandler, getCookie, getHeader } from 'h3'
import { SESSION_TOKEN_COOKIE_NAMES } from '#shared/utils/session-hint'
import { assertSameOriginRequest } from '../utils/authCsrf'

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Same-origin CSRF boundary for every browser-session-authenticated mutating API route.
 * Requests authenticated via `Authorization` (Bearer app JWT / API key) or without a
 * browser session cookie (e.g. anonymous telemetry, device-auth start) pass through untouched.
 */
export default defineEventHandler((event) => {
  const path = event.path || ''
  if (!path.startsWith('/api/'))
    return

  const method = (event.method || 'GET').toUpperCase()
  if (!MUTATING_METHODS.has(method))
    return

  if (getHeader(event, 'authorization'))
    return

  const hasSessionCookie = SESSION_TOKEN_COOKIE_NAMES.some(name => Boolean(getCookie(event, name)))
  if (!hasSessionCookie)
    return

  assertSameOriginRequest(event)
})
