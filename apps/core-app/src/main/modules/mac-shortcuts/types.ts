export type MacShortcutsStatus = 'supported' | 'disabled' | 'unsupported' | 'unavailable' | 'error'

export interface AppleShortcutEntry {
  id: string
  name: string
}

export interface MacShortcutsSettings {
  enabled: boolean
  cacheTtlMs: number
  listTimeoutMs: number
  runTimeoutMs: number
}

export const MAC_SHORTCUTS_STORAGE_KEY = 'mac-shortcuts-settings'

export const DEFAULT_MAC_SHORTCUTS_SETTINGS: Readonly<MacShortcutsSettings> = Object.freeze({
  enabled: false,
  cacheTtlMs: 120_000,
  listTimeoutMs: 4_000,
  runTimeoutMs: 30_000
})

export const MIN_SHORTCUTS_CACHE_TTL_MS = 10_000
export const MAX_SHORTCUTS_CACHE_TTL_MS = 30 * 60_000
export const MIN_SHORTCUTS_LIST_TIMEOUT_MS = 1_000
export const MAX_SHORTCUTS_LIST_TIMEOUT_MS = 15_000
export const MIN_SHORTCUTS_RUN_TIMEOUT_MS = 2_000
export const MAX_SHORTCUTS_RUN_TIMEOUT_MS = 120_000

export type MacShortcutsListResult =
  | {
      ok: true
      status: 'supported'
      shortcuts: AppleShortcutEntry[]
      cached: boolean
      fetchedAt: number
    }
  | {
      ok: false
      status: Exclude<MacShortcutsStatus, 'supported'>
      reasonCode: string
      message: string
    }

export type MacShortcutsRunResult =
  | {
      ok: true
      status: 'supported'
      name: string
      stdout: string
      durationMs: number
    }
  | {
      ok: false
      status: Exclude<MacShortcutsStatus, 'supported'>
      name: string
      reasonCode: string
      message: string
    }

export interface MacShortcutsStateSnapshot {
  platform: NodeJS.Platform
  supported: boolean
  settings: MacShortcutsSettings
  cachedCount: number
  lastFetchedAt: number | null
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.floor(value)))
}

export function normalizeMacShortcutsSettings(raw: unknown): MacShortcutsSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_MAC_SHORTCUTS_SETTINGS }
  }
  const record = raw as Record<string, unknown>
  return {
    enabled: record.enabled === true,
    cacheTtlMs: clampInt(
      record.cacheTtlMs,
      DEFAULT_MAC_SHORTCUTS_SETTINGS.cacheTtlMs,
      MIN_SHORTCUTS_CACHE_TTL_MS,
      MAX_SHORTCUTS_CACHE_TTL_MS
    ),
    listTimeoutMs: clampInt(
      record.listTimeoutMs,
      DEFAULT_MAC_SHORTCUTS_SETTINGS.listTimeoutMs,
      MIN_SHORTCUTS_LIST_TIMEOUT_MS,
      MAX_SHORTCUTS_LIST_TIMEOUT_MS
    ),
    runTimeoutMs: clampInt(
      record.runTimeoutMs,
      DEFAULT_MAC_SHORTCUTS_SETTINGS.runTimeoutMs,
      MIN_SHORTCUTS_RUN_TIMEOUT_MS,
      MAX_SHORTCUTS_RUN_TIMEOUT_MS
    )
  }
}
