import type { TuffAction } from '@talex-touch/utils/core-box'
import type { ITuffIcon } from '@talex-touch/utils/types/icon'
import type {
  ImportDegradedReason,
  ImportWarning,
  TuffPluginFeatureSkeleton
} from '@talex-touch/utils/launcher-import'
import type { BoundedReadOptions } from './discovery'
import type { TargetPluginFileHandle, WriteBatchOutcome } from './target-writer'
import crypto from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { sanitizeDeclarativeAction, sanitizeDeclarativeIcon } from '@talex-touch/utils/core-box'
import {
  containsSecret,
  DEFAULT_MAX_IMPORT_FILE_BYTES,
  DEFAULT_PREVIEW_TTL_MS,
  normalizeSingleLine,
  normalizeTags,
  sanitizeSlug,
  sha256Hex
} from '@talex-touch/utils/launcher-import'
import { validateExternalUrl } from '../../utils/external-url-policy'
import { DEFAULT_MAX_SCAN_DEPTH, DEFAULT_MAX_SCAN_FILES, isPathWithinRoot } from './discovery'

export const RAYCAST_SCRIPT_MAX_COMMANDS = 256
export const RAYCAST_SCRIPT_MIN_REFRESH_MS = 10_000
export const TUFF_CUSTOM_SCRIPTS_FILE = 'custom-script-commands.json'

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SKIPPED_DIRS = new Set(['.git', 'node_modules', '.raycast', 'cache', 'logs', '__pycache__'])

export const RAYCAST_SCRIPT_MODES = ['fullOutput', 'compact', 'inline', 'silent'] as const
export type RaycastScriptMode = (typeof RAYCAST_SCRIPT_MODES)[number]

export type TuffScriptOutputMode = 'panel' | 'toast' | 'inline' | 'silent'

export type RaycastScriptArgumentType = 'text' | 'password' | 'dropdown'

export interface RaycastScriptArgumentOption {
  readonly title: string
  readonly value: string
}

export interface TuffScriptCommandArgument {
  readonly position: 1 | 2 | 3
  readonly type: RaycastScriptArgumentType
  readonly placeholder: string
  readonly optional: boolean
  readonly percentEncoded: boolean
  readonly secret: boolean
  readonly options?: readonly RaycastScriptArgumentOption[]
}

export interface RaycastScriptValidationIssue {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly field?: string
  readonly message: string
}

export interface ParsedRaycastScriptMetadata {
  readonly schemaVersion: number
  readonly title: string
  readonly mode: RaycastScriptMode
  readonly packageName?: string
  readonly description?: string
  readonly author?: string
  readonly authorURL?: string
  readonly icon?: string
  readonly iconDark?: string
  readonly currentDirectoryPath?: string
  readonly needsConfirmation: boolean
  readonly refreshTimeRaw?: string
  readonly refreshIntervalMs?: number
  readonly keywords: readonly string[]
  readonly arguments: readonly TuffScriptCommandArgument[]
  readonly shebang?: string
  readonly interpreter: string
  readonly interpreterArgs: readonly string[]
}

export interface TuffCustomScriptCommand {
  readonly id: string
  readonly fingerprint: string
  readonly source: 'raycast-script-command'
  readonly title: string
  readonly description?: string
  readonly packageName?: string
  readonly author?: string
  readonly keywords: readonly string[]
  readonly icon: ITuffIcon
  readonly relativePath: string
  readonly scriptPath?: string
  readonly shebang?: string
  readonly interpreter: string
  readonly interpreterArgs: readonly string[]
  readonly execution: {
    readonly argvStrategy: 'execFile'
    readonly mode: TuffScriptOutputMode
    readonly raycastMode: RaycastScriptMode
    readonly refreshIntervalMs?: number
    readonly requiresConfirmation: boolean
    readonly currentDirectoryPath?: string
    readonly arguments: readonly TuffScriptCommandArgument[]
  }
  readonly platform: 'cross-platform' | 'darwin-only'
  readonly riskLevel: 'low' | 'medium' | 'high'
  readonly securityRisks: readonly string[]
  readonly containsHardcodedSecrets: boolean
  readonly tuffAction: TuffAction
  readonly tuffManifestFeature: TuffPluginFeatureSkeleton
}

export interface RaycastScriptCommandParseOutcome {
  readonly relativePath: string
  readonly valid: boolean
  readonly command?: TuffCustomScriptCommand
  readonly metadata?: ParsedRaycastScriptMetadata
  readonly issues: readonly RaycastScriptValidationIssue[]
}

export interface RaycastScriptImportPreviewCounts {
  readonly totalScannedFiles: number
  readonly totalScriptCandidates: number
  readonly validScripts: number
  readonly invalidScripts: number
  readonly darwinOnlyScripts: number
  readonly highRiskScripts: number
  readonly scriptsWithSecrets: number
  readonly byMode: Readonly<Record<RaycastScriptMode, number>>
}

export interface RaycastScriptImportPreviewReport {
  readonly previewId: string
  readonly sourcePath: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly status: 'ready' | 'degraded' | 'failed'
  readonly degradedReasons: readonly ImportDegradedReason[]
  readonly commands: readonly TuffCustomScriptCommand[]
  readonly invalidScripts: readonly {
    readonly relativePath: string
    readonly issues: readonly RaycastScriptValidationIssue[]
  }[]
  readonly warnings: readonly ImportWarning[]
  readonly counts: RaycastScriptImportPreviewCounts
}

export interface ApplyRaycastScriptImportResult {
  readonly success: boolean
  readonly previewId: string
  readonly applied: number
  readonly skipped: {
    readonly duplicates: number
    readonly unselected: number
    readonly capacity: number
  }
  readonly errors: readonly {
    readonly code: string
    readonly message: string
    readonly itemId?: string
  }[]
  readonly warnings: readonly ImportWarning[]
}

