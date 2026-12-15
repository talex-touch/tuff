import type { ITuffIcon, TuffQuery } from '@talex-touch/utils'
import type { TuffItem } from '@talex-touch/utils/core-box'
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
import type { IndexedSourceDescriptor, SearchProviderDescriptor } from '@talex-touch/utils/search'
import type {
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
  QuickOpsSystemProxyGetResponse
} from '@talex-touch/utils/transport/events/types'
import type {
  ITuffTransportMain,
  MainInvokeContext,
  PluginActivationIdentity
} from '@talex-touch/utils/transport/main'
import type { TouchWindow } from '../../core/touch-window'
import type {
  PluginBusinessDto,
  PluginBusinessFeatureHost,
  PluginBusinessRuntimeInfoDto
} from './host/plugin-business-capabilities'
import type { PluginRuntimeService, PluginRuntimeSnapshot } from './host/plugin-runtime-service'
import type { TouchPluginRuntimeCapabilities } from './plugin-runtime-capabilities'
import type { PluginInjections } from './runtime/plugin-injections'
import type { PluginPreludeManifestContract } from './runtime/plugin-prelude-resolver'
import { installPluginStorageSyncMethods } from './plugin-storage-sync'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { PluginLogger, PluginLoggerManager } from '@talex-touch/utils/plugin/node'
import { isSearchProviderEnabledByConfig } from '@talex-touch/utils/search'

