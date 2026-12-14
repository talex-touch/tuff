import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { describe, expect, it, vi } from 'vitest'
import {
  createLocalPluginWatcherCallbacks,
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
})
