import type {
  ImportDegradedReason,
  ImportedPluginCompatibility,
  ImportedQuicklink,
  ImportedSnippet,
  ImportWarning,
  RedactionSummary
} from '@talex-touch/utils/launcher-import'
import type { BoundedReadOptions } from './discovery'
import type {
  LauncherImportPluginRuntime,
  LauncherImportTargetWriter,
  TargetPluginFileHandle,
  WriteBatchOutcome
} from './target-writer'
import crypto from 'node:crypto'
import {
  buildImportedItemId,
  buildSourceFingerprint,
  containsSecret,
  DEFAULT_MAX_IMPORT_FILE_BYTES,
  DEFAULT_MAX_IMPORT_ITEMS,
  DEFAULT_PREVIEW_TTL_MS,
  isSensitiveFieldName,
  normalizeQueryPlaceholder,
  normalizeSingleLine,
  normalizeSnippetPlaceholders,
  normalizeTags,
  RedactionAccumulator,
  sanitizeSlug,
  sanitizeSnippetPayload,
  scrubUrlSecrets,
  sha256Hex,
  stripSensitiveObjectFields
} from '@talex-touch/utils/launcher-import'
import { gunzipBounded, readBoundedSourceTree } from './discovery'
import { createTuffPluginTargetWriter } from './target-writer'

export const RAYCAST_CONFIG_MAX_ALIASES = 512
export const RAYCAST_CONFIG_MAX_HOTKEYS = 256
export const RAYCAST_CONFIG_MAX_EXT_PREFS = 256
export const RAYCAST_CONFIG_MAX_WINDOW_LAYOUTS = 128

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export type RaycastConfigEncryptionStatus =
  | 'plaintext-json'
  | 'plaintext-gzip'
  | 'encrypted-binary'
  | 'encrypted-json-envelope'
  | 'malformed'

export interface RaycastConfigValidationIssue {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly path?: string
  readonly message: string
}

export interface ImportedRaycastAlias {
  readonly id: string
  readonly fingerprint: string
  readonly alias: string
  readonly targetType:
    | 'command'
    | 'extension'
    | 'quicklink'
    | 'application'
    | 'script'
    | 'window-layout'
  readonly targetId: string
  readonly targetTitle?: string
  readonly extensionName?: string
  readonly sourcePath?: string
}

export interface ImportedRaycastHotkey {
  readonly id: string
  readonly fingerprint: string
  readonly targetType:
    | 'command'
    | 'extension'
    | 'quicklink'
    | 'snippet'
    | 'window-layout'
    | 'system'
  readonly targetId: string
  readonly targetTitle?: string
  readonly rawHotkey: string
  readonly accelerator: string
  readonly modifiers: readonly string[]
  readonly key: string
  readonly conflictWarning?: string
  readonly sourcePath?: string
}

export interface ImportedRaycastExtensionPreferenceSet {
  readonly id: string
  readonly fingerprint: string
  readonly extensionName: string
  readonly commandName?: string
  readonly values: Readonly<Record<string, string | number | boolean>>
  readonly omittedSecretKeys: readonly string[]
  readonly sourcePath?: string
}

export type RaycastWindowPresetMapping =
  | 'left-half'
  | 'right-half'
  | 'top-half'
  | 'bottom-half'
  | 'maximize'
  | 'center'
  | 'two-column'
  | 'custom'

