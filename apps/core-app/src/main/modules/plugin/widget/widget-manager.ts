import type { IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import type {
  WidgetPrecompiledManifestEntry,
  WidgetPrecompiledMeta,
  WidgetFailurePayload,
  WidgetRegistrationPayload,
  WidgetRuntime,
  WidgetRuntimeStage
} from '@talex-touch/utils/plugin/widget'
import type { FSWatcher } from 'chokidar'
import type { WidgetCompilationContext } from './widget-processor'
import {
  WIDGET_RUNTIME_COMPILE_ENV,
  makeWidgetId,
  resolveWidgetRuntime,
  resolveWidgetRuntimeStage
} from '@talex-touch/utils/plugin/widget'
import { normalizePermissionId } from '@talex-touch/utils/permission'
import { getBooleanEnv } from '@talex-touch/utils/env'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import crypto from 'node:crypto'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import chokidar from 'chokidar'
import { app } from 'electron'
import fse from 'fs-extra'
import { getRegisteredMainRuntime } from '../../../core/runtime-accessor'
import { getCoreBoxWindow } from '../../box-tool/core-box/window'
import { getPermissionModule } from '../../permission'
import {
  IN_PROCESS_WIDGET_PERMISSION_ID,
  type TrustedWidgetProvenance
} from '../../../../shared/privileged-plugins'
import { compileWidgetSource } from './widget-compiler'
import { pushWidgetFeatureIssue } from './widget-issue'
import {
  pluginWidgetLoader,
  resolveWidgetFilePath,
  resolveWidgetRuntimeFromFeature
} from './widget-loader'
import { classifyWidgetCompileError, resolveWidgetCompileCauseCode } from './widget-transform'

type WidgetEvent = 'register' | 'update'

const WIDGET_FAILURE_CACHE_TTL_MS = 30_000

type WidgetCompiledMeta = {
  hash: string
  styles: string
  runtime?: WidgetRuntime
  runtimeStage?: WidgetRuntimeStage
  dependencies?: string[]
  filePath?: string
  compiledAt?: number
  sourceMtimeMs?: number
}

type WidgetSourceHint = {
  widgetId: string
  filePath?: string
  hash?: string
}

type WidgetCompiledCache = {
  code: string
  styles: string
  runtime?: WidgetRuntime
  runtimeStage?: WidgetRuntimeStage
  dependencies: string[]
  filePath: string
  hash: string
}

type WidgetPrecompiledCache = WidgetCompiledCache & {
  sourcePath?: string
}

type WidgetPrecompiledLoadFailure = {
  code: string
  message: string
  fromManifestEntry: boolean
  runtime?: WidgetRuntime
  runtimeStage?: WidgetRuntimeStage
  filePath?: string | null
  hash?: string
  cause?: string
}

type WidgetCompileFailureCache = {
  expiresAt: number
  payload: WidgetFailurePayload
}

function resolveFeatureWidgetRuntime(feature: IPluginFeature): WidgetRuntime {
  return resolveWidgetRuntimeFromFeature(feature)
}

function resolveWidgetCompiledOutputPath(plugin: ITouchPlugin, widgetId: string): string | null {
  const pluginWithTemp = plugin as { getTempPath?: () => string }
  const getTempPath = pluginWithTemp.getTempPath
  if (typeof getTempPath !== 'function') return null
  let tempPath = ''
  try {
    tempPath = getTempPath.call(plugin)
  } catch {
    return null
  }
  if (!tempPath) return null
  const safeId = widgetId.replace(/[^a-zA-Z0-9._-]/g, '_')
  return path.join(tempPath, 'widgets', `${safeId}.cjs`)
}

function resolveWidgetCompiledMetaPath(plugin: ITouchPlugin, widgetId: string): string | null {
  const outputPath = resolveWidgetCompiledOutputPath(plugin, widgetId)
  if (!outputPath) return null
  const base = path.basename(outputPath, '.cjs')
  return path.join(path.dirname(outputPath), `${base}.meta.json`)
}

function resolvePackagedWidgetPackagePath(
  plugin: ITouchPlugin,
  packagedPath: string
): string | null {
  const normalized = packagedPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized) return null

  const candidate = path.resolve(plugin.pluginPath, normalized)
  const relative = path.relative(plugin.pluginPath, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null
  }
  return candidate
}

function isRuntimeCompileExplicitlyEnabled(): boolean {
  return getBooleanEnv(WIDGET_RUNTIME_COMPILE_ENV)
}

function canRuntimeCompileWidget(plugin: ITouchPlugin): boolean {
  // Packaged builds must only load precompiled widget artifacts; never allow runtime compilation.
  if (app?.isPackaged) {
    return false
  }
  // dev.enable is the local development marker, regardless of whether widget
  // source comes from disk or a dev server.
  return Boolean(plugin.dev?.enable) || isRuntimeCompileExplicitlyEnabled()
}

function findPrecompiledWidgetEntry(
  plugin: ITouchPlugin,
  feature: IPluginFeature,
  widgetId: string
): WidgetPrecompiledManifestEntry | null {
  const entries = plugin.build?.widgets
  if (!Array.isArray(entries)) return null
  return (
    entries.find((entry) => entry.featureId === feature.id || entry.widgetId === widgetId) ?? null
  )
}

function findPrecompiledMetaMismatch(
  entry: WidgetPrecompiledManifestEntry,
  meta: WidgetPrecompiledMeta | null
): string | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'meta'

  const expectedFields = [
    'featureId',
    'widgetId',
    'sourcePath',
    'compiledPath',
    'hash',
    'runtime',
    'runtimeStage'
  ] as const

  for (const field of expectedFields) {
    const expected = entry[field]
    const actual = meta[field]
    if (expected !== undefined && actual === undefined) {
      return field
    }
    if (expected !== undefined && actual !== expected) {
      return field
    }
  }

  return null
}