const RAYCAST_MODE_TO_TUFF: Readonly<Record<RaycastScriptMode, TuffScriptOutputMode>> =
  Object.freeze({
    fullOutput: 'panel',
    compact: 'toast',
    inline: 'inline',
    silent: 'silent'
  })

const EXT_TO_DEFAULT_INTERPRETER: Readonly<Record<string, string>> = Object.freeze({
  '.sh': 'sh',
  '.bash': 'bash',
  '.zsh': 'zsh',
  '.py': 'python3',
  '.js': 'node',
  '.mjs': 'node',
  '.cjs': 'node',
  '.ts': 'node',
  '.rb': 'ruby',
  '.php': 'php',
  '.pl': 'perl',
  '.applescript': 'osascript',
  '.swift': 'swift'
})

const KNOWN_SCRIPT_EXTENSIONS = new Set(Object.keys(EXT_TO_DEFAULT_INTERPRETER))

const SECURITY_RISK_PATTERNS: ReadonlyArray<{
  readonly id: string
  readonly level: 'medium' | 'high'
  readonly pattern: RegExp
}> = [
  {
    id: 'remote-pipe-to-shell',
    level: 'high',
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z)?sh\b/i
  },
  {
    id: 'destructive-rm-rf',
    level: 'high',
    pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r/
  },
  { id: 'privileged-sudo', level: 'high', pattern: /(?:^|[\s;&|])sudo\s+/m },
  {
    id: 'keychain-credential-read',
    level: 'high',
    pattern: /\bsecurity\s+find-(?:generic|internet)-password\b/i
  },
  { id: 'dynamic-shell-eval', level: 'medium', pattern: /(?:^|[\s;&|])eval\s+/m },
  { id: 'macos-osascript', level: 'medium', pattern: /\bosascript\b/i },
  { id: 'disk-utility-mutation', level: 'high', pattern: /\b(?:diskutil|mkfs|dd\s+if=)\b/i }
]

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isSafeRelativeAsset(value: string): boolean {
  if (!value || value.length > 512 || hasControlChars(value)) return false
  if (
    value.startsWith('/') ||
    value.startsWith('\\') ||
    value.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) ||
    /^[a-zA-Z]:[\\/]/.test(value)
  ) {
    return false
  }
  const parts = value.split(/[\\/]+/)
  return !parts.includes('..') && !parts.includes('.')
}

/**
 * Parses a Raycast `@raycast.refreshTime` duration string (e.g. `10s`, `5m`, `1h`, `1d`)
 * into milliseconds, enforcing a safe minimum polling floor of 10 seconds.
 */
export function parseRaycastRefreshTime(raw: string): {
  readonly ok: boolean
  readonly ms?: number
  readonly reason?: string
} {
  const trimmed = raw.trim().toLowerCase()
  const match = /^(\d+)(s|m|h|d)$/.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      reason: `Invalid @raycast.refreshTime "${raw}"; expected <number><s|m|h|d> (e.g. 30s, 5m, 1h)`
    }
  }
  const amount = Number.parseInt(match[1]!, 10)
  const unit = match[2]!
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'refreshTime value must be positive' }
  }
  const multiplier =
    unit === 's' ? 1_000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
  const ms = amount * multiplier
  if (ms < RAYCAST_SCRIPT_MIN_REFRESH_MS) {
    return {
      ok: false,
      reason: `refreshTime "${raw}" is below minimum 10s interval`
    }
  }
  if (ms > 7 * 86_400_000) {
    return { ok: false, reason: 'refreshTime exceeds 7 day maximum' }
  }
  return { ok: true, ms }
}

/**
 * Parses a `#!` shebang line safely into executable interpreter and static argument list
 * (never executes or invokes a shell!).
 */
export function parseScriptShebang(firstLine: string): {
  readonly shebang?: string
  readonly interpreter?: string
  readonly interpreterArgs: readonly string[]
} {
  const trimmed = firstLine.trim()
  if (!trimmed.startsWith('#!')) return { interpreterArgs: [] }
  const body = trimmed.slice(2).trim()
  if (!body || hasControlChars(body)) return { interpreterArgs: [] }

  const parts = body.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { interpreterArgs: [] }

  const exeBase = path.basename(parts[0]!).toLowerCase()
  if (exeBase === 'env' && parts.length >= 2) {
    let argStart = 1
    while (argStart < parts.length && parts[argStart]!.startsWith('-')) {
      argStart += 1
    }
    if (argStart < parts.length) {
      const targetInterp = path.basename(parts[argStart]!).toLowerCase()
      return {
        shebang: trimmed,
        interpreter: targetInterp,
        interpreterArgs: parts.slice(argStart + 1)
      }
    }
  }

  return {
    shebang: trimmed,
    interpreter: exeBase,
    interpreterArgs: parts.slice(1)
  }
}

