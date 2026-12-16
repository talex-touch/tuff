/**
 * DivisionBox Window Owner & Lightweight Thin-Shell Pool
 *
 * - Zero hidden renderers are prewarmed at boot (`poolSize === 0` after `initialize()`).
 * - Standard webcontent DivisionBox sessions use `'thin-header'` mode: a <4 KB zero-framework
 *   HTML header shell instead of booting a second full CoreBox Vue SPA (~60-90 MB saved per window),
 *   with a single recycled thin-shell slot that auto-reaps after idle timeout.
 * - Detached declarative plugins (`tuff://detached`) and sessions needing CoreBox search input use
 *   `'corebox-shell'` mode (preferring the lean `corebox.html` multi-entry bundle when built) for
 *   single-process declarative rendering with zero child `WebContentsView`.
 */

import type { DivisionBoxConfig } from '@talex-touch/utils'
import type { BrowserWindow } from 'electron'
import { DivisionBoxWindowOption } from '../../config/default'
import {
  markTouchWindowRenderFailureDegraded,
  TouchWindow,
  unmarkTouchWindowRenderFailureDegraded
} from '../../core/touch-window'
import { devProcessManager } from '../../utils/dev-process-manager'
import { createLogger } from '../../utils/logger'
import { getCoreBoxRendererPath, getCoreBoxRendererUrl, isDevMode } from '../../utils/renderer-url'
import {
  buildThinDivisionBoxShellUrl,
  buildThinShellOptionsFromConfig,
  resolveLeanCoreBoxRendererPath,
  type DivisionBoxShellMode
} from './thin-shell'

const divisionBoxWindowPoolLog = createLogger('DivisionBoxPool')

/** Maximum number of active DivisionBox instances */
const MAX_DIVISION_BOX_INSTANCES = 5
/** Keep at most 1 recycled thin-header shell window warm after first use (0 at boot) */
const MAX_IDLE_THIN_SHELL_POOL = 1
/** Automatically reap idle pooled thin-header window after 60s of non-use */
const IDLE_THIN_SHELL_REAP_MS = 60_000

export interface DivisionBoxWindowAcquireOptions {
  readonly mode?: DivisionBoxShellMode
  readonly sessionId?: string
  readonly config?: DivisionBoxConfig
  readonly isDark?: boolean
  readonly headerHeight?: number
}

export interface DivisionBoxWindowReleaseOptions {
  /** Recycle a healthy, non-destroyed thin-header window into the 1-slot idle pool. */
  readonly reusableThinShell?: boolean
}

/**
 * Tracks active on-demand DivisionBox windows, lightweight thin-header shells, and teardown.
 */
export class DivisionBoxWindowPool {
  private static instance: DivisionBoxWindowPool | null = null
  private readonly activeWindows = new Set<BrowserWindow>()
  private readonly windowToTouchWindow = new WeakMap<BrowserWindow, TouchWindow>()
  private readonly idleThinWindows: TouchWindow[] = []
  private idleReapTimer: NodeJS.Timeout | null = null
  private pendingCount = 0
  private destroyed = false

  private constructor() {}

  static getInstance(): DivisionBoxWindowPool {
    if (!DivisionBoxWindowPool.instance) {
      DivisionBoxWindowPool.instance = new DivisionBoxWindowPool()
    }
    return DivisionBoxWindowPool.instance
  }

  async initialize(): Promise<void> {
    this.destroyed = false
    divisionBoxWindowPoolLog.info('DivisionBox window pool initialized (zero boot prewarm)')
  }

  private clearIdleReapTimer(): void {
    if (this.idleReapTimer) {
      clearTimeout(this.idleReapTimer)
      this.idleReapTimer = null
    }
  }

  private scheduleIdleReap(): void {
    this.clearIdleReapTimer()
    if (this.idleThinWindows.length === 0 || this.destroyed) {
      return
    }
    this.idleReapTimer = setTimeout(() => {
      this.idleReapTimer = null
      this.reapIdleThinWindows()
    }, IDLE_THIN_SHELL_REAP_MS)
    this.idleReapTimer.unref?.()
  }

  private reapIdleThinWindows(): void {
    this.clearIdleReapTimer()
    for (const pooled of this.idleThinWindows.splice(0)) {
      if (!pooled.window.isDestroyed()) {
        pooled.window.destroy()
      }
    }
  }

  private takeReusableThinWindow(): TouchWindow | null {
    while (this.idleThinWindows.length > 0) {
      const candidate = this.idleThinWindows.pop()!
      if (!candidate.window.isDestroyed()) {
        if (this.idleThinWindows.length === 0) {
          this.clearIdleReapTimer()
        }
        return candidate
      }
    }
    this.clearIdleReapTimer()
    return null
  }

