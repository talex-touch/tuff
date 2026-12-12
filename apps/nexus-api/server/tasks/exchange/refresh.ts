import type { H3Event } from 'h3'
import { defineTask } from 'nitropack/runtime'
import { refreshUsdRates } from '../../utils/exchangeRateService'

/**
 * Scheduled Cloudflare Workers Cron Task (dispatched from the single `*\/5 * * * *` trigger):
 * Refreshes the USD exchange rate snapshot into D1 + KV (`TUFF_INTELLIGENCE_RUNTIME`)
 * whenever the 8-hour TTL expires (or when invoked with `{ force: true }`).
 */
export default defineTask<Record<string, unknown>>({
  meta: {
    name: 'exchange:refresh',
    description: 'Refresh USD exchange rates when the 8-hour TTL expires into D1 and KV cache.',
  },
  async run({ context, payload }) {
    const env = ((context as Record<string, unknown> | undefined)?.cloudflare as { env?: TuffCloudflareBindings } | undefined)?.env
      ?? (globalThis as { __env__?: TuffCloudflareBindings }).__env__

    const syntheticEvent = {
      context: {
        cloudflare: env ? { env } : undefined,
      },
      node: {
        req: { headers: {} },
        res: {},
      },
    } as unknown as H3Event

    const force = Boolean((payload as Record<string, unknown> | undefined)?.force === true)

    try {
      const { snapshot, source } = await refreshUsdRates(syntheticEvent, { force })
      return {
        result: {
          ok: true,
          source,
          snapshotId: snapshot.id,
          base: snapshot.baseCurrency,
          currencyCount: Object.keys(snapshot.rates).length,
          fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
        },
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[exchange:refresh] Scheduled task failed:', error)
      return {
        result: {
          ok: false,
          task: 'exchange:refresh',
          error: message,
        },
      }
    }
  },
})
