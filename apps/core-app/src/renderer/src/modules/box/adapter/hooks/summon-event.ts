import type { CoreBoxSummonPayload } from '@talex-touch/utils/transport/events/types'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'

export type { CoreBoxSummonPayload }

/**
 * Atomic CoreBox summon event (`core-box:ui:summon`) coordinated with `transport-ipc`.
 */
export const coreBoxSummonEvent = CoreBoxEvents.ui.summon
