export const REMOTE_COMPANION_STORAGE_KEY = 'remoteCompanion'
export const REMOTE_COMPANION_HOST_ID_REF = 'remote-companion.host-id'
export const REMOTE_COMPANION_HOST_KEY_REF = 'remote-companion.host-key'
export const REMOTE_COMPANION_SECURE_STORE_PURPOSE = 'remote-companion-identity'
export const REMOTE_COMPANION_DEFAULT_PORT = 43120
export const REMOTE_COMPANION_MIN_PORT = 1024
export const REMOTE_COMPANION_MAX_PORT = 65535

export interface RemoteCompanionSettings {
  enabled: boolean
  lanEnabled: boolean
  relayEnabled: boolean
  port: number
}

export const DEFAULT_REMOTE_COMPANION_SETTINGS: RemoteCompanionSettings = {
  enabled: false,
  lanEnabled: true,
  relayEnabled: false,
  port: REMOTE_COMPANION_DEFAULT_PORT
}

export function resolveRemoteCompanionPort(value: unknown): number {
  const port = typeof value === 'number' ? Math.floor(value) : Number(value)
  if (
    !Number.isSafeInteger(port) ||
    port < REMOTE_COMPANION_MIN_PORT ||
    port > REMOTE_COMPANION_MAX_PORT
  ) {
    return REMOTE_COMPANION_DEFAULT_PORT
  }
  return port
}

export function normalizeRemoteCompanionSettings(value: unknown): RemoteCompanionSettings {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    enabled: source.enabled === true,
    lanEnabled: source.lanEnabled !== false,
    relayEnabled: source.relayEnabled === true,
    port: resolveRemoteCompanionPort(source.port)
  }
}
