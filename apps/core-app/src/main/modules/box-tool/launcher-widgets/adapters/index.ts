import type { LauncherWidgetAdapter } from '@talex-touch/utils/core-box/launcher-widgets'
import type { HostMetricsSampler } from '../host-metrics-sampler'
import type { LauncherWidgetNavigator } from '../host-navigation'
import type { LauncherWidgetLocalConfigStore } from '../local-widget-config-store'
import type { WeatherTemperatureUnit } from '../services/weather-service'
import { createMainLocalWidgetConfigStore } from '../local-widget-config-store'
import { FlightService } from '../services/flight-service'
import { WeatherService } from '../services/weather-service'
import { createAgendaAdapter, type AgendaAdapterDeps } from './agenda'
import { createAiSessionsAdapter, type AiSessionsAdapterDeps } from './ai-sessions'
import { createAiUsageAdapter, type AiUsageAdapterDeps } from './ai-usage'
import { createFlightTrackerAdapter, type FlightTrackerAdapterDeps } from './flight-tracker'
import { createFloatingNotesAdapter, type FloatingNotesAdapterDeps } from './floating-notes'
import {
  createCpuUsageAdapter,
  createMemoryUsageAdapter,
  createNetworkSpeedAdapter
} from './hardware-metrics'
import { createPhase2PlaceholderAdapters } from './phase2-placeholders'
import {
  createQuickOpsSessionsAdapter,
  type QuickOpsSessionsAdapterDeps
} from './quick-ops-sessions'
import { createWeatherAdapter, type WeatherAdapterDeps } from './weather'
import { createWorldClocksAdapter, type WorldClocksAdapterDeps } from './world-clocks'

export { createAgendaAdapter } from './agenda'
export { createAiSessionsAdapter } from './ai-sessions'
export { createAiUsageAdapter } from './ai-usage'
export { createFlightTrackerAdapter } from './flight-tracker'
export { createFloatingNotesAdapter } from './floating-notes'
export {
  createCpuUsageAdapter,
  createMemoryUsageAdapter,
  createNetworkSpeedAdapter
} from './hardware-metrics'
export { createPhase2PlaceholderAdapters } from './phase2-placeholders'
export { createQuickOpsSessionsAdapter } from './quick-ops-sessions'
export { createWeatherAdapter } from './weather'
export { createWorldClocksAdapter } from './world-clocks'

export interface BuiltinLauncherWidgetAdaptersDeps {
  sampler: HostMetricsSampler
  navigator: LauncherWidgetNavigator
  localConfigStore?: LauncherWidgetLocalConfigStore
  weatherService?: WeatherService
  flightService?: FlightService
  updateWeatherCardUnit?: (cardId: string, unit: WeatherTemperatureUnit) => boolean
  writeClipboardText?: (text: string) => void
  openExternal?: (url: string) => Promise<void>
  worldClocks?: WorldClocksAdapterDeps
  quickOps?: QuickOpsSessionsAdapterDeps
  floatingNotes?: FloatingNotesAdapterDeps
  aiSessions?: Omit<AiSessionsAdapterDeps, 'navigator'>
  aiUsage?: Omit<AiUsageAdapterDeps, 'navigator'>
  agenda?: AgendaAdapterDeps
  weather?: Partial<WeatherAdapterDeps>
  flightTracker?: Partial<FlightTrackerAdapterDeps>
}

/**
 * Instantiates all implemented host widget adapters + remaining Phase 2 placeholder(s)
 * (`now-playing` until merged from p2-media) in canonical catalog order.
 */
export function createBuiltinLauncherWidgetAdapters(
  deps: BuiltinLauncherWidgetAdaptersDeps
): LauncherWidgetAdapter[] {
  const hwDeps = {
    sampler: deps.sampler,
    navigator: deps.navigator,
    writeClipboardText: deps.writeClipboardText
  }
  const localConfigStore = deps.localConfigStore ?? createMainLocalWidgetConfigStore()
  const weatherService = deps.weatherService ?? new WeatherService()
  const flightService = deps.flightService ?? new FlightService()
  const nowPlayingPlaceholders = createPhase2PlaceholderAdapters().filter(
    (adapter) => adapter.widgetType === 'now-playing'
  )

  return [
    createWorldClocksAdapter({
      writeClipboardText: deps.writeClipboardText,
      ...deps.worldClocks
    }),
    createCpuUsageAdapter(hwDeps),
    createMemoryUsageAdapter(hwDeps),
    createNetworkSpeedAdapter(hwDeps),
    createQuickOpsSessionsAdapter(deps.quickOps),
    createFloatingNotesAdapter(deps.floatingNotes),
    createAiSessionsAdapter({ navigator: deps.navigator, ...deps.aiSessions }),
    createAiUsageAdapter({ navigator: deps.navigator, ...deps.aiUsage }),
    createAgendaAdapter(deps.agenda),
    ...nowPlayingPlaceholders,
    createWeatherAdapter({
      localConfigStore,
      weatherService,
      navigator: deps.navigator,
      updateCardUnit: deps.updateWeatherCardUnit,
      ...deps.weather
    }),
    createFlightTrackerAdapter({
      localConfigStore,
      flightService,
      navigator: deps.navigator,
      writeClipboardText: deps.writeClipboardText,
      openExternal: deps.openExternal,
      ...deps.flightTracker
    })
  ]
}
