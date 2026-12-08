import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  NativeArenaIndexStats,
  NativeDeltaEntry,
  NativeFileArenaHandle
} from '@talex-touch/tuff-native/file-index'
import type {
  ExtendedNativeFileArenaHandle,
  NativeCompactSnapshotResult,
  NativeWalCompactOptions,
  NativeWalStats
} from './native-index-extended-types'

export const NATIVE_ARENA_SNAPSHOT_FILE = 'file-index.arena.bin'
export const NATIVE_ARENA_WAL_SUFFIX = '.wal'
export const NATIVE_FSEVENTS_CHECKPOINT_FILE = 'file-index.checkpoint.json'

export interface NativeFsCheckpointState {
  version: 1
  watchRootsKey: string
  volumeUuid: string | null
  lastEventId: string | null
  updatedAt: number
  /** Watch-root scopes whose `must-scan` invalidation was deferred and not yet reconciled. */
  deferredMustScanRoots?: string[]
}

export interface NativeIndexStoreDeps {
  getStorageDir: () => string | null
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

export interface NativeIndexRestoreResult {
  restored: boolean
  checkpoint: NativeFsCheckpointState | null
  stats: NativeArenaIndexStats | null
  wipedReason?: string
}

export function buildWatchRootsKey(roots: readonly string[]): string {
  return [...roots].sort().join('|')
}

function parseValidatedCheckpoint(
  rawJson: string,
  expectedRootsKey: string
): NativeFsCheckpointState | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  if (record.version !== 1 || record.watchRootsKey !== expectedRootsKey) {
    return null
  }
  const volumeUuid =
    typeof record.volumeUuid === 'string' && record.volumeUuid.length > 0
      ? record.volumeUuid
      : record.volumeUuid === null || record.volumeUuid === undefined
        ? null
        : undefined
  if (volumeUuid === undefined) return null

  const lastEventId =
    typeof record.lastEventId === 'string' && record.lastEventId.length > 0
      ? record.lastEventId
      : record.lastEventId === null || record.lastEventId === undefined
        ? null
        : undefined
  if (lastEventId === undefined) return null

  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : Date.now()

  let deferredMustScanRoots: string[] | undefined
  if (record.deferredMustScanRoots !== undefined) {
    if (!Array.isArray(record.deferredMustScanRoots)) {
      return null
    }
    const cleaned = Array.from(
      new Set(
        record.deferredMustScanRoots.filter(
          (entry): entry is string => typeof entry === 'string' && entry.length > 0
        )
      )
    )
    if (cleaned.length > 0) {
      deferredMustScanRoots = cleaned
    }
  }

  return {
    version: 1,
    watchRootsKey: expectedRootsKey,
    volumeUuid,
    lastEventId,
    updatedAt,
    ...(deferredMustScanRoots ? { deferredMustScanRoots } : {})
  }
}

/**
 * Handles atomic binary snapshot + JSON FSEvents checkpoint persistence and recovery.
 * Incompatible/corrupt snapshots (such as stale `TUFFIDX2` magic after a format upgrade)
 * are wiped cleanly so startup falls back to a fresh bulk scan.
 */
export class NativeIndexStore {
  private persistChain: Promise<void> = Promise.resolve()
  private snapshotEpoch = 0

  constructor(private readonly deps: NativeIndexStoreDeps) {}

  public getSnapshotEpoch(): number {
    return this.snapshotEpoch
  }

  public getPaths(): { snapshotPath: string; walPath: string; checkpointPath: string } | null {
    const dir = this.deps.getStorageDir()
    if (!dir) return null
    const snapshotPath = path.join(dir, NATIVE_ARENA_SNAPSHOT_FILE)
    return {
      snapshotPath,
      walPath: `${snapshotPath}${NATIVE_ARENA_WAL_SUFFIX}`,
      checkpointPath: path.join(dir, NATIVE_FSEVENTS_CHECKPOINT_FILE)
    }
  }

  public supportsDeltaWal(arena: NativeFileArenaHandle | null): boolean {
    if (!arena) return false
    const ext = arena as ExtendedNativeFileArenaHandle
    return typeof ext.appendDeltaWal === 'function' || typeof ext.appendDeltaWalSync === 'function'
  }

  public runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.persistChain.then(operation)
    this.persistChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  public flush(): Promise<void> {
    return this.persistChain
  }

