import { defineTask } from 'nitropack/runtime'
import { runTelemetryRetentionMaintenanceIfDue } from '../../utils/telemetryRetentionMaintenance'

/**
 * Scheduled Cloudflare Workers Cron Task (`11 *\/6 * * *`):
 * Replaces the legacy external `tuff-nexus-maintenance` Worker HTTP hop for retention rollup & pruning.
 */
export default defineTask<Record<string, unknown>>({
  meta: {
    name: 'maintenance:retention',
    description: 'Run lease-guarded telemetry & governance retention rollup and pruning every 6 hours.',
  },
  async run({ context }) {
    const env = ((context as Record<string, unknown> | undefined)?.cloudflare as { env?: TuffCloudflareBindings } | undefined)?.env
      ?? (globalThis as { __env__?: TuffCloudflareBindings }).__env__

    const db = env?.DB
    if (!db) {
      return { result: { ok: false, skipped: 'db-unavailable' } }
    }

    const startedAt = Date.now()
    try {
      const maintenance = await runTelemetryRetentionMaintenanceIfDue(db)
      return {
        result: {
          ok: true,
          task: 'retention',
          durationMs: Date.now() - startedAt,
          maintenance,
        },
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[maintenance:retention] Scheduled task failed:', error)
      return {
        result: {
          ok: false,
          task: 'retention',
          durationMs: Date.now() - startedAt,
          error: message,
        },
      }
    }
  },
})
