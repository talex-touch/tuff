import type { PluginPreferenceField } from '@talex-touch/utils/plugin'
import type {
  RaycastArgumentType,
  RaycastCommandMode,
  RaycastExtensionManifest,
  RaycastManifestArgument,
  RaycastManifestCommand,
  RaycastManifestDropdownOption,
  RaycastManifestPreference,
  RaycastManifestValidationIssue,
  RaycastManifestValidationResult,
  RaycastPreferenceType
} from './types'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

export const RAYCAST_MANIFEST_MAX_BYTES = 512 * 1024
export const RAYCAST_MAX_COMMANDS = 64
export const RAYCAST_MAX_PREFERENCES = 32
export const RAYCAST_MAX_ARGUMENTS = 3

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const ALLOWED_COMMAND_MODES = new Set<RaycastCommandMode>(['view', 'no-view', 'menu-bar'])
const ALLOWED_PREF_TYPES = new Set<RaycastPreferenceType>([
  'textfield',
  'password',
  'checkbox',
  'dropdown',
  'appPicker',
  'file',
  'directory'
])
const ALLOWED_ARG_TYPES = new Set<RaycastArgumentType>(['text', 'password', 'dropdown'])

const DISALLOWED_DEPENDENCIES = new Set([
  'electron',
  'keytar',
  '@libsql/client',
  'node-keytar',
  'ffi-napi',
  'ref-napi',
  'better-sqlite3',
  'robotjs'
])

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

function readCleanString(value: unknown, maxLen = 256): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.includes('\0') || hasControlChars(value)) return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) return undefined
  return trimmed
}

function readStringMap(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    if (typeof entry === 'string') {
      out[key] = entry.slice(0, 128)
    }
  }
  return out
}

function parseDropdownOptions(
  raw: unknown,
  fieldPath: string,
  issues: RaycastManifestValidationIssue[]
): RaycastManifestDropdownOption[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    issues.push({
      severity: 'error',
      code: 'invalid-dropdown-options',
      field: fieldPath,
      message: `${fieldPath} must define a non-empty data array`
    })
    return undefined
  }
  const options: RaycastManifestDropdownOption[] = []
  const seenValues = new Set<string>()
  for (let i = 0; i < raw.length && options.length < 64; i += 1) {
    const entry = raw[i]
    if (!isPlainRecord(entry)) continue
    const title = readCleanString(entry.title, 128)
    const value = readCleanString(entry.value, 128)
    if (!title || !value || seenValues.has(value)) continue
    seenValues.add(value)
    options.push({ title, value })
  }
  if (options.length === 0) {
    issues.push({
      severity: 'error',
      code: 'invalid-dropdown-options',
      field: fieldPath,
      message: `${fieldPath} contains no valid { title, value } options`
    })
    return undefined
  }
  return options
}

