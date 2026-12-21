import { describe, expect, it, vi } from 'vitest'
import type { CurrentUsage } from './intelligence-quota-manager'
import {
  classifyQuotaWatermark,
  evaluateQuotaGovernance,
  QuotaGovernanceAdvisor,
  type QuotaManagerReader
} from './quota-governance-advisor'

function makeUsage(overrides: Partial<CurrentUsage> = {}): CurrentUsage {
  return {
    requestsThisMinute: 0,
    requestsToday: 0,
    requestsThisMonth: 0,
    tokensThisMinute: 0,
    tokensToday: 0,
    tokensThisMonth: 0,
    costToday: 0,
    costThisMonth: 0,
    ...overrides
  }
}

describe('QuotaGovernanceAdvisor (L119)', () => {
  it('classifies ok / warn_80 / critical_95 / exceeded_100 watermarks deterministically', () => {
    expect(classifyQuotaWatermark(79, 100).watermark).toBe('ok')
    expect(classifyQuotaWatermark(80, 100).watermark).toBe('warn_80')
    expect(classifyQuotaWatermark(94, 100).watermark).toBe('warn_80')
    expect(classifyQuotaWatermark(95, 100).watermark).toBe('critical_95')
    expect(classifyQuotaWatermark(100, 100).watermark).toBe('exceeded_100')
    expect(classifyQuotaWatermark(90, 100, 15).watermark).toBe('exceeded_100')
  })

  it('returns ok with zero recommendations when local and cloud dimensions are well below 80%', () => {
    const result = evaluateQuotaGovernance({
      localGlobal: {
        limits: {
          requestsPerDay: 1000,
          requestsPerMonth: 20_000,
          tokensPerDay: 500_000,
          tokensPerMonth: 5_000_000,
          costUsdPerDay: 10,
          costUsdPerMonth: 100
        },
        usage: makeUsage({ requestsToday: 100, tokensToday: 25_000, costToday: 1 })
      },
      cloudSyncQuota: {
        plan_tier: 'PRO',
        limits: {
          storage_limit_bytes: 2 * 1024 * 1024 * 1024,
          object_limit: 250_000,
          item_limit: 10 * 1024 * 1024,
          device_limit: 10
        },
        usage: { used_storage_bytes: 100_000, used_objects: 50, used_devices: 2 }
      },
      cloudCredits: { planTier: 'PRO', quota: 240_000, used: 20_000 },
      deltas: { estimatedRequests: 1, estimatedTokens: 1000, estimatedCredits: 1000 }
    })

    expect(result.allowed).toBe(true)
    expect(result.overallWatermark).toBe('ok')
    expect(result.blockingErrorCode).toBeNull()
    expect(result.advisoryCode).toBeNull()
    expect(result.recommendations).toEqual([])
  })

  it('surfaces warn_80 and critical_95 advisory codes with actionable recovery guidance', () => {
    const warnResult = evaluateQuotaGovernance({
      localPlugin: {
        callerId: 'plugin-translator',
        config: {
          callerId: 'plugin-translator',
          callerType: 'plugin',
          requestsPerDay: 100,
          enabled: true
        },
        usage: makeUsage({ requestsToday: 82 })
      },
      cloudSyncQuota: {
        plan_tier: 'FREE',
        limits: {
          storage_limit_bytes: 1_000_000,
          object_limit: 50_000,
          item_limit: 1_000_000,
          device_limit: 3
        },
        usage: { used_storage_bytes: 960_000, used_objects: 100, used_devices: 3 }
      },
      deltas: { estimatedRequests: 1 }
    })

    expect(warnResult.allowed).toBe(false)
    expect(warnResult.overallWatermark).toBe('exceeded_100')
    expect(warnResult.blockingErrorCode).toBe('QUOTA_CLOUD_DEVICES_EXCEEDED')
    expect(warnResult.recommendations.map((r) => r.action)).toEqual(
      expect.arrayContaining(['revoke_stale_device', 'upgrade_plan', 'adjust_plugin_quota'])
    )

    const criticalOnly = evaluateQuotaGovernance({
      cloudCredits: { planTier: 'PLUS', quota: 100_000, used: 95_500 },
      deltas: { estimatedCredits: 500 }
    })
    expect(criticalOnly.allowed).toBe(true)
    expect(criticalOnly.overallWatermark).toBe('critical_95')
    expect(criticalOnly.advisoryCode).toBe('QUOTA_WATERMARK_CRITICAL')
    expect(criticalOnly.recommendations[0]).toMatchObject({
      action: 'upgrade_plan',
      currentPlan: 'PLUS',
      suggestedPlan: 'PRO'
    })
  })

  it('blocks disabled plugin quotas and exceeded local global quotas with stable error codes', () => {
    const disabledPlugin = evaluateQuotaGovernance({
      localPlugin: {
        callerId: 'plugin-noisy',
        config: {
          callerId: 'plugin-noisy',
          callerType: 'plugin',
          enabled: false
        },
        usage: makeUsage()
      }
    })
    expect(disabledPlugin.allowed).toBe(false)
    expect(disabledPlugin.blockingErrorCode).toBe('QUOTA_LOCAL_PLUGIN_DISABLED')
    expect(disabledPlugin.recommendations[0]).toMatchObject({
      action: 'adjust_plugin_quota',
      targetId: 'plugin-noisy'
    })

    const globalExceeded = evaluateQuotaGovernance({
      localGlobal: {
        limits: {
          requestsPerDay: 50,
          requestsPerMonth: null,
          tokensPerDay: null,
          tokensPerMonth: null,
          costUsdPerDay: null,
          costUsdPerMonth: null
        },
        usage: makeUsage({ requestsToday: 50 })
      },
      deltas: { estimatedRequests: 1 }
    })
    expect(globalExceeded.allowed).toBe(false)
    expect(globalExceeded.blockingErrorCode).toBe('QUOTA_LOCAL_GLOBAL_EXCEEDED')
  })

  it('integrates live IntelligenceQuotaManager reads with cached Nexus cloud snapshots', async () => {
    const mockManager: QuotaManagerReader = {
      getGlobalLimits: vi.fn().mockResolvedValue({
        requestsPerDay: 200,
        requestsPerMonth: null,
        tokensPerDay: 100_000,
        tokensPerMonth: null,
        costUsdPerDay: null,
        costUsdPerMonth: null
      }),
      getQuota: vi.fn().mockResolvedValue({
        callerId: 'plugin-ai-notes',
        callerType: 'plugin',
        requestsPerMinute: 10,
        enabled: true
      }),
      getCurrentUsage: vi
        .fn()
        .mockImplementation(async (callerId: string) =>
          callerId === '__global__'
            ? makeUsage({ requestsToday: 165, tokensToday: 40_000 })
            : makeUsage({ requestsThisMinute: 9 })
        )
    }

    const advisor = new QuotaGovernanceAdvisor(mockManager)
    advisor.updateCloudSnapshots({
      cloudSyncQuota: {
        plan_tier: 'FREE',
        limits: {
          storage_limit_bytes: 1_048_576,
          object_limit: 50_000,
          item_limit: 1_048_576,
          device_limit: 3
        },
        usage: { used_storage_bytes: 200_000, used_objects: 20, used_devices: 2 }
      },
      cloudCredits: { planTier: 'FREE', quota: 20_000, used: 19_500 }
    })

    const evaluation = await advisor.evaluatePreflight({
      callerId: 'plugin-ai-notes',
      deltas: { estimatedRequests: 2, estimatedCredits: 1000 }
    })

    expect(evaluation.allowed).toBe(false)
    expect(evaluation.overallWatermark).toBe('exceeded_100')
    expect(evaluation.blockingErrorCode).toBe('QUOTA_LOCAL_PLUGIN_EXCEEDED')
    expect(evaluation.recommendations.map((r) => r.action)).toEqual(
      expect.arrayContaining(['adjust_plugin_quota', 'upgrade_plan'])
    )
  })
})
