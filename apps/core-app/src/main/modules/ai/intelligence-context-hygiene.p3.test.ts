import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type { MemoryItem } from '@talex-touch/utils/types/intelligence'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import './intelligence-test-harness'
import {
  ContextHygieneService,
  doesMemorySupersedeCandidate,
  extractMemoryConflictKeys,
  rankMemoriesByDecayScore,
  scoreMemoryRelevance
} from './intelligence-context-hygiene'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const boundary = vi.hoisted(() => ({
  client: undefined as Client | undefined,
  db: undefined as LibSQLDatabase<typeof schema> | undefined
}))

vi.mock('../database', () => ({
  databaseModule: {
    getClient: () => boundary.client,
    getDb: () => boundary.db
  }
}))

vi.mock('./intelligence-local-knowledge-engine', () => ({
  localKnowledgeEngine: {
    buildContext: vi.fn(async () => ({
      chunks: [],
      citations: [],
      tokenEstimate: 0,
      status: 'ok'
    }))
  }
}))

const migrationsFolder = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

function buildMemoryItem(overrides: Partial<MemoryItem> = {}): MemoryItem {
  const now = 1_700_000_000_000
  return {
    id: 'mem-base',
    type: 'preference',
    scope: 'global',
    content: 'Prefer concise diffs',
    summary: 'Prefer concise diffs',
    tags: [],
    confidence: 0.9,
    privacyLevel: 'normal',
    enabled: true,
    createdAt: now - 10_000,
    updatedAt: now - 10_000,
    usageCount: 0,
    ...overrides
  }
}

