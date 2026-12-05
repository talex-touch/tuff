import { describe, expect, it, vi } from 'vitest'
import { DuplicateLibsqlClientOwnerError, LibsqlClientRegistry } from './client-registry'

describe('LibsqlClientRegistry', () => {
  it('tracks open/close lifecycle across primary, aux, search-read, and search-write owners', () => {
    let clock = 1_000
    const registry = new LibsqlClientRegistry({ now: () => clock, staleAfterMs: 500 })

    const clients = {
      primary: { close: vi.fn() },
      aux: { close: vi.fn() },
      searchRead: { close: vi.fn() },
      searchWrite: { close: vi.fn() }
    }

    const s1 = registry.open({
      role: 'primary',
      dbPath: '/tmp/database.db',
      create: () => clients.primary
    })
    clock = 1_100
    const s2 = registry.open({
      role: 'aux',
      dbPath: '/tmp/database-aux.db',
      create: () => clients.aux
    })
    const s3 = registry.open({
      role: 'search-read',
      dbPath: '/tmp/search-index.db',
      create: () => clients.searchRead
    })
    const s4 = registry.open({
      role: 'search-write',
      dbPath: '/tmp/search-index.db',
      create: () => clients.searchWrite
    })

    clock = 1_700
    const midSnapshot = registry.getSnapshot()
    expect(midSnapshot.activeCount).toBe(4)
    expect(midSnapshot.totalOpened).toBe(4)
    expect(midSnapshot.totalClosed).toBe(0)
    expect(Object.keys(midSnapshot.owners)).toEqual([
      'primary',
      'aux',
      'search-read',
      'search-write'
    ])
    // primary, aux, search-read, search-write opened at 1000..1100, clock=1700 (>=500ms stale)
    expect(midSnapshot.leakedCount).toBe(4)

    expect(registry.closeSession(s1.sessionId)).toBe(true)
    expect(registry.closeSession(s1.sessionId)).toBe(false)
    expect(clients.primary.close).toHaveBeenCalledTimes(1)

    expect(registry.closeOwner('aux')).toBe(true)
    expect(registry.closeOwner('aux')).toBe(false)
    expect(clients.aux.close).toHaveBeenCalledTimes(1)

    expect(registry.closeSession(s3.sessionId)).toBe(true)
    expect(registry.closeSession(s4.sessionId)).toBe(true)
    expect(registry.getOwnerSession(s2.sessionId)).toBeUndefined()

    const endSnapshot = registry.getSnapshot({ staleAfterMs: 0 })
    expect(endSnapshot.activeCount).toBe(0)
    expect(endSnapshot.totalOpened).toBe(4)
    expect(endSnapshot.totalClosed).toBe(4)
    expect(endSnapshot.leakedCount).toBe(0)
    expect(endSnapshot.duplicateCount).toBe(0)
  })

  it('rejects duplicate open owners with typed DuplicateLibsqlClientOwnerError and records violations', () => {
    const registry = new LibsqlClientRegistry({ now: () => 5_000 })
    const firstClient = { close: vi.fn() }
    const secondClient = { close: vi.fn() }

    const first = registry.open({
      role: 'search-write',
      dbPath: '/tmp/search-index.db',
      create: () => firstClient
    })

    let thrown: unknown
    try {
      registry.open({
        role: 'search-write',
        dbPath: '/tmp/search-index.db',
        create: () => secondClient
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(DuplicateLibsqlClientOwnerError)
    expect((thrown as DuplicateLibsqlClientOwnerError).code).toBe('LIBSQL_CLIENT_OWNER_DUPLICATE')

    const snapshot = registry.getSnapshot()
    expect(snapshot.activeCount).toBe(1)
    expect(snapshot.duplicateCount).toBe(1)
    expect(snapshot.duplicateViolations).toEqual([
      {
        ownerId: 'search-write',
        role: 'search-write',
        activeSessionId: first.sessionId,
        incomingDbPath: '/tmp/search-index.db',
        detectedAt: 5_000
      }
    ])

    // Explicit replace closes prior handle cleanly before registering replacement.
    const replaced = registry.open({
      role: 'search-write',
      dbPath: '/tmp/search-index-v2.db',
      onDuplicate: 'replace',
      create: () => secondClient
    })
    expect(firstClient.close).toHaveBeenCalledTimes(1)
    expect(registry.getOwnerSession('search-write')?.sessionId).toBe(replaced.sessionId)
  })

  it('detects still-open leaked sessions at shutdown and closes fallback clients cleanly', async () => {
    let clock = 10_000
    const registry = new LibsqlClientRegistry({ now: () => clock, staleAfterMs: 1_000 })
    const active = { close: vi.fn(async () => undefined) }
    const fallback = { close: vi.fn() }

    registry.open({
      ownerId: 'search-read',
      role: 'search-read',
      dbPath: '/tmp/search-index.db',
      create: () => active
    })

    clock = 10_200
    expect(registry.detectLeaks()).toHaveLength(0)
    expect(registry.detectLeaks(0)).toHaveLength(1)

    expect(registry.closeOwner('untracked-primary', fallback)).toBe(true)
    expect(fallback.close).toHaveBeenCalledTimes(1)

    await expect(registry.closeAll()).resolves.toBe(1)
    expect(active.close).toHaveBeenCalledTimes(1)
    expect(registry.detectLeaks(0)).toEqual([])
  })
})
