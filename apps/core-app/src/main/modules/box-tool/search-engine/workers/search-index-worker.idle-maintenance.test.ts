import { createClient, type Client } from '@libsql/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorkerIdleMaintenanceController } from './search-index-worker'

async function withWalFtsDatabase(
  run: (client: Client) => Promise<void>,
  options: { withFtsTable?: boolean } = {}
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'tuff-worker-idle-maint-'))
  const dbPath = join(dir, 'search-index.sqlite')
  const client = createClient({ url: `file:${dbPath}`, concurrency: 1 })
  try {
    await client.execute('PRAGMA journal_mode = WAL')
    await client.execute('PRAGMA wal_autocheckpoint = 10000')
    if (options.withFtsTable !== false) {
      await client.execute(
        'CREATE VIRTUAL TABLE search_index USING fts5(item_id UNINDEXED, provider UNINDEXED, title, content)'
      )
    } else {
      await client.execute('CREATE TABLE entries (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
    }
    await run(client)
  } finally {
    client.close()
    await rm(dir, { recursive: true, force: true })
  }
}

describe('search-index-worker periodic idle WAL checkpoint & FTS5 optimize', () => {
  it('strictly gates on foreground SAB flag, queue busy, and quiet window before running real PASSIVE checkpoint + FTS5 optimize', async () => {
    await withWalFtsDatabase(async (client) => {
      const foregroundFlag = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
      const foregroundView = new Int32Array(foregroundFlag)
      let queuedWork = false
      let currentNow = 10_000

      const controller = createWorkerIdleMaintenanceController({
        getClient: () => client,
        isInitialized: () => true,
        hasQueuedWork: () => queuedWork,
        isForegroundSearchActive: () => Atomics.load(foregroundView, 0) > 0,
        now: () => currentNow,
        config: {
          enabled: true,
          quietMs: 5_000,
          walCheckpointIntervalMs: 60_000,
          walCheckpointWriteThreshold: 2,
          ftsOptimizeIntervalMs: 60_000,
          ftsOptimizeWriteThreshold: 2
        }
      })

      // Seed real FTS5 rows so WAL accumulates real frames and FTS5 has real segments to optimize.
      for (let i = 0; i < 20; i += 1) {
        await client.execute({
          sql: 'INSERT INTO search_index (item_id, provider, title, content) VALUES (?, ?, ?, ?)',
          args: [`doc-${i}`, 'file-provider', `Document ${i}`, `searchable body content ${i}`]
        })
      }
      controller.recordWrite(true)
      controller.recordWrite(true)

      // 1. Foreground search active via lock-free SAB -> skipped immediately.
      Atomics.store(foregroundView, 0, 1)
      currentNow += 120_000
      await expect(controller.runIfIdle({ reason: 'test-fg' })).resolves.toMatchObject({
        ran: false,
        skippedReason: 'foreground-active'
      })
      expect(controller.getState().writesSinceLastCheckpoint).toBe(2)

      // 2. Worker queue non-empty -> skipped immediately.
      Atomics.store(foregroundView, 0, 0)
      queuedWork = true
      await expect(controller.runIfIdle({ reason: 'test-queue' })).resolves.toMatchObject({
        ran: false,
        skippedReason: 'queue-busy'
      })
      queuedWork = false

      // 3. Inside quiet window -> skipped with not-quiet.
      controller.recordWrite(false)
      currentNow += 1_000
      await expect(controller.runIfIdle({ reason: 'test-quiet' })).resolves.toMatchObject({
        ran: false,
        skippedReason: 'not-quiet'
      })

      // 4. Past quiet window + thresholds met -> executes real PRAGMA wal_checkpoint(PASSIVE) + FTS5 optimize!
      currentNow += 70_000
      const result = await controller.runIfIdle({ reason: 'test-idle-pass' })
      expect(result.ran).toBe(true)
      expect(result.walCheckpoint?.ran).toBe(true)
      expect(result.walCheckpoint?.busy).toBe(0)
      expect(result.walCheckpoint?.checkpointedFrames).toBeGreaterThanOrEqual(0)
      expect(result.ftsOptimize).toMatchObject({ ran: true })

      // Counters reset cleanly -> immediate second call is a no-op.
      expect(controller.getState().writesSinceLastCheckpoint).toBe(0)
      expect(controller.getState().ftsWritesSinceLastOptimize).toBe(0)
      await expect(controller.runIfIdle({ reason: 'test-noop' })).resolves.toMatchObject({
        ran: false,
        skippedReason: 'no-pending-writes'
      })
    })
  })

  it('aborts FTS5 optimize cleanly if foreground search wakes up after WAL checkpoint completes', async () => {
    await withWalFtsDatabase(async (client) => {
      let foregroundActive = false
      let currentNow = 100_000
      const originalExecute = client.execute.bind(client)
      const executedSql: string[] = []
      const instrumentedClient = {
        ...client,
        execute: async (stmt: unknown) => {
          const sqlText = typeof stmt === 'string' ? stmt : String((stmt as { sql?: string }).sql)
          executedSql.push(sqlText)
          const res = await (originalExecute as (input: unknown) => Promise<unknown>)(stmt)
          if (sqlText.includes('wal_checkpoint(PASSIVE)')) {
            // Simulate a keystroke arriving right as PASSIVE checkpoint returns!
            foregroundActive = true
          }
          return res
        }
      } as unknown as Client

      const controller = createWorkerIdleMaintenanceController({
        getClient: () => instrumentedClient,
        isInitialized: () => true,
        hasQueuedWork: () => false,
        isForegroundSearchActive: () => foregroundActive,
        now: () => currentNow,
        config: {
          quietMs: 1_000,
          walCheckpointWriteThreshold: 1,
          ftsOptimizeWriteThreshold: 1,
          walCheckpointIntervalMs: 1_000,
          ftsOptimizeIntervalMs: 1_000
        }
      })

      controller.recordWrite(true)
      currentNow += 5_000
      const result = await controller.runIfIdle({ reason: 'test-preempt-before-optimize' })

      expect(result.ran).toBe(true)
      expect(result.walCheckpoint?.ran).toBe(true)
      expect(result.ftsOptimize).toMatchObject({
        ran: false,
        skippedReason: 'foreground-active'
      })
      expect(executedSql.some((s) => s.includes('wal_checkpoint(PASSIVE)'))).toBe(true)
      expect(executedSql.some((s) => s.includes("VALUES('optimize')"))).toBe(false)
      // FTS write count preserved so the next truly idle pass can still optimize.
      expect(controller.getState().ftsWritesSinceLastOptimize).toBe(1)
    })
  })

  it('degrades gracefully when search_index FTS5 table is absent', async () => {
    await withWalFtsDatabase(
      async (client) => {
        const controller = createWorkerIdleMaintenanceController({
          getClient: () => client,
          isInitialized: () => true,
          hasQueuedWork: () => false,
          isForegroundSearchActive: () => false
        })

        const result = await controller.runIfIdle({ force: true, reason: 'test-no-fts' })
        expect(result.ran).toBe(true)
        expect(result.walCheckpoint?.ran).toBe(true)
        expect(result.ftsOptimize).toMatchObject({
          ran: false,
          skippedReason: 'table-absent'
        })
      },
      { withFtsTable: false }
    )
  })
})
