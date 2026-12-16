import type {
  TuffDeclarativeLayout,
  TuffEmptyStateSpec,
  TuffFormSpec
} from '@talex-touch/utils/core-box'
import type {
  PluginPreferenceField,
  PluginPreferencePrimitiveValue,
  PluginPreferenceValues
} from '@talex-touch/utils/plugin'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  CoreBoxPluginFormSubmitRequest,
  CoreBoxPluginFormSubmitResponse,
  CoreBoxPluginUiStatePayload,
  PluginPreferencesCheckRequiredRequest,
  PluginPreferencesCheckRequiredResponse,
  PluginPreferencesGetSchemaRequest,
  PluginPreferencesGetSchemaResponse,
  PluginPreferencesOpenRequest,
  PluginPreferencesOpenResponse,
  PluginPreferencesSaveRequest,
  PluginPreferencesSaveResponse
} from '../../../shared/plugin-declarative-ui'
import type {
  PluginBusinessDeclarativeUiHost,
  PluginBusinessNotificationHost,
  PluginBusinessPreferencesHost,
  PluginBusinessSecureStore
} from './host/plugin-business-capabilities'
import fs from 'node:fs'
import path from 'node:path'
import {
  redactFormValuesForLog,
  sanitizeDeclarativeLayout,
  sanitizeEmptyStateSpec,
  sanitizeMenuBarSpec,
  validateFormSpec
} from '@talex-touch/utils/core-box'
import {
  applyPreferenceDefaults,
  getApplicablePreferences,
  getMissingRequiredPreferences,
  partitionPreferenceValues,
  validatePluginPreferencesSchema
} from '@talex-touch/utils/plugin'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { AppEvents } from '@talex-touch/utils/transport/events'
import * as electron from 'electron'
import {
  coreBoxPluginFormSubmitEvent,
  coreBoxPluginUiStateEvent,
  pluginPreferencesCheckRequiredEvent,
  pluginPreferencesGetSchemaEvent,
  pluginPreferencesOpenEvent,
  pluginPreferencesSaveEvent
} from '../../../shared/plugin-declarative-ui'
import { TalexEvents, touchEventBus } from '../../core/eventbus/touch-event'
import { createLogger } from '../../utils/logger'
import { getSecureStoreValueStrict, setSecureStoreValue } from '../../utils/secure-store'
import { pluginBusinessSecretPrefix } from './host/plugin-business-capabilities'
import { PluginMenuBarBridge } from './plugin-menubar-bridge'

const prefsLog = createLogger('PluginPreferences')

export const MAX_HELP_MARKDOWN_BYTES = 64 * 1024
export const PREFERENCES_FILE_NAME = 'preferences.json'
const DEFAULT_HELP_FILE = 'help.md'
const MAX_MANIFEST_BYTES = 512 * 1024

export interface PluginPreferencesLifecycleLike {
  onFormSubmit?: (
    formId: string,
    values: Record<string, unknown>,
    context?: { pluginName: string; featureId?: string | null }
  ) => unknown | Promise<unknown>
}

export function serializePluginManifestMetaForIpc(plugin: {
  declaredPermissions?: {
    required: string[]
    optional: string[]
    reasons: Record<string, string>
    localizedReasons?: Record<string, unknown>
  }
  preferences?: readonly PluginPreferenceField[]
  helpFile?: string
}): {
  declaredPermissions?: {
    required: string[]
    optional: string[]
    reasons: Record<string, string>
    localizedReasons?: Record<string, unknown>
  }
  preferences?: PluginPreferenceField[]
  helpFile?: string
} {
  return {
    declaredPermissions: plugin.declaredPermissions
      ? {
          required: [...plugin.declaredPermissions.required],
          optional: [...plugin.declaredPermissions.optional],
          reasons: { ...plugin.declaredPermissions.reasons },
          localizedReasons: plugin.declaredPermissions.localizedReasons
            ? { ...plugin.declaredPermissions.localizedReasons }
            : undefined
        }
      : undefined,
    preferences: plugin.preferences?.map((field) => ({ ...field })),
    helpFile: plugin.helpFile
  }
}

export interface PluginPreferencesPluginLike {
  readonly name: string
  readonly displayName?: string
  readonly pluginPath: string
  readonly preferences?: readonly PluginPreferenceField[]
  readonly helpFile?: string
  getDataPath(): string
  getFeatureLifeCycle?: () => unknown
  triggerFeatureExit?: () => Promise<void>
}

export interface PluginPreferencesServiceOptions {
  resolvePlugin(pluginName: string): PluginPreferencesPluginLike | undefined
  secureStoreRootPath: string
  secureStore: PluginBusinessSecureStore
  openMainWindowRoute?: (routePath: string) => boolean | Promise<boolean>
  onOnboardingEmptyState?: (
    pluginName: string,
    featureId: string | null,
    emptyState: TuffEmptyStateSpec
  ) => void | Promise<void>
}

interface ManifestPreferencesMetadata {
  readonly schema: readonly PluginPreferenceField[]
  readonly helpFile: string
}

