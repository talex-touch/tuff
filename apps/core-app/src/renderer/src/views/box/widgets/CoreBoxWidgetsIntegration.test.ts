// @vitest-environment jsdom
import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { IBoxOptions } from '~/modules/box/adapter'
import type {
  CoreBoxFocusZone,
  CoreBoxWidgetKeyboardController,
  CoreBoxWidgetMetaRequest
} from './types'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, ref } from 'vue'
import CoreBoxFooter from '~/components/render/CoreBoxFooter.vue'
import { BoxMode } from '~/modules/box/adapter'
import { useKeyboard } from '~/modules/box/adapter/hooks/useKeyboard'
import { useResize } from '~/modules/box/adapter/hooks/useResize'
import CoreBoxMetaDrawer from '../CoreBoxMetaDrawer.vue'

const transportMock = vi.hoisted(() => ({
  send: vi.fn(async () => undefined),
  on: vi.fn(() => () => {})
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => transportMock
}))

vi.mock('~/modules/box/adapter/transport/key-transport', () => ({
  createCoreBoxKeyTransport: () => ({
    forwardKeyEvent: vi.fn(),
    getUIViewState: vi.fn(async () => ({ isActive: false, isFocused: false, isUIMode: false }))
  })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({ isMac: computed(() => true) }),
  getCurrentRendererPlatformState: () => ({
    platform: 'darwin',
    isMac: true,
    isWindows: false,
    isLinux: false
  })
}))

const widgetHostKeyBridgeMock = vi.hoisted(() => ({
  publishWidgetHostKeyEvent: vi.fn()
}))

vi.mock('~/modules/plugin/widget-host-key-bridge', () => widgetHostKeyBridgeMock)

vi.mock('~/composables/useFileIndexMonitor', async () => {
  const { ref: vueRef } = await vi.importActual<typeof import('vue')>('vue')
  return {
    useFileIndexMonitor: () => ({
      onProgressUpdate: () => () => {},
      indexProgress: vueRef(null)
    })
  }
})

vi.mock('@talex-touch/tuffex/icon', () => ({
  TxIcon: { template: '<span class="tx-icon-stub" />' }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    te: () => true
  })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: {
    coreBox: { quickSelectAction: 'execute' },
    diagnostics: {},
    recommendation: { enabled: true },
    searchEngine: {}
  }
}))

vi.mock('~/utils/dev-log', () => ({ devLog: vi.fn() }))
vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

function dispatchKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  document.dispatchEvent(event)
  return event
}

function mountComposableHarness(setupFn: () => void): () => void {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({
    setup() {
      setupFn()
      return () => null
    }
  })
  app.mount(root)
  return () => {
    app.unmount()
    root.remove()
  }
}

