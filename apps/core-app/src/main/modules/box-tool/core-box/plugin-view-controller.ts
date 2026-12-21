import type { AppSetting, TuffQuery } from '@talex-touch/utils'
import type { IPluginFeature } from '@talex-touch/utils/plugin'
import type { CoreBoxInputChangeRequest } from '@talex-touch/utils/transport/events/types'
import type { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import type { TouchWindow } from '../../../core/touch-window'
import type { TouchPlugin } from '../../plugin/plugin'
import type { CoreBoxKeyEvent } from './key-event'
import { StorageList } from '@talex-touch/utils'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { CoreBoxEvents, FlowEvents, PluginEvents } from '@talex-touch/utils/transport/events'
import { app, WebContentsView, type IpcMainEvent } from 'electron'
import { PLUGIN_VIEW_ESCAPE_ACK_CHANNEL } from '../../../../shared/ipc/raw-channel'
import { buildWindowWebPreferences } from '../../../core/window-security-profile'
import { useAliveWebContents } from '../../../hooks/use-electron-guard'
import { createLogger } from '../../../utils/logger'
import {
  COREBOX_DETACH_SHORTCUT_ID,
  COREBOX_TRANSFER_SHORTCUT_ID
} from '../../../../shared/corebox-shortcut'
import { shortcutModule } from '../../global-shortcon'
import { getMainConfig } from '../../storage'
import { getBoxItemManager } from '../item-sdk'
import {
  buildBoxToolPluginViewWebPreferences,
  closeBoxToolPluginWebContents,
  createBoxToolPluginViewNavigationPolicy,
  hasBoxToolPluginManager,
  installBoxToolPluginViewNavigationPolicy,
  registerBoxToolPluginWebContents,
  resolveBoxToolPluginInjections,
  resolveBoxToolPluginViewSecurityProfile,
  setBoxToolActivePlugin,
  unregisterBoxToolPluginWebContents
} from '../ports/plugin-host-port'
import {
  buildCoreBoxKeyModifiers,
  forwardKeyEventToWebContents,
  isBlockedCoreBoxFunctionKey,
  resolveCoreBoxFlowShortcut
} from './key-event'
import { coreBoxManager } from './manager'
import { metaOverlayManager } from './meta-overlay'
import { viewCacheManager } from './view-cache'
import { getLiveViewWebContents } from './web-contents-view-guard'
import { installAppViewNavigationPolicy } from '../../../core/app-view-navigation-policy'
import { getCoreBoxRendererUrl } from '../../../utils/renderer-url'

const pluginViewLog = createLogger('CoreBox').child('Window')
const ESCAPE_ACK_FALLBACK_TIMEOUT_MS = 120
const CLIPBOARD_TYPE_BITS = {
  text: 0b0001,
  image: 0b0010,
  files: 0b0100
} as const

type CoreBoxTransport = ReturnType<typeof getTuffTransportMain>

export interface ExtractedCoreBoxUIView {
  view: WebContentsView
  plugin: TouchPlugin
  feature?: IPluginFeature
}

export interface PluginViewControllerOptions {
  headerHeight: number
  getCurrentWindow: () => TouchWindow | undefined
  getCurrentBounds?: (
    browserWindow: Electron.BrowserWindow
  ) => Pick<Electron.Rectangle, 'width' | 'height'>
  getTransport: () => CoreBoxTransport
  getAppSettingConfig: () => AppSetting
  applyThemeToView: (view: WebContentsView) => void
  stopFollowingSystemTheme: () => void
  isCurrentThemeDark: () => boolean
  isAppDev: () => boolean
}

export class PluginViewController {
  private uiView: WebContentsView | null = null
  private uiViewFocused = false
  private attachedPlugin: TouchPlugin | null = null
  private attachedFeature: IPluginFeature | null = null
  private detachingUIView = false
  private attachGeneration = 0
  private inputAllowed = false
  private clipboardAllowedTypes = 0
  private metaOverlayBlurred = false
  private uiViewDomReady = false
  private pendingEscapeFallbackTimer: ReturnType<typeof setTimeout> | null = null
  private escapeAckView: WebContentsView | null = null
  private escapeAckListener: ((event: IpcMainEvent, payload: unknown) => void) | null = null

  constructor(private readonly options: PluginViewControllerOptions) {}

  public getAttachedPlugin(): TouchPlugin | null {
    return this.attachedPlugin
  }

  public hasView(): boolean {
    return this.uiView !== null
  }

  public setMetaOverlayBlur(blurred: boolean): void {
    this.metaOverlayBlurred = blurred
    this.applyMetaOverlayBlurToView(this.uiView, blurred)
  }

  public enableInputMonitoring(): void {
    this.inputAllowed = true
    pluginViewLog.debug('Input monitoring enabled for UI view')
  }

  public enableClipboardMonitoring(types: number): void {
    if (this.clipboardAllowedTypes === types) {
      pluginViewLog.debug('Clipboard monitoring already configured, skipping update')
      return
    }

    this.clipboardAllowedTypes = types
    pluginViewLog.debug(`Clipboard monitoring enabled for types: ${types.toString(2)}`)
  }

  public shouldForwardClipboardChange(itemType: 'text' | 'image' | 'files'): boolean {
    if (!this.attachedPlugin || this.clipboardAllowedTypes === 0) {
      return false
    }

    return (this.clipboardAllowedTypes & CLIPBOARD_TYPE_BITS[itemType]) !== 0
  }

  public getClipboardAllowedTypes(): number {
    return this.clipboardAllowedTypes
  }

  public forwardInputChange(payload: CoreBoxInputChangeRequest): void {
    if (!this.inputAllowed || !this.attachedPlugin) return

    this.sendChannelMessageToUIView(CoreBoxEvents.input.change.toEventName(), {
      input: payload.input,
      query: payload.query,
      source: payload.source
    })
  }

  public resizeToWindow(
    browserWindow: Electron.BrowserWindow,
    explicitBounds?: Pick<Electron.Rectangle, 'width' | 'height'>
  ): void {
    if (!this.uiView || browserWindow.isDestroyed()) {
      return
    }
    const bounds =
      explicitBounds ?? this.options.getCurrentBounds?.(browserWindow) ?? browserWindow.getBounds()
    this.uiView.setBounds({
      x: 0,
      y: this.options.headerHeight,
      width: bounds.width,
      height: Math.max(0, bounds.height - this.options.headerHeight)
    })
  }

  public focusView(): boolean {
    const webContents = this.getAliveUIViewWebContents()
    if (!webContents) {
      return false
    }
    webContents.focus()
    this.uiViewFocused = true
    return true
  }

  public reloadView(): void {
    this.getAliveUIViewWebContents()?.reload()
  }

  public async attach(
    url: string,
    plugin?: TouchPlugin,
    query?: TuffQuery,
    feature?: IPluginFeature
  ): Promise<void> {
    const startTime = performance.now()
    const metrics = { preload: 0, viewCreate: 0, total: 0 }

    if (this.detachingUIView) {
      pluginViewLog.warn('Cannot attach UI view while ownership transfer is in progress')
      return
    }

    const currentWindow = this.options.getCurrentWindow()
    if (!currentWindow) {
      pluginViewLog.error('Cannot attach UI view: no window available')
      return
    }

    const transport = this.options.getTransport()
    const injections = resolveBoxToolPluginInjections(plugin, 'core-box:attachUIView')
    const securityProfile = resolveBoxToolPluginViewSecurityProfile(plugin, {
      source: 'core-box:attachUIView',
      injections
    })
    pluginViewLog.info('Resolved plugin UI view security profile', {
      meta: {
        plugin: plugin?.name,
        candidateProfile: securityProfile.candidateProfile,
        effectiveProfile: securityProfile.effectiveProfile,
        reason: securityProfile.reason
      }
    })

    pluginViewLog.debug(`AttachUIView - loading ${url}`)

    if (this.uiView) {
      const sameTarget =
        this.attachedPlugin?.name === plugin?.name &&
        (this.attachedFeature?.id ?? null) === (feature?.id ?? null)
      if (sameTarget && this.getAliveUIViewWebContents()) {
        pluginViewLog.debug('UI view already attached for target plugin/feature, refreshing bounds')
        this.resizeToWindow(currentWindow.window)
        return
      }
      pluginViewLog.debug('Replacing currently attached UI view with new target')
      this.detach()
    }

    const attachGeneration = ++this.attachGeneration
    this.syncViewCacheConfig()

    if (plugin) {
      const cached = viewCacheManager.get(plugin, feature)
      if (cached) {
        if (feature?.interaction?.type === 'webcontent') {
          this.inputAllowed = feature.interaction.allowInput !== false
        }
        const activeFeature = feature ?? cached.feature ?? null
        const shouldFocusView = !this.shouldKeepCoreBoxInputFocus(activeFeature)
        this.uiView = cached.view
        this.attachedPlugin = cached.plugin
        this.attachedFeature = activeFeature
        this.uiViewDomReady = true
        this.uiViewFocused = shouldFocusView
        this.registerEscapeAckListener(this.uiView)

        currentWindow.window.contentView.addChildView(this.uiView)
        metaOverlayManager.ensureOnTop()
        this.resizeToWindow(currentWindow.window)

        const uiWebContents = this.getAliveUIViewWebContents()
        if (uiWebContents) {
          this.options.applyThemeToView(this.uiView)
          this.applyMetaOverlayBlurToView(this.uiView, this.metaOverlayBlurred)
          if (shouldFocusView) {
            uiWebContents.focus()
          } else if (!currentWindow.window.isDestroyed()) {
            currentWindow.window.webContents.focus()
          }

          if (query) {
            const normalizedQuery = this.sanitizeInitialPluginQuery(query, plugin)
            this.sendChannelMessageToUIView(CoreBoxEvents.input.change.toEventName(), {
              input: normalizedQuery.text ?? '',
              query: normalizedQuery,
              source: 'initial'
            })
          }

          this.broadcastCoreBoxUiResume(plugin.name, {
            source: 'cache',
            featureId: feature?.id,
            url: cached.url
          })
        }

        pluginViewLog.info(`AttachUIView cache hit: ${plugin.name}`)
        return
      }
    }

    if (feature?.interaction?.type === 'webcontent') {
      const shouldAllowInput = feature.interaction.allowInput !== false
      if (shouldAllowInput) {
        this.inputAllowed = true
        pluginViewLog.debug('Auto-enabled input monitoring for webcontent feature')
      }
    }

    metrics.preload = performance.now() - startTime

    const webPreferenceOverrides: Electron.WebPreferences = {
      scrollBounce: true,
      transparent: true
    }
    const rawThemeStyle = StorageList?.THEME_STYLE
      ? getMainConfig(StorageList.THEME_STYLE)
      : undefined
    const resolvedThemeStyle =
      rawThemeStyle && typeof rawThemeStyle === 'object' && !Array.isArray(rawThemeStyle)
        ? { ...rawThemeStyle, dark: this.options.isCurrentThemeDark() }
        : { dark: this.options.isCurrentThemeDark() }
    const webPreferences = plugin
      ? buildBoxToolPluginViewWebPreferences(securityProfile.effectiveProfile, {
          plugin,
          themeStyle: resolvedThemeStyle,
          source: `core-box:${url}`,
          overrides: webPreferenceOverrides
        })
      : buildWindowWebPreferences('app', webPreferenceOverrides)
    const navigationPolicy = plugin
      ? await createBoxToolPluginViewNavigationPolicy({
          pluginRoot: plugin.pluginPath,
          targetUrl: url,
          devAddress: plugin.dev.address,
          appIsPackaged: app.isPackaged,
          pluginDevEnabled: plugin.dev.enable,
          pluginDevSource: Boolean(plugin.dev.source),
          permissionScope: { pluginId: plugin.name, sdkapi: plugin.sdkapi }
        })
      : null

    const latestWindow = this.options.getCurrentWindow()
    if (
      attachGeneration !== this.attachGeneration ||
      this.detachingUIView ||
      this.uiView ||
      !latestWindow ||
      latestWindow.window.isDestroyed()
    ) {
      pluginViewLog.debug('AttachUIView aborted because CoreBox state changed while preparing view')
      return
    }

    const viewCreateStart = performance.now()
    const view = new WebContentsView({ webPreferences })
    let registrationToken: string | null = null
    let pluginViewWebContentsId: number | null = null
    try {
      if (navigationPolicy) {
        installBoxToolPluginViewNavigationPolicy(view.webContents, navigationPolicy)
      } else {
        // No plugin means the app profile, which had no guards at all: no window-open handler and
        // no navigation restriction (#793).
        installAppViewNavigationPolicy(view.webContents, { entryUrl: getCoreBoxRendererUrl() })
      }
      if (plugin) {
        pluginViewWebContentsId = view.webContents.id
        registrationToken = registerBoxToolPluginWebContents(
          pluginViewWebContentsId,
          plugin.getActivationIdentity()
        )
        const registeredId = pluginViewWebContentsId
        const registeredToken = registrationToken
        view.webContents.once('destroyed', () => {
          unregisterBoxToolPluginWebContents(registeredId, registeredToken)
        })
      }
      latestWindow.window.contentView.addChildView(view)
    } catch (error) {
      if (pluginViewWebContentsId !== null) {
        unregisterBoxToolPluginWebContents(pluginViewWebContentsId, registrationToken ?? undefined)
      }
      try {
        closeBoxToolPluginWebContents(getLiveViewWebContents(view))
      } catch {
        // Best-effort cleanup after failed attach.
      }
      throw error
    }

    this.uiView = view
    metrics.viewCreate = performance.now() - viewCreateStart
    this.attachedPlugin = plugin ?? null
    this.attachedFeature = feature ?? null
    this.uiViewDomReady = false

    const shouldFocusView = !this.shouldKeepCoreBoxInputFocus(feature)
    this.uiViewFocused = shouldFocusView
    if (plugin) {
      this.registerEscapeAckListener(view)
    }
    view.webContents.once('destroyed', () => {
      if (this.uiView === view) {
        this.clearAttachedPluginLifecycle(this.attachedPlugin)
        this.clearEscapeHandling()
        this.inputAllowed = false
        this.clipboardAllowedTypes = 0
        this.uiView = null
        this.attachedPlugin = null
        this.attachedFeature = null
        this.uiViewDomReady = false
        this.uiViewFocused = false
      }
    })

    metaOverlayManager.ensureOnTop()

    this.uiView.webContents.addListener('blur', () => {
      this.uiViewFocused = false
    })

    this.uiView.webContents.addListener('focus', () => {
      this.uiViewFocused = true
    })

    this.uiView.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return

      if (isBlockedCoreBoxFunctionKey(input.key)) {
        event.preventDefault()
        return
      }

      const flowShortcut = resolveCoreBoxFlowShortcut(input, {
        detach: shortcutModule.getWindowShortcutAccelerator(COREBOX_DETACH_SHORTCUT_ID),
        transfer: shortcutModule.getWindowShortcutAccelerator(COREBOX_TRANSFER_SHORTCUT_ID)
      })
      if (flowShortcut) {
        const ownerWindow = this.options.getCurrentWindow()
        if (
          this.uiView !== view ||
          !ownerWindow ||
          ownerWindow.window.isDestroyed() ||
          !ownerWindow.window.isVisible()
        ) {
          return
        }

        event.preventDefault()
        const triggerEvent =
          flowShortcut === 'detach' ? FlowEvents.triggerDetach : FlowEvents.triggerTransfer
        transport.broadcastToWindow(ownerWindow.window.id, triggerEvent, undefined)
        return
      }

      if (
        !input.isAutoRepeat &&
        (input.meta || input.control) &&
        !input.alt &&
        !input.shift &&
        input.key.toLowerCase() === 'k'
      ) {
        const ownerWindow = this.options.getCurrentWindow()
        if (
          this.uiView !== view ||
          !ownerWindow ||
          ownerWindow.window.isDestroyed() ||
          !ownerWindow.window.isVisible() ||
          ownerWindow.window.webContents.isDestroyed()
        ) {
          return
        }
        event.preventDefault()
        forwardKeyEventToWebContents(ownerWindow.window.webContents, {
          key: 'k',
          code: 'KeyK',
          metaKey: Boolean(input.meta),
          ctrlKey: Boolean(input.control),
          altKey: false,
          shiftKey: false,
          repeat: false
        })
        return
      }

      if (input.key === 'Escape') {
        if (input.isAutoRepeat || input.meta || input.control || input.alt) {
          return
        }
        if (!plugin || !this.uiViewDomReady) {
          pluginViewLog.debug('ESC pressed in UI view before ready, exiting UI mode')
          coreBoxManager.exitUIMode()
          event.preventDefault()
          return
        }
        // Let the Surface DOM handle Escape first (e.g. closing an active modal/popover or
        // cancelling IME). The preload reports whether defaultPrevented/isComposing claimed it;
        // a short fallback timer exits UI mode if the renderer is unresponsive.
        this.armEscapeFallbackTimer(view)
        return
      }

      if (input.key === 'r' && (input.control || input.meta)) {
        if (app.isPackaged) {
          event.preventDefault()
        }
      }
    })

    this.uiView.webContents.addListener('dom-ready', () => {
      if (this.uiView !== view) {
        if (plugin && injections?.styles) {
          void getLiveViewWebContents(view)?.insertCSS(injections.styles)
        }
        return
      }
      this.uiViewDomReady = true
      this.options.applyThemeToView(view)
      this.applyMetaOverlayBlurToView(view, this.metaOverlayBlurred)

      if (plugin) {
        const liveWebContents = getLiveViewWebContents(view)
        if (plugin.dev?.enable && liveWebContents) {
          liveWebContents.openDevTools({ mode: 'detach' })
          this.uiViewFocused = true
        }

        if (injections?.styles) {
          void liveWebContents?.insertCSS(injections.styles)
        }
        if (hasBoxToolPluginManager()) {
          setBoxToolActivePlugin(plugin.name)
        } else {
          pluginViewLog.warn('Plugin manager not available, cannot set plugin active')
        }

        if (!this.shouldKeepCoreBoxInputFocus(this.attachedFeature)) {
          liveWebContents?.focus()
        }
      }
    })

    this.resizeToWindow(latestWindow.window)

    pluginViewLog.debug(`AttachUIView - resolved URL ${url}`)
    this.uiView.webContents.loadURL(url)

    if (plugin) {
      viewCacheManager.set(plugin, view, url, feature)
    }

    metrics.total = performance.now() - startTime
    pluginViewLog.info(
      `AttachUIView metrics: preload=${metrics.preload.toFixed(1)}ms viewCreate=${metrics.viewCreate.toFixed(1)}ms total=${metrics.total.toFixed(1)}ms`
    )

    if (query && plugin) {
      const normalizedQuery = this.sanitizeInitialPluginQuery(query, plugin)

      if (normalizedQuery.inputs && normalizedQuery.inputs.length > 0) {
        const seen = new Set<string>()
        normalizedQuery.inputs = normalizedQuery.inputs.filter((input) => {
          const key = `${input.type}:${input.content?.slice(0, 100)}`
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })

        if (!normalizedQuery.text && normalizedQuery.inputs.length > 0) {
          const firstInput = normalizedQuery.inputs[0]
          if (firstInput.type === 'text' || firstInput.type === 'html') {
            normalizedQuery.text = firstInput.content
            normalizedQuery.inputs = normalizedQuery.inputs.slice(1)
          }
        }
      }

      this.uiView.webContents.once('did-finish-load', () => {
        if (
          attachGeneration !== this.attachGeneration ||
          this.uiView !== view ||
          this.attachedPlugin !== plugin
        ) {
          return
        }
        this.sendChannelMessageToUIView(CoreBoxEvents.input.change.toEventName(), {
          input: normalizedQuery.text ?? '',
          query: normalizedQuery,
          source: 'initial'
        })

        this.broadcastCoreBoxUiResume(plugin.name, {
          source: 'attach',
          featureId: feature?.id,
          url
        })
      })
    }

    if (!query && plugin) {
      this.uiView.webContents.once('did-finish-load', () => {
        if (
          attachGeneration !== this.attachGeneration ||
          this.uiView !== view ||
          this.attachedPlugin !== plugin
        ) {
          return
        }
        this.broadcastCoreBoxUiResume(plugin.name, {
          source: 'attach',
          featureId: feature?.id,
          url
        })
      })
    }
  }

  public detach(): void {
    this.attachGeneration += 1
    if (this.detachingUIView) {
      pluginViewLog.debug('detachUIView skipped because detachment is already in progress')
      return
    }
    this.detachingUIView = true
    this.inputAllowed = false
    this.clipboardAllowedTypes = 0
    this.uiViewDomReady = false
    this.clearEscapeHandling()

    try {
      this.options.stopFollowingSystemTheme()

      const view = this.uiView
      if (!view) {
        return
      }

      this.clearAttachedPluginLifecycle(this.attachedPlugin)

      this.applyMetaOverlayBlurToView(view, false)
      const webContents = getLiveViewWebContents(view)
      const currentWindow = this.options.getCurrentWindow()
      if (currentWindow && !currentWindow.window.isDestroyed()) {
        if (webContents) {
          try {
            if (webContents.isDevToolsOpened()) {
              webContents.closeDevTools()
            }
          } catch (error) {
            pluginViewLog.warn('Failed to close UI view DevTools', { error })
          }
        }
        try {
          currentWindow.window.contentView.removeChildView(view)
        } catch (error) {
          pluginViewLog.warn('Failed to remove child view', { error })
        }
        currentWindow.window.webContents.focus()
      } else {
        pluginViewLog.warn('Cannot remove child view: current window is null or destroyed')
      }

      type AppSettingWithViewCache = AppSetting & {
        viewCache?: {
          maxCachedViews?: number
        }
      }
      const settings = this.options.getAppSettingConfig() as AppSettingWithViewCache
      const cacheEnabled = (settings.viewCache?.maxCachedViews ?? 0) > 0

      if (!cacheEnabled || !this.attachedPlugin) {
        try {
          closeBoxToolPluginWebContents(webContents)
        } catch (error) {
          pluginViewLog.warn('Failed to close UI view', { error })
        }
        if (this.attachedPlugin) {
          viewCacheManager.release(this.attachedPlugin, this.attachedFeature ?? undefined)
        }
      }

      this.uiView = null
      this.attachedPlugin = null
      this.attachedFeature = null
    } finally {
      this.detachingUIView = false
    }
  }

  public sendToUIView(channel: string, ...args: unknown[]): void {
    this.getAliveUIViewWebContents()?.postMessage(channel, args)
  }

  public sendChannelMessageToUIView(eventName: string, data?: unknown): void {
    if (!this.attachedPlugin || !this.uiView || this.detachingUIView) {
      return
    }
    if (!this.getAliveUIViewWebContents()) {
      return
    }
    this.broadcastPluginMessage(this.attachedPlugin.name, eventName, data)
  }

  public getUIView(): WebContentsView | undefined {
    return this.uiView ?? undefined
  }

  public extractUIView(): ExtractedCoreBoxUIView | null {
    if (this.detachingUIView || !this.uiView || !this.attachedPlugin) {
      return null
    }
    this.attachGeneration += 1

    const currentWindow = this.options.getCurrentWindow()
    if (!currentWindow || currentWindow.window.isDestroyed()) {
      return null
    }

    if (!currentWindow.window.isVisible()) {
      pluginViewLog.warn('Cannot extract UI view: CoreBox window is not visible')
      return null
    }

    this.detachingUIView = true
    this.applyMetaOverlayBlurToView(this.uiView, false)
    try {
      currentWindow.window.contentView.removeChildView(this.uiView)
    } catch (error) {
      this.detachingUIView = false
      pluginViewLog.error('Failed to remove UI view from CoreBox', { error })
      return null
    }

    const result: ExtractedCoreBoxUIView = {
      view: this.uiView,
      plugin: this.attachedPlugin,
      feature: this.attachedFeature ?? undefined
    }

    this.clearEscapeHandling()
    this.uiViewDomReady = false
    this.uiView = null
    this.attachedPlugin = null
    this.attachedFeature = null
    this.uiViewFocused = false

    pluginViewLog.info('UI view extracted for transfer')
    return result
  }

  public completeExtractedUIViewTransfer(): void {
    this.detachingUIView = false
  }

  public abandonExtractedUIView(): void {
    this.detachingUIView = false
    this.inputAllowed = false
    this.clipboardAllowedTypes = 0
    this.options.stopFollowingSystemTheme()
  }

  public restoreExtractedUIView(extracted: ExtractedCoreBoxUIView): boolean {
    const currentWindow = this.options.getCurrentWindow()
    if (!currentWindow || currentWindow.window.isDestroyed()) {
      this.detachingUIView = false
      pluginViewLog.warn('Cannot restore UI view: CoreBox window is not available')
      return false
    }

    if (this.uiView) {
      this.detachingUIView = false
      pluginViewLog.warn('Cannot restore UI view: another UI view is already attached')
      return false
    }

    const shouldFocusView = !this.shouldKeepCoreBoxInputFocus(extracted.feature)
    this.uiView = extracted.view
    this.attachedPlugin = extracted.plugin
    this.attachedFeature = extracted.feature ?? null
    this.uiViewDomReady = true
    this.uiViewFocused = shouldFocusView
    this.registerEscapeAckListener(extracted.view)

    try {
      currentWindow.window.contentView.addChildView(extracted.view)
      this.resizeToWindow(currentWindow.window)
    } catch (error) {
      pluginViewLog.error('Failed to restore extracted UI view', { error })
      this.uiView = null
      this.attachedPlugin = null
      this.attachedFeature = null
      this.uiViewFocused = false
      this.detachingUIView = false
      return false
    }

    const webContents = getLiveViewWebContents(extracted.view)
    if (webContents) {
      this.options.applyThemeToView(extracted.view)
      this.applyMetaOverlayBlurToView(extracted.view, this.metaOverlayBlurred)
      if (shouldFocusView) {
        webContents.focus()
      }
    }

    this.detachingUIView = false
    pluginViewLog.info('UI view restored after failed transfer', {
      meta: { plugin: extracted.plugin.name }
    })
    return true
  }

  public isUIViewActive(): boolean {
    return !!(this.uiView && this.attachedPlugin)
  }

  public isUIViewFocused(): boolean {
    return this.uiViewFocused
  }

  public getFocusSnapshot(): { active: boolean; focused: boolean } {
    const contents = this.getAliveUIViewWebContents()
    return { active: Boolean(contents), focused: contents?.isFocused() === true }
  }

  public forwardKeyEvent(event: CoreBoxKeyEvent): void {
    if (!this.uiView) {
      pluginViewLog.debug('Cannot forward key event: no UI view attached')
      return
    }

    const webContents = this.getAliveUIViewWebContents()
    if (!webContents) {
      pluginViewLog.debug('Cannot forward key event: UI view webContents is unavailable')
      return
    }

    if (isBlockedCoreBoxFunctionKey(event.key)) {
      pluginViewLog.debug(`Blocked function key forwarding: ${event.key}`)
      return
    }

    pluginViewLog.debug(`Simulating key input: ${event.key}`, {
      meta: { modifiers: buildCoreBoxKeyModifiers(event).join(',') }
    })

    forwardKeyEventToWebContents(webContents, event)
  }

  public openPluginDevTools(pluginName: string): boolean {
    if (!this.attachedPlugin || this.attachedPlugin.name !== pluginName) {
      return false
    }

    const devtoolsAllowed = this.attachedPlugin.dev?.enable || this.options.isAppDev()
    if (!devtoolsAllowed) {
      pluginViewLog.warn(`DevTools blocked for non-dev plugin: ${pluginName}`)
      return false
    }

    const uiWebContents = this.getAliveUIViewWebContents()
    if (!uiWebContents) {
      return false
    }
    uiWebContents.openDevTools({ mode: 'detach' })
    return true
  }

  private shouldKeepCoreBoxInputFocus(feature?: IPluginFeature | null): boolean {
    if (!feature) {
      return false
    }
    if (feature.interaction?.showInput === false) {
      return false
    }
    if (feature.interaction?.showInput === true) {
      return true
    }
    const hasAcceptedInputTypes = Boolean(feature.acceptedInputTypes?.length)
    const allowInput = feature.interaction?.allowInput === true
    return hasAcceptedInputTypes || allowInput
  }

  private sanitizeInitialPluginQuery(query: TuffQuery, plugin?: TouchPlugin): TuffQuery {
    const normalizedQuery: TuffQuery = { ...query }
    if (!plugin || typeof normalizedQuery.text !== 'string') {
      return normalizedQuery
    }
    const trimmed = normalizedQuery.text.trim().toLowerCase()
    if (!trimmed) {
      return normalizedQuery
    }
    const pluginRecord = plugin as TouchPlugin & {
      displayName?: unknown
      localizedName?: unknown
    }
    const identityTokens = new Set(
      [plugin.name, pluginRecord.displayName, pluginRecord.localizedName]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .map((value) => value.trim().toLowerCase())
    )
    if (identityTokens.has(trimmed)) {
      normalizedQuery.text = ''
    }
    return normalizedQuery
  }

  private clearAttachedPluginLifecycle(plugin: TouchPlugin | null): void {
    if (!plugin || !hasBoxToolPluginManager()) {
      return
    }
    getBoxItemManager().clear(plugin.name)
    pluginViewLog.debug(`Cleared BoxItemManager items for plugin: ${plugin.name}`)

    if (plugin.status === PluginStatus.ACTIVE) {
      plugin.status = PluginStatus.ENABLED
      this.broadcastPluginMessage(
        plugin.name,
        PluginEvents.lifecycleSignal.inactive.toEventName(),
        undefined
      )
    }
  }

  private clearEscapeFallbackTimer(): void {
    if (this.pendingEscapeFallbackTimer) {
      clearTimeout(this.pendingEscapeFallbackTimer)
      this.pendingEscapeFallbackTimer = null
    }
  }

  private clearEscapeHandling(): void {
    this.clearEscapeFallbackTimer()
    const targetWebContents = getLiveViewWebContents(this.escapeAckView)
    if (
      this.escapeAckListener &&
      targetWebContents &&
      typeof targetWebContents.ipc?.removeListener === 'function'
    ) {
      targetWebContents.ipc.removeListener(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, this.escapeAckListener)
    }
    this.escapeAckView = null
    this.escapeAckListener = null
  }

  private registerEscapeAckListener(view: WebContentsView): void {
    this.clearEscapeHandling()
    const viewWebContents = getLiveViewWebContents(view)
    if (!viewWebContents || typeof viewWebContents.ipc?.on !== 'function') {
      return
    }
    const listener = (event: IpcMainEvent, payload: unknown): void => {
      if (this.uiView !== view) {
        return
      }
      const alive = getLiveViewWebContents(view)
      if (!alive || event.sender.id !== alive.id) {
        return
      }
      this.clearEscapeFallbackTimer()
      const handled =
        Boolean(payload) &&
        typeof payload === 'object' &&
        (payload as { handled?: unknown }).handled === true
      if (handled) {
        pluginViewLog.debug('ESC consumed by Surface view, keeping UI mode active')
        return
      }
      pluginViewLog.debug('ESC unhandled by Surface view, exiting UI mode')
      coreBoxManager.exitUIMode()
    }
    this.escapeAckView = view
    this.escapeAckListener = listener
    viewWebContents.ipc.on(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, listener)
  }

  private armEscapeFallbackTimer(view: WebContentsView): void {
    this.clearEscapeFallbackTimer()
    this.pendingEscapeFallbackTimer = setTimeout(() => {
      this.pendingEscapeFallbackTimer = null
      if (this.uiView !== view) {
        return
      }
      pluginViewLog.debug('ESC ack timed out in UI view, exiting UI mode via fallback')
      coreBoxManager.exitUIMode()
    }, ESCAPE_ACK_FALLBACK_TIMEOUT_MS)
  }

  private getAliveUIViewWebContents() {
    return useAliveWebContents(this.uiView)
  }

  private applyMetaOverlayBlurToView(view: WebContentsView | null, blurred: boolean): void {
    const webContents = getLiveViewWebContents(view)
    if (!webContents) {
      return
    }
    const script = `
      (() => {
        const root = document.documentElement;
        if (!root) { return; }
        const blurred = ${blurred ? 'true' : 'false'};
        if (blurred && !document.getElementById('__tuff_meta_overlay_blur_style__')) {
          const style = document.createElement('style');
          style.id = '__tuff_meta_overlay_blur_style__';
          style.textContent = 'html.tuff-meta-overlay-blur > body { filter: blur(8px); transition: filter 0.16s cubic-bezier(0.22, 1, 0.36, 1); pointer-events: none; user-select: none; } @media (prefers-reduced-motion: reduce) { html.tuff-meta-overlay-blur > body { transition: none; } }';
          (document.head || root).appendChild(style);
        }
        root.classList.toggle('tuff-meta-overlay-blur', blurred);
      })();
    `
    void webContents.executeJavaScript(script).catch((error) => {
      pluginViewLog.warn('Failed to update UI view meta overlay blur', { error })
    })
  }

  private broadcastPluginMessage(pluginName: string, eventName: string, data?: unknown): void {
    this.options.getTransport().broadcastPlugin(pluginName, eventName, data)
  }

  private broadcastCoreBoxUiResume(
    pluginName: string,
    payload: {
      source: string
      featureId?: string | number
      url: string
    }
  ): void {
    this.broadcastPluginMessage(pluginName, CoreBoxEvents.ui.resume.toEventName(), payload)
  }

  private syncViewCacheConfig(): void {
    type AppSettingWithViewCache = AppSetting & {
      viewCache?: {
        maxCachedViews?: number
        hotCacheDurationMs?: number
      }
    }
    const settings = this.options.getAppSettingConfig() as AppSettingWithViewCache
    const cfg = settings.viewCache
    if (cfg && typeof cfg === 'object') {
      const patch: { maxCachedViews?: number; hotCacheDurationMs?: number } = {}
      if (typeof cfg.maxCachedViews === 'number') patch.maxCachedViews = cfg.maxCachedViews
      if (typeof cfg.hotCacheDurationMs === 'number')
        patch.hotCacheDurationMs = cfg.hotCacheDurationMs
      viewCacheManager.updateConfig(patch)
      viewCacheManager.cleanupStale()
    }
  }
}
