import type { IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { WidgetSource } from './widget-loader'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'fs-extra'
import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  broadcastToWindow: vi.fn(),
  compileWidgetSource: vi.fn(),
  invalidateWidget: vi.fn(),
  loadWidget: vi.fn(),
  watch: vi.fn(() => {
    const watcher = {
      add: vi.fn(),
      close: vi.fn(async () => undefined),
      on: vi.fn()
    }
    watcher.on.mockReturnValue(watcher)
    return watcher
  }),
  mainWindow: {
    id: 11,
    isDestroyed: vi.fn(() => false)
  }
}))

vi.mock('chokidar', () => ({
  default: {
    watch: mocks.watch
  }
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn(() => ({
    broadcastToWindow: mocks.broadcastToWindow
  }))
}))

vi.mock('../../../core/runtime-accessor', () => ({
  getRegisteredMainRuntime: vi.fn(() => ({
    app: {
      window: {
        window: mocks.mainWindow
      }
    },
    channel: {}
  }))
}))

vi.mock('../../box-tool/core-box/window', () => ({
  getCoreBoxWindow: vi.fn(() => null)
}))

vi.mock('./widget-compiler', () => ({
  compileWidgetSource: mocks.compileWidgetSource
}))

vi.mock('./widget-loader', () => ({
  pluginWidgetLoader: {
    invalidateWidget: mocks.invalidateWidget,
    loadWidget: mocks.loadWidget
  },
  resolveWidgetRuntimeFromFeature: vi.fn((feature: IPluginFeature) => {
    const runtime = feature.interaction?.runtime
    if (runtime === 'arrow' || runtime === 'webcomponent') return runtime
    return feature.interaction?.path?.includes('.arrow.') ? 'arrow' : 'vue'
  }),
  resolveWidgetFilePath: vi.fn((pluginPath: string, rawPath: string) => {
    const normalized = rawPath.replace(/\\/g, '/')
    const resolvedPath = `${pluginPath}/widgets/${normalized}`
    return /\.[a-z0-9]+$/i.test(resolvedPath) ? resolvedPath : `${resolvedPath}.vue`
  })
}))

import { WidgetManager } from './widget-manager'

function createPlugin(): ITouchPlugin {
  return {
    issues: [],
    logger: {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    },
    name: 'test-plugin',
    pluginPath: '/plugin',
    dev: { enable: true, address: 'http://localhost:3000', source: true }
  } as unknown as ITouchPlugin
}

async function createPackagedPluginRoot() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-widget-precompiled-'))
}

function createFeature(): IPluginFeature {
  return {
    id: 'test.widget',
    interaction: {
      path: 'panel.ts',
      type: 'widget'
    }
  } as IPluginFeature
}

function createSource(): WidgetSource {
  return {
    featureId: 'test.widget',
    filePath: '/plugin/widgets/panel.ts',
    hash: 'same-source-hash',
    loadedAt: Date.now(),
    pluginName: 'test-plugin',
    runtime: 'vue',
    source: 'export default {}',
    widgetId: 'test-plugin::test.widget'
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('WidgetManager failure cache', () => {
  it('does not recompile the same widget hash after a short-lived compile failure', async () => {
    const manager = new WidgetManager()
    const plugin = createPlugin()
    const feature = createFeature()
    const binaryError = Object.assign(new Error('spawn ENOTDIR'), { code: 'ENOTDIR' })

    mocks.loadWidget.mockResolvedValue(createSource())
    mocks.compileWidgetSource.mockRejectedValue(binaryError)

    await manager.registerWidget(plugin, feature)
    await manager.registerWidget(plugin, feature)

    expect(mocks.compileWidgetSource).toHaveBeenCalledTimes(1)
    expect(mocks.broadcastToWindow).toHaveBeenCalledTimes(2)
    expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
      code: 'WIDGET_COMPILER_BINARY_UNAVAILABLE',
      featureId: 'test.widget',
      hash: 'same-source-hash',
      pluginName: 'test-plugin',
      runtime: 'vue',
      runtimeStage: 'stable',
      widgetId: 'test-plugin::test.widget'
    })
    expect(plugin.issues).toHaveLength(1)
    expect(plugin.issues[0]).toMatchObject({
      code: 'WIDGET_COMPILER_BINARY_UNAVAILABLE',
      meta: {
        causeCode: 'ENOTDIR',
        filePath: '/plugin/widgets/panel.ts',
        hash: 'same-source-hash',
        widgetId: 'test-plugin::test.widget'
      }
    })
  })

  it('unregisters a previously cached widget before reporting a newer compile failure', async () => {
    const manager = new WidgetManager()
    const plugin = createPlugin()
    const feature = createFeature()
    const firstSource = createSource()
    const secondSource = {
      ...createSource(),
      hash: 'new-source-hash',
      source: 'export default { broken: true }'
    }

    mocks.loadWidget.mockResolvedValueOnce(firstSource).mockResolvedValueOnce(secondSource)
    mocks.compileWidgetSource
      .mockResolvedValueOnce({
        code: 'module.exports = {}',
        dependencies: ['vue'],
        runtime: 'vue',
        styles: '.ok{}'
      })
      .mockRejectedValueOnce(new Error('compile failed'))

    await manager.registerWidget(plugin, feature)
    await manager.registerWidget(plugin, feature)

    expect(mocks.compileWidgetSource).toHaveBeenCalledTimes(2)
    expect(mocks.broadcastToWindow.mock.calls.map((call) => call[2])).toEqual([
      expect.objectContaining({
        hash: 'same-source-hash',
        widgetId: 'test-plugin::test.widget'
      }),
      { widgetId: 'test-plugin::test.widget' },
      expect.objectContaining({
        code: 'WIDGET_COMPILE_FAILED',
        hash: 'new-source-hash',
        widgetId: 'test-plugin::test.widget'
      })
    ])
  })

  it('invalidates remote source and failure cache before refreshing after network recovery', async () => {
    const manager = new WidgetManager()
    const plugin = createPlugin()
    const feature = createFeature()

    mocks.loadWidget.mockResolvedValue(createSource())
    mocks.compileWidgetSource.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      code: 'module.exports = {}',
      dependencies: ['vue'],
      runtime: 'vue',
      styles: '.ok{}'
    })

    await manager.registerWidget(plugin, feature)
    await manager.refreshRemoteWidget(plugin, feature)

    expect(mocks.invalidateWidget).toHaveBeenCalledWith('test-plugin::test.widget')
    expect(mocks.compileWidgetSource).toHaveBeenCalledTimes(2)
    expect(mocks.broadcastToWindow.mock.calls.at(-1)?.[2]).toMatchObject({
      hash: 'same-source-hash',
      widgetId: 'test-plugin::test.widget'
    })
  })
})

