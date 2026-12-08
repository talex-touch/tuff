import type {
  IndexedFileSourceRecordRow,
  IndexedSourceDelta,
  IndexedSourceReconcileRequest,
  IndexedSourceReconcileResult,
  IndexedSourceRecord,
  IndexedSourceRoot,
  IndexedSourceWatchEvent
} from '@talex-touch/utils/search'
import {
  FILE_SCAN_MAX_DEPTH,
  type FileScanOptions
} from '@talex-touch/utils/common/file-scan-constants'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileScanRunStats } from '../workers/file-scan-worker-client'
import type { ScannedFileInfo } from '../types'
import type { FileIndexRunOptions } from '../file-provider-index-contracts'
import type { FileProviderReconciliationDbRecord } from './file-provider-reconciliation-run-service'
import type { FileProviderIncrementalChangeEntry } from './file-provider-incremental-write-service'
import {
  FILE_WATCH_SUBTREE_RECONCILE_REASON,
  FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS,
  FileWatchSubtreeService
} from './file-watch-subtree-service'
import {
  findLinkedWorktreeHolding,
  getDirectoryTraversalExclusionReasonBelowRoots
} from '../file-traversal-policy'
import type { files as filesSchema } from '../../../../../db/schema'
import { createLogger, type Primitive } from '../../../../../utils/logger'
import type { IndexedWriteDeleteExecutorResult } from '../../../search-engine/indexing-write-delete-executor-service'
import { isTransientSubtreeReadError } from '../../../search-engine/file-subtree-reads'
import type { SearchIndexService } from '../../../search-engine/search-index-service'

export interface FileProviderWatchSubtreeReconcileDeps {
  sourceId: string
  /** Reads the sweep's bound and pages through the read worker; null while the index is unavailable. */
  getSearchIndex: () => Pick<
    SearchIndexService,
    'readFileSubtreeBound' | 'readFileSubtreePage'
  > | null
  getWatchPaths: () => readonly string[]
  isShuttingDown: () => boolean
  ensureFileSystemWatchers: () => Promise<void>
  isWithinWatchRoots: (rawPath: string) => boolean
  isStaleIndexPath: (rawPath: string) => boolean
  getWatchDepthForPath: (watchPath: string) => number
  mapFileToIndexedSourceRecord: (record: IndexedFileSourceRecordRow) => IndexedSourceRecord
  scanDirectoryBatchesWithWorker: (
    dirPath: string,
    excludePathsSet?: Set<string>,
    signal?: AbortSignal,
    onStats?: (stats: FileScanRunStats) => void,
    options?: FileScanOptions
  ) => AsyncIterable<ScannedFileInfo[]>
  buildFileRecord: (
    rawPath: string,
    options?: { manualForce?: boolean }
  ) => Promise<typeof filesSchema.$inferInsert | null>
  handleIncrementalDeletes: (
    paths: string[],
    options: FileIndexRunOptions
  ) => Promise<IndexedWriteDeleteExecutorResult<FileProviderReconciliationDbRecord>>
  handleIncrementalAddsOrChanges: (
    entries: FileProviderIncrementalChangeEntry[],
    options?: { dispatchSideEffects?: boolean }
  ) => Promise<void>
  persistSubtreeRecords: (
    records: ScannedFileInfo[],
    options: FileIndexRunOptions
  ) => Promise<{ added: number; changed: number }>
  deleteReconciledRecords: (
    records: FileProviderReconciliationDbRecord[],
    options: FileIndexRunOptions
  ) => Promise<
    IndexedWriteDeleteExecutorResult<FileProviderReconciliationDbRecord> & { deferred: boolean }
  >
  pathAbsenceEvidence: (path: string) => Promise<'missing' | 'present' | 'unavailable'>
  canContinue: (options: FileIndexRunOptions) => boolean
  persistMissingScope: (scope: string) => Promise<void>
  getMissingCursor: (scope: string) => Promise<number>
  saveMissingCursor: (scope: string, cursor: number) => Promise<void>
  finishMissingScope: (scope: string) => Promise<void>
  resumeMaintenance: () => void
  /** Replaces the `.git` file read; for tests. */
  isLinkedWorktreeRoot?: (directoryPath: string) => Promise<boolean>
  /** Replaces directory listing for project-marker checks; for tests. */
  readdir?: (directoryPath: string) => Promise<string[]>
  /** Identifies broad watch-root scopes subject to back-to-back root scan cooldown. */
  isWatchRoot?: (normalizedScope: string) => boolean
  /** Cooldown window (ms) between whole-root scans; defaults to 10 minutes. Set 0 to disable. */
  rootCooldownMs?: number
  /** Clock (ms) for root cooldown checks and deferred timer calculations; defaults to `Date.now`. */
  rootCooldownNow?: () => number
  /** Optional external store for root scan timestamps (defaults to per-instance state). */
  rootCooldownState?: Map<string, number>
  /** Optional warning logger; defaults to the FileProvider WatchSubtreeReconcile logger. */
  logWarn?: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
  /** Base backoff delay (ms) for retrying failed deferred broad-root reconciles; defaults to 30s. */
  deferredRootRetryBaseMs?: number
  /** Maximum retry attempts for failed deferred broad-root reconciles; defaults to 3. */
  deferredRootMaxRetries?: number
}

