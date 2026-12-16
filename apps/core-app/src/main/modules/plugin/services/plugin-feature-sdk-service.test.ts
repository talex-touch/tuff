import os from 'node:os'
import type { IPluginManager } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir()), isPackaged: false },
  clipboard: {},
  dialog: {},
  shell: {},
  screen: {},
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))

vi.mock('../../box-tool/item-sdk', () => ({
  getBoxItemManager: vi.fn()
}))

vi.mock('../../permission', () => ({
  getPermissionModule: vi.fn(() => null)
}))

vi.mock('../../../service/device-idle-service', () => ({
  deviceIdleService: { getSettings: () => ({ blockBatteryBelowPercent: 15 }) }
}))

import {
  PluginStorageUpdatedEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import {
  createPluginPowerSdk,
  createPluginRecommendSdk,
  createPluginRegistryApi,
  createPluginSecretSdk,
  createPluginStorageApi
} from './plugin-feature-sdk-service'

const silentLog = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}

describe('plugin-feature-sdk-service', () => {
  it('notifies storage subscribers only for matching plugin and file updates', () => {
    const getPluginFile = vi.fn(() => ({ theme: 'dark' }))
    const api = createPluginStorageApi({
      pluginName: 'demo-plugin',
      getPluginFile,
      savePluginFile: vi.fn(() => ({ success: true })),
      deletePluginFile: vi.fn(() => ({ success: true })),
      listPluginFiles: vi.fn(() => ['settings.json'])
    })

    const listener = vi.fn()
    const dispose = api.onDidChange('settings.json', listener)

    touchEventBus.emit(
      TalexEvents.PLUGIN_STORAGE_UPDATED,
      new PluginStorageUpdatedEvent('other-plugin', 'settings.json')
    )
    expect(listener).not.toHaveBeenCalled()

    touchEventBus.emit(
      TalexEvents.PLUGIN_STORAGE_UPDATED,
      new PluginStorageUpdatedEvent('demo-plugin', 'settings.json')
    )
    expect(listener).toHaveBeenCalledWith({ theme: 'dark' })

    dispose()
    touchEventBus.emit(
      TalexEvents.PLUGIN_STORAGE_UPDATED,
      new PluginStorageUpdatedEvent('demo-plugin', 'settings.json')
    )
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('computes low-power status from battery telemetry and falls back cleanly on error', async () => {
    const invoke = vi.fn(async () => ({ level: 12, charging: false }))
    const sdk = createPluginPowerSdk({
      pluginName: 'demo-plugin',
      transport: { invoke } as unknown as ITuffTransportMain,
      getInvokeContext: () => ({ plugin: { name: 'demo-plugin', uniqueKey: 'k' } }),
      log: silentLog,
      getBatteryThresholdSetting: () => 20
    })

    await expect(sdk.getLowPowerStatus()).resolves.toEqual({
      lowPower: true,
      onBattery: true,
      percent: 12,
      threshold: 20
    })
    await expect(sdk.isLowPower({ threshold: 10 })).resolves.toBe(false)

    invoke.mockRejectedValueOnce(new Error('unavailable'))
    await expect(sdk.getLowPowerStatus()).resolves.toEqual({
      lowPower: false,
      onBattery: false,
      percent: null,
      threshold: 20
    })
  })

  it('wraps plugin secret transport calls and throws structured errors on error payloads', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce('secret-value')
      .mockResolvedValueOnce({ code: 'PLUGIN_SECRET_DENIED', error: 'Denied' })
      .mockResolvedValueOnce({ backend: 'local-secret', healthy: true })
      .mockResolvedValueOnce({ code: 'PLUGIN_SECRET_DOWN', error: 'Down' })

    const secretSdk = createPluginSecretSdk({
      pluginName: 'demo-plugin',
      transport: { invoke } as unknown as ITuffTransportMain,
      getInvokeContext: () => ({ plugin: { name: 'demo-plugin', uniqueKey: 'k' } })
    })

    await expect(secretSdk.get('api-key')).resolves.toBe('secret-value')
    await expect(secretSdk.get('api-key')).rejects.toMatchObject({
      message: 'Denied',
      code: 'PLUGIN_SECRET_DENIED'
    })
    await expect(secretSdk.health()).resolves.toEqual({ backend: 'local-secret', healthy: true })
    await expect(secretSdk.health()).rejects.toMatchObject({
      message: 'Down',
      code: 'PLUGIN_SECRET_DOWN'
    })
  })

  it('scopes recommendation provider registration and unregistration to plugin name', async () => {
    const disposeSpy = vi.fn()
    const registerPluginProvider = vi.fn(() => disposeSpy)
    const unregisterPluginProvider = vi.fn(() => true)
    const sdk = createPluginRecommendSdk('demo-plugin', () => ({
      registerPluginProvider,
      unregisterPluginProvider,
      unregisterPluginProviders: vi.fn()
    }))

    const dispose = await sdk.registerProvider({
      id: 'recent',
      name: 'Recent',
      canProvide: () => true,
      getCandidates: async () => [],
      onExecute: async () => undefined
    })
    expect(registerPluginProvider).toHaveBeenCalledWith('demo-plugin', expect.any(Object))
    await dispose()
    expect(disposeSpy).toHaveBeenCalledTimes(1)

    await expect(sdk.unregisterProvider('recent')).resolves.toBe(true)
    expect(unregisterPluginProvider).toHaveBeenCalledWith('demo-plugin', 'recent')
  })

  it('filters plugin registry listing by status, enabled state, and dev flag', async () => {
    const pluginA = {
      name: 'alpha',
      status: PluginStatus.ENABLED,
      dev: { enable: true },
      toJSONObject: () => ({ name: 'alpha' })
    }
    const pluginB = {
      name: 'beta',
      status: PluginStatus.DISABLED,
      dev: { enable: false },
      toJSONObject: () => ({ name: 'beta' })
    }
    const manager = {
      plugins: new Map([
        ['alpha', pluginA],
        ['beta', pluginB]
      ]),
      enabledPlugins: new Set(['alpha'])
    } as unknown as IPluginManager

    const api = createPluginRegistryApi({
      pluginName: 'caller',
      resolvePluginManager: async () => manager,
      log: silentLog
    })

    await expect(api.list({ enabled: true, dev: true })).resolves.toEqual([{ name: 'alpha' }])
    await expect(api.get('beta')).resolves.toEqual({ name: 'beta' })
    await expect(api.getStatus('alpha')).resolves.toBe(PluginStatus.ENABLED)
    await expect(api.getStatus('missing')).resolves.toBe(-1)
  })
})
