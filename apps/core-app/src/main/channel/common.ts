import type {
  AppSetting,
  MaybePromise,
  ModuleInitContext,
  ModuleKey,
  PlatformCapability
} from '@talex-touch/utils'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  AppIndexAddPathRequest,
  AppIndexAddPathResult,
  AppIndexDiagnoseRequest,
  AppIndexDiagnoseResult,
  AppIndexEntryMutationResult,
  AppIndexGetAliasesRequest,
  AppIndexGetAliasesResult,
  AppIndexLaunchRequest,
  AppIndexLaunchResult,
  AppIndexGetShortcutRequest,
  AppIndexGetShortcutResult,
  AppIndexRemoveEntryRequest,
  AppIndexReindexRequest,
  AppIndexReindexResult,
  AppIndexSetEntryEnabledRequest,
  AppIndexUpsertEntryRequest,
  AppIndexSetAliasesRequest,
  AppIndexSetShortcutRequest,
  AppIndexUsageRequest,
  AppIndexUsageResult,
  AutoStartGetResponse,
  AutoStartUpdateRequest,
  AutoStartUpdateResponse,
  BatteryStatusPayload,
  FileIndexAddPathRequest,
  FileIndexAddPathResult,
  FileIndexDefaultApplicationRequest,
  FileIndexContentSettings,
  FileIndexContentSettingsUpdate,
  FileIndexDefaultApplicationResult,
  FileIndexOpenWithRequest,
  FileIndexOpenWithResult,
  FileIndexPreviewResourceRequest,
  FileIndexPreviewResourceResult,
  IndexedSourceDiagnosticsRequest,
  IndexedSourceDiagnosticsResponse,
  IndexedSourceReconcileRuntimeRequest,
  IndexedSourceReconcileRuntimeResult,
  IndexedSourceResetRuntimeRequest,
  IndexedSourceResetRuntimeResult,
  IndexedSourceScanRuntimeRequest,
  IndexedSourceScanRuntimeResult,
  PlatformCapabilityListRequest,
  ReadFileRequest,
  ResolvedApplication,
  SearchProviderConfigResponse,
  SearchProviderConfigUpdateRequest,
  SearchProviderConfigUpdateResult,
  StartupRequest,
  StartupResponse,
  TraySettingsGetResponse,
  TraySettingsUpdateRequest,
  TraySettingsUpdateResponse
} from '@talex-touch/utils/transport/events/types'
import { cleanupDownloads, cleanupFileIndex, cleanupUpdates } from '../service/storage-maintenance'
import { StorageEvents } from '@talex-touch/utils/transport/events'
import { validateExternalUrl } from '../utils/external-url-policy'
import type { DefaultApplicationTarget } from '../utils/default-application'
import { resolveDefaultApplicationTarget } from '../utils/default-application'
import { evaluateInstalledAppPath } from '../utils/installed-app-policy'
import type { Locale } from '../utils/i18n-helper'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { StorageList, isLocalhostUrl } from '@talex-touch/utils'
import { appSettingOriginData } from '@talex-touch/utils/common/storage/entity/app-settings'
import { isSupportedWallpaperImagePath } from '@talex-touch/utils/common/wallpaper'
import { normalizeAbsolutePath } from '@talex-touch/utils/common/utils/safe-path'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { IndexedSourceResetReasons, type SearchProviderUserConfig } from '@talex-touch/utils/search'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import type { TuffEvent } from '@talex-touch/utils/transport/event/types'
import { AppEvents, PlatformEvents, PluginEvents } from '@talex-touch/utils/transport/events'
import { toTfileUrl } from '@talex-touch/utils/network'
import {
  hasTfilePreviewGrant,
  issueTfilePreviewGrant
} from '../modules/file-protocol/tfile-preview-grant'
import {
  BrowserWindow,
  app,
  dialog,
  powerMonitor,
  shell,
  type OpenDevToolsOptions,
  type OpenDialogOptions
} from 'electron'
import packageJson from '../../../package.json'
import { APP_SCHEMA, FILE_SCHEMA } from '../config/default'
import { genTouchChannel } from '../core/channel-core'
import { LanguageChangedEvent, TalexEvents, touchEventBus } from '../core/eventbus/touch-event'
import { setQuitIntent } from '../core/quit-intent'
import { isConfigSilentLaunchEnabled, SILENT_LAUNCH_ARG } from '../core/silent-launch'
import { BaseModule } from '../modules/abstract-base-module'
import { getStartupAnalytics } from '../modules/analytics'
import { appProvider } from '../modules/box-tool/addon/apps/app-provider'
import { fileProvider } from '../modules/box-tool/addon/files/file-provider'
import { clipboardModule } from '../modules/clipboard'
import {
  reportFileIndexTransportFailure,
  reportIndexedSourceTransportFailure,
  sanitizeFileIndexDiagnosticsSnapshot,
  sanitizeFileIndexReconcileResult,
  sanitizeFileIndexResetResult
} from '../modules/box-tool/search-engine/file-index-public-projection'
import { getBoxItemManager } from '../modules/box-tool/item-sdk'
import { indexingRuntime } from '../modules/box-tool/search-engine/indexing-runtime'
import { toUsageEntryPoint } from '../modules/box-tool/search-engine/usage-entry-point'
import {
  SEARCH_PROVIDER_CONFIG_KEY,
  getSearchProviderUserConfigs,
  normalizeSearchProviderConfigEntry
} from '../modules/box-tool/search-engine/search-provider-config'
import { buildSearchProviderRegistrySnapshot } from '../modules/box-tool/search-engine/search-provider-registry'
import { buildVerificationModule } from '../modules/build-verification'
import { databaseModule } from '../modules/database'
import { resolveIconGlyphs } from '../modules/icon-atlas'
import { operationalErrorService } from '../modules/observability'
import { idleBudgetCoordinator, isStatePausedFor } from '../service/idle-budget-coordinator'
import { pluginModule } from '../modules/plugin/plugin-module'
import { resolvePluginTempNamespace } from '../modules/plugin/plugin-temp-namespace'
import { createDbUtils } from '../db/utils'
import {
  applyCapabilityRuntimePatch,
  getActiveAppCapabilityPatch,
  getAutoPasteCapabilityPatch,
  getEverythingCapabilityPatch,
  getNativeShareCapabilityPatch,
  getPermissionDeepLinkCapabilityPatch,
  getSelectionCaptureCapabilityPatch,
  getTuffCliCapabilityPatch
} from '../modules/platform/capability-adapter'
import {
  platformCapabilityRegistry,
  registerDefaultPlatformCapabilities
} from '../modules/platform/capability-registry'
import { localizePlatformCapability } from '../modules/platform/capability-text'
import { activeAppService } from '../modules/system/active-app'
import { wallpaperAdapter } from '../modules/system/wallpaper-adapter'
import { getAppDestinationNavigationService } from '../modules/app-destination/app-destination-navigation'
import { getMainConfig, saveMainConfig, storageModule } from '../modules/storage'
import { getNetworkService } from '../modules/network'
import { deviceIdleService } from '../service/device-idle-service'
import { TalexTouch } from '../types'
import { setLocale, t } from '../utils/i18n-helper'
import { createLogger } from '../utils/logger'
import { safeOpHandler, toErrorMessage } from '../utils/safe-handler'
import { enterPerfContext, getPerfContextSnapshot } from '../utils/perf-context'
import { perfMonitor } from '../utils/perf-monitor'
import {
  getStorageUsageReport,
  type StorageUsageIncludeOptions,
  type StorageUsageReport
} from '../utils/storage-usage'
import { tempFileService } from '../service/temp-file.service'
import { getAllowedLocalFileRoots, isAllowedLocalFilePath } from '../utils/local-file-policy'
import { registerSystemApplicationHandlers } from './system-application-handlers'
import { registerSystemSecureStoreHandlers } from './system-secure-store-handlers'
import { registerSystemSelectionCaptureHandlers } from './system-selection-capture-handlers'
import { hasMacPackageExtension, registerSystemShellHandlers } from './system-shell-handlers'
import { nativeShareService } from '../modules/flow-bus/native-share'
import {
  getDirectoryTerminals,
  openDirectoryInTerminal,
  resolvePreferredTerminal
} from '../utils/directory-terminal'
const BATTERY_POLL_TASK_ID = 'common-channel.battery'
const pollingService = PollingService.getInstance()
const READ_FILE_CACHE_TTL_MS = 60_000
const READ_FILE_CACHE_MAX_ENTRIES = 120
const READ_FILE_CACHE_MAX_BYTES = 256 * 1024
const READ_FILE_CACHE_TOTAL_BYTES = 2 * 1024 * 1024
/** Ceiling on a raw-bytes (`encoding: 'base64'`) read: the largest preview, code and markdown. */
const READ_FILE_BASE64_MAX_BYTES = 1024 * 1024
const DIALOG_APPROVED_TTL_MS = 10 * 60 * 1000
const DIALOG_APPROVED_MAX = 200
const PLUGIN_TEMP_RETENTION_MS = 24 * 60 * 60 * 1000
const execFileAsync = promisify(execFile)
/**
 * `open -a` returns as soon as it has handed the file off; the ceiling exists so a wedged
 * LaunchServices leaves a rejected promise rather than a handler that never settles.
 */
const OPEN_WITH_TIMEOUT_MS = 10_000
// English, like the registry's; `localizePlatformCapability` words them when the list is built.
const TUFF_CLI_CAPABILITY: PlatformCapability = {
  id: 'platform.tuff-cli',
  name: 'Tuff CLI',
  description: 'Working with the Tuff command-line tool (Beta)',
  scope: 'plugin',
  status: 'beta'
}
const ACTIVE_APP_CAPABILITY: PlatformCapability = {
  id: 'platform.active-app',
  name: 'Active App',
  description: 'Reads the foreground app and its window context',
  scope: 'system',
  status: 'beta',
  sensitive: true
}
const SELECTION_CAPTURE_CAPABILITY: PlatformCapability = {
  id: 'platform.selection-capture',
  name: 'Selection Capture',
  description: 'Captures the text selected in the active app',
  scope: 'system',
  status: 'beta',
  sensitive: true
}
const AUTO_PASTE_CAPABILITY: PlatformCapability = {
  id: 'platform.auto-paste',
  name: 'Auto Paste',
  description: 'Pastes clipboard content into the focused app',
  scope: 'system',
  status: 'beta',
  sensitive: true
}
const NATIVE_SHARE_CAPABILITY: PlatformCapability = {
  id: 'platform.native-share',
  name: 'Native Share',
  description: 'Native system sharing, on macOS only',
  scope: 'system',
  status: 'beta'
}
const TERMINAL_CAPABILITY: PlatformCapability = {
  id: 'platform.terminal',
  name: 'Terminal Command Runtime',
  description: 'Runs commands as child processes, not in a PTY terminal',
  scope: 'system',
  status: 'beta'
}
const PERMISSION_DEEP_LINK_CAPABILITY: PlatformCapability = {
  id: 'platform.permission-deep-link',
  name: 'Permission Deep-Link',
  description: 'Checks system permission settings and opens them',
  scope: 'system',
  status: 'beta',
  sensitive: true
}
const EVERYTHING_SEARCH_CAPABILITY: PlatformCapability = {
  id: 'platform.everything-search',
  name: 'Everything Search',
  description: 'Windows file search backend powered by Everything',
  scope: 'system',
  status: 'beta'
}
const log = createLogger('CommonChannel')

type RuntimeTraySettings = {
  showTray: boolean
  hideDock: boolean
  available: boolean
  trayReady: boolean
  windowVisible: boolean
}

type RuntimeTrayManager = {
  applyRuntimeSettings?: () => RuntimeTraySettings
  getRuntimeSettingsSnapshot?: () => RuntimeTraySettings
}

type DialogAccessMode = 'read' | 'write'

interface DialogPathGrant {
  readAt?: number
  writeAt?: number
}

const dialogApprovedPaths = new Map<string, DialogPathGrant>()
const MAX_WALLPAPER_COPY_BYTES = 50 * 1024 * 1024

function normalizeSafeNamespaceSegment(value: string): string {
  const normalized = value
    .trim()
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
  return normalized || 'unknown'
}

// Preset import/export events
const dialogOpenFileEvent = defineRawEvent<
  {
    title?: string
    defaultPath?: string
    buttonLabel?: string
    filters?: { name: string; extensions: string[] }[]
    properties?: string[]
  },
  { filePaths?: string[] }
>('dialog:open-file')

const dialogSaveFileEvent = defineRawEvent<
  { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] },
  { filePath?: string }
>('dialog:save-file')

const fsWriteFileEvent = defineRawEvent<{ path: string; data: string }, { success: boolean }>(
  'fs:write-file'
)
const fsReadFileEvent = defineRawEvent<{ path: string }, { data?: string; error?: string }>(
  'fs:read-file'
)
interface StorageUsageRequest {
  include?: StorageUsageIncludeOptions
}
const systemGetStorageUsageEvent = defineRawEvent<StorageUsageRequest, StorageUsageReport>(
  'system:get-storage-usage'
)

