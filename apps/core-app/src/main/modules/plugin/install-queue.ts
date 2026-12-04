import type {
  NpmPluginTrustTier,
  PluginInstallConfirmRequest,
  PluginInstallConfirmResponse,
  PluginInstallProgressEvent
} from '@talex-touch/utils/plugin'
import type { PluginInstallRequest } from '@talex-touch/utils/plugin/providers/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { PluginInstaller, PreparedPluginInstall } from './plugin-installer'
import type { ResolverInstallOptions } from './plugin-resolver'
import crypto from 'node:crypto'
import { PluginProviderType } from '@talex-touch/utils/plugin/providers'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import { createLogger } from '../../utils/logger'
import { checkPluginActiveUI } from './plugin-ui-utils'
import { extractPluginTrustMetadata, verifyPluginPackageTrust } from './signature-verifier'
import { inspectTpexPackage, isTpexPackagePath } from './tpex-package-inspector'

const pluginInstallQueueLog = createLogger('PluginSystem').child('InstallQueue')

function readNpmTrustTier(metadata?: Record<string, unknown>): NpmPluginTrustTier | undefined {
  const tier = metadata?.trustTier
  if (tier === 'nexus-attested' || tier === 'npm-verified' || tier === 'npm-community') {
    return tier
  }
  return undefined
}

type PluginInstallQueueResult =
  | {
      status: 'success'
      manifest?: PreparedPluginInstall['manifest']
      provider: PreparedPluginInstall['providerResult']['provider']
      official: boolean
    }
  | {
      status: 'error'
      message: string
    }

interface InstallTask {
  id: string
  request: PluginInstallRequest
  clientMetadata?: Record<string, unknown>
  lastProgress: number
  prepared?: PreparedPluginInstall
  officialHint?: boolean
  officialActual?: boolean
  /** True only after cryptographic Nexus attestation succeeds for an official registry package. */
  verifiedOfficial?: boolean
  /** Force update existing plugin */
  forceUpdate?: boolean
  /** Auto re-enable plugin after update */
  autoReEnable?: boolean
  resolve: (response: PluginInstallQueueResult) => void
}

interface PluginInstallQueueOptions {
  assertInstallAdmission?: (payload: {
    request: PluginInstallRequest
    manifest?: PreparedPluginInstall['manifest']
    clientMetadata?: Record<string, unknown>
  }) => Promise<void> | void
  onInstallCompleted?: (payload: {
    request: PluginInstallRequest
    manifest?: PreparedPluginInstall['manifest']
    providerResult: PreparedPluginInstall['providerResult']
  }) => Promise<void> | void
  resolvePermissionConfirmation?: (payload: {
    request: PluginInstallRequest
    manifest?: PreparedPluginInstall['manifest']
    clientMetadata?: Record<string, unknown>
  }) => Promise<PluginInstallConfirmRequest | null> | PluginInstallConfirmRequest | null
  onPermissionConfirmed?: (payload: {
    request: PluginInstallConfirmRequest
    response: PluginInstallConfirmResponse
    manifest?: PreparedPluginInstall['manifest']
  }) => Promise<void> | void
}

