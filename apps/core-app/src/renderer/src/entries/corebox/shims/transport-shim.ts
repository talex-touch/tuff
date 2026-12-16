import type { EventOptions } from '@talex-touch/utils/transport/event/types'
import type { ITuffTransport } from '@talex-touch/utils/transport/types'
import { CoreBoxSlimTransport, useCoreBoxSlimTransport } from './corebox-transport-slim'

export { ChannelType, DataCode } from '@talex-touch/utils/transport/channel-types'
export * from './events-shim'

export function isTuffEvent(value: unknown): boolean {
  return Boolean(
    value && typeof value === 'object' && (value as { __brand?: unknown }).__brand === 'TuffEvent'
  )
}

export function assertTuffEvent(value: unknown): void {
  if (!isTuffEvent(value)) throw new Error('Invalid TuffEvent')
}

export function defineRawEvent<TReq = unknown, TRes = unknown>(
  name: string,
  options?: EventOptions
) {
  const parts = name.split(':')
  return Object.freeze({
    __brand: 'TuffEvent' as const,
    namespace: parts[0] || 'raw',
    module: parts[1] || 'event',
    action: parts.slice(2).join(':') || name,
    _batch: options?.batch,
    _stream: options?.stream,
    _request: undefined as unknown as TReq,
    _response: undefined as unknown as TRes,
    toString: () => name,
    toEventName: () => name
  })
}

export function defineEvent(namespace: string) {
  return {
    module: (module: string) => ({
      event: (action: string) => ({
        define: (options?: EventOptions) =>
          defineRawEvent(`${namespace}:${module}:${action}`, options)
      })
    })
  }
}

export function useTuffTransport(): ITuffTransport {
  return useCoreBoxSlimTransport()
}

export function createTuffRendererTransport(_module?: string): ITuffTransport {
  return new CoreBoxSlimTransport() as unknown as ITuffTransport
}
