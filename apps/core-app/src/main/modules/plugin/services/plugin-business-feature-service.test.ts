import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TuffItem } from '@talex-touch/utils/core-box'
import { PluginStatus } from '@talex-touch/utils/plugin'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir()), isPackaged: false },
  screen: {}
}))

vi.mock('../../box-tool/item-sdk', () => ({
  getBoxItemManager: vi.fn()
}))

import type { BoxItemManager } from '../../box-tool/item-sdk'
import type { PluginBusinessItemDto } from '../host/plugin-business-capabilities'
import {
  getBusinessFeatureBindingKey,
  isContainedPluginFileIcon,
  matchesExactBusinessActivation,
  PluginBusinessFeatureRegistry
} from './plugin-business-feature-service'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createMockBoxItemManager(): BoxItemManager {
  const store = new Map<string, TuffItem>()
  return {
    get: (id: string) => store.get(id),
    batchUpsert: (items: TuffItem[]) => {
      for (const item of items) {
        store.set(item.id, { ...item })
      }
    },
    update: (id: string, patch: Partial<TuffItem>) => {
      const current = store.get(id)
      if (!current) return
      store.set(id, { ...current, ...patch })
    },
    delete: (id: string) => store.delete(id)
  } as unknown as BoxItemManager
}

describe('plugin-business-feature-service', () => {
  it('verifies file icon containment inside the plugin directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-icon-test-'))
    tempDirs.push(root)
    const iconFile = path.join(root, 'assets', 'icon.svg')
    fs.mkdirSync(path.dirname(iconFile), { recursive: true })
    fs.writeFileSync(iconFile, '<svg/>')

    expect(
      isContainedPluginFileIcon(root, 'assets/icon.svg', {
        type: 'file',
        value: iconFile,
        status: 'normal'
      })
    ).toBe(true)
    expect(
      isContainedPluginFileIcon(root, '../outside.svg', {
        type: 'file',
        value: iconFile,
        status: 'normal'
      })
    ).toBe(false)
    expect(
      isContainedPluginFileIcon(root, '/etc/passwd', {
        type: 'file',
        value: '/etc/passwd',
        status: 'normal'
      })
    ).toBe(false)
  })

  it('tracks activation-scoped items, rejects stale activations, and cleans up owned items on teardown', async () => {
    const boxManager = createMockBoxItemManager()
    let activeIdentity: PluginActivationIdentity = {
      name: 'demo-plugin',
      pluginInstanceId: 'inst-1',
      activationGeneration: 1,
      key: 'k1'
    }

    const registry = new PluginBusinessFeatureRegistry({
      name: 'demo-plugin',
      version: '1.0.0',
      pluginPath: '/tmp/demo',
      dev: { enable: false, address: '', source: false },
      status: PluginStatus.ENABLED,
      matchesActivation: (activation) => matchesExactBusinessActivation(activation, activeIdentity),
      enrichItemWithSource: (item) => item,
      ensureRootResultsPermission: () => true,
      isRootResultsProviderEnabled: () => true,
      ensureRootResultsProviderEnabled: () => true,
      getBoxItemManager: () => boxManager,
      processItemIcon: async (item) => item
    })

    const host = registry.getOrCreateHost(activeIdentity)
    const signal = new AbortController().signal

    await host.pushItems(
      'root-results',
      [
        {
          id: 'item-1',
          render: { mode: 'default', basic: { title: 'Hello' } }
        } as unknown as PluginBusinessItemDto
      ],
      signal
    )

    expect(boxManager.get('item-1')?.source?.id).toBe('demo-plugin')
    expect(host.listItems(signal)).toHaveLength(1)

    expect(
      host.updateItem(
        'root-results',
        'item-1',
        {
          render: { mode: 'default', basic: { title: 'Updated' } }
        } as unknown as PluginBusinessItemDto,
        signal
      )
    ).toBe(true)
    expect(boxManager.get('item-1')?.render?.basic?.title).toBe('Updated')

    // Cleanup deletes owned items
    await registry.cleanup(activeIdentity)
    expect(boxManager.get('item-1')).toBeUndefined()

    // Rotate activation -> stale host rejects calls
    const staleActivation = activeIdentity
    activeIdentity = { ...activeIdentity, activationGeneration: 2, key: 'k2' }
    expect(getBusinessFeatureBindingKey(staleActivation)).not.toBe(
      getBusinessFeatureBindingKey(activeIdentity)
    )
    await expect(host.pushItems('root-results', [], signal)).rejects.toThrow(
      'PLUGIN_RUNTIME_ACTIVATION_STALE'
    )
  })

  it('rejects cancelled signals immediately', async () => {
    const controller = new AbortController()
    controller.abort()
    const activation: PluginActivationIdentity = {
      name: 'demo-plugin',
      pluginInstanceId: 'inst-1',
      activationGeneration: 1,
      key: 'k1'
    }
    const registry = new PluginBusinessFeatureRegistry({
      name: 'demo-plugin',
      version: '1.0.0',
      pluginPath: '/tmp/demo',
      dev: { enable: false, address: '', source: false },
      status: PluginStatus.ENABLED,
      matchesActivation: () => true,
      enrichItemWithSource: (item) => item,
      ensureRootResultsPermission: vi.fn(() => true),
      isRootResultsProviderEnabled: () => true,
      ensureRootResultsProviderEnabled: () => true,
      getBoxItemManager: () => createMockBoxItemManager(),
      processItemIcon: async (item) => item
    })

    const host = registry.getOrCreateHost(activation)
    await expect(host.pushItems('root-results', [], controller.signal)).rejects.toThrow(
      'PLUGIN_HOST_CAPABILITY_CANCELLED'
    )
  })
})
