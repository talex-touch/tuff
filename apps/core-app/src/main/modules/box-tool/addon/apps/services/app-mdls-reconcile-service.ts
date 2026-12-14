import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { pollingService } from '@talex-touch/utils/common/utils/polling'
import chalk from 'chalk'
import { app } from 'electron'
import type { DbUtils } from '../../../../../db/utils'
import {
  APP_DISPLAY_NAME_QUALITY_EXTENSION_KEY,
  normalizeAppDisplayNameQuality,
  shouldScanMdlsDisplayName
} from '../app-index-metadata'
import { appProviderLog, logApp } from '../app-provider-log'
import { appScanner } from '../app-scanner'
import type { DbAppRecord, DbAppWithExtensions } from './app-execute-authority'
import type { ScannedAppInfo } from '../app-types'
import { LogStyle } from '../app-utils'
import {
  APP_INDEX_PERSISTENCE_LABELS,
  type AppCatalogMetadataUpdate,
  type AppIndexPersistencePort
} from './app-index-persistence-service'
import type { MissingAppCandidate } from './app-index-state-store'

export const MDLS_UPDATE_SCAN_POLL_TASK_ID = 'app_provider_mdls_update_scan'
export const STARTUP_MDLS_DEV_DELAY_MS = 15_000 + 30_000
export const STARTUP_MDLS_SCAN_MIN_INTERVAL_DEV_MS = 6 * 60 * 60 * 1000
export const PROD_MDLS_SCAN_MIN_INTERVAL_MS = 60 * 60 * 1000

export interface AppMdlsSyncStats {
  added: number
  changed: number
  deleted: number
  skipped: number
  errors: number
}

export interface AppMdlsReconcileServiceDeps {
  getDbUtils: () => DbUtils | null
  isShuttingDown: () => boolean
  isDevelopmentRuntime: () => boolean
  waitForMainRendererReady: () => Promise<void>
  runReconcile: (reason: string) => Promise<unknown>
  onScheduledReconcile?: () => Promise<void>
  fetchExtensionsForFiles: (files: DbAppRecord[]) => Promise<DbAppWithExtensions[]>
  partitionDbApps: (apps: DbAppWithExtensions[]) => {
    scannedApps: DbAppWithExtensions[]
    managedEntries: DbAppWithExtensions[]
  }
  mapDbAppToScannedInfo: (app: DbAppWithExtensions) => ScannedAppInfo
  resolveDbAppKey: (app: DbAppWithExtensions) => string
  resolveScannedAppKey: (app: ScannedAppInfo) => string
  getLastScanTime: () => Promise<number | null>
  setLastScanTime: (timestamp: number) => Promise<void>
  getLastMdlsLocale: () => Promise<string | null>
  setLastMdlsLocale: (locale: string) => Promise<void>
  persistAppMetadataUpdates: (
    label: string,
    updates: ReadonlyArray<AppCatalogMetadataUpdate>
  ) => Promise<void>
  processAppsForDeletion: (missingApps: MissingAppCandidate[]) => Promise<number[]>
  persistence: Pick<AppIndexPersistencePort, 'deleteAppRecords'>
  getPlatform?: () => NodeJS.Platform
  getLocale?: () => string
  now?: () => number
  runMdlsUpdateScan?: typeof appScanner.runMdlsUpdateScan
  registerPoll?: typeof pollingService.register
  unregisterPoll?: typeof pollingService.unregister
  log?: typeof logApp
}

function createEmptyStats(): AppMdlsSyncStats {
  return {
    added: 0,
    changed: 0,
    deleted: 0,
    skipped: 0,
    errors: 0
  }
}

/**
 * Coordinates macOS `mdls` display-name refresh scheduling and execution.
 * Detects system locale changes for full rescans, batches metadata corrections through the
 * provider's persistence port, and funnels missing paths through the grace-period deletion ledger.
 */
export class AppMdlsReconcileService {
  private inFlightReconcileTask: Promise<void> | null = null
  private devStartupTimer: NodeJS.Timeout | null = null

