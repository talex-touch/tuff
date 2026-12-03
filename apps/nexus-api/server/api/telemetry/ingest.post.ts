import { defineEventHandler, readBody } from 'h3'
import { guardTelemetryIp } from '../../utils/ipSecurityStore'
import { ingestTelemetryEvents } from '../../utils/telemetryStore'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const weight = body && typeof body === 'object' && Array.isArray((body as { events?: unknown[] }).events)
    ? Math.max(1, (body as { events: unknown[] }).events.length)
    : 1
  await guardTelemetryIp(event, { weight, action: 'telemetry.ingest' })
  return await ingestTelemetryEvents(event, body, { scope: 'ingest' })
})