interface PendingDeferredRootReconcile {
  root: IndexedSourceRoot
  reason?: string
  dueAt: number
  retryAttempt: number
  seq: number
}

const MAX_DEFERRED_ROOT_RECONCILES = 64
export const DEFERRED_ROOT_RECONCILE_RETRY_BASE_MS = 30_000
export const DEFERRED_ROOT_RECONCILE_MAX_RETRIES = 3

const watchSubtreeReconcileLog = createLogger('FileProvider').child('WatchSubtreeReconcile')

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { name?: unknown; code?: unknown }
  return record.name === 'AbortError' || record.code === 'ABORT_ERR'
}

export class FileProviderWatchSubtreeReconcileService {
  private readonly rootCooldownState: Map<string, number>
  private readonly pendingDeferredRoots = new Map<string, PendingDeferredRootReconcile>()
  private deferredScheduleSeq = 0
  private deferredRootTimer: NodeJS.Timeout | null = null
  private deferredRootTimerDueAt: number | null = null
  private deferredFlushInFlight: Promise<void> | null = null
  private deferredAbortController: AbortController | null = null
  private stopping = false
  private disposed = false

  constructor(private readonly deps: FileProviderWatchSubtreeReconcileDeps) {
    this.rootCooldownState = deps.rootCooldownState ?? new Map<string, number>()
  }

  public getDeferredRootCount(): number {
    return this.pendingDeferredRoots.size
  }

  public async waitForDeferredReconciles(): Promise<void> {
    await this.deferredFlushInFlight?.catch(() => undefined)
  }

  public dispose(): void {
    this.disposed = true
    this.clearDeferredRootTimer()
    this.pendingDeferredRoots.clear()
    this.deferredAbortController?.abort(new Error('FILE_WATCH_SUBTREE_RECONCILE_DISPOSED'))
    this.deferredAbortController = null
  }

  public async stop(): Promise<void> {
    this.stopping = true
    this.clearDeferredRootTimer()
    this.pendingDeferredRoots.clear()
    this.deferredAbortController?.abort(new Error('FILE_WATCH_SUBTREE_RECONCILE_STOPPED'))
    this.deferredAbortController = null
    try {
      await this.deferredFlushInFlight?.catch(() => undefined)
    } finally {
      this.stopping = false
    }
  }

