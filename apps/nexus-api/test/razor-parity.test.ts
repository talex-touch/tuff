import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import adminBootstrapPromoteAlias from '../server/api/admin-bootstrap/promote.post'
import adminBootstrapStatusAlias from '../server/api/admin-bootstrap/status.get'
import adminAiProviderDeleteHandler from '../server/api/admin/ai/providers/[id].delete'
import adminAiProviderPatchHandler from '../server/api/admin/ai/providers/[id].patch'
import adminAiProviderCreateHandler from '../server/api/admin/ai/providers/index.post'
import adminAiSceneDeleteHandler from '../server/api/admin/ai/scenes/[id].delete'
import adminAiScenePutHandler from '../server/api/admin/ai/scenes/index.put'
import adminExchangeHistoryHandler from '../server/api/admin/exchange/history.get'
import adminExchangeRefreshHandler from '../server/api/admin/exchange/refresh.post'
import adminMaintenanceRetentionHandler from '../server/api/admin/maintenance/retention.post'
import adminUserDeletionHandler from '../server/api/admin/users/[id]/deletion.post'
import authEmailCallbackHandler from '../server/api/auth/callback/email.get'
import authCsrfHandler from '../server/api/auth/csrf.get'
import authMeHandler from '../server/api/auth/me.get'
import internalMaintenanceHandler from '../server/api/internal/maintenance/[task].post'
import passkeyOptionsHandler from '../server/api/passkeys/options.get'
import passkeyRegisterOptionsHandler from '../server/api/passkeys/register-options.post'
import passkeyRegisterVerifyHandler from '../server/api/passkeys/register-verify.post'
import passkeyVerifyHandler from '../server/api/passkeys/verify.post'
import telemetryIngestHandler from '../server/api/telemetry/ingest.post'
import unlinkAccountHandler from '../server/api/user/linked-accounts/[provider].delete'
import userMeHandler from '../server/api/user/me.get'
import csrfOriginMiddleware from '../server/middleware/csrf-origin'
import { listAdminAudits } from '../server/utils/adminAuditStore'
import { createApiKey, listApiKeys } from '../server/utils/apiKeyStore'
import {
  createUser,
  createVerificationToken,
  getUserById,
  linkAccount,
  upsertDevice,
} from '../server/utils/authStore'
import {
  clearPlatformGovernanceEventsMemoryForTest,
  recordPlatformGovernanceEvent,
} from '../server/utils/platformGovernanceStore'
import {
  finalizeAccountDeletion,
  getAccountDeletionAudit,
} from '../server/utils/privacyDataStore'
import { clearRateLimitMemoryForTest } from '../server/utils/rateLimit'
import { resolveSpeechCatalogSource } from '../server/utils/speechCatalogStore'
import {
  buildSessionCookieHeader,
  createMemoryKv,
  createSqliteD1Database,
  createTestEvent,
  seedTestUser,
} from './helpers/test-runtime'

afterEach(() => {
  vi.restoreAllMocks()
  clearRateLimitMemoryForTest()
  clearPlatformGovernanceEventsMemoryForTest()
})

async function issueCsrfContext(db: ReturnType<typeof createSqliteD1Database>) {
  const csrfEvent = createTestEvent({ db, url: '/api/auth/csrf' })
  const { csrfToken } = await authCsrfHandler(csrfEvent)
  const raw = csrfEvent.node.res.getHeader('set-cookie')
  const first = Array.isArray(raw) ? raw[0] : String(raw || '')
  const cookiePair = first.split(';')[0] || ''
  return { csrfToken, cookiePair }
}

