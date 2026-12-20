import type { ScannedAppInfo } from '../app-types'
import { StorageList } from '@talex-touch/utils'
import { subscribeAppPriorCatalogChanges } from '@talex-touch/utils/search'
import { app as electronApp } from 'electron'
import { appTaskGate } from '../../../../../service/app-task-gate'
import * as mainStorage from '../../../../storage'
import { isAppEntryEnabledExtensionMap } from '../app-index-metadata'
import { getAppPriorContextService, type AppPriorContextService } from './app-prior-context-service'

export interface PriorBridgeAppRow {
  path: string
  extensions: Record<string, string | null>
}

export interface AppPriorProviderBridgeDeps<TRow extends PriorBridgeAppRow> {
  isShuttingDown: () => boolean
  scheduleReload: (reason: string) => void
  invalidateRecommendations: () => void
  mapDbAppToScannedInfo: (row: TRow) => ScannedAppInfo
  priorContext?: AppPriorContextService
}

export interface AppPriorProviderBridge<TRow extends PriorBridgeAppRow> {
  readonly priorContext: AppPriorContextService
  connect: () => void
  scheduleRefresh: (reason: string) => void
  syncInstalledRows: (rows: readonly TRow[]) => void
  dispose: () => void
}

function connectPriorContextRuntime(priorContext: AppPriorContextService): void {
  priorContext.connectSystemSignals({
    getCountryCode: () => {
      try {
        return typeof electronApp?.getLocaleCountryCode === 'function'
          ? electronApp.getLocaleCountryCode()
          : null
      } catch {
        return null
      }
    },
    getSystemLocale: () => {
      try {
        return typeof electronApp?.getSystemLocale === 'function'
          ? electronApp.getSystemLocale()
          : null
      } catch {
        return null
      }
    },
    getLocale: () => {
      try {
        return typeof electronApp?.getLocale === 'function' ? electronApp.getLocale() : null
      } catch {
        return null
      }
    }
  })

  const appSettingKey = (StorageList as unknown as Record<string, string | undefined>).APP_SETTING
  if (!appSettingKey) return
  priorContext.connectAppSettingStore({
    read: () => mainStorage.getMainConfig(appSettingKey as StorageList.APP_SETTING),
    subscribe:
      typeof mainStorage.subscribeMainConfig === 'function'
        ? (listener) =>
            mainStorage.subscribeMainConfig(appSettingKey as StorageList.APP_SETTING, listener)
        : undefined
  })
}

export function createAppPriorProviderBridge<TRow extends PriorBridgeAppRow>(
  deps: AppPriorProviderBridgeDeps<TRow>
): AppPriorProviderBridge<TRow> {
  const priorContext = deps.priorContext ?? getAppPriorContextService()
  let unsubscribeCatalogChanges: (() => void) | null = null

  const scheduleRefresh = (reason: string): void => {
    if (deps.isShuttingDown()) return
    const triggerRefresh = (): void => {
      if (deps.isShuttingDown()) return
      deps.scheduleReload(reason)
      deps.invalidateRecommendations()
    }
    if (appTaskGate.isActive()) {
      void appTaskGate
        .waitForIdle()
        .then(triggerRefresh)
        .catch(() => undefined)
      return
    }
    triggerRefresh()
  }

  return {
    priorContext,
    connect: () => {
      connectPriorContextRuntime(priorContext)
      unsubscribeCatalogChanges?.()
      unsubscribeCatalogChanges = subscribeAppPriorCatalogChanges(() => {
        scheduleRefresh('prior-catalog-upgrade')
      })
    },
    scheduleRefresh,
    syncInstalledRows: (rows) => {
      const matchInputs = rows
        .filter((row) => isAppEntryEnabledExtensionMap(row.extensions))
        .map((row) => {
          const info = deps.mapDbAppToScannedInfo(row)
          return {
            name: info.name,
            displayName: info.displayName,
            fileName: info.fileName,
            alternateNames: info.alternateNames,
            bundleId: info.bundleId || row.extensions.bundleId || undefined,
            uniqueId: info.uniqueId,
            stableId: info.stableId,
            appIdentity: row.extensions.appIdentity || undefined,
            path: row.path,
            launchTarget: info.launchTarget || row.path,
            displayPath: info.displayPath
          }
        })
      priorContext.updateInstalledAppsSnapshot(matchInputs)
    },
    dispose: () => {
      unsubscribeCatalogChanges?.()
      unsubscribeCatalogChanges = null
    }
  }
}