function parsePreferences(
  raw: unknown,
  scopePath: string,
  issues: RaycastManifestValidationIssue[]
): RaycastManifestPreference[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    issues.push({
      severity: 'error',
      code: 'invalid-preferences-array',
      field: scopePath,
      message: `${scopePath} must be an array`
    })
    return []
  }

  if (raw.length > RAYCAST_MAX_PREFERENCES) {
    issues.push({
      severity: 'warning',
      code: 'preferences-truncated',
      field: scopePath,
      message: `${scopePath} exceeds ${RAYCAST_MAX_PREFERENCES} entries; truncating excess entries`
    })
  }

  const parsed: RaycastManifestPreference[] = []
  const seenNames = new Set<string>()

  for (let i = 0; i < Math.min(raw.length, RAYCAST_MAX_PREFERENCES); i += 1) {
    const entry = raw[i]
    const fieldPath = `${scopePath}[${i}]`
    if (!isPlainRecord(entry)) {
      issues.push({
        severity: 'error',
        code: 'invalid-preference-entry',
        field: fieldPath,
        message: `${fieldPath} must be an object`
      })
      continue
    }

    const name = readCleanString(entry.name, 48)
    if (!name || !SLUG_RE.test(name) || FORBIDDEN_KEYS.has(name)) {
      issues.push({
        severity: 'error',
        code: 'invalid-preference-name',
        field: `${fieldPath}.name`,
        message: `${fieldPath}.name must be a valid identifier`
      })
      continue
    }
    if (seenNames.has(name)) {
      issues.push({
        severity: 'error',
        code: 'duplicate-preference-name',
        field: `${fieldPath}.name`,
        message: `Duplicate preference name "${name}"`
      })
      continue
    }

    const type = readCleanString(entry.type, 32) as RaycastPreferenceType | undefined
    if (!type || !ALLOWED_PREF_TYPES.has(type)) {
      issues.push({
        severity: 'error',
        code: 'unsupported-preference-type',
        field: `${fieldPath}.type`,
        message: `Unsupported preference type "${String(entry.type)}"`
      })
      continue
    }

    const title = readCleanString(entry.title, 128) ?? name
    const required = Boolean(entry.required)
    const description = readCleanString(entry.description, 512)
    const placeholder = readCleanString(entry.placeholder, 128)
    const label = readCleanString(entry.label, 128)

    let data: RaycastManifestDropdownOption[] | undefined
    if (type === 'dropdown') {
      data = parseDropdownOptions(entry.data, `${fieldPath}.data`, issues)
      if (!data) continue
    }

    let defaultVal: string | boolean | undefined
    if (type === 'password') {
      // Security invariant: never allow pre-populated non-empty default on password/secret preferences
      if (entry.default !== undefined && entry.default !== '') {
        issues.push({
          severity: 'warning',
          code: 'secret-default-stripped',
          field: `${fieldPath}.default`,
          message: `Stripped non-empty default on password preference "${name}"`
        })
      }
    } else if (type === 'checkbox') {
      if (typeof entry.default === 'boolean') defaultVal = entry.default
    } else if (typeof entry.default === 'string' && !hasControlChars(entry.default)) {
      defaultVal = entry.default.slice(0, 512)
    }

    seenNames.add(name)
    parsed.push({
      name,
      type,
      title,
      ...(description ? { description } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(label ? { label } : {}),
      required,
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      ...(data ? { data } : {})
    })
  }

  return parsed
}

function parseArguments(
  raw: unknown,
  scopePath: string,
  issues: RaycastManifestValidationIssue[]
): RaycastManifestArgument[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    issues.push({
      severity: 'error',
      code: 'invalid-arguments-array',
      field: scopePath,
      message: `${scopePath} must be an array`
    })
    return []
  }

  const parsed: RaycastManifestArgument[] = []
  const seenNames = new Set<string>()
  for (let i = 0; i < Math.min(raw.length, RAYCAST_MAX_ARGUMENTS); i += 1) {
    const entry = raw[i]
    const fieldPath = `${scopePath}[${i}]`
    if (!isPlainRecord(entry)) continue
    const name = readCleanString(entry.name, 48)
    const placeholder = readCleanString(entry.placeholder, 128)
    const type = readCleanString(entry.type, 24) as RaycastArgumentType | undefined
    if (!name || !SLUG_RE.test(name) || FORBIDDEN_KEYS.has(name) || seenNames.has(name)) {
      issues.push({
        severity: 'error',
        code: 'invalid-argument-name',
        field: `${fieldPath}.name`,
        message: `${fieldPath}.name is invalid or duplicated`
      })
      continue
    }
    if (!type || !ALLOWED_ARG_TYPES.has(type) || !placeholder) {
      issues.push({
        severity: 'error',
        code: 'invalid-argument-spec',
        field: fieldPath,
        message: `${fieldPath} requires valid type and placeholder`
      })
      continue
    }
    let data: RaycastManifestDropdownOption[] | undefined
    if (type === 'dropdown') {
      data = parseDropdownOptions(entry.data, `${fieldPath}.data`, issues)
      if (!data) continue
    }
    seenNames.add(name)
    parsed.push({
      name,
      type,
      placeholder,
      required: Boolean(entry.required),
      ...(data ? { data } : {})
    })
  }
  return parsed
}

/**
 * Converts validated Raycast manifest preferences into Tuff's canonical `PluginPreferenceField[]`
 * schema, preserving `password` -> `secret` isolation (zero plaintext defaults).
 */