describe('Nexus Razor Parity: Missing Production Routes', () => {
  it('exposes /api/admin-bootstrap/{status,promote} aliases and reads CF binding ADMINSECRET across auth/me, user/me, and status', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const firstUser = await seedTestUser(db, { email: 'first-bootstrap@example.com', role: 'user' })
    const cookie = await buildSessionCookieHeader({ userId: firstUser.id, email: firstUser.email, role: 'user' })

    const meRes = await authMeHandler(createTestEvent({
      db,
      kv,
      url: '/api/auth/me',
      headers: { cookie },
      env: { ADMINSECRET: 'cf-binding-bootstrap-secret' },
    }))
    expect(meRes?.adminBootstrap).toMatchObject({
      enabled: true,
      required: true,
      isFirstUser: true,
      canPromote: true,
    })

    const userMeRes = await userMeHandler(createTestEvent({
      db,
      kv,
      url: '/api/user/me',
      headers: { cookie },
      env: { ADMIN_SECRET: 'cf-binding-bootstrap-secret' },
    }))
    expect(userMeRes?.adminBootstrap?.canPromote).toBe(true)

    const statusRes = await adminBootstrapStatusAlias(createTestEvent({
      db,
      kv,
      url: '/api/admin-bootstrap/status',
      headers: { cookie },
      env: { ADMINSECRET: 'cf-binding-bootstrap-secret' },
    }))
    expect(statusRes).toMatchObject({
      enabled: true,
      required: true,
      adminExists: false,
      isFirstUser: true,
      canPromote: true,
    })

    const csrf = await issueCsrfContext(db)
    const promoteRes = await adminBootstrapPromoteAlias(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin-bootstrap/promote',
      env: { ADMINSECRET: 'cf-binding-bootstrap-secret' },
      headers: {
        cookie: `${cookie}; ${csrf.cookiePair}`,
        origin: 'https://tuff.tagzxia.com',
        'x-csrf-token': csrf.csrfToken,
        'cf-connecting-ip': '203.0.113.50',
      },
      body: { secret: 'cf-binding-bootstrap-secret' },
    }))
    expect(promoteRes.success).toBe(true)
    expect(promoteRes.user.role).toBe('admin')
  })

  it('serves admin exchange history snapshots and per-currency rate history with validation', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'fx-admin@example.com', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      result: 'success',
      base_code: 'USD',
      time_last_update_unix: 1_760_000_000,
      time_next_update_unix: 1_760_028_800,
      conversion_rates: { USD: 1, CNY: 7.21, EUR: 0.91 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))

    await adminExchangeRefreshHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/exchange/refresh',
      headers: { cookie: adminCookie },
      env: { EXCHANGE_RATE_API_KEY: 'fx-test-key-history' },
      body: { force: true },
    }))

    const snapshots = await adminExchangeHistoryHandler(createTestEvent({
      db,
      kv,
      url: '/api/admin/exchange/history?limit=10',
      headers: { cookie: adminCookie },
    }))
    expect(snapshots.base).toBe('USD')
    expect(snapshots.items.length).toBeGreaterThanOrEqual(1)

    const cnyHistory = await adminExchangeHistoryHandler(createTestEvent({
      db,
      kv,
      url: '/api/admin/exchange/history?target=cny&limit=10',
      headers: { cookie: adminCookie },
    }))
    expect(cnyHistory.target).toBe('CNY')
    expect(cnyHistory.items.length).toBeGreaterThanOrEqual(1)

    // Invalid currency code -> 400
    await expect(adminExchangeHistoryHandler(createTestEvent({
      db,
      kv,
      url: '/api/admin/exchange/history?target=INVALID',
      headers: { cookie: adminCookie },
    }))).rejects.toMatchObject({ statusCode: 400 })

    // Invalid time range -> 400
    await expect(adminExchangeHistoryHandler(createTestEvent({
      db,
      kv,
      url: '/api/admin/exchange/history?since=2000&until=1000',
      headers: { cookie: adminCookie },
    }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('runs admin telemetry & governance retention (dryRun + live db.batch rollup/delete) and logs audit', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'ret-admin@example.com', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    // Seed telemetry via real ingest route, then backdate rows beyond retention window
    await telemetryIngestHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/telemetry/ingest',
      cf: { country: 'US' },
      body: {
        events: [
          { eventType: 'app_launch', clientId: 'ret-c1', version: '2.5.0', platform: 'darwin' },
          { eventType: 'plugin_action', clientId: 'ret-c1', pluginId: 'demo', version: '2.5.0' },
        ],
      },
    }))
    const oldDate = '2025-01-10T00:00:00.000Z'
    db.sqlite.prepare(`UPDATE telemetry_events SET created_at = ?`).run(oldDate)

    await recordPlatformGovernanceEvent(createTestEvent({ db }), {
      scope: 'plugin-security-scan',
      action: 'scan.passed',
      actorId: admin.id,
      resourceType: 'plugin',
      resourceId: 'p-1',
    })
    db.sqlite.prepare(`UPDATE platform_governance_events SET occurred_at = ?`).run(oldDate)

    // Dry run counts rows without deleting
    const dryRes = await adminMaintenanceRetentionHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/admin/maintenance/retention',
      headers: { cookie: adminCookie },
      body: { dryRun: true, telemetryRetentionDays: 7, governanceRetentionDays: 14 },
    }))
    expect(dryRes.result.dryRun).toBe(true)
    const dryTelemetry = dryRes.result.tables.find(t => t.table === 'telemetry_events')
    const dryGov = dryRes.result.tables.find(t => t.table === 'platform_governance_events')
    expect(dryTelemetry?.matched).toBe(2)
    expect(dryTelemetry?.deleted).toBe(0)
    expect(dryGov?.matched).toBe(1)
    expect(dryGov?.deleted).toBe(0)

    // Live sweep atomically rolls up to daily_stats and deletes old rows
    const liveRes = await adminMaintenanceRetentionHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/admin/maintenance/retention',
      headers: { cookie: adminCookie },
      body: { dryRun: false, telemetryRetentionDays: 7, governanceRetentionDays: 14 },
    }))
    expect(liveRes.result.dryRun).toBe(false)
    expect(liveRes.result.tables.find(t => t.table === 'telemetry_events')?.deleted).toBe(2)
    expect(liveRes.result.tables.find(t => t.table === 'platform_governance_events')?.deleted).toBe(1)

    const rolledUp = db.sqlite.prepare(`SELECT stat_type, value FROM daily_stats WHERE date = '2025-01-10'`).all() as Array<{ stat_type: string, value: number }>
    expect(rolledUp).toEqual(expect.arrayContaining([
      expect.objectContaining({ stat_type: 'total_events', value: 2 }),
      expect.objectContaining({ stat_type: 'governance_total_events', value: 1 }),
    ]))

    const { audits } = await listAdminAudits(createTestEvent({ db }), { page: 1, limit: 10 })
    expect(audits.some(a => a.action === 'maintenance.telemetry_retention.run')).toBe(true)
  })

  it('supports admin-initiated user deletion and idempotent atomic finalization via internal maintenance worker', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'del-admin@example.com', role: 'admin' })
    const target = await seedTestUser(db, { email: 'del-target@example.com', role: 'user' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    await upsertDevice(createTestEvent({ db }), target.id, 'target-dev-1', { deviceName: 'Work Mac' })
    await createApiKey(createTestEvent({ db }), target.id, 'Target PAT', ['plugin:read'])

    // Wrong confirmEmail -> 400
    await expect(adminUserDeletionHandler(createTestEvent({
      db,
      method: 'POST',
      url: `/api/admin/users/${target.id}/deletion`,
      params: { id: target.id },
      headers: { cookie: adminCookie },
      body: { confirmEmail: 'wrong@example.com' },
    }))).rejects.toMatchObject({ statusCode: 400 })

    // Self-deletion via admin endpoint -> 400
    await expect(adminUserDeletionHandler(createTestEvent({
      db,
      method: 'POST',
      url: `/api/admin/users/${admin.id}/deletion`,
      params: { id: admin.id },
      headers: { cookie: adminCookie },
      body: { confirmEmail: admin.email },
    }))).rejects.toMatchObject({ statusCode: 400 })

    // Valid deletion request transitions user, revokes devices, deletes API keys, logs audit
    const delRes = await adminUserDeletionHandler(createTestEvent({
      db,
      method: 'POST',
      url: `/api/admin/users/${target.id}/deletion`,
      params: { id: target.id },
      headers: { cookie: adminCookie },
      body: { confirmEmail: 'DEL-TARGET@EXAMPLE.COM' },
    }))
    expect(delRes.user.status).toBe('deletion_pending')
    expect(delRes.revokedDevices).toBe(1)
    expect(delRes.deletedApiKeys).toBe(1)
    expect(await listApiKeys(createTestEvent({ db }), target.id)).toHaveLength(0)

    // Backdate scheduled deletion window to the past so internal maintenance finalizes it
    const expiredAt = '2025-01-01T00:00:00.000Z'
    db.sqlite.prepare(`UPDATE auth_users SET deletion_scheduled_at = ? WHERE id = ?`).run(expiredAt, target.id)

    // Internal maintenance rejects missing/wrong secret with 404 (fail-closed)
    await expect(internalMaintenanceHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/internal/maintenance/privacy-deletions',
      params: { task: 'privacy-deletions' },
      env: { MAINTENANCE_SECRET: 'super-secret-worker-key' },
      headers: { 'x-maintenance-secret': 'wrong-secret' },
    }))).rejects.toMatchObject({ statusCode: 404 })

    // Retired `docs` task returns 404 even with valid secret
    await expect(internalMaintenanceHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/internal/maintenance/docs',
      params: { task: 'docs' },
      env: { MAINTENANCE_SECRET: 'super-secret-worker-key' },
      headers: { 'x-maintenance-secret': 'super-secret-worker-key' },
    }))).rejects.toMatchObject({ statusCode: 404 })

    // Valid secret finalizes expired deletion atomically
    const maintRes = await internalMaintenanceHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/internal/maintenance/privacy-deletions',
      params: { task: 'privacy-deletions' },
      env: { MAINTENANCE_SECRET: 'super-secret-worker-key' },
      headers: { 'x-maintenance-secret': 'super-secret-worker-key' },
    }))
    expect(maintRes.task).toBe('privacy-deletions')
    expect((maintRes.result as { finalized: number, failed: number })).toMatchObject({ finalized: 1, failed: 0 })

    const anonymized = await getUserById(createTestEvent({ db }), target.id)
    expect(anonymized?.status).toBe('disabled')
    expect(anonymized?.email).toMatch(/^deleted\+[a-f0-9]{24}@deleted\.invalid$/)
    expect(anonymized?.name).toBeNull()

    const audit = await getAccountDeletionAudit(createTestEvent({ db }), target.id)
    expect(audit?.status).toBe('finalized')
    expect(audit?.summary.financialRecordsPreserved).toBe(true)

    // Replay finalization is idempotent (`already_finalized`)
    const replay = await finalizeAccountDeletion(createTestEvent({ db }), target.id)
    expect(replay.status).toBe('already_finalized')

    // Internal retention task runs cleanly with lease coordination
    const retRun1 = await internalMaintenanceHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/internal/maintenance/retention',
      params: { task: 'retention' },
      env: { MAINTENANCE_SECRET: 'super-secret-worker-key' },
      headers: { 'x-maintenance-secret': 'super-secret-worker-key' },
    }))
    expect((retRun1.result as { status: string }).status).toBe('completed')

    const retRun2 = await internalMaintenanceHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/internal/maintenance/retention',
      params: { task: 'retention' },
      env: { MAINTENANCE_SECRET: 'super-secret-worker-key' },
      headers: { 'x-maintenance-secret': 'super-secret-worker-key' },
    }))
    expect((retRun2.result as { status: string }).status).toBe('skipped')
  })
})