function parseScriptArgumentJson(
  position: 1 | 2 | 3,
  rawJson: string,
  issues: RaycastScriptValidationIssue[]
): TuffScriptCommandArgument | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson) as unknown
  } catch {
    issues.push({
      severity: 'error',
      code: 'invalid-argument-json',
      field: `argument${position}`,
      message: `@raycast.argument${position} must be valid JSON`
    })
    return null
  }

  if (!isPlainRecord(parsed)) {
    issues.push({
      severity: 'error',
      code: 'invalid-argument-object',
      field: `argument${position}`,
      message: `@raycast.argument${position} must be a JSON object`
    })
    return null
  }

  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push({
        severity: 'error',
        code: 'forbidden-argument-key',
        field: `argument${position}`,
        message: `@raycast.argument${position} contains forbidden key "${key}"`
      })
      return null
    }
  }

  const rawType = String(parsed.type ?? '')
    .trim()
    .toLowerCase()
  if (rawType !== 'text' && rawType !== 'password' && rawType !== 'dropdown') {
    issues.push({
      severity: 'error',
      code: 'invalid-argument-type',
      field: `argument${position}.type`,
      message: `@raycast.argument${position} has unsupported type "${rawType}"`
    })
    return null
  }

  const placeholder = normalizeSingleLine(parsed.placeholder, 128)
  if (!placeholder) {
    issues.push({
      severity: 'error',
      code: 'missing-argument-placeholder',
      field: `argument${position}.placeholder`,
      message: `@raycast.argument${position} requires a non-empty placeholder`
    })
    return null
  }

  let options: RaycastScriptArgumentOption[] | undefined
  if (rawType === 'dropdown') {
    if (!Array.isArray(parsed.data) || parsed.data.length === 0) {
      issues.push({
        severity: 'error',
        code: 'invalid-dropdown-argument-data',
        field: `argument${position}.data`,
        message: `@raycast.argument${position} dropdown requires non-empty data[]`
      })
      return null
    }
    const cleanOpts: RaycastScriptArgumentOption[] = []
    const seenVals = new Set<string>()
    for (const entry of parsed.data.slice(0, 64)) {
      if (!isPlainRecord(entry)) continue
      const title = normalizeSingleLine(entry.title, 128)
      const value = normalizeSingleLine(entry.value, 128)
      if (!title || !value || seenVals.has(value)) continue
      seenVals.add(value)
      cleanOpts.push({ title, value })
    }
    if (cleanOpts.length === 0) {
      issues.push({
        severity: 'error',
        code: 'invalid-dropdown-argument-data',
        field: `argument${position}.data`,
        message: `@raycast.argument${position} dropdown contains no valid options`
      })
      return null
    }
    options = cleanOpts
  }

  return {
    position,
    type: rawType,
    placeholder,
    optional: Boolean(parsed.optional),
    percentEncoded: Boolean(parsed.percentEncoded),
    secret: rawType === 'password',
    ...(options ? { options } : {})
  }
}

function validateSafePublicUrl(raw: string, requireHttps: boolean): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed || containsSecret(trimmed)) return undefined
  const decision = validateExternalUrl(trimmed)
  if (!decision.allowed) return undefined
  if (requireHttps && decision.protocol !== 'https:') return undefined
  if (!requireHttps && decision.protocol !== 'https:' && decision.protocol !== 'http:') {
    return undefined
  }
  try {
    const parsed = new URL(decision.url)
    if (parsed.username || parsed.password) return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}

function resolveScriptIcon(
  rawIcon: string | undefined,
  issues?: RaycastScriptValidationIssue[]
): ITuffIcon {
  const fallback: ITuffIcon = { type: 'class', value: 'i-ri-terminal-box-line' }
  if (!rawIcon) return fallback
  const trimmed = rawIcon.trim()
  if (!trimmed) return fallback

  if (
    /\p{Extended_Pictographic}/u.test(trimmed) &&
    trimmed.length <= 16 &&
    !/[/.<>:\\]/.test(trimmed)
  ) {
    return sanitizeDeclarativeIcon({ type: 'emoji', value: trimmed }) ?? fallback
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const safeUrl = validateSafePublicUrl(trimmed, true)
    if (safeUrl) {
      return { type: 'url', value: safeUrl }
    }
    issues?.push({
      severity: 'warning',
      code: 'unsafe-icon-url',
      field: 'icon',
      message:
        'Rejected unsafe or credential-bearing @raycast.icon URL; using default terminal icon'
    })
    return fallback
  }
  if (isSafeRelativeAsset(trimmed) && /\.(?:png|jpe?g|webp|gif|svg|ico)$/i.test(trimmed)) {
    return sanitizeDeclarativeIcon({ type: 'file', value: trimmed }) ?? fallback
  }
  return fallback
}

/**
 * Pure, zero-execution parser & validator for a single Raycast Script Command file.
 * Extracts shebang + `@raycast.*` headers, runs static risk & secret checks, and produces
 * a validated `TuffCustomScriptCommand` ready for preview or idempotent persistence.
 */
