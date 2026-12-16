/**
 * DivisionBoxSession - Main Process
 *
 * Manages a single DivisionBox instance lifecycle, state, and resources.
 * Uses TouchWindow + WebContentsView (attached) pattern, similar to CoreBox.
 * Implements a six-state lifecycle: prepare → attach → active → inactive → detach → destroy
 */

import type { DivisionBoxConfig, SessionMeta, StateChangeEvent } from '@talex-touch/utils'
import type { CoreBoxKeyEvent } from '../box-tool/core-box/key-event'
import type { TouchWindow } from '../../core/touch-window'
import type { TouchPlugin } from '../plugin/plugin'
import {
  DivisionBoxError,
  DivisionBoxErrorCode,
  DivisionBoxState,
  StorageList
} from '@talex-touch/utils'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { app, nativeTheme, WebContentsView } from 'electron'
import { resolveThemeStateFromStyle } from '../../../shared/theme/theme-mode'
import { getRegisteredMainRuntime } from '../../core/runtime-accessor'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { useAliveWebContents } from '../../hooks/use-electron-guard'
import { createLogger } from '../../utils/logger'
import { pluginModule } from '../plugin/plugin-module'
import { usePluginInjections } from '../plugin/runtime/plugin-injections'
import { resolvePluginViewSecurityProfile } from '../plugin/runtime/plugin-view-security-profile'
import { buildPluginViewWebPreferences } from '../plugin/runtime/plugin-view-host'
import { closePluginWebContents } from '../plugin/runtime/plugin-view-close'
import {
  registerPluginWebContents,
  unregisterPluginWebContents
} from '../plugin/runtime/plugin-view-registry'
import {
  createPluginViewNavigationPolicy,
  installPluginViewNavigationPolicy
} from '../plugin/runtime/plugin-window-policy'
import { getMainConfig } from '../storage'
import { forwardKeyEventToWebContents } from '../box-tool/core-box/key-event'
import defaultCoreBoxThemeCss from '../box-tool/core-box/theme/tuff-element.css?raw'
import { resolveDivisionBoxHeaderHeight, resolveDivisionBoxInitialWindowBounds } from './layout'
import {
  isSingleProcessDeclarativeConfig,
  resolveDivisionBoxShellMode,
  type DivisionBoxShellMode
} from './thin-shell'
import { windowPool } from './window-pool'
import { installAppViewNavigationPolicy } from '../../core/app-view-navigation-policy'
import { getCoreBoxRendererUrl } from '../../utils/renderer-url'

const divisionBoxSessionLog = createLogger('DivisionBoxSession')

export type ExistingUIViewReleaseResult = 'released' | 'not-owned' | 'failed'

interface ThemeStyleConfig {
  dark?: boolean
  auto?: boolean
  theme?: {
    style?: {
      dark?: boolean
      auto?: boolean
    }
  }
}

/**
 * Type for state change listener callback
 */
type StateChangeListener = (event: StateChangeEvent) => void

/**
 * Valid state transitions in the lifecycle state machine
 */
const VALID_TRANSITIONS: Record<DivisionBoxState, DivisionBoxState[]> = {
  [DivisionBoxState.PREPARE]: [DivisionBoxState.ATTACH, DivisionBoxState.DESTROY],
  [DivisionBoxState.ATTACH]: [DivisionBoxState.ACTIVE, DivisionBoxState.DESTROY],
  [DivisionBoxState.ACTIVE]: [
    DivisionBoxState.INACTIVE,
    DivisionBoxState.DETACH,
    DivisionBoxState.DESTROY
  ],
  [DivisionBoxState.INACTIVE]: [
    DivisionBoxState.ACTIVE,
    DivisionBoxState.DETACH,
    DivisionBoxState.DESTROY
  ],
  [DivisionBoxState.DETACH]: [DivisionBoxState.DESTROY],
  [DivisionBoxState.DESTROY]: []
}

