import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_ROUTES, consoleApi } from '@/api/endpoints'
import { assertSameOriginApiPath, clearCsrfTokenCache } from '@/api/http'
import { en } from '@/i18n/en'
import { zh } from '@/i18n/zh'
import { resolveLocalizedText } from '@/utils/format'

const SRC_ROOT = resolve(__dirname, '../..')

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (entry === '__tests__')
        continue
      results.push(...collectSourceFiles(full))
    }
    else if (/\.(ts|vue|js)$/.test(entry)) {
      results.push(full)
    }
  }
  return results
}

function collectEndpointStrings(node: unknown): string[] {
  if (typeof node === 'string')
    return [node]
  if (typeof node === 'function')
    return [String((node as (...args: string[]) => string)('id-1', 'ver-1'))]
  if (node && typeof node === 'object')
    return Object.values(node).flatMap(collectEndpointStrings)
  return []
}

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = []
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v))
      keys.push(...flattenKeys(v as Record<string, unknown>, full))
    else
      keys.push(full)
  }
  return keys.sort()
}

describe('API client contract & deleted-route guard', () => {
  afterEach(() => {
    clearCsrfTokenCache()
    vi.unstubAllGlobals()
  })

  it('restricts every route to same-origin /api/* paths', () => {
    const endpoints = collectEndpointStrings(API_ROUTES)
    expect(endpoints.length).toBeGreaterThan(40)
    for (const endpoint of endpoints)
      expect(endpoint.startsWith('/api/')).toBe(true)

    expect(() => assertSameOriginApiPath('https://other.example/api/auth/me')).toThrow()
    expect(() => assertSameOriginApiPath('/other/path')).toThrow()
  })

  it('calls exact redesigned nexus-api endpoints for Modules A/C/D and Device Flow', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })),
    )
    vi.stubGlobal('fetch', fetchMock)

    await consoleApi.getAdminUsage(30)
    await consoleApi.listAiProviders()
    await consoleApi.fetchAiProviderModels({ endpoint: 'https://api.openai.com/v1', apiKey: 'sk-test' })
    await consoleApi.testAiProvider({ endpoint: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' })
    await consoleApi.checkAiProvider('prov-1')
    await consoleApi.upsertAiScene({
      id: 'nexus.intelligence.text.chat',
      status: 'enabled',
      requiredCapabilities: ['text.chat'],
      bindings: [],
    })
    await consoleApi.getAiUsage({ days: 30 })
    await consoleApi.listDevices()
    await consoleApi.exportMyData()
    await consoleApi.deleteMyAccount({ confirm: 'DELETE_MY_DATA' })
    await consoleApi.refreshExchangeRates()
    await consoleApi.getDeviceAuthInfo('CODE-123')
    await consoleApi.approveDeviceAuth({ code: 'CODE-123', grantType: 'short' })
    await consoleApi.listSigningKeys()
    await consoleApi.listAdminStorePlugins({ page: 1, limit: 10 })
    await consoleApi.updatePrivacySettings({
      analytics: true,
      crashReports: true,
      usageData: false,
      personalization: false,
    })

    const calls = fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit)?.method ?? 'GET'} ${String(url)}`)
    expect(calls).toEqual([
      'GET /api/admin/usage?days=30',
      'GET /api/admin/ai/providers',
      'POST /api/admin/ai/providers/models',
      'POST /api/admin/ai/providers/test',
      'POST /api/admin/ai/providers/prov-1/check',
      'PUT /api/admin/ai/scenes',
      'GET /api/admin/ai/usage?days=30',
      'GET /api/devices',
      'GET /api/user/me/export',
      'DELETE /api/user/me',
      'POST /api/admin/exchange/refresh',
      'GET /api/app-auth/device/info?code=CODE-123',
      'POST /api/app-auth/device/approve',
      'GET /api/dashboard/plugin-signing-keys',
      'GET /api/admin/store/plugins?page=1&limit=10',
      'PATCH /api/dashboard/privacy-settings',
    ])

    const privacyCallBody = JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit)?.body))
    expect(privacyCallBody).toEqual({
      analytics: true,
      crashReports: true,
      usageData: false,
      personalization: false,
    })
  })

  it('contains zero references to deleted team, credits, sync, notifications, governance, checkin, oauth-idp, docs-runtime, or /_i18n/ endpoints', () => {
    const forbiddenSubstrings = [
      'admin/emergency',
      'admin/governance',
      'admin/risk',
      'admin/analytics/docs',
      'admin/release-evidence',
      'admin/oob',
      'admin/doc-comments',
      'admin/telemetry/ip-blocks',
      'admin/credits',
      'admin/codes',
      'admin/subscriptions',
      'dashboard/oauth',
      'oauth/authorize',
      'oauth/token',
      'dashboard/storage',
      'dashboard/team',
      'team/invitations',
      'dashboard/notifications',
      'notifications/',
      'dashboard/privacy-export-jobs',
      'account-deletion/terms-session',
      'credits/',
      'subscription/',
      'dashboard/intelligence/ip-bans',
      'fx-rate',
      '/_i18n/',
    ]

    const files = collectSourceFiles(SRC_ROOT)
    expect(files.length).toBeGreaterThan(20)

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const forbidden of forbiddenSubstrings)
        expect(content, `${file} must not reference ${forbidden}`).not.toContain(forbidden)

      // Enforce @talex-touch/utils/env helpers instead of typeof window/document/navigator
      expect(content, `${file} must not use typeof window`).not.toMatch(/\btypeof\s+window\b/)
      expect(content, `${file} must not use typeof document`).not.toMatch(/\btypeof\s+document\b/)
      expect(content, `${file} must not use typeof navigator`).not.toMatch(/\btypeof\s+navigator\b/)
    }
  })

  it('maintains 100% static key parity between en and zh i18n bundles', () => {
    expect(flattenKeys(en as unknown as Record<string, unknown>)).toEqual(
      flattenKeys(zh as unknown as Record<string, unknown>),
    )
  })

  it('resolves localized { en, zh } objects safely without [object Object]', () => {
    expect(resolveLocalizedText({ en: 'Release Notes', zh: '发布说明' }, 'en')).toBe('Release Notes')
    expect(resolveLocalizedText({ en: 'Release Notes', zh: '发布说明' }, 'zh')).toBe('发布说明')
    expect(resolveLocalizedText({ en: 'Fallback EN' }, 'zh')).toBe('Fallback EN')
    expect(resolveLocalizedText('Plain string', 'en')).toBe('Plain string')
    expect(resolveLocalizedText(null, 'en')).toBe('')
  })

  it('fetches and injects X-CSRF-Token and retries once on CSRF 403 for auth mutations', async () => {
    let csrfCalls = 0
    let signInAttempts = 0
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/auth/csrf') {
        csrfCalls += 1
        return Promise.resolve(new Response(JSON.stringify({ csrfToken: `token-${csrfCalls}` }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }))
      }
      if (url === '/api/auth/signin/email') {
        signInAttempts += 1
        const headers = (init?.headers ?? {}) as Record<string, string>
        if (signInAttempts === 1) {
          expect(headers['X-CSRF-Token']).toBe('token-1')
          return Promise.resolve(new Response(JSON.stringify({ statusMessage: 'Invalid or missing CSRF token.' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          }))
        }
        expect(headers['X-CSRF-Token']).toBe('token-2')
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    await consoleApi.requestEmailSignIn({ email: 'user@example.com' })
    await consoleApi.updateProfile({ name: 'Alice' })
    await consoleApi.bindEmail({ email: 'alice@example.com' })
    await consoleApi.promoteAdminBootstrap({ secret: 'boot-secret' })
    await consoleApi.signOut()

    expect(csrfCalls).toBe(2)
    expect(signInAttempts).toBe(2)

    const methodsAndUrls = fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit)?.method ?? 'GET'} ${String(url)}`)
    expect(methodsAndUrls).toEqual([
      'GET /api/auth/csrf',
      'POST /api/auth/signin/email',
      'GET /api/auth/csrf',
      'POST /api/auth/signin/email',
      'PATCH /api/auth/profile',
      'POST /api/auth/bind-email',
      'POST /api/auth/admin-bootstrap/promote',
      'POST /api/auth/signout',
    ])
  })

  it('wires admin user deletion, exchange history, and plugin scan waiver routes cleanly', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true, items: [], waivers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })),
    )
    vi.stubGlobal('fetch', fetchMock)

    await consoleApi.requestAdminUserDeletion('user-42', 'victim@example.com')
    await consoleApi.listAdminExchangeHistory({ limit: 10 })
    await consoleApi.listPluginScanWaivers()
    await consoleApi.createPluginScanWaiver({
      artifactSha256: 'a'.repeat(64),
      ruleId: 'PLUGIN_SCAN_NATIVE_BINARY',
      reason: 'Audited native addon',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })
    await consoleApi.revokePluginScanWaiver('waiver-1')
    await consoleApi.listAdminAudits({ page: 1, limit: 20, action: 'user.role.update' })
    await consoleApi.exportAdminAudits({ format: 'json', action: 'user.role.update' })

    const calls = fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit)?.method ?? 'GET'} ${String(url)}`)
    expect(calls).toEqual([
      'POST /api/admin/users/user-42/deletion',
      'GET /api/admin/exchange/history?limit=10',
      'GET /api/admin/plugin-scan-waivers',
      'POST /api/admin/plugin-scan-waivers',
      'DELETE /api/admin/plugin-scan-waivers/waiver-1',
      'GET /api/admin/audits?page=1&limit=20&action=user.role.update',
      'GET /api/admin/audits/export?format=json&action=user.role.update',
    ])
  })
})