const wallpaperListImagesEvent = defineRawEvent<
  { folderPath: string; recursive?: boolean },
  { images: string[] }
>('wallpaper:list-images')
const wallpaperGetDesktopEvent = defineRawEvent<
  void,
  { path: string | null; error?: string; deferred?: boolean }
>('wallpaper:get-desktop')
const wallpaperCopyToLibraryEvent = defineRawEvent<
  { sourcePath: string; type: 'file' | 'folder' },
  { storedPath: string | null; skippedCount: number; error?: string }
>('wallpaper:copy-to-library')
const batteryStatusEvent = AppEvents.power.batteryStatus

const WALLPAPER_UNAVAILABLE_LOG_INTERVAL_MS = 60 * 60_000
let lastWallpaperUnavailableLogAt = 0
let lastWallpaperUnavailableMessage = ''

function logWallpaperUnavailable(message: string, expected: boolean): void {
  const now = Date.now()
  if (
    message === lastWallpaperUnavailableMessage &&
    now - lastWallpaperUnavailableLogAt < WALLPAPER_UNAVAILABLE_LOG_INTERVAL_MS
  ) {
    return
  }
  lastWallpaperUnavailableLogAt = now
  lastWallpaperUnavailableMessage = message
  if (expected) {
    log.info('Desktop wallpaper path is unavailable')
  } else {
    log.warn('Failed to read desktop wallpaper path', {
      meta: { error: message }
    })
  }
}

function resolveTfilePath(urlOrPath: string): string {
  if (!urlOrPath) return ''
  if (!urlOrPath.startsWith(`${FILE_SCHEMA}:`)) {
    return urlOrPath
  }

  const normalizeDecodedPath = (value: string): string => {
    const normalized = value.replace(/\\/g, '/')
    if (/^\/[a-z]:\//i.test(normalized)) {
      return normalized.slice(1)
    }
    if (/^[a-z]:\//i.test(normalized)) {
      return normalized
    }
    return normalized.startsWith('/') ? normalized : `/${normalized}`
  }

  const decodeStable = (value: string): string => {
    let decoded = value
    for (let i = 0; i < 3; i++) {
      try {
        const next = decodeURIComponent(decoded)
        if (next === decoded) break
        decoded = next
      } catch {
        break
      }
    }
    return decoded
  }

  try {
    const parsed = new URL(urlOrPath)
    if (parsed.hostname && /^[a-z]$/i.test(parsed.hostname) && parsed.pathname.startsWith('/')) {
      return normalizeDecodedPath(decodeStable(`${parsed.hostname}:${parsed.pathname}`))
    }
    const merged = parsed.hostname ? `/${parsed.hostname}${parsed.pathname}` : parsed.pathname
    return normalizeDecodedPath(decodeStable(merged))
  } catch {
    const fullPrefix = `${FILE_SCHEMA}://`
    const compactPrefix = `${FILE_SCHEMA}:`
    const rawWithTail = urlOrPath.startsWith(fullPrefix)
      ? urlOrPath.slice(fullPrefix.length)
      : urlOrPath.slice(compactPrefix.length)
    const tailIndex = rawWithTail.search(/[?#]/)
    const body = tailIndex >= 0 ? rawWithTail.slice(0, tailIndex) : rawWithTail
    return normalizeDecodedPath(decodeStable(body))
  }
}

function isImagePath(filePath: string): boolean {
  return isSupportedWallpaperImagePath(filePath)
}

async function listWallpaperImages(folderPath: string, recursive = false): Promise<string[]> {
  try {
    const entries = await fs.readdir(folderPath, { withFileTypes: true })
    const results: string[] = []
    for (const entry of entries) {
      const entryPath = path.join(folderPath, entry.name)
      if (entry.isDirectory()) {
        if (recursive) {
          results.push(...(await listWallpaperImages(entryPath, true)))
        }
        continue
      }
      if (entry.isFile() && isImagePath(entry.name)) {
        results.push(entryPath)
      }
    }
    return results
  } catch (error) {
    log.warn('Failed to list wallpaper images', {
      meta: { folderPath, recursive, error: toErrorMessage(error) }
    })
    return []
  }
}

async function computeFileHash(filePath: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath)
    return true
  } catch {
    return false
  }
}

async function copyWallpaperFileToLibrary(
  sourcePath: string,
  libraryRoot: string,
  dbUtils: ReturnType<typeof createDbUtils> | null
): Promise<{ storedPath: string | null; skippedCount: number }> {
  if (!isImagePath(sourcePath)) {
    return { storedPath: null, skippedCount: 0 }
  }

  const ext = path.extname(sourcePath).toLowerCase()
  const hash = await computeFileHash(sourcePath)
  const storedPath = path.join(libraryRoot, `${hash}${ext}`)

  if (dbUtils) {
    const existing = await dbUtils.getWallpaperAssetByHash(hash)
    if (existing?.storedPath && (await fileExists(existing.storedPath))) {
      return { storedPath: existing.storedPath, skippedCount: 1 }
    }
  }

  if (await fileExists(storedPath)) {
    return { storedPath, skippedCount: 1 }
  }

  await fs.mkdir(libraryRoot, { recursive: true })
  await fs.copyFile(sourcePath, storedPath)
  const stat = await fs.stat(sourcePath)

  if (dbUtils) {
    await dbUtils.upsertWallpaperAsset({
      hash,
      originalPath: sourcePath,
      storedPath,
      type: 'file',
      size: stat.size,
      ext,
      createdAt: Date.now()
    })
  }

  return { storedPath, skippedCount: 0 }
}

async function copyWallpaperFolderToLibrary(
  sourcePath: string,
  libraryRoot: string,
  dbUtils: ReturnType<typeof createDbUtils> | null
): Promise<{ storedPath: string | null; skippedCount: number }> {
  const images = await listWallpaperImages(sourcePath, true)
  if (images.length === 0) {
    return { storedPath: null, skippedCount: 0 }
  }

  const folderName = normalizeSafeNamespaceSegment(path.basename(sourcePath))
  const folderHash = createHash('sha1').update(sourcePath).digest('hex').slice(0, 8)
  const folderDir = path.join(libraryRoot, 'folders', `${folderName}-${folderHash}`)
  await fs.mkdir(folderDir, { recursive: true })

  let skippedCount = 0
  for (const imagePath of images) {
    try {
      const ext = path.extname(imagePath).toLowerCase()
      const hash = await computeFileHash(imagePath)
      const storedPath = path.join(folderDir, `${hash}${ext}`)

      if (dbUtils) {
        const existing = await dbUtils.getWallpaperAssetByHash(hash)
        if (existing?.storedPath && (await fileExists(existing.storedPath))) {
          skippedCount += 1
          continue
        }
      }
      if (await fileExists(storedPath)) {
        skippedCount += 1
        continue
      }

      await fs.copyFile(imagePath, storedPath)
      const stat = await fs.stat(imagePath)

      if (dbUtils) {
        await dbUtils.upsertWallpaperAsset({
          hash,
          originalPath: imagePath,
          storedPath,
          type: 'file',
          size: stat.size,
          ext,
          createdAt: Date.now()
        })
      }
    } catch (error) {
      skippedCount += 1
      log.warn('Failed to copy wallpaper file from folder source', {
        meta: { sourcePath, imagePath, error: toErrorMessage(error) }
      })
    }
  }

  return { storedPath: folderDir, skippedCount }
}

interface ReadFileCacheEntry {
  content: string
  size: number
  cachedAt: number
}

const readFileCache = new Map<string, ReadFileCacheEntry>()
const readFileInflight = new Map<string, Promise<string>>()
let readFileCacheBytes = 0

interface OSInformation {
  arch: ReturnType<typeof os.arch>
  cpus: ReturnType<typeof os.cpus>
  endianness: ReturnType<typeof os.endianness>
  freemem: ReturnType<typeof os.freemem>
  homedir: ReturnType<typeof os.homedir>
  hostname: ReturnType<typeof os.hostname>
  loadavg: ReturnType<typeof os.loadavg>
  networkInterfaces: ReturnType<typeof os.networkInterfaces>
  platform: ReturnType<typeof os.platform>
  release: ReturnType<typeof os.release>
  tmpdir: ReturnType<typeof os.tmpdir>
  totalmem: ReturnType<typeof os.totalmem>
  type: ReturnType<typeof os.type>
  uptime: ReturnType<typeof os.uptime>
  userInfo: ReturnType<typeof os.userInfo>
  version: ReturnType<typeof os.version>
}

interface KeyManagerHolder {
  keyManager?: unknown
}
type AppPathName = Parameters<Electron.App['getPath']>[0]
interface RendererPerfReport {
  kind: string
  at: number
  eventName: string
  durationMs: number
  level?: 'warn' | 'error'
  meta?: Record<string, unknown>
  payloadPreview?: unknown
  stack?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getOptionalStringProp(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined
  const prop = value[key]
  return typeof prop === 'string' ? prop : undefined
}

function getOptionalBooleanProp(value: unknown, key: string): boolean | undefined {
  if (!isRecord(value)) return undefined
  const prop = value[key]
  return typeof prop === 'boolean' ? prop : undefined
}

function getRequiredSourceId(payload: unknown): string | null {
  const sourceId = getOptionalStringProp(payload, 'sourceId')?.trim()
  return sourceId || null
}

async function getSearchProviderConfigResponse(): Promise<SearchProviderConfigResponse> {
  const diagnostics = await indexingRuntime.getDiagnostics()
  const appSettings = getMainConfig(StorageList.APP_SETTING) as AppSetting
  return buildSearchProviderRegistrySnapshot({
    indexedSources: diagnostics.sources,
    plugins: pluginModule.pluginManager?.plugins.values(),
    userConfigs: getSearchProviderUserConfigs(appSettings)
  })
}

async function updateSearchProviderConfig(
  payload: SearchProviderConfigUpdateRequest | undefined
): Promise<SearchProviderConfigUpdateResult> {
  const appSettings = getMainConfig(StorageList.APP_SETTING) as AppSetting
  const now = Date.now()
  const normalized = (payload?.providers ?? [])
    .map((entry) =>
      normalizeSearchProviderConfigEntry({ ...entry, updatedAt: entry.updatedAt ?? now })
    )
    .filter((entry): entry is SearchProviderUserConfig => entry !== null)
    .sort(
      (left, right) => left.order - right.order || left.providerId.localeCompare(right.providerId)
    )

  appSettings[SEARCH_PROVIDER_CONFIG_KEY] = {
    ...(isRecord(appSettings[SEARCH_PROVIDER_CONFIG_KEY])
      ? appSettings[SEARCH_PROVIDER_CONFIG_KEY]
      : {}),
    providers: normalized
  }
  saveMainConfig(StorageList.APP_SETTING, appSettings)
  getBoxItemManager().handleSyncRequest()
  return getSearchProviderConfigResponse()
}

function normalizeCapabilityQuery(payload: unknown): PlatformCapabilityListRequest {
  const query: PlatformCapabilityListRequest = {}
  const scope = getOptionalStringProp(payload, 'scope')
  if (scope === 'system' || scope === 'plugin' || scope === 'ai') {
    query.scope = scope
  }
  const status = getOptionalStringProp(payload, 'status')
  if (status === 'stable' || status === 'beta' || status === 'alpha') {
    query.status = status
  }
  return query
}

function matchCapabilityQuery(
  capability: PlatformCapability,
  query: PlatformCapabilityListRequest
): boolean {
  if (query.scope && capability.scope !== query.scope) return false
  if (query.status && capability.status !== query.status) return false
  return true
}

async function listPlatformCapabilities(
  query: PlatformCapabilityListRequest
): Promise<PlatformCapability[]> {
  const capabilities: PlatformCapability[] = platformCapabilityRegistry
    .list(query)
    .map((capability) => applyCapabilityRuntimePatch(capability))
  const appendDynamicCapability = (capability: PlatformCapability): void => {
    if (capabilities.some((item) => item.id === capability.id)) {
      return
    }
    if (matchCapabilityQuery(capability, query)) {
      capabilities.push(capability)
    }
  }

  appendDynamicCapability(
    applyCapabilityRuntimePatch(ACTIVE_APP_CAPABILITY, await getActiveAppCapabilityPatch())
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(
      SELECTION_CAPTURE_CAPABILITY,
      await getSelectionCaptureCapabilityPatch()
    )
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(AUTO_PASTE_CAPABILITY, await getAutoPasteCapabilityPatch())
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(NATIVE_SHARE_CAPABILITY, getNativeShareCapabilityPatch())
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(
      PERMISSION_DEEP_LINK_CAPABILITY,
      getPermissionDeepLinkCapabilityPatch()
    )
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(EVERYTHING_SEARCH_CAPABILITY, getEverythingCapabilityPatch())
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(TERMINAL_CAPABILITY, {
      supportLevel: 'best_effort',
      issueCode: 'NO_PTY',
      reason: t('settings.settingPlatformCapabilities.items.terminal.noPty'),
      limitations: [t('settings.settingPlatformCapabilities.items.terminal.noPty')]
    })
  )
  appendDynamicCapability(
    applyCapabilityRuntimePatch(TUFF_CLI_CAPABILITY, await getTuffCliCapabilityPatch())
  )
  return capabilities.map(localizePlatformCapability)
}

function isLocale(value: string): value is Locale {
  return value === 'zh-CN' || value === 'en-US'
}

function getKeyManager(value: unknown): unknown {
  if (!isRecord(value)) return undefined
  if (!('keyManager' in value)) return undefined
  return (value as KeyManagerHolder).keyManager
}

function isRendererPerfReport(value: unknown): value is RendererPerfReport {
  if (!isRecord(value)) return false

  return (
    typeof value.kind === 'string' &&
    typeof value.at === 'number' &&
    typeof value.eventName === 'string' &&
    typeof value.durationMs === 'number'
  )
}

function closeApp(app: TalexTouch.TouchApp): void {
  setQuitIntent('user-normal', 'renderer-close-app')
  app.window.close()

  app.app.quit()
}

function getOSInformation(): OSInformation {
  return {
    arch: os.arch(),
    cpus: os.cpus(),
    endianness: os.endianness(),
    freemem: os.freemem(),
    homedir: os.homedir(),
    hostname: os.hostname(),
    loadavg: os.loadavg(),
    networkInterfaces: os.networkInterfaces(),
    platform: os.platform(),
    release: os.release(),
    tmpdir: os.tmpdir(),
    totalmem: os.totalmem(),
    type: os.type(),
    uptime: os.uptime(),
    userInfo: os.userInfo(),
    version: os.version()
  }
}

function resolveLocalFilePath(source: string): string | null {
  if (!source) return null

  if (source.startsWith('file:')) {
    try {
      return normalizeAbsolutePath(fileURLToPath(source))
    } catch {
      return null
    }
  }

  if (source.startsWith(`${FILE_SCHEMA}:`)) {
    return normalizeAbsolutePath(resolveTfilePath(source))
  }

  return normalizeAbsolutePath(source)
}

async function canonicalizeDialogPath(
  pathValue: string,
  options: { allowMissingLeaf?: boolean } = {}
): Promise<string | null> {
  const normalized = normalizeAbsolutePath(pathValue)
  if (!normalized) {
    return null
  }
  if (typeof fs.realpath !== 'function') {
    return normalized
  }
  try {
    return await fs.realpath(normalized)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return null
    }
    if (!options.allowMissingLeaf) {
      return null
    }
  }

