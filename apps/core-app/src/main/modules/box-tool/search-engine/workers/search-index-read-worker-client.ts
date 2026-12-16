import type { SearchIndexReadExecutor } from '../search-index-service'
import type { SQL } from 'drizzle-orm'
import type {
  SearchIndexReadWorkerQueryMessage,
  SearchIndexReadWorkerSemanticMessage,
  SearchIndexSemanticMatch,
  SearchIndexReadWorkerResponse
} from './search-index-read-worker-types'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { deserializeSearchIndexWorkerError } from './search-index-worker-error'
import { trackWorkerThread } from '../../../../core/worker-thread-registry'
import { createLogger } from '../../../../utils/logger'
import {
  SEARCH_KERNEL_ERROR_CODES,
  SEARCH_KERNEL_TASKS,
  SearchKernelClientError,
  getSharedSearchKernelClient,
  isSearchKernelUtilityProcessEnabled,
  type SearchKernelClient,
  type SearchKernelReaderResult
} from '../kernel'

const DEFAULT_QUERY_TIMEOUT_MS = 15_000
const DEFAULT_MAX_QUEUE_DEPTH = 64
const READER_CANCEL_TIMEOUT_MS = 2_000
const READER_RETIRE_TIMEOUT_MS = 3_000
/** The lane every reader belonged to before fast providers got their own; keeps old log shapes. */
const DEFAULT_LANE = 'deferred'
/**
 * The deferred lane runs heavy content-FTS5 queries that can take 500–2000ms inside synchronous
 * native SQLite. Keeping a bounded 2-worker preemptive pool (1 live + 1 standby) guarantees that
 * cancelling a slow deferred query never head-of-line blocks the next keystroke's deferred read.
 */
const DEFAULT_DEFERRED_POOL_SIZE = 2
const DEFAULT_POOL_SIZE = 1
const MAX_POOL_SIZE = 4
const sqliteDialect = new SQLiteSyncDialect()
let nextKernelReaderClientInstanceId = 0

/**
 * A reader that failed once used to be a reader that never worked again.
 *
 * `failWorker` latched the client permanently closed and nothing ever rebuilt it, so a single slow
 * query or a worker exit made every later read — and therefore every file/app search — fail for
 * the rest of the session, while the index kept being written normally. The latching, not the
 * original failure, is what turned one bad query into a session-wide outage; a failure now retires
 * the worker and the next query builds a new one.
 *
 * Rebuilding is not free: a retired worker can only be *asked* to shut down (see `retireWorker`),
 * so a reader failing for a permanent reason — a corrupt database, say — would strand one thread
 * per attempt. Consecutive failures therefore trip a cooldown, which keeps a broken reader quiet
 * without ever pretending it is closed for good.
 */
const FAILURE_COOLDOWN_THRESHOLD = 3
const FAILURE_COOLDOWN_MS = 30_000
const readWorkerLog = createLogger('SearchIndex').child('ReadWorker')

export interface SearchIndexReadWorkerClientOptions {
  workerPath?: string
  timeoutMs?: number
  maxQueueDepth?: number
  /**
   * Diagnostic label for this reader. Two lanes share one worker script and one database, so the
   * request ids and the retire log carry the lane name to tell them apart in a session log.
   */
  lane?: string
  /**
   * Maximum number of reader worker slots available for cancel-preemption (clamped to `1..4`).
   * Defaults to `2` for the `'deferred'` lane so a cancelled slow content-FTS5 query never
   * head-of-line blocks the next keystroke's deferred read, and `1` for `'fast'` / `'semantic'`.
   * Normal (non-cancelled) reads stay strictly 1-at-a-time FIFO; standby slots spin up lazily
   * only when an in-flight read is cancelled while another read is waiting.
   */
  poolSize?: number
  kernelClient?: SearchKernelClient
  useKernelProcess?: boolean
}

export interface SearchIndexReadWorkerPoolStats {
  lane: string
  poolSize: number
  allocatedSlots: number
  liveActiveSlots: number
  drainingCancelledSlots: number
  queuedCount: number
  preemptions: number
}

export class SearchIndexReadWorkerCancelledError extends Error {
  readonly code = 'SEARCH_INDEX_READ_CANCELLED' as const

  constructor() {
    super('SEARCH_INDEX_READ_CANCELLED')
    this.name = 'SearchIndexReadWorkerCancelledError'
  }
}