export interface RaycastWindowBoundsRatio {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ImportedRaycastWindowLayout {
  readonly id: string
  readonly fingerprint: string
  readonly name: string
  readonly presetMapping: RaycastWindowPresetMapping
  readonly bounds: RaycastWindowBoundsRatio
  readonly hotkey?: string
  readonly alias?: string
  readonly sourcePath?: string
}

export interface RaycastConfigPreviewCounts {
  readonly snippets: number
  readonly quicklinks: number
  readonly webSearches: number
  readonly aliases: number
  readonly hotkeys: number
  readonly extensionPreferences: number
  readonly windowLayouts: number
  readonly extensions: number
  readonly totalItems: number
  readonly redactedFields: number
  readonly skippedSecretItems: number
  readonly validationErrors: number
  readonly validationWarnings: number
}

export interface RaycastConfigPreviewReport {
  readonly previewId: string
  readonly sourcePath: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly status: 'ready' | 'degraded' | 'failed'
  readonly encryptionStatus: RaycastConfigEncryptionStatus
  readonly guidance: readonly string[]
  readonly schemaVersion?: string
  readonly raycastVersion?: string
  readonly degradedReasons: readonly ImportDegradedReason[]
  readonly validationIssues: readonly RaycastConfigValidationIssue[]
  readonly snippets: readonly ImportedSnippet[]
  readonly quicklinks: readonly ImportedQuicklink[]
  readonly aliases: readonly ImportedRaycastAlias[]
  readonly hotkeys: readonly ImportedRaycastHotkey[]
  readonly extensionPreferences: readonly ImportedRaycastExtensionPreferenceSet[]
  readonly windowLayouts: readonly ImportedRaycastWindowLayout[]
  readonly extensions: readonly ImportedPluginCompatibility[]
  readonly redaction: RedactionSummary
  readonly warnings: readonly ImportWarning[]
  readonly counts: RaycastConfigPreviewCounts
}

export type RaycastMergeStrategy = 'skip-existing' | 'merge-non-empty'

export interface RaycastDeepTargetWriter extends LauncherImportTargetWriter {
  writeAliases?: (
    items: readonly ImportedRaycastAlias[],
    strategy: RaycastMergeStrategy
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writeHotkeys?: (
    items: readonly ImportedRaycastHotkey[],
    strategy: RaycastMergeStrategy
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writeExtensionPreferences?: (
    items: readonly ImportedRaycastExtensionPreferenceSet[],
    strategy: RaycastMergeStrategy
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writeWindowLayouts?: (
    items: readonly ImportedRaycastWindowLayout[],
    strategy: RaycastMergeStrategy
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
}

export interface ApplyRaycastConfigResult {
  readonly success: boolean
  readonly previewId: string
  readonly mergeStrategy: RaycastMergeStrategy
  readonly applied: {
    readonly snippets: number
    readonly quicklinks: number
    readonly webSearches: number
    readonly aliases: number
    readonly hotkeys: number
    readonly extensionPreferences: number
    readonly windowLayouts: number
  }
  readonly skipped: {
    readonly duplicates: number
    readonly unselected: number
    readonly invalidOrCapacity: number
    readonly sensitiveBlocked: number
  }
  readonly errors: readonly {
    readonly code: string
    readonly message: string
    readonly itemId?: string
  }[]
  readonly warnings: readonly ImportWarning[]
}

const ENCRYPTED_RAYCONFIG_GUIDANCE: readonly string[] = Object.freeze([
  'This .rayconfig backup is encrypted with a password. Tuff will never attempt to crack passwords or read macOS Keychain.',
  'In Raycast, open Settings -> Advanced -> Export Settings & Data, leave the Password field blank, and export an unencrypted .rayconfig file.',
  'Re-run Tuff Raycast import on the unencrypted .rayconfig file. Secret API keys and passwords will still be scrubbed automatically and can be re-entered in Tuff Plugin Preferences.'
])

const MODIFIER_CANONICAL_MAP: Readonly<Record<string, string>> = Object.freeze({
  cmd: 'CommandOrControl',
  command: 'CommandOrControl',
  meta: 'CommandOrControl',
  super: 'CommandOrControl',
  '⌘': 'CommandOrControl',
  ctrl: 'Control',
  control: 'Control',
  '⌃': 'Control',
  opt: 'Alt',
  option: 'Alt',
  alt: 'Alt',
  '⌥': 'Alt',
  shift: 'Shift',
  '⇧': 'Shift'
})

const RESERVED_SYSTEM_ACCELERATORS = new Set([
  'Alt+Space',
  'CommandOrControl+Space',
  'CommandOrControl+Q',
  'CommandOrControl+Tab',
  'CommandOrControl+W'
])

const MODIFIER_ORDER = ['CommandOrControl', 'Control', 'Alt', 'Shift'] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null ? (value as Record<string, unknown>) : null
}

function isGzipBytes(bytes: Uint8Array | undefined): boolean {
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
}

function looksBinaryOrEncryptedBytes(bytes: Uint8Array | undefined, text: string): boolean {
  if (bytes && bytes.length >= 4) {
    let nonPrintable = 0
    const sampleLen = Math.min(bytes.length, 256)
    for (let i = 0; i < sampleLen; i += 1) {
      const b = bytes[i]!
      if (b === 0x00 || b < 0x09 || (b > 0x0d && b < 0x20)) {
        nonPrintable += 1
      }
    }
    if (nonPrintable / sampleLen > 0.1) return true
  }
  const trimmed = text.trim()
  if (trimmed.length > 0 && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    if (/^[A-Za-z0-9+/=\s_-]{32,}$/.test(trimmed)) return true
  }
  return false
}

function isEncryptedEnvelopeObject(record: Record<string, unknown>): boolean {
  if (record.encrypted === true) return true
  const hasCipherMeta =
    typeof record.cipher === 'string' ||
    typeof record.ciphertext === 'string' ||
    typeof record.encryptedData === 'string' ||
    (typeof record.iv === 'string' && typeof record.salt === 'string')
  const hasPlaintextPayload =
    Array.isArray(record.snippets) ||
    Array.isArray(record.quicklinks) ||
    Array.isArray(record.extensions) ||
    asRecord(record.data) !== null ||
    asRecord(record.aliases) !== null ||
    Array.isArray(record.aliases) ||
    Array.isArray(record.hotkeys) ||
    asRecord(record.hotkeys) !== null
  return hasCipherMeta && !hasPlaintextPayload
}

function buildDeepFingerprint(category: string, parts: readonly (string | undefined)[]): string {
  const canonical = [
    'raycast-deep',
    category,
    ...parts.map((p) =>
      String(p ?? '')
        .trim()
        .toLowerCase()
    )
  ].join('\u001f')
  return `launcher:raycast:${category}:${sha256Hex(canonical).slice(0, 24)}`
}

function buildDeepId(prefix: string, fingerprint: string): string {
  const hash = fingerprint.split(':').pop() ?? sha256Hex(fingerprint).slice(0, 16)
  return `rc-${prefix}-${hash.slice(0, 16)}`
}

function normalizeRaycastSnippetPlaceholders(content: string): string {
  return normalizeSnippetPlaceholders(content)
    .replace(/\{cursor\}/gi, '{{cursor}}')
    .replace(/\{date(?:\s+[^}]*)?\}/gi, '{{date}}')
    .replace(/\{time(?:\s+[^}]*)?\}/gi, '{{time}}')
    .replace(/\{uuid\}/gi, '{{uuid}}')
}

function normalizeKeyToken(rawKey: string): string | null {
  const trimmed = rawKey.trim()
  if (!trimmed || trimmed.length > 24) return null
  const upper = trimmed.toUpperCase()
  const specialMap: Record<string, string> = {
    SPACE: 'Space',
    ' ': 'Space',
    RETURN: 'Return',
    ENTER: 'Return',
    '↩': 'Return',
    TAB: 'Tab',
    '⇥': 'Tab',
    ESC: 'Escape',
    ESCAPE: 'Escape',
    '⎋': 'Escape',
    BACKSPACE: 'Backspace',
    DELETE: 'Delete',
    UP: 'Up',
    DOWN: 'Down',
    LEFT: 'Left',
    RIGHT: 'Right',
    HOME: 'Home',
    END: 'End',
    PAGEUP: 'PageUp',
    PAGEDOWN: 'PageDown'
  }
  if (specialMap[upper]) return specialMap[upper]
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(upper)) return upper
  if (/^[A-Z0-9]$/.test(upper)) return upper
  if (/^[\[\]\\;',./`\-=]$/.test(trimmed)) return trimmed
  return null
}

/**
 * Normalizes Raycast hotkey representations (`"Command-Shift-K"`, `"⌘⌥Space"`,
 * `{ modifiers: ["cmd", "shift"], key: "k" }`) into canonical Electron/Tuff accelerators.
 */
export function normalizeRaycastHotkey(raw: unknown): {
  readonly rawHotkey: string
  readonly accelerator: string
  readonly modifiers: readonly string[]
  readonly key: string
  readonly conflictWarning?: string
} | null {
  const modifiers = new Set<string>()
  let keyToken: string | null = null
  let rawHotkey = ''

  if (typeof raw === 'string') {
    rawHotkey = normalizeSingleLine(raw, 64)
    if (!rawHotkey) return null

    // Handle macOS glyph notation e.g. "⌘⇧K" or "⌥Space"
    let working = rawHotkey
    for (const glyph of ['⌘', '⌃', '⌥', '⇧'] as const) {
      if (working.includes(glyph)) {
        modifiers.add(MODIFIER_CANONICAL_MAP[glyph]!)
        working = working.replaceAll(glyph, '')
      }
    }

    if (modifiers.size > 0 && working.trim().length > 0 && !/[+-]/.test(working)) {
      keyToken = normalizeKeyToken(working)
    } else {
      const tokens = working
        .split(/[+\-\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
      for (const token of tokens) {
        const mod = MODIFIER_CANONICAL_MAP[token.toLowerCase()]
        if (mod) {
          modifiers.add(mod)
        } else {
          keyToken = normalizeKeyToken(token)
        }
      }
    }
  } else {
    const rec = asRecord(raw)
    if (!rec) return null
    const rawMods = Array.isArray(rec.modifiers) ? rec.modifiers : []
    for (const m of rawMods) {
      const mod =
        MODIFIER_CANONICAL_MAP[
          String(m ?? '')
            .trim()
            .toLowerCase()
        ]
      if (mod) modifiers.add(mod)
    }
    const rawKey = rec.key ?? rec.keyEquivalent ?? rec.character
    if (typeof rawKey === 'string') {
      keyToken = normalizeKeyToken(rawKey)
    }
    rawHotkey = `${Array.from(modifiers).join('+')}${keyToken ? `+${keyToken}` : ''}`
  }

  // Global hotkeys MUST include at least one modifier key
  if (modifiers.size === 0 || !keyToken) return null

  const orderedMods = MODIFIER_ORDER.filter((m) => modifiers.has(m))
  const accelerator = [...orderedMods, keyToken].join('+')
  const conflictWarning = RESERVED_SYSTEM_ACCELERATORS.has(accelerator)
    ? `Accelerator "${accelerator}" may conflict with an OS or CoreBox system shortcut`
    : undefined

  return {
    rawHotkey,
    accelerator,
    modifiers: orderedMods,
    key: keyToken,
    ...(conflictWarning ? { conflictWarning } : {})
  }
}

function classifyWindowPreset(
  bounds: RaycastWindowBoundsRatio,
  rawName: string
): RaycastWindowPresetMapping {
  const approx = (a: number, b: number): boolean => Math.abs(a - b) <= 0.03
  if (
    approx(bounds.x, 0) &&
    approx(bounds.y, 0) &&
    approx(bounds.width, 0.5) &&
    approx(bounds.height, 1)
  ) {
    return 'left-half'
  }
  if (
    approx(bounds.x, 0.5) &&
    approx(bounds.y, 0) &&
    approx(bounds.width, 0.5) &&
    approx(bounds.height, 1)
  ) {
    return 'right-half'
  }
  if (
    approx(bounds.x, 0) &&
    approx(bounds.y, 0) &&
    approx(bounds.width, 1) &&
    approx(bounds.height, 0.5)
  ) {
    return 'top-half'
  }
  if (
    approx(bounds.x, 0) &&
    approx(bounds.y, 0.5) &&
    approx(bounds.width, 1) &&
    approx(bounds.height, 0.5)
  ) {
    return 'bottom-half'
  }
  if (
    approx(bounds.x, 0) &&
    approx(bounds.y, 0) &&
    approx(bounds.width, 1) &&
    approx(bounds.height, 1)
  ) {
    return 'maximize'
  }
  const lower = rawName.toLowerCase()
  if (lower.includes('center')) return 'center'
  if (lower.includes('two-column') || lower.includes('split')) return 'two-column'
  return 'custom'
}

function parseWindowBounds(raw: Record<string, unknown>): RaycastWindowBoundsRatio | null {
  const boundsObj = asRecord(raw.bounds) ?? asRecord(raw.frame) ?? asRecord(raw.rect) ?? raw
  const posObj = asRecord(raw.position)
  const sizeObj = asRecord(raw.size)

  const readRatio = (val: unknown): number | null => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      // Allow 0..1 ratios OR 0..100 percentages
      if (val >= 0 && val <= 1) return val
      if (val > 1 && val <= 100) return val / 100
      return null
    }
    if (typeof val === 'string' && /^\s*\d+(?:\.\d+)?%\s*$/.test(val)) {
      const pct = Number.parseFloat(val)
      return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : null
    }
    return null
  }

  const x = readRatio(boundsObj.x ?? posObj?.x)
  const y = readRatio(boundsObj.y ?? posObj?.y)
  const width = readRatio(boundsObj.width ?? sizeObj?.width)
  const height = readRatio(boundsObj.height ?? sizeObj?.height)

  if (x === null || y === null || width === null || height === null) {
    // Support named preset strings when no explicit numeric coordinates exist
    const preset = String(raw.preset ?? raw.position ?? '')
      .trim()
      .toLowerCase()
    if (preset === 'left-half' || preset === 'left') return { x: 0, y: 0, width: 0.5, height: 1 }
    if (preset === 'right-half' || preset === 'right')
      return { x: 0.5, y: 0, width: 0.5, height: 1 }
    if (preset === 'top-half' || preset === 'top') return { x: 0, y: 0, width: 1, height: 0.5 }
    if (preset === 'bottom-half' || preset === 'bottom')
      return { x: 0, y: 0.5, width: 1, height: 0.5 }
    if (preset === 'maximize' || preset === 'full') return { x: 0, y: 0, width: 1, height: 1 }
    if (preset === 'center') return { x: 0.15, y: 0.1, width: 0.7, height: 0.8 }
    return null
  }

  if (width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001) {
    return null
  }

  return {
    x: Math.round(x * 1000) / 1000,
    y: Math.round(y * 1000) / 1000,
    width: Math.round(width * 1000) / 1000,
    height: Math.round(height * 1000) / 1000
  }
}

interface ParsedDeepPayload {
  schemaVersion?: string
  raycastVersion?: string
  snippets: ImportedSnippet[]
  quicklinks: ImportedQuicklink[]
  aliases: ImportedRaycastAlias[]
  hotkeys: ImportedRaycastHotkey[]
  extensionPreferences: ImportedRaycastExtensionPreferenceSet[]
  windowLayouts: ImportedRaycastWindowLayout[]
  extensions: ImportedPluginCompatibility[]
  validationIssues: RaycastConfigValidationIssue[]
  warnings: ImportWarning[]
  redaction: RedactionSummary
}

/**
 * Pure parser and schema validator for an unencrypted Raycast `.rayconfig` JSON object.
 * Extracts snippets, quicklinks/web-searches, aliases, custom hotkeys, non-secret extension
 * preferences, custom window layouts, and extensions inventory with two-layer secret scrubbing.
 */
export function parseDeepRaycastConfigPayload(
  rawObj: unknown,
  sourcePath: string,
  maxItems = DEFAULT_MAX_IMPORT_ITEMS
): ParsedDeepPayload {
  const redaction = new RedactionAccumulator()
  const validationIssues: RaycastConfigValidationIssue[] = []
  const warnings: ImportWarning[] = []
  const snippets: ImportedSnippet[] = []
  const quicklinks: ImportedQuicklink[] = []
  const aliases: ImportedRaycastAlias[] = []
  const hotkeys: ImportedRaycastHotkey[] = []
  const extensionPreferences: ImportedRaycastExtensionPreferenceSet[] = []
  const windowLayouts: ImportedRaycastWindowLayout[] = []
  const extensions: ImportedPluginCompatibility[] = []

  const seenFingerprints = new Set<string>()
  let totalItems = 0

  const root = asRecord(rawObj)
  if (!root) {
    validationIssues.push({
      severity: 'error',
      code: 'malformed-rayconfig-root',
      message: 'Raycast config root must be a JSON object'
    })
    return {
      snippets,
      quicklinks,
      aliases,
      hotkeys,
      extensionPreferences,
      windowLayouts,
      extensions,
      validationIssues,
      warnings,
      redaction: redaction.toSummary()
    }
  }

  const schemaVersion =
    typeof root.exportVersion === 'string' || typeof root.exportVersion === 'number'
      ? String(root.exportVersion)
      : typeof root.schemaVersion === 'string' || typeof root.schemaVersion === 'number'
        ? String(root.schemaVersion)
        : undefined
  const raycastVersion =
    typeof root.raycastVersion === 'string'
      ? normalizeSingleLine(root.raycastVersion, 32)
      : typeof root.version === 'string'
        ? normalizeSingleLine(root.version, 32)
        : undefined

  // Track omitted secret preference keys before generic object field stripping
  const rawContainer = asRecord(root.data) ?? root
  const omittedSecretKeysByExt = new Map<string, Set<string>>()
  const collectSecretPrefKeys = (scopeKey: string, prefsRaw: unknown): void => {
    const prefRec = asRecord(prefsRaw)
    if (!prefRec) return
    for (const [k, v] of Object.entries(prefRec)) {
      if (FORBIDDEN_KEYS.has(k)) continue
      if (isSensitiveFieldName(k) || (typeof v === 'string' && containsSecret(v))) {
        let set = omittedSecretKeysByExt.get(scopeKey)
        if (!set) {
          set = new Set()
          omittedSecretKeysByExt.set(scopeKey, set)
        }
        set.add(k)
      }
    }
  }

  const rawExtPrefsRoot = asRecord(rawContainer.extensionPreferences ?? rawContainer.preferences)
  if (rawExtPrefsRoot) {
    for (const [extKey, val] of Object.entries(rawExtPrefsRoot)) {
      if (!FORBIDDEN_KEYS.has(extKey)) collectSecretPrefKeys(extKey, val)
    }
  }
  if (Array.isArray(rawContainer.extensions)) {
    for (const ext of rawContainer.extensions) {
      const rec = asRecord(ext)
      if (!rec) continue
      const extSlug = normalizeSingleLine(rec.name ?? rec.id ?? rec.title, 80)
      if (!extSlug) continue
      if (rec.preferences) collectSecretPrefKeys(extSlug, rec.preferences)
      if (Array.isArray(rec.commands)) {
        for (const cmd of rec.commands) {
          const cmdRec = asRecord(cmd)
          if (!cmdRec?.preferences) continue
          const cmdSlug = normalizeSingleLine(cmdRec.name ?? cmdRec.id ?? cmdRec.title, 64)
          if (cmdSlug) collectSecretPrefKeys(`${extSlug}/${cmdSlug}`, cmdRec.preferences)
        }
      }
    }
  }

  // Strip sensitive object fields across the entire tree
  const cleanedRoot = stripSensitiveObjectFields(root, redaction)
  const container = asRecord(cleanedRoot.data) ?? cleanedRoot

  const addAlias = (input: {
    alias: string
    targetType: ImportedRaycastAlias['targetType']
    targetId: string
    targetTitle?: string
    extensionName?: string
  }): void => {
    if (aliases.length >= RAYCAST_CONFIG_MAX_ALIASES || totalItems >= maxItems) return
    const cleanAlias = normalizeSingleLine(input.alias, 48)
    const cleanTargetId = normalizeSingleLine(input.targetId, 128)
    if (!cleanAlias || !cleanTargetId || containsSecret(cleanAlias)) return
    const fingerprint = buildDeepFingerprint('alias', [input.targetType, cleanTargetId, cleanAlias])
    if (seenFingerprints.has(fingerprint)) return
    seenFingerprints.add(fingerprint)
    totalItems += 1
    aliases.push({
      id: buildDeepId('alias', fingerprint),
      fingerprint,
      alias: cleanAlias,
      targetType: input.targetType,
      targetId: cleanTargetId,
      ...(input.targetTitle ? { targetTitle: normalizeSingleLine(input.targetTitle, 120) } : {}),
      ...(input.extensionName
        ? { extensionName: normalizeSingleLine(input.extensionName, 80) }
        : {}),
      sourcePath
    })
  }

  const addHotkey = (input: {
    rawHotkey: unknown
    targetType: ImportedRaycastHotkey['targetType']
    targetId: string
    targetTitle?: string
    fieldPath: string
  }): void => {
    if (hotkeys.length >= RAYCAST_CONFIG_MAX_HOTKEYS || totalItems >= maxItems) return
    const cleanTargetId = normalizeSingleLine(input.targetId, 128)
    if (!cleanTargetId) return
    const normalized = normalizeRaycastHotkey(input.rawHotkey)
    if (!normalized) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-hotkey',
        path: input.fieldPath,
        message: `Skipped invalid or modifier-less hotkey for "${cleanTargetId}"`
      })
      return
    }
    const fingerprint = buildDeepFingerprint('hotkey', [
      input.targetType,
      cleanTargetId,
      normalized.accelerator
    ])
    if (seenFingerprints.has(fingerprint)) return
    seenFingerprints.add(fingerprint)
    totalItems += 1
    hotkeys.push({
      id: buildDeepId('hk', fingerprint),
      fingerprint,
      targetType: input.targetType,
      targetId: cleanTargetId,
      ...(input.targetTitle ? { targetTitle: normalizeSingleLine(input.targetTitle, 120) } : {}),
      rawHotkey: normalized.rawHotkey,
      accelerator: normalized.accelerator,
      modifiers: normalized.modifiers,
      key: normalized.key,
      ...(normalized.conflictWarning ? { conflictWarning: normalized.conflictWarning } : {}),
      sourcePath
    })
    if (normalized.conflictWarning) {
      warnings.push({
        code: 'hotkey-system-conflict',
        message: normalized.conflictWarning,
        sourcePath
      })
    }
  }

