import { PluginStatus, type IPluginFeature } from '@talex-touch/utils/plugin'
import type { TouchWindow } from '../../../core/touch-window'
import type { TouchPlugin } from '../../plugin/plugin'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_VIEW_ESCAPE_ACK_CHANNEL } from '../../../../shared/ipc/raw-channel'

const mocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  const ipcListeners = new Map<string, Set<Listener>>()
  let nextWebContentsId = 100
  const createdViews: Array<{
    webContents: {
      id: number
      listeners: Map<string, Set<Listener>>
      onceListeners: Map<string, Set<Listener>>
      focus: ReturnType<typeof vi.fn>
      loadURL: ReturnType<typeof vi.fn>
      isDestroyed: ReturnType<typeof vi.fn>
      isFocused: ReturnType<typeof vi.fn>
      isDevToolsOpened: ReturnType<typeof vi.fn>
      closeDevTools: ReturnType<typeof vi.fn>
      openDevTools: ReturnType<typeof vi.fn>
      insertCSS: ReturnType<typeof vi.fn>
      executeJavaScript: ReturnType<typeof vi.fn>
      postMessage: ReturnType<typeof vi.fn>
      ipc: {
        on: (channel: string, fn: Listener) => void
        removeListener: (channel: string, fn: Listener) => void
      }
      on: (event: string, fn: Listener) => void
      addListener: (event: string, fn: Listener) => void
      once: (event: string, fn: Listener) => void
      emit: (event: string, ...args: unknown[]) => void
    }
    setBounds: ReturnType<typeof vi.fn>
  }> = []

  const makeView = () => {
    const listeners = new Map<string, Set<Listener>>()
    const onceListeners = new Map<string, Set<Listener>>()
    const id = nextWebContentsId++
    const webContents = {
      id,
      listeners,
      onceListeners,
      focus: vi.fn(),
      loadURL: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isFocused: vi.fn(() => false),
      isDevToolsOpened: vi.fn(() => false),
      closeDevTools: vi.fn(),
      openDevTools: vi.fn(),
      insertCSS: vi.fn(async () => 'css-key'),
      executeJavaScript: vi.fn(async () => undefined),
      postMessage: vi.fn(),
      ipc: {
        on(channel: string, fn: Listener) {
          if (!ipcListeners.has(channel)) ipcListeners.set(channel, new Set())
          ipcListeners.get(channel)!.add(fn)
        },
        removeListener(channel: string, fn: Listener) {
          ipcListeners.get(channel)?.delete(fn)
        }
      },
      on(event: string, fn: Listener) {
        if (!listeners.has(event)) listeners.set(event, new Set())
        listeners.get(event)!.add(fn)
      },
      addListener(event: string, fn: Listener) {
        this.on(event, fn)
      },
      once(event: string, fn: Listener) {
        if (!onceListeners.has(event)) onceListeners.set(event, new Set())
        onceListeners.get(event)!.add(fn)
      },
      emit(event: string, ...args: unknown[]) {
        for (const fn of listeners.get(event) ?? []) fn(...args)
        const onceSet = onceListeners.get(event)
        if (onceSet) {
          onceListeners.delete(event)
          for (const fn of onceSet) fn(...args)
        }
      }
    }
    const view = {
      webContents,
      setBounds: vi.fn()
    }
    createdViews.push(view)
    return view
  }

  return {
    ipcListeners,
    createdViews,
    makeView,
    reset() {
      ipcListeners.clear()
      createdViews.length = 0
      nextWebContentsId = 100
      this.exitUIMode.mockClear()
      this.buildWebPreferences.mockClear()
      this.createNavigationPolicy.mockReset()
      this.createNavigationPolicy.mockResolvedValue({})
      this.installNavigationPolicy.mockReset()
      this.closePluginWebContents.mockClear()
      this.ensureOverlayOnTop.mockClear()
      this.setActivePlugin.mockClear()
      this.viewCacheGet.mockReset()
      this.viewCacheSet.mockClear()
      this.viewCacheRelease.mockClear()
      this.broadcastPlugin.mockClear()
      this.getMainConfig.mockReset()
      this.getMainConfig.mockReturnValue({ theme: { style: { dark: false, auto: true } } })
    },
    emitIpc(channel: string, senderId: number, payload: unknown) {
      for (const fn of ipcListeners.get(channel) ?? []) {
        fn({ sender: { id: senderId } }, payload)
      }
    },
    exitUIMode: vi.fn(),
    buildWebPreferences: vi.fn((...args: unknown[]) => ({ __opts: args[1] })),
    createNavigationPolicy: vi.fn(async (..._args: unknown[]) => ({})),
    installNavigationPolicy: vi.fn((..._args: unknown[]) => undefined),
    closePluginWebContents: vi.fn((..._args: unknown[]) => undefined),
    ensureOverlayOnTop: vi.fn((..._args: unknown[]) => undefined),
    setActivePlugin: vi.fn((..._args: unknown[]) => undefined),
    viewCacheGet: vi.fn(),
    viewCacheSet: vi.fn(),
    viewCacheRelease: vi.fn(),
    broadcastPlugin: vi.fn(),
    getMainConfig: vi.fn((..._args: unknown[]) => ({
      theme: { style: { dark: false, auto: true } }
    }))
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: false },
  WebContentsView: class MockWebContentsView {
    webContents: ReturnType<typeof mocks.makeView>['webContents']
    setBounds: ReturnType<typeof mocks.makeView>['setBounds']
    constructor() {
      const view = mocks.makeView()
      this.webContents = view.webContents
      this.setBounds = view.setBounds
    }
  }
}))