interface CachedManifestMetadata {
  readonly mtimeMs: number
  readonly metadata: ManifestPreferencesMetadata
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isSafeRelativeHelpFile(relativePath: string): boolean {
  const trimmed = relativePath.trim()
  if (!trimmed || trimmed.length > 256 || hasControlChar(trimmed)) return false
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('//') ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)
  ) {
    return false
  }
  const normalized = trimmed.replaceAll('\\', '/')
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return false
  }
  return true
}

export function pluginPreferenceSecretKey(pluginName: string, key: string): string {
  return `${pluginBusinessSecretPrefix(pluginName)}pref.${key}`
}

function buildPluginPreferencesRoute(pluginName: string, featureId?: string): string {
  const base = `/plugin/${encodeURIComponent(pluginName)}?tab=preferences`
  const trimmedFeature = typeof featureId === 'string' ? featureId.trim() : ''
  if (!trimmedFeature) return base
  return `${base}&featureId=${encodeURIComponent(trimmedFeature)}`
}

function resolveFieldLabel(field: PluginPreferenceField): string {
  if (typeof field.title === 'string' && field.title.trim()) {
    return field.title.trim()
  }
  if (field.title && typeof field.title === 'object') {
    const record = field.title as unknown as Record<string, unknown>
    for (const candidate of [record['zh-CN'], record.zh, record['en-US'], record.en]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim()
      }
    }
    for (const value of Object.values(record)) {
      if (typeof value === 'string' && value.trim()) {
        return value.trim()
      }
    }
  }
  return field.key
}

function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z0-9_:-]{1,128}$/i.test(code)) {
      return code
    }
  }
  return 'PLUGIN_PREFERENCES_ERROR'
}

/**
 * Main-process service managing Declarative Plugin Preferences (`manifest.json#preferences`).
 *
 * Security invariants:
 * - Non-secret settings live in `<pluginDataDir>/preferences.json` (syncable).
 * - `type: 'secret'` values are routed EXCLUSIVELY to plugin-scoped `safeStorage` / `secureStore`
 *   under `${pluginBusinessSecretPrefix(pluginName)}pref.${key}` and are NEVER written to
 *   `preferences.json` or echoed to renderer settings UIs.
 * - Secret saves are fail-closed with rollback: if any secret persistence step fails, previously
 *   modified secrets in the batch are rolled back and `preferences.json` is NOT written.
 * - Optional `help.md` reads are path-confined inside `<pluginDir>` via `realpath` and bounded
 *   strictly to `<= 64 KiB`.
 */
export class PluginPreferencesService {
  private readonly manifestCache = new Map<string, CachedManifestMetadata>()
  private readonly resolvePlugin: PluginPreferencesServiceOptions['resolvePlugin']
  private readonly secureStoreRootPath: string
  private readonly secureStore: PluginBusinessSecureStore
  private readonly openMainWindowRoute?: PluginPreferencesServiceOptions['openMainWindowRoute']
  private readonly onOnboardingEmptyState?: PluginPreferencesServiceOptions['onOnboardingEmptyState']

  constructor(options: PluginPreferencesServiceOptions) {
    this.resolvePlugin = options.resolvePlugin
    this.secureStoreRootPath = options.secureStoreRootPath
    this.secureStore = options.secureStore
    this.openMainWindowRoute = options.openMainWindowRoute
    this.onOnboardingEmptyState = options.onOnboardingEmptyState
  }

  private getPluginOrNull(pluginName: string): PluginPreferencesPluginLike | null {
    const trimmed = typeof pluginName === 'string' ? pluginName.trim() : ''
    if (!trimmed) return null
    return this.resolvePlugin(trimmed) ?? null
  }

  private async loadManifestMetadata(
    plugin: PluginPreferencesPluginLike
  ): Promise<ManifestPreferencesMetadata> {
    if (Array.isArray(plugin.preferences)) {
      const validation = validatePluginPreferencesSchema(plugin.preferences)
      const schema = validation.valid ? [...plugin.preferences] : []
      if (!validation.valid) {
        prefsLog.warn('Plugin preferences schema rejected', {
          meta: { pluginName: plugin.name, issueCount: validation.errors.length }
        })
      }
      const helpFile =
        typeof plugin.helpFile === 'string' && plugin.helpFile.trim()
          ? plugin.helpFile.trim()
          : DEFAULT_HELP_FILE
      return { schema, helpFile }
    }

    const manifestPath = path.join(plugin.pluginPath, 'manifest.json')
    try {
      const stat = await fs.promises.stat(manifestPath)
      if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
        return { schema: [], helpFile: DEFAULT_HELP_FILE }
      }
      const cached = this.manifestCache.get(manifestPath)
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        return cached.metadata
      }
      const rawText = await fs.promises.readFile(manifestPath, 'utf8')
      const parsed = JSON.parse(rawText) as unknown
      if (!isPlainRecord(parsed)) {
        return { schema: [], helpFile: DEFAULT_HELP_FILE }
      }

      let schema: PluginPreferenceField[] = []
      if (parsed.preferences !== undefined) {
        const validation = validatePluginPreferencesSchema(parsed.preferences)
        if (validation.valid) {
          schema = [...(parsed.preferences as PluginPreferenceField[])]
        } else {
          prefsLog.warn('Plugin manifest preferences schema rejected', {
            meta: { pluginName: plugin.name, issueCount: validation.errors.length }
          })
        }
      }

