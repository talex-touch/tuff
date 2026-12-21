import os from 'node:os'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  ActivePairingSession,
  PairedMobileDevice,
  RemoteCompanionState
} from '@talex-touch/utils/transport/sdk/domains/remote-companion'
import {
  RemoteCompanionEvents,
  RemoteCompanionFailureCode
} from '@talex-touch/utils/transport/sdk/domains/remote-companion'
import {
  encodePairingUri,
  exportCompanionPrivateKey,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  importCompanionPrivateKey,
  type CompanionKeyPair,
  type PairingPayload
} from '@talex-touch/utils/remote-companion'
import { app } from 'electron'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { resolveRuntimeRootPath } from '../../utils/app-root-path'
import { createLogger } from '../../utils/logger'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import { BaseModule } from '../abstract-base-module'
import { getAuthToken } from '../auth'
import { getNetworkService } from '../network'
import { getRuntimeNexusBaseUrl } from '../nexus/runtime-base'
import { useMainStorage, waitForMainStorageReady } from '../storage'
import { CompanionAttachmentStore } from './attachment-store'
import {
  createCompanionSessionEngine,
  startCompanionServer,
  type CompanionEngineOptions,
  type CompanionPushRegistrationInput,
  type CompanionServerHandle,
  type CompanionSessionEngine
} from './companion-server'
import {
  attachDesktopLiveEventBridge,
  type CompanionLiveEventPublish,
  type CompanionZeroKnowledgeWakeSignal
} from './live-event-bridge'
import { startCompanionMdnsAdvertiser, type CompanionMdnsHandle } from './mdns-advertiser'
import { CompanionRelayClient, type CompanionRelayClientOptions } from './relay-client'
import { assertHostOwned } from './security'
import {
  createOrchestrationSessionAdapter,
  type RemoteCompanionSessionAdapter
} from './session-adapter'
import { sessionOrchestrationModule } from '../session-orchestration'
import {
  DEFAULT_REMOTE_COMPANION_SETTINGS,
  normalizeRemoteCompanionSettings,
  REMOTE_COMPANION_HOST_ID_REF,
  REMOTE_COMPANION_HOST_KEY_REF,
  REMOTE_COMPANION_SECURE_STORE_PURPOSE,
  REMOTE_COMPANION_STORAGE_KEY,
  resolveRemoteCompanionPort,
  type RemoteCompanionSettings
} from './settings'

const remoteCompanionLog = createLogger('remote-companion')
const PAIRED_DEVICES_REF = 'remote-companion.paired-devices'
const RELAY_ROOM_REF = 'remote-companion.relay-room'
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000
const RELAY_RENEW_LEAD_MS = 2 * 60 * 1000

export interface ProvisionedRelayRoom {
  roomId: string
  hostToken: string
  mobileToken: string
  expiresAt: number
  relayUrl: string
}

export interface RemoteCompanionTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
  broadcast?: (event: unknown, payload: unknown) => void
}

export interface RemoteCompanionModuleDeps {
  transport?: RemoteCompanionTransport
  resolveRootPath?: () => string
  storage?: {
    waitForReady: () => Promise<unknown>
    getConfig: (key: string) => unknown
    saveConfigDurable: (key: string, value: unknown) => Promise<{ success: boolean }>
  }
  secureStore?: {
    isAvailable: (rootPath: string) => boolean
    getValue: (rootPath: string, key: string, purpose: string) => Promise<string | null>
    setValue: (
      rootPath: string,
      key: string,
      value: string | null,
      purpose: string
    ) => Promise<boolean>
  }
  adapter?: RemoteCompanionSessionAdapter
  startServer?: typeof startCompanionServer
  createEngine?: typeof createCompanionSessionEngine
  provisionRelayRoom?: () => Promise<ProvisionedRelayRoom>
  renewRelayRoom?: (roomId: string) => Promise<ProvisionedRelayRoom>
  dispatchPushWake?: (payload: {
    hostId: string
    hostIdHash: string
    signal: CompanionZeroKnowledgeWakeSignal
  }) => Promise<void>
  registerPushDevice?: (hostId: string, input: CompanionPushRegistrationInput) => Promise<void>
  createRelayClient?: (options: CompanionRelayClientOptions) => CompanionRelayClient
  subscribeLiveEvents?: (publish: CompanionLiveEventPublish) => () => void
  enableMdns?: boolean
  listenPortOverride?: number
}

function getPlatform(): PairingPayload['platform'] {
  if (process.platform === 'darwin' || process.platform === 'win32') return process.platform
  return 'linux'
}

