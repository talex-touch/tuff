import { resolveVoiceHistoryRetentionMs } from '@talex-touch/utils/common/storage/entity/app-settings'
import type {
  PrivacyDataOwner,
  PrivacyOwnerDeleteRequest,
  PrivacyOwnerDeleteResult,
  PrivacyOwnerExportRequest
} from '../data-owner'
import {
  definePrivacyDataOwner,
  privacyOwnerCompletedDelete,
  privacyOwnerCompletedExport
} from '../data-owner'
import type { PrivacyOwnerExportWriter } from '../data-owner'

export interface VoiceInsightsPrivacySnapshot {
  readonly sessionCount: number
}

export interface VoiceInsightsPrivacyStore {
  getInsights: (now?: number) => Promise<VoiceInsightsPrivacySnapshot>
  clearInsights: (now?: number) => Promise<void>
}

export interface VoiceRecognitionPrivacyRecord {
  readonly audioBytes?: number
}

export interface VoiceRecognitionRetentionPurgeResult {
  readonly deletedRecords: number
  readonly deletedFiles: number
  readonly deletedBytes?: number
  readonly failedAudioFiles?: number
}

export interface VoiceRecognitionPrivacyStore {
  list: (limit?: number) => Promise<readonly VoiceRecognitionPrivacyRecord[]>
  clear: () => Promise<void>
  purgeExpired?: (
    retentionMs: number | null,
    nowMs?: number,
    signal?: AbortSignal
  ) => Promise<VoiceRecognitionRetentionPurgeResult>
}

export interface VoiceInsightsPrivacyOwnerOptions {
  /**
   * Resolves the user's configured voice recognition history retention window in milliseconds,
   * or `null` when history retention is configured as `'off'`. Defaults to the shared 30-day
   * retention window.
   */
  readonly resolveHistoryRetentionMs?: () => number | null
  /**
   * Startup write-storm gate (R4): while true during scheduled retention maintenance, skips
   * aux DB writes without reporting a failure; the next scheduled run covers it. Production wires
   * `isInStartupDegradeWindow`; defaults to never active.
   */
  readonly isStartupDegradeWindowActive?: () => boolean
}

const CATEGORY = 'voice-insights' as const

function emptyInspect() {
  return {
    ok: true as const,
    code: 'PRIVACY_OWNER_COMPLETED' as const,
    retryable: false,
    category: CATEGORY,
    itemCount: 0,
    byteCount: 0,
    retentionMs: null
  }
}

function emptyPreview() {
  return {
    ok: true as const,
    code: 'PRIVACY_OWNER_COMPLETED' as const,
    retryable: false,
    category: CATEGORY,
    eligibleItemCount: 0,
    eligibleByteCount: 0,
    protectedItemCount: 0,
    bounded: false
  }
}

function disabledRetentionDelete(): PrivacyOwnerDeleteResult {
  return Object.freeze({
    ...privacyOwnerCompletedDelete(CATEGORY),
    ok: true as const,
    code: 'PRIVACY_OWNER_DISABLED' as const,
    retryable: false
  })
}

function cancelledRetentionDelete(values?: {
  deletedItemCount?: number
  deletedByteCount?: number
  failedItemCount?: number
  batches?: number
}): PrivacyOwnerDeleteResult {
  const deletedItemCount = values?.deletedItemCount ?? 0
  const deletedByteCount = values?.deletedByteCount ?? 0
  const failedItemCount = values?.failedItemCount ?? 0
  const batches = values?.batches ?? 0
  return Object.freeze({
    ...privacyOwnerCompletedDelete(CATEGORY, {
      deletedItemCount,
      deletedByteCount,
      failedItemCount,
      batches,
      partial: deletedItemCount > 0 || deletedByteCount > 0 || batches > 0,
      cancelled: true
    }),
    ok: false as const,
    code: 'PRIVACY_OWNER_CANCELLED' as const,
    retryable: false
  })
}

function defaultResolveHistoryRetentionMs(): number | null {
  return resolveVoiceHistoryRetentionMs(undefined)
}

