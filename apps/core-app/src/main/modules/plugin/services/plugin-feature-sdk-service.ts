import { clampBatteryPercent } from '@talex-touch/utils'
import { TuffItemBuilder, type RecommendProvider, type TuffItem } from '@talex-touch/utils/core-box'
import type { ITouchEvent } from '@talex-touch/utils/eventbus'
import type { LocalizedTextValue } from '@talex-touch/utils/i18n'
import { createIntelligenceClient } from '@talex-touch/utils/intelligence/client'
import type {
  IPlatform,
  IPluginDev,
  IPluginFeature,
  ITargetFeatureLifeCycle,
  IPluginManager,
  PluginIssue,
  PluginStatus
} from '@talex-touch/utils/plugin'
import type { PluginLogger } from '@talex-touch/utils/plugin/node'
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
  type IPluginChannelBridge,
  type RecommendSDK
} from '@talex-touch/utils/plugin/sdk'
import type {
  PluginChannelClient,
  PluginStandardChannelData
} from '@talex-touch/utils/plugin/sdk/channel-client'
import type { ITuffTransport, SendOptions, TuffEvent } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { AppEvents, ClipboardEvents, PluginEvents } from '@talex-touch/utils/transport/events'
import type {
  ClipboardActionResult,
  SecureStoreHealthResponse
} from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain, MainInvokeContext } from '@talex-touch/utils/transport/main'
import { createVoiceSdk } from '@talex-touch/utils/transport/sdk/domains/voice'
import {
  PluginStorageUpdatedEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import { deviceIdleService } from '../../../service/device-idle-service'
import { getBoxItemManager } from '../../box-tool/item-sdk'
import { getPluginRecommendationApi } from '../../box-tool/search-engine/recommendation/plugin-recommendation-api'
import { getPermissionModule } from '../../permission'
import type {
  PluginBusinessFeatureHost,
  PluginBusinessItemDto
} from '../host/plugin-business-capabilities'
import type { PluginFeature } from '../plugin-feature'
import { createPluginHttpClient } from '../plugin-http-client'
import {
  createRemovedChannelError,
  createSafePluginClipboardApi,
  createSafePluginDialogApi,
  createSafePluginOpenUrl,
  withPluginSdkapiPayload
} from '../plugin-safe-api'

type BoxItemWriteScope = 'root-results' | 'active-feature'

const CHANNEL_SOURCE_TRANSPORT = 'transport' as PluginStandardChannelData['header']['type']
const CHANNEL_SUCCESS_CODE = 200 as PluginStandardChannelData['code']

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export interface PluginSdkLogger {
  debug: (message: string, meta?: Record<string, unknown>) => void
  warn: (message: string, meta?: Record<string, unknown>) => void
  error: (message: string, meta?: Record<string, unknown>) => void
}

export interface PluginStorageApiHost {
  pluginName: string
  getPluginFile: (fileName: string) => object
  savePluginFile: (fileName: string, content: object) => { success: boolean; error?: string }
  deletePluginFile: (fileName: string) => { success: boolean; error?: string }
  listPluginFiles: () => string[]
}

export function createPluginStorageApi(host: PluginStorageApiHost) {
  return {
    getFile: (fileName: string) => host.getPluginFile(fileName),
    setFile: (fileName: string, content: object) => host.savePluginFile(fileName, content),
    deleteFile: (fileName: string) => host.deletePluginFile(fileName),
    listFiles: () => host.listPluginFiles(),
    onDidChange: (fileName: string, callback: (newConfig: unknown) => void) => {
      const handler = (event: ITouchEvent<TalexEvents>) => {
        const storageEvent = event as PluginStorageUpdatedEvent
        if (
          storageEvent.pluginName === host.pluginName &&
          (storageEvent.fileName === fileName || storageEvent.fileName === undefined)
        ) {
          const config = host.getPluginFile(fileName)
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

export interface PluginPowerSdkDeps {
  pluginName: string
  transport: ITuffTransportMain
  getInvokeContext: (pluginName: string) => MainInvokeContext
  log: PluginSdkLogger
  getBatteryThresholdSetting?: () => number
  pollIntervalMs?: number
}

export function createPluginPowerSdk(deps: PluginPowerSdkDeps) {
  const DEFAULT_LOW_POWER_THRESHOLD = 15
  const getDefaultLowPowerThreshold = () => {
    const configured = deps.getBatteryThresholdSetting
      ? deps.getBatteryThresholdSetting()
      : deviceIdleService.getSettings().blockBatteryBelowPercent
    return clampBatteryPercent(configured, DEFAULT_LOW_POWER_THRESHOLD)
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
      const battery = await deps.transport.invoke(
        AppEvents.fileIndex.batteryLevel,
        undefined,
        deps.getInvokeContext(deps.pluginName)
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
      deps.log.debug(`[Plugin ${deps.pluginName}] Failed to query low power status.`, {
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
      const intervalMs = deps.pollIntervalMs ?? 60_000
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
          deps.log.warn(`[Plugin ${deps.pluginName}] Low power listener callback failed.`, {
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

export interface PluginSecretSdkDeps {
  pluginName: string
  transport: ITuffTransportMain
  getInvokeContext: (pluginName: string) => MainInvokeContext
}

export function createPluginSecretSdk(deps: PluginSecretSdkDeps) {
  const { pluginName, transport } = deps
  const createPluginContext = () => deps.getInvokeContext(pluginName)
  const throwSecretFailure = (response: unknown): never => {
    const failure =
      response && typeof response === 'object'
        ? (response as { code?: unknown; error?: unknown })
        : {}
    throw Object.assign(
      new Error(typeof failure.error === 'string' ? failure.error : 'Plugin secret access failed.'),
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

export function createPluginRecommendSdk(
  pluginName: string,
  resolveRecommendationApi = getPluginRecommendationApi
): RecommendSDK {
  return {
    registerProvider: async (provider: RecommendProvider): Promise<() => Promise<void>> => {
      const engine = resolveRecommendationApi()
      if (!engine) {
        throw new Error(`[Plugin ${pluginName}] RecommendationEngine is not available`)
      }
      const dispose = engine.registerPluginProvider(pluginName, provider)
      return async () => {
        dispose()
      }
    },
    unregisterProvider: async (providerId: string): Promise<boolean> => {
      const engine = resolveRecommendationApi()
      if (!engine) {
        throw new Error(`[Plugin ${pluginName}] RecommendationEngine is not available`)
      }
      // Owner-scoped: this plugin may only remove a provider it registered under its own name.
      return engine.unregisterPluginProvider(pluginName, providerId)
    },
    weights: recommendWeights
  }
}

export interface PluginRegistryApiDeps {
  pluginName: string
  resolvePluginManager: () => Promise<IPluginManager | undefined>
  log: PluginSdkLogger
}

export function createPluginRegistryApi(deps: PluginRegistryApiDeps) {
  return {
    list: async (filters?: unknown) => {
      try {
        const manager = await deps.resolvePluginManager()
        if (!manager) {
          return []
        }

        const resolvedFilters = (filters ?? {}) as {
          status?: number
          enabled?: boolean
          dev?: boolean
        }
        let plugins = Array.from(manager.plugins.values())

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

        return plugins.map((plugin) =>
          (plugin as unknown as { toJSONObject: () => Record<string, unknown> }).toJSONObject()
        )
      } catch (error) {
        deps.log.error(`[Plugin ${deps.pluginName}] Failed to list plugins`, {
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

        const manager = await deps.resolvePluginManager()
        if (!manager) {
          return null
        }

        const plugin = manager.plugins.get(name)
        return plugin
          ? (plugin as unknown as { toJSONObject: () => Record<string, unknown> }).toJSONObject()
          : null
      } catch (error) {
        deps.log.error(`[Plugin ${deps.pluginName}] Failed to get plugin ${name}`, {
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

        const manager = await deps.resolvePluginManager()
        if (!manager) {
          return -1
        }

        const plugin = manager.plugins.get(name)
        return plugin ? plugin.status : -1
      } catch (error) {
        deps.log.error(`[Plugin ${deps.pluginName}] Failed to get plugin status for ${name}`, {
          error: toError(error)
        })
        throw error
      }
    }
  }
}

export interface PluginFeatureUtilAssemblyDeps<TQuickOps> {
  pluginName: string
  mainWindowId: number
  transport: ITuffTransportMain
  sdkapi?: number
  logger: PluginLogger
  systemLog: PluginSdkLogger
  quickOps: TQuickOps
  featureEventUtil: {
    onFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => void
    offFeatureLifeCycle: (id: string, callback: ITargetFeatureLifeCycle) => void
  }
  getTransportInvokeContext: (pluginName?: string) => MainInvokeContext
  storageHost: PluginStorageApiHost
  resolvePluginManager: () => Promise<IPluginManager | undefined>
  businessFeatureHost: PluginBusinessFeatureHost
  processItemIcon: (item: TuffItem) => Promise<TuffItem>
  isRuntimeActive: () => boolean
  ensureRootResultsPermission: (action: string) => boolean
  isRootResultsProviderIdEnabled: (providerId: string) => boolean
  enrichItemWithSource: (item: TuffItem) => TuffItem
  ensureRootResultsProviderEnabled: (action: string, item: TuffItem) => boolean
  features: {
    list: () => PluginFeature[]
    addFeature: (feature: IPluginFeature) => boolean
    delFeature: (featureId: string) => boolean
    getFeatures: () => IPluginFeature[]
    getFeature: (featureId: string) => IPluginFeature | null
  }
  info: {
    getDisplayName: () => string | undefined
    getVersion: () => string
    getDesc: () => string
    getLocalizedName: () => LocalizedTextValue | undefined
    getLocalizedDescription: () => LocalizedTextValue | undefined
    getReadme: () => string
    getDev: () => IPluginDev
    getStatus: () => PluginStatus
    getPlatforms: () => IPlatform
    getPluginPath: () => string
    getIssues: () => PluginIssue[]
    getDataPath: () => string
    getConfigPath: () => string
    getLogsPath: () => string
    getVerifyPath: () => string
    getTempPath: () => string
  }
}

export function assemblePluginFeatureUtil<TQuickOps>(
  deps: PluginFeatureUtilAssemblyDeps<TQuickOps>
) {
  const { pluginName, mainWindowId, transport, quickOps } = deps
  const http = createPluginHttpClient()
  const storage = createPluginStorageApi(deps.storageHost)
  const clipboardUtil = createClipboardManager(
    createSafePluginClipboardApi(async (options) => {
      const result = (await transport.invoke(
        ClipboardEvents.copyAndPaste,
        { ...options, _sdkapi: deps.sdkapi },
        deps.getTransportInvokeContext(pluginName)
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
  const openUrl = createSafePluginOpenUrl(pluginName, deps.logger)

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
    onMain: (eventName, handler) => onTransport(eventName, (context) => !context?.plugin, handler),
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
        deps.getTransportInvokeContext(pluginName)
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
  const localization = createPluginLocalizationSDK(pluginSdkTransport, deps.sdkapi)
  const screenshot = createPluginScreenshotSDK(pluginSdkTransport)
  const system = createPluginSystemSDK(pluginSdkTransport)
  const hasPluginPermission = (permissionId: string): boolean => {
    const permissionModule = getPermissionModule()
    if (!permissionModule) return false
    return permissionModule.getStore().hasPermission(pluginName, permissionId, deps.sdkapi)
  }
  const permission = {
    check: async (permissionId: string) => hasPluginPermission(permissionId),
    request: async (permissionId: string) => hasPluginPermission(permissionId)
  }
  const pluginIntelligenceTransport: ITuffTransport = {
    ...pluginSdkTransport,
    send: ((event: TuffEvent<unknown, unknown>, payload: unknown, options?: SendOptions) =>
      pluginSdkTransport.send(
        event as never,
        withPluginSdkapiPayload(payload, deps.sdkapi) as never,
        options
      )) as ITuffTransport['send'],
    stream: ((event, payload, options) =>
      pluginSdkTransport.stream(
        event,
        withPluginSdkapiPayload(payload, deps.sdkapi) as never,
        options
      )) as ITuffTransport['stream']
  }
  const baseIntelligence = createIntelligenceClient(pluginIntelligenceTransport)
  const intelligence = createPluginIntelligenceFacade(() => baseIntelligence)
  const baseVoice = createVoiceSdk(pluginIntelligenceTransport)
  const voice = createPluginVoiceFacade(() => baseVoice)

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

  const ensureBoxItemsActive = (method: string): boolean => {
    if (deps.isRuntimeActive()) {
      return true
    }
    deps.logger.warn(`[Feature SDK] Ignored boxItems.${method} because plugin is not active.`)
    return false
  }

  const pushBoxItems = async (items: TuffItem[], scope: BoxItemWriteScope): Promise<void> => {
    if (!ensureBoxItemsActive('pushItems')) return
    await deps.businessFeatureHost.pushItems(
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
    void deps.businessFeatureHost.updateItem(
      scope,
      id,
      updates as unknown as PluginBusinessItemDto,
      new AbortController().signal
    )
  }

  const boxItems = {
    isSearchProviderEnabled: (providerId: string): boolean => {
      return deps.isRootResultsProviderIdEnabled(providerId)
    },

    push: async (item: TuffItem) => {
      if (!ensureBoxItemsActive('push')) return
      if (!deps.ensureRootResultsPermission('push')) return
      const processed = await deps.processItemIcon(item)
      if (!ensureBoxItemsActive('push')) return
      if (!deps.ensureRootResultsPermission('push')) return
      const enriched = deps.enrichItemWithSource(processed)
      if (!deps.ensureRootResultsProviderEnabled('push', enriched)) return
      boxItemManager.upsert(enriched)
    },

    pushItems: (items: TuffItem[]) => pushBoxItems(items, 'root-results'),

    update: (id: string, updates: Partial<TuffItem>) => updateBoxItem(id, updates, 'root-results'),

    remove: (id: string) => {
      if (!ensureBoxItemsActive('remove')) return
      boxItemManager.delete(id)
    },

    clear: () => {
      boxItemManager.clear(pluginName)
    },

    getItems: (): TuffItem[] => {
      return boxItemManager.getBySource(pluginName)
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

  const powerSDK = createPluginPowerSdk({
    pluginName,
    transport,
    getInvokeContext: (name) => deps.getTransportInvokeContext(name),
    log: deps.systemLog
  })
  const secretSDK = createPluginSecretSdk({
    pluginName,
    transport,
    getInvokeContext: (name) => deps.getTransportInvokeContext(name)
  })
  const recommendSDK = createPluginRecommendSdk(pluginName)

  const featuresManager = {
    addFeature: (feature: IPluginFeature): boolean => deps.features.addFeature(feature),
    removeFeature: (featureId: string): boolean => deps.features.delFeature(featureId),
    getFeatures: (): IPluginFeature[] => deps.features.getFeatures(),
    getFeature: (featureId: string): IPluginFeature | null => deps.features.getFeature(featureId),
    setPriority: (featureId: string, priority: number): boolean => {
      const feature = deps.features.list().find((f) => f.id === featureId)
      if (feature) {
        feature.priority = priority
        return true
      }
      return false
    },
    getPriority: (featureId: string): number | null => {
      const feature = deps.features.list().find((f) => f.id === featureId)
      return feature ? feature.priority : null
    },
    getFeaturesByPriority: (): IPluginFeature[] => {
      return [...deps.features.list()].sort((a, b) => b.priority - a.priority)
    }
  }

  const pluginInfo = {
    getInfo: () => ({
      name: pluginName,
      displayName: deps.info.getDisplayName(),
      version: deps.info.getVersion(),
      desc: deps.info.getDesc(),
      localizedName: deps.info.getLocalizedName(),
      localizedDescription: deps.info.getLocalizedDescription(),
      readme: deps.info.getReadme(),
      dev: deps.info.getDev(),
      status: deps.info.getStatus(),
      platforms: deps.info.getPlatforms(),
      pluginPath: deps.info.getPluginPath(),
      features: deps.features.list().map((f) => f.toJSONObject()),
      issues: deps.info.getIssues()
    }),
    getPath: () => deps.info.getPluginPath(),
    getDataPath: () => deps.info.getDataPath(),
    getConfigPath: () => deps.info.getConfigPath(),
    getLogsPath: () => deps.info.getLogsPath(),
    getVerifyPath: () => deps.info.getVerifyPath(),
    getTempPath: () => deps.info.getTempPath(),
    getStatus: () => deps.info.getStatus(),
    getDevInfo: () => deps.info.getDev(),
    getPlatforms: () => deps.info.getPlatforms()
  }

  const pluginsAPI = createPluginRegistryApi({
    pluginName,
    resolvePluginManager: deps.resolvePluginManager,
    log: deps.systemLog
  })
  const divisionBoxSDK = createDivisionBoxSDK(channelBridge)
  const boxSDK = createBoxSDK(boxChannel)
  const featureSDK = createFeatureSDK(activeFeatureItems, channelBridge)
  const quickActionsSDK = createQuickActionsSDK(channelBridge, pluginName, {
    sdkapi: deps.sdkapi
  })
  const flow = createFlowSDK(touchChannel, pluginName)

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
    logger: deps.logger,
    $event: deps.featureEventUtil,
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
    boxItems,
    features: featuresManager,
    plugin: pluginAPI,
    plugins: pluginsAPI,
    TuffItemBuilder,
    URLSearchParams
  }
}
