import type { ModuleLoadMetric } from './modules/analytics'
import type { LogLevel } from './utils/logger'

import path from 'node:path'
import process from 'node:process'
import { StorageList } from '@talex-touch/utils'
import {
  loggerManager as moduleLoggerManager,
  LogLevel as ModuleLogLevel
} from '@talex-touch/utils/common/logger'
import { pollingService } from '@talex-touch/utils/common/utils/polling'
import { app, nativeTheme, protocol } from 'electron'
import { resolveThemeModeFromStyle } from '../shared/theme/theme-mode'
import { commonChannelModule } from './channel/common'
import { genTouchApp } from './core'
import { isStartupBenchmarkMode } from './core/acceptance-mode'
import { configureAboutPanel, installApplicationMenu } from './core/application-menu'
import { AllModulesLoadedEvent, TalexEvents, touchEventBus } from './core/eventbus/touch-event'
import { prepareDatabaseRuntime } from './core/native-runtime-threads'
import { registerAllAxiomaticPorts } from './core/ports'
import { innerRootPath, isDuplicateInstance } from './core/precore'
import { setQuitIntent } from './core/quit-intent'
import { loadStartupModules, resolveStartupModuleName } from './core/startup-module-loader'
import { enforceDevReleaseStartupConstraint } from './core/startup-version-guard'
import { a2aHostModule } from './modules/a2a-host'
import { addonOpenerModule } from './modules/addon-opener'
import { intelligenceModule } from './modules/ai/intelligence-module'
import { analyticsModule, getStartupAnalytics } from './modules/analytics'
import { getAnalyticsMessageStore } from './modules/analytics/message-store'
import { assistantModule } from './modules/assistant'
import { authModule } from './modules/auth'
import { coreBoxModule } from './modules/box-tool/core-box/index'
import FileSystemWatcher from './modules/box-tool/file-system-watcher'
import { buildVerificationModule } from './modules/build-verification'
import { browserModule } from './modules/browser'
import { browserConnectionModule } from './modules/browser-connection'
import { catalogModule } from './modules/catalog'
import { clipboardModule } from './modules/clipboard'
import { conversationModule } from './modules/conversation'
import { databaseModule } from './modules/database'
import { divisionBoxModule } from './modules/division-box'
import { downloadCenterModule } from './modules/download/download-center'
import { extensionLoaderModule } from './modules/extension-loader'
import { fileProtocolModule } from './modules/file-protocol'
import { floatingNotesModule } from './modules/floating-notes'
import { flowBusModule } from './modules/flow-bus'
import { shortcutModule } from './modules/global-shortcon'
import { herdrCoreModule } from './modules/herdr-core'
import { launcherImportModule } from './modules/launcher-import'
import { localAiCliModule } from './modules/local-ai-cli'
import { macCalendarModule } from './modules/mac-calendar'
import { macShortcutsModule } from './modules/mac-shortcuts'
import { mcpHostModule } from './modules/mcp-host'
import { nativeCapabilitiesModule } from './modules/native-capabilities'
import { networkModule } from './modules/network'
import { notificationModule } from './modules/notification'
import { omniPanelModule } from './modules/omni-panel'
import { PermissionModule } from './modules/permission'
import { pluginModule } from './modules/plugin/plugin-module'
import { privacyLifecycleModule } from './modules/privacy/privacy-module'
import { projectModule } from './modules/project'
import { quickCameraModule } from './modules/quick-camera'
import { quickOpsModule } from './modules/quick-ops'
import { screenshotSessionModule } from './modules/screenshot-session'
import { scriptRunnerModule } from './modules/script-runner'
import { secretVaultModule } from './modules/secret-vault'
import { sentryModule } from './modules/sentry'
import { sessionOrchestrationModule } from './modules/session-orchestration'
import { snippetsModule } from './modules/snippets'
import { startupLazyGuard } from './modules/startup-lazy-guard'
import { getMainConfig, storageModule, subscribeMainConfig } from './modules/storage'
import { readStartupAppConfig } from './modules/storage/app-config-repository'
import { syncModule } from './modules/sync'
import { systemUpdateModule } from './modules/system-update'
import { platformPermissionModule } from './modules/system/platform-permission-service'
import { performanceReportModule } from './modules/system/performance-report'
import { tuffDashboardModule } from './modules/system/tuff-dashboard'
import { tdsCaptureModule } from './modules/tds-capture'
import { terminalModule } from './modules/terminal'
import { toolGatewayModule } from './modules/tool-gateway'
import { trayManagerModule } from './modules/tray/tray-manager'
import { updateServiceModule } from './modules/update/UpdateService'
import { voiceModule } from './modules/voice/voice-module'
import { idleBudgetCoordinator } from './service/idle-budget-coordinator'
import { pluginLogModule } from './service/plugin-log.service'
import { adoptPersistedLocale } from './utils/i18n-helper'
import { formatDuration, loggerManager, mainLog } from './utils/logger'

