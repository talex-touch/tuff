import type { ModuleInitContext } from '@talex-touch/utils'
import type { BrowserWorkspaceSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import type { BrowserGuestContextMenuOptions } from './context-menu'
import { StorageList } from '@talex-touch/utils'
import { normalizeBrowserWorkspaceSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { app, Menu, nativeTheme, session, WebContentsView } from 'electron'
import { isBetaFeatureEnabled } from '../../../shared/beta-features'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { t } from '../../utils/i18n-helper'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { coreBoxManager } from '../box-tool/core-box/manager'
import {
  getCoreBoxWindow,
  windowManager as coreBoxWindowManager
} from '../box-tool/core-box/window'
import { getMainConfig, saveMainConfig, subscribeMainConfig, useMainStorage } from '../storage'
import { resolveAppConfigBackend } from '../storage/app-config-repository'
import { BROWSER_WORKSPACE_STORAGE_KEY } from '../storage/main-storage-registry'
import { BrowserAdblockService } from './adblock-service'
import { TUFF_BROWSER_PARTITION } from './constants'
import { dispatchBrowserSelectionToCoreBox, resolveBrowserContextMenuLabels } from './context-menu'
import { BrowserDarkModeService } from './dark-mode-service'
import { registerBrowserHandlers } from './handlers'
import { secureBrowserSession } from './policy'
import { BrowserProtectionController } from './protection-controller'
import { SideBrowserManager } from './side-browser-manager'
import { BrowserWorkspaceManager } from './workspace-manager'

const browserLog = createLogger('Browser')

// Local-only: intentionally absent from sync's explicit SYNC_STORAGE_KEYS allowlist.
export { BROWSER_WORKSPACE_STORAGE_KEY } from '../storage/main-storage-registry'
export { TUFF_BROWSER_PARTITION }
export { secureBrowserSession } from './policy'
export type { SecureBrowserSessionOptions } from './policy'

export class BrowserModule extends BaseModule<TalexEvents> {
  static key = Symbol.for('Browser')
  private manager: BrowserWorkspaceManager | null = null
  private sideManager: SideBrowserManager | null = null
  private adblockService: BrowserAdblockService | null = null
  private darkModeService: BrowserDarkModeService | null = null
  private protectionController: BrowserProtectionController | null = null
  private disposers: Array<() => void> = []

  constructor() {
    super(BrowserModule.key, { create: false })
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): void {
    const runtime = resolveMainRuntime(ctx, 'BrowserModule.onInit')
    const owner = runtime.window?.window
    if (!owner || owner.isDestroyed()) throw new Error('BROWSER_MAIN_WINDOW_UNAVAILABLE')
    if (resolveAppConfigBackend() !== 'sqlite') throw new Error('BROWSER_SQLITE_REQUIRED')
    const storage = useMainStorage()
    const initialAppSetting = getMainConfig(StorageList.APP_SETTING)
    const initialFeatureEnabled = isBetaFeatureEnabled(initialAppSetting, 'browserWorkspace')
    const initialProtectionSettings = normalizeBrowserWorkspaceSettings(
      initialAppSetting?.browserWorkspace
    )

    let protectionController: BrowserProtectionController | null = null
    const adblockService = new BrowserAdblockService({
      enabled: initialProtectionSettings.adblock.enabled,
      disabledHosts: initialProtectionSettings.adblock.disabledHosts,
      customRules: initialProtectionSettings.adblock.customRules,
      featureEnabled: initialFeatureEnabled,
      onCountsChanged: () => {
        protectionController?.notifyRuntimeChange(true)
      }
    })
    const darkModeService = new BrowserDarkModeService({
      mode: initialProtectionSettings.darkMode.mode,
      excludedHosts: initialProtectionSettings.darkMode.excludedHosts,
      featureEnabled: initialFeatureEnabled,
      isHostDark: () => nativeTheme.shouldUseDarkColors,
      subscribeHostDark: (listener) => {
        const onUpdated = () => listener(nativeTheme.shouldUseDarkColors)
        nativeTheme.on('updated', onUpdated)
        return () => {
          nativeTheme.removeListener('updated', onUpdated)
        }
      },
      onStateChanged: () => {
        protectionController?.notifyRuntimeChange(false)
      }
    })
    protectionController = new BrowserProtectionController({
      adblock: adblockService,
      darkMode: darkModeService,
      onPersistSettings: (nextSettings: BrowserWorkspaceSettings) => {
        try {
          const current = getMainConfig(StorageList.APP_SETTING)
          saveMainConfig(StorageList.APP_SETTING, {
            ...current,
            browserWorkspace: nextSettings
          })
        } catch (error) {
          browserLog.warn('Failed to persist browser workspace protection settings', { error })
        }
      },
      onChanged: (state) => {
        if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
          runtime.transport.notifyTo(owner.webContents, BrowserEvents.protectionChanged, state)
        }
      }
    })
    this.adblockService = adblockService
    this.darkModeService = darkModeService
    this.protectionController = protectionController

    const unsubscribeAppSetting = subscribeMainConfig(StorageList.APP_SETTING, (nextAppSetting) => {
      const featureEnabled = isBetaFeatureEnabled(nextAppSetting, 'browserWorkspace')
      protectionController?.setFeatureEnabled(featureEnabled)
      protectionController?.applyPersistedSettings(nextAppSetting?.browserWorkspace)
    })
    this.disposers.push(unsubscribeAppSetting)

    // Dedicated persistent browsing partition. Saved pages are in the existing SQLite config;
    // web cookies and permissions stay in this partition and never enter the application session.
    const browserSession = session.fromPartition(TUFF_BROWSER_PARTITION)
    this.disposers.push(
      secureBrowserSession(browserSession, {
        shouldBlockRequest: (details) => adblockService.shouldBlockRequest(details)
      })
    )
    const createView = () =>
      new WebContentsView({
        webPreferences: buildWindowWebPreferences('app', {
          session: browserSession,
          navigateOnDragDrop: false,
          safeDialogs: true
        })
      })
    const contextMenu: BrowserGuestContextMenuOptions = {
      popupMenu: (template, targetOwner) => {
        if (targetOwner.isDestroyed()) return
        Menu.buildFromTemplate(template).popup({ window: targetOwner })
      },
      resolveLabels: () => resolveBrowserContextMenuLabels(t),
      onSelectionAiAction: async (action, selectionText) => {
        const delivered = await dispatchBrowserSelectionToCoreBox(action, selectionText, {
          triggerCoreBox: () => coreBoxManager.trigger(true, { triggeredByShortcut: true }),
          getCoreBoxWindow,
          ensureCoreBoxWindow: () => coreBoxWindowManager.ensureCreated(),
          notifyTo: (webContents, event, payload) =>
            runtime.transport.notifyTo(webContents, event, payload)
        })
        if (!delivered) {
          browserLog.warn('Browser selection AI action could not be delivered to CoreBox', {
            meta: { action }
          })
        }
      },
      onError: (action, error) => {
        browserLog.warn('Browser selection AI action failed', {
          error,
          meta: { action }
        })
      },
      onMenuError: (error) => {
        browserLog.warn('Browser guest context menu failed', { error })
      }
    }
    const manager = new BrowserWorkspaceManager(
      {
        owner,
        createView,
        persist: async (state) => {
          const result = await storage.saveConfigDurable(BROWSER_WORKSPACE_STORAGE_KEY, state, {
            force: true
          })
          if (!result.success) throw new Error('BROWSER_PERSIST_FAILED')
        },
        focusAddress: () => {
          runtime.transport.notifyTo(owner.webContents, BrowserEvents.focusAddress, undefined)
        },
        notify: (state) => {
          runtime.transport.notifyTo(owner.webContents, BrowserEvents.changed, state)
        },
        notifySnapshot: (tabId, snapshot) => {
          runtime.transport.notifyTo(owner.webContents, BrowserEvents.snapshot, { tabId, snapshot })
        },
        contextMenu,
        adblock: adblockService,
        darkMode: darkModeService
      },
      storage.getConfig(BROWSER_WORKSPACE_STORAGE_KEY)
    )
    const sideManager = new SideBrowserManager({
      owner,
      createView,
      notify: (state) => {
        runtime.transport.notifyTo(owner.webContents, BrowserEvents.sideChanged, state)
      },
      notifySnapshot: (snapshot) => {
        runtime.transport.notifyTo(owner.webContents, BrowserEvents.sideSnapshot, { snapshot })
      },
      contextMenu,
      adblock: adblockService,
      darkMode: darkModeService
    })
    this.manager = manager
    this.sideManager = sideManager
    this.disposers.push(
      registerBrowserHandlers(runtime.transport, owner, manager, sideManager, protectionController)
    )
    const quit = () => {
      protectionController?.dispose()
      darkModeService.dispose()
      adblockService.dispose()
      sideManager.dispose()
      void manager.dispose()
    }
    app.on('before-quit', quit)
    this.disposers.push(() => app.removeListener('before-quit', quit))
  }

  async onDestroy(): Promise<void> {
    for (const dispose of this.disposers.splice(0).reverse()) dispose()
    this.protectionController?.dispose()
    this.protectionController = null
    this.darkModeService?.dispose()
    this.darkModeService = null
    this.adblockService?.dispose()
    this.adblockService = null
    this.sideManager?.dispose()
    this.sideManager = null
    await this.manager?.dispose()
    this.manager = null
  }
}

export const browserModule = new BrowserModule()
