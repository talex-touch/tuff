import type { LauncherWidgetAdapter } from '@talex-touch/utils/core-box/launcher-widgets'
import type { HostMetricsSampler } from '../host-metrics-sampler'
import type { LauncherWidgetNavigator } from '../host-navigation'
import { createAgendaAdapter, type AgendaAdapterDeps } from './agenda'
import { createAiSessionsAdapter, type AiSessionsAdapterDeps } from './ai-sessions'
import { createAiUsageAdapter, type AiUsageAdapterDeps } from './ai-usage'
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
import { createWorldClocksAdapter, type WorldClocksAdapterDeps } from './world-clocks'

export { createAgendaAdapter } from './agenda'
export { createAiSessionsAdapter } from './ai-sessions'
export { createAiUsageAdapter } from './ai-usage'
export { createFloatingNotesAdapter } from './floating-notes'
export {
  createCpuUsageAdapter,
  createMemoryUsageAdapter,
  createNetworkSpeedAdapter
} from './hardware-metrics'
export { createPhase2PlaceholderAdapters } from './phase2-placeholders'
export { createQuickOpsSessionsAdapter } from './quick-ops-sessions'
export { createWorldClocksAdapter } from './world-clocks'

export interface BuiltinLauncherWidgetAdaptersDeps {
  sampler: HostMetricsSampler
  navigator: LauncherWidgetNavigator
  writeClipboardText?: (text: string) => void
  worldClocks?: WorldClocksAdapterDeps
  quickOps?: QuickOpsSessionsAdapterDeps
  floatingNotes?: FloatingNotesAdapterDeps
  aiSessions?: Omit<AiSessionsAdapterDeps, 'navigator'>
  aiUsage?: Omit<AiUsageAdapterDeps, 'navigator'>
  agenda?: AgendaAdapterDeps
}

/**
 * Instantiates all 9 implemented host widget adapters + 3 honest Phase 2 coming-soon placeholders
 * in canonical catalog order.
 */
export function createBuiltinLauncherWidgetAdapters(
  deps: BuiltinLauncherWidgetAdaptersDeps
): LauncherWidgetAdapter[] {
  const hwDeps = {
    sampler: deps.sampler,
    navigator: deps.navigator,
    writeClipboardText: deps.writeClipboardText
  }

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
    ...createPhase2PlaceholderAdapters()
  ]
}
