import type { ModuleDestroyContext, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  ApplyImportError,
  ApplyImportResult,
  ImportDegradedReason,
  ImportedPluginCompatibility,
  ImportedQuicklink,
  ImportedSnippet,
  ImportPreviewReport,
  ImportWarning,
  LauncherSourceCandidate,
  LauncherSourceId
} from '@talex-touch/utils/launcher-import'
import type {
  LauncherImportApplyRequest,
  LauncherImportPickPathRequest,
  LauncherImportPickPathResult,
  LauncherImportPreviewRequest
} from '@talex-touch/utils/transport/sdk/domains/launcher-import'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import type { BoundedReadOptions, HostPathEnv } from './discovery'
import type { LauncherImportTargetWriter, TargetPluginFileHandle } from './target-writer'
import crypto from 'node:crypto'
import { getLogger } from '@talex-touch/utils/common/logger'
import {
  containsSecret,
  DEFAULT_MAX_IMPORT_FILE_BYTES,
  DEFAULT_MAX_IMPORT_ITEMS,
  DEFAULT_PREVIEW_TTL_MS,
  isLauncherSourceId,
  parseLauncherFiles
} from '@talex-touch/utils/launcher-import'
import { LauncherImportEvents } from '@talex-touch/utils/transport/sdk/domains/launcher-import'
import { BaseModule } from '../abstract-base-module'
import { discoverInstalledLaunchers, gunzipBounded, readBoundedSourceTree } from './discovery'
import {
  RaycastConfigImporter,
  type ApplyRaycastConfigResult,
  type RaycastConfigPreviewReport,
  type RaycastDeepTargetWriter,
  type RaycastMergeStrategy
} from './raycast-config-importer'
import {
  RaycastScriptCommandImporter,
  type ApplyRaycastScriptImportResult,
  type RaycastScriptImportPreviewReport,
  type RaycastScriptTargetWriter
} from './raycast-script-importer'
import { createTuffPluginTargetWriter } from './target-writer'

const importLog = getLogger('launcher-import')

const DEFAULT_MAX_CACHED_PREVIEWS = 32

export interface LauncherImportServiceOptions {
  now?: () => number
  previewTtlMs?: number
  maxCachedPreviews?: number
  maxFileSizeBytes?: number
  maxItemsPerSource?: number
  hostEnv?: HostPathEnv
}

interface CachedPreviewEntry {
  report: ImportPreviewReport
  itemMap: Map<
    string,
    | { kind: 'quicklink'; item: ImportedQuicklink }
    | { kind: 'web-search'; item: ImportedQuicklink }
    | { kind: 'snippet'; item: ImportedSnippet }
    | { kind: 'plugin'; item: ImportedPluginCompatibility }
  >
}

function buildEmptyApplyResult(
  previewId: string,
  sourceId: LauncherSourceId,
  errors: ApplyImportError[],
  warnings: ImportWarning[] = []
): ApplyImportResult {
  return {
    success: false,
    previewId,
    sourceId,
    applied: {
      quicklinks: 0,
      webSearches: 0,
      snippets: 0,
      pluginsRecorded: 0
    },
    skipped: {
      duplicates: 0,
      unselected: 0,
      invalidOrCapacity: 0,
      sensitiveBlocked: 0
    },
    errors,
    warnings
  }
}

function isQuicklinkSecretFree(item: ImportedQuicklink): boolean {
  return (
    !containsSecret(item.url) && !containsSecret(item.title) && !containsSecret(item.subtitle ?? '')
  )
}

function isSnippetSecretFree(item: ImportedSnippet): boolean {
  return (
    !containsSecret(item.title) &&
    !containsSecret(item.content) &&
    !containsSecret(item.keyword ?? '')
  )
}

/**
 * Host-only opt-in Multi-Launcher Import Service.
 * - Strictly zero startup auto-scan: disk access happens ONLY when `discoverSources()`
 *   or `previewImport()` is explicitly invoked.
 * - Strictly read-only on source launcher directories/exports.
 * - Fail-closed on invalid sourceId, expired/unknown previewId, unknown selection ids,
 *   symlink escapes, oversized files, or target storage write failures.
 */
