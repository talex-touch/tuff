import path from 'node:path'
import process from 'node:process'
import { StorageList } from '@talex-touch/utils'
import { buildWindowLocaleArg } from '@talex-touch/utils/renderer/window-role'
import type { OpenDevToolsOptions } from 'electron'
import { BrowserWindow, app, dialog, screen, shell } from 'electron'
import fse from 'fs-extra'
import { MainWindowOption } from '../config/default'
import { getAnalyticsMessageStore } from '../modules/analytics/message-store'
import { installBundledOfficialPluginSeeds } from '../modules/plugin/official-plugin-seed'
import { getMainConfig, saveMainConfig } from '../modules/storage'
import { TalexTouch } from '../types'
import { checkDirWithCreate } from '../utils/common-util'
import { devProcessManager } from '../utils/dev-process-manager'
import { getLocale, t } from '../utils/i18n-helper'
import { mainLog } from '../utils/logger'
import { getAppVersionSafe } from '../utils/version-util'
import { isAutoDevtoolsDisabled } from './acceptance-mode'
import { genTouchChannel } from './channel-core'
import { AppStartEvent, TalexEvents, touchEventBus } from './eventbus/touch-event'
import type { QuitIntentKind } from './quit-intent'
import { setQuitIntent } from './quit-intent'
import {
  getDisplayLayoutSignature,
  normalizeBoundsToDisplays,
  pickBestMainWindowBounds,
  upsertMainWindowStateProfile
} from './main-window-state'
import { ModuleManager } from './module-manager'
import { innerRootPath } from './precore'
import { resolveSilentLaunchIntent } from './silent-launch'
import { TouchConfig } from './touch-config'
import { TouchWindow } from './touch-window'

type TouchChannelInstance = ReturnType<typeof genTouchChannel>

interface RendererOverrideState {
  version: string
  path: string
  coreRange?: string
  enabled: boolean
  updatedAt: number
  lastError?: string
  sourceTag?: string
  sha256?: string
}

interface BufferedWindowListener {
  event: string | symbol
  listener: (...args: unknown[]) => void
  once: boolean
  prepend?: boolean
}

const DEFAULT_MAIN_WINDOW_HIBERNATE_MS = 90_000
const MIN_MAIN_WINDOW_HIBERNATE_MS = 15_000

function resolveMainWindowHibernateDelayMs(): number {
  const raw = process.env.TUFF_MAIN_WINDOW_HIBERNATE_MS?.trim().toLowerCase()
  if (raw === '0' || raw === 'off' || raw === 'false' || raw === 'disabled') {
    return 0
  }
  if (!raw) {
    return DEFAULT_MAIN_WINDOW_HIBERNATE_MS
  }
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0
  }
  return Math.max(MIN_MAIN_WINDOW_HIBERNATE_MS, parsed)
}

function createHibernatedWebContentsStub(): Electron.WebContents {
  const noop = () => undefined
  const stub = {
    id: -1,
    isDestroyed: () => true,
    isLoading: () => false,
    isDevToolsOpened: () => false,
    isFocused: () => false,
    getURL: () => '',
    send: noop,
    focus: noop,
    reload: noop,
    openDevTools: noop,
    closeDevTools: noop,
    executeJavaScript: async () => undefined,
    on: () => stub,
    once: () => stub,
    off: () => stub,
    addListener: () => stub,
    removeListener: () => stub,
    removeAllListeners: () => stub
  }
  return stub as unknown as Electron.WebContents
}

const HIBERNATED_WEB_CONTENTS_STUB = createHibernatedWebContentsStub()

const WAKE_TRIGGER_METHODS = new Set<string | symbol>([
  'show',
  'showInactive',
  'focus',
  'restore',
  'maximize',
  'unmaximize',
  'moveTop',
  'center',
  'loadURL',
  'loadFile',
  'setFullScreen'
])

/**
 * Transparent `ITouchWindow` facade supporting lazy creation on silent start and automatic
 * hibernation after the MainWindow has remained hidden while idle.
 *
 * External callers (`tray-manager`, `app-destination-navigation`, `commonChannel`, `channel-core`)
 * interact with `touchApp.window` and `touchApp.window.window` without knowing whether the real
 * `BrowserWindow` is currently live, deferred, or hibernated.
 */
class LazyMainWindowFacade implements TalexTouch.ITouchWindow {
  public readonly window: BrowserWindow
  private readonly listeners: BufferedWindowListener[] = []
  private readonly maximizedListeners = new Set<(maximized: boolean) => void>()
  private detachRealMaximizedListeners: Array<() => void> = []
  private readonly wrappedListeners = new WeakMap<
    (...args: unknown[]) => void,
    Map<string | symbol, (...args: unknown[]) => void>
  >()

  constructor(
    private readonly host: {
      getRealTouchWindow: () => TouchWindow | null
      ensureMainWindow: (options?: { show?: boolean; load?: boolean }) => TouchWindow
      isQuitting: () => boolean
      isHibernatingNow: () => boolean
      getFallbackBounds: () => Electron.Rectangle
    }
  ) {
    this.window = this.createBrowserWindowProxy()
  }

