import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const MAX_CONFLICT_ARCHIVE_ENTRIES = 100

export type SyncConflictResolutionStrategy = 'keep_local' | 'accept_remote' | 'merge'

export interface SyncConflictRecord {
  id: string
  itemId: string
  qualifiedName: string
  localSnapshot: unknown
  remoteSnapshot: unknown
  serverUpdatedAt: string
  serverDeviceId: string | null
  detectedAt: string
  resolvedAt?: string | null
  resolution?: SyncConflictResolutionStrategy | null
}

export interface RecordSyncConflictInput {
  id?: string
  itemId: string
  qualifiedName: string
  localSnapshot: unknown
  remoteSnapshot: unknown
  serverUpdatedAt: string
  serverDeviceId: string | null
  detectedAt?: string
}

export interface SyncConflictResolveResult {
  id: string
  itemId: string
  qualifiedName: string
  strategy: SyncConflictResolutionStrategy
  resolvedPayload: unknown
  resolvedAt: string
}

export class SyncConflictArchiveError extends Error {
  constructor(
    public readonly code:
      | 'SYNC_CONFLICT_NOT_FOUND'
      | 'SYNC_CONFLICT_ALREADY_RESOLVED'
      | 'SYNC_CONFLICT_INVALID_STRATEGY'
      | 'SYNC_CONFLICT_MERGE_PAYLOAD_REQUIRED'
      | 'SYNC_CONFLICT_REMOTE_SNAPSHOT_UNAVAILABLE',
    message: string
  ) {
    super(message)
    this.name = 'SyncConflictArchiveError'
  }
}

interface PersistedConflictArchiveV1 {
  version: 1
  entries: SyncConflictRecord[]
}

