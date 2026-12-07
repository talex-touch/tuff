import type { AppSetting, MaybePromise, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { ITouchEvent } from '@talex-touch/utils/eventbus'
import type {
  DownloadTaskChangedEvent,
  UpdateAvailableEvent
} from '../../core/eventbus/touch-event'
import type { TrayState } from './tray-state-manager'
import process from 'node:process'
import { StorageList } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { appSettingOriginData } from '@talex-touch/utils/common/storage/entity/app-settings'
import { app, Tray } from 'electron'
import {
  TalexEvents,
  touchEventBus,
  WindowHiddenEvent,
  WindowShownEvent
} from '../../core/eventbus/touch-event'
import { useAliveTarget } from '../../hooks/use-electron-guard'
import { t } from '../../utils/i18n-helper'
import { enterPerfContext } from '../../utils/perf-context'
import { BaseModule } from '../abstract-base-module'
import { DivisionBoxManager } from '../division-box/manager'
import { shortcutModule } from '../global-shortcon'
import { getMainConfig } from '../storage'
import { TrayIconProvider } from './tray-icon-provider'
import { TrayMenuBuilder } from './tray-menu-builder'
import { TrayStateManager } from './tray-state-manager'

type TrayTouchAppRuntime = {
  window: { window: Electron.BrowserWindow }
  config: { data?: unknown }
  isQuitting?: boolean
  isSilentStart?: () => boolean
  version?: string
}

const trayManagerLog = getLogger('tray-manager')

export class TrayManager extends BaseModule {
  static key: symbol = Symbol.for('TrayManager')
  name: ModuleKey = TrayManager.key

  private tray: Tray | null = null
  private menuBuilder: TrayMenuBuilder
  private stateManager: TrayStateManager
  private trayBoundsValidationTimer: NodeJS.Timeout | null = null
  private trayBoundsRecoveryAttempted = false
  private appDisposers: Array<() => void> = []
  private windowDisposers: Array<() => void> = []
  private eventDisposers: Array<() => void> = []
  private touchApp: TrayTouchAppRuntime | null = null
  private suppressNextMacActivateShow = false
  private currentMacActivationPolicy: 'regular' | 'accessory' | null = null
  private currentMacDockVisible: boolean | null = null
  private meetingSummaryTitle: string | null = null
  private meetingSummaryTooltip: string | null = null
  private lastMacDockShowAt = 0
  private pendingMacDockHideTimer: NodeJS.Timeout | null = null

  private readonly appEmitter = app as unknown as {
    on: (eventName: string, handler: (...args: unknown[]) => void) => void
    removeListener: (eventName: string, handler: (...args: unknown[]) => void) => void
  }

  constructor() {
    super(TrayManager.key, {
      create: false
    })
    this.menuBuilder = new TrayMenuBuilder()
    this.stateManager = new TrayStateManager()
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    this.touchApp = (ctx.runtime?.app ?? ctx.app) as TrayTouchAppRuntime
    this.suppressNextMacActivateShow = this.touchApp.isSilentStart?.() === true
    this.menuBuilder.setTouchApp(this.touchApp as TrayTouchAppRuntime & { channel: unknown })
    this.syncWindowVisibilityState()

    if (process.platform === 'darwin') {
      this.setupDockIcon()
    }

    this.registerWindowEvents()
    this.registerEventListeners()

    if (this.shouldShowTray()) {
      this.initializeTray()
    }

    if (process.platform === 'darwin') {
      this.applyActivationPolicy()
      this.updateDockVisibility()
    }
  }

  private applyActivationPolicy(): void {
    const hideDock = this.getHideDockConfig()
    const startSilent = this.getStartSilentConfig()
    const shouldUseAccessory = this.shouldShowTray() && (hideDock || startSilent)
    this.setMacActivationPolicy(shouldUseAccessory ? 'accessory' : 'regular')
  }

  private setMacActivationPolicy(policy: 'regular' | 'accessory'): void {
    if (this.currentMacActivationPolicy === policy) return
    const disposePolicy = enterPerfContext(
      'Tray.setActivationPolicy',
      { policy },
      { mode: 'blocking' }
    )
    try {
      app.setActivationPolicy(policy)
      this.currentMacActivationPolicy = policy
      trayManagerLog.info('Activation policy updated', { meta: { policy } })
    } catch (error) {
      trayManagerLog.warn('Failed to set activation policy', {
        meta: { policy, error }
      })
    } finally {
      disposePolicy()
    }
  }

  private clearPendingMacDockHideTimer(): void {
    if (!this.pendingMacDockHideTimer) return
    clearTimeout(this.pendingMacDockHideTimer)
    this.pendingMacDockHideTimer = null
  }

  private setMacDockVisible(visible: boolean): void {
    if (visible) {
      this.clearPendingMacDockHideTimer()
      if (this.currentMacDockVisible === true) return
      app.dock?.show()
      this.lastMacDockShowAt = Date.now()
      this.currentMacDockVisible = true
      return
    }

    if (this.currentMacDockVisible === false && !this.pendingMacDockHideTimer) return
    // macOS ignores `app.dock.hide()` when invoked within ~1s after `app.dock.show()`.
    // Defer the hide past that cooldown window and only cache `false` once hide actually fires.
    const elapsedSinceShow = this.lastMacDockShowAt > 0 ? Date.now() - this.lastMacDockShowAt : 1100
    if (elapsedSinceShow < 1100) {
      if (this.pendingMacDockHideTimer) return
      const delayMs = 1100 - elapsedSinceShow
      this.pendingMacDockHideTimer = setTimeout(() => {
        this.pendingMacDockHideTimer = null
        if (this.currentMacDockVisible === false) return
        app.dock?.hide()
        this.currentMacDockVisible = false
      }, delayMs)
      this.pendingMacDockHideTimer.unref?.()
      return
    }

    this.clearPendingMacDockHideTimer()
    app.dock?.hide()
    this.currentMacDockVisible = false
  }

  private initializeTray(): void {
    if (this.tray) return

    try {
      const icon = TrayIconProvider.getIcon()
      if (icon.isEmpty()) {
        trayManagerLog.warn('Tray icon is empty, skip tray initialization')
        return
      }

      if (process.platform === 'darwin') {
        icon.setTemplateImage(true)
      }

      this.tray = new Tray(icon)
      this.applyMeetingSummaryToTray()
      this.bindTrayEvents()
      this.updateMenu()

      const initialBounds = this.getTrayBounds()
      const logMeta = {
        platform: process.platform,
        bounds: initialBounds,
        iconPath: TrayIconProvider.getIconPath()
      }
      if (process.platform === 'darwin' && !this.isTrayBoundsVisible(initialBounds)) {
        trayManagerLog.debug('Tray bounds pending initial macOS layout', { meta: logMeta })
      } else {
        trayManagerLog.info('Tray initialized', { meta: logMeta })
      }
      this.scheduleTrayBoundsValidation()
    } catch (error) {
      trayManagerLog.error('Failed to initialize tray', { error })
    }
  }

  private destroyTray(): void {
    this.clearTrayBoundsValidationTimer()
    if (!this.tray) return
    this.tray.destroy()
    this.tray = null
  }

  private getTrayBounds(): Electron.Rectangle | null {
    try {
      return this.tray?.getBounds?.() ?? null
    } catch (error) {
      trayManagerLog.warn('Failed to read tray bounds', { meta: { error } })
      return null
    }
  }

  private isTrayBoundsVisible(bounds: Electron.Rectangle | null): boolean {
    return !!bounds && bounds.width > 0 && bounds.height > 0
  }

  private scheduleTrayBoundsValidation(): void {
    if (process.platform !== 'darwin') return
    this.clearTrayBoundsValidationTimer()

    const timer = setTimeout(() => {
      this.trayBoundsValidationTimer = null
      this.validateTrayBoundsAfterLayout()
    }, 600)
    timer.unref?.()
    this.trayBoundsValidationTimer = timer
  }

  private clearTrayBoundsValidationTimer(): void {
    if (!this.trayBoundsValidationTimer) return
    clearTimeout(this.trayBoundsValidationTimer)
    this.trayBoundsValidationTimer = null
  }

  private validateTrayBoundsAfterLayout(): void {
    if (!this.tray) return

    const bounds = this.getTrayBounds()
    if (this.isTrayBoundsVisible(bounds)) {
      trayManagerLog.info('Tray bounds ready', { meta: { bounds } })
      return
    }

    trayManagerLog.warn('Tray bounds invalid after layout', {
      meta: {
        bounds,
        recoveryAttempted: this.trayBoundsRecoveryAttempted
      }
    })

    if (this.trayBoundsRecoveryAttempted) return
    this.trayBoundsRecoveryAttempted = true
    this.recreateTrayAfterInvalidBounds(bounds)
  }

  private recreateTrayAfterInvalidBounds(previousBounds: Electron.Rectangle | null): void {
    try {
      trayManagerLog.warn('Recreating tray after invalid bounds', { meta: { previousBounds } })
      this.tray?.destroy()
      this.tray = null
      this.initializeTray()
      this.updateDockVisibility()
    } catch (error) {
      trayManagerLog.error('Failed to recreate tray after invalid bounds', { error })
    }
  }

  private shouldShowTray(): boolean {
    try {
      const appConfig = getMainConfig(StorageList.APP_SETTING) as AppSetting
      const showTray = appConfig?.setup?.showTray

      if (showTray !== undefined) {
        return showTray !== false
      }

      return true
    } catch (error) {
      trayManagerLog.error('Failed to check shouldShowTray', { error })
      return true
    }
  }

  private bindTrayEvents(): void {
    if (!this.tray) return

    this.tray.on('click', this.handleTrayClick.bind(this))

    if (process.platform !== 'darwin') {
      this.tray.on('right-click', () => {
        this.tray?.popUpContextMenu()
      })
    }
  }

  private handleTrayClick(): void {
    const mainWindow = useAliveTarget(this.touchApp?.window.window)
    if (!mainWindow) return

    if (mainWindow.isVisible()) {
      if (mainWindow.isFocused()) {
        mainWindow.hide()
      } else {
        mainWindow.focus()
      }
    } else {
      mainWindow.show()
      mainWindow.focus()
    }
  }

  public setMeetingSummaryTitle(title: string | null, tooltip?: string | null): void {
    this.meetingSummaryTitle = title && title.trim() ? title.trim() : null
    this.meetingSummaryTooltip = tooltip && tooltip.trim() ? tooltip.trim() : null
    this.applyMeetingSummaryToTray()
  }

  private applyMeetingSummaryToTray(): void {
    if (!this.tray) return
    try {
      if (process.platform === 'darwin' && typeof this.tray.setTitle === 'function') {
        this.tray.setTitle(this.meetingSummaryTitle ?? '')
      }
      const baseTooltip = t('tray.tooltip')
      this.tray.setToolTip(
        this.meetingSummaryTooltip ? `${baseTooltip} — ${this.meetingSummaryTooltip}` : baseTooltip
      )
    } catch (error) {
      trayManagerLog.warn('Failed to apply meeting summary to tray', { error })
    }
  }

  public updateMenu(state?: Partial<TrayState>): void {
    if (!this.tray) return

    if (state) {
      this.stateManager.updateState(state)
    }

    try {
      const menu = this.menuBuilder.buildMenu(this.stateManager.getState())
      this.tray.setContextMenu(menu)
    } catch (error) {
      trayManagerLog.error('Failed to update menu', { error })
    }
  }

  private getCurrentWindowVisibleState(): boolean {
    const mainWindow = useAliveTarget(this.touchApp?.window.window)
    if (!mainWindow) {
      return this.stateManager.isWindowVisible()
    }

    return mainWindow.isVisible()
  }

  private syncWindowVisibilityState(): boolean {
    const visible = this.getCurrentWindowVisibleState()
    this.stateManager.setWindowVisible(visible)
    return visible
  }

  private registerAppListener(eventName: string, handler: (...args: unknown[]) => void): void {
    this.appEmitter.on(eventName, handler)
    this.appDisposers.push(() => {
      this.appEmitter.removeListener(eventName, handler)
    })
  }

  private registerWindowListener(eventName: string, handler: (...args: unknown[]) => void): void {
    const mainWindow = this.touchApp?.window.window
    if (!mainWindow) {
      return
    }
    const windowEmitter = mainWindow as unknown as {
      on: (eventName: string, listener: (...args: unknown[]) => void) => void
      removeListener: (eventName: string, listener: (...args: unknown[]) => void) => void
    }

    windowEmitter.on(eventName, handler)
    this.windowDisposers.push(() => {
      windowEmitter.removeListener(eventName, handler)
    })
  }

  private registerTouchEvent(
    eventName: TalexEvents,
    handler: (event: ITouchEvent<TalexEvents>) => void
  ): void {
    touchEventBus.on(eventName, handler)
    this.eventDisposers.push(() => {
      touchEventBus.off(eventName, handler)
    })
  }

  private registerWindowEvents(): void {
    const mainWindow = this.touchApp?.window.window
    if (!mainWindow) {
      return
    }

    this.registerWindowListener('close', (event: unknown) => {
      const safeWindow = useAliveTarget(mainWindow)
      if (!safeWindow) return
      const configData = this.touchApp?.config.data as
        | { window?: { closeToTray?: boolean } }
        | undefined
      const closeToTray = configData?.window?.closeToTray ?? true
      const isQuitting = this.touchApp?.isQuitting || false
      const canCloseToTray = this.shouldShowTray() && this.tray !== null

      if (closeToTray && !isQuitting && canCloseToTray) {
        ;(event as { preventDefault: () => void }).preventDefault()
        safeWindow.hide()
        touchEventBus.emit(TalexEvents.WINDOW_HIDDEN, new WindowHiddenEvent())

        if (process.platform === 'darwin') {
          this.updateDockVisibility()
        }
      }
    })

    this.registerWindowListener('show', () => {
      const safeWindow = useAliveTarget(mainWindow)
      if (!safeWindow) return
      touchEventBus.emit(TalexEvents.WINDOW_SHOWN, new WindowShownEvent())

      if (process.platform === 'darwin') {
        this.updateDockVisibility()
      }
    })

    this.registerWindowListener('hide', () => {
      const safeWindow = useAliveTarget(mainWindow)
      if (!safeWindow) return
      touchEventBus.emit(TalexEvents.WINDOW_HIDDEN, new WindowHiddenEvent())

      if (process.platform === 'darwin') {
        this.updateDockVisibility()
      }
    })

    if (process.platform === 'darwin') {
      this.registerAppListener('browser-window-created', (_event, window) => {
        const browserWindow = window as Electron.BrowserWindow | undefined
        if (!browserWindow || browserWindow === mainWindow) return

        const refreshDockVisibility = (): void => this.updateDockVisibility()
        browserWindow.on('show', refreshDockVisibility)
        browserWindow.on('hide', refreshDockVisibility)
        browserWindow.on('closed', refreshDockVisibility)
        this.windowDisposers.push(() => {
          browserWindow.removeListener('show', refreshDockVisibility)
          browserWindow.removeListener('hide', refreshDockVisibility)
          browserWindow.removeListener('closed', refreshDockVisibility)
        })
      })

      this.registerAppListener('activate', () => {
        const safeWindow = useAliveTarget(mainWindow)
        if (!safeWindow) return
        if (!safeWindow.isVisible()) {
          if (this.suppressNextMacActivateShow) {
            this.suppressNextMacActivateShow = false
            trayManagerLog.info('Skip first macOS activate show after silent launch')
            return
          }
          safeWindow.show()
          safeWindow.focus()
        }
      })
    }
  }

  private registerEventListeners(): void {
    this.registerTouchEvent(TalexEvents.WINDOW_HIDDEN, () => {
      this.updateMenu({ windowVisible: false })
    })

    this.registerTouchEvent(TalexEvents.WINDOW_SHOWN, () => {
      this.updateMenu({ windowVisible: true })
    })

    this.registerTouchEvent(TalexEvents.LANGUAGE_CHANGED, () => {
      this.updateMenu()
    })

    this.registerTouchEvent(
      TalexEvents.DOWNLOAD_TASK_CHANGED,
      (event: ITouchEvent<TalexEvents>) => {
        const downloadEvent = event as DownloadTaskChangedEvent
        this.updateMenu({ activeDownloads: downloadEvent.activeCount })
      }
    )

    this.registerTouchEvent(TalexEvents.UPDATE_AVAILABLE, (event: ITouchEvent<TalexEvents>) => {
      const updateEvent = event as UpdateAvailableEvent
      this.updateMenu({ hasUpdate: true, updateVersion: updateEvent.version })
    })

    // The Open CoreBox and Capture Now rows print the keys that run them. The tray is built before
    // either module registers its key, and the keys move later too (a rebind in settings, a key
    // refused or lost to a conflict).
    this.eventDisposers.push(shortcutModule.onBindingsChanged(() => this.updateMenu()))
  }

  private getHideDockConfig(): boolean {
    try {
      const appConfig = getMainConfig(StorageList.APP_SETTING) as AppSetting
      const stored = appConfig?.setup?.hideDock
      return typeof stored === 'boolean' ? stored : appSettingOriginData.setup.hideDock
    } catch (error) {
      trayManagerLog.error('Failed to read hideDock config', { error })
      return false
    }
  }

  private getStartSilentConfig(): boolean {
    try {
      const appConfig = getMainConfig(StorageList.APP_SETTING) as AppSetting
      const stored = appConfig?.window?.startSilent
      return typeof stored === 'boolean' ? stored : appSettingOriginData.window.startSilent
    } catch (error) {
      trayManagerLog.error('Failed to read startSilent config', { error })
      return false
    }
  }

  /**
   * Setup Dock icon on macOS
   * 在 macOS 上设置 Dock 图标
   */
  private setupDockIcon(): void {
    if (process.platform !== 'darwin') return

    try {
      if (!app.dock) return

      const dockIcon = TrayIconProvider.getDockIcon()
      if (dockIcon.isEmpty()) {
        trayManagerLog.warn('Dock icon is empty, skip Dock icon setup')
        return
      }

      app.dock.setIcon(dockIcon)
      if (this.touchApp?.version === 'dev') {
        app.dock.setBadge(this.touchApp.version)
      }
    } catch (error) {
      trayManagerLog.error('Failed to setup Dock icon', { error })
    }
  }

  public updateDockVisibility(): void {
    if (process.platform !== 'darwin') return

    const mainWindow = useAliveTarget(this.touchApp?.window.window)
    if (!mainWindow) return
    const hideDock = this.getHideDockConfig()
    const hasDivisionBox = this.hasActiveDivisionBox()
    const trayAvailable = this.shouldShowTray() && this.tray !== null

    if (!trayAvailable) {
      this.setMacActivationPolicy('regular')
      this.setMacDockVisible(true)
      return
    }

    if (!hideDock) {
      this.setMacActivationPolicy('regular')
      this.setMacDockVisible(true)
      return
    }

    if (mainWindow.isVisible() || hasDivisionBox) {
      this.setMacActivationPolicy('regular')
      this.setMacDockVisible(true)
      return
    }

    this.setMacActivationPolicy('accessory')
    this.setMacDockVisible(false)
  }

  public getRuntimeSettingsSnapshot(): {
    showTray: boolean
    hideDock: boolean
    available: boolean
    trayReady: boolean
    windowVisible: boolean
  } {
    const windowVisible = this.syncWindowVisibilityState()
    return {
      showTray: this.shouldShowTray(),
      hideDock: this.getHideDockConfig(),
      available: true,
      trayReady: this.tray !== null,
      windowVisible
    }
  }

  public applyRuntimeSettings(): {
    showTray: boolean
    hideDock: boolean
    available: boolean
    trayReady: boolean
    windowVisible: boolean
  } {
    const shouldShow = this.shouldShowTray()
    this.syncWindowVisibilityState()
    if (shouldShow) {
      if (!this.tray) {
        this.initializeTray()
      }
      this.updateMenu()
    } else if (this.tray) {
      this.destroyTray()
    }

    if (process.platform === 'darwin') {
      this.updateDockVisibility()
    }

    return this.getRuntimeSettingsSnapshot()
  }

  private hasActiveDivisionBox(): boolean {
    try {
      const manager = DivisionBoxManager.getInstance()
      return manager.getActiveSessions().some((session) => {
        const window = useAliveTarget(session.getWindow()?.window)
        return window?.isVisible() === true
      })
    } catch {
      return false
    }
  }

  onDestroy(): MaybePromise<void> {
    for (const dispose of this.eventDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.eventDisposers = []

    for (const dispose of this.windowDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.windowDisposers = []

    for (const dispose of this.appDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.appDisposers = []
    this.clearPendingMacDockHideTimer()
    this.currentMacActivationPolicy = null
    this.currentMacDockVisible = null
    this.lastMacDockShowAt = 0

    this.destroyTray()
  }
}

const trayManagerModule = new TrayManager()

export { trayManagerModule }
