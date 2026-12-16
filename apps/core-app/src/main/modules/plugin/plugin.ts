import type { ITuffIcon, TuffQuery } from '@talex-touch/utils'
import type { TuffItem } from '@talex-touch/utils/core-box'
import type { ITouchEvent } from '@talex-touch/utils/eventbus'
import type { LocalizedTextValue } from '@talex-touch/utils/i18n'
import type {
  IFeatureLifeCycle,
  IFeatureTriggerResult,
  IPlatform,
  IPluginBuildInfo,
  IPluginDev,
  IPluginFeature,
  IPluginWebview,
  ITargetFeatureLifeCycle,
  ITouchPlugin,
  PluginIssue,
  PluginMeta,
  PluginPreferenceField,
  PluginStorageSyncManifest
} from '@talex-touch/utils/plugin'
import type { IPluginChannelBridge } from '@talex-touch/utils/plugin/sdk'
import type {
  PluginChannelClient,
  PluginStandardChannelData
} from '@talex-touch/utils/plugin/sdk/channel-client'
import type {
  FeatureSearchToken,
  IndexedSourceDescriptor,
  SearchProviderDescriptor
} from '@talex-touch/utils/search'
import type { ITuffTransport, SendOptions, TuffEvent } from '@talex-touch/utils/transport'
import type {
  ClipboardActionResult,
  QuickOpsAuditGetRequest,
  QuickOpsAuditGetResponse,
  QuickOpsBatteryStatusGetResponse,
  QuickOpsCapabilityGetResponse,
  QuickOpsCommonDirectoryGetRequest,
  QuickOpsCommonDirectoryGetResponse,
  QuickOpsDeveloperPreviewRequest,
  QuickOpsDeveloperPreviewResponse,
  QuickOpsDeveloperPreviewSaveRequest,
  QuickOpsDeveloperPreviewSaveResponse,
  QuickOpsDiagnosticsGetResponse,
  QuickOpsDirectoryUsageGetRequest,
  QuickOpsDirectoryUsageGetResponse,
  QuickOpsDiskSpaceGetResponse,
  QuickOpsDnsQueryGetRequest,
  QuickOpsDnsQueryGetResponse,
  QuickOpsFileBase64GetRequest,
  QuickOpsFileBase64GetResponse,
  QuickOpsFileHashGetRequest,
  QuickOpsFileHashGetResponse,
  QuickOpsFormatTextGetRequest,
  QuickOpsFormatTextGetResponse,
  QuickOpsNetworkStatusGetResponse,
  QuickOpsPathFormatGetRequest,
  QuickOpsPathFormatGetResponse,
  QuickOpsPortStatusGetRequest,
  QuickOpsPortStatusGetResponse,
  QuickOpsQueryLocalIpGetResponse,
  QuickOpsRecentDownloadGetResponse,
  QuickOpsSessionsGetResponse,
  QuickOpsSystemInfoGetResponse,
  QuickOpsSystemProxyGetResponse,
  SecureStoreHealthResponse
} from '@talex-touch/utils/transport/events/types'
import type {
  ITuffTransportMain,
  MainInvokeContext,
  PluginActivationIdentity
} from '@talex-touch/utils/transport/main'
import type { TouchWindow } from '../../core/touch-window'
import type { PluginBrowserDataCapabilities } from './host/plugin-browser-data-capabilities'
import type { PluginBrowserOpenCapabilities } from './host/plugin-browser-open-capabilities'
import type {
  PluginBusinessDto,
  PluginBusinessFeatureHost,
  PluginBusinessItemDto,
  PluginBusinessItemReplacement,
  PluginBusinessItemScope,
  PluginBusinessRuntimeInfoDto
} from './host/plugin-business-capabilities'
import type { PluginBatchRenameFilesystemCapability } from './host/plugin-filesystem-capabilities'
import type { PluginIntelligenceCapabilities } from './host/plugin-intelligence-capabilities'
import type { PluginIntelligenceContextCapabilities } from './host/plugin-intelligence-context-capabilities'
import type { PluginSnipasteProcessCapability } from './host/plugin-process-capabilities'
import type {
  PluginRuntimeService,
  PluginRuntimeSnapshot,
  PluginRuntimeSnapshotValue
} from './host/plugin-runtime-service'
import type { PluginSystemActionCapabilities } from './host/plugin-system-capabilities'
import type { PluginWindowManagerCapabilities } from './host/plugin-window-manager-capabilities'
import type { PluginWindowPresetCapabilities } from './host/plugin-window-preset-capabilities'
import type { PluginWorkspaceScriptCapabilities } from './host/plugin-workspace-script-capabilities'
import type {
  PluginClassicUtilityCapabilityBundle,
  TouchPluginRuntimeCapabilities
} from './plugin-runtime-capabilities'
import type { PluginInjections } from './runtime/plugin-injections'
import type { PluginPreludeManifestContract } from './runtime/plugin-prelude-resolver'
import { resolvePluginRuntimeTier } from './host/plugin-runtime-tier'
import { installPluginStorageSyncMethods } from './plugin-storage-sync'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { clampBatteryPercent } from '@talex-touch/utils'
import { TuffItemBuilder, type RecommendProvider } from '@talex-touch/utils/core-box'
import { createIntelligenceClient } from '@talex-touch/utils/intelligence/client'
import { normalizePermissionId } from '@talex-touch/utils/permission'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { PluginLogger, PluginLoggerManager } from '@talex-touch/utils/plugin/node'
import {
  createBoxSDK,
  createClipboardManager,
  createDivisionBoxSDK,
  createFeatureSDK,
  createFlowSDK,
  createPluginIntelligenceFacade,
  createPluginLocalizationSDK,
  createPluginScreenshotSDK,
  createPluginSystemSDK,
  createPluginTuffTransport,
  createPluginVoiceFacade,
  createQuickActionsSDK,
  recommendWeights,
  type RecommendSDK
} from '@talex-touch/utils/plugin/sdk'
import { isSearchProviderEnabledByConfig } from '@talex-touch/utils/search'

import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import {
  AppEvents,
  ClipboardEvents,
  PluginEvents,
  QuickOpsEvents
} from '@talex-touch/utils/transport/events'
import { createVoiceSdk } from '@talex-touch/utils/transport/sdk/domains/voice'
import { app } from 'electron'
import fse from 'fs-extra'
import {
  PluginLogAppendEvent,
  PluginStorageUpdatedEvent,
  TalexEvents,
  touchEventBus
} from '../../core/eventbus/touch-event'
import { TuffIconImpl } from '../../core/tuff-icon'
import { deviceIdleService } from '../../service/device-idle-service'
import { getLocale, t as translate } from '../../utils/i18n-helper'
import { createLogger } from '../../utils/logger'
import { serializePluginManifestMetaForIpc } from './plugin-preferences'
import { getStyles } from '../../utils/plugin-injection'
import { getCoreBoxWindow } from '../box-tool/core-box'
import { CoreBoxManager } from '../box-tool/core-box/manager'
import { viewCacheManager } from '../box-tool/core-box/view-cache'
import { getBoxItemManager } from '../box-tool/item-sdk'
import { getSearchProviderUserConfigs } from '../box-tool/search-engine/search-provider-config'
import { getPluginRecommendationApi } from '../box-tool/search-engine/recommendation/plugin-recommendation-api'
import { getNetworkService } from '../network'
import { notificationModule } from '../notification'
import { getPermissionModule } from '../permission'
import {
  listPluginBusinessFiles,
  readPluginBusinessFile,
  removePluginBusinessFile,
  writePluginBusinessFile
} from './host/plugin-business-file-storage'
import { createPluginBatchRenameFilesystemCapability } from './host/plugin-filesystem-capabilities'
import { isPromiseLike, PluginFeature, snapshotLifecycleFeature } from './plugin-feature'
import { validatePluginFeatureAdmission } from './plugin-feature-admission'
import { createPluginHttpClient } from './plugin-http-client'
import { createPluginClassicUtilityCapabilityBundle } from './plugin-runtime-capabilities'
import {
  createRemovedChannelError,
  createSafePluginClipboardApi,
  createSafePluginDialogApi,
  createSafePluginOpenUrl,
  withPluginSdkapiPayload
} from './plugin-safe-api'
import { announcePluginStatus } from './plugin-status-notice'
import * as privileges from '../../../shared/privileged-plugins'
import {
  bundlePluginPreludeFromContent,
  bundlePluginPreludeFromFile
} from './runtime/plugin-prelude-compiler'
import { resolvePluginPrelude } from './runtime/plugin-prelude-resolver'
import { PluginViewLoader } from './view/plugin-view-loader'
import { widgetManager } from './widget/widget-manager'
import {
  PLUGIN_CONFIG_MAX_FILES,
  PLUGIN_CONFIG_MAX_SIZE,
  PluginStorageFileService,
  type PluginStorageRoot,
  type StorageTreeNode
} from './services/plugin-storage-file-service'

export type PluginRuntimeState = 'dormant' | 'warming' | 'running' | 'hibernated'

export const PLUGIN_IDLE_HIBERNATION_MS = 5 * 60 * 1000

export interface PluginEnableOptions {
  /**
   * When true, transitions the plugin to `PluginStatus.ENABLED` in `'dormant'` runtime state
   * without forking a utilityProcess (unless the manifest declares `activationEvents: ['onStartup']`).
   */
  lazy?: boolean
  /**
   * Previously persisted dynamic features hydrated while the plugin stays dormant at boot.
   */
  cachedDynamicFeatures?: readonly IPluginFeature[]
}

export interface TouchPluginLifecycleHooks {
  onRuntimeStateChanged?: (
    plugin: TouchPlugin,
    next: PluginRuntimeState,
    prev: PluginRuntimeState
  ) => void
  onDynamicFeaturesChanged?: (plugin: TouchPlugin, dynamicFeatures: IPluginFeature[]) => void
}

interface FeatureEventUtil {
  onFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => void
  offFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => void
}

type BoxItemWriteScope = 'root-results' | 'active-feature'

const pluginSystemLog = createLogger('PluginSystem').child('Plugin')

export { PLUGIN_CONFIG_MAX_FILES, PLUGIN_CONFIG_MAX_SIZE }
const TRANSIENT_ISSUE_CODES = new Set([
  'RUNTIME_ERROR',
  'AUTO_DISABLED_EXCESSIVE_ERRORS',
  'LIFECYCLE_SCRIPT_FAILED'
])
const CHANNEL_SOURCE_TRANSPORT = 'transport' as PluginStandardChannelData['header']['type']
const CHANNEL_SUCCESS_CODE = 200 as PluginStandardChannelData['code']

function getRuntimeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/**
 * Whether a lifecycle return is a structured *refusal* rather than the legacy activation verdict.
 *
 * The legacy contract is `boolean | void`, where `false` means "do not activate" and a resolved
 * `undefined` is a normal run. Some plugins (and future lifecycle versions) return an object
 * instead, and there `accepted: false` / `success: false` / a blocked-error-failed-cancelled
 * status is an explicit failure that must not be counted.
 */
const TRIGGER_REFUSAL_STATUSES: Record<string, true> = {
  blocked: true,
  error: true,
  failed: true,
  cancelled: true,
  canceled: true
}

function isStructuredTriggerFailure(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const record = result as { accepted?: unknown; success?: unknown; status?: unknown }
  if (record.accepted === false) return true
  if (record.success === false) return true
  return typeof record.status === 'string' && TRIGGER_REFUSAL_STATUSES[record.status] === true
}

export interface TouchPluginRuntimeContext {
  rootPath: string
  mainWindowId?: number
}

export type PluginLoadState = 'loading' | 'ready' | 'load_failed'

export interface PluginLoadError {
  code: string
  message: string
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Plugin implementation
 */

export class TouchPlugin implements ITouchPlugin {
  private static _transport: ITuffTransportMain | null = null
  private static _capabilities: TouchPluginRuntimeCapabilities | null = null

  static setTransport(transport: ITuffTransportMain | null): void {
    TouchPlugin._transport = transport
  }

  /**
   * Install, or clear, everything plugin-module owns on this class for one module generation.
   *
   * One slot rather than ten, so init and destroy cannot fall out of step: every field is
   * required, so adding an eleventh capability fails to compile at the install site until it is
   * supplied, and teardown is `setCapabilities(null)` regardless of how many there are (#530).
   */
  static setCapabilities(capabilities: TouchPluginRuntimeCapabilities | null): void {
    TouchPlugin._capabilities = capabilities
  }

  /** Read one installed capability, or null when no module generation is active. */
  private static capability<K extends keyof TouchPluginRuntimeCapabilities>(
    key: K
  ): TouchPluginRuntimeCapabilities[K] | null {
    return TouchPlugin._capabilities?.[key] ?? null
  }

  private get transport(): ITuffTransportMain | null {
    return TouchPlugin._transport
  }

  private resolveTransport(): ITuffTransportMain {
    if (this.transport) {
      return this.transport
    }
    throw new Error(`[Plugin ${this.name}] Transport runtime is not initialized`)
  }

  getActivationIdentity(): PluginActivationIdentity {
    return {
      name: this.name,
      pluginInstanceId: this._runtimeInstanceId,
      activationGeneration: this._activationGeneration,
      key: this._uniqueChannelKey
    }
  }

  private getTransportInvokeContext(pluginName = this.name): MainInvokeContext {
    const plugin: NonNullable<MainInvokeContext['plugin']> = {
      name: pluginName,
      uniqueKey: this._uniqueChannelKey
    }
    if (typeof this.sdkapi === 'number') {
      plugin.sdkapi = this.sdkapi
    }
    return { plugin }
  }

  private notifyWidgetLoadFailure(feature: IPluginFeature): void {
    const title = translate('plugin.notifications.widgetLoadFailedTitle')
    const message = translate('plugin.notifications.widgetLoadFailedMessage')

    notificationModule.showInternalSystemNotification({
      id: `plugin-widget-load-failed:${this.name}:${feature.id}`,
      title,
      message,
      level: 'error',
      dedupeKey: `plugin-widget-load-failed:${this.name}:${feature.id}`,
      meta: {
        pluginName: this.name,
        featureId: feature.id,
        kind: 'plugin.widgetLoadFailed'
      },
      system: { silent: false }
    })
  }

  private runtimeContext: TouchPluginRuntimeContext | null = null
  private preludeContract: PluginPreludeManifestContract = Object.freeze({})
  private batchRenameFilesystemCapability: PluginBatchRenameFilesystemCapability | null = null
  private browserOpenCapability: PluginBrowserOpenCapabilities | null = null
  private browserDataCapability: PluginBrowserDataCapabilities | null = null
  private snipasteProcessCapability: PluginSnipasteProcessCapability | null = null
  private windowManagerCapability: PluginWindowManagerCapabilities | null = null
  private windowPresetCapability: PluginWindowPresetCapabilities | null = null
  private workspaceScriptCapability: PluginWorkspaceScriptCapabilities | null = null
  private classicUtilityCapabilityBundle: PluginClassicUtilityCapabilityBundle | null = null
  private storageFiles: PluginStorageFileService | null = null

  private resolveStorageFiles(): PluginStorageFileService {
    if (!this.storageFiles) {
      this.storageFiles = new PluginStorageFileService({
        getPluginName: () => this.name,
        getConfigPath: () => this.getConfigPath(),
        getStorageRoots: () => this.getStorageRoots(),
        resolveTransport: () => this.resolveTransport(),
        log: pluginSystemLog
      })
    }
    return this.storageFiles
  }