  private getWrappedListener(
    event: string | symbol,
    listener: (...args: unknown[]) => void
  ): (...args: unknown[]) => void {
    let byEvent = this.wrappedListeners.get(listener)
    if (!byEvent) {
      byEvent = new Map()
      this.wrappedListeners.set(listener, byEvent)
    }
    const existing = byEvent.get(event)
    if (existing) return existing

    const wrapped = (...args: unknown[]) => {
      // Intentional hibernation destroys the BrowserWindow to reclaim Chromium memory;
      // external 'closed' listeners (e.g. app quit / cleanup) must not treat hibernation as exit.
      if (event === 'closed' && this.host.isHibernatingNow()) {
        return
      }
      listener(...args)
    }
    byEvent.set(event, wrapped)
    return wrapped
  }

  public attachBufferedListeners(realTouchWindow: TouchWindow): void {
    const realWin = realTouchWindow.window
    for (const entry of [...this.listeners]) {
      const targetListener = this.getWrappedListener(entry.event, entry.listener)
      if (entry.once) {
        const onceWrapper = (...args: unknown[]) => {
          if (entry.event === 'closed' && this.host.isHibernatingNow()) {
            return
          }
          const idx = this.listeners.indexOf(entry)
          if (idx >= 0) this.listeners.splice(idx, 1)
          entry.listener(...args)
        }
        realWin.once(entry.event as Parameters<BrowserWindow['once']>[0], onceWrapper as never)
      } else if (entry.prepend) {
        realWin.prependListener(
          entry.event as Parameters<BrowserWindow['prependListener']>[0],
          targetListener as never
        )
      } else {
        realWin.on(entry.event as Parameters<BrowserWindow['on']>[0], targetListener as never)
      }
    }

    this.detachMaximizedBindings()
    for (const listener of this.maximizedListeners) {
      this.detachRealMaximizedListeners.push(realTouchWindow.onMaximizedChanged(listener))
    }
  }

  public detachMaximizedBindings(): void {
    for (const dispose of this.detachRealMaximizedListeners) {
      try {
        dispose()
      } catch {
        // ignore disposer errors on destroyed window
      }
    }
    this.detachRealMaximizedListeners = []
  }

  private addBufferedListener(
    event: string | symbol,
    listener: (...args: unknown[]) => void,
    once: boolean,
    prepend = false
  ): void {
    const entry: BufferedWindowListener = { event, listener, once, prepend }
    this.listeners.push(entry)
    const realWin = this.host.getRealTouchWindow()?.window
    if (realWin && !realWin.isDestroyed()) {
      const targetListener = this.getWrappedListener(event, listener)
      if (once) {
        const onceWrapper = (...args: unknown[]) => {
          if (event === 'closed' && this.host.isHibernatingNow()) {
            return
          }
          const idx = this.listeners.indexOf(entry)
          if (idx >= 0) this.listeners.splice(idx, 1)
          listener(...args)
        }
        realWin.once(event as Parameters<BrowserWindow['once']>[0], onceWrapper as never)
      } else if (prepend) {
        realWin.prependListener(
          event as Parameters<BrowserWindow['prependListener']>[0],
          targetListener as never
        )
      } else {
        realWin.on(event as Parameters<BrowserWindow['on']>[0], targetListener as never)
      }
    }
  }

  private removeBufferedListener(
    event: string | symbol,
    listener: (...args: unknown[]) => void
  ): void {
    for (let i = this.listeners.length - 1; i >= 0; i -= 1) {
      if (this.listeners[i].event === event && this.listeners[i].listener === listener) {
        this.listeners.splice(i, 1)
      }
    }
    const realWin = this.host.getRealTouchWindow()?.window
    if (realWin && !realWin.isDestroyed()) {
      const wrapped = this.wrappedListeners.get(listener)?.get(event) ?? listener
      realWin.removeListener(
        event as Parameters<BrowserWindow['removeListener']>[0],
        wrapped as never
      )
    }
  }

  private createBrowserWindowProxy(): BrowserWindow {
    const target = {} as BrowserWindow
    const proxy = new Proxy(target, {
      get: (_target, prop) => {
        if (prop === 'on' || prop === 'addListener') {
          return (event: string | symbol, listener: (...args: unknown[]) => void) => {
            this.addBufferedListener(event, listener, false)
            return proxy
          }
        }
        if (prop === 'once') {
          return (event: string | symbol, listener: (...args: unknown[]) => void) => {
            this.addBufferedListener(event, listener, true)
            return proxy
          }
        }
        if (prop === 'prependListener') {
          return (event: string | symbol, listener: (...args: unknown[]) => void) => {
            this.addBufferedListener(event, listener, false, true)
            return proxy
          }
        }
        if (prop === 'off' || prop === 'removeListener') {
          return (event: string | symbol, listener: (...args: unknown[]) => void) => {
            this.removeBufferedListener(event, listener)
            return proxy
          }
        }

        const realTouch = this.host.getRealTouchWindow()
        const realWin = realTouch && !realTouch.window.isDestroyed() ? realTouch.window : null

        if (prop === 'isDestroyed') {
          return () => (realWin ? realWin.isDestroyed() : this.host.isQuitting())
        }

        if (!realWin) {
          if (prop === 'id') return -1
          if (prop === 'webContents') return HIBERNATED_WEB_CONTENTS_STUB
          if (
            prop === 'isVisible' ||
            prop === 'isFocused' ||
            prop === 'isMinimized' ||
            prop === 'isMaximized' ||
            prop === 'isFullScreen' ||
            prop === 'isAlwaysOnTop'
          ) {
            return () => false
          }
          if (prop === 'getBounds' || prop === 'getNormalBounds') {
            return () => ({ ...this.host.getFallbackBounds() })
          }
          if (prop === 'getSize') {
            return () => {
              const bounds = this.host.getFallbackBounds()
              return [bounds.width, bounds.height]
            }
          }
          if (
            prop === 'hide' ||
            prop === 'blur' ||
            prop === 'minimize' ||
            prop === 'close' ||
            prop === 'destroy' ||
            prop === 'setBounds' ||
            prop === 'setTitle' ||
            prop === 'setSkipTaskbar'
          ) {
            return () => undefined
          }
          if (WAKE_TRIGGER_METHODS.has(prop)) {
            return (...args: unknown[]) => {
              if (this.host.isQuitting()) return undefined
              const woken = this.host.ensureMainWindow({
                show: prop === 'show' || prop === 'focus' || prop === 'restore',
                load: true
              })
              const fn = Reflect.get(woken.window, prop)
              if (typeof fn === 'function') {
                return fn.apply(woken.window, args)
              }
              return undefined
            }
          }
          return undefined
        }

        const value = Reflect.get(realWin, prop)
        if (typeof value === 'function') {
          return value.bind(realWin)
        }
        return value
      }
    })

    return proxy
  }