  private async loadWindowShell(
    touchWindow: TouchWindow,
    options: DivisionBoxWindowAcquireOptions
  ): Promise<void> {
    const mode: DivisionBoxShellMode = options.mode ?? 'corebox-shell'
    if (mode === 'thin-header') {
      const shellUrl = buildThinDivisionBoxShellUrl(buildThinShellOptionsFromConfig(options))
      await touchWindow.loadURL(shellUrl)
      return
    }

    if (isDevMode()) {
      await touchWindow.loadURL(getCoreBoxRendererUrl())
    } else {
      await touchWindow.loadFile(resolveLeanCoreBoxRendererPath(getCoreBoxRendererPath()))
    }
  }

  private async createOnDemandWindow(
    options: DivisionBoxWindowAcquireOptions
  ): Promise<TouchWindow> {
    if (this.destroyed || devProcessManager.isShuttingDownProcess()) {
      throw new Error('DivisionBox window owner is shutting down')
    }

    const mode: DivisionBoxShellMode = options.mode ?? 'corebox-shell'
    if (mode === 'thin-header') {
      const reused = this.takeReusableThinWindow()
      if (reused) {
        try {
          await this.loadWindowShell(reused, options)
          return reused
        } catch {
          if (!reused.window.isDestroyed()) reused.window.destroy()
        }
      }
    }

    const touchWindow = new TouchWindow({
      ...DivisionBoxWindowOption,
      show: false,
      title: options.config?.title ? `${options.config.title} - Tuff Division` : 'Tuff Division'
    })
    markTouchWindowRenderFailureDegraded(touchWindow.window)

    try {
      await this.loadWindowShell(touchWindow, options)
      unmarkTouchWindowRenderFailureDegraded(touchWindow.window)
    } catch (error) {
      if (!touchWindow.window.isDestroyed()) touchWindow.window.destroy()
      throw error
    }

    this.windowToTouchWindow.set(touchWindow.window, touchWindow)
    touchWindow.window.on('closed', () => {
      this.activeWindows.delete(touchWindow.window)
      const idleIndex = this.idleThinWindows.indexOf(touchWindow)
      if (idleIndex !== -1) {
        this.idleThinWindows.splice(idleIndex, 1)
        if (this.idleThinWindows.length === 0) {
          this.clearIdleReapTimer()
        }
      }
    })
    return touchWindow
  }

  async acquire(options: DivisionBoxWindowAcquireOptions = {}): Promise<TouchWindow> {
    if (this.activeWindows.size + this.pendingCount >= MAX_DIVISION_BOX_INSTANCES) {
      throw new Error(`Maximum DivisionBox instances (${MAX_DIVISION_BOX_INSTANCES}) reached`)
    }

    this.pendingCount += 1
    try {
      const touchWindow = await this.createOnDemandWindow(options)
      if (this.destroyed || devProcessManager.isShuttingDownProcess()) {
        if (!touchWindow.window.isDestroyed()) touchWindow.window.destroy()
        throw new Error('DivisionBox window owner is shutting down')
      }
      this.activeWindows.add(touchWindow.window)
      divisionBoxWindowPoolLog.debug(
        `Acquired ${options.mode ?? 'corebox-shell'} window (${this.activeWindows.size}/${MAX_DIVISION_BOX_INSTANCES} active, ${this.idleThinWindows.length} pooled)`
      )
      return touchWindow
    } finally {
      this.pendingCount = Math.max(0, this.pendingCount - 1)
    }
  }

  release(window: BrowserWindow, options: DivisionBoxWindowReleaseOptions = {}): void {
    this.activeWindows.delete(window)
    if (window.isDestroyed()) {
      return
    }

    const touchWindow = this.windowToTouchWindow.get(window)
    if (
      options.reusableThinShell &&
      touchWindow &&
      !this.destroyed &&
      !devProcessManager.isShuttingDownProcess() &&
      this.idleThinWindows.length < MAX_IDLE_THIN_SHELL_POOL
    ) {
      try {
        window.hide()
        window.setAlwaysOnTop(false)
        window.setOpacity(1)
        this.idleThinWindows.push(touchWindow)
        this.scheduleIdleReap()
        return
      } catch {
        // Fall through to destroy if resetting the pooled window fails.
      }
    }

    window.destroy()
  }

  getTotalWindowCount(): number {
    return this.activeWindows.size + this.pendingCount + this.idleThinWindows.length
  }

  getActiveCount(): number {
    return this.activeWindows.size
  }

  getStats(): {
    poolSize: number
    activeCount: number
    maxInstances: number
    canCreate: boolean
  } {
    return {
      poolSize: this.idleThinWindows.length,
      activeCount: this.activeWindows.size,
      maxInstances: MAX_DIVISION_BOX_INSTANCES,
      canCreate: this.activeWindows.size + this.pendingCount < MAX_DIVISION_BOX_INSTANCES
    }
  }

  destroy(): void {
    this.destroyed = true
    this.reapIdleThinWindows()
    for (const window of this.activeWindows) {
      if (!window.isDestroyed()) window.destroy()
    }
    this.activeWindows.clear()
    divisionBoxWindowPoolLog.info('DivisionBox window owner destroyed')
  }
}

export const windowPool = DivisionBoxWindowPool.getInstance()
