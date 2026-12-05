import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { withOSAdapterResult } from '@talex-touch/utils/electron'
import {
  IndexedSourceGroupedEvidenceService,
  IndexedSourceRootEvidenceService,
  type IndexedSourceEvidence,
  type IndexedSourceHealth,
  type IndexedSourceRoot
} from '@talex-touch/utils/search'
import chalk from 'chalk'
import type { DbUtils } from '../../../../../db/utils'
import { mapWindowsSourceResultsToGroupedEvidence } from '../../../../platform/windows-powershell'
import type { SearchIndexService } from '../../../search-engine/search-index-service'
import {
  APP_DISPLAY_NAME_SOURCE_EXTENSION_KEY,
  APP_DISPLAY_PATH_EXTENSION_KEY,
  APP_ENTRY_SOURCE_EXTENSION_KEY,
  APP_ENTRY_SOURCE_MANUAL,
  APP_IDENTITY_KIND_EXTENSION_KEY,
  APP_LAUNCH_KIND_EXTENSION_KEY,
  APP_LAUNCH_TARGET_EXTENSION_KEY
} from '../app-index-metadata'
import { appScanner, type AppScannerSourceScanResult } from '../app-scanner'
import { APP_SEMANTIC_ALIAS_CATALOG_VERSION } from '../app-semantic-catalog'
import {
  APP_TOOL_SOURCE_CATALOG_VERSION,
  getAppToolSourceCatalogSummary
} from '../app-tool-source-catalog'
import { LogStyle } from '../app-utils'
import type { DbAppRecord } from './app-index-persistence-service'

export type DbAppWithExtensions = DbAppRecord & { extensions: Record<string, string | null> }

export type AppSourceEvidenceKey =
  | 'watch-roots'
  | 'manual'
  | 'windows-start-menu'
  | 'windows-uwp'
  | 'windows-registry'
  | 'windows-app-paths'
  | 'windows-steam'
  | 'macos-mdfind'
  | 'macos-mdls'
  | 'linux-desktop'
  | 'unknown'

export interface AppSearchIndexHealth {
  appCount: number
  indexedItemCount: number | null
  healthy: boolean | null
  unindexedOnDisk?: number
}

const APP_SOURCE_EVIDENCE_LABELS: Record<AppSourceEvidenceKey, string> = {
  'watch-roots': 'Watch roots',
  manual: 'Manual app entries',
  'windows-start-menu': 'Windows Start Menu shortcuts',
  'windows-uwp': 'Windows UWP apps',
  'windows-registry': 'Windows uninstall registry',
  'windows-app-paths': 'Windows App Paths registry',
  'windows-steam': 'Steam apps',
  'macos-mdfind': 'macOS mdfind applications',
  'macos-mdls': 'macOS mdls metadata repair',
  'linux-desktop': 'Linux desktop entries',
  unknown: 'Unclassified app records'
}

// The watch-root cardinality probe (F4) only ever runs on macOS, so it states the normalization
// platform instead of reading the running one: the two unicode forms it has to reconcile are an
// Apple filesystem artefact, and on a byte-exact filesystem they would be two different bundles.
const WATCH_ROOT_PROBE_PLATFORM = 'darwin'

const appGroupedEvidenceService = new IndexedSourceGroupedEvidenceService()
const appRootEvidenceService = new IndexedSourceRootEvidenceService()

export interface AppIndexEvidenceServiceOptions {
  providerId: string
  isMac: boolean
  getDbUtils: () => DbUtils | null
  getSearchIndex: () => SearchIndexService | null
  getMaintenanceSearchIndex: () => SearchIndexService | null
  getStartupAbortSignal: () => AbortSignal
  getWatchPaths?: () => string[]
  getAppsBySource?: () => Promise<AppScannerSourceScanResult[] | null>
  resolveWatchDepthForPath: (watchPath: string) => IndexedSourceRoot['watchDepth']
  fetchExtensionsForFiles: (apps: DbAppRecord[]) => Promise<DbAppWithExtensions[]>
  logApp: (
    message: string,
    style?: (message: string) => string,
    meta?: Record<string, unknown>
  ) => void
  getLastFullSyncTime: () => number | null
  isFullSyncRegistered: () => boolean
}

