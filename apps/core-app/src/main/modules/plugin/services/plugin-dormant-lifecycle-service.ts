import { normalizeLocale } from '@talex-touch/utils/i18n'
import {
  PluginStatus,
  type IPluginFeature,
  type IPluginManager,
  type ITouchPlugin,
  type PluginInstallConfirmResponse
} from '@talex-touch/utils/plugin'
import type { PluginInstallRequest } from '@talex-touch/utils/plugin/providers'
import { CoreBoxEvents, PluginEvents, StoreEvents } from '@talex-touch/utils/transport/events'
import type { PluginInstallSourceResponse } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { DbUtils } from '../../../db/utils'
import { triggerUpdateCheck } from '../../../service/store-api.service'
import { performStoreHttpRequest } from '../../../service/store-http.service'
import { getLocale } from '../../../utils/i18n-helper'
import type { PluginInstallQueue } from '../install-queue'
import { PLUGIN_IDLE_HIBERNATION_MS, TouchPlugin } from '../plugin'
import { PluginManifestIndex } from '../plugin-manifest-index'

type CachedManifestEntry = ReturnType<PluginManifestIndex['getValidEntry']>
import { applyLoadedPluginPreflightState } from '../plugin-preflight-helper'
import { inspectPluginRuntimeDrift } from '../runtime/plugin-runtime-repair'
import { isRecord, precompilePluginWidgets, warnUnusedWidgets } from './plugin-host-support-service'

const DYNAMIC_FEATURES_CACHE_KEY = 'plugin_dynamic_features_cache'
const IDLE_HIBERNATION_CHECK_INTERVAL_MS = 60_000