  const addExtPreferenceSet = (
    extensionName: string,
    commandName: string | undefined,
    rawPrefs: unknown,
    fieldPath: string
  ): void => {
    if (extensionPreferences.length >= RAYCAST_CONFIG_MAX_EXT_PREFS || totalItems >= maxItems)
      return
    const rec = asRecord(rawPrefs)
    if (!rec) return
    const cleanExt = normalizeSingleLine(extensionName, 80)
    const cleanCmd = commandName ? normalizeSingleLine(commandName, 64) : undefined
    if (!cleanExt) return

    const scopeKey = cleanCmd ? `${cleanExt}/${cleanCmd}` : cleanExt
    const omitted = new Set<string>(omittedSecretKeysByExt.get(scopeKey) ?? [])
    const safeValues: Record<string, string | number | boolean> = {}

    for (const [key, val] of Object.entries(rec)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      const cleanKey = normalizeSingleLine(key, 64)
      if (!cleanKey) continue
      if (isSensitiveFieldName(cleanKey)) {
        omitted.add(cleanKey)
        redaction.recordField(['sensitive-preference-key'])
        continue
      }
      if (typeof val === 'boolean') {
        safeValues[cleanKey] = val
      } else if (typeof val === 'number' && Number.isFinite(val)) {
        safeValues[cleanKey] = val
      } else if (typeof val === 'string') {
        if (containsSecret(val)) {
          omitted.add(cleanKey)
          redaction.recordField(['sensitive-preference-value'])
          continue
        }
        safeValues[cleanKey] = val.slice(0, 1024)
      } else {
        validationIssues.push({
          severity: 'warning',
          code: 'unsupported-preference-value',
          path: `${fieldPath}.${cleanKey}`,
          message: `Skipped non-primitive preference "${cleanKey}" on ${scopeKey}`
        })
      }
    }

    if (omitted.size > 0) {
      warnings.push({
        code: 'extension-preference-secrets-omitted',
        message: `Omitted ${omitted.size} secret preference(s) (${Array.from(omitted).sort().join(', ')}) for "${scopeKey}"; re-enter them in Tuff Plugin Preferences`,
        sourcePath
      })
    }

    if (Object.keys(safeValues).length === 0 && omitted.size === 0) return

    const canonicalEntries = Object.keys(safeValues)
      .sort()
      .map((k) => [k, safeValues[k]])
    const fingerprint = buildDeepFingerprint('ext-pref', [
      cleanExt,
      cleanCmd,
      JSON.stringify(canonicalEntries)
    ])
    if (seenFingerprints.has(fingerprint)) return
    seenFingerprints.add(fingerprint)
    totalItems += 1

    extensionPreferences.push({
      id: buildDeepId('pref', fingerprint),
      fingerprint,
      extensionName: cleanExt,
      ...(cleanCmd ? { commandName: cleanCmd } : {}),
      values: safeValues,
      omittedSecretKeys: Array.from(omitted).sort(),
      sourcePath
    })
  }

