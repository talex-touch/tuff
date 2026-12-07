import type { KeywordExpansionStatusReason, MarkdownSnippet } from '../../../shared/events/snippets'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import process from 'node:process'
import { promisify } from 'node:util'
import { clipboard, systemPreferences } from 'electron'
import { createLogger } from '../../utils/logger'
import { withClipboardCaptureSuppressed } from '../clipboard/clipboard-capture-suppression'
import { restoreClipboard, snapshotClipboard } from '../clipboard/clipboard-snapshot'
import { sendPlatformShortcut } from '../system/desktop-shortcut'
import { ensureXdotoolAvailable } from '../system/linux-desktop-tools'
import { expandSnippetPlaceholders } from './placeholders'

const keywordExpanderLog = createLogger('SnippetsKeywordExpander')
const execFileAsync = promisify(execFile)
const requireFromModule = createRequire(import.meta.url)

const MAX_VOLATILE_BUFFER_LENGTH = 32
const BUFFER_IDLE_RESET_MS = 2_000
const EXPANSION_COOLDOWN_MS = 120
const KEY_DISPATCH_TIMEOUT_MS = 1_500

export interface KeystrokeInputEvent {
  char?: string
  isBackspace?: boolean
  clearsBuffer?: boolean
  hasCommandModifier?: boolean
  timestamp?: number
}

export interface GlobalKeyHookHandle {
  start(onKey: (event: KeystrokeInputEvent) => void): void
  stop(): void
}

export interface KeywordExpansionDelivery {
  readonly backspaceCount: number
  readonly text: string
  readonly cursorLeftSteps: number
}

export interface KeywordExpanderStatus {
  readonly enabled: boolean
  readonly active: boolean
  readonly reason: KeywordExpansionStatusReason
}

export interface KeywordExpansionEngineOptions {
  listSnippets: () => Promise<MarkdownSnippet[]>
  readClipboard?: () => Promise<string> | string
  isAccessibilityTrusted?: () => boolean
  createHook?: () => GlobalKeyHookHandle | null
  deliverExpansion?: (delivery: KeywordExpansionDelivery) => Promise<void>
  now?: () => number
  platform?: NodeJS.Platform
}

const KEYCODE_BASE_MAP: Record<number, [string, string]> = {
  2: ['1', '!'],
  3: ['2', '@'],
  4: ['3', '#'],
  5: ['4', '$'],
  6: ['5', '%'],
  7: ['6', '^'],
  8: ['7', '&'],
  9: ['8', '*'],
  10: ['9', '('],
  11: ['0', ')'],
  12: ['-', '_'],
  13: ['=', '+'],
  16: ['q', 'Q'],
  17: ['w', 'W'],
  18: ['e', 'E'],
  19: ['r', 'R'],
  20: ['t', 'T'],
  21: ['y', 'Y'],
  22: ['u', 'U'],
  23: ['i', 'I'],
  24: ['o', 'O'],
  25: ['p', 'P'],
  26: ['[', '{'],
  27: [']', '}'],
  30: ['a', 'A'],
  31: ['s', 'S'],
  32: ['d', 'D'],
  33: ['f', 'F'],
  34: ['g', 'G'],
  35: ['h', 'H'],
  36: ['j', 'J'],
  37: ['k', 'K'],
  38: ['l', 'L'],
  39: [';', ':'],
  40: ["'", '"'],
  41: ['`', '~'],
  43: ['\\', '|'],
  44: ['z', 'Z'],
  45: ['x', 'X'],
  46: ['c', 'C'],
  47: ['v', 'V'],
  48: ['b', 'B'],
  49: ['n', 'N'],
  50: ['m', 'M'],
  51: [',', '<'],
  52: ['.', '>'],
  53: ['/', '?'],
  57: [' ', ' ']
}

interface UiohookKeyEvent {
  keycode?: number
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
}

export interface UiohookLike {
  on: (event: string, listener: (event: UiohookKeyEvent) => void) => void
  off?: (event: string, listener: (event: UiohookKeyEvent) => void) => void
  removeListener?: (event: string, listener: (event: UiohookKeyEvent) => void) => void
  listenerCount?: (event: string) => number
  eventNames?: () => Array<string | symbol>
  start: () => void
  stop: () => void
}

interface UiohookModule {
  uIOhook?: UiohookLike
}

