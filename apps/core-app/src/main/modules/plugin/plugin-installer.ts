import type { IManifest, PluginSecurityScanReport } from '@talex-touch/utils/plugin'
import type {
  PluginInstallRequest,
  PluginInstallResult,
  PluginInstallSummary
} from '@talex-touch/utils/plugin/providers'
import type { RiskPromptHandler, RiskPromptInput } from '@talex-touch/utils/plugin/risk'
import type { ResolverOptions } from './plugin-resolver'
import fs from 'node:fs'
import path from 'node:path'
import url from 'node:url'
import { PluginProviderType } from '@talex-touch/utils/plugin/providers'
import { BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import fse from 'fs-extra'
import { t } from '../../utils/i18n-helper'
import { createLogger } from '../../utils/logger'
import { ensureDefaultProvidersRegistered, installFromRegistry } from './providers'
import { isInstallerManagedTempFile } from './providers/temp-file-utils'
import { getPluginSdkHardCutGate, SDKAPI_BLOCKED_CODE } from './sdkapi-hard-cut-gate'
import { inspectTpexPackage, isTpexPackagePath } from './tpex-package-inspector'

const pluginInstallerLog = createLogger('PluginSystem').child('Installer')

function createDialogRiskPrompt(): RiskPromptHandler {
  return async (input: RiskPromptInput) => {
    if (input.level === 'trusted') return true

    const window = BrowserWindow.getFocusedWindow()
    const dialogOptions: MessageBoxOptions = {
      type: 'warning',
      buttons: [t('nativeDialogs.pluginInstallRisk.continue'), t('common.cancel')],
      defaultId: 1,
      cancelId: 1,
      title: t('nativeDialogs.pluginInstallRisk.title'),
      message: t('nativeDialogs.pluginInstallRisk.message'),
      detail:
        input.description ??
        t('nativeDialogs.pluginInstallRisk.detail', {
          sourceType: input.sourceType,
          sourceId: input.sourceId
        }),
      noLink: true
    }
    const { response } = window
      ? await dialog.showMessageBox(window, dialogOptions)
      : await dialog.showMessageBox(dialogOptions)

    return response === 0
  }
}

function isRemoteSource(source: string): boolean {
  return /^https?:\/\//i.test(source)
}

function resolveLocalSourcePath(source: string): string | null {
  const trimmed = source.trim()
  if (!trimmed || isRemoteSource(trimmed)) return null
  if (/^(?:tpex|npm|github):/i.test(trimmed)) return null
  if (trimmed.toLowerCase().startsWith('file://')) {
    try {
      return url.fileURLToPath(trimmed)
    } catch {
      return null
    }
  }
  return path.resolve(trimmed)
}

function normalizeComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSameFilePath(left: string, right: string): boolean {
  const normalizedLeft = normalizeComparablePath(left)
  const normalizedRight = normalizeComparablePath(right)
  if (normalizedLeft === normalizedRight) return true

  try {
    return (
      normalizeComparablePath(fs.realpathSync(left)) ===
      normalizeComparablePath(fs.realpathSync(right))
    )
  } catch {
    return false
  }
}

/** The install failure code for each `ResolverStatus` a package read can fail with, by name. */
const RESOLVER_FAILURE_CODES: Record<string, string> = {
  UNCOMPRESS_ERROR: 'PLUGIN_PACKAGE_UNREADABLE',
  MANIFEST_NOT_FOUND: 'PLUGIN_MANIFEST_NOT_FOUND',
  INVALID_MANIFEST: 'PLUGIN_MANIFEST_INVALID'
}

/**
 * Resolves and validates plugin manifest.
 *
 * @remarks
 * Dynamic import prevents circular dependency with plugin-resolver module.
 */
async function runResolver(
  filePath: string,
  whole: boolean,
  options?: ResolverOptions
): Promise<{ manifest?: IManifest } & { code: string }> {
  const { PluginResolver, ResolverStatus } = await import('./plugin-resolver')
  return new Promise((resolve, reject) => {
    const resolver = new PluginResolver(filePath)
    resolver
      .resolve(
        ({ event, type }) => {
          if (type === 'error') {
            // A failed read reports a `ResolverStatus` number, which says nothing to whoever reads
            // the failure; an install step reports its own message, which is passed on as it is.
            const status = typeof event.msg === 'number' ? ResolverStatus[event.msg] : undefined
            const message = status ? RESOLVER_FAILURE_CODES[status] : undefined
            reject(new Error(message ?? String(event.msg)))
            return
          }
          if (event.msg && typeof event.msg === 'object') {
            resolve({ code: 'success', manifest: event.msg as IManifest })
            return
          }
          if (type === 'success') {
            resolve({ code: typeof event.msg === 'string' ? event.msg : 'success' })
            return
          }
          reject(new Error('PLUGIN_MANIFEST_INVALID'))
        },
        whole,
        options
      )
      .catch(reject)
  })
}

function assertManifestSdkCompatibility(manifest?: IManifest): void {
  if (!manifest) return

  const pluginName =
    typeof manifest.name === 'string' && manifest.name.trim().length > 0
      ? manifest.name.trim()
      : 'unknown'
  const gate = getPluginSdkHardCutGate(pluginName, manifest.sdkapi)
  if (!gate.blocked) return

  const error = new Error(
    gate.message || `Plugin "${pluginName}" is blocked by the sdkapi hard-cut gate.`
  ) as Error & { code?: string }
  error.name = SDKAPI_BLOCKED_CODE
  error.code = SDKAPI_BLOCKED_CODE
  throw error
}

export interface PreparedPluginInstall {
  request: PluginInstallRequest
  providerResult: PluginInstallResult
  manifest?: IManifest
  artifactSha256?: string
  securityScanDecision?: PluginSecurityScanReport['decision']
}

export interface PluginInstallOptions {
  onDownloadProgress?: (progress: number) => void
  autoResolve?: boolean
  installOptions?: ResolverOptions['installOptions']
}

export class PluginInstaller {
  private readonly riskPrompt: RiskPromptHandler

  constructor(riskPrompt?: RiskPromptHandler) {
    ensureDefaultProvidersRegistered()
    this.riskPrompt = riskPrompt ?? createDialogRiskPrompt()
  }

  async install(
    request: PluginInstallRequest,
    options?: PluginInstallOptions
  ): Promise<PluginInstallSummary> {
    const prepared = await this.prepareInstall(request, options)

    if (options?.autoResolve === false) {
      return { manifest: prepared.manifest, providerResult: prepared.providerResult }
    }

    return this.finalizeInstall(prepared, {
      installOptions: options?.installOptions
    })
  }

  async prepareInstall(
    request: PluginInstallRequest,
    options?: PluginInstallOptions
  ): Promise<PreparedPluginInstall> {
    const providerResult = await installFromRegistry(request, {
      riskPrompt: this.riskPrompt,
      downloadOptions: options?.onDownloadProgress
        ? {
            onProgress: (value: number) => {
              try {
                options.onDownloadProgress?.(Math.max(0, Math.min(100, value)))
              } catch (error) {
                pluginInstallerLog.warn('Plugin download progress callback failed', {
                  meta: { source: request.source },
                  error
                })
              }
            }
          }
        : undefined
    })

    if (!providerResult) {
      throw new Error('No provider found to handle this source')
    }

    assertManifestSdkCompatibility(providerResult.manifest)

    let manifest = providerResult.manifest
    let artifactSha256: string | undefined
    let securityScanDecision: PluginSecurityScanReport['decision'] | undefined

    const isRegistrySource = providerResult.metadata?.sourceType === 'registry'
    if (
      providerResult.filePath &&
      isTpexPackagePath(providerResult.filePath) &&
      !isRegistrySource
    ) {
      try {
        const expectedArtifactSha256 =
          typeof providerResult.metadata?.artifactSha256 === 'string'
            ? providerResult.metadata.artifactSha256
            : undefined
        const inspection = await inspectTpexPackage({
          filePath: providerResult.filePath,
          expectedArtifactSha256
        })
        manifest = inspection.manifest
        artifactSha256 = inspection.artifactSha256
        securityScanDecision = inspection.securityScan.decision
        providerResult.manifest = inspection.manifest
        providerResult.metadata = {
          ...(providerResult.metadata ?? {}),
          artifactSha256: inspection.artifactSha256,
          ...(inspection.fileMapSha256 ? { fileMapSha256: inspection.fileMapSha256 } : {}),
          securityScanDecision: inspection.securityScan.decision
        }
      } catch (error) {
        await this.cleanupIfNeeded(request.source, providerResult)
        throw error
      }
    } else if (!manifest && providerResult.filePath) {
      manifest = (await this.previewManifest(providerResult.filePath))?.manifest
    }

    assertManifestSdkCompatibility(manifest)

    if (options?.onDownloadProgress) {
      try {
        options.onDownloadProgress(100)
      } catch (error) {
        pluginInstallerLog.warn('Failed to finalize plugin install progress update', {
          meta: { source: request.source },
          error
        })
      }
    }

    return {
      request,
      providerResult,
      manifest,
      ...(artifactSha256 ? { artifactSha256 } : {}),
      ...(securityScanDecision ? { securityScanDecision } : {})
    }
  }

  async finalizeInstall(
    prepared: PreparedPluginInstall,
    options?: { installOptions?: ResolverOptions['installOptions'] }
  ): Promise<PluginInstallSummary> {
    const baseInstallOptions = options?.installOptions
    const installOptions =
      prepared.artifactSha256 || isTpexPackagePath(prepared.providerResult.filePath)
        ? {
            ...baseInstallOptions,
            ...(isTpexPackagePath(prepared.providerResult.filePath) &&
            !baseInstallOptions?.archiveFormat
              ? { archiveFormat: 'tpex' as const }
              : {}),
            ...(prepared.artifactSha256 && !baseInstallOptions?.expectedArtifactSha256
              ? { expectedArtifactSha256: prepared.artifactSha256 }
              : {})
          }
        : baseInstallOptions

    await runResolver(prepared.providerResult.filePath!, true, {
      installOptions
    })

    await this.cleanupIfNeeded(prepared.request.source, prepared.providerResult)

    return {
      manifest: prepared.manifest,
      providerResult: prepared.providerResult
    }
  }

  async discardPrepared(prepared: PreparedPluginInstall): Promise<void> {
    await this.cleanupIfNeeded(prepared.request.source, prepared.providerResult)
  }

  private async previewManifest(filePath: string): Promise<{ manifest?: IManifest }> {
    try {
      return await runResolver(filePath, false)
    } catch (error) {
      pluginInstallerLog.warn('Failed to preview plugin manifest', {
        meta: { filePath },
        error
      })
      return {}
    }
  }

  private shouldCleanupArtifact(source: string, providerResult: PluginInstallResult): boolean {
    const filePath = providerResult.filePath
    if (!filePath) return false

    const explicitCleanup = providerResult.metadata?.cleanupTempFile
    if (explicitCleanup === false) return false

    // Never unlink a user-owned local file supplied directly as the install source,
    // even when that file lives inside os.tmpdir() (e.g. Linux /tmp or temp test fixtures).
    if (!isRemoteSource(source)) {
      const localSourcePath = resolveLocalSourcePath(source)
      if (localSourcePath && isSameFilePath(localSourcePath, filePath)) {
        return false
      }
      if (providerResult.provider === PluginProviderType.FILE) {
        return false
      }
    }

    if (explicitCleanup === true) return true
    if (isRemoteSource(source)) return true
    return isInstallerManagedTempFile(filePath)
  }

  private async cleanupIfNeeded(
    source: string,
    providerResult: PluginInstallResult
  ): Promise<void> {
    const filePath = providerResult.filePath
    if (!filePath || !this.shouldCleanupArtifact(source, providerResult)) return

    const normalized = path.normalize(filePath)
    try {
      await fse.remove(normalized)
    } catch (error) {
      pluginInstallerLog.warn('Failed to cleanup temporary plugin install file', {
        meta: { source, filePath: normalized },
        error
      })
    }
  }
}
