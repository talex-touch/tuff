import type { H3Event } from 'h3'
import { createError, getRequestURL, setResponseHeader, setResponseHeaders, setResponseStatus } from 'h3'
import { readCloudflareBindings } from './cloudflare'

export interface StaticAssetsFetcher {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

export const CONSOLE_SPA_SHELL_ASSET_PATH = '/_console/index.html'

export const CONSOLE_SPA_ROUTE_PREFIXES = [
  '/sign-in',
  '/sign-up',
  '/login',
  '/verify',
  '/verify-waiting',
  '/device-auth',
  '/dashboard',
  '/admin',
] as const

export const CONSOLE_SPA_RUN_WORKER_FIRST_PATTERNS = [
  '/sign-in*',
  '/sign-up*',
  '/login*',
  '/verify*',
  '/device-auth*',
  '/dashboard*',
  '/admin*',
] as const

export const CONSOLE_SPA_SHELL_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-cache, no-store, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
})

const CONSOLE_SPA_PATH_RE = /^\/(?:sign-in|sign-up|login|verify-waiting|verify|device-auth|dashboard|admin)(?:\/|$)/

export function normalizePathname(rawPath: string | undefined): string {
  const path = String(rawPath || '')
  const queryIdx = path.indexOf('?')
  return queryIdx >= 0 ? path.slice(0, queryIdx) : path
}

export function isConsoleSpaPath(rawPath: string | undefined): boolean {
  const pathname = normalizePathname(rawPath)
  return CONSOLE_SPA_PATH_RE.test(pathname)
}

export function resolveStaticAssetsFetcher(event: H3Event): StaticAssetsFetcher | null {
  const bindings = readCloudflareBindings(event) as Record<string, unknown> | undefined
  const candidate = bindings?.ASSETS as Partial<StaticAssetsFetcher> | undefined
  if (candidate && typeof candidate.fetch === 'function')
    return candidate as StaticAssetsFetcher
  return null
}

export async function serveConsoleSpaShell(event: H3Event): Promise<string | undefined> {
  if (!isConsoleSpaPath(event.path))
    return undefined

  const method = (event.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    setResponseStatus(event, 405, 'Method Not Allowed')
    setResponseHeader(event, 'Allow', 'GET, HEAD')
    return 'Method Not Allowed'
  }

  const assets = resolveStaticAssetsFetcher(event)
  if (!assets) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Console static assets binding (ASSETS) is unavailable.',
    })
  }

  const requestUrl = getRequestURL(event)
  const shellUrl = new URL(CONSOLE_SPA_SHELL_ASSET_PATH, requestUrl.origin)
  const assetResponse = await assets.fetch(new Request(shellUrl.toString(), { method: 'GET' }))
  if (!assetResponse.ok) {
    throw createError({
      statusCode: 503,
      statusMessage: `Console SPA shell asset returned HTTP ${assetResponse.status}.`,
    })
  }

  setResponseStatus(event, 200)
  setResponseHeaders(event, CONSOLE_SPA_SHELL_HEADERS)
  if (method === 'HEAD')
    return ''

  return await assetResponse.text()
}
