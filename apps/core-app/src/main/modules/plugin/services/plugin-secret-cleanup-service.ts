import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { TempFileService } from '../../../service/temp-file.service'
import path from 'node:path'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import fse from 'fs-extra'
import {
  countSecureStoreValuesByPrefixes,
  deleteSecureStoreValuesByPrefixes
} from '../../../utils/secure-store'
import { pluginBusinessSecretPrefix } from '../host/plugin-business-capabilities'
import { purgePluginTempNamespace, resolvePluginTempNamespace } from '../plugin-temp-namespace'

const SAFE_SECURE_STORE_PREFIX_PATTERN = /^[a-z0-9._-]{1,80}$/i

export const PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL = 'plugin:secret-cleanup:inspect'
export const PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL = 'plugin:secret-cleanup:execute'
export const PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY = 'secret_vault_bindings'

export type PluginSecretCleanupTrigger = 'uninstall' | 'permission-revoke' | 'manual'

export interface PluginSecretCleanupSummary {
  readonly pluginName: string
  readonly credentialsCount: number
  readonly storageSecretCount: number
  readonly preferenceSecretCount: number
  readonly vaultBindingCount: number
  readonly storageFileCount: number
  readonly storageTotalBytes: number
  readonly tempItemCount: number
  readonly tempTotalBytes: number
  readonly hasSensitiveData: boolean
  readonly hasAnyCleanupTargets: boolean
}

export interface PluginSecretCleanupRequest {
  readonly pluginName: string
  readonly trigger?: PluginSecretCleanupTrigger
  readonly clearCredentials?: boolean
  readonly clearVaultBindings?: boolean
  readonly clearTempFiles?: boolean
  readonly clearStorage?: boolean
  readonly closeSqlite?: boolean
}

export interface PluginSecretCleanupResult {
  readonly success: boolean
  readonly pluginName: string
  readonly trigger: PluginSecretCleanupTrigger
  readonly removedCredentials: number
  readonly removedVaultBindings: number
  readonly clearedTempItems: number
  readonly clearedStorage: boolean
  readonly closedSqlite: boolean
  readonly verifiedClean: boolean
  readonly residualSummary: PluginSecretCleanupSummary
  readonly code?: string
  readonly error?: string
}

export interface PluginSecretCleanupInspectResponse {
  readonly success: boolean
  readonly summary?: PluginSecretCleanupSummary
  readonly code?: string
  readonly error?: string
}

export interface PluginSecretVaultBindingAdapter {
  countBindings(pluginName: string): number | Promise<number>
  revokeBindings(pluginName: string): number | void | Promise<number | void>
}

export interface PluginSecretCleanupDbUtils {
  getPluginData?: (
    pluginId: string,
    key: string
  ) => Promise<{ readonly value?: string | null } | null | undefined>
  deletePluginData?: (pluginId: string, key?: string) => Promise<unknown>
}

export interface PluginSecretCleanupPluginTarget {
  readonly name: string
  getDataPath?: () => string
  getStorageStats?: () =>
    | { readonly fileCount: number; readonly totalSize: number }
    | Promise<{ readonly fileCount: number; readonly totalSize: number }>
  clearStorage?: () =>
    | { readonly success: boolean; readonly error?: string }
    | Promise<{ readonly success: boolean; readonly error?: string }>
}

export interface PluginSecretCleanupSqliteResources {
  closePlugin: (pluginName: string) => Promise<boolean | void>
  hasPlugin: (pluginName: string) => boolean
}

export interface PluginSecretCleanupServiceOptions {
  readonly secureStoreRootPath: string
  readonly tempFileService: TempFileService
  readonly sqliteResources?: PluginSecretCleanupSqliteResources
  readonly dbUtils?: PluginSecretCleanupDbUtils
  readonly vaultBindings?: PluginSecretVaultBindingAdapter
  readonly resolvePlugin?: (
    pluginName: string
  ) => PluginSecretCleanupPluginTarget | null | undefined
  readonly resolveDataRootPath?: (pluginName: string) => string | null | undefined
  readonly onSecretUnavailable?: (message: string) => void
}

export interface PluginSecretCleanupService {
  inspect(pluginName: string): Promise<PluginSecretCleanupSummary>
  cleanup(request: PluginSecretCleanupRequest): Promise<PluginSecretCleanupResult>
  purgePluginSecretsAndVaultBindings(
    pluginName: string,
    options?: { readonly includeHostVaultBindings?: boolean }
  ): Promise<void>
  countVaultBindingResiduals(pluginName: string): Promise<number>
}

