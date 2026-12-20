import type { AppSetting, MaybePromise, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { TuffItem } from '@talex-touch/utils'
import type {
  ClipboardActionResult,
  ClipboardAnnotateRequest,
  ClipboardAnnotateResponse,
  ClipboardApplyRequest,
  ClipboardCaptureSource,
  ClipboardChangePayload,
  ClipboardCopyAndPasteRequest,
  ClipboardDeleteRequest,
  ClipboardGetImageUrlRequest,
  ClipboardGetImageUrlResponse,
  ClipboardPreviewImageRequest,
  ClipboardPreviewImageResponse,
  ClipboardItem,
  ClipboardMetaQueryRequest,
  ClipboardQueryRequest,
  ClipboardReadImageRequest,
  ClipboardReadImageResponse,
  ClipboardReadResponse,
  ClipboardSetFavoriteRequest,
  ClipboardStatus,
  ClipboardWriteRequest
} from '@talex-touch/utils/transport/events/types'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import type * as schema from '../db/schema'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { CAPABILITY_AUTH_MIN_VERSION } from '@talex-touch/utils/plugin'
import { TuffInputType } from '@talex-touch/utils/transport/events/types'
import fs from 'node:fs'
import { clipboard, powerMonitor, shell } from 'electron'
import { TalexEvents, touchEventBus } from '../core/eventbus/touch-event'
import { dbWriteScheduler } from '../db/db-write-scheduler'
import { isStartupDegradeActive } from '../db/startup-degrade'
import { clipboardHistory } from '../db/schema'
import { APP_TASK_GATE_STARTUP_WAIT_MS, appTaskGate } from '../service/app-task-gate'
import { normalizeRenderableSource } from '../utils/local-renderable-assets'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { normalizeAbsolutePath } from '@talex-touch/utils/common/utils/safe-path'
import { normalizeDarwinUsersPath } from '../utils/local-file-policy'
import { createLogger, type LogOptions } from '../utils/logger'
import { perfMonitor } from '../utils/perf-monitor'
import { BaseModule } from './abstract-base-module'
import { databaseModule } from './database'
import {
  CLIPBOARD_NOTE_METADATA_KEY,
  CLIPBOARD_TAGS_METADATA_KEY,
  forecastClipboardRetention,
  readClipboardAnnotation
} from '@talex-touch/utils/clipboard'
import { DEFAULT_PRIVACY_RETENTION_POLICY } from './privacy/retention-policy'
import { createMainPrivacyRetentionPolicyStore } from './privacy/retention-policy-store'
import { getPermissionModule } from './permission'
import { getMainConfig, isMainStorageReady, subscribeMainConfig } from './storage'
import { activeAppService } from './system/active-app'
import { foregroundAppSnapshotStore } from './system/foreground-app-snapshot'
import { getLocale } from '../utils/i18n-helper'
import { getClipboardPorts } from './clipboard/clipboard-ports'
import {
  createIneligibleClipboardFreshnessState,
  type ClipboardFreshnessState
} from './clipboard/clipboard-freshness'
import {
  CLIPBOARD_TEXT_FORMATS,
  ClipboardFreshnessStore,
  ClipboardHelper,
  detectClipboardFormatFlags,
  includesAnyClipboardFormat
} from './clipboard/clipboard-capture-freshness'
import { ClipboardCapturePipeline } from './clipboard/clipboard-capture-pipeline'
import {
  DEFAULT_CLIPBOARD_CLASSIFICATION_SETTINGS,
  resolveClipboardClassificationSettings,
  type ClipboardClassificationSettings
} from './clipboard/clipboard-classification-settings'
import { backfillClipboardRetentionProtection } from './clipboard/clipboard-retention-backfill'
import {
  normalizeClipboardWritePayload,
  type ClipboardHistoryQueryInput
} from './clipboard/clipboard-request-normalizer'
import {
  ClipboardTransportHandlersRegistry,
  type ClipboardWritePayload
} from './clipboard/clipboard-transport-handlers'
import {
  ClipboardHistoryPersistence,
  type IClipboardItem
} from './clipboard/clipboard-history-persistence'
import { ClipboardImagePersistence } from './clipboard/clipboard-image-persistence'
import { ClipboardAutopasteAutomation } from './clipboard/clipboard-autopaste-automation'
import { ClipboardService, type ClipboardServiceHealth } from './clipboard/clipboard-service'
import { ElectronClipboardReader, type ClipboardReader } from './clipboard/clipboard-reader'
import { ClipboardMetaPersistence } from './clipboard/clipboard-meta-persistence'
import {
  resolveClipboardPollingSettings,
  resolveClipboardTargetPollingIntervalMs,
  type ClipboardPollingSettings
} from './clipboard/clipboard-polling-policy'
import { isClipboardCaptureSuppressed } from './clipboard/clipboard-capture-suppression'
import {
  CLIPBOARD_DEFER_GRACE_MS,
  ClipboardDeferredCapture,
  createDeferralSignal,
  isDeferrableClipboardSource,
  mergeDeferralSignals,
  type ClipboardDeferralSignal,
  type ClipboardDeferredRetry
} from './clipboard/clipboard-deferred-capture'
import { registerClipboardHostService } from './clipboard/clipboard-host-service'
import type { ClipboardHostService } from './clipboard/clipboard-host-service'
import {
  ClipboardStageBEnrichment,
  type ClipboardStageBJob
} from './clipboard/clipboard-stage-b-enrichment'

export type { IClipboardItem } from './clipboard/clipboard-history-persistence'

const clipboardLog = createLogger('Clipboard')
const CLIPBOARD_POLL_TASK_ID = 'clipboard.monitor'
const CLIPBOARD_ACTIVE_APP_REFRESH_TASK_ID = 'clipboard.active-app.refresh'
const CLIPBOARD_ACTIVE_APP_REFRESH_INTERVAL_MS = 1500
const CLIPBOARD_DEFAULT_POLL_INTERVAL_MS = 3000
const CLIPBOARD_LAG_ADAPT_WINDOW_MS = 8000
const CLIPBOARD_LAG_ADAPT_ERROR_MS = 1000
const CLIPBOARD_LAG_SKIP_LOG_THROTTLE_MS = 5000
/** Upper bound on how long a CoreBox-show capture waits for app tasks to drain. */
const CLIPBOARD_APP_TASK_WAIT_MS = 200
/** How long a change signal dropped by the app-task gate waits before it looks at the gate again. */
const CLIPBOARD_APP_TASK_RETRY_MS = 3000
const pollingService = PollingService.getInstance()

interface ClipboardMonitorOptions {
  bypassCooldown?: boolean
  source?: ClipboardCaptureSource
  deferRound?: number
  signal?: ClipboardDeferralSignal
}

interface ClipboardCheckOptions {
  bypassCooldown?: boolean
  source: ClipboardCaptureSource
  deferRound?: number
  signal?: ClipboardDeferralSignal
}

function isOnBatteryPowerSafe(): boolean {
  try {
    if (typeof powerMonitor.isOnBatteryPower === 'function') {
      return powerMonitor.isOnBatteryPower()
    }
    const monitor = powerMonitor as { onBatteryPower?: boolean }
    return monitor.onBatteryPower ?? false
  } catch {
    return false
  }
}

const CLIPBOARD_META_LOG_THROTTLE_MS = 5_000
const CLIPBOARD_STAGE_B_LOG_THROTTLE_MS = 5_000
const ACTIVE_APP_QUERY_WITHOUT_ICON = Object.freeze({ includeIcon: false })
const TRANSPORT_META_KEYS = [
  'image_original_url',
  'image_preview_url',
  'image_content_kind',
  'image_size',
  'image_file_size',
  'ocr_status',
  'ocr_text',
  'ocr_excerpt',
  'ocr_language',
  'ocr_confidence',
  'ocr_keywords',
  'ocr_provider',
  'ocr_model'
] as const

export class ClipboardModule extends BaseModule {
  /** 当前生效的类别保留时长；null 表示永久保留或策略关闭。见 refreshRetentionPolicy。 */
  private clipboardRetentionMs: number | null =
    DEFAULT_PRIVACY_RETENTION_POLICY.categories['clipboard-history'].retentionMs
  private transport: ITuffTransportMain | null = null
  private clipboardHostServiceDisposer: (() => void) | null = null
  private ocrStarted = false
  private ocrStartPromise: Promise<void> | null = null
  private disposeOcrReadyListener: (() => void) | null = null
  private readonly transportHandlers = new ClipboardTransportHandlersRegistry()
  private clipboardFreshness = new ClipboardFreshnessStore()
  private readonly autopasteAutomation = new ClipboardAutopasteAutomation({
    hasDatabase: () => Boolean(this.db),
    getItemById: async (id) => await this.getItemById(id),
    rememberFreshness: (item) => {
      this.rememberClipboardFreshness(
        item,
        createIneligibleClipboardFreshnessState('history-apply')
      )
    },
    primeImage: (image) => {
      this.clipboardHelper?.primeImage(image)
    },
    primeFiles: (files) => {
      this.clipboardHelper?.primeFiles(files)
    },
    markText: (text) => {
      this.clipboardHelper?.markText(text)
    },
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    },
    logError: (message, data?: LogOptions) => {
      clipboardLog.error(message, data)
    },
    logDebug: (message, data?: LogOptions) => {
      clipboardLog.debug(message, data)
    }
  })
  private readonly imagePersistence = new ClipboardImagePersistence({
    getDatabase: () => this.db,
    getReader: () => this.resolveClipboardReader(),
    logInfo: (message, data?: LogOptions) => {
      clipboardLog.info(message, data)
    },
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    }
  })
  private readonly clipboardService = new ClipboardService({
    isDestroyed: () => this.isDestroyed,
    scheduleMonitor: (options) => {
      void this.runClipboardMonitor(options)
    },
    onModeChange: (health) => {
      this.handleWatcherModeChange(health)
    },
    logInfo: (message, data?: LogOptions) => {
      clipboardLog.info(message, data)
    },
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    },
    logDebug: (message, data?: LogOptions) => {
      clipboardLog.debug(message, data)
    }
  })
  private readonly metaPersistence = new ClipboardMetaPersistence({
    getDatabase: () => this.db,
    resolveAuxDb: () => {
      // Enqueue-time resolution (R3): refresh the module-wide capture so
      // reads and every other this.db write stay coherent with the write
      // target once the background aux init completes.
      const db = databaseModule.getAuxDb()
      if (db !== this.db) {
        this.db = db
        this.historyPersistence.setDatabase(db)
      }
      return { db, isAux: databaseModule.isAuxReady() }
    },
    isDestroyed: () => this.isDestroyed,
    logDebug: (message, data?: LogOptions) => {
      clipboardLog.debug(message, data)
    },
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    }
  })
  private historyPersistence = new ClipboardHistoryPersistence({
    onForgetFreshness: (id) => {
      this.clipboardFreshness.delete(id)
    },
    onChange: () => {
      this.notifyTransportChange()
    },
    deleteImageFile: (filePath) => {
      void this.imagePersistence.deleteImageFile(filePath)
    },
    isWithinTempBaseDir: (filePath) => this.imagePersistence.isWithinTempBaseDir(filePath),
    normalizeRenderableSource: (source) => {
      return normalizeRenderableSource(source)
    }
  })
  private readonly stageBEnrichment = new ClipboardStageBEnrichment({
    getClassificationSettings: () => this.readClassificationSettings(),
    getDatabase: () => this.db,
    getCachedItemById: (clipboardId) => this.historyPersistence.getCachedItemById(clipboardId),
    getActiveAppSnapshot: () => this.getActiveAppSnapshot(),
    getAppLanguageHint: () => getLocale(),
    getLatestGeneration: () => this.clipboardStageBGeneration,
    enqueueOcr: async (job) => {
      const ocrPort = getClipboardPorts().ocr
      if (typeof ocrPort.isReady === 'function' && !ocrPort.isReady()) {
        void this.ensureOcrServiceStarted('clipboard-image').catch((error) =>
          clipboardLog.error('Failed to start OCR service', { error })
        )
        return
      }
      await this.ensureOcrServiceStarted('clipboard-image')
      await ocrPort.enqueueFromClipboard(job)
    },
    patchCachedMeta: (clipboardId, patch) => {
      this.handleMetaPatch(clipboardId, patch)
    },
    updateCachedSource: (clipboardId, sourceApp) => {
      this.historyPersistence.updateCachedSource(clipboardId, sourceApp)
    },
    metaPersistence: this.metaPersistence,
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    },
    logDebug: (message, data?: LogOptions) => {
      clipboardLog.debug(message, data)
    }
  })
  private readonly capturePipeline = new ClipboardCapturePipeline({
    getClassificationSettings: () => this.readClassificationSettings(),
    getDatabase: () => this.db,
    getClipboardHelper: () => this.clipboardHelper,
    getReader: () => this.resolveClipboardReader(),
    getLastSuccessfulScanAt: () => this.lastSuccessfulClipboardScanAt,
    getLastImagePersistAt: () => this.lastImagePersistAt,
    getTransport: () => this.transport,
    imagePersistence: this.imagePersistence,
    metaPersistence: this.metaPersistence,
    rememberFreshness: (item, freshness) => {
      this.rememberClipboardFreshness(item, freshness)
    },
    updateMemoryCache: (item) => {
      this.updateMemoryCache(item)
    },
    notifyTransportChange: () => {
      this.notifyTransportChange()
    },
    enqueueStageB: (job) => {
      this.enqueueClipboardStageB(job)
    },
    shouldLogMetaQueuePressure: (now) => this.shouldLogMetaQueuePressure(now),
    setLastSuccessfulScanAt: (value) => {
      this.lastSuccessfulClipboardScanAt = value
    },
    setLastImagePersistAt: (value) => {
      this.lastImagePersistAt = value
    },
    setCooldownUntil: (value) => {
      this.clipboardCheckCooldownUntil = value
    },
    setTaskMeta: (meta) => {
      pollingService.setTaskMeta(CLIPBOARD_POLL_TASK_ID, meta)
    },
    checkPluginPermission: (pluginId, apiName, sdkapi) => {
      const permModule = getPermissionModule()
      if (!permModule) return false
      return permModule.checkPermission(pluginId, apiName, sdkapi).allowed
    },
    logInfo: (message, data?: LogOptions) => {
      clipboardLog.info(message, data)
    },
    logWarn: (message, data?: LogOptions) => {
      clipboardLog.warn(message, data)
    }
  })

  private isDestroyed = false
  private clipboardHelper?: ClipboardHelper
  private db?: LibSQLDatabase<typeof schema>
  private monitoringStarted = false
  private clipboardCheckCooldownUntil = 0
  private clipboardCheckInFlight = false
  private clipboardCheckPending = false
  private clipboardCheckPendingOptions: ClipboardMonitorOptions | null = null
  private clipboardCheckWaiters: Array<() => void> = []
  // Native-watch change count sampled at our last capture. While the native
  // watcher is active it fires on every OS clipboard change, so an unchanged
  // count means nothing has changed since — letting us skip a redundant capture
  // (and its synchronous, main-thread-blocking clipboard reads).
  private lastCaptureChangeToken: number | null = null
  // Fallback reader used when the native (off-thread) reader is unavailable.
  private electronReader: ElectronClipboardReader | null = null
  private clipboardStageBJob: ClipboardStageBJob | null = null
  private clipboardStageBInFlight = false
  private clipboardStageBGeneration = 0
  private activeAppRefreshInFlight = false
  private lastStageBLogAt = 0
  private lastMetaQueuePressureLogAt = 0
  private coreBoxVisible = false
  private currentPollIntervalMs = CLIPBOARD_DEFAULT_POLL_INTERVAL_MS
  private lastSuccessfulClipboardScanAt: number | null = null
  private appSettingSnapshot: AppSetting | null = null
  private unsubscribeAppSetting: (() => void) | null = null
  private pollingSubscriptionsSetup = false
  private powerListenersSetup = false
  private lastImagePersistAt = 0
  private lastLagSkipLogAt = 0
  private readonly deferredCapture = new ClipboardDeferredCapture((retry) => {
    this.runDeferredCapture(retry)
  })
  private coreBoxBaselineCaptureQueued = false
  private readonly handlePowerStateChanged = (): void => {
    if (this.coreBoxVisible) return
    this.updateClipboardPolling()
  }

  private readonly handleAppSettingChange = (value: AppSetting): void => {
    this.appSettingSnapshot = value
    this.updateClipboardPolling()
  }

  private readonly handleCoreBoxShown = (): void => {
    this.coreBoxVisible = true
    this.updateClipboardPolling()
    this.scheduleCoreBoxBaselineCapture()
  }

  private readonly handleCoreBoxHidden = (): void => {
    this.coreBoxVisible = false
    this.updateClipboardPolling()
  }

  private readonly handleAllModulesLoaded = (): void => {
    this.ensureAppSettingSubscription()
    this.updateClipboardPolling()
  }

  private activeAppCache: {
    value: Awaited<ReturnType<typeof activeAppService.getActiveApp>> | null
    fetchedAt: number
  } | null = null
  private transportChannel: unknown = null

  private readonly activeAppCacheTtlMs = 5000

  static key: symbol = Symbol.for('Clipboard')
  name: ModuleKey = ClipboardModule.key

  constructor() {
    super(ClipboardModule.key, {
      create: true,
      dirName: 'clipboard'
    })
  }

  getImagePersistenceForPrivacy(): ClipboardImagePersistence {
    return this.imagePersistence
  }

  evictCommittedRetentionIdsForPrivacy(ids: readonly number[]): void {
    this.historyPersistence.evictCommittedRetentionIds(ids)
  }

  private resolvePollingSettings(): ClipboardPollingSettings {
    const appSetting = this.appSettingSnapshot
    const raw = appSetting?.tools?.clipboardPolling
    return resolveClipboardPollingSettings(raw)
  }

  private isLowBatteryState(): boolean {
    return isOnBatteryPowerSafe()
  }

  private resolveTargetPollingIntervalMs(): number {
    return resolveClipboardTargetPollingIntervalMs({
      settings: this.resolvePollingSettings(),
      coreBoxVisible: this.coreBoxVisible,
      onBattery: this.isLowBatteryState(),
      startupDegradeActive: isStartupDegradeActive(),
      queueStats: dbWriteScheduler.getStats(),
      lagSnapshot: perfMonitor.getRecentEventLoopLagSnapshot()
    })
  }

  private restartClipboardPolling(intervalMs: number): void {
    if (this.isDestroyed) return
    if (!this.clipboardHelper) return

    if (pollingService.isRegistered(CLIPBOARD_POLL_TASK_ID)) {
      pollingService.unregister(CLIPBOARD_POLL_TASK_ID)
    }

    this.currentPollIntervalMs = intervalMs

    if (intervalMs < 0) {
      return
    }

    const initialDelayMs = this.coreBoxVisible ? 500 : 1000
    pollingService.register(
      CLIPBOARD_POLL_TASK_ID,
      () => {
        setImmediate(() => {
          void this.runClipboardMonitor({
            source: this.coreBoxVisible ? 'visible-poll' : 'background-poll'
          })
        })
      },
      {
        interval: intervalMs,
        unit: 'milliseconds',
        initialDelayMs,
        lane: 'realtime',
        backpressure: 'latest_wins',
        dedupeKey: CLIPBOARD_POLL_TASK_ID,
        maxInFlight: 1,
        timeoutMs: 5000,
        jitterMs: 50
      }
    )
    pollingService.start()
  }

  private updateClipboardPolling(force = false): void {
    const targetIntervalMs = this.resolveTargetPollingIntervalMs()
    if (!force && this.currentPollIntervalMs === targetIntervalMs) {
      return
    }
    this.restartClipboardPolling(targetIntervalMs)
  }

  private async startNativeClipboardWatcher(): Promise<void> {
    await this.clipboardService.start()
  }

  private stopNativeClipboardWatcher(): void {
    this.clipboardService.stop()
  }

  /**
   * Current clipboard capture-engine status (native watch vs polling fallback).
   * Queryable by developers via `ClipboardEvents.getStatus` so a degraded /
   * silent-fallback state is observable without a UI. Exposes engine health only.
   */
  public getStatus(): ClipboardStatus {
    const health = this.clipboardService.getHealth()
    return {
      ...health,
      pollIntervalMs: this.currentPollIntervalMs
    }
  }

  /**
   * Telemetry hook for watch-mode transitions. Emits a warn-level perf incident
   * when the native watcher is enabled but unavailable (we silently fell back to
   * polling), so the regression surfaces in the perf/diagnostics pipeline instead
   * of only a log line.
   */
  private handleWatcherModeChange(health: ClipboardServiceHealth): void {
    if (this.isDestroyed) return
    if (health.degraded) {
      perfMonitor.recordMainReport({
        kind: 'clipboard.watcher.degraded',
        eventName: health.lastError ?? 'native-watch-unavailable',
        durationMs: 0,
        level: 'warn',
        meta: {
          enabled: health.enabled,
          nativeActive: health.nativeActive,
          lastError: health.lastError,
          lastErrorAt: health.lastErrorAt
        }
      })
    } else if (health.mode === 'native') {
      perfMonitor.recordMainReport({
        kind: 'clipboard.watcher.native',
        eventName: 'active',
        durationMs: 0,
        meta: { activatedAt: health.activatedAt }
      })
    }
  }

  /**
   * Wait for app tasks to drain before running deferred one-shot startup work,
   * but proceed anyway once the bound elapses. Skipping is not an option here:
   * unlike the per-capture wait in checkClipboard, there is no next attempt.
   */
  private async waitForAppTasksBeforeStartupWork(label: string): Promise<void> {
    const becameIdle = await appTaskGate.waitForIdle(APP_TASK_GATE_STARTUP_WAIT_MS)
    if (becameIdle) {
      return
    }
    clipboardLog.warn('Proceeding with deferred clipboard startup work before app tasks drained', {
      meta: { label, waitedMs: APP_TASK_GATE_STARTUP_WAIT_MS }
    })
  }

  private isCoreBoxWindowVisible(): boolean {
    return getClipboardPorts().coreBox.isCoreBoxWindowVisible()
  }

  private scheduleCoreBoxBaselineCapture(): void {
    if (this.coreBoxBaselineCaptureQueued) {
      return
    }

    this.coreBoxBaselineCaptureQueued = true
    // Bounded: the queued latch above is only cleared in the .then(), so an
    // unbounded wait on a gate that never drains would leave it stuck true and
    // no further baseline capture could ever be scheduled for the rest of the
    // session.
    void this.waitForAppTasksBeforeStartupWork('corebox-baseline-capture')
      .then(() => {
        this.coreBoxBaselineCaptureQueued = false
        if (this.isDestroyed || (!this.coreBoxVisible && !this.isCoreBoxWindowVisible())) {
          return
        }

        void this.runClipboardMonitor({
          source: 'corebox-show-baseline',
          bypassCooldown: true
        })
      })
      .catch((error) => {
        this.coreBoxBaselineCaptureQueued = false
        clipboardLog.warn('Failed to run CoreBox clipboard baseline after idle', { error })
      })
  }

  private syncCoreBoxVisibleBaselineAfterIdle(): void {
    if (!this.isCoreBoxWindowVisible()) {
      return
    }

    if (!this.coreBoxVisible) {
      this.coreBoxVisible = true
      this.updateClipboardPolling()
    }
    this.scheduleCoreBoxBaselineCapture()
  }

  private ensureAppSettingSubscription(): void {
    if (this.unsubscribeAppSetting) return
    if (!isMainStorageReady()) return

    this.appSettingSnapshot = getMainConfig(StorageList.APP_SETTING)
    this.unsubscribeAppSetting = subscribeMainConfig(StorageList.APP_SETTING, (value) => {
      this.handleAppSettingChange(value as AppSetting)
    })
  }

  private setupPollingSubscriptions(): void {
    if (this.pollingSubscriptionsSetup) return
    this.pollingSubscriptionsSetup = true

    this.ensureAppSettingSubscription()

    touchEventBus.on(TalexEvents.COREBOX_WINDOW_SHOWN, this.handleCoreBoxShown)
    touchEventBus.on(TalexEvents.COREBOX_WINDOW_HIDDEN, this.handleCoreBoxHidden)
    touchEventBus.on(TalexEvents.ALL_MODULES_LOADED, this.handleAllModulesLoaded)
  }

  private setupPowerListeners(): void {
    if (this.powerListenersSetup) return
    this.powerListenersSetup = true

    powerMonitor.on('on-ac', this.handlePowerStateChanged)
    powerMonitor.on('on-battery', this.handlePowerStateChanged)
  }

  private async ensureInitialCacheLoaded(): Promise<void> {
    await this.historyPersistence.ensureInitialCacheLoaded()
  }

  private updateMemoryCache(item: IClipboardItem) {
    this.historyPersistence.updateMemoryCache(item)
  }

  public getLatestItem(): IClipboardItem | undefined {
    return this.historyPersistence.getLatestItem()
  }

  private rememberClipboardFreshness(
    item: IClipboardItem,
    freshness: ClipboardFreshnessState
  ): void {
    if (typeof item.id !== 'number') return
    this.clipboardFreshness.remember(item, freshness)
  }

  private resolveClipboardFreshness(item: IClipboardItem): ClipboardFreshnessState {
    return this.clipboardFreshness.resolve(item)
  }

  public async getItemById(id: number): Promise<IClipboardItem | null> {
    return await this.historyPersistence.getItemById(id)
  }

  /** A DB row or renderer path alone cannot authorize an external clipboard file. */
  public async resolveCapturedFilePreviewPath(id: number, rawPath: string): Promise<string | null> {
    if (!this.db || !Number.isSafeInteger(id) || id <= 0 || typeof rawPath !== 'string') return null
    const capturedContent = this.clipboardFreshness.getCapturedFilesContent(id)
    if (!capturedContent) return null

    try {
      const files: unknown = JSON.parse(capturedContent)
      if (!Array.isArray(files) || !files.some((entry) => entry === rawPath)) return null
      const candidate = normalizeAbsolutePath(normalizeDarwinUsersPath(normalizeFsPath(rawPath)))
      if (!candidate) return null
      const linkStat = await fs.promises.lstat(candidate)
      if (linkStat.isSymbolicLink() || !linkStat.isFile()) return null
      const canonical = normalizeAbsolutePath(
        normalizeFsPath(await fs.promises.realpath(candidate))
      )
      if (!canonical) return null
      if (canonical !== candidate) {
        const caseInsensitivePlatform =
          process.platform === 'darwin' || process.platform === 'win32'
        if (!caseInsensitivePlatform || canonical.toLowerCase() !== candidate.toLowerCase()) {
          return null
        }
        // Reject any symlinked ancestor directory so a case-only symlink (e.g. `Shots -> shots`
        // on a case-sensitive macOS APFS volume) cannot redirect a captured preview grant.
        let ancestor = path.dirname(candidate)
        while (ancestor && ancestor !== path.dirname(ancestor)) {
          const ancestorStat = await fs.promises.lstat(ancestor)
          if (ancestorStat.isSymbolicLink()) return null
          ancestor = path.dirname(ancestor)
        }
      }
      // Bypass the history cache: a deleted or changed DB record must not mint a grant.
      const [item] = await this.db
        .select({ type: clipboardHistory.type, content: clipboardHistory.content })
        .from(clipboardHistory)
        .where(eq(clipboardHistory.id, id))
        .limit(1)
      if (!item || item.type !== 'files' || item.content !== capturedContent) return null
      // Ownership may be forgotten while filesystem/database validation is pending.
      return this.clipboardFreshness.getCapturedFilesContent(id) === capturedContent
        ? canonical
        : null
    } catch {
      return null
    }
  }

  public async queryHistoryByMeta(
    request: ClipboardMetaQueryRequest = {}
  ): Promise<IClipboardItem[]> {
    return await this.historyPersistence.queryHistoryByMeta(request)
  }

  public getCacheStats(): { memoryItems: number; activeAppCached: boolean } {
    return {
      memoryItems: this.historyPersistence.getMemoryItemsCount(),
      activeAppCached: Boolean(this.activeAppCache?.value)
    }
  }

  private extractTags(item: IClipboardItem): string[] | undefined {
    return this.historyPersistence.extractTags(item)
  }

  public async cleanupHistory(options?: {
    beforeDays?: number
    type?: 'all' | 'text' | 'image' | 'files'
  }): Promise<{ removedCount: number }> {
    return await this.historyPersistence.cleanupHistory(options)
  }

  private toTransportItem(item: IClipboardItem): ClipboardItem | null {
    if (!item || typeof item.id !== 'number') return null

    const clientItem = item.type === 'image' ? (this.toClientItem(item) ?? item) : item
    const freshness = this.resolveClipboardFreshness(item)

    const createdAt = item.timestamp
      ? item.timestamp instanceof Date
        ? item.timestamp.getTime()
        : new Date(item.timestamp).getTime()
      : Date.now()

    const type: TuffInputType =
      item.type === 'image'
        ? TuffInputType.Image
        : item.type === 'files'
          ? TuffInputType.Files
          : TuffInputType.Text

    const value = item.type === 'image' ? (clientItem.content ?? '') : (item.content ?? '')
    const tags = this.extractTags(item)
    // 用户标注单独取，不并进 `tags`：那份是分类器每次捕获重算的，混在一起下一次就没了。
    const annotation = readClipboardAnnotation(item.meta)
    const meta: Record<string, unknown> = {}
    if (clientItem.meta && typeof clientItem.meta === 'object') {
      const sourceMeta = clientItem.meta as Record<string, unknown>
      for (let i = 0; i < TRANSPORT_META_KEYS.length; i += 1) {
        const key = TRANSPORT_META_KEYS[i]
        const fieldValue = sourceMeta[key]
        if (fieldValue !== undefined && fieldValue !== null) {
          meta[key] = fieldValue
        }
      }
    }

    const forecast = forecastClipboardRetention({
      timestamp: createdAt,
      isFavorite: item.isFavorite,
      retentionProtected: item.retentionProtected,
      retentionExpiresAt: item.retentionExpiresAt ? item.retentionExpiresAt.getTime() : null,
      categoryRetentionMs: this.clipboardRetentionMs
    })

    return {
      id: item.id,
      type,
      value,
      thumbnail: item.thumbnail ?? undefined,
      html: item.type === 'text' ? (item.rawContent ?? undefined) : undefined,
      source: item.sourceApp ?? undefined,
      createdAt,
      captureSource: freshness.captureSource,
      observedAt: freshness.observedAt,
      freshnessBaseAt: freshness.freshnessBaseAt,
      autoPasteEligible: freshness.eligible,
      isFavorite: item.isFavorite ?? undefined,
      note: annotation.note,
      userTags: annotation.tags,
      retentionExpiresAt: forecast.expiresAt,
      retentionReason: forecast.reason,
      tags,
      meta: Object.keys(meta).length > 0 ? meta : undefined
    }
  }

  private toClientItem(item: IClipboardItem | null): IClipboardItem | null {
    return this.historyPersistence.toClientItem(item)
  }

  private async queryClipboardHistory(
    request: ClipboardQueryRequest | ClipboardHistoryQueryInput | null | undefined
  ): Promise<{
    rows: IClipboardItem[]
    total: number
    page: number
    limit: number
  }> {
    return await this.historyPersistence.queryClipboardHistory(request)
  }

  private async readClipboardSnapshot(): Promise<ClipboardReadResponse> {
    const formats = clipboard.availableFormats()
    const reader = this.resolveClipboardReader()
    const {
      hasHtml: hasHtmlFormat,
      hasImage: hasImageFormat,
      hasFile: hasFileFormatFlag
    } = detectClipboardFormatFlags(formats)
    const hasText =
      formats.length === 0 || includesAnyClipboardFormat(formats, CLIPBOARD_TEXT_FORMATS)
    const hasHtml = formats.length === 0 || hasHtmlFormat
    const hasFileFormat =
      formats.length === 0 ||
      hasFileFormatFlag ||
      Boolean(this.clipboardHelper?.hasFileFormats(formats))
    const text = hasText ? await reader.readText() : ''
    const html = hasHtml ? await reader.readHtml() : ''
    const files = hasFileFormat ? await reader.readFiles() : []
    const hasFiles = files.length > 0
    const hasImage = formats.length > 0 ? hasImageFormat : (await reader.readImage()) !== null
    return { text, html, hasImage, hasFiles, formats }
  }

  private async readClipboardImage(
    request: ClipboardReadImageRequest
  ): Promise<ClipboardReadImageResponse | null> {
    return await this.imagePersistence.readClipboardImage(request)
  }

  private buildTransportChangePayload(): ClipboardChangePayload {
    const cached = this.historyPersistence.getCachedItems()
    const history: ClipboardItem[] = []
    for (let i = 0; i < cached.length; i += 1) {
      const converted = this.toTransportItem(cached[i])
      if (converted) history.push(converted)
    }
    const latest = history.length > 0 ? history[0] : null
    return { latest, history }
  }

  private notifyTransportChange(): void {
    this.transportHandlers.notifyChange()
  }

  private startTempCleanupTasks(): void {
    this.imagePersistence.startTempCleanupTasks()
  }

  private getActiveAppSnapshot(): Awaited<ReturnType<typeof activeAppService.getActiveApp>> | null {
    const instantForeground = foregroundAppSnapshotStore.get()?.app
    if (instantForeground) {
      return instantForeground
    }
    const now = Date.now()
    if (this.activeAppCache && now - this.activeAppCache.fetchedAt < this.activeAppCacheTtlMs) {
      return this.activeAppCache.value
    }
    this.scheduleActiveAppRefresh()
    return this.activeAppCache?.value ?? null
  }

  private scheduleActiveAppRefresh(): void {
    if (this.activeAppRefreshInFlight || this.isDestroyed) return
    this.activeAppRefreshInFlight = true
    setImmediate(() => {
      void this.refreshActiveAppSnapshot().finally(() => {
        this.activeAppRefreshInFlight = false
      })
    })
  }

  private async refreshActiveAppSnapshot(): Promise<void> {
    if (this.isDestroyed) return
    try {
      const activeApp = await activeAppService.getActiveApp(ACTIVE_APP_QUERY_WITHOUT_ICON)
      if (this.isDestroyed) return
      const fetchedAt = Date.now()
      if (this.activeAppCache && this.activeAppCache.value === activeApp) {
        this.activeAppCache.fetchedAt = fetchedAt
        return
      }
      this.activeAppCache = { value: activeApp, fetchedAt }
    } catch (error) {
      clipboardLog.debug('Failed to refresh active app info', { error })
      const fetchedAt = Date.now()
      if (this.activeAppCache && this.activeAppCache.value === null) {
        this.activeAppCache.fetchedAt = fetchedAt
        return
      }
      this.activeAppCache = { value: null, fetchedAt }
    }
  }

  private handleMetaPatch = (clipboardId: number, patch: Record<string, unknown>): void => {
    this.historyPersistence.patchCachedMeta(clipboardId, patch)
  }

  private shouldLogStageB(now: number): boolean {
    if (now - this.lastStageBLogAt < CLIPBOARD_STAGE_B_LOG_THROTTLE_MS) return false
    this.lastStageBLogAt = now
    return true
  }

  private enqueueClipboardStageB(job: Omit<ClipboardStageBJob, 'generation'>): void {
    this.clipboardStageBGeneration += 1
    this.clipboardStageBJob = {
      ...job,
      generation: this.clipboardStageBGeneration
    }

    if (this.clipboardStageBInFlight) {
      const now = Date.now()
      if (this.shouldLogStageB(now)) {
        clipboardLog.debug('Clipboard stage-b coalesced by latest generation', {
          meta: { generation: this.clipboardStageBGeneration, clipboardId: job.clipboardId }
        })
      }
      return
    }

    setImmediate(() => {
      void this.runClipboardStageBLoop()
    })
  }

  private async runClipboardStageBLoop(): Promise<void> {
    if (this.clipboardStageBInFlight) return
    this.clipboardStageBInFlight = true
    try {
      while (this.clipboardStageBJob && !this.isDestroyed) {
        const job = this.clipboardStageBJob
        this.clipboardStageBJob = null
        await this.processClipboardStageBJob(job)
      }
    } finally {
      this.clipboardStageBInFlight = false
    }
  }

  private async processClipboardStageBJob(job: ClipboardStageBJob): Promise<void> {
    await this.stageBEnrichment.process(job)
  }

  private shouldLogMetaQueuePressure(now: number): boolean {
    if (now - this.lastMetaQueuePressureLogAt < CLIPBOARD_META_LOG_THROTTLE_MS) return false
    this.lastMetaQueuePressureLogAt = now
    return true
  }

  private mergePendingMonitorOptions(
    current: ClipboardMonitorOptions | null,
    next?: ClipboardMonitorOptions
  ): ClipboardMonitorOptions | null {
    if (!current && !next) return null
    const source =
      current?.source === 'corebox-show-baseline' || next?.source === 'corebox-show-baseline'
        ? 'corebox-show-baseline'
        : (next?.source ?? current?.source)
    const deferRound = Math.max(current?.deferRound ?? 0, next?.deferRound ?? 0)
    const signal =
      current?.signal && next?.signal
        ? mergeDeferralSignals(current.signal, next.signal)
        : (current?.signal ?? next?.signal)
    return {
      source,
      bypassCooldown: Boolean(current?.bypassCooldown || next?.bypassCooldown),
      deferRound: deferRound > 0 ? deferRound : undefined,
      signal
    }
  }

  private resolveClipboardCheckWaiters(): void {
    const waiters = this.clipboardCheckWaiters.splice(0)
    for (const resolve of waiters) {
      resolve()
    }
  }

  private startClipboardMonitoring(): void {
    if (!this.clipboardHelper) {
      return
    }
    if (!this.monitoringStarted) {
      this.monitoringStarted = true
      if (typeof this.clipboardHelper.bootstrapAsync === 'function') {
        void this.clipboardHelper.bootstrapAsync(this.resolveClipboardReader())
      } else {
        this.clipboardHelper.bootstrap()
      }
    }

    this.updateClipboardPolling(true)
    this.ensureActiveAppRefreshTask()
    if (process.platform !== 'darwin') {
      this.scheduleActiveAppRefresh()
    }
    // Bounded: shouldSkipUnchangedCapture only works while the native watcher is
    // active, so a gate that never drains would leave every CoreBox-show
    // baseline doing a synchronous Electron clipboard read on the main thread --
    // the exact cost the watcher exists to avoid.
    void this.waitForAppTasksBeforeStartupWork('native-clipboard-watcher')
      .then(async () => {
        await this.startNativeClipboardWatcher()
        this.syncCoreBoxVisibleBaselineAfterIdle()
      })
      .catch((error) => clipboardLog.warn('Failed to start native clipboard watcher', { error }))
  }

  private ensureActiveAppRefreshTask(): void {
    // On macOS, frontmost application metadata is read directly via NSWorkspace snapshot
    // on demand during clipboard capture instead of waking every 1.5s in the background.
    if (process.platform === 'darwin') {
      return
    }
    if (pollingService.isRegistered(CLIPBOARD_ACTIVE_APP_REFRESH_TASK_ID)) {
      return
    }

    pollingService.register(
      CLIPBOARD_ACTIVE_APP_REFRESH_TASK_ID,
      () => {
        this.scheduleActiveAppRefresh()
      },
      {
        interval: CLIPBOARD_ACTIVE_APP_REFRESH_INTERVAL_MS,
        unit: 'milliseconds',
        lane: 'realtime',
        backpressure: 'latest_wins',
        dedupeKey: CLIPBOARD_ACTIVE_APP_REFRESH_TASK_ID,
        maxInFlight: 1,
        timeoutMs: 2000,
        jitterMs: 120
      }
    )
    pollingService.start()
  }

  private async runClipboardMonitor(requested?: ClipboardMonitorOptions): Promise<void> {
    const source = requested?.source
    if (
      this.clipboardService.isNativeActive() &&
      (source === 'visible-poll' || source === 'background-poll')
    ) {
      return
    }
    // A change signal is dated when it arrives: a check already running parks it, and a gate may
    // defer it, so the time it finally runs is not the time it happened.
    const options =
      source !== undefined && isDeferrableClipboardSource(source) && !requested?.signal
        ? { ...requested, signal: createDeferralSignal(source) }
        : requested

    if (this.clipboardCheckInFlight) {
      this.clipboardCheckPending = true
      this.clipboardCheckPendingOptions = this.mergePendingMonitorOptions(
        this.clipboardCheckPendingOptions,
        options
      )
      return await new Promise<void>((resolve) => {
        this.clipboardCheckWaiters.push(resolve)
      })
    }
    this.clipboardCheckInFlight = true
    let currentOptions = options
    try {
      do {
        this.clipboardCheckPending = false
        this.clipboardCheckPendingOptions = null
        const bypassCooldown = currentOptions?.bypassCooldown ?? false
        const source =
          currentOptions?.source ?? (this.coreBoxVisible ? 'visible-poll' : 'background-poll')
        try {
          await this.checkClipboard({
            bypassCooldown,
            source,
            deferRound: currentOptions?.deferRound,
            signal: currentOptions?.signal
          })
        } catch (error) {
          clipboardLog.warn('Clipboard check failed', { error })
        }
        currentOptions = this.clipboardCheckPendingOptions ?? undefined
      } while (this.clipboardCheckPending && !this.isDestroyed)
    } finally {
      this.clipboardCheckInFlight = false
      this.clipboardCheckPending = false
      this.clipboardCheckPendingOptions = null
      this.resolveClipboardCheckWaiters()
    }
  }

  private async refreshLatestClipboard(): Promise<void> {
    await this.runClipboardMonitor({
      source: 'corebox-show-baseline',
      bypassCooldown: true
    })
  }

  private runDeferredCapture({ source, round, signal }: ClipboardDeferredRetry): void {
    if (this.isDestroyed) return
    if (
      this.clipboardService.isNativeActive() &&
      this.lastCaptureChangeToken === this.clipboardService.getNativeChangeCount()
    ) {
      return
    }
    void this.runClipboardMonitor({ source, bypassCooldown: true, deferRound: round, signal })
  }

  private async checkClipboard(options: ClipboardCheckOptions): Promise<void> {
    if (this.isDestroyed || !this.clipboardHelper || !this.db) {
      return
    }
    // The native watcher fires on every OS clipboard change and, while it is
    // active, background/visible polls are skipped entirely (see
    // runClipboardMonitor). Extend that same trust to the CoreBox-show baseline:
    // if nothing has changed since our last capture, skip it instead of running
    // synchronous clipboard.readImage()/readText()/readFiles() on the main
    // thread. Those reads can block the event loop for hundreds of ms to seconds
    // on a large clipboard image, which stalls CoreBox from opening and the
    // search results from rendering.
    if (this.shouldSkipUnchangedCapture(options.source, options.signal?.isChange === true)) {
      return
    }
    // With the native watcher live a poll never reaches the gates below, so a
    // change signal or baseline they hold back has no next tick: it is retried
    // once the gate should have cleared (see ClipboardDeferredCapture).
    const deferRound = options.deferRound ?? 0
    const signal = options.signal ?? createDeferralSignal(options.source)
    // A clipboard change the app wrote itself (selection capture, auto paste) is dropped by the
    // capture. A replay would run after the suppression window closed and record it (#769), so
    // while one is open the gates drop the signal as they always did.
    const canDefer = (): boolean =>
      isDeferrableClipboardSource(options.source) && !isClipboardCaptureSuppressed()
    if (appTaskGate.isActive()) {
      if (options.source !== 'corebox-show-baseline') {
        if (
          !canDefer() ||
          this.deferredCapture.defer(
            options.source,
            deferRound,
            CLIPBOARD_APP_TASK_RETRY_MS,
            signal
          )
        ) {
          return
        }
      } else {
        // Bounded, because this is the one source that reaches here from the
        // search path: every executeSearch awaits a clipboard refresh before it
        // even builds the query, and waitForIdle() with no argument waits
        // indefinitely. A long app-index scan would hold the search there for as
        // long as it ran. Falling through to the same skip the other sources take
        // costs a slightly stale clipboard; hanging costs the whole search.
        const becameIdle = await appTaskGate.waitForIdle(CLIPBOARD_APP_TASK_WAIT_MS)
        if (this.isDestroyed || !this.clipboardHelper || !this.db) {
          return
        }
        // Once the deferral cap is used up the baseline goes through like a change signal does:
        // a native-watch retry that a baseline merged into is a baseline from then on, and
        // dropping it here would lose the copy for as long as the scan lasts.
        if (
          !becameIdle &&
          (!canDefer() ||
            this.deferredCapture.defer(
              options.source,
              deferRound,
              CLIPBOARD_APP_TASK_RETRY_MS,
              signal
            ))
        ) {
          return
        }
      }
    }
    const now = Date.now()
    const lagSnapshot = perfMonitor.getRecentEventLoopLagSnapshot()
    if (
      lagSnapshot &&
      lagSnapshot.lagMs >= CLIPBOARD_LAG_ADAPT_ERROR_MS &&
      now - lagSnapshot.at <= CLIPBOARD_LAG_ADAPT_WINDOW_MS
    ) {
      const deferrable = canDefer()
      const deferred =
        deferrable &&
        this.deferredCapture.defer(
          options.source,
          deferRound,
          // The snapshot is wall-clock; a clock stepped back would stretch this far past the window.
          Math.min(
            Math.max(
              0,
              lagSnapshot.at + CLIPBOARD_LAG_ADAPT_WINDOW_MS - now + CLIPBOARD_DEFER_GRACE_MS
            ),
            CLIPBOARD_LAG_ADAPT_WINDOW_MS + CLIPBOARD_DEFER_GRACE_MS
          ),
          signal
        )
      if (deferred || !deferrable) {
        if (now - this.lastLagSkipLogAt >= CLIPBOARD_LAG_SKIP_LOG_THROTTLE_MS) {
          this.lastLagSkipLogAt = now
          clipboardLog.warn('Clipboard check skipped due to recent severe event loop lag', {
            meta: {
              lagMs: lagSnapshot.lagMs,
              lagAgeMs: now - lagSnapshot.at,
              deferred
            }
          })
        }
        return
      }
      clipboardLog.warn('Clipboard check proceeding despite severe event loop lag', {
        meta: { lagMs: lagSnapshot.lagMs, deferRound }
      })
    }
    if (!options.bypassCooldown && now < this.clipboardCheckCooldownUntil) {
      return
    }
    const hasLiveChangeSignal = signal.isChange && options.source !== 'native-watch'
    const observedAt = deferRound > 0 || hasLiveChangeSignal ? signal.at : undefined
    await this.checkClipboardInternal(options.source, observedAt, hasLiveChangeSignal)
  }

  /**
   * Whether a non-change-driven capture can be safely skipped because the OS
   * clipboard has not changed since our last capture.
   *
   * Only applies while the native watcher is active (it fires on every real
   * change, which is why polls are already skipped in that mode). `native-watch`
   * itself is the change signal and is never skipped; the first capture
   * (`lastCaptureChangeToken === null`) always runs so pre-existing clipboard
   * content is still picked up.
   */
  private shouldSkipUnchangedCapture(
    source: ClipboardCaptureSource,
    isChangeDriven = false
  ): boolean {
    if (source === 'native-watch' || isChangeDriven) return false
    if (!this.clipboardService.isNativeActive()) return false
    if (this.lastCaptureChangeToken === null) return false
    return this.clipboardService.getNativeChangeCount() === this.lastCaptureChangeToken
  }

  /**
   * Resolves the clipboard reader for a capture: the native off-main-thread
   * reader when the watcher is active, else an Electron (synchronous) fallback.
   * Returned per capture so all reads within it use one consistent source.
   */
  private resolveClipboardReader(): ClipboardReader {
    const nativeReader = this.clipboardService.getReader()
    if (nativeReader) return nativeReader
    if (!this.electronReader) {
      this.electronReader = new ElectronClipboardReader({
        readFiles: () => this.clipboardHelper?.readClipboardFiles() ?? []
      })
    }
    return this.electronReader
  }

  /** `signalAt` is set for a deferred capture: the capture is dated by when the change was noticed. */
  private async checkClipboardInternal(
    source: ClipboardCaptureSource,
    signalAt?: number,
    hasLiveChangeSignal = false
  ): Promise<void> {
    if (this.isDestroyed || !this.clipboardHelper || !this.db) {
      return
    }

    // Sample the change token BEFORE the reads so that a native change arriving
    // mid-capture leaves the recorded token behind the live count, forcing the
    // next check to re-run rather than being wrongly skipped.
    const tokenAtStart = this.clipboardService.getNativeChangeCount()

    // Single reader: capture always reads via Electron's clipboard API. The native
    // watcher is only a change signal (see ClipboardService), so there is no second
    // reader that could disagree with Electron on edge cases.
    const processOptions: { observedAt?: number; hasLiveChangeSignal?: boolean } = {}
    if (signalAt !== undefined) processOptions.observedAt = signalAt
    if (hasLiveChangeSignal) processOptions.hasLiveChangeSignal = true
    await (Object.keys(processOptions).length === 0
      ? this.capturePipeline.process(source)
      : this.capturePipeline.process(source, processOptions))

    this.lastCaptureChangeToken = tokenAtStart
  }

  private extractPayloadSdkApi(payload: unknown): number | undefined {
    if (!payload || typeof payload !== 'object') {
      return undefined
    }
    const sdkapi = (payload as { _sdkapi?: number })._sdkapi
    return typeof sdkapi === 'number' ? sdkapi : undefined
  }

  private resolveSdkApiForPluginCall(pluginId: string, payload: unknown): number | undefined {
    const payloadSdkApi = this.extractPayloadSdkApi(payload)
    const declaredSdkApi = getClipboardPorts().plugin.getPluginSdkApi(pluginId)

    if (
      typeof declaredSdkApi === 'number' &&
      declaredSdkApi >= CAPABILITY_AUTH_MIN_VERSION &&
      typeof payloadSdkApi === 'number' &&
      payloadSdkApi !== declaredSdkApi
    ) {
      const error = new Error(
        `Plugin sdkapi mismatch: payload=${payloadSdkApi}, declared=${declaredSdkApi}`
      ) as Error & { code?: string; pluginId?: string }
      error.code = 'SDKAPI_MISMATCH'
      error.pluginId = pluginId
      throw error
    }

    return declaredSdkApi ?? payloadSdkApi
  }

  private enforceClipboardPermission(
    pluginId: string | undefined,
    permissionId: 'clipboard:read' | 'clipboard:write',
    payload: unknown
  ): void {
    if (!pluginId) {
      return
    }

    const permModule = getPermissionModule()
    if (!permModule) {
      return
    }

    const sdkapi = this.resolveSdkApiForPluginCall(pluginId, payload)
    try {
      permModule.enforcePermission(pluginId, permissionId, sdkapi)
    } catch (error) {
      const permissionError = error as Error & {
        code?: string
        permissionId?: string
        pluginId?: string
        showRequest?: boolean
      }
      if (permissionError.code === 'PERMISSION_DENIED') {
        const wrappedError = new Error(
          `[CLIPBOARD_CAPABILITY_UNAVAILABLE] ${permissionError.message}`
        ) as Error & {
          code?: string
          permissionId?: string
          pluginId?: string
          showRequest?: boolean
        }
        wrappedError.code = 'CLIPBOARD_CAPABILITY_UNAVAILABLE'
        wrappedError.permissionId = permissionId
        wrappedError.pluginId = pluginId
        wrappedError.showRequest = permissionError.showRequest
        throw wrappedError
      }
      throw error
    }
  }

  private async handleSetFavoriteRequest(request: ClipboardSetFavoriteRequest): Promise<void> {
    await this.historyPersistence.setFavorite(request)
  }

  /**
   * 写入用户自己的备注和标签。
   *
   * 两处存储都要写：`clipboard_history.metadata` 那一列是关键词搜索 LIKE 的对象（标签
   * 因此立刻可搜），而 `hydrateWithMeta` 在 `clipboard_history_meta` 有行时优先读那张表、
   * 完全忽略 JSON 列。只写其中一处的话，要么搜得到但显示不出来，要么反过来。
   */
  private async handleAnnotateRequest(
    request: ClipboardAnnotateRequest
  ): Promise<ClipboardAnnotateResponse> {
    const result = await this.historyPersistence.annotate(request)
    if (!result.updated) return result

    const id = Number(request.id)
    const setEntries: Array<{ key: string; value: unknown }> = []
    const clearedKeys: string[] = []

    if (result.note === null) clearedKeys.push(CLIPBOARD_NOTE_METADATA_KEY)
    else setEntries.push({ key: CLIPBOARD_NOTE_METADATA_KEY, value: result.note })

    if (result.tags.length === 0) clearedKeys.push(CLIPBOARD_TAGS_METADATA_KEY)
    else setEntries.push({ key: CLIPBOARD_TAGS_METADATA_KEY, value: result.tags })

    if (setEntries.length > 0) {
      await this.metaPersistence.persistMetaEntries(id, {}, setEntries)
    }
    await this.metaPersistence.deleteMetaEntries(id, clearedKeys)

    return result
  }

  private async handleDeleteRequest(request: ClipboardDeleteRequest): Promise<void> {
    await this.historyPersistence.deleteItem(request)
  }

  private async handleGetImageUrlRequest(
    request: ClipboardGetImageUrlRequest
  ): Promise<ClipboardGetImageUrlResponse> {
    return await this.historyPersistence.getImageUrl(request)
  }

  /**
   * Hand a stored clipboard image to the operating system's previewer.
   *
   * Takes a record id, never a path: the caller cannot name a file, so it cannot ask this to
   * open anything the clipboard store does not own. The path is bounded again on the way out.
   *
   * Deliberately `shell.openPath` on every platform, including macOS. `previewFile` (Quick
   * Look) would be the more native answer, but its panel hangs off a BrowserWindow, and taking
   * focus blurs CoreBox — which hides itself on blur in UI mode (`core-box/window.ts`). The
   * preview would take the window it lives in down with it. A separate application does not
   * care what CoreBox does next.
   */
  private async handlePreviewImageRequest(
    request: ClipboardPreviewImageRequest
  ): Promise<ClipboardPreviewImageResponse> {
    const item = await this.getItemById(Number(request?.id))
    if (!item || item.type !== 'image') return { opened: false }

    const filePath = this.imagePersistence.resolveOwnedImagePath(item.content)
    if (!filePath) return { opened: false }

    try {
      await fs.promises.access(filePath, fs.constants.R_OK)
    } catch {
      return { opened: false }
    }

    const error = await shell.openPath(filePath)
    if (error) {
      clipboardLog.warn('Failed to hand a clipboard image to the system', { meta: { error } })
      return { opened: false }
    }
    return { opened: true }
  }

  private async handleApplyRequest(
    request: ClipboardApplyRequest,
    context: HandlerContext
  ): Promise<ClipboardActionResult> {
    const sourceContext = await getClipboardPorts().search.resolvePreviousAppContext()
    const result = await this.autopasteAutomation.handleApplyRequest(request, context)
    // The item write to the clipboard/system succeeded: that is a real use of the history record.
    // Ordinary capture after this write is a clipboard change, not an apply, so it cannot count
    // twice; a failed apply leaves the count untouched.
    if (result.success) {
      await this.recordClipboardHistoryUse(
        request.id,
        request.eventId,
        sourceContext.prevApp ?? null
      )
    }
    return result
  }

  /**
   * Records one accepted use of a clipboard-history record.
   *
   * The item is built inline rather than looked up from the row: the only thing the recorder needs
   * is the identity, and rebuilding the row to count it would be a read for a write. The statistics
   * key (`clipboard-history:<record id>`) is the bare numeric id the recommendation source rebuilds
   * candidates under (`Number.parseInt(itemIds[i])`), while the rendered id keeps the
   * `clipboard-` prefix, so that key is carried in `_originalItemId` — the same field the rebuilder
   * stamps — and the display row and its count share one row. Failure is logged, never surfaced:
   * the paste already happened.
   */
  private async recordClipboardHistoryUse(
    recordIdValue: number,
    eventId: string | undefined,
    previousApp: string | null
  ): Promise<void> {
    if (!Number.isFinite(recordIdValue)) return
    const item: TuffItem = {
      id: `clipboard-${recordIdValue}`,
      kind: 'history',
      source: { id: 'clipboard-history', type: 'history', name: 'Clipboard History' },
      render: { mode: 'default', basic: { title: '' } },
      actions: [],
      meta: {
        _originalSourceId: 'clipboard-history',
        _originalItemId: String(recordIdValue)
      } as TuffItem['meta']
    }
    try {
      const searchPort = getClipboardPorts().search
      await searchPort.recordAcceptedExecute({
        item,
        sessionId: null,
        entryPoint: 'core-box',
        eventId: searchPort.resolveExecuteEventId(eventId),
        previousApp
      })
    } catch (error) {
      clipboardLog.warn('Failed to record clipboard history usage', { error })
    }
  }

  private async handleCopyAndPasteRequest(
    request: ClipboardCopyAndPasteRequest,
    context: HandlerContext
  ): Promise<ClipboardActionResult> {
    return await this.autopasteAutomation.handleCopyAndPasteRequest(request, context)
  }
  public async applyVoiceText(text: string): Promise<ClipboardActionResult> {
    return await this.autopasteAutomation.handleVoiceTextRequest(text)
  }

  private installClipboardHostService(): void {
    this.clipboardHostServiceDisposer?.()
    this.clipboardHostServiceDisposer = registerClipboardHostService(
      // Object.freeze<T> infers T from its argument, so registerClipboardHostService's own
      // parameter type never reaches this literal and every handler took `any` (#548).
      Object.freeze<ClipboardHostService>({
        read: async (request, _context, signal) => {
          if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
          if (request.op === 'text') {
            return { op: 'text' as const, text: await this.resolveClipboardReader().readText() }
          }
          return { op: 'snapshot' as const, ...(await this.readClipboardSnapshot()) }
        },
        write: async (request, _context, signal) => {
          if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
          if (request.op === 'clear') clipboard.clear()
          else {
            // `files` is destructured out rather than spread-then-overridden: a conditional
            // spread does not narrow what the first spread already contributed, so the result
            // kept `readonly string[]` and never matched ClipboardWriteRequest. Invisible while
            // the parameter was `any` (#548).
            const { files, ...content } = request.content
            await this.write(
              {
                ...content,
                ...(files ? { files: [...files] } : {})
              },
              { isPluginCaller: true }
            )
          }
          if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
        },
        copyAndPaste: async (request, context, signal) => {
          if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
          const { files, ...rest } = request
          const result = await this.handleCopyAndPasteRequest(
            {
              ...rest,
              ...(files ? { files: [...files] } : {})
            },
            { plugin: context } as HandlerContext
          )
          if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
          return {
            success: result.success,
            ...(result.code ? { code: result.code } : {})
          }
        }
      })
    )
  }

  public async write(
    request: ClipboardWriteRequest,
    options?: { isPluginCaller?: boolean }
  ): Promise<void> {
    const payload = normalizeClipboardWritePayload(request)
    if (!payload) return
    await this.writePayload(payload, options)
  }

  private async writePayload(
    payload: ClipboardWritePayload,
    options?: { isPluginCaller?: boolean }
  ): Promise<void> {
    const { text, html, image, files } = payload ?? {}

    if (image) {
      const img = this.imagePersistence.createNativeImageFromSource(image, {
        allowLocalFilePath: !options?.isPluginCaller
      })
      if (!img.isEmpty()) {
        clipboard.writeImage(img)
        this.clipboardHelper?.primeImage(img)
        this.lastSuccessfulClipboardScanAt = Date.now()
      }
      return
    }

    if (files && files.length > 0) {
      const resolvedPaths = files.map((filePath) => {
        try {
          return path.isAbsolute(filePath) ? filePath : path.resolve(filePath)
        } catch {
          return filePath
        }
      })
      const fileUrlContent = resolvedPaths
        .map((filePath) => pathToFileURL(filePath).toString())
        .join('\n')
      const buffer = Buffer.from(fileUrlContent, 'utf8')
      // Same ordering rule as clipboard-autopaste-automation: clipboard.write() replaces
      // everything, so the file formats have to be written after it, not before (#782).
      clipboard.write({ text: resolvedPaths[0] ?? '' })
      for (const format of ['public.file-url', 'public.file-url-multiple', 'text/uri-list']) {
        clipboard.writeBuffer(format, buffer)
      }
      this.clipboardHelper?.primeFiles(resolvedPaths)
      this.lastSuccessfulClipboardScanAt = Date.now()
      return
    }

    clipboard.write({ text: text ?? '', html: html ?? undefined })
    this.clipboardHelper?.markText(text ?? '')
    this.lastSuccessfulClipboardScanAt = Date.now()
  }

  private registerTransportHandlers(): void {
    const channel = this.transportChannel
    if (!channel) {
      clipboardLog.warn('Clipboard transport channel unavailable during init')
      return
    }

    this.transport = this.transportHandlers.register(channel, {
      enforcePermission: (pluginName, permission, payload) => {
        this.enforceClipboardPermission(pluginName, permission, payload)
      },
      refreshLatest: async () => {
        await this.refreshLatestClipboard()
      },
      ensureInitialCacheLoaded: async () => {
        await this.ensureInitialCacheLoaded()
      },
      getLatestItem: () => this.getLatestItem(),
      toTransportItem: (item) => this.toTransportItem(item),
      queryClipboardHistory: async (request) => await this.queryClipboardHistory(request),
      getImageUrl: async (request) => await this.handleGetImageUrlRequest(request),
      previewImage: async (request) => await this.handlePreviewImageRequest(request),
      annotate: async (request) => await this.handleAnnotateRequest(request),
      queryHistoryByMeta: async (request) => await this.queryHistoryByMeta(request),
      apply: async (request, context) => await this.handleApplyRequest(request, context),
      deleteItem: async (request) => {
        await this.handleDeleteRequest(request)
      },
      setFavorite: async (request) => {
        await this.handleSetFavoriteRequest(request)
      },
      clearHistory: async () => {
        await this.cleanupHistory({ type: 'all' })
      },
      write: async (request, context) => {
        await this.write(request, { isPluginCaller: Boolean(context?.plugin) })
      },
      clearClipboard: () => {
        clipboard.clear()
      },
      copyAndPaste: async (request, context) =>
        await this.handleCopyAndPasteRequest(request, context),
      readClipboard: async () => await this.readClipboardSnapshot(),
      readImage: async (request) => await this.readClipboardImage(request),
      readFiles: async () => await this.resolveClipboardReader().readFiles(),
      buildChangePayload: () => this.buildTransportChangePayload(),
      getStatus: () => this.getStatus()
    })
  }

  public destroy(): void {
    this.clipboardHostServiceDisposer?.()
    this.clipboardHostServiceDisposer = null
    this.disposeOcrReadyListener?.()
    this.disposeOcrReadyListener = null
    this.ocrStarted = false
    this.ocrStartPromise = null
    this.isDestroyed = true
    this.deferredCapture.cancel()
    pollingService.unregister(CLIPBOARD_POLL_TASK_ID)
    pollingService.unregister(CLIPBOARD_ACTIVE_APP_REFRESH_TASK_ID)
    this.stopNativeClipboardWatcher()

    if (this.unsubscribeAppSetting) {
      try {
        this.unsubscribeAppSetting()
      } catch {
        // ignore unsubscribe errors
      }
      this.unsubscribeAppSetting = null
    }

    touchEventBus.off(TalexEvents.COREBOX_WINDOW_SHOWN, this.handleCoreBoxShown)
    touchEventBus.off(TalexEvents.COREBOX_WINDOW_HIDDEN, this.handleCoreBoxHidden)
    touchEventBus.off(TalexEvents.ALL_MODULES_LOADED, this.handleAllModulesLoaded)
    this.pollingSubscriptionsSetup = false

    if (this.powerListenersSetup) {
      powerMonitor.off('on-ac', this.handlePowerStateChanged)
      powerMonitor.off('on-battery', this.handlePowerStateChanged)
      this.powerListenersSetup = false
    }

    this.transportHandlers.dispose()
    this.clipboardFreshness.clear()
    this.transport = null
    this.monitoringStarted = false
    this.activeAppCache = null
    this.appSettingSnapshot = null
    this.clipboardCheckInFlight = false
    this.clipboardCheckPending = false
    this.clipboardCheckPendingOptions = null
    this.lastCaptureChangeToken = null
    this.electronReader = null
    this.resolveClipboardCheckWaiters()
    this.clipboardStageBJob = null
    this.clipboardStageBInFlight = false
    this.clipboardStageBGeneration = 0
    this.activeAppRefreshInFlight = false
    this.clipboardCheckCooldownUntil = 0
    this.clipboardService.reset()
    this.historyPersistence.reset()
    this.lastLagSkipLogAt = 0
    this.lastSuccessfulClipboardScanAt = null
    this.coreBoxVisible = false
    this.coreBoxBaselineCaptureQueued = false
    this.currentPollIntervalMs = CLIPBOARD_DEFAULT_POLL_INTERVAL_MS
  }

  private async ensureOcrServiceStarted(
    trigger: 'startup' | 'intelligence-ready' | 'clipboard-image'
  ): Promise<void> {
    if (this.isDestroyed || this.ocrStarted) return
    if (this.ocrStartPromise) {
      await this.ocrStartPromise
      return
    }

    const ocrPort = getClipboardPorts().ocr
    if (typeof ocrPort.isReady === 'function' && !ocrPort.isReady()) {
      clipboardLog.debug('Deferring OCR service startup until Intelligence is initialized', {
        meta: { trigger }
      })
      if (!this.disposeOcrReadyListener && typeof ocrPort.onReady === 'function') {
        let settled = false
        const dispose = ocrPort.onReady(() => {
          settled = true
          this.disposeOcrReadyListener = null
          if (this.isDestroyed || this.ocrStarted) return
          setImmediate(() => {
            void this.ensureOcrServiceStarted('intelligence-ready').catch((error) =>
              clipboardLog.error('Failed to start OCR service', { error })
            )
          })
        })
        if (!settled) {
          this.disposeOcrReadyListener = dispose
        }
      }
      return
    }

    const startPromise = Promise.resolve()
      .then(() => ocrPort.start())
      .then(() => {
        if (!this.isDestroyed) {
          this.ocrStarted = true
        }
      })
      .finally(() => {
        if (this.ocrStartPromise === startPromise) {
          this.ocrStartPromise = null
        }
      })

    this.ocrStartPromise = startPromise
    await startPromise
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.db = databaseModule.getAuxDb()
    this.historyPersistence.setDatabase(this.db)
    this.transportChannel =
      ctx.runtime?.channel ?? (ctx.app as { channel?: unknown } | null | undefined)?.channel
    const ocrPort = getClipboardPorts().ocr
    ocrPort.setTransportChannel(this.transportChannel)
    this.clipboardHelper = new ClipboardHelper()
    this.installClipboardHostService()
    this.setupPollingSubscriptions()
    this.setupPowerListeners()
    this.registerTransportHandlers()
    this.startTempCleanupTasks()
    setImmediate(() => {
      this.startClipboardMonitoring()
    })
    setImmediate(() => {
      void this.waitForAppTasksBeforeStartupWork('ocr-service')
        .then(() => this.ensureOcrServiceStarted('startup'))
        .catch((error) => clipboardLog.error('Failed to start OCR service', { error }))
    })
    ocrPort.registerClipboardMetaListener(this.handleMetaPatch)
    void this.refreshRetentionPolicy()
    setImmediate(() => {
      void this.waitForAppTasksBeforeStartupWork('clipboard-retention-backfill')
        .then(() => this.runRetentionBackfill())
        .catch((error) => clipboardLog.warn('Clipboard retention backfill failed', { error }))
    })
  }

  /**
   * 缓存当前生效的类别保留时长，用于算「这条记录什么时候会被删」。
   *
   * 缓存而不是每条记录去读一次：`toTransportItem` 在每次 getHistory 的每条记录上都跑，
   * 而策略读取是异步的存储访问。策略变更时重新读一次即可——用户改设置到界面刷新之间
   * 有一瞬间的旧值，代价远小于把一次分页查询变成 50 次存储读。
   */
  /**
   * 给启用保留策略之前采集的记录补上密钥保护。
   *
   * `retention_protected` 从本次工作才开始写，所以库里已有的 API key、私钥、连接串
   * 仍按普通文本的类别策略走——默认 90 天后被清掉。延迟到应用任务排空之后跑，
   * 分批并在批间让出事件循环：这是一次全表扫描，不能挂在启动路径上。
   */
  private async runRetentionBackfill(): Promise<void> {
    if (!this.db) return
    const result = await backfillClipboardRetentionProtection({
      db: this.db,
      getClassificationSettings: () => this.readClassificationSettings(),
      yieldBetweenBatches: () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve)
        }),
      logInfo: (message, data) => clipboardLog.info(message, data),
      logWarn: (message, data) => clipboardLog.warn(message, data)
    })
    if (!result.skipped) {
      clipboardLog.info('Clipboard retention backfill pass finished', { meta: { ...result } })
    }
  }

  /** 读用户设置里的剪贴板分类块。这里是唯一碰 storage 的地方，采集与 stage-B 只拿结果。 */
  private readClassificationSettings(): ClipboardClassificationSettings {
    try {
      return resolveClipboardClassificationSettings(
        getMainConfig(StorageList.APP_SETTING)?.clipboard
      )
    } catch {
      return DEFAULT_CLIPBOARD_CLASSIFICATION_SETTINGS
    }
  }

  private async refreshRetentionPolicy(): Promise<void> {
    try {
      const policy = await createMainPrivacyRetentionPolicyStore().load()
      this.clipboardRetentionMs = policy.categories['clipboard-history'].enabled
        ? policy.categories['clipboard-history'].retentionMs
        : null
    } catch (error) {
      clipboardLog.warn('Failed to read clipboard retention policy', { error })
    }
  }

  onDestroy(): MaybePromise<void> {
    this.clipboardHostServiceDisposer?.()
    this.clipboardHostServiceDisposer = null
    this?.destroy()
  }
}

const clipboardModule = new ClipboardModule()

export default clipboardModule
export { clipboardModule }
