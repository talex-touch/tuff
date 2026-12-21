import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import { validateSandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'

export const SANDBOX_UI_SCHEMA_VERSION = '1.0' as const
export const SANDBOX_UI_SUPPORTED_SCHEMA_VERSIONS = ['1.0'] as const

export const SANDBOX_UI_ALLOWED_LIBRARIES = ['echarts', 'katex', 'mermaid', 'd3'] as const
export type SandboxUiLibraryId = typeof SANDBOX_UI_ALLOWED_LIBRARIES[number]
export const SANDBOX_UI_MAX_LIBRARIES_PER_CARD = 2

export type SandboxUiActionRisk = 'read' | 'write' | 'execute'

export interface SandboxUiDeclaredAction {
  id: string
  capability: string
  label?: string
  risk: SandboxUiActionRisk
  description?: string
  paramsSchema?: Record<string, unknown>
}

export interface VersionedSandboxUiSpec extends SandboxUiSpec {
  schemaVersion: string
  libraries?: SandboxUiLibraryId[]
  actions?: SandboxUiDeclaredAction[]
}

export interface NormalizeVersionedSandboxUiResult {
  ok: true
  spec: VersionedSandboxUiSpec
  downgradedFrom?: string
  strippedFields: string[]
}

export interface NormalizeVersionedSandboxUiFailure {
  ok: false
  error: string
}

export type VersionedSandboxUiValidation =
  | NormalizeVersionedSandboxUiResult
  | NormalizeVersionedSandboxUiFailure

export interface VersionedUiSpec {
  schemaVersion: string
  title?: string
  spec: string
  downgradedFrom?: string
}

export interface PartialOpenUiToolState {
  schemaVersion: string
  title?: string
  spec: string
  specComplete: boolean
  hasSpec: boolean
}

const KNOWN_SANDBOX_SPEC_KEYS = new Set([
  'schemaVersion',
  'title',
  'initialHeight',
  'placeholderMessages',
  'css',
  'html',
  'jsFunctions',
  'jsExpressions',
  'libraries',
  'actions',
])

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const ACTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/
const CAPABILITY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,95}$/
const VALID_RISKS = new Set<SandboxUiActionRisk>(['read', 'write', 'execute'])
const ALLOWED_LIBRARY_SET = new Set<string>(SANDBOX_UI_ALLOWED_LIBRARIES)
const MAX_DECLARED_ACTIONS = 16

function sanitizePlainRecord(input: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 4) {
    return undefined
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  const entries = Object.entries(input as Record<string, unknown>)
  for (const [key, value] of entries) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
    if (
      typeof value === 'string'
      || typeof value === 'number'
      || typeof value === 'boolean'
      || value === null
    ) {
      output[key] = value
    }
    else if (Array.isArray(value)) {
      output[key] = value.slice(0, 32).map(item =>
        typeof item === 'object' && item !== null ? sanitizePlainRecord(item, depth + 1) ?? String(item) : item,
      )
    }
    else if (typeof value === 'object') {
      const nested = sanitizePlainRecord(value, depth + 1)
      if (nested) output[key] = nested
    }
  }
  return Object.assign({}, output)
}

function validateDeclaredLibraries(
  raw: unknown,
): { ok: true; libraries?: SandboxUiLibraryId[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'libraries must be an array of allowlisted library names.' }
  }
  const deduped: SandboxUiLibraryId[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { ok: false, error: 'Each library entry must be a string.' }
    }
    const normalized = entry.trim().toLowerCase()
    if (!ALLOWED_LIBRARY_SET.has(normalized)) {
      return {
        ok: false,
        error: `Library "${entry}" is not allowlisted. Allowed: ${SANDBOX_UI_ALLOWED_LIBRARIES.join(', ')}.`,
      }
    }
    if (!deduped.includes(normalized as SandboxUiLibraryId)) {
      deduped.push(normalized as SandboxUiLibraryId)
    }
  }
  if (deduped.length > SANDBOX_UI_MAX_LIBRARIES_PER_CARD) {
    return {
      ok: false,
      error: `At most ${SANDBOX_UI_MAX_LIBRARIES_PER_CARD} offline visualization libraries may be loaded per card.`,
    }
  }
  return { ok: true, libraries: deduped.length > 0 ? deduped : undefined }
}

