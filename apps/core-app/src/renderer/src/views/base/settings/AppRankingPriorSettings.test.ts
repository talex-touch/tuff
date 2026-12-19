// @vitest-environment jsdom
import type { SearchRankingProfileSnapshot } from '@talex-touch/utils/transport/events/types/search-ranking'
import { APP_REGION_BUCKETS, USER_PERSONA_IDS } from '@talex-touch/utils/search'
import { CatalogEvents, SearchRankingEvents } from '@talex-touch/utils/transport/events'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import enUS from '~/modules/lang/en-US.json'
import zhCN from '~/modules/lang/zh-CN.json'

enableAutoUnmount(afterEach)

const mocks = vi.hoisted(() => ({
  transportSend: vi.fn(),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn()
  },
  appSetting: {
    search: {
      ranking: {
        priorEnabled: true,
        region: 'auto' as const,
        personas: [] as string[],
        catalogAutoUpdate: true
      }
    }
  }
}))

vi.mock('@talex-touch/utils/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/transport')>()
  return {
    ...actual,
    useTuffTransport: () => ({
      send: mocks.transportSend
    })
  }
})

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: mocks.appSetting
}))

vi.mock('vue-sonner', () => ({
  toast: mocks.toast
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    name: 'TxButton',
    props: ['disabled', 'loading', 'variant', 'size'],
    template:
      '<button type="button" :disabled="disabled" :data-variant="variant" :data-loading="String(Boolean(loading))"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/tag', () => ({
  TxTag: {
    name: 'TxTag',
    props: ['variant', 'size'],
    template: '<span :data-variant="variant"><slot /></span>'
  }
}))

vi.mock('@talex-touch/tuffex/select', () => ({
  TxSelectItem: {
    name: 'TxSelectItem',
    props: ['value'],
    template: '<option :value="value"><slot /></option>'
  }
}))

vi.mock('@talex-touch/tuffex/skeleton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/tuffex/skeleton')>()
  return {
    ...actual,
    TxRowSkeleton: {
      name: 'TxRowSkeleton',
      props: ['rows', 'leading', 'description', 'trailing', 'separated'],
      template: '<div class="tx-row-skeleton-stub" :data-rows="rows" />'
    }
  }
})

vi.mock('~/components/tuff/TuffGroupBlock.vue', () => ({
  default: {
    name: 'TuffGroupBlock',
    props: ['name', 'description'],
    template:
      '<section class="group-block"><h3>{{ name }}</h3><p>{{ description }}</p><slot /></section>'
  }
}))

vi.mock('~/components/tuff/TuffBlockSwitch.vue', () => ({
  default: {
    name: 'TuffBlockSwitch',
    props: ['modelValue', 'title', 'description', 'disabled', 'loading'],
    emits: ['update:modelValue', 'change'],
    template:
      '<div class="block-switch"><span>{{ title }}</span><span>{{ description }}</span><button type="button" role="switch" :aria-checked="String(Boolean(modelValue))" :disabled="disabled || loading" @click="$emit(\'update:modelValue\', !modelValue)">toggle</button></div>'
  }
}))

vi.mock('~/components/tuff/TuffBlockSelect.vue', () => ({
  default: {
    name: 'TuffBlockSelect',
    props: ['modelValue', 'title', 'description', 'disabled'],
    emits: ['update:modelValue', 'change'],
    template:
      '<div class="block-select"><span>{{ title }}</span><span class="block-select-desc">{{ description }}</span><select :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /></select></div>'
  }
}))

vi.mock('~/components/tuff/TuffBlockSlot.vue', () => ({
  default: {
    name: 'TuffBlockSlot',
    props: ['title', 'description', 'disabled'],
    template:
      '<div class="block-slot" :data-disabled="String(Boolean(disabled))"><span>{{ title }}</span><slot name="tags" /><span class="block-slot-desc">{{ description }}</span><slot /></div>'
  }
}))

import AppRankingPriorSettings, { type AppPriorCatalogActions } from './AppRankingPriorSettings.vue'

const CHECKED_AT = 1_766_100_000_000

