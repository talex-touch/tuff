import { hasWindow } from '@talex-touch/utils/env'

export interface SandboxStateScopeKey {
  conversationId: string
  messageId: string
  toolCallId: string
}

export interface SandboxStateStorageAdapter {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface SandboxPersistedStateEntry {
  state: Record<string, unknown>
  updatedAt: number
  byteLength: number
}

export const SANDBOX_STATE_MAX_BYTES = 32 * 1024
export const SANDBOX_STATE_MAX_KEYS = 64
export const SANDBOX_STATE_DEBOUNCE_MS = 300
export const SANDBOX_STATE_STORAGE_PREFIX = 'tuff.intelligence-ui.state.v1:'

const FORBIDDEN_STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SENSITIVE_KEY_RE =
  /(?:token|secret|password|passwd|apikey|api_key|authorization|cookie|private_key|credential)/i
const SENSITIVE_VALUE_RE =
  /(?:sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength
  }
  return text.length
}

function scrubSensitiveValues(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]'
  if (typeof value === 'string') {
    return SENSITIVE_VALUE_RE.test(value) ? '[REDACTED]' : value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value
  }
  if (Array.isArray(value)) {
    return value.slice(0, 128).map((item) => scrubSensitiveValues(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_STATE_KEYS.has(k)) continue
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = scrubSensitiveValues(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export function buildSandboxStateKeyString(scope: SandboxStateScopeKey): string {
  return `${scope.conversationId}::${scope.messageId}::${scope.toolCallId}`
}

export function sanitizeSandboxStateRecord(raw: Record<string, unknown>): {
  state: Record<string, unknown>
  byteLength: number
  droppedKeys: string[]
} {
  const clean: Record<string, unknown> = {}
  const droppedKeys: string[] = []
  let keptCount = 0

  for (const [key, rawValue] of Object.entries(raw)) {
    const trimmedKey = key.trim()
    if (!trimmedKey || FORBIDDEN_STATE_KEYS.has(trimmedKey) || trimmedKey.length > 96) {
      droppedKeys.push(key)
      continue
    }
    if (keptCount >= SANDBOX_STATE_MAX_KEYS) {
      droppedKeys.push(trimmedKey)
      continue
    }
    if (SENSITIVE_KEY_RE.test(trimmedKey)) {
      droppedKeys.push(trimmedKey)
      continue
    }
    let normalized: unknown
    try {
      const json = JSON.stringify(rawValue)
      if (typeof json !== 'string') {
        droppedKeys.push(trimmedKey)
        continue
      }
      normalized = scrubSensitiveValues(JSON.parse(json))
    } catch {
      droppedKeys.push(trimmedKey)
      continue
    }

    const candidate = { ...clean, [trimmedKey]: normalized }
    const serialized = JSON.stringify(candidate)
    if (utf8Bytes(serialized) > SANDBOX_STATE_MAX_BYTES) {
      droppedKeys.push(trimmedKey)
      continue
    }
    clean[trimmedKey] = normalized
    keptCount += 1
  }

  return {
    state: clean,
    byteLength: utf8Bytes(JSON.stringify(clean)),
    droppedKeys
  }
}

function resolveDefaultStorage(): SandboxStateStorageAdapter | null {
  try {
    if (hasWindow() && window.localStorage) {
      return window.localStorage
    }
  } catch (error) {
    void error
  }
  return null
}

/**
 * Bounded persistent state store keyed by `(conversationId, messageId, toolCallId)`
 * surviving virtualized list unmounts (`TxConversationStream`), thread switches,
 * Side Canvas docking, DivisionBox detach, and application reloads.
 */
export class SandboxUiPersistentStateStore {
  private readonly memory = new Map<string, SandboxPersistedStateEntry>()
  private readonly listeners = new Map<string, Set<(state: Record<string, unknown>) => void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly storage: SandboxStateStorageAdapter | null
  private readonly debounceMs: number

  constructor(options?: { storage?: SandboxStateStorageAdapter | null; debounceMs?: number }) {
    this.storage =
      options && 'storage' in options ? (options.storage ?? null) : resolveDefaultStorage()
    this.debounceMs = options?.debounceMs ?? SANDBOX_STATE_DEBOUNCE_MS
  }

  private storageKey(key: string): string {
    return `${SANDBOX_STATE_STORAGE_PREFIX}${key}`
  }

  get(scope: SandboxStateScopeKey | string): Record<string, unknown> {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    const cached = this.memory.get(key)
    if (cached) {
      return { ...cached.state }
    }
    if (this.storage) {
      try {
        const raw = this.storage.getItem(this.storageKey(key))
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<SandboxPersistedStateEntry>
          if (
            parsed &&
            parsed.state &&
            typeof parsed.state === 'object' &&
            !Array.isArray(parsed.state)
          ) {
            const sanitized = sanitizeSandboxStateRecord(parsed.state as Record<string, unknown>)
            const entry: SandboxPersistedStateEntry = {
              state: sanitized.state,
              updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
              byteLength: sanitized.byteLength
            }
            this.memory.set(key, entry)
            return { ...entry.state }
          }
        }
      } catch (error) {
        void error
      }
    }
    return {}
  }

  setKey(
    scope: SandboxStateScopeKey | string,
    stateKey: string,
    value: unknown
  ): { accepted: boolean; droppedKeys: string[]; state: Record<string, unknown> } {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    const current = this.get(key)
    const merged = { ...current, [stateKey]: value }
    return this.replace(key, merged)
  }

  replace(
    scope: SandboxStateScopeKey | string,
    nextState: Record<string, unknown>
  ): { accepted: boolean; droppedKeys: string[]; state: Record<string, unknown> } {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    const sanitized = sanitizeSandboxStateRecord(nextState)
    const entry: SandboxPersistedStateEntry = {
      state: sanitized.state,
      updatedAt: Date.now(),
      byteLength: sanitized.byteLength
    }
    this.memory.set(key, entry)
    this.scheduleFlush(key)
    this.notify(key, { ...entry.state })
    return {
      accepted: sanitized.droppedKeys.length === 0,
      droppedKeys: sanitized.droppedKeys,
      state: { ...entry.state }
    }
  }

  subscribe(
    scope: SandboxStateScopeKey | string,
    listener: (state: Record<string, unknown>) => void
  ): () => void {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) {
        this.listeners.delete(key)
      }
    }
  }

  private notify(key: string, snapshot: Record<string, unknown>): void {
    const set = this.listeners.get(key)
    if (!set) return
    for (const listener of set) {
      listener(snapshot)
    }
  }

  private scheduleFlush(key: string): void {
    if (!this.storage) return
    const existing = this.timers.get(key)
    if (existing !== undefined) {
      clearTimeout(existing)
    }
    if (this.debounceMs <= 0) {
      this.flushKeyNow(key)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(key)
      this.flushKeyNow(key)
    }, this.debounceMs)
    this.timers.set(key, timer)
  }

  flushKeyNow(scope: SandboxStateScopeKey | string): void {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    const pending = this.timers.get(key)
    if (pending !== undefined) {
      clearTimeout(pending)
      this.timers.delete(key)
    }
    if (!this.storage) return
    const entry = this.memory.get(key)
    if (!entry) return
    try {
      this.storage.setItem(this.storageKey(key), JSON.stringify(entry))
    } catch (error) {
      void error
    }
  }

  delete(scope: SandboxStateScopeKey | string): void {
    const key = typeof scope === 'string' ? scope : buildSandboxStateKeyString(scope)
    const pending = this.timers.get(key)
    if (pending !== undefined) {
      clearTimeout(pending)
      this.timers.delete(key)
    }
    this.memory.delete(key)
    if (this.storage) {
      try {
        this.storage.removeItem(this.storageKey(key))
      } catch (error) {
        void error
      }
    }
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.memory.clear()
    this.listeners.clear()
  }
}

/**
 * Formats a compact, credential-scrubbed summary of interactive UI state suitable for
 * appending to multi-turn `sendPrompt({ attachState: true })` and `summarizeCompletedVisualToolParts`.
 */
export function formatSandboxStateContextSummary(
  title: string,
  state: Record<string, unknown>,
  maxChars = 600
): string {
  const sanitized = sanitizeSandboxStateRecord(state)
  const keys = Object.keys(sanitized.state)
  if (keys.length === 0) {
    return `[Rendered interactive UI: ${title || 'Interactive view'}]`
  }
  const compact = JSON.stringify(sanitized.state)
  const clipped = compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact
  return `[Rendered interactive UI: ${title || 'Interactive view'} | state=${clipped}]`
}

export const sharedSandboxStateStore = new SandboxUiPersistentStateStore()
