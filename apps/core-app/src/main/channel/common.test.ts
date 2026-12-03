import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppEvents, PlatformEvents, PluginEvents } from '@talex-touch/utils/transport/events'

const {
  fsReadFileMock,
  fsWriteFileMock,
  fsStatMock,
  fsLstatMock,
  fsRealpathMock,
  fsAccessMock,
  execFileMock,
  loggerWarnMock,
  perfDisposeMock,
  getTuffTransportMainMock,
  deviceIdleGetSettingsMock,
  deviceIdleUpdateSettingsMock,
  deviceIdleCanRunMock,
  activeAppGetActiveAppMock,
  tempFileCreateFileMock,
  tempFileDeleteFileMock,
  tempFileRegisterNamespaceMock,
  platformCapabilityListMock,
  getActiveAppCapabilityPatchMock,
  getSelectionCaptureCapabilityPatchMock,
  getAutoPasteCapabilityPatchMock,
  getNativeShareCapabilityPatchMock,
  getPermissionDeepLinkCapabilityPatchMock,
  getEverythingCapabilityPatchMock,
  getTuffCliCapabilityPatchMock,
  indexedRuntimeGetDiagnosticsMock,
  indexedRuntimeGetSourceDiagnosticsMock,
  indexedRuntimeResetSourceRuntimeStateMock,
  indexedRuntimeReconcileSourceMock,
  indexedRuntimeScanSourceMock,
  pluginManagerPluginsMock,
  boxItemManagerHandleSyncRequestMock,
  setLocaleMock,
  touchEventBusEmitMock,
  getMainConfigMock,
  saveMainConfigMock,
  getAppDestinationNavigationServiceMock,
  markPrimaryRendererReadyMock
} = vi.hoisted(() => ({
  fsReadFileMock: vi.fn(),
  fsWriteFileMock: vi.fn(),
  fsStatMock: vi.fn(),
  fsLstatMock: vi.fn(async () => ({ isSymbolicLink: (): boolean => false })),
  fsRealpathMock: vi.fn(async (target: string) => target),
  fsAccessMock: vi.fn(async () => undefined),
  execFileMock: vi.fn(
    (
      _command: string,
      _args: string[],
      _options: Record<string, unknown>,
      callback: (error: Error | null, stdout?: string, stderr?: string) => void
    ) => {
      callback(Object.assign(new Error('command not found'), { code: 'ENOENT' }))
    }
  ),
  loggerWarnMock: vi.fn(),
  perfDisposeMock: vi.fn(),
  getTuffTransportMainMock: vi.fn<(channel?: unknown, keyManager?: unknown) => unknown>(() => null),
  setLocaleMock: vi.fn(),
  touchEventBusEmitMock: vi.fn(),
  deviceIdleGetSettingsMock: vi.fn(),
  deviceIdleUpdateSettingsMock: vi.fn(),
  deviceIdleCanRunMock: vi.fn(),
  activeAppGetActiveAppMock: vi.fn<(forceRefresh?: unknown) => Promise<unknown>>(),
  tempFileCreateFileMock: vi.fn(),
  tempFileDeleteFileMock: vi.fn(),
  tempFileRegisterNamespaceMock: vi.fn(),
  platformCapabilityListMock: vi.fn<() => Array<Record<string, unknown>>>(() => []),
  getActiveAppCapabilityPatchMock: vi.fn(async () => ({ supportLevel: 'unsupported' })),
  getSelectionCaptureCapabilityPatchMock: vi.fn(async () => ({ supportLevel: 'unsupported' })),
  getAutoPasteCapabilityPatchMock: vi.fn(async () => ({ supportLevel: 'unsupported' })),
  getNativeShareCapabilityPatchMock: vi.fn(() => ({ supportLevel: 'unsupported' })),
  getPermissionDeepLinkCapabilityPatchMock: vi.fn(() => ({ supportLevel: 'best_effort' })),
  getEverythingCapabilityPatchMock: vi.fn(() => ({ supportLevel: 'unsupported' })),
  getTuffCliCapabilityPatchMock: vi.fn(async () => ({ supportLevel: 'unsupported' })),
  indexedRuntimeGetDiagnosticsMock: vi.fn(),
  indexedRuntimeGetSourceDiagnosticsMock: vi.fn(),
  indexedRuntimeResetSourceRuntimeStateMock: vi.fn(),
  indexedRuntimeReconcileSourceMock: vi.fn(),
  indexedRuntimeScanSourceMock: vi.fn(),
  pluginManagerPluginsMock: new Map<string, Record<string, unknown>>(),
  boxItemManagerHandleSyncRequestMock: vi.fn(),
  getMainConfigMock: vi.fn(() => ({})),
  saveMainConfigMock: vi.fn(),
  getAppDestinationNavigationServiceMock: vi.fn(),
  markPrimaryRendererReadyMock: vi.fn()
}))

vi.mock('@talex-touch/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils')>()
  return {
    ...actual,
    isLocalhostUrl: vi.fn(() => false)
  }
})

// A stable object, because the thing being mocked is a singleton: common.ts resolves it once at
// module scope, so a factory returning a fresh object per call makes every assertion land on an
// instance the code under test never held.
const pollingInstanceMock = vi.hoisted(() => ({
  isRegistered: vi.fn(() => false),
  register: vi.fn(),
  start: vi.fn(),
  unregister: vi.fn()
}))

vi.mock('@talex-touch/utils/common/utils/polling', () => ({
  PollingService: {
    getInstance: vi.fn(() => pollingInstanceMock)
  }
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: getTuffTransportMainMock
}))

vi.mock('node:fs/promises', () => ({
  default: {
    constants: { R_OK: 4 },
    readFile: fsReadFileMock,
    writeFile: fsWriteFileMock,
    stat: fsStatMock,
    lstat: fsLstatMock,
    realpath: fsRealpathMock,
    mkdir: vi.fn(),
    rm: vi.fn(),
    access: fsAccessMock
  }
}))

vi.mock('node:fs', () => ({
  promises: {
    constants: { R_OK: 4 },
    readFile: fsReadFileMock,
    writeFile: fsWriteFileMock,
    stat: fsStatMock,
    lstat: fsLstatMock,
    realpath: fsRealpathMock,
    mkdir: vi.fn(),
    rm: vi.fn(),
    access: fsAccessMock
  },
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => ''),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  realpathSync: vi.fn((target: string) => target),
  lstatSync: vi.fn(() => ({ isSymbolicLink: () => false }))
}))

vi.mock('node:child_process', () => {
  ;(execFileMock as unknown as Record<symbol, unknown>)[
    Symbol.for('nodejs.util.promisify.custom')
  ] = (command: string, args: string[]) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFileMock(command, args, {}, (error: Error | null, stdout = '', stderr = '') => {
        if (error) {
          reject(error)
          return
        }
        resolve({ stdout, stderr })
      })
    })
  return { execFile: execFileMock }
})

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn(() => '2.4.9-test'),
    getPath: vi.fn(() => '/tmp'),
    getAppPath: vi.fn(() => '/tmp/app'),
    setPath: vi.fn(),
    setAppLogsPath: vi.fn(),
    isPackaged: false
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
    getFocusedWindow: vi.fn(() => null)
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
    showMessageBox: vi.fn(async () => ({ response: 0 }))
  },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({
      id: 1,
      size: { width: 1920, height: 1080 },
      workAreaSize: { width: 1920, height: 1040 }
    }))
  },
  powerMonitor: {
    on: vi.fn(),
    off: vi.fn()
  },
  shell: {
    openExternal: vi.fn(),
    showItemInFolder: vi.fn(),
    openPath: vi.fn(async () => '')
  },
  default: {
    app: {
      getVersion: vi.fn(() => '2.4.9-test'),
      getPath: vi.fn(() => '/tmp'),
      getAppPath: vi.fn(() => '/tmp/app'),
      setPath: vi.fn(),
      setAppLogsPath: vi.fn(),
      isPackaged: false
    },
    BrowserWindow: {
      getAllWindows: vi.fn(() => []),
      getFocusedWindow: vi.fn(() => null)
    },
    screen: {
      getPrimaryDisplay: vi.fn(() => ({
        id: 1,
        size: { width: 1920, height: 1080 },
        workAreaSize: { width: 1920, height: 1040 }
      }))
    }
  }
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn(
    (fn: (scope: { setTag: unknown; setContext: unknown; setExtra: unknown }) => void) =>
      fn({
        setTag: vi.fn(),
        setContext: vi.fn(),
        setExtra: vi.fn()
      })
  ),
  getCurrentScope: vi.fn(() => ({
    setTag: vi.fn(),
    setContext: vi.fn(),
    setUser: vi.fn()
  })),
  flush: vi.fn(async () => true)
}))

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  MicaBrowserWindow: class {},
  setMicaEffect: vi.fn(),
  disableMicaEffect: vi.fn()
}))

vi.mock('../config/default', () => ({
  APP_FOLDER_NAME: 'tuff',
  APP_SCHEMA: 'app',
  FILE_SCHEMA: 'tfile'
}))

vi.mock('../core/channel-core', () => ({
  genTouchChannel: vi.fn(() => ({}))
}))

vi.mock('../core/precore', () => ({
  rootPath: '/tmp/tuff',
  innerRootPath: '/tmp/tuff',
  getRootPath: vi.fn(() => '/tmp/tuff')
}))

vi.mock('../core/eventbus/touch-event', () => ({
  LanguageChangedEvent: class LanguageChangedEvent {
    language: string

    constructor(language: string) {
      this.language = language
    }
  },
  TalexEvents: {
    LANGUAGE_CHANGED: 'language/changed'
  },
  touchEventBus: {
    emit: touchEventBusEmitMock,
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn()
  }
}))

vi.mock('../modules/abstract-base-module', () => ({
  BaseModule: class BaseModule {
    constructor(..._args: unknown[]) {}
  }
}))

vi.mock('../modules/analytics', () => ({
  getStartupAnalytics: vi.fn(() => ({
    setRendererProcessMetrics: vi.fn()
  }))
}))

vi.mock('../modules/app-destination/app-destination-navigation', () => ({
  getAppDestinationNavigationService: getAppDestinationNavigationServiceMock
}))

vi.mock('../modules/box-tool/addon/apps/app-provider', () => ({
  appProvider: {
    getAppIndexSettings: vi.fn(),
    updateAppIndexSettings: vi.fn(),
    addAppByPath: vi.fn(),
    listManagedEntries: vi.fn(),
    upsertManagedEntry: vi.fn(),
    removeManagedEntry: vi.fn(),
    setManagedEntryEnabled: vi.fn(),
    diagnoseAppSearch: vi.fn(),
    reindexAppSearchTarget: vi.fn(),
    resolveApplication: vi.fn()
  }
}))

vi.mock('../modules/box-tool/addon/files/file-provider', () => ({
  fileProvider: {
    getIndexingStatus: vi.fn(),
    getIndexStats: vi.fn(),
    getBatteryLevel: vi.fn(),
    getFailedFiles: vi.fn(),
    addWatchPath: vi.fn(),
    rebuildIndex: vi.fn(),
    resolvePreviewResourcePath: vi.fn(),
    registerProgressStream: vi.fn(),
    registerOpenersChannel: vi.fn()
  }
}))