  // 1. Snippets (`snippets` or `textSnippets`)
  const rawSnippets = [
    ...(Array.isArray(container.snippets) ? container.snippets : []),
    ...(Array.isArray(container.textSnippets) ? container.textSnippets : [])
  ]
  for (let i = 0; i < rawSnippets.length && totalItems < maxItems; i += 1) {
    const rec = asRecord(rawSnippets[i])
    if (!rec) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-snippet-entry',
        path: `snippets[${i}]`,
        message: `Skipped malformed snippet entry at index ${i}`
      })
      continue
    }
    const rawTitle = normalizeSingleLine(rec.name ?? rec.title, 120) || 'Untitled Snippet'
    const rawContent = String(rec.text ?? rec.content ?? rec.snippet ?? '')
    if (!rawContent.trim()) continue

    const sanitized = sanitizeSnippetPayload(rawTitle, rawContent)
    if (sanitized.action === 'skip') {
      redaction.recordSkippedItem(sanitized.matchedRules)
      warnings.push({
        code: 'secret-snippet-skipped',
        message: `Skipped sensitive snippet "${sanitized.title}" during .rayconfig import`,
        sourcePath
      })
      continue
    }
    if (sanitized.redacted) {
      redaction.recordField(sanitized.matchedRules)
    }

    const content = normalizeRaycastSnippetPlaceholders(sanitized.content)
    const keyword = normalizeSingleLine(rec.keyword ?? rec.alias, 48) || undefined
    const collection = normalizeSingleLine(rec.collection ?? rec.folder, 64) || undefined
    const fingerprint = buildSourceFingerprint('raycast', 'snippet', [
      sanitized.title,
      keyword,
      content
    ])
    if (seenFingerprints.has(fingerprint)) continue
    seenFingerprints.add(fingerprint)
    totalItems += 1

    snippets.push({
      id: buildImportedItemId('raycast', 'sn', fingerprint),
      fingerprint,
      sourceId: 'raycast',
      title: sanitized.title,
      content,
      ...(keyword ? { keyword } : {}),
      ...(collection ? { collection } : {}),
      type: content.includes('{{') ? 'template' : 'text',
      language: 'plaintext',
      tags: normalizeTags([
        ...(Array.isArray(rec.tags) ? rec.tags : []),
        ...(collection ? [collection] : [])
      ]),
      sourcePath,
      ...(sanitized.redacted ? { hadRedactedSecrets: true } : {})
    })

    if (rec.hotkey) {
      addHotkey({
        rawHotkey: rec.hotkey,
        targetType: 'snippet',
        targetId: fingerprint,
        targetTitle: sanitized.title,
        fieldPath: `snippets[${i}].hotkey`
      })
    }
  }

  // 2. Quicklinks (`quicklinks`)
  const rawQuicklinks = Array.isArray(container.quicklinks) ? container.quicklinks : []
  for (let i = 0; i < rawQuicklinks.length && totalItems < maxItems; i += 1) {
    const rec = asRecord(rawQuicklinks[i])
    if (!rec) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-quicklink-entry',
        path: `quicklinks[${i}]`,
        message: `Skipped malformed quicklink entry at index ${i}`
      })
      continue
    }
    const rawUrl = String(rec.link ?? rec.url ?? '').trim()
    if (!rawUrl) continue
    const normalizedQuery = normalizeQueryPlaceholder(rawUrl)
    const scrubbed = scrubUrlSecrets(normalizedQuery.url)
    if (!scrubbed.url) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-quicklink-url',
        path: `quicklinks[${i}].link`,
        message: `Skipped quicklink with unsupported or malformed URL`
      })
      continue
    }
    if (scrubbed.redactedParamCount > 0) {
      redaction.recordUrlParams(scrubbed.redactedParamCount, scrubbed.matchedRules)
    }
    if (scrubbed.hadCredentials || scrubbed.hadTextSecrets) {
      redaction.recordField(scrubbed.matchedRules)
    }

    const title = normalizeSingleLine(rec.name ?? rec.title, 120) || scrubbed.url
    const keyword = normalizeSingleLine(rec.alias ?? rec.keyword, 48) || undefined
    const subtitle = normalizeSingleLine(rec.openWith ?? rec.subtitle, 120) || undefined
    const kind: 'quicklink' | 'web-search' = normalizedQuery.hasQueryPlaceholder
      ? 'web-search'
      : 'quicklink'
    const fingerprint = buildSourceFingerprint('raycast', kind, [scrubbed.url, title, keyword])
    if (seenFingerprints.has(fingerprint)) continue
    seenFingerprints.add(fingerprint)
    totalItems += 1

    quicklinks.push({
      id: buildImportedItemId('raycast', kind === 'web-search' ? 'ws' : 'ql', fingerprint),
      fingerprint,
      sourceId: 'raycast',
      kind,
      title,
      url: scrubbed.url,
      ...(keyword ? { keyword } : {}),
      ...(subtitle ? { subtitle } : {}),
      tags: normalizeTags(Array.isArray(rec.tags) ? rec.tags : []),
      sourcePath,
      ...(scrubbed.redactedParamCount > 0 || scrubbed.hadCredentials || scrubbed.hadTextSecrets
        ? { hadRedactedSecrets: true }
        : {})
    })

    if (keyword) {
      addAlias({
        alias: keyword,
        targetType: 'quicklink',
        targetId: fingerprint,
        targetTitle: title
      })
    }
    if (rec.hotkey) {
      addHotkey({
        rawHotkey: rec.hotkey,
        targetType: 'quicklink',
        targetId: fingerprint,
        targetTitle: title,
        fieldPath: `quicklinks[${i}].hotkey`
      })
    }
  }

  // 3. Top-level Aliases (`aliases` or `commandAliases` — supports both array and map shapes)
  const rawAliases = container.aliases ?? container.commandAliases
  if (Array.isArray(rawAliases)) {
    for (let i = 0; i < rawAliases.length; i += 1) {
      const rec = asRecord(rawAliases[i])
      if (!rec) continue
      const alias = normalizeSingleLine(rec.alias ?? rec.keyword, 48)
      const targetId = normalizeSingleLine(
        rec.command ?? rec.target ?? rec.id ?? rec.extension,
        128
      )
      if (!alias || !targetId) continue
      const rawType = String(rec.type ?? rec.targetType ?? 'command').toLowerCase()
      const targetType: ImportedRaycastAlias['targetType'] =
        rawType === 'extension' ||
        rawType === 'quicklink' ||
        rawType === 'application' ||
        rawType === 'script' ||
        rawType === 'window-layout'
          ? rawType
          : 'command'
      addAlias({
        alias,
        targetType,
        targetId,
        targetTitle: normalizeSingleLine(rec.title ?? rec.name, 120) || undefined,
        extensionName: normalizeSingleLine(rec.extension ?? rec.extensionName, 80) || undefined
      })
    }
  } else {
    const aliasMap = asRecord(rawAliases)
    if (aliasMap) {
      for (const [targetKey, aliasVal] of Object.entries(aliasMap)) {
        if (FORBIDDEN_KEYS.has(targetKey) || typeof aliasVal !== 'string') continue
        addAlias({
          alias: aliasVal,
          targetType: targetKey.includes('/') ? 'command' : 'extension',
          targetId: targetKey
        })
      }
    }
  }

  // 4. Top-level Hotkeys (`hotkeys`, `shortcuts`, `keybindings` — supports both array and map shapes)
  const rawHotkeys = container.hotkeys ?? container.shortcuts ?? container.keybindings
  if (Array.isArray(rawHotkeys)) {
    for (let i = 0; i < rawHotkeys.length; i += 1) {
      const rec = asRecord(rawHotkeys[i])
      if (!rec) continue
      const targetId = normalizeSingleLine(rec.command ?? rec.target ?? rec.id ?? rec.name, 128)
      const hk = rec.hotkey ?? rec.shortcut ?? rec.accelerator ?? (rec.modifiers ? rec : undefined)
      if (!targetId || !hk) continue
      const rawType = String(rec.type ?? rec.targetType ?? 'command').toLowerCase()
      const targetType: ImportedRaycastHotkey['targetType'] =
        rawType === 'extension' ||
        rawType === 'quicklink' ||
        rawType === 'snippet' ||
        rawType === 'window-layout' ||
        rawType === 'system'
          ? rawType
          : 'command'
      addHotkey({
        rawHotkey: hk,
        targetType,
        targetId,
        targetTitle: normalizeSingleLine(rec.title ?? rec.name, 120) || undefined,
        fieldPath: `hotkeys[${i}]`
      })
    }
  } else {
    const hotkeyMap = asRecord(rawHotkeys)
    if (hotkeyMap) {
      for (const [targetKey, hkVal] of Object.entries(hotkeyMap)) {
        if (FORBIDDEN_KEYS.has(targetKey)) continue
        addHotkey({
          rawHotkey: hkVal,
          targetType: 'command',
          targetId: targetKey,
          fieldPath: `hotkeys.${targetKey}`
        })
      }
    }
  }

  // 5. Top-level Extension Preferences (`extensionPreferences` or `preferences`)
  const extPrefsContainer = asRecord(container.extensionPreferences ?? container.preferences)
  if (extPrefsContainer) {
    for (const [extKey, prefVal] of Object.entries(extPrefsContainer)) {
      if (FORBIDDEN_KEYS.has(extKey)) continue
      const slashIdx = extKey.indexOf('/')
      const extName = slashIdx > 0 ? extKey.slice(0, slashIdx) : extKey
      const cmdName = slashIdx > 0 ? extKey.slice(slashIdx + 1) : undefined
      addExtPreferenceSet(extName, cmdName, prefVal, `extensionPreferences.${extKey}`)
    }
  }

  // 6. Extensions inventory + embedded aliases / hotkeys / preferences
  const rawExtensions = Array.isArray(container.extensions) ? container.extensions : []
  for (let i = 0; i < rawExtensions.length && totalItems < maxItems; i += 1) {
    const rec = asRecord(rawExtensions[i])
    if (!rec) continue
    const name = normalizeSingleLine(rec.title ?? rec.name, 120) || `Raycast Extension ${i + 1}`
    const extSlug = normalizeSingleLine(rec.name ?? rec.id ?? name, 120)
    const author = normalizeSingleLine(rec.author ?? rec.owner, 80) || 'unknown'
    const version = normalizeSingleLine(rec.version, 32) || '1.0.0'
    const description = normalizeSingleLine(rec.description, 240)

    if (rec.preferences) {
      addExtPreferenceSet(extSlug, undefined, rec.preferences, `extensions[${i}].preferences`)
    }
    if (rec.alias) {
      addAlias({
        alias: String(rec.alias),
        targetType: 'extension',
        targetId: extSlug,
        targetTitle: name,
        extensionName: extSlug
      })
    }
    if (rec.hotkey) {
      addHotkey({
        rawHotkey: rec.hotkey,
        targetType: 'extension',
        targetId: extSlug,
        targetTitle: name,
        fieldPath: `extensions[${i}].hotkey`
      })
    }

    const rawCommands = Array.isArray(rec.commands) ? rec.commands : []
    const features: ImportedPluginCompatibility['tuffManifestSkeleton']['features'] = []
    let hasSwift = false

    for (let j = 0; j < rawCommands.length && features.length < 32; j += 1) {
      const cmd = asRecord(rawCommands[j])
      if (!cmd) continue
      const cmdSlug = sanitizeSlug(
        String(cmd.name ?? cmd.title ?? `cmd-${j + 1}`),
        `cmd-${j + 1}`,
        40
      )
      const cmdTitle = normalizeSingleLine(cmd.title ?? cmd.name, 64) || cmdSlug
      if (cmd.language === 'swift' || String(cmd.mode ?? '').toLowerCase() === 'swift') {
        hasSwift = true
      }
      if (cmd.alias) {
        addAlias({
          alias: String(cmd.alias),
          targetType: 'command',
          targetId: `${extSlug}/${cmdSlug}`,
          targetTitle: cmdTitle,
          extensionName: extSlug
        })
      }
      if (cmd.hotkey) {
        addHotkey({
          rawHotkey: cmd.hotkey,
          targetType: 'command',
          targetId: `${extSlug}/${cmdSlug}`,
          targetTitle: cmdTitle,
          fieldPath: `extensions[${i}].commands[${j}].hotkey`
        })
      }
      if (cmd.preferences) {
        addExtPreferenceSet(
          extSlug,
          cmdSlug,
          cmd.preferences,
          `extensions[${i}].commands[${j}].preferences`
        )
      }
      features.push({
        id: cmdSlug,
        name: cmdTitle,
        desc: normalizeSingleLine(cmd.description ?? cmdTitle, 160),
        keywords: normalizeTags(
          [cmdTitle, cmd.alias, ...(Array.isArray(cmd.keywords) ? cmd.keywords : [])],
          12
        ),
        commands: [{ type: 'over', value: [cmdSlug] }]
      })
    }

    const fingerprint = buildSourceFingerprint('raycast', 'plugin', [extSlug, version])
    if (!seenFingerprints.has(fingerprint)) {
      seenFingerprints.add(fingerprint)
      totalItems += 1
      extensions.push({
        id: buildImportedItemId('raycast', 'pl', fingerprint),
        fingerprint,
        sourceId: 'raycast',
        name,
        sourceIdentifier: extSlug,
        version,
        description,
        author,
        compatibility: hasSwift ? 'unsupported-native' : 'needs-adapter',
        keywords: normalizeTags([name, extSlug], 16),
        reasons: hasSwift ? ['macos-swift-extension'] : ['raycast-compat-bridge-eligible'],
        warnings: hasSwift
          ? ['Swift-native Raycast extension is unsupported in Tuff sandbox']
          : ['Supported via Tuff Raycast Compatibility Bridge'],
        detectedApis: ['@raycast/api'],
        installHint: { ecosystem: 'raycast-extension', packageName: `${author}/${extSlug}` },
        tuffManifestSkeleton: {
          id: `raycast.${sanitizeSlug(extSlug)}`,
          name,
          version,
          sdkapi: 261130,
          description,
          author,
          main: 'index.js',
          activationKeywords: normalizeTags([extSlug, name], 8),
          features
        },
        sourcePath
      })
    }
  }

  // 7. Window Layouts (`windowLayouts`, `customWindowLayouts`, `windowManagement.layouts`, `windowPresets`)
  const winMgmtObj = asRecord(container.windowManagement)
  const rawLayouts = [
    ...(Array.isArray(container.windowLayouts) ? container.windowLayouts : []),
    ...(Array.isArray(container.customWindowLayouts) ? container.customWindowLayouts : []),
    ...(Array.isArray(container.windowPresets) ? container.windowPresets : []),
    ...(Array.isArray(winMgmtObj?.layouts) ? winMgmtObj.layouts : []),
    ...(Array.isArray(winMgmtObj?.customLayouts) ? winMgmtObj.customLayouts : [])
  ]
  for (
    let i = 0;
    i < rawLayouts.length && windowLayouts.length < RAYCAST_CONFIG_MAX_WINDOW_LAYOUTS;
    i += 1
  ) {
    const rec = asRecord(rawLayouts[i])
    if (!rec) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-window-layout',
        path: `windowLayouts[${i}]`,
        message: `Skipped malformed window layout at index ${i}`
      })
      continue
    }
    const name = normalizeSingleLine(rec.name ?? rec.title, 80)
    if (!name) continue
    const bounds = parseWindowBounds(rec)
    if (!bounds) {
      validationIssues.push({
        severity: 'warning',
        code: 'invalid-window-bounds',
        path: `windowLayouts[${i}].bounds`,
        message: `Skipped window layout "${name}" with out-of-range or missing bounds`
      })
      continue
    }
    const presetMapping = classifyWindowPreset(bounds, name)
    const alias = normalizeSingleLine(rec.alias, 48) || undefined
    const parsedHotkey = rec.hotkey ? normalizeRaycastHotkey(rec.hotkey) : null
    const fingerprint = buildDeepFingerprint('window-layout', [
      name,
      `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`
    ])
    if (seenFingerprints.has(fingerprint)) continue
    seenFingerprints.add(fingerprint)
    totalItems += 1

    windowLayouts.push({
      id: buildDeepId('wl', fingerprint),
      fingerprint,
      name,
      presetMapping,
      bounds,
      ...(parsedHotkey ? { hotkey: parsedHotkey.accelerator } : {}),
      ...(alias ? { alias } : {}),
      sourcePath
    })

    if (alias) {
      addAlias({
        alias,
        targetType: 'window-layout',
        targetId: fingerprint,
        targetTitle: name
      })
    }
    if (rec.hotkey) {
      addHotkey({
        rawHotkey: rec.hotkey,
        targetType: 'window-layout',
        targetId: fingerprint,
        targetTitle: name,
        fieldPath: `windowLayouts[${i}].hotkey`
      })
    }
  }

  return {
    ...(schemaVersion ? { schemaVersion } : {}),
    ...(raycastVersion ? { raycastVersion } : {}),
    snippets,
    quicklinks,
    aliases,
    hotkeys,
    extensionPreferences,
    windowLayouts,
    extensions,
    validationIssues,
    warnings,
    redaction: redaction.toSummary()
  }
}