  dev: IPluginDev
  name: string
  pluginId: string
  displayName?: string
  localizedName?: LocalizedTextValue
  localizedDescription?: LocalizedTextValue
  readme: string
  hasReadme: boolean = false
  private _readmeLoaded: boolean = false
  activationEvents?: string[]
  precomputedEntitySearchTokens?: FeatureSearchToken[]
  version: string
  desc: string
  icon: ITuffIcon
  logger: PluginLogger
  platforms: IPlatform
  category?: string
  storageSync?: PluginStorageSyncManifest
  storageSyncMode: 'legacy' | 'allowlist' | 'invalid' = 'legacy'
  meta?: PluginMeta
  build?: IPluginBuildInfo
  searchProviders?: SearchProviderDescriptor[]
  indexedSources?: IndexedSourceDescriptor[]
  features: PluginFeature[]
  issues: PluginIssue[]
  _uniqueChannelKey: string
  readonly _runtimeInstanceId: string
  _activationGeneration: number
  private readonly businessFeatureBindings = new Map<
    string,
    {
      readonly activation: PluginActivationIdentity
      readonly host: PluginBusinessFeatureHost
      readonly closeResources: () => Promise<void>
      readonly getOwnedItemForTransfer: (id: string) => TuffItem | undefined
      readonly releaseTransferredItem: (id: string, item: TuffItem) => void
    }
  >()

  /**
   * SDK API version declared by the plugin.
   * Used for hard-cut runtime gating and permission enforcement.
   */
  sdkapi?: number

  /**
   * Declared permissions from manifest.
   * Used for permission checking and UI display.
   */
  declaredPermissions?: {
    required: string[]
    optional: string[]
    reasons: Record<string, string>
    localizedReasons?: Record<string, LocalizedTextValue>
  }

  loadState: PluginLoadState = 'ready'
  loadError?: PluginLoadError

  pluginPath: string

  public pluginLifecycle: IFeatureLifeCycle | null = null
  _featureEvent: Map<string, ITargetFeatureLifeCycle[]> = new Map<
    string,
    ITargetFeatureLifeCycle[]
  >()

  private featureControllers: Map<string, AbortController> = new Map()

  _status: PluginStatus = PluginStatus.DISABLED
  private _runtimeState: PluginRuntimeState = 'dormant'
  private _warmingPromise: Promise<boolean> | null = null
  private _manifestFeatureIds: Set<string> | null = null
  private _cachedDynamicFeatureIds: Set<string> = new Set()
  private _lifecycleHooks: TouchPluginLifecycleHooks = {}
  webViewInit: boolean = false

  _windows: IPluginWebview<TouchWindow> = new Map()

  _searchItems: TuffItem[] = []
  _lastSearchQuery: string = ''
  _searchTimestamp: number = 0

  /** DivisionBox configuration from manifest */
  divisionBoxConfig?: import('@talex-touch/utils').ManifestDivisionBoxConfig
  preferences?: PluginPreferenceField[]
  helpFile?: string

  /** Performance metrics */
  _performanceMetrics = {
    loadStartTime: 0,
    loadEndTime: 0,
    lastActiveTime: 0
  }

  _runtimeStats = {
    startedAt: 0,
    requestCount: 0,
    lastActiveAt: 0,
    errorCount: 0,
    errorTimestamps: [] as number[]
  }

  /**
   * Serialize plugin to JSON object
   * @returns Plain object representation of the plugin
   */
  toJSONObject(): object {
    return {
      name: this.name,
      pluginInstanceId: this._runtimeInstanceId,
      activationGeneration: this._activationGeneration,
      displayName: this.displayName,
      localizedName: this.localizedName,
      localizedDescription: this.localizedDescription,
      version: this.version,
      desc: this.desc,
      category: this.category,
      meta: this.meta,
      build: this.build,
      runtimeState: this._runtimeState,
      hasReadme: this.hasReadme || Boolean(this.readme?.trim()),
      searchProviders: this.searchProviders
        ? this.searchProviders.map((provider) => ({
            ...provider,
            policy: {
              ...provider.policy,
              permissionScopes: [...provider.policy.permissionScopes]
            }
          }))
        : undefined,
      indexedSources: this.indexedSources
        ? this.indexedSources.map((source) => ({
            ...source,
            platforms: [...source.platforms],
            capabilities: { ...source.capabilities },
            admission: source.admission
              ? {
                  ...source.admission,
                  permissionScopes: [...source.admission.permissionScopes]
                }
              : undefined
          }))
        : undefined,
      icon: {
        type: this.icon.type,
        value: this.icon.value,
        status: this.icon.status
      },
      dev: this.dev,
      status: this.status,
      platforms: this.platforms,
      sdkapi: this.sdkapi,
      loadState: this.loadState,
      loadError: this.loadError,
      ...serializePluginManifestMetaForIpc(this),
      features: this.features
        .filter((feature) => !feature.experimental || this.dev?.enable)
        .map((feature) => {
          // 防御性检查：确保 feature 有 toJSONObject 方法
          if (typeof feature.toJSONObject === 'function') {
            return feature.toJSONObject()
          }
          // 如果不是 PluginFeature 实例，尝试手动构造对象
          pluginSystemLog.warn(
            `[Plugin ${this.name}] Feature ${feature.id} does not have toJSONObject method, using fallback`
          )
          return {
            id: feature.id,
            name: feature.name,
            desc: feature.desc,
            icon: feature.icon,
            push: feature.push,
            platform: feature.platform,
            commands: feature.commands,
            interaction: feature.interaction,
            priority: feature.priority || 0,
            experimental: feature.experimental,
            acceptedInputTypes: feature.acceptedInputTypes,
            omniTransfer: feature.omniTransfer
          }
        }),
      issues: this.issues
    }
  }

  get status(): PluginStatus {
    return this._status
  }

  set status(v: PluginStatus) {
    const previous = this._status
    this._status = v
    announcePluginStatus(this.transport, this.name, v, previous)
  }

  get runtimeState(): PluginRuntimeState {
    return this._runtimeState
  }

  private setRuntimeState(next: PluginRuntimeState): void {
    const prev = this._runtimeState
    if (prev === next) return
    this._runtimeState = next
    try {
      this._lifecycleHooks.onRuntimeStateChanged?.(this, next, prev)
    } catch {
      // Lifecycle observers must not block state transitions
    }
  }

  setLifecycleHooks(hooks: TouchPluginLifecycleHooks): void {
    this._lifecycleHooks = { ...this._lifecycleHooks, ...hooks }
  }

  hasStartupActivation(): boolean {
    return Array.isArray(this.activationEvents) && this.activationEvents.includes('onStartup')
  }

  /**
   * Lazily reads README.md from disk on first access and caches the result.
   */
  async loadReadme(): Promise<string> {
    if (this._readmeLoaded) {
      return this.readme
    }
    const readmePath = path.resolve(this.pluginPath, 'README.md')
    try {
      const content = await fse.readFile(readmePath, 'utf-8')
      this.readme = content
      this._readmeLoaded = true
      this.hasReadme = content.trim().length > 0
      return content
    } catch {
      this.readme = ''
      this._readmeLoaded = true
      this.hasReadme = false
      return ''
    }
  }

  invalidateReadmeCache(nextReadme?: string): void {
    if (typeof nextReadme === 'string') {
      this.readme = nextReadme
      this._readmeLoaded = true
      this.hasReadme = nextReadme.trim().length > 0
      return
    }
    this.readme = ''
    this._readmeLoaded = false
    this.hasReadme = fse.existsSync(path.resolve(this.pluginPath, 'README.md'))
  }

  /**
   * Captures the baseline manifest feature IDs once so runtime-registered dynamic features
   * can be distinguished and cached cleanly across dormant restarts.
   */
  snapshotManifestFeatureBaseline(): void {
    if (this._manifestFeatureIds === null) {
      this._manifestFeatureIds = new Set(this.features.map((feature) => feature.id))
    }
  }

  getDynamicFeaturesSnapshot(): IPluginFeature[] {
    if (this._manifestFeatureIds === null) {
      return []
    }
    return this.features
      .filter((feature) => !this._manifestFeatureIds!.has(feature.id))
      .map((feature) =>
        typeof feature.toJSONObject === 'function'
          ? (feature.toJSONObject() as IPluginFeature)
          : ({ ...feature } as IPluginFeature)
      )
  }

  private hydrateCachedDynamicFeatures(cachedFeatures: readonly IPluginFeature[]): void {
    this.snapshotManifestFeatureBaseline()
    for (const rawFeature of cachedFeatures) {
      if (!rawFeature || typeof rawFeature.id !== 'string' || !rawFeature.id) continue
      if (this._manifestFeatureIds?.has(rawFeature.id)) continue
      if (this.addFeature(rawFeature)) {
        this._cachedDynamicFeatureIds.add(rawFeature.id)
      }
    }
  }

  private removeCachedDynamicFeatures(): PluginFeature[] {
    if (this._cachedDynamicFeatureIds.size === 0) return []
    const removed: PluginFeature[] = []
    this.features = this.features.filter((feature) => {
      if (this._cachedDynamicFeatureIds.has(feature.id)) {
        removed.push(feature)
        return false
      }
      return true
    })
    return removed
  }

  private notifyDynamicFeaturesIfChanged(): void {
    if (this._runtimeState !== 'running' || this._manifestFeatureIds === null) {
      return
    }
    try {
      this._lifecycleHooks.onDynamicFeaturesChanged?.(this, this.getDynamicFeaturesSnapshot())
    } catch {
      // Dynamic feature cache updates are best-effort
    }
  }

  setLoadState(nextState: PluginLoadState, loadError?: PluginLoadError): void {
    this.loadState = nextState
    this.loadError = loadError
  }

  addFeature(feature: IPluginFeature): boolean {
    if (this.features.some((item) => item.id === feature.id || item.name === feature.name)) {
      return false
    }

    const admission = validatePluginFeatureAdmission(feature)
    if (!admission.admitted) {
      if (admission.reason === 'invalid-id') {
        pluginSystemLog.error(
          `[Plugin ${this.name}] Feature add error, id ${feature.id} not valid.`
        )
      }
      if (admission.reason === 'disallowed-words') {
        pluginSystemLog.error(
          `[Plugin ${this.name}] Feature add error, name or desc contains disallowed words.`
        )
      }
      return false
    }

    const shouldInitializeIcon = !(feature instanceof PluginFeature)
    // 如果已经是 PluginFeature 实例，直接使用；否则创建新实例
    const pluginFeature =
      feature instanceof PluginFeature
        ? feature
        : new PluginFeature(this.pluginPath, feature, this.dev)

    if (shouldInitializeIcon && pluginFeature.icon instanceof TuffIconImpl) {
      void pluginFeature.icon.init().catch((error) => {
        pluginSystemLog.warn(
          `[Plugin ${this.name}] Failed to initialize dynamic feature icon: ${feature.id}`,
          { error: toError(error) }
        )
      })
    }

    const added = this.features.push(pluginFeature) >= 0
    if (added) {
      this.notifyDynamicFeaturesIfChanged()
    }
    return added
  }

  delFeature(featureId: string): boolean {
    const featureIndex = this.features.findIndex((feature) => feature.id === featureId)
    if (featureIndex < 0) return false

    this.features.splice(featureIndex, 1)
    this._cachedDynamicFeatureIds.delete(featureId)
    this.notifyDynamicFeaturesIfChanged()
    return true
  }

  getFeature(featureId: string): IPluginFeature | null {
    return this.features.find((f) => f.id === featureId) || null
  }

  getFeatures(): IPluginFeature[] {
    return this.features
  }

  async triggerFeature(
    feature: IPluginFeature,
    query: TuffQuery | undefined
  ): Promise<IFeatureTriggerResult> {
    const executeStart = Date.now()
    const logFeatureBreadcrumb = (
      stage: string,
      extra?: { errorCode?: string; durationMs?: number }
    ) => {
      this.logger.debug('[Breadcrumb] feature execute', {
        pluginName: this.name,
        featureId: feature.id,
        stage,
        durationMs: extra?.durationMs,
        errorCode: extra?.errorCode
      })
    }

    this._runtimeStats.requestCount += 1
    this._runtimeStats.lastActiveAt = Date.now()
    this.markActive()
    logFeatureBreadcrumb('start')

    if (
      !this.pluginLifecycle &&
      (this.status === PluginStatus.ENABLED || this.status === PluginStatus.ACTIVE)
    ) {
      if (!(await this.ensureRuntimeActive())) {
        logFeatureBreadcrumb('runtime-wake-failed', { durationMs: Date.now() - executeStart })
        return { accepted: false, shouldActivate: false }
      }
    }

    if (this.featureControllers.has(feature.id)) {
      this.featureControllers.get(feature.id)?.abort()
    }

    const controller = new AbortController()
    this.featureControllers.set(feature.id, controller)

    try {
      if (feature.interaction?.type === 'webcontent') {
        const interactionPath = feature.interaction.path
        if (!interactionPath) {
          this.logger.error(
            `Security Alert: Aborted loading view with invalid path: ${interactionPath}`
          )
          return { accepted: false, shouldActivate: false }
        }

        this.logger.info(`Trigger feature with WebContent interaction: ${feature.id}`)

        if (!this.pluginLifecycle) {
          this.logger.warn(
            `Plugin lifecycle not initialized before triggering feature. This may indicate an issue.`
          )
        }
        try {
          await PluginViewLoader.loadPluginView(this, feature, query)
          logFeatureBreadcrumb('webcontent-ready', { durationMs: Date.now() - executeStart })
        } catch (error) {
          logFeatureBreadcrumb('webcontent-failed', {
            durationMs: Date.now() - executeStart,
            errorCode: getRuntimeErrorCode(error)
          })
          await this.handleRuntimeError('loadPluginView', error)
          return { accepted: false, shouldActivate: false }
        }
        return { accepted: true, shouldActivate: true }
      }

      if (feature.interaction?.type === 'widget') {
        const rendererFeatureId = feature.interaction.rendererFeatureId?.trim()
        const registrationFeature = rendererFeatureId ? this.getFeature(rendererFeatureId) : feature
        const needsRegistration = Boolean(feature.interaction.path || rendererFeatureId)
        if (needsRegistration) {
          logFeatureBreadcrumb('widget-register-start')
          if (
            !registrationFeature ||
            registrationFeature.interaction?.type !== 'widget' ||
            !registrationFeature.interaction.path
          ) {
            logFeatureBreadcrumb('widget-register-failed', {
              durationMs: Date.now() - executeStart
            })
            this.logger.warn(
              `Widget renderer feature unavailable for feature: ${feature.id} (rendererFeatureId=${rendererFeatureId || feature.id})`
            )
            this.notifyWidgetLoadFailure(feature)
            return { accepted: false, shouldActivate: false }
          }

          let registration: Awaited<ReturnType<typeof widgetManager.registerWidget>>
          try {
            registration = await widgetManager.registerWidget(this, registrationFeature)
          } catch (error) {
            logFeatureBreadcrumb('widget-register-error', {
              durationMs: Date.now() - executeStart,
              errorCode: getRuntimeErrorCode(error)
            })
            await this.handleRuntimeError('registerWidget', error)
            this.notifyWidgetLoadFailure(feature)
            return { accepted: false, shouldActivate: false }
          }
          if (!registration) {
            logFeatureBreadcrumb('widget-register-failed', {
              durationMs: Date.now() - executeStart
            })
            this.logger.warn(`Widget interaction failed to load for feature: ${feature.id}`)
            this.notifyWidgetLoadFailure(feature)
            return { accepted: false, shouldActivate: false }
          }
          logFeatureBreadcrumb('widget-register-ready', {
            durationMs: Date.now() - executeStart
          })
          this.logger.info(
            `Widget interaction ready for feature: ${feature.id} (rendererFeature=${registrationFeature.id}, id=${registration.widgetId}, file=${registration.filePath})`
          )
        }
      }

      let result: boolean | void = void 0
      // `no handler` is a real failure: the adapter's features all come from a plugin whose lifecycle
      // declares `onFeatureTriggered`. A widget-invalid-path/widget-registration failure already
      // returned above; only the common handler path reaches here.
      let handlerFailed = false
      const handler = this.pluginLifecycle?.onFeatureTriggered
      if (typeof handler !== 'function') {
        handlerFailed = true
        logFeatureBreadcrumb('lifecycle-missing', { durationMs: Date.now() - executeStart })
      } else {
        try {
          await this.batchRenameFilesystemCapability?.approveLifecycleFileInputs(query)
          const lifecycleQuery =
            (await this.classicUtilityCapabilityBundle?.imageTools?.prepareLifecycleQuery(
              query,
              controller.signal
            )) as TuffQuery | undefined
          result = handler.call(
            this.pluginLifecycle,
            feature.id,
            lifecycleQuery ?? query,
            snapshotLifecycleFeature(feature),
            controller.signal
          )
          if (isPromiseLike(result)) {
            result = (await result) as boolean | void
          }
        } catch (error) {
          handlerFailed = true
          logFeatureBreadcrumb('lifecycle-error', {
            durationMs: Date.now() - executeStart,
            errorCode: getRuntimeErrorCode(error)
          })
          await this.handleRuntimeError('onFeatureTriggered', error)
        }
      }
      try {
        this._featureEvent.get(feature.id)?.forEach((fn) => fn.onLaunch?.(feature))
      } catch (error) {
        logFeatureBreadcrumb('on-launch-error', {
          durationMs: Date.now() - executeStart,
          errorCode: getRuntimeErrorCode(error)
        })
        await this.handleRuntimeError('onLaunch', error)
      }
      logFeatureBreadcrumb('complete', { durationMs: Date.now() - executeStart })

      // Normalise ONCE here (see {@link IFeatureTriggerResult}). The legacy `boolean | void` contract
      // uses `false` to mean "do not activate" — a successful launch that opens a browser and exits —
      // so it is `accepted: true, shouldActivate: false`, never a failure. `true` is
      // `accepted: true, shouldActivate: true`; a resolved `undefined` is `accepted: true,
      // shouldActivate: false`. Only a thrown handler, a missing handler, or a structured refusal
      // (`accepted: false` / `success: false` / a blocked-error-failed-cancelled status) is
      // `accepted: false`.
      if (handlerFailed || isStructuredTriggerFailure(result)) {
        return { accepted: false, shouldActivate: false }
      }
      return { accepted: true, shouldActivate: result === true }
    } finally {
      if (this.featureControllers.get(feature.id) === controller) {
        this.featureControllers.delete(feature.id)
      }
    }
  }