vi.mock('../modules/box-tool/search-engine/indexing-runtime', () => ({
  indexingRuntime: {
    getDiagnostics: indexedRuntimeGetDiagnosticsMock,
    getSourceDiagnostics: indexedRuntimeGetSourceDiagnosticsMock,
    resetSourceRuntimeState: indexedRuntimeResetSourceRuntimeStateMock,
    reconcileSource: indexedRuntimeReconcileSourceMock,
    scanSource: indexedRuntimeScanSourceMock
  }
}))

vi.mock('../modules/box-tool/item-sdk', () => ({
  getBoxItemManager: () => ({
    handleSyncRequest: boxItemManagerHandleSyncRequestMock
  })
}))

vi.mock('../modules/build-verification', () => ({
  buildVerificationModule: {
    getStatus: vi.fn()
  }
}))

vi.mock('../modules/plugin/plugin-module', () => ({
  pluginModule: {
    pluginManager: {
      plugins: pluginManagerPluginsMock
    }
  }
}))

vi.mock('../modules/clipboard', () => ({
  clipboardModule: {}
}))

vi.mock('../modules/database', () => ({
  databaseModule: {
    getDb: vi.fn(),
    getSearchDb: vi.fn(),
    getSearchClient: vi.fn(),
    getSearchDatabaseFilePath: vi.fn(() => ':memory:'),
    isSearchSplitEnabled: vi.fn(() => false),
    isSearchDbReady: vi.fn(() => false)
  }
}))

vi.mock('../db/utils', () => ({
  createDbUtils: vi.fn(() => ({}))
}))

vi.mock('../modules/platform/capability-registry', () => ({
  platformCapabilityRegistry: {
    list: platformCapabilityListMock
  },
  registerDefaultPlatformCapabilities: vi.fn()
}))

vi.mock('../modules/storage', () => ({
  storageModule: {
    getStorage: vi.fn(() => ({
      remove: vi.fn()
    }))
  },
  isMainStorageReady: vi.fn(() => true),
  getMainConfig: getMainConfigMock,
  saveMainConfig: saveMainConfigMock,
  subscribeMainConfig: vi.fn(() => vi.fn())
}))

vi.mock('../modules/sentry/sentry-service', () => ({
  sentryService: {
    configure: vi.fn(),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    trackSearchMetrics: vi.fn(),
    isTelemetryEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn(),
    isEnabled: vi.fn(() => false),
    recordSearchMetrics: vi.fn()
  },
  SentryServiceModule: class SentryServiceModule {
    preInitBeforeReady = vi.fn()
    onInit = vi.fn()
    onDestroy = vi.fn()
    configure = vi.fn()
    captureException = vi.fn()
    captureMessage = vi.fn()
    trackSearchMetrics = vi.fn()
    isTelemetryEnabled = vi.fn(() => false)
    queueNexusTelemetry = vi.fn()
    isEnabled = vi.fn(() => false)
    recordSearchMetrics = vi.fn()
  },
  getSentryService: vi.fn(() => ({
    configure: vi.fn(),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    trackSearchMetrics: vi.fn(),
    isTelemetryEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn(),
    isEnabled: vi.fn(() => false),
    recordSearchMetrics: vi.fn()
  })),
  setSentryServiceInstance: vi.fn()
}))

vi.mock('../modules/system/active-app', () => ({
  activeAppService: {
    getActiveApp: activeAppGetActiveAppMock
  }
}))

vi.mock('../modules/platform/capability-adapter', () => ({
  applyCapabilityRuntimePatch: (
    capability: Record<string, unknown>,
    patch?: Record<string, unknown>
  ) => ({
    ...capability,
    supportLevel: 'supported',
    ...(patch ?? {})
  }),
  getActiveAppCapabilityPatch: getActiveAppCapabilityPatchMock,
  getSelectionCaptureCapabilityPatch: getSelectionCaptureCapabilityPatchMock,
  getAutoPasteCapabilityPatch: getAutoPasteCapabilityPatchMock,
  getNativeShareCapabilityPatch: getNativeShareCapabilityPatchMock,
  getPermissionDeepLinkCapabilityPatch: getPermissionDeepLinkCapabilityPatchMock,
  getEverythingCapabilityPatch: getEverythingCapabilityPatchMock,
  getTuffCliCapabilityPatch: getTuffCliCapabilityPatchMock
}))

vi.mock('../service/device-idle-service', () => ({
  deviceIdleService: {
    getSettings: deviceIdleGetSettingsMock,
    updateSettings: deviceIdleUpdateSettingsMock,
    canRun: deviceIdleCanRunMock,
    isOnBatteryPower: vi.fn(() => false),
    getBatteryPercent: vi.fn(async () => null)
  }
}))

vi.mock('../service/temp-file.service', () => ({
  tempFileService: {
    registerNamespace: tempFileRegisterNamespaceMock,
    startCleanup: vi.fn(),
    createFile: tempFileCreateFileMock,
    deleteFileFromNamespaces: tempFileDeleteFileMock
  }
}))

vi.mock('../types', () => ({
  TalexTouch: {
    AppVersion: {
      DEV: 'dev',
      RELEASE: 'release'
    }
  }
}))

vi.mock('../utils/common-util', () => ({
  checkDirWithCreate: vi.fn(() => true)
}))

vi.mock('../utils/i18n-helper', () => ({
  setLocale: setLocaleMock,
  t: vi.fn((key: string) => key)
}))

vi.mock('../utils/logger', () => ({
  createLogger: vi.fn(() => {
    const buildLogger = (): Record<string, unknown> => ({
      warn: loggerWarnMock,
      debug: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      success: vi.fn(),
      child: vi.fn(() => buildLogger()),
      time: vi.fn(() => ({
        end: vi.fn(),
        split: vi.fn()
      }))
    })

    return buildLogger()
  })
}))

vi.mock('../utils/perf-context', () => ({
  enterPerfContext: vi.fn(() => perfDisposeMock)
}))

vi.mock('../utils/perf-monitor', () => ({
  perfMonitor: {
    recordRendererReport: vi.fn()
  }
}))

vi.mock('../utils/storage-usage', () => ({
  getStorageUsageReport: vi.fn(async () => ({}))
}))

import { app, dialog, powerMonitor, shell } from 'electron'
import { APP_SCHEMA, FILE_SCHEMA } from '../config/default'
import { CommonChannelModule } from './common'

type CommonChannelModuleTestInstance = {
  createSafeOperationHandler: (transport: {
    on: (
      event: unknown,
      handler: (payload: unknown, context: unknown) => Promise<unknown>
    ) => unknown
  }) => (
    event: { toEventName: () => string },
    handler: (payload: unknown, context: unknown) => Promise<unknown> | unknown
  ) => unknown
  createOpenUrlHandler: () => (url: string) => Promise<void>
  readSystemFile: (payload: { source?: string; allowMissing?: boolean }) => Promise<string>
  buildTraySettingsFromAppSettings: (
    appSettings: Record<string, unknown>,
    touchApp: {
      moduleManager: { getModule: () => null }
      window: { window: { isVisible: () => boolean } }
    }
  ) => { hideDock: boolean }
  updateTraySettings: (
    payload: undefined,
    touchApp: {
      moduleManager: { getModule: () => null }
      window: { window: { isVisible: () => boolean } }
    }
  ) => { hideDock: boolean }
  registerSystemTransportHandlers: (
    transport: unknown,
    touchApp: unknown,
    registerSafeHandler: unknown
  ) => void
}

afterEach(() => {
  vi.clearAllMocks()
  pluginManagerPluginsMock.clear()
  boxItemManagerHandleSyncRequestMock.mockClear()
})

