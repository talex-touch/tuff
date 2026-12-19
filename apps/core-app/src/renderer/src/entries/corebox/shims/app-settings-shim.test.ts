import {
  appSettingOriginData as realAppSettingOriginData,
  DEFAULT_CORE_BOX_QUICK_SELECT_ACTION as REAL_DEFAULT_CORE_BOX_QUICK_SELECT_ACTION,
  normalizeCoreBoxQuickSelectAction as realNormalizeCoreBoxQuickSelectAction
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { computed } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as shimAppSettings from './app-settings-shim'
import { appSetting as shimAppSetting } from './app-storage-shim'

describe('CoreBox app-settings-shim & app-storage-shim parity', () => {
  afterEach(() => {
    vi.doUnmock('@talex-touch/utils/common/storage/entity/app-settings')
    vi.resetModules()
    const betaFeatures = shimAppSetting.betaFeatures as Record<string, unknown>
    betaFeatures.coreBoxWidgets = false
    const coreBox = shimAppSetting.coreBox as Record<string, unknown>
    coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: []
    }
  })

  it('keeps appSettingOriginData.betaFeatures in exact sync with @talex-touch/utils', () => {
    expect(Object.keys(shimAppSettings.appSettingOriginData.betaFeatures).sort()).toEqual(
      Object.keys(realAppSettingOriginData.betaFeatures).sort()
    )
    expect(shimAppSettings.appSettingOriginData.betaFeatures).toEqual(
      realAppSettingOriginData.betaFeatures
    )
    expect(Object.isFrozen(shimAppSettings.appSettingOriginData)).toBe(true)
    expect(Object.isFrozen(shimAppSettings.appSettingOriginData.betaFeatures)).toBe(true)
  })

  it('keeps CoreBox quick-select action defaults and normalizer in sync', () => {
    expect(shimAppSettings.DEFAULT_CORE_BOX_QUICK_SELECT_ACTION).toBe(
      REAL_DEFAULT_CORE_BOX_QUICK_SELECT_ACTION
    )
    for (const input of ['execute', 'locate', 'invalid', undefined, null, 123]) {
      expect(shimAppSettings.normalizeCoreBoxQuickSelectAction(input)).toBe(
        realNormalizeCoreBoxQuickSelectAction(input)
      )
    }
  })

  it('works with src/shared/beta-features when aliased to app-settings-shim', async () => {
    vi.resetModules()
    vi.doMock('@talex-touch/utils/common/storage/entity/app-settings', () => shimAppSettings)

    const { isBetaFeatureEnabled, isCoreBoxWidgetsEnabled, normalizeBetaFeatures } =
      await import('../../../../../shared/beta-features')

    expect(isCoreBoxWidgetsEnabled(undefined)).toBe(false)
    expect(isCoreBoxWidgetsEnabled({})).toBe(false)
    expect(isCoreBoxWidgetsEnabled({ betaFeatures: { coreBoxWidgets: true } })).toBe(true)
    expect(isBetaFeatureEnabled(undefined, 'browserWorkspace')).toBe(
      realAppSettingOriginData.betaFeatures.browserWorkspace
    )
    expect(isBetaFeatureEnabled(undefined, 'herdrRuntime')).toBe(
      realAppSettingOriginData.betaFeatures.herdrRuntime
    )
    expect(isBetaFeatureEnabled({ betaFeatures: { omniPanel: true } }, 'omniPanel')).toBe(false)
    expect(
      isBetaFeatureEnabled(
        { betaFeatures: { omniPanel: true }, dev: { advancedSettings: true } },
        'omniPanel'
      )
    ).toBe(true)
    expect(normalizeBetaFeatures({ coreBoxWidgets: true })).toEqual({
      ...realAppSettingOriginData.betaFeatures,
      coreBoxWidgets: true
    })
  })

  it('seeds betaFeatures and coreBox.widgets reactively in app-storage-shim before hydration', async () => {
    vi.resetModules()
    vi.doMock('@talex-touch/utils/common/storage/entity/app-settings', () => shimAppSettings)

    const { isCoreBoxWidgetsEnabled } = await import('../../../../../shared/beta-features')

    expect(shimAppSetting.betaFeatures).toEqual({ coreBoxWidgets: false })
    expect((shimAppSetting.coreBox as Record<string, unknown>).widgets).toEqual({
      hidden: false,
      maskTitles: false,
      cards: []
    })

    const enabled = computed(() =>
      isCoreBoxWidgetsEnabled(shimAppSetting as { betaFeatures?: { coreBoxWidgets?: boolean } })
    )
    expect(enabled.value).toBe(false)
    ;(shimAppSetting.betaFeatures as { coreBoxWidgets: boolean }).coreBoxWidgets = true
    expect(enabled.value).toBe(true)
  })
})
