import path from 'node:path'
import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import fse from 'fs-extra'
import type { DbUtils } from '../../../db/utils'
import type { TouchPlugin } from '../plugin'

export interface LocalPluginWatcherLogger {
  info: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface RestorePersistedPluginsDeps {
  dbUtils: Pick<DbUtils, 'getPluginData'>
  plugins: Map<string, ITouchPlugin>
  enabledPlugins: Set<string>
  enablePlugin: (pluginName: string) => Promise<boolean>
  pluginTag: (name: string) => string
  log: LocalPluginWatcherLogger
}

/**
 * Restores persisted `enabled_plugins` from SQLite and auto-enables disabled plugins through
 * the manager's permission-gated `enablePlugin` flow.
 */
export async function restorePersistedEnabledPlugins(
  deps: RestorePersistedPluginsDeps
): Promise<void> {
  deps.log.info('Attempting to load persisted plugin states...')
  try {
    const data = await deps.dbUtils.getPluginData('internal:plugin-module', 'enabled_plugins')
    if (data && data.value) {
      const enabled = JSON.parse(data.value) as string[]
      deps.enabledPlugins.clear()
      enabled.forEach((p) => deps.enabledPlugins.add(p))
      deps.log.info(
        `Loaded ${enabled.length} enabled plugin(s) from database:`,
        enabled.map(deps.pluginTag).join(' ')
      )

      for (const pluginName of deps.enabledPlugins) {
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
            deps.log.debug('Auto-enabling plugin', deps.pluginTag(pluginName))

            // Go through manager-level enable flow to enforce permission gating.
            await deps.enablePlugin(pluginName)

            deps.log.debug('Auto-enable complete', deps.pluginTag(pluginName))
          } catch (e) {
            deps.log.error('Failed to auto-enable plugin', deps.pluginTag(pluginName), e)
          }
        }
      }
    } else {
      deps.log.debug('No persisted plugin state found in database.')
    }
  } catch (error) {
    deps.log.error('Failed to load persisted plugin state:', error)
  }
}

export interface LocalPluginWatcherCallbacksDeps {
  pluginPath: string
  transport: ITuffTransportMain
  plugins: Map<string, ITouchPlugin>
  loadingPlugins: Set<string>
  reloadingPlugins: Set<string>
  initialLoadPromises: Promise<boolean>[]
  hasPlugin: (pluginName: string) => boolean
  loadPlugin: (pluginName: string) => Promise<boolean>
  unloadPlugin: (pluginName: string) => Promise<boolean>
  loadPersistedState: () => Promise<void>
  onInitialPluginsLoaded?: () => void
  pluginTag: (name: string) => string
  log: LocalPluginWatcherLogger
  existsSync?: (targetPath: string) => boolean
  readFileSync?: (targetPath: string, encoding: BufferEncoding) => string
}

const RELOAD_TRIGGER_FILES = new Set(['manifest.json', 'preload.js', 'index.html', 'index.js'])

/**
 * Creates the filesystem watcher callbacks for `LocalPluginProvider` (manifest/entry hot reload,
 * README live updates, directory add/remove, and initial-ready persisted state restoration).
 */
