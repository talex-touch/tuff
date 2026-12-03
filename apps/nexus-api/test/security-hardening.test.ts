import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import adminUserProfilePatchHandler from '../server/api/admin/users/[id]/profile.patch'
import adminUserRolePatchHandler from '../server/api/admin/users/[id]/role.patch'
import adminUserStatusPatchHandler from '../server/api/admin/users/[id]/status.patch'
import adminUsersGetHandler from '../server/api/admin/users/index.get'
import adminBootstrapPromoteHandler from '../server/api/auth/admin-bootstrap/promote.post'
import bindEmailHandler from '../server/api/auth/bind-email.post'
import csrfHandler from '../server/api/auth/csrf.get'
import signinEmailHandler from '../server/api/auth/signin/email.post'
import verifyEmailHandler from '../server/api/auth/verify.post'
import pluginAssetGetHandler from '../server/api/plugins/assets/[key].get'
import telemetryIngestHandler from '../server/api/telemetry/ingest.post'
import audioSettleHandler from '../server/api/v1/ai/audio/settle.post'
import audioTokenHandler from '../server/api/v1/ai/audio/token.post'
import sceneRunHandler from '../server/api/v1/scenes/[id]/run.post'
import speechModelsHandler from '../server/api/v1/speech/models.get'
import { listAdminAudits } from '../server/utils/adminAuditStore'
import {
  runAdminProviderLiveTest,
  runAdminProviderModelDiscovery,
} from '../server/utils/adminAiProviderActions'
import { createAppToken } from '../server/utils/auth'
import { completeOAuthUserSignIn } from '../server/utils/authOAuth'
import { createUser, getUserByEmail, getUserById, setUserStatus } from '../server/utils/authStore'
import { consumeCredits, getCreditSummary } from '../server/utils/creditsStore'
import { assertHttpBaseUrl } from '../server/utils/llmProtocolAdapter'
import {
  clearPlatformGovernanceEventsMemoryForTest,
  listPlatformGovernanceEvents,
} from '../server/utils/platformGovernanceStore'
import { createPlugin } from '../server/utils/pluginsStore'
import { storeProviderCredential } from '../server/utils/providerCredentialStore'
import { createProviderRegistryEntry } from '../server/utils/providerRegistryStore'
import { clearRateLimitMemoryForTest } from '../server/utils/rateLimit'
import {
  createSignedReleaseDownloadPath,
  isUnsignedFallbackAllowed,
  verifyReleaseDownloadSignature,
} from '../server/utils/releaseDownloadSignature'
import { createSceneRegistryEntry } from '../server/utils/sceneRegistryStore'
import { invokeIntelligenceCapability } from '../server/utils/tuffIntelligenceLabService'
import {
  buildSessionCookieHeader,
  createMemoryKv,
  createMemoryR2,
  createSqliteD1Database,
  createTestEvent,
  seedTestUser,
} from './helpers/test-runtime'

