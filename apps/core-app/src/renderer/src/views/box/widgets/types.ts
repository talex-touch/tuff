import type { ITuffIcon } from '@talex-touch/utils'
import type {
  LauncherWidgetResizeDelta,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { MetaPanelAnchor } from '@talex-touch/utils/transport/events/types/meta-overlay'
import type { Ref } from 'vue'

export type CoreBoxFocusZone = 'results' | 'widgets'

export interface CoreBoxFooterWidgetContext {
  cardId: string
  title: string
  subtitle?: string
  icon?: ITuffIcon
  primaryActionLabel?: string
  primaryActionDisabled?: boolean
  pageIndex?: number
  pageCount?: number
  pageHintLabel?: string
}

export interface CoreBoxWidgetMetaRequest {
  cardId: string
  widgetType: string
  title: string
  icon?: ITuffIcon
  anchor: MetaPanelAnchor
  snapshot?: LauncherWidgetSnapshot
  canWiden: boolean
  widenDisabledReason?: string
  canShrink: boolean
  shrinkDisabledReason?: string
  canMoveLeft: boolean
  canMoveRight: boolean
}

export interface CoreBoxWidgetMetaExecutePayload {
  cardId: string
  kind: 'widget' | 'layout' | 'row'
  actionId: string
  payload?: Record<string, unknown>
}

export interface CoreBoxWidgetKeyboardController {
  isWidgetRowVisible: () => boolean
  focusZone: Ref<CoreBoxFocusZone>
  getFocusedCardId: () => string | null
  enterFromResults: (preferredColumnFraction?: number) => boolean
  exitToResults: () => void
  stepCard: (delta: -1 | 1) => boolean
  runPrimaryAction: () => void
  resizeFocusedCard: (delta: LauncherWidgetResizeDelta) => void
  cycleFocusedCardPage: (delta: -1 | 1) => void
  openFocusedCardMeta: () => void
}

export interface CoreBoxWidgetRowExposed {
  enterFromResults: (preferredColumnFraction?: number) => boolean
  exitToResults: () => void
  stepCard: (delta: -1 | 1) => boolean
  runPrimaryAction: () => void
  resizeFocusedCard: (delta: LauncherWidgetResizeDelta) => void
  cycleFocusedCardPage: (delta: -1 | 1) => void
  openFocusedCardMeta: () => void
  executeMetaAction: (payload: CoreBoxWidgetMetaExecutePayload) => Promise<void>
  getFocusedCardId: () => string | null
}