function mintPairingCode(): string {
  return String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

function hashHostId(hostId: string): string {
  return createHash('sha256').update(`tuff:host:${hostId}`).digest('hex').slice(0, 32)
}

function resolveLanAddress(): string {
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const entry of interfaces ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}

function formatListenError(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : ''
  const detail = error instanceof Error ? error.message : String(error)
  if (code === 'EADDRINUSE') return `${RemoteCompanionFailureCode.PortInUse}: ${detail}`
  if (code === 'EACCES' || code === 'EPERM') {
    return `${RemoteCompanionFailureCode.PortNotPermitted}: ${detail}`
  }
  return `${RemoteCompanionFailureCode.ListenFailed}: ${detail}`
}

function normalizePairedDevice(raw: Partial<PairedMobileDevice>): PairedMobileDevice {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : randomUUID(),
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Mobile device',
    publicKeyFingerprint:
      typeof raw.publicKeyFingerprint === 'string' ? raw.publicKeyFingerprint : '',
    ...(typeof raw.identityPublicKeyB64 === 'string' && raw.identityPublicKeyB64
      ? { identityPublicKeyB64: raw.identityPublicKeyB64 }
      : {}),
    ...(typeof raw.identityFingerprint === 'string' && raw.identityFingerprint
      ? { identityFingerprint: raw.identityFingerprint }
      : {}),
    platform: typeof raw.platform === 'string' && raw.platform ? raw.platform : 'unknown',
    transport:
      raw.transport === 'lan' || raw.transport === 'relay' || raw.transport === 'offline'
        ? raw.transport
        : 'offline',
    connected: false,
    ...(typeof raw.pushRegistered === 'boolean' ? { pushRegistered: raw.pushRegistered } : {}),
    pairedAt: typeof raw.pairedAt === 'number' ? raw.pairedAt : Date.now(),
    ...(typeof raw.lastSeenAt === 'number' ? { lastSeenAt: raw.lastSeenAt } : {}),
    ...(typeof raw.revokedAt === 'number' ? { revokedAt: raw.revokedAt } : {})
  }
}

function resolveAbsoluteRelayWsUrl(baseUrl: string, relayUrlOrPath: string): string {
  const resolved = new URL(relayUrlOrPath, baseUrl)
  if (resolved.protocol === 'https:') resolved.protocol = 'wss:'
  else if (
    resolved.protocol === 'http:' &&
    (resolved.hostname === '127.0.0.1' || resolved.hostname === 'localhost')
  ) {
    resolved.protocol = 'ws:'
  }
  return resolved.toString()
}

async function defaultProvisionRelayRoom(): Promise<ProvisionedRelayRoom> {
  const token = getAuthToken()
  if (!token) throw new Error('REMOTE_COMPANION_RELAY_AUTH_REQUIRED')
  const baseUrl = getRuntimeNexusBaseUrl()
  const response = await getNetworkService().requestNoRedirect<Partial<ProvisionedRelayRoom>>({
    method: 'POST',
    url: new URL('/api/v1/companion/pairing', baseUrl).toString(),
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: {},
    timeoutMs: 10_000
  })
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`REMOTE_COMPANION_RELAY_PROVISION_FAILED:${response.status}`)
  }
  const data = response.data ?? {}
  if (
    typeof data.roomId !== 'string' ||
    typeof data.hostToken !== 'string' ||
    typeof data.mobileToken !== 'string' ||
    typeof data.relayUrl !== 'string' ||
    typeof data.expiresAt !== 'number'
  ) {
    throw new Error('REMOTE_COMPANION_RELAY_PROVISION_INVALID')
  }
  return {
    roomId: data.roomId,
    hostToken: data.hostToken,
    mobileToken: data.mobileToken,
    expiresAt: data.expiresAt,
    relayUrl: resolveAbsoluteRelayWsUrl(baseUrl, data.relayUrl)
  }
}

async function defaultRenewRelayRoom(roomId: string): Promise<ProvisionedRelayRoom> {
  const token = getAuthToken()
  if (!token) throw new Error('REMOTE_COMPANION_RELAY_AUTH_REQUIRED')
  const baseUrl = getRuntimeNexusBaseUrl()
  const response = await getNetworkService().requestNoRedirect<Partial<ProvisionedRelayRoom>>({
    method: 'POST',
    url: new URL('/api/v1/companion/relay/renew', baseUrl).toString(),
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: { roomId },
    timeoutMs: 10_000
  })
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`REMOTE_COMPANION_RELAY_RENEW_FAILED:${response.status}`)
  }
  const data = response.data ?? {}
  if (
    typeof data.roomId !== 'string' ||
    typeof data.hostToken !== 'string' ||
    typeof data.mobileToken !== 'string' ||
    typeof data.relayUrl !== 'string' ||
    typeof data.expiresAt !== 'number'
  ) {
    throw new Error('REMOTE_COMPANION_RELAY_RENEW_INVALID')
  }
  return {
    roomId: data.roomId,
    hostToken: data.hostToken,
    mobileToken: data.mobileToken,
    expiresAt: data.expiresAt,
    relayUrl: resolveAbsoluteRelayWsUrl(baseUrl, data.relayUrl)
  }
}

