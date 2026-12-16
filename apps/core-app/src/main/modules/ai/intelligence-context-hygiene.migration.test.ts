import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type { IntelligenceChatPayload } from '@talex-touch/utils/types/intelligence'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import './intelligence-test-harness'
import { IntelligenceContextExecutionService } from './intelligence-context-execution'
import { ContextHygieneService } from './intelligence-context-hygiene'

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
      status: 'degraded',
      degradedReason: 'knowledge-disabled-in-migration-test'
    }))
  }
}))

const migrationsFolder = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

interface JournalEntry {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints: boolean
}

async function readJournal(): Promise<JournalEntry[]> {
  const raw = await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')
  const parsed = JSON.parse(raw) as { entries: JournalEntry[] }
  return parsed.entries
}

async function applyMigrationFile(client: Client, tag: string): Promise<void> {
  const sql = await readFile(join(migrationsFolder, `${tag}.sql`), 'utf8')
  for (const statement of sql.split('--> statement-breakpoint')) {
    if (statement.trim()) {
      await client.execute(statement)
    }
  }
}

describe('0058_intelligence_memory_scope_ref SQLite migration & scoped memory governance', () => {
  let directory: string
  let client: Client | undefined
  let db: LibSQLDatabase<typeof schema> | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-memory-scope-ref-'))
  })

  afterEach(async () => {
    await dbWriteScheduler.drain()
    vi.restoreAllMocks()
    boundary.client = undefined
    boundary.db = undefined
    client?.close()
    client = undefined
    db = undefined
    await rm(directory, { recursive: true, force: true })
  })

  async function openFreshMigratedDb(fileName = 'migrated.sqlite'): Promise<Client> {
    const sqliteClient = createClient({ url: `file:${join(directory, fileName)}` })
    const drizzleDb = drizzle(sqliteClient, { schema })
    client = sqliteClient
    db = drizzleDb
    boundary.client = sqliteClient
    boundary.db = drizzleDb
    await migrate(drizzleDb, { migrationsFolder })
    await sqliteClient.execute('PRAGMA foreign_keys = ON')
    return sqliteClient
  }

  it('registers 0058 with a strict journal max timestamp and creates scope_ref column + index', async () => {
    const entries = await readJournal()
    const entry57 = entries.find((entry) => entry.tag === '0057_tds_canvas_sessions')
    const entry58 = entries.find((entry) => entry.tag === '0058_intelligence_memory_scope_ref')

    expect(entry57).toBeDefined()
    expect(entry58).toBeDefined()
    expect(entry58!.idx).toBe(58)
    expect(entry58!.when).toBeGreaterThan(entry57!.when)
    const maxPriorWhen = Math.max(
      ...entries.filter((entry) => entry.idx < 58).map((entry) => entry.when)
    )
    expect(entry58!.when).toBeGreaterThan(maxPriorWhen)

    const sqliteClient = await openFreshMigratedDb('full-chain.sqlite')

    const columnsResult = await sqliteClient.execute(
      `SELECT name, type, "notnull" FROM pragma_table_info('intelligence_memory_items')`
    )
    const scopeRefCol = columnsResult.rows.find((row) => String(row.name) === 'scope_ref')
    expect(scopeRefCol).toBeDefined()
    expect(String(scopeRefCol!.type).toLowerCase()).toBe('text')
    expect(Number(scopeRefCol!.notnull)).toBe(0)

    const indexList = await sqliteClient.execute(
      `SELECT name FROM pragma_index_list('intelligence_memory_items')`
    )
    const hasScopeRefIdx = indexList.rows.some(
      (row) => String(row.name) === 'idx_intelligence_memory_items_scope_ref'
    )
    expect(hasScopeRefIdx).toBe(true)

    const indexCols = await sqliteClient.execute(
      `SELECT name FROM pragma_index_info('idx_intelligence_memory_items_scope_ref') ORDER BY seqno`
    )
    expect(indexCols.rows.map((row) => String(row.name))).toEqual(['scope', 'scope_ref'])
  })

  it('upgrades a pre-0058 database with legacy rows safely: NULL workspace/project stay fail-closed while global works', async () => {
    const sqliteClient = createClient({ url: `file:${join(directory, 'legacy-upgrade.sqlite')}` })
    client = sqliteClient
    db = drizzle(sqliteClient, { schema })
    boundary.client = sqliteClient
    boundary.db = db

    const entries = await readJournal()
    const pre0058 = entries.filter((entry) => entry.idx < 58)
    expect(pre0058.at(-1)?.tag).toBe('0057_tds_canvas_sessions')
    for (const entry of pre0058) {
      await applyMigrationFile(sqliteClient, entry.tag)
    }

    const beforeColumns = await sqliteClient.execute(
      `SELECT name FROM pragma_table_info('intelligence_memory_items')`
    )
    expect(beforeColumns.rows.some((row) => String(row.name) === 'scope_ref')).toBe(false)

    const now = Date.now()
    const legacyRows = [
      ['mem-legacy-global', 'preference', 'global', 'Global legacy fact', null],
      ['mem-legacy-session', 'preference', 'session', 'Session legacy fact', 'sess-legacy'],
      ['mem-legacy-workspace', 'project', 'workspace', 'Unscoped legacy workspace fact', null],
      ['mem-legacy-project', 'project', 'project', 'Unscoped legacy project fact', null]
    ] as const
    for (const [memId, type, scope, content, sourceSessionId] of legacyRows) {
      await sqliteClient.execute({
        sql: `
          INSERT INTO intelligence_memory_items
            (id, type, scope, content, summary, tags, confidence, source_session_id, source_turn_id,
             privacy_level, ttl, enabled, created_at, updated_at, last_used_at, usage_count)
          VALUES (?, ?, ?, ?, ?, '[]', 1, ?, NULL, 'normal', NULL, 1, ?, ?, NULL, 0)
        `,
        args: [memId, type, scope, content, content, sourceSessionId, now - 1_000, now - 500]
      })
    }

    // Apply 0058 on top of existing pre-0058 table with legacy data.
    await applyMigrationFile(sqliteClient, '0058_intelligence_memory_scope_ref')

    const migratedRows = await sqliteClient.execute(
      `SELECT id, scope, scope_ref FROM intelligence_memory_items ORDER BY id`
    )
    expect(migratedRows.rows).toHaveLength(4)
    for (const row of migratedRows.rows) {
      expect(row.scope_ref).toBeNull()
    }

    const hygiene = new ContextHygieneService()
    const prepared = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'Check migrated memory visibility',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: 'workspace:ws-alpha',
      projectScopeRef: 'project:proj-1'
    })

    const memoryIds = prepared.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(memoryIds).toEqual(['mem-legacy-global'])

    // Defense-in-depth revalidation must also fail closed on legacy NULL workspace/project rows.
    const revalidated = await hygiene.revalidatePackageMemories({
      ...prepared.package,
      items: [
        ...prepared.package.items,
        {
          sourceType: 'memory',
          sourceId: 'mem-legacy-workspace',
          reason: 'synthetic legacy workspace row',
          content: 'Unscoped legacy workspace fact',
          tokenEstimate: 6
        },
        {
          sourceType: 'memory',
          sourceId: 'mem-legacy-project',
          reason: 'synthetic legacy project row',
          content: 'Unscoped legacy project fact',
          tokenEstimate: 6
        }
      ]
    })
    expect(
      revalidated.items.filter((item) => item.sourceType === 'memory').map((item) => item.sourceId)
    ).toEqual(['mem-legacy-global'])
    expect(revalidated.metadata?.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceType: 'memory',
          sourceId: 'mem-legacy-workspace',
          reason: 'memory-scope-mismatch'
        }),
        expect.objectContaining({
          sourceType: 'memory',
          sourceId: 'mem-legacy-project',
          reason: 'memory-scope-mismatch'
        })
      ])
    )
  })

  it('enforces workspace & project save validation, strict scope isolation, atomic replace, and tombstone preservation', async () => {
    const sqliteClient = await openFreshMigratedDb('lifecycle.sqlite')
    const hygiene = new ContextHygieneService()

    // Missing/empty/whitespace/cross-prefix/oversized scopeRef fail closed on saveMemory.
    for (const invalidScopeRef of [
      undefined,
      '',
      '   ',
      'workspace:',
      'workspace:   ',
      'project:wrong-kind',
      `workspace:${'a'.repeat(250)}`,
      'workspace:line\nbreak'
    ]) {
      await expect(
        hygiene.saveMemory({
          type: 'project',
          scope: 'workspace',
          scopeRef: invalidScopeRef,
          content: 'Should fail closed'
        })
      ).rejects.toThrow('MEMORY_SCOPE_REF_REQUIRED')
    }

    await expect(
      hygiene.saveMemory({
        type: 'project',
        scope: 'project',
        scopeRef: 'workspace:wrong-kind',
        content: 'Should fail closed for project'
      })
    ).rejects.toThrow('MEMORY_SCOPE_REF_REQUIRED')

    // Global ignores scopeRef (persists NULL).
    const globalMem = await hygiene.saveMemory({
      type: 'preference',
      scope: 'global',
      scopeRef: 'workspace:ignored',
      content: 'Always keep diffs minimal'
    })
    expect(globalMem.scopeRef).toBeUndefined()
    const globalRow = await sqliteClient.execute({
      sql: 'SELECT scope_ref FROM intelligence_memory_items WHERE id = ?',
      args: [globalMem.id]
    })
    expect(globalRow.rows[0]?.scope_ref).toBeNull()

    // Save scoped workspace & project memories (canonical & opaque id forms).
    const wsAlpha = await hygiene.saveMemory({
      type: 'project',
      scope: 'workspace',
      scopeRef: 'ws-alpha',
      content: 'Alpha workspace uses TuffEx'
    })
    expect(wsAlpha.scopeRef).toBe('workspace:ws-alpha')

    const wsBeta = await hygiene.saveMemory({
      type: 'project',
      scope: 'workspace',
      scopeRef: 'workspace:ws-beta',
      content: 'Beta workspace secret context'
    })
    expect(wsBeta.scopeRef).toBe('workspace:ws-beta')

    const projOne = await hygiene.saveMemory({
      type: 'knowledge',
      scope: 'project',
      scopeRef: 'proj-1',
      content: 'Project 1 targets Electron 40'
    })
    expect(projOne.scopeRef).toBe('project:proj-1')

    const projTwo = await hygiene.saveMemory({
      type: 'knowledge',
      scope: 'project',
      scopeRef: 'project:proj-2',
      content: 'Project 2 is confidential'
    })
    expect(projTwo.scopeRef).toBe('project:proj-2')

    // Recall in ws-alpha + proj-1: strictly returns global + ws-alpha + proj-1 (zero cross-scope leak).
    const turnAlpha = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'What conventions apply here?',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: 'workspace:ws-alpha',
      projectScopeRef: 'proj-1'
    })
    const alphaMemoryIds = turnAlpha.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(new Set(alphaMemoryIds)).toEqual(new Set([globalMem.id, wsAlpha.id, projOne.id]))
    expect(alphaMemoryIds).not.toContain(wsBeta.id)
    expect(alphaMemoryIds).not.toContain(projTwo.id)

    // Revalidation keeps matching scoped memories intact.
    const revalidatedAlpha = await hygiene.revalidatePackageMemories(turnAlpha.package)
    expect(revalidatedAlpha).toBe(turnAlpha.package)

    // Recall in ws-beta only: zero leak from ws-alpha, proj-1, or proj-2.
    const turnBeta = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'Check beta isolation',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: 'ws-beta'
    })
    const betaMemoryIds = turnBeta.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(new Set(betaMemoryIds)).toEqual(new Set([globalMem.id, wsBeta.id]))

    // Recall with whitespace/missing scopeRef fails closed (global only).
    const turnNoScope = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'Check unscoped fail-closed',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: '   ',
      projectScopeRef: ''
    })
    const noScopeMemoryIds = turnNoScope.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(noScopeMemoryIds).toEqual([globalMem.id])

    // listMemories filters strictly by normalized scopeRef.
    const listedAlpha = await hygiene.listMemories({
      scope: 'workspace',
      scopeRef: 'ws-alpha'
    })
    expect(listedAlpha.memories.map((item) => [item.id, item.scopeRef])).toEqual([
      [wsAlpha.id, 'workspace:ws-alpha']
    ])
    const listedInvalid = await hygiene.listMemories({
      scope: 'workspace',
      scopeRef: 'project:wrong'
    })
    expect(listedInvalid.memories).toEqual([])

    // Atomic replace preserves scopeRef and tombstones original.
    const replaceInput = {
      type: 'project' as const,
      scope: 'workspace' as const,
      scopeRef: 'ws-alpha',
      content: 'Alpha workspace strictly uses TuffEx v2'
    }
    const evaluation = hygiene.evaluateMemory(replaceInput)
    expect(evaluation.status).toBe('suggested')
    expect(evaluation.candidate?.scopeRef).toBe('workspace:ws-alpha')

    const replaced = await hygiene.replaceMemory({
      memoryId: wsAlpha.id,
      expectedUpdatedAt: wsAlpha.updatedAt,
      evaluationFingerprint: evaluation.fingerprint!,
      replacement: replaceInput
    })
    expect(replaced.memory.scopeRef).toBe('workspace:ws-alpha')
    expect(replaced.memory.replacesMemoryId).toBe(wsAlpha.id)

    const afterReplaceTurn = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'After replacement recall',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: 'workspace:ws-alpha'
    })
    const afterReplaceIds = afterReplaceTurn.package.items
      .filter((item) => item.sourceType === 'memory')
      .map((item) => item.sourceId)
    expect(afterReplaceIds).toContain(replaced.memory.id)
    expect(afterReplaceIds).not.toContain(wsAlpha.id)

    // Tombstone preserves scope_ref in SQLite and blocks recall + revalidation.
    const tombstone = await hygiene.deleteMemory(projOne.id, 'user-delete')
    expect(tombstone.memoryId).toBe(projOne.id)
    const tombstonedRow = await sqliteClient.execute({
      sql: 'SELECT enabled, scope_ref FROM intelligence_memory_items WHERE id = ?',
      args: [projOne.id]
    })
    expect(Number(tombstonedRow.rows[0]?.enabled)).toBe(0)
    expect(String(tombstonedRow.rows[0]?.scope_ref)).toBe('project:proj-1')

    const revalidatedAfterDelete = await hygiene.revalidatePackageMemories(turnAlpha.package)
    expect(
      revalidatedAfterDelete.items
        .filter((item) => item.sourceType === 'memory')
        .map((item) => item.sourceId)
    ).toEqual([globalMem.id])
    expect(revalidatedAfterDelete.metadata?.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: wsAlpha.id,
          reason: 'memory-tombstoned'
        }),
        expect.objectContaining({
          sourceId: projOne.id,
          reason: 'memory-tombstoned'
        })
      ])
    )
  })

  it('assembles strictly scoped memories through IntelligenceContextExecutionService and blocks post-prepare scope drift', async () => {
    const sqliteClient = await openFreshMigratedDb('execution.sqlite')
    const hygiene = new ContextHygieneService()
    const providerPayloads: IntelligenceChatPayload[] = []
    const execution = new IntelligenceContextExecutionService(hygiene, {
      async invoke<T = unknown>(_capabilityId: string, payload: unknown) {
        providerPayloads.push(payload as IntelligenceChatPayload)
        return {
          result: 'ok' as T,
          provider: 'local',
          model: 'test',
          traceId: 'trace-scoped-1',
          latency: 1,
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }
        }
      },
      async *stream() {
        throw new Error('unused')
      }
    })

    const wsAlpha = await hygiene.saveMemory({
      type: 'project',
      scope: 'workspace',
      scopeRef: 'workspace:ws-alpha',
      content: 'Use TuffEx tokens in ws-alpha'
    })
    await hygiene.saveMemory({
      type: 'project',
      scope: 'workspace',
      scopeRef: 'workspace:ws-beta',
      content: 'Never leak ws-beta note'
    })
    await hygiene.saveMemory({
      type: 'knowledge',
      scope: 'project',
      scopeRef: 'project:proj-1',
      content: 'Use libSQL single writer in proj-1'
    })

    await execution.invoke(
      {
        capabilityId: 'text.chat',
        input: 'Summarize workspace rules',
        payload: { messages: [] },
        context: {
          mode: 'new',
          owner: 'corebox',
          scope: 'session',
          workspaceScopeRef: 'workspace:ws-alpha',
          projectScopeRef: 'project:proj-1'
        }
      },
      { id: 'host:memory-test', type: 'host' }
    )

    expect(providerPayloads).toHaveLength(1)
    const serializedPrompt = JSON.stringify(providerPayloads[0]!.messages)
    expect(serializedPrompt).toContain('Use TuffEx tokens in ws-alpha')
    expect(serializedPrompt).toContain('Use libSQL single writer in proj-1')
    expect(serializedPrompt).not.toContain('Never leak ws-beta note')

    // If a row's scope_ref drifts in SQLite between prepare and revalidate, it is excluded fail-closed.
    const prepared = await hygiene.prepareTurn({
      owner: 'corebox',
      input: 'Check revalidation drift',
      explicitScope: 'session',
      startNewSession: true,
      workspaceScopeRef: 'workspace:ws-alpha'
    })
    await sqliteClient.execute({
      sql: `UPDATE intelligence_memory_items SET scope_ref = 'workspace:ws-beta' WHERE id = ?`,
      args: [wsAlpha.id]
    })
    // Out-of-band raw SQL bypassed ContextHygieneService mutators; signal epoch invalidation.
    hygiene.invalidateMemoryMutationEpoch()
    const revalidated = await hygiene.revalidatePackageMemories(prepared.package)
    expect(revalidated.items.some((item) => item.sourceId === wsAlpha.id)).toBe(false)
    expect(revalidated.metadata?.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceType: 'memory',
          sourceId: wsAlpha.id,
          reason: 'memory-scope-mismatch'
        })
      ])
    )
  })
})
