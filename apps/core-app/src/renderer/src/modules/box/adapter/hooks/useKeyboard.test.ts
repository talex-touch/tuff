// @vitest-environment jsdom
import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { IBoxOptions } from '..'
import type { Ref } from 'vue'
import type { Mock } from 'vitest'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { MetaOverlayEvents } from '@talex-touch/utils/transport/events/meta-overlay'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, ref } from 'vue'
import { BoxMode } from '..'
import { estimateFlowTargetsPanelHeight } from '../../meta-actions/meta-flow-page'
import { buildCoreBoxMetaShowRequest } from './meta-show-request'
import {
  clearCoreBoxAttachment,
  handleCoreBoxEscapeKey,
  hasCoreBoxAttachment,
  resolveQuickActionsItem,
  shouldForwardKey,
  useKeyboard
} from './useKeyboard'

const transportState = vi.hoisted(() => ({
  listeners: new Map<string, (payload?: unknown) => void>()
}))

// One stable transport: mounted consumers share its listeners and calls with the test harness.
const transportMock = vi.hoisted(() => ({
  send: vi.fn(
    (_event: unknown, _payload?: unknown): Promise<unknown> => Promise.resolve(undefined)
  ),
  on: vi.fn(
    (event: { toEventName: () => string }, listener: (payload?: unknown) => void): (() => void) => {
      const eventName = event.toEventName()
      transportState.listeners.set(eventName, listener)
      return () => {
        if (transportState.listeners.get(eventName) === listener) {
          transportState.listeners.delete(eventName)
        }
      }
    }
  )
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => transportMock
}))

const keyTransportMock = vi.hoisted(() => ({
  forwardKeyEvent: vi.fn(),
  getUIViewState: vi.fn(async () => ({ isActive: false, isFocused: false, isUIMode: false }))
}))

vi.mock('../transport/key-transport', () => ({
  createCoreBoxKeyTransport: () => keyTransportMock
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  getCurrentRendererPlatformState: () => ({
    platform: 'unknown',
    isMac: false,
    isWindows: false,
    isLinux: false
  })
}))

vi.mock('~/modules/plugin/widget-host-key-bridge', () => ({
  publishWidgetHostKeyEvent: vi.fn()
}))

vi.mock('~/utils/dev-log', () => ({ devLog: vi.fn() }))
const rendererLoggerMock = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn()
}))
vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => rendererLoggerMock
}))

// The ⌘1–⌘0 preference is read from this store on every press, so the mock is one mutable object:
// a test moves the value between presses without remounting the harness.
const appSettingMock = vi.hoisted(() => ({
  appSetting: { coreBox: {} as { quickSelectAction?: unknown } }
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: appSettingMock.appSetting
}))

beforeEach(() => {
  transportState.listeners.clear()
  transportMock.send.mockReset()
  transportMock.send.mockResolvedValue(undefined)
  transportMock.on.mockClear()
  rendererLoggerMock.error.mockClear()
  rendererLoggerMock.warn.mockClear()
})

function createFocusedItem(): TuffItem {
  return {
    id: 'stale-feature-entry',
    kind: 'feature',
    source: {
      id: 'plugin-features',
      type: 'plugin'
    },
    render: {
      basic: {
        title: '智能问答'
      }
    },
    meta: {
      pluginName: 'touch-intelligence',
      featureId: 'intelligence-ask'
    }
  } as TuffItem
}

function createActiveWidgetItem(): TuffItem {
  return {
    id: 'intelligence-widget',
    kind: 'feature',
    source: {
      id: 'plugin-features',
      type: 'plugin'
    },
    render: {
      mode: 'custom',
      custom: {
        type: 'vue',
        content: 'touch-intelligence::intelligence-ask',
        data: {
          status: 'ready',
          answer: 'Response succeeded with answer.'
        }
      },
      basic: {
        title: '智能问答：hello'
      }
    },
    actions: [
      {
        id: 'copy-answer',
        type: 'execute',
        label: '复制回答'
      }
    ],
    meta: {
      pluginName: 'touch-intelligence',
      featureId: 'intelligence-ask',
      status: 'ready',
      defaultAction: 'intelligence-action',
      actionId: 'copy-answer',
      payload: {
        prompt: 'hello',
        answer: 'Response succeeded with answer.'
      }
    }
  } as TuffItem
}

describe('shouldForwardKey', () => {
  function createKeyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
    return {
      key: 'd',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...overrides
    } as KeyboardEvent
  }

  it('keeps CoreBox Flow shortcuts in the host page instead of forwarding them to plugins', () => {
    expect(shouldForwardKey(createKeyEvent({ metaKey: true }), true)).toBe(false)
    expect(shouldForwardKey(createKeyEvent({ ctrlKey: true, shiftKey: true }), false)).toBe(false)
  })

  it('continues forwarding unrelated command shortcuts to the attached plugin view', () => {
    expect(shouldForwardKey(createKeyEvent({ key: 'x', metaKey: true }), true)).toBe(true)
  })
})

describe('resolveQuickActionsItem', () => {
  it('prefers the active plugin widget item over a stale focused result', () => {
    const activeWidget = createActiveWidgetItem()
    const activation: IProviderActivate = {
      id: 'plugin-features',
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        feature: activeWidget
      }
    }

    const resolved = resolveQuickActionsItem([createFocusedItem()], 0, [activation])

    expect(resolved).toBe(activeWidget)
    expect(resolved?.actions?.[0]?.id).toBe('copy-answer')
  })

  it('falls back to the focused result when no active plugin widget exists', () => {
    const focused = createFocusedItem()

    expect(resolveQuickActionsItem([focused], 0, null)).toBe(focused)
  })
})