export class LauncherImportService {
  private readonly now: () => number
  private readonly previewTtlMs: number
  private readonly maxCachedPreviews: number
  private readonly maxFileSizeBytes: number
  private readonly maxItemsPerSource: number
  private readonly hostEnv: HostPathEnv
  private readonly previews = new Map<string, CachedPreviewEntry>()
  private readonly appliedFingerprints = new Set<string>()
  private readonly raycastConfigImporter: RaycastConfigImporter
  private readonly raycastScriptImporter: RaycastScriptCommandImporter

  constructor(options: LauncherImportServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.previewTtlMs = options.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS
    this.maxCachedPreviews = options.maxCachedPreviews ?? DEFAULT_MAX_CACHED_PREVIEWS
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_BYTES
    this.maxItemsPerSource = options.maxItemsPerSource ?? DEFAULT_MAX_IMPORT_ITEMS
    this.hostEnv = options.hostEnv ?? {}
    this.raycastConfigImporter = new RaycastConfigImporter({
      now: this.now,
      previewTtlMs: this.previewTtlMs,
      maxFileSizeBytes: this.maxFileSizeBytes,
      maxItems: this.maxItemsPerSource
    })
    this.raycastScriptImporter = new RaycastScriptCommandImporter({
      now: this.now,
      previewTtlMs: this.previewTtlMs,
      maxFileSizeBytes: this.maxFileSizeBytes
    })
  }

  /**
   * Explicit opt-in discovery of installed launcher sources with degraded/missing diagnostics.
   */
  async discoverSources(overrideEnv?: HostPathEnv): Promise<LauncherSourceCandidate[]> {
    return await discoverInstalledLaunchers(overrideEnv ?? this.hostEnv)
  }

  /**
   * Read-only dry-run preview returning categorized quicklinks, snippets, plugin compatibility
   * inventory, secret-redaction counts, and explicit degraded reasons.
   */
  async previewImport(
    sourceId: LauncherSourceId,
    customPath?: string,
    readOptions: BoundedReadOptions = {}
  ): Promise<ImportPreviewReport> {
    if (!isLauncherSourceId(sourceId)) {
      throw new Error(`UNSUPPORTED_LAUNCHER_SOURCE:${String(sourceId)}`)
    }

    const createdAt = this.now()
    const expiresAt = createdAt + this.previewTtlMs
    const previewId = crypto.randomUUID()

    const degradedReasons = new Set<ImportDegradedReason>()
    const warnings: ImportWarning[] = []
    let targetPath = String(customPath ?? '').trim()

    if (!targetPath) {
      const candidates = await this.discoverSources()
      const candidate = candidates.find((item) => item.sourceId === sourceId)
      if (!candidate || candidate.detectedPaths.length === 0) {
        for (const reason of candidate?.degradedReasons ?? ['source-not-found']) {
          degradedReasons.add(reason)
        }
        for (const warning of candidate?.warnings ?? []) {
          warnings.push(warning)
        }
        const failedReport = this.buildReport({
          previewId,
          sourceId,
          sourcePath: '',
          createdAt,
          expiresAt,
          status: 'failed',
          degradedReasons: Array.from(degradedReasons),
          quicklinks: [],
          snippets: [],
          plugins: [],
          redaction: {
            redactedFieldCount: 0,
            skippedSecretItemCount: 0,
            redactedUrlParamCount: 0,
            matchedRules: []
          },
          warnings,
          totalScannedFiles: 0,
          truncated: false
        })
        return failedReport
      }
      targetPath = candidate.detectedPaths[0]!
    }

    const effectiveMaxBytes = readOptions.maxFileSizeBytes ?? this.maxFileSizeBytes
    const scanned = await readBoundedSourceTree(sourceId, targetPath, {
      maxFileSizeBytes: effectiveMaxBytes,
      maxDepth: readOptions.maxDepth,
      maxFiles: readOptions.maxFiles
    })

    for (const reason of scanned.degradedReasons) degradedReasons.add(reason)
    for (const warning of scanned.warnings) warnings.push(warning)

    const parsed = parseLauncherFiles(sourceId, scanned.files, {
      maxItems: this.maxItemsPerSource,
      gunzip: gunzipBounded,
      maxDecompressedBytes: effectiveMaxBytes
    })

    for (const reason of parsed.degradedReasons) degradedReasons.add(reason)
    for (const warning of parsed.warnings) warnings.push(warning)

    // Defense-in-depth post-parse secret filter so plaintext secrets can never enter preview
    let blockedInPostCheck = 0
    const safeQuicklinks = parsed.quicklinks.filter((item) => {
      if (isQuicklinkSecretFree(item)) return true
      blockedInPostCheck += 1
      return false
    })
    const safeSnippets = parsed.snippets.filter((item) => {
      if (isSnippetSecretFree(item)) return true
      blockedInPostCheck += 1
      return false
    })

    const redaction = {
      ...parsed.redaction,
      skippedSecretItemCount: parsed.redaction.skippedSecretItemCount + blockedInPostCheck
    }

    const totalItems = safeQuicklinks.length + safeSnippets.length + parsed.plugins.length
    const isUnreadableRoot = scanned.canonicalRoot === null && totalItems === 0
    const status: ImportPreviewReport['status'] = isUnreadableRoot
      ? 'failed'
      : degradedReasons.size > 0
        ? 'degraded'
        : 'ready'

    const report = this.buildReport({
      previewId,
      sourceId,
      sourcePath: scanned.canonicalRoot ?? targetPath,
      createdAt,
      expiresAt,
      status,
      degradedReasons: Array.from(degradedReasons),
      quicklinks: safeQuicklinks,
      snippets: safeSnippets,
      plugins: parsed.plugins,
      redaction,
      warnings,
      totalScannedFiles: scanned.scannedFileCount,
      truncated: parsed.truncated
    })

    if (status !== 'failed') {
      this.cachePreview(report)
    }

    return report
  }

