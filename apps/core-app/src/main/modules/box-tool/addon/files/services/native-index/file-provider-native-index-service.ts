import fs from 'node:fs/promises'
import path from 'node:path'
import type { TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import {
  createNativeFileArena,
  getFileIndexSupport,
  getFseventsVolumeCheckpoint,
  type NativeArenaIndexStats,
  type NativeArenaSearchMatchItem,
  type NativeFileArenaHandle,
  type NativeScanFilterOptions
} from '@talex-touch/tuff-native/file-index'
import type { files as filesSchema } from '../../../../../../db/schema'
import type { FileTypeTag } from '../../constants'
import type { FileProviderSearchFilters } from '../file-provider-search-result-service'
import {
  NativeIndexFsEventsController,
  type NativeFsDeltaPayload,
  type NativeFsDeltaSummary,
  type NativeIndexFsEventsDeps
} from './native-index-fsevents'
import { executeNativeArenaSearch } from './native-index-search'
import {
  buildWatchRootsKey,
  NativeIndexStore,
  type NativeFsCheckpointState
} from './native-index-store'
import { NativeScanPolicy, buildNativeScanFilterOptions } from './native-scan-policy'

type FileRecord = typeof filesSchema.$inferSelect

const NATIVE_SNAPSHOT_SAVE_DEBOUNCE_MS = 30_000

type NativeArenaWithHasPath = NativeFileArenaHandle & {
  hasPath?: (fullPath: string) => boolean
}

export type NativeIndexMutation =
  | { kind: 'delta'; summary: NativeFsDeltaSummary }
  | { kind: 'full-scan' }

export interface FileProviderNativeIndexServiceDeps {
  providerId: string
  providerName: string
  getWatchPaths: () => string[]
  getStorageDir: () => string | null
  isContentIndexingEnabled: () => boolean
  isPathAdmitted: (filePath: string) => boolean
  normalizePath: (rawPath: string) => string
  buildItem: (file: FileRecord, extensions: Record<string, string>) => TuffItem
  extractFilters: (rawText: string) => FileProviderSearchFilters
  resolveExtensionsForTypeFilters: (typeFilters: Set<FileTypeTag>) => string[]
  onIndexMutated?: (mutation: NativeIndexMutation) => void
  createWatcher?: NativeIndexFsEventsDeps['createWatcher']
  rootMustScanCooldownMs?: number
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

async function resolveExistingRoots(
  rawPaths: string[],
  normalizePath: (rawPath: string) => string
): Promise<string[]> {
  const resolved = await Promise.all(
    rawPaths.map(async (raw) => {
      const normalized = normalizePath(raw)
      if (!normalized) return null
      try {
        const stat = await fs.lstat(normalized)
        return stat.isDirectory() && !stat.isSymbolicLink() ? normalized : null
      } catch {
        return null
      }
    })
  )
  return Array.from(new Set(resolved.filter((p): p is string => Boolean(p))))
}

/**
 * In-memory native non-content file index backed by `@talex-touch/tuff-native/file-index`.
 * Coordinates scan policy, atomic snapshot/checkpoint recovery, FSEvents delta updates, and
 * bounded lazy-`lstat` search execution.
 */
export class FileProviderNativeIndexService {
  private arena: NativeFileArenaHandle | null = null
  private startPromise: Promise<boolean> | null = null
  private startFailed = false
  private rebuildInFlight: Promise<boolean> | null = null
  private stopping = false
  private ready = false
  private activeRoots: string[] = []
  private cachedFilterOptions: NativeScanFilterOptions | null = null
  private checkpoint: NativeFsCheckpointState | null = null
  private snapshotSaveTimer: NodeJS.Timeout | null = null
  private snapshotDirtyGeneration = 0
  private persistedSnapshotGeneration = 0
  private checkpointDirtyGeneration = 0
  private persistedCheckpointGeneration = 0
  private hasPersistedBaseSnapshot = false
  private pendingWalCompaction = false
  private fullScanEpoch = 0
  private refreshInFlight: Promise<void> | null = null

  private readonly scanPolicy = new NativeScanPolicy()
  private readonly store: NativeIndexStore
  private readonly fsEvents: NativeIndexFsEventsController

  constructor(private readonly deps: FileProviderNativeIndexServiceDeps) {
    this.store = new NativeIndexStore({
      getStorageDir: deps.getStorageDir,
      logInfo: deps.logInfo,
      logDebug: deps.logDebug,
      logWarn: deps.logWarn
    })
    this.fsEvents = new NativeIndexFsEventsController({
      getArena: () => this.arena,
      getActiveRoots: () => this.activeRoots,
      getFilterOptions: () => this.getFilterOptions(),
      getStorageDir: deps.getStorageDir,
      getWalSnapshotPath: () =>
        this.hasPersistedBaseSnapshot && this.store.supportsDeltaWal(this.arena)
          ? (this.store.getPaths()?.snapshotPath ?? null)
          : null,
      runExclusivePersistence: (operation) => this.store.runExclusive(operation),
      getCheckpoint: () => this.checkpoint,
      setCheckpoint: (next) => {
        this.checkpoint = next
      },
      isPathAdmitted: deps.isPathAdmitted,
      normalizePath: deps.normalizePath,
      scanPolicy: this.scanPolicy,
      onDeltaApplied: (summary) => {
        const hasMutation =
          summary.mutated ??
          (summary.upserts > 0 || summary.removedPaths > 0 || summary.removedPrefixes > 0)
        if (hasMutation) {
          this.handleDeltaPersistence(summary)
        }
        if (
          hasMutation ||
          summary.hasFreshRecommendableFile ||
          summary.hasSubtreeRecommendableFile
        ) {
          this.deps.onIndexMutated?.({ kind: 'delta', summary })
        }
      },
      onReplayUnavailable: () => this.scheduleCatchupScan(),
      onDeferredRootsCheckpointChanged: () => this.markCheckpointDirty(),
      createWatcher: deps.createWatcher,
      rootMustScanCooldownMs: deps.rootMustScanCooldownMs,
      logDebug: deps.logDebug,
      logWarn: deps.logWarn
    })
  }

  public isSupported(): boolean {
    const support = getFileIndexSupport()
    return Boolean(support.supported && support.hasBulkScanner)
  }

  public isReady(): boolean {
    return this.ready && !this.stopping && this.arena !== null
  }

  public hasStartFailed(): boolean {
    return this.startFailed
  }

  public isRebuilding(): boolean {
    return this.rebuildInFlight !== null
  }

  public getActiveRoots(): readonly string[] {
    return this.activeRoots
  }

  public getStats(): NativeArenaIndexStats | null {
    return this.arena?.getStats() ?? null
  }

  public async listRecentArenaFiles(limit: number): Promise<NativeArenaSearchMatchItem[]> {
    if (!this.isReady() || !this.arena || this.deps.isContentIndexingEnabled() || limit <= 0) {
      return []
    }
    const outcome = await this.arena.search('', { limit, typeFilter: 'file' })
    return outcome.items
  }

  public async checkIndexedFile(candidatePath: string): Promise<boolean> {
    if (!this.isReady() || !this.arena) return false
    const normalized = this.deps.normalizePath(candidatePath)
    if (!normalized) return false

    const arenaWithHasPath = this.arena as NativeArenaWithHasPath
    if (typeof arenaWithHasPath.hasPath === 'function') {
      return arenaWithHasPath.hasPath(normalized)
    }

    const name = path.basename(normalized)
    if (!name) return false
    const parentTail = path.basename(path.dirname(normalized))
    const query =
      parentTail && parentTail !== '/' && parentTail.length + 1 + name.length <= 200
        ? `${parentTail}/${name}`
        : name
    const outcome = await this.arena.search(query, { limit: 200, typeFilter: 'file' })
    return outcome.items.some(
      (item) => !item.isDir && this.deps.normalizePath(item.path) === normalized
    )
  }

  public start(): Promise<boolean> {
    if (this.stopping || this.deps.isContentIndexingEnabled() || !this.isSupported()) {
      return Promise.resolve(false)
    }
    if (this.ready && this.arena) {
      return Promise.resolve(true)
    }
    if (this.startPromise) {
      return this.startPromise
    }

    this.startFailed = false
    const run = this.initializeInternal()
      .catch((error) => {
        this.startFailed = true
        this.deps.logWarn(
          'Native file index startup failed; legacy SQLite path remains active',
          error
        )
        return false
      })
      .finally(() => {
        if (this.startPromise === run) this.startPromise = null
      })

    this.startPromise = run
    return run
  }

  public rebuild(): Promise<boolean> {
    if (this.stopping || this.deps.isContentIndexingEnabled() || !this.isSupported()) {
      return Promise.resolve(false)
    }
    if (this.rebuildInFlight) {
      return this.rebuildInFlight
    }
    this.startFailed = false
    const run = this.rebuildInternal().finally(() => {
      if (this.rebuildInFlight === run) this.rebuildInFlight = null
    })
    this.rebuildInFlight = run
    return run
  }

  private async rebuildInternal(): Promise<boolean> {
    if (!this.arena) {
      return await this.start()
    }
    const roots = await resolveExistingRoots(this.deps.getWatchPaths(), this.deps.normalizePath)
    if (roots.length === 0 || this.stopping) return false
    this.setActiveRoots(roots)
    this.scanPolicy.clear()
    await this.performFullScan(roots)
    if (this.stopping) return false
    this.ready = true
    this.fsEvents.start(roots)
    return true
  }

  public async syncWatchRoots(): Promise<boolean> {
    if (this.stopping || this.deps.isContentIndexingEnabled() || !this.isSupported()) {
      return false
    }
    return await this.rebuild()
  }

  public async upsertFile(rawPath: string): Promise<boolean> {
    if (this.stopping || this.deps.isContentIndexingEnabled() || !this.isReady() || !this.arena) {
      return false
    }
    const normalized = this.deps.normalizePath(rawPath)
    if (!normalized || !this.deps.isPathAdmitted(normalized)) return false
    try {
      const expectedFullScanEpoch = this.fullScanEpoch
      const stat = await fs.lstat(normalized)
      if (stat.isSymbolicLink() || stat.isDirectory()) return false
      const dir = path.dirname(normalized)
      const name = path.basename(normalized)
      if (await this.scanPolicy.hasExcludedAncestorDirectory(normalized, this.activeRoots, false)) {
        return false
      }
      const entry = {
        dir,
        name,
        isDir: false,
        mtimeSec: Math.max(0, Math.floor(stat.mtimeMs / 1000))
      }
      const applied = await this.applyDeltaAndPersistWal(
        this.arena,
        { upserts: [entry], removedPaths: [], removedPrefixes: [] },
        expectedFullScanEpoch
      )
      if (!applied) return false
      this.deps.onIndexMutated?.({
        kind: 'delta',
        summary: {
          upserts: 1,
          removedPaths: 0,
          removedPrefixes: 0,
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false,
          mutated: true
        }
      })
      return true
    } catch {
      return false
    }
  }

  public async stop(): Promise<void> {
    this.stopping = true
    if (this.snapshotSaveTimer) {
      clearTimeout(this.snapshotSaveTimer)
      this.snapshotSaveTimer = null
    }

    await this.fsEvents.stop()
    await this.startPromise?.catch(() => undefined)
    await this.rebuildInFlight?.catch(() => undefined)
    await this.refreshInFlight?.catch(() => undefined)
    await this.store.flush()

    if (this.hasPendingSnapshotChanges() && this.arena) {
      await this.persistCurrentSnapshot()
    } else if (this.arena) {
      if (this.pendingWalCompaction && this.store.supportsDeltaWal(this.arena)) {
        this.pendingWalCompaction = false
        const compacted = await this.store.compactSnapshotIfNeeded(this.arena, this.checkpoint)
        if (compacted?.compacted) {
          this.persistedCheckpointGeneration = this.checkpointDirtyGeneration
        }
      }
      if (this.hasPendingCheckpointChanges() && this.checkpoint) {
        await this.persistCurrentCheckpoint()
      }
    }

    this.scanPolicy.clear()
    this.cachedFilterOptions = null
    this.checkpoint = null
    this.hasPersistedBaseSnapshot = false
    this.pendingWalCompaction = false
    this.ready = false
    this.startFailed = false
    this.arena = null
    this.stopping = false
    this.fsEvents.resetStoppingState()
  }

  public async search(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult | null> {
    if (signal.aborted || !this.isReady() || !this.arena || this.deps.isContentIndexingEnabled()) {
      return null
    }

    const arena = this.arena
    return await executeNativeArenaSearch(query, signal, {
      arena,
      watchRoots: this.activeRoots,
      scanPolicy: this.scanPolicy,
      filterOptions: this.getFilterOptions(),
      isPathAdmitted: this.deps.isPathAdmitted,
      buildItem: this.deps.buildItem,
      extractFilters: this.deps.extractFilters,
      resolveExtensionsForTypeFilters: this.deps.resolveExtensionsForTypeFilters,
      logDebug: this.deps.logDebug,
      onStalePathsDetected: (stalePaths) => {
        if (stalePaths.length === 0) return
        const expectedFullScanEpoch = this.fullScanEpoch
        void this.applyDeltaAndPersistWal(
          arena,
          { upserts: [], removedPaths: stalePaths, removedPrefixes: [] },
          expectedFullScanEpoch
        ).catch(() => undefined)
      }
    })
  }

  private setActiveRoots(roots: string[]): void {
    this.activeRoots = roots
    this.cachedFilterOptions = buildNativeScanFilterOptions(roots)
  }

  private getFilterOptions(): NativeScanFilterOptions {
    if (!this.cachedFilterOptions) {
      this.cachedFilterOptions = buildNativeScanFilterOptions(this.activeRoots)
    }
    return this.cachedFilterOptions
  }

  private async initializeInternal(): Promise<boolean> {
    const arena = createNativeFileArena()
    if (!arena || this.stopping) {
      if (!this.stopping) this.startFailed = true
      return false
    }

    const roots = await resolveExistingRoots(this.deps.getWatchPaths(), this.deps.normalizePath)
    if (roots.length === 0 || this.stopping) {
      return false
    }

    this.arena = arena
    this.setActiveRoots(roots)

    const restoreResult = await this.store.restore(arena, roots)
    if (restoreResult.restored) {
      this.hasPersistedBaseSnapshot = true
      this.checkpoint = restoreResult.checkpoint
      const pendingDeferredKeys = new Set(
        (restoreResult.checkpoint?.deferredMustScanRoots ?? [])
          .map((root) => this.deps.normalizePath(root))
          .filter(Boolean)
          .map((root) => normalizeFsPath(root))
      )
      const cleanRoots = roots.filter(
        (root) => !pendingDeferredKeys.has(normalizeFsPath(this.deps.normalizePath(root)))
      )
      if (cleanRoots.length > 0) {
        this.fsEvents.recordRootScanCompleted(cleanRoots)
      }
    }

    if (this.stopping) return false

    if (!restoreResult.restored) {
      await this.performFullScan(roots)
    }

    if (this.stopping) return false

    this.ready = true
    this.deps.onIndexMutated?.({ kind: 'full-scan' })
    this.fsEvents.start(roots)
    return true
  }

  private async performFullScan(roots: string[]): Promise<void> {
    if (!this.arena || this.stopping) return
    const rootsKey = buildWatchRootsKey(roots)
    const scanStartSeq = this.fsEvents.captureRootInvalidationSeq()
    const preScanCheckpoint = getFseventsVolumeCheckpoint(roots[0]!)
    const stats = await this.arena.indexRoots(roots, this.getFilterOptions())
    this.fullScanEpoch += 1

    if (this.stopping) return

    this.checkpoint = {
      version: 1,
      watchRootsKey: rootsKey,
      volumeUuid: preScanCheckpoint.volumeUuid ?? null,
      lastEventId: preScanCheckpoint.currentEventId ?? null,
      updatedAt: Date.now()
    }
    this.fsEvents.recordRootScanCompleted(roots, { upToSeq: scanStartSeq })
    this.snapshotDirtyGeneration += 1
    this.checkpointDirtyGeneration += 1
    await this.persistCurrentSnapshot()
    this.deps.logInfo('Completed native getattrlistbulk index scan', {
      files: stats.fileCount,
      dirs: stats.dirCount,
      durationMs: Math.round(stats.lastScanMs),
      backend: stats.backend
    })
    if (this.ready && !this.stopping) {
      this.deps.onIndexMutated?.({ kind: 'full-scan' })
    }
  }

  private scheduleCatchupScan(): void {
    if (this.stopping || this.refreshInFlight || !this.arena) return
    const run = this.performFullScan(this.activeRoots)
      .catch((error) => {
        this.deps.logWarn('Native file arena catch-up scan failed', error)
      })
      .finally(() => {
        if (this.refreshInFlight === run) this.refreshInFlight = null
      })
    this.refreshInFlight = run
  }

  private hasPendingSnapshotChanges(): boolean {
    return this.snapshotDirtyGeneration > this.persistedSnapshotGeneration
  }

  private hasPendingCheckpointChanges(): boolean {
    return this.checkpointDirtyGeneration > this.persistedCheckpointGeneration
  }

  private async persistCurrentSnapshot(): Promise<boolean> {
    if (!this.arena) return false
    const targetSnapshotGeneration = this.snapshotDirtyGeneration
    const targetCheckpointGeneration = this.checkpointDirtyGeneration
    const saved = await this.store.persist(this.arena, this.checkpoint)
    if (saved) {
      this.hasPersistedBaseSnapshot = true
      this.pendingWalCompaction = false
      if (targetSnapshotGeneration > this.persistedSnapshotGeneration) {
        this.persistedSnapshotGeneration = targetSnapshotGeneration
      }
      if (targetCheckpointGeneration > this.persistedCheckpointGeneration) {
        this.persistedCheckpointGeneration = targetCheckpointGeneration
      }
    }
    return saved
  }

  private handleDeltaPersistence(summary: NativeFsDeltaSummary): void {
    if (summary.walAppended) {
      if (summary.walStats === undefined || summary.walStats.needsCompaction) {
        this.pendingWalCompaction = true
      }
      this.markCheckpointDirty()
      return
    }
    if (summary.deltaPayload) {
      this.persistDeltaOrMarkDirty(summary.deltaPayload, this.store.getSnapshotEpoch())
      return
    }
    this.markSnapshotDirty()
  }

  /**
   * Applies an incremental delta asynchronously (never blocking the Electron main thread with
   * synchronous `applyDelta` when `applyDeltaAsync` exists) and appends its WAL frame inside the
   * same `store.runExclusive` critical section so `persistCurrentSnapshot()` can never interleave.
   */
  private async applyDeltaAndPersistWal(
    arena: NativeFileArenaHandle,
    payload: NativeFsDeltaPayload,
    expectedFullScanEpoch: number
  ): Promise<boolean> {
    return await this.store.runExclusive(async () => {
      if (this.stopping || this.arena !== arena || expectedFullScanEpoch !== this.fullScanEpoch) {
        return false
      }
      if (typeof arena.applyDeltaAsync === 'function') {
        await arena.applyDeltaAsync(payload.upserts, payload.removedPaths, payload.removedPrefixes)
      } else {
        arena.applyDelta(payload.upserts, payload.removedPaths, payload.removedPrefixes)
      }
      if (this.stopping || this.arena !== arena) {
        return true
      }
      if (!this.hasPersistedBaseSnapshot || !this.store.supportsDeltaWal(arena)) {
        this.markSnapshotDirty()
        return true
      }
      const targetCheckpointGeneration = this.checkpointDirtyGeneration + 1
      this.checkpointDirtyGeneration = targetCheckpointGeneration
      const result = await this.store.appendDeltaWalUnlocked(
        arena,
        payload.upserts,
        payload.removedPaths,
        payload.removedPrefixes,
        this.checkpoint
      )
      if (!result.supported || !result.persisted) {
        this.markSnapshotDirty()
        return true
      }
      if (targetCheckpointGeneration > this.persistedCheckpointGeneration) {
        this.persistedCheckpointGeneration = targetCheckpointGeneration
      }
      if (result.walStats?.needsCompaction) {
        this.pendingWalCompaction = true
        this.scheduleSnapshotSave()
      }
      return true
    })
  }

  private persistDeltaOrMarkDirty(payload: NativeFsDeltaPayload, expectedEpoch?: number): void {
    const arena = this.arena
    if (!arena || !this.hasPersistedBaseSnapshot || !this.store.supportsDeltaWal(arena)) {
      this.markSnapshotDirty()
      return
    }
    const targetCheckpointGeneration = this.checkpointDirtyGeneration + 1
    this.checkpointDirtyGeneration = targetCheckpointGeneration
    void this.store
      .appendDeltaWal(
        arena,
        payload.upserts,
        payload.removedPaths,
        payload.removedPrefixes,
        this.checkpoint,
        expectedEpoch !== undefined ? { expectedEpoch } : undefined
      )
      .then((result) => {
        if (this.stopping || result.skippedStaleEpoch) return
        if (!result.supported || !result.persisted) {
          this.markSnapshotDirty()
          return
        }
        if (targetCheckpointGeneration > this.persistedCheckpointGeneration) {
          this.persistedCheckpointGeneration = targetCheckpointGeneration
        }
        if (result.walStats?.needsCompaction) {
          this.pendingWalCompaction = true
          this.scheduleSnapshotSave()
        }
      })
  }

  private async runPendingWalCompaction(): Promise<boolean> {
    if (!this.arena) return false
    this.pendingWalCompaction = false
    const targetCheckpointGeneration = this.checkpointDirtyGeneration
    const result = await this.store.compactSnapshotIfNeeded(this.arena, this.checkpoint)
    if (result?.compacted) {
      if (targetCheckpointGeneration > this.persistedCheckpointGeneration) {
        this.persistedCheckpointGeneration = targetCheckpointGeneration
      }
      this.deps.logDebug('Compacted native file index WAL into base snapshot', {
        snapshotBytes: result.snapshotBytes,
        previousWalBytes: result.previousWalBytes,
        previousWalFrames: result.previousWalFrames
      })
      return true
    }
    if (this.hasPendingCheckpointChanges()) {
      return await this.persistCurrentCheckpoint()
    }
    return true
  }

  private async persistCurrentCheckpoint(): Promise<boolean> {
    if (!this.checkpoint) return false
    const targetCheckpointGeneration = this.checkpointDirtyGeneration
    const saved = await this.store.persistCheckpoint(this.checkpoint)
    if (saved && targetCheckpointGeneration > this.persistedCheckpointGeneration) {
      this.persistedCheckpointGeneration = targetCheckpointGeneration
    }
    return saved
  }

  private markSnapshotDirty(): void {
    this.snapshotDirtyGeneration += 1
    this.checkpointDirtyGeneration += 1
    this.scheduleSnapshotSave()
  }

  private markCheckpointDirty(): void {
    this.checkpointDirtyGeneration += 1
    this.scheduleSnapshotSave()
  }

  private scheduleSnapshotSave(): void {
    if (
      this.snapshotSaveTimer ||
      this.stopping ||
      (!this.hasPendingSnapshotChanges() &&
        !this.hasPendingCheckpointChanges() &&
        !this.pendingWalCompaction)
    ) {
      return
    }
    this.snapshotSaveTimer = setTimeout(() => {
      this.snapshotSaveTimer = null
      if (
        !this.arena ||
        this.stopping ||
        (!this.hasPendingSnapshotChanges() &&
          !this.hasPendingCheckpointChanges() &&
          !this.pendingWalCompaction)
      ) {
        return
      }
      const savePromise = this.hasPendingSnapshotChanges()
        ? this.persistCurrentSnapshot()
        : this.pendingWalCompaction && this.store.supportsDeltaWal(this.arena)
          ? this.runPendingWalCompaction()
          : this.persistCurrentCheckpoint()
      void savePromise.then((saved) => {
        if (
          saved &&
          (this.hasPendingSnapshotChanges() ||
            this.hasPendingCheckpointChanges() ||
            this.pendingWalCompaction) &&
          !this.stopping
        ) {
          this.scheduleSnapshotSave()
        }
      })
    }, NATIVE_SNAPSHOT_SAVE_DEBOUNCE_MS)
    this.snapshotSaveTimer.unref?.()
  }
}
