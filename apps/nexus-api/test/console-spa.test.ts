import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import consoleSpaMiddleware from '../server/middleware/console-spa'
import {
  CONSOLE_SPA_RUN_WORKER_FIRST_PATTERNS,
  CONSOLE_SPA_SHELL_ASSET_PATH,
  isConsoleSpaPath,
} from '../server/utils/consoleSpa'
import { createTestEvent } from './helpers/test-runtime'

const SAMPLE_SHELL_HTML = '<!doctype html><html><head><script type="module" src="/_console/index-abc.js"></script></head><body><div id="app"></div></body></html>'

function createMockAssetsFetcher(html = SAMPLE_SHELL_HTML, status = 200) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (new URL(url).pathname === CONSOLE_SPA_SHELL_ASSET_PATH) {
      return new Response(html, {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    }
    return new Response('Not Found', { status: 404 })
  })
}

describe('unified Console SPA middleware', () => {
  it('matches all auth, verification, dashboard, and admin console routes only', () => {
    for (const path of [
      '/sign-in',
      '/sign-in?redirect_url=%2Fdevice-auth%3Fcode%3D123',
      '/sign-up',
      '/login',
      '/verify?email=u%40tuff.dev&token=tok',
      '/verify-waiting',
      '/verify-waiting?email=u%40tuff.dev',
      '/device-auth',
      '/device-auth?code=570962e36ded',
      '/dashboard',
      '/dashboard/devices',
      '/admin',
      '/admin/ai',
    ]) {
      expect(isConsoleSpaPath(path), `Expected console route match: ${path}`).toBe(true)
    }

    for (const path of [
      '/',
      '/en',
      '/zh/sign-in',
      '/en/docs/guide/start',
      '/pricing',
      '/store',
      '/tuffex/en',
      '/_console/index-abc.js',
      '/_tuff-web/entry-abc.js',
      '/api/auth/me',
      '/api/admin/users',
      '/team',
      '/sign-in-typo',
    ]) {
      expect(isConsoleSpaPath(path), `Unexpected console route match: ${path}`).toBe(false)
    }
  })

  it('serves /_console canonical asset with no-store and security headers on GET and HEAD', async () => {
    expect(CONSOLE_SPA_SHELL_ASSET_PATH).toBe('/_console')
    const fetchMock = createMockAssetsFetcher()
    const event = createTestEvent({
      url: '/sign-in?redirect_url=%2Fdashboard',
      method: 'GET',
      env: { ASSETS: { fetch: fetchMock } },
    })

    const body = await consoleSpaMiddleware(event)
    expect(body).toBe(SAMPLE_SHELL_HTML)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(event.node.res.statusCode).toBe(200)
    expect(event.node.res.getHeader('cache-control')).toBe('no-cache, no-store, must-revalidate')
    expect(event.node.res.getHeader('x-content-type-options')).toBe('nosniff')
    expect(event.node.res.getHeader('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(event.node.res.getHeader('x-frame-options')).toBe('DENY')

    const headEvent = createTestEvent({
      url: '/dashboard/devices',
      method: 'HEAD',
      env: { ASSETS: { fetch: fetchMock } },
    })
    const headBody = await consoleSpaMiddleware(headEvent)
    expect(headBody).toBe('')
    expect(headEvent.node.res.statusCode).toBe(200)
  })

  it('passes API and public routes through untouched and rejects non-GET/HEAD on console paths', async () => {
    const fetchMock = createMockAssetsFetcher()
    const apiEvent = createTestEvent({
      url: '/api/auth/me',
      method: 'GET',
      env: { ASSETS: { fetch: fetchMock } },
    })
    expect(await consoleSpaMiddleware(apiEvent)).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()

    const postEvent = createTestEvent({
      url: '/sign-in',
      method: 'POST',
      env: { ASSETS: { fetch: fetchMock } },
    })
    const res = await consoleSpaMiddleware(postEvent)
    expect(res).toBe('Method Not Allowed')
    expect(postEvent.node.res.statusCode).toBe(405)
    expect(postEvent.node.res.getHeader('allow')).toBe('GET, HEAD')
  })

  it('keeps wrangler.jsonc run_worker_first aligned with /api/* and all console SPA prefixes', () => {
    const wrangler = JSON.parse(
      readFileSync(resolve(__dirname, '../wrangler.jsonc'), 'utf8'),
    ) as {
      name: string
      routes: Array<{ pattern: string }>
      assets: {
        directory: string
        binding: string
        html_handling: string
        not_found_handling: string
        run_worker_first: string[]
      }
    }

    expect(wrangler.name).toBe('tuff-nexus-api')
    expect(wrangler.routes.map(r => r.pattern)).toEqual(['tuff.tagzxia.com/*'])
    expect(wrangler.assets.directory).toBe('.dist-cf-unified')
    expect(wrangler.assets.binding).toBe('ASSETS')
    expect(wrangler.assets.html_handling).toBe('drop-trailing-slash')
    expect(wrangler.assets.not_found_handling).toBe('404-page')
    expect(wrangler.assets.run_worker_first).toEqual([
      '/api/*',
      ...CONSOLE_SPA_RUN_WORKER_FIRST_PATTERNS,
    ])
  })
})