describe('Nexus Razor Hardening: CSRF Origin Middleware, Runtime Bindings, Email Verification & Admin Audits', () => {
  it('enforces same-origin check on cookie-authenticated mutations while allowing same-origin and Bearer calls', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'csrf-user@example.com' })
    const sessionCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email })

    // Cross-site POST with session cookie -> 403
    expect(() => csrfOriginMiddleware(createTestEvent({
      db,
      method: 'POST',
      url: '/api/devices/rename',
      headers: {
        cookie: sessionCookie,
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      },
    }))).toThrow(/Cross-site|origin/i)

    // Mismatched Origin on DELETE with session cookie -> 403
    expect(() => csrfOriginMiddleware(createTestEvent({
      db,
      method: 'DELETE',
      url: '/api/user/me',
      headers: {
        cookie: sessionCookie,
        origin: 'https://phish.example',
      },
    }))).toThrow(/Invalid request origin/i)

    // Same-origin POST with session cookie -> allowed
    expect(() => csrfOriginMiddleware(createTestEvent({
      db,
      method: 'POST',
      url: '/api/devices/rename',
      headers: {
        cookie: sessionCookie,
        origin: 'https://tuff.tagzxia.com',
        'sec-fetch-site': 'same-origin',
      },
    }))).not.toThrow()

    // Bearer-authenticated mutation (CLI/CoreApp) -> allowed even without Origin match
    expect(() => csrfOriginMiddleware(createTestEvent({
      db,
      method: 'POST',
      url: '/api/dashboard/plugins',
      headers: {
        cookie: sessionCookie,
        authorization: 'Bearer tuff_pat_token',
        origin: 'https://desktop.local',
      },
    }))).not.toThrow()

    // Safe GET request -> allowed
    expect(() => csrfOriginMiddleware(createTestEvent({
      db,
      method: 'GET',
      url: '/api/auth/me',
      headers: {
        cookie: sessionCookie,
        origin: 'https://other.example',
      },
    }))).not.toThrow()
  })

  it('reads runtime AUTH_ORIGIN on passkeys, AUTH_EMAIL_FROM on unlink, NEXUS_SPEECH_CATALOG_URL on speech catalog, and rejects malformed clientDataJSON with 400', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'pk-user@example.com' })
    const cookie = await buildSessionCookieHeader({ userId: user.id, email: user.email })

    const opts = await passkeyOptionsHandler(createTestEvent({
      db,
      url: '/api/passkeys/options',
      env: { AUTH_ORIGIN: 'https://custom-runtime.tuff.example' },
    }))
    expect(opts.rpId).toBe('custom-runtime.tuff.example')

    const regOpts = await passkeyRegisterOptionsHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/passkeys/register-options',
      headers: { cookie },
      env: { AUTH_ORIGIN: 'https://custom-runtime.tuff.example' },
    }))
    expect(regOpts.rp.id).toBe('custom-runtime.tuff.example')

    // Malformed clientDataJSON yields 400 (not 500)
    await expect(passkeyVerifyHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/passkeys/verify',
      headers: { 'cf-connecting-ip': '203.0.113.88' },
      body: { credential: { id: 'cred-1', response: { clientDataJSON: Buffer.from('not-json').toString('base64url') } } },
    }))).rejects.toMatchObject({ statusCode: 400 })

    await expect(passkeyRegisterVerifyHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/passkeys/register-verify',
      headers: { cookie },
      body: { credential: { response: { attestationObject: 'abc', clientDataJSON: Buffer.from('{bad').toString('base64url') } } },
    }))).rejects.toMatchObject({ statusCode: 400 })

    // Unlink account respects runtime CF binding AUTH_EMAIL_FROM
    await linkAccount(createTestEvent({ db }), user.id, 'github', 'gh-100')
    const unlinkRes = await unlinkAccountHandler(createTestEvent({
      db,
      method: 'DELETE',
      url: '/api/user/linked-accounts/github',
      params: { provider: 'github' },
      headers: { cookie },
      env: { AUTH_EMAIL_FROM: 'tuff@runtime.example' },
    }))
    expect(unlinkRes).toEqual({ success: true, unlinked: true })

    // Speech catalog source honors CF binding NEXUS_SPEECH_CATALOG_URL
    const speechSource = resolveSpeechCatalogSource(createTestEvent({
      env: { NEXUS_SPEECH_CATALOG_URL: 'https://mirror.example.com/speech/' },
    }))
    expect(speechSource).toBe('https://mirror.example.com/speech')
  })

  it('marks unverified users as verified upon email magic-link callback', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const unverified = await createUser(createTestEvent({ db }), {
      email: 'magic-upgrade@example.com',
      emailState: 'unverified',
    })
    const token = await createVerificationToken(createTestEvent({ db }), unverified.email, 60_000)

    const cbEvent = createTestEvent({
      db,
      kv,
      url: `/api/auth/callback/email?email=${encodeURIComponent(unverified.email)}&token=${encodeURIComponent(token)}`,
      headers: { 'cf-connecting-ip': '203.0.113.99' },
    })
    await authEmailCallbackHandler(cbEvent)
    expect(cbEvent.node.res.statusCode).toBe(302)
    expect(String(cbEvent.node.res.getHeader('location'))).toContain('/dashboard')

    const updated = await getUserById(createTestEvent({ db }), unverified.id)
    expect(updated?.emailState).toBe('verified')
    expect(updated?.emailVerified).toBeTruthy()
  })

  it('records admin audits for AI provider & scene mutations without leaking secrets', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'audit-ai-admin@example.com', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    const created = await adminAiProviderCreateHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers',
      headers: { cookie: adminCookie },
      body: {
        name: 'audited-openai',
        displayName: 'Audited OpenAI',
        vendor: 'custom',
        protocol: 'openai-compatible',
        baseUrl: 'https://api.openai.com/v1',
        authType: 'api_key',
        credentials: { apiKey: 'sk-audit-never-logged' },
        models: ['gpt-4o-mini'],
        capabilities: ['chat.completion'],
      },
    }))
    const providerId = created.provider.id

    await adminAiProviderPatchHandler(createTestEvent({
      db,
      kv,
      method: 'PATCH',
      url: `/api/admin/ai/providers/${providerId}`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
      body: { status: 'disabled' },
    }))

    await adminAiScenePutHandler(createTestEvent({
      db,
      kv,
      method: 'PUT',
      url: '/api/admin/ai/scenes',
      headers: { cookie: adminCookie },
      body: {
        id: 'scene.audit.demo',
        displayName: 'Audit Demo',
        owner: 'nexus',
        requiredCapabilities: ['chat.completion'],
        bindings: [],
      },
    }))

    await adminAiSceneDeleteHandler(createTestEvent({
      db,
      kv,
      method: 'DELETE',
      url: '/api/admin/ai/scenes/scene.audit.demo',
      params: { id: 'scene.audit.demo' },
      headers: { cookie: adminCookie },
    }))

    await adminAiProviderDeleteHandler(createTestEvent({
      db,
      kv,
      method: 'DELETE',
      url: `/api/admin/ai/providers/${providerId}`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
    }))

    const { audits } = await listAdminAudits(createTestEvent({ db }), { page: 1, limit: 20 })
    const actions = audits.map(a => a.action)
    expect(actions).toEqual(expect.arrayContaining([
      'ai.provider.create',
      'ai.provider.update',
      'ai.provider.delete',
      'ai.scene.create',
      'ai.scene.delete',
    ]))
    expect(JSON.stringify(audits)).not.toContain('sk-audit-never-logged')
  })
})
