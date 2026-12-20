import type { AppSetting } from '@talex-touch/utils'
import type { CatalogStatus } from '@talex-touch/utils/i18n'
import type {
  SearchRankingProfileSnapshot,
  SearchRankingProfileUpdateRequest
} from '@talex-touch/utils/transport/events/types/search-ranking'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createBuiltinAppPriorCatalogPack } from '@talex-touch/utils/search'
import { SearchRankingEvents } from '@talex-touch/utils/transport/events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppPriorContextService } from '../addon/apps/services/app-prior-context-service'
import {
  assertHostOwnedSearchRanking,
  attachSearchRankingPriorRuntime,
  registerSearchRankingCatalogStateProvider,
  registerSearchRankingProfileIpcHandlers,
  type SearchRankingCatalogLiveState
} from './search-ranking-profile-ipc'

vi.mock('../../storage', () => ({
  isMainStorageReady: () => false,
  getMainConfig: () => undefined,
  saveMainConfig: () => undefined
}))

function createTransportHarness() {
  const handlers = new Map<
    string,
    (payload: unknown, context: HandlerContext) => unknown | Promise<unknown>
  >()
  const transport = {
    on: vi.fn(
      (
        event: { toEventName: () => string },
        handler: (payload: unknown, context: HandlerContext) => unknown
      ) => {
        const name = event.toEventName()
        handlers.set(name, handler)
        return () => {
          handlers.delete(name)
        }
      }
    )
  } as unknown as ITuffTransportMain

  const invoke = async <TRes = unknown>(
    event: { toEventName: () => string },
    payload?: unknown,
    context: HandlerContext = {} as HandlerContext
  ): Promise<TRes> => {
    const handler = handlers.get(event.toEventName())
    if (!handler) {
      throw new Error(`No handler registered for ${event.toEventName()}`)
    }
    return (await handler(payload, context)) as TRes
  }

  return { transport, handlers, invoke }
}

