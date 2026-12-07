import type { ModuleDestroyContext, ModuleInitContext } from '@talex-touch/utils'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TalexEvents } from '../core/eventbus/touch-event'

const hoisted = vi.hoisted(() => ({
  browserServerStart: vi.fn(async () => '127.0.0.1:45123'),
  browserServerDispose: vi.fn(async () => undefined),
  browserInstallerGetState: vi.fn(async () => ({
    installed: true,
    extensionDirectory: '/tmp/ext',
    browsers: []
  })),
  browserInstallerSetEndpoint: vi.fn(async () => undefined),
  browserInstallerClearEndpoint: vi.fn(async () => undefined),
  subscribeCallbacks: [] as Array<(settings: unknown) => void>,
  appSettingValue: {
    betaFeatures: {
      browserWorkspace: false,
      screenshot: false,
      voiceDictation: false,
      voiceQuickEdit: false,
      omniPanel: false,
      secretVault: false,
      herdrRuntime: true
    },
    dev: { advancedSettings: false }
  }
}))

vi.mock('../core/runtime-accessor', () => ({
  resolveMainRuntime: (ctx: { runtime?: unknown }) => ctx.runtime
}))

vi.mock('../core/touch-window', () => ({
  TouchWindow: vi.fn()
}))

vi.mock('./ai/ai-orchestrator-store', () => ({
  aiOrchestratorStore: { listImportedItems: vi.fn(async () => []) }
}))

vi.mock('./ai/skill-local-sources', () => ({
  listEnabledLocalSkills: vi.fn(async () => [])
}))

vi.mock('./mcp-host', () => ({
  mcpHostModule: { getActiveServerConfig: () => null }
}))

vi.mock('./tool-gateway', () => ({
  toolGatewayModule: {
    createRegistry: () => new Map(),
    requestConfirmation: vi.fn()
  }
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/tuff-lazy-guard-test',
    getAppPath: () => '/tmp/tuff-lazy-guard-test',
    isPackaged: false
  },
  BrowserWindow: vi.fn(),
  clipboard: { writeText: vi.fn(), writeImage: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  nativeImage: { createFromBuffer: vi.fn() },
  nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), removeListener: vi.fn() },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
  session: { fromPartition: vi.fn() },
  shell: { openExternal: vi.fn(async () => {}), showItemInFolder: vi.fn() },
  systemPreferences: {
    getMediaAccessStatus: vi.fn(() => 'granted'),
    askForMediaAccess: vi.fn(async () => true),
    isTrustedAccessibilityClient: vi.fn(() => false)
  },
  webContents: { fromId: vi.fn(() => null) }
}))

vi.mock('./browser-connection/server', () => ({
  BrowserConnectionServer: class MockBrowserConnectionServer {
    start = hoisted.browserServerStart
    dispose = hoisted.browserServerDispose
  }
}))

vi.mock('./browser-connection/installer', () => ({
  BrowserBridgeInstaller: class MockBrowserBridgeInstaller {
    getState = hoisted.browserInstallerGetState
    setEndpoint = hoisted.browserInstallerSetEndpoint
    clearEndpoint = hoisted.browserInstallerClearEndpoint
    install = vi.fn(async () => ({ installed: true }))
  }
}))

vi.mock('./storage', () => ({
  isMainStorageReady: () => true,
  getMainConfig: () => hoisted.appSettingValue,
  saveMainConfig: vi.fn(),
  subscribeMainConfig: vi.fn((_key: unknown, cb: (settings: unknown) => void) => {
    hoisted.subscribeCallbacks.push(cb)
    return () => {
      const idx = hoisted.subscribeCallbacks.indexOf(cb)
      if (idx >= 0) hoisted.subscribeCallbacks.splice(idx, 1)
    }
  }),
  waitForMainStorageReady: vi.fn(async () => ({ state: 'ready' })),
  useMainStorage: () => ({
    getConfig: () => undefined,
    saveConfigDurable: vi.fn(async () => ({ success: true, version: 1 }))
  })
}))

vi.mock('./storage/app-config-repository', () => ({
  resolveAppConfigBackend: () => 'sqlite'
}))

import { A2AHostModule } from './a2a-host'
import { BrowserConnectionModule } from './browser-connection'
import { MacCalendarModule } from './mac-calendar'
import { MacShortcutsModule } from './mac-shortcuts'
import { QuickCameraModule } from './quick-camera'
import { SecretVaultModule } from './secret-vault'
import {
  OPT_IN_FEATURE_LAZY_CONTRACTS,
  StartupLazyGuard,
  evaluateOptInFeatureStartup,
  shouldAllowOptionalModuleBackgroundWork,
  type OptInFeatureId
} from './startup-lazy-guard'

const dummyDestroyCtx = {} as ModuleDestroyContext<TalexEvents>