export class SearchIndexReadWorkerTimeoutError extends Error {
  readonly code = 'SEARCH_INDEX_READ_TIMEOUT' as const

  constructor(requestId: string, timeoutMs: number) {
    super(`SEARCH_INDEX_READ_TIMEOUT:${requestId}:${String(timeoutMs)}`)
    this.name = 'SearchIndexReadWorkerTimeoutError'
  }
}

export class SearchIndexReadWorkerUnavailableError extends Error {
  readonly code = 'SEARCH_INDEX_READ_WORKER_UNAVAILABLE' as const

  constructor(detail = 'unavailable') {
    super(`SEARCH_INDEX_READ_WORKER_UNAVAILABLE:${detail}`)
    this.name = 'SearchIndexReadWorkerUnavailableError'
  }
}

export class SearchIndexReadWorkerQueueFullError extends Error {
  readonly code = 'SEARCH_INDEX_READ_QUEUE_FULL' as const

  constructor(maxQueueDepth: number) {
    super(`SEARCH_INDEX_READ_QUEUE_FULL:${String(maxQueueDepth)}`)
    this.name = 'SearchIndexReadWorkerQueueFullError'
  }
}

type PendingReadRequest =
  | SearchIndexReadWorkerQueryMessage
  | (Omit<SearchIndexReadWorkerSemanticMessage, 'cancelFlag'> & {
      cancelFlag?: SharedArrayBuffer
    })

interface PendingRead {
  request: PendingReadRequest
  resolve: (rows: unknown[]) => void
  reject: (error: Error) => void
  signal?: AbortSignal
  onAbort?: () => void
  abortKernelDispatch?: () => void
  cancelDispatched?: boolean
  settled: boolean
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(1, Math.floor(value))
    : fallback
}

function resolveSearchIndexReadWorkerPath(): string {
  const candidates = new Set<string>([
    path.join(__dirname, 'search-index-read-worker.js'),
    path.resolve(__dirname, '..', 'search-index-read-worker.js'),
    path.resolve(process.cwd(), 'out', 'main', 'search-index-read-worker.js')
  ])
  if (process.resourcesPath) {
    candidates.add(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'out',
        'main',
        'search-index-read-worker.js'
      )
    )
    candidates.add(
      path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'search-index-read-worker.js')
    )
    candidates.add(path.join(process.resourcesPath, 'out', 'main', 'search-index-read-worker.js'))
  }

  const workerPath = Array.from(candidates).find((candidate) => existsSync(candidate))
  if (!workerPath) {
    throw new SearchIndexReadWorkerUnavailableError(
      `not-found:${Array.from(candidates).join(', ')}`
    )
  }
  return workerPath
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function isWorkerResponse(value: unknown): value is SearchIndexReadWorkerResponse {
  if (!value || typeof value !== 'object' || !('requestId' in value) || !('type' in value)) {
    return false
  }
  if (typeof value.requestId !== 'string' || value.requestId.length === 0) return false
  if (value.type === 'result') return 'rows' in value && Array.isArray(value.rows)
  if (
    value.type !== 'error' ||
    !('error' in value) ||
    !value.error ||
    typeof value.error !== 'object'
  ) {
    return false
  }
  return 'message' in value.error && typeof value.error.message === 'string'
}

interface ReaderSlot {
  readonly index: number
  /** Slot 0 preserves `this.lane` verbatim; standby slots use `${this.lane}#${index}`. */
  readonly slotLane: string
  worker: Worker | null
  active: PendingRead | null
  cancelledInFlight: boolean
  timeout: NodeJS.Timeout | null
  kernelReaderLive: boolean
  kernelLaneTouched: boolean
  kernelDispatchToken: number
}

function clampPoolSize(value: number | undefined, fallback: number): number {
  const resolved = positiveInteger(value, fallback)
  return Math.min(MAX_POOL_SIZE, Math.max(1, resolved))
}

/**
 * A bounded proxy for read-only search-index queries with cancel-preemption support.
 *
 * Normal (non-cancelled) queries run strictly one-at-a-time FIFO on a single reader worker to
 * keep steady-state RSS and SQLite WAL read contention minimal. When `poolSize > 1` (default `2`
 * for the `'deferred'` lane), cancelling an in-flight slow query parks its slot in
 * `cancelledInFlight` (never calling `worker.terminate()` to avoid libSQL neon SIGABRT) and
 * immediately dispatches the next queued query onto a standby slot so a cancelled slow
 * content-FTS5 query never head-of-line blocks the next keystroke.
 */