      const helpFile =
        typeof parsed.helpFile === 'string' && parsed.helpFile.trim()
          ? parsed.helpFile.trim()
          : DEFAULT_HELP_FILE

      const metadata: ManifestPreferencesMetadata = { schema, helpFile }
      this.manifestCache.set(manifestPath, { mtimeMs: stat.mtimeMs, metadata })
      return metadata
    } catch {
      return { schema: [], helpFile: DEFAULT_HELP_FILE }
    }
  }

  private getPreferencesFilePath(plugin: PluginPreferencesPluginLike): string {
    return path.join(plugin.getDataPath(), PREFERENCES_FILE_NAME)
  }

  private async readRawSettings(
    plugin: PluginPreferencesPluginLike
  ): Promise<Record<string, unknown>> {
    const filePath = this.getPreferencesFilePath(plugin)
    try {
      const stat = await fs.promises.stat(filePath)
      if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
        return {}
      }
      const raw = await fs.promises.readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return isPlainRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  private async writeSettingsFile(
    plugin: PluginPreferencesPluginLike,
    settings: PluginPreferenceValues
  ): Promise<void> {
    const filePath = this.getPreferencesFilePath(plugin)
    const dirPath = path.dirname(filePath)
    await fs.promises.mkdir(dirPath, { recursive: true, mode: 0o700 })
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    const payload = `${JSON.stringify(settings, null, 2)}\n`
    try {
      await fs.promises.writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 })
      await fs.promises.rename(tempPath, filePath)
    } catch (error) {
      await fs.promises.rm(tempPath, { force: true }).catch(() => {})
      throw error
    }
  }

  private async readSecretPresence(
    pluginName: string,
    schema: readonly PluginPreferenceField[]
  ): Promise<Record<string, boolean>> {
    const presence: Record<string, boolean> = {}
    for (const field of schema) {
      if (field.type !== 'secret') continue
      try {
        const value = await this.secureStore.get(
          this.secureStoreRootPath,
          pluginPreferenceSecretKey(pluginName, field.key)
        )
        presence[field.key] = typeof value === 'string' && value.length > 0
      } catch {
        presence[field.key] = false
      }
    }
    return presence
  }

  async readHelpMarkdown(
    plugin: PluginPreferencesPluginLike,
    configuredHelpFile?: string
  ): Promise<string | null> {
    const relativeHelpFile = configuredHelpFile ?? DEFAULT_HELP_FILE
    if (!isSafeRelativeHelpFile(relativeHelpFile)) {
      return null
    }
    try {
      const canonicalRoot = await fs.promises.realpath(plugin.pluginPath)
      const targetCandidate = path.resolve(canonicalRoot, relativeHelpFile)
      const canonicalTarget = await fs.promises.realpath(targetCandidate)
      const rel = path.relative(canonicalRoot, canonicalTarget)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return null
      }
      const stat = await fs.promises.stat(canonicalTarget)
      if (!stat.isFile() || stat.size > MAX_HELP_MARKDOWN_BYTES) {
        return null
      }
      const handle = await fs.promises.open(canonicalTarget, 'r')
      try {
        const buffer = Buffer.allocUnsafe(stat.size)
        const { bytesRead } = await handle.read(buffer, 0, stat.size, 0)
        if (bytesRead > MAX_HELP_MARKDOWN_BYTES) {
          return null
        }
        return buffer.subarray(0, bytesRead).toString('utf8')
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
  }

  async getSchema(pluginName: string): Promise<PluginPreferencesGetSchemaResponse> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) {
      return {
        schema: [],
        helpMarkdown: null,
        settings: {},
        secretPresence: {},
        missingRequired: []
      }
    }
    const { schema, helpFile } = await this.loadManifestMetadata(plugin)
    const [rawSettings, secretPresence, helpMarkdown] = await Promise.all([
      this.readRawSettings(plugin),
      this.readSecretPresence(plugin.name, schema),
      this.readHelpMarkdown(plugin, helpFile)
    ])
    const settings = applyPreferenceDefaults(schema, rawSettings)
    const missingRequired = getMissingRequiredPreferences(schema, settings, secretPresence)
    return {
      schema: [...schema],
      helpMarkdown,
      settings,
      secretPresence,
      missingRequired
    }
  }

  async save(
    pluginName: string,
    values: Record<string, unknown>
  ): Promise<PluginPreferencesSaveResponse> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) {
      return {
        ok: false,
        settings: {},
        secretPresence: {},
        error: `Plugin "${pluginName}" not found`
      }
    }
    if (!isPlainRecord(values)) {
      const current = await this.getSchema(plugin.name)
      return {
        ok: false,
        settings: current.settings,
        secretPresence: current.secretPresence,
        error: 'Preference values must be a plain object'
      }
    }

    const { schema } = await this.loadManifestMetadata(plugin)
    const rawSettings = await this.readRawSettings(plugin)
    const currentSettings = applyPreferenceDefaults(schema, rawSettings)
    const currentPresence = await this.readSecretPresence(plugin.name, schema)

    const partitioned = partitionPreferenceValues(schema, values)
    if (partitioned.invalidKeys.length > 0) {
      return {
        ok: false,
        settings: currentSettings,
        secretPresence: currentPresence,
        error: `Invalid preference values for: ${partitioned.invalidKeys.join(', ')}`
      }
    }

    const secretEntries = Object.entries(partitioned.secrets)
    const previousSecrets = new Map<string, string | null>()
    const committedSecretKeys: string[] = []

    const rollbackSecrets = async (): Promise<void> => {
      for (let index = committedSecretKeys.length - 1; index >= 0; index -= 1) {
        const key = committedSecretKeys[index]!
        const previous = previousSecrets.get(key) ?? null
        try {
          await this.secureStore.set(
            this.secureStoreRootPath,
            pluginPreferenceSecretKey(plugin.name, key),
            previous
          )
        } catch {
          prefsLog.warn('Failed to roll back plugin secret preference', {
            meta: { pluginName: plugin.name, key }
          })
        }
      }
    }

    if (secretEntries.length > 0) {
      for (const [key] of secretEntries) {
        try {
          const existing = await this.secureStore.get(
            this.secureStoreRootPath,
            pluginPreferenceSecretKey(plugin.name, key)
          )
          previousSecrets.set(key, existing)
        } catch {
          return {
            ok: false,
            settings: currentSettings,
            secretPresence: currentPresence,
            error: 'Encrypted secret storage is unavailable'
          }
        }
      }

      for (const [key, secretValue] of secretEntries) {
        try {
          const persisted = await this.secureStore.set(
            this.secureStoreRootPath,
            pluginPreferenceSecretKey(plugin.name, key),
            secretValue
          )
          if (persisted !== true) {
            await rollbackSecrets()
            return {
              ok: false,
              settings: currentSettings,
              secretPresence: currentPresence,
              error: 'Failed to persist encrypted secret preference'
            }
          }
          committedSecretKeys.push(key)
        } catch {
          await rollbackSecrets()
          return {
            ok: false,
            settings: currentSettings,
            secretPresence: currentPresence,
            error: 'Failed to persist encrypted secret preference'
          }
        }
      }
    }

    const secretKeySet = new Set(
      schema.filter((field) => field.type === 'secret').map((field) => field.key)
    )
    const nextStoredSettings: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(rawSettings)) {
      if (!secretKeySet.has(key)) {
        nextStoredSettings[key] = value
      }
    }
    for (const [key, value] of Object.entries(partitioned.settings)) {
      if (!secretKeySet.has(key)) {
        nextStoredSettings[key] = value
      }
    }
    const sanitizedSettingsToWrite = applyPreferenceDefaults(schema, nextStoredSettings)

    if (Object.keys(partitioned.settings).length > 0 || secretEntries.length === 0) {
      try {
        await this.writeSettingsFile(plugin, sanitizedSettingsToWrite)
      } catch {
        await rollbackSecrets()
        return {
          ok: false,
          settings: currentSettings,
          secretPresence: currentPresence,
          error: 'Failed to persist plugin preferences'
        }
      }
    }

    const nextPresence = await this.readSecretPresence(plugin.name, schema)
    return {
      ok: true,
      settings: sanitizedSettingsToWrite,
      secretPresence: nextPresence
    }
  }

  async checkRequired(
    pluginName: string,
    featureId?: string
  ): Promise<PluginPreferencesCheckRequiredResponse> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) {
      return { ready: true, missing: [], helpMarkdown: null }
    }
    const { schema, helpFile } = await this.loadManifestMetadata(plugin)
    const [rawSettings, secretPresence] = await Promise.all([
      this.readRawSettings(plugin),
      this.readSecretPresence(plugin.name, schema)
    ])
    const missing = getMissingRequiredPreferences(schema, rawSettings, secretPresence, featureId)
    const helpMarkdown = missing.length > 0 ? await this.readHelpMarkdown(plugin, helpFile) : null
    return {
      ready: missing.length === 0,
      missing,
      helpMarkdown
    }
  }

  async buildOnboardingEmptyState(
    pluginName: string,
    featureId?: string,
    missingFieldsOverride?: readonly PluginPreferenceField[]
  ): Promise<TuffEmptyStateSpec | null> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) return null
    const missing =
      missingFieldsOverride ?? (await this.checkRequired(plugin.name, featureId)).missing
    if (missing.length === 0) return null

    const names = missing.slice(0, 3).map((field) => resolveFieldLabel(field))
    const suffix = missing.length > 3 ? ` (+${missing.length - 3})` : ''
    const pluginTitle = plugin.displayName?.trim() || plugin.name
    return (
      sanitizeEmptyStateSpec({
        kind: 'setup',
        title: `Configure ${pluginTitle}`,
        description: `Missing required preferences: ${names.join(', ')}${suffix}`,
        openPreferences: true
      }) ?? {
        kind: 'setup',
        title: `Configure ${pluginTitle}`,
        openPreferences: true
      }
    )
  }

  async getPreferenceValue(
    pluginName: string,
    key: string
  ): Promise<
    | { readonly found: true; readonly value: PluginPreferencePrimitiveValue }
    | { readonly found: false }
  > {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) return { found: false }
    const { schema } = await this.loadManifestMetadata(plugin)
    const field = schema.find((entry) => entry.key === key)
    if (!field) return { found: false }

    if (field.type === 'secret') {
      try {
        const value = await this.secureStore.get(
          this.secureStoreRootPath,
          pluginPreferenceSecretKey(plugin.name, field.key)
        )
        return typeof value === 'string' && value.length > 0
          ? { found: true, value }
          : { found: false }
      } catch {
        return { found: false }
      }
    }

    const rawSettings = await this.readRawSettings(plugin)
    const resolved = applyPreferenceDefaults(schema, rawSettings)
    if (!Object.hasOwn(resolved, field.key)) {
      return { found: false }
    }
    return { found: true, value: resolved[field.key]! }
  }

  async getAllPreferenceValues(
    pluginName: string,
    featureId?: string
  ): Promise<PluginPreferenceValues> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) return {}
    const { schema } = await this.loadManifestMetadata(plugin)
    const applicable = getApplicablePreferences(schema, featureId)
    const rawSettings = await this.readRawSettings(plugin)
    const resolved: PluginPreferenceValues = applyPreferenceDefaults(applicable, rawSettings)

    for (const field of applicable) {
      if (field.type !== 'secret') continue
      try {
        const value = await this.secureStore.get(
          this.secureStoreRootPath,
          pluginPreferenceSecretKey(plugin.name, field.key)
        )
        if (typeof value === 'string' && value.length > 0) {
          resolved[field.key] = value
        }
      } catch {
        // Secret unavailable; omit rather than falling back to plaintext defaults.
      }
    }

    return resolved
  }

  async hasSecret(pluginName: string, key: string): Promise<boolean> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) return false
    const { schema } = await this.loadManifestMetadata(plugin)
    const field = schema.find((entry) => entry.key === key && entry.type === 'secret')
    if (!field) return false
    try {
      const value = await this.secureStore.get(
        this.secureStoreRootPath,
        pluginPreferenceSecretKey(plugin.name, field.key)
      )
      return typeof value === 'string' && value.length > 0
    } catch {
      return false
    }
  }

  async openPreferences(
    pluginName: string,
    featureId?: string
  ): Promise<PluginPreferencesOpenResponse> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) {
      return { ok: false, error: `Plugin "${pluginName}" not found` }
    }
    const route = buildPluginPreferencesRoute(plugin.name, featureId)
    if (!this.openMainWindowRoute) {
      return { ok: false, error: 'Main window navigation is unavailable' }
    }
    try {
      const opened = await this.openMainWindowRoute(route)
      return opened ? { ok: true } : { ok: false, error: 'Main window is unavailable' }
    } catch {
      return { ok: false, error: 'Failed to open plugin preferences' }
    }
  }

  async requirePreference(
    pluginName: string,
    key?: string,
    featureId?: string
  ): Promise<{
    readonly ready: boolean
    readonly found: boolean
    readonly value?: PluginPreferencePrimitiveValue
  }> {
    const plugin = this.getPluginOrNull(pluginName)
    if (!plugin) {
      return { ready: false, found: false }
    }

    if (typeof key === 'string' && key.trim().length > 0) {
      const trimmedKey = key.trim()
      const { schema } = await this.loadManifestMetadata(plugin)
      const field = schema.find((entry) => entry.key === trimmedKey)
      const result = await this.getPreferenceValue(plugin.name, trimmedKey)
      const satisfied =
        result.found && (typeof result.value !== 'string' || result.value.trim().length > 0)
      if (satisfied) {
        return { ready: true, found: true, value: result.value }
      }
      const emptyState = await this.buildOnboardingEmptyState(
        plugin.name,
        featureId,
        field ? [field] : undefined
      )
      if (emptyState && this.onOnboardingEmptyState) {
        await this.onOnboardingEmptyState(plugin.name, featureId ?? null, emptyState)
      }
      return { ready: false, found: false }
    }

    const requiredCheck = await this.checkRequired(plugin.name, featureId)
    if (requiredCheck.ready) {
      return { ready: true, found: false }
    }
    const emptyState = await this.buildOnboardingEmptyState(
      plugin.name,
      featureId,
      requiredCheck.missing
    )
    if (emptyState && this.onOnboardingEmptyState) {
      await this.onOnboardingEmptyState(plugin.name, featureId ?? null, emptyState)
    }
    return { ready: false, found: false }
  }
}

