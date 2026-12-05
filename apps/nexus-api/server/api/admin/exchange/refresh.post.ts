import { defineEventHandler } from 'h3'
import { logAdminAudit } from '../../../utils/adminAuditStore'
import { requireAdmin } from '../../../utils/auth'
import { refreshUsdRates } from '../../../utils/exchangeRateService'

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const { snapshot, source } = await refreshUsdRates(event, { force: true })

  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'exchange.rates.refresh',
    targetType: 'exchange_rates',
    targetId: snapshot.id,
    targetLabel: snapshot.baseCurrency,
    metadata: {
      source,
      currencyCount: Object.keys(snapshot.rates).length,
    },
  })

  return {
    ok: true,
    source,
    snapshot: {
      id: snapshot.id,
      base: snapshot.baseCurrency,
      fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
      providerUpdatedAt: snapshot.providerUpdatedAt ? new Date(snapshot.providerUpdatedAt).toISOString() : null,
      providerNextUpdateAt: snapshot.providerNextUpdateAt ? new Date(snapshot.providerNextUpdateAt).toISOString() : null,
      currencyCount: Object.keys(snapshot.rates).length,
    },
  }
})