  const tail: string[] = []
  let current = normalized
  while (true) {
    try {
      if (typeof fs.lstat === 'function') {
        const stat = await fs.lstat(current)
        if (stat.isSymbolicLink()) {
          // Reject dangling or symlinked leaf/ancestor on missing-leaf save targets.
          try {
            const realAncestor = await fs.realpath(current)
            return tail.length > 0 ? path.join(realAncestor, ...tail.reverse()) : realAncestor
          } catch {
            return null
          }
        }
      }
      const realAncestor = await fs.realpath(current)
      return tail.length > 0 ? path.join(realAncestor, ...tail.reverse()) : realAncestor
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return null
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return null
      }
      tail.push(path.basename(current))
      current = parent
    }
  }
}

async function recordDialogPath(pathValue: string, access: DialogAccessMode): Promise<void> {
  const canonical = await canonicalizeDialogPath(pathValue, {
    allowMissingLeaf: access === 'write'
  })
  if (!canonical) {
    return
  }

  const now = Date.now()
  const existing = dialogApprovedPaths.get(canonical) ?? {}
  if (access === 'read') {
    existing.readAt = now
  } else {
    existing.writeAt = now
  }
  dialogApprovedPaths.set(canonical, existing)
  if (dialogApprovedPaths.size <= DIALOG_APPROVED_MAX) {
    return
  }

  const entries = Array.from(dialogApprovedPaths.entries()).sort(
    (a, b) =>
      Math.max(a[1].readAt ?? 0, a[1].writeAt ?? 0) - Math.max(b[1].readAt ?? 0, b[1].writeAt ?? 0)
  )
  for (const [key] of entries.slice(0, entries.length - DIALOG_APPROVED_MAX)) {
    dialogApprovedPaths.delete(key)
  }
}

function isApprovedDialogPath(
  canonicalPath: string,
  access: DialogAccessMode,
  options: { allowApprovedAncestor?: boolean } = {}
): boolean {
  const now = Date.now()
  const checkKey = (key: string): boolean => {
    const grant = dialogApprovedPaths.get(key)
    if (!grant) return false
    const timestamp = access === 'read' ? grant.readAt : grant.writeAt
    if (!timestamp) return false
    if (now - timestamp > DIALOG_APPROVED_TTL_MS) {
      if (access === 'read') {
        delete grant.readAt
      } else {
        delete grant.writeAt
      }
      if (!grant.readAt && !grant.writeAt) {
        dialogApprovedPaths.delete(key)
      }
      return false
    }
    return true
  }

  if (checkKey(canonicalPath)) {
    return true
  }
  if (!options.allowApprovedAncestor || access !== 'read') {
    return false
  }
  let cursor = path.dirname(canonicalPath)
  while (cursor && cursor !== path.dirname(cursor)) {
    if (checkKey(cursor)) {
      return true
    }
    cursor = path.dirname(cursor)
  }
  return false
}

async function ensureApprovedDialogPath(
  pathValue: string,
  access: DialogAccessMode
): Promise<string> {
  const normalized = normalizeAbsolutePath(pathValue)
  if (!normalized) {
    throw new Error('Invalid file path')
  }
  if (access === 'write' && typeof fs.lstat === 'function') {
    try {
      if ((await fs.lstat(normalized)).isSymbolicLink()) {
        throw new Error('Path cannot be a symbolic link')
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error
      }
    }
  }

  const canonical = await canonicalizeDialogPath(normalized, {
    allowMissingLeaf: access === 'write'
  })
  if (!canonical) {
    throw new Error('Invalid file path')
  }

  const grant = dialogApprovedPaths.get(canonical)
  const timestamp = access === 'read' ? grant?.readAt : grant?.writeAt
  if (!timestamp) {
    throw new Error('Path is not approved')
  }

  if (Date.now() - timestamp > DIALOG_APPROVED_TTL_MS) {
    if (grant) {
      if (access === 'read') {
        delete grant.readAt
      } else {
        delete grant.writeAt
      }
      if (!grant.readAt && !grant.writeAt) {
        dialogApprovedPaths.delete(canonical)
      }
    }
    throw new Error('Path approval expired')
  }

  return canonical
}

function getCachedReadFile(path: string): ReadFileCacheEntry | null {
  const entry = readFileCache.get(path)
  if (!entry) {
    return null
  }
  if (Date.now() - entry.cachedAt > READ_FILE_CACHE_TTL_MS) {
    readFileCache.delete(path)
    readFileCacheBytes = Math.max(0, readFileCacheBytes - entry.size)
    return null
  }
  readFileCache.delete(path)
  readFileCache.set(path, entry)
  return entry
}

function setCachedReadFile(path: string, content: string): void {
  const size = Buffer.byteLength(content, 'utf8')
  if (size > READ_FILE_CACHE_MAX_BYTES) {
    return
  }

  const existing = readFileCache.get(path)
  if (existing) {
    readFileCache.delete(path)
    readFileCacheBytes = Math.max(0, readFileCacheBytes - existing.size)
  }

  readFileCache.set(path, {
    content,
    size,
    cachedAt: Date.now()
  })
  readFileCacheBytes += size

  pruneReadFileCache()
}

function pruneReadFileCache(): void {
  while (
    readFileCache.size > READ_FILE_CACHE_MAX_ENTRIES ||
    readFileCacheBytes > READ_FILE_CACHE_TOTAL_BYTES
  ) {
    const oldest = readFileCache.keys().next().value as string | undefined
    if (!oldest) {
      break
    }
    const entry = readFileCache.get(oldest)
    if (entry) {
      readFileCacheBytes = Math.max(0, readFileCacheBytes - entry.size)
    }
    readFileCache.delete(oldest)
  }
}

export class CommonChannelModule extends BaseModule {
  static key: symbol = Symbol.for('CommonChannel')
  name: ModuleKey = CommonChannelModule.key

  private channel: ReturnType<typeof genTouchChannel> | null = null
  private transport: ITuffTransportMain | null = null
  private dbUtils: ReturnType<typeof createDbUtils> | null = null
  private transportDisposers: Array<() => void> = []
  private batteryPollTimer: NodeJS.Timeout | undefined
  /**
   * Undo for the powerMonitor listeners and the polling registration they arm.
   *
   * Kept apart from transportDisposers because these outlive a transport: they attach to the
   * process-wide powerMonitor and to the PollingService singleton, so leaving them behind means a
   * destroyed module can still re-register a global task (#532).
   */
  private batteryDisposers: Array<() => void> = []
  private touchApp: TalexTouch.TouchApp | null = null

  constructor() {
    super(CommonChannelModule.key, {
      create: false,
      dirName: 'channel'
    })
  }

  async onInit({ app }: ModuleInitContext<TalexEvents>): Promise<void> {
    const touchApp = app as TalexTouch.TouchApp
    this.touchApp = touchApp
    const channel = genTouchChannel(touchApp)
    this.channel = channel
    this.transport = getTuffTransportMain(channel, getKeyManager(channel) ?? channel)
    const transport = this.transport
    if (!transport) {
      return
    }

    this.setupBatteryStatusBroadcast(transport)
    this.registerDialogWallpaperHandlers(transport, touchApp)

    const onOpenUrl = this.createOpenUrlHandler()
    this.bindOpenUrlListeners(touchApp, onOpenUrl)

    this.registerBuildVerificationStatusHandlers(transport)
    this.registerTransportHandlers()
  }

  private setupBatteryStatusBroadcast(
    transport: NonNullable<CommonChannelModule['transport']>
  ): void {
    const broadcastBatteryStatus = async (): Promise<void> => {
      const onBattery = safeIsOnBatteryPower()
      const percent = await safeGetBatteryPercent()
      const payload: BatteryStatusPayload = { onBattery, percent }

      const windows = BrowserWindow.getAllWindows()
      for (const win of windows) {
        try {
          transport.broadcastToWindow(win.id, batteryStatusEvent, payload)
        } catch {
          // Ignore broadcast errors
        }
      }
    }

    const startPolling = () => {
      if (idleBudgetCoordinator.isPausedFor('background-hidden')) {
        return
      }
      if (pollingService.isRegistered(BATTERY_POLL_TASK_ID)) {
        return
      }
      pollingService.register(BATTERY_POLL_TASK_ID, () => broadcastBatteryStatus(), {
        interval: 120_000,
        unit: 'milliseconds',
        lane: 'maintenance',
        backpressure: 'latest_wins',
        dedupeKey: BATTERY_POLL_TASK_ID,
        maxInFlight: 1
      })
      pollingService.start()
    }

    const stopPolling = () => {
      pollingService.unregister(BATTERY_POLL_TASK_ID)
    }

    try {
      void broadcastBatteryStatus()

      if (safeIsOnBatteryPower()) {
        startPolling()
      }

      const handleOnAc = (): void => {
        stopPolling()
        void broadcastBatteryStatus()
      }

      const handleOnBattery = (): void => {
        startPolling()
        if (!idleBudgetCoordinator.isPausedFor('background-hidden')) {
          void broadcastBatteryStatus()
        }
      }

      const unsubscribeIdle = idleBudgetCoordinator.subscribe((snapshot) => {
        if (isStatePausedFor(snapshot.state, 'background-hidden')) {
          stopPolling()
          return
        }
        if (safeIsOnBatteryPower()) {
          startPolling()
        }
        void broadcastBatteryStatus()
      })

      powerMonitor.on('on-ac', handleOnAc)
      powerMonitor.on('on-battery', handleOnBattery)

      // Listeners first, then the poll task: dropping the listeners before unregistering means
      // an 'on-battery' arriving mid-teardown cannot re-arm what was just released.
      this.batteryDisposers.push(
        () => unsubscribeIdle(),
        () => powerMonitor.off('on-ac', handleOnAc),
        () => powerMonitor.off('on-battery', handleOnBattery),
        () => stopPolling()
      )
    } catch (error) {
      log.warn('Failed to initialize battery status broadcaster:', { error })
    }
  }

