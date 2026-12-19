import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetSnapshot,
  LauncherWidgetWeatherHour
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { LauncherWidgetNavigator } from '../host-navigation'
import type { LauncherWidgetLocalConfigStore } from '../local-widget-config-store'
import type {
  WeatherForecastData,
  WeatherService,
  WeatherTemperatureUnit
} from '../services/weather-service'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { formatWeatherTemperature, mapWmoWeatherCondition } from '../services/weather-service'
import { sanitizeInlineText } from '../text-utils'

export interface WeatherCardSettings extends Record<string, unknown> {
  unit: WeatherTemperatureUnit
}

export interface WeatherAdapterDeps {
  localConfigStore: LauncherWidgetLocalConfigStore
  weatherService: WeatherService
  navigator: LauncherWidgetNavigator
  updateCardUnit?: (cardId: string, unit: WeatherTemperatureUnit) => boolean
  now?: () => number
}

function normalizeWeatherUnit(raw: unknown): WeatherTemperatureUnit {
  if (raw === 'fahrenheit' || raw === 'F') {
    return 'fahrenheit'
  }
  return 'celsius'
}

function normalizeWeatherSettings(raw: unknown): WeatherCardSettings {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      unit: normalizeWeatherUnit((raw as Record<string, unknown>).unit)
    }
  }
  return { unit: 'celsius' }
}

function buildForecastSnapshot(params: {
  cardId: string
  data: WeatherForecastData
  unit: WeatherTemperatureUnit
  activeHourIndex: number
  updatedAt: number
}): LauncherWidgetSnapshot {
  const { cardId, data, unit, updatedAt } = params
  const unitSymbol = unit === 'fahrenheit' ? 'F' : 'C'
  const nextUnitDisplay = unit === 'celsius' ? '°F' : '°C'
  const safeCity = sanitizeInlineText(data.city, 80) || 'Weather'

  const hourlySlots: LauncherWidgetWeatherHour[] = data.hourly.slice(0, 6).map((slot) => {
    const mapped = mapWmoWeatherCondition(slot.weatherCode, slot.isDay)
    return {
      timeText: sanitizeInlineText(slot.timeText, 32) || '--:--',
      tempText: formatWeatherTemperature(slot.temperatureC, unit),
      conditionIcon: mapped.icon
    }
  })

  const pageCount = Math.max(1, hourlySlots.length)
  const safeIndex = ((Math.floor(params.activeHourIndex) % pageCount) + pageCount) % pageCount
  const selectedSlot = safeIndex > 0 ? data.hourly[safeIndex] : undefined

  const activeTempC = selectedSlot ? selectedSlot.temperatureC : data.currentTempC
  const activeWeatherCode = selectedSlot ? selectedSlot.weatherCode : data.weatherCode
  const activeIsDay = selectedSlot ? selectedSlot.isDay : data.isDay
  const activeApparentC = selectedSlot?.apparentTempC ?? data.apparentTempC
  const mappedCondition = mapWmoWeatherCondition(activeWeatherCode, activeIsDay)

  const highLowText =
    data.highTempC !== undefined && data.lowTempC !== undefined
      ? `${formatWeatherTemperature(data.highTempC, unit)} / ${formatWeatherTemperature(data.lowTempC, unit)}`
      : undefined
  const feelsLikeText =
    activeApparentC !== undefined ? formatWeatherTemperature(activeApparentC, unit) : undefined

  const actions: LauncherWidgetActionDescriptor[] = [
    ...(pageCount > 1
      ? [
          {
            id: 'next-hour',
            labelKey: 'corebox.widgets.actions.nextHour',
            icon: 'i-ri-time-line'
          }
        ]
      : []),
    {
      id: 'toggle-unit',
      labelKey: 'corebox.widgets.actions.toggleTempUnit',
      labelParams: { unit: nextUnitDisplay },
      icon: 'i-ri-temp-hot-line'
    },
    {
      id: 'refresh',
      labelKey: 'corebox.widgets.actions.refresh',
      icon: 'i-ri-refresh-line'
    },
    {
      id: 'configure-weather',
      labelKey: 'corebox.widgets.actions.configureWeather',
      icon: 'i-ri-map-pin-line'
    }
  ]

  return {
    cardId,
    widgetType: 'weather',
    source: 'builtin',
    status: 'ready',
    updatedAt,
    pageIndex: safeIndex,
    pageCount,
    body: {
      kind: 'weather',
      city: safeCity,
      tempText: formatWeatherTemperature(activeTempC, unit),
      conditionIcon: mappedCondition.icon,
      conditionKey: mappedCondition.conditionKey,
      ...(highLowText !== undefined ? { highLowText } : {}),
      ...(feelsLikeText !== undefined ? { feelsLikeText } : {}),
      unit: unitSymbol,
      ...(hourlySlots.length > 0 ? { hourly: hourlySlots } : {}),
      activeHourIndex: safeIndex
    },
    primaryAction:
      pageCount > 1
        ? { id: 'next-hour', labelKey: 'corebox.widgets.actions.nextHour' }
        : { id: 'refresh', labelKey: 'corebox.widgets.actions.refresh' },
    actions
  }
}