  async triggerInputChanged(feature: IPluginFeature, query: TuffQuery | undefined): Promise<void> {
    this._runtimeStats.requestCount += 1
    this._runtimeStats.lastActiveAt = Date.now()
    this.markActive()

    if (
      !this.pluginLifecycle &&
      (this.status === PluginStatus.ENABLED || this.status === PluginStatus.ACTIVE)
    ) {
      if (!(await this.ensureRuntimeActive())) {
        return
      }
    }

    this.featureControllers.get(feature.id)?.abort()
    const controller = new AbortController()
    this.featureControllers.set(feature.id, controller)

    try {
      try {
        await this.batchRenameFilesystemCapability?.approveLifecycleFileInputs(query)
        const lifecycleQuery =
          (await this.classicUtilityCapabilityBundle?.imageTools?.prepareLifecycleQuery(
            query,
            controller.signal
          )) as TuffQuery | undefined
        if (controller.signal.aborted || this.featureControllers.get(feature.id) !== controller)
          return
        const result = this.pluginLifecycle?.onFeatureTriggered(
          feature.id,
          lifecycleQuery ?? query,
          snapshotLifecycleFeature(feature),
          controller.signal
        )
        if (isPromiseLike(result)) await result
      } catch (error) {
        if (!controller.signal.aborted) await this.handleRuntimeError('onFeatureTriggered', error)
      }

      if (controller.signal.aborted || this.featureControllers.get(feature.id) !== controller)
        return
      try {
        this._featureEvent.get(feature.id)?.forEach((fn) => fn.onInputChanged?.(query?.text ?? ''))
      } catch (error) {
        await this.handleRuntimeError('onInputChanged', error)
      }
    } finally {
      if (this.featureControllers.get(feature.id) === controller) {
        this.featureControllers.delete(feature.id)
      }
    }
  }

  /**
   * Coalesced active-feature input handler: executes `onFeatureTriggered` ONCE per keystroke
   * (instead of separate `triggerFeature` + `triggerInputChanged` RPCs) and notifies local
   * `onInputChanged` listeners.
   */
  async triggerActiveFeatureInput(
    feature: IPluginFeature,
    query: TuffQuery | undefined
  ): Promise<IFeatureTriggerResult> {
    this._runtimeStats.requestCount += 1
    this._runtimeStats.lastActiveAt = Date.now()
    this.markActive()

    if (
      !this.pluginLifecycle &&
      (this.status === PluginStatus.ENABLED || this.status === PluginStatus.ACTIVE)
    ) {
      if (!(await this.ensureRuntimeActive())) {
        return { accepted: false, shouldActivate: false }
      }
    }

    this.featureControllers.get(feature.id)?.abort()
    const controller = new AbortController()
    this.featureControllers.set(feature.id, controller)

    try {
      let result: boolean | void = void 0
      let handlerFailed = false
      const handler = this.pluginLifecycle?.onFeatureTriggered
      if (typeof handler !== 'function') {
        handlerFailed = true
      } else {
        try {
          await this.batchRenameFilesystemCapability?.approveLifecycleFileInputs(query)
          const lifecycleQuery =
            (await this.classicUtilityCapabilityBundle?.imageTools?.prepareLifecycleQuery(
              query,
              controller.signal
            )) as TuffQuery | undefined
          if (controller.signal.aborted || this.featureControllers.get(feature.id) !== controller) {
            return { accepted: true, shouldActivate: false }
          }
          result = handler.call(
            this.pluginLifecycle,
            feature.id,
            lifecycleQuery ?? query,
            snapshotLifecycleFeature(feature),
            controller.signal
          )
          if (isPromiseLike(result)) {
            result = (await result) as boolean | void
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            handlerFailed = true
            await this.handleRuntimeError('onFeatureTriggered', error)
          }
        }
      }

      if (!controller.signal.aborted && this.featureControllers.get(feature.id) === controller) {
        try {
          this._featureEvent
            .get(feature.id)
            ?.forEach((fn) => fn.onInputChanged?.(query?.text ?? ''))
        } catch (error) {
          await this.handleRuntimeError('onInputChanged', error)
        }
      }

      if (handlerFailed || isStructuredTriggerFailure(result)) {
        return { accepted: false, shouldActivate: false }
      }
      return { accepted: true, shouldActivate: result === true }
    } finally {
      if (this.featureControllers.get(feature.id) === controller) {
        this.featureControllers.delete(feature.id)
      }
    }
  }

  private isRuntimeActive(): boolean {
    return this.status === PluginStatus.ENABLED || this.status === PluginStatus.ACTIVE
  }

  private abortFeatureControllers(): void {
    this.featureControllers.forEach((controller) => controller.abort())
    this.featureControllers.clear()
  }

  public clearCoreBoxItems(): void {
    pluginSystemLog.debug(
      `[Plugin ${this.name}] clearItems() called - clearing ${this._searchItems.length} items`
    )

    this._searchItems = []
    this._searchTimestamp = Date.now()

    const coreBoxWindow = getCoreBoxWindow()
    const coreBoxAvailable = !!coreBoxWindow
    const coreBoxDestroyed = coreBoxWindow?.window.isDestroyed()

    pluginSystemLog.debug(
      `[Plugin ${this.name}] CoreBox window available for clearing: ${coreBoxAvailable}`
    )

    const boxItemManager = getBoxItemManager()
    boxItemManager.clear(this.name)

    if (!coreBoxWindow || coreBoxDestroyed) {
      pluginSystemLog.warn(
        `[Plugin ${this.name}] CoreBox window not available for clearing search results - window exists: ${coreBoxAvailable}, destroyed: ${coreBoxDestroyed}`
      )
    } else {
      pluginSystemLog.debug(`[Plugin ${this.name}] Cleared search results via BoxItemManager`)
    }
  }

  /**
   * 为 item 自动注入插件源信息
   * @param item - 原始 item
   * @returns 注入源信息后的 item
   */
  private enrichItemWithSource(
    item: TuffItem,
    scope: BoxItemWriteScope = 'root-results'
  ): TuffItem {
    const pushProviderIds =
      this.searchProviders
        ?.filter((provider) => provider.mode === 'push' && provider.policy.pushesToRootResults)
        .map((provider) => provider.id) ?? []
    const itemFeatureId =
      typeof item.meta?.featureId === 'string' && item.meta.featureId.trim()
        ? item.meta.featureId.trim()
        : undefined
    const matchedFeatureProviderId = itemFeatureId
      ? this.searchProviders?.find(
          (provider) =>
            provider.mode === 'push' &&
            provider.policy.pushesToRootResults &&
            provider.featureId === itemFeatureId
        )?.id
      : undefined
    const declaredSearchProviderId =
      typeof item.meta?.searchProviderId === 'string' && item.meta.searchProviderId.trim()
        ? item.meta.searchProviderId.trim()
        : undefined
    const fallbackSearchProviderId = pushProviderIds.length === 1 ? pushProviderIds[0] : undefined
    const searchProviderId =
      scope === 'root-results'
        ? declaredSearchProviderId || matchedFeatureProviderId || fallbackSearchProviderId
        : undefined
    const meta = { ...item.meta }
    if (scope === 'active-feature') {
      delete meta.searchProviderId
    }

    return {
      ...item,
      source: {
        type: 'plugin' as const,
        // Preserve source.id if already set (e.g., 'plugin-features' for onItemAction routing)
        id: item.source?.id || this.name,
        name: item.source?.name || this.name,
        version: this.version
      },
      meta: {
        ...meta,
        pluginName: meta.pluginName || this.name,
        ...(searchProviderId ? { searchProviderId } : {})
      }
    }
  }

  private ensureRootResultsPermission(method: string): boolean {
    const permissionModule = getPermissionModule()
    if (!permissionModule) {
      this.logger.warn(
        `[Feature SDK] Ignored boxItems.${method} because permission module is unavailable.`
      )
      return false
    }

    const result = permissionModule.checkPermission(
      this.name,
      'search:root-results:push',
      this.sdkapi
    )
    if (result.allowed) return true

    this.logger.warn(
      `[Feature SDK] Ignored boxItems.${method}: ${result.reason || 'search.root-results denied'}`
    )
    return false
  }

  private isRootResultsProviderEnabled(item?: TuffItem): boolean {
    const providers =
      this.searchProviders?.filter(
        (provider) => provider.mode === 'push' && provider.policy.pushesToRootResults
      ) ?? []
    if (providers.length === 0) return true

    const itemProviderId =
      typeof item?.meta?.searchProviderId === 'string' && item.meta.searchProviderId.trim()
        ? item.meta.searchProviderId.trim()
        : undefined
    const targetProviderIds = itemProviderId
      ? [itemProviderId]
      : providers.map((provider) => provider.id)
    const configs = getSearchProviderUserConfigs()

    return targetProviderIds.every((providerId) =>
      isSearchProviderEnabledByConfig(providerId, providers, configs)
    )
  }

  private isRootResultsProviderIdEnabled(providerId: string): boolean {
    const normalizedProviderId = typeof providerId === 'string' ? providerId.trim() : ''
    if (!normalizedProviderId) return false

    const providers =
      this.searchProviders?.filter(
        (provider) => provider.mode === 'push' && provider.policy.pushesToRootResults
      ) ?? []
    if (!providers.some((provider) => provider.id === normalizedProviderId)) return false

    return isSearchProviderEnabledByConfig(
      normalizedProviderId,
      providers,
      getSearchProviderUserConfigs()
    )
  }

  isSearchProviderEnabledForHost(providerId: string): boolean {
    return this.isRootResultsProviderIdEnabled(providerId)
  }

  private ensureRootResultsProviderEnabled(method: string, item?: TuffItem): boolean {
    if (this.isRootResultsProviderEnabled(item)) return true

    this.logger.warn(`[Feature SDK] Ignored boxItems.${method}: search provider is disabled.`)
    return false
  }

  constructor(
    name: string,
    icon: ITuffIcon,
    version: string,
    desc: string,
    readme: string,
    dev: IPluginDev,
    pluginPath: string,
    platforms: IPlatform = {},
    options?: { skipDataInit?: boolean; runtime?: TouchPluginRuntimeContext }
  ) {
    this.name = name
    this.pluginId = name
    this.icon = icon
    this.version = version
    this.desc = desc
    this.readme = readme
    this._readmeLoaded = Boolean(readme)
    this.hasReadme = Boolean(readme?.trim())
    this.dev = dev

    this.pluginPath = pluginPath
    this.platforms = platforms
    this.features = []
    this.issues = []
    this._uniqueChannelKey = ''
    this._runtimeInstanceId = randomUUID()
    this._activationGeneration = 0
    this.loadState = 'ready'
    this.loadError = undefined

    this.logger = new PluginLogger(
      name,
      new PluginLoggerManager(this.pluginPath, this, (log) => {
        touchEventBus.emit(TalexEvents.PLUGIN_LOG_APPEND, new PluginLogAppendEvent(log))
      })
    )
    this.runtimeContext = options?.runtime ?? null

    if (!options?.skipDataInit) {
      this.ensureDataDirectories()
    }
  }

  setRuntime(runtime: TouchPluginRuntimeContext): void {
    this.runtimeContext = runtime
    this.ensureDataDirectories()
  }

  setPreludeContract(contract: PluginPreludeManifestContract): void {
    this.preludeContract = Object.freeze({
      ...(contract.main === undefined ? {} : { main: contract.main }),
      ...(contract.buildIndexEntry === undefined
        ? {}
        : { buildIndexEntry: contract.buildIndexEntry })
    })
  }

  private getRuntimeContext(site: string): TouchPluginRuntimeContext {
    if (!this.runtimeContext?.rootPath) {
      throw new Error(`[Plugin ${this.name}] Runtime context is not initialized for ${site}`)
    }
    return this.runtimeContext
  }

  getDataPath(): string {
    const userDataPath = this.getRuntimeContext('getDataPath').rootPath
    return path.join(userDataPath, 'modules', 'plugins', this.name, 'data')
  }

  getConfigPath(): string {
    return path.join(this.getDataPath(), 'config')
  }

  getPluginDir(): string {
    return this.getConfigPath()
  }

  getLogsPath(): string {
    return path.join(this.getDataPath(), 'logs')
  }

  private getVerifyPath(): string {
    return path.join(this.getDataPath(), 'verify')
  }

  getTempPath(): string {
    return path.join(this.getDataPath(), 'temp')
  }

  private getRuntimeLogsPath(): string {
    return path.join(this.pluginPath, 'logs')
  }

  private getStorageRoots(): PluginStorageRoot[] {
    return [
      { kind: 'config', name: 'config', path: this.getConfigPath() },
      { kind: 'runtimeLogs', name: 'logs', path: this.getRuntimeLogsPath() },
      { kind: 'dataLogs', name: 'data-logs', path: this.getLogsPath() },
      { kind: 'temp', name: 'temp', path: this.getTempPath() }
    ]
  }

  /**
   * Mark the start of plugin loading for performance tracking
   */
  markLoadStart(): void {
    this._performanceMetrics.loadStartTime = Date.now()
  }

  /**
   * Mark the end of plugin loading for performance tracking
   */
  markLoadEnd(): void {
    this._performanceMetrics.loadEndTime = Date.now()
  }

  /**
   * Update last active time
   */
  markActive(): void {
    this._performanceMetrics.lastActiveTime = Date.now()
  }