  public close(): void {
    const real = this.host.getRealTouchWindow()
    if (real && !real.window.isDestroyed()) {
      real.close()
    }
  }

  public minimize(): void {
    const real = this.host.getRealTouchWindow()
    if (real && !real.window.isDestroyed()) {
      real.minimize()
    }
  }

  public maximize(): void {
    const real = this.host.ensureMainWindow({ show: true, load: true })
    real.maximize()
  }

  public unmaximize(): void {
    const real = this.host.getRealTouchWindow()
    if (real && !real.window.isDestroyed()) {
      real.unmaximize()
    }
  }

  public isMaximized(): boolean {
    const real = this.host.getRealTouchWindow()
    return Boolean(real && !real.window.isDestroyed() && real.isMaximized())
  }

  public toggleMaximize(): boolean {
    const real = this.host.ensureMainWindow({ show: true, load: true })
    return real.toggleMaximize()
  }

  public onMaximizedChanged(listener: (maximized: boolean) => void): () => void {
    this.maximizedListeners.add(listener)
    const real = this.host.getRealTouchWindow()
    const realDispose =
      real && !real.window.isDestroyed() ? real.onMaximizedChanged(listener) : null
    if (realDispose) {
      this.detachRealMaximizedListeners.push(realDispose)
    }
    return () => {
      this.maximizedListeners.delete(listener)
      realDispose?.()
    }
  }

  public openDevTools(options?: OpenDevToolsOptions): void {
    const real = this.host.ensureMainWindow({ show: true, load: true })
    real.openDevTools(options)
  }

  public async loadURL(
    url: string,
    options?: TalexTouch.LoadURLOptions
  ): Promise<Electron.WebContents> {
    const real = this.host.ensureMainWindow({ show: false, load: false })
    return await real.loadURL(url, options)
  }

  public async loadFile(
    filePath: string,
    options?: TalexTouch.LoadFileOptions
  ): Promise<Electron.WebContents> {
    const real = this.host.ensureMainWindow({ show: false, load: false })
    return await real.loadFile(filePath, options)
  }
}

export class TouchApp implements TalexTouch.TouchApp {
  readonly rootPath: string = innerRootPath
  private readonly messageStore = getAnalyticsMessageStore()

  app: Electron.App

  window: TalexTouch.ITouchWindow

  config: TalexTouch.IConfiguration

  version: TalexTouch.AppVersion

  moduleManager: TalexTouch.IModuleManager<TalexEvents>

  channel: TouchChannelInstance

  public isQuitting = false

  private _startSilent = false
  private readonly startupAppSettings: Record<string, unknown>
  private readonly mainWindowFacade: LazyMainWindowFacade
  private realMainWindow: TouchWindow | null = null
  private mainWindowLoaded = false
  private mainWindowLoadingPromise: Promise<void> | null = null
  private mainWindowHibernated = false
  private hibernatingNow = false
  private lastKnownMainWindowBounds: Electron.Rectangle
  private mainWindowHibernateTimer: NodeJS.Timeout | null = null
  private readonly mainWindowHibernateDelayMs = resolveMainWindowHibernateDelayMs()
  private readonly hibernationBlockers = new Map<string, () => boolean>()
  private readonly mainWindowDemandListeners = new Set<() => void>()
  private mainWindowDemanded = false

  private mainWindowBoundsSaveTimer: NodeJS.Timeout | null = null
  private readonly initPromise: Promise<void>
  private initError: unknown | null = null
  private foregroundModulesLoaded = false
  private resolveForegroundModulesLoaded!: () => void
  private readonly foregroundModulesReadyPromise: Promise<void>

  private resolveRendererOverrideStatePath(): string {
    return path.join(this.rootPath, 'config', 'renderer-override.json')
  }

  private readRendererOverrideState(): RendererOverrideState | null {
    const statePath = this.resolveRendererOverrideStatePath()
    try {
      if (!fse.existsSync(statePath)) {
        return null
      }
      const content = fse.readFileSync(statePath, 'utf-8')
      const parsed = JSON.parse(content) as RendererOverrideState
      if (parsed && typeof parsed === 'object') {
        return parsed
      }
      return null
    } catch (error) {
      mainLog.warn('Failed to read renderer override state', { error })
      return null
    }
  }

