import type { TuffHostTicker, TuffMenuBarSpec } from '@talex-touch/utils/core-box'
import type { PluginMenuBarStatusEntry } from '../../../shared/plugin-declarative-ui'
import { sanitizeMenuBarSpec } from '@talex-touch/utils/core-box'
import * as electron from 'electron'
import { createLogger } from '../../utils/logger'

const menuBarLog = createLogger('PluginMenuBarBridge')

export interface PluginMenuBarTrayHandle {
  setTitle(title: string): void
  setToolTip(tooltip: string): void
  destroy(): void
}

export interface PluginMenuBarBridgeOptions {
  /** Override clock for deterministic unit tests. */
  now?: () => number
  /** Override platform check (defaults to `process.platform`). */
  platform?: NodeJS.Platform
  /** Optional custom tray factory for tests or host integration. */
  createTray?: () => PluginMenuBarTrayHandle | null
  /** Optional observer invoked whenever the active rendered MenuBar entry changes. */
  onChange?: (
    entry: PluginMenuBarStatusEntry | null,
    all: readonly PluginMenuBarStatusEntry[]
  ) => void
}

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0')
}

export function formatHostTickerText(ticker: TuffHostTicker, nowMs: number): string {
  const formatDuration = (totalSeconds: number): string => {
    const safeSec = Math.max(0, Math.floor(totalSeconds))
    if (ticker.format === 'seconds') {
      return `${safeSec}s`
    }
    const hours = Math.floor(safeSec / 3600)
    const minutes = Math.floor((safeSec % 3600) / 60)
    const seconds = safeSec % 60
    if (ticker.format === 'hh:mm:ss' || hours > 0) {
      return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`
    }
    return `${pad2(minutes)}:${pad2(seconds)}`
  }

  let body: string
  if (ticker.kind === 'countdown') {
    const remainingMs = Math.max(0, (ticker.targetEpochMs ?? 0) - nowMs)
    if (remainingMs === 0 && ticker.completedLabel) {
      return ticker.completedLabel
    }
    body = formatDuration(Math.ceil(remainingMs / 1000))
  } else if (ticker.kind === 'elapsed') {
    const elapsedMs = Math.max(0, nowMs - (ticker.startedAtMs ?? nowMs))
    body = formatDuration(Math.floor(elapsedMs / 1000))
  } else {
    const periodSec = Math.max(1, Math.floor(ticker.periodSec ?? 30))
    const elapsedInPeriod = Math.floor(nowMs / 1000) % periodSec
    const remainingSec = periodSec - elapsedInPeriod
    body = ticker.format ? formatDuration(remainingSec) : `${remainingSec}s`
  }

  return ticker.label ? `${ticker.label} ${body}` : body
}

export function renderMenuBarTitle(spec: TuffMenuBarSpec, nowMs: number): string {
  const parts: string[] = []
  if (spec.title) {
    parts.push(spec.title)
  }
  if (spec.ticker) {
    parts.push(formatHostTickerText(spec.ticker, nowMs))
  }
  return parts.join(' ').trim()
}

function createDefaultTray(platform: NodeJS.Platform): PluginMenuBarTrayHandle | null {
  if (platform !== 'darwin') {
    return null
  }
  try {
    if (!electron.app?.isReady?.() || !electron.nativeImage || !electron.Tray) {
      return null
    }
    const emptyIcon = electron.nativeImage.createEmpty()
    const tray = new electron.Tray(emptyIcon)
    return {
      setTitle: (title: string) => {
        if (!tray.isDestroyed()) {
          tray.setTitle(title)
        }
      },
      setToolTip: (tooltip: string) => {
        if (!tray.isDestroyed()) {
          tray.setToolTip(tooltip)
        }
      },
      destroy: () => {
        if (!tray.isDestroyed()) {
          tray.destroy()
        }
      }
    }
  } catch (error) {
    menuBarLog.warn('Failed to create lightweight plugin MenuBar tray handle', {
      error: error instanceof Error ? error.message : String(error)
    })
    return null
  }
}

/**
 * Lightweight host MenuBar/Tray status bridge for declarative `TuffMenuBarSpec` updates.
 *
 * Keeps at most one status entry per plugin, ticks active `TuffHostTicker` timers inside the
 * main process on a single shared 1s interval (zero plugin IPC spam), and cleans up native
 * status handles automatically when cleared or disposed.
 */
export class PluginMenuBarBridge {
  private readonly entries = new Map<string, PluginMenuBarStatusEntry>()
  private readonly now: () => number
  private readonly platform: NodeJS.Platform
  private readonly createTray: () => PluginMenuBarTrayHandle | null
  private readonly onChange?: PluginMenuBarBridgeOptions['onChange']
  private tray: PluginMenuBarTrayHandle | null = null
  private tickTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(options: PluginMenuBarBridgeOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.platform = options.platform ?? process.platform
    this.createTray = options.createTray ?? (() => createDefaultTray(this.platform))
    this.onChange = options.onChange
  }

  /**
   * Sets or clears the MenuBar status for `pluginName`.
   * Pass `null` or `{ visible: false }` to clear the entry.
   * Returns `false` if a non-null spec fails `sanitizeMenuBarSpec` validation.
   */
  setMenuBar(pluginName: string, rawSpec: unknown): boolean {
    if (this.disposed) return false
    const normalizedName = typeof pluginName === 'string' ? pluginName.trim() : ''
    if (!normalizedName) return false

    if (rawSpec === null) {
      this.clearPlugin(normalizedName)
      return true
    }

    const sanitized = sanitizeMenuBarSpec(rawSpec)
    if (!sanitized) {
      return false
    }

    if (!sanitized.visible) {
      this.clearPlugin(normalizedName)
      return true
    }

    const nowMs = this.now()
    const entry: PluginMenuBarStatusEntry = {
      pluginName: normalizedName,
      spec: sanitized,
      renderedTitle: renderMenuBarTitle(sanitized, nowMs),
      updatedAt: nowMs
    }
    this.entries.set(normalizedName, entry)
    this.syncTicker()
    this.renderActive()
    return true
  }

  clearPlugin(pluginName: string): boolean {
    const existed = this.entries.delete(pluginName)
    if (!existed) return false
    this.syncTicker()
    this.renderActive()
    return true
  }

  getMenuBar(pluginName: string): PluginMenuBarStatusEntry | null {
    return this.entries.get(pluginName) ?? null
  }

  listActiveMenuBars(): readonly PluginMenuBarStatusEntry[] {
    return [...this.entries.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  clearAll(): void {
    if (this.entries.size === 0 && !this.tray && !this.tickTimer) {
      return
    }
    this.entries.clear()
    this.stopTicker()
    this.destroyTray()
    this.notifyObservers(null)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearAll()
  }

  private hasActiveTicker(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.spec.ticker) return true
    }
    return false
  }

  private syncTicker(): void {
    if (!this.hasActiveTicker()) {
      this.stopTicker()
      return
    }
    if (this.tickTimer) return
    this.tickTimer = setInterval(() => {
      this.refreshTickers()
    }, 1000)
    this.tickTimer.unref?.()
  }

  private stopTicker(): void {
    if (!this.tickTimer) return
    clearInterval(this.tickTimer)
    this.tickTimer = null
  }

  private refreshTickers(): void {
    if (this.disposed || this.entries.size === 0) {
      this.stopTicker()
      return
    }
    const nowMs = this.now()
    let changed = false
    for (const [name, entry] of this.entries) {
      if (!entry.spec.ticker) continue
      const nextTitle = renderMenuBarTitle(entry.spec, nowMs)
      if (nextTitle !== entry.renderedTitle) {
        this.entries.set(name, {
          ...entry,
          renderedTitle: nextTitle
        })
        changed = true
      }
    }
    if (changed) {
      this.renderActive()
    }
  }

  private renderActive(): void {
    const activeList = this.listActiveMenuBars()
    const primary = activeList[0] ?? null
    if (!primary) {
      this.destroyTray()
      this.notifyObservers(null)
      return
    }

    if (!this.tray) {
      this.tray = this.createTray()
    }

    if (this.tray) {
      try {
        this.tray.setTitle(primary.renderedTitle)
        this.tray.setToolTip(primary.spec.tooltip ?? primary.renderedTitle)
      } catch (error) {
        menuBarLog.warn('Failed to update plugin MenuBar tray handle', {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }

    this.notifyObservers(primary, activeList)
  }

  private destroyTray(): void {
    if (!this.tray) return
    try {
      this.tray.destroy()
    } catch {
      // Best-effort tray teardown.
    }
    this.tray = null
  }

  private notifyObservers(
    primary: PluginMenuBarStatusEntry | null,
    all: readonly PluginMenuBarStatusEntry[] = this.listActiveMenuBars()
  ): void {
    if (!this.onChange) return
    try {
      this.onChange(primary, all)
    } catch {
      // Never let observer failures break host bridge state.
    }
  }
}
