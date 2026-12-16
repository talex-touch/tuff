import { describe, expect, it } from 'vitest'
import type { UpsertFileRecord } from '../../../search-engine/search-index-writer'
import {
  FULL_SCAN_BULK_BATCH_MAX,
  FileProviderFullScanInsertService,
  resolveFullScanPacingMs
} from './file-provider-full-scan-insert-service'

const records: UpsertFileRecord[] = Array.from({ length: 21 }, (_, index) => ({
  path: `/root/${index}.txt`,
  name: `${index}.txt`,
  size: index,
  mtime: new Date(1000),
  ctime: new Date(1000),
  lastIndexedAt: new Date(2000),
  isDir: false,
  type: 'file'
}))

describe('full scan insertion ownership and pacing', () => {
  it('supports up to 500-row bulk transactions and caps oversized batches cleanly', async () => {
    const bulkRecords: UpsertFileRecord[] = Array.from({ length: 520 }, (_, index) => ({
      path: `/root/${index}.txt`,
      name: `${index}.txt`,
      size: index,
      mtime: new Date(1000),
      ctime: new Date(1000),
      lastIndexedAt: new Date(2000),
      isDir: false,
      type: 'file'
    }))
    const chunkSizes: number[] = []
    let clock = 0
    const service = new FileProviderFullScanInsertService<undefined>({
      getBatchSize: () => 800,
      recordBatchDuration: () => undefined,
      waitForIdle: async () => undefined,
      isForegroundSearchActive: () => false,
      persistAndEmitBatch: async (chunk) => {
        if (chunk.length > FULL_SCAN_BULK_BATCH_MAX) {
          throw new Error('worker transaction exceeds bulk slice limit')
        }
        chunkSizes.push(chunk.length)
        clock += 10
        return { insertedCount: chunk.length, workerCpuMicros: 1000 }
      },
      emitProgress: () => undefined,
      sleep: async (duration) => {
        clock += duration
      },
      now: () => clock,
      formatDuration: (duration) => `${duration}ms`,
      logInfo: () => undefined,
      logDebug: () => undefined
    })

    expect(await service.execute('/root', bulkRecords, undefined)).toEqual({ insertedCount: 520 })
    expect(chunkSizes).toEqual([500, 20])
    // Zero artificial 250ms sleep when idle and batches are fast.
    expect(clock).toBe(20)
  })

  it('stops at the committed boundary when cooperative pacing is cancelled', async () => {
    const persisted: string[] = []
    const cancellation = new Error('scan cancelled during backoff')
    const service = new FileProviderFullScanInsertService<undefined>({
      getBatchSize: () => 10,
      recordBatchDuration: () => undefined,
      waitForIdle: async () => undefined,
      isForegroundSearchActive: () => false,
      persistAndEmitBatch: async (chunk) => {
        persisted.push(...chunk.map((record) => record.path))
        return { insertedCount: chunk.length, workerCpuMicros: 1000 }
      },
      emitProgress: () => undefined,
      sleep: async () => {
        throw cancellation
      },
      now: () => 0,
      formatDuration: (duration) => `${duration}ms`,
      logInfo: () => undefined,
      logDebug: () => undefined
    })
    await expect(service.execute('/root', records, undefined)).rejects.toBe(cancellation)
    expect(persisted).toEqual(records.slice(0, 10).map((record) => record.path))
  })

  it('waits outside persistence for idle before beginning any fullscan transaction', async () => {
    const idleEntered = Promise.withResolvers<void>()
    const idleReleased = Promise.withResolvers<void>()
    const persisted: string[] = []
    const service = new FileProviderFullScanInsertService<undefined>({
      getBatchSize: () => 10,
      recordBatchDuration: () => undefined,
      waitForIdle: async () => {
        idleEntered.resolve()
        await idleReleased.promise
      },
      isForegroundSearchActive: () => false,
      persistAndEmitBatch: async (chunk) => {
        persisted.push(...chunk.map((record) => record.path))
        return { insertedCount: chunk.length, workerCpuMicros: 1000 }
      },
      emitProgress: () => undefined,
      sleep: async () => undefined,
      now: () => 0,
      formatDuration: (duration) => `${duration}ms`,
      logInfo: () => undefined,
      logDebug: () => undefined
    })
    const operation = service.execute('/root', records.slice(0, 1), undefined)
    try {
      await idleEntered.promise
      expect(persisted).toEqual([])
      idleReleased.resolve()
      expect(await operation).toEqual({ insertedCount: 1 })
      expect(persisted).toEqual(['/root/0.txt'])
    } finally {
      idleReleased.resolve()
      await operation
    }
  })

  it.each([
    {
      name: 'idle fast bulk transaction runs at full speed (0ms sleep)',
      batchMs: 20,
      fg: false,
      expected: 0
    },
    {
      name: 'idle slow bulk transaction gets a 16ms breather',
      batchMs: 300,
      fg: false,
      expected: 16
    },
    { name: 'foreground search triggers minimum 50ms yield', batchMs: 10, fg: true, expected: 50 },
    {
      name: 'foreground search scales proportionally up to 250ms',
      batchMs: 120,
      fg: true,
      expected: 120
    },
    { name: 'foreground search yield caps at 250ms', batchMs: 1500, fg: true, expected: 250 }
  ])('resolves $name', (row) => {
    expect(resolveFullScanPacingMs(row.batchMs, 1000, row.fg)).toBe(row.expected)
  })
})
