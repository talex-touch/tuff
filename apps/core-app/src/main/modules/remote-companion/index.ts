import os from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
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
import { useMainStorage, waitForMainStorageReady } from '../storage'
import { startCompanionServer, type CompanionServerHandle } from './companion-server'
import { createOrchestrationSessionAdapter } from './session-adapter'
import { assertHostOwned } from './security'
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
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000

export interface RemoteCompanionTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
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
  startServer?: typeof startCompanionServer
  listenPortOverride?: number
}

function getPlatform(): PairingPayload['platform'] {
  if (process.platform === 'darwin' || process.platform === 'win32') return process.platform
  return 'linux'
}

function mintPairingCode(): string {
  return String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0')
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
    platform: typeof raw.platform === 'string' && raw.platform ? raw.platform : 'unknown',
    transport:
      raw.transport === 'lan' || raw.transport === 'relay' || raw.transport === 'offline'
        ? raw.transport
        : 'offline',
    connected: false,
    pairedAt: typeof raw.pairedAt === 'number' ? raw.pairedAt : Date.now(),
    ...(typeof raw.lastSeenAt === 'number' ? { lastSeenAt: raw.lastSeenAt } : {}),
    ...(typeof raw.revokedAt === 'number' ? { revokedAt: raw.revokedAt } : {})
  }
}

export class RemoteCompanionModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('RemoteCompanion')

  private readonly deps: Required<
    Omit<RemoteCompanionModuleDeps, 'transport' | 'listenPortOverride'>
  > & {
    transport?: RemoteCompanionTransport
    listenPortOverride?: number
  }
  private disposers: Array<() => void> = []
  private settings: RemoteCompanionSettings = { ...DEFAULT_REMOTE_COMPANION_SETTINGS }
  private server: CompanionServerHandle | null = null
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
      startServer: deps.startServer ?? startCompanionServer,
      listenPortOverride: deps.listenPortOverride
    }
  }

  getState(): RemoteCompanionState {
    return {
      enabled: this.settings.enabled,
      lanEnabled: this.settings.lanEnabled,
      relayEnabled: this.settings.relayEnabled,
      running: this.server !== null,
      port: this.server?.port ?? this.settings.port,
      endpoint: this.server?.url ?? null,
      relayEndpoint: null,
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
    if (this.settings.enabled) await this.startListener()
    else await this.stopListener()
    return this.getState()
  }

  async setLanEnabled(enabled: boolean): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.lanEnabled = enabled === true
    await this.persistSettings()
    if (this.settings.enabled && this.settings.lanEnabled) await this.startListener()
    else await this.stopListener()
    return this.getState()
  }

  async setRelayEnabled(enabled: boolean): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.relayEnabled = enabled === true
    await this.persistSettings()
    return this.getState()
  }

  async setPort(port: number): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    this.settings.port = resolveRemoteCompanionPort(port)
    await this.persistSettings()
    await this.stopListener()
    if (this.settings.enabled && this.settings.lanEnabled) await this.startListener()
    return this.getState()
  }

  async createPairing(expiresInMs = DEFAULT_PAIRING_TTL_MS): Promise<ActivePairingSession> {
    await this.ensureLoaded()
    if (!this.settings.enabled || !this.server || !this.hostKeyPair)
      throw new Error('REMOTE_COMPANION_NOT_RUNNING')
    const roomId = randomUUID()
    const pairingCode = mintPairingCode()
    const expiresAt = Date.now() + Math.max(30_000, Math.min(expiresInMs, 15 * 60 * 1000))
    const payload: PairingPayload = {
      v: 1,
      hostId: this.hostId,
      hostName: os.hostname() || 'Tuff Desktop',
      platform: getPlatform(),
      lanUrl: this.server.url,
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
      lanUrl: this.server.url
    }
    this.activePairing = active
    this.server.setPairing({ roomId, pairingCode, expiresAt })
    return active
  }

  async revokeDevice(deviceId: string): Promise<RemoteCompanionState> {
    await this.ensureLoaded()
    const device = this.pairedDevices.find((item) => item.id === deviceId)
    if (device) {
      device.revokedAt = Date.now()
      device.connected = false
      device.transport = 'offline'
      this.server?.disconnectDevice(device.publicKeyFingerprint)
    }
    await this.persistPairedDevices()
    return this.getState()
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.registerTransportHandlers(ctx)
    void this.ensureLoaded().then(async () => {
      if (this.settings.enabled && this.settings.lanEnabled) await this.startListener()
    })
  }

  async onDestroy(): Promise<void> {
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    await this.stopListener()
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

  private async startListener(): Promise<void> {
    if (this.server || !this.settings.enabled || !this.settings.lanEnabled || !this.hostKeyPair)
      return
    try {
      this.server = await this.deps.startServer({
        hostId: this.hostId,
        hostName: os.hostname() || 'Tuff Desktop',
        platform: getPlatform(),
        hostKeyPair: this.hostKeyPair,
        port: this.deps.listenPortOverride ?? this.settings.port,
        bindAddress: '0.0.0.0',
        advertisedHost: resolveLanAddress(),
        adapter: createOrchestrationSessionAdapter(),
        isDeviceRevoked: (fingerprint) =>
          this.pairedDevices.some(
            (device) =>
              device.publicKeyFingerprint === fingerprint && typeof device.revokedAt === 'number'
          ),
        onDevicePaired: ({ publicKeyB64, fingerprint }) => {
          const normalizedFp = fingerprint || formatKeyFingerprint(publicKeyB64)
          const existing = this.pairedDevices.find(
            (device) => device.publicKeyFingerprint === normalizedFp
          )
          if (existing) {
            if (typeof existing.revokedAt === 'number') {
              this.server?.disconnectDevice(normalizedFp)
              return
            }
            existing.lastSeenAt = Date.now()
            existing.transport = 'lan'
            existing.connected = true
          } else {
            this.pairedDevices.push({
              id: randomUUID(),
              name: 'Mobile device',
              publicKeyFingerprint: normalizedFp,
              platform: 'unknown',
              transport: 'lan',
              connected: true,
              pairedAt: Date.now(),
              lastSeenAt: Date.now()
            })
          }
          void this.persistPairedDevices()
        },
        onDeviceDisconnected: ({ fingerprint }) => {
          const existing = this.pairedDevices.find(
            (device) => device.publicKeyFingerprint === fingerprint
          )
          if (existing) {
            existing.connected = false
            existing.transport = 'offline'
          }
        },
        onLog: (message) => remoteCompanionLog.info(message)
      })
      this.lastError = undefined
    } catch (error) {
      this.lastError = formatListenError(error)
      remoteCompanionLog.warn('Remote companion listener failed to start', {
        error: this.lastError
      })
    }
  }

  private async stopListener(): Promise<void> {
    const server = this.server
    this.server = null
    this.activePairing = null
    for (const device of this.pairedDevices) {
      device.connected = false
      device.transport = 'offline'
    }
    if (server) await server.close()
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    const transport =
      this.deps.transport ??
      (ctx && (ctx.runtime || ctx.app)
        ? (resolveMainRuntime(ctx, 'RemoteCompanionModule.onInit')
            .transport as unknown as RemoteCompanionTransport)
        : null)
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
      }) as never)
    )
  }
}

export const remoteCompanionModule = new RemoteCompanionModule()
