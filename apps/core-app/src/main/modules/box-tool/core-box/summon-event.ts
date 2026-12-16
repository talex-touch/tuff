import type { CoreBoxSummonPayload } from '@talex-touch/utils/transport/events/types'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'

export type { CoreBoxSummonPayload }

export const coreBoxSummonEvent = CoreBoxEvents.ui.summon
