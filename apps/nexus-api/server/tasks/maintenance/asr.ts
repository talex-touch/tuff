import type { H3Event } from 'h3'
import { defineTask } from 'nitropack/runtime'
import { ASR_RESULT_CLEANUP_LEASE_KEY, runExpiredAsrResultCleanup } from '../../utils/asrCleanupSchedule'
import { reconcileExpiredAsrSettlements } from '../../utils/asrTranscriptionService'
import { holdMaintenanceRun } from '../../utils/maintenanceLease'

const ASR_CRON_HOLD_MS = 10 * 60 * 1000

/**
 * Scheduled Cloudflare Workers Cron Task (`*\/5 * * * *`):
 * Replaces the legacy external `tuff-nexus-maintenance` Worker HTTP hop for ASR cleanup.
 */
export default defineTask<Record<string, unknown>>({
  meta: {
    name: 'maintenance:asr',
    description: 'Clean up expired ASR results and reconcile expired ASR settlements every 5 minutes.',
  },
  async run({ context }) {
    const env = ((context as Record<string, unknown> | undefined)?.cloudflare as { env?: TuffCloudflareBindings } | undefined)?.env
      ?? (globalThis as { __env__?: TuffCloudflareBindings }).__env__

    const db = env?.DB
    if (!db) {
      return { result: { ok: false, skipped: 'db-unavailable' } }
    }

    const syntheticEvent = {
      context: {
        cloudflare: env ? { env } : undefined,
      },
      node: {
        req: { headers: {} },
        res: {},
      },
    } as unknown as H3Event

    const startedAt = Date.now()
    try {
      await holdMaintenanceRun(db, ASR_RESULT_CLEANUP_LEASE_KEY, new Date(startedAt), ASR_CRON_HOLD_MS)
      const cleanup = await runExpiredAsrResultCleanup(syntheticEvent, () => reconcileExpiredAsrSettlements(syntheticEvent))
      return {
        result: {
          ok: true,
          task: 'asr',
          durationMs: Date.now() - startedAt,
          cleanup,
        },
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[maintenance:asr] Scheduled task failed:', error)
      return {
        result: {
          ok: false,
          task: 'asr',
          durationMs: Date.now() - startedAt,
          error: message,
        },
      }
    }
  },
})