  private registerDialogWallpaperHandlers(
    transport: NonNullable<CommonChannelModule['transport']>,
    touchApp: TalexTouch.TouchApp
  ): void {
    this.transportDisposers.push(
      transport.on(dialogOpenFileEvent, async (payload) => {
        const options = isRecord(payload) ? payload : {}
        const dialogOptions: OpenDialogOptions = {
          title: typeof options.title === 'string' ? options.title : undefined,
          defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
          buttonLabel: typeof options.buttonLabel === 'string' ? options.buttonLabel : undefined,
          filters: Array.isArray(options.filters)
            ? (options.filters as OpenDialogOptions['filters'])
            : undefined,
          properties: Array.isArray(options.properties)
            ? (options.properties as OpenDialogOptions['properties'])
            : ['openFile']
        }
        const result = await dialog.showOpenDialog(
          BrowserWindow.getFocusedWindow() ?? touchApp.window.window,
          dialogOptions
        )
        const filePaths = result.canceled ? [] : (result.filePaths ?? [])
        await Promise.all(filePaths.map((filePath) => recordDialogPath(filePath, 'read')))
        return { filePaths }
      }),
      transport.on(wallpaperListImagesEvent, async (payload) => {
        const folderPath = typeof payload?.folderPath === 'string' ? payload.folderPath : ''
        const recursive = Boolean(payload?.recursive)
        if (!folderPath) {
          return { images: [] }
        }
        return { images: await listWallpaperImages(folderPath, recursive) }
      }),
      transport.on(wallpaperGetDesktopEvent, async () => {
        try {
          const isStartupBlocking = getPerfContextSnapshot(8).some((ctx) =>
            ctx.label.startsWith('StartupModule:')
          )
          if (isStartupBlocking) {
            const cached = wallpaperAdapter.peekDesktopWallpaperPath?.()
            if (cached?.cached) {
              if (cached.path) {
                await recordDialogPath(cached.path, 'read')
                lastWallpaperUnavailableLogAt = 0
                lastWallpaperUnavailableMessage = ''
                return { path: cached.path }
              }
              const error = 'Desktop wallpaper path is unavailable on current system.'
              logWallpaperUnavailable(error, true)
              return { path: null, error }
            }
            const timer = setTimeout(() => {
              wallpaperAdapter.primeDesktopWallpaperPath?.()
            }, 1_500)
            timer.unref?.()
            return { path: null, deferred: true }
          }

          const desktopPath = await wallpaperAdapter.getDesktopWallpaperPath()
          if (desktopPath) {
            await recordDialogPath(desktopPath, 'read')
            lastWallpaperUnavailableLogAt = 0
            lastWallpaperUnavailableMessage = ''
            return { path: desktopPath }
          }
          const error = 'Desktop wallpaper path is unavailable on current system.'
          logWallpaperUnavailable(error, true)
          return { path: null, error }
        } catch (error) {
          const message = toErrorMessage(error)
          logWallpaperUnavailable(message, false)
          return { path: null, error: message }
        }
      }),
      transport.on(wallpaperCopyToLibraryEvent, async (payload) => {
        const rawSourcePath = typeof payload?.sourcePath === 'string' ? payload.sourcePath : ''
        const sourcePath = resolveTfilePath(rawSourcePath).trim()
        const type = payload?.type === 'folder' ? 'folder' : 'file'
        if (!sourcePath) {
          return { storedPath: null, skippedCount: 0, error: 'Wallpaper source path is empty.' }
        }
        let canonicalSourcePath: string
        try {
          const normalizedSource = normalizeAbsolutePath(sourcePath)
          if (!normalizedSource) {
            return {
              storedPath: null,
              skippedCount: 0,
              error: 'Wallpaper source path is invalid.'
            }
          }
          canonicalSourcePath =
            typeof fs.realpath === 'function'
              ? await fs.realpath(normalizedSource)
              : normalizedSource
          const approvedByDialog = isApprovedDialogPath(canonicalSourcePath, 'read', {
            allowApprovedAncestor: type === 'file'
          })
          const approvedByPolicy = isAllowedLocalFilePath(
            canonicalSourcePath,
            getAllowedLocalFileRoots()
          )
          if (!approvedByDialog && !approvedByPolicy) {
            log.warn('Blocked unapproved wallpaper copy request', {
              meta: { type }
            })
            return {
              storedPath: null,
              skippedCount: 0,
              error: 'Wallpaper source path is not approved.'
            }
          }
          const stat = await fs.stat(canonicalSourcePath)
          if (type === 'folder' && !stat.isDirectory()) {
            return {
              storedPath: null,
              skippedCount: 0,
              error: 'Wallpaper source is not a directory.'
            }
          }
          if (type === 'file' && !stat.isFile()) {
            return { storedPath: null, skippedCount: 0, error: 'Wallpaper source is not a file.' }
          }
          if (type === 'file' && !isImagePath(canonicalSourcePath)) {
            return {
              storedPath: null,
              skippedCount: 0,
              error: 'Wallpaper source file is not a supported image.'
            }
          }
          if (type === 'file' && stat.size > MAX_WALLPAPER_COPY_BYTES) {
            return {
              storedPath: null,
              skippedCount: 0,
              error: 'Wallpaper source file exceeds maximum allowed size.'
            }
          }
        } catch (error) {
          const message = toErrorMessage(error)
          log.warn('Wallpaper source path validation failed', {
            meta: { sourcePath, type, error: message }
          })
          return { storedPath: null, skippedCount: 0, error: message }
        }
        const dbUtils = this.getDbUtils()
        const libraryRoot = path.join(touchApp.app.getPath('userData'), 'wallpapers')
        try {
          if (type === 'folder') {
            const result = await copyWallpaperFolderToLibrary(
              canonicalSourcePath,
              libraryRoot,
              dbUtils
            )
            if (!result.storedPath) {
              return {
                storedPath: null,
                skippedCount: result.skippedCount,
                error: 'No supported images were found in the selected folder.'
              }
            }
            return result
          }
          return await copyWallpaperFileToLibrary(canonicalSourcePath, libraryRoot, dbUtils)
        } catch (error) {
          const message = toErrorMessage(error)
          log.warn('Failed to copy wallpaper to library', {
            meta: { sourcePath: canonicalSourcePath, type, error: message }
          })
          return { storedPath: null, skippedCount: 0, error: message }
        }
      })
    )
  }

  private createOpenUrlHandler(): (url: string) => Promise<void> {
    type OpenUrlDecision = 'skip' | 'open' | 'confirm'

    const shouldSkipPromptProtocols = new Set([APP_SCHEMA, FILE_SCHEMA])
    const rendererBaseUrl = process.env.ELECTRON_RENDERER_URL
    const rendererOrigin = (() => {
      if (!rendererBaseUrl) return null
      try {
        return new URL(rendererBaseUrl).origin
      } catch {
        return null
      }
    })()

    const isFrontendLocalUrl = (parsed: URL): boolean => {
      if (!isLocalhostUrl(parsed.toString())) return false

      if (rendererOrigin && parsed.origin === rendererOrigin) return true

      const hash = parsed.hash || ''
      return hash.startsWith('#/') || parsed.pathname.includes('/#/')
    }

    const getOpenUrlDecision = (url: string): OpenUrlDecision => {
      if (!url || url.startsWith('/') || url.startsWith('#')) return 'skip'

      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return 'skip'
      }

      const protocol = parsed.protocol.replace(':', '')

      if (shouldSkipPromptProtocols.has(protocol)) return 'skip'

      if ((protocol === 'http' || protocol === 'https') && isLocalhostUrl(url)) {
        if (isFrontendLocalUrl(parsed)) {
          return 'skip'
        }
        return 'confirm'
      }

      // Scheme allowlist, not just a confirmation. #910 made the 'confirm' branch
      // actually confirm, which removed the silent open — but every remaining
      // protocol still reached shell.openExternal if the user clicked through, and
      // a dialog is a poor place to judge whether `smb:` or a third-party handler
      // scheme is safe. validateExternalUrl already encodes that decision
      // (http/https/mailto/tel/tuff) and is used at a dozen other call sites; this
      // was the one that forwarded renderer-controlled URLs without it (#691).
      // `file:` keeps its prompt. #910 deliberately routed it to 'confirm' rather
      // than opening it, and two tests are named for that behaviour, so it is a
      // decision to preserve — not an omission to tighten. It is absent from the
      // allowlist because that list governs unattended opens elsewhere.
      if (protocol !== 'file') {
        const decision = validateExternalUrl(url)
        if (!decision.allowed) {
          log.warn('Blocked external navigation with a disallowed scheme', {
            meta: { reason: decision.reason, protocol: decision.protocol }
          })
          return 'skip'
        }
      }

      return 'confirm'
    }