  public async restore(
    arena: NativeFileArenaHandle,
    roots: readonly string[]
  ): Promise<NativeIndexRestoreResult> {
    const paths = this.getPaths()
    if (!paths) {
      return { restored: false, checkpoint: null, stats: null }
    }

    const expectedRootsKey = buildWatchRootsKey(roots)
    let rawCheckpoint: string
    try {
      rawCheckpoint = await fs.readFile(paths.checkpointPath, 'utf8')
    } catch {
      await this.wipe()
      return { restored: false, checkpoint: null, stats: null, wipedReason: 'checkpoint-missing' }
    }

    const checkpoint = parseValidatedCheckpoint(rawCheckpoint, expectedRootsKey)
    if (!checkpoint) {
      await this.wipe()
      return {
        restored: false,
        checkpoint: null,
        stats: null,
        wipedReason: 'checkpoint-invalid-or-roots-changed'
      }
    }

    try {
      const stat = await fs.stat(paths.snapshotPath)
      if (!stat.isFile() || stat.size <= 0) {
        await this.wipe()
        return { restored: false, checkpoint: null, stats: null, wipedReason: 'snapshot-empty' }
      }
      const stats =
        typeof arena.loadSnapshotAsync === 'function'
          ? await arena.loadSnapshotAsync(paths.snapshotPath)
          : arena.loadSnapshot(paths.snapshotPath)
      this.deps.logInfo('Loaded native file index snapshot', {
        files: stats.fileCount,
        dirs: stats.dirCount,
        arenaBytes: stats.arenaBytes
      })
      return { restored: true, checkpoint, stats }
    } catch (error) {
      this.deps.logDebug(
        'Incompatible or corrupt native file index snapshot; wiping for clean scan',
        {
          error: error instanceof Error ? error.message : String(error)
        }
      )
      await this.wipe()
      return {
        restored: false,
        checkpoint: null,
        stats: null,
        wipedReason: 'snapshot-incompatible-or-corrupt'
      }
    }
  }

  public async persist(
    arena: NativeFileArenaHandle,
    checkpoint: NativeFsCheckpointState | null
  ): Promise<boolean> {
    const paths = this.getPaths()
    if (!paths) return false

    const next = this.persistChain.then(async () => {
      const tempCheckpoint = `${paths.checkpointPath}.tmp`
      try {
        await fs.mkdir(path.dirname(paths.snapshotPath), { recursive: true })
        if (typeof arena.saveSnapshotAsync === 'function') {
          await arena.saveSnapshotAsync(paths.snapshotPath)
        } else {
          arena.saveSnapshot(paths.snapshotPath)
        }
        // Clear any pre-snapshot WAL so older deltas cannot replay onto a freshly saved full snapshot.
        await Promise.all([
          fs.rm(paths.walPath, { force: true }).catch(() => undefined),
          fs.rm(`${paths.walPath}.tmp`, { force: true }).catch(() => undefined)
        ])
        this.snapshotEpoch += 1
        if (checkpoint) {
          await fs.writeFile(tempCheckpoint, JSON.stringify(checkpoint), 'utf8')
          await fs.rename(tempCheckpoint, paths.checkpointPath)
        }
        return true
      } catch (error) {
        await fs.rm(tempCheckpoint, { force: true }).catch(() => undefined)
        this.deps.logWarn('Failed to persist native file index snapshot', error)
        return false
      }
    })

    this.persistChain = next.then(
      () => undefined,
      () => undefined
    )
    return await next
  }

  public async persistCheckpoint(checkpoint: NativeFsCheckpointState): Promise<boolean> {
    const paths = this.getPaths()
    if (!paths) return false

    const next = this.persistChain.then(async () => {
      const tempCheckpoint = `${paths.checkpointPath}.tmp`
      try {
        await fs.mkdir(path.dirname(paths.checkpointPath), { recursive: true })
        await fs.writeFile(tempCheckpoint, JSON.stringify(checkpoint), 'utf8')
        await fs.rename(tempCheckpoint, paths.checkpointPath)
        return true
      } catch (error) {
        await fs.rm(tempCheckpoint, { force: true }).catch(() => undefined)
        this.deps.logWarn('Failed to persist native file index checkpoint', error)
        return false
      }
    })

    this.persistChain = next.then(
      () => undefined,
      () => undefined
    )
    return await next
  }