afterEach(() => {
  vi.restoreAllMocks()
  clearRateLimitMemoryForTest()
  clearPlatformGovernanceEventsMemoryForTest()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function issueCsrfContext(db: ReturnType<typeof createSqliteD1Database>) {
  const csrfEvent = createTestEvent({ db, url: '/api/auth/csrf' })
  const { csrfToken } = await csrfHandler(csrfEvent)
  const raw = csrfEvent.node.res.getHeader('set-cookie')
  const first = Array.isArray(raw) ? raw[0] : String(raw || '')
  const cookiePair = first.split(';')[0] || ''
  return { csrfToken, cookiePair }
}

async function seedLlmProviderAndScene(
  db: ReturnType<typeof createSqliteD1Database>,
  kv: ReturnType<typeof createMemoryKv>,
  adminId: string,
  sceneId = 'nexus.intelligence.chat.completion',
) {
  const setupEvent = createTestEvent({ db, kv })
  const authRef = `secure://providers/test-openai-${sceneId}`
  const provider = await createProviderRegistryEntry(setupEvent, {
    name: 'test-openai',
    displayName: 'Test OpenAI',
    vendor: 'openai',
    endpoint: 'https://relay.example.com/v1',
    authType: 'api_key',
    authRef,
    status: 'enabled',
    capabilities: [{ capability: 'chat.completion' }],
    metadata: {
      adapterKey: 'openai-compatible',
      models: ['gpt-4o-mini'],
      defaultModel: 'gpt-4o-mini',
    },
  }, adminId)
  await storeProviderCredential(setupEvent, {
    authRef,
    authType: 'api_key',
    credentials: { apiKey: 'sk-provider-secret-never-exfil' },
  }, adminId)

  await createSceneRegistryEntry(setupEvent, {
    id: sceneId,
    displayName: 'Chat Scene',
    owner: 'nexus',
    status: 'enabled',
    strategyMode: 'priority',
    fallback: 'disabled',
    requiredCapabilities: ['chat.completion'],
    bindings: [
      {
        providerId: provider.id,
        capability: 'chat.completion',
        model: 'gpt-4o-mini',
        priority: 1,
        enabled: true,
      },
    ],
  }, adminId)

  return provider
}

async function seedAsrProviderAndScene(
  db: ReturnType<typeof createSqliteD1Database>,
  kv: ReturnType<typeof createMemoryKv>,
  adminId: string,
) {
  const setupEvent = createTestEvent({ db, kv })
  const authRef = 'secure://providers/dashscope-asr'
  const provider = await createProviderRegistryEntry(setupEvent, {
    name: 'dashscope-asr',
    displayName: 'DashScope ASR',
    vendor: 'dashscope',
    endpoint: 'https://dashscope.aliyuncs.com',
    authType: 'api_key',
    authRef,
    status: 'enabled',
    capabilities: [{ capability: 'audio.transcribe' }],
    metadata: {
      adapterKey: 'dashscope-qwen-audio-asr',
      models: ['qwen-audio-3.0-asr-flash'],
      defaultModel: 'qwen-audio-3.0-asr-flash',
    },
  }, adminId)
  await storeProviderCredential(setupEvent, {
    authRef,
    authType: 'api_key',
    credentials: { apiKey: 'sk-dashscope-secret' },
  }, adminId)

  await createSceneRegistryEntry(setupEvent, {
    id: 'nexus.intelligence.audio.transcribe',
    displayName: 'Audio Transcribe',
    owner: 'nexus',
    status: 'enabled',
    strategyMode: 'priority',
    fallback: 'disabled',
    requiredCapabilities: ['audio.transcribe'],
    bindings: [
      {
        providerId: provider.id,
        capability: 'audio.transcribe',
        model: 'qwen-audio-3.0-asr-flash',
        priority: 1,
        enabled: true,
      },
    ],
  }, adminId)

  return provider
}

describe('Critical #1: AI & Realtime Audio billing, concurrency, and rate limiting', () => {
  it('enforces verified email, credit holds, concurrency cap, and real settlement on realtime ASR', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'asr-admin@example.com', role: 'admin' })
    await seedAsrProviderAndScene(db, kv, admin.id)

    // 1. Unverified email user is rejected with 403
    const unverified = await createUser(createTestEvent({ db }), {
      email: 'unverified-asr@example.com',
      emailState: 'unverified',
    })
    const unverifiedToken = await createAppToken(createTestEvent({ db }), unverified.id, { grantType: 'short' })
    await expect(audioTokenHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/token',
      headers: { authorization: `Bearer ${unverifiedToken}` },
    }))).rejects.toMatchObject({ statusCode: 403 })

    // 2. Verified user with real credits gets hold + session, capped at 2 concurrent sessions
    const user = await seedTestUser(db, { email: 'verified-asr@example.com', role: 'user' })
    const appToken = await createAppToken(createTestEvent({ db }), user.id, { grantType: 'short' })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ token: 'ek-dashscope-ephemeral', expires_at: Math.floor(Date.now() / 1000) + 60 }),
    )

    const t1 = await audioTokenHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/token',
      headers: { authorization: `Bearer ${appToken}` },
    }))
    expect(t1.reservedCredits).toBeGreaterThan(0)
    expect(t1.sessionId).toBeTruthy()

    const t2 = await audioTokenHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/token',
      headers: { authorization: `Bearer ${appToken}` },
    }))
    expect(t2.reservedCredits).toBeGreaterThan(0)

    // 3rd concurrent session rejected with 429 ASR_CONCURRENT_LIMIT_EXCEEDED
    await expect(audioTokenHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/token',
      headers: { authorization: `Bearer ${appToken}` },
    }))).rejects.toMatchObject({ statusCode: 429, statusMessage: 'ASR_CONCURRENT_LIMIT_EXCEEDED' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 3. Unknown session on settle returns 404 (stub eliminated)
    await expect(audioSettleHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/settle',
      headers: { authorization: `Bearer ${appToken}` },
      body: { sessionId: 'non-existent-session', durationMs: 5000 },
    }))).rejects.toMatchObject({ statusCode: 404 })

    // 4. Settling real session charges non-zero credits and charges overage when exceeding reservation
    const settled = await audioSettleHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/settle',
      headers: { authorization: `Bearer ${appToken}` },
      body: { sessionId: t1.sessionId, durationMs: 200_000, transcriptUnits: 1200 },
    }))
    expect(settled.settled).toBe(true)
    expect(settled.creditsCharged).toBeGreaterThanOrEqual(1200)
    expect(settled.ledgerId).toBeTruthy()
  })

  it('rejects realtime ASR token with 402 INSUFFICIENT_CREDITS before calling upstream when credits are exhausted', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'asr-admin2@example.com', role: 'admin' })
    await seedAsrProviderAndScene(db, kv, admin.id)

    const user = await seedTestUser(db, { email: 'broke-asr@example.com', role: 'user' })
    const setupEvent = createTestEvent({ db, kv })
    const summary = await getCreditSummary(setupEvent, user.id)
    const remainingUserCredits = Number(summary.user?.quota ?? 0) - Number(summary.user?.used ?? 0)
    await consumeCredits(setupEvent, user.id, remainingUserCredits, 'drain-for-test')

    const appToken = await createAppToken(setupEvent, user.id, { grantType: 'short' })
    const fetchMock = vi.spyOn(globalThis, 'fetch')

    await expect(audioTokenHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/ai/audio/token',
      headers: { authorization: `Bearer ${appToken}` },
    }))).rejects.toMatchObject({ statusCode: 402, statusMessage: 'INSUFFICIENT_CREDITS' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('enforces credit reservation/settlement on invokeIntelligenceCapability and scene runs', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'ai-admin@example.com', role: 'admin' })
    await seedLlmProviderAndScene(db, kv, admin.id)

    const user = await seedTestUser(db, { email: 'ai-user@example.com', role: 'user' })
    const setupEvent = createTestEvent({ db, kv })
    const beforeSummary = await getCreditSummary(setupEvent, user.id)
    const beforeRemaining = Number(beforeSummary.user?.quota ?? 0) - Number(beforeSummary.user?.used ?? 0)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      id: 'chatcmpl_1',
      model: 'gpt-4o-mini',
      choices: [{ message: { role: 'assistant', content: 'hello' } }],
      usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 },
    }))

    // Invoke reserves and settles to exact 25 credits (releasing excess hold)
    const invokeRes = await invokeIntelligenceCapability(createTestEvent({ db, kv }), user.id, {
      capabilityId: 'text.chat',
      payload: { messages: [{ role: 'user', content: 'hi' }] },
    })
    expect(invokeRes.metadata.billing?.chargedCredits).toBe(25)
    expect(invokeRes.metadata.billing?.reservedCredits).toBeGreaterThan(25)

    const afterInvokeSummary = await getCreditSummary(createTestEvent({ db, kv }), user.id)
    const afterRemaining = Number(afterInvokeSummary.user?.quota ?? 0) - Number(afterInvokeSummary.user?.used ?? 0)
    expect(beforeRemaining - afterRemaining).toBe(25)

    // Scene run sanitizes internal fields for non-admin and settles credits
    const userCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email, role: 'user' })
    const sceneRes = await sceneRunHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/scenes/nexus.intelligence.chat.completion/run',
      params: { id: 'nexus.intelligence.chat.completion' },
      headers: { cookie: userCookie },
      body: { input: { prompt: 'hello scene' } },
    }))
    expect(sceneRes.run.status).toBe('completed')
    expect(sceneRes.run.candidates).toEqual([])
    expect(sceneRes.run.trace).toEqual([])
    expect(sceneRes.run.selected[0]?.endpoint).toBeNull()
    expect(sceneRes.run.billing?.chargedCredits).toBe(25)

    // Drain remaining credits -> both invoke and scene run reject with 402 BEFORE calling fetch
    const postSceneSummary = await getCreditSummary(createTestEvent({ db, kv }), user.id)
    const remaining = Number(postSceneSummary.user?.quota ?? 0) - Number(postSceneSummary.user?.used ?? 0)
    await consumeCredits(createTestEvent({ db, kv }), user.id, remaining, 'drain-remaining')
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockClear()

    await expect(invokeIntelligenceCapability(createTestEvent({ db, kv }), user.id, {
      capabilityId: 'text.chat',
      payload: { messages: [{ role: 'user', content: 'should fail' }] },
    })).rejects.toMatchObject({ statusCode: 402 })

    await expect(sceneRunHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/v1/scenes/nexus.intelligence.chat.completion/run',
      params: { id: 'nexus.intelligence.chat.completion' },
      headers: { cookie: userCookie },
      body: { input: { prompt: 'should fail' } },
    }))).rejects.toMatchObject({ statusCode: 402 })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('Critical #2: Quarantined & ineligible .tpex download blocking + governance audit', () => {
  it('blocks quarantined and unapproved RELEASE packages for public users and disabled admins, allows active admins', async () => {
    const db = createSqliteD1Database()
    const r2 = createMemoryR2()
    const author = await seedTestUser(db, { email: 'plugin-author@example.com', role: 'user' })
    const activeAdmin = await seedTestUser(db, { email: 'active-admin@example.com', role: 'admin' })
    const disabledAdmin = await seedTestUser(db, { email: 'disabled-admin@example.com', role: 'admin' })
    await setUserStatus(createTestEvent({ db }), disabledAdmin.id, 'disabled')

    const setupEvent = createTestEvent({ db, r2 })

    const plugin = await createPlugin(setupEvent, {
      userId: author.id,
      ownerOrgId: null,
      slug: 'quarantined-demo',
      name: 'Quarantined Demo',
      summary: 'Test plugin',
      readmeMarkdown: '# Quarantined Demo',
      category: 'utilities',
      artifactType: 'plugin',
      isOfficial: false,
      badges: [],
      status: 'approved',
    })

    const now = new Date().toISOString()
    await r2.put('pkg/quarantined.tpex', Buffer.from('quarantined-bytes'))
    await r2.put('pkg/pending.tpex', Buffer.from('pending-bytes'))

    // Seed one quarantined version and one pending RELEASE version directly in D1
    db.sqlite.prepare(`
      INSERT INTO dashboard_plugin_versions (
        id, plugin_id, created_by, channel, version, signature, package_key, package_url, package_size,
        icon_key, icon_url, status, artifact_state, admission_status, created_at, updated_at
      ) VALUES
        ('ver-quarantined', ?, ?, 'RELEASE', '1.0.0', 'sha', 'pkg/quarantined.tpex', '/api/plugins/assets/pkg/quarantined.tpex', 17, '', '', 'approved', 'quarantined', 'blocked', ?, ?),
        ('ver-pending', ?, ?, 'RELEASE', '1.0.1', 'sha2', 'pkg/pending.tpex', '/api/plugins/assets/pkg/pending.tpex', 13, '', '', 'pending', 'available', 'pending', ?, ?)
    `).run(plugin.id, author.id, now, now, plugin.id, author.id, now, now)

    // Unauthenticated caller cannot download quarantined package -> 403
    await expect(pluginAssetGetHandler(createTestEvent({
      db,
      r2,
      url: '/api/plugins/assets/pkg/quarantined.tpex',
      params: { key: 'pkg/quarantined.tpex' },
    }))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'Plugin artifact is quarantined.' })

    // Unauthenticated caller cannot download pending RELEASE package -> 403
    await expect(pluginAssetGetHandler(createTestEvent({
      db,
      r2,
      url: '/api/plugins/assets/pkg/pending.tpex',
      params: { key: 'pkg/pending.tpex' },
    }))).rejects.toMatchObject({ statusCode: 403 })

    // Disabled admin CANNOT bypass quarantine -> 403
    const disabledAdminCookie = await buildSessionCookieHeader({
      userId: disabledAdmin.id,
      email: disabledAdmin.email,
      role: 'admin',
    })
    await expect(pluginAssetGetHandler(createTestEvent({
      db,
      r2,
      url: '/api/plugins/assets/pkg/quarantined.tpex',
      params: { key: 'pkg/quarantined.tpex' },
      headers: { cookie: disabledAdminCookie },
    }))).rejects.toMatchObject({ statusCode: 403 })

    // Active admin CAN inspect quarantined package
    const activeAdminCookie = await buildSessionCookieHeader({
      userId: activeAdmin.id,
      email: activeAdmin.email,
      role: 'admin',
    })
    const adminDownloadEvent = createTestEvent({
      db,
      r2,
      url: '/api/plugins/assets/pkg/quarantined.tpex',
      params: { key: 'pkg/quarantined.tpex' },
      headers: { cookie: activeAdminCookie },
    })
    await expect(pluginAssetGetHandler(adminDownloadEvent)).resolves.toBeUndefined()
    expect(adminDownloadEvent.node.res.getHeader('content-disposition')).toContain('1.0.0.tpex')

    // Platform governance events table works for plugin-security-scan audit writes
    const { recordPlatformGovernanceEvent } = await import('../server/utils/platformGovernanceStore')
    await recordPlatformGovernanceEvent(setupEvent, {
      scope: 'plugin-security-scan',
      action: 'scan.started',
      actorId: author.id,
      resourceType: 'plugin-package',
      resourceId: 'ver-quarantined',
    })
    const events = await listPlatformGovernanceEvents(setupEvent, { scope: 'plugin-security-scan' })
    expect(events).toHaveLength(1)
    expect(events[0]?.action).toBe('scan.started')
  })
})

