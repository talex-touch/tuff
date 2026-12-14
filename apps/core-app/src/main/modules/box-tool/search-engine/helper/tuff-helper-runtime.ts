import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import * as electron from 'electron'
import type { ISearchProvider, TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { TuffSearchResultBuilder } from '@talex-touch/utils'
import type {
  IndexedSourceDelta,
  IndexedSourceRecord,
  IndexedSourceRecordBatch
} from '@talex-touch/utils/search'
import { createLogger } from '../../../../utils/logger'
import type { ProviderContext } from '../types'
import {
  TuffHelperClient,
  type TuffHelperAvailability,
  type TuffHelperCallOptions,
  type TuffHelperClientOptions,
  type TuffHelperClientState,
  type TuffHelperLogger
} from './tuff-helper-client'
import {
  TuffHelperError,
  type CatalogItemInput,
  type CatalogMutationResult,
  type CatalogRemoveParams,
  type CatalogSearchMatch,
  type CatalogSearchParams,
  type CatalogSearchResult,
  type CatalogUpsertParams,
  type ContentIngestFileParams,
  type ContentIngestFileResult,
  type ContentSearchParams,
  type ContentSearchResult,
  type DaemonReadyBanner,
  type DaemonStatsResult,
  type DeltaEntry,
  type FileApplyDeltaParams,
  type FileIndexRootsParams,
  type FileIndexStats,
  type FileReconcileResult,
  type FileReconcileSubtreesParams,
  type FileSearchMatchItem,
  type FileSearchParams,
  type FileSearchResult,
  type PingResult,
  type VectorMutationResult,
  type VectorRemoveParams,
  type VectorSearchParams,
  type VectorSearchResult,
  type VectorUpsertParams
} from './tuff-helper-protocol'

/**
 * Explicit opt-in flag that enables routing CoreApp search-engine index/query operations
 * through the out-of-process Rust `tuff-helper search-daemon` with fail-closed Node/worker fallback.
 */
export const TUFF_HELPER_SEARCH_DAEMON_ENV = 'TUFF_HELPER_SEARCH_DAEMON_ENABLED'

const DEFAULT_RUNTIME_SHUTDOWN_TIMEOUT_MS = 1_500
const DEFAULT_PROVIDER_DELEGATION_TIMEOUT_MS = 1_500
const DEFAULT_PROVIDER_DELEGATION_LIMIT = 50
const DEFAULT_MIRROR_TIMEOUT_MS = 3_000
const FILE_PROVIDER_ID = 'file-provider'

const runtimeLog = createLogger('SearchEngine').child('TuffHelperRuntime')

export function isTuffHelperSearchDaemonEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TUFF_DISABLE_HELPER?.trim() === '1') {
    return false
  }
  return env[TUFF_HELPER_SEARCH_DAEMON_ENV]?.trim() === '1'
}

export interface TuffHelperCrashStats {
  crashesInWindow: number
  maxRestartAttempts: number
  restartWindowMs: number
  backoffUntilMs: number
  degraded: boolean
}