export interface PluginDeclarativeUiCoordinatorOptions {
  resolvePlugin(pluginName: string): PluginPreferencesPluginLike | undefined
  pushState(payload: CoreBoxPluginUiStatePayload): void | Promise<void>
  menuBarBridge?: PluginMenuBarBridge
}

interface PluginUiStateSnapshot {
  featureId: string | null
  layout: TuffDeclarativeLayout | null
  form: TuffFormSpec | null
  emptyState: TuffEmptyStateSpec | null
}

/**
 * Tracks active CoreBox declarative UI state (`layout`, `form`, `emptyState`) and MenuBar status
 * per plugin, pushes updates over `corebox:plugin-ui:state`, routes `corebox:plugin-ui:form-submit`
 * into the plugin's isolated `onFormSubmit` lifecycle (redacting secret fields from logs), and
 * clears all state cleanly on `clearItems`, feature close, activation close, and `onDestroy`.
 */
export class PluginDeclarativeUiCoordinator {
  private readonly states = new Map<string, PluginUiStateSnapshot>()
  private readonly resolvePlugin: PluginDeclarativeUiCoordinatorOptions['resolvePlugin']
  private readonly pushState: PluginDeclarativeUiCoordinatorOptions['pushState']
  readonly menuBarBridge: PluginMenuBarBridge

