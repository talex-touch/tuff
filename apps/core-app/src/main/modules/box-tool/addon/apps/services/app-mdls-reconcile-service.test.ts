import { describe, expect, it, vi } from 'vitest'
import type { DbUtils } from '../../../../../db/utils'
import type { DbAppRecord, DbAppWithExtensions } from './app-execute-authority'
import type { ScannedAppInfo } from '../app-types'
import { APP_INDEX_PERSISTENCE_LABELS } from './app-index-persistence-service'
import {
  AppMdlsReconcileService,
  MDLS_UPDATE_SCAN_POLL_TASK_ID,
  PROD_MDLS_SCAN_MIN_INTERVAL_MS
} from './app-mdls-reconcile-service'

function createDbRow(id: number, name: string): DbAppRecord {
  return {
    id,
    path: `/Applications/${name}.app`,
    name,
    displayName: name,
    extension: '.app',
    size: 0,
    mtime: new Date('2026-01-01T00:00:00.000Z'),
    ctime: new Date('2026-01-01T00:00:00.000Z'),
    lastIndexedAt: new Date('2026-01-01T00:00:00.000Z'),
    isDir: false,
    type: 'app',
    content: null,
    embeddingStatus: 'none'
  }
}

function toScanned(row: DbAppWithExtensions): ScannedAppInfo {
  return {
    name: row.name,
    displayName: row.displayName ?? row.name,
    fileName: row.name,
    path: row.path,
    icon: '',
    bundleId: row.extensions.bundleId ?? '',
    uniqueId: row.extensions.bundleId || row.path,
    stableId: row.extensions.bundleId || row.path,
    launchKind: 'path',
    launchTarget: row.path,
    lastModified: row.mtime
  }
}

