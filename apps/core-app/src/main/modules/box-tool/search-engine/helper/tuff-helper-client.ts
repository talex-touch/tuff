import { Buffer } from 'node:buffer'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  encodeRpcFrame,
  parseDaemonReadyLine,
  RpcFrameDecoder,
  TUFF_HELPER_DEFAULT_MAX_FRAME_BYTES,
  TuffHelperError,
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
  type EmbeddingConfigureParams,
  type EmbeddingEmbedParams,
  type EmbeddingEmbedResult,
  type EmbeddingStatus,
  type FileApplyDeltaParams,
  type FileIndexRootsParams,
  type FileIndexStats,
  type FileReconcileResult,
  type FileReconcileSubtreesParams,
  type FileSaveSnapshotResult,
  type FileSearchParams,
  type FileSearchResult,
  type FileSnapshotPathParams,
  type PingResult,
  type RpcResponseEnvelope,
  type TuffHelperRpcMethod,
  type TuffHelperRpcMethodMap,
  type VectorMutationResult,
  type VectorRemoveParams,
  type VectorSearchParams,
  type VectorSearchResult,
  type VectorUpsertParams
} from './tuff-helper-protocol'

const UNIX_SOCKET_MAX_BYTES = 96
const DEFAULT_START_TIMEOUT_MS = 5_000
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 450
const DEFAULT_MAX_RESTART_ATTEMPTS = 5
const DEFAULT_RESTART_BACKOFF_BASE_MS = 100
const DEFAULT_RESTART_BACKOFF_MAX_MS = 5_000
const DEFAULT_RESTART_WINDOW_MS = 30_000
const DEFAULT_WATCHDOG_MS = 500
const MAX_STDERR_BYTES = 4096

interface NativeLocatorModule {
  getTuffHelperStatus: (options?: {
    binaryPath?: string
    resourcesPath?: string
    env?: NodeJS.ProcessEnv
  }) => { available: boolean; binaryPath: string; reason?: string }
  buildTuffHelperSpawnArgs: (options: {
    socketPath: string
    dataDir: string
    parentPid?: number
    watchdogMs?: number
    watchStdin?: boolean
    maxFrameBytes?: number
  }) => string[]
  buildTuffHelperSpawnEnv: (baseEnv?: NodeJS.ProcessEnv) => Record<string, string>
}

export type TuffHelperClientState =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'backoff'
  | 'degraded'
  | 'stopping'
  | 'stopped'
  | 'unavailable'

export interface TuffHelperAvailability {
  available: boolean
  binaryPath: string
  reason?: string
}

export interface TuffHelperLogger {
  debug?: (message: string, meta?: Record<string, unknown>) => void
  info?: (message: string, meta?: Record<string, unknown>) => void
  warn?: (message: string, meta?: Record<string, unknown>) => void
  error?: (message: string, meta?: Record<string, unknown>) => void
}

export interface TuffHelperClientOptions {
  dataDir: string
  binaryPath?: string
  socketPath?: string
  parentPid?: number
  startTimeoutMs?: number
  defaultRequestTimeoutMs?: number
  shutdownTimeoutMs?: number
  maxRestartAttempts?: number
  restartBackoffBaseMs?: number
  restartBackoffMaxMs?: number
  restartWindowMs?: number
  watchdogMs?: number
  watchStdin?: boolean
  maxFrameBytes?: number
  env?: NodeJS.ProcessEnv
  logger?: TuffHelperLogger
}

export interface TuffHelperCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

interface ActiveInstance {
  readonly generation: number
  readonly child: ChildProcessWithoutNullStreams
  readonly socket: net.Socket
  readonly socketPath: string
  readonly banner: DaemonReadyBanner
  readonly decoder: RpcFrameDecoder
  readonly pending: Map<number, PendingRpc>
  closed: boolean
}

let cachedLocator: NativeLocatorModule | null | undefined

function isValidNativeLocator(mod: Partial<NativeLocatorModule>): mod is NativeLocatorModule {
  return (
    typeof mod.getTuffHelperStatus === 'function' &&
    typeof mod.buildTuffHelperSpawnArgs === 'function' &&
    typeof mod.buildTuffHelperSpawnEnv === 'function'
  )
}

function loadNativeLocator(): NativeLocatorModule | null {
  if (cachedLocator !== undefined) return cachedLocator
  const req = createRequire(import.meta.url)
  try {
    const mod = req('@talex-touch/tuff-native/tuff-helper') as Partial<NativeLocatorModule>
    if (isValidNativeLocator(mod)) {
      cachedLocator = mod
      return cachedLocator
    }
  } catch {
    // Package export not resolvable from current context.
  }
  try {
    const mod = req(
      '../../../../../../../../packages/tuff-native/tuff-helper.js'
    ) as Partial<NativeLocatorModule>
    if (isValidNativeLocator(mod)) {
      cachedLocator = mod
      return cachedLocator
    }
  } catch {
    // Monorepo source path not resolvable.
  }
  cachedLocator = null
  return null
}

function fallbackSanitizeEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const sanitized: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    if (key === 'ELECTRON_RUN_AS_NODE' || key === 'NODE_OPTIONS' || key.startsWith('DYLD_')) {
      continue
    }
    sanitized[key] = value
  }
  return sanitized
}

function fallbackBuildSpawnArgs(options: {
  socketPath: string
  dataDir: string
  parentPid: number
  watchdogMs: number
  watchStdin: boolean
  maxFrameBytes: number
}): string[] {
  const args = [
    'search-daemon',
    '--socket',
    options.socketPath,
    '--parent-pid',
    String(options.parentPid),
    '--data-dir',
    options.dataDir,
    '--watchdog-ms',
    String(options.watchdogMs),
    '--max-frame-bytes',
    String(options.maxFrameBytes)
  ]
  if (options.watchStdin) {
    args.push('--watch-stdin')
  }
  return args
}

function fallbackProbeBinary(binaryPath: string): TuffHelperAvailability {
  try {
    const stats = fs.lstatSync(binaryPath)
    if (!stats.isFile()) {
      return { available: false, binaryPath, reason: 'helper-not-regular-file' }
    }
    if (process.platform !== 'win32') {
      fs.accessSync(binaryPath, fs.constants.X_OK)
    }
    return { available: true, binaryPath }
  } catch (error) {
    return {
      available: false,
      binaryPath,
      reason: error instanceof Error ? error.message : 'helper-unavailable'
    }
  }
}