export function mapRaycastPreferencesToTuff(
  preferences: readonly RaycastManifestPreference[],
  scopeFeatureId?: string
): PluginPreferenceField[] {
  const fields: PluginPreferenceField[] = []
  for (const pref of preferences) {
    const key = pref.name.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)
    if (!/^[a-zA-Z]/.test(key)) continue
    const base = {
      key,
      title: pref.title,
      ...(pref.description ? { description: pref.description } : {}),
      ...(pref.placeholder ? { placeholder: pref.placeholder } : {}),
      required: pref.required,
      ...(scopeFeatureId
        ? { scope: 'feature' as const, featureId: scopeFeatureId }
        : { scope: 'plugin' as const })
    }

    if (pref.type === 'password') {
      fields.push({ ...base, type: 'secret' })
    } else if (pref.type === 'checkbox') {
      fields.push({
        ...base,
        type: 'boolean',
        ...(pref.label ? { label: pref.label } : {}),
        ...(typeof pref.default === 'boolean' ? { default: pref.default } : {})
      })
    } else if (pref.type === 'dropdown' && pref.data && pref.data.length > 0) {
      const options = pref.data.map((opt) => ({ label: opt.title, value: opt.value }))
      const validDefault =
        typeof pref.default === 'string' && options.some((opt) => opt.value === pref.default)
          ? pref.default
          : undefined
      fields.push({
        ...base,
        type: 'select',
        options,
        ...(validDefault !== undefined ? { default: validDefault } : {})
      })
    } else if (pref.type === 'file' || pref.type === 'directory') {
      fields.push({
        ...base,
        type: pref.type,
        ...(typeof pref.default === 'string' ? { default: pref.default } : {})
      })
    } else {
      fields.push({
        ...base,
        type: 'text',
        ...(typeof pref.default === 'string' ? { default: pref.default } : {})
      })
    }
  }
  return fields
}

/**
 * Strictly validates a parsed Raycast extension `package.json` manifest.
 */
