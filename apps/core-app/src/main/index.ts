import type { ModuleLoadMetric } from './modules/analytics'
import type { LogLevel } from './utils/logger'

import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { DownloadStatus, StorageList } from '@talex-touch/utils'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import {
  loggerManager as moduleLoggerManager,
  LogLevel as ModuleLogLevel
} from '@talex-touch/utils/common/logger'
import { pollingService } from '@talex-touch/utils/common/utils/polling'
import { app, nativeTheme, protocol } from 'electron'
import { isBetaFeatureEnabled } from '../shared/beta-features'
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
import {
  loadStartupModules,
  resolveStartupModuleName,
  runTier0Parallel,
  Tier3LazyModuleLoader,
  type LazyTier3ModuleSpec
} from './core/startup-module-loader'
import { enforceDevReleaseStartupConstraint } from './core/startup-version-guard'
import { addonOpenerModule } from './modules/addon-opener'
import { analyticsModule, getStartupAnalytics } from './modules/analytics'
import { getAnalyticsMessageStore } from './modules/analytics/message-store'
import { assistantModule } from './modules/assistant'
import { authModule } from './modules/auth'
import { coreBoxModule } from './modules/box-tool/core-box/index'
import FileSystemWatcher from './modules/box-tool/file-system-watcher'
import { buildVerificationModule } from './modules/build-verification'
import { catalogModule } from './modules/catalog'
import { clipboardModule } from './modules/clipboard'
import { databaseModule } from './modules/database'
import { divisionBoxModule } from './modules/division-box'
import { downloadCenterModule } from './modules/download/download-center'
import { extensionLoaderModule } from './modules/extension-loader'
import { fileProtocolModule } from './modules/file-protocol'
import { flowBusModule } from './modules/flow-bus'
import { shortcutModule } from './modules/global-shortcon'
import { launcherWidgetsModule } from './modules/launcher-widgets'
import { nativeCapabilitiesModule } from './modules/native-capabilities'
import { networkModule } from './modules/network'
import { notificationModule } from './modules/notification'
import { PermissionModule } from './modules/permission'
import { pluginModule } from './modules/plugin/plugin-module'
import { privacyLifecycleModule } from './modules/privacy/privacy-module'
import { quickOpsModule } from './modules/quick-ops'
import { screenshotSessionModule } from './modules/screenshot-session'
import { secretVaultModule } from './modules/secret-vault'
import { sentryModule } from './modules/sentry'
import { startupLazyGuard } from './modules/startup-lazy-guard'
import { getMainConfig, storageModule, subscribeMainConfig } from './modules/storage'
import { readStartupAppConfig } from './modules/storage/app-config-repository'
import { systemUpdateModule } from './modules/system-update'
import { platformPermissionModule } from './modules/system/platform-permission-service'
import { performanceReportModule } from './modules/system/performance-report'
import { tuffDashboardModule } from './modules/system/tuff-dashboard'
import { tdsCaptureModule } from './modules/tds-capture'
import { trayManagerModule } from './modules/tray/tray-manager'
import { updateServiceModule } from './modules/update/UpdateService'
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

// No bypassCSP: renderer/index.html & corebox.html name `tfile:` in CSP directives (#785).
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

interface BootstrapConfigSnapshot {
  version: 1
  updatedAt: number
  appSettings: Record<string, unknown>
  themeStyle?: Record<string, unknown>
}

const BOOTSTRAP_SNAPSHOT_PATH = path.join(innerRootPath, 'config', 'bootstrap.json')
let bootstrapSnapshotWriteTimer: NodeJS.Timeout | null = null
let cachedSnapshotAppSettings: Record<string, unknown> | null = null
let cachedSnapshotThemeStyle: Record<string, unknown> | undefined = undefined