describe('High #1: Write-only AI API key exfiltration prevention & SSRF protection', () => {
  it('blocks private IPs, loopback, link-local, metadata hosts, and embedded credentials in assertHttpBaseUrl', () => {
    const blocked = [
      'http://127.0.0.1:8080/v1',
      'http://localhost:11434/v1',
      'http://sub.localhost/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/v1',
      'http://172.16.0.1/v1',
      'http://192.168.1.1/v1',
      'http://100.64.0.1/v1',
      'http://[::1]:8080/v1',
      'http://[::ffff:169.254.169.254]/v1',
      'http://[fc00::1]/v1',
      'http://[fe80::1]/v1',
      'https://metadata.google.internal/computeMetadata/v1',
      'https://printer.local/v1',
      'https://user:pass@api.openai.com/v1',
    ]
    for (const url of blocked) {
      expect(() => assertHttpBaseUrl(url), `expected SSRF block for ${url}`).toThrow()
    }
    expect(assertHttpBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1')
  })

  it('refuses to reuse stored provider API key when endpoint origin differs', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'key-admin@example.com', role: 'admin' })
    const provider = await seedLlmProviderAndScene(db, kv, admin.id)

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockClear().mockResolvedValue(jsonResponse({ data: [] }))

    // Different origin without explicit apiKey -> 400 and ZERO outbound fetch!
    await expect(runAdminProviderModelDiscovery(createTestEvent({ db, kv }), {
      providerId: provider.id,
      endpoint: 'https://attacker.example.com/v1',
    })).rejects.toMatchObject({ statusCode: 400 })

    await expect(runAdminProviderLiveTest(createTestEvent({ db, kv }), {
      providerId: provider.id,
      baseUrl: 'https://attacker.example.com/v1',
      model: 'gpt-4o-mini',
    })).rejects.toMatchObject({ statusCode: 400 })

    expect(fetchSpy).not.toHaveBeenCalled()

    // Same origin with different path -> allowed with stored key
    fetchSpy.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'gpt-4o-mini' }] }))
    const sameOriginRes = await runAdminProviderModelDiscovery(createTestEvent({ db, kv }), {
      providerId: provider.id,
      endpoint: 'https://relay.example.com/v2',
    })
    expect(sameOriginRes.models).toEqual(['gpt-4o-mini'])

    // Different origin WITH explicit apiKey -> uses caller key, never stored key
    fetchSpy.mockImplementationOnce(async (_input, init) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('authorization')).toBe('Bearer sk-explicit-caller-key')
      return jsonResponse({ data: [{ id: 'custom-model' }] })
    })
    const explicitKeyRes = await runAdminProviderModelDiscovery(createTestEvent({ db, kv }), {
      providerId: provider.id,
      endpoint: 'https://other-trusted.example.com/v1',
      apiKey: 'sk-explicit-caller-key',
    })
    expect(explicitKeyRes.models).toEqual(['custom-model'])
  })
})