import { PluginEvents, QuickOpsEvents } from '@talex-touch/utils/transport/events'
import { app } from 'electron'
import fse from 'fs-extra'
import { PluginLogAppendEvent, TalexEvents, touchEventBus } from '../../core/eventbus/touch-event'
import { TuffIconImpl } from '../../core/tuff-icon'
import { t as translate } from '../../utils/i18n-helper'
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
import { isPromiseLike, PluginFeature, snapshotLifecycleFeature } from './plugin-feature'
import { validatePluginFeatureAdmission } from './plugin-feature-admission'
import { announcePluginStatus } from './plugin-status-notice'
import {
  bundlePluginPreludeFromContent,
  bundlePluginPreludeFromFile
} from './runtime/plugin-prelude-compiler'
import { resolvePluginPrelude } from './runtime/plugin-prelude-resolver'
import { PluginViewLoader } from './view/plugin-view-loader'
import { widgetManager } from './widget/widget-manager'
import {
  buildPluginRuntimeSnapshot,
  PluginActivationCapabilityManager
} from './services/plugin-activation-capability-service'
import {
  isContainedPluginFileIcon,
  PluginBusinessFeatureRegistry,
  processPluginBusinessItemIcon
} from './services/plugin-business-feature-service'
import { assemblePluginFeatureUtil } from './services/plugin-feature-sdk-service'
import {
  PLUGIN_CONFIG_MAX_FILES,
  PLUGIN_CONFIG_MAX_SIZE,
  PluginStorageFileService,
  type PluginStorageRoot,
  type StorageTreeNode
} from './services/plugin-storage-file-service'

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
  private readonly activationCapabilities = new PluginActivationCapabilityManager({
    getPluginName: () => this.name,
    getSdkApi: () => this.sdkapi,
    getDeclaredPermissions: () => this.declaredPermissions,
    getActivationIdentity: () => this.getActivationIdentity(),
    getCapabilities: () => TouchPlugin._capabilities
  })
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
  private businessFeatureRegistry: PluginBusinessFeatureRegistry | null = null

  private resolveBusinessFeatureRegistry(): PluginBusinessFeatureRegistry {
    if (!this.businessFeatureRegistry) {
      const self = this
      this.businessFeatureRegistry = new PluginBusinessFeatureRegistry({
        get name() {
          return self.name
        },
        get version() {
          return self.version
        },
        get pluginPath() {
          return self.pluginPath
        },
        get dev() {
          return self.dev
        },
        get status() {
          return self.status
        },
        get searchProviders() {
          return self.searchProviders
        },
        matchesActivation: (activation) => this.matchesActivation(activation),
        enrichItemWithSource: (item, scope) => this.enrichItemWithSource(item, scope),
        ensureRootResultsPermission: (action) => this.ensureRootResultsPermission(action),
        isRootResultsProviderEnabled: (item) => this.isRootResultsProviderEnabled(item),
        ensureRootResultsProviderEnabled: (action, item) =>
          this.ensureRootResultsProviderEnabled(action, item)
      })
    }
    return this.businessFeatureRegistry
  }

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
      readme: this.readme,
      version: this.version,
      desc: this.desc,
      category: this.category,
      meta: this.meta,
      build: this.build,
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

    return this.features.push(pluginFeature) >= 0
  }

  delFeature(featureId: string): boolean {
    const featureIndex = this.features.findIndex((feature) => feature.id === featureId)
    if (featureIndex < 0) return false

    this.features.splice(featureIndex, 1)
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

    if (this.featureControllers.has(feature.id)) {
      this.featureControllers.get(feature.id)?.abort()
    }

    const controller = new AbortController()
    this.featureControllers.set(feature.id, controller)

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
        await this.activationCapabilities.batchRenameFilesystem?.approveLifecycleFileInputs(query)
        const lifecycleQuery =
          (await this.activationCapabilities.classicUtilityBundle?.imageTools?.prepareLifecycleQuery(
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
  }

  async triggerInputChanged(feature: IPluginFeature, query: TuffQuery | undefined): Promise<void> {
    this._runtimeStats.requestCount += 1
    this._runtimeStats.lastActiveAt = Date.now()
    this.markActive()

    this.featureControllers.get(feature.id)?.abort()
    const controller = new AbortController()
    this.featureControllers.set(feature.id, controller)

    try {
      await this.activationCapabilities.batchRenameFilesystem?.approveLifecycleFileInputs(query)
      const lifecycleQuery =
        (await this.activationCapabilities.classicUtilityBundle?.imageTools?.prepareLifecycleQuery(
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

    if (controller.signal.aborted || this.featureControllers.get(feature.id) !== controller) return
    try {
      this._featureEvent.get(feature.id)?.forEach((fn) => fn.onInputChanged?.(query?.text ?? ''))
    } catch (error) {
      await this.handleRuntimeError('onInputChanged', error)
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
    return buildPluginRuntimeSnapshot({
      name: this.name,
      displayName: this.displayName,
      localizedName: this.localizedName,
      localizedDescription: this.localizedDescription,
      version: this.version,
      desc: this.desc,
      category: this.category,
      icon: this.icon,
      platforms: this.platforms,
      sdkapi: this.sdkapi,
      declaredPermissions: this.declaredPermissions,
      features: this.features
    })
  }

  createBusinessFeatureHost(activation: PluginActivationIdentity): PluginBusinessFeatureHost {
    return this.resolveBusinessFeatureRegistry().getOrCreateHost(activation)
  }

  async cleanupBusinessItems(
    activation: PluginActivationIdentity,
    _ids: readonly string[]
  ): Promise<void> {
    await this.resolveBusinessFeatureRegistry().cleanup(activation)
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
      !isContainedPluginFileIcon(this.pluginPath, feature.icon.value, normalized.icon)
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

  private closeRetainedActivationResources(): Promise<boolean> {
    return this.activationCapabilities.closeRetainedResources()
  }

  async enable(): Promise<boolean> {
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

    this.status = PluginStatus.LOADING
    this.logger.info('[Lifecycle] enable start')
    this.issues = this.issues.filter((issue) => {
      if (issue.code && TRANSIENT_ISSUE_CODES.has(issue.code)) return false
      return !(issue.source && issue.source.startsWith('runtime:'))
    })
    this._runtimeStats.errorCount = 0
    this._runtimeStats.errorTimestamps = []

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
      const {
        definitions: activationCapabilityDefinitions,
        closeResources: closeActivationResources
      } = this.activationCapabilities.activate(currentActivation)
      const runtimeActivation = await activeRuntime.startActivation({
        activation: currentActivation,
        scriptContent,
        snapshot: this.createRuntimeSnapshot(),
        ...(activationCapabilityDefinitions.length > 0
          ? { capabilityDefinitions: activationCapabilityDefinitions }
          : {}),
        ...(closeActivationResources ? { closeResources: closeActivationResources } : {}),
        onCrash: (diagnostic) => this.handleRuntimeCrash(currentActivation, diagnostic)
      })

      if (this.status !== PluginStatus.LOADING || !this.matchesActivation(currentActivation)) {
        await activeRuntime.stopActivation(currentActivation, { runDestroy: true })
        throw Object.assign(new Error('PLUGIN_RUNTIME_ACTIVATION_STALE'), {
          code: 'PLUGIN_RUNTIME_ACTIVATION_STALE'
        })
      }

      this.pluginLifecycle = runtimeActivation.lifecycle as unknown as IFeatureLifeCycle
      const now = Date.now()
      this._runtimeStats.startedAt = now
      this._runtimeStats.requestCount = 0
      this._runtimeStats.lastActiveAt = now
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
    } catch (error) {
      if (activation) {
        this.revokeActivationAuthority(activation)
        try {
          await runtimeService?.stopActivation(activation, { runDestroy: false })
        } catch {
          // The failed activation remains failed even if final cleanup already completed.
        }
      }
      this.pluginLifecycle = null
      await this.closeRetainedActivationResources()
      this._runtimeStats.startedAt = 0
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

  private async resolvePluginManager() {
    const { pluginModule } = await import('./plugin-module')
    return pluginModule.pluginManager
  }

  getFeatureUtil() {
    const pluginName = this.name
    const runtimeContext = this.getRuntimeContext('getFeatureUtil')
    const transport = this.resolveTransport()
    const mainWindowId = runtimeContext.mainWindowId
    if (typeof mainWindowId !== 'number') {
      throw new TypeError(`[Plugin ${pluginName}] Main window runtime is not initialized`)
    }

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

    const businessFeatureHost = this.resolveBusinessFeatureRegistry().createBinding(
      this.getActivationIdentity(),
      true
    ).host

    return assemblePluginFeatureUtil({
      pluginName,
      mainWindowId,
      transport,
      sdkapi: this.sdkapi,
      logger: this.logger,
      systemLog: pluginSystemLog,
      quickOps,
      featureEventUtil: this.getFeatureEventUtil(),
      getTransportInvokeContext: (name) => this.getTransportInvokeContext(name),
      storageHost: {
        pluginName,
        getPluginFile: (fileName) => this.getPluginFile(fileName),
        savePluginFile: (fileName, content) => this.savePluginFile(fileName, content),
        deletePluginFile: (fileName) => this.deletePluginFile(fileName),
        listPluginFiles: () => this.listPluginFiles()
      },
      resolvePluginManager: () => this.resolvePluginManager(),
      businessFeatureHost,
      processItemIcon: (item) => processPluginBusinessItemIcon(this.pluginPath, this.dev, item),
      isRuntimeActive: () => this.isRuntimeActive(),
      ensureRootResultsPermission: (action) => this.ensureRootResultsPermission(action),
      isRootResultsProviderIdEnabled: (providerId) =>
        this.isRootResultsProviderIdEnabled(providerId),
      enrichItemWithSource: (item) => this.enrichItemWithSource(item),
      ensureRootResultsProviderEnabled: (action, item) =>
        this.ensureRootResultsProviderEnabled(action, item),
      features: {
        list: () => this.features,
        addFeature: (feature) => this.addFeature(feature),
        delFeature: (featureId) => this.delFeature(featureId),
        getFeatures: () => this.getFeatures(),
        getFeature: (featureId) => this.getFeature(featureId)
      },
      info: {
        getDisplayName: () => this.displayName,
        getVersion: () => this.version,
        getDesc: () => this.desc,
        getLocalizedName: () => this.localizedName,
        getLocalizedDescription: () => this.localizedDescription,
        getReadme: () => this.readme,
        getDev: () => this.dev,
        getStatus: () => this.status,
        getPlatforms: () => this.platforms,
        getPluginPath: () => this.pluginPath,
        getIssues: () => this.issues,
        getDataPath: () => this.getDataPath(),
        getConfigPath: () => this.getConfigPath(),
        getLogsPath: () => this.getLogsPath(),
        getVerifyPath: () => this.getVerifyPath(),
        getTempPath: () => this.getTempPath()
      }
    })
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