  /**
   * Idempotently applies selected preview items via `targetWriter`, keying deduplication
   * on deterministic `launcher:<sourceId>:<stableHash>` fingerprints.
   * Fails closed on invalid/expired `previewId`, unknown `selectedIds`, or write errors.
   */
  async applyImport(
    previewId: string,
    selectedIds: readonly string[],
    targetWriter: LauncherImportTargetWriter
  ): Promise<ApplyImportResult> {
    const normalizedPreviewId = String(previewId ?? '').trim()
    const cached = this.previews.get(normalizedPreviewId)
    if (!cached) {
      return buildEmptyApplyResult(normalizedPreviewId, 'alfred', [
        {
          code: 'PREVIEW_NOT_FOUND',
          message: 'Import preview does not exist or has already been cleared'
        }
      ])
    }

    const { report, itemMap } = cached
    if (this.now() > report.expiresAt) {
      this.previews.delete(normalizedPreviewId)
      return buildEmptyApplyResult(normalizedPreviewId, report.sourceId, [
        {
          code: 'PREVIEW_EXPIRED',
          message: 'Import preview has expired; run previewImport again before applying'
        }
      ])
    }

    if (!targetWriter || typeof targetWriter !== 'object') {
      return buildEmptyApplyResult(normalizedPreviewId, report.sourceId, [
        {
          code: 'TARGET_WRITER_REQUIRED',
          message: 'A valid targetWriter is required to apply an import preview'
        }
      ])
    }

    const uniqueSelected = Array.from(
      new Set(
        (Array.isArray(selectedIds) ? selectedIds : [])
          .map((id) => String(id ?? '').trim())
          .filter(Boolean)
      )
    )

    if (uniqueSelected.length === 0) {
      return buildEmptyApplyResult(normalizedPreviewId, report.sourceId, [
        {
          code: 'NO_ITEMS_SELECTED',
          message: 'At least one preview item id must be selected before applying'
        }
      ])
    }

    const unknownIds = uniqueSelected.filter((id) => !itemMap.has(id))
    if (unknownIds.length > 0) {
      return buildEmptyApplyResult(
        normalizedPreviewId,
        report.sourceId,
        unknownIds.map((itemId) => ({
          itemId,
          code: 'UNKNOWN_SELECTION_ID',
          message: `Selected item "${itemId}" does not belong to preview ${normalizedPreviewId}`
        }))
      )
    }

    const selectedSet = new Set(uniqueSelected)
    const unselectedCount = Math.max(0, itemMap.size - selectedSet.size)

    const quicklinksToWrite: ImportedQuicklink[] = []
    const webSearchesToWrite: ImportedQuicklink[] = []
    const snippetsToWrite: ImportedSnippet[] = []
    const pluginsToRecord: ImportedPluginCompatibility[] = []

    let duplicateCount = 0
    let sensitiveBlocked = 0
    let invalidOrCapacity = 0
    const warnings: ImportWarning[] = []
    const errors: ApplyImportError[] = []

    for (const id of uniqueSelected) {
      const entry = itemMap.get(id)!
      const fingerprint = entry.item.fingerprint
      if (this.appliedFingerprints.has(fingerprint)) {
        duplicateCount += 1
        continue
      }

      if (entry.kind === 'quicklink') {
        if (!isQuicklinkSecretFree(entry.item)) {
          sensitiveBlocked += 1
          continue
        }
        quicklinksToWrite.push(entry.item)
      } else if (entry.kind === 'web-search') {
        if (!isQuicklinkSecretFree(entry.item)) {
          sensitiveBlocked += 1
          continue
        }
        webSearchesToWrite.push(entry.item)
      } else if (entry.kind === 'snippet') {
        if (!isSnippetSecretFree(entry.item)) {
          sensitiveBlocked += 1
          continue
        }
        snippetsToWrite.push(entry.item)
      } else {
        pluginsToRecord.push(entry.item)
      }
    }

    let appliedQuicklinks = 0
    let appliedWebSearches = 0
    let appliedSnippets = 0
    let recordedPlugins = 0

    try {
      if (quicklinksToWrite.length > 0) {
        if (!targetWriter.writeQuicklinks) {
          throw new Error('TARGET_WRITER_MISSING_HANDLER:writeQuicklinks')
        }
        const outcome = await targetWriter.writeQuicklinks(quicklinksToWrite)
        appliedQuicklinks = outcome.applied
        duplicateCount += outcome.duplicates
        invalidOrCapacity += outcome.skippedCapacity ?? 0
        if (outcome.warnings) warnings.push(...outcome.warnings)
        if ((outcome.skippedCapacity ?? 0) === 0) {
          for (const item of quicklinksToWrite) this.appliedFingerprints.add(item.fingerprint)
        }
      }

      if (webSearchesToWrite.length > 0) {
        if (!targetWriter.writeWebSearches) {
          throw new Error('TARGET_WRITER_MISSING_HANDLER:writeWebSearches')
        }
        const outcome = await targetWriter.writeWebSearches(webSearchesToWrite)
        appliedWebSearches = outcome.applied
        duplicateCount += outcome.duplicates
        invalidOrCapacity += outcome.skippedCapacity ?? 0
        if (outcome.warnings) warnings.push(...outcome.warnings)
        if ((outcome.skippedCapacity ?? 0) === 0) {
          for (const item of webSearchesToWrite) this.appliedFingerprints.add(item.fingerprint)
        }
      }

      if (snippetsToWrite.length > 0) {
        if (!targetWriter.writeSnippets) {
          throw new Error('TARGET_WRITER_MISSING_HANDLER:writeSnippets')
        }
        const outcome = await targetWriter.writeSnippets(snippetsToWrite)
        appliedSnippets = outcome.applied
        duplicateCount += outcome.duplicates
        invalidOrCapacity += outcome.skippedCapacity ?? 0
        if (outcome.warnings) warnings.push(...outcome.warnings)
        if ((outcome.skippedCapacity ?? 0) === 0) {
          for (const item of snippetsToWrite) this.appliedFingerprints.add(item.fingerprint)
        }
      }

      if (pluginsToRecord.length > 0 && targetWriter.writePluginCompatibility) {
        const outcome = await targetWriter.writePluginCompatibility(pluginsToRecord)
        recordedPlugins = outcome.recorded
        duplicateCount += outcome.duplicates
        if (outcome.warnings) warnings.push(...outcome.warnings)
        for (const item of pluginsToRecord) this.appliedFingerprints.add(item.fingerprint)
      } else if (pluginsToRecord.length > 0) {
        recordedPlugins = pluginsToRecord.length
        for (const item of pluginsToRecord) this.appliedFingerprints.add(item.fingerprint)
      }
    } catch (error) {
      errors.push({
        code: 'APPLY_WRITE_FAILED',
        message: error instanceof Error ? error.message : 'Failed to persist imported items'
      })
      return {
        success: false,
        previewId: normalizedPreviewId,
        sourceId: report.sourceId,
        applied: {
          quicklinks: appliedQuicklinks,
          webSearches: appliedWebSearches,
          snippets: appliedSnippets,
          pluginsRecorded: recordedPlugins
        },
        skipped: {
          duplicates: duplicateCount,
          unselected: unselectedCount,
          invalidOrCapacity,
          sensitiveBlocked
        },
        errors,
        warnings
      }
    }

    return {
      success: true,
      previewId: normalizedPreviewId,
      sourceId: report.sourceId,
      applied: {
        quicklinks: appliedQuicklinks,
        webSearches: appliedWebSearches,
        snippets: appliedSnippets,
        pluginsRecorded: recordedPlugins
      },
      skipped: {
        duplicates: duplicateCount,
        unselected: unselectedCount,
        invalidOrCapacity,
        sensitiveBlocked
      },
      errors,
      warnings
    }
  }