/**
 * DivisionBoxSession class
 *
 * Manages the lifecycle, state, and resources of a single DivisionBox instance.
 * Creates a TouchWindow and attaches a WebContentsView for plugin UI.
 */
export class DivisionBoxSession {
  readonly sessionId: string

  /** TouchWindow instance for this DivisionBox */
  private touchWindow: TouchWindow | null = null

  /** WebContentsView for plugin UI (attached to touchWindow) */
  private uiView: WebContentsView | null = null

  /** Current lifecycle state */
  private state: DivisionBoxState = DivisionBoxState.PREPARE

  /** Session-level state storage (key-value pairs) */
  private sessionState: Map<string, unknown> = new Map()

  /** Session metadata */
  readonly meta: SessionMeta

  /** State change event listeners */
  private stateChangeListeners: Set<StateChangeListener> = new Set()

  /** Configuration used to create this session */
  readonly config: DivisionBoxConfig

  /** Host shell mode: lightweight <4KB thin-header vs CoreBox shell for declarative/input sessions */
  private readonly shellMode: DivisionBoxShellMode

  /** Whether touchWindow was acquired from windowPool (and should be released back to it) */
  private acquiredFromPool = false

  /** Named window listeners removed cleanly before releasing a reusable thin-header window */
  private onWindowClosed: (() => void) | null = null
  private onWindowResize: (() => void) | null = null
  private onWindowReadyToShow: (() => void) | null = null

  /** Attached plugin reference */
  private attachedPlugin: TouchPlugin | null = null

  /** Inserted theme stylesheet keys for attached plugin UI views */
  private uiViewThemeCssKey = new WeakMap<WebContentsView, string>()

  /** Native theme subscription for auto theme sessions */
  private nativeThemeHandler: (() => void) | null = null

  constructor(sessionId: string, config: DivisionBoxConfig) {
    this.sessionId = sessionId
    this.config = config
    this.shellMode = resolveDivisionBoxShellMode(config)
    for (const [key, value] of Object.entries(config.initialState ?? {})) {
      this.sessionState.set(key, value)
    }

    const now = Date.now()
    this.meta = {
      pluginId: config.pluginId,
      title: config.title,
      icon: config.icon,
      size: config.size || 'medium',
      keepAlive: config.keepAlive || false,
      createdAt: now,
      lastAccessedAt: now
    }
  }

  /**
   * Gets the resolved host shell mode (`'thin-header'` or `'corebox-shell'`).
   */
  getShellMode(): DivisionBoxShellMode {
    return this.shellMode
  }

  /**
   * Returns true when this session renders a detached declarative plugin in a single renderer
   * process without spawning a child WebContentsView.
   */
  isSingleProcessDeclarative(): boolean {
    return isSingleProcessDeclarativeConfig(this.config)
  }

  /**
   * Gets the current lifecycle state
   *
   * @returns Current state
   */
  getState(): DivisionBoxState {
    return this.state
  }

  /**
   * Sets the lifecycle state with validation
   *
   * Validates the state transition against the state machine rules.
   * Triggers state change listeners on successful transition.
   *
   * @param newState - Target state to transition to
   * @throws {DivisionBoxError} If the transition is invalid
   */
  async setState(newState: DivisionBoxState): Promise<void> {
    const oldState = this.state

    // Check if already in target state
    if (oldState === newState) {
      return
    }

    // Validate state transition
    if (!this.isValidTransition(oldState, newState)) {
      throw new DivisionBoxError(
        DivisionBoxErrorCode.INVALID_TRANSITION,
        `Invalid state transition: ${oldState} -> ${newState}`,
        this.sessionId
      )
    }

    // Update state
    this.state = newState

    // Update last accessed timestamp
    this.meta.lastAccessedAt = Date.now()

    // Emit state change event
    const event: StateChangeEvent = {
      sessionId: this.sessionId,
      oldState,
      newState,
      timestamp: Date.now()
    }

    this.notifyStateChange(event)
  }