  private disableRendererOverride(state: RendererOverrideState, reason: string): void {
    const updated: RendererOverrideState = {
      ...state,
      enabled: false,
      lastError: reason,
      updatedAt: Date.now()
    }
    try {
      fse.ensureDirSync(path.dirname(this.resolveRendererOverrideStatePath()))
      fse.writeFileSync(this.resolveRendererOverrideStatePath(), JSON.stringify(updated, null, 2))
      mainLog.warn('Renderer override disabled', {
        meta: { reason, path: state.path }
      })
      this.messageStore.add({
        source: 'update',
        severity: 'warn',
        title: 'Renderer override disabled',
        message: reason,
        meta: {
          version: state.version,
          tag: state.sourceTag,
          path: state.path
        }
      })
    } catch (error) {
      mainLog.warn('Failed to persist renderer override state', { error })
    }
  }

  private resolveRendererOverridePath(): string | null {
    const state = this.readRendererOverrideState()
    if (!state?.enabled) {
      return null
    }

    if (process.env.TUFF_ENABLE_RENDERER_OVERRIDE !== '1') {
      this.disableRendererOverride(state, 'renderer override disabled by default')
      return null
    }

    const indexPath = path.join(state.path, 'index.html')
    if (!fse.existsSync(indexPath)) {
      this.disableRendererOverride(state, 'override index.html missing')
      return null
    }

    if (state.coreRange && !this.isCoreRangeCompatible(state.coreRange)) {
      this.disableRendererOverride(state, `coreRange mismatch: ${state.coreRange}`)
      return null
    }

    return indexPath
  }

  private isCoreRangeCompatible(coreRange: string): boolean {
    const version = getAppVersionSafe()
    return this.satisfiesVersionRange(version, coreRange)
  }

  private satisfiesVersionRange(version: string, range: string): boolean {
    const normalized = range.trim()
    if (!normalized) return false

    const orGroups = normalized
      .split('||')
      .map((part) => part.trim())
      .filter(Boolean)

    if (!orGroups.length) return false

    return orGroups.some((group) => {
      const tokens = group.split(/\s+/).filter(Boolean)
      if (!tokens.length) return false
      return tokens.every((token) => this.evaluateRangeToken(version, token))
    })
  }

  private evaluateRangeToken(version: string, token: string): boolean {
    const match = token.match(/^(>=|<=|>|<|=)?\s*(.+)$/)
    if (!match) return false

    const operator = match[1] ?? '='
    const target = match[2]?.trim()
    if (!target) return false

    const comparison = this.compareVersions(version, target)

    switch (operator) {
      case '>':
        return comparison === 1
      case '>=':
        return comparison === 1 || comparison === 0
      case '<':
        return comparison === -1
      case '<=':
        return comparison === -1 || comparison === 0
      case '=':
      default:
        return comparison === 0
    }
  }

  private compareVersions(a: string | undefined, b: string | undefined): -1 | 0 | 1 {
    if (!a && !b) return 0
    if (!a) return -1
    if (!b) return 1

    const parsedA = this.parseComparableVersion(a)
    const parsedB = this.parseComparableVersion(b)

    if (parsedA.major !== parsedB.major) {
      return parsedA.major < parsedB.major ? -1 : 1
    }
    if (parsedA.minor !== parsedB.minor) {
      return parsedA.minor < parsedB.minor ? -1 : 1
    }
    if (parsedA.patch !== parsedB.patch) {
      return parsedA.patch < parsedB.patch ? -1 : 1
    }

    return this.comparePrereleases(parsedA.prerelease, parsedB.prerelease)
  }

  private parseComparableVersion(version: string): {
    major: number
    minor: number
    patch: number
    prerelease: string[]
  } {
    const cleaned = version.replace(/^v/i, '').trim()
    const [main, prerelease] = cleaned.split('-', 2)
    const [major = 0, minor = 0, patch = 0] = (main || '')
      .split('.')
      .map((value) => Number.parseInt(value, 10) || 0)

    return {
      major,
      minor,
      patch,
      prerelease: prerelease ? prerelease.split('.') : []
    }
  }

  private comparePrereleases(a: string[], b: string[]): -1 | 0 | 1 {
    if (a.length === 0 && b.length > 0) return 1
    if (a.length > 0 && b.length === 0) return -1
    if (a.length === 0 && b.length === 0) return 0

    const maxLen = Math.max(a.length, b.length)
    for (let index = 0; index < maxLen; index += 1) {
      const aPart = a[index]
      const bPart = b[index]

      if (aPart === undefined) return -1
      if (bPart === undefined) return 1

      const aNum = Number.parseInt(aPart, 10)
      const bNum = Number.parseInt(bPart, 10)
      const aIsNum = !Number.isNaN(aNum)
      const bIsNum = !Number.isNaN(bNum)

      if (aIsNum && !bIsNum) return -1
      if (!aIsNum && bIsNum) return 1

      if (aIsNum && bIsNum) {
        if (aNum < bNum) return -1
        if (aNum > bNum) return 1
        continue
      }

      if (aPart < bPart) return -1
      if (aPart > bPart) return 1
    }

    return 0
  }

