import type { CoreBoxSize } from './bounds'
import { createLogger } from '../../../utils/logger'
import { calculateCoreBoxBounds } from './bounds'

const boundsLog = createLogger('CoreBox').child('Window')

export interface WindowBoundsControllerOptions {
  defaultWidth: number
  minHeight: number
  animationRetargetTolerance: number
  syncOverlayBounds: () => void
}

/**
 * Single-step discrete bounds controller for CoreBox.
 *
 * Replaces the former 60Hz `PollingService` `BrowserWindow.setBounds` loop (which caused
 * synchronous WindowServer IPC thrashing on macOS/Windows during every resize) with an
 * atomic single-step discrete bounds update while preserving height-ownership contracts.
 */
export class WindowBoundsController {
  private lastSetBounds: { height: number; y: number } | null = null
  private customTopPercent: number | null = null

  constructor(private readonly options: WindowBoundsControllerOptions) {}

  public calculateBounds(
    curScreen: Electron.Display,
    size: CoreBoxSize
  ): Electron.Rectangle | null {
    if (!curScreen?.bounds) {
      boundsLog.error('Invalid screen object', { meta: { screenId: curScreen?.id } })
      return null
    }

    const rect = curScreen.workArea ?? curScreen.bounds
    if (
      typeof rect.x !== 'number' ||
      typeof rect.y !== 'number' ||
      typeof rect.width !== 'number' ||
      typeof rect.height !== 'number'
    ) {
      boundsLog.error('Invalid screen rect received', {
        meta: {
          width: rect.width,
          height: rect.height,
          x: rect.x,
          y: rect.y
        }
      })
      return null
    }

    return calculateCoreBoxBounds(
      rect,
      size,
      this.customTopPercent,
      this.options.defaultWidth,
      this.options.minHeight
    )
  }

  public getCurrentBounds(browserWindow: Electron.BrowserWindow): Electron.Rectangle {
    const rawBounds = browserWindow.getBounds()
    return {
      ...rawBounds,
      height: this.lastSetBounds?.height ?? rawBounds.height,
      y: this.lastSetBounds?.y ?? rawBounds.y
    }
  }

  public getCurrentHeight(browserWindow: Electron.BrowserWindow): number {
    return this.lastSetBounds?.height ?? browserWindow.getBounds().height
  }

  /** The height the window is settling at (lands immediately in discrete single-step mode). */
  public getTargetHeight(browserWindow: Electron.BrowserWindow): number {
    return this.getCurrentHeight(browserWindow)
  }

  /** Discrete single-step bounds updates land synchronously, never leaving a resize in flight. */
  public isAnimating(): boolean {
    return false
  }

  public setBounds(browserWindow: Electron.BrowserWindow, bounds: Electron.Rectangle): void {
    browserWindow.setBounds(bounds, false)
    this.lastSetBounds = { height: bounds.height, y: bounds.y }
    this.options.syncOverlayBounds()
  }

  public updatePosition(browserWindow: Electron.BrowserWindow, curScreen: Electron.Display): void {
    const [rawWindowWidth, rawWindowHeight] = browserWindow.getSize()
    const bounds = this.calculateBounds(curScreen, {
      width: rawWindowWidth,
      height: rawWindowHeight
    })
    if (!bounds) return

    try {
      this.stopAnimation()
      this.setBounds(browserWindow, bounds)
    } catch (error) {
      boundsLog.error('Failed to set window position', { error })
    }
  }

  public setPositionOffset(topPercent: number): number {
    const safePercent = Math.max(0.1, Math.min(0.9, topPercent))
    this.customTopPercent = safePercent
    return safePercent
  }

  public resetPositionOffset(): void {
    this.customTopPercent = null
  }

  public stopAnimation(): void {
    // No-op in single-step discrete mode (no active 60Hz PollingService task).
  }

  public prepareTemporaryResize(browserWindow: Electron.BrowserWindow): () => void {
    if (browserWindow.isDestroyed()) return () => {}
    const wasResizable = browserWindow.isResizable()
    if (!wasResizable) {
      try {
        browserWindow.setResizable(true)
      } catch (error) {
        boundsLog.warn('Failed to enable resizable state for bounds update', { error })
      }
    }
    return () => {
      if (browserWindow.isDestroyed()) return
      if (!wasResizable) {
        try {
          browserWindow.setResizable(false)
        } catch (error) {
          boundsLog.warn('Failed to restore resizable state after bounds update', { error })
        }
      }
    }
  }

  /**
   * Applies target bounds in a single discrete step (no 60Hz PollingService setBounds ticks).
   */
  public animate(
    browserWindow: Electron.BrowserWindow,
    target: Electron.Rectangle,
    options?: { minHeight?: number }
  ): void {
    if (browserWindow.isDestroyed()) return

    const isClose = (a: number, b: number, tolerance = 3): boolean => Math.abs(a - b) < tolerance
    const currentBounds = this.getCurrentBounds(browserWindow)
    if (
      isClose(currentBounds.x, target.x) &&
      isClose(currentBounds.y, target.y) &&
      isClose(currentBounds.width, target.width) &&
      isClose(currentBounds.height, target.height)
    ) {
      return
    }

    const restoreResizable = this.prepareTemporaryResize(browserWindow)
    try {
      browserWindow.setMinimumSize(this.options.defaultWidth, this.options.minHeight)
      this.setBounds(browserWindow, target)
      if (typeof options?.minHeight === 'number') {
        browserWindow.setMinimumSize(this.options.defaultWidth, options.minHeight)
      }
    } catch (error) {
      boundsLog.warn('Failed to apply discrete window bounds update', { error })
    } finally {
      restoreResizable()
    }
  }
}
