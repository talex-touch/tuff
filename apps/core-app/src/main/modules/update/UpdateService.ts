import type {
  GitHubRelease,
  UpdateCheckResult,
  UpdateFrequency,
  UpdateLifecycleSnapshot,
  UpdateSettings as SharedUpdateSettings,
  UpdateUserAction
} from '@talex-touch/utils'
import type { ModuleInitContext } from '@talex-touch/utils/types/modules'
import type { EventHandler } from '@talex-touch/utils/eventbus'
import type { UpdateRecordRow } from './update-repository'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  AppPreviewChannel,
  UpdateProviderType,
  UPDATE_GITHUB_REPO,
  resolveUpdateChannelLabel,
  splitUpdateTag
} from '@talex-touch/utils'
import { NEXUS_BASE_URL } from '@talex-touch/utils/env'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { UpdateEvents } from '@talex-touch/utils/transport/events'
import { app } from 'electron'
import {
  type AppQuitEvent,
  type BeforeAppQuitEvent,
  TalexEvents,
  touchEventBus,
  UpdateAvailableEvent
} from '../../core/eventbus/touch-event'
import { getQuitIntent } from '../../core/quit-intent'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { getAppVersionSafe } from '../../utils/version-util'
import { getAnalyticsMessageStore } from '../analytics/message-store'
import { getSentryService } from '../sentry'
import { operationalErrorService } from '../observability'
/**
 * Update service for checking application updates in main process
 */
import { BaseModule } from '../abstract-base-module'
import { databaseModule } from '../database'
import { buildVerificationModule } from '../build-verification'
import {
  normalizeStoredUpdateChannel,
  normalizeSupportedUpdateChannel
} from '../../../shared/update/channel'
import { compareUpdateVersions, parseComparableUpdateVersion } from '../../../shared/update/version'
import { UpdateRecordStatus, UpdateRepository } from './update-repository'
import { UpdateAttemptRepository } from './update-attempt-repository'
import { buildUpdateHistory } from './update-history'
import { UpdateLifecycleConflictError } from './update-lifecycle'
import { resolveUpdateInstallSettingsMigration } from './update-settings-migration'
import { ReleaseFetchService } from './services/release-fetch-service'
import { ReleaseNotesRepository } from './release-notes-repository'
import { ReleaseNotesService } from './release-notes-service'
import { UpdateActionController } from './services/update-action-controller'
import { UpdateInstallCoordinator } from './services/update-install-coordinator'
import { UpdateDownloadAdapter } from './services/update-download-adapter'
import { isRendererOverrideAvailable, UpdateSystem } from './update-system'
import type { DownloadCenterModule } from '../download/download-center'
import type { NotificationService } from '../download/notification-service'

const updateLog = createLogger('UpdateService')

const HALF_DAY_IN_MS = 12 * 60 * 60 * 1000
const DAY_IN_MS = 24 * 60 * 60 * 1000
const REMIND_LATER_INTERVAL = 8 * 60 * 60 * 1000
const UPDATE_POLL_TASK_ID = 'update-service.check'

/**
 * Update settings interface
 */
type UpdateSettings = SharedUpdateSettings & {
  autoDownload: boolean
  installOnNormalQuit: boolean
  cacheEnabled: boolean
  cacheTTL: number // Cache TTL in minutes
  rateLimitEnabled: boolean
  maxRetries: number
  retryDelay: number // Base retry delay in milliseconds
  lastCheckedAt: number | null
}

/**
 * Update service module
 */
export class UpdateServiceModule extends BaseModule<TalexEvents> {
  private pollingService: PollingService
  private settings: UpdateSettings
  private currentVersion: string
  private currentChannel: AppPreviewChannel
  private cache: Map<string, { data: UpdateCheckResult; timestamp: number; ttl: number }> =
    new Map()
  private checkInFlight: Promise<UpdateCheckResult> | null = null
  private settingsSaveTimer: NodeJS.Timeout | null = null
  private releaseCacheSaveTimer: NodeJS.Timeout | null = null
  private initContext?: ModuleInitContext<TalexEvents>
  private updateSystem?: UpdateSystem
  private updateRepository: UpdateRepository | null = null
  private updateAttemptRepository: UpdateAttemptRepository | null = null
  private updateNotificationService: NotificationService | null = null
  private readonly readyNotificationAttemptIds = new Set<string>()
  private releaseFetchService: ReleaseFetchService
  private releaseNotesService: ReleaseNotesService | null = null
  private releaseCacheLoadPromise: Promise<void> | null = null
  private startupBackgroundTimer: NodeJS.Timeout | null = null
  private startupAutoCheckTimer: NodeJS.Timeout | null = null
  private startupBackgroundListener: (() => void) | null = null
  private updateSystemInitListener: (() => void) | null = null
  private autoDownloadTasks: Map<string, string> = new Map()
  private readonly lifecycleMonitorTaskIds = new Set<string>()
  private readonly downloadPreparationTasks = new Map<string, Promise<void>>()
  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private downloadAdapter: UpdateDownloadAdapter
  private installCoordinator: UpdateInstallCoordinator | null = null
  private actionController: UpdateActionController | null = null
  private installBeforeQuitListener: EventHandler | null = null
  private installWillQuitListener: EventHandler | null = null
  /** Prevents retained quit listeners from touching the database after module teardown. */
  private destroyed = false
  private readonly messageStore = getAnalyticsMessageStore()

  constructor() {
    super(Symbol.for('UpdateService'))
    this.pollingService = PollingService.getInstance()
    this.currentVersion = this.getCurrentVersion()
    this.currentChannel = this.getCurrentChannel()
    this.settings = this.getDefaultSettings()
    this.releaseFetchService = new ReleaseFetchService({
      getSettings: () => this.settings,
      log: { warn: (message, details) => updateLog.warn(message, details) }
    })
    this.downloadAdapter = new UpdateDownloadAdapter({
      getUpdateSystem: () => this.updateSystem
    })
  }

  private tryInitUpdateSystem(ctx: ModuleInitContext<TalexEvents>): boolean {
    if (this.updateSystem) {
      return true
    }

    const downloadCenterModule = ctx.manager.getModule(Symbol.for('DownloadCenter'))
    if (
      !downloadCenterModule ||
      typeof (downloadCenterModule as { getNotificationService?: unknown })
        .getNotificationService !== 'function'
    ) {
      return false
    }

    const typedDownloadCenter = downloadCenterModule as DownloadCenterModule
    this.updateNotificationService = typedDownloadCenter.getNotificationService()
    // The stored preference has to reach the service on boot too, not only when the switch moves.
    if (typeof this.settings.notifyOnUpdate === 'boolean') {
      this.updateNotificationService.updateConfig({
        updateAvailable: this.settings.notifyOnUpdate,
        updateDownloadComplete: this.settings.notifyOnUpdate
      })
    }
    this.updateSystem = new UpdateSystem(typedDownloadCenter, {
      autoDownload: this.settings.autoDownload,
      autoCheck: this.settings.enabled,
      checkFrequency: this.mapFrequencyToCheckFrequency(this.settings.frequency),
      ignoredVersions: this.settings.ignoredVersions,
      updateChannel: this.settings.updateChannel,
      rendererOverrideEnabled: this.settings.rendererOverrideEnabled,
      storageRoot: ctx.app.rootPath
    })
    if (!this.updateAttemptRepository) {
      updateLog.warn('Update install coordinator unavailable without lifecycle repository')
      return true
    }
    this.installCoordinator = new UpdateInstallCoordinator({
      repository: this.updateAttemptRepository,
      storageRoot: ctx.app.rootPath,
      currentVersion: this.currentVersion,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      executablePath: app.getPath('exe'),
      getInstallOnNormalQuit: () => this.settings.installOnNormalQuit,
      getBuildVerificationStatus: () => buildVerificationModule.getVerificationStatus(),
      prepareInstallPackage: (taskId) => this.downloadAdapter.prepareInstallHandoff(taskId),
      requestQuit: () => app.quit(),
      log: {
        info: (message, details) => updateLog.info(message, details),
        warn: (message, details) => updateLog.warn(message, details),
        error: (message, details) => updateLog.error(message, details)
      }
    })
    updateLog.success('UpdateSystem initialized with DownloadCenter integration')
    return true
  }

  private scheduleStartupBackgroundTasks(): void {
    if (this.startupBackgroundListener || this.startupBackgroundTimer) {
      return
    }

    this.startupBackgroundListener = () => {
      this.startupBackgroundListener = null
      void this.installCoordinator?.confirmStartupHealth().catch((error) => {
        updateLog.error('Failed to confirm update startup health', { error })
      })
      this.startupBackgroundTimer = setTimeout(() => {
        this.startupBackgroundTimer = null
        this.runStartupBackgroundTasks()
      }, 0)
    }
    touchEventBus.once(TalexEvents.ALL_MODULES_LOADED, this.startupBackgroundListener)
  }