export interface TuffHelperClientLike {
  getState(): TuffHelperClientState
  getChildPid(): number | null
  getSocketPath(): string | null
  getLastFailureReason(): string | null
  getCrashStats?(now?: number): TuffHelperCrashStats
  shouldFallbackToInProcess(): boolean
  getAvailability(): TuffHelperAvailability
  resetBackoff(): void
  start(signal?: AbortSignal): Promise<DaemonReadyBanner>
  stop(): Promise<void>
  ping(options?: TuffHelperCallOptions): Promise<PingResult>
  stats(options?: TuffHelperCallOptions): Promise<DaemonStatsResult>
  searchFiles(params: FileSearchParams, options?: TuffHelperCallOptions): Promise<FileSearchResult>
  indexRoots(params: FileIndexRootsParams, options?: TuffHelperCallOptions): Promise<FileIndexStats>
  applyFileDelta(
    params: FileApplyDeltaParams,
    options?: TuffHelperCallOptions
  ): Promise<FileIndexStats>
  reconcileSubtrees(
    params: FileReconcileSubtreesParams,
    options?: TuffHelperCallOptions
  ): Promise<FileReconcileResult>
  upsertCatalog(
    params: CatalogUpsertParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogMutationResult>
  removeCatalog(
    params: CatalogRemoveParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogMutationResult>
  searchCatalog(
    params: CatalogSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogSearchResult>
  upsertVectors(
    params: VectorUpsertParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorMutationResult>
  removeVectors(
    params: VectorRemoveParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorMutationResult>
  searchVectors(
    params: VectorSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorSearchResult>
  ingestFileContent(
    params: ContentIngestFileParams,
    options?: TuffHelperCallOptions
  ): Promise<ContentIngestFileResult>
  searchContent(
    params: ContentSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<ContentSearchResult>
}

export interface TuffHelperRuntimeOptions {
  enabled?: boolean
  dataDir?: string
  resolveDataDir?: () => string
  binaryPath?: string
  socketPath?: string
  env?: NodeJS.ProcessEnv
  shutdownTimeoutMs?: number
  providerDelegationTimeoutMs?: number
  mirrorTimeoutMs?: number
  clientOptions?: Partial<
    Omit<TuffHelperClientOptions, 'dataDir' | 'binaryPath' | 'socketPath' | 'env' | 'logger'>
  >
  createClient?: (options: TuffHelperClientOptions) => TuffHelperClientLike
  registerBeforeQuit?: (listener: () => void) => () => void
  logger?: TuffHelperLogger
  now?: () => number
}

export interface TuffHelperDelegationOutcome<T> {
  value: T
  executor: 'tuff-helper' | 'fallback'
  fallbackReason?: string
}

export interface TuffHelperDelegationOptions<T> {
  signal?: AbortSignal
  validateResult?: (value: T) => boolean
  invalidResultReason?: string
}

export interface TuffHelperRuntimeDiagnosticsSnapshot {
  enabled: boolean
  available: boolean
  binaryPath: string
  availabilityReason: string | null
  state: TuffHelperClientState | 'disabled'
  pid: number | null
  socketPath: string | null
  fallbackToInProcess: boolean
  degraded: boolean
  crashesInWindow: number
  maxRestartAttempts: number
  backoffUntilMs: number
  delegatedCalls: number
  delegatedSuccesses: number
  fallbackCount: number
  mirroredBatches: number
  mirroredDeltas: number
  mirroredSources: string[]
  lastOperation: string | null
  lastFallbackReason: string | null
  lastFallbackAt: number | null
  lastError: string | null
  lastLatencyMs: number | null
  lastReadyAt: number | null
  lastStats: DaemonStatsResult | null
}

export interface TuffHelperHealthProbeResult {
  healthy: boolean
  ping: PingResult | null
  stats: DaemonStatsResult | null
  diagnostics: TuffHelperRuntimeDiagnosticsSnapshot
}

function defaultRegisterBeforeQuit(listener: () => void): () => void {
  const { app } = electron
  if (!app || typeof app.on !== 'function' || typeof app.off !== 'function') {
    return () => {}
  }
  app.on('before-quit', listener)
  return () => {
    app.off('before-quit', listener)
  }
}

function resolveDefaultDataDir(searchDatabasePath?: string): string {
  const trimmed = typeof searchDatabasePath === 'string' ? searchDatabasePath.trim() : ''
  if (trimmed.length > 0 && trimmed !== ':memory:' && !trimmed.startsWith('file::memory:')) {
    const normalized = trimmed.startsWith('file:') ? trimmed.slice('file:'.length) : trimmed
    return path.join(path.dirname(normalized), 'tuff-helper')
  }
  const { app } = electron
  if (app && typeof app.getPath === 'function') {
    try {
      const userData = app.getPath('userData')
      if (typeof userData === 'string' && userData.trim().length > 0) {
        return path.join(userData, 'tuff-helper')
      }
    } catch {
      // App may not be ready in unit tests.
    }
  }
  return path.join(os.tmpdir(), 'tuff-helper')
}

function normalizePositiveMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (error instanceof TuffHelperError && error.code === 'HELPER_ABORTED') return true
  if (error instanceof Error && error.name === 'AbortError') return true
  return false
}

function formatErrorReason(error: unknown): string {
  if (error instanceof TuffHelperError) {
    return error.remoteCode ? `${error.code}:${error.remoteCode}` : error.code
  }
  if (error instanceof Error) {
    return error.message || error.name
  }
  return String(error)
}

function extractFileDeltaUpsert(record: IndexedSourceRecord): DeltaEntry | null {
  const filePath = record.path?.trim()
  if (!filePath) return null
  const dir = path.dirname(filePath)
  const name = path.basename(filePath)
  if (!name) return null
  const isDir = Boolean(record.metadata?.isDir)
  const mtimeSec =
    typeof record.mtime === 'number' && Number.isFinite(record.mtime)
      ? Math.max(0, Math.floor(record.mtime / 1000))
      : undefined
  return {
    dir,
    name,
    isDir,
    ...(mtimeSec !== undefined ? { mtimeSec } : {})
  }
}

function extractCatalogItemInput(record: IndexedSourceRecord): CatalogItemInput | null {
  const id = record.recordId || record.stableKey || record.path || record.uri || ''
  const title = record.title?.trim()
  if (!id || !title) return null

  const aliases = record.search?.aliases
    ?.map((entry) => entry.value.trim())
    .filter((value) => value.length > 0)
  const searchKeywords = record.search?.keywords
    ?.map((entry) => entry.value.trim())
    .filter((value) => value.length > 0)
  const keywords = Array.from(
    new Set([...(record.keywords ?? []), ...(record.tags ?? []), ...(searchKeywords ?? [])])
  ).filter((value) => value.length > 0)

  const payload: Record<string, unknown> = {}
  if (record.path) payload.path = record.path
  if (record.uri) payload.uri = record.uri
  if (record.icon) payload.icon = record.icon
  if (record.kind) payload.kind = record.kind

  return {
    id,
    source: record.sourceId,
    title,
    ...(record.subtitle ? { subtitle: record.subtitle } : {}),
    ...(aliases && aliases.length > 0 ? { aliases } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(record.kind ? { category: record.kind } : {}),
    ...(Object.keys(payload).length > 0 ? { payload } : {})
  }
}

function mapFileMatchToTuffItem(
  match: FileSearchMatchItem,
  provider: ISearchProvider<ProviderContext>
): TuffItem {
  return {
    id: match.path,
    kind: 'file',
    source: {
      id: provider.id,
      name: provider.name || provider.id,
      type: provider.type
    },
    render: {
      mode: 'default',
      basic: {
        title: match.name,
        subtitle: match.path
      }
    },
    scoring: {
      match: match.score,
      final: match.score
    },
    meta: {
      file: {
        path: match.path,
        ...(typeof match.size === 'number' ? { size: match.size } : {}),
        ...(typeof match.mtimeMs === 'number' && Number.isFinite(match.mtimeMs)
          ? { modified_at: new Date(match.mtimeMs).toISOString() }
          : {}),
        ...(match.extension ? { extension: match.extension } : {})
      }
    }
  }
}

function mapCatalogMatchToTuffItem(
  match: CatalogSearchMatch,
  provider: ISearchProvider<ProviderContext>
): TuffItem {
  const payload = match.payload ?? {}
  const itemPath = typeof payload.path === 'string' ? payload.path : undefined
  const kind =
    match.category === 'app' ||
    match.category === 'file' ||
    match.category === 'command' ||
    match.category === 'feature'
      ? match.category
      : provider.type === 'application'
        ? 'app'
        : 'feature'

  return {
    id: match.id,
    kind,
    source: {
      id: provider.id,
      name: provider.name || provider.id,
      type: provider.type
    },
    render: {
      mode: 'default',
      basic: {
        title: match.title,
        ...(match.subtitle ? { subtitle: match.subtitle } : {})
      }
    },
    scoring: {
      match: match.score,
      final: match.score
    },
    ...(itemPath
      ? {
          meta:
            provider.type === 'application'
              ? { app: { path: itemPath } }
              : { file: { path: itemPath } }
        }
      : {})
  }
}

function isPlainTextQueryEligible(query: TuffQuery): boolean {
  const text = query.text?.trim()
  if (!text) return false
  if (Array.isArray(query.inputs) && query.inputs.some((input) => input.type !== 'text')) {
    return false
  }
  return true
}

function toLogMeta(
  meta?: Record<string, unknown>
): Record<string, string | number | boolean | null | undefined> | undefined {
  if (!meta) return undefined
  const out: Record<string, string | number | boolean | null | undefined> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (
      value === null ||
      value === undefined ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value
    } else {
      out[key] = String(value)
    }
  }
  return out
}

function defaultRuntimeLogger(): TuffHelperLogger {
  return {
    debug: (message, meta) =>
      runtimeLog.debug(message, meta ? { meta: toLogMeta(meta) } : undefined),
    info: (message, meta) => runtimeLog.info(message, meta ? { meta: toLogMeta(meta) } : undefined),
    warn: (message, meta) => runtimeLog.warn(message, meta ? { meta: toLogMeta(meta) } : undefined),
    error: (message, meta) =>
      runtimeLog.error(message, meta ? { meta: toLogMeta(meta) } : undefined)
  }
}

export function createDisabledTuffHelperDiagnosticsSnapshot(
  env: NodeJS.ProcessEnv = process.env
): TuffHelperRuntimeDiagnosticsSnapshot {
  const disabledByKillSwitch = env.TUFF_DISABLE_HELPER?.trim() === '1'
  return {
    enabled: false,
    available: false,
    binaryPath: '',
    availabilityReason: disabledByKillSwitch ? 'disabled-by-env' : 'feature-flag-disabled',
    state: 'disabled',
    pid: null,
    socketPath: null,
    fallbackToInProcess: true,
    degraded: false,
    crashesInWindow: 0,
    maxRestartAttempts: 0,
    backoffUntilMs: 0,
    delegatedCalls: 0,
    delegatedSuccesses: 0,
    fallbackCount: 0,
    mirroredBatches: 0,
    mirroredDeltas: 0,
    mirroredSources: [],
    lastOperation: null,
    lastFallbackReason: null,
    lastFallbackAt: null,
    lastError: null,
    lastLatencyMs: null,
    lastReadyAt: null,
    lastStats: null
  }
}

/**
 * CoreApp search-engine runtime manager & fail-closed delegation bridge for `TuffHelperClient`.
 *
 * Responsibilities:
 * - Gates out-of-process Rust search daemon usage behind `TUFF_HELPER_SEARCH_DAEMON_ENABLED=1`
 *   (default off, always overridden by `TUFF_DISABLE_HELPER=1`).
 * - Lazily instantiates and starts `TuffHelperClient` only on first enabled operation.
 * - Exposes structured diagnostics snapshots and live health probes.
 * - Provides query/index delegation hooks with strict parity validation and automatic fail-closed
 *   fallback to existing Node/worker paths on missing binary, RPC failure, or crash-budget exhaustion.
 * - Guarantees bounded, idempotent graceful shutdown on `search-core.destroy()` and Electron
 *   `before-quit` so zero orphan helper processes remain.
 */
export class TuffHelperRuntime {
  static createDisabledDiagnostics(
    env: NodeJS.ProcessEnv = process.env
  ): TuffHelperRuntimeDiagnosticsSnapshot {
    return createDisabledTuffHelperDiagnosticsSnapshot(env)
  }

  private readonly enabled: boolean
  private readonly env: NodeJS.ProcessEnv
  private readonly resolveDataDir: () => string
  private readonly binaryPath?: string
  private readonly socketPath?: string
  private readonly shutdownTimeoutMs: number
  private readonly providerDelegationTimeoutMs: number
  private readonly mirrorTimeoutMs: number
  private readonly clientOptions?: TuffHelperRuntimeOptions['clientOptions']
  private readonly createClientFn: (options: TuffHelperClientOptions) => TuffHelperClientLike
  private readonly registerBeforeQuit: (listener: () => void) => () => void
  private readonly logger: TuffHelperLogger
  private readonly now: () => number

  private client: TuffHelperClientLike | null = null
  private unregisterBeforeQuit: (() => void) | null = null
  private stopPromise: Promise<void> | null = null
  private disposed = false

  private delegatedCalls = 0
  private delegatedSuccesses = 0
  private fallbackCount = 0
  private mirroredBatches = 0
  private mirroredDeltas = 0
  private readonly mirroredSources = new Set<string>()
  private lastOperation: string | null = null
  private lastFallbackReason: string | null = null
  private lastFallbackAt: number | null = null
  private lastError: string | null = null
  private lastLatencyMs: number | null = null
  private lastReadyAt: number | null = null
  private lastStats: DaemonStatsResult | null = null

  constructor(options: TuffHelperRuntimeOptions = {}) {
    this.env = options.env ?? process.env
    this.enabled = options.enabled ?? isTuffHelperSearchDaemonEnabled(this.env)
    this.resolveDataDir =
      options.resolveDataDir ??
      (() => (options.dataDir?.trim() ? options.dataDir.trim() : resolveDefaultDataDir()))
    this.binaryPath = options.binaryPath
    this.socketPath = options.socketPath
    this.shutdownTimeoutMs = normalizePositiveMs(
      options.shutdownTimeoutMs,
      DEFAULT_RUNTIME_SHUTDOWN_TIMEOUT_MS
    )
    this.providerDelegationTimeoutMs = normalizePositiveMs(
      options.providerDelegationTimeoutMs,
      DEFAULT_PROVIDER_DELEGATION_TIMEOUT_MS
    )
    this.mirrorTimeoutMs = normalizePositiveMs(options.mirrorTimeoutMs, DEFAULT_MIRROR_TIMEOUT_MS)
    this.clientOptions = options.clientOptions
    this.createClientFn = options.createClient ?? ((opts) => new TuffHelperClient(opts))
    this.registerBeforeQuit = options.registerBeforeQuit ?? defaultRegisterBeforeQuit
    this.logger = options.logger ?? defaultRuntimeLogger()
    this.now = options.now ?? (() => Date.now())
  }

  isEnabled(): boolean {
    return this.enabled && !this.disposed
  }

  isDisposed(): boolean {
    return this.disposed
  }

  shouldFallbackToInProcess(): boolean {
    if (!this.enabled || this.disposed) return true
    const client = this.ensureClient()
    return client.shouldFallbackToInProcess()
  }

  getClient(): TuffHelperClientLike | null {
    if (!this.enabled || this.disposed) return null
    return this.ensureClient()
  }

  resetBackoff(): void {
    this.client?.resetBackoff()
    this.lastError = null
  }

  /**
   * Lazily starts `tuff-helper search-daemon` if enabled and available.
   * Returns `null` (fail-closed) when disabled, stopped, unavailable, or degraded.
   */
  async ensureReady(signal?: AbortSignal): Promise<DaemonReadyBanner | null> {
    if (!this.enabled) {
      this.recordFallback('ensureReady', 'feature-flag-disabled')
      return null
    }
    if (this.disposed) {
      this.recordFallback('ensureReady', 'runtime-stopped')
      return null
    }

    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      const reason = this.resolveUnavailableReason(client)
      this.recordFallback('ensureReady', reason)
      return null
    }

    this.armBeforeQuitHook()
    const startedAt = this.now()
    try {
      const banner = await client.start(signal)
      this.lastReadyAt = this.now()
      this.lastLatencyMs = Math.max(0, this.lastReadyAt - startedAt)
      this.lastError = null
      return banner
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw error
      }
      const reason = formatErrorReason(error)
      this.recordFallback('ensureReady', reason, error)
      return null
    }
  }

  /**
   * Executes `helperFn` against `tuff-helper` when enabled and healthy, transparently falling back
   * to `fallbackFn` on disabled flag, missing binary, degraded crash budget, parity mismatch, or
   * runtime RPC error. Caller aborts are propagated rather than masked.
   */
  async runWithFallback<T>(
    operation: string,
    helperFn: (client: TuffHelperClientLike) => Promise<T>,
    fallbackFn: () => Promise<T> | T,
    options?: TuffHelperDelegationOptions<T>
  ): Promise<TuffHelperDelegationOutcome<T>> {
    this.lastOperation = operation

    if (!this.enabled) {
      this.recordFallback(operation, 'feature-flag-disabled')
      return {
        value: await fallbackFn(),
        executor: 'fallback',
        fallbackReason: 'feature-flag-disabled'
      }
    }

    if (this.disposed) {
      this.recordFallback(operation, 'runtime-stopped')
      return {
        value: await fallbackFn(),
        executor: 'fallback',
        fallbackReason: 'runtime-stopped'
      }
    }

    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      const reason = this.resolveUnavailableReason(client)
      this.recordFallback(operation, reason)
      return {
        value: await fallbackFn(),
        executor: 'fallback',
        fallbackReason: reason
      }
    }

    this.armBeforeQuitHook()
    this.delegatedCalls += 1
    const startedAt = this.now()

    try {
      const result = await helperFn(client)
      if (options?.validateResult && !options.validateResult(result)) {
        const reason = options.invalidResultReason ?? 'helper-parity-fallback'
        this.recordFallback(operation, reason)
        return {
          value: await fallbackFn(),
          executor: 'fallback',
          fallbackReason: reason
        }
      }
      this.delegatedSuccesses += 1
      this.lastLatencyMs = Math.max(0, this.now() - startedAt)
      this.lastError = null
      if (this.lastReadyAt === null && client.getState() === 'ready') {
        this.lastReadyAt = this.now()
      }
      return {
        value: result,
        executor: 'tuff-helper'
      }
    } catch (error) {
      if (isAbortError(error, options?.signal)) {
        throw error
      }
      const reason = formatErrorReason(error)
      this.recordFallback(operation, reason, error)
      return {
        value: await fallbackFn(),
        executor: 'fallback',
        fallbackReason: reason
      }
    }
  }

  searchFilesWithFallback(
    params: FileSearchParams,
    fallback: () => Promise<FileSearchResult> | FileSearchResult,
    options?: TuffHelperCallOptions & { requireIndexed?: boolean }
  ): Promise<TuffHelperDelegationOutcome<FileSearchResult>> {
    return this.runWithFallback(
      'file.search',
      (client) => client.searchFiles(params, options),
      fallback,
      {
        signal: options?.signal,
        validateResult:
          options?.requireIndexed === true ? (result) => result.totalIndexed > 0 : undefined,
        invalidResultReason: 'helper-file-index-empty'
      }
    )
  }

  searchCatalogWithFallback(
    params: CatalogSearchParams,
    fallback: () => Promise<CatalogSearchResult> | CatalogSearchResult,
    options?: TuffHelperCallOptions & { requireIndexed?: boolean }
  ): Promise<TuffHelperDelegationOutcome<CatalogSearchResult>> {
    return this.runWithFallback(
      'catalog.search',
      (client) => client.searchCatalog(params, options),
      fallback,
      {
        signal: options?.signal,
        validateResult:
          options?.requireIndexed === true ? (result) => result.totalIndexed > 0 : undefined,
        invalidResultReason: 'helper-catalog-index-empty'
      }
    )
  }

  searchContentWithFallback(
    params: ContentSearchParams,
    fallback: () => Promise<ContentSearchResult> | ContentSearchResult,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<ContentSearchResult>> {
    return this.runWithFallback(
      'content.search',
      (client) => client.searchContent(params, options),
      fallback,
      { signal: options?.signal }
    )
  }

  searchVectorsWithFallback(
    params: VectorSearchParams,
    fallback: () => Promise<VectorSearchResult> | VectorSearchResult,
    options?: TuffHelperCallOptions & { requireIndexed?: boolean }
  ): Promise<TuffHelperDelegationOutcome<VectorSearchResult>> {
    return this.runWithFallback(
      'vector.search',
      (client) => client.searchVectors(params, options),
      fallback,
      {
        signal: options?.signal,
        validateResult:
          options?.requireIndexed === true ? (result) => result.totalScanned > 0 : undefined,
        invalidResultReason: 'helper-vector-index-empty'
      }
    )
  }

  indexRootsWithFallback<TFallback = FileIndexStats>(
    params: FileIndexRootsParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileIndexStats | TFallback>> {
    return this.runWithFallback<FileIndexStats | TFallback>(
      'file.indexRoots',
      async (client) => {
        const result = await client.indexRoots(params, options)
        if (result.activeCount > 0 || result.fileCount > 0) {
          this.mirroredSources.add(FILE_PROVIDER_ID)
        }
        return result
      },
      fallback,
      { signal: options?.signal }
    )
  }

  applyFileDeltaWithFallback<TFallback = FileIndexStats>(
    params: FileApplyDeltaParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileIndexStats | TFallback>> {
    return this.runWithFallback<FileIndexStats | TFallback>(
      'file.applyDelta',
      async (client) => {
        const result = await client.applyFileDelta(params, options)
        if (result.activeCount > 0 || (params.upserts?.length ?? 0) > 0) {
          this.mirroredSources.add(FILE_PROVIDER_ID)
        }
        return result
      },
      fallback,
      { signal: options?.signal }
    )
  }

  reconcileSubtreesWithFallback<TFallback = FileReconcileResult>(
    params: FileReconcileSubtreesParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileReconcileResult | TFallback>> {
    return this.runWithFallback<FileReconcileResult | TFallback>(
      'file.reconcileSubtrees',
      async (client) => {
        const result = await client.reconcileSubtrees(params, options)
        if (result.stats.activeCount > 0 || result.scannedCount > 0) {
          this.mirroredSources.add(FILE_PROVIDER_ID)
        }
        return result
      },
      fallback,
      { signal: options?.signal }
    )
  }

  upsertCatalogWithFallback<TFallback = CatalogMutationResult>(
    params: CatalogUpsertParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<CatalogMutationResult | TFallback>> {
    return this.runWithFallback<CatalogMutationResult | TFallback>(
      'catalog.upsert',
      async (client) => {
        const result = await client.upsertCatalog(params, options)
        for (const item of params.items) {
          if (item.source) this.mirroredSources.add(item.source)
        }
        return result
      },
      fallback,
      { signal: options?.signal }
    )
  }

  removeCatalogWithFallback<TFallback = CatalogMutationResult>(
    params: CatalogRemoveParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<CatalogMutationResult | TFallback>> {
    return this.runWithFallback<CatalogMutationResult | TFallback>(
      'catalog.remove',
      (client) => client.removeCatalog(params, options),
      fallback,
      { signal: options?.signal }
    )
  }

  /**
   * Best-effort index mirror hook called from `SearchIndexStoreAdapter.onBatchApplied`.
   * Pure synchronous no-op when disabled; never throws into the primary SQLite indexing pipeline.
   */
  async mirrorIndexedBatch(batch?: IndexedSourceRecordBatch): Promise<boolean> {
    if (!this.enabled || this.disposed || !batch || batch.records.length === 0) {
      return false
    }
    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      this.recordFallback('mirror.batch', this.resolveUnavailableReason(client))
      return false
    }

    this.armBeforeQuitHook()
    this.lastOperation = 'mirror.batch'
    const startedAt = this.now()
    try {
      if (batch.sourceId === FILE_PROVIDER_ID) {
        const upserts = batch.records
          .map(extractFileDeltaUpsert)
          .filter((entry): entry is DeltaEntry => entry !== null)
        if (upserts.length === 0) return false
        await client.applyFileDelta({ upserts }, { timeoutMs: this.mirrorTimeoutMs })
        this.mirroredSources.add(batch.sourceId)
      } else {
        const items = batch.records
          .map(extractCatalogItemInput)
          .filter((entry): entry is CatalogItemInput => entry !== null)
        if (items.length === 0) return false
        await client.upsertCatalog({ items }, { timeoutMs: this.mirrorTimeoutMs })
        this.mirroredSources.add(batch.sourceId)
      }
      this.mirroredBatches += 1
      this.lastLatencyMs = Math.max(0, this.now() - startedAt)
      this.lastError = null
      return true
    } catch (error) {
      this.recordFallback('mirror.batch', formatErrorReason(error), error)
      return false
    }
  }

  /**
   * Best-effort index mirror hook called from `SearchIndexStoreAdapter.onDeltaApplied`.
   * Pure synchronous no-op when disabled; never throws into the primary SQLite indexing pipeline.
   */
  async mirrorIndexedDelta(delta: IndexedSourceDelta): Promise<boolean> {
    if (!this.enabled || this.disposed) {
      return false
    }
    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      this.recordFallback('mirror.delta', this.resolveUnavailableReason(client))
      return false
    }

    this.armBeforeQuitHook()
    this.lastOperation = 'mirror.delta'
    const startedAt = this.now()
    try {
      if (delta.sourceId === FILE_PROVIDER_ID) {
        if (delta.action === 'delete') {
          const targetPath = delta.path ?? delta.record?.path ?? delta.stableKey
          if (!targetPath) return false
          await client.applyFileDelta(
            { removedPaths: [targetPath] },
            { timeoutMs: this.mirrorTimeoutMs }
          )
        } else {
          const upsert = delta.record ? extractFileDeltaUpsert(delta.record) : null
          if (!upsert) return false
          await client.applyFileDelta({ upserts: [upsert] }, { timeoutMs: this.mirrorTimeoutMs })
          this.mirroredSources.add(delta.sourceId)
        }
      } else if (delta.action === 'delete') {
        const id = delta.record?.recordId ?? delta.stableKey ?? delta.path
        if (!id) return false
        await client.removeCatalog(
          { ids: [id], source: delta.sourceId },
          { timeoutMs: this.mirrorTimeoutMs }
        )
      } else {
        const item = delta.record ? extractCatalogItemInput(delta.record) : null
        if (!item) return false
        await client.upsertCatalog({ items: [item] }, { timeoutMs: this.mirrorTimeoutMs })
        this.mirroredSources.add(delta.sourceId)
      }
      this.mirroredDeltas += 1
      this.lastLatencyMs = Math.max(0, this.now() - startedAt)
      this.lastError = null
      return true
    } catch (error) {
      this.recordFallback('mirror.delta', formatErrorReason(error), error)
      return false
    }
  }

  async mirrorClearSource(sourceId: string): Promise<boolean> {
    if (!this.enabled || this.disposed || !sourceId) {
      return false
    }
    this.mirroredSources.delete(sourceId)
    if (sourceId === FILE_PROVIDER_ID) {
      return true
    }
    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      return false
    }
    try {
      await client.removeCatalog({ source: sourceId }, { timeoutMs: this.mirrorTimeoutMs })
      return true
    } catch (error) {
      this.recordFallback('mirror.clearSource', formatErrorReason(error), error)
      return false
    }
  }

  /**
   * Wraps eligible search providers so plain-text queries exercise the `tuff-helper` RPC path
   * when `TUFF_HELPER_SEARCH_DAEMON_ENABLED=1` and the helper has mirrored data for that source,
   * while failing closed to the underlying Node/worker provider whenever disabled, unsynced,
   * unavailable, or degraded.
   *
   * Returns the original `providers` array reference untouched when disabled (zero overhead).
   */
  wrapProvidersForDelegation(
    providers: ISearchProvider<ProviderContext>[],
    query: TuffQuery
  ): ISearchProvider<ProviderContext>[] {
    if (!this.enabled || this.disposed || !isPlainTextQueryEligible(query)) {
      return providers
    }
    if (this.shouldFallbackToInProcess()) {
      return providers
    }

    const queryText = query.text.trim()
    let wrappedAny = false
    const wrapped = providers.map((provider) => {
      if (!this.mirroredSources.has(provider.id)) {
        return provider
      }
      const filterAware = provider as unknown as {
        hasSearchFilters?: (q: TuffQuery) => boolean
      }
      if (
        provider.id === FILE_PROVIDER_ID &&
        typeof filterAware.hasSearchFilters === 'function' &&
        filterAware.hasSearchFilters(query)
      ) {
        return provider
      }

      wrappedAny = true
      const delegatedProvider: ISearchProvider<ProviderContext> = {
        ...provider,
        onSearch: async (
          incomingQuery: TuffQuery,
          signal: AbortSignal
        ): Promise<TuffSearchResult> => {
          if (provider.id === FILE_PROVIDER_ID) {
            const outcome = await this.runWithFallback<TuffSearchResult>(
              'provider.file.search',
              async (client) => {
                const res = await client.searchFiles(
                  {
                    query: queryText,
                    limit: DEFAULT_PROVIDER_DELEGATION_LIMIT,
                    verifyExists: true
                  },
                  { timeoutMs: this.providerDelegationTimeoutMs, signal }
                )
                if (res.totalIndexed <= 0) {
                  throw new TuffHelperError(
                    'HELPER_UNAVAILABLE',
                    'helper file index is empty for provider delegation'
                  )
                }
                const items = res.items.map((match) => mapFileMatchToTuffItem(match, provider))
                return new TuffSearchResultBuilder(incomingQuery)
                  .setItems(items)
                  .setDuration(res.durationMs)
                  .build()
              },
              () => provider.onSearch(incomingQuery, signal),
              { signal }
            )
            return outcome.value
          }

          const outcome = await this.runWithFallback<TuffSearchResult>(
            `provider.${provider.id}.search`,
            async (client) => {
              const res = await client.searchCatalog(
                {
                  query: queryText,
                  limit: DEFAULT_PROVIDER_DELEGATION_LIMIT,
                  sources: [provider.id]
                },
                { timeoutMs: this.providerDelegationTimeoutMs, signal }
              )
              if (res.totalIndexed <= 0) {
                throw new TuffHelperError(
                  'HELPER_UNAVAILABLE',
                  'helper catalog index is empty for provider delegation'
                )
              }
              const items = res.items.map((match) => mapCatalogMatchToTuffItem(match, provider))
              return new TuffSearchResultBuilder(incomingQuery)
                .setItems(items)
                .setDuration(res.durationMs)
                .build()
            },
            () => provider.onSearch(incomingQuery, signal),
            { signal }
          )
          return outcome.value
        }
      }
      return delegatedProvider
    })

    return wrappedAny ? wrapped : providers
  }

  /**
   * Synchronous, non-blocking health and telemetry snapshot for CoreApp diagnostics.
   * Never spawns the helper process.
   */
  getDiagnosticsSnapshot(): TuffHelperRuntimeDiagnosticsSnapshot {
    if (!this.enabled) {
      const disabled = createDisabledTuffHelperDiagnosticsSnapshot(this.env)
      return {
        ...disabled,
        fallbackCount: this.fallbackCount,
        lastOperation: this.lastOperation,
        lastFallbackReason: this.lastFallbackReason,
        lastFallbackAt: this.lastFallbackAt
      }
    }

    const client = this.client
    const availability: TuffHelperAvailability = client
      ? client.getAvailability()
      : this.disposed
        ? { available: false, binaryPath: this.binaryPath ?? '', reason: 'runtime-stopped' }
        : this.probeAvailability()
    const rawState = client?.getState() ?? 'idle'
    const state: TuffHelperClientState = this.disposed
      ? 'stopped'
      : !availability.available && rawState === 'idle'
        ? 'unavailable'
        : rawState
    const crashStats: TuffHelperCrashStats = client?.getCrashStats?.(this.now()) ?? {
      crashesInWindow: 0,
      maxRestartAttempts: this.clientOptions?.maxRestartAttempts ?? 5,
      restartWindowMs: this.clientOptions?.restartWindowMs ?? 30_000,
      backoffUntilMs: 0,
      degraded: state === 'degraded'
    }

    return {
      enabled: this.enabled,
      available: availability.available,
      binaryPath: availability.binaryPath,
      availabilityReason: availability.available
        ? null
        : (availability.reason ?? 'helper-unavailable'),
      state,
      pid: client?.getChildPid() ?? null,
      socketPath: client?.getSocketPath() ?? this.socketPath ?? null,
      fallbackToInProcess: this.disposed
        ? true
        : client
          ? client.shouldFallbackToInProcess()
          : !availability.available,
      degraded: crashStats.degraded,
      crashesInWindow: crashStats.crashesInWindow,
      maxRestartAttempts: crashStats.maxRestartAttempts,
      backoffUntilMs: crashStats.backoffUntilMs,
      delegatedCalls: this.delegatedCalls,
      delegatedSuccesses: this.delegatedSuccesses,
      fallbackCount: this.fallbackCount,
      mirroredBatches: this.mirroredBatches,
      mirroredDeltas: this.mirroredDeltas,
      mirroredSources: Array.from(this.mirroredSources).sort(),
      lastOperation: this.lastOperation,
      lastFallbackReason: this.lastFallbackReason,
      lastFallbackAt: this.lastFallbackAt,
      lastError: this.lastError ?? client?.getLastFailureReason() ?? null,
      lastLatencyMs: this.lastLatencyMs,
      lastReadyAt: this.lastReadyAt,
      lastStats: this.lastStats
    }
  }

  /**
   * Active health probe (`ping` + `stats`) for diagnostics panels/CLIs.
   * Fail-closed: returns `{ healthy: false }` rather than throwing when unavailable.
   */
  async probeHealth(options?: TuffHelperCallOptions): Promise<TuffHelperHealthProbeResult> {
    if (!this.enabled || this.disposed) {
      return {
        healthy: false,
        ping: null,
        stats: null,
        diagnostics: this.getDiagnosticsSnapshot()
      }
    }

    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      return {
        healthy: false,
        ping: null,
        stats: null,
        diagnostics: this.getDiagnosticsSnapshot()
      }
    }

    this.armBeforeQuitHook()
    const startedAt = this.now()
    try {
      const [ping, stats] = await Promise.all([client.ping(options), client.stats(options)])
      this.lastStats = stats
      this.lastReadyAt = this.lastReadyAt ?? this.now()
      this.lastLatencyMs = Math.max(0, this.now() - startedAt)
      this.lastError = null
      return {
        healthy: ping.pong === true,
        ping,
        stats,
        diagnostics: this.getDiagnosticsSnapshot()
      }
    } catch (error) {
      if (isAbortError(error, options?.signal)) {
        throw error
      }
      this.recordFallback('probeHealth', formatErrorReason(error), error)
      return {
        healthy: false,
        ping: null,
        stats: null,
        diagnostics: this.getDiagnosticsSnapshot()
      }
    }
  }

  /**
   * Gracefully shuts down `TuffHelperClient` within `shutdownTimeoutMs`, disarms `before-quit`,
   * and guarantees idempotency with zero unhandled rejections or orphan processes.
   */
  async stop(): Promise<void> {
    if (this.stopPromise) {
      return await this.stopPromise
    }
    this.disposed = true
    this.disarmBeforeQuitHook()

    const client = this.client
    if (!client) {
      return
    }

    const stopping = (async () => {
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        await Promise.race([
          client.stop().catch((error) => {
            this.logger.warn?.('TuffHelperClient stop failed during runtime shutdown', {
              error: formatErrorReason(error)
            })
          }),
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              timer = null
              this.logger.warn?.('TuffHelperRuntime shutdown exceeded bounded timeout', {
                timeoutMs: this.shutdownTimeoutMs
              })
              resolve()
            }, this.shutdownTimeoutMs)
            timer.unref?.()
          })
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    })()

    this.stopPromise = stopping
    try {
      await stopping
    } finally {
      if (this.stopPromise === stopping) {
        this.stopPromise = null
      }
    }
  }

  async destroy(): Promise<void> {
    await this.stop()
  }

  private ensureClient(): TuffHelperClientLike {
    if (this.client) return this.client
    const dataDir = this.resolveDataDir()
    const clientShutdownTimeoutMs =
      this.clientOptions?.shutdownTimeoutMs ??
      Math.max(100, Math.floor(this.shutdownTimeoutMs * 0.8))
    this.client = this.createClientFn({
      ...this.clientOptions,
      dataDir,
      ...(this.binaryPath !== undefined ? { binaryPath: this.binaryPath } : {}),
      ...(this.socketPath !== undefined ? { socketPath: this.socketPath } : {}),
      shutdownTimeoutMs: clientShutdownTimeoutMs,
      env: this.env,
      logger: this.logger
    })
    return this.client
  }

  private probeAvailability(): TuffHelperAvailability {
    try {
      const probeClient = this.ensureClient()
      return probeClient.getAvailability()
    } catch (error) {
      return {
        available: false,
        binaryPath: this.binaryPath ?? '',
        reason: formatErrorReason(error)
      }
    }
  }

  private resolveUnavailableReason(client: TuffHelperClientLike): string {
    const state = client.getState()
    if (state === 'degraded') {
      return client.getLastFailureReason()
        ? `crash-budget-exhausted:${client.getLastFailureReason()}`
        : 'crash-budget-exhausted'
    }
    const availability = client.getAvailability()
    if (!availability.available) {
      return availability.reason ?? 'helper-unavailable'
    }
    return client.getLastFailureReason() ?? `helper-state-${state}`
  }

  private recordFallback(operation: string, reason: string, error?: unknown): void {
    this.fallbackCount += 1
    this.lastOperation = operation
    this.lastFallbackReason = reason
    this.lastFallbackAt = this.now()
    if (error !== undefined) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.logger.warn?.(`Falling back to in-process search path for ${operation}`, {
        reason,
        error: this.lastError
      })
    }
  }

  private armBeforeQuitHook(): void {
    if (this.unregisterBeforeQuit || this.disposed) return
    this.unregisterBeforeQuit = this.registerBeforeQuit(() => {
      void this.stop()
    })
  }

  private disarmBeforeQuitHook(): void {
    if (!this.unregisterBeforeQuit) return
    const unregister = this.unregisterBeforeQuit
    this.unregisterBeforeQuit = null
    unregister()
  }
}

export function createSearchCoreHelperRuntime(
  searchDatabasePath?: string,
  options: Omit<TuffHelperRuntimeOptions, 'resolveDataDir'> = {}
): TuffHelperRuntime {
  return new TuffHelperRuntime({
    ...options,
    resolveDataDir: () => resolveDefaultDataDir(searchDatabasePath)
  })
}

export function getTuffHelperDiagnosticsOrDisabled(
  runtime: TuffHelperRuntime | null,
  env: NodeJS.ProcessEnv = process.env
): TuffHelperRuntimeDiagnosticsSnapshot {
  return runtime
    ? runtime.getDiagnosticsSnapshot()
    : createDisabledTuffHelperDiagnosticsSnapshot(env)
}
