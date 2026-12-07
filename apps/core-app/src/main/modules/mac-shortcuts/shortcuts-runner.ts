import { execFile } from 'node:child_process'
import process from 'node:process'
import type {
  AppleShortcutEntry,
  MacShortcutsListResult,
  MacShortcutsRunResult,
  MacShortcutsSettings
} from './types'

export const SHORTCUTS_LIST_MAX_BUFFER = 2 * 1024 * 1024
export const SHORTCUTS_RUN_MAX_BUFFER = 2 * 1024 * 1024
export const MAX_SHORTCUT_NAME_LENGTH = 256
export const MAX_DISCOVERED_SHORTCUTS = 1000

// Reject ASCII control characters (0x00-0x1f and 0x7f) in shortcut names.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/

export interface ShortcutsExecResult {
  stdout: string
  stderr: string
}

export type ShortcutsExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; killSignal: NodeJS.Signals }
) => Promise<ShortcutsExecResult>

export interface MacShortcutsRunnerDeps {
  platform?: NodeJS.Platform
  execFileFn?: ShortcutsExecFileFn
  now?: () => number
}

interface CacheRecord {
  shortcuts: AppleShortcutEntry[]
  fetchedAt: number
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; killSignal: NodeJS.Signals }
): Promise<ShortcutsExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        killSignal: options.killSignal,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
        })
      }
    )
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Validates a shortcut name before handing it to `execFile('shortcuts', ['run', name])`.
 * Prevents empty inputs, control/NUL injection, and leading-dash option injection.
 */
export function validateShortcutName(
  raw: unknown
): { ok: true; name: string } | { ok: false; reasonCode: string; message: string } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME',
      message: 'Shortcut name must be a non-empty string.'
    }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return {
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME',
      message: 'Shortcut name must not be empty.'
    }
  }
  if (trimmed.length > MAX_SHORTCUT_NAME_LENGTH) {
    return {
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_NAME_TOO_LONG',
      message: `Shortcut name exceeds ${MAX_SHORTCUT_NAME_LENGTH} characters.`
    }
  }
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return {
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME',
      message: 'Shortcut name contains disallowed control characters.'
    }
  }
  if (trimmed.startsWith('-')) {
    return {
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME',
      message: 'Shortcut name starting with "-" is rejected to prevent CLI option injection.'
    }
  }
  return { ok: true, name: trimmed }
}

export function parseShortcutsListOutput(stdout: string): AppleShortcutEntry[] {
  const seen = new Set<string>()
  const entries: AppleShortcutEntry[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const name = rawLine.trim()
    if (!name || CONTROL_CHAR_PATTERN.test(name)) continue
    if (name.length > MAX_SHORTCUT_NAME_LENGTH) continue
    if (seen.has(name)) continue
    seen.add(name)
    entries.push({
      id: `apple-shortcut:${name}`,
      name
    })
    if (entries.length >= MAX_DISCOVERED_SHORTCUTS) break
  }
  return entries
}