  private resolveInitialMainWindowBounds(
    appSettings: Record<string, unknown>
  ): Electron.Rectangle | null {
    try {
      const displays = screen.getAllDisplays()
      const primary = screen.getPrimaryDisplay()

      const defaultSize = {
        width: typeof MainWindowOption.width === 'number' ? MainWindowOption.width : 1440,
        height: typeof MainWindowOption.height === 'number' ? MainWindowOption.height : 900
      }
      const minSize = {
        width: typeof MainWindowOption.minWidth === 'number' ? MainWindowOption.minWidth : 0,
        height: typeof MainWindowOption.minHeight === 'number' ? MainWindowOption.minHeight : 0
      }

      const layoutSignature = getDisplayLayoutSignature(displays)
      const state = (appSettings as { window?: { mainWindowState?: unknown } }).window
        ?.mainWindowState
      const picked = pickBestMainWindowBounds(
        state,
        layoutSignature,
        displays,
        primary,
        defaultSize,
        minSize
      )

      if (picked.reason !== 'default') {
        mainLog.debug('Restoring main window bounds', {
          meta: { reason: picked.reason, layout: layoutSignature }
        })
      }

      return picked.bounds as Electron.Rectangle
    } catch (error) {
      mainLog.warn('Failed to resolve initial main window bounds', { error })
      return null
    }
  }

  private async showFileNotFoundDialog(filePath: string, triedPaths: string[]): Promise<void> {
    const window = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]

    const detail = [
      t('nativeDialogs.rendererMissing.damaged'),
      '',
      t('nativeDialogs.rendererMissing.reinstall'),
      '',
      t('nativeDialogs.rendererMissing.attachLog')
    ].join('\n')
    mainLog.error('Renderer entry missing, showing recovery dialog', {
      meta: { filePath, triedPaths: triedPaths.join(', ') }
    })

    const { response } = await dialog.showMessageBox(window || undefined, {
      type: 'error',
      title: t('nativeDialogs.rendererMissing.title'),
      message: t('nativeDialogs.rendererMissing.message'),
      detail,
      buttons: [t('nativeDialogs.ok'), t('nativeDialogs.rendererMissing.openLogFolder')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })

    if (response === 1) {
      const opened = await shell.openPath(app.getPath('logs'))
      if (opened) {
        mainLog.warn('Failed to open the log folder from the recovery dialog', {
          meta: { reason: opened }
        })
      }
    }
  }

  constructor(app: Electron.App, startupAppSettings: Record<string, unknown> = {}) {
    mainLog.info('Running under application root', {
      meta: { root: this.rootPath }
    })
    checkDirWithCreate(this.rootPath, true)

    this.startupAppSettings = startupAppSettings
    const silentLaunchIntent = resolveSilentLaunchIntent({
      app,
      argv: process.argv,
      settings: startupAppSettings
    })

    this._startSilent = silentLaunchIntent.silent
    const initialBounds = this.resolveInitialMainWindowBounds(startupAppSettings)
    this.lastKnownMainWindowBounds = initialBounds ?? {
      x: 0,
      y: 0,
      width: typeof MainWindowOption.width === 'number' ? MainWindowOption.width : 1440,
      height: typeof MainWindowOption.height === 'number' ? MainWindowOption.height : 900
    }

    this.app = app
    this.version = app.isPackaged ? TalexTouch.AppVersion.RELEASE : TalexTouch.AppVersion.DEV
    this.prepareBundledOfficialPluginSeeds()

    if (!app.isPackaged) {
      devProcessManager.init()
      mainLog.debug('Development process manager initialized')
    }

    if (this._startSilent) {
      mainLog.info(
        'Silent start mode enabled; MainWindow creation deferred until first user demand',
        {
          meta: { source: silentLaunchIntent.source }
        }
      )
    }

    this.foregroundModulesReadyPromise = new Promise<void>((resolve) => {
      this.resolveForegroundModulesLoaded = resolve
    })

    this.mainWindowFacade = new LazyMainWindowFacade({
      getRealTouchWindow: () => this.realMainWindow,
      ensureMainWindow: (options) => this.ensureMainWindow(options),
      isQuitting: () => this.isQuitting,
      isHibernatingNow: () => this.hibernatingNow,
      getFallbackBounds: () => this.lastKnownMainWindowBounds
    })
    this.window = this.mainWindowFacade

    // Non-silent launches allocate MainWindow immediately; silent launches skip creating
    // the heavy MainWindow Chromium renderer process until the user explicitly opens it.
    if (!this._startSilent) {
      this.ensureMainWindow({ show: false, load: false })
    }

    this.channel = genTouchChannel(this)
    this.moduleManager = new ModuleManager(this, this.channel, {
      eventBus: touchEventBus,
      beforeQuitEventName: TalexEvents.BEFORE_APP_QUIT
    })
    this.config = new TouchConfig(this)

    touchEventBus.on(TalexEvents.ALL_MODULES_LOADED, () => {
      if (this.isMainWindowAlive()) {
        this.schedulePersistMainWindowBounds()
      }
    })

    app.setAppUserModelId('com.tagzxia.talex-touch')

    this.initPromise = this.__init__()
      .then(() => {
        mainLog.success('TouchApp runtime initialized')
      })
      .catch((error) => {
        this.initError = error
        mainLog.error('TouchApp runtime initialization failed', { error })
      })
  }

  private buildMainWindowOptions(autoShow: boolean): TalexTouch.TouchWindowConstructorOptions {
    let settingsForBounds: Record<string, unknown> = this.startupAppSettings
    try {
      const liveSettings = getMainConfig(StorageList.APP_SETTING)
      if (liveSettings && typeof liveSettings === 'object') {
        settingsForBounds = liveSettings as Record<string, unknown>
      }
    } catch {
      // Storage may not be initialized yet during early Tier-0 boot.
    }

    const resolvedBounds =
      this.resolveInitialMainWindowBounds(settingsForBounds) ?? this.lastKnownMainWindowBounds

    return {
      ...MainWindowOption,
      webPreferences: {
        ...MainWindowOption.webPreferences,
        additionalArguments: [
          ...(MainWindowOption.webPreferences?.additionalArguments ?? []),
          buildWindowLocaleArg(getLocale())
        ]
      },
      autoShow,
      ...resolvedBounds
    }
  }