describe('CoreBox attachment keyboard helpers', () => {
  it('treats clipboard images as attachments', () => {
    expect(
      hasCoreBoxAttachment(
        {
          mode: BoxMode.INPUT,
          file: { buffer: null, paths: [] }
        },
        {
          last: {
            type: 'image',
            content: 'data:image/png;base64,preview'
          }
        }
      )
    ).toBe(true)
  })

  it('does not treat absent visible clipboard content as an attachment', () => {
    expect(
      hasCoreBoxAttachment(
        {
          mode: BoxMode.INPUT,
          file: { buffer: null, paths: [] }
        },
        {}
      )
    ).toBe(false)
  })

  it('clears file mode back to plain input mode', () => {
    const boxOptions = {
      mode: BoxMode.FILE,
      file: { iconPath: '/tmp/a.png', paths: ['/tmp/a.png'] }
    }
    const clearClipboard = vi.fn()

    clearCoreBoxAttachment(boxOptions, clearClipboard)

    expect(clearClipboard).toHaveBeenCalledWith({ remember: true })
    expect(boxOptions.mode).toBe(BoxMode.INPUT)
    expect(boxOptions.file).toEqual({ buffer: null, paths: [] })
  })
})

function createEscapeEvent(): KeyboardEvent {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as KeyboardEvent
}

function createEscapeOptions(overrides?: {
  overlayVisible?: boolean
  searchVal?: Ref<string>
  clearClipboard?: Mock<(options?: { remember?: boolean }) => void>
}) {
  const event = createEscapeEvent()
  const isMetaOverlayVisible = vi.fn(async () => overrides?.overlayVisible === true)
  const hideMetaOverlay = vi.fn(async () => undefined)
  const clearClipboard =
    overrides?.clearClipboard ?? vi.fn<(options?: { remember?: boolean }) => void>()
  const handleExit = vi.fn(async () => undefined)
  const searchVal = overrides?.searchVal ?? ref('')

  return {
    event,
    isMetaOverlayVisible,
    hideMetaOverlay,
    boxOptions: {
      mode: BoxMode.INPUT,
      file: { buffer: null, paths: [] }
    },
    clipboardOptions: {
      last: {
        type: 'image',
        content: 'data:image/png;base64,preview'
      }
    },
    clearClipboard,
    activeCount: 0,
    handleExit,
    searchVal
  }
}

describe('handleCoreBoxEscapeKey', () => {
  it('closes MetaOverlay before clearing visible attachments', async () => {
    const options = createEscapeOptions({ overlayVisible: true })

    const result = await handleCoreBoxEscapeKey(options)

    expect(result).toBe('overlay')
    expect(options.event.preventDefault).toHaveBeenCalledTimes(1)
    expect(options.event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(options.isMetaOverlayVisible).toHaveBeenCalledTimes(1)
    expect(options.hideMetaOverlay).toHaveBeenCalledTimes(1)
    expect(options.clearClipboard).not.toHaveBeenCalled()
  })

  it('clears attachments after confirming MetaOverlay is not visible', async () => {
    const options = createEscapeOptions({ overlayVisible: false })

    const result = await handleCoreBoxEscapeKey(options)

    expect(result).toBe('attachment')
    expect(options.clearClipboard).toHaveBeenCalledWith({ remember: true })
    expect(options.handleExit).not.toHaveBeenCalled()
  })
})

type GridKeyboardHarness = {
  boxOptions: IBoxOptions
  select: Ref<number>
  searchVal: Ref<string>
  clipboardOptions: { last?: unknown }
  clearClipboard: Mock
  handleExit: Mock
  handleExecute: Mock
  scrollActiveItemIntoView: () => void
  cleanup: () => void
}

type ScrollbarStub = {
  getScrollInfo: () => { clientHeight: number; scrollTop: number }
  scrollTo: (x: number, y: number) => void
}

type GridKeyboardHarnessOptions = {
  searchVal?: Ref<string>
  clipboardOptions?: { last?: unknown }
  clearClipboard?: Mock
  handleExit?: Mock
  scrollbar?: Ref<ScrollbarStub | null>
  itemRefs?: Ref<Array<HTMLElement | null>>
}

let activeGridKeyboardHarness: GridKeyboardHarness | undefined

function createGridResults(): TuffItem[] {
  return Array.from({ length: 10 }, (_, index) => ({ id: `grid-result-${index}` }) as TuffItem)
}

function mountGridKeyboardHarness(
  focus: number,
  layout: NonNullable<IBoxOptions['layout']> = { mode: 'grid', grid: { columns: 5 } },
  activations: IProviderActivate[] | null = null,
  items: TuffItem[] = createGridResults(),
  options: GridKeyboardHarnessOptions = {}
): GridKeyboardHarness {
  const root = document.createElement('div')
  const boxOptions: IBoxOptions = {
    lastHidden: -1,
    mode: BoxMode.INPUT,
    focus,
    file: { buffer: null, paths: [] },
    data: {},
    layout
  }
  const results = ref(items)
  const select = ref(-1)
  const scrollbar = options.scrollbar ?? ref<ScrollbarStub | null>(null)
  const handleExecute = vi.fn()
  const searchVal = options.searchVal ?? ref('')
  const clipboardOptions = options.clipboardOptions ?? { last: undefined }
  const clearClipboard = options.clearClipboard ?? vi.fn()
  const handleExit = options.handleExit ?? vi.fn(async () => undefined)
  let scrollActiveItemIntoView: () => void = () => {}

  document.body.classList.add('core-box')
  document.body.appendChild(root)

  const app = createApp({
    setup() {
      const keyboard = useKeyboard(
        boxOptions,
        results,
        select,
        scrollbar,
        searchVal,
        handleExecute,
        handleExit,
        ref<HTMLInputElement | undefined>(undefined),
        clipboardOptions,
        clearClipboard,
        ref<IProviderActivate[] | null>(activations),
        vi.fn(),
        options.itemRefs ?? ref<Array<HTMLElement | null>>([])
      )
      scrollActiveItemIntoView = keyboard.scrollActiveItemIntoView
      return () => null
    }
  })
  app.mount(root)

  return {
    boxOptions,
    select,
    searchVal,
    clipboardOptions,
    clearClipboard,
    handleExit,
    handleExecute,
    scrollActiveItemIntoView: () => scrollActiveItemIntoView(),
    cleanup: () => {
      app.unmount()
      root.remove()
    }
  }
}

function dispatchGridKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  document.dispatchEvent(event)
  return event
}