import { enterPerfContext } from './utils/perf-context'
import { perfMonitor } from './utils/perf-monitor'
import './polyfills'

// 设置环境变量禁用 ws 模块的可选依赖
process.env.WS_NO_UTF_8_VALIDATE = 'true'
process.env.WS_NO_BUFFER_UTIL = 'true'

// Before any module opens a database: libSQL builds its Tokio runtime on the first open.
prepareDatabaseRuntime()

// No bypassCSP: renderer/index.html already names `tfile:` in default-src, connect-src,
// img-src and media-src, so the capability is granted by the policy rather than exempted from
// it. Keeping the bypass left tfile: as an open hole that survives any future CSP tightening
// (#785).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'tfile',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  },
  {
    scheme: 'tuff-vault-prompt',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true
    }
  }
])

let lastVerboseLogsState: boolean | null = null

function parsePositiveIntegerEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed < 0) return fallback
  return parsed
}

const startupBenchmarkEnabled = isStartupBenchmarkMode()
const startupBenchmarkExitDelayMs = parsePositiveIntegerEnv(
  process.env.TUFF_STARTUP_BENCHMARK_EXIT_DELAY_MS,
  1_200
)
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isLogLevel(value: unknown): value is LogLevel {
  return (
    value === 'debug' ||
    value === 'info' ||
    value === 'success' ||
    value === 'warn' ||
    value === 'error'
  )
}

function applyLoggerConfig(appSettings: unknown): void {
  const loggerConfig =
    isRecord(appSettings) && isRecord(appSettings.logger) ? appSettings.logger : null

  const levels: Record<string, LogLevel> = {}
  if (loggerConfig && isRecord(loggerConfig.levels)) {
    for (const [namespace, level] of Object.entries(loggerConfig.levels)) {
      if (isLogLevel(level)) {
        levels[namespace] = level
      }
    }
  }

  const verboseLogs =
    isRecord(appSettings) &&
    isRecord(appSettings.diagnostics) &&
    appSettings.diagnostics.verboseLogs === true
  if (verboseLogs && lastVerboseLogsState !== true) {
    mainLog.warn('================ VERBOSE LOGS ENABLED ================')
    mainLog.warn('Verbose logs increase CPU/memory/disk usage and may log file paths.')
    mainLog.warn('Disable after debugging to avoid performance impact.')
  }
  lastVerboseLogsState = verboseLogs
  if (!verboseLogs) {
    levels.FileProvider = 'warn'
  } else if (!levels.FileProvider) {
    levels.FileProvider = 'info'
  }

  const defaultLevel =
    loggerConfig && isLogLevel(loggerConfig.defaultLevel)
      ? loggerConfig.defaultLevel
      : app.isPackaged
        ? 'info'
        : 'debug'

  loggerManager.setConfig({
    defaultLevel,
    levels
  })
  // The module logger stack (`@talex-touch/utils/common/logger`, used by
  // file-provider / file-system-watcher / app-provider / indexing-runtime / …) is a
  // separate manager this config never reached: its `globalLevel` stayed at the
  // hardcoded 'debug' forever, so unregistered namespaces printed debug in packaged
  // builds too. Mirror the same default level here, and let `verboseLogs` relax it.
  const moduleLogLevel =
    verboseLogs || defaultLevel === 'debug' ? ModuleLogLevel.DEBUG : ModuleLogLevel.INFO
  moduleLoggerManager.setGlobalLevel(moduleLogLevel)
  ;(globalThis as typeof globalThis & { __TALEX_VERBOSE_LOGS__?: boolean }).__TALEX_VERBOSE_LOGS__ =
    verboseLogs
}

function applyNativeThemeSource(themeStyleConfig: unknown): void {
  const style =
    isRecord(themeStyleConfig) && isRecord(themeStyleConfig.theme)
      ? themeStyleConfig.theme.style
      : null
  const mode = resolveThemeModeFromStyle(isRecord(style) ? style : null)
  nativeTheme.themeSource = mode === 'auto' ? 'system' : mode
}

applyLoggerConfig({ diagnostics: { verboseLogs: false } })

// Permission module instance
const permissionModule = new PermissionModule()

/**
 * An optional module that fails is a feature the user silently does not have. Only logging it
 * means nobody outside a log file ever learns, which is why widening the optional tier needs
 * this first: trading "the app refuses to start" for "the feature is quietly missing" is not an
 * improvement unless the absence is visible (#789).
 */