    /**
     * Asks before handing a URL to the OS.
     *
     * `will-navigate` on every TouchWindow forwards each blocked navigation here, so this
     * receives renderer-controlled input. `shell.openExternal` on such a URL launches whatever
     * the OS has registered for it — for `file:` that is an arbitrary local file, executable
     * included. The 'confirm' decision existed for this and then opened anyway (#910).
     *
     * Defaults to cancel, and a dialog that fails to show is treated as a refusal.
     */
    const confirmOpen = async (url: string): Promise<boolean> => {
      const parent = BrowserWindow.getFocusedWindow()
      // Long URLs are truncated so the dialog cannot be pushed off screen, and the raw string
      // goes to `detail` rather than `message` so it is never mistaken for app-authored text.
      const shown = url.length > 320 ? `${url.slice(0, 320)}…` : url
      const options = {
        type: 'question' as const,
        buttons: [t('common.cancel'), t('common.open')],
        defaultId: 0,
        cancelId: 0,
        message: t('common.openExternalConfirm'),
        detail: shown,
        noLink: true
      }
      try {
        // Two calls rather than passing `undefined`: the parented overload does not accept it,
        // and a modal with no owner window is the correct shape when nothing is focused.
        const { response } = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options)
        return response === 1
      } catch (error) {
        log.warn('open url confirmation failed, refusing', {
          meta: { url, error: error instanceof Error ? error.message : String(error) }
        })
        return false
      }
    }

    return async (url: string) => {
      const decision = getOpenUrlDecision(url)
      if (decision === 'skip') return
      if (decision === 'open') {
        shell.openExternal(url)
        return
      }

      if (!(await confirmOpen(url))) {
        log.debug('open url refused', { meta: { url, decision } })
        return
      }

      log.debug('open url', { meta: { url, decision } })
      shell.openExternal(url)
    }
  }

  private bindOpenUrlListeners(
    touchApp: TalexTouch.TouchApp,
    onOpenUrl: (url: string) => Promise<void>
  ): void {
    touchApp.app.addListener('open-url', (event, url) => {
      event.preventDefault()

      const regex = /^https?:\/\/(?:localhost|127\.0\.0\.1)/
      if (regex.test(url) && url.includes('/#/')) {
        return
      }

      void onOpenUrl(url)
    })

    touchEventBus.on(TalexEvents.OPEN_EXTERNAL_URL, (event) => {
      void onOpenUrl(event.data)
    })
  }

  private registerBuildVerificationStatusHandlers(
    transport: NonNullable<CommonChannelModule['transport']>
  ): void {
    const resolveBuildVerificationStatus = () => {
      try {
        if (buildVerificationModule?.getVerificationStatus) {
          const status = buildVerificationModule.getVerificationStatus()
          return {
            isOfficialBuild: status.isOfficialBuild,
            verificationFailed: status.verificationFailed,
            hasOfficialKey: status.hasOfficialKey
          }
        }
      } catch (error) {
        log.warn('Failed to get build verification status:', { error })
      }
      return {
        isOfficialBuild: false,
        verificationFailed: false,
        hasOfficialKey: false
      }
    }

    this.transportDisposers.push(
      transport.on(AppEvents.build.getVerificationStatus, resolveBuildVerificationStatus)
    )
  }

  private getDbUtils(): ReturnType<typeof createDbUtils> | null {
    if (this.dbUtils) {
      return this.dbUtils
    }

    try {
      this.dbUtils = createDbUtils(databaseModule.getDb())
      return this.dbUtils
    } catch (error) {
      log.warn('Failed to initialize database utils for wallpaper', { error })
      return null
    }
  }

  private registerTransportHandlers(): void {
    if (!this.transport || !this.channel) {
      return
    }
    const touchApp = this.touchApp
    if (!touchApp) {
      return
    }

    const transport = this.transport
    const registerSafeHandler = this.createSafeOperationHandler(transport)

    registerDefaultPlatformCapabilities()

    this.registerSystemTransportHandlers(transport, touchApp, registerSafeHandler)
    this.registerIndexSettingsTransportHandlers(transport)
    this.registerPluginTempFileTransportHandlers(transport)
    this.registerPresetTransportHandlers(transport, registerSafeHandler)
  }

  /**
   * Refuses a handler call that arrived from a plugin.
   *
   * The transport only binds a handler to the plugin channel when its event is listed in
   * PLUGIN_FACING_EVENTS (#688), so a plugin view cannot reach these through that channel.
   * This guard is defense in depth for that list: window.close ends the application, hide
   * and minimize deny service to the user, and getCwd/getPath/getPackage hand over the
   * filesystem layout that makes a path traversal or a shell sink easy to aim (#807). If one
   * of them is ever added to the list by mistake, the call still fails here.
   */
  private assertHostOnly(context: HandlerContext | undefined, eventName: string): void {
    if (!context?.plugin) return
    log.warn('Blocked a host-only handler invoked from a plugin', {
      meta: { eventName, plugin: context.plugin.name }
    })
    throw new Error('HOST_ONLY_HANDLER')
  }

  private resolvePluginTempNamespace(context?: HandlerContext): string {
    const pluginName = context?.plugin?.name
    if (!pluginName) throw new Error('PLUGIN_CONTEXT_REQUIRED')
    return resolvePluginTempNamespace(pluginName)
  }

  private registerPluginTempFileTransportHandlers(
    transport: NonNullable<CommonChannelModule['transport']>
  ): void {
    this.transportDisposers.push(
      transport.on(PluginEvents.tempFile.create, async (payload, context) => {
        const namespace = this.resolvePluginTempNamespace(context)
        tempFileService.registerNamespace({
          namespace,
          retentionMs: PLUGIN_TEMP_RETENTION_MS,
          automaticCleanup: true
        })

        const result = await tempFileService.createFile({
          namespace,
          ext: payload?.ext,
          text: payload?.text,
          base64: payload?.base64,
          prefix: payload?.prefix
        })

        return {
          url: toTfileUrl(result.path),
          path: result.path,
          sizeBytes: result.sizeBytes,
          createdAt: result.createdAt
        }
      }),
      transport.on(PluginEvents.tempFile.delete, async (payload, context) => {
        const target = resolveTfilePath(payload?.url ?? '')
        const namespace = this.resolvePluginTempNamespace(context)
        const success = target
          ? await tempFileService.deleteFileFromNamespaces(target, [namespace])
          : false
        return { success }
      })
    )
  }

  private createSafeOperationHandler(transport: NonNullable<CommonChannelModule['transport']>) {
    return <TReq, TExtra extends Record<string, unknown> = Record<string, never>>(
      event: TuffEvent<TReq, unknown> & { toEventName: () => string },
      handler: (payload: TReq, context: HandlerContext) => Promise<void | TExtra> | void | TExtra
    ) =>
      transport.on(
        event,
        safeOpHandler(handler, {
          onError: (error) => {
            operationalErrorService.report({
              domain: 'transport',
              operation: event.toEventName(),
              error,
              code: 'TRANSPORT_HANDLER_FAILED',
              userImpact: 'degraded',
              context: { eventName: event.toEventName() }
            })
          }
        })
      )
  }

  private getAppSettingsSnapshot(): AppSetting {
    return getMainConfig(StorageList.APP_SETTING) as AppSetting
  }

  private updateAutoStart(enabled: AutoStartUpdateRequest): AutoStartUpdateResponse {
    const appSettings = this.getAppSettingsSnapshot()
    const startSilent = isConfigSilentLaunchEnabled(appSettings)

    const options: Electron.Settings = {
      openAtLogin: enabled === true,
      openAsHidden: enabled === true && startSilent,
      args: enabled === true && startSilent ? [SILENT_LAUNCH_ARG] : []
    }

    app.setLoginItemSettings(options)
    return app.getLoginItemSettings().openAtLogin
  }

  private getAutoStartStatus(): AutoStartGetResponse {
    return app.getLoginItemSettings().openAtLogin
  }

  private getRuntimeTrayManager(touchApp: TalexTouch.TouchApp): RuntimeTrayManager | null {
    const key = Symbol.for('TrayManager')
    const module = touchApp.moduleManager.getModule(key) as RuntimeTrayManager | undefined
    return module ?? null
  }

  private buildTraySettingsFromAppSettings(
    appSettings: AppSetting,
    touchApp: TalexTouch.TouchApp
  ): TraySettingsGetResponse {
    const setup = appSettings?.setup ?? {}
    const trayManager = this.getRuntimeTrayManager(touchApp)
    const available = trayManager !== null

    if (available && trayManager?.getRuntimeSettingsSnapshot) {
      return trayManager.getRuntimeSettingsSnapshot()
    }

    return {
      showTray: setup.showTray !== false,
      hideDock:
        typeof setup.hideDock === 'boolean' ? setup.hideDock : appSettingOriginData.setup.hideDock,
      available,
      trayReady: false,
      windowVisible: touchApp.window.window.isVisible()
    }
  }

  private updateTraySettings(
    payload: TraySettingsUpdateRequest | undefined,
    touchApp: TalexTouch.TouchApp
  ): TraySettingsUpdateResponse {
    const appSettings = this.getAppSettingsSnapshot()
    const setup = appSettings?.setup ?? {}

    const nextShowTray =
      typeof payload?.showTray === 'boolean' ? payload.showTray : setup.showTray !== false
    const nextHideDock =
      typeof payload?.hideDock === 'boolean'
        ? payload.hideDock
        : typeof setup.hideDock === 'boolean'
          ? setup.hideDock
          : appSettingOriginData.setup.hideDock

    saveMainConfig(StorageList.APP_SETTING, {
      ...appSettings,
      setup: {
        ...setup,
        showTray: nextShowTray,
        hideDock: nextHideDock
      }
    })

    const updatedSettings = this.getAppSettingsSnapshot()
    const trayManager = this.getRuntimeTrayManager(touchApp)
    if (trayManager?.applyRuntimeSettings) {
      return trayManager.applyRuntimeSettings()
    }

    return this.buildTraySettingsFromAppSettings(updatedSettings, touchApp)
  }

  private registerSystemTransportHandlers(
    transport: NonNullable<CommonChannelModule['transport']>,
    touchApp: TalexTouch.TouchApp,
    registerSafeHandler: ReturnType<CommonChannelModule['createSafeOperationHandler']>
  ): void {
    const electronApp = touchApp.app
    let watchingAccessibilitySupport = false
    const pushAccessibilitySupport = (_event: unknown, enabled: boolean): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        // notifyTo without a plugin context refuses plugin renderers.
        if (!window.isDestroyed())
          transport.notifyTo(
            window.webContents,
            AppEvents.system.accessibilitySupportChanged,
            enabled
          )
      }
    }

    this.transportDisposers.push(
      () => {
        if (watchingAccessibilitySupport)
          electronApp.removeListener('accessibility-support-changed', pushAccessibilitySupport)
      },
      transport.on(AppEvents.system.accessibilitySupportGet, (_payload, context) => {
        // Whether someone relies on assistive technology is personal; Chromium keeps it from web
        // content as well.
        this.assertHostOnly(context, 'system.accessibilitySupportGet')
        if (!watchingAccessibilitySupport) {
          watchingAccessibilitySupport = true
          electronApp.on('accessibility-support-changed', pushAccessibilitySupport)
        }
        return electronApp.isAccessibilitySupportEnabled()
      }),
      transport.on<StartupRequest, StartupResponse>(
        AppEvents.system.startup,
        (payload, context) => {
          const rendererStartTime =
            typeof payload?.rendererStartTime === 'number' ? payload.rendererStartTime : Date.now()
          const currentTime = Date.now()

          const sender = context.sender as Electron.WebContents | undefined
          const senderId = sender?.id ?? touchApp.window.window.webContents.id
          const primaryRendererId = touchApp.window.window.webContents.id

          if (senderId === primaryRendererId) {
            const analytics = getStartupAnalytics()
            analytics.setRendererProcessMetrics({
              startTime: rendererStartTime,
              readyTime: currentTime,
              domContentLoaded: undefined,
              firstInteractive: undefined,
              loadEventEnd: undefined
            })
          }

          return {
            id: senderId,
            version: touchApp.version,
            path: {
              rootPath: touchApp.rootPath,
              appPath: electronApp.getAppPath(),
              appDataPath: electronApp.getPath('appData'),
              userDataPath: electronApp.getPath('userData'),
              tempPath: electronApp.getPath('temp'),
              homePath: electronApp.getPath('home'),
              exePath: electronApp.getPath('exe'),
              modulePath: path.join(touchApp.rootPath, 'modules'),
              configPath: path.join(touchApp.rootPath, 'config'),
              pluginPath: path.join(touchApp.rootPath, 'plugins')
            },
            isPackaged: electronApp.isPackaged,
            isDev: touchApp.version === TalexTouch.AppVersion.DEV,
            isRelease: touchApp.version === TalexTouch.AppVersion.RELEASE,
            platform: process.platform,
            arch: process.arch,
            t: {
              _s: process.getCreationTime() ?? Date.now(),
              s: rendererStartTime,
              e: currentTime,
              p: process.uptime(),
              h: process.hrtime()
            }
          }
        }
      ),
      transport.on(PlatformEvents.capabilities.list, async (payload) => {
        const query = normalizeCapabilityQuery(payload)
        return await listPlatformCapabilities(query)
      }),
      transport.on(AppEvents.window.rendererReady, (_payload, context) => {
        // Host-only for the same reason as the other window handlers: a plugin view must not
        // be able to declare the primary renderer ready and have a queued destination
        // delivered into a page it does not own.
        this.assertHostOnly(context, 'window.rendererReady')
        const sender = context.sender as Electron.WebContents | undefined
        if (typeof sender?.id !== 'number') return
        getAppDestinationNavigationService(touchApp).markPrimaryRendererReady(sender.id)
      }),
      transport.on(AppEvents.window.close, (_payload, context) => {
        this.assertHostOnly(context, 'window.close')
        return closeApp(touchApp)
      }),
      transport.on(AppEvents.window.hide, (_payload, context) => {
        this.assertHostOnly(context, 'window.hide')
        touchApp.window.window.hide()
      }),
      transport.on(AppEvents.window.minimize, (_payload, context) => {
        this.assertHostOnly(context, 'window.minimize')
        touchApp.window.minimize()
      }),
      transport.on(AppEvents.window.maximize, () => touchApp.window.maximize()),
      transport.on(AppEvents.window.unmaximize, () => touchApp.window.unmaximize()),
      transport.on(AppEvents.window.toggleMaximize, () => touchApp.window.toggleMaximize()),
      transport.on(AppEvents.window.isMaximized, () => touchApp.window.isMaximized()),
      // Pushed rather than polled: the state also changes from title-bar double clicks, the OS
      // shortcut and edge snapping, none of which the renderer sees.
      touchApp.window.onMaximizedChanged((maximized) => {
        void transport
          .sendTo(touchApp.window.window.webContents, AppEvents.window.maximizedChanged, maximized)
          .catch(() => {})
      }),
      transport.on(AppEvents.window.focus, () => touchApp.window.window.focus()),
      transport.on(AppEvents.window.show, () => {
        touchApp.window.window.show()
        touchApp.window.window.focus()
      }),
      // CoreBox is a separate window with its own renderer, so its ⌘K row cannot navigate the
      // main window itself: main reveals it and delivers the route.
      transport.on(AppEvents.window.openSettings, (_payload, context) => {
        this.assertHostOnly(context, 'window.openSettings')
        const result = getAppDestinationNavigationService(touchApp).open('settings-overview')
        return result.status !== 'unavailable'
      }),
      // The way out of a call the usage limit refused, from a surface with its own renderer.
      transport.on(AppEvents.window.openUsageLimits, (_payload, context) => {
        this.assertHostOnly(context, 'window.openUsageLimits')
        const result = getAppDestinationNavigationService(touchApp).open('settings-audit')
        return result.status !== 'unavailable'
      }),
      transport.on(AppEvents.debug.openDevTools, (payload, context) => {
        // DevTools runs arbitrary JS in the main renderer and exposes everything it holds, so a
        // plugin view reaching this handler is a way out of the plugin sandbox (#783).
        this.assertHostOnly(context, 'debug.openDevTools')
        // The same intent already exists for Ctrl+R, which touch-app.ts blocks once packaged.
        if (app.isPackaged) {
          log.warn('Refused to open DevTools in a packaged build')
          return
        }
        const options =
          payload && typeof payload === 'object' ? (payload as OpenDevToolsOptions) : undefined
        touchApp.window.openDevTools(options)
      }),
      transport.on(AppEvents.security.reportCspViolation, (payload, context) => {
        // Host renderer only: a plugin view reporting its own violations would let it write
        // arbitrary lines into the host's log under a security-sounding prefix.
        this.assertHostOnly(context, 'security.reportCspViolation')
        if (!payload || typeof payload !== 'object') return

        // Persists enforcing CSP violations in the main log because the renderer logger only
        // writes to a DevTools console that is closed during normal use (#689).
        log.warn(
          `[csp-violation] ${payload.effectiveDirective} blocked ${payload.blockedURI || '<inline>'}`,
          {
            meta: {
              documentURI: payload.documentURI,
              sourceFile: payload.sourceFile,
              line: payload.lineNumber
            }
          }
        )
      }),
      transport.on(AppEvents.security.reportComponentError, (payload, context) => {
        // Host renderer only, for the same reason as the CSP report: a plugin view
        // must not be able to write arbitrary lines into the host's log.
        this.assertHostOnly(context, 'security.reportComponentError')
        if (!payload || typeof payload !== 'object') return

        // A component that throws leaves its subtree unrendered, so what the reader
        // reports is "this page went blank". The route is what lets that be matched
        // to a stack; the renderer logger alone only reaches a devtools console.
        log.error(`[renderer-error] ${payload.route} ${payload.lifecycle}: ${payload.message}`, {
          meta: { stack: payload.stack }
        })
      }),
      transport.on(AppEvents.system.getCwd, (_payload, context) => {
        this.assertHostOnly(context, 'system.getCwd')
        return process.cwd()
      }),
      transport.on(AppEvents.system.getOS, () => getOSInformation()),
      transport.on(AppEvents.icon.resolveGlyph, async (payload) => ({
        glyphs: await resolveIconGlyphs(payload?.classes ?? [])
      })),
      transport.on(AppEvents.system.getPackage, (_payload, context) => {
        this.assertHostOnly(context, 'system.getPackage')
        return packageJson
      }),
      transport.on<void, AutoStartGetResponse>(AppEvents.system.autoStartGet, () =>
        this.getAutoStartStatus()
      ),
      transport.on<AutoStartUpdateRequest, AutoStartUpdateResponse>(
        AppEvents.system.autoStartUpdate,
        (enabled) => this.updateAutoStart(enabled)
      ),
      transport.on<void, TraySettingsGetResponse>(AppEvents.system.traySettingsGet, () =>
        this.buildTraySettingsFromAppSettings(this.getAppSettingsSnapshot(), touchApp)
      ),
      transport.on<TraySettingsUpdateRequest, TraySettingsUpdateResponse>(
        AppEvents.system.traySettingsUpdate,
        (payload) => this.updateTraySettings(payload, touchApp)
      ),
      transport.on(AppEvents.system.getPath, (payload, context) => {
        this.assertHostOnly(context, 'system.getPath')
        const name = typeof payload?.name === 'string' ? payload.name : ''
        if (!name) {
          return null
        }
        try {
          return electronApp.getPath(name as AppPathName)
        } catch (error) {
          log.warn(`Failed to resolve app path: ${name}`, { error })
          return null
        }
      }),
      transport.on(AppEvents.system.getActiveApp, async (payload) => {
        return await activeAppService.getActiveApp({
          forceRefresh: payload?.forceRefresh === true,
          includeIcon: payload?.includeIcon === true
        })
      }),
      ...registerSystemApplicationHandlers(transport),
      ...registerSystemSelectionCaptureHandlers(transport),
      ...registerSystemSecureStoreHandlers(transport, {
        rootPath: () => touchApp.rootPath,
        logger: log
      }),
      ...registerSystemShellHandlers(transport, {
        configRootPath: () => storageModule.filePath,
        appRootPath: () => touchApp.rootPath,
        logger: log,
        registerSafeHandler,
        resolveIndexedActionPath: (rawPath) =>
          fileProvider.assetService.resolveIndexedActionPath(rawPath)
      }),
      transport.on(AppEvents.i18n.setLocale, (payload) => {
        const locale = getOptionalStringProp(payload, 'locale')
        if (locale && isLocale(locale)) {
          setLocale(locale)
          touchEventBus.emit(TalexEvents.LANGUAGE_CHANGED, new LanguageChangedEvent(locale))
        }
      }),
      transport.on(AppEvents.analytics.perfReport, (payload) => {
        if (isRendererPerfReport(payload)) {
          perfMonitor.recordRendererReport(payload)
        }
      }),
      transport.on(StorageEvents.cleanup.fileIndex, async (payload) => {
        return await cleanupFileIndex(payload ?? {})
      }),
      transport.on(StorageEvents.cleanup.downloads, async (payload) => {
        return await cleanupDownloads(payload ?? {})
      }),
      transport.on(StorageEvents.cleanup.updates, async () => {
        return await cleanupUpdates()
      }),
      transport.on(systemGetStorageUsageEvent, async (payload) => {
        const storageStats = storageModule.getCacheStats()
        return await getStorageUsageReport({
          include: payload?.include,
          dbClient: databaseModule.getClient(),
          cacheStats: {
            'storage.lru': storageStats.cachedConfigs,
            'storage.plugins': storageStats.pluginConfigs,
            'storage.dirty': storageStats.dirtyConfigs
          }
        })
      }),
      transport.on<ReadFileRequest, string>(AppEvents.system.readFile, async (payload) => {
        return await this.readSystemFile(payload)
      }),
      transport.onStream(AppEvents.fileIndex.progress, (_payload, context) => {
        fileProvider.registerProgressStream(context)
      })
    )
  }

  private registerIndexSettingsTransportHandlers(
    transport: NonNullable<CommonChannelModule['transport']>
  ): void {
    fileProvider.registerOpenersChannel?.(transport)

    this.transportDisposers.push(
      transport.on(AppEvents.fileIndex.status, async () => {
        try {
          const capacityHorizon = await fileProvider.getCapacityHorizonMs()
          return {
            ...fileProvider.getIndexingStatus(),
            indexStorage: await databaseModule.getSearchIndexStorage(),
            ...(capacityHorizon !== null ? { capacityHorizon } : {})
          }
        } catch (error) {
          const report = reportFileIndexTransportFailure('STATUS', error)
          return {
            isInitializing: false,
            initializationFailed: true,
            errorCode: report.code,
            retryable: report.retryable,
            reportId: report.id,
            startupReady: false,
            startupPending: false,
            startupErrorCode: null,
            progress: { stage: null, current: 0, total: 0 },
            startTime: null,
            estimatedCompletion: null,
            estimatedRemainingMs: null,
            averageItemsPerSecond: 0
          }
        }
      }),
      transport.on(AppEvents.fileIndex.stats, async () => {
        try {
          return await fileProvider.getIndexStats()
        } catch (error) {
          const report = reportFileIndexTransportFailure('STATS', error)
          return {
            totalFiles: 0,
            failedFiles: 0,
            skippedFiles: 0,
            completedFiles: 0,
            embeddingCompletedFiles: 0,
            embeddingRows: 0,
            errorCode: report.code,
            reportId: report.id
          }
        }
      }),
      transport.on<void, FileIndexContentSettings>(
        AppEvents.fileIndex.settingsGet,
        async (_payload, context) => {
          this.assertHostOnly(context, 'fileIndex.settingsGet')
          return await fileProvider.getContentIndexSettings()
        }
      ),
      transport.on<FileIndexContentSettingsUpdate, FileIndexContentSettings>(
        AppEvents.fileIndex.settingsUpdate,
        async (payload, context) => {
          this.assertHostOnly(context, 'fileIndex.settingsUpdate')
          if (typeof payload?.contentIndexingEnabled !== 'boolean') {
            throw new Error('FILE_INDEX_CONTENT_SETTING_INVALID')
          }
          return await fileProvider.updateContentIndexSettings(payload.contentIndexingEnabled)
        }
      ),
      transport.on(AppEvents.fileIndex.failedFiles, async () => {
        try {
          return await fileProvider.getFailedFiles()
        } catch (error) {
          const report = reportFileIndexTransportFailure('FAILED_FILES', error)
          return {
            files: [],
            errorCode: report.code,
            retryable: report.retryable,
            reportId: report.id
          }
        }
      }),
      transport.on(AppEvents.fileIndex.batteryLevel, async () => {
        try {
          return await fileProvider.getBatteryLevel()
        } catch (error) {
          reportFileIndexTransportFailure('BATTERY_LEVEL', error)
          return null
        }
      }),
      transport.on<FileIndexPreviewResourceRequest, FileIndexPreviewResourceResult>(
        AppEvents.fileIndex.previewResource,
        async (payload, context) => {
          this.assertHostOnly(context, 'fileIndex.previewResource')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, errorCode: 'FILE_INDEX_PREVIEW_PATH_INVALID' }
          }
          try {
            const clipboardId = payload?.clipboardId
            const previewPath =
              clipboardId === undefined
                ? await fileProvider.resolvePreviewResourcePath(inputPath)
                : await clipboardModule.resolveCapturedFilePreviewPath(clipboardId, inputPath)
            if (!previewPath) {
              return { success: false, errorCode: 'FILE_INDEX_PREVIEW_NOT_AVAILABLE' }
            }
            const grant = issueTfilePreviewGrant(previewPath)
            return { success: true, ...grant }
          } catch (error) {
            const report = reportFileIndexTransportFailure('PREVIEW_RESOURCE', error)
            return {
              success: false,
              errorCode: report.code,
              reportId: report.id
            }
          }
        }
      ),
      transport.on<FileIndexDefaultApplicationRequest, FileIndexDefaultApplicationResult>(
        AppEvents.fileIndex.defaultApplication,
        async (payload, context) => {
          this.assertHostOnly(context, 'fileIndex.defaultApplication')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, errorCode: 'FILE_INDEX_DEFAULT_APPLICATION_PATH_INVALID' }
          }
          try {
            // Same boundary as the preview grant: the path must be an indexed ordinary file, so
            // this cannot be used to probe what the OS opens for arbitrary paths.
            const indexedPath = await fileProvider.resolvePreviewResourcePath(inputPath)
            if (!indexedPath) {
              return { success: true, application: null, candidates: [] }
            }
            const resolution = await resolveDefaultApplicationTarget(indexedPath)
            if (!resolution) {
              return { success: true, application: null, candidates: [] }
            }
            const candidates = await Promise.all(
              resolution.candidates.map((candidate) => projectApplicationTarget(candidate))
            )
            // `application` is a copy of `candidates[0]`, never the same object. The two fields
            // deliberately describe the same application, and handing back one reference twice
            // made the structured clone across the IPC boundary collapse the repeat: the button
            // rendered "Music" while the menu's first row arrived with no name and no icon.
            const [preferred] = candidates
            return {
              success: true,
              application: preferred ? { ...preferred } : null,
              candidates
            }
          } catch (error) {
            const report = reportFileIndexTransportFailure('DEFAULT_APPLICATION', error)
            return {
              success: false,
              errorCode: report.code,
              reportId: report.id
            }
          }
        }
      ),
      transport.on<FileIndexOpenWithRequest, FileIndexOpenWithResult>(
        AppEvents.fileIndex.openWith,
        async (payload, context) => {
          this.assertHostOnly(context, 'fileIndex.openWith')
          const inputPath = getOptionalStringProp(payload, 'path')
          const applicationId = getOptionalStringProp(payload, 'applicationId')
          if (!inputPath || !applicationId) {
            return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_REQUEST_INVALID' }
          }
          if (process.platform !== 'darwin') {
            return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_UNSUPPORTED' }
          }
          if (
            [payload.lineNumber, payload.pageNumber].some(
              (position) =>
                position !== undefined &&
                (typeof position !== 'number' || !Number.isSafeInteger(position) || position <= 0)
            )
          ) {
            return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_NAVIGATION_INVALID' }
          }
          try {
            const indexedPath = await fileProvider.resolvePreviewResourcePath(inputPath)
            if (!indexedPath) {
              return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_FILE_UNAVAILABLE' }
            }

            // The caller names a choice, never a path. Re-resolving here means the only
            // applications reachable through this event are the ones the OS itself offers for
            // this specific file — a renderer cannot ask for an arbitrary bundle, and a stale
            // menu cannot launch something LaunchServices no longer associates.
            const resolution = await resolveDefaultApplicationTarget(indexedPath)
            const chosen = resolution?.candidates.find(
              (candidate) => (candidate.bundleId || candidate.path) === applicationId
            )
            if (!chosen) {
              return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_APPLICATION_UNKNOWN' }
            }

            // Belt to the re-resolution's braces: the same installed-app policy `system.openApp`
            // enforces, so a bundle outside the application roots stays unlaunchable however it
            // came to be in the list.
            const decision = evaluateInstalledAppPath(chosen.path)
            if (!decision.allowed) {
              return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_APPLICATION_REJECTED' }
            }

            return await openPathWithApplication(indexedPath, chosen, {
              lineNumber: payload.lineNumber,
              pageNumber: payload.pageNumber
            })
          } catch (error) {
            const report = reportFileIndexTransportFailure('OPEN_WITH', error)
            return {
              success: false,
              errorCode: report.code,
              reportId: report.id
            }
          }
        }
      ),
      transport.on(AppEvents.fileIndex.quickLook, async (payload, context) => {
        this.assertHostOnly(context, 'fileIndex.quickLook')
        const inputPath = getOptionalStringProp(payload, 'path')
        if (!inputPath) return { success: false, error: 'PATH_EMPTY' }
        const target = path.resolve(inputPath)
        let canonicalTarget = target
        try {
          await fs.stat(target)
          await fs.access(target, fs.constants.R_OK)
          if (typeof fs.realpath === 'function') {
            canonicalTarget = await fs.realpath(target)
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          return {
            success: false,
            error: code === 'EACCES' || code === 'EPERM' ? 'PERMISSION_DENIED' : 'PATH_NOT_FOUND'
          }
        }
        if (process.platform === 'darwin') {
          const win = this.touchApp?.window.window
          if (win && !win.isDestroyed()) {
            win.previewFile(canonicalTarget)
            return { success: true }
          }
        }
        // Never fall back to shell.openPath here: quickLook is a preview action and must not
        // execute scripts, installers, or packages via OS file associations.
        shell.showItemInFolder(canonicalTarget)
        return { success: true }
      }),
      transport.on(AppEvents.fileIndex.showPackageContents, async (payload, context) => {
        this.assertHostOnly(context, 'fileIndex.showPackageContents')
        const inputPath = getOptionalStringProp(payload, 'path')
        if (!inputPath) return { success: false, error: 'PATH_EMPTY' }
        const target = path.resolve(inputPath)
        try {
          await fs.stat(target)
          await fs.access(target, fs.constants.R_OK)
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          return {
            success: false,
            error: code === 'EACCES' || code === 'EPERM' ? 'PERMISSION_DENIED' : 'PATH_NOT_FOUND'
          }
        }
        const contentsDir = path.join(target, 'Contents')
        try {
          const stat = await fs.stat(contentsDir)
          await fs.access(contentsDir, fs.constants.R_OK)
          if (stat.isDirectory()) {
            const canonicalContentsDir =
              typeof fs.realpath === 'function' ? await fs.realpath(contentsDir) : contentsDir
            if (hasMacPackageExtension(canonicalContentsDir)) {
              return { success: false, error: 'PACKAGE_CONTENTS_NOT_FOUND' }
            }
            const error = await shell.openPath(canonicalContentsDir)
            return { success: !error, error: error || undefined }
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          if (code === 'EACCES' || code === 'EPERM') {
            return { success: false, error: 'PERMISSION_DENIED' }
          }
        }
        return { success: false, error: 'PACKAGE_CONTENTS_NOT_FOUND' }
      }),
      transport.on(AppEvents.fileIndex.getInfo, async (payload, context) => {
        this.assertHostOnly(context, 'fileIndex.getInfo')
        const inputPath = getOptionalStringProp(payload, 'path')
        if (!inputPath) return { success: false, error: 'PATH_EMPTY' }
        const target = path.resolve(inputPath)
        try {
          await fs.stat(target)
          await fs.access(target, fs.constants.R_OK)
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          return {
            success: false,
            error: code === 'EACCES' || code === 'EPERM' ? 'PERMISSION_DENIED' : 'PATH_NOT_FOUND'
          }
        }
        if (process.platform === 'darwin') {
          try {
            const escaped = target.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
            await execFileAsync('osascript', [
              '-e',
              `tell application "Finder" to open information window of (POSIX file "${escaped}" as alias)`
            ])
            return { success: true }
          } catch {
            shell.showItemInFolder(target)
            return { success: true }
          }
        }
        shell.showItemInFolder(target)
        return { success: true }
      }),
      transport.on(AppEvents.fileIndex.openInTerminal, async (payload, context) => {
        this.assertHostOnly(context, 'fileIndex.openInTerminal')
        const inputPath = getOptionalStringProp(payload, 'path')
        if (!inputPath) return { success: false, error: 'PATH_EMPTY' }
        const target = path.resolve(inputPath)
        let dirPath = target
        try {
          const stat = await fs.stat(target)
          if (!stat.isDirectory()) {
            dirPath = path.dirname(target)
          }
          await fs.access(dirPath, fs.constants.R_OK | fs.constants.X_OK)
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          return {
            success: false,
            error: code === 'EACCES' || code === 'EPERM' ? 'PERMISSION_DENIED' : 'PATH_NOT_FOUND'
          }
        }
        const inventory = await getDirectoryTerminals()
        const preferred = resolvePreferredTerminal(inventory).terminal
        if (!preferred) return { success: false, error: 'TERMINAL_UNAVAILABLE' }
        const success = await openDirectoryInTerminal(preferred, dirPath)
        return { success }
      }),
      transport.on(AppEvents.fileIndex.systemShare, async (payload, context) => {
        this.assertHostOnly(context, 'fileIndex.systemShare')
        const inputPath = getOptionalStringProp(payload, 'path')
        if (!inputPath) return { success: false, error: 'PATH_EMPTY' }
        const target = path.resolve(inputPath)
        try {
          await fs.stat(target)
          await fs.access(target, fs.constants.R_OK)
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          return {
            success: false,
            error: code === 'EACCES' || code === 'EPERM' ? 'PERMISSION_DENIED' : 'PATH_NOT_FOUND'
          }
        }
        const res = await nativeShareService.share({ files: [target] })
        return { success: res.success, error: res.error }
      }),
      transport.on<FileIndexAddPathRequest, FileIndexAddPathResult>(
        AppEvents.fileIndex.addPath,
        async (payload) => {
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, status: 'invalid', reason: 'path-empty' }
          }
          try {
            return await fileProvider.addWatchPath(inputPath)
          } catch (error) {
            const report = reportFileIndexTransportFailure('ADD_PATH', error)
            return {
              success: false,
              status: 'error',
              errorCode: report.code,
              reportId: report.id
            }
          }
        }
      ),
      transport.on(AppEvents.fileIndex.rebuild, async (payload) => {
        try {
          return await fileProvider.rebuildIndex(payload ?? undefined)
        } catch (error) {
          const report = operationalErrorService.report({
            domain: 'file-index',
            operation: 'rebuild-handler',
            error,
            code: 'FILE_INDEX_REBUILD_HANDLER_FAILED',
            userImpact: 'blocked'
          })
          return {
            success: false,
            errorCode: report.code,
            retryable: report.retryable,
            reportId: report.id
          }
        }
      }),
      transport.on<IndexedSourceDiagnosticsRequest | void, IndexedSourceDiagnosticsResponse>(
        AppEvents.indexedSource.diagnostics,
        async (payload) => {
          const sourceId = getOptionalStringProp(payload, 'sourceId')?.trim()
          try {
            if (sourceId) {
              const source = await indexingRuntime.getSourceDiagnostics(sourceId)
              const sources = source ? [source] : []
              const ready = sources.filter((entry) => entry.health.status === 'ready').length
              const degraded = sources.filter((entry) => entry.health.status === 'degraded').length
              return sanitizeFileIndexDiagnosticsSnapshot({
                generatedAt: Date.now(),
                summary: {
                  total: sources.length,
                  byStatus: sources.reduce<Record<string, number>>((summary, entry) => {
                    summary[entry.health.status] = (summary[entry.health.status] ?? 0) + 1
                    return summary
                  }, {}),
                  ready,
                  degraded,
                  unavailable: sources.length - ready - degraded
                },
                sources
              })
            }

            return sanitizeFileIndexDiagnosticsSnapshot(await indexingRuntime.getDiagnostics())
          } catch (error) {
            reportIndexedSourceTransportFailure('DIAGNOSTICS', sourceId ?? '', error)
            return {
              generatedAt: Date.now(),
              summary: { total: 0, byStatus: {}, ready: 0, degraded: 0, unavailable: 0 },
              sources: []
            }
          }
        }
      ),
      transport.on<IndexedSourceResetRuntimeRequest, IndexedSourceResetRuntimeResult>(
        AppEvents.indexedSource.reset,
        async (payload) => {
          const sourceId = getRequiredSourceId(payload)
          if (!sourceId) {
            const now = Date.now()
            return {
              sourceId: '',
              reason: IndexedSourceResetReasons.HealthRepair,
              clearedSearchIndex: false,
              clearedScanProgress: false,
              startedAt: now,
              completedAt: now,
              error: 'source-id-empty'
            }
          }

          try {
            const result = await indexingRuntime.resetSourceRuntimeState(sourceId, {
              reason: getOptionalStringProp(payload, 'reason') as never,
              clearSearchIndex: getOptionalBooleanProp(payload, 'clearSearchIndex'),
              clearScanProgress: getOptionalBooleanProp(payload, 'clearScanProgress')
            })
            return sanitizeFileIndexResetResult(result)
          } catch (error) {
            const report = reportIndexedSourceTransportFailure('RESET', sourceId, error)
            const now = Date.now()
            return {
              sourceId,
              reason: IndexedSourceResetReasons.HealthRepair,
              clearedSearchIndex: false,
              clearedScanProgress: false,
              startedAt: now,
              completedAt: now,
              error: report.code,
              errorCode: report.code,
              retryable: report.retryable,
              reportId: report.id
            }
          }
        }
      ),
      transport.on<IndexedSourceReconcileRuntimeRequest, IndexedSourceReconcileRuntimeResult>(
        AppEvents.indexedSource.reconcile,
        async (payload) => {
          const sourceId = getRequiredSourceId(payload)
          if (!sourceId) {
            const now = Date.now()
            return {
              sourceId: '',
              added: 0,
              changed: 0,
              deleted: 0,
              skipped: 1,
              errors: 1,
              startedAt: now,
              completedAt: now,
              reason: 'source-id-empty'
            }
          }

          try {
            const result = await indexingRuntime.reconcileSource(sourceId, {
              reason: getOptionalStringProp(payload, 'reason') as never
            })
            return sanitizeFileIndexReconcileResult(result)
          } catch (error) {
            const report = reportIndexedSourceTransportFailure('RECONCILE', sourceId, error)
            const now = Date.now()
            return {
              sourceId,
              added: 0,
              changed: 0,
              deleted: 0,
              skipped: 0,
              errors: 1,
              startedAt: now,
              completedAt: now,
              reason: report.code,
              errorCode: report.code,
              retryable: report.retryable,
              reportId: report.id
            }
          }
        }
      ),
      transport.on<IndexedSourceScanRuntimeRequest, IndexedSourceScanRuntimeResult>(
        AppEvents.indexedSource.scan,
        async (payload) => {
          const sourceId = getRequiredSourceId(payload)
          const reason = getOptionalStringProp(payload, 'reason')
          if (!sourceId) {
            const now = Date.now()
            return {
              sourceId: '',
              batches: 0,
              records: 0,
              indexedRecords: 0,
              startedAt: now,
              completedAt: now,
              error: 'source-id-empty'
            }
          }
          if (!reason) {
            const now = Date.now()
            return {
              sourceId,
              batches: 0,
              records: 0,
              indexedRecords: 0,
              startedAt: now,
              completedAt: now,
              error: 'reason-empty'
            }
          }

          try {
            return await indexingRuntime.scanSource(sourceId, reason as never)
          } catch (error) {
            const report = reportIndexedSourceTransportFailure('SCAN', sourceId, error)
            const now = Date.now()
            return {
              sourceId,
              batches: 0,
              records: 0,
              indexedRecords: 0,
              startedAt: now,
              completedAt: now,
              error: report.code,
              errorCode: report.code,
              retryable: report.retryable,
              reportId: report.id
            }
          }
        }
      ),
      transport.on<void, SearchProviderConfigResponse>(
        AppEvents.indexedSource.providerConfigGet,
        async () => getSearchProviderConfigResponse()
      ),
      transport.on<SearchProviderConfigUpdateRequest, SearchProviderConfigUpdateResult>(
        AppEvents.indexedSource.providerConfigUpdate,
        async (payload) => updateSearchProviderConfig(payload)
      ),
      transport.on(AppEvents.deviceIdle.getSettings, () => deviceIdleService.getSettings()),
      transport.on(AppEvents.deviceIdle.updateSettings, (payload) =>
        deviceIdleService.updateSettings(payload ?? {})
      ),
      transport.on(AppEvents.deviceIdle.getDiagnostic, async () => ({
        ...(await deviceIdleService.canRun()),
        settings: deviceIdleService.getSettings()
      })),
      transport.on(AppEvents.appIndex.getSettings, (_payload, context) => {
        this.assertHostOnly(context, 'appIndex.getSettings')
        return appProvider.getAppIndexSettings()
      }),
      transport.on(AppEvents.appIndex.updateSettings, (payload, context) => {
        this.assertHostOnly(context, 'appIndex.updateSettings')
        return appProvider.updateAppIndexSettings(payload ?? {})
      }),
      transport.on<AppIndexAddPathRequest, AppIndexAddPathResult>(
        AppEvents.appIndex.addPath,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.addPath')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, status: 'invalid', reason: 'path-empty' }
          }
          return appProvider.addAppByPath(inputPath)
        }
      ),
      transport.on(AppEvents.appIndex.listEntries, (_payload, context) => {
        this.assertHostOnly(context, 'appIndex.listEntries')
        return appProvider.listManagedEntries()
      }),
      // The app index's management surface: the user's launch history, the names they gave an
      // app, the entries themselves, and the host's own global shortcuts. None of these events is
      // on PLUGIN_FACING_EVENTS, so the transport keeps them off the plugin channel (#688); the
      // audience is still asserted on every handler here so that adding one to that list by
      // mistake does not hand a plugin the power to launch an application, delete an entry, or
      // read back what the user runs.
      transport.on(AppEvents.appIndex.listSummaries, async (_payload, context) => {
        this.assertHostOnly(context, 'appIndex.listSummaries')
        // The result is passed through rather than wrapped: a failed usage read reports itself,
        // and `success: true` here would present every application as never launched.
        return await appProvider.entryActions.listSummaries()
      }),
      transport.on<AppIndexUpsertEntryRequest, AppIndexEntryMutationResult>(
        AppEvents.appIndex.upsertEntry,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.upsertEntry')
          return appProvider.upsertManagedEntry(payload ?? { path: '' })
        }
      ),
      transport.on<AppIndexRemoveEntryRequest, AppIndexEntryMutationResult>(
        AppEvents.appIndex.removeEntry,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.removeEntry')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, status: 'invalid', reason: 'path-empty' }
          }
          return appProvider.removeManagedEntry(inputPath)
        }
      ),
      transport.on<AppIndexSetEntryEnabledRequest, AppIndexEntryMutationResult>(
        AppEvents.appIndex.setEntryEnabled,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.setEntryEnabled')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return { success: false, status: 'invalid', reason: 'path-empty' }
          }
          const enabled = getOptionalBooleanProp(payload, 'enabled')
          if (enabled === undefined) {
            return { success: false, status: 'invalid', reason: 'enabled-invalid' }
          }
          return appProvider.setManagedEntryEnabled(inputPath, enabled)
        }
      ),
      transport.on<AppIndexDiagnoseRequest, AppIndexDiagnoseResult>(
        AppEvents.appIndex.diagnose,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.diagnose')
          return appProvider.diagnoseAppSearch(payload ?? { target: '' })
        }
      ),
      transport.on<AppIndexReindexRequest, AppIndexReindexResult>(
        AppEvents.appIndex.reindex,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.reindex')
          return appProvider.reindexAppSearchTarget(payload ?? { target: '' })
        }
      ),
      transport.on<AppIndexLaunchRequest, AppIndexLaunchResult>(
        AppEvents.appIndex.launch,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.launch')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return Promise.resolve({ success: false, reason: 'invalid-path' as const })
          }
          // An unknown entry point degrades to the surface that owns this channel rather than
          // being stored verbatim: `ent` is an enum the reports group by.
          const entryPoint =
            toUsageEntryPoint(getOptionalStringProp(payload, 'entryPoint')) ?? 'settings-app-detail'
          return appProvider.entryActions.launch(
            inputPath,
            entryPoint,
            getOptionalStringProp(payload, 'eventId')
          )
        }
      ),
      transport.on<AppIndexUsageRequest, AppIndexUsageResult>(
        AppEvents.appIndex.usage,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.usage')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return Promise.resolve({ success: false, reason: 'invalid-path' as const })
          }
          return appProvider.entryActions.queryUsage(inputPath)
        }
      ),
      transport.on<AppIndexGetAliasesRequest, AppIndexGetAliasesResult>(
        AppEvents.appIndex.getAliases,
        async (payload, context) => {
          this.assertHostOnly(context, 'appIndex.getAliases')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) return { success: false, reason: 'invalid-path' as const }
          const entries = await appProvider.listManagedEntries()
          const entry = entries.find((candidate) => candidate.path === inputPath)
          if (!entry) return { success: false, reason: 'not-found' as const }
          return {
            success: true,
            aliases: appProvider.entryActions.getAliases(entry)
          }
        }
      ),
      transport.on<AppIndexSetAliasesRequest, AppIndexEntryMutationResult>(
        AppEvents.appIndex.setAliases,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.setAliases')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return Promise.resolve({
              success: false,
              status: 'invalid' as const,
              reason: 'path-empty'
            })
          }
          const aliases = Array.isArray(payload?.aliases)
            ? payload.aliases.filter((value): value is string => typeof value === 'string')
            : []
          return appProvider.entryActions.setEntryAliases(inputPath, aliases)
        }
      ),
      transport.on<AppIndexGetShortcutRequest, AppIndexGetShortcutResult>(
        AppEvents.appIndex.getShortcut,
        async (payload, context) => {
          this.assertHostOnly(context, 'appIndex.getShortcut')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) return { success: false }
          return {
            success: true,
            accelerator: await appProvider.entryActions.getShortcut(inputPath)
          }
        }
      ),
      transport.on<AppIndexSetShortcutRequest, AppIndexEntryMutationResult>(
        AppEvents.appIndex.setShortcut,
        (payload, context) => {
          this.assertHostOnly(context, 'appIndex.setShortcut')
          const inputPath = getOptionalStringProp(payload, 'path')
          if (!inputPath) {
            return Promise.resolve({
              success: false,
              status: 'invalid' as const,
              reason: 'path-empty'
            })
          }
          return appProvider.entryActions.setShortcut(
            inputPath,
            getOptionalStringProp(payload, 'accelerator') ?? '',
            getOptionalBooleanProp(payload, 'force') === true
          )
        }
      )
    )
  }

  private registerPresetTransportHandlers(
    transport: NonNullable<CommonChannelModule['transport']>,
    registerSafeHandler: ReturnType<CommonChannelModule['createSafeOperationHandler']>
  ): void {
    this.transportDisposers.push(
      transport.on(dialogSaveFileEvent, async (payload) => {
        const win = BrowserWindow.getFocusedWindow()
        if (!win) return { filePath: undefined }

        const result = await dialog.showSaveDialog(win, {
          title: payload?.title ?? t('nativeDialogs.files.saveFile'),
          defaultPath: payload?.defaultPath,
          filters: payload?.filters
        })

        const filePath = result.canceled ? undefined : result.filePath
        if (filePath) {
          await recordDialogPath(filePath, 'write')
        }
        return { filePath }
      }),
      registerSafeHandler(fsWriteFileEvent, async (payload: { path?: string; data?: string }) => {
        if (!payload?.path || typeof payload.data !== 'string') {
          throw new Error('Path and data are required')
        }
        const targetPath = await ensureApprovedDialogPath(payload.path, 'write')
        await fs.writeFile(targetPath, payload.data, 'utf-8')
      }),
      transport.on(fsReadFileEvent, async (payload) => {
        if (!payload?.path) {
          return { error: 'Path is required' }
        }

        try {
          const targetPath = await ensureApprovedDialogPath(payload.path, 'read')
          const data = await fs.readFile(targetPath, 'utf-8')
          return { data }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { error: message }
        }
      })
    )
  }

  private async readSystemFile(payload: ReadFileRequest): Promise<string> {
    const source = payload?.source?.trim()
    const resolvedPath = source ? resolveLocalFilePath(source) : null
    const resolvedSource = source || resolvedPath || ''
    const allowMissing = payload?.allowMissing === true
    const timeoutMs =
      typeof payload?.timeoutMs === 'number' && Number.isFinite(payload.timeoutMs)
        ? Math.max(0, Math.trunc(payload.timeoutMs))
        : 0
    const isAbortError = (error: unknown): boolean =>
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error as { name?: string }).name === 'AbortError'
    const isNetworkTimeoutError = (error: unknown): boolean =>
      (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'NETWORK_TIMEOUT') ||
      (error instanceof Error && /NETWORK_TIMEOUT/i.test(error.message))
    const withTimeoutError = (timeout: number): Error => {
      const error = new Error(`Read file timeout after ${timeout}ms`) as Error & { code?: string }
      error.code = 'ETIMEDOUT'
      return error
    }
    const isFileMissingError = (error: unknown): boolean =>
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'ENOENT'

    if (!resolvedPath) {
      throw new Error('Unsupported file source')
    }

    // Raw bytes for a renderer that decodes them itself (the preview pane's encoding picker). The
    // reply crosses IPC as JSON, so the bytes travel base64-encoded, and only the head is read: a
    // preview never needs the rest of a large file. Not cached: the text cache holds decoded UTF-8,
    // which is exactly what this caller cannot use.
    if (payload?.encoding === 'base64') {
      const maxBytes =
        typeof payload.maxBytes === 'number' && Number.isFinite(payload.maxBytes)
          ? Math.max(0, Math.trunc(payload.maxBytes))
          : READ_FILE_BASE64_MAX_BYTES
      try {
        const bytes = await getNetworkService().readLocalFileHead(
          resolvedSource,
          Math.min(maxBytes, READ_FILE_BASE64_MAX_BYTES)
        )
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
      } catch (error) {
        if (allowMissing && isFileMissingError(error)) return ''
        throw error
      }
    }

    // Preview grants are short-lived bearer capabilities. Never let the
    // path-keyed cache or inflight map outlive or bypass their expiry.
    const cacheAllowed = !hasTfilePreviewGrant(resolvedSource)
    if (cacheAllowed) {
      const cached = getCachedReadFile(resolvedPath)
      if (cached) {
        return cached.content
      }

      const inflight = readFileInflight.get(resolvedPath)
      if (inflight) {
        try {
          return await inflight
        } catch (error) {
          if (allowMissing && isFileMissingError(error)) {
            return ''
          }
          throw error
        }
      }
    }

    const fileName = path.basename(resolvedPath)
    const ext = path.extname(resolvedPath).toLowerCase()
    const dispose = enterPerfContext('system.readFile', {
      fileName,
      ext,
      cacheHit: false
    })

    const task = getNetworkService()
      .readText(resolvedSource, {
        allowMissing,
        timeoutMs: timeoutMs > 0 ? timeoutMs : undefined
      })
      .then((content) => {
        if (cacheAllowed) setCachedReadFile(resolvedPath, content)
        return content
      })
      .catch((error) => {
        if (timeoutMs > 0 && (isAbortError(error) || isNetworkTimeoutError(error))) {
          throw withTimeoutError(timeoutMs)
        }
        if (allowMissing && isFileMissingError(error)) {
          return ''
        }
        throw error
      })
      .finally(() => {
        if (cacheAllowed) readFileInflight.delete(resolvedPath)
        dispose()
      })

    if (cacheAllowed) readFileInflight.set(resolvedPath, task)
    return await task
  }

  onDestroy(): MaybePromise<void> {
    log.info('CommonChannelModule destroyed')

    if (this.batteryPollTimer) {
      clearInterval(this.batteryPollTimer)
      this.batteryPollTimer = undefined
    }

    for (const dispose of this.batteryDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.transportDisposers = []
    this.transport = null
    this.channel = null
  }
}