export interface RaycastDeepStoredConfig {
  version: number
  updatedAt: number
  aliases: ImportedRaycastAlias[]
  hotkeys: ImportedRaycastHotkey[]
  extensionPreferences: ImportedRaycastExtensionPreferenceSet[]
  windowLayouts: ImportedRaycastWindowLayout[]
}

export const RAYCAST_MIGRATED_CONFIG_FILE = 'raycast-migrated-config.json'

/**
 * Creates an idempotent deep target writer that persists snippets/quicklinks/web-searches into
 * Tuff's canonical official plugin stores (`touch-snippets`, `touch-browser-open`,
 * `touch-browser-bookmarks`) and merges aliases, hotkeys, non-secret extension preferences, and
 * window layouts into an isolated, schema-bound target handle (`raycast-migrated-config.json`).
 */
export function createRaycastDeepTargetWriter(
  runtime: LauncherImportPluginRuntime,
  deepStoreHandle: TargetPluginFileHandle,
  options: { now?: () => number } = {}
): RaycastDeepTargetWriter {
  const now = options.now ?? (() => Date.now())
  const baseWriter = createTuffPluginTargetWriter(runtime, { now })

  const readStore = (): RaycastDeepStoredConfig => {
    const raw = asRecord(deepStoreHandle.getPluginFile(RAYCAST_MIGRATED_CONFIG_FILE))
    return {
      version: 1,
      updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : 0,
      aliases: Array.isArray(raw?.aliases) ? (raw.aliases as ImportedRaycastAlias[]) : [],
      hotkeys: Array.isArray(raw?.hotkeys) ? (raw.hotkeys as ImportedRaycastHotkey[]) : [],
      extensionPreferences: Array.isArray(raw?.extensionPreferences)
        ? (raw.extensionPreferences as ImportedRaycastExtensionPreferenceSet[])
        : [],
      windowLayouts: Array.isArray(raw?.windowLayouts)
        ? (raw.windowLayouts as ImportedRaycastWindowLayout[])
        : []
    }
  }

  const saveStore = (doc: RaycastDeepStoredConfig): void => {
    const res = deepStoreHandle.savePluginFile(RAYCAST_MIGRATED_CONFIG_FILE, {
      ...doc,
      version: 1,
      updatedAt: now()
    })
    if (!res.success) {
      throw new Error(res.error || 'RAYCAST_DEEP_STORE_WRITE_FAILED')
    }
  }

  return {
    ...baseWriter,

    writeAliases(items, _strategy): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }
      const store = readStore()
      const existingFps = new Set(store.aliases.map((a) => a.fingerprint))
      const existingKeys = new Set(store.aliases.map((a) => a.alias.toLowerCase()))
      const next = [...store.aliases]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const item of items) {
        if (containsSecret(item.alias) || containsSecret(item.targetId)) {
          throw new Error(`SENSITIVE_PAYLOAD_BLOCKED:${item.id}`)
        }
        if (existingFps.has(item.fingerprint) || existingKeys.has(item.alias.toLowerCase())) {
          duplicates += 1
          continue
        }
        if (next.length >= RAYCAST_CONFIG_MAX_ALIASES) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `Reached ${RAYCAST_CONFIG_MAX_ALIASES} alias capacity`,
            itemId: item.id
          })
          continue
        }
        next.push(item)
        existingFps.add(item.fingerprint)
        existingKeys.add(item.alias.toLowerCase())
        applied += 1
      }

      if (applied > 0) saveStore({ ...store, aliases: next })
      return { applied, duplicates, skippedCapacity, warnings }
    },

    writeHotkeys(items, _strategy): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }
      const store = readStore()
      const existingFps = new Set(store.hotkeys.map((h) => h.fingerprint))
      const existingAccels = new Set(store.hotkeys.map((h) => h.accelerator.toLowerCase()))
      const next = [...store.hotkeys]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const item of items) {
        if (
          existingFps.has(item.fingerprint) ||
          existingAccels.has(item.accelerator.toLowerCase())
        ) {
          duplicates += 1
          continue
        }
        if (next.length >= RAYCAST_CONFIG_MAX_HOTKEYS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `Reached ${RAYCAST_CONFIG_MAX_HOTKEYS} hotkey capacity`,
            itemId: item.id
          })
          continue
        }
        next.push(item)
        existingFps.add(item.fingerprint)
        existingAccels.add(item.accelerator.toLowerCase())
        applied += 1
      }

      if (applied > 0) saveStore({ ...store, hotkeys: next })
      return { applied, duplicates, skippedCapacity, warnings }
    },

    writeExtensionPreferences(items, strategy): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }
      const store = readStore()
      const next = [...store.extensionPreferences]
      const indexByScope = new Map<string, number>()
      next.forEach((entry, idx) => {
        const scope = entry.commandName
          ? `${entry.extensionName}/${entry.commandName}`
          : entry.extensionName
        indexByScope.set(scope, idx)
      })

      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const item of items) {
        for (const [k, v] of Object.entries(item.values)) {
          if (isSensitiveFieldName(k) || (typeof v === 'string' && containsSecret(v))) {
            throw new Error(`SENSITIVE_PAYLOAD_BLOCKED:${item.id}`)
          }
        }
        const scope = item.commandName
          ? `${item.extensionName}/${item.commandName}`
          : item.extensionName
        const existingIdx = indexByScope.get(scope)
        if (existingIdx !== undefined) {
          if (strategy === 'merge-non-empty') {
            const current = next[existingIdx]!
            const mergedValues: Record<string, string | number | boolean> = { ...current.values }
            let changed = false
            for (const [k, v] of Object.entries(item.values)) {
              if (mergedValues[k] === undefined || mergedValues[k] === '') {
                mergedValues[k] = v
                changed = true
              }
            }
            if (changed) {
              next[existingIdx] = {
                ...current,
                values: mergedValues,
                omittedSecretKeys: Array.from(
                  new Set([...current.omittedSecretKeys, ...item.omittedSecretKeys])
                ).sort()
              }
              applied += 1
            } else {
              duplicates += 1
            }
          } else {
            duplicates += 1
          }
          continue
        }

        if (next.length >= RAYCAST_CONFIG_MAX_EXT_PREFS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `Reached ${RAYCAST_CONFIG_MAX_EXT_PREFS} extension preference set capacity`,
            itemId: item.id
          })
          continue
        }
        indexByScope.set(scope, next.length)
        next.push(item)
        applied += 1
      }

      if (applied > 0) saveStore({ ...store, extensionPreferences: next })
      return { applied, duplicates, skippedCapacity, warnings }
    },

    writeWindowLayouts(items, _strategy): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }
      const store = readStore()
      const existingFps = new Set(store.windowLayouts.map((w) => w.fingerprint))
      const existingNames = new Set(store.windowLayouts.map((w) => w.name.toLowerCase()))
      const next = [...store.windowLayouts]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const item of items) {
        if (existingFps.has(item.fingerprint) || existingNames.has(item.name.toLowerCase())) {
          duplicates += 1
          continue
        }
        if (next.length >= RAYCAST_CONFIG_MAX_WINDOW_LAYOUTS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `Reached ${RAYCAST_CONFIG_MAX_WINDOW_LAYOUTS} window layout capacity`,
            itemId: item.id
          })
          continue
        }
        next.push(item)
        existingFps.add(item.fingerprint)
        existingNames.add(item.name.toLowerCase())
        applied += 1
      }

      if (applied > 0) saveStore({ ...store, windowLayouts: next })
      return { applied, duplicates, skippedCapacity, warnings }
    }
  }
}