/**
 * Owns app-index health verification, macOS watch-root cardinality checks,
 * and source-level diagnostic evidence assembly.
 */
export class AppIndexEvidenceService {
  constructor(private readonly options: AppIndexEvidenceServiceOptions) {}

  public async getAppSearchIndexHealth(options?: {
    probeFilesystem?: boolean
  }): Promise<AppSearchIndexHealth> {
    const dbUtils = this.options.getDbUtils()
    const searchIndex =
      options?.probeFilesystem === true
        ? this.options.getMaintenanceSearchIndex()
        : this.options.getSearchIndex()
    if (!dbUtils || !searchIndex) {
      return { appCount: 0, indexedItemCount: null, healthy: null }
    }

    // Routing/diagnostics stay meta-backed on the interactive reader. Startup decisions count
    // only FTS rows a meta locator verifies (never more than the exact count, so never a missed
    // backfill) on the existing maintenance reader, away from the fast search queue.
    const countIndexedItems = (
      options?.probeFilesystem === true
        ? searchIndex.countByProviderViaLocators(
            this.options.providerId,
            this.options.getStartupAbortSignal()
          )
        : searchIndex.countByProviderViaMeta(this.options.providerId)
    ).catch((error) => {
      this.options.logApp('Failed to count app search index rows', LogStyle.warning, {
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    })
    const [apps, indexedItemCount] = await Promise.all([
      dbUtils.getFilesByType('app'),
      countIndexedItems
    ])

    const countsHealthy = indexedItemCount === null ? null : apps.length > 0 && indexedItemCount > 0
    if (!countsHealthy || options?.probeFilesystem !== true) {
      return { appCount: apps.length, indexedItemCount, healthy: countsHealthy }
    }

    const unindexedOnDisk = await this.countUnindexedWatchRootApps(apps)
    if (unindexedOnDisk > 0) {
      this.options.logApp(
        `Watch roots hold ${chalk.yellow(unindexedOnDisk)} app(s) missing from the index`,
        LogStyle.warning
      )
    }

    return {
      appCount: apps.length,
      indexedItemCount,
      healthy: unindexedOnDisk === 0,
      unindexedOnDisk
    }
  }

  /**
   * Counts `.app` bundles sitting directly in a watch root that have no row yet. Cardinality only:
   * no stat of the bundle contents, no plist read, no mdls.
   */
  public async countUnindexedWatchRootApps(appRows: DbAppRecord[]): Promise<number> {
    if (!this.options.isMac) return 0

    const indexedPaths = new Set(
      appRows.map((row) => normalizeFsPath(path.resolve(row.path), WATCH_ROOT_PROBE_PLATFORM))
    )
    let unindexed = 0
    const watchPaths = this.options.getWatchPaths?.() ?? appScanner.getWatchPaths()

    for (const watchPath of watchPaths) {
      if (!watchPath) continue
      let entries: string[]
      try {
        entries = await fs.readdir(watchPath)
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.endsWith('.app')) continue
        const entryPath = path.resolve(watchPath, entry)
        if (indexedPaths.has(normalizeFsPath(entryPath, WATCH_ROOT_PROBE_PLATFORM))) continue
        if (!(await this.hasBundleManifest(entryPath))) continue
        unindexed += 1
      }
    }

    return unindexed
  }

  private async hasBundleManifest(bundlePath: string): Promise<boolean> {
    try {
      await fs.access(path.join(bundlePath, 'Contents', 'Info.plist'))
      return true
    } catch {
      return false
    }
  }

  public buildIndexedSourceHealth(
    health: AppSearchIndexHealth,
    isWarming: boolean
  ): IndexedSourceHealth {
    return {
      status: health.healthy ? 'ready' : isWarming ? 'warming' : 'degraded',
      permissionState: 'not-required',
      itemCount: health.appCount,
      watchState: 'active',
      reconcileState: this.options.isFullSyncRegistered() ? 'scheduled' : 'idle',
      reason: health.healthy
        ? undefined
        : `App index rows=${health.appCount}, searchIndexRows=${health.indexedItemCount ?? 'unknown'}`,
      lastIndexedAt: this.options.getLastFullSyncTime() ?? undefined
    }
  }

  public getIndexedSourceRoots(): IndexedSourceRoot[] {
    const watchPaths = this.options.getWatchPaths?.() ?? appScanner.getWatchPaths()
    return watchPaths.map((watchPath) => ({
      sourceId: this.options.providerId,
      path: watchPath,
      permissionState: 'not-required',
      watchDepth: this.options.resolveWatchDepthForPath(watchPath)
    }))
  }

  public async getIndexedSourceEvidence(): Promise<IndexedSourceEvidence[]> {
    const watchRoots = this.getIndexedSourceRoots()
    const evidence: IndexedSourceEvidence[] = [
      appRootEvidenceService.build({
        id: 'app-provider:watch-roots',
        label: APP_SOURCE_EVIDENCE_LABELS['watch-roots'],
        roots: watchRoots.map((root) => root.path),
        emptyReason: 'app-watch-roots-empty'
      })
    ]

    const appEvidence = await this.getIndexedAppRecordEvidence()
    return [...evidence, this.getIndexedToolSourceEvidence(), ...appEvidence]
  }

  public async getIndexedAppRecordEvidence(
    platform: NodeJS.Platform = process.platform
  ): Promise<IndexedSourceEvidence[]> {
    const scannerEvidence = await this.getScannerAppSourceEvidence(platform)
    if (scannerEvidence) {
      return scannerEvidence
    }

    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) {
      return [
        this.buildAppSourceEvidence(
          'unknown',
          0,
          {
            status: 'degraded',
            reason: 'app-db-unavailable'
          },
          platform
        )
      ]
    }

    const apps = await dbUtils.getFilesByType('app')
    const appsWithExtensions = await this.options.fetchExtensionsForFiles(apps)
    const counts = new Map<AppSourceEvidenceKey, number>()

    for (const app of appsWithExtensions) {
      const key = this.resolveAppSourceEvidenceKey(app)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }

    return this.getPlatformEvidenceKeys(platform)
      .filter((key) => key === 'manual' || key === 'macos-mdls' || (counts.get(key) ?? 0) > 0)
      .map((key) =>
        this.buildAppSourceEvidence(
          key,
          counts.get(key) ?? 0,
          {
            status:
              key === 'macos-mdls' ? 'ready' : (counts.get(key) ?? 0) > 0 ? 'ready' : 'degraded',
            reason:
              key === 'manual' && (counts.get(key) ?? 0) === 0
                ? 'manual-app-entries-empty'
                : undefined
          },
          platform
        )
      )
  }

