import path from 'node:path'
import { app } from 'electron'
import fse from 'fs-extra'
import { PluginStatus, type IPluginDev, type IPluginFeature } from '@talex-touch/utils/plugin'
import type { PluginLogger } from '@talex-touch/utils/plugin/node'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import { getNetworkService } from '../../network'
import type { TouchPlugin } from '../plugin'
import type { PluginFeature } from '../plugin-feature'
import {
  bundlePluginPreludeFromContent,
  bundlePluginPreludeFromFile
} from '../runtime/plugin-prelude-compiler'
import {
  resolvePluginPrelude,
  type PluginPreludeManifestContract
} from '../runtime/plugin-prelude-resolver'

export type PluginRuntimeState = 'dormant' | 'warming' | 'running' | 'hibernated'

export const PLUGIN_IDLE_HIBERNATION_MS = 5 * 60 * 1000

export interface PluginEnableOptions {
  /**
   * When true, transitions the plugin to `PluginStatus.ENABLED` in `'dormant'` runtime state
   * without forking a utilityProcess (unless the manifest declares `activationEvents: ['onStartup']`).
   */
  lazy?: boolean
  /**
   * Previously persisted dynamic features hydrated while the plugin stays dormant at boot.
   */
  cachedDynamicFeatures?: readonly IPluginFeature[]
}

export interface TouchPluginLifecycleHooks {
  onRuntimeStateChanged?: (
    plugin: TouchPlugin,
    next: PluginRuntimeState,
    prev: PluginRuntimeState
  ) => void
  onDynamicFeaturesChanged?: (plugin: TouchPlugin, dynamicFeatures: IPluginFeature[]) => void
}

export interface PluginReadmeState {
  readme: string
  hasReadme: boolean
  readmeLoaded: boolean
}

export async function loadPluginReadmeFromDisk(
  pluginPath: string,
  state: PluginReadmeState
): Promise<string> {
  if (state.readmeLoaded) {
    return state.readme
  }
  const readmePath = path.resolve(pluginPath, 'README.md')
  try {
    const content = await fse.readFile(readmePath, 'utf-8')
    state.readme = content
    state.readmeLoaded = true
    state.hasReadme = content.trim().length > 0
    return content
  } catch {
    state.readme = ''
    state.readmeLoaded = true
    state.hasReadme = false
    return ''
  }
}

export function invalidatePluginReadmeState(
  pluginPath: string,
  state: PluginReadmeState,
  nextReadme?: string
): void {
  if (typeof nextReadme === 'string') {
    state.readme = nextReadme
    state.readmeLoaded = true
    state.hasReadme = nextReadme.trim().length > 0
    return
  }
  state.readme = ''
  state.readmeLoaded = false
  state.hasReadme = fse.existsSync(path.resolve(pluginPath, 'README.md'))
}

export async function loadPluginPreludeScript(params: {
  name: string
  pluginPath: string
  getTempPath: () => string
  dev: IPluginDev
  preludeContract: PluginPreludeManifestContract
  logger: PluginLogger
}): Promise<string> {
  const { name, pluginPath, getTempPath, dev, preludeContract, logger } = params
  const shouldBundlePrelude = !app.isPackaged && dev.enable
  if (app.isPackaged && dev.enable && dev.source && dev.address) {
    logger.warn('Ignoring dev.source in a packaged build; loading the bundled Prelude instead.', {
      meta: { address: dev.address }
    })
  }
  if (!app.isPackaged && dev.enable && dev.source && dev.address) {
    const remoteIndexUrl = new URL('index.js', dev.address).toString()
    logger.info(`[Dev] Fetching remote script from ${remoteIndexUrl}`)
    const response = await getNetworkService().request<string>({
      method: 'GET',
      url: remoteIndexUrl,
      timeoutMs: 5000,
      responseType: 'text',
      retryPolicy: { maxRetries: 0 },
      cooldownPolicy: {
        key: `plugin-dev-prelude:${name}:${remoteIndexUrl}`,
        failureThreshold: 1,
        cooldownMs: 3000,
        autoResetOnSuccess: true
      }
    })
    if (!shouldBundlePrelude) return response.data
    const bundledContent = await bundlePluginPreludeFromContent(
      name,
      pluginPath,
      getTempPath(),
      response.data,
      logger
    )
    return bundledContent ?? response.data
  }

  const resolvedPrelude = resolvePluginPrelude(pluginPath, preludeContract)
  if (resolvedPrelude.kind === 'empty') {
    logger.info(`Plugin '${name}' declares no Prelude; using an empty lifecycle.`)
    return resolvedPrelude.scriptContent
  }
  const featureIndex = resolvedPrelude.filePath!

  if (shouldBundlePrelude) {
    const bundledContent = await bundlePluginPreludeFromFile(
      name,
      pluginPath,
      getTempPath(),
      featureIndex,
      logger
    )
    if (bundledContent) return bundledContent
  }
  return resolvedPrelude.scriptContent
}