async function loadPrecompiledWidget(
  plugin: ITouchPlugin,
  feature: IPluginFeature,
  widgetId: string
): Promise<{
  cache: WidgetPrecompiledCache | null
  failure?: WidgetPrecompiledLoadFailure
}> {
  const featureRuntime = resolveFeatureWidgetRuntime(feature)
  const entry = findPrecompiledWidgetEntry(plugin, feature, widgetId)
  if (!entry) {
    return {
      cache: null,
      failure: {
        code: 'WIDGET_PRECOMPILED_MISSING',
        message: `Precompiled widget is missing for feature "${feature.id}". Rebuild the plugin with the latest tuff builder.`,
        fromManifestEntry: false,
        runtime: featureRuntime,
        runtimeStage: resolveWidgetRuntimeStage(featureRuntime)
      }
    }
  }
  const entryRuntime = resolveWidgetRuntime(entry.runtime ?? featureRuntime)
  const entryRuntimeStage = entry.runtimeStage ?? resolveWidgetRuntimeStage(entryRuntime)

  const compiledPath = resolvePackagedWidgetPackagePath(plugin, entry.compiledPath)
  if (!compiledPath) {
    return {
      cache: null,
      failure: {
        code: 'WIDGET_PRECOMPILED_MISSING',
        message: `Precompiled widget path is invalid or outside plugin package: ${entry.compiledPath}`,
        fromManifestEntry: true,
        runtime: entryRuntime,
        runtimeStage: entryRuntimeStage,
        filePath: entry.compiledPath,
        hash: entry.hash
      }
    }
  }

  if (!(await fse.pathExists(compiledPath))) {
    return {
      cache: null,
      failure: {
        code: 'WIDGET_PRECOMPILED_MISSING',
        message: `Precompiled widget output does not exist: ${entry.compiledPath}`,
        fromManifestEntry: true,
        runtime: entryRuntime,
        runtimeStage: entryRuntimeStage,
        filePath: compiledPath,
        hash: entry.hash
      }
    }
  }

  const sourcePath = resolveWidgetFilePath(plugin.pluginPath, feature.interaction?.path ?? '')
  if (sourcePath && (await fse.pathExists(sourcePath))) {
    try {
      const source = await fse.readFile(sourcePath, 'utf-8')
      const sourceHash = crypto.createHash('sha256').update(source).digest('hex')
      if (sourceHash !== entry.hash) {
        return {
          cache: null,
          failure: {
            code: 'WIDGET_PRECOMPILED_STALE',
            message: `Precompiled widget is stale for feature "${feature.id}". Rebuild the plugin package.`,
            fromManifestEntry: true,
            runtime: entryRuntime,
            runtimeStage: entryRuntimeStage,
            filePath: compiledPath,
            hash: entry.hash,
            cause: sourceHash
          }
        }
      }
    } catch (error) {
      plugin.logger.warn(
        `[WidgetManager] Failed to verify widget source hash: ${sourcePath}`,
        error as Error
      )
    }
  } else {
    pushWidgetFeatureIssue(plugin, feature, {
      code: 'WIDGET_SOURCE_MISSING',
      message: `Widget source is missing for feature "${feature.id}", using bundled precompiled output.`,
      meta: { widgetId, filePath: sourcePath, compiledPath }
    })
  }

  let meta: WidgetPrecompiledMeta | null = null
  if (entry.metaPath) {
    const metaPath = resolvePackagedWidgetPackagePath(plugin, entry.metaPath)
    if (!metaPath) {
      return {
        cache: null,
        failure: {
          code: 'WIDGET_PRECOMPILED_MISSING',
          message: `Precompiled widget meta path is invalid or outside plugin package: ${entry.metaPath}`,
          fromManifestEntry: true,
          runtime: entryRuntime,
          runtimeStage: entryRuntimeStage,
          filePath: entry.metaPath,
          hash: entry.hash
        }
      }
    }
    if (await fse.pathExists(metaPath)) {
      try {
        meta = await fse.readJson(metaPath)
        const mismatchedField = findPrecompiledMetaMismatch(entry, meta)
        if (mismatchedField) {
          return {
            cache: null,
            failure: {
              code: 'WIDGET_PRECOMPILED_INTEGRITY_MISMATCH',
              message: `Precompiled widget meta does not match manifest entry for feature "${feature.id}". Rebuild the plugin package.`,
              fromManifestEntry: true,
              runtime: entryRuntime,
              runtimeStage: entryRuntimeStage,
              filePath: metaPath,
              hash: entry.hash,
              cause: mismatchedField
            }
          }
        }
      } catch (error) {
        plugin.logger.warn(
          `[WidgetManager] Failed to read precompiled widget meta: ${metaPath}`,
          error as Error
        )
      }
    }
  }

  const code = await fse.readFile(compiledPath, 'utf-8')
  const runtime = resolveWidgetRuntime(meta?.runtime ?? entry.runtime ?? featureRuntime)
  return {
    cache: {
      code,
      styles: typeof meta?.styles === 'string' ? meta.styles : entry.styles,
      runtime,
      runtimeStage: meta?.runtimeStage ?? entry.runtimeStage ?? resolveWidgetRuntimeStage(runtime),
      dependencies: Array.isArray(meta?.dependencies)
        ? meta.dependencies
        : Array.isArray(entry.dependencies)
          ? entry.dependencies
          : [],
      filePath: compiledPath,
      hash: entry.hash,
      sourcePath: sourcePath ?? undefined
    }
  }
}