  getCachedPreviewCount(): number {
    return this.previews.size
  }

  clearPreviews(): void {
    this.previews.clear()
  }

  async previewRaycastConfig(
    targetPath: string,
    readOptions: BoundedReadOptions = {}
  ): Promise<RaycastConfigPreviewReport> {
    return await this.raycastConfigImporter.previewRayconfig(targetPath, readOptions)
  }

  async applyRaycastConfig(
    previewId: string,
    targetWriter: RaycastDeepTargetWriter,
    options: {
      readonly selectedIds?: readonly string[]
      readonly mergeStrategy?: RaycastMergeStrategy
    } = {}
  ): Promise<ApplyRaycastConfigResult> {
    return await this.raycastConfigImporter.applyRayconfig(previewId, targetWriter, options)
  }

  async previewRaycastScriptCommands(
    directoryOrFilePath: string,
    readOptions: BoundedReadOptions = {}
  ): Promise<RaycastScriptImportPreviewReport> {
    return await this.raycastScriptImporter.previewDirectory(directoryOrFilePath, readOptions)
  }

  async applyRaycastScriptCommands(
    previewId: string,
    targetWriter: RaycastScriptTargetWriter,
    selectedIds?: readonly string[]
  ): Promise<ApplyRaycastScriptImportResult> {
    return await this.raycastScriptImporter.applyImport(previewId, targetWriter, selectedIds)
  }