export interface PluginDormantLifecycleLogger {
  info: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface PluginDormantLifecycleDeps {
  pluginPath: string
  dbUtils: Pick<DbUtils, 'getPluginData' | 'setPluginData'>
  plugins: Map<string, ITouchPlugin>
  enabledPlugins: Set<string>
  getActivePluginName: () => string
  enablePlugin: (
    pluginName: string,
    skipPermissionCheck?: boolean,
    options?: {
      lazy?: boolean
      persist?: boolean
      cachedDynamicFeatures?: readonly IPluginFeature[]
    }
  ) => Promise<boolean>
  persistEnabledPlugins: () => Promise<void>
  pluginTag: (name: string) => string
  log: PluginDormantLifecycleLogger
}

export async function inspectRuntimeDriftWithManifestCache(
  manifestIndex: PluginManifestIndex,
  pluginName: string,
  currentPluginPath: string
): Promise<{
  cachedIndexEntry: CachedManifestEntry
  runtimeDrift: Awaited<ReturnType<typeof inspectPluginRuntimeDrift>>
}> {
  const cachedIndexEntry = manifestIndex.getValidEntry(pluginName, currentPluginPath)
  const runtimeDrift = cachedIndexEntry?.runtimeDriftHealthy
    ? { status: 'healthy' as const, driftReasons: [] as string[], targetDir: currentPluginPath }
    : await inspectPluginRuntimeDrift({ pluginDir: currentPluginPath })
  return { cachedIndexEntry, runtimeDrift }
}

export function recordLoadedPluginInManifestIndex(params: {
  manifestIndex: PluginManifestIndex
  cachedIndexEntry: CachedManifestEntry
  touchPlugin: TouchPlugin
  loadedManifest?: unknown
  folderName: string
  pluginDir: string
  runtimeDriftHealthy: boolean
}): void {
  if (params.cachedIndexEntry || params.touchPlugin.status === PluginStatus.LOAD_FAILED) return
  if (!params.loadedManifest) return
  params.manifestIndex.recordPlugin({
    folderName: params.folderName,
    pluginDir: params.pluginDir,
    manifest: params.loadedManifest as Record<string, unknown>,
    plugin: params.touchPlugin,
    runtimeDriftHealthy: params.runtimeDriftHealthy
  })
}

export async function finalizeLoadedTouchPluginPreflight(params: {
  touchPlugin: TouchPlugin
  pluginName: string
  pluginNameIndex: Map<string, string>
  loadingShell: TouchPlugin
  pluginTag: (name: string) => string
  logError: (...args: unknown[]) => void
}): Promise<void> {
  const { touchPlugin, pluginName, pluginNameIndex } = params
  const normalizedName = (touchPlugin.name || pluginName).trim()
  const existingFolderForName = pluginNameIndex.get(normalizedName)
  if (existingFolderForName && existingFolderForName !== pluginName) {
    params.logError(
      'Duplicate plugin name detected, loading blocked.',
      params.pluginTag(pluginName),
      '| manifestName:',
      normalizedName,
      '| existingFolder:',
      existingFolderForName
    )
    touchPlugin.issues.push({
      type: 'error',
      message: `Duplicate plugin '${normalizedName}' detected, already loaded in directory '${existingFolderForName}'. Please remove the duplicate plugin or modify the name and try again.`,
      source: 'manifest.json',
      code: 'DUPLICATE_PLUGIN_NAME',
      suggestion: `Ensure plugin names are unique across all plugins. Directory '${existingFolderForName}' currently uses this name.`,
      timestamp: Date.now()
    })
    touchPlugin.status = PluginStatus.LOAD_FAILED
  } else {
    pluginNameIndex.set(normalizedName, pluginName)
  }

  applyLoadedPluginPreflightState(touchPlugin)
  if (touchPlugin.status === PluginStatus.LOAD_FAILED) {
    touchPlugin.logger.error('[Lifecycle] load failed')
    touchPlugin.issues
      .filter((issue) => issue.type === 'error')
      .forEach((issue) => {
        touchPlugin.logger.error(`[Issue] ${issue.code ?? 'ERROR'}: ${issue.message}`, issue)
      })
  } else {
    touchPlugin.logger.info(`[Lifecycle] loaded (${touchPlugin.features.length} features)`)
    await precompilePluginWidgets(touchPlugin)
    await warnUnusedWidgets(touchPlugin)
  }

  try {
    void params.loadingShell.logger
      .getManager()
      .destroy()
      .catch(() => undefined)
  } catch {
    // Best-effort cleanup of transient loading shell logger
  }
}

export function registerCorePluginInstallAndStoreTransportHandlers(params: {
  transport: ITuffTransportMain
  manager: IPluginManager
  installQueue?: PluginInstallQueue
}): Array<() => void> {
  const { transport, manager, installQueue } = params
  return [
    transport.on(StoreEvents.api.httpRequest, async (request) => performStoreHttpRequest(request)),
    transport.on(StoreEvents.api.checkUpdates, async () => {
      const updates = await triggerUpdateCheck()
      return { updates, checkedAt: new Date().toISOString() }
    }),
    transport.on(
      PluginEvents.install.source,
      async (data): Promise<PluginInstallSourceResponse> => {
        if (!installQueue) {
          return { status: 'error', error: 'Install queue is not ready' }
        }
        if (!isRecord(data) || typeof data.source !== 'string') {
          return { status: 'error', error: 'Invalid install request' }
        }
        const request: PluginInstallRequest = {
          source: data.source,
          hintType: data.hintType as PluginInstallRequest['hintType'],
          metadata: isRecord(data.metadata) ? data.metadata : undefined,
          clientMetadata: isRecord(data.clientMetadata) ? data.clientMetadata : undefined
        }
        return await installQueue.enqueue(request)
      }
    ),
    transport.on(PluginEvents.install.confirmResponse, async (response) => {
      if (!installQueue) return
      installQueue.handleConfirmResponse(response as PluginInstallConfirmResponse)
    }),
    transport.on(CoreBoxEvents.item.clear, async (_payload, context) => {
      const pluginName = context.plugin?.name
      if (!pluginName) return
      const pluginIns = manager.plugins.get(pluginName)
      if (pluginIns instanceof TouchPlugin) {
        pluginIns.clearCoreBoxItems()
      }
    })
  ]
}

export interface PluginDormantLifecycleService {
  readonly manifestIndex: PluginManifestIndex
  attachPluginLifecycleHooks: (plugin: TouchPlugin) => void
  handlePluginUnloaded: (pluginName: string, folderName: string) => void
  loadPersistedState: () => Promise<void>
  dispose: () => void
}

export function createPluginDormantLifecycleService(
  deps: PluginDormantLifecycleDeps
): PluginDormantLifecycleService {
  const manifestIndex = new PluginManifestIndex(deps.pluginPath, {
    locale: normalizeLocale(getLocale()) ?? 'en-US'
  })
  const runningPluginNames = new Set<string>()
  let idleHibernationTimer: NodeJS.Timeout | null = null
  let dynamicFeaturesCache: Record<string, { version: string; features: IPluginFeature[] }> = {}
  let dynamicFeaturesPersistTimer: NodeJS.Timeout | null = null

  const persistDynamicFeaturesCacheNow = async (): Promise<void> => {
    try {
      await deps.dbUtils.setPluginData(
        'internal:plugin-module',
        DYNAMIC_FEATURES_CACHE_KEY,
        dynamicFeaturesCache
      )
    } catch (error) {
      deps.log.debug('Failed to persist dynamic features cache:', error)
    }
  }

  const schedulePersistDynamicFeaturesCache = (): void => {
    if (dynamicFeaturesPersistTimer) {
      clearTimeout(dynamicFeaturesPersistTimer)
    }
    dynamicFeaturesPersistTimer = setTimeout(() => {
      dynamicFeaturesPersistTimer = null
      void persistDynamicFeaturesCacheNow()
    }, 1_000)
    dynamicFeaturesPersistTimer.unref?.()
  }

  const syncIdleHibernationTimer = (): void => {
    if (runningPluginNames.size === 0) {
      if (idleHibernationTimer) {
        clearInterval(idleHibernationTimer)
        idleHibernationTimer = null
      }
      return
    }
    if (idleHibernationTimer) return
    idleHibernationTimer = setInterval(() => {
      const now = Date.now()
      const activeName = deps.getActivePluginName()
      for (const name of [...runningPluginNames]) {
        const candidate = deps.plugins.get(name)
        if (!(candidate instanceof TouchPlugin)) {
          runningPluginNames.delete(name)
          continue
        }
        if (candidate.canHibernate(now, PLUGIN_IDLE_HIBERNATION_MS, activeName === name)) {
          void candidate.hibernate()
        }
      }
      syncIdleHibernationTimer()
    }, IDLE_HIBERNATION_CHECK_INTERVAL_MS)
    idleHibernationTimer.unref?.()
  }

  const attachPluginLifecycleHooks = (plugin: TouchPlugin): void => {
    plugin.setLifecycleHooks({
      onRuntimeStateChanged: (target, next) => {
        if (next === 'running') {
          runningPluginNames.add(target.name)
        } else {
          runningPluginNames.delete(target.name)
        }
        syncIdleHibernationTimer()
      },
      onDynamicFeaturesChanged: (target, dynamicFeatures) => {
        if (dynamicFeatures.length > 0) {
          dynamicFeaturesCache[target.name] = {
            version: target.version,
            features: dynamicFeatures
          }
          schedulePersistDynamicFeaturesCache()
        } else if (Object.hasOwn(dynamicFeaturesCache, target.name)) {
          delete dynamicFeaturesCache[target.name]
          schedulePersistDynamicFeaturesCache()
        }
      }
    })
  }

  const loadPersistedState = async (): Promise<void> => {
    deps.log.info('Attempting to load persisted plugin states...')
    try {
      const [data, cachedDynamicData] = await Promise.all([
        deps.dbUtils.getPluginData('internal:plugin-module', 'enabled_plugins'),
        deps.dbUtils
          .getPluginData('internal:plugin-module', DYNAMIC_FEATURES_CACHE_KEY)
          .catch(() => null)
      ])

      if (cachedDynamicData && typeof cachedDynamicData.value === 'string') {
        try {
          const parsed = JSON.parse(cachedDynamicData.value) as Record<
            string,
            { version?: unknown; features?: unknown }
          >
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            dynamicFeaturesCache = {}
            for (const [name, entry] of Object.entries(parsed)) {
              if (entry && typeof entry.version === 'string' && Array.isArray(entry.features)) {
                dynamicFeaturesCache[name] = {
                  version: entry.version,
                  features: entry.features as IPluginFeature[]
                }
              }
            }
          }
        } catch {
          dynamicFeaturesCache = {}
        }
      }

      if (data && data.value) {
        const enabled = JSON.parse(data.value) as string[]
        deps.enabledPlugins.clear()
        enabled.forEach((p) => deps.enabledPlugins.add(p))
        deps.log.info(
          `Loaded ${enabled.length} enabled plugin(s) from database:`,
          enabled.map(deps.pluginTag).join(' ')
        )

        const enabledBeforeStartup = new Set(deps.enabledPlugins)
        for (const pluginName of [...deps.enabledPlugins]) {
          const plugin = deps.plugins.get(pluginName)
          deps.log.debug(
            'Checking auto-enable for',
            deps.pluginTag(pluginName),
            '| found:',
            !!plugin,
            '| status:',
            plugin ? PluginStatus[plugin.status] : 'N/A'
          )
          if (plugin && plugin.status === PluginStatus.DISABLED) {
            try {
              const requiresStartupFork =
                plugin instanceof TouchPlugin && plugin.hasStartupActivation()
              const cachedEntry = dynamicFeaturesCache[plugin.name]
              const cachedDynamicFeatures =
                cachedEntry && cachedEntry.version === plugin.version
                  ? cachedEntry.features
                  : undefined
              deps.log.debug(
                requiresStartupFork
                  ? 'Auto-enabling plugin (onStartup eager)'
                  : 'Auto-enabling plugin (dormant zero-fork)',
                deps.pluginTag(pluginName)
              )

              // Go through manager-level enable flow to enforce permission gating,
              // keeping persistEnabledPlugins() out of the startup loop.
              await deps.enablePlugin(pluginName, false, {
                lazy: !requiresStartupFork,
                persist: false,
                cachedDynamicFeatures
              })

              deps.log.debug('Auto-enable complete', deps.pluginTag(pluginName))
            } catch (e) {
              deps.log.error('Failed to auto-enable plugin', deps.pluginTag(pluginName), e)
            }
          }
        }

        const changed =
          enabledBeforeStartup.size !== deps.enabledPlugins.size ||
          [...deps.enabledPlugins].some((name) => !enabledBeforeStartup.has(name))
        if (changed) {
          await deps.persistEnabledPlugins()
        }
      } else {
        deps.log.debug('No persisted plugin state found in database.')
      }
    } catch (error) {
      deps.log.error('Failed to load persisted plugin state:', error)
    }
  }

  return {
    manifestIndex,
    attachPluginLifecycleHooks,
    handlePluginUnloaded: (pluginName: string, folderName: string) => {
      runningPluginNames.delete(pluginName)
      syncIdleHibernationTimer()
      manifestIndex.removeEntry(folderName)
    },
    loadPersistedState,
    dispose: () => {
      if (idleHibernationTimer) {
        clearInterval(idleHibernationTimer)
        idleHibernationTimer = null
      }
      if (dynamicFeaturesPersistTimer) {
        clearTimeout(dynamicFeaturesPersistTimer)
        dynamicFeaturesPersistTimer = null
        void persistDynamicFeaturesCacheNow()
      }
    }
  }
}
