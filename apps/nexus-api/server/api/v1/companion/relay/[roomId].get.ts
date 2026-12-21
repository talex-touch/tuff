import { createError, defineEventHandler, getQuery, getRouterParam } from 'h3'
import { readCloudflareBindings } from '../../../../utils/cloudflare'

export default defineEventHandler(async (event) => {
  const roomId = getRouterParam(event, 'roomId')?.trim()
  if (!roomId || !/^[A-Za-z0-9._:-]{1,128}$/.test(roomId)) throw createError({ statusCode: 400, statusMessage: 'Invalid room id' })
  const binding = (readCloudflareBindings(event) as unknown as { COMPANION_RELAY?: DurableObjectNamespace } | undefined)?.COMPANION_RELAY
  if (!binding) throw createError({ statusCode: 503, statusMessage: 'Companion relay is unavailable' })
  const stub = binding.get(binding.idFromName(roomId))
  const query = getQuery(event)
  const sourceRequest = (event as unknown as { web?: { request?: Request } }).web?.request
  if (sourceRequest) {
    const url = new URL(sourceRequest.url)
    if (typeof query.token === 'string') url.searchParams.set('token', query.token)
    if (typeof query.role === 'string') url.searchParams.set('role', query.role)
    if (typeof query.deviceId === 'string' && query.deviceId.trim()) {
      url.searchParams.set('deviceId', query.deviceId.trim())
    }
    return await stub.fetch(new Request(url, sourceRequest))
  }
  throw createError({ statusCode: 426, statusMessage: 'WebSocket upgrade is only available in Cloudflare Worker runtime' })
})
