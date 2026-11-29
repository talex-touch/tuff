// @vitest-environment jsdom
import type { StorePluginListItem } from '~/composables/store/useStoreData'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { STORE_DETAIL_ROUTE_NAME } from './store/store-detail-route'

const mockPlugins = ref<StorePluginListItem[]>([
  {
    id: 'json-formatter',
    name: 'JSON Formatter',
    version: '1.0.8',
    category: 'utilities',
    description: 'JSON formatting tool',
    official: true,
    providerId: 'tuff-nexus',
    providerName: 'Tuff Nexus',
    providerType: 'tpexApi',
    providerTrustLevel: 'official',
    trusted: true,
    metadata: { badges: ['official', 'verified'] }
  },
  {
    id: 'npm:@talex-touch/touch-ai-sessions',
    name: 'touch-ai-sessions',
    version: '1.0.0',
    category: 'npm',
    description: 'AI session viewer',
    official: false,
    providerId: 'npm-official',
    providerName: 'NPM Official',
    providerType: 'npmPackage',
    providerTrustLevel: 'unverified',
    trusted: false,
    metadata: { badges: ['official-scope', 'npm'] }
  }
])

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: ref('zh-CN')
  })
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  usePlatformSdk: () => ({
    listCapabilities: vi.fn().mockResolvedValue([])
  })
}))

vi.mock('~/modules/auth/useAuth', () => ({
  useAuth: () => ({ isLoggedIn: ref(false) })
}))

vi.mock('~/composables/store/useStoreData', () => ({
  useStoreData: () => ({
    plugins: mockPlugins,
    stats: ref([]),
    loading: ref(false),
    loadStorePlugins: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('~/composables/store/useStoreInstall', () => ({
  useStoreInstall: () => ({
    handleInstall: vi.fn().mockResolvedValue(undefined),
    installBySource: vi.fn().mockResolvedValue(true),
    getInstallTask: () => undefined
  })
}))

vi.mock('~/composables/store/usePluginVersionStatus', () => ({
  usePluginVersionStatus: () => ({
    getInstalledVersionForStore: () => undefined,
    getPluginVersionStatus: () => ({
      isInstalled: false,
      installedVersion: undefined,
      storeVersion: '1.0.0',
      hasUpgrade: false,
      sdkapi: 260121,
      isCompatible: true,
      isBundledManaged: false,
      compatibilityWarning: undefined
    })
  })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: { dev: { advancedSettings: false } }
}))

vi.mock('~/modules/storage/store-sources', () => ({
  storeSourcesStorage: {
    get: () => ({ sources: [] })
  }
}))

vi.mock('~/views/base/Plugin.vue', () => ({
  default: { name: 'PluginInstalled', template: '<div />' }
}))

vi.mock('~/views/base/store/StoreDetailOverlay.vue', () => ({
  default: {
    name: 'StoreDetailOverlay',
    props: ['pluginId', 'providerId'],
    emits: ['close'],
    template:
      '<div class="detail-overlay-stub" :data-plugin-id="pluginId" :data-provider-id="providerId" />'
  }
}))

vi.mock('~/views/base/store/StoreSourceEditor.vue', () => ({
  default: { name: 'StoreSourceEditor', template: '<div />' }
}))

import StoreView from './Store.vue'

async function mountStore() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/store', name: '$I18n:router.pluginStore', component: StoreView },
      { path: '/store/installed', name: '$I18n:router.installedPlugins', component: StoreView },
      { path: '/store/publisher', name: '$I18n:router.storePublisher', component: StoreView },
      { path: '/store/docs', name: '$I18n:router.storeDocs', component: StoreView },
      { path: '/store/cli', name: '$I18n:router.storeCli', component: StoreView },
      { path: '/store/:id(.+)', name: STORE_DETAIL_ROUTE_NAME, component: StoreView }
    ]
  })
  await router.push('/store')
  await router.isReady()

  const wrapper = mount(StoreView, {
    global: {
      plugins: [router],
      stubs: {
        StoreHeader: true,
        StoreSourceEditor: true,
        StorePluginMetaHeader: true,
        StoreInstallButton: true,
        PluginInstalled: true,
        StoreDocs: true,
        StoreCliBeta: true,
        StoreIcon: true,
        TxPopover: { template: '<div><slot name="reference" /></div>' },
        FlipDialog: {
          name: 'FlipDialog',
          props: ['modelValue', 'reference'],
          emits: ['update:modelValue', 'closed'],
          template: '<div class="flip-dialog-stub" :data-open="String(modelValue)"><slot /></div>'
        },
        StoreDetailOverlay: {
          name: 'StoreDetailOverlay',
          props: ['pluginId', 'providerId'],
          emits: ['close'],
          template:
            '<div class="detail-overlay-stub" :data-plugin-id="pluginId" :data-provider-id="providerId" />'
        }
      },
      directives: { sharedElement: {} }
    }
  })

  await flushPromises()
  return { wrapper, router }
}

describe('Store detail page opening', () => {
  it('opens in-page App Store detail view when clicking a scoped npm plugin card whose ID contains a slash', async () => {
    const { wrapper, router } = await mountStore()

    const cards = wrapper.findAll('.store-item-card')
    expect(cards.length).toBeGreaterThanOrEqual(2)

    const npmCard = cards.find((card) => card.text().includes('touch-ai-sessions'))
    expect(npmCard).toBeDefined()

    await npmCard!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe(STORE_DETAIL_ROUTE_NAME)
    expect(wrapper.find('.store-detail-page').exists()).toBe(true)
    expect(wrapper.get('.detail-overlay-stub').attributes('data-plugin-id')).toBe(
      'npm:@talex-touch/touch-ai-sessions'
    )
    expect(wrapper.get('.detail-overlay-stub').attributes('data-provider-id')).toBe('npm-official')

    // Closing the detail page returns cleanly to /store.
    wrapper.findComponent({ name: 'StoreDetailOverlay' }).vm.$emit('close')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/store')
    expect(wrapper.find('.store-detail-page').exists()).toBe(false)
  })

  it('opens in-page App Store detail view when clicking a standard nexus plugin card', async () => {
    const { wrapper } = await mountStore()

    const nexusCard = wrapper
      .findAll('.store-item-card')
      .find((card) => card.text().includes('JSON Formatter'))
    expect(nexusCard).toBeDefined()

    await nexusCard!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.store-detail-page').exists()).toBe(true)
    expect(wrapper.get('.detail-overlay-stub').attributes('data-plugin-id')).toBe('json-formatter')
  })
})