async function dispatchGridKeyAndFlush(
  key: string,
  init: KeyboardEventInit = {}
): Promise<KeyboardEvent> {
  const event = dispatchGridKey(key, init)
  await Promise.resolve()
  await Promise.resolve()
  return event
}

function publishMetaOverlayPanelState(payload: unknown): void {
  const eventName = CoreBoxEvents.metaOverlay.panelState.toEventName()
  const listener = transportState.listeners.get(eventName)
  expect(listener, 'expected useKeyboard to subscribe to MetaOverlay panel state').toBeTypeOf(
    'function'
  )
  listener!(payload)
}

describe('useKeyboard MetaOverlay visibility cache', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    document.body.classList.remove('division-box')
    vi.unstubAllGlobals()
  })

  it('ignores the cached MetaOverlay visibility in a division-box Escape sequence', async () => {
    transportMock.send.mockResolvedValueOnce({ visible: true })
    document.body.classList.add('division-box')
    const query = ref('keep until the attachment is cleared')
    const clipboardOptions: { last?: unknown } = {
      last: { type: 'image', content: 'data:image/png;base64,preview' }
    }
    const clearClipboard = vi.fn(() => {
      clipboardOptions.last = undefined
    })
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, createGridResults(), {
      searchVal: query,
      clipboardOptions,
      clearClipboard
    })
    await Promise.resolve()

    await dispatchGridKeyAndFlush('Escape')

    expect(clipboardOptions.last).toBeUndefined()
    expect(query.value).toBe('keep until the attachment is cleared')

    await dispatchGridKeyAndFlush('Escape')

    expect(query.value).toBe('')
    expect(transportMock.send).not.toHaveBeenCalledWith(MetaOverlayEvents.ui.hide)
  })

  it('clears an attachment without awaiting initial visibility and retains the query', async () => {
    const initialVisibility = new Promise<unknown>(() => undefined)
    transportMock.send.mockImplementationOnce(() => initialVisibility)
    const query = ref('keep this query')
    const clipboardOptions = {
      last: { type: 'image', content: 'data:image/png;base64,preview' }
    }
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, createGridResults(), {
      searchVal: query,
      clipboardOptions
    })

    await dispatchGridKeyAndFlush('Escape')

    expect(transportMock.send).toHaveBeenCalledWith(MetaOverlayEvents.ui.isVisible)
    expect(transportMock.send).not.toHaveBeenCalledWith(MetaOverlayEvents.ui.hide)
    expect(activeGridKeyboardHarness.clearClipboard).toHaveBeenCalledWith({ remember: true })
    expect(query.value).toBe('keep this query')
  })

  it('hides a pushed-visible overlay before retaining, then clearing, the attachment', async () => {
    const clipboardOptions = {
      last: { type: 'image', content: 'data:image/png;base64,preview' }
    }
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, createGridResults(), {
      clipboardOptions
    })

    publishMetaOverlayPanelState({ visible: true, grown: false })
    await dispatchGridKeyAndFlush('Escape')

    expect(transportMock.send).toHaveBeenCalledWith(MetaOverlayEvents.ui.hide)
    expect(activeGridKeyboardHarness.clearClipboard).not.toHaveBeenCalled()
    expect(activeGridKeyboardHarness.clipboardOptions.last).toBe(clipboardOptions.last)

    publishMetaOverlayPanelState({ visible: false, grown: false })
    await dispatchGridKeyAndFlush('Escape')

    expect(activeGridKeyboardHarness.clearClipboard).toHaveBeenCalledWith({ remember: true })
  })

  it('keeps a valid visibility push authoritative over a late initial reply', async () => {
    let resolveInitialVisibility: ((value: unknown) => void) | undefined
    const initialVisibility = new Promise<unknown>((resolve) => {
      resolveInitialVisibility = resolve
    })
    transportMock.send.mockImplementationOnce(() => initialVisibility)
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, createGridResults(), {
      clipboardOptions: {
        last: { type: 'image', content: 'data:image/png;base64,preview' }
      }
    })

    publishMetaOverlayPanelState({ visible: true, grown: false })
    resolveInitialVisibility?.({ visible: false })
    await Promise.resolve()
    await dispatchGridKeyAndFlush('Escape')

    expect(transportMock.send).toHaveBeenCalledWith(MetaOverlayEvents.ui.hide)
    expect(activeGridKeyboardHarness.clearClipboard).not.toHaveBeenCalled()
  })
})

describe('useKeyboard grid navigation', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    vi.unstubAllGlobals()
  })

  it.each([
    { key: 'ArrowDown', focus: 2, expectedFocus: 7 },
    { key: 'ArrowRight', focus: 6, expectedFocus: 7 },
    { key: 'ArrowUp', focus: 7, expectedFocus: 2 },
    { key: 'ArrowLeft', focus: 7, expectedFocus: 6 }
  ])('moves focus with plain $key in the five-column grid', ({ key, focus, expectedFocus }) => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(focus)

    const event = dispatchGridKey(key)

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(expectedFocus)
    expect(event.defaultPrevented).toBe(true)
  })

  it('uses five columns for a single intelligence recommendation section', () => {
    const itemIds = createGridResults().map((item) => item.id)
    activeGridKeyboardHarness = mountGridKeyboardHarness(4, {
      mode: 'grid',
      grid: { columns: 8 },
      sections: [
        {
          id: 'intelligence-recommendations',
          layout: 'grid',
          itemIds,
          meta: { intelligence: true }
        }
      ]
    })

    const downEvent = dispatchGridKey('ArrowDown')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(9)
    expect(downEvent.defaultPrevented).toBe(true)

    const upEvent = dispatchGridKey('ArrowUp')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(4)
    expect(upEvent.defaultPrevented).toBe(true)
  })
})

function createUIModeActivation(): IProviderActivate {
  return { id: 'plugin-features', hideResults: true }
}

