import type { LauncherWidgetAdapter } from '@talex-touch/utils/core-box/launcher-widgets'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'

type Phase2PlaceholderWidgetType = 'now-playing' | 'weather' | 'flight-tracker'

function createPhase2PlaceholderAdapter<T extends Phase2PlaceholderWidgetType>(
  widgetType: T
): LauncherWidgetAdapter<T> {
  return defineLauncherWidget({
    widgetType,
    refreshIntervalMs: 0,
    checkAvailability() {
      return {
        availability: 'unsupported',
        reasonKey: 'corebox.widgets.unavailable.comingSoon'
      }
    },
    readSnapshot(ctx) {
      return createStatusWidgetSnapshot({
        cardId: ctx.cardId,
        widgetType,
        source: 'builtin',
        status: 'unavailable',
        reasonCode: 'PHASE2_COMING_SOON',
        reasonMessageKey: 'corebox.widgets.unavailable.comingSoon'
      })
    },
    invokeAction() {
      return {
        ok: false,
        code: 'PHASE2_COMING_SOON',
        messageKey: 'corebox.widgets.unavailable.comingSoon'
      }
    }
  })
}

export function createPhase2PlaceholderAdapters(): LauncherWidgetAdapter[] {
  return [
    createPhase2PlaceholderAdapter('now-playing'),
    createPhase2PlaceholderAdapter('weather'),
    createPhase2PlaceholderAdapter('flight-tracker')
  ]
}
