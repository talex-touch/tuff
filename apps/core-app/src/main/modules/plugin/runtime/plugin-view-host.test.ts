import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electronSessionMocks = vi.hoisted(() => {
  const clearStorageData = vi.fn(async () => undefined)
  const clearCache = vi.fn(async () => undefined)
  const fromPartition = vi.fn(() => ({
    clearStorageData,
    clearCache
  }))
  return { fromPartition, clearStorageData, clearCache }
})

vi.mock('electron', () => ({
  session: {
    fromPartition: electronSessionMocks.fromPartition
  }
}))

import {
  parsePluginViewBootstrapArgument,
  PLUGIN_VIEW_BRIDGE_VERSION
} from '../../../../shared/plugin-view-bridge'
import {
  buildPluginViewPartition,
  buildPluginViewWebPreferences,
  buildPublicPluginWindowOptions,
  clearPluginViewPartitionStorage
} from './plugin-view-host'

const plugin = {
  name: 'touch-test',
  version: '1.2.3',
  sdkapi: 260615,
  _uniqueChannelKey: 'owner-key'
}

afterEach(() => {
  electronSessionMocks.fromPartition.mockClear()
  electronSessionMocks.clearStorageData.mockClear()
  electronSessionMocks.clearCache.mockClear()
})

describe('plugin view host', () => {
  it('builds trusted preferences with the bundled host preload and immutable bootstrap', () => {
    const preferences = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin,
      themeStyle: { dark: true },
      source: 'core-box',
      overrides: { scrollBounce: true }
    })

    const expectedPartition = `persist:tuff-plugin-${createHash('sha256').update('touch-test').digest('hex')}`
    expect(preferences).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      scrollBounce: true
    })
    expect(preferences.preload).toMatch(/[/\\]preload[/\\]plugin-view\.js$/)
    expect(preferences.preload).not.toBe('/tmp/plugin-preload.js')
    expect(preferences.partition).toBe(expectedPartition)

    const bootstrap = parsePluginViewBootstrapArgument(preferences.additionalArguments ?? [])
    expect(bootstrap).toEqual({
      bridgeVersion: PLUGIN_VIEW_BRIDGE_VERSION,
      plugin: { name: 'touch-test', version: '1.2.3', sdkapi: 260615 },
      config: { themeStyle: { dark: true } }
    })
  })

  /**
   * `additionalArguments` become real command-line arguments of the renderer process, which any
   * unprivileged process on the machine reads out of the process table — `ps -ww` on macOS and
   * Linux, WMI on Windows. The plugin's channel key travelled there until #697.
   *
   * This asserts on the raw arguments rather than the parsed bootstrap: dropping the field from
   * the interface would satisfy a parsed-shape check while the value still sat in the string.
   */
  it('puts no channel key in the renderer command line', () => {
    const preferences = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin,
      themeStyle: { dark: true },
      source: 'core-box'
    })

    const commandLine = (preferences.additionalArguments ?? []).join(' ')

    expect(commandLine).toContain('touch-test')
    expect(commandLine).not.toContain('owner-key')
    expect(commandLine).not.toContain(encodeURIComponent('owner-key'))
    expect(commandLine).not.toContain('channelKey')
  })

  it('cannot select a legacy preload through an obsolete profile value', () => {
    const preferences = buildPluginViewWebPreferences(
      'compat-plugin-view' as never,
      {
        plugin,
        themeStyle: {},
        source: 'division-box',
        legacyPreload: '/tmp/plugin-preload.js'
      } as never
    )

    expect(preferences.preload).toMatch(/[/\\]preload[/\\]plugin-view\.js$/)
    expect(preferences.preload).not.toBe('/tmp/plugin-preload.js')
    expect(preferences.additionalArguments).toEqual([
      expect.stringContaining('--tuff-plugin-view-bootstrap=')
    ])
    expect(preferences.nodeIntegration).toBe(false)
    expect(preferences.contextIsolation).toBe(true)
    expect(preferences.sandbox).toBe(true)
  })

  it('uses a deterministic per-plugin partition for V8 bytecode caching while isolating distinct plugins and stripping overrides', async () => {
    const first = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin,
      themeStyle: {},
      source: 'core-box',
      overrides: { partition: 'persist:attacker-override' }
    })
    const second = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin,
      themeStyle: {},
      source: 'division-box'
    })
    const otherPlugin = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin: { ...plugin, name: 'touch-other' },
      themeStyle: {},
      source: 'core-box'
    })

    expect(first.partition).toMatch(/^persist:tuff-plugin-[a-f0-9]{64}$/)
    expect(first.partition).toBe(second.partition)
    expect(first.partition).toBe(buildPluginViewPartition('touch-test'))
    expect(first.partition).not.toBe('persist:attacker-override')
    expect(otherPlugin.partition).toMatch(/^persist:tuff-plugin-[a-f0-9]{64}$/)
    expect(otherPlugin.partition).not.toBe(first.partition)

    await clearPluginViewPartitionStorage('touch-test')
    expect(electronSessionMocks.fromPartition).toHaveBeenCalledWith(first.partition)
    expect(electronSessionMocks.clearStorageData).toHaveBeenCalledTimes(1)
    expect(electronSessionMocks.clearCache).toHaveBeenCalledTimes(1)
  })

  it('maps the closed public options contract without accepting Electron preferences', () => {
    const preferences = buildPluginViewWebPreferences('trusted-plugin-view', {
      plugin,
      themeStyle: {},
      source: 'public-window'
    })
    const options = buildPublicPluginWindowOptions(
      {
        width: 640,
        height: 480,
        title: 'Plugin',
        visible: false,
        alwaysOnTop: true
      },
      preferences
    )

    expect(options).toMatchObject({
      width: 640,
      height: 480,
      title: 'Plugin',
      show: false,
      autoShow: false,
      alwaysOnTop: true,
      webPreferences: preferences
    })
  })
})
