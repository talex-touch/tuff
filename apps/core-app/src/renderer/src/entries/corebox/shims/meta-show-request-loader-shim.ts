import type { TuffItem } from '@talex-touch/utils'
import type { MetaShowRequest } from '@talex-touch/utils/transport/events/types/meta-overlay'

type MetaShowMod = typeof import('~/modules/box/adapter/hooks/meta-show-request')
let cached: MetaShowMod | null = null
let pending: Promise<MetaShowMod> | null = null

function load(): Promise<MetaShowMod> {
  if (cached) return Promise.resolve(cached)
  if (!pending) {
    pending = import('~/modules/box/adapter/hooks/meta-show-request').then((mod) => {
      cached = mod
      return mod
    })
  }
  return pending
}

export function dispatchCoreBoxMetaShowRequest(
  item: TuffItem,
  options: { footerShown: boolean },
  send: (request: MetaShowRequest) => Promise<unknown>,
  onError: (error: unknown) => void
): void {
  if (cached) {
    void send(cached.buildCoreBoxMetaShowRequest(item, options)).catch(onError)
    return
  }
  void load()
    .then((mod) => send(mod.buildCoreBoxMetaShowRequest(item, options)))
    .catch(onError)
}