const SHARED_UIOHOOK_EVENTS = ['keydown', 'keyup', 'mousedown', 'mouseup', 'mousemove'] as const

function countRemainingUiohookListeners(hook: UiohookLike): number | null {
  if (typeof hook.listenerCount !== 'function') {
    return null
  }
  const eventNames =
    typeof hook.eventNames === 'function' ? hook.eventNames() : [...SHARED_UIOHOOK_EVENTS]
  const eventsToInspect = new Set<string>([...SHARED_UIOHOOK_EVENTS])
  for (const name of eventNames) {
    if (typeof name === 'string') {
      eventsToInspect.add(name)
    }
  }
  let total = 0
  for (const eventName of eventsToInspect) {
    total += hook.listenerCount(eventName)
  }
  return total
}

function defaultCheckAccessibility(platform: NodeJS.Platform): boolean {
  if (platform !== 'darwin') {
    return true
  }
  try {
    return systemPreferences.isTrustedAccessibilityClient(false)
  } catch {
    return false
  }
}

export function createUiohookAdapterFromHook(hook: UiohookLike): GlobalKeyHookHandle {
  let listener: ((event: UiohookKeyEvent) => void) | null = null
  let startedByUs = false

  return {
    start(onKey: (event: KeystrokeInputEvent) => void): void {
      const priorListeners = countRemainingUiohookListeners(hook)
      listener = (rawEvent: UiohookKeyEvent) => {
        const keycode = Number(rawEvent.keycode)
        const hasCommandModifier = Boolean(rawEvent.ctrlKey || rawEvent.metaKey || rawEvent.altKey)
        if (hasCommandModifier) {
          onKey({ hasCommandModifier: true, clearsBuffer: true })
          return
        }
        // Backspace = 14, Tab = 15, Enter = 28, Escape = 1
        if (keycode === 14) {
          onKey({ isBackspace: true })
          return
        }
        if (keycode === 1 || keycode === 15 || keycode === 28) {
          onKey({ clearsBuffer: true })
          return
        }
        const mapped = KEYCODE_BASE_MAP[keycode]
        if (!mapped) {
          onKey({ clearsBuffer: true })
          return
        }
        onKey({ char: rawEvent.shiftKey ? mapped[1] : mapped[0] })
      }
      hook.on('keydown', listener)
      if (priorListeners === null || priorListeners === 0) {
        hook.start()
        startedByUs = true
      } else {
        startedByUs = false
      }
    },
    stop(): void {
      if (listener) {
        if (typeof hook.off === 'function') {
          hook.off('keydown', listener)
        } else if (typeof hook.removeListener === 'function') {
          hook.removeListener('keydown', listener)
        }
      }
      listener = null

      // Never tear down the process-global uIOhook singleton while OmniPanel or another consumer
      // still holds listeners (or when listenerCount is unavailable to prove zero listeners remain).
      const remaining = countRemainingUiohookListeners(hook)
      if (startedByUs && remaining === 0) {
        try {
          hook.stop()
        } catch {
          // Ignore teardown errors if another subsystem stopped the hook.
        }
      }
      startedByUs = false
    }
  }
}

function createUiohookAdapter(): GlobalKeyHookHandle | null {
  try {
    const mod = requireFromModule('uiohook-napi') as UiohookModule
    const hook = mod?.uIOhook
    if (!hook) return null
    return createUiohookAdapterFromHook(hook)
  } catch {
    return null
  }
}

async function sendRepeatedKey(
  key: 'backspace' | 'left',
  count: number,
  platform: NodeJS.Platform
): Promise<void> {
  const safeCount = Math.max(0, Math.min(256, Math.floor(count)))
  if (safeCount === 0) return

  if (platform === 'darwin') {
    const keyCode = key === 'backspace' ? 51 : 123
    const script = `tell application "System Events" to repeat ${safeCount} times\n  key code ${keyCode}\nend repeat`
    await execFileAsync('osascript', ['-e', script], { timeout: KEY_DISPATCH_TIMEOUT_MS })
    return
  }

  if (platform === 'win32') {
    const sendKeyToken = key === 'backspace' ? `{BS ${safeCount}}` : `{LEFT ${safeCount}}`
    const psScript = `$wshell = New-Object -ComObject WScript.Shell; $wshell.SendKeys('${sendKeyToken}')`
    await execFileAsync(
      'powershell',
      ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', psScript],
      { timeout: KEY_DISPATCH_TIMEOUT_MS }
    )
    return
  }

  if (platform === 'linux') {
    await ensureXdotoolAvailable()
    const xdoKey = key === 'backspace' ? 'BackSpace' : 'Left'
    await execFileAsync(
      'xdotool',
      ['key', '--clearmodifiers', '--repeat', String(safeCount), '--delay', '5', xdoKey],
      { timeout: KEY_DISPATCH_TIMEOUT_MS }
    )
    return
  }

  throw new Error(`Unsupported platform for keyword expansion: ${platform}`)
}