export interface PluginRuntimeLifecycleHost {
  readonly plugin: TouchPlugin
  readonly name: string
  readonly dev: { enable?: boolean } | undefined
  readonly status: PluginStatus
  setStatus: (status: PluginStatus) => void
  readonly hasLifecycle: () => boolean
  readonly clearLifecycle: () => void
  readonly getFeatures: () => PluginFeature[]
  readonly setFeatures: (features: PluginFeature[]) => void
  readonly addFeature: (feature: IPluginFeature) => boolean
  readonly hasStartupActivation: () => boolean
  readonly getOpenWindowCount: () => number
  readonly getActiveControllerCount: () => number
  readonly getRuntimeStats: () => { startedAt: number; lastActiveAt: number }
  readonly setStartedAt: (ts: number) => void
  readonly setLastActiveAt: (ts: number) => void
  readonly getActivationIdentity: () => PluginActivationIdentity
  readonly revokeActivationAuthority: (activation: PluginActivationIdentity) => void
  readonly stopRuntimeActivation: (activation: PluginActivationIdentity) => Promise<void>
  readonly closeRetainedActivationResources: () => Promise<boolean>
  readonly releaseCachedViews?: () => void
  readonly abortFeatureControllers: () => void
  readonly activateIsolatedRuntime: (options: { expectLoadingStatus: boolean }) => Promise<boolean>
  readonly logInfo: (message: string) => void
}

export class PluginRuntimeLifecycleController {
  private _runtimeState: PluginRuntimeState = 'dormant'
  private _warmingPromise: Promise<boolean> | null = null
  private _manifestFeatureIds: Set<string> | null = null
  private _cachedDynamicFeatureIds: Set<string> = new Set()
  private _lifecycleHooks: TouchPluginLifecycleHooks = {}

  constructor(private readonly host: PluginRuntimeLifecycleHost) {}

  get runtimeState(): PluginRuntimeState {
    return this._runtimeState
  }

  setRuntimeState(next: PluginRuntimeState): void {
    const prev = this._runtimeState
    if (prev === next) return
    this._runtimeState = next
    try {
      this._lifecycleHooks.onRuntimeStateChanged?.(this.host.plugin, next, prev)
    } catch {
      // Lifecycle observers must not block state transitions
    }
  }

  setLifecycleHooks(hooks: TouchPluginLifecycleHooks): void {
    this._lifecycleHooks = { ...this._lifecycleHooks, ...hooks }
  }

  snapshotManifestFeatureBaseline(): void {
    if (this._manifestFeatureIds === null) {
      this._manifestFeatureIds = new Set(this.host.getFeatures().map((feature) => feature.id))
    }
  }

  getDynamicFeaturesSnapshot(): IPluginFeature[] {
    if (this._manifestFeatureIds === null) {
      return []
    }
    return this.host
      .getFeatures()
      .filter((feature) => !this._manifestFeatureIds!.has(feature.id))
      .map((feature) =>
        typeof feature.toJSONObject === 'function'
          ? (feature.toJSONObject() as IPluginFeature)
          : ({ ...feature } as IPluginFeature)
      )
  }

  hydrateCachedDynamicFeatures(cachedFeatures: readonly IPluginFeature[]): void {
    this.snapshotManifestFeatureBaseline()
    for (const rawFeature of cachedFeatures) {
      if (!rawFeature || typeof rawFeature.id !== 'string' || !rawFeature.id) continue
      if (this._manifestFeatureIds?.has(rawFeature.id)) continue
      if (this.host.addFeature(rawFeature)) {
        this._cachedDynamicFeatureIds.add(rawFeature.id)
      }
    }
  }