export function createWeatherAdapter(
  deps: WeatherAdapterDeps
): LauncherWidgetAdapter<'weather', WeatherCardSettings> {
  const now = deps.now ?? Date.now
  const hourOffsets = new Map<string, number>()
  const lastCtxPageIndices = new Map<string, number>()
  const localUnitOverrides = new Map<string, WeatherTemperatureUnit>()

  const resolveActiveHourIndex = (
    cardId: string,
    ctxPageIndex: number,
    pageCount: number
  ): number => {
    const normalizedCtxPage = Number.isInteger(ctxPageIndex) && ctxPageIndex >= 0 ? ctxPageIndex : 0
    const prevCtxPage = lastCtxPageIndices.get(cardId)
    if (prevCtxPage !== undefined && prevCtxPage !== normalizedCtxPage) {
      // Renderer explicitly paged via ⇧⌘↓/⇧⌘↑ — align directly to ctx.pageIndex
      hourOffsets.delete(cardId)
    }
    lastCtxPageIndices.set(cardId, normalizedCtxPage)
    const offset = hourOffsets.get(cardId) ?? 0
    const safeCount = Math.max(1, pageCount)
    return (((normalizedCtxPage + offset) % safeCount) + safeCount) % safeCount
  }

  const resolveEffectiveUnit = (
    cardId: string,
    settingsUnit: WeatherTemperatureUnit
  ): WeatherTemperatureUnit => {
    return localUnitOverrides.get(cardId) ?? settingsUnit
  }

  const readSanitizedLocation = () => {
    const raw = deps.localConfigStore.read().weather
    if (!raw) return null
    const city = sanitizeInlineText(raw.city, 80)
    if (!city) return null
    const country =
      typeof raw.country === 'string' ? sanitizeInlineText(raw.country, 80) || undefined : undefined
    return {
      ...raw,
      city,
      ...(country !== undefined ? { country } : {})
    }
  }

  return defineLauncherWidget<'weather', WeatherCardSettings>({
    widgetType: 'weather',
    normalizeSettings: normalizeWeatherSettings,
    checkAvailability() {
      return { availability: 'available' }
    },
    async readSnapshot(ctx) {
      const timestamp = now()
      const location = readSanitizedLocation()

      // Zero silent geolocation: never issue a network request when no city is saved locally.
      if (!location) {
        const snapshot = createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'weather',
          source: 'builtin',
          status: 'empty',
          reasonCode: 'WEATHER_NOT_CONFIGURED',
          reasonMessageKey: 'corebox.widgets.empty.weatherUnconfigured',
          icon: 'i-ri-sun-cloudy-line',
          ctaActionId: 'configure-weather',
          ctaLabelKey: 'corebox.widgets.actions.configureWeather',
          updatedAt: timestamp
        })
        return {
          ...snapshot,
          actions: [
            {
              id: 'configure-weather',
              labelKey: 'corebox.widgets.actions.configureWeather',
              icon: 'i-ri-map-pin-line'
            }
          ]
        }
      }

      const result = await deps.weatherService.getForecast(location, { signal: ctx.signal })
      if (!result.ok) {
        const snapshot = createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'weather',
          source: 'builtin',
          status: 'degraded',
          reasonCode: result.code,
          reasonMessageKey: result.messageKey,
          icon: 'i-ri-sun-cloudy-line',
          ctaActionId: 'refresh',
          ctaLabelKey: 'corebox.widgets.actions.refresh',
          updatedAt: timestamp
        })
        return {
          ...snapshot,
          actions: [
            {
              id: 'refresh',
              labelKey: 'corebox.widgets.actions.refresh',
              icon: 'i-ri-refresh-line'
            },
            {
              id: 'configure-weather',
              labelKey: 'corebox.widgets.actions.configureWeather',
              icon: 'i-ri-map-pin-line'
            }
          ]
        }
      }

      const unit = resolveEffectiveUnit(ctx.cardId, ctx.settings.unit)
      const pageCount = Math.max(1, Math.min(6, result.data.hourly.length))
      const activeHourIndex = resolveActiveHourIndex(ctx.cardId, ctx.pageIndex, pageCount)

      return buildForecastSnapshot({
        cardId: ctx.cardId,
        data: result.data,
        unit,
        activeHourIndex,
        updatedAt: timestamp
      })
    },
    async invokeAction(ctx, actionId) {
      const timestamp = now()

      if (actionId === 'configure-weather') {
        const opened = deps.navigator.openManageWidgets()
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }

      const location = readSanitizedLocation()
      if (!location) {
        return {
          ok: false,
          code: 'WEATHER_NOT_CONFIGURED',
          messageKey: 'corebox.widgets.empty.weatherUnconfigured'
        }
      }

      if (actionId === 'next-hour') {
        const result = await deps.weatherService.getForecast(location, { signal: ctx.signal })
        if (!result.ok) {
          return {
            ok: false,
            code: result.code,
            messageKey: result.messageKey
          }
        }
        const pageCount = Math.max(1, Math.min(6, result.data.hourly.length))
        const currentOffset = hourOffsets.get(ctx.cardId) ?? 0
        hourOffsets.set(ctx.cardId, (currentOffset + 1) % pageCount)
        const activeHourIndex = resolveActiveHourIndex(ctx.cardId, ctx.pageIndex, pageCount)
        const unit = resolveEffectiveUnit(ctx.cardId, ctx.settings.unit)
        return {
          ok: true,
          snapshot: buildForecastSnapshot({
            cardId: ctx.cardId,
            data: result.data,
            unit,
            activeHourIndex,
            updatedAt: timestamp
          })
        }
      }

      if (actionId === 'toggle-unit') {
        const currentUnit = resolveEffectiveUnit(ctx.cardId, ctx.settings.unit)
        const nextUnit: WeatherTemperatureUnit =
          currentUnit === 'celsius' ? 'fahrenheit' : 'celsius'
        const persisted = deps.updateCardUnit ? deps.updateCardUnit(ctx.cardId, nextUnit) : false
        if (persisted) {
          localUnitOverrides.delete(ctx.cardId)
        } else {
          localUnitOverrides.set(ctx.cardId, nextUnit)
        }
        const result = await deps.weatherService.getForecast(location, { signal: ctx.signal })
        const unitDisplay = nextUnit === 'fahrenheit' ? '°F' : '°C'
        if (!result.ok) {
          return {
            ok: true,
            messageKey: 'corebox.widgets.feedback.weatherUnitToggled',
            messageParams: { unit: unitDisplay }
          }
        }
        const pageCount = Math.max(1, Math.min(6, result.data.hourly.length))
        const activeHourIndex = resolveActiveHourIndex(ctx.cardId, ctx.pageIndex, pageCount)
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.weatherUnitToggled',
          messageParams: { unit: unitDisplay },
          snapshot: buildForecastSnapshot({
            cardId: ctx.cardId,
            data: result.data,
            unit: nextUnit,
            activeHourIndex,
            updatedAt: timestamp
          })
        }
      }

      if (actionId === 'refresh') {
        const result = await deps.weatherService.getForecast(location, {
          forceRefresh: true,
          signal: ctx.signal
        })
        if (!result.ok) {
          return {
            ok: false,
            code: result.code,
            messageKey: result.messageKey
          }
        }
        const unit = resolveEffectiveUnit(ctx.cardId, ctx.settings.unit)
        const pageCount = Math.max(1, Math.min(6, result.data.hourly.length))
        const activeHourIndex = resolveActiveHourIndex(ctx.cardId, ctx.pageIndex, pageCount)
        return {
          ok: true,
          messageKey: result.rateLimited
            ? 'corebox.widgets.feedback.rateLimited'
            : 'corebox.widgets.feedback.refreshed',
          snapshot: buildForecastSnapshot({
            cardId: ctx.cardId,
            data: result.data,
            unit,
            activeHourIndex,
            updatedAt: timestamp
          })
        }
      }

      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    },
    dispose() {
      hourOffsets.clear()
      lastCtxPageIndices.clear()
      localUnitOverrides.clear()
    }
  })
}