function reportOptionalModuleFailure(tier: 'foreground' | 'deferred', moduleName: string): void {
  mainLog.warn(`Optional ${tier} module failed to load, continue startup`, {
    meta: { module: moduleName }
  })
  try {
    getAnalyticsMessageStore().add({
      source: 'system',
      severity: 'warn',
      title: 'A feature failed to start',
      message: `${moduleName} did not load. The app started without it.`,
      meta: { module: moduleName, tier }
    })
  } catch (error) {
    // Reporting must never be the thing that stops startup.
    mainLog.warn('Failed to record optional module failure', { error })
  }
}

const foregroundModulesToLoad = [
  databaseModule,
  projectModule,
  conversationModule,
  toolGatewayModule,
  mcpHostModule,
  a2aHostModule,
  sessionOrchestrationModule,
  secretVaultModule,
  storageModule,
  browserModule,
  browserConnectionModule,
  fileProtocolModule,
  shortcutModule,
  commonChannelModule,
  trayManagerModule,
  nativeCapabilitiesModule,
  networkModule,
  catalogModule,
  analyticsModule,
  platformPermissionModule,
  permissionModule, // Plugin permission management - before plugin module
  screenshotSessionModule,
  tdsCaptureModule,
  notificationModule,
  quickOpsModule,
  sentryModule,
  buildVerificationModule,
  updateServiceModule,
  systemUpdateModule,
  intelligenceModule,
  localAiCliModule,
  voiceModule,
  pluginModule,
  pluginLogModule,
  authModule,
  syncModule,
  flowBusModule, // Flow Transfer system - after plugin module
  divisionBoxModule,
  // CoreBox renderers subscribe during window creation; Clipboard stream handlers must exist first.
  clipboardModule,
  coreBoxModule,
  omniPanelModule,
  assistantModule,
  addonOpenerModule,
  privacyLifecycleModule,
  launcherImportModule,
  tuffDashboardModule,
  performanceReportModule,
  herdrCoreModule,
  terminalModule,
  downloadCenterModule
]

const deferredModulesToLoad = [
  extensionLoaderModule,
  FileSystemWatcher,
  snippetsModule,
  floatingNotesModule,
  scriptRunnerModule,
  macCalendarModule,
  macShortcutsModule,
  quickCameraModule
]

const modulesToLoad = [...foregroundModulesToLoad, ...deferredModulesToLoad]
const optionalModulesToLoad = new Set([
  trayManagerModule,
  snippetsModule,
  floatingNotesModule,
  scriptRunnerModule,
  macCalendarModule,
  macShortcutsModule,
  quickCameraModule
])

// Record when Electron becomes ready
let electronReadyTime: number

// Pre-initialize Sentry before `app.whenReady()` to satisfy @sentry/electron requirements.
try {
  sentryModule.preInitBeforeReady()
} catch (error) {
  mainLog.warn('Failed to pre-initialize Sentry', { error })
}