vi.mock('../../../core/window-security-profile', () => ({
  buildWindowWebPreferences: vi.fn(() => ({}))
}))

vi.mock('../../../core/app-view-navigation-policy', () => ({
  installAppViewNavigationPolicy: vi.fn()
}))

vi.mock('../../../utils/renderer-url', () => ({
  getCoreBoxRendererUrl: vi.fn(() => 'http://127.0.0.1:5173')
}))

vi.mock('../../../hooks/use-electron-guard', () => ({
  useAliveWebContents: (view: { webContents?: { isDestroyed: () => boolean } } | null) =>
    view?.webContents && !view.webContents.isDestroyed() ? view.webContents : null
}))

vi.mock('./web-contents-view-guard', () => ({
  getLiveViewWebContents: (view: { webContents?: { isDestroyed: () => boolean } } | null) =>
    view?.webContents && !view.webContents.isDestroyed() ? view.webContents : null
}))

vi.mock('../../../utils/logger', () => ({
  createLogger: () => ({
    child: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    })
  })
}))

vi.mock('../../global-shortcon', () => ({
  shortcutModule: {
    getWindowShortcutAccelerator: vi.fn(() => null)
  }
}))

vi.mock('../../storage', () => ({
  getMainConfig: (...args: unknown[]) => mocks.getMainConfig(...args)
}))

vi.mock('../item-sdk', () => ({
  getBoxItemManager: () => ({ clear: vi.fn() })
}))

vi.mock('../ports/plugin-host-port', () => ({
  buildBoxToolPluginViewWebPreferences: (...args: unknown[]) => mocks.buildWebPreferences(...args),
  closeBoxToolPluginWebContents: (...args: unknown[]) => mocks.closePluginWebContents(...args),
  createBoxToolPluginViewNavigationPolicy: (...args: unknown[]) =>
    mocks.createNavigationPolicy(...args),
  hasBoxToolPluginManager: vi.fn(() => true),
  installBoxToolPluginViewNavigationPolicy: (...args: unknown[]) =>
    mocks.installNavigationPolicy(...args),
  registerBoxToolPluginWebContents: vi.fn(() => 'token'),
  resolveBoxToolPluginInjections: vi.fn(() => null),
  resolveBoxToolPluginViewSecurityProfile: vi.fn(() => ({
    candidateProfile: 'sandboxed',
    effectiveProfile: 'sandboxed',
    reason: 'default'
  })),
  setBoxToolActivePlugin: (...args: unknown[]) => mocks.setActivePlugin(...args),
  unregisterBoxToolPluginWebContents: vi.fn()
}))

vi.mock('./manager', () => ({
  coreBoxManager: {
    exitUIMode: () => mocks.exitUIMode()
  }
}))

vi.mock('./meta-overlay', () => ({
  metaOverlayManager: {
    ensureOnTop: (...args: unknown[]) => mocks.ensureOverlayOnTop(...args)
  }
}))

vi.mock('./view-cache', () => ({
  viewCacheManager: {
    get: (...args: unknown[]) => mocks.viewCacheGet(...args),
    set: (...args: unknown[]) => mocks.viewCacheSet(...args),
    release: (...args: unknown[]) => mocks.viewCacheRelease(...args),
    updateConfig: vi.fn(),
    cleanupStale: vi.fn()
  }
}))

import { PluginViewController } from './plugin-view-controller'

