import type { IPluginFeature } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  transportMock,
  coreBoxExitUIModeMock,
  coreBoxState,
  viewCacheReleaseMock,
  boxItemClearMock,
  widgetReleaseMock
} = vi.hoisted(() => {
  const keys = new Map<
    string,
    { pluginInstanceId: string; activationGeneration: number; key: string }
  >()
  let seq = 0
  const keyManager = {
    requestKey: vi.fn(
      (name: string, meta: { pluginInstanceId: string; activationGeneration: number }) => {
        seq += 1
        const key = `key-${name}-${seq}`
        keys.set(name, { ...meta, key })
        return key
      }
    ),
    revokeKey: vi.fn((key: string) => {
      for (const [name, value] of keys.entries()) {
        if (value.key === key) {
          keys.delete(name)
          return true
        }
      }
      return false
    }),
    resolveCurrentIdentity: vi.fn((name: string) => {
      const current = keys.get(name)
      return current ? { name, ...current } : undefined
    })
  }
  return {
    keyManagerMock: keyManager,
    transportMock: {
      keyManager,
      broadcast: vi.fn(),
      broadcastPlugin: vi.fn(),
      sendToPlugin: vi.fn(async () => undefined)
    },
    coreBoxExitUIModeMock: vi.fn(),
    coreBoxState: {
      isUIMode: false,
      currentPluginName: null as string | null
    },
    viewCacheReleaseMock: vi.fn(),
    boxItemClearMock: vi.fn(),
    widgetReleaseMock: vi.fn(async () => undefined)
  }
})