describe('CommonChannelModule private helpers', () => {
  it('createSafeOperationHandler redacts failures as a safe public error', async () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    let registeredHandler: ((payload: unknown, context: unknown) => Promise<unknown>) | null = null

    const transport = {
      on: vi.fn((_event, handler) => {
        registeredHandler = handler
        return vi.fn()
      })
    }

    const registerSafeHandler = module.createSafeOperationHandler(transport)
    registerSafeHandler(AppEvents.system.executeCommand, async () => {
      throw new Error('command failed')
    })

    expect(registeredHandler).toBeTypeOf('function')
    const result = await registeredHandler!({}, {})

    expect(result).toEqual({
      success: false,
      error: 'The operation failed. Please retry.'
    })
  })

  it('preserves false and uses the enabled Dock default in tray snapshot and update helpers', () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    const touchApp = {
      moduleManager: { getModule: () => null },
      window: { window: { isVisible: () => false } }
    }

    expect(module.buildTraySettingsFromAppSettings({ setup: {} }, touchApp).hideDock).toBe(true)
    expect(
      module.buildTraySettingsFromAppSettings({ setup: { hideDock: false } }, touchApp).hideDock
    ).toBe(false)

    getMainConfigMock
      .mockReturnValueOnce({ setup: {} })
      .mockReturnValueOnce({ setup: {} })
      .mockReturnValueOnce({ setup: { hideDock: false } })
      .mockReturnValueOnce({ setup: { hideDock: false } })

    expect(module.updateTraySettings(undefined, touchApp).hideDock).toBe(true)
    expect(saveMainConfigMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ setup: expect.objectContaining({ hideDock: true }) })
    )

    expect(module.updateTraySettings(undefined, touchApp).hideDock).toBe(false)
    expect(saveMainConfigMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ setup: expect.objectContaining({ hideDock: false }) })
    )
  })

  it('readSystemFile reuses inflight promise and caches successful reads', async () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance

    let resolveRead!: (value: string) => void
    const readPromise = new Promise<string>((resolve) => {
      resolveRead = resolve
    })

    fsReadFileMock.mockReturnValueOnce(readPromise)

    const payload = { source: '/tmp/temp/common-channel-read.txt' }
    const first = module.readSystemFile(payload)
    const second = module.readSystemFile(payload)

    resolveRead('hello-world')

    await expect(first).resolves.toBe('hello-world')
    await expect(second).resolves.toBe('hello-world')
    expect(fsReadFileMock).toHaveBeenCalledTimes(1)

    await expect(module.readSystemFile(payload)).resolves.toBe('hello-world')
    expect(fsReadFileMock).toHaveBeenCalledTimes(1)
  })

  it('readSystemFile returns empty string when allowMissing=true and file does not exist', async () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    const missing = Object.assign(new Error('not found'), { code: 'ENOENT' })

    fsReadFileMock.mockRejectedValueOnce(missing)

    await expect(
      module.readSystemFile({
        source: '/tmp/temp/common-channel-missing.txt',
        allowMissing: true
      })
    ).resolves.toBe('')
  })

  it('does not register retired active-app event and capability list still includes dynamic entries', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', {
      value: 'darwin',
      configurable: true
    })

    try {
      const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
      const transport = {
        on: vi.fn(
          (
            event: { toEventName: () => string },
            handler: (payload: unknown, context: unknown) => Promise<unknown>
          ) => {
            handlers.set(event.toEventName(), handler)
            return vi.fn()
          }
        ),
        onStream: vi.fn(() => vi.fn()),
        broadcastToWindow: vi.fn()
      }

      getTuffTransportMainMock.mockReturnValue(transport as never)
      platformCapabilityListMock.mockReturnValue([
        { id: 'platform.storage', scope: 'system', supportLevel: 'supported' }
      ] as never)
      getActiveAppCapabilityPatchMock.mockResolvedValue({ supportLevel: 'supported' } as never)
      getSelectionCaptureCapabilityPatchMock.mockResolvedValue({
        supportLevel: 'best_effort'
      } as never)
      getAutoPasteCapabilityPatchMock.mockResolvedValue({ supportLevel: 'best_effort' } as never)
      getNativeShareCapabilityPatchMock.mockReturnValue({ supportLevel: 'supported' } as never)
      getPermissionDeepLinkCapabilityPatchMock.mockReturnValue({
        supportLevel: 'supported'
      } as never)
      getEverythingCapabilityPatchMock.mockReturnValue({ supportLevel: 'unsupported' } as never)
      getTuffCliCapabilityPatchMock.mockResolvedValue({ supportLevel: 'unsupported' } as never)
      activeAppGetActiveAppMock.mockResolvedValue({ displayName: 'Finder' })

      const module = new CommonChannelModule()
      await module.onInit({
        app: {
          window: { window: {}, onMaximizedChanged: () => () => {} },
          app: { addListener: vi.fn() }
        }
      } as never)

      const listHandler = handlers.get(PlatformEvents.capabilities.list.toEventName())
      expect(listHandler).toBeTypeOf('function')
      expect(handlers.has('system:get-active-app')).toBe(false)

      const capabilities = (await listHandler?.({}, {})) as Array<{
        id: string
        supportLevel?: string
        limitations?: string[]
      }>

      expect(capabilities.map((item) => item.id)).toEqual([
        'platform.storage',
        'platform.active-app',
        'platform.selection-capture',
        'platform.auto-paste',
        'platform.native-share',
        'platform.permission-deep-link',
        'platform.everything-search',
        'platform.terminal',
        'platform.tuff-cli'
      ])
      expect(capabilities.find((item) => item.id === 'platform.active-app')?.supportLevel).toBe(
        'supported'
      )
      expect(capabilities.find((item) => item.id === 'platform.native-share')?.supportLevel).toBe(
        'supported'
      )
      expect(capabilities.find((item) => item.id === 'platform.terminal')?.supportLevel).toBe(
        'best_effort'
      )
      expect(capabilities.find((item) => item.id === 'platform.tuff-cli')?.supportLevel).toBe(
        'unsupported'
      )
      expect(capabilities.find((item) => item.id === 'platform.terminal')?.limitations?.[0]).toBe(
        'settings.settingPlatformCapabilities.items.terminal.noPty'
      )
      expect(activeAppGetActiveAppMock).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
        configurable: true
      })
    }
  })

  it('syncs renderer locale to main i18n and emits language change event', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => unknown>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => unknown
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const setLocaleHandler = handlers.get(AppEvents.i18n.setLocale.toEventName())
    expect(setLocaleHandler).toBeTypeOf('function')

    setLocaleHandler?.({ locale: 'en-US' }, {})

    expect(setLocaleMock).toHaveBeenCalledWith('en-US')
    expect(touchEventBusEmitMock).toHaveBeenCalledWith(
      'language/changed',
      expect.objectContaining({ language: 'en-US' })
    )
  })

  it('blocks unsafe renderer external URL requests before reaching Electron shell', async () => {
    const { shell } = await import('electron')
    const handlers = new Map<string, (payload: unknown, context: unknown) => unknown>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => unknown
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const openExternalHandler = handlers.get(AppEvents.system.openExternal.toEventName())
    expect(openExternalHandler).toBeTypeOf('function')

    openExternalHandler?.({ url: 'javascript:alert(1)' }, {})
    expect(shell.openExternal).not.toHaveBeenCalled()

    openExternalHandler?.({ url: 'https://example.com/docs' }, {})
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/docs')
  })

  it('debug.openDevTools 拒绝插件调用,并在打包构建中拒绝一切调用', async () => {
    const { app } = await import('electron')
    const openDevTools = vi.fn()
    const handlers = new Map<string, (payload: unknown, context: unknown) => unknown>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => unknown
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, openDevTools, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const handler = handlers.get(AppEvents.debug.openDevTools.toEventName())
    expect(handler).toBeTypeOf('function')

    // A plugin view must never reach it, packaged or not.
    expect(() => handler?.(undefined, { plugin: { name: 'third-party' } })).toThrow(
      'HOST_ONLY_HANDLER'
    )
    expect(openDevTools).not.toHaveBeenCalled()

    // The host can still open DevTools during development.
    handler?.(undefined, {})
    expect(openDevTools).toHaveBeenCalledTimes(1)

    // ...but not once the app is packaged. Electron types isPackaged read-only, so the mock is
    // flipped through an explicitly writable view rather than by suppressing the error.
    const packagedFlag = app as unknown as { isPackaged: boolean }
    packagedFlag.isPackaged = true
    try {
      handler?.(undefined, {})
      expect(openDevTools).toHaveBeenCalledTimes(1)
    } finally {
      packagedFlag.isPackaged = false
    }
  })

  it('keeps preview-resource grants host-only and delegates issuance to the indexed-file resolver', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }
    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { fileProvider } = await import('../modules/box-tool/addon/files/file-provider')
    const fileProviderMock = fileProvider as unknown as {
      resolvePreviewResourcePath: ReturnType<typeof vi.fn>
    }
    fileProviderMock.resolvePreviewResourcePath
      .mockResolvedValueOnce('/Users/demo/Downloads/indexed-preview.txt')
      .mockResolvedValueOnce(null)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const handler = handlers.get(AppEvents.fileIndex.previewResource.toEventName())
    expect(handler).toBeTypeOf('function')

    await expect(
      handler?.(
        { path: '/Users/demo/Downloads/indexed-preview.txt' },
        { plugin: { name: 'third-party' } }
      )
    ).rejects.toThrow('HOST_ONLY_HANDLER')
    expect(fileProviderMock.resolvePreviewResourcePath).not.toHaveBeenCalled()

    await expect(
      handler?.({ path: '/Users/demo/Downloads/indexed-preview.txt' }, {})
    ).resolves.toMatchObject({
      success: true,
      tfileUrl: expect.stringContaining('previewGrant='),
      expiresAt: expect.any(Number)
    })
    expect(fileProviderMock.resolvePreviewResourcePath).toHaveBeenCalledWith(
      '/Users/demo/Downloads/indexed-preview.txt'
    )

    await expect(handler?.({ path: '/Users/demo/Downloads/not-indexed.txt' }, {})).resolves.toEqual(
      {
        success: false,
        errorCode: 'FILE_INDEX_PREVIEW_NOT_AVAILABLE'
      }
    )
  })

  it('answers the default-application lookup only for indexed files and falls back when the app index cannot project it', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }
    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { fileProvider } = await import('../modules/box-tool/addon/files/file-provider')
    const fileProviderMock = fileProvider as unknown as {
      resolvePreviewResourcePath: ReturnType<typeof vi.fn>
    }
    const { appProvider } = await import('../modules/box-tool/addon/apps/app-provider')
    const appProviderMock = appProvider as unknown as {
      resolveApplication: ReturnType<typeof vi.fn>
    }

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const handler = handlers.get(AppEvents.fileIndex.defaultApplication.toEventName())
    expect(handler).toBeTypeOf('function')

    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

    try {
      execFileMock.mockImplementation(
        (
          _command: string,
          _args: string[],
          _options: unknown,
          callback: (error: Error | null, stdout?: string) => void
        ) =>
          callback(
            null,
            JSON.stringify({
              path: '/Applications/Preview.app',
              bundleId: 'com.apple.Preview',
              displayName: 'Preview'
            })
          )
      )
      // The projection is keyed by the bundle LaunchServices reported; any other identifier has
      // no indexed application behind it.
      appProviderMock.resolveApplication.mockImplementation(async (identifier: string) =>
        identifier === 'com.apple.Preview'
          ? { identifier, displayName: 'Preview', icon: 'tfile:///icons/com.apple.Preview.png' }
          : null
      )

      await expect(
        handler?.(
          { path: '/Users/demo/Downloads/invoice.pdf' },
          { plugin: { name: 'third-party' } }
        )
      ).rejects.toThrow('HOST_ONLY_HANDLER')
      await expect(handler?.({}, {})).resolves.toEqual({
        success: false,
        errorCode: 'FILE_INDEX_DEFAULT_APPLICATION_PATH_INVALID'
      })

      // A path the index does not own is refused before the OS is asked about it.
      fileProviderMock.resolvePreviewResourcePath.mockResolvedValueOnce(null)
      await expect(handler?.({ path: '/etc/passwd' }, {})).resolves.toEqual({
        success: true,
        application: null,
        candidates: []
      })
      expect(execFileMock).not.toHaveBeenCalled()

      // An indexed file gets the app index's own projection, icon included.
      fileProviderMock.resolvePreviewResourcePath.mockResolvedValueOnce(
        '/Users/demo/Downloads/invoice.pdf'
      )
      await expect(handler?.({ path: '/Users/demo/Downloads/invoice.pdf' }, {})).resolves.toEqual({
        success: true,
        application: {
          identifier: 'com.apple.Preview',
          displayName: 'Preview',
          icon: 'tfile:///icons/com.apple.Preview.png'
        },
        candidates: [
          {
            identifier: 'com.apple.Preview',
            displayName: 'Preview',
            icon: 'tfile:///icons/com.apple.Preview.png'
          }
        ]
      })

      // A bundle the app index has never seen falls back to the LaunchServices answer.
      fileProviderMock.resolvePreviewResourcePath.mockResolvedValueOnce(
        '/Users/demo/Downloads/scan.pdf'
      )
      execFileMock.mockImplementationOnce(
        (
          _command: string,
          _args: string[],
          _options: unknown,
          callback: (error: Error | null, stdout?: string) => void
        ) =>
          callback(
            null,
            JSON.stringify({ path: '/Applications/Preview.app', bundleId: '', displayName: '' })
          )
      )
      await expect(handler?.({ path: '/Users/demo/Downloads/scan.pdf' }, {})).resolves.toEqual({
        success: true,
        application: {
          identifier: '/Applications/Preview.app',
          displayName: 'Preview',
          icon: null
        },
        candidates: [
          { identifier: '/Applications/Preview.app', displayName: 'Preview', icon: null }
        ]
      })

      // An OS-level failure to identify the app is reported as a degraded failure, not as an empty
      // answer: the renderer keeps its fallback either way, but this now reaches diagnostics
      // instead of being dressed up as "nothing opens this file".
      fileProviderMock.resolvePreviewResourcePath.mockResolvedValueOnce(
        '/Users/demo/Downloads/missing.pdf'
      )
      execFileMock.mockImplementationOnce(
        (
          _command: string,
          _args: string[],
          _options: unknown,
          callback: (error: Error | null) => void
        ) => callback(Object.assign(new Error('osascript timed out'), { killed: true }))
      )
      const timedOut = await handler?.({ path: '/Users/demo/Downloads/missing.pdf' }, {})
      expect(timedOut).toMatchObject({
        success: false,
        errorCode: 'FILE_INDEX_DEFAULT_APPLICATION_FAILED'
      })
      expect((timedOut as { reportId?: string }).reportId).toEqual(expect.any(String))

      // LaunchServices naming no application is an answer rather than a failure, and stays a plain
      // empty result so the renderer falls back to the index's own source label.
      fileProviderMock.resolvePreviewResourcePath.mockResolvedValueOnce(
        '/Users/demo/Downloads/unassociated.bin'
      )
      execFileMock.mockImplementationOnce(
        (
          _command: string,
          _args: string[],
          _options: unknown,
          callback: (error: Error | null, stdout?: string) => void
        ) => callback(null, '')
      )
      await expect(
        handler?.({ path: '/Users/demo/Downloads/unassociated.bin' }, {})
      ).resolves.toEqual({
        success: true,
        application: null,
        candidates: []
      })
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
      appProviderMock.resolveApplication.mockReset()
    }
  })

  it('includes plugin search providers in indexed source provider config response', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    indexedRuntimeGetDiagnosticsMock.mockResolvedValue({
      generatedAt: 1,
      summary: {
        total: 1,
        byStatus: { ready: 1 },
        ready: 1,
        degraded: 0,
        unavailable: 0
      },
      sources: [
        {
          descriptor: {
            id: 'file-provider',
            kind: 'file',
            displayName: 'Files',
            platforms: ['darwin', 'win32', 'linux'],
            priority: 'deferred',
            storage: 'sqlite-index',
            privacy: 'medium',
            capabilities: {
              scan: true,
              watch: true,
              reconcile: true,
              clear: true,
              open: true
            },
            admission: {
              owner: 'core',
              permissionScopes: ['file-system'],
              defaultState: 'enabled',
              clearable: true,
              rebuildable: true
            }
          },
          health: {
            status: 'ready',
            permissionState: 'granted',
            itemCount: 1,
            watchState: 'active',
            reconcileState: 'idle'
          },
          roots: []
        }
      ]
    })
    pluginManagerPluginsMock.set('touch-translation', {
      name: 'touch-translation',
      searchProviders: [
        {
          id: 'touch-translation.results',
          displayName: 'Translation Results',
          kind: 'plugin',
          owner: 'third-party-plugin',
          mode: 'push',
          priority: 'fast',
          defaultOrder: 100,
          policy: {
            owner: 'third-party-plugin',
            mode: 'push',
            permissionScopes: ['root-results'],
            defaultState: 'ask',
            requiresUserConsent: true,
            pushesToRootResults: true
          }
        }
      ],
      issues: [
        {
          type: 'error',
          code: 'SEARCH_PROVIDER_PERMISSION_MISSING',
          message:
            "Search provider 'touch-translation.blocked' requires manifest permissions: search.root-results",
          source: 'searchProvider:touch-translation.blocked',
          meta: {
            providerId: 'touch-translation.blocked',
            missingPermissionIds: ['search.root-results']
          }
        }
      ]
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const getConfigHandler = handlers.get(AppEvents.indexedSource.providerConfigGet.toEventName())
    expect(getConfigHandler).toBeTypeOf('function')

    const response = (await getConfigHandler?.({}, {})) as {
      providers: Array<{ providerId: string; enabled: boolean }>
      availableProviders: Array<{ id: string }>
      sourceLinks: Array<{ sourceId: string; providerIds: string[] }>
      issues: Array<{ code: string; providerId?: string; pluginName?: string }>
    }

    expect(response.availableProviders.map((provider) => provider.id)).toEqual([
      'file-provider',
      'touch-translation.results'
    ])
    expect(response.sourceLinks).toEqual([
      {
        sourceId: 'file-provider',
        providerIds: ['file-provider']
      }
    ])
    expect(response.providers.map((provider) => provider.providerId)).toEqual([
      'file-provider',
      'touch-translation.results'
    ])
    expect(
      response.providers.find((provider) => provider.providerId === 'touch-translation.results')
        ?.enabled
    ).toBe(false)
    expect(response.issues).toEqual([
      expect.objectContaining({
        code: 'SEARCH_PROVIDER_PERMISSION_MISSING',
        pluginName: 'touch-translation',
        providerId: 'touch-translation.blocked'
      })
    ])
  })

  it('refreshes pushed root items after provider config updates', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    indexedRuntimeGetDiagnosticsMock.mockResolvedValue({
      generatedAt: 1,
      summary: {
        total: 0,
        byStatus: {},
        ready: 0,
        degraded: 0,
        unavailable: 0
      },
      sources: []
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const updateConfigHandler = handlers.get(
      AppEvents.indexedSource.providerConfigUpdate.toEventName()
    )
    expect(updateConfigHandler).toBeTypeOf('function')

    await updateConfigHandler?.(
      {
        providers: [{ providerId: 'touch-translation.results', enabled: false, order: 1 }]
      },
      {}
    )

    expect(boxItemManagerHandleSyncRequestMock).toHaveBeenCalledTimes(1)
  })

  it('registers device idle diagnostic transport handler', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    const settings = {
      idleThresholdMs: 60000,
      minBatteryPercent: 40,
      blockBatteryBelowPercent: 10,
      allowWhenCharging: true,
      forceAfterHours: 24
    }
    const decision = {
      allowed: false,
      reason: 'not-idle',
      forced: false,
      snapshot: {
        idleMs: 12000,
        battery: { level: 80, charging: true, onBattery: false }
      }
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    deviceIdleGetSettingsMock.mockReturnValue(settings)
    deviceIdleCanRunMock.mockResolvedValue(decision)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const diagnosticHandler = handlers.get(AppEvents.deviceIdle.getDiagnostic.toEventName())
    expect(diagnosticHandler).toBeTypeOf('function')

    await expect(diagnosticHandler?.({}, {})).resolves.toEqual({
      ...decision,
      settings
    })
    expect(deviceIdleCanRunMock).toHaveBeenCalledWith()
  })

  it('routes temp-file create/delete through shared plugin temp-file events', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    tempFileCreateFileMock.mockResolvedValueOnce({
      path: '/tmp/tuff-plugin-temp/example.txt',
      sizeBytes: 5,
      createdAt: 123
    })
    tempFileDeleteFileMock.mockResolvedValueOnce(true)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const createHandler = handlers.get(PluginEvents.tempFile.create.toEventName())
    const deleteHandler = handlers.get(PluginEvents.tempFile.delete.toEventName())

    expect(createHandler).toBeTypeOf('function')
    expect(deleteHandler).toBeTypeOf('function')

    await expect(
      createHandler?.(
        {
          namespace: 'icons/svg',
          ext: 'svg',
          text: 'hello',
          prefix: 'tufficon',
          retentionMs: 1000
        },
        { plugin: { name: 'demo-plugin' } }
      )
    ).resolves.toEqual({
      url: 'tfile:///tmp/tuff-plugin-temp/example.txt',
      path: '/tmp/tuff-plugin-temp/example.txt',
      sizeBytes: 5,
      createdAt: 123
    })
    await expect(
      deleteHandler?.(
        { url: 'tfile:///tmp/tuff-plugin-temp/example.txt' },
        { plugin: { name: 'demo-plugin' } }
      )
    ).resolves.toEqual({ success: true })

    await expect(createHandler?.({ text: 'unowned' }, {})).rejects.toThrow(
      'PLUGIN_CONTEXT_REQUIRED'
    )

    expect(tempFileRegisterNamespaceMock).toHaveBeenCalledTimes(1)
    expect(tempFileRegisterNamespaceMock).toHaveBeenCalledWith({
      namespace: 'plugins/runtime/demo-plugin-88ecfcc7',
      retentionMs: 24 * 60 * 60 * 1000,
      automaticCleanup: true
    })
    expect(tempFileCreateFileMock).toHaveBeenCalledWith({
      namespace: 'plugins/runtime/demo-plugin-88ecfcc7',
      ext: 'svg',
      text: 'hello',
      base64: undefined,
      prefix: 'tufficon'
    })
    expect(tempFileDeleteFileMock).toHaveBeenCalledWith('/tmp/tuff-plugin-temp/example.txt', [
      'plugins/runtime/demo-plugin-88ecfcc7'
    ])
  })

  it('marks native-share as unsupported on Windows while keeping mail-only fallback out of capability support', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true
    })

    try {
      const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
      const transport = {
        on: vi.fn(
          (
            event: { toEventName: () => string },
            handler: (payload: unknown, context: unknown) => Promise<unknown>
          ) => {
            handlers.set(event.toEventName(), handler)
            return vi.fn()
          }
        ),
        onStream: vi.fn(() => vi.fn()),
        broadcastToWindow: vi.fn()
      }

      getTuffTransportMainMock.mockReturnValue(transport as never)
      platformCapabilityListMock.mockReturnValue([
        { id: 'platform.storage', scope: 'system', supportLevel: 'supported' }
      ] as never)
      getActiveAppCapabilityPatchMock.mockResolvedValue({ supportLevel: 'supported' } as never)
      getSelectionCaptureCapabilityPatchMock.mockResolvedValue({
        supportLevel: 'best_effort'
      } as never)
      getAutoPasteCapabilityPatchMock.mockResolvedValue({ supportLevel: 'best_effort' } as never)
      getNativeShareCapabilityPatchMock.mockReturnValue({
        supportLevel: 'unsupported',
        limitations: [
          'Native system share is unavailable on this platform; explicit mail target remains available.'
        ]
      } as never)
      getPermissionDeepLinkCapabilityPatchMock.mockReturnValue({
        supportLevel: 'supported'
      } as never)
      getEverythingCapabilityPatchMock.mockReturnValue({ supportLevel: 'unsupported' } as never)
      getTuffCliCapabilityPatchMock.mockResolvedValue({ supportLevel: 'unsupported' } as never)

      const module = new CommonChannelModule()
      await module.onInit({
        app: {
          window: { window: {}, onMaximizedChanged: () => () => {} },
          app: { addListener: vi.fn() }
        }
      } as never)

      const listHandler = handlers.get(PlatformEvents.capabilities.list.toEventName())
      expect(listHandler).toBeTypeOf('function')

      const capabilities = (await listHandler?.({}, {})) as Array<{
        id: string
        supportLevel?: string
        limitations?: string[]
      }>
      const nativeShare = capabilities.find((item) => item.id === 'platform.native-share')

      expect(nativeShare?.supportLevel).toBe('unsupported')
      expect(nativeShare?.limitations?.[0]).toContain('explicit mail target')
    } finally {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
        configurable: true
      })
    }
  })

  it('appends Tuff CLI capability state from the shared capability adapter', async () => {
    const originalPlatform = process.platform

    Object.defineProperty(process, 'platform', {
      value: 'darwin',
      configurable: true
    })

    try {
      const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
      const transport = {
        on: vi.fn(
          (
            event: { toEventName: () => string },
            handler: (payload: unknown, context: unknown) => Promise<unknown>
          ) => {
            handlers.set(event.toEventName(), handler)
            return vi.fn()
          }
        ),
        onStream: vi.fn(() => vi.fn()),
        broadcastToWindow: vi.fn()
      }

      getTuffTransportMainMock.mockReturnValue(transport as never)
      platformCapabilityListMock.mockReturnValue([] as never)
      getActiveAppCapabilityPatchMock.mockResolvedValue({ supportLevel: 'unsupported' } as never)
      getSelectionCaptureCapabilityPatchMock.mockResolvedValue({
        supportLevel: 'unsupported'
      } as never)
      getAutoPasteCapabilityPatchMock.mockResolvedValue({ supportLevel: 'unsupported' } as never)
      getNativeShareCapabilityPatchMock.mockReturnValue({ supportLevel: 'unsupported' } as never)
      getPermissionDeepLinkCapabilityPatchMock.mockReturnValue({
        supportLevel: 'best_effort'
      } as never)
      getEverythingCapabilityPatchMock.mockReturnValue({ supportLevel: 'unsupported' } as never)
      getTuffCliCapabilityPatchMock.mockResolvedValue({ supportLevel: 'supported' } as never)

      const module = new CommonChannelModule()
      await module.onInit({
        app: {
          window: { window: {}, onMaximizedChanged: () => () => {} },
          app: { addListener: vi.fn() }
        }
      } as never)

      const listHandler = handlers.get(PlatformEvents.capabilities.list.toEventName())
      expect(listHandler).toBeTypeOf('function')

      const capabilities = (await listHandler?.({}, {})) as Array<{
        id: string
        supportLevel?: string
      }>

      expect(getTuffCliCapabilityPatchMock).toHaveBeenCalledTimes(1)
      expect(capabilities.find((item) => item.id === 'platform.tuff-cli')?.supportLevel).toBe(
        'supported'
      )
    } finally {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
        configurable: true
      })
    }
  })

  it('routes managed app-index handlers and validates remove/set-enabled payloads', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { appProvider } = await import('../modules/box-tool/addon/apps/app-provider')
    ;(appProvider.listManagedEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        path: '/Applications/ChatApp.app',
        name: 'ChatApp',
        enabled: true,
        launchKind: 'path',
        launchTarget: '/Applications/ChatApp.app'
      }
    ])
    ;(appProvider.upsertManagedEntry as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      status: 'updated'
    })
    ;(appProvider.removeManagedEntry as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      status: 'removed'
    })
    ;(appProvider.setManagedEntryEnabled as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      status: 'updated'
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const listHandler = handlers.get(AppEvents.appIndex.listEntries.toEventName())
    const upsertHandler = handlers.get(AppEvents.appIndex.upsertEntry.toEventName())
    const removeHandler = handlers.get(AppEvents.appIndex.removeEntry.toEventName())
    const setEnabledHandler = handlers.get(AppEvents.appIndex.setEntryEnabled.toEventName())

    await expect(listHandler?.({}, {})).resolves.toEqual([
      {
        path: '/Applications/ChatApp.app',
        name: 'ChatApp',
        enabled: true,
        launchKind: 'path',
        launchTarget: '/Applications/ChatApp.app'
      }
    ])
    await expect(
      upsertHandler?.(
        {
          path: '/Applications/ChatApp.app',
          displayName: '聊天应用',
          enabled: true
        },
        {}
      )
    ).resolves.toEqual({
      success: true,
      status: 'updated'
    })
    await expect(Promise.resolve(removeHandler?.({ path: '' }, {}))).resolves.toEqual({
      success: false,
      status: 'invalid',
      reason: 'path-empty'
    })
    await expect(
      Promise.resolve(removeHandler?.({ path: '/Applications/ChatApp.app' }, {}))
    ).resolves.toEqual({
      success: true,
      status: 'removed'
    })
    await expect(
      Promise.resolve(setEnabledHandler?.({ path: '/Applications/ChatApp.app' }, {}))
    ).resolves.toEqual({
      success: false,
      status: 'invalid',
      reason: 'enabled-invalid'
    })
    await expect(
      setEnabledHandler?.({ path: '/Applications/ChatApp.app', enabled: false }, {})
    ).resolves.toEqual({
      success: true,
      status: 'updated'
    })

    expect(appProvider.listManagedEntries).toHaveBeenCalledTimes(1)
    expect(appProvider.upsertManagedEntry).toHaveBeenCalledWith({
      path: '/Applications/ChatApp.app',
      displayName: '聊天应用',
      enabled: true
    })
    expect(appProvider.removeManagedEntry).toHaveBeenCalledWith('/Applications/ChatApp.app')
    expect(appProvider.setManagedEntryEnabled).toHaveBeenCalledWith(
      '/Applications/ChatApp.app',
      false
    )
  })

  it('routes app-index diagnostic handlers and falls back empty payloads', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { appProvider } = await import('../modules/box-tool/addon/apps/app-provider')
    const diagnosticResult = {
      success: true,
      status: 'found',
      target: 'JSON Formatter',
      app: {
        id: 12,
        path: '/Applications/JSON Formatter.app',
        name: 'JSON Formatter',
        displayName: 'JSON Formatter',
        launchKind: 'path',
        launchTarget: '/Applications/JSON Formatter.app',
        alternateNames: [],
        entryEnabled: true
      },
      index: {
        itemId: '/Applications/JSON Formatter.app',
        itemIds: ['/Applications/JSON Formatter.app'],
        aliases: ['JSON Formatter'],
        generatedKeywords: ['json formatter'],
        storedKeywords: ['json formatter'],
        storedKeywordEntries: [{ value: 'json formatter', priority: 1 }]
      },
      query: {
        raw: 'json formatter',
        normalized: 'json formatter',
        terms: ['json', 'formatter'],
        ftsQuery: 'json formatter',
        candidateItemIds: ['/Applications/JSON Formatter.app'],
        stages: {
          precise: { ran: true, targetHit: true, matches: [] },
          phrase: { ran: true, targetHit: true, matches: [] },
          prefix: {
            ran: false,
            targetHit: false,
            matches: [],
            reason: 'query-too-long-for-prefix-stage'
          },
          fts: { ran: true, targetHit: true, matches: [] },
          ngram: { ran: true, targetHit: true, matches: [] },
          subsequence: { ran: true, targetHit: true, matches: [] }
        }
      }
    }
    const emptyDiagnosticResult = {
      success: false,
      status: 'invalid',
      target: '',
      reason: 'target-empty'
    }
    const reindexResult = {
      success: false,
      status: 'reindexed',
      requiresConfirm: true,
      path: '/Applications/JSON Formatter.app'
    }
    const emptyReindexResult = {
      success: false,
      status: 'invalid',
      reason: 'target-empty'
    }

    ;(appProvider.diagnoseAppSearch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(diagnosticResult)
      .mockResolvedValueOnce(emptyDiagnosticResult)
    ;(appProvider.reindexAppSearchTarget as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(reindexResult)
      .mockResolvedValueOnce(emptyReindexResult)

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const diagnoseHandler = handlers.get(AppEvents.appIndex.diagnose.toEventName())
    const reindexHandler = handlers.get(AppEvents.appIndex.reindex.toEventName())
    expect(diagnoseHandler).toBeTypeOf('function')
    expect(reindexHandler).toBeTypeOf('function')

    await expect(
      diagnoseHandler?.({ target: 'JSON Formatter', query: 'json formatter' }, {})
    ).resolves.toEqual(diagnosticResult)
    await expect(
      reindexHandler?.({ target: 'JSON Formatter', mode: 'keywords', force: true }, {})
    ).resolves.toEqual(reindexResult)
    await expect(diagnoseHandler?.(undefined, {})).resolves.toEqual(emptyDiagnosticResult)
    await expect(reindexHandler?.(undefined, {})).resolves.toEqual(emptyReindexResult)

    expect(appProvider.diagnoseAppSearch).toHaveBeenNthCalledWith(1, {
      target: 'JSON Formatter',
      query: 'json formatter'
    })
    expect(appProvider.reindexAppSearchTarget).toHaveBeenNthCalledWith(1, {
      target: 'JSON Formatter',
      mode: 'keywords',
      force: true
    })
    expect(appProvider.diagnoseAppSearch).toHaveBeenNthCalledWith(2, { target: '' })
    expect(appProvider.reindexAppSearchTarget).toHaveBeenNthCalledWith(2, { target: '' })
  })

  it('refuses every app-index handler on the plugin channel', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { appProvider } = await import('../modules/box-tool/addon/apps/app-provider')
    // Only the two handlers used as the host-side control below reach the provider; every other
    // one is refused before it can, so their mocks deliberately stay unset.
    ;(appProvider.getAppIndexSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      watchPaths: ['/Users/demo/Documents']
    })
    ;(appProvider.addAppByPath as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      status: 'added',
      path: '/Applications/ChatApp.app'
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const pluginContext = { plugin: { name: 'third-party' } }
    const eventNames = Object.values(AppEvents.appIndex).map((event) => event.toEventName())
    expect(eventNames.length).toBeGreaterThan(0)

    for (const eventName of eventNames) {
      const handler = handlers.get(eventName)
      expect(handler, `${eventName} is not registered`).toBeTypeOf('function')
      // The guard throws before the handler returns, so the call goes inside an async wrapper: a
      // synchronous refusal and a rejected promise then fail the same way.
      await expect(async () =>
        handler?.({ path: '/Applications/ChatApp.app' }, pluginContext)
      ).rejects.toThrow('HOST_ONLY_HANDLER')
    }

    // The host renderer keeps its access — a guard that also refused it would just break the page.
    await expect(
      handlers.get(AppEvents.appIndex.getSettings.toEventName())?.({}, {})
    ).resolves.toEqual({ watchPaths: ['/Users/demo/Documents'] })
    await expect(
      handlers.get(AppEvents.appIndex.addPath.toEventName())?.(
        { path: '/Applications/ChatApp.app' },
        {}
      )
    ).resolves.toEqual({
      success: true,
      status: 'added',
      path: '/Applications/ChatApp.app'
    })
  })

  it('routes indexed source runtime maintenance handlers', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    // The all-source report is the wrong path for a source-scoped request. Leaving it configured
    // with a two-source snapshot makes a regression back to it fail loudly: the old flow still
    // filtered the response down to one source, so only the call contract catches it.
    indexedRuntimeGetDiagnosticsMock.mockResolvedValue({
      generatedAt: 1700000000000,
      summary: {
        total: 2,
        byStatus: { ready: 1, disabled: 1 },
        ready: 1,
        degraded: 0,
        unavailable: 1
      },
      sources: [
        {
          descriptor: { id: 'file-provider' },
          health: { status: 'ready' },
          roots: []
        },
        {
          descriptor: { id: 'browser-bookmarks' },
          health: { status: 'disabled' },
          roots: []
        }
      ]
    })
    indexedRuntimeGetSourceDiagnosticsMock.mockResolvedValue({
      descriptor: { id: 'browser-bookmarks' },
      health: { status: 'disabled' },
      roots: []
    })
    indexedRuntimeResetSourceRuntimeStateMock.mockResolvedValue({
      sourceId: 'browser-bookmarks',
      reason: 'user-clear',
      clearedSearchIndex: true,
      clearedScanProgress: false,
      startedAt: 1,
      completedAt: 2
    })
    indexedRuntimeReconcileSourceMock.mockResolvedValue({
      sourceId: 'browser-bookmarks',
      added: 0,
      changed: 1,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: 3,
      completedAt: 4
    })
    indexedRuntimeScanSourceMock.mockResolvedValue({
      sourceId: 'browser-bookmarks',
      batches: 1,
      records: 8,
      indexedRecords: 6,
      startedAt: 5,
      completedAt: 6
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const diagnosticsHandler = handlers.get(AppEvents.indexedSource.diagnostics.toEventName())
    const resetHandler = handlers.get(AppEvents.indexedSource.reset.toEventName())
    const reconcileHandler = handlers.get(AppEvents.indexedSource.reconcile.toEventName())
    const scanHandler = handlers.get(AppEvents.indexedSource.scan.toEventName())

    await expect(
      diagnosticsHandler?.({ sourceId: 'browser-bookmarks' }, {})
    ).resolves.toMatchObject({
      summary: {
        total: 1,
        ready: 0,
        degraded: 0,
        unavailable: 1
      },
      sources: [{ descriptor: { id: 'browser-bookmarks' } }]
    })
    expect(indexedRuntimeGetSourceDiagnosticsMock).toHaveBeenCalledWith('browser-bookmarks')
    expect(indexedRuntimeGetDiagnosticsMock).not.toHaveBeenCalled()
    await expect(
      resetHandler?.(
        {
          sourceId: 'browser-bookmarks',
          reason: 'user-clear',
          clearSearchIndex: true
        },
        {}
      )
    ).resolves.toMatchObject({
      sourceId: 'browser-bookmarks',
      clearedSearchIndex: true
    })
    await expect(
      reconcileHandler?.({ sourceId: 'browser-bookmarks', reason: 'manual-repair' }, {})
    ).resolves.toMatchObject({
      sourceId: 'browser-bookmarks',
      changed: 1
    })
    await expect(
      scanHandler?.({ sourceId: 'browser-bookmarks', reason: 'manual-rebuild' }, {})
    ).resolves.toMatchObject({
      sourceId: 'browser-bookmarks',
      records: 8,
      indexedRecords: 6
    })
    await expect(resetHandler?.({ sourceId: '' }, {})).resolves.toMatchObject({
      sourceId: '',
      error: 'source-id-empty'
    })
    await expect(
      scanHandler?.({ sourceId: '', reason: 'manual-rebuild' }, {})
    ).resolves.toMatchObject({
      sourceId: '',
      indexedRecords: 0,
      error: 'source-id-empty'
    })
    await expect(scanHandler?.({ sourceId: 'browser-bookmarks' }, {})).resolves.toMatchObject({
      sourceId: 'browser-bookmarks',
      indexedRecords: 0,
      error: 'reason-empty'
    })

    expect(indexedRuntimeResetSourceRuntimeStateMock).toHaveBeenCalledWith('browser-bookmarks', {
      reason: 'user-clear',
      clearSearchIndex: true,
      clearScanProgress: undefined
    })
    expect(indexedRuntimeReconcileSourceMock).toHaveBeenCalledWith('browser-bookmarks', {
      reason: 'manual-repair'
    })
    expect(indexedRuntimeScanSourceMock).toHaveBeenCalledWith('browser-bookmarks', 'manual-rebuild')
  })

  /**
   * A caller that names one source must not pay for the other sources' health/roots reads — that
   * is the entire point of the scoped path. The no-source request keeps the full snapshot, and an
   * unknown source answers empty instead of quietly falling back to the all-source report.
   */
  it('answers a source-scoped diagnostics request without the all-source report', async () => {
    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }

    getTuffTransportMainMock.mockReturnValue(transport as never)
    indexedRuntimeGetSourceDiagnosticsMock.mockResolvedValue({
      descriptor: { id: 'browser-bookmarks' },
      health: { status: 'degraded' },
      roots: []
    })
    indexedRuntimeGetDiagnosticsMock.mockResolvedValue({
      generatedAt: 1700000000000,
      summary: {
        total: 2,
        byStatus: { ready: 1, degraded: 1 },
        ready: 1,
        degraded: 1,
        unavailable: 0
      },
      sources: [
        { descriptor: { id: 'file-provider' }, health: { status: 'ready' }, roots: [] },
        { descriptor: { id: 'browser-bookmarks' }, health: { status: 'degraded' }, roots: [] }
      ]
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    const diagnosticsHandler = handlers.get(AppEvents.indexedSource.diagnostics.toEventName())

    await expect(
      diagnosticsHandler?.({ sourceId: 'browser-bookmarks' }, {})
    ).resolves.toMatchObject({
      summary: {
        total: 1,
        byStatus: { degraded: 1 },
        ready: 0,
        degraded: 1,
        unavailable: 0
      },
      sources: [{ descriptor: { id: 'browser-bookmarks' }, health: { status: 'degraded' } }]
    })
    expect(indexedRuntimeGetSourceDiagnosticsMock).toHaveBeenCalledWith('browser-bookmarks')
    expect(indexedRuntimeGetDiagnosticsMock).not.toHaveBeenCalled()

    // An unknown source is still a one-source question, so it must not buy the all-source report.
    indexedRuntimeGetSourceDiagnosticsMock.mockResolvedValue(undefined)
    await expect(diagnosticsHandler?.({ sourceId: 'missing-source' }, {})).resolves.toMatchObject({
      summary: { total: 0, byStatus: {}, ready: 0, degraded: 0, unavailable: 0 },
      sources: []
    })
    expect(indexedRuntimeGetSourceDiagnosticsMock).toHaveBeenCalledWith('missing-source')
    expect(indexedRuntimeGetDiagnosticsMock).not.toHaveBeenCalled()

    await expect(diagnosticsHandler?.({}, {})).resolves.toMatchObject({
      summary: {
        total: 2,
        byStatus: { ready: 1, degraded: 1 },
        ready: 1,
        degraded: 1,
        unavailable: 0
      },
      sources: [
        { descriptor: { id: 'file-provider' }, health: { status: 'ready' } },
        { descriptor: { id: 'browser-bookmarks' }, health: { status: 'degraded' } }
      ]
    })
    expect(indexedRuntimeGetDiagnosticsMock).toHaveBeenCalledTimes(1)
    expect(indexedRuntimeGetSourceDiagnosticsMock).toHaveBeenCalledTimes(2)
  })

  it('projects file index handler failures and diagnostics to safe public results', async () => {
    const SQL_CANARY = 'Failed query: update "files" set "name" = ?'
    const PARAMS_CANARY = 'params: locked.md,.md,2,3'
    const POSIX_CANARY = '/Users/alice/Private/report.txt'
    const WINDOWS_CANARY = 'C:\\Users\\alice\\Private\\report.txt'
    const STACK_CANARY = 'CANARY_STACK at Object.<anonymous>'
    const ALL_CANARIES = [SQL_CANARY, PARAMS_CANARY, POSIX_CANARY, WINDOWS_CANARY, STACK_CANARY]
    const expectNoCanary = (payload: unknown): void => {
      const serialized = JSON.stringify(payload) ?? ''
      for (const canary of ALL_CANARIES) {
        expect(serialized).not.toContain(canary)
      }
      expect(serialized).not.toContain('Failed query:')
      expect(serialized).not.toContain('params:')
    }
    const canaryError = new Error(`${SQL_CANARY}\n${PARAMS_CANARY}\n${POSIX_CANARY}`)
    canaryError.stack = STACK_CANARY

    const handlers = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown>
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      broadcastToWindow: vi.fn()
    }
    getTuffTransportMainMock.mockReturnValue(transport as never)

    const { fileProvider } = await import('../modules/box-tool/addon/files/file-provider')
    const fileProviderMock = fileProvider as unknown as {
      getIndexingStatus: ReturnType<typeof vi.fn>
      getIndexStats: ReturnType<typeof vi.fn>
      getBatteryLevel: ReturnType<typeof vi.fn>
      getFailedFiles: ReturnType<typeof vi.fn>
      addWatchPath: ReturnType<typeof vi.fn>
      rebuildIndex: ReturnType<typeof vi.fn>
      registerOpenersChannel: ReturnType<typeof vi.fn>
    }
    fileProviderMock.getIndexingStatus.mockImplementation(() => {
      throw canaryError
    })
    fileProviderMock.getIndexStats.mockRejectedValue(canaryError)
    fileProviderMock.getBatteryLevel.mockRejectedValue(canaryError)
    fileProviderMock.getFailedFiles.mockRejectedValue(canaryError)
    fileProviderMock.addWatchPath.mockRejectedValue(canaryError)
    fileProviderMock.rebuildIndex.mockRejectedValue(canaryError)

    indexedRuntimeScanSourceMock.mockRejectedValue(canaryError)
    indexedRuntimeReconcileSourceMock.mockRejectedValue(canaryError)
    indexedRuntimeResetSourceRuntimeStateMock.mockRejectedValue(canaryError)
    indexedRuntimeGetDiagnosticsMock.mockResolvedValue({
      generatedAt: 1700000000000,
      summary: { total: 2, byStatus: {}, ready: 0, degraded: 1, unavailable: 1 },
      sources: [
        {
          descriptor: { id: 'file-provider' },
          health: {
            status: 'error',
            reason: `${SQL_CANARY} ${POSIX_CANARY}`,
            lastError: `${PARAMS_CANARY} ${STACK_CANARY}`
          },
          roots: [],
          progress: { reason: POSIX_CANARY },
          evidence: [
            {
              id: 'file-provider:index-flush',
              label: 'File index flush',
              status: 'error',
              reason: SQL_CANARY,
              metadata: {
                error: `${SQL_CANARY} ${PARAMS_CANARY}`,
                storeBoundary: 'file-persistence',
                entries: 3,
                path: POSIX_CANARY
              }
            }
          ],
          recentTasks: [
            {
              kind: 'scan',
              status: 'failed',
              completedAt: 1,
              errorCode: 'runtime',
              errorMessage: `${SQL_CANARY} ${WINDOWS_CANARY}`,
              error: STACK_CANARY,
              summary: { errorMessage: POSIX_CANARY, durationMs: 5 }
            }
          ],
          lastScan: {
            startedAt: 1,
            completedAt: 2,
            batches: 0,
            records: 0,
            indexedRecords: 0,
            error: SQL_CANARY
          },
          lastWatch: {
            occurredAt: 1,
            completedAt: 2,
            action: 'add',
            path: POSIX_CANARY,
            deltas: 1,
            appliedDeltas: 0,
            failedDeltas: 1,
            error: PARAMS_CANARY
          },
          lastReconcile: {
            startedAt: 1,
            completedAt: 2,
            added: 0,
            changed: 0,
            deleted: 0,
            skipped: 0,
            errors: 1,
            error: SQL_CANARY
          },
          lastReset: {
            startedAt: 1,
            completedAt: 2,
            reason: 'user-clear',
            clearedSearchIndex: false,
            clearedScanProgress: false,
            error: POSIX_CANARY
          }
        },
        {
          descriptor: { id: 'browser-bookmarks' },
          health: {
            status: 'degraded',
            reason: 'bookmarks-import-failed',
            lastError: 'raw other-source text'
          },
          roots: []
        }
      ]
    })

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)
    expect(fileProviderMock.registerOpenersChannel).toHaveBeenCalledWith(transport)

    // --- File index handlers: every failure returns a stable projected result.
    const statusHandler = handlers.get(AppEvents.fileIndex.status.toEventName())
    const statusResult = await statusHandler?.(undefined, {})
    expect(statusResult).toMatchObject({
      initializationFailed: true,
      errorCode: 'FILE_INDEX_STATUS_FAILED',
      retryable: false
    })
    expect((statusResult as { reportId?: string }).reportId).toEqual(expect.any(String))
    expectNoCanary(statusResult)

    const statsHandler = handlers.get(AppEvents.fileIndex.stats.toEventName())
    const statsResult = await statsHandler?.(undefined, {})
    expect(statsResult).toMatchObject({ totalFiles: 0, errorCode: 'FILE_INDEX_STATS_FAILED' })
    expectNoCanary(statsResult)

    const failedFilesHandler = handlers.get(AppEvents.fileIndex.failedFiles.toEventName())
    const failedFilesResult = await failedFilesHandler?.(undefined, {})
    expect(failedFilesResult).toMatchObject({
      files: [],
      errorCode: 'FILE_INDEX_FAILED_FILES_FAILED'
    })
    expectNoCanary(failedFilesResult)

    const batteryHandler = handlers.get(AppEvents.fileIndex.batteryLevel.toEventName())
    await expect(batteryHandler?.(undefined, {})).resolves.toBeNull()

    const addPathHandler = handlers.get(AppEvents.fileIndex.addPath.toEventName())
    const addPathResult = await addPathHandler?.({ path: '/tmp/canary' }, {})
    expect(addPathResult).toMatchObject({
      success: false,
      status: 'error',
      errorCode: 'FILE_INDEX_ADD_PATH_FAILED'
    })
    expectNoCanary(addPathResult)

    const rebuildHandler = handlers.get(AppEvents.fileIndex.rebuild.toEventName())
    const rebuildResult = await rebuildHandler?.({}, {})
    expect(rebuildResult).toMatchObject({
      success: false,
      errorCode: 'FILE_INDEX_REBUILD_HANDLER_FAILED'
    })
    expect(rebuildResult).not.toHaveProperty('error')
    expect(rebuildResult).not.toHaveProperty('message')
    expectNoCanary(rebuildResult)

    // --- Indexed-source handlers: thrown failures are projected per source.
    const scanHandler = handlers.get(AppEvents.indexedSource.scan.toEventName())
    const scanResult = await scanHandler?.(
      { sourceId: 'file-provider', reason: 'manual-rebuild' },
      {}
    )
    expect(scanResult).toMatchObject({
      sourceId: 'file-provider',
      errorCode: 'FILE_INDEX_SCAN_FAILED',
      error: 'FILE_INDEX_SCAN_FAILED',
      retryable: false
    })
    expectNoCanary(scanResult)

    const otherScanResult = await scanHandler?.(
      { sourceId: 'browser-bookmarks', reason: 'manual-rebuild' },
      {}
    )
    expect(otherScanResult).toMatchObject({
      sourceId: 'browser-bookmarks',
      errorCode: 'INDEXED_SOURCE_SCAN_FAILED'
    })
    expectNoCanary(otherScanResult)

    const reconcileHandler = handlers.get(AppEvents.indexedSource.reconcile.toEventName())
    const reconcileResult = await reconcileHandler?.(
      { sourceId: 'file-provider', reason: 'manual-repair' },
      {}
    )
    expect(reconcileResult).toMatchObject({
      sourceId: 'file-provider',
      errorCode: 'FILE_INDEX_RECONCILE_FAILED',
      reason: 'FILE_INDEX_RECONCILE_FAILED'
    })
    expectNoCanary(reconcileResult)

    const resetHandler = handlers.get(AppEvents.indexedSource.reset.toEventName())
    const resetResult = await resetHandler?.(
      { sourceId: 'file-provider', reason: 'user-clear', clearSearchIndex: true },
      {}
    )
    expect(resetResult).toMatchObject({
      sourceId: 'file-provider',
      errorCode: 'FILE_INDEX_RESET_FAILED',
      error: 'FILE_INDEX_RESET_FAILED'
    })
    expectNoCanary(resetResult)

    // --- Diagnostics: file-provider raw runtime state is sanitized; other sources untouched.
    const diagnosticsHandler = handlers.get(AppEvents.indexedSource.diagnostics.toEventName())
    const diagnostics = (await diagnosticsHandler?.(undefined, {})) as {
      sources: Array<{
        descriptor: { id: string }
        health: Record<string, unknown>
        progress: Record<string, unknown>
        evidence: Array<{ reason?: unknown; metadata?: unknown }>
        recentTasks: Array<Record<string, unknown>>
        lastScan: Record<string, unknown>
        lastWatch: Record<string, unknown>
        lastReconcile: Record<string, unknown>
        lastReset: Record<string, unknown>
      }>
    }
    expectNoCanary(diagnostics)

    const fileSource = diagnostics.sources.find(
      (source) => source.descriptor.id === 'file-provider'
    )!
    expect(fileSource.health.lastError).toBeUndefined()
    expect(fileSource.health.reason).toBeUndefined()
    expect(fileSource.progress.reason).toBeUndefined()
    expect(fileSource.evidence[0].reason).toBeUndefined()
    expect(fileSource.evidence[0].metadata).toEqual({
      storeBoundary: 'file-persistence',
      entries: 3
    })
    expect(fileSource.recentTasks[0].errorCode).toBe('runtime')
    expect(fileSource.recentTasks[0].errorMessage).toBeUndefined()
    expect(fileSource.recentTasks[0].error).toBeUndefined()
    expect(fileSource.recentTasks[0].summary).toEqual({ durationMs: 5 })
    expect(fileSource.lastScan.error).toBeUndefined()
    expect(fileSource.lastWatch.path).toBe('')
    expect(fileSource.lastWatch.error).toBeUndefined()
    expect(fileSource.lastReconcile.error).toBeUndefined()
    expect(fileSource.lastReset.error).toBeUndefined()

    const otherSource = diagnostics.sources.find(
      (source) => source.descriptor.id === 'browser-bookmarks'
    )!
    expect(otherSource.health.lastError).toBe('raw other-source text')
  })
})