  /**
   * Handle runtime errors from plugin lifecycle calls.
   * Logs the error, pushes a PluginIssue, tracks error frequency,
   * and auto-disables the plugin if errors exceed threshold (>10 in 60s).
   */
  private async handleRuntimeError(source: string, error: unknown): Promise<void> {
    const err = error instanceof Error ? error : new Error(String(error))
    const errorCode = getRuntimeErrorCode(error) ?? 'RUNTIME_ERROR'

    this.logger.error(`[Runtime] ${source} failed: ${err.message}`, err)

    this.issues.push({
      type: 'error',
      message: `Runtime error in ${source}: ${err.message}`,
      source: `runtime:${source}`,
      code: errorCode,
      meta: { error: err.stack, code: errorCode },
      timestamp: Date.now()
    })

    this._runtimeStats.errorCount += 1

    const now = Date.now()
    this._runtimeStats.errorTimestamps.push(now)

    // Sliding window: keep only timestamps within 60s
    const windowMs = 60_000
    this._runtimeStats.errorTimestamps = this._runtimeStats.errorTimestamps.filter(
      (t) => now - t < windowMs
    )

    // Auto-disable if >10 errors in sliding window
    if (this._runtimeStats.errorTimestamps.length > 10) {
      this.logger.error(
        `[Runtime] Plugin auto-disabled: ${this._runtimeStats.errorTimestamps.length} errors in 60s window`
      )
      this.issues.push({
        type: 'error',
        message: `Plugin auto-disabled due to excessive runtime errors (${this._runtimeStats.errorTimestamps.length} errors in 60s).`,
        source: `runtime:${source}`,
        code: 'AUTO_DISABLED_EXCESSIVE_ERRORS',
        timestamp: Date.now()
      })
      this.status = PluginStatus.CRASHED
      await this.disable()
    }
  }

  /**
   * Get performance metrics for the plugin
   */
  getPerformanceMetrics(): {
    loadTime: number
    memoryUsage: number
    cpuUsage: number
    lastActiveTime: number
  } {
    const loadTime = this._performanceMetrics.loadEndTime - this._performanceMetrics.loadStartTime

    // Memory usage estimation based on features and storage
    const storageStats = this.getStorageStats()
    const estimatedMemory = storageStats.totalSize + this.features.length * 1024 // rough estimate

    return {
      loadTime: loadTime > 0 ? loadTime : 0,
      memoryUsage: estimatedMemory,
      cpuUsage: 0, // CPU usage tracking would require more complex implementation
      lastActiveTime: this._performanceMetrics.lastActiveTime
    }
  }

  private ensureDataDirectories(): void {
    const directories = [
      this.getDataPath(),
      this.getConfigPath(),
      this.getLogsPath(),
      this.getVerifyPath(),
      this.getTempPath()
    ]

    directories.forEach((dir) => {
      fse.ensureDirSync(dir)
    })
  }

  private resolveRuntimeService(): PluginRuntimeService {
    const runtimeService = TouchPlugin.capability('runtimeService')
    if (runtimeService) return runtimeService
    throw Object.assign(new Error('PLUGIN_RUNTIME_SERVICE_CLOSED'), {
      code: 'PLUGIN_RUNTIME_SERVICE_CLOSED'
    })
  }

  private createRuntimeSnapshot(): PluginRuntimeSnapshot {
    const snapshotIcon = (icon: ITuffIcon): Record<string, PluginRuntimeSnapshotValue> => ({
      type: icon.type,
      ...(icon.type === 'file' ? {} : { value: icon.value }),
      ...(icon.status === undefined ? {} : { status: icon.status }),
      ...(icon.color === undefined ? {} : { color: icon.color }),
      ...(icon.colorful === undefined ? {} : { colorful: icon.colorful })
    })
    const manifest = JSON.parse(
      JSON.stringify({
        name: this.name,
        displayName: this.displayName,
        localizedName: this.localizedName,
        localizedDescription: this.localizedDescription,
        version: this.version,
        desc: this.desc,
        category: this.category,
        icon: snapshotIcon(this.icon),
        platforms: this.platforms,
        sdkapi: this.sdkapi,
        declaredPermissions: this.declaredPermissions
          ? {
              required: [...this.declaredPermissions.required],
              optional: [...this.declaredPermissions.optional]
            }
          : undefined,
        features: this.features.map((feature) => ({
          id: feature.id,
          name: feature.name,
          desc: feature.desc,
          icon: snapshotIcon(feature.icon),
          keywords: feature.keywords,
          push: feature.push,
          platform: feature.platform,
          interaction: feature.interaction
            ? {
                type: feature.interaction.type,
                rendererFeatureId: feature.interaction.rendererFeatureId,
                showInput: feature.interaction.showInput,
                allowInput: feature.interaction.allowInput,
                sendMode: feature.interaction.sendMode,
                forceMax: feature.interaction.forceMax
              }
            : undefined,
          priority: feature.priority,
          experimental: feature.experimental,
          acceptedInputTypes: feature.acceptedInputTypes
        }))
      })
    ) as Record<string, PluginRuntimeSnapshotValue>
    return Object.freeze({
      platform: process.platform,
      arch: process.arch,
      // The app display language, so it agrees with plugin.language rather than the OS locale.
      locale: getLocale(),
      manifest: Object.freeze(manifest)
    })
  }

  private assertBusinessActivation(
    activation: PluginActivationIdentity,
    signal: AbortSignal
  ): void {
    if (signal.aborted) {
      throw Object.assign(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'), {
        code: 'PLUGIN_HOST_CAPABILITY_CANCELLED'
      })
    }
    if (
      !this.matchesActivation(activation) ||
      ![PluginStatus.LOADING, PluginStatus.ENABLED, PluginStatus.ACTIVE].includes(this.status)
    ) {
      throw Object.assign(new Error('PLUGIN_RUNTIME_ACTIVATION_STALE'), {
        code: 'PLUGIN_RUNTIME_ACTIVATION_STALE'
      })
    }
  }

  private async processBusinessItemIcon(item: TuffItem): Promise<TuffItem> {
    const processedItem = { ...item }
    if (processedItem.icon?.type === 'file') {
      const icon = new TuffIconImpl(
        this.pluginPath,
        processedItem.icon.type,
        processedItem.icon.value,
        this.dev,
        processedItem.icon.colorful,
        processedItem.icon.color
      )
      await icon.init()
      processedItem.icon = {
        type: icon.type,
        value: icon.value,
        status: icon.status,
        color: icon.color,
        colorful: icon.colorful
      }
    }
    if (
      processedItem.render?.basic?.icon &&
      typeof processedItem.render.basic.icon === 'object' &&
      processedItem.render.basic.icon.type === 'file'
    ) {
      const basicIcon = processedItem.render.basic.icon
      const icon = new TuffIconImpl(
        this.pluginPath,
        basicIcon.type,
        basicIcon.value,
        this.dev,
        basicIcon.colorful,
        basicIcon.color
      )
      await icon.init()
      processedItem.render = {
        ...processedItem.render,
        basic: {
          ...processedItem.render.basic,
          icon: {
            type: icon.type,
            value: icon.value,
            status: icon.status,
            color: icon.color,
            colorful: icon.colorful
          }
        }
      }
    }
    return processedItem
  }

  private createBusinessFeatureBinding(
    activation: PluginActivationIdentity,
    allowExistingPluginItems = false
  ): {
    readonly host: PluginBusinessFeatureHost
    readonly closeResources: () => Promise<void>
    readonly getOwnedItemForTransfer: (id: string) => TuffItem | undefined
    readonly releaseTransferredItem: (id: string, item: TuffItem) => void
  } {
    const assertCurrent = (signal: AbortSignal): void =>
      this.assertBusinessActivation(activation, signal)
    const ownedItems = new Map<string, { item: TuffItem; scope: PluginBusinessItemScope }>()
    const canonicalSourceId = (scope: PluginBusinessItemScope): string =>
      scope === 'active-feature' ? 'plugin-features' : this.name
    const bindItemIdentity = (item: TuffItem, scope: PluginBusinessItemScope): TuffItem => {
      const enrichedItem = this.enrichItemWithSource(item, scope)
      return {
        ...enrichedItem,
        source: {
          type: 'plugin',
          id: canonicalSourceId(scope),
          name: this.name,
          version: this.version
        },
        meta: {
          ...enrichedItem.meta,
          pluginName: this.name
        }
      }
    }
    const bindPatchIdentity = (
      patch: Partial<TuffItem>,
      scope: PluginBusinessItemScope
    ): Partial<TuffItem> => {
      const normalized: Partial<TuffItem> = { ...patch }
      if (patch.source) {
        normalized.source = {
          ...patch.source,
          type: 'plugin',
          id: canonicalSourceId(scope),
          name: this.name,
          version: this.version
        }
      }
      if (patch.meta) {
        normalized.meta = { ...patch.meta, pluginName: this.name }
        if (scope === 'active-feature') delete normalized.meta.searchProviderId
      }
      return normalized
    }
    const getOwnedItem = (
      id: string,
      scope?: PluginBusinessItemScope
    ): { item: TuffItem; scope: PluginBusinessItemScope } | undefined => {
      let owned = ownedItems.get(id)
      const current = getBoxItemManager().get(id)
      if (!owned && allowExistingPluginItems && current && this.ownsLegacyBusinessItem(current)) {
        owned = { item: current, scope: scope ?? 'root-results' }
        ownedItems.set(id, owned)
      }
      if (!owned || (scope && owned.scope !== scope)) return undefined
      return current === owned.item ? owned : undefined
    }
    const closeOwnedItems = async (): Promise<void> => {
      const manager = getBoxItemManager()
      for (const [id, owned] of ownedItems) {
        if (manager.get(id) === owned.item) manager.delete(id)
      }
      ownedItems.clear()
    }

    const host: PluginBusinessFeatureHost = Object.freeze({
      pushItems: async (
        scope: PluginBusinessItemScope,
        items: readonly PluginBusinessItemDto[],
        signal: AbortSignal,
        replacements: readonly PluginBusinessItemReplacement[] = []
      ) => {
        assertCurrent(signal)
        if (!this.ensureRootResultsPermission('pushItems')) return
        const processed = await Promise.all(
          items.map((item) => this.processBusinessItemIcon(item as unknown as TuffItem))
        )
        assertCurrent(signal)
        if (!this.ensureRootResultsPermission('pushItems')) return
        const enriched = processed.map((item) => bindItemIdentity(item, scope))
        const accepted =
          scope === 'root-results'
            ? enriched.filter((item) => this.isRootResultsProviderEnabled(item))
            : enriched
        if (accepted.length === 0) return
        assertCurrent(signal)
        const manager = getBoxItemManager()
        const acceptedIds = new Set(accepted.map((item) => item.id))
        const replacementOwners = new Map<string, { item: TuffItem; release: () => void }>()
        for (const replacement of replacements) {
          if (!acceptedIds.has(replacement.id) || replacementOwners.has(replacement.id)) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          const binding = this.businessFeatureBindings.get(
            this.getBusinessFeatureBindingKey(replacement.activation)
          )
          const item = binding?.getOwnedItemForTransfer(replacement.id)
          if (
            !binding ||
            !this.matchesExactBusinessActivation(binding.activation, replacement.activation) ||
            !item ||
            manager.get(replacement.id) !== item
          ) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          replacementOwners.set(replacement.id, {
            item,
            release: () => binding.releaseTransferredItem(replacement.id, item)
          })
        }
        for (const item of accepted) {
          const current = manager.get(item.id)
          const owned = ownedItems.get(item.id)
          if (
            current &&
            (!owned || current !== owned.item || owned.scope !== scope) &&
            replacementOwners.get(item.id)?.item !== current &&
            !this.ownsLegacyBusinessItem(current)
          ) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
        }
        manager.batchUpsert(accepted)
        for (const item of accepted) {
          const stored = manager.get(item.id)
          const replacement = replacementOwners.get(item.id)
          if (replacement && (!stored || stored === replacement.item)) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          if (stored) {
            replacement?.release()
            ownedItems.set(item.id, { item: stored, scope })
          }
        }
      },
      updateItem: (
        scope: PluginBusinessItemScope,
        id: string,
        patch: PluginBusinessItemDto,
        signal: AbortSignal
      ) => {
        assertCurrent(signal)
        if (!this.ensureRootResultsPermission('update')) return false
        const manager = getBoxItemManager()
        const owned = getOwnedItem(id, scope)
        if (!owned) return false
        const normalizedPatch = bindPatchIdentity(patch as unknown as Partial<TuffItem>, scope)
        if (scope === 'root-results') {
          const candidate = this.enrichItemWithSource({
            ...owned.item,
            ...normalizedPatch,
            meta: {
              ...owned.item.meta,
              ...(normalizedPatch.meta ?? {})
            }
          } as TuffItem)
          if (!this.ensureRootResultsProviderEnabled('update', candidate)) return false
        }
        assertCurrent(signal)
        manager.update(id, normalizedPatch)
        const stored = manager.get(id)
        if (!stored) {
          ownedItems.delete(id)
          return false
        }
        ownedItems.set(id, { item: stored, scope })
        return true
      },
      removeItem: (id: string, signal: AbortSignal) => {
        assertCurrent(signal)
        const owned = getOwnedItem(id)
        if (!owned) return false
        getBoxItemManager().delete(id)
        ownedItems.delete(id)
        return true
      },
      clearItems: async (signal: AbortSignal) => {
        assertCurrent(signal)
        const removed = [...ownedItems.keys()].filter((id) => getOwnedItem(id)).length
        await closeOwnedItems()
        return removed
      },
      listItems: (signal: AbortSignal) => {
        assertCurrent(signal)
        const items: TuffItem[] = []
        for (const [id, owned] of ownedItems) {
          if (getBoxItemManager().get(id) === owned.item) items.push(owned.item)
          else ownedItems.delete(id)
        }
        return items as unknown as PluginBusinessItemDto[]
      }
    })

    return Object.freeze({
      host,
      closeResources: closeOwnedItems,
      getOwnedItemForTransfer: (id: string) => getOwnedItem(id)?.item,
      releaseTransferredItem: (id: string, item: TuffItem) => {
        if (ownedItems.get(id)?.item === item) ownedItems.delete(id)
      }
    })
  }

  createBusinessFeatureHost(activation: PluginActivationIdentity): PluginBusinessFeatureHost {
    const key = this.getBusinessFeatureBindingKey(activation)
    const existing = this.businessFeatureBindings.get(key)
    if (existing && this.matchesExactBusinessActivation(existing.activation, activation)) {
      return existing.host
    }
    const binding = this.createBusinessFeatureBinding(activation)
    this.businessFeatureBindings.set(key, { activation, ...binding })
    return binding.host
  }

  async cleanupBusinessItems(
    activation: PluginActivationIdentity,
    _ids: readonly string[]
  ): Promise<void> {
    const key = this.getBusinessFeatureBindingKey(activation)
    const binding = this.businessFeatureBindings.get(key)
    if (!binding || !this.matchesExactBusinessActivation(binding.activation, activation)) return
    this.businessFeatureBindings.delete(key)
    await binding.closeResources()
  }

  getBusinessRuntimeInfo(): PluginBusinessRuntimeInfoDto {
    return Object.freeze({
      name: this.name,
      displayName: this.displayName ?? this.name,
      version: this.version,
      description: this.desc,
      status: PluginStatus[this.status]?.toLowerCase() ?? 'unknown',
      sdkapi: this.sdkapi ?? 0,
      ...(this.category ? { category: this.category } : {})
    })
  }

  private isContainedBusinessFeatureFileIcon(requestedPath: string, icon: ITuffIcon): boolean {
    if (icon.type !== 'file' || icon.status !== 'normal' || !icon.value) return false
    if (path.isAbsolute(requestedPath) || path.win32.isAbsolute(requestedPath)) return false
    try {
      const canonicalRoot = fse.realpathSync(this.pluginPath)
      const canonicalTarget = fse.realpathSync(path.resolve(this.pluginPath, requestedPath))
      const relative = path.relative(canonicalRoot, canonicalTarget)
      if (relative.startsWith('..') || path.isAbsolute(relative)) return false
      return fse.statSync(canonicalTarget).isFile()
    } catch {
      return false
    }
  }

  async addBusinessFeature(feature: IPluginFeature): Promise<boolean> {
    const rendererFeatureId = feature.interaction?.rendererFeatureId?.trim()
    if (feature.interaction) {
      const renderer = rendererFeatureId ? this.getFeature(rendererFeatureId) : null
      if (
        feature.interaction.type !== 'widget' ||
        !rendererFeatureId ||
        feature.interaction.path ||
        !renderer ||
        renderer.interaction?.type !== 'widget' ||
        !renderer.interaction.path
      ) {
        return false
      }
    }
    const normalized = new PluginFeature(this.pluginPath, feature, this.dev)
    if (normalized.icon instanceof TuffIconImpl) await normalized.icon.init()
    if (
      feature.icon.type === 'file' &&
      !this.isContainedBusinessFeatureFileIcon(feature.icon.value, normalized.icon)
    ) {
      return false
    }
    return this.addFeature(normalized)
  }