function isRemotePath(filePath?: string): boolean {
  return /^https?:\/\//i.test(filePath ?? '')
}

async function resolveSourceMtimeMs(filePath: string): Promise<number | undefined> {
  if (!filePath || isRemotePath(filePath)) return undefined
  try {
    const stat = await fse.stat(filePath)
    return stat.mtimeMs
  } catch {
    return undefined
  }
}

async function loadCompiledWidgetCache(
  plugin: ITouchPlugin,
  sourceHint: WidgetSourceHint,
  isDev: boolean
): Promise<WidgetCompiledCache | null> {
  const compiledOutputPath = resolveWidgetCompiledOutputPath(plugin, sourceHint.widgetId)
  const compiledMetaPath = resolveWidgetCompiledMetaPath(plugin, sourceHint.widgetId)
  if (!compiledOutputPath || !compiledMetaPath) return null

  const outputExists = await fse.pathExists(compiledOutputPath)
  const metaExists = await fse.pathExists(compiledMetaPath)
  if (!outputExists || !metaExists) return null

  let meta: WidgetCompiledMeta | null = null
  try {
    meta = await fse.readJson(compiledMetaPath)
  } catch (error) {
    if (isDev) {
      plugin.logger.warn(
        `[WidgetManager] Failed to read compiled widget meta: ${compiledMetaPath}`,
        error as Error
      )
    }
    return null
  }

  if (!meta || typeof meta.hash !== 'string') {
    return null
  }

  if (!meta.filePath || typeof meta.filePath !== 'string') {
    return null
  }

  if (sourceHint.hash && meta.hash !== sourceHint.hash) {
    return null
  }

  if (sourceHint.filePath && meta.filePath !== sourceHint.filePath) {
    return null
  }

  if (meta.sourceMtimeMs && !isRemotePath(meta.filePath)) {
    try {
      const stat = await fse.stat(meta.filePath)
      if (stat.mtimeMs > meta.sourceMtimeMs + 1) {
        return null
      }
    } catch (error) {
      if (isDev) {
        plugin.logger.warn(
          `[WidgetManager] Failed to stat widget source: ${meta.filePath}`,
          error as Error
        )
      }
      return null
    }
  }

  try {
    const code = await fse.readFile(compiledOutputPath, 'utf-8')
    const dependencies = Array.isArray(meta.dependencies) ? meta.dependencies : []
    const styles = typeof meta.styles === 'string' ? meta.styles : ''
    return {
      code,
      styles,
      runtime: resolveWidgetRuntime(meta.runtime),
      runtimeStage:
        meta.runtimeStage ?? resolveWidgetRuntimeStage(resolveWidgetRuntime(meta.runtime)),
      dependencies,
      filePath: meta.filePath,
      hash: meta.hash
    }
  } catch (error) {
    if (isDev) {
      plugin.logger.warn(
        `[WidgetManager] Failed to read compiled widget output: ${compiledOutputPath}`,
        error as Error
      )
    }
    return null
  }
}
const pluginWidgetRegisterEvent = PluginEvents.widget.register
const pluginWidgetUpdateEvent = PluginEvents.widget.update
const pluginWidgetUnregisterEvent = PluginEvents.widget.unregister
const pluginWidgetFailedEvent = PluginEvents.widget.failed

const resolveKeyManager = (channel: { keyManager?: unknown }): unknown =>
  channel.keyManager ?? channel

type WidgetRegistrationPayloadWithProvenance = WidgetRegistrationPayload & {
  provenance?: TrustedWidgetProvenance
}

export interface WidgetPermissionVerdict {
  allowed: boolean
  reason?: string
  unavailable?: boolean
}

export interface WidgetManagerOptions {
  checkWidgetPermission?: (plugin: ITouchPlugin) => WidgetPermissionVerdict
}

function isPluginWidgetPermissionDeclared(plugin: ITouchPlugin): boolean {
  const declared = [
    ...(plugin.declaredPermissions?.required ?? []),
    ...(plugin.declaredPermissions?.optional ?? [])
  ]
  return declared.some((id) => normalizePermissionId(id) === IN_PROCESS_WIDGET_PERMISSION_ID)
}

export class WidgetManager {
  private readonly cache = new Map<string, WidgetRegistrationPayloadWithProvenance>()
  private readonly watchers = new Map<string, FSWatcher>()
  private readonly compileFailures = new Map<string, WidgetCompileFailureCache>()
  private readonly pluginReleaseGenerations = new Map<string, number>()
  private readonly options: WidgetManagerOptions

  constructor(options: WidgetManagerOptions = {}) {
    this.options = options
  }

  private getPluginReleaseGeneration(pluginName: string): number {
    return this.pluginReleaseGenerations.get(pluginName) ?? 0
  }

  private isWidgetRegistrationStillValid(
    plugin: ITouchPlugin,
    expectedGeneration: number
  ): boolean {
    if (this.getPluginReleaseGeneration(plugin.name) !== expectedGeneration) {
      return false
    }
    return this.resolveInProcessWidgetAuthorization(plugin).allowed
  }

