import { describe, expect, it, vi } from 'vitest'
import type { ScannedAppInfo } from '../app-types'
import { AppIconHydrationService, type AppIconPointerRecord } from './app-icon-hydration-service'

function createScannedApp(overrides: Partial<ScannedAppInfo> = {}): ScannedAppInfo {
  return {
    name: 'Demo',
    displayName: 'Demo',
    fileName: 'Demo',
    path: '/Applications/Demo.app',
    icon: '',
    bundleId: 'com.example.demo',
    uniqueId: 'com.example.demo',
    stableId: 'com.example.demo',
    launchKind: 'path',
    launchTarget: '/Applications/Demo.app',
    lastModified: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides
  }
}

describe('AppIconHydrationService', () => {
  it('repairs drifted cached icon pointers, clears stale ones, and reloads the catalog', async () => {
    const repairIconPointers = vi.fn(async () => undefined)
    const scheduleCatalogReload = vi.fn()
    const service = new AppIconHydrationService({
      isMac: () => true,
      isWindows: () => false,
      hasDbUtils: () => true,
      isShuttingDown: () => false,
      persistence: {
        repairIconPointers,
        persistHydratedIcons: vi.fn(async () => new Set<string>())
      },
      recordMissingIconApps: vi.fn(async () => undefined),
      invalidateRecommendations: vi.fn(),
      scheduleCatalogReload,
      runExternalAppMutation: (op) => op(),
      waitForDelay: vi.fn(async () => undefined),
      resolveCachedIconPath: (appPath) =>
        appPath.includes('Alpha') ? '/cache/alpha.v2.png' : null,
      log: vi.fn()
    })

    const records: AppIconPointerRecord[] = [
      {
        id: 1,
        path: '/Applications/Alpha.app',
        extensions: { icon: '/cache/alpha.v1.png', bundleId: 'com.example.alpha' }
      },
      {
        id: 2,
        path: '/Applications/Beta.app',
        extensions: { icon: '/cache/stale-beta.png', bundleId: 'com.example.beta' }
      }
    ]

    await service.repairPersistedIconPointers(records)

    expect(repairIconPointers).toHaveBeenCalledWith({
      upserts: [{ fileId: 1, key: 'icon', value: '/cache/alpha.v2.png' }],
      staleIconFileIds: [2]
    })
    expect(records[0].extensions.icon).toBe('/cache/alpha.v2.png')
    expect(records[1].extensions.icon).toBeNull()
    expect(scheduleCatalogReload).toHaveBeenCalledWith('icon-pointers')
  })

  it('hydrates icons in background with retry persistence, deduplicates in-flight paths, and invalidates recommendations', async () => {
    let attempts = 0
    const persistHydratedIcons = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('SQLITE_BUSY')
      }
      return new Set(['/Applications/Demo.app'])
    })
    const waitForDelay = vi.fn(async () => undefined)
    const recordMissingIconApps = vi.fn(async () => undefined)
    const invalidateRecommendations = vi.fn()
    const pendingTasks: Promise<unknown>[] = []

    const service = new AppIconHydrationService({
      isMac: () => true,
      isWindows: () => false,
      hasDbUtils: () => true,
      isShuttingDown: () => false,
      persistence: {
        repairIconPointers: vi.fn(async () => undefined),
        persistHydratedIcons
      },
      recordMissingIconApps,
      invalidateRecommendations,
      scheduleCatalogReload: vi.fn(),
      runExternalAppMutation: (op) => {
        const promise = op()
        pendingTasks.push(promise)
        return promise
      },
      waitForDelay,
      ensureAppIcon: vi.fn(async () => '/cache/demo.png'),
      log: vi.fn()
    })

    const appInfo = createScannedApp()
    service.scheduleHydration([appInfo])
    // Second scheduling for the same path while in flight is skipped
    service.scheduleHydration([appInfo])

    await Promise.all(pendingTasks)
    // Allow microtasks after finally() to clear pending set
    await Promise.resolve()

    expect(appInfo.icon).toBe('/cache/demo.png')
    expect(persistHydratedIcons).toHaveBeenCalledTimes(2)
    expect(waitForDelay).toHaveBeenCalledWith(500)
    expect(recordMissingIconApps).toHaveBeenCalledWith([appInfo])
    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)
    expect(service.pending.size).toBe(0)
  })

  it('records missing icons directly without scheduling hydration on non-mac/non-windows platforms', async () => {
    const recordMissingIconApps = vi.fn(async () => undefined)
    const runExternalAppMutation = vi.fn(<T>(op: () => Promise<T>): Promise<T> => op())
    const service = new AppIconHydrationService({
      isMac: () => false,
      isWindows: () => false,
      hasDbUtils: () => true,
      isShuttingDown: () => false,
      persistence: {
        repairIconPointers: vi.fn(async () => undefined),
        persistHydratedIcons: vi.fn(async () => new Set<string>())
      },
      recordMissingIconApps,
      invalidateRecommendations: vi.fn(),
      scheduleCatalogReload: vi.fn(),
      runExternalAppMutation: <T>(op: () => Promise<T>): Promise<T> =>
        runExternalAppMutation(op) as Promise<T>,
      waitForDelay: vi.fn(async () => undefined),
      log: vi.fn()
    })

    const apps = [createScannedApp()]
    service.scheduleHydration(apps)
    await Promise.resolve()

    expect(runExternalAppMutation).not.toHaveBeenCalled()
    expect(recordMissingIconApps).toHaveBeenCalledWith(apps)
  })
})