  async reconcile(request: IndexedSourceReconcileRequest): Promise<IndexedSourceReconcileResult> {
    const startedAt = Date.now()
    const maintenanceDeadlineAt = performance.now() + 1_500
    await this.deps.ensureFileSystemWatchers()
    let added = 0
    let changed = 0
    let deleted = 0
    let skipped = 0
    for (const root of request.roots ?? []) {
      request.signal?.throwIfAborted()
      if (
        root.sourceId !== this.deps.sourceId ||
        !this.deps.isWithinWatchRoots(root.path) ||
        this.deps.isStaleIndexPath(root.path) ||
        // The walk starts at the scope, and a walk checks neither its start nor what is above it.
        (await getDirectoryTraversalExclusionReasonBelowRoots(
          root.path,
          this.deps.getWatchPaths(),
          this.deps.readdir
        )) !== null ||
        (await findLinkedWorktreeHolding(
          root.path,
          this.deps.getWatchPaths(),
          this.deps.isLinkedWorktreeRoot
        ))
      ) {
        skipped += 1
        continue
      }
      const options: FileIndexRunOptions = {
        maintenance: true,
        signal: request.signal,
        onRecordBatch: request.onRecordBatch,
        maintenanceDeadlineAt
      }
      let small = false
      let deferredByCooldown = false
      const reconcileStartSeq = this.deferredScheduleSeq
      const normalizeScopePath = (rawPath: string): string => normalizeFsPath(path.resolve(rawPath))
      const service = new FileWatchSubtreeService<
        ScannedFileInfo,
        FileProviderReconciliationDbRecord
      >({
        normalizePath: normalizeScopePath,
        isAdmitted: (rawPath) =>
          this.deps.isWithinWatchRoots(rawPath) && !this.deps.isStaleIndexPath(rawPath),
        pathExists: async (rawPath, signal) => {
          signal?.throwIfAborted()
          const evidence = await this.deps.pathAbsenceEvidence(rawPath)
          if (evidence === 'unavailable') throw new Error('FILE_WATCH_SUBTREE_PATH_UNAVAILABLE')
          return evidence === 'present'
        },
        scan: (scope, signal) => this.scanSubtree(scope, signal),
        upsert: (_scope, records, signal) =>
          this.deps.persistSubtreeRecords(records, { ...options, signal }),
        getHighWaterMark: async (scope, signal) => {
          signal?.throwIfAborted()
          const searchIndex = this.deps.getSearchIndex()
          if (!searchIndex) throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
          const bound = await searchIndex.readFileSubtreeBound(scope, signal)
          small = bound.small
          return bound.highWaterMark
        },
        readPage: async (scope, afterId, throughId, limit, signal) => {
          signal?.throwIfAborted()
          const searchIndex = this.deps.getSearchIndex()
          if (!searchIndex) throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
          return await searchIndex.readFileSubtreePage(
            scope,
            small,
            afterId,
            throughId,
            limit,
            signal
          )
        },
        deleteRecords: async (records, signal) => {
          const result = await this.deps.deleteReconciledRecords(records, { ...options, signal })
          return { deletedCount: result.deleted.length, deferred: result.deferred }
        },
        beginMissingSweep: (scope) => this.deps.persistMissingScope(scope),
        loadCursor: (scope) => this.deps.getMissingCursor(scope),
        saveCursor: (scope, cursor) => this.deps.saveMissingCursor(scope, cursor),
        finishMissingSweep: (scope) => this.deps.finishMissingScope(scope),
        canContinue: () => this.deps.canContinue(options),
        isTransientReadFailure: isTransientSubtreeReadError,
        isWatchRoot: this.deps.isWatchRoot,
        rootCooldownMs: this.deps.rootCooldownMs,
        rootCooldownNow: () => this.getRootCooldownNow(),
        rootCooldownState: this.rootCooldownState,
        onRootCooldownDeferred: ({ scope, dueAt }) => {
          deferredByCooldown = true
          this.scheduleDeferredRootReconcile(scope, root, request.reason, dueAt)
        }
      })
      const result = await service.execute(root.path, { signal: request.signal, batchSize: 64 })
      added += result.added
      changed += result.changed
      deleted += result.deleted
      skipped += result.skipped
      if (!deferredByCooldown) {
        this.clearPendingDeferredRoot(normalizeScopePath(root.path), reconcileStartSeq)
        if (result.deferred) this.deps.resumeMaintenance()
      }
    }
    return {
      sourceId: this.deps.sourceId,
      added,
      changed,
      deleted,
      skipped,
      errors: 0,
      // Fused producer commits already crossed visibility and published. Returning
      // delete deltas here would delete the same FTS documents a second time.
      deltas: [],
      startedAt,
      completedAt: Date.now(),
      reason: request.reason
    }
  }

