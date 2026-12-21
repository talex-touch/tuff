import type {
  SandboxUiErrorInfo,
  SandboxUiGuestMessage,
  SandboxUiMode,
  SandboxUiSpec,
} from './types'
import {
  SANDBOX_UI_BRIDGE_CHANNEL,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MAX_JS_EXPRESSIONS,
  SANDBOX_UI_MAX_PLACEHOLDERS,
  SANDBOX_UI_MAX_PROMPT_CHARS,
  SANDBOX_UI_MAX_SOURCE_CHARS,
  SANDBOX_UI_MIN_HEIGHT,
  SANDBOX_UI_RESULT_PREFIX,
} from './types'
import { neutralizeViewportHeightCss } from './streaming-parser'

const MAX_URL_CHARS = 4096
const MAX_ERROR_MESSAGE_CHARS = 2000
const MAX_ERROR_SOURCE_CHARS = 512
const MAX_COPY_CHARS = 64 * 1024
const MAX_REQUEST_ID_CHARS = 128
const MAX_ALT_CHARS = 512
const MAX_STATE_KEY_CHARS = 128
const MAX_STATE_VALUE_JSON_CHARS = 32 * 1024
const DATA_IMAGE_URI_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|svg\+xml)(?:;charset=[a-zA-Z0-9_-]+)?(?:;base64)?,/i
const FORBIDDEN_STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_ERROR_KINDS = new Set(['runtime', 'rejection', 'csp', 'timeout'])

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F) return true
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type ValidateSandboxUiSpecResult =
  | { ok: true; spec: SandboxUiSpec; warnings: string[] }
  | { ok: false; error: string }

/**
 * Validates and normalizes an untrusted `SandboxUiSpec` payload.
 * Enforces field types, array length limits, total source character budget,
 * initialHeight clamping, and viewport-height CSS neutralization.
 */
