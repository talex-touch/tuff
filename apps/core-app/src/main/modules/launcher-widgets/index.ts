import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { CoreBoxWidgetsSetting } from '@talex-touch/utils/core-box/launcher-widgets'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  LauncherWidgetLayoutChangedPayload,
  LauncherWidgetSnapshotPushPayload
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { StorageList } from '@talex-touch/utils'
import {
  DEFAULT_CORE_BOX_WIDGETS_SETTING,
  normalizeCoreBoxWidgetsSetting
} from '@talex-touch/utils/core-box/launcher-widgets'
import { LauncherWidgetEvents } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { isCoreBoxWidgetsEnabled } from '../../../shared/beta-features'
import { TalexEvents as MainEvents, touchEventBus } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { coreBoxManager } from '../box-tool/core-box/manager'
import { windowManager } from '../box-tool/core-box/window'
import searchEngineCore from '../box-tool/search-engine/search-core'
import { getMainConfig, isMainStorageReady, saveMainConfig, subscribeMainConfig } from '../storage'
import { createBuiltinLauncherWidgetAdapters } from './adapters'
import {
  assertHostOwnedLauncherWidgets,
  LauncherWidgetCoordinator,
  type LauncherWidgetSettingsStore
} from './coordinator'
import { HostMetricsSampler } from './host-metrics-sampler'
import { createHostWidgetNavigator } from './host-navigation'
import { createMainLocalWidgetConfigStore } from './local-widget-config-store'
import { ManageWidgetsSearchProvider } from './manage-widgets-provider'
import { FlightService } from './services/flight-service'
import { WeatherService, type WeatherTemperatureUnit } from './services/weather-service'

export * from './adapters'
export * from './coordinator'
export * from './host-metrics-sampler'
export * from './host-navigation'
export * from './local-widget-config-store'
export * from './manage-widgets-provider'
export * from './services/flight-service'
export * from './services/media-control-service'
export * from './services/weather-service'
export * from './world-clocks-utils'

const moduleLog = createLogger('LauncherWidgets')

function createAppSettingWidgetsStore(): LauncherWidgetSettingsStore {
  return {
    isEnabled(): boolean {
      if (!isMainStorageReady()) return false
      try {
        const appSetting = getMainConfig(StorageList.APP_SETTING) as AppSetting | undefined
        return isCoreBoxWidgetsEnabled(appSetting)
      } catch {
        return false
      }
    },
    readLayout(): CoreBoxWidgetsSetting {
      if (!isMainStorageReady()) {
        return {
          hidden: DEFAULT_CORE_BOX_WIDGETS_SETTING.hidden,
          maskTitles: DEFAULT_CORE_BOX_WIDGETS_SETTING.maskTitles,
          cards: []
        }
      }
      try {
        const appSetting = getMainConfig(StorageList.APP_SETTING) as AppSetting | undefined
        return normalizeCoreBoxWidgetsSetting(appSetting?.coreBox?.widgets)
      } catch {
        return {
          hidden: false,
          maskTitles: false,
          cards: []
        }
      }
    },
    writeLayout(nextLayout: CoreBoxWidgetsSetting): boolean {
      if (!isMainStorageReady()) return false
      try {
        const appSetting = getMainConfig(StorageList.APP_SETTING) as AppSetting
        const nextAppSetting: AppSetting = {
          ...appSetting,
          coreBox: {
            ...(appSetting.coreBox ?? {}),
            widgets: nextLayout
          }
        }
        const result = saveMainConfig(StorageList.APP_SETTING, nextAppSetting)
        return result?.success === true
      } catch (error) {
        moduleLog.warn('Failed to persist coreBox.widgets layout', { error })
        return false
      }
    }
  }
}

/**
 * CoreBox Launcher Widgets Main-Process Module.
 *
 * Startup & Resource Discipline:
 * - Zero `await` on `onInit` critical path (registers 4 lightweight transport handlers + lazy provider).
 * - Zero background polling timers while CoreBox is hidden, searching, or `betaFeatures.coreBoxWidgets` is off.
 * - Host-only transport boundary (`assertHostOwnedLauncherWidgets`) on all `corebox:widgets:*` handlers.
 */