function validateDeclaredActions(
  raw: unknown,
): { ok: true; actions?: SandboxUiDeclaredAction[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'actions must be an array of action declarations.' }
  }
  if (raw.length > MAX_DECLARED_ACTIONS) {
    return { ok: false, error: `At most ${MAX_DECLARED_ACTIONS} declared actions are allowed per card.` }
  }
  const seenIds = new Set<string>()
  const actions: SandboxUiDeclaredAction[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'Each declared action must be an object.' }
    }
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const capability = typeof record.capability === 'string' ? record.capability.trim() : ''
    const risk = typeof record.risk === 'string' ? record.risk.trim().toLowerCase() : 'read'
    if (!id || !ACTION_ID_RE.test(id) || FORBIDDEN_OBJECT_KEYS.has(id)) {
      return { ok: false, error: `Invalid declared action id "${String(record.id ?? '')}".` }
    }
    if (seenIds.has(id)) {
      return { ok: false, error: `Duplicate declared action id "${id}".` }
    }
    if (!capability || !CAPABILITY_ID_RE.test(capability)) {
      return { ok: false, error: `Invalid declared action capability "${String(record.capability ?? '')}".` }
    }
    if (!VALID_RISKS.has(risk as SandboxUiActionRisk)) {
      return { ok: false, error: `Invalid risk level "${risk}" for action "${id}".` }
    }
    seenIds.add(id)
    const declared: SandboxUiDeclaredAction = {
      id,
      capability,
      risk: risk as SandboxUiActionRisk,
    }
    if (typeof record.label === 'string' && record.label.trim().length > 0) {
      declared.label = record.label.trim().slice(0, 80)
    }
    if (typeof record.description === 'string' && record.description.trim().length > 0) {
      declared.description = record.description.trim().slice(0, 240)
    }
    const paramsSchema = sanitizePlainRecord(record.paramsSchema)
    if (paramsSchema) {
      declared.paramsSchema = paramsSchema
    }
    actions.push(declared)
  }
  return { ok: true, actions: actions.length > 0 ? actions : undefined }
}

/**
 * Normalizes and validates a `SandboxUiSpec` with `schemaVersion` negotiation,
 * forward-compatible downgrade, unknown-field stripping, offline library allowlist,
 * and structured action allowlist extraction.
 */
export function normalizeVersionedSandboxUiSpec(raw: unknown): VersionedSandboxUiValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Sandbox UI spec must be an object.' }
  }
  const record = raw as Record<string, unknown>

  const baseResult = validateSandboxUiSpec(record)
  if (!baseResult.ok) {
    return { ok: false, error: baseResult.error }
  }

  let schemaVersion: string = SANDBOX_UI_SCHEMA_VERSION
  let downgradedFrom: string | undefined
  if (typeof record.schemaVersion === 'string' && record.schemaVersion.trim().length > 0) {
    const requested = record.schemaVersion.trim()
    if ((SANDBOX_UI_SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(requested)) {
      schemaVersion = requested
    }
    else {
      // Forward-compatible graceful downgrade to latest supported schema version
      downgradedFrom = requested
      schemaVersion = SANDBOX_UI_SCHEMA_VERSION
    }
  }

  const librariesResult = validateDeclaredLibraries(record.libraries)
  if (!librariesResult.ok) {
    return librariesResult
  }

  const actionsResult = validateDeclaredActions(record.actions)
  if (!actionsResult.ok) {
    return actionsResult
  }

  const strippedFields = Object.keys(record).filter(
    key => !KNOWN_SANDBOX_SPEC_KEYS.has(key) && !FORBIDDEN_OBJECT_KEYS.has(key),
  )

  const spec: VersionedSandboxUiSpec = {
    ...baseResult.spec,
    schemaVersion,
    ...(librariesResult.libraries ? { libraries: librariesResult.libraries } : {}),
    ...(actionsResult.actions ? { actions: actionsResult.actions } : {}),
  }

  return {
    ok: true,
    spec,
    ...(downgradedFrom ? { downgradedFrom } : {}),
    strippedFields,
  }
}

/**
 * Normalizes a Track A `UiSpec` (`tuff_render_ui`) payload, preserving full
 * backward compatibility with unversioned historical conversation records.
 */
export function normalizeVersionedUiSpec(raw: unknown): VersionedUiSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const record = raw as Record<string, unknown>
  const spec = typeof record.spec === 'string' ? record.spec : ''
  if (spec.trim().length === 0) {
    return null
  }
  const title = typeof record.title === 'string' && record.title.trim().length > 0
    ? record.title.trim()
    : undefined

  let schemaVersion: string = SANDBOX_UI_SCHEMA_VERSION
  let downgradedFrom: string | undefined
  if (typeof record.schemaVersion === 'string' && record.schemaVersion.trim().length > 0) {
    const requested = record.schemaVersion.trim()
    if ((SANDBOX_UI_SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(requested)) {
      schemaVersion = requested
    }
    else {
      downgradedFrom = requested
    }
  }

  return {
    schemaVersion,
    ...(title ? { title } : {}),
    spec,
    ...(downgradedFrom ? { downgradedFrom } : {}),
  }
}