describe('useKeyboard focusZone widget state machine', () => {
  let cleanup: (() => void) | null = null

  beforeEach(() => {
    transportMock.send.mockReset()
    transportMock.send.mockResolvedValue(undefined)
    vi.stubGlobal('requestAnimationFrame', () => 0)
    document.body.classList.add('core-box')
  })

  afterEach(() => {
    cleanup?.()
    cleanup = null
    document.body.classList.remove('core-box')
    vi.unstubAllGlobals()
  })

  function mountWidgetKeyboard(
    options: {
      items?: TuffItem[]
      layout?: IBoxOptions['layout']
      focus?: number
      widgetRowVisible?: boolean
    } = {}
  ) {
    const focusZone = ref<CoreBoxFocusZone>('results')
    const widgetRowVisible = ref(options.widgetRowVisible ?? true)
    const enterFromResults = vi.fn((_fraction?: number) => {
      focusZone.value = 'widgets'
      return true
    })
    const exitToResults = vi.fn(() => {
      focusZone.value = 'results'
    })
    const stepCard = vi.fn(() => true)
    const runPrimaryAction = vi.fn()
    const resizeFocusedCard = vi.fn()
    const cycleFocusedCardPage = vi.fn()
    const openFocusedCardMeta = vi.fn()

    const controller: CoreBoxWidgetKeyboardController = {
      isWidgetRowVisible: () => widgetRowVisible.value,
      focusZone,
      getFocusedCardId: () => 'c1',
      enterFromResults,
      exitToResults,
      stepCard,
      runPrimaryAction,
      resizeFocusedCard,
      cycleFocusedCardPage,
      openFocusedCardMeta
    }

    const boxOptions: IBoxOptions = {
      lastHidden: -1,
      mode: BoxMode.INPUT,
      focus: options.focus ?? 0,
      file: { buffer: null, paths: [] },
      data: {},
      layout: options.layout
    }
    const items = ref<TuffItem[]>(
      options.items ?? Array.from({ length: 10 }, (_, idx) => ({ id: `res-${idx}` }) as TuffItem)
    )
    const select = ref(-1)
    const searchVal = ref('')
    const handleExecute = vi.fn()
    const handleExit = vi.fn(async () => undefined)

    cleanup = mountComposableHarness(() => {
      useKeyboard(
        boxOptions,
        items,
        select,
        ref(null),
        searchVal,
        handleExecute,
        handleExit,
        ref(undefined),
        { last: undefined },
        vi.fn(),
        ref<IProviderActivate[] | null>(null),
        vi.fn(),
        ref([]),
        undefined,
        controller
      )
    })

    return {
      focusZone,
      widgetRowVisible,
      boxOptions,
      items,
      handleExecute,
      handleExit,
      enterFromResults,
      exitToResults,
      stepCard,
      runPrimaryAction,
      resizeFocusedCard,
      cycleFocusedCardPage,
      openFocusedCardMeta
    }
  }

  it('enters widgets on ArrowUp from list row 0 and returns to row 0 on ArrowDown', () => {
    const h = mountWidgetKeyboard({ focus: 0 })

    const up = dispatchKey('ArrowUp')
    expect(up.defaultPrevented).toBe(true)
    expect(h.focusZone.value).toBe('widgets')
    expect(h.enterFromResults).toHaveBeenCalledWith(undefined)

    // ArrowUp inside widgets stays put
    const stay = dispatchKey('ArrowUp')
    expect(stay.defaultPrevented).toBe(true)
    expect(h.focusZone.value).toBe('widgets')

    // ArrowLeft/Right step cards
    dispatchKey('ArrowRight')
    expect(h.stepCard).toHaveBeenLastCalledWith(1)
    dispatchKey('ArrowLeft')
    expect(h.stepCard).toHaveBeenLastCalledWith(-1)

    // ArrowDown returns to results row 0
    const down = dispatchKey('ArrowDown')
    expect(down.defaultPrevented).toBe(true)
    expect(h.focusZone.value).toBe('results')
    expect(h.boxOptions.focus).toBe(0)
  })

  it('enters widgets from BoxGrid row 0 with horizontal column fraction, not from row 1', () => {
    const h = mountWidgetKeyboard({
      focus: 7,
      layout: { mode: 'grid', grid: { columns: 5 } }
    })

    // Row 1 (index 7) -> ArrowUp goes to row 0 (index 2), does NOT enter widgets yet
    dispatchKey('ArrowUp')
    expect(h.focusZone.value).toBe('results')
    expect(h.boxOptions.focus).toBe(2)
    expect(h.enterFromResults).not.toHaveBeenCalled()

    // Row 0 (index 2 of 5 -> center fraction 2.5/5 = 0.5) -> ArrowUp enters widgets
    dispatchKey('ArrowUp')
    expect(h.focusZone.value).toBe('widgets')
    expect(h.enterFromResults).toHaveBeenCalledWith(0.5)
  })

  it('handles Enter (with IME + held-Enter guard), ⌘± resize, ⇧⌘↓/↑ page cycle, and ⌘K meta', () => {
    const h = mountWidgetKeyboard({ focus: 0 })
    dispatchKey('ArrowUp')
    expect(h.focusZone.value).toBe('widgets')

    // Held-Enter from another document (repeat without initial press) is swallowed
    const foreignRepeat = dispatchKey('Enter', { code: 'Enter', repeat: true })
    expect(foreignRepeat.defaultPrevented).toBe(true)
    expect(h.runPrimaryAction).not.toHaveBeenCalled()

    // IME composing Enter is left alone
    const composing = dispatchKey('Enter', { code: 'Enter', isComposing: true })
    expect(composing.defaultPrevented).toBe(false)
    expect(h.runPrimaryAction).not.toHaveBeenCalled()

    // Clean Enter invokes primaryAction
    const enter = dispatchKey('Enter', { code: 'Enter' })
    expect(enter.defaultPrevented).toBe(true)
    expect(h.runPrimaryAction).toHaveBeenCalledTimes(1)

    // ⌘+ / ⌘- and Ctrl+= / Ctrl+- resize span
    dispatchKey('=', { code: 'Equal', metaKey: true })
    expect(h.resizeFocusedCard).toHaveBeenLastCalledWith('widen')
    dispatchKey('-', { code: 'Minus', ctrlKey: true })
    expect(h.resizeFocusedCard).toHaveBeenLastCalledWith('shrink')

    // ⇧⌘↓ / Ctrl+Shift+↑ cycle pages
    dispatchKey('ArrowDown', { metaKey: true, shiftKey: true })
    expect(h.cycleFocusedCardPage).toHaveBeenLastCalledWith(1)
    dispatchKey('ArrowUp', { ctrlKey: true, shiftKey: true })
    expect(h.cycleFocusedCardPage).toHaveBeenLastCalledWith(-1)

    // ⌘K opens widget meta drawer once; held auto-repeats must not re-fire
    dispatchKey('k', { metaKey: true })
    dispatchKey('k', { metaKey: true, repeat: true })
    expect(h.openFocusedCardMeta).toHaveBeenCalledTimes(1)
  })

  it('does not let a custom widget item at res[0] steal keys while focusZone === widgets', () => {
    widgetHostKeyBridgeMock.publishWidgetHostKeyEvent.mockClear()
    const customWidgetItem = {
      id: 'custom-vue-widget',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: {
        mode: 'custom',
        custom: { type: 'vue', content: 'plugin::custom-card' },
        basic: { title: 'Custom Card' }
      }
    } as unknown as TuffItem
    const h = mountWidgetKeyboard({ items: [customWidgetItem], focus: 0 })
    h.focusZone.value = 'widgets'

    dispatchKey('Enter', { code: 'Enter' })
    expect(widgetHostKeyBridgeMock.publishWidgetHostKeyEvent).not.toHaveBeenCalled()
    expect(h.runPrimaryAction).toHaveBeenCalledTimes(1)
  })

  it('keeps ⌘1-⌘0 executing numbered results, passes printable chars with 0 drops, and steps Escape cleanly', async () => {
    const h = mountWidgetKeyboard({ focus: 0 })
    dispatchKey('ArrowUp')
    expect(h.focusZone.value).toBe('widgets')

    // Printable character is NOT prevented (0 dropped keystrokes)
    const charEvent = dispatchKey('s')
    expect(charEvent.defaultPrevented).toBe(false)

    // ⌘2 exits widget focus and executes result index 1
    const quick = dispatchKey('2', { metaKey: true })
    expect(quick.defaultPrevented).toBe(true)
    expect(h.focusZone.value).toBe('results')
    expect(h.boxOptions.focus).toBe(1)
    expect(h.handleExecute).toHaveBeenCalledWith(h.items.value[1])

    // Re-enter widgets and press Escape: first exits widgets, second hides CoreBox
    h.boxOptions.focus = 0
    dispatchKey('ArrowUp')
    expect(h.focusZone.value).toBe('widgets')

    dispatchKey('Escape')
    await Promise.resolve()
    await Promise.resolve()
    expect(h.focusZone.value).toBe('results')
    expect(h.handleExit).not.toHaveBeenCalled()

    dispatchKey('Escape')
    await Promise.resolve()
    await Promise.resolve()
    expect(h.handleExit).toHaveBeenCalledTimes(1)
  })

  it('enters widgets on ArrowDown when recommendations are empty', () => {
    const h = mountWidgetKeyboard({ items: [], focus: 0 })
    const down = dispatchKey('ArrowDown')
    expect(down.defaultPrevented).toBe(true)
    expect(h.focusZone.value).toBe('widgets')
  })
})

