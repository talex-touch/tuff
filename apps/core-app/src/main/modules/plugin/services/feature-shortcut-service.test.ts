import type { IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  plugins: new Map<string, ITouchPlugin>(),
  activateProviders: vi.fn(async () => undefined),
  deactivateProviders: vi.fn(async () => undefined),
  getActivationState: vi.fn(() => null as unknown[] | null),
  trigger: vi.fn(() => true),
  exitUIMode: vi.fn(),
  syncActivationState: vi.fn(),
  loadPluginView: vi.fn(async () => ({}) as unknown),
  createTuffItem: vi.fn((plugin: ITouchPlugin, feature: IPluginFeature) => ({
    id: `${plugin.name}/${feature.id}`,
    source: {
      type: 'plugin',
      id: 'plugin-features',
      name: 'Plugin Features'
    },
    kind: 'feature',
    render: {
      mode: 'default',
      basic: {
        title: feature.name,
        subtitle: feature.desc
      }
    },
    meta: {
      pluginName: plugin.name,
      featureId: feature.id
    }
  })),
  coreBoxState: {
    showCoreBox: false,
    isUIMode: false,
    currentFeature: null as IPluginFeature | null,
    currentPluginName: null as string | null
  }
}))

vi.mock('../../box-tool/core-box/manager', () => ({
  coreBoxManager: {
    get showCoreBox() {
      return mocks.coreBoxState.showCoreBox
    },
    get isUIMode() {
      return mocks.coreBoxState.isUIMode
    },
    getCurrentFeature: () => mocks.coreBoxState.currentFeature,
    getCurrentPluginName: () => mocks.coreBoxState.currentPluginName,
    searchEngine: {
      activateProviders: mocks.activateProviders,
      deactivateProviders: mocks.deactivateProviders,
      getActivationState: mocks.getActivationState
    },
    trigger: mocks.trigger,
    exitUIMode: mocks.exitUIMode,
    syncActivationState: mocks.syncActivationState
  }
}))

vi.mock('../plugin-module', () => ({
  pluginModule: {
    pluginManager: {
      plugins: mocks.plugins
    }
  }
}))

vi.mock('../view/plugin-view-loader', () => ({
  PluginViewLoader: {
    loadPluginView: mocks.loadPluginView
  }
}))

vi.mock('../adapters/plugin-features-adapter', () => ({
  default: {
    createTuffItem: mocks.createTuffItem
  }
}))

import { resolveFeatureShortcutMode, triggerFeatureShortcut } from './feature-shortcut-service'

function registerMockPlugin(name: string, features: IPluginFeature[]): ITouchPlugin {
  const triggerFeature = vi.fn(async () => ({ accepted: true, shouldActivate: false }))
  const plugin = {
    name,
    status: PluginStatus.ACTIVE,
    icon: { type: 'file', value: 'assets/logo.svg' },
    getFeature: (id: string) => features.find((item) => item.id === id) ?? null,
    triggerFeature
  } as unknown as ITouchPlugin
  mocks.plugins.set(name, plugin)
  return plugin
}

function createFeature(overrides: Partial<IPluginFeature>): IPluginFeature {
  return {
    id: 'clipboard-history',
    name: 'Clipboard History',
    desc: 'Browse clipboard history',
    icon: { type: 'file', value: 'assets/logo.svg' },
    push: false,
    platform: {},
    commands: [],
    interaction: { type: 'webcontent', path: '/history' },
    ...overrides
  }
}

