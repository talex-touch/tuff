import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types'
import { describe, expect, it, vi } from 'vitest'
import { createProviderRegistryEntry } from '../server/utils/providerRegistryStore'
import {
  assertIntelligenceProviderQuota,
  extractProviderQuotaConfig,
  readProviderQuotaCounter,
  recordIntelligenceProviderRequest,
} from '../server/utils/providerQuota'
import { createSqliteD1 } from './helpers/d1-sqlite'
import { createSqliteD1Database, createTestEvent, seedTestUser } from './helpers/test-runtime'

async function seedQuotaProvider(
  db: D1Database,
  quota: { requestsPerMinute?: number, requestsPerDay?: number, tokensPerDay?: number },
  name = 'atomic-quota-provider',
) {
  const admin = await seedTestUser(db, { email: `${name}@example.test`, role: 'admin' })
  return await createProviderRegistryEntry(
    createTestEvent({ db }),
    {
      name,
      displayName: 'Atomic Quota Provider',
      vendor: 'openai',
      endpoint: 'https://api.openai.com/v1',
      authType: 'api_key',
      authRef: `secure://providers/${name}`,
      status: 'enabled',
      capabilities: [{ capability: 'chat.completion' }],
      metadata: {
        adapterKey: 'openai-compatible',
        models: ['gpt-4o-mini'],
        defaultModel: 'gpt-4o-mini',
        quota,
      },
    },
    admin.id,
  )
}