export function parseRaycastScriptCommandContent(
  content: string,
  relativePath: string,
  canonicalScriptPath?: string
): RaycastScriptCommandParseOutcome {
  const issues: RaycastScriptValidationIssue[] = []
  if (typeof content !== 'string' || !content.trim()) {
    return {
      relativePath,
      valid: false,
      issues: [{ severity: 'error', code: 'empty-script', message: 'Script file is empty' }]
    }
  }

  const lines = content.split(/\r?\n/)
  const shebangParsed = parseScriptShebang(lines[0] ?? '')
  const ext = path.extname(relativePath).toLowerCase()
  const interpreter = shebangParsed.interpreter ?? EXT_TO_DEFAULT_INTERPRETER[ext] ?? ''

  if (!shebangParsed.shebang) {
    issues.push({
      severity: 'warning',
      code: 'missing-shebang',
      field: 'shebang',
      message: 'Script does not start with a #! shebang line; falling back to file extension'
    })
  }
  if (!interpreter) {
    issues.push({
      severity: 'error',
      code: 'unknown-interpreter',
      field: 'shebang',
      message: 'Unable to determine safe script interpreter from shebang or extension'
    })
  }

  const headerMap = new Map<string, string>()
  const headerScanLimit = Math.min(lines.length, 80)
  for (let i = 0; i < headerScanLimit; i += 1) {
    const match = /^\s*(?:#|\/\/|--)\s*@raycast\.([a-zA-Z0-9_-]+)\s+(.+?)\s*$/.exec(lines[i]!)
    if (match) {
      headerMap.set(match[1]!.toLowerCase(), match[2]!.trim())
    }
  }

  if (headerMap.size === 0) {
    return {
      relativePath,
      valid: false,
      issues: [
        {
          severity: 'error',
          code: 'missing-raycast-headers',
          message: 'File contains no @raycast.* metadata annotations'
        }
      ]
    }
  }

  // @raycast.schemaVersion
  const rawSchemaVersion = headerMap.get('schemaversion')
  let schemaVersion = 1
  if (!rawSchemaVersion) {
    issues.push({
      severity: 'warning',
      code: 'missing-schema-version',
      field: 'schemaVersion',
      message: 'Missing @raycast.schemaVersion; assuming version 1'
    })
  } else {
    const parsedVer = Number.parseInt(rawSchemaVersion, 10)
    if (!Number.isInteger(parsedVer) || parsedVer < 1) {
      issues.push({
        severity: 'error',
        code: 'invalid-schema-version',
        field: 'schemaVersion',
        message: `Invalid @raycast.schemaVersion "${rawSchemaVersion}"`
      })
    } else {
      schemaVersion = parsedVer
      if (parsedVer > 1) {
        issues.push({
          severity: 'warning',
          code: 'newer-schema-version',
          field: 'schemaVersion',
          message: `@raycast.schemaVersion ${parsedVer} is newer than v1; unknown headers ignored`
        })
      }
    }
  }

  // @raycast.title (required)
  const title = normalizeSingleLine(headerMap.get('title'), 120)
  if (!title) {
    issues.push({
      severity: 'error',
      code: 'missing-title',
      field: 'title',
      message: 'Missing required @raycast.title header'
    })
  }

  // @raycast.mode (required in Raycast v1; defaults to fullOutput with warning if omitted)
  const rawMode = headerMap.get('mode')
  let mode: RaycastScriptMode = 'fullOutput'
  if (!rawMode) {
    issues.push({
      severity: 'warning',
      code: 'missing-mode',
      field: 'mode',
      message: 'Missing @raycast.mode; defaulting to "fullOutput"'
    })
  } else if ((RAYCAST_SCRIPT_MODES as readonly string[]).includes(rawMode)) {
    mode = rawMode as RaycastScriptMode
  } else {
    issues.push({
      severity: 'error',
      code: 'invalid-mode',
      field: 'mode',
      message: `Unsupported @raycast.mode "${rawMode}"; expected fullOutput | compact | inline | silent`
    })
  }

  // @raycast.needsConfirmation
  const rawNeedsConf = headerMap.get('needsconfirmation')
  let needsConfirmation = false
  if (rawNeedsConf !== undefined) {
    const lower = rawNeedsConf.toLowerCase()
    if (lower === 'true') {
      needsConfirmation = true
    } else if (lower === 'false') {
      needsConfirmation = false
    } else {
      issues.push({
        severity: 'warning',
        code: 'invalid-needs-confirmation',
        field: 'needsConfirmation',
        message: `Invalid @raycast.needsConfirmation "${rawNeedsConf}"; defaulting to true (fail-safe)`
      })
      needsConfirmation = true
    }
  }

  // @raycast.refreshTime
  const refreshTimeRaw = headerMap.get('refreshtime')
  let refreshIntervalMs: number | undefined
  if (refreshTimeRaw !== undefined) {
    const parsedRefresh = parseRaycastRefreshTime(refreshTimeRaw)
    if (!parsedRefresh.ok) {
      issues.push({
        severity: 'warning',
        code: 'invalid-refresh-time',
        field: 'refreshTime',
        message: parsedRefresh.reason ?? 'Invalid @raycast.refreshTime'
      })
    } else {
      refreshIntervalMs = parsedRefresh.ms
      if (mode !== 'inline') {
        issues.push({
          severity: 'warning',
          code: 'refresh-time-ignored-for-mode',
          field: 'refreshTime',
          message: `@raycast.refreshTime is only active for mode "inline" (current mode: "${mode}")`
        })
      }
    }
  }

  // @raycast.argument1..3
  const parsedArgs: TuffScriptCommandArgument[] = []
  for (const pos of [1, 2, 3] as const) {
    const rawArg = headerMap.get(`argument${pos}`)
    if (rawArg !== undefined) {
      const arg = parseScriptArgumentJson(pos, rawArg, issues)
      if (arg) parsedArgs.push(arg)
    }
  }

  const packageName = normalizeSingleLine(headerMap.get('packagename'), 80) || undefined
  const description = normalizeSingleLine(headerMap.get('description'), 240) || undefined
  const author = normalizeSingleLine(headerMap.get('author'), 80) || undefined
  const rawAuthorUrl = headerMap.get('authorurl')
  const authorURL = rawAuthorUrl ? validateSafePublicUrl(rawAuthorUrl, false) : undefined
  if (rawAuthorUrl && !authorURL) {
    issues.push({
      severity: 'warning',
      code: 'unsafe-author-url',
      field: 'authorURL',
      message: 'Rejected unsafe or credential-bearing @raycast.authorURL'
    })
  }

  const rawIcon = headerMap.get('icon')
  const rawIconDark = headerMap.get('icondark')
  if (rawIcon && rawIcon.includes('..')) {
    issues.push({
      severity: 'warning',
      code: 'unsafe-icon-path',
      field: 'icon',
      message: 'Rejected parent-traversal @raycast.icon path; using default terminal icon'
    })
  }
  const icon = resolveScriptIcon(rawIcon, issues)

  const rawCwd = normalizeSingleLine(headerMap.get('currentdirectorypath'), 256)
  let currentDirectoryPath: string | undefined
  if (rawCwd) {
    if (rawCwd.includes('..') || rawCwd.includes('\0')) {
      issues.push({
        severity: 'warning',
        code: 'unsafe-current-directory',
        field: 'currentDirectoryPath',
        message: 'Ignored unsafe @raycast.currentDirectoryPath containing traversal characters'
      })
    } else {
      currentDirectoryPath = rawCwd
    }
  }

  const rawKeywords = (headerMap.get('keywords') ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
  const keywords = normalizeTags([title, packageName, ...rawKeywords], 16)

  // Static security & platform analysis (STRICTLY ZERO EXECUTION!)
  const securityRisks: string[] = []
  let riskLevel: 'low' | 'medium' | 'high' = 'low'
  for (const rule of SECURITY_RISK_PATTERNS) {
    if (rule.pattern.test(content)) {
      securityRisks.push(rule.id)
      if (rule.level === 'high') {
        riskLevel = 'high'
      } else if (riskLevel === 'low') {
        riskLevel = 'medium'
      }
    }
  }

  const containsHardcodedSecrets = containsSecret(content)
  if (containsHardcodedSecrets) {
    securityRisks.push('hardcoded-secret-detected')
    issues.push({
      severity: 'warning',
      code: 'hardcoded-secret-detected',
      message:
        'Script body appears to contain a hardcoded credential/token; consider moving secrets to Tuff Secret Vault or password arguments'
    })
  }

  // Enforce confirmation automatically for medium/high risk scripts
  const effectiveNeedsConfirmation = needsConfirmation || riskLevel !== 'low'
  if (!needsConfirmation && riskLevel !== 'low') {
    issues.push({
      severity: 'warning',
      code: 'auto-confirmation-enforced',
      message: `Automatically enabled confirmation prompt due to detected ${riskLevel}-risk command pattern(s): ${securityRisks.join(', ')}`
    })
  }

  const isDarwinOnly =
    ext === '.applescript' ||
    ext === '.swift' ||
    interpreter === 'osascript' ||
    interpreter === 'swift' ||
    /\b(?:osascript|pbcopy|pbpaste|open\s+-a)\b/.test(content)

  const metadata: ParsedRaycastScriptMetadata = {
    schemaVersion,
    title: title || path.basename(relativePath),
    mode,
    ...(packageName ? { packageName } : {}),
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    ...(authorURL ? { authorURL } : {}),
    ...(rawIcon ? { icon: rawIcon } : {}),
    ...(rawIconDark ? { iconDark: rawIconDark } : {}),
    ...(currentDirectoryPath ? { currentDirectoryPath } : {}),
    needsConfirmation: effectiveNeedsConfirmation,
    ...(refreshTimeRaw ? { refreshTimeRaw } : {}),
    ...(refreshIntervalMs !== undefined ? { refreshIntervalMs } : {}),
    keywords,
    arguments: parsedArgs,
    ...(shebangParsed.shebang ? { shebang: shebangParsed.shebang } : {}),
    interpreter,
    interpreterArgs: shebangParsed.interpreterArgs
  }

  const hasErrors = issues.some((issue) => issue.severity === 'error')
  if (hasErrors || !title) {
    return {
      relativePath,
      valid: false,
      metadata,
      issues
    }
  }

  const fingerprint = `launcher:raycast:script:${sha256Hex(
    ['raycast-script', relativePath.toLowerCase(), title.toLowerCase(), packageName ?? ''].join(
      '\u001f'
    )
  ).slice(0, 24)}`
  const id = `rc-script-${fingerprint.split(':').pop()!.slice(0, 16)}`
  const tuffMode = RAYCAST_MODE_TO_TUFF[mode]

  const tuffAction = sanitizeDeclarativeAction({
    id: `run-${id}`,
    type: 'execute',
    label: `Run ${title}`.slice(0, 256),
    icon,
    group: riskLevel === 'high' ? 'danger' : 'primary',
    primary: true,
    ...(effectiveNeedsConfirmation
      ? {
          confirm: {
            title: `Run "${title}"?`.slice(0, 256),
            message:
              securityRisks.length > 0
                ? `This imported script command flagged security checks (${securityRisks.join(', ')}). Confirm execution?`
                : 'This imported Raycast script command requires confirmation before running.',
            confirmLabel: 'Run Script',
            destructive: riskLevel === 'high'
          }
        }
      : {}),
    payload: {
      scriptCommandId: id,
      mode: tuffMode
    }
  })!

  const slug = sanitizeSlug(packageName ? `${packageName}-${title}` : title, id, 40)
  const tuffManifestFeature: TuffPluginFeatureSkeleton = {
    id: slug,
    name: title,
    desc: description ?? `Imported Raycast Script Command (${mode})`,
    keywords: keywords.length > 0 ? [...keywords] : [slug],
    commands: [{ type: 'over', value: keywords.length > 0 ? [...keywords] : [slug] }]
  }

  const command: TuffCustomScriptCommand = {
    id,
    fingerprint,
    source: 'raycast-script-command',
    title,
    ...(description ? { description } : {}),
    ...(packageName ? { packageName } : {}),
    ...(author ? { author } : {}),
    keywords,
    icon,
    relativePath,
    ...(canonicalScriptPath ? { scriptPath: canonicalScriptPath } : {}),
    ...(shebangParsed.shebang ? { shebang: shebangParsed.shebang } : {}),
    interpreter,
    interpreterArgs: shebangParsed.interpreterArgs,
    execution: {
      argvStrategy: 'execFile',
      mode: tuffMode,
      raycastMode: mode,
      ...(refreshIntervalMs !== undefined && mode === 'inline' ? { refreshIntervalMs } : {}),
      requiresConfirmation: effectiveNeedsConfirmation,
      ...(currentDirectoryPath ? { currentDirectoryPath } : {}),
      arguments: parsedArgs
    },
    platform: isDarwinOnly ? 'darwin-only' : 'cross-platform',
    riskLevel,
    securityRisks,
    containsHardcodedSecrets,
    tuffAction,
    tuffManifestFeature
  }

  return {
    relativePath,
    valid: true,
    command,
    metadata,
    issues
  }
}

async function readScriptFileBounded(
  filePath: string,
  relativePath: string,
  canonicalRoot: string,
  maxBytes: number,
  degradedReasons: Set<ImportDegradedReason>,
  warnings: ImportWarning[]
): Promise<{ text: string; realPath: string } | null> {
  let lstat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    lstat = await fs.lstat(filePath)
  } catch {
    degradedReasons.add('path-not-readable')
    warnings.push({
      code: 'path-not-readable',
      message: 'Failed to stat script file',
      sourcePath: relativePath
    })
    return null
  }

  if (lstat.isSymbolicLink()) {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Rejected symbolic link inside script command directory',
      sourcePath: relativePath
    })
    return null
  }
  if (!lstat.isFile()) return null

  let realPath: string
  try {
    realPath = await fs.realpath(filePath)
  } catch {
    degradedReasons.add('symlink-escape-rejected')
    return null
  }
  if (!isPathWithinRoot(canonicalRoot, realPath)) {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Rejected script resolving outside selected directory',
      sourcePath: relativePath
    })
    return null
  }

  if (lstat.size > maxBytes) {
    degradedReasons.add('file-size-limit-exceeded')
    warnings.push({
      code: 'file-size-limit-exceeded',
      message: `Skipped script exceeding ${maxBytes} byte limit`,
      sourcePath: relativePath
    })
    return null
  }

  const openFlags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(filePath, openFlags)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || fdStat.size > maxBytes) {
      degradedReasons.add('file-size-limit-exceeded')
      return null
    }
    const buf = await handle.readFile()
    if (buf.byteLength > maxBytes) {
      degradedReasons.add('file-size-limit-exceeded')
      return null
    }
    // Reject binary files containing NUL bytes
    if (buf.includes(0)) return null
    return {
      text: buf.toString('utf8'),
      realPath
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    degradedReasons.add(code === 'ELOOP' ? 'symlink-escape-rejected' : 'path-not-readable')
    warnings.push({
      code: code === 'ELOOP' ? 'symlink-escape-rejected' : 'path-not-readable',
      message: `Failed to read script file (${code || 'IO_ERROR'})`,
      sourcePath: relativePath
    })
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export interface RaycastScriptTargetWriter {
  writeCustomScriptCommands: (
    commands: readonly TuffCustomScriptCommand[]
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
}

/**
 * Creates an idempotent writer persisting imported Raycast Script Commands into Tuff's
 * custom script commands storage file (`custom-script-commands.json`).
 */
export function createTuffCustomScriptTargetWriter(
  storeHandle: TargetPluginFileHandle,
  options: { now?: () => number } = {}
): RaycastScriptTargetWriter {
  const now = options.now ?? (() => Date.now())

  return {
    writeCustomScriptCommands(commands: readonly TuffCustomScriptCommand[]): WriteBatchOutcome {
      if (commands.length === 0) return { applied: 0, duplicates: 0 }

      const raw = storeHandle.getPluginFile(TUFF_CUSTOM_SCRIPTS_FILE) as Record<string, unknown>
      const existing: TuffCustomScriptCommand[] = Array.isArray(raw?.commands)
        ? (raw.commands.filter((c) => isPlainRecord(c)) as unknown as TuffCustomScriptCommand[])
        : []

      const existingFps = new Set(existing.map((c) => String(c.fingerprint ?? '').trim()))
      const existingIds = new Set(existing.map((c) => String(c.id ?? '').trim()))
      const next = [...existing]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const cmd of commands) {
        if (existingFps.has(cmd.fingerprint) || existingIds.has(cmd.id)) {
          duplicates += 1
          continue
        }
        if (next.length >= RAYCAST_SCRIPT_MAX_COMMANDS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `Reached ${RAYCAST_SCRIPT_MAX_COMMANDS} custom script command limit`,
            itemId: cmd.id
          })
          continue
        }
        next.push(cmd)
        existingFps.add(cmd.fingerprint)
        existingIds.add(cmd.id)
        applied += 1
      }

      if (applied > 0) {
        const saved = storeHandle.savePluginFile(TUFF_CUSTOM_SCRIPTS_FILE, {
          version: 1,
          updatedAt: now(),
          commands: next
        })
        if (!saved.success) {
          throw new Error(saved.error || 'CUSTOM_SCRIPT_STORE_WRITE_FAILED')
        }
      }

      return { applied, duplicates, skippedCapacity, warnings }
    }
  }
}

