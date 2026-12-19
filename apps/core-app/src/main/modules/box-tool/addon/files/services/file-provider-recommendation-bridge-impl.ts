/**
 * FileRecommendationBridgeImpl — concrete implementation of `FileRecommendationBridge` that
 * is instantiated by `FileProvider` and registered via `registerFileRecommendationBridge`.
 *
 * Dependencies are injected so this file imports nothing from `FileProvider` or
 * `RecommendationEngine`; the registration function (`registerFileRecommendationBridge`) is the
 * only outward coupling, keeping `import-direction.test.ts` green.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileFilterService } from '@talex-touch/utils/common/file-filter-service'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import type {
  ContextualSemanticFileHit,
  FileRecommendationBridge,
  NativeRecommendedFileRecord
} from '../file-recommendation-bridge'
import type { FileProviderNativeIndexService } from './native-index/file-provider-native-index-service'
import type { EmbeddingService } from '../embedding-service'
import type { DbUtils } from '../../../../../db/utils'

// ---------------------------------------------------------------------------
// Dep interface (keeps this module decoupled from full FileProvider type)
// ---------------------------------------------------------------------------

export interface FileRecommendationBridgeImplDeps {
  /** Active native index service (may be null before startup). */
  getNativeIndexService: () => FileProviderNativeIndexService | null
  /** Active embedding service (may be null/undefined when disabled). */
  getEmbeddingService: () => EmbeddingService | null | undefined
  /** Active DB utils (may be null before database is ready). */
  getDbUtils: () => DbUtils | null
  /** Provider-level path admission check (watch-roots + filter policy). */
  isPathAdmitted: (filePath: string) => boolean
  /** Provider-level path normalizer. */
  normalizePath: (rawPath: string) => string
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default minimum cosine similarity score for semantic hits. */
const DEFAULT_MIN_SCORE = 0.42

/** Max concurrent `fs.lstat` calls per lookup batch. */
const LSTAT_CONCURRENCY = 8

// ---------------------------------------------------------------------------
// Helper: bounded concurrent execution of async tasks
// ---------------------------------------------------------------------------

async function runConcurrent<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let index = 0
  async function worker() {
    while (index < tasks.length) {
      const i = index++
      results[i] = await tasks[i]()
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker))
  return results
}

// ---------------------------------------------------------------------------
// Helper: stat a single path → NativeRecommendedFileRecord | null
// ---------------------------------------------------------------------------

function toRealPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  return normalizeFsPath(trimmed)
}

async function statToRecord(
  fullPath: string,
  normalizeCompareKey: (rawPath: string) => string
): Promise<NativeRecommendedFileRecord | null> {
  try {
    const stat = await fs.lstat(fullPath)
    if (stat.isSymbolicLink()) return null
    const isDir = stat.isDirectory()
    const isFile = typeof stat.isFile === 'function' ? stat.isFile() : !isDir
    if (!isFile && !isDir) return null
    let resolvedPath = fullPath
    if (typeof fs.realpath === 'function') {
      try {
        const realPath = normalizeFsPath(await fs.realpath(fullPath))
        // Heal case-only differences (e.g. legacy lowercased usage_stats/WAL paths on macOS)
        // without rewriting temp/alias symlink prefixes like /var -> /private/var.
        if (realPath && normalizeCompareKey(realPath) === normalizeCompareKey(fullPath)) {
          resolvedPath = realPath
        }
      } catch {
        // Keep lstat-verified path when realpath is unavailable.
      }
    }
    const birthtimeMs = stat.birthtime?.getTime()
    const createdAt =
      typeof birthtimeMs === 'number' && Number.isFinite(birthtimeMs) && birthtimeMs > 0
        ? stat.birthtime
        : stat.ctime
    return {
      path: resolvedPath,
      name: path.basename(resolvedPath),
      extension: path.extname(resolvedPath).replace(/^\./, ''),
      size: isDir ? null : stat.size,
      mtime: stat.mtime,
      ctime: createdAt,
      isDir
    }
  } catch {
    return null
  }
}

interface RecentArenaItemLike {
  path: string
  mtimeSec?: number
  mtimeMs?: number
  isDir: boolean
}

