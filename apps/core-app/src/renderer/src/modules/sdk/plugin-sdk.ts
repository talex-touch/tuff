/**
 * Plugin SDK - RPC style interface for plugin management
 *
 * @description
 * Provides a unified SDK for plugin operations with reactive state management
 */

import type { ITouchPlugin } from '@talex-touch/utils'
import type { PluginProviderType } from '@talex-touch/utils/plugin/providers/types'
import type {
  InputChangedRequest,
  PluginFilters,
  PluginStateEvent,
  RegisterWidgetRequest,
  TriggerFeatureRequest
} from '@talex-touch/utils/plugin/sdk/types'
import type {
  PluginApiUninstallRequest,
  PluginApiUninstallResponse,
  PluginFileTreeNode
} from '@talex-touch/utils/transport/events/types'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createPluginSdk } from '@talex-touch/utils/transport/sdk/domains/plugin'
import {
  pluginSecretCleanupExecuteEvent,
  pluginSecretCleanupInspectEvent,
  type PluginSecretCleanupRequest,
  type PluginSecretCleanupResult,
  type PluginSecretCleanupSummary
} from '~/modules/plugin/plugin-secret-cleanup-events'
import { createRendererLogger } from '~/utils/renderer-log'

type PluginStateCallback = (event: PluginStateEvent) => void
type PluginCallback = (plugin: ITouchPlugin) => void

const transport = useTuffTransport()
const pluginTransportSdk = createPluginSdk(transport)
const pollingService = PollingService.getInstance()
const pluginSdkLog = createRendererLogger('PluginSDK')

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function cloneManifestForTransport(
  manifest: Record<string, unknown>
): Record<string, unknown> | null {
  try {
    return JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>
  } catch (error) {
    pluginSdkLog.error('Manifest payload is not JSON serializable', error)
    return null
  }
}

class PluginSDK {
  private subscribers: Set<PluginStateCallback> = new Set()
  private pluginSubscribers: Map<string, Set<PluginCallback>> = new Map()
  private initialized = false
  private initRetryTaskId: string | null = null
  private transportDisposers: Array<() => void> = []

  constructor() {
    this.initializeEventListener()
  }

  /**
   * Initialize the global state change event listener
   */
  private initializeEventListener(): void {
    if (this.initialized) return

    const localDisposers: Array<() => void> = []

    try {
      localDisposers.push(
        pluginTransportSdk.onStateChanged((event) => {
          this.subscribers.forEach((callback) => {
            try {
              callback(event)
            } catch (error) {
              pluginSdkLog.error('Error in state change subscriber', error)
            }
          })

          if (
            event.type === 'added' ||
            event.type === 'updated' ||
            event.type === 'status-changed' ||
            event.type === 'readme-updated' ||
            event.type === 'issue-created' ||
            event.type === 'issue-updated' ||
            event.type === 'issue-deleted' ||
            event.type === 'issues-reset'
          ) {
            const pluginName = event.type === 'added' ? event.plugin.name : event.name
            const callbacks = this.pluginSubscribers.get(pluginName)

            if (callbacks && callbacks.size > 0) {
              this.get(pluginName)
                .then((plugin) => {
                  if (plugin) {
                    callbacks.forEach((callback) => {
                      try {
                        callback(plugin)
                      } catch (error) {
                        pluginSdkLog.error('Error in plugin-specific subscriber', error)
                      }
                    })
                  }
                })
                .catch((error) => {
                  pluginSdkLog.error('Failed to fetch plugin data for subscribers', error)
                })
            }
          }
        })
      )

      localDisposers.push(
        pluginTransportSdk.onStatusUpdated(({ plugin: pluginName, status }) => {
          const event: PluginStateEvent = {
            type: 'status-changed',
            name: pluginName,
            status
          }

          this.subscribers.forEach((callback) => {
            try {
              callback(event)
            } catch (error) {
              pluginSdkLog.error('Error in status update subscriber', error)
            }
          })

          const callbacks = this.pluginSubscribers.get(pluginName)
          if (callbacks && callbacks.size > 0) {
            this.get(pluginName)
              .then((plugin) => {
                if (plugin) {
                  callbacks.forEach((callback) => {
                    try {
                      callback(plugin)
                    } catch (error) {
                      pluginSdkLog.error('Error in plugin-specific status subscriber', error)
                    }
                  })
                }
              })
              .catch((error) => {
                pluginSdkLog.error('Failed to fetch plugin data for status subscribers', error)
              })
          }
        })
      )

      this.transportDisposers.push(...localDisposers)
      this.initialized = true
    } catch (error) {
      localDisposers.forEach((dispose) => {
        try {
          dispose()
        } catch {
          // ignore listener cleanup errors during retry init
        }
      })
      pluginSdkLog.warn('Transport not ready, scheduling listener init retry', error)
      this.scheduleEventListenerInit()
    }
  }

