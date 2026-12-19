import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createNativeFsEventsWatcher,
  getFileIndexSupport,
  scanDirectoryBulk,
  type NativeArenaIndexStats,
  type NativeBulkScanResult,
  type NativeDeltaEntry,
  type NativeFileArenaHandle,
  type NativeFsEventItem,
  type NativeFsEventsWatcherHandle,
  type NativeScanFilterOptions
} from '@talex-touch/tuff-native/file-index'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import {
  RECOMMENDABLE_NEW_FILE_POLICY,
  isRecommendableNewFile
} from '../../../../search-engine/recommendation/file-recommendation-admission'
import type {
  ExtendedNativeFileArenaHandle,
  ExtendedNativeFsEventsWatcherHandle,
  NativeWalStats
} from './native-index-extended-types'
import { buildWatchRootsKey, type NativeFsCheckpointState } from './native-index-store'
import {
  NativeScanPolicy,
  hasExcludedPathSegmentNormalized,
  isProjectExclusionMarkerName,
  isSearchableNativeEntry,
  resolveWatchRootBase
} from './native-scan-policy'

export const NATIVE_DELTA_DEBOUNCE_MS = 160
export const NATIVE_FSEVENTS_LSTAT_CONCURRENCY = 16
export const NATIVE_FSEVENTS_MAX_PENDING_EVENTS = 2_048
export const NATIVE_FSEVENTS_MAX_STORM_SUBTREES = 32
export const NATIVE_ROOT_MUST_SCAN_COOLDOWN_MS = 10 * 60 * 1000
export const NATIVE_DEFERRED_ROOT_RETRY_BASE_MS = 30_000
export const NATIVE_DEFERRED_ROOT_MAX_RETRIES = 3
export const NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS = 2
export const NATIVE_FSEVENTS_FLAG_USER_DROPPED = 0x2
const DEFAULT_HOT_SUBTREE_NAMES = ['Desktop', 'Downloads', 'Documents', 'Pictures'] as const
const NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const NATIVE_RECENT_CREATE_SETTLE_MS = 60_000
const NATIVE_SUBTREE_SETTLE_LSTAT_CAP = 16
const NATIVE_RECENT_OBSERVED_FILES_LIMIT = 64

export interface NativeObservedRecentFile {
  path: string
  name: string
  extension: string
  size: number | null
  mtimeMs: number
  ctimeMs: number
  observedAtMs: number
}

function toRealPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  return normalizeFsPath(trimmed)
}

export interface NativeFsDeltaPayload {
  upserts: NativeDeltaEntry[]
  removedPaths: string[]
  removedPrefixes: string[]
}

export interface NativeFsDeltaSummary {
  upserts: number
  removedPaths: number
  removedPrefixes: number
  hasFreshRecommendableFile: boolean
  hasSubtreeRecommendableFile: boolean
  stormCollapsed: boolean
  /** False when a reconcile completed without mutating any arena records. */
  mutated?: boolean
  /** True when the delta WAL frame was already appended atomically with the arena mutation. */
  walAppended?: boolean
  /** Latest WAL stats returned when the delta WAL was appended inline. */
  walStats?: NativeWalStats
  /** Delta records applied via `applyDelta` when WAL append was not performed inline. */
  deltaPayload?: NativeFsDeltaPayload
}

export interface NativeIndexFsEventsDeps {
  getArena: () => NativeFileArenaHandle | null
  getActiveRoots: () => readonly string[]
  getFilterOptions: () => NativeScanFilterOptions
  getStorageDir?: () => string | null
  getWalSnapshotPath?: () => string | null
  runExclusivePersistence?: <T>(operation: () => Promise<T>) => Promise<T>
  getHotSubtreeDirs?: () => readonly string[]
  getCheckpoint: () => NativeFsCheckpointState | null
  setCheckpoint: (next: NativeFsCheckpointState) => void
  isPathAdmitted: (filePath: string) => boolean
  normalizePath: (rawPath: string) => string
  scanPolicy: NativeScanPolicy
  onDeltaApplied: (summary: NativeFsDeltaSummary) => void
  onReplayUnavailable: () => void
  onWatcherStartFailed?: () => void
  onDeferredRootsCheckpointChanged?: (checkpoint: NativeFsCheckpointState) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
  createWatcher?: () => NativeFsEventsWatcherHandle | null
  scanBulk?: (roots: string[], options?: NativeScanFilterOptions) => Promise<NativeBulkScanResult>
  lstat?: (filePath: string) => Promise<{
    isSymbolicLink: () => boolean
    isDirectory: () => boolean
    mtimeMs: number
    size?: number
    birthtimeMs?: number
    ctimeMs?: number
  }>
  now?: () => number
  maxPendingEvents?: number
  debounceMs?: number
  lstatConcurrency?: number
  rootMustScanCooldownMs?: number
  deferredRootRetryBaseMs?: number
  deferredRootMaxRetries?: number
}

export interface RecordRootScanCompletedOptions {
  timestamp?: number
  upToSeq?: number
}

interface DeferredRootMustScanEntry {
  dir: string
  dueAt: number
  stormCollapsed: boolean
  seq: number
  retryAttempt: number
}

interface UnresolvedDeferredRootEntry {
  dir: string
  seq: number
}

function resolveStatCreatedAtMs(stat: {
  birthtimeMs?: number
  ctimeMs?: number
  mtimeMs: number
}): number {
  if (
    typeof stat.birthtimeMs === 'number' &&
    Number.isFinite(stat.birthtimeMs) &&
    stat.birthtimeMs > 0
  ) {
    return stat.birthtimeMs
  }
  if (typeof stat.ctimeMs === 'number' && Number.isFinite(stat.ctimeMs) && stat.ctimeMs > 0) {
    return stat.ctimeMs
  }
  return stat.mtimeMs
}

function isMissingFileError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = (error as { code?: unknown }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

const NUMERIC_EVENT_ID_RE = /^\d+$/

function parseFsEventId(eventId: string | null | undefined): bigint | null {
  if (!eventId || eventId === '0' || !NUMERIC_EVENT_ID_RE.test(eventId)) return null
  const parsed = BigInt(eventId)
  return parsed > 0n ? parsed : null
}

/**
 * Returns the larger of two unsigned 64-bit numeric FSEvents event IDs, ignoring `'0'` and
 * invalid/empty values.
 */
export function maxFsEventId(
  a: string | null | undefined,
  b: string | null | undefined
): string | null {
  const parsedA = parseFsEventId(a)
  const parsedB = parseFsEventId(b)
  if (parsedA !== null && parsedB !== null) {
    return parsedB > parsedA ? b! : a!
  }
  if (parsedB !== null) return b!
  if (parsedA !== null) return a!
  return null
}

export function isPathEqualOrDescendant(candidatePath: string, ancestorPath: string): boolean {
  if (candidatePath === ancestorPath) return true
  if (ancestorPath === '/' || ancestorPath === '\\') {
    return candidatePath.startsWith(ancestorPath)
  }
  return candidatePath.startsWith(`${ancestorPath}${path.sep}`)
}

/**
 * Deduplicates and collapses nested `must-scan` directory paths so scanning an ancestor
 * covers all descendants without redundant bulk scans.
 */
export function collapseSubtreePaths(
  rawPaths: readonly string[],
  normalizeKey: (rawPath: string) => string = (p) => p
): string[] {
  if (rawPaths.length === 0) return []
  const byKey = new Map<string, string>()
  for (const raw of rawPaths) {
    if (!raw) continue
    const key = normalizeKey(raw)
    if (!key || byKey.has(key)) continue
    byKey.set(key, raw)
  }
  const unique = Array.from(byKey.entries()).sort((a, b) => a[0].length - b[0].length)
  const kept: Array<{ key: string; real: string }> = []
  for (const [key, real] of unique) {
    if (!kept.some((ancestor) => isPathEqualOrDescendant(key, ancestor.key))) {
      kept.push({ key, real })
    }
  }
  return kept.map((entry) => entry.real)
}

/**
 * Collapses deep directory paths up to depth-1 children of their deepest matching watch root
 * (e.g. `~/Workspace/a/b/c` -> `~/Workspace`) so localized bursts do not escalate immediately
 * into a whole-home watch-root scan.
 */
export function collapseSubtreesToDepthOneChildren(
  dirs: readonly string[],
  activeRoots: readonly string[],
  normalizePath: (rawPath: string) => string = (p) => p
): string[] {
  if (dirs.length === 0) return []
  const rootsByKey = new Map<string, string>()
  for (const root of activeRoots) {
    const real = toRealPath(root)
    const key = real ? normalizePath(real) : ''
    if (real && key && !rootsByKey.has(key)) {
      rootsByKey.set(key, real)
    }
  }
  const normalizedRoots = Array.from(rootsByKey.entries())
    .map(([key, real]) => ({ key, real }))
    .sort((a, b) => b.key.length - a.key.length)

  const candidates: string[] = []
  for (const dir of dirs) {
    const realDir = toRealPath(dir)
    const dirKey = realDir ? normalizePath(realDir) : ''
    if (!realDir || !dirKey) continue
    const matchedRoot = normalizedRoots.find((root) => isPathEqualOrDescendant(dirKey, root.key))
    if (!matchedRoot || dirKey === matchedRoot.key) {
      candidates.push(realDir)
      continue
    }
    const relativeTail =
      matchedRoot.real === '/'
        ? realDir.slice(1)
        : realDir.length > matchedRoot.real.length &&
            normalizePath(realDir.slice(0, matchedRoot.real.length)) === matchedRoot.key
          ? realDir.slice(matchedRoot.real.length)
          : path.relative(matchedRoot.key, dirKey)
    const firstSegment = relativeTail.split(path.sep).find(Boolean)
    if (!firstSegment || firstSegment === '.' || firstSegment === '..') {
      candidates.push(matchedRoot.real)
      continue
    }
    const depthOne = toRealPath(path.join(matchedRoot.real, firstSegment))
    candidates.push(depthOne || matchedRoot.real)
  }
  return collapseSubtreePaths(candidates, normalizePath)
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  isCancelled: () => boolean,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0 || isCancelled()) return
  const poolSize = Math.min(Math.max(1, concurrency), items.length)
  let nextIndex = 0
  await Promise.all(
    Array.from({ length: poolSize }, async () => {
      while (!isCancelled()) {
        const index = nextIndex
        nextIndex += 1
        if (index >= items.length) break
        await worker(items[index]!)
      }
    })
  )
}

