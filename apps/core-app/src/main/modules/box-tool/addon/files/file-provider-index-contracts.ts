import type {
  IndexedSourceRecordBatch,
  IndexedSourceResetRequest,
  IndexedSourceResetResult,
  IndexedSourceScanRequest,
  IndexedWriteFlushSnapshot
} from '@talex-touch/utils/search'
import type { HotSubtreeLane } from '../../search-engine/indexed-source-event-router'
import type {
  ExpectedFileRecord,
  ExpectedMissingFileSearchRecord,
  UpsertFileRecord
} from '../../search-engine/search-index-writer'
import type { PersistAndApplyProviderItemsMetrics } from '../../search-engine/workers/search-index-worker-types'

// The shapes FileProvider's index runs trade in: the delegates the runtime hands it, the options a
// run takes and the counters it reports. Moved out of file-provider.ts unchanged (#343).

export type FileProviderRuntimeWriteSnapshot = Omit<IndexedWriteFlushSnapshot, 'status'> & {
  status: 'flushed' | 'failed'
}

export interface FileUpdateRecord {
  id: number
  path: string
  name: string
  extension: string | null
  size: number | null
  ctime: Date
  mtime: Date
  type: string
  isDir: boolean
  /** Persistence port generation active when row IDs were planned/queued. */
  portGeneration?: number
}

export interface FileIndexSyncStats {
  added: number
  changed: number
  deleted: number
  skipped: number
  errors: number
  pending?: boolean
}

export interface FileIndexRunOptions {
  onRecordBatch?: (batch: IndexedSourceRecordBatch) => void | Promise<void>
  throwOnFailure?: boolean
  signal?: AbortSignal
  mutationLeaseId?: string
  maintenance?: boolean
  maintenanceDeadlineAt?: number
}

export interface FileIndexedSourceRuntimeMutationDelegate {
  withMutationLease: <T>(
    operation: (leaseId: string) => Promise<T>,
    options?: { maintenance?: boolean; signal?: AbortSignal }
  ) => Promise<T>
  publishFileDeletionCommit: (commit: {
    sourceId: string
    deletedRecords: readonly (ExpectedFileRecord | ExpectedMissingFileSearchRecord)[]
    removedIndexedItems: number
    mutationLeaseId: string
    reason: string
  }) => Promise<void>
  applyBatch: (batch: IndexedSourceRecordBatch) => Promise<unknown>
  applyBatchWithPersistence: (
    batch: IndexedSourceRecordBatch,
    records: UpsertFileRecord[]
  ) => Promise<{
    persistedCount: number
    metrics?: PersistAndApplyProviderItemsMetrics
  }>
  cleanupSource: (sourceId: string, mutationLeaseId?: string) => Promise<unknown>
  countSource: (sourceId: string, mutationLeaseId?: string) => Promise<number>
  publishContentCleared: (affectedItems: number) => Promise<void>
  drainSource: (sourceId: string, timeoutMs?: number) => Promise<void>
  scanSource: (reason: IndexedSourceScanRequest['reason']) => Promise<unknown>
  /** One exclusive turn of the subtree-reconcile chain; absent where no event router runs. */
  withHotSubtreeLane?: <T>(run: (lane: HotSubtreeLane) => Promise<T>) => Promise<T>
}

export interface FileIndexedSourceScanResult {
  batches: IndexedSourceRecordBatch[]
}

export type FileIndexedSourceRuntimeResetDelegate = (
  request: IndexedSourceResetRequest
) => Promise<IndexedSourceResetResult>

export function filterFileIndexCandidatesByProgress<TFile extends { id: number }>(
  files: readonly TFile[],
  progressRows: ReadonlyArray<{ fileId: number; status: string }>
): TFile[] {
  const progressByFileId = new Map(progressRows.map((row) => [row.fileId, row.status]))
  return files.filter((file) => {
    const status = progressByFileId.get(file.id)
    return status === undefined || status === 'pending' || status === 'processing'
  })
}

export function createFileIndexSyncStats(): FileIndexSyncStats {
  return {
    added: 0,
    changed: 0,
    deleted: 0,
    skipped: 0,
    errors: 0
  }
}
