import type { AppSetting, DivisionBoxConfig, TuffQuery } from '@talex-touch/utils'
import type { IPluginFeature } from '@talex-touch/utils/plugin'
import type { DivisionBoxOpenResponse } from '@talex-touch/utils/transport/events/types'
import type { CoreBoxInputChangeRequest } from '@talex-touch/utils/transport/events/types'
import type { WebContentsView } from 'electron'
import type { TouchApp } from '../../../core/touch-app'
import type { TouchPlugin } from '../../plugin/plugin'
import type {
  BoxToolDetachedDivisionBoxSession,
  BoxToolDetachedUIViewReleaseResult
} from '../ports/surface-bridge-port'
import type { CoreBoxKeyEvent } from './key-event'
import type {
  CoreBoxFocusFailurePayload,
  CoreBoxFocusNativeSnapshot,
  CoreBoxFocusProbeResponse
} from '@talex-touch/utils/core-box/focus-diagnostics'
import type { SentryServiceModule } from '../../sentry/sentry-service'
import path from 'node:path'
import process from 'node:process'
import { DivisionBoxErrorCode, sleep, StorageList } from '@talex-touch/utils'
import { useWindowAnimation } from '@talex-touch/utils/animation/window-node'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { app, screen } from 'electron'
import { BoxWindowOption } from '../../../config/default'
import {
  CoreBoxWindowHiddenEvent,
  CoreBoxWindowShownEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import { isAutoDevtoolsDisabled } from '../../../core/acceptance-mode'
import { getRegisteredMainRuntime } from '../../../core/runtime-accessor'
import { TouchWindow } from '../../../core/touch-window'
import { TalexTouch } from '../../../types'
import { createLogger } from '../../../utils/logger'

import { getPermissionModule } from '../../permission'
import { getMainConfig, subscribeMainConfig } from '../../storage'
import {
  captureForegroundAppSnapshot,
  foregroundAppSnapshotStore
} from '../../system/foreground-app-snapshot'
import { closeBoxToolPluginWebContents } from '../ports/plugin-host-port'
import { getBoxToolSurfaceBridgePort } from '../ports/surface-bridge-port'
import { WindowBoundsController } from './bounds-controller'
import { CoreBoxFocusPolicy } from './focus-policy'
import { CoreBoxFocusDiagnostics } from './focus-diagnostics'
import { isBlockedCoreBoxFunctionKey } from './key-event'
import { coreBoxManager } from './manager'
import { metaOverlayManager } from './meta-overlay'
import { PluginViewController, type ExtractedCoreBoxUIView } from './plugin-view-controller'
import { CoreBoxThemeController } from './theme-controller'
import { viewCacheManager } from './view-cache'

export type { ThemeStyleConfig } from './theme-controller'

const coreBoxWindowLog = createLogger('CoreBox').child('Window')
export const COREBOX_WIDTH = 720
export const COREBOX_HEADER_HEIGHT = 56
export const COREBOX_MIN_HEIGHT = COREBOX_HEADER_HEIGHT
const COREBOX_HEIGHT_TARGET_TOLERANCE = 4
const COREBOX_ANIMATION_RETARGET_TOLERANCE = 12
const COREBOX_BLUR_HIDE_CONFIRM_MS = 120
const COREBOX_SHORTCUT_FOCUS_GRACE_MS = 1500
const COREBOX_DEFAULT_FOCUS_GRACE_MS = 500

const windowAnimation = useWindowAnimation()

/**
 * @class WindowManager
 * @description
 * 负责所有与 BrowserWindow 相关的操作。
 */
export class WindowManager {
  private static instance: WindowManager
  public windows: TouchWindow[] = []
  private _touchApp: TouchApp | null = null
  private readonly themeController = new CoreBoxThemeController()
  private readonly pluginViewController = new PluginViewController({
    headerHeight: COREBOX_HEADER_HEIGHT,
    getCurrentWindow: () => this.current,
    getTransport: () => this.getTransport(),
    getAppSettingConfig: () => this.getAppSettingConfig(),
    applyThemeToView: (view) => this.themeController.applyToView(view),
    stopFollowingSystemTheme: () => this.themeController.stopFollowingSystem(),
    isCurrentThemeDark: () => this.themeController.isDark,
    isAppDev: () => this.touchApp.version === TalexTouch.AppVersion.DEV
  })

  private readonly boundsController = new WindowBoundsController({
    defaultWidth: COREBOX_WIDTH,
    minHeight: COREBOX_MIN_HEIGHT,
    animationRetargetTolerance: COREBOX_ANIMATION_RETARGET_TOLERANCE,
    syncOverlayBounds: () => metaOverlayManager.updateBounds()
  })

  private readonly focusPolicy = new CoreBoxFocusPolicy()
  private appSettingUnsubscribe: (() => void) | null = null
  private creationPromise: Promise<TouchWindow> | null = null
  private pendingHideTimer: NodeJS.Timeout | null = null
  private pendingShowFocusTimer: NodeJS.Timeout | null = null
  private focusTelemetry: Promise<SentryServiceModule> | null = null
  private focusWindow: TouchWindow | null = null
  private readonly focusDiagnostics = new CoreBoxFocusDiagnostics({
    readNative: () => this.readFocusSnapshot(),
    dispatchProbe: (request) => {
      const window = this.focusWindow?.window
      if (!window || window.isDestroyed()) throw new Error('COREBOX_FOCUS_WINDOW_MISSING')
      this.getTransport().broadcastToWindow(window.id, CoreBoxEvents.ui.focusProbe, request)
    },
    emit: (record) => {
      coreBoxWindowLog[record.severity === 'error' ? 'error' : 'info']('CoreBox focus diagnostic', {
        meta: { ...record }
      })
      this.focusTelemetry ??= import('../../sentry/sentry-service').then(({ getSentryService }) =>
        getSentryService()
      )
      void this.focusTelemetry
        .then((service) => service.recordCoreBoxFocus(record))
        .catch(() =>
          coreBoxWindowLog.error('CoreBox focus telemetry unavailable', {
            meta: {
              code: 'COREBOX_FOCUS_TELEMETRY_FAILED',
              summonId: record.summonId,
              sampleIndex: record.sampleIndex
            }
          })
        )
    }
  })

  private readFocusSnapshot(): CoreBoxFocusNativeSnapshot {
    const currentWindow = this.focusWindow?.window
    const window = currentWindow && !currentWindow.isDestroyed() ? currentWindow : undefined
    const plugin = this.pluginViewController.getFocusSnapshot()
    const meta = metaOverlayManager.getFocusSnapshot()
    return {
      windowId: window?.id,
      windowAlive: window !== undefined,
      visible: window?.isVisible() === true,
      windowFocused: window?.isFocused() === true,
      webContentsFocused:
        window !== undefined && !window.webContents.isDestroyed() && window.webContents.isFocused(),
      pluginActive: coreBoxManager.isUIMode && plugin.active,
      pluginFocused: plugin.focused,
      metaVisible: meta.visible,
      metaFocused: meta.focused
    }
  }

  public get focusSummonId(): string | undefined {
    return this.focusDiagnostics.summonId
  }

  public async stopFocusDiagnosticsForShutdown(): Promise<void> {
    this.focusDiagnostics.cancel('shutdown')
    // Cancellation records use the lazy telemetry sink; let them reach it before draining.
    const telemetry = await this.focusTelemetry
    await telemetry?.flushCoreBoxFocusOnShutdown()
  }

  public receiveFocusProbe(payload: CoreBoxFocusProbeResponse, senderId: number): void {
    if (this.focusWindow?.window.webContents.id !== senderId) return
    this.focusDiagnostics.receiveProbe(payload)
  }

  public recordRendererFocusFailure(payload: CoreBoxFocusFailurePayload, senderId: number): void {
    if (this.focusWindow?.window.webContents.id !== senderId) return
    if (
      !payload ||
      typeof payload.summonId !== 'string' ||
      !this.focusDiagnostics.isCurrent(payload.summonId)
    )
      return
    if (
      payload?.code !== 'COREBOX_FOCUS_REQUEST_FAILED' &&
      payload?.code !== 'COREBOX_FOCUS_INPUT_REQUEST_FAILED'
    )
      return
    if (
      typeof payload.documentFocused !== 'boolean' ||
      typeof payload.inputPresent !== 'boolean' ||
      typeof payload.inputFocused !== 'boolean'
    ) {
      this.focusDiagnostics.record(
        'renderer-focus',
        'COREBOX_FOCUS_RENDERER_INVALID_REPLY',
        true,
        payload.summonId
      )
      return
    }
    this.focusDiagnostics.record('renderer-focus', payload.code, true, payload.summonId, {
      documentFocused: payload.documentFocused,
      inputPresent: payload.inputPresent,
      inputFocused: payload.inputFocused,
      summonId: payload.summonId
    })
  }

  public focusFromRenderer(): boolean {
    const window = this.current?.window
    if (!window || window.isDestroyed()) {
      this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_WINDOW_MISSING', true)
      return false
    }
    try {
      window.focus()
      this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_REQUESTED')
      return window.isFocused()
    } catch (error) {
      this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_FOCUS_FROM_RENDERER_FAILED', true)
      throw error
    }
  }

  private get touchApp(): TouchApp {
    if (!this._touchApp) {
      this._touchApp = getRegisteredMainRuntime<TalexEvents>('core-box').app
    }
    return this._touchApp
  }

  private getTransport(): ReturnType<typeof getTuffTransportMain> {
    const channel = this.touchApp.channel
    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    return getTuffTransportMain(channel, keyManager)
  }

  private scheduleBlurHide(window: TouchWindow): void {
    this.focusPolicy.scheduleBlurHide(async () => {
      if (this.isPinned()) return
      if (this.focusPolicy.isBlurHideSuppressed()) return
      if (this.current !== window || window.window.isDestroyed() || !window.window.isVisible()) {
        return
      }
      if (window.window.isFocused()) return

      if (coreBoxManager.isUIMode) {
        await sleep(17)
        if (
          this.pluginViewController.isUIViewFocused() ||
          this.focusPolicy.isBlurHideSuppressed() ||
          window.window.isDestroyed() ||
          window.window.isFocused()
        ) {
          return
        }
      }

      if (this.focusDiagnostics.monitoring) {
        this.focusDiagnostics.record('window-blur', 'COREBOX_FOCUS_UNEXPECTED_HIDE', true)
      }

      coreBoxManager.trigger(false)
    }, COREBOX_BLUR_HIDE_CONFIRM_MS)
  }

  public static getInstance(): WindowManager {
    if (!WindowManager.instance) {
      WindowManager.instance = new WindowManager()
    }
    return WindowManager.instance
  }

  public get current(): TouchWindow | undefined {
    return this.windows[this.windows.length - 1]
  }

  public getAttachedPlugin(): TouchPlugin | null {
    return this.pluginViewController.getAttachedPlugin()
  }

  public setPluginViewMetaBlur(blurred: boolean): void {
    this.pluginViewController.setMetaOverlayBlur(blurred)
  }

  /**
   * Enable input monitoring for attached UI view
   */
  public enableInputMonitoring(): void {
    this.pluginViewController.enableInputMonitoring()
  }

  /**
   * Enable clipboard monitoring for specified types
   */
  public enableClipboardMonitoring(types: number): void {
    this.pluginViewController.enableClipboardMonitoring(types)
  }

  /**
   * Check if clipboard change should be forwarded to plugin based on allowed types
   * @param itemType - The type of clipboard item ('text' | 'image' | 'files')
   * @returns true if the plugin should receive this clipboard change
   */
  public shouldForwardClipboardChange(itemType: 'text' | 'image' | 'files'): boolean {
    return this.pluginViewController.shouldForwardClipboardChange(itemType)
  }

  /**
   * Get current clipboard allowed types
   */
  public getClipboardAllowedTypes(): number {
    return this.pluginViewController.getClipboardAllowedTypes()
  }

  /**
   * Send input change to UI view if allowed
   */
  public forwardInputChange(payload: CoreBoxInputChangeRequest): void {
    this.pluginViewController.forwardInputChange(payload)
  }

  public async ensureCreated(): Promise<TouchWindow> {
    if (this.creationPromise) return await this.creationPromise

    const current = this.current
    if (current && !current.window.isDestroyed()) return current
    this.windows = this.windows.filter((candidate) => !candidate.window.isDestroyed())

    const creation = this.create()
    this.creationPromise = creation
    try {
      return await creation
    } finally {
      if (this.creationPromise === creation) this.creationPromise = null
    }
  }

  /**
   * 创建并初始化一个新的 CoreBox 窗口。
   */
  public async create(): Promise<TouchWindow> {
    const window = new TouchWindow({ ...BoxWindowOption })
    this.windows.push(window)

    this.ensureAppSettingSubscription()
    const pinned = this.resolvePinnedFromSettings()
    this.focusPolicy.setPinned(pinned)
    this.applyPinnedStateToWindow(window, pinned)

    windowAnimation.changeWindow(window)

    window.window.webContents.on('dom-ready', () => {
      this.getTransport().broadcastToWindow(window.window.id, CoreBoxEvents.ui.trigger, {
        id: window.window.webContents.id,
        show: window.window.isVisible()
      })
    })

    let wasVisibleBeforeReload = false

    window.window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return

      if (isBlockedCoreBoxFunctionKey(input.key)) {
        event.preventDefault()
        return
      }

      if (input.key === 'r' && (input.control || input.meta)) {
        if (app.isPackaged) {
          event.preventDefault()
          return
        }
        wasVisibleBeforeReload = window.window.isVisible()
        this.pluginViewController.reloadView()
      }
    })

    window.window.webContents.on('did-finish-load', () => {
      // dom-ready may precede renderer transport registration; publish the authoritative native
      // state again after the page finishes loading so hidden CoreBox work is suspended.
      this.getTransport().broadcastToWindow(window.window.id, CoreBoxEvents.ui.trigger, {
        id: window.window.webContents.id,
        show: wasVisibleBeforeReload || window.window.isVisible(),
        summonId: this.focusWindow === window ? this.focusSummonId : undefined
      })
      wasVisibleBeforeReload = false
    })

    window.window.addListener('closed', () => {
      if (this.focusWindow === window && this.focusDiagnostics.monitoring) {
        this.focusDiagnostics.record('cancel', 'COREBOX_FOCUS_DESTROYED', true)
      }
      this.windows = this.windows.filter((w) => w !== window)
      metaOverlayManager.destroy()
      coreBoxWindowLog.debug('BoxWindow closed')
    })

    window.window.on('show', () => {
      coreBoxManager.syncVisibility(true)
    })

    window.window.on('hide', () => {
      if (this.focusWindow === window && this.focusDiagnostics.monitoring) {
        this.focusDiagnostics.record('window-blur', 'COREBOX_FOCUS_UNEXPECTED_HIDE', true)
      }
      this.focusPolicy.clearPendingBlurHide()
      coreBoxManager.syncVisibility(false)
    })

    window.window.on('focus', () => {
      if (this.focusWindow === window)
        this.focusDiagnostics.record('window-focus', 'COREBOX_FOCUS_OK')
      this.focusPolicy.clearPendingBlurHide()
    })

    window.window.on('blur', async () => {
      if (this.focusWindow === window)
        this.focusDiagnostics.record('window-blur', 'COREBOX_FOCUS_WINDOW_NOT_FOCUSED')
      if (this.isPinned()) {
        return
      }

      if (this.focusPolicy.isBlurHideSuppressed()) {
        return
      }

      const isUIMode = coreBoxManager.isUIMode

      if (!isUIMode) {
        this.scheduleBlurHide(window)
        return
      }

      await sleep(17)

      if (
        !this.pluginViewController.isUIViewFocused() &&
        !this.focusPolicy.isBlurHideSuppressed()
      ) {
        this.scheduleBlurHide(window)
      }
    })

    window.window.on('resize', () => {
      if (
        !this.pluginViewController.hasView() ||
        this.current !== window ||
        window.window.isDestroyed()
      ) {
        return
      }

      try {
        this.pluginViewController.resizeToWindow(window.window)
      } catch (error) {
        coreBoxWindowLog.warn('Failed to update UI view bounds on resize', { error })
      }

      metaOverlayManager.updateBounds()
    })

    await sleep(200)
    try {
      if (app.isPackaged || this.touchApp.version === TalexTouch.AppVersion.RELEASE) {
        const url = path.join(__dirname, '..', 'renderer', 'index.html')
        await window.loadFile(url, {
          devtools: this.touchApp.version === TalexTouch.AppVersion.DEV && !isAutoDevtoolsDisabled()
        })
      } else {
        const url = process.env.ELECTRON_RENDERER_URL as string
        await window.loadURL(url)
        if (!isAutoDevtoolsDisabled()) window.openDevTools({ mode: 'detach' })
      }

      if (!coreBoxManager.showCoreBox) window.window.hide()
    } catch (error) {
      coreBoxWindowLog.error('Failed to load content in new box window', { error })
      if (!window.window.isDestroyed()) window.window.destroy()
      throw error
    }

    coreBoxWindowLog.debug('NewBox created, WebContents loaded')

    return window
  }

  public updatePosition(window: TouchWindow, curScreen?: Electron.Display): void {
    this.boundsController.updatePosition(window.window, curScreen ?? this.getCurScreen())
  }

  /**
   * Show CoreBox window
   * @param triggeredByShortcut - Whether this show was triggered by keyboard shortcut
   */
  public show(
    triggeredByShortcut: boolean = false,
    existingSummonId?: string,
    targetScreen?: Electron.Display
  ): void {
    const summonId =
      existingSummonId ??
      this.focusDiagnostics.start(triggeredByShortcut ? 'shortcut' : 'programmatic')
    if (!existingSummonId) this.focusWindow = null
    if (!this.focusDiagnostics.isCurrent(summonId)) return
    const createFailed = (error: unknown) => {
      if (!this.focusDiagnostics.isCurrent(summonId)) return
      this.focusDiagnostics.record('show', 'COREBOX_FOCUS_CREATE_FAILED', true, summonId)
      this.focusDiagnostics.cancel('create-failed')
      coreBoxWindowLog.error('Failed to create CoreBox for show', { error })
    }
    if (this.creationPromise) {
      void this.creationPromise
        .then(() => this.show(triggeredByShortcut, summonId, targetScreen))
        .catch(createFailed)
      return
    }
    const window = this.current
    if (!window || window.window.isDestroyed()) {
      void this.ensureCreated()
        .then(() => this.show(triggeredByShortcut, summonId, targetScreen))
        .catch(createFailed)
      return
    }
    this.focusWindow = window
    try {
      this.getTransport().broadcastToWindow(window.window.id, CoreBoxEvents.ui.focusSession, {
        summonId
      })
    } catch {
      this.focusDiagnostics.record(
        'renderer-focus',
        'COREBOX_FOCUS_RENDERER_INVALID_REPLY',
        true,
        summonId
      )
    }
    this.clearPendingVisibilityTimers()
    // Before anything below takes focus: the recommendation context wants the
    // app the user was in, and every later query answers "Touch".
    captureForegroundAppSnapshot()
    this.focusPolicy.clearPendingBlurHide()
    this.boundsController.stopAnimation()
    this.updatePosition(window, targetScreen)

    const shouldFocus =
      triggeredByShortcut || coreBoxManager.isUIMode || this.pluginViewController.hasView()
    this.focusPolicy.beginFocusGrace(
      triggeredByShortcut ? COREBOX_SHORTCUT_FOCUS_GRACE_MS : COREBOX_DEFAULT_FOCUS_GRACE_MS
    )
    // The box window is an NSPanel (`type: 'panel'` in BoxWindowOption), which on macOS carries
    // NSWindowStyleMaskNonactivatingPanel: `show()` + `focus()` below takes key focus — the box
    // receives typing — without activating Tuff. Activating is what drags every other Tuff window
    // in front of the app the user came from, so this path must never do it. Windows and Linux
    // have no non-activating equivalent and still need the app-level focus to receive input.
    if (triggeredByShortcut && process.platform !== 'darwin') {
      try {
        try {
          app.focus({ steal: true })
        } catch {
          app.focus()
        }
      } catch (error) {
        this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_REQUEST_FAILED', true, summonId)
        throw error
      }
    }

    // Native visibility can run renderer onShow before the canonical show event arrives.
    // Publish shortcut intent before exposing the window so AutoPaste sees the correct trigger.
    if (triggeredByShortcut) {
      this.getTransport().broadcastToWindow(
        window.window.id,
        CoreBoxEvents.ui.shortcutTriggered,
        undefined
      )
    }

    try {
      if (process.platform === 'darwin') this.applyMacPanelBehaviour(window)
      if (shouldFocus) {
        window.window.show()
        if (triggeredByShortcut) {
          window.window.moveTop()
          try {
            window.window.focus()
            this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_REQUESTED', false, summonId)
          } catch (error) {
            this.focusDiagnostics.record(
              'native-focus',
              'COREBOX_FOCUS_REQUEST_FAILED',
              true,
              summonId
            )
            throw error
          }
        }
      } else {
        window.window.showInactive()
      }
    } catch (error) {
      this.focusDiagnostics.record('show', 'COREBOX_FOCUS_SHOW_FAILED', true, summonId)
      this.focusDiagnostics.cancel('show-failed')
      throw error
    }
    this.focusDiagnostics.shown(summonId)
    this.getTransport().broadcastToWindow(window.window.id, CoreBoxEvents.ui.trigger, {
      id: window.window.webContents.id,
      show: true,
      summonId
    })
    touchEventBus.emit(TalexEvents.COREBOX_WINDOW_SHOWN, new CoreBoxWindowShownEvent())

    // The action panel is one keystroke away from here, and building its renderer on that
    // keystroke gates the panel on a renderer cold start. Deferred inside prewarm() so it does not
    // land in this frame's reveal.
    metaOverlayManager.prewarm()

    if (triggeredByShortcut) {
      this.getTransport().broadcastToWindow(
        window.window.id,
        CoreBoxEvents.ui.shortcutTriggered,
        undefined
      )
    }
    this.pendingShowFocusTimer = setTimeout(() => {
      this.pendingShowFocusTimer = null
      if (window.window.isDestroyed()) return
      try {
        window.window.focus()
        this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_REQUESTED', false, summonId)
        if (coreBoxManager.isUIMode) {
          this.pluginViewController.focusView()
        }
      } catch (error) {
        this.focusDiagnostics.record('native-focus', 'COREBOX_FOCUS_REQUEST_FAILED', true, summonId)
        throw error
      }
    }, 100)
  }

  private clearPendingVisibilityTimers(): void {
    if (this.pendingHideTimer) {
      clearTimeout(this.pendingHideTimer)
      this.pendingHideTimer = null
    }
    if (this.pendingShowFocusTimer) {
      clearTimeout(this.pendingShowFocusTimer)
      this.pendingShowFocusTimer = null
    }
  }

  /**
   * Hide the CoreBox window.
   *
   * Only the window is hidden, never the application: `show()` does not activate Tuff on macOS,
   * so the app the user came from is still frontmost and gets the keyboard back on its own.
   * Hiding the application here would instead un-hide every Tuff window on the next activation.
   */
  public hide(options: { immediate?: boolean } = {}): void {
    this.clearPendingVisibilityTimers()
    this.focusDiagnostics.cancel('hidden')
    foregroundAppSnapshotStore.clear()
    const window = this.current
    if (!window) return
    if (window.window.isDestroyed()) return

    this.boundsController.stopAnimation()
    this.getTransport().broadcastToWindow(window.window.id, CoreBoxEvents.ui.trigger, {
      id: window.window.webContents.id,
      show: false
    })
    touchEventBus.emit(TalexEvents.COREBOX_WINDOW_HIDDEN, new CoreBoxWindowHiddenEvent())

    if (options.immediate === true) {
      window.window.hide()
      return
    }

    if (process.platform !== 'darwin') {
      try {
        window.window.setPosition(-1000000, -1000000)
      } catch (error) {
        coreBoxWindowLog.warn('Failed to move window offscreen before hide', { error })
      }
    }

    this.pendingHideTimer = setTimeout(() => {
      this.pendingHideTimer = null
      if (window.window.isDestroyed()) return
      window.window.hide()
    }, 100)
  }

  public expand(
    options: { length?: number; forceMax?: boolean; height?: number } = {},
    isUIMode: boolean = false
  ): void {
    const { length = 0, forceMax = false, height: customHeight } = options
    const effectiveLength = length > 0 ? length : 1

    // Priority: customHeight > isUIMode > forceMax > calculated from length
    let height: number
    if (typeof customHeight === 'number' && customHeight > 0) {
      height = Math.max(COREBOX_MIN_HEIGHT, Math.min(customHeight, 600))
    } else if (isUIMode) {
      height = 600
    } else if (forceMax) {
      height = 600
    } else {
      height = Math.min(effectiveLength * 48 + 65, 600)
    }

    const currentWindow = this.current
    if (currentWindow) {
      const display = currentWindow.window.isVisible()
        ? this.getDisplayForWindow(currentWindow)
        : this.getCurScreen()
      const bounds = this.boundsController.calculateBounds(display, {
        width: COREBOX_WIDTH,
        height
      })
      if (!bounds) return

      const settings = this.getAppSettingConfig()
      const animationEnabled = settings.animation?.coreBoxResize === true

      if (currentWindow.window.isVisible() && animationEnabled) {
        this.boundsController.animate(currentWindow.window, bounds, { minHeight: height })
      } else {
        this.boundsController.stopAnimation()
        try {
          this.boundsController.setBounds(currentWindow.window, bounds)
          currentWindow.window.setMinimumSize(COREBOX_WIDTH, height)
        } catch (error) {
          coreBoxWindowLog.error('Failed to update window bounds', { error })
        }
      }
    } else {
      coreBoxWindowLog.error('No current window available for expansion')
    }

    coreBoxWindowLog.debug('Expanded window constraints updated')
  }

  public shrink(): void {
    if (this.pluginViewController.hasView()) {
      coreBoxWindowLog.debug('UI view is attached during shrink, detaching before shrinking')
      this.detachUIView()
    }

    const currentWindow = this.current
    if (currentWindow) {
      const display = currentWindow.window.isVisible()
        ? this.getDisplayForWindow(currentWindow)
        : this.getCurScreen()
      const bounds = this.boundsController.calculateBounds(display, {
        width: COREBOX_WIDTH,
        height: COREBOX_MIN_HEIGHT
      })
      if (!bounds) return

      const currentBounds = this.boundsController.getCurrentBounds(currentWindow.window)
      if (
        Math.abs(currentBounds.x - bounds.x) < 3 &&
        Math.abs(currentBounds.y - bounds.y) < 3 &&
        Math.abs(currentBounds.width - bounds.width) < 3 &&
        Math.abs(currentBounds.height - bounds.height) < 5
      ) {
        return
      }

      const settings = this.getAppSettingConfig()
      const logVerbose =
        settings.searchEngine?.logsEnabled === true || settings.diagnostics?.verboseLogs === true
      const animationEnabled = settings.animation?.coreBoxResize === true

      if (currentWindow.window.isVisible() && animationEnabled) {
        this.boundsController.animate(currentWindow.window, bounds, {
          minHeight: COREBOX_MIN_HEIGHT
        })
        coreBoxWindowLog.debug('Shrunk window to compact mode')
      } else {
        this.boundsController.stopAnimation()
        const restoreResizable = this.boundsController.prepareTemporaryResize(currentWindow.window)
        try {
          currentWindow.window.setMinimumSize(COREBOX_WIDTH, COREBOX_MIN_HEIGHT)
          this.boundsController.setBounds(currentWindow.window, bounds)
          const [, minHeightAfter] = currentWindow.window.getMinimumSize()
          const finalBounds = currentWindow.window.getBounds()
          const shrinkMeta = {
            targetHeight: bounds.height,
            finalHeight: finalBounds.height,
            minHeightAfter,
            visible: currentWindow.window.isVisible()
          }
          if (logVerbose) {
            coreBoxWindowLog.info('CoreBox shrink applied', { meta: shrinkMeta })
          } else {
            coreBoxWindowLog.debug('CoreBox shrink applied', { meta: shrinkMeta })
          }
        } catch (error) {
          coreBoxWindowLog.error('Failed to update window bounds', { error })
        } finally {
          restoreResizable()
        }
      }
    } else {
      coreBoxWindowLog.debug('CoreBox window is not created yet, skipping shrink')
    }
  }

  /**
   * The height a CoreBox window is settling at: an in-flight resize animation's target, else its
   * current height. `null` when there is no live window.
   */
  public getSettledHeight(targetWindow?: TouchWindow): number | null {
    const currentWindow = targetWindow ?? this.current
    if (!currentWindow || currentWindow.window.isDestroyed()) return null
    return this.boundsController.getTargetHeight(currentWindow.window)
  }

  /**
   * Whether a CoreBox window is still resizing: an animated `setHeight` (`animation.coreBoxResize`)
   * has not reached its target yet. A resize without the animation lands at once, so it never is.
   */
  public isResizing(targetWindow?: TouchWindow): boolean {
    const currentWindow = targetWindow ?? this.current
    if (!currentWindow || currentWindow.window.isDestroyed()) return false
    return this.boundsController.isAnimating()
  }

  /**
   * Set CoreBox to a specific height (called from frontend)
   */
  public setHeight(height: number, targetWindow?: TouchWindow): void {
    const safeHeight = Math.round(Math.max(COREBOX_MIN_HEIGHT, Math.min(height, 600)))

    const currentWindow = targetWindow ?? this.current
    if (!currentWindow) {
      coreBoxWindowLog.error('No current window available for setHeight')
      return
    }

    const isVisible = currentWindow.window.isVisible()
    if (!isVisible) {
      coreBoxWindowLog.debug('Skip setting height for hidden CoreBox window')
      return
    }

    // Skip if already at target height (within tolerance)
    const currentHeight = this.boundsController.getCurrentHeight(currentWindow.window)
    if (Math.abs(currentHeight - safeHeight) < COREBOX_HEIGHT_TARGET_TOLERANCE) {
      return
    }

    const display = this.getDisplayForWindow(currentWindow)
    const bounds = this.boundsController.calculateBounds(display, {
      width: COREBOX_WIDTH,
      height: safeHeight
    })
    if (!bounds) return

    const settings = this.getAppSettingConfig()
    const logVerbose =
      settings.searchEngine?.logsEnabled === true || settings.diagnostics?.verboseLogs === true
    const animationEnabled = settings.animation?.coreBoxResize === true

    if (isVisible && animationEnabled) {
      this.boundsController.animate(currentWindow.window, bounds, { minHeight: safeHeight })
    } else {
      this.boundsController.stopAnimation()
      const restoreResizable = this.boundsController.prepareTemporaryResize(currentWindow.window)
      try {
        currentWindow.window.setMinimumSize(COREBOX_WIDTH, safeHeight)
        this.boundsController.setBounds(currentWindow.window, bounds)
        const [, minHeightAfter] = currentWindow.window.getMinimumSize()
        const finalBounds = currentWindow.window.getBounds()
        const setHeightMeta = {
          targetHeight: safeHeight,
          finalHeight: finalBounds.height,
          minHeightAfter,
          visible: currentWindow.window.isVisible()
        }
        if (logVerbose) {
          coreBoxWindowLog.info('CoreBox setHeight applied', { meta: setHeightMeta })
        } else {
          coreBoxWindowLog.debug('CoreBox setHeight applied', { meta: setHeightMeta })
        }
      } catch (error) {
        coreBoxWindowLog.error('Failed to set window height', { error })
      } finally {
        restoreResizable()
      }
    }

    coreBoxWindowLog.debug(`Window height set to ${safeHeight}px`)
  }

  /**
   * Set custom vertical position offset for CoreBox (0-1 = 0%-100% from top)
   */
  public setPositionOffset(topPercent: number): void {
    const safePercent = this.boundsController.setPositionOffset(topPercent)

    const currentWindow = this.current
    if (currentWindow && currentWindow.window.isVisible()) {
      this.updatePosition(currentWindow)
    }

    coreBoxWindowLog.debug(`Position offset set to ${Math.round(safePercent * 100)}% from top`)
  }

  /**
   * Reset position offset to default (35% for collapsed)
   */
  public resetPositionOffset(): void {
    this.boundsController.resetPositionOffset()
    coreBoxWindowLog.debug('Position offset reset to default')
  }

  public getCurScreen(): Electron.Display {
    try {
      const cursorPoint = screen.getCursorScreenPoint()
      const curScreen = screen.getDisplayNearestPoint(cursorPoint)

      if (!curScreen) {
        coreBoxWindowLog.warn('No screen found for cursor point, using primary display')
        return screen.getPrimaryDisplay()
      }

      return curScreen
    } catch (error) {
      coreBoxWindowLog.error('Error getting current screen', { error })

      return screen.getPrimaryDisplay()
    }
  }

  private getDisplayForWindow(window: TouchWindow): Electron.Display {
    try {
      if (!window.window.isDestroyed()) {
        return screen.getDisplayMatching(window.window.getBounds())
      }
    } catch (error) {
      coreBoxWindowLog.warn('Failed to get display for window, falling back to cursor screen', {
        error
      })
    }

    return this.getCurScreen()
  }

  public getAppSettingConfig(): AppSetting {
    return getMainConfig(StorageList.APP_SETTING) as AppSetting
  }

  private ensureAppSettingSubscription(): void {
    if (this.appSettingUnsubscribe) {
      return
    }

    this.appSettingUnsubscribe = subscribeMainConfig(StorageList.APP_SETTING, (settings) => {
      this.setPinned(settings.tools?.autoHide === false)
    })
  }

  public stopAppSettingSubscription(): void {
    if (!this.appSettingUnsubscribe) {
      return
    }

    this.appSettingUnsubscribe()
    this.appSettingUnsubscribe = null
  }

  public destroy(): void {
    this.clearPendingVisibilityTimers()
    this.focusDiagnostics.cancel('shutdown')
    metaOverlayManager.destroy()
    for (const window of this.windows) {
      if (!window.window.isDestroyed()) window.window.destroy()
    }
    this.windows = []
    this.stopAppSettingSubscription()
  }

  private resolvePinnedFromSettings(): boolean {
    const settings = this.getAppSettingConfig()
    return settings?.tools?.autoHide === false
  }

  /**
   * Pin the CoreBox popup across all macOS Spaces.
   *
   * When pinned: the search window is always-on-top across every Space so
   * the user can invoke CoreBox from anywhere without switching.
   * When unpinned: window follows its parent Space (default macOS behavior).
   *
   * macOS is the exception on the Space part: showing the box no longer activates Tuff, so macOS
   * no longer switches the user to the box's Space either. Without joining every Space — the
   * fullscreen ones included — an unpinned box summoned from a fullscreen app would open on a
   * Space the user cannot see. Same collection behaviour the assistant windows already ask for.
   */
  private applyPinnedStateToWindow(window: TouchWindow, pinned: boolean): void {
    if (window.window.isDestroyed()) return

    if (process.platform === 'darwin') {
      this.applyMacPanelBehaviour(window)
      return
    }

    window.window.setVisibleOnAllWorkspaces(pinned)
    if (pinned) {
      window.window.setAlwaysOnTop(true, 'floating')
      return
    }

    window.window.setAlwaysOnTop(false)
  }

  /**
   * The two macOS traits the box needs now that showing it no longer activates Tuff.
   *
   * Joining every Space keeps it reachable from a fullscreen app, and the floating level keeps it
   * above the frontmost application's windows — an inactive app's window is otherwise ordered
   * below them. Applied at creation and re-asserted on every show: the traits do survive
   * hide/show on their own, but re-applying is idempotent and costs nothing next to a window that
   * silently opens behind whatever the user is looking at.
   */
  private applyMacPanelBehaviour(window: TouchWindow): void {
    if (window.window.isDestroyed()) return
    // NSPanel already supports fullscreen Spaces. Do not transform the whole app into
    // a UIElement here: Electron's default transform hides the main/onboarding window.
    window.window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    window.window.setAlwaysOnTop(true, 'floating')
  }

  public setPinned(pinned: boolean): void {
    if (this.isPinned() === pinned) return

    this.focusPolicy.setPinned(pinned)

    for (const window of this.windows) {
      this.applyPinnedStateToWindow(window, pinned)
    }
  }

  public isPinned(): boolean {
    return this.focusPolicy.isPinned()
  }

  public async attachUIView(
    url: string,
    plugin?: TouchPlugin,
    query?: TuffQuery,
    feature?: IPluginFeature
  ): Promise<void> {
    await this.pluginViewController.attach(url, plugin, query, feature)
  }

  public detachUIView(): void {
    this.pluginViewController.detach()
  }

  public sendToUIView(channel: string, ...args: unknown[]): void {
    this.pluginViewController.sendToUIView(channel, ...args)
  }

  /**
   * Sends a channel message to the attached plugin UI view.
   *
   * @param eventName - The event name to send
   * @param data - Optional data payload
   */
  public sendChannelMessageToUIView(eventName: string, data?: unknown): void {
    this.pluginViewController.sendChannelMessageToUIView(eventName, data)
  }

  public getUIView(): WebContentsView | undefined {
    return this.pluginViewController.getUIView()
  }

  /**
   * Extracts the UI view from CoreBox without destroying it.
   * Used for transferring the view to a DivisionBox window.
   * @returns The extracted UI view and plugin, or null if no view is attached
   */
  public extractUIView(): ExtractedCoreBoxUIView | null {
    return this.pluginViewController.extractUIView()
  }

  /**
   * Transfers the currently owned plugin view into a DivisionBox.
   * The plugin identity comes from the extracted main-process view, never renderer payload.
   */
  public async detachUIViewToDivisionBox(initialInput = ''): Promise<DivisionBoxOpenResponse> {
    const failure = (error: unknown, fallbackMessage: string): DivisionBoxOpenResponse => {
      const candidateCode = (error as { code?: unknown } | null)?.code
      const code = Object.values(DivisionBoxErrorCode).includes(
        candidateCode as DivisionBoxErrorCode
      )
        ? (candidateCode as DivisionBoxErrorCode)
        : DivisionBoxErrorCode.STATE_ERROR
      return {
        success: false,
        error: {
          code,
          message: error instanceof Error ? error.message : fallbackMessage
        }
      }
    }

    const sourceWindow = this.current
    if (!sourceWindow || sourceWindow.window.isDestroyed() || !sourceWindow.window.isVisible()) {
      return failure(null, 'CoreBox window is unavailable for plugin view detach.')
    }

    const plugin = this.getAttachedPlugin()
    if (!plugin) {
      return failure(null, 'CoreBox has no owned plugin view to detach.')
    }

    try {
      getPermissionModule()?.enforcePermission(
        plugin.name,
        'division-box:session:open',
        plugin.sdkapi
      )
    } catch (error) {
      coreBoxWindowLog.warn('Plugin view detach permission rejected', {
        meta: { pluginId: plugin.name },
        error
      })
      return failure(error, 'Plugin view detach permission rejected.')
    }

    const surfaceBridge = getBoxToolSurfaceBridgePort()
    if (!surfaceBridge) {
      return failure(null, 'DivisionBox surface bridge is unavailable.')
    }

    const sourceBounds = sourceWindow.window.getBounds()
    const extracted = this.extractUIView()
    if (!extracted || extracted.plugin !== plugin) {
      if (extracted) {
        this.restoreExtractedUIView(extracted)
      }
      return failure(null, 'CoreBox plugin view ownership changed before detach.')
    }

    const cacheEntry = viewCacheManager.relinquish(plugin, extracted.view, extracted.feature)
    let session: BoxToolDetachedDivisionBoxSession | null = null

    try {
      const config: DivisionBoxConfig = {
        url: `plugin://${plugin.name}/index.html`,
        // The detached window shows the same identity as the CoreBox pill: the feature title the
        // plugin declares (localized at load) instead of the raw directory name, and the plugin's
        // icon *object*. Passing only `icon.value` collapsed a file icon into a class icon, so the
        // detached header rendered an empty box while CoreBox still resolved the real logo.
        title: extracted.feature?.name?.trim() || plugin.displayName || plugin.name,
        icon: plugin.icon ? { ...plugin.icon } : undefined,
        size: 'medium',
        alwaysOnTop: true,
        keepAlive: true,
        pluginId: plugin.name,
        ui: { showInput: true, initialInput },
        initialBounds: {
          width: sourceBounds.width,
          height: Math.max(1, sourceBounds.height - COREBOX_HEADER_HEIGHT)
        }
      }

      session = await surfaceBridge.createSessionWithoutUI(config)
      await session.attachExistingUIView(extracted.view, plugin)
      this.pluginViewController.completeExtractedUIViewTransfer()

      coreBoxManager.exitUIMode()
      if (!sourceWindow.window.isDestroyed()) {
        coreBoxManager.trigger(false, { immediate: true })
      }

      return {
        success: true,
        data: {
          sessionId: session.sessionId,
          state: session.getState(),
          meta: session.meta
        }
      }
    } catch (error) {
      let divisionViewRelease: BoxToolDetachedUIViewReleaseResult = 'not-owned'
      if (session) {
        divisionViewRelease = session.releaseExistingUIView(extracted.view)
        try {
          await surfaceBridge.destroySession(session.sessionId)
        } catch (destroyError) {
          coreBoxWindowLog.error('Failed to destroy rolled-back DivisionBox session', {
            meta: { sessionId: session.sessionId },
            error: destroyError
          })
        }
      }

      const canRestore = divisionViewRelease !== 'failed'
      const restored = canRestore ? this.restoreExtractedUIView(extracted) : false
      if (!canRestore) {
        this.pluginViewController.abandonExtractedUIView()
        coreBoxManager.exitUIMode()
      }
      const cacheRestored = !cacheEntry || (restored && viewCacheManager.restore(cacheEntry))
      if (!restored) {
        closeBoxToolPluginWebContents(extracted.view.webContents)
      }

      coreBoxWindowLog.error('Failed to detach plugin view into DivisionBox', {
        meta: {
          pluginId: plugin.name,
          divisionViewRelease,
          restored: String(restored),
          cacheRestored: String(cacheRestored)
        },
        error
      })
      return failure(error, 'Failed to detach plugin view.')
    }
  }

  /**
   * Restores a previously extracted UI view back into CoreBox.
   * This is used as a rollback path when transferring the view fails.
   */
  public restoreExtractedUIView(extracted: ExtractedCoreBoxUIView): boolean {
    return this.pluginViewController.restoreExtractedUIView(extracted)
  }

  /**
   * Check if UI view is currently active and focused
   */
  public isUIViewActive(): boolean {
    return this.pluginViewController.isUIViewActive()
  }

  /**
   * Check if UI view has focus (vs main CoreBox input)
   */
  public isUIViewFocused(): boolean {
    return this.pluginViewController.isUIViewFocused()
  }

  /**
   * Forwards a keyboard event to the attached plugin UI view by simulating native input.
   *
   * This method uses Electron's `sendInputEvent` API to simulate real keyboard input,
   * allowing the plugin page to receive standard DOM keyboard events without any adaptation.
   *
   * @param event - The serialized keyboard event data to forward
   * @param event.key - The key value (e.g., 'ArrowUp', 'Enter', 'a')
   * @param event.code - The physical key code (e.g., 'ArrowUp', 'Enter', 'KeyA')
   * @param event.metaKey - Whether the Meta (Cmd on macOS) key is pressed
   * @param event.ctrlKey - Whether the Ctrl key is pressed
   * @param event.altKey - Whether the Alt key is pressed
   * @param event.shiftKey - Whether the Shift key is pressed
   * @param event.repeat - Whether this is a repeat event from holding the key
   */
  public forwardKeyEvent(event: CoreBoxKeyEvent): void {
    this.pluginViewController.forwardKeyEvent(event)
  }

  /**
   * Opens DevTools for the plugin's WebContentsView if the specified plugin is currently attached.
   * Allowed for dev plugins, or any plugin when the app runs in DEV mode.
   * @param pluginName - Name of the plugin to open DevTools for
   * @returns true if DevTools was opened, false otherwise
   */
  public openPluginDevTools(pluginName: string): boolean {
    return this.pluginViewController.openPluginDevTools(pluginName)
  }
}

export const windowManager = WindowManager.getInstance()

export function getCoreBoxWindow(): TouchWindow | undefined {
  return windowManager.current || void 0
}