  /**
   * Checks if a state transition is valid according to the state machine
   *
   * @param from - Current state
   * @param to - Target state
   * @returns True if transition is valid
   */
  private isValidTransition(from: DivisionBoxState, to: DivisionBoxState): boolean {
    const validTargets = VALID_TRANSITIONS[from]
    return validTargets.includes(to)
  }

  /**
   * Notifies all registered state change listeners
   *
   * @param event - State change event data
   */
  private notifyStateChange(event: StateChangeEvent): void {
    this.stateChangeListeners.forEach((listener) => {
      try {
        listener(event)
      } catch (error) {
        divisionBoxSessionLog.error('Error in state change listener', { error })
      }
    })
  }

  private getHeaderHeight(): number {
    return resolveDivisionBoxHeaderHeight(this.config)
  }

  private applyInitialBounds(): void {
    if (!this.touchWindow) return

    const browserWindow = this.touchWindow.window
    if (browserWindow.isDestroyed()) return

    const currentBounds = browserWindow.getBounds()
    const nextBounds = resolveDivisionBoxInitialWindowBounds(this.config, currentBounds)

    if (
      nextBounds.x === currentBounds.x &&
      nextBounds.y === currentBounds.y &&
      nextBounds.width === currentBounds.width &&
      nextBounds.height === currentBounds.height
    ) {
      return
    }

    try {
      const [minWidth, minHeight] = browserWindow.getMinimumSize()
      browserWindow.setMinimumSize(
        Math.min(minWidth, nextBounds.width),
        Math.min(minHeight, nextBounds.height)
      )
      browserWindow.setBounds(nextBounds, false)
    } catch (error) {
      divisionBoxSessionLog.warn('Failed to apply initial DivisionBox bounds', { error })
    }
  }

  private loadThemeStyleConfig(): ThemeStyleConfig {
    try {
      const config = getMainConfig(StorageList.THEME_STYLE) as ThemeStyleConfig | undefined
      if (config && typeof config === 'object') {
        return config
      }
    } catch {
      // StorageModule may not be initialized in unit tests or early boot.
    }
    return {}
  }

  private resolveDarkPreference(themeStyle: ThemeStyleConfig): {
    followSystem: boolean
    dark: boolean
  } {
    const systemDark = Boolean(nativeTheme?.shouldUseDarkColors)
    const themeState = resolveThemeStateFromStyle(themeStyle.theme?.style ?? themeStyle, systemDark)
    return { followSystem: themeState.auto, dark: themeState.isDark }
  }

  private updateUIViewDarkClass(view: WebContentsView, isDark: boolean): void {
    const webContents = useAliveWebContents(view)
    if (!webContents) return

    const theme = isDark ? 'dark' : 'light'
    const script = `
      (() => {
        const root = document.documentElement;
        if (!root) { return; }
        const theme = '${theme}';
        root.classList.toggle('dark', theme === 'dark');
        root.dataset.theme = theme;
        root.style.colorScheme = theme;
      })();
    `

    void webContents.executeJavaScript(script).catch((error) => {
      divisionBoxSessionLog.error('Failed to update DivisionBox UI theme class', { error })
    })
  }

  private applyThemeToUIView(view: WebContentsView): void {
    const webContents = useAliveWebContents(view)

    if (webContents) {
      const previousKey = this.uiViewThemeCssKey.get(view)
      if (previousKey) {
        void webContents.removeInsertedCSS(previousKey).catch(() => {})
        this.uiViewThemeCssKey.delete(view)
      }

      void webContents
        .insertCSS(defaultCoreBoxThemeCss)
        .then((key) => {
          this.uiViewThemeCssKey.set(view, key)
        })
        .catch((error) => {
          divisionBoxSessionLog.error('Failed to inject DivisionBox UI theme variables', {
            error
          })
        })
    }

    const { followSystem, dark } = this.resolveDarkPreference(this.loadThemeStyleConfig())
    this.updateUIViewDarkClass(view, dark)

    if (this.nativeThemeHandler) {
      nativeTheme.removeListener('updated', this.nativeThemeHandler)
      this.nativeThemeHandler = null
    }

    if (followSystem) {
      const handler = () => {
        if (!this.uiView || this.uiView !== view || !useAliveWebContents(view)) {
          return
        }
        this.updateUIViewDarkClass(view, nativeTheme.shouldUseDarkColors)
      }
      nativeTheme.on('updated', handler)
      this.nativeThemeHandler = handler
    }
  }

