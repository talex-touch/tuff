import path from 'node:path'
import type {
  FileIndexFailedFilesResult,
  FileIndexStats
} from '@talex-touch/utils/transport/events/types'
import { eq } from 'drizzle-orm'
import { fileIndexProgress, files as filesSchema } from '../../../../../db/schema'
import type { DbUtils } from '../../../../../db/utils'
import type { SearchIndexService } from '../../../search-engine/search-index-service'
import { enterPerfContext } from '../../../../../utils/perf-context'
import { classifyFailedFileIndexError } from './file-provider-record-mapper'

/**
 * The file index's health numbers. Callers go through `FileProvider.getIndexStats()`, which serves
 * one snapshot per second to every reader; this is the uncached read underneath it, answered by the
 * search index's read worker so the main thread never executes it. Lives beside file-provider.ts
 * rather than in it because that file is on the module size ratchet (#343).
 */
export async function computeFileIndexStats(
  searchIndex: Pick<SearchIndexService, 'readFileIndexStats'> | null,
  sourceId: string
): Promise<FileIndexStats> {
  if (!searchIndex) {
    return {
      totalFiles: 0,
      failedFiles: 0,
      skippedFiles: 0,
      completedFiles: 0,
      embeddingCompletedFiles: 0,
      embeddingRows: 0
    }
  }

  // `duration`, not `blocking`: the wait is a worker round trip, so a slow one is not a stall.
  const disposeStats = enterPerfContext('FileProvider.computeIndexStats', {
    sourceId,
    queryCount: 1,
    readHome: 'read-worker'
  })
  try {
    return await searchIndex.readFileIndexStats()
  } finally {
    disposeStats()
  }
}

/**
 * Queries failed file summaries with basename + stable error code only (never raw paths/errors).
 */
export async function queryFailedFileSummaries(
  dbUtils: DbUtils | null
): Promise<FileIndexFailedFilesResult> {
  if (!dbUtils) return { files: [] }
  const db = dbUtils.getFileIndexReadDb()
  const rows = await db
    .select({
      fileId: fileIndexProgress.fileId,
      path: filesSchema.path,
      lastError: fileIndexProgress.lastError,
      updatedAt: fileIndexProgress.updatedAt
    })
    .from(fileIndexProgress)
    .innerJoin(filesSchema, eq(fileIndexProgress.fileId, filesSchema.id))
    .where(eq(fileIndexProgress.status, 'failed'))
    .limit(500)

  return {
    files: rows.map((row) => ({
      fileId: row.fileId,
      fileName: path.basename(row.path),
      errorCode: classifyFailedFileIndexError(row.lastError),
      updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null
    }))
  }
}