  constructor(options: PluginDeclarativeUiCoordinatorOptions) {
    this.resolvePlugin = options.resolvePlugin
    this.pushState = options.pushState
    this.menuBarBridge = options.menuBarBridge ?? new PluginMenuBarBridge()
  }

  private getOrCreateState(pluginName: string): PluginUiStateSnapshot {
    let state = this.states.get(pluginName)
    if (!state) {
      state = {
        featureId: null,
        layout: null,
        form: null,
        emptyState: null
      }
      this.states.set(pluginName, state)
    }
    return state
  }

  private async emitState(pluginName: string, state: PluginUiStateSnapshot): Promise<void> {
    await this.pushState({
      pluginName,
      featureId: state.featureId,
      layout: state.layout,
      form: state.form,
      emptyState: state.emptyState
    })
  }

  async setLayout(
    pluginName: string,
    rawLayout: unknown,
    featureId?: string | null
  ): Promise<boolean> {
    const layout = rawLayout === null ? null : sanitizeDeclarativeLayout(rawLayout)
    if (rawLayout !== null && !layout) return false
    const state = this.getOrCreateState(pluginName)
    if (featureId !== undefined) state.featureId = featureId
    state.layout = layout
    await this.emitState(pluginName, state)
    return true
  }

  async showForm(
    pluginName: string,
    rawForm: unknown,
    featureId?: string | null
  ): Promise<boolean> {
    let form: TuffFormSpec | null = null
    if (rawForm !== null) {
      const validation = validateFormSpec(rawForm)
      if (!validation.valid || !validation.spec) return false
      form = validation.spec
    }
    const state = this.getOrCreateState(pluginName)
    if (featureId !== undefined) state.featureId = featureId
    state.form = form
    if (form) {
      state.emptyState = null
    }
    await this.emitState(pluginName, state)
    return true
  }