  removeBusinessFeature(featureId: string): boolean {
    return this.delFeature(featureId)
  }

  listBusinessFeatures(): readonly IPluginFeature[] {
    return this.features.map((feature) => feature.toJSONObject() as IPluginFeature)
  }

  readBusinessFile(name: string): { found: false } | { found: true; value: PluginBusinessDto } {
    return readPluginBusinessFile(this.getConfigPath(), name)
  }

  private notifyBusinessStorageUpdate(name: string): void {
    try {
      this.resolveStorageFiles().broadcastStorageUpdate(name)
    } catch {
      pluginSystemLog.warn(`[Plugin ${this.name}] Failed to broadcast business storage update`, {
        error: 'PLUGIN_BUSINESS_STORAGE_NOTIFICATION_FAILED'
      })
    }
  }

  writeBusinessFile(name: string, value: PluginBusinessDto): void {
    writePluginBusinessFile(this.getConfigPath(), name, value)
    this.notifyBusinessStorageUpdate(name)
  }

  removeBusinessFile(name: string): boolean {
    const removed = removePluginBusinessFile(this.getConfigPath(), name)
    if (removed) this.notifyBusinessStorageUpdate(name)
    return removed
  }

  listBusinessFiles(): readonly string[] {
    return listPluginBusinessFiles(this.getConfigPath())
  }

  private ownsLegacyBusinessItem(item: TuffItem): boolean {
    const providerId =
      typeof item.meta?.searchProviderId === 'string' ? item.meta.searchProviderId : undefined
    return Boolean(
      item.meta?.pluginName === this.name ||
      item.source?.name === this.name ||
      item.source?.id === this.name ||
      (providerId && this.searchProviders?.some((provider) => provider.id === providerId))
    )
  }

  private getBusinessFeatureBindingKey(activation: PluginActivationIdentity): string {
    return `${activation.name}\u0000${activation.pluginInstanceId}\u0000${activation.activationGeneration}`
  }

  private matchesExactBusinessActivation(
    left: PluginActivationIdentity,
    right: PluginActivationIdentity
  ): boolean {
    return (
      left.name === right.name &&
      left.pluginInstanceId === right.pluginInstanceId &&
      left.activationGeneration === right.activationGeneration &&
      left.key === right.key
    )
  }

  private matchesActivation(activation: PluginActivationIdentity): boolean {
    const current = this.getActivationIdentity()
    return (
      current.name === activation.name &&
      current.pluginInstanceId === activation.pluginInstanceId &&
      current.activationGeneration === activation.activationGeneration &&
      current.key === activation.key
    )
  }

  private revokeActivationAuthority(activation: PluginActivationIdentity): void {
    if (activation.key) {
      try {
        this.transport?.keyManager.revokeKey(activation.key)
      } catch {
        // Runtime teardown must continue after authority is locally invalidated.
      }
    }
    if (this.matchesActivation(activation)) this._uniqueChannelKey = ''
  }

  private recordActivationFailure(error: unknown): void {
    const runtimeCode = getRuntimeErrorCode(error)
    const code =
      runtimeCode?.startsWith('PLUGIN_RUNTIME_') === true
        ? runtimeCode
        : 'PLUGIN_RUNTIME_ACTIVATION_FAILED'
    const message = `Plugin runtime activation failed (${code}).`
    this.logger.error(`[Lifecycle] activation failed (${code})`)
    this.setLoadState('load_failed', { code, message })
    this.issues.push({
      type: 'error',
      message,
      source: 'runtime:activation',
      code,
      meta: { code },
      timestamp: Date.now()
    })
  }

  private handleRuntimeCrash(
    activation: PluginActivationIdentity,
    diagnostic: { code: string }
  ): void {
    if (!this.matchesActivation(activation)) return
    this.revokeActivationAuthority(activation)
    this.pluginLifecycle = null
    this.setRuntimeState('dormant')
    this.abortFeatureControllers()

    if (this.status === PluginStatus.LOADING) return
    if (this.status !== PluginStatus.ENABLED && this.status !== PluginStatus.ACTIVE) return

    this.issues.push({
      type: 'error',
      message: `Plugin runtime terminated (${diagnostic.code}).`,
      source: 'runtime:crash',
      code: diagnostic.code,
      meta: { code: diagnostic.code },
      timestamp: Date.now()
    })
    this.status = PluginStatus.CRASHED
  }

  private async loadPreludeScript(): Promise<string> {
    const shouldBundlePrelude = !app.isPackaged && this.dev.enable
    // A packaged build never fetches its Prelude over the network, whatever the manifest says.
    //
    // Three shipped manifests carried dev.enable/source with a localhost address, so an
    // installed app issued GET http://127.0.0.1:<port>/index.js and executed whatever came
    // back as the plugin's Prelude — normally nothing is listening and the plugin simply
    // fails to load, but any unrelated local process on that port owns the plugin (#809,
    // #810, #811). The manifests are fixed too; this is the guard that makes the next one
    // harmless, since nothing else on this path consulted isPackaged.
    if (app.isPackaged && this.dev.enable && this.dev.source && this.dev.address) {
      this.logger.warn(
        'Ignoring dev.source in a packaged build; loading the bundled Prelude instead.',
        { meta: { address: this.dev.address } }
      )
    }
    if (!app.isPackaged && this.dev.enable && this.dev.source && this.dev.address) {
      const remoteIndexUrl = new URL('index.js', this.dev.address).toString()
      this.logger.info(`[Dev] Fetching remote script from ${remoteIndexUrl}`)
      const response = await getNetworkService().request<string>({
        method: 'GET',
        url: remoteIndexUrl,
        timeoutMs: 5000,
        responseType: 'text',
        retryPolicy: { maxRetries: 0 },
        cooldownPolicy: {
          key: `plugin-dev-prelude:${this.name}:${remoteIndexUrl}`,
          failureThreshold: 1,
          cooldownMs: 3000,
          autoResetOnSuccess: true
        }
      })
      if (!shouldBundlePrelude) return response.data
      const bundledContent = await bundlePluginPreludeFromContent(
        this.name,
        this.pluginPath,
        this.getTempPath(),
        response.data,
        this.logger
      )
      return bundledContent ?? response.data
    }

    const resolvedPrelude = resolvePluginPrelude(this.pluginPath, this.preludeContract)
    if (resolvedPrelude.kind === 'empty') {
      this.logger.info(`Plugin '${this.name}' declares no Prelude; using an empty lifecycle.`)
      return resolvedPrelude.scriptContent
    }
    const featureIndex = resolvedPrelude.filePath!

    if (shouldBundlePrelude) {
      const bundledContent = await bundlePluginPreludeFromFile(
        this.name,
        this.pluginPath,
        this.getTempPath(),
        featureIndex,
        this.logger
      )
      if (bundledContent) return bundledContent
    }
    return resolvedPrelude.scriptContent
  }

  private canUse(capability: privileges.PrivilegedPluginCapability): boolean {
    return privileges.isHostCapabilityPermitted(capability, this.declaredPermissions, this.sdkapi)
  }

  private declaresPermission(permissionId: string): boolean {
    const normalized = normalizePermissionId(permissionId)
    return [
      ...(this.declaredPermissions?.required ?? []),
      ...(this.declaredPermissions?.optional ?? [])
    ].some((declared) => normalizePermissionId(declared) === normalized)
  }

  private createBatchRenameFilesystemCapability(
    activation: PluginActivationIdentity
  ): PluginBatchRenameFilesystemCapability | null {
    if (!this.canUse('batchRenameFilesystem')) return null
    return createPluginBatchRenameFilesystemCapability({
      activation,
      platform: process.platform,
      resolveCurrentActivation: () => this.getActivationIdentity(),
      hasPermission: (_pluginName, permissionId) => {
        if (typeof this.sdkapi !== 'number') return false
        const declared = [
          ...(this.declaredPermissions?.required ?? []),
          ...(this.declaredPermissions?.optional ?? [])
        ].includes(permissionId)
        if (!declared) return false
        try {
          return (
            getPermissionModule()
              ?.getStore()
              .hasPermission(this.name, permissionId, this.sdkapi) === true
          )
        } catch {
          return false
        }
      }
    })
  }