export function createLocalPluginWatcherCallbacks(deps: LocalPluginWatcherCallbacksDeps) {
  const existsSync = deps.existsSync ?? fse.existsSync
  const readFileSync =
    deps.readFileSync ??
    ((targetPath: string, encoding: BufferEncoding) => fse.readFileSync(targetPath, encoding))
  let readyFired = false

  return {
    onFileChange: async (filePath: string) => {
      const baseName = path.basename(filePath)
      if (baseName.indexOf('.') === 0) return

      const pluginName = path.basename(path.dirname(filePath))

      if (deps.loadingPlugins.has(pluginName)) {
        deps.log.debug(
          'File change received while plugin is still loading, ignoring.',
          deps.pluginTag(pluginName),
          'file:',
          baseName
        )
        return
      }

      if (deps.reloadingPlugins.has(pluginName)) {
        deps.log.debug(
          'File change received while plugin is reloading, ignoring.',
          deps.pluginTag(pluginName),
          'file:',
          baseName
        )
        return
      }

      if (!deps.hasPlugin(pluginName)) {
        deps.log.debug(
          'File changed for unknown plugin, triggering load.',
          deps.pluginTag(pluginName)
        )
        await deps.loadPlugin(pluginName)
        return
      }

      let plugin = deps.plugins.get(pluginName) as TouchPlugin

      if (plugin.status === PluginStatus.LOAD_FAILED) {
        deps.log.warn(
          'File change detected but plugin previously failed to load; skipping auto reload.',
          deps.pluginTag(pluginName)
        )
        return
      }

      if (plugin.dev.enable) {
        deps.log.debug(
          'Ignore disk change because plugin is running in dev mode.',
          deps.pluginTag(pluginName)
        )
        return
      }

      deps.log.debug(
        'Detected file change, reloading plugin',
        deps.pluginTag(pluginName),
        'file:',
        baseName
      )

      if (RELOAD_TRIGGER_FILES.has(baseName)) {
        const wasEnabled =
          plugin.status === PluginStatus.ENABLED || plugin.status === PluginStatus.ACTIVE

        if (!(await plugin.disable())) {
          deps.log.warn('Plugin reload blocked by incomplete teardown:', deps.pluginTag(pluginName))
          return
        }
        if (!(await deps.unloadPlugin(pluginName))) return

        await deps.loadPlugin(pluginName)

        plugin = deps.plugins.get(pluginName) as TouchPlugin

        deps.transport.broadcast(PluginEvents.push.reload, {
          source: 'disk',
          plugin: plugin.toJSONObject()
        })

        deps.log.debug(
          'plugin reload event sent',
          deps.pluginTag(pluginName),
          'wasEnabled:',
          wasEnabled
        )

        if (wasEnabled) {
          await plugin.enable()
        }
      } else if (baseName === 'README.md') {
        const nextReadme = readFileSync(filePath, 'utf-8')
        if (typeof plugin.invalidateReadmeCache === 'function') {
          plugin.invalidateReadmeCache(nextReadme)
        } else {
          plugin.readme = nextReadme
        }

        deps.transport.broadcast(PluginEvents.push.reloadReadme, {
          source: 'disk',
          plugin: pluginName,
          readme: plugin.readme
        })
        deps.transport.broadcast(PluginEvents.push.stateChanged, {
          type: 'readme-updated',
          name: pluginName,
          readme: plugin.readme
        })
      } else {
        deps.log.warn(
          'File change detected but ignored (not a tracked file):',
          deps.pluginTag(pluginName),
          baseName
        )
      }
    },

    onDirectoryAdd: async (dirPath: string) => {
      if (!existsSync(`${dirPath}/manifest.json`)) return
      const pluginName = path.basename(dirPath)

      if (pluginName.includes('.') || pluginName.includes('\\') || pluginName.includes('/')) {
        deps.log.warn('Detected new directory with invalid plugin name, ignoring.', pluginName)
        return
      }

      deps.log.info('Plugin directory added', deps.pluginTag(pluginName))

      if (deps.hasPlugin(pluginName)) {
        deps.log.debug('Reload existing plugin after directory add', deps.pluginTag(pluginName))
        deps.transport.broadcast(PluginEvents.push.reload, {
          source: 'disk',
          plugin: pluginName
        })
        return
      }

      deps.initialLoadPromises.push(deps.loadPlugin(pluginName))
    },

    onDirectoryRemove: async (dirPath: string) => {
      const pluginName = path.basename(dirPath)
      deps.log.warn('Plugin directory removed', deps.pluginTag(pluginName))

      if (!deps.hasPlugin(pluginName)) return
      await deps.unloadPlugin(pluginName)
    },

    onReady: async () => {
      if (readyFired) {
        deps.log.debug('File watcher ready event already processed, skipping duplicate')
        return
      }
      readyFired = true
      deps.log.info('File watcher ready for changes.', deps.pluginPath)
      deps.log.debug(
        `Waiting for ${deps.initialLoadPromises.length} initial plugin load operation(s)...`
      )
      await Promise.allSettled(deps.initialLoadPromises)
      deps.onInitialPluginsLoaded?.()
      deps.log.info('All initial plugins loaded.')
      await deps.loadPersistedState()
    },

    onError: (error: unknown) => {
      deps.log.error('Watcher error occurred:', error)
    }
  }
}