export function validateSandboxUiSpec(raw: unknown): ValidateSandboxUiSpecResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: 'SandboxUiSpec must be an object.' }
  }

  if (typeof raw.html !== 'string' || raw.html.trim().length === 0) {
    return { ok: false, error: 'SandboxUiSpec.html must be a non-empty string.' }
  }

  const warnings: string[] = []

  let mode: SandboxUiMode | undefined
  if (raw.mode !== undefined) {
    if (raw.mode !== 'inline' && raw.mode !== 'canvas') {
      return { ok: false, error: 'SandboxUiSpec.mode must be "inline" or "canvas".' }
    }
    mode = raw.mode
  }

  let title: string | undefined
  if (raw.title !== undefined) {
    if (typeof raw.title !== 'string') {
      return { ok: false, error: 'SandboxUiSpec.title must be a string.' }
    }
    const trimmed = raw.title.trim()
    if (trimmed.length > 0) title = trimmed
  }

  let description: string | undefined
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      return { ok: false, error: 'SandboxUiSpec.description must be a string.' }
    }
    const trimmed = raw.description.trim()
    if (trimmed.length > 0) description = trimmed
  }

  let initialHeight: number | undefined
  if (raw.initialHeight !== undefined) {
    if (typeof raw.initialHeight !== 'number' || !Number.isFinite(raw.initialHeight)) {
      return { ok: false, error: 'SandboxUiSpec.initialHeight must be a finite number.' }
    }
    const maxAllowed = mode === 'canvas' ? SANDBOX_UI_MAX_EXPANDED_HEIGHT : SANDBOX_UI_MAX_INLINE_HEIGHT
    const rounded = Math.round(raw.initialHeight)
    const clamped = Math.min(maxAllowed, Math.max(SANDBOX_UI_MIN_HEIGHT, rounded))
    if (clamped !== rounded) {
      warnings.push(`Clamped initialHeight from ${rounded} to ${clamped}px.`)
    }
    initialHeight = clamped
  }

  let placeholderMessages: string[] | undefined
  if (raw.placeholderMessages !== undefined) {
    if (!Array.isArray(raw.placeholderMessages)) {
      return { ok: false, error: 'SandboxUiSpec.placeholderMessages must be an array of strings.' }
    }
    if (raw.placeholderMessages.length > SANDBOX_UI_MAX_PLACEHOLDERS) {
      return {
        ok: false,
        error: `SandboxUiSpec.placeholderMessages exceeds maximum of ${SANDBOX_UI_MAX_PLACEHOLDERS} items.`,
      }
    }
    const normalized: string[] = []
    for (const item of raw.placeholderMessages) {
      if (typeof item !== 'string') {
        return { ok: false, error: 'SandboxUiSpec.placeholderMessages entries must be strings.' }
      }
      normalized.push(item)
    }
    placeholderMessages = normalized
  }

  let css: string | undefined
  if (raw.css !== undefined) {
    if (typeof raw.css !== 'string') {
      return { ok: false, error: 'SandboxUiSpec.css must be a string.' }
    }
    const neutralized = neutralizeViewportHeightCss(raw.css)
    css = neutralized.css
    warnings.push(...neutralized.warnings)
  }

  let jsFunctions: string | undefined
  if (raw.jsFunctions !== undefined) {
    if (typeof raw.jsFunctions !== 'string') {
      return { ok: false, error: 'SandboxUiSpec.jsFunctions must be a string.' }
    }
    jsFunctions = raw.jsFunctions
  }

  let jsExpressions: string[] | undefined
  if (raw.jsExpressions !== undefined) {
    if (!Array.isArray(raw.jsExpressions)) {
      return { ok: false, error: 'SandboxUiSpec.jsExpressions must be an array of strings.' }
    }
    if (raw.jsExpressions.length > SANDBOX_UI_MAX_JS_EXPRESSIONS) {
      return {
        ok: false,
        error: `SandboxUiSpec.jsExpressions exceeds maximum of ${SANDBOX_UI_MAX_JS_EXPRESSIONS} items.`,
      }
    }
    const normalized: string[] = []
    for (const expr of raw.jsExpressions) {
      if (typeof expr !== 'string') {
        return { ok: false, error: 'SandboxUiSpec.jsExpressions entries must be strings.' }
      }
      normalized.push(expr)
    }
    jsExpressions = normalized
  }

  let totalChars = raw.html.length
  if (title) totalChars += title.length
  if (description) totalChars += description.length
  if (css) totalChars += css.length
  if (jsFunctions) totalChars += jsFunctions.length
  if (placeholderMessages) {
    for (const msg of placeholderMessages) totalChars += msg.length
  }
  if (jsExpressions) {
    for (const expr of jsExpressions) totalChars += expr.length
  }

  if (totalChars > SANDBOX_UI_MAX_SOURCE_CHARS) {
    return {
      ok: false,
      error: `SandboxUiSpec total source size (${totalChars}) exceeds limit (${SANDBOX_UI_MAX_SOURCE_CHARS}).`,
    }
  }

  const spec: SandboxUiSpec = {
    html: raw.html,
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(initialHeight !== undefined ? { initialHeight } : {}),
    ...(placeholderMessages !== undefined ? { placeholderMessages } : {}),
    ...(css !== undefined ? { css } : {}),
    ...(jsFunctions !== undefined ? { jsFunctions } : {}),
    ...(jsExpressions !== undefined ? { jsExpressions } : {}),
    ...(mode !== undefined ? { mode } : {}),
  }

  return { ok: true, spec, warnings }
}

/** Formats a validated `SandboxUiSpec` into the cross-process tool-result envelope. */
export function formatSandboxUiEnvelope(spec: SandboxUiSpec): string {
  return `${SANDBOX_UI_RESULT_PREFIX}${JSON.stringify(spec)}`
}

/** Parses and validates a `tuff:sandbox-ui:` tool-result envelope, returning `null` if invalid. */
export function parseSandboxUiEnvelope(raw: string): SandboxUiSpec | null {
  if (typeof raw !== 'string' || !raw.startsWith(SANDBOX_UI_RESULT_PREFIX)) {
    return null
  }
  const payload = raw.slice(SANDBOX_UI_RESULT_PREFIX.length)
  if (!payload) return null
  try {
    const parsed: unknown = JSON.parse(payload)
    const validated = validateSandboxUiSpec(parsed)
    return validated.ok ? validated.spec : null
  }
  catch {
    return null
  }
}