/** Privacy lifecycle for local voice aggregates and optional detailed recognition records. */
export function createVoiceInsightsPrivacyOwner(
  store: VoiceInsightsPrivacyStore,
  recordsStore?: VoiceRecognitionPrivacyStore,
  options: VoiceInsightsPrivacyOwnerOptions = {}
): PrivacyDataOwner {
  const resolveHistoryRetentionMs =
    options.resolveHistoryRetentionMs ?? defaultResolveHistoryRetentionMs
  const isStartupDegradeWindowActive = options.isStartupDegradeWindowActive ?? (() => false)

  return definePrivacyDataOwner({
    categories: [CATEGORY],
    inspect: async (request) => {
      if (request.category !== CATEGORY) return emptyInspect()
      const insights = await store.getInsights(request.nowMs)
      return {
        ...emptyInspect(),
        itemCount: insights.sessionCount > 0 ? 1 : 0,
        byteCount: 0
      }
    },
    previewDelete: async (request) => {
      if (request.category !== CATEGORY) return emptyPreview()
      const insights = await store.getInsights(request.nowMs)
      return {
        ...emptyPreview(),
        eligibleItemCount: insights.sessionCount > 0 ? 1 : 0
      }
    },
    delete: async (request: PrivacyOwnerDeleteRequest) => {
      if (request.category !== CATEGORY || request.mode !== 'manual-delete') {
        return {
          ...privacyOwnerCompletedDelete(CATEGORY),
          ok: false as const,
          code: 'PRIVACY_OWNER_INVALID_REQUEST' as const,
          retryable: false
        }
      }
      const insights = await store.getInsights(request.nowMs)
      const records = recordsStore ? await recordsStore.list() : []
      await store.clearInsights(request.nowMs)
      await recordsStore?.clear()
      return privacyOwnerCompletedDelete(CATEGORY, {
        deletedItemCount: (insights.sessionCount > 0 ? 1 : 0) + records.length,
        deletedByteCount: records.reduce((sum, record) => sum + (record.audioBytes ?? 0), 0),
        batches: recordsStore ? 2 : 1
      })
    },
    export: async (request: PrivacyOwnerExportRequest, writer: PrivacyOwnerExportWriter) => {
      if (request.category !== CATEGORY) {
        return {
          ...privacyOwnerCompletedExport(CATEGORY),
          ok: false as const,
          code: 'PRIVACY_OWNER_INVALID_REQUEST' as const,
          retryable: false
        }
      }
      const insights = await store.getInsights(request.nowMs)
      if (insights.sessionCount === 0) return privacyOwnerCompletedExport(CATEGORY)
      const result = await writer.write({ kind: 'voice-insights-aggregate', insights })
      return privacyOwnerCompletedExport(CATEGORY, {
        exportedItemCount: 1,
        exportedByteCount: result.byteCount
      })
    },
    applyRetention: async (_policy, nowMs, signal) => {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
        return [
          Object.freeze({
            ...privacyOwnerCompletedDelete(CATEGORY),
            ok: false as const,
            code: 'PRIVACY_OWNER_INVALID_REQUEST' as const,
            retryable: false
          })
        ]
      }
      if (signal.aborted) {
        return [cancelledRetentionDelete()]
      }
      if (isStartupDegradeWindowActive()) {
        return [privacyOwnerCompletedDelete(CATEGORY)]
      }
      if (!recordsStore?.purgeExpired) {
        return [privacyOwnerCompletedDelete(CATEGORY)]
      }

      try {
        const retentionMs = resolveHistoryRetentionMs()
        if (retentionMs === null || !Number.isFinite(retentionMs) || retentionMs <= 0) {
          return [disabledRetentionDelete()]
        }
        const result = await recordsStore.purgeExpired(retentionMs, nowMs, signal)
        const deletedItemCount = Math.max(result.deletedRecords, result.deletedFiles)
        const deletedByteCount = result.deletedBytes ?? 0
        const failedItemCount =
          typeof result.failedAudioFiles === 'number' &&
          Number.isFinite(result.failedAudioFiles) &&
          result.failedAudioFiles > 0
            ? Math.floor(result.failedAudioFiles)
            : 0
        const batches = result.deletedRecords > 0 || result.deletedFiles > 0 ? 1 : 0
        if (signal.aborted) {
          return [
            cancelledRetentionDelete({
              deletedItemCount,
              deletedByteCount,
              failedItemCount,
              batches
            })
          ]
        }
        if (failedItemCount > 0) {
          return [
            Object.freeze({
              ...privacyOwnerCompletedDelete(CATEGORY, {
                deletedItemCount,
                deletedByteCount,
                failedItemCount,
                batches,
                partial: deletedItemCount > 0 || deletedByteCount > 0 || batches > 0
              }),
              ok: false as const,
              code: 'PRIVACY_OWNER_RESOURCE_DELETE_FAILED' as const,
              retryable: true
            })
          ]
        }
        return [
          privacyOwnerCompletedDelete(CATEGORY, {
            deletedItemCount,
            deletedByteCount,
            batches
          })
        ]
      } catch {
        if (signal.aborted) {
          return [cancelledRetentionDelete()]
        }
        return [
          Object.freeze({
            ...privacyOwnerCompletedDelete(CATEGORY, { failedItemCount: 1 }),
            ok: false as const,
            code: 'PRIVACY_OWNER_DATABASE_FAILED' as const,
            retryable: true
          })
        ]
      }
    }
  })
}
