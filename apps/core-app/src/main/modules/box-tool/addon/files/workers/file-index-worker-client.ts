import type { FileParserChunk, FileParserEmbedding } from '@talex-touch/utils/electron/file-parsers'
import type { SearchIndexItem } from '../../../search-engine/search-index-service'
import type {
  WorkerMetricsPayload,
  WorkerMetricsResponse,
  WorkerStatusSnapshot,
  WorkerTaskSnapshot
} from './worker-status'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { getLogger } from '@talex-touch/utils/common/logger'
import { trackWorkerThread } from '../../../../../core/worker-thread-registry'
import { FILE_WORKER_IDLE_SHUTDOWN_MS, IdleWorkerShutdownController } from './idle-worker-shutdown'

export interface IndexWorkerProgressUpdate {
  status: 'pending' | 'processing' | 'completed' | 'truncated' | 'failed' | 'skipped'
  progress: number
  processedBytes: number | null
  totalBytes: number | null
  lastError: string | null
  startedAt?: string
  updatedAt?: string
}

export interface IndexWorkerFileUpdate {
  content: string | null
  embeddingStatus: 'none' | 'pending' | 'completed'
  embeddings?: FileParserEmbedding[]
  contentHash?: string | null
  chunks?: FileParserChunk[]
}

export interface IndexWorkerFileResult {
  type: 'file'
  taskId: string
  fileId: number
  /** File mtime (ms) this result was produced for; used to fence stale versions. */
  fileVersion?: number
  /** File size at scheduling time; second half of the version fingerprint. */
  fileSize?: number | null
  progress: IndexWorkerProgressUpdate
  fileUpdate: IndexWorkerFileUpdate | null
  indexItem: SearchIndexItem
  mutationLeaseId?: string
}

export interface IndexWorkerFile {
  id: number
  path: string
  name: string
  displayName?: string | null
  extension?: string | null
  size?: number | null
  mtime: number
  ctime: number
  mutationLeaseId?: string
}

/** Outcome of one worker batch; `failureSamples` holds up to three failed files' `lastError`. */
export interface IndexWorkerBatchResult {
  processed: number
  failed: number
  failureSamples?: string[]
}

interface PendingIndex {
  resolve: (value: IndexWorkerBatchResult) => void
  reject: (error: Error) => void
  startedAt: number
  mutationLeaseId?: string
}

interface PendingMetrics {
  resolve: (value: WorkerMetricsPayload | null) => void
  timeout: ReturnType<typeof setTimeout>
}

type WorkerMessage =
  | ({ type: 'done'; taskId: string } & IndexWorkerBatchResult)
  | { type: 'error'; taskId: string; error: string }
  | IndexWorkerFileResult
  | WorkerMetricsResponse

const fileProviderLog = getLogger('file-provider')

export const FILE_INDEX_WORKER_CLOSED_ERROR = 'FILE_INDEX_WORKER_CLOSED'
export const FILE_INDEX_WORKER_CANCELLED_ERROR = 'FILE_INDEX_WORKER_CANCELLED'

export function isFileIndexWorkerClosedError(error: unknown): boolean {
  return error instanceof Error && error.message === FILE_INDEX_WORKER_CLOSED_ERROR
}

export function isFileIndexWorkerCancelledError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === FILE_INDEX_WORKER_CANCELLED_ERROR ||
      error.message.startsWith('FILE_INDEX_WORKER_TASK_CANCELLED:'))
  )
}

export class FileIndexWorkerClient {
  private readonly onFile?: (payload: IndexWorkerFileResult) => void
  /**
   * Optional completion barrier awaited after a worker task reports `done`.
   * `indexFiles` resolves only once it settles, so scheduler admission credit
   * stays held until results are persisted and published. It must never call
   * the parent scheduler's drain.
   */
  private readonly afterBatch?: () => Promise<void>
  private worker: Worker | null = null
  private pending = new Map<string, PendingIndex>()
  private metricsPending = new Map<string, PendingMetrics>()
  private lastError: string | null = null
  private lastTask: WorkerTaskSnapshot | null = null
  private workerStartedAt: number | null = null
  private lastMetricsSample: { at: number; cpuUsage: WorkerMetricsPayload['cpuUsage'] } | null =
    null
  private closed = false
  private readonly idleShutdown = new IdleWorkerShutdownController({
    timeoutMs: FILE_WORKER_IDLE_SHUTDOWN_MS,
    shouldShutdown: () => this.pending.size === 0 && this.metricsPending.size === 0,
    shutdown: () => this.terminateWorker()
  })

  constructor(onFile?: (payload: IndexWorkerFileResult) => void, afterBatch?: () => Promise<void>) {
    this.onFile = onFile
    this.afterBatch = afterBatch
  }

