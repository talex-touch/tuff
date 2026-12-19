// @vitest-environment jsdom
import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import { LAUNCHER_WIDGET_ROW_HEIGHT } from '@talex-touch/utils/core-box/launcher-widgets'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { LauncherWidgetEvents } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import {
  clearCoreBoxFooterFeedback,
  useCoreBoxFooterFeedback
} from '~/modules/box/meta-actions/footer-feedback'
import CoreBoxWidgetRow from './CoreBoxWidgetRow.vue'
import { resetCoreBoxWidgetsCache } from './useCoreBoxWidgets'

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<(payload?: unknown) => void>>(),
  send: vi.fn<(event: unknown, payload?: unknown) => Promise<unknown>>()
}))

function eventNameOf(event: unknown): string {
  return typeof event === 'string'
    ? event
    : ((event as { toEventName?: () => string } | null)?.toEventName?.() ?? String(event))
}

function emitTransport(event: unknown, payload?: unknown): void {
  const set = mocks.listeners.get(eventNameOf(event))
  if (!set) return
  for (const listener of set) {
    listener(payload)
  }
}

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    on: (event: unknown, listener: (payload?: unknown) => void) => {
      const name = eventNameOf(event)
      if (!mocks.listeners.has(name)) {
        mocks.listeners.set(name, new Set())
      }
      mocks.listeners.get(name)!.add(listener)
      return () => {
        mocks.listeners.get(name)?.delete(listener)
      }
    },
    send: mocks.send
  })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    te: () => true
  })
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

const appSettingMock = vi.hoisted(() => ({
  appSetting: null as unknown as { coreBox: { widgets: CoreBoxWidgetsSetting } }
}))

vi.mock('~/modules/storage/app-storage', async () => {
  const { reactive: vueReactive } = await vi.importActual<typeof import('vue')>('vue')
  appSettingMock.appSetting = vueReactive({
    coreBox: {
      widgets: {
        hidden: false,
        maskTitles: false,
        cards: []
      }
    }
  })
  return {
    appSetting: appSettingMock.appSetting
  }
})

function makeSnapshot(
  cardId: string,
  widgetType: string,
  overrides: Partial<LauncherWidgetSnapshot> = {}
): LauncherWidgetSnapshot {
  return {
    cardId,
    widgetType,
    status: 'ready',
    updatedAt: Date.now(),
    body: {
      kind: 'metric',
      value: '42',
      label: widgetType
    },
    primaryAction: {
      id: 'primary-op',
      labelKey: 'corebox.widgets.actions.refresh'
    },
    ...overrides
  }
}

function defaultCards(): CoreBoxWidgetsSetting {
  return {
    hidden: false,
    maskTitles: false,
    cards: [
      { id: 'c1', source: 'builtin', widgetType: 'world-clocks', span: 4 },
      { id: 'c2', source: 'builtin', widgetType: 'cpu-usage', span: 4 },
      { id: 'c3', source: 'builtin', widgetType: 'floating-notes', span: 4 }
    ]
  }
}