  private readonly getPlatform: () => NodeJS.Platform
  private readonly getLocale: () => string
  private readonly now: () => number
  private readonly runMdlsScan: typeof appScanner.runMdlsUpdateScan
  private readonly registerPoll: typeof pollingService.register
  private readonly unregisterPoll: typeof pollingService.unregister
  private readonly log: typeof logApp

  constructor(private readonly deps: AppMdlsReconcileServiceDeps) {
    this.getPlatform = deps.getPlatform ?? (() => process.platform)
    this.getLocale = deps.getLocale ?? (() => app.getLocale())
    this.now = deps.now ?? Date.now
    this.runMdlsScan =
      deps.runMdlsUpdateScan ??
      ((appsNeedingMdls, appsWithDisplayName) =>
        appScanner.runMdlsUpdateScan(appsNeedingMdls, appsWithDisplayName))
    this.registerPoll =
      deps.registerPoll ?? ((id, task, options) => pollingService.register(id, task, options))
    this.unregisterPoll = deps.unregisterPoll ?? ((id) => pollingService.unregister(id))
    this.log = deps.log ?? logApp
  }

  public get inFlightTask(): Promise<void> | null {
    return this.inFlightReconcileTask
  }

  public unregister(): void {
    if (this.devStartupTimer) {
      clearTimeout(this.devStartupTimer)
      this.devStartupTimer = null
    }
    this.unregisterPoll(MDLS_UPDATE_SCAN_POLL_TASK_ID)
  }

  public scheduleUpdateScan(): void {
    if (this.getPlatform() !== 'darwin') {
      this.log('Not on macOS, skipping mdls scan scheduling', LogStyle.info)
      return
    }

    const isDevelopmentRuntime = this.deps.isDevelopmentRuntime()

    if (isDevelopmentRuntime) {
      const delayMs = STARTUP_MDLS_DEV_DELAY_MS
      this.log(
        `Deferring dev mode mdls scan by ${Math.round(delayMs / 1000)}s to avoid startup contention`,
        LogStyle.info
      )
      this.devStartupTimer = setTimeout(() => {
        this.devStartupTimer = null
        void (async () => {
          if (this.deps.isShuttingDown()) return
          const lastScanTimestamp = (await this.deps.getLastScanTime()) || 0
          if (
            lastScanTimestamp &&
            this.now() - lastScanTimestamp < STARTUP_MDLS_SCAN_MIN_INTERVAL_DEV_MS
          ) {
            this.log('Skipping dev mode mdls scan: completed recently', LogStyle.info)
            return
          }

          await this.deps.waitForMainRendererReady()
          await (this.deps.onScheduledReconcile
            ? this.deps.onScheduledReconcile()
            : this.runScheduledReconcile())
          this.log('Dev mode mdls scan complete', LogStyle.success)
        })()
      }, delayMs)
    }

    this.log('Registering mdls update polling service (10 min interval)', LogStyle.info)
    this.registerPoll(
      MDLS_UPDATE_SCAN_POLL_TASK_ID,
      async () => {
        if (this.deps.isShuttingDown()) return
        const lastScanTimestamp = (await this.deps.getLastScanTime()) || 0
        const now = this.now()

        if (!isDevelopmentRuntime && now - lastScanTimestamp > PROD_MDLS_SCAN_MIN_INTERVAL_MS) {
          this.log('Over 1 hour since last scan, starting mdls scan', LogStyle.info)
          await (this.deps.onScheduledReconcile
            ? this.deps.onScheduledReconcile()
            : this.runScheduledReconcile())
        } else if (
          isDevelopmentRuntime &&
          // Gating on "never scanned" instead of an interval made this poll a one-shot: after the
          // first scan it took the else branch forever, leaving the 24h full sync as dev's only
          // way to notice an app the watch chain missed.
          now - lastScanTimestamp > STARTUP_MDLS_SCAN_MIN_INTERVAL_DEV_MS
        ) {
          this.log('Over 6 hours since last scan in dev mode, starting mdls scan', LogStyle.info)
          await this.deps.waitForMainRendererReady()
          await (this.deps.onScheduledReconcile
            ? this.deps.onScheduledReconcile()
            : this.runScheduledReconcile())
        } else {
          appProviderLog.debug(
            `${chalk.cyan(((now - lastScanTimestamp) / (60 * 1000)).toFixed(1))} minutes since last scan, skipping`
          )
        }
      },
      {
        interval: 10,
        unit: 'minutes',
        lane: 'maintenance',
        backpressure: 'latest_wins',
        dedupeKey: MDLS_UPDATE_SCAN_POLL_TASK_ID,
        maxInFlight: 1
      }
    )
  }