interface CachedScriptPreview {
  readonly report: RaycastScriptImportPreviewReport
  readonly commandMap: ReadonlyMap<string, TuffCustomScriptCommand>
}

export interface RaycastScriptImporterOptions {
  readonly now?: () => number
  readonly previewTtlMs?: number
  readonly maxFileSizeBytes?: number
}

/**
 * One-Click Raycast Script Commands directory importer.
 * Strictly read-only with ZERO execution during import, `O_NOFOLLOW` + canonical root
 * containment, full `@raycast.*` schema parsing, static security analysis, and idempotent apply.
 */
export class RaycastScriptCommandImporter {
  private readonly now: () => number
  private readonly previewTtlMs: number
  private readonly maxFileSizeBytes: number
  private readonly previews = new Map<string, CachedScriptPreview>()
  private readonly appliedFingerprints = new Set<string>()

  constructor(options: RaycastScriptImporterOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.previewTtlMs = options.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_BYTES
  }

  /**
   * Scans a user-selected Raycast Script Commands directory (or single script file) read-only,
   * validates all `@raycast.*` metadata without executing any script, and returns a dry-run preview.
   */
  async previewDirectory(
    inputPath: string,
    readOptions: BoundedReadOptions = {}
  ): Promise<RaycastScriptImportPreviewReport> {
    const createdAt = this.now()
    const expiresAt = createdAt + this.previewTtlMs
    const previewId = crypto.randomUUID()
    const maxBytes = readOptions.maxFileSizeBytes ?? this.maxFileSizeBytes
    const maxDepth = readOptions.maxDepth ?? DEFAULT_MAX_SCAN_DEPTH
    const maxFiles = readOptions.maxFiles ?? DEFAULT_MAX_SCAN_FILES

    const degradedReasons = new Set<ImportDegradedReason>()
    const warnings: ImportWarning[] = []
    const commands: TuffCustomScriptCommand[] = []
    const invalidScripts: Array<{
      relativePath: string
      issues: readonly RaycastScriptValidationIssue[]
    }> = []

    const trimmedInput = String(inputPath ?? '').trim()
    let rootLstat: Awaited<ReturnType<typeof fs.lstat>>
    try {
      if (!trimmedInput) throw Object.assign(new Error('empty'), { code: 'ENOENT' })
      rootLstat = await fs.lstat(trimmedInput)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      const reason: ImportDegradedReason =
        code === 'ENOENT' || code === 'ENOTDIR' ? 'source-not-found' : 'path-not-readable'
      degradedReasons.add(reason)
      warnings.push({
        code: reason,
        message: `Script directory is not accessible (${code || 'UNREADABLE'})`,
        sourcePath: trimmedInput
      })
      return this.buildReport({
        previewId,
        sourcePath: trimmedInput,
        createdAt,
        expiresAt,
        status: 'failed',
        degradedReasons: Array.from(degradedReasons),
        commands: [],
        invalidScripts: [],
        warnings,
        totalScannedFiles: 0,
        totalScriptCandidates: 0
      })
    }

    if (rootLstat.isSymbolicLink()) {
      degradedReasons.add('symlink-escape-rejected')
      warnings.push({
        code: 'symlink-escape-rejected',
        message: 'Refused to import script commands from a symbolic link root',
        sourcePath: path.basename(trimmedInput)
      })
      return this.buildReport({
        previewId,
        sourcePath: trimmedInput,
        createdAt,
        expiresAt,
        status: 'failed',
        degradedReasons: Array.from(degradedReasons),
        commands: [],
        invalidScripts: [],
        warnings,
        totalScannedFiles: 0,
        totalScriptCandidates: 0
      })
    }

    const canonicalRoot = await fs.realpath(trimmedInput)
    const candidateFiles: Array<{ fullPath: string; relativePath: string }> = []
    let totalScannedFiles = 0

    if (rootLstat.isFile()) {
      totalScannedFiles = 1
      candidateFiles.push({ fullPath: canonicalRoot, relativePath: path.basename(canonicalRoot) })
    } else if (rootLstat.isDirectory()) {
      const queue: Array<{ dirPath: string; relPrefix: string; depth: number }> = [
        { dirPath: canonicalRoot, relPrefix: '', depth: 0 }
      ]
      while (queue.length > 0 && totalScannedFiles < maxFiles) {
        const current = queue.shift()!
        let entries: Array<import('node:fs').Dirent>
        try {
          entries = await fs.readdir(current.dirPath, { withFileTypes: true })
        } catch {
          degradedReasons.add('path-not-readable')
          warnings.push({
            code: 'path-not-readable',
            message: 'Unable to enumerate script subdirectory',
            sourcePath: current.relPrefix || '.'
          })
          continue
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if (totalScannedFiles >= maxFiles) {
            degradedReasons.add('item-count-limit-exceeded')
            break
          }
          const fullPath = path.join(current.dirPath, entry.name)
          const relPath = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name
          if (entry.isSymbolicLink()) {
            degradedReasons.add('symlink-escape-rejected')
            warnings.push({
              code: 'symlink-escape-rejected',
              message: 'Skipped symbolic link inside script commands directory',
              sourcePath: relPath
            })
            continue
          }
          if (entry.isDirectory()) {
            if (SKIPPED_DIRS.has(entry.name.toLowerCase()) || current.depth >= maxDepth) continue
            const dirReal = await fs.realpath(fullPath).catch(() => null)
            if (!dirReal || !isPathWithinRoot(canonicalRoot, dirReal)) {
              degradedReasons.add('symlink-escape-rejected')
              continue
            }
            queue.push({ dirPath: dirReal, relPrefix: relPath, depth: current.depth + 1 })
            continue
          }
          if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase()
            // Accept known script extensions OR extensionless files (shebang-inspected safely)
            if (ext && !KNOWN_SCRIPT_EXTENSIONS.has(ext)) continue
            totalScannedFiles += 1
            candidateFiles.push({ fullPath, relativePath: relPath })
          }
        }
      }
    }