  /**
   * Registers a state change listener
   *
   * @param listener - Callback to invoke on state changes
   */
  onStateChange(listener: StateChangeListener): void {
    this.stateChangeListeners.add(listener)
  }

  /**
   * Removes a state change listener
   *
   * @param listener - Callback to remove
   */
  removeStateChangeListener(listener: StateChangeListener): void {
    this.stateChangeListeners.delete(listener)
  }

  /**
   * Creates and initializes the DivisionBox window
   * Uses window pool for faster acquisition
   */
  async createWindow(): Promise<void> {
    divisionBoxSessionLog.debug(`createWindow called: ${this.sessionId}`)

    if (this.touchWindow) {
      throw new DivisionBoxError(
        DivisionBoxErrorCode.STATE_ERROR,
        'Window already exists',
        this.sessionId
      )
    }

    try {
      divisionBoxSessionLog.debug(
        `Creating DivisionBox window on demand (${this.shellMode}): ${this.sessionId}`
      )
      const { dark: isDark } = this.resolveDarkPreference(this.loadThemeStyleConfig())
      this.touchWindow = await windowPool.acquire({
        mode: this.shellMode,
        sessionId: this.sessionId,
        config: this.config,
        isDark,
        headerHeight: this.getHeaderHeight()
      })
      this.acquiredFromPool = true
      divisionBoxSessionLog.debug(`Window created successfully: ${this.sessionId}`)

      const ensureVisible = (): void => {
        if (!this.touchWindow) return
        const win = this.touchWindow.window
        if (win.isDestroyed()) return
        if (!win.isVisible()) win.show()
        if (!win.isFocused()) win.focus()
      }

      // Update window title with unique identifier for Windows taskbar grouping
      this.touchWindow.window.setTitle(`${this.config.title} - Tuff Division`)
      if (this.config.alwaysOnTop) {
        this.touchWindow.window.setAlwaysOnTop(true, 'floating')
      }
      this.applyInitialBounds()

      // Windows-specific: Set unique AppUserModelId to ensure separate taskbar entries
      if (process.platform === 'win32') {
        try {
          // Each DivisionBox gets unique AppUserModelId based on sessionId/pluginId
          const appUserModelId = `TalexTouch.Tuff.DivisionBox.${this.config.pluginId || this.sessionId}`
          this.touchWindow.window.setAppDetails({
            appId: appUserModelId,
            appIconPath: process.execPath,
            appIconIndex: 0,
            relaunchCommand: '',
            relaunchDisplayName: this.config.title
          })
          divisionBoxSessionLog.debug(`Set AppUserModelId: ${appUserModelId}`)
        } catch (error) {
          divisionBoxSessionLog.warn('Failed to set AppDetails for DivisionBox window', { error })
        }
      }

      if (this.shellMode === 'corebox-shell') {
        getRegisteredMainRuntime('division-box').transport.broadcastToWindow(
          this.touchWindow.window.id,
          CoreBoxEvents.ui.trigger,
          {
            type: 'division-box',
            sessionId: this.sessionId,
            config: this.config,
            meta: this.meta
          }
        )
      }

      // Handle window close
      this.onWindowClosed = () => {
        divisionBoxSessionLog.debug(`Window closed: ${this.sessionId}`)
        if (this.touchWindow) {
          windowPool.release(this.touchWindow.window)
        }
        this.acquiredFromPool = false
        this.clearWindowListenerRefs()
        this.touchWindow = null
        this.destroy().catch((err) => {
          divisionBoxSessionLog.error('Error in destroy after close', { error: err })
        })
      }
      this.touchWindow.window.on('closed', this.onWindowClosed)

      // Handle window resize - update UI view bounds
      this.onWindowResize = () => {
        this.updateUIViewBounds()
      }
      this.touchWindow.window.on('resize', this.onWindowResize)

      // Show window
      this.onWindowReadyToShow = () => {
        ensureVisible()
      }
      this.touchWindow.window.once('ready-to-show', this.onWindowReadyToShow)
      ensureVisible()

      await this.setState(DivisionBoxState.ATTACH)
      divisionBoxSessionLog.debug(`Window created on demand: ${this.sessionId}`)
    } catch (error) {
      this.destroyWindow()
      throw new DivisionBoxError(
        DivisionBoxErrorCode.RESOURCE_ERROR,
        `Failed to create window: ${error}`,
        this.sessionId
      )
    }
  }

