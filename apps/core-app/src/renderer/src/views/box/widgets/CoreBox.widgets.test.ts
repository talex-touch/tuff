// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import type { CoreBoxWidgetsSetting } from '@talex-touch/utils/core-box/launcher-widgets'
import type * as VueUse from '@vueuse/core'
import type * as Vue from 'vue'
import type { IBoxOptions } from '~/modules/box/adapter'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, type Ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import CoreBox from '../CoreBox.vue'
import { resetCoreBoxWidgetsCache } from './useCoreBoxWidgets'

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
  handleExecute: vi.fn(async (_item?: TuffItem) => {}),
  widgetKeyboardController: null as unknown as {
    focusZone: Ref<'results' | 'widgets'>
    enterFromResults: (preferredColumnFraction?: number) => boolean
    exitToResults: () => void
  } | null,
  appSetting: null as unknown as {
    betaFeatures: { coreBoxWidgets: boolean }
    coreBox: { widgets: CoreBoxWidgetsSetting }
    animation: { listItemStagger: boolean; resultTransition: boolean }
    diagnostics: { verboseLogs: boolean }
    tools: { autoHide: boolean }
  }
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    on: () => () => {},
    send: async (event: unknown) => {
      const name =
        typeof event === 'string'
          ? event
          : ((event as { toEventName?: () => string } | null)?.toEventName?.() ?? '')
      if (name === 'core-box:ui:get-visibility') return { visible: true }
      if (name === 'corebox:widgets:list-catalog') return []
      if (name === 'corebox:widgets:subscribe') return { snapshots: {}, generation: 1 }
      return undefined
    }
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

vi.mock('@vueuse/core', async (importOriginal) => {
  const original = await importOriginal<typeof VueUse>()
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return { ...original, useElementSize: () => ({ width: ref(720) }) }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, te: () => true })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({ isMac: true })
}))

vi.mock('~/modules/storage/app-storage', async () => {
  const { reactive } = await vi.importActual<typeof Vue>('vue')
  state.appSetting = reactive({
    betaFeatures: { coreBoxWidgets: false },
    coreBox: {
      widgets: {
        hidden: false,
        maskTitles: false,
        cards: []
      }
    },
    animation: { listItemStagger: false, resultTransition: false },
    diagnostics: { verboseLogs: false },
    tools: { autoHide: false }
  })
  return { appSetting: state.appSetting }
})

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

type SearchHook = ReturnType<typeof import('~/modules/box/adapter/hooks/useSearch').useSearch>

vi.mock('~/modules/box/adapter/hooks/useSearch', async () => {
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
        handleExecute: (item: TuffItem) => state.handleExecute(item),
        handleExit: async () => {},
        handleSearchImmediate: async () => {},
        deactivateProvider: async () => true,
        deactivateAllProviders: async () => {}
      }) satisfies Record<keyof SearchHook, unknown>
  }
})

vi.mock('~/modules/box/adapter/hooks/useActionPanel', () => ({
  useActionPanel: () => ({ executeAction: async () => {} })
}))

vi.mock('~/modules/box/adapter/hooks/useChannel', () => ({
  useChannel: (boxOptions: IBoxOptions) => {
    state.boxOptions = boxOptions
  }
}))

vi.mock('~/modules/box/adapter/hooks/useClipboard', () => ({
  useClipboard: () => ({
    handlePaste: () => {},
    clearClipboard: () => {},
    resetAutoPasteState: () => {},
    cleanup: () => {}
  })
}))

vi.mock('~/modules/box/adapter/hooks/useDetach', () => ({
  useDetach: () => ({
    detachFeature: async () => {},
    detachUIMode: async () => {},
    openFlowPanel: async () => {},
    dispatchFlow: async () => {}
  })
}))

vi.mock('~/modules/box/adapter/hooks/useFocus', () => ({
  useFocus: () => ({
    focusInput: () => {},
    focusWindowAndInput: async () => {},
    getSummonId: () => null
  })
}))

vi.mock('~/modules/box/adapter/hooks/useKeyboard', () => ({
  hasCoreBoxAttachment: () => false,
  isCoreBoxFooterShown: () => false,
  useKeyboard: (...args: unknown[]) => {
    const controller = args[14] as typeof state.widgetKeyboardController
    state.widgetKeyboardController = controller ?? null
    return { scrollActiveItemIntoView: () => {}, openMetaOverlay: () => {} }
  }
}))

