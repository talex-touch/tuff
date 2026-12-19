import type { ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { CoreBoxLayoutUpdateRequest } from '@talex-touch/utils/transport/events/types'
import { TalexEvents, touchEventBus } from '../../../core/eventbus/touch-event'
import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import {
  clearRegisteredMainRuntime,
  maybeGetRegisteredMainRuntime,
  registerMainRuntime,
  resolveMainRuntime
} from '../../../core/runtime-accessor'
import { createLogger } from '../../../utils/logger'
import { devProcessManager } from '../../../utils/dev-process-manager'
import { perfMonitor } from '../../../utils/perf-monitor'
import { BaseModule } from '../../abstract-base-module'
import { shortcutModule } from '../../global-shortcon'
import { getMainConfig, onboardingGate } from '../../storage'
import {
  COREBOX_DETACH_DEFAULT_ACCELERATOR,
  COREBOX_DETACH_SHORTCUT_ID,
  COREBOX_TOGGLE_DEFAULT_ACCELERATOR,
  COREBOX_TOGGLE_LEGACY_DEFAULT_ACCELERATORS,
  COREBOX_TOGGLE_SHORTCUT_ID,
  COREBOX_TRANSFER_DEFAULT_ACCELERATOR,
  COREBOX_TRANSFER_SHORTCUT_ID
} from '../../../../shared/corebox-shortcut'
import SearchEngineCore from '../search-engine/search-core'
import { searchLogger } from '../search-engine/search-logger'
import { ipcManager } from './ipc'
import { coreBoxManager } from './manager'
import { metaOverlayManager } from './meta-overlay'
import { COREBOX_MIN_HEIGHT, windowManager } from './window'

const coreBoxLog = createLogger('CoreBox')
const SEARCH_DIAGNOSTICS_BURST_DURATION_MS = 30_000
const COREBOX_SHORTCUT_OWNER = 'module.corebox'
const COREBOX_SHORTCUT_CLOSE_GRACE_MS = 160

export { getCoreBoxWindow } from './window'

let lastScreenId: number | undefined
let lastShortcutOpenAt = 0

const getCoreBoxRuntimeOrNull = () => maybeGetRegisteredMainRuntime<TalexEvents>('core-box')

const isAppQuitting = (): boolean => getCoreBoxRuntimeOrNull()?.app.isQuitting === true

export class CoreBoxModule extends BaseModule {
  static key: symbol = Symbol.for('CoreBox')
  name: ModuleKey = CoreBoxModule.key

  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private disposeLagBurstSubscription: (() => void) | null = null
  private beforeModulesUnloadListener: (() => Promise<void>) | null = null

  private pendingLayoutUpdate: CoreBoxLayoutUpdateRequest | null = null
  private pendingLayoutContext: Pick<HandlerContext, 'sender'> | undefined
  private layoutApplyTimer: NodeJS.Timeout | null = null

  constructor() {
    super(CoreBoxModule.key, {
      create: false
    })
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const runtime = registerMainRuntime('core-box', resolveMainRuntime(ctx, 'CoreBoxModule.onInit'))
    await (runtime.moduleManager ?? ctx.manager).loadModule(SearchEngineCore)
    await searchLogger.init()
    this.disposeLagBurstSubscription = perfMonitor.onSevereLagBurst((event) => {
      searchLogger.enableBurst(SEARCH_DIAGNOSTICS_BURST_DURATION_MS, 'event-loop-severe-lag')
      coreBoxLog.warn('Auto-enabled search diagnostics burst after severe event-loop lag', {
        meta: {
          lagMs: event.latestLagMs,
          thresholdMs: event.thresholdMs,
          windowMs: event.windowMs,
          cooldownMs: event.cooldownMs,
          triggerCount: event.triggerCount
        }
      })
    })

    this.transport = runtime.transport
    this.registerTransportHandlers()

    ipcManager.register()

    // CoreBox is latency-critical; keep its hidden renderer prewarmed during startup.
    await windowManager.ensureCreated()

    this.beforeModulesUnloadListener = () => windowManager.stopFocusDiagnosticsForShutdown()
    touchEventBus.on(TalexEvents.BEFORE_MODULES_UNLOAD, this.beforeModulesUnloadListener)

    shortcutModule.registerMainShortcut(
      COREBOX_TOGGLE_SHORTCUT_ID,
      COREBOX_TOGGLE_DEFAULT_ACCELERATOR,
      () => {
        const admission = onboardingGate.evaluate()
        if (admission.state !== 'allowed') {
          coreBoxManager.trigger(true, { triggeredByShortcut: true })
          const mainWindow = getCoreBoxRuntimeOrNull()?.app.window.window
          if (
            admission.state === 'blocked' &&
            mainWindow &&
            !mainWindow.isDestroyed() &&
            this.transport
          ) {
            void this.transport
              .sendToWindow(mainWindow.id, CoreBoxEvents.beginner.shortcutTriggered, undefined)
              .catch((error) => {
                coreBoxLog.warn('Failed to notify beginner shortcut event', { error })
              })
          }
          return
        }

        // During a Settings guide replay (`beginner.init === true` with `Done.vue` mounted and
        // Main Window focused), route the CoreBox shortcut to the interactive shortcut tutorial.
        const appSettingConfig = getMainConfig(StorageList.APP_SETTING) as
          | { beginner?: { shortcutArmed?: boolean } }
          | undefined
        const mainWindow = getCoreBoxRuntimeOrNull()?.app.window.window
        if (
          appSettingConfig?.beginner?.shortcutArmed === true &&
          mainWindow &&
          !mainWindow.isDestroyed() &&
          !mainWindow.webContents?.isCrashed?.() &&
          mainWindow.isFocused() &&
          this.transport
        ) {
          void this.transport
            .sendToWindow(mainWindow.id, CoreBoxEvents.beginner.shortcutTriggered, undefined)
            .catch((error) => {
              coreBoxLog.warn('Failed to notify beginner shortcut event', { error })
            })
          return
        }

        const curScreen = windowManager.getCurScreen()

        const currentWindow = windowManager.current
        const isWindowVisible =
          currentWindow && !currentWindow.window.isDestroyed() && currentWindow.window.isVisible()

        if (isWindowVisible && currentWindow) {
          if (Date.now() - lastShortcutOpenAt < COREBOX_SHORTCUT_CLOSE_GRACE_MS) {
            coreBoxManager.trigger(true, { triggeredByShortcut: true, screen: curScreen })
            lastScreenId = curScreen.id
            return
          }

          if (lastScreenId === curScreen.id) {
            coreBoxManager.trigger(false)
          } else {
            windowManager.updatePosition(currentWindow, curScreen)
            lastScreenId = curScreen.id
            lastShortcutOpenAt = Date.now()
            coreBoxManager.trigger(true, { triggeredByShortcut: true, screen: curScreen })
          }
        } else {
          // Pass triggeredByShortcut flag when opening CoreBox via shortcut
          coreBoxManager.trigger(true, { triggeredByShortcut: true, screen: curScreen })
          lastShortcutOpenAt = Date.now()
          lastScreenId = curScreen.id
        }
      },
      {
        enabled: true,
        owner: COREBOX_SHORTCUT_OWNER,
        // A binding still on the old ⌘E default moves to ⌥Space; one the user changed stays.
        legacyDefaultAccelerators: COREBOX_TOGGLE_LEGACY_DEFAULT_ACCELERATORS,
        // No other key stands in when ⌥Space cannot be had: the OS refuses it (Windows does while
        // another app, e.g. PowerToys Run, holds it), or a built-in shortcut stored before CoreBox
        // is set to it. CoreBox is left without a key, and the user is told once per launch.
        unavailableNotice: {
          titleKey: 'notifications.coreBoxShortcutUnavailableTitle',
          refusedBodyKey: 'notifications.coreBoxShortcutRefusedBody',
          conflictBodyKey: 'notifications.coreBoxShortcutConflictBody',
          conflictNamedBodyKey: 'notifications.coreBoxShortcutConflictNamedBody'
        }
      }
    )
    shortcutModule.registerWindowShortcut(
      COREBOX_DETACH_SHORTCUT_ID,
      COREBOX_DETACH_DEFAULT_ACCELERATOR,
      {
        enabled: true,
        owner: COREBOX_SHORTCUT_OWNER
      }
    )
    shortcutModule.registerWindowShortcut(
      COREBOX_TRANSFER_SHORTCUT_ID,
      COREBOX_TRANSFER_DEFAULT_ACCELERATOR,
      {
        enabled: true,
        owner: COREBOX_SHORTCUT_OWNER
      }
    )

    coreBoxLog.success('Core-box module initialized')
  }

  async onDestroy(): Promise<void> {
    shortcutModule.unregisterMainShortcut(COREBOX_TOGGLE_SHORTCUT_ID)
    shortcutModule.unregisterWindowShortcut(COREBOX_DETACH_SHORTCUT_ID)
    shortcutModule.unregisterWindowShortcut(COREBOX_TRANSFER_SHORTCUT_ID)

    if (this.beforeModulesUnloadListener) {
      touchEventBus.off(TalexEvents.BEFORE_MODULES_UNLOAD, this.beforeModulesUnloadListener)
      this.beforeModulesUnloadListener = null
    }

    if (this.disposeLagBurstSubscription) {
      this.disposeLagBurstSubscription()
      this.disposeLagBurstSubscription = null
    }

    if (this.layoutApplyTimer) {
      clearTimeout(this.layoutApplyTimer)
      this.layoutApplyTimer = null
    }

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.transportDisposers = []
    this.transport = null

    searchLogger.destroy()
    ipcManager.unregister()
    coreBoxManager.destroy()
    windowManager.stopAppSettingSubscription()
    clearRegisteredMainRuntime('core-box')
  }

  private registerTransportHandlers(): void {
    if (!this.transport) return

    this.transportDisposers.push(
      this.transport.on(CoreBoxEvents.layout.update, (payload, context) => {
        this.queueLayoutUpdate(payload, context)
      })
    )
  }

  private queueLayoutUpdate(
    payload: CoreBoxLayoutUpdateRequest,
    context?: Pick<HandlerContext, 'sender'>
  ): void {
    this.pendingLayoutUpdate = payload
    this.pendingLayoutContext = context

    if (this.layoutApplyTimer) return

    this.layoutApplyTimer = setTimeout(() => {
      this.layoutApplyTimer = null
      const next = this.pendingLayoutUpdate
      const nextContext = this.pendingLayoutContext
      this.pendingLayoutUpdate = null
      this.pendingLayoutContext = undefined
      if (!next) return
      this.applyLayoutUpdate(next, nextContext)
    }, 16)
  }

  private shouldLogLayout(): boolean {
    try {
      const appSetting = getMainConfig(StorageList.APP_SETTING) as AppSetting
      return appSetting?.searchEngine?.logsEnabled || appSetting?.diagnostics?.verboseLogs
    } catch {
      return false
    }
  }

  private resolveLayoutTarget(context?: Pick<HandlerContext, 'sender'>) {
    const senderId = context?.sender?.id
    if (typeof senderId === 'number') {
      const matched = windowManager.windows.find((item) => item.window.webContents.id === senderId)
      if (matched) return matched
    }

    return windowManager.current
  }

  private applyLayoutUpdate(
    payload: CoreBoxLayoutUpdateRequest,
    context?: Pick<HandlerContext, 'sender'>
  ): void {
    const logEnabled = this.shouldLogLayout()
    if (isAppQuitting() || devProcessManager.isShuttingDownProcess()) {
      if (logEnabled) {
        coreBoxLog.info('Layout update skipped (application is quitting)')
      }
      return
    }

    if (coreBoxManager.isUIMode) {
      if (logEnabled) {
        coreBoxLog.info('Layout update skipped (UI mode active)', {
          meta: {
            height: Number(payload.height),
            resultCount: Number(payload.resultCount),
            loading: payload.loading === true,
            recommendationPending: payload.recommendationPending === true,
            activationCount: Number(payload.activationCount),
            source: String(payload.source ?? '')
          }
        })
      }
      return
    }

    const currentWindow = this.resolveLayoutTarget(context)
    if (!currentWindow || currentWindow.window.isDestroyed()) {
      if (logEnabled) {
        coreBoxLog.info('Layout update skipped (no window)', {
          meta: {
            height: Number(payload.height),
            resultCount: Number(payload.resultCount),
            loading: payload.loading === true,
            recommendationPending: payload.recommendationPending === true,
            activationCount: Number(payload.activationCount),
            source: String(payload.source ?? '')
          }
        })
      }
      return
    }

    if (!currentWindow.window.isVisible()) {
      if (logEnabled) {
        coreBoxLog.info('Layout update skipped (window hidden)', {
          meta: {
            height: Number(payload.height),
            resultCount: Number(payload.resultCount),
            loading: payload.loading === true,
            recommendationPending: payload.recommendationPending === true,
            activationCount: Number(payload.activationCount),
            source: String(payload.source ?? '')
          }
        })
      }
      return
    }

    // The ⌘K panel is sized to the window it opened in; resizing under it would clip it. The
    // latest update is replayed when the panel closes, in place of the pre-open height.
    if (metaOverlayManager.holdLayoutUpdate(() => this.applyLayoutUpdate(payload, context))) {
      if (logEnabled) {
        coreBoxLog.info('Layout update held (MetaOverlay open)', {
          meta: {
            height: Number(payload.height),
            resultCount: Number(payload.resultCount),
            source: String(payload.source ?? '')
          }
        })
      }
      return
    }

    const activationCount = Number.isFinite(payload.activationCount)
      ? Math.max(0, payload.activationCount)
      : 0
    const resultCount = Number.isFinite(payload.resultCount) ? Math.max(0, payload.resultCount) : 0
    const loading = payload.loading === true
    const recommendationPending = payload.recommendationPending === true
    const forceMax = payload.forceMax === true

    if (logEnabled) {
      coreBoxLog.info('Layout update received', {
        meta: {
          height: Number(payload.height),
          resultCount,
          activationCount,
          loading,
          recommendationPending,
          forceMax,
          source: String(payload.source ?? '')
        }
      })
    }

    if (forceMax) {
      if (logEnabled) {
        coreBoxLog.info('Layout update: expand (force max)', {
          meta: {
            activationCount,
            resultCount
          }
        })
      }
      coreBoxManager.expand({ forceMax: true })
      return
    }

    if (activationCount > 0 && resultCount > 0) {
      if (logEnabled) {
        coreBoxLog.info('Layout update: expand (activation + results)', {
          meta: {
            activationCount,
            resultCount
          }
        })
      }
      coreBoxManager.expand({ forceMax: true })
      return
    }

    const safeHeight = Math.max(
      COREBOX_MIN_HEIGHT,
      Math.min(Number(payload.height) || COREBOX_MIN_HEIGHT, 600)
    )
    const hasVisibleEmptyState = resultCount === 0 && safeHeight > COREBOX_MIN_HEIGHT
    const shouldCollapse =
      resultCount === 0 && !loading && !recommendationPending && !hasVisibleEmptyState
    if (shouldCollapse) {
      if (logEnabled) {
        coreBoxLog.info('Layout update: shrink (empty, idle)', {
          meta: {
            resultCount,
            loading,
            recommendationPending
          }
        })
      }
      coreBoxManager.shrink()
      return
    }

    // When waiting for data, keep compact size stable unless the renderer has
    // already measured a visible search state that needs room.
    if (resultCount === 0 && (loading || recommendationPending) && !hasVisibleEmptyState) {
      if (logEnabled) {
        coreBoxLog.info('Layout update: skip (pending)', {
          meta: {
            loading,
            recommendationPending
          }
        })
      }
      return
    }

    // Guard: if UI has results but height measurement isn't ready, skip this update.
    if (resultCount > 0 && safeHeight <= COREBOX_MIN_HEIGHT) {
      if (logEnabled) {
        coreBoxLog.info('Layout update: skip (height not ready)', {
          meta: {
            safeHeight,
            resultCount
          }
        })
      }
      return
    }

    if (safeHeight > COREBOX_MIN_HEIGHT && coreBoxManager.isCollapsed) {
      coreBoxManager.markExpanded()
    }

    windowManager.setHeight(safeHeight, currentWindow)
    if (logEnabled) {
      coreBoxLog.info('Layout update: setHeight', {
        meta: {
          safeHeight
        }
      })
    }
  }
}

const coreBoxModule = new CoreBoxModule()

export { coreBoxModule }
