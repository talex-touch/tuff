import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_CONFLICT_ARCHIVE_ENTRIES,
  SyncConflictArchive,
  SyncConflictArchiveError
} from './conflict-archive'

describe('SyncConflictArchive', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records paired local & remote snapshots and lists unresolved conflicts newest-first', () => {
    let tick = 1
    const archive = new SyncConflictArchive({
      now: () => `2026-12-21T00:00:0${tick++}.000Z`
    })

    const first = archive.recordConflict({
      itemId: 'storage::app-setting.ini',
      qualifiedName: 'app-setting.ini',
      localSnapshot: { theme: 'dark', fontSize: 15 },
      remoteSnapshot: { theme: 'light', fontSize: 14 },
      serverUpdatedAt: '2026-12-21T00:00:00.000Z',
      serverDeviceId: 'device-remote-1'
    })
    const second = archive.recordConflict({
      itemId: 'storage::openers.json',
      qualifiedName: 'openers.json',
      localSnapshot: { openers: ['vscode'] },
      remoteSnapshot: { openers: ['cursor'] },
      serverUpdatedAt: '2026-12-21T00:00:01.000Z',
      serverDeviceId: 'device-remote-2'
    })

    const listed = archive.listConflicts()
    expect(listed).toHaveLength(2)
    expect(listed[0]?.id).toBe(second.id)
    expect(listed[1]?.id).toBe(first.id)
    expect(listed[1]).toMatchObject({
      itemId: 'storage::app-setting.ini',
      qualifiedName: 'app-setting.ini',
      localSnapshot: { theme: 'dark', fontSize: 15 },
      remoteSnapshot: { theme: 'light', fontSize: 14 },
      serverUpdatedAt: '2026-12-21T00:00:00.000Z',
      serverDeviceId: 'device-remote-1'
    })

    // Returned snapshots must be detached clones.
    ;(listed[1]!.localSnapshot as Record<string, unknown>).theme = 'mutated'
    expect((archive.getConflict(first.id)?.localSnapshot as Record<string, unknown>).theme).toBe(
      'dark'
    )
  })

  it('supports keep_local, accept_remote, and merge resolution strategies with validation', () => {
    const archive = new SyncConflictArchive()

    const cLocal = archive.recordConflict({
      itemId: 'storage::a',
      qualifiedName: 'a',
      localSnapshot: { v: 'local' },
      remoteSnapshot: { v: 'remote' },
      serverUpdatedAt: '2026-12-21T01:00:00.000Z',
      serverDeviceId: 'dev-2'
    })
    const resLocal = archive.resolveConflict(cLocal.id, 'keep_local')
    expect(resLocal.strategy).toBe('keep_local')
    expect(resLocal.resolvedPayload).toEqual({ v: 'local' })

    const cRemote = archive.recordConflict({
      itemId: 'storage::b',
      qualifiedName: 'b',
      localSnapshot: { v: 'local-b' },
      remoteSnapshot: null,
      serverUpdatedAt: '2026-12-21T01:00:00.000Z',
      serverDeviceId: 'dev-2'
    })
    expect(() => archive.resolveConflict(cRemote.id, 'accept_remote')).toThrow(
      SyncConflictArchiveError
    )
    archive.updateRemoteSnapshot('storage::b', { v: 'remote-b' })
    const resRemote = archive.resolveConflict(cRemote.id, 'accept_remote')
    expect(resRemote.resolvedPayload).toEqual({ v: 'remote-b' })

    const cMerge = archive.recordConflict({
      itemId: 'storage::c',
      qualifiedName: 'c',
      localSnapshot: { a: 1, b: 2 },
      remoteSnapshot: { a: 1, c: 3 },
      serverUpdatedAt: '2026-12-21T01:00:00.000Z',
      serverDeviceId: 'dev-2'
    })
    expect(() => archive.resolveConflict(cMerge.id, 'merge')).toThrow(SyncConflictArchiveError)
    const resMerge = archive.resolveConflict(cMerge.id, 'merge', { a: 1, b: 2, c: 3 })
    expect(resMerge.resolvedPayload).toEqual({ a: 1, b: 2, c: 3 })

    // All resolved -> default listConflicts() returns empty, includeResolved returns all 3
    expect(archive.listConflicts()).toEqual([])
    expect(archive.listConflicts({ includeResolved: true })).toHaveLength(3)

    // Re-resolving fails deterministically
    expect(() => archive.resolveConflict(cLocal.id, 'keep_local')).toThrow(/already been resolved/i)
    expect(() => archive.resolveConflict('missing-id', 'keep_local')).toThrow(/not found/i)
  })

  it('enforces bounded LRU retention at max 100 conflicts', () => {
    const archive = new SyncConflictArchive()
    expect(MAX_CONFLICT_ARCHIVE_ENTRIES).toBe(100)

    const ids: string[] = []
    for (let i = 0; i < 115; i += 1) {
      const rec = archive.recordConflict({
        itemId: `storage::item-${i}`,
        qualifiedName: `item-${i}`,
        localSnapshot: { index: i },
        remoteSnapshot: { index: i + 1000 },
        serverUpdatedAt: '2026-12-21T00:00:00.000Z',
        serverDeviceId: 'dev-other'
      })
      ids.push(rec.id)
      // Touch entry #0 right before capacity fills so LRU preserves it over #1..#15
      if (i === 99) {
        expect(archive.getConflict(ids[0]!)).not.toBeNull()
      }
    }

    expect(archive.size({ includeResolved: true })).toBe(100)
    expect(archive.listConflicts()).toHaveLength(100)
    // Entry #0 was touched at i=99 so it survived 15 evictions; #1..#15 were evicted!
    expect(archive.getConflict(ids[0]!)).not.toBeNull()
    expect(archive.getConflict(ids[1]!)).toBeNull()
    expect(archive.getConflict(ids[15]!)).toBeNull()
    expect(archive.getConflict(ids[114]!)).not.toBeNull()
  })

  it('persists and reloads conflict archive atomically from disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tuff-sync-conflict-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'conflict-archive.json')

    const writer = new SyncConflictArchive({ filePath })
    const created = writer.recordConflict({
      itemId: 'storage::app-setting.ini',
      qualifiedName: 'app-setting.ini',
      localSnapshot: { language: 'zh-CN' },
      remoteSnapshot: { language: 'en-US' },
      serverUpdatedAt: '2026-12-21T02:00:00.000Z',
      serverDeviceId: 'macbook-pro'
    })

    const reader = new SyncConflictArchive({ filePath })
    const reloaded = reader.listConflicts()
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]).toMatchObject({
      id: created.id,
      itemId: 'storage::app-setting.ini',
      localSnapshot: { language: 'zh-CN' },
      remoteSnapshot: { language: 'en-US' },
      serverDeviceId: 'macbook-pro'
    })
  })
})