function readPartialJsonString(
  raw: string,
  startQuoteIndex: number,
): { value: string; complete: boolean; nextIndex: number } {
  let out = ''
  let i = startQuoteIndex + 1
  while (i < raw.length) {
    const ch = raw[i]!
    if (ch === '"') {
      return { value: out, complete: true, nextIndex: i + 1 }
    }
    if (ch === '\\') {
      if (i + 1 >= raw.length) {
        return { value: out, complete: false, nextIndex: raw.length }
      }
      const esc = raw[i + 1]!
      switch (esc) {
        case '"': out += '"'; i += 2; break
        case '\\': out += '\\'; i += 2; break
        case '/': out += '/'; i += 2; break
        case 'b': out += '\b'; i += 2; break
        case 'f': out += '\f'; i += 2; break
        case 'n': out += '\n'; i += 2; break
        case 'r': out += '\r'; i += 2; break
        case 't': out += '\t'; i += 2; break
        case 'u': {
          if (i + 6 > raw.length) {
            return { value: out, complete: false, nextIndex: raw.length }
          }
          const hex = raw.slice(i + 2, i + 6)
          const code = Number.parseInt(hex, 16)
          if (Number.isFinite(code)) {
            out += String.fromCharCode(code)
          }
          i += 6
          break
        }
        default:
          out += esc
          i += 2
      }
      continue
    }
    out += ch
    i += 1
  }
  return { value: out, complete: false, nextIndex: raw.length }
}

function skipWhitespace(raw: string, start: number): number {
  let i = start
  while (i < raw.length && /\s/.test(raw[i]!)) {
    i += 1
  }
  return i
}

function skipJsonValue(raw: string, start: number): number {
  const i = skipWhitespace(raw, start)
  if (i >= raw.length) return raw.length
  const ch = raw[i]!
  if (ch === '"') {
    return readPartialJsonString(raw, i).nextIndex
  }
  if (ch === '{' || ch === '[') {
    const open = ch
    const close = ch === '{' ? '}' : ']'
    let depth = 0
    let idx = i
    let inString = false
    while (idx < raw.length) {
      const c = raw[idx]!
      if (inString) {
        if (c === '\\') {
          idx += 2
          continue
        }
        if (c === '"') inString = false
      }
      else {
        if (c === '"') inString = true
        else if (c === open) depth += 1
        else if (c === close) {
          depth -= 1
          if (depth === 0) return idx + 1
        }
      }
      idx += 1
    }
    return raw.length
  }
  let idx = i
  while (idx < raw.length && raw[idx] !== ',' && raw[idx] !== '}' && raw[idx] !== ']') {
    idx += 1
  }
  return idx
}

/**
 * Incrementally extracts `title`, `schemaVersion`, and partial `spec` OpenUI
 * source from a streaming/truncated JSON argument string for `tuff_render_ui`.
 */
export function extractStreamingOpenUiSpec(raw: string): PartialOpenUiToolState {
  const result: PartialOpenUiToolState = {
    schemaVersion: SANDBOX_UI_SCHEMA_VERSION,
    spec: '',
    specComplete: false,
    hasSpec: false,
  }
  if (!raw || raw.trim().length === 0) {
    return result
  }

  let i = skipWhitespace(raw, 0)
  if (raw[i] !== '{') {
    return result
  }
  i += 1

  while (i < raw.length) {
    i = skipWhitespace(raw, i)
    if (i >= raw.length || raw[i] === '}') break
    if (raw[i] === ',') {
      i += 1
      continue
    }
    if (raw[i] !== '"') break
    const keyToken = readPartialJsonString(raw, i)
    if (!keyToken.complete) break
    i = skipWhitespace(raw, keyToken.nextIndex)
    if (raw[i] !== ':') break
    i = skipWhitespace(raw, i + 1)
    if (i >= raw.length) break

    const key = keyToken.value
    if ((key === 'spec' || key === 'title' || key === 'schemaVersion') && raw[i] === '"') {
      const valueToken = readPartialJsonString(raw, i)
      i = valueToken.nextIndex
      if (key === 'title' && valueToken.value.trim().length > 0) {
        result.title = valueToken.value.trim()
      }
      else if (key === 'schemaVersion' && valueToken.value.trim().length > 0) {
        result.schemaVersion = valueToken.value.trim()
      }
      else if (key === 'spec') {
        result.spec = valueToken.value
        result.specComplete = valueToken.complete
        result.hasSpec = valueToken.value.trim().length > 0
      }
    }
    else {
      i = skipJsonValue(raw, i)
    }
  }

  return result
}