  /**
   * Updates UI view bounds to match window size
   */
  private updateUIViewBounds(): void {
    if (!this.touchWindow || !this.uiView) return

    const bounds = this.touchWindow.window.getBounds()
    const headerHeight = this.getHeaderHeight()
    this.uiView.setBounds({
      x: 0,
      y: headerHeight,
      width: bounds.width,
      height: Math.max(0, bounds.height - headerHeight)
    })
  }

  /**
   * Attaches a WebContentsView for plugin UI
   * @param url - Plugin UI URL to load
   * @param plugin - Optional plugin reference for injection
   */
  async attachUIView(url: string, plugin?: TouchPlugin): Promise<void> {
    const startTime = performance.now()
    const metrics = { preload: 0, viewCreate: 0, loadUrl: 0, total: 0 }

    if (!this.touchWindow) {
      throw new DivisionBoxError(
        DivisionBoxErrorCode.STATE_ERROR,
        'Window must be created before attaching UI view',
        this.sessionId
      )
    }

    if (this.uiView) {
      divisionBoxSessionLog.warn('UI view already attached, detaching first')
      this.detachUIView()
    }

    // Wake dormant plugins on demand before binding WebContents authority to their activation.
    if (plugin && typeof plugin.ensureRuntimeActive === 'function') {
      await plugin.ensureRuntimeActive()
    }

    const injections = usePluginInjections(plugin, 'division-box:attachUIView')
    const securityProfile = resolvePluginViewSecurityProfile(plugin, {
      source: 'division-box:attachUIView',
      injections
    })
    divisionBoxSessionLog.info('Resolved plugin UI view security profile', {
      meta: {
        plugin: plugin?.name,
        candidateProfile: securityProfile.candidateProfile,
        effectiveProfile: securityProfile.effectiveProfile,
        reason: securityProfile.reason
      }
    })

    metrics.preload = performance.now() - startTime

    const webPreferenceOverrides: Electron.WebPreferences = {
      scrollBounce: true,
      transparent: true
    }
    const webPreferences = plugin
      ? buildPluginViewWebPreferences(securityProfile.effectiveProfile, {
          plugin,
          themeStyle: getMainConfig(StorageList.THEME_STYLE) ?? {},
          source: `division-box:${url}`,
          overrides: webPreferenceOverrides
        })
      : buildWindowWebPreferences('app', webPreferenceOverrides)
    const navigationPolicy = plugin
      ? await createPluginViewNavigationPolicy({
          pluginRoot: plugin.pluginPath,
          targetUrl: url,
          devAddress: plugin.dev.address,
          appIsPackaged: app.isPackaged,
          pluginDevEnabled: plugin.dev.enable,
          pluginDevSource: Boolean(plugin.dev.source),
          permissionScope: { pluginId: plugin.name, sdkapi: plugin.sdkapi }
        })
      : null

    const viewCreateStart = performance.now()
    this.uiView = new WebContentsView({ webPreferences })
    if (navigationPolicy) {
      installPluginViewNavigationPolicy(this.uiView.webContents, navigationPolicy)
    } else {
      // No plugin means the app profile, which had no guards at all: no window-open handler and
      // no navigation restriction (#793).
      installAppViewNavigationPolicy(this.uiView.webContents, { entryUrl: getCoreBoxRendererUrl() })
    }
    if (plugin) {
      // Register this plugin surface so the channel layer can verify its origin.
      const pluginViewWebContentsId = this.uiView.webContents.id
      const registrationToken = registerPluginWebContents(
        pluginViewWebContentsId,
        plugin.getActivationIdentity()
      )
      this.uiView.webContents.once('destroyed', () => {
        unregisterPluginWebContents(pluginViewWebContentsId, registrationToken)
      })
    }
    metrics.viewCreate = performance.now() - viewCreateStart
    this.attachedPlugin = plugin ?? null

    // Attach to window
    this.touchWindow.window.contentView.addChildView(this.uiView)

    // Set bounds (below header area)
    const bounds = this.touchWindow.window.getBounds()
    const headerHeight = this.getHeaderHeight()
    this.uiView.setBounds({
      x: 0,
      y: headerHeight,
      width: bounds.width,
      height: Math.max(0, bounds.height - headerHeight)
    })

    // Handle dom-ready
    this.uiView.webContents.once('dom-ready', () => {
      if (this.uiView) {
        this.applyThemeToUIView(this.uiView)
      }

      if (plugin) {
        if (!app.isPackaged || plugin.dev.enable) {
          this.uiView?.webContents.openDevTools({ mode: 'detach' })
        }
        if (injections?.styles) {
          this.uiView?.webContents.insertCSS(injections.styles)
        }
        if (pluginModule.pluginManager) {
          pluginModule.pluginManager.setActivePlugin(plugin.name)
        }
      }
    })

    const loadUrlStart = performance.now()
    await this.uiView.webContents.loadURL(url)
    metrics.loadUrl = performance.now() - loadUrlStart
    metrics.total = performance.now() - startTime

    await this.setState(DivisionBoxState.ACTIVE)

    // Log metrics for performance tracking
    divisionBoxSessionLog.debug(
      `UI view attached: ${this.sessionId} | preload=${metrics.preload.toFixed(1)}ms viewCreate=${metrics.viewCreate.toFixed(1)}ms loadUrl=${metrics.loadUrl.toFixed(1)}ms total=${metrics.total.toFixed(1)}ms`
    )
  }

