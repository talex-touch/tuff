import type { PreparedPluginInstall } from './plugin-installer'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PluginProviderType } from '@talex-touch/utils/plugin/providers'
import fse from 'fs-extra'
import { afterEach, describe, expect, it, vi } from 'vitest'

const {
  resolveMock,
  pluginResolverCtorMock,
  installFromRegistryMock,
  ensureDefaultProvidersRegisteredMock
} = vi.hoisted(() => ({
  resolveMock: vi.fn(),
  pluginResolverCtorMock: vi.fn(),
  installFromRegistryMock: vi.fn(),
  ensureDefaultProvidersRegisteredMock: vi.fn()
}))

vi.mock('./plugin-resolver', () => {
  // Numbered as the real one: a failed read reports one of these.
  enum ResolverStatus {
    UNCOMPRESS_ERROR,
    MANIFEST_NOT_FOUND,
    INVALID_MANIFEST,
    SUCCESS
  }
  return { PluginResolver: pluginResolverCtorMock, ResolverStatus }
})

vi.mock('./providers', () => ({
  installFromRegistry: installFromRegistryMock,
  ensureDefaultProvidersRegistered: ensureDefaultProvidersRegisteredMock
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: vi.fn(() => null)
  },
  dialog: {
    showMessageBox: vi.fn().mockResolvedValue({ response: 1 })
  }
}))

