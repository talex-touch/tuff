import { takeIndexedWriteRecordChunk } from '@talex-touch/utils/search'
import { isForegroundSearchFlagActive } from '../../../search-engine/search-activity'
import type { UpsertFileRecord } from '../../../search-engine/search-index-writer'

export interface FileProviderFullScanInsertResult {
  insertedCount: number
}

export interface FileProviderFullScanPersistResult {
  insertedCount: number
  workerCpuMicros?: number
}

export const FULL_SCAN_BULK_BATCH_MAX = 500
const FULL_SCAN_FOREGROUND_YIELD_MIN_MS = 50
const FULL_SCAN_FOREGROUND_YIELD_MAX_MS = 250
const FULL_SCAN_SLOW_BATCH_THRESHOLD_MS = 250
const FULL_SCAN_IDLE_YIELD_MS = 16

/**
 * Resolves bulk-ingestion inter-chunk pacing using a lock-free foreground-search yield flag.
 * - While a foreground CoreBox search is active, yields politely (`50..250ms`) so interactive
 *   queries take priority over background bulk writes.
 * - While idle, runs back-to-back 500-row transactions (`0ms` pause on fast chunks, `16ms`
 *   event-loop breather only if a single bulk transaction exceeds 250ms), replacing the legacy
 *   250ms mandatory sleep per 10-row chunk.
 */
export function resolveFullScanPacingMs(
  batchMs: number,
  _workerCpuMicros?: number,
  foregroundSearchActive: boolean = isForegroundSearchFlagActive()
): number {
  if (foregroundSearchActive) {
    return Math.min(
      Math.max(FULL_SCAN_FOREGROUND_YIELD_MIN_MS, Math.round(batchMs)),
      FULL_SCAN_FOREGROUND_YIELD_MAX_MS
    )
  }
  return batchMs >= FULL_SCAN_SLOW_BATCH_THRESHOLD_MS ? FULL_SCAN_IDLE_YIELD_MS : 0
}

export interface FileProviderFullScanInsertDeps<TContext> {
  getBatchSize: () => number
  recordBatchDuration: (durationMs: number) => void
  waitForIdle: (context: TContext) => Promise<void>
  /** Includes bulk persistence and publication within one bounded source lease. */
  persistAndEmitBatch: (
    records: UpsertFileRecord[],
    context: TContext
  ) => Promise<FileProviderFullScanPersistResult>
  emitProgress: (current: number, total: number) => void
  sleep: (durationMs: number, context: TContext) => Promise<void>
  isForegroundSearchActive?: () => boolean
  now: () => number
  formatDuration: (durationMs: number) => string
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
}

export class FileProviderFullScanInsertService<TContext> {
  constructor(private readonly deps: FileProviderFullScanInsertDeps<TContext>) {}

  async execute(
    rootPath: string,
    records: UpsertFileRecord[],
    context: TContext
  ): Promise<FileProviderFullScanInsertResult> {
    let insertedCount = 0
    let offset = 0
    if (records.length === 0) return { insertedCount }
    this.deps.emitProgress(0, records.length)
    this.deps.logInfo('Preparing to index full-scan results', {
      path: rootPath,
      files: records.length
    })
    while (offset < records.length) {
      const { chunk, nextOffset } = takeIndexedWriteRecordChunk(
        records,
        offset,
        Math.min(FULL_SCAN_BULK_BATCH_MAX, Math.max(1, this.deps.getBatchSize()))
      )
      await this.deps.waitForIdle(context)
      const startedAt = this.deps.now()
      const result = await this.deps.persistAndEmitBatch(chunk, context)
      const batchMs = this.deps.now() - startedAt
      this.deps.recordBatchDuration(batchMs)
      insertedCount += result.insertedCount
      offset = nextOffset
      this.deps.emitProgress(offset, records.length)
      this.deps.logDebug('Full scan bulk chunk committed', {
        path: rootPath,
        size: chunk.length,
        duration: this.deps.formatDuration(batchMs)
      })
      const foregroundActive =
        this.deps.isForegroundSearchActive?.() ?? isForegroundSearchFlagActive()
      const pacingMs = resolveFullScanPacingMs(batchMs, result.workerCpuMicros, foregroundActive)
      if (pacingMs > 0 || offset < records.length) {
        await this.deps.sleep(pacingMs, context)
      }
    }
    return { insertedCount }
  }
}
