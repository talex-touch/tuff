import type { IManifest, PluginInstallConfirmRequest } from '@talex-touch/utils/plugin'
import type { PluginApiUninstallRequest } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { ProductionPluginDataDispositionOwner } from '../../../../apps/core-app/src/main/modules/plugin/plugin-data-disposition-production'
import type { TempFileService } from '../../../../apps/core-app/src/main/service/temp-file.service'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CURRENT_SDK_VERSION, PluginStatus } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionGuard } from '../../../../apps/core-app/src/main/modules/permission/permission-guard'
import { PermissionStore } from '../../../../apps/core-app/src/main/modules/permission/permission-store'
import { pluginBusinessSecretPrefix } from '../../../../apps/core-app/src/main/modules/plugin/host/plugin-business-capabilities'
import { PluginInstallQueue } from '../../../../apps/core-app/src/main/modules/plugin/install-queue'
import {
  createProductionPluginDataDispositionCoordinator,

} from '../../../../apps/core-app/src/main/modules/plugin/plugin-data-disposition-production'
import { PluginInstaller } from '../../../../apps/core-app/src/main/modules/plugin/plugin-installer'
import { PluginResolver } from '../../../../apps/core-app/src/main/modules/plugin/plugin-resolver'
import {
  createPluginSecretCleanupService,
  PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL,
  PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY,
  pluginPreferenceSecretPrefix,
  pluginVaultBindingSecretPrefix,
  registerPluginSecretCleanupTransportHandlers,
} from '../../../../apps/core-app/src/main/modules/plugin/services/plugin-secret-cleanup-service'
import {
  inspectTpexPackage,
  TpexPackageInspectorError,
} from '../../../../apps/core-app/src/main/modules/plugin/tpex-package-inspector'
import {
  getSecureStoreValue,
  setSecureStoreValue,
} from '../../../../apps/core-app/src/main/utils/secure-store'
import {
  assertPluginSecurityScan,
  scanBuiltPluginPackage,
} from '../../../../packages/tuff-cli-core/src/security-scan'
import { generateSignature } from '../../../../packages/tuff-cli-core/src/security-util'
import { runValidate } from '../../../../packages/tuff-cli-core/src/validate'

const resolverMocks = vi.hoisted(() => ({
  clearStorageData: vi.fn(async () => undefined),
  clearCache: vi.fn(async () => undefined),
  fromPartition: vi.fn(),
  pluginModule: {
    filePath: '',
    pluginManager: {
      getPluginByName: vi.fn<() => unknown>(() => null),
      loadPlugin: vi.fn<() => Promise<boolean>>(async () => true),
      unloadPlugin: vi.fn<() => Promise<boolean>>(async () => true),
      uninstallPlugin: vi.fn<() => Promise<boolean>>(async () => true),
      enablePlugin: vi.fn<() => Promise<boolean>>(async () => true),
    },
  },
}))

vi.mock('electron', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const electronMock = {
    ...actual,
    app: {
      getAppPath: () => tmpdir(),
      getPath: () => tmpdir(),
      getVersion: () => '2.4.15',
      isPackaged: false,
    },
    dialog: {
      showSaveDialog: vi.fn(async () => ({ canceled: true })),
    },
    ipcMain: {
      handle: vi.fn(),
      on: vi.fn(),
      removeHandler: vi.fn(),
      removeListener: vi.fn(),
    },
    MessageChannelMain: vi.fn(),
    net: {
      fetch: vi.fn(),
    },
    session: {
      fromPartition: resolverMocks.fromPartition.mockImplementation(() => ({
        clearStorageData: resolverMocks.clearStorageData,
        clearCache: resolverMocks.clearCache,
      })),
    },
  }
  return {
    ...electronMock,
    default: electronMock,
  }
})

vi.mock('../../../../apps/core-app/src/main/modules/plugin/plugin-module', () => ({
  pluginModule: resolverMocks.pluginModule,
}))

vi.mock('../../../../apps/core-app/src/main/modules/plugin/plugin-ui-utils', () => ({
  checkPluginActiveUI: vi.fn(async () => ({
    hasActiveUI: false,
    coreBox: false,
    divisionBoxSessions: [],
  })),
}))

vi.mock('../../../../apps/core-app/src/main/utils/i18n-helper', () => ({
  t: (key: string) => key,
}))