vi.mock('../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

import { PluginInstaller } from './plugin-installer'

describe('PluginInstaller', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('blocks prepareInstall when manifest sdkapi is below enforced baseline', async () => {
    installFromRegistryMock.mockResolvedValue({
      filePath: '/plugins/blocked-sdk-plugin.tpex',
      provider: PluginProviderType.TPEX,
      official: false,
      manifest: {
        name: 'blocked-sdk-plugin',
        version: '1.0.0',
        sdkapi: 251211
      }
    })

    const installer = new PluginInstaller(async () => true)

    await expect(
      installer.prepareInstall({
        source: 'https://example.com/blocked-sdk-plugin.tpex'
      })
    ).rejects.toMatchObject({
      code: 'SDKAPI_BLOCKED',
      message: expect.stringContaining('sdkapi 251211')
    })
  })

  it('accepts success payload returned during finalizeInstall', async () => {
    pluginResolverCtorMock.mockImplementation(function () {
      return {
        resolve: resolveMock.mockImplementation(async (callback) => {
          callback({
            event: { msg: 'success' },
            type: 'success'
          })
        })
      }
    })

    const installer = new PluginInstaller(async () => true)
    const prepared: PreparedPluginInstall = {
      request: { source: '/plugins/clipboard-history.tpex' },
      providerResult: {
        filePath: '/plugins/clipboard-history.tpex',
        provider: PluginProviderType.TPEX,
        official: true
      }
    }

    await expect(installer.finalizeInstall(prepared)).resolves.toEqual({
      manifest: undefined,
      providerResult: prepared.providerResult
    })

    expect(pluginResolverCtorMock).toHaveBeenCalledWith('/plugins/clipboard-history.tpex')
    expect(resolveMock).toHaveBeenCalledOnce()
  })

  it('preserves user-owned local .tpex archives under os.tmpdir() across reject, scan-fail, and finalize', async () => {
    pluginResolverCtorMock.mockImplementation(function () {
      return {
        resolve: resolveMock.mockImplementation(async (callback) => {
          callback({
            event: { msg: 'success' },
            type: 'success'
          })
        })
      }
    })

    const tmpRoot = await fse.mkdtemp(path.join(os.tmpdir(), 'plugin-installer-local-'))
    const localTpexPath = path.join(tmpRoot, 'thirdparty-demo.tpex')
    await fse.writeFile(localTpexPath, 'not-a-valid-tar-archive')

    try {
      const installer = new PluginInstaller(async () => true)

      // 1. Scan/prepare failure on a local .tpex under os.tmpdir() must NOT delete the user file
      installFromRegistryMock.mockResolvedValueOnce({
        filePath: localTpexPath,
        provider: PluginProviderType.TPEX,
        official: false,
        metadata: { sourceType: 'file', cleanupTempFile: false }
      })
      await expect(installer.prepareInstall({ source: localTpexPath })).rejects.toThrow()
      expect(await fse.pathExists(localTpexPath)).toBe(true)

      // 2. discardPrepared after permission/source rejection (both explicit flag and missing metadata)
      const localPrepared: PreparedPluginInstall = {
        request: { source: localTpexPath },
        providerResult: {
          filePath: localTpexPath,
          provider: PluginProviderType.TPEX,
          official: false,
          metadata: { sourceType: 'file', cleanupTempFile: false }
        }
      }
      await installer.discardPrepared(localPrepared)
      expect(await fse.pathExists(localTpexPath)).toBe(true)

      await installer.discardPrepared({
        request: { source: localTpexPath },
        providerResult: {
          filePath: localTpexPath,
          provider: PluginProviderType.TPEX,
          official: false
        }
      })
      expect(await fse.pathExists(localTpexPath)).toBe(true)

      // 3. Even a file:// URL or mis-tagged cleanupTempFile: true on the same local source path stays intact
      await installer.discardPrepared({
        request: { source: pathToFileURL(localTpexPath).href },
        providerResult: {
          filePath: localTpexPath,
          provider: PluginProviderType.FILE,
          official: false,
          metadata: { cleanupTempFile: true }
        }
      })
      expect(await fse.pathExists(localTpexPath)).toBe(true)

      // 4. Successful finalizeInstall must also preserve the user's local .tpex under os.tmpdir()
      await installer.finalizeInstall(localPrepared)
      expect(await fse.pathExists(localTpexPath)).toBe(true)
    } finally {
      await fse.remove(tmpRoot)
    }
  })

  it('removes installer-downloaded temp artifacts on discardPrepared and finalizeInstall', async () => {
    pluginResolverCtorMock.mockImplementation(function () {
      return {
        resolve: resolveMock.mockImplementation(async (callback) => {
          callback({
            event: { msg: 'success' },
            type: 'success'
          })
        })
      }
    })

    const remoteTemp = path.join(os.tmpdir(), `talex-plugin-${Date.now()}-a1b2c3d4e5f6.tpex`)
    const registryTemp = path.join(os.tmpdir(), `talex-plugin-${Date.now()}-112233445566.tpex`)
    const npmTemp = path.join(os.tmpdir(), `talex-plugin-${Date.now()}-abcdef123456.tgz`)
    await Promise.all([
      fse.writeFile(remoteTemp, 'remote-bytes'),
      fse.writeFile(registryTemp, 'registry-bytes'),
      fse.writeFile(npmTemp, 'npm-bytes')
    ])

    try {
      const installer = new PluginInstaller(async () => true)

      await installer.discardPrepared({
        request: { source: 'https://example.com/demo.tpex' },
        providerResult: {
          filePath: remoteTemp,
          provider: PluginProviderType.TPEX,
          official: false,
          metadata: { sourceType: 'file', cleanupTempFile: true }
        }
      })
      expect(await fse.pathExists(remoteTemp)).toBe(false)

      await installer.finalizeInstall({
        request: { source: 'tpex:demo-plugin' },
        providerResult: {
          filePath: registryTemp,
          provider: PluginProviderType.TPEX,
          official: true,
          metadata: { sourceType: 'registry', cleanupTempFile: true }
        }
      })
      expect(await fse.pathExists(registryTemp)).toBe(false)

      // Fallback without explicit metadata still cleans up downloadToTempFile-patterned archives
      await installer.discardPrepared({
        request: { source: 'npm:@scope/demo-plugin' },
        providerResult: {
          filePath: npmTemp,
          provider: PluginProviderType.NPM,
          official: false
        }
      })
      expect(await fse.pathExists(npmTemp)).toBe(false)
    } finally {
      await Promise.all([
        fse.remove(remoteTemp).catch(() => undefined),
        fse.remove(registryTemp).catch(() => undefined),
        fse.remove(npmTemp).catch(() => undefined)
      ])
    }
  })
})