function resolveDefaultSocketPath(dataDir: string, instanceTag: string): string {
  const hash = createHash('sha256')
    .update(`${dataDir}\0${process.pid}\0${instanceTag}`)
    .digest('hex')
    .slice(0, 12)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\tuff-helper-${process.pid}-${hash}`
  }
  const preferred = path.join(dataDir, `tuff-helper-${process.pid}-${hash.slice(0, 6)}.sock`)
  if (Buffer.byteLength(preferred, 'utf8') <= UNIX_SOCKET_MAX_BYTES) {
    return preferred
  }
  return path.join(os.tmpdir(), `tuff-h-${process.pid}-${hash}.sock`)
}

function cleanupUnixSocket(socketPath: string): void {
  if (process.platform === 'win32') return
  try {
    const stats = fs.lstatSync(socketPath)
    if (stats.isSocket()) {
      fs.unlinkSync(socketPath)
    }
  } catch {
    // Already removed or never created.
  }
}

/**
 * Electron main-process supervisor and framed-RPC client for the out-of-process `tuff-helper`
 * Rust search daemon.
 *
 * Security & TCC design:
 * - Spawns `tuff-helper search-daemon` directly as a non-detached child of Electron (`Tuff.app`)
 *   so macOS TCC attributes file access to `Tuff.app` as the single Responsible Process.
 * - Strips `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, and all `DYLD_*` env variables.
 * - Fails closed when binary is missing, disabled, or restart budget is exhausted so callers
 *   seamlessly fall back to in-process N-API/SQLite search.
 */
export class TuffHelperClient {
  private readonly options: Required<
    Pick<
      TuffHelperClientOptions,
      | 'dataDir'
      | 'parentPid'
      | 'startTimeoutMs'
      | 'defaultRequestTimeoutMs'
      | 'shutdownTimeoutMs'
      | 'maxRestartAttempts'
      | 'restartBackoffBaseMs'
      | 'restartBackoffMaxMs'
      | 'restartWindowMs'
      | 'watchdogMs'
      | 'watchStdin'
      | 'maxFrameBytes'
    >
  > & {
    binaryPath?: string
    socketPath?: string
    env: NodeJS.ProcessEnv
    logger?: TuffHelperLogger
  }

  private readonly instanceTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  private state: TuffHelperClientState = 'idle'
  private generation = 0
  private nextRequestId = 1
  private active: ActiveInstance | null = null
  private startingChild: ChildProcessWithoutNullStreams | null = null
  private startingPromise: Promise<ActiveInstance> | null = null
  private stoppingPromise: Promise<void> | null = null
  private crashTimestamps: number[] = []
  private backoffUntilMs = 0
  private lastFailureReason: string | null = null
  private disposed = false

  constructor(options: TuffHelperClientOptions) {
    if (!options.dataDir || !options.dataDir.trim()) {
      throw new TuffHelperError(
        'HELPER_UNAVAILABLE',
        'TuffHelperClient requires a non-empty dataDir'
      )
    }
    this.options = {
      dataDir: options.dataDir,
      binaryPath: options.binaryPath,
      socketPath: options.socketPath,
      parentPid: options.parentPid ?? process.pid,
      startTimeoutMs: options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
      defaultRequestTimeoutMs: options.defaultRequestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      shutdownTimeoutMs: options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      maxRestartAttempts: options.maxRestartAttempts ?? DEFAULT_MAX_RESTART_ATTEMPTS,
      restartBackoffBaseMs: options.restartBackoffBaseMs ?? DEFAULT_RESTART_BACKOFF_BASE_MS,
      restartBackoffMaxMs: options.restartBackoffMaxMs ?? DEFAULT_RESTART_BACKOFF_MAX_MS,
      restartWindowMs: options.restartWindowMs ?? DEFAULT_RESTART_WINDOW_MS,
      watchdogMs: options.watchdogMs ?? DEFAULT_WATCHDOG_MS,
      watchStdin: options.watchStdin ?? true,
      maxFrameBytes: options.maxFrameBytes ?? TUFF_HELPER_DEFAULT_MAX_FRAME_BYTES,
      env: options.env ?? process.env,
      logger: options.logger
    }
  }

  getState(): TuffHelperClientState {
    return this.state
  }

  getChildPid(): number | null {
    return this.active && !this.active.closed ? (this.active.child.pid ?? null) : null
  }

  getSocketPath(): string | null {
    return this.active ? this.active.socketPath : (this.options.socketPath ?? null)
  }

  getLastFailureReason(): string | null {
    return this.lastFailureReason
  }

  getCrashStats(now = Date.now()): {
    crashesInWindow: number
    maxRestartAttempts: number
    restartWindowMs: number
    backoffUntilMs: number
    degraded: boolean
  } {
    const cutoff = now - this.options.restartWindowMs
    this.crashTimestamps = this.crashTimestamps.filter((ts) => ts > cutoff)
    return {
      crashesInWindow: this.crashTimestamps.length,
      maxRestartAttempts: this.options.maxRestartAttempts,
      restartWindowMs: this.options.restartWindowMs,
      backoffUntilMs: this.backoffUntilMs,
      degraded: this.state === 'degraded'
    }
  }

  /**
   * Fail-closed signal indicating whether callers should bypass `tuff-helper` and use
   * in-process N-API / SQLite fallback immediately.
   */
  shouldFallbackToInProcess(): boolean {
    if (this.disposed || this.state === 'degraded' || this.state === 'unavailable') {
      return true
    }
    if (
      this.active &&
      !this.active.closed &&
      !this.active.socket.destroyed &&
      this.state === 'ready'
    ) {
      return false
    }
    return !this.getAvailability().available
  }

  getAvailability(): TuffHelperAvailability {
    if (this.options.env.TUFF_DISABLE_HELPER === '1') {
      return {
        available: false,
        binaryPath: this.options.binaryPath ?? '',
        reason: 'disabled-by-env'
      }
    }
    const locator = loadNativeLocator()
    if (locator) {
      return locator.getTuffHelperStatus({
        binaryPath: this.options.binaryPath,
        env: this.options.env
      })
    }
    if (this.options.binaryPath) {
      return fallbackProbeBinary(this.options.binaryPath)
    }
    const envPath = this.options.env.TUFF_HELPER_PATH
    if (envPath && envPath.trim().length > 0) {
      return fallbackProbeBinary(envPath.trim())
    }
    return {
      available: false,
      binaryPath: '',
      reason: 'helper-locator-unavailable'
    }
  }

  /** Resets degraded backoff state so a subsequent `start()` / `call()` may retry spawning. */
  resetBackoff(): void {
    this.crashTimestamps = []
    this.backoffUntilMs = 0
    this.lastFailureReason = null
    if (this.state === 'degraded' || this.state === 'backoff') {
      this.state = 'idle'
    }
  }

  async start(signal?: AbortSignal): Promise<DaemonReadyBanner> {
    if (this.disposed) {
      throw new TuffHelperError('HELPER_STOPPED', 'TuffHelperClient has been stopped')
    }
    if (signal?.aborted) {
      throw new TuffHelperError('HELPER_ABORTED', 'Start aborted before launch')
    }
    const instance = await this.ensureConnected(signal)
    return instance.banner
  }

  async call<M extends TuffHelperRpcMethod>(
    method: M,
    params: TuffHelperRpcMethodMap[M]['params'],
    callOptions?: TuffHelperCallOptions
  ): Promise<TuffHelperRpcMethodMap[M]['result']> {
    const signal = callOptions?.signal
    if (signal?.aborted) {
      throw new TuffHelperError('HELPER_ABORTED', `RPC ${method} aborted before dispatch`)
    }
    if (this.disposed || this.state === 'stopping' || this.state === 'stopped') {
      throw new TuffHelperError('HELPER_STOPPED', `RPC ${method} rejected: client is stopped`)
    }

    const timeoutMs = resolvePositiveTimeout(
      callOptions?.timeoutMs,
      this.options.defaultRequestTimeoutMs
    )
    const deadlineMs = Date.now() + timeoutMs

    const instance = await this.ensureConnected(signal, deadlineMs)
    const remainingMs = Math.max(1, deadlineMs - Date.now())
    return (await this.sendOnInstance(
      instance,
      method,
      params ?? {},
      remainingMs,
      signal
    )) as TuffHelperRpcMethodMap[M]['result']
  }

  /** Gracefully stops the daemon (RPC shutdown -> SIGTERM -> SIGKILL) within `shutdownTimeoutMs`. */
  async stop(): Promise<void> {
    if (this.stoppingPromise) {
      return await this.stoppingPromise
    }
    this.disposed = true
    this.state = 'stopping'

    const stopping = this.performStop()
    this.stoppingPromise = stopping
    try {
      await stopping
    } finally {
      this.state = 'stopped'
      this.stoppingPromise = null
    }
  }

  // Typed convenience methods for every daemon command
  ping(options?: TuffHelperCallOptions): Promise<PingResult> {
    return this.call('ping', undefined, options)
  }

  stats(options?: TuffHelperCallOptions): Promise<DaemonStatsResult> {
    return this.call('stats', undefined, options)
  }

  searchFiles(
    params: FileSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<FileSearchResult> {
    return this.call('file.search', params, options)
  }

  indexRoots(
    params: FileIndexRootsParams,
    options?: TuffHelperCallOptions
  ): Promise<FileIndexStats> {
    return this.call('file.indexRoots', params, options)
  }

  applyFileDelta(
    params: FileApplyDeltaParams,
    options?: TuffHelperCallOptions
  ): Promise<FileIndexStats> {
    return this.call('file.applyDelta', params, options)
  }

  reconcileSubtrees(
    params: FileReconcileSubtreesParams,
    options?: TuffHelperCallOptions
  ): Promise<FileReconcileResult> {
    return this.call('file.reconcileSubtrees', params, options)
  }

  saveFileSnapshot(
    params: FileSnapshotPathParams,
    options?: TuffHelperCallOptions
  ): Promise<FileSaveSnapshotResult> {
    return this.call('file.saveSnapshot', params, options)
  }

  loadFileSnapshot(
    params: FileSnapshotPathParams,
    options?: TuffHelperCallOptions
  ): Promise<FileIndexStats> {
    return this.call('file.loadSnapshot', params, options)
  }

  upsertCatalog(
    params: CatalogUpsertParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogMutationResult> {
    return this.call('catalog.upsert', params, options)
  }

  removeCatalog(
    params: CatalogRemoveParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogMutationResult> {
    return this.call('catalog.remove', params, options)
  }

  searchCatalog(
    params: CatalogSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<CatalogSearchResult> {
    return this.call('catalog.search', params, options)
  }

  upsertVectors(
    params: VectorUpsertParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorMutationResult> {
    return this.call('vector.upsert', params, options)
  }

  removeVectors(
    params: VectorRemoveParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorMutationResult> {
    return this.call('vector.remove', params, options)
  }

  searchVectors(
    params: VectorSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<VectorSearchResult> {
    return this.call('vector.search', params, options)
  }

  ingestFileContent(
    params: ContentIngestFileParams,
    options?: TuffHelperCallOptions
  ): Promise<ContentIngestFileResult> {
    return this.call('content.ingestFile', params, options)
  }

  searchContent(
    params: ContentSearchParams,
    options?: TuffHelperCallOptions
  ): Promise<ContentSearchResult> {
    return this.call('content.search', params, options)
  }

  getEmbeddingStatus(options?: TuffHelperCallOptions): Promise<EmbeddingStatus> {
    return this.call('embedding.status', undefined, options)
  }

  configureEmbedding(
    params: EmbeddingConfigureParams,
    options?: TuffHelperCallOptions
  ): Promise<EmbeddingStatus> {
    return this.call('embedding.configure', params, options)
  }

  embedText(
    params: EmbeddingEmbedParams,
    options?: TuffHelperCallOptions
  ): Promise<EmbeddingEmbedResult> {
    return this.call('embedding.embed', params, options)
  }

  private async ensureConnected(
    signal?: AbortSignal,
    deadlineMs?: number
  ): Promise<ActiveInstance> {
    while (true) {
      if (this.active && !this.active.closed && !this.active.socket.destroyed) {
        return this.active
      }
      if (this.disposed) {
        throw new TuffHelperError('HELPER_STOPPED', 'TuffHelperClient is stopped')
      }
      if (this.state === 'degraded') {
        throw new TuffHelperError(
          'HELPER_UNAVAILABLE',
          `tuff-helper restart budget exhausted (${this.lastFailureReason ?? 'repeated crashes'})`
        )
      }
      if (this.startingPromise) {
        return await awaitWithSignalAndDeadline(this.startingPromise, signal, deadlineMs)
      }

      const availability = this.getAvailability()
      if (!availability.available) {
        this.state = 'unavailable'
        this.lastFailureReason = availability.reason ?? 'binary-unavailable'
        throw new TuffHelperError(
          'HELPER_UNAVAILABLE',
          `tuff-helper binary unavailable: ${this.lastFailureReason}`
        )
      }

      const now = Date.now()
      if (this.backoffUntilMs > now) {
        const waitMs = this.backoffUntilMs - now
        if (deadlineMs !== undefined && now + waitMs >= deadlineMs) {
          throw new TuffHelperError(
            'HELPER_UNAVAILABLE',
            `tuff-helper in restart backoff (${waitMs}ms remaining)`
          )
        }
        await waitCancellable(waitMs, signal)
        // Re-evaluate active/disposed/degraded/startingPromise/backoff after wakeup so
        // concurrent callers waking together never double-spawn or bypass maxRestartAttempts.
        continue
      }

      const starting = this.spawnAndConnect(availability.binaryPath)
      this.startingPromise = starting
      void starting.then(
        () => {
          if (this.startingPromise === starting) {
            this.startingPromise = null
          }
        },
        () => {
          if (this.startingPromise === starting) {
            this.startingPromise = null
          }
        }
      )

      return await awaitWithSignalAndDeadline(starting, signal, deadlineMs)
    }
  }

  private async spawnAndConnect(binaryPath: string): Promise<ActiveInstance> {
    const generation = ++this.generation
    this.state = 'starting'

    fs.mkdirSync(this.options.dataDir, { recursive: true })
    const socketPath =
      this.options.socketPath ??
      resolveDefaultSocketPath(this.options.dataDir, `${this.instanceTag}-g${generation}`)

    const locator = loadNativeLocator()
    const spawnArgs = locator
      ? locator.buildTuffHelperSpawnArgs({
          socketPath,
          dataDir: this.options.dataDir,
          parentPid: this.options.parentPid,
          watchdogMs: this.options.watchdogMs,
          watchStdin: this.options.watchStdin,
          maxFrameBytes: this.options.maxFrameBytes
        })
      : fallbackBuildSpawnArgs({
          socketPath,
          dataDir: this.options.dataDir,
          parentPid: this.options.parentPid,
          watchdogMs: this.options.watchdogMs,
          watchStdin: this.options.watchStdin,
          maxFrameBytes: this.options.maxFrameBytes
        })

    const spawnEnv = locator
      ? locator.buildTuffHelperSpawnEnv(this.options.env)
      : fallbackSanitizeEnv(this.options.env)

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(binaryPath, spawnArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: false,
        env: spawnEnv
      })
    } catch (error) {
      this.recordCrash(error instanceof Error ? error.message : 'spawn failed')
      throw new TuffHelperError(
        'HELPER_SPAWN_FAILED',
        error instanceof Error ? error.message : 'Failed to spawn tuff-helper',
        { cause: error }
      )
    }
    this.startingChild = child

    let stderrBuf = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (stderrBuf.length < MAX_STDERR_BYTES) {
        stderrBuf += chunk.slice(0, MAX_STDERR_BYTES - stderrBuf.length)
      }
    })

    let banner: DaemonReadyBanner
    try {
      banner = await waitForReadyBanner(child, this.options.startTimeoutMs, () => stderrBuf)
      child.stdout.resume()
    } catch (error) {
      if (this.startingChild === child) this.startingChild = null
      forceTerminateChild(child)
      cleanupUnixSocket(socketPath)
      if (!this.disposed && generation === this.generation) {
        this.recordCrash(error instanceof Error ? error.message : 'readiness failed')
      }
      throw error
    }

    if (this.disposed || generation !== this.generation) {
      if (this.startingChild === child) this.startingChild = null
      forceTerminateChild(child)
      cleanupUnixSocket(banner.socket)
      throw new TuffHelperError('HELPER_STOPPED', 'Client stopped before daemon connected')
    }

    let socket: net.Socket
    try {
      socket = await connectSocket(banner.socket, this.options.startTimeoutMs)
    } catch (error) {
      if (this.startingChild === child) this.startingChild = null
      forceTerminateChild(child)
      cleanupUnixSocket(banner.socket)
      if (!this.disposed && generation === this.generation) {
        this.recordCrash(error instanceof Error ? error.message : 'socket connect failed')
      }
      throw error
    }
    if (this.startingChild === child) this.startingChild = null

    if (
      this.disposed ||
      generation !== this.generation ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      socket.destroy()
      forceTerminateChild(child)
      cleanupUnixSocket(banner.socket)
      throw new TuffHelperError(
        this.disposed ? 'HELPER_STOPPED' : 'HELPER_EXITED',
        'Client stopped or tuff-helper exited while connecting'
      )
    }

    const instance: ActiveInstance = {
      generation,
      child,
      socket,
      socketPath: banner.socket,
      banner,
      decoder: new RpcFrameDecoder(this.options.maxFrameBytes),
      pending: new Map(),
      closed: false
    }

    this.attachInstanceListeners(instance, () => stderrBuf)
    this.active = instance
    this.state = 'ready'
    this.lastFailureReason = null
    this.options.logger?.info?.('tuff-helper daemon ready', {
      pid: banner.pid,
      socket: banner.socket,
      backend: banner.backend
    })

    return instance
  }

  private attachInstanceListeners(instance: ActiveInstance, getStderr: () => string): void {
    instance.socket.on('data', (chunk: Buffer) => {
      if (instance.closed) return
      let frames: RpcResponseEnvelope[]
      try {
        frames = instance.decoder.push(chunk)
      } catch (error) {
        const helperErr =
          error instanceof TuffHelperError
            ? error
            : new TuffHelperError('HELPER_PROTOCOL_ERROR', 'Frame decode failure', { cause: error })
        this.handleInstanceFailure(instance, helperErr, true)
        return
      }
      for (const frame of frames) {
        const pending = instance.pending.get(frame.id)
        if (!pending) continue
        instance.pending.delete(frame.id)
        pending.cleanup()
        if (frame.ok) {
          pending.resolve(frame.result)
        } else {
          pending.reject(
            new TuffHelperError(
              'HELPER_RPC_ERROR',
              frame.error?.message ?? 'tuff-helper RPC error',
              { remoteCode: frame.error?.code }
            )
          )
        }
      }
    })

    instance.socket.on('error', (error) => {
      this.handleInstanceFailure(
        instance,
        new TuffHelperError('HELPER_EXITED', `tuff-helper socket error: ${error.message}`, {
          cause: error
        }),
        true
      )
    })

    instance.socket.on('close', () => {
      if (!instance.closed) {
        this.handleInstanceFailure(
          instance,
          new TuffHelperError('HELPER_EXITED', 'tuff-helper IPC socket closed unexpectedly'),
          true
        )
      }
    })

    instance.child.once('error', (error) => {
      this.handleInstanceFailure(
        instance,
        new TuffHelperError('HELPER_EXITED', `tuff-helper process error: ${error.message}`, {
          cause: error
        }),
        false
      )
    })

    instance.child.once('exit', (code, signalName) => {
      const detail = getStderr().trim()
      const suffix = detail ? `: ${detail}` : ''
      this.handleInstanceFailure(
        instance,
        new TuffHelperError(
          'HELPER_EXITED',
          `tuff-helper exited unexpectedly (${code ?? signalName ?? 'unknown'})${suffix}`
        ),
        false
      )
    })
  }

  private handleInstanceFailure(
    instance: ActiveInstance,
    error: TuffHelperError,
    killChild: boolean
  ): void {
    if (instance.closed) return
    instance.closed = true

    if (this.active === instance) {
      this.active = null
    }

    try {
      instance.socket.destroy()
    } catch {
      // Ignore socket teardown errors.
    }
    if (killChild) {
      forceTerminateChild(instance.child)
    }

    for (const [id, pending] of instance.pending) {
      instance.pending.delete(id)
      pending.cleanup()
      pending.reject(error)
    }

    if (this.disposed || this.state === 'stopping' || this.state === 'stopped') {
      return
    }
    if (instance.generation !== this.generation) {
      return
    }

    cleanupUnixSocket(instance.socketPath)
    this.recordCrash(error.message)
    this.options.logger?.warn?.('tuff-helper instance crashed', {
      generation: instance.generation,
      state: this.state,
      reason: error.message
    })
  }

  private recordCrash(reason: string): void {
    const now = Date.now()
    this.lastFailureReason = reason
    this.crashTimestamps = this.crashTimestamps.filter(
      (ts) => now - ts <= this.options.restartWindowMs
    )
    this.crashTimestamps.push(now)

    if (this.crashTimestamps.length >= this.options.maxRestartAttempts) {
      this.state = 'degraded'
      this.backoffUntilMs = Number.POSITIVE_INFINITY
      return
    }

    const attempt = this.crashTimestamps.length
    const delay =
      this.options.restartBackoffBaseMs <= 0
        ? 0
        : Math.min(
            this.options.restartBackoffMaxMs,
            this.options.restartBackoffBaseMs * 2 ** Math.min(attempt - 1, 10)
          )
    this.backoffUntilMs = delay > 0 ? now + delay : 0
    this.state = delay > 0 ? 'backoff' : 'idle'
  }

  private sendOnInstance(
    instance: ActiveInstance,
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (instance.closed || instance.socket.destroyed) {
      return Promise.reject(
        new TuffHelperError('HELPER_EXITED', `Cannot send ${method}: helper connection closed`)
      )
    }
    if (signal?.aborted) {
      return Promise.reject(new TuffHelperError('HELPER_ABORTED', `RPC ${method} aborted`))
    }

    const id = this.nextRequestId++
    let frame: Buffer
    try {
      frame = encodeRpcFrame({ id, method, params }, this.options.maxFrameBytes)
    } catch (error) {
      return Promise.reject(error)
    }

    return new Promise((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        signal?.removeEventListener('abort', onAbort)
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        instance.pending.delete(id)
        cleanup()
        reject(new TuffHelperError('HELPER_ABORTED', `RPC ${method} was aborted`))
      }

      timer = setTimeout(() => {
        if (settled) return
        settled = true
        instance.pending.delete(id)
        cleanup()
        reject(
          new TuffHelperError('HELPER_TIMEOUT', `RPC ${method} timed out after ${timeoutMs}ms`)
        )
      }, timeoutMs)
      timer.unref?.()

      signal?.addEventListener('abort', onAbort, { once: true })

      instance.pending.set(id, {
        resolve: (value) => {
          if (settled) return
          settled = true
          resolve(value)
        },
        reject: (err) => {
          if (settled) return
          settled = true
          reject(err)
        },
        cleanup
      })

      instance.socket.write(frame, (writeErr) => {
        if (!writeErr || settled) return
        settled = true
        instance.pending.delete(id)
        cleanup()
        reject(
          new TuffHelperError(
            'HELPER_EXITED',
            `Failed to write RPC ${method}: ${writeErr.message}`,
            {
              cause: writeErr
            }
          )
        )
      })
    })
  }

  private async performStop(): Promise<void> {
    const budgetMs = Math.max(50, this.options.shutdownTimeoutMs)
    const startedAt = Date.now()

    if (this.startingChild) {
      forceTerminateChild(this.startingChild)
      this.startingChild = null
    }
    if (this.startingPromise) {
      await raceWithTimeout(
        this.startingPromise.then(
          () => undefined,
          () => undefined
        ),
        Math.min(150, budgetMs)
      )
    }

    const instance = this.active
    this.active = null
    if (!instance) {
      if (this.options.socketPath) {
        cleanupUnixSocket(this.options.socketPath)
      }
      return
    }

    const exitPromise = waitForChildExit(instance.child)
    const gracefulRpcTimeout = Math.min(200, Math.max(30, Math.floor(budgetMs * 0.45)))

    if (!instance.closed && !instance.socket.destroyed) {
      try {
        await this.sendOnInstance(instance, 'shutdown', {}, gracefulRpcTimeout)
      } catch {
        // Proceed with signal escalation below.
      }
    }

    instance.closed = true
    for (const [id, pending] of instance.pending) {
      instance.pending.delete(id)
      pending.cleanup()
      pending.reject(new TuffHelperError('HELPER_STOPPED', 'TuffHelperClient stopped'))
    }

    try {
      instance.socket.end()
      instance.socket.destroy()
    } catch {
      // Ignore socket close errors.
    }
    try {
      instance.child.stdin.end()
    } catch {
      // Ignore stdin close errors.
    }

    const remainingAfterRpc = Math.max(10, budgetMs - (Date.now() - startedAt))
    if (instance.child.exitCode === null && instance.child.signalCode === null) {
      const termWindow = Math.max(10, Math.floor(remainingAfterRpc * 0.6))
      const exitedGracefully = await raceWithTimeout(exitPromise, termWindow)
      if (
        !exitedGracefully &&
        instance.child.exitCode === null &&
        instance.child.signalCode === null
      ) {
        try {
          instance.child.kill('SIGTERM')
        } catch {
          // Ignore ESRCH.
        }
        const killWindow = Math.max(10, budgetMs - (Date.now() - startedAt))
        const exitedOnTerm = await raceWithTimeout(exitPromise, killWindow)
        if (
          !exitedOnTerm &&
          instance.child.exitCode === null &&
          instance.child.signalCode === null
        ) {
          forceTerminateChild(instance.child)
          await raceWithTimeout(exitPromise, 50)
        }
      }
    }

    cleanupUnixSocket(instance.socketPath)
  }
}

function resolvePositiveTimeout(override: number | undefined, fallback: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.floor(override)
  }
  return fallback
}

function waitForReadyBanner(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
  getStderr: () => string
): Promise<DaemonReadyBanner> {
  return new Promise((resolve, reject) => {
    let settled = false
    let stdoutBuf = ''

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout.removeListener('data', onData)
      child.removeListener('error', onError)
      child.removeListener('exit', onExit)
      fn()
    }

    const timer = setTimeout(() => {
      finish(() => {
        const stderr = getStderr().trim()
        reject(
          new TuffHelperError(
            'HELPER_START_TIMEOUT',
            `tuff-helper did not emit ready banner within ${timeoutMs}ms${stderr ? `: ${stderr}` : ''}`
          )
        )
      })
    }, timeoutMs)
    timer.unref?.()

    const onData = (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      if (stdoutBuf.length > 16 * 1024) {
        finish(() =>
          reject(
            new TuffHelperError(
              'HELPER_PROTOCOL_ERROR',
              'tuff-helper readiness stdout exceeded 16 KiB'
            )
          )
        )
        return
      }
      const nl = stdoutBuf.indexOf('\n')
      if (nl === -1) return
      const line = stdoutBuf.slice(0, nl)
      const parsed = parseDaemonReadyLine(line)
      if (!parsed) {
        finish(() =>
          reject(
            new TuffHelperError(
              'HELPER_PROTOCOL_ERROR',
              `tuff-helper emitted malformed ready banner: ${line.slice(0, 200)}`
            )
          )
        )
        return
      }
      finish(() => resolve(parsed))
    }

    const onError = (error: Error) => {
      finish(() =>
        reject(
          new TuffHelperError('HELPER_SPAWN_FAILED', `tuff-helper spawn error: ${error.message}`, {
            cause: error
          })
        )
      )
    }

    const onExit = (code: number | null, signalName: NodeJS.Signals | null) => {
      const stderr = getStderr().trim()
      finish(() =>
        reject(
          new TuffHelperError(
            'HELPER_SPAWN_FAILED',
            `tuff-helper exited before ready (${code ?? signalName ?? 'unknown'})${stderr ? `: ${stderr}` : ''}`
          )
        )
      )
    }

    child.stdout.on('data', onData)
    child.once('error', onError)
    child.once('exit', onExit)
  })
}

function connectSocket(socketPath: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = net.createConnection(socketPath)

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.removeListener('connect', onConnect)
      socket.removeListener('error', onError)
      fn()
    }

    const timer = setTimeout(() => {
      socket.destroy()
      finish(() =>
        reject(
          new TuffHelperError(
            'HELPER_START_TIMEOUT',
            `Timed out connecting to tuff-helper socket after ${timeoutMs}ms`
          )
        )
      )
    }, timeoutMs)
    timer.unref?.()

    const onConnect = () => {
      finish(() => resolve(socket))
    }

    const onError = (error: Error) => {
      socket.destroy()
      finish(() =>
        reject(
          new TuffHelperError(
            'HELPER_SPAWN_FAILED',
            `Failed to connect to tuff-helper socket: ${error.message}`,
            { cause: error }
          )
        )
      )
    }

    socket.once('connect', onConnect)
    socket.once('error', onError)
  })
}

function forceTerminateChild(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill('SIGKILL')
  } catch {
    // Process already exited.
  }
}

function waitForChildExit(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    child.once('exit', () => resolve())
  })
}

function raceWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
    void promise.then(() => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(true)
    })
  })
}

function waitCancellable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) {
    return Promise.reject(new TuffHelperError('HELPER_ABORTED', 'Backoff wait aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new TuffHelperError('HELPER_ABORTED', 'Backoff wait aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function awaitWithSignalAndDeadline<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  deadlineMs?: number
): Promise<T> {
  if (!signal && deadlineMs === undefined) return promise
  if (signal?.aborted) {
    return Promise.reject(new TuffHelperError('HELPER_ABORTED', 'Request aborted during startup'))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new TuffHelperError('HELPER_ABORTED', 'Request aborted during startup'))
    }

    if (deadlineMs !== undefined) {
      const remaining = Math.max(1, deadlineMs - Date.now())
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(new TuffHelperError('HELPER_TIMEOUT', 'Timed out waiting for tuff-helper startup'))
      }, remaining)
      timer.unref?.()
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}
