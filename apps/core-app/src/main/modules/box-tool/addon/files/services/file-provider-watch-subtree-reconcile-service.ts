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
  FileWatchSubtreeService
} from './file-watch-subtree-service'
import {
  findLinkedWorktreeHolding,
  getDirectoryTraversalExclusionReasonBelowRoots
} from '../file-traversal-policy'
import type { files as filesSchema } from '../../../../../db/schema'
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
}

interface PendingDeferredRootReconcile {
  root: IndexedSourceRoot
  reason?: string
  dueAt: number
}

const MAX_DEFERRED_ROOT_RECONCILES = 64

export class FileProviderWatchSubtreeReconcileService {
  private readonly rootCooldownState: Map<string, number>
  private readonly pendingDeferredRoots = new Map<string, PendingDeferredRootReconcile>()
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
        this.clearPendingDeferredRoot(normalizeScopePath(root.path))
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

  private scheduleDeferredRootReconcile(
    normalizedScope: string,
    root: IndexedSourceRoot,
    reason: string | undefined,
    dueAt: number
  ): void {
    if (this.isDeferredSchedulingStopped()) {
      return
    }
    const existing = this.pendingDeferredRoots.get(normalizedScope)
    if (existing) {
      existing.root = { ...root }
      existing.reason = reason ?? existing.reason
      if (dueAt < existing.dueAt) {
        existing.dueAt = dueAt
      }
    } else {
      this.pendingDeferredRoots.set(normalizedScope, {
        root: { ...root },
        reason,
        dueAt
      })
      while (this.pendingDeferredRoots.size > MAX_DEFERRED_ROOT_RECONCILES) {
        const oldest = this.pendingDeferredRoots.keys().next().value
        if (oldest === undefined) break
        this.pendingDeferredRoots.delete(oldest)
      }
    }
    this.armDeferredRootTimer(this.getRootCooldownNow())
  }

  private clearPendingDeferredRoot(normalizedScope: string): void {
    if (!this.pendingDeferredRoots.delete(normalizedScope)) {
      return
    }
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
    const dueEntries: PendingDeferredRootReconcile[] = []
    for (const [key, entry] of this.pendingDeferredRoots) {
      if (now >= entry.dueAt) {
        this.pendingDeferredRoots.delete(key)
        dueEntries.push(entry)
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
        for (const entry of dueEntries) {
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
          } catch {
            // Deferred background root reconcile must never surface an unhandled rejection.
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
