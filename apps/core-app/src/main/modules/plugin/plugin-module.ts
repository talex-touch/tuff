import type { MaybePromise, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type {
  IPluginManager,
  ITouchPlugin,
  PluginInstallConfirmResponse
} from '@talex-touch/utils/plugin'
import type {
  PluginInstallRequest,
  PluginInstallSummary
} from '@talex-touch/utils/plugin/providers'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  PluginApiUninstallRequest,
  PluginApiUninstallResponse,
  PluginInstallSourceResponse
} from '@talex-touch/utils/transport/events/types'
import type { PluginWithSource } from '../../service/store-api.service'
import path from 'node:path'
import * as util from 'node:util'
import { app } from 'electron'
import fse from 'fs-extra'
import { sleep } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { parseManifestPermissions } from '@talex-touch/utils/permission'
import { PluginStatus } from '@talex-touch/utils/plugin'
import {
  createUninstallInstallSourceTracker,
  getPluginInstallSourceData,
  persistPluginInstallSourceMetadata
} from './plugin-install-source-tracker'
import { CoreBoxEvents, PluginEvents, StoreEvents } from '@talex-touch/utils/transport/events'
import { normalizePluginUninstallRequest } from '@talex-touch/utils/transport/events/types'
import {
  PluginInstallCompletedEvent,
  TalexEvents,
  touchEventBus
} from '../../core/eventbus/touch-event'

import { createDbUtils } from '../../db/utils'
import { registerMainRuntime, resolveMainRuntime } from '../../core/runtime-accessor'
import {
  reportPluginUninstall,
  startUpdateScheduler,
  stopUpdateScheduler,
  triggerUpdateCheck
} from '../../service/store-api.service'
import { performStoreHttpRequest } from '../../service/store-http.service'
import { createLogger } from '../../utils/logger'
import { tempFileService } from '../../service/temp-file.service'
import type { PluginDataDispositionCoordinator } from './plugin-data-disposition'
import {
  createProductionPluginDataDispositionCoordinator,
  type ProductionPluginDataDispositionOwner
} from './plugin-data-disposition-production'
import { purgePluginTempNamespace } from './plugin-temp-namespace'
import {
  createPluginSecretCleanupService,
  registerPluginSecretCleanupTransportHandlers,
  type PluginSecretCleanupService,
  type PluginSecretVaultBindingAdapter
} from './services/plugin-secret-cleanup-service'
import { BaseModule } from '../abstract-base-module'
import { getNetworkService } from '../network'
import { databaseModule } from '../database'
import { getPermissionModule } from '../permission'
import {
  clearPluginLocalizationEntries,
  registerPluginLocalizationChannels
} from './plugin-localization-channels'
import { DevServerHealthMonitor } from './dev-server-monitor'
import { shouldInstallPluginRuntimeServiceByDefault } from './plugin-runtime-rollout'
import {
  createPluginPreferencesAndUiBundle,
  type PluginPreferencesAndUiBundle
} from './plugin-preferences'
import type { PluginBusinessCapabilities } from './host/plugin-business-capabilities'
import { ElectronPluginRuntimeProcessFactory } from './host/plugin-runtime-electron-process'
import {
  PluginRuntimeService,
  resolvePluginRuntimeArtifactPath
} from './host/plugin-runtime-service'
import { PluginInstallQueue } from './install-queue'
import { TouchPlugin } from './plugin'
import { PluginInstaller } from './plugin-installer'
import { isWidgetFeatureEnabled } from './widget/widget-issue'
import { widgetManager } from './widget/widget-manager'

import { createPluginLoadShell, createPluginLoader } from './plugin-loaders'
import {
  applyPluginPreflightFailure,
  applyLoadedPluginPreflightState,
  broadcastPluginPreflightState,
  buildLoaderFatalPreflightFailure,
  buildRuntimeDriftPreflightFailure
} from './plugin-preflight-helper'
import { isReservedPrivilegedPluginName } from '../../../shared/privileged-plugins'
import { LocalPluginProvider } from './providers/local-provider'

import { inspectPluginRuntimeDrift } from './runtime/plugin-runtime-repair'
import { registerPluginStorageTeardown } from './runtime/plugin-storage-lifecycle'
import { getPluginSdkHardCutGate } from './sdkapi-hard-cut-gate'
import { resolvePluginModuleIoRuntime } from './services/plugin-io-service'
import { DevPluginWatcher } from './services/dev-plugin-watcher'
import {
  requestPluginPermissionConfirmation,
  syncPermissionMissingIssue
} from './services/plugin-permission-gate'
import { registerPluginApiTransportHandlers } from './services/plugin-api-transport-service'
import { registerPluginStoreTransportHandlers } from './services/plugin-store-transport-service'
import { registerPluginStorageTransportHandlers } from './services/plugin-storage-transport-service'
import { PluginSqliteResourceOwnerRegistry } from './runtime/plugin-sqlite-resource-owner'
import { registerPluginWindowTransportHandlers } from './services/plugin-window-transport-service'
import { buildPluginManagerRuntime } from './services/plugin-manager-orchestrator'
import {
  buildPluginFileTree,
  isRecord,
  precompilePluginWidgets,
  resolveInstallPermissionReasons,
  warnUnusedWidgets
} from './services/plugin-host-support-service'
import { PluginIssueSnapshotService } from './services/plugin-issue-snapshot-service'
import {
  createLocalPluginWatcherCallbacks,
  createPluginWatcherLifecycle,
  restorePersistedEnabledPlugins
} from './services/plugin-local-watcher-service'
import { createPluginHostCapabilityBundle } from './services/plugin-host-capability-registry-service'

const pluginLog = getLogger('plugin-system')
const pluginModuleLog = createLogger('PluginSystem')
const pluginIpcLog = pluginModuleLog.child('IPC')

type PluginLifecycleChannel = {
  broadcastPlugin: (pluginName: string, eventName: string, arg?: unknown) => void
}

const toErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown error'

function getPluginRuntimeLogsPath(plugin: TouchPlugin): string {
  return path.join(plugin.pluginPath, 'logs')
}

const logIpcHandlerError = (handler: string, error: unknown): void => {
  pluginIpcLog.error('Plugin IPC handler failed', {
    meta: { handler },
    error
  })
}

export type IPluginManagerWithInternals = IPluginManager & {
  __installQueue?: PluginInstallQueue
  pendingPermissionPlugins?: Map<string, { pluginName: string; autoRetry: boolean }>
  emitIssueDelta?: (plugin: ITouchPlugin) => boolean
  emitIssueReset?: (plugin: ITouchPlugin) => void
  disposeWatchers?: () => Promise<void>
}

/**
 * Create plugin manager instance
 * @param pluginPath - Base directory for plugins
 * @returns Plugin manager instance
 */
const INTERNAL_PLUGIN_NAMES = new Set<string>()

