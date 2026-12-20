import fsSync from 'node:fs'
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
  type NativeIndexFsEventsDeps,
  type NativeObservedRecentFile
} from './native-index-fsevents'
import { isRecommendableNewFile } from '../../../../search-engine/recommendation/file-recommendation-admission'
import { executeNativeArenaSearch } from './native-index-search'
import {
  buildWatchRootsKey,
  NativeIndexStore,
  type NativeFsCheckpointState
} from './native-index-store'
import {
  NativeScanPolicy,
  buildNativeScanFilterOptions,
  resolveMacICloudDriveRoot
} from './native-scan-policy'
import type { ExtendedNativeFileArenaHandle } from './native-index-extended-types'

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
  onWatcherStartFailed?: () => void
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
  const seen = new Set<string>()
  const resolved = await Promise.all(
    rawPaths.map(async (raw) => {
      const canonical = normalizeFsPath(raw.trim())
      const dedupeKey = normalizePath(canonical)
      if (!canonical || !dedupeKey) return null
      try {
        const stat = await fs.lstat(canonical)
        return stat.isDirectory() && !stat.isSymbolicLink() ? { canonical, dedupeKey } : null
      } catch {
        return null
      }
    })
  )
  const out: string[] = []
  for (const item of resolved) {
    if (!item || seen.has(item.dedupeKey)) continue
    seen.add(item.dedupeKey)
    out.push(item.canonical)
  }
  return out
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
  private uncoveredSpotlightSubtrees: string[] = []
  private rootsSyncVersion = 0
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
      onWatcherStartFailed: () => this.deps.onWatcherStartFailed?.(),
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

  /**
   * True only when the platform supports BOTH native bulk scanning AND live native incremental
   * watching (macOS FSEvents) and the native watcher has not failed at runtime. Platforms without
   * a native incremental watcher (Windows/Linux) keep JS `FileSystemWatcher` active instead of
   * entering native-exclusive mode.
   */
  public canOwnNonContentIndex(): boolean {
    const support = getFileIndexSupport()
    return Boolean(
      support.supported &&
      support.hasBulkScanner &&
      support.hasNativeFsevents &&
      !this.startFailed &&
      !this.fsEvents.hasWatcherStartFailed()
    )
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

  public getUncoveredSpotlightSubtrees(): readonly string[] {
    return this.uncoveredSpotlightSubtrees
  }

  public getStats(): NativeArenaIndexStats | null {
    return this.arena?.getStats() ?? null
  }

  public async listRecentArenaFiles(limit: number): Promise<NativeArenaSearchMatchItem[]> {
    if (!this.isReady() || !this.arena || limit <= 0) {
      return []
    }
    const outcome = await this.arena.search('', { limit, typeFilter: 'file' })
    return outcome.items
  }

  public getRecentObservedFiles(limit?: number): NativeObservedRecentFile[] {
    if (!this.isReady()) return []
    return this.fsEvents.getRecentObservedFiles(limit)
  }

  public async checkIndexedFile(candidatePath: string): Promise<boolean> {
    if (!this.isReady() || !this.arena) return false
    const fsPath = normalizeFsPath(candidatePath.trim())
    const compareKey = fsPath ? this.deps.normalizePath(fsPath) : ''
    if (!fsPath || !compareKey) return false

    const arenaWithHasPath = this.arena as NativeArenaWithHasPath
    if (typeof arenaWithHasPath.hasPath === 'function') {
      if (arenaWithHasPath.hasPath(fsPath)) return true
      // Backward compatibility for legacy snapshots/WALs written while FSEvents stored lowercased paths.
      return compareKey !== fsPath ? arenaWithHasPath.hasPath(compareKey) : false
    }

    const name = path.basename(fsPath)
    if (!name) return false
    const parentTail = path.basename(path.dirname(fsPath))
    const query =
      parentTail && parentTail !== '/' && parentTail.length + 1 + name.length <= 200
        ? `${parentTail}/${name}`
        : name
    const outcome = await this.arena.search(query, { limit: 200, typeFilter: 'file' })
    return outcome.items.some(
      (item) => !item.isDir && this.deps.normalizePath(item.path) === compareKey
    )
  }

  public start(): Promise<boolean> {
    if (this.stopping || !this.isSupported()) {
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
    if (this.stopping || !this.isSupported()) {
      return Promise.resolve(false)
    }
    this.rootsSyncVersion += 1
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
      const started = await this.start()
      if (!started || this.stopping) return false
    }
    let lastResult = false
    while (!this.stopping) {
      const targetVersion = this.rootsSyncVersion
      const roots = await resolveExistingRoots(this.deps.getWatchPaths(), this.deps.normalizePath)
      if (roots.length === 0 || this.stopping) return false
      this.setActiveRoots(roots)
      this.scanPolicy.clear()
      await this.performFullScan(roots)
      if (this.stopping) return false
      this.ready = true
      this.fsEvents.start(roots)
      lastResult = true
      if (this.rootsSyncVersion === targetVersion) break
    }
    return lastResult
  }

  public async syncWatchRoots(): Promise<boolean> {
    if (this.stopping || !this.isSupported()) {
      return false
    }
    return await this.rebuild()
  }

  /**
   * Executes a real native reconciliation pass for settings-page "补漏" / manual catch-up instead
   * of returning placeholder zeroes. Propagates native errors cleanly to the caller.
   */
  public async reconcileNow(targetRoots?: readonly string[]): Promise<{
    scanned: number
    mutated: number
    activeCount: number
    persisted: boolean
  }> {
    if (this.stopping || !this.isSupported()) {
      throw new Error('NATIVE_FILE_INDEX_UNAVAILABLE')
    }
    if (!this.arena || !this.ready) {
      const started = await this.start()
      if (!started || !this.arena) {
        throw new Error('NATIVE_FILE_INDEX_START_FAILED')
      }
    }
    const candidateRoots =
      targetRoots && targetRoots.length > 0 ? [...targetRoots] : this.deps.getWatchPaths()
    const dirs = await resolveExistingRoots(candidateRoots, this.deps.normalizePath)
    if (dirs.length === 0) {
      return {
        scanned: 0,
        mutated: 0,
        activeCount: this.arena.getStats().activeCount,
        persisted: true
      }
    }

    const extendedArena = this.arena as ExtendedNativeFileArenaHandle
    if (typeof extendedArena.reconcileSubtrees === 'function') {
      const walSnapshotPath =
        this.hasPersistedBaseSnapshot && this.store.supportsDeltaWal(this.arena)
          ? (this.store.getPaths()?.snapshotPath ?? undefined)
          : undefined
      const result = await this.store.runExclusive(async () => {
        return await extendedArena.reconcileSubtrees!(dirs, [], [], [], {
          scanOptions: this.getFilterOptions(),
          ...(walSnapshotPath ? { walSnapshotPath } : {})
        })
      })
      const persisted = result.persisted !== false
      const mutated = result.mutatedCount ?? 0
      if (!persisted || (mutated > 0 && !result.walAppended)) {
        this.markSnapshotDirty()
      } else if (mutated > 0) {
        this.markCheckpointDirty()
      }
      if (mutated > 0) {
        this.deps.onIndexMutated?.({ kind: 'full-scan' })
      }
      return {
        scanned: result.scannedCount,
        mutated,
        activeCount: result.stats.activeCount,
        persisted
      }
    }

    await this.performFullScan(dirs)
    const stats = this.arena.getStats()
    return {
      scanned: stats.activeCount,
      mutated: stats.activeCount,
      activeCount: stats.activeCount,
      persisted: !this.hasPendingSnapshotChanges()
    }
  }

  public async upsertFile(rawPath: string): Promise<boolean> {
    if (this.stopping || !this.isReady() || !this.arena) {
      return false
    }
    const fsPath = normalizeFsPath(rawPath.trim())
    const compareKey = fsPath ? this.deps.normalizePath(fsPath) : ''
    if (!fsPath || !compareKey || !this.deps.isPathAdmitted(fsPath)) return false
    try {
      const expectedFullScanEpoch = this.fullScanEpoch
      const stat = await fs.lstat(fsPath)
      if (stat.isSymbolicLink() || stat.isDirectory()) return false
      const dir = path.dirname(fsPath)
      const name = path.basename(fsPath)
      if (await this.scanPolicy.hasExcludedAncestorDirectory(fsPath, this.activeRoots, false)) {
        return false
      }
      const createdAtMs =
        (stat.birthtimeMs && stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.ctimeMs) || stat.mtimeMs
      const entry = {
        dir,
        name,
        isDir: false,
        mtimeSec: Math.max(0, Math.floor(stat.mtimeMs / 1000)),
        size: stat.size,
        ctimeSec: Math.max(0, Math.floor(createdAtMs / 1000))
      }
      const arenaWithHasPath = this.arena as NativeArenaWithHasPath
      const wasAlreadyIndexed =
        typeof arenaWithHasPath.hasPath === 'function'
          ? arenaWithHasPath.hasPath(fsPath) ||
            (compareKey !== fsPath && arenaWithHasPath.hasPath(compareKey))
          : false
      const removedPaths =
        compareKey !== fsPath &&
        typeof arenaWithHasPath.hasPath === 'function' &&
        arenaWithHasPath.hasPath(compareKey)
          ? [compareKey]
          : []
      const applied = await this.applyDeltaAndPersistWal(
        this.arena,
        { upserts: [entry], removedPaths, removedPrefixes: [] },
        expectedFullScanEpoch
      )
      if (!applied) return false
      const now = Date.now()
      this.fsEvents.recordObservedRecentFile(fsPath, stat, now)
      const ageMs = now - createdAtMs
      const hasFreshRecommendableFile =
        ageMs <= 7 * 24 * 60 * 60 * 1000 &&
        (!wasAlreadyIndexed || ageMs <= 60_000) &&
        isRecommendableNewFile({ path: fsPath, size: stat.size, isDir: false })
      this.deps.onIndexMutated?.({
        kind: 'delta',
        summary: {
          upserts: 1,
          removedPaths: removedPaths.length,
          removedPrefixes: 0,
          hasFreshRecommendableFile,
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

  public async removePaths(
    rawPaths: readonly string[],
    removedPrefixes: readonly string[] = []
  ): Promise<boolean> {
    if (this.stopping || !this.isReady() || !this.arena) return false
    const arenaWithHasPath = this.arena as NativeArenaWithHasPath
    const normalizedPaths: string[] = []
    for (const raw of rawPaths) {
      const fsPath = normalizeFsPath(raw.trim())
      if (!fsPath) continue
      normalizedPaths.push(fsPath)
      this.fsEvents.evictObservedRecentPath(fsPath)
      const legacyKey = this.deps.normalizePath(fsPath)
      if (
        legacyKey &&
        legacyKey !== fsPath &&
        typeof arenaWithHasPath.hasPath === 'function' &&
        arenaWithHasPath.hasPath(legacyKey)
      ) {
        normalizedPaths.push(legacyKey)
      }
    }
    const normalizedPrefixes: string[] = []
    for (const raw of removedPrefixes) {
      const fsPrefix = normalizeFsPath(raw.trim())
      if (!fsPrefix) continue
      normalizedPrefixes.push(fsPrefix)
      this.fsEvents.evictObservedRecentPrefix(fsPrefix)
      const legacyKey = this.deps.normalizePath(fsPrefix)
      if (legacyKey && legacyKey !== fsPrefix) {
        normalizedPrefixes.push(legacyKey)
      }
    }
    if (normalizedPaths.length === 0 && normalizedPrefixes.length === 0) return false
    const applied = await this.applyDeltaAndPersistWal(
      this.arena,
      { upserts: [], removedPaths: normalizedPaths, removedPrefixes: normalizedPrefixes },
      this.fullScanEpoch
    )
    if (applied) {
      this.deps.onIndexMutated?.({
        kind: 'delta',
        summary: {
          upserts: 0,
          removedPaths: normalizedPaths.length,
          removedPrefixes: normalizedPrefixes.length,
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false,
          mutated: true
        }
      })
    }
    return applied
  }

  public async search(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult | null> {
    if (signal.aborted || !this.isReady() || !this.arena) {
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
    const filterOptions = buildNativeScanFilterOptions(roots)
    this.cachedFilterOptions = filterOptions
    this.uncoveredSpotlightSubtrees = this.computeUncoveredSpotlightSubtrees(roots, filterOptions)
  }

  private computeUncoveredSpotlightSubtrees(
    roots: readonly string[],
    filterOptions: NativeScanFilterOptions
  ): string[] {
    const icloudRoot = resolveMacICloudDriveRoot()
    if (!icloudRoot) return []
    const lowerIcloud = icloudRoot.toLowerCase()
    const isCoveredByActiveRoot = roots.some((root) => {
      const lowerRoot = root.toLowerCase()
      return (
        lowerRoot === '/' || lowerIcloud === lowerRoot || lowerIcloud.startsWith(`${lowerRoot}/`)
      )
    })
    if (!isCoveredByActiveRoot) return []

    const isAllowed = (filterOptions.allowPathPrefixes ?? []).some((prefix) => {
      const lowerPrefix = prefix.toLowerCase()
      return lowerIcloud === lowerPrefix || lowerIcloud.startsWith(`${lowerPrefix}/`)
    })
    if (isAllowed) return []

    const isExcluded = (filterOptions.excludePathPrefixes ?? []).some((prefix) => {
      const lowerPrefix = prefix.toLowerCase()
      return lowerIcloud === lowerPrefix || lowerIcloud.startsWith(`${lowerPrefix}/`)
    })
    if (!isExcluded) return []

    try {
      return fsSync.existsSync(icloudRoot) ? [icloudRoot] : []
    } catch {
      return []
    }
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