vi.mock('~/modules/box/adapter/hooks/useVisibility', () => ({
  useVisibility: () => ({ cleanup: () => {}, checkAutoClear: () => {} })
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

const stubs = {
  BoxInput: { template: '<div class="box-input-stub" />' },
  BoxGrid: {
    name: 'BoxGrid',
    props: ['items', 'focus'],
    emits: ['select', 'update:visible-columns'],
    template:
      '<section class="grid-stub" :data-focus="focus"><button v-for="(item, idx) in items" :key="item.id" class="grid-item-stub" @click="$emit(\'select\', idx, item)">{{ item.render.basic.title }}</button></section>'
  },
  CoreBoxFooter: {
    name: 'CoreBoxFooter',
    props: ['display', 'item', 'focusedWidget'],
    emits: ['primary-action', 'open-actions', 'cycle-widget-page', 'plugin-action'],
    template:
      '<footer v-if="display" class="footer-stub" :data-focused-widget="focusedWidget?.cardId ?? \'none\'" :data-item-id="item?.id ?? \'none\'" @click="$emit(\'primary-action\')" />'
  },
  CoreBoxRender: {
    props: ['item', 'active'],
    emits: ['trigger'],
    template:
      '<div class="row-stub" :data-active="active ? \'true\' : \'false\'" @click="$emit(\'trigger\')">{{ item.render.basic.title }}</div>'
  },
  DivisionBoxHeader: { template: '<div />' },
  PrefixPart: { template: '<div />' },
  TagSection: { template: '<div />' },
  TuffIcon: { template: '<i />' },
  teleport: true
}

describe('CoreBox.vue launcher widget strip layout & gating', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    resetCoreBoxWidgetsCache()
    state.results.value = []
    state.searchVal.value = ''
    state.loading.value = false
    state.activeActivations.value = null
    state.handleExecute.mockReset()
    state.widgetKeyboardController = null
    state.appSetting.betaFeatures.coreBoxWidgets = false
    state.appSetting.coreBox.widgets = { hidden: false, maskTitles: false, cards: [] }
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    resetCoreBoxWidgetsCache()
  })

  it('does not mount CoreBoxWidgetRow when beta feature is disabled or cards are empty', async () => {
    state.appSetting.coreBox.widgets.cards = [
      { id: 'c1', source: 'builtin', widgetType: 'cpu-usage', span: 12 }
    ]
    wrapper = mount(CoreBox, { global: { plugins: [router], stubs } })
    await flushPromises()
    expect(wrapper.find('[data-testid="corebox-widget-row"]').exists()).toBe(false)

    // Enable beta, clear cards -> still unmounted
    state.appSetting.betaFeatures.coreBoxWidgets = true
    state.appSetting.coreBox.widgets.cards = []
    await flushPromises()
    expect(wrapper.find('[data-testid="corebox-widget-row"]').exists()).toBe(false)
  })

  it('renders CoreBoxWidgetRow as full-width strip above .CoreBoxRes-Body, unaffected by preview compression, and hides on search', async () => {
    state.appSetting.betaFeatures.coreBoxWidgets = true
    state.appSetting.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [
        { id: 'c1', source: 'builtin', widgetType: 'cpu-usage', span: 6 },
        { id: 'c2', source: 'builtin', widgetType: 'memory-usage', span: 6 }
      ]
    }
    state.results.value = [
      {
        id: 'file-1',
        kind: 'file',
        source: { id: 'file-provider', type: 'file', name: 'Files' },
        render: { mode: 'default', basic: { title: 'report.pdf' } },
        meta: { file: { path: '/Users/demo/report.pdf' } }
      } as unknown as TuffItem
    ]

    wrapper = mount(CoreBox, { global: { plugins: [router], stubs } })
    await vi.waitFor(() => {
      expect(wrapper!.find('[data-testid="corebox-widget-row"]').exists()).toBe(true)
    })

    const widgetRow = wrapper.get('[data-testid="corebox-widget-row"]')
    const resRoot = wrapper.get('.CoreBoxRes')
    const resBody = wrapper.get('.CoreBoxRes-Body')
    const resMain = wrapper.get('.CoreBoxRes-Main')

    // Preview pane compressed .CoreBoxRes-Main, while widget row sits directly under .CoreBoxRes
    // above .CoreBoxRes-Body so preview never compresses the widget strip.
    expect(resMain.classes()).toContain('compressed')
    expect(widgetRow.element.parentElement).toBe(resRoot.element)
    expect(resBody.element.parentElement).toBe(resRoot.element)
    expect(resMain.element.contains(widgetRow.element)).toBe(false)

    // Typing a character immediately unmounts the widget row
    state.searchVal.value = 'r'
    await nextTick()
    expect(wrapper.find('[data-testid="corebox-widget-row"]').exists()).toBe(false)

    // Clearing query brings it back
    state.searchVal.value = ''
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="corebox-widget-row"]').exists()).toBe(true)

    // Hidden setting hides widget row while preserving cards
    state.appSetting.coreBox.widgets.hidden = true
    await nextTick()
    expect(wrapper.find('[data-testid="corebox-widget-row"]').exists()).toBe(false)
    expect(state.appSetting.coreBox.widgets.cards).toHaveLength(2)
  })

  it('resets focusZone to results and clears widget footer focus when clicking a result in list or grid mode while in widget focus', async () => {
    state.appSetting.betaFeatures.coreBoxWidgets = true
    state.appSetting.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'c1', source: 'builtin', widgetType: 'cpu-usage', span: 12 }]
    }
    const fileItem0 = {
      id: 'file-0',
      kind: 'file',
      source: { id: 'file-provider', type: 'file', name: 'Files' },
      render: { mode: 'default', basic: { title: 'notes.md' } },
      meta: { file: { path: '/Users/demo/notes.md' } }
    } as unknown as TuffItem
    const fileItem1 = {
      id: 'file-1',
      kind: 'file',
      source: { id: 'file-provider', type: 'file', name: 'Files' },
      render: { mode: 'default', basic: { title: 'report.pdf' } },
      meta: { file: { path: '/Users/demo/report.pdf' } }
    } as unknown as TuffItem
    const appItem2 = {
      id: 'app-2',
      kind: 'app',
      source: { id: 'app-provider', type: 'app', name: 'Apps' },
      render: { mode: 'default', basic: { title: 'Calendar' } }
    } as unknown as TuffItem
    state.results.value = [fileItem0, fileItem1, appItem2]

    wrapper = mount(CoreBox, { global: { plugins: [router], stubs } })
    await vi.waitFor(() => {
      expect(wrapper!.find('[data-testid="corebox-widget-row"]').exists()).toBe(true)
      expect(wrapper!.find('.footer-stub').exists()).toBe(true)
    })

    // 1. Enter widget focus in list mode
    expect(state.widgetKeyboardController?.enterFromResults()).toBe(true)
    await flushPromises()
    await nextTick()
    expect(state.widgetKeyboardController?.focusZone.value).toBe('widgets')
    expect(wrapper.get('.footer-stub').attributes('data-focused-widget')).toBe('c1')

    // Trigger result list item 1 (file) while in widget focus -> returns to results, highlights item 1, clears widget footer
    const resultList = wrapper.findComponent({ name: 'CoreBoxResultList' })
    expect(resultList.props('focus')).toBe(-1)
    resultList.vm.$emit('trigger', 1, fileItem1)
    await nextTick()

    expect(state.widgetKeyboardController?.focusZone.value).toBe('results')
    expect(state.boxOptions.focus).toBe(1)
    expect(resultList.props('focus')).toBe(1)
    expect(wrapper.get('.footer-stub').attributes('data-focused-widget')).toBe('none')
    expect(wrapper.get('.footer-stub').attributes('data-item-id')).toBe('file-1')
    expect(state.handleExecute).not.toHaveBeenCalled()

    // Footer primary action now targets clicked result file-1 instead of widget
    await wrapper.get('.footer-stub').trigger('click')
    expect(state.handleExecute).toHaveBeenCalledWith(fileItem1)

    // 2. Re-enter widget focus while boxOptions.focus is already 1; clicking file-1 again focuses it instead of executing an unhighlighted row
    state.handleExecute.mockReset()
    expect(state.widgetKeyboardController?.enterFromResults()).toBe(true)
    await nextTick()
    expect(state.widgetKeyboardController?.focusZone.value).toBe('widgets')
    resultList.vm.$emit('trigger', 1, fileItem1)
    await nextTick()
    expect(state.widgetKeyboardController?.focusZone.value).toBe('results')
    expect(resultList.props('focus')).toBe(1)
    expect(state.handleExecute).not.toHaveBeenCalled()

    // 3. Switch to BoxGrid mode, enter widget focus, and click a grid item (app-2)
    state.boxOptions.layout = { mode: 'grid', grid: { columns: 4 } }
    await nextTick()
    expect(state.widgetKeyboardController?.enterFromResults()).toBe(true)
    await nextTick()
    expect(state.widgetKeyboardController?.focusZone.value).toBe('widgets')
    expect(wrapper.get('.grid-stub').attributes('data-focus')).toBe('-1')
    expect(wrapper.get('.footer-stub').attributes('data-focused-widget')).toBe('c1')

    const gridButtons = wrapper.findAll('.grid-item-stub')
    expect(gridButtons).toHaveLength(3)
    await gridButtons[2]!.trigger('click')
    await nextTick()

    expect(state.widgetKeyboardController?.focusZone.value).toBe('results')
    expect(state.boxOptions.focus).toBe(2)
    expect(wrapper.get('.grid-stub').attributes('data-focus')).toBe('2')
    expect(wrapper.get('.footer-stub').attributes('data-focused-widget')).toBe('none')
    expect(wrapper.get('.footer-stub').attributes('data-item-id')).toBe('app-2')
    expect(state.handleExecute).toHaveBeenCalledWith(appItem2)
  })
})
