// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import type { IBoxOptions } from '../../modules/box/adapter'
import type * as VueUse from '@vueuse/core'
import type * as Vue from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, type Ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { COREBOX_PLUGIN_UI_STATE_CHANNEL } from '~/modules/plugin/plugin-declarative-ui-events'
import CoreBox from './CoreBox.vue'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/', component: { template: '<div />' } }]
})

const state = vi.hoisted(() => ({
  activeActivations: undefined as unknown as Ref<unknown>,
  boxOptions: undefined as unknown as IBoxOptions,
  loading: undefined as unknown as Ref<boolean>,
  lowBatteryMode: undefined as unknown as Ref<boolean>,
  results: undefined as unknown as Ref<TuffItem[]>,
  searchVal: undefined as unknown as Ref<string>,
  transportHandlers: new Map<string, (payload: unknown) => void>()
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    on: (eventDef: { toEventName: () => string }, handler: (payload: unknown) => void) => {
      state.transportHandlers.set(eventDef.toEventName(), handler)
      return () => state.transportHandlers.delete(eventDef.toEventName())
    },
    send: async () => ({ ok: true })
  })
}))

vi.mock('~/components/render/addon/TuffItemAddon.vue', () => ({
  default: {
    name: 'TuffItemAddon',
    props: ['type', 'item'],
    template:
      '<aside class="item-addon-stub" :data-type="type ?? \'none\'" :data-item="item?.id ?? \'none\'" />'
  }
}))

vi.mock('~/components/render/PluginFormView.vue', () => ({
  default: {
    name: 'PluginFormView',
    props: ['form', 'pluginName'],
    emits: ['submitted', 'cancel'],
    template: '<div class="plugin-form-stub" :data-form-id="form.id">{{ form.title }}</div>'
  }
}))

vi.mock('~/components/render/PluginEmptyState.vue', () => ({
  default: {
    name: 'PluginEmptyState',
    props: ['emptyState', 'pluginName'],
    emits: ['action', 'permission-granted', 'setup-complete'],
    template:
      '<div class="plugin-empty-stub" :data-empty-kind="emptyState.kind">{{ emptyState.title }}</div>'
  }
}))

vi.mock('@vueuse/core', async (importOriginal) => {
  const original = await importOriginal<typeof VueUse>()
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return { ...original, useElementSize: () => ({ width: ref(680) }) }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({ isMac: false })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: {
    animation: { listItemStagger: false, resultTransition: false },
    diagnostics: { verboseLogs: false },
    tools: { autoHide: false }
  }
}))

vi.mock('~/modules/hooks/core-box', () => ({
  isDivisionBoxMode: () => false,
  windowState: { divisionBox: undefined }
}))

vi.mock('~/modules/hooks/useBatteryOptimizer', async () => {
  const { ref } = await vi.importActual<typeof Vue>('vue')
  state.lowBatteryMode = ref(false)
  return {
    useBatteryOptimizer: () => ({ lowBatteryMode: state.lowBatteryMode }),
    useGlobalBatteryOptimizer: () => ({ lowBatteryMode: state.lowBatteryMode })
  }
})

vi.mock('~/modules/style/sanitizeUserCss', () => ({
  sanitizeUserCss: (css: string) => css
}))

type SearchHook = ReturnType<typeof import('../../modules/box/adapter/hooks/useSearch').useSearch>

vi.mock('../../modules/box/adapter/hooks/useSearch', async () => {
  const { computed, ref } = await vi.importActual<typeof Vue>('vue')
  state.results = ref<TuffItem[]>([])
  state.searchVal = ref('')
  state.loading = ref(false)
  state.activeActivations = ref<unknown>(null)

  return {
    useSearch: (boxOptions: IBoxOptions) =>
      ({
        searchVal: state.searchVal,
        select: ref(0),
        res: state.results,
        loading: state.loading,
        awaitingFirstResults: computed(() => false),
        searchSettling: computed(() => false),
        searchError: ref(false),
        recommendationPending: ref(false),
        activeItem: computed(() => state.results.value[boxOptions.focus] ?? null),
        activeActivations: state.activeActivations,
        replaceSearchResults: (items: TuffItem[]) => {
          state.results.value = items
        },
        cancelPendingSearch: () => {},
        handleExecute: async () => {},
        handleExit: async () => {},
        handleSearchImmediate: async () => {},
        deactivateProvider: async () => true,
        deactivateAllProviders: async () => {}
      }) satisfies Record<keyof SearchHook, unknown>
  }
})