const TAR_BLOCK_SIZE = 512

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  buffer.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length, 'ascii')
}

function createTarEntry(name: string, content: string): Buffer {
  const body = Buffer.from(content, 'utf8')
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0)
  header.write(name, 0, Math.min(Buffer.byteLength(name, 'utf8'), 100), 'utf8')
  writeOctal(header, 100, 8, 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, body.length)
  writeOctal(header, 136, 12, 1_700_000_000)
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.fill(0x20, 148, 156)
  let checksum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) checksum += header[i]!
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  const padLen = (TAR_BLOCK_SIZE - (body.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE
  return Buffer.concat([header, body, Buffer.alloc(padLen, 0)])
}

function buildTpexArchive(options: {
  name: string
  version: string
  indexJs: string
  extraFiles?: Record<string, string>
  tamperSignature?: boolean
  sdkapi?: number
  requiredPermissions?: string[]
}): { bytes: Buffer, manifest: IManifest, sha256: string } {
  const files: Record<string, string> = {
    'index.js': options.indexJs,
    ...(options.extraFiles ?? {}),
  }
  const fileHashes: Record<string, string> = {}
  for (const [relPath, content] of Object.entries(files)) {
    fileHashes[relPath] = `sha256-${createHash('sha256').update(content).digest('hex')}`
  }

  const manifest: Record<string, unknown> = {
    id: `com.thirdparty.${options.name}`,
    name: options.name,
    version: options.version,
    description: `Third-party lifecycle plugin ${options.version}`,
    author: 'Community Author',
    main: 'index.js',
    sdkapi: options.sdkapi ?? CURRENT_SDK_VERSION,
    category: 'utilities',
    permissions: {
      required: options.requiredPermissions ?? ['fs.read', 'storage.plugin'],
      optional: [],
    },
    permissionReasons: {
      'fs.read': 'Read user-selected project files',
      'storage.plugin': 'Persist third-party plugin settings and encrypted tokens',
    },
    _files: fileHashes,
    _signature: options.tamperSignature ? 'tampered-invalid-sig==' : generateSignature(fileHashes),
  }

  const chunks: Buffer[] = []
  for (const [relPath, content] of Object.entries(files)) {
    chunks.push(createTarEntry(relPath, content))
  }
  chunks.push(createTarEntry('manifest.json', JSON.stringify(manifest)))
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0))
  const bytes = Buffer.concat(chunks)
  return {
    bytes,
    manifest: manifest as unknown as IManifest,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  }
  catch {
    return false
  }
}

function createInMemoryPermissionStore(rootDir: string): PermissionStore {
  let persistedData = {
    version: 1,
    grants: {} as Record<string, Record<string, never>>,
    auditLogs: [] as never[],
  }
  return new PermissionStore(path.join(rootDir, 'permissions.sqlite'), {
    createBackend: () => ({
      initialize: async () => undefined,
      load: async () => JSON.parse(JSON.stringify(persistedData)),
      persist: async (next) => {
        persistedData = JSON.parse(JSON.stringify(next))
      },
      close: async () => undefined,
    }),
  })
}