  async indexFiles(
    dbPath: string,
    providerId: string,
    providerType: string,
    files: IndexWorkerFile[]
  ): Promise<IndexWorkerBatchResult> {
    const taskId = `index-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const startedAt = Date.now()
    const worker = this.ensureWorker()

    return new Promise<IndexWorkerBatchResult>((resolve, reject) => {
      this.pending.set(taskId, {
        resolve,
        reject,
        startedAt,
        mutationLeaseId: files[0]?.mutationLeaseId
      })

      worker.postMessage({
        type: 'index',
        taskId,
        dbPath,
        providerId,
        providerType,
        files
      })
    })
  }

  /**
   * Observational: never creates a worker and never extends worker liveness.
   * Cancelling the idle timer here used to move the shutdown deadline on every
   * poll, so a diagnostics reader polling faster than FILE_WORKER_IDLE_SHUTDOWN_MS
   * kept the worker alive forever. An in-flight metrics request still defers
   * shutdown through shouldShutdown() reading metricsPending.
   */
  async getStatus(): Promise<WorkerStatusSnapshot> {
    const worker = this.worker
    const pendingCount = this.pending.size
    const metrics = worker ? await this.requestMetrics() : null
    this.scheduleIdleShutdown()
    return {
      name: 'file-index',
      threadId: worker?.threadId ?? null,
      state: !worker ? 'offline' : pendingCount > 0 ? 'busy' : 'idle',
      pending: pendingCount,
      lastTask: this.lastTask,
      lastError: this.lastError,
      uptimeMs: worker && this.workerStartedAt ? Date.now() - this.workerStartedAt : null,
      metrics: this.toStatusMetrics(metrics)
    }
  }

  isClosed(): boolean {
    return this.closed
  }

  /**
   * Aborts active tasks and terminates the worker thread without permanently closing
   * the client. Callers can resume indexing later (e.g. after storage capacity recovers
   * or content indexing is re-enabled) and `ensureWorker()` will lazily respawn.
   * Use `shutdown()` only for terminal teardown.
   */
  cancelPending(reason = FILE_INDEX_WORKER_CANCELLED_ERROR): number {
    const cancelled = this.pending.size
    const error = new Error(reason)
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    for (const pending of this.metricsPending.values()) {
      clearTimeout(pending.timeout)
      pending.resolve(null)
    }
    this.metricsPending.clear()
    this.terminateWorker()
    return cancelled
  }

  shutdown(): void {
    this.closed = true
    this.cancelPending(FILE_INDEX_WORKER_CLOSED_ERROR)
  }

  hasPendingWork(): boolean {
    return this.pending.size > 0
  }

  cancelLease(mutationLeaseId: string): number {
    let cancelled = 0
    for (const [taskId, pending] of this.pending) {
      if (pending.mutationLeaseId !== mutationLeaseId) continue
      this.worker?.postMessage({ type: 'cancel', taskId })
      this.pending.delete(taskId)
      pending.reject(new Error(`FILE_INDEX_WORKER_TASK_CANCELLED:${taskId}`))
      cancelled += 1
    }
    this.scheduleIdleShutdown()
    return cancelled
  }

  private ensureWorker(): Worker {
    if (this.closed) {
      throw new Error(FILE_INDEX_WORKER_CLOSED_ERROR)
    }
    this.idleShutdown.cancel()
    if (this.worker) {
      return this.worker
    }

    const workerPath = path.join(__dirname, 'file-index-worker.js')
    const worker = new Worker(workerPath)
    trackWorkerThread(worker, 'file-index')

    worker.on('message', (message: WorkerMessage) => this.handleMessage(message))
    worker.on('error', (error) => this.handleWorkerError(error))
    worker.on('exit', (code) => {
      if (this.worker !== worker) return
      if (code !== 0 || this.pending.size > 0 || this.metricsPending.size > 0) {
        this.handleWorkerError(new Error(`FileIndexWorker exited with code ${code}`))
        return
      }
      this.idleShutdown.cancel()
      this.worker = null
      this.workerStartedAt = null
      this.lastMetricsSample = null
    })

    this.worker = worker
    this.workerStartedAt = Date.now()
    return worker
  }

  private handleMessage(message: WorkerMessage): void {
    if (message.type === 'metrics') {
      const pending = this.metricsPending.get(message.requestId)
      if (!pending) {
        return
      }
      clearTimeout(pending.timeout)
      pending.resolve(message.metrics)
      this.metricsPending.delete(message.requestId)
      this.scheduleIdleShutdown()
      return
    }

    if (message.type === 'file') {
      const pending = this.pending.get(message.taskId)
      if (!pending) return
      this.onFile?.({ ...message, mutationLeaseId: pending.mutationLeaseId })
      return
    }

    const pending = this.pending.get(message.taskId)
    if (!pending) {
      return
    }

    if (message.type === 'done') {
      this.lastTask = {
        id: message.taskId,
        startedAt: new Date(pending.startedAt).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - pending.startedAt,
        error: null
      }
      // Keep the pending entry (and therefore hasPendingWork / admission
      // credit) until the completion barrier settles.
      void this.settleCompletedTask(message.taskId, pending, {
        processed: message.processed,
        failed: message.failed,
        ...(message.failureSamples?.length ? { failureSamples: message.failureSamples } : {})
      })
      return
    }

    if (message.type === 'error') {
      this.pending.delete(message.taskId)
      this.lastError = message.error
      this.lastTask = {
        id: message.taskId,
        startedAt: new Date(pending.startedAt).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - pending.startedAt,
        error: message.error
      }
      pending.reject(new Error(message.error))
      this.scheduleIdleShutdown()
    }
  }

  private async settleCompletedTask(
    taskId: string,
    pending: PendingIndex,
    result: IndexWorkerBatchResult
  ): Promise<void> {
    try {
      if (this.afterBatch) await this.afterBatch()
    } catch (error) {
      if (this.pending.get(taskId) !== pending) return
      this.pending.delete(taskId)
      const normalized = error instanceof Error ? error : new Error(String(error))
      this.lastError = normalized.message
      pending.reject(normalized)
      this.scheduleIdleShutdown()
      return
    }
    // Cancellation (cancelLease/shutdown) may have settled this task while the
    // barrier was running; leave its settlement untouched.
    if (this.pending.get(taskId) !== pending) return
    this.pending.delete(taskId)
    pending.resolve(result)
    this.scheduleIdleShutdown()
  }

  private handleWorkerError(error: Error): void {
    if (this.pending.size > 0) {
      for (const [, pending] of this.pending) {
        pending.reject(error)
      }
      this.pending.clear()
    }
    if (this.metricsPending.size > 0) {
      for (const [, pending] of this.metricsPending) {
        clearTimeout(pending.timeout)
        pending.resolve(null)
      }
      this.metricsPending.clear()
    }
    this.terminateWorker()
    this.lastError = error.message
    fileProviderLog.warn('[FileIndexWorker] Worker failed, will restart on demand', {
      error
    })
  }

  private async requestMetrics(): Promise<WorkerMetricsPayload | null> {
    const worker = this.worker
    if (!worker) {
      return null
    }
    const requestId = `metrics-${Date.now()}-${Math.random().toString(16).slice(2)}`
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.metricsPending.delete(requestId)
        resolve(null)
        this.scheduleIdleShutdown()
      }, 300)
      this.metricsPending.set(requestId, { resolve, timeout })
      worker.postMessage({
        type: 'metrics',
        requestId
      })
    })
  }

  private toStatusMetrics(metrics: WorkerMetricsPayload | null): WorkerStatusSnapshot['metrics'] {
    if (!metrics) {
      return null
    }
    const percent = this.computeCpuPercent(metrics)
    return {
      capturedAt: metrics.timestamp,
      memory: metrics.memory,
      cpu: {
        user: metrics.cpuUsage.user,
        system: metrics.cpuUsage.system,
        percent
      },
      eventLoop: metrics.eventLoop
    }
  }

  private computeCpuPercent(metrics: WorkerMetricsPayload): number | null {
    if (!this.lastMetricsSample) {
      this.lastMetricsSample = { at: metrics.timestamp, cpuUsage: metrics.cpuUsage }
      return null
    }
    const elapsedMs = metrics.timestamp - this.lastMetricsSample.at
    const deltaUser = metrics.cpuUsage.user - this.lastMetricsSample.cpuUsage.user
    const deltaSystem = metrics.cpuUsage.system - this.lastMetricsSample.cpuUsage.system
    this.lastMetricsSample = { at: metrics.timestamp, cpuUsage: metrics.cpuUsage }
    if (elapsedMs <= 0) {
      return null
    }
    const deltaMs = (deltaUser + deltaSystem) / 1000
    const percent = (deltaMs / elapsedMs) * 100
    return Number.isFinite(percent) ? Math.max(0, percent) : null
  }

  private scheduleIdleShutdown(): void {
    if (!this.worker || this.pending.size > 0 || this.metricsPending.size > 0) {
      return
    }

    this.idleShutdown.schedule()
  }

  private terminateWorker(): void {
    this.idleShutdown.cancel()
    this.worker?.terminate()
    this.worker = null
    this.workerStartedAt = null
    this.lastMetricsSample = null
  }
}
