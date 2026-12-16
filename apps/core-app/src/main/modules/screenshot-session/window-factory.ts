import type {
  NativeScreenshotCaptureResult,
  NativeScreenshotDisplay
} from '@talex-touch/utils/transport/events/types'
import type {
  ScreenshotSessionWindowFactory,
  ScreenshotSessionWindowHandle
} from './session-manager'
import { ScreenshotOverlayWindowOption } from '../../config/default'

interface ScreenshotBrowserWindowLike {
  webContents: { id: number; loadURL?(url: string): Promise<void> }
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void
  setVisibleOnAllWorkspaces(flag: boolean, options?: { visibleOnFullScreen?: boolean }): void
  setFullScreenable(flag: boolean): void
  setSkipTaskbar(flag: boolean): void
  setVibrancy?(type: null): void
  setBounds?(bounds: { x: number; y: number; width: number; height: number }): void
  hide?(): void
  show(): void
  focus(): void
  destroy(): void
  isDestroyed(): boolean
  on(event: 'closed', listener: () => void): void
  removeListener(event: 'closed', listener: () => void): void
}

export interface ScreenshotTouchWindowLike {
  window: ScreenshotBrowserWindowLike
}

export interface ElectronScreenshotWindowFactoryOptions {
  createWindow: (options: Electron.BrowserWindowConstructorOptions) => ScreenshotTouchWindowLike
  loadRenderer: (window: ScreenshotTouchWindowLike) => Promise<void>
  maxWarmPoolSize?: number
}

const DEFAULT_MAX_WARM_POOL_SIZE = 2

export class ElectronScreenshotWindowFactory implements ScreenshotSessionWindowFactory {
  private readonly createWindow: NonNullable<ElectronScreenshotWindowFactoryOptions['createWindow']>
  private readonly loadRenderer: NonNullable<ElectronScreenshotWindowFactoryOptions['loadRenderer']>
  private readonly maxWarmPoolSize: number
  private readonly warmPool: ScreenshotTouchWindowLike[] = []
  private disposed = false

  constructor(options: ElectronScreenshotWindowFactoryOptions) {
    this.createWindow = options.createWindow
    this.loadRenderer = options.loadRenderer
    this.maxWarmPoolSize = Math.max(0, options.maxWarmPoolSize ?? DEFAULT_MAX_WARM_POOL_SIZE)
  }

  /**
   * Prewarms a lightweight hidden overlay window so hotkey capture skips cold BrowserWindow
   * creation (~100-180 ms). Safe to call opportunistically; failures are silently ignored.
   */
  prewarm(
    bounds: { x: number; y: number; width: number; height: number } = {
      x: 0,
      y: 0,
      width: 1280,
      height: 720
    }
  ): void {
    if (this.disposed || this.maxWarmPoolSize === 0) return
    this.pruneDestroyedWarmWindows()
    if (this.warmPool.length >= this.maxWarmPoolSize) return
    try {
      const touchWindow = this.createWindow({
        ...ScreenshotOverlayWindowOption,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        show: false
      })
      const browserWindow = touchWindow.window
      if (
        typeof browserWindow.hide !== 'function' ||
        typeof browserWindow.setBounds !== 'function'
      ) {
        browserWindow.destroy()
        return
      }
      this.configureOverlayWindow(browserWindow)
      browserWindow.hide()
      this.warmPool.push(touchWindow)
    } catch {
      // Prewarm is strictly best-effort.
    }
  }

  dispose(): void {
    this.disposed = true
    for (const touchWindow of this.warmPool.splice(0)) {
      if (!touchWindow.window.isDestroyed()) {
        touchWindow.window.destroy()
      }
    }
  }

  createOverlay(input: {
    sessionId: string
    display: NativeScreenshotDisplay
    frozenResource: NativeScreenshotCaptureResult
  }): ScreenshotSessionWindowHandle {
    const { display } = input
    const warmWindow = this.acquireWarmWindow(display)
    const touchWindow =
      warmWindow ??
      this.createWindow({
        ...ScreenshotOverlayWindowOption,
        x: display.x,
        y: display.y,
        width: display.width,
        height: display.height
      })
    const browserWindow = touchWindow.window
    this.configureOverlayWindow(browserWindow)

    return this.createHandle(touchWindow, display.id)
  }

  private configureOverlayWindow(browserWindow: ScreenshotBrowserWindowLike): void {
    browserWindow.setAlwaysOnTop(true, 'screen-saver')
    browserWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    browserWindow.setFullScreenable(false)
    browserWindow.setSkipTaskbar(true)
    browserWindow.setVibrancy?.(null)
  }

  private pruneDestroyedWarmWindows(): void {
    for (let index = this.warmPool.length - 1; index >= 0; index -= 1) {
      if (this.warmPool[index]!.window.isDestroyed()) {
        this.warmPool.splice(index, 1)
      }
    }
  }

  private acquireWarmWindow(display: NativeScreenshotDisplay): ScreenshotTouchWindowLike | null {
    this.pruneDestroyedWarmWindows()
    const warmWindow = this.warmPool.pop()
    if (!warmWindow) return null
    warmWindow.window.setBounds?.({
      x: display.x,
      y: display.y,
      width: display.width,
      height: display.height
    })
    return warmWindow
  }

  private createHandle(
    touchWindow: ScreenshotTouchWindowLike,
    displayId: string | null
  ): ScreenshotSessionWindowHandle {
    const browserWindow = touchWindow.window
    const canRecycle =
      !this.disposed &&
      this.maxWarmPoolSize > 0 &&
      typeof browserWindow.hide === 'function' &&
      typeof browserWindow.setBounds === 'function'
    let released = false

    return {
      webContentsId: browserWindow.webContents.id,
      displayId,
      load: async () => await this.loadRenderer(touchWindow),
      show: () => {
        if (released) return
        browserWindow.setAlwaysOnTop(true, 'screen-saver')
        browserWindow.show()
      },
      focus: () => {
        if (released) return
        browserWindow.setAlwaysOnTop(true, 'screen-saver')
        browserWindow.focus()
      },
      destroy: () => {
        if (released) return
        released = true
        if (browserWindow.isDestroyed()) return
        this.pruneDestroyedWarmWindows()
        if (canRecycle && !this.disposed && this.warmPool.length < this.maxWarmPoolSize) {
          browserWindow.hide!()
          // Blank the recycled window so old frozen frame buffers are released immediately
          // and the next loadRenderer() performs a guaranteed fresh route mount.
          void browserWindow.webContents.loadURL?.('about:blank')?.catch?.(() => undefined)
          this.warmPool.push(touchWindow)
          return
        }
        browserWindow.destroy()
      },
      isDestroyed: () => released || browserWindow.isDestroyed(),
      onClosed: (listener) => {
        browserWindow.on('closed', listener)
        return () => browserWindow.removeListener('closed', listener)
      }
    }
  }
}
