import type { CoreBoxSize } from './bounds'
import { createLogger } from '../../../utils/logger'
import { calculateCoreBoxBounds } from './bounds'

const boundsLog = createLogger('CoreBox').child('Window')

export interface WindowBoundsControllerOptions {
  defaultWidth: number
  minHeight: number
  animationRetargetTolerance: number
  syncOverlayBounds: () => void
  syncPluginViewBounds?: (browserWindow: Electron.BrowserWindow, bounds: Electron.Rectangle) => void
}

/**
 * Demand-driven bounds controller for CoreBox.
 *
 * Uses a self-contained `setTimeout(..., 16)` easeOutCubic interpolator only while a resize
 * animation is actively in flight (0 Hz / zero timers when idle), avoiding both a persistent
 * 60Hz `PollingService` tick and macOS AppKit's blocking modal `setBounds(bounds, true)` loop.
 */
export class WindowBoundsController {
  private lastSetBounds: { height: number; y: number } | null = null
  private customTopPercent: number | null = null
  private animationTimer: ReturnType<typeof setTimeout> | null = null
  private targetBounds: Electron.Rectangle | null = null
  private targetMinHeight: number | undefined = undefined
  private restoreAnimationResizable: (() => void) | null = null

  private static readonly FRAME_INTERVAL_MS = 16
  private static readonly MIN_DURATION_MS = 120
  private static readonly MAX_DURATION_MS = 200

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

  /** The height the window is settling at (the in-flight animation target, or current height). */
  public getTargetHeight(browserWindow: Electron.BrowserWindow): number {
    return this.targetBounds?.height ?? this.getCurrentHeight(browserWindow)
  }

  /** Whether a demand-driven bounds animation is currently in flight. */
  public isAnimating(): boolean {
    return this.animationTimer !== null
  }

  public setBounds(browserWindow: Electron.BrowserWindow, bounds: Electron.Rectangle): void {
    browserWindow.setBounds(bounds, false)
    this.lastSetBounds = { height: bounds.height, y: bounds.y }
    this.options.syncPluginViewBounds?.(browserWindow, bounds)
    this.options.syncOverlayBounds()
  }