/**
 * What reaches shell.openExternal (#910).
 *
 * TouchWindow's will-navigate listener emits every blocked navigation as OPEN_EXTERNAL_URL,
 * which lands here — so this receives renderer-controlled URLs. `file:` was decided as 'open'
 * and handed straight to the OS, and the 'confirm' decision logged and then opened anyway, so
 * nothing was ever actually confirmed.
 */
describe('createOpenUrlHandler', () => {
  const openExternal = vi.mocked(shell.openExternal)
  const showMessageBox = vi.mocked(dialog.showMessageBox)

  function handler(): (url: string) => Promise<void> {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    return module.createOpenUrlHandler()
  }

  function answer(open: boolean): void {
    // buttons are [Cancel, Open], so index 1 is approval.
    showMessageBox.mockResolvedValue({ response: open ? 1 : 0 } as never)
  }

  it('asks before opening a file: URL instead of handing it straight to the OS', async () => {
    // The regression. shell.openExternal on file: launches whatever the OS has registered,
    // an executable included.
    answer(false)
    await handler()('file:///etc/passwd')
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens a file: URL once the prompt is accepted', async () => {
    answer(true)
    await handler()('file:///etc/passwd')
    expect(openExternal).toHaveBeenCalledWith('file:///etc/passwd')
  })

  it('does not open an http URL that the user declined', async () => {
    answer(false)
    await handler()('https://evil.test/payload')
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens an http URL the user approved', async () => {
    answer(true)
    await handler()('https://example.test/docs')
    expect(openExternal).toHaveBeenCalledWith('https://example.test/docs')
  })

  it('refuses a scheme the external-url policy does not allow', async () => {
    // #910 made the confirm branch actually confirm, but every remaining protocol
    // still reached shell.openExternal once the user clicked through — and a dialog
    // is a poor place to judge whether an unknown handler scheme is safe (#691).
    answer(true)
    await handler()('smb://attacker.example.com/share/payload.exe')
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('still prompts for file:, which is confirm-gated on purpose', async () => {
    // Control. file: is absent from the allowlist, but #910 routed it to the prompt
    // deliberately; the allowlist must not quietly turn that into a hard refusal.
    answer(false)
    await handler()('file:///etc/passwd')
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('still prompts for an ordinary https URL', async () => {
    answer(false)
    await handler()('https://example.com/docs')
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('refuses when the confirmation dialog itself fails', async () => {
    // Fail closed: a dialog that cannot be shown must not be read as approval.
    showMessageBox.mockRejectedValue(new Error('no window'))
    await handler()('https://evil.test/payload')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('still skips the app and tfile schemes without prompting', async () => {
    // Positive control on the other side: the fix must not start prompting for internal
    // navigation, which would make the app unusable rather than safe.
    answer(true)
    // Read from the constants rather than hardcoded, so the assertion follows the schemes the
    // app actually registers instead of drifting from them.
    await handler()(`${APP_SCHEMA}://some/route`)
    await handler()(`${FILE_SCHEMA}:///tmp/icon.png`)
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('still skips a relative path or fragment', async () => {
    answer(true)
    await handler()('/settings')
    await handler()('#/settings')
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe('CommonChannelModule battery broadcaster lifecycle', () => {
  it('releases the powerMonitor listeners and the battery poll on destroy', async () => {
    // #532: the handlers were registered with no disposer, so after teardown an 'on-battery'
    // event still ran startPolling() and re-registered a task on the PollingService singleton —
    // a destroyed module keeping a global timer alive, with nothing to show for it.
    vi.mocked(powerMonitor.on).mockClear()
    vi.mocked(powerMonitor.off).mockClear()

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    // Widened before comparing: powerMonitor.on is overloaded, so TS narrows the tuple to the
    // first signature's event name and calls these comparisons unreachable.
    const calls = vi.mocked(powerMonitor.on).mock.calls as unknown as Array<
      [string, (...args: unknown[]) => void]
    >
    const registered = calls.filter(([event]) => event === 'on-ac' || event === 'on-battery')

    // Positive control: without this the loop below would assert nothing on a module that never
    // registered anything.
    expect(registered.map(([event]) => event).sort()).toEqual(['on-ac', 'on-battery'])

    await module.onDestroy()

    for (const [event, handler] of registered)
      expect(vi.mocked(powerMonitor.off)).toHaveBeenCalledWith(event, handler)
  })

  it('unregisters the battery poll task from the shared PollingService', async () => {
    pollingInstanceMock.unregister.mockClear()

    const module = new CommonChannelModule()
    await module.onInit({
      app: {
        window: { window: {}, onMaximizedChanged: () => () => {} },
        app: { addListener: vi.fn() }
      }
    } as never)

    await module.onDestroy()

    expect(pollingInstanceMock.unregister).toHaveBeenCalled()
  })
})

/**
 * Readiness is announced by `AppEvents.window.rendererReady` once the renderer has registered its
 * navigate listener — the preload `system.startup` invoke runs before that, so treating it as
 * readiness would deliver a queued route into a page with no listener. Only the primary renderer
 * may release a route, and a plugin view must not be able to declare itself ready at all.
 */
describe('CommonChannelModule destination readiness handshake', () => {
  it('releases a queued route for the primary renderer and refuses everyone else', async () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    const handlers = new Map<
      string,
      (payload: unknown, context: unknown) => Promise<unknown> | unknown
    >()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown> | unknown
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      sendTo: vi.fn(async () => undefined)
    }
    const primaryWebContents = { id: 42 }
    // The packaged runtime patches this clock onto `process`; plain Node has no such function.
    Object.defineProperty(process, 'getCreationTime', {
      configurable: true,
      writable: true,
      value: () => 1_000
    })
    const touchApp = {
      app,
      version: '2.4.9-test',
      rootPath: '/tmp/tuff-root',
      window: {
        window: { webContents: primaryWebContents },
        onMaximizedChanged: vi.fn(() => () => {})
      }
    }

    module.registerSystemTransportHandlers(transport, touchApp, vi.fn())

    try {
      const rendererReady = handlers.get(AppEvents.window.rendererReady.toEventName())
      const startup = handlers.get(AppEvents.system.startup.toEventName())
      expect(rendererReady).toBeTypeOf('function')
      getAppDestinationNavigationServiceMock.mockReturnValue({
        markPrimaryRendererReady: markPrimaryRendererReadyMock
      })

      await rendererReady!(undefined, { sender: primaryWebContents })
      expect(markPrimaryRendererReadyMock).toHaveBeenCalledExactlyOnceWith(42)

      // The preload startup invoke must no longer release a route on its own.
      markPrimaryRendererReadyMock.mockClear()
      await startup!(undefined, { sender: primaryWebContents })
      expect(markPrimaryRendererReadyMock).not.toHaveBeenCalled()

      // No sender id means no reliable identity, so nothing is released.
      await rendererReady!(undefined, {})
      expect(markPrimaryRendererReadyMock).not.toHaveBeenCalled()

      await rendererReady!(undefined, { sender: { id: 7 } })
      expect(markPrimaryRendererReadyMock).toHaveBeenCalledExactlyOnceWith(7)

      await expect(
        Promise.resolve().then(() =>
          rendererReady!(undefined, { plugin: { name: 'hostile' }, sender: primaryWebContents })
        )
      ).rejects.toThrow('HOST_ONLY_HANDLER')
      expect(markPrimaryRendererReadyMock).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(process, 'getCreationTime')
    }
  })
})

/**
 * CoreBox runs the settings entry as its own ⌘K row, but settings live in the main window. Main
 * owns the reveal and the route, so the row's request goes through the destination catalog by id
 * and answers whether anything actually moved — a window that cannot take the request must report
 * `false` rather than a success the search window would trust.
 */
describe('CommonChannelModule open settings request', () => {
  it('reveals the settings destination and reports an unavailable window', async () => {
    const module = new CommonChannelModule() as unknown as CommonChannelModuleTestInstance
    const handlers = new Map<
      string,
      (payload: unknown, context: unknown) => Promise<unknown> | unknown
    >()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName: () => string },
          handler: (payload: unknown, context: unknown) => Promise<unknown> | unknown
        ) => {
          handlers.set(event.toEventName(), handler)
          return vi.fn()
        }
      ),
      onStream: vi.fn(() => vi.fn()),
      sendTo: vi.fn(async () => undefined)
    }
    // The packaged runtime patches this clock onto `process`; plain Node has no such function.
    Object.defineProperty(process, 'getCreationTime', {
      configurable: true,
      writable: true,
      value: () => 1_000
    })
    const touchApp = {
      app,
      version: '2.4.9-test',
      rootPath: '/tmp/tuff-root',
      window: {
        window: { webContents: { id: 42 } },
        onMaximizedChanged: vi.fn(() => () => {})
      }
    }

    module.registerSystemTransportHandlers(transport, touchApp, vi.fn())

    try {
      const open = vi.fn()
      getAppDestinationNavigationServiceMock.mockReturnValue({ open })
      const openSettings = handlers.get(AppEvents.window.openSettings.toEventName())
      expect(openSettings).toBeTypeOf('function')

      open.mockReturnValue({ destinationId: 'settings-overview', status: 'opened' })
      expect(openSettings!(undefined, {})).toBe(true)
      expect(open).toHaveBeenCalledExactlyOnceWith('settings-overview')

      open.mockReturnValue({
        destinationId: 'settings-overview',
        status: 'unavailable',
        reason: 'window-unavailable'
      })
      expect(openSettings!(undefined, {})).toBe(false)

      await expect(
        Promise.resolve().then(() => openSettings!(undefined, { plugin: { name: 'hostile' } }))
      ).rejects.toThrow('HOST_ONLY_HANDLER')
      expect(open).toHaveBeenCalledTimes(2)

      // The way out of a call the usage limit refused: the Audit page, never a caller's path.
      open.mockClear()
      const openUsageLimits = handlers.get(AppEvents.window.openUsageLimits.toEventName())
      expect(openUsageLimits).toBeTypeOf('function')
      open.mockReturnValue({ destinationId: 'settings-audit', status: 'queued' })
      expect(openUsageLimits!({ path: '/setting/privacy' }, {})).toBe(true)
      expect(open).toHaveBeenCalledExactlyOnceWith('settings-audit')
      open.mockReturnValue({
        destinationId: 'settings-audit',
        status: 'unavailable',
        reason: 'renderer-unavailable'
      })
      expect(openUsageLimits!(undefined, {})).toBe(false)
      await expect(
        Promise.resolve().then(() => openUsageLimits!(undefined, { plugin: { name: 'hostile' } }))
      ).rejects.toThrow('HOST_ONLY_HANDLER')
      expect(open).toHaveBeenCalledTimes(2)
    } finally {
      Reflect.deleteProperty(process, 'getCreationTime')
    }
  })

  it('splits read/write dialog grants, canonicalizes symlinks, gates wallpaper copy, and removes unsafe shell.openPath fallbacks', async () => {
    const { BrowserWindow, dialog, shell } = await import('electron')
    const { CommonChannelModule } = await import('./common')

    vi.clearAllMocks()
    fsRealpathMock.mockImplementation(async (target: string) => target)
    fsLstatMock.mockImplementation(async () => ({ isSymbolicLink: () => false }))
    fsAccessMock.mockResolvedValue(undefined)
    fsStatMock.mockResolvedValue({ isFile: () => true, isDirectory: () => false, size: 128 })
    fsReadFileMock.mockResolvedValue('secret-data')
    fsWriteFileMock.mockResolvedValue(undefined)

    const handlers = new Map<string, (payload: unknown, context?: unknown) => Promise<unknown>>()
    const transport = {
      on: vi.fn(
        (
          event: { toEventName?: () => string },
          handler: (payload: unknown, context?: unknown) => Promise<unknown>
        ) => {
          handlers.set(event?.toEventName?.() ?? String(event), handler)
          return vi.fn()
        }
      ),
      broadcastToWindow: vi.fn(),
      sendTo: vi.fn(async () => undefined)
    }

    const touchApp = {
      app: { getPath: vi.fn(() => '/var/tuff-profile/core-app') },
      version: '2.4.9-test',
      rootPath: '/tmp/tuff-root',
      window: {
        window: { webContents: { id: 42 }, isDestroyed: () => true, previewFile: vi.fn() },
        onMaximizedChanged: vi.fn(() => () => {})
      }
    }

    const module = new CommonChannelModule() as unknown as {
      touchApp: unknown
      registerDialogWallpaperHandlers: (t: unknown, appObj: unknown) => void
      registerPresetTransportHandlers: (t: unknown, safeReg: unknown) => void
      registerIndexSettingsTransportHandlers: (t: unknown) => void
    }
    module.touchApp = touchApp
    module.registerDialogWallpaperHandlers(transport, touchApp)
    module.registerPresetTransportHandlers(
      transport,
      (
        event: { toEventName?: () => string },
        handler: (payload: unknown, context?: unknown) => Promise<unknown>
      ) => {
        handlers.set(event?.toEventName?.() ?? String(event), handler)
        return vi.fn()
      }
    )
    module.registerIndexSettingsTransportHandlers(transport)

    // 1. dialog:open-file grants read-only (fs:read-file succeeds, fs:write-file is rejected).
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/Users/demo/notes.txt']
    } as never)
    const openDialog = handlers.get('dialog:open-file')!
    const saveDialog = handlers.get('dialog:save-file')!
    const fsRead = handlers.get('fs:read-file')!
    const fsWrite = handlers.get('fs:write-file')!

    await openDialog({})
    await expect(fsRead({ path: '/Users/demo/notes.txt' })).resolves.toEqual({
      data: 'secret-data'
    })
    await expect(fsWrite({ path: '/Users/demo/notes.txt', data: 'overwrite' })).rejects.toThrow(
      'Path is not approved'
    )
    expect(fsWriteFileMock).not.toHaveBeenCalled()

    // 2. dialog:save-file grants write-only (fs:write-file succeeds, fs:read-file is rejected).
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValueOnce({ id: 1 } as never)
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({
      canceled: false,
      filePath: '/Users/demo/export.json'
    } as never)
    await saveDialog({})
    await expect(fsRead({ path: '/Users/demo/export.json' })).resolves.toMatchObject({
      error: 'Path is not approved'
    })
    await expect(fsWrite({ path: '/Users/demo/export.json', data: '{}' })).resolves.toBeUndefined()
    expect(fsWriteFileMock).toHaveBeenCalledWith('/Users/demo/export.json', '{}', 'utf-8')

    // 3. Symlink swap on a save-approved path is rejected before writing.
    fsWriteFileMock.mockClear()
    fsLstatMock.mockResolvedValueOnce({ isSymbolicLink: () => true })
    await expect(fsWrite({ path: '/Users/demo/export.json', data: 'evil' })).rejects.toThrow(
      'Path cannot be a symbolic link'
    )
    expect(fsWriteFileMock).not.toHaveBeenCalled()

    // 4. wallpaper:copy-to-library rejects arbitrary unapproved paths.
    const wallpaperCopy = handlers.get('wallpaper:copy-to-library')!
    await expect(
      wallpaperCopy({ sourcePath: '/Users/demo/private/photo.png', type: 'file' })
    ).resolves.toMatchObject({
      storedPath: null,
      error: 'Wallpaper source path is not approved.'
    })

    // 5. fileIndex.quickLook never falls back to shell.openPath when preview window is unavailable.
    vi.mocked(shell.openPath).mockClear()
    vi.mocked(shell.showItemInFolder).mockClear()
    const quickLook = handlers.get(AppEvents.fileIndex.quickLook.toEventName())!
    await expect(quickLook({ path: '/Users/demo/payload.command' }, {})).resolves.toEqual({
      success: true
    })
    expect(shell.openPath).not.toHaveBeenCalled()
    expect(shell.showItemInFolder).toHaveBeenCalledWith('/Users/demo/payload.command')

    // 6. fileIndex.showPackageContents never falls back to shell.openPath(target) without Contents.
    vi.mocked(shell.openPath).mockClear()
    fsStatMock
      .mockResolvedValueOnce({ isDirectory: () => false })
      .mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    const showPackageContents = handlers.get(AppEvents.fileIndex.showPackageContents.toEventName())!
    await expect(showPackageContents({ path: '/Users/demo/payload.command' }, {})).resolves.toEqual(
      {
        success: false,
        error: 'PACKAGE_CONTENTS_NOT_FOUND'
      }
    )
    expect(shell.openPath).not.toHaveBeenCalled()
  })
})