  public async runScheduledReconcile(): Promise<void> {
    if (this.deps.isShuttingDown()) return
    if (this.inFlightReconcileTask) {
      await this.inFlightReconcileTask
      return
    }

    const task = this.deps.runReconcile('app-provider-scheduled-mdls').then(() => undefined)
    this.inFlightReconcileTask = task
    try {
      await task
    } finally {
      if (this.inFlightReconcileTask === task) this.inFlightReconcileTask = null
    }
  }

  public async performUpdateScan(): Promise<AppMdlsSyncStats> {
    if (this.getPlatform() !== 'darwin') {
      this.log('Not on macOS, skipping mdls scan', LogStyle.info)
      return createEmptyStats()
    }

    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) {
      this.log('Database not initialized, cannot run mdls scan', LogStyle.error)
      return {
        ...createEmptyStats(),
        skipped: 1,
        errors: 1
      }
    }

    this.log('Starting mdls update scan...', LogStyle.process)

    const t0 = performance.now()
    const allDbApps = await dbUtils.getFilesByType('app')
    const t1 = performance.now()
    if (allDbApps.length === 0) {
      this.log('No apps in DB, skipping mdls scan', LogStyle.info)
      return createEmptyStats()
    }

    await new Promise<void>((resolve) => setImmediate(resolve))

    const dbAppsWithExtensions = await this.deps.fetchExtensionsForFiles(allDbApps)
    const { scannedApps: dbScannedAppsWithExtensions } =
      this.deps.partitionDbApps(dbAppsWithExtensions)
    const t2 = performance.now()

    if (dbScannedAppsWithExtensions.length === 0) {
      this.log('No scanned apps in DB, skipping mdls scan', LogStyle.info)
      return createEmptyStats()
    }

    await new Promise<void>((resolve) => setImmediate(resolve))