  private createSnipasteProcessCapability(
    activation: PluginActivationIdentity
  ): PluginSnipasteProcessCapability | null {
    if (!this.canUse('snipasteProcess')) return null
    const factory = TouchPlugin.capability('snipasteProcess')
    if (!factory) {
      const code = 'PLUGIN_SNIPASTE_PROCESS_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createSystemActionCapability(
    activation: PluginActivationIdentity
  ): PluginSystemActionCapabilities | null {
    const allowedTiers: Array<'basic' | 'advanced'> = []
    if (this.canUse('systemActionsBasic')) allowedTiers.push('basic')
    if (this.canUse('systemActionsAdvanced')) allowedTiers.push('advanced')
    if (allowedTiers.length === 0) return null
    const factory = TouchPlugin.capability('systemAction')
    if (!factory) {
      const code = 'PLUGIN_SYSTEM_ACTION_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation, allowedTiers)
  }

  private createBrowserOpenCapability(
    activation: PluginActivationIdentity
  ): PluginBrowserOpenCapabilities | null {
    if (!this.canUse('browserOpen')) return null
    const factory = TouchPlugin.capability('browserOpen')
    if (!factory) {
      const code = 'PLUGIN_BROWSER_OPEN_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createBrowserDataCapability(
    activation: PluginActivationIdentity
  ): PluginBrowserDataCapabilities | null {
    if (!this.canUse('browserData')) return null
    const factory = TouchPlugin.capability('browserData')
    if (!factory) {
      const code = 'PLUGIN_BROWSER_DATA_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createIntelligenceCapability(
    activation: PluginActivationIdentity
  ): PluginIntelligenceCapabilities | null {
    if (!this.declaresPermission('intelligence.basic')) return null
    const factory = TouchPlugin.capability('intelligence')
    if (!factory) {
      const code = 'PLUGIN_INTELLIGENCE_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createIntelligenceContextCapability(
    activation: PluginActivationIdentity
  ): PluginIntelligenceContextCapabilities | null {
    if (!this.declaresPermission('intelligence.context')) return null
    const factory = TouchPlugin.capability('intelligenceContext')
    if (!factory) {
      const code = 'PLUGIN_INTELLIGENCE_CONTEXT_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createWindowManagerCapability(
    activation: PluginActivationIdentity
  ): PluginWindowManagerCapabilities | null {
    if (!this.canUse('windowManager')) return null
    const factory = TouchPlugin.capability('windowManager')
    if (!factory) {
      const code = 'PLUGIN_WINDOW_MANAGER_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createWindowPresetCapability(
    activation: PluginActivationIdentity
  ): PluginWindowPresetCapabilities | null {
    if (!this.canUse('windowPresets')) return null
    const factory = TouchPlugin.capability('windowPreset')
    if (!factory) {
      const code = 'PLUGIN_WINDOW_PRESET_CAPABILITY_UNAVAILABLE'
      throw Object.assign(new Error(code), { code })
    }
    return factory(activation)
  }

  private createWorkspaceScriptCapability(
    activation: PluginActivationIdentity
  ): PluginWorkspaceScriptCapabilities | null {
    if (!this.canUse('workspaceScripts')) return null
    const factory = TouchPlugin.capability('workspaceScript')
    if (!factory) {
      throw Object.assign(new Error('PLUGIN_WORKSPACE_SCRIPT_CAPABILITY_UNAVAILABLE'), {
        code: 'PLUGIN_WORKSPACE_SCRIPT_CAPABILITY_UNAVAILABLE'
      })
    }
    return factory(activation)
  }

  private async closeRetainedActivationResources(): Promise<boolean> {
    let cleanupSucceeded = true
    const close = async (
      resource: { close: () => Promise<void> } | null,
      release: () => void
    ): Promise<void> => {
      if (!resource) return
      try {
        await resource.close()
        release()
      } catch {
        cleanupSucceeded = false
      }
    }

    await close(this.batchRenameFilesystemCapability, () => {
      this.batchRenameFilesystemCapability = null
    })
    await close(this.browserOpenCapability, () => {
      this.browserOpenCapability = null
    })
    await close(this.browserDataCapability, () => {
      this.browserDataCapability = null
    })
    await close(this.snipasteProcessCapability, () => {
      this.snipasteProcessCapability = null
    })
    await close(this.windowManagerCapability, () => {
      this.windowManagerCapability = null
    })
    await close(this.windowPresetCapability, () => {
      this.windowPresetCapability = null
    })
    await close(this.workspaceScriptCapability, () => {
      this.workspaceScriptCapability = null
    })
    await close(this.classicUtilityCapabilityBundle, () => {
      this.classicUtilityCapabilityBundle = null
    })
    return cleanupSucceeded
  }

  async enable(options: PluginEnableOptions = {}): Promise<boolean> {
    const blockedSdkIssue = this.issues.find((issue) => issue.code === 'SDKAPI_BLOCKED')
    if (this.loadError?.code === 'SDKAPI_BLOCKED' || blockedSdkIssue) {
      this.setLoadState('load_failed', {
        code: 'SDKAPI_BLOCKED',
        message:
          this.loadError?.message ||
          blockedSdkIssue?.message ||
          'Plugin sdkapi is incompatible with the enforced runtime baseline.'
      })
      this.status = PluginStatus.LOAD_FAILED
      this.logger.warn('Attempted to enable plugin blocked by sdkapi hard-cut.')
      return false
    }

    if (this.status === PluginStatus.LOAD_FAILED) {
      this.logger.warn('Attempted to enable a plugin that failed to load.')
      return false
    }
    if (
      this.status !== PluginStatus.DISABLED &&
      this.status !== PluginStatus.LOADED &&
      this.status !== PluginStatus.CRASHED
    ) {
      this.logger.warn(`Attempted to enable plugin with invalid status: ${this.status}`)
      return false
    }

    this.snapshotManifestFeatureBaseline()

    // Zero-startup-fork lazy dormant activation: mark ENABLED + dormant with 0 utilityProcess forks
    // unless the plugin explicitly declares `activationEvents: ['onStartup']`.
    if (options.lazy === true && !this.hasStartupActivation()) {
      this.issues = this.issues.filter((issue) => {
        if (issue.code && TRANSIENT_ISSUE_CODES.has(issue.code)) return false
        return !(issue.source && issue.source.startsWith('runtime:'))
      })
      this._runtimeStats.errorCount = 0
      this._runtimeStats.errorTimestamps = []
      if (options.cachedDynamicFeatures && options.cachedDynamicFeatures.length > 0) {
        this.hydrateCachedDynamicFeatures(options.cachedDynamicFeatures)
      }
      this.setLoadState('ready')
      this.setRuntimeState('dormant')
      this.status = PluginStatus.ENABLED
      this.logger.info('[Lifecycle] enabled (dormant, zero-fork)')
      return true
    }

    this.status = PluginStatus.LOADING
    this.logger.info('[Lifecycle] enable start')
    this.issues = this.issues.filter((issue) => {
      if (issue.code && TRANSIENT_ISSUE_CODES.has(issue.code)) return false
      return !(issue.source && issue.source.startsWith('runtime:'))
    })
    this._runtimeStats.errorCount = 0
    this._runtimeStats.errorTimestamps = []

    const activated = await this.activateIsolatedRuntime({ expectLoadingStatus: true })
    if (!activated) {
      return false
    }

    const transport = this.resolveTransport()
    this.setLoadState('ready')
    this.status = PluginStatus.ENABLED

    transport
      .sendToPlugin(this.name, PluginEvents.lifecycleSignal.enabled, this.toJSONObject())
      .catch(() => {})
    this.logger.info('[Lifecycle] enabled')
    pluginSystemLog.debug(
      `[Plugin] Plugin ${this.name} with ${this.features.length} features is enabled.`
    )
    pluginSystemLog.debug(`[Plugin] Plugin ${this.name} is enabled.`)
    return true
  }

  /**
   * Ensures a logically ENABLED plugin has a live isolated runtime host.
   * Transparently wakes `'dormant'` and `'hibernated'` plugins on first demand.
   */
  async ensureRuntimeActive(): Promise<boolean> {
    if (this._runtimeState === 'running' && this.pluginLifecycle) {
      this._runtimeStats.lastActiveAt = Date.now()
      return true
    }
    if (this._warmingPromise) {
      return this._warmingPromise
    }
    // Preserve unit-test plugins that inject a stub pluginLifecycle directly without going through enable().
    if (this.pluginLifecycle) {
      this._runtimeStats.lastActiveAt = Date.now()
      return true
    }
    if (this.status !== PluginStatus.ENABLED && this.status !== PluginStatus.ACTIVE) {
      return false
    }

    this.setRuntimeState('warming')
    const warming = this.activateIsolatedRuntime({ expectLoadingStatus: false }).finally(() => {
      if (this._warmingPromise === warming) {
        this._warmingPromise = null
      }
    })
    this._warmingPromise = warming
    return warming
  }

  /**
   * Returns true if this running runtime has been idle long enough to safely hibernate.
   */
  canHibernate(
    now = Date.now(),
    idleThresholdMs = PLUGIN_IDLE_HIBERNATION_MS,
    isCurrentlyActiveSurface = false
  ): boolean {
    if (this._runtimeState !== 'running') return false
    if (this.status !== PluginStatus.ENABLED && this.status !== PluginStatus.ACTIVE) return false
    if (this.hasStartupActivation()) return false
    if (this.dev?.enable) return false
    if (isCurrentlyActiveSurface) return false
    if (this._windows.size > 0) return false
    if (this.featureControllers.size > 0) return false
    const lastActive = this._runtimeStats.lastActiveAt || this._runtimeStats.startedAt
    return lastActive > 0 && now - lastActive >= idleThresholdMs
  }

  /**
   * Hibernates an idle running runtime: stops its host activation and frees memory while keeping
   * the plugin logically `ENABLED` and its features indexed for instant <1-5 ms re-activation.
   */
  async hibernate(): Promise<boolean> {
    if (this._runtimeState !== 'running') {
      return false
    }
    if (this.status !== PluginStatus.ENABLED && this.status !== PluginStatus.ACTIVE) {
      return false
    }

    const activation = this.getActivationIdentity()
    // Preserve current live dynamic features so CoreBox continues indexing them while hibernated,
    // and mark them as cached so the next wake replaces them cleanly without duplicate-id collisions.
    const liveDynamicFeatures = this.getDynamicFeaturesSnapshot()
    if (liveDynamicFeatures.length > 0) {
      for (const feature of liveDynamicFeatures) {
        this._cachedDynamicFeatureIds.add(feature.id)
      }
      this.notifyDynamicFeaturesIfChanged()
    }

    this.pluginLifecycle = null
    this.abortFeatureControllers()
    if (activation.key) {
      this.revokeActivationAuthority(activation)
      try {
        await TouchPlugin.capability('runtimeService')?.stopActivation(activation, {
          runDestroy: true
        })
      } catch {
        // Best-effort teardown during idle hibernation; resources are still released below.
      }
    }
    await this.closeRetainedActivationResources()
    this._runtimeStats.startedAt = 0
    this.setRuntimeState('hibernated')
    if (this.status === PluginStatus.ACTIVE) {
      this.status = PluginStatus.ENABLED
    }
    this.logger.info('[Lifecycle] hibernated after idle timeout')
    return true
  }

  private async activateIsolatedRuntime(options: {
    expectLoadingStatus: boolean
  }): Promise<boolean> {
    this.snapshotManifestFeatureBaseline()
    const removedCachedFeatures = this.removeCachedDynamicFeatures()
    let activation: PluginActivationIdentity | null = null
    let runtimeService: PluginRuntimeService | null = null
    try {
      const transport = this.resolveTransport()
      runtimeService = this.resolveRuntimeService()
      const activeRuntime = runtimeService
      this._activationGeneration += 1
      this._uniqueChannelKey = transport.keyManager.requestKey(this.name, {
        pluginInstanceId: this._runtimeInstanceId,
        activationGeneration: this._activationGeneration
      })
      activation = this.getActivationIdentity()
      const currentActivation = activation

      const scriptContent = await this.loadPreludeScript()
      const filesystemCapability = this.createBatchRenameFilesystemCapability(currentActivation)
      const browserOpenCapability = this.createBrowserOpenCapability(currentActivation)
      const browserDataCapability = this.createBrowserDataCapability(currentActivation)
      const intelligenceCapability = this.createIntelligenceCapability(currentActivation)
      const intelligenceContextCapability =
        this.createIntelligenceContextCapability(currentActivation)
      const snipasteProcessCapability = this.createSnipasteProcessCapability(currentActivation)
      const systemActionCapability = this.createSystemActionCapability(currentActivation)
      const windowManagerCapability = this.createWindowManagerCapability(currentActivation)
      const windowPresetCapability = this.createWindowPresetCapability(currentActivation)
      const workspaceScriptCapability = this.createWorkspaceScriptCapability(currentActivation)
      const classicUtilityCapabilities = createPluginClassicUtilityCapabilityBundle(
        this.declaredPermissions,
        this.sdkapi,
        currentActivation,
        TouchPlugin._capabilities
      )
      this.batchRenameFilesystemCapability = filesystemCapability
      this.browserOpenCapability = browserOpenCapability
      this.browserDataCapability = browserDataCapability
      this.snipasteProcessCapability = snipasteProcessCapability
      this.windowManagerCapability = windowManagerCapability
      this.windowPresetCapability = windowPresetCapability
      this.workspaceScriptCapability = workspaceScriptCapability
      this.classicUtilityCapabilityBundle = classicUtilityCapabilities
      const closeActivationResources =
        filesystemCapability ||
        browserOpenCapability ||
        browserDataCapability ||
        snipasteProcessCapability ||
        windowManagerCapability ||
        windowPresetCapability ||
        workspaceScriptCapability ||
        classicUtilityCapabilities
          ? async (): Promise<void> => {
              const failures: unknown[] = []
              if (filesystemCapability) {
                try {
                  await filesystemCapability.close()
                  if (this.batchRenameFilesystemCapability === filesystemCapability) {
                    this.batchRenameFilesystemCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (browserOpenCapability) {
                try {
                  await browserOpenCapability.close()
                  if (this.browserOpenCapability === browserOpenCapability) {
                    this.browserOpenCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (browserDataCapability) {
                try {
                  await browserDataCapability.close()
                  if (this.browserDataCapability === browserDataCapability) {
                    this.browserDataCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (snipasteProcessCapability) {
                try {
                  await snipasteProcessCapability.close()
                  if (this.snipasteProcessCapability === snipasteProcessCapability) {
                    this.snipasteProcessCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (windowManagerCapability) {
                try {
                  await windowManagerCapability.close()
                  if (this.windowManagerCapability === windowManagerCapability) {
                    this.windowManagerCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (windowPresetCapability) {
                try {
                  await windowPresetCapability.close()
                  if (this.windowPresetCapability === windowPresetCapability) {
                    this.windowPresetCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (workspaceScriptCapability) {
                try {
                  await workspaceScriptCapability.close()
                  if (this.workspaceScriptCapability === workspaceScriptCapability) {
                    this.workspaceScriptCapability = null
                  }
                } catch (error) {
                  failures.push(error)
                }
              }
              if (classicUtilityCapabilities) {
                try {
                  await classicUtilityCapabilities.close()
                  if (this.classicUtilityCapabilityBundle === classicUtilityCapabilities)
                    this.classicUtilityCapabilityBundle = null
                } catch (error) {
                  failures.push(error)
                }
              }
              if (failures.length > 0) {
                throw new AggregateError(failures, 'PLUGIN_ACTIVATION_RESOURCE_CLOSE_FAILED')
              }
            }
          : undefined
      const activationCapabilityDefinitions = Object.freeze([
        ...(filesystemCapability ? filesystemCapability.definitions : []),
        ...(browserOpenCapability ? browserOpenCapability.definitions : []),
        ...(browserDataCapability ? browserDataCapability.definitions : []),
        ...(intelligenceCapability ? intelligenceCapability.definitions : []),
        ...(intelligenceContextCapability ? intelligenceContextCapability.definitions : []),
        ...(snipasteProcessCapability ? snipasteProcessCapability.definitions : []),
        ...(systemActionCapability ? systemActionCapability.definitions : []),
        ...(windowManagerCapability ? windowManagerCapability.definitions : []),
        ...(windowPresetCapability ? windowPresetCapability.definitions : []),
        ...(workspaceScriptCapability ? workspaceScriptCapability.definitions : []),
        ...(classicUtilityCapabilities?.definitions ?? [])
      ])
      const runtimeTier = resolvePluginRuntimeTier({
        pluginName: this.name,
        pluginPath: this.pluginPath,
        dev: this.dev,
        scriptContent
      })
      const runtimeActivation = await activeRuntime.startActivation({
        activation: currentActivation,
        scriptContent,
        snapshot: this.createRuntimeSnapshot(),
        runtimeTier,
        ...(activationCapabilityDefinitions.length > 0
          ? { capabilityDefinitions: activationCapabilityDefinitions }
          : {}),
        ...(closeActivationResources ? { closeResources: closeActivationResources } : {}),
        onCrash: (diagnostic) => this.handleRuntimeCrash(currentActivation, diagnostic)
      })

      const statusValid = options.expectLoadingStatus
        ? this.status === PluginStatus.LOADING
        : this.status === PluginStatus.ENABLED || this.status === PluginStatus.ACTIVE
      if (!statusValid || !this.matchesActivation(currentActivation)) {
        await activeRuntime.stopActivation(currentActivation, { runDestroy: true })
        throw Object.assign(new Error('PLUGIN_RUNTIME_ACTIVATION_STALE'), {
          code: 'PLUGIN_RUNTIME_ACTIVATION_STALE'
        })
      }

      this._cachedDynamicFeatureIds.clear()
      this.pluginLifecycle = runtimeActivation.lifecycle as unknown as IFeatureLifeCycle
      const now = Date.now()
      this._runtimeStats.startedAt = now
      this._runtimeStats.requestCount = 0
      this._runtimeStats.lastActiveAt = now
      this.setRuntimeState('running')
      this.notifyDynamicFeaturesIfChanged()
      return true
    } catch (error) {
      // Restore cached dynamic features only if the plugin stayed logically enabled; otherwise discard.
      if (activation) {
        this.revokeActivationAuthority(activation)
        try {
          await runtimeService?.stopActivation(activation, { runDestroy: false })
        } catch {
          // The failed activation remains failed even if final cleanup already completed.
        }
      }
      for (const removed of removedCachedFeatures) {
        if (!this.features.some((candidate) => candidate.id === removed.id)) {
          this.features.push(removed)
        }
      }
      this.pluginLifecycle = null
      await this.closeRetainedActivationResources()
      this._runtimeStats.startedAt = 0
      this.setRuntimeState('dormant')
      this.recordActivationFailure(error)
      this.status = PluginStatus.CRASHED
      return false
    }
  }

  async disable(): Promise<boolean> {
    const stoppableStates = [
      PluginStatus.LOADING,
      PluginStatus.ENABLED,
      PluginStatus.ACTIVE,
      PluginStatus.CRASHED,
      PluginStatus.LOAD_FAILED
    ]
    if (!stoppableStates.includes(this.status)) return false

    const activation = this.getActivationIdentity()
    this.logger.info('[Lifecycle] disable start')
    this.status = PluginStatus.DISABLING
    this.logger.debug('Disabling plugin')
    this.pluginLifecycle = null
    this.abortFeatureControllers()
    let teardownFailed = false
    let teardownIssueRecorded = false

    if (activation.key) {
      this.revokeActivationAuthority(activation)
      try {
        await TouchPlugin.capability('runtimeService')?.stopActivation(activation, {
          runDestroy: true
        })
      } catch {
        teardownFailed = true
        teardownIssueRecorded = true
        this.issues.push({
          type: 'error',
          message: 'Plugin runtime termination failed (PLUGIN_RUNTIME_HOST_STOP_FAILED).',
          source: 'runtime:teardown',
          code: 'PLUGIN_RUNTIME_HOST_STOP_FAILED',
          meta: { code: 'PLUGIN_RUNTIME_HOST_STOP_FAILED' },
          timestamp: Date.now()
        })
      }
    }

    if (!(await this.closeRetainedActivationResources())) teardownFailed = true
    if (teardownFailed && !teardownIssueRecorded) {
      this.issues.push({
        type: 'error',
        message: 'Plugin runtime resource cleanup failed (PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED).',
        source: 'runtime:teardown',
        code: 'PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED',
        meta: { code: 'PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED' },
        timestamp: Date.now()
      })
    }
    this.clearCoreBoxItems()
    await widgetManager.releasePlugin(this.name)

    const transport = this.resolveTransport()
    transport
      .sendToPlugin(this.name, PluginEvents.lifecycleSignal.disabled, this.toJSONObject())
      .catch(() => {})

    this._windows.forEach((win, id) => {
      try {
        if (!win.window.isDestroyed()) {
          if (!app.isPackaged) {
            pluginSystemLog.debug(
              `[Plugin] Gracefully closing window ${id} for plugin ${this.name}`
            )
            win.window.hide()
            setTimeout(() => {
              if (!win.window.isDestroyed()) win.close()
            }, 50)
          } else {
            win.close()
          }
        }
        this._windows.delete(id)
      } catch (error: unknown) {
        pluginSystemLog.warn(
          `[Plugin] Error closing window ${id} for plugin ${this.name}: ${toError(error).message}`
        )
        this._windows.delete(id)
      }
    })

    this.logger.debug('disable() called. Checking if UI mode needs to be exited.')
    CoreBoxManager.getInstance().exitUIMode()
    this.logger.debug('exitUIMode() called during disable().')

    try {
      viewCacheManager.releasePlugin(this.name)
    } catch (error: unknown) {
      this.logger.warn('Failed to evict cached UI views during disable()', {
        error: error instanceof Error ? error.message : String(error)
      })
    }

    this._runtimeStats.startedAt = 0
    this.removeCachedDynamicFeatures()
    this._cachedDynamicFeatureIds.clear()
    this.setRuntimeState('dormant')
    getPluginRecommendationApi()?.unregisterPluginProviders(this.name)

    this.status = teardownFailed ? PluginStatus.CRASHED : PluginStatus.DISABLED
    if (teardownFailed) {
      this.logger.warn('[Lifecycle] disable completed with incomplete runtime cleanup.')
      return false
    }
    this.logger.debug('Plugin disable lifecycle completed.')
    this.logger.info('[Lifecycle] disabled')
    return true
  }

  getFeatureEventUtil(): FeatureEventUtil {
    return {
      onFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => {
        const listeners = this._featureEvent.get(id) || []
        listeners.push(callback)
        this._featureEvent.set(id, listeners)
      },
      offFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => {
        const listeners = this._featureEvent.get(id) || []
        listeners.splice(listeners.indexOf(callback), 1)
        this._featureEvent.set(id, listeners)
      }
    }
  }

  private createPluginStorageAPI(pluginName: string) {
    return {
      getFile: (fileName: string) => {
        return this.getPluginFile(fileName)
      },
      setFile: (fileName: string, content: object) => {
        return this.savePluginFile(fileName, content)
      },
      deleteFile: (fileName: string) => {
        return this.deletePluginFile(fileName)
      },
      listFiles: () => {
        return this.listPluginFiles()
      },
      onDidChange: (fileName: string, callback: (newConfig: unknown) => void) => {
        const handler = (event: ITouchEvent<TalexEvents>) => {
          const storageEvent = event as PluginStorageUpdatedEvent
          if (
            storageEvent.pluginName === pluginName &&
            (storageEvent.fileName === fileName || storageEvent.fileName === undefined)
          ) {
            const config = this.getPluginFile(fileName)
            callback(config)
          }
        }

        touchEventBus.on(TalexEvents.PLUGIN_STORAGE_UPDATED, handler)

        return () => {
          touchEventBus.off(TalexEvents.PLUGIN_STORAGE_UPDATED, handler)
        }
      }
    }
  }

  private createPowerSDK(pluginName: string, transport: ITuffTransportMain) {
    const DEFAULT_LOW_POWER_THRESHOLD = 15
    const getDefaultLowPowerThreshold = () => {
      return clampBatteryPercent(
        deviceIdleService.getSettings().blockBatteryBelowPercent,
        DEFAULT_LOW_POWER_THRESHOLD
      )
    }

    const normalizeLowPowerThreshold = (threshold?: number): number => {
      const fallback = getDefaultLowPowerThreshold()
      if (typeof threshold !== 'number' || !Number.isFinite(threshold)) {
        return fallback
      }
      return clampBatteryPercent(Math.floor(threshold), fallback)
    }

    const getLowPowerStatus = async (options: { threshold?: number } = {}) => {
      const threshold = normalizeLowPowerThreshold(options.threshold)

      try {
        const battery = await transport.invoke(
          AppEvents.fileIndex.batteryLevel,
          undefined,
          this.getTransportInvokeContext(pluginName)
        )
        const levelRaw = (battery as { level?: unknown } | null | undefined)?.level
        const chargingRaw = (battery as { charging?: unknown } | null | undefined)?.charging

        const percent =
          typeof levelRaw === 'number' && Number.isFinite(levelRaw)
            ? Math.max(0, Math.min(100, levelRaw))
            : null
        const charging = typeof chargingRaw === 'boolean' ? chargingRaw : true
        const onBattery = percent !== null ? !charging : false

        return {
          lowPower: onBattery && percent !== null && percent <= threshold,
          onBattery,
          percent,
          threshold
        }
      } catch (error) {
        pluginSystemLog.debug(`[Plugin ${pluginName}] Failed to query low power status.`, {
          error: toError(error)
        })
        return {
          lowPower: false,
          onBattery: false,
          percent: null,
          threshold
        }
      }
    }

    return {
      getLowPowerStatus,

      async isLowPower(options: { threshold?: number } = {}): Promise<boolean> {
        const status = await getLowPowerStatus(options)
        return status.lowPower
      },

      onLowPowerChanged(
        callback: (status: {
          lowPower: boolean
          onBattery: boolean
          percent: number | null
          threshold: number
        }) => void,
        options: { threshold?: number; emitImmediately?: boolean } = {}
      ): () => void {
        const intervalMs = 60_000
        let disposed = false
        let lastSignature = ''

        const emit = async (force = false) => {
          if (disposed) return

          const status = await getLowPowerStatus({ threshold: options.threshold })
          const signature = [
            status.lowPower,
            status.onBattery,
            status.percent ?? 'null',
            status.threshold
          ].join(':')
          if (!force && signature === lastSignature) {
            return
          }

          lastSignature = signature

          try {
            callback(status)
          } catch (error) {
            pluginSystemLog.warn(`[Plugin ${pluginName}] Low power listener callback failed.`, {
              error: toError(error)
            })
          }
        }

        if (options.emitImmediately !== false) {
          void emit(true)
        }

        const timer = setInterval(() => {
          void emit()
        }, intervalMs)

        return () => {
          disposed = true
          clearInterval(timer)
        }
      }
    }
  }

  private async resolvePluginManager() {
    const { pluginModule } = await import('./plugin-module')
    return pluginModule.pluginManager
  }

  private createSecretSDK(pluginName: string, transport: ITuffTransportMain) {
    const createPluginContext = () => this.getTransportInvokeContext(pluginName)
    const throwSecretFailure = (response: unknown): never => {
      const failure =
        response && typeof response === 'object'
          ? (response as { code?: unknown; error?: unknown })
          : {}
      throw Object.assign(
        new Error(
          typeof failure.error === 'string' ? failure.error : 'Plugin secret access failed.'
        ),
        { code: typeof failure.code === 'string' ? failure.code : 'PLUGIN_SECRET_UNAVAILABLE' }
      )
    }

    return {
      get: async (key: string): Promise<string | null> => {
        const response = await transport.invoke(
          PluginEvents.storage.getSecret,
          { pluginName, key },
          createPluginContext()
        )
        if (response && typeof response === 'object') return throwSecretFailure(response)
        return typeof response === 'string' ? response : null
      },

      set: (key: string, value: string | null): Promise<{ success: boolean; error?: string }> =>
        transport.invoke(
          PluginEvents.storage.setSecret,
          { pluginName, key, value },
          createPluginContext()
        ) as Promise<{ success: boolean; error?: string }>,

      setMany: (
        entries: Array<{ key: string; value: string | null }>
      ): Promise<{ success: boolean; error?: string }> =>
        transport.invoke(
          PluginEvents.storage.setSecretBatch,
          { pluginName, entries },
          createPluginContext()
        ) as Promise<{ success: boolean; error?: string }>,

      delete: (key: string): Promise<{ success: boolean; error?: string }> =>
        transport.invoke(
          PluginEvents.storage.deleteSecret,
          { pluginName, key },
          createPluginContext()
        ) as Promise<{ success: boolean; error?: string }>,

      health: async (): Promise<SecureStoreHealthResponse> => {
        const response = await transport.invoke(
          PluginEvents.storage.getSecretHealth,
          undefined,
          createPluginContext()
        )
        if (!response || typeof response !== 'object' || !('backend' in response))
          return throwSecretFailure(response)
        return response as SecureStoreHealthResponse
      }
    }
  }

  private createRecommendSDK(pluginName: string): RecommendSDK {
    return {
      registerProvider: async (provider: RecommendProvider): Promise<() => Promise<void>> => {
        const engine = getPluginRecommendationApi()
        if (!engine) {
          throw new Error(`[Plugin ${pluginName}] RecommendationEngine is not available`)
        }
        const dispose = engine.registerPluginProvider(pluginName, provider)
        return async () => {
          dispose()
        }
      },
      unregisterProvider: async (providerId: string): Promise<boolean> => {
        const engine = getPluginRecommendationApi()
        if (!engine) {
          throw new Error(`[Plugin ${pluginName}] RecommendationEngine is not available`)
        }
        // Owner-scoped: this plugin may only remove a provider it registered under its own name.
        return engine.unregisterPluginProvider(pluginName, providerId)
      },
      weights: recommendWeights
    }
  }

  private createPluginsAPI(pluginName: string) {
    return {
      list: async (filters?: unknown) => {
        try {
          const manager = await this.resolvePluginManager()
          if (!manager) {
            return []
          }

          const resolvedFilters = (filters ?? {}) as {
            status?: number
            enabled?: boolean
            dev?: boolean
          }
          let plugins = Array.from(manager.plugins.values()) as TouchPlugin[]

          if (resolvedFilters.status !== undefined) {
            plugins = plugins.filter((plugin) => plugin.status === resolvedFilters.status)
          }
          if (resolvedFilters.enabled !== undefined) {
            const enabledNames = manager.enabledPlugins
            plugins = plugins.filter(
              (plugin) => enabledNames.has(plugin.name) === resolvedFilters.enabled
            )
          }
          if (resolvedFilters.dev !== undefined) {
            plugins = plugins.filter((plugin) => plugin.dev?.enable === resolvedFilters.dev)
          }

          return plugins.map((plugin) => plugin.toJSONObject())
        } catch (error) {
          pluginSystemLog.error(`[Plugin ${pluginName}] Failed to list plugins`, {
            error: toError(error)
          })
          return []
        }
      },

      get: async (name: string) => {
        try {
          if (!name) {
            return null
          }

          const manager = await this.resolvePluginManager()
          if (!manager) {
            return null
          }

          const plugin = manager.plugins.get(name) as TouchPlugin | undefined
          return plugin ? plugin.toJSONObject() : null
        } catch (error) {
          pluginSystemLog.error(`[Plugin ${pluginName}] Failed to get plugin ${name}`, {
            error: toError(error)
          })
          return null
        }
      },

      getStatus: async (name: string) => {
        try {
          if (!name) {
            return -1
          }

          const manager = await this.resolvePluginManager()
          if (!manager) {
            return -1
          }

          const plugin = manager.plugins.get(name)
          return plugin ? plugin.status : -1
        } catch (error) {
          pluginSystemLog.error(`[Plugin ${pluginName}] Failed to get plugin status for ${name}`, {
            error: toError(error)
          })
          throw error
        }
      }
    }
  }

  getFeatureUtil() {
    const pluginName = this.name
    const runtimeContext = this.getRuntimeContext('getFeatureUtil')
    const transport = this.resolveTransport()
    const mainWindowId = runtimeContext.mainWindowId
    if (typeof mainWindowId !== 'number') {
      throw new TypeError(`[Plugin ${pluginName}] Main window runtime is not initialized`)
    }

    const http = createPluginHttpClient()
    const storage = this.createPluginStorageAPI(pluginName)
    const clipboardUtil = createClipboardManager(
      createSafePluginClipboardApi(async (options) => {
        const result = (await transport.invoke(
          ClipboardEvents.copyAndPaste,
          { ...options, _sdkapi: this.sdkapi },
          this.getTransportInvokeContext(pluginName)
        )) as ClipboardActionResult
        if (result?.success) return true

        const error = new Error(result?.message || '自动粘贴失败') as Error & {
          code?: ClipboardActionResult['code']
          result?: ClipboardActionResult
        }
        error.code = result?.code
        error.result = result
        throw error
      })
    )
    const dialogUtil = createSafePluginDialogApi()
    const openUrl = createSafePluginOpenUrl(pluginName, this.logger)

    const onTransport = (
      eventName: string,
      shouldHandle: (context: { plugin?: { name?: string } } | undefined) => boolean,
      handler: (event: PluginStandardChannelData) => unknown
    ): (() => void) => {
      return transport.on(defineRawEvent(eventName), async (payload, context) => {
        if (!shouldHandle(context)) {
          return
        }

        const pluginContextName = context?.plugin?.name
        let replied = false
        let replyData: unknown
        const event: PluginStandardChannelData = {
          name: eventName,
          header: {
            status: 'request',
            type: CHANNEL_SOURCE_TRANSPORT,
            plugin: pluginContextName
          },
          code: CHANNEL_SUCCESS_CODE,
          data: payload as unknown,
          plugin: pluginContextName,
          reply: (_code, data) => {
            replied = true
            replyData = data
          }
        }

        const result = await handler(event)
        return replied ? replyData : result
      })
    }

    const channelBridge: IPluginChannelBridge = {
      sendToMain: (eventName, payload) =>
        transport.sendToWindow(mainWindowId, defineRawEvent(eventName), payload),
      sendToRenderer: (eventName, payload) =>
        transport.sendToPlugin(pluginName, defineRawEvent(eventName), payload),
      onMain: (eventName, handler) =>
        onTransport(eventName, (context) => !context?.plugin, handler),
      onRenderer: (eventName, handler) =>
        onTransport(eventName, (context) => context?.plugin?.name === pluginName, handler)
    }

    Object.defineProperty(channelBridge as unknown as Record<string, unknown>, 'raw', {
      configurable: true,
      enumerable: false,
      get() {
        throw createRemovedChannelError('channel.raw')
      }
    })

    const touchChannel = {
      send: async (eventName: string, payload?: unknown) => {
        return transport.invoke(
          defineRawEvent(eventName),
          payload,
          this.getTransportInvokeContext(pluginName)
        )
      },
      onMain: (eventName: string, handler: (data: unknown) => unknown) =>
        channelBridge.onMain(eventName, handler)
    }
    const pluginSdkChannel: PluginChannelClient = {
      regChannel: (eventName, callback) => channelBridge.onMain(eventName, callback),
      unRegChannel: () => false,
      send: touchChannel.send
    }
    const pluginSdkTransport = createPluginTuffTransport(pluginSdkChannel)
    const localization = createPluginLocalizationSDK(pluginSdkTransport, this.sdkapi)
    const screenshot = createPluginScreenshotSDK(pluginSdkTransport)
    const system = createPluginSystemSDK(pluginSdkTransport)
    const hasPluginPermission = (permissionId: string): boolean => {
      const permissionModule = getPermissionModule()
      if (!permissionModule) return false
      return permissionModule.getStore().hasPermission(pluginName, permissionId, this.sdkapi)
    }
    const permission = {
      check: async (permissionId: string) => hasPluginPermission(permissionId),
      request: async (permissionId: string) => hasPluginPermission(permissionId)
    }
    const pluginIntelligenceTransport: ITuffTransport = {
      ...pluginSdkTransport,
      // The cast stays: ITuffTransport['send'] is an intersection of two generic signatures and
      // no plain arrow satisfies it. But `as` applies to the finished function, so it never typed
      // the parameters on the way in -- annotating them explicitly is what removes the implicit
      // any without pretending the overload can be implemented directly (#548).
      send: ((event: TuffEvent<unknown, unknown>, payload: unknown, options?: SendOptions) =>
        pluginSdkTransport.send(
          event as never,
          withPluginSdkapiPayload(payload, this.sdkapi) as never,
          options
        )) as ITuffTransport['send'],
      stream: ((event, payload, options) =>
        pluginSdkTransport.stream(
          event,
          withPluginSdkapiPayload(payload, this.sdkapi) as never,
          options
        )) as ITuffTransport['stream']
    }
    const baseIntelligence = createIntelligenceClient(pluginIntelligenceTransport)
    const intelligence = createPluginIntelligenceFacade(() => baseIntelligence)
    const baseVoice = createVoiceSdk(pluginIntelligenceTransport)
    const voice = createPluginVoiceFacade(() => baseVoice)
    const quickOps = {
      capabilities: (): Promise<QuickOpsCapabilityGetResponse> =>
        transport.invoke(
          QuickOpsEvents.capabilities.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsCapabilityGetResponse>,
      sessions: (): Promise<QuickOpsSessionsGetResponse> =>
        transport.invoke(
          QuickOpsEvents.sessions.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsSessionsGetResponse>,
      auditRecent: (request?: QuickOpsAuditGetRequest): Promise<QuickOpsAuditGetResponse> =>
        transport.invoke(
          QuickOpsEvents.audit.get,
          request ?? {},
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsAuditGetResponse>,
      systemInfo: (): Promise<QuickOpsSystemInfoGetResponse> =>
        transport.invoke(
          QuickOpsEvents.systemInfo.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsSystemInfoGetResponse>,
      tuffDiagnostics: (): Promise<QuickOpsDiagnosticsGetResponse> =>
        transport.invoke(
          QuickOpsEvents.tuffDiagnostics.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDiagnosticsGetResponse>,
      diskSpace: (): Promise<QuickOpsDiskSpaceGetResponse> =>
        transport.invoke(
          QuickOpsEvents.diskSpace.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDiskSpaceGetResponse>,
      directoryUsage: (
        request?: QuickOpsDirectoryUsageGetRequest
      ): Promise<QuickOpsDirectoryUsageGetResponse> =>
        transport.invoke(
          QuickOpsEvents.directoryUsage.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDirectoryUsageGetResponse>,
      queryLocalIp: (): Promise<QuickOpsQueryLocalIpGetResponse> =>
        transport.invoke(
          QuickOpsEvents.queryLocalIp.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsQueryLocalIpGetResponse>,
      portStatus: (request: QuickOpsPortStatusGetRequest): Promise<QuickOpsPortStatusGetResponse> =>
        transport.invoke(
          QuickOpsEvents.portStatus.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsPortStatusGetResponse>,
      dnsQuery: (request: QuickOpsDnsQueryGetRequest): Promise<QuickOpsDnsQueryGetResponse> =>
        transport.invoke(
          QuickOpsEvents.dnsQuery.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDnsQueryGetResponse>,
      fileHash: (request: QuickOpsFileHashGetRequest): Promise<QuickOpsFileHashGetResponse> =>
        transport.invoke(
          QuickOpsEvents.fileHash.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsFileHashGetResponse>,
      fileBase64: (request: QuickOpsFileBase64GetRequest): Promise<QuickOpsFileBase64GetResponse> =>
        transport.invoke(
          QuickOpsEvents.fileBase64.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsFileBase64GetResponse>,
      recentDownload: (): Promise<QuickOpsRecentDownloadGetResponse> =>
        transport.invoke(
          QuickOpsEvents.recentDownload.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsRecentDownloadGetResponse>,
      commonDirectory: (
        request?: QuickOpsCommonDirectoryGetRequest
      ): Promise<QuickOpsCommonDirectoryGetResponse> =>
        transport.invoke(
          QuickOpsEvents.commonDirectory.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsCommonDirectoryGetResponse>,
      pathFormat: (request: QuickOpsPathFormatGetRequest): Promise<QuickOpsPathFormatGetResponse> =>
        transport.invoke(
          QuickOpsEvents.pathFormat.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsPathFormatGetResponse>,
      formatText: (request: QuickOpsFormatTextGetRequest): Promise<QuickOpsFormatTextGetResponse> =>
        transport.invoke(
          QuickOpsEvents.formatText.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsFormatTextGetResponse>,
      networkStatus: (): Promise<QuickOpsNetworkStatusGetResponse> =>
        transport.invoke(
          QuickOpsEvents.networkStatus.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsNetworkStatusGetResponse>,
      batteryStatus: (): Promise<QuickOpsBatteryStatusGetResponse> =>
        transport.invoke(
          QuickOpsEvents.batteryStatus.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsBatteryStatusGetResponse>,
      systemProxy: (): Promise<QuickOpsSystemProxyGetResponse> =>
        transport.invoke(
          QuickOpsEvents.systemProxy.get,
          undefined,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsSystemProxyGetResponse>,
      developerPreview: (
        request: QuickOpsDeveloperPreviewRequest
      ): Promise<QuickOpsDeveloperPreviewResponse> =>
        transport.invoke(
          QuickOpsEvents.developerPreview.get,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDeveloperPreviewResponse>,
      saveDeveloperPreview: (
        request: QuickOpsDeveloperPreviewSaveRequest
      ): Promise<QuickOpsDeveloperPreviewSaveResponse> =>
        transport.invoke(
          QuickOpsEvents.developerPreview.save,
          request,
          this.getTransportInvokeContext(pluginName)
        ) as Promise<QuickOpsDeveloperPreviewSaveResponse>
    }

    type BoxChannelHandler = (data: PluginStandardChannelData) => unknown
    const boxChannelHandlers = new Map<string, Map<BoxChannelHandler, () => void>>()

    const boxChannel: PluginChannelClient = {
      regChannel: (eventName, callback) => {
        const dispose = channelBridge.onMain(eventName, callback)
        let handlers = boxChannelHandlers.get(eventName)
        if (!handlers) {
          handlers = new Map()
          boxChannelHandlers.set(eventName, handlers)
        }
        handlers.set(callback, dispose)
        return () => {
          dispose()
          handlers?.delete(callback)
        }
      },
      unRegChannel: (eventName, callback) => {
        const disposer = boxChannelHandlers.get(eventName)?.get(callback)
        if (!disposer) return false
        disposer()
        boxChannelHandlers.get(eventName)?.delete(callback)
        return true
      },
      send: (eventName, arg) => channelBridge.sendToMain(eventName, arg)
    }

    const boxItemManager = getBoxItemManager()
    const businessFeatureHost = this.createBusinessFeatureBinding(
      this.getActivationIdentity(),
      true
    ).host

    /**
     * Process item icons - convert relative paths to absolute paths or dev server URLs
     */
    const processItemIcon = async (item: TuffItem): Promise<TuffItem> => {
      return this.processBusinessItemIcon(item)
    }

    const ensureBoxItemsActive = (method: string): boolean => {
      if (this.isRuntimeActive()) {
        return true
      }
      this.logger.warn(`[Feature SDK] Ignored boxItems.${method} because plugin is not active.`)
      return false
    }

    const pushBoxItems = async (items: TuffItem[], scope: BoxItemWriteScope): Promise<void> => {
      if (!ensureBoxItemsActive('pushItems')) return
      await businessFeatureHost.pushItems(
        scope,
        items as unknown as PluginBusinessItemDto[],
        new AbortController().signal
      )
    }

    const updateBoxItem = (
      id: string,
      updates: Partial<TuffItem>,
      scope: BoxItemWriteScope
    ): void => {
      if (!ensureBoxItemsActive('update')) return
      void businessFeatureHost.updateItem(
        scope,
        id,
        updates as unknown as PluginBusinessItemDto,
        new AbortController().signal
      )
    }

    // BoxItem SDK 工具对象
    const boxItems = {
      isSearchProviderEnabled: (providerId: string): boolean => {
        return this.isRootResultsProviderIdEnabled(providerId)
      },

      /**
       * 推送单个 item（创建或更新）
       * @param item - 要推送的 item
       */
      push: async (item: TuffItem) => {
        if (!ensureBoxItemsActive('push')) return
        if (!this.ensureRootResultsPermission('push')) return
        const processed = await processItemIcon(item)
        if (!ensureBoxItemsActive('push')) return
        if (!this.ensureRootResultsPermission('push')) return
        const enriched = this.enrichItemWithSource(processed)
        if (!this.ensureRootResultsProviderEnabled('push', enriched)) return
        boxItemManager.upsert(enriched)
      },

      /**
       * 批量推送 items
       * @param items - 要推送的 items 数组
       */
      pushItems: (items: TuffItem[]) => pushBoxItems(items, 'root-results'),

      /**
       * 更新指定 item 的部分字段
       * @param id - item id
       * @param updates - 要更新的字段
       */
      update: (id: string, updates: Partial<TuffItem>) =>
        updateBoxItem(id, updates, 'root-results'),

      /**
       * 删除指定 item
       * @param id - item id
       */
      remove: (id: string) => {
        if (!ensureBoxItemsActive('remove')) return
        boxItemManager.delete(id)
      },

      /**
       * 清空该插件的所有 items
       */
      clear: () => {
        boxItemManager.clear(this.name)
      },

      /**
       * 获取该插件的所有 items
       * @returns items 数组
       */
      getItems: (): TuffItem[] => {
        return boxItemManager.getBySource(this.name)
      }
    }

    const activeFeatureItems = {
      pushItems: (items: TuffItem[]) => pushBoxItems(items, 'active-feature'),
      update: (id: string, updates: Partial<TuffItem>) =>
        updateBoxItem(id, updates, 'active-feature'),
      remove: boxItems.remove,
      clear: boxItems.clear,
      getItems: boxItems.getItems
    }

    const powerSDK = this.createPowerSDK(pluginName, transport)
    const secretSDK = this.createSecretSDK(pluginName, transport)

    const recommendSDK = this.createRecommendSDK(pluginName)

    const featuresManager = {
      /**
       * Dynamically adds a feature to the plugin
       * @param feature - The feature definition to add
       * @returns True if the feature was successfully added, false otherwise
       */
      addFeature: (feature: IPluginFeature): boolean => {
        return this.addFeature(feature)
      },

      /**
       * Removes a feature from the plugin
       * @param featureId - The ID of the feature to remove
       * @returns True if the feature was successfully removed, false otherwise
       */
      removeFeature: (featureId: string): boolean => {
        return this.delFeature(featureId)
      },

      /**
       * Gets all features of the plugin
       * @returns Array of all plugin features
       */
      getFeatures: (): IPluginFeature[] => {
        return this.getFeatures()
      },

      /**
       * Gets a specific feature by its ID
       * @param featureId - The ID of the feature to retrieve
       * @returns The feature if found, null otherwise
       */
      getFeature: (featureId: string): IPluginFeature | null => {
        return this.getFeature(featureId)
      },

      /**
       * Sets the priority of a feature
       * @param featureId - The ID of the feature to update
       * @param priority - The new priority value (higher numbers = higher priority)
       * @returns True if the feature was found and updated, false otherwise
       */
      setPriority: (featureId: string, priority: number): boolean => {
        const feature = this.features.find((f) => f.id === featureId)
        if (feature) {
          feature.priority = priority
          return true
        }
        return false
      },

      /**
       * Gets the priority of a feature
       * @param featureId - The ID of the feature to query
       * @returns The priority value if found, null otherwise
       */
      getPriority: (featureId: string): number | null => {
        const feature = this.features.find((f) => f.id === featureId)
        return feature ? feature.priority : null
      },

      /**
       * Sorts features by priority (highest first)
       * @returns Array of features sorted by priority
       */
      getFeaturesByPriority: (): IPluginFeature[] => {
        return [...this.features].sort((a, b) => b.priority - a.priority)
      }
    }

    const pluginInfo = {
      /**
       * Gets comprehensive information about the current plugin
       * @returns Object containing all plugin information including name, version, description, status, features, and issues
       */
      getInfo: () => {
        return {
          name: this.name,
          displayName: this.displayName,
          version: this.version,
          desc: this.desc,
          localizedName: this.localizedName,
          localizedDescription: this.localizedDescription,
          readme: this.readme,
          dev: this.dev,
          status: this.status,
          platforms: this.platforms,
          pluginPath: this.pluginPath,
          features: this.features.map((f) => f.toJSONObject()),
          issues: this.issues
        }
      },

      /**
       * Gets the file system path of the plugin
       * @returns The absolute path to the plugin directory
       */
      getPath: () => {
        return this.pluginPath
      },

      /**
       * Gets the data directory path for the plugin
       * @returns The absolute path to the plugin's data directory
       */
      getDataPath: () => {
        return this.getDataPath()
      },

      /**
       * Gets the config directory path for the plugin
       * @returns The absolute path to the plugin's config directory
       */
      getConfigPath: () => {
        return this.getConfigPath()
      },

      /**
       * Gets the logs directory path for the plugin
       * @returns The absolute path to the plugin's logs directory
       */
      getLogsPath: () => {
        return this.getLogsPath()
      },

      /**
       * Gets the verify directory path for the plugin
       * @returns The absolute path to the plugin's verify directory
       */
      getVerifyPath: () => {
        return this.getVerifyPath()
      },

      /**
       * Gets the temp directory path for the plugin
       * @returns The absolute path to the plugin's temp directory
       */
      getTempPath: () => {
        return this.getTempPath()
      },

      /**
       * Gets the current status of the plugin
       * @returns The current plugin status (enabled, disabled, loading, etc.)
       */
      getStatus: () => {
        return this.status
      },

      /**
       * Gets the development configuration information
       * @returns Development settings including dev mode status and source address
       */
      getDevInfo: () => {
        return this.dev
      },

      /**
       * Gets the platform support information for the plugin
       * @returns Object containing platform compatibility information
       */
      getPlatforms: () => {
        return this.platforms
      }
    }

    const pluginsAPI = this.createPluginsAPI(pluginName)
    const divisionBoxSDK = createDivisionBoxSDK(channelBridge)
    const boxSDK = createBoxSDK(boxChannel)
    const featureSDK = createFeatureSDK(activeFeatureItems, channelBridge)
    const quickActionsSDK = createQuickActionsSDK(channelBridge, this.name, {
      sdkapi: this.sdkapi
    })
    const flow = createFlowSDK(touchChannel, pluginName)

    // 新版 API: 统一使用 plugin.* 前缀
    const pluginAPI = {
      ...pluginInfo,
      storage,
      secret: secretSDK,
      feature: featureSDK,
      box: boxSDK,
      divisionBox: divisionBoxSDK,
      meta: quickActionsSDK,
      quickActions: quickActionsSDK,
      quickOps,
      flow,
      intelligence,
      voice,
      screenshot,
      system,
      language: localization.language,
      lexicon: localization.lexicon,
      power: powerSDK,
      recommend: recommendSDK
    }

    return {
      dialog: dialogUtil,
      logger: this.logger,
      $event: this.getFeatureEventUtil(),
      openUrl,
      http,
      storage,
      secret: secretSDK,
      clipboard: clipboardUtil,
      channel: channelBridge,
      touchChannel,
      permission,
      intelligence,
      voice,
      screenshot,
      system,
      language: localization.language,
      lexicon: localization.lexicon,
      divisionBox: divisionBoxSDK,
      meta: quickActionsSDK,
      quickActions: quickActionsSDK,
      flow,
      quickOps,
      power: powerSDK,
      recommend: recommendSDK,
      // 新的 BoxItemSDK API
      boxItems,
      features: featuresManager,
      plugin: pluginAPI,
      plugins: pluginsAPI,
      TuffItemBuilder,
      URLSearchParams
    }
  }

  __preload__(): string | undefined {
    const preload = path.join(this.pluginPath, 'preload.js')

    return fse.existsSync(preload) ? preload : undefined
  }

  __index__(): string | undefined {
    const dev = this.dev && this.dev.enable

    if (dev) pluginSystemLog.debug(`[Plugin] Plugin is now dev-mode: ${this.name}`)

    return dev ? this.dev && this.dev.address : path.resolve(this.pluginPath, 'index.html')
  }

  __getInjections__(): PluginInjections {
    return {
      _: {
        indexPath: this.__index__(),
        preload: this.__preload__(),
        isWebviewInit: this.webViewInit
      },
      attrs: {},
      styles: `${getStyles()}`,
      js: ''
    }
  }

  /**
   * Get the feature life cycle object for the plugin
   * @returns The feature life cycle object for the plugin
   */
  getFeatureLifeCycle(): IFeatureLifeCycle | null {
    return this.pluginLifecycle
  }

  /**
   * Trigger the `onClose` lifecycle for the currently active CoreBox feature.
   *
   * Invoked when the user exits a plugin feature from the launcher. Runs both
   * the plugin-level lifecycle hook and any per-feature listeners. Errors are
   * routed through the standard runtime-error handler so a throwing `onClose`
   * cannot break the feature-exit flow.
   */
  async triggerFeatureExit(): Promise<void> {
    const feature = CoreBoxManager.getInstance().getCurrentFeature() ?? undefined
    if (!feature) return

    try {
      await this.pluginLifecycle?.onClose?.(snapshotLifecycleFeature(feature))
    } catch (error) {
      await this.handleRuntimeError('onClose', error)
    }

    try {
      this._featureEvent.get(feature.id)?.forEach((fn) => fn.onClose?.(feature))
    } catch (error) {
      void this.handleRuntimeError('onClose', error)
    }
  }

  // ==================== 存储相关方法 ====================

  getPluginFile(fileName: string): object {
    return this.resolveStorageFiles().getPluginFile(fileName)
  }

  savePluginFile(
    fileName: string,
    content: unknown,
    options?: { broadcast?: boolean }
  ): { success: boolean; error?: string } {
    return this.resolveStorageFiles().savePluginFile(fileName, content, options)
  }

  deletePluginFile(
    fileName: string,
    options?: { broadcast?: boolean }
  ): { success: boolean; error?: string } {
    return this.resolveStorageFiles().deletePluginFile(fileName, options)
  }

  listPluginFiles(): string[] {
    return this.resolveStorageFiles().listPluginFiles()
  }

  getStorageStats(): {
    totalSize: number
    fileCount: number
    dirCount: number
    maxSize: number
    usagePercent: number
  } {
    return this.resolveStorageFiles().getStorageStats()
  }

  getStorageTree(): StorageTreeNode[] {
    return this.resolveStorageFiles().getStorageTree()
  }

  getFileDetails(fileName: string): {
    name: string
    path: string
    size: number
    created: number
    modified: number
    type: string
    content?: unknown
    truncated?: boolean
  } | null {
    return this.resolveStorageFiles().getFileDetails(fileName)
  }

  clearStorage(): { success: boolean; error?: string } {
    return this.resolveStorageFiles().clearStorage()
  }

  getPluginConfig(): object {
    return this.resolveStorageFiles().getPluginConfig()
  }

  savePluginConfig(content: object): { success: boolean; error?: string } {
    return this.resolveStorageFiles().savePluginConfig(content)
  }
}
installPluginStorageSyncMethods(TouchPlugin.prototype)
