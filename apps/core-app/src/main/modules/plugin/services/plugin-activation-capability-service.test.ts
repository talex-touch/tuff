import { describe, expect, it, vi } from 'vitest'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import type { TouchPluginRuntimeCapabilities } from '../plugin-runtime-capabilities'
import {
  buildPluginRuntimeSnapshot,
  PluginActivationCapabilityManager
} from './plugin-activation-capability-service'

const ACTIVATION: PluginActivationIdentity = {
  name: 'demo-plugin',
  pluginInstanceId: 'inst-1',
  activationGeneration: 1,
  key: 'key-1'
}

describe('plugin-activation-capability-service', () => {
  it('builds a frozen runtime snapshot with file icons stripped of host paths', () => {
    const snapshot = buildPluginRuntimeSnapshot(
      {
        name: 'demo-plugin',
        displayName: 'Demo Plugin',
        version: '1.2.3',
        desc: 'Demo description',
        icon: { type: 'file', value: '/abs/secret/icon.png', status: 'normal' },
        platforms: { darwin: { enable: true, arch: ['arm64'], os: [] } },
        sdkapi: 260215,
        declaredPermissions: { required: ['fs.read'], optional: ['network.internet'] },
        features: [
          {
            id: 'feat-1',
            name: 'Feature One',
            desc: 'Desc',
            icon: { type: 'class', value: 'i-ri-star-line', status: 'normal' },
            keywords: ['demo'],
            push: false,
            platform: { macos: true },
            priority: 5,
            experimental: false,
            acceptedInputTypes: []
          } as never
        ]
      },
      { platform: 'darwin', arch: 'arm64', getLocale: () => 'zh-CN' }
    )

    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(snapshot.platform).toBe('darwin')
    expect(snapshot.arch).toBe('arm64')
    expect(snapshot.locale).toBe('zh-CN')
    const manifest = snapshot.manifest as Record<string, unknown>
    expect((manifest.icon as Record<string, unknown>).value).toBeUndefined()
    expect(
      ((manifest.features as Array<Record<string, unknown>>)[0].icon as Record<string, unknown>)
        .value
    ).toBe('i-ri-star-line')
  })

  it('activates declared capabilities, collects definitions, and closes retained resources deterministically', async () => {
    const closeBrowserOpen = vi.fn(async () => undefined)
    const closeWindowManager = vi.fn<() => Promise<void>>(async () => {
      throw new Error('close boom')
    })

    const capabilities = {
      browserOpen: vi.fn(() => ({
        definitions: [{ id: 'browser.open' }],
        close: closeBrowserOpen
      })),
      windowManager: vi.fn(() => ({
        definitions: [{ id: 'window.manage' }],
        close: closeWindowManager
      })),
      intelligence: vi.fn(() => ({
        definitions: [{ id: 'intelligence.invoke' }]
      }))
    } as unknown as TouchPluginRuntimeCapabilities

    const manager = new PluginActivationCapabilityManager({
      getPluginName: () => 'demo-plugin',
      getSdkApi: () => 261130,
      getDeclaredPermissions: () => ({
        required: ['intelligence.basic', 'system.browser-open', 'window.manage'],
        optional: []
      }),
      getActivationIdentity: () => ACTIVATION,
      getCapabilities: () => capabilities,
      platform: 'darwin'
    })

    const session = manager.activate(ACTIVATION)
    expect(session.definitions.map((d) => d.id)).toContain('intelligence.invoke')
    expect(session.definitions.map((d) => d.id)).toContain('browser.open')
    expect(session.definitions.map((d) => d.id)).toContain('window.manage')
    expect(session.closeResources).toBeTypeOf('function')

    await expect(session.closeResources!()).rejects.toThrow(
      'PLUGIN_ACTIVATION_RESOURCE_CLOSE_FAILED'
    )
    expect(closeBrowserOpen).toHaveBeenCalledTimes(1)
    expect(closeWindowManager).toHaveBeenCalledTimes(1)

    // WindowManager failed to close, so it remains retained for retry on disable/crash cleanup
    closeWindowManager.mockResolvedValueOnce(undefined)
    await expect(manager.closeRetainedResources()).resolves.toBe(true)
    expect(closeWindowManager).toHaveBeenCalledTimes(2)
  })

  it('throws the expected error code when a declared capability factory is missing', () => {
    const manager = new PluginActivationCapabilityManager({
      getPluginName: () => 'demo-plugin',
      getSdkApi: () => 260215,
      getDeclaredPermissions: () => ({
        required: ['intelligence.basic'],
        optional: []
      }),
      getActivationIdentity: () => ACTIVATION,
      getCapabilities: () => null,
      platform: 'darwin'
    })

    expect(() => manager.activate(ACTIVATION)).toThrow('PLUGIN_INTELLIGENCE_CAPABILITY_UNAVAILABLE')
  })
})