/** Strictly allows `https:` and `http:` URLs with a non-empty hostname. */
export function isAllowedExternalUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed || trimmed.length > MAX_URL_CHARS || hasControlChar(trimmed)) {
    return false
  }
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0
  }
  catch {
    return false
  }
}

function isAllowedImageSrc(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed || hasControlChar(trimmed)) return false
  if (trimmed.length <= MAX_URL_CHARS && isAllowedExternalUrl(trimmed)) return true
  if (trimmed.length <= SANDBOX_UI_MAX_SOURCE_CHARS && DATA_IMAGE_URI_RE.test(trimmed)) return true
  if (trimmed.length <= MAX_URL_CHARS && trimmed.startsWith('blob:')) return true
  return false
}

/**
 * Validates an untrusted guest-to-host `postMessage` payload against the expected
 * channel, per-frame nonce, discriminant, and per-message security bounds.
 */
export function validateGuestBridgeMessage(
  data: unknown,
  expectedNonce: string,
): SandboxUiGuestMessage | null {
  if (typeof expectedNonce !== 'string' || expectedNonce.length === 0) {
    return null
  }
  if (!isPlainRecord(data)) {
    return null
  }
  if (data.channel !== SANDBOX_UI_BRIDGE_CHANNEL) {
    return null
  }
  if (typeof data.nonce !== 'string' || data.nonce !== expectedNonce) {
    return null
  }
  if (typeof data.type !== 'string') {
    return null
  }

  const base = {
    channel: SANDBOX_UI_BRIDGE_CHANNEL as typeof SANDBOX_UI_BRIDGE_CHANNEL,
    nonce: expectedNonce,
  }

  switch (data.type) {
    case 'ready':
      return { ...base, type: 'ready' }

    case 'height': {
      if (typeof data.height !== 'number' || !Number.isFinite(data.height) || data.height <= 0) {
        return null
      }
      const bounded = Math.min(
        SANDBOX_UI_MAX_EXPANDED_HEIGHT,
        Math.max(SANDBOX_UI_MIN_HEIGHT, Math.ceil(data.height)),
      )
      return { ...base, type: 'height', height: bounded }
    }

    case 'error': {
      if (!isPlainRecord(data.error) || typeof data.error.message !== 'string') {
        return null
      }
      const errorInfo: SandboxUiErrorInfo = {
        message: data.error.message.slice(0, MAX_ERROR_MESSAGE_CHARS),
      }
      if (typeof data.error.source === 'string') {
        errorInfo.source = data.error.source.slice(0, MAX_ERROR_SOURCE_CHARS)
      }
      if (typeof data.error.line === 'number' && Number.isFinite(data.error.line) && data.error.line >= 0) {
        errorInfo.line = Math.trunc(data.error.line)
      }
      if (typeof data.error.column === 'number' && Number.isFinite(data.error.column) && data.error.column >= 0) {
        errorInfo.column = Math.trunc(data.error.column)
      }
      if (typeof data.error.kind === 'string' && VALID_ERROR_KINDS.has(data.error.kind)) {
        errorInfo.kind = data.error.kind as SandboxUiErrorInfo['kind']
      }
      return { ...base, type: 'error', error: errorInfo }
    }

    case 'sendPrompt': {
      if (typeof data.text !== 'string') return null
      const trimmed = data.text.trim()
      if (trimmed.length === 0 || trimmed.length > SANDBOX_UI_MAX_PROMPT_CHARS) {
        return null
      }
      if (data.requestId !== undefined) {
        if (typeof data.requestId !== 'string' || data.requestId.length === 0 || data.requestId.length > MAX_REQUEST_ID_CHARS) {
          return null
        }
        return { ...base, type: 'sendPrompt', text: trimmed, requestId: data.requestId }
      }
      return { ...base, type: 'sendPrompt', text: trimmed }
    }

    case 'openLink': {
      if (typeof data.url !== 'string' || !isAllowedExternalUrl(data.url)) {
        return null
      }
      return { ...base, type: 'openLink', url: data.url.trim() }
    }

    case 'copy': {
      if (typeof data.text !== 'string' || data.text.length > MAX_COPY_CHARS) {
        return null
      }
      return { ...base, type: 'copy', text: data.text }
    }

    case 'fullscreen': {
      if (typeof data.requested !== 'boolean') return null
      return { ...base, type: 'fullscreen', requested: data.requested }
    }

    case 'imageClick': {
      if (typeof data.src !== 'string' || !isAllowedImageSrc(data.src)) {
        return null
      }
      const src = data.src.trim()
      if (data.alt !== undefined) {
        if (typeof data.alt !== 'string') return null
        return { ...base, type: 'imageClick', src, alt: data.alt.slice(0, MAX_ALT_CHARS) }
      }
      return { ...base, type: 'imageClick', src }
    }

    case 'state': {
      if (typeof data.key !== 'string') return null
      const key = data.key.trim()
      if (key.length === 0 || key.length > MAX_STATE_KEY_CHARS || FORBIDDEN_STATE_KEYS.has(key)) {
        return null
      }
      if (data.value === undefined) return null
      let normalizedValue: unknown
      try {
        const serialized = JSON.stringify(data.value)
        if (typeof serialized !== 'string' || serialized.length > MAX_STATE_VALUE_JSON_CHARS) {
          return null
        }
        normalizedValue = JSON.parse(serialized)
      }
      catch {
        return null
      }
      return { ...base, type: 'state', key, value: normalizedValue }
    }

    default:
      return null
  }
}