  private scheduleEventListenerInit(): void {
    if (this.initRetryTaskId) return

    const taskId = `plugin-sdk.channel-check.${Date.now()}`
    this.initRetryTaskId = taskId

    pollingService.register(
      taskId,
      () => {
        if (this.initialized) {
          pollingService.unregister(taskId)
          this.initRetryTaskId = null
          return
        }

        this.initializeEventListener()
        if (this.initialized) {
          pollingService.unregister(taskId)
          this.initRetryTaskId = null
        }
      },
      { interval: 100, unit: 'milliseconds' }
    )
    pollingService.start()

    setTimeout(() => {
      if (this.initRetryTaskId === taskId) {
        pollingService.unregister(taskId)
        this.initRetryTaskId = null
      }
    }, 5000)
  }

  // ============================================
  // Query APIs
  // ============================================

  /**
   * Get list of all plugins with optional filters
   */
  async list(filters?: PluginFilters): Promise<ITouchPlugin[]> {
    try {
      return await pluginTransportSdk.list({ filters })
    } catch (error) {
      pluginSdkLog.error('Failed to list plugins', error)
      return []
    }
  }

  /**
   * Get a specific plugin by name
   */
  async get(name: string): Promise<ITouchPlugin | null> {
    try {
      return await pluginTransportSdk.get({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin', error)
      return null
    }
  }

  /**
   * Get plugin status by name
   */
  async getStatus(name: string): Promise<number> {
    try {
      return await pluginTransportSdk.getStatus({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin status', error)
      throw error
    }
  }

  // ============================================
  // Operation APIs
  // ============================================

  /**
   * Enable a plugin
   */
  async enable(name: string): Promise<boolean> {
    try {
      const response = await pluginTransportSdk.enable({ name })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to enable plugin', error)
      return false
    }
  }

  /**
   * Disable a plugin
   */
  async disable(name: string): Promise<boolean> {
    try {
      const response = await pluginTransportSdk.disable({ name })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to disable plugin', error)
      return false
    }
  }

  /**
   * Reload a plugin
   */
  async reload(name: string): Promise<boolean> {
    try {
      const response = await pluginTransportSdk.reload({ name })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to reload plugin', error)
      return false
    }
  }

  /**
   * Reconnect to dev server for a plugin
   */
  async reconnectDevServer(name: string): Promise<boolean> {
    try {
      const response = await pluginTransportSdk.reconnectDevServer({ pluginName: name })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to reconnect dev server', error)
      return false
    }
  }

  // ============================================
  // Install/Uninstall APIs
  // ============================================

  /**
   * Install a plugin from source
   * @param source - Plugin source URL or path
   * @param options - Install options
   * @returns Success status
   */
  async install(
    source: string,
    options?: {
      hintType?: string
      metadata?: Record<string, unknown>
      clientMetadata?: Record<string, unknown>
    }
  ): Promise<boolean> {
    try {
      const hintType = options?.hintType
      const normalizedHintType =
        hintType === 'github' ||
        hintType === 'npm' ||
        hintType === 'tpex' ||
        hintType === 'file' ||
        hintType === 'dev'
          ? (hintType as PluginProviderType)
          : undefined

      const response = await pluginTransportSdk.install({
        source,
        hintType: normalizedHintType,
        metadata: options?.metadata,
        clientMetadata: options?.clientMetadata
      })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to install plugin', error)
      return false
    }
  }

  /**
   * Uninstall a plugin
   */
  async uninstall(request: PluginApiUninstallRequest): Promise<PluginApiUninstallResponse> {
    return pluginTransportSdk.uninstall(request)
  }

  /**
   * Inspect plugin credential, Secret Vault binding, storage, and temp cleanup counts (zero plaintext).
   */
  async inspectSecretCleanup(name: string): Promise<PluginSecretCleanupSummary | null> {
    try {
      const response = await transport.send(pluginSecretCleanupInspectEvent, { pluginName: name })
      return response?.success && response.summary ? response.summary : null
    } catch (error) {
      pluginSdkLog.warn('Failed to inspect plugin secret cleanup summary', error)
      return null
    }
  }

  /**
   * Execute host-only cleanup for plugin credentials, Secret Vault bindings, temp files, and optional storage.
   */
  async executeSecretCleanup(
    request: PluginSecretCleanupRequest
  ): Promise<PluginSecretCleanupResult | null> {
    try {
      return await transport.send(pluginSecretCleanupExecuteEvent, request)
    } catch (error) {
      pluginSdkLog.error('Failed to execute plugin secret cleanup', error)
      return null
    }
  }

  // ============================================
  // Feature APIs
  // ============================================

  /**
   * Trigger a plugin feature
   * @param request - Feature trigger request
   * @returns Response from the feature
   */
  async triggerFeature(request: TriggerFeatureRequest): Promise<unknown> {
    try {
      return await pluginTransportSdk.triggerFeature(request)
    } catch (error) {
      pluginSdkLog.error('Failed to trigger feature', error)
      throw error
    }
  }

  /**
   * Register a widget renderer for preview or rendering
   */
  async registerWidget(request: RegisterWidgetRequest): Promise<boolean> {
    try {
      const response = await pluginTransportSdk.registerWidget(request)
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to register widget', error)
      return false
    }
  }

  /**
   * Handle input changed event for a feature
   */
  async onInputChanged(request: InputChangedRequest): Promise<void> {
    try {
      await pluginTransportSdk.featureInputChanged(request)
    } catch (error) {
      pluginSdkLog.error('Failed to handle input changed', error)
    }
  }

  // ============================================
  // System APIs
  // ============================================

  /**
   * Open plugin folder in file explorer
   */
  async openFolder(name: string): Promise<void> {
    try {
      await pluginTransportSdk.openFolder({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to open plugin folder', error)
      throw error
    }
  }

  /**
   * Get official plugin list
   * @param force - Force refresh the list
   * @returns Official plugin list
   */
  async getOfficialList(force = false): Promise<unknown[]> {
    try {
      const response = await pluginTransportSdk.getOfficialList({ force })
      return response?.plugins || []
    } catch (error) {
      pluginSdkLog.error('Failed to get official plugin list', error)
      return []
    }
  }

  // ============================================
  // Plugin Details APIs (for PluginInfo page)
  // ============================================

  /**
   * Get plugin manifest.json content
   * @param name - Plugin name
   * @returns Manifest object
   */
  async getManifest(name: string): Promise<Record<string, unknown> | null> {
    try {
      return await pluginTransportSdk.getManifest({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin manifest', error)
      return null
    }
  }

  /**
   * Save plugin manifest.json and optionally reload
   * @param name - Plugin name
   * @param manifest - Manifest content to save
   * @param reload - Whether to reload the plugin after saving (default: true)
   * @returns Success status
   */
  async saveManifest(
    name: string,
    manifest: Record<string, unknown>,
    reload = true
  ): Promise<boolean> {
    try {
      const clonedManifest = cloneManifestForTransport(manifest)
      if (!clonedManifest) {
        return false
      }

      const response = await pluginTransportSdk.saveManifest({
        name,
        manifest: clonedManifest,
        reload
      })
      return response?.success || false
    } catch (error) {
      pluginSdkLog.error('Failed to save plugin manifest', error)
      return false
    }
  }

  async saveWidgetFile(
    name: string,
    widgetPath: string,
    source: string,
    options?: { overwrite?: boolean }
  ): Promise<{ success: boolean; error?: string; relativePath?: string }> {
    try {
      return await pluginTransportSdk.saveWidgetFile({
        name,
        widgetPath,
        source,
        overwrite: options?.overwrite
      })
    } catch (error) {
      pluginSdkLog.error('Failed to save widget file', error)
      return { success: false, error: 'SAVE_WIDGET_FILE_FAILED' }
    }
  }

  /**
   * Get plugin paths (pluginPath, dataPath, configPath, logsPath, tempPath)
   * @param name - Plugin name
   * @returns Plugin paths object
   */
  async getPaths(name: string): Promise<{
    pluginPath: string
    dataPath: string
    configPath: string
    logsPath: string
    tempPath: string
  } | null> {
    try {
      return await pluginTransportSdk.getPaths({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin paths', error)
      return null
    }
  }

  async getFileTree(name: string): Promise<PluginFileTreeNode[]> {
    try {
      return await pluginTransportSdk.getFileTree({ name })
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin file tree', error)
      return []
    }
  }

  /**
   * Open a specific plugin path in file explorer
   * @param name - Plugin name
   * @param pathType - Type of path to open: 'plugin' | 'data' | 'config' | 'logs' | 'temp'
   * @returns Success status and opened path
   */
  async openPath(
    name: string,
    pathType: 'plugin' | 'data' | 'config' | 'logs' | 'temp'
  ): Promise<{ success: boolean; path?: string }> {
    try {
      const response = await pluginTransportSdk.openPath({ name, pathType })
      return response || { success: false }
    } catch (error) {
      pluginSdkLog.error('Failed to open plugin path', error)
      return { success: false }
    }
  }

  async revealPath(name: string, path: string): Promise<{ success: boolean; path?: string }> {
    try {
      const response = await pluginTransportSdk.revealPath({ name, path })
      return { success: response?.success ?? false, path: response?.path }
    } catch (error) {
      pluginSdkLog.error('Failed to reveal plugin path', error)
      return { success: false }
    }
  }

  /**
   * Get plugin performance metrics
   * @param name - Plugin name
   * @returns Performance metrics object
   */
  async getPerformance(name: string): Promise<{
    storage: {
      totalSize: number
      fileCount: number
      dirCount: number
      maxSize: number
      usagePercent: number
    }
    performance: {
      loadTime: number
      memoryUsage: number
      cpuUsage: number
      lastActiveTime: number
    }
  } | null> {
    try {
      const response = await pluginTransportSdk.getPerformance({ name })
      if (!isRecord(response)) {
        return null
      }

      const storage = response.storage
      const performance = response.performance

      if (!isRecord(storage) || !isRecord(performance)) {
        return null
      }

      if (
        !isNumber(storage.totalSize) ||
        !isNumber(storage.fileCount) ||
        !isNumber(storage.dirCount) ||
        !isNumber(storage.maxSize) ||
        !isNumber(storage.usagePercent)
      ) {
        return null
      }

      if (
        !isNumber(performance.loadTime) ||
        !isNumber(performance.memoryUsage) ||
        !isNumber(performance.cpuUsage) ||
        !isNumber(performance.lastActiveTime)
      ) {
        return null
      }

      return response as {
        storage: {
          totalSize: number
          fileCount: number
          dirCount: number
          maxSize: number
          usagePercent: number
        }
        performance: {
          loadTime: number
          memoryUsage: number
          cpuUsage: number
          lastActiveTime: number
        }
      }
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin performance', error)
      return null
    }
  }

  /**
   * Get plugin runtime stats (workers/memory/uptime)
   * @param name - Plugin name
   */
  async getRuntimeStats(name: string): Promise<{
    startedAt: number
    uptimeMs: number
    requestCount: number
    lastActiveAt: number
    workers: {
      threadCount: number
      uiProcessCount: number
      windowCount: number
      cachedViewCount: number
      divisionBoxViewCount: number
    }
    usage: {
      memoryBytes: number
      cpuPercent: number
    }
  } | null> {
    try {
      const response = await pluginTransportSdk.getRuntimeStats({ name })
      if (!isRecord(response)) {
        return null
      }

      const workers = response.workers
      const usage = response.usage

      if (!isRecord(workers) || !isRecord(usage)) {
        return null
      }

      if (
        !isNumber(response.startedAt) ||
        !isNumber(response.uptimeMs) ||
        !isNumber(response.requestCount) ||
        !isNumber(response.lastActiveAt)
      ) {
        return null
      }

      if (
        !isNumber(workers.threadCount) ||
        !isNumber(workers.uiProcessCount) ||
        !isNumber(workers.windowCount) ||
        !isNumber(workers.cachedViewCount) ||
        !isNumber(workers.divisionBoxViewCount)
      ) {
        return null
      }

      if (!isNumber(usage.memoryBytes) || !isNumber(usage.cpuPercent)) {
        return null
      }

      return response as {
        startedAt: number
        uptimeMs: number
        requestCount: number
        lastActiveAt: number
        workers: {
          threadCount: number
          uiProcessCount: number
          windowCount: number
          cachedViewCount: number
          divisionBoxViewCount: number
        }
        usage: {
          memoryBytes: number
          cpuPercent: number
        }
      }
    } catch (error) {
      pluginSdkLog.error('Failed to get plugin runtime stats', error)
      return null
    }
  }

  // ============================================
  // Subscription APIs
  // ============================================

  /**
   * Subscribe to all plugin state changes
   * @returns Unsubscribe function
   */
  subscribe(callback: PluginStateCallback): () => void {
    this.initializeEventListener()
    this.subscribers.add(callback)

    return () => {
      this.subscribers.delete(callback)
    }
  }

  /**
   * Subscribe to a specific plugin's state changes
   * @returns Unsubscribe function
   */
  subscribePlugin(name: string, callback: PluginCallback): () => void {
    this.initializeEventListener()
    if (!this.pluginSubscribers.has(name)) {
      this.pluginSubscribers.set(name, new Set())
    }

    const callbacks = this.pluginSubscribers.get(name)!
    callbacks.add(callback)

    return () => {
      callbacks.delete(callback)
      if (callbacks.size === 0) {
        this.pluginSubscribers.delete(name)
      }
    }
  }
}

// Export singleton instance
export const pluginSDK = new PluginSDK()
