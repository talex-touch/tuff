import type { Client } from '@libsql/client'
import { createClient } from '@libsql/client'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isBetaFeatureEnabled,
  isSessionOrchestrationEnabled,
  normalizeBetaFeatures
} from '../../shared/beta-features'
import * as schema from './schema'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../resources/db/migrations'
)

interface JournalEntry {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints: boolean
}

interface IndexInfo {
  name: string
  unique: number
  partial: number
  columns: string[]
}

async function readJournal(): Promise<JournalEntry[]> {
  const raw = await readFile(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')
  const parsed = JSON.parse(raw) as { entries: JournalEntry[] }
  return parsed.entries
}

async function applyMigrationFile(target: Client, tag: string): Promise<void> {
  const sqlText = await readFile(join(MIGRATIONS, `${tag}.sql`), 'utf8')
  for (const statement of sqlText.split('--> statement-breakpoint')) {
    if (statement.trim()) {
      await target.execute(statement)
    }
  }
}

async function readIndexes(target: Client, table: string): Promise<IndexInfo[]> {
  const list = await target.execute(
    `SELECT name, "unique", partial FROM pragma_index_list('${table}')`
  )
  const indexes: IndexInfo[] = []
  for (const row of list.rows) {
    const name = String(row.name)
    const info = await target.execute(
      `SELECT name FROM pragma_index_info('${name}') ORDER BY seqno`
    )
    indexes.push({
      name,
      unique: Number(row.unique),
      partial: Number(row.partial),
      columns: info.rows.map((column) => String(column.name))
    })
  }
  return indexes
}

async function readColumnMap(
  target: Client,
  table: string
): Promise<Record<string, { type: string; notnull: number; dflt: string | null }>> {
  const result = await target.execute(
    `SELECT name, type, "notnull", dflt_value FROM pragma_table_info('${table}')`
  )
  return Object.fromEntries(
    result.rows.map((row) => [
      String(row.name),
      {
        type: String(row.type).toLowerCase(),
        notnull: Number(row.notnull),
        dflt: row.dflt_value == null ? null : String(row.dflt_value)
      }
    ])
  )
}

async function expectUniqueConstraintError(promise: Promise<unknown>): Promise<void> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeDefined()
  const record = caught as { message?: unknown; cause?: { message?: unknown; code?: unknown } }
  const combined = `${String(record?.message ?? '')} ${String(record?.cause?.message ?? '')} ${String(record?.cause?.code ?? '')}`
  expect(combined).toMatch(/UNIQUE|SQLITE_CONSTRAINT/i)
}