describe('CoreBoxWidgetRow & useCoreBoxWidgets', () => {
  beforeEach(() => {
    mocks.listeners.clear()
    mocks.send.mockReset()
    resetCoreBoxWidgetsCache()
    clearCoreBoxFooterFeedback()
    appSettingMock.appSetting.coreBox.widgets = reactive(defaultCards())

    mocks.send.mockImplementation(async (event, payload) => {
      const name = eventNameOf(event)
      if (name === CoreBoxEvents.ui.getVisibility.toEventName()) {
        return { visible: true }
      }
      if (name === LauncherWidgetEvents.listCatalog.toEventName()) {
        return []
      }
      if (name === LauncherWidgetEvents.subscribe.toEventName()) {
        const req = payload as { visible: boolean; activeCardIds: string[] }
        if (!req.visible) {
          return { snapshots: {}, generation: 1 }
        }
        return {
          generation: 2,
          snapshots: {
            c1: makeSnapshot('c1', 'world-clocks', { pageCount: 3, pageIndex: 0 }),
            c2: makeSnapshot('c2', 'cpu-usage'),
            c3: makeSnapshot('c3', 'floating-notes')
          }
        }
      }
      if (name === LauncherWidgetEvents.updateLayout.toEventName()) {
        return { ok: true, layout: appSettingMock.appSetting.coreBox.widgets }
      }
      if (name === LauncherWidgetEvents.invokeAction.toEventName()) {
        return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
      }
      return undefined
    })
  })

  afterEach(() => {
    clearCoreBoxFooterFeedback()
    resetCoreBoxWidgetsCache()
  })

  it('matches LAUNCHER_WIDGET_ROW_HEIGHT=92, subscribes on mount, and unsubscribes on native hide', async () => {
    expect(LAUNCHER_WIDGET_ROW_HEIGHT).toBe(92)
    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await flushPromises()

    expect(wrapper.findAll('.CoreBoxWidgetCard')).toHaveLength(3)
    const subscribeCalls = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(subscribeCalls.some(([, req]) => (req as { visible: boolean }).visible === true)).toBe(
      true
    )

    // Authoritative native hide must unsubscribe even while document.hidden is false.
    emitTransport(CoreBoxEvents.ui.trigger, { show: false })
    await nextTick()
    const afterHide = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(afterHide.at(-1)?.[1]).toEqual({ visible: false, activeCardIds: [] })

    // Native summon show re-subscribes cleanly.
    emitTransport(CoreBoxEvents.ui.summon, { show: true })
    await nextTick()
    const afterShow = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect((afterShow.at(-1)?.[1] as { visible: boolean }).visible).toBe(true)

    wrapper.unmount()
    const afterUnmount = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(afterUnmount.at(-1)?.[1]).toEqual({ visible: false, activeCardIds: [] })
  })

  it('does not subscribe on mount while hidden prewarmed CoreBox awaits getVisibility', async () => {
    let resolveVisibility: ((value: unknown) => void) | undefined
    mocks.send.mockImplementation(async (event, payload) => {
      const name = eventNameOf(event)
      if (name === CoreBoxEvents.ui.getVisibility.toEventName()) {
        return new Promise((resolve) => {
          resolveVisibility = resolve
        })
      }
      if (name === LauncherWidgetEvents.subscribe.toEventName()) {
        return { snapshots: {}, generation: 1 }
      }
      if (name === LauncherWidgetEvents.listCatalog.toEventName()) {
        return []
      }
      return payload
    })

    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await nextTick()

    // While getVisibility is pending (even with document.hidden === false), must NOT fire visible: true.
    expect(
      mocks.send.mock.calls.filter(
        ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
      )
    ).toHaveLength(0)

    // Resolving with visible: false keeps zero subscribe({ visible: true }) calls.
    resolveVisibility?.({ visible: false })
    await flushPromises()
    expect(
      mocks.send.mock.calls.filter(
        ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
      )
    ).toHaveLength(0)

    // Push says visible: true -> subscribes now.
    emitTransport(CoreBoxEvents.ui.trigger, { show: true })
    await nextTick()
    const subCalls = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(subCalls).toHaveLength(1)
    expect((subCalls[0]?.[1] as { visible: boolean }).visible).toBe(true)

    wrapper.unmount()
  })

  it('falls back to document visibility only when initial getVisibility rejects before any push', async () => {
    mocks.send.mockImplementation(async (event, payload) => {
      const name = eventNameOf(event)
      if (name === CoreBoxEvents.ui.getVisibility.toEventName()) {
        throw new Error('visibility rpc unavailable')
      }
      if (name === LauncherWidgetEvents.subscribe.toEventName()) {
        return { snapshots: {}, generation: 1 }
      }
      if (name === LauncherWidgetEvents.listCatalog.toEventName()) {
        return []
      }
      return payload
    })

    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await flushPromises()

    const subCalls = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(subCalls).toHaveLength(1)
    expect((subCalls[0]?.[1] as { visible: boolean }).visible).toBe(true)

    wrapper.unmount()
  })

  it('lets authoritative native push win over a late getVisibility reply', async () => {
    let resolveVisibility: ((value: unknown) => void) | undefined
    mocks.send.mockImplementation(async (event, payload) => {
      const name = eventNameOf(event)
      if (name === CoreBoxEvents.ui.getVisibility.toEventName()) {
        return new Promise((resolve) => {
          resolveVisibility = resolve
        })
      }
      if (name === LauncherWidgetEvents.subscribe.toEventName()) {
        return { snapshots: {}, generation: 1 }
      }
      if (name === LauncherWidgetEvents.listCatalog.toEventName()) {
        return []
      }
      return payload
    })

    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await nextTick()

    // Push says hidden before initial query resolves.
    emitTransport(CoreBoxEvents.ui.trigger, { show: false })
    await nextTick()

    // Stale reply claims visible: true — must be ignored.
    resolveVisibility?.({ visible: true })
    await flushPromises()

    const subscribeCalls = mocks.send.mock.calls.filter(
      ([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName()
    )
    expect(subscribeCalls).toHaveLength(0)

    wrapper.unmount()
  })

  it('ignores out-of-order snapshot pushes with older generation numbers', async () => {
    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await flushPromises()

    emitTransport(LauncherWidgetEvents.snapshotPush, {
      generation: 5,
      cardId: 'c2',
      snapshot: makeSnapshot('c2', 'cpu-usage', {
        body: { kind: 'metric', value: '88%', label: 'CPU' }
      })
    })
    await nextTick()
    expect(wrapper.text()).toContain('88%')

    // Older generation (3 < 5) must be discarded.
    emitTransport(LauncherWidgetEvents.snapshotPush, {
      generation: 3,
      cardId: 'c2',
      snapshot: makeSnapshot('c2', 'cpu-usage', {
        body: { kind: 'metric', value: '11%', label: 'CPU' }
      })
    })
    await nextTick()
    expect(wrapper.text()).toContain('88%')
    expect(wrapper.text()).not.toContain('11%')

    wrapper.unmount()
  })

  it('selects horizontally closest card on enterFromResults, clamps stepCard, and cycles pages', async () => {
    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await flushPromises()

    const exposed = wrapper.vm as unknown as {
      enterFromResults: (fraction?: number) => boolean
      stepCard: (delta: -1 | 1) => boolean
      cycleFocusedCardPage: (delta: -1 | 1) => void
      getFocusedCardId: () => string | null
    }

    // 3 equal 4-col cards: centers at 1/6 (~0.17), 0.5, 5/6 (~0.83)
    expect(exposed.enterFromResults(0.85)).toBe(true)
    expect(exposed.getFocusedCardId()).toBe('c3')

    // Clamps at right boundary
    exposed.stepCard(1)
    expect(exposed.getFocusedCardId()).toBe('c3')

    // Steps left twice to c1
    exposed.stepCard(-1)
    expect(exposed.getFocusedCardId()).toBe('c2')
    exposed.stepCard(-1)
    expect(exposed.getFocusedCardId()).toBe('c1')

    // Cycle page on c1 (pageCount = 3): 0 -> 1 -> 2 -> 0 (wrap back to 0 explicitly notifies main!)
    exposed.cycleFocusedCardPage(1)
    await nextTick()
    const subCall1 = mocks.send.mock.calls
      .filter(([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName())
      .at(-1)
    expect((subCall1?.[1] as { pageIndices?: Record<string, number> }).pageIndices).toEqual({
      c1: 1
    })

    exposed.cycleFocusedCardPage(1)
    await nextTick()
    exposed.cycleFocusedCardPage(1)
    await nextTick()
    const subCallWrap = mocks.send.mock.calls
      .filter(([ev]) => eventNameOf(ev) === LauncherWidgetEvents.subscribe.toEventName())
      .at(-1)
    expect((subCallWrap?.[1] as { pageIndices?: Record<string, number> }).pageIndices).toEqual({
      c1: 0
    })

    wrapper.unmount()
  })

  it('gives feedback when resize hits row-full boundary and invokes primaryAction', async () => {
    // 4 cards at 3 cols each -> row full (cannot widen any card)
    appSettingMock.appSetting.coreBox.widgets = reactive({
      hidden: false,
      maskTitles: false,
      cards: [
        { id: 'c1', source: 'builtin', widgetType: 'world-clocks', span: 3 },
        { id: 'c2', source: 'builtin', widgetType: 'cpu-usage', span: 3 },
        { id: 'c3', source: 'builtin', widgetType: 'memory-usage', span: 3 },
        { id: 'c4', source: 'builtin', widgetType: 'floating-notes', span: 3 }
      ]
    })

    const wrapper = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'widgets', shouldAnimate: () => false }
    })
    await flushPromises()

    const exposed = wrapper.vm as unknown as {
      resizeFocusedCard: (delta: 'widen' | 'shrink') => void
      runPrimaryAction: () => void
    }

    exposed.resizeFocusedCard('widen')
    await flushPromises()
    const feedback = useCoreBoxFooterFeedback()
    expect(feedback.value?.message).toBe('corebox.widgets.feedback.rowFull')
    expect(feedback.value?.tone).toBe('error')

    // Primary action runs invokeAction and posts success feedback
    exposed.runPrimaryAction()
    await flushPromises()
    expect(mocks.send).toHaveBeenCalledWith(
      LauncherWidgetEvents.invokeAction,
      expect.objectContaining({ cardId: 'c1', actionId: 'primary-op' })
    )
    expect(feedback.value?.message).toBe('corebox.widgets.feedback.copied')
    expect(feedback.value?.tone).toBe('success')

    wrapper.unmount()
  })

  it('never flashes unmasked privacy-sensitive titles after unmount -> enable maskTitles -> remount (CWE-524)', async () => {
    appSettingMock.appSetting.coreBox.widgets = reactive({
      hidden: false,
      maskTitles: false,
      cards: [
        { id: 'c-notes', source: 'builtin', widgetType: 'floating-notes', span: 4 },
        { id: 'c-ai', source: 'builtin', widgetType: 'ai-sessions', span: 4 },
        { id: 'c-agenda', source: 'builtin', widgetType: 'agenda', span: 4 }
      ]
    })

    let holdSubscribe = false
    let resolvePendingSubscribe: ((value: unknown) => void) | undefined
    let nextGeneration = 1

    mocks.send.mockImplementation(async (event, payload) => {
      const name = eventNameOf(event)
      if (name === CoreBoxEvents.ui.getVisibility.toEventName()) {
        return { visible: true }
      }
      if (name === LauncherWidgetEvents.listCatalog.toEventName()) {
        return []
      }
      if (name === LauncherWidgetEvents.subscribe.toEventName()) {
        const req = payload as { visible: boolean }
        if (!req.visible) {
          return { snapshots: {}, generation: nextGeneration }
        }
        if (holdSubscribe) {
          return new Promise((resolve) => {
            resolvePendingSubscribe = resolve
          })
        }
        const masked = appSettingMock.appSetting.coreBox.widgets.maskTitles === true
        nextGeneration += 1
        return {
          generation: nextGeneration,
          snapshots: {
            'c-notes': makeSnapshot('c-notes', 'floating-notes', {
              masked,
              body: {
                kind: 'list',
                items: [
                  {
                    id: 'n1',
                    title: masked ? '••••••' : 'Secret M&A Acquisition Plan',
                    ...(masked ? { maskedTitleKey: 'corebox.widgets.labels.maskedNote' } : {})
                  }
                ]
              }
            }),
            'c-ai': makeSnapshot('c-ai', 'ai-sessions', {
              masked,
              body: {
                kind: 'list',
                items: [
                  {
                    id: 's1',
                    title: masked ? '••••••' : 'Confidential HR Salary Review',
                    ...(masked ? { maskedTitleKey: 'corebox.widgets.labels.maskedSession' } : {})
                  }
                ]
              }
            }),
            'c-agenda': makeSnapshot('c-agenda', 'agenda', {
              masked,
              body: {
                kind: 'agenda',
                items: [
                  {
                    id: 'a1',
                    title: masked ? '••••••' : 'Private Board Compensation Call',
                    ...(masked ? { maskedTitleKey: 'corebox.widgets.labels.maskedMeeting' } : {}),
                    timeText: '14:00'
                  }
                ]
              }
            })
          }
        }
      }
      return undefined
    })

    // 1. Mount unmasked -> module cache records unmasked snapshots
    const firstMount = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await flushPromises()
    expect(firstMount.text()).toContain('Secret M&A Acquisition Plan')
    expect(firstMount.text()).toContain('Confidential HR Salary Review')
    expect(firstMount.text()).toContain('Private Board Compensation Call')

    // 2. Unmount widget row, enable maskTitles while unmounted, and hold next subscribe IPC reply
    firstMount.unmount()
    appSettingMock.appSetting.coreBox.widgets.maskTitles = true
    holdSubscribe = true

    // 3. Remount: Frame 0 (before subscribe resolves) MUST NOT flash any unmasked titles
    const remount = mount(CoreBoxWidgetRow, {
      props: { active: true, focusZone: 'results', shouldAnimate: () => false }
    })
    await nextTick()
    expect(remount.text()).not.toContain('Secret M&A Acquisition Plan')
    expect(remount.text()).not.toContain('Confidential HR Salary Review')
    expect(remount.text()).not.toContain('Private Board Compensation Call')

    // Flush getVisibility so subscribe is dispatched and held on resolvePendingSubscribe
    await flushPromises()
    expect(resolvePendingSubscribe).toBeDefined()
    expect(remount.text()).not.toContain('Secret M&A Acquisition Plan')

    // Stale unmasked push arriving while maskTitles=true must be dropped without poisoning generation
    emitTransport(LauncherWidgetEvents.snapshotPush, {
      generation: 99,
      cardId: 'c-notes',
      snapshot: makeSnapshot('c-notes', 'floating-notes', {
        masked: false,
        body: {
          kind: 'list',
          items: [{ id: 'n1', title: 'Secret M&A Acquisition Plan' }]
        }
      })
    })
    await nextTick()
    expect(remount.text()).not.toContain('Secret M&A Acquisition Plan')

    // 4. Masked subscribe reply resolves -> renders masked placeholders only
    nextGeneration += 1
    resolvePendingSubscribe?.({
      generation: nextGeneration,
      snapshots: {
        'c-notes': makeSnapshot('c-notes', 'floating-notes', {
          masked: true,
          body: {
            kind: 'list',
            items: [
              { id: 'n1', title: '••••••', maskedTitleKey: 'corebox.widgets.labels.maskedNote' }
            ]
          }
        })
      }
    })
    await flushPromises()
    expect(remount.text()).not.toContain('Secret M&A Acquisition Plan')
    expect(remount.text()).toContain('corebox.widgets.labels.maskedNote')

    // 5. Toggling maskTitles while mounted immediately clears reactive + module cache
    holdSubscribe = false
    appSettingMock.appSetting.coreBox.widgets.maskTitles = false
    await flushPromises()
    expect(remount.text()).toContain('Secret M&A Acquisition Plan')

    holdSubscribe = true
    appSettingMock.appSetting.coreBox.widgets.maskTitles = true
    await nextTick()
    expect(remount.text()).not.toContain('Secret M&A Acquisition Plan')
    expect(remount.text()).not.toContain('Confidential HR Salary Review')
    expect(remount.text()).not.toContain('Private Board Compensation Call')

    remount.unmount()
  })
})
