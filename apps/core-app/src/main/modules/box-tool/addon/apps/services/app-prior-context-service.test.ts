import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBuiltinAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import {
  APP_PRIOR_RANKING_ENV_KEY,
  AppPriorContextService,
  DEFAULT_APP_RANKING_PREFERENCES,
  getAppPriorContextService,
  normalizeAppCatalogPlatform,
  normalizeAppRankingPreferences,
  resetAppPriorContextServiceForTesting
} from './app-prior-context-service'

describe('AppPriorContextService', () => {
  afterEach(() => {
    delete process.env[APP_PRIOR_RANKING_ENV_KEY]
    resetActiveAppPriorCatalogRegistry()
    resetAppPriorContextServiceForTesting()
  })

  it('normalizes supported platforms and falls back cleanly for other POSIX platforms', () => {
    expect(normalizeAppCatalogPlatform('darwin')).toBe('darwin')
    expect(normalizeAppCatalogPlatform('win32')).toBe('win32')
    expect(normalizeAppCatalogPlatform('linux')).toBe('linux')
    expect(normalizeAppCatalogPlatform('freebsd')).toBe('linux')
  })

  it('normalizes ranking preferences safely with invalid inputs and caps explicit personas at 2', () => {
    expect(normalizeAppRankingPreferences(null)).toEqual(DEFAULT_APP_RANKING_PREFERENCES)

    expect(
      normalizeAppRankingPreferences({
        priorEnabled: false,
        region: 'INVALID_REGION',
        personas: ['developer', 'designer', 'creator', 'developer', 'bogus'],
        catalogAutoUpdate: false
      })
    ).toEqual({
      priorEnabled: false,
      region: 'auto',
      personas: ['developer', 'designer'],
      catalogAutoUpdate: false
    })
  })

  it('resolves CN primary region for English-UI macOS in Asia/Shanghai / CN country code', () => {
    const service = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'CN',
      getTimeZone: () => 'Asia/Shanghai',
      getLocale: () => 'en-US',
      getSystemLocale: () => 'en-US',
      getEnv: () => undefined
    })

    const ctx = service.getContext()
    expect(ctx.platform).toBe('darwin')
    expect(ctx.priorEnabled).toBe(true)
    expect(ctx.regions).toEqual({ CN: 1 })
    expect(service.getSnapshot().detectedRegion).toBe('CN')
  })

  it('produces dual-region mix for US user with CN signature apps installed', () => {
    const service = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'US',
      getTimeZone: () => 'America/Los_Angeles',
      getLocale: () => 'en-US',
      getSystemLocale: () => 'en-US',
      getEnv: () => undefined
    })

    const changed = service.updateInstalledAppsSnapshot([
      { name: 'WeChat', bundleId: 'com.tencent.xinWeChat', path: '/Applications/WeChat.app' },
      { name: 'QQ', bundleId: 'com.tencent.qq', path: '/Applications/QQ.app' },
      { name: 'Feishu', bundleId: 'com.bytedance.feishu', path: '/Applications/Feishu.app' }
    ])

    expect(changed).toBe(true)
    const ctx = service.getContext()
    expect(ctx.regions.US_GLOBAL).toBeGreaterThan(0.5)
    expect(ctx.regions.CN).toBeGreaterThan(0.2)
    expect((ctx.regions.US_GLOBAL ?? 0) + (ctx.regions.CN ?? 0)).toBeCloseTo(1, 5)
    expect(service.getSnapshot().matchedAppCount).toBe(3)
    expect(service.getSnapshot().totalAppCount).toBe(3)
  })

  it('infers developer vs designer persona from installed apps and evolves with usage weights', () => {
    const devService = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'US',
      getTimeZone: () => 'America/New_York',
      getLocale: () => 'en-US',
      getEnv: () => undefined
    })

    devService.updateInstalledAppsSnapshot([
      { name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
      { name: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92' },
      { name: 'iTerm2', bundleId: 'com.googlecode.iterm2' },
      { name: 'Docker Desktop', bundleId: 'com.docker.docker' }
    ])

    expect(devService.getSnapshot().personaProfile.primaryPersona).toBe('developer')
    expect(devService.getContext().personas.developer).toBeGreaterThan(0.5)

    // Installing designer tools and actively executing them shifts inferred persona cleanly.
    devService.updateInstalledAppsSnapshot(
      [
        { name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
        { name: 'Figma', bundleId: 'com.figma.Desktop' },
        { name: 'Adobe Photoshop', bundleId: 'com.adobe.Photoshop' },
        { name: 'Sketch', bundleId: 'com.bohemiancoding.sketch3' },
        { name: 'Blender', bundleId: 'org.blenderfoundation.blender' }
      ],
      {
        'com.figma.Desktop': 40,
        'com.adobe.Photoshop': 30,
        'com.bohemiancoding.sketch3': 20
      }
    )

    expect(devService.getSnapshot().personaProfile.primaryPersona).toBe('designer')
    expect(devService.getContext().personas.designer).toBeGreaterThan(0.5)
  })

  it('supports explicit region & persona overrides and live app-setting subscription', () => {
    let settingsListener: ((value: unknown) => void) | null = null
    const emitSettings = (value: unknown): void => {
      settingsListener?.(value)
    }
    const unsubscribeStore = vi.fn()
    const service = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'US',
      getTimeZone: () => 'America/Los_Angeles',
      getLocale: () => 'en-US',
      getEnv: () => undefined,
      readAppSetting: () => ({
        search: {
          ranking: {
            priorEnabled: true,
            region: 'CN',
            personas: ['designer']
          }
        }
      }),
      subscribeAppSetting: (listener) => {
        settingsListener = listener
        return unsubscribeStore
      }
    })

    expect(service.getContext().regions).toEqual({ CN: 1 })
    expect(service.getContext().personas).toEqual({ designer: 0.85, general: 0.15 })

    const events: string[] = []
    const throwingListener = vi.fn(() => {
      throw new Error('subscriber failure should be isolated')
    })
    service.subscribe(throwingListener)
    const unsubscribe = service.subscribe((event) => {
      events.push(event.nextSignature)
    })

    // Live update from app-setting store notifies subscribers cleanly.
    emitSettings({
      search: {
        ranking: {
          priorEnabled: true,
          region: 'JP',
          personas: ['developer', 'designer']
        }
      }
    })

    expect(throwingListener).toHaveBeenCalledTimes(1)
    expect(events).toHaveLength(1)
    expect(service.getContext().regions).toEqual({ JP: 1 })
    expect(service.getContext().personas).toEqual({
      developer: 0.425,
      designer: 0.425,
      general: 0.15
    })

    // Repeating an identical update does not emit spurious change events.
    service.setPreferences({ region: 'JP' })
    expect(events).toHaveLength(1)

    unsubscribe()
    service.dispose()
    expect(unsubscribeStore).toHaveBeenCalledTimes(1)
  })

  it('respects both TUFF_APP_PRIOR_RANKING_ENABLED=0 env kill switch and priorEnabled=false preference', () => {
    let envFlag: string | undefined
    const service = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'CN',
      getEnv: (key) => (key === APP_PRIOR_RANKING_ENV_KEY ? envFlag : undefined)
    })

    expect(service.isPriorEnabled()).toBe(true)
    const enabledSignature = service.getProfileSignature()

    envFlag = '0'
    expect(service.isPriorEnabled()).toBe(false)
    expect(service.getContext().priorEnabled).toBe(false)
    expect(service.getProfileSignature()).not.toBe(enabledSignature)

    envFlag = undefined
    expect(service.isPriorEnabled()).toBe(true)

    service.setPreferences({ priorEnabled: false })
    expect(service.isPriorEnabled()).toBe(false)
    expect(service.getContext().priorEnabled).toBe(false)
  })

  it('reflects active catalog hot-swaps in profile signature and exposes a clean singleton', () => {
    const singletonA = getAppPriorContextService()
    const singletonB = getAppPriorContextService()
    expect(singletonA).toBe(singletonB)

    const beforeSig = singletonA.getProfileSignature()
    const builtinPack = createBuiltinAppPriorCatalogPack()
    const hotPack: AppPriorCatalogPackV1 = {
      ...builtinPack,
      packId: 'remote-test-pack-v2',
      version: '2026-12.2',
      catalogVersion: builtinPack.catalogVersion + 1
    }
    replaceActiveAppPriorCatalogRegistry(hotPack, 'remote')

    const afterSig = singletonA.getProfileSignature()
    expect(afterSig).not.toBe(beforeSig)
    expect(afterSig).toContain('remote-test-pack-v2')
    expect(singletonA.getSnapshot().catalogVersion).toBe(builtinPack.catalogVersion + 1)
  })
})