async function defaultDispatchPushWake(payload: {
  hostId: string
  hostIdHash: string
  signal: CompanionZeroKnowledgeWakeSignal
}): Promise<void> {
  const token = getAuthToken()
  if (!token) return
  const baseUrl = getRuntimeNexusBaseUrl()
  await getNetworkService()
    .requestNoRedirect({
      method: 'POST',
      url: new URL('/api/v1/companion/push/notify', baseUrl).toString(),
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: {
        hostId: payload.hostId,
        hostIdHash: payload.hostIdHash,
        eventKind: payload.signal.eventKind,
        pendingCount: payload.signal.pendingCount,
        ...(payload.signal.activeWorkerCount !== undefined
          ? { activeWorkerCount: payload.signal.activeWorkerCount }
          : {}),
        ...(payload.signal.phaseTag ? { phaseTag: payload.signal.phaseTag } : {}),
        badge: payload.signal.pendingCount
      },
      timeoutMs: 6_000
    })
    .catch((error) => {
      remoteCompanionLog.warn('Remote companion zero-knowledge push wake dispatch failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    })
}

async function defaultRegisterPushDevice(
  hostId: string,
  input: CompanionPushRegistrationInput
): Promise<void> {
  const token = getAuthToken()
  if (!token) return
  const baseUrl = getRuntimeNexusBaseUrl()
  await getNetworkService()
    .requestNoRedirect({
      method: 'POST',
      url: new URL('/api/v1/companion/push/register', baseUrl).toString(),
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: {
        hostId,
        ...input
      },
      timeoutMs: 6_000
    })
    .catch((error) => {
      remoteCompanionLog.warn('Remote companion push device registration failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    })
}

export class RemoteCompanionModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('RemoteCompanion')

  private readonly deps: Required<
    Omit<
      RemoteCompanionModuleDeps,
      'transport' | 'listenPortOverride' | 'adapter' | 'subscribeLiveEvents' | 'enableMdns'
    >
  > & {
    transport?: RemoteCompanionTransport
    adapter?: RemoteCompanionSessionAdapter
    subscribeLiveEvents?: (publish: CompanionLiveEventPublish) => () => void
    enableMdns?: boolean
    listenPortOverride?: number
  }
  private runtimeTransport: RemoteCompanionTransport | null = null
  private disposers: Array<() => void> = []
  private liveEventDisposer: (() => void) | null = null
  private settings: RemoteCompanionSettings = { ...DEFAULT_REMOTE_COMPANION_SETTINGS }
  private server: CompanionServerHandle | null = null
  private mdnsHandle: CompanionMdnsHandle | null = null
  private relayOnlyEngine: CompanionSessionEngine | null = null
  private relayClient: CompanionRelayClient | null = null
  private relayEndpoint: string | null = null
  private activeRelayRoom: ProvisionedRelayRoom | null = null
  private relayRenewTimer: ReturnType<typeof setTimeout> | null = null
  private readonly attachmentStore = new CompanionAttachmentStore()
  private loading: Promise<void> | null = null
  private loaded = false
  private hostId = ''
  private hostKeyPair: CompanionKeyPair | null = null
  private pairedDevices: PairedMobileDevice[] = []
  private activePairing: ActivePairingSession | null = null
  private lastError: string | undefined

  constructor(deps: RemoteCompanionModuleDeps = {}) {
    super(RemoteCompanionModule.key, { create: false })
    this.deps = {
      transport: deps.transport,
      resolveRootPath: deps.resolveRootPath ?? (() => resolveRuntimeRootPath(app)),
      storage: deps.storage ?? {
        waitForReady: () => waitForMainStorageReady(),
        getConfig: (key) => useMainStorage().getConfig(key),
        saveConfigDurable: (key, value) =>
          useMainStorage().saveConfigDurable(key, value, { force: true })
      },
      secureStore: deps.secureStore ?? {
        isAvailable: (rootPath) => isSecureStoreAvailable(rootPath),
        getValue: (rootPath, key, purpose) => getSecureStoreValue(rootPath, key, purpose),
        setValue: (rootPath, key, value, purpose) =>
          setSecureStoreValue(rootPath, key, value, purpose)
      },
      adapter: deps.adapter,
      startServer: deps.startServer ?? startCompanionServer,
      createEngine: deps.createEngine ?? createCompanionSessionEngine,
      provisionRelayRoom: deps.provisionRelayRoom ?? defaultProvisionRelayRoom,
      renewRelayRoom: deps.renewRelayRoom ?? defaultRenewRelayRoom,
      dispatchPushWake: deps.dispatchPushWake ?? defaultDispatchPushWake,
      registerPushDevice: deps.registerPushDevice ?? defaultRegisterPushDevice,
      createRelayClient: deps.createRelayClient ?? ((opts) => new CompanionRelayClient(opts)),
      subscribeLiveEvents: deps.subscribeLiveEvents,
      enableMdns: deps.enableMdns,
      listenPortOverride: deps.listenPortOverride
    }
    this.runtimeTransport = deps.transport ?? null
  }

  private get activeEngine(): CompanionSessionEngine | null {
    return this.server ?? this.relayOnlyEngine
  }

  getState(): RemoteCompanionState {
    return {
      enabled: this.settings.enabled,
      lanEnabled: this.settings.lanEnabled,
      relayEnabled: this.settings.relayEnabled,
      running:
        this.server !== null ||
        this.relayClient !== null ||
        (this.settings.enabled && this.settings.relayEnabled && this.relayOnlyEngine !== null),
      port: this.server?.port ?? this.settings.port,
      endpoint: this.server?.url ?? null,
      relayEndpoint: this.relayEndpoint,
      mdnsServiceName: this.mdnsHandle?.serviceName ?? null,
      hostId: this.hostId,
      hostName: os.hostname() || 'Tuff Desktop',
      keyFingerprint: this.hostKeyPair ? formatKeyFingerprint(this.hostKeyPair.publicKeyB64) : '',
      pairedDevices: this.pairedDevices
        .filter((device) => !device.revokedAt)
        .map((device) => ({ ...device })),
      activePairing: this.activePairing,
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  async setEnabled(enabled: boolean): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.enabled = enabled === true
    await this.persistSettings()
    if (this.settings.enabled) await this.syncTransports()
    else await this.stopAllTransports()
    return this.getState()
  }

  async setLanEnabled(enabled: boolean): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.lanEnabled = enabled === true
    await this.persistSettings()
    if (this.settings.enabled) await this.syncTransports()
    return this.getState()
  }

  async setRelayEnabled(enabled: boolean): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.relayEnabled = enabled === true
    await this.persistSettings()
    if (!this.settings.relayEnabled) {
      this.stopRelayClient()
      if (this.activePairing?.relayUrl && !this.activePairing.lanUrl) this.activePairing = null
    }
    if (this.settings.enabled) await this.syncTransports()
    return this.getState()
  }

  async setPort(port: number): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.port = resolveRemoteCompanionPort(port)
    await this.persistSettings()
    await this.stopLanListener()
    if (this.settings.enabled) await this.syncTransports()
    return this.getState()
  }

  async rotateHostKey(): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    const nextKeyPair = await generateCompanionKeyPair()
    const root = this.deps.resolveRootPath()
    await this.deps.secureStore.setValue(
      root,
      REMOTE_COMPANION_HOST_KEY_REF,
      await exportCompanionPrivateKey(nextKeyPair),
      REMOTE_COMPANION_SECURE_STORE_PURPOSE
    )
    const nextFingerprint = formatKeyFingerprint(nextKeyPair.publicKeyB64)
    this.activeEngine?.publish('__host__', 'host_key_rotated', {
      hostId: this.hostId,
      newKeyFingerprint: nextFingerprint
    })
    this.hostKeyPair = nextKeyPair
    this.activePairing = null
    this.activeEngine?.setPairing(null)
    this.activeEngine?.setHostKeyPair(nextKeyPair)
    this.activeEngine?.closeAllClients()
    for (const device of this.pairedDevices) {
      device.connected = false
      device.transport = 'offline'
    }
    return this.getState()
  }

  async createPairing(expiresInMs = DEFAULT_PAIRING_TTL_MS): Promise<ActivePairingSession> {
    await this.ensureLoaded()
    if (this.settings.enabled) await this.syncTransports()
    const engine = this.activeEngine
    if (!this.settings.enabled || !engine || !this.hostKeyPair) {
      throw new Error('REMOTE_COMPANION_NOT_RUNNING')
    }

    const pairingCode = mintPairingCode()
    const clampedTtl = Math.max(30_000, Math.min(expiresInMs, 15 * 60 * 1000))
    let roomId: string = randomUUID()
    let expiresAt = Date.now() + clampedTtl
    let relayUrl: string | undefined
    let relayToken: string | undefined

    if (this.settings.relayEnabled) {
      const provisioned = await this.deps.provisionRelayRoom()
      roomId = provisioned.roomId
      expiresAt = Math.min(expiresAt, provisioned.expiresAt)
      relayUrl = provisioned.relayUrl
      relayToken = provisioned.mobileToken
      this.connectHostRelay(provisioned)
    }

    const payload: PairingPayload = {
      v: 1,
      hostId: this.hostId,
      hostName: os.hostname() || 'Tuff Desktop',
      platform: getPlatform(),
      ...(this.server?.url ? { lanUrl: this.server.url } : {}),
      ...(relayUrl ? { relayUrl } : {}),
      ...(relayToken ? { relayToken } : {}),
      roomId,
      hostPublicKeyB64: this.hostKeyPair.publicKeyB64,
      pairingCode,
      expiresAt
    }

    const active: ActivePairingSession = {
      roomId,
      pairingCode,
      uri: encodePairingUri(payload),
      keyFingerprint: formatKeyFingerprint(this.hostKeyPair.publicKeyB64),
      expiresAt,
      ...(this.server?.url ? { lanUrl: this.server.url } : {}),
      ...(relayUrl ? { relayUrl } : {}),
      ...(relayToken ? { relayToken } : {})
    }
    this.activePairing = active
    engine.setPairing({ roomId, pairingCode, expiresAt })
    return active
  }

  async revokeDevice(deviceId: string): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    const device = this.pairedDevices.find((item) => item.id === deviceId)
    if (device) {
      device.revokedAt = Date.now()
      device.connected = false
      device.transport = 'offline'
      this.server?.disconnectDevice(device.id)
      this.server?.disconnectDevice(device.publicKeyFingerprint)
      if (device.identityFingerprint) this.server?.disconnectDevice(device.identityFingerprint)
      this.relayOnlyEngine?.disconnectDevice(device.id)
      this.relayOnlyEngine?.disconnectDevice(device.publicKeyFingerprint)
      if (device.identityFingerprint) {
        this.relayOnlyEngine?.disconnectDevice(device.identityFingerprint)
      }
    }
    await this.persistPairedDevices()
    return this.getState()
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.registerTransportHandlers(ctx)
    void this.ensureLoaded().then(async () => {
      if (this.settings.enabled) await this.syncTransports()
    })
  }

  async onDestroy(): Promise<void> {
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    await this.stopAllTransports()
    await this.attachmentStore.dispose()
  }

  private connectHostRelay(provisioned: ProvisionedRelayRoom): void {
    this.stopRelayClient()
    this.activeRelayRoom = provisioned
    this.relayEndpoint = provisioned.relayUrl
    const relayClient = this.deps.createRelayClient({
      endpoint: provisioned.relayUrl,
      roomId: provisioned.roomId,
      token: provisioned.hostToken,
      role: 'host',
      onSocketOpen: (socket) => {
        this.activeEngine?.attachSocket(socket, 'relay')
      },
      onStateChange: (state) => {
        if (state === 'failed') {
          remoteCompanionLog.warn('Remote companion relay socket error', {
            meta: { roomId: provisioned.roomId }
          })
        }
      }
    })
    this.relayClient = relayClient
    relayClient.connect()
    this.scheduleRelayRenewal(provisioned)
  }

  private scheduleRelayRenewal(room: ProvisionedRelayRoom): void {
    if (this.relayRenewTimer) {
      clearTimeout(this.relayRenewTimer)
      this.relayRenewTimer = null
    }
    const delayMs = Math.max(15_000, room.expiresAt - Date.now() - RELAY_RENEW_LEAD_MS)
    this.relayRenewTimer = setTimeout(() => {
      this.relayRenewTimer = null
      if (!this.settings.enabled || !this.settings.relayEnabled || !this.activeRelayRoom) return
      void this.renewActiveRelayRoom()
    }, delayMs)
    this.relayRenewTimer.unref?.()
  }

  private async renewActiveRelayRoom(): Promise<void> {
    const current = this.activeRelayRoom
    if (!current) return
    try {
      const renewed = await this.deps.renewRelayRoom(current.roomId)
      this.activeRelayRoom = renewed
      this.relayEndpoint = renewed.relayUrl
      // Push renewed mobile token over active E2EE channel so phones never drop at 10m TTL (L076).
      this.activeEngine?.publish('__host__', 'relay_token_renewed', {
        roomId: renewed.roomId,
        relayUrl: renewed.relayUrl,
        relayToken: renewed.mobileToken,
        expiresAt: renewed.expiresAt
      })
      this.scheduleRelayRenewal(renewed)
    } catch (error) {
      remoteCompanionLog.warn('Failed to renew relay membership token', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private buildEngineOptions(): CompanionEngineOptions {
    const adapter =
      this.deps.adapter ??
      createOrchestrationSessionAdapter({
        attachmentStore: this.attachmentStore,
        onPublishEvent: (sessionId, type, payload) => {
          this.activeEngine?.publish(sessionId, type, payload)
        }
      })

    return {
      hostId: this.hostId,
      hostName: os.hostname() || 'Tuff Desktop',
      platform: getPlatform(),
      hostKeyPair: this.hostKeyPair!,
      adapter,
      attachmentStore: this.attachmentStore,
      getRelayInfo: () =>
        this.activeRelayRoom
          ? {
              roomId: this.activeRelayRoom.roomId,
              mobileToken: this.activeRelayRoom.mobileToken,
              expiresAt: this.activeRelayRoom.expiresAt
            }
          : null,
      lookupTrustedDevice: ({ deviceId, identityPublicKeyB64, fingerprint }) => {
        const match = this.pairedDevices.find(
          (device) =>
            (deviceId && device.id === deviceId) ||
            (identityPublicKeyB64 && device.identityPublicKeyB64 === identityPublicKeyB64) ||
            (fingerprint && device.publicKeyFingerprint === fingerprint)
        )
        return match ?? null
      },
      isDeviceRevoked: (fingerprint, meta) =>
        this.pairedDevices.some(
          (device) =>
            typeof device.revokedAt === 'number' &&
            (device.publicKeyFingerprint === fingerprint ||
              (meta?.deviceId && device.id === meta.deviceId) ||
              (meta?.identityFingerprint &&
                device.identityFingerprint === meta.identityFingerprint))
        ),
      onDevicePaired: ({
        deviceId,
        publicKeyB64,
        fingerprint,
        identityPublicKeyB64,
        identityFingerprint,
        transport,
        deviceName,
        devicePlatform
      }) => {
        const normalizedFp = fingerprint || formatKeyFingerprint(publicKeyB64)
        const existing = this.pairedDevices.find(
          (device) =>
            device.id === deviceId ||
            (identityFingerprint && device.identityFingerprint === identityFingerprint) ||
            device.publicKeyFingerprint === normalizedFp
        )
        if (existing) {
          if (typeof existing.revokedAt === 'number') {
            this.activeEngine?.disconnectDevice(existing.id)
            return
          }
          if (deviceName) existing.name = deviceName
          if (devicePlatform) existing.platform = devicePlatform
          existing.publicKeyFingerprint = normalizedFp
          if (identityPublicKeyB64) existing.identityPublicKeyB64 = identityPublicKeyB64
          if (identityFingerprint) existing.identityFingerprint = identityFingerprint
          existing.lastSeenAt = Date.now()
          existing.transport = transport
          existing.connected = true
        } else {
          this.pairedDevices.push({
            id: deviceId || randomUUID(),
            name: deviceName || 'Mobile device',
            publicKeyFingerprint: normalizedFp,
            ...(identityPublicKeyB64 ? { identityPublicKeyB64 } : {}),
            ...(identityFingerprint ? { identityFingerprint } : {}),
            platform: devicePlatform || 'unknown',
            transport,
            connected: true,
            pairedAt: Date.now(),
            lastSeenAt: Date.now()
          })
        }
        void this.persistPairedDevices()
      },
      onDeviceDisconnected: ({ fingerprint, deviceId }) => {
        const existing = this.pairedDevices.find(
          (device) =>
            (deviceId && device.id === deviceId) || device.publicKeyFingerprint === fingerprint
        )
        if (existing) {
          existing.connected = false
          existing.transport = 'offline'
        }
      },
      onRegisterPush: async (input) => {
        const device = this.pairedDevices.find((item) => item.id === input.deviceId)
        if (device) {
          device.pushRegistered = true
          void this.persistPairedDevices()
        }
        await this.deps.registerPushDevice(this.hostId, input)
        return { ok: true }
      },
      onUnregisterPush: async (deviceId) => {
        const device = this.pairedDevices.find((item) => item.id === deviceId)
        if (device) {
          device.pushRegistered = false
          void this.persistPairedDevices()
        }
        return { ok: true }
      },
      onLog: (message) => remoteCompanionLog.info(message)
    }
  }

  private ensureLiveEventBridge(): void {
    if (this.liveEventDisposer || !this.settings.enabled || !this.activeEngine) return
    const publish: CompanionLiveEventPublish = (sessionId, type, payload) => {
      this.activeEngine?.publish(sessionId, type, payload)
    }
    if (this.deps.subscribeLiveEvents) {
      this.liveEventDisposer = this.deps.subscribeLiveEvents(publish)
      return
    }
    const hostIdHash = hashHostId(this.hostId)
    this.liveEventDisposer = attachDesktopLiveEventBridge({
      transport: this.runtimeTransport,
      publish,
      onTaskUpdated:
        typeof sessionOrchestrationModule?.onTaskUpdated === 'function'
          ? (listener) => sessionOrchestrationModule.onTaskUpdated(listener)
          : undefined,
      onZeroKnowledgeWake: (signal) => {
        // Only trigger APNs/FCM wake when no mobile client is actively connected in foreground (L084).
        const connectedCount = this.activeEngine?.getConnectedClientCount() ?? 0
        if (connectedCount > 0 && signal.eventKind !== 'badge_clear') return
        const hasPushDevice = this.pairedDevices.some((d) => !d.revokedAt && d.pushRegistered)
        if (!hasPushDevice) return
        void this.deps.dispatchPushWake({
          hostId: this.hostId,
          hostIdHash,
          signal
        })
      },
      onError: (message, error) =>
        remoteCompanionLog.warn(message, {
          error: error instanceof Error ? error.message : String(error)
        })
    })
  }

  private stopLiveEventBridge(): void {
    const dispose = this.liveEventDisposer
    this.liveEventDisposer = null
    dispose?.()
  }

  private async syncTransports(): Promise<void> {
    if (!this.settings.enabled || !this.hostKeyPair) return
    if (this.settings.lanEnabled) {
      if (this.relayOnlyEngine) {
        this.relayOnlyEngine.closeAllClients()
        this.relayOnlyEngine = null
      }
      await this.startLanListener()
    } else {
      await this.stopLanListener()
      if (this.settings.relayEnabled && !this.relayOnlyEngine) {
        this.relayOnlyEngine = this.deps.createEngine(this.buildEngineOptions())
      } else if (!this.settings.relayEnabled && this.relayOnlyEngine) {
        this.relayOnlyEngine.closeAllClients()
        this.relayOnlyEngine = null
      }
    }
    if (this.activeEngine) this.ensureLiveEventBridge()
    else this.stopLiveEventBridge()
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (this.loading) return await this.loading
    this.loading = (async () => {
      await this.deps.storage.waitForReady()
      this.settings = normalizeRemoteCompanionSettings(
        this.deps.storage.getConfig(REMOTE_COMPANION_STORAGE_KEY)
      )
      const root = this.deps.resolveRootPath()
      if (!this.deps.secureStore.isAvailable(root)) {
        this.lastError = 'REMOTE_COMPANION_SECURE_STORE_UNAVAILABLE'
        this.loaded = true
        return
      }
      this.hostId =
        (await this.deps.secureStore.getValue(
          root,
          REMOTE_COMPANION_HOST_ID_REF,
          REMOTE_COMPANION_SECURE_STORE_PURPOSE
        )) ?? ''
      if (!this.hostId) {
        this.hostId = randomUUID()
        await this.deps.secureStore.setValue(
          root,
          REMOTE_COMPANION_HOST_ID_REF,
          this.hostId,
          REMOTE_COMPANION_SECURE_STORE_PURPOSE
        )
      }
      const keyEnvelope = await this.deps.secureStore.getValue(
        root,
        REMOTE_COMPANION_HOST_KEY_REF,
        REMOTE_COMPANION_SECURE_STORE_PURPOSE
      )
      if (keyEnvelope) this.hostKeyPair = await importCompanionPrivateKey(keyEnvelope)
      if (!this.hostKeyPair) {
        this.hostKeyPair = await generateCompanionKeyPair()
        await this.deps.secureStore.setValue(
          root,
          REMOTE_COMPANION_HOST_KEY_REF,
          await exportCompanionPrivateKey(this.hostKeyPair),
          REMOTE_COMPANION_SECURE_STORE_PURPOSE
        )
      }
      const devices = await this.deps.secureStore.getValue(
        root,
        PAIRED_DEVICES_REF,
        REMOTE_COMPANION_SECURE_STORE_PURPOSE
      )
      const parsedDevices = devices
        ? (JSON.parse(devices) as Array<Partial<PairedMobileDevice>>)
        : []
      this.pairedDevices = Array.isArray(parsedDevices)
        ? parsedDevices.map((item) => normalizePairedDevice(item))
        : []
      // Keep reference to RELAY_ROOM_REF if persisted previously
      void RELAY_ROOM_REF
      this.loaded = true
    })().finally(() => {
      this.loading = null
    })
    return await this.loading
  }

  private async persistSettings(): Promise<void> {
    const result = await this.deps.storage.saveConfigDurable(
      REMOTE_COMPANION_STORAGE_KEY,
      this.settings
    )
    if (!result.success) throw new Error('REMOTE_COMPANION_SETTINGS_NOT_SAVED')
  }

  private async persistPairedDevices(): Promise<void> {
    await this.deps.secureStore.setValue(
      this.deps.resolveRootPath(),
      PAIRED_DEVICES_REF,
      JSON.stringify(this.pairedDevices),
      REMOTE_COMPANION_SECURE_STORE_PURPOSE
    )
  }

  private async startLanListener(): Promise<void> {
    if (this.server || !this.settings.enabled || !this.settings.lanEnabled || !this.hostKeyPair)
      return
    try {
      const advertisedHost = resolveLanAddress()
      this.server = await this.deps.startServer({
        ...this.buildEngineOptions(),
        port: this.deps.listenPortOverride ?? this.settings.port,
        bindAddress: '0.0.0.0',
        advertisedHost
      })
      if (this.deps.enableMdns !== false) {
        this.mdnsHandle = startCompanionMdnsAdvertiser(
          {
            serviceName: '_tuff-companion._tcp.local',
            hostId: this.hostId,
            hostName: os.hostname() || 'Tuff Desktop',
            address: advertisedHost,
            port: this.server.port
          },
          { bindSocket: this.deps.listenPortOverride !== 0 }
        )
      }
      this.lastError = undefined
    } catch (error) {
      this.lastError = formatListenError(error)
      remoteCompanionLog.warn('Remote companion listener failed to start', {
        error: this.lastError
      })
    }
  }

  private stopRelayClient(): void {
    if (this.relayRenewTimer) {
      clearTimeout(this.relayRenewTimer)
      this.relayRenewTimer = null
    }
    const relay = this.relayClient
    this.relayClient = null
    this.relayEndpoint = null
    this.activeRelayRoom = null
    if (relay) relay.close()
  }

  private async stopLanListener(): Promise<void> {
    const mdns = this.mdnsHandle
    this.mdnsHandle = null
    if (mdns) await mdns.stop()
    const server = this.server
    this.server = null
    if (server) await server.close()
  }

  private async stopAllTransports(): Promise<void> {
    this.stopLiveEventBridge()
    this.stopRelayClient()
    this.activePairing = null
    if (this.relayOnlyEngine) {
      this.relayOnlyEngine.closeAllClients()
      this.relayOnlyEngine = null
    }
    await this.stopLanListener()
    for (const device of this.pairedDevices) {
      device.connected = false
      device.transport = 'offline'
    }
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    const transport =
      this.deps.transport ??
      (ctx && (ctx.runtime || ctx.app)
        ? (resolveMainRuntime(ctx, 'RemoteCompanionModule.onInit')
            .transport as unknown as RemoteCompanionTransport)
        : null)
    this.runtimeTransport = transport
    if (!transport) return
    this.disposers.push(
      transport.on(RemoteCompanionEvents.getState, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureLoaded()
        return this.getState()
      }) as never),
      transport.on(RemoteCompanionEvents.setEnabled, (async (
        payload: { enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setEnabled(payload?.enabled === true)
      }) as never),
      transport.on(RemoteCompanionEvents.setLanEnabled, (async (
        payload: { enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setLanEnabled(payload?.enabled === true)
      }) as never),
      transport.on(RemoteCompanionEvents.setRelayEnabled, (async (
        payload: { enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setRelayEnabled(payload?.enabled === true)
      }) as never),
      transport.on(RemoteCompanionEvents.setPort, (async (
        payload: { port: number },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setPort(payload?.port)
      }) as never),
      transport.on(RemoteCompanionEvents.createPairing, (async (
        payload: { expiresInMs?: number },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.createPairing(payload?.expiresInMs)
      }) as never),
      transport.on(RemoteCompanionEvents.revokeDevice, (async (
        payload: { deviceId: string },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.revokeDevice(String(payload?.deviceId ?? ''))
      }) as never),
      transport.on(RemoteCompanionEvents.rotateHostKey, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.rotateHostKey()
      }) as never)
    )
  }
}

export const remoteCompanionModule = new RemoteCompanionModule()
