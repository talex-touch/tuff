import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IClipboardItem } from './clipboard-history-persistence'
import {
  ClipboardLocalSyncService,
  exportClipboardHistoryToJson,
  importClipboardHistoryFromJson,
  resolveDefaultICloudClipboardSyncDir
} from './clipboard-local-sync'

const tempDirs: string[] = []

function makeTempDir(prefix = 'tuff-clipboard-sync-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ClipboardLocalSyncService & privacy filtering', () => {
  it('stays disabled by default and never creates folders until opted in', () => {
    const nonExistentFolder = path.join(makeTempDir(), 'never-created')
    const service = new ClipboardLocalSyncService({
      enabled: false,
      syncFolderPath: nonExistentFolder
    })

    expect(service.isActive()).toBe(false)
    const push = service.pushSnapshot([
      { type: 'text', content: 'hello world', timestamp: new Date('2026-12-07T10:00:00Z') }
    ])
    expect(push.status).toBe('disabled')
    expect(fs.existsSync(nonExistentFolder)).toBe(false)
  })

  it('strictly blocks secrets, concealed pasteboard formats, OTPs, and excluded apps from syncing', () => {
    const syncDir = makeTempDir()
    const service = new ClipboardLocalSyncService(
      {
        enabled: true,
        syncFolderPath: syncDir,
        deviceId: 'macbook-pro',
        excludedApps: ['com.custom.vault']
      },
      { now: () => Date.parse('2026-12-07T12:00:00Z') }
    )

    const items: IClipboardItem[] = [
      {
        type: 'text',
        content: 'https://tuff.talex.app/docs',
        timestamp: new Date('2026-12-07T11:00:00Z'),
        isFavorite: true,
        sourceApp: 'com.apple.Safari',
        meta: { note: 'Tuff docs', tags: ['url'] }
      },
      {
        type: 'text',
        content: 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
        timestamp: new Date('2026-12-07T11:01:00Z'),
        sourceApp: 'com.apple.Terminal'
      },
      {
        type: 'text',
        content: 'ordinary-looking-text-with-concealed-marker',
        timestamp: new Date('2026-12-07T11:02:00Z'),
        meta: { formats: ['public.utf8-plain-text', 'org.nspasteboard.ConcealedType'] }
      },
      {
        type: 'text',
        content: 'copied-from-1password',
        timestamp: new Date('2026-12-07T11:03:00Z'),
        sourceApp: 'com.agilebits.onepassword7'
      },
      {
        type: 'text',
        content: 'copied-from-user-excluded-app',
        timestamp: new Date('2026-12-07T11:04:00Z'),
        sourceApp: 'com.custom.vault'
      },
      {
        type: 'text',
        content: 'protected-row',
        timestamp: new Date('2026-12-07T11:05:00Z'),
        retentionProtected: true
      },
      {
        type: 'text',
        content: 'Your verification code is 482910',
        timestamp: new Date('2026-12-07T11:06:00Z'),
        retentionExpiresAt: new Date('2026-12-07T12:06:00Z')
      },
      {
        type: 'image',
        content: '/tmp/screenshot.png',
        timestamp: new Date('2026-12-07T11:07:00Z')
      }
    ]

    const result = service.pushSnapshot(items)
    expect(result.status).toBe('synced')
    expect(result.syncedCount).toBe(1)
    expect(result.skippedCount).toBe(7)
    expect(result.writtenChunks).toEqual(['macbook-pro-2026-12.chunk.json'])

    // Verify no secret leaked anywhere on disk inside the sync folder
    const chunkText = fs.readFileSync(
      path.join(syncDir, 'chunks', 'macbook-pro-2026-12.chunk.json'),
      'utf8'
    )
    expect(chunkText).toContain('https://tuff.talex.app/docs')
    expect(chunkText).not.toContain('sk-proj-')
    expect(chunkText).not.toContain('concealed-marker')
    expect(chunkText).not.toContain('copied-from-1password')
    expect(chunkText).not.toContain('user-excluded-app')
    expect(chunkText).not.toContain('protected-row')
    expect(chunkText).not.toContain('482910')
  })

  it('syncs multi-device chunks cleanly without overwriting peers and deduplicates on pull', () => {
    const sharedDir = makeTempDir()
    const macA = new ClipboardLocalSyncService({
      enabled: true,
      syncFolderPath: sharedDir,
      deviceId: 'mac-studio'
    })
    const macB = new ClipboardLocalSyncService({
      enabled: true,
      syncFolderPath: sharedDir,
      deviceId: 'macbook-air'
    })

    const sharedItem: IClipboardItem = {
      type: 'text',
      content: 'Shared design token #3B82F6',
      timestamp: new Date('2026-12-07T08:00:00Z')
    }
    const onlyOnA: IClipboardItem = {
      type: 'text',
      content: 'Note written on Mac Studio',
      timestamp: new Date('2026-12-07T09:00:00Z')
    }
    const onlyOnB: IClipboardItem = {
      type: 'text',
      content: 'Note written on MacBook Air',
      timestamp: new Date('2026-12-07T10:00:00Z')
    }

    expect(macA.pushSnapshot([sharedItem, onlyOnA]).status).toBe('synced')
    expect(macB.pushSnapshot([sharedItem, onlyOnB]).status).toBe('synced')

    const pulledByA = macA.pullRemoteChunks([sharedItem, onlyOnA])
    expect(pulledByA.status).toBe('synced')
    expect(pulledByA.scannedChunks).toBe(2)
    expect(pulledByA.newItems.map((entry) => entry.content)).toEqual([
      'Note written on MacBook Air'
    ])
    expect(pulledByA.duplicateCount).toBeGreaterThanOrEqual(2)
  })

  it('supports JSON export/import roundtrip and rejects malformed or secret-bearing imports', () => {
    const exportedJson = exportClipboardHistoryToJson([
      {
        type: 'text',
        content: 'Portable snippet text',
        timestamp: new Date('2026-12-07T10:00:00Z'),
        isFavorite: true
      }
    ])

    const imported = importClipboardHistoryFromJson(exportedJson, [])
    expect(imported.ok).toBe(true)
    expect(imported.importedItems).toHaveLength(1)
    expect(imported.importedItems[0]?.content).toBe('Portable snippet text')
    expect(imported.importedItems[0]?.isFavorite).toBe(true)

    const secondImport = importClipboardHistoryFromJson(exportedJson, [
      { type: 'text', content: 'Portable snippet text', timestamp: new Date() }
    ])
    expect(secondImport.importedItems).toHaveLength(0)
    expect(secondImport.duplicateCount).toBe(1)

    expect(importClipboardHistoryFromJson('{bad-json', []).ok).toBe(false)
    expect(
      importClipboardHistoryFromJson(
        JSON.stringify({ schemaVersion: 99, kind: 'tuff-clipboard-export', items: [] }),
        []
      ).ok
    ).toBe(false)

    expect(resolveDefaultICloudClipboardSyncDir('/Users/test')).toBe(
      path.join(
        '/Users/test',
        'Library',
        'Mobile Documents',
        'com~apple~CloudDocs',
        'Tuff',
        'clipboard-sync'
      )
    )
  })

  it('rejects excluded-app items identified only via meta.sourceBundleId and preserves portable metadata on round-trip', () => {
    const hostilePayload = JSON.stringify({
      schemaVersion: 1,
      kind: 'tuff-clipboard-export',
      exportedAt: Date.parse('2026-12-07T12:00:00Z'),
      deviceId: 'peer-mac',
      itemCount: 1,
      skippedCount: 0,
      skippedReasons: {},
      items: [
        {
          syncId: 'ignored-recomputed',
          type: 'text',
          content: 'ordinary looking vault note',
          timestamp: Date.parse('2026-12-07T11:30:00Z'),
          isFavorite: false,
          sourceApp: null,
          deviceId: 'peer-mac',
          meta: { sourceBundleId: 'com.1password.1password' }
        }
      ]
    })

    const blocked = importClipboardHistoryFromJson(hostilePayload, [])
    expect(blocked.ok).toBe(true)
    expect(blocked.importedItems).toHaveLength(0)
    expect(blocked.skippedCount).toBe(1)

    const exported = exportClipboardHistoryToJson([
      {
        type: 'text',
        content: 'Round-trip metadata check',
        timestamp: new Date('2026-12-07T10:30:00Z'),
        sourceApp: 'com.apple.Safari',
        meta: {
          note: 'Design reference',
          tags: ['design'],
          color: '#3B82F6',
          source_bundleId: 'com.apple.Safari',
          source_displayName: 'Safari'
        }
      }
    ])

    const roundTripped = importClipboardHistoryFromJson(exported, [])
    expect(roundTripped.ok).toBe(true)
    expect(roundTripped.importedItems).toHaveLength(1)
    expect(roundTripped.importedItems[0]?.meta).toEqual({
      note: 'Design reference',
      tags: ['design'],
      color: '#3B82F6',
      sourceBundleId: 'com.apple.Safari',
      sourceDisplayName: 'Safari'
    })
  })
})
