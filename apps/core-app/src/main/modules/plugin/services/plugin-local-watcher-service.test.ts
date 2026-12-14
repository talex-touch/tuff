import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { describe, expect, it, vi } from 'vitest'
import {
  createLocalPluginWatcherCallbacks,
  createPluginWatcherLifecycle,
  restorePersistedEnabledPlugins
} from './plugin-local-watcher-service'

const silentLog = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}

describe('plugin-local-watcher-service', () => {
  it('restores enabled plugins from dbUtils and auto-enables only disabled ones', async () => {
    const enabledPlugins = new Set<string>()
    const enablePlugin = vi.fn(async () => true)
    const plugins = new Map<string, ITouchPlugin>([
      ['alpha', { name: 'alpha', status: PluginStatus.DISABLED } as ITouchPlugin],
      ['beta', { name: 'beta', status: PluginStatus.ENABLED } as ITouchPlugin]
    ])

    await restorePersistedEnabledPlugins({
      dbUtils: {
        getPluginData: vi.fn(async () => ({
          value: JSON.stringify(['alpha', 'beta', 'missing'])
        })) as never
      },
      plugins,
      enabledPlugins,
      enablePlugin,
      pluginTag: (name) => `[${name}]`,
      log: silentLog
    })

    expect([...enabledPlugins]).toEqual(['alpha', 'beta', 'missing'])
    expect(enablePlugin).toHaveBeenCalledTimes(1)
    expect(enablePlugin).toHaveBeenCalledWith('alpha')
  })

  it('reloads non-dev plugins on manifest change, updates README live, and deduplicates onReady', async () => {
    const broadcast = vi.fn()
    const disable = vi.fn(async () => true)
    const enable = vi.fn(async () => true)
    const plugin = {
      name: 'demo',
      status: PluginStatus.ENABLED,
      dev: { enable: false },
      readme: '',
      disable,
      enable,
      toJSONObject: () => ({ name: 'demo' })
    } as unknown as ITouchPlugin
    const plugins = new Map<string, ITouchPlugin>([['demo', plugin]])
    const loadPlugin = vi.fn(async () => true)
    const unloadPlugin = vi.fn(async () => true)
    const loadPersistedState = vi.fn(async () => undefined)

    const callbacks = createLocalPluginWatcherCallbacks({
      pluginPath: '/plugins',
      transport: { broadcast } as unknown as ITuffTransportMain,
      plugins,
      loadingPlugins: new Set(),
      reloadingPlugins: new Set(),
      initialLoadPromises: [Promise.resolve(true)],
      hasPlugin: (name) => plugins.has(name),
      loadPlugin,
      unloadPlugin,
      loadPersistedState,
      pluginTag: (name) => `[${name}]`,
      log: silentLog,
      existsSync: (target) => target.endsWith('/manifest.json'),
      readFileSync: () => '# Updated Readme'
    })

    // Hidden dotfile ignored
    await callbacks.onFileChange('/plugins/demo/.DS_Store')
    expect(disable).not.toHaveBeenCalled()

    // Manifest change triggers disable -> unload -> load -> broadcast -> re-enable
    await callbacks.onFileChange('/plugins/demo/manifest.json')
    expect(disable).toHaveBeenCalledTimes(1)
    expect(unloadPlugin).toHaveBeenCalledWith('demo')
    expect(loadPlugin).toHaveBeenCalledWith('demo')
    expect(broadcast).toHaveBeenCalledWith(PluginEvents.push.reload, {
      source: 'disk',
      plugin: { name: 'demo' }
    })
    expect(enable).toHaveBeenCalledTimes(1)

    // README change updates readme and broadcasts readme events
    broadcast.mockClear()
    await callbacks.onFileChange('/plugins/demo/README.md')
    expect(plugin.readme).toBe('# Updated Readme')
    expect(broadcast).toHaveBeenCalledWith(PluginEvents.push.reloadReadme, {
      source: 'disk',
      plugin: 'demo',
      readme: '# Updated Readme'
    })

    // Directory remove unloads plugin
    await callbacks.onDirectoryRemove('/plugins/demo')
    expect(unloadPlugin).toHaveBeenCalledTimes(2)

    // onReady runs persisted state restoration once only
    await callbacks.onReady()
    await callbacks.onReady()
    expect(loadPersistedState).toHaveBeenCalledTimes(1)
  })

  it('disposes watchers and resync idempotently, unregisters BEFORE_APP_QUIT, and awaits stopWatching', async () => {
    let stopResolved = false
    let releaseStop!: () => void
    const stopWatching = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseStop = () => {
            stopResolved = true
            resolve()
          }
        })
    )
    const startDevWatcher = vi.fn()
    const stopDevWatcher = vi.fn()
    const startPeriodicResync = vi.fn()
    const stopPeriodicResync = vi.fn()
    const startWatching = vi.fn()
    const loadPlugin = vi.fn(async () => true)
    const quitListeners = new Set<() => void>()

    const lifecycle = createPluginWatcherLifecycle({
      pluginPath: '/plugins',
      pathExists: async () => true,
      startDevWatcher,
      stopDevWatcher,
      startPeriodicResync,
      stopPeriodicResync,
      scanPlugins: async () => ['alpha'],
      loadPlugin,
      initialLoadPromises: [],
      startWatching,
      stopWatching,
      registerBeforeAppQuit: (listener) => {
        quitListeners.add(listener)
      },
      unregisterBeforeAppQuit: (listener) => {
        quitListeners.delete(listener)
      },
      pluginTag: (name) => `[${name}]`,
      log: silentLog,
      onInitError: vi.fn()
    })

    await lifecycle.start()
    expect(startDevWatcher).toHaveBeenCalledTimes(1)
    expect(startPeriodicResync).toHaveBeenCalledTimes(1)
    expect(loadPlugin).toHaveBeenCalledWith('alpha')
    expect(startWatching).toHaveBeenCalledTimes(1)
    expect(quitListeners.size).toBe(1)

    // Calling dispose twice shares one awaited teardown and unregisters the quit listener.
    const firstDispose = lifecycle.dispose()
    const secondDispose = lifecycle.dispose()
    expect(quitListeners.size).toBe(0)
    expect(stopResolved).toBe(false)
    releaseStop()
    await Promise.all([firstDispose, secondDispose])

    expect(stopResolved).toBe(true)
    expect(stopDevWatcher).toHaveBeenCalledTimes(1)
    expect(stopPeriodicResync).toHaveBeenCalledTimes(1)
    expect(stopWatching).toHaveBeenCalledTimes(1)
  })

  it('prevents watcher startup and plugin loading when disposed during async scan', async () => {
    let releaseScan!: (plugins: string[]) => void
    const scanPlugins = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          releaseScan = resolve
        })
    )
    const startDevWatcher = vi.fn()
    const stopDevWatcher = vi.fn()
    const startPeriodicResync = vi.fn()
    const stopPeriodicResync = vi.fn()
    const startWatching = vi.fn()
    const stopWatching = vi.fn(async () => undefined)
    const loadPlugin = vi.fn(async () => true)

    const lifecycle = createPluginWatcherLifecycle({
      pluginPath: '/plugins',
      pathExists: async () => true,
      startDevWatcher,
      stopDevWatcher,
      startPeriodicResync,
      stopPeriodicResync,
      scanPlugins,
      loadPlugin,
      initialLoadPromises: [],
      startWatching,
      stopWatching,
      registerBeforeAppQuit: vi.fn(),
      unregisterBeforeAppQuit: vi.fn(),
      pluginTag: (name) => `[${name}]`,
      log: silentLog,
      onInitError: vi.fn()
    })

    const startPromise = lifecycle.start()
    await Promise.resolve()
    await Promise.resolve()

    await lifecycle.dispose()
    releaseScan(['late-plugin'])
    await startPromise

    expect(loadPlugin).not.toHaveBeenCalled()
    expect(startWatching).not.toHaveBeenCalled()
    expect(stopDevWatcher).toHaveBeenCalledTimes(1)
    expect(stopPeriodicResync).toHaveBeenCalledTimes(1)
    expect(stopWatching).toHaveBeenCalledTimes(1)
  })

  it('aborts startup when BEFORE_APP_QUIT fires during pathExists before watchers start', async () => {
    let releasePathExists!: (exists: boolean) => void
    const pathExists = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          releasePathExists = resolve
        })
    )
    const startDevWatcher = vi.fn()
    const stopDevWatcher = vi.fn()
    const startPeriodicResync = vi.fn()
    const stopPeriodicResync = vi.fn()
    const scanPlugins = vi.fn(async () => ['early-plugin'])
    const loadPlugin = vi.fn(async () => true)
    const startWatching = vi.fn()
    const stopWatching = vi.fn(async () => undefined)
    const quitListeners = new Set<() => void>()

    const lifecycle = createPluginWatcherLifecycle({
      pluginPath: '/plugins',
      pathExists,
      startDevWatcher,
      stopDevWatcher,
      startPeriodicResync,
      stopPeriodicResync,
      scanPlugins,
      loadPlugin,
      initialLoadPromises: [],
      startWatching,
      stopWatching,
      registerBeforeAppQuit: (listener) => {
        quitListeners.add(listener)
      },
      unregisterBeforeAppQuit: (listener) => {
        quitListeners.delete(listener)
      },
      pluginTag: (name) => `[${name}]`,
      log: silentLog,
      onInitError: vi.fn()
    })

    const startPromise = lifecycle.start()
    expect(quitListeners.size).toBe(1)

    // Fire BEFORE_APP_QUIT while pathExists is still pending.
    for (const listener of [...quitListeners]) listener()
    expect(quitListeners.size).toBe(0)

    releasePathExists(true)
    await startPromise

    expect(startDevWatcher).not.toHaveBeenCalled()
    expect(startPeriodicResync).not.toHaveBeenCalled()
    expect(scanPlugins).not.toHaveBeenCalled()
    expect(loadPlugin).not.toHaveBeenCalled()
    expect(startWatching).not.toHaveBeenCalled()
    expect(stopDevWatcher).toHaveBeenCalledTimes(1)
    expect(stopPeriodicResync).toHaveBeenCalledTimes(1)
    expect(stopWatching).toHaveBeenCalledTimes(1)
  })
})
