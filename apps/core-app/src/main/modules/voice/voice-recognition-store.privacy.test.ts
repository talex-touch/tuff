import { createClient, type Client } from '@libsql/client'
import { resolveVoiceHistoryRetentionMs } from '@talex-touch/utils/common/storage/entity/app-settings'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdir, mkdtemp, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'

vi.setConfig({ testTimeout: 20_000, hookTimeout: 60_000 })

const aux = vi.hoisted(() => ({
  resolution: null as { db: unknown; isAux: boolean } | null,
  recordingsDir: '',
  appSettings: {
    voiceInput: { enabled: false, historyRetention: '7d' },
    betaFeatures: { voiceDictation: false, voiceQuickEdit: false },
    dev: { advancedSettings: false }
  } as Record<string, unknown>
}))

vi.mock('../../db/db-write', () => ({
  resolveCurrentAuxDb: () => aux.resolution,
  scheduleAuxWrite: async (_label: string, op: (db: unknown) => Promise<unknown>) => {
    if (!aux.resolution) throw new Error('the aux database has not been initialised')
    return await op(aux.resolution.db)
  }
}))

vi.mock('../../db/runtime-flags', () => ({
  getStartupDegradeWindowRemainingMs: () => 0,
  isInStartupDegradeWindow: () => false
}))

vi.mock('../../service/temp-file.service', () => ({
  tempFileService: {
    getNamespaceConfig: vi.fn(() => ({ namespace: 'voice/recordings' })),
    registerNamespace: vi.fn(),
    resolveNamespaceDir: vi.fn(() => aux.recordingsDir),
    createFile: vi.fn(
      async ({ prefix, ext, buffer }: { prefix?: string; ext?: string; buffer?: Buffer }) => {
        await mkdir(aux.recordingsDir, { recursive: true })
        const filePath = join(
          aux.recordingsDir,
          `${prefix ?? 'voice'}-${Date.now()}-${Math.random().toString(16).slice(2)}.${ext ?? 'wav'}`
        )
        const bytes = buffer ?? Buffer.alloc(0)
        await writeFile(filePath, bytes)
        return { url: `tfile://${filePath}`, path: filePath, sizeBytes: bytes.byteLength }
      }
    ),
    deleteFileFromNamespaces: vi.fn(async (filePath: string) => {
      try {
        await unlink(filePath)
        return true
      } catch {
        return false
      }
    })
  }
}))

import { createPrivacyDataOwnerRegistry, privacyOwnerCompletedDelete } from '../privacy/data-owner'
import { createVoiceInsightsPrivacyOwner } from '../privacy/owners/voice-insights-privacy-owner'
import { createPrivacyLifecycleService } from '../privacy/privacy-lifecycle-service'
import { createPrivacyRetentionCoordinator } from '../privacy/retention-coordinator'
import {
  DEFAULT_PRIVACY_RETENTION_POLICY,
  PRIVACY_RETENTION_DAY_MS
} from '../privacy/retention-policy'
import { StartupLazyGuard, type StartupLazyAppSettingsLike } from '../startup-lazy-guard'
import { VoiceRecognitionStore } from './voice-recognition-store'

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)
const NOW_MS = Date.UTC(2026, 6, 31, 12, 0, 0)

let directory: string
let client: Client

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tuff-voice-privacy-retention-'))
  aux.recordingsDir = join(directory, 'recordings')
  await mkdir(aux.recordingsDir, { recursive: true })
  client = createClient({ url: `file:${join(directory, 'aux.db')}` })
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS })
  aux.resolution = { db: drizzle(client, { schema }), isAux: true }
})

beforeEach(async () => {
  await client.execute('DELETE FROM voice_recognition_records')
  await rm(aux.recordingsDir, { recursive: true, force: true })
  await mkdir(aux.recordingsDir, { recursive: true })
  aux.appSettings = {
    voiceInput: { enabled: false, historyRetention: '7d' },
    betaFeatures: { voiceDictation: false, voiceQuickEdit: false },
    dev: { advancedSettings: false }
  }
})

afterAll(async () => {
  client?.close()
  await rm(directory, { recursive: true, force: true })
})