/**
 * Manages the native macOS FSEvents stream, storm-bounded coalescing batcher, `must-scan` subtree
 * deduplication, and concurrent `lstat` inspection before applying deltas to `NativeFileArena`.
 */
export class NativeIndexFsEventsController {
  private watcher: NativeFsEventsWatcherHandle | null = null
  private watcherStartFailed = false
  private pendingEvents = new Map<string, NativeFsEventItem>()
  private pendingMaxEventId: string | null = null
  private skippedMaxEventId: string | null = null
  private deltaTimer: NodeJS.Timeout | null = null
  private deltaFlushInFlight: Promise<void> | null = null
  private stopping = false
  private overflowCollapseCount = 0
  private totalDroppedEvents = 0
  private lastObservedDroppedEvents = 0
  private readonly reconcileRetryCounts = new Map<string, number>()
  private readonly lastRootScanAt = new Map<string, number>()
  private rootInvalidationSeq = 0
  private readonly deferredRootMustScans = new Map<string, DeferredRootMustScanEntry>()
  private readonly unresolvedDeferredRoots = new Map<string, UnresolvedDeferredRootEntry>()
  private readonly recentObservedFiles = new Map<string, NativeObservedRecentFile>()
  private hasHydratedPersistedDeferredRoots = false
  private deferredRootTimer: NodeJS.Timeout | null = null
  private deferredRootTimerDueAt: number | null = null

  private readonly maxPendingEvents: number
  private readonly debounceMs: number
  private readonly lstatConcurrency: number
  private readonly rootMustScanCooldownMs: number
  private readonly deferredRootRetryBaseMs: number
  private readonly deferredRootMaxRetries: number
  private readonly createWatcherFn: () => NativeFsEventsWatcherHandle | null
  private readonly hasCustomScanBulk: boolean
  private readonly scanBulkFn: (
    roots: string[],
    options?: NativeScanFilterOptions
  ) => Promise<NativeBulkScanResult>
  private readonly lstatFn: (filePath: string) => Promise<{
    isSymbolicLink: () => boolean
    isDirectory: () => boolean
    mtimeMs: number
    size?: number
    birthtimeMs?: number
    ctimeMs?: number
  }>
  private readonly nowFn: () => number

  constructor(private readonly deps: NativeIndexFsEventsDeps) {
    this.maxPendingEvents = Math.max(
      16,
      deps.maxPendingEvents ?? NATIVE_FSEVENTS_MAX_PENDING_EVENTS
    )
    this.debounceMs = Math.max(0, deps.debounceMs ?? NATIVE_DELTA_DEBOUNCE_MS)
    this.lstatConcurrency = Math.max(1, deps.lstatConcurrency ?? NATIVE_FSEVENTS_LSTAT_CONCURRENCY)
    this.rootMustScanCooldownMs = Math.max(
      0,
      deps.rootMustScanCooldownMs ?? NATIVE_ROOT_MUST_SCAN_COOLDOWN_MS
    )
    this.deferredRootRetryBaseMs =
      typeof deps.deferredRootRetryBaseMs === 'number' &&
      Number.isFinite(deps.deferredRootRetryBaseMs) &&
      deps.deferredRootRetryBaseMs > 0
        ? deps.deferredRootRetryBaseMs
        : NATIVE_DEFERRED_ROOT_RETRY_BASE_MS
    this.deferredRootMaxRetries =
      typeof deps.deferredRootMaxRetries === 'number' &&
      Number.isFinite(deps.deferredRootMaxRetries)
        ? Math.max(0, Math.floor(deps.deferredRootMaxRetries))
        : NATIVE_DEFERRED_ROOT_MAX_RETRIES
    this.createWatcherFn = deps.createWatcher ?? createNativeFsEventsWatcher
    this.hasCustomScanBulk = typeof deps.scanBulk === 'function'
    this.scanBulkFn = deps.scanBulk ?? scanDirectoryBulk
    this.lstatFn = deps.lstat ?? ((target) => fs.lstat(target))
    this.nowFn = deps.now ?? Date.now
  }

  public isWatcherActive(): boolean {
    return this.watcher !== null && !this.watcherStartFailed
  }

  public hasWatcherStartFailed(): boolean {
    return this.watcherStartFailed
  }

  public start(roots: string[], hasNativeFsevents = getFileIndexSupport().hasNativeFsevents): void {
    this.stopping = false
    if (roots.length === 0) return

    const checkpoint = this.deps.getCheckpoint()
    const persistedDeferredRoots = this.collectPersistedDeferredRoots(roots, checkpoint)
    this.hasHydratedPersistedDeferredRoots = true
    for (const activeRoot of persistedDeferredRoots) {
      const key = this.toCompareKey(activeRoot)
      if (key && !this.unresolvedDeferredRoots.has(key)) {
        this.markActiveRootInvalidation(key, activeRoot)
      }
    }

    if (!hasNativeFsevents) {
      this.watcherStartFailed = true
      this.enqueuePersistedDeferredRootMustScans(roots)
      this.deps.onWatcherStartFailed?.()
      return
    }
    this.stopWatcherOnly()

    const watcher = this.createWatcherFn()
    if (!watcher) {
      this.watcherStartFailed = true
      this.enqueuePersistedDeferredRootMustScans(roots)
      this.deps.onWatcherStartFailed?.()
      return
    }

    try {
      const startResult = watcher.start(
        {
          roots,
          sinceEventId: checkpoint?.lastEventId ?? undefined,
          volumeUuid: checkpoint?.volumeUuid ?? undefined,
          latencyMs: 350
        },
        (events) => this.handleFsEvents(events)
      )
      this.watcher = watcher
      this.watcherStartFailed = false

      if (!startResult.replayingSinceWhen && checkpoint?.lastEventId) {
        this.deps.onReplayUnavailable()
      } else {
        if (startResult.checkpoint.volumeUuid && startResult.checkpoint.currentEventId) {
          this.deps.setCheckpoint({
            version: 1,
            watchRootsKey: buildWatchRootsKey(roots),
            volumeUuid: startResult.checkpoint.volumeUuid,
            lastEventId: checkpoint?.lastEventId ?? startResult.checkpoint.currentEventId,
            updatedAt: this.nowFn(),
            ...(persistedDeferredRoots.length > 0
              ? { deferredMustScanRoots: persistedDeferredRoots }
              : {})
          })
        }
        this.enqueuePersistedDeferredRootMustScans(roots)
      }
    } catch (error) {
      this.watcherStartFailed = true
      this.deps.logWarn('Failed to start native FSEvents watcher for file arena', error)
      this.enqueuePersistedDeferredRootMustScans(roots)
      this.deps.onWatcherStartFailed?.()
    }
  }