  private runStartupBackgroundTasks(): void {
    this.scheduleReleaseCacheLoad()

    if (!app.isPackaged) {
      updateLog.info('Development mode detected, skipping automatic update checks')
      return
    }

    if (this.settings.enabled && this.settings.frequency !== 'never') {
      this.startPolling()
      this.startupAutoCheckTimer = setTimeout(() => {
        this.startupAutoCheckTimer = null
        void this.checkForUpdates(false)
      }, 5000)
    }
  }

  private clearStartupBackgroundTasks(): void {
    if (this.startupBackgroundListener) {
      touchEventBus.off(TalexEvents.ALL_MODULES_LOADED, this.startupBackgroundListener)
      this.startupBackgroundListener = null
    }

    if (this.startupBackgroundTimer) {
      clearTimeout(this.startupBackgroundTimer)
      this.startupBackgroundTimer = null
    }

    if (this.startupAutoCheckTimer) {
      clearTimeout(this.startupAutoCheckTimer)
      this.startupAutoCheckTimer = null
    }

    if (this.updateSystemInitListener) {
      touchEventBus.off(TalexEvents.ALL_MODULES_LOADED, this.updateSystemInitListener)
      this.updateSystemInitListener = null
    }
  }

  /**
   * Initialize update service
   */
  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    this.destroyed = false
    this.initContext = ctx
    updateLog.info('Initializing update service')
    this.loadSettings()

    try {
      const db = databaseModule.getDb()
      this.updateRepository = new UpdateRepository(db)
      this.updateAttemptRepository = new UpdateAttemptRepository(db, {
        onCommitted: (snapshot) => this.publishLifecycleSnapshot(snapshot),
        onObserverError: (error) =>
          updateLog.warn('Failed to publish committed update lifecycle', { error })
      })
      this.releaseNotesService = new ReleaseNotesService({
        currentVersion: this.currentVersion,
        catalogPaths: this.getReleaseNotesCatalogPaths(),
        repository: new ReleaseNotesRepository(db)
      })
      updateLog.success('Update repositories initialized')
    } catch (error) {
      updateLog.warn('Failed to initialize update repositories', { error })
    }

    this.installBeforeQuitListener = async (event) => {
      if (this.destroyed) return
      await this.installCoordinator?.handleBeforeQuit((event as BeforeAppQuitEvent).intent)
    }
    this.installWillQuitListener = (event) => {
      this.installCoordinator?.handleWillQuit((event as AppQuitEvent).intent)
    }
    touchEventBus.on(TalexEvents.BEFORE_MODULES_UNLOAD, this.installBeforeQuitListener)
    touchEventBus.on(TalexEvents.WILL_QUIT, this.installWillQuitListener)

    const runtime = resolveMainRuntime(ctx, 'UpdateService.onInit')
    this.transport = runtime.transport
    this.registerTransportHandlers()

    if (!this.tryInitUpdateSystem(ctx)) {
      this.updateSystemInitListener = () => {
        this.updateSystemInitListener = null
        if (!this.initContext) {
          return
        }

        if (!this.tryInitUpdateSystem(this.initContext)) {
          updateLog.warn('DownloadCenter module not found, UpdateSystem not initialized')
          return
        }
        void this.restoreLifecycleState()
          .then(() => this.installCoordinator?.confirmStartupHealth())
          .catch((error) => updateLog.error('Failed to restore update lifecycle', { error }))
      }
      touchEventBus.once(TalexEvents.ALL_MODULES_LOADED, this.updateSystemInitListener)
    } else {
      await this.restoreLifecycleState()
    }