async function readBootstrapConfigSnapshot(): Promise<BootstrapConfigSnapshot | null> {
  try {
    const raw = await fs.readFile(BOOTSTRAP_SNAPSHOT_PATH, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<BootstrapConfigSnapshot>
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.appSettings === 'object' &&
      parsed.appSettings !== null
    ) {
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        appSettings: parsed.appSettings as Record<string, unknown>,
        themeStyle:
          typeof parsed.themeStyle === 'object' && parsed.themeStyle !== null
            ? (parsed.themeStyle as Record<string, unknown>)
            : undefined
      }
    }
  } catch {
    // Missing or unreadable snapshot falls back cleanly to SQLite startup config reader.
  }
  return null
}

function scheduleWriteBootstrapSnapshot(update: {
  appSettings?: unknown
  themeStyle?: unknown
}): void {
  if (isRecord(update.appSettings)) {
    cachedSnapshotAppSettings = update.appSettings
  }
  if (isRecord(update.themeStyle)) {
    cachedSnapshotThemeStyle = update.themeStyle
  }
  if (!cachedSnapshotAppSettings) return

  if (bootstrapSnapshotWriteTimer) {
    clearTimeout(bootstrapSnapshotWriteTimer)
  }
  bootstrapSnapshotWriteTimer = setTimeout(() => {
    bootstrapSnapshotWriteTimer = null
    const snapshot: BootstrapConfigSnapshot = {
      version: 1,
      updatedAt: Date.now(),
      appSettings: cachedSnapshotAppSettings!,
      ...(cachedSnapshotThemeStyle ? { themeStyle: cachedSnapshotThemeStyle } : {})
    }
    const tmpPath = `${BOOTSTRAP_SNAPSHOT_PATH}.tmp`
    void fs
      .mkdir(path.dirname(BOOTSTRAP_SNAPSHOT_PATH), { recursive: true })
      .then(() => fs.writeFile(tmpPath, JSON.stringify(snapshot), 'utf-8'))
      .then(() => fs.rename(tmpPath, BOOTSTRAP_SNAPSHOT_PATH))
      .catch((error) => {
        mainLog.debug('Failed to persist bootstrap config snapshot', { error })
      })
  }, 250)
  bootstrapSnapshotWriteTimer.unref?.()
}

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

function reportOptionalModuleFailure(
  tier: 'foreground' | 'deferred' | 'tier3',
  moduleName: string
): void {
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
    mainLog.warn('Failed to record optional module failure', { error })
  }
}

/**
 * Tier-1: Minimal core runtime required to make CoreBox + shortcuts + storage + plugins live.
 */
const tier1CoreModules = [
  databaseModule,
  storageModule,
  fileProtocolModule,
  shortcutModule,
  commonChannelModule,
  nativeCapabilitiesModule,
  networkModule,
  platformPermissionModule,
  permissionModule, // Plugin permission management - before plugin module
  pluginModule,
  pluginLogModule,
  flowBusModule, // Flow Transfer system - after plugin module
  divisionBoxModule,
  // CoreBox renderers subscribe during window creation; Clipboard & LauncherWidgets handlers must exist first.
  clipboardModule,
  launcherWidgetsModule,
  coreBoxModule,
  addonOpenerModule,
  privacyLifecycleModule,
  secretVaultModule,
  authModule
] as const

/**
 * Tier-2: Deferred idle background modules scheduled immediately after CoreBox is interactive.
 */
const tier2DeferredModules = [
  trayManagerModule,
  catalogModule,
  analyticsModule,
  screenshotSessionModule,
  tdsCaptureModule,
  notificationModule,
  quickOpsModule,
  sentryModule,
  buildVerificationModule,
  updateServiceModule,
  systemUpdateModule,
  assistantModule,
  tuffDashboardModule,
  performanceReportModule,
  downloadCenterModule,
  extensionLoaderModule,
  FileSystemWatcher
] as const

type StaticStartupModule = (typeof tier1CoreModules)[number] | (typeof tier2DeferredModules)[number]