function cloneSnapshot<T>(value: T): T {
  if (value === undefined || value === null) return value
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // Fallback to JSON round-trip for non-cloneable plain payloads.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

function isValidStrategy(value: unknown): value is SyncConflictResolutionStrategy {
  return value === 'keep_local' || value === 'accept_remote' || value === 'merge'
}

export interface SyncConflictArchiveOptions {
  maxEntries?: number
  filePath?: string | null
  now?: () => string
}

/**
 * Non-destructive bounded-LRU conflict archive for Cloud Sync.
 * Captures paired local and remote snapshots when `push()` returns conflicts
 * so concurrent edits are never silently clobbered by LWW overwrites.
 */
export class SyncConflictArchive {
  private readonly maxEntries: number
  private readonly now: () => string
  private filePath: string | null
  /** Insertion/LRU ordered map: oldest entry first, most-recently-touched entry last. */
  private entries = new Map<string, SyncConflictRecord>()
  private loadedFromDisk = false

  constructor(options: SyncConflictArchiveOptions = {}) {
    const requestedMax = options.maxEntries ?? MAX_CONFLICT_ARCHIVE_ENTRIES
    this.maxEntries =
      Number.isFinite(requestedMax) && requestedMax >= 1
        ? Math.floor(requestedMax)
        : MAX_CONFLICT_ARCHIVE_ENTRIES
    this.filePath = options.filePath ?? null
    this.now = options.now ?? (() => new Date().toISOString())
  }

  configurePersistence(filePath: string | null): void {
    if (this.filePath === filePath) return
    this.filePath = filePath
    this.loadedFromDisk = false
    this.ensureLoaded()
  }

  private ensureLoaded(): void {
    if (this.loadedFromDisk) return
    this.loadedFromDisk = true
    if (!this.filePath) return

    try {
      const raw = readFileSync(this.filePath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PersistedConflictArchiveV1>
      if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return

      const hydrated = new Map<string, SyncConflictRecord>()
      for (const entry of parsed.entries) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          typeof entry.id !== 'string' ||
          typeof entry.itemId !== 'string' ||
          typeof entry.qualifiedName !== 'string' ||
          typeof entry.serverUpdatedAt !== 'string' ||
          typeof entry.detectedAt !== 'string'
        ) {
          continue
        }
        hydrated.set(entry.id, {
          id: entry.id,
          itemId: entry.itemId,
          qualifiedName: entry.qualifiedName,
          localSnapshot: cloneSnapshot(entry.localSnapshot),
          remoteSnapshot: cloneSnapshot(entry.remoteSnapshot),
          serverUpdatedAt: entry.serverUpdatedAt,
          serverDeviceId: typeof entry.serverDeviceId === 'string' ? entry.serverDeviceId : null,
          detectedAt: entry.detectedAt,
          resolvedAt: typeof entry.resolvedAt === 'string' ? entry.resolvedAt : null,
          resolution: isValidStrategy(entry.resolution) ? entry.resolution : null
        })
      }
      // Merge existing in-memory records on top of hydrated disk records so early writes aren't lost.
      for (const [id, record] of this.entries.entries()) {
        hydrated.set(id, record)
      }
      this.entries = hydrated
      this.trimToCapacity()
    } catch {
      // Missing or unreadable archive file starts fresh; next write creates a valid v1 envelope.
    }
  }

  private persist(): void {
    if (!this.filePath) return
    try {
      const dir = dirname(this.filePath)
      mkdirSync(dir, { recursive: true })
      const payload: PersistedConflictArchiveV1 = {
        version: 1,
        entries: Array.from(this.entries.values())
      }
      const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tempPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
      renameSync(tempPath, this.filePath)
    } catch {
      // Keep in-memory archive authoritative even if disk persistence temporarily fails.
    }
  }

  private trimToCapacity(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      this.entries.delete(oldestKey)
    }
  }

  private touchEntry(record: SyncConflictRecord): void {
    this.entries.delete(record.id)
    this.entries.set(record.id, record)
    this.trimToCapacity()
  }

  private findUnresolvedByItem(itemIdOrQualifiedName: string): SyncConflictRecord | null {
    const target = itemIdOrQualifiedName.trim()
    if (!target) return null
    let matched: SyncConflictRecord | null = null
    for (const record of this.entries.values()) {
      if (record.resolvedAt) continue
      if (record.itemId === target || record.qualifiedName === target) {
        matched = record
      }
    }
    return matched
  }

  recordConflict(input: RecordSyncConflictInput): SyncConflictRecord {
    this.ensureLoaded()
    const detectedAt = input.detectedAt ?? this.now()
    const existing = this.findUnresolvedByItem(input.itemId)

    const record: SyncConflictRecord = {
      id: input.id ?? existing?.id ?? `conflict_${randomUUID()}`,
      itemId: input.itemId,
      qualifiedName: input.qualifiedName,
      localSnapshot: cloneSnapshot(input.localSnapshot),
      remoteSnapshot:
        input.remoteSnapshot !== undefined
          ? cloneSnapshot(input.remoteSnapshot)
          : cloneSnapshot(existing?.remoteSnapshot ?? null),
      serverUpdatedAt: input.serverUpdatedAt,
      serverDeviceId: input.serverDeviceId ?? null,
      detectedAt,
      resolvedAt: null,
      resolution: null
    }

    this.touchEntry(record)
    this.persist()
    return cloneSnapshot(record)
  }

  updateRemoteSnapshot(
    itemIdOrQualifiedName: string,
    remoteSnapshot: unknown,
    serverMeta?: { serverUpdatedAt?: string; serverDeviceId?: string | null }
  ): SyncConflictRecord | null {
    this.ensureLoaded()
    const existing = this.findUnresolvedByItem(itemIdOrQualifiedName)
    if (!existing) return null

    const updated: SyncConflictRecord = {
      ...existing,
      remoteSnapshot: cloneSnapshot(remoteSnapshot),
      serverUpdatedAt: serverMeta?.serverUpdatedAt ?? existing.serverUpdatedAt,
      serverDeviceId:
        serverMeta && 'serverDeviceId' in serverMeta
          ? (serverMeta.serverDeviceId ?? null)
          : existing.serverDeviceId
    }
    this.touchEntry(updated)
    this.persist()
    return cloneSnapshot(updated)
  }

  hasUnresolvedConflict(itemIdOrQualifiedName: string): boolean {
    this.ensureLoaded()
    return this.findUnresolvedByItem(itemIdOrQualifiedName) !== null
  }

  getConflict(id: string): SyncConflictRecord | null {
    this.ensureLoaded()
    const record = this.entries.get(id)
    if (!record) return null
    // LRU touch on explicit read
    this.touchEntry(record)
    return cloneSnapshot(record)
  }

  listConflicts(options?: { includeResolved?: boolean }): SyncConflictRecord[] {
    this.ensureLoaded()
    const includeResolved = Boolean(options?.includeResolved)
    const items: SyncConflictRecord[] = []
    for (const record of this.entries.values()) {
      if (!includeResolved && record.resolvedAt) continue
      items.push(cloneSnapshot(record))
    }
    // Present newest conflicts first.
    return items.reverse()
  }

  resolveConflict(
    id: string,
    strategy: SyncConflictResolutionStrategy,
    mergedPayload?: unknown
  ): SyncConflictResolveResult {
    this.ensureLoaded()
    if (!isValidStrategy(strategy)) {
      throw new SyncConflictArchiveError(
        'SYNC_CONFLICT_INVALID_STRATEGY',
        `Unsupported conflict resolution strategy: ${String(strategy)}`
      )
    }

    const record = this.entries.get(id)
    if (!record) {
      throw new SyncConflictArchiveError(
        'SYNC_CONFLICT_NOT_FOUND',
        `Sync conflict "${id}" was not found`
      )
    }
    if (record.resolvedAt) {
      throw new SyncConflictArchiveError(
        'SYNC_CONFLICT_ALREADY_RESOLVED',
        `Sync conflict "${id}" has already been resolved`
      )
    }

    let resolvedPayload: unknown
    if (strategy === 'keep_local') {
      resolvedPayload = cloneSnapshot(record.localSnapshot)
    } else if (strategy === 'accept_remote') {
      if (record.remoteSnapshot === null || record.remoteSnapshot === undefined) {
        throw new SyncConflictArchiveError(
          'SYNC_CONFLICT_REMOTE_SNAPSHOT_UNAVAILABLE',
          `Remote snapshot for conflict "${id}" has not been fetched yet`
        )
      }
      resolvedPayload = cloneSnapshot(record.remoteSnapshot)
    } else {
      if (mergedPayload === undefined) {
        throw new SyncConflictArchiveError(
          'SYNC_CONFLICT_MERGE_PAYLOAD_REQUIRED',
          'Merged payload is required when resolving a conflict with strategy "merge"'
        )
      }
      resolvedPayload = cloneSnapshot(mergedPayload)
    }

    const resolvedAt = this.now()
    const updated: SyncConflictRecord = {
      ...record,
      resolvedAt,
      resolution: strategy
    }
    this.touchEntry(updated)
    this.persist()

    return {
      id: updated.id,
      itemId: updated.itemId,
      qualifiedName: updated.qualifiedName,
      strategy,
      resolvedPayload,
      resolvedAt
    }
  }

  size(options?: { includeResolved?: boolean }): number {
    this.ensureLoaded()
    if (options?.includeResolved) return this.entries.size
    let count = 0
    for (const record of this.entries.values()) {
      if (!record.resolvedAt) count += 1
    }
    return count
  }

  clear(): void {
    this.entries.clear()
    this.loadedFromDisk = true
    this.persist()
  }
}

export const syncConflictArchive = new SyncConflictArchive()

export function setConflictArchiveRootPath(rootPath: string): void {
  if (!rootPath) {
    syncConflictArchive.configurePersistence(null)
    return
  }
  syncConflictArchive.configurePersistence(join(rootPath, 'config', 'sync-conflict-archive.json'))
}

export function listConflicts(options?: { includeResolved?: boolean }): SyncConflictRecord[] {
  return syncConflictArchive.listConflicts(options)
}

export function resolveConflict(
  id: string,
  strategy: SyncConflictResolutionStrategy,
  mergedPayload?: unknown
): SyncConflictResolveResult {
  return syncConflictArchive.resolveConflict(id, strategy, mergedPayload)
}
