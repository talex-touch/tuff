import type { Client } from '@libsql/client'

export type LibsqlClientOwnerRole =
  | 'primary'
  | 'aux'
  | 'search'
  | 'search-read'
  | 'search-write'
  | (string & {})

export interface LibsqlClosableClient {
  close: () => void | Promise<void>
}

export type LibsqlDuplicateOwnerPolicy = 'throw' | 'replace' | 'record'

export interface LibsqlClientSessionEntry {
  sessionId: string
  ownerId: string
  role: LibsqlClientOwnerRole
  dbPath: string
  openedAt: number
  closedAt?: number
  status: 'open' | 'closed'
}

export interface LibsqlClientDuplicateViolation {
  ownerId: string
  role: LibsqlClientOwnerRole
  activeSessionId: string
  incomingDbPath: string
  detectedAt: number
}

export interface LibsqlClientRegistrySnapshot {
  activeCount: number
  totalOpened: number
  totalClosed: number
  leakedCount: number
  duplicateCount: number
  owners: Record<string, LibsqlClientSessionEntry>
  activeSessions: LibsqlClientSessionEntry[]
  leakWarnings: LibsqlClientSessionEntry[]
  duplicateViolations: LibsqlClientDuplicateViolation[]
}

export interface OpenLibsqlClientOptions<TClient extends LibsqlClosableClient = Client> {
  ownerId?: string
  role: LibsqlClientOwnerRole
  dbPath: string
  create: () => TClient
  onDuplicate?: LibsqlDuplicateOwnerPolicy
}

export class DuplicateLibsqlClientOwnerError extends Error {
  readonly code = 'LIBSQL_CLIENT_OWNER_DUPLICATE'

  constructor(
    readonly ownerId: string,
    readonly role: LibsqlClientOwnerRole,
    readonly activeSessionId: string
  ) {
    super(
      `libSQL client owner '${ownerId}' (role=${role}) already holds open session '${activeSessionId}'`
    )
    this.name = 'DuplicateLibsqlClientOwnerError'
  }
}

interface InternalClientRecord<TClient extends LibsqlClosableClient = LibsqlClosableClient> {
  entry: LibsqlClientSessionEntry
  client: TClient
}

const DEFAULT_STALE_SESSION_MS = 30 * 60 * 1000

/**
 * Tracks active libSQL client/session owners across database roles (`primary`, `aux`,
 * `search`, `search-read`, `search-write`, etc.), enforcing single-owner hygiene,
 * idempotent close lifecycle, duplicate/leak detection, and diagnostic snapshots.
 */
export class LibsqlClientRegistry {
  private readonly activeByOwner = new Map<string, InternalClientRecord>()
  private readonly activeBySessionId = new Map<string, InternalClientRecord>()
  private readonly duplicateViolations: LibsqlClientDuplicateViolation[] = []
  private readonly now: () => number
  private readonly defaultStaleAfterMs: number
  private nextSessionSeq = 0
  private totalOpened = 0
  private totalClosed = 0

  constructor(options?: { now?: () => number; staleAfterMs?: number }) {
    this.now = options?.now ?? Date.now
    this.defaultStaleAfterMs = options?.staleAfterMs ?? DEFAULT_STALE_SESSION_MS
  }

  /**
   * Opens and tracks a libSQL client handle under `ownerId` (defaults to `role`).
   * Rejects duplicate active owners unless `onDuplicate` is `'replace'` or `'record'`.
   */
  open<TClient extends LibsqlClosableClient = Client>(
    options: OpenLibsqlClientOptions<TClient>
  ): { sessionId: string; client: TClient } {
    const ownerId = options.ownerId?.trim() || options.role
    const policy = options.onDuplicate ?? 'throw'
    const existing = this.activeByOwner.get(ownerId)

    if (existing) {
      this.duplicateViolations.push({
        ownerId,
        role: options.role,
        activeSessionId: existing.entry.sessionId,
        incomingDbPath: options.dbPath,
        detectedAt: this.now()
      })

      if (policy === 'throw') {
        throw new DuplicateLibsqlClientOwnerError(ownerId, options.role, existing.entry.sessionId)
      }
      if (policy === 'replace') {
        this.closeSession(existing.entry.sessionId)
      }
    }

    const client = options.create()
    this.nextSessionSeq += 1
    this.totalOpened += 1

    const sessionId = `${ownerId}#${this.nextSessionSeq}`
    const record: InternalClientRecord<TClient> = {
      entry: {
        sessionId,
        ownerId,
        role: options.role,
        dbPath: options.dbPath,
        openedAt: this.now(),
        status: 'open'
      },
      client
    }

    this.activeByOwner.set(ownerId, record)
    this.activeBySessionId.set(sessionId, record)

    return { sessionId, client }
  }