    let totalScriptCandidates = 0
    const seenFingerprints = new Set<string>()

    for (const candidate of candidateFiles) {
      const read = await readScriptFileBounded(
        candidate.fullPath,
        candidate.relativePath,
        canonicalRoot,
        maxBytes,
        degradedReasons,
        warnings
      )
      if (!read) continue
      if (!read.text.includes('@raycast.')) continue

      totalScriptCandidates += 1
      const outcome = parseRaycastScriptCommandContent(
        read.text,
        candidate.relativePath,
        read.realPath
      )
      if (outcome.valid && outcome.command) {
        if (!seenFingerprints.has(outcome.command.fingerprint)) {
          seenFingerprints.add(outcome.command.fingerprint)
          commands.push(outcome.command)
        }
        for (const issue of outcome.issues) {
          if (issue.severity === 'warning') {
            warnings.push({
              code: issue.code,
              message: issue.message,
              sourcePath: candidate.relativePath,
              itemId: outcome.command.id
            })
          }
        }
      } else {
        invalidScripts.push({
          relativePath: candidate.relativePath,
          issues: outcome.issues
        })
        degradedReasons.add('partial-parse-errors')
        warnings.push({
          code: 'invalid-raycast-script-command',
          message: `Skipped invalid Raycast script "${candidate.relativePath}": ${outcome.issues.map((i) => i.message).join('; ')}`,
          sourcePath: candidate.relativePath
        })
      }
    }

