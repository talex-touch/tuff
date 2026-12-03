import { defineEventHandler, readBody } from 'h3'
import { guardTelemetryIp } from '../../utils/ipSecurityStore'
import { ingestTelemetryEvents } from '../../utils/telemetryStore'

/**
 * Compatibility alias for legacy core-app clients calling `POST /api/telemetry/record`.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  await guardTelemetryIp(event, { weight: 1, action: 'telemetry.record' })
  return await ingestTelemetryEvents(event, body, { scope: 'record' })
})