export interface HeightOscillationGuardOptions {
  min?: number
  max?: number
  hysteresisPx?: number
  maxDirectionFlips?: number
  windowMs?: number
}

export interface HeightOscillationGuard {
  accept: (reportedHeight: number, nowMs?: number) => number | null
  reset: () => void
}

/**
 * Host-side bounded resize guard with hysteresis and an oscillation circuit-breaker.
 * Prevents ResizeObserver feedback loops from shaking the surrounding thread layout.
 */
export function createHeightOscillationGuard(
  opts?: HeightOscillationGuardOptions,
): HeightOscillationGuard {
  const min = opts?.min ?? SANDBOX_UI_MIN_HEIGHT
  const max = opts?.max ?? SANDBOX_UI_MAX_INLINE_HEIGHT
  const hysteresisPx = opts?.hysteresisPx ?? 2
  const maxDirectionFlips = opts?.maxDirectionFlips ?? 4
  const windowMs = opts?.windowMs ?? 1500

  let lastAccepted: number | null = null
  let lastDirection: -1 | 0 | 1 = 0
  let flipTimestamps: number[] = []
  let tripped = false

  return {
    accept(reportedHeight: number, nowMs: number = Date.now()): number | null {
      if (tripped) return null
      if (typeof reportedHeight !== 'number' || !Number.isFinite(reportedHeight) || reportedHeight <= 0) {
        return null
      }

      const clamped = Math.min(max, Math.max(min, Math.ceil(reportedHeight)))

      if (lastAccepted === null) {
        lastAccepted = clamped
        return clamped
      }

      const delta = clamped - lastAccepted
      if (Math.abs(delta) <= hysteresisPx) {
        return null
      }

      const direction: -1 | 1 = delta > 0 ? 1 : -1
      if (lastDirection !== 0 && direction !== lastDirection) {
        flipTimestamps = flipTimestamps.filter(ts => nowMs - ts <= windowMs)
        flipTimestamps.push(nowMs)
        if (flipTimestamps.length >= maxDirectionFlips) {
          tripped = true
          return null
        }
      }

      lastDirection = direction
      lastAccepted = clamped
      return clamped
    },

    reset(): void {
      lastAccepted = null
      lastDirection = 0
      flipTimestamps = []
      tripped = false
    },
  }
}