describe('useResize widgetRowHeight support', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    transportMock.send.mockReset()
    transportMock.send.mockResolvedValue(undefined)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 0)
    )
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
    document.body.innerHTML = '<div class="CoreBox" style="height: 56px"></div>'
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('expands empty recommendation state to fit widgetRowHeight and footer instead of collapsing to 56px', async () => {
    const results = ref<TuffItem[]>([])
    const widgetRowHeight = ref(92)
    const hasWidgetFooter = ref(false)
    const minWindowHeight = ref(0)

    const unmountResize = mountComposableHarness(() => {
      useResize({
        results: computed(() => results.value),
        activeActivations: ref(null),
        loading: ref(false),
        widgetRowHeight,
        hasWidgetFooter,
        minWindowHeight
      })
    })

    await nextTick()
    await vi.advanceTimersByTimeAsync(120)
    await vi.runOnlyPendingTimersAsync()

    // 56 header + 92 widget row + 10 safety padding = 158
    expect(transportMock.send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        height: 158,
        resultCount: 0,
        widgetRowHeight: 92
      })
    )

    // Entering widget focus shows the 44px footer -> 202px
    hasWidgetFooter.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(120)
    await vi.runOnlyPendingTimersAsync()
    expect(transportMock.send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        height: 202,
        widgetRowHeight: 92
      })
    )

    // Opening widget MetaDrawer enforces minWindowHeight
    minWindowHeight.value = 460
    await nextTick()
    await vi.advanceTimersByTimeAsync(120)
    await vi.runOnlyPendingTimersAsync()
    expect(transportMock.send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ height: 460 })
    )

    // Hiding widget row restores 56px collapsed height
    minWindowHeight.value = 0
    hasWidgetFooter.value = false
    widgetRowHeight.value = 0
    await nextTick()
    await vi.advanceTimersByTimeAsync(120)
    await vi.runOnlyPendingTimersAsync()
    expect(transportMock.send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ height: 56 })
    )

    unmountResize()
  })
})

