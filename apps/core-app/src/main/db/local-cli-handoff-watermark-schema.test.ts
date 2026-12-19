import type { Client } from '@libsql/client'
import { createClient } from '@libsql/client'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('0061_local_cli_handoff_watermark SQLite schema', () => {
  let directory: string
  let client: Client | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-cli-handoff-watermark-schema-'))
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

  it('registers 0061 with a strict journal max timestamp', async () => {
    const entries = await readJournal()
    const entry60 = entries.find((entry) => entry.tag === '0060_session_orchestration')
    const entry61 = entries.find((entry) => entry.tag === '0061_local_cli_handoff_watermark')

    expect(entry60).toBeDefined()
    expect(entry61).toBeDefined()
    expect(entry61!.idx).toBe(61)
    expect(entry61!.breakpoints).toBe(true)
    expect(entry61!.when).toBeGreaterThan(entry60!.when)

    const maxPriorWhen = Math.max(
      ...entries.filter((entry) => entry.idx < 61).map((entry) => entry.when)
    )
    expect(entry61!.when).toBeGreaterThan(maxPriorWhen)
  })

  it('applies full migration chain idempotently with nullable synced_through_message_seq column', async () => {
    const { sqliteClient, drizzleDb } = await openMigratedDb('idempotent.sqlite')

    await expect(migrate(drizzleDb, { migrationsFolder: MIGRATIONS })).resolves.toBeUndefined()

    const columns = await readColumnMap(sqliteClient, 'local_ai_cli_sessions')
    expect(columns.synced_through_message_seq).toEqual({
      type: 'integer',
      notnull: 0,
      dflt: null
    })
  })

  it('upgrades pre-0061 rows cleanly and stores independent watermarks per (conversation_id, provider)', async () => {
    const sqliteClient = createClient({ url: `file:${join(directory, 'upgrade.sqlite')}` })
    client = sqliteClient
    const entries = await readJournal()
    for (const entry of entries.filter((item) => item.idx <= 60)) {
      await applyMigrationFile(sqliteClient, entry.tag)
    }

    await sqliteClient.execute(
      `INSERT INTO local_ai_cli_sessions (id, conversation_id, provider, project_root, native_session_id, title, state, origin, created_at, updated_at, last_seen_at)
       VALUES ('legacy-claude', 'conv-1', 'claude', '/repo', 'claude-native-1', 'Init', 'available', 'tuff', 1000, 1000, 1000)`
    )

    await applyMigrationFile(sqliteClient, '0061_local_cli_handoff_watermark')

    const drizzleDb = drizzle(sqliteClient, { schema })
    const [legacyRow] = await drizzleDb
      .select()
      .from(schema.localAiCliSessions)
      .where(eq(schema.localAiCliSessions.id, 'legacy-claude'))
    expect(legacyRow).toBeDefined()
    expect(legacyRow!.syncedThroughMessageSeq).toBeNull()

    // Update Claude watermark and insert Codex watermark for the same conversation.
    await drizzleDb
      .update(schema.localAiCliSessions)
      .set({ syncedThroughMessageSeq: 3 })
      .where(
        and(
          eq(schema.localAiCliSessions.conversationId, 'conv-1'),
          eq(schema.localAiCliSessions.provider, 'claude')
        )
      )

    await drizzleDb.insert(schema.localAiCliSessions).values({
      id: 'codex-1',
      conversationId: 'conv-1',
      projectId: null,
      provider: 'codex',
      projectRoot: '/repo',
      nativeSessionId: 'codex-native-1',
      title: 'Switch to Codex',
      state: 'available',
      origin: 'tuff',
      expectedHeadId: null,
      syncedThroughMessageSeq: 5,
      createdAt: 2000,
      updatedAt: 2000,
      lastSeenAt: 2000
    })

    const rows = await drizzleDb
      .select()
      .from(schema.localAiCliSessions)
      .where(eq(schema.localAiCliSessions.conversationId, 'conv-1'))

    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.provider === 'claude')?.syncedThroughMessageSeq).toBe(3)
    expect(rows.find((row) => row.provider === 'codex')?.syncedThroughMessageSeq).toBe(5)
  })
})