vi.mock('../../modules/box/adapter/hooks/useActionPanel', () => ({
  useActionPanel: () => ({ executeAction: async () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/useChannel', () => ({
  useChannel: (boxOptions: IBoxOptions) => {
    state.boxOptions = boxOptions
  }
}))

vi.mock('../../modules/box/adapter/hooks/useClipboard', () => ({
  useClipboard: () => ({
    handlePaste: () => {},
    clearClipboard: () => {},
    resetAutoPasteState: () => {},
    cleanup: () => {}
  })
}))

vi.mock('../../modules/box/adapter/hooks/useDetach', () => ({
  useDetach: () => ({
    detachFeature: async () => {},
    detachUIMode: async () => {},
    openFlowPanel: async () => {},
    dispatchFlow: async () => {}
  })
}))

vi.mock('../../modules/box/adapter/hooks/useFocus', () => ({
  useFocus: () => ({
    focusInput: () => {},
    focusWindowAndInput: async () => {},
    getSummonId: () => null
  })
}))

vi.mock('../../modules/box/adapter/hooks/useKeyboard', () => ({
  useKeyboard: () => ({ scrollActiveItemIntoView: () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/useVisibility', () => ({
  useVisibility: () => ({ cleanup: () => {}, checkAutoClear: () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/flip-layout', () => ({
  captureFlipSnapshot: () => null,
  playFlip: () => 0
}))

vi.mock('./theme', async () => {
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return {
    useCoreBoxTheme: () => ({
      themeConfig: ref({
        logo: { position: 'hidden' },
        input: { background: 'default', border: 'default' },
        results: { hoverStyle: 'default' },
        customCSS: ''
      }),
      themeCSSVars: ref({}),
      canvasConfig: ref({
        items: [],
        columns: 1,
        rowHeight: 1,
        gap: 0,
        colorVars: undefined,
        customCSS: ''
      }),
      canvasEnabled: ref(false)
    })
  }
})

const stubs = {
  BoxInput: { template: '<div class="box-input-stub" />' },
  BoxGrid: {
    props: ['items', 'layout'],
    template:
      '<section class="declarative-grid-stub" :data-columns="layout?.declarative?.columns">{{ items.length }}</section>'
  },
  CoreBoxFooter: { template: '<footer />' },
  CoreBoxRender: {
    props: ['item', 'active'],
    template: '<div class="list-row-stub" :data-id="item.id">{{ item.render.basic.title }}</div>'
  },
  CoreBoxSelectionBlock: { template: '<div />' },
  DivisionBoxHeader: { template: '<div />' },
  PrefixPart: { template: '<div />' },
  TagSection: { template: '<div />' },
  TxBaseSurface: { template: '<div />' },
  TxIcon: { template: '<span />' },
  TxPrismGlow: { template: '<div />' },
  TxScroll: { template: '<div class="tx-scroll-stub"><slot /></div>' },
  Teleport: true
}

describe('CoreBox declarative middle-layer integration', () => {
  beforeEach(() => {
    state.transportHandlers.clear()
  })

  afterEach(() => {
    state.results.value = []
    state.searchVal.value = ''
    state.activeActivations.value = null
  })

  it('renders List.Section headers, unlocks right detail pane, switches to grid, and mounts form/emptyState from corebox:plugin-ui:state', async () => {
    const wrapper = mount(CoreBox, {
      global: { plugins: [router], stubs }
    })

    // 1. Sectioned list items with render.detail unlock right 60% detail pane
    state.results.value = [
      {
        id: 'item-1',
        source: { type: 'plugin', id: 'touch-color-studio' },
        section: { id: 'primary', title: 'Primary Swatches' },
        render: {
          mode: 'default',
          basic: { title: 'Sky 500' },
          detail: { title: 'Sky 500', swatch: { color: '#0ea5e9', contrast: '7.4:1 AAA' } }
        }
      },
      {
        id: 'item-2',
        source: { type: 'plugin', id: 'touch-color-studio' },
        section: { id: 'primary', title: 'Primary Swatches' },
        render: { mode: 'default', basic: { title: 'Sky 600' } }
      },
      {
        id: 'item-3',
        source: { type: 'plugin', id: 'touch-color-studio' },
        section: { id: 'neutral', title: 'Neutrals' },
        render: { mode: 'default', basic: { title: 'Slate 500' } }
      }
    ]
    state.boxOptions.focus = 0
    await nextTick()

    expect(wrapper.findAll('[data-testid="list-section-header"]').map((el) => el.text())).toEqual([
      'Primary Swatches',
      'Neutrals'
    ])
    expect(wrapper.get('.item-addon-stub').attributes('data-type')).toBe('detail')
    expect(wrapper.get('.item-addon-stub').attributes('data-item')).toBe('item-1')

    // 2. Push declarative grid layout -> switches container to BoxGrid
    const emitState = state.transportHandlers.get(COREBOX_PLUGIN_UI_STATE_CHANNEL)
    expect(emitState).toBeTypeOf('function')
    emitState?.({
      pluginName: 'touch-color-studio',
      featureId: 'palette',
      layout: { mode: 'grid', columns: 4, aspectRatio: '1:1' }
    })
    await nextTick()
    expect(wrapper.get('.declarative-grid-stub').attributes('data-columns')).toBe('4')

    // 3. Push declarative form -> mounts PluginFormView and closes detail pane
    emitState?.({
      pluginName: 'touch-totp-vault',
      featureId: 'add',
      form: {
        kind: 'form',
        id: 'totp-add',
        title: 'Add 2FA Secret',
        fields: [{ key: 'secret', type: 'secret', title: 'Secret', required: true }]
      }
    })
    await nextTick()
    expect(wrapper.get('.plugin-form-stub').attributes('data-form-id')).toBe('totp-add')
    expect(wrapper.get('.item-addon-stub').attributes('data-type')).toBe('none')

    // 4. Push declarative emptyState (setup card) with empty results -> mounts PluginEmptyState
    state.results.value = []
    emitState?.({
      pluginName: 'touch-translation',
      featureId: 'translate',
      emptyState: {
        kind: 'setup',
        title: 'Configure Translation API',
        openPreferences: true
      }
    })
    await nextTick()
    expect(wrapper.get('.plugin-empty-stub').attributes('data-empty-kind')).toBe('setup')

    wrapper.unmount()
  })
})