describe('0060_session_orchestration SQLite schema and beta flag', () => {
  let directory: string
  let client: Client | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-session-orch-schema-'))
  })

  afterEach(async () => {
    client?.close()
    client = undefined
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  })

  async function openMigratedDb(fileName = 'migrated.sqlite') {
    const sqliteClient = createClient({ url: `file:${join(directory, fileName)}` })
    client = sqliteClient
    const drizzleDb = drizzle(sqliteClient, { schema })
    await migrate(drizzleDb, { migrationsFolder: MIGRATIONS })
    await sqliteClient.execute('PRAGMA foreign_keys = ON')
    return { sqliteClient, drizzleDb }
  }

  it('registers 0060 with a strict journal max timestamp', async () => {
    const entries = await readJournal()
    const entry59 = entries.find((entry) => entry.tag === '0059_secret_vault')
    const entry60 = entries.find((entry) => entry.tag === '0060_session_orchestration')

    expect(entry59).toBeDefined()
    expect(entry60).toBeDefined()
    expect(entry60!.idx).toBe(60)
    expect(entry60!.breakpoints).toBe(true)
    expect(entry60!.when).toBeGreaterThan(entry59!.when)

    const maxPriorWhen = Math.max(
      ...entries.filter((entry) => entry.idx < 60).map((entry) => entry.when)
    )
    expect(entry60!.when).toBeGreaterThan(maxPriorWhen)
  })

  it('applies full migration chain through 0060 idempotently with expected tables, columns, and indexes', async () => {
    const { sqliteClient, drizzleDb } = await openMigratedDb('idempotent.sqlite')

    // Re-running Drizzle migrate must be a clean no-op (idempotent).
    await expect(migrate(drizzleDb, { migrationsFolder: MIGRATIONS })).resolves.toBeUndefined()

    const localIndexes = await readIndexes(sqliteClient, 'local_ai_cli_sessions')
    expect(localIndexes.some((idx) => idx.name === 'uniq_local_ai_cli_sessions_conversation')).toBe(
      false
    )
    expect(localIndexes).toContainEqual({
      name: 'uniq_local_ai_cli_sessions_conv_provider',
      unique: 1,
      partial: 1,
      columns: ['conversation_id', 'provider']
    })

    const workspaceCols = await readColumnMap(sqliteClient, 'conversation_workspaces')
    expect(workspaceCols.session_role).toEqual({ type: 'text', notnull: 1, dflt: "'peer'" })
    expect(workspaceCols.parent_session_id).toEqual({ type: 'text', notnull: 0, dflt: null })
    expect(workspaceCols.root_run_group_id).toEqual({ type: 'text', notnull: 0, dflt: null })
    expect(workspaceCols.executor_kind).toEqual({ type: 'text', notnull: 0, dflt: null })
    expect(workspaceCols.permission_ceiling).toEqual({ type: 'text', notnull: 1, dflt: "'review'" })
    expect(workspaceCols.worktree_id).toEqual({ type: 'text', notnull: 0, dflt: null })
    expect(workspaceCols.environment_id).toEqual({ type: 'text', notnull: 1, dflt: "'local'" })

    const workspaceIndexes = await readIndexes(sqliteClient, 'conversation_workspaces')
    expect(workspaceIndexes.map((idx) => idx.name)).toEqual(
      expect.arrayContaining([
        'idx_conversation_workspaces_parent_session',
        'idx_conversation_workspaces_run_group'
      ])
    )

    const taskCols = await readColumnMap(sqliteClient, 'orchestration_tasks')
    expect(Object.keys(taskCols)).toEqual(
      expect.arrayContaining([
        'id',
        'run_group_id',
        'parent_session_id',
        'child_session_id',
        'awaits_parent_session_id',
        'objective',
        'executor_profile_id',
        'model_preference',
        'depends_on_json',
        'output_schema_json',
        'structured_output_json',
        'summary',
        'artifact_ids_json',
        'status',
        'hop_depth',
        'client_request_id',
        'latest_run_id',
        'attempt_count',
        'created_at',
        'updated_at',
        'completed_at'
      ])
    )

    const inboxCols = await readColumnMap(sqliteClient, 'orchestration_inbox_items')
    expect(Object.keys(inboxCols)).toEqual(
      expect.arrayContaining([
        'id',
        'session_id',
        'task_id',
        'kind',
        'status',
        'payload_json',
        'answer_json',
        'created_at',
        'resolved_at'
      ])
    )

    const boardCols = await readColumnMap(sqliteClient, 'orchestration_board_items')
    expect(Object.keys(boardCols)).toEqual(
      expect.arrayContaining([
        'scope_id',
        'key',
        'status',
        'summary',
        'owner_session_id',
        'claim_repo_branch',
        'unblocks_json',
        'artifact_ids_json',
        'updated_at'
      ])
    )

    const artifactCols = await readColumnMap(sqliteClient, 'orchestration_artifacts')
    expect(Object.keys(artifactCols)).toEqual(
      expect.arrayContaining([
        'id',
        'session_id',
        'task_id',
        'kind',
        'title',
        'relative_path',
        'byte_size',
        'sha256',
        'created_at',
        'expires_at'
      ])
    )
  })

  it('upgrades a pre-0060 database safely and backfills safe defaults on legacy workspaces', async () => {
    const sqliteClient = createClient({ url: `file:${join(directory, 'upgrade.sqlite')}` })
    client = sqliteClient

    const entries = await readJournal()
    const pre0060 = entries.filter((entry) => entry.idx < 60)
    expect(pre0060.at(-1)?.tag).toBe('0059_secret_vault')
    for (const entry of pre0060) {
      await applyMigrationFile(sqliteClient, entry.tag)
    }

    await sqliteClient.execute(
      `INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('conv-legacy', 'Legacy', 100, 100)`
    )
    await sqliteClient.execute(
      `INSERT INTO conversation_workspaces (conversation_id, settings_json, status, queue_held, revision, updated_at)
       VALUES ('conv-legacy', '{"mode":"agent"}', 'idle', 0, 1, 100)`
    )
    await sqliteClient.execute(
      `INSERT INTO local_ai_cli_sessions (id, conversation_id, provider, project_root, native_session_id, title, state, origin, created_at, updated_at, last_seen_at)
       VALUES ('ptr-claude', 'conv-legacy', 'claude', '/repo', 'native-claude-1', 'Claude', 'available', 'tuff', 100, 100, 100)`
    )

    await applyMigrationFile(sqliteClient, '0060_session_orchestration')

    const workspace = await sqliteClient.execute(
      `SELECT session_role, parent_session_id, root_run_group_id, executor_kind, permission_ceiling, worktree_id, environment_id
       FROM conversation_workspaces WHERE conversation_id = 'conv-legacy'`
    )
    expect(workspace.rows[0]).toEqual({
      session_role: 'peer',
      parent_session_id: null,
      root_run_group_id: null,
      executor_kind: null,
      permission_ceiling: 'review',
      worktree_id: null,
      environment_id: 'local'
    })

    // After 0060, the same conversation can bind a second provider without clobbering the first.
    await expect(
      sqliteClient.execute(
        `INSERT INTO local_ai_cli_sessions (id, conversation_id, provider, project_root, native_session_id, title, state, origin, created_at, updated_at, last_seen_at)
         VALUES ('ptr-codex', 'conv-legacy', 'codex', '/repo', 'native-codex-1', 'Codex', 'available', 'tuff', 101, 101, 101)`
      )
    ).resolves.toBeDefined()
  })

  it('enforces composite (conversation_id, provider) uniqueness while allowing multiple NULL conversation pointers', async () => {
    const { sqliteClient } = await openMigratedDb('composite-conv-provider.sqlite')

    const insertPointer = (id: string, conversationId: string | null, provider: string) =>
      sqliteClient.execute({
        sql: `INSERT INTO local_ai_cli_sessions (id, conversation_id, provider, project_root, native_session_id, title, state, origin, created_at, updated_at, last_seen_at)
              VALUES (?, ?, ?, '/repo', ?, '', 'available', 'tuff', 1, 1, 1)`,
        args: [id, conversationId, provider, `native-${id}`]
      })

    // Same conversation with different providers: allowed.
    await insertPointer('p1', 'conv-1', 'claude')
    await insertPointer('p2', 'conv-1', 'codex')
    await insertPointer('p3', 'conv-1', 'pi')

    // Same (conversation_id, provider): rejected.
    await expect(insertPointer('p4', 'conv-1', 'claude')).rejects.toThrow(/UNIQUE/i)

    // Multiple unbound (NULL conversation_id) rows for the same provider: allowed.
    await insertPointer('p5', null, 'claude')
    await insertPointer('p6', null, 'claude')

    const count = await sqliteClient.execute('SELECT COUNT(*) AS n FROM local_ai_cli_sessions')
    expect(Number(count.rows[0]?.n)).toBe(5)
  })

  it('enforces orchestration_tasks (parent_session_id, client_request_id) idempotency index', async () => {
    const { drizzleDb } = await openMigratedDb('task-idempotency.sqlite')

    const insertTask = (id: string, parentSessionId: string, clientRequestId: string | null) =>
      drizzleDb.insert(schema.orchestrationTasks).values({
        id,
        runGroupId: 'rg-1',
        parentSessionId,
        objective: `objective-${id}`,
        executorProfileId: 'profile:cli:claude',
        clientRequestId,
        createdAt: 1000,
        updatedAt: 1000
      })

    await insertTask('t1', 'sess-lead', 'req-1')

    // Duplicate (parent_session_id, client_request_id): rejected.
    await expectUniqueConstraintError(insertTask('t2', 'sess-lead', 'req-1'))

    // Same client_request_id under a different parent_session_id: allowed.
    await expect(insertTask('t3', 'sess-other', 'req-1')).resolves.toBeDefined()

    // Multiple NULL client_request_id rows under the same parent: allowed.
    await expect(insertTask('t4', 'sess-lead', null)).resolves.toBeDefined()
    await expect(insertTask('t5', 'sess-lead', null)).resolves.toBeDefined()

    const rows = await drizzleDb.select().from(schema.orchestrationTasks)
    expect(rows).toHaveLength(4)
  })

  it('enforces partial unique active claim_repo_branch conflict and releases claim upon completion or cancellation', async () => {
    const { drizzleDb } = await openMigratedDb('board-claim.sqlite')

    const insertBoard = (
      scopeId: string,
      key: string,
      status: string,
      claimRepoBranch: string | null
    ) =>
      drizzleDb.insert(schema.orchestrationBoardItems).values({
        scopeId,
        key,
        status,
        summary: `${scopeId}/${key}`,
        ownerSessionId: `sess-${key}`,
        claimRepoBranch,
        updatedAt: 1000
      })

    // First active claim succeeds.
    await insertBoard('scope-1', 'card-a', 'in_progress', 'repo-x:feat/cache')

    // Second active claim on the same repo/branch fails even across scopes and active states.
    await expectUniqueConstraintError(insertBoard('scope-1', 'card-b', 'open', 'repo-x:feat/cache'))
    await expectUniqueConstraintError(
      insertBoard('scope-2', 'card-c', 'blocked', 'repo-x:feat/cache')
    )

    // Unclaimed (NULL or empty) active items never collide.
    await expect(insertBoard('scope-1', 'card-unclaimed-1', 'open', null)).resolves.toBeDefined()
    await expect(insertBoard('scope-1', 'card-unclaimed-2', 'open', null)).resolves.toBeDefined()
    await expect(insertBoard('scope-1', 'card-empty-1', 'open', '')).resolves.toBeDefined()
    await expect(insertBoard('scope-1', 'card-empty-2', 'open', '')).resolves.toBeDefined()

    // Completing card-a releases its active claim so card-b can now acquire it.
    await drizzleDb
      .update(schema.orchestrationBoardItems)
      .set({ status: 'completed', updatedAt: 2000 })
      .where(eq(schema.orchestrationBoardItems.key, 'card-a'))

    await expect(
      insertBoard('scope-1', 'card-b', 'in_progress', 'repo-x:feat/cache')
    ).resolves.toBeDefined()

    // Cancelling card-b also releases the claim; historical terminal claims coexist.
    await drizzleDb
      .update(schema.orchestrationBoardItems)
      .set({ status: 'cancelled', updatedAt: 3000 })
      .where(eq(schema.orchestrationBoardItems.key, 'card-b'))

    await expect(
      insertBoard('scope-2', 'card-c', 'open', 'repo-x:feat/cache')
    ).resolves.toBeDefined()
  })

  it('round-trips orchestration_inbox_items and orchestration_artifacts through Drizzle schema', async () => {
    const { drizzleDb } = await openMigratedDb('inbox-artifacts.sqlite')

    await drizzleDb.insert(schema.orchestrationInboxItems).values({
      id: 'inbox-1',
      sessionId: 'sess-worker-1',
      taskId: 'task-1',
      kind: 'human_question',
      status: 'pending',
      payloadJson: JSON.stringify({
        question: 'LRU or LFU?',
        options: ['LRU', 'LFU'],
        target: 'human',
        blocking: true
      }),
      createdAt: 1000
    })

    await drizzleDb.insert(schema.orchestrationArtifacts).values({
      id: 'art_0123456789abcdef_r1',
      sessionId: 'sess-worker-1',
      taskId: 'task-1',
      kind: 'diff',
      title: 'Cache refactor diff',
      relativePath: '01/art_0123456789abcdef_r1.diff',
      byteSize: 2048,
      sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      createdAt: 1000,
      expiresAt: 1000 + 86_400_000
    })

    const inboxRows = await drizzleDb.select().from(schema.orchestrationInboxItems)
    const artifactRows = await drizzleDb.select().from(schema.orchestrationArtifacts)
    expect(inboxRows).toHaveLength(1)
    expect(inboxRows[0]?.kind).toBe('human_question')
    expect(artifactRows).toHaveLength(1)
    expect(artifactRows[0]?.byteSize).toBe(2048)
  })

  it('defaults betaFeatures.sessionOrchestration to false and normalizes malformed values safely', () => {
    expect(isBetaFeatureEnabled(undefined, 'sessionOrchestration')).toBe(false)
    expect(isSessionOrchestrationEnabled(null)).toBe(false)
    expect(isSessionOrchestrationEnabled({ betaFeatures: {} })).toBe(false)
    expect(isSessionOrchestrationEnabled({ betaFeatures: { sessionOrchestration: true } })).toBe(
      true
    )

    const normalized = normalizeBetaFeatures({
      sessionOrchestration: 'yes' as unknown as boolean,
      secretVault: true
    })
    expect(normalized.sessionOrchestration).toBe(false)
    expect(normalized.secretVault).toBe(true)
  })
})