    const scannedApps: ScannedAppInfo[] = []
    for (let mi = 0; mi < dbScannedAppsWithExtensions.length; mi++) {
      scannedApps.push(this.deps.mapDbAppToScannedInfo(dbScannedAppsWithExtensions[mi]))
      if ((mi + 1) % 50 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
    const dbAppsByUniqueId = new Map(
      dbScannedAppsWithExtensions.map((dbApp) => [this.deps.resolveDbAppKey(dbApp), dbApp])
    )

    // Detect system locale change — if the user switched language, mdls will
    // return new displayNames so we must force a full re-scan.
    // Also force full scan on first run (lastLocale is null) to ensure correct
    // localized names override any English fallbacks from initial plist parsing.
    const currentLocale = this.getLocale()
    const lastLocale = await this.deps.getLastMdlsLocale()
    const localeChanged = lastLocale !== null && lastLocale !== currentLocale
    const isFirstMdlsScan = lastLocale === null

    let appsNeedingMdls: ScannedAppInfo[]
    let appsWithDisplayName: ScannedAppInfo[]

    if (localeChanged || isFirstMdlsScan) {
      this.log(
        isFirstMdlsScan
          ? `First mdls scan (locale: ${chalk.green(currentLocale)}), scanning all apps`
          : `System locale changed (${chalk.yellow(lastLocale)} → ${chalk.green(currentLocale)}), forcing full mdls rescan`,
        LogStyle.info
      )
      appsNeedingMdls = scannedApps
      appsWithDisplayName = []
    } else {
      appsNeedingMdls = scannedApps.filter(shouldScanMdlsDisplayName)
      appsWithDisplayName = scannedApps.filter((item) => !shouldScanMdlsDisplayName(item))
    }

    this.log(
      `mdls scan: ${chalk.cyan(appsNeedingMdls.length)} apps need mdls, ${chalk.green(appsWithDisplayName.length)} skipped${localeChanged ? ' (locale changed, full rescan)' : ''}`,
      LogStyle.info
    )

    const { updatedApps, updatedCount, deletedApps } = await this.runMdlsScan(
      appsNeedingMdls,
      appsWithDisplayName
    )
    const t3 = performance.now()

    const updatedKeys = new Set(updatedApps.map((item) => this.deps.resolveScannedAppKey(item)))
    const metadataOnlyApps =
      appsNeedingMdls.length > 0 && updatedApps.length < appsNeedingMdls.length
        ? appsNeedingMdls.filter((item) => {
            if (!item.displayName) return false
            return !updatedKeys.has(this.deps.resolveScannedAppKey(item))
          })
        : []
    const mdlsUpdates: AppCatalogMetadataUpdate[] = [...updatedApps, ...metadataOnlyApps].flatMap(
      (item) => {
        const dbApp = dbAppsByUniqueId.get(this.deps.resolveScannedAppKey(item))
        if (!dbApp) return []
        return [
          {
            fileId: dbApp.id,
            app: item,
            existingDisplayName: dbApp.displayName,
            existingDisplayNameQuality: normalizeAppDisplayNameQuality(
              dbApp.extensions[APP_DISPLAY_NAME_QUALITY_EXTENSION_KEY]
            ),
            existingExtensions: dbApp.extensions,
            existingName: dbApp.name
          }
        ]
      }
    )
    if (mdlsUpdates.length > 0) {
      await this.deps.persistAppMetadataUpdates('app-provider.mdls-update', mdlsUpdates)
    }
    const t4 = performance.now()

    let confirmedDeletedCount = 0
    if (deletedApps.length > 0) {
      const deletedDbApps = deletedApps.flatMap((item) => {
        const dbApp = dbAppsByUniqueId.get(this.deps.resolveScannedAppKey(item))
        return dbApp ? [dbApp] : []
      })
      // Same ledger as the full sync: a path the poll could not see has to stay missing across
      // two passes and three minutes before its row goes. Deleting on the first miss removed
      // real apps whenever an external volume was unmounted or a permission check failed
      // during the ten-minute poll.
      const deletedIds = await this.deps.processAppsForDeletion(
        deletedDbApps.map((dbApp) => ({
          id: dbApp.id,
          path: dbApp.path,
          uniqueId: this.deps.resolveDbAppKey(dbApp)
        }))
      )
      confirmedDeletedCount = deletedIds.length
      if (deletedIds.length > 0) {
        this.log(
          `Deleting ${chalk.yellow(deletedIds.length)} missing apps from database`,
          LogStyle.process
        )
        await this.deps.persistence.deleteAppRecords(
          APP_INDEX_PERSISTENCE_LABELS.mdlsDelete,
          deletedIds
        )
        this.log(`Deleted ${chalk.green(deletedIds.length)} missing apps`, LogStyle.success)
      }
    }
    const t5 = performance.now()

    await this.deps.setLastScanTime(this.now())
    await this.deps.setLastMdlsLocale(currentLocale)

    this.log(
      `mdlsUpdateScan timing: dbQuery=${Math.round(t1 - t0)}ms fetchExt=${Math.round(t2 - t1)}ms scan=${Math.round(t3 - t2)}ms(${appsNeedingMdls.length}mdls+${appsWithDisplayName.length}skip) dbUpdate=${Math.round(t4 - t3)}ms(${updatedCount}upd) dbDelete=${Math.round(t5 - t4)}ms(${deletedApps.length}del) total=${Math.round(t5 - t0)}ms`,
      LogStyle.info
    )

    return {
      added: 0,
      changed: updatedCount,
      // Rows actually removed, not paths merely missing this pass (those wait in the ledger).
      deleted: confirmedDeletedCount,
      skipped: appsWithDisplayName.length,
      errors: 0
    }
  }
}