type CachedDeepItem =
  | { readonly kind: 'snippet'; readonly item: ImportedSnippet }
  | { readonly kind: 'quicklink'; readonly item: ImportedQuicklink }
  | { readonly kind: 'web-search'; readonly item: ImportedQuicklink }
  | { readonly kind: 'alias'; readonly item: ImportedRaycastAlias }
  | { readonly kind: 'hotkey'; readonly item: ImportedRaycastHotkey }
  | { readonly kind: 'extension-preference'; readonly item: ImportedRaycastExtensionPreferenceSet }
  | { readonly kind: 'window-layout'; readonly item: ImportedRaycastWindowLayout }

interface CachedRaycastConfigPreview {
  readonly report: RaycastConfigPreviewReport
  readonly itemMap: ReadonlyMap<string, CachedDeepItem>
}

export interface RaycastConfigImporterOptions {
  readonly now?: () => number
  readonly previewTtlMs?: number
  readonly maxFileSizeBytes?: number
  readonly maxItems?: number
}

/**
 * Stateful, opt-in Raycast `.rayconfig` deep migration importer supporting encrypted/unencrypted
 * detection with clear migration guidance, dry-run preview counts, and fail-closed idempotent merge.
 */
export class RaycastConfigImporter {
  private readonly now: () => number
  private readonly previewTtlMs: number
  private readonly maxFileSizeBytes: number
  private readonly maxItems: number
  private readonly previews = new Map<string, CachedRaycastConfigPreview>()
  private readonly appliedFingerprints = new Set<string>()

  constructor(options: RaycastConfigImporterOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.previewTtlMs = options.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_BYTES
    this.maxItems = options.maxItems ?? DEFAULT_MAX_IMPORT_ITEMS
  }

