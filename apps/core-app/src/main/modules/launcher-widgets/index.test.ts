import type { ModuleDestroyContext, ModuleInitContext } from '@talex-touch/utils'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { LauncherWidgetEvents } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const registeredHandlers = new Map<string, (payload: unknown, context: unknown) => unknown>()
  const eventBusListeners = new Map<string, Set<() => void>>()
  let managerVisibilityListener: ((visible: boolean) => void) | null = null

  return {
    registeredHandlers,
    eventBusListeners,
    getManagerVisibilityListener: () => managerVisibilityListener,
    resetManagerVisibilityListener: () => {
      managerVisibilityListener = null
    },
    transportOn: vi.fn(
      (event: { toEventName: () => string }, handler: (p: unknown, c: unknown) => unknown) => {
        const name = event.toEventName()
        registeredHandlers.set(name, handler)
        return () => {
          registeredHandlers.delete(name)
        }
      }
    ),
    transportBroadcast: vi.fn(),
    transportBroadcastToWindow: vi.fn(),
    transportNotifyTo: vi.fn(),
    registerProvider: vi.fn(),
    unregisterProvider: vi.fn(),
    onVisibilityChange: vi.fn((listener: (visible: boolean) => void) => {
      managerVisibilityListener = listener
      return () => {
        if (managerVisibilityListener === listener) {
          managerVisibilityListener = null
        }
      }
    }),
    appSetting: {
      betaFeatures: { coreBoxWidgets: true },
      coreBox: { widgets: { hidden: false, maskTitles: false, cards: [] } }
    } as Record<string, unknown>,
    localConfig: {} as Record<string, unknown>,
    isMainStorageReady: vi.fn(() => true),
    saveMainConfig: vi.fn(() => ({ success: true, version: 1 })),
    subscribeMainConfig: vi.fn(() => () => undefined),
    getConfig: vi.fn(() => ({})),
    saveConfigDurable: vi.fn(async () => ({ success: true, version: 1 }))
  }
})

vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: vi.fn(() => ({
    transport: {
      on: mocks.transportOn,
      broadcast: mocks.transportBroadcast,
      broadcastToWindow: mocks.transportBroadcastToWindow,
      notifyTo: mocks.transportNotifyTo
    }
  }))
}))

vi.mock('../../core/eventbus/touch-event', () => ({
  TalexEvents: {
    COREBOX_WINDOW_SHOWN: 'corebox/window-shown',
    COREBOX_WINDOW_HIDDEN: 'corebox/window-hidden'
  },
  touchEventBus: {
    on: vi.fn((event: string, listener: () => void) => {
      let set = mocks.eventBusListeners.get(event)
      if (!set) {
        set = new Set()
        mocks.eventBusListeners.set(event, set)
      }
      set.add(listener)
    }),
    off: vi.fn((event: string, listener: () => void) => {
      mocks.eventBusListeners.get(event)?.delete(listener)
    })
  }
}))

vi.mock('../storage', () => ({
  isMainStorageReady: mocks.isMainStorageReady,
  getMainConfig: vi.fn(() => mocks.appSetting),
  saveMainConfig: mocks.saveMainConfig,
  subscribeMainConfig: mocks.subscribeMainConfig,
  useMainStorage: vi.fn(() => ({
    getConfig: mocks.getConfig,
    saveConfigDurable: mocks.saveConfigDurable
  }))
}))

vi.mock('../box-tool/core-box/manager', () => ({
  coreBoxManager: {
    onVisibilityChange: mocks.onVisibilityChange
  }
}))

vi.mock('../box-tool/core-box/window', () => ({
  windowManager: {
    windows: [],
    current: null
  }
}))

vi.mock('../box-tool/search-engine/search-core', () => ({
  default: {
    registerProvider: mocks.registerProvider,
    unregisterProvider: mocks.unregisterProvider
  }
}))

import { LauncherWidgetsModule } from './index'

