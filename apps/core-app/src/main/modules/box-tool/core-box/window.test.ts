import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { CoreBoxFocusTelemetryRecord } from '@talex-touch/utils/core-box/focus-diagnostics'

const mocks = vi.hoisted(() => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 }
  }

  const childLogger = {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    success: vi.fn()
  }

  return {
    display,
    captureForegroundAppSnapshot: vi.fn(),
    updateMetaOverlayBounds: vi.fn(),
    prewarmMetaOverlay: vi.fn(),
    unregisterPolling: vi.fn(),
    getMainConfig: vi.fn(() => ({})),
    subscribeMainConfig: vi.fn(),
    createTouchWindow: vi.fn(),
    attachExistingUIView: vi.fn(),
    releaseExistingUIView: vi.fn(),
    createSessionWithoutUI: vi.fn(),
    destroySession: vi.fn(),
    enforcePermission: vi.fn(),
    relinquishCachedView: vi.fn(),
    restoreCachedView: vi.fn(),
    transport: {
      broadcastToWindow: vi.fn(),
      sendTo: vi.fn(async () => undefined),
      sendToPlugin: vi.fn()
    },
    childLogger,
    logger: {
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      success: vi.fn(),
      child: vi.fn(() => childLogger)
    }
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    focus: vi.fn(),
    hide: vi.fn()
  },
  nativeTheme: {
    shouldUseDarkColors: false,
    on: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn()
  },
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
    getDisplayMatching: vi.fn(() => mocks.display),
    getDisplayNearestPoint: vi.fn(() => mocks.display),
    getPrimaryDisplay: vi.fn(() => mocks.display)
  },
  WebContentsView: class WebContentsView {}
}))

vi.mock('@talex-touch/utils', () => ({
  DivisionBoxErrorCode: {
    PERMISSION_DENIED: 'PERMISSION_DENIED',
    STATE_ERROR: 'STATE_ERROR'
  },
  sleep: vi.fn(async () => undefined),
  StorageList: {
    APP_SETTING: 'app-setting'
  }
}))

vi.mock('@talex-touch/utils/animation/window-node', () => ({
  useWindowAnimation: vi.fn(() => ({
    changeWindow: vi.fn()
  }))
}))

vi.mock('@talex-touch/utils/common/utils/polling', () => ({
  PollingService: {
    getInstance: vi.fn(() => ({
      start: vi.fn(),
      register: vi.fn(),
      unregister: mocks.unregisterPolling
    }))
  }
}))

vi.mock('@talex-touch/utils/plugin', () => ({
  PluginStatus: {
    ACTIVE: 'active',
    RUNNING: 'running'
  }
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn(() => mocks.transport)
}))

vi.mock('@talex-touch/utils/transport/events', () => ({
  CoreBoxEvents: {
    ui: {
      trigger: 'core-box:ui:trigger',
      shortcutTriggered: 'core-box:ui:shortcut-triggered',
      focusSession: 'core-box:ui:focus-session',
      focusProbe: 'core-box:ui:focus-probe',
      focusWindow: 'core-box:ui:focus-window'
    },
    input: {
      change: 'core-box:input:change'
    }
  },
  PluginEvents: {}
}))

vi.mock('@talex-touch/utils/transport/prelude', () => ({
  getPluginChannelPreludeCode: vi.fn(() => '')
}))

vi.mock('../../../config/default', () => ({
  APP_FOLDER_NAME: 'tuff',
  BoxWindowOption: {}
}))

vi.mock('../../../core/runtime-accessor', () => ({
  getRegisteredMainRuntime: vi.fn(() => ({
    app: { channel: {}, version: 'dev' },
    channel: {}
  }))
}))

vi.mock('../../../types', () => ({
  TalexTouch: {
    AppVersion: {
      DEV: 'dev',
      RELEASE: 'release'
    }
  }
}))

vi.mock('../../../core/window-security-profile', () => ({
  buildWindowWebPreferences: vi.fn((_: string, options: unknown) => options)
}))

vi.mock('../../../../shared/theme/theme-mode', () => ({
  resolveThemeStateFromStyle: vi.fn(() => ({ dark: false }))
}))

vi.mock('../../../core/eventbus/touch-event', () => ({
  CoreBoxWindowHiddenEvent: class CoreBoxWindowHiddenEvent {},
  CoreBoxWindowShownEvent: class CoreBoxWindowShownEvent {},
  TalexEvents: {
    COREBOX_WINDOW_HIDDEN: 'corebox/window-hidden',
    COREBOX_WINDOW_SHOWN: 'corebox/window-shown'
  },
  touchEventBus: {
    emit: vi.fn()
  }
}))

vi.mock('../../../core/touch-window', () => ({
  TouchWindow: class TouchWindow {
    constructor() {
      return mocks.createTouchWindow()
    }
  }
}))

