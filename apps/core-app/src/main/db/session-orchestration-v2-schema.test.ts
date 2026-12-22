import type { Client } from '@libsql/client'
import { createClient } from '@libsql/client'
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

async function readColumnNames(target: Client, table: string): Promise<string[]> {
  const result = await target.execute(`SELECT name FROM pragma_table_info('${table}')`)
  return result.rows.map((row) => String(row.name))
}

async function readIndexNames(target: Client, table: string): Promise<string[]> {
  const result = await target.execute(`SELECT name FROM pragma_index_list('${table}')`)
  return result.rows.map((row) => String(row.name))
}

async function expectUniqueError(promise: Promise<unknown>): Promise<void> {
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

describe('0063_session_orchestration_v2 SQLite schema', () => {
  let directory: string
  let client: Client | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-session-orch-v2-schema-'))
  })

  afterEach(async () => {
    client?.close()
    client = undefined
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  })

  async function openMigratedDb(fileName = 'v2-migrated.sqlite') {
    const sqliteClient = createClient({ url: `file:${join(directory, fileName)}` })
    client = sqliteClient
    const drizzleDb = drizzle(sqliteClient, { schema })
    await migrate(drizzleDb, { migrationsFolder: MIGRATIONS })
    await sqliteClient.execute('PRAGMA foreign_keys = ON')
    return { sqliteClient, drizzleDb }
  }

  it('registers 0063 with strict journal ordering above 0062', async () => {
    const entries = await readJournal()
    const entry62 = entries.find((entry) => entry.tag === '0062_app_prior_catalog_packs')
    const entry63 = entries.find((entry) => entry.tag === '0063_session_orchestration_v2')
    expect(entry62).toBeDefined()
    expect(entry63).toBeDefined()
    expect(entry63!.idx).toBe(63)
    expect(entry63!.breakpoints).toBe(true)
    expect(entry63!.when).toBeGreaterThan(entry62!.when)
  })

  it('applies full migration chain through 0063 idempotently with all v2 tables, columns, and partial unique indexes', async () => {
    const { sqliteClient, drizzleDb } = await openMigratedDb('idempotent.sqlite')
    await expect(migrate(drizzleDb, { migrationsFolder: MIGRATIONS })).resolves.toBeUndefined()

    const workspaceCols = await readColumnNames(sqliteClient, 'conversation_workspaces')
    expect(workspaceCols).toEqual(
      expect.arrayContaining([
        'pinned',
        'settled',
        'archived',
        'unread',
        'snoozed_until',
        'pending_settle_on_turn_end',
        'interaction_mode',
        'provider_options_json',
        'provider_instance_id'
      ])
    )

    const taskCols = await readColumnNames(sqliteClient, 'orchestration_tasks')
    expect(taskCols).toEqual(
      expect.arrayContaining([
        'role',
        'delivered_at',
        'recovery_policy',
        'verification_policy_json'
      ])
    )

    const projectCols = await readColumnNames(sqliteClient, 'projects')
    expect(projectCols).toEqual(
      expect.arrayContaining([
        'scripts_json',
        'tracked_folders_json',
        'default_thread_env_mode',
        'default_model_selection_json',
        'auto_pull',
        'icon_json'
      ])
    )

    for (const table of [
      'orchestration_context_transfers',
      'orchestration_session_worktrees',
      'orchestration_schedules',
      'orchestration_webhook_deliveries',
      'orchestration_output_contracts',
      'orchestration_run_group_budgets',
      'orchestration_environments'
    ]) {
      const cols = await readColumnNames(sqliteClient, table)
      expect(cols.length).toBeGreaterThan(3)
    }

    const scheduleIndexes = await readIndexNames(sqliteClient, 'orchestration_schedules')
    expect(scheduleIndexes).toEqual(
      expect.arrayContaining([
        'uniq_orchestration_schedules_session_request',
        'uniq_orchestration_schedules_webhook_id',
        'idx_orchestration_schedules_enabled_next'
      ])
    )

    const now = Date.now()
    await drizzleDb.insert(schema.orchestrationSchedules).values({
      id: 'sched-1',
      boundSessionId: 'sess-1',
      title: 'Nightly check',
      prompt: 'Run tests',
      scheduleType: 'interval',
      scheduleJson: JSON.stringify({ type: 'interval', intervalSeconds: 300 }),
      executorProfileId: 'default-pi',
      clientRequestId: 'req-1',
      createdAt: now,
      updatedAt: now
    })

    await expectUniqueError(
      drizzleDb.insert(schema.orchestrationSchedules).values({
        id: 'sched-2',
        boundSessionId: 'sess-1',
        title: 'Duplicate',
        prompt: 'Run tests',
        scheduleType: 'interval',
        scheduleJson: JSON.stringify({ type: 'interval', intervalSeconds: 300 }),
        executorProfileId: 'default-pi',
        clientRequestId: 'req-1',
        createdAt: now,
        updatedAt: now
      })
    )

    await drizzleDb.insert(schema.orchestrationWebhookDeliveries).values({
      id: 'del-1',
      scheduleId: 'sched-1',
      replayKey: 'delivery-abc',
      coalesceKey: 'repo:main',
      status: 'dispatched',
      payloadHash: 'sha256-1',
      receivedAt: now
    })

    await expectUniqueError(
      drizzleDb.insert(schema.orchestrationWebhookDeliveries).values({
        id: 'del-2',
        scheduleId: 'sched-1',
        replayKey: 'delivery-abc',
        coalesceKey: 'repo:main',
        status: 'dispatched',
        payloadHash: 'sha256-2',
        receivedAt: now
      })
    )
  })
})
