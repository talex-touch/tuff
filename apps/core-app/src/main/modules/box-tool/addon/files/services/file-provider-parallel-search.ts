import { performance } from 'node:perf_hooks'
import type { TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { TuffSearchResultBuilder } from '@talex-touch/utils'
import type {
  IndexedSourceRecord,
  IndexedWriteFlushSnapshotService
} from '@talex-touch/utils/search'
import type { UpsertFileRecord } from '../../../search-engine/search-index-writer'
import type {
  FileIndexedSourceRuntimeMutationDelegate,
  FileIndexRunOptions,
  FileProviderRuntimeWriteSnapshot
} from '../file-provider-index-contracts'
import type { IndexWorkerFileResult } from '../workers/file-index-worker-client'
import type { FileProviderFullScanPersistResult } from './file-provider-full-scan-insert-service'
import type { FileProviderMaintenanceService } from './file-provider-maintenance-service'
import {
  mapFileToIndexedSourceRecord,
  mapWorkerResultToIndexedSourceRecord
} from './file-provider-record-mapper'
import {
  recordRuntimeWriteFailureSnapshot,
  recordRuntimeWriteSnapshot
} from './file-provider-runtime-evidence'

export function filterWorkerResultsForNativeFts(
  group: IndexWorkerFileResult[],
  sourceId: string,
  nativeActive: boolean
): { recordsToPublish: IndexedSourceRecord[]; clearedRecordIds: string[] } {
  const recordsToPublish = nativeActive
    ? group
        .filter(
          (entry) =>
            typeof entry.indexItem.content === 'string' && entry.indexItem.content.trim().length > 0
        )
        .map((entry) => mapWorkerResultToIndexedSourceRecord(entry, sourceId))
    : group.map((entry) => mapWorkerResultToIndexedSourceRecord(entry, sourceId))
  const clearedRecordIds = nativeActive
    ? group
        .filter(
          (entry) =>
            entry.fileUpdate?.content === null &&
            (!entry.indexItem.content || entry.indexItem.content.trim().length === 0)
        )
        .map((entry) => entry.indexItem.itemId)
    : []
  return { recordsToPublish, clearedRecordIds }
}

export async function persistAndPublishFullScanBatchRecords(
  records: UpsertFileRecord[],
  options: FileIndexRunOptions | undefined,
  deps: {
    sourceId: string
    maintenanceService: FileProviderMaintenanceService
    requireRuntimeMutationDelegate: () => FileIndexedSourceRuntimeMutationDelegate
    isNativeActive: () => boolean
    ftsWriteSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
    emitCommittedScanProgress: (
      committedRecordCount: number,
      options?: FileIndexRunOptions,
      cursor?: string
    ) => Promise<void>
  }
): Promise<FileProviderFullScanPersistResult> {
  if (records.length === 0) return { insertedCount: 0 }
  if (records.length > 500) throw new Error('FILE_FULL_SCAN_SLICE_TOO_LARGE')
  const startedAt = performance.now()
  try {
    const result = await deps.maintenanceService.withFileMutationSlice(
      options,
      async (mutationLeaseId) => {
        const acceptedRecords = await deps.maintenanceService.admitScanRecords(records)
        if (acceptedRecords.length === 0) return { persistedCount: 0, metrics: undefined }
        const mutation = deps.requireRuntimeMutationDelegate().applyBatchWithPersistence
        const ftsRecords = deps.isNativeActive()
          ? []
          : acceptedRecords.map((record) => mapFileToIndexedSourceRecord(record, deps.sourceId))
        return await mutation(
          {
            sourceId: deps.sourceId,
            records: ftsRecords,
            mutationLeaseId
          },
          acceptedRecords
        )
      }
    )
    const persistedCount = result.persistedCount
    const metrics = result.metrics
    recordRuntimeWriteSnapshot(deps.ftsWriteSnapshotService, {
      entries: persistedCount,
      reason: 'full-scan.upsert.fused',
      durationMs: performance.now() - startedAt,
      metadata: {
        writeMode: 'fused',
        requestedRows: records.length,
        persistedRows: persistedCount,
        indexedItems: metrics?.indexedItems,
        removedItems: metrics?.removedItems,
        legacyItemIds: metrics?.legacyItemIds,
        workerDurationMs: metrics?.workerDurationMs,
        persistDurationMs: metrics?.persistDurationMs,
        workerCpuMicros: metrics?.workerCpuMicros,
        applyDurationMs: metrics?.applyDurationMs,
        roundTripDurationMs: metrics?.roundTripDurationMs,
        visibilityDurationMs: metrics?.visibilityDurationMs,
        storeBoundary: 'file-persistence-fts'
      }
    })
    await deps.emitCommittedScanProgress(persistedCount, options, records[records.length - 1].path)
    return { insertedCount: persistedCount, workerCpuMicros: metrics?.workerCpuMicros }
  } catch (error) {
    recordRuntimeWriteFailureSnapshot(deps.ftsWriteSnapshotService, {
      error,
      reason: 'full-scan.upsert.fused',
      entries: records.length,
      metadata: {
        writeMode: 'fused',
        requestedRows: records.length,
        acceptedRows: records.length,
        storeBoundary: 'file-persistence-fts'
      }
    })
    throw error
  }
}

export interface ParallelFileSearchDeps {
  isNativeActive: () => boolean
  isContentIndexingEnabled: () => boolean
  searchNativeIfActive: (query: TuffQuery, signal: AbortSignal) => Promise<TuffSearchResult | null>
  searchContent: (query: TuffQuery, signal: AbortSignal) => Promise<TuffSearchResult>
  normalizePath: (filePath: string) => string
}

export async function searchFileProviderWithNativeAndContent(
  query: TuffQuery,
  signal: AbortSignal,
  deps: ParallelFileSearchDeps
): Promise<TuffSearchResult> {
  if (!deps.isNativeActive()) {
    return await deps.searchContent(query, signal)
  }

  if (!deps.isContentIndexingEnabled()) {
    return (
      (await deps.searchNativeIfActive(query, signal)) ?? (await deps.searchContent(query, signal))
    )
  }

  // Always-on Rust NativeFileArena for filename/pinyin/fuzzy recall + SQLite content FTS5
  // running in parallel when content indexing is enabled.
  const [nativeResult, contentResult] = await Promise.all([
    deps.searchNativeIfActive(query, signal),
    deps.searchContent(query, signal).catch(() => null)
  ])
  if (!nativeResult) {
    return contentResult ?? new TuffSearchResultBuilder(query).build()
  }
  if (!contentResult || contentResult.items.length === 0) {
    return nativeResult
  }

  const mergedByKey = new Map<string, TuffItem>()
  for (const item of nativeResult.items) {
    const key = item.meta?.file?.path ? deps.normalizePath(item.meta.file.path) : item.id
    mergedByKey.set(key, item)
  }
  for (const item of contentResult.items) {
    const key = item.meta?.file?.path ? deps.normalizePath(item.meta.file.path) : item.id
    const existing = mergedByKey.get(key)
    if (!existing) {
      mergedByKey.set(key, item)
      continue
    }
    const existingScore = existing.scoring?.final ?? existing.scoring?.match ?? 0
    const incomingScore = item.scoring?.final ?? item.scoring?.match ?? 0
    const incomingFtsScore = item.meta?.extension?.search?.ftsScore ?? 0
    const existingSearchMeta = existing.meta?.extension?.search
    const winner = incomingScore > existingScore ? item : existing
    const mergedSearchMeta = {
      ...(existingSearchMeta ?? {}),
      ...(item.meta?.extension?.search ?? {}),
      ftsScore: Math.max(existingSearchMeta?.ftsScore ?? 0, incomingFtsScore),
      fuzzyScore: Math.max(
        existingSearchMeta?.fuzzyScore ?? 0,
        item.meta?.extension?.search?.fuzzyScore ?? 0
      )
    }
    mergedByKey.set(key, {
      ...winner,
      meta: {
        ...(winner.meta ?? {}),
        extension: {
          ...(winner.meta?.extension ?? {}),
          search: mergedSearchMeta
        }
      }
    })
  }
  const mergedItems = Array.from(mergedByKey.values()).sort(
    (a, b) => (b.scoring?.final ?? 0) - (a.scoring?.final ?? 0)
  )
  return new TuffSearchResultBuilder(query).setItems(mergedItems.slice(0, 50)).build()
}