describe('useKeyboard plugin UI-mode arrow forwarding', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    keyTransportMock.forwardKeyEvent.mockClear()
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    vi.unstubAllGlobals()
  })

  it.each([
    { name: '⌘+ArrowRight', key: 'ArrowRight', init: { metaKey: true }, modifier: 'metaKey' },
    { name: 'Ctrl+ArrowLeft', key: 'ArrowLeft', init: { ctrlKey: true }, modifier: 'ctrlKey' }
  ])('forwards $name to the attached plugin view', ({ key, init, modifier }) => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, [createUIModeActivation()])
    const event = dispatchGridKey(key, init)

    expect(event.defaultPrevented).toBe(true)
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledTimes(1)
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledWith(
      expect.objectContaining({ key, [modifier]: true })
    )
  })
})

describe('useKeyboard detached DivisionBox arrow forwarding', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    keyTransportMock.forwardKeyEvent.mockClear()
    document.body.classList.add('division-box')
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    document.body.classList.remove('division-box')
    vi.unstubAllGlobals()
  })

  it('forwards ⌘+ArrowLeft from a detached DivisionBox window even with no activations', () => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(0)

    const event = dispatchGridKey('ArrowLeft', { metaKey: true })

    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledTimes(1)
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'ArrowLeft', metaKey: true })
    )
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves ⌘+ArrowLeft to the host input once the DivisionBox body class is removed', () => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(0)
    document.body.classList.remove('division-box')

    const event = dispatchGridKey('ArrowLeft', { metaKey: true })

    expect(keyTransportMock.forwardKeyEvent).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })
})

describe('useKeyboard detached DivisionBox result keys', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    keyTransportMock.forwardKeyEvent.mockClear()
    document.body.classList.add('division-box')
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    document.body.classList.remove('division-box')
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'Enter', init: {} },
    { name: '⌘+Enter', init: { metaKey: true } },
    { name: 'Ctrl+Enter', init: { ctrlKey: true } }
  ])('routes $name to the plugin view instead of executing the focused result', ({ init }) => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(0)
    const harness = activeGridKeyboardHarness

    const event = dispatchGridKey('Enter', init)

    expect(harness.handleExecute).not.toHaveBeenCalled()
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledTimes(1)
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'Enter', ...init })
    )
    expect(event.defaultPrevented).toBe(true)
  })

  it('keeps Enter on the host result path once the DivisionBox body class is removed', () => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(0)
    const harness = activeGridKeyboardHarness
    document.body.classList.remove('division-box')

    dispatchGridKey('Enter')

    expect(keyTransportMock.forwardKeyEvent).not.toHaveBeenCalled()
    expect(harness.handleExecute).toHaveBeenCalledTimes(1)
  })
})

type ActionKeyHarness = {
  boxOptions: IBoxOptions
  handleExecute: Mock
  dispatched: Array<{ actionId: string; item: TuffItem }>
  cleanup: () => void
}

let activeActionKeyHarness: ActionKeyHarness | undefined

const ACTION_FILE_ITEM = {
  id: '/Users/me/report.pdf',
  kind: 'file',
  source: { type: 'file', id: 'file-provider', name: 'Files' },
  render: { mode: 'default', basic: { title: 'report.pdf' } },
  actions: [
    { id: 'open-file', type: 'open', label: 'Open', primary: true, payload: { path: '/x' } },
    { id: 'file-copy-path', type: 'copy', label: 'Copy Path', payload: { text: '/x' } }
  ],
  meta: { file: { path: '/Users/me/report.pdf' } }
} as TuffItem

const ACTION_APP_ITEM = {
  id: 'com.apple.Safari',
  kind: 'app',
  source: { type: 'application', id: 'app-provider', name: 'Applications' },
  render: { mode: 'default', basic: { title: 'Safari' } },
  actions: [{ id: 'open-app', type: 'open', label: 'Open', primary: true, payload: {} }],
  meta: { app: { path: '/Applications/Safari.app' } }
} as TuffItem

const ACTION_PREVIEW_ITEM = {
  id: 'preview-1',
  kind: 'preview',
  source: { type: 'system', id: 'preview-provider', name: 'Preview' },
  render: { mode: 'default', basic: { title: '2 + 2 = 4' } },
  actions: [{ id: 'preview-copy-primary', type: 'copy', label: '复制结果', payload: {} }]
} as TuffItem

function mountActionKeyHarness(
  results: TuffItem[],
  activations: IProviderActivate[] | null = null
): ActionKeyHarness {
  const dispatched: ActionKeyHarness['dispatched'] = []
  const onAction = (event: Event): void => {
    dispatched.push((event as CustomEvent<{ actionId: string; item: TuffItem }>).detail)
  }
  window.addEventListener('corebox:meta-action', onAction)
  const harness = mountGridKeyboardHarness(0, undefined, activations, results)

  return {
    ...harness,
    dispatched,
    cleanup: () => {
      harness.cleanup()
      window.removeEventListener('corebox:meta-action', onAction)
    }
  }
}

/** The test platform is non-mac (see the renderer-platform mock), so Ctrl is the command key. */
function pressActionKey(code: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    code,
    key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
    ctrlKey: true,
    ...init
  })
  document.dispatchEvent(event)
  return event
}

