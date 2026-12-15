import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import * as electron from 'electron'
import type { ISearchProvider, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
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
const DEFAULT_MAX_PENDING_MIRROR_TASKS_PER_SOURCE = 32
const FILE_PROVIDER_ID = 'file-provider'

/**
 * Opt-in provider hydration contract for candidate-recall delegation.
 * Providers that do NOT implement authoritative hydration stay on their original search path so
 * filtering, actions, aliases, highlights, and ranking pipelines are never bypassed.
 */
export interface TuffHelperCandidateHydrator {
  hasSearchFilters?: (rawText: string) => boolean
  hydrateHelperFileCandidates?: (
    query: TuffQuery,
    candidates: FileSearchResult,
    signal: AbortSignal
  ) => Promise<TuffSearchResult | null>
  hydrateHelperCatalogCandidates?: (
    query: TuffQuery,
    candidates: CatalogSearchResult,
    signal: AbortSignal
  ) => Promise<TuffSearchResult | null>
}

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
  maxPendingMirrorTasksPerSource?: number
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
  mirrorOverflowCount: number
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

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const err = new Error(
    typeof signal?.reason === 'string' && signal.reason.length > 0
      ? signal.reason
      : 'The operation was aborted'
  )
  err.name = 'AbortError'
  return err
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

function isPlainTextQueryEligible(query: TuffQuery): boolean {
  const text = query.text?.trim()
  if (!text) return false
  if (Array.isArray(query.inputs) && query.inputs.some((input) => input.type !== 'text')) {
    return false
  }
  return true
}

function wrapProviderSearch(
  provider: ISearchProvider<ProviderContext>,
  onSearch: ISearchProvider<ProviderContext>['onSearch']
): ISearchProvider<ProviderContext> {
  return new Proxy(provider, {
    get(target, prop, _receiver) {
      if (prop === 'onSearch') return onSearch
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

interface SourceMirrorState {
  snapshotComplete: boolean
  daemonGeneration: number
  daemonPid: number | null
  enqueuedSeq: number
  acknowledgedSeq: number
  replacementEpoch: number
  dirty: boolean
  inReplacement: boolean
  mirroredFilePaths: Set<string>
}

interface MirrorDeltaPayload {
  kind: 'delta'
  sourceId: string
  fileUpserts: Map<string, DeltaEntry>
  fileRemovals: Set<string>
  catalogUpserts: Map<string, CatalogItemInput>
  catalogRemovals: Set<string>
}

interface MirrorBatchPayload {
  kind: 'batch'
  sourceId: string
  records: IndexedSourceRecord[]
}

interface MirrorClearPayload {
  kind: 'clear'
  sourceId: string
  epoch: number
}

interface MirrorSnapshotPayload {
  kind: 'snapshot'
  sourceId: string
  records: IndexedSourceRecord[]
  epoch: number
}

type MirrorTaskPayload =
  | MirrorDeltaPayload
  | MirrorBatchPayload
  | MirrorClearPayload
  | MirrorSnapshotPayload

interface QueuedMirrorTask {
  kind: 'mirror'
  seq: number
  payload: MirrorTaskPayload
  resolvers: Array<(ok: boolean) => void>
}

interface QueuedDirectTask {
  kind: 'direct'
  seq: number
  execute: () => Promise<void>
}

type QueuedSourceTask = QueuedMirrorTask | QueuedDirectTask

interface SourceMirrorQueue {
  pending: QueuedSourceTask[]
  draining: boolean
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
    mirrorOverflowCount: 0,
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
  private readonly maxPendingMirrorTasksPerSource: number
  private readonly clientOptions?: TuffHelperRuntimeOptions['clientOptions']
  private readonly createClientFn: (options: TuffHelperClientOptions) => TuffHelperClientLike
  private readonly registerBeforeQuit: (listener: () => void) => () => void
  private readonly logger: TuffHelperLogger
  private readonly now: () => number

  private client: TuffHelperClientLike | null = null
  private unregisterBeforeQuit: (() => void) | null = null
  private stopPromise: Promise<void> | null = null
  private disposed = false

  private daemonGeneration = 0
  private activeDaemonPid: number | null = null
  private delegatedCalls = 0
  private delegatedSuccesses = 0
  private fallbackCount = 0
  private mirroredBatches = 0
  private mirroredDeltas = 0
  private mirrorOverflowCount = 0
  private readonly sourceMirrorStates = new Map<string, SourceMirrorState>()
  private readonly sourceMirrorQueues = new Map<string, SourceMirrorQueue>()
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
    this.maxPendingMirrorTasksPerSource = normalizePositiveMs(
      options.maxPendingMirrorTasksPerSource,
      DEFAULT_MAX_PENDING_MIRROR_TASKS_PER_SOURCE
    )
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
    this.invalidateAllMirrorReadiness()
  }

  /**
   * Lazily starts `tuff-helper search-daemon` if enabled and available.
   * Returns `null` (fail-closed) when disabled, stopped, unavailable, or degraded.
   */
  async ensureReady(signal?: AbortSignal): Promise<DaemonReadyBanner | null> {
    if (signal?.aborted) {
      throw createAbortError(signal)
    }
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
      this.syncDaemonGeneration(client)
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
   * runtime RPC error. Caller aborts are propagated rather than masked, and `fallbackFn` is
   * invoked outside the helper catch boundary so a rejecting fallback never runs twice.
   */
  async runWithFallback<T>(
    operation: string,
    helperFn: (client: TuffHelperClientLike) => Promise<T>,
    fallbackFn: () => Promise<T> | T,
    options?: TuffHelperDelegationOptions<T>
  ): Promise<TuffHelperDelegationOutcome<T>> {
    this.lastOperation = operation

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }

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
    let fallbackReason: string | null = null

    try {
      const result = await helperFn(client)
      this.syncDaemonGeneration(client)
      if (options?.validateResult && !options.validateResult(result)) {
        fallbackReason = options.invalidResultReason ?? 'helper-parity-fallback'
        this.recordFallback(operation, fallbackReason)
      } else {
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
      }
    } catch (error) {
      if (isAbortError(error, options?.signal)) {
        throw error
      }
      this.syncDaemonGeneration(client)
      fallbackReason = formatErrorReason(error)
      this.recordFallback(operation, fallbackReason, error)
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    return {
      value: await fallbackFn(),
      executor: 'fallback',
      fallbackReason: fallbackReason ?? 'helper-fallback'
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

  async indexRootsWithFallback<TFallback = FileIndexStats>(
    params: FileIndexRootsParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileIndexStats | TFallback>> {
    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    const epoch = this.bumpReplacementEpoch(FILE_PROVIDER_ID, true)
    if (!this.enabled || this.disposed) {
      return await this.runWithFallback<FileIndexStats | TFallback>(
        'file.indexRoots',
        (client) => client.indexRoots(params, options),
        fallback,
        { signal: options?.signal }
      )
    }
    return await this.runSerializedAcrossSources([FILE_PROVIDER_ID], async () => {
      const state = this.getOrCreateSourceMirrorState(FILE_PROVIDER_ID)
      const genBefore = this.daemonGeneration
      try {
        const outcome = await this.runWithFallback<FileIndexStats | TFallback>(
          'file.indexRoots',
          async (client) => {
            const result = await client.indexRoots(params, options)
            this.syncDaemonGeneration(client)
            const restartedMidFlight = genBefore > 0 && this.daemonGeneration !== genBefore
            if (
              !restartedMidFlight &&
              state.replacementEpoch === epoch &&
              (result.activeCount > 0 || result.fileCount > 0)
            ) {
              this.markSourceSnapshotComplete(FILE_PROVIDER_ID, client)
            } else {
              this.invalidateSourceMirror(FILE_PROVIDER_ID)
            }
            return result
          },
          fallback,
          { signal: options?.signal }
        )
        if (outcome.executor !== 'tuff-helper') {
          this.invalidateSourceMirror(FILE_PROVIDER_ID)
        }
        return outcome
      } catch (error) {
        this.invalidateSourceMirror(FILE_PROVIDER_ID)
        throw error
      }
    })
  }

  async applyFileDeltaWithFallback<TFallback = FileIndexStats>(
    params: FileApplyDeltaParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileIndexStats | TFallback>> {
    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    if (!this.enabled || this.disposed) {
      this.invalidateSourceMirror(FILE_PROVIDER_ID)
      return await this.runWithFallback<FileIndexStats | TFallback>(
        'file.applyDelta',
        (client) => client.applyFileDelta(params, options),
        fallback,
        { signal: options?.signal }
      )
    }
    return await this.runSerializedAcrossSources([FILE_PROVIDER_ID], async () => {
      const state = this.getOrCreateSourceMirrorState(FILE_PROVIDER_ID)
      const genBefore = this.daemonGeneration
      try {
        const outcome = await this.runWithFallback<FileIndexStats | TFallback>(
          'file.applyDelta',
          async (client) => {
            try {
              const result = await client.applyFileDelta(params, options)
              this.syncDaemonGeneration(client)
              // Incremental deltas never establish snapshot completeness for a cold/dirty source.
              for (const entry of params.upserts ?? []) {
                state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
              }
              for (const removed of params.removedPaths ?? []) {
                state.mirroredFilePaths.delete(removed)
              }
              if (genBefore > 0 && this.daemonGeneration !== genBefore) {
                this.invalidateSourceMirror(FILE_PROVIDER_ID)
              }
              return result
            } catch (error) {
              // Defensively track attempted upserts so a subsequent clear removes any partial writes.
              for (const entry of params.upserts ?? []) {
                state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
              }
              throw error
            }
          },
          fallback,
          { signal: options?.signal }
        )
        if (outcome.executor !== 'tuff-helper') {
          this.invalidateSourceMirror(FILE_PROVIDER_ID)
        }
        return outcome
      } catch (error) {
        this.invalidateSourceMirror(FILE_PROVIDER_ID)
        throw error
      }
    })
  }

  async reconcileSubtreesWithFallback<TFallback = FileReconcileResult>(
    params: FileReconcileSubtreesParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<FileReconcileResult | TFallback>> {
    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    if (!this.enabled || this.disposed) {
      this.invalidateSourceMirror(FILE_PROVIDER_ID)
      return await this.runWithFallback<FileReconcileResult | TFallback>(
        'file.reconcileSubtrees',
        (client) => client.reconcileSubtrees(params, options),
        fallback,
        { signal: options?.signal }
      )
    }
    return await this.runSerializedAcrossSources([FILE_PROVIDER_ID], async () => {
      const state = this.getOrCreateSourceMirrorState(FILE_PROVIDER_ID)
      const genBefore = this.daemonGeneration
      try {
        const outcome = await this.runWithFallback<FileReconcileResult | TFallback>(
          'file.reconcileSubtrees',
          async (client) => {
            const result = await client.reconcileSubtrees(params, options)
            this.syncDaemonGeneration(client)
            for (const recentPath of result.newRecentFilePaths ?? []) {
              if (recentPath) state.mirroredFilePaths.add(recentPath)
            }
            if (genBefore > 0 && this.daemonGeneration !== genBefore) {
              this.invalidateSourceMirror(FILE_PROVIDER_ID)
            }
            return result
          },
          fallback,
          { signal: options?.signal }
        )
        if (outcome.executor !== 'tuff-helper') {
          this.invalidateSourceMirror(FILE_PROVIDER_ID)
        }
        return outcome
      } catch (error) {
        this.invalidateSourceMirror(FILE_PROVIDER_ID)
        throw error
      }
    })
  }

  async upsertCatalogWithFallback<TFallback = CatalogMutationResult>(
    params: CatalogUpsertParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<CatalogMutationResult | TFallback>> {
    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    const affectedSources = Array.from(
      new Set(
        params.items
          .map((item) => item.source)
          .filter((source): source is string => typeof source === 'string' && source.length > 0)
      )
    ).sort()
    const invalidateAffected = (): void => {
      for (const sourceId of affectedSources) {
        this.invalidateSourceMirror(sourceId)
      }
    }
    if (!this.enabled || this.disposed || affectedSources.length === 0) {
      invalidateAffected()
      return await this.runWithFallback<CatalogMutationResult | TFallback>(
        'catalog.upsert',
        (client) => client.upsertCatalog(params, options),
        fallback,
        { signal: options?.signal }
      )
    }
    return await this.runSerializedAcrossSources(affectedSources, async () => {
      const genBefore = this.daemonGeneration
      try {
        const outcome = await this.runWithFallback<CatalogMutationResult | TFallback>(
          'catalog.upsert',
          async (client) => {
            const result = await client.upsertCatalog(params, options)
            this.syncDaemonGeneration(client)
            // Incremental upserts never promote a partial catalog to snapshot-complete readiness.
            if (genBefore > 0 && this.daemonGeneration !== genBefore) {
              invalidateAffected()
            }
            return result
          },
          fallback,
          { signal: options?.signal }
        )
        if (outcome.executor !== 'tuff-helper') {
          invalidateAffected()
        }
        return outcome
      } catch (error) {
        invalidateAffected()
        throw error
      }
    })
  }

  async removeCatalogWithFallback<TFallback = CatalogMutationResult>(
    params: CatalogRemoveParams,
    fallback: () => Promise<TFallback> | TFallback,
    options?: TuffHelperCallOptions
  ): Promise<TuffHelperDelegationOutcome<CatalogMutationResult | TFallback>> {
    if (options?.signal?.aborted) {
      throw createAbortError(options.signal)
    }
    const affectedSources = params.source
      ? [params.source]
      : Array.from(this.sourceMirrorStates.keys())
          .filter((sourceId) => sourceId !== FILE_PROVIDER_ID)
          .sort()
    const isFullSourceRemoval = Boolean(params.source) && (!params.ids || params.ids.length === 0)
    if (isFullSourceRemoval && params.source) {
      this.bumpReplacementEpoch(params.source, true)
    }
    const invalidateAffected = (): void => {
      for (const sourceId of affectedSources) {
        this.invalidateSourceMirror(sourceId, isFullSourceRemoval)
      }
    }
    if (!this.enabled || this.disposed || affectedSources.length === 0) {
      invalidateAffected()
      return await this.runWithFallback<CatalogMutationResult | TFallback>(
        'catalog.remove',
        (client) => client.removeCatalog(params, options),
        fallback,
        { signal: options?.signal }
      )
    }
    return await this.runSerializedAcrossSources(affectedSources, async () => {
      const genBefore = this.daemonGeneration
      try {
        const outcome = await this.runWithFallback<CatalogMutationResult | TFallback>(
          'catalog.remove',
          async (client) => {
            const result = await client.removeCatalog(params, options)
            this.syncDaemonGeneration(client)
            if (isFullSourceRemoval || (genBefore > 0 && this.daemonGeneration !== genBefore)) {
              invalidateAffected()
            }
            return result
          },
          fallback,
          { signal: options?.signal }
        )
        if (outcome.executor !== 'tuff-helper') {
          invalidateAffected()
        }
        return outcome
      } catch (error) {
        invalidateAffected()
        throw error
      }
    })
  }

  /**
   * Publishes a complete authoritative snapshot for `sourceId` as ONE atomic serialized queue task
   * guarded by a monotonic `replacementEpoch`. Clearing prior entries and publishing the snapshot
   * cannot interleave with concurrent clears or summary-only replacements, and tracked paths are
   * retained until removal is acknowledged by the helper.
   */
  async mirrorFullSnapshot(sourceId: string, records: IndexedSourceRecord[]): Promise<boolean> {
    if (!this.enabled || this.disposed || !sourceId) {
      return false
    }
    const epoch = this.bumpReplacementEpoch(sourceId, true)
    return await this.enqueueMirrorTask(sourceId, {
      kind: 'snapshot',
      sourceId,
      records: [...records],
      epoch
    })
  }

  /**
   * Best-effort index mirror hook called from `SearchIndexStoreAdapter.onBatchApplied`.
   * Pure synchronous no-op when disabled; never throws into the primary SQLite indexing pipeline.
   * Incremental batches never promote a cold/dirty/replaced source to delegation-ready; summary-only
   * completion events without records bump `replacementEpoch` and invalidate the source until a
   * fresh full snapshot completes.
   */
  async mirrorIndexedBatch(
    batch?: IndexedSourceRecordBatch,
    fallbackSourceId?: string
  ): Promise<boolean> {
    if (!this.enabled || this.disposed) {
      return false
    }
    if (!batch || batch.records.length === 0) {
      const targetSourceId = batch?.sourceId ?? fallbackSourceId
      if (targetSourceId) {
        this.bumpReplacementEpoch(targetSourceId, true)
      }
      return false
    }
    return await this.enqueueMirrorTask(batch.sourceId, {
      kind: 'batch',
      sourceId: batch.sourceId,
      records: [...batch.records]
    })
  }

  /**
   * Best-effort index mirror hook called from `SearchIndexStoreAdapter.onDeltaApplied`.
   * Serialized & coalesced per source with bounded queue depth; never promotes a partial source
   * to delegation-ready.
   */
  async mirrorIndexedDelta(delta: IndexedSourceDelta): Promise<boolean> {
    if (!this.enabled || this.disposed || !delta.sourceId) {
      return false
    }
    const payload = this.buildDeltaPayload(delta)
    if (!payload) {
      return false
    }
    return await this.enqueueMirrorTask(delta.sourceId, payload)
  }

  /**
   * Invalidates delegation readiness synchronously (bumping `replacementEpoch`) and enqueues an
   * actual clear against the helper on the serialized per-source queue so stale entries are never
   * resurrected.
   */
  async mirrorClearSource(sourceId: string): Promise<boolean> {
    if (!this.enabled || this.disposed || !sourceId) {
      return false
    }
    const epoch = this.bumpReplacementEpoch(sourceId, true)
    return await this.enqueueMirrorTask(sourceId, { kind: 'clear', sourceId, epoch })
  }

  /**
   * Returns `true` only when `sourceId` has completed a full snapshot on the current live daemon
   * generation/PID with zero pending/failed/overflowed mirror mutations.
   */
  isSourceDelegationReady(sourceId: string): boolean {
    if (!this.enabled || this.disposed || !sourceId) return false
    const client = this.client
    if (!client || client.shouldFallbackToInProcess()) return false
    this.syncDaemonGeneration(client)
    const state = this.sourceMirrorStates.get(sourceId)
    if (!state) return false
    return (
      state.snapshotComplete &&
      !state.dirty &&
      !state.inReplacement &&
      state.daemonGeneration === this.daemonGeneration &&
      state.daemonPid !== null &&
      state.daemonPid === this.activeDaemonPid &&
      state.acknowledgedSeq === state.enqueuedSeq
    )
  }

  /**
   * Wraps eligible search providers so plain-text queries delegate candidate recall to
   * `tuff-helper` ONLY when:
   * 1. `TUFF_HELPER_SEARCH_DAEMON_ENABLED=1` and helper is healthy;
   * 2. `isSourceDelegationReady(provider.id)` holds (full snapshot on current daemon generation
   *    with drained mutation watermark); and
   * 3. The provider exposes an authoritative `hydrateHelperFileCandidates` or
   *    `hydrateHelperCatalogCandidates` hook so provider-specific filtering, actions, aliases,
   *    highlights, and ranking pipelines are NEVER bypassed.
   *
   * Wraps via `Proxy` so prototype methods (such as `isFastReady()`) remain intact.
   * Returns the original `providers` array reference untouched when nothing is wrapped.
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
      if (!this.isSourceDelegationReady(provider.id)) {
        return provider
      }
      const hydrator = provider as unknown as TuffHelperCandidateHydrator
      if (provider.id === FILE_PROVIDER_ID) {
        if (
          typeof hydrator.hasSearchFilters === 'function' &&
          hydrator.hasSearchFilters(query.text)
        ) {
          return provider
        }
        if (typeof hydrator.hydrateHelperFileCandidates !== 'function') {
          return provider
        }
        const hydrateFileCandidates = hydrator.hydrateHelperFileCandidates.bind(provider)
        wrappedAny = true
        return wrapProviderSearch(provider, async (incomingQuery, signal) => {
          if (!this.isSourceDelegationReady(provider.id)) {
            return await provider.onSearch(incomingQuery, signal)
          }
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
              const hydrated = await hydrateFileCandidates(incomingQuery, res, signal)
              if (!hydrated) {
                throw new TuffHelperError(
                  'HELPER_UNAVAILABLE',
                  'provider declined helper file candidate hydration'
                )
              }
              return hydrated
            },
            () => provider.onSearch(incomingQuery, signal),
            { signal }
          )
          return outcome.value
        })
      }

      if (typeof hydrator.hydrateHelperCatalogCandidates !== 'function') {
        return provider
      }
      const hydrateCatalogCandidates = hydrator.hydrateHelperCatalogCandidates.bind(provider)
      wrappedAny = true
      return wrapProviderSearch(provider, async (incomingQuery, signal) => {
        if (!this.isSourceDelegationReady(provider.id)) {
          return await provider.onSearch(incomingQuery, signal)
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
            const hydrated = await hydrateCatalogCandidates(incomingQuery, res, signal)
            if (!hydrated) {
              throw new TuffHelperError(
                'HELPER_UNAVAILABLE',
                'provider declined helper catalog candidate hydration'
              )
            }
            return hydrated
          },
          () => provider.onSearch(incomingQuery, signal),
          { signal }
        )
        return outcome.value
      })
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
      mirrorOverflowCount: this.mirrorOverflowCount,
      mirroredSources: Array.from(this.sourceMirrorStates.keys())
        .filter((sourceId) => this.isSourceDelegationReady(sourceId))
        .sort(),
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
    this.invalidateAllMirrorReadiness()
    for (const queue of this.sourceMirrorQueues.values()) {
      const remainingDirect: QueuedDirectTask[] = []
      for (const task of queue.pending.splice(0)) {
        if (task.kind === 'mirror') {
          for (const resolve of task.resolvers) resolve(false)
        } else {
          remainingDirect.push(task)
        }
      }
      if (remainingDirect.length > 0) {
        queue.pending.push(...remainingDirect)
      }
    }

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

  private getOrCreateSourceMirrorState(sourceId: string): SourceMirrorState {
    let state = this.sourceMirrorStates.get(sourceId)
    if (!state) {
      state = {
        snapshotComplete: false,
        daemonGeneration: -1,
        daemonPid: null,
        enqueuedSeq: 0,
        acknowledgedSeq: 0,
        replacementEpoch: 0,
        dirty: false,
        inReplacement: false,
        mirroredFilePaths: new Set<string>()
      }
      this.sourceMirrorStates.set(sourceId, state)
    }
    return state
  }

  private getOrCreateSourceMirrorQueue(sourceId: string): SourceMirrorQueue {
    let queue = this.sourceMirrorQueues.get(sourceId)
    if (!queue) {
      queue = { pending: [], draining: false }
      this.sourceMirrorQueues.set(sourceId, queue)
    }
    return queue
  }

  private bumpReplacementEpoch(sourceId: string, inReplacement = false): number {
    const state = this.getOrCreateSourceMirrorState(sourceId)
    state.replacementEpoch += 1
    this.invalidateSourceMirror(sourceId, inReplacement)
    return state.replacementEpoch
  }

  private syncDaemonGeneration(client: TuffHelperClientLike): void {
    const state = client.getState()
    const pid = client.getChildPid()
    if (state !== 'ready' || pid === null) {
      if (this.activeDaemonPid !== null) {
        this.daemonGeneration += 1
        this.activeDaemonPid = null
        this.invalidateAllMirrorReadiness()
      }
      return
    }
    if (this.activeDaemonPid !== null && this.activeDaemonPid !== pid) {
      this.daemonGeneration += 1
      this.activeDaemonPid = pid
      this.invalidateAllMirrorReadiness()
      return
    }
    if (this.activeDaemonPid === null) {
      this.daemonGeneration += 1
      this.activeDaemonPid = pid
    }
  }

  private invalidateAllMirrorReadiness(): void {
    for (const state of this.sourceMirrorStates.values()) {
      state.replacementEpoch += 1
      state.snapshotComplete = false
      state.daemonGeneration = -1
      state.daemonPid = null
      state.dirty = true
      // Keep `mirroredFilePaths` intact so a restarted daemon with persisted WAL/snapshot
      // still has prior entries removed on the next clear or full snapshot.
    }
  }

  private invalidateSourceMirror(sourceId: string, inReplacement = false): void {
    const state = this.getOrCreateSourceMirrorState(sourceId)
    state.snapshotComplete = false
    state.daemonGeneration = -1
    state.daemonPid = null
    state.dirty = true
    if (inReplacement) {
      state.inReplacement = true
    }
  }

  private markSourceSnapshotComplete(sourceId: string, client: TuffHelperClientLike): void {
    this.syncDaemonGeneration(client)
    if (this.activeDaemonPid === null) return
    const state = this.getOrCreateSourceMirrorState(sourceId)
    state.snapshotComplete = true
    state.dirty = false
    state.inReplacement = false
    state.daemonGeneration = this.daemonGeneration
    state.daemonPid = this.activeDaemonPid
  }

  private runSerializedAcrossSources<T>(sourceIds: string[], fn: () => Promise<T>): Promise<T> {
    const uniqueSorted = Array.from(new Set(sourceIds)).sort()
    if (uniqueSorted.length === 0) {
      return fn()
    }
    if (uniqueSorted.length === 1) {
      return this.enqueueDirectTask(uniqueSorted[0], fn)
    }

    // Reserve FIFO queue positions and bump watermarks synchronously across EVERY affected source
    // before yielding, so no newer mutation on any secondary source can sneak ahead while an
    // earlier source's queue is blocked.
    const reservations: Array<{ state: SourceMirrorState; seq: number }> = []
    const arrivedPromises: Promise<void>[] = []
    let releaseAll: () => void = () => {}
    const doneBarrier = new Promise<void>((resolve) => {
      releaseAll = resolve
    })

    for (const sourceId of uniqueSorted) {
      const state = this.getOrCreateSourceMirrorState(sourceId)
      const queue = this.getOrCreateSourceMirrorQueue(sourceId)
      const seq = ++state.enqueuedSeq
      reservations.push({ state, seq })

      let markArrived: () => void = () => {}
      const arrived = new Promise<void>((resolve) => {
        markArrived = resolve
      })
      arrivedPromises.push(arrived)

      const execute = async (): Promise<void> => {
        markArrived()
        await doneBarrier
      }
      queue.pending.push({ kind: 'direct', seq, execute })
      if (!queue.draining) {
        void this.drainMirrorQueue(sourceId, queue)
      }
    }

    return (async () => {
      await Promise.all(arrivedPromises)
      try {
        return await fn()
      } finally {
        for (const { state, seq } of reservations) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
        }
        releaseAll()
      }
    })()
  }

  private enqueueDirectTask<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
    const state = this.getOrCreateSourceMirrorState(sourceId)
    const queue = this.getOrCreateSourceMirrorQueue(sourceId)
    const seq = ++state.enqueuedSeq
    return new Promise<T>((resolve, reject) => {
      const execute = async (): Promise<void> => {
        let result: T
        try {
          result = await fn()
        } catch (error) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
          reject(error)
          return
        }
        state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
        resolve(result)
      }
      queue.pending.push({ kind: 'direct', seq, execute })
      if (!queue.draining) {
        void this.drainMirrorQueue(sourceId, queue)
      }
    })
  }

  private buildDeltaPayload(delta: IndexedSourceDelta): MirrorDeltaPayload | null {
    const payload: MirrorDeltaPayload = {
      kind: 'delta',
      sourceId: delta.sourceId,
      fileUpserts: new Map<string, DeltaEntry>(),
      fileRemovals: new Set<string>(),
      catalogUpserts: new Map<string, CatalogItemInput>(),
      catalogRemovals: new Set<string>()
    }
    if (delta.sourceId === FILE_PROVIDER_ID) {
      if (delta.action === 'delete') {
        const targetPath = delta.path ?? delta.record?.path ?? delta.stableKey
        if (!targetPath) return null
        payload.fileRemovals.add(targetPath)
        return payload
      }
      const upsert = delta.record ? extractFileDeltaUpsert(delta.record) : null
      if (!upsert) return null
      payload.fileUpserts.set(path.join(upsert.dir, upsert.name), upsert)
      return payload
    }
    if (delta.action === 'delete') {
      const id = delta.record?.recordId ?? delta.stableKey ?? delta.path
      if (!id) return null
      payload.catalogRemovals.add(id)
      return payload
    }
    const item = delta.record ? extractCatalogItemInput(delta.record) : null
    if (!item) return null
    payload.catalogUpserts.set(item.id, item)
    return payload
  }

  private coalesceDeltaInto(target: MirrorDeltaPayload, incoming: MirrorDeltaPayload): void {
    for (const [filePath, entry] of incoming.fileUpserts) {
      target.fileRemovals.delete(filePath)
      target.fileUpserts.set(filePath, entry)
    }
    for (const removedPath of incoming.fileRemovals) {
      target.fileUpserts.delete(removedPath)
      target.fileRemovals.add(removedPath)
    }
    for (const [id, item] of incoming.catalogUpserts) {
      target.catalogRemovals.delete(id)
      target.catalogUpserts.set(id, item)
    }
    for (const removedId of incoming.catalogRemovals) {
      target.catalogUpserts.delete(removedId)
      target.catalogRemovals.add(removedId)
    }
  }

  private enqueueMirrorTask(sourceId: string, payload: MirrorTaskPayload): Promise<boolean> {
    if (!this.enabled || this.disposed) {
      return Promise.resolve(false)
    }
    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      this.invalidateSourceMirror(sourceId)
      this.recordFallback(`mirror.${payload.kind}`, this.resolveUnavailableReason(client))
      return Promise.resolve(false)
    }

    const state = this.getOrCreateSourceMirrorState(sourceId)
    const queue = this.getOrCreateSourceMirrorQueue(sourceId)

    // Coalesce consecutive unstarted delta updates for the same source to bound queue depth.
    if (payload.kind === 'delta' && queue.pending.length > 0) {
      const tail = queue.pending[queue.pending.length - 1]
      if (tail && tail.kind === 'mirror' && tail.payload.kind === 'delta') {
        this.coalesceDeltaInto(tail.payload, payload)
        state.enqueuedSeq += 1
        tail.seq = state.enqueuedSeq
        return new Promise<boolean>((resolve) => {
          tail.resolvers.push(resolve)
        })
      }
    }

    const pendingMirrorCount = queue.pending.reduce(
      (count, task) => (task.kind === 'mirror' ? count + 1 : count),
      0
    )
    if (pendingMirrorCount >= this.maxPendingMirrorTasksPerSource) {
      this.mirrorOverflowCount += 1
      this.bumpReplacementEpoch(sourceId)
      this.recordFallback(`mirror.${payload.kind}`, 'mirror-queue-overflow')
      const preservedDirect: QueuedDirectTask[] = []
      for (const task of queue.pending.splice(0)) {
        if (task.kind === 'mirror') {
          for (const resolve of task.resolvers) resolve(false)
        } else {
          preservedDirect.push(task)
        }
      }
      if (preservedDirect.length > 0) {
        queue.pending.push(...preservedDirect)
      }
      return Promise.resolve(false)
    }

    const seq = ++state.enqueuedSeq
    return new Promise<boolean>((resolve) => {
      queue.pending.push({ kind: 'mirror', seq, payload, resolvers: [resolve] })
      if (!queue.draining) {
        void this.drainMirrorQueue(sourceId, queue)
      }
    })
  }

  private async drainMirrorQueue(sourceId: string, queue: SourceMirrorQueue): Promise<void> {
    if (queue.draining) return
    queue.draining = true
    try {
      while (queue.pending.length > 0) {
        const task = queue.pending.shift()!
        if (task.kind === 'direct') {
          await task.execute()
          continue
        }
        let ok = false
        try {
          ok = await this.executeMirrorTask(sourceId, task.payload, task.seq)
        } catch {
          ok = false
        }
        for (const resolve of task.resolvers) {
          resolve(ok)
        }
      }
    } finally {
      queue.draining = false
    }
  }

  private async clearSourceOnHelper(
    sourceId: string,
    client: TuffHelperClientLike,
    state: SourceMirrorState
  ): Promise<void> {
    if (sourceId === FILE_PROVIDER_ID) {
      const tracked = Array.from(state.mirroredFilePaths)
      if (tracked.length > 0) {
        // Retain tracked paths until removal is acknowledged so a failed clear never leaks stale entries.
        await client.applyFileDelta({ removedPaths: tracked }, { timeoutMs: this.mirrorTimeoutMs })
        for (const removed of tracked) {
          state.mirroredFilePaths.delete(removed)
        }
      }
      return
    }
    await client.removeCatalog({ source: sourceId }, { timeoutMs: this.mirrorTimeoutMs })
  }

  private async executeMirrorTask(
    sourceId: string,
    payload: MirrorTaskPayload,
    seq: number
  ): Promise<boolean> {
    const state = this.getOrCreateSourceMirrorState(sourceId)
    if (!this.enabled || this.disposed) {
      state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
      return false
    }
    const client = this.ensureClient()
    if (client.shouldFallbackToInProcess()) {
      this.invalidateSourceMirror(sourceId)
      state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
      this.recordFallback(`mirror.${payload.kind}`, this.resolveUnavailableReason(client))
      return false
    }

    this.armBeforeQuitHook()
    this.lastOperation = `mirror.${payload.kind}`
    const startedAt = this.now()
    const genBefore = this.daemonGeneration

    try {
      if (payload.kind === 'clear') {
        await this.clearSourceOnHelper(sourceId, client, state)
        this.syncDaemonGeneration(client)
        state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
        state.snapshotComplete = false
        state.inReplacement = true
        this.lastLatencyMs = Math.max(0, this.now() - startedAt)
        this.lastError = null
        return true
      }

      if (payload.kind === 'snapshot') {
        if (state.replacementEpoch !== payload.epoch) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
          return false
        }

        await this.clearSourceOnHelper(sourceId, client, state)
        this.syncDaemonGeneration(client)

        if (state.replacementEpoch !== payload.epoch) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
          this.invalidateSourceMirror(sourceId, true)
          return false
        }

        if (payload.records.length === 0) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
          state.snapshotComplete = false
          state.inReplacement = false
          this.lastLatencyMs = Math.max(0, this.now() - startedAt)
          this.lastError = null
          return true
        }

        if (sourceId === FILE_PROVIDER_ID) {
          const upserts = payload.records
            .map(extractFileDeltaUpsert)
            .filter((entry): entry is DeltaEntry => entry !== null)
          if (upserts.length === 0) {
            state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
            this.invalidateSourceMirror(sourceId)
            return false
          }
          try {
            await client.applyFileDelta({ upserts }, { timeoutMs: this.mirrorTimeoutMs })
          } finally {
            for (const entry of upserts) {
              state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
            }
          }
        } else {
          const items = payload.records
            .map(extractCatalogItemInput)
            .filter((entry): entry is CatalogItemInput => entry !== null)
          if (items.length === 0) {
            state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
            this.invalidateSourceMirror(sourceId)
            return false
          }
          await client.upsertCatalog({ items }, { timeoutMs: this.mirrorTimeoutMs })
        }

        this.syncDaemonGeneration(client)
        const restartedMidFlight = genBefore > 0 && this.daemonGeneration !== genBefore
        const superseded = state.replacementEpoch !== payload.epoch
        state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
        if (!restartedMidFlight && !superseded) {
          this.markSourceSnapshotComplete(sourceId, client)
        } else {
          this.invalidateSourceMirror(sourceId, superseded)
        }
        this.mirroredBatches += 1
        this.lastLatencyMs = Math.max(0, this.now() - startedAt)
        this.lastError = null
        return !restartedMidFlight && !superseded
      }

      if (payload.kind === 'batch') {
        if (sourceId === FILE_PROVIDER_ID) {
          const upserts = payload.records
            .map(extractFileDeltaUpsert)
            .filter((entry): entry is DeltaEntry => entry !== null)
          if (upserts.length === 0) {
            state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
            return false
          }
          try {
            await client.applyFileDelta({ upserts }, { timeoutMs: this.mirrorTimeoutMs })
          } finally {
            for (const entry of upserts) {
              state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
            }
          }
        } else {
          const items = payload.records
            .map(extractCatalogItemInput)
            .filter((entry): entry is CatalogItemInput => entry !== null)
          if (items.length === 0) {
            state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
            return false
          }
          await client.upsertCatalog({ items }, { timeoutMs: this.mirrorTimeoutMs })
        }
        this.syncDaemonGeneration(client)
        const restartedMidFlight = genBefore > 0 && this.daemonGeneration !== genBefore
        state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
        if (restartedMidFlight) {
          this.invalidateSourceMirror(sourceId)
        }
        this.mirroredBatches += 1
        this.lastLatencyMs = Math.max(0, this.now() - startedAt)
        this.lastError = null
        return !restartedMidFlight
      }

      // Delta payload (possibly coalesced).
      if (sourceId === FILE_PROVIDER_ID) {
        const upserts = Array.from(payload.fileUpserts.values())
        const removedPaths = Array.from(payload.fileRemovals)
        if (upserts.length === 0 && removedPaths.length === 0) {
          state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
          return false
        }
        try {
          await client.applyFileDelta(
            {
              ...(upserts.length > 0 ? { upserts } : {}),
              ...(removedPaths.length > 0 ? { removedPaths } : {})
            },
            { timeoutMs: this.mirrorTimeoutMs }
          )
          for (const entry of upserts) {
            state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
          }
          for (const removed of removedPaths) {
            state.mirroredFilePaths.delete(removed)
          }
        } catch (error) {
          for (const entry of upserts) {
            state.mirroredFilePaths.add(path.join(entry.dir, entry.name))
          }
          throw error
        }
      } else {
        const removedIds = Array.from(payload.catalogRemovals)
        if (removedIds.length > 0) {
          await client.removeCatalog(
            { ids: removedIds, source: sourceId },
            { timeoutMs: this.mirrorTimeoutMs }
          )
        }
        const items = Array.from(payload.catalogUpserts.values())
        if (items.length > 0) {
          await client.upsertCatalog({ items }, { timeoutMs: this.mirrorTimeoutMs })
        }
      }
      this.syncDaemonGeneration(client)
      const restartedMidFlight = genBefore > 0 && this.daemonGeneration !== genBefore
      state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
      if (restartedMidFlight) {
        this.invalidateSourceMirror(sourceId)
      }
      this.mirroredDeltas += 1
      this.lastLatencyMs = Math.max(0, this.now() - startedAt)
      this.lastError = null
      return !restartedMidFlight
    } catch (error) {
      this.syncDaemonGeneration(client)
      this.invalidateSourceMirror(sourceId)
      state.acknowledgedSeq = Math.max(state.acknowledgedSeq, seq)
      this.recordFallback(`mirror.${payload.kind}`, formatErrorReason(error), error)
      return false
    }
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