function isValidSecureStorePrefix(prefix: string): boolean {
  return SAFE_SECURE_STORE_PREFIX_PATTERN.test(prefix)
}

export function pluginLegacySecretPrefix(pluginName: string): string {
  return `plugin.${pluginName}.`
}

export function pluginPreferenceSecretPrefix(pluginName: string): string {
  return `${pluginBusinessSecretPrefix(pluginName)}pref.`
}

export function pluginVaultBindingSecretPrefix(pluginName: string): string {
  return `${pluginBusinessSecretPrefix(pluginName)}vault.`
}

/**
 * Returns the canonical secure-store prefixes covering all plugin credentials, preferences,
 * and plugin-scoped Secret Vault binding credentials in deterministic order.
 */
export function buildPluginCredentialPrefixes(pluginName: string): readonly string[] {
  const candidates = [pluginLegacySecretPrefix(pluginName), pluginBusinessSecretPrefix(pluginName)]
  return Object.freeze(candidates.filter(isValidSecureStorePrefix))
}

function normalizePluginName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128) return null
  if (trimmed === '.' || trimmed === '..' || /[\\/\0]/.test(trimmed)) return null
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseVaultBindingMetadataCount(rawValue: string | null | undefined): number {
  if (typeof rawValue !== 'string' || !rawValue.trim()) return 0
  try {
    const parsed = JSON.parse(rawValue) as unknown
    if (Array.isArray(parsed)) return parsed.length
    if (isRecord(parsed)) {
      if (Array.isArray(parsed.bindings)) return parsed.bindings.length
      if (Array.isArray(parsed.entries)) return parsed.entries.length
      return Object.keys(parsed).length
    }
    return 1
  } catch {
    return 1
  }
}

async function countSecureStoreSafe(
  rootPath: string,
  prefixes: readonly string[],
  onSecretUnavailable?: (message: string) => void
): Promise<number> {
  if (!rootPath) return 0
  const valid = prefixes.filter(isValidSecureStorePrefix)
  if (valid.length === 0) return 0
  return countSecureStoreValuesByPrefixes(rootPath, valid, (message) =>
    onSecretUnavailable?.(message)
  )
}

async function deleteSecureStoreSafe(
  rootPath: string,
  prefixes: readonly string[],
  onSecretUnavailable?: (message: string) => void
): Promise<number> {
  if (!rootPath) return 0
  const valid = prefixes.filter(isValidSecureStorePrefix)
  if (valid.length === 0) return 0
  return deleteSecureStoreValuesByPrefixes(rootPath, valid, (message) =>
    onSecretUnavailable?.(message)
  )
}

async function inspectDirectoryFilesSafe(
  dirPath: string,
  excludedSubdirs?: ReadonlySet<string>
): Promise<{ readonly itemCount: number; readonly totalBytes: number }> {
  let rootStat: fse.Stats
  try {
    rootStat = await fse.lstat(dirPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { itemCount: 0, totalBytes: 0 }
    }
    throw error
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return { itemCount: 0, totalBytes: 0 }
  }

  let itemCount = 0
  let totalBytes = 0
  const stack: Array<{ readonly dir: string; readonly depth: number }> = [
    { dir: dirPath, depth: 0 }
  ]

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > 16) continue
    const entries = await fse.readdir(current.dir).catch(() => [] as string[])
    for (const entryName of entries) {
      if (current.depth === 0 && excludedSubdirs?.has(entryName)) continue
      const entryPath = path.join(current.dir, entryName)
      const stat = await fse.lstat(entryPath).catch(() => null)
      if (!stat || stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        stack.push({ dir: entryPath, depth: current.depth + 1 })
      } else if (stat.isFile()) {
        itemCount += 1
        totalBytes += stat.size
      }
    }
  }

  return { itemCount, totalBytes }
}