describe('useKeyboard ⌘K request', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    transportMock.send.mockClear()
  })

  afterEach(() => {
    activeActionKeyHarness?.cleanup()
    activeActionKeyHarness = undefined
    document.body.classList.remove('core-box')
    document.querySelectorAll('.CoreBoxFooter-Sticky').forEach((element) => element.remove())
    vi.unstubAllGlobals()
  })

  function lastShowRequest(): Record<string, unknown> {
    const call = transportMock.send.mock.calls.at(-1)
    expect(call, 'expected ⌘K to ask main to show the panel').toBeDefined()
    return call![1] as Record<string, unknown>
  }

  it('anchors above a displayed footer and says how tall the panel needs to be', () => {
    const footer = document.createElement('div')
    footer.className = 'CoreBoxFooter CoreBoxFooter-Sticky display'
    document.body.appendChild(footer)
    activeActionKeyHarness = mountActionKeyHarness([ACTION_APP_ITEM])

    const event = pressActionKey('KeyK')

    expect(event.defaultPrevented).toBe(true)
    const request = lastShowRequest()
    expect(request.anchor).toBe('footer')
    // Seven rows in four sections, three titled.
    expect(request.desiredPanelHeight).toBe(400)
    expect((request.builtinActions as Array<{ id: string }>).map((action) => action.id)).toEqual([
      '__corebox_primary__',
      'reveal-in-finder',
      'app-bind-shortcut',
      'copy-title',
      'toggle-pin',
      'flow-transfer',
      'open-settings'
    ])
    expect((request.itemActions as Array<{ id: string }>).map((action) => action.id)).toEqual([
      'open-app'
    ])
  })

  it('drops to the window corner when no footer is shown', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_APP_ITEM])

    pressActionKey('KeyK')

    expect(lastShowRequest().anchor).toBe('corner')
  })

  it('drops to the corner in plugin UI mode even if a footer element lingers', () => {
    const footer = document.createElement('div')
    footer.className = 'CoreBoxFooter-Sticky display'
    document.body.appendChild(footer)
    activeActionKeyHarness = mountActionKeyHarness([ACTION_APP_ITEM], [createUIModeActivation()])

    pressActionKey('KeyK')

    expect(lastShowRequest().anchor).toBe('corner')
  })

  it('asks for nothing in a DivisionBox, which has no ⌘K card of its own', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_APP_ITEM])
    transportMock.send.mockClear()
    document.body.classList.add('division-box')

    try {
      const event = pressActionKey('KeyK')

      expect(event.defaultPrevented).toBe(true)
      expect(transportMock.send).not.toHaveBeenCalled()
    } finally {
      document.body.classList.remove('division-box')
    }
  })
})

describe('buildCoreBoxMetaShowRequest Flow page', () => {
  const targets = [
    {
      id: 'system-info',
      fullId: 'quickops.system-info',
      name: 'QuickOps System Info',
      pluginId: 'quickops',
      supportedTypes: ['json' as const],
      hasFlowHandler: true,
      isEnabled: true
    },
    {
      id: 'stop-all',
      fullId: 'quickops.stop-all',
      name: 'QuickOps Stop All Sessions',
      pluginId: 'quickops',
      supportedTypes: ['json' as const],
      hasFlowHandler: true,
      isEnabled: true
    },
    {
      id: 'airdrop',
      fullId: 'system-share.airdrop',
      name: 'AirDrop',
      pluginId: 'system-share',
      supportedTypes: ['json' as const],
      hasFlowHandler: true,
      isEnabled: true
    }
  ]

  it('opens on the Flow page, sized for the targets rather than the action list', () => {
    const request = buildCoreBoxMetaShowRequest(ACTION_APP_ITEM, {
      footerShown: true,
      page: 'flow',
      flowTargets: targets
    })

    expect(request).toMatchObject({ page: 'flow', anchor: 'footer', flowTargets: targets })
    // Three rows in two titled sections.
    expect(request.desiredPanelHeight).toBe(estimateFlowTargetsPanelHeight(targets))
    expect(request.desiredPanelHeight).toBe(40 + (6 * 2 + 3 * 32 + 2 * 24 + 4) + 40)
    // The actions still ride along: the card can show them if it ever goes back.
    expect(request.builtinActions.length).toBeGreaterThan(0)
  })

  it('sizes a Flow page with no targets for one row, and leaves the action list as it was', () => {
    const empty = buildCoreBoxMetaShowRequest(ACTION_APP_ITEM, {
      footerShown: false,
      page: 'flow',
      flowTargets: []
    })
    expect(empty).toMatchObject({ page: 'flow', anchor: 'corner', flowTargets: [] })
    expect(empty.desiredPanelHeight).toBe(40 + (6 * 2 + 32) + 40)

    const actions = buildCoreBoxMetaShowRequest(ACTION_APP_ITEM, { footerShown: false })
    expect(actions.page).toBeUndefined()
    expect(actions.flowTargets).toBeUndefined()
    // Seven rows in four sections, three titled, as the ⌘K request above.
    expect(actions.desiredPanelHeight).toBe(400)
  })
})

