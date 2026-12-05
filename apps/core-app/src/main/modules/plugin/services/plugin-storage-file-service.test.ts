import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginEvents } from '@talex-touch/utils/transport/events'

vi.mock('../../../../core/eventbus/touch-event', () => ({
  PluginStorageUpdatedEvent: class {
    constructor(
      public readonly name: string,
      public readonly fileName?: string
    ) {}
  },
  TalexEvents: {
    PLUGIN_STORAGE_UPDATED: 'plugin:storage-updated'
  },
  touchEventBus: {
    emit: vi.fn()
  }
}))

import {
  PLUGIN_CONFIG_MAX_SIZE,
  PluginStorageFileService,
  type PluginStorageRoot
} from './plugin-storage-file-service'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

function createSubject(rootDir: string) {
  const configPath = path.join(rootDir, 'config')
  const logsPath = path.join(rootDir, 'data-logs')
  const tempPath = path.join(rootDir, 'temp')
  const runtimeLogsPath = path.join(rootDir, 'runtime-logs')
  const roots: PluginStorageRoot[] = [
    { kind: 'config', name: 'config', path: configPath },
    { kind: 'runtimeLogs', name: 'logs', path: runtimeLogsPath },
    { kind: 'dataLogs', name: 'data-logs', path: logsPath },
    { kind: 'temp', name: 'temp', path: tempPath }
  ]
  const broadcast = vi.fn()
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }

  const service = new PluginStorageFileService({
    getPluginName: () => 'demo-plugin',
    getConfigPath: () => configPath,
    getStorageRoots: () => roots,
    resolveTransport: () => ({ broadcast }) as never,
    log: log as never
  })

  return { service, configPath, broadcast, log }
}

describe('PluginStorageFileService', () => {
  it('writes, lists, reads details, and deletes safe JSON files while rejecting traversal', async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-plugin-storage-'))
    tempDirs.push(rootDir)
    const { service, broadcast } = createSubject(rootDir)

    expect(service.savePluginFile('../escape.json', { bad: true })).toMatchObject({
      success: false
    })
    expect(service.getPluginFile('../escape.json')).toEqual({})
    expect(service.getFileDetails('../escape.json')).toBeNull()

    expect(service.savePluginFile('settings.json', { theme: 'dark' })).toEqual({ success: true })
    expect(broadcast).toHaveBeenCalledWith(PluginEvents.storage.update, {
      name: 'demo-plugin',
      fileName: 'settings.json'
    })
    expect(service.listPluginFiles()).toEqual(['settings.json'])
    expect(service.getPluginFile('settings.json')).toEqual({ theme: 'dark' })

    const details = service.getFileDetails('settings.json')
    expect(details).toMatchObject({
      name: 'settings.json',
      type: 'json',
      content: { theme: 'dark' }
    })

    const stats = service.getStorageStats()
    expect(stats.fileCount).toBe(1)
    expect(stats.maxSize).toBe(PLUGIN_CONFIG_MAX_SIZE)

    expect(service.getStorageTree().some((node) => node.name === 'config')).toBe(true)
    expect(service.deletePluginFile('settings.json')).toEqual({ success: true })
    expect(service.listPluginFiles()).toEqual([])
  })

  it('clears storage roots without failing when broadcast throws', async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-plugin-clear-'))
    tempDirs.push(rootDir)
    const configPath = path.join(rootDir, 'config')
    const service = new PluginStorageFileService({
      getPluginName: () => 'demo-plugin',
      getConfigPath: () => configPath,
      getStorageRoots: () => [{ kind: 'config', name: 'config', path: configPath }],
      resolveTransport: () => {
        throw new Error('transport offline')
      },
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
    })

    service.savePluginFile('config.json', { hello: 'world' }, { broadcast: false })
    expect(service.getPluginConfig()).toEqual({ hello: 'world' })
    expect(service.clearStorage()).toEqual({ success: true })
    expect(service.listPluginFiles()).toEqual([])
  })
})