vi.mock('electron', () => {
  const electronMock = {
    app: { isPackaged: false, getPath: vi.fn(() => os.tmpdir()) },
    ipcMain: { on: vi.fn(), off: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
    MessageChannelMain: class {}
  }
  return { ...electronMock, default: electronMock }
})

vi.mock('@talex-touch/utils/plugin/node', () => ({
  PluginLoggerManager: class {
    append() {}
    async flush() {}
    async destroy() {}
    getBuffer() {
      return []
    }
    getSessionLogPath() {
      return '/tmp/session.log'
    }
  },
  PluginLogger: class {
    constructor(
      _name: string,
      private readonly manager: unknown
    ) {}
    getManager() {
      return this.manager
    }
    debug() {}
    info() {}
    warn() {}
    error() {}
  }
}))

vi.mock('../box-tool/core-box', () => ({
  getCoreBoxWindow: () => null
}))

vi.mock('../box-tool/core-box/manager', () => ({
  CoreBoxManager: {
    getInstance: () => ({
      get isUIMode() {
        return coreBoxState.isUIMode
      },
      getCurrentPluginName: () => coreBoxState.currentPluginName,
      exitUIMode: coreBoxExitUIModeMock
    })
  }
}))

vi.mock('../box-tool/core-box/view-cache', () => ({
  viewCacheManager: { releasePlugin: viewCacheReleaseMock }
}))

vi.mock('../box-tool/item-sdk', () => ({
  getBoxItemManager: () => ({ clear: boxItemClearMock })
}))

vi.mock('./widget/widget-manager', () => ({
  widgetManager: { releasePlugin: widgetReleaseMock, registerWidget: vi.fn() }
}))

vi.mock('../permission', () => ({
  getPermissionModule: () => null
}))

vi.mock('../box-tool/search-engine/recommendation/plugin-recommendation-api', () => ({
  getPluginRecommendationApi: () => null
}))

import { TuffIconImpl } from '../../core/tuff-icon'
import { PLUGIN_IDLE_HIBERNATION_MS, TouchPlugin } from './plugin'

describe('TouchPlugin lazy dormant activation, dynamic feature cache, idle hibernation & lazy README', () => {
  const createdDirs: string[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    coreBoxState.isUIMode = false
    coreBoxState.currentPluginName = null
    TouchPlugin.setTransport(transportMock as never)
  })

  afterEach(async () => {
    TouchPlugin.setCapabilities(null)
    for (const dir of createdDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  async function createFixturePlugin(options?: {
    name?: string
    activationEvents?: string[]
    withReadme?: boolean
  }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-lazy-test-'))
    createdDirs.push(dir)
    await fs.writeFile(
      path.join(dir, 'index.js'),
      'module.exports = { onFeatureTriggered() {} }',
      'utf-8'
    )
    if (options?.withReadme) {
      await fs.writeFile(path.join(dir, 'README.md'), '# Lazy Readme Content\nHello!', 'utf-8')
    }
    const name = options?.name ?? 'touch-quick-actions'
    const icon = new TuffIconImpl(dir, 'emoji', '⚡')
    const plugin = new TouchPlugin(
      name,
      icon,
      '1.0.0',
      'Quick actions plugin',
      '',
      { enable: false, address: '', source: false },
      dir,
      {},
      { skipDataInit: true }
    )
    plugin.hasReadme = Boolean(options?.withReadme)
    plugin.activationEvents = options?.activationEvents
    return plugin
  }

  function createDynamicFeature(id: string, name: string): IPluginFeature {
    return {
      id,
      name,
      desc: `Dynamic feature ${name}`,
      icon: { type: 'emoji', value: '⚡' },
      push: false,
      platform: {},
      commands: [{ type: 'contain', value: [id] }]
    }
  }

  it('enables dormant with zero runtime startActivation calls, hydrates cached dynamic features, and wakes on first trigger without duplicate-id collisions', async () => {
    const plugin = await createFixturePlugin({ name: 'touch-intelligence', withReadme: true })
    const onFeatureTriggered = vi.fn(async () => true)
    const onDynamicFeaturesChanged = vi.fn()
    const runtimeStates: string[] = []
    const stopActivation = vi.fn(async () => undefined)
    const startActivation = vi.fn(async () => {
      // Simulate touch-intelligence onInit registering the same dynamic feature id/name!
      const added = plugin.addFeature(createDynamicFeature('custom-ai-1', 'Summarize Text'))
      expect(added).toBe(true)
      return {
        activation: plugin.getActivationIdentity(),
        host: {},
        lifecycle: {
          onFeatureTriggered
        }
      }
    })

    TouchPlugin.setCapabilities({
      runtimeService: { startActivation, stopActivation }
    } as never)
    plugin.setLifecycleHooks({
      onRuntimeStateChanged: (_p, next) => runtimeStates.push(next),
      onDynamicFeaturesChanged: (_p, features) => onDynamicFeaturesChanged(features)
    })

    // 1. Lazy boot enable -> ENABLED + dormant, ZERO startActivation / utilityProcess forks!
    const enabled = await plugin.enable({
      lazy: true,
      cachedDynamicFeatures: [createDynamicFeature('custom-ai-1', 'Summarize Text')]
    })
    expect(enabled).toBe(true)
    expect(plugin.status).toBe(PluginStatus.ENABLED)
    expect(plugin.runtimeState).toBe('dormant')
    expect(startActivation).not.toHaveBeenCalled()
    expect(plugin.getFeature('custom-ai-1')).not.toBeNull()

    // 2. toJSONObject strips readme while preserving hasReadme & runtimeState
    const json = plugin.toJSONObject() as Record<string, unknown>
    expect(Object.hasOwn(json, 'readme')).toBe(false)
    expect(json.hasReadme).toBe(true)
    expect(json.runtimeState).toBe('dormant')

    // Lazy loadReadme reads README.md on demand
    await expect(plugin.loadReadme()).resolves.toContain('# Lazy Readme Content')

    // 3. First trigger wakes runtime, removes cached dynamic features before onInit, and runs onFeatureTriggered
    const feature = plugin.getFeature('custom-ai-1')!
    const triggerResult = await plugin.triggerFeature(feature, { text: 'hello', inputs: [] })
    expect(triggerResult).toEqual({ accepted: true, shouldActivate: true })
    expect(startActivation).toHaveBeenCalledTimes(1)
    expect(plugin.runtimeState).toBe('running')
    expect(onFeatureTriggered).toHaveBeenCalledTimes(1)
    expect(onDynamicFeaturesChanged).toHaveBeenCalled()

    // 4. Coalesced active feature input fires onFeatureTriggered ONCE (not twice!) and notifies onInputChanged
    onFeatureTriggered.mockClear()
    const onInputChanged = vi.fn()
    plugin.getFeatureEventUtil().onFeatureLifeCycle(feature.id, {
      onFeatureTriggered: () => undefined,
      onInputChanged
    })
    const activeInputResult = await plugin.triggerActiveFeatureInput(feature, {
      text: 'updated query',
      inputs: []
    })
    expect(activeInputResult).toEqual({ accepted: true, shouldActivate: true })
    expect(onFeatureTriggered).toHaveBeenCalledTimes(1)
    expect(onInputChanged).toHaveBeenCalledWith('updated query')

    // 5. Idle hibernation after 5 minutes stops runtime while keeping status ENABLED + cached feature searchable
    expect(plugin.canHibernate(Date.now(), PLUGIN_IDLE_HIBERNATION_MS)).toBe(false)
    expect(
      plugin.canHibernate(Date.now() + PLUGIN_IDLE_HIBERNATION_MS + 1, PLUGIN_IDLE_HIBERNATION_MS)
    ).toBe(true)
    const hibernated = await plugin.hibernate()
    expect(hibernated).toBe(true)
    expect(plugin.status).toBe(PluginStatus.ENABLED)
    expect(plugin.runtimeState).toBe('hibernated')
    expect(stopActivation).toHaveBeenCalledTimes(1)
    expect(viewCacheReleaseMock).toHaveBeenCalledWith('touch-intelligence')
    expect(plugin.getFeature('custom-ai-1')).not.toBeNull()
    expect(runtimeStates).toEqual(['warming', 'running', 'hibernated'])

    // 6. Re-trigger after hibernation transparently wakes runtime again!
    await plugin.triggerFeature(plugin.getFeature('custom-ai-1')!, {
      text: 'wake again',
      inputs: []
    })
    expect(startActivation).toHaveBeenCalledTimes(2)
    expect(plugin.runtimeState).toBe('running')
  })

  it('eagerly activates plugins declaring activationEvents: ["onStartup"] even when lazy: true is passed', async () => {
    const plugin = await createFixturePlugin({
      name: 'startup-plugin',
      activationEvents: ['onStartup']
    })
    const startActivation = vi.fn(async () => ({
      activation: plugin.getActivationIdentity(),
      host: {},
      lifecycle: {}
    }))
    TouchPlugin.setCapabilities({
      runtimeService: { startActivation, stopActivation: vi.fn(async () => undefined) }
    } as never)

    const enabled = await plugin.enable({ lazy: true })
    expect(enabled).toBe(true)
    expect(startActivation).toHaveBeenCalledTimes(1)
    expect(plugin.runtimeState).toBe('running')
    expect(plugin.canHibernate(Date.now() + PLUGIN_IDLE_HIBERNATION_MS * 2)).toBe(false)
  })

  it('exits UI mode before releasing cached views on crash only when this plugin owns CoreBox UI mode', async () => {
    const plugin = await createFixturePlugin({ name: 'clipboard-history' })
    let onCrashCallback: ((diagnostic: { code: string }) => void) | undefined
    const startActivation = vi.fn(
      async (params: { onCrash?: (diagnostic: { code: string }) => void }) => {
        onCrashCallback = params.onCrash
        return {
          activation: plugin.getActivationIdentity(),
          host: {},
          lifecycle: {}
        }
      }
    )
    TouchPlugin.setCapabilities({
      runtimeService: { startActivation, stopActivation: vi.fn(async () => undefined) }
    } as never)

    await plugin.enable({ lazy: false })
    expect(onCrashCallback).toBeDefined()

    // Another plugin owns UI mode -> must NOT exit its UI mode.
    coreBoxState.isUIMode = true
    coreBoxState.currentPluginName = 'other-plugin'
    onCrashCallback?.({ code: 'PLUGIN_RUNTIME_CRASH' })
    expect(coreBoxExitUIModeMock).not.toHaveBeenCalled()
    expect(viewCacheReleaseMock).toHaveBeenCalledWith('clipboard-history')

    // Re-enable and crash while this plugin owns UI mode -> MUST exit UI mode before releasing cache.
    coreBoxExitUIModeMock.mockClear()
    viewCacheReleaseMock.mockClear()
    await plugin.enable({ lazy: false })
    coreBoxState.isUIMode = true
    coreBoxState.currentPluginName = 'clipboard-history'
    onCrashCallback?.({ code: 'PLUGIN_RUNTIME_CRASH' })
    expect(coreBoxExitUIModeMock).toHaveBeenCalledTimes(1)
    expect(viewCacheReleaseMock).toHaveBeenCalledWith('clipboard-history')
    expect(coreBoxExitUIModeMock.mock.invocationCallOrder[0]).toBeLessThan(
      viewCacheReleaseMock.mock.invocationCallOrder[0]
    )
  })
})