  async setEmptyState(
    pluginName: string,
    rawEmptyState: unknown,
    featureId?: string | null
  ): Promise<boolean> {
    const emptyState = rawEmptyState === null ? null : sanitizeEmptyStateSpec(rawEmptyState)
    if (rawEmptyState !== null && !emptyState) return false
    const state = this.getOrCreateState(pluginName)
    if (featureId !== undefined) state.featureId = featureId
    state.emptyState = emptyState
    if (emptyState) {
      state.form = null
    }
    await this.emitState(pluginName, state)
    return true
  }

  setMenuBar(pluginName: string, rawSpec: unknown): boolean {
    if (rawSpec !== null && !sanitizeMenuBarSpec(rawSpec)) {
      return false
    }
    return this.menuBarBridge.setMenuBar(pluginName, rawSpec)
  }

  getActiveState(pluginName: string): Readonly<PluginUiStateSnapshot> | null {
    return this.states.get(pluginName) ?? null
  }

  async clearPluginState(pluginName: string): Promise<void> {
    const hadUiState = this.states.delete(pluginName)
    this.menuBarBridge.clearPlugin(pluginName)
    if (!hadUiState) return
    await this.pushState({
      pluginName,
      featureId: null,
      layout: null,
      form: null,
      emptyState: null
    })
  }

  async clearAll(): Promise<void> {
    const pluginNames = [...this.states.keys()]
    this.states.clear()
    this.menuBarBridge.clearAll()
    for (const pluginName of pluginNames) {
      try {
        await this.pushState({
          pluginName,
          featureId: null,
          layout: null,
          form: null,
          emptyState: null
        })
      } catch {
        // Ignore renderer teardown errors during shutdown.
      }
    }
  }

  dispose(): void {
    this.states.clear()
    this.menuBarBridge.dispose()
  }

