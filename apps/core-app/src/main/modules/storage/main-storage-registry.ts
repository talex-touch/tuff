import type { IntelligenceSDKPersistedConfig } from '@talex-touch/tuff-intelligence'
import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { OpenersConfig } from '@talex-touch/utils/common/storage/entity/openers'
import type { ShortcutSetting } from '@talex-touch/utils/common/storage/entity/shortcut-settings'
import type { StoreSourcesPayload } from '@talex-touch/utils/store'
import type { NotificationInboxEntry } from '@talex-touch/utils/transport/events'
import type { DeviceIdleSettings } from '../../service/device-idle-service'
import type { LocalSkillConfig } from '../../shared/local-skill-config'
import type { McpHostSettings } from '../../shared/mcp-host-settings'
import type { FileReportQueueItem } from '../analytics/startup-analytics'
import type { StartupHistory } from '../analytics/types'
import type { AppIndexSettings } from '../box-tool/addon/apps/app-provider'
import type { FileIndexSettings } from '../box-tool/addon/files/types'
import type { ThemeStyleConfig } from '../box-tool/core-box/window'
import type { FlowConsentSnapshot } from '../flow-bus/flow-consent'
import type { SentryConfig } from '../sentry/sentry-service'
import { StorageList } from '@talex-touch/utils'
import {
  appSettingOriginData,
  ensureVoiceInputSetting,
  normalizeLocalAiCliSetting
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { openersOriginData } from '@talex-touch/utils/common/storage/entity/openers'
import { shortcutSettingOriginData } from '@talex-touch/utils/common/storage/entity/shortcut-settings'
import { createDefaultStoreSourcesPayload } from '@talex-touch/utils/store'
import { normalizeLocalSkillConfig } from '../../shared/local-skill-config'
import { DEFAULT_MCP_HOST_SETTINGS, normalizeMcpHostSettings } from '../../shared/mcp-host-settings'
import { redactProviderConfigDocument } from '../../shared/provider-credential-document'

// Browser history is local-only and accessible solely through the owner-authorized browser SDK.
export const BROWSER_WORKSPACE_STORAGE_KEY = 'browser-workspace'
export const BROWSER_CONNECTIONS_STORAGE_KEY = 'browser-connections'
// Launcher widget weather location & flight config are strictly device-local, excluded from sync & generic storage.
export const LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY = 'launcher-widgets-local'

export const AUTH_REAUTHENTICATION_REQUIRED_FIELD = 'requiresReauthenticationOnNextStartup'
/**
 * Nexus origin that issued the stored account credential.
 *
 * A bearer token is only meaningful at the server that minted it, so the origin is recorded next
 * to the settings instead of inside the versioned credential bundle: that bundle validates an
 * exact key set, so extending it would clear every existing credential on upgrade.
 */
export const AUTH_TOKEN_BASE_URL_FIELD = 'nexusTokenBaseUrl'
export const LEGACY_AUTH_PROTECTION_FIELDS = [
  'useSecureStorage',
  'secureStorageUserOverridden',
  'secureStorageReminderShown',
  'secureStorageUnavailable'
] as const

export interface EverythingSettings {
  enabled?: boolean
  cliPath?: string | null
}

export interface NotificationCenterStore {
  entries: NotificationInboxEntry[]
}

export interface TelemetryClientConfig {
  clientId: string
}

export interface AgentStoreState {
  installed: Record<string, string>
}

export interface WorkspaceCustomProjectScript {
  id: string
  name: string
  command: string
}

export type WorkspaceProjectScriptsStore = Record<string, WorkspaceCustomProjectScript[]>

export interface MainStorageEntry<T> {
  key: StorageList
  defaultValue: T | (() => T)
  normalize?: (value: unknown, fallback: T) => T
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // fall through
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

function resolveDefault<T>(entry: MainStorageEntry<T>): T {
  if (typeof entry.defaultValue === 'function') {
    return (entry.defaultValue as () => T)()
  }
  return cloneValue(entry.defaultValue)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function omitLegacyAuthProtectionFields(auth: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...auth }
  for (const key of LEGACY_AUTH_PROTECTION_FIELDS) {
    delete normalized[key]
  }
  return normalized
}

function getAuthSettings(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value) || !isPlainObject(value.auth)) {
    return null
  }
  return value.auth
}