export function validateRaycastManifest(raw: unknown): RaycastManifestValidationResult {
  const issues: RaycastManifestValidationIssue[] = []
  if (!isPlainRecord(raw)) {
    return {
      valid: false,
      tuffPreferences: [],
      issues: [
        {
          severity: 'error',
          code: 'manifest-not-object',
          message: 'Raycast extension package.json must be a JSON object'
        }
      ],
      compatibility: 'unsupported-native'
    }
  }

  const name = readCleanString(raw.name, 64)
  if (!name || !SLUG_RE.test(name) || FORBIDDEN_KEYS.has(name)) {
    issues.push({
      severity: 'error',
      code: 'invalid-extension-name',
      field: 'name',
      message: 'Manifest "name" must be a non-empty alphanumeric/hyphen slug'
    })
  }

  const title = readCleanString(raw.title, 128) ?? name
  const description = readCleanString(raw.description, 512) ?? ''
  const author = readCleanString(raw.author, 64) ?? 'unknown'
  const owner = readCleanString(raw.owner, 64)
  const version = readCleanString(raw.version, 32) ?? '1.0.0'
  const license = readCleanString(raw.license, 64)
  const icon = readCleanString(raw.icon, 256)
  const isUnsafeIcon = Boolean(
    icon &&
    (icon.includes('..') ||
      path.isAbsolute(icon) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(icon) ||
      /^[a-zA-Z]:[\\/]/.test(icon))
  )

  if (isUnsafeIcon) {
    issues.push({
      severity: 'warning',
      code: 'unsafe-manifest-icon',
      field: 'icon',
      message: 'Manifest icon path must be a safe relative asset path (no URI schemes or traversal)'
    })
  }

  const dependencies = readStringMap(raw.dependencies)
  const devDependencies = readStringMap(raw.devDependencies)
  const allDeps = { ...(dependencies ?? {}), ...(devDependencies ?? {}) }
  let hasDisallowedNativeDep = false

  for (const depName of Object.keys(allDeps)) {
    const lower = depName.toLowerCase()
    if (DISALLOWED_DEPENDENCIES.has(lower) || lower.endsWith('.node')) {
      hasDisallowedNativeDep = true
      issues.push({
        severity: 'error',
        code: 'disallowed-host-dependency',
        field: `dependencies.${depName}`,
        message: `Extension declares forbidden native/host dependency "${depName}"`
      })
    }
  }

  if (!Array.isArray(raw.commands) || raw.commands.length === 0) {
    issues.push({
      severity: 'error',
      code: 'missing-commands',
      field: 'commands',
      message: 'Raycast manifest must declare at least one command in "commands"'
    })
  }

  const commands: RaycastManifestCommand[] = []
  const seenCommandNames = new Set<string>()
  let hasUnsupportedNativeCommand = false
  let hasMenuBarCommand = false

  if (Array.isArray(raw.commands)) {
    if (raw.commands.length > RAYCAST_MAX_COMMANDS) {
      issues.push({
        severity: 'warning',
        code: 'commands-truncated',
        field: 'commands',
        message: `Manifest exceeds ${RAYCAST_MAX_COMMANDS} commands; truncating excess entries`
      })
    }

    for (let i = 0; i < Math.min(raw.commands.length, RAYCAST_MAX_COMMANDS); i += 1) {
      const entry = raw.commands[i]
      const fieldPath = `commands[${i}]`
      if (!isPlainRecord(entry)) {
        issues.push({
          severity: 'error',
          code: 'invalid-command-entry',
          field: fieldPath,
          message: `${fieldPath} must be an object`
        })
        continue
      }

      const cmdName = readCleanString(entry.name, 64)
      if (!cmdName || !SLUG_RE.test(cmdName) || FORBIDDEN_KEYS.has(cmdName)) {
        issues.push({
          severity: 'error',
          code: 'invalid-command-name',
          field: `${fieldPath}.name`,
          message: `${fieldPath}.name must be a safe command slug`
        })
        continue
      }
      if (seenCommandNames.has(cmdName)) {
        issues.push({
          severity: 'error',
          code: 'duplicate-command-name',
          field: `${fieldPath}.name`,
          message: `Duplicate command name "${cmdName}"`
        })
        continue
      }

      const cmdTitle = readCleanString(entry.title, 128)
      if (!cmdTitle) {
        issues.push({
          severity: 'error',
          code: 'missing-command-title',
          field: `${fieldPath}.title`,
          message: `${fieldPath}.title is required`
        })
        continue
      }

      const rawMode = readCleanString(entry.mode, 32)
      if (rawMode === 'swift' || entry.language === 'swift') {
        hasUnsupportedNativeCommand = true
        issues.push({
          severity: 'error',
          code: 'unsupported-swift-command',
          field: `${fieldPath}.mode`,
          message: `Command "${cmdName}" requires macOS Swift native runtime and cannot run in Tuff sandbox`
        })
        continue
      }

      const mode = rawMode as RaycastCommandMode | undefined
      if (!mode || !ALLOWED_COMMAND_MODES.has(mode)) {
        issues.push({
          severity: 'error',
          code: 'unsupported-command-mode',
          field: `${fieldPath}.mode`,
          message: `Command "${cmdName}" has unsupported mode "${String(entry.mode)}"`
        })
        continue
      }
      if (mode === 'menu-bar') {
        hasMenuBarCommand = true
      }

      const subtitle = readCleanString(entry.subtitle, 128)
      const cmdDesc = readCleanString(entry.description, 512)
      const interval = readCleanString(entry.interval, 32)
      const keywords = Array.isArray(entry.keywords)
        ? entry.keywords
            .map((kw) => readCleanString(kw, 48))
            .filter((kw): kw is string => Boolean(kw))
            .slice(0, 16)
        : undefined
      const cmdPrefs = parsePreferences(entry.preferences, `${fieldPath}.preferences`, issues)
      const cmdArgs = parseArguments(entry.arguments, `${fieldPath}.arguments`, issues)

      seenCommandNames.add(cmdName)
      commands.push({
        name: cmdName,
        title: cmdTitle,
        ...(subtitle ? { subtitle } : {}),
        ...(cmdDesc ? { description: cmdDesc } : {}),
        mode,
        ...(keywords && keywords.length > 0 ? { keywords } : {}),
        ...(typeof entry.disabledByDefault === 'boolean'
          ? { disabledByDefault: entry.disabledByDefault }
          : {}),
        ...(interval ? { interval } : {}),
        ...(cmdPrefs.length > 0 ? { preferences: cmdPrefs } : {}),
        ...(cmdArgs.length > 0 ? { arguments: cmdArgs } : {})
      })
    }
  }

  const extensionPreferences = parsePreferences(raw.preferences, 'preferences', issues)
  const tuffPreferences: PluginPreferenceField[] = [
    ...mapRaycastPreferencesToTuff(extensionPreferences),
    ...commands.flatMap((cmd) => mapRaycastPreferencesToTuff(cmd.preferences ?? [], cmd.name))
  ]

  const categories = Array.isArray(raw.categories)
    ? raw.categories.map((c) => readCleanString(c, 48)).filter((c): c is string => Boolean(c))
    : undefined
  const platforms = Array.isArray(raw.platforms)
    ? raw.platforms.map((p) => readCleanString(p, 32)).filter((p): p is string => Boolean(p))
    : undefined

  const hasErrors = issues.some((issue) => issue.severity === 'error')
  const compatibility: RaycastManifestValidationResult['compatibility'] =
    hasUnsupportedNativeCommand || hasDisallowedNativeDep
      ? 'unsupported-native'
      : hasMenuBarCommand
        ? 'partial'
        : 'supported'

  if (hasErrors || !name || !title || commands.length === 0) {
    return {
      valid: false,
      tuffPreferences,
      issues,
      compatibility
    }
  }

  const manifest: RaycastExtensionManifest = {
    name,
    title,
    description,
    author,
    ...(owner ? { owner } : {}),
    version,
    ...(license ? { license } : {}),
    ...(icon && !isUnsafeIcon ? { icon } : {}),
    ...(categories && categories.length > 0 ? { categories } : {}),
    ...(platforms && platforms.length > 0 ? { platforms } : {}),
    commands,
    ...(extensionPreferences.length > 0 ? { preferences: extensionPreferences } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(devDependencies ? { devDependencies } : {})
  }

  return {
    valid: true,
    manifest,
    tuffPreferences,
    issues,
    compatibility
  }
}

function isWithinCanonicalRoot(canonicalRoot: string, candidateReal: string): boolean {
  const rel = path.relative(canonicalRoot, candidateReal)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Reads and validates a local Raycast extension directory's `package.json` strictly read-only,
 * enforcing `O_NOFOLLOW` + canonical root containment and 512 KiB size bounds.
 */
export async function loadRaycastExtensionManifestFromDir(
  extensionDir: string
): Promise<RaycastManifestValidationResult & { readonly canonicalRoot?: string }> {
  const normalizedDir = String(extensionDir ?? '').trim()
  if (!normalizedDir) {
    return {
      valid: false,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'invalid-extension-dir',
          message: 'Extension directory path must be non-empty'
        }
      ]
    }
  }

  let dirStat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    dirStat = await fs.lstat(normalizedDir)
  } catch {
    return {
      valid: false,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'extension-dir-not-found',
          message: 'Raycast extension directory does not exist or is unreadable'
        }
      ]
    }
  }

  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return {
      valid: false,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'symlink-escape-rejected',
          message: 'Raycast extension root must be a real directory (not a symbolic link)'
        }
      ]
    }
  }

  const canonicalRoot = await fs.realpath(normalizedDir)
  const manifestPath = path.join(canonicalRoot, 'package.json')

  let manifestLstat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    manifestLstat = await fs.lstat(manifestPath)
  } catch {
    return {
      valid: false,
      canonicalRoot,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'manifest-not-found',
          message: 'Raycast extension folder does not contain package.json'
        }
      ]
    }
  }

  if (manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) {
    return {
      valid: false,
      canonicalRoot,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'symlink-escape-rejected',
          message: 'package.json cannot be a symbolic link'
        }
      ]
    }
  }

  const realManifest = await fs.realpath(manifestPath)
  if (!isWithinCanonicalRoot(canonicalRoot, realManifest)) {
    return {
      valid: false,
      canonicalRoot,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'symlink-escape-rejected',
          message: 'package.json resolves outside extension root'
        }
      ]
    }
  }

  if (manifestLstat.size > RAYCAST_MANIFEST_MAX_BYTES) {
    return {
      valid: false,
      canonicalRoot,
      tuffPreferences: [],
      compatibility: 'unsupported-native',
      issues: [
        {
          severity: 'error',
          code: 'manifest-too-large',
          message: `package.json exceeds ${RAYCAST_MANIFEST_MAX_BYTES} byte limit`
        }
      ]
    }
  }

  const openFlags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(manifestPath, openFlags)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || fdStat.size > RAYCAST_MANIFEST_MAX_BYTES) {
      return {
        valid: false,
        canonicalRoot,
        tuffPreferences: [],
        compatibility: 'unsupported-native',
        issues: [
          {
            severity: 'error',
            code: 'manifest-too-large',
            message: 'package.json exceeded size bound during read'
          }
        ]
      }
    }
    const rawBuffer = await handle.readFile()
    if (rawBuffer.byteLength > RAYCAST_MANIFEST_MAX_BYTES) {
      return {
        valid: false,
        canonicalRoot,
        tuffPreferences: [],
        compatibility: 'unsupported-native',
        issues: [
          {
            severity: 'error',
            code: 'manifest-too-large',
            message: 'package.json exceeded size bound'
          }
        ]
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBuffer.toString('utf8')) as unknown
    } catch {
      return {
        valid: false,
        canonicalRoot,
        tuffPreferences: [],
        compatibility: 'unsupported-native',
        issues: [
          {
            severity: 'error',
            code: 'manifest-malformed-json',
            message: 'package.json is not valid JSON'
          }
        ]
      }
    }
    const validation = validateRaycastManifest(parsed)
    return {
      ...validation,
      canonicalRoot
    }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
