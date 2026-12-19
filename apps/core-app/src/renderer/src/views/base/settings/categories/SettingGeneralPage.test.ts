// @vitest-environment jsdom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

enableAutoUnmount(afterEach)

const routeState = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  hash: ''
}))

const routerReplaceSpy = vi.hoisted(() => vi.fn())
const scrollIntoViewSpy = vi.hoisted(() => vi.fn())

const appSettingMock = vi.hoisted(() => ({
  betaFeatures: {
    screenshot: false,
    voiceDictation: false,
    voiceQuickEdit: false,
    omniPanel: false,
    browserWorkspace: false,
    herdrRuntime: true,
    secretVault: false,
    sessionOrchestration: false,
    coreBoxWidgets: false
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('vue-router', () => ({
  useRoute: () => reactive(routeState),
  useRouter: () => ({
    replace: routerReplaceSpy
  })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: reactive(appSettingMock)
}))

import SettingGeneralPage from './SettingGeneralPage.vue'

const pageStubs = {
  SettingsPage: { template: '<div class="settings-page"><slot /></div>' },
  SettingSetup: { template: '<div />' },
  SettingLauncherImport: { template: '<div />' },
  SettingBetaFeatures: { template: '<div />' },
  SettingSecretVault: { template: '<div />' },
  SettingSentry: { template: '<div />' },
  SettingCoreBoxWidgets: {
    props: {
      deepLinked: { type: Boolean, default: false }
    },
    methods: {
      scrollIntoView: scrollIntoViewSpy
    },
    template: '<div data-testid="stub-corebox-widgets" :data-deep-linked="String(deepLinked)" />'
  }
}

describe('SettingGeneralPage CoreBox widgets deep-link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeState.query = {}
    routeState.hash = ''
    appSettingMock.betaFeatures.coreBoxWidgets = false
  })

  it('omits SettingCoreBoxWidgets when beta is off and no widgets deep-link is present', async () => {
    const wrapper = mount(SettingGeneralPage, {
      global: { stubs: pageStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="stub-corebox-widgets"]').exists()).toBe(false)
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()
    expect(routerReplaceSpy).not.toHaveBeenCalled()
  })

  it('mounts and scrolls to SettingCoreBoxWidgets when navigated via ?panel=widgets and strips the query param', async () => {
    routeState.query = { panel: 'widgets', ref: 'corebox' }

    const wrapper = mount(SettingGeneralPage, {
      global: { stubs: pageStubs }
    })
    await flushPromises()

    const widgetsEl = wrapper.find('[data-testid="stub-corebox-widgets"]')
    expect(widgetsEl.exists()).toBe(true)
    expect(widgetsEl.attributes('data-deep-linked')).toBe('true')
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)
    expect(routerReplaceSpy).toHaveBeenCalledWith({ query: { ref: 'corebox' } })
  })

  it('mounts and scrolls to SettingCoreBoxWidgets when navigated via #widgets hash', async () => {
    routeState.hash = '#widgets'

    const wrapper = mount(SettingGeneralPage, {
      global: { stubs: pageStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="stub-corebox-widgets"]').exists()).toBe(true)
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)
    expect(routerReplaceSpy).not.toHaveBeenCalled()
  })
})