describe('useKeyboard action shortcuts on the selected result', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    keyTransportMock.forwardKeyEvent.mockClear()
  })

  afterEach(() => {
    activeActionKeyHarness?.cleanup()
    activeActionKeyHarness = undefined
    document.body.classList.remove('core-box')
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'Mod⇧C copies the path', code: 'KeyC', init: { shiftKey: true }, id: 'file-copy-path' },
    { name: 'Mod⌥C copies the name', code: 'KeyC', init: { altKey: true }, id: 'copy-title' },
    { name: 'ModO reveals it', code: 'KeyO', init: {}, id: 'reveal-in-finder' },
    // Off macOS pin adds Shift: a Chinese IME takes Ctrl+. for punctuation width.
    { name: 'Ctrl+Shift+. pins it', code: 'Period', init: { shiftKey: true }, id: 'toggle-pin' },
    { name: 'Mod↵ runs the secondary', code: 'Enter', init: {}, id: 'reveal-in-finder' }
  ])('$name without opening the panel', ({ code, init, id }) => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])
    const harness = activeActionKeyHarness

    const event = pressActionKey(code, init)

    expect(event.defaultPrevented).toBe(true)
    expect(harness.dispatched).toEqual([{ actionId: id, item: ACTION_FILE_ITEM }])
    expect(harness.handleExecute).not.toHaveBeenCalled()
  })

  it('matches the physical key, so Option rewriting the character changes nothing', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    pressActionKey('KeyC', { altKey: true, key: 'ç' })

    expect(activeActionKeyHarness.dispatched.map((detail) => detail.actionId)).toEqual([
      'copy-title'
    ])
  })

  it('does not respond to, or swallow, a key that does not apply to the item', () => {
    // An app has no path to copy.
    activeActionKeyHarness = mountActionKeyHarness([ACTION_APP_ITEM])

    const event = pressActionKey('KeyC', { shiftKey: true })

    expect(event.defaultPrevented).toBe(false)
    expect(activeActionKeyHarness.dispatched).toEqual([])
  })

  it('lets Mod↵ fall through to the ordinary Enter path when there is no secondary', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_PREVIEW_ITEM])

    pressActionKey('Enter')

    expect(activeActionKeyHarness.dispatched).toEqual([])
    expect(activeActionKeyHarness.handleExecute).toHaveBeenCalledExactlyOnceWith(
      ACTION_PREVIEW_ITEM
    )
  })

  it('leaves keys to the IME while it composes', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    const event = pressActionKey('KeyO', { isComposing: true })

    expect(event.defaultPrevented).toBe(false)
    expect(activeActionKeyHarness.dispatched).toEqual([])
  })

  it('runs once for a held chord, swallowing the auto-repeats', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    pressActionKey('Period', { shiftKey: true })
    const repeat = pressActionKey('Period', { shiftKey: true, repeat: true })

    expect(repeat.defaultPrevented).toBe(true)
    expect(activeActionKeyHarness.dispatched).toHaveLength(1)
  })

  it('leaves Ctrl+. alone off macOS, where it belongs to the IME', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    const event = pressActionKey('Period')

    expect(event.defaultPrevented).toBe(false)
    expect(activeActionKeyHarness.dispatched).toEqual([])
  })

  it('keeps forwarding to an attached plugin view in UI mode', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM], [createUIModeActivation()])

    pressActionKey('KeyC', { altKey: true })

    expect(activeActionKeyHarness.dispatched).toEqual([])
    expect(keyTransportMock.forwardKeyEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'KeyC', ctrlKey: true, altKey: true })
    )
  })

  it('leaves Mod⇧D to the existing Flow shortcut', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])
    const flowListener = vi.fn()
    window.addEventListener('corebox:flow-item', flowListener)

    try {
      pressActionKey('KeyD', { shiftKey: true, key: 'D' })

      expect(activeActionKeyHarness.dispatched).toEqual([])
      expect(flowListener).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('corebox:flow-item', flowListener)
    }
  })
})

/**
 * An Enter held on a ⌘K row. The panel runs the row, main hides it and hands focus back to
 * CoreBox, and the key is still down: its auto-repeats arrive here, and used to run the selected
 * result as well — opening the file whose path the user had only copied.
 */
describe('useKeyboard Enter held over from the ⌘K panel', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    keyTransportMock.forwardKeyEvent.mockClear()
  })

  afterEach(() => {
    activeActionKeyHarness?.cleanup()
    activeActionKeyHarness = undefined
    document.body.classList.remove('core-box')
    vi.unstubAllGlobals()
  })

  function pressEnter(init: KeyboardEventInit = {}): KeyboardEvent {
    return dispatchGridKey('Enter', { code: 'Enter', ...init })
  }

  it('swallows the auto-repeats of an Enter pressed in another document', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    const repeat = pressEnter({ repeat: true })

    expect(repeat.defaultPrevented).toBe(true)
    expect(activeActionKeyHarness.handleExecute).not.toHaveBeenCalled()

    // The next real press is the user's again.
    pressEnter()
    expect(activeActionKeyHarness.handleExecute).toHaveBeenCalledExactlyOnceWith(ACTION_FILE_ITEM)
  })

  it('leaves a press that began here to repeat as before', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    pressEnter()
    pressEnter({ repeat: true })

    expect(activeActionKeyHarness.handleExecute).toHaveBeenCalledTimes(2)
  })

  it('leaves the Enter an IME commits with to the IME', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])

    // A fresh press, so not the guard's: it neither runs the result nor is taken from the IME.
    const composing = pressEnter({ isComposing: true })

    expect(composing.defaultPrevented).toBe(false)
    expect(activeActionKeyHarness.handleExecute).not.toHaveBeenCalled()
  })

  it.each(['blur', 'focus'])('forgets a press once the window sees %s', (type) => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])
    pressEnter()

    // Focus moved to the panel, so the keyup went there; main then hands focus back.
    window.dispatchEvent(new Event(type))
    pressEnter({ repeat: true })

    expect(activeActionKeyHarness.handleExecute).toHaveBeenCalledTimes(1)
  })

  it('forgets a press on its keyup', () => {
    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM])
    pressEnter()
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter' }))

    pressEnter({ repeat: true })

    expect(activeActionKeyHarness.handleExecute).toHaveBeenCalledTimes(1)
  })

  it('stops a held Mod↵ too, and never forwards the repeats to a plugin view', () => {
    // No secondary: Mod↵ would fall through to the plain Enter path.
    activeActionKeyHarness = mountActionKeyHarness([ACTION_PREVIEW_ITEM])
    pressEnter({ ctrlKey: true, repeat: true })
    expect(activeActionKeyHarness.handleExecute).not.toHaveBeenCalled()
    activeActionKeyHarness.cleanup()

    activeActionKeyHarness = mountActionKeyHarness([ACTION_FILE_ITEM], [createUIModeActivation()])
    const repeat = pressEnter({ repeat: true })
    expect(repeat.defaultPrevented).toBe(true)
    expect(keyTransportMock.forwardKeyEvent).not.toHaveBeenCalled()
  })
})

/**
 * ⌘1–⌘0 on the numbered result. `execute` — the preference's default, and what the digits did
 * before the preference existed — runs the row; `locate` only moves the selection onto it.
 */
