import process from 'node:process'
import chalk from 'chalk'
import { iconService } from '../../../../../service/icon-service'
import { resolveExistingVersionedAppIconCachePath } from '../app-icon-cache'
import { logApp } from '../app-provider-log'
import { hasAppIconDrift } from '../app-provider-metadata-sync'
import type { ScannedAppInfo } from '../app-types'
import { LogStyle } from '../app-utils'
import type { AppIndexPersistencePort } from './app-index-persistence-service'

export interface AppIconPointerRecord {
  id: number
  path: string
  extensions: Record<string, string | null>
}

export interface HydratedAppIconEntry {
  appInfo: ScannedAppInfo
  icon: string
}

export interface AppIconHydrationServiceDeps {
  isMac: () => boolean
  isWindows?: () => boolean
  hasDbUtils: () => boolean
  isShuttingDown: () => boolean
  persistence: Pick<AppIndexPersistencePort, 'repairIconPointers' | 'persistHydratedIcons'>
  persistHydratedIcons?: (entries: ReadonlyArray<HydratedAppIconEntry>) => Promise<Set<string>>
  recordMissingIconApps: (scannedApps: ScannedAppInfo[]) => Promise<void>
  invalidateRecommendations: () => void
  scheduleCatalogReload: (reason: string) => void
  runExternalAppMutation: <T>(operation: () => Promise<T>) => Promise<T>
  waitForDelay: (delayMs: number) => Promise<void>
  ensureAppIcon?: (sourcePath: string, bundleId?: string) => Promise<string | null>
  resolveCachedIconPath?: (appPath: string, bundleId: string) => string | null
  log?: typeof logApp
}

/**
 * Owns versioned app-icon cache repair and background icon hydration so `AppProvider` stays
 * focused on orchestration. All database mutations go through `AppIndexPersistencePort` so
 * single-writer serialization is preserved.
 */
export class AppIconHydrationService {
  private readonly pendingPaths = new Set<string>()
  private readonly isWindows: () => boolean
  private readonly ensureAppIcon: (sourcePath: string, bundleId?: string) => Promise<string | null>
  private readonly resolveCachedIconPath: (appPath: string, bundleId: string) => string | null
  private readonly log: typeof logApp

  constructor(private readonly deps: AppIconHydrationServiceDeps) {
    this.isWindows = deps.isWindows ?? (() => process.platform === 'win32')
    this.ensureAppIcon =
      deps.ensureAppIcon ??
      ((sourcePath, bundleId) => iconService.ensureAppIcon(sourcePath, bundleId ?? ''))
    this.resolveCachedIconPath =
      deps.resolveCachedIconPath ??
      ((appPath, bundleId) => resolveExistingVersionedAppIconCachePath(appPath, bundleId))
    this.log = deps.log ?? logApp
  }

  public get pending(): ReadonlySet<string> {
    return this.pendingPaths
  }

  public async repairPersistedIconPointers(apps: AppIconPointerRecord[]): Promise<void> {
    if ((!this.deps.isMac() && !this.isWindows()) || !this.deps.hasDbUtils() || apps.length === 0) {
      return
    }

    const iconUpserts: Array<{ fileId: number; key: string; value: string }> = []
    const staleIconFileIds: number[] = []
    for (const dbApp of apps) {
      const persistedIcon = dbApp.extensions.icon?.trim() || ''
      const cachedIcon = this.resolveCachedIconPath(dbApp.path, dbApp.extensions.bundleId || '')

      if (cachedIcon) {
        if (persistedIcon !== cachedIcon) {
          iconUpserts.push({ fileId: dbApp.id, key: 'icon', value: cachedIcon })
          dbApp.extensions.icon = cachedIcon
        }
      } else if (hasAppIconDrift(persistedIcon, undefined)) {
        staleIconFileIds.push(dbApp.id)
        dbApp.extensions.icon = null
      }
    }

    if (iconUpserts.length === 0 && staleIconFileIds.length === 0) return

    await this.deps.persistence.repairIconPointers({
      upserts: iconUpserts,
      staleIconFileIds
    })

    this.log(
      `Repaired ${chalk.green(iconUpserts.length)} cached and cleared ${chalk.yellow(staleIconFileIds.length)} stale app icon pointers`,
      LogStyle.success
    )
    // Icon pointers change the row without an index delta, so the catalog would not hear of it.
    this.deps.scheduleCatalogReload('icon-pointers')
  }

