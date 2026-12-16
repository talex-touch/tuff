import type { EventOptions, TuffEvent } from '@talex-touch/utils/transport/event/types'

export type EventGroupSpec = Record<string, string | [string, EventOptions]>

/**
 * Tree-shakeable zero-barrel typed `TuffEvent` factory for the lean `corebox.html` entry.
 * Shared across `events-shim.ts`, `extra-events-shim.ts`, and CoreBox shims so only one
 * minimal factory is bundled into the `<= 220 KB` CoreBox eager entry.
 */
export function makeEvent<TRequest = unknown, TResponse = unknown>(
  name: string,
  options?: EventOptions
): TuffEvent<TRequest, TResponse> {
  const parts = name.split(':')
  return Object.freeze({
    __brand: 'TuffEvent' as const,
    namespace: parts[0] || 'raw',
    module: parts[1] || 'event',
    action: parts.slice(2).join(':') || name,
    _batch: options?.batch,
    _stream: options?.stream,
    _request: undefined,
    _response: undefined,
    toString: () => name,
    toEventName: () => name
  }) as unknown as TuffEvent<TRequest, TResponse>
}

export function groupEvents<T extends EventGroupSpec>(
  prefix: string,
  spec: T
): Record<keyof T, TuffEvent<unknown, unknown>> {
  const out: Record<string, TuffEvent<unknown, unknown>> = {}
  for (const [k, v] of Object.entries(spec)) {
    const [suffix, opts] = Array.isArray(v) ? v : [v, undefined]
    out[k] = makeEvent(prefix ? `${prefix}:${suffix}` : suffix, opts)
  }
  return out as Record<keyof T, TuffEvent<unknown, unknown>>
}