async function removeDirectorySafelyNoFollow(targetPath: string): Promise<boolean> {
  let stat: fse.Stats
  try {
    stat = await fse.lstat(targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
  if (stat.isSymbolicLink()) {
    throw new Error('PLUGIN_TEMP_PATH_SYMLINK_FORBIDDEN')
  }
  if (!stat.isDirectory()) return false
  const [canonicalTarget, canonicalParent] = await Promise.all([
    fse.realpath(targetPath),
    fse.realpath(path.dirname(targetPath))
  ])
  if (canonicalTarget !== path.join(canonicalParent, path.basename(targetPath))) {
    throw new Error('PLUGIN_TEMP_PATH_SYMLINK_FORBIDDEN')
  }
  await fse.remove(targetPath)
  return true
}

function emptySummary(pluginName: string): PluginSecretCleanupSummary {
  return Object.freeze({
    pluginName,
    credentialsCount: 0,
    storageSecretCount: 0,
    preferenceSecretCount: 0,
    vaultBindingCount: 0,
    storageFileCount: 0,
    storageTotalBytes: 0,
    tempItemCount: 0,
    tempTotalBytes: 0,
    hasSensitiveData: false,
    hasAnyCleanupTargets: false
  })
}

export function createPluginSecretCleanupService(
  options: PluginSecretCleanupServiceOptions
): PluginSecretCleanupService {
  const resolveDataPath = (pluginName: string): string | null => {
    const explicit = options.resolveDataRootPath?.(pluginName)
    if (typeof explicit === 'string' && explicit.trim()) {
      return path.resolve(explicit)
    }
    const plugin = options.resolvePlugin?.(pluginName)
    const fromPlugin = plugin?.getDataPath?.()
    return typeof fromPlugin === 'string' && fromPlugin.trim() ? path.resolve(fromPlugin) : null
  }

  const readVaultBindingRowCount = async (pluginName: string): Promise<number> => {
    if (!options.dbUtils?.getPluginData) return 0
    const row = await options.dbUtils.getPluginData(
      pluginName,
      PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY
    )
    return parseVaultBindingMetadataCount(row?.value)
  }

  const countVaultBindingResiduals = async (pluginName: string): Promise<number> => {
    const normalized = normalizePluginName(pluginName)
    if (!normalized) return 0
    const [encryptedVaultCount, dbBindingCount, hostBindingCount] = await Promise.all([
      countSecureStoreSafe(
        options.secureStoreRootPath,
        [pluginVaultBindingSecretPrefix(normalized)],
        options.onSecretUnavailable
      ),
      readVaultBindingRowCount(normalized),
      Promise.resolve(options.vaultBindings?.countBindings(normalized) ?? 0)
    ])
    return encryptedVaultCount + dbBindingCount + Math.max(0, Number(hostBindingCount) || 0)
  }

  const inspect = async (rawPluginName: string): Promise<PluginSecretCleanupSummary> => {
    const pluginName = normalizePluginName(rawPluginName)
    if (!pluginName) {
      throw new Error('PLUGIN_SECRET_CLEANUP_INVALID_PLUGIN')
    }

    const credentialPrefixes = buildPluginCredentialPrefixes(pluginName)
    const prefPrefix = pluginPreferenceSecretPrefix(pluginName)
    const vaultPrefix = pluginVaultBindingSecretPrefix(pluginName)
    const dataRootPath = resolveDataPath(pluginName)
    const plugin = options.resolvePlugin?.(pluginName)

    const namespace = resolvePluginTempNamespace(pluginName)
    if (!options.tempFileService.getNamespaceConfig(namespace)) {
      options.tempFileService.registerNamespace({
        namespace,
        retentionMs: null,
        automaticCleanup: false
      })
    }

    const [
      totalScopedSecureCount,
      preferenceSecretCount,
      encryptedVaultCount,
      dbVaultBindingCount,
      hostVaultBindingCount,
      tempNamespaceInspection,
      localTempStats,
      storageStats
    ] = await Promise.all([
      countSecureStoreSafe(
        options.secureStoreRootPath,
        credentialPrefixes,
        options.onSecretUnavailable
      ),
      countSecureStoreSafe(options.secureStoreRootPath, [prefPrefix], options.onSecretUnavailable),
      countSecureStoreSafe(options.secureStoreRootPath, [vaultPrefix], options.onSecretUnavailable),
      readVaultBindingRowCount(pluginName),
      Promise.resolve(options.vaultBindings?.countBindings(pluginName) ?? 0),
      options.tempFileService.inspectNamespace(namespace, { maxRows: 10_000 }),
      dataRootPath
        ? inspectDirectoryFilesSafe(path.join(dataRootPath, 'temp'))
        : Promise.resolve({ itemCount: 0, totalBytes: 0 }),
      plugin?.getStorageStats
        ? Promise.resolve()
            .then(() => plugin.getStorageStats!())
            .catch(() => ({ fileCount: 0, totalSize: 0 }))
        : dataRootPath
          ? inspectDirectoryFilesSafe(dataRootPath, new Set(['temp', 'cache'])).then((stats) => ({
              fileCount: stats.itemCount,
              totalSize: stats.totalBytes
            }))
          : Promise.resolve({ fileCount: 0, totalSize: 0 })
    ])

    const vaultBindingCount =
      encryptedVaultCount + dbVaultBindingCount + Math.max(0, Number(hostVaultBindingCount) || 0)
    const storageSecretCount = Math.max(
      0,
      totalScopedSecureCount - preferenceSecretCount - encryptedVaultCount
    )
    const credentialsCount = storageSecretCount + preferenceSecretCount
    const tempItemCount = Math.max(0, tempNamespaceInspection.itemCount) + localTempStats.itemCount
    const tempTotalBytes =
      Math.max(0, tempNamespaceInspection.byteCount) + localTempStats.totalBytes
    const storageFileCount = Math.max(0, storageStats.fileCount)
    const storageTotalBytes = Math.max(0, storageStats.totalSize)
    const hasSensitiveData = credentialsCount > 0 || vaultBindingCount > 0
    const hasAnyCleanupTargets = hasSensitiveData || tempItemCount > 0 || storageFileCount > 0

    return Object.freeze({
      pluginName,
      credentialsCount,
      storageSecretCount,
      preferenceSecretCount,
      vaultBindingCount,
      storageFileCount,
      storageTotalBytes,
      tempItemCount,
      tempTotalBytes,
      hasSensitiveData,
      hasAnyCleanupTargets
    })
  }

  const purgePluginSecretsAndVaultBindings = async (
    rawPluginName: string,
    purgeOptions?: { readonly includeHostVaultBindings?: boolean }
  ): Promise<void> => {
    const pluginName = normalizePluginName(rawPluginName)
    if (!pluginName) {
      throw new Error('PLUGIN_SECRET_CLEANUP_INVALID_PLUGIN')
    }

    await deleteSecureStoreSafe(
      options.secureStoreRootPath,
      buildPluginCredentialPrefixes(pluginName),
      options.onSecretUnavailable
    )

    if (options.dbUtils?.getPluginData && options.dbUtils?.deletePluginData) {
      const existingBindingRow = await options.dbUtils.getPluginData(
        pluginName,
        PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY
      )
      if (existingBindingRow && existingBindingRow.value !== undefined) {
        await options.dbUtils.deletePluginData(pluginName, PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY)
      }
    }

    if (purgeOptions?.includeHostVaultBindings !== false && options.vaultBindings) {
      await options.vaultBindings.revokeBindings(pluginName)
    }
  }

  const cleanup = async (
    request: PluginSecretCleanupRequest
  ): Promise<PluginSecretCleanupResult> => {
    const trigger: PluginSecretCleanupTrigger = request.trigger ?? 'manual'
    const pluginName = normalizePluginName(request.pluginName)
    if (!pluginName) {
      return Object.freeze({
        success: false,
        pluginName: typeof request.pluginName === 'string' ? request.pluginName : '',
        trigger,
        removedCredentials: 0,
        removedVaultBindings: 0,
        clearedTempItems: 0,
        clearedStorage: false,
        closedSqlite: false,
        verifiedClean: false,
        residualSummary: emptySummary(''),
        code: 'PLUGIN_SECRET_CLEANUP_INVALID_PLUGIN',
        error: 'Invalid plugin name.'
      })
    }

    const clearCredentials = request.clearCredentials ?? true
    const clearVaultBindings = request.clearVaultBindings ?? true
    const clearTempFiles = request.clearTempFiles ?? true
    const clearStorage = request.clearStorage ?? false
    const closeSqlite = request.closeSqlite ?? (clearStorage || trigger !== 'manual')

    try {
      const before = await inspect(pluginName)
      let closedSqlite = false
      if (closeSqlite && options.sqliteResources) {
        await options.sqliteResources.closePlugin(pluginName)
        closedSqlite = true
      }

      if (clearCredentials && clearVaultBindings) {
        await deleteSecureStoreSafe(
          options.secureStoreRootPath,
          buildPluginCredentialPrefixes(pluginName),
          options.onSecretUnavailable
        )
      } else if (clearCredentials) {
        await deleteSecureStoreSafe(
          options.secureStoreRootPath,
          buildPluginCredentialPrefixes(pluginName),
          options.onSecretUnavailable
        )
      } else if (clearVaultBindings) {
        await deleteSecureStoreSafe(
          options.secureStoreRootPath,
          [pluginVaultBindingSecretPrefix(pluginName)],
          options.onSecretUnavailable
        )
      }

      if (clearVaultBindings) {
        if (options.dbUtils?.getPluginData && options.dbUtils?.deletePluginData) {
          const existingRow = await options.dbUtils.getPluginData(
            pluginName,
            PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY
          )
          if (existingRow && existingRow.value !== undefined) {
            await options.dbUtils.deletePluginData(
              pluginName,
              PLUGIN_SECRET_VAULT_BINDINGS_DATA_KEY
            )
          }
        }
        if (options.vaultBindings) {
          await options.vaultBindings.revokeBindings(pluginName)
        }
      }

      if (clearTempFiles) {
        await purgePluginTempNamespace(options.tempFileService, pluginName)
        const dataRootPath = resolveDataPath(pluginName)
        if (dataRootPath) {
          await removeDirectorySafelyNoFollow(path.join(dataRootPath, 'temp'))
        }
      }

      let clearedStorage = false
      if (clearStorage) {
        const plugin = options.resolvePlugin?.(pluginName)
        if (plugin?.clearStorage) {
          const result = await plugin.clearStorage()
          if (!result.success) {
            throw new Error(result.error || 'PLUGIN_STORAGE_CLEAR_FAILED')
          }
          clearedStorage = true
        } else {
          const dataRootPath = resolveDataPath(pluginName)
          if (dataRootPath && (await fse.pathExists(dataRootPath))) {
            const entries = await fse.readdir(dataRootPath)
            for (const entryName of entries) {
              if (entryName === 'temp' && !clearTempFiles) continue
              const target = path.join(dataRootPath, entryName)
              const stat = await fse.lstat(target).catch(() => null)
              if (!stat || stat.isSymbolicLink()) continue
              await fse.remove(target)
            }
          }
          clearedStorage = true
        }
      }

      const residualSummary = await inspect(pluginName)
      const sqliteResidual = Boolean(closeSqlite && options.sqliteResources?.hasPlugin(pluginName))
      const verifiedClean =
        (!clearCredentials || residualSummary.credentialsCount === 0) &&
        (!clearVaultBindings || residualSummary.vaultBindingCount === 0) &&
        (!clearTempFiles || residualSummary.tempItemCount === 0) &&
        (!clearStorage || residualSummary.storageFileCount === 0) &&
        !sqliteResidual

      return Object.freeze({
        success: verifiedClean,
        pluginName,
        trigger,
        removedCredentials: Math.max(0, before.credentialsCount - residualSummary.credentialsCount),
        removedVaultBindings: Math.max(
          0,
          before.vaultBindingCount - residualSummary.vaultBindingCount
        ),
        clearedTempItems: Math.max(0, before.tempItemCount - residualSummary.tempItemCount),
        clearedStorage,
        closedSqlite,
        verifiedClean,
        residualSummary,
        ...(verifiedClean
          ? {}
          : {
              code: 'PLUGIN_SECRET_CLEANUP_RESIDUAL_DETECTED',
              error:
                'One or more plugin credentials, vault bindings, or temp files could not be removed.'
            })
      })
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z][A-Z0-9_]{2,96}$/.test(error.message)
          ? error.message
          : 'PLUGIN_SECRET_CLEANUP_FAILED'
      const residualSummary = await inspect(pluginName).catch(() => emptySummary(pluginName))
      return Object.freeze({
        success: false,
        pluginName,
        trigger,
        removedCredentials: 0,
        removedVaultBindings: 0,
        clearedTempItems: 0,
        clearedStorage: false,
        closedSqlite: false,
        verifiedClean: false,
        residualSummary,
        code,
        error: 'Plugin secret cleanup failed.'
      })
    }
  }

  return Object.freeze({
    inspect,
    cleanup,
    purgePluginSecretsAndVaultBindings,
    countVaultBindingResiduals
  })
}

export interface PluginSecretCleanupTransportContext {
  readonly transport: ITuffTransportMain
  readonly service: PluginSecretCleanupService
  readonly logHandlerError: (handler: string, error: unknown) => void
}

function isPluginCaller(context: unknown): boolean {
  return isRecord(context) && context.plugin != null
}

function parseCleanupTrigger(value: unknown): PluginSecretCleanupTrigger {
  if (value === 'uninstall' || value === 'permission-revoke' || value === 'manual') {
    return value
  }
  return 'manual'
}

/**
 * Registers host-only transport handlers for inspecting and executing plugin secret/vault/temp cleanup.
 * Plugin callers are rejected fail-closed with `PLUGIN_SECRET_CLEANUP_HOST_ONLY`.
 */
export function registerPluginSecretCleanupTransportHandlers(
  context: PluginSecretCleanupTransportContext
): Array<() => void> {
  const { transport, service, logHandlerError } = context
  const inspectEvent = defineRawEvent<{ pluginName: string }, PluginSecretCleanupInspectResponse>(
    PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL
  )
  const executeEvent = defineRawEvent<PluginSecretCleanupRequest, PluginSecretCleanupResult>(
    PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL
  )

  return [
    transport.on(inspectEvent, async (payload, handlerContext) => {
      if (isPluginCaller(handlerContext)) {
        return {
          success: false,
          code: 'PLUGIN_SECRET_CLEANUP_HOST_ONLY',
          error: 'Secret cleanup inspection is host-only.'
        }
      }
      const pluginName = isRecord(payload) ? normalizePluginName(payload.pluginName) : null
      if (!pluginName) {
        return {
          success: false,
          code: 'PLUGIN_SECRET_CLEANUP_INVALID_PLUGIN',
          error: 'Invalid plugin name.'
        }
      }
      try {
        const summary = await service.inspect(pluginName)
        return { success: true, summary }
      } catch (error) {
        logHandlerError(
          PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL,
          new Error('PLUGIN_SECRET_CLEANUP_INSPECT_FAILED')
        )
        return {
          success: false,
          code: 'PLUGIN_SECRET_CLEANUP_INSPECT_FAILED',
          error:
            error instanceof Error ? 'Unable to inspect plugin credentials.' : 'Inspection failed.'
        }
      }
    }),
    transport.on(executeEvent, async (payload, handlerContext) => {
      if (isPluginCaller(handlerContext)) {
        return Object.freeze({
          success: false,
          pluginName: '',
          trigger: 'manual' as const,
          removedCredentials: 0,
          removedVaultBindings: 0,
          clearedTempItems: 0,
          clearedStorage: false,
          closedSqlite: false,
          verifiedClean: false,
          residualSummary: emptySummary(''),
          code: 'PLUGIN_SECRET_CLEANUP_HOST_ONLY',
          error: 'Secret cleanup execution is host-only.'
        })
      }
      if (!isRecord(payload)) {
        return Object.freeze({
          success: false,
          pluginName: '',
          trigger: 'manual' as const,
          removedCredentials: 0,
          removedVaultBindings: 0,
          clearedTempItems: 0,
          clearedStorage: false,
          closedSqlite: false,
          verifiedClean: false,
          residualSummary: emptySummary(''),
          code: 'PLUGIN_SECRET_CLEANUP_INVALID_PLUGIN',
          error: 'Invalid cleanup payload.'
        })
      }

      const request: PluginSecretCleanupRequest = {
        pluginName: typeof payload.pluginName === 'string' ? payload.pluginName : '',
        trigger: parseCleanupTrigger(payload.trigger),
        ...(typeof payload.clearCredentials === 'boolean'
          ? { clearCredentials: payload.clearCredentials }
          : {}),
        ...(typeof payload.clearVaultBindings === 'boolean'
          ? { clearVaultBindings: payload.clearVaultBindings }
          : {}),
        ...(typeof payload.clearTempFiles === 'boolean'
          ? { clearTempFiles: payload.clearTempFiles }
          : {}),
        ...(typeof payload.clearStorage === 'boolean'
          ? { clearStorage: payload.clearStorage }
          : {}),
        ...(typeof payload.closeSqlite === 'boolean' ? { closeSqlite: payload.closeSqlite } : {})
      }

      const result = await service.cleanup(request)
      if (!result.success && result.code) {
        logHandlerError(PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL, new Error(result.code))
      }
      return result
    })
  ]
}
