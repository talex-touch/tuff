import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { TempFileService } from '../../../service/temp-file.service'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fse from 'fs-extra'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSecureStoreValue, setSecureStoreValue } from '../../../utils/secure-store'
import { pluginBusinessSecretPrefix } from '../host/plugin-business-capabilities'
import {
  createPluginSecretCleanupService,
  PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL,
  PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL,
  PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY,
  pluginPreferenceSecretPrefix,
  pluginVaultBindingSecretPrefix,
  registerPluginSecretCleanupTransportHandlers
} from './plugin-secret-cleanup-service'

describe('PluginSecretCleanupService', () => {
  const createdRoots: string[] = []

  afterEach(async () => {
    await Promise.all(createdRoots.splice(0).map((dir) => fse.remove(dir)))
  })

  async function createHarness() {
    const root = await fse.mkdtemp(path.join(tmpdir(), 'plugin-secret-cleanup-'))
    createdRoots.push(root)
    const secureStoreRoot = path.join(root, 'secure-store')
    const dataRootA = path.join(root, 'data', 'alpha-plugin')
    const dataRootB = path.join(root, 'data', 'beta-plugin')
    await fse.ensureDir(path.join(dataRootA, 'temp'))
    await fse.ensureDir(path.join(dataRootB, 'temp'))
    await fse.writeFile(path.join(dataRootA, 'state.json'), '{"k":"v"}', 'utf-8')
    await fse.writeFile(path.join(dataRootA, 'temp', 'scratch.tmp'), 'temporary', 'utf-8')

    // Populate real encrypted AES-256-GCM entries for alpha-plugin AND sibling beta-plugin
    await setSecureStoreValue(secureStoreRoot, 'plugin.alpha-plugin.api_token', 'alpha-secret-1')
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginBusinessSecretPrefix('alpha-plugin')}oauth_refresh`,
      'alpha-secret-2'
    )
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginPreferenceSecretPrefix('alpha-plugin')}openai_key`,
      'sk-secret-pref'
    )
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginVaultBindingSecretPrefix('alpha-plugin')}vault_ref_1`,
      'vault-binding-token'
    )

    // Sibling plugin secrets must remain completely isolated!
    await setSecureStoreValue(secureStoreRoot, 'plugin.beta-plugin.api_token', 'beta-keep-secret')
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginVaultBindingSecretPrefix('beta-plugin')}vault_ref_beta`,
      'beta-vault-keep'
    )

    const pluginDataRows = new Map<string, string>([
      [
        `alpha-plugin:${PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY}`,
        JSON.stringify(['binding-1', 'binding-2'])
      ],
      [`beta-plugin:${PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY}`, JSON.stringify(['beta-binding-1'])]
    ])

    const hostVaultBindings = new Map<string, number>([
      ['alpha-plugin', 1],
      ['beta-plugin', 1]
    ])

    const tempNamespaces = new Map<string, { items: number; bytes: number }>()
    const tempFileService = {
      getNamespaceConfig: vi.fn((ns: string) =>
        tempNamespaces.has(ns) ? { namespace: ns } : null
      ),
      registerNamespace: vi.fn((cfg: { namespace: string }) => {
        if (!tempNamespaces.has(cfg.namespace)) {
          tempNamespaces.set(cfg.namespace, { items: 2, bytes: 128 })
        }
      }),
      inspectNamespace: vi.fn(async (ns: string) => {
        const state = tempNamespaces.get(ns) ?? { items: 0, bytes: 0 }
        return {
          itemCount: state.items,
          byteCount: state.bytes,
          failedItemCount: 0,
          bounded: false,
          cancelled: false
        }
      }),
      cleanupNamespace: vi.fn(async (ns: string) => {
        const state = tempNamespaces.get(ns) ?? { items: 0, bytes: 0 }
        tempNamespaces.set(ns, { items: 0, bytes: 0 })
        return {
          deletedItemCount: state.items,
          deletedByteCount: state.bytes,
          failedItemCount: 0,
          bounded: false,
          cancelled: false
        }
      })
    } as unknown as TempFileService

    const openSqlitePlugins = new Set<string>(['alpha-plugin'])
    const sqliteResources = {
      closePlugin: vi.fn(async (name: string) => {
        openSqlitePlugins.delete(name)
      }),
      hasPlugin: vi.fn((name: string) => openSqlitePlugins.has(name))
    }

    const service = createPluginSecretCleanupService({
      secureStoreRootPath: secureStoreRoot,
      tempFileService,
      sqliteResources,
      dbUtils: {
        getPluginData: async (pluginId, key) => {
          const value = pluginDataRows.get(`${pluginId}:${key}`)
          return value !== undefined ? { value } : null
        },
        deletePluginData: async (pluginId, key) => {
          if (key) {
            pluginDataRows.delete(`${pluginId}:${key}`)
          } else {
            for (const rowKey of [...pluginDataRows.keys()]) {
              if (rowKey.startsWith(`${pluginId}:`)) pluginDataRows.delete(rowKey)
            }
          }
        }
      },
      vaultBindings: {
        countBindings: (pluginName) => hostVaultBindings.get(pluginName) ?? 0,
        revokeBindings: (pluginName) => {
          const prev = hostVaultBindings.get(pluginName) ?? 0
          hostVaultBindings.delete(pluginName)
          return prev
        }
      },
      resolveDataRootPath: (pluginName) =>
        pluginName === 'alpha-plugin' ? dataRootA : pluginName === 'beta-plugin' ? dataRootB : null
    })

    return {
      root,
      secureStoreRoot,
      dataRootA,
      dataRootB,
      pluginDataRows,
      hostVaultBindings,
      sqliteResources,
      service
    }
  }

  it('inspects credentials, Secret Vault bindings, storage, and temp files with zero plaintext leakage', async () => {
    const { service } = await createHarness()
    const summary = await service.inspect('alpha-plugin')

    expect(summary).toEqual({
      pluginName: 'alpha-plugin',
      credentialsCount: 3, // 1 legacy + 1 business + 1 preference
      storageSecretCount: 2,
      preferenceSecretCount: 1,
      vaultBindingCount: 4, // 1 encrypted vault secret + 2 plugin_data bindings + 1 host vault binding
      storageFileCount: 1,
      storageTotalBytes: Buffer.byteLength('{"k":"v"}'),
      tempItemCount: 3, // 2 namespace items + 1 local temp file
      tempTotalBytes: 128 + Buffer.byteLength('temporary'),
      hasSensitiveData: true,
      hasAnyCleanupTargets: true
    })

    // Ensure zero secret plaintext appears anywhere in the serialized DTO
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('alpha-secret')
    expect(serialized).not.toContain('sk-secret-pref')
    expect(serialized).not.toContain('vault-binding-token')
  })

  it('cleans credentials, Secret Vault bindings, temp files, and optional storage to zero while isolating sibling plugins', async () => {
    const {
      service,
      secureStoreRoot,
      dataRootA,
      pluginDataRows,
      hostVaultBindings,
      sqliteResources
    } = await createHarness()

    const result = await service.cleanup({
      pluginName: 'alpha-plugin',
      trigger: 'permission-revoke',
      clearCredentials: true,
      clearVaultBindings: true,
      clearTempFiles: true,
      clearStorage: true
    })

    expect(result.success).toBe(true)
    expect(result.verifiedClean).toBe(true)
    expect(result.trigger).toBe('permission-revoke')
    expect(result.removedCredentials).toBe(3)
    expect(result.removedVaultBindings).toBe(4)
    expect(result.clearedTempItems).toBe(3)
    expect(result.clearedStorage).toBe(true)
    expect(result.closedSqlite).toBe(true)
    expect(sqliteResources.closePlugin).toHaveBeenCalledWith('alpha-plugin')

    expect(result.residualSummary).toMatchObject({
      credentialsCount: 0,
      vaultBindingCount: 0,
      tempItemCount: 0,
      storageFileCount: 0,
      hasSensitiveData: false,
      hasAnyCleanupTargets: false
    })
    expect(await fse.pathExists(path.join(dataRootA, 'temp'))).toBe(false)
    expect(await fse.pathExists(path.join(dataRootA, 'state.json'))).toBe(false)

    // Verify alpha-plugin encrypted entries are gone, while beta-plugin entries survive untouched
    expect(await getSecureStoreValue(secureStoreRoot, 'plugin.alpha-plugin.api_token')).toBeNull()
    expect(
      await getSecureStoreValue(
        secureStoreRoot,
        `${pluginVaultBindingSecretPrefix('alpha-plugin')}vault_ref_1`
      )
    ).toBeNull()
    expect(await getSecureStoreValue(secureStoreRoot, 'plugin.beta-plugin.api_token')).toBe(
      'beta-keep-secret'
    )
    expect(
      await getSecureStoreValue(
        secureStoreRoot,
        `${pluginVaultBindingSecretPrefix('beta-plugin')}vault_ref_beta`
      )
    ).toBe('beta-vault-keep')
    expect(pluginDataRows.has(`beta-plugin:${PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY}`)).toBe(true)
    expect(hostVaultBindings.get('beta-plugin')).toBe(1)
  })

  it('rejects plugin callers fail-closed on host-only transport endpoints', async () => {
    const { service } = await createHarness()
    const handlers = new Map<string, (payload: unknown, ctx: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (p: unknown, c: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return () => handlers.delete(event.toEventName())
        }
      )
    } as unknown as ITuffTransportMain

    const disposers = registerPluginSecretCleanupTransportHandlers({
      transport,
      service,
      logHandlerError: vi.fn()
    })

    const inspectHandler = handlers.get(PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL)!
    const executeHandler = handlers.get(PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL)!

    // Plugin caller MUST be denied fail-closed
    const pluginInspect = await inspectHandler(
      { pluginName: 'alpha-plugin' },
      { plugin: { name: 'alpha-plugin' } }
    )
    expect(pluginInspect).toMatchObject({
      success: false,
      code: 'PLUGIN_SECRET_CLEANUP_HOST_ONLY'
    })

    const pluginExecute = await executeHandler(
      { pluginName: 'alpha-plugin', trigger: 'manual' },
      { plugin: { name: 'evil-plugin' } }
    )
    expect(pluginExecute).toMatchObject({
      success: false,
      code: 'PLUGIN_SECRET_CLEANUP_HOST_ONLY'
    })

    // Host renderer (no context.plugin) succeeds
    const hostInspect = await inspectHandler({ pluginName: 'alpha-plugin' }, {})
    expect(hostInspect).toMatchObject({
      success: true,
      summary: expect.objectContaining({
        pluginName: 'alpha-plugin',
        credentialsCount: 3,
        vaultBindingCount: 4
      })
    })

    for (const dispose of disposers) dispose()
  })
})