function createHostWindow() {
  const windowFocus = vi.fn()
  const addChildView = vi.fn()
  const removeChildView = vi.fn()
  const touchWindow = {
    window: {
      id: 1,
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 0, y: 0, width: 720, height: 600 }),
      contentView: { addChildView, removeChildView },
      webContents: { focus: windowFocus, isDestroyed: () => false }
    }
  } as unknown as TouchWindow
  return { touchWindow, windowFocus, addChildView, removeChildView }
}

function createPlugin(name = 'touch-translation'): TouchPlugin {
  return {
    name,
    displayName: 'Touch Translation',
    pluginPath: `/plugins/${name}`,
    sdkapi: 261011,
    dev: { enable: false, address: '', source: false },
    status: 'ENABLED',
    getActivationIdentity: () => ({ pluginName: name, activationId: 'act-1' })
  } as unknown as TouchPlugin
}

function createController(options: { dark?: boolean; window?: TouchWindow } = {}) {
  const host = createHostWindow()
  const applyThemeToView = vi.fn()
  const stopFollowingSystemTheme = vi.fn()
  const controller = new PluginViewController({
    headerHeight: 64,
    getCurrentWindow: () => options.window ?? host.touchWindow,
    getTransport: () =>
      ({
        broadcastPlugin: mocks.broadcastPlugin,
        broadcastToWindow: vi.fn()
      }) as never,
    getAppSettingConfig: () => ({ viewCache: { maxCachedViews: 0 } }) as never,
    applyThemeToView,
    stopFollowingSystemTheme,
    isCurrentThemeDark: () => options.dark ?? false,
    isAppDev: () => false
  })
  return { controller, host, applyThemeToView, stopFollowingSystemTheme }
}

