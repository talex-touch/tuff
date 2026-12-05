import type { BrowserWindowConstructorOptions, OpenDevToolsOptions } from 'electron'
import type { IBaseModule, IBaseModuleManager } from './modules'

export namespace TalexTouch {
  export interface TouchApp {
    app: Electron.App
    window: ITouchWindow
    version: AppVersion
    moduleManager: IBaseModuleManager
    config: IConfiguration
    rootPath: string

    /**
     * Resolves once the main window finished its initial renderer boot, and rejects when
     * initialization failed.
     */
    waitUntilInitialized: () => Promise<void>

    /**
     * Resolves once the main-process foreground module chain has finished registering its startup
     * IPC handlers (or settled on bootstrap failure).
     *
     * Channel dispatch awaits both `waitUntilInitialized` and this barrier when present so an early
     * renderer request arriving after a fast `loadFile()` is deferred until foreground handlers exist.
     */
    waitUntilForegroundModulesLoaded?: () => Promise<void>
  }

  export enum AppVersion {
    // ALPHA = "alpha",
    // BETA = "beta",
    DEV = 'dev',
    RELEASE = 'release',
  }

  export interface ITouchWindow {
    window: Electron.BrowserWindow

    /**
     * Try to close the window. This has the same effect as a user manually clicking
     * the close button of the window. The web page may cancel the close though. See
     * the close event.
     */
    close: () => void

    /**
     * Minimizes the window. On some platforms the minimized window will be shown in
     * the Dock.
     */
    minimize: () => void

    /**
     * Maximizes the window.
     */
    maximize: () => void

    /**
     * Restores the window from its maximized state.
     */
    unmaximize: () => void

    /**
     * Whether the window is currently maximized.
     */
    isMaximized: () => boolean

    /**
     * Toggles the maximized state, resolving to the state after the toggle.
     */
    toggleMaximize: () => boolean

    /**
     * Subscribes to maximized-state changes, including OS-driven ones the renderer never
     * requested (title-bar double click, keyboard shortcut, edge snapping).
     *
     * @returns A disposer that detaches the listeners.
     */
    onMaximizedChanged: (listener: (maximized: boolean) => void) => () => void

    /**
     * Opens the devtools.
     *
     * When `contents` is a `<webview>` tag, the `mode` would be `detach` by default,
     * explicitly passing an empty `mode` can force using last used dock state.
     *
     * On Windows, if Windows Control Overlay is enabled, Devtools will be opened with
     * `mode: 'detach'`.
     */
    openDevTools: (options?: OpenDevToolsOptions) => void

    loadURL: (
      url: string,
      options?: LoadURLOptions | undefined,
    ) => Promise<Electron.WebContents>
    loadFile: (
      filePath: string,
      options?: LoadFileOptions | undefined,
    ) => Promise<Electron.WebContents>
  }

  export type TouchWindowConstructorOptions
    = BrowserWindowConstructorOptions & {
      autoShow?: boolean
      /** Skip the app-wide macOS vibrancy layer for transparent canvas windows. */
      disableVibrancy?: boolean
    }

  export type LoadFileOptions = Electron.LoadFileOptions & {
    devtools?: boolean | 'detach' | 'left' | 'right' | 'bottom' | 'undocked'
  }
  export type LoadURLOptions = Electron.LoadURLOptions & {
    devtools?: boolean | 'detach' | 'left' | 'right' | 'bottom' | 'undocked'
  }

  export interface IModuleManager<E> extends IBaseModuleManager<E> {

  }

  export interface IModule<E> extends IBaseModule<E> {}

  export interface IConfiguration {
    configPath: string
    data: TouchAppConfig
    triggerSave: () => void
  }

  export interface TouchAppConfig {
    frame: {
      width: number
      height: number
      left?: number
      top?: number
    }
  }
}
