import type { AppDestinationId } from '../../../../shared/app-destinations'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { getCurrentTouchApp } from '../../../core/main-runtime-state'
import {
  getAppDestinationNavigationService,
  type AppDestinationRuntime
} from '../../app-destination/app-destination-navigation'

export const MANAGE_WIDGETS_ROUTE = '/setting/general?panel=widgets'

export interface LauncherWidgetNavigator {
  openDestination: (destinationId: AppDestinationId) => boolean
  openConversation: (conversationId: string) => boolean
  openManageWidgets: () => boolean
}

function resolveKeyManager(channel: unknown): unknown {
  return (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
}

function revealAndNavigateRoute(runtime: AppDestinationRuntime, route: string): boolean {
  const nav = getAppDestinationNavigationService(runtime)
  const revealResult = nav.open('main-window')
  if (revealResult.status === 'unavailable') {
    return false
  }

  const mainWindow = runtime.window?.window
  const channel = runtime.channel
  if (!mainWindow || mainWindow.isDestroyed() || channel === undefined || channel === null) {
    return false
  }

  const transport = getTuffTransportMain(channel, resolveKeyManager(channel))
  const dispatch = (): void => {
    if (mainWindow.isDestroyed()) return
    try {
      transport.broadcastToWindow(mainWindow.id, AppEvents.window.navigate, { path: route })
    } catch {
      // Main window may close between reveal and dispatch.
    }
  }

  if (mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', dispatch)
    }
  }
  dispatch()
  return true
}

export function createHostWidgetNavigator(
  resolveRuntime: () => AppDestinationRuntime | null = () =>
    (getCurrentTouchApp() as unknown as AppDestinationRuntime | null) ?? null
): LauncherWidgetNavigator {
  return {
    openDestination(destinationId: AppDestinationId): boolean {
      const runtime = resolveRuntime()
      if (!runtime) return false
      const result = getAppDestinationNavigationService(runtime).open(destinationId)
      return result.status !== 'unavailable'
    },
    openConversation(conversationId: string): boolean {
      const runtime = resolveRuntime()
      if (!runtime) return false
      const result = getAppDestinationNavigationService(runtime).openConversation(conversationId)
      return result.status !== 'unavailable'
    },
    openManageWidgets(): boolean {
      const runtime = resolveRuntime()
      if (!runtime) return false
      return revealAndNavigateRoute(runtime, MANAGE_WIDGETS_ROUTE)
    }
  }
}
