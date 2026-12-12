import { afterEach, describe, expect, it, vi } from 'vitest'
import exchangeRefreshTask from '../server/tasks/exchange/refresh'
import asrMaintenanceTask from '../server/tasks/maintenance/asr'
import privacyDeletionsTask from '../server/tasks/maintenance/privacy-deletions'
import retentionMaintenanceTask from '../server/tasks/maintenance/retention'
import { createMemoryKv, createSqliteD1Database } from './helpers/test-runtime'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Consolidated single-cron scheduled tasks', () => {
  it('isolates failures in exchange:refresh instead of rejecting the shared Cloudflare cron aggregate', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('upstream network down'))

    const res = await exchangeRefreshTask.run({
      name: 'exchange:refresh',
      payload: { force: true },
      context: {
        cloudflare: {
          env: {
            DB: db,
            TUFF_INTELLIGENCE_RUNTIME: kv,
            EXCHANGE_RATE_API_KEY: 'fx-test-key-123456',
          },
        },
      } as any,
    })

    expect((res.result as any).ok).toBe(false)
    expect((res.result as any).task).toBe('exchange:refresh')
    expect(errorSpy).toHaveBeenCalled()
  })

  it('isolates D1 failures in maintenance:asr and maintenance:retention without rejecting', async () => {
    const brokenDb = {
      prepare: () => {
        throw new Error('simulated D1 outage')
      },
      batch: async () => {
        throw new Error('simulated D1 outage')
      },
    }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const asrRes = await asrMaintenanceTask.run({
      name: 'maintenance:asr',
      payload: {},
      context: { cloudflare: { env: { DB: brokenDb } } } as any,
    })
    const retentionRes = await retentionMaintenanceTask.run({
      name: 'maintenance:retention',
      payload: {},
      context: { cloudflare: { env: { DB: brokenDb } } } as any,
    })

    expect((asrRes.result as any).ok).toBe(false)
    expect((asrRes.result as any).task).toBe('asr')
    expect((retentionRes.result as any).ok).toBe(false)
    expect((retentionRes.result as any).task).toBe('retention')
    expect(errorSpy).toHaveBeenCalledTimes(2)
  })

  it('self-gates maintenance:privacy-deletions to a 24-hour lease on repeated 5-minute ticks', async () => {
    const db = createSqliteD1Database()

    const first = await privacyDeletionsTask.run({
      name: 'maintenance:privacy-deletions',
      payload: {},
      context: { cloudflare: { env: { DB: db } } } as any,
    })
    expect((first.result as any).ok).toBe(true)
    expect((first.result as any).skipped).toBeUndefined()

    const second = await privacyDeletionsTask.run({
      name: 'maintenance:privacy-deletions',
      payload: {},
      context: { cloudflare: { env: { DB: db } } } as any,
    })
    expect((second.result as any).ok).toBe(true)
    expect((second.result as any).skipped).toBe('not-due')
    expect((second.result as any).nextRunAt).toBeTruthy()
  })
})