  private resolveInProcessWidgetAuthorization(plugin: ITouchPlugin): {
    allowed: boolean
    code?: 'WIDGET_PERMISSION_DENIED' | 'WIDGET_PERMISSION_UNAVAILABLE'
    reason?: string
    provenance: TrustedWidgetProvenance
  } {
    if (this.options.checkWidgetPermission) {
      const verdict = this.options.checkWidgetPermission(plugin)
      if (!verdict.allowed) {
        return {
          allowed: false,
          code: verdict.unavailable ? 'WIDGET_PERMISSION_UNAVAILABLE' : 'WIDGET_PERMISSION_DENIED',
          reason:
            verdict.reason ||
            `Blocked in-process widget registration for "${plugin.name}": high-risk permission "${IN_PROCESS_WIDGET_PERMISSION_ID}" is not granted.`,
          provenance: { verified: false, pluginName: plugin.name }
        }
      }
      return {
        allowed: true,
        provenance: {
          verified: true,
          source: 'permission-granted',
          pluginName: plugin.name
        }
      }
    }

    if (!isPluginWidgetPermissionDeclared(plugin)) {
      return {
        allowed: false,
        code: 'WIDGET_PERMISSION_DENIED',
        reason: `Blocked in-process widget registration for "${plugin.name}": manifest must declare high-risk permission "${IN_PROCESS_WIDGET_PERMISSION_ID}".`,
        provenance: { verified: false, pluginName: plugin.name }
      }
    }

    const permissionModule = getPermissionModule()
    if (!permissionModule) {
      return {
        allowed: false,
        code: 'WIDGET_PERMISSION_UNAVAILABLE',
        reason: `Blocked in-process widget registration for "${plugin.name}": permission runtime is unavailable.`,
        provenance: { verified: false, pluginName: plugin.name }
      }
    }

    const checkResult = permissionModule
      .getGuard()
      .check(plugin.name, IN_PROCESS_WIDGET_PERMISSION_ID, plugin.sdkapi)
    if (!checkResult.allowed) {
      return {
        allowed: false,
        code: 'WIDGET_PERMISSION_DENIED',
        reason:
          checkResult.reason ||
          `Blocked in-process widget registration for "${plugin.name}": high-risk permission "${IN_PROCESS_WIDGET_PERMISSION_ID}" is not granted.`,
        provenance: { verified: false, pluginName: plugin.name }
      }
    }

    return {
      allowed: true,
      provenance: {
        verified: true,
        source: 'permission-granted',
        pluginName: plugin.name
      }
    }
  }

  private get transport() {
    const channel = getRegisteredMainRuntime('plugin-module').channel
    const keyManager = resolveKeyManager(channel as { keyManager?: unknown })
    return getTuffTransportMain(channel, keyManager)
  }

  private getWidgetWindowIds(): number[] {
    const ids = new Set<number>()
    const mainWindow = getRegisteredMainRuntime('plugin-module').app.window.window
    if (mainWindow && !mainWindow.isDestroyed()) {
      ids.add(mainWindow.id)
    }
    const coreBoxWindow = getCoreBoxWindow()?.window
    if (coreBoxWindow && !coreBoxWindow.isDestroyed()) {
      ids.add(coreBoxWindow.id)
    }
    return Array.from(ids)
  }

  private async emitCompiledCache(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    widgetId: string,
    compiledCache: WidgetCompiledCache | WidgetPrecompiledCache,
    options?: {
      emitAsUpdate?: boolean
      provenance?: TrustedWidgetProvenance
      expectedGeneration?: number
    }
  ): Promise<WidgetRegistrationPayload | null> {
    if (
      options?.expectedGeneration !== undefined &&
      !this.isWidgetRegistrationStillValid(plugin, options.expectedGeneration)
    ) {
      return null
    }

    const payload: WidgetRegistrationPayloadWithProvenance = {
      widgetId,
      pluginName: plugin.name,
      featureId: feature.id,
      filePath: compiledCache.filePath,
      runtime: compiledCache.runtime ?? resolveFeatureWidgetRuntime(feature),
      runtimeStage:
        compiledCache.runtimeStage ??
        resolveWidgetRuntimeStage(compiledCache.runtime ?? resolveFeatureWidgetRuntime(feature)),
      hash: compiledCache.hash,
      code: compiledCache.code,
      styles: compiledCache.styles,
      dependencies: compiledCache.dependencies,
      ...(options?.provenance?.verified ? { provenance: options.provenance } : {})
    }

    try {
      await this.emitPayload(options?.emitAsUpdate ? 'update' : 'register', payload)
    } catch (error) {
      plugin.logger.error(
        '[WidgetManager] Failed to send widget registration event',
        error as Error
      )
      const failure = this.buildFailurePayload(plugin, feature, {
        widgetId,
        code: 'WIDGET_REGISTER_FAILED',
        message: `${(error as Error).message ?? 'send failed'}`,
        filePath: compiledCache.filePath,
        hash: compiledCache.hash
      })
      this.pushFailureIssue(plugin, feature, failure)
      await this.clearCachedWidgetRuntime(widgetId)
      await this.emitFailure(failure)
      return null
    }

    if (
      options?.expectedGeneration !== undefined &&
      !this.isWidgetRegistrationStillValid(plugin, options.expectedGeneration)
    ) {
      await this.unregisterWidget(widgetId)
      return null
    }

    this.cache.set(widgetId, payload)
    const sourcePath =
      'sourcePath' in compiledCache && compiledCache.sourcePath
        ? compiledCache.sourcePath
        : compiledCache.filePath
    this.watchWidgetFile(plugin, feature, sourcePath)
    return payload
  }