export class SearchIndexReadWorkerClient implements SearchIndexReadExecutor {
  private readonly slots: ReaderSlot[] = []
  private readonly queued: PendingRead[] = []
  private closePromise: Promise<void> | null = null
  private closed = false
  private consecutiveFailures = 0
  private cooldownUntil = 0
  private sequence = 0
  private preemptions = 0
  private readonly workerPath: string
  private readonly timeoutMs: number
  private readonly maxQueueDepth: number
  private readonly useKernelProcess: boolean
  private readonly kernelClient: SearchKernelClient | null
  private readonly kernelClientInstanceId: number
  readonly lane: string
  readonly poolSize: number

  constructor(
    private readonly databasePath: string,
    options: SearchIndexReadWorkerClientOptions = {}
  ) {
    this.useKernelProcess =
      options.useKernelProcess ??
      (Boolean(options.kernelClient) || isSearchKernelUtilityProcessEnabled())
    this.kernelClient = this.useKernelProcess
      ? (options.kernelClient ?? getSharedSearchKernelClient())
      : null
    this.kernelClientInstanceId = this.useKernelProcess ? ++nextKernelReaderClientInstanceId : 0
    this.workerPath = this.useKernelProcess
      ? (options.workerPath ?? '')
      : (options.workerPath ?? resolveSearchIndexReadWorkerPath())
    this.timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_QUERY_TIMEOUT_MS)
    this.maxQueueDepth = positiveInteger(options.maxQueueDepth, DEFAULT_MAX_QUEUE_DEPTH)
    this.lane = options.lane?.trim() || DEFAULT_LANE
    const defaultPoolSize =
      this.lane === DEFAULT_LANE ? DEFAULT_DEFERRED_POOL_SIZE : DEFAULT_POOL_SIZE
    this.poolSize = clampPoolSize(options.poolSize, defaultPoolSize)
  }

  getPoolStats(): SearchIndexReadWorkerPoolStats {
    let liveActiveSlots = 0
    let drainingCancelledSlots = 0
    for (const slot of this.slots) {
      if (!slot.active) continue
      if (slot.cancelledInFlight) drainingCancelledSlots += 1
      else liveActiveSlots += 1
    }
    return {
      lane: this.lane,
      poolSize: this.poolSize,
      allocatedSlots: this.slots.length,
      liveActiveSlots,
      drainingCancelledSlots,
      queuedCount: this.queued.length,
      preemptions: this.preemptions
    }
  }

  private createRequestId(): string {
    const seq = ++this.sequence
    return this.useKernelProcess
      ? `search-index-read-${this.lane}-${this.kernelClientInstanceId}-${seq}`
      : `search-index-read-${this.lane}-${seq}`
  }

  private hasLiveActiveSlot(): boolean {
    return this.slots.some((slot) => slot.active !== null && !slot.cancelledInFlight)
  }

  private countLiveActiveSlots(): number {
    let count = 0
    for (const slot of this.slots) {
      if (slot.active !== null && !slot.cancelledInFlight) count += 1
    }
    return count
  }

  private isAllOffline(): boolean {
    return this.slots.every((slot) =>
      this.useKernelProcess ? !slot.kernelReaderLive : slot.worker === null
    )
  }

  private acquireIdleSlot(): ReaderSlot | null {
    // Prefer an already-live idle slot so steady-state reuses warm SQLite page caches.
    const warmIdle = this.slots.find(
      (slot) =>
        slot.active === null &&
        (this.useKernelProcess ? slot.kernelReaderLive : slot.worker !== null)
    )
    if (warmIdle) return warmIdle

    const coldIdle = this.slots.find((slot) => slot.active === null)
    if (coldIdle) return coldIdle

    if (this.slots.length >= this.poolSize) {
      return null
    }
    const index = this.slots.length
    const slot: ReaderSlot = {
      index,
      slotLane: index === 0 ? this.lane : `${this.lane}#${index}`,
      worker: null,
      active: null,
      cancelledInFlight: false,
      timeout: null,
      kernelReaderLive: false,
      kernelLaneTouched: false,
      kernelDispatchToken: 0
    }
    this.slots.push(slot)
    return slot
  }

  semanticSearch(
    vector: number[],
    model: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SearchIndexSemanticMatch[]> {
    return this.enqueue<SearchIndexSemanticMatch>(
      {
        type: 'semantic-search',
        requestId: this.createRequestId(),
        vector,
        model,
        limit,
        ...(this.useKernelProcess
          ? {}
          : { cancelFlag: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT) })
      },
      signal
    )
  }

  all<T>(query: SQL, signal?: AbortSignal): Promise<T[]> {
    let compiled: { sql: string; params: unknown[] }
    try {
      compiled = sqliteDialect.sqlToQuery(query)
    } catch (error) {
      return Promise.reject(asError(error))
    }
    return this.enqueue<T>(
      {
        type: 'query',
        requestId: this.createRequestId(),
        sql: compiled.sql,
        args: compiled.params
      },
      signal
    )
  }

  private enqueue<T>(request: PendingRead['request'], signal?: AbortSignal): Promise<T[]> {
    if (this.closed) {
      return Promise.reject(new SearchIndexReadWorkerUnavailableError('closed'))
    }
    if (this.isAllOffline() && Date.now() < this.cooldownUntil) {
      return Promise.reject(
        new SearchIndexReadWorkerUnavailableError('reader is cooling down after repeated failures')
      )
    }
    if (signal?.aborted) return Promise.reject(new SearchIndexReadWorkerCancelledError())
    if (this.countLiveActiveSlots() + this.queued.length >= this.maxQueueDepth) {
      return Promise.reject(new SearchIndexReadWorkerQueueFullError(this.maxQueueDepth))
    }
    return new Promise<T[]>((resolve, reject) => {
      const pending: PendingRead = {
        request,
        resolve: (rows) => resolve(rows as T[]),
        reject,
        signal,
        settled: false
      }
      pending.onAbort = () => this.cancelPending(pending)
      this.queued.push(pending)
      signal?.addEventListener('abort', pending.onAbort, { once: true })
      if (signal?.aborted) {
        this.cancelPending(pending)
        return
      }
      this.dispatchNext()
    })
  }

  async shutdown(): Promise<void> {
    return await this.close()
  }

  async close(): Promise<void> {
    if (this.closePromise) return await this.closePromise

    this.closed = true
    const error = new SearchIndexReadWorkerUnavailableError('closed')
    let anyKernelTouched = false
    for (const slot of this.slots) {
      this.clearSlotTimeout(slot)
      const active = slot.active
      slot.active = null
      slot.cancelledInFlight = false
      if (slot.kernelLaneTouched) anyKernelTouched = true
      if (active) {
        if (this.useKernelProcess && active.request.type === 'semantic-search') {
          this.fireKernelReaderCancel(active, slot.slotLane)
        }
        active.abortKernelDispatch?.()
        this.settlePending(active, error)
      }
    }
    this.rejectQueued(error)

    if (this.useKernelProcess) {
      for (const slot of this.slots) {
        slot.kernelReaderLive = false
      }
      this.closePromise = this.retireKernelReader(this.lane, anyKernelTouched, true)
      return await this.closePromise
    }

    for (const slot of this.slots) {
      const worker = slot.worker
      slot.worker = null
      this.retireWorker(worker)
    }
    this.closePromise = Promise.resolve()
    return await this.closePromise
  }

  private dispatchNext(): void {
    if (this.closed || this.queued.length === 0 || this.hasLiveActiveSlot()) return
    const slot = this.acquireIdleSlot()
    if (!slot) return
    const pending = this.queued.shift()
    if (!pending) return

    if (this.slots.some((other) => other !== slot && other.cancelledInFlight)) {
      this.preemptions += 1
    }

    if (this.useKernelProcess) {
      this.dispatchNextKernel(slot, pending)
      return
    }

    let worker: Worker
    try {
      worker = this.ensureWorker(slot)
      slot.active = pending
      slot.cancelledInFlight = false
      worker.postMessage(pending.request)
      slot.timeout = setTimeout(() => {
        if (slot.active !== pending) return
        this.failWorkerSlot(
          slot,
          worker,
          new SearchIndexReadWorkerTimeoutError(pending.request.requestId, this.timeoutMs)
        )
      }, this.timeoutMs)
      slot.timeout.unref?.()
    } catch (error) {
      slot.active = pending
      slot.cancelledInFlight = false
      this.failWorkerSlot(slot, slot.worker, asError(error))
    }
  }

  private dispatchNextKernel(slot: ReaderSlot, pending: PendingRead): void {
    const kernelClient = this.kernelClient!
    const dispatchToken = ++slot.kernelDispatchToken
    const dispatchAbort = new AbortController()
    pending.abortKernelDispatch = () => dispatchAbort.abort()
    slot.active = pending
    slot.cancelledInFlight = false
    slot.kernelReaderLive = true
    slot.kernelLaneTouched = true

    slot.timeout = setTimeout(() => {
      if (slot.active !== pending || dispatchToken !== slot.kernelDispatchToken) return
      if (pending.request.type === 'semantic-search') {
        this.fireKernelReaderCancel(pending, slot.slotLane)
      }
      dispatchAbort.abort()
      this.failKernelSlot(
        slot,
        new SearchIndexReadWorkerTimeoutError(pending.request.requestId, this.timeoutMs)
      )
    }, this.timeoutMs)
    slot.timeout.unref?.()

    const rpcPromise =
      pending.request.type === 'semantic-search'
        ? kernelClient.invokeTask<SearchKernelReaderResult>(
            SEARCH_KERNEL_TASKS.READER_SEMANTIC_SEARCH,
            {
              lane: slot.slotLane,
              databasePath: this.databasePath,
              requestId: pending.request.requestId,
              vector: pending.request.vector,
              model: pending.request.model,
              limit: pending.request.limit
            },
            { timeoutMs: this.timeoutMs, signal: dispatchAbort.signal }
          )
        : kernelClient.invokeTask<SearchKernelReaderResult>(
            SEARCH_KERNEL_TASKS.READER_QUERY,
            {
              lane: slot.slotLane,
              databasePath: this.databasePath,
              requestId: pending.request.requestId,
              sql: pending.request.sql,
              args: pending.request.args
            },
            { timeoutMs: this.timeoutMs, signal: dispatchAbort.signal }
          )

    void rpcPromise.then(
      (result) => {
        if (slot.active !== pending || dispatchToken !== slot.kernelDispatchToken) return
        if (
          result &&
          typeof result === 'object' &&
          'rows' in result &&
          Array.isArray(result.rows)
        ) {
          this.clearSlotTimeout(slot)
          const wasCancelled = slot.cancelledInFlight
          slot.active = null
          slot.cancelledInFlight = false
          this.consecutiveFailures = 0
          this.cooldownUntil = 0
          if (!wasCancelled) {
            this.settlePending(pending, undefined, result.rows)
          }
          this.dispatchNext()
          return
        }
        if (
          result &&
          typeof result === 'object' &&
          'error' in result &&
          result.error &&
          typeof result.error === 'object'
        ) {
          this.clearSlotTimeout(slot)
          const wasCancelled = slot.cancelledInFlight
          slot.active = null
          slot.cancelledInFlight = false
          if (!wasCancelled) {
            this.settlePending(pending, deserializeSearchIndexWorkerError(result.error))
          }
          this.dispatchNext()
          return
        }
        // Keep `slot.active` intact so `failKernelSlot` settles live reads + queued reads.
        this.failKernelSlot(
          slot,
          new SearchIndexReadWorkerUnavailableError('invalid-kernel-response')
        )
      },
      (error: unknown) => {
        if (slot.active !== pending || dispatchToken !== slot.kernelDispatchToken) return
        if (
          error instanceof SearchKernelClientError &&
          error.code === SEARCH_KERNEL_ERROR_CODES.TIMEOUT
        ) {
          if (pending.request.type === 'semantic-search') {
            this.fireKernelReaderCancel(pending, slot.slotLane)
          }
          this.failKernelSlot(
            slot,
            new SearchIndexReadWorkerTimeoutError(pending.request.requestId, this.timeoutMs)
          )
          return
        }
        if (
          error instanceof SearchKernelClientError &&
          (error.code === SEARCH_KERNEL_ERROR_CODES.EXITED ||
            error.code === SEARCH_KERNEL_ERROR_CODES.DEGRADED ||
            error.code === SEARCH_KERNEL_ERROR_CODES.SHUTTING_DOWN ||
            error.code === SEARCH_KERNEL_ERROR_CODES.NOT_READY ||
            error.code === 'SEARCH_INDEX_READER_EXITED')
        ) {
          this.failKernelSlot(slot, new SearchIndexReadWorkerUnavailableError(error.message))
          return
        }
        this.failKernelSlot(slot, asError(error))
      }
    )
  }

  private fireKernelReaderCancel(pending: PendingRead, slotLane: string): void {
    if (pending.cancelDispatched) return
    pending.cancelDispatched = true
    if (!this.kernelClient || this.kernelClient.getState() !== 'ready') return
    void this.kernelClient
      .invokeTask(
        SEARCH_KERNEL_TASKS.READER_CANCEL,
        {
          lane: slotLane,
          databasePath: this.databasePath,
          requestId: pending.request.requestId
        },
        { timeoutMs: READER_CANCEL_TIMEOUT_MS }
      )
      .catch(() => undefined)
  }

  private async retireKernelReader(
    targetLane: string,
    laneTouched: boolean,
    includeSubLanes: boolean
  ): Promise<void> {
    if (!this.kernelClient) return
    if (!laneTouched && this.kernelClient.getState() !== 'ready') return
    if (this.kernelClient.getState() !== 'ready') return
    await this.kernelClient
      .invokeTask(
        SEARCH_KERNEL_TASKS.READER_RETIRE,
        {
          lane: targetLane,
          databasePath: this.databasePath,
          ...(includeSubLanes ? { includeSubLanes: true } : { includeSubLanes: false })
        },
        { timeoutMs: READER_RETIRE_TIMEOUT_MS }
      )
      .catch(() => undefined)
  }

  private failKernelSlot(slot: ReaderSlot, error: Error): void {
    if (this.closed) return

    this.clearSlotTimeout(slot)
    const active = slot.active
    const wasCancelled = slot.cancelledInFlight
    slot.active = null
    slot.cancelledInFlight = false

    const wasTouched = slot.kernelLaneTouched
    slot.kernelReaderLive = false
    void this.retireKernelReader(slot.slotLane, wasTouched, false)

    if (wasCancelled) {
      active?.abortKernelDispatch?.()
      this.dispatchNext()
      return
    }

    if (active) {
      active.abortKernelDispatch?.()
      this.settlePending(active, error)
    }
    this.rejectQueued(error)

    this.consecutiveFailures += 1
    if (this.consecutiveFailures >= FAILURE_COOLDOWN_THRESHOLD) {
      this.cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS
    }
    if (this.consecutiveFailures === 1 || this.consecutiveFailures === FAILURE_COOLDOWN_THRESHOLD) {
      readWorkerLog.warn('Search index read worker retired', {
        error,
        meta: {
          lane: this.lane,
          slot: slot.index,
          consecutiveFailures: this.consecutiveFailures,
          willRebuild: this.consecutiveFailures < FAILURE_COOLDOWN_THRESHOLD,
          cooldownMs:
            this.consecutiveFailures >= FAILURE_COOLDOWN_THRESHOLD ? FAILURE_COOLDOWN_MS : 0
        }
      })
    }
  }

  private ensureWorker(slot: ReaderSlot): Worker {
    if (slot.worker) return slot.worker

    const worker = new Worker(this.workerPath, {
      workerData: { databasePath: this.databasePath },
      resourceLimits: {
        maxOldGenerationSizeMb: 64,
        maxYoungGenerationSizeMb: 16,
        stackSizeMb: 4
      }
    })
    trackWorkerThread(worker, 'search-index-reader', slot.slotLane)
    worker.on('message', (message: unknown) => this.handleMessage(slot, worker, message))
    worker.on('error', (error) => this.failWorkerSlot(slot, worker, error))
    worker.on('exit', (code) => {
      if (slot.worker === worker) {
        this.failWorkerSlot(
          slot,
          worker,
          new SearchIndexReadWorkerUnavailableError(`exited:${String(code)}`)
        )
      }
    })
    slot.worker = worker
    return worker
  }

  private handleMessage(slot: ReaderSlot, worker: Worker, message: unknown): void {
    if (slot.worker !== worker || !isWorkerResponse(message)) return
    const active = slot.active
    if (!active || active.request.requestId !== message.requestId) return

    this.clearSlotTimeout(slot)
    const wasCancelled = slot.cancelledInFlight
    slot.active = null
    slot.cancelledInFlight = false
    if (message.type === 'result') {
      this.consecutiveFailures = 0
      this.cooldownUntil = 0
      if (!wasCancelled) {
        this.settlePending(active, undefined, message.rows)
      }
    } else if (!wasCancelled) {
      this.settlePending(active, deserializeSearchIndexWorkerError(message.error))
    }
    this.dispatchNext()
  }

  private cancelPending(pending: PendingRead): void {
    const error = new SearchIndexReadWorkerCancelledError()
    const activeSlot = this.slots.find((slot) => slot.active === pending)
    if (activeSlot) {
      if (activeSlot.cancelledInFlight) return
      activeSlot.cancelledInFlight = true
      if (this.useKernelProcess && pending.request.type === 'semantic-search') {
        this.fireKernelReaderCancel(pending, activeSlot.slotLane)
      }
      // Keep this slot's worker & deadline armed until the native SQLite read returns or times out
      // (never `worker.terminate()`), while immediately preempting onto a standby slot if available.
      this.settlePending(pending, error)
      this.dispatchNext()
      return
    }

    const index = this.queued.indexOf(pending)
    if (index < 0) return
    this.queued.splice(index, 1)
    this.settlePending(pending, error)
  }

  private settlePending(pending: PendingRead, error?: Error, rows?: unknown[]): void {
    if (pending.settled) return
    pending.settled = true
    if (error && pending.request.type === 'semantic-search' && pending.request.cancelFlag) {
      Atomics.store(new Int32Array(pending.request.cancelFlag), 0, 1)
    }
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener('abort', pending.onAbort)
    }
    pending.onAbort = undefined
    if (error) pending.reject(error)
    else pending.resolve(rows ?? [])
  }

  private rejectQueued(error: Error): void {
    for (const pending of this.queued.splice(0)) this.settlePending(pending, error)
  }

  private failWorkerSlot(slot: ReaderSlot, worker: Worker | null, error: Error): void {
    if (worker && slot.worker !== worker) return
    // Only an explicit `close()` is terminal. A failed worker is retired here and rebuilt by the
    // next `all()`, which is the whole point: latching `closed` on failure is what made one bad
    // query permanent.
    if (this.closed) return

    this.clearSlotTimeout(slot)
    const active = slot.active
    const wasCancelled = slot.cancelledInFlight
    slot.active = null
    slot.cancelledInFlight = false

    const activeWorker = slot.worker
    slot.worker = null
    this.retireWorker(activeWorker)

    if (wasCancelled) {
      // Draining cancelled read timed out or exited: isolate retirement to this slot alone so
      // any healthy preempted read on another slot is completely undisturbed.
      this.dispatchNext()
      return
    }

    if (active) this.settlePending(active, error)
    this.rejectQueued(error)

    this.consecutiveFailures += 1
    if (this.consecutiveFailures >= FAILURE_COOLDOWN_THRESHOLD) {
      this.cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS
    }
    // Log the first failure and the one that trips the cooldown. A reader that died silently and
    // stayed dead is why the original failure could not be traced back from the session log.
    if (this.consecutiveFailures === 1 || this.consecutiveFailures === FAILURE_COOLDOWN_THRESHOLD) {
      readWorkerLog.warn('Search index read worker retired', {
        error,
        meta: {
          lane: this.lane,
          slot: slot.index,
          consecutiveFailures: this.consecutiveFailures,
          willRebuild: this.consecutiveFailures < FAILURE_COOLDOWN_THRESHOLD,
          cooldownMs:
            this.consecutiveFailures >= FAILURE_COOLDOWN_THRESHOLD ? FAILURE_COOLDOWN_MS : 0
        }
      })
    }
  }

  private retireWorker(worker: Worker | null): void {
    if (!worker) return

    // `worker.terminate()` while libSQL has a query in flight makes the native client abort the
    // whole process (neon asserts on the pending exception, surfacing as SIGABRT), which is why a
    // reader that may be inside one is asked to close its connection and leave instead. It is
    // unref'd so a query that never returns cannot hold the app open, and its error handler is
    // replaced because a listener-less `error` event would crash the process it was retired from.
    worker.unref()
    worker.removeAllListeners('message')
    worker.removeAllListeners('error')
    worker.on('error', () => undefined)
    try {
      worker.postMessage({ type: 'shutdown' })
    } catch {
      // Already gone; nothing is left to close.
    }
  }

  private clearSlotTimeout(slot: ReaderSlot): void {
    if (slot.timeout) clearTimeout(slot.timeout)
    slot.timeout = null
  }
}