function safeIsOnBatteryPower(): boolean {
  return deviceIdleService.isOnBatteryPower()
}

/**
 * One LaunchServices answer as the bounded projection the renderer renders.
 *
 * The app index owns the icon and the display name users already see elsewhere in the launcher;
 * the bundle's own metadata is the fallback for an application the index has not scanned, so a
 * handler installed outside the watched roots still gets a name rather than a blank row.
 *
 * Always a fresh object, never the resolver's own: two entries of one payload that share a
 * reference are collapsed by the structured clone the IPC boundary performs, and the second
 * arrives in the renderer stripped of its fields.
 */
async function projectApplicationTarget(
  target: DefaultApplicationTarget
): Promise<ResolvedApplication> {
  const identifier = target.bundleId || target.path
  const projection = await appProvider.resolveApplication(identifier)
  if (projection) {
    return {
      identifier: projection.identifier,
      displayName: projection.displayName,
      icon: projection.icon
    }
  }

  return {
    identifier,
    displayName: target.displayName || path.basename(target.path, '.app'),
    icon: null
  }
}

/**
 * Dispatch through the OS-resolved bundle, never a renderer-supplied executable or app-name match.
 * A requested location is a contract: unsupported apps must not quietly become plain opens.
 */
async function openPathWithApplication(
  filePath: string,
  application: DefaultApplicationTarget,
  options: { lineNumber?: number; pageNumber?: number }
): Promise<FileIndexOpenWithResult> {
  const bundleId = application.bundleId
  if (options.pageNumber !== undefined) {
    if (
      bundleId !== 'net.sourceforge.skim-app.skim' ||
      path.extname(filePath).toLowerCase() !== '.pdf'
    ) {
      // Preview's Spotlight search event lists matches but does not navigate to a page (DigUp).
      return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED' }
    }
    // Skim's documented URL protocol uses one-based physical pages and percent-encoded file paths.
    // https://sourceforge.net/p/skim-app/wiki/Interaction_with_Skim/#deep-links-using-skim-urls
    const targetUrl = `${pathToFileURL(filePath).href.replace(/^file:/, 'skim:')}#page=${options.pageNumber}`
    await execFileAsync('/usr/bin/open', ['-a', application.path, targetUrl], {
      timeout: OPEN_WITH_TIMEOUT_MS
    })
    return { success: true }
  }

  if (options.lineNumber !== undefined) {
    let relativeCli: string
    let args: string[]
    const location = `${filePath}:${options.lineNumber}`
    switch (bundleId) {
      case 'com.microsoft.VSCode':
        relativeCli = 'Contents/Resources/app/bin/code'
        args = ['--goto', location]
        break
      case 'com.microsoft.VSCodeInsiders':
        relativeCli = 'Contents/Resources/app/bin/code-insiders'
        args = ['--goto', location]
        break
      case 'com.vscodium':
      case 'com.vscodium.VSCodium':
        relativeCli = 'Contents/Resources/app/bin/codium'
        args = ['--goto', location]
        break
      case 'com.todesktop.230313mzl4w4u92':
        relativeCli = 'Contents/Resources/app/bin/cursor'
        args = ['--goto', location]
        break
      case 'com.exafunction.windsurf':
        relativeCli = 'Contents/Resources/app/bin/windsurf'
        args = ['--goto', location]
        break
      case 'dev.zed.Zed':
      case 'dev.zed.Zed-Preview':
      case 'dev.zed.Zed-Nightly':
        relativeCli = 'Contents/MacOS/cli'
        args = ['--zed', application.path, location]
        break
      case 'com.sublimetext.3':
      case 'com.sublimetext.4':
        relativeCli = 'Contents/SharedSupport/bin/subl'
        args = [location]
        break
      default:
        return { success: false, errorCode: 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED' }
    }
    await execFileAsync(path.join(application.path, relativeCli), args, {
      timeout: OPEN_WITH_TIMEOUT_MS
    })
    return { success: true }
  }

  await execFileAsync('/usr/bin/open', ['-a', application.path, filePath], {
    timeout: OPEN_WITH_TIMEOUT_MS
  })
  return { success: true }
}

async function safeGetBatteryPercent(): Promise<number | null> {
  return deviceIdleService.getBatteryPercent()
}

const commonChannelModule = new CommonChannelModule()

export { commonChannelModule }