  public async stop(): Promise<void> {
    this.stopping = true
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer)
      this.deltaTimer = null
    }
    this.clearDeferredRootTimer()
    this.stopWatcherOnly()

    const activeRootSet = new Set(
      this.deps
        .getActiveRoots()
        .map((root) => this.toCompareKey(root))
        .filter(Boolean)
    )
    if (!this.hasHydratedPersistedDeferredRoots) {
      const checkpoint = this.deps.getCheckpoint()
      for (const persistedRoot of checkpoint?.deferredMustScanRoots ?? []) {
        const realRoot = toRealPath(persistedRoot)
        const key = this.toCompareKey(realRoot)
        if (!realRoot || !key) continue
        if (!this.unresolvedDeferredRoots.has(key)) {
          this.markActiveRootInvalidation(key, realRoot)
        }
      }
    }
    for (const event of this.pendingEvents.values()) {
      if (event.action === 'must-scan') {
        const key = this.toCompareKey(event.path)
        if (key && activeRootSet.has(key)) {
          this.markActiveRootInvalidation(key, event.path)
        }
      }
    }
    this.pendingEvents.clear()
    this.pendingMaxEventId = null
    this.skippedMaxEventId = null
    this.deferredRootMustScans.clear()

    await this.deltaFlushInFlight?.catch(() => undefined)
    this.syncDeferredRootsToCheckpoint()
    this.unresolvedDeferredRoots.clear()
    this.recentObservedFiles.clear()
    this.hasHydratedPersistedDeferredRoots = false
    this.lastRootScanAt.clear()
    this.reconcileRetryCounts.clear()
  }

  public getRecentObservedFiles(
    limit = NATIVE_RECENT_OBSERVED_FILES_LIMIT
  ): NativeObservedRecentFile[] {
    if (limit <= 0 || this.recentObservedFiles.size === 0) return []
    const now = this.nowFn()
    const cutoff = now - NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS
    const items: NativeObservedRecentFile[] = []
    for (const [key, entry] of this.recentObservedFiles) {
      if (entry.ctimeMs < cutoff) {
        this.recentObservedFiles.delete(key)
        continue
      }
      items.push(entry)
    }
    items.sort((a, b) => b.ctimeMs - a.ctimeMs || b.observedAtMs - a.observedAtMs)
    return items.slice(0, limit)
  }

  public recordObservedRecentFile(
    filePath: string,
    stat: { size?: number; mtimeMs: number; birthtimeMs?: number; ctimeMs?: number },
    now = this.nowFn()
  ): void {
    const realPath = toRealPath(filePath)
    const key = this.toCompareKey(realPath)
    if (!realPath || !key) return
    if (!isRecommendableNewFile({ path: realPath, size: stat.size, isDir: false })) {
      this.recentObservedFiles.delete(key)
      return
    }
    const ctimeMs = resolveStatCreatedAtMs(stat)
    if (!Number.isFinite(ctimeMs) || now - ctimeMs > NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS) {
      this.recentObservedFiles.delete(key)
      return
    }
    const name = path.basename(realPath)
    const entry: NativeObservedRecentFile = {
      path: realPath,
      name,
      extension: path.extname(name).replace(/^\./, '').toLowerCase(),
      size: typeof stat.size === 'number' && Number.isFinite(stat.size) ? stat.size : null,
      mtimeMs: stat.mtimeMs,
      ctimeMs,
      observedAtMs: now
    }
    this.recentObservedFiles.delete(key)
    this.recentObservedFiles.set(key, entry)
    while (this.recentObservedFiles.size > NATIVE_RECENT_OBSERVED_FILES_LIMIT) {
      const oldest = this.recentObservedFiles.keys().next().value
      if (oldest === undefined) break
      this.recentObservedFiles.delete(oldest)
    }
  }

  public evictObservedRecentPath(filePath: string): void {
    const key = this.toCompareKey(filePath)
    if (key) {
      this.recentObservedFiles.delete(key)
    }
  }

  public evictObservedRecentPrefix(dirPath: string): void {
    const prefixKey = this.toCompareKey(dirPath)
    if (!prefixKey) return
    for (const key of this.recentObservedFiles.keys()) {
      if (isPathEqualOrDescendant(key, prefixKey)) {
        this.recentObservedFiles.delete(key)
      }
    }
  }

  private toCompareKey(rawPath: string): string {
    const real = toRealPath(rawPath)
    return real ? this.deps.normalizePath(real) : ''
  }

  public resetStoppingState(): void {
    this.stopping = false
  }

  public getPendingCount(): number {
    return this.pendingEvents.size
  }

  public getDeferredRootCount(): number {
    return this.deferredRootMustScans.size
  }

  public getDroppedEventCount(): number {
    return this.totalDroppedEvents
  }

  public captureRootInvalidationSeq(): number {
    return this.rootInvalidationSeq
  }

  private consumeWatcherDroppedEvents(): number {
    const watcher = this.watcher as ExtendedNativeFsEventsWatcherHandle | null
    if (!watcher) return 0
    try {
      if (typeof watcher.takeDroppedEventCount === 'function') {
        const count = watcher.takeDroppedEventCount()
        return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
      }
      let cumulative = 0
      if (typeof watcher.getOverflowStats === 'function') {
        const stats = watcher.getOverflowStats()
        cumulative = Number.isFinite(stats?.droppedEvents) ? Math.floor(stats.droppedEvents) : 0
      } else if (typeof watcher.getDroppedEventCount === 'function') {
        const count = watcher.getDroppedEventCount()
        cumulative = Number.isFinite(count) ? Math.floor(count) : 0
      }
      if (cumulative > this.lastObservedDroppedEvents) {
        const delta = cumulative - this.lastObservedDroppedEvents
        this.lastObservedDroppedEvents = cumulative
        return delta
      }
    } catch {
      // Non-fatal counter probe failure.
    }
    return 0
  }

  private resolveHotSubtreesForRoots(
    targetRoots: readonly string[],
    activeRoots: readonly string[]
  ): string[] {
    const rawHotDirs =
      this.deps.getHotSubtreeDirs?.() ??
      DEFAULT_HOT_SUBTREE_NAMES.map((name) => path.join(os.homedir(), name))
    const targetKeys = targetRoots.map((root) => this.toCompareKey(root)).filter(Boolean)
    if (targetKeys.length === 0) return []
    const matched: string[] = []
    for (const rawHot of rawHotDirs) {
      const realHot = toRealPath(rawHot)
      const hotKey = this.toCompareKey(realHot)
      if (!realHot || !hotKey) continue
      const strictlyUnderTarget = targetKeys.some(
        (rootKey) => hotKey !== rootKey && isPathEqualOrDescendant(hotKey, rootKey)
      )
      if (!strictlyUnderTarget) continue
      if (
        !this.deps.isPathAdmitted(realHot) ||
        hasExcludedPathSegmentNormalized(realHot, activeRoots, true)
      ) {
        continue
      }
      matched.push(realHot)
    }
    return collapseSubtreePaths(matched, (p) => this.toCompareKey(p)).slice(
      0,
      NATIVE_FSEVENTS_MAX_STORM_SUBTREES
    )
  }

  private enqueueOverflowHotSubtreeCatchup(
    affectedRoots: readonly string[],
    activeRoots: readonly string[],
    activeRootSet: ReadonlySet<string>,
    eventId: string,
    includeRoots = true
  ): boolean {
    const hotDirs = this.resolveHotSubtreesForRoots(affectedRoots, activeRoots)
    let queued = false
    for (const hotDir of hotDirs) {
      const hotKey = this.toCompareKey(hotDir)
      if (!hotKey) continue
      this.pendingEvents.set(hotKey, {
        eventId,
        path: hotDir,
        kind: 'dir',
        action: 'must-scan',
        flags: 0,
        isHistoryDone: false
      })
      queued = true
    }
    if (includeRoots) {
      for (const rawRoot of affectedRoots) {
        const realRoot = toRealPath(rawRoot)
        const rootKey = this.toCompareKey(realRoot)
        if (!realRoot || !rootKey) continue
        this.pendingEvents.set(rootKey, {
          eventId,
          path: realRoot,
          kind: 'dir',
          action: 'must-scan',
          flags: 0,
          isHistoryDone: false
        })
        if (activeRootSet.has(rootKey)) {
          this.markActiveRootInvalidation(rootKey, realRoot)
        }
        queued = true
      }
    }
    return queued
  }

  /**
   * Checks Rust watcher dropped-event counters and queues bounded hot-subtree catch-up if any
   * events were lost due to TSFN queue overflow.
   */
  public checkAndRecoverOverflow(eventId = '0'): number {
    if (this.stopping) return 0
    const newlyDropped = this.consumeWatcherDroppedEvents()
    if (newlyDropped <= 0) return 0
    this.totalDroppedEvents += newlyDropped
    this.deps.logWarn(
      'Native FSEvents watcher dropped events; triggering bounded hot-subtree catch-up',
      undefined,
      {
        newlyDropped,
        totalDroppedEvents: this.totalDroppedEvents
      }
    )
    const activeRoots = this.deps.getActiveRoots()
    const realActiveRoots = activeRoots.map(toRealPath).filter(Boolean)
    const activeRootSet = new Set(realActiveRoots.map((root) => this.toCompareKey(root)))
    if (
      this.enqueueOverflowHotSubtreeCatchup(
        realActiveRoots,
        activeRoots,
        activeRootSet,
        eventId,
        true
      )
    ) {
      this.scheduleFlushIfNeeded()
    }
    return newlyDropped
  }

  /**
   * Records completion of a full/root scan (startup restore, full scan, or root reconcile) so
   * subsequent watch-root `must-scan` bursts coalesce onto a single deferred timer within cooldown.
   * When `upToSeq` is supplied, only invalidations recorded at or before `upToSeq` are cleared so
   * a newer mid-scan root `must-scan` stays preserved in memory and in the persisted checkpoint.
   */
  public recordRootScanCompleted(
    roots: readonly string[] = this.deps.getActiveRoots(),
    timestampOrOptions: number | RecordRootScanCompletedOptions = this.nowFn()
  ): void {
    const timestamp =
      typeof timestampOrOptions === 'number'
        ? timestampOrOptions
        : (timestampOrOptions.timestamp ?? this.nowFn())
    const upToSeq = typeof timestampOrOptions === 'number' ? undefined : timestampOrOptions.upToSeq
    let clearedDeferred = false
    let clearedUnresolved = false
    for (const rawRoot of roots) {
      const key = this.toCompareKey(rawRoot)
      if (!key) continue
      this.lastRootScanAt.set(key, timestamp)
      const deferred = this.deferredRootMustScans.get(key)
      if (deferred && (upToSeq === undefined || deferred.seq <= upToSeq)) {
        this.deferredRootMustScans.delete(key)
        clearedDeferred = true
      }
      const unresolved = this.unresolvedDeferredRoots.get(key)
      if (unresolved && (upToSeq === undefined || unresolved.seq <= upToSeq)) {
        this.unresolvedDeferredRoots.delete(key)
        clearedUnresolved = true
      }
    }
    if (clearedDeferred && this.deferredRootMustScans.size === 0) {
      this.clearDeferredRootTimer()
    }
    if (clearedUnresolved || this.unresolvedDeferredRoots.size > 0) {
      this.syncDeferredRootsToCheckpoint()
    }
  }

  /** Accepts a batch of raw FSEvents, coalesces paths, bounds storms, and schedules debounced flush. */
  public handleFsEvents(events: NativeFsEventItem[]): void {
    if (this.stopping || events.length === 0) return

    const activeRoots = this.deps.getActiveRoots()
    const realActiveRoots = activeRoots.map(toRealPath).filter(Boolean)
    const activeRootKeys = realActiveRoots.map((root) => this.toCompareKey(root)).filter(Boolean)
    const activeRootSet = new Set(activeRootKeys)
    const rawStorageDir = this.deps.getStorageDir?.()
    const storageDirKey = rawStorageDir ? this.toCompareKey(rawStorageDir) : null
    const ignoredStorageDirKey =
      storageDirKey &&
      !activeRootKeys.some((rootKey) => isPathEqualOrDescendant(rootKey, storageDirKey))
        ? storageDirKey
        : null
    const arena = this.deps.getArena()
    const droppedPolicyInvalidations: string[] = []
    let newestEventId: string | null = null
    let queuedAny = false
    const newlyDropped = this.consumeWatcherDroppedEvents()
    if (newlyDropped > 0) {
      this.totalDroppedEvents += newlyDropped
      this.deps.logWarn(
        'Native FSEvents watcher dropped events; triggering bounded hot-subtree catch-up',
        undefined,
        {
          newlyDropped,
          totalDroppedEvents: this.totalDroppedEvents
        }
      )
      if (
        this.enqueueOverflowHotSubtreeCatchup(
          realActiveRoots,
          activeRoots,
          activeRootSet,
          '0',
          true
        )
      ) {
        queuedAny = true
      }
    }

    for (const event of events) {
      newestEventId = maxFsEventId(newestEventId, event.eventId)
      if (event.isHistoryDone || event.action === 'history-done') {
        continue
      }
      const realPath = toRealPath(event.path)
      const key = this.toCompareKey(realPath)
      if (!realPath || !key) continue

      // Never feed Tuff's own snapshot/checkpoint/DB directory churn back into FSEvents.
      if (ignoredStorageDirKey && isPathEqualOrDescendant(key, ignoredStorageDirKey)) {
        continue
      }

      const isDirLike = event.kind === 'dir' || event.action === 'must-scan'
      const isExcluded =
        !this.deps.isPathAdmitted(realPath) ||
        hasExcludedPathSegmentNormalized(realPath, activeRoots, isDirLike)

      // Drop excluded churn (~/Library, .git, node_modules, .t3, atomic temp writes) for ALL
      // actions including removed/renamed unless the exact path is currently indexed in the arena.
      // Before dropping a project exclusion marker (e.g. `.git`, `.gitignore`, `.hg`, `.svn`),
      // invalidate its parent directory's cached policy verdicts without queueing indexing work.
      if (isExcluded) {
        const keepIndexedRemoval =
          (event.action === 'removed' || event.action === 'renamed') &&
          typeof arena?.hasPath === 'function' &&
          (arena.hasPath(realPath) || (key !== realPath && arena.hasPath(key)))
        if (!keepIndexedRemoval) {
          if (this.shouldInvalidatePolicyForDroppedPath(realPath, realActiveRoots)) {
            droppedPolicyInvalidations.push(realPath)
          }
          continue
        }
      }

      if (
        event.action === 'must-scan' &&
        (event.flags & NATIVE_FSEVENTS_FLAG_USER_DROPPED) !== 0 &&
        activeRootSet.has(key)
      ) {
        this.deps.logWarn(
          'Native FSEvents stream signaled user-dropped overflow; scheduling bounded hot-subtree catch-up',
          undefined,
          { eventId: event.eventId }
        )
        this.enqueueOverflowHotSubtreeCatchup(
          [realPath],
          activeRoots,
          activeRootSet,
          event.eventId,
          false
        )
      }

      const existing = this.pendingEvents.get(key)
      if (existing?.action === 'must-scan' && event.action !== 'must-scan') {
        // Never downgrade a subtree invalidation into a single-item modification/creation.
        queuedAny = true
        continue
      }

      const nextItem = realPath === event.path ? event : { ...event, path: realPath }

      if (!existing && this.pendingEvents.size >= this.maxPendingEvents) {
        this.collapsePendingStorm(realPath, nextItem, activeRoots, activeRootSet)
        queuedAny = true
        continue
      }

      this.pendingEvents.set(key, nextItem)
      if (nextItem.action === 'must-scan' && activeRootSet.has(key)) {
        this.markActiveRootInvalidation(key, realPath)
      }
      queuedAny = true
    }

    if (droppedPolicyInvalidations.length > 0) {
      this.deps.scanPolicy.invalidatePaths(droppedPolicyInvalidations)
    }

    if (newestEventId) {
      if (!queuedAny && this.pendingEvents.size === 0 && !this.deltaFlushInFlight) {
        // Safe to advance immediately only when nothing was queued, nothing sits pending, and no
        // batch is in flight; otherwise hold the cursor until applied in `processBatch()`.
        const targetEventId = maxFsEventId(this.skippedMaxEventId, newestEventId)
        this.skippedMaxEventId = null
        this.advanceCheckpointEventId(targetEventId)
      } else if (queuedAny) {
        this.pendingMaxEventId = maxFsEventId(this.pendingMaxEventId, newestEventId)
      } else {
        this.skippedMaxEventId = maxFsEventId(this.skippedMaxEventId, newestEventId)
      }
    }

    this.scheduleFlushIfNeeded()
  }

  public async flushPendingEvents(): Promise<void> {
    if (this.stopping || !this.deps.getArena() || this.pendingEvents.size === 0) return
    if (this.deltaFlushInFlight) {
      await this.deltaFlushInFlight.catch(() => undefined)
      if (this.stopping || this.pendingEvents.size === 0) return
    }

    const batch = Array.from(this.pendingEvents.values())
    this.pendingEvents.clear()
    const batchMaxEventId = this.pendingMaxEventId
    this.pendingMaxEventId = null
    const stormCollapses = this.overflowCollapseCount
    this.overflowCollapseCount = 0

    const run = this.processBatch(batch, stormCollapses, batchMaxEventId).finally(() => {
      if (this.deltaFlushInFlight === run) {
        this.deltaFlushInFlight = null
      }
      if (!this.stopping && this.pendingEvents.size > 0) {
        this.scheduleFlushIfNeeded()
      }
    })

    this.deltaFlushInFlight = run
    await run
  }

  private shouldInvalidatePolicyForDroppedPath(
    normalizedFsPath: string,
    normalizedActiveRootsFs: readonly string[]
  ): boolean {
    const base = path.basename(normalizedFsPath)
    if (!isProjectExclusionMarkerName(base)) {
      return false
    }
    const parentFs = path.dirname(normalizedFsPath)
    if (!parentFs || parentFs === normalizedFsPath) {
      return false
    }
    if (resolveWatchRootBase(parentFs, normalizedActiveRootsFs) === null) {
      return false
    }
    return !hasExcludedPathSegmentNormalized(parentFs, normalizedActiveRootsFs, true)
  }

  private scheduleFlushIfNeeded(): void {
    if (this.stopping || this.pendingEvents.size === 0 || this.deltaTimer) return
    this.deltaTimer = setTimeout(() => {
      this.deltaTimer = null
      void this.flushPendingEvents().catch((error) => {
        if (!this.stopping) {
          this.deps.logWarn('Failed to flush native FSEvents delta batch', error)
        }
      })
    }, this.debounceMs)
    this.deltaTimer.unref?.()
  }

  private stopWatcherOnly(): void {
    if (!this.watcher) return
    try {
      this.watcher.stop()
    } catch (error) {
      this.deps.logWarn('Failed to stop native FSEvents watcher', error)
    }
    this.watcher = null
    this.lastObservedDroppedEvents = 0
  }

  private collapsePendingStorm(
    incomingPath: string,
    incomingItem: NativeFsEventItem,
    activeRoots: readonly string[],
    activeRootSet: ReadonlySet<string>
  ): void {
    this.overflowCollapseCount += 1
    const parentDirs: string[] = []
    for (const existing of this.pendingEvents.values()) {
      if (existing.action === 'must-scan') {
        parentDirs.push(existing.path)
      } else if (existing.kind === 'dir') {
        parentDirs.push(existing.path)
      } else {
        parentDirs.push(path.dirname(existing.path))
      }
    }
    parentDirs.push(
      incomingItem.action === 'must-scan' || incomingItem.kind === 'dir'
        ? incomingPath
        : path.dirname(incomingPath)
    )

    const compareKey = (p: string): string => this.toCompareKey(p)
    let collapsed = collapseSubtreePaths(parentDirs, compareKey)
    if (collapsed.length > NATIVE_FSEVENTS_MAX_STORM_SUBTREES) {
      collapsed = collapseSubtreesToDepthOneChildren(collapsed, activeRoots, compareKey)
    }
    if (collapsed.length > NATIVE_FSEVENTS_MAX_STORM_SUBTREES) {
      collapsed = collapseSubtreePaths(activeRoots.map(toRealPath).filter(Boolean), compareKey)
    }

    this.pendingEvents.clear()
    for (const dirPath of collapsed) {
      const key = this.toCompareKey(dirPath)
      if (!key) continue
      this.pendingEvents.set(key, {
        eventId: incomingItem.eventId,
        path: dirPath,
        kind: 'dir',
        action: 'must-scan',
        flags: incomingItem.flags,
        isHistoryDone: false
      })
      if (activeRootSet.has(key)) {
        this.markActiveRootInvalidation(key, dirPath)
      }
    }
  }

  private getReconcileScanOptions(): NativeScanFilterOptions {
    const base = this.deps.getFilterOptions()
    return {
      ...base,
      maxWorkers: base.maxWorkers ?? NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS
    }
  }

  private shouldDeferRootMustScan(
    normalizedRootKey: string,
    activeRootSet: ReadonlySet<string>,
    now: number
  ): boolean {
    if (this.rootMustScanCooldownMs <= 0 || !activeRootSet.has(normalizedRootKey)) {
      return false
    }
    const lastScanAt = this.lastRootScanAt.get(normalizedRootKey)
    if (lastScanAt === undefined) {
      return false
    }
    return now >= lastScanAt && now - lastScanAt < this.rootMustScanCooldownMs
  }

  private markActiveRootInvalidation(normalizedRootKey: string, dirPath: string): number {
    const seq = ++this.rootInvalidationSeq
    this.unresolvedDeferredRoots.set(normalizedRootKey, { dir: dirPath, seq })
    const existingDeferred = this.deferredRootMustScans.get(normalizedRootKey)
    if (existingDeferred) {
      existingDeferred.seq = seq
    }
    return seq
  }

  private deferRootMustScan(
    dirPath: string,
    normalizedRootKey: string,
    now: number,
    stormCollapsed: boolean
  ): void {
    const seq = this.markActiveRootInvalidation(normalizedRootKey, dirPath)
    const lastScanAt = this.lastRootScanAt.get(normalizedRootKey) ?? now
    const dueAt = lastScanAt + this.rootMustScanCooldownMs
    const existing = this.deferredRootMustScans.get(normalizedRootKey)
    if (existing) {
      existing.stormCollapsed = existing.stormCollapsed || stormCollapsed
      existing.seq = seq
      if (dueAt < existing.dueAt) {
        existing.dueAt = dueAt
      }
    } else {
      this.deferredRootMustScans.set(normalizedRootKey, {
        dir: dirPath,
        dueAt,
        stormCollapsed,
        seq,
        retryAttempt: 0
      })
      this.deps.logDebug('Deferred watch-root must-scan within cooldown window', {
        remainingMs: Math.max(0, dueAt - now)
      })
    }
    this.syncDeferredRootsToCheckpoint()
    this.armDeferredRootTimer(now)
  }

  private collectPersistedDeferredRoots(
    roots: readonly string[],
    checkpoint: NativeFsCheckpointState | null
  ): string[] {
    const persisted = checkpoint?.deferredMustScanRoots
    if (!persisted || persisted.length === 0) return []
    const activeRootsByKey = new Map<string, string>()
    for (const rawRoot of roots) {
      const realRoot = toRealPath(rawRoot)
      const key = this.toCompareKey(realRoot)
      if (!realRoot || !key) continue
      activeRootsByKey.set(key, realRoot)
    }
    const matched = new Map<string, string>()
    for (const rawDeferred of persisted) {
      const key = this.toCompareKey(rawDeferred)
      if (!key) continue
      const activeRoot = activeRootsByKey.get(key)
      if (activeRoot) {
        matched.set(key, activeRoot)
      }
    }
    return Array.from(matched.values()).sort()
  }

  private enqueuePersistedDeferredRootMustScans(roots: readonly string[]): void {
    if (this.stopping) return
    const checkpoint = this.deps.getCheckpoint()
    const matchedRoots = this.collectPersistedDeferredRoots(roots, checkpoint)
    if (matchedRoots.length === 0) {
      if (checkpoint?.deferredMustScanRoots?.length) {
        this.syncDeferredRootsToCheckpoint()
      }
      return
    }
    for (const activeRoot of matchedRoots) {
      const key = this.toCompareKey(activeRoot)
      if (!key) continue
      this.lastRootScanAt.delete(key)
      if (!this.unresolvedDeferredRoots.has(key)) {
        this.markActiveRootInvalidation(key, activeRoot)
      }
      this.pendingEvents.set(key, {
        eventId: '0',
        path: activeRoot,
        kind: 'dir',
        action: 'must-scan',
        flags: 0,
        isHistoryDone: false
      })
    }
    this.syncDeferredRootsToCheckpoint()
    this.scheduleFlushIfNeeded()
  }

  private syncDeferredRootsToCheckpoint(): void {
    const checkpoint = this.deps.getCheckpoint()
    if (!checkpoint) return
    const nextRoots = Array.from(this.unresolvedDeferredRoots.values(), (entry) => entry.dir).sort()
    const prevRoots = checkpoint.deferredMustScanRoots ?? []
    if (
      nextRoots.length === prevRoots.length &&
      nextRoots.every((root, idx) => root === prevRoots[idx])
    ) {
      return
    }
    const nextCheckpoint: NativeFsCheckpointState = {
      version: checkpoint.version,
      watchRootsKey: checkpoint.watchRootsKey,
      volumeUuid: checkpoint.volumeUuid,
      lastEventId: checkpoint.lastEventId,
      updatedAt: this.nowFn(),
      ...(nextRoots.length > 0 ? { deferredMustScanRoots: nextRoots } : {})
    }
    this.deps.setCheckpoint(nextCheckpoint)
    this.deps.onDeferredRootsCheckpointChanged?.(nextCheckpoint)
  }

  private clearDeferredRootTimer(): void {
    if (this.deferredRootTimer) {
      clearTimeout(this.deferredRootTimer)
      this.deferredRootTimer = null
    }
    this.deferredRootTimerDueAt = null
  }

  private armDeferredRootTimer(now: number): void {
    if (this.stopping || this.deferredRootMustScans.size === 0) {
      this.clearDeferredRootTimer()
      return
    }
    let earliestDueAt = Number.POSITIVE_INFINITY
    for (const entry of this.deferredRootMustScans.values()) {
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
      this.flushDueDeferredRootMustScans()
    }, delayMs)
    this.deferredRootTimer.unref?.()
  }

  private computeDeferredRetryDelayMs(attempt: number): number {
    const exponentialDelayMs = this.deferredRootRetryBaseMs * 2 ** Math.max(0, attempt - 1)
    const boundedDelayMs =
      this.rootMustScanCooldownMs > 0
        ? Math.min(exponentialDelayMs, this.rootMustScanCooldownMs)
        : exponentialDelayMs
    return Math.max(1, Math.round(boundedDelayMs))
  }

  private handleDeferredRootFlushError(
    dueEntries: ReadonlyArray<{ key: string; entry: DeferredRootMustScanEntry }>,
    error: unknown
  ): void {
    if (this.stopping) return
    const now = this.nowFn()
    let requeuedAny = false
    for (const { key, entry } of dueEntries) {
      const unresolved = this.unresolvedDeferredRoots.get(key)
      if (!unresolved) {
        continue
      }
      const nextAttempt = entry.retryAttempt + 1
      if (nextAttempt > this.deferredRootMaxRetries) {
        this.deps.logWarn(
          'Deferred watch-root must-scan flush exhausted retry attempts; keeping root pending for recovery',
          error,
          {
            dir: unresolved.dir,
            attempts: nextAttempt,
            maxRetries: this.deferredRootMaxRetries
          }
        )
        continue
      }
      const delayMs = this.computeDeferredRetryDelayMs(nextAttempt)
      const retryDueAt = now + delayMs
      this.deps.logWarn(
        'Deferred watch-root must-scan flush failed; scheduling bounded retry',
        error,
        {
          dir: unresolved.dir,
          attempt: nextAttempt,
          maxRetries: this.deferredRootMaxRetries,
          delayMs
        }
      )
      const existing = this.deferredRootMustScans.get(key)
      if (existing) {
        existing.stormCollapsed = existing.stormCollapsed || entry.stormCollapsed
        existing.seq = Math.max(existing.seq, unresolved.seq)
        if (retryDueAt < existing.dueAt) {
          existing.dueAt = retryDueAt
        }
        existing.retryAttempt = Math.max(existing.retryAttempt, nextAttempt)
      } else {
        this.deferredRootMustScans.set(key, {
          dir: unresolved.dir,
          dueAt: retryDueAt,
          stormCollapsed: entry.stormCollapsed,
          seq: unresolved.seq,
          retryAttempt: nextAttempt
        })
      }
      requeuedAny = true
    }
    this.syncDeferredRootsToCheckpoint()
    if (requeuedAny) {
      this.armDeferredRootTimer(now)
    }
  }

  private flushDueDeferredRootMustScans(): void {
    if (this.stopping || this.deferredRootMustScans.size === 0) return
    const now = this.nowFn()
    const dueEntries: Array<{ key: string; entry: DeferredRootMustScanEntry }> = []
    for (const [key, entry] of this.deferredRootMustScans) {
      if (now >= entry.dueAt) {
        this.deferredRootMustScans.delete(key)
        dueEntries.push({ key, entry })
        this.pendingEvents.set(key, {
          eventId: '0',
          path: entry.dir,
          kind: 'dir',
          action: 'must-scan',
          flags: 0,
          isHistoryDone: false
        })
        if (entry.stormCollapsed) {
          this.overflowCollapseCount += 1
        }
      }
    }
    if (this.deferredRootMustScans.size > 0) {
      this.armDeferredRootTimer(now)
    }
    if (dueEntries.length > 0) {
      void this.flushPendingEvents().catch((error) => {
        if (this.stopping) return
        this.handleDeferredRootFlushError(dueEntries, error)
      })
    }
  }

  private advanceCheckpointEventId(candidateEventId: string | null): void {
    if (!candidateEventId) return
    const checkpoint = this.deps.getCheckpoint()
    if (!checkpoint) return
    const nextEventId = maxFsEventId(checkpoint.lastEventId, candidateEventId)
    if (!nextEventId || nextEventId === checkpoint.lastEventId) return
    this.deps.setCheckpoint({
      ...checkpoint,
      lastEventId: nextEventId,
      updatedAt: this.nowFn()
    })
  }

  private commitBatchEventId(batchMaxEventId: string | null): void {
    let targetEventId = batchMaxEventId
    if (!this.stopping && this.pendingEvents.size === 0 && this.skippedMaxEventId) {
      targetEventId = maxFsEventId(targetEventId, this.skippedMaxEventId)
      this.skippedMaxEventId = null
    }
    this.advanceCheckpointEventId(targetEventId)
  }

  private async processBatch(
    batch: readonly NativeFsEventItem[],
    stormCollapses: number,
    batchMaxEventId: string | null
  ): Promise<void> {
    const arena = this.deps.getArena()
    if (!arena || this.stopping) return

    const activeRoots = this.deps.getActiveRoots()
    const activeRootSet = new Set(
      activeRoots.map((root) => this.toCompareKey(root)).filter(Boolean)
    )
    const compareKey = (p: string): string => this.toCompareKey(p)
    this.deps.scanPolicy.invalidatePaths(batch.map((event) => event.path))

    const now = this.nowFn()
    const stormCollapsed = stormCollapses > 0
    const rawMustScanDirs: string[] = []
    const itemEvents: NativeFsEventItem[] = []
    for (const event of batch) {
      if (event.action === 'must-scan') {
        const normalizedRootKey = this.toCompareKey(event.path)
        if (this.shouldDeferRootMustScan(normalizedRootKey, activeRootSet, now)) {
          this.deferRootMustScan(event.path, normalizedRootKey, now, stormCollapsed)
          continue
        }
        if (
          activeRootSet.has(normalizedRootKey) &&
          !this.unresolvedDeferredRoots.has(normalizedRootKey)
        ) {
          this.markActiveRootInvalidation(normalizedRootKey, event.path)
        }
        rawMustScanDirs.push(event.path)
      } else {
        itemEvents.push(event)
      }
    }
    const batchStartSeq = this.captureRootInvalidationSeq()

    const dedupedMustScanDirs = collapseSubtreePaths(rawMustScanDirs, compareKey)
    const hasExactPathInArena = (fullPath: string): boolean =>
      typeof arena.hasPath === 'function' ? arena.hasPath(fullPath) : false
    const hasPathInArena = (fullPath: string): boolean => {
      if (hasExactPathInArena(fullPath)) return true
      const legacyKey = this.toCompareKey(fullPath)
      return Boolean(legacyKey && legacyKey !== fullPath && hasExactPathInArena(legacyKey))
    }
    let hasFreshRecommendableFile = false
    let hasSubtreeRecommendableFile = false
    const upserts: NativeDeltaEntry[] = []
    const removedPaths: string[] = []
    const removedPrefixes: string[] = []
    const validMustScanDirs: string[] = []
    const pushRemovedPath = (filePath: string): void => {
      removedPaths.push(filePath)
      const legacyKey = this.toCompareKey(filePath)
      if (legacyKey && legacyKey !== filePath && hasExactPathInArena(legacyKey)) {
        removedPaths.push(legacyKey)
      }
      this.evictObservedRecentPath(filePath)
    }
    const pushRemovedPrefix = (dirPath: string): void => {
      removedPrefixes.push(dirPath)
      this.evictObservedRecentPrefix(dirPath)
    }
    const expandRemovedPrefixesWithLegacy = (
      prefixes: readonly string[],
      extraLegacyOnlyDirs: readonly string[] = []
    ): string[] => {
      const expanded: string[] = []
      const seen = new Set<string>()
      for (const prefix of prefixes) {
        if (prefix && !seen.has(prefix)) {
          seen.add(prefix)
          expanded.push(prefix)
        }
        const legacyKey = this.toCompareKey(prefix)
        if (legacyKey && legacyKey !== prefix && !seen.has(legacyKey)) {
          seen.add(legacyKey)
          expanded.push(legacyKey)
        }
      }
      for (const dir of extraLegacyOnlyDirs) {
        const legacyKey = this.toCompareKey(dir)
        if (legacyKey && legacyKey !== dir && !seen.has(legacyKey)) {
          seen.add(legacyKey)
          expanded.push(legacyKey)
        }
      }
      return expanded
    }

    await runWithConcurrency(
      dedupedMustScanDirs,
      this.lstatConcurrency,
      () => this.stopping,
      async (dirPath) => {
        const normalized = toRealPath(dirPath)
        if (
          !this.deps.isPathAdmitted(normalized) ||
          hasExcludedPathSegmentNormalized(normalized, activeRoots, true) ||
          (await this.deps.scanPolicy.hasExcludedAncestorDirectory(normalized, activeRoots, true))
        ) {
          pushRemovedPrefix(normalized)
          return
        }
        validMustScanDirs.push(normalized)
      }
    )

    const activeMustScans = collapseSubtreePaths(validMustScanDirs, compareKey)
    const activeMustScanKeys = activeMustScans.map(compareKey)
    const filteredEvents =
      activeMustScanKeys.length > 0
        ? itemEvents.filter((event) => {
            const eventKey = this.toCompareKey(event.path)
            return !activeMustScanKeys.some((dirKey) => isPathEqualOrDescendant(eventKey, dirKey))
          })
        : itemEvents

    const renamedDirsToScan: string[] = []

    await runWithConcurrency(
      filteredEvents,
      this.lstatConcurrency,
      () => this.stopping,
      async (event) => {
        const realPath = toRealPath(event.path)
        if (
          !realPath ||
          hasExcludedPathSegmentNormalized(realPath, activeRoots, event.kind === 'dir') ||
          !this.deps.isPathAdmitted(realPath)
        ) {
          if (event.kind === 'dir') pushRemovedPrefix(realPath || event.path)
          else pushRemovedPath(realPath || event.path)
          return
        }

        try {
          const stat = await this.lstatFn(realPath)
          if (stat.isSymbolicLink()) {
            if (event.kind === 'dir') pushRemovedPrefix(realPath)
            else pushRemovedPath(realPath)
            return
          }
          const isDir = stat.isDirectory()
          const name = path.basename(realPath)
          const excludedAncestor = await this.deps.scanPolicy.hasExcludedAncestorDirectory(
            realPath,
            activeRoots,
            isDir
          )
          if (excludedAncestor || !isSearchableNativeEntry(realPath, name, isDir, activeRoots)) {
            if (isDir) pushRemovedPrefix(realPath)
            else pushRemovedPath(realPath)
            return
          }
          const createdAtMs = resolveStatCreatedAtMs(stat)
          upserts.push({
            dir: path.dirname(realPath),
            name,
            isDir,
            mtimeSec: Math.max(0, Math.floor(stat.mtimeMs / 1000)),
            ...(!isDir && typeof stat.size === 'number' && Number.isFinite(stat.size)
              ? { size: Math.max(0, Math.floor(stat.size)) }
              : {}),
            ...(!isDir && Number.isFinite(createdAtMs) && createdAtMs > 0
              ? { ctimeSec: Math.max(0, Math.floor(createdAtMs / 1000)) }
              : {})
          })
          // Self-heal any legacy lowercased arena record for this file so search & hasPath stay clean.
          const legacyKey = this.toCompareKey(realPath)
          if (legacyKey && legacyKey !== realPath && hasExactPathInArena(legacyKey)) {
            removedPaths.push(legacyKey)
          }
          if (!isDir) {
            this.recordObservedRecentFile(realPath, stat, now)
          }
          if (!stormCollapsed && !isDir && !hasFreshRecommendableFile) {
            const ageMs = now - createdAtMs
            if (
              ageMs <= NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS &&
              isRecommendableNewFile({ path: realPath, size: stat.size, isDir: false })
            ) {
              const wasAlreadyIndexed = hasPathInArena(realPath)
              if (!wasAlreadyIndexed || ageMs <= NATIVE_RECENT_CREATE_SETTLE_MS) {
                hasFreshRecommendableFile = true
              }
            }
          }
          if (isDir && event.action === 'renamed') {
            renamedDirsToScan.push(realPath)
          }
        } catch (error) {
          if (isMissingFileError(error) || event.action === 'removed') {
            if (event.kind === 'dir') pushRemovedPrefix(realPath)
            else pushRemovedPath(realPath)
          }
        }
      }
    )

    const dirsToScan = collapseSubtreePaths([...activeMustScans, ...renamedDirsToScan], compareKey)
    const inspectSettleCandidates = async (candidatePaths: readonly string[]): Promise<void> => {
      if (
        stormCollapsed ||
        hasSubtreeRecommendableFile ||
        hasFreshRecommendableFile ||
        this.stopping ||
        candidatePaths.length === 0
      ) {
        return
      }
      await runWithConcurrency(
        candidatePaths,
        this.lstatConcurrency,
        () => this.stopping || hasSubtreeRecommendableFile,
        async (entryPath) => {
          if (hasSubtreeRecommendableFile) return
          try {
            const stat = await this.lstatFn(entryPath)
            if (stat.isSymbolicLink() || stat.isDirectory()) return
            const createdAtMs = resolveStatCreatedAtMs(stat)
            const ageMs = now - createdAtMs
            if (
              ageMs <= NATIVE_RECENT_CREATE_SETTLE_MS &&
              isRecommendableNewFile({ path: entryPath, size: stat.size, isDir: false })
            ) {
              this.recordObservedRecentFile(entryPath, stat, now)
              hasSubtreeRecommendableFile = true
            }
          } catch {
            // File disappeared or became unreadable between bulk scan and settle check.
          }
        }
      )
    }

    let hasUnappliedSubtrees = false
    let fallbackDirsToScan: string[] = dirsToScan
    if (
      dirsToScan.length > 0 &&
      !this.stopping &&
      !this.hasCustomScanBulk &&
      arena &&
      typeof arena.reconcileSubtrees === 'function'
    ) {
      fallbackDirsToScan = []
      const dirUpserts: NativeDeltaEntry[] = []
      await runWithConcurrency(
        dirsToScan,
        this.lstatConcurrency,
        () => this.stopping,
        async (dir) => {
          if (activeRootSet.has(this.toCompareKey(dir))) return
          try {
            const dirStat = await this.lstatFn(dir)
            const dirName = path.basename(dir)
            if (
              !dirStat.isSymbolicLink() &&
              dirStat.isDirectory() &&
              isSearchableNativeEntry(dir, dirName, true, activeRoots)
            ) {
              dirUpserts.push({
                dir: path.dirname(dir),
                name: dirName,
                isDir: true,
                mtimeSec: Math.max(0, Math.floor(dirStat.mtimeMs / 1000))
              })
            }
          } catch {
            // Directory disappeared between event and scan; removedPrefixes already covers it.
          }
        }
      )
      if (this.stopping) return

      const collapsedRemovedPrefixes = collapseSubtreePaths(removedPrefixes, compareKey)
      const effectiveReconcileRemovedPrefixes = expandRemovedPrefixesWithLegacy(
        collapsedRemovedPrefixes,
        dirsToScan
      )
      const checkNovelty = !stormCollapsed && !hasFreshRecommendableFile
      const combinedUpserts = dirUpserts.length > 0 ? [...upserts, ...dirUpserts] : upserts
      const walSnapshotPath = this.deps.getWalSnapshotPath?.() ?? null
      const extendedArena = arena as ExtendedNativeFileArenaHandle
      const executeReconcile = () =>
        extendedArena.reconcileSubtrees!(
          dirsToScan,
          combinedUpserts,
          removedPaths,
          effectiveReconcileRemovedPrefixes,
          {
            scanOptions: this.getReconcileScanOptions(),
            ...(walSnapshotPath ? { walSnapshotPath } : {}),
            recentMtimeCutoffSec: checkNovelty
              ? Math.max(0, Math.floor((now - NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS) / 1000))
              : undefined,
            settleMtimeCutoffSec: checkNovelty
              ? Math.max(0, Math.floor((now - NATIVE_RECENT_CREATE_SETTLE_MS - 1_000) / 1000))
              : undefined,
            recentFileCap: checkNovelty ? NATIVE_SUBTREE_SETTLE_LSTAT_CAP : 0,
            noveltyExcludeExtensions: checkNovelty
              ? [...RECOMMENDABLE_NEW_FILE_POLICY.excludeExtensions]
              : undefined,
            noveltyExcludeBasenames: checkNovelty
              ? [...RECOMMENDABLE_NEW_FILE_POLICY.excludeBasenames]
              : undefined,
            noveltyExcludeSegments: checkNovelty
              ? [...RECOMMENDABLE_NEW_FILE_POLICY.excludeSegments]
              : undefined,
            noveltyRequireExtension: checkNovelty
              ? RECOMMENDABLE_NEW_FILE_POLICY.requireExtension
              : undefined,
            noveltyExcludeDotfiles: checkNovelty
              ? RECOMMENDABLE_NEW_FILE_POLICY.excludeDotfiles
              : undefined
          }
        )
      const reconciled = await (
        walSnapshotPath && this.deps.runExclusivePersistence
          ? this.deps.runExclusivePersistence(executeReconcile)
          : executeReconcile()
      ).catch((error) => {
        this.deps.logWarn('Native subtree reconcile failed', error, {
          scannedSubtrees: dirsToScan.length
        })
        return null
      })

      if (reconciled) {
        for (const dir of dirsToScan) {
          this.reconcileRetryCounts.delete(this.toCompareKey(dir))
        }
        const scannedRoots = dirsToScan.filter((dir) => activeRootSet.has(this.toCompareKey(dir)))
        if (scannedRoots.length > 0) {
          this.recordRootScanCompleted(scannedRoots, {
            timestamp: this.nowFn(),
            upToSeq: batchStartSeq
          })
        }
        if (stormCollapses > 0) {
          this.deps.logDebug('Collapsed FSEvents burst into bounded subtree scans', {
            collapses: stormCollapses,
            scannedSubtrees: dirsToScan.length
          })
        }
        if (checkNovelty) {
          for (const candidatePath of reconciled.newRecentFilePaths) {
            if (isRecommendableNewFile({ path: candidatePath, isDir: false })) {
              hasSubtreeRecommendableFile = true
              break
            }
          }
          if (!hasSubtreeRecommendableFile) {
            await inspectSettleCandidates(reconciled.settleCandidatePaths)
          }
        }
        const hasMutation =
          typeof reconciled.mutatedCount === 'number'
            ? reconciled.mutatedCount > 0
            : combinedUpserts.length > 0 ||
              reconciled.scannedCount > 0 ||
              removedPaths.length > 0 ||
              collapsedRemovedPrefixes.length > 0
        const persistSucceeded = reconciled.persisted !== false
        const walAppended = Boolean(
          walSnapshotPath && hasMutation && persistSucceeded && (reconciled.walAppended ?? true)
        )
        if (persistSucceeded) {
          this.commitBatchEventId(batchMaxEventId)
        } else {
          // WAL/snapshot write failed after in-memory mutation: do NOT advance the FSEvents
          // checkpoint; retain pending event watermark and force snapshot dirty marking so a
          // subsequent full snapshot persists the mutated arena safely.
          this.pendingMaxEventId = maxFsEventId(this.pendingMaxEventId, batchMaxEventId)
          this.deps.logWarn(
            'Native FSEvents subtree reconcile failed to persist WAL; checkpoint held back',
            reconciled.persistError ?? 'unknown persistence error',
            { scannedSubtrees: dirsToScan.length, mutatedCount: reconciled.mutatedCount }
          )
        }
        if (
          !hasMutation &&
          persistSucceeded &&
          !hasFreshRecommendableFile &&
          !hasSubtreeRecommendableFile
        ) {
          this.deps.logDebug('Skipped no-op native FSEvents subtree reconcile', {
            scannedSubtrees: dirsToScan.length,
            scannedCount: reconciled.scannedCount,
            activeCount: reconciled.stats.activeCount
          })
          return
        }
        const summary: NativeFsDeltaSummary = {
          upserts: combinedUpserts.length + reconciled.scannedCount,
          removedPaths: removedPaths.length,
          removedPrefixes: collapseSubtreePaths(
            [...collapsedRemovedPrefixes, ...dirsToScan],
            compareKey
          ).length,
          hasFreshRecommendableFile,
          hasSubtreeRecommendableFile,
          stormCollapsed,
          mutated: hasMutation || !persistSucceeded,
          ...(walAppended ? { walAppended: true } : {})
        }
        this.deps.logDebug('Applied native FSEvents subtree reconcile', {
          ...summary,
          persisted: persistSucceeded,
          activeCount: reconciled.stats.activeCount
        })
        this.deps.onDeltaApplied(summary)
        return
      }

      // Reconcile rejected: re-queue the failed subtrees (bounded) and fall through so any
      // independent file upserts/removals in the same batch are still applied via applyDeltaAsync.
      // Once a subtree exhausts retries, hand it to the JS `scanBulkFn` fallback so the `must-scan`
      // invalidation is not dropped silently.
      for (const dir of dirsToScan) {
        const dirKey = this.toCompareKey(dir)
        const attempts = this.reconcileRetryCounts.get(dirKey) ?? 0
        if (attempts < 3 && !this.stopping && !this.pendingEvents.has(dirKey)) {
          this.reconcileRetryCounts.set(dirKey, attempts + 1)
          this.pendingEvents.set(dirKey, {
            eventId: '0',
            path: dir,
            kind: 'dir',
            action: 'must-scan',
            flags: 0,
            isHistoryDone: false
          })
          hasUnappliedSubtrees = true
          this.pendingMaxEventId = maxFsEventId(this.pendingMaxEventId, batchMaxEventId)
        } else {
          this.reconcileRetryCounts.delete(dirKey)
          fallbackDirsToScan.push(dir)
        }
      }
    }

    let fallbackScannedRoots: string[] = []
    if (fallbackDirsToScan.length > 0 && !this.stopping) {
      const scanOptions = this.getReconcileScanOptions()
      const isDirConfirmedAbsent = async (dir: string): Promise<boolean> => {
        try {
          const stat = await this.lstatFn(dir)
          return stat.isSymbolicLink() || !stat.isDirectory()
        } catch (error) {
          return isMissingFileError(error)
        }
      }

      const succeededFallbackDirs: string[] = []
      const absentFallbackDirs: string[] = []
      const fallbackEntries: NativeBulkScanResult['entries'] = []
      let hasErroredFallbackRoot = false

      const combinedScan = await this.scanBulkFn(fallbackDirsToScan, scanOptions).catch(() => null)
      if (!this.stopping) {
        if (combinedScan && combinedScan.errorCount === 0) {
          succeededFallbackDirs.push(...fallbackDirsToScan)
          fallbackEntries.push(...combinedScan.entries)
        } else if (fallbackDirsToScan.length === 1) {
          const dir = fallbackDirsToScan[0]!
          if (combinedScan && (await isDirConfirmedAbsent(dir))) {
            absentFallbackDirs.push(dir)
          } else {
            hasUnappliedSubtrees = true
            if (activeRootSet.has(this.toCompareKey(dir))) {
              hasErroredFallbackRoot = true
            }
            this.deps.logWarn(
              'Fallback bulk scan reported errors for subtree; preserving indexed entries for recovery',
              undefined,
              {
                dir,
                errorCount: combinedScan?.errorCount ?? -1
              }
            )
          }
        } else {
          for (const dir of fallbackDirsToScan) {
            if (this.stopping) break
            const singleScan = await this.scanBulkFn([dir], scanOptions).catch(() => null)
            if (this.stopping) break
            if (singleScan && singleScan.errorCount === 0) {
              succeededFallbackDirs.push(dir)
              fallbackEntries.push(...singleScan.entries)
            } else if (singleScan && (await isDirConfirmedAbsent(dir))) {
              absentFallbackDirs.push(dir)
            } else {
              hasUnappliedSubtrees = true
              if (activeRootSet.has(this.toCompareKey(dir))) {
                hasErroredFallbackRoot = true
              }
              this.deps.logWarn(
                'Fallback bulk scan reported errors for subtree; preserving indexed entries for recovery',
                undefined,
                {
                  dir,
                  errorCount: singleScan?.errorCount ?? -1
                }
              )
            }
          }
        }
      }

      if (!this.stopping) {
        if (hasErroredFallbackRoot) {
          this.syncDeferredRootsToCheckpoint()
        }
        const resolvedFallbackDirs = [...succeededFallbackDirs, ...absentFallbackDirs]
        fallbackScannedRoots = resolvedFallbackDirs.filter((dir) =>
          activeRootSet.has(this.toCompareKey(dir))
        )
        for (const dir of succeededFallbackDirs) {
          removedPrefixes.push(dir)
          if (!activeRootSet.has(this.toCompareKey(dir))) {
            try {
              const dirStat = await this.lstatFn(dir)
              const dirName = path.basename(dir)
              if (
                !dirStat.isSymbolicLink() &&
                dirStat.isDirectory() &&
                isSearchableNativeEntry(dir, dirName, true, activeRoots)
              ) {
                upserts.push({
                  dir: path.dirname(dir),
                  name: dirName,
                  isDir: true,
                  mtimeSec: Math.max(0, Math.floor(dirStat.mtimeMs / 1000))
                })
              }
            } catch {
              // Directory disappeared between event and scan; removedPrefixes already covers it.
            }
          }
        }
        for (const dir of absentFallbackDirs) {
          pushRemovedPrefix(dir)
        }
        const recentIndexedSubtreeCandidates: string[] = []
        for (const entry of fallbackEntries) {
          upserts.push({
            dir: entry.dir,
            name: entry.name,
            isDir: entry.isDir,
            mtimeSec: entry.mtimeSec
          })
          if (
            !stormCollapsed &&
            !entry.isDir &&
            !hasSubtreeRecommendableFile &&
            !hasFreshRecommendableFile
          ) {
            const entryPath = path.join(entry.dir, entry.name)
            const mtimeMs = entry.mtimeSec * 1000
            if (
              now - mtimeMs <= NATIVE_RECOMMENDATION_NOVELTY_MAX_AGE_MS &&
              isRecommendableNewFile({ path: entryPath, isDir: false })
            ) {
              if (!hasPathInArena(entryPath)) {
                hasSubtreeRecommendableFile = true
              } else if (
                mtimeMs >= now - NATIVE_RECENT_CREATE_SETTLE_MS - 1_000 &&
                recentIndexedSubtreeCandidates.length < NATIVE_SUBTREE_SETTLE_LSTAT_CAP
              ) {
                recentIndexedSubtreeCandidates.push(entryPath)
              }
            }
          }
        }
        await inspectSettleCandidates(recentIndexedSubtreeCandidates)
      }
    }

    if (this.stopping) return

    if (stormCollapses > 0) {
      this.deps.logDebug('Collapsed FSEvents burst into bounded subtree scans', {
        collapses: stormCollapses,
        scannedSubtrees: dirsToScan.length
      })
    }

    const collapsedRemovedPrefixes = collapseSubtreePaths(removedPrefixes, compareKey)
    const effectiveRemovedPrefixes = expandRemovedPrefixesWithLegacy(collapsedRemovedPrefixes)
    if (
      (upserts.length > 0 || removedPaths.length > 0 || effectiveRemovedPrefixes.length > 0) &&
      arena
    ) {
      const extArena = arena as ExtendedNativeFileArenaHandle
      const executeDelta = async (): Promise<{
        stats: NativeArenaIndexStats
        walAppended: boolean
        walStats?: NativeWalStats
      }> => {
        const stats: NativeArenaIndexStats =
          typeof arena.applyDeltaAsync === 'function'
            ? await arena.applyDeltaAsync(upserts, removedPaths, effectiveRemovedPrefixes)
            : arena.applyDelta(upserts, removedPaths, effectiveRemovedPrefixes)
        const walSnapshotPath = this.deps.getWalSnapshotPath?.() ?? null
        if (
          walSnapshotPath &&
          (typeof extArena.appendDeltaWal === 'function' ||
            typeof extArena.appendDeltaWalSync === 'function')
        ) {
          try {
            const walStats =
              typeof extArena.appendDeltaWal === 'function'
                ? await extArena.appendDeltaWal(
                    walSnapshotPath,
                    upserts,
                    removedPaths,
                    effectiveRemovedPrefixes
                  )
                : extArena.appendDeltaWalSync!(
                    walSnapshotPath,
                    upserts,
                    removedPaths,
                    effectiveRemovedPrefixes
                  )
            return { stats, walAppended: true, walStats }
          } catch (error) {
            this.deps.logWarn('Failed to append inline FSEvents delta WAL', error)
          }
        }
        return { stats, walAppended: false }
      }

      const deltaOutcome = this.deps.runExclusivePersistence
        ? await this.deps.runExclusivePersistence(executeDelta)
        : await executeDelta()

      if (fallbackScannedRoots.length > 0) {
        this.recordRootScanCompleted(fallbackScannedRoots, {
          timestamp: this.nowFn(),
          upToSeq: batchStartSeq
        })
      }
      if (!hasUnappliedSubtrees) {
        this.commitBatchEventId(batchMaxEventId)
      }
      const summary: NativeFsDeltaSummary = {
        upserts: upserts.length,
        removedPaths: removedPaths.length,
        removedPrefixes: collapsedRemovedPrefixes.length,
        hasFreshRecommendableFile,
        hasSubtreeRecommendableFile,
        stormCollapsed,
        mutated: true,
        walAppended: deltaOutcome.walAppended,
        ...(deltaOutcome.walStats ? { walStats: deltaOutcome.walStats } : {}),
        ...(deltaOutcome.walAppended
          ? {}
          : {
              deltaPayload: {
                upserts,
                removedPaths,
                removedPrefixes: effectiveRemovedPrefixes
              }
            })
      }
      this.deps.logDebug('Applied native FSEvents delta', {
        ...summary,
        activeCount: deltaOutcome.stats.activeCount
      })
      this.deps.onDeltaApplied(summary)
    } else if (!hasUnappliedSubtrees) {
      this.commitBatchEventId(batchMaxEventId)
    }
  }
}