describe('useKeyboard ⌘1–⌘0 quick select', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    appSettingMock.appSetting.coreBox.quickSelectAction = 'execute'
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    delete appSettingMock.appSetting.coreBox.quickSelectAction
    vi.unstubAllGlobals()
  })

  function pressQuickSelect(key: string): KeyboardEvent {
    return dispatchGridKey(key, { metaKey: true })
  }

  it('runs the numbered result and hands it over already selected', () => {
    const items = createGridResults()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, items)
    const harness = activeGridKeyboardHarness
    // What the executor sees while it runs: a provider that records history or usage reads this.
    let selectedAtExecute = -1
    harness.handleExecute.mockImplementation(() => {
      selectedAtExecute = harness.select.value
    })

    const event = pressQuickSelect('5')

    expect(harness.boxOptions.focus).toBe(4)
    expect(harness.handleExecute).toHaveBeenCalledExactlyOnceWith(items[4])
    expect(selectedAtExecute).toBe(4)
    expect(event.defaultPrevented).toBe(true)
  })

  it('only moves the selection when the preference is locate', () => {
    appSettingMock.appSetting.coreBox.quickSelectAction = 'locate'
    const items = createGridResults()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, items)

    const event = pressQuickSelect('3')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(2)
    expect(activeGridKeyboardHarness.handleExecute).not.toHaveBeenCalled()
    // Located, not ignored: the digit still belongs to CoreBox, not to the input.
    expect(event.defaultPrevented).toBe(true)
  })

  it('reads the preference again on the next press, so a settings change needs no restart', () => {
    appSettingMock.appSetting.coreBox.quickSelectAction = 'locate'
    const items = createGridResults()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, items)

    pressQuickSelect('2')
    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(1)
    expect(activeGridKeyboardHarness.handleExecute).not.toHaveBeenCalled()

    appSettingMock.appSetting.coreBox.quickSelectAction = 'execute'
    pressQuickSelect('4')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(3)
    expect(activeGridKeyboardHarness.handleExecute).toHaveBeenCalledExactlyOnceWith(items[3])
  })

  it('maps ⌘0 onto the tenth result', () => {
    const items = createGridResults()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, items)

    pressQuickSelect('0')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(9)
    expect(activeGridKeyboardHarness.handleExecute).toHaveBeenCalledExactlyOnceWith(items[9])
  })

  it('leaves the key alone when the box holds fewer results than the number names', () => {
    activeGridKeyboardHarness = mountGridKeyboardHarness(
      0,
      undefined,
      null,
      createGridResults().slice(0, 3)
    )

    const event = pressQuickSelect('7')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(0)
    expect(activeGridKeyboardHarness.handleExecute).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  // What an existing install does: the config predates the preference, and the read site has to
  // keep the digits running the row rather than silently stopping at the selection.
  it.each([
    { name: 'a config written before the preference existed', value: undefined },
    { name: 'a value the settings never offer', value: 'highlight' }
  ])('still runs the row for $name', ({ value }) => {
    if (value === undefined) {
      delete appSettingMock.appSetting.coreBox.quickSelectAction
    } else {
      appSettingMock.appSetting.coreBox.quickSelectAction = value
    }
    const items = createGridResults()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, items)

    pressQuickSelect('2')

    expect(activeGridKeyboardHarness.boxOptions.focus).toBe(1)
    expect(activeGridKeyboardHarness.handleExecute).toHaveBeenCalledExactlyOnceWith(items[1])
  })
})