app.whenReady().then(async () => {
  // A duplicate launch already called app.quit(); bootstrapping here would open the database a
  // second time before that quit lands (#790).
  if (isDuplicateInstance()) {
    mainLog.info('Duplicate instance detected, skipping bootstrap')
    return
  }

  const canContinue = await enforceDevReleaseStartupConstraint()
  if (!canContinue) return

  electronReadyTime = Date.now()

  // Menu bar and About panel are window-less shell chrome, so they are installed here rather than
  // from a module: the first window that opens already has them, and neither depends on a loaded
  // module (`configureAboutPanel` only needs `app`, `installApplicationMenu` only the locale).
  configureAboutPanel()
  installApplicationMenu()

  // Names the sequence below, which is the only startup health check there is. A core/startup-health
  // module used to exist and this line read as its log; it was a 14-line generic helper nothing
  // imported, deleted in #802.
  const startupTimer = mainLog.time('Startup health check passed', 'success')
  const foregroundModuleLoadTimer = mainLog.time('Foreground modules loaded', 'success')
  mainLog.info('Electron ready, bootstrapping modules')

  try {
    // Wire all Axiomatic Design DIP ports before startup config reads, protocol init, or module loads.
    registerAllAxiomaticPorts()
    const analytics = getStartupAnalytics()
    const startupAppConfig = await readStartupAppConfig({
      databasePath: path.join(innerRootPath, 'modules', 'database', 'database.db'),
      legacyRoot: path.join(innerRootPath, 'modules', 'config'),
      key: StorageList.APP_SETTING
    })
    mainLog.info('Startup app configuration resolved', {
      meta: {
        source: startupAppConfig.source,
        fallbackReason: startupAppConfig.fallbackReason
      }
    })
    /**
     * Before any window opens and before the renderer can push its own locale: the persisted
     * choice is the only thing on this machine that knows the user's language, and the first
     * CoreBox query can arrive while the renderer is still hydrating its storage.
     */
    adoptPersistedLocale(startupAppConfig.settings)
    // A renderer's first navigation snapshots the session's protocol factories. Register tfile
    // before TouchApp creates or loads a window; later module initialization is idempotent.
    await fileProtocolModule.onInit()
    const touchApp = genTouchApp(startupAppConfig.settings)

    const modulesStartTime = Date.now()
    const moduleLoadMetrics: ModuleLoadMetric[] = []

    const handleModuleLoaded = async (
      moduleCtor: (typeof modulesToLoad)[number],
      metric: ModuleLoadMetric
    ) => {
      const moduleOrder = modulesToLoad.indexOf(moduleCtor)
      const normalizedMetric: ModuleLoadMetric = {
        ...metric,
        order: moduleOrder >= 0 ? moduleOrder : metric.order
      }
      moduleLoadMetrics.push(normalizedMetric)
      analytics.trackModuleLoad(
        normalizedMetric.name,
        normalizedMetric.loadTime,
        normalizedMetric.order
      )

      if (normalizedMetric.loadTime >= 80) {
        mainLog.warn(
          `[Startup] Slow module load: ${normalizedMetric.name} took ${formatDuration(normalizedMetric.loadTime)} (order: ${normalizedMetric.order})`
        )
        perfMonitor.recordMainReport({
          kind: 'channel.send.slow',
          eventName: `startup.module.${normalizedMetric.name}`,
          durationMs: normalizedMetric.loadTime,
          at: Date.now(),
          meta: { order: normalizedMetric.order }
        })
      }
      if (moduleCtor === storageModule) {
        try {
          const appSettings = getMainConfig(StorageList.APP_SETTING)
          applyLoggerConfig(appSettings)
          subscribeMainConfig(StorageList.APP_SETTING, (data) => {
            applyLoggerConfig(data)
          })
        } catch (error) {
          mainLog.warn('Failed to load logger configuration', { error })
        }

        try {
          const themeStyle = getMainConfig(StorageList.THEME_STYLE)
          applyNativeThemeSource(themeStyle)
          subscribeMainConfig(StorageList.THEME_STYLE, (data) => {
            applyNativeThemeSource(data)
          })
        } catch (error) {
          mainLog.warn('Failed to load native theme source', { error })
        }
      }
    }

    let foregroundModuleMetrics: ModuleLoadMetric[]
    try {
      foregroundModuleMetrics = (await loadStartupModules({
        modules: foregroundModulesToLoad,
        loadModule: async (moduleCtor) => {
          const order = (foregroundModulesToLoad as readonly unknown[]).indexOf(moduleCtor)
          const name = resolveStartupModuleName(moduleCtor, order)
          const exitContext = enterPerfContext(`StartupModule:${name}`, undefined, {
            mode: 'blocking',
            warnMs: 100
          })
          try {
            return await touchApp.moduleManager.loadModule(moduleCtor)
          } finally {
            exitContext()
          }
        },
        optionalModules: optionalModulesToLoad,
        onOptionalModuleLoadFailed: async (_moduleCtor, metric) => {
          reportOptionalModuleFailure('foreground', metric.name)
        },
        onLoaded: handleModuleLoaded
      })) as ModuleLoadMetric[]
    } finally {
      touchApp.markForegroundModulesLoaded()
    }

    const totalForegroundLoadTime = foregroundModuleMetrics.reduce((sum, m) => sum + m.loadTime, 0)
    const topSlowModules = [...foregroundModuleMetrics]
      .filter((m) => m.loadTime >= 30)
      .sort((a, b) => b.loadTime - a.loadTime)
      .slice(0, 5)
      .map((m) => `${m.name}: ${Math.round(m.loadTime)}ms`)

    foregroundModuleLoadTimer.end('Foreground modules loaded', {
      meta: {
        modules: foregroundModuleMetrics.length,
        totalLoadTimeMs: totalForegroundLoadTime,
        topSlowModules: topSlowModules.length ? topSlowModules.join(', ') : 'none'
      }
    })

    const rendererWaitTimer = mainLog.time('Renderer initialization wait', 'success')
    const rendererWaitStartedAt = Date.now()
    const rendererInitPromise = touchApp.waitUntilInitialized()
    if (touchApp.isSilentStart()) {
      void rendererInitPromise.catch((error) => {
        mainLog.error('Silent-start renderer initialization failed', { error })
        setQuitIntent('startup-failure', 'silent-renderer-initialization-failed')
        app.quit()
      })
    } else {
      await rendererInitPromise
    }
    const rendererWaitDuration = Date.now() - rendererWaitStartedAt
    rendererWaitTimer.end('Renderer initialization settled', {
      meta: { durationMs: rendererWaitDuration }
    })
    if (process.env.TUFF_SCREENSHOT_ACCEPTANCE === '1' && !app.isPackaged) {
      void touchApp
        .waitUntilInitialized()
        .then(() =>
          screenshotSessionModule.startStandalone('demo', 0, { bypassBetaFeatureGate: true })
        )
        .catch((error) => {
          mainLog.warn('Screenshot acceptance session failed to start', { error })
        })
    }

    startupTimer.end('Startup health check passed', {
      meta: {
        modules: foregroundModuleMetrics.length,
        foregroundModulesMs: totalForegroundLoadTime,
        rendererWaitMs: rendererWaitDuration,
        totalStartupMs: Date.now() - electronReadyTime
      }
    })

    const finalizeModuleBootstrap = (): void => {
      analytics.setMainProcessMetrics({
        processCreationTime: process.getCreationTime() || Date.now(),
        electronReadyTime,
        modulesLoadTime: Date.now() - modulesStartTime,
        totalModules: modulesToLoad.length,
        moduleDetails: [...moduleLoadMetrics]
      })

      touchEventBus.emit(TalexEvents.ALL_MODULES_LOADED, new AllModulesLoadedEvent())

      // Start the global polling service after all modules are loaded or deferred loading has failed.
      pollingService.start()
      idleBudgetCoordinator.start()
      try {
        const appSettings = getMainConfig(StorageList.APP_SETTING)
        startupLazyGuard.auditAfterBootstrap({
          appSettings,
          macCalendar: macCalendarModule.getSettings(),
          macShortcuts: macShortcutsModule.getSettings()
        })
      } catch (error) {
        mainLog.warn('Startup lazy-load audit skipped', { error })
      }
      touchEventBus.once(TalexEvents.WILL_QUIT, () => {
        idleBudgetCoordinator.destroy()
      })

      if (startupBenchmarkEnabled) {
        mainLog.info('Startup benchmark mode: scheduling app quit after deferred modules settled', {
          meta: { exitDelayMs: startupBenchmarkExitDelayMs }
        })
        setTimeout(() => {
          setQuitIntent('other', 'startup-benchmark-complete')
          app.quit()
        }, startupBenchmarkExitDelayMs)
      }
    }

    const loadDeferredModules = async (): Promise<void> => {
      const deferredModuleLoadTimer = mainLog.time('Deferred modules loaded', 'success')
      const deferredStartedAt = Date.now()
      try {
        const deferredModuleMetrics = (await loadStartupModules({
          modules: deferredModulesToLoad,
          loadModule: async (moduleCtor) => {
            const order = (deferredModulesToLoad as readonly unknown[]).indexOf(moduleCtor)
            const name = resolveStartupModuleName(moduleCtor, order)
            const exitContext = enterPerfContext(`StartupModule:deferred:${name}`, undefined, {
              mode: 'blocking',
              warnMs: 100
            })
            try {
              return await touchApp.moduleManager.loadModule(moduleCtor)
            } finally {
              exitContext()
            }
          },
          optionalModules: optionalModulesToLoad,
          onOptionalModuleLoadFailed: async (_moduleCtor, metric) => {
            reportOptionalModuleFailure('deferred', metric.name)
          },
          onLoaded: handleModuleLoaded
        })) as ModuleLoadMetric[]

        deferredModuleLoadTimer.end('Deferred modules loaded', {
          meta: {
            modules: deferredModuleMetrics.length,
            totalModules: moduleLoadMetrics.length,
            durationMs: Date.now() - deferredStartedAt
          }
        })
      } catch (error) {
        deferredModuleLoadTimer.end('Deferred module bootstrap failed', {
          level: 'warn',
          error
        })
        mainLog.error('Deferred module bootstrap failed', { error })
      } finally {
        finalizeModuleBootstrap()
      }
    }

    setImmediate(() => {
      void loadDeferredModules()
    })
  } catch (error) {
    foregroundModuleLoadTimer.end('Foreground module bootstrap failed', {
      level: 'warn',
      error
    })
    startupTimer.end('Bootstrap failed', {
      level: 'warn',
      error
    })
    mainLog.error('Main process bootstrap failed', { error })
    setQuitIntent('startup-failure', 'main-process-bootstrap-failed')
    app.quit()
  }
})
