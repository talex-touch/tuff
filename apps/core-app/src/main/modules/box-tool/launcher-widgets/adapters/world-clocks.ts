import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter
} from '@talex-touch/utils/core-box/launcher-widgets'
import { defineLauncherWidget } from '@talex-touch/utils/core-box/launcher-widgets'
import { clipboard } from 'electron'
import {
  formatWorldClockEntry,
  resolveWorldClockCities,
  WORLD_CLOCKS_PAGE_SIZE
} from '../world-clocks-utils'

export interface WorldClocksAdapterDeps {
  now?: () => number
  localTimeZone?: () => string | undefined
  writeClipboardText?: (text: string) => void
}

export function createWorldClocksAdapter(
  deps: WorldClocksAdapterDeps = {}
): LauncherWidgetAdapter<'world-clocks'> {
  const now = deps.now ?? Date.now
  const writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))
  const getLocalTimeZone = deps.localTimeZone ?? (() => undefined)

  return defineLauncherWidget({
    widgetType: 'world-clocks',
    readSnapshot(ctx) {
      const timestamp = now()
      const cities = resolveWorldClockCities(ctx.settings)
      const pageCount = Math.max(1, Math.ceil(cities.length / WORLD_CLOCKS_PAGE_SIZE))
      const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
      const start = safePage * WORLD_CLOCKS_PAGE_SIZE
      const pageCities = cities.slice(start, start + WORLD_CLOCKS_PAGE_SIZE)
      const localTz = getLocalTimeZone()

      const formattedAll = cities.map((city) =>
        formatWorldClockEntry(city, timestamp, ctx.locale, localTz)
      )
      const formattedPage = pageCities.map((city) =>
        formatWorldClockEntry(city, timestamp, ctx.locale, localTz)
      )

      const first = formattedPage[0] ?? formattedAll[0]
      const actions: LauncherWidgetActionDescriptor[] = formattedAll.map((entry) => ({
        id: 'copy-city',
        labelKey: 'corebox.widgets.actions.copyTime',
        label: `${entry.city} · ${entry.timeText}`,
        icon: 'i-ri-file-copy-line',
        payload: { cityId: entry.id }
      }))

      return {
        cardId: ctx.cardId,
        widgetType: 'world-clocks',
        status: 'ready',
        updatedAt: timestamp,
        pageIndex: safePage,
        pageCount,
        body: {
          kind: 'clocks',
          items: formattedPage.map((entry) => ({
            id: entry.id,
            city: entry.city,
            timeZone: entry.timeZone,
            timeText: entry.timeText,
            offsetText: entry.offsetText,
            dayRelationKey: entry.dayRelationKey,
            dateText: entry.dateText,
            isNight: entry.isNight
          }))
        },
        ...(first
          ? {
              primaryAction: {
                id: 'copy-city',
                labelKey: 'corebox.widgets.actions.copyTime',
                payload: { cityId: first.id }
              }
            }
          : {}),
        actions
      }
    },
    invokeAction(ctx, actionId, payload) {
      if (actionId !== 'copy-city' && actionId !== 'copy-first-city') {
        return {
          ok: false,
          code: 'ACTION_UNAVAILABLE',
          messageKey: 'corebox.widgets.feedback.actionUnavailable'
        }
      }

      const timestamp = now()
      const cities = resolveWorldClockCities(ctx.settings)
      const requestedId = typeof payload?.cityId === 'string' ? payload.cityId : ''
      const pageCount = Math.max(1, Math.ceil(cities.length / WORLD_CLOCKS_PAGE_SIZE))
      const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
      const targetCity =
        (requestedId ? cities.find((item) => item.id === requestedId) : undefined) ??
        cities[safePage * WORLD_CLOCKS_PAGE_SIZE] ??
        cities[0]

      if (!targetCity) {
        return {
          ok: false,
          code: 'CITY_NOT_FOUND',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
      }

      const formatted = formatWorldClockEntry(targetCity, timestamp, ctx.locale, getLocalTimeZone())
      writeClipboardText(formatted.copyText)
      return {
        ok: true,
        messageKey: 'corebox.widgets.feedback.copied'
      }
    }
  })
}