  private async getScannerAppSourceEvidence(
    platform: NodeJS.Platform = process.platform
  ): Promise<IndexedSourceEvidence[] | null> {
    if (platform !== 'win32') return null

    try {
      const results = await (this.options.getAppsBySource?.() ?? appScanner.getAppsBySource())
      if (!results) return null

      return this.buildWindowsScannerEvidence(results, platform)
    } catch (error) {
      return [
        this.buildAppSourceEvidence(
          'unknown',
          0,
          {
            status: 'degraded',
            reason: `windows-scanner-source-evidence-failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
            metadata: {
              evidenceSource: 'scanner'
            }
          },
          platform
        )
      ]
    }
  }

  public getIndexedToolSourceEvidence(): IndexedSourceEvidence {
    const summary = getAppToolSourceCatalogSummary()
    return {
      id: 'app-provider:tool-sources',
      label: 'Tool source aliases',
      status: summary.length > 0 ? 'ready' : 'degraded',
      itemCount: summary.reduce((total, source) => total + source.appCount, 0),
      lastCheckedAt: Date.now(),
      reason: summary.length > 0 ? undefined : 'app-tool-source-catalog-empty',
      metadata: {
        catalogVersion: APP_TOOL_SOURCE_CATALOG_VERSION,
        semanticAliasCatalogVersion: APP_SEMANTIC_ALIAS_CATALOG_VERSION,
        sources: summary.map((source) => ({
          id: source.sourceId,
          label: source.label,
          appCount: source.appCount,
          aliasCount: source.aliasCount
        }))
      }
    }
  }

  public buildWindowsScannerEvidence(
    results: AppScannerSourceScanResult[],
    platform: NodeJS.Platform = process.platform
  ): IndexedSourceEvidence[] {
    return appGroupedEvidenceService.build({
      sourceId: this.options.providerId,
      keys: this.getPlatformEvidenceKeys(platform).filter((key) => key !== 'unknown'),
      labels: APP_SOURCE_EVIDENCE_LABELS,
      results: mapWindowsSourceResultsToGroupedEvidence(results),
      metadata: {
        platform
      },
      resultMetadata: {
        evidenceSource: 'scanner'
      },
      emptyReason: (key) => `${key}-empty`,
      overrides: {
        manual: {
          itemCount: 0,
          status: 'degraded',
          reason: 'manual-app-entries-not-scanned',
          metadata: {
            evidenceSource: 'scanner'
          }
        }
      }
    })
  }

  public buildAppSourceEvidence(
    key: AppSourceEvidenceKey,
    itemCount: number,
    options: {
      status?: IndexedSourceEvidence['status']
      reason?: string
      metadata?: Record<string, unknown>
    } = {},
    platform: NodeJS.Platform = process.platform
  ): IndexedSourceEvidence {
    return {
      id: `app-provider:${key}`,
      label: APP_SOURCE_EVIDENCE_LABELS[key],
      status: options.status ?? (itemCount > 0 ? 'ready' : 'degraded'),
      itemCount,
      lastCheckedAt: Date.now(),
      reason: options.reason,
      metadata: {
        platform,
        ...options.metadata
      }
    }
  }

  public getPlatformEvidenceKeys(
    platform: NodeJS.Platform = process.platform
  ): AppSourceEvidenceKey[] {
    const outcome = withOSAdapterResult<void, AppSourceEvidenceKey[]>({
      platform,
      win32: () => [
        'windows-start-menu',
        'windows-uwp',
        'windows-registry',
        'windows-app-paths',
        'windows-steam',
        'manual',
        'unknown'
      ],
      darwin: () => ['macos-mdfind', 'macos-mdls', 'manual', 'unknown'],
      linux: () => ['linux-desktop', 'manual', 'unknown']
    })
    return outcome.status === 'supported' && outcome.value ? outcome.value : ['manual', 'unknown']
  }

  public resolveAppSourceEvidenceKey(app: DbAppWithExtensions): AppSourceEvidenceKey {
    if (app.extensions[APP_ENTRY_SOURCE_EXTENSION_KEY] === APP_ENTRY_SOURCE_MANUAL) {
      return 'manual'
    }

    const identityKind = app.extensions[APP_IDENTITY_KIND_EXTENSION_KEY]
    const launchKind = app.extensions[APP_LAUNCH_KIND_EXTENSION_KEY]
    const displayNameSource = (
      app.extensions[APP_DISPLAY_NAME_SOURCE_EXTENSION_KEY] ?? ''
    ).toLowerCase()
    const displayPath = (
      app.extensions[APP_DISPLAY_PATH_EXTENSION_KEY] ??
      app.path ??
      ''
    ).toLowerCase()
    const launchTarget = (app.extensions[APP_LAUNCH_TARGET_EXTENSION_KEY] ?? '').toLowerCase()

    if (identityKind === 'windows-uwp' || launchKind === 'uwp') return 'windows-uwp'
    if (launchKind === 'protocol' && launchTarget.startsWith('steam://')) return 'windows-steam'
    if (displayNameSource.includes('app paths')) return 'windows-app-paths'
    if (displayNameSource.includes('registry')) return 'windows-registry'
    if (identityKind === 'windows-shortcut' || displayPath.endsWith('.lnk')) {
      return 'windows-start-menu'
    }
    if (identityKind === 'linux-desktop' || displayPath.endsWith('.desktop')) return 'linux-desktop'
    if (
      identityKind === 'macos-bundle' ||
      identityKind === 'macos-path' ||
      app.path.endsWith('.app')
    ) {
      return 'macos-mdfind'
    }

    return 'unknown'
  }
}