describe('CoreBoxFooter & CoreBoxMetaDrawer widget modes', () => {
  it('displays widget title, primary action, page hint, and ⌘K Actions in CoreBoxFooter', async () => {
    const wrapper = mount(CoreBoxFooter, {
      props: {
        display: true,
        item: null,
        resultCount: 0,
        focusedWidget: {
          cardId: 'c1',
          title: 'World Clocks',
          icon: { type: 'class', value: 'i-ri-global-line' },
          primaryActionLabel: 'Copy Time',
          primaryActionDisabled: false,
          pageIndex: 0,
          pageCount: 3,
          pageHintLabel: 'Page 1/3'
        }
      }
    })
    await nextTick()

    expect(wrapper.get('.FooterTitle').text()).toBe('World Clocks')
    expect(wrapper.get('[data-footer-hint="primary"]').text()).toContain('Copy Time')
    expect(wrapper.get('[data-footer-hint="page"]').text()).toContain('Page 1/3')
    expect(wrapper.get('[data-footer-hint="meta"]').text()).toContain('⌘K')

    await wrapper.get('[data-footer-hint="primary"]').trigger('click')
    await wrapper.get('[data-footer-hint="page"]').trigger('click')
    await wrapper.get('[data-footer-hint="meta"]').trigger('click')

    expect(wrapper.emitted('primaryAction')).toHaveLength(1)
    expect(wrapper.emitted('cycleWidgetPage')).toHaveLength(1)
    expect(wrapper.emitted('openActions')).toHaveLength(1)

    wrapper.unmount()
  })

  it('renders widget, layout, and row sections in CoreBoxMetaDrawer and emits widget-execute', async () => {
    const widgetRequest: CoreBoxWidgetMetaRequest = {
      cardId: 'c1',
      widgetType: 'world-clocks',
      title: 'World Clocks',
      icon: { type: 'class', value: 'i-ri-global-line' },
      anchor: 'footer',
      snapshot: {
        cardId: 'c1',
        widgetType: 'world-clocks',
        status: 'ready',
        updatedAt: Date.now(),
        body: { kind: 'clocks', items: [] },
        primaryAction: {
          id: 'copy-city:tokyo',
          labelKey: 'corebox.widgets.actions.copyTime',
          label: 'Tokyo · 17:30'
        },
        actions: [
          {
            id: 'copy-city:london',
            labelKey: 'corebox.widgets.actions.copyTime',
            label: 'London · 08:30'
          },
          { id: 'refresh', labelKey: 'corebox.widgets.actions.refresh' }
        ]
      },
      canWiden: true,
      canShrink: false,
      shrinkDisabledReason: 'Already at minimum width',
      canMoveLeft: false,
      canMoveRight: true
    }

    const wrapper = mount(CoreBoxMetaDrawer, {
      props: {
        visible: true,
        request: null,
        widgetRequest,
        shouldAnimate: () => false
      }
    })
    await nextTick()

    const sectionTitles = wrapper.findAll('.MetaPanel-SectionTitle').map((node) => node.text())
    expect(sectionTitles).toEqual([
      'corebox.widgets.meta.sections.actions',
      'corebox.widgets.meta.sections.layout',
      'corebox.widgets.meta.sections.row'
    ])

    const items = wrapper.findAll('.MetaActionItem')
    // Both localized labelKey and distinct dynamic label (subtitle) must render for multi-item actions
    expect(items[0]?.text()).toContain('corebox.widgets.actions.copyTime')
    expect(items[0]?.text()).toContain('Tokyo · 17:30')
    expect(items[1]?.text()).toContain('corebox.widgets.actions.copyTime')
    expect(items[1]?.text()).toContain('London · 08:30')

    // Click Widen widget row
    const widenBtn = items.find((btn) => btn.text().includes('corebox.widgets.meta.widen'))
    expect(widenBtn).toBeDefined()
    await widenBtn!.trigger('click')
    expect(wrapper.emitted('widget-execute')?.[0]?.[0]).toEqual({
      cardId: 'c1',
      kind: 'layout',
      actionId: 'widen'
    })

    // Shrink button is disabled
    const shrinkBtn = items.find((btn) => btn.text().includes('corebox.widgets.meta.shrink'))
    expect(shrinkBtn?.attributes('aria-disabled')).toBe('true')

    // Click Manage widgets row
    const manageBtn = items.find((btn) => btn.text().includes('corebox.widgets.meta.manage'))
    await manageBtn!.trigger('click')
    expect(wrapper.emitted('widget-execute')?.[1]?.[0]).toEqual({
      cardId: 'c1',
      kind: 'row',
      actionId: 'manage'
    })

    wrapper.unmount()
  })
})
