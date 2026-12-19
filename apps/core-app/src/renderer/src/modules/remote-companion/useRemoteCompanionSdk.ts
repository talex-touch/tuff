import type { ITuffTransport } from '@talex-touch/utils/transport'
import { defineEvent, useTuffTransport } from '@talex-touch/utils/transport'

/**
 * Typed renderer SDK for the Desktop Remote Companion host (`remote-companion:api:*`).
 *
 * Types and event definitions mirror the shared contract with the main-process Remote Companion
 * module so this composable can transparently re-export from
 * `@talex-touch/utils/transport/sdk/domains/remote-companion` once domain exports are wired up.
 */

export const RemoteCompanionFailureCode = {
  SecureStoreUnavailable: 'REMOTE_COMPANION_SECURE_STORE_UNAVAILABLE',
  SettingsNotSaved: 'REMOTE_COMPANION_SETTINGS_NOT_SAVED',
  PortInUse: 'REMOTE_COMPANION_PORT_IN_USE',
  PortNotPermitted: 'REMOTE_COMPANION_PORT_NOT_PERMITTED',
  ListenFailed: 'REMOTE_COMPANION_LISTEN_FAILED',
  DeviceNotFound: 'REMOTE_COMPANION_DEVICE_NOT_FOUND',
  PairingUnavailable: 'REMOTE_COMPANION_PAIRING_UNAVAILABLE'
} as const

export type RemoteCompanionFailureCodeValue =
  (typeof RemoteCompanionFailureCode)[keyof typeof RemoteCompanionFailureCode]

export type CompanionDevicePlatform = 'ios' | 'android' | 'web' | 'unknown'

export type CompanionTransportMode = 'lan' | 'relay' | 'offline'

export interface PairedMobileDevice {
  deviceId: string
  deviceName: string
  platform: CompanionDevicePlatform | (string & {})
  pairedAt?: number
  lastConnectedAt: number | null
  connected?: boolean
  transport: CompanionTransportMode | null
  keyFingerprint?: string
}

export interface ActivePairingSession {
  pairingUri: string
  pairingCode: string
  roomId: string
  keyFingerprint: string
  expiresAt: number
}

export interface RemoteCompanionState {
  enabled: boolean
  running: boolean
  lanEnabled: boolean
  relayEnabled: boolean
  port: number
  lanUrl: string | null
  relayUrl: string | null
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
    .define<void, ActivePairingSession>(),
  revokeDevice: defineEvent('remote-companion')
    .module('api')
    .event('revoke-device')
    .define<{ deviceId: string }, RemoteCompanionState>()
} as const

export interface RemoteCompanionSdk {
  getState: () => Promise<RemoteCompanionState>
  setEnabled: (enabled: boolean) => Promise<RemoteCompanionState>
  setLanEnabled: (enabled: boolean) => Promise<RemoteCompanionState>
  setRelayEnabled: (enabled: boolean) => Promise<RemoteCompanionState>
  setPort: (port: number) => Promise<RemoteCompanionState>
  createPairing: () => Promise<ActivePairingSession>
  revokeDevice: (deviceId: string) => Promise<RemoteCompanionState>
}

export function createRemoteCompanionSdk(
  transport: Pick<ITuffTransport, 'send'>
): RemoteCompanionSdk {
  return {
    getState: () => transport.send(RemoteCompanionEvents.getState, undefined),
    setEnabled: (enabled) => transport.send(RemoteCompanionEvents.setEnabled, { enabled }),
    setLanEnabled: (enabled) => transport.send(RemoteCompanionEvents.setLanEnabled, { enabled }),
    setRelayEnabled: (enabled) =>
      transport.send(RemoteCompanionEvents.setRelayEnabled, { enabled }),
    setPort: (port) => transport.send(RemoteCompanionEvents.setPort, { port }),
    createPairing: () => transport.send(RemoteCompanionEvents.createPairing, undefined),
    revokeDevice: (deviceId) => transport.send(RemoteCompanionEvents.revokeDevice, { deviceId })
  }
}

export function useRemoteCompanionSdk(): RemoteCompanionSdk {
  const transport = useTuffTransport()
  return createRemoteCompanionSdk(transport)
}