  async submitForm(
    request: CoreBoxPluginFormSubmitRequest
  ): Promise<CoreBoxPluginFormSubmitResponse> {
    const pluginName = typeof request?.pluginName === 'string' ? request.pluginName.trim() : ''
    const formId = typeof request?.formId === 'string' ? request.formId.trim() : ''
    const featureId = typeof request?.featureId === 'string' ? request.featureId.trim() : undefined
    if (!pluginName || !formId || !isPlainRecord(request?.values)) {
      return { ok: false, error: 'Invalid form submission payload' }
    }

    const plugin = this.resolvePlugin(pluginName)
    if (!plugin) {
      return { ok: false, error: `Plugin "${pluginName}" not found` }
    }

    const activeState = this.states.get(pluginName)
    const activeFormSpec = activeState?.form?.id === formId ? activeState.form : null
    const redactedForLog = activeFormSpec
      ? redactFormValuesForLog(activeFormSpec, request.values)
      : Object.fromEntries(Object.keys(request.values).map((key) => [key, '[REDACTED]']))

    const ensureRuntimeActive = (plugin as { ensureRuntimeActive?: () => Promise<boolean> })
      .ensureRuntimeActive
    if (typeof ensureRuntimeActive === 'function') {
      await ensureRuntimeActive.call(plugin)
    }

    const rawLifecycle = plugin.getFeatureLifeCycle?.()
    const onFormSubmit =
      rawLifecycle && typeof rawLifecycle === 'object'
        ? (rawLifecycle as PluginPreferencesLifecycleLike).onFormSubmit
        : undefined
    const redactedSummary = JSON.stringify(redactedForLog)
    if (typeof onFormSubmit !== 'function') {
      prefsLog.warn('Plugin form submission rejected: onFormSubmit missing', {
        meta: { pluginName, featureId: featureId ?? null, formId, values: redactedSummary }
      })
      return { ok: false, error: 'Plugin does not handle form submissions' }
    }

    try {
      const result = await onFormSubmit.call(rawLifecycle, formId, request.values, {
        pluginName,
        featureId: featureId ?? activeState?.featureId ?? null
      })
      return { ok: true, result }
    } catch (error) {
      const errorCode = safeErrorCode(error)
      prefsLog.warn('Plugin onFormSubmit failed', {
        meta: {
          pluginName,
          featureId: featureId ?? null,
          formId,
          values: redactedSummary,
          errorCode
        }
      })
      return { ok: false, error: errorCode }
    }
  }
}

export function createHostPluginNotificationAdapter(): PluginBusinessNotificationHost {
  return Object.freeze<PluginBusinessNotificationHost>({
    notify: async (request) => {
      const NotificationCtor = electron.Notification
      if (
        !NotificationCtor ||
        (typeof NotificationCtor.isSupported === 'function' && !NotificationCtor.isSupported())
      ) {
        return { shown: false }
      }
      const notification = new NotificationCtor({
        title: request.title,
        body: request.body ?? '',
        ...(request.subtitle ? { subtitle: request.subtitle } : {}),
        ...(request.silent !== undefined ? { silent: request.silent } : {})
      })
      notification.show()
      return { shown: true }
    }
  })
}

export interface PluginPreferencesAndUiBundle {
  readonly preferencesService: PluginPreferencesService
  readonly uiCoordinator: PluginDeclarativeUiCoordinator
  readonly secureStore: PluginBusinessSecureStore
  readonly capabilities: {
    readonly declarativeUi: PluginBusinessDeclarativeUiHost
    readonly preferences: PluginBusinessPreferencesHost
    readonly notification: PluginBusinessNotificationHost
  }
  readonly requestReplyPreferences: {
    readonly checkRequired: (
      pluginName: string,
      featureId?: string
    ) => Promise<{ readonly ready: boolean; readonly missingKeys: readonly string[] }>
    readonly open: (pluginName: string, featureId?: string) => Promise<{ readonly ok: boolean }>
  }
  registerTransportHandlers(transport: ITuffTransportMain): Array<() => void>
  dispose(): Promise<void>
}

