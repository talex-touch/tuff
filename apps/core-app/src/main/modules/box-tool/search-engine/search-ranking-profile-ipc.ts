import type { AppSetting } from '@talex-touch/utils'
import type { AppSearchRankingSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { CatalogStatus } from '@talex-touch/utils/i18n'
import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'
import type {
  SearchRankingCatalogSource,
  SearchRankingProfileSnapshot,
  SearchRankingProfileUpdateRequest
} from '@talex-touch/utils/transport/events/types/search-ranking'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { AppPriorContextService } from '../addon/apps/services/app-prior-context-service'
import { StorageList } from '@talex-touch/utils'
import { normalizeAppSearchRankingSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import { getActiveAppPriorCatalogRegistry } from '@talex-touch/utils/search'
import { SearchRankingEvents } from '@talex-touch/utils/transport/events'
import * as mainStorage from '../../storage'
import { getAppPriorContextService } from '../addon/apps/services/app-prior-context-service'

export interface SearchRankingCatalogLiveState {
  status: CatalogStatus | null
  pack: AppPriorCatalogPackV1
}

export interface SearchRankingProfileIpcDeps {
  getAppSetting: () => AppSetting | undefined
  saveAppSetting: (next: AppSetting) => void
  priorContextService: Pick<
    AppPriorContextService,
    'getSnapshot' | 'getPreferences' | 'setPreferences'
  >
  getCatalogState: () => SearchRankingCatalogLiveState | Promise<SearchRankingCatalogLiveState>
  onRankingUpdated?: (settings: AppSearchRankingSettings) => void
}

/**
 * Host-only control plane guard for `search:ranking-profile:*` handlers.
 * Rejects plugin-originated IPC calls fail-closed.
 */
export function assertHostOwnedSearchRanking(context: HandlerContext | undefined): void {
  const plugin = context?.plugin
  if (plugin) {
    const label =
      typeof plugin.name === 'string' && plugin.name.trim() ? plugin.name.trim() : 'unknown'
    throw Object.assign(
      new Error(`[SearchRanking] Plugin '${label}' cannot access host ranking profile controls`),
      { code: 'HOST_ONLY_CAPABILITY' as const }
    )
  }
}

function readDefaultAppSetting(): AppSetting | undefined {
  if (typeof mainStorage.isMainStorageReady === 'function' && !mainStorage.isMainStorageReady()) {
    return undefined
  }
  if (typeof mainStorage.getMainConfig !== 'function') {
    return undefined
  }
  return mainStorage.getMainConfig(StorageList.APP_SETTING)
}

function saveDefaultAppSetting(next: AppSetting): void {
  if (typeof mainStorage.isMainStorageReady === 'function' && !mainStorage.isMainStorageReady()) {
    throw new Error('[SearchRanking] App settings storage is not ready')
  }
  if (typeof mainStorage.saveMainConfig !== 'function') {
    throw new Error('[SearchRanking] Main storage saveMainConfig is unavailable')
  }
  mainStorage.saveMainConfig(StorageList.APP_SETTING, next)
}

async function readDefaultCatalogState(): Promise<SearchRankingCatalogLiveState> {
  try {
    // Loaded lazily to keep SearchEngineCore's static module graph decoupled from
    // CatalogModule's auth/network dependencies and to tolerate Tier-2 deferred boot.
    const { catalogModule } = await import('../../catalog')
    const service = catalogModule.getService()
    return {
      status: service.getAppPriorStatus(),
      pack: service.getActiveAppPriorPack()
    }
  } catch {
    return {
      status: null,
      pack: getActiveAppPriorCatalogRegistry().pack
    }
  }
}

function mergePartialRankingSettings(
  current: AppSearchRankingSettings,
  patch: SearchRankingProfileUpdateRequest | null | undefined
): AppSearchRankingSettings {
  const merged: Record<string, unknown> = { ...current }
  if (patch && typeof patch === 'object') {
    for (const key of ['priorEnabled', 'region', 'personas', 'catalogAutoUpdate'] as const) {
      if (patch[key] !== undefined) {
        merged[key] = patch[key]
      }
    }
  }
  return normalizeAppSearchRankingSettings(merged)
}

export async function buildSearchRankingProfileSnapshot(
  deps: SearchRankingProfileIpcDeps
): Promise<SearchRankingProfileSnapshot> {
  const appSetting = deps.getAppSetting()
  const settings = normalizeAppSearchRankingSettings(
    appSetting?.search?.ranking ?? deps.priorContextService.getPreferences()
  )
  const priorSnapshot = deps.priorContextService.getSnapshot()
  const catalogState = await deps.getCatalogState()
  const activePack = catalogState.pack
  const catalogSource: SearchRankingCatalogSource =
    catalogState.status?.active?.source === 'remote' ? 'remote' : 'builtin'

  return {
    settings,
    detectedRegion: priorSnapshot.detectedRegion,
    effectiveRegionMix: { ...priorSnapshot.context.regions },
    detectedPersonas: [...priorSnapshot.autoPersonaProfile.activePersonas],
    effectivePersonas: { ...priorSnapshot.context.personas },
    catalog: {
      version: activePack.catalogVersion,
      revision: activePack.revision,
      source: catalogSource,
      lastCheckedAt: catalogState.status?.lastCheckedAt ?? null,
      lastReviewedAt: activePack.lastReviewedAt,
      matchedAppCount: priorSnapshot.matchedAppCount,
      totalAppCount: priorSnapshot.totalAppCount
    }
  }
}

export function registerSearchRankingProfileIpcHandlers(
  transport: ITuffTransportMain,
  overrides: Partial<SearchRankingProfileIpcDeps> = {}
): () => void {
  const deps: SearchRankingProfileIpcDeps = {
    getAppSetting: overrides.getAppSetting ?? readDefaultAppSetting,
    saveAppSetting: overrides.saveAppSetting ?? saveDefaultAppSetting,
    priorContextService: overrides.priorContextService ?? getAppPriorContextService(),
    getCatalogState: overrides.getCatalogState ?? readDefaultCatalogState,
    onRankingUpdated: overrides.onRankingUpdated
  }

  const disposers = [
    transport.on(SearchRankingEvents.rankingProfile.get, async (_payload, context) => {
      assertHostOwnedSearchRanking(context)
      return await buildSearchRankingProfileSnapshot(deps)
    }),
    transport.on(SearchRankingEvents.rankingProfile.update, async (payload, context) => {
      assertHostOwnedSearchRanking(context)
      const currentAppSetting = deps.getAppSetting()
      const currentSettings = normalizeAppSearchRankingSettings(
        currentAppSetting?.search?.ranking ?? deps.priorContextService.getPreferences()
      )
      const nextSettings = mergePartialRankingSettings(currentSettings, payload)
      const baseSetting =
        currentAppSetting && typeof currentAppSetting === 'object'
          ? currentAppSetting
          : ({} as AppSetting)
      const nextAppSetting = {
        ...baseSetting,
        search: {
          ...(baseSetting.search && typeof baseSetting.search === 'object'
            ? baseSetting.search
            : {}),
          ranking: nextSettings
        }
      } as AppSetting

      deps.saveAppSetting(nextAppSetting)
      deps.priorContextService.setPreferences(nextSettings)
      deps.onRankingUpdated?.(nextSettings)

      return await buildSearchRankingProfileSnapshot(deps)
    })
  ]

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // Ignore handler cleanup errors during teardown.
      }
    }
  }
}
