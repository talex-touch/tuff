import type { TuffItem, TuffQuery } from '@talex-touch/utils'
import type { ITuffTransport } from '@talex-touch/utils/transport/types'
import { DivisionBoxEvents } from '@talex-touch/utils/transport/events'
import { windowState } from '~/modules/hooks/core-box'
import {
  isDetachedDivisionItemMatch,
  parseDetachedDivisionConfig,
  type DetachedDivisionConfig
} from './detached-division'

export interface DetachedDivisionPayload {
  item: TuffItem
  query?: string
}

export function getDetachedDivisionConfig(): DetachedDivisionConfig | null {
  return parseDetachedDivisionConfig(windowState.divisionBox?.config?.url)
}

export function isDetachedDivisionModeActive(): boolean {
  return !!getDetachedDivisionConfig()
}

export function filterDetachedDivisionItems(items: TuffItem[]): TuffItem[] {
  const config = getDetachedDivisionConfig()
  if (!config) return items
  return items.filter((item) => isDetachedDivisionItemMatch(item, config))
}

export function broadcastDivisionBoxQuery(
  transport: Pick<ITuffTransport, 'send'>,
  input: string,
  plainQuery: TuffQuery
): void {
  if (windowState.divisionBox?.sessionId) {
    transport
      .send(DivisionBoxEvents.inputChange, {
        sessionId: windowState.divisionBox.sessionId,
        input,
        query: plainQuery
      })
      .catch(() => {})
  }
}

export async function hydrateDetachedDivisionPayload(
  transport: Pick<ITuffTransport, 'send'>,
  sessionId: string,
  applyDetachedPayload: (payload: DetachedDivisionPayload) => void
): Promise<boolean> {
  const maxAttempts = 6
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await transport.send(DivisionBoxEvents.getState, {
        sessionId,
        key: 'detachedPayload'
      })

      if (response?.success && response.data && typeof response.data === 'object') {
        const payload = response.data as Partial<DetachedDivisionPayload>
        if (payload.item && typeof payload.item === 'object') {
          applyDetachedPayload({
            item: payload.item as TuffItem,
            query: typeof payload.query === 'string' ? payload.query : undefined
          })
          return true
        }
      }
    } catch {
      // ignore and retry
    }
    await new Promise<void>((resolve) => {
      window.setTimeout(() => resolve(), 80)
    })
  }
  return false
}
