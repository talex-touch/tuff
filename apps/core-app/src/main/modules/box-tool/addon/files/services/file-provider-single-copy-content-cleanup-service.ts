/**
 * One-time bounded Plan C migration pass: moves legacy dual-copy `files.content` text into
 * single-copy FTS storage (`search_index`) with a SHA-256 verification digest stored in
 * `file_extensions['content_hash']`.
 *
 * Pages `files` (`type = 'file' AND content IS NOT NULL`, `LIMIT 200` by `id`) and NEVER clears
 * `files.content` unless `search_index_meta.fts_rowid IS NOT NULL` confirms the FTS body exists.
 */
export const FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION = 1

const PAGE_LIMIT = 200

export type FileSingleCopyDocumentLocatorsState = 'ready' | 'pending' | 'complete'

export interface FileSingleCopyContentCandidate {
  id: number
  content?: string
  contentHex?: string
  hasFtsCopy: boolean
}

export interface FileSingleCopyContentMigrationRow {
  id: number
  content?: string
  contentHex?: string
}

export interface FileSingleCopyContentCleanupResult {
  status: 'skipped' | 'completed'
  reason?: 'already-applied' | 'unavailable' | 'locators-pending'
  pages: number
  migrated: number
  skippedNoFts: number
  unmatched: number
  failed: number
}

export interface FileProviderSingleCopyContentCleanupDeps {
  getAppliedVersion: () => Promise<number | null>
  setAppliedVersion: (version: number) => Promise<void>
  isReady: () => boolean
  isStopping?: () => boolean
  getDocumentLocatorsState?: () => Promise<FileSingleCopyDocumentLocatorsState>
  loadPage: (afterId: number, limit: number) => Promise<FileSingleCopyContentCandidate[]>
  migratePage: (rows: FileSingleCopyContentMigrationRow[]) => Promise<number>
  waitForWriteCapacity: () => Promise<void>
  yieldBetweenPages: () => Promise<void>
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

export class FileProviderSingleCopyContentCleanupService {
  constructor(private readonly deps: FileProviderSingleCopyContentCleanupDeps) {}

  async run(): Promise<FileSingleCopyContentCleanupResult> {
    const applied = await this.deps.getAppliedVersion()
    if (applied !== null && applied >= FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION) {
      return {
        status: 'skipped',
        reason: 'already-applied',
        pages: 0,
        migrated: 0,
        skippedNoFts: 0,
        unmatched: 0,
        failed: 0
      }
    }
    if (!this.deps.isReady() || this.deps.isStopping?.()) {
      return {
        status: 'skipped',
        reason: 'unavailable',
        pages: 0,
        migrated: 0,
        skippedNoFts: 0,
        unmatched: 0,
        failed: 0
      }
    }

    const locatorsState: FileSingleCopyDocumentLocatorsState = this.deps.getDocumentLocatorsState
      ? await this.deps.getDocumentLocatorsState()
      : 'ready'
    if (locatorsState === 'pending') {
      return {
        status: 'skipped',
        reason: 'locators-pending',
        pages: 0,
        migrated: 0,
        skippedNoFts: 0,
        unmatched: 0,
        failed: 0
      }
    }

    let pages = 0
    let migrated = 0
    let skippedNoFts = 0
    let unmatched = 0
    let failed = 0
    let stopped = false
    let afterId = 0

    while (!this.deps.isStopping?.()) {
      const rows = await this.deps.loadPage(afterId, PAGE_LIMIT)
      if (rows.length === 0) break

      pages += 1
      afterId = rows[rows.length - 1]!.id

      const convertible: FileSingleCopyContentMigrationRow[] = []
      for (const row of rows) {
        if (row.hasFtsCopy) {
          convertible.push({ id: row.id, content: row.content, contentHex: row.contentHex })
        } else {
          skippedNoFts += 1
        }
      }

      if (convertible.length > 0) {
        if (this.deps.isStopping?.()) {
          stopped = true
          break
        }
        await this.deps.waitForWriteCapacity()
        if (this.deps.isStopping?.()) {
          stopped = true
          break
        }
        try {
          const migratedThisPage = await this.deps.migratePage(convertible)
          migrated += migratedThisPage
          if (migratedThisPage < convertible.length) {
            const pageUnmatched = convertible.length - migratedThisPage
            unmatched += pageUnmatched
            this.deps.logWarn(
              'Single-copy file content cleanup page had unmatched rows; deferring version freeze',
              undefined,
              {
                afterId,
                convertible: convertible.length,
                migrated: migratedThisPage,
                unmatched: pageUnmatched
              }
            )
          }
        } catch (error) {
          failed += convertible.length
          this.deps.logWarn('Failed to migrate legacy files.content page to single copy', error, {
            afterId,
            rows: convertible.length
          })
        }
      }

      await this.deps.yieldBetweenPages()
    }

    if (this.deps.isStopping?.()) {
      stopped = true
    }

    // Freeze version only when no page failed, no convertible row went unmatched, and either
    // every candidate had FTS coverage or `document-locators` already proved unlocated rows
    // have no FTS body (preserving their `files.content` without wedging future boots).
    if (
      failed === 0 &&
      !stopped &&
      unmatched === 0 &&
      (locatorsState === 'complete' || skippedNoFts === 0)
    ) {
      await this.deps.setAppliedVersion(FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION)
    }

    this.deps.logInfo('Single-copy file content cleanup completed', {
      version: FILE_SINGLE_COPY_CONTENT_CLEANUP_VERSION,
      locatorsState,
      pages,
      migrated,
      skippedNoFts,
      unmatched,
      failed,
      stopped
    })
    return { status: 'completed', pages, migrated, skippedNoFts, unmatched, failed }
  }
}
