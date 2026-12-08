import { OpenerEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain, type ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { ProviderContext } from '../../../search-engine/types'

export function registerFileOpenersChannel(
  contextOrTransport: ProviderContext | ITuffTransportMain | undefined,
  resolveOpener: (extension: string) => Promise<unknown>,
  logError: (message: string, error: unknown, meta?: Record<string, unknown>) => void
): boolean {
  let transport: ITuffTransportMain | null = null
  if (
    contextOrTransport &&
    'on' in contextOrTransport &&
    typeof contextOrTransport.on === 'function'
  ) {
    transport = contextOrTransport
  } else if (contextOrTransport && 'touchApp' in contextOrTransport) {
    const channel = contextOrTransport.touchApp.channel
    const keyManager =
      channel && typeof channel === 'object' && 'keyManager' in channel
        ? channel.keyManager
        : channel
    transport = getTuffTransportMain(channel, keyManager)
  }

  if (!transport) {
    return false
  }

  transport.on(OpenerEvents.app.resolve, async (payload: { extension?: string }) => {
    const extension = typeof payload?.extension === 'string' ? payload.extension : null
    if (!extension) {
      return null
    }
    try {
      return await resolveOpener(extension)
    } catch (error) {
      logError('Failed to resolve opener for extension', error, { extension })
      return null
    }
  })

  return true
}