describe('High #2: Auth & abuse hardening (pending email, OAuth trust, CSRF, enumeration, telemetry IP)', () => {
  it('uses pending_email until verified, resolves runtime origin, and blocks email replay', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const user = await createUser(createTestEvent({ db }), {
      email: 'missing+123@tuff.local',
      emailState: 'missing',
    })
    const sessionCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email })
    const csrf = await issueCsrfContext(db)

    let sentVerifyUrl = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as { html?: string }
      const match = /href="([^"]+)"/.exec(parsed.html || '')
      sentVerifyUrl = match?.[1] || ''
      return jsonResponse({ id: 'email_1' })
    })

    const bindRes = await bindEmailHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/auth/bind-email',
      env: { AUTH_ORIGIN: 'https://runtime.tuff.example', RESEND_API_KEY: 're_test_key', AUTH_EMAIL_FROM: 'tuff@example.com' },
      headers: {
        cookie: `${sessionCookie}; ${csrf.cookiePair}`,
        origin: 'https://runtime.tuff.example',
        'x-csrf-token': csrf.csrfToken,
        'cf-connecting-ip': '203.0.113.10',
      },
      body: { email: 'alice@example.com' },
    }))
    expect(bindRes.success).toBe(true)
    expect(sentVerifyUrl).toContain('https://runtime.tuff.example/verify?')

    // auth_users.email must remain unchanged until verified; pending_email holds candidate
    const beforeVerify = await getUserById(createTestEvent({ db }), user.id)
    expect(beforeVerify?.email).toBe('missing+123@tuff.local')
    expect(beforeVerify?.pendingEmail).toBe('alice@example.com')

    const parsedUrl = new URL(sentVerifyUrl)
    const token = parsedUrl.searchParams.get('token')!
    const verifyRes = await verifyEmailHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/auth/verify',
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      body: { email: 'alice@example.com', token },
    }))
    expect(verifyRes.success).toBe(true)

    const afterVerify = await getUserById(createTestEvent({ db }), user.id)
    expect(afterVerify?.email).toBe('alice@example.com')
    expect(afterVerify?.pendingEmail).toBeNull()
    expect(afterVerify?.emailState).toBe('verified')

    // Replaying the same verification token must fail
    await expect(verifyEmailHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/auth/verify',
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      body: { email: 'alice@example.com', token },
    }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('gates new OAuth user emailState on oauthEmailProvesMailboxControl', async () => {
    const db = createSqliteD1Database()

    // LinuxDO without email_verified: true does not prove mailbox control -> emailState must be 'unverified'
    const linuxdoUser = await completeOAuthUserSignIn(createTestEvent({ db }), {
      provider: 'linuxdo',
      providerAccountId: 'ld-1',
      email: 'ld-user@example.com',
      name: 'LD User',
      profile: { email_verified: false },
    })
    expect(linuxdoUser?.emailState).toBe('unverified')
    expect(linuxdoUser?.emailVerified).toBeNull()

    // OAuth provider with no profile verification claim -> emailState must be 'unverified'
    const linuxdoUnclaimed = await completeOAuthUserSignIn(createTestEvent({ db }), {
      provider: 'linuxdo',
      providerAccountId: 'ld-2',
      email: 'ld-unclaimed@example.com',
      name: 'LD Unclaimed',
      profile: {},
    })
    expect(linuxdoUnclaimed?.emailState).toBe('unverified')
    expect(linuxdoUnclaimed?.emailVerified).toBeNull()

    // GitHub proves mailbox control -> emailState is 'verified'
    const ghVerified = await completeOAuthUserSignIn(createTestEvent({ db }), {
      provider: 'github',
      providerAccountId: 'gh-1',
      email: 'gh-verified@example.com',
      name: 'GH User',
      profile: { verified: true },
    })
    expect(ghVerified?.emailState).toBe('verified')
    expect(ghVerified?.emailVerified).toBeTruthy()
  })

  it('returns uniform 200 on signin/email for disabled accounts without sending email', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const disabled = await seedTestUser(db, { email: 'disabled-user@example.com' })
    await setUserStatus(createTestEvent({ db }), disabled.id, 'disabled')
    const csrf = await issueCsrfContext(db)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockClear()

    const res = await signinEmailHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/auth/signin/email',
      headers: {
        cookie: csrf.cookiePair,
        origin: 'https://tuff.tagzxia.com',
        'x-csrf-token': csrf.csrfToken,
        'cf-connecting-ip': '203.0.113.11',
      },
      body: { email: 'disabled-user@example.com' },
    }))
    expect(res.ok).toBe(true)
    expect(res.url).toBe('https://tuff.tagzxia.com/verify-waiting')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await getUserByEmail(createTestEvent({ db }), 'disabled-user@example.com')).toBeTruthy()
  })

  it('enforces guardTelemetryIp on /api/telemetry/ingest', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const events = Array.from({ length: 1001 }, () => ({ eventType: 'visit', clientId: 'flood-client' }))

    await expect(telemetryIngestHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/telemetry/ingest',
      headers: { 'cf-connecting-ip': '198.51.100.77' },
      body: { events },
    }))).rejects.toMatchObject({ statusCode: 429 })

    // Subsequent call from the blocked IP returns 403 IP blocked
    await expect(telemetryIngestHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/telemetry/ingest',
      headers: { 'cf-connecting-ip': '198.51.100.77' },
      body: { eventType: 'visit', clientId: 'flood-client' },
    }))).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('High #3: CF Worker runtime secrets, adminAuditStore, and safe error responses', () => {
  it('reads runtime secrets from CF bindings for admin bootstrap & release download signatures and writes admin audits', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const firstUser = await seedTestUser(db, { email: 'first@example.com', role: 'user' })
    const firstCookie = await buildSessionCookieHeader({ userId: firstUser.id, email: firstUser.email, role: 'user' })
    const csrf = await issueCsrfContext(db)

    // Bootstrap reads ADMINSECRET from CF bindings and writes admin_audits row
    const promoteRes = await adminBootstrapPromoteHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/auth/admin-bootstrap/promote',
      env: { ADMINSECRET: 'runtime-cf-bootstrap-secret' },
      headers: {
        cookie: `${firstCookie}; ${csrf.cookiePair}`,
        origin: 'https://tuff.tagzxia.com',
        'x-csrf-token': csrf.csrfToken,
        'cf-connecting-ip': '203.0.113.20',
      },
      body: { secret: 'runtime-cf-bootstrap-secret' },
    }))
    expect(promoteRes.success).toBe(true)
    expect(promoteRes.user.role).toBe('admin')

    const secondUser = await seedTestUser(db, { email: 'second@example.com', role: 'user' })

    const adminCookie = await buildSessionCookieHeader({ userId: firstUser.id, email: firstUser.email, role: 'admin' })
    await adminUserRolePatchHandler(createTestEvent({
      db,
      method: 'PATCH',
      url: `/api/admin/users/${secondUser.id}/role`,
      params: { id: secondUser.id },
      headers: { cookie: adminCookie },
      body: { role: 'admin' },
    }))
    await adminUserStatusPatchHandler(createTestEvent({
      db,
      method: 'PATCH',
      url: `/api/admin/users/${secondUser.id}/status`,
      params: { id: secondUser.id },
      headers: { cookie: adminCookie },
      body: { status: 'disabled' },
    }))
    await adminUserProfilePatchHandler(createTestEvent({
      db,
      method: 'PATCH',
      url: `/api/admin/users/${secondUser.id}/profile`,
      params: { id: secondUser.id },
      headers: { cookie: adminCookie },
      body: { name: 'Updated Name' },
    }))

    const { audits } = await listAdminAudits(createTestEvent({ db }), { page: 1, limit: 20 })
    const actions = audits.map(a => a.action)
    expect(actions).toContain('user.role.bootstrap')
    expect(actions).toContain('user.role.update')
    expect(actions).toContain('user.status.update')
    expect(actions).toContain('user.profile.update')

    // releaseDownloadSignature reads RELEASE_DOWNLOAD_SIGNING_SECRET from CF bindings & defaults unsigned fallback to false in prod/CF runtime
    const cfReleaseEvent = createTestEvent({
      env: {
        RELEASE_DOWNLOAD_SIGNING_SECRET: 'cf-release-signing-secret',
        AUTH_SECRET: 'different-auth-secret',
      },
    })
    expect(isUnsignedFallbackAllowed(cfReleaseEvent)).toBe(false)
    const signedPath = createSignedReleaseDownloadPath(cfReleaseEvent, {
      tag: 'v2.4.15',
      platform: 'darwin',
      arch: 'arm64',
    })
    expect(signedPath).toBeTruthy()
    const parsedSigned = new URL(signedPath!, 'https://tuff.tagzxia.com')
    const verification = verifyReleaseDownloadSignature(cfReleaseEvent, {
      tag: 'v2.4.15',
      platform: 'darwin',
      arch: 'arm64',
      signature: {
        exp: Number(parsedSigned.searchParams.get('exp')),
        sig: parsedSigned.searchParams.get('sig')!,
      },
    })
    expect(verification.valid).toBe(true)
  })

  it('does not leak raw internal error messages in 500/502 responses', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'err-admin@example.com', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    const failingDb = {
      ...db,
      prepare(sql: string) {
        if (sql.includes('COUNT(*)')) {
          return {
            bind() {
              return {
                async first() {
                  throw new Error('SQLITE_SECRET_INTERNAL_TABLE_DETAIL')
                },
              }
            },
          }
        }
        return db.prepare(sql)
      },
    } as unknown as typeof db

    vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      await adminUsersGetHandler(createTestEvent({
        db: failingDb,
        url: '/api/admin/users',
        headers: { cookie: adminCookie },
      }))
      expect.unreachable('Expected 500 error')
    }
    catch (err: any) {
      expect(err.statusCode).toBe(500)
      expect(String(err.statusMessage)).not.toContain('SQLITE_SECRET_INTERNAL_TABLE_DETAIL')
    }

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('INTERNAL_UPSTREAM_SOCKET_SECRET_123'))
    try {
      await speechModelsHandler(createTestEvent({
        db,
        url: '/api/v1/speech/models',
        headers: { cookie: adminCookie },
      }))
      expect.unreachable('Expected 502 error')
    }
    catch (err: any) {
      expect(err.statusCode).toBe(502)
      expect(String(err.statusMessage)).not.toContain('INTERNAL_UPSTREAM_SOCKET_SECRET_123')
    }
  })
})