  /**
   * Read-only dry-run inspection of a `.rayconfig` or Raycast `.json` export file/directory.
   */
  async previewRayconfig(
    targetPath: string,
    readOptions: BoundedReadOptions = {}
  ): Promise<RaycastConfigPreviewReport> {
    const createdAt = this.now()
    const expiresAt = createdAt + this.previewTtlMs
    const previewId = crypto.randomUUID()
    const maxBytes = readOptions.maxFileSizeBytes ?? this.maxFileSizeBytes

    const scanned = await readBoundedSourceTree('raycast', targetPath, {
      maxFileSizeBytes: maxBytes,
      maxDepth: readOptions.maxDepth,
      maxFiles: readOptions.maxFiles
    })

    const degradedReasons = new Set<ImportDegradedReason>(scanned.degradedReasons)
    const warnings: ImportWarning[] = [...scanned.warnings]
    const validationIssues: RaycastConfigValidationIssue[] = []
    const guidance: string[] = []

    const configFiles = scanned.files.filter((file) => {
      const lower = file.relativePath.toLowerCase()
      return lower.endsWith('.rayconfig') || lower.endsWith('.json')
    })

    if (scanned.canonicalRoot === null || configFiles.length === 0) {
      if (scanned.canonicalRoot !== null && configFiles.length === 0) {
        degradedReasons.add('source-not-found')
        guidance.push(
          'Select a .rayconfig backup or Raycast JSON export file (Settings -> Advanced -> Export Settings & Data).'
        )
      }
      return this.buildReport({
        previewId,
        sourcePath: scanned.canonicalRoot ?? targetPath,
        createdAt,
        expiresAt,
        status: scanned.canonicalRoot === null ? 'failed' : 'degraded',
        encryptionStatus: 'malformed',
        guidance,
        degradedReasons: Array.from(degradedReasons),
        validationIssues,
        snippets: [],
        quicklinks: [],
        aliases: [],
        hotkeys: [],
        extensionPreferences: [],
        windowLayouts: [],
        extensions: [],
        redaction: {
          redactedFieldCount: 0,
          skippedSecretItemCount: 0,
          redactedUrlParamCount: 0,
          matchedRules: []
        },
        warnings
      })
    }

    let encryptionStatus: RaycastConfigEncryptionStatus = 'plaintext-json'
    let schemaVersion: string | undefined
    let raycastVersion: string | undefined

    const allSnippets: ImportedSnippet[] = []
    const allQuicklinks: ImportedQuicklink[] = []
    const allAliases: ImportedRaycastAlias[] = []
    const allHotkeys: ImportedRaycastHotkey[] = []
    const allExtPrefs: ImportedRaycastExtensionPreferenceSet[] = []
    const allWindowLayouts: ImportedRaycastWindowLayout[] = []
    const allExtensions: ImportedPluginCompatibility[] = []
    const redactionAcc = new RedactionAccumulator()

    for (const file of configFiles) {
      let jsonText: string | null = null
      const lower = file.relativePath.toLowerCase()

      if (isGzipBytes(file.bytes)) {
        try {
          const inflated = gunzipBounded(file.bytes!, maxBytes)
          if (inflated.byteLength > maxBytes) {
            degradedReasons.add('file-size-limit-exceeded')
            warnings.push({
              code: 'file-size-limit-exceeded',
              message: `Decompressed .rayconfig exceeds ${maxBytes} byte limit`,
              sourcePath: file.relativePath
            })
            continue
          }
          encryptionStatus = 'plaintext-gzip'
          jsonText = new TextDecoder('utf-8', { fatal: false }).decode(inflated)
        } catch (error) {
          const errCode = (error as { code?: unknown } | null)?.code
          const msg = error instanceof Error ? error.message : ''
          if (errCode === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(msg)) {
            degradedReasons.add('file-size-limit-exceeded')
            warnings.push({
              code: 'file-size-limit-exceeded',
              message: 'Decompressed .rayconfig exceeded safe output size cap (gzip bomb guard)',
              sourcePath: file.relativePath
            })
          } else {
            encryptionStatus = 'encrypted-binary'
            degradedReasons.add('encrypted-rayconfig')
            guidance.push(...ENCRYPTED_RAYCONFIG_GUIDANCE)
            warnings.push({
              code: 'encrypted-rayconfig',
              message: 'Unable to decompress .rayconfig; file appears encrypted or corrupted',
              sourcePath: file.relativePath
            })
          }
          continue
        }
      } else {
        const rawText =
          file.text ??
          (file.bytes ? new TextDecoder('utf-8', { fatal: false }).decode(file.bytes) : '')
        if (lower.endsWith('.rayconfig') && looksBinaryOrEncryptedBytes(file.bytes, rawText)) {
          encryptionStatus = 'encrypted-binary'
          degradedReasons.add('encrypted-rayconfig')
          guidance.push(...ENCRYPTED_RAYCONFIG_GUIDANCE)
          warnings.push({
            code: 'encrypted-rayconfig',
            message:
              'Password-encrypted binary .rayconfig detected; export an unencrypted backup from Raycast to import',
            sourcePath: file.relativePath
          })
          continue
        }
        jsonText = rawText
      }

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(jsonText) as unknown
      } catch {
        if (lower.endsWith('.rayconfig')) {
          encryptionStatus = 'encrypted-binary'
          degradedReasons.add('encrypted-rayconfig')
          guidance.push(...ENCRYPTED_RAYCONFIG_GUIDANCE)
          warnings.push({
            code: 'encrypted-rayconfig',
            message:
              '.rayconfig payload is not readable plaintext JSON (likely password-encrypted)',
            sourcePath: file.relativePath
          })
        } else {
          encryptionStatus = 'malformed'
          degradedReasons.add('malformed-config')
          validationIssues.push({
            severity: 'error',
            code: 'malformed-json',
            path: file.relativePath,
            message: 'File is not valid JSON'
          })
        }
        continue
      }

      const normalizedRoot = Array.isArray(parsedJson) ? { snippets: parsedJson } : parsedJson
      const rootRec = asRecord(normalizedRoot)
      if (!rootRec) {
        encryptionStatus = 'malformed'
        degradedReasons.add('malformed-config')
        validationIssues.push({
          severity: 'error',
          code: 'malformed-rayconfig-root',
          path: file.relativePath,
          message: 'Parsed .rayconfig root must be a JSON object'
        })
        continue
      }

      if (isEncryptedEnvelopeObject(rootRec)) {
        encryptionStatus = 'encrypted-json-envelope'
        degradedReasons.add('encrypted-rayconfig')
        guidance.push(...ENCRYPTED_RAYCONFIG_GUIDANCE)
        warnings.push({
          code: 'encrypted-rayconfig',
          message: 'Encrypted JSON .rayconfig envelope detected; export an unencrypted backup',
          sourcePath: file.relativePath
        })
        continue
      }

      const deep = parseDeepRaycastConfigPayload(rootRec, file.relativePath, this.maxItems)
      if (!schemaVersion && deep.schemaVersion) schemaVersion = deep.schemaVersion
      if (!raycastVersion && deep.raycastVersion) raycastVersion = deep.raycastVersion
      allSnippets.push(...deep.snippets)
      allQuicklinks.push(...deep.quicklinks)
      allAliases.push(...deep.aliases)
      allHotkeys.push(...deep.hotkeys)
      allExtPrefs.push(...deep.extensionPreferences)
      allWindowLayouts.push(...deep.windowLayouts)
      allExtensions.push(...deep.extensions)
      validationIssues.push(...deep.validationIssues)
      warnings.push(...deep.warnings)
      redactionAcc.merge(deep.redaction)
    }

    const dedupGuidance = Array.from(new Set(guidance))
    if (
      dedupGuidance.length === 0 &&
      redactionAcc.toSummary().redactedFieldCount +
        redactionAcc.toSummary().skippedSecretItemCount >
        0
    ) {
      dedupGuidance.push(
        'Sensitive tokens or passwords were automatically redacted/omitted during dry-run preview; configure secrets directly inside Tuff Plugin Preferences after import.'
      )
    }

    const status: RaycastConfigPreviewReport['status'] =
      degradedReasons.size > 0 ? 'degraded' : 'ready'

    const report = this.buildReport({
      previewId,
      sourcePath: scanned.canonicalRoot,
      createdAt,
      expiresAt,
      status,
      encryptionStatus,
      guidance: dedupGuidance,
      schemaVersion,
      raycastVersion,
      degradedReasons: Array.from(degradedReasons),
      validationIssues,
      snippets: allSnippets,
      quicklinks: allQuicklinks,
      aliases: allAliases,
      hotkeys: allHotkeys,
      extensionPreferences: allExtPrefs,
      windowLayouts: allWindowLayouts,
      extensions: allExtensions,
      redaction: redactionAcc.toSummary(),
      warnings
    })