function createMockRuntimeCtx() {
  const registered = new Set<string>()
  const transport = {
    on: (event: unknown, _handler: (payload: never, context: never) => unknown) => {
      const name =
        typeof event === 'string'
          ? event
          : typeof event === 'object' &&
              event !== null &&
              'toEventName' in event &&
              typeof (event as { toEventName?: unknown }).toEventName === 'function'
            ? (event as { toEventName: () => string }).toEventName()
            : 'unknown'
      registered.add(name)
      return () => {
        registered.delete(name)
      }
    },
    notifyTo: vi.fn()
  }
  const ownerWindow = {
    isDestroyed: () => false,
    webContents: {
      id: 1,
      isDestroyed: () => false
    }
  }
  return {
    registered,
    transport,
    ctx: {
      runtime: {
        app: { rootPath: '/tmp/tuff-lazy-guard-test' },
        channel: { keyManager: {} },
        window: { window: ownerWindow },
        transport
      }
    } as unknown as ModuleInitContext<TalexEvents>
  }
}

describe('StartupLazyGuard policy & audit', () => {
  it('enforces zero background timers, polling, helpers, and prewarm for all disabled opt-in features', () => {
    const freshDefaults = {
      appSettings: {
        betaFeatures: {
          browserWorkspace: false,
          screenshot: false,
          voiceDictation: false,
          voiceQuickEdit: false,
          omniPanel: false,
          secretVault: false,
          herdrRuntime: true
        },
        dev: { advancedSettings: false }
      },
      mcpHost: { enabled: false },
      a2aHost: { enabled: false },
      macCalendar: { enabled: false, showInMenuBar: false },
      macShortcuts: { enabled: false },
      floatingNotes: { enabled: false }
    }

    const allFeatures = Object.keys(OPT_IN_FEATURE_LAZY_CONTRACTS) as OptInFeatureId[]
    expect(allFeatures).toEqual(
      expect.arrayContaining([
        'browserWorkspace',
        'screenshot',
        'voiceDictation',
        'omniPanel',
        'secretVault',
        'mcpHost',
        'a2aHost',
        'macCalendar',
        'macShortcuts',
        'quickCamera',
        'floatingNotes'
      ])
    )

    for (const featureId of allFeatures) {
      const decision = evaluateOptInFeatureStartup(featureId, freshDefaults)
      expect(decision.enabled).toBe(false)
      expect(decision.allowBackgroundTimers).toBe(false)
      expect(decision.allowPolling).toBe(false)
      expect(decision.allowEagerHelper).toBe(false)
      expect(decision.allowRendererPrewarm).toBe(false)
      expect(shouldAllowOptionalModuleBackgroundWork(featureId, freshDefaults)).toBe(false)
    }

    const guard = new StartupLazyGuard()
    const cleanReport = guard.auditAfterBootstrap(freshDefaults, {
      isPollingTaskRegistered: () => false
    })
    expect(cleanReport.passed).toBe(true)
    expect(cleanReport.violations).toEqual([])
    expect(cleanReport.disabledFeatures).toHaveLength(allFeatures.length)
  })

  it('detects polling, timer, helper, and renderer pre-warming violations for disabled features', () => {
    const guard = new StartupLazyGuard()
    const report = guard.auditAfterBootstrap(
      {
        appSettings: {
          betaFeatures: {
            browserWorkspace: false,
            screenshot: false,
            voiceDictation: false,
            voiceQuickEdit: false,
            omniPanel: false,
            secretVault: false,
            herdrRuntime: true
          },
          dev: { advancedSettings: false }
        }
      },
      {
        isPollingTaskRegistered: (id) => id === 'voice-records.retention-cleanup',
        activeBackgroundTimersByFeature: { macCalendar: 1 },
        activeHelperProcessesByFeature: { macShortcuts: ['shortcuts'] },
        prewarmedWindowsByFeature: { quickCamera: ['QuickCameraWindow'] }
      }
    )

    expect(report.passed).toBe(false)
    expect(report.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ featureId: 'voiceDictation', kind: 'polling-registered' }),
        expect.objectContaining({ featureId: 'macCalendar', kind: 'background-timer' }),
        expect.objectContaining({ featureId: 'macShortcuts', kind: 'eager-helper-process' }),
        expect.objectContaining({ featureId: 'quickCamera', kind: 'renderer-prewarm' })
      ])
    )
  })
})