describe('LauncherWidgetsModule', () => {
  beforeEach(() => {
    mocks.registeredHandlers.clear()
    mocks.eventBusListeners.clear()
    mocks.resetManagerVisibilityListener()
    vi.clearAllMocks()
  })

  it('initializes synchronously with 0 timers, enforces assertHostOwned on all 4 handlers, and cleans up onDestroy', async () => {
    const mod = new LauncherWidgetsModule()
    const initReturn = mod.onInit({} as unknown as ModuleInitContext<TalexEvents>)

    // Must not block startup with a Promise / serial await
    expect(initReturn).toBeUndefined()
    expect(mod.getCoordinator().getActiveTimerCount()).toBe(0)
    expect(mocks.registerProvider).toHaveBeenCalledTimes(1)

    const eventNames = [
      LauncherWidgetEvents.listCatalog.toEventName(),
      LauncherWidgetEvents.subscribe.toEventName(),
      LauncherWidgetEvents.invokeAction.toEventName(),
      LauncherWidgetEvents.updateLayout.toEventName(),
      LauncherWidgetEvents.getLocalConfig.toEventName(),
      LauncherWidgetEvents.setLocalConfig.toEventName(),
      LauncherWidgetEvents.searchWeatherCities.toEventName()
    ]

    for (const name of eventNames) {
      expect(mocks.registeredHandlers.has(name)).toBe(true)
      const handler = mocks.registeredHandlers.get(name)!
      const pluginContext = {
        sender: { id: 99, isDestroyed: () => false },
        plugin: { name: 'rogue' }
      }
      await expect(Promise.resolve().then(() => handler({}, pluginContext))).rejects.toThrow(
        /rogue/
      )
    }

    // Host call to listCatalog returns all 12 built-in catalog items
    const listCatalog = mocks.registeredHandlers.get(
      LauncherWidgetEvents.listCatalog.toEventName()
    )!
    const catalog = listCatalog(undefined, {
      sender: { id: 1, isDestroyed: () => false }
    }) as Array<{
      widgetType: string
    }>
    expect(catalog).toHaveLength(12)

    // Native visibility hook propagates through coreBoxManager.onVisibilityChange
    expect(mocks.getManagerVisibilityListener()).not.toBeNull()
    mocks.getManagerVisibilityListener()?.(true)
    mocks.getManagerVisibilityListener()?.(false)
    expect(mod.getCoordinator().getActiveTimerCount()).toBe(0)

    await mod.onDestroy({} as unknown as ModuleDestroyContext<TalexEvents>)
    expect(mocks.registeredHandlers.size).toBe(0)
    expect(mocks.unregisterProvider).toHaveBeenCalledTimes(1)
  })

  it('returns STORAGE_WRITE_FAILED from updateLayout when storage is unready or saveMainConfig fails', async () => {
    const mod = new LauncherWidgetsModule()
    mod.onInit({} as unknown as ModuleInitContext<TalexEvents>)

    const updateLayout = mocks.registeredHandlers.get(
      LauncherWidgetEvents.updateLayout.toEventName()
    )!
    const hostContext = { sender: { id: 1, isDestroyed: () => false } }

    // 1. Storage not ready -> writeLayout returns false -> STORAGE_WRITE_FAILED
    mocks.isMainStorageReady.mockReturnValue(false)
    const unreadyRes = updateLayout(
      { op: 'add', id: 'c-unready', widgetType: 'world-clocks' },
      hostContext
    ) as { ok: boolean; reasonCode?: string }
    expect(unreadyRes.ok).toBe(false)
    expect(unreadyRes.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(mocks.transportBroadcast).not.toHaveBeenCalled()

    // 2. saveMainConfig returns { success: false } -> STORAGE_WRITE_FAILED
    mocks.isMainStorageReady.mockReturnValue(true)
    mocks.saveMainConfig.mockReturnValueOnce({ success: false, version: 1 })
    const failedRes = updateLayout(
      { op: 'add', id: 'c-fail', widgetType: 'world-clocks' },
      hostContext
    ) as { ok: boolean; reasonCode?: string }
    expect(failedRes.ok).toBe(false)
    expect(failedRes.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(mocks.transportBroadcast).not.toHaveBeenCalled()

    // 3. saveMainConfig throws -> STORAGE_WRITE_FAILED
    mocks.saveMainConfig.mockImplementationOnce(() => {
      throw new Error('disk io error')
    })
    const throwRes = updateLayout(
      { op: 'add', id: 'c-throw', widgetType: 'world-clocks' },
      hostContext
    ) as { ok: boolean; reasonCode?: string }
    expect(throwRes.ok).toBe(false)
    expect(throwRes.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(mocks.transportBroadcast).not.toHaveBeenCalled()

    // 4. saveMainConfig succeeds -> ok: true and broadcasts layoutChanged
    mocks.saveMainConfig.mockReturnValueOnce({ success: true, version: 2 })
    const okRes = updateLayout(
      { op: 'add', id: 'c-ok', widgetType: 'world-clocks' },
      hostContext
    ) as { ok: boolean }
    expect(okRes.ok).toBe(true)
    expect(mocks.transportBroadcast).toHaveBeenCalledTimes(1)

    await mod.onDestroy({} as unknown as ModuleDestroyContext<TalexEvents>)
  })
})