async function defaultDeliverExpansion(
  delivery: KeywordExpansionDelivery,
  platform: NodeJS.Platform
): Promise<void> {
  const snapshot = snapshotClipboard()
  await withClipboardCaptureSuppressed(async () => {
    try {
      await sendRepeatedKey('backspace', delivery.backspaceCount, platform)
      clipboard.writeText(delivery.text)
      await sendPlatformShortcut('paste')
      if (delivery.cursorLeftSteps > 0) {
        await sendRepeatedKey('left', delivery.cursorLeftSteps, platform)
      }
    } finally {
      restoreClipboard(snapshot)
    }
  })
}

/**
 * Opt-in global snippet keyword expansion engine.
 *
 * Security & privacy invariants:
 * - Default OFF: never starts during module boot unless explicitly enabled by user config.
 * - Fail-closed on Accessibility permission: refuses to attach global hook without OS permission.
 * - Zero keystroke persistence & zero telemetry: retains ONLY a tiny volatile in-memory ring
 *   buffer (max 32 chars, cleared on idle/modifier/navigation/disable/destroy) and NEVER logs or
 *   persists typed text anywhere.
 */
export class SnippetKeywordExpansionEngine {
  private readonly listSnippets: () => Promise<MarkdownSnippet[]>
  private readonly readClipboard: () => Promise<string> | string
  private readonly isAccessibilityTrusted: () => boolean
  private readonly createHook: () => GlobalKeyHookHandle | null
  private readonly deliverExpansion: (delivery: KeywordExpansionDelivery) => Promise<void>
  private readonly now: () => number

  private enabled = false
  private active = false
  private reason: KeywordExpansionStatusReason = 'disabled'
  private hook: GlobalKeyHookHandle | null = null

  // Strictly volatile in-memory buffer; never persisted, serialized, or logged.
  private volatileBuffer = ''
  private lastKeystrokeAt = 0
  private expanding = false
  private cooldownUntil = 0

  constructor(options: KeywordExpansionEngineOptions) {
    const platform = options.platform ?? process.platform
    this.listSnippets = options.listSnippets
    this.readClipboard = options.readClipboard ?? (() => clipboard.readText())
    this.isAccessibilityTrusted =
      options.isAccessibilityTrusted ?? (() => defaultCheckAccessibility(platform))
    this.createHook = options.createHook ?? createUiohookAdapter
    this.deliverExpansion =
      options.deliverExpansion ?? ((delivery) => defaultDeliverExpansion(delivery, platform))
    this.now = options.now ?? (() => Date.now())
  }

  getStatus(): KeywordExpanderStatus {
    return {
      enabled: this.enabled,
      active: this.active,
      reason: this.reason
    }
  }

  setEnabled(enabled: boolean): KeywordExpanderStatus {
    this.enabled = enabled
    if (!enabled) {
      this.stop('disabled')
      return this.getStatus()
    }
    return this.start()
  }

  start(): KeywordExpanderStatus {
    this.enabled = true
    if (this.active && this.hook) {
      return this.getStatus()
    }

    if (!this.isAccessibilityTrusted()) {
      this.clearVolatileBuffer()
      this.active = false
      this.reason = 'accessibility-permission-denied'
      keywordExpanderLog.warn('Keyword expansion blocked: accessibility permission not granted')
      return this.getStatus()
    }

    const hook = this.createHook()
    if (!hook) {
      this.clearVolatileBuffer()
      this.active = false
      this.reason = 'input-hook-unavailable'
      keywordExpanderLog.warn('Keyword expansion unavailable: input hook could not initialize')
      return this.getStatus()
    }

    try {
      hook.start((event) => {
        void this.handleKeyEvent(event)
      })
      this.hook = hook
      this.active = true
      this.reason = 'active'
      this.clearVolatileBuffer()
      keywordExpanderLog.info('Keyword expansion engine started')
    } catch {
      this.clearVolatileBuffer()
      this.hook = null
      this.active = false
      this.reason = 'input-hook-unavailable'
      keywordExpanderLog.warn('Keyword expansion failed to start input hook')
    }
    return this.getStatus()
  }

