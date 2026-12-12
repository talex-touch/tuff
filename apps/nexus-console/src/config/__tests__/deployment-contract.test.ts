import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP_ROOT = resolve(__dirname, '../../..')

function matchesRunWorkerFirstRule(rule: string, pathname: string): boolean {
  expect(rule).not.toContain('?')
  expect(rule.startsWith('/')).toBe(true)
  const wildcardIdx = rule.indexOf('*')
  if (wildcardIdx === -1)
    return pathname === rule
  expect(wildcardIdx).toBe(rule.length - 1)
  return pathname.startsWith(rule.slice(0, -1))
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

  it('routes all console SPA paths through unified tuff-nexus-api run_worker_first while keeping /_console/* on edge assets', () => {
    const wrangler = JSON.parse(readFileSync(resolve(APP_ROOT, '../nexus-api/wrangler.jsonc'), 'utf8')) as {
      name: string
      assets: {
        directory: string
        binding: string
        html_handling: string
        not_found_handling: string
        run_worker_first: string[]
      }
      routes: Array<{ pattern: string }>
    }
    expect(wrangler.name).toBe('tuff-nexus-api')
    expect(wrangler.routes.map(r => r.pattern)).toEqual(['tuff.tagzxia.com/*'])
    expect(wrangler.assets.directory).toBe('.dist-cf-unified')
    expect(wrangler.assets.binding).toBe('ASSETS')
    expect(wrangler.assets.not_found_handling).toBe('404-page')

    const rules = wrangler.assets.run_worker_first
    expect(rules).toContain('/api/*')
    expect(rules).toContain('/sign-in*')
    expect(rules).toContain('/sign-up*')
    expect(rules).toContain('/login*')
    expect(rules).toContain('/verify*')
    expect(rules).toContain('/device-auth*')
    expect(rules).toContain('/dashboard*')
    expect(rules).toContain('/admin*')
    expect(rules).not.toContain('/_console/*')
    expect(rules).not.toContain('/team')
    expect(rules).not.toContain('/team/*')

    const consoleRules = rules.filter(r => r !== '/api/*')
    const matchedByConsoleWorker = (url: string) => {
      const pathname = new URL(`https://${url}`).pathname
      return consoleRules.some(rule => matchesRunWorkerFirstRule(rule, pathname))
    }

    // Bare paths, query-string URLs (OAuth / device-auth / email verify / pricing plan), and subpaths
    for (const consoleUrl of [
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
      expect(matchedByConsoleWorker(consoleUrl), `Expected console route match for ${consoleUrl}`).toBe(true)
    }

    // Public web, docs, static console assets, API, and removed team paths must never invoke the console SPA handler
    for (const nonConsoleUrl of [
      'tuff.tagzxia.com/',
      'tuff.tagzxia.com/_console/index-abc.js',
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
      expect(matchedByConsoleWorker(nonConsoleUrl), `Unexpected console route match for ${nonConsoleUrl}`).toBe(false)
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
