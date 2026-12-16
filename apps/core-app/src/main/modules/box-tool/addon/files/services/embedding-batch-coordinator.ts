import type { IndexWorkerFileResult } from '../workers/file-index-worker-client'
import type { FileProviderEmbeddingIndexOutcome } from './file-provider-embedding-index-service'
import { isForegroundSearchFlagActive } from '../../../search-engine/search-activity'

const DEFAULT_MAX_QUEUE_SIZE = 512
const DEFAULT_BATCH_SIZE = 16
const DEFAULT_FLUSH_DELAY_MS = 50
const DEFAULT_FOREGROUND_DEFER_MS = 120

export interface EmbeddingBatchCoordinatorDeps {
  isEnabled: () => boolean
  isShuttingDown: () => boolean
  indexEmbeddings: (
    entries: IndexWorkerFileResult[]
  ) => Promise<FileProviderEmbeddingIndexOutcome | void>
  onRetryFileIds?: (fileIds: number[]) => Promise<void> | void
  recordStorageFailure?: (error: unknown) => boolean
  isForegroundSearchActive?: () => boolean
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  maxQueueSize?: number
  batchSize?: number
  flushDelayMs?: number
  foregroundDeferMs?: number
}

/**
 * Decouples neural text/image embedding generation out of the synchronous SQLite/FTS flush
 * critical path (`FileProviderIndexFlushExecutorService`).
 *
 * Committed file batches are enqueued in O(1) (coalesced by `fileId` so rapid re-edits only
 * embed the newest version) and drained asynchronously in bounded batches, yielding politely
 * whenever a foreground CoreBox search is active.
 */
export class EmbeddingBatchCoordinator {
  private readonly queue = new Map<number, IndexWorkerFileResult>()
  private readonly maxQueueSize: number
  private readonly batchSize: number
  private readonly flushDelayMs: number
  private readonly foregroundDeferMs: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private draining: Promise<void> | null = null
  private stopped = false

  constructor(private readonly deps: EmbeddingBatchCoordinatorDeps) {
    this.maxQueueSize = Math.max(16, deps.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE)
    this.batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH_SIZE)
    this.flushDelayMs = Math.max(0, deps.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS)
    this.foregroundDeferMs = Math.max(10, deps.foregroundDeferMs ?? DEFAULT_FOREGROUND_DEFER_MS)
  }

  public get pendingCount(): number {
    return this.queue.size
  }

  public enqueue(entries: readonly IndexWorkerFileResult[]): void {
    if (this.stopped || this.deps.isShuttingDown() || !this.deps.isEnabled()) return
    if (entries.length === 0) return

    for (const entry of entries) {
      // Coalesce by fileId so the latest committed version supersedes older queued work.
      if (this.queue.has(entry.fileId)) {
        this.queue.delete(entry.fileId)
      } else if (this.queue.size >= this.maxQueueSize) {
        const oldest = this.queue.keys().next().value
        if (oldest !== undefined) this.queue.delete(oldest)
      }
      this.queue.set(entry.fileId, entry)
    }

    this.scheduleDrain(this.queue.size >= this.batchSize ? 0 : this.flushDelayMs)
  }

  public async drain(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    while (this.draining || this.queue.size > 0) {
      if (this.stopped || this.deps.isShuttingDown()) break
      if (this.draining) {
        await this.draining
      } else if (this.queue.size > 0) {
        this.startDrainLoop()
        if (this.draining) await this.draining
      }
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.queue.clear()
    await this.draining?.catch(() => undefined)
  }

  private scheduleDrain(delayMs: number): void {
    if (this.stopped || this.deps.isShuttingDown() || this.draining || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.startDrainLoop()
    }, delayMs)
    this.timer.unref?.()
  }

  private startDrainLoop(): void {
    if (this.stopped || this.deps.isShuttingDown() || this.draining || this.queue.size === 0) {
      return
    }
    const run = this.drainBatchLoop().finally(() => {
      if (this.draining === run) {
        this.draining = null
      }
      if (!this.stopped && !this.deps.isShuttingDown() && this.queue.size > 0) {
        this.scheduleDrain(this.flushDelayMs)
      }
    })
    this.draining = run
  }

  private async drainBatchLoop(): Promise<void> {
    while (!this.stopped && !this.deps.isShuttingDown() && this.queue.size > 0) {
      if (!this.deps.isEnabled()) {
        this.queue.clear()
        return
      }
      const foregroundActive =
        this.deps.isForegroundSearchActive?.() ?? isForegroundSearchFlagActive()
      if (foregroundActive) {
        this.scheduleDrain(this.foregroundDeferMs)
        return
      }

      const batch: IndexWorkerFileResult[] = []
      for (const [fileId, entry] of this.queue) {
        batch.push(entry)
        this.queue.delete(fileId)
        if (batch.length >= this.batchSize) break
      }
      if (batch.length === 0) return

      try {
        const outcome = await this.deps.indexEmbeddings(batch)
        if (outcome && outcome.retryFileIds.length > 0) {
          await this.deps.onRetryFileIds?.(outcome.retryFileIds)
        }
      } catch (error) {
        this.deps.recordStorageFailure?.(error)
        this.deps.logDebug('Async embedding batch failed', {
          batchSize: batch.length,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }
}
