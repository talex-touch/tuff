import { describe, expect, it } from 'vitest'
import quotasGetHandler from '../server/api/v1/quotas/index.get'
import { createAppToken } from '../server/utils/auth'
import { upsertDevice } from '../server/utils/authStore'
import { activateCode, createActivationCode, type SubscriptionPlan } from '../server/utils/subscriptionStore'
import {
  getOrInitQuota,
  PLAN_SYNC_QUOTA_LIMITS,
  resolveSyncQuotaLimits,
  validateQuota,
} from '../server/utils/syncStoreV1'
import { createSqliteD1Database, createTestEvent, seedTestUser } from './helpers/test-runtime'

const ORDERED_PLANS: readonly SubscriptionPlan[] = ['FREE', 'PLUS', 'PRO', 'TEAM', 'ENTERPRISE']

describe('L119: Tiered Cloud Sync quota matrix across all 5 SubscriptionPlan tiers', () => {
  it('maps all 5 plans with strictly monotonically increasing storage, object, item, and device limits', () => {
    for (let i = 0; i < ORDERED_PLANS.length; i += 1) {
      const plan = ORDERED_PLANS[i]!
      const limits = resolveSyncQuotaLimits(plan)
      expect(limits).toEqual(PLAN_SYNC_QUOTA_LIMITS[plan])
      expect(limits.storage_limit_bytes).toBeGreaterThan(0)
      expect(limits.object_limit).toBeGreaterThan(0)
      expect(limits.item_limit).toBeGreaterThan(0)
      expect(limits.item_limit).toBeLessThanOrEqual(limits.storage_limit_bytes)
      expect(limits.device_limit).toBeGreaterThan(0)

      if (i > 0) {
        const prev = resolveSyncQuotaLimits(ORDERED_PLANS[i - 1]!)
        expect(limits.storage_limit_bytes).toBeGreaterThan(prev.storage_limit_bytes)
        expect(limits.object_limit).toBeGreaterThan(prev.object_limit)
        expect(limits.item_limit).toBeGreaterThan(prev.item_limit)
        expect(limits.device_limit).toBeGreaterThan(prev.device_limit)
      }
    }

    // Confirm no hardcoded device_limit=3 or object_limit=50000 across paid plans
    expect(resolveSyncQuotaLimits('FREE').device_limit).toBe(3)
    expect(resolveSyncQuotaLimits('PLUS').device_limit).toBeGreaterThan(3)
    expect(resolveSyncQuotaLimits('PRO').device_limit).toBeGreaterThan(resolveSyncQuotaLimits('PLUS').device_limit)
    expect(resolveSyncQuotaLimits('TEAM').device_limit).toBeGreaterThan(resolveSyncQuotaLimits('PRO').device_limit)
    expect(resolveSyncQuotaLimits('ENTERPRISE').device_limit).toBeGreaterThan(resolveSyncQuotaLimits('TEAM').device_limit)
  })

  it('persists and dynamically upgrades sync_quotas_v1 limits via getOrInitQuota and /api/v1/quotas', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'tiered-sync@example.test' })
    const deviceId = 'dev-tier-1'
    const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId })

    // Initial FREE tier
    const freeQuota = await quotasGetHandler(createTestEvent({
      db,
      url: '/api/v1/quotas',
      headers: { authorization: `Bearer ${token}`, 'x-device-id': deviceId },
    }))
    expect(freeQuota.plan_tier).toBe('FREE')
    expect(freeQuota.limits).toEqual(PLAN_SYNC_QUOTA_LIMITS.FREE)

    // Upgrade through PLUS -> PRO -> TEAM -> ENTERPRISE and verify live persisted limits update each time
    for (const plan of ['PLUS', 'PRO', 'TEAM', 'ENTERPRISE'] as const) {
      const code = await createActivationCode(createTestEvent({ db }), {
        plan,
        durationDays: 30,
        maxUses: 1,
      })
      await activateCode(createTestEvent({ db }), code.code, user.id)

      const updated = await quotasGetHandler(createTestEvent({
        db,
        url: '/api/v1/quotas',
        headers: { authorization: `Bearer ${token}`, 'x-device-id': deviceId },
      }))
      expect(updated.plan_tier).toBe(plan)
      expect(updated.limits).toEqual(PLAN_SYNC_QUOTA_LIMITS[plan])
    }
  })

  it('enforces plan-specific device_limit and object_limit in validateQuota', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'devices-tier@example.test' })

    // Register 4 active devices on FREE plan (device_limit = 3)
    for (let i = 1; i <= 4; i += 1) {
      await upsertDevice(createTestEvent({ db }), user.id, `dev-${i}`, { deviceName: `Mac ${i}` })
    }

    const freeCheck = await validateQuota(createTestEvent({ db }), user.id, {
      storageDelta: 100,
      objectsDelta: 1,
    })
    expect(freeCheck.ok).toBe(false)
    expect(freeCheck.code).toBe('QUOTA_DEVICE_EXCEEDED')

    // Upgrading to PLUS (device_limit = 5) immediately unblocks 4 active devices
    const plusCode = await createActivationCode(createTestEvent({ db }), {
      plan: 'PLUS',
      durationDays: 30,
      maxUses: 1,
    })
    await activateCode(createTestEvent({ db }), plusCode.code, user.id)

    const plusQuota = await getOrInitQuota(createTestEvent({ db }), user.id)
    expect(plusQuota.plan_tier).toBe('PLUS')
    expect(plusQuota.limits.device_limit).toBe(PLAN_SYNC_QUOTA_LIMITS.PLUS.device_limit)
    expect(plusQuota.usage.used_devices).toBe(4)

    const plusCheck = await validateQuota(createTestEvent({ db }), user.id, {
      storageDelta: 100,
      objectsDelta: 1,
    })
    expect(plusCheck.ok).toBe(true)
    expect(plusCheck.code).toBeNull()
  })
})
