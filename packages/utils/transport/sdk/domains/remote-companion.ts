import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export const RemoteCompanionFailureCode = {
  SecureStoreUnavailable: 'REMOTE_COMPANION_SECURE_STORE_UNAVAILABLE',
  SettingsNotSaved: 'REMOTE_COMPANION_SETTINGS_NOT_SAVED',
  NotRunning: 'REMOTE_COMPANION_NOT_RUNNING',
  PortInUse: 'REMOTE_COMPANION_PORT_IN_USE',
  PortNotPermitted: 'REMOTE_COMPANION_PORT_NOT_PERMITTED',
  ListenFailed: 'REMOTE_COMPANION_LISTEN_FAILED',
  DeviceNotFound: 'REMOTE_COMPANION_DEVICE_NOT_FOUND',
  PairingUnavailable: 'REMOTE_COMPANION_PAIRING_UNAVAILABLE'
} as const

export type RemoteCompanionFailureCodeValue =
  (typeof RemoteCompanionFailureCode)[keyof typeof RemoteCompanionFailureCode]

export type CompanionDevicePlatform = 'ios' | 'android' | 'web' | 'unknown'

export type CompanionDeviceTransport = 'lan' | 'relay' | 'offline'

export interface PairedMobileDevice {
  id: string
  name: string
  publicKeyFingerprint: string
  /** Persistent device identity public key (ECDSA-P256 raw base64url) for post-expiry reconnect & revocation. */
  identityPublicKeyB64?: string
  identityFingerprint?: string
  platform: CompanionDevicePlatform | (string & {})
  transport: CompanionDeviceTransport | null
  connected?: boolean
  pushRegistered?: boolean
  pairedAt: number
  lastSeenAt?: number
  revokedAt?: number
}

export interface ActivePairingSession {
  roomId: string
  pairingCode: string
  uri: string
  keyFingerprint: string
  expiresAt: number
  lanUrl?: string
  relayUrl?: string
  relayToken?: string
}

export interface RemoteCompanionState {
  enabled: boolean
  lanEnabled: boolean
  relayEnabled: boolean
  running: boolean
  port: number
  endpoint: string | null
  relayEndpoint: string | null
  mdnsServiceName?: string | null
  hostId: string
  hostName: string
  keyFingerprint: string
  pairedDevices: PairedMobileDevice[]
  activePairing: ActivePairingSession | null
  lastError?: string
}

export const RemoteCompanionEvents = {
  getState: defineEvent('remote-companion')
    .module('api')
    .event('get-state')
    .define<void, RemoteCompanionState>(),
  setEnabled: defineEvent('remote-companion')
    .module('api')
    .event('set-enabled')
    .define<{ enabled: boolean }, RemoteCompanionState>(),
  setLanEnabled: defineEvent('remote-companion')
    .module('api')
    .event('set-lan-enabled')
    .define<{ enabled: boolean }, RemoteCompanionState>(),
  setRelayEnabled: defineEvent('remote-companion')
    .module('api')
    .event('set-relay-enabled')
    .define<{ enabled: boolean }, RemoteCompanionState>(),
  setPort: defineEvent('remote-companion')
    .module('api')
    .event('set-port')
    .define<{ port: number }, RemoteCompanionState>(),
  createPairing: defineEvent('remote-companion')
    .module('api')
    .event('create-pairing')
    .define<{ expiresInMs?: number } | void, ActivePairingSession>(),
  revokeDevice: defineEvent('remote-companion')
    .module('api')
    .event('revoke-device')
    .define<{ deviceId: string }, RemoteCompanionState>(),
  rotateHostKey: defineEvent('remote-companion')
    .module('api')
    .event('rotate-host-key')
    .define<void, RemoteCompanionState>()
} as const

export interface RemoteCompanionSdk {
  getState(): Promise<RemoteCompanionState>
  setEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setLanEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setRelayEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setPort(port: number): Promise<RemoteCompanionState>
  createPairing(expiresInMs?: number): Promise<ActivePairingSession>
  revokeDevice(deviceId: string): Promise<RemoteCompanionState>
  rotateHostKey(): Promise<RemoteCompanionState>
}

export function createRemoteCompanionSdk(transport: Pick<ITuffTransport, 'send'>): RemoteCompanionSdk {
  return {
    getState: () => transport.send(RemoteCompanionEvents.getState, undefined),
    setEnabled: (enabled) => transport.send(RemoteCompanionEvents.setEnabled, { enabled }),
    setLanEnabled: (enabled) => transport.send(RemoteCompanionEvents.setLanEnabled, { enabled }),
    setRelayEnabled: (enabled) => transport.send(RemoteCompanionEvents.setRelayEnabled, { enabled }),
    setPort: (port) => transport.send(RemoteCompanionEvents.setPort, { port }),
    createPairing: (expiresInMs) =>
      transport.send(
        RemoteCompanionEvents.createPairing,
        expiresInMs === undefined ? undefined : { expiresInMs }
      ),
    revokeDevice: (deviceId) => transport.send(RemoteCompanionEvents.revokeDevice, { deviceId }),
    rotateHostKey: () => transport.send(RemoteCompanionEvents.rotateHostKey, undefined)
  }
}