async function readRecentArenaItems(
  nativeService: FileProviderNativeIndexService,
  limit: number
): Promise<RecentArenaItemLike[] | null> {
  if (typeof nativeService.listRecentArenaFiles === 'function') {
    return await nativeService.listRecentArenaFiles(limit)
  }
  const legacyArena =
    (
      nativeService as unknown as {
        arena?: {
          search: (q: string, opts: object) => Promise<{ items: RecentArenaItemLike[] }>
        } | null
      }
    ).arena ?? null
  if (!legacyArena) return null
  const outcome = await legacyArena.search('', { limit, typeFilter: 'file' })
  return outcome.items
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export class FileRecommendationBridgeImpl implements FileRecommendationBridge {
  constructor(private readonly deps: FileRecommendationBridgeImplDeps) {}

  // -------------------------------------------------------------------------
  // lookupFilesByPaths
  // -------------------------------------------------------------------------

  async lookupFilesByPaths(
    paths: readonly string[]
  ): Promise<Map<string, NativeRecommendedFileRecord>> {
    const result = new Map<string, NativeRecommendedFileRecord>()
    if (paths.length === 0) return result

    const admitted: Array<{ requested: string; fsPath: string }> = []
    for (const raw of paths) {
      const fsPath = toRealPath(raw)
      if (!fsPath || !this.deps.isPathAdmitted(fsPath)) continue
      const name = path.basename(fsPath)
      const extension = path.extname(fsPath).replace(/^\./, '')
      if (
        fileFilterService.getManualIndexExclusionReason({ path: fsPath, name, extension }) !== null
      ) {
        continue
      }
      admitted.push({ requested: raw, fsPath })
    }

    // Bounded concurrent lstat
    const records = await runConcurrent(
      admitted.map((entry) => () => statToRecord(entry.fsPath, this.deps.normalizePath)),
      LSTAT_CONCURRENCY
    )

    for (let i = 0; i < admitted.length; i++) {
      const record = records[i]
      if (!record) continue
      result.set(admitted[i]!.requested, record)
      if (record.path !== admitted[i]!.requested) {
        result.set(record.path, record)
      }
    }

    return result
  }

  // -------------------------------------------------------------------------
  // listRecentFiles
  // -------------------------------------------------------------------------

  async listRecentFiles(options: {
    createdAfterMs?: number
    modifiedAfterMs?: number
    limit: number
    acceptPath?: (filePath: string) => boolean
  }): Promise<NativeRecommendedFileRecord[]> {
    const { limit, createdAfterMs, modifiedAfterMs, acceptPath } = options
    if (limit <= 0) return []

    const nativeService = this.deps.getNativeIndexService()

    // Fast path: merge live FSEvents-observed newly created files (including downloads whose
    // server/archive mtime is older than createdAfterMs) with native arena recency scan.
    if (nativeService?.isReady()) {
      try {
        // Fetch a wider RAM slice so noisy non-recommendable files don't starve real candidates
        // before bounded lazy `fs.lstat` runs.
        const fetchLimit = Math.min(Math.max(limit * 8, 512), 2000)
        const observedItems =
          typeof nativeService.getRecentObservedFiles === 'function'
            ? nativeService.getRecentObservedFiles(Math.max(limit * 4, 64))
            : []
        const arenaItems = await readRecentArenaItems(nativeService, fetchLimit)
        if (arenaItems || observedItems.length > 0) {
          interface StatCandidate {
            path: string
            mtimeEpoch: number | undefined
            ignoreModifiedAfter: boolean
          }
          const observedCandidates: StatCandidate[] = []
          const arenaCandidates: StatCandidate[] = []
          const seenKeys = new Set<string>()
          const tryAdmitCandidate = (
            target: StatCandidate[],
            rawPath: string,
            mtimeEpoch: number | undefined,
            ignoreModifiedAfter: boolean
          ): void => {
            if (
              !ignoreModifiedAfter &&
              modifiedAfterMs != null &&
              mtimeEpoch != null &&
              mtimeEpoch + 1_000 < modifiedAfterMs
            ) {
              return
            }
            const realPath = toRealPath(rawPath)
            const key = realPath ? this.deps.normalizePath(realPath) : ''
            if (!realPath || !key || seenKeys.has(key)) return
            if (!this.deps.isPathAdmitted(realPath)) return
            const name = path.basename(realPath)
            const extension = path.extname(realPath).replace(/^\./, '')
            if (
              fileFilterService.getManualIndexExclusionReason({
                path: realPath,
                name,
                extension
              }) !== null
            ) {
              return
            }
            if (acceptPath && !acceptPath(realPath)) return
            seenKeys.add(key)
            target.push({ path: realPath, mtimeEpoch, ignoreModifiedAfter })
          }

          // Live FSEvents-observed creations retain capacity even with preserved old `mtime`.
          for (const observed of observedItems) {
            if (createdAfterMs != null && observed.ctimeMs < createdAfterMs) continue
            tryAdmitCandidate(
              observedCandidates,
              observed.path,
              observed.mtimeMs,
              createdAfterMs != null
            )
          }

          for (const item of arenaItems ?? []) {
            if (item.isDir) continue
            // NativeFileArena stores integer `mtime_sec` (floored to whole seconds), so apply 1s tolerance.
            const mtimeEpoch =
              item.mtimeMs ?? (item.mtimeSec != null ? item.mtimeSec * 1000 : undefined)
            tryAdmitCandidate(arenaCandidates, item.path, mtimeEpoch, false)
          }

          const totalCandidates = observedCandidates.length + arenaCandidates.length

          // If createdAfterMs is requested, inspect a balanced bounded lstat pool from both
          // live-observed creations and Arena recency candidates so neither pool can starve the other.
          if (createdAfterMs != null && totalCandidates > 0) {
            const maxStatCandidates = Math.min(totalCandidates, Math.max(limit * 4, 64))
            const arenaReserve = Math.min(arenaCandidates.length, Math.floor(maxStatCandidates / 2))
            const observedTake = Math.min(
              observedCandidates.length,
              maxStatCandidates - arenaReserve
            )
            const arenaTake = Math.min(arenaCandidates.length, maxStatCandidates - observedTake)
            const slice = [
              ...observedCandidates.slice(0, observedTake),
              ...arenaCandidates.slice(0, arenaTake)
            ]
            const records: NativeRecommendedFileRecord[] = []
            const waveResults = await runConcurrent(
              slice.map((c) => () => statToRecord(c.path, this.deps.normalizePath)),
              LSTAT_CONCURRENCY
            )
            for (let i = 0; i < waveResults.length; i += 1) {
              const record = waveResults[i]
              const candidate = slice[i]
              if (!record || record.isDir) continue
              if (record.ctime.getTime() < createdAfterMs) continue
              if (
                !candidate?.ignoreModifiedAfter &&
                modifiedAfterMs != null &&
                record.mtime.getTime() < modifiedAfterMs
              ) {
                continue
              }
              records.push(record)
            }
            if (records.length > 0) {
              records.sort((a, b) => b.ctime.getTime() - a.ctime.getTime())
              return records.slice(0, limit)
            }
            // Fall through to DB if arena+lstat produced nothing.
          } else {
            // No ctime filter — return directly from arena without lstat.
            const records: NativeRecommendedFileRecord[] = []
            for (const c of [...observedCandidates, ...arenaCandidates]) {
              const mtime = c.mtimeEpoch != null ? new Date(c.mtimeEpoch) : new Date(0)
              records.push({
                path: c.path,
                name: path.basename(c.path),
                extension: path.extname(c.path).replace(/^\./, ''),
                size: null, // arena doesn't carry size; use lookupFilesByPaths when needed
                mtime,
                ctime: new Date(0), // not available without lstat
                isDir: false
              })
              if (records.length >= limit) break
            }
            return records
          }
        }
      } catch (error) {
        this.deps.logWarn('FileRecommendationBridge: arena recent-files lookup failed', error)
      }
    }

    // Fallback: query the SQLite index (available when content indexing is active).
    const dbUtils = this.deps.getDbUtils()
    if (dbUtils) {
      try {
        const createdAfter = createdAfterMs ? new Date(createdAfterMs) : new Date(0)
        const rows = await dbUtils.getRecentlyCreatedFiles(createdAfter, limit * 2)
        const records: NativeRecommendedFileRecord[] = []
        for (const row of rows) {
          const realPath = toRealPath(row.path)
          if (!realPath || !this.deps.isPathAdmitted(realPath)) continue
          if (acceptPath && !acceptPath(realPath)) continue

          const ctimeEpoch =
            row.ctime instanceof Date ? row.ctime.getTime() : Number(row.ctime ?? 0)
          if (createdAfterMs && ctimeEpoch < createdAfterMs) continue

          const rowRecord = row as unknown as { size?: number | null; isDir?: boolean }
          records.push({
            path: realPath,
            name: path.basename(realPath),
            extension: path.extname(realPath).replace(/^\./, ''),
            size: rowRecord.size ?? null,
            mtime: new Date(0), // mtime not in this query projection
            ctime: new Date(ctimeEpoch),
            isDir: rowRecord.isDir ?? false
          })

          if (records.length >= limit) break
        }
        return records
      } catch (error) {
        this.deps.logWarn('FileRecommendationBridge: DB recent-files lookup failed', error)
      }
    }

    return []
  }

  // -------------------------------------------------------------------------
  // recallSemanticFiles
  // -------------------------------------------------------------------------

  async recallSemanticFiles(
    queryText: string,
    options: { limit: number; minScore?: number; signal?: AbortSignal }
  ): Promise<ContextualSemanticFileHit[]> {
    const { limit, minScore = DEFAULT_MIN_SCORE, signal } = options

    if (!queryText.trim() || limit <= 0 || signal?.aborted) return []

    const embeddingService = this.deps.getEmbeddingService()
    // Return empty immediately when unavailable — no cold model downloads.
    if (!embeddingService) return []

    // EmbeddingService.semanticSearch already guards: closed, getUsageLimitPause, etc.
    let rawResults: Array<{ sourceId: string; score: number; contentHash?: string | null }>
    try {
      rawResults = await embeddingService.semanticSearch(queryText, limit, signal)
    } catch (error) {
      if (!signal?.aborted) {
        this.deps.logWarn('FileRecommendationBridge: semantic search failed', error)
      }
      return []
    }

    if (signal?.aborted || rawResults.length === 0) return []

    // Filter by minScore.
    const qualifying = rawResults.filter((r) => r.score >= minScore)
    if (qualifying.length === 0) return []

    // Resolve sourceId (numeric file id string) → live file path via DB.
    // Use getFilesByPaths is not applicable here (we have IDs not paths). Instead, resolve
    // paths from the embedding results by matching them against getFilesByBundleIds or inline.
    // Since DbUtils doesn't expose getFilesByIds directly, we resolve via path hints when
    // available, or fall back to returning hits with path=sourceId for callers to resolve.
    const dbUtils = this.deps.getDbUtils()
    const hits: ContextualSemanticFileHit[] = []

    // Best-effort: use getDbUtils internal read db for ID→path resolution via getFilesByBundleIds
    // pattern. We access the underlying read db via (dbUtils as any).
    if (dbUtils) {
      try {
        const dbLike = dbUtils as unknown as {
          getFileIndexReadDb?: () => ReturnType<DbUtils['getFileIndexReadDb']>
          _readDb?: ReturnType<DbUtils['getFileIndexReadDb']>
        }
        const resolveDb = dbLike.getFileIndexReadDb?.() ?? dbLike._readDb
        if (resolveDb) {
          const { inArray: inArr } = await import('drizzle-orm')
          const { files: filesSchema } = await import('../../../../../db/schema')
          const fileIds = qualifying
            .map((r) => Number(r.sourceId))
            .filter((id) => !isNaN(id) && id > 0)
          if (fileIds.length > 0) {
            const rows: Array<{ id: number; path: string }> = await resolveDb
              .select({ id: filesSchema.id, path: filesSchema.path })
              .from(filesSchema)
              .where(inArr(filesSchema.id, fileIds))
            const idToPath = new Map<number, string>(rows.map((r) => [r.id, r.path]))
            for (const item of qualifying) {
              const fileId = Number(item.sourceId)
              const filePath = idToPath.get(fileId)
              if (!filePath) continue
              const realPath = toRealPath(filePath)
              if (!realPath || !this.deps.isPathAdmitted(realPath)) continue
              hits.push({ path: realPath, score: item.score, contentHash: item.contentHash })
            }
          }
        }
      } catch (error) {
        if (!signal?.aborted) {
          this.deps.logWarn('FileRecommendationBridge: DB path resolution failed', error)
        }
      }
    }

    return hits
  }
}