  async handleWatchEvent(event: IndexedSourceWatchEvent): Promise<IndexedSourceDelta[]> {
    if (this.deps.isShuttingDown() || !this.deps.isWithinWatchRoots(event.path)) return []
    if (event.action === 'delete') {
      await this.deps.handleIncrementalDeletes([event.path], {
        maintenance: false,
        mutationLeaseId: event.mutationLeaseId
      })
      return []
    }
    await this.deps.handleIncrementalAddsOrChanges(
      [[event.path, { action: event.action, rawPath: event.path }]],
      { dispatchSideEffects: false }
    )
    const row = await this.deps.buildFileRecord(event.path)
    if (!row) return []
    const record = this.deps.mapFileToIndexedSourceRecord(row)
    return [
      {
        sourceId: this.deps.sourceId,
        action: event.action,
        record,
        stableKey: record.stableKey,
        path: event.path,
        reason: 'file-provider-watch-event'
      }
    ]
  }

  private async *scanSubtree(
    scope: string,
    signal?: AbortSignal
  ): AsyncIterable<ScannedFileInfo[]> {
    signal?.throwIfAborted()
    const stats = await fs.lstat(scope)
    if (stats.isSymbolicLink()) throw new Error('FILE_WATCH_SUBTREE_SYMBOLIC_LINK')
    if (!stats.isDirectory()) {
      const row = await this.deps.buildFileRecord(scope)
      if (row) yield [row as ScannedFileInfo]
      return
    }
    const outcome: { stats: FileScanRunStats | null } = { stats: null }
    yield* this.deps.scanDirectoryBatchesWithWorker(
      scope,
      undefined,
      signal,
      (value) => {
        outcome.stats = value
      },
      { maxDepth: this.remainingWatchDepth(scope) }
    )
    signal?.throwIfAborted()
    if (!outcome.stats || outcome.stats.errorCount > 0)
      throw new Error('FILE_WATCH_SUBTREE_SCAN_INCOMPLETE')
  }

  private isDeferredSchedulingStopped(): boolean {
    return this.disposed || this.stopping || this.deps.isShuttingDown()
  }

  private getRootCooldownNow(): number {
    return this.deps.rootCooldownNow ? this.deps.rootCooldownNow() : Date.now()
  }

