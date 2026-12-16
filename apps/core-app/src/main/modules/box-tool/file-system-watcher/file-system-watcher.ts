import type { ModuleKey } from '@talex-touch/utils'
import fs from 'node:fs/promises'
import process from 'node:process'
import path from 'node:path'
import { getLogger } from '@talex-touch/utils/common/logger'
import {
  CONTEXT_DEPENDENT_BLACKLISTED_DIRS,
  FILE_SCAN_MAX_DEPTH
} from '@talex-touch/utils/common/file-scan-constants'
import {
  fileFilterService,
  holdsProjectMarker
} from '@talex-touch/utils/common/file-filter-service'
import { pollingService } from '@talex-touch/utils/common/utils/polling'
import * as chokidar from 'chokidar'
import * as chokidarFsevents from 'chokidar-fsevents'
import {
  DirectoryAddedEvent,
  DirectoryUnlinkedEvent,
  FileAddedEvent,
  FileChangedEvent,
  FileWatchRootRecoveredEvent,
  FileWatchSubtreeInvalidatedEvent,
  FileUnlinkedEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import { BaseModule } from '../../abstract-base-module'
import {
  PermissionStatus,
  platformPermissionService
} from '../../system/platform-permission-service'
import {
  findBuildOutputParentDirectories,
  findBuildOutputParentDirectoriesBelowRoot,
  findDeepestContainingRoot,
  holdsExtendedProjectMarker,
  isExtendedProjectMarker
} from '../addon/files/file-traversal-policy'
import { MacOSFileWatcher } from './macos-file-watcher'

const isMac = process.platform === 'darwin'
const MAC_PHOTOS_LIBRARY_MARKER = 'Photos Library.photoslibrary'
export const FILE_WATCH_STABILITY_THRESHOLD_MS = 500
export const FILE_WATCH_POLL_INTERVAL_MS = 100
const WATCH_PROJECT_MARKER_CACHE_TTL_MS = 30_000
const WATCH_PROJECT_MARKER_CACHE_MAX_ENTRIES = 2_048
const fileSystemWatcherLog = getLogger('file-system-watcher')

interface PendingPath {
  path: string
  depth: number
}

interface ProjectMarkerCacheEntry {
  hasMarker: boolean
  expiresAt: number
}

export interface FileWatchPathExclusionFilterOptions {
  /** Optional sync reader for deterministic unit tests; omitted in production to keep main thread non-blocking. */
  readdirSync?: (directoryPath: string) => readonly string[]
  readdirAsync?: (directoryPath: string) => Promise<readonly string[]>
  now?: () => number
  ttlMs?: number
  maxEntries?: number
}

/**
 * Exclusion filter for whole-home watchers. Drops unconditional excluded subtrees and
 * project-scoped build/output folders (`build`, `dist`, `out`, `target`, etc.) backed by a
 * bounded TTL project-marker cache (with cleanup fallback for previously observed project roots),
 * while leaving personal folders such as `~/Documents/build/outputs` and `~/Documents/build/tmp`
 * observable.
 *
 * Uses non-blocking `fs.readdir` in production so the Electron main thread never blocks on
 * synchronous `fs.readdirSync` during filesystem event bursts.
 */
export class FileWatchPathExclusionFilter {
  private readonly cache = new Map<string, ProjectMarkerCacheEntry>()
  private readonly knownProjectDirs = new Map<string, number>()
  private readonly inFlightReads = new Map<string, Promise<boolean>>()
  private readonly readdirSync?: (directoryPath: string) => readonly string[]
  private readonly readdirAsync: (directoryPath: string) => Promise<readonly string[]>
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly maxEntries: number

  constructor(options: FileWatchPathExclusionFilterOptions = {}) {
    this.readdirSync = options.readdirSync
    this.readdirAsync = options.readdirAsync ?? ((dir) => fs.readdir(dir))
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? WATCH_PROJECT_MARKER_CACHE_TTL_MS
    this.maxEntries = options.maxEntries ?? WATCH_PROJECT_MARKER_CACHE_MAX_ENTRIES
  }

  async isExcludedAsync(watchPath: string): Promise<boolean> {
    const resolved = path.resolve(watchPath)
    if (await this.isBuildOutputSubtreeExcludedAsync(resolved)) return true

    let candidate = resolved
    while (true) {
      if (
        fileFilterService.getTraversalExclusionReason(candidate, undefined, {
          siblingNames: []
        }) !== null
      ) {
        return true
      }
      const lowerName = path.basename(candidate).toLowerCase()
      if (CONTEXT_DEPENDENT_BLACKLISTED_DIRS.has(lowerName)) {
        const parentDir = path.dirname(candidate)
        if (parentDir !== candidate && (await this.isInsideProjectAsync(parentDir))) {
          return true
        }
      }
      const parent = path.dirname(candidate)
      if (parent === candidate) return false
      candidate = parent
    }
  }

  async isBuildOutputSubtreeExcludedAsync(watchPath: string): Promise<boolean> {
    const resolved = path.resolve(watchPath)
    const buildParents = findBuildOutputParentDirectories(resolved)
    for (const parentDir of buildParents) {
      if (await this.isInsideProjectAsync(parentDir)) return true
    }
    return false
  }

  isExcluded(watchPath: string): boolean {
    const resolved = path.resolve(watchPath)
    if (this.isBuildOutputSubtreeExcluded(resolved)) return true

    let candidate = resolved
    while (true) {
      // An event backend may ask only about the leaf even when an excluded ancestor was never
      // surfaced to the callback. Walk upward so node_modules/.git/Library remain closed subtrees.
      if (
        fileFilterService.getTraversalExclusionReason(candidate, undefined, {
          siblingNames: []
        }) !== null
      ) {
        return true
      }
      const lowerName = path.basename(candidate).toLowerCase()
      if (CONTEXT_DEPENDENT_BLACKLISTED_DIRS.has(lowerName)) {
        const parentDir = path.dirname(candidate)
        if (parentDir !== candidate && this.isInsideProject(parentDir)) {
          return true
        }
      }
      const parent = path.dirname(candidate)
      if (parent === candidate) return false
      candidate = parent
    }
  }

  isBuildOutputSubtreeExcluded(watchPath: string): boolean {
    const resolved = path.resolve(watchPath)
    const buildParents = findBuildOutputParentDirectories(resolved)
    return buildParents.some((parentDir) => this.isInsideProject(parentDir))
  }

  isBuildOutputSubtreeExcludedBelowRoots(watchPath: string, roots: readonly string[]): boolean {
    const resolved = path.resolve(watchPath)
    const normalizedRoots = roots.map((entry) => path.resolve(entry))
    const root = findDeepestContainingRoot(resolved, normalizedRoots)
    if (root !== null) {
      if (resolved === root) return false
      const buildParents = findBuildOutputParentDirectoriesBelowRoot(resolved, root)
      return buildParents.some((parentDir) => this.isInsideProject(parentDir))
    }
    return this.isBuildOutputSubtreeExcluded(resolved)
  }

  invalidateDirectory(directoryPath: string): void {
    this.cache.delete(path.resolve(directoryPath))
  }

  invalidateSubtree(directoryPath: string): void {
    const resolved = path.resolve(directoryPath)
    const prefix = resolved.endsWith(path.sep) ? resolved : `${resolved}${path.sep}`
    for (const key of this.cache.keys()) {
      if (key === resolved || key.startsWith(prefix)) {
        this.cache.delete(key)
      }
    }
  }

  clear(): void {
    this.cache.clear()
    this.knownProjectDirs.clear()
  }

  private isInsideProject(directoryPath: string): boolean {
    let current = path.resolve(directoryPath)
    while (holdsProjectMarker(current, ['.git'])) {
      if (this.directoryHasProjectMarker(current)) return true
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
    return false
  }

  private rememberKnownProject(directoryPath: string, expiresAt: number): void {
    if (
      this.knownProjectDirs.size >= this.maxEntries &&
      !this.knownProjectDirs.has(directoryPath)
    ) {
      const oldest = this.knownProjectDirs.keys().next()
      if (!oldest.done) this.knownProjectDirs.delete(oldest.value)
    }
    this.knownProjectDirs.set(directoryPath, expiresAt)
  }

  private storeMarkerVerdict(directoryPath: string, hasMarker: boolean, now: number): boolean {
    if (hasMarker) {
      this.rememberKnownProject(directoryPath, now + this.ttlMs)
    } else {
      this.knownProjectDirs.delete(directoryPath)
    }
    if (this.cache.size >= this.maxEntries && !this.cache.has(directoryPath)) {
      const oldest = this.cache.keys().next()
      if (!oldest.done) this.cache.delete(oldest.value)
    }
    this.cache.set(directoryPath, { hasMarker, expiresAt: now + this.ttlMs })
    return hasMarker
  }

  private fallbackKnownProjectVerdict(directoryPath: string, now: number): boolean {
    const knownUntil = this.knownProjectDirs.get(directoryPath)
    if (knownUntil !== undefined && knownUntil > now) {
      return true
    }
    if (knownUntil !== undefined) this.knownProjectDirs.delete(directoryPath)
    return false
  }

  private async isInsideProjectAsync(directoryPath: string): Promise<boolean> {
    let current = path.resolve(directoryPath)
    while (holdsProjectMarker(current, ['.git'])) {
      if (await this.directoryHasProjectMarkerAsync(current)) return true
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
    return false
  }

  private async directoryHasProjectMarkerAsync(directoryPath: string): Promise<boolean> {
    const now = this.now()
    const cached = this.cache.get(directoryPath)
    if (cached && cached.expiresAt > now) {
      return cached.hasMarker
    }
    if (this.readdirSync) {
      return this.directoryHasProjectMarker(directoryPath)
    }
    const existing = this.inFlightReads.get(directoryPath)
    if (existing) return await existing

    const probe = this.readdirAsync(directoryPath)
      .then((names) => {
        const hasMarker = holdsExtendedProjectMarker(directoryPath, names)
        return this.storeMarkerVerdict(directoryPath, hasMarker, this.now())
      })
      .catch(() => {
        const fallbackNow = this.now()
        const hasMarker = this.fallbackKnownProjectVerdict(directoryPath, fallbackNow)
        if (this.cache.size >= this.maxEntries && !this.cache.has(directoryPath)) {
          const oldest = this.cache.keys().next()
          if (!oldest.done) this.cache.delete(oldest.value)
        }
        this.cache.set(directoryPath, { hasMarker, expiresAt: fallbackNow + this.ttlMs })
        return hasMarker
      })
      .finally(() => {
        if (this.inFlightReads.get(directoryPath) === probe) {
          this.inFlightReads.delete(directoryPath)
        }
      })
    this.inFlightReads.set(directoryPath, probe)
    return await probe
  }

  private directoryHasProjectMarker(directoryPath: string): boolean {
    const now = this.now()
    const cached = this.cache.get(directoryPath)
    if (cached && cached.expiresAt > now) {
      return cached.hasMarker
    }

    if (!this.readdirSync) {
      // Never block the Electron main thread with synchronous fs.readdirSync:
      // return the retained known-project verdict immediately and warm asynchronously.
      void this.directoryHasProjectMarkerAsync(directoryPath)
      return this.fallbackKnownProjectVerdict(directoryPath, now)
    }

    let hasMarker = false
    try {
      const names = this.readdirSync(directoryPath)
      hasMarker = holdsExtendedProjectMarker(directoryPath, names)
      return this.storeMarkerVerdict(directoryPath, hasMarker, now)
    } catch {
      hasMarker = this.fallbackKnownProjectVerdict(directoryPath, now)
    }

    if (this.cache.size >= this.maxEntries && !this.cache.has(directoryPath)) {
      const oldest = this.cache.keys().next()
      if (!oldest.done) this.cache.delete(oldest.value)
    }
    this.cache.set(directoryPath, { hasMarker, expiresAt: now + this.ttlMs })
    return hasMarker
  }
}

/**
 * A module that watches the file system for application installations,
 * updates, and uninstalls, and emits events on the touchEventBus.
 * It manages multiple chokidar instances to handle different watch depths.
 */
export class FileSystemWatcherModule extends BaseModule {
  static key: symbol = Symbol.for('FileSystemWatcher')
  name: ModuleKey = FileSystemWatcherModule.key
  private watchers: Map<number, chokidar.FSWatcher | MacOSFileWatcher> = new Map()
  private watchedPaths: Set<string> = new Set()
  private watchedPathDepths: Map<string, number> = new Map()
  private pendingPaths: Map<string, PendingPath> = new Map()
  private pendingAdditions: Set<string> = new Set()
  private destroyed = false
  private closeWatchersPromise: Promise<void> | null = null
  private readonly pathExclusionFilter = new FileWatchPathExclusionFilter()

  // Bound so the same reference is used for both on() and off().
  private readonly handlePermissionsRefreshed = (): Promise<string[]> => this.tryPendingPaths()
  private readonly handleBeforeQuitStopWatchers = (): Promise<void> => this.closeWatchers()

  constructor() {
    super(FileSystemWatcherModule.key, {
      create: false
    })
  }

  private async hasAccess(p: string): Promise<boolean> {
    // Honest, TCC-aware probe. On macOS, POSIX access(R_OK) returns success for
    // user-owned-but-TCC-blocked folders (Documents/Downloads/Desktop), which
    // previously caused blocked roots to be registered as dead watches that never
    // recovered. probeFileAccessStatus enumerates the directory (what TCC gates),
    // so a blocked root honestly reports non-GRANTED and gets queued as pending
    // for the recovery poller. It also suppresses startup consent dialogs until
    // the user has made an explicit file-access determination.
    return platformPermissionService.probeFileAccessStatus(p) === PermissionStatus.GRANTED
  }

  /**
   * Get the list of paths that are pending permission.
   */
  public getPendingPaths(): string[] {
    return Array.from(this.pendingPaths.keys())
  }

  /**
   * Check whether there are paths waiting for permission.
   */
  public hasPendingPaths(): boolean {
    return this.pendingPaths.size > 0
  }

  private getOrCreateWatcher(depth: number): chokidar.FSWatcher | MacOSFileWatcher {
    if (this.watchers.has(depth)) {
      return this.watchers.get(depth)!
    }

    const options = {
      persistent: true,
      ignoreInitial: true,
      depth,
      ignored: (watchPath: string) => {
        if (isMac && watchPath.includes(MAC_PHOTOS_LIBRARY_MARKER)) return true
        if (isMac && depth === FILE_SCAN_MAX_DEPTH) {
          // A whole-home FSEvents root must not forward private/cache/dependency or project
          // build-output churn while keeping non-project folders such as ~/Documents/build live.
          return this.pathExclusionFilter.isExcluded(watchPath)
        }
        if (!isMac && depth > 1) {
          return this.pathExclusionFilter.isBuildOutputSubtreeExcludedBelowRoots(watchPath, [
            ...this.watchedPaths,
            ...this.pendingAdditions
          ])
        }
        return false
      },
      // File updates should become searchable promptly. The queue and parser still provide
      // downstream coalescing; this window only waits for an editor to finish its current write.
      awaitWriteFinish: {
        stabilityThreshold: FILE_WATCH_STABILITY_THRESHOLD_MS,
        pollInterval: FILE_WATCH_POLL_INTERVAL_MS
      }
    }
    const newWatcher =
      isMac && depth === FILE_SCAN_MAX_DEPTH
        ? new MacOSFileWatcher({
            depth,
            ignored: options.ignored,
            isExcludedAsync: (watchPath: string) =>
              this.pathExclusionFilter.isExcludedAsync(watchPath),
            stabilityThresholdMs: FILE_WATCH_STABILITY_THRESHOLD_MS,
            pollIntervalMs: FILE_WATCH_POLL_INTERVAL_MS
          })
        : ((isMac
            ? chokidarFsevents.watch([], options)
            : chokidar.watch([], options)) as unknown as chokidar.FSWatcher)

    const eventSource = newWatcher as unknown as {
      on: (event: string, handler: (...args: never[]) => void) => void
    }
    eventSource.on(
      'invalidate',
      (event: {
        path: string
        rootPath: string
        reason: 'directory-change' | 'event-loss' | 'overflow' | 'symlink-change'
      }) => {
        if (this.destroyed) return
        this.pathExclusionFilter.invalidateSubtree(event.path)
        touchEventBus.emit(
          TalexEvents.FILE_WATCH_SUBTREE_INVALIDATED,
          new FileWatchSubtreeInvalidatedEvent(event.path, event.rootPath, event.reason)
        )
      }
    )

    eventSource.on('add', (filePath: string) => {
      if (this.destroyed) return
      if (isExtendedProjectMarker(path.basename(filePath))) {
        this.pathExclusionFilter.invalidateDirectory(path.dirname(filePath))
      }
      fileSystemWatcherLog.debug(`Raw 'add' event from chokidar for path: ${filePath}`)
      touchEventBus.emit(TalexEvents.FILE_ADDED, new FileAddedEvent(filePath))
    })
    eventSource.on('addDir', (dirPath: string) => {
      if (this.destroyed) return
      fileSystemWatcherLog.debug(`Raw 'addDir' event from chokidar for path: ${dirPath}`)
      touchEventBus.emit(TalexEvents.DIRECTORY_ADDED, new DirectoryAddedEvent(dirPath))
    })
    eventSource.on('change', (filePath: string) => {
      if (this.destroyed) return
      if (isExtendedProjectMarker(path.basename(filePath))) {
        this.pathExclusionFilter.invalidateDirectory(path.dirname(filePath))
      }
      fileSystemWatcherLog.debug(`Raw 'change' event from chokidar for path: ${filePath}`)
      touchEventBus.emit(TalexEvents.FILE_CHANGED, new FileChangedEvent(filePath))
    })
    eventSource.on('unlink', (filePath: string) => {
      if (this.destroyed) return
      if (isExtendedProjectMarker(path.basename(filePath))) {
        this.pathExclusionFilter.invalidateDirectory(path.dirname(filePath))
      }
      fileSystemWatcherLog.debug(`Raw 'unlink' event from chokidar for path: ${filePath}`)
      touchEventBus.emit(TalexEvents.FILE_UNLINKED, new FileUnlinkedEvent(filePath))
    })
    eventSource.on('unlinkDir', (dirPath: string) => {
      if (this.destroyed) return
      fileSystemWatcherLog.debug(`Raw 'unlinkDir' event from chokidar for path: ${dirPath}`)
      touchEventBus.emit(TalexEvents.DIRECTORY_UNLINKED, new DirectoryUnlinkedEvent(dirPath))
    })
    eventSource.on('ready', () => {
      fileSystemWatcherLog.debug(`Watcher with depth ${depth} is ready.`)
    })
    eventSource.on('error', (error: unknown) => {
      const errorCode = (error as { code?: string }).code
      if (errorCode === 'EPERM' || errorCode === 'EACCES') {
        fileSystemWatcherLog.info(
          `Permission-limited watcher ${depth}, path will be retried when available`
        )
        return
      }
      fileSystemWatcherLog.error(`Watcher error with depth ${depth}`, { error })
    })

    this.watchers.set(depth, newWatcher)
    return newWatcher
  }

  /**
   * Try to add pending paths when permission becomes available.
   * Returns the list of paths that were successfully added.
   */
  public async tryPendingPaths(): Promise<string[]> {
    if (this.destroyed || this.pendingPaths.size === 0) {
      return []
    }

    const recovered: string[] = []
    const pathsToRetry: string[] = []

    for (const [path, pending] of this.pendingPaths.entries()) {
      if (await this.hasAccess(path)) {
        try {
          await this.addPathInternal(path, pending.depth)
          if (this.destroyed) return recovered
          this.pendingPaths.delete(path)
          recovered.push(path)
          touchEventBus.emit(
            TalexEvents.FILE_WATCH_ROOT_RECOVERED,
            new FileWatchRootRecoveredEvent(path)
          )
          fileSystemWatcherLog.info(`Successfully added pending path: ${path}`)
        } catch {
          fileSystemWatcherLog.info(`Pending path still unavailable: ${path}`)
          pathsToRetry.push(path)
        }
      } else {
        pathsToRetry.push(path)
      }
    }

    // Update pending paths with ones that still need permission
    if (pathsToRetry.length < this.pendingPaths.size) {
      const stillPending = new Map<string, PendingPath>()
      for (const path of pathsToRetry) {
        const pending = this.pendingPaths.get(path)
        if (pending) {
          stillPending.set(path, pending)
        }
      }
      this.pendingPaths = stillPending
    }

    return recovered
  }

  /**
   * Internal method to add path to watcher (assumes permission check passed)
   */
  private async addPathInternal(p: string, depth: number): Promise<void> {
    if (this.destroyed) return
    const watcher = this.getOrCreateWatcher(depth)
    await watcher.add(p)
    if (this.destroyed) return
    this.watchedPaths.add(p)
    this.watchedPathDepths.set(p, depth)
    fileSystemWatcherLog.info(`Now watching path: ${p} with depth: ${depth}`)
  }

  public async removePath(p: string): Promise<void> {
    this.pendingPaths.delete(p)
    this.pendingAdditions.delete(p)
    const depth = this.watchedPathDepths.get(p)
    this.watchedPathDepths.delete(p)
    this.watchedPaths.delete(p)
    if (depth === undefined) return
    const watcher = this.watchers.get(depth)
    if (!watcher) return
    try {
      await Promise.resolve(watcher.unwatch(p))
    } catch (error) {
      fileSystemWatcherLog.warn(`Failed to unwatch path ${p}`, { error })
    }
  }

  public async addPath(p: string, depth: number = isMac ? 1 : 4): Promise<void> {
    if (this.destroyed || this.watchedPaths.has(p) || this.pendingAdditions.has(p)) {
      fileSystemWatcherLog.debug(`Path already being watched: ${p}`)
      return
    }
    this.pendingAdditions.add(p)

    try {
      await this.registerPath(p, depth)
    } finally {
      this.pendingAdditions.delete(p)
    }
  }

  private async registerPath(p: string, depth: number): Promise<void> {
    try {
      if (isMac && p.includes(MAC_PHOTOS_LIBRARY_MARKER)) {
        fileSystemWatcherLog.info(`Skip restricted photos library path: ${p}`)
        return
      }

      const stats = await fs.stat(p)
      if (!stats.isDirectory()) {
        fileSystemWatcherLog.info(`Path is not a directory, skipping: ${p}`)
        return
      }
    } catch {
      // Path likely doesn't exist, ignore for now.
      return
    }

    // Check access permissions silently -- never show system dialogs on startup
    if (!(await this.hasAccess(p))) {
      if (!this.destroyed) this.pendingPaths.set(p, { path: p, depth })
      fileSystemWatcherLog.info(`No access to ${p}, silently queued for later`)
      return
    }

    // Permission granted or available, add to watcher
    try {
      await this.addPathInternal(p, depth)
    } catch (error: unknown) {
      // If still fails (e.g., operation not permitted), add to pending
      const errorCode = (error as { code?: string }).code
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (errorCode === 'EPERM' || errorCode === 'EACCES') {
        if (!this.destroyed) this.pendingPaths.set(p, { path: p, depth })
        fileSystemWatcherLog.info(
          `Permission denied for ${p}, added to pending queue: ${errorMessage}`
        )
      } else {
        throw error
      }
    }
  }

  async onInit(): Promise<void> {
    fileSystemWatcherLog.debug('Initializing... Watch paths will be added by consumer modules.')

    // Reconcile pending (permission-blocked) roots as soon as permissions are
    // re-checked — e.g. the user granted access in System Settings and the
    // permission page refreshed — instead of waiting for the periodic poll.
    touchEventBus.on(TalexEvents.PERMISSIONS_REFRESHED, this.handlePermissionsRefreshed)

    // The quit flow stops native streams before renderer quiesce and module unload; this module
    // is a deferred one, so by the time unloadAll reached it the before-quit budget or the dev
    // force-exit had usually already won, and the still-running FSEvents streams aborted the
    // process during environment teardown.
    touchEventBus.on(TalexEvents.BEFORE_QUIT_STOP_WATCHERS, this.handleBeforeQuitStopWatchers)

    // Start periodic permission checking for pending paths
    // Check every 30 seconds for permission changes
    pollingService.register(
      'filesystem-watcher-permission-check',
      async () => {
        await this.tryPendingPaths()
      },
      {
        interval: 30,
        unit: 'seconds',
        runImmediately: false
      }
    )
  }

  async onDestroy(): Promise<void> {
    this.destroyed = true
    fileSystemWatcherLog.info('Destroying...')

    touchEventBus.off(TalexEvents.PERMISSIONS_REFRESHED, this.handlePermissionsRefreshed)
    touchEventBus.off(TalexEvents.BEFORE_QUIT_STOP_WATCHERS, this.handleBeforeQuitStopWatchers)

    // Unregister polling task
    pollingService.unregister('filesystem-watcher-permission-check')

    await this.closeWatchers()
  }

  /**
   * Stops intake, then closes every native stream and awaits it. Shared by onDestroy and the
   * quit flow's BEFORE_QUIT_STOP_WATCHERS step; a second call joins the first instead of
   * closing twice.
   */
  private closeWatchers(): Promise<void> {
    if (this.closeWatchersPromise) return this.closeWatchersPromise
    this.destroyed = true
    this.pendingPaths.clear()
    this.pathExclusionFilter.clear()
    const watchers = Array.from(this.watchers.values())
    this.watchers.clear()
    this.closeWatchersPromise = (async () => {
      await Promise.all(watchers.map((watcher) => watcher.close()))
      this.watchedPaths.clear()
      this.watchedPathDepths.clear()
      this.pendingAdditions.clear()
      fileSystemWatcherLog.info(`Closed ${watchers.length} native watcher(s)`)
    })()
    return this.closeWatchersPromise
  }
}

const fileSystemWatcherModule = new FileSystemWatcherModule()

export { fileSystemWatcherModule }