/**
 * Tier-3: Heavy optional modules dynamically imported on demand (MainWindow open or enabled
 * feature trigger). Zero top-level static imports in `main/index.ts`, splitting them out of
 * the cold main-process bundle into separate Rollup chunks.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tier3LazyModuleSpecs: readonly LazyTier3ModuleSpec<any>[] = [
  {
    id: 'project',
    loader: async () => (await import('./modules/project')).projectModule,
    optional: true
  },
  {
    id: 'conversation',
    loader: async () => (await import('./modules/conversation')).conversationModule,
    optional: true
  },
  {
    id: 'tool-gateway',
    loader: async () => (await import('./modules/tool-gateway')).toolGatewayModule,
    optional: true
  },
  {
    id: 'mcp-host',
    loader: async () => (await import('./modules/mcp-host')).mcpHostModule,
    optional: true
  },
  {
    id: 'a2a-host',
    loader: async () => (await import('./modules/a2a-host')).a2aHostModule,
    optional: true
  },
  {
    id: 'remote-companion',
    loader: async () => (await import('./modules/remote-companion')).remoteCompanionModule,
    optional: true
  },
  {
    id: 'session-orchestration',
    loader: async () =>
      (await import('./modules/session-orchestration')).sessionOrchestrationModule,
    optional: true
  },
  {
    id: 'intelligence',
    loader: async () => (await import('./modules/ai/intelligence-module')).intelligenceModule,
    optional: true
  },
  {
    id: 'local-ai-cli',
    loader: async () => (await import('./modules/local-ai-cli')).localAiCliModule,
    optional: true
  },
  {
    id: 'voice',
    loader: async () => (await import('./modules/voice/voice-module')).voiceModule,
    optional: true
  },
  {
    id: 'browser',
    loader: async () => (await import('./modules/browser')).browserModule,
    optional: true
  },
  {
    id: 'browser-connection',
    loader: async () => (await import('./modules/browser-connection')).browserConnectionModule,
    optional: true
  },
  {
    id: 'sync',
    loader: async () => (await import('./modules/sync')).syncModule,
    optional: true
  },
  {
    id: 'terminal',
    loader: async () => (await import('./modules/terminal')).terminalModule,
    optional: true
  },
  {
    id: 'omni-panel',
    loader: async () => (await import('./modules/omni-panel')).omniPanelModule,
    optional: true
  },
  {
    id: 'launcher-import',
    loader: async () => (await import('./modules/launcher-import')).launcherImportModule,
    optional: true
  },
  {
    id: 'herdr-core',
    loader: async () => (await import('./modules/herdr-core')).herdrCoreModule,
    optional: true
  },
  {
    id: 'snippets',
    loader: async () => (await import('./modules/snippets')).snippetsModule,
    optional: true
  },
  {
    id: 'floating-notes',
    loader: async () => (await import('./modules/floating-notes')).floatingNotesModule,
    optional: true
  },
  {
    id: 'script-runner',
    loader: async () => (await import('./modules/script-runner')).scriptRunnerModule,
    optional: true
  },
  {
    id: 'mac-calendar',
    loader: async () => (await import('./modules/mac-calendar')).macCalendarModule,
    optional: true
  },
  {
    id: 'mac-shortcuts',
    loader: async () => (await import('./modules/mac-shortcuts')).macShortcutsModule,
    optional: true
  },
  {
    id: 'quick-camera',
    loader: async () => (await import('./modules/quick-camera')).quickCameraModule,
    optional: true
  }
]

const modulesToLoad: readonly StaticStartupModule[] = [...tier1CoreModules, ...tier2DeferredModules]
const optionalModulesToLoad = new Set<StaticStartupModule>([
  trayManagerModule,
  extensionLoaderModule,
  FileSystemWatcher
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
  if (isDuplicateInstance()) {
    mainLog.info('Duplicate instance detected, skipping bootstrap')
    return
  }

  const canContinue = await enforceDevReleaseStartupConstraint()
  if (!canContinue) return

  electronReadyTime = Date.now()

  const startupTimer = mainLog.time('Startup health check passed', 'success')
  const foregroundModuleLoadTimer = mainLog.time('Tier-1 core modules loaded', 'success')
  mainLog.info('Electron ready, executing 4-tier startup DAG')

  try {
    // Tier-0: Parallel core pre-boot (fast bootstrap.json snapshot + tfile: protocol + ports)
    registerAllAxiomaticPorts()
    const analytics = getStartupAnalytics()

    const [snapshot] = await runTier0Parallel([
      () => readBootstrapConfigSnapshot(),
      async () => await fileProtocolModule.onInit()
    ] as const)

    const startupAppConfig = snapshot
      ? {
          settings: snapshot.appSettings,
          source: 'bootstrap-snapshot',
          fallbackReason: undefined
        }
      : await readStartupAppConfig({
          databasePath: path.join(innerRootPath, 'modules', 'database', 'database.db'),
          legacyRoot: path.join(innerRootPath, 'modules', 'config'),
          key: StorageList.APP_SETTING
        })

    if (snapshot?.themeStyle) {
      applyNativeThemeSource(snapshot.themeStyle)
    }
    applyLoggerConfig(startupAppConfig.settings)

    mainLog.info('Startup app configuration resolved', {
      meta: {
        source: startupAppConfig.source,
        fallbackReason: startupAppConfig.fallbackReason
      }
    })

    adoptPersistedLocale(startupAppConfig.settings)
    configureAboutPanel()
    installApplicationMenu()

    const touchApp = genTouchApp(startupAppConfig.settings)

    const modulesStartTime = Date.now()
    const moduleLoadMetrics: ModuleLoadMetric[] = []

    const recordModuleMetric = (
      moduleName: string,
      loadTime: number,
      order: number
    ): ModuleLoadMetric => {
      const normalizedMetric: ModuleLoadMetric = {
        name: moduleName,
        loadTime,
        order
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
      return normalizedMetric
    }

    const handleModuleLoaded = async (
      moduleCtor: StaticStartupModule,
      metric: ModuleLoadMetric
    ) => {
      const moduleOrder = modulesToLoad.indexOf(moduleCtor)
      recordModuleMetric(
        metric.name,
        metric.loadTime,
        moduleOrder >= 0 ? moduleOrder : metric.order
      )

      if (moduleCtor === storageModule) {
        try {
          const appSettings = getMainConfig(StorageList.APP_SETTING)
          applyLoggerConfig(appSettings)
          scheduleWriteBootstrapSnapshot({ appSettings })
          subscribeMainConfig(StorageList.APP_SETTING, (data) => {
            applyLoggerConfig(data)
            scheduleWriteBootstrapSnapshot({ appSettings: data })
          })
        } catch (error) {
          mainLog.warn('Failed to load logger configuration', { error })
        }

        try {
          const themeStyle = getMainConfig(StorageList.THEME_STYLE)
          applyNativeThemeSource(themeStyle)
          scheduleWriteBootstrapSnapshot({ themeStyle })
          subscribeMainConfig(StorageList.THEME_STYLE, (data) => {
            applyNativeThemeSource(data)
            scheduleWriteBootstrapSnapshot({ themeStyle: data })
          })
        } catch (error) {
          mainLog.warn('Failed to load native theme source', { error })
        }
      }
    }

    // Tier-3 dynamic import loader (loaded on MainWindow demand or opt-in feature activation)
    const tier3Loader = new Tier3LazyModuleLoader({
      specs: tier3LazyModuleSpecs,
      loadModule: async (mod, spec) => {
        const exitContext = enterPerfContext(`StartupModule:tier3:${spec.id}`, undefined, {
          mode: 'blocking',
          warnMs: 100
        })
        try {
          return await touchApp.moduleManager.loadModule(mod)
        } finally {
          exitContext()
        }
      },
      onLoaded: (_mod, metric) => {
        recordModuleMetric(metric.name, metric.loadTime, modulesToLoad.length + metric.order)
      },
      onOptionalModuleLoadFailed: (spec, error) => {
        if (error) {
          mainLog.warn(`Tier-3 module '${spec.id}' threw during lazy load`, { error })
        }
        reportOptionalModuleFailure('tier3', spec.id)
      }
    })

    // Protect active user work from 90s auto-hibernation (downloads, PTY terminals, AI/conversation streams)
    touchApp.registerHibernationBlocker('downloads', () => {
      try {
        return downloadCenterModule
          .getAllTasks()
          .some(
            (task) =>
              task.status === DownloadStatus.DOWNLOADING || task.status === DownloadStatus.PENDING
          )
      } catch {
        return false
      }
    })

    touchApp.registerHibernationBlocker('terminal', () => {
      const loadedTerminal = tier3Loader.getLoaded('terminal') as
        | { core?: { sessions?: { size?: number }; creations?: { size?: number } } }
        | undefined
      const core = loadedTerminal?.core
      return Boolean((core?.sessions?.size ?? 0) > 0 || (core?.creations?.size ?? 0) > 0)
    })

    touchApp.registerHibernationBlocker('ai-conversation', () => {
      const loadedConversation = tier3Loader.getLoaded('conversation') as
        | {
            runner?: {
              slots?: { size?: number }
              rollbacks?: { size?: number }
              service?: { claims?: { size?: number } }
            }
          }
        | undefined
      if (
        (loadedConversation?.runner?.slots?.size ?? 0) > 0 ||
        (loadedConversation?.runner?.rollbacks?.size ?? 0) > 0 ||
        (loadedConversation?.runner?.service?.claims?.size ?? 0) > 0
      ) {
        return true
      }

      const loadedCli = tier3Loader.getLoaded('local-ai-cli') as
        | {
            taskProcesses?: { size?: number }
            persistentPiStarts?: { size?: number }
            persistentPiSessions?: Map<string, { session?: { hasActiveTurn?: boolean } }>
          }
        | undefined
      if (
        (loadedCli?.taskProcesses?.size ?? 0) > 0 ||
        (loadedCli?.persistentPiStarts?.size ?? 0) > 0
      ) {
        return true
      }
      if (loadedCli?.persistentPiSessions) {
        for (const handle of loadedCli.persistentPiSessions.values()) {
          if (handle?.session?.hasActiveTurn) {
            return true
          }
        }
      }

      try {
        const win = touchApp.window.window
        const webContents = win.webContents
        if (webContents && !webContents.isDestroyed()) {
          const channel = touchApp.channel as { keyManager?: unknown } | null | undefined
          const transport = getTuffTransportMain(
            touchApp.channel,
            channel?.keyManager ?? channel
          ) as { streamOwnerCleanupsBySender?: WeakMap<object, Set<() => void>> } | undefined
          if ((transport?.streamOwnerCleanupsBySender?.get(webContents)?.size ?? 0) > 0) {
            return true
          }
        }
      } catch {
        // Transport may not be initialized yet.
      }
      return false
    })

    // Tier-1: Core runtime bootstrap (CoreBox + shortcuts + storage + plugins + clipboard)
    let tier1Metrics: ModuleLoadMetric[]
    try {
      tier1Metrics = (await loadStartupModules({
        modules: tier1CoreModules,
        loadModule: async (moduleCtor) => {
          const order = (tier1CoreModules as readonly unknown[]).indexOf(moduleCtor)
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

    const totalTier1LoadTime = tier1Metrics.reduce((sum, m) => sum + m.loadTime, 0)
    const topSlowModules = [...tier1Metrics]
      .filter((m) => m.loadTime >= 30)
      .sort((a, b) => b.loadTime - a.loadTime)
      .slice(0, 5)
      .map((m) => `${m.name}: ${Math.round(m.loadTime)}ms`)

    foregroundModuleLoadTimer.end('Tier-1 core modules loaded', {
      meta: {
        modules: tier1Metrics.length,
        totalLoadTimeMs: totalTier1LoadTime,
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
        modules: tier1Metrics.length,
        foregroundModulesMs: totalTier1LoadTime,
        rendererWaitMs: rendererWaitDuration,
        totalStartupMs: Date.now() - electronReadyTime
      }
    })

    const loadEnabledBackgroundTier3Modules = async (): Promise<void> => {
      try {
        const appSettings = getMainConfig(StorageList.APP_SETTING) as Record<string, unknown>
        const eagerIds: string[] = []
        if (isBetaFeatureEnabled(appSettings, 'omniPanel')) {
          eagerIds.push('omni-panel')
        }
        const voiceEnabled =
          (appSettings.voiceInput as { enabled?: unknown } | undefined)?.enabled === true ||
          isBetaFeatureEnabled(appSettings, 'voiceDictation') ||
          isBetaFeatureEnabled(appSettings, 'voiceQuickEdit')
        if (voiceEnabled) {
          eagerIds.push('voice')
        }
        for (const id of eagerIds) {
          await tier3Loader.ensureLoaded(id)
        }
      } catch (error) {
        mainLog.debug('Skipped opt-in Tier-3 background check', { error })
      }
    }

    let tier3MainWindowTriggered = false
    const triggerTier3ForMainWindow = (): void => {
      if (tier3MainWindowTriggered) return
      tier3MainWindowTriggered = true
      setImmediate(() => {
        void tier3Loader.ensureMainWindowModules().catch((error) => {
          mainLog.warn('Tier-3 MainWindow module activation encountered an error', { error })
        })
      })
    }

    const finalizeModuleBootstrap = (): void => {
      analytics.setMainProcessMetrics({
        processCreationTime: process.getCreationTime() || Date.now(),
        electronReadyTime,
        modulesLoadTime: Date.now() - modulesStartTime,
        totalModules: modulesToLoad.length + tier3LazyModuleSpecs.length,
        moduleDetails: [...moduleLoadMetrics]
      })

      touchEventBus.emit(TalexEvents.ALL_MODULES_LOADED, new AllModulesLoadedEvent())

      pollingService.start()
      idleBudgetCoordinator.start()

      // Activate Tier-3 modules on MainWindow demand (immediately if MainWindow is already open,
      // or lazily when the user first reveals MainWindow after a silent start).
      touchApp.onMainWindowDemand(triggerTier3ForMainWindow)

      // Activate any user-enabled background opt-in features (e.g. OmniPanel / Voice hotkeys)
      void loadEnabledBackgroundTier3Modules()

      try {
        const appSettings = getMainConfig(StorageList.APP_SETTING)
        const loadedMacCalendar = tier3Loader.getLoaded('mac-calendar') as
          | { getSettings?: () => { enabled?: boolean; showInMenuBar?: boolean } | null }
          | undefined
        const loadedMacShortcuts = tier3Loader.getLoaded('mac-shortcuts') as
          | { getSettings?: () => { enabled?: boolean } | null }
          | undefined
        startupLazyGuard.auditAfterBootstrap({
          appSettings,
          macCalendar: loadedMacCalendar?.getSettings?.() ?? null,
          macShortcuts: loadedMacShortcuts?.getSettings?.() ?? null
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

    const loadTier2DeferredModules = async (): Promise<void> => {
      const deferredModuleLoadTimer = mainLog.time('Tier-2 deferred modules loaded', 'success')
      const deferredStartedAt = Date.now()
      try {
        const deferredModuleMetrics = (await loadStartupModules({
          modules: tier2DeferredModules,
          loadModule: async (moduleCtor) => {
            const order = (tier2DeferredModules as readonly unknown[]).indexOf(moduleCtor)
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

        deferredModuleLoadTimer.end('Tier-2 deferred modules loaded', {
          meta: {
            modules: deferredModuleMetrics.length,
            totalModules: moduleLoadMetrics.length,
            durationMs: Date.now() - deferredStartedAt
          }
        })
      } catch (error) {
        deferredModuleLoadTimer.end('Tier-2 deferred module bootstrap failed', {
          level: 'warn',
          error
        })
        mainLog.error('Tier-2 deferred module bootstrap failed', { error })
      } finally {
        finalizeModuleBootstrap()
      }
    }

    setImmediate(() => {
      void loadTier2DeferredModules()
    })
  } catch (error) {
    foregroundModuleLoadTimer.end('Tier-1 core module bootstrap failed', {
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