  public scheduleHydration(scannedApps: ScannedAppInfo[]): void {
    const isMac = this.deps.isMac()
    if (!isMac && !this.isWindows()) {
      void this.deps.recordMissingIconApps(scannedApps).catch((error) => {
        this.log('Failed to record missing app icons', LogStyle.warning, {
          error: error instanceof Error ? error.message : String(error)
        })
      })
      return
    }

    const candidates = scannedApps.filter(
      (appInfo) =>
        !appInfo.icon &&
        (isMac || Boolean(appInfo.iconSourcePath)) &&
        !this.pendingPaths.has(appInfo.path)
    )
    if (candidates.length === 0) {
      void this.deps.recordMissingIconApps(scannedApps).catch((error) => {
        this.log('Failed to record missing app icons', LogStyle.warning, {
          error: error instanceof Error ? error.message : String(error)
        })
      })
      return
    }

    for (const appInfo of candidates) {
      this.pendingPaths.add(appInfo.path)
    }

    const persistHydrated =
      this.deps.persistHydratedIcons ??
      ((entries: ReadonlyArray<HydratedAppIconEntry>) =>
        this.deps.persistence.persistHydratedIcons(entries))

    const task = this.deps
      .runExternalAppMutation(async () => {
        const hydratedEntries: HydratedAppIconEntry[] = []

        for (const appInfo of candidates) {
          if (this.deps.isShuttingDown()) break

          try {
            const icon = await this.ensureAppIcon(
              appInfo.iconSourcePath ?? appInfo.path,
              appInfo.bundleId
            )
            if (!icon) continue

            appInfo.icon = icon
            hydratedEntries.push({ appInfo, icon })
          } catch (error) {
            this.log(
              `Failed to hydrate app icon for ${chalk.yellow(appInfo.path)}`,
              LogStyle.warning,
              {
                error: error instanceof Error ? error.message : String(error)
              }
            )
          }
        }

        let pendingPersistence = hydratedEntries
        let lastPersistenceError: unknown
        const maxAttempts = 3
        for (
          let attempt = 1;
          attempt <= maxAttempts && pendingPersistence.length > 0;
          attempt += 1
        ) {
          if (this.deps.isShuttingDown()) break

          try {
            const persistedPaths = await persistHydrated(pendingPersistence)
            pendingPersistence = pendingPersistence.filter(
              ({ appInfo }) => !persistedPaths.has(appInfo.path)
            )
            lastPersistenceError = undefined
          } catch (error) {
            lastPersistenceError = error
          }

          if (pendingPersistence.length > 0 && attempt < maxAttempts) {
            await this.deps.waitForDelay(500 * 2 ** (attempt - 1))
          }
        }

        if (!this.deps.isShuttingDown() && pendingPersistence.length > 0) {
          this.log(
            `Deferred persistence for ${chalk.yellow(pendingPersistence.length)} hydrated app icons`,
            LogStyle.warning,
            lastPersistenceError
              ? {
                  error:
                    lastPersistenceError instanceof Error
                      ? lastPersistenceError.message
                      : String(lastPersistenceError)
                }
              : undefined
          )
        }

        if (!this.deps.isShuttingDown()) {
          await this.deps.recordMissingIconApps(scannedApps)
          if (hydratedEntries.length > 0) {
            // The icon cache is already readable even if pointer persistence is retried. Notify the
            // open empty-query grid once, without manufacturing an IndexedSource/FTS mutation.
            this.deps.invalidateRecommendations()
            this.log(
              `Hydrated ${chalk.green(hydratedEntries.length)} app icons in background`,
              LogStyle.success
            )
          }
        }
      })
      .finally(() => {
        for (const appInfo of candidates) {
          this.pendingPaths.delete(appInfo.path)
        }
      })

    void task.catch((error) => {
      if (this.deps.isShuttingDown()) return
      this.log('Background app icon hydration failed', LogStyle.warning, {
        error: error instanceof Error ? error.message : String(error)
      })
    })
  }
}