  dispose(): void {
    this.previews.clear()
    this.appliedFingerprints.clear()
    this.raycastConfigImporter.dispose()
    this.raycastScriptImporter.dispose()
  }

  private buildReport(input: {
    previewId: string
    sourceId: LauncherSourceId
    sourcePath: string
    createdAt: number
    expiresAt: number
    status: ImportPreviewReport['status']
    degradedReasons: ImportDegradedReason[]
    quicklinks: ImportedQuicklink[]
    snippets: ImportedSnippet[]
    plugins: ImportedPluginCompatibility[]
    redaction: ImportPreviewReport['redaction']
    warnings: ImportWarning[]
    totalScannedFiles: number
    truncated: boolean
  }): ImportPreviewReport {
    const webSearchCount = input.quicklinks.filter((q) => q.kind === 'web-search').length
    const quicklinkCount = input.quicklinks.length - webSearchCount
    const portablePluginCount = input.plugins.filter(
      (p) => p.compatibility === 'portable-direct'
    ).length
    const adapterPluginCount = input.plugins.filter(
      (p) => p.compatibility === 'needs-adapter'
    ).length
    const unsupportedPluginCount = input.plugins.filter(
      (p) => p.compatibility === 'unsupported-native'
    ).length

    return {
      previewId: input.previewId,
      sourceId: input.sourceId,
      sourcePath: input.sourcePath,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      status: input.status,
      degradedReasons: input.degradedReasons,
      quicklinks: input.quicklinks,
      snippets: input.snippets,
      plugins: input.plugins,
      redaction: input.redaction,
      warnings: input.warnings,
      stats: {
        totalScannedFiles: input.totalScannedFiles,
        totalItems: input.quicklinks.length + input.snippets.length + input.plugins.length,
        quicklinkCount,
        webSearchCount,
        snippetCount: input.snippets.length,
        pluginCount: input.plugins.length,
        portablePluginCount,
        adapterPluginCount,
        unsupportedPluginCount,
        truncated: input.truncated
      }
    }
  }