export class LauncherWidgetsModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('LauncherWidgets')
  name: ModuleKey = LauncherWidgetsModule.key

  private readonly metricsSampler = new HostMetricsSampler()
  private readonly navigator = createHostWidgetNavigator()
  private readonly settingsStore = createAppSettingWidgetsStore()
  private readonly localConfigStore = createMainLocalWidgetConfigStore()
  private readonly weatherService = new WeatherService()
  private readonly flightService = new FlightService()
  private readonly coordinator: LauncherWidgetCoordinator

  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private lifecycleDisposers: Array<() => void> = []
  private manageProvider: ManageWidgetsSearchProvider | null = null
  private lastSubscriberSender: HandlerContext['sender'] | null = null

  constructor() {
    super(LauncherWidgetsModule.key, { create: false })
    this.coordinator = new LauncherWidgetCoordinator({
      adapters: createBuiltinLauncherWidgetAdapters({
        sampler: this.metricsSampler,
        navigator: this.navigator,
        localConfigStore: this.localConfigStore,
        weatherService: this.weatherService,
        flightService: this.flightService,
        updateWeatherCardUnit: (cardId, unit) => this.updateWeatherCardUnit(cardId, unit)
      }),
      settingsStore: this.settingsStore,
      localConfigStore: this.localConfigStore,
      weatherService: this.weatherService,
      flightService: this.flightService,
      metricsSampler: this.metricsSampler
    })
  }

  private updateWeatherCardUnit(cardId: string, unit: WeatherTemperatureUnit): boolean {
    const layout = this.settingsStore.readLayout()
    const card = layout.cards.find((item) => item.id === cardId)
    if (!card) return false
    const response = this.coordinator.handleUpdateLayout({
      op: 'update-card-settings',
      cardId,
      settings: {
        ...(card.settings ?? {}),
        unit
      }
    })
    return response.ok
  }

  getCoordinator(): LauncherWidgetCoordinator {
    return this.coordinator
  }

  getMetricsSampler(): HostMetricsSampler {
    return this.metricsSampler
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    const runtime = resolveMainRuntime(ctx, 'LauncherWidgetsModule.onInit')
    this.transport = runtime.transport
    this.coordinator.setPushSink({
      pushSnapshot: (payload) => {
        this.deliverSnapshotPush(payload)
      },
      pushLayoutChanged: (payload) => {
        this.deliverLayoutChanged(payload)
      }
    })

    this.registerTransportHandlers()
    this.registerVisibilityHooks()
    this.registerSettingsObserver()
    this.registerManageWidgetsProvider()

    moduleLog.info('Launcher Widgets module initialized (lazy, 0 startup timers)')
  }

  async onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): Promise<void> {
    for (const dispose of this.transportDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore teardown errors
      }
    }
    for (const dispose of this.lifecycleDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore teardown errors
      }
    }

    if (this.manageProvider) {
      try {
        searchEngineCore.unregisterProvider(this.manageProvider.id)
      } catch {
        // SearchEngineCore may already be destroyed.
      }
      this.manageProvider = null
    }

    this.coordinator.setPushSink(null)
    this.lastSubscriberSender = null
    this.transport = null
    await this.coordinator.dispose()
    this.weatherService.invalidateCache()
    this.flightService.invalidateCache()
    this.metricsSampler.dispose()
  }

  private registerTransportHandlers(): void {
    const transport = this.transport
    if (!transport) return

    this.transportDisposers.push(
      transport.on(LauncherWidgetEvents.listCatalog, (_payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return this.coordinator.listCatalog()
      }),
      transport.on(LauncherWidgetEvents.subscribe, (payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        if (context?.sender && !context.sender.isDestroyed()) {
          this.lastSubscriberSender = context.sender
        }
        return this.coordinator.handleSubscribe(payload)
      }),
      transport.on(LauncherWidgetEvents.invokeAction, async (payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return await this.coordinator.handleInvokeAction(payload)
      }),
      transport.on(LauncherWidgetEvents.updateLayout, (payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return this.coordinator.handleUpdateLayout(payload)
      }),
      transport.on(LauncherWidgetEvents.getLocalConfig, (_payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return this.coordinator.handleGetLocalConfig()
      }),
      transport.on(LauncherWidgetEvents.setLocalConfig, async (payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return await this.coordinator.handleSetLocalConfig(payload)
      }),
      transport.on(LauncherWidgetEvents.searchWeatherCities, async (payload, context) => {
        assertHostOwnedLauncherWidgets(context)
        return await this.coordinator.handleSearchWeatherCities(payload)
      })
    )
  }

  private registerVisibilityHooks(): void {
    const syncVisible = (visible: boolean): void => {
      this.coordinator.setNativeVisibility(visible)
    }

    const onShown = (): void => syncVisible(true)
    const onHidden = (): void => syncVisible(false)

    touchEventBus.on(MainEvents.COREBOX_WINDOW_SHOWN, onShown)
    touchEventBus.on(MainEvents.COREBOX_WINDOW_HIDDEN, onHidden)
    const disposeManagerVisibility = coreBoxManager.onVisibilityChange(syncVisible)

    // Sync initial native visibility (always false at startup for prewarmed hidden CoreBox).
    const currentWin = windowManager.current?.window
    syncVisible(Boolean(currentWin && !currentWin.isDestroyed() && currentWin.isVisible()))

    this.lifecycleDisposers.push(
      () => touchEventBus.off(MainEvents.COREBOX_WINDOW_SHOWN, onShown),
      () => touchEventBus.off(MainEvents.COREBOX_WINDOW_HIDDEN, onHidden),
      disposeManagerVisibility
    )
  }

  private registerSettingsObserver(): void {
    if (!isMainStorageReady()) return
    try {
      const disposeStorage = subscribeMainConfig(StorageList.APP_SETTING, () => {
        this.coordinator.handleSettingsChanged()
      })
      this.lifecycleDisposers.push(disposeStorage)
    } catch (error) {
      moduleLog.warn('Failed to subscribe to APP_SETTING for LauncherWidgets', { error })
    }
  }

  private registerManageWidgetsProvider(): void {
    if (this.manageProvider) return
    this.manageProvider = new ManageWidgetsSearchProvider({
      isEnabled: () => this.settingsStore.isEnabled(),
      openManageWidgets: () => this.navigator.openManageWidgets()
    })
    try {
      searchEngineCore.registerProvider(this.manageProvider)
    } catch (error) {
      moduleLog.warn('Failed to register ManageWidgetsSearchProvider', { error })
      this.manageProvider = null
    }
  }

  private deliverSnapshotPush(payload: LauncherWidgetSnapshotPushPayload): void {
    const transport = this.transport
    if (!transport) return

    const deliveredWindowIds = new Set<number>()
    for (const touchWin of windowManager.windows) {
      const win = touchWin.window
      if (!win || win.isDestroyed() || !win.isVisible()) continue
      try {
        transport.broadcastToWindow(win.id, LauncherWidgetEvents.snapshotPush, payload)
        deliveredWindowIds.add(win.webContents.id)
      } catch {
        // Window may close between check and broadcast.
      }
    }

    const sender = this.lastSubscriberSender
    if (sender && !sender.isDestroyed() && !deliveredWindowIds.has(sender.id)) {
      try {
        transport.notifyTo(sender, LauncherWidgetEvents.snapshotPush, payload)
      } catch {
        this.lastSubscriberSender = null
      }
    }
  }

  private deliverLayoutChanged(payload: LauncherWidgetLayoutChangedPayload): void {
    const transport = this.transport
    if (!transport) return

    // 1. Main window (Settings / Widget Gallery)
    try {
      transport.broadcast(LauncherWidgetEvents.layoutChanged, payload)
    } catch {
      // Main window may not be created/open during silent start.
    }

    // 2. All live CoreBox windows (note: `transport.broadcast` targets main window only)
    for (const touchWin of windowManager.windows) {
      const win = touchWin.window
      if (!win || win.isDestroyed()) continue
      try {
        transport.broadcastToWindow(win.id, LauncherWidgetEvents.layoutChanged, payload)
      } catch {
        // Ignore teardown race.
      }
    }
  }
}

export const launcherWidgetsModule = new LauncherWidgetsModule()