vi.mock('../../../hooks/use-electron-guard', () => ({
  useAliveWebContents: vi.fn((target: unknown) => target)
}))

vi.mock('../../../utils/logger', () => ({
  createLogger: vi.fn(() => mocks.logger)
}))

vi.mock('../../global-shortcon', () => ({
  shortcutModule: {
    getWindowShortcutAccelerator: vi.fn(() => undefined)
  }
}))

vi.mock('../../permission', () => ({
  getPermissionModule: vi.fn(() => ({
    enforcePermission: mocks.enforcePermission
  }))
}))

vi.mock('../../storage', () => ({
  getMainConfig: mocks.getMainConfig,
  subscribeMainConfig: mocks.subscribeMainConfig
}))

vi.mock('../item-sdk', () => ({
  getBoxItemManager: vi.fn(() => ({
    getItems: vi.fn(() => [])
  }))
}))

vi.mock('./manager', () => ({
  coreBoxManager: {
    showCoreBox: false,
    isUIMode: false,
    trigger: vi.fn(),
    exitUIMode: vi.fn(),
    syncVisibility: vi.fn()
  }
}))

vi.mock('./meta-overlay', () => ({
  metaOverlayManager: {
    getFocusSnapshot: vi.fn(() => ({ visible: false, focused: false })),
    updateBounds: mocks.updateMetaOverlayBounds,
    init: vi.fn(),
    prewarm: mocks.prewarmMetaOverlay,
    destroy: vi.fn()
  }
}))

vi.mock('./theme/tuff-element.css?raw', () => ({
  default: ''
}))

vi.mock('./view-cache', () => ({
  viewCacheManager: {
    get: vi.fn(() => null),
    set: vi.fn(),
    clear: vi.fn(),
    relinquish: mocks.relinquishCachedView,
    restore: mocks.restoreCachedView
  }
}))

vi.mock('./web-contents-view-guard', () => ({
  getLiveViewWebContents: vi.fn(() => null)
}))

vi.mock('../../system/foreground-app-snapshot', () => ({
  captureForegroundAppSnapshot: mocks.captureForegroundAppSnapshot,
  foregroundAppSnapshotStore: {
    capture: mocks.captureForegroundAppSnapshot,
    getSnapshot: vi.fn(() => null),
    setSnapshot: vi.fn(),
    clear: vi.fn()
  }
}))

import { app } from 'electron'
import {
  registerBoxToolSurfaceBridgePort,
  resetBoxToolSurfaceBridgePort
} from '../ports/surface-bridge-port'
import { coreBoxManager } from './manager'
import { COREBOX_MIN_HEIGHT, COREBOX_WIDTH, WindowManager } from './window'

function createHiddenCoreBoxWindow() {
  let visible = false
  return {
    id: 7,
    webContents: { id: 8, isDestroyed: vi.fn(() => false), isFocused: vi.fn(() => false) },
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    isResizable: vi.fn(() => false),
    setResizable: vi.fn(),
    getBounds: vi.fn(() => ({ x: 600, y: 260, width: 720, height: 240 })),
    getSize: vi.fn(() => [720, 240]),
    setMinimumSize: vi.fn(),
    setBounds: vi.fn(),
    getMinimumSize: vi.fn(() => [720, COREBOX_MIN_HEIGHT]),
    show: vi.fn(() => {
      visible = true
    }),
    showInactive: vi.fn(),
    moveTop: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn(() => {
      visible = false
    }),
    setVisibleOnAllWorkspaces: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    isVisibleOnAllWorkspaces: vi.fn(() => false),
    isAlwaysOnTop: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    getOpacity: vi.fn(() => 1),
    destroy: vi.fn()
  }
}

function createCoreBoxTouchWindow() {
  const window = {
    ...createHiddenCoreBoxWindow(),
    addListener: vi.fn(),
    on: vi.fn(),
    webContents: {
      id: 8,
      on: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isFocused: vi.fn(() => false)
    }
  }

  return {
    window,
    loadURL: vi.fn(async () => undefined),
    loadFile: vi.fn(async () => undefined),
    openDevTools: vi.fn()
  }
}

/** A visible box window that records the order of its show calls. */
function createShowOrderWindow(order: string[]) {
  const window = createHiddenCoreBoxWindow()
  window.isVisible = vi.fn((): boolean => true)
  window.show = vi.fn((): void => {
    order.push('show')
  })
  window.showInactive = vi.fn((): void => {
    order.push('show-inactive')
  })
  return window
}

/**
 * The focus diagnostics emit into the CoreBox window logger; each call's second argument is the
 * log meta whose `meta` field carries the diagnostic record. Extract those records so the
 * consumer-visible behavior — "does the window expose a focus error?" — can be asserted without
 * touching the Sentry sink the implementation imports lazily.
 */