describe('SearchRankingEvents.rankingProfile IPC and live propagation', () => {
  let storedSetting: AppSetting
  let priorContext: AppPriorContextService
  let catalogState: SearchRankingCatalogLiveState

  beforeEach(() => {
    storedSetting = {
      beginner: { init: true },
      search: {
        ranking: {
          priorEnabled: true,
          region: 'auto',
          personas: [],
          catalogAutoUpdate: true
        }
      }
    } as unknown as AppSetting

    priorContext = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'CN',
      getTimeZone: () => 'Asia/Shanghai',
      getLocale: () => 'zh-CN',
      getSystemLocale: () => 'zh-CN',
      getEnv: () => undefined,
      readAppSetting: () => storedSetting
    })

    // Seed matched developer & CN apps to verify live counts & persona inference.
    priorContext.updateInstalledAppsSnapshot([
      { name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
      { name: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92' },
      { name: 'iTerm', bundleId: 'com.googlecode.iterm2' },
      { name: 'WeChat', bundleId: 'com.tencent.xinWeChat' },
      { name: 'Custom Internal Utility', bundleId: 'com.example.unmatched.utility' }
    ])

    const builtinPack = createBuiltinAppPriorCatalogPack()
    catalogState = {
      status: {
        databaseAvailable: true,
        registrySource: 'sqlite',
        active: {
          type: 'app-prior-catalog',
          packId: builtinPack.packId,
          version: builtinPack.version,
          payloadSha256: 'a'.repeat(64),
          source: 'builtin',
          signatureStatus: 'builtin'
        },
        previous: null,
        lastCheckedAt: null,
        lastUpdatedAt: 1_766_100_000_000,
        rollbackReason: null,
        lastErrorCode: null
      },
      pack: builtinPack
    }
  })

  it('rejects plugin callers fail-closed on both get and update without mutating state', async () => {
    const harness = createTransportHarness()
    const saveAppSetting = vi.fn((next: AppSetting) => {
      storedSetting = next
    })
    const onRankingUpdated = vi.fn()
    const dispose = registerSearchRankingProfileIpcHandlers(harness.transport, {
      getAppSetting: () => storedSetting,
      saveAppSetting,
      priorContextService: priorContext,
      getCatalogState: () => catalogState,
      onRankingUpdated
    })

    const pluginCtx = {
      plugin: { name: 'untrusted-plugin', uniqueKey: 'pk-1', verified: false }
    } as unknown as HandlerContext
    const anonymousPluginCtx = {
      plugin: {}
    } as unknown as HandlerContext

    expect(() => assertHostOwnedSearchRanking(pluginCtx)).toThrowError(
      /cannot access host ranking profile controls/
    )
    try {
      assertHostOwnedSearchRanking(pluginCtx)
    } catch (error) {
      expect((error as { code?: string }).code).toBe('HOST_ONLY_CAPABILITY')
    }

    await expect(
      harness.invoke(SearchRankingEvents.rankingProfile.get, undefined, pluginCtx)
    ).rejects.toMatchObject({ code: 'HOST_ONLY_CAPABILITY' })

    await expect(
      harness.invoke(
        SearchRankingEvents.rankingProfile.update,
        { priorEnabled: false, region: 'US_GLOBAL' },
        pluginCtx
      )
    ).rejects.toMatchObject({ code: 'HOST_ONLY_CAPABILITY' })

    await expect(
      harness.invoke(SearchRankingEvents.rankingProfile.get, undefined, anonymousPluginCtx)
    ).rejects.toMatchObject({ code: 'HOST_ONLY_CAPABILITY' })

    expect(saveAppSetting).not.toHaveBeenCalled()
    expect(onRankingUpdated).not.toHaveBeenCalled()
    expect(priorContext.getPreferences().priorEnabled).toBe(true)
    expect(priorContext.getPreferences().region).toBe('auto')

    dispose()
    expect(harness.handlers.size).toBe(0)
  })

  it('returns live region/persona profile and builtin vs remote catalog summary on get', async () => {
    const harness = createTransportHarness()
    const dispose = registerSearchRankingProfileIpcHandlers(harness.transport, {
      getAppSetting: () => storedSetting,
      saveAppSetting: (next) => {
        storedSetting = next
      },
      priorContextService: priorContext,
      getCatalogState: () => catalogState
    })

    const builtinSnapshot = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.get
    )

    expect(builtinSnapshot.settings).toEqual({
      priorEnabled: true,
      region: 'auto',
      personas: [],
      catalogAutoUpdate: true
    })
    expect(builtinSnapshot.detectedRegion).toBe('CN')
    expect(builtinSnapshot.effectiveRegionMix.CN).toBeGreaterThan(0.5)
    expect(builtinSnapshot.detectedPersonas).toContain('developer')
    expect(builtinSnapshot.effectivePersonas.developer).toBeGreaterThan(0)
    expect(builtinSnapshot.catalog).toEqual({
      version: catalogState.pack.catalogVersion,
      revision: catalogState.pack.revision,
      source: 'builtin',
      lastCheckedAt: null,
      lastReviewedAt: catalogState.pack.lastReviewedAt,
      matchedAppCount: 4,
      totalAppCount: 5
    })

    // Simulate a verified remote hot-update activation in CatalogModule.
    const checkedAt = 1_766_200_000_000
    catalogState = {
      status: {
        ...(catalogState.status as CatalogStatus),
        active: {
          type: 'app-prior-catalog',
          packId: 'official.app-prior',
          version: '2027-01.3',
          payloadSha256: 'b'.repeat(64),
          source: 'remote',
          signatureStatus: 'verified'
        },
        lastCheckedAt: checkedAt
      },
      pack: {
        ...catalogState.pack,
        packId: 'official.app-prior',
        version: '2027-01.3',
        catalogVersion: 3,
        revision: '2027-01',
        lastReviewedAt: '2027-01-19'
      }
    }

    const remoteSnapshot = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.get
    )
    expect(remoteSnapshot.catalog).toEqual({
      version: 3,
      revision: '2027-01',
      source: 'remote',
      lastCheckedAt: checkedAt,
      lastReviewedAt: '2027-01-19',
      matchedAppCount: 4,
      totalAppCount: 5
    })

    dispose()
  })

  it('normalizes partial updates, persists appSetting.search.ranking, and propagates live to AppPriorContextService and RecommendationEngine', async () => {
    const harness = createTransportHarness()
    const saveAppSetting = vi.fn((next: AppSetting) => {
      storedSetting = next
    })
    const onRankingUpdated = vi.fn()
    const invalidateCache = vi.fn()

    // Mirror SearchEngineCore's Bridge 2 wiring: priorContextResolver + invalidateCache listener.
    let priorContextResolver:
      | (() => ReturnType<AppPriorContextService['getContext']>)
      | null = () => priorContext.getContext()
    const unsubscribePrior = priorContext.subscribe(() => {
      invalidateCache()
    })

    const dispose = registerSearchRankingProfileIpcHandlers(harness.transport, {
      getAppSetting: () => storedSetting,
      saveAppSetting,
      priorContextService: priorContext,
      getCatalogState: () => catalogState,
      onRankingUpdated
    })

    // 1. Update explicit region and >2 personas (should normalize & cap to 2 unique valid roles).
    const patch1: SearchRankingProfileUpdateRequest = {
      region: 'US_GLOBAL',
      personas: [
        'designer',
        'developer',
        'creator',
        'designer'
      ] as unknown as AppSetting['search'] extends {
        ranking?: { personas: infer P }
      }
        ? P
        : never
    }
    const updated1 = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.update,
      patch1
    )

    expect(updated1.settings).toEqual({
      priorEnabled: true,
      region: 'US_GLOBAL',
      personas: ['designer', 'developer'],
      catalogAutoUpdate: true
    })
    expect(updated1.effectiveRegionMix).toEqual({ US_GLOBAL: 1 })
    expect(updated1.effectivePersonas.designer).toBeGreaterThan(0.3)
    expect(updated1.effectivePersonas.developer).toBeGreaterThan(0.3)
    expect(saveAppSetting).toHaveBeenCalledTimes(1)
    expect((storedSetting as unknown as { beginner: { init: boolean } }).beginner).toEqual({
      init: true
    })
    expect(storedSetting.search?.ranking).toEqual(updated1.settings)
    expect(onRankingUpdated).toHaveBeenCalledWith(updated1.settings)
    expect(invalidateCache).toHaveBeenCalledTimes(1)
    expect(priorContextResolver?.()).toMatchObject({
      priorEnabled: true,
      regions: { US_GLOBAL: 1 }
    })

    // 2. Toggle catalogAutoUpdate only: preserves region & personas, persists setting, does not spuriously invalidate recommendations.
    const updated2 = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.update,
      { catalogAutoUpdate: false }
    )
    expect(updated2.settings).toEqual({
      priorEnabled: true,
      region: 'US_GLOBAL',
      personas: ['designer', 'developer'],
      catalogAutoUpdate: false
    })
    expect(storedSetting.search?.ranking?.catalogAutoUpdate).toBe(false)
    expect(invalidateCache).toHaveBeenCalledTimes(1)

    // 3. Toggle priorEnabled off: invalidates RecommendationEngine cache & propagates priorEnabled: false.
    const updated3 = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.update,
      { priorEnabled: false }
    )
    expect(updated3.settings.priorEnabled).toBe(false)
    expect(invalidateCache).toHaveBeenCalledTimes(2)
    expect(priorContextResolver?.().priorEnabled).toBe(false)

    unsubscribePrior()
    priorContextResolver = null
    dispose()
  })

  it('wires SearchEngineCore through attachSearchRankingPriorRuntime and cleans up on destroy', () => {
    const searchCoreSource = readFileSync(
      fileURLToPath(new URL('./search-core.ts', import.meta.url)),
      'utf8'
    )

    expect(searchCoreSource).toContain('rankingPriorRuntime.attach(')
    expect(searchCoreSource).toContain('this.rankingPriorRuntime.dispose()')

    const { transport } = createTransportHarness()
    let attachedResolver: (() => unknown) | null = null
    const invalidateCache = vi.fn()
    const clearSearchCache = vi.fn()

    const dispose = attachSearchRankingPriorRuntime({
      transport,
      priorContextService: priorContext,
      recommendationEngine: {
        setPriorContextResolver: (resolver) => {
          attachedResolver = resolver
        },
        invalidateCache
      },
      clearSearchCache,
      ipcOverrides: {
        getAppSetting: () => storedSetting,
        saveAppSetting: (next) => {
          storedSetting = next
        },
        getCatalogState: () => catalogState
      }
    })

    expect(attachedResolver).not.toBeNull()
    priorContext.setPreferences({ region: 'JP' })
    expect(clearSearchCache).toHaveBeenCalledTimes(1)
    expect(invalidateCache).toHaveBeenCalledTimes(1)

    dispose()
    expect(attachedResolver).toBeNull()
    priorContext.setPreferences({ region: 'EU' })
    expect(clearSearchCache).toHaveBeenCalledTimes(1)
    expect(invalidateCache).toHaveBeenCalledTimes(1)
  })

  it('uses registered catalog state provider by default and restores fallback on dispose', async () => {
    const harness = createTransportHarness()
    const disposeProvider = registerSearchRankingCatalogStateProvider(() => ({
      ...catalogState,
      status: {
        ...catalogState.status!,
        active: {
          ...catalogState.status!.active!,
          source: 'remote'
        },
        lastCheckedAt: 1_766_200_000_000
      }
    }))

    const disposeHandlers = registerSearchRankingProfileIpcHandlers(harness.transport, {
      getAppSetting: () => storedSetting,
      saveAppSetting: (next) => {
        storedSetting = next
      },
      priorContextService: priorContext
    })

    const withProvider = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.get
    )
    expect(withProvider.catalog.source).toBe('remote')
    expect(withProvider.catalog.lastCheckedAt).toBe(1_766_200_000_000)

    disposeProvider()
    const fallbackSnapshot = await harness.invoke<SearchRankingProfileSnapshot>(
      SearchRankingEvents.rankingProfile.get
    )
    expect(fallbackSnapshot.catalog.source).toBe('builtin')
    expect(fallbackSnapshot.catalog.lastCheckedAt).toBeNull()

    disposeHandlers()
  })
})