describe('third-party .tpex plugin ecosystem full lifecycle (sealed E2E)', () => {
  const createdRoots: string[] = []

  afterEach(async () => {
    await Promise.all(createdRoots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
    resolverMocks.pluginModule.filePath = ''
    vi.clearAllMocks()
  })

  it('closes dev validation -> security scan -> fail-closed install/auth -> upgrade & fault rollback -> permission revoke & uninstall secret cleanup to zero', async () => {
    const rawRoot = await mkdtemp(path.join(tmpdir(), 'tpex-e2e-lifecycle-'))
    createdRoots.push(rawRoot)
    const root = await realpath(rawRoot)

    const pluginName = 'thirdparty-lifecycle'
    const siblingName = 'sibling-keep-plugin'
    const packagesDir = path.join(root, 'packages')
    const installRoot = path.join(root, 'installed-plugins')
    const dataRoot = path.join(root, 'plugin-data', pluginName)
    const secureStoreRoot = path.join(root, 'secure-store')
    await mkdir(packagesDir, { recursive: true })
    await mkdir(installRoot, { recursive: true })
    await mkdir(dataRoot, { recursive: true })
    resolverMocks.pluginModule.filePath = installRoot

    // =========================================================================
    // Stage 1: Dev manifest validation (tuff-cli-core runValidate)
    // =========================================================================
    const invalidDevDir = path.join(root, 'dev-invalid')
    await mkdir(invalidDevDir, { recursive: true })
    await writeFile(
      path.join(invalidDevDir, 'manifest.json'),
      JSON.stringify({
        id: 'com.thirdparty.invalid',
        name: pluginName,
        version: '1.0.0',
        category: 'utilities',
        // missing sdkapi -> must fail validation
      }),
    )
    await expect(
      runValidate(['--manifest', path.join(invalidDevDir, 'manifest.json'), '--strict']),
    ).rejects.toThrow()

    const validDevDir = path.join(root, 'dev-valid')
    await mkdir(validDevDir, { recursive: true })
    await writeFile(
      path.join(validDevDir, 'manifest.json'),
      JSON.stringify({
        id: `com.thirdparty.${pluginName}`,
        name: pluginName,
        version: '1.0.0',
        description: 'Valid third-party plugin',
        author: 'Community Author',
        main: 'index.js',
        sdkapi: CURRENT_SDK_VERSION,
        category: 'utilities',
        permissions: { required: ['storage.plugin'], optional: [] },
      }),
    )
    await expect(
      runValidate(['--manifest', path.join(validDevDir, 'manifest.json'), '--strict']),
    ).resolves.toBeUndefined()

    // =========================================================================
    // Stage 2: Malicious .tpex packages rejected fail-closed before extraction
    // =========================================================================
    const evilEscape = buildTpexArchive({
      name: 'evil-escape',
      version: '1.0.0',
      indexJs: 'import { app } from "electron"\nexport const leak = app\n',
    })
    const evilEscapePath = path.join(packagesDir, 'evil-escape.tpex')
    await writeFile(evilEscapePath, evilEscape.bytes)

    const cliEvilReport = scanBuiltPluginPackage({ packagePath: evilEscapePath })
    expect(cliEvilReport.decision).toBe('blocked')
    expect(() => assertPluginSecurityScan(cliEvilReport)).toThrow('PLUGIN_SCAN_RAW_RUNTIME_ESCAPE')
    await expect(inspectTpexPackage({ filePath: evilEscapePath })).rejects.toThrow(
      TpexPackageInspectorError,
    )

    const tamperedSig = buildTpexArchive({
      name: 'tampered-sig',
      version: '1.0.0',
      indexJs: 'module.exports = { ok: true }\n',
      tamperSignature: true,
    })
    const tamperedSigPath = path.join(packagesDir, 'tampered-sig.tpex')
    await writeFile(tamperedSigPath, tamperedSig.bytes)
    await expect(inspectTpexPackage({ filePath: tamperedSigPath })).rejects.toThrow(
      /PLUGIN_PACKAGE_INTEGRITY_INVALID/,
    )

    const bundledNodeModules = buildTpexArchive({
      name: 'bundled-nm',
      version: '1.0.0',
      indexJs: 'module.exports = { ok: true }\n',
      extraFiles: { 'node_modules/bad-dep/index.js': 'module.exports = 1\n' },
    })
    const bundledNmPath = path.join(packagesDir, 'bundled-nm.tpex')
    await writeFile(bundledNmPath, bundledNodeModules.bytes)
    await expect(inspectTpexPackage({ filePath: bundledNmPath })).rejects.toThrow(
      /PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN/,
    )

    // =========================================================================
    // Stage 3: Clean v1.0.0 .tpex -> fail-closed permission denial -> grant & activate
    // =========================================================================
    const v1Pkg = buildTpexArchive({
      name: pluginName,
      version: '1.0.0',
      indexJs: 'module.exports = { version: "1.0.0" }\n',
    })
    const v1Path = path.join(packagesDir, `${pluginName}-1.0.0.tpex`)
    await writeFile(v1Path, v1Pkg.bytes)
    // Exercise raw os.tmpdir() prefix on all platforms (including macOS where realpath
    // rewrites /var/folders -> /private/var/folders while Linux keeps /tmp verbatim).
    const v1TmpdirSourcePath = path.join(rawRoot, 'packages', `${pluginName}-1.0.0.tpex`)

    const cliCleanReport = scanBuiltPluginPackage({ packagePath: v1Path })
    expect(cliCleanReport.decision).toBe('passed')
    expect(cliCleanReport.artifactSha256).toBe(v1Pkg.sha256)

    const permissionStore = createInMemoryPermissionStore(root)
    await permissionStore.initialize()
    permissionStore.setDeclaredPermissions(pluginName, {
      required: ['fs.read', 'storage.plugin'],
      optional: [],
    })
    const permissionGuard = new PermissionGuard(permissionStore)

    // Before explicit user grant, protected capability access MUST fail closed!
    expect(permissionGuard.check(pluginName, 'fs:read', CURRENT_SDK_VERSION)).toMatchObject({
      allowed: false,
      code: 'PERMISSION_DENIED',
    })

    const installer = new PluginInstaller()
    let denyPermissionNext = true
    const promptHistory: Array<{ kind: string, official?: boolean }> = []
    let queueRef: PluginInstallQueue | null = null
    const mockTransport = {
      sendToWindow: vi.fn(async (_windowId: number, event: unknown, payload: unknown) => {
        if (event !== PluginEvents.install.confirm)
          return
        const req = payload as PluginInstallConfirmRequest
        promptHistory.push({ kind: req.kind, official: req.official })
        if (req.kind === 'source') {
          queueRef?.handleConfirmResponse({ taskId: req.taskId, decision: 'accept' })
          return
        }
        queueRef?.handleConfirmResponse(
          denyPermissionNext
            ? { taskId: req.taskId, decision: 'reject', reason: 'USER_DENIED_PERMISSIONS' }
            : { taskId: req.taskId, decision: 'accept', grantMode: 'always' },
        )
      }),
    } as unknown as ITuffTransportMain

    const queue = new PluginInstallQueue(installer, mockTransport, 1, {
      resolvePermissionConfirmation: ({ manifest }) => ({
        taskId: '',
        kind: 'permissions',
        pluginId: manifest?.name ?? pluginName,
        pluginName: manifest?.name ?? pluginName,
        permissions: {
          required: ['fs.read', 'storage.plugin'],
          optional: [],
          reasons: {
            'fs.read': 'Read user-selected project files',
            'storage.plugin': 'Persist encrypted tokens',
          },
        },
      }),
      onPermissionConfirmed: async ({ response, manifest }) => {
        if (response.decision === 'accept' && manifest?.name) {
          await permissionStore.grant(manifest.name, 'fs.read', 'user')
          await permissionStore.grant(manifest.name, 'storage.plugin', 'user')
        }
      },
    })
    queueRef = queue

    // 3a. Malicious package through PluginInstallQueue -> rejected BEFORE any confirmation prompt
    const evilQueueResult = await queue.enqueue({ source: evilEscapePath })
    expect(evilQueueResult.status).toBe('error')
    if (evilQueueResult.status === 'error') {
      expect(evilQueueResult.message).toContain('PLUGIN_SCAN_BLOCKED')
    }
    expect(promptHistory).toHaveLength(0)
    expect(await pathExists(path.join(installRoot, 'evil-escape'))).toBe(false)
    expect(await pathExists(evilEscapePath)).toBe(true)

    // 3b. User denies permission on v1 -> fail closed, zero installed files, permission still denied
    const deniedResult = await queue.enqueue({
      source: v1TmpdirSourcePath,
      // Attempt to spoof official/trusted flags -> must be ignored by main process
      metadata: { official: true, trusted: true },
    })
    expect(deniedResult.status).toBe('error')
    expect(promptHistory).toEqual([
      { kind: 'source', official: false },
      { kind: 'permissions', official: undefined },
    ])
    expect(await pathExists(path.join(installRoot, pluginName))).toBe(false)
    expect(await pathExists(v1TmpdirSourcePath)).toBe(true)
    expect(permissionGuard.check(pluginName, 'fs:read', CURRENT_SDK_VERSION)).toMatchObject({
      allowed: false,
      code: 'PERMISSION_DENIED',
    })

    // 3c. User accepts source + grants fs.read & storage.plugin -> v1 installs cleanly with prod mode enforced
    denyPermissionNext = false
    const installedResult = await queue.enqueue({ source: v1TmpdirSourcePath })
    expect(installedResult).toMatchObject({ status: 'success', official: false })
    expect(await pathExists(v1TmpdirSourcePath)).toBe(true)

    const installedCodeDir = path.join(installRoot, pluginName)
    const installedManifest = JSON.parse(
      await readFile(path.join(installedCodeDir, 'manifest.json'), 'utf-8'),
    )
    expect(installedManifest.version).toBe('1.0.0')
    expect(installedManifest.dev).toEqual({ enable: false, address: '', source: false })
    expect(permissionGuard.check(pluginName, 'fs:read', CURRENT_SDK_VERSION)).toMatchObject({
      allowed: true,
    })

    // Simulate runtime data, logs, temp files, encrypted secrets & Secret Vault bindings
    await mkdir(path.join(installedCodeDir, 'data'), { recursive: true })
    await mkdir(path.join(installedCodeDir, 'logs'), { recursive: true })
    await writeFile(path.join(installedCodeDir, 'data', 'state.json'), '{"counter":7}', 'utf-8')
    await writeFile(path.join(installedCodeDir, 'logs', 'runtime.log'), 'v1-boot-ok\n', 'utf-8')

    await mkdir(path.join(dataRoot, 'temp'), { recursive: true })
    await mkdir(path.join(dataRoot, 'cache'), { recursive: true })
    await writeFile(path.join(dataRoot, 'settings.json'), '{"theme":"dark"}', 'utf-8')
    await writeFile(path.join(dataRoot, 'temp', 'scratch.tmp'), 'ephemeral', 'utf-8')
    await writeFile(path.join(dataRoot, 'cache', 'cache.bin'), 'cached', 'utf-8')

    await setSecureStoreValue(secureStoreRoot, `plugin.${pluginName}.api_key`, 'secret-api-v1')
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginBusinessSecretPrefix(pluginName)}refresh_token`,
      'secret-refresh-v1',
    )
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginPreferenceSecretPrefix(pluginName)}webhook_secret`,
      'secret-pref-v1',
    )
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginVaultBindingSecretPrefix(pluginName)}vault_1`,
      'secret-vault-binding-v1',
    )
    // Sibling plugin secret & binding MUST survive all cleanups/uninstalls of target plugin
    await setSecureStoreValue(secureStoreRoot, `plugin.${siblingName}.api_key`, 'sibling-secret')
    await setSecureStoreValue(
      secureStoreRoot,
      `${pluginVaultBindingSecretPrefix(siblingName)}vault_s1`,
      'sibling-vault',
    )

    // =========================================================================
    // Stage 4: Upgrade v1 -> v2 (preserving data/ & logs/), TOCTOU guard, and v3 fault rollback
    // =========================================================================
    const v2Pkg = buildTpexArchive({
      name: pluginName,
      version: '2.0.0',
      indexJs: 'module.exports = { version: "2.0.0" }\n',
    })
    const v2Path = path.join(packagesDir, `${pluginName}-2.0.0.tpex`)
    await writeFile(v2Path, v2Pkg.bytes)

    const v1Disable = vi.fn(async () => true)
    const v2Disable = vi.fn(async () => true)
    resolverMocks.pluginModule.pluginManager.getPluginByName.mockReturnValue({
      status: PluginStatus.ACTIVE,
      disable: v1Disable,
    })
    resolverMocks.pluginModule.pluginManager.loadPlugin.mockResolvedValue(true)
    resolverMocks.pluginModule.pluginManager.enablePlugin.mockResolvedValue(true)

    const upgradeCb = vi.fn()
    await new PluginResolver(v2Path).install(v2Pkg.manifest, upgradeCb, {
      forceUpdate: true,
      autoReEnable: true,
      enforceProdMode: true,
      archiveFormat: 'tpex',
      expectedArtifactSha256: v2Pkg.sha256,
    })
    expect(upgradeCb).toHaveBeenCalledWith('success', 'success')
    expect(await readFile(path.join(installedCodeDir, 'index.js'), 'utf-8')).toContain('2.0.0')
    expect(await readFile(path.join(installedCodeDir, 'data', 'state.json'), 'utf-8')).toBe(
      '{"counter":7}',
    )
    expect(await readFile(path.join(installedCodeDir, 'logs', 'runtime.log'), 'utf-8')).toBe(
      'v1-boot-ok\n',
    )

    // 4a. TOCTOU digest swap rejected fail-closed, leaving v2 intact
    const v3Pkg = buildTpexArchive({
      name: pluginName,
      version: '3.0.0',
      indexJs: 'module.exports = { version: "3.0.0" }\n',
    })
    const v3Path = path.join(packagesDir, `${pluginName}-3.0.0.tpex`)
    await writeFile(v3Path, v3Pkg.bytes)
    const toctouCb = vi.fn()
    await new PluginResolver(v3Path).install(v3Pkg.manifest, toctouCb, {
      forceUpdate: true,
      archiveFormat: 'tpex',
      expectedArtifactSha256: v2Pkg.sha256, // stale digest!
    })
    expect(toctouCb).toHaveBeenCalledWith(
      expect.stringContaining('PLUGIN_PACKAGE_ARTIFACT_DIGEST_MISMATCH'),
      'error',
    )
    expect(await readFile(path.join(installedCodeDir, 'index.js'), 'utf-8')).toContain('2.0.0')

    // 4b. Broken v3 fails activation (LOAD_FAILED) -> atomic rollback restores v2 + data/ + logs/ + cleans .staging
    resolverMocks.pluginModule.pluginManager.getPluginByName
      .mockReturnValueOnce({ status: PluginStatus.ACTIVE, disable: v2Disable })
      .mockReturnValueOnce({ status: PluginStatus.LOAD_FAILED, disable: vi.fn(async () => true) })
      .mockReturnValueOnce({ status: PluginStatus.LOAD_FAILED, disable: vi.fn(async () => true) })
      .mockReturnValueOnce({ status: PluginStatus.DISABLED, disable: v2Disable })
    resolverMocks.pluginModule.pluginManager.loadPlugin.mockResolvedValue(true)
    resolverMocks.pluginModule.pluginManager.enablePlugin.mockResolvedValue(true)

    const rollbackCb = vi.fn()
    await new PluginResolver(v3Path).install(v3Pkg.manifest, rollbackCb, {
      forceUpdate: true,
      autoReEnable: true,
      enforceProdMode: true,
      archiveFormat: 'tpex',
      expectedArtifactSha256: v3Pkg.sha256,
    })
    expect(rollbackCb).toHaveBeenCalledWith(
      expect.stringContaining('PLUGIN_UPDATE_LOAD_FAILED'),
      'error',
    )
    expect(await readFile(path.join(installedCodeDir, 'index.js'), 'utf-8')).toContain('2.0.0')
    expect(await readFile(path.join(installedCodeDir, 'data', 'state.json'), 'utf-8')).toBe(
      '{"counter":7}',
    )
    expect(await pathExists(path.join(installRoot, '.staging'))).toBe(false)

    // =========================================================================
    // Stage 5: Permission revocation + Secret Cleanup Service (host-only + zero residual)
    // =========================================================================
    const pluginDataRows = new Map<string, string>([
      [`${pluginName}:${PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY}`, JSON.stringify(['vault-row-1'])],
      [`${pluginName}:install_source`, JSON.stringify({ provider: 'file' })],
      [`${siblingName}:${PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY}`, JSON.stringify(['sibling-row-1'])],
    ])
    const hostVaultBindings = new Map<string, number>([
      [pluginName, 1],
      [siblingName, 1],
    ])
    const tempNamespaces = new Map<string, { items: number, bytes: number }>()
    const tempFileService = {
      getNamespaceConfig: (ns: string) => (tempNamespaces.has(ns) ? { namespace: ns } : null),
      registerNamespace: (cfg: { namespace: string }) => {
        if (!tempNamespaces.has(cfg.namespace)) {
          tempNamespaces.set(cfg.namespace, { items: 1, bytes: 64 })
        }
      },
      inspectNamespace: async (ns: string) => {
        const state = tempNamespaces.get(ns) ?? { items: 0, bytes: 0 }
        return {
          itemCount: state.items,
          byteCount: state.bytes,
          failedItemCount: 0,
          bounded: false,
          cancelled: false,
        }
      },
      cleanupNamespace: async (ns: string) => {
        const state = tempNamespaces.get(ns) ?? { items: 0, bytes: 0 }
        tempNamespaces.set(ns, { items: 0, bytes: 0 })
        return {
          deletedItemCount: state.items,
          deletedByteCount: state.bytes,
          failedItemCount: 0,
          bounded: false,
          cancelled: false,
        }
      },
    } as unknown as TempFileService

    const vaultBindingAdapter = {
      countBindings: (name: string) => hostVaultBindings.get(name) ?? 0,
      revokeBindings: (name: string) => {
        const prev = hostVaultBindings.get(name) ?? 0
        hostVaultBindings.delete(name)
        return prev
      },
    }
    const openSqlite = new Set<string>([pluginName])
    const sqliteResources = {
      closePlugin: async (name: string) => {
        openSqlite.delete(name)
      },
      hasPlugin: (name: string) => openSqlite.has(name),
    }
    const dbUtils = {
      getPluginData: async (pluginId: string, key: string) => {
        const value = pluginDataRows.get(`${pluginId}:${key}`)
        return value !== undefined ? { value } : null
      },
      listPluginData: async (pluginId: string) =>
        [...pluginDataRows.entries()]
          .filter(([rowKey]) => rowKey.startsWith(`${pluginId}:`))
          .map(([rowKey, value]) => ({ key: rowKey.slice(pluginId.length + 1), value })),
      countPluginData: async (pluginId: string) =>
        [...pluginDataRows.keys()].filter(rowKey => rowKey.startsWith(`${pluginId}:`)).length,
      deletePluginData: async (pluginId: string, key?: string) => {
        if (key) {
          pluginDataRows.delete(`${pluginId}:${key}`)
        }
        else {
          for (const rowKey of [...pluginDataRows.keys()]) {
            if (rowKey.startsWith(`${pluginId}:`))
              pluginDataRows.delete(rowKey)
          }
        }
      },
    }

    const cleanupService = createPluginSecretCleanupService({
      secureStoreRootPath: secureStoreRoot,
      tempFileService,
      sqliteResources,
      dbUtils,
      vaultBindings: vaultBindingAdapter,
      resolveDataRootPath: name => (name === pluginName ? dataRoot : null),
    })

    // Host-only transport guard must block any plugin caller
    const registeredHandlers = new Map<string, (p: unknown, c: unknown) => Promise<unknown>>()
    const cleanupTransport = {
      on: (
        event: { toEventName: () => string },
        handler: (payload: unknown, ctx: unknown) => Promise<unknown>,
      ) => {
        registeredHandlers.set(event.toEventName(), handler)
        return () => registeredHandlers.delete(event.toEventName())
      },
    } as unknown as ITuffTransportMain
    registerPluginSecretCleanupTransportHandlers({
      transport: cleanupTransport,
      service: cleanupService,
      logHandlerError: vi.fn(),
    })
    const pluginBlockedAttempt = await registeredHandlers.get(
      PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL,
    )!({ pluginName, trigger: 'manual' }, { plugin: { name: pluginName } })
    expect(pluginBlockedAttempt).toMatchObject({
      success: false,
      code: 'PLUGIN_SECRET_CLEANUP_HOST_ONLY',
    })

    // Revoke fs.read & storage.plugin -> guard fails closed immediately
    await permissionStore.revoke(pluginName, 'fs.read')
    await permissionStore.revoke(pluginName, 'storage.plugin')
    expect(permissionGuard.check(pluginName, 'fs:read', CURRENT_SDK_VERSION)).toMatchObject({
      allowed: false,
      code: 'PERMISSION_DENIED',
    })

    // Inspect footprint before revoke cleanup (zero plaintext!)
    const preRevokeSummary = await cleanupService.inspect(pluginName)
    expect(preRevokeSummary).toMatchObject({
      credentialsCount: 3,
      vaultBindingCount: 3,
      tempItemCount: 2,
      hasSensitiveData: true,
    })
    expect(JSON.stringify(preRevokeSummary)).not.toContain('secret-')

    const revokeCleanupResult = await cleanupService.cleanup({
      pluginName,
      trigger: 'permission-revoke',
      clearCredentials: true,
      clearVaultBindings: true,
      clearTempFiles: true,
      clearStorage: false,
    })
    expect(revokeCleanupResult).toMatchObject({
      success: true,
      verifiedClean: true,
      removedCredentials: 3,
      removedVaultBindings: 3,
      clearedTempItems: 2,
      closedSqlite: true,
    })
    expect(await getSecureStoreValue(secureStoreRoot, `plugin.${pluginName}.api_key`)).toBeNull()
    expect(await getSecureStoreValue(secureStoreRoot, `plugin.${siblingName}.api_key`)).toBe(
      'sibling-secret',
    )

    // =========================================================================
    // Stage 6: Full uninstall disposition -> every artifact verified clean to zero
    // =========================================================================
    // Re-seed one credential, one vault binding, one temp file, and a grant to prove uninstall purges all
    await permissionStore.grant(pluginName, 'storage.plugin', 'user')
    await setSecureStoreValue(secureStoreRoot, `plugin.${pluginName}.final_tok`, 'final-secret')
    hostVaultBindings.set(pluginName, 1)
    await mkdir(path.join(dataRoot, 'temp'), { recursive: true })
    await writeFile(path.join(dataRoot, 'temp', 'final.tmp'), 'x', 'utf-8')

    const owner: ProductionPluginDataDispositionOwner = Object.freeze({
      pluginName,
      folderName: pluginName,
      pluginInstanceId: 'e2e-instance-1',
      activationGeneration: 2,
      dataRootPath: dataRoot,
      codePath: installedCodeDir,
    })
    let currentOwner: ProductionPluginDataDispositionOwner | null = owner
    let runtimeActive = true

    const dispositionCoordinator = createProductionPluginDataDispositionCoordinator({
      secureStoreRootPath: secureStoreRoot,
      dbUtils,
      tempFileService,
      vaultBindings: vaultBindingAdapter,
      resolveOwner: name => (name === pluginName ? currentOwner : null),
      canStart: () => true,
      closeAdmission: async () => 'completed',
      closeRuntime: async () => {
        runtimeActive = false
        return 'completed'
      },
      closeLogger: async () => 'completed',
      revokePermissions: async (current) => {
        await permissionStore.revokeAll(current.pluginName)
      },
      invalidateAuthority: async () => undefined,
      inspectAuthorityResiduals: async current => ({
        runtime: runtimeActive,
        permissions: permissionStore.getPluginPermissions(current.pluginName).length > 0,
        pendingAuthority: false,
      }),
      purgeSecrets: async (name) => {
        await cleanupService.purgePluginSecretsAndVaultBindings(name, {
          includeHostVaultBindings: false,
        })
      },
      finalize: async (current) => {
        permissionStore.clearDeclaredPermissions(current.pluginName)
        currentOwner = null
        return 'completed'
      },
      reportUninstall: async () => 'completed',
    })

    const uninstallReq: PluginApiUninstallRequest = Object.freeze({
      version: 1,
      plugin: Object.freeze({
        name: owner.pluginName,
        pluginInstanceId: owner.pluginInstanceId,
        activationGeneration: owner.activationGeneration,
      }),
      disposition: Object.freeze({
        confirmation: 'delete-plugin-and-data',
        ordinaryExport: Object.freeze({ enabled: false }),
        portableSecretBackup: Object.freeze({ enabled: false }),
      }),
    })

    const uninstallRes = await dispositionCoordinator.uninstall(uninstallReq)
    expect(uninstallRes).toMatchObject({
      success: true,
      status: 'completed',
      installed: false,
    })
    expect(resolverMocks.fromPartition).toHaveBeenCalledWith(expect.stringContaining('persist:tuff-plugin-'))
    expect(resolverMocks.clearStorageData).toHaveBeenCalledTimes(1)
    expect(resolverMocks.clearCache).toHaveBeenCalledTimes(1)

    // Zero residuals across code, data, temp, credentials, vault bindings, permissions, and DB rows
    expect(await pathExists(installedCodeDir)).toBe(false)
    expect(await pathExists(dataRoot)).toBe(false)
    expect(await getSecureStoreValue(secureStoreRoot, `plugin.${pluginName}.final_tok`)).toBeNull()
    expect(permissionStore.getPluginPermissions(pluginName)).toEqual([])
    expect(await dbUtils.countPluginData(pluginName)).toBe(0)
    expect(hostVaultBindings.get(pluginName)).toBeUndefined()

    const postUninstallSummary = await cleanupService.inspect(pluginName)
    expect(postUninstallSummary).toMatchObject({
      credentialsCount: 0,
      vaultBindingCount: 0,
      tempItemCount: 0,
      storageFileCount: 0,
      hasSensitiveData: false,
      hasAnyCleanupTargets: false,
    })

    // Sibling plugin remains completely untouched
    expect(await getSecureStoreValue(secureStoreRoot, `plugin.${siblingName}.api_key`)).toBe(
      'sibling-secret',
    )
    expect(
      await getSecureStoreValue(
        secureStoreRoot,
        `${pluginVaultBindingSecretPrefix(siblingName)}vault_s1`,
      ),
    ).toBe('sibling-vault')
    expect(hostVaultBindings.get(siblingName)).toBe(1)

    await permissionStore.shutdown()
  })
})