export interface PluginWatcherLifecycleDeps {
  pluginPath: string
  pathExists: (targetPath: string) => Promise<boolean>
  startDevWatcher: () => void
  stopDevWatcher: () => void
  startPeriodicResync: () => void
  stopPeriodicResync: () => void
  scanPlugins: () => Promise<string[]>
  loadPlugin: (pluginName: string) => Promise<boolean>
  initialLoadPromises: Promise<boolean>[]
  startWatching: () => void
  stopWatching: () => Promise<void> | void
  registerBeforeAppQuit: (listener: () => void) => void
  unregisterBeforeAppQuit: (listener: () => void) => void
  pluginTag: (name: string) => string
  log: LocalPluginWatcherLogger
  onInitError: (error: unknown) => void
}

export interface PluginWatcherLifecycle {
  start: () => Promise<void>
  dispose: () => Promise<void>
  isDisposed: () => boolean
}

/**
 * Coordinates plugin watcher startup and idempotent teardown across both `PluginModule.onDestroy()`
 * and `TalexEvents.BEFORE_APP_QUIT`, preventing watcher/interval leaks if disposal occurs before
 * or during the initial async directory scan.
 */
export function createPluginWatcherLifecycle(
  deps: PluginWatcherLifecycleDeps
): PluginWatcherLifecycle {
  let disposed = false
  let quitListenerRegistered = false
  let disposePromise: Promise<void> | null = null

  const onBeforeAppQuit = (): void => {
    void dispose()
  }

  const dispose = (): Promise<void> => {
    disposed = true
    if (disposePromise) {
      return disposePromise
    }

    if (quitListenerRegistered) {
      quitListenerRegistered = false
      deps.unregisterBeforeAppQuit(onBeforeAppQuit)
    }

    disposePromise = (async () => {
      const errors: unknown[] = []
      try {
        deps.stopDevWatcher()
      } catch (error) {
        errors.push(error)
      }
      try {
        deps.stopPeriodicResync()
      } catch (error) {
        errors.push(error)
      }
      try {
        await deps.stopWatching()
      } catch (error) {
        errors.push(error)
      }
      deps.log.info('Watchers closed.')
      if (errors.length === 1) {
        throw errors[0]
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'PLUGIN_WATCHER_TEARDOWN_FAILED')
      }
    })()

    return disposePromise
  }

  const start = async (): Promise<void> => {
    if (disposed) return
    if (!quitListenerRegistered) {
      deps.registerBeforeAppQuit(onBeforeAppQuit)
      quitListenerRegistered = true
    }
    try {
      const exists = await deps.pathExists(deps.pluginPath)
      if (disposed) return
      if (!exists) {
        if (quitListenerRegistered) {
          quitListenerRegistered = false
          deps.unregisterBeforeAppQuit(onBeforeAppQuit)
        }
        deps.log.warn('Plugin directory does not exist, skip initialization.', deps.pluginPath)
        return
      }

      deps.log.info('Initializing plugin module with root:', deps.pluginPath)

      deps.startDevWatcher()
      deps.startPeriodicResync()

      const initialPlugins = await deps.scanPlugins()
      if (disposed) return

      if (initialPlugins.length === 0) {
        deps.log.info('No external plugins installed yet.')
      } else {
        deps.log.info(
          `Discovered ${initialPlugins.length} plugin(s) on startup:`,
          initialPlugins.map(deps.pluginTag).join(' ')
        )
        for (const pluginName of initialPlugins) {
          if (disposed) return
          deps.initialLoadPromises.push(deps.loadPlugin(pluginName))
        }
      }

      if (disposed) return
      deps.startWatching()
    } catch (error) {
      deps.onInitError(error)
    }
  }

  return {
    start,
    dispose,
    isDisposed: () => disposed
  }
}
