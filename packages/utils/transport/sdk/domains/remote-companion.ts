import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export interface PairedMobileDevice {
  id: string
  name: string
  publicKeyFingerprint: string
  pairedAt: number
  lastSeenAt?: number
  revokedAt?: number
}

export interface ActivePairingSession {
  roomId: string
  pairingCode: string
  uri: string
  expiresAt: number
  lanUrl?: string
  relayUrl?: string
}

export interface RemoteCompanionState {
  enabled: boolean
  lanEnabled: boolean
  relayEnabled: boolean
  running: boolean
  port: number
  endpoint: string | null
  relayEndpoint: string | null
  hostId: string
  hostName: string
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
    .define<{ expiresInMs?: number }, ActivePairingSession>(),
  revokeDevice: defineEvent('remote-companion')
    .module('api')
    .event('revoke-device')
    .define<{ deviceId: string }, RemoteCompanionState>()
} as const

export interface RemoteCompanionSdk {
  getState(): Promise<RemoteCompanionState>
  setEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setLanEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setRelayEnabled(enabled: boolean): Promise<RemoteCompanionState>
  setPort(port: number): Promise<RemoteCompanionState>
  createPairing(expiresInMs?: number): Promise<ActivePairingSession>
  revokeDevice(deviceId: string): Promise<RemoteCompanionState>
}

export function createRemoteCompanionSdk(transport: Pick<ITuffTransport, 'send'>): RemoteCompanionSdk {
  return {
    getState: () => transport.send(RemoteCompanionEvents.getState, undefined),
    setEnabled: (enabled) => transport.send(RemoteCompanionEvents.setEnabled, { enabled }),
    setLanEnabled: (enabled) => transport.send(RemoteCompanionEvents.setLanEnabled, { enabled }),
    setRelayEnabled: (enabled) => transport.send(RemoteCompanionEvents.setRelayEnabled, { enabled }),
    setPort: (port) => transport.send(RemoteCompanionEvents.setPort, { port }),
    createPairing: (expiresInMs) => transport.send(RemoteCompanionEvents.createPairing, { expiresInMs }),
    revokeDevice: (deviceId) => transport.send(RemoteCompanionEvents.revokeDevice, { deviceId })
  }
}