  public updatePosition(browserWindow: Electron.BrowserWindow, curScreen: Electron.Display): void {
    const [rawWindowWidth, rawWindowHeight] = browserWindow.getSize()
    const targetWidth = this.targetBounds?.width ?? rawWindowWidth
    const targetHeight = this.targetBounds?.height ?? this.lastSetBounds?.height ?? rawWindowHeight
    const bounds = this.calculateBounds(curScreen, {
      width: targetWidth,
      height: targetHeight
    })
    if (!bounds) return

    if (this.isAnimating()) {
      if (browserWindow.isVisible()) {
        // Keep any in-flight resize animation alive (coalescing on the same display, or smoothly
        // retargeting if the display or vertical offset changed) instead of snapping back to the
        // pre-animation window height.
        this.animate(browserWindow, bounds, { minHeight: this.targetMinHeight })
        return
      }

      const finalMinHeight = this.targetMinHeight
      this.stopAnimation()
      const restoreResizable = this.prepareTemporaryResize(browserWindow)
      try {
        if (typeof finalMinHeight === 'number') {
          browserWindow.setMinimumSize(this.options.defaultWidth, this.options.minHeight)
        }
        this.setBounds(browserWindow, bounds)
        if (typeof finalMinHeight === 'number') {
          browserWindow.setMinimumSize(this.options.defaultWidth, finalMinHeight)
        }
      } catch (error) {
        boundsLog.error('Failed to set window position', { error })
      } finally {
        restoreResizable()
      }
      return
    }

    const sizeChanged = bounds.width !== rawWindowWidth || bounds.height !== rawWindowHeight
    const restoreResizable = sizeChanged ? this.prepareTemporaryResize(browserWindow) : null
    try {
      this.setBounds(browserWindow, bounds)
    } catch (error) {
      boundsLog.error('Failed to set window position', { error })
    } finally {
      restoreResizable?.()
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
    if (this.animationTimer !== null) {
      clearTimeout(this.animationTimer)
      this.animationTimer = null
    }
    this.targetBounds = null
    this.targetMinHeight = undefined
    if (this.restoreAnimationResizable) {
      const restore = this.restoreAnimationResizable
      this.restoreAnimationResizable = null
      restore()
    }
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
   * Smoothly animates the window to `target` using an easeOutCubic curve driven by a
   * self-contained demand-only timer (zero timers when idle). Retargets seamlessly if a new
   * target arrives mid-flight.
   */
  public animate(
    browserWindow: Electron.BrowserWindow,
    target: Electron.Rectangle,
    options?: { minHeight?: number }
  ): void {
    if (browserWindow.isDestroyed()) return

    const tolerance = Math.max(1, this.options.animationRetargetTolerance)
    const isClose = (a: number, b: number, tol = tolerance): boolean => Math.abs(a - b) < tol

    if (
      this.animationTimer !== null &&
      this.targetBounds &&
      isClose(this.targetBounds.x, target.x) &&
      isClose(this.targetBounds.y, target.y) &&
      isClose(this.targetBounds.width, target.width) &&
      isClose(this.targetBounds.height, target.height)
    ) {
      // Coalesce without restarting the curve, while retaining the latest accepted target bounds
      // and minimum height so completion always lands at the newest requested geometry.
      this.targetBounds = { ...target }
      if (typeof options?.minHeight === 'number') {
        this.targetMinHeight = options.minHeight
      }
      return
    }

    const startBounds = this.getCurrentBounds(browserWindow)
    if (
      isClose(startBounds.x, target.x) &&
      isClose(startBounds.y, target.y) &&
      isClose(startBounds.width, target.width) &&
      isClose(startBounds.height, target.height)
    ) {
      this.stopAnimation()
      const restoreResizable = this.prepareTemporaryResize(browserWindow)
      try {
        browserWindow.setMinimumSize(this.options.defaultWidth, this.options.minHeight)
        this.setBounds(browserWindow, target)
        if (typeof options?.minHeight === 'number') {
          browserWindow.setMinimumSize(this.options.defaultWidth, options.minHeight)
        }
      } catch (error) {
        boundsLog.warn('Failed to settle window bounds update', { error })
      } finally {
        restoreResizable()
      }
      return
    }

    // Preserve resizable restore callback across mid-flight retargets so we don't flip resizable
    // off and back on between consecutive frames.
    if (this.animationTimer !== null) {
      clearTimeout(this.animationTimer)
      this.animationTimer = null
    }
    if (!this.restoreAnimationResizable) {
      this.restoreAnimationResizable = this.prepareTemporaryResize(browserWindow)
    }

    try {
      browserWindow.setMinimumSize(this.options.defaultWidth, this.options.minHeight)
    } catch (error) {
      boundsLog.warn('Failed to relax minimum size before animated resize', { error })
    }

    const delta = Math.max(
      Math.abs(target.height - startBounds.height),
      Math.abs(target.y - startBounds.y),
      Math.abs(target.width - startBounds.width)
    )
    const durationMs = Math.min(
      WindowBoundsController.MAX_DURATION_MS,
      Math.max(
        WindowBoundsController.MIN_DURATION_MS,
        Math.round(WindowBoundsController.MIN_DURATION_MS + (delta / 540) * 80)
      )
    )

    const startTime = Date.now()
    this.targetBounds = { ...target }
    this.targetMinHeight = options?.minHeight
    let lastApplied: Electron.Rectangle = { ...startBounds }

    const finish = (): void => {
      const finalTarget = this.targetBounds ?? target
      const finalMinHeight = this.targetMinHeight
      this.animationTimer = null
      this.targetBounds = null
      this.targetMinHeight = undefined
      const restore = this.restoreAnimationResizable
      this.restoreAnimationResizable = null
      try {
        if (!browserWindow.isDestroyed()) {
          this.setBounds(browserWindow, finalTarget)
          if (typeof finalMinHeight === 'number') {
            browserWindow.setMinimumSize(this.options.defaultWidth, finalMinHeight)
          }
        }
      } catch (error) {
        boundsLog.warn('Failed to finalize animated window bounds', { error })
      } finally {
        restore?.()
      }
    }

    const step = (): void => {
      if (browserWindow.isDestroyed()) {
        this.stopAnimation()
        return
      }

      const activeTarget = this.targetBounds ?? target
      const elapsed = Date.now() - startTime
      const progress = Math.min(1, elapsed / durationMs)
      if (progress >= 1) {
        finish()
        return
      }

      const eased = 1 - (1 - progress) ** 3
      const nextBounds: Electron.Rectangle = {
        x: Math.round(startBounds.x + (activeTarget.x - startBounds.x) * eased),
        y: Math.round(startBounds.y + (activeTarget.y - startBounds.y) * eased),
        width: Math.round(startBounds.width + (activeTarget.width - startBounds.width) * eased),
        height: Math.round(startBounds.height + (activeTarget.height - startBounds.height) * eased)
      }

      if (
        nextBounds.x !== lastApplied.x ||
        nextBounds.y !== lastApplied.y ||
        nextBounds.width !== lastApplied.width ||
        nextBounds.height !== lastApplied.height
      ) {
        try {
          this.setBounds(browserWindow, nextBounds)
          lastApplied = nextBounds
        } catch (error) {
          boundsLog.warn('Failed to apply animated window bounds frame', { error })
          this.stopAnimation()
          return
        }
      }

      this.animationTimer = setTimeout(step, WindowBoundsController.FRAME_INTERVAL_MS)
    }

    this.animationTimer = setTimeout(step, WindowBoundsController.FRAME_INTERVAL_MS)
  }
}
