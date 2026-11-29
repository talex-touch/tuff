import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP_ROOT = resolve(__dirname, '../../..')

function matchesCloudflareWorkerRoute(pattern: string, urlWithoutScheme: string): boolean {
  // Cloudflare Workers routes match the full URL (host + pathname + query string),
  // forbid explicit '?' in route patterns, and only support a trailing wildcard '*'.
  expect(pattern).not.toContain('?')
  const wildcardIdx = pattern.indexOf('*')
  if (wildcardIdx === -1)
    return urlWithoutScheme === pattern
  expect(wildcardIdx).toBe(pattern.length - 1)
  return urlWithoutScheme.startsWith(pattern.slice(0, -1))
}

describe('Cloudflare Static Assets & Vite bundle contracts', () => {
  it('configures base "/" and isolated assetsDir "_console" with zero Nuxt dependencies', () => {
    const viteCfg = readFileSync(resolve(APP_ROOT, 'vite.config.ts'), 'utf8')
    expect(viteCfg).toContain(`base: '/'`)
    expect(viteCfg).toContain(`assetsDir: '_console'`)

    const pkg = JSON.parse(readFileSync(resolve(APP_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies }
    expect(allDeps.nuxt).toBeUndefined()
    expect(allDeps['@sidebase/nuxt-auth']).toBeUndefined()
    expect(allDeps['@nuxt/content']).toBeUndefined()
    expect(allDeps.pinia).toBeUndefined()
    expect(allDeps.echarts).toBeUndefined()
  })

  it('configures wrangler.jsonc for Cloudflare Workers SPA static assets', () => {
    const wrangler = JSON.parse(readFileSync(resolve(APP_ROOT, 'wrangler.jsonc'), 'utf8')) as {
      name: string
      assets: { directory: string, not_found_handling: string }
      routes: Array<{ pattern: string }>
    }
    expect(wrangler.name).toBe('tuff-nexus-console')
    expect(wrangler.assets.directory).toBe('dist')
    expect(wrangler.assets.not_found_handling).toBe('single-page-application')

    const patterns = wrangler.routes.map(r => r.pattern)
    expect(patterns).toContain('tuff.tagzxia.com/_console/*')
    expect(patterns).toContain('tuff.tagzxia.com/sign-in*')
    expect(patterns).toContain('tuff.tagzxia.com/sign-up*')
    expect(patterns).toContain('tuff.tagzxia.com/login*')
    expect(patterns).toContain('tuff.tagzxia.com/verify*')
    expect(patterns).toContain('tuff.tagzxia.com/device-auth*')
    expect(patterns).toContain('tuff.tagzxia.com/dashboard*')
    expect(patterns).toContain('tuff.tagzxia.com/admin*')
    expect(patterns).not.toContain('tuff.tagzxia.com/team')
    expect(patterns).not.toContain('tuff.tagzxia.com/team/*')

    const matchedByConsole = (url: string) =>
      patterns.some(pattern => matchesCloudflareWorkerRoute(pattern, url))

    // Bare paths, query-string URLs (OAuth / device-auth / email verify / pricing plan), and subpaths
    for (const consoleUrl of [
      'tuff.tagzxia.com/_console/index-abc.js',
      'tuff.tagzxia.com/sign-in',
      'tuff.tagzxia.com/sign-in?redirect_url=%2Fdevice-auth%3Fcode%3D570962e36ded&state=GVFqPxCF3q0c7F6hhmjbndUZJ-01vR9Q',
      'tuff.tagzxia.com/sign-in?plan=plus',
      'tuff.tagzxia.com/sign-up?redirect_url=%2Fdevice-auth%3Fcode%3D570962e36ded&state=abc',
      'tuff.tagzxia.com/login?redirect_url=%2Fdashboard',
      'tuff.tagzxia.com/device-auth',
      'tuff.tagzxia.com/device-auth?code=570962e36ded',
      'tuff.tagzxia.com/verify?email=u%40tuff.dev&token=tok',
      'tuff.tagzxia.com/verify-waiting',
      'tuff.tagzxia.com/verify-waiting?email=u%40tuff.dev&redirect_url=%2Fdevice-auth%3Fcode%3D123',
      'tuff.tagzxia.com/dashboard',
      'tuff.tagzxia.com/dashboard?denied=admin',
      'tuff.tagzxia.com/dashboard/devices',
      'tuff.tagzxia.com/admin',
      'tuff.tagzxia.com/admin?tab=users',
      'tuff.tagzxia.com/admin/ai',
    ]) {
      expect(matchedByConsole(consoleUrl), `Expected console route match for ${consoleUrl}`).toBe(true)
    }

    // Public web, docs, API, and removed team paths must never be captured by nexus-console
    for (const nonConsoleUrl of [
      'tuff.tagzxia.com/',
      'tuff.tagzxia.com/en',
      'tuff.tagzxia.com/zh/sign-in?redirect_url=%2Fdevice-auth',
      'tuff.tagzxia.com/en/docs/guide/start',
      'tuff.tagzxia.com/pricing',
      'tuff.tagzxia.com/store',
      'tuff.tagzxia.com/tuffex/en',
      'tuff.tagzxia.com/api/auth/me',
      'tuff.tagzxia.com/api/app-auth/device/start',
      'tuff.tagzxia.com/team',
      'tuff.tagzxia.com/team/join',
    ]) {
      expect(matchedByConsole(nonConsoleUrl), `Unexpected console route match for ${nonConsoleUrl}`).toBe(false)
    }
  })

  it('emits /* no-cache shell first and detaches Cache-Control for immutable /_console/* assets', () => {
    const headers = readFileSync(resolve(APP_ROOT, 'public/_headers'), 'utf8')
    const wildcardIdx = headers.indexOf('/*')
    const consoleIdx = headers.indexOf('/_console/*')
    expect(wildcardIdx).toBeGreaterThanOrEqual(0)
    expect(consoleIdx).toBeGreaterThan(wildcardIdx)
    const consoleBlock = headers.slice(consoleIdx)
    expect(consoleBlock).toContain('! Cache-Control')
    expect(consoleBlock).toContain('Cache-Control: public, max-age=31536000, immutable')
    expect(headers.slice(0, consoleIdx)).toContain('no-cache, no-store, must-revalidate')
  })
})