    const report = this.buildReport({
      previewId,
      sourcePath: canonicalRoot,
      createdAt,
      expiresAt,
      status: degradedReasons.size > 0 ? 'degraded' : 'ready',
      degradedReasons: Array.from(degradedReasons),
      commands,
      invalidScripts,
      warnings,
      totalScannedFiles,
      totalScriptCandidates
    })

    this.cachePreview(report)
    return report
  }

  /**
   * Idempotently converts and persists selected Raycast Script Commands into Tuff custom
   * script commands. Fails closed on unknown/expired previewId, unknown selection ids, or
   * storage errors.
   */
  async applyImport(
    previewId: string,
    targetWriter: RaycastScriptTargetWriter,
    selectedIds?: readonly string[]
  ): Promise<ApplyRaycastScriptImportResult> {
    const normalizedId = String(previewId ?? '').trim()
    const fail = (
      errors: readonly { code: string; message: string; itemId?: string }[]
    ): ApplyRaycastScriptImportResult => ({
      success: false,
      previewId: normalizedId,
      applied: 0,
      skipped: { duplicates: 0, unselected: 0, capacity: 0 },
      errors,
      warnings: []
    })

    const cached = this.previews.get(normalizedId)
    if (!cached) {
      return fail([
        { code: 'PREVIEW_NOT_FOUND', message: 'Script import preview not found or cleared' }
      ])
    }
    if (this.now() > cached.report.expiresAt) {
      this.previews.delete(normalizedId)
      return fail([
        { code: 'PREVIEW_EXPIRED', message: 'Script import preview expired; scan again' }
      ])
    }
    if (!targetWriter || typeof targetWriter.writeCustomScriptCommands !== 'function') {
      return fail([
        { code: 'TARGET_WRITER_REQUIRED', message: 'Valid RaycastScriptTargetWriter is required' }
      ])
    }

    const ids =
      selectedIds !== undefined
        ? Array.from(new Set(selectedIds.map((s) => String(s ?? '').trim()).filter(Boolean)))
        : Array.from(cached.commandMap.keys())

    if (ids.length === 0) {
      return fail([
        { code: 'NO_ITEMS_SELECTED', message: 'At least one script command must be selected' }
      ])
    }

    const unknownIds = ids.filter((id) => !cached.commandMap.has(id))
    if (unknownIds.length > 0) {
      return fail(
        unknownIds.map((itemId) => ({
          itemId,
          code: 'UNKNOWN_SELECTION_ID',
          message: `Selected script "${itemId}" does not belong to preview ${normalizedId}`
        }))
      )
    }

    const unselected = Math.max(0, cached.commandMap.size - ids.length)
    const toWrite: TuffCustomScriptCommand[] = []
    let duplicates = 0

    for (const id of ids) {
      const cmd = cached.commandMap.get(id)!
      if (this.appliedFingerprints.has(cmd.fingerprint)) {
        duplicates += 1
        continue
      }
      toWrite.push(cmd)
    }

    if (toWrite.length === 0) {
      return {
        success: true,
        previewId: normalizedId,
        applied: 0,
        skipped: { duplicates, unselected, capacity: 0 },
        errors: [],
        warnings: []
      }
    }

    try {
      const outcome = await targetWriter.writeCustomScriptCommands(toWrite)
      if ((outcome.skippedCapacity ?? 0) === 0) {
        for (const cmd of toWrite) this.appliedFingerprints.add(cmd.fingerprint)
      }
      return {
        success: true,
        previewId: normalizedId,
        applied: outcome.applied,
        skipped: {
          duplicates: duplicates + outcome.duplicates,
          unselected,
          capacity: outcome.skippedCapacity ?? 0
        },
        errors: [],
        warnings: outcome.warnings ?? []
      }
    } catch (error) {
      return {
        success: false,
        previewId: normalizedId,
        applied: 0,
        skipped: { duplicates, unselected, capacity: 0 },
        errors: [
          {
            code: 'APPLY_WRITE_FAILED',
            message:
              error instanceof Error ? error.message : 'Failed to save custom script commands'
          }
        ],
        warnings: []
      }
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
    status: RaycastScriptImportPreviewReport['status']
    degradedReasons: readonly ImportDegradedReason[]
    commands: readonly TuffCustomScriptCommand[]
    invalidScripts: readonly {
      relativePath: string
      issues: readonly RaycastScriptValidationIssue[]
    }[]
    warnings: readonly ImportWarning[]
    totalScannedFiles: number
    totalScriptCandidates: number
  }): RaycastScriptImportPreviewReport {
    const byMode: Record<RaycastScriptMode, number> = {
      fullOutput: 0,
      compact: 0,
      inline: 0,
      silent: 0
    }
    let darwinOnlyScripts = 0
    let highRiskScripts = 0
    let scriptsWithSecrets = 0

    for (const cmd of input.commands) {
      byMode[cmd.execution.raycastMode] += 1
      if (cmd.platform === 'darwin-only') darwinOnlyScripts += 1
      if (cmd.riskLevel === 'high') highRiskScripts += 1
      if (cmd.containsHardcodedSecrets) scriptsWithSecrets += 1
    }

    return {
      previewId: input.previewId,
      sourcePath: input.sourcePath,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      status: input.status,
      degradedReasons: input.degradedReasons,
      commands: input.commands,
      invalidScripts: input.invalidScripts,
      warnings: input.warnings,
      counts: {
        totalScannedFiles: input.totalScannedFiles,
        totalScriptCandidates: input.totalScriptCandidates,
        validScripts: input.commands.length,
        invalidScripts: input.invalidScripts.length,
        darwinOnlyScripts,
        highRiskScripts,
        scriptsWithSecrets,
        byMode
      }
    }
  }

  private cachePreview(report: RaycastScriptImportPreviewReport): void {
    const now = this.now()
    for (const [id, entry] of this.previews.entries()) {
      if (now > entry.report.expiresAt) this.previews.delete(id)
    }
    while (this.previews.size >= 32) {
      const oldest = this.previews.keys().next().value
      if (!oldest) break
      this.previews.delete(oldest)
    }

    const commandMap = new Map<string, TuffCustomScriptCommand>()
    for (const cmd of report.commands) {
      commandMap.set(cmd.id, cmd)
    }
    this.previews.set(report.previewId, { report, commandMap })
  }
}