describe('feature-shortcut-service', () => {
  beforeEach(() => {
    mocks.plugins.clear()
    mocks.activateProviders.mockReset().mockResolvedValue(undefined)
    mocks.deactivateProviders.mockReset().mockResolvedValue(undefined)
    mocks.getActivationState.mockReset().mockReturnValue(null)
    mocks.trigger.mockReset().mockReturnValue(true)
    mocks.exitUIMode.mockReset()
    mocks.syncActivationState.mockReset()
    mocks.loadPluginView.mockReset().mockResolvedValue({})
    mocks.createTuffItem.mockClear()
    mocks.coreBoxState.showCoreBox = false
    mocks.coreBoxState.isUIMode = false
    mocks.coreBoxState.currentFeature = null
    mocks.coreBoxState.currentPluginName = null
  })

  it('activates provider and syncs hideResults UI mode before opening a webcontent feature', async () => {
    const feature = createFeature({
      interaction: { type: 'webcontent', path: '/history', showInput: true }
    })
    registerMockPlugin('clipboard-history', [feature])

    expect(resolveFeatureShortcutMode(feature)).toBe('toggle')

    const ok = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(ok).toBe(true)

    expect(mocks.activateProviders).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'plugin-features',
        name: 'clipboard-history',
        hideResults: true,
        showInput: true,
        meta: expect.objectContaining({
          pluginName: 'clipboard-history',
          featureId: 'clipboard-history',
          feature: expect.objectContaining({
            id: 'clipboard-history/clipboard-history',
            source: expect.objectContaining({ id: 'plugin-features' })
          })
        })
      })
    ])
    expect(mocks.syncActivationState).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'plugin-features',
        hideResults: true
      })
    ])
    expect(mocks.trigger).toHaveBeenCalledWith(true, { triggeredByShortcut: true })
    expect(mocks.loadPluginView).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'clipboard-history' }),
      feature,
      expect.objectContaining({
        text: '',
        shortcut: expect.objectContaining({
          id: 'feature.clipboard-history.clipboard-history',
          source: 'global-shortcut',
          boxVisible: false,
          isCurrentFeature: false
        })
      })
    )
  })

  it('toggles CoreBox closed when pressing the same shortcut while its webcontent view is active', async () => {
    const feature = createFeature({})
    registerMockPlugin('clipboard-history', [feature])

    mocks.coreBoxState.showCoreBox = true
    mocks.coreBoxState.isUIMode = true
    mocks.coreBoxState.currentFeature = feature
    mocks.coreBoxState.currentPluginName = 'clipboard-history'

    const ok = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(ok).toBe(true)
    expect(mocks.deactivateProviders).toHaveBeenCalledTimes(1)
    expect(mocks.exitUIMode).toHaveBeenCalledTimes(1)
    expect(mocks.syncActivationState).toHaveBeenCalledWith(null)
    expect(mocks.trigger).toHaveBeenCalledWith(false, { triggeredByShortcut: true })
    expect(mocks.loadPluginView).not.toHaveBeenCalled()
  })

  it('keeps opening on every press when shortcutMode is activate', async () => {
    const feature = createFeature({ shortcutMode: 'activate' })
    registerMockPlugin('clipboard-history', [feature])

    mocks.coreBoxState.showCoreBox = true
    mocks.coreBoxState.isUIMode = true
    mocks.coreBoxState.currentFeature = feature
    mocks.coreBoxState.currentPluginName = 'clipboard-history'

    const ok = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(ok).toBe(true)
    expect(mocks.exitUIMode).not.toHaveBeenCalled()
    expect(mocks.trigger).toHaveBeenCalledWith(true, { triggeredByShortcut: true })
    expect(mocks.loadPluginView).toHaveBeenCalledTimes(1)
  })

  it('dispatches shortcut trigger context directly to plugin without toggling CoreBox when shortcutMode is event', async () => {
    const feature = createFeature({
      id: 'quick-toggle',
      name: 'Quick Toggle',
      desc: 'Plugin-owned shortcut logic',
      shortcutMode: 'event',
      interaction: { type: 'webcontent', path: '/panel' }
    })
    const plugin = registerMockPlugin('demo-plugin', [feature])

    mocks.coreBoxState.showCoreBox = true
    mocks.coreBoxState.isUIMode = true
    mocks.coreBoxState.currentFeature = feature
    mocks.coreBoxState.currentPluginName = 'demo-plugin'

    const ok = await triggerFeatureShortcut('feature.demo-plugin.quick-toggle')
    expect(ok).toBe(true)
    expect(mocks.trigger).not.toHaveBeenCalled()
    expect(mocks.exitUIMode).not.toHaveBeenCalled()
    expect(mocks.loadPluginView).not.toHaveBeenCalled()
    expect(plugin.triggerFeature).toHaveBeenCalledWith(
      feature,
      expect.objectContaining({
        text: '',
        shortcut: {
          id: 'feature.demo-plugin.quick-toggle',
          source: 'global-shortcut',
          boxVisible: true,
          isCurrentFeature: true
        }
      })
    )
  })

  it('rolls back activation state if webcontent view loading fails', async () => {
    const feature = createFeature({
      id: 'broken-view',
      name: 'Broken View',
      desc: 'Fails to load',
      interaction: { type: 'webcontent', path: '/missing' }
    })
    registerMockPlugin('broken-plugin', [feature])
    mocks.loadPluginView.mockRejectedValueOnce(new Error('load failed'))

    const ok = await triggerFeatureShortcut('feature.broken-plugin.broken-view')
    expect(ok).toBe(false)
    expect(mocks.deactivateProviders).toHaveBeenCalledTimes(1)
    expect(mocks.syncActivationState).toHaveBeenLastCalledWith(null)
  })

  it('rolls back activation state and returns false if loadPluginView returns null', async () => {
    const feature = createFeature({
      id: 'null-view',
      name: 'Null View',
      desc: 'Unresolvable path',
      interaction: { type: 'webcontent', path: '   ' }
    })
    registerMockPlugin('broken-plugin', [feature])
    mocks.loadPluginView.mockResolvedValueOnce(null)

    const ok = await triggerFeatureShortcut('feature.broken-plugin.null-view')
    expect(ok).toBe(false)
    expect(mocks.deactivateProviders).toHaveBeenCalledTimes(1)
    expect(mocks.syncActivationState).toHaveBeenLastCalledWith(null)
  })

  it('clears activation when push feature trigger returns accepted: false, but preserves accepted: true / shouldActivate: false', async () => {
    const pushFeature = createFeature({
      id: 'push-search',
      name: 'Push Search',
      desc: 'Pushes items',
      push: true,
      interaction: undefined
    })
    const plugin = registerMockPlugin('push-plugin', [pushFeature])
    vi.mocked(plugin.triggerFeature).mockResolvedValueOnce({
      accepted: false,
      shouldActivate: false
    })

    const rejected = await triggerFeatureShortcut('feature.push-plugin.push-search')
    expect(rejected).toBe(false)
    expect(mocks.deactivateProviders).toHaveBeenCalledTimes(1)
    expect(mocks.syncActivationState).toHaveBeenLastCalledWith(null)

    mocks.deactivateProviders.mockClear()
    mocks.syncActivationState.mockClear()
    vi.mocked(plugin.triggerFeature).mockResolvedValueOnce({
      accepted: true,
      shouldActivate: false
    })

    const accepted = await triggerFeatureShortcut('feature.push-plugin.push-search')
    expect(accepted).toBe(true)
    expect(mocks.deactivateProviders).not.toHaveBeenCalled()
    expect(mocks.syncActivationState).toHaveBeenLastCalledWith([
      expect.objectContaining({
        id: 'plugin-features',
        hideResults: false,
        meta: expect.objectContaining({
          pluginName: 'push-plugin',
          featureId: 'push-search',
          feature: expect.objectContaining({
            source: expect.objectContaining({ id: 'plugin-features' })
          })
        })
      })
    ])
  })

  it('wakes dormant webcontent plugins via ensureRuntimeActive before loading the view and rolls back if activation fails', async () => {
    const feature = createFeature({
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/history', showInput: true }
    })
    const plugin = registerMockPlugin('clipboard-history', [feature]) as ITouchPlugin & {
      ensureRuntimeActive: ReturnType<typeof vi.fn>
    }
    const callOrder: string[] = []
    plugin.ensureRuntimeActive = vi.fn(async () => {
      callOrder.push('ensureRuntimeActive')
      return true
    })
    mocks.loadPluginView.mockImplementationOnce(async () => {
      callOrder.push('loadPluginView')
      return {}
    })

    const ok = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(ok).toBe(true)
    expect(callOrder).toEqual(['ensureRuntimeActive', 'loadPluginView'])

    mocks.deactivateProviders.mockClear()
    mocks.syncActivationState.mockClear()
    mocks.loadPluginView.mockClear()
    plugin.ensureRuntimeActive.mockResolvedValueOnce(false)

    const failed = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(failed).toBe(false)
    expect(mocks.loadPluginView).not.toHaveBeenCalled()
    expect(mocks.deactivateProviders).toHaveBeenCalledTimes(1)
    expect(mocks.syncActivationState).toHaveBeenLastCalledWith(null)
  })

  it('cancels a pending webcontent shortcut open when toggled closed before runtime finishes waking', async () => {
    const feature = createFeature({
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/history', showInput: true }
    })
    const plugin = registerMockPlugin('clipboard-history', [feature]) as ITouchPlugin & {
      ensureRuntimeActive: ReturnType<typeof vi.fn>
    }
    const wake = Promise.withResolvers<boolean>()
    plugin.ensureRuntimeActive = vi.fn(() => wake.promise)

    const pendingOpen = triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    await Promise.resolve()
    await Promise.resolve()

    // User toggles the same shortcut closed while runtime is still waking.
    mocks.coreBoxState.showCoreBox = true
    mocks.getActivationState.mockReturnValueOnce([
      {
        id: 'plugin-features',
        meta: { pluginName: 'clipboard-history', featureId: 'clipboard-history' }
      }
    ])
    const closed = await triggerFeatureShortcut('feature.clipboard-history.clipboard-history')
    expect(closed).toBe(true)

    mocks.loadPluginView.mockClear()
    mocks.syncActivationState.mockClear()
    mocks.deactivateProviders.mockClear()

    // Earlier wake finishes late: must NOT reopen or touch activation state.
    wake.resolve(true)
    await expect(pendingOpen).resolves.toBe(false)
    expect(mocks.loadPluginView).not.toHaveBeenCalled()
    expect(mocks.syncActivationState).not.toHaveBeenCalled()
    expect(mocks.deactivateProviders).not.toHaveBeenCalled()
  })
})