  /** Closes a specific session idempotently. Returns `true` if an open session was closed. */
  closeSession(sessionId: string): boolean {
    const record = this.activeBySessionId.get(sessionId)
    if (!record) return false

    this.detachRecord(record)
    closeClientBestEffort(record.client)
    return true
  }

  /**
   * Closes the active session registered for `ownerId` (or falls back to `fallbackClient` when
   * a client was injected directly outside `open()`, e.g. in legacy test harnesses).
   */
  closeOwner(ownerId: string, fallbackClient?: LibsqlClosableClient | null): boolean {
    const record = this.activeByOwner.get(ownerId)
    if (!record) {
      if (fallbackClient) {
        closeClientBestEffort(fallbackClient)
        return true
      }
      return false
    }

    this.detachRecord(record)
    closeClientBestEffort(record.client)
    if (fallbackClient && fallbackClient !== record.client) {
      closeClientBestEffort(fallbackClient)
    }
    return true
  }

  /** Closes all active sessions in reverse registration order and awaits async closers if any. */
  async closeAll(): Promise<number> {
    const records = [...this.activeBySessionId.values()].reverse()
    let closed = 0
    for (const record of records) {
      this.detachRecord(record)
      try {
        await record.client.close()
      } catch {
        // Best-effort shutdown close.
      }
      closed += 1
    }
    return closed
  }

  /** Returns active sessions open longer than `staleAfterMs` (`0` flags every still-open session as leaked). */
  detectLeaks(staleAfterMs = this.defaultStaleAfterMs): LibsqlClientSessionEntry[] {
    const currentNow = this.now()
    const leaks: LibsqlClientSessionEntry[] = []
    for (const record of this.activeBySessionId.values()) {
      if (currentNow - record.entry.openedAt >= staleAfterMs) {
        leaks.push({ ...record.entry })
      }
    }
    return leaks
  }

  getOwnerSession(ownerId: string): LibsqlClientSessionEntry | undefined {
    const record = this.activeByOwner.get(ownerId)
    return record ? { ...record.entry } : undefined
  }

  getSnapshot(options?: { staleAfterMs?: number }): LibsqlClientRegistrySnapshot {
    const owners: Record<string, LibsqlClientSessionEntry> = {}
    const activeSessions: LibsqlClientSessionEntry[] = []

    for (const [ownerId, record] of this.activeByOwner.entries()) {
      owners[ownerId] = { ...record.entry }
    }
    for (const record of this.activeBySessionId.values()) {
      activeSessions.push({ ...record.entry })
    }

    const leakWarnings = this.detectLeaks(options?.staleAfterMs)

    return {
      activeCount: activeSessions.length,
      totalOpened: this.totalOpened,
      totalClosed: this.totalClosed,
      leakedCount: leakWarnings.length,
      duplicateCount: this.duplicateViolations.length,
      owners,
      activeSessions,
      leakWarnings,
      duplicateViolations: this.duplicateViolations.map((item) => ({ ...item }))
    }
  }

  private detachRecord(record: InternalClientRecord): void {
    this.activeBySessionId.delete(record.entry.sessionId)
    if (this.activeByOwner.get(record.entry.ownerId) === record) {
      this.activeByOwner.delete(record.entry.ownerId)
    }
    record.entry = {
      ...record.entry,
      status: 'closed',
      closedAt: this.now()
    }
    this.totalClosed += 1
  }
}

function closeClientBestEffort(client: LibsqlClosableClient): void {
  try {
    const result = client.close()
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch(() => undefined)
    }
  } catch {
    // Closing an already closed or corrupt handle is best-effort.
  }
}