  stop(reason: KeywordExpansionStatusReason = 'stopped'): void {
    this.clearVolatileBuffer()
    if (this.hook) {
      try {
        this.hook.stop()
      } catch {
        // Ignore teardown failures.
      }
      this.hook = null
    }
    this.active = false
    this.reason = reason
  }

  dispose(): void {
    this.enabled = false
    this.stop('stopped')
  }

  clearVolatileBuffer(): void {
    this.volatileBuffer = ''
    this.lastKeystrokeAt = 0
  }

  /**
   * Processes one keystroke event in volatile memory.
   * Exposed for deterministic unit testing without invoking native OS hooks.
   */
  async handleKeyEvent(event: KeystrokeInputEvent): Promise<boolean> {
    if (!this.active || this.expanding) {
      return false
    }

    const now = event.timestamp ?? this.now()
    if (now < this.cooldownUntil) {
      return false
    }

    if (event.hasCommandModifier || event.clearsBuffer) {
      this.clearVolatileBuffer()
      return false
    }

    if (this.lastKeystrokeAt > 0 && now - this.lastKeystrokeAt > BUFFER_IDLE_RESET_MS) {
      this.volatileBuffer = ''
    }
    this.lastKeystrokeAt = now

    if (event.isBackspace) {
      if (this.volatileBuffer.length > 0) {
        this.volatileBuffer = this.volatileBuffer.slice(0, -1)
      }
      return false
    }

    const char = typeof event.char === 'string' && event.char.length === 1 ? event.char : ''
    if (!char) {
      this.clearVolatileBuffer()
      return false
    }

    this.volatileBuffer = (this.volatileBuffer + char).slice(-MAX_VOLATILE_BUFFER_LENGTH)

    let snippets: MarkdownSnippet[]
    try {
      snippets = await this.listSnippets()
    } catch {
      return false
    }

    if (!this.active || this.expanding) {
      return false
    }

    const matched = this.findTrailingMatch(snippets, this.volatileBuffer)
    if (!matched || !matched.keyword) {
      return false
    }

    const keywordLength = Array.from(matched.keyword).length
    this.expanding = true
    this.clearVolatileBuffer()

    try {
      const expanded = await expandSnippetPlaceholders(matched.content, {
        readClipboard: this.readClipboard
      })
      await this.deliverExpansion({
        backspaceCount: keywordLength,
        text: expanded.text,
        cursorLeftSteps: expanded.cursorLeftSteps
      })
      this.cooldownUntil = this.now() + EXPANSION_COOLDOWN_MS
      // Log only opaque metadata — NEVER typed characters or snippet content.
      keywordExpanderLog.debug('Snippet keyword expanded', {
        meta: {
          snippetId: matched.id,
          keywordLength
        }
      })
      return true
    } catch {
      keywordExpanderLog.warn('Snippet keyword expansion delivery failed', {
        meta: { snippetId: matched.id }
      })
      return false
    } finally {
      this.expanding = false
    }
  }

  private findTrailingMatch(
    snippets: readonly MarkdownSnippet[],
    buffer: string
  ): MarkdownSnippet | null {
    if (!buffer) return null
    let best: MarkdownSnippet | null = null
    let bestLen = 0

    for (const snippet of snippets) {
      const keyword = snippet.keyword
      if (!keyword || keyword.length < 2) continue
      if (!buffer.endsWith(keyword)) continue

      // Require word/boundary separation unless keyword starts with a punctuation sigil (e.g. `;`, `!`, `/`, `:`).
      const startsWithSigil = /^[^A-Za-z0-9]/.test(keyword)
      if (!startsWithSigil && buffer.length > keyword.length) {
        const prevChar = buffer[buffer.length - keyword.length - 1] ?? ''
        if (/[A-Za-z0-9_]/.test(prevChar)) continue
      }

      if (keyword.length > bestLen) {
        best = snippet
        bestLen = keyword.length
      }
    }

    return best
  }
}