  /**
   * Ensures the real MainWindow `TouchWindow` exists (creating or restoring from hibernation),
   * notifies MainWindow demand subscribers (activating Tier-3 modules), and loads `index.html`.
   */
  public ensureMainWindow(options: { show?: boolean; load?: boolean } = {}): TouchWindow {
    const shouldShow = options.show === true
    const shouldLoad = options.load !== false

    this.notifyMainWindowDemand()
    this.clearMainWindowHibernateTimer()

    if (this.realMainWindow && !this.realMainWindow.window.isDestroyed()) {
      if (shouldLoad && !this.mainWindowLoaded && !this.mainWindowLoadingPromise) {
        void this.loadMainWindowContent({ show: shouldShow }).catch((error) => {
          mainLog.error('Failed to load MainWindow content', { error })
        })
      }
      return this.realMainWindow
    }

    const wasHibernated = this.mainWindowHibernated
    this.mainWindowHibernated = false
    this.mainWindowLoaded = false
    this.mainWindowLoadingPromise = null

    const touchWindow = new TouchWindow(this.buildMainWindowOptions(shouldShow))
    this.realMainWindow = touchWindow
    this.attachRealMainWindowLifecycle(touchWindow)
    this.mainWindowFacade.attachBufferedListeners(touchWindow)

    if (wasHibernated) {
      mainLog.info('MainWindow restored from hibernation')
    }

    if (shouldLoad) {
      void this.loadMainWindowContent({ show: shouldShow }).catch((error) => {
        mainLog.error('Failed to load MainWindow content on wake', { error })
      })
    }

    return touchWindow
  }

  public isMainWindowAlive(): boolean {
    return Boolean(this.realMainWindow && !this.realMainWindow.window.isDestroyed())
  }

  public isMainWindowHibernated(): boolean {
    return this.mainWindowHibernated
  }

  public registerHibernationBlocker(id: string, isBlocked: () => boolean): () => void {
    this.hibernationBlockers.set(id, isBlocked)
    return () => {
      this.hibernationBlockers.delete(id)
    }
  }

  public onMainWindowDemand(listener: () => void): () => void {
    if (this.mainWindowDemanded || this.isMainWindowAlive()) {
      try {
        listener()
      } catch (error) {
        mainLog.warn('MainWindow demand listener failed', { error })
      }
      return () => {}
    }
    this.mainWindowDemandListeners.add(listener)
    return () => {
      this.mainWindowDemandListeners.delete(listener)
    }
  }

  private notifyMainWindowDemand(): void {
    if (this.mainWindowDemanded) return
    this.mainWindowDemanded = true
    for (const listener of [...this.mainWindowDemandListeners]) {
      try {
        listener()
      } catch (error) {
        mainLog.warn('MainWindow demand listener failed', { error })
      }
    }
    this.mainWindowDemandListeners.clear()
  }

  private hasActiveHibernationBlocker(): boolean {
    for (const [id, isBlocked] of this.hibernationBlockers.entries()) {
      try {
        if (isBlocked()) {
          mainLog.debug('MainWindow hibernation deferred by active blocker', { meta: { id } })
          return true
        }
      } catch {
        // Ignore faulty blocker checks.
      }
    }
    return false
  }

  private clearMainWindowHibernateTimer(): void {
    if (this.mainWindowHibernateTimer) {
      clearTimeout(this.mainWindowHibernateTimer)
      this.mainWindowHibernateTimer = null
    }
  }

  private scheduleMainWindowHibernation(): void {
    this.clearMainWindowHibernateTimer()
    if (this.isQuitting || this.mainWindowHibernateDelayMs <= 0) return

    this.mainWindowHibernateTimer = setTimeout(() => {
      this.mainWindowHibernateTimer = null
      const win = this.realMainWindow?.window
      if (this.isQuitting || !win || win.isDestroyed() || win.isVisible()) {
        return
      }
      if (win.webContents.isDevToolsOpened() || this.hasActiveHibernationBlocker()) {
        this.scheduleMainWindowHibernation()
        return
      }
      this.hibernateMainWindow('idle-hidden-timeout')
    }, this.mainWindowHibernateDelayMs)
    this.mainWindowHibernateTimer.unref?.()
  }

  /**
   * Destroys the hidden MainWindow `BrowserWindow` to reclaim its Chromium renderer process
   * while idle. Re-opening via tray, Dock, deep-link, or navigation transparently recreates it.
   */
  public hibernateMainWindow(reason = 'manual'): boolean {
    this.clearMainWindowHibernateTimer()
    const realTouch = this.realMainWindow
    if (this.isQuitting || !realTouch || realTouch.window.isDestroyed()) {
      return false
    }
    const win = realTouch.window
    if (
      win.isVisible() ||
      win.webContents.isDevToolsOpened() ||
      this.hasActiveHibernationBlocker()
    ) {
      return false
    }

    this.persistMainWindowBounds()
    if (this.mainWindowBoundsSaveTimer) {
      clearTimeout(this.mainWindowBoundsSaveTimer)
      this.mainWindowBoundsSaveTimer = null
    }

    this.mainWindowFacade.detachMaximizedBindings()
    this.hibernatingNow = true
    try {
      this.realMainWindow = null
      this.mainWindowLoaded = false
      this.mainWindowLoadingPromise = null
      this.mainWindowHibernated = true
      win.destroy()
      mainLog.info('MainWindow hibernated to reclaim renderer memory', { meta: { reason } })
      return true
    } catch (error) {
      mainLog.warn('Failed to hibernate MainWindow', { error, meta: { reason } })
      return false
    } finally {
      this.hibernatingNow = false
    }
  }