function focusDiagnosticRecords(loggerSpy: Mock): CoreBoxFocusTelemetryRecord[] {
  return loggerSpy.mock.calls
    .map((call) => call[1])
    .filter((call): call is { meta: CoreBoxFocusTelemetryRecord } =>
      Boolean(call && typeof call === 'object' && 'meta' in call)
    )
    .map((call) => call.meta)
}

function focusDiagnosticCodes(loggerSpy: Mock): string[] {
  return focusDiagnosticRecords(loggerSpy).map((record) => record.code)
}

describe('WindowManager CoreBox compact bounds', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transport.broadcastToWindow.mockReset()
    mocks.transport.sendTo.mockReset()
    mocks.getMainConfig.mockReturnValue({})
    mocks.subscribeMainConfig.mockReset()
    mocks.subscribeMainConfig.mockImplementation(() => vi.fn())
    mocks.createTouchWindow.mockReset()
    mocks.createSessionWithoutUI.mockResolvedValue({
      sessionId: 'division-session',
      meta: { pluginId: 'demo-plugin' },
      getState: vi.fn(() => 'active'),
      attachExistingUIView: mocks.attachExistingUIView,
      releaseExistingUIView: mocks.releaseExistingUIView
    })
    mocks.releaseExistingUIView.mockReturnValue('released')
    mocks.destroySession.mockResolvedValue(undefined)
    mocks.relinquishCachedView.mockReturnValue({ cacheKey: 'demo-plugin:feature' })
    mocks.restoreCachedView.mockReturnValue(true)
    registerBoxToolSurfaceBridgePort({
      findSessionByWindowWebContentsId: vi.fn(() => undefined),
      createSessionWithoutUI: mocks.createSessionWithoutUI,
      destroySession: mocks.destroySession
    })
  })

  afterEach(() => {
    resetBoxToolSurfaceBridgePort()
  })

  it('applies compact bounds even when the CoreBox window is hidden', () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => false),
      isResizable: vi.fn(() => false),
      setResizable: vi.fn(),
      getBounds: vi.fn(() => ({ x: 600, y: 260, width: 720, height: 240 })),
      setMinimumSize: vi.fn(),
      setBounds: vi.fn(),
      getMinimumSize: vi.fn(() => [720, COREBOX_MIN_HEIGHT])
    }

    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    manager.shrink()

    expect(browserWindow.setMinimumSize).toHaveBeenCalledWith(COREBOX_WIDTH, COREBOX_MIN_HEIGHT)
    expect(browserWindow.setBounds).toHaveBeenCalledWith(
      expect.objectContaining({
        width: COREBOX_WIDTH,
        height: COREBOX_MIN_HEIGHT
      }),
      false
    )
    expect(mocks.updateMetaOverlayBounds).toHaveBeenCalled()
    expect(browserWindow.setResizable).toHaveBeenNthCalledWith(1, true)
    expect(browserWindow.setResizable).toHaveBeenLastCalledWith(false)
  })

  it('reports a skipped shrink as debug when the CoreBox window is not created yet', () => {
    const manager = new WindowManager()
    manager.windows = []
    mocks.childLogger.error.mockClear()
    mocks.childLogger.debug.mockClear()

    manager.shrink()

    expect(mocks.childLogger.error).not.toHaveBeenCalled()
    expect(mocks.childLogger.debug).toHaveBeenCalledWith(
      'CoreBox window is not created yet, skipping shrink'
    )
  })

  // Demand-driven resize animation: when animation.coreBoxResize is true, bounds interpolate
  // smoothly via a self-contained timer (zero idle timers) and expose isResizing() / settled height;
  // when disabled or unset, bounds land synchronously in a single discrete step.
  it('animates bounds smoothly when coreBoxResize is enabled and lands discretely when disabled', () => {
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const browserWindow = {
        isDestroyed: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        isResizable: vi.fn(() => false),
        setResizable: vi.fn(),
        getBounds: vi.fn(() => ({ x: 600, y: 260, width: COREBOX_WIDTH, height: 300 })),
        setMinimumSize: vi.fn(),
        setBounds: vi.fn(),
        getMinimumSize: vi.fn(() => [COREBOX_WIDTH, COREBOX_MIN_HEIGHT])
      }
      manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]
      expect(manager.isResizing()).toBe(false)

      mocks.getMainConfig.mockReturnValue({ animation: { coreBoxResize: true } })
      manager.setHeight(416)
      expect(manager.isResizing()).toBe(true)
      expect(manager.getSettledHeight()).toBe(416)

      vi.advanceTimersByTime(32)
      expect(browserWindow.setBounds).toHaveBeenCalled()
      const intermediateCall = browserWindow.setBounds.mock.calls[0]?.[0] as { height: number }
      expect(intermediateCall.height).toBeGreaterThan(300)
      expect(intermediateCall.height).toBeLessThan(416)

      vi.advanceTimersByTime(220)
      expect(manager.isResizing()).toBe(false)
      expect(manager.getSettledHeight()).toBe(416)
      expect(browserWindow.setBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ height: 416 }),
        false
      )
      expect(browserWindow.setResizable).toHaveBeenLastCalledWith(false)

      mocks.getMainConfig.mockReturnValue({})
      manager.setHeight(360)
      expect(manager.isResizing()).toBe(false)
      expect(manager.getSettledHeight()).toBe(360)
      expect(browserWindow.setBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ height: 360 }),
        false
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the box on macOS without activating the application', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const order: string[] = []
      mocks.captureForegroundAppSnapshot.mockImplementation(() => order.push('snapshot'))
      vi.mocked(app.focus).mockImplementation(() => order.push('app-focus') as unknown as void)
      const browserWindow = createShowOrderWindow(order)

      manager.windows = [
        {
          window: browserWindow
        } as unknown as WindowManager['windows'][number]
      ]

      manager.show(true)

      // The box window is an NSPanel and takes key focus on its own. Activating the application
      // would drag every other Tuff window in front of the app the user came from.
      expect(order).toEqual(['snapshot', 'show'])
      expect(app.focus).not.toHaveBeenCalled()
      expect(browserWindow.focus).toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
      vi.useRealTimers()
    }
  })

  it('snapshots the foreground app before the shortcut show steals focus off macOS', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const order: string[] = []
      mocks.captureForegroundAppSnapshot.mockImplementation(() => order.push('snapshot'))
      vi.mocked(app.focus).mockImplementation(() => order.push('app-focus') as unknown as void)
      const browserWindow = createShowOrderWindow(order)

      manager.windows = [
        {
          window: browserWindow
        } as unknown as WindowManager['windows'][number]
      ]

      manager.show(true)

      expect(order).toEqual(['snapshot', 'app-focus', 'show'])
      expect(app.focus).toHaveBeenCalledWith({ steal: true })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
      vi.useRealTimers()
    }
  })

  it('hides only the box window, never the application, after a shortcut close', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const browserWindow = createHiddenCoreBoxWindow()
      manager.windows = [
        {
          window: browserWindow
        } as unknown as WindowManager['windows'][number]
      ]

      manager.show(true)
      manager.hide()
      vi.advanceTimersByTime(100)

      // app.hide() would un-hide every Tuff window on the next activation, which is exactly the
      // "summoning CoreBox summons everything" bug. The previous app keeps focus by itself.
      expect(app.hide).not.toHaveBeenCalled()
      expect(browserWindow.hide).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
      vi.useRealTimers()
    }
  })

  it('configures the initial unpinned macOS panel and ignores unrelated settings saves', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    try {
      const manager = new WindowManager()
      const touchWindow = createCoreBoxTouchWindow()
      let receiveAppSetting: (settings: {
        tools?: { autoHide?: boolean }
        [key: string]: unknown
      }) => void = () => {
        throw new Error('Expected the CoreBox settings subscription to be registered')
      }
      mocks.getMainConfig.mockReturnValue({ tools: { autoHide: true } })
      mocks.createTouchWindow.mockReturnValue(touchWindow)
      mocks.subscribeMainConfig.mockImplementation(
        (
          _storageList: string,
          listener: (settings: { tools?: { autoHide?: boolean }; [key: string]: unknown }) => void
        ) => {
          receiveAppSetting = listener
          return vi.fn()
        }
      )

      await manager.create()

      // Creation must configure a new unpinned panel directly: setPinned() correctly treats the
      // initial false state as an already-satisfied state. The process-transform skip keeps
      // Electron from hiding the main/onboarding window while joining fullscreen Spaces.
      expect(manager.isPinned()).toBe(false)
      expect(touchWindow.window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
      expect(touchWindow.window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')

      touchWindow.window.setVisibleOnAllWorkspaces.mockClear()
      touchWindow.window.setAlwaysOnTop.mockClear()
      receiveAppSetting({ tools: { autoHide: true }, theme: 'light' })

      // An unrelated save must not re-enter Electron's workspace API, whose default process
      // transform hides every app window.
      expect(touchWindow.window.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
      expect(touchWindow.window.setAlwaysOnTop).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('applies the non-mac workspace and topmost policy after a real pin setting change', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const manager = new WindowManager()
      const touchWindow = createCoreBoxTouchWindow()
      let receiveAppSetting: (settings: { tools?: { autoHide?: boolean } }) => void = () => {
        throw new Error('Expected the CoreBox settings subscription to be registered')
      }
      mocks.getMainConfig.mockReturnValue({ tools: { autoHide: true } })
      mocks.createTouchWindow.mockReturnValue(touchWindow)
      mocks.subscribeMainConfig.mockImplementation(
        (
          _storageList: string,
          listener: (settings: { tools?: { autoHide?: boolean } }) => void
        ) => {
          receiveAppSetting = listener
          return vi.fn()
        }
      )

      await manager.create()
      touchWindow.window.setVisibleOnAllWorkspaces.mockClear()
      touchWindow.window.setAlwaysOnTop.mockClear()

      receiveAppSetting({ tools: { autoHide: false } })

      expect(manager.isPinned()).toBe(true)
      expect(touchWindow.window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true)
      expect(touchWindow.window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')

      touchWindow.window.setVisibleOnAllWorkspaces.mockClear()
      touchWindow.window.setAlwaysOnTop.mockClear()
      receiveAppSetting({ tools: { autoHide: true } })

      expect(manager.isPinned()).toBe(false)
      expect(touchWindow.window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(false)
      expect(touchWindow.window.setAlwaysOnTop).toHaveBeenCalledWith(false)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('does not eagerly prewarm a 3rd MetaOverlay WebContentsView on show', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    try {
      const manager = new WindowManager()
      const order: string[] = []
      mocks.prewarmMetaOverlay.mockImplementation(() => {
        order.push('prewarm')
      })
      const browserWindow = createShowOrderWindow(order)

      manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

      manager.show(true)
      expect(order).toEqual(['show'])
      expect(mocks.prewarmMetaOverlay).not.toHaveBeenCalled()

      order.length = 0
      manager.show(false)
      expect(order).toEqual(['show-inactive'])
      expect(mocks.prewarmMetaOverlay).not.toHaveBeenCalled()
    } finally {
      mocks.prewarmMetaOverlay.mockReset()
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('re-centers and restores compact width when stale bounds already have compact height', () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => false),
      isResizable: vi.fn(() => false),
      setResizable: vi.fn(),
      getBounds: vi.fn(() => ({ x: 500, y: 260, width: 920, height: COREBOX_MIN_HEIGHT })),
      setMinimumSize: vi.fn(),
      setBounds: vi.fn(),
      getMinimumSize: vi.fn(() => [COREBOX_WIDTH, COREBOX_MIN_HEIGHT])
    }

    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    manager.shrink()

    expect(browserWindow.setBounds).toHaveBeenCalledWith(
      {
        x: 600,
        y: 260,
        width: COREBOX_WIDTH,
        height: COREBOX_MIN_HEIGHT
      },
      false
    )
  })

  it('does not hide when a transient blur regains focus before confirmation', async () => {
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      let focused = false
      const browserWindow = {
        isDestroyed: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        isFocused: vi.fn(() => focused)
      }
      const touchWindow = {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]

      manager.windows = [touchWindow]
      ;(
        manager as unknown as {
          scheduleBlurHide: (window: WindowManager['windows'][number]) => void
        }
      ).scheduleBlurHide(touchWindow)

      focused = true
      await vi.advanceTimersByTimeAsync(130)

      expect(coreBoxManager.trigger).not.toHaveBeenCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides after blur remains unfocused through confirmation', async () => {
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const browserWindow = {
        isDestroyed: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        isFocused: vi.fn(() => false)
      }
      const touchWindow = {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]

      manager.windows = [touchWindow]
      ;(
        manager as unknown as {
          scheduleBlurHide: (window: WindowManager['windows'][number]) => void
        }
      ).scheduleBlurHide(touchWindow)

      await vi.advanceTimersByTimeAsync(130)

      expect(coreBoxManager.trigger).toHaveBeenCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('transfers the owned plugin view into DivisionBox without renderer plugin identity', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = {
      name: 'demo-plugin',
      sdkapi: 2,
      icon: { value: 'i-ri-apps-line' }
    }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({
      view,
      plugin: plugin as never
    })
    const restore = vi.spyOn(manager, 'restoreExtractedUIView')

    const response = await manager.detachUIViewToDivisionBox('current query')

    expect(mocks.enforcePermission).toHaveBeenCalledWith(
      'demo-plugin',
      'division-box:session:open',
      2
    )
    expect(mocks.createSessionWithoutUI).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'plugin://demo-plugin/index.html',
        pluginId: 'demo-plugin',
        ui: { showInput: true, initialInput: 'current query' },
        initialBounds: { width: 720, height: 544 }
      })
    )
    expect(mocks.attachExistingUIView).toHaveBeenCalledWith(view, plugin)
    expect(mocks.relinquishCachedView).toHaveBeenCalledWith(plugin, view, undefined)
    expect(mocks.restoreCachedView).not.toHaveBeenCalled()
    expect(coreBoxManager.exitUIMode).toHaveBeenCalledTimes(1)
    expect(coreBoxManager.trigger).toHaveBeenCalledWith(false, { immediate: true })
    expect(restore).not.toHaveBeenCalled()
    expect(response).toMatchObject({
      success: true,
      data: { sessionId: 'division-session' }
    })
  })

  it('reports a focus request with no live window as focused:false, not success', () => {
    const manager = new WindowManager()
    manager.windows = []

    // The IPC handler returns this boolean as `focused`; with no window there is nothing to focus,
    // so the renderer must read false and never a fabricated true.
    expect(manager.focusFromRenderer()).toBe(false)
  })

  it('reports focused:false when the window exists but did not take focus', () => {
    const manager = new WindowManager()
    const browserWindow = createHiddenCoreBoxWindow()
    browserWindow.focus = vi.fn()
    browserWindow.isFocused = vi.fn(() => false)
    manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

    expect(manager.focusFromRenderer()).toBe(false)
    expect(browserWindow.focus).toHaveBeenCalledOnce()
  })

  it('records the native focus-request failure and aborts the show when window.focus throws', () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    try {
      const manager = new WindowManager()
      const browserWindow = createHiddenCoreBoxWindow()
      browserWindow.focus = vi.fn(() => {
        throw new Error('focus denied')
      })
      manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

      expect(() => manager.show(true)).toThrow('focus denied')

      // Both the immediate native request and the show node must be pinned with the summon id,
      // and the summon must be released so late probes cannot land on a box that never appeared.
      const requestFailure = focusDiagnosticRecords(mocks.childLogger.error).find(
        (record) =>
          record.stage === 'native-focus' && record.code === 'COREBOX_FOCUS_REQUEST_FAILED'
      )
      expect(requestFailure).toBeDefined()
      expect(typeof requestFailure?.summonId).toBe('string')
      expect(focusDiagnosticCodes(mocks.childLogger.error)).toContain('COREBOX_FOCUS_SHOW_FAILED')
      expect(manager.focusSummonId).toBeUndefined()
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('does not schedule a delayed 100ms focus retry on non-focus show', () => {
    const manager = new WindowManager()
    const browserWindow = createHiddenCoreBoxWindow()
    browserWindow.isFocused = vi.fn(() => false)
    browserWindow.focus = vi.fn()
    manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

    vi.useFakeTimers()
    try {
      manager.show(false)
      expect(browserWindow.focus).not.toHaveBeenCalled()

      vi.advanceTimersByTime(150)
      expect(browserWindow.focus).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pins the detached DivisionBox window above ordinary application windows', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = {
      name: 'demo-plugin',
      sdkapi: 2
    }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({ view, plugin: plugin as never })

    await manager.detachUIViewToDivisionBox()

    // A detached quick-preview window must float over the apps it was popped out of; without this
    // the session falls back to the ordinary window level and the preview hides behind them.
    expect(mocks.createSessionWithoutUI.mock.calls[0][0]).toMatchObject({ alwaysOnTop: true })
  })

  it('keeps the plugin file icon type in the detached DivisionBox config', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = {
      name: 'demo-plugin',
      sdkapi: 2,
      icon: { type: 'file', value: '/abs/plugins/demo/assets/logo.svg', status: 'normal' }
    }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({ view, plugin: plugin as never })

    await manager.detachUIViewToDivisionBox()

    // A `file` icon resolves through tfile://; flattening it to `icon.value` rendered an empty header.
    expect(mocks.createSessionWithoutUI.mock.calls[0][0]?.icon).toMatchObject({
      type: 'file',
      value: '/abs/plugins/demo/assets/logo.svg'
    })
  })

  it('titles the detached DivisionBox with the localized feature name', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = {
      name: 'demo-plugin',
      displayName: 'Demo Plugin',
      sdkapi: 2
    }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({
      view,
      plugin: plugin as never,
      feature: { id: 'demo-feature', name: '剪贴板历史记录' } as never
    })

    await manager.detachUIViewToDivisionBox()

    expect(mocks.createSessionWithoutUI.mock.calls[0][0]?.title).toBe('剪贴板历史记录')
  })

  it('falls back to the plugin display name when the view carries no feature', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = {
      name: 'demo-plugin',
      displayName: 'Clipboard History',
      sdkapi: 2
    }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({ view, plugin: plugin as never })

    await manager.detachUIViewToDivisionBox()

    expect(mocks.createSessionWithoutUI.mock.calls[0][0]?.title).toBe('Clipboard History')
  })

  it('rejects permission before changing plugin view ownership', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const plugin = { name: 'demo-plugin', sdkapi: 2 }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    const extract = vi.spyOn(manager, 'extractUIView')
    const restore = vi.spyOn(manager, 'restoreExtractedUIView')
    mocks.enforcePermission.mockImplementationOnce(() => {
      throw Object.assign(new Error('Permission denied'), { code: 'PERMISSION_DENIED' })
    })

    const response = await manager.detachUIViewToDivisionBox()

    expect(extract).not.toHaveBeenCalled()
    expect(mocks.relinquishCachedView).not.toHaveBeenCalled()
    expect(mocks.createSessionWithoutUI).not.toHaveBeenCalled()
    expect(restore).not.toHaveBeenCalled()
    expect(coreBoxManager.exitUIMode).not.toHaveBeenCalled()
    expect(response).toEqual({
      success: false,
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Permission denied'
      }
    })
  })

  it('restores the extracted view when DivisionBox session creation fails', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {} as Electron.WebContentsView
    const plugin = { name: 'demo-plugin', sdkapi: 2 }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    const extracted = {
      view,
      plugin: plugin as never
    }
    vi.spyOn(manager, 'extractUIView').mockReturnValue(extracted)
    const restore = vi.spyOn(manager, 'restoreExtractedUIView').mockReturnValue(true)
    mocks.createSessionWithoutUI.mockRejectedValueOnce(new Error('Session creation failed'))

    const response = await manager.detachUIViewToDivisionBox()

    expect(restore).toHaveBeenCalledWith(extracted)
    expect(mocks.restoreCachedView).toHaveBeenCalledWith(
      expect.objectContaining({ cacheKey: 'demo-plugin:feature' })
    )
    expect(mocks.destroySession).not.toHaveBeenCalled()
    expect(coreBoxManager.exitUIMode).not.toHaveBeenCalled()
    expect(response).toEqual({
      success: false,
      error: {
        code: 'STATE_ERROR',
        message: 'Session creation failed'
      }
    })
  })

  it('releases and destroys a partially attached DivisionBox before restoring CoreBox', async () => {
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {
      webContents: {
        isDestroyed: vi.fn(() => false),
        close: vi.fn()
      }
    } as unknown as Electron.WebContentsView
    const plugin = { name: 'demo-plugin', sdkapi: 2 }
    const extracted = { view, plugin: plugin as never }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue(extracted)
    const restore = vi.spyOn(manager, 'restoreExtractedUIView').mockReturnValue(true)
    mocks.attachExistingUIView.mockRejectedValueOnce(new Error('Partial attach failed'))

    const response = await manager.detachUIViewToDivisionBox()

    expect(mocks.releaseExistingUIView).toHaveBeenCalledWith(view)
    expect(mocks.destroySession).toHaveBeenCalledWith('division-session')
    expect(restore).toHaveBeenCalledWith(extracted)
    expect(mocks.restoreCachedView).toHaveBeenCalledTimes(1)
    expect(mocks.releaseExistingUIView.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.destroySession.mock.invocationCallOrder[0]
    )
    expect(mocks.destroySession.mock.invocationCallOrder[0]).toBeLessThan(
      restore.mock.invocationCallOrder[0]
    )
    expect(restore.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.restoreCachedView.mock.invocationCallOrder[0]
    )
    expect(view.webContents.close).not.toHaveBeenCalled()
    expect(response).toEqual({
      success: false,
      error: {
        code: 'STATE_ERROR',
        message: 'Partial attach failed'
      }
    })
  })

  it('does not restore a view when DivisionBox cannot release ownership', async () => {
    const manager = new WindowManager()
    const pluginViewController = Reflect.get(manager, 'pluginViewController') as {
      enableInputMonitoring: () => void
      enableClipboardMonitoring: (types: number) => void
      getClipboardAllowedTypes: () => number
    }
    pluginViewController.enableInputMonitoring()
    pluginViewController.enableClipboardMonitoring(7)

    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const view = {
      webContents: {
        isDestroyed: vi.fn(() => false),
        close: vi.fn()
      }
    } as unknown as Electron.WebContentsView
    const plugin = { name: 'demo-plugin', sdkapi: 2 }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    vi.spyOn(manager, 'extractUIView').mockReturnValue({ view, plugin: plugin as never })
    const restore = vi.spyOn(manager, 'restoreExtractedUIView')
    mocks.attachExistingUIView.mockRejectedValueOnce(new Error('Partial attach failed'))
    mocks.releaseExistingUIView.mockReturnValueOnce('failed')

    const response = await manager.detachUIViewToDivisionBox()

    expect(mocks.destroySession).toHaveBeenCalledWith('division-session')
    expect(restore).not.toHaveBeenCalled()
    expect(mocks.restoreCachedView).not.toHaveBeenCalled()
    expect(coreBoxManager.exitUIMode).toHaveBeenCalledTimes(1)
    expect(Reflect.get(pluginViewController, 'inputAllowed')).toBe(false)
    expect(pluginViewController.getClipboardAllowedTypes()).toBe(0)
    expect(view.webContents.close).toHaveBeenCalledTimes(1)
    expect(response.success).toBe(false)
  })

  it('fails cleanly without extracting the view when the DivisionBox surface bridge port is unregistered', async () => {
    resetBoxToolSurfaceBridgePort()
    const manager = new WindowManager()
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      getBounds: vi.fn(() => ({ x: 200, y: 100, width: 720, height: 600 }))
    }
    manager.windows = [
      {
        window: browserWindow
      } as unknown as WindowManager['windows'][number]
    ]

    const plugin = { name: 'demo-plugin', sdkapi: 2 }
    vi.spyOn(manager, 'getAttachedPlugin').mockReturnValue(plugin as never)
    const extract = vi.spyOn(manager, 'extractUIView')

    const response = await manager.detachUIViewToDivisionBox()

    expect(extract).not.toHaveBeenCalled()
    expect(mocks.createSessionWithoutUI).not.toHaveBeenCalled()
    expect(response).toEqual({
      success: false,
      error: {
        code: 'STATE_ERROR',
        message: 'DivisionBox surface bridge is unavailable.'
      }
    })
  })

  it('hides synchronously with zero 100ms delay and never fires stale post-hide timers after rapid show/hide', () => {
    const manager = new WindowManager()
    const browserWindow = createHiddenCoreBoxWindow()
    manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

    vi.useFakeTimers()
    try {
      manager.hide()
      expect(browserWindow.hide).toHaveBeenCalledOnce()

      browserWindow.hide.mockClear()
      manager.show(true)
      vi.advanceTimersByTime(150)

      // No stale hide timer fires after a fresh summon.
      expect(browserWindow.hide).not.toHaveBeenCalled()

      // Hiding after show(false) does not trigger any delayed focus retry.
      browserWindow.focus.mockClear()
      manager.show(false)
      manager.hide()
      expect(browserWindow.hide).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(150)

      expect(browserWindow.focus).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves an in-flight animated expand when show() is called on a visible window and syncs attached plugin view bounds', () => {
    vi.useFakeTimers()
    try {
      const manager = new WindowManager()
      const currentBounds = { x: 600, y: 260, width: COREBOX_WIDTH, height: 116 }
      const browserWindow = {
        ...createHiddenCoreBoxWindow(),
        isVisible: vi.fn(() => true),
        getBounds: vi.fn(() => ({ ...currentBounds })),
        getSize: vi.fn(() => [currentBounds.width, currentBounds.height]),
        setBounds: vi.fn((next: typeof currentBounds) => {
          Object.assign(currentBounds, next)
        })
      }
      manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

      const pluginViewController = Reflect.get(manager, 'pluginViewController') as {
        resizeToWindow: (
          win: Electron.BrowserWindow,
          bounds?: Pick<Electron.Rectangle, 'width' | 'height'>
        ) => void
      }
      const resizeSpy = vi.spyOn(pluginViewController, 'resizeToWindow')

      mocks.getMainConfig.mockReturnValue({ animation: { coreBoxResize: true } })
      manager.expand({ length: 10 }, true)
      expect(manager.isResizing()).toBe(true)
      expect(manager.getSettledHeight()).toBe(600)

      // enterUIMode() calls trigger(true) -> windowManager.show(false) right after expand().
      // This must NOT cancel the 600px expand animation or snap back to the pre-expand 116px height.
      manager.show(false)
      expect(manager.isResizing()).toBe(true)
      expect(manager.getSettledHeight()).toBe(600)
      expect(browserWindow.setBounds).not.toHaveBeenCalledWith(
        expect.objectContaining({ height: 116 }),
        false
      )

      vi.advanceTimersByTime(240)
      expect(manager.isResizing()).toBe(false)
      expect(manager.getSettledHeight()).toBe(600)
      expect(browserWindow.setBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ width: COREBOX_WIDTH, height: 600 }),
        false
      )
      expect(browserWindow.setMinimumSize).toHaveBeenLastCalledWith(COREBOX_WIDTH, 600)
      expect(resizeSpy).toHaveBeenLastCalledWith(
        browserWindow,
        expect.objectContaining({ width: COREBOX_WIDTH, height: 600 })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps expanded target height during hidden show() even when getSize() reports stale height', () => {
    const manager = new WindowManager()
    const browserWindow = createHiddenCoreBoxWindow()
    browserWindow.getSize = vi.fn(() => [COREBOX_WIDTH, 116])
    manager.windows = [{ window: browserWindow } as unknown as WindowManager['windows'][number]]

    mocks.getMainConfig.mockReturnValue({ animation: { coreBoxResize: true } })
    manager.expand({ length: 10 }, true)
    expect(browserWindow.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: COREBOX_WIDTH, height: 600 }),
      false
    )

    manager.show(true)
    expect(browserWindow.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: COREBOX_WIDTH, height: 600 }),
      false
    )
  })
})