describe('Disabled opt-in modules allocate zero timers, polling, subprocesses, or prewarmed windows', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    hoisted.browserServerStart.mockClear()
    hoisted.browserServerDispose.mockClear()
    hoisted.browserInstallerSetEndpoint.mockClear()
    hoisted.browserInstallerClearEndpoint.mockClear()
    hoisted.subscribeCallbacks.length = 0
  })

  it('MacCalendarModule, MacShortcutsModule, QuickCameraModule, A2AHostModule, SecretVaultModule, and disabled BrowserConnectionModule stay completely idle on init', async () => {
    vi.useFakeTimers()
    const previousResourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
      .resourcesPath
    Object.defineProperty(process, 'resourcesPath', {
      value: '/tmp/tuff-lazy-guard-resources',
      configurable: true
    })
    try {
      const pollingRegisterSpy = vi.spyOn(PollingService.getInstance(), 'register')

      const calendarExec = vi.fn()
      const shortcutsExec = vi.fn()
      const cameraCreateWindow = vi.fn()
      const a2aStartServer = vi.fn()
      const vaultStartBridge = vi.fn()
      const { ctx, transport } = createMockRuntimeCtx()

      const calendar = new MacCalendarModule({
        platform: 'darwin',
        execFileFn: calendarExec,
        storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
        trayTarget: { setMeetingSummaryTitle: vi.fn() },
        registerSearchProvider: vi.fn(),
        unregisterSearchProvider: vi.fn(),
        transport
      })
      const shortcuts = new MacShortcutsModule({
        platform: 'darwin',
        execFileFn: shortcutsExec,
        storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
        registerSearchProvider: vi.fn(),
        unregisterSearchProvider: vi.fn(),
        transport
      })
      const camera = new QuickCameraModule({
        platform: 'darwin',
        windowFactory: { createWindow: cameraCreateWindow },
        registerSearchProvider: vi.fn(),
        unregisterSearchProvider: vi.fn(),
        transport
      })
      const a2a = new A2AHostModule({
        resolveRootPath: () => '/tmp/tuff-lazy-guard-test',
        storage: {
          waitForReady: async () => ({}),
          getConfig: () => ({ enabled: false }),
          saveConfigDurable: async () => ({ success: true })
        },
        startServer: a2aStartServer as never,
        transport
      })
      const vault = new SecretVaultModule({
        resolveRootPath: () => '/tmp/tuff-lazy-guard-test',
        isEnabled: () => false,
        startBridge: vaultStartBridge as never,
        promptPort: { prompt: async () => ({ approved: false }) }
      })
      const browserConn = new BrowserConnectionModule()

      await calendar.onInit(ctx)
      await shortcuts.onInit(ctx)
      await camera.onInit(ctx)
      await a2a.onInit(ctx)
      await vault.onInit(ctx)
      await browserConn.onInit(ctx)

      // Flush microtasks triggered by async storage readiness checks.
      await Promise.resolve()
      await Promise.resolve()

      expect(vi.getTimerCount()).toBe(0)
      expect(pollingRegisterSpy).not.toHaveBeenCalled()
      expect(calendarExec).not.toHaveBeenCalled()
      expect(shortcutsExec).not.toHaveBeenCalled()
      expect(cameraCreateWindow).not.toHaveBeenCalled()
      expect(camera.isOpen()).toBe(false)
      expect(a2aStartServer).not.toHaveBeenCalled()
      expect(vaultStartBridge).not.toHaveBeenCalled()
      expect(hoisted.browserServerStart).not.toHaveBeenCalled()
      expect(hoisted.browserInstallerSetEndpoint).not.toHaveBeenCalled()

      await calendar.onDestroy(dummyDestroyCtx)
      await shortcuts.onDestroy(dummyDestroyCtx)
      await camera.onDestroy(dummyDestroyCtx)
      await a2a.onDestroy()
      await vault.onDestroy()
      await browserConn.onDestroy()
    } finally {
      Object.defineProperty(process, 'resourcesPath', {
        value: previousResourcesPath,
        configurable: true
      })
    }
  })

  it('BrowserConnectionModule binds server lazily only when browserWorkspace toggles on and tears it down when toggled off', async () => {
    const previousResourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
      .resourcesPath
    Object.defineProperty(process, 'resourcesPath', {
      value: '/tmp/tuff-lazy-guard-resources',
      configurable: true
    })
    try {
      const { ctx } = createMockRuntimeCtx()
      const browserConn = new BrowserConnectionModule()

      await browserConn.onInit(ctx)
      expect(hoisted.browserServerStart).not.toHaveBeenCalled()
      expect(hoisted.browserInstallerSetEndpoint).not.toHaveBeenCalled()

      // Toggle browserWorkspace ON -> starts server lazily & writes endpoint.
      const onSettings = {
        ...hoisted.appSettingValue,
        betaFeatures: { ...hoisted.appSettingValue.betaFeatures, browserWorkspace: true }
      }
      for (const cb of [...hoisted.subscribeCallbacks]) cb(onSettings)
      await Promise.resolve()
      await Promise.resolve()

      expect(hoisted.browserServerStart).toHaveBeenCalledTimes(1)
      expect(hoisted.browserInstallerSetEndpoint).toHaveBeenCalledTimes(1)

      // Toggle browserWorkspace OFF -> tears down server & clears endpoint.
      const offSettings = {
        ...hoisted.appSettingValue,
        betaFeatures: { ...hoisted.appSettingValue.betaFeatures, browserWorkspace: false }
      }
      for (const cb of [...hoisted.subscribeCallbacks]) cb(offSettings)
      await Promise.resolve()
      await Promise.resolve()

      expect(hoisted.browserServerDispose).toHaveBeenCalledTimes(1)
      expect(hoisted.browserInstallerClearEndpoint).toHaveBeenCalledTimes(1)

      await browserConn.onDestroy()
    } finally {
      Object.defineProperty(process, 'resourcesPath', {
        value: previousResourcesPath,
        configurable: true
      })
    }
  })
})