function isAuthReauthenticationRequired(value: unknown): boolean {
  return getAuthSettings(value)?.[AUTH_REAUTHENTICATION_REQUIRED_FIELD] === true
}

/**
 * Keep the recovery marker out of renderer and sync projections. It is only
 * meaningful to the main-owned AuthModule and must never become a user setting.
 *
 * The recorded credential origin is projected away for the same reason plus one more: it is
 * per-install bookkeeping, and syncing it to another machine would invalidate that machine's
 * own credential.
 */
export function omitMainOwnedAuthSettings(value: object): object {
  if (!isPlainObject(value)) return value
  const auth = getAuthSettings(value)
  if (!auth) return { ...value }

  const projectedAuth = omitLegacyAuthProtectionFields(auth)
  delete projectedAuth[AUTH_REAUTHENTICATION_REQUIRED_FIELD]
  delete projectedAuth[AUTH_TOKEN_BASE_URL_FIELD]
  return { ...value, auth: projectedAuth }
}

/**
 * Renderer and remote-sync settings writes retain the local marker. Only
 * AuthModule can change the recovery decision through a durable main write.
 */
export function preserveMainOwnedAuthSettings(value: unknown, current: unknown): unknown {
  if (!isPlainObject(value)) return value

  const incomingAuth = getAuthSettings(value)
  const nextAuth = incomingAuth ? omitLegacyAuthProtectionFields(incomingAuth) : {}
  delete nextAuth[AUTH_REAUTHENTICATION_REQUIRED_FIELD]
  delete nextAuth[AUTH_TOKEN_BASE_URL_FIELD]
  if (isAuthReauthenticationRequired(current)) {
    nextAuth[AUTH_REAUTHENTICATION_REQUIRED_FIELD] = true
  }
  const currentTokenBaseUrl = getAuthSettings(current)?.[AUTH_TOKEN_BASE_URL_FIELD]
  if (typeof currentTokenBaseUrl === 'string' && currentTokenBaseUrl) {
    nextAuth[AUTH_TOKEN_BASE_URL_FIELD] = currentTokenBaseUrl
  }
  return { ...value, auth: nextAuth }
}

function normalizeObject<T>(value: unknown, fallback: T): T {
  return isPlainObject(value) ? (value as T) : fallback
}

function normalizeAppSetting(value: unknown, fallback: AppSetting): AppSetting {
  if (!isPlainObject(value)) return fallback

  const nextValue = { ...value }
  // The unpublished voiceRecognition routes duplicated Intelligence capability bindings.
  delete nextValue.voiceRecognition
  ensureVoiceInputSetting(nextValue)
  // The floating ball and its Assistant master switch are gone. The voice input migration just
  // above is the last reader of `assistant`, so both leave the stored profile once it has run.
  delete nextValue.floatingBall
  delete nextValue.assistant
  const setup = isPlainObject(nextValue.setup) ? nextValue.setup : {}
  const window = isPlainObject(nextValue.window) ? nextValue.window : {}
  const omniPanel = isPlainObject(nextValue.omniPanel) ? nextValue.omniPanel : {}
  const auth = getAuthSettings(nextValue)

  return {
    ...nextValue,
    ...(auth ? { auth: omitLegacyAuthProtectionFields(auth) } : {}),
    setup: {
      ...setup,
      hideDock: typeof setup.hideDock === 'boolean' ? setup.hideDock : fallback.setup.hideDock
    },
    window: {
      ...window,
      startSilent:
        typeof window.startSilent === 'boolean' ? window.startSilent : fallback.window.startSilent
    },
    omniPanel: {
      ...omniPanel,
      autoMountFirstFeatureOnPluginInstall:
        typeof omniPanel.autoMountFirstFeatureOnPluginInstall === 'boolean'
          ? omniPanel.autoMountFirstFeatureOnPluginInstall
          : fallback.omniPanel.autoMountFirstFeatureOnPluginInstall
    },
    localAiCli: normalizeLocalAiCliSetting(nextValue.localAiCli, fallback.localAiCli)
  } as AppSetting
}