  async registerWidget(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    options?: { emitAsUpdate?: boolean }
  ): Promise<WidgetRegistrationPayload | null> {
    const isDev = plugin.dev?.enable && plugin.dev?.source
    const interactionPath = feature.interaction?.path
    const widgetId = makeWidgetId(plugin.name, feature.id)
    const releaseGeneration = this.getPluginReleaseGeneration(plugin.name)
    const auth = this.resolveInProcessWidgetAuthorization(plugin)
    if (!auth.allowed) {
      const failure = this.buildAndPushFailure(plugin, feature, {
        widgetId,
        code: auth.code ?? 'WIDGET_PERMISSION_DENIED',
        message:
          auth.reason ??
          `Blocked in-process widget registration for "${plugin.name}": high-risk permission "${IN_PROCESS_WIDGET_PERMISSION_ID}" is not granted.`
      })
      await this.clearCachedWidgetRuntime(widgetId)
      await this.emitFailure(failure)
      return null
    }
    const provenance = auth.provenance
    const cachedRegistration = this.cache.get(widgetId)
    if (cachedRegistration && !options?.emitAsUpdate && !canRuntimeCompileWidget(plugin)) {
      if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
        return null
      }
      const payloadToEmit: WidgetRegistrationPayloadWithProvenance = provenance.verified
        ? { ...cachedRegistration, provenance }
        : cachedRegistration
      await this.emitPayload('register', payloadToEmit)
      if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
        await this.unregisterWidget(widgetId)
        return null
      }
      if (isDev) {
        plugin.logger.debug(`[WidgetManager] Widget cache hit for "${widgetId}"`)
      }
      return payloadToEmit
    }
    if (isDev) {
      plugin.logger.info(
        `[WidgetManager] Try load widget for feature \"${feature.id}\" (${interactionPath || 'unknown'})`
      )
    }

    let preloadedSource: Awaited<ReturnType<typeof pluginWidgetLoader.loadWidget>> | undefined
    let precompiledFailure: WidgetPrecompiledLoadFailure | undefined

    if (interactionPath) {
      const sourceHint: WidgetSourceHint = { widgetId }
      if (!isDev) {
        const precompiled = await loadPrecompiledWidget(plugin, feature, widgetId)
        if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
          return null
        }
        if (precompiled.cache) {
          const payload = await this.emitCompiledCache(
            plugin,
            feature,
            widgetId,
            precompiled.cache,
            { ...options, provenance, expectedGeneration: releaseGeneration }
          )
          if (payload) {
            plugin.logger.info(
              `[WidgetManager] Widget ${options?.emitAsUpdate ? 'update' : 'register'} sent from precompiled package: ${widgetId}`
            )
          }
          return payload
        }
        precompiledFailure = precompiled.failure

        if (canRuntimeCompileWidget(plugin)) {
          preloadedSource = await pluginWidgetLoader.loadWidget(plugin, feature)
          if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
            return null
          }
          if (preloadedSource) {
            sourceHint.filePath = preloadedSource.filePath
            sourceHint.hash = preloadedSource.hash
          }
        }
      }

      const canUseTempCompiledCache = !precompiledFailure?.fromManifestEntry
      const compiledCache = canUseTempCompiledCache
        ? await loadCompiledWidgetCache(plugin, sourceHint, Boolean(isDev))
        : null
      if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
        return null
      }
      if (compiledCache) {
        const payload = await this.emitCompiledCache(plugin, feature, widgetId, compiledCache, {
          ...options,
          provenance,
          expectedGeneration: releaseGeneration
        })
        if (payload && isDev) {
          plugin.logger.info(
            `[WidgetManager] Widget ${options?.emitAsUpdate ? 'update' : 'register'} sent from compiled cache: ${widgetId}`
          )
        }
        return payload
      } else if (precompiledFailure && !canRuntimeCompileWidget(plugin)) {
        const failure = this.buildAndPushFailure(plugin, feature, {
          widgetId,
          code: precompiledFailure.code,
          message: precompiledFailure.message,
          filePath: precompiledFailure.filePath,
          hash: precompiledFailure.hash,
          cause: precompiledFailure.cause
        })
        await this.clearCachedWidgetRuntime(widgetId)
        await this.emitFailure(failure)
        return null
      }
    }

    const source =
      preloadedSource !== undefined
        ? preloadedSource
        : await pluginWidgetLoader.loadWidget(plugin, feature)
    if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
      return null
    }
    if (!source) {
      if (isDev) {
        plugin.logger.warn(`[WidgetManager] Widget source missing for feature \"${feature.id}\"`)
      }
      const failure = this.buildAndPushFailure(plugin, feature, {
        widgetId,
        code: 'WIDGET_SOURCE_MISSING',
        message: `Widget source missing for feature "${feature.id}".`,
        filePath: interactionPath
          ? resolveWidgetFilePath(plugin.pluginPath, interactionPath)
          : undefined
      })
      await this.clearCachedWidgetRuntime(widgetId)
      await this.emitFailure(failure)
      return null
    }

    const cached = this.cache.get(source.widgetId)
    if (cached && cached.hash === source.hash) {
      if (options?.emitAsUpdate) {
        if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
          return null
        }
        await this.emitPayload('update', cached)
        if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
          await this.unregisterWidget(source.widgetId)
          return null
        }
      }
      if (isDev) {
        plugin.logger.debug(
          `[WidgetManager] Widget cache hit for \"${source.widgetId}\" (emitUpdate=${Boolean(
            options?.emitAsUpdate
          )})`
        )
      }
      return cached
    }

    const compiledCache = await loadCompiledWidgetCache(plugin, source, Boolean(isDev))
    if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
      return null
    }
    if (compiledCache) {
      const payload = await this.emitCompiledCache(
        plugin,
        feature,
        source.widgetId,
        {
          ...compiledCache,
          runtime: compiledCache.runtime ?? source.runtime,
          runtimeStage:
            compiledCache.runtimeStage ??
            resolveWidgetRuntimeStage(compiledCache.runtime ?? source.runtime)
        },
        {
          ...options,
          provenance,
          expectedGeneration: releaseGeneration
        }
      )
      if (payload && isDev) {
        plugin.logger.info(
          `[WidgetManager] Widget ${options?.emitAsUpdate ? 'update' : 'register'} sent from compiled cache: ${source.widgetId}`
        )
      }
      return payload
    }

    const failureCacheKey = this.getFailureCacheKey(source.widgetId, source.hash)
    const cachedFailure = this.getCachedFailure(failureCacheKey)
    if (cachedFailure) {
      await this.clearCachedWidgetRuntime(source.widgetId)
      await this.emitFailure(cachedFailure)
      if (isDev) {
        plugin.logger.debug(
          `[WidgetManager] Widget compile failure cache hit for "${source.widgetId}" (${cachedFailure.code})`
        )
      }
      return null
    }

    if (!canRuntimeCompileWidget(plugin)) {
      const failure = this.buildAndPushFailure(plugin, feature, {
        widgetId: source.widgetId,
        code: 'WIDGET_RUNTIME_COMPILE_DISABLED',
        message: `Runtime widget compilation is disabled for feature "${feature.id}". Rebuild the plugin with precompiled widgets.`,
        filePath: source.filePath,
        hash: source.hash
      })
      this.cacheFailure(failureCacheKey, failure)
      await this.clearCachedWidgetRuntime(source.widgetId)
      await this.emitFailure(failure)
      return null
    }

    // Prepare compilation context
    const context: WidgetCompilationContext = {
      plugin,
      feature
    }

    const compileStart = performance.now()
    let compiled
    try {
      compiled = await compileWidgetSource(source, context)
    } catch (error) {
      if (isDev && classifyWidgetCompileError(error) === 'WIDGET_COMPILER_SERVICE_UNAVAILABLE') {
        plugin.logger.warn(
          '[WidgetManager] Widget compiler service stopped, retrying once in dev mode'
        )
        try {
          compiled = await compileWidgetSource(source, context)
        } catch (retryError) {
          plugin.logger.debug('[WidgetManager] Widget compile retry failed', retryError as Error)
          const failure = this.buildFailurePayload(plugin, feature, {
            widgetId: source.widgetId,
            code: classifyWidgetCompileError(retryError),
            message: `${(retryError as Error).message ?? 'unknown error'}`,
            filePath: source.filePath,
            hash: source.hash,
            cause: resolveWidgetCompileCauseCode(retryError)
          })
          this.pushFailureIssue(plugin, feature, failure)
          this.cacheFailure(failureCacheKey, failure)
          await this.clearCachedWidgetRuntime(source.widgetId)
          await this.emitFailure(failure)
          return null
        }
      } else {
        plugin.logger.debug('[WidgetManager] Widget compile failed', error as Error)
        const failure = this.buildFailurePayload(plugin, feature, {
          widgetId: source.widgetId,
          code: classifyWidgetCompileError(error),
          message: `${(error as Error).message ?? 'unknown error'}`,
          filePath: source.filePath,
          hash: source.hash,
          cause: resolveWidgetCompileCauseCode(error)
        })
        this.pushFailureIssue(plugin, feature, failure)
        this.cacheFailure(failureCacheKey, failure)
        await this.clearCachedWidgetRuntime(source.widgetId)
        await this.emitFailure(failure)
        return null
      }
    }

    if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
      return null
    }

    if (!compiled) {
      const failure = this.buildFailurePayloadFromLatestIssue(plugin, feature, {
        widgetId: source.widgetId,
        filePath: source.filePath,
        hash: source.hash
      })
      this.cacheFailure(failureCacheKey, failure)
      await this.clearCachedWidgetRuntime(source.widgetId)
      await this.emitFailure(failure)
      return null
    }

    const compiledOutputPath = resolveWidgetCompiledOutputPath(plugin, source.widgetId)
    const compileDuration = Math.round(performance.now() - compileStart)
    const compiledOutputDisplay = compiledOutputPath ?? '[memory]'
    plugin.logger.info(
      `[WidgetManager] Compiled widget \"${source.widgetId}\" from ${source.filePath} to ${compiledOutputDisplay} in ${compileDuration}ms`
    )
    if (compiledOutputPath) {
      const compiledMetaPath = resolveWidgetCompiledMetaPath(plugin, source.widgetId)
      try {
        await fse.ensureDir(path.dirname(compiledOutputPath))
        await fse.writeFile(compiledOutputPath, compiled.code, 'utf-8')
      } catch (error) {
        plugin.logger.warn(
          `[WidgetManager] Failed to persist compiled widget output: ${compiledOutputPath}`,
          error as Error
        )
      }
      if (compiledMetaPath) {
        try {
          const sourceMtimeMs = await resolveSourceMtimeMs(source.filePath)
          const meta: WidgetCompiledMeta = {
            hash: source.hash,
            styles: compiled.styles,
            runtime: compiled.runtime ?? source.runtime,
            runtimeStage: resolveWidgetRuntimeStage(compiled.runtime ?? source.runtime),
            dependencies: compiled.dependencies || [],
            filePath: source.filePath,
            compiledAt: Date.now(),
            sourceMtimeMs
          }
          await fse.writeJson(compiledMetaPath, meta, { spaces: 2 })
        } catch (error) {
          plugin.logger.warn(
            `[WidgetManager] Failed to persist compiled widget meta: ${compiledMetaPath}`,
            error as Error
          )
        }
      }
    }

    if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
      return null
    }

    const payload: WidgetRegistrationPayloadWithProvenance = {
      widgetId: source.widgetId,
      pluginName: source.pluginName,
      featureId: source.featureId,
      filePath: source.filePath,
      runtime: compiled.runtime ?? source.runtime,
      runtimeStage: resolveWidgetRuntimeStage(compiled.runtime ?? source.runtime),
      hash: source.hash,
      code: compiled.code,
      styles: compiled.styles,
      dependencies: compiled.dependencies || [],
      ...(provenance.verified ? { provenance } : {})
    }

    try {
      await this.emitPayload(options?.emitAsUpdate ? 'update' : 'register', payload)
    } catch (error) {
      plugin.logger.error(
        '[WidgetManager] Failed to send widget registration event',
        error as Error
      )
      const failure = this.buildFailurePayload(plugin, feature, {
        widgetId: source.widgetId,
        code: 'WIDGET_REGISTER_FAILED',
        message: `${(error as Error).message ?? 'send failed'}`,
        filePath: source.filePath,
        hash: source.hash
      })
      this.pushFailureIssue(plugin, feature, failure)
      await this.clearCachedWidgetRuntime(source.widgetId)
      await this.emitFailure(failure)
      return null
    }

    if (!this.isWidgetRegistrationStillValid(plugin, releaseGeneration)) {
      await this.unregisterWidget(source.widgetId)
      return null
    }

    this.cache.set(source.widgetId, payload)
    this.compileFailures.delete(failureCacheKey)
    this.watchWidgetFile(plugin, feature, source.filePath)
    if (isDev) {
      plugin.logger.info(
        `[WidgetManager] Widget ${options?.emitAsUpdate ? 'update' : 'register'} sent: ${source.widgetId}`
      )
    }
    return payload
  }

  async refreshRemoteWidget(
    plugin: ITouchPlugin,
    feature: IPluginFeature
  ): Promise<WidgetRegistrationPayload | null> {
    if (!plugin.dev?.enable || !plugin.dev?.source || feature.interaction?.type !== 'widget') {
      return null
    }

    const widgetId = makeWidgetId(plugin.name, feature.id)
    pluginWidgetLoader.invalidateWidget(widgetId)
    Array.from(this.compileFailures.entries()).forEach(([key, failure]) => {
      if (failure.payload.widgetId === widgetId) {
        this.compileFailures.delete(key)
      }
    })

    return await this.registerWidget(plugin, feature, { emitAsUpdate: true })
  }

  async unregisterWidget(widgetId: string): Promise<void> {
    const targets = this.getWidgetWindowIds()
    targets.forEach((windowId) => {
      this.transport.broadcastToWindow(windowId, pluginWidgetUnregisterEvent, { widgetId })
    })
  }

  async releasePlugin(pluginName: string): Promise<void> {
    this.pluginReleaseGenerations.set(pluginName, this.getPluginReleaseGeneration(pluginName) + 1)
    const watcherKeys = Array.from(this.watchers.keys())
    for (const key of watcherKeys) {
      if (!key.startsWith(`${pluginName}::`)) continue
      const watcher = this.watchers.get(key)
      if (watcher) {
        await watcher.close()
      }
      this.watchers.delete(key)
    }

    const widgetIds = Array.from(this.cache.keys()).filter((id) => {
      const payload = this.cache.get(id)
      return payload?.pluginName === pluginName
    })
    Array.from(this.compileFailures.entries()).forEach(([key, failure]) => {
      if (failure.payload.pluginName === pluginName) {
        this.compileFailures.delete(key)
      }
    })

    await Promise.all(
      widgetIds.map(async (widgetId) => {
        this.cache.delete(widgetId)
        await this.unregisterWidget(widgetId)
      })
    )
  }

  private async emitPayload(event: WidgetEvent, payload: WidgetRegistrationPayload): Promise<void> {
    const eventHandler = event === 'update' ? pluginWidgetUpdateEvent : pluginWidgetRegisterEvent
    const targets = this.getWidgetWindowIds()
    targets.forEach((windowId) => {
      this.transport.broadcastToWindow(windowId, eventHandler, payload)
    })
  }

  private async emitFailure(payload: WidgetFailurePayload): Promise<void> {
    const targets = this.getWidgetWindowIds()
    targets.forEach((windowId) => {
      this.transport.broadcastToWindow(windowId, pluginWidgetFailedEvent, payload)
    })
  }

  private async clearCachedWidgetRuntime(widgetId: string): Promise<void> {
    const hadCachedRuntime = this.cache.delete(widgetId)
    if (!hadCachedRuntime) return
    await this.unregisterWidget(widgetId)
  }

  private getFailureCacheKey(widgetId: string, hash: string): string {
    return `${widgetId}:${hash}`
  }

  private getCachedFailure(cacheKey: string): WidgetFailurePayload | null {
    const cached = this.compileFailures.get(cacheKey)
    if (!cached) return null
    if (cached.expiresAt <= Date.now()) {
      this.compileFailures.delete(cacheKey)
      return null
    }
    return cached.payload
  }

  private cacheFailure(cacheKey: string, payload: WidgetFailurePayload): void {
    this.compileFailures.set(cacheKey, {
      expiresAt: Date.now() + WIDGET_FAILURE_CACHE_TTL_MS,
      payload
    })
  }

  private buildFailurePayload(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    failure: {
      widgetId: string
      code: string
      message: string
      filePath?: string | null
      hash?: string
      cause?: string
    }
  ): WidgetFailurePayload {
    return {
      widgetId: failure.widgetId,
      pluginName: plugin.name,
      featureId: feature.id,
      runtime: resolveFeatureWidgetRuntime(feature),
      runtimeStage: resolveWidgetRuntimeStage(resolveFeatureWidgetRuntime(feature)),
      code: failure.code,
      message: failure.message,
      filePath: failure.filePath ?? undefined,
      hash: failure.hash,
      cause: failure.cause
    }
  }

  private buildFailurePayloadFromLatestIssue(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    context: {
      widgetId: string
      filePath?: string
      hash?: string
    }
  ): WidgetFailurePayload {
    const source = `feature:${feature.id}`
    const issue = [...plugin.issues]
      .reverse()
      .find((item) => item.source === source && item.code?.startsWith('WIDGET_'))

    return this.buildFailurePayload(plugin, feature, {
      ...context,
      code: issue?.code ?? 'WIDGET_COMPILE_FAILED',
      message: issue?.message ?? `Widget compile failed for feature "${feature.id}".`,
      cause: typeof issue?.meta?.causeCode === 'string' ? issue.meta.causeCode : undefined
    })
  }

  private pushFailureIssue(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    failure: WidgetFailurePayload
  ): void {
    pushWidgetFeatureIssue(plugin, feature, {
      code: failure.code,
      message: failure.message,
      meta: {
        pluginName: failure.pluginName,
        featureId: failure.featureId,
        widgetId: failure.widgetId,
        runtime: failure.runtime,
        runtimeStage: failure.runtimeStage,
        filePath: failure.filePath,
        hash: failure.hash,
        causeCode: failure.cause
      }
    })
  }

  private buildAndPushFailure(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    failure: {
      widgetId: string
      code: string
      message: string
      filePath?: string | null
      hash?: string
      cause?: string
    }
  ): WidgetFailurePayload {
    const payload = this.buildFailurePayload(plugin, feature, failure)
    this.pushFailureIssue(plugin, feature, payload)
    return payload
  }

  private watchWidgetFile(plugin: ITouchPlugin, feature: IPluginFeature, filePath: string): void {
    if (/^https?:\/\//i.test(filePath)) {
      plugin.logger.debug(
        `[WidgetManager] Skip watching remote widget "${feature.id}" at ${filePath}`
      )
      return
    }

    const watcherKey = `${plugin.name}::${feature.id}`
    if (this.watchers.has(watcherKey)) {
      this.watchers.get(watcherKey)?.add(filePath)
      return
    }

    // Optimize for dev mode: faster polling and stability threshold
    const isDev = plugin.dev?.enable && plugin.dev?.source
    const pollInterval = isDev ? 100 : 300
    const stabilityThreshold = isDev ? 50 : 200

    const watcher = chokidar.watch(filePath, {
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold,
        pollInterval
      }
    })

    // Log dev mode watching
    if (isDev) {
      plugin.logger.info(
        `[WidgetManager] 🔥 Dev mode: watching widget "${feature.id}" at ${filePath}`
      )
    }

    watcher.on('change', () => {
      if (isDev) {
        plugin.logger.info(`[WidgetManager] ♻️  Widget "${feature.id}" changed, recompiling...`)
      }
      void this.handleWidgetFileChange(plugin, feature)
    })
    watcher.on('add', () => {
      void this.handleWidgetFileChange(plugin, feature)
    })
    watcher.on('unlink', () => {
      void this.handleWidgetFileRemoved(plugin, feature)
    })

    this.watchers.set(watcherKey, watcher)
  }

  private async handleWidgetFileChange(
    plugin: ITouchPlugin,
    feature: IPluginFeature
  ): Promise<void> {
    await this.registerWidget(plugin, feature, { emitAsUpdate: true })
  }

  private async handleWidgetFileRemoved(
    plugin: ITouchPlugin,
    feature: IPluginFeature
  ): Promise<void> {
    const widgetId = makeWidgetId(plugin.name, feature.id)
    this.cache.delete(widgetId)
    await this.unregisterWidget(widgetId)
  }

  handlePermissionGranted(
    plugin: ITouchPlugin | undefined,
    event: Record<string, unknown>,
    onUpdated?: (plugin: ITouchPlugin) => void
  ): void {
    const grantedPermissionIds = [
      ...(typeof event.permissionId === 'string' ? [event.permissionId] : []),
      ...(Array.isArray(event.permissionIds)
        ? event.permissionIds.filter((value): value is string => typeof value === 'string')
        : [])
    ]
    if (
      !plugin ||
      (plugin.status !== PluginStatus.ACTIVE && plugin.status !== PluginStatus.ENABLED) ||
      !grantedPermissionIds.includes(IN_PROCESS_WIDGET_PERMISSION_ID)
    ) {
      return
    }
    const widgetFeatures = plugin
      .getFeatures()
      .filter((feature) => feature.interaction?.type === 'widget' && feature.interaction.path)
    if (widgetFeatures.length === 0) return

    plugin.issues = plugin.issues.filter(
      (issue) =>
        issue.code !== 'WIDGET_PERMISSION_DENIED' && issue.code !== 'WIDGET_PERMISSION_UNAVAILABLE'
    )
    void Promise.all(widgetFeatures.map((feature) => this.registerWidget(plugin, feature))).then(
      () => {
        onUpdated?.(plugin)
      }
    )
  }

  handlePermissionRevoked(pluginId: string, permissionIds: string[], all?: boolean): void {
    if (all === true || permissionIds.includes(IN_PROCESS_WIDGET_PERMISSION_ID)) {
      void this.releasePlugin(pluginId)
    }
  }
}

export const widgetManager = new WidgetManager()
