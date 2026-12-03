import type { H3Event } from 'h3'
import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import { createError, getCookie, getHeader } from 'h3'
import { resolveAuthBaseUrl } from './authOAuth'
import { resolveSessionAuthSecret } from './sessionAuthSecret'
import { verifyTransientCookiePayload } from './sessionJwt'

export const CSRF_COOKIE_NAME = 'nexus_csrf_token'

function safeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8')
  const rightBuf = Buffer.from(right, 'utf8')
  if (leftBuf.length === 0 || leftBuf.length !== rightBuf.length)
    return false
  return timingSafeEqual(leftBuf, rightBuf)
}

function normalizeOrigin(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'null')
    return null
  try {
    return new URL(trimmed).origin
  }
  catch {
    return null
  }
}

export function assertSameOriginRequest(event: H3Event): void {
  const secFetchSite = getHeader(event, 'sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite === 'cross-site') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Cross-site request blocked.',
    })
  }

  const allowedOrigin = normalizeOrigin(resolveAuthBaseUrl(event))
  const originHeader = getHeader(event, 'origin')
  if (originHeader !== undefined) {
    const requestOrigin = normalizeOrigin(originHeader)
    if (!allowedOrigin || !requestOrigin || requestOrigin !== allowedOrigin) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Invalid request origin.',
      })
    }
    return
  }

  const refererHeader = getHeader(event, 'referer')
  if (refererHeader !== undefined && refererHeader.trim()) {
    const refererOrigin = normalizeOrigin(refererHeader)
    if (!allowedOrigin || !refererOrigin || refererOrigin !== allowedOrigin) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Invalid request origin.',
      })
    }
  }
}

export async function requireAuthCsrf(
  event: H3Event,
  body?: Record<string, unknown> | null,
): Promise<void> {
  assertSameOriginRequest(event)

  const rawCookie = getCookie(event, CSRF_COOKIE_NAME)
  const headerToken = getHeader(event, 'x-csrf-token') ?? getHeader(event, 'x-xsrf-token')
  const bodyToken = body && typeof body === 'object' && typeof body.csrfToken === 'string'
    ? body.csrfToken
    : ''
  const submittedToken = (headerToken ?? bodyToken).trim()

  if (!rawCookie || !submittedToken) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Invalid or missing CSRF token.',
    })
  }

  const secret = resolveSessionAuthSecret(event)
  const verified = await verifyTransientCookiePayload<{ csrfToken?: string }>(secret, 'csrf', rawCookie)
  const expectedToken = typeof verified?.csrfToken === 'string' ? verified.csrfToken.trim() : ''

  if (!expectedToken || !safeEqual(submittedToken, expectedToken)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Invalid or missing CSRF token.',
    })
  }
}