function buildSnapshot(
  overrides: Partial<SearchRankingProfileSnapshot> = {}
): SearchRankingProfileSnapshot {
  return {
    settings: {
      priorEnabled: true,
      region: 'auto',
      personas: [],
      catalogAutoUpdate: true,
      ...overrides.settings
    },
    detectedRegion: overrides.detectedRegion ?? 'CN',
    effectiveRegionMix: overrides.effectiveRegionMix ?? { CN: 0.7, US_GLOBAL: 0.3 },
    detectedPersonas: overrides.detectedPersonas ?? ['developer', 'designer'],
    effectivePersonas: overrides.effectivePersonas ?? {
      developer: 0.55,
      designer: 0.3,
      general: 0.15
    },
    catalog: {
      version: 2,
      revision: '2026-12',
      source: 'builtin',
      lastCheckedAt: CHECKED_AT,
      lastReviewedAt: '2026-12-19',
      matchedAppCount: 42,
      totalAppCount: 128,
      ...overrides.catalog
    }
  }
}

function createTestI18n(locale: 'en-US' | 'zh-CN' = 'en-US') {
  return createI18n({
    legacy: false,
    locale,
    messages: {
      'en-US': enUS,
      'zh-CN': zhCN
    }
  })
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function mountPanel(
  options: {
    locale?: 'en-US' | 'zh-CN'
    catalogActions?: AppPriorCatalogActions
    flush?: boolean
  } = {}
): Promise<VueWrapper> {
  const wrapper = mount(AppRankingPriorSettings, {
    props: {
      catalogActions: options.catalogActions
    },
    global: {
      plugins: [createTestI18n(options.locale ?? 'en-US')]
    }
  })
  if (options.flush !== false) {
    await flushPromises()
  }
  return wrapper
}

describe('AppRankingPriorSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.appSetting.search = {
      ranking: {
        priorEnabled: true,
        region: 'auto',
        personas: [],
        catalogAutoUpdate: true
      }
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads and renders region mix, detected personas, all buckets/roles, and built-in catalog status', async () => {
    mocks.transportSend.mockResolvedValue(buildSnapshot())

    const wrapper = await mountPanel({ locale: 'en-US' })

    expect(mocks.transportSend).toHaveBeenCalledWith(SearchRankingEvents.rankingProfile.get)
    expect(wrapper.text()).not.toContain('settingAppRanking.')

    const priorSwitch = wrapper.get(
      '[data-testid="app-ranking-prior-enabled"] button[role="switch"]'
    )
    expect(priorSwitch.attributes('aria-checked')).toBe('true')

    const regionRow = wrapper.get('[data-testid="app-ranking-region-select"]')
    expect(regionRow.text()).toContain('China Mainland 70%')
    expect(regionRow.text()).toContain('North America & English Markets 30%')
    const optionValues = regionRow.findAll('option').map((el) => el.attributes('value'))
    expect(optionValues).toContain('auto')
    for (const bucket of APP_REGION_BUCKETS) {
      expect(optionValues).toContain(bucket)
    }
    expect(regionRow.find('option[value="auto"]').text()).toContain('China Mainland')

    const personaRow = wrapper.get('[data-testid="app-ranking-persona-row"]')
    expect(personaRow.text()).toContain('Developer')
    expect(personaRow.text()).toContain('Designer')
    expect(wrapper.get('[data-testid="app-ranking-persona-auto"]').attributes('aria-pressed')).toBe(
      'true'
    )
    for (const persona of USER_PERSONA_IDS) {
      expect(wrapper.find(`[data-testid="app-ranking-persona-${persona}"]`).exists()).toBe(true)
    }

    const catalogRow = wrapper.get('[data-testid="app-ranking-catalog-status"]')
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe('Built-in')
    expect(catalogRow.text()).toContain('v2 (2026-12)')
    expect(catalogRow.text()).toContain('Matched 42 / 128 installed apps')
    expect(catalogRow.text()).toContain('Reviewed 2026-12-19')
    expect(
      wrapper.get('[data-testid="app-ranking-catalog-rollback"]').attributes('disabled')
    ).toBeDefined()
  })

  it('renders complete zh-CN translations without raw keys or missing labels', async () => {
    mocks.transportSend.mockResolvedValue(
      buildSnapshot({
        catalog: {
          version: 3,
          revision: '2026-12',
          source: 'remote',
          lastCheckedAt: null,
          lastReviewedAt: '2026-12-19',
          matchedAppCount: 55,
          totalAppCount: 120
        }
      })
    )

    const wrapper = await mountPanel({ locale: 'zh-CN' })

    expect(wrapper.text()).not.toContain('settingAppRanking.')
    expect(wrapper.text()).toContain('应用排序与内置先验目录')
    expect(wrapper.text()).toContain('自动识别（当前：中国大陆）')
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe(
      '云端热更新'
    )
    expect(wrapper.get('[data-testid="app-ranking-catalog-status"]').text()).toContain(
      '已匹配 55 / 120 款已安装应用'
    )
    expect(wrapper.get('[data-testid="app-ranking-catalog-status"]').text()).toContain(
      '尚未检查更新'
    )
    expect(
      wrapper.get('[data-testid="app-ranking-catalog-rollback"]').attributes('disabled')
    ).toBeUndefined()
  })

  it('shows deferred skeleton during slow initial load and hides it once settled', async () => {
    vi.useFakeTimers()
    const pending = deferred<SearchRankingProfileSnapshot>()
    mocks.transportSend.mockReturnValue(pending.promise)

    const wrapper = await mountPanel({ flush: false })
    expect(wrapper.find('[data-testid="app-ranking-skeleton"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(160)
    expect(wrapper.find('[data-testid="app-ranking-skeleton"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="app-ranking-skeleton"]').attributes('aria-hidden')).toBe(
      'true'
    )

    pending.resolve(buildSnapshot())
    await flushPromises()
    await vi.advanceTimersByTimeAsync(410)

    expect(wrapper.find('[data-testid="app-ranking-skeleton"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="app-ranking-prior-enabled"]').exists()).toBe(true)
  })

  it('toggles priorEnabled via typed transport, disables dependent controls when off, and reverts on error', async () => {
    const initial = buildSnapshot()
    const disabledSnapshot = buildSnapshot({
      settings: {
        priorEnabled: false,
        region: 'auto',
        personas: [],
        catalogAutoUpdate: true
      }
    })
    mocks.transportSend
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(disabledSnapshot)
      .mockRejectedValueOnce(new Error('save-boom'))

    const wrapper = await mountPanel()

    await wrapper
      .get('[data-testid="app-ranking-prior-enabled"] button[role="switch"]')
      .trigger('click')
    await flushPromises()

    expect(mocks.transportSend).toHaveBeenCalledWith(SearchRankingEvents.rankingProfile.update, {
      priorEnabled: false
    })
    expect(
      wrapper
        .get('[data-testid="app-ranking-prior-enabled"] button[role="switch"]')
        .attributes('aria-checked')
    ).toBe('false')
    expect(
      wrapper.get('[data-testid="app-ranking-region-select"] select').attributes('disabled')
    ).toBeDefined()
    expect(
      wrapper.get('[data-testid="app-ranking-persona-developer"]').attributes('disabled')
    ).toBeDefined()

    await wrapper
      .get('[data-testid="app-ranking-prior-enabled"] button[role="switch"]')
      .trigger('click')
    await flushPromises()

    expect(mocks.toast.error).toHaveBeenCalledWith(enUS.settingAppRanking.messages.saveFailed)
    expect(
      wrapper
        .get('[data-testid="app-ranking-prior-enabled"] button[role="switch"]')
        .attributes('aria-checked')
    ).toBe('false')
  })

  it('updates explicit region selection via SearchRankingEvents.rankingProfile.update', async () => {
    const initial = buildSnapshot()
    const updated = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'US_GLOBAL',
        personas: [],
        catalogAutoUpdate: true
      },
      effectiveRegionMix: { US_GLOBAL: 1 }
    })
    mocks.transportSend.mockResolvedValueOnce(initial).mockResolvedValueOnce(updated)

    const wrapper = await mountPanel()
    await wrapper.get('[data-testid="app-ranking-region-select"] select').setValue('US_GLOBAL')
    await flushPromises()

    expect(mocks.transportSend).toHaveBeenCalledWith(SearchRankingEvents.rankingProfile.update, {
      region: 'US_GLOBAL'
    })
    expect(wrapper.get('[data-testid="app-ranking-region-select"]').text()).toContain(
      'North America & English Markets 100%'
    )
  })

  it('supports multi-select personas up to 2 roles, disables 3rd selections, and resets via Auto', async () => {
    const initial = buildSnapshot()
    const oneRole = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'auto',
        personas: ['developer'],
        catalogAutoUpdate: true
      }
    })
    const twoRoles = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'auto',
        personas: ['developer', 'designer'],
        catalogAutoUpdate: true
      }
    })
    const backToOne = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'auto',
        personas: ['designer'],
        catalogAutoUpdate: true
      }
    })
    const resetAuto = buildSnapshot()

    mocks.transportSend
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(oneRole)
      .mockResolvedValueOnce(twoRoles)
      .mockResolvedValueOnce(backToOne)
      .mockResolvedValueOnce(resetAuto)

    const wrapper = await mountPanel()

    await wrapper.get('[data-testid="app-ranking-persona-developer"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenLastCalledWith(
      SearchRankingEvents.rankingProfile.update,
      { personas: ['developer'] }
    )

    await wrapper.get('[data-testid="app-ranking-persona-designer"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenLastCalledWith(
      SearchRankingEvents.rankingProfile.update,
      { personas: ['developer', 'designer'] }
    )
    expect(
      wrapper.get('[data-testid="app-ranking-persona-developer"]').attributes('aria-pressed')
    ).toBe('true')
    expect(
      wrapper.get('[data-testid="app-ranking-persona-designer"]').attributes('aria-pressed')
    ).toBe('true')
    expect(
      wrapper.get('[data-testid="app-ranking-persona-creator"]').attributes('disabled')
    ).toBeDefined()
    expect(
      wrapper.get('[data-testid="app-ranking-persona-auto"]').attributes('disabled')
    ).toBeUndefined()

    await wrapper.get('[data-testid="app-ranking-persona-developer"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenLastCalledWith(
      SearchRankingEvents.rankingProfile.update,
      { personas: ['designer'] }
    )

    await wrapper.get('[data-testid="app-ranking-persona-auto"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenLastCalledWith(
      SearchRankingEvents.rankingProfile.update,
      { personas: [] }
    )
    expect(wrapper.get('[data-testid="app-ranking-persona-auto"]').attributes('aria-pressed')).toBe(
      'true'
    )
  })

  it('toggles catalog auto-update, checks updates, and restores built-in catalog via catalogActions', async () => {
    const builtinSnapshot = buildSnapshot()
    const autoOffSnapshot = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'auto',
        personas: [],
        catalogAutoUpdate: false
      }
    })
    const remoteSnapshot = buildSnapshot({
      settings: {
        priorEnabled: true,
        region: 'auto',
        personas: [],
        catalogAutoUpdate: false
      },
      catalog: {
        version: 4,
        revision: '2027-01',
        source: 'remote',
        lastCheckedAt: CHECKED_AT,
        lastReviewedAt: '2027-01-18',
        matchedAppCount: 48,
        totalAppCount: 128
      }
    })

    const checkPending = deferred<{ outcome: 'activated' }>()
    const catalogActions: AppPriorCatalogActions = {
      checkAndSync: vi.fn().mockReturnValue(checkPending.promise),
      rollbackToBuiltin: vi.fn().mockResolvedValue({ outcome: 'rolled-back' })
    }

    mocks.transportSend
      .mockResolvedValueOnce(builtinSnapshot)
      .mockResolvedValueOnce(autoOffSnapshot)
      .mockResolvedValueOnce(remoteSnapshot)
      .mockResolvedValueOnce(autoOffSnapshot)

    const wrapper = await mountPanel({ catalogActions })

    await wrapper
      .get('[data-testid="app-ranking-catalog-auto-update"] button[role="switch"]')
      .trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenCalledWith(SearchRankingEvents.rankingProfile.update, {
      catalogAutoUpdate: false
    })

    await wrapper.get('[data-testid="app-ranking-catalog-check"]').trigger('click')
    expect(
      wrapper.get('[data-testid="app-ranking-catalog-check"]').attributes('disabled')
    ).toBeDefined()
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe(
      enUS.settingAppRanking.catalog.badge.checking
    )

    checkPending.resolve({ outcome: 'activated' })
    await flushPromises()

    expect(catalogActions.checkAndSync).toHaveBeenCalledTimes(1)
    expect(mocks.toast.success).toHaveBeenCalledWith(
      enUS.settingAppRanking.catalog.messages.updated
    )
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe(
      enUS.settingAppRanking.catalog.badge.remote
    )
    expect(
      wrapper.get('[data-testid="app-ranking-catalog-rollback"]').attributes('disabled')
    ).toBeUndefined()

    await wrapper.get('[data-testid="app-ranking-catalog-rollback"]').trigger('click')
    await flushPromises()

    expect(catalogActions.rollbackToBuiltin).toHaveBeenCalledTimes(1)
    expect(mocks.toast.success).toHaveBeenCalledWith(
      enUS.settingAppRanking.catalog.messages.rolledBack
    )
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe(
      enUS.settingAppRanking.catalog.badge.builtin
    )
    expect(
      wrapper.get('[data-testid="app-ranking-catalog-rollback"]').attributes('disabled')
    ).toBeDefined()
  })

  it('invokes CatalogEvents.appPrior.sync and rollback directly and refreshes profile snapshot', async () => {
    const remoteSnapshot = buildSnapshot({
      catalog: {
        version: 5,
        revision: '2027-02',
        source: 'remote',
        lastCheckedAt: CHECKED_AT,
        lastReviewedAt: '2027-02-01',
        matchedAppCount: 50,
        totalAppCount: 128
      }
    })
    const builtinSnapshot = buildSnapshot()
    let profileGetCount = 0

    mocks.transportSend.mockImplementation(async (event: unknown) => {
      if (event === SearchRankingEvents.rankingProfile.get) {
        profileGetCount += 1
        return profileGetCount <= 2 ? remoteSnapshot : builtinSnapshot
      }
      if (event === CatalogEvents.appPrior.sync) return { outcome: 'not-modified' }
      if (event === CatalogEvents.appPrior.rollback) return { outcome: 'rolled-back' }
      return builtinSnapshot
    })

    const wrapper = await mountPanel()

    await wrapper.get('[data-testid="app-ranking-catalog-check"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenCalledWith(CatalogEvents.appPrior.sync)
    expect(mocks.toast.success).toHaveBeenCalledWith(
      enUS.settingAppRanking.catalog.messages.upToDate
    )

    await wrapper.get('[data-testid="app-ranking-catalog-rollback"]').trigger('click')
    await flushPromises()
    expect(mocks.transportSend).toHaveBeenCalledWith(CatalogEvents.appPrior.rollback, {
      reason: 'manual'
    })
    expect(mocks.toast.success).toHaveBeenCalledWith(
      enUS.settingAppRanking.catalog.messages.rolledBack
    )
    expect(profileGetCount).toBe(3)
    expect(wrapper.get('[data-testid="app-ranking-catalog-source-badge"]').text()).toBe(
      enUS.settingAppRanking.catalog.badge.builtin
    )
  })

  it('fails gracefully when ranking profile load or catalog hot-update handler rejects', async () => {
    mocks.transportSend.mockRejectedValue(new Error('handler-not-registered'))

    const wrapper = await mountPanel()

    expect(wrapper.get('[data-testid="app-ranking-catalog-status"]').text()).toContain(
      enUS.settingAppRanking.catalog.unavailable
    )
    expect(wrapper.find('[data-testid="app-ranking-catalog-source-badge"]').exists()).toBe(false)

    await wrapper.get('[data-testid="app-ranking-catalog-check"]').trigger('click')
    await flushPromises()

    expect(mocks.transportSend).toHaveBeenCalledWith(CatalogEvents.appPrior.sync)
    expect(mocks.toast.error).toHaveBeenCalledWith(
      enUS.settingAppRanking.catalog.messages.checkFailed
    )
  })
})
