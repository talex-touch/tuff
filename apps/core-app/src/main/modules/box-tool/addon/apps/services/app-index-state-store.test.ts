import { describe, expect, it, vi } from 'vitest'
import type { DbUtils } from '../../../../../db/utils'
import {
  AppIndexStateStore,
  DELETION_GRACE_PERIOD_MS,
  MISSING_ICON_CONFIG_KEY,
  PENDING_DELETION_CONFIG_KEY
} from './app-index-state-store'

function createMockDbUtils(store: Map<string, string>): DbUtils {
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            // Tests inspect a single key at a time via a dedicated store map or override
            return []
          }
        })
      })
    })
  }
  return {
    getDb: () => db,
    __store: store
  } as unknown as DbUtils
}

function createQueryableDbUtils(getValue: () => string | null): DbUtils {
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const value = getValue()
            return value === null ? [] : [{ value }]
          }
        })
      })
    })
  }
  return {
    getDb: () => db
  } as unknown as DbUtils
}

describe('AppIndexStateStore', () => {
  it('retains volatile backfill timestamp even when persisted write fails', async () => {
    const setConfigValue = vi.fn(async () => false)
    const store = new AppIndexStateStore({
      getDbUtils: () => createMockDbUtils(new Map()),
      persistence: { setConfigValue },
      getFullSyncPersistRetry: () => 2,
      delay: vi.fn(async () => undefined),
      log: vi.fn()
    })

    await store.setLastBackfillTime(1_700_000_000_000)

    await expect(store.getLastBackfillTime()).resolves.toBe(1_700_000_000_000)
    expect(store.volatileLastBackfillTime).toBe(1_700_000_000_000)
  })

  it('retries full-sync timestamp persistence with linear backoff', async () => {
    let attempts = 0
    const setConfigValue = vi.fn(async () => {
      attempts += 1
      return attempts >= 2
    })
    const delay = vi.fn(async () => undefined)
    const store = new AppIndexStateStore({
      getDbUtils: () => createMockDbUtils(new Map()),
      persistence: { setConfigValue },
      getFullSyncPersistRetry: () => 3,
      delay,
      log: vi.fn()
    })

    await store.setLastFullSyncTime(1_800_000_000_000)

    expect(setConfigValue).toHaveBeenCalledTimes(2)
    expect(delay).toHaveBeenCalledWith(200)
    expect(store.volatileLastFullSyncTime).toBe(1_800_000_000_000)
  })

  it('tracks missing apps across grace period before confirming deletion and clears reappeared paths', async () => {
    let persistedLedger: string | null = null
    let currentTime = 10_000
    const existingPaths = new Set<string>()
    const setConfigValue = vi.fn(async (key: string, value: string) => {
      if (key === PENDING_DELETION_CONFIG_KEY) {
        persistedLedger = value
      }
      return true
    })

    const store = new AppIndexStateStore({
      getDbUtils: () => createQueryableDbUtils(() => persistedLedger),
      persistence: { setConfigValue },
      getFullSyncPersistRetry: () => 1,
      pathExists: (p) => existingPaths.has(p),
      now: () => currentTime,
      log: vi.fn()
    })

    const missing = [
      { id: 1, path: '/Applications/Gone.app', uniqueId: 'com.example.gone' },
      { id: 2, path: '/Applications/Flaky.app', uniqueId: 'com.example.flaky' }
    ]

    // First miss: both recorded as pending, none confirmed yet
    await expect(store.processAppsForDeletion(missing)).resolves.toEqual([])

    // Second miss before grace period expires: still pending
    currentTime += 60_000
    await expect(store.processAppsForDeletion(missing)).resolves.toEqual([])

    // Flaky app reappears; Gone app passes grace period -> only Gone is confirmed
    existingPaths.add('/Applications/Flaky.app')
    currentTime += DELETION_GRACE_PERIOD_MS
    await expect(store.processAppsForDeletion(missing)).resolves.toEqual([1])

    // Pending ledger should now be empty
    expect(JSON.parse(persistedLedger ?? '[]')).toEqual([])
  })

  it('loads and saves known missing-icon app IDs safely even on invalid JSON', async () => {
    let raw: string | null = 'not-json'
    const setConfigValue = vi.fn(async (key: string, value: string) => {
      if (key === MISSING_ICON_CONFIG_KEY) raw = value
      return true
    })
    const store = new AppIndexStateStore({
      getDbUtils: () => createQueryableDbUtils(() => raw),
      persistence: { setConfigValue },
      getFullSyncPersistRetry: () => 1,
      log: vi.fn()
    })

    await expect(store.getKnownMissingIconApps()).resolves.toEqual(new Set())

    await store.saveKnownMissingIconApps(new Set(['com.example.a', 'com.example.b']))
    await expect(store.getKnownMissingIconApps()).resolves.toEqual(
      new Set(['com.example.a', 'com.example.b'])
    )
  })
})