describe('Application-level PrivacyLifecycle voice history retention when voice is disabled', () => {
  it('purges expired transcripts and retained WAV files under historyRetention 7d while keeping StartupLazyGuard at 0 violations', async () => {
    const store = new VoiceRecognitionStore()
    const sevenDaysMs = 7 * PRIVACY_RETENTION_DAY_MS
    const cutoffMs = NOW_MS - sevenDaysMs

    // Seed historical records recorded before the user disabled voice dictation.
    await store.record({
      id: 'rec-expired-1',
      capturedAt: cutoffMs - 2 * PRIVACY_RETENTION_DAY_MS,
      source: 'dictate',
      status: 'success',
      audio: Buffer.alloc(640, 1),
      audioFormat: 'pcm',
      text: 'expired dictation transcript'
    })
    await store.record({
      id: 'rec-expired-2',
      capturedAt: cutoffMs - 1,
      source: 'ask',
      status: 'failed',
      audio: Buffer.alloc(640, 2),
      audioFormat: 'pcm',
      errorCode: 'VOICE_ASR_PROVIDER_FAILED'
    })
    await store.record({
      id: 'rec-boundary',
      capturedAt: cutoffMs,
      source: 'dictate',
      status: 'success',
      audio: Buffer.alloc(640, 3),
      audioFormat: 'pcm',
      text: 'exact boundary record'
    })
    await store.record({
      id: 'rec-unexpired',
      capturedAt: NOW_MS - PRIVACY_RETENTION_DAY_MS,
      source: 'dictate',
      status: 'success',
      audio: Buffer.alloc(640, 4),
      audioFormat: 'pcm',
      text: 'fresh unexpired record'
    })

    const expiredAudio1 = (await store.getStoredRow('rec-expired-1'))!.audioPath!
    const expiredAudio2 = (await store.getStoredRow('rec-expired-2'))!.audioPath!
    const boundaryAudio = (await store.getStoredRow('rec-boundary'))!.audioPath!
    const unexpiredAudio = (await store.getStoredRow('rec-unexpired'))!.audioPath!

    const agedOrphan = join(aux.recordingsDir, 'orphan-disabled-voice.wav')
    await writeFile(agedOrphan, Buffer.from('stale-orphan-audio'))
    const orphanDate = new Date(NOW_MS - 10 * 60_000)
    await utimes(agedOrphan, orphanDate, orphanDate)

    const voiceOwner = createVoiceInsightsPrivacyOwner(
      {
        getInsights: async () => ({ sessionCount: 4 }),
        clearInsights: async () => undefined
      },
      store,
      {
        resolveHistoryRetentionMs: () =>
          resolveVoiceHistoryRetentionMs(
            (aux.appSettings.voiceInput as { historyRetention?: unknown } | undefined)
              ?.historyRetention
          ),
        isStartupDegradeWindowActive: () => false
      }
    )

    const reportError = vi.fn()
    const service = createPrivacyLifecycleService({
      ownerRegistry: createPrivacyDataOwnerRegistry([voiceOwner]),
      policyStore: {
        load: async () => DEFAULT_PRIVACY_RETENTION_POLICY,
        save: async () => DEFAULT_PRIVACY_RETENTION_POLICY
      },
      exporter: {
        exportCategories: vi.fn(async () => ({
          format: 'talex.touch.privacy-export/v1' as const,
          categories: [] as const,
          cancelled: false,
          itemCount: 0,
          byteCount: 0,
          reportId: 'report_export_voice_001'
        }))
      },
      disclosure: { getProviders: async () => [] },
      secrets: {
        backupPreview: vi.fn(async () => ({
          ok: true as const,
          data: { portableEntryCount: 0, available: false }
        })),
        backupWrite: vi.fn(async () => ({
          ok: true as const,
          data: {
            format: 'talex.touch.secret-backup' as const,
            version: 1 as const,
            cancelled: true
          }
        })),
        restorePreview: vi.fn(async () => ({
          ok: false as const,
          code: 'PRIVACY_OPERATION_CANCELLED' as const,
          retryable: false,
          cancelled: true
        })),
        restoreApply: vi.fn(async () => ({
          ok: true as const,
          data: { importedCount: 0, overwrittenCount: 0, skippedCount: 0 }
        })),
        destroy: vi.fn(async () => undefined)
      },
      orchestratorRuns: {
        previewDelete: vi.fn(async () => ({ disposition: 'not-found' as const, eventCount: 0 })),
        delete: vi.fn(async () => ({ disposition: 'not-found' as const, deletedEventCount: 0 })),
        previewRetention: vi.fn(async () => ({
          ok: true as const,
          code: 'PRIVACY_OWNER_COMPLETED' as const,
          retryable: false,
          category: 'intelligence-context' as const,
          eligibleItemCount: 0,
          eligibleByteCount: 0,
          protectedItemCount: 0,
          bounded: false
        })),
        applyRetention: vi.fn(async () => privacyOwnerCompletedDelete('intelligence-context'))
      },
      reportError,
      now: () => NOW_MS
    })

    const registeredTasks = new Map<string, () => void | Promise<void>>()
    const coordinator = createPrivacyRetentionCoordinator({
      polling: {
        register: (id, callback) => {
          registeredTasks.set(id, callback)
        },
        unregister: (id) => {
          registeredTasks.delete(id)
        }
      },
      service: {
        runScheduledCleanup: service.runScheduledCleanup,
        runCleanup: service.runCleanup,
        updatePolicy: service.updatePolicy,
        destroy: service.destroy
      }
    })

    await coordinator.initializeAfterStorageReady()
    try {
      // Only application-level privacy maintenance is registered; disabled voice registers nothing.
      expect([...registeredTasks.keys()]).toEqual(['privacy.retention.cleanup'])
      const guardReport = new StartupLazyGuard().auditAfterBootstrap(
        { appSettings: aux.appSettings as StartupLazyAppSettingsLike },
        { isPollingTaskRegistered: (taskId) => registeredTasks.has(taskId) }
      )
      expect(guardReport.passed).toBe(true)
      expect(guardReport.violations).toEqual([])
      expect(guardReport.disabledFeatures).toContain('voiceDictation')

      // Trigger application-level scheduled retention cleanup while voice remains disabled.
      await registeredTasks.get('privacy.retention.cleanup')!()

      const surviving = await store.list()
      expect(surviving.map((row) => row.id).sort()).toEqual(['rec-boundary', 'rec-unexpired'])
      await expect(stat(expiredAudio1)).rejects.toThrow()
      await expect(stat(expiredAudio2)).rejects.toThrow()
      await expect(stat(agedOrphan)).rejects.toThrow()
      await expect(stat(boundaryAudio)).resolves.toBeDefined()
      await expect(stat(unexpiredAudio)).resolves.toBeDefined()
      expect(reportError).not.toHaveBeenCalled()
    } finally {
      await coordinator.shutdown()
    }
    expect(registeredTasks.size).toBe(0)
  })
})