function extractClientString(
  meta: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = meta?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

export class PluginInstallQueue {
  private readonly installer: PluginInstaller
  private readonly queue: InstallTask[] = []
  private activeTask: InstallTask | null = null
  private readonly transport: ITuffTransportMain
  private readonly targetWindowId: number
  private readonly confirmResolvers = new Map<
    string,
    { resolve: (response: PluginInstallConfirmResponse) => void; reject: (reason: Error) => void }
  >()

  private readonly options?: PluginInstallQueueOptions

  constructor(
    installer: PluginInstaller,
    transport: ITuffTransportMain,
    targetWindowId: number,
    options?: PluginInstallQueueOptions
  ) {
    this.installer = installer
    this.transport = transport
    this.targetWindowId = targetWindowId
    this.options = options
  }

  /**
   * Enqueue a plugin install request.
   * Returns a Promise that resolves when the install completes (success or failure).
   */
  enqueue(request: PluginInstallRequest): Promise<PluginInstallQueueResult> {
    const id =
      request.metadata?.taskId && typeof request.metadata.taskId === 'string'
        ? request.metadata.taskId
        : crypto.randomUUID()

    return new Promise<PluginInstallQueueResult>((resolve) => {
      const task: InstallTask = {
        id,
        request,
        clientMetadata: request.clientMetadata,
        lastProgress: -1,
        officialHint:
          typeof request.metadata?.official === 'boolean' ? request.metadata.official : undefined,
        forceUpdate:
          typeof request.metadata?.forceUpdate === 'boolean'
            ? request.metadata.forceUpdate
            : undefined,
        autoReEnable:
          typeof request.metadata?.autoReEnable === 'boolean'
            ? request.metadata.autoReEnable
            : undefined,
        resolve
      }

      this.queue.push(task)
      this.emitProgress(task, 'queued')
      this.process()
    })
  }

  handleConfirmResponse(response: PluginInstallConfirmResponse): void {
    const resolver = this.confirmResolvers.get(response.taskId)
    if (!resolver) return

    this.confirmResolvers.delete(response.taskId)

    if (response.decision === 'accept') {
      resolver.resolve(response)
    } else {
      const reasonMessage = response.reason || 'PLUGIN_INSTALL_DECLINED'
      resolver.reject(new Error(reasonMessage))
    }
  }

  hasActiveOrQueued(): boolean {
    return Boolean(this.activeTask) || this.queue.length > 0
  }

  private process(): void {
    if (this.activeTask || this.queue.length === 0) return

    const next = this.queue.shift()!
    this.activeTask = next
    void this.runTask(next)
  }

  private async runTask(task: InstallTask): Promise<void> {
    try {
      // Check for active UI views if this is an update
      if (task.forceUpdate) {
        const pluginName = extractClientString(task.clientMetadata, 'pluginName')
        if (pluginName) {
          const activeUIStatus = await checkPluginActiveUI(pluginName)
          if (activeUIStatus.hasActiveUI) {
            // Where it is open, as data: the renderer names those places in the user's language.
            const where = {
              coreBox: activeUIStatus.coreBox,
              windows: activeUIStatus.divisionBoxSessions.length
            }
            throw new Error(`PLUGIN_HAS_ACTIVE_UI:${JSON.stringify(where)}`)
          }
        }
      }

      const prepared = await this.installer.prepareInstall(task.request, {
        autoResolve: false,
        onDownloadProgress: (progress) => {
          this.emitProgress(task, 'downloading', { progress })
        }
      })

      task.prepared = prepared
      const providerMetadata = prepared.providerResult.metadata
      const isNpmProvider = prepared.providerResult.provider === PluginProviderType.NPM
      const trustMetadata = extractPluginTrustMetadata(providerMetadata)
      const npmTrustTier = isNpmProvider ? readNpmTrustTier(providerMetadata) : undefined

      // Security invariant: npm packages without verified Nexus attestation are never official,
      // regardless of `@talex-touch/` naming scope or caller metadata hints.
      task.officialActual =
        isNpmProvider && !trustMetadata ? false : Boolean(prepared.providerResult.official)

      if (prepared.providerResult.filePath) {
        this.emitProgress(task, 'verifying', { progress: 0 })

        const requiresRegistryTrust =
          !isNpmProvider &&
          (prepared.providerResult.official || providerMetadata?.sourceType === 'registry')
        if (requiresRegistryTrust && !trustMetadata)
          throw new Error('PLUGIN_TRUST_METADATA_REQUIRED')

        if (trustMetadata) {
          const trustResult = await verifyPluginPackageTrust(
            prepared.providerResult.filePath,
            trustMetadata
          )
          if (!trustResult.ok) throw new Error(trustResult.code)
          if (isTpexPackagePath(prepared.providerResult.filePath)) {
            const inspection = await inspectTpexPackage({
              filePath: prepared.providerResult.filePath,
              expectedArtifactSha256: trustResult.artifactSha256,
              expected: {
                pluginId: trustMetadata.pluginId,
                pluginName: trustMetadata.pluginName,
                version: trustMetadata.version
              }
            })
            prepared.manifest = inspection.manifest
            prepared.artifactSha256 = inspection.artifactSha256
            prepared.securityScanDecision = inspection.securityScan.decision
          }
          if (task.officialActual && providerMetadata?.sourceType === 'registry') {
            task.verifiedOfficial = true
          }
        } else if (isNpmProvider) {
          task.officialActual = false
          pluginInstallQueueLog.debug('Handled npm package trust gate without Nexus attestation', {
            meta: {
              taskId: task.id,
              source: task.request.source,
              trustTier: npmTrustTier ?? 'npm-community'
            }
          })
        } else if (isTpexPackagePath(prepared.providerResult.filePath)) {
          task.officialActual = false
          const inspection = await inspectTpexPackage({
            filePath: prepared.providerResult.filePath,
            expectedArtifactSha256: prepared.artifactSha256
          })
          prepared.manifest = inspection.manifest
          prepared.artifactSha256 = inspection.artifactSha256
          prepared.securityScanDecision = inspection.securityScan.decision
          prepared.providerResult.manifest = inspection.manifest
          prepared.providerResult.metadata = {
            ...(prepared.providerResult.metadata ?? {}),
            artifactSha256: inspection.artifactSha256,
            ...(inspection.fileMapSha256 ? { fileMapSha256: inspection.fileMapSha256 } : {}),
            securityScanDecision: inspection.securityScan.decision
          }
        }

        this.emitProgress(task, 'verifying', { progress: 100 })
      }

      // Confirmation is skipped only when the main process itself established the plugin is
      // official — officialActual is recomputed here from prepared.providerResult, not taken
      // from the request.
      //
      // Renderer metadata is display-only. Unofficial-source confirmation stays main-owned so
      // an IPC caller cannot waive it, while verified official packages skip that one risk prompt.
      const needsConfirmation = !task.officialActual
      if (needsConfirmation) {
        await this.requestConfirmation(task, {
          taskId: task.id,
          kind: 'source',
          official: Boolean(task.officialActual),
          pluginId: extractClientString(task.clientMetadata, 'pluginId'),
          pluginName:
            extractClientString(task.clientMetadata, 'pluginName') || task.prepared.manifest?.name,
          source: task.request.source
        })
      }

      const permissionRequest = await this.options?.resolvePermissionConfirmation?.({
        request: task.request,
        manifest: task.prepared.manifest,
        clientMetadata: task.clientMetadata
      })
      if (permissionRequest) {
        const response = await this.requestConfirmation(task, {
          ...permissionRequest,
          taskId: task.id,
          kind: 'permissions'
        })
        await this.options?.onPermissionConfirmed?.({
          request: {
            ...permissionRequest,
            taskId: task.id,
            kind: 'permissions'
          },
          response,
          manifest: task.prepared.manifest
        })
      }

      await this.options?.assertInstallAdmission?.({
        request: task.request,
        manifest: task.prepared.manifest,
        clientMetadata: task.clientMetadata
      })
      this.emitProgress(task, 'installing', { progress: 0 })

      const summary = await this.installer.finalizeInstall(prepared, {
        installOptions: this.buildInstallOptions(task)
      })
      task.prepared = undefined

      this.emitProgress(task, 'completed', { progress: 100 })

      task.resolve({
        status: 'success',
        manifest: summary.manifest,
        provider: summary.providerResult.provider,
        official: Boolean(task.officialActual)
      })

      const completionHandler = this.options?.onInstallCompleted
      if (completionHandler) {
        try {
          const effectiveOfficial = Boolean(task.officialActual)
          const effectiveProviderResult =
            Boolean(summary.providerResult.official) === effectiveOfficial
              ? summary.providerResult
              : { ...summary.providerResult, official: effectiveOfficial }
          await completionHandler({
            request: task.request,
            manifest: summary.manifest,
            providerResult: effectiveProviderResult
          })
        } catch (error) {
          pluginInstallQueueLog.warn('Failed to persist plugin install metadata', {
            meta: {
              taskId: task.id,
              source: task.request.source,
              pluginName: summary.manifest?.name
            },
            error
          })
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'INSTALL_FAILED'
      this.emitProgress(task, 'failed', { progress: 100, error: message })

      task.resolve({
        status: 'error',
        message
      })

      const prepared = task.prepared
      if (prepared) {
        await this.installer.discardPrepared(prepared).catch((cleanupError) => {
          pluginInstallQueueLog.warn('Failed to cleanup prepared plugin install after failure', {
            meta: {
              taskId: task.id,
              source: task.request.source,
              pluginName: prepared.manifest?.name
            },
            error: cleanupError
          })
        })
      }
    } finally {
      this.activeTask = null
      this.process()
    }
  }

  private buildInstallOptions(task: InstallTask): ResolverInstallOptions | undefined {
    const options: ResolverInstallOptions = {}
    let hasOptions = false

    if (this.shouldEnforceProdMode(task)) {
      options.enforceProdMode = true
      hasOptions = true
    }

    if (task.forceUpdate) {
      options.forceUpdate = true
      hasOptions = true
    }

    if (task.autoReEnable) {
      options.autoReEnable = true
      hasOptions = true
    }

    if (task.verifiedOfficial === true) {
      options.verifiedOfficial = true
      hasOptions = true
    }

    const providerResult = task.prepared?.providerResult
    if (providerResult?.provider === PluginProviderType.NPM) {
      options.enforceProdMode = true
      options.archiveFormat = 'tgz'
      options.stripRootDir = 'package'
      const npmTrustTier = readNpmTrustTier(providerResult.metadata)
      if (npmTrustTier === 'npm-community' && providerResult.metadata?.unstamped !== false) {
        options.allowUnstampedNpm = true
      }
      hasOptions = true
    } else if (isTpexPackagePath(providerResult?.filePath)) {
      options.archiveFormat = 'tpex'
      if (task.prepared?.artifactSha256) {
        options.expectedArtifactSha256 = task.prepared.artifactSha256
      }
      hasOptions = true
    }

    return hasOptions ? options : undefined
  }

  private shouldEnforceProdMode(_task: InstallTask): boolean {
    // All installed plugin packages (.tpex, .zip, GitHub, npm, registry) must strip dev.enable/source;
    // only local dev-plugin-installer installs retain dev mode.
    return true
  }

  private async requestConfirmation(
    task: InstallTask,
    request: PluginInstallConfirmRequest
  ): Promise<PluginInstallConfirmResponse> {
    if (!task.prepared) {
      throw new Error('Install task is not prepared')
    }

    this.emitProgress(task, 'awaiting-confirmation', { progress: 100 })

    const confirmationPromise = new Promise<PluginInstallConfirmResponse>((resolve, reject) => {
      this.confirmResolvers.set(task.id, {
        resolve: (response) => resolve(response),
        reject: async (reason) => {
          const prepared = task.prepared
          if (prepared) {
            await this.installer.discardPrepared(prepared).catch((cleanupError) => {
              pluginInstallQueueLog.warn(
                'Failed to cleanup prepared plugin install after rejection',
                {
                  meta: {
                    taskId: task.id,
                    source: task.request.source,
                    pluginName: prepared.manifest?.name
                  },
                  error: cleanupError
                }
              )
            })
            task.prepared = undefined
          }
          this.emitProgress(task, 'cancelled', { progress: 100, message: reason.message })
          reject(reason)
        }
      })
    })

    try {
      await this.transport.sendToWindow(this.targetWindowId, PluginEvents.install.confirm, request)
    } catch (error) {
      this.confirmResolvers.delete(task.id)
      throw error
    }

    return await confirmationPromise
  }

  private emitProgress(
    task: InstallTask,
    stage: PluginInstallProgressEvent['stage'],
    extra: Partial<PluginInstallProgressEvent> = {}
  ): void {
    const position =
      this.activeTask?.id === task.id ? 0 : this.queue.findIndex((item) => item.id === task.id) + 1
    const remaining = (this.activeTask ? 1 : 0) + this.queue.length
    const progress = typeof extra.progress === 'number' ? extra.progress : undefined

    if (stage === 'downloading' && typeof progress === 'number') {
      const rounded = Math.floor(progress)
      if (rounded === task.lastProgress) {
        return
      }
      task.lastProgress = rounded
    } else if (stage !== 'downloading') {
      task.lastProgress = -1
    }

    const payload: PluginInstallProgressEvent = {
      taskId: task.id,
      stage,
      progress,
      official: task.officialActual ?? task.officialHint,
      pluginId: extractClientString(task.clientMetadata, 'pluginId'),
      pluginName: extractClientString(task.clientMetadata, 'pluginName'),
      providerId: extractClientString(task.clientMetadata, 'providerId'),
      source: task.request.source,
      position,
      remaining,
      ...extra
    }

    void this.transport
      .sendToWindow(this.targetWindowId, PluginEvents.install.progress, payload)
      .catch((error) => {
        pluginInstallQueueLog.warn('Failed to emit plugin install progress event', {
          meta: {
            taskId: task.id,
            source: task.request.source,
            stage,
            targetWindowId: this.targetWindowId
          },
          error
        })
      })
  }
}
