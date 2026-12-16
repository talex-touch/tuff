import type { TuffEvent } from '@talex-touch/utils/transport/event/types'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'

export interface CoreBoxSummonPayload {
  show: boolean
  triggeredByShortcut?: boolean
  summonId?: string
  id?: number
  source?: string
  clipboardLatest?: unknown
}

/**
 * Atomic CoreBox summon event (`core-box:ui:summon`) coordinated with `transport-ipc`.
 * Falls back to `defineRawEvent` with the identical canonical name when running before
 * `@talex-touch/utils` exports `CoreBoxEvents.ui.summon`.
 */
export const coreBoxSummonEvent: TuffEvent<CoreBoxSummonPayload, void> =
  (
    CoreBoxEvents.ui as typeof CoreBoxEvents.ui & {
      summon?: TuffEvent<CoreBoxSummonPayload, void>
    }
  ).summon ?? defineRawEvent<CoreBoxSummonPayload, void>('core-box:ui:summon')
