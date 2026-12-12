import type { H3Event } from 'h3'
import { defineTask } from 'nitropack/runtime'
import { finalizeExpiredAccountDeletions } from '../../utils/privacyDataStore'

/**
 * Scheduled Cloudflare Workers Cron Task (`37 4 * * *`):
 * Replaces the legacy external `tuff-nexus-maintenance` Worker HTTP hop for scheduled account deletions.
 */
export default defineTask<Record<string, unknown>>({
  meta: {
    name: 'maintenance:privacy-deletions',
    description: 'Finalize deletion_pending accounts past their recovery window daily at 04:37 UTC.',
  },
  async run({ context }) {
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
    const summary = await finalizeExpiredAccountDeletions(syntheticEvent)
    if (summary.failed > 0) {
      throw new Error(`Account deletion finalization incomplete: ${summary.failed} failed`)
    }
    return {
      result: {
        ok: true,
        task: 'privacy-deletions',
        durationMs: Date.now() - startedAt,
        summary,
      },
    }
  },
})