describe('AppMdlsReconcileService', () => {
  it('forces a full mdls rescan on locale change, persists metadata updates, and confirms deletions through the grace ledger', async () => {
    const rows = [createDbRow(1, 'Notes'), createDbRow(2, 'RemovedApp')]
    const dbUtils = {
      getFilesByType: vi.fn(async () => rows)
    } as unknown as DbUtils
    const persistAppMetadataUpdates = vi.fn(async () => undefined)
    const deleteAppRecords = vi.fn(async () => 0)
    const setLastScanTime = vi.fn(async () => undefined)
    const setLastMdlsLocale = vi.fn(async () => undefined)
    const processAppsForDeletion = vi.fn(async () => [2])
    const runMdlsUpdateScan = vi.fn(
      async (needing: ScannedAppInfo[], _skipped: ScannedAppInfo[]) => ({
        updatedApps: [
          {
            ...needing[0],
            displayName: '备忘录'
          }
        ],
        updatedCount: 1,
        deletedApps: [needing[1]]
      })
    )

    const service = new AppMdlsReconcileService({
      getDbUtils: () => dbUtils,
      isShuttingDown: () => false,
      isDevelopmentRuntime: () => false,
      waitForMainRendererReady: vi.fn(async () => undefined),
      runReconcile: vi.fn(async () => undefined),
      fetchExtensionsForFiles: async (files) =>
        files.map((file) => ({
          ...file,
          extensions: { bundleId: `com.apple.${file.name.toLowerCase()}` }
        })),
      partitionDbApps: (apps) => ({ scannedApps: apps, managedEntries: [] }),
      mapDbAppToScannedInfo: toScanned,
      resolveDbAppKey: (row) => row.extensions.bundleId || row.path,
      resolveScannedAppKey: (appInfo) => appInfo.bundleId || appInfo.path,
      getLastScanTime: vi.fn(async () => 0),
      setLastScanTime,
      getLastMdlsLocale: vi.fn(async () => 'en-US'),
      setLastMdlsLocale,
      persistAppMetadataUpdates,
      processAppsForDeletion,
      persistence: { deleteAppRecords },
      getPlatform: () => 'darwin',
      getLocale: () => 'zh-CN',
      now: () => 1_750_000_000_000,
      runMdlsUpdateScan,
      log: vi.fn()
    })

    const stats = await service.performUpdateScan()

    // Locale changed en-US -> zh-CN, so ALL apps go to needingMdls with 0 skipped
    expect(runMdlsUpdateScan).toHaveBeenCalledTimes(1)
    expect(runMdlsUpdateScan.mock.calls[0][0]).toHaveLength(2)
    expect(runMdlsUpdateScan.mock.calls[0][1]).toHaveLength(0)
    expect(persistAppMetadataUpdates).toHaveBeenCalledWith(
      'app-provider.mdls-update',
      expect.arrayContaining([
        expect.objectContaining({
          fileId: 1,
          app: expect.objectContaining({ displayName: '备忘录' })
        })
      ])
    )
    expect(processAppsForDeletion).toHaveBeenCalledWith([
      { id: 2, path: '/Applications/RemovedApp.app', uniqueId: 'com.apple.removedapp' }
    ])
    expect(deleteAppRecords).toHaveBeenCalledWith(APP_INDEX_PERSISTENCE_LABELS.mdlsDelete, [2])
    expect(setLastScanTime).toHaveBeenCalledWith(1_750_000_000_000)
    expect(setLastMdlsLocale).toHaveBeenCalledWith('zh-CN')
    expect(stats).toEqual({
      added: 0,
      changed: 1,
      deleted: 1,
      skipped: 0,
      errors: 0
    })
  })

  it('registers the 10-minute maintenance poll on darwin and runs reconcile when interval elapsed', async () => {
    let registeredCallback: (() => Promise<void>) | null = null
    const registerPoll = vi.fn((_id, callback) => {
      registeredCallback = callback as () => Promise<void>
    })
    const unregisterPoll = vi.fn()
    const runReconcile = vi.fn(async () => undefined)
    let nowMs = PROD_MDLS_SCAN_MIN_INTERVAL_MS + 10_000

    const service = new AppMdlsReconcileService({
      getDbUtils: () => null,
      isShuttingDown: () => false,
      isDevelopmentRuntime: () => false,
      waitForMainRendererReady: vi.fn(async () => undefined),
      runReconcile,
      fetchExtensionsForFiles: async () => [],
      partitionDbApps: () => ({ scannedApps: [], managedEntries: [] }),
      mapDbAppToScannedInfo: toScanned,
      resolveDbAppKey: () => '',
      resolveScannedAppKey: () => '',
      getLastScanTime: vi.fn(async () => 1_000),
      setLastScanTime: vi.fn(async () => undefined),
      getLastMdlsLocale: vi.fn(async () => null),
      setLastMdlsLocale: vi.fn(async () => undefined),
      persistAppMetadataUpdates: vi.fn(async () => undefined),
      processAppsForDeletion: vi.fn(async () => []),
      persistence: { deleteAppRecords: vi.fn(async () => 0) },
      getPlatform: () => 'darwin',
      now: () => nowMs,
      registerPoll:
        registerPoll as unknown as typeof import('@talex-touch/utils/common/utils/polling').pollingService.register,
      unregisterPoll,
      log: vi.fn()
    })

    service.scheduleUpdateScan()
    expect(registerPoll).toHaveBeenCalledWith(
      MDLS_UPDATE_SCAN_POLL_TASK_ID,
      expect.any(Function),
      expect.objectContaining({
        interval: 10,
        unit: 'minutes',
        lane: 'maintenance'
      })
    )

    await registeredCallback!()
    expect(runReconcile).toHaveBeenCalledWith('app-provider-scheduled-mdls')

    // Within prod interval -> skipped
    nowMs = 1_000 + 60_000
    await registeredCallback!()
    expect(runReconcile).toHaveBeenCalledTimes(1)

    service.unregister()
    expect(unregisterPoll).toHaveBeenCalledWith(MDLS_UPDATE_SCAN_POLL_TASK_ID)
  })

  it('returns empty stats on non-darwin platforms without touching the database', async () => {
    const getDbUtils = vi.fn(() => null)
    const service = new AppMdlsReconcileService({
      getDbUtils,
      isShuttingDown: () => false,
      isDevelopmentRuntime: () => false,
      waitForMainRendererReady: vi.fn(async () => undefined),
      runReconcile: vi.fn(async () => undefined),
      fetchExtensionsForFiles: async () => [],
      partitionDbApps: () => ({ scannedApps: [], managedEntries: [] }),
      mapDbAppToScannedInfo: toScanned,
      resolveDbAppKey: () => '',
      resolveScannedAppKey: () => '',
      getLastScanTime: vi.fn(async () => null),
      setLastScanTime: vi.fn(async () => undefined),
      getLastMdlsLocale: vi.fn(async () => null),
      setLastMdlsLocale: vi.fn(async () => undefined),
      persistAppMetadataUpdates: vi.fn(async () => undefined),
      processAppsForDeletion: vi.fn(async () => []),
      persistence: { deleteAppRecords: vi.fn(async () => 0) },
      getPlatform: () => 'linux',
      log: vi.fn()
    })

    await expect(service.performUpdateScan()).resolves.toEqual({
      added: 0,
      changed: 0,
      deleted: 0,
      skipped: 0,
      errors: 0
    })
    expect(getDbUtils).not.toHaveBeenCalled()
  })
})
