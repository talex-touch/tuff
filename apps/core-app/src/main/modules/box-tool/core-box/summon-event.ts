import type { TuffEvent } from '@talex-touch/utils/transport/event/types'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

export interface CoreBoxSummonPayload {
  id: number
  show: boolean
  triggeredByShortcut?: boolean
  summonId?: string
  source?: 'shortcut' | 'programmatic' | 'dom-ready' | 'did-finish-load'
}

export const coreBoxSummonEvent: TuffEvent<CoreBoxSummonPayload, void> =
  (CoreBoxEvents.ui as unknown as { summon?: TuffEvent<CoreBoxSummonPayload, void> }).summon ??
  defineRawEvent<CoreBoxSummonPayload, void>('core-box:ui:summon')