  private getDeferredRootMaxRetries(): number {
    const raw = this.deps.deferredRootMaxRetries
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(0, Math.floor(raw))
    }
    return DEFERRED_ROOT_RECONCILE_MAX_RETRIES
  }

  private computeDeferredRetryDelayMs(attempt: number): number {
    const rawBase = this.deps.deferredRootRetryBaseMs
    const baseMs =
      typeof rawBase === 'number' && Number.isFinite(rawBase) && rawBase > 0
        ? rawBase
        : DEFERRED_ROOT_RECONCILE_RETRY_BASE_MS
    const effectiveCooldownMs = Math.max(
      0,
      this.deps.rootCooldownMs ?? FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS
    )
    const exponentialDelayMs = baseMs * 2 ** Math.max(0, attempt - 1)
    const boundedDelayMs =
      effectiveCooldownMs > 0
        ? Math.min(exponentialDelayMs, effectiveCooldownMs)
        : exponentialDelayMs
    return Math.max(1, Math.round(boundedDelayMs))
  }

  private logWarn(message: string, error?: unknown, meta?: Record<string, unknown>): void {
    if (this.deps.logWarn) {
      this.deps.logWarn(message, error, meta)
      return
    }
    const primitiveMeta: Record<string, Primitive> = {}
    if (meta) {
      for (const [key, value] of Object.entries(meta)) {
        if (
          value === null ||
          value === undefined ||
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          primitiveMeta[key] = value
        }
      }
    }
    watchSubtreeReconcileLog.warn(message, {
      error,
      ...(Object.keys(primitiveMeta).length > 0 ? { meta: primitiveMeta } : {})
    })
  }

  private evictExcessPendingDeferredRoots(): void {
    while (this.pendingDeferredRoots.size > MAX_DEFERRED_ROOT_RECONCILES) {
      const oldest = this.pendingDeferredRoots.keys().next().value
      if (oldest === undefined) break
      this.pendingDeferredRoots.delete(oldest)
    }
  }

  private scheduleDeferredRootReconcile(
    normalizedScope: string,
    root: IndexedSourceRoot,
    reason: string | undefined,
    dueAt: number
  ): void {
    if (this.isDeferredSchedulingStopped()) {
      return
    }
    const nextSeq = ++this.deferredScheduleSeq
    const existing = this.pendingDeferredRoots.get(normalizedScope)
    if (existing) {
      existing.root = { ...root }
      existing.reason = reason ?? existing.reason
      existing.seq = nextSeq
      if (dueAt < existing.dueAt) {
        existing.dueAt = dueAt
      }
    } else {
      this.pendingDeferredRoots.set(normalizedScope, {
        root: { ...root },
        reason,
        dueAt,
        retryAttempt: 0,
        seq: nextSeq
      })
      this.evictExcessPendingDeferredRoots()
    }
    this.armDeferredRootTimer(this.getRootCooldownNow())
  }

  private handleDeferredRootReconcileFailure(
    normalizedScope: string,
    entry: PendingDeferredRootReconcile,
    error: unknown
  ): void {
    const maxRetries = this.getDeferredRootMaxRetries()
    const nextAttempt = entry.retryAttempt + 1
    if (nextAttempt > maxRetries) {
      this.logWarn(
        'Deferred broad-root reconcile exhausted retry attempts; waiting for next event or maintenance pass',
        error,
        {
          attempts: nextAttempt,
          maxRetries,
          reason: entry.reason ?? FILE_WATCH_SUBTREE_RECONCILE_REASON
        }
      )
      return
    }

    const delayMs = this.computeDeferredRetryDelayMs(nextAttempt)
    const retryDueAt = this.getRootCooldownNow() + delayMs
    this.logWarn('Deferred broad-root reconcile failed; scheduling bounded retry', error, {
      attempt: nextAttempt,
      maxRetries,
      delayMs,
      reason: entry.reason ?? FILE_WATCH_SUBTREE_RECONCILE_REASON
    })

    const existing = this.pendingDeferredRoots.get(normalizedScope)
    if (existing) {
      // A fresh request for the same root arrived while this attempt was in flight:
      // keep the fresher root/reason, honor the earlier due time, and retain bounded retryAttempt.
      existing.reason = existing.reason ?? entry.reason
      if (retryDueAt < existing.dueAt) {
        existing.dueAt = retryDueAt
      }
      existing.retryAttempt = Math.max(existing.retryAttempt, nextAttempt)
    } else {
      this.pendingDeferredRoots.set(normalizedScope, {
        root: { ...entry.root },
        reason: entry.reason,
        dueAt: retryDueAt,
        retryAttempt: nextAttempt,
        seq: ++this.deferredScheduleSeq
      })
      this.evictExcessPendingDeferredRoots()
    }
  }

  private clearPendingDeferredRoot(normalizedScope: string, maxSeq?: number): void {
    const existing = this.pendingDeferredRoots.get(normalizedScope)
    if (!existing || (maxSeq !== undefined && existing.seq > maxSeq)) {
      return
    }
    this.pendingDeferredRoots.delete(normalizedScope)
    if (this.pendingDeferredRoots.size === 0) {
      this.clearDeferredRootTimer()
    } else {
      this.armDeferredRootTimer(this.getRootCooldownNow())
    }
  }

  private clearDeferredRootTimer(): void {
    if (this.deferredRootTimer) {
      clearTimeout(this.deferredRootTimer)
      this.deferredRootTimer = null
    }
    this.deferredRootTimerDueAt = null
  }

  private armDeferredRootTimer(now: number): void {
    if (this.isDeferredSchedulingStopped() || this.pendingDeferredRoots.size === 0) {
      this.clearDeferredRootTimer()
      if (this.isDeferredSchedulingStopped()) {
        this.pendingDeferredRoots.clear()
      }
      return
    }
    let earliestDueAt = Number.POSITIVE_INFINITY
    for (const entry of this.pendingDeferredRoots.values()) {
      if (entry.dueAt < earliestDueAt) {
        earliestDueAt = entry.dueAt
      }
    }
    if (
      this.deferredRootTimer !== null &&
      this.deferredRootTimerDueAt !== null &&
      this.deferredRootTimerDueAt <= earliestDueAt
    ) {
      return
    }
    this.clearDeferredRootTimer()
    const delayMs = Math.max(1, earliestDueAt - now)
    this.deferredRootTimerDueAt = earliestDueAt
    this.deferredRootTimer = setTimeout(() => {
      this.deferredRootTimer = null
      this.deferredRootTimerDueAt = null
      void this.flushDueDeferredRootReconciles()
    }, delayMs)
    this.deferredRootTimer.unref?.()
  }

  private async flushDueDeferredRootReconciles(): Promise<void> {
    if (this.isDeferredSchedulingStopped()) {
      this.clearDeferredRootTimer()
      this.pendingDeferredRoots.clear()
      return
    }
    if (this.deferredFlushInFlight) {
      await this.deferredFlushInFlight.catch(() => undefined)
      if (this.isDeferredSchedulingStopped()) {
        this.clearDeferredRootTimer()
        this.pendingDeferredRoots.clear()
        return
      }
    }

    const now = this.getRootCooldownNow()
    const dueEntries: Array<{ key: string; entry: PendingDeferredRootReconcile }> = []
    for (const [key, entry] of this.pendingDeferredRoots) {
      if (now >= entry.dueAt) {
        this.pendingDeferredRoots.delete(key)
        dueEntries.push({ key, entry })
      }
    }
    if (dueEntries.length === 0) {
      this.armDeferredRootTimer(now)
      return
    }

    const run = (async () => {
      const abortController = new AbortController()
      this.deferredAbortController = abortController
      try {
        for (const { key, entry } of dueEntries) {
          if (this.isDeferredSchedulingStopped() || abortController.signal.aborted) {
            break
          }
          try {
            await this.reconcile({
              sourceId: this.deps.sourceId,
              roots: [entry.root],
              reason: entry.reason ?? FILE_WATCH_SUBTREE_RECONCILE_REASON,
              signal: abortController.signal
            })
          } catch (error) {
            if (this.isDeferredSchedulingStopped() || abortController.signal.aborted) {
              break
            }
            if (isAbortError(error)) {
              continue
            }
            // Re-queue transient failures with bounded backoff; never surface unhandled rejections.
            this.handleDeferredRootReconcileFailure(key, entry, error)
          }
        }
      } finally {
        if (this.deferredAbortController === abortController) {
          this.deferredAbortController = null
        }
      }
    })().finally(() => {
      if (this.deferredFlushInFlight === run) {
        this.deferredFlushInFlight = null
      }
      if (this.isDeferredSchedulingStopped()) {
        this.clearDeferredRootTimer()
        this.pendingDeferredRoots.clear()
      } else if (this.pendingDeferredRoots.size > 0) {
        this.armDeferredRootTimer(this.getRootCooldownNow())
      }
    })

    this.deferredFlushInFlight = run
    await run
  }

  private remainingWatchDepth(scope: string): number {
    const normalizedScope = path.resolve(scope)
    let remainingDepth = FILE_SCAN_MAX_DEPTH
    for (const root of this.deps.getWatchPaths()) {
      const relative = path.relative(path.resolve(root), normalizedScope)
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
        continue
      const depth = relative === '' ? 0 : relative.split(path.sep).length
      remainingDepth = Math.min(
        remainingDepth,
        Math.max(0, this.deps.getWatchDepthForPath(root) - depth)
      )
    }
    return remainingDepth
  }
}
