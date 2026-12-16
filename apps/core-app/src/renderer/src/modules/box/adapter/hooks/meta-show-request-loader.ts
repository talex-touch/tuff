import type { TuffItem } from '@talex-touch/utils'
import type { MetaShowRequest } from '@talex-touch/utils/transport/events/types/meta-overlay'
import { buildCoreBoxMetaShowRequest } from './meta-show-request'

export function dispatchCoreBoxMetaShowRequest(
  item: TuffItem,
  options: { footerShown: boolean },
  send: (request: MetaShowRequest) => Promise<unknown>,
  onError: (error: unknown) => void
): void {
  void send(buildCoreBoxMetaShowRequest(item, options)).catch(onError)
}
