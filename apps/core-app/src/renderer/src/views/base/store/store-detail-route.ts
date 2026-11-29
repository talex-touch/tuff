import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router'

export const STORE_DETAIL_ROUTE_NAME = '$I18n:router.storeDetail'

export const STORE_BASE_PATHS = new Set([
  '/store',
  '/store/installed',
  '/store/publisher',
  '/store/docs',
  '/store/cli'
])

export function isStoreSurfacePath(path: string): boolean {
  return path === '/store' || path.startsWith('/store/')
}

export function isStoreDetailPath(path: string): boolean {
  return path.startsWith('/store/') && !STORE_BASE_PATHS.has(path)
}

function safeDecodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Builds a Vue Router target for a store plugin detail dialog.
 *
 * Uses the named route so plugin IDs containing `/` (e.g. `npm:@talex-touch/touch-ai-sessions`
 * or `github:owner/repo`) are encoded cleanly instead of breaking single-segment path matching.
 */
export function buildStoreDetailRouteLocation(
  pluginId: string,
  providerId?: string | null
): RouteLocationRaw {
  return {
    name: STORE_DETAIL_ROUTE_NAME,
    params: { id: pluginId },
    query: providerId ? { provider: providerId } : undefined
  }
}

/**
 * Resolves the canonical store plugin ID from either `route.params.id` or `/store/...` path tail.
 */
export function resolveStoreDetailRouteId(
  route: Pick<RouteLocationNormalizedLoaded, 'path' | 'params'>
): string | null {
  if (!isStoreDetailPath(route.path)) {
    return null
  }

  const paramId = route.params?.id
  if (typeof paramId === 'string' && paramId.trim().length > 0) {
    return safeDecodeSegment(paramId.trim())
  }

  if (Array.isArray(paramId)) {
    const joined = paramId
      .filter((segment): segment is string => typeof segment === 'string' && segment.length > 0)
      .join('/')
      .trim()
    if (joined.length > 0) {
      return safeDecodeSegment(joined)
    }
  }

  const tail = route.path.slice('/store/'.length).trim()
  return tail.length > 0 ? safeDecodeSegment(tail) : null
}