  /**
   * Appends a delta WAL frame when caller already holds `runExclusive`.
   * Do NOT call outside `runExclusive`, as WAL appends must stay serialized with snapshot persists.
   */
  public async appendDeltaWalUnlocked(
    arena: NativeFileArenaHandle,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
    checkpoint: NativeFsCheckpointState | null,
    options?: { expectedEpoch?: number }
  ): Promise<{
    supported: boolean
    persisted: boolean
    skippedStaleEpoch?: boolean
    walStats?: NativeWalStats
  }> {
    const ext = arena as ExtendedNativeFileArenaHandle
    if (typeof ext.appendDeltaWal !== 'function' && typeof ext.appendDeltaWalSync !== 'function') {
      return { supported: false, persisted: false }
    }
    const paths = this.getPaths()
    if (!paths) return { supported: true, persisted: false }
    if (options?.expectedEpoch !== undefined && options.expectedEpoch !== this.snapshotEpoch) {
      return { supported: true, persisted: false, skippedStaleEpoch: true }
    }

    const tempCheckpoint = `${paths.checkpointPath}.tmp`
    try {
      await fs.mkdir(path.dirname(paths.snapshotPath), { recursive: true })
      const walStats =
        typeof ext.appendDeltaWal === 'function'
          ? await ext.appendDeltaWal(paths.snapshotPath, upserts, removedPaths, removedPrefixes)
          : ext.appendDeltaWalSync!(paths.snapshotPath, upserts, removedPaths, removedPrefixes)
      if (checkpoint) {
        await fs.writeFile(tempCheckpoint, JSON.stringify(checkpoint), 'utf8')
        await fs.rename(tempCheckpoint, paths.checkpointPath)
      }
      return { supported: true, persisted: true, walStats }
    } catch (error) {
      await fs.rm(tempCheckpoint, { force: true }).catch(() => undefined)
      this.deps.logWarn('Failed to append native file index delta WAL', error)
      return { supported: true, persisted: false }
    }
  }

  public async appendDeltaWal(
    arena: NativeFileArenaHandle,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
    checkpoint: NativeFsCheckpointState | null,
    options?: { expectedEpoch?: number }
  ): Promise<{
    supported: boolean
    persisted: boolean
    skippedStaleEpoch?: boolean
    walStats?: NativeWalStats
  }> {
    const ext = arena as ExtendedNativeFileArenaHandle
    if (typeof ext.appendDeltaWal !== 'function' && typeof ext.appendDeltaWalSync !== 'function') {
      return { supported: false, persisted: false }
    }
    if (!this.getPaths()) return { supported: true, persisted: false }

    return await this.runExclusive(() =>
      this.appendDeltaWalUnlocked(
        arena,
        upserts,
        removedPaths,
        removedPrefixes,
        checkpoint,
        options
      )
    )
  }

  public async compactSnapshotIfNeeded(
    arena: NativeFileArenaHandle,
    checkpoint: NativeFsCheckpointState | null,
    options?: NativeWalCompactOptions
  ): Promise<NativeCompactSnapshotResult | null> {
    const ext = arena as ExtendedNativeFileArenaHandle
    if (typeof ext.compactSnapshotIfNeeded !== 'function') {
      return null
    }
    const paths = this.getPaths()
    if (!paths) return null

    return await this.runExclusive(async () => {
      const tempCheckpoint = `${paths.checkpointPath}.tmp`
      try {
        const result = await ext.compactSnapshotIfNeeded!(paths.snapshotPath, options)
        if (result.compacted && checkpoint) {
          await fs.writeFile(tempCheckpoint, JSON.stringify(checkpoint), 'utf8')
          await fs.rename(tempCheckpoint, paths.checkpointPath)
        }
        return result
      } catch (error) {
        await fs.rm(tempCheckpoint, { force: true }).catch(() => undefined)
        this.deps.logWarn('Failed to compact native file index WAL snapshot', error)
        return null
      }
    })
  }

  public async wipe(): Promise<void> {
    const paths = this.getPaths()
    if (!paths) return
    const snapshotTmp = paths.snapshotPath.replace(/\.bin$/, '.tmp')
    const walTmp = `${paths.walPath}.tmp`
    const checkpointTmp = `${paths.checkpointPath}.tmp`
    await Promise.all([
      fs.rm(paths.snapshotPath, { force: true }).catch(() => undefined),
      fs.rm(paths.walPath, { force: true }).catch(() => undefined),
      fs.rm(paths.checkpointPath, { force: true }).catch(() => undefined),
      fs.rm(snapshotTmp, { force: true }).catch(() => undefined),
      fs.rm(walTmp, { force: true }).catch(() => undefined),
      fs.rm(checkpointTmp, { force: true }).catch(() => undefined)
    ])
  }
}