describe('PluginViewController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.reset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('lets a ready Surface consume Escape via DOM keydown without exiting UI mode', async () => {
    const { controller } = createController()
    const plugin = createPlugin()
    const feature = {
      id: 'settings',
      interaction: { type: 'webcontent', path: '/settings', showInput: false }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      undefined,
      feature
    )
    const view = mocks.createdViews[0]!
    view.webContents.emit('dom-ready')

    const preventDefault = vi.fn()
    view.webContents.emit(
      'before-input-event',
      { preventDefault },
      { type: 'keyDown', key: 'Escape', isAutoRepeat: false }
    )

    // Must NOT block DOM keydown from reaching Surface modal/popover listeners
    expect(preventDefault).not.toHaveBeenCalled()
    expect(mocks.exitUIMode).not.toHaveBeenCalled()

    // Surface reports Escape was consumed (e.g. closed modal or cancelled IME)
    mocks.emitIpc(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, view.webContents.id, { handled: true })
    vi.advanceTimersByTime(200)
    expect(mocks.exitUIMode).not.toHaveBeenCalled()

    controller.detach()
  })

  it('exits UI mode when Surface reports Escape was unhandled, and ignores spoofed senders', async () => {
    const { controller } = createController()
    const plugin = createPlugin()
    const feature = {
      id: 'settings',
      interaction: { type: 'webcontent', path: '/settings', showInput: false }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      undefined,
      feature
    )
    const view = mocks.createdViews[0]!
    view.webContents.emit('dom-ready')

    view.webContents.emit(
      'before-input-event',
      { preventDefault: vi.fn() },
      { type: 'keyDown', key: 'Escape', isAutoRepeat: false }
    )

    // Unrelated sender ID must be ignored
    mocks.emitIpc(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, view.webContents.id + 999, { handled: true })
    expect(mocks.exitUIMode).not.toHaveBeenCalled()

    // Real attached view reports Escape was not consumed -> exits immediately
    mocks.emitIpc(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, view.webContents.id, { handled: false })
    expect(mocks.exitUIMode).toHaveBeenCalledTimes(1)

    controller.detach()
  })

  it('exits UI mode via fallback timeout if Surface does not acknowledge Escape, or immediately before dom-ready', async () => {
    const { controller } = createController()
    const plugin = createPlugin()
    const feature = {
      id: 'settings',
      interaction: { type: 'webcontent', path: '/settings', showInput: false }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      undefined,
      feature
    )
    const view = mocks.createdViews[0]!

    // Before dom-ready: exits immediately and prevents default
    const preReadyPrevent = vi.fn()
    view.webContents.emit(
      'before-input-event',
      { preventDefault: preReadyPrevent },
      { type: 'keyDown', key: 'Escape', isAutoRepeat: false }
    )
    expect(preReadyPrevent).toHaveBeenCalledTimes(1)
    expect(mocks.exitUIMode).toHaveBeenCalledTimes(1)

    // After dom-ready with unresponsive renderer: fallback timer exits UI mode
    mocks.exitUIMode.mockClear()
    view.webContents.emit('dom-ready')
    view.webContents.emit(
      'before-input-event',
      { preventDefault: vi.fn() },
      { type: 'keyDown', key: 'Escape', isAutoRepeat: false }
    )
    expect(mocks.exitUIMode).not.toHaveBeenCalled()
    vi.advanceTimersByTime(150)
    expect(mocks.exitUIMode).toHaveBeenCalledTimes(1)

    controller.detach()
  })

  it('preserves CoreBox input focus when showInput is true and focuses Surface when showInput is false', async () => {
    const plugin = createPlugin()

    // 1. showInput: true (fresh attach) -> must NOT steal focus on attach or dom-ready
    const { controller: showInputCtrl } = createController()
    const showInputFeature = {
      id: 'translate',
      interaction: { type: 'webcontent', path: '/', showInput: true, allowInput: true }
    } as IPluginFeature

    await showInputCtrl.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      undefined,
      showInputFeature
    )
    const showInputView = mocks.createdViews[0]!
    expect(showInputCtrl.isUIViewFocused()).toBe(false)
    showInputView.webContents.emit('dom-ready')
    expect(showInputView.webContents.focus).not.toHaveBeenCalled()
    showInputCtrl.detach()

    // 2. showInput: true (cache hit) -> must NOT call uiWebContents.focus(); keeps CoreBox input focus
    const { controller: cachedCtrl, host: cachedHost } = createController()
    const cachedView = mocks.makeView()
    mocks.viewCacheGet.mockReturnValueOnce({
      view: cachedView,
      plugin,
      feature: showInputFeature,
      url: 'file:///plugins/touch-translation/index.html'
    })
    await cachedCtrl.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      undefined,
      showInputFeature
    )
    expect(cachedView.webContents.focus).not.toHaveBeenCalled()
    expect(cachedHost.windowFocus).toHaveBeenCalledTimes(1)
    expect(cachedCtrl.isUIViewFocused()).toBe(false)
    cachedCtrl.detach()

    // 3. showInput: false (fresh attach) -> focuses Surface on dom-ready
    const { controller: hideInputCtrl } = createController()
    const hideInputFeature = {
      id: 'settings',
      interaction: {
        type: 'webcontent',
        path: '/settings.html',
        showInput: false,
        allowInput: false
      }
    } as IPluginFeature

    await hideInputCtrl.attach(
      'file:///plugins/touch-translation/settings.html',
      plugin,
      undefined,
      hideInputFeature
    )
    const hideInputView = mocks.createdViews.at(-1)!
    hideInputView.webContents.emit('dom-ready')
    expect(hideInputView.webContents.focus).toHaveBeenCalledTimes(1)
    hideInputCtrl.detach()
  })

  it('passes resolved dark theme state to preload webPreferences and strips leaked plugin-name initial query', async () => {
    const { controller, applyThemeToView } = createController({ dark: true })
    const plugin = createPlugin('touch-translation')
    const feature = {
      id: 'translate',
      interaction: { type: 'webcontent', path: '/', showInput: true, allowInput: true }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/touch-translation/index.html',
      plugin,
      { text: 'touch-translation' },
      feature
    )

    expect(mocks.buildWebPreferences).toHaveBeenCalledWith(
      'sandboxed',
      expect.objectContaining({
        themeStyle: expect.objectContaining({ dark: true })
      })
    )

    const view = mocks.createdViews[0]!
    view.webContents.emit('dom-ready')
    expect(applyThemeToView).toHaveBeenCalledWith(view)

    view.webContents.emit('did-finish-load')
    expect(mocks.broadcastPlugin).toHaveBeenCalledWith(
      'touch-translation',
      expect.any(String),
      expect.objectContaining({
        input: '',
        source: 'initial',
        query: expect.objectContaining({ text: '' })
      })
    )

    controller.detach()
  })

  it('does not poison uiView when navigation policy installation throws, allowing recovery on retry', async () => {
    const { controller, host } = createController()
    const plugin = createPlugin('clipboard-history')
    const feature = {
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature

    mocks.installNavigationPolicy.mockImplementationOnce(() => {
      throw new Error('Failed to register protocol: tfile')
    })

    await expect(
      controller.attach('file:///plugins/clipboard-history/index.html', plugin, undefined, feature)
    ).rejects.toThrow('Failed to register protocol: tfile')

    expect(controller.hasView()).toBe(false)
    expect(host.addChildView).not.toHaveBeenCalled()
    expect(mocks.closePluginWebContents).toHaveBeenCalledTimes(1)

    await controller.attach(
      'file:///plugins/clipboard-history/index.html',
      plugin,
      undefined,
      feature
    )
    expect(controller.hasView()).toBe(true)
    expect(host.addChildView).toHaveBeenCalledTimes(1)
    expect(mocks.createdViews.at(-1)?.webContents.loadURL).toHaveBeenCalledWith(
      'file:///plugins/clipboard-history/index.html'
    )
    controller.detach()
  })

  it('ensures MetaOverlay stays on top on cache hit and aborts stale in-flight attach after detach', async () => {
    const { controller, host } = createController()
    const plugin = createPlugin('clipboard-history')
    const feature = {
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature

    const cachedView = mocks.makeView()
    mocks.viewCacheGet.mockReturnValueOnce({
      view: cachedView,
      plugin,
      feature,
      url: 'file:///plugins/clipboard-history/index.html'
    })

    await controller.attach(
      'file:///plugins/clipboard-history/index.html',
      plugin,
      undefined,
      feature
    )
    expect(mocks.ensureOverlayOnTop).toHaveBeenCalledTimes(1)
    controller.detach()

    host.addChildView.mockClear()
    const deferred = Promise.withResolvers<object>()
    mocks.createNavigationPolicy.mockReturnValueOnce(deferred.promise)

    const pendingAttach = controller.attach(
      'file:///plugins/clipboard-history/index.html',
      plugin,
      undefined,
      feature
    )
    controller.detach()
    deferred.resolve({})
    await pendingAttach

    expect(controller.hasView()).toBe(false)
    expect(host.addChildView).not.toHaveBeenCalled()
  })

  it('replaces the attached view when attaching a different plugin feature', async () => {
    const { controller, host } = createController()
    const pluginA = createPlugin('plugin-a')
    const pluginB = createPlugin('plugin-b')
    const featureA = {
      id: 'a',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature
    const featureB = {
      id: 'b',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature

    await controller.attach('file:///plugins/plugin-a/index.html', pluginA, undefined, featureA)
    expect(controller.getAttachedPlugin()?.name).toBe('plugin-a')

    await controller.attach('file:///plugins/plugin-b/index.html', pluginB, undefined, featureB)
    expect(host.removeChildView).toHaveBeenCalledTimes(1)
    expect(controller.getAttachedPlugin()?.name).toBe('plugin-b')
    controller.detach()
  })

  it('ignores late dom-ready and did-finish-load callbacks from a replaced loading plugin view', async () => {
    const { controller } = createController()
    const pluginA = createPlugin('plugin-a')
    const pluginB = createPlugin('plugin-b')
    const featureA = {
      id: 'a',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature
    const featureB = {
      id: 'b',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/plugin-a/index.html',
      pluginA,
      { text: 'secret-for-a' },
      featureA
    )
    const viewA = mocks.createdViews[0]!

    await controller.attach('file:///plugins/plugin-b/index.html', pluginB, undefined, featureB)
    mocks.broadcastPlugin.mockClear()
    mocks.setActivePlugin.mockClear()

    // Stale load events from viewA must NOT reactivate plugin-a or deliver plugin-a's query to plugin-b.
    viewA.webContents.emit('dom-ready')
    viewA.webContents.emit('did-finish-load')

    expect(mocks.setActivePlugin).not.toHaveBeenCalledWith('plugin-a')
    expect(mocks.broadcastPlugin).not.toHaveBeenCalled()
    controller.detach()
  })

  it('clears attached state when the active view webContents is destroyed', async () => {
    const { controller } = createController()
    const plugin = createPlugin('clipboard-history')
    const feature = {
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/', showInput: true }
    } as IPluginFeature

    await controller.attach(
      'file:///plugins/clipboard-history/index.html',
      plugin,
      undefined,
      feature
    )
    controller.enableClipboardMonitoring(0b0111)
    plugin.status = PluginStatus.ACTIVE
    const view = mocks.createdViews[0]!
    view.webContents.emit('destroyed')

    expect(controller.hasView()).toBe(false)
    expect(controller.getAttachedPlugin()).toBeNull()
    expect(controller.getClipboardAllowedTypes()).toBe(0)
    expect(plugin.status).toBe(PluginStatus.ENABLED)
  })
})
