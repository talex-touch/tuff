import type { IPluginFeature } from '@talex-touch/utils/plugin'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PluginManifestIndex, PLUGINS_INDEX_FILENAME } from './plugin-manifest-index'

describe('PluginManifestIndex (plugins-index.v1.v8)', () => {
  const createdRoots: string[] = []

  afterEach(async () => {
    for (const root of createdRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  async function createFixturePlugin(root: string, name: string, version = '1.0.0') {
    const pluginDir = path.join(root, name)
    await fs.mkdir(pluginDir, { recursive: true })
    const manifest = {
      name,
      version,
      description: '翻译工具',
      icon: { type: 'emoji', value: '🌐' },
      features: [
        {
          id: 'translate',
          name: '翻译文本',
          desc: '快速翻译',
          icon: { type: 'emoji', value: '🌐' },
          push: true,
          platform: { win: true, darwin: true, linux: true },
          commands: [{ type: 'over', value: ['tr', '翻译'] }]
        }
      ]
    }
    await fs.writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest), 'utf-8')
    await fs.writeFile(path.join(pluginDir, 'index.js'), 'module.exports = {}', 'utf-8')
    await fs.writeFile(path.join(pluginDir, 'README.md'), '# Translate', 'utf-8')
    return { pluginDir, manifest }
  }

  it('serializes and deserializes manifests, permissions, and precomputed Pinyin tokens in V8 binary format', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugins-index-test-'))
    createdRoots.push(root)
    const { pluginDir, manifest } = await createFixturePlugin(root, 'touch-translation')

    const writer = new PluginManifestIndex(root, { locale: 'zh-CN' })
    expect(writer.indexPath.endsWith(PLUGINS_INDEX_FILENAME)).toBe(true)

    writer.recordPlugin({
      folderName: 'touch-translation',
      pluginDir,
      manifest,
      runtimeDriftHealthy: true,
      plugin: {
        name: 'touch-translation',
        displayName: '翻译插件',
        desc: '翻译工具',
        hasReadme: true,
        declaredPermissions: {
          required: ['network.internet'],
          optional: [],
          reasons: { 'network.internet': 'Translate text' },
          localizedReasons: {}
        },
        features: manifest.features as unknown as IPluginFeature[]
      }
    })

    expect(await writer.flushIfDirty()).toBe(true)
    expect(writer.isDirty()).toBe(false)

    const reader = new PluginManifestIndex(root, { locale: 'zh-CN' })
    expect(reader.loadSync()).toBe(true)

    const hit = reader.getValidEntry('touch-translation', pluginDir)
    expect(hit).not.toBeNull()
    expect(hit?.manifest.name).toBe('touch-translation')
    expect(hit?.hasReadme).toBe(true)
    expect(hit?.runtimeDriftHealthy).toBe(true)
    expect(hit?.declaredPermissions?.required).toEqual(['network.internet'])
    expect(hit?.entitySearchTokens.some((token) => token.value.includes('fanyi'))).toBe(true)
    expect(
      hit?.featureSearchTokensById.translate?.some((token) => token.value.includes('fanyi'))
    ).toBe(true)
  })

  it('invalidates cache on locale mismatch or manifest modification', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugins-index-inval-'))
    createdRoots.push(root)
    const { pluginDir, manifest } = await createFixturePlugin(root, 'touch-demo')

    const writer = new PluginManifestIndex(root, { locale: 'zh-CN' })
    writer.recordPlugin({
      folderName: 'touch-demo',
      pluginDir,
      manifest,
      runtimeDriftHealthy: true,
      plugin: {
        name: 'touch-demo',
        displayName: 'Demo',
        desc: 'Demo',
        hasReadme: true,
        features: []
      }
    })
    await writer.flushIfDirty()

    // Different locale invalidates the entire snapshot
    const enReader = new PluginManifestIndex(root, { locale: 'en-US' })
    expect(enReader.loadSync()).toBe(false)
    expect(enReader.getValidEntry('touch-demo', pluginDir)).toBeNull()

    // Modifying manifest.json invalidates the entry even with matching locale
    await fs.writeFile(
      path.join(pluginDir, 'manifest.json'),
      JSON.stringify({ ...manifest, version: '2.0.0' }),
      'utf-8'
    )
    const zhReader = new PluginManifestIndex(root, { locale: 'zh-CN' })
    expect(zhReader.loadSync()).toBe(true)
    expect(zhReader.getValidEntry('touch-demo', pluginDir)).toBeNull()
  })
})