function classifyShortcutsError(
  error: unknown,
  operation: 'list' | 'run'
): { status: 'unavailable' | 'error'; reasonCode: string; message: string } {
  if (isRecord(error)) {
    if (error.code === 'ENOENT') {
      return {
        status: 'unavailable',
        reasonCode: 'MAC_SHORTCUTS_CLI_UNAVAILABLE',
        message: 'macOS `shortcuts` CLI binary was not found on this machine.'
      }
    }
    if (error.killed === true || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT') {
      return {
        status: 'error',
        reasonCode:
          operation === 'list' ? 'MAC_SHORTCUTS_LIST_TIMEOUT' : 'MAC_SHORTCUTS_RUN_TIMEOUT',
        message:
          operation === 'list'
            ? 'Timed out while listing Apple Shortcuts.'
            : 'Timed out while running Apple Shortcut.'
      }
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  return {
    status: 'error',
    reasonCode: operation === 'list' ? 'MAC_SHORTCUTS_LIST_FAILED' : 'MAC_SHORTCUTS_RUN_FAILED',
    message: message || `Failed to ${operation} Apple Shortcuts.`
  }
}

export class MacShortcutsRunner {
  private readonly platform: NodeJS.Platform
  private readonly execFileFn: ShortcutsExecFileFn
  private readonly now: () => number

  private cache: CacheRecord | null = null
  private inFlightList: Promise<MacShortcutsListResult> | null = null

  constructor(deps: MacShortcutsRunnerDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.execFileFn = deps.execFileFn ?? defaultExecFile
    this.now = deps.now ?? Date.now
  }

  isSupportedPlatform(): boolean {
    return this.platform === 'darwin'
  }

  getPlatform(): NodeJS.Platform {
    return this.platform
  }

  getCachedSnapshot(): { shortcuts: AppleShortcutEntry[]; fetchedAt: number } | null {
    if (!this.cache) return null
    return {
      shortcuts: [...this.cache.shortcuts],
      fetchedAt: this.cache.fetchedAt
    }
  }

  invalidateCache(): void {
    this.cache = null
  }

  async listShortcuts(
    settings: MacShortcutsSettings,
    options: { forceRefresh?: boolean } = {}
  ): Promise<MacShortcutsListResult> {
    if (!this.isSupportedPlatform()) {
      return {
        ok: false,
        status: 'unsupported',
        reasonCode: 'MAC_SHORTCUTS_UNSUPPORTED_PLATFORM',
        message: `Apple Shortcuts integration is not supported on ${this.platform}.`
      }
    }

    if (!settings.enabled) {
      return {
        ok: false,
        status: 'disabled',
        reasonCode: 'MAC_SHORTCUTS_DISABLED',
        message: 'Apple Shortcuts integration is disabled (opt-in required).'
      }
    }

    const currentMs = this.now()
    if (
      !options.forceRefresh &&
      this.cache &&
      currentMs - this.cache.fetchedAt < settings.cacheTtlMs
    ) {
      return {
        ok: true,
        status: 'supported',
        shortcuts: [...this.cache.shortcuts],
        cached: true,
        fetchedAt: this.cache.fetchedAt
      }
    }

    if (this.inFlightList && !options.forceRefresh) {
      return await this.inFlightList
    }

    const pending = this.executeList(settings)
    this.inFlightList = pending
    try {
      return await pending
    } finally {
      if (this.inFlightList === pending) {
        this.inFlightList = null
      }
    }
  }

  async runShortcut(
    rawName: string,
    settings: MacShortcutsSettings
  ): Promise<MacShortcutsRunResult> {
    const safeNameLabel = typeof rawName === 'string' ? rawName.trim() : ''

    if (!this.isSupportedPlatform()) {
      return {
        ok: false,
        status: 'unsupported',
        name: safeNameLabel,
        reasonCode: 'MAC_SHORTCUTS_UNSUPPORTED_PLATFORM',
        message: `Apple Shortcuts integration is not supported on ${this.platform}.`
      }
    }

    if (!settings.enabled) {
      return {
        ok: false,
        status: 'disabled',
        name: safeNameLabel,
        reasonCode: 'MAC_SHORTCUTS_DISABLED',
        message: 'Apple Shortcuts integration is disabled (opt-in required).'
      }
    }

    const validated = validateShortcutName(rawName)
    if (!validated.ok) {
      return {
        ok: false,
        status: 'error',
        name: safeNameLabel,
        reasonCode: validated.reasonCode,
        message: validated.message
      }
    }

    const startedAt = this.now()
    try {
      // Strictly `execFile` with discrete argv — ZERO shell interpolation.
      const result = await this.execFileFn('shortcuts', ['run', validated.name], {
        timeout: settings.runTimeoutMs,
        maxBuffer: SHORTCUTS_RUN_MAX_BUFFER,
        killSignal: 'SIGTERM'
      })
      return {
        ok: true,
        status: 'supported',
        name: validated.name,
        stdout: result.stdout.trim().slice(0, 16_384),
        durationMs: Math.max(0, this.now() - startedAt)
      }
    } catch (error) {
      const classified = classifyShortcutsError(error, 'run')
      return {
        ok: false,
        status: classified.status,
        name: validated.name,
        reasonCode: classified.reasonCode,
        message: classified.message
      }
    }
  }

  private async executeList(settings: MacShortcutsSettings): Promise<MacShortcutsListResult> {
    try {
      const result = await this.execFileFn('shortcuts', ['list'], {
        timeout: settings.listTimeoutMs,
        maxBuffer: SHORTCUTS_LIST_MAX_BUFFER,
        killSignal: 'SIGTERM'
      })
      const shortcuts = parseShortcutsListOutput(result.stdout)
      const fetchedAt = this.now()
      this.cache = { shortcuts, fetchedAt }
      return {
        ok: true,
        status: 'supported',
        shortcuts: [...shortcuts],
        cached: false,
        fetchedAt
      }
    } catch (error) {
      const classified = classifyShortcutsError(error, 'list')
      return {
        ok: false,
        status: classified.status,
        reasonCode: classified.reasonCode,
        message: classified.message
      }
    }
  }
}