describe('L119: Atomic providerQuota enforcement (D1 conditional UPSERT & Durable Object)', () => {
  it('enforces exact RPM limit under 50-concurrency burst with zero race over-admission', async () => {
    // SqliteD1Database yields a microtask before every statement, reproducing real D1 interleaving.
    const d1 = createSqliteD1()
    const db = d1 as unknown as D1Database
    const limit = 10
    const provider = await seedQuotaProvider(db, { requestsPerMinute: limit }, 'burst-rpm')
    const fixedNow = Date.parse('2026-12-21T12:00:00.000Z')

    const outcomes = await Promise.allSettled(
      Array.from({ length: 50 }, async () => {
        const event = createTestEvent({ db })
        await assertIntelligenceProviderQuota(event, provider.id, 'chat.completion', { nowMs: fixedNow })
        // Immediate record call on same request must NOT double-count RPM!
        await recordIntelligenceProviderRequest(event, provider.id, 'chat.completion', 0, { nowMs: fixedNow })
        return 'allowed'
      }),
    )

    const admitted = outcomes.filter(o => o.status === 'fulfilled')
    const rejected = outcomes.filter(o => o.status === 'rejected')

    expect(admitted).toHaveLength(limit)
    expect(rejected).toHaveLength(50 - limit)
    for (const rejection of rejected) {
      expect(rejection.status === 'rejected' && (rejection.reason as { statusCode?: number }).statusCode).toBe(429)
      expect(rejection.status === 'rejected' && (rejection.reason as { code?: string }).code).toBe(
        'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED',
      )
    }

    const minute = Math.floor(fixedNow / 60_000)
    const counter = await readProviderQuotaCounter(
      createTestEvent({ db }),
      `ai-quota:rpm:${provider.id}:${minute}`,
      { nowMs: fixedNow },
    )
    expect(counter).toBe(limit)

    // Next minute window resets cleanly and admits again
    const nextMinute = fixedNow + 65_000
    await expect(
      assertIntelligenceProviderQuota(createTestEvent({ db }), provider.id, 'chat.completion', {
        nowMs: nextMinute,
      }),
    ).resolves.toBeUndefined()

    d1.close()
  })

  it('compensates RPM slot when RPD limit rejects, and enforces TPD token quota', async () => {
    const db = createSqliteD1Database()
    const provider = await seedQuotaProvider(
      db,
      { requestsPerMinute: 5, requestsPerDay: 2, tokensPerDay: 100 },
      'multi-dim',
    )
    const fixedNow = Date.parse('2026-12-21T13:00:00.000Z')

    // Admits 2 requests up to RPD=2
    for (let i = 0; i < 2; i += 1) {
      const event = createTestEvent({ db })
      await assertIntelligenceProviderQuota(event, provider.id, 'chat.completion', { nowMs: fixedNow })
      await recordIntelligenceProviderRequest(event, provider.id, 'chat.completion', 40, { nowMs: fixedNow })
    }

    // 3rd request hits RPD=2 and must roll back its RPM slot back to 2 (not leak to 3)
    await expect(
      assertIntelligenceProviderQuota(createTestEvent({ db }), provider.id, 'chat.completion', {
        nowMs: fixedNow,
      }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'INTELLIGENCE_PROVIDER_REQUEST_QUOTA_EXCEEDED',
    })

    const minute = Math.floor(fixedNow / 60_000)
    const rpmUsed = await readProviderQuotaCounter(
      createTestEvent({ db }),
      `ai-quota:rpm:${provider.id}:${minute}`,
      { nowMs: fixedNow },
    )
    expect(rpmUsed).toBe(2)

    // Token quota exceeded (40 + 40 = 80 used, +30 > 100)
    const tokProvider = await seedQuotaProvider(db, { tokensPerDay: 100 }, 'tok-only')
    await recordIntelligenceProviderRequest(createTestEvent({ db }), tokProvider.id, 'chat.completion', 80, {
      nowMs: fixedNow,
    })
    await expect(
      assertIntelligenceProviderQuota(createTestEvent({ db }), tokProvider.id, 'chat.completion', {
        nowMs: fixedNow,
        estimatedTokens: 30,
      }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'INTELLIGENCE_PROVIDER_TOKEN_QUOTA_EXCEEDED',
    })
  })

  it('uses Durable Object atomic counter adapter when AI_PROVIDER_QUOTA_DO binding is present', async () => {
    const db = createSqliteD1Database()
    const provider = await seedQuotaProvider(db, { requestsPerMinute: 3 }, 'do-provider')
    const fixedNow = Date.parse('2026-12-21T14:00:00.000Z')

    const doState = new Map<string, number>()
    const doFetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        bucketKey: string
        delta?: number
        limit?: number | null
      }
      if (url.endsWith('/consume')) {
        const current = doState.get(body.bucketKey) ?? 0
        const next = current + (body.delta ?? 1)
        if (body.limit != null && next > body.limit) {
          return new Response(JSON.stringify({ allowed: false, count: current }), {
            status: 429,
            headers: { 'content-type': 'application/json' },
          })
        }
        doState.set(body.bucketKey, next)
        return new Response(JSON.stringify({ allowed: true, count: next }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ count: doState.get(body.bucketKey) ?? 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const quotaDo = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: doFetchSpy }),
    } as unknown as DurableObjectNamespace

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        assertIntelligenceProviderQuota(
          createTestEvent({ db, env: { AI_PROVIDER_QUOTA_DO: quotaDo } }),
          provider.id,
          'chat.completion',
          { nowMs: fixedNow },
        )),
    )

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3)
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(5)
    expect(doFetchSpy).toHaveBeenCalledTimes(8)
  })

  it('fails closed deterministically with 503 when backing store fails, and honors explicit fail-open override', async () => {
    const db = createSqliteD1Database()
    const provider = await seedQuotaProvider(db, { requestsPerMinute: 5 }, 'fail-closed-provider')

    const brokenDo = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({
        fetch: vi.fn().mockRejectedValue(new Error('DO_UNAVAILABLE')),
      }),
    } as unknown as DurableObjectNamespace

    // Default behavior: fail-closed with deterministic 503 code
    await expect(
      assertIntelligenceProviderQuota(
        createTestEvent({ db, env: { AI_PROVIDER_QUOTA_DO: brokenDo } }),
        provider.id,
      ),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTELLIGENCE_PROVIDER_QUOTA_BACKEND_UNAVAILABLE',
    })

    // Explicit fail-open override via env binding allows degraded pass-through without memoryCounters lie
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      assertIntelligenceProviderQuota(
        createTestEvent({
          db,
          env: {
            AI_PROVIDER_QUOTA_DO: brokenDo,
            AI_PROVIDER_QUOTA_FAIL_CLOSED: 'false',
          },
        }),
        provider.id,
      ),
    ).resolves.toBeUndefined()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('extracts normalized quota config supporting both camelCase and shorthand keys', () => {
    expect(extractProviderQuotaConfig({ quota: { rpm: 12, rpd: 500, tpd: 100_000 } })).toEqual({
      requestsPerMinute: 12,
      requestsPerDay: 500,
      tokensPerDay: 100_000,
    })
    expect(extractProviderQuotaConfig({ quota: { requestsPerMinute: -1, requestsPerDay: 0 } })).toEqual({
      requestsPerMinute: null,
      requestsPerDay: null,
      tokensPerDay: null,
    })
  })
})
