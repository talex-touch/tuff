import { Buffer } from 'node:buffer'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createError, defineEventHandler, getHeader, getRouterParam } from 'h3'
import { ASR_RESULT_CLEANUP_LEASE_KEY, runExpiredAsrResultCleanup } from '../../../utils/asrCleanupSchedule'
import { reconcileExpiredAsrSettlements } from '../../../utils/asrTranscriptionService'
import { readCloudflareBindings } from '../../../utils/cloudflare'
import { holdMaintenanceRun } from '../../../utils/maintenanceLease'
import { finalizeExpiredAccountDeletions } from '../../../utils/privacyDataStore'
import { runTelemetryRetentionMaintenanceIfDue } from '../../../utils/telemetryRetentionMaintenance'

/**
 * Scheduled maintenance endpoint invoked by an internal Worker on its own clock.
 * Fails closed with 404 unless `MAINTENANCE_SECRET` is configured in Cloudflare runtime
 * bindings and matches `x-maintenance-secret` in constant time.
 *
 * Supported Nexus Razor tasks:
 * - `asr`: holds the ASR cleanup lease and reconciles expired ASR settlements.
 * - `retention`: runs lease-guarded telemetry & governance retention rollup + pruning.
 * - `privacy-deletions`: finalizes `deletion_pending` accounts past their recovery window.
 */
const ASR_CRON_HOLD_MS = 10 * 60 * 1000

function secretMatches(expected: string, presented: string): boolean {
  const leftDigest = createHash('sha256').update(Buffer.from(expected, 'utf8')).digest()
  const rightDigest = createHash('sha256').update(Buffer.from(presented, 'utf8')).digest()
  return timingSafeEqual(leftDigest, rightDigest) && expected.length === presented.length
}

export default defineEventHandler(async (event) => {
  const bindings = readCloudflareBindings(event)
  const secret = typeof bindings?.MAINTENANCE_SECRET === 'string' ? bindings.MAINTENANCE_SECRET.trim() : ''
  const presented = getHeader(event, 'x-maintenance-secret')?.trim() || ''
  if (!secret || !presented || !secretMatches(secret, presented))
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })

  const db = bindings?.DB
  if (!db)
    throw createError({ statusCode: 503, statusMessage: 'Database not available' })

  const task = (getRouterParam(event, 'task') ?? event.context.params?.task ?? '').trim()
  const startedAt = Date.now()
  switch (task) {
    case 'asr': {
      await holdMaintenanceRun(db, ASR_RESULT_CLEANUP_LEASE_KEY, new Date(startedAt), ASR_CRON_HOLD_MS)
      const result = await runExpiredAsrResultCleanup(event, () => reconcileExpiredAsrSettlements(event))
      return { task, durationMs: Date.now() - startedAt, result }
    }
    case 'retention':
      return { task, durationMs: Date.now() - startedAt, result: await runTelemetryRetentionMaintenanceIfDue(db) }
    case 'privacy-deletions': {
      const result = await finalizeExpiredAccountDeletions(event)
      if (result.failed > 0) {
        throw createError({
          statusCode: 500,
          statusMessage: 'Account deletion finalization incomplete',
          data: { task, durationMs: Date.now() - startedAt, result },
        })
      }
      return { task, durationMs: Date.now() - startedAt, result }
    }
    default:
      throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  }
})