describe('ContextHygiene P2/P3 decay scoring & conflict supersession', () => {
  let directory: string
  let client: Client | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-context-hygiene-p3-'))
  })

  afterEach(async () => {
    await dbWriteScheduler.drain()
    vi.useRealTimers()
    vi.restoreAllMocks()
    boundary.client = undefined
    boundary.db = undefined
    client?.close()
    client = undefined
    await rm(directory, { recursive: true, force: true })
  })

  async function openMigratedService(): Promise<{
    client: Client
    service: ContextHygieneService
  }> {
    const sqliteClient = createClient({ url: `file:${join(directory, 'hygiene-p3.sqlite')}` })
    const drizzleDb = drizzle(sqliteClient, { schema })
    await migrate(drizzleDb, { migrationsFolder })
    client = sqliteClient
    boundary.client = sqliteClient
    boundary.db = drizzleDb
    return { client: sqliteClient, service: new ContextHygieneService() }
  }

  it('scores TTL remaining lifetime and decayed usage count deterministically', () => {
    const now = 1_700_000_000_000
    const expiringSoon = buildMemoryItem({
      id: 'mem-expiring',
      ttl: 100_000,
      updatedAt: now - 95_000,
      usageCount: 1
    })
    const freshTtl = buildMemoryItem({
      id: 'mem-fresh-ttl',
      ttl: 100_000,
      updatedAt: now - 5_000,
      usageCount: 1
    })
    const heavilyUsedRecent = buildMemoryItem({
      id: 'mem-heavy-used',
      updatedAt: now - 2 * 24 * 60 * 60 * 1000,
      lastUsedAt: now - 1_000,
      usageCount: 15
    })
    const staleNeverUsed = buildMemoryItem({
      id: 'mem-stale',
      updatedAt: now - 30 * 24 * 60 * 60 * 1000,
      usageCount: 0
    })
    const expired = buildMemoryItem({
      id: 'mem-expired',
      ttl: 1_000,
      updatedAt: now - 2_000
    })

    expect(scoreMemoryRelevance(expired, now)).toBe(0)
    expect(scoreMemoryRelevance(freshTtl, now)).toBeGreaterThan(
      scoreMemoryRelevance(expiringSoon, now)
    )
    expect(scoreMemoryRelevance(heavilyUsedRecent, now)).toBeGreaterThan(
      scoreMemoryRelevance(staleNeverUsed, now)
    )

    const ranked = rankMemoriesByDecayScore(
      [staleNeverUsed, expired, expiringSoon, heavilyUsedRecent, freshTtl],
      now
    )
    expect(ranked[0]?.id).toBe('mem-heavy-used')
    expect(ranked[1]?.id).toBe('mem-fresh-ttl')
    expect(ranked[ranked.length - 1]?.id).toBe('mem-expired')
  })

  it('matches explicit supersedes and scoped conflict keys without cross-scope collateral', () => {
    const now = 1_700_000_000_000
    const existingLang = buildMemoryItem({
      id: 'mem-lang-en',
      scope: 'workspace',
      scopeRef: 'workspace:alpha',
      content: 'reply language: English',
      summary: 'reply language: English',
      tags: ['pref:reply-language'],
      updatedAt: now - 5_000
    })
    const incomingLang = buildMemoryItem({
      id: 'mem-lang-zh',
      scope: 'workspace',
      scopeRef: 'workspace:alpha',
      content: 'reply language: Chinese',
      summary: 'reply language: Chinese',
      tags: ['pref:reply-language'],
      updatedAt: now
    })
    const otherWorkspace = buildMemoryItem({
      id: 'mem-lang-beta',
      scope: 'workspace',
      scopeRef: 'workspace:beta',
      content: 'reply language: Japanese',
      summary: 'reply language: Japanese',
      tags: ['pref:reply-language'],
      updatedAt: now - 5_000
    })
    const explicitOld = buildMemoryItem({
      id: 'mem-explicit-old',
      scope: 'global',
      content: 'Old formatting note',
      updatedAt: now - 10_000
    })
    const explicitNew = buildMemoryItem({
      id: 'mem-explicit-new',
      scope: 'global',
      content: 'Updated formatting note',
      tags: ['supersedes:mem-explicit-old'],
      updatedAt: now
    })

    expect(doesMemorySupersedeCandidate(incomingLang, existingLang)).toBe(true)
    expect(doesMemorySupersedeCandidate(incomingLang, otherWorkspace)).toBe(false)
    expect(
      doesMemorySupersedeCandidate(explicitNew, explicitOld, {
        explicitIds: new Set(['mem-explicit-old'])
      })
    ).toBe(true)
  })

  it('ranks top-5 memories by decay score and increments usage_count when injected in real SQLite', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const baseNow = 1_700_000_000_000
    vi.setSystemTime(baseNow)
    const { client: db, service } = await openMigratedService()

    // Save 6 newer low-confidence memories about to expire under TTL, plus 1 older durable
    // heavily-used memory that naive `ORDER BY updated_at DESC LIMIT 5` previously dropped.
    await service.saveMemory({
      id: 'mem-durable-star',
      type: 'preference',
      scope: 'global',
      content: 'Always verify typecheck cleanly before reporting',
      confidence: 1,
      tags: ['pref:verify']
    })
    await db.execute({
      sql: 'UPDATE intelligence_memory_items SET updated_at = ?, last_used_at = ?, usage_count = 20 WHERE id = ?',
      args: [baseNow - 60_000, baseNow - 1_000, 'mem-durable-star']
    })

    for (let i = 0; i < 6; i += 1) {
      await service.saveMemory({
        id: `mem-weak-${i}`,
        type: 'knowledge',
        scope: 'global',
        content: `Weak ephemeral note #${i}`,
        confidence: 0.25,
        ttl: 120_000
      })
      await db.execute({
        sql: 'UPDATE intelligence_memory_items SET updated_at = ? WHERE id = ?',
        args: [baseNow - 115_000 + i * 100, `mem-weak-${i}`]
      })
    }

    const prepared = await service.prepareTurn({
      owner: 'corebox',
      sessionId: 'session-decay-1',
      explicitScope: 'session',
      input: 'Run final checks',
      tokenBudget: 2_000
    })

    const injectedIds = prepared.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(injectedIds).toHaveLength(5)
    expect(injectedIds[0]).toBe('mem-durable-star')
    expect(injectedIds).not.toContain('mem-weak-0')

    await service.flushPendingWrites()
    const usageRow = await db.execute({
      sql: 'SELECT usage_count, last_used_at FROM intelligence_memory_items WHERE id = ?',
      args: ['mem-durable-star']
    })
    expect(usageRow.rows[0]?.usage_count).toBe(21)
    expect(usageRow.rows[0]?.last_used_at).toBe(baseNow)
  })

  it('supersedes conflicting stale memory via tombstone on saveMemory without schema migration', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 1_700_000_000_000
    vi.setSystemTime(now)
    const { client: db, service } = await openMigratedService()

    const oldPref = await service.saveMemory({
      id: 'mem-theme-light',
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:main',
      content: 'editor.theme: Light Modern',
      tags: ['key:editor.theme']
    })
    await service.saveMemory({
      id: 'mem-other-ws',
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:other',
      content: 'editor.theme: Solarized Light',
      tags: ['key:editor.theme']
    })
    await service.saveMemory({
      id: 'mem-explicit-stale',
      type: 'knowledge',
      scope: 'global',
      content: 'Repo uses ESLint 8'
    })

    now += 5_000
    vi.setSystemTime(now)

    const replacementTheme = await service.saveMemory({
      id: 'mem-theme-dark',
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:main',
      content: 'editor.theme: One Dark Pro',
      tags: ['key:editor.theme']
    })
    const explicitReplacement = await service.saveMemory({
      id: 'mem-explicit-fresh',
      type: 'knowledge',
      scope: 'global',
      content: 'Repo uses ESLint 9 flat config',
      supersedes: oldPref.id === 'unreachable' ? [] : ['mem-explicit-stale']
    })

    expect(replacementTheme.replacesMemoryId).toBe(oldPref.id)
    expect(explicitReplacement.replacesMemoryId).toBe('mem-explicit-stale')

    const staleRows = await db.execute({
      sql: 'SELECT id, enabled FROM intelligence_memory_items WHERE id IN (?, ?, ?) ORDER BY id',
      args: ['mem-explicit-stale', 'mem-other-ws', 'mem-theme-light']
    })
    expect(staleRows.rows).toEqual([
      { id: 'mem-explicit-stale', enabled: 0 },
      { id: 'mem-other-ws', enabled: 1 },
      { id: 'mem-theme-light', enabled: 0 }
    ])

    const tombstones = await db.execute({
      sql: 'SELECT memory_id, reason FROM intelligence_memory_tombstones ORDER BY memory_id'
    })
    expect(tombstones.rows).toEqual([
      { memory_id: 'mem-explicit-stale', reason: 'replaced-by:mem-explicit-fresh' },
      { memory_id: 'mem-theme-light', reason: 'replaced-by:mem-theme-dark' }
    ])

    const prepared = await service.prepareTurn({
      owner: 'corebox',
      sessionId: 'session-supersede-1',
      explicitScope: 'session',
      workspaceScopeRef: 'workspace:main',
      input: 'Show current settings',
      tokenBudget: 2_000
    })
    const injectedIds = prepared.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(injectedIds).toContain('mem-theme-dark')
    expect(injectedIds).toContain('mem-explicit-fresh')
    expect(injectedIds).not.toContain('mem-theme-light')
    expect(injectedIds).not.toContain('mem-explicit-stale')
    expect(injectedIds).not.toContain('mem-other-ws')
  })

  it('rejects secret-like conflictKey before touching database storage', async () => {
    const { service } = await openMigratedService()
    const executeSpy = vi.spyOn(client!, 'execute')

    await expect(
      service.saveMemory({
        type: 'preference',
        scope: 'global',
        content: 'Safe note',
        conflictKey: 'api_key = sk-secret-conflict-key'
      })
    ).rejects.toThrow('MEMORY_POLICY_REJECTED_SECRET')
    expect(executeSpy).not.toHaveBeenCalled()
  })

  it('keeps topic:* memories coexisting and excludes <scheme>:// URLs from inferred subject keys', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 1_700_000_000_000
    vi.setSystemTime(now)
    const { client: db, service } = await openMigratedService()

    const firstTopic = await service.saveMemory({
      id: 'mem-topic-1',
      type: 'knowledge',
      scope: 'global',
      content: 'Gateway validates plugin capability tokens on every invoke.',
      tags: ['topic:architecture']
    })
    const firstUrl = await service.saveMemory({
      id: 'mem-url-1',
      type: 'knowledge',
      scope: 'global',
      content: 'https://docs.example.com/plugin-security'
    })
    expect(Array.from(extractMemoryConflictKeys(firstUrl))).toEqual([])
    expect(
      Array.from(
        extractMemoryConflictKeys(
          buildMemoryItem({
            content: 'editor.theme: Dark',
            summary: 'editor.theme: Dark'
          })
        )
      )
    ).toContain('subject:editor.theme')

    now += 1_000
    vi.setSystemTime(now)

    const secondTopic = await service.saveMemory({
      id: 'mem-topic-2',
      type: 'knowledge',
      scope: 'global',
      content: 'Scheduler owns CLI executor routing decisions.',
      tags: ['topic:architecture']
    })
    const secondUrl = await service.saveMemory({
      id: 'mem-url-2',
      type: 'knowledge',
      scope: 'global',
      content: 'https://docs.example.com/scheduler-routing'
    })

    expect(firstTopic.id).toBe('mem-topic-1')
    expect(secondTopic.replacesMemoryId).toBeUndefined()
    expect(secondUrl.replacesMemoryId).toBeUndefined()

    const rows = await db.execute({
      sql: 'SELECT id, enabled FROM intelligence_memory_items WHERE id IN (?, ?, ?, ?) ORDER BY id',
      args: ['mem-topic-1', 'mem-topic-2', 'mem-url-1', 'mem-url-2']
    })
    expect(rows.rows).toEqual([
      { id: 'mem-topic-1', enabled: 1 },
      { id: 'mem-topic-2', enabled: 1 },
      { id: 'mem-url-1', enabled: 1 },
      { id: 'mem-url-2', enabled: 1 }
    ])
  })

  it('persists conflictKey for unstructured memories without tags and respects supersedeConflicts: false with explicit supersedes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 1_700_000_000_000
    vi.setSystemTime(now)
    const { client: db, service } = await openMigratedService()

    // Unstructured preference with no user tags, keyed solely by persisted conflictKey.
    const firstStyle = await service.saveMemory({
      id: 'mem-style-v1',
      type: 'preference',
      scope: 'global',
      content: 'Use short bullet replies',
      conflictKey: 'reply-style'
    })
    const unrelatedNote = await service.saveMemory({
      id: 'mem-explicit-target',
      type: 'preference',
      scope: 'global',
      content: 'Legacy format preference'
    })

    now += 1_000
    vi.setSystemTime(now)

    // With supersedeConflicts: false, automatic conflictKey matches do NOT supersede `mem-style-v1`,
    // while explicit `supersedes` STILL supersedes `mem-explicit-target`.
    const optedOutSave = await service.saveMemory({
      id: 'mem-style-opted-out',
      type: 'preference',
      scope: 'global',
      content: 'Alternative verbose guide',
      conflictKey: 'reply-style',
      supersedeConflicts: false,
      supersedes: [unrelatedNote.id]
    })
    expect(optedOutSave.replacesMemoryId).toBe(unrelatedNote.id)

    now += 1_000
    vi.setSystemTime(now)

    // Default supersedeConflicts supersedes both earlier live entries sharing persisted `reply-style`.
    const finalStyle = await service.saveMemory({
      id: 'mem-style-v2',
      type: 'preference',
      scope: 'global',
      content: 'Use structured checklist replies',
      conflictKey: 'reply-style'
    })
    expect(firstStyle.id).toBe('mem-style-v1')
    expect(finalStyle.replacesMemoryId).toBe('mem-style-opted-out')

    const rows = await db.execute({
      sql: 'SELECT id, enabled FROM intelligence_memory_items WHERE id IN (?, ?, ?, ?) ORDER BY id',
      args: ['mem-explicit-target', 'mem-style-opted-out', 'mem-style-v1', 'mem-style-v2']
    })
    expect(rows.rows).toEqual([
      { id: 'mem-explicit-target', enabled: 0 },
      { id: 'mem-style-opted-out', enabled: 0 },
      { id: 'mem-style-v1', enabled: 0 },
      { id: 'mem-style-v2', enabled: 1 }
    ])
  })

  it('scopes conflict candidates before truncation, fetches explicit supersedes past candidate limit, and rejects tombstoned IDs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 1_700_000_000_000
    vi.setSystemTime(now)
    const { client: db, service } = await openMigratedService()

    const oldExplicit = await service.saveMemory({
      id: 'mem-old-explicit',
      type: 'knowledge',
      scope: 'global',
      content: 'Old global note beyond 50-row candidate window'
    })
    now += 100
    vi.setSystemTime(now)
    const targetWorkspaceOld = await service.saveMemory({
      id: 'mem-ws-alpha-old',
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:alpha',
      content: 'editor.tabSize: 2',
      conflictKey: 'tab-size'
    })

    // Insert 55 newer memories in an unrelated workspace that share type+scope.
    for (let i = 0; i < 55; i += 1) {
      now += 10
      vi.setSystemTime(now)
      await service.saveMemory({
        id: `mem-other-ws-${i}`,
        type: 'preference',
        scope: 'workspace',
        scopeRef: 'workspace:other',
        content: `Unrelated setting ${i}`
      })
    }

    now += 1_000
    vi.setSystemTime(now)

    const targetWorkspaceNew = await service.saveMemory({
      id: 'mem-ws-alpha-new',
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:alpha',
      content: 'editor.tabSize: 4',
      conflictKey: 'tab-size',
      supersedes: [oldExplicit.id]
    })

    expect(targetWorkspaceNew.replacesMemoryId).toBe('mem-ws-alpha-old')
    const supersededRows = await db.execute({
      sql: 'SELECT id, enabled FROM intelligence_memory_items WHERE id IN (?, ?, ?) ORDER BY id',
      args: [oldExplicit.id, targetWorkspaceOld.id, targetWorkspaceNew.id]
    })
    expect(supersededRows.rows).toEqual([
      { id: 'mem-old-explicit', enabled: 0 },
      { id: 'mem-ws-alpha-new', enabled: 1 },
      { id: 'mem-ws-alpha-old', enabled: 0 }
    ])

    // Re-saving an already-tombstoned ID must reject without disabling its live replacement.
    await expect(
      service.saveMemory({
        id: targetWorkspaceOld.id,
        type: 'preference',
        scope: 'workspace',
        scopeRef: 'workspace:alpha',
        content: 'Attempted resurrection of tombstoned memory',
        conflictKey: 'tab-size'
      })
    ).rejects.toThrow('MEMORY_TOMBSTONED')

    const liveAfterReject = await db.execute({
      sql: 'SELECT id, enabled, content FROM intelligence_memory_items WHERE id IN (?, ?) ORDER BY id',
      args: [targetWorkspaceNew.id, targetWorkspaceOld.id]
    })
    expect(liveAfterReject.rows).toEqual([
      { id: 'mem-ws-alpha-new', enabled: 1, content: 'editor.tabSize: 4' },
      { id: 'mem-ws-alpha-old', enabled: 0, content: 'editor.tabSize: 2' }
    ])

    // Saving/updating a live (non-tombstoned) ID remains allowed.
    now += 1_000
    vi.setSystemTime(now)
    const updatedLive = await service.saveMemory({
      id: targetWorkspaceNew.id,
      type: 'preference',
      scope: 'workspace',
      scopeRef: 'workspace:alpha',
      content: 'editor.tabSize: 8',
      conflictKey: 'tab-size'
    })
    expect(updatedLive.content).toBe('editor.tabSize: 8')
  })
})
