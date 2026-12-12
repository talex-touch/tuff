import type { H3Event } from 'h3'
import { defineTask } from 'nitropack/runtime'
import { claimMaintenanceRun } from '../../utils/maintenanceLease'
import { finalizeExpiredAccountDeletions } from '../../utils/privacyDataStore'

const PRIVACY_DELETIONS_LEASE_KEY = 'privacy_account_deletions'
const PRIVACY_DELETIONS_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * Scheduled Cloudflare Workers Cron Task (dispatched from the single `*\/5 * * * *` trigger):
 * Self-gates via a 24-hour D1 maintenance lease so account deletion finalization runs daily
 * without consuming an extra Cloudflare Cron Trigger slot.
 */
export default defineTask<Record<string, unknown>>({
  meta: {
    name: 'maintenance:privacy-deletions',
    description: 'Finalize deletion_pending accounts past their recovery window on a lease-guarded daily cadence.',
  },
  async run({ context, payload }) {
    const env = ((context as Record<string, unknown> | undefined)?.cloudflare as { env?: TuffCloudflareBindings } | undefined)?.env
      ?? (globalThis as { __env__?: TuffCloudflareBindings }).__env__

    if (!env?.DB) {
      return { result: { ok: false, skipped: 'db-unavailable' } }
    }

    const syntheticEvent = {
      context: {
        cloudflare: { env },
      },
      node: {
        req: { headers: {} },
        res: {},
      },
    } as unknown as H3Event

    const startedAt = Date.now()
    const force = Boolean((payload as Record<string, unknown> | undefined)?.force === true)

    try {
      if (!force) {
        const claim = await claimMaintenanceRun(
          env.DB,
          PRIVACY_DELETIONS_LEASE_KEY,
          new Date(startedAt),
          PRIVACY_DELETIONS_INTERVAL_MS,
        )
        if (!claim.claimed) {
          return {
            result: {
              ok: true,
              task: 'privacy-deletions',
              skipped: 'not-due',
              nextRunAt: claim.nextRunAt,
            },
          }
        }
      }

      const summary = await finalizeExpiredAccountDeletions(syntheticEvent)
      if (summary.failed > 0) {
        const message = `Account deletion finalization incomplete: ${summary.failed} failed`
        console.error(`[maintenance:privacy-deletions] ${message}`, summary)
        return {
          result: {
            ok: false,
            task: 'privacy-deletions',
            durationMs: Date.now() - startedAt,
            summary,
            error: message,
          },
        }
      }
      return {
        result: {
          ok: true,
          task: 'privacy-deletions',
          durationMs: Date.now() - startedAt,
          summary,
        },
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[maintenance:privacy-deletions] Scheduled task failed:', error)
      return {
        result: {
          ok: false,
          task: 'privacy-deletions',
          durationMs: Date.now() - startedAt,
          error: message,
        },
      }
    }
  },
})
