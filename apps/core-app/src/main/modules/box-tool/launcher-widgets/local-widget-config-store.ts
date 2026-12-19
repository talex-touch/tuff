import type {
  LauncherWidgetFlightLocalConfig,
  LauncherWidgetLocalConfig,
  LauncherWidgetWeatherLocation
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  LauncherWidgetSetLocalConfigRequest,
  LauncherWidgetSetLocalConfigResponse
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import {
  normalizeFlightFeedUrl,
  normalizeFlightNumber,
  normalizeLauncherWidgetLocalConfig,
  normalizeWeatherLocation
} from '@talex-touch/utils/core-box/launcher-widgets'
import { createLogger } from '../../../utils/logger'
import { isMainStorageReady, useMainStorage } from '../../storage'
import { LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY } from '../../storage/main-storage-registry'

export { LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY }

const storeLog = createLogger('LauncherWidgets').child('LocalConfigStore')

export interface LauncherWidgetLocalConfigPersistence {
  isReady: () => boolean
  readRaw: () => unknown
  writeDurable: (next: LauncherWidgetLocalConfig) => Promise<boolean>
}

export interface LauncherWidgetLocalConfigStore {
  read: () => LauncherWidgetLocalConfig
  applyPatch: (
    patch: LauncherWidgetSetLocalConfigRequest
  ) => Promise<LauncherWidgetSetLocalConfigResponse>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cloneLocalConfig(config: LauncherWidgetLocalConfig): LauncherWidgetLocalConfig {
  return {
    weather: config.weather ? { ...config.weather } : null,
    flight: config.flight ? { ...config.flight } : null
  }
}

function createDefaultPersistence(): LauncherWidgetLocalConfigPersistence {
  return {
    isReady: () => isMainStorageReady(),
    readRaw: () => useMainStorage().getConfig(LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY),
    async writeDurable(next: LauncherWidgetLocalConfig): Promise<boolean> {
      const result = await useMainStorage().saveConfigDurable(
        LAUNCHER_WIDGETS_LOCAL_STORAGE_KEY,
        next,
        { force: true }
      )
      return result.success
    }
  }
}

/**
 * Main-process device-local store for privacy-sensitive launcher widget settings
 * (manually selected weather coordinates/city and flight tracker number/feed URL).
 *
 * Security & privacy invariants:
 * - Persisted ONLY under main-only SQLite config key `launcher-widgets-local`.
 * - Strictly excluded from `SYNC_STORAGE_KEYS`, `StorageList`, generic renderer `StorageEvents`,
 *   and application logs (never logs coordinates, city names, flight numbers, or feed URLs).
 */
export class LocalWidgetConfigStore implements LauncherWidgetLocalConfigStore {
  private readonly persistence: LauncherWidgetLocalConfigPersistence

  constructor(persistence?: LauncherWidgetLocalConfigPersistence) {
    this.persistence = persistence ?? createDefaultPersistence()
  }

  read(): LauncherWidgetLocalConfig {
    if (!this.persistence.isReady()) {
      return { weather: null, flight: null }
    }
    try {
      const raw = this.persistence.readRaw()
      return cloneLocalConfig(normalizeLauncherWidgetLocalConfig(raw))
    } catch {
      storeLog.warn('Failed to read device-local launcher widgets config')
      return { weather: null, flight: null }
    }
  }

  async applyPatch(
    patch: LauncherWidgetSetLocalConfigRequest
  ): Promise<LauncherWidgetSetLocalConfigResponse> {
    const current = this.read()

    if (!isPlainRecord(patch)) {
      return {
        ok: false,
        config: current,
        code: 'INVALID_LOCAL_CONFIG',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    if (!this.persistence.isReady()) {
      return {
        ok: false,
        config: current,
        code: 'STORAGE_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    let nextWeather: LauncherWidgetWeatherLocation | null = current.weather ?? null
    if (Object.hasOwn(patch, 'weather') && patch.weather !== undefined) {
      if (patch.weather === null) {
        nextWeather = null
      } else {
        const normalized = normalizeWeatherLocation(patch.weather)
        if (!normalized) {
          return {
            ok: false,
            config: current,
            code: 'INVALID_WEATHER_LOCATION',
            messageKey: 'corebox.widgets.feedback.invalidWeatherLocation'
          }
        }
        nextWeather = normalized
      }
    }

    let nextFlight: LauncherWidgetFlightLocalConfig | null = current.flight ?? null
    if (Object.hasOwn(patch, 'flight') && patch.flight !== undefined) {
      if (patch.flight === null) {
        nextFlight = null
      } else if (!isPlainRecord(patch.flight)) {
        return {
          ok: false,
          config: current,
          code: 'INVALID_FLIGHT_NUMBER',
          messageKey: 'corebox.widgets.feedback.invalidFlightNumber'
        }
      } else {
        const flightNumber = normalizeFlightNumber(patch.flight.flightNumber)
        if (!flightNumber) {
          return {
            ok: false,
            config: current,
            code: 'INVALID_FLIGHT_NUMBER',
            messageKey: 'corebox.widgets.feedback.invalidFlightNumber'
          }
        }
        const feedUrl = normalizeFlightFeedUrl(patch.flight.feedUrl)
        if (feedUrl === null) {
          return {
            ok: false,
            config: current,
            code: 'INVALID_FLIGHT_FEED_URL',
            messageKey: 'corebox.widgets.feedback.invalidFlightFeedUrl'
          }
        }
        nextFlight = {
          flightNumber,
          ...(feedUrl !== undefined ? { feedUrl } : {})
        }
      }
    }

    const nextConfig: LauncherWidgetLocalConfig = {
      weather: nextWeather,
      flight: nextFlight
    }

    try {
      const saved = await this.persistence.writeDurable(nextConfig)
      if (!saved) {
        return {
          ok: false,
          config: current,
          code: 'PERSIST_FAILED',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
      }
    } catch {
      storeLog.warn('Failed to persist device-local launcher widgets config')
      return {
        ok: false,
        config: current,
        code: 'PERSIST_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    return {
      ok: true,
      config: cloneLocalConfig(nextConfig)
    }
  }
}

export function createMainLocalWidgetConfigStore(
  persistence?: LauncherWidgetLocalConfigPersistence
): LocalWidgetConfigStore {
  return new LocalWidgetConfigStore(persistence)
}