    this.scheduleStartupBackgroundTasks()
  }

  /**
   * Destroy update service
   */
  async onDestroy(): Promise<void> {
    this.destroyed = true
    this.installCoordinator?.cancelPreparation()
    updateLog.info('Destroying update service')

    this.clearStartupBackgroundTasks()

    // Unregister polling task
    this.pollingService.unregister(UPDATE_POLL_TASK_ID)
    for (const taskId of this.lifecycleMonitorTaskIds) {
      this.pollingService.unregister(taskId)
    }
    this.lifecycleMonitorTaskIds.clear()

    // Clear scheduled save
    if (this.settingsSaveTimer) {
      clearTimeout(this.settingsSaveTimer)
      this.settingsSaveTimer = null
      await this.flushSettingsToDisk()
    }

    if (this.releaseCacheSaveTimer) {
      clearTimeout(this.releaseCacheSaveTimer)
      this.releaseCacheSaveTimer = null
      await this.waitForReleaseCacheLoad()
      await this.flushReleaseCacheToDisk()
    }

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.transportDisposers = []
    if (!getQuitIntent()) {
      if (this.installBeforeQuitListener) {
        touchEventBus.off(TalexEvents.BEFORE_MODULES_UNLOAD, this.installBeforeQuitListener)
        this.installBeforeQuitListener = null
      }
      if (this.installWillQuitListener) {
        touchEventBus.off(TalexEvents.WILL_QUIT, this.installWillQuitListener)
        this.installWillQuitListener = null
      }
      this.installCoordinator = null
    }
    this.transport = null
    this.actionController = null
    this.releaseNotesService = null
    this.updateNotificationService = null
    this.readyNotificationAttemptIds.clear()

    // Clear cache if needed
    if (!this.settings.cacheEnabled) {
      this.cache.clear()
    }
  }

  private getActionController(): UpdateActionController {
    if (this.actionController) {
      return this.actionController
    }

    this.actionController = new UpdateActionController({
      isPackaged: () => app.isPackaged,
      getEffectiveChannel: () => this.getEffectiveChannel(),
      getQuickUpdateCheckResult: (channel) => this.getQuickUpdateCheckResult(channel),
      queueBackgroundUpdateCheck: () => this.queueBackgroundUpdateCheck(),
      checkForUpdates: (force) => this.checkForUpdates(force),
      withDownloadCenterDownload: (release) => this.downloadWithCenterLifecycle(release),
      withDownloadCenterInstall: (taskId) => this.installWithCenterLifecycle(taskId),
      reportUpdateMessage: (level, title, message, meta) =>
        this.reportUpdateMessage(level, title, message, meta),
      reportUpdateTelemetry: (action, meta) => this.reportUpdateTelemetry(action, meta),
      reportUpdateError: (action, error, meta) => this.reportUpdateError(action, error, meta),
      getSourceName: () => this.settings.source?.name ?? 'Unknown',
      logError: (message, error) => updateLog.error(message, { error })
    })

    return this.actionController
  }

  private getReleaseNotesCatalogPaths(): string[] {
    const relative = path.join('resources', 'release-notes', 'catalog.json')
    return [
      ...new Set([
        path.join(app.getAppPath(), relative),
        path.join(process.resourcesPath, 'app', relative),
        path.join(process.resourcesPath, relative),
        path.join(process.cwd(), 'apps', 'core-app', relative)
      ])
    ]
  }

  private getReleaseNotesService(): ReleaseNotesService {
    if (!this.releaseNotesService) {
      throw new Error('Release notes service is unavailable')
    }
    return this.releaseNotesService
  }

  /**
   * Register transport handlers for communication with renderer process
   */
  private registerTransportHandlers(): void {
    if (!this.transport) {
      return
    }

    const tx = this.transport

    this.transportDisposers.push(
      tx.on(UpdateEvents.check, async (payload) => {
        const force = payload?.force ?? false
        const response = await this.getActionController().handleCheck(force)
        const snapshot = await this.getLifecycleSnapshot()
        return response.success
          ? { ...response, snapshot }
          : { ...response, errorCode: 'UPDATE_CHECK_FAILED', retryable: true, snapshot }
      }),

      tx.on(UpdateEvents.getSettings, async () => {
        // `rendererOverrideAvailable` is derived from the process environment rather than stored,
        // so it rides along with the settings instead of needing its own channel.
        return {
          success: true,
          data: {
            ...this.settings,
            rendererOverrideAvailable: isRendererOverrideAvailable()
          }
        }
      }),

      tx.on(
        UpdateEvents.updateSettings,
        async (payload: { settings?: Partial<UpdateSettings> }) => {
          const newSettings = payload?.settings ?? {}
          try {
            const previousSource = this.settings.source
            const sanitizedSettings: Partial<UpdateSettings> = { ...newSettings }

            if ('updateChannel' in sanitizedSettings) {
              sanitizedSettings.updateChannel = this.enforceChannelPreference(
                sanitizedSettings.updateChannel
              )
            }

            if ('frequency' in sanitizedSettings && sanitizedSettings.frequency) {
              sanitizedSettings.frequency = this.normalizeFrequency(sanitizedSettings.frequency)
            }

            if ('lastCheckedAt' in sanitizedSettings) {
              delete (sanitizedSettings as Record<string, unknown>).lastCheckedAt
            }

            this.settings = { ...this.settings, ...sanitizedSettings }
            this.saveSettings()

            if (this.updateSystem) {
              if (typeof sanitizedSettings.autoDownload === 'boolean') {
                this.updateSystem.setAutoDownload(sanitizedSettings.autoDownload)
              }
              if (typeof sanitizedSettings.enabled === 'boolean') {
                this.updateSystem.setAutoCheck(sanitizedSettings.enabled)
              }
              if (sanitizedSettings.frequency) {
                this.updateSystem.setCheckFrequency(
                  this.mapFrequencyToCheckFrequency(sanitizedSettings.frequency)
                )
              }
              if (sanitizedSettings.updateChannel) {
                this.updateSystem.updateConfig({ updateChannel: sanitizedSettings.updateChannel })
              }
              if (typeof sanitizedSettings.notifyOnUpdate === 'boolean') {
                // Applied straight away rather than at next launch: a notification preference the
                // user has to restart for reads as broken.
                this.updateNotificationService?.updateConfig({
                  updateAvailable: sanitizedSettings.notifyOnUpdate,
                  updateDownloadComplete: sanitizedSettings.notifyOnUpdate
                })
              }
              if (typeof sanitizedSettings.rendererOverrideEnabled === 'boolean') {
                const enabled = sanitizedSettings.rendererOverrideEnabled
                this.updateSystem.updateConfig({ rendererOverrideEnabled: enabled })
                if (!enabled) {
                  await this.updateSystem.disableRendererOverride(
                    'renderer override disabled via settings'
                  )
                }
                this.reportUpdateMessage(
                  'info',
                  'Renderer override setting',
                  enabled ? 'Renderer override enabled' : 'Renderer override disabled',
                  { enabled }
                )
              }
            }

            if (this.pollingService.isRegistered(UPDATE_POLL_TASK_ID)) {
              this.pollingService.unregister(UPDATE_POLL_TASK_ID)
            }
            if (this.settings.enabled) {
              this.startPolling()
            }

            if (
              previousSource?.type !== this.settings.source?.type ||
              previousSource?.url !== this.settings.source?.url
            ) {
              this.cache.clear()
              this.clearReleaseCache()
            }

            return { success: true, snapshot: await this.getLifecycleSnapshot() }
          } catch (error) {
            updateLog.error('Failed to update settings', { error })
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Unknown error',
              errorCode: 'UPDATE_SETTINGS_FAILED',
              retryable: false,
              snapshot: await this.getLifecycleSnapshot()
            }
          }
        }
      ),

      tx.on(UpdateEvents.getStatus, async () => {
        const snapshot = await this.getLifecycleSnapshot()
        return { success: true, data: snapshot, snapshot }
      }),

      tx.on(UpdateEvents.clearCache, async () => {
        const active = await this.updateAttemptRepository?.getActive()
        if (active) {
          return {
            success: false,
            error: 'Cannot clear update cache while an update attempt is active',
            errorCode: 'UPDATE_ACTIVE_ATTEMPT',
            retryable: false,
            snapshot: await this.getLifecycleSnapshot()
          }
        }
        try {
          this.cache.clear()
          this.clearReleaseCache()
          await this.updateRepository?.clearAllRecords()
          return { success: true, snapshot: await this.getLifecycleSnapshot() }
        } catch (error) {
          updateLog.error('Failed to clear cache', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            errorCode: 'UPDATE_CACHE_CLEAR_FAILED',
            retryable: true,
            snapshot: await this.getLifecycleSnapshot()
          }
        }
      }),

      tx.on(UpdateEvents.getCachedRelease, async (payload) => {
        try {
          const requestedChannel = this.normalizeStoredChannel(payload?.channel)
          const targetChannel = requestedChannel
            ? this.enforceChannelPreference(requestedChannel)
            : this.getEffectiveChannel()
          const record = this.updateRepository
            ? await this.updateRepository.getLatestRecord(targetChannel)
            : null
          if (record) {
            const release = this.deserializeRelease(record.payload)
            if (release && !this.isUpdateCandidate(release.tag_name)) {
              return { success: true, data: null }
            }
            return {
              success: true,
              data: release
                ? {
                    release,
                    status: record.status,
                    snoozeUntil: record.snoozeUntil ?? null,
                    fetchedAt: record.fetchedAt,
                    channel: this.enforceChannelPreference(record.channel),
                    tag: record.tag,
                    source: record.source
                  }
                : null
            }
          }
          return { success: true, data: null }
        } catch (error) {
          updateLog.error('Failed to get cached release', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        }
      }),

      tx.on(UpdateEvents.getHistory, async (payload) => {
        const repository = this.updateAttemptRepository
        if (!repository) {
          return { success: true, data: [] }
        }
        try {
          const attempts = await repository.listTerminalAttempts()
          return { success: true, data: buildUpdateHistory(attempts, payload?.limit) }
        } catch (error) {
          updateLog.warn('Failed to load update history', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Update history is unavailable'
          }
        }
      }),

      tx.on(UpdateEvents.getBundledReleaseNotes, async () => {
        try {
          return {
            success: true,
            data: await this.getReleaseNotesService().getBundledState()
          }
        } catch (error) {
          updateLog.warn('Failed to load bundled release notes', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Release notes are unavailable',
            errorCode: 'RELEASE_NOTES_BUNDLE_UNAVAILABLE',
            retryable: false
          }
        }
      }),

      tx.on(UpdateEvents.acknowledgeReleaseNotes, async (payload) => {
        try {
          await this.getReleaseNotesService().acknowledge(payload.version)
          return { success: true }
        } catch (error) {
          updateLog.warn('Failed to acknowledge release notes', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Release notes acknowledgement failed',
            errorCode: 'RELEASE_NOTES_ACKNOWLEDGE_FAILED',
            retryable: false
          }
        }
      }),

      tx.on(UpdateEvents.recordAction, async (payload) => {
        try {
          if (!payload?.tag || !payload?.action) {
            throw new Error('Invalid action payload')
          }
          await this.handleUserAction(payload.tag, payload.action)
          return { success: true }
        } catch (error) {
          updateLog.error('Failed to record update action', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        }
      }),

      tx.on(UpdateEvents.download, async (payload) => {
        try {
          const release = await this.resolveReleaseForDownload(payload.tag)
          const response = await this.getActionController().handleDownload(release)
          const snapshot = await this.getLifecycleSnapshot()
          return response.success
            ? { ...response, snapshot }
            : { ...response, errorCode: 'UPDATE_DOWNLOAD_FAILED', retryable: true, snapshot }
        } catch (error) {
          updateLog.warn('Rejected untrusted update download request', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Invalid update release',
            errorCode: 'UPDATE_DOWNLOAD_REJECTED',
            retryable: false,
            snapshot: await this.getLifecycleSnapshot()
          }
        }
      }),

      tx.on(UpdateEvents.install, async (payload) => {
        const response = await this.getActionController().handleInstall(payload)
        const snapshot = await this.getLifecycleSnapshot()
        return response.success
          ? { ...response, snapshot }
          : {
              ...response,
              errorCode: response.errorCode ?? 'UPDATE_INSTALL_FAILED',
              retryable: false,
              snapshot
            }
      }),

      tx.on(UpdateEvents.ignoreVersion, async (payload) => {
        try {
          if (!this.updateSystem) {
            throw new Error('UpdateSystem not initialized')
          }
          this.updateSystem.ignoreVersion(payload.version)
          this.settings.ignoredVersions.push(payload.version)
          this.saveSettings()
          return { success: true }
        } catch (error) {
          updateLog.error('Failed to ignore version', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        }
      }),

      tx.on(UpdateEvents.setAutoDownload, async (payload) => {
        try {
          if (!this.updateSystem) {
            throw new Error('UpdateSystem not initialized')
          }
          this.updateSystem.setAutoDownload(payload.enabled)
          this.settings.autoDownload = payload.enabled
          this.saveSettings()
          return { success: true }
        } catch (error) {
          updateLog.error('Failed to set auto download', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        }
      }),

      tx.on(UpdateEvents.setAutoCheck, async (payload) => {
        try {
          if (!this.updateSystem) {
            throw new Error('UpdateSystem not initialized')
          }
          this.updateSystem.setAutoCheck(payload.enabled)
          this.settings.enabled = payload.enabled
          this.saveSettings()

          if (this.pollingService.isRegistered(UPDATE_POLL_TASK_ID)) {
            this.pollingService.unregister(UPDATE_POLL_TASK_ID)
          }
          if (payload.enabled) {
            this.startPolling()
          }

          return { success: true }
        } catch (error) {
          updateLog.error('Failed to set auto check', { error })
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
          }
        }
      })
    )
  }

  private projectLifecycleSnapshot(snapshot: UpdateLifecycleSnapshot): UpdateLifecycleSnapshot {
    return {
      ...snapshot,
      installOnNormalQuit: this.settings.installOnNormalQuit && snapshot.rollbackCompatible,
      lastCheckAt: this.settings.lastCheckedAt
    }
  }

  private async getLifecycleSnapshot(): Promise<UpdateLifecycleSnapshot> {
    const persisted = await this.updateAttemptRepository?.getLatest()
    if (persisted) {
      return this.projectLifecycleSnapshot(persisted)
    }

    return {
      attemptId: null,
      revision: 0,
      phase: 'idle',
      currentVersion: this.currentVersion,
      targetVersion: null,
      source: null,
      channel: this.getEffectiveChannel(),
      releaseTag: null,
      taskId: null,
      installMode: null,
      installOnNormalQuit: this.settings.installOnNormalQuit,
      rollbackCompatible: false,
      rollbackFromVersion: null,
      previousVersion: null,
      recoveryAvailable: false,
      lastCheckAt: this.settings.lastCheckedAt,
      error: null,
      createdAt: 0,
      updatedAt: 0
    }
  }

  private async beginCheckLifecycle(
    channel: AppPreviewChannel
  ): Promise<UpdateLifecycleSnapshot | null> {
    const repository = this.updateAttemptRepository
    if (!repository) {
      return null
    }

    const active = await repository.getActive()
    if (active) {
      if (active.phase === 'checking') {
        return active
      }
      const candidateTag = active.releaseTag ?? active.targetVersion ?? ''
      const isStaleVersion = Boolean(
        active.currentVersion && active.currentVersion !== this.currentVersion
      )
      const isObsoleteCandidate =
        active.phase === 'available' && (!candidateTag || !this.isUpdateCandidate(candidateTag))

      if (isStaleVersion || isObsoleteCandidate) {
        await this.failLifecycle(
          active,
          isStaleVersion ? 'UPDATE_ATTEMPT_STALE' : 'UPDATE_ATTEMPT_SUPERSEDED',
          'Previous update attempt superseded by new check',
          true
        )
      } else {
        return null
      }
    }

    try {
      return await repository.createChecking({
        id: randomUUID(),
        currentVersion: this.currentVersion,
        channel,
        installOnNormalQuit: this.settings.installOnNormalQuit
      })
    } catch (error) {
      if (error instanceof UpdateLifecycleConflictError) {
        return await repository.getActive()
      }
      throw error
    }
  }

  private async markAvailableLifecycle(
    release: GitHubRelease,
    channel: AppPreviewChannel,
    checking?: UpdateLifecycleSnapshot | null
  ): Promise<UpdateLifecycleSnapshot> {
    const repository = this.updateAttemptRepository
    if (!repository) {
      return await this.getLifecycleSnapshot()
    }

    let current = checking ?? (await repository.getActive())
    if (!current) {
      current = await this.beginCheckLifecycle(channel)
    }
    if (!current) {
      throw new UpdateLifecycleConflictError('Unable to create an update lifecycle attempt')
    }
    if (
      current.phase === 'available' &&
      current.releaseTag === release.tag_name &&
      (!current.currentVersion || current.currentVersion === this.currentVersion)
    ) {
      return current
    }
    if (current.phase !== 'checking') {
      if (
        current.releaseTag === release.tag_name &&
        (!current.currentVersion || current.currentVersion === this.currentVersion)
      ) {
        return current
      }

      if (
        current.phase === 'available' &&
        (!current.releaseTag || compareUpdateVersions(release.tag_name, current.releaseTag) === 1)
      ) {
        updateLog.info(
          `Superseding stale available update attempt ${current.attemptId} (tag: ${current.releaseTag}) with newer release ${release.tag_name}`
        )
        await this.failLifecycle(
          current,
          'UPDATE_ATTEMPT_SUPERSEDED',
          `Superseded by release ${release.tag_name}`,
          true
        )
        try {
          current = await repository.createChecking({
            id: randomUUID(),
            currentVersion: this.currentVersion,
            channel,
            installOnNormalQuit: this.settings.installOnNormalQuit
          })
        } catch (error) {
          if (error instanceof UpdateLifecycleConflictError) {
            current = await repository.getActive()
          } else {
            throw error
          }
        }
        if (!current) {
          throw new UpdateLifecycleConflictError('Unable to create an update lifecycle attempt')
        }
        if (current.phase === 'available' && current.releaseTag === release.tag_name) {
          return current
        }
      } else {
        throw new UpdateLifecycleConflictError('Another update lifecycle attempt is already active')
      }
    }

    return await repository.transition({
      attemptId: current.attemptId!,
      expectedRevision: current.revision,
      expectedPhase: 'checking',
      to: 'available',
      patch: {
        targetVersion: release.tag_name,
        releaseTag: release.tag_name,
        source: release.source ?? null
      }
    })
  }

  private async finishCheckWithoutUpdate(checking: UpdateLifecycleSnapshot | null): Promise<void> {
    if (!checking?.attemptId || checking.phase !== 'checking' || !this.updateAttemptRepository) {
      return
    }
    try {
      await this.updateAttemptRepository.transition({
        attemptId: checking.attemptId,
        expectedRevision: checking.revision,
        expectedPhase: 'checking',
        to: 'idle'
      })
    } catch (transitionError) {
      if (!(transitionError instanceof UpdateLifecycleConflictError)) {
        throw transitionError
      }
      updateLog.debug('Skipped stale update lifecycle idle transition', {
        meta: { attemptId: checking.attemptId, revision: checking.revision }
      })
    }
  }

  private async failLifecycle(
    lifecycle: UpdateLifecycleSnapshot,
    code: string,
    error: unknown,
    retryable: boolean
  ): Promise<void> {
    if (!lifecycle.attemptId || !this.updateAttemptRepository) {
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    try {
      await this.updateAttemptRepository.transition({
        attemptId: lifecycle.attemptId,
        expectedRevision: lifecycle.revision,
        expectedPhase: lifecycle.phase,
        to: 'failed',
        patch: { error: { code, message, retryable } }
      })
    } catch (transitionError) {
      if (!(transitionError instanceof UpdateLifecycleConflictError)) {
        throw transitionError
      }
      updateLog.debug('Skipped stale update lifecycle failure', {
        meta: { attemptId: lifecycle.attemptId, code }
      })
    }
  }

  private async transitionToDownloading(
    release: GitHubRelease,
    taskId: string,
    rollbackFromVersion: string,
    rollbackCompatible: boolean
  ): Promise<UpdateLifecycleSnapshot> {
    const available = await this.markAvailableLifecycle(release, this.getEffectiveChannel())
    if (available.phase === 'downloading') {
      return available
    }
    if (!available.attemptId || available.phase !== 'available' || !this.updateAttemptRepository) {
      throw new UpdateLifecycleConflictError('Update is not available for download')
    }

    return await this.updateAttemptRepository.transition({
      attemptId: available.attemptId,
      expectedRevision: available.revision,
      expectedPhase: 'available',
      to: 'downloading',
      patch: {
        taskId,
        rollbackCompatible,
        rollbackFromVersion,
        installOnNormalQuit: this.settings.installOnNormalQuit && rollbackCompatible
      }
    })
  }

  private async downloadWithCenterLifecycle(release: GitHubRelease): Promise<{ taskId: string }> {
    let lifecycle: UpdateLifecycleSnapshot | null = null
    try {
      const result = await this.downloadAdapter.downloadWithCenter(release)
      lifecycle = await this.transitionToDownloading(
        release,
        result.taskId,
        result.rollbackFromVersion,
        result.rollbackCompatible
      )
      this.monitorDownloadLifecycle(result.taskId)
      return result
    } catch (error) {
      const active = await this.updateAttemptRepository?.getActive()
      if (active?.releaseTag === release.tag_name) {
        lifecycle = active
      }
      if (lifecycle) {
        await this.failLifecycle(lifecycle, 'UPDATE_DOWNLOAD_START_FAILED', error, true)
      }
      throw error
    }
  }

  private async synchronizeCachedCheckResult(
    result: UpdateCheckResult,
    channel: AppPreviewChannel
  ): Promise<void> {
    if (!result.hasUpdate || !result.release) {
      return
    }
    try {
      const lifecycle = await this.markAvailableLifecycle(result.release, channel)
      // Cached and persisted results used to stop at `available`, so after a restart inside the
      // check-frequency window an auto-download user was left looking at "update available".
      if (lifecycle.phase === 'available') {
        void this.maybeAutoDownloadLifecycle(result.release)
      }
    } catch (error) {
      if (!(error instanceof UpdateLifecycleConflictError)) {
        throw error
      }
      updateLog.debug('Retained active lifecycle while serving cached update metadata', {
        meta: { tag: result.release.tag_name }
      })
    }
  }

  private async maybeAutoDownloadLifecycle(release: GitHubRelease): Promise<void> {
    if (
      !app.isPackaged ||
      this.settings.autoDownload !== true ||
      this.autoDownloadTasks.has(release.tag_name)
    ) {
      return
    }

    this.autoDownloadTasks.set(release.tag_name, 'starting')
    try {
      const { taskId } = await this.downloadWithCenterLifecycle(release)
      this.autoDownloadTasks.set(release.tag_name, taskId)
      this.reportUpdateTelemetry('download_started', {
        channel: this.getEffectiveChannel(),
        source: this.settings.source?.name ?? 'Unknown',
        tag: release.tag_name,
        taskId: this.autoDownloadTasks.get(release.tag_name),
        itemKind: 'auto'
      })
    } catch (error) {
      this.autoDownloadTasks.delete(release.tag_name)
      updateLog.warn('Automatic update download failed', {
        error,
        meta: { tag: release.tag_name }
      })
      this.reportUpdateTelemetry('download_error', {
        channel: this.getEffectiveChannel(),
        source: this.settings.source?.name ?? 'Unknown',
        tag: release.tag_name,
        itemKind: 'auto'
      })
    }
  }

  private monitorDownloadLifecycle(taskId: string): void {
    const monitorId = `update-service.lifecycle.download.${taskId}`
    if (this.lifecycleMonitorTaskIds.has(monitorId)) {
      return
    }
    this.lifecycleMonitorTaskIds.add(monitorId)

    const sync = async (): Promise<void> => {
      const task = await this.downloadAdapter.getTaskStatus(taskId)
      if (!task) {
        return
      }
      if (task.status === 'completed') {
        this.pollingService.unregister(monitorId)
        this.lifecycleMonitorTaskIds.delete(monitorId)
        await this.markCenterDownloadReady(taskId)
        return
      }
      if (task.status === 'cancelled') {
        this.pollingService.unregister(monitorId)
        this.lifecycleMonitorTaskIds.delete(monitorId)
        const lifecycle = await this.updateAttemptRepository?.getByDownloadTaskId(taskId)
        if (lifecycle?.releaseTag) {
          this.autoDownloadTasks.delete(lifecycle.releaseTag)
        }
        if (lifecycle?.attemptId && lifecycle.phase === 'downloading') {
          await this.updateAttemptRepository!.transition({
            attemptId: lifecycle.attemptId,
            expectedRevision: lifecycle.revision,
            expectedPhase: 'downloading',
            to: 'available',
            patch: { taskId: null }
          })
        }
        return
      }
      if (task.status === 'failed') {
        this.pollingService.unregister(monitorId)
        this.lifecycleMonitorTaskIds.delete(monitorId)
        const lifecycle = await this.updateAttemptRepository?.getByDownloadTaskId(taskId)
        if (lifecycle?.releaseTag) {
          this.autoDownloadTasks.delete(lifecycle.releaseTag)
        }
        if (lifecycle) {
          await this.failLifecycle(
            lifecycle,
            'UPDATE_DOWNLOAD_FAILED',
            task.error ?? 'Download failed',
            true
          )
        }
      }
    }

    this.pollingService.register(monitorId, sync, { interval: 1, unit: 'seconds' })
    this.pollingService.start()
    void sync().catch((error) => {
      updateLog.warn('Failed to synchronize update download lifecycle', {
        error,
        meta: { taskId }
      })
    })
  }

  private async markCenterDownloadReady(taskId: string): Promise<void> {
    const running = this.downloadPreparationTasks.get(taskId)
    if (running) return await running
    const preparation = this.verifyAndPrepareDownloadedUpdate(taskId)
    this.downloadPreparationTasks.set(taskId, preparation)
    try {
      await preparation
    } finally {
      this.downloadPreparationTasks.delete(taskId)
    }
  }

  private async verifyAndPrepareDownloadedUpdate(taskId: string): Promise<void> {
    const repository = this.updateAttemptRepository
    if (!repository) {
      return
    }
    let lifecycle = await repository.getByDownloadTaskId(taskId)
    if (!lifecycle?.attemptId) {
      return
    }
    if (lifecycle.phase === 'downloading') {
      lifecycle = await repository.transition({
        attemptId: lifecycle.attemptId,
        expectedRevision: lifecycle.revision,
        expectedPhase: 'downloading',
        to: 'verifying'
      })
    }
    if (lifecycle.phase !== 'verifying' && lifecycle.phase !== 'preparing') {
      return
    }

    try {
      const verifiedPackage = await this.downloadAdapter.verifyWithCenter(taskId)
      if (this.destroyed) return
      if (process.platform === 'darwin') {
        if (!this.installCoordinator)
          throw new Error('Update preparation coordinator is unavailable')
        if (lifecycle.phase !== 'preparing') {
          lifecycle = await repository.transition({
            attemptId: lifecycle.attemptId!,
            expectedRevision: lifecycle.revision,
            expectedPhase: 'verifying',
            to: 'preparing'
          })
        }
        await this.installCoordinator.prepareDownloadedUpdate(lifecycle, verifiedPackage)
      }
      if (this.destroyed) return
      await repository.transition({
        attemptId: lifecycle.attemptId!,
        expectedRevision: lifecycle.revision,
        expectedPhase: lifecycle.phase,
        to: 'ready'
      })
    } catch (error) {
      if (this.destroyed) return
      if (lifecycle.releaseTag) {
        this.autoDownloadTasks.delete(lifecycle.releaseTag)
      }
      await this.failLifecycle(
        lifecycle,
        lifecycle.phase === 'preparing'
          ? 'UPDATE_PREPARATION_FAILED'
          : 'UPDATE_VERIFICATION_FAILED',
        error,
        true
      )
    }
  }

  private async installWithCenterLifecycle(taskId: string): Promise<void> {
    if (!this.installCoordinator) {
      throw new Error('Update install coordinator is not initialized')
    }
    await this.installCoordinator.scheduleInstallNow(taskId)
  }

  private publishLifecycleSnapshot(snapshot: UpdateLifecycleSnapshot): void {
    const projected = this.projectLifecycleSnapshot(snapshot)
    this.transport?.broadcast(UpdateEvents.lifecycleChanged, projected)
    if (projected.phase === 'ready') {
      this.maybeShowReadyNotification(projected)
    }
  }

  private maybeShowReadyNotification(snapshot: UpdateLifecycleSnapshot): void {
    if (
      !snapshot.attemptId ||
      !snapshot.taskId ||
      !snapshot.targetVersion ||
      this.readyNotificationAttemptIds.has(snapshot.attemptId)
    ) {
      return
    }

    const shown = this.updateNotificationService?.showUpdateReadyNotification({
      version: snapshot.targetVersion,
      platform: process.platform,
      onClick: () => {
        void this.installWithCenterLifecycle(snapshot.taskId!).catch((error) => {
          updateLog.warn('Ready update notification install action was rejected', {
            error,
            meta: { attemptId: snapshot.attemptId, taskId: snapshot.taskId }
          })
          const errorCode =
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            typeof (error as { code?: unknown }).code === 'string'
              ? (error as { code: string }).code
              : 'UPDATE_INSTALL_FAILED'
          if (errorCode.startsWith('MAC_UPDATE_')) {
            this.updateNotificationService?.showUpdateInstallBlockedNotification(errorCode)
          }
          this.reportUpdateError('install', error, {
            attemptId: snapshot.attemptId,
            taskId: snapshot.taskId,
            errorCode
          })
        })
      }
    })
    if (shown) {
      this.readyNotificationAttemptIds.add(snapshot.attemptId)
    }
  }

  private async restoreLifecycleState(): Promise<void> {
    await this.installCoordinator?.initialize()
    const active = await this.updateAttemptRepository?.getActive()
    if (!active) {
      return
    }

    if (active.phase === 'awaiting-health' || active.phase === 'handoff-started') {
      try {
        await this.installCoordinator?.confirmStartupHealth()
        return
      } catch (error) {
        updateLog.error('Failed to confirm startup health during lifecycle restore', { error })
        await this.failLifecycle(
          active,
          'UPDATE_HEALTH_CHECK_FAILED',
          error instanceof Error ? error.message : 'Startup health check failed',
          true
        )
        return
      }
    }

    if (active.currentVersion && active.currentVersion !== this.currentVersion) {
      await this.failLifecycle(
        active,
        'UPDATE_ATTEMPT_STALE',
        'Application version changed while update attempt was active',
        true
      )
      return
    }

    if (active.phase === 'available') {
      const candidateTag = active.releaseTag ?? active.targetVersion ?? ''
      if (!candidateTag || !this.isUpdateCandidate(candidateTag)) {
        await this.failLifecycle(
          active,
          'UPDATE_ATTEMPT_OBSOLETE',
          'Available update is no longer a candidate for the current version',
          true
        )
        return
      }
      this.publishLifecycleSnapshot(active)
      return
    }

    if (active.phase === 'ready') {
      const candidateTag = active.releaseTag ?? active.targetVersion ?? ''
      if (!candidateTag || !this.isUpdateCandidate(candidateTag)) {
        await this.failLifecycle(
          active,
          'UPDATE_ATTEMPT_OBSOLETE',
          'Ready update is no longer a candidate for the current version',
          true
        )
        return
      }
      if (process.platform === 'darwin' && active.taskId) {
        await this.updateAttemptRepository!.transition({
          attemptId: active.attemptId!,
          expectedRevision: active.revision,
          expectedPhase: 'ready',
          to: 'preparing'
        })
        void this.markCenterDownloadReady(active.taskId).catch((error) => {
          updateLog.warn('Failed to restore prepared update', { error })
        })
        return
      }
      this.publishLifecycleSnapshot(active)
      this.maybeShowReadyNotification(active)
      return
    }

    this.publishLifecycleSnapshot(active)

    if (active.phase === 'checking') {
      await this.failLifecycle(
        active,
        'UPDATE_CHECK_INTERRUPTED',
        'Application restarted during update check',
        true
      )
      return
    }
    if (active.phase === 'downloading') {
      if (active.taskId) {
        this.monitorDownloadLifecycle(active.taskId)
      } else {
        await this.failLifecycle(
          active,
          'UPDATE_DOWNLOAD_INTERRUPTED',
          'Application restarted before the update download completed',
          true
        )
      }
      return
    }
    if ((active.phase === 'verifying' || active.phase === 'preparing') && active.taskId) {
      void this.markCenterDownloadReady(active.taskId).catch((error) => {
        updateLog.warn('Failed to resume update preparation', { error })
      })
      return
    }
  }

  /**
   * Start polling service based on frequency settings
   */
  private startPolling(): void {
    const interval = this.getFrequencyIntervalMs(this.settings.frequency)

    if (!interval) {
      updateLog.info(`Polling disabled for frequency: ${this.settings.frequency}`)
      this.pollingService.unregister(UPDATE_POLL_TASK_ID)
      return
    }

    const intervalHours = interval / (60 * 60 * 1000)

    this.pollingService.register(
      UPDATE_POLL_TASK_ID,
      async () => {
        await this.checkForUpdates()
      },
      { interval: intervalHours, unit: 'hours' }
    )
    this.pollingService.start()
    updateLog.info(`Started polling with interval: ${intervalHours}h`)
  }

  /**
   * Check for updates
   * @param force - Force check regardless of frequency settings
   * @returns Update check result
   */
  private async checkForUpdates(force = false): Promise<UpdateCheckResult> {
    const targetChannel = this.getEffectiveChannel()
    const checkKind = force ? 'manual' : 'auto'
    const ttlMs = this.settings.cacheTTL * 60 * 1000
    const now = Date.now()

    let persistedRecord: UpdateRecordRow | null = null
    let persistedResult: UpdateCheckResult | null = null

    if (this.updateRepository) {
      persistedRecord = await this.updateRepository.getLatestRecord(targetChannel)
      if (persistedRecord) {
        persistedResult = await this.buildResultFromRecord(persistedRecord)
        if (
          persistedResult &&
          !force &&
          persistedRecord.fetchedAt &&
          now - persistedRecord.fetchedAt <= ttlMs
        ) {
          updateLog.debug(`Using persisted update record for channel ${targetChannel}`)
          await this.synchronizeCachedCheckResult(persistedResult, targetChannel)
          return persistedResult
        }
      }
    }

    if (!this.shouldPerformCheck(force)) {
      const cachedResult = this.getCachedResult(targetChannel)
      if (cachedResult) {
        updateLog.debug('Using cached result due to frequency settings')
        await this.synchronizeCachedCheckResult(cachedResult, targetChannel)
        return cachedResult
      }

      if (persistedResult) {
        updateLog.debug('Using persisted record due to frequency throttle')
        await this.synchronizeCachedCheckResult(persistedResult, targetChannel)
        return persistedResult
      }
    }

    if (!app.isPackaged && !force) {
      const cachedResult = this.getCachedResult(targetChannel)
      if (cachedResult) {
        await this.synchronizeCachedCheckResult(cachedResult, targetChannel)
        return cachedResult
      }
      if (persistedResult) {
        await this.synchronizeCachedCheckResult(persistedResult, targetChannel)
        return persistedResult
      }
      return { hasUpdate: false, source: this.settings.source?.name ?? 'Unknown' }
    }

    const checkingLifecycle = await this.beginCheckLifecycle(targetChannel)

    try {
      await this.waitForReleaseCacheLoad()
      const { result, usedNetwork } = await this.releaseFetchService.fetch(targetChannel, force)
      this.scheduleReleaseCacheSave()
      if (usedNetwork) {
        this.recordCheckTimestamp()
      }
      const fetchedRelease = result.hasUpdate ? (result.release ?? null) : null
      const isCandidate = Boolean(
        fetchedRelease && this.isUpdateCandidate(fetchedRelease.tag_name, targetChannel)
      )

      const recordFetchOutcome = (hasUpdate: boolean, tag: string | null): void => {
        updateLog.info('Update check fetched', {
          meta: {
            source: result.source,
            channel: targetChannel,
            hasUpdate,
            tag
          }
        })
        this.reportUpdateTelemetry(hasUpdate ? 'check_found' : 'check_none', {
          channel: targetChannel,
          source: result.source,
          tag,
          itemKind: checkKind
        })
      }

      if (isCandidate && fetchedRelease) {
        await this.persistRelease(targetChannel, fetchedRelease, result.source)
        if (!force && this.updateRepository) {
          const persistedForRelease = await this.updateRepository.getRecordByTag(
            fetchedRelease.tag_name
          )
          const persistedDecision = await this.buildResultFromRecord(persistedForRelease)
          if (persistedDecision && !persistedDecision.hasUpdate) {
            recordFetchOutcome(false, fetchedRelease.tag_name)
            if (this.settings.cacheEnabled) {
              this.setCachedResult(targetChannel, persistedDecision)
            }
            await this.finishCheckWithoutUpdate(checkingLifecycle)
            return persistedDecision
          }
        }
        if (!force && this.isVersionIgnored(fetchedRelease.tag_name)) {
          recordFetchOutcome(false, fetchedRelease.tag_name)
          const ignoredResult = {
            hasUpdate: false,
            error: 'Version ignored by user',
            source: result.source
          }

          if (this.settings.cacheEnabled) {
            this.setCachedResult(targetChannel, ignoredResult)
          }

          await this.finishCheckWithoutUpdate(checkingLifecycle)
          return ignoredResult
        }

        recordFetchOutcome(true, fetchedRelease.tag_name)
        this.reportUpdateMessage(
          'info',
          'Update available',
          `Found update ${fetchedRelease.tag_name}`,
          {
            channel: targetChannel,
            source: result.source
          }
        )

        if (this.settings.cacheEnabled) {
          this.setCachedResult(targetChannel, result)
        }

        const lifecycle = await this.markAvailableLifecycle(
          fetchedRelease,
          targetChannel,
          checkingLifecycle
        )
        this.notifyRendererAboutUpdate(result, targetChannel, lifecycle)
        void this.maybeAutoDownloadLifecycle(fetchedRelease)

        return result
      }

      recordFetchOutcome(false, fetchedRelease?.tag_name ?? null)

      const noUpdateResult: UpdateCheckResult = {
        hasUpdate: false,
        source: result.source
      }

      if (this.settings.cacheEnabled) {
        this.setCachedResult(targetChannel, noUpdateResult)
      }

      await this.finishCheckWithoutUpdate(checkingLifecycle)
      return noUpdateResult
    } catch (error) {
      this.recordCheckTimestamp()
      this.scheduleReleaseCacheSave()
      const expectedFailure = this.releaseFetchService.describeExpectedFailure(error)
      if (checkingLifecycle) {
        await this.failLifecycle(
          checkingLifecycle,
          expectedFailure ? 'UPDATE_CHECK_DEFERRED' : 'UPDATE_CHECK_FAILED',
          error,
          true
        )
      }
      if (expectedFailure) {
        updateLog.warn(expectedFailure.message, { meta: expectedFailure.meta })
        this.reportUpdateTelemetry('check_deferred', {
          channel: targetChannel,
          source: this.settings.source?.name ?? 'Unknown',
          itemKind: checkKind
        })

        return {
          hasUpdate: false,
          error: expectedFailure.message,
          source: this.settings.source?.name ?? 'Unknown'
        }
      }

      updateLog.error('Update check failed', { error })
      const publicMessage = this.reportUpdateError('check', error, { channel: targetChannel })
      this.reportUpdateTelemetry('check_error', {
        channel: targetChannel,
        source: this.settings.source?.name ?? 'Unknown',
        itemKind: checkKind
      })

      const errorResult = {
        hasUpdate: false,
        error: publicMessage,
        source: 'Unknown'
      }

      return errorResult
    }
  }

  /**
   * Notify renderer process about available update
   * @param result - Update check result
   */
  private notifyRendererAboutUpdate(
    result: UpdateCheckResult,
    channel: AppPreviewChannel,
    snapshot: UpdateLifecycleSnapshot
  ): void {
    if (!this.initContext) {
      updateLog.warn('Context not initialized, cannot notify renderer')
      return
    }

    if (!result.release) {
      return
    }

    this.transport?.broadcast(UpdateEvents.available, {
      hasUpdate: true,
      release: result.release,
      source: result.source,
      channel,
      snapshot
    })

    // Emit event for other modules
    if (this.initContext?.events && result.release) {
      this.initContext.events.emit(
        TalexEvents.UPDATE_AVAILABLE,
        new UpdateAvailableEvent(result.release.tag_name, channel)
      )
    }
  }

  /**
   * Determine whether a scheduled check is allowed to hit the network.
   */
  private shouldPerformCheck(force: boolean): boolean {
    if (force) return true
    if (!this.settings.enabled) return false

    const interval = this.getFrequencyIntervalMs(this.settings.frequency)
    if (interval === null) {
      return false
    }

    if (!this.settings.lastCheckedAt) {
      return true
    }

    return Date.now() - this.settings.lastCheckedAt >= interval
  }

  /**
   * Persist the timestamp of the last attempt.
   */
  private recordCheckTimestamp(): void {
    this.settings.lastCheckedAt = Date.now()
    this.saveSettings()
  }

  private reportUpdateTelemetry(
    action: string,
    options: {
      channel?: AppPreviewChannel
      source?: string
      tag?: string | null
      taskId?: string | null
      itemKind?: 'manual' | 'auto'
    }
  ): void {
    try {
      const sentryService = getSentryService()
      if (!sentryService.isTelemetryEnabled()) {
        return
      }

      const [stage, ...rest] = action.split('_')
      const result = rest.length ? rest.join('_') : undefined

      sentryService.queueNexusTelemetry({
        eventType: 'feature_use',
        metadata: {
          action,
          stage: stage || undefined,
          result,
          sourceType: 'update',
          sourceId: options.channel,
          sourceName: options.source,
          sourceVersion: options.tag ?? undefined,
          itemKind: options.itemKind,
          featureId: options.taskId ?? undefined
        }
      })
    } catch {
      // ignore telemetry errors
    }
  }

  private reportUpdateMessage(
    severity: 'info' | 'warn' | 'error',
    title: string,
    message: string,
    meta?: Record<string, unknown>
  ): void {
    this.messageStore.add({
      source: 'update',
      severity,
      title,
      message,
      meta
    })
  }
  private resolveSafeUpdateErrorMessage(action: string, error: unknown): string {
    if (error instanceof UpdateLifecycleConflictError) {
      return 'Update lifecycle conflict. Please retry or check for updates.'
    }
    if (error instanceof Error) {
      const msg = error.message.trim()
      if (
        msg.length > 0 &&
        msg.length <= 120 &&
        !/(\/Users\/|\/home\/|[a-zA-Z]:\\|\bselect\b|\binsert\b|\bdelete\b|\bupdate\s+(?:[`"]?\w+[`"]?\.)*[`"]?\w+[`"]?\s+set\b)/i.test(
          msg
        )
      ) {
        return msg
      }
    }
    return `Update ${action} failed. Please retry.`
  }

  private reportUpdateError(
    action: string,
    error: unknown,
    meta?: Record<string, unknown>
  ): string {
    const publicMessage = this.resolveSafeUpdateErrorMessage(action, error)
    const report = operationalErrorService.report({
      domain: 'update',
      operation: action,
      error,
      code: 'UPDATE_OPERATION_FAILED',
      publicMessage,
      retryable: action === 'check' || action === 'download',
      userImpact: action === 'install' ? 'blocked' : 'degraded'
    })
    this.reportUpdateMessage('error', `Update ${action} failed`, report.publicMessage, meta)
    return report.publicMessage
  }

  /**
   * Get cached result
   */
  private getCachedResult(channel: AppPreviewChannel): UpdateCheckResult | null {
    const cacheKey = this.getCacheKey(channel)
    const entry = this.cache.get(cacheKey)

    if (!entry) {
      return null
    }

    const now = Date.now()
    if (now - entry.timestamp > entry.ttl) {
      this.cache.delete(cacheKey)
      return null
    }

    if (entry.data.release && !this.isUpdateCandidate(entry.data.release.tag_name)) {
      this.cache.delete(cacheKey)
      return null
    }

    return entry.data
  }

  /**
   * Set cached result
   * @param data - Data to cache
   */
  private setCachedResult(channel: AppPreviewChannel, data: UpdateCheckResult): void {
    const cacheKey = this.getCacheKey(channel)
    const now = Date.now()
    const ttl = this.settings.cacheTTL * 60 * 1000 // Convert minutes to milliseconds

    this.cache.set(cacheKey, {
      data,
      timestamp: now,
      ttl
    })
  }
  private getCacheKey(channel: AppPreviewChannel): string {
    const providerType = this.settings.source?.type ?? UpdateProviderType.GITHUB
    const providerKey =
      this.settings.source?.url ??
      (providerType === UpdateProviderType.OFFICIAL ? NEXUS_BASE_URL : UPDATE_GITHUB_REPO)
    return `releases:${providerType}:${providerKey}:${channel}`
  }

  private async handleUserAction(tag: string, action: UpdateUserAction): Promise<void> {
    if (!this.updateRepository) {
      return
    }

    switch (action) {
      case 'skip': {
        await this.updateRepository.markStatus(tag, UpdateRecordStatus.SKIPPED)
        if (!this.settings.ignoredVersions.includes(tag)) {
          this.settings.ignoredVersions.push(tag)
          this.saveSettings()
        }
        this.updateSystem?.ignoreVersion(tag)
        break
      }
      case 'remind-later':
        await this.updateRepository.markStatus(tag, UpdateRecordStatus.SNOOZED, {
          snoozeUntil: Date.now() + REMIND_LATER_INTERVAL
        })
        break
      case 'update-now':
      default:
        await this.updateRepository.markStatus(tag, UpdateRecordStatus.ACKNOWLEDGED)
        break
    }
  }

  private async persistRelease(
    channel: AppPreviewChannel,
    release: GitHubRelease,
    source: string
  ): Promise<void> {
    if (!this.updateRepository) {
      return
    }
    try {
      await this.updateRepository.saveRelease(release, channel, source)
    } catch (error) {
      updateLog.warn('Failed to persist release record', { error })
    }
  }

  private async buildResultFromRecord(
    record: UpdateRecordRow | null
  ): Promise<UpdateCheckResult | null> {
    if (!record) {
      return null
    }
    const release = this.deserializeRelease(record.payload)
    if (!release) {
      return null
    }

    if (!this.isUpdateCandidate(release.tag_name)) {
      return {
        hasUpdate: false,
        source: record.source
      }
    }

    if (record.status === UpdateRecordStatus.SKIPPED) {
      return {
        hasUpdate: false,
        source: record.source
      }
    }

    if (record.status === UpdateRecordStatus.SNOOZED) {
      if (record.snoozeUntil && record.snoozeUntil > Date.now()) {
        return {
          hasUpdate: false,
          source: record.source
        }
      }
      await this.updateRepository?.markStatus(record.tag, UpdateRecordStatus.PENDING)
    }

    return {
      hasUpdate: true,
      release,
      source: record.source
    }
  }

  private deserializeRelease(payload: string): GitHubRelease | null {
    try {
      return JSON.parse(payload) as GitHubRelease
    } catch (error) {
      updateLog.warn('Failed to parse release payload', { error })
      return null
    }
  }

  private async resolveReleaseForDownload(tag: string): Promise<GitHubRelease> {
    const normalizedTag = tag.trim()
    if (!normalizedTag || !this.updateRepository) {
      throw new Error('Update release is not available')
    }

    const record = await this.updateRepository.getRecordByTag(normalizedTag)
    const release = record ? this.deserializeRelease(record.payload) : null
    if (
      !release ||
      release.tag_name !== normalizedTag ||
      !this.isUpdateCandidate(release.tag_name)
    ) {
      throw new Error('Update release is stale or unavailable')
    }
    return release
  }

  /**
   * Resolve the interval for a given frequency preset.
   */
  private getFrequencyIntervalMs(frequency: UpdateFrequency): number | null {
    switch (frequency) {
      case 'everyday':
        return HALF_DAY_IN_MS
      case '1day':
        return DAY_IN_MS
      case '3day':
        return 3 * DAY_IN_MS
      case '7day':
        return 7 * DAY_IN_MS
      case '1month':
        return 30 * DAY_IN_MS
      case 'never':
        return null
      default:
        return HALF_DAY_IN_MS
    }
  }

  /**
   * Normalize channel text to the enum.
   */
  private parseChannelLabel(label?: string): AppPreviewChannel {
    return resolveUpdateChannelLabel(label)
  }

  private isUpdateCandidate(
    version: string,
    targetChannel: AppPreviewChannel = this.getEffectiveChannel()
  ): boolean {
    const trimmed = version.trim()
    if (!trimmed) {
      return false
    }
    const parsed = parseComparableUpdateVersion(trimmed)
    if (parsed.channel !== targetChannel) {
      return false
    }
    return compareUpdateVersions(parsed.raw, this.currentVersion) === 1
  }

  private isVersionIgnored(tag: string): boolean {
    const normalizedTag = tag.trim().replace(/^v/i, '').toLowerCase()
    if (!normalizedTag) {
      return false
    }
    return this.settings.ignoredVersions.some(
      (entry) => entry.trim().replace(/^v/i, '').toLowerCase() === normalizedTag
    )
  }

  /**
   * Get current version from package.json or environment variable
   * Uses version-util for consistent version reading across the app
   */
  private getCurrentVersion(): string {
    return getAppVersionSafe()
  }

  /**
   * Get current channel from version
   */
  private getCurrentChannel(): AppPreviewChannel {
    const version = this.getCurrentVersion()
    const { channelLabel } = splitUpdateTag(version)
    return this.parseChannelLabel(channelLabel)
  }

  private normalizeStoredChannel(channel: unknown): AppPreviewChannel | undefined {
    return normalizeStoredUpdateChannel(channel)
  }

  private enforceChannelPreference(preferred?: unknown): AppPreviewChannel {
    const normalizedPreferred = this.normalizeStoredChannel(preferred)
    const currentChannel = normalizeSupportedUpdateChannel(this.currentChannel)
    if (!normalizedPreferred) {
      return currentChannel
    }
    return normalizedPreferred
  }

  private getEffectiveChannel(): AppPreviewChannel {
    return this.enforceChannelPreference(this.settings.updateChannel)
  }

  private normalizeFrequency(value?: string): UpdateFrequency {
    switch (value) {
      case 'everyday':
      case '1day':
      case '3day':
      case '7day':
      case '1month':
      case 'never':
        return value
      case 'daily':
        return '1day'
      case 'weekly':
        return '7day'
      case 'monthly':
        return '1month'
      case 'startup':
        return 'everyday'
      default:
        return 'everyday'
    }
  }

  /**
   * Get default update settings
   */
  private getDefaultSettings(): UpdateSettings {
    return {
      enabled: true,
      frequency: 'everyday',
      source: {
        type: UpdateProviderType.OFFICIAL,
        name: 'Nexus Releases',
        url: NEXUS_BASE_URL,
        enabled: true,
        priority: 1
      },
      updateChannel: this.enforceChannelPreference(this.currentChannel),
      ignoredVersions: [],
      customSources: [],
      autoDownload: true,
      installOnNormalQuit: true,
      rendererOverrideEnabled: false,
      cacheEnabled: true,
      cacheTTL: 30, // 30 minutes cache TTL
      rateLimitEnabled: true,
      maxRetries: 3,
      retryDelay: 2000, // 2 seconds base retry delay
      lastCheckedAt: null
    }
  }

  /**
   * Save settings to file
   */
  private saveSettings(): void {
    if (!this.initContext) {
      updateLog.warn('Context not initialized, cannot save settings')
      return
    }
    if (this.settingsSaveTimer) {
      clearTimeout(this.settingsSaveTimer)
    }
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null
      void this.flushSettingsToDisk()
    }, 300)
  }

  private async flushSettingsToDisk(): Promise<void> {
    if (!this.initContext) {
      return
    }
    try {
      const configDir = path.join(this.initContext.app.rootPath, 'config')
      const settingsFile = path.join(configDir, 'update-settings.json')
      await fs.promises.mkdir(configDir, { recursive: true })
      const tempFile = `${settingsFile}.${process.pid}.${randomUUID()}.tmp`
      try {
        await fs.promises.writeFile(tempFile, JSON.stringify(this.settings, null, 2), 'utf8')
        await fs.promises.rename(tempFile, settingsFile)
      } catch (writeError) {
        await fs.promises.rm(tempFile, { force: true }).catch(() => undefined)
        throw writeError
      }
      updateLog.success(`Settings saved to: ${settingsFile}`)
    } catch (error) {
      updateLog.error('Failed to save settings', { error })
    }
  }

  private async loadReleaseCache(): Promise<void> {
    if (this.initContext) {
      await this.releaseFetchService.load(this.initContext.app.rootPath)
    }
  }

  private scheduleReleaseCacheLoad(): void {
    if (this.releaseCacheLoadPromise) return
    const startedAt = performance.now()
    this.releaseCacheLoadPromise = this.loadReleaseCache().finally(() => {
      updateLog.debug('Update release cache load finished', {
        meta: { durationMs: Math.round(performance.now() - startedAt) }
      })
    })
  }

  private async waitForReleaseCacheLoad(): Promise<void> {
    this.scheduleReleaseCacheLoad()
    if (!this.releaseCacheLoadPromise) return
    try {
      await this.releaseCacheLoadPromise
    } catch {
      // loadReleaseCache logs failures internally.
    }
  }

  private scheduleReleaseCacheSave(): void {
    if (this.releaseCacheSaveTimer) {
      clearTimeout(this.releaseCacheSaveTimer)
    }
    this.releaseCacheSaveTimer = setTimeout(() => {
      this.releaseCacheSaveTimer = null
      void this.flushReleaseCacheToDisk()
    }, 300)
  }

  private async flushReleaseCacheToDisk(): Promise<void> {
    if (this.initContext) {
      await this.releaseFetchService.flush(this.initContext.app.rootPath)
    }
  }

  private clearReleaseCache(): void {
    this.releaseFetchService.clear()
    this.scheduleReleaseCacheSave()
  }

  private async getQuickUpdateCheckResult(channel: AppPreviewChannel): Promise<UpdateCheckResult> {
    const cached = this.getCachedResult(channel)
    if (cached) {
      return cached
    }

    if (this.updateRepository) {
      const record = await this.updateRepository.getLatestRecord(channel)
      const persisted = await this.buildResultFromRecord(record)
      if (persisted) {
        return persisted
      }
    }

    return { hasUpdate: false, source: this.settings.source?.name ?? 'Unknown' }
  }

  private queueBackgroundUpdateCheck(): void {
    if (this.checkInFlight) {
      return
    }

    this.checkInFlight = this.checkForUpdates(false)
      .catch((error) => {
        const errorMessage = error instanceof Error ? error.message : String(error)
        updateLog.warn('Background update check failed', { error: errorMessage })
        return {
          hasUpdate: false,
          error: errorMessage,
          source: this.settings.source?.name ?? 'Unknown'
        }
      })
      .finally(() => {
        this.checkInFlight = null
      })
  }

  /**
   * Map UpdateFrequency to check frequency
   */
  private mapFrequencyToCheckFrequency(
    frequency: UpdateFrequency
  ): 'startup' | 'daily' | 'weekly' | 'never' {
    switch (frequency) {
      case 'everyday':
      case '1day':
        return 'daily'
      case '7day':
        return 'weekly'
      case 'never':
        return 'never'
      default:
        return 'startup'
    }
  }

  /**
   * Load settings from file
   */
  private loadSettings(): void {
    if (!this.initContext) {
      updateLog.warn('Context not initialized, using default settings')
      return
    }
    try {
      const configDir = path.join(this.initContext.app.rootPath, 'config')
      const settingsFile = path.join(configDir, 'update-settings.json')
      const defaults = this.getDefaultSettings()

      if (fs.existsSync(settingsFile)) {
        const settingsData = fs.readFileSync(settingsFile, 'utf8')
        const persisted = JSON.parse(settingsData) as Record<string, unknown>
        const normalizedChannel = this.enforceChannelPreference(persisted.updateChannel)
        const installSettingsMigration = resolveUpdateInstallSettingsMigration(
          persisted,
          defaults.installOnNormalQuit
        )

        this.settings = {
          ...defaults,
          ...(persisted as Partial<UpdateSettings>),
          updateChannel: normalizedChannel,
          installOnNormalQuit: installSettingsMigration.installOnNormalQuit
        }
        const runtimeSettings = this.settings as unknown as Record<string, unknown>
        delete runtimeSettings.autoInstallDownloadedUpdates
        delete runtimeSettings.pendingInstallVersion
        this.settings.frequency = this.normalizeFrequency(this.settings.frequency)

        if (typeof this.settings.lastCheckedAt !== 'number') {
          this.settings.lastCheckedAt = defaults.lastCheckedAt
        }
        if (typeof this.settings.autoDownload !== 'boolean') {
          this.settings.autoDownload = defaults.autoDownload
        }
        if (typeof this.settings.rendererOverrideEnabled !== 'boolean') {
          this.settings.rendererOverrideEnabled = defaults.rendererOverrideEnabled
        }

        const shouldSaveSettings =
          persisted.updateChannel !== normalizedChannel || installSettingsMigration.shouldPersist

        if (shouldSaveSettings) {
          this.saveSettings()
        }

        updateLog.info(`Settings loaded from: ${settingsFile}`)
      } else {
        this.settings = defaults
      }
    } catch (error) {
      updateLog.error('Failed to load settings', { error })
      this.settings = this.getDefaultSettings()
    }
  }
}

// Export module instance
export const updateServiceModule = new UpdateServiceModule()