  /**
   * Attaches an existing WebContentsView (transferred from CoreBox)
   * @param view - The existing WebContentsView to attach
   * @param plugin - The plugin reference
   */
  async attachExistingUIView(view: WebContentsView, plugin: TouchPlugin): Promise<void> {
    if (!this.touchWindow) {
      throw new DivisionBoxError(
        DivisionBoxErrorCode.STATE_ERROR,
        'Window must be created before attaching UI view',
        this.sessionId
      )
    }

    if (this.uiView) {
      divisionBoxSessionLog.warn('UI view already attached, detaching first')
      this.detachUIView()
    }

    this.uiView = view
    this.attachedPlugin = plugin

    // Attach to DivisionBox window
    this.touchWindow.window.contentView.addChildView(view)

    // Update bounds for the new window
    this.updateUIViewBounds()
    this.applyThemeToUIView(view)

    // Set active plugin
    if (pluginModule.pluginManager) {
      pluginModule.pluginManager.setActivePlugin(plugin.name)
    }

    if (this.shellMode === 'corebox-shell') {
      getRegisteredMainRuntime('division-box').transport.broadcastToWindow(
        this.touchWindow.window.id,
        CoreBoxEvents.ui.trigger,
        {
          type: 'division-box',
          sessionId: this.sessionId,
          config: this.config,
          meta: this.meta
        }
      )
    }

    await this.setState(DivisionBoxState.ACTIVE)

    divisionBoxSessionLog.debug(`Existing UI view attached: ${this.sessionId}`)
  }

