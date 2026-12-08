import { resolveVoiceHistoryRetentionMs } from '@talex-touch/utils/common/storage/entity/app-settings'
import { describe, expect, it, vi } from 'vitest'
import { normalizePrivacyOwnerDeleteResult } from './data-owner'
import {
  createVoiceInsightsPrivacyOwner,
  type VoiceInsightsPrivacyStore,
  type VoiceRecognitionPrivacyStore
} from './owners/voice-insights-privacy-owner'
import { DEFAULT_PRIVACY_RETENTION_POLICY, PRIVACY_RETENTION_DAY_MS } from './retention-policy'

const NOW_MS = Date.UTC(2026, 6, 31, 12, 0, 0)

function createInsightsStore(): VoiceInsightsPrivacyStore {
  return {
    getInsights: vi.fn(async () => ({ sessionCount: 2 })),
    clearInsights: vi.fn(async () => undefined)
  }
}

describe('voiceInsightsPrivacyOwner retention', () => {
  it('purges expired recognition records and audio using configured historyRetention window', async () => {
    const purgeExpired = vi.fn(async () => ({
      deletedRecords: 3,
      deletedFiles: 4,
      deletedBytes: 8_192
    }))
    const recordsStore: VoiceRecognitionPrivacyStore = {
      list: vi.fn(async () => []),
      clear: vi.fn(async () => undefined),
      purgeExpired
    }
    const owner = createVoiceInsightsPrivacyOwner(createInsightsStore(), recordsStore, {
      resolveHistoryRetentionMs: () => resolveVoiceHistoryRetentionMs('7d')
    })

    const signal = new AbortController().signal
    const [rawResult] = await owner.applyRetention(DEFAULT_PRIVACY_RETENTION_POLICY, NOW_MS, signal)
    const result = normalizePrivacyOwnerDeleteResult(rawResult, 'voice-insights')

    expect(purgeExpired).toHaveBeenCalledWith(7 * PRIVACY_RETENTION_DAY_MS, NOW_MS, signal)
    expect(result).toEqual({
      ok: true,
      code: 'PRIVACY_OWNER_COMPLETED',
      retryable: false,
      category: 'voice-insights',
      deletedItemCount: 4,
      deletedByteCount: 8_192,
      failedItemCount: 0,
      protectedItemCount: 0,
      batches: 1,
      partial: false,
      cancelled: false
    })
  })

  it('defaults to 30d retention when resolveHistoryRetentionMs is omitted', async () => {
    const purgeExpired = vi.fn(async () => ({
      deletedRecords: 1,
      deletedFiles: 1,
      deletedBytes: 1_024
    }))
    const owner = createVoiceInsightsPrivacyOwner(createInsightsStore(), {
      list: vi.fn(async () => []),
      clear: vi.fn(async () => undefined),
      purgeExpired
    })

    const signal = new AbortController().signal
    const [rawResult] = await owner.applyRetention(DEFAULT_PRIVACY_RETENTION_POLICY, NOW_MS, signal)
    const result = normalizePrivacyOwnerDeleteResult(rawResult, 'voice-insights')

    expect(purgeExpired).toHaveBeenCalledWith(30 * PRIVACY_RETENTION_DAY_MS, NOW_MS, signal)
    expect(result.ok).toBe(true)
    expect(result.deletedItemCount).toBe(1)
    expect(result.deletedByteCount).toBe(1_024)
  })

  it('returns PRIVACY_OWNER_DISABLED without calling purgeExpired when historyRetention is off', async () => {
    const purgeExpired = vi.fn(async () => ({
      deletedRecords: 0,
      deletedFiles: 0,
      deletedBytes: 0
    }))
    const owner = createVoiceInsightsPrivacyOwner(
      createInsightsStore(),
      {
        list: vi.fn(async () => []),
        clear: vi.fn(async () => undefined),
        purgeExpired
      },
      {
        resolveHistoryRetentionMs: () => resolveVoiceHistoryRetentionMs('off')
      }
    )

    const [rawResult] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      new AbortController().signal
    )
    const result = normalizePrivacyOwnerDeleteResult(rawResult, 'voice-insights')

    expect(purgeExpired).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      ok: true,
      code: 'PRIVACY_OWNER_DISABLED',
      deletedItemCount: 0,
      deletedByteCount: 0,
      batches: 0,
      partial: false,
      cancelled: false
    })
  })

  it('skips scheduled retention writes cleanly during the startup degrade window', async () => {
    const purgeExpired = vi.fn(async () => ({
      deletedRecords: 2,
      deletedFiles: 2,
      deletedBytes: 2_048
    }))
    let degradeActive = true
    const owner = createVoiceInsightsPrivacyOwner(
      createInsightsStore(),
      {
        list: vi.fn(async () => []),
        clear: vi.fn(async () => undefined),
        purgeExpired
      },
      {
        resolveHistoryRetentionMs: () => resolveVoiceHistoryRetentionMs('7d'),
        isStartupDegradeWindowActive: () => degradeActive
      }
    )

    const signal = new AbortController().signal
    const [skippedRaw] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      signal
    )
    const skipped = normalizePrivacyOwnerDeleteResult(skippedRaw, 'voice-insights')
    expect(skipped).toMatchObject({
      ok: true,
      code: 'PRIVACY_OWNER_COMPLETED',
      deletedItemCount: 0,
      batches: 0,
      partial: false
    })
    expect(purgeExpired).not.toHaveBeenCalled()

    degradeActive = false
    const [ranRaw] = await owner.applyRetention(DEFAULT_PRIVACY_RETENTION_POLICY, NOW_MS, signal)
    const ran = normalizePrivacyOwnerDeleteResult(ranRaw, 'voice-insights')
    expect(purgeExpired).toHaveBeenCalledOnce()
    expect(ran).toMatchObject({
      ok: true,
      code: 'PRIVACY_OWNER_COMPLETED',
      deletedItemCount: 2,
      deletedByteCount: 2_048,
      batches: 1
    })
  })

  it('reports cancellation and database failures without leaking thrown errors', async () => {
    const purgeExpired = vi.fn(async () => {
      throw new Error('CANARY_AUX_DB_LOCKED')
    })
    const owner = createVoiceInsightsPrivacyOwner(
      createInsightsStore(),
      {
        list: vi.fn(async () => []),
        clear: vi.fn(async () => undefined),
        purgeExpired
      },
      {
        resolveHistoryRetentionMs: () => resolveVoiceHistoryRetentionMs('7d')
      }
    )

    const aborted = new AbortController()
    aborted.abort(new Error('shutdown'))
    const [cancelledRaw] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      aborted.signal
    )
    const cancelled = normalizePrivacyOwnerDeleteResult(cancelledRaw, 'voice-insights')
    expect(cancelled).toMatchObject({
      ok: false,
      code: 'PRIVACY_OWNER_CANCELLED',
      cancelled: true,
      partial: false
    })
    expect(purgeExpired).not.toHaveBeenCalled()

    const [failedRaw] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      new AbortController().signal
    )
    const failed = normalizePrivacyOwnerDeleteResult(failedRaw, 'voice-insights')
    expect(failed).toMatchObject({
      ok: false,
      code: 'PRIVACY_OWNER_DATABASE_FAILED',
      retryable: true,
      failedItemCount: 1,
      cancelled: false
    })
  })

  it('treats already-absent expired WAVs as clean completion and reports stubborn WAV unlink failures as partial retryable resource failures', async () => {
    const purgeExpired = vi
      .fn()
      .mockResolvedValueOnce({
        deletedRecords: 1,
        deletedFiles: 0,
        deletedBytes: 0,
        failedAudioFiles: 0
      })
      .mockResolvedValueOnce({
        deletedRecords: 2,
        deletedFiles: 1,
        deletedBytes: 1_024,
        failedAudioFiles: 1
      })
    const owner = createVoiceInsightsPrivacyOwner(
      createInsightsStore(),
      {
        list: vi.fn(async () => []),
        clear: vi.fn(async () => undefined),
        purgeExpired
      },
      {
        resolveHistoryRetentionMs: () => resolveVoiceHistoryRetentionMs('7d')
      }
    )

    const [absentRaw] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      new AbortController().signal
    )
    const absent = normalizePrivacyOwnerDeleteResult(absentRaw, 'voice-insights')
    expect(absent).toEqual({
      ok: true,
      code: 'PRIVACY_OWNER_COMPLETED',
      retryable: false,
      category: 'voice-insights',
      deletedItemCount: 1,
      deletedByteCount: 0,
      failedItemCount: 0,
      protectedItemCount: 0,
      batches: 1,
      partial: false,
      cancelled: false
    })

    const [stubbornRaw] = await owner.applyRetention(
      DEFAULT_PRIVACY_RETENTION_POLICY,
      NOW_MS,
      new AbortController().signal
    )
    const stubborn = normalizePrivacyOwnerDeleteResult(stubbornRaw, 'voice-insights')
    expect(stubborn).toEqual({
      ok: false,
      code: 'PRIVACY_OWNER_RESOURCE_DELETE_FAILED',
      retryable: true,
      category: 'voice-insights',
      deletedItemCount: 2,
      deletedByteCount: 1_024,
      failedItemCount: 1,
      protectedItemCount: 0,
      batches: 1,
      partial: true,
      cancelled: false
    })
  })
})