describe('WidgetManager precompiled widgets', () => {
  it('registers packaged precompiled output without runtime compilation', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: 'same-source-hash',
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const metaPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.meta.json')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
        dependencies: ['vue'],
        featureId: 'test.widget',
        hash: 'same-source-hash',
        sourcePath: 'widgets/panel.ts',
        styles: '.panel{}',
        widgetId: 'test-plugin::test.widget'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow).toHaveBeenCalledWith(
        11,
        expect.anything(),
        expect.objectContaining({
          code: 'module.exports = {}',
          dependencies: ['vue'],
          featureId: 'test.widget',
          hash: 'same-source-hash',
          runtime: 'vue',
          runtimeStage: 'stable',
          styles: '.panel{}',
          widgetId: 'test-plugin::test.widget'
        })
      )
    } finally {
      await fs.remove(root)
    }
  })

  it('reuses cached precompiled payload on repeated registration', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: 'same-source-hash',
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const metaPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.meta.json')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
        dependencies: ['vue'],
        featureId: 'test.widget',
        hash: 'same-source-hash',
        sourcePath: 'widgets/panel.ts',
        styles: '.panel{}',
        widgetId: 'test-plugin::test.widget'
      })

      await manager.registerWidget(plugin, feature)
      await fs.remove(compiledPath)
      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow).toHaveBeenCalledTimes(2)
      expect(mocks.broadcastToWindow.mock.calls[1]?.[2]).toMatchObject({
        code: 'module.exports = {}',
        featureId: 'test.widget',
        widgetId: 'test-plugin::test.widget'
      })
    } finally {
      await fs.remove(root)
    }
  })

  it('preserves beta arrow runtime from precompiled metadata', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['@arrow-js/core'],
              featureId: 'test.widget',
              hash: 'same-source-hash',
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              runtime: 'arrow',
              runtimeStage: 'beta',
              sourcePath: 'widgets/panel.arrow.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = {
        ...createFeature(),
        interaction: {
          path: 'panel.arrow.ts',
          runtime: 'arrow',
          type: 'widget'
        }
      } as IPluginFeature
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const metaPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.meta.json')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
        dependencies: ['@arrow-js/core'],
        featureId: 'test.widget',
        hash: 'same-source-hash',
        runtime: 'arrow',
        runtimeStage: 'beta',
        sourcePath: 'widgets/panel.arrow.ts',
        styles: '.panel{}',
        widgetId: 'test-plugin::test.widget'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow).toHaveBeenCalledWith(
        11,
        expect.anything(),
        expect.objectContaining({
          dependencies: ['@arrow-js/core'],
          runtime: 'arrow',
          runtimeStage: 'beta',
          widgetId: 'test-plugin::test.widget'
        })
      )
    } finally {
      await fs.remove(root)
    }
  })

  it('does not runtime compile packaged widgets without precompiled output', async () => {
    const manager = new WidgetManager()
    const plugin = {
      ...createPlugin(),
      dev: { enable: false, address: '', source: false }
    } as ITouchPlugin
    const feature = createFeature()

    await manager.registerWidget(plugin, feature)

    expect(mocks.loadWidget).not.toHaveBeenCalled()
    expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
    expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
      code: 'WIDGET_PRECOMPILED_MISSING',
      featureId: 'test.widget',
      pluginName: 'test-plugin',
      widgetId: 'test-plugin::test.widget'
    })
  })

  it('marks .arrow source-path fallback failures as beta arrow runtime', async () => {
    const manager = new WidgetManager()
    const plugin = {
      ...createPlugin(),
      dev: { enable: false, address: '', source: false }
    } as ITouchPlugin
    const feature = {
      ...createFeature(),
      interaction: {
        path: 'panel.arrow.ts',
        type: 'widget'
      }
    } as IPluginFeature

    await manager.registerWidget(plugin, feature)

    expect(mocks.loadWidget).not.toHaveBeenCalled()
    expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
    expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
      code: 'WIDGET_PRECOMPILED_MISSING',
      runtime: 'arrow',
      runtimeStage: 'beta',
      widgetId: 'test-plugin::test.widget'
    })
  })

  it('reports stale packaged precompiled output without runtime compilation', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: 'old-source-hash',
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const sourcePath = path.join(root, 'widgets', 'panel.ts')
      const tempRoot = path.join(root, 'temp')
      const tempCompiledPath = path.join(tempRoot, 'widgets', 'test-plugin__test.widget.cjs')
      const tempMetaPath = path.join(tempRoot, 'widgets', 'test-plugin__test.widget.meta.json')
      ;(plugin as unknown as { getTempPath: () => string }).getTempPath = () => tempRoot

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeFile(sourcePath, 'export default { name: "Fresh" }', 'utf-8')
      await fs.ensureDir(path.dirname(tempCompiledPath))
      await fs.writeFile(tempCompiledPath, 'module.exports = { cached: true }', 'utf-8')
      await fs.writeJson(tempMetaPath, {
        compiledAt: Date.now(),
        dependencies: ['vue'],
        filePath: sourcePath,
        hash: 'cache-hash',
        styles: '.cached{}'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
        code: 'WIDGET_PRECOMPILED_STALE',
        featureId: 'test.widget',
        hash: 'old-source-hash',
        pluginName: 'test-plugin',
        widgetId: 'test-plugin::test.widget'
      })
    } finally {
      await fs.remove(root)
    }
  })

  it('runtime compiles stale precompiled output for local dev plugins', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const plugin = {
        ...createPlugin(),
        dev: { enable: true, address: 'http://127.0.0.1:5173/', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: 'old-source-hash',
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const sourcePath = path.join(root, 'widgets', 'panel.ts')
      const source = 'export default { name: "Fresh" }'
      const sourceHash = crypto.createHash('sha256').update(source).digest('hex')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeFile(sourcePath, source, 'utf-8')
      mocks.loadWidget.mockResolvedValue({
        featureId: 'test.widget',
        filePath: sourcePath,
        hash: sourceHash,
        loadedAt: Date.now(),
        pluginName: 'test-plugin',
        runtime: 'vue',
        source,
        widgetId: 'test-plugin::test.widget'
      })
      mocks.compileWidgetSource.mockResolvedValue({
        code: 'module.exports = { fresh: true }',
        dependencies: ['vue'],
        runtime: 'vue',
        styles: '.fresh{}'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).toHaveBeenCalledOnce()
      expect(mocks.compileWidgetSource).toHaveBeenCalledOnce()
      expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
        code: 'module.exports = { fresh: true }',
        featureId: 'test.widget',
        hash: sourceHash,
        pluginName: 'test-plugin',
        widgetId: 'test-plugin::test.widget'
      })
    } finally {
      await fs.remove(root)
    }
  })

  it('blocks packaged precompiled output when meta does not match manifest', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const source = 'export default {}'
      const sourceHash = crypto.createHash('sha256').update(source).digest('hex')
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: sourceHash,
              metaPath: 'widgets/.compiled/test-plugin__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'test-plugin::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.cjs')
      const metaPath = path.join(root, 'widgets', '.compiled', 'test-plugin__test.widget.meta.json')
      const sourcePath = path.join(root, 'widgets', 'panel.ts')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeFile(sourcePath, source, 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        compiledPath: 'widgets/.compiled/test-plugin__test.widget.cjs',
        dependencies: ['vue'],
        featureId: 'test.widget',
        hash: 'unexpected-hash',
        sourcePath: 'widgets/panel.ts',
        styles: '.panel{}',
        widgetId: 'test-plugin::test.widget'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
        code: 'WIDGET_PRECOMPILED_INTEGRITY_MISMATCH',
        featureId: 'test.widget',
        hash: sourceHash,
        cause: 'hash',
        pluginName: 'test-plugin',
        widgetId: 'test-plugin::test.widget'
      })
    } finally {
      await fs.remove(root)
    }
  })

  it('uses temp compiled cache before failing packaged widgets without precompiled output', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager()
      const tempRoot = path.join(root, 'temp')
      const plugin = {
        ...createPlugin(),
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        getTempPath: () => tempRoot
      } as unknown as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(tempRoot, 'widgets', 'test-plugin__test.widget.cjs')
      const metaPath = path.join(tempRoot, 'widgets', 'test-plugin__test.widget.meta.json')

      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = { cached: true }', 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        dependencies: ['vue'],
        filePath: path.join(root, 'widgets', 'panel.ts'),
        hash: 'cache-hash',
        styles: '.cached{}'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow).toHaveBeenCalledWith(
        11,
        expect.anything(),
        expect.objectContaining({
          code: 'module.exports = { cached: true }',
          dependencies: ['vue'],
          featureId: 'test.widget',
          hash: 'cache-hash',
          runtime: 'vue',
          runtimeStage: 'stable',
          styles: '.cached{}',
          widgetId: 'test-plugin::test.widget'
        })
      )
    } finally {
      await fs.remove(root)
    }
  })

  it('blocks spoofed official widget plugin names lacking verified provenance', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager({
        isAppPackaged: () => true,
        resolveInstallSource: async () => null,
        resolveBundledSeedDir: () => null
      })
      const plugin = {
        ...createPlugin(),
        name: 'touch-translation',
        dev: { enable: false, address: '', source: false },
        pluginPath: root
      } as ITouchPlugin
      const feature = createFeature()

      const result = await manager.registerWidget(plugin, feature)

      expect(result).toBeNull()
      expect(mocks.loadWidget).not.toHaveBeenCalled()
      expect(mocks.compileWidgetSource).not.toHaveBeenCalled()
      expect(mocks.broadcastToWindow.mock.calls[0]?.[2]).toMatchObject({
        code: 'WIDGET_UNTRUSTED_PROVENANCE',
        pluginName: 'touch-translation',
        widgetId: 'touch-translation::test.widget'
      })
    } finally {
      await fs.remove(root)
    }
  })

  it('attaches verified nexus-attested provenance for official registry widget plugins', async () => {
    const root = await createPackagedPluginRoot()
    try {
      const manager = new WidgetManager({
        isAppPackaged: () => true,
        resolveInstallSource: async () => ({
          official: true,
          provider: 'tpex',
          providerMetadata: {
            sourceType: 'registry',
            slug: 'touch-translation',
            pluginName: 'touch-translation',
            nexusAttestation: { algorithm: 'ed25519', signature: 'verified' }
          }
        })
      })
      const plugin = {
        ...createPlugin(),
        name: 'touch-translation',
        dev: { enable: false, address: '', source: false },
        pluginPath: root,
        build: {
          widgets: [
            {
              compiledAt: Date.now(),
              compiledPath: 'widgets/.compiled/touch-translation__test.widget.cjs',
              dependencies: ['vue'],
              featureId: 'test.widget',
              hash: 'verified-hash',
              metaPath: 'widgets/.compiled/touch-translation__test.widget.meta.json',
              sourcePath: 'widgets/panel.ts',
              styles: '.panel{}',
              widgetId: 'touch-translation::test.widget'
            }
          ]
        }
      } as ITouchPlugin
      const feature = createFeature()
      const compiledPath = path.join(
        root,
        'widgets',
        '.compiled',
        'touch-translation__test.widget.cjs'
      )
      const metaPath = path.join(
        root,
        'widgets',
        '.compiled',
        'touch-translation__test.widget.meta.json'
      )
      await fs.ensureDir(path.dirname(compiledPath))
      await fs.writeFile(compiledPath, 'module.exports = {}', 'utf-8')
      await fs.writeJson(metaPath, {
        compiledAt: Date.now(),
        compiledPath: 'widgets/.compiled/touch-translation__test.widget.cjs',
        dependencies: ['vue'],
        featureId: 'test.widget',
        hash: 'verified-hash',
        sourcePath: 'widgets/panel.ts',
        styles: '.panel{}',
        widgetId: 'touch-translation::test.widget'
      })

      await manager.registerWidget(plugin, feature)

      expect(mocks.broadcastToWindow).toHaveBeenCalledWith(
        11,
        expect.anything(),
        expect.objectContaining({
          pluginName: 'touch-translation',
          widgetId: 'touch-translation::test.widget',
          provenance: {
            verified: true,
            source: 'nexus-attested',
            pluginName: 'touch-translation'
          }
        })
      )
    } finally {
      await fs.remove(root)
    }
  })
})