    this.cachePreview(report)
    return report
  }

  /**
   * Idempotently merges selected items from a valid, non-expired preview report.
   * When `selectedIds` is omitted, merges all previewed items.
   */
  async applyRayconfig(
    previewId: string,
    targetWriter: RaycastDeepTargetWriter,
    options: {
      readonly selectedIds?: readonly string[]
      readonly mergeStrategy?: RaycastMergeStrategy
    } = {}
  ): Promise<ApplyRaycastConfigResult> {
    const strategy: RaycastMergeStrategy = options.mergeStrategy ?? 'skip-existing'
    const normalizedId = String(previewId ?? '').trim()

    const emptyError = (
      errors: readonly { code: string; message: string; itemId?: string }[]
    ): ApplyRaycastConfigResult => ({
      success: false,
      previewId: normalizedId,
      mergeStrategy: strategy,
      applied: {
        snippets: 0,
        quicklinks: 0,
        webSearches: 0,
        aliases: 0,
        hotkeys: 0,
        extensionPreferences: 0,
        windowLayouts: 0
      },
      skipped: {
        duplicates: 0,
        unselected: 0,
        invalidOrCapacity: 0,
        sensitiveBlocked: 0
      },
      errors,
      warnings: []
    })

    const cached = this.previews.get(normalizedId)
    if (!cached) {
      return emptyError([
        { code: 'PREVIEW_NOT_FOUND', message: 'Raycast config preview not found or cleared' }
      ])
    }
    if (this.now() > cached.report.expiresAt) {
      this.previews.delete(normalizedId)
      return emptyError([
        { code: 'PREVIEW_EXPIRED', message: 'Raycast config preview expired; preview again' }
      ])
    }
    if (!targetWriter || typeof targetWriter !== 'object') {
      return emptyError([
        { code: 'TARGET_WRITER_REQUIRED', message: 'Valid RaycastDeepTargetWriter is required' }
      ])
    }

    const selectedIds =
      options.selectedIds !== undefined
        ? Array.from(
            new Set(options.selectedIds.map((s) => String(s ?? '').trim()).filter(Boolean))
          )
        : Array.from(cached.itemMap.keys())

    if (selectedIds.length === 0) {
      return emptyError([
        { code: 'NO_ITEMS_SELECTED', message: 'At least one item must be selected to apply' }
      ])
    }

    const unknownIds = selectedIds.filter((id) => !cached.itemMap.has(id))
    if (unknownIds.length > 0) {
      return emptyError(
        unknownIds.map((itemId) => ({
          itemId,
          code: 'UNKNOWN_SELECTION_ID',
          message: `Selected item "${itemId}" does not belong to preview ${normalizedId}`
        }))
      )
    }

    const unselected = Math.max(0, cached.itemMap.size - selectedIds.length)
    const snippetsToWrite: ImportedSnippet[] = []
    const quicklinksToWrite: ImportedQuicklink[] = []
    const webSearchesToWrite: ImportedQuicklink[] = []
    const aliasesToWrite: ImportedRaycastAlias[] = []
    const hotkeysToWrite: ImportedRaycastHotkey[] = []
    const extPrefsToWrite: ImportedRaycastExtensionPreferenceSet[] = []
    const layoutsToWrite: ImportedRaycastWindowLayout[] = []

    let duplicates = 0
    let invalidOrCapacity = 0
    let sensitiveBlocked = 0
    const warnings: ImportWarning[] = []

    for (const id of selectedIds) {
      const entry = cached.itemMap.get(id)!
      const bypassAppliedCache =
        strategy === 'merge-non-empty' && entry.kind === 'extension-preference'
      if (!bypassAppliedCache && this.appliedFingerprints.has(entry.item.fingerprint)) {
        duplicates += 1
        continue
      }
      if (entry.kind === 'snippet') {
        if (containsSecret(entry.item.content) || containsSecret(entry.item.title)) {
          sensitiveBlocked += 1
          continue
        }
        snippetsToWrite.push(entry.item)
      } else if (entry.kind === 'quicklink') {
        if (containsSecret(entry.item.url) || containsSecret(entry.item.title)) {
          sensitiveBlocked += 1
          continue
        }
        quicklinksToWrite.push(entry.item)
      } else if (entry.kind === 'web-search') {
        if (containsSecret(entry.item.url) || containsSecret(entry.item.title)) {
          sensitiveBlocked += 1
          continue
        }
        webSearchesToWrite.push(entry.item)
      } else if (entry.kind === 'alias') {
        if (
          containsSecret(entry.item.alias) ||
          containsSecret(entry.item.targetId) ||
          containsSecret(entry.item.targetTitle ?? '')
        ) {
          sensitiveBlocked += 1
          continue
        }
        aliasesToWrite.push(entry.item)
      } else if (entry.kind === 'hotkey') {
        hotkeysToWrite.push(entry.item)
      } else if (entry.kind === 'extension-preference') {
        const hasSecretPref = Object.entries(entry.item.values).some(
          ([k, v]) => isSensitiveFieldName(k) || (typeof v === 'string' && containsSecret(v))
        )
        if (hasSecretPref) {
          sensitiveBlocked += 1
          continue
        }
        extPrefsToWrite.push(entry.item)
      } else if (entry.kind === 'window-layout') {
        if (containsSecret(entry.item.name)) {
          sensitiveBlocked += 1
          continue
        }
        layoutsToWrite.push(entry.item)
      }
    }

    const applied = {
      snippets: 0,
      quicklinks: 0,
      webSearches: 0,
      aliases: 0,
      hotkeys: 0,
      extensionPreferences: 0,
      windowLayouts: 0
    }

    const trackOutcome = (
      outcome: WriteBatchOutcome,
      fps: readonly string[],
      assign: (n: number) => void
    ): void => {
      assign(outcome.applied)
      duplicates += outcome.duplicates
      invalidOrCapacity += outcome.skippedCapacity ?? 0
      if (outcome.warnings) warnings.push(...outcome.warnings)
      if ((outcome.skippedCapacity ?? 0) === 0) {
        for (const fp of fps) this.appliedFingerprints.add(fp)
      }
    }

    try {
      if (snippetsToWrite.length > 0 && targetWriter.writeSnippets) {
        const res = await targetWriter.writeSnippets(snippetsToWrite)
        trackOutcome(
          res,
          snippetsToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.snippets = n
          }
        )
      }
      if (quicklinksToWrite.length > 0 && targetWriter.writeQuicklinks) {
        const res = await targetWriter.writeQuicklinks(quicklinksToWrite)
        trackOutcome(
          res,
          quicklinksToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.quicklinks = n
          }
        )
      }
      if (webSearchesToWrite.length > 0 && targetWriter.writeWebSearches) {
        const res = await targetWriter.writeWebSearches(webSearchesToWrite)
        trackOutcome(
          res,
          webSearchesToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.webSearches = n
          }
        )
      }
      if (aliasesToWrite.length > 0 && targetWriter.writeAliases) {
        const res = await targetWriter.writeAliases(aliasesToWrite, strategy)
        trackOutcome(
          res,
          aliasesToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.aliases = n
          }
        )
      }
      if (hotkeysToWrite.length > 0 && targetWriter.writeHotkeys) {
        const res = await targetWriter.writeHotkeys(hotkeysToWrite, strategy)
        trackOutcome(
          res,
          hotkeysToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.hotkeys = n
          }
        )
      }
      if (extPrefsToWrite.length > 0 && targetWriter.writeExtensionPreferences) {
        const res = await targetWriter.writeExtensionPreferences(extPrefsToWrite, strategy)
        trackOutcome(
          res,
          extPrefsToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.extensionPreferences = n
          }
        )
      }
      if (layoutsToWrite.length > 0 && targetWriter.writeWindowLayouts) {
        const res = await targetWriter.writeWindowLayouts(layoutsToWrite, strategy)
        trackOutcome(
          res,
          layoutsToWrite.map((i) => i.fingerprint),
          (n) => {
            applied.windowLayouts = n
          }
        )
      }
    } catch (error) {
      return {
        success: false,
        previewId: normalizedId,
        mergeStrategy: strategy,
        applied,
        skipped: { duplicates, unselected, invalidOrCapacity, sensitiveBlocked },
        errors: [
          {
            code: 'APPLY_WRITE_FAILED',
            message: error instanceof Error ? error.message : 'Failed to apply Raycast config'
          }
        ],
        warnings
      }
    }

    return {
      success: true,
      previewId: normalizedId,
      mergeStrategy: strategy,
      applied,
      skipped: { duplicates, unselected, invalidOrCapacity, sensitiveBlocked },
      errors: [],
      warnings
    }
  }

  dispose(): void {
    this.previews.clear()
    this.appliedFingerprints.clear()
  }

  private buildReport(input: {
    previewId: string
    sourcePath: string
    createdAt: number
    expiresAt: number
    status: RaycastConfigPreviewReport['status']
    encryptionStatus: RaycastConfigEncryptionStatus
    guidance: readonly string[]
    schemaVersion?: string
    raycastVersion?: string
    degradedReasons: readonly ImportDegradedReason[]
    validationIssues: readonly RaycastConfigValidationIssue[]
    snippets: readonly ImportedSnippet[]
    quicklinks: readonly ImportedQuicklink[]
    aliases: readonly ImportedRaycastAlias[]
    hotkeys: readonly ImportedRaycastHotkey[]
    extensionPreferences: readonly ImportedRaycastExtensionPreferenceSet[]
    windowLayouts: readonly ImportedRaycastWindowLayout[]
    extensions: readonly ImportedPluginCompatibility[]
    redaction: RedactionSummary
    warnings: readonly ImportWarning[]
  }): RaycastConfigPreviewReport {
    const webSearches = input.quicklinks.filter((q) => q.kind === 'web-search').length
    const quicklinksCount = input.quicklinks.length - webSearches
    const validationErrors = input.validationIssues.filter((i) => i.severity === 'error').length
    const validationWarnings = input.validationIssues.filter((i) => i.severity === 'warning').length
    const totalItems =
      input.snippets.length +
      input.quicklinks.length +
      input.aliases.length +
      input.hotkeys.length +
      input.extensionPreferences.length +
      input.windowLayouts.length +
      input.extensions.length

    return {
      previewId: input.previewId,
      sourcePath: input.sourcePath,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      status: input.status,
      encryptionStatus: input.encryptionStatus,
      guidance: input.guidance,
      ...(input.schemaVersion ? { schemaVersion: input.schemaVersion } : {}),
      ...(input.raycastVersion ? { raycastVersion: input.raycastVersion } : {}),
      degradedReasons: input.degradedReasons,
      validationIssues: input.validationIssues,
      snippets: input.snippets,
      quicklinks: input.quicklinks,
      aliases: input.aliases,
      hotkeys: input.hotkeys,
      extensionPreferences: input.extensionPreferences,
      windowLayouts: input.windowLayouts,
      extensions: input.extensions,
      redaction: input.redaction,
      warnings: input.warnings,
      counts: {
        snippets: input.snippets.length,
        quicklinks: quicklinksCount,
        webSearches,
        aliases: input.aliases.length,
        hotkeys: input.hotkeys.length,
        extensionPreferences: input.extensionPreferences.length,
        windowLayouts: input.windowLayouts.length,
        extensions: input.extensions.length,
        totalItems,
        redactedFields: input.redaction.redactedFieldCount,
        skippedSecretItems: input.redaction.skippedSecretItemCount,
        validationErrors,
        validationWarnings
      }
    }
  }

  private cachePreview(report: RaycastConfigPreviewReport): void {
    const now = this.now()
    for (const [id, entry] of this.previews.entries()) {
      if (now > entry.report.expiresAt) this.previews.delete(id)
    }
    while (this.previews.size >= 32) {
      const oldest = this.previews.keys().next().value
      if (!oldest) break
      this.previews.delete(oldest)
    }

    const itemMap = new Map<string, CachedDeepItem>()
    for (const item of report.snippets) itemMap.set(item.id, { kind: 'snippet', item })
    for (const item of report.quicklinks) {
      itemMap.set(item.id, { kind: item.kind === 'web-search' ? 'web-search' : 'quicklink', item })
    }
    for (const item of report.aliases) itemMap.set(item.id, { kind: 'alias', item })
    for (const item of report.hotkeys) itemMap.set(item.id, { kind: 'hotkey', item })
    for (const item of report.extensionPreferences) {
      itemMap.set(item.id, { kind: 'extension-preference', item })
    }
    for (const item of report.windowLayouts) itemMap.set(item.id, { kind: 'window-layout', item })

    this.previews.set(report.previewId, { report, itemMap })
  }
}
