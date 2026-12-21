import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { IProviderActivate } from '@talex-touch/utils'
import type { IFeatureCommand, IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { CoreBoxInputChangeRequest } from '@talex-touch/utils/transport/events/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TuffInputType } from '@talex-touch/utils'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { isCommandMatch, PluginFeaturesAdapter } from './plugin-features-adapter'
import { pluginModule } from '../plugin-module'
import { PluginViewLoader } from '../view/plugin-view-loader'

const executeRecorderMock = vi.hoisted(() => ({ recordAcceptedExecute: vi.fn(async () => {}) }))

vi.mock('../../box-tool/search-engine/execute-recorder', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordAcceptedExecute: executeRecorderMock.recordAcceptedExecute
}))

const searchEngineHost = {
  getActivationState: vi.fn<() => IProviderActivate[] | null>(() => null),
  activateProviders: vi.fn(),
  deactivateProvider: vi.fn()
}

/** Every adapter under test is attached, mirroring what search-core does at registration. */
function createAdapter(): PluginFeaturesAdapter {
  const adapter = new PluginFeaturesAdapter()
  adapter.attach(searchEngineHost)
  return adapter
}

const featureLogWarn = vi.hoisted(() => vi.fn())

vi.mock('@talex-touch/utils/common/logger', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLogger: () => ({
    warn: featureLogWarn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('../plugin-module', () => ({
  pluginModule: {
    pluginManager: {
      plugins: new Map()
    }
  }
}))

vi.mock('../view/plugin-view-loader', () => ({
  PluginViewLoader: {
    loadPluginView: vi.fn()
  }
}))

const itemActionNotification = vi.hoisted(() => ({ show: vi.fn() }))

vi.mock('../../notification', () => ({
  notificationModule: { showInternalSystemNotification: itemActionNotification.show }
}))

vi.mock('../../../utils/i18n-helper', () => ({
  getLocale: () => 'zh-CN',
  t: (key: string, params?: Record<string, string>) => `${key}:${params?.name ?? ''}`
}))

vi.mock('../../../core/runtime-accessor', () => ({
  getRegisteredMainRuntime: vi.fn(() => ({
    transport: {
      broadcastPlugin: vi.fn()
    }
  }))
}))

vi.mock('../../box-tool/search-engine/utils/resolve-clipboard-inputs', () => ({
  resolveClipboardInputs: vi.fn(async () => ({ resolvedCount: 0, clipboardIds: [] }))
}))

function createPlugin(): ITouchPlugin {
  return {
    name: 'test-plugin',
    icon: { type: 'emoji', value: 'T' }
  } as ITouchPlugin
}

function createFeature(): IPluginFeature {
  return {
    id: 'ai-chat',
    name: 'AI Chat',
    desc: 'Open a model chat provider',
    icon: { type: 'emoji', value: 'C' },
    commands: [],
    platform: ['darwin', 'win32', 'linux'],
    push: false,
    priority: 0
  } as IPluginFeature
}

describe('plugin-features-adapter', () => {
  it('preserves feature match source metadata for cross-provider sorting', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(
      createPlugin(),
      createFeature(),
      [{ start: 0, end: 7 }],
      'token'
    )

    expect(item.meta?.extension?.source).toBe('token')
    expect(item.meta?.extension?.matchResult).toEqual([{ start: 0, end: 7 }])
  })

  it('preserves matched alias metadata for visible token highlighting', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), createFeature(), [], 'token', {
      text: 'Clipboard',
      matchRanges: [{ start: 0, end: 'Clipboard'.length }]
    })

    expect(item.meta?.extension?.matchAlias).toEqual({
      text: 'Clipboard',
      matchResult: [{ start: 0, end: 'Clipboard'.length }]
    })
  })

  it('includes feature id in generated search tokens for alias/id matching', () => {
    const adapter = createAdapter()
    const feature = {
      ...createFeature(),
      id: 'clipboard-history',
      name: '剪贴板历史记录',
      desc: '查看和管理剪贴板历史记录'
    }
    const item = adapter.createTuffItem(createPlugin(), feature)

    expect(item.meta?.extension?.searchTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'clipboard-history', source: 'id' })
      ])
    )
  })

  it('generates typed pinyin evidence for compound Chinese feature names', () => {
    const adapter = createAdapter()
    const feature = {
      ...createFeature(),
      id: 'wechat-message',
      name: '微信消息',
      desc: '发送微信消息'
    }
    const item = adapter.createTuffItem(createPlugin(), feature)

    expect(item.meta?.extension?.searchTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: 'wxxx',
          source: 'initials',
          segments: [
            { tokenStart: 0, tokenEnd: 1, titleStart: 0, titleEnd: 1 },
            { tokenStart: 1, tokenEnd: 2, titleStart: 1, titleEnd: 2 },
            { tokenStart: 2, tokenEnd: 3, titleStart: 2, titleEnd: 3 },
            { tokenStart: 3, tokenEnd: 4, titleStart: 3, titleEnd: 4 }
          ]
        }),
        expect.objectContaining({ value: 'wechat-message', source: 'id' })
      ])
    )
  })

  it('does not force footer hints hidden for plugin feature items by default', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), createFeature())

    expect(item.meta?.footerHints).toBeUndefined()
  })

  it('keeps typed query text for plain non-push features through the index interaction default', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), createFeature())

    expect(item.meta?.interaction).toEqual({ type: 'index', showInput: true })
  })

  it('preserves explicit hidden webcontent input and leaves push features without a default', () => {
    const adapter = createAdapter()
    const hidden = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      interaction: { type: 'webcontent', path: '/manager', showInput: false }
    } as IPluginFeature)
    const pushed = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      push: true
    })

    expect(hidden.meta?.interaction).toEqual({
      type: 'webcontent',
      path: '/manager',
      showInput: false
    })
    expect(pushed.meta?.interaction).toBeUndefined()
  })

  it('preserves explicit color and colorful feature icons for CoreBox rendering', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      icon: { type: 'file', value: 'assets/logo.svg', color: '#22c55e', colorful: true }
    })

    expect(item.render.basic?.icon).toMatchObject({
      type: 'file',
      value: 'assets/logo.svg',
      color: '#22c55e',
      colorful: true
    })
  })

  it('keeps class feature icons in the themed icon branch', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      icon: { type: 'class', value: 'i-ri-clipboard-line' }
    })

    expect(item.render.basic?.icon).toMatchObject({
      type: 'class',
      value: 'i-ri-clipboard-line'
    })
  })

  it('normalizes legacy remixicon values to UnoCSS icon classes', () => {
    const adapter = createAdapter()
    const dashItem = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      icon: { type: 'remixicon' as never, value: 'ri-clipboard-line' }
    })
    const colonItem = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      icon: { type: 'remixicon' as never, value: 'ri:json-line' }
    })

    expect(dashItem.render.basic?.icon).toMatchObject({
      type: 'class',
      value: 'i-ri-clipboard-line'
    })
    expect(colonItem.render.basic?.icon).toMatchObject({
      type: 'class',
      value: 'i-ri-json-line'
    })
  })

  it('honors explicit plugin feature footer hint declarations', () => {
    const adapter = createAdapter()
    const item = adapter.createTuffItem(createPlugin(), {
      ...createFeature(),
      footerHints: {
        primary: {
          visible: true,
          label: 'Run'
        },
        secondary: {
          visible: true,
          label: 'More'
        }
      }
    })

    expect(item.meta?.footerHints?.primary).toMatchObject({
      visible: true,
      label: 'Run'
    })
    expect(item.meta?.footerHints?.secondary).toMatchObject({
      visible: true,
      label: 'More'
    })
  })

  it('does not repopulate feature items for active push features with empty query', async () => {
    const adapter = createAdapter()
    const pushFeature = { ...createFeature(), push: true }
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeature: vi.fn(() => pushFeature),
      getFeatures: vi.fn(() => [pushFeature])
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)
    searchEngineHost.getActivationState.mockReturnValue([
      {
        id: 'plugin-features',
        meta: {
          pluginName: 'test-plugin',
          featureId: pushFeature.id
        }
      }
    ] as IProviderActivate[])

    const result = await adapter.onSearch({ text: '', inputs: [] }, new AbortController().signal)

    expect(result.items).toEqual([])
    expect(result.activate).toHaveLength(1)
    expect(plugin.getFeatures).not.toHaveBeenCalled()
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
    searchEngineHost.getActivationState.mockReturnValue(null)
  })

  it('forwards empty input to active push features', async () => {
    const adapter = createAdapter()
    const pushFeature = { ...createFeature(), push: true }
    const triggerFeature = vi.fn(async () => ({ accepted: true, shouldActivate: true }))
    const triggerInputChanged = vi.fn()
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeature: vi.fn(() => pushFeature),
      triggerFeature,
      triggerInputChanged
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)
    searchEngineHost.getActivationState.mockReturnValue([
      {
        id: 'plugin-features',
        meta: {
          pluginName: 'test-plugin',
          featureId: pushFeature.id
        }
      }
    ] as IProviderActivate[])

    const query = { text: '', inputs: [] }
    const result = await adapter.handleActiveFeatureInput({
      input: '',
      query,
      source: 'renderer'
    } satisfies CoreBoxInputChangeRequest)

    expect(result).toBe(true)
    expect(triggerFeature).toHaveBeenCalledWith(pushFeature, query)
    expect(triggerInputChanged).toHaveBeenCalledWith(pushFeature, query)
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
    searchEngineHost.getActivationState.mockReturnValue(null)
  })

  it('routes pushed item actionId when defaultAction is omitted', async () => {
    const adapter = createAdapter()
    const activation = { id: 'plugin-features', meta: { pluginName: 'test-plugin' } }
    const onItemAction = vi.fn(async () => ({
      externalAction: true,
      shouldActivate: true,
      activation
    }))
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      pluginLifecycle: {
        onItemAction
      }
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    const result = await adapter.onExecute({
      item: {
        id: 'test-plugin/widget-ready',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: {
          pluginName: 'test-plugin',
          actionId: 'copy-answer',
          payload: {
            answer: 'ready answer'
          }
        }
      }
    } as never)

    expect(result).toEqual(activation)
    expect(onItemAction).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          actionId: 'copy-answer',
          payload: expect.objectContaining({
            answer: 'ready answer'
          })
        })
      }),
      { actionId: undefined }
    )
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('counts an item action whose activation decision is false', async () => {
    // Execution and activation are separate facts: the plugin ran the action, it just does not
    // need a surface. That is a successful use the host must count.
    const adapter = createAdapter()
    executeRecorderMock.recordAcceptedExecute.mockClear()
    const onItemAction = vi.fn(async () => ({ shouldActivate: false }))
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      pluginLifecycle: { onItemAction }
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    await adapter.onExecute({
      item: {
        id: 'test-plugin/widget-ready',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: { pluginName: 'test-plugin', actionId: 'run' }
      }
    } as never)

    expect(executeRecorderMock.recordAcceptedExecute).toHaveBeenCalledTimes(1)
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('does not count an item action the plugin refused with a structured failure', async () => {
    // The official plugins signal refusal as `{ success: false, status: 'blocked' }` without
    // throwing. Counting every non-throwing return would inflate a use that never happened.
    const adapter = createAdapter()
    executeRecorderMock.recordAcceptedExecute.mockClear()
    const onItemAction = vi.fn(async () => ({ success: false, status: 'blocked' as const }))
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      pluginLifecycle: { onItemAction }
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    await adapter.onExecute({
      item: {
        id: 'test-plugin/widget-ready',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: { pluginName: 'test-plugin', actionId: 'run' }
      }
    } as never)

    expect(executeRecorderMock.recordAcceptedExecute).not.toHaveBeenCalled()
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('does not count an item action whose callback throws', async () => {
    const adapter = createAdapter()
    executeRecorderMock.recordAcceptedExecute.mockClear()
    const onItemAction = vi.fn(async () => {
      throw new Error('copy failed')
    })
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      pluginLifecycle: { onItemAction }
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    await adapter.onExecute({
      item: {
        id: 'test-plugin/widget-ready',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: { pluginName: 'test-plugin', actionId: 'run' }
      }
    } as never)

    expect(executeRecorderMock.recordAcceptedExecute).not.toHaveBeenCalled()
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('does not count a feature whose trigger reports a structured failure', async () => {
    const adapter = createAdapter()
    executeRecorderMock.recordAcceptedExecute.mockClear()
    const feature = createFeature()
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeature: vi.fn(() => feature),
      triggerFeature: vi.fn(async () => ({ accepted: false, shouldActivate: false }))
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    await adapter.onExecute({
      item: {
        id: `test-plugin/${feature.id}`,
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: { pluginName: 'test-plugin', featureId: feature.id }
      }
    } as never)

    expect(executeRecorderMock.recordAcceptedExecute).not.toHaveBeenCalled()
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('honors explicit hidden input for webcontent features with accepted inputs', async () => {
    const adapter = createAdapter()
    const feature = {
      ...createFeature(),
      acceptedInputTypes: ['text'],
      interaction: {
        type: 'webcontent',
        path: '/manager',
        showInput: false,
        allowInput: false,
        forceMax: true
      }
    } as IPluginFeature
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      issues: [],
      getFeature: vi.fn(() => feature)
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)
    vi.mocked(PluginViewLoader.loadPluginView).mockResolvedValue(undefined)

    const activation = await adapter.onExecute({
      item: {
        id: 'test-plugin/manager',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: {
          pluginName: 'test-plugin',
          featureId: feature.id
        }
      },
      searchResult: {
        query: { text: 'clipboard' },
        items: []
      }
    } as never)

    expect(activation?.showInput).toBe(false)
    expect(activation?.forceMax).toBe(true)
    expect(searchEngineHost.activateProviders).toHaveBeenCalledWith([
      expect.objectContaining({ showInput: false, forceMax: true })
    ])
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('keeps push widget feature activations at normal height by default', async () => {
    const adapter = createAdapter()
    const feature = {
      ...createFeature(),
      push: true,
      interaction: {
        type: 'widget',
        path: 'panel',
        showInput: true,
        allowInput: true
      }
    } as IPluginFeature
    const triggerFeature = vi.fn(async () => ({ accepted: true, shouldActivate: true }))
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeature: vi.fn(() => feature),
      triggerFeature
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    const activation = await adapter.onExecute({
      item: {
        id: 'test-plugin/widget',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: {
          pluginName: 'test-plugin',
          featureId: feature.id
        }
      },
      searchResult: {
        query: { text: 'hello' },
        items: []
      }
    } as never)

    expect(activation?.forceMax).toBe(false)
    expect(searchEngineHost.activateProviders).toHaveBeenCalledWith([
      expect.objectContaining({ forceMax: false, hideResults: false, showInput: true })
    ])
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('propagates forceMax for push widget feature activations', async () => {
    const adapter = createAdapter()
    const feature = {
      ...createFeature(),
      push: true,
      interaction: {
        type: 'widget',
        path: 'panel',
        showInput: true,
        allowInput: true,
        forceMax: true
      }
    } as IPluginFeature
    const triggerFeature = vi.fn(async () => ({ accepted: true, shouldActivate: true }))
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeature: vi.fn(() => feature),
      triggerFeature
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    const activation = await adapter.onExecute({
      item: {
        id: 'test-plugin/widget',
        source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
        kind: 'feature',
        meta: {
          pluginName: 'test-plugin',
          featureId: feature.id
        }
      },
      searchResult: {
        query: { text: 'hello' },
        items: []
      }
    } as never)

    expect(activation?.forceMax).toBe(true)
    expect(searchEngineHost.activateProviders).toHaveBeenCalledWith([
      expect.objectContaining({ forceMax: true, hideResults: false, showInput: true })
    ])
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('matches a URL command on the clipboard only while the input box is empty', async () => {
    const adapter = createAdapter()
    // Shape of the plugin's `browser-direct-*` row: a URL-shaped regex command, no accepted inputs.
    const urlFeature = {
      ...createFeature(),
      id: 'browser-direct-default',
      name: '用 默认浏览器 打开链接',
      desc: '直接用 默认浏览器 打开链接',
      commands: [{ type: 'regex', value: '^\\s*https?://[^\\s]+\\s*$' }]
    } as IPluginFeature
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeatures: vi.fn(() => [urlFeature])
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    const inputs = [{ type: TuffInputType.Text, content: 'https://example.com/copied' }]
    const withEmptyInput = await adapter.onSearch(
      { text: '', inputs },
      new AbortController().signal
    )

    expect(withEmptyInput.items.map((item) => item.meta?.featureId)).toEqual([
      'browser-direct-default'
    ])
    expect(withEmptyInput.items[0].meta?.extension?.source).toBe('command')

    // An explicit query suppresses clipboard-command matching: the URL the user copied earlier
    // must not offer a browser row that outranks what they are typing right now.
    const withTypedInput = await adapter.onSearch(
      { text: 'hello', inputs },
      new AbortController().signal
    )

    expect(withTypedInput.items).toEqual([])
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('keeps only the feature that declares the non-text query input type', async () => {
    const adapter = createAdapter()
    const features = [
      { ...createFeature(), id: 'image-tool', acceptedInputTypes: ['image'] },
      { ...createFeature(), id: 'files-tool', acceptedInputTypes: ['files'] },
      { ...createFeature(), id: 'text-tool' }
    ] as IPluginFeature[]
    const plugin = {
      ...createPlugin(),
      status: PluginStatus.ACTIVE,
      getFeatures: vi.fn(() => features)
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('test-plugin', plugin)

    for (const [type, expectedFeatureId] of [
      [TuffInputType.Image, 'image-tool'],
      [TuffInputType.Files, 'files-tool']
    ] as const) {
      const result = await adapter.onSearch(
        { text: '', inputs: [{ type, content: 'SENTINEL' }] },
        new AbortController().signal
      )

      expect(
        result.items.map((item) => item.meta?.featureId),
        type
      ).toEqual([expectedFeatureId])
      expect(result.items[0].meta?.extension?.source, type).toBe('input')
    }
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })
})

describe('item action message', () => {
  const activation = { id: 'plugin-features', meta: { pluginName: 'test-plugin' } }

  beforeEach(() => {
    itemActionNotification.show.mockReset()
  })

  async function runItemAction(
    onItemAction: () => Promise<unknown>
  ): Promise<IProviderActivate | null> {
    const adapter = createAdapter()
    const plugin = {
      ...createPlugin(),
      displayName: 'Test Plugin',
      status: PluginStatus.ACTIVE,
      pluginLifecycle: { onItemAction }
    } as unknown as ITouchPlugin
    const plugins = pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>
    plugins.set('test-plugin', plugin)
    try {
      return await adapter.onExecute({
        item: {
          id: 'test-plugin/widget-ready',
          source: { type: 'plugin', id: 'plugin-features', name: 'Plugin Features' },
          kind: 'feature',
          meta: { pluginName: 'test-plugin', actionId: 'run' }
        }
      } as never)
    } finally {
      plugins.clear()
    }
  }

  it('shows the message of a finished action as one success notification', async () => {
    await runItemAction(async () => ({ success: true, message: '已复制' }))

    expect(itemActionNotification.show).toHaveBeenCalledTimes(1)
    expect(itemActionNotification.show).toHaveBeenCalledWith({
      title: 'Test Plugin',
      message: '已复制',
      level: 'success',
      system: { silent: true }
    })
  })

  it('shows the message of a refused action as one error notification', async () => {
    await runItemAction(async () => ({
      success: false,
      status: 'blocked',
      message: '缺少 clipboard.write 权限'
    }))

    expect(itemActionNotification.show).toHaveBeenCalledTimes(1)
    expect(itemActionNotification.show).toHaveBeenCalledWith({
      title: 'plugin.notifications.itemActionFailedTitle:Test Plugin',
      message: '缺少 clipboard.write 权限',
      level: 'error',
      system: { silent: false }
    })
  })

  it('treats a failure status without success:false as a failure', async () => {
    await runItemAction(async () => ({ status: 'failed', message: '执行失败' }))

    expect(itemActionNotification.show).toHaveBeenCalledTimes(1)
    expect(itemActionNotification.show.mock.calls[0]?.[0]).toMatchObject({ level: 'error' })
  })

  it('takes success:true over a failure status, as the touch-intelligence stop returns', async () => {
    executeRecorderMock.recordAcceptedExecute.mockClear()

    await runItemAction(async () => ({
      success: true,
      status: 'cancelled',
      message: '已停止生成'
    }))

    expect(itemActionNotification.show).toHaveBeenCalledTimes(1)
    expect(itemActionNotification.show).toHaveBeenCalledWith({
      title: 'Test Plugin',
      message: '已停止生成',
      level: 'success',
      system: { silent: true }
    })
    expect(executeRecorderMock.recordAcceptedExecute).toHaveBeenCalledTimes(1)
  })

  it('shows nothing when the result has no message', async () => {
    await runItemAction(async () => ({ success: true }))
    await runItemAction(async () => ({ success: false, status: 'blocked', reason: 'denied' }))
    await runItemAction(async () => undefined)
    await runItemAction(async () => ({ message: 42 }))

    expect(itemActionNotification.show).not.toHaveBeenCalled()
  })

  it('shows a hostile message as capped one-line text', async () => {
    await runItemAction(async () => ({
      message: `\u202eevil\n\u0000\u001b[2Jtext ${'z'.repeat(1000)}`
    }))

    const request = itemActionNotification.show.mock.calls[0]?.[0]
    expect(request.message).toBe(`evil [2Jtext ${'z'.repeat(187)}…`)
    expect(request.message).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  })

  it('shows the message and still returns the activation the action asked for', async () => {
    const result = await runItemAction(async () => ({
      shouldActivate: true,
      activation,
      message: '已打开'
    }))

    expect(result).toEqual(activation)
    expect(itemActionNotification.show).toHaveBeenCalledTimes(1)
  })

  it('shows nothing when the callback throws', async () => {
    await runItemAction(async () => {
      throw new Error('copy failed: /Users/someone/secret.txt')
    })

    expect(itemActionNotification.show).not.toHaveBeenCalled()
  })

  it('does not let a notification that cannot be shown change the outcome', async () => {
    itemActionNotification.show.mockImplementation(() => {
      throw new Error('notifications unavailable')
    })
    executeRecorderMock.recordAcceptedExecute.mockClear()

    const result = await runItemAction(async () => ({
      shouldActivate: true,
      activation,
      message: '已打开'
    }))

    expect(result).toEqual(activation)
    expect(executeRecorderMock.recordAcceptedExecute).toHaveBeenCalledTimes(1)
  })
})

describe('search engine coupling (#523)', () => {
  const SOURCE = readFileSync(path.join(__dirname, 'plugin-features-adapter.ts'), 'utf8')

  it('does not import the search engine', () => {
    // Positive control: the read must have produced the real file, or the absence check below
    // would pass over an empty string.
    expect(SOURCE).toContain('export class PluginFeaturesAdapter')
    expect(SOURCE.length).toBeGreaterThan(1000)

    // search-core imports this module to register it, so importing back closes the cycle that
    // makes whichever module evaluates second see a half-built binding.
    const imports = SOURCE.split('\n').filter(
      (line) => /^\s*import\b/.test(line) && !/^\s*import\s+type\b/.test(line)
    )

    // Second control, on the filter rather than the read: it has to actually extract value
    // imports, or the assertion below is checking an empty list.
    expect(imports.some((line) => line.includes('@talex-touch/utils'))).toBe(true)

    expect(imports.filter((line) => line.includes('search-engine/search-core'))).toEqual([])
  })

  it('refuses to run before the engine attaches', async () => {
    // The point of throwing rather than no-oping. Under the old cycle a half-initialized import
    // would have registered undefined and plugin features would have quietly stopped appearing
    // in CoreBox with nothing logged; this makes that state impossible to reach silently.
    const detached = new PluginFeaturesAdapter()

    await expect(
      detached.handleActiveFeatureInput({
        query: { text: '' }
      } as unknown as CoreBoxInputChangeRequest)
    ).rejects.toThrow(/attach\(\) must run/)
  })

  it('is satisfied by the shape search-core passes it', () => {
    // Guards the structural interface from drifting into something the real engine does not
    // implement. attach() is typed, so this is really a compile-time check made visible.
    const adapter = new PluginFeaturesAdapter()
    const host = {
      getActivationState: () => null,
      activateProviders: () => {},
      deactivateProvider: () => {}
    }

    expect(() => adapter.attach(host)).not.toThrow()
  })
})

/**
 * Features are declared in `manifest.json` and cross IPC, so `value` can only ever be a string.
 * The matcher cast it to `RegExp` and called `.test`, which threw on every real declaration, and
 * `type: 'function'` had no branch at all so it fell through to a silent `false` (#885).
 */
describe('plugin feature command matching', () => {
  function command(type: IFeatureCommand['type'], value: string | string[]): IFeatureCommand {
    return { type, value }
  }

  it('compiles a regex string pattern instead of throwing on it', () => {
    // The defect: `(command.value as RegExp).test` -> TypeError: value.test is not a function.
    expect(() => isCommandMatch(command('regex', '^calc '), 'calc 1+1')).not.toThrow()
    expect(isCommandMatch(command('regex', '^calc '), 'calc 1+1')).toBe(true)
  })

  it('does not match when the regex does not apply', () => {
    // Guards against a fix that made every regex command match unconditionally.
    expect(isCommandMatch(command('regex', '^calc '), 'weather today')).toBe(false)
  })

  it('accepts an array of regex patterns', () => {
    const cmd = command('regex', ['^calc ', '^convert '])

    expect(isCommandMatch(cmd, 'convert 3kg')).toBe(true)
    expect(isCommandMatch(cmd, 'translate hi')).toBe(false)
  })

  it('ignores an invalid regex pattern rather than throwing', () => {
    featureLogWarn.mockClear()

    expect(isCommandMatch(command('regex', '('), 'anything')).toBe(false)
    expect(featureLogWarn).toHaveBeenCalledWith(expect.stringContaining('invalid regex'))
  })

  it('warns instead of failing silently for the unreachable function type', () => {
    featureLogWarn.mockClear()

    // Still false -- a matcher function genuinely cannot survive manifest JSON or IPC -- but a
    // plugin author now gets told why the feature never matches.
    expect(isCommandMatch(command('function', 'whatever'), 'query')).toBe(false)
    expect(featureLogWarn).toHaveBeenCalledWith(
      expect.stringContaining('does not survive JSON or IPC')
    )
  })

  it('matches over commands by exact keyword or prefix with space', () => {
    const cmd = command('over', ['fy', '翻译', 'translate'])
    expect(isCommandMatch(cmd, 'fy')).toBe(true)
    expect(isCommandMatch(cmd, 'FY')).toBe(true)
    expect(isCommandMatch(cmd, 'fy hello')).toBe(true)
    expect(isCommandMatch(cmd, 'translate text')).toBe(true)
    expect(isCommandMatch(cmd, '翻译 苹果')).toBe(true)
    expect(isCommandMatch(cmd, 'f')).toBe(false)
    expect(isCommandMatch(cmd, 'fyi')).toBe(false)
    expect(isCommandMatch(cmd, 'weather')).toBe(false)
  })

  it('keeps match, contain and over behaving as before', () => {
    expect(isCommandMatch(command('match', 'calc'), 'calc 1+1')).toBe(true)
    expect(isCommandMatch(command('match', 'calc'), 'my calc')).toBe(false)
    expect(isCommandMatch(command('contain', 'calc'), 'my calc')).toBe(true)
    expect(isCommandMatch(command('over', ''), '')).toBe(true)
    expect(isCommandMatch(command('match', ['a', 'b']), 'b thing')).toBe(true)
  })

  it('strips plugin name/displayName from initial webcontent and push feature execution queries', async () => {
    const adapter = createAdapter()
    const triggerFeature = vi.fn(async () => ({ accepted: true, shouldActivate: true }))
    const webFeature = {
      ...createFeature(),
      id: 'translate',
      interaction: { type: 'webcontent', path: '/translate', allowInput: true, showInput: true }
    } as IPluginFeature
    const pushFeature = {
      ...createFeature(),
      id: 'ask',
      push: true
    } as IPluginFeature
    const plugin = {
      ...createPlugin(),
      name: 'touch-translation',
      displayName: 'Touch Translation',
      status: PluginStatus.ENABLED,
      issues: [],
      getFeature: (id: string) =>
        id === 'translate' ? webFeature : id === 'ask' ? pushFeature : null,
      triggerFeature
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set(plugin.name, plugin)
    vi.mocked(PluginViewLoader.loadPluginView).mockClear()

    try {
      await adapter.onExecute({
        item: {
          id: 'touch-translation/translate',
          source: { type: 'plugin', id: 'plugin-features', name: 'Touch Translation' },
          kind: 'feature',
          render: { mode: 'default', basic: { title: 'Translate' } },
          meta: { pluginName: 'touch-translation', featureId: 'translate' }
        },
        searchResult: {
          items: [],
          duration: 1,
          sources: [],
          query: { text: 'touch-translation' }
        }
      })

      expect(PluginViewLoader.loadPluginView).toHaveBeenCalledWith(
        plugin,
        webFeature,
        expect.objectContaining({ text: '' })
      )

      await adapter.onExecute({
        item: {
          id: 'touch-translation/ask',
          source: { type: 'plugin', id: 'plugin-features', name: 'Touch Translation' },
          kind: 'feature',
          render: { mode: 'default', basic: { title: 'Ask' } },
          meta: { pluginName: 'touch-translation', featureId: 'ask' }
        },
        searchResult: {
          items: [],
          duration: 1,
          sources: [],
          query: { text: 'Touch Translation' }
        }
      })

      expect(triggerFeature).toHaveBeenLastCalledWith(
        pushFeature,
        expect.objectContaining({ text: '' })
      )

      await adapter.onExecute({
        item: {
          id: 'touch-translation/ask',
          source: { type: 'plugin', id: 'plugin-features', name: 'Touch Translation' },
          kind: 'feature',
          render: { mode: 'default', basic: { title: 'Ask' } },
          meta: { pluginName: 'touch-translation', featureId: 'ask' }
        },
        searchResult: {
          items: [],
          duration: 1,
          sources: [],
          query: { text: 'translate hello world' }
        }
      })

      expect(triggerFeature).toHaveBeenLastCalledWith(
        pushFeature,
        expect.objectContaining({ text: 'translate hello world' })
      )
    } finally {
      ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
    }
  })

  it('aborts webcontent execution and deactivates provider when ensureRuntimeActive returns false', async () => {
    const adapter = createAdapter()
    const deactivateProvider = vi.fn()
    const activateProviders = vi.fn()
    adapter.attach({
      activateProviders,
      deactivateProvider,
      getActivationState: vi.fn(() => null)
    })

    const webFeature = {
      ...createFeature(),
      id: 'clipboard-history',
      interaction: { type: 'webcontent', path: '/', allowInput: true, showInput: true }
    } as IPluginFeature
    const ensureRuntimeActive = vi.fn(async () => false)
    const plugin = {
      ...createPlugin(),
      name: 'clipboard-history',
      displayName: 'Clipboard History',
      status: PluginStatus.ENABLED,
      issues: [],
      getFeature: (id: string) => (id === 'clipboard-history' ? webFeature : null),
      ensureRuntimeActive
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set(plugin.name, plugin)
    vi.mocked(PluginViewLoader.loadPluginView).mockClear()

    try {
      const result = await adapter.onExecute({
        item: {
          id: 'clipboard-history/clipboard-history',
          source: { type: 'plugin', id: 'plugin-features', name: 'Clipboard History' },
          kind: 'feature',
          render: { mode: 'default', basic: { title: 'Clipboard History' } },
          meta: { pluginName: 'clipboard-history', featureId: 'clipboard-history' }
        },
        searchResult: {
          items: [],
          duration: 1,
          sources: [],
          query: { text: '' }
        }
      })

      expect(ensureRuntimeActive).toHaveBeenCalledTimes(1)
      expect(PluginViewLoader.loadPluginView).not.toHaveBeenCalled()
      expect(deactivateProvider).toHaveBeenCalledWith('plugin-features:clipboard-history')
      expect(result).toBeNull()
    } finally {
      ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
    }
  })
})
