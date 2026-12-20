import type {
  CatalogVoiceProviderCheckResponse,
  CatalogVoiceProviderRollbackRequest,
  CatalogVoiceProviderRollbackResponse,
  CatalogVoiceProviderStatusResponse,
  CatalogVoiceProviderSyncResponse,
  CatalogAppPriorCheckResponse,
  CatalogAppPriorRollbackRequest,
  CatalogAppPriorRollbackResponse,
  CatalogAppPriorStatusResponse,
  CatalogAppPriorSyncResponse,
} from './types/catalog'
import { defineEvent } from '../event/builder'

/** Host-only controls for signed catalog delivery. Payload bytes never cross this boundary. */
export const CatalogEvents = {
  voiceProvider: {
    getStatus: defineEvent('catalog')
      .module('voice-provider')
      .event('status')
      .define<void, CatalogVoiceProviderStatusResponse>(),
    checkUpdates: defineEvent('catalog')
      .module('voice-provider')
      .event('check-updates')
      .define<void, CatalogVoiceProviderCheckResponse>(),
    sync: defineEvent('catalog')
      .module('voice-provider')
      .event('sync')
      .define<void, CatalogVoiceProviderSyncResponse>(),
    rollback: defineEvent('catalog')
      .module('voice-provider')
      .event('rollback')
      .define<CatalogVoiceProviderRollbackRequest, CatalogVoiceProviderRollbackResponse>(),
    /** Main → renderer whenever a sync starts or settles, or a rollback lands. */
    statusChanged: defineEvent('catalog')
      .module('voice-provider')
      .event('status-changed')
      .define<CatalogVoiceProviderStatusResponse, void>(),
  },
  appPrior: {
    status: defineEvent('catalog').module('app-prior').event('status').define<void, CatalogAppPriorStatusResponse>(),
    check: defineEvent('catalog').module('app-prior').event('check').define<void, CatalogAppPriorCheckResponse>(),
    sync: defineEvent('catalog').module('app-prior').event('sync').define<void, CatalogAppPriorSyncResponse>(),
    rollback: defineEvent('catalog').module('app-prior').event('rollback').define<CatalogAppPriorRollbackRequest, CatalogAppPriorRollbackResponse>(),
  },
} as const