export function createPluginPreferencesAndUiBundle(options: {
  resolvePlugin(pluginName: string): PluginPreferencesPluginLike | undefined
  secureStoreRootPath: string
  secureStore?: PluginBusinessSecureStore
  onSecretUnavailable?: (message: string) => void
  getTransport: () => ITuffTransportMain | null
  mainWindowId: number
}): PluginPreferencesAndUiBundle {
  const reportSecretFailure =
    options.onSecretUnavailable ??
    ((message: string) => prefsLog.warn(message, { error: 'PLUGIN_SECRET_UNAVAILABLE' }))
  const secureStore: PluginBusinessSecureStore =
    options.secureStore ??
    Object.freeze({
      get: async (rootPath: string, key: string) =>
        await getSecureStoreValueStrict(rootPath, key, 'plugin-secret', reportSecretFailure),
      set: async (rootPath: string, key: string, value: string | null) =>
        await setSecureStoreValue(rootPath, key, value, 'plugin-secret', reportSecretFailure)
    })
  const pushCoreBoxUiState = async (payload: CoreBoxPluginUiStatePayload): Promise<void> => {
    const transport = options.getTransport()
    if (!transport) return
    try {
      const { windowManager } = await import('../box-tool/core-box/window')
      const coreBoxWindow = windowManager.current?.window
      if (!coreBoxWindow || coreBoxWindow.isDestroyed()) return
      transport.broadcastToWindow(coreBoxWindow.id, coreBoxPluginUiStateEvent, payload)
    } catch {
      // CoreBox window may be unavailable or closed between check and dispatch.
    }
  }

  const uiCoordinator = new PluginDeclarativeUiCoordinator({
    resolvePlugin: options.resolvePlugin,
    pushState: pushCoreBoxUiState
  })

  const openMainWindowRoute = (routePath: string): boolean => {
    const transport = options.getTransport()
    const mainWindow = electron.BrowserWindow?.fromId?.(options.mainWindowId)
    if (!transport || !mainWindow || mainWindow.isDestroyed()) return false
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()
    transport.broadcastToWindow(mainWindow.id, AppEvents.window.navigate, { path: routePath })
    return true
  }

  const preferencesService = new PluginPreferencesService({
    resolvePlugin: options.resolvePlugin,
    secureStoreRootPath: options.secureStoreRootPath,
    secureStore,
    openMainWindowRoute,
    onOnboardingEmptyState: async (pluginName, featureId, emptyState) => {
      await uiCoordinator.setEmptyState(pluginName, emptyState, featureId)
    }
  })

  const declarativeUi: PluginBusinessDeclarativeUiHost =
    Object.freeze<PluginBusinessDeclarativeUiHost>({
      setLayout: async (pluginName, layout, featureId) =>
        await uiCoordinator.setLayout(pluginName, layout, featureId),
      showForm: async (pluginName, form, featureId) =>
        await uiCoordinator.showForm(pluginName, form, featureId),
      setEmptyState: async (pluginName, emptyState, featureId) =>
        await uiCoordinator.setEmptyState(pluginName, emptyState, featureId),
      setMenuBar: (pluginName, spec) => uiCoordinator.setMenuBar(pluginName, spec),
      clearPluginState: async (pluginName) => await uiCoordinator.clearPluginState(pluginName)
    })

  const preferences: PluginBusinessPreferencesHost = Object.freeze<PluginBusinessPreferencesHost>({
    get: async (pluginName, key) => await preferencesService.getPreferenceValue(pluginName, key),
    getAll: async (pluginName, featureId) =>
      await preferencesService.getAllPreferenceValues(pluginName, featureId),
    hasSecret: async (pluginName, key) => await preferencesService.hasSecret(pluginName, key),
    open: async (pluginName, featureId) =>
      (await preferencesService.openPreferences(pluginName, featureId)).ok,
    require: async (pluginName, key, featureId) =>
      await preferencesService.requirePreference(pluginName, key, featureId)
  })

  const notification = createHostPluginNotificationAdapter()

  const requestReplyPreferences = Object.freeze({
    checkRequired: async (pluginName: string, featureId?: string) => {
      const checked = await preferencesService.checkRequired(pluginName, featureId)
      return Object.freeze({
        ready: checked.ready,
        missingKeys: Object.freeze(checked.missing.map((field) => field.key))
      })
    },
    open: async (pluginName: string, featureId?: string) => {
      const result = await preferencesService.openPreferences(pluginName, featureId)
      return Object.freeze({ ok: result.ok })
    }
  })

  const registerTransportHandlers = (transport: ITuffTransportMain): Array<() => void> => {
    const onProviderDeactivated = (event: unknown) => {
      const payload = event as { providerId?: string; allDeactivated?: boolean } | undefined
      if (!payload) return
      if (payload.allDeactivated || payload.providerId === '*') {
        void uiCoordinator.clearAll()
        return
      }
      if (
        typeof payload.providerId === 'string' &&
        payload.providerId.startsWith('plugin-features:')
      ) {
        const pluginName = payload.providerId.slice('plugin-features:'.length)
        if (pluginName) {
          void uiCoordinator.clearPluginState(pluginName)
        }
      }
    }
    touchEventBus.on(TalexEvents.PROVIDER_DEACTIVATED, onProviderDeactivated)

    return [
      () => {
        touchEventBus.off(TalexEvents.PROVIDER_DEACTIVATED, onProviderDeactivated)
      },
      transport.on(
        pluginPreferencesGetSchemaEvent,
        async (payload: PluginPreferencesGetSchemaRequest) =>
          await preferencesService.getSchema(payload?.pluginName ?? '')
      ),
      transport.on(
        pluginPreferencesSaveEvent,
        async (payload: PluginPreferencesSaveRequest) =>
          await preferencesService.save(payload?.pluginName ?? '', payload?.values ?? {})
      ),
      transport.on(
        pluginPreferencesCheckRequiredEvent,
        async (payload: PluginPreferencesCheckRequiredRequest) =>
          await preferencesService.checkRequired(payload?.pluginName ?? '', payload?.featureId)
      ),
      transport.on(
        pluginPreferencesOpenEvent,
        async (payload: PluginPreferencesOpenRequest) =>
          await preferencesService.openPreferences(payload?.pluginName ?? '', payload?.featureId)
      ),
      transport.on(
        coreBoxPluginFormSubmitEvent,
        async (payload: CoreBoxPluginFormSubmitRequest) => await uiCoordinator.submitForm(payload)
      ),
      transport.on(
        defineRawEvent<{ plugin: string }, void>('trigger-plugin-feature-exit'),
        async (payload) => {
          const pluginName = payload?.plugin
          if (!pluginName) return
          const plugin = options.resolvePlugin(pluginName)
          await plugin?.triggerFeatureExit?.()
          await uiCoordinator.clearPluginState(pluginName)
        }
      )
    ]
  }

  return Object.freeze({
    preferencesService,
    uiCoordinator,
    secureStore,
    capabilities: Object.freeze({
      declarativeUi,
      preferences,
      notification
    }),
    requestReplyPreferences,
    registerTransportHandlers,
    dispose: async () => {
      await uiCoordinator.clearAll()
      uiCoordinator.dispose()
    }
  })
}