describe('useKeyboard focus scroll', () => {
  // A full-height CoreBox window is 600px: the 56px header, then the results viewport, whose last
  // 44px the sticky footer covers.
  const HEADER_HEIGHT = 56
  const FOOTER_HEIGHT = 44
  const FULL_VIEWPORT_HEIGHT = 600 - HEADER_HEIGHT
  const ROW_HEIGHT = 52
  // The first recommendation row below an empty habitual section (its title, the ghost grid and
  // the guidance line) and the proposed section's title: where the real list stopped.
  const FIRST_ROW_OFFSET = 183

  let frames: FrameRequestCallback[] = []
  let viewportHeight = FULL_VIEWPORT_HEIGHT
  let rowOffset = FIRST_ROW_OFFSET
  let scrollTop = 0
  const scrollTo = vi.fn((_x: number, y: number) => {
    scrollTop = y
  })

  function rect(top: number, height: number): DOMRect {
    return {
      x: 0,
      y: top,
      top,
      bottom: top + height,
      left: 0,
      right: 720,
      width: 720,
      height,
      toJSON: () => ({})
    } as DOMRect
  }

  /** The focused row inside TxScroll's native viewport, laid out against `viewportHeight`. */
  function mountScrollHarness(
    options: GridKeyboardHarnessOptions = {},
    focus = 0
  ): GridKeyboardHarness {
    const scrollArea = document.createElement('div')
    scrollArea.className = 'scroll-area'
    const viewport = document.createElement('div')
    viewport.className = 'tx-scroll__native'
    viewport.getBoundingClientRect = () => rect(HEADER_HEIGHT, viewportHeight)
    const row = document.createElement('div')
    row.getBoundingClientRect = () => rect(HEADER_HEIGHT + rowOffset - scrollTop, ROW_HEIGHT)
    viewport.appendChild(row)
    scrollArea.appendChild(viewport)
    const footer = document.createElement('div')
    footer.className = 'CoreBoxFooter-Sticky'
    footer.getBoundingClientRect = () =>
      rect(HEADER_HEIGHT + viewportHeight - FOOTER_HEIGHT, FOOTER_HEIGHT)
    document.body.append(scrollArea, footer)

    return mountGridKeyboardHarness(focus, undefined, null, createGridResults(), {
      ...options,
      scrollbar: ref<ScrollbarStub | null>({
        getScrollInfo: () => ({ clientHeight: viewportHeight, scrollTop }),
        scrollTo
      }),
      itemRefs: ref<Array<HTMLElement | null>>([...Array.from({ length: focus }, () => null), row])
    })
  }

  function flushFrames(): void {
    for (const callback of frames.splice(0)) callback(performance.now())
  }

  beforeEach(() => {
    frames = []
    viewportHeight = FULL_VIEWPORT_HEIGHT
    rowOffset = FIRST_ROW_OFFSET
    scrollTop = 0
    scrollTo.mockClear()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback)
    )
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('brings a row below the fold up to just above the footer', () => {
    rowOffset = 560
    activeGridKeyboardHarness = mountScrollHarness()

    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()

    // The row's bottom (612) at the bottom of what the footer leaves (500).
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 112)
  })

  it('brings a row above the viewport down to its top', () => {
    rowOffset = 100
    scrollTop = 300
    activeGridKeyboardHarness = mountScrollHarness({}, 4)

    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 100)
  })

  it('scrolls back to the top when focus returns to row 0, bringing the sections above it', () => {
    // Arrowing back up a scrolled list: row 0 is above the viewport, and above row 0 are only the
    // section titles and the habitual guidance, none of which can take focus.
    scrollTop = 300
    activeGridKeyboardHarness = mountScrollHarness()

    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it.each([
    { name: 'still collapsed to its header', height: 0 },
    { name: 'still growing, shorter than the row', height: FOOTER_HEIGHT + ROW_HEIGHT - 1 }
  ])('leaves the list alone in a window $name', ({ height }) => {
    viewportHeight = height
    activeGridKeyboardHarness = mountScrollHarness()

    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('keeps the list at its top when the window grows around rows already rendered', () => {
    // The rows land while the window is still at its header's height; the next scroll (a key, the
    // grid's re-wrap pass) comes once it has grown.
    viewportHeight = 0
    activeGridKeyboardHarness = mountScrollHarness()
    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()
    viewportHeight = FULL_VIEWPORT_HEIGHT
    activeGridKeyboardHarness.scrollActiveItemIntoView()
    flushFrames()

    // Measured against the collapsed viewport, the first scroll went to 234, the row's bottom at
    // the top edge, and the second found the row above the top and aligned it there: 183, the row
    // first in view and every section above it scrolled away.
    expect(scrollTo).not.toHaveBeenCalled()
    expect(scrollTop).toBe(0)
  })

  it('does not scroll for the Escape that clears an attachment in a collapsed window', async () => {
    viewportHeight = 0
    activeGridKeyboardHarness = mountScrollHarness({
      clipboardOptions: { last: { type: 'text', content: 'copied text' } }
    })

    dispatchGridKey('Escape')
    // The scroll is scheduled once the Escape sequence it awaits has run.
    await new Promise((resolve) => setTimeout(resolve, 0))
    flushFrames()

    expect(activeGridKeyboardHarness.clearClipboard).toHaveBeenCalledWith({ remember: true })
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

describe('useKeyboard footer control focus and activation', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
  })

  afterEach(() => {
    activeGridKeyboardHarness?.cleanup()
    activeGridKeyboardHarness = undefined
    document.body.classList.remove('core-box')
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  function mountVisibleFooter(options: { errorFeedback?: boolean } = {}): HTMLButtonElement {
    const footer = document.createElement('div')
    footer.className = options.errorFeedback
      ? 'CoreBoxFooter display is-error-feedback'
      : 'CoreBoxFooter display'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Action'
    footer.appendChild(button)
    document.body.appendChild(footer)
    return button
  }

  it('lets a focused footer button own Enter instead of executing the selected result', () => {
    const button = mountVisibleFooter()
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, [ACTION_FILE_ITEM])

    button.focus()
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
    button.dispatchEvent(event)

    expect(activeGridKeyboardHarness.handleExecute).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('preserves Tab autocomplete on first press and allows Tab traversal into footer controls afterward', () => {
    mountVisibleFooter()
    const searchVal = ref('rep')
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, [ACTION_FILE_ITEM], {
      searchVal
    })

    const completeEvent = dispatchGridKey('Tab')
    expect(searchVal.value).toBe('report.pdf')
    expect(completeEvent.defaultPrevented).toBe(true)

    const traverseEvent = dispatchGridKey('Tab')
    expect(traverseEvent.defaultPrevented).toBe(false)
  })

  it('allows Tab from the input straight into error-feedback controls and keeps Tab unintercepted while focused in the footer', () => {
    const button = mountVisibleFooter({ errorFeedback: true })
    const searchVal = ref('rep')
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, [ACTION_FILE_ITEM], {
      searchVal
    })

    const errorTab = dispatchGridKey('Tab')
    expect(errorTab.defaultPrevented).toBe(false)
    expect(searchVal.value).toBe('rep')

    button.focus()
    const focusedTab = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' })
    button.dispatchEvent(focusedTab)
    expect(focusedTab.defaultPrevented).toBe(false)
    expect(searchVal.value).toBe('rep')
  })

  it('keeps Tab prevented when no completion and no focusable footer controls are on screen', () => {
    const searchVal = ref('report.pdf')
    activeGridKeyboardHarness = mountGridKeyboardHarness(0, undefined, null, [ACTION_FILE_ITEM], {
      searchVal
    })

    const tabEvent = dispatchGridKey('Tab')
    expect(tabEvent.defaultPrevented).toBe(true)
  })

  it('guards Tab, Backspace, and grid arrows when inline CoreBoxMetaDrawer is open without blocking input editing', async () => {
    const searchVal = ref('rep')
    const handleExit = vi.fn(async () => undefined)
    activeGridKeyboardHarness = mountGridKeyboardHarness(
      0,
      undefined,
      [{ id: 'plugin-a', name: 'Plugin A', hideResults: false } as unknown as IProviderActivate],
      createGridResults(),
      {
        searchVal,
        handleExit
      }
    )

    const drawer = document.createElement('div')
    drawer.className = 'CoreBoxMetaDrawer'
    const filterInput = document.createElement('input')
    drawer.appendChild(filterInput)
    document.body.appendChild(drawer)

    try {
      filterInput.focus()

      const tabEvent = dispatchGridKey('Tab')
      expect(tabEvent.defaultPrevented).toBe(false)
      expect(searchVal.value).toBe('rep')

      const arrowRight = dispatchGridKey('ArrowRight')
      expect(arrowRight.defaultPrevented).toBe(false)
      expect(activeGridKeyboardHarness.boxOptions.focus).toBe(0)

      searchVal.value = ''
      const backspace = await dispatchGridKeyAndFlush('Backspace')
      expect(backspace.defaultPrevented).toBe(false)
      expect(handleExit).not.toHaveBeenCalled()
    } finally {
      drawer.remove()
    }
  })
})