  private cachePreview(report: ImportPreviewReport): void {
    this.evictExpiredPreviews()
    while (this.previews.size >= this.maxCachedPreviews) {
      const oldestKey = this.previews.keys().next().value
      if (!oldestKey) break
      this.previews.delete(oldestKey)
    }

    const itemMap: CachedPreviewEntry['itemMap'] = new Map()
    for (const item of report.quicklinks) {
      itemMap.set(item.id, { kind: item.kind === 'web-search' ? 'web-search' : 'quicklink', item })
    }
    for (const item of report.snippets) {
      itemMap.set(item.id, { kind: 'snippet', item })
    }
    for (const item of report.plugins) {
      itemMap.set(item.id, { kind: 'plugin', item })
    }

    this.previews.set(report.previewId, { report, itemMap })
  }

  private evictExpiredPreviews(): void {
    const current = this.now()
    for (const [id, entry] of this.previews.entries()) {
      if (current > entry.report.expiresAt) {
        this.previews.delete(id)
      }
    }
  }
}

export interface LauncherImportTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
}

export interface LauncherImportModuleOptions extends LauncherImportServiceOptions {
  transport?: LauncherImportTransport
  resolveTargetWriter?: () => Promise<LauncherImportTargetWriter> | LauncherImportTargetWriter
  pickSourcePath?: (request: LauncherImportPickPathRequest) => Promise<LauncherImportPickPathResult>
}