  /**
   * Releases a transferred view without closing its WebContents.
   * Used only when a cross-window ownership transfer must roll back.
   */
  releaseExistingUIView(view: WebContentsView): ExistingUIViewReleaseResult {
    if (this.uiView !== view) {
      return 'not-owned'
    }

    const ownerWindow = this.touchWindow?.window
    if (!ownerWindow || ownerWindow.isDestroyed()) {
      divisionBoxSessionLog.warn('Cannot release transferred UI view: owner window is unavailable')
      return 'failed'
    }

    const cssKey = this.uiViewThemeCssKey.get(view)
    if (cssKey) {
      try {
        void view.webContents.removeInsertedCSS(cssKey).catch(() => {})
      } catch (error) {
        divisionBoxSessionLog.warn('Failed to remove transferred UI view theme', { error })
      } finally {
        this.uiViewThemeCssKey.delete(view)
      }
    }

    try {
      ownerWindow.contentView.removeChildView(view)
    } catch (error) {
      divisionBoxSessionLog.warn('Failed to release transferred UI view', { error })
      return 'failed'
    }

    this.uiView = null
    this.attachedPlugin = null
    return 'released'
  }

  /**
   * Detaches the UI view from the window
   */
  detachUIView(): void {
    if (this.nativeThemeHandler) {
      nativeTheme.removeListener('updated', this.nativeThemeHandler)
      this.nativeThemeHandler = null
    }

    if (this.uiView) {
      try {
        const cssKey = this.uiViewThemeCssKey.get(this.uiView)
        if (cssKey) {
          void this.uiView.webContents.removeInsertedCSS(cssKey).catch(() => {})
          this.uiViewThemeCssKey.delete(this.uiView)
        }
        this.touchWindow?.window.contentView.removeChildView(this.uiView)
        closePluginWebContents(this.uiView.webContents)
      } catch (error) {
        divisionBoxSessionLog.error('Error detaching UI view', { error })
      }
      this.uiView = null
      this.attachedPlugin = null
    }
  }

  private clearWindowListenerRefs(): void {
    this.onWindowClosed = null
    this.onWindowResize = null
    this.onWindowReadyToShow = null
  }

  private detachWindowListeners(window: Electron.BrowserWindow): void {
    try {
      if (this.onWindowClosed && typeof window.off === 'function') {
        window.off('closed', this.onWindowClosed)
      }
      if (this.onWindowResize && typeof window.off === 'function') {
        window.off('resize', this.onWindowResize)
      }
      if (this.onWindowReadyToShow && typeof window.off === 'function') {
        window.off('ready-to-show', this.onWindowReadyToShow)
      }
    } catch {
      // Window may already be destroyed or mocked without off().
    }
    this.clearWindowListenerRefs()
  }

  /**
   * Destroys the window and cleans up resources
   */
  destroyWindow(): void {
    this.detachUIView()

    if (this.touchWindow) {
      const window = this.touchWindow.window
      const fromPool = this.acquiredFromPool
      this.touchWindow = null
      this.acquiredFromPool = false
      this.detachWindowListeners(window)
      try {
        if (fromPool) {
          windowPool.release(window, {
            reusableThinShell: this.shellMode === 'thin-header'
          })
        } else {
          window.destroy()
        }
      } catch (error) {
        divisionBoxSessionLog.error('Error destroying DivisionBox window', { error })
      }
    }
  }

  /**
   * Gets the TouchWindow instance
   */
  getWindow(): TouchWindow | null {
    return this.touchWindow
  }

  /**
   * Gets the UI WebContentsView
   */
  getUIView(): WebContentsView | null {
    return this.uiView
  }

  /**
   * Gets the attached plugin reference
   */
  getAttachedPlugin(): TouchPlugin | null {
    return this.attachedPlugin
  }

  // ==================== Window Control Methods ====================

