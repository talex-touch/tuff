import type { BrowserWorkspaceSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import type {
  BrowserDarkModeMode,
  BrowserProtectionState
} from '@talex-touch/utils/transport/sdk/domains/browser'
import type { BrowserAdblockService } from './adblock-service'
import type { BrowserDarkModeService } from './dark-mode-service'
import {
  BROWSER_DARK_MODES,
  normalizeBrowserAdblockCustomRules,
  normalizeBrowserHost,
  normalizeBrowserWorkspaceSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'

export interface BrowserProtectionControllerOptions {
  adblock: BrowserAdblockService
  darkMode: BrowserDarkModeService
  onPersistSettings?: (settings: BrowserWorkspaceSettings) => void
  onChanged?: (state: BrowserProtectionState) => void
  /** Coalesce interval (ms) for high-frequency blocked-count updates. Default: 50ms. */
  countNotifyIntervalMs?: number
}

function isDarkModeMode(value: unknown): value is BrowserDarkModeMode {
  return typeof value === 'string' && (BROWSER_DARK_MODES as readonly string[]).includes(value)
}

export class BrowserProtectionController {
  private readonly adblock: BrowserAdblockService
  private readonly darkMode: BrowserDarkModeService
  private readonly onPersistSettings?: (settings: BrowserWorkspaceSettings) => void
  private readonly onChanged?: (state: BrowserProtectionState) => void
  private readonly countNotifyIntervalMs: number
  private revision = 1
  private pendingNotifyTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(options: BrowserProtectionControllerOptions) {
    this.adblock = options.adblock
    this.darkMode = options.darkMode
    this.onPersistSettings = options.onPersistSettings
    this.onChanged = options.onChanged
    this.countNotifyIntervalMs = options.countNotifyIntervalMs ?? 50
  }

  getState(): BrowserProtectionState {
    return {
      revision: this.revision,
      adblock: this.adblock.getState(),
      darkMode: this.darkMode.getState()
    }
  }

  private getPersistableSettings(): BrowserWorkspaceSettings {
    const adblock = this.adblock.getState()
    const darkMode = this.darkMode.getState()
    return {
      adblock: {
        enabled: adblock.enabled,
        disabledHosts: adblock.disabledHosts,
        customRules: adblock.customRules
      },
      darkMode: {
        mode: darkMode.mode,
        excludedHosts: darkMode.excludedHosts
      }
    }
  }

  private emitImmediate(persist: boolean): BrowserProtectionState {
    this.clearPendingNotifyTimer()
    this.revision++
    const snapshot = this.getState()
    if (persist) {
      this.onPersistSettings?.(this.getPersistableSettings())
    }
    this.onChanged?.(snapshot)
    return snapshot
  }

  /**
   * Called by AdblockService or DarkModeService when live runtime state changes
   * (e.g., per-tab blocked counter incremented or OS dark theme changed).
   */
  notifyRuntimeChange(coalesce = true): void {
    if (this.disposed) return
    if (!coalesce || this.countNotifyIntervalMs <= 0) {
      this.emitImmediate(false)
      return
    }
    if (this.pendingNotifyTimer !== null) return
    this.pendingNotifyTimer = setTimeout(() => {
      this.pendingNotifyTimer = null
      if (this.disposed) return
      this.emitImmediate(false)
    }, this.countNotifyIntervalMs)
  }

  setFeatureEnabled(enabled: boolean): void {
    this.adblock.setFeatureEnabled(enabled)
    this.darkMode.setFeatureEnabled(enabled)
  }

  applyPersistedSettings(raw: unknown): void {
    if (this.disposed) return
    const next = normalizeBrowserWorkspaceSettings(raw)
    const current = this.getPersistableSettings()
    const unchanged =
      current.adblock.enabled === next.adblock.enabled &&
      current.darkMode.mode === next.darkMode.mode &&
      arraysEqual(current.adblock.disabledHosts, next.adblock.disabledHosts) &&
      arraysEqual(current.adblock.customRules, next.adblock.customRules) &&
      arraysEqual(current.darkMode.excludedHosts, next.darkMode.excludedHosts)
    if (unchanged) return

    this.adblock.setEnabled(next.adblock.enabled)
    this.adblock.setDisabledHosts(next.adblock.disabledHosts)
    this.adblock.setCustomRules(next.adblock.customRules)
    this.darkMode.setMode(next.darkMode.mode)
    this.darkMode.setExcludedHosts(next.darkMode.excludedHosts)
    this.emitImmediate(false)
  }

  setAdblockEnabled(enabled: boolean): BrowserProtectionState {
    if (typeof enabled !== 'boolean') {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    this.adblock.setEnabled(enabled)
    return this.emitImmediate(true)
  }

  toggleAdblockHost(host: string, disabled?: boolean): BrowserProtectionState {
    if (!normalizeBrowserHost(host)) {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    if (disabled !== undefined && typeof disabled !== 'boolean') {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    this.adblock.toggleHost(host, disabled)
    return this.emitImmediate(true)
  }

  setAdblockCustomRules(rules: string[]): BrowserProtectionState {
    if (!Array.isArray(rules)) {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    this.adblock.setCustomRules(normalizeBrowserAdblockCustomRules(rules))
    return this.emitImmediate(true)
  }

  setDarkMode(mode: BrowserDarkModeMode): BrowserProtectionState {
    if (!isDarkModeMode(mode)) {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    this.darkMode.setMode(mode)
    return this.emitImmediate(true)
  }

  toggleDarkModeHost(host: string, excluded?: boolean): BrowserProtectionState {
    if (!normalizeBrowserHost(host)) {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    if (excluded !== undefined && typeof excluded !== 'boolean') {
      throw new Error('BROWSER_INPUT_INVALID')
    }
    this.darkMode.toggleHost(host, excluded)
    return this.emitImmediate(true)
  }

  private clearPendingNotifyTimer(): void {
    if (this.pendingNotifyTimer !== null) {
      clearTimeout(this.pendingNotifyTimer)
      this.pendingNotifyTimer = null
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearPendingNotifyTimer()
  }
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
