export interface AppIndexSettings {
  hideNoisySystemApps: boolean
  startupBackfillEnabled: boolean
  startupBackfillRetryMax: number
  startupBackfillRetryBaseMs: number
  startupBackfillRetryMaxMs: number
  fullSyncEnabled: boolean
  fullSyncIntervalMs: number
  fullSyncCheckIntervalMs: number
  fullSyncCooldownMs: number
  fullSyncPersistRetry: number
}

export const DEFAULT_APP_INDEX_SETTINGS: AppIndexSettings = {
  hideNoisySystemApps: true,
  startupBackfillEnabled: true,
  startupBackfillRetryMax: 5,
  startupBackfillRetryBaseMs: 5000,
  startupBackfillRetryMaxMs: 5 * 60 * 1000,
  fullSyncEnabled: true,
  fullSyncIntervalMs: 24 * 60 * 60 * 1000,
  fullSyncCheckIntervalMs: 10 * 60 * 1000,
  fullSyncCooldownMs: 60 * 60 * 1000,
  fullSyncPersistRetry: 3
}

export function normalizeAppIndexSettings(
  raw?: Partial<AppIndexSettings> | null
): AppIndexSettings {
  const data = raw && typeof raw === 'object' ? raw : {}
  const clampMs = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return fallback
    }
    return value
  }
  const clampCount = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return fallback
    }
    return Math.floor(value)
  }

  const retryBaseMs = clampMs(
    data.startupBackfillRetryBaseMs,
    DEFAULT_APP_INDEX_SETTINGS.startupBackfillRetryBaseMs
  )
  const retryMaxMs = Math.max(
    clampMs(data.startupBackfillRetryMaxMs, DEFAULT_APP_INDEX_SETTINGS.startupBackfillRetryMaxMs),
    retryBaseMs
  )

  return {
    hideNoisySystemApps:
      typeof data.hideNoisySystemApps === 'boolean'
        ? data.hideNoisySystemApps
        : DEFAULT_APP_INDEX_SETTINGS.hideNoisySystemApps,
    startupBackfillEnabled:
      typeof data.startupBackfillEnabled === 'boolean'
        ? data.startupBackfillEnabled
        : DEFAULT_APP_INDEX_SETTINGS.startupBackfillEnabled,
    startupBackfillRetryMax: clampCount(
      data.startupBackfillRetryMax,
      DEFAULT_APP_INDEX_SETTINGS.startupBackfillRetryMax
    ),
    startupBackfillRetryBaseMs: retryBaseMs,
    startupBackfillRetryMaxMs: retryMaxMs,
    fullSyncEnabled:
      typeof data.fullSyncEnabled === 'boolean'
        ? data.fullSyncEnabled
        : DEFAULT_APP_INDEX_SETTINGS.fullSyncEnabled,
    fullSyncIntervalMs: clampMs(
      data.fullSyncIntervalMs,
      DEFAULT_APP_INDEX_SETTINGS.fullSyncIntervalMs
    ),
    fullSyncCheckIntervalMs: clampMs(
      data.fullSyncCheckIntervalMs,
      DEFAULT_APP_INDEX_SETTINGS.fullSyncCheckIntervalMs
    ),
    fullSyncCooldownMs: clampMs(
      data.fullSyncCooldownMs,
      DEFAULT_APP_INDEX_SETTINGS.fullSyncCooldownMs
    ),
    fullSyncPersistRetry: Math.max(
      1,
      clampCount(data.fullSyncPersistRetry, DEFAULT_APP_INDEX_SETTINGS.fullSyncPersistRetry)
    )
  }
}