  /**
   * Toggles always-on-top state for this window
   */
  toggleAlwaysOnTop(): boolean {
    if (!this.touchWindow) return false

    const current = this.touchWindow.window.isAlwaysOnTop()
    this.touchWindow.window.setAlwaysOnTop(!current)

    divisionBoxSessionLog.debug(`Always on top: ${!current}`)
    return !current
  }

  /**
   * Gets always-on-top state
   */
  isAlwaysOnTop(): boolean {
    return this.touchWindow?.window.isAlwaysOnTop() ?? false
  }

  /**
   * Replays a host key event into this session's attached plugin UI view.
   *
   * A detached window keeps the CoreBox header (and its input) while the plugin UI lives in a
   * child WebContentsView, so keys the plugin view owns have to be re-dispatched to it.
   *
   * @returns True when the key reached a live plugin view.
   */
  forwardKeyEventToUIView(event: CoreBoxKeyEvent): boolean {
    const webContents = useAliveWebContents(this.uiView)
    if (!webContents) {
      divisionBoxSessionLog.debug('Cannot forward key event: no live UI view', {
        meta: { sessionId: this.sessionId }
      })
      return false
    }

    return forwardKeyEventToWebContents(webContents, event)
  }

  /**
   * WebContents id of the window that owns this session, used to route renderer-originated IPC
   * (key forwarding) back to the right DivisionBox.
   */
  getWindowWebContentsId(): number | null {
    const window = this.touchWindow?.window
    if (!window || window.isDestroyed()) return null
    return window.webContents.id
  }

  /**
   * Sets window opacity (0.0 - 1.0)
   */
  setOpacity(opacity: number): void {
    if (!this.touchWindow) return
    if (typeof opacity !== 'number' || !Number.isFinite(opacity)) return

    const clampedOpacity = Math.max(0.1, Math.min(1.0, opacity))
    this.touchWindow.window.setOpacity(clampedOpacity)
  }

  /**
   * Gets window opacity
   */
  getOpacity(): number {
    return this.touchWindow?.window.getOpacity() ?? 1.0
  }

  /**
   * Opens DevTools for the UI view
   */
  openDevTools(): void {
    const webContents = useAliveWebContents(this.uiView)
    if (!webContents) return
    webContents.openDevTools({ mode: 'detach' })
  }

  /**
   * Closes DevTools for the UI view
   */
  closeDevTools(): void {
    const webContents = useAliveWebContents(this.uiView)
    if (!webContents) return
    webContents.closeDevTools()
  }

  /**
   * Checks if DevTools is open
   */
  isDevToolsOpen(): boolean {
    return useAliveWebContents(this.uiView)?.isDevToolsOpened() ?? false
  }

  /**
   * Sets a value in the session state
   *
   * @param key - State key
   * @param value - State value
   */
  setSessionState(key: string, value: unknown): void {
    this.sessionState.set(key, value)
  }

  /**
   * Gets a value from the session state
   *
   * @param key - State key
   * @returns State value or undefined
   */
  getSessionState<T = unknown>(key: string): T | undefined {
    return this.sessionState.get(key) as T | undefined
  }

  /**
   * Clears all session state data
   */
  clearSessionState(): void {
    this.sessionState.clear()
  }

  /**
   * Destroys the session and cleans up all resources
   */
  async destroy(): Promise<void> {
    const oldState = this.state
    const alreadyDestroyed = oldState === DivisionBoxState.DESTROY

    this.state = DivisionBoxState.DESTROY
    this.destroyWindow()
    this.clearSessionState()

    if (!alreadyDestroyed) {
      const event: StateChangeEvent = {
        sessionId: this.sessionId,
        oldState,
        newState: DivisionBoxState.DESTROY,
        timestamp: Date.now()
      }

      // Notify cleanup listeners (e.g. DivisionBoxManager) BEFORE clearing listeners.
      this.notifyStateChange(event)
    }

    this.stateChangeListeners.clear()
  }
}