  removeCachedDynamicFeatures(): PluginFeature[] {
    if (this._cachedDynamicFeatureIds.size === 0) return []
    const removed: PluginFeature[] = []
    const remaining = this.host.getFeatures().filter((feature) => {
      if (this._cachedDynamicFeatureIds.has(feature.id)) {
        removed.push(feature)
        return false
      }
      return true
    })
    this.host.setFeatures(remaining)
    return removed
  }

  clearCachedDynamicFeatureIds(): void {
    this._cachedDynamicFeatureIds.clear()
  }

  deleteCachedDynamicFeatureId(featureId: string): void {
    this._cachedDynamicFeatureIds.delete(featureId)
  }

  notifyDynamicFeaturesIfChanged(): void {
    if (this._runtimeState !== 'running' || this._manifestFeatureIds === null) {
      return
    }
    try {
      this._lifecycleHooks.onDynamicFeaturesChanged?.(
        this.host.plugin,
        this.getDynamicFeaturesSnapshot()
      )
    } catch {
      // Dynamic feature cache updates are best-effort
    }
  }

  async ensureRuntimeActive(): Promise<boolean> {
    if (this._runtimeState === 'running' && this.host.hasLifecycle()) {
      this.host.setLastActiveAt(Date.now())
      return true
    }
    if (this._warmingPromise) {
      return this._warmingPromise
    }
    // Preserve unit-test plugins that inject a stub pluginLifecycle directly without going through enable().
    if (this.host.hasLifecycle()) {
      this.host.setLastActiveAt(Date.now())
      return true
    }
    if (this.host.status !== PluginStatus.ENABLED && this.host.status !== PluginStatus.ACTIVE) {
      return false
    }

    this.setRuntimeState('warming')
    const warming = this.host
      .activateIsolatedRuntime({ expectLoadingStatus: false })
      .finally(() => {
        if (this._warmingPromise === warming) {
          this._warmingPromise = null
        }
      })
    this._warmingPromise = warming
    return warming
  }

  canHibernate(
    now = Date.now(),
    idleThresholdMs = PLUGIN_IDLE_HIBERNATION_MS,
    isCurrentlyActiveSurface = false
  ): boolean {
    if (this._runtimeState !== 'running') return false
    if (this.host.status !== PluginStatus.ENABLED && this.host.status !== PluginStatus.ACTIVE)
      return false
    if (this.host.hasStartupActivation()) return false
    if (this.host.dev?.enable) return false
    if (isCurrentlyActiveSurface) return false
    if (this.host.getOpenWindowCount() > 0) return false
    if (this.host.getActiveControllerCount() > 0) return false
    const stats = this.host.getRuntimeStats()
    const lastActive = stats.lastActiveAt || stats.startedAt
    return lastActive > 0 && now - lastActive >= idleThresholdMs
  }

  async hibernate(): Promise<boolean> {
    if (this._runtimeState !== 'running') {
      return false
    }
    if (this.host.status !== PluginStatus.ENABLED && this.host.status !== PluginStatus.ACTIVE) {
      return false
    }

    const activation = this.host.getActivationIdentity()
    // Preserve current live dynamic features so CoreBox continues indexing them while hibernated,
    // and mark them as cached so the next wake replaces them cleanly without duplicate-id collisions.
    const liveDynamicFeatures = this.getDynamicFeaturesSnapshot()
    if (liveDynamicFeatures.length > 0) {
      for (const feature of liveDynamicFeatures) {
        this._cachedDynamicFeatureIds.add(feature.id)
      }
      this.notifyDynamicFeaturesIfChanged()
    }

    this.host.clearLifecycle()
    this.host.abortFeatureControllers()
    if (activation.key) {
      this.host.revokeActivationAuthority(activation)
      try {
        await this.host.stopRuntimeActivation(activation)
      } catch {
        // Best-effort teardown during idle hibernation; resources are still released below.
      }
    }
    await this.host.closeRetainedActivationResources()
    this.host.releaseCachedViews?.()
    this.host.setStartedAt(0)
    this.setRuntimeState('hibernated')
    if (this.host.status === PluginStatus.ACTIVE) {
      this.host.setStatus(PluginStatus.ENABLED)
    }
    this.host.logInfo('[Lifecycle] hibernated after idle timeout')
    return true
  }
}