  private syncMainWindowCompositorFreeze(win: BrowserWindow, frozen: boolean): void {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    void win.webContents
      .executeJavaScript(
        `document.documentElement?.classList?.toggle('tuff-compositor-frozen', ${frozen ? 'true' : 'false'})`,
        true
      )
      .catch(() => {})
  }

  private attachRealMainWindowLifecycle(touchWindow: TouchWindow): void {
    const win = touchWindow.window

    // Disable Ctrl+R / Cmd+R reload in production
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'r' && (input.control || input.meta)) {
        if (app.isPackaged) {
          event.preventDefault()
        }
      }
    })

    win.on('resize', () => this.schedulePersistMainWindowBounds())
    win.on('move', () => this.schedulePersistMainWindowBounds())

    win.on('hide', () => {
      this.syncMainWindowCompositorFreeze(win, true)
      this.scheduleMainWindowHibernation()
    })

    win.on('minimize', () => {
      this.syncMainWindowCompositorFreeze(win, true)
    })

    win.on('show', () => {
      this.clearMainWindowHibernateTimer()
      this.syncMainWindowCompositorFreeze(win, false)
    })

    win.on('restore', () => {
      this.clearMainWindowHibernateTimer()
      this.syncMainWindowCompositorFreeze(win, false)
    })

    win.on('focus', () => {
      this.clearMainWindowHibernateTimer()
      this.syncMainWindowCompositorFreeze(win, false)
    })

    win.on('closed', () => {
      if (this.realMainWindow === touchWindow) {
        this.realMainWindow = null
        this.mainWindowLoaded = false
        this.mainWindowLoadingPromise = null
      }
      this.clearMainWindowHibernateTimer()
    })
  }

  private schedulePersistMainWindowBounds(): void {
    if (this.mainWindowBoundsSaveTimer) {
      clearTimeout(this.mainWindowBoundsSaveTimer)
    }

    this.mainWindowBoundsSaveTimer = setTimeout(() => {
      this.mainWindowBoundsSaveTimer = null
      this.persistMainWindowBounds()
    }, 320)
  }

  public async waitUntilInitialized(): Promise<void> {
    await this.initPromise
    if (this.initError) {
      if (this.initError instanceof Error) {
        throw this.initError
      }
      throw new Error(String(this.initError))
    }
  }

  public markForegroundModulesLoaded(): void {
    if (this.foregroundModulesLoaded) return
    this.foregroundModulesLoaded = true
    this.resolveForegroundModulesLoaded()
  }

  public waitUntilForegroundModulesLoaded(): Promise<void> {
    return this.foregroundModulesReadyPromise
  }

  public isSilentStart(): boolean {
    return this._startSilent
  }

  private persistMainWindowBounds(): void {
    const win = this.realMainWindow?.window
    if (!win || win.isDestroyed()) return

    const rawBounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds()

    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay()
    const minSize = {
      width: typeof MainWindowOption.minWidth === 'number' ? MainWindowOption.minWidth : 0,
      height: typeof MainWindowOption.minHeight === 'number' ? MainWindowOption.minHeight : 0
    }

    const layoutSignature = getDisplayLayoutSignature(displays)
    const bounds = normalizeBoundsToDisplays(rawBounds, displays, primary, minSize)
    this.lastKnownMainWindowBounds = bounds as Electron.Rectangle

    try {
      const appSettings = getMainConfig(StorageList.APP_SETTING)
      upsertMainWindowStateProfile(appSettings, layoutSignature, bounds)
      saveMainConfig(StorageList.APP_SETTING, appSettings)
    } catch (error) {
      mainLog.warn('Failed to persist main window bounds', { error })
    }
  }

  /**
   * Install the official plugin seeds before the plugin module scans its root.
   */
  private prepareBundledOfficialPluginSeeds(): void {
    const seedRoot = app.isPackaged
      ? path.join(process.resourcesPath, 'bundled-plugins')
      : path.join(app.getAppPath(), 'resources', 'bundled-plugins')

    try {
      const results = installBundledOfficialPluginSeeds({
        seedRoot,
        runtimePluginRoot: path.join(this.rootPath, 'modules', 'plugins')
      })
      for (const result of results) {
        mainLog.info('Bundled official plugin seed prepared', {
          meta: {
            pluginName: result.pluginName,
            seedVersion: result.seedVersion,
            localVersion: result.localVersion,
            status: result.status
          }
        })
      }
    } catch (error) {
      mainLog.error('Failed to prepare bundled official plugin seeds', { error })
    }
  }

  private async loadMainWindowContent(options: { show: boolean }): Promise<void> {
    if (this.mainWindowLoaded) {
      if (options.show && this.realMainWindow && !this.realMainWindow.window.isDestroyed()) {
        this.realMainWindow.window.show()
      }
      return
    }
    if (this.mainWindowLoadingPromise) {
      await this.mainWindowLoadingPromise
      if (options.show && this.realMainWindow && !this.realMainWindow.window.isDestroyed()) {
        this.realMainWindow.window.show()
      }
      return
    }

    const touchWindow = this.realMainWindow
    if (!touchWindow || touchWindow.window.isDestroyed()) return

    const shouldOpenDevtools =
      this.version === TalexTouch.AppVersion.DEV && !this._startSilent && !isAutoDevtoolsDisabled()

    const loadTask = (async () => {
      const renderTimer = mainLog.time('Renderer boot', 'success')

      if (app.isPackaged || this.version === TalexTouch.AppVersion.RELEASE) {
        mainLog.info('Booting packaged build', {
          meta: { appPath: app.getAppPath() }
        })

        const appPath = app.getAppPath()
        const overridePath = this.resolveRendererOverridePath()
        const possiblePaths = [
          ...(overridePath ? [overridePath] : []),
          path.join(__dirname, '..', 'renderer', 'index.html'),
          path.join(appPath, 'renderer', 'index.html'),
          ...(process.resourcesPath
            ? [
                path.join(process.resourcesPath, 'app', 'renderer', 'index.html'),
                path.join(process.resourcesPath, 'renderer', 'index.html')
              ]
            : []),
          ...(process.platform === 'darwin'
            ? [
                path.resolve(
                  appPath,
                  '..',
                  '..',
                  '..',
                  'Resources',
                  'app',
                  'renderer',
                  'index.html'
                ),
                path.resolve(__dirname, '..', '..', 'renderer', 'index.html')
              ]
            : [])
        ]

        mainLog.info('Checking for index.html', {
          meta: {
            __dirname: String(__dirname),
            appPath,
            resourcesPath: process.resourcesPath || 'N/A',
            possiblePaths: possiblePaths.join(', ')
          }
        })

        if (options.show && !touchWindow.window.isDestroyed()) {
          touchWindow.window.show()
        }

        let loaded = false
        let lastTriedPath = possiblePaths[0] ?? ''
        let lastError: unknown

        for (const testPath of possiblePaths) {
          const exists = fse.existsSync(testPath)
          mainLog.debug(`Checking path: ${testPath}`, {
            meta: { exists }
          })

          if (!exists) continue

          lastTriedPath = testPath
          mainLog.info('Loading renderer from file', {
            meta: { url: testPath }
          })

          try {
            await touchWindow.loadFile(testPath, {
              devtools: shouldOpenDevtools
            })
            loaded = true
            mainLog.info(`Found index.html at: ${testPath}`)
            break
          } catch (error) {
            lastError = error
            const errorMsg = error instanceof Error ? error.message : String(error)
            mainLog.error('Failed to load renderer file', {
              meta: { url: testPath, error: errorMsg }
            })

            if (overridePath && testPath === overridePath) {
              const state = this.readRendererOverrideState()
              if (state?.enabled) {
                this.disableRendererOverride(state, 'override load failed')
              }
            }
          }
        }

        if (!loaded) {
          mainLog.error('[TouchApp] index.html not found!')
          mainLog.error('[TouchApp] __dirname:', { meta: { __dirname: String(__dirname) } })
          mainLog.error('[TouchApp] app.getAppPath():', { meta: { appPath } })
          mainLog.error('[TouchApp] process.resourcesPath:', {
            meta: { resourcesPath: process.resourcesPath || 'N/A' }
          })
          mainLog.error('[TouchApp] Tried paths:')
          possiblePaths.forEach((p, i) => {
            mainLog.error(`[TouchApp]   ${i + 1}. ${p} (exists: ${fse.existsSync(p)})`)
          })

          const errorMsg = `index.html not found. Tried paths:\n${possiblePaths.join('\n')}`
          mainLog.error('Renderer file not found', {
            meta: {
              triedPaths: possiblePaths.join(', '),
              appPath: app.getAppPath(),
              __dirname: String(__dirname),
              resourcesPath: process.resourcesPath || 'N/A',
              lastError: lastError instanceof Error ? lastError.message : undefined
            }
          })

          await this.showFileNotFoundDialog(lastTriedPath, possiblePaths)
          throw new Error(errorMsg)
        }
      } else {
        const url = process.env.ELECTRON_RENDERER_URL as string
        if (!url) {
          throw new Error('ELECTRON_RENDERER_URL is not set')
        }

        if (options.show && !touchWindow.window.isDestroyed()) {
          touchWindow.window.show()
        }
        mainLog.info('Loading renderer from dev server', {
          meta: { url }
        })

        await touchWindow.loadURL(url, { devtools: shouldOpenDevtools })
      }

      this.mainWindowLoaded = true
      renderTimer.end('Renderer ready', {
        meta: { mode: app.isPackaged ? 'file' : 'dev-server' }
      })
    })()

    this.mainWindowLoadingPromise = loadTask
    try {
      await loadTask
    } finally {
      if (this.mainWindowLoadingPromise === loadTask) {
        this.mainWindowLoadingPromise = null
      }
    }
  }

  async __init__(): Promise<void> {
    touchEventBus.emit(TalexEvents.APP_START, new AppStartEvent())
    checkDirWithCreate(this.rootPath, true)

    if (this._startSilent) {
      mainLog.info('Starting in silent mode (MainWindow deferred until first user demand)')
      return
    }

    await this.loadMainWindowContent({ show: true })
  }

  /**
   * 完全退出应用
   */
  public quit(intent: QuitIntentKind = 'user-normal', reason = 'touch-app-quit'): void {
    this.clearMainWindowHibernateTimer()
    setQuitIntent(intent, reason)
    this.isQuitting = true
    this.app.quit()
  }
}