function createPluginModuleInternal(
  pluginPath: string,
  transport: ITuffTransportMain,
  _channel: PluginLifecycleChannel,
  mainWindowId: number,
  pluginSqliteResources?: PluginSqliteResourceOwnerRegistry,
  purgePluginSecrets?: (pluginName: string) => Promise<void>,
  secureStoreRootPath?: string,
  invalidatePluginAuthority?: (pluginName: string) => Promise<void>,
  vaultBindings?: PluginSecretVaultBindingAdapter
): IPluginManager {
  const plugins: Map<string, ITouchPlugin> = new Map()
  let active: string = ''
  const enabledPlugins = new Set<string>()
  const loadingPlugins = new Set<string>()
  const reloadingPlugins = new Set<string>()
  const unloadingPlugins = new Set<string>()
  const pendingPermissionPlugins = new Map<string, { pluginName: string; autoRetry: boolean }>()
  const pluginNameIndex: Map<string, string> = new Map()
  const issueSnapshotService = new PluginIssueSnapshotService(transport)
  let pluginDataDispositionCoordinator: PluginDataDispositionCoordinator | null = null
  const dbUtils = createDbUtils(databaseModule.getDb())
  const initialLoadPromises: Promise<boolean>[] = []

  /**
   * Format log arguments for plugin logging
   * @param args - Arguments to format
   * @returns Formatted string
   */
  const formatLogArgs = (args: unknown[]): string => {
    return args
      .map((arg) => {
        if (typeof arg === 'string') return arg
        if (typeof arg === 'number' || typeof arg === 'boolean' || typeof arg === 'bigint') {
          return String(arg)
        }
        if (arg instanceof Error) {
          return arg.stack || arg.message
        }
        if (arg === null) return 'null'
        if (typeof arg === 'undefined') return 'undefined'
        if (typeof arg === 'symbol') return arg.toString()
        return util.inspect(arg, { depth: 3, colors: false })
      })
      .join(' ')
      .trim()
  }
  const extractError = (args: unknown[]): Error | undefined => {
    return args.find((arg) => arg instanceof Error) as Error | undefined
  }
  const logWarn = (...args: unknown[]): void => {
    const message = formatLogArgs(args)
    pluginLog.warn(message)
  }
  const logError = (...args: unknown[]): void => {
    const message = formatLogArgs(args)
    const error = extractError(args)
    pluginLog.error(message, error ? { error } : undefined)
  }
  const logDebug = (...args: unknown[]): void => {
    const message = formatLogArgs(args)
    pluginLog.debug(message)
  }
  const logModuleInfo = (...args: unknown[]): void => {
    const message = formatLogArgs(args)
    pluginModuleLog.info(message)
  }
  const pluginTag = (name: string): string => `[${name}]`
  const syncPluginDeclaredPermissions = (plugin: ITouchPlugin): void => {
    const permissionModule = getPermissionModule()
    if (!permissionModule) return

    permissionModule.syncDeclaredPermissions(plugin.name, {
      required: plugin.declaredPermissions?.required || [],
      optional: plugin.declaredPermissions?.optional || []
    })
  }
  const clearPluginDeclaredPermissions = (pluginId: string): void => {
    const permissionModule = getPermissionModule()
    if (!permissionModule) return
    permissionModule.clearDeclaredPermissions(pluginId)
  }

  const rememberIssueSnapshot = (plugin: ITouchPlugin): void => {
    issueSnapshotService.remember(plugin)
  }

  const clearIssueSnapshot = (pluginName: string): void => {
    issueSnapshotService.clear(pluginName)
  }

  const emitIssueDelta = (plugin: ITouchPlugin): boolean => issueSnapshotService.emitDelta(plugin)

  const emitIssueReset = (plugin: ITouchPlugin): void => {
    issueSnapshotService.emitReset(plugin)
  }

  const installer = new PluginInstaller()

  const installQueue = new PluginInstallQueue(installer, transport, mainWindowId, {
    assertInstallAdmission: () => {
      if (pluginDataDispositionCoordinator?.hasBlockedOperations()) {
        throw new Error('PLUGIN_UNINSTALL_INCOMPLETE')
      }
    },
    onInstallCompleted: async ({ request, manifest, providerResult }) => {
      await persistPluginInstallSourceMetadata(
        dbUtils,
        { request, manifest, providerResult },
        (message, name, error) =>
          name ? logWarn(message, pluginTag(name), error) : logWarn(message)
      )
      const pluginName = manifest?.name
      if (pluginName) {
        touchEventBus.emit(
          TalexEvents.PLUGIN_INSTALL_COMPLETED,
          new PluginInstallCompletedEvent(pluginName, request.source, Date.now())
        )
      }
    },
    resolvePermissionConfirmation: async ({ request, manifest, clientMetadata }) => {
      if (!manifest?.name) return null
      if (pluginDataDispositionCoordinator?.isBlocked(manifest.name)) {
        throw new Error('PLUGIN_UNINSTALL_INCOMPLETE')
      }
      const sdkGate = getPluginSdkHardCutGate(manifest.name, manifest.sdkapi)
      if (sdkGate.blocked) {
        throw new Error(sdkGate.message)
      }
      const permissionModule = getPermissionModule()
      if (!permissionModule) return null
      const declared = parseManifestPermissions({
        permissions: manifest.permissions,
        permissionReasons: manifest.permissionReasons
      })
      if (declared.required.length === 0) return null
      if (
        !permissionModule.needsPermissionConfirmation(manifest.name, manifest.sdkapi, {
          required: declared.required,
          optional: declared.optional
        })
      ) {
        return null
      }

      const missing = permissionModule.getMissingPermissions(manifest.name, manifest.sdkapi, {
        required: declared.required,
        optional: declared.optional
      })
      if (missing.required.length === 0) return null

      const clientPluginName =
        typeof clientMetadata?.pluginName === 'string' &&
        clientMetadata.pluginName.trim().length > 0
          ? clientMetadata.pluginName.trim()
          : ''

      return {
        taskId: '',
        kind: 'permissions',
        pluginId: manifest.name,
        pluginName: clientPluginName || manifest.name,
        source: request.source,
        permissions: {
          required: missing.required,
          optional: missing.optional,
          reasons: resolveInstallPermissionReasons(declared.reasons)
        }
      }
    },
    onPermissionConfirmed: async ({ request, response }) => {
      if (response.decision !== 'accept') return
      const permissionModule = getPermissionModule()
      if (!permissionModule) return
      const pluginId = request.pluginId
      const requiredPermissions = request.permissions?.required || []
      if (!pluginId || requiredPermissions.length === 0) return

      if (response.grantMode === 'session') {
        await permissionModule.grantSession(pluginId, requiredPermissions)
        return
      }
      await permissionModule.grantAll(pluginId, requiredPermissions, 'user')
    }
  })
  const localProvider = new LocalPluginProvider(pluginPath)

  const getPluginList = (): Array<object> => {
    logDebug('getPluginList called.')
    const list = new Array<object>()

    try {
      for (const plugin of plugins.values()) {
        if (!plugin) {
          logWarn('Skipping null/undefined plugin')
          continue
        }

        logDebug(
          'Processing plugin entry',
          pluginTag(plugin.name),
          'status:',
          PluginStatus[(plugin as TouchPlugin).status]
        )
        list.push((plugin as TouchPlugin).toJSONObject())
      }

      logDebug(`Returning plugin list with ${list.length} item(s).`)
      return list
    } catch (error) {
      logError('Error in getPluginList:', error)
      return []
    }
  }

  const setActivePlugin = (pluginName: string): boolean => {
    if (pluginName && pluginDataDispositionCoordinator?.isBlocked(pluginName)) return false
    // Handle deactivation of currently active plugin
    if (active && active !== pluginName) {
      const previousPlugin = plugins.get(active)

      if (previousPlugin) {
        logDebug(
          `Deactivating plugin ${pluginTag(active)}: ${PluginStatus[previousPlugin.status]} → ENABLED`
        )

        transport.broadcastPlugin(active, PluginEvents.lifecycleSignal.inactive, undefined)

        if (previousPlugin.status === PluginStatus.ACTIVE) {
          previousPlugin.status = PluginStatus.ENABLED
        }
      }
    }

    // Handle activation of new plugin
    if (pluginName) {
      const plugin = plugins.get(pluginName)

      if (!plugin) {
        logWarn(`Cannot activate plugin ${pluginTag(pluginName)}: plugin not found`)
        return false
      }

      // Allow activation if plugin is ENABLED or already ACTIVE (idempotent)
      const validStates = [PluginStatus.ENABLED, PluginStatus.ACTIVE]
      if (!validStates.includes(plugin.status)) {
        logWarn(
          `Cannot activate plugin ${pluginTag(pluginName)}: invalid status ${PluginStatus[plugin.status]} (expected ENABLED or ACTIVE)`
        )
        return false
      }

      // Avoid redundant activation
      if (active === pluginName && plugin.status === PluginStatus.ACTIVE) {
        logDebug(`Plugin ${pluginTag(pluginName)} is already active, skipping`)
        return true
      }

      logDebug(
        `Activating plugin ${pluginTag(pluginName)}: ${PluginStatus[plugin.status]} → ACTIVE`
      )

      plugin.status = PluginStatus.ACTIVE
      active = pluginName

      transport.broadcastPlugin(pluginName, PluginEvents.lifecycleSignal.active, undefined)
    } else {
      // Clear active plugin if no name provided
      active = ''
    }

    return true
  }

  const getPluginByName = (name: string): ITouchPlugin | undefined => {
    const folderKey = pluginNameIndex.get(name) ?? name
    const pluginByFolder = plugins.get(folderKey)
    if (pluginByFolder && pluginByFolder.name === name) {
      return pluginByFolder
    }

    if (plugins.has(name)) {
      return plugins.get(name)
    }

    for (const plugin of plugins.values()) {
      if (plugin.name === name) {
        return plugin
      }
    }

    return undefined
  }

  const hasPlugin = (name: string): boolean => {
    return plugins.has(name) || !!getPluginByName(name)
  }

  const startHealthMonitoringIfNeeded = (plugin: ITouchPlugin): void => {
    if (plugin.dev.enable && plugin.dev.source && managerInstance.healthMonitor) {
      managerInstance.healthMonitor.startMonitoring(plugin)
    }
  }

  const stopHealthMonitoring = (pluginName: string): void => {
    if (managerInstance.healthMonitor) {
      managerInstance.healthMonitor.stopMonitoring(pluginName)
    }
  }

  const enablePlugin = async (
    pluginName: string,
    skipPermissionCheck = false
  ): Promise<boolean> => {
    if (pluginDataDispositionCoordinator?.isBlocked(pluginName)) return false
    let plugin = plugins.get(pluginName)
    if (!plugin) return false

    if (plugin.status === PluginStatus.LOAD_FAILED) {
      pluginLog.info('Attempting to enable failed plugin, reloading first', {
        meta: { plugin: pluginName }
      })

      await reloadPlugin(pluginName)

      plugin = plugins.get(pluginName)
      if (!plugin || plugin.status !== PluginStatus.DISABLED) {
        return false
      }
    }

    if (plugin.loadError?.code === 'SDKAPI_BLOCKED') {
      pluginLog.warn('Plugin enable blocked by sdkapi hard-cut', {
        meta: { plugin: pluginName, code: plugin.loadError.code }
      })
      return false
    }

    if (
      !skipPermissionCheck &&
      requestPluginPermissionConfirmation({
        pluginName,
        plugin,
        transport,
        mainWindowId,
        pendingPermissionPlugins,
        log: pluginLog
      })
    ) {
      return false
    }

    const success = await plugin.enable()
    emitIssueDelta(plugin)
    if (success) {
      enabledPlugins.add(pluginName)
      await persistEnabledPlugins()
      startHealthMonitoringIfNeeded(plugin)
    }
    return success
  }

  const disablePlugin = async (pluginName: string): Promise<boolean> => {
    const plugin = plugins.get(pluginName)
    if (!plugin) return false

    stopHealthMonitoring(pluginName)

    const success = await plugin.disable()
    await pluginSqliteResources?.closePlugin(plugin.name)
    if (success) {
      clearPluginLocalizationEntries(plugin.name)
      enabledPlugins.delete(pluginName)
      await persistEnabledPlugins()
    }
    return success
  }

  const reloadPlugin = async (pluginName: string): Promise<void> => {
    if (pluginDataDispositionCoordinator?.isBlocked(pluginName)) {
      logWarn('Plugin reload blocked by incomplete uninstall:', pluginTag(pluginName))
      return
    }
    if (reloadingPlugins.has(pluginName)) {
      logDebug('Skip reload because plugin already reloading:', pluginTag(pluginName))
      return
    }

    const plugin = plugins.get(pluginName)
    if (!plugin) {
      logError('Cannot reload plugin - not found:', pluginTag(pluginName))
      return
    }

    reloadingPlugins.add(pluginName)

    try {
      logModuleInfo('Reloading plugin', pluginTag(pluginName))

      stopHealthMonitoring(pluginName)

      const _enabled =
        plugin.status === PluginStatus.ENABLED || plugin.status === PluginStatus.ACTIVE

      if (
        plugin.status !== PluginStatus.DISABLED &&
        plugin.status !== PluginStatus.LOADED &&
        !(await plugin.disable())
      ) {
        throw new Error('PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED')
      }

      if (!(await unloadPlugin(pluginName))) {
        throw new Error('PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED')
      }

      logDebug('Waiting 0.200s before reloading plugin...', pluginTag(pluginName))
      await sleep(200)

      await loadPlugin(pluginName)

      const newPlugin = plugins.get(pluginName) as TouchPlugin
      if (newPlugin) {
        if (_enabled) {
          await newPlugin.enable()
          emitIssueDelta(newPlugin)
          enabledPlugins.add(pluginName)
          await persistEnabledPlugins()
          startHealthMonitoringIfNeeded(newPlugin)
        }
        logModuleInfo('Plugin reloaded successfully', pluginTag(pluginName))
      } else {
        logError('Plugin failed to reload, it could not be loaded again.', pluginTag(pluginName))
      }
    } catch (error) {
      logError('Error while reloading plugin', pluginTag(pluginName), error)
    } finally {
      reloadingPlugins.delete(pluginName)
    }
  }

  const persistEnabledPlugins = async (): Promise<void> => {
    try {
      await dbUtils.setPluginData(
        'internal:plugin-module',
        'enabled_plugins',
        Array.from(enabledPlugins)
      )
      logDebug('Persisted enabled plugins state.')
    } catch (error) {
      logError('Failed to persist enabled plugins state:', error)
    }
  }

  const listPlugins = async (): Promise<Array<string>> => {
    return localProvider.scan()
  }

  const loadPlugin = async (pluginName: string): Promise<boolean> => {
    if (pluginDataDispositionCoordinator?.isBlocked(pluginName)) return false
    if (INTERNAL_PLUGIN_NAMES.has(pluginName)) {
      logDebug('Skipping disk load for internal plugin', pluginTag(pluginName))
      return true
    }
    if (loadingPlugins.has(pluginName)) {
      logDebug('Skip load because plugin is already loading.', pluginTag(pluginName))
      return false
    }

    loadingPlugins.add(pluginName)
    try {
      const currentPluginPath = path.resolve(pluginPath, pluginName)

      const loadingShell = createPluginLoadShell(pluginName, currentPluginPath, {
        skipDataInit: true
      })
      loadingShell.setRuntime({
        rootPath: path.dirname(pluginPath),
        mainWindowId
      })
      loadingShell.status = PluginStatus.LOADING
      plugins.set(pluginName, loadingShell)
      syncPluginDeclaredPermissions(loadingShell)
      rememberIssueSnapshot(loadingShell)
      transport.broadcast(PluginEvents.push.stateChanged, {
        type: 'added',
        plugin: loadingShell.toJSONObject()
      })

      logDebug('Ready to load plugin from disk', pluginTag(pluginName), 'path:', currentPluginPath)

      const runtimeDrift = await inspectPluginRuntimeDrift({ pluginDir: currentPluginPath })
      if (runtimeDrift.status === 'drifted') {
        applyPluginPreflightFailure(loadingShell, buildRuntimeDriftPreflightFailure(runtimeDrift), {
          transport,
          sync: {
            syncDeclaredPermissions: syncPluginDeclaredPermissions,
            rememberIssueSnapshot
          },
          broadcastName: pluginName
        })
        logWarn('Plugin failed to load: runtime drift detected', pluginTag(pluginName), {
          reasons: runtimeDrift.driftReasons
        })
        return true
      }

      try {
        const loadStartTime = Date.now()
        const loader = createPluginLoader(pluginName, currentPluginPath)
        const touchPlugin = await loader.load()
        touchPlugin.setRuntime({
          rootPath: path.dirname(pluginPath),
          mainWindowId
        })
        touchPlugin.markLoadStart()
        touchPlugin._performanceMetrics.loadStartTime = loadStartTime // Set actual start time
        touchPlugin.markLoadEnd()

        const manifestName = touchPlugin.name || pluginName
        const normalizedName = manifestName.trim()
        const existingFolderForName = pluginNameIndex.get(normalizedName)

        if (existingFolderForName && existingFolderForName !== pluginName) {
          logError(
            'Duplicate plugin name detected, loading blocked.',
            pluginTag(pluginName),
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

        localProvider.trackFile(path.resolve(currentPluginPath, 'README.md'))
        plugins.set(pluginName, touchPlugin)
        syncPluginDeclaredPermissions(touchPlugin)
        syncPermissionMissingIssue(touchPlugin)
        rememberIssueSnapshot(touchPlugin)
        devWatcherInstance.addPlugin(touchPlugin)

        logDebug(
          'Plugin metadata loaded',
          pluginTag(pluginName),
          '| version:',
          touchPlugin.version,
          '| features:',
          touchPlugin.features.length,
          '| issues:',
          touchPlugin.issues.length
        )

        broadcastPluginPreflightState(transport, touchPlugin, pluginName)
      } catch (error: unknown) {
        logError('Unhandled error while loading plugin', pluginTag(pluginName), error)
        applyPluginPreflightFailure(loadingShell, buildLoaderFatalPreflightFailure(error), {
          transport,
          sync: {
            syncDeclaredPermissions: syncPluginDeclaredPermissions,
            rememberIssueSnapshot
          },
          broadcastName: pluginName,
          loggerError: error as Error
        })
      }

      return true
    } finally {
      loadingPlugins.delete(pluginName)
    }
  }

  const unloadPlugin = async (pluginName: string): Promise<boolean> => {
    if (pluginDataDispositionCoordinator?.isBlocked(pluginName)) return false
    if (unloadingPlugins.has(pluginName)) return false
    const plugin = plugins.get(pluginName)
    if (!plugin) return false

    unloadingPlugins.add(pluginName)
    try {
      if (plugin.status !== PluginStatus.DISABLED && plugin.status !== PluginStatus.LOADED) {
        try {
          if (!(await plugin.disable())) {
            logWarn('Plugin unload blocked by incomplete teardown:', pluginTag(pluginName))
            return false
          }
        } catch (error) {
          logWarn('Error during plugin disable in unload:', pluginTag(pluginName), error)
          return false
        }
      }

      const currentPluginPath = path.resolve(pluginPath, pluginName)
      localProvider.untrackFile(path.resolve(currentPluginPath, 'README.md'))

      devWatcherInstance.removePlugin(pluginName)
      stopHealthMonitoring(pluginName)

      if (pluginNameIndex.get(plugin.name) === pluginName) {
        pluginNameIndex.delete(plugin.name)
      }
      await pluginSqliteResources?.closePlugin(plugin.name)

      try {
        plugin.logger.getManager().destroy()
      } catch (error) {
        logWarn('Error destroying plugin logger:', pluginTag(pluginName), error)
      }

      clearPluginDeclaredPermissions(plugin.name)
      clearIssueSnapshot(plugin.name)
      clearPluginLocalizationEntries(plugin.name)
      plugins.delete(pluginName)
      enabledPlugins.delete(pluginName)

      logWarn('Plugin unloaded', pluginTag(pluginName))

      transport.broadcast(PluginEvents.push.stateChanged, {
        type: 'removed',
        name: pluginName
      })

      return true
    } finally {
      unloadingPlugins.delete(pluginName)
    }
  }

  const installFromSource = async (
    request: PluginInstallRequest
  ): Promise<PluginInstallSummary> => {
    if (pluginDataDispositionCoordinator?.hasBlockedOperations()) {
      throw new Error('PLUGIN_UNINSTALL_INCOMPLETE')
    }
    const summary = await installer.install(request)
    return summary
  }

  const resolvePluginFolderName = (identifier: string): string | undefined => {
    if (plugins.has(identifier)) return identifier
    return pluginNameIndex.get(identifier)
  }

  const resolveDispositionOwner = (
    identifier: string
  ): ProductionPluginDataDispositionOwner | null => {
    const folderName = resolvePluginFolderName(identifier)
    if (!folderName || INTERNAL_PLUGIN_NAMES.has(folderName)) return null
    const plugin = plugins.get(folderName)
    if (!(plugin instanceof TouchPlugin)) return null
    const identity = plugin.getActivationIdentity()
    const dataRootPath =
      typeof plugin.getDataPath === 'function'
        ? plugin.getDataPath()
        : path.dirname(plugin.getConfigPath())
    return Object.freeze({
      pluginName: plugin.name,
      folderName,
      pluginInstanceId: identity.pluginInstanceId,
      activationGeneration: identity.activationGeneration,
      dataRootPath,
      codePath: path.resolve(pluginPath, folderName)
    })
  }

  const uninstallSourceTracker = createUninstallInstallSourceTracker(dbUtils)

  pluginDataDispositionCoordinator = createProductionPluginDataDispositionCoordinator({
    secureStoreRootPath: secureStoreRootPath ?? '',
    dbUtils,
    tempFileService,
    sqliteResources: pluginSqliteResources,
    purgeSecrets: purgePluginSecrets,
    vaultBindings,
    resolveOwner: (pluginName) => resolveDispositionOwner(pluginName),
    canStart: (owner) => {
      const plugin = plugins.get(owner.folderName)
      return Boolean(
        plugin &&
        !loadingPlugins.has(owner.folderName) &&
        !reloadingPlugins.has(owner.folderName) &&
        !unloadingPlugins.has(owner.folderName) &&
        plugin.status !== PluginStatus.LOADING &&
        plugin.status !== PluginStatus.DISABLING
      )
    },
    closeAdmission: async (owner) => {
      stopHealthMonitoring(owner.folderName)
      devWatcherInstance.removePlugin(owner.folderName)
      localProvider.untrackFile(path.resolve(owner.codePath, 'README.md'))
      return 'completed'
    },
    closeRuntime: async (owner) => {
      const plugin = plugins.get(owner.folderName)
      if (!(plugin instanceof TouchPlugin)) throw new Error('PLUGIN_OWNER_NOT_FOUND')
      const identity = plugin.getActivationIdentity()
      if (
        identity.pluginInstanceId !== owner.pluginInstanceId ||
        identity.activationGeneration !== owner.activationGeneration
      ) {
        throw new Error('PLUGIN_OWNER_CHANGED')
      }
      if (plugin.status === PluginStatus.DISABLED || plugin.status === PluginStatus.LOADED) {
        return 'completed'
      }
      if (!(await plugin.disable())) throw new Error('PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED')
      return 'completed'
    },
    closeLogger: async (owner) => {
      const plugin = plugins.get(owner.folderName)
      if (!(plugin instanceof TouchPlugin)) throw new Error('PLUGIN_OWNER_NOT_FOUND')
      await plugin.logger.getManager().destroy()
      return 'completed'
    },
    revokePermissions: async (owner) => {
      const permissionModule = getPermissionModule()
      if (!permissionModule) throw new Error('PLUGIN_PERMISSION_RUNTIME_UNAVAILABLE')
      await permissionModule.revokeAll(owner.pluginName)
    },
    invalidateAuthority: async (owner) => {
      pendingPermissionPlugins.delete(owner.pluginName)
      pendingPermissionPlugins.delete(owner.folderName)
      if (active === owner.folderName || active === owner.pluginName) active = ''
      await invalidatePluginAuthority?.(owner.pluginName)
    },
    inspectAuthorityResiduals: async (owner) => {
      const plugin = plugins.get(owner.folderName)
      const currentIdentity = transport.keyManager?.resolveCurrentIdentity?.(owner.pluginName)
      const runtime = Boolean(
        (plugin &&
          plugin.status !== PluginStatus.DISABLED &&
          plugin.status !== PluginStatus.LOADED) ||
        (currentIdentity &&
          currentIdentity.pluginInstanceId === owner.pluginInstanceId &&
          currentIdentity.activationGeneration === owner.activationGeneration)
      )
      const permissionModule = getPermissionModule()
      const store = permissionModule?.getStore()
      const declared = plugin
        ? [
            ...(plugin.declaredPermissions?.required ?? []),
            ...(plugin.declaredPermissions?.optional ?? [])
          ]
        : []
      const permissions = Boolean(
        store &&
        (store.getPluginPermissions(owner.pluginName).length > 0 ||
          declared.some((permissionId) =>
            store.hasSessionPermission(owner.pluginName, permissionId)
          ))
      )
      return Object.freeze({
        runtime,
        permissions,
        pendingAuthority:
          pendingPermissionPlugins.has(owner.pluginName) ||
          pendingPermissionPlugins.has(owner.folderName)
      })
    },
    deletePluginRow: async (owner) => {
      await uninstallSourceTracker.capture(owner)
      const nextEnabled = [...enabledPlugins].filter(
        (name) => name !== owner.folderName && name !== owner.pluginName
      )
      await dbUtils.deletePluginData(owner.pluginName)
      await dbUtils.setPluginData('internal:plugin-module', 'enabled_plugins', nextEnabled)
    },
    finalize: async (owner) => {
      enabledPlugins.delete(owner.folderName)
      enabledPlugins.delete(owner.pluginName)
      if (pluginNameIndex.get(owner.pluginName) === owner.folderName) {
        pluginNameIndex.delete(owner.pluginName)
      }
      clearPluginDeclaredPermissions(owner.pluginName)
      clearIssueSnapshot(owner.pluginName)
      clearPluginLocalizationEntries(owner.pluginName)
      plugins.delete(owner.folderName)
      try {
        transport.broadcast(PluginEvents.push.stateChanged, {
          type: 'removed',
          name: owner.folderName
        })
      } catch {
        logWarn('Failed to broadcast plugin removal', pluginTag(owner.folderName))
      }
      logModuleInfo('Plugin uninstalled successfully', pluginTag(owner.folderName))
      return 'completed'
    },
    reportUninstall: async (owner) => {
      if (uninstallSourceTracker.consumeShouldSkipRemoteReport(owner)) {
        return 'completed'
      }
      await reportPluginUninstall(owner.pluginName)
      return 'completed'
    },
    reportLocalError: (code) => pluginLog.warn(code)
  })

  const uninstallPlugin = async (
    input: PluginApiUninstallRequest
  ): Promise<PluginApiUninstallResponse> => {
    const request = normalizePluginUninstallRequest(input)
    // By name, not sdkapi: privileged plugins remain name-gated for both host capabilities and
    // removal protection. The official seed force-replaces privileged plugins at every launch, so
    // an uninstall would only come back. Same rule as the uninstall transport handler.
    if (isReservedPrivilegedPluginName(request.plugin.name)) {
      throw new Error('PRIVILEGED_PLUGIN_UNINSTALL_DENIED')
    }
    return pluginDataDispositionCoordinator!.uninstall(request)
  }

  /**
   * Register an internal plugin instance that is created in code (no manifest / scanning).
   * It is added to the plugins map but is treated as hidden in user-facing lists.
   */
  const registerInternalPlugin = (pluginInstance: ITouchPlugin): void => {
    const pluginName = pluginInstance.name
    if (!pluginName) {
      logWarn('Cannot register internal plugin without name')
      return
    }

    if (plugins.has(pluginName)) {
      logWarn('Internal plugin already registered, skipping:', pluginTag(pluginName))
      return
    }

    pluginInstance.meta = { ...(pluginInstance.meta ?? {}), internal: true }

    plugins.set(pluginName, pluginInstance)
    syncPluginDeclaredPermissions(pluginInstance)
    INTERNAL_PLUGIN_NAMES.add(pluginName)

    logDebug('Internal plugin registered', pluginTag(pluginName))
  }

  const managerInstance: IPluginManager = {
    plugins,
    active,
    reloadingPlugins,
    enabledPlugins,
    dbUtils,
    initialLoadPromises,
    pluginPath,
    watcher: null,
    devWatcher: null!,
    healthMonitor: null,
    getPluginList,
    setActivePlugin,
    hasPlugin,
    getPluginByName,
    enablePlugin,
    disablePlugin,
    reloadPlugin,
    persistEnabledPlugins,
    listPlugins,
    loadPlugin,
    unloadPlugin,
    installFromSource,
    uninstallPlugin,
    registerInternalPlugin
  }

  ;(managerInstance as IPluginManagerWithInternals).__installQueue = installQueue
  ;(managerInstance as IPluginManagerWithInternals).pendingPermissionPlugins =
    pendingPermissionPlugins
  ;(managerInstance as IPluginManagerWithInternals).emitIssueDelta = emitIssueDelta
  ;(managerInstance as IPluginManagerWithInternals).emitIssueReset = emitIssueReset

  const devWatcherInstance: DevPluginWatcher = new DevPluginWatcher(managerInstance)
  managerInstance.devWatcher = devWatcherInstance

  const __initDevWatcher = (): void => {
    devWatcherInstance.start()
  }

  const watcherLogger = {
    info: logModuleInfo,
    debug: logDebug,
    warn: logWarn,
    error: logError
  }

  const loadPersistedState = (): Promise<void> =>
    restorePersistedEnabledPlugins({
      dbUtils,
      plugins,
      enabledPlugins,
      enablePlugin,
      pluginTag,
      log: watcherLogger
    })

  const watcherLifecycle = createPluginWatcherLifecycle({
    pluginPath,
    pathExists: (targetPath) => fse.pathExists(targetPath),
    startDevWatcher: __initDevWatcher,
    stopDevWatcher: () => devWatcherInstance.stop(),
    startPeriodicResync: () => {
      issueSnapshotService.startPeriodicResync({
        isBusy: () => loadingPlugins.size > 0 || reloadingPlugins.size > 0,
        getPlugins: () => plugins.values()
      })
    },
    stopPeriodicResync: () => issueSnapshotService.stopPeriodicResync(),
    scanPlugins: () => localProvider.scan(),
    loadPlugin,
    initialLoadPromises,
    startWatching: () => {
      localProvider.startWatching(
        createLocalPluginWatcherCallbacks({
          pluginPath,
          transport,
          plugins,
          loadingPlugins,
          reloadingPlugins,
          initialLoadPromises,
          hasPlugin,
          loadPlugin,
          unloadPlugin,
          loadPersistedState,
          pluginTag,
          log: watcherLogger
        })
      )
    },
    stopWatching: () => localProvider.stopWatching(),
    registerBeforeAppQuit: (listener) => {
      touchEventBus.on(TalexEvents.BEFORE_APP_QUIT, listener)
    },
    unregisterBeforeAppQuit: (listener) => {
      touchEventBus.off(TalexEvents.BEFORE_APP_QUIT, listener)
    },
    pluginTag,
    log: watcherLogger,
    onInitError: (err) => {
      pluginLog.error('Failed to initialize plugin module watchers', { error: err })
    }
  })

  ;(managerInstance as IPluginManagerWithInternals).disposeWatchers = () =>
    watcherLifecycle.dispose()

  void watcherLifecycle.start()

  return managerInstance
}

export class PluginModule extends BaseModule {
  pluginManager?: IPluginManager
  installQueue?: PluginInstallQueue
  healthMonitor?: DevServerHealthMonitor
  private permissionLifecycleDisposer: (() => void) | null = null
  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private networkStatusCleanup: (() => void) | null = null
  private storageTeardownDisposer: (() => void) | null = null
  private pluginSqliteResources = new PluginSqliteResourceOwnerRegistry()
  private pluginBusinessCapabilities: PluginBusinessCapabilities | null = null
  private preferencesAndUi: PluginPreferencesAndUiBundle | null = null
  private secretCleanupService: PluginSecretCleanupService | null = null
  private secretVaultBindingAdapters = new Set<PluginSecretVaultBindingAdapter>()

  public getPreferencesAndUi(): PluginPreferencesAndUiBundle | null {
    return this.preferencesAndUi
  }

  public getSecretCleanupService(): PluginSecretCleanupService | null {
    return this.secretCleanupService
  }

  registerSecretVaultBindingAdapter(adapter: PluginSecretVaultBindingAdapter): () => void {
    this.secretVaultBindingAdapters.add(adapter)
    return () => this.secretVaultBindingAdapters.delete(adapter)
  }

  private getCompositeVaultBindingAdapter(): PluginSecretVaultBindingAdapter {
    return {
      countBindings: async (pluginName: string) => {
        let total = 0
        for (const adapter of this.secretVaultBindingAdapters) {
          total += Math.max(0, Number(await adapter.countBindings(pluginName)) || 0)
        }
        return total
      },
      revokeBindings: async (pluginName: string) => {
        let total = 0
        for (const adapter of this.secretVaultBindingAdapters) {
          total += Math.max(0, Number(await adapter.revokeBindings(pluginName)) || 0)
        }
        return total
      }
    }
  }
  private runtimeService: PluginRuntimeService | null = null
  private secureStoreRootPath = ''
  private uninstallAuthorityInvalidators = new Set<(pluginName: string) => void | Promise<void>>()

  registerUninstallAuthorityInvalidator(
    invalidator: (pluginName: string) => void | Promise<void>
  ): () => void {
    this.uninstallAuthorityInvalidators.add(invalidator)
    return () => this.uninstallAuthorityInvalidators.delete(invalidator)
  }

  private async invalidatePluginAuthority(pluginName: string): Promise<void> {
    const results = await Promise.allSettled(
      [...this.uninstallAuthorityInvalidators].map(async (invalidator) => {
        await invalidator(pluginName)
      })
    )
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length > 0) {
      throw new AggregateError(failures, 'PLUGIN_UNINSTALL_AUTHORITY_INVALIDATION_FAILED')
    }
  }

  static key: symbol = Symbol.for('PluginModule')
  name: ModuleKey = PluginModule.key

  constructor() {
    super(PluginModule.key, {
      create: true,
      dirName: 'plugins'
    })
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const { file } = ctx
    registerMainRuntime('plugin-module', resolveMainRuntime(ctx, 'PluginModule.onInit'))
    const ioRuntime = resolvePluginModuleIoRuntime(ctx)
    this.transport = ioRuntime.transport
    this.secureStoreRootPath = ctx.app.rootPath
    TouchPlugin.setTransport(ioRuntime.transport)
    TouchPlugin.setCapabilities(null)
    const hostsBackupDirectory = path.join(app.getPath('userData'), 'backups', 'hosts')
    await fse.ensureDir(hostsBackupDirectory, { mode: 0o700 })

    const vaultBindings = this.getCompositeVaultBindingAdapter()
    const pluginRuntime = buildPluginManagerRuntime({
      pluginRootDir: file.dirPath!,
      transport: ioRuntime.transport,
      channel: ioRuntime.channel,
      mainWindowId: ioRuntime.mainWindowId,
      createManager: (pluginRootDir, runtimeTransport, channel, mainWindowId) =>
        createPluginModuleInternal(
          pluginRootDir,
          runtimeTransport,
          channel,
          mainWindowId,
          this.pluginSqliteResources,
          async (pluginName) => {
            await this.secretCleanupService?.purgePluginSecretsAndVaultBindings(pluginName, {
              includeHostVaultBindings: false
            })
          },
          this.secureStoreRootPath,
          (pluginName) => this.invalidatePluginAuthority(pluginName),
          vaultBindings
        ),
      createHealthMonitor: (manager) => new DevServerHealthMonitor(manager)
    })

    this.pluginManager = pluginRuntime.pluginManager
    this.installQueue = pluginRuntime.installQueue
    this.healthMonitor = pluginRuntime.healthMonitor

    const resolveTouchPlugin = (pluginName: string): TouchPlugin | undefined => {
      const plugin = this.pluginManager?.getPluginByName(pluginName)
      return plugin instanceof TouchPlugin ? plugin : undefined
    }
    this.secretCleanupService = createPluginSecretCleanupService({
      secureStoreRootPath: this.secureStoreRootPath,
      tempFileService,
      sqliteResources: this.pluginSqliteResources,
      dbUtils: this.pluginManager?.dbUtils,
      vaultBindings,
      resolvePlugin: resolveTouchPlugin,
      onSecretUnavailable: (message) =>
        pluginLog.warn(message, { error: 'PLUGIN_SECRET_UNAVAILABLE' })
    })
    this.preferencesAndUi = createPluginPreferencesAndUiBundle({
      resolvePlugin: resolveTouchPlugin,
      secureStoreRootPath: this.secureStoreRootPath,
      onSecretUnavailable: (message) =>
        pluginLog.warn(message, { error: 'PLUGIN_SECRET_UNAVAILABLE' }),
      getTransport: () => this.transport,
      mainWindowId: ioRuntime.mainWindowId
    })
    const capabilityBundle = createPluginHostCapabilityBundle({
      app: ctx.app,
      transport: ioRuntime.transport,
      mainWindowId: ioRuntime.mainWindowId,
      secureStoreRootPath: this.secureStoreRootPath,
      hostsBackupDirectory,
      pluginSqliteResources: this.pluginSqliteResources,
      preferencesAndUi: this.preferencesAndUi,
      getPluginManager: () => this.pluginManager,
      getRuntimeService: () => this.runtimeService
    })
    this.pluginBusinessCapabilities = capabilityBundle.pluginBusinessCapabilities
    this.runtimeService = new PluginRuntimeService({
      artifactPath: resolvePluginRuntimeArtifactPath(),
      factory: new ElectronPluginRuntimeProcessFactory(),
      keyManager: ioRuntime.transport.keyManager,
      capabilityDefinitions: capabilityBundle.runtimeCapabilityDefinitions,
      authorizeCapability: capabilityBundle.authorizePluginCapability,
      watchPermissionRevoked: capabilityBundle.watchPluginPermissionRevoked,
      closeResources: async (activation) => {
        await this.pluginBusinessCapabilities?.closeActivation(activation)
      }
    })
    TouchPlugin.setCapabilities({
      ...capabilityBundle.touchPluginCapabilityFactories,
      runtimeService: shouldInstallPluginRuntimeServiceByDefault() ? this.runtimeService : null
    })
    this.storageTeardownDisposer?.()
    this.storageTeardownDisposer = registerPluginStorageTeardown(async (pluginName) => {
      const results = await Promise.allSettled([
        this.pluginSqliteResources.closePlugin(pluginName),
        purgePluginTempNamespace(tempFileService, pluginName)
      ])
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : []
      )
      if (failures.length > 0) {
        throw new AggregateError(failures, 'PLUGIN_PERMISSION_RESOURCE_TEARDOWN_FAILED')
      }
    })

    if (!this.networkStatusCleanup) {
      this.networkStatusCleanup = getNetworkService().onStatusChange((status) => {
        if (!status.online) {
          return
        }
        void this.refreshRemoteWidgetsAfterNetworkRecovery()
      })
    }

    if (!this.permissionLifecycleDisposer) {
      const onPermissionGranted = (event: unknown): void => {
        if (!isRecord(event) || typeof event.pluginId !== 'string' || event.pluginId.length === 0) {
          return
        }

        const pluginId = event.pluginId
        const manager = this.pluginManager
        if (!manager) return

        const plugin = manager.getPluginByName(pluginId)
        const internals = manager as IPluginManagerWithInternals
        if (plugin instanceof TouchPlugin && syncPermissionMissingIssue(plugin)) {
          internals.emitIssueDelta?.(plugin)
        }
        widgetManager.handlePermissionGranted?.(plugin, event, (target) =>
          internals.emitIssueDelta?.(target)
        )

        const pendingPlugins = internals.pendingPermissionPlugins
        const pending = pendingPlugins?.get(pluginId)
        if (!pending?.autoRetry) return

        pluginLog.info(`Permission granted for ${pluginId}, retrying enable...`)
        pendingPlugins?.delete(pluginId)

        void (async () => {
          try {
            const success = await manager.enablePlugin(pluginId)
            if (success) {
              pluginLog.info(`Successfully enabled ${pluginId} after permission grant`)
            } else {
              pluginLog.warn(`Failed to enable ${pluginId} after permission grant`)
            }
          } catch (error) {
            pluginLog.error(`Error enabling ${pluginId} after permission grant`, { error })
          }
        })()
      }

      const onPermissionRevoked = (event: unknown): void => {
        if (!isRecord(event) || typeof event.pluginId !== 'string') return
        const permissionIds = Array.isArray(event.permissionIds)
          ? event.permissionIds.filter((value): value is string => typeof value === 'string')
          : []
        if (event.all === true || permissionIds.includes('storage.sqlite')) {
          void this.pluginSqliteResources.closePlugin(event.pluginId)
        }
        widgetManager.handlePermissionRevoked?.(event.pluginId, permissionIds, event.all === true)
      }

      touchEventBus.on(TalexEvents.PERMISSION_GRANTED, onPermissionGranted)
      touchEventBus.on(TalexEvents.PERMISSION_REVOKED, onPermissionRevoked)
      this.permissionLifecycleDisposer = () => {
        touchEventBus.off(TalexEvents.PERMISSION_GRANTED, onPermissionGranted)
        touchEventBus.off(TalexEvents.PERMISSION_REVOKED, onPermissionRevoked)
      }
    }
  }

  async onDestroy(): Promise<void> {
    const cleanupErrors: unknown[] = []
    const runCleanup = (cleanup: (() => void) | null | undefined): void => {
      if (!cleanup) return
      try {
        cleanup()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }

    const storageTeardownDisposer = this.storageTeardownDisposer
    this.storageTeardownDisposer = null
    runCleanup(storageTeardownDisposer)
    const permissionLifecycleDisposer = this.permissionLifecycleDisposer
    this.permissionLifecycleDisposer = null
    runCleanup(permissionLifecycleDisposer)
    const networkStatusCleanup = this.networkStatusCleanup
    this.networkStatusCleanup = null
    runCleanup(networkStatusCleanup)
    for (const disposer of this.transportDisposers) runCleanup(disposer)
    this.transportDisposers = []

    const managerWithInternals = this.pluginManager as IPluginManagerWithInternals | undefined
    try {
      await managerWithInternals?.disposeWatchers?.()
    } catch (error) {
      cleanupErrors.push(error)
    }

    const disableResults = await Promise.allSettled(
      [...(this.pluginManager?.plugins.values() ?? [])].map(async (plugin) => {
        if (plugin.status === PluginStatus.DISABLED || plugin.status === PluginStatus.LOADED) return
        if (!(await plugin.disable())) throw new Error('PLUGIN_RUNTIME_RESOURCE_CLEANUP_FAILED')
      })
    )
    for (const result of disableResults) {
      if (result.status === 'rejected') cleanupErrors.push(result.reason)
    }

    const runtimeService = this.runtimeService
    this.runtimeService = null
    try {
      await runtimeService?.dispose()
    } catch (error) {
      cleanupErrors.push(error)
    }

    const businessCapabilities = this.pluginBusinessCapabilities
    this.pluginBusinessCapabilities = null
    try {
      await businessCapabilities?.closeAll()
    } catch (error) {
      cleanupErrors.push(error)
    }
    const preferencesAndUi = this.preferencesAndUi
    this.preferencesAndUi = null
    await preferencesAndUi?.dispose().catch((error) => cleanupErrors.push(error))

    runCleanup(() => TouchPlugin.setCapabilities(null))
    runCleanup(() => TouchPlugin.setTransport(null))
    this.transport = null
    try {
      await this.pluginSqliteResources.closeAll()
    } catch (error) {
      cleanupErrors.push(error)
    }
    runCleanup(() => this.healthMonitor?.destroy())
    runCleanup(() => stopUpdateScheduler())
    this.uninstallAuthorityInvalidators.clear()

    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'PLUGIN_MODULE_CLEANUP_FAILED')
    }
  }

  private async refreshRemoteWidgetsAfterNetworkRecovery(): Promise<void> {
    const manager = this.pluginManager
    if (!manager) {
      return
    }

    const runnableStatuses = new Set<PluginStatus>([
      PluginStatus.ENABLED,
      PluginStatus.ACTIVE,
      PluginStatus.LOADED
    ])

    for (const plugin of manager.plugins.values()) {
      if (!plugin.dev?.enable || !plugin.dev?.source || !runnableStatuses.has(plugin.status)) {
        continue
      }

      for (const feature of plugin.features) {
        if (!isWidgetFeatureEnabled(plugin, feature)) {
          continue
        }
        if (feature.interaction?.type !== 'widget' || !feature.interaction.path) {
          continue
        }
        try {
          await widgetManager.refreshRemoteWidget(plugin, feature)
        } catch (error) {
          plugin.logger.warn(
            `[Widget] Remote widget refresh failed after network recovery: ${feature.id}`,
            error as Error
          )
        }
      }
    }
  }

  /**
   * Get all plugins with their install source metadata
   */
  private async getPluginsWithSource(): Promise<PluginWithSource[]> {
    const manager = this.pluginManager
    if (!manager) return []

    const result: PluginWithSource[] = []

    for (const [name, plugin] of manager.plugins) {
      if (plugin.meta?.internal) continue

      try {
        const sourceData = await getPluginInstallSourceData(manager.dbUtils, plugin.name, name)
        result.push({
          name,
          version: plugin.version,
          installSource: sourceData?.value ? JSON.parse(sourceData.value) : null
        })
      } catch {
        result.push({ name, version: plugin.version, installSource: null })
      }
    }

    return result
  }

  start(): MaybePromise<void> {
    const manager = this.pluginManager!
    const transport = this.transport
    if (!transport) {
      throw new Error('[PluginModule] Transport is not initialized')
    }

    // Initialize update scheduler
    startUpdateScheduler({
      checkIntervalMs: 24 * 60 * 60 * 1000, // 24 hours
      getPluginsWithSource: () => this.getPluginsWithSource(),
      onUpdatesFound: (updates) => {
        transport.broadcast(StoreEvents.push.updatesAvailable, { updates })
      }
    })
    const installQueue = this.installQueue

    this.transportDisposers.push(
      ...registerPluginLocalizationChannels(transport, {
        resolvePlugin: (pluginId) => manager.getPluginByName(pluginId) as TouchPlugin | undefined
      })
    )

    this.transportDisposers.push(
      transport.on(StoreEvents.api.httpRequest, async (request) =>
        performStoreHttpRequest(request)
      ),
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
        if (!installQueue) {
          return
        }
        installQueue.handleConfirmResponse(response as PluginInstallConfirmResponse)
      }),
      transport.on(CoreBoxEvents.item.clear, async (_payload, context) => {
        const pluginName = context.plugin?.name
        if (!pluginName) {
          return
        }
        const pluginIns = manager.plugins.get(pluginName)
        if (pluginIns instanceof TouchPlugin) {
          pluginIns.clearCoreBoxItems()
        }
      }),
      ...(this.preferencesAndUi?.registerTransportHandlers(transport) ?? []),
      ...(this.secretCleanupService
        ? registerPluginSecretCleanupTransportHandlers({
            transport,
            service: this.secretCleanupService,
            logHandlerError: logIpcHandlerError
          })
        : [])
    )
    this.transportDisposers.push(
      ...registerPluginWindowTransportHandlers({
        manager,
        transport,
        ipcLog: pluginIpcLog,
        logHandlerError: logIpcHandlerError,
        toErrorMessage
      }),
      ...registerPluginStorageTransportHandlers({
        manager,
        transport,
        secureStoreRootPath: this.secureStoreRootPath,
        pluginSqliteResources: this.pluginSqliteResources,
        isRecord,
        ipcLog: pluginIpcLog,
        logHandlerError: logIpcHandlerError,
        toErrorMessage
      }),
      ...registerPluginApiTransportHandlers({
        manager,
        transport,
        installQueue,
        healthMonitor: this.healthMonitor,
        getPluginRuntimeLogsPath,
        buildPluginFileTree,
        isRecord,
        logHandlerError: logIpcHandlerError,
        toErrorMessage
      }),
      ...registerPluginStoreTransportHandlers({
        transport,
        isRecord,
        logHandlerError: logIpcHandlerError
      })
    )
  }
}

const pluginModule = new PluginModule()

export { pluginModule }