export function assertHostOwnedLauncherImport(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[LauncherImport] Plugin '${pluginId}' cannot drive launcher migration import`)
  }
}

async function createRuntimeTargetWriter(): Promise<LauncherImportTargetWriter> {
  const { pluginModule } = await import('../plugin/plugin-module')
  return createTuffPluginTargetWriter({
    getPluginByName: (name: string) =>
      pluginModule.pluginManager?.getPluginByName(name) as TargetPluginFileHandle | undefined
  })
}

async function defaultPickSourcePath(): Promise<LauncherImportPickPathResult> {
  const { dialog } = await import('electron')
  const result = await dialog.showOpenDialog({
    properties: ['openFile', 'openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true }
  }
  return {
    canceled: false,
    path: result.filePaths[0]
  }
}

/**
 * Host-only CoreApp main-process module wrapper for LauncherImportService.
 * Performs ZERO filesystem scanning during `onInit`.
 */
export class LauncherImportModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('LauncherImport')
  name: ModuleKey = LauncherImportModule.key

  private readonly service: LauncherImportService
  private readonly transportOverride?: LauncherImportTransport
  private readonly resolveTargetWriterFn: () =>
    | Promise<LauncherImportTargetWriter>
    | LauncherImportTargetWriter
  private readonly pickSourcePathFn: (
    request: LauncherImportPickPathRequest
  ) => Promise<LauncherImportPickPathResult>
  private disposers: Array<() => void> = []
  private destroyed = false

  constructor(options: LauncherImportModuleOptions = {}) {
    super(LauncherImportModule.key, { create: false })
    this.service = new LauncherImportService(options)
    this.transportOverride = options.transport
    this.resolveTargetWriterFn = options.resolveTargetWriter ?? createRuntimeTargetWriter
    this.pickSourcePathFn = options.pickSourcePath ?? (() => defaultPickSourcePath())
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): LauncherImportTransport | null {
    if (this.transportOverride) return this.transportOverride
    const maybeRuntime = (ctx as unknown as { runtime?: { transport?: LauncherImportTransport } })
      ?.runtime
    if (maybeRuntime?.transport && typeof maybeRuntime.transport.on === 'function') {
      return maybeRuntime.transport
    }
    const maybeApp = (ctx as unknown as { app?: { channel?: unknown } })?.app
    const maybeTransport = (ctx as unknown as { transport?: LauncherImportTransport })?.transport
    if (maybeTransport && typeof maybeTransport.on === 'function') {
      return maybeTransport
    }
    if (!maybeApp) return null
    return null
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): void {
    this.destroyed = false
    // Strictly opt-in: NEVER scan installed launchers during app startup.
    const transport = this.resolveTransport(ctx)
    if (transport) {
      this.registerTransportHandlers(transport)
    } else if (ctx && typeof ctx === 'object' && ('app' in ctx || 'runtime' in ctx)) {
      void import('../../core/runtime-accessor')
        .then(({ resolveMainRuntime }) => {
          if (this.destroyed) return
          const runtime = resolveMainRuntime(ctx, 'LauncherImportModule.onInit')
          const resolved = runtime.transport as unknown as LauncherImportTransport
          if (
            !this.destroyed &&
            resolved &&
            typeof resolved.on === 'function' &&
            this.disposers.length === 0
          ) {
            this.registerTransportHandlers(resolved)
          }
        })
        .catch(() => undefined)
    }
    importLog.info('LauncherImportModule initialized (opt-in only, zero startup scan)')
  }

  private registerTransportHandlers(transport: LauncherImportTransport): void {
    this.disposers.push(
      transport.on(LauncherImportEvents.discoverSources, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwnedLauncherImport(context)
        return await this.service.discoverSources()
      }) as never),

      transport.on(LauncherImportEvents.previewImport, (async (
        payload: LauncherImportPreviewRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedLauncherImport(context)
        return await this.service.previewImport(payload.sourceId, payload.customPath)
      }) as never),

      transport.on(LauncherImportEvents.applyImport, (async (
        payload: LauncherImportApplyRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedLauncherImport(context)
        const targetWriter = await this.resolveTargetWriterFn()
        return await this.service.applyImport(payload.previewId, payload.selectedIds, targetWriter)
      }) as never),

      transport.on(LauncherImportEvents.pickSourcePath, (async (
        payload: LauncherImportPickPathRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedLauncherImport(context)
        return await this.pickSourcePathFn(payload ?? {})
      }) as never)
    )
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): void {
    this.destroyed = true
    for (const dispose of this.disposers) {
      dispose()
    }
    this.disposers = []
    this.service.dispose()
    importLog.info('LauncherImportModule destroyed and preview cache cleared')
  }

  getService(): LauncherImportService {
    return this.service
  }

  async discoverSources(overrideEnv?: HostPathEnv): Promise<LauncherSourceCandidate[]> {
    return await this.service.discoverSources(overrideEnv)
  }

  async previewImport(
    sourceId: LauncherSourceId,
    customPath?: string,
    readOptions?: BoundedReadOptions
  ): Promise<ImportPreviewReport> {
    return await this.service.previewImport(sourceId, customPath, readOptions)
  }

  async applyImport(
    previewId: string,
    selectedIds: readonly string[],
    targetWriter: LauncherImportTargetWriter
  ): Promise<ApplyImportResult> {
    return await this.service.applyImport(previewId, selectedIds, targetWriter)
  }
}

export const launcherImportModule = new LauncherImportModule()

export * from './discovery'
export * from './target-writer'
export * from './raycast-config-importer'
export * from './raycast-script-importer'