function normalizeArray<T>(value: unknown, fallback: T): T {
  return Array.isArray(value) ? (value as T) : fallback
}

function normalizeNotificationCenter(
  value: unknown,
  fallback: NotificationCenterStore
): NotificationCenterStore {
  if (Array.isArray(value)) {
    return { entries: value as NotificationInboxEntry[] }
  }
  if (isPlainObject(value) && Array.isArray(value.entries)) {
    return { entries: value.entries as NotificationInboxEntry[] }
  }
  return fallback
}

function normalizeStartupHistory(value: unknown, fallback: StartupHistory): StartupHistory {
  if (!isPlainObject(value)) return fallback
  const entries = Array.isArray(value.entries) ? value.entries : fallback.entries
  const maxEntries = typeof value.maxEntries === 'number' ? value.maxEntries : fallback.maxEntries
  const lastUpdated =
    typeof value.lastUpdated === 'number' ? value.lastUpdated : fallback.lastUpdated
  return { entries, maxEntries, lastUpdated }
}

function normalizeTelemetryClient(
  value: unknown,
  fallback: TelemetryClientConfig
): TelemetryClientConfig {
  if (!isPlainObject(value)) return fallback
  const clientId = typeof value.clientId === 'string' ? value.clientId : fallback.clientId
  return { clientId }
}

function normalizeWorkspaceProjectScripts(
  value: unknown,
  fallback: WorkspaceProjectScriptsStore
): WorkspaceProjectScriptsStore {
  if (!isPlainObject(value)) return fallback
  const out: WorkspaceProjectScriptsStore = {}
  for (const [rawKey, rawList] of Object.entries(value)) {
    const key = rawKey.trim()
    if (!key || !Array.isArray(rawList)) continue
    const clean: WorkspaceCustomProjectScript[] = []
    for (const item of rawList) {
      if (!isPlainObject(item)) continue
      const command = typeof item.command === 'string' ? item.command.trim() : ''
      if (!command) continue
      const id =
        typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `${key}-${clean.length}`
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : command
      clean.push({ id, name, command })
    }
    if (clean.length > 0) out[key] = clean
  }
  return out
}

function defineEntry<T>(entry: MainStorageEntry<T>): MainStorageEntry<T> {
  return entry
}

export const mainStorageRegistry = {
  [StorageList.APP_SETTING]: defineEntry<AppSetting>({
    key: StorageList.APP_SETTING,
    defaultValue: appSettingOriginData,
    normalize: normalizeAppSetting
  }),
  [StorageList.SHORTCUT_SETTING]: defineEntry<ShortcutSetting>({
    key: StorageList.SHORTCUT_SETTING,
    defaultValue: shortcutSettingOriginData,
    normalize: normalizeArray
  }),
  [StorageList.OPENERS]: defineEntry<OpenersConfig>({
    key: StorageList.OPENERS,
    defaultValue: openersOriginData,
    normalize: normalizeObject
  }),
  [StorageList.FILE_INDEX_SETTINGS]: defineEntry<Partial<FileIndexSettings>>({
    key: StorageList.FILE_INDEX_SETTINGS,
    defaultValue: {},
    normalize: normalizeObject
  }),
  [StorageList.APP_INDEX_SETTINGS]: defineEntry<Partial<AppIndexSettings>>({
    key: StorageList.APP_INDEX_SETTINGS,
    defaultValue: {},
    normalize: normalizeObject
  }),
  [StorageList.DEVICE_IDLE_SETTINGS]: defineEntry<Partial<DeviceIdleSettings>>({
    key: StorageList.DEVICE_IDLE_SETTINGS,
    defaultValue: {},
    normalize: normalizeObject
  }),
  [StorageList.IntelligenceConfig]: defineEntry<IntelligenceSDKPersistedConfig>({
    key: StorageList.IntelligenceConfig,
    defaultValue: {} as IntelligenceSDKPersistedConfig,
    normalize: (value) =>
      redactProviderConfigDocument(value) as unknown as IntelligenceSDKPersistedConfig
  }),
  [StorageList.STORE_SOURCES]: defineEntry<StoreSourcesPayload>({
    key: StorageList.STORE_SOURCES,
    defaultValue: () => createDefaultStoreSourcesPayload(),
    normalize: normalizeObject
  }),
  [StorageList.AGENT_STORE]: defineEntry<AgentStoreState>({
    key: StorageList.AGENT_STORE,
    defaultValue: { installed: {} },
    normalize: normalizeObject
  }),
  [StorageList.THEME_STYLE]: defineEntry<ThemeStyleConfig>({
    key: StorageList.THEME_STYLE,
    defaultValue: {},
    normalize: normalizeObject
  }),
  [StorageList.EVERYTHING_SETTINGS]: defineEntry<EverythingSettings>({
    key: StorageList.EVERYTHING_SETTINGS,
    defaultValue: { enabled: true, cliPath: null },
    normalize: normalizeObject
  }),
  [StorageList.FLOW_CONSENT]: defineEntry<FlowConsentSnapshot>({
    key: StorageList.FLOW_CONSENT,
    defaultValue: {},
    normalize: normalizeObject
  }),
  [StorageList.SENTRY_CONFIG]: defineEntry<SentryConfig>({
    key: StorageList.SENTRY_CONFIG,
    defaultValue: { enabled: true, anonymous: false },
    normalize: normalizeObject
  }),
  [StorageList.NOTIFICATION_CENTER]: defineEntry<NotificationCenterStore>({
    key: StorageList.NOTIFICATION_CENTER,
    defaultValue: { entries: [] },
    normalize: normalizeNotificationCenter
  }),
  [StorageList.STARTUP_ANALYTICS]: defineEntry<StartupHistory>({
    key: StorageList.STARTUP_ANALYTICS,
    defaultValue: () => ({
      entries: [],
      maxEntries: 10,
      lastUpdated: Date.now()
    }),
    normalize: normalizeStartupHistory
  }),
  [StorageList.STARTUP_ANALYTICS_REPORT_QUEUE]: defineEntry<FileReportQueueItem[]>({
    key: StorageList.STARTUP_ANALYTICS_REPORT_QUEUE,
    defaultValue: [],
    normalize: normalizeArray
  }),
  [StorageList.TELEMETRY_CLIENT]: defineEntry<TelemetryClientConfig>({
    key: StorageList.TELEMETRY_CLIENT,
    defaultValue: { clientId: '' },
    normalize: normalizeTelemetryClient
  }),
  [StorageList.SKILL_LOCAL_SOURCES]: defineEntry<LocalSkillConfig>({
    key: StorageList.SKILL_LOCAL_SOURCES,
    defaultValue: () => ({ dirs: [], disabledIds: [] }),
    normalize: normalizeLocalSkillConfig
  }),
  [StorageList.MCP_HOST_SETTINGS]: defineEntry<McpHostSettings>({
    key: StorageList.MCP_HOST_SETTINGS,
    defaultValue: () => ({ ...DEFAULT_MCP_HOST_SETTINGS }),
    normalize: normalizeMcpHostSettings
  }),
  [StorageList.WORKSPACE_PROJECT_SCRIPTS]: defineEntry<WorkspaceProjectScriptsStore>({
    key: StorageList.WORKSPACE_PROJECT_SCRIPTS,
    defaultValue: () => ({}),
    normalize: normalizeWorkspaceProjectScripts
  })
} as const

export type MainStorageKey = keyof typeof mainStorageRegistry
export type MainStorageSchema = {
  [K in MainStorageKey]: (typeof mainStorageRegistry)[K] extends MainStorageEntry<infer T>
    ? T
    : never
}

export function resolveMainStorageValue<K extends MainStorageKey>(
  key: K,
  raw: unknown
): MainStorageSchema[K] {
  const entry = mainStorageRegistry[key] as unknown as MainStorageEntry<MainStorageSchema[K]>
  const fallback = resolveDefault(entry)
  if (entry.normalize) {
    return entry.normalize(raw, fallback)
  }
  if (raw === undefined || raw === null) {
    return fallback
  }
  return raw as MainStorageSchema[K]
}
