import type { MaybePromise, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { ITouchEvent } from '@talex-touch/utils/eventbus'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  EvictedDeviceInfo,
  SyncItemInput,
  SyncItemOutput
} from '@talex-touch/utils/types/cloud-sync'
import type { PluginStorageUpdatedEvent, TalexEvents } from '../../core/eventbus/touch-event'
import type { TouchPlugin } from '../plugin/plugin'
import type { StorageSyncSnapshot } from './sync-payload-wire'
import { createHash } from 'node:crypto'
import { CloudSyncError, CloudSyncSDK, StorageList } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { appSettingOriginData } from '@talex-touch/utils/common/storage/entity/app-settings'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { SyncEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { touchEventBus, TalexEvents as TouchEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { BaseModule } from '../abstract-base-module'
import { getAuthToken, getCloudSyncAuth, getDeviceId, subscribeAuthState } from '../auth'
import {
  applyConversationSyncDeletion,
  applyConversationSyncSnapshot,
  clearConversationSyncState,
  getConversation,
  getConversationSyncState,
  isConversationSyncEligible,
  listConversationIdsForSync,
  listConversationSyncStates,
  normalizeConversationSyncSnapshot,
  subscribeConversationMutations,
  toConversationSyncSnapshot
} from '../conversation/conversation-store'
import { getRuntimeNexusBaseUrl } from '../nexus/runtime-base'
import { operationalErrorService } from '../observability'
import { pluginModule } from '../plugin/plugin-module'
import {
  getMainConfig,
  getConfig as getMainStorageConfig,
  saveConfig,
  saveMainConfig,
  storageModule,
  subscribeMainConfig
} from '../storage'
import {
  setConflictArchiveRootPath,
  syncConflictArchive,
  type SyncConflictRecord,
  type SyncConflictResolutionStrategy,
  type SyncConflictResolveResult
} from './conflict-archive'
import {
  assertSyncPayloadLocalOnlySafe,
  SYNC_ALLOWED_STORAGE_KEYS,
  SYNC_LOCAL_ONLY_VIOLATION_CODE
} from './local-only-guard'
import {
  encryptSyncPayload,
  getSyncPayloadKeyRegistration,
  getSyncPayloadKeyringStatus,
  markSyncPayloadKeyRegistered,
  reencryptSnapshotsBatchWithActiveKey,
  reencryptSnapshotWithActiveKey,
  revokeCompromisedKeyId,
  rotateSyncPayloadKey,
  setSyncPayloadCryptoRootPath,
  type SyncPayloadKeyRevocationResult,
  type SyncPayloadKeyRotationResult
} from './sync-payload-crypto'
import {
  buildBlobSyncItem,
  buildDeletedSyncItem,
  buildSyncItemFromSnapshot,
  extractContentHash,
  extractQualifiedName,
  resolveEncryptedPayloadText,
  restoreLocalAppSettings,
  STORAGE_ITEM_PREFIX,
  STORAGE_ITEM_TYPE,
  syncableAppSettings
} from './sync-payload-wire'

const syncLog = getLogger('sync')

const PLUGIN_SYNC_QUALIFIED_PREFIX = 'plugin::'
const PLUGIN_SYNC_ALL_SCOPE = `${PLUGIN_SYNC_QUALIFIED_PREFIX}__all__`
const CONVERSATION_SYNC_QUALIFIED_PREFIX = 'conversation::'
const CONVERSATION_SYNC_ALL_SCOPE = `${CONVERSATION_SYNC_QUALIFIED_PREFIX}__all__`

const AUTO_PULL_TASK_ID = 'main.sync.auto-pull'
const AUTO_PULL_INTERVAL_MINUTES = 10
const PUSH_DEBOUNCE_MS = 10_000
const LARGE_BLOB_BATCH_MS = 60_000
const LARGE_PAYLOAD_THRESHOLD_BYTES = 64 * 1024
const CHUNKED_PAYLOAD_THRESHOLD_BYTES = 1024 * 1024
const SYNC_BLOB_CHUNK_SIZE = 1024 * 1024
const STARTUP_PULL_TIMEOUT_MS = 8_000
const NORMAL_PULL_TIMEOUT_MS = 20_000
const RETRY_BACKOFF_MS = [5_000, 30_000, 120_000, 300_000, 600_000] as const

const SYNC_STORAGE_KEYS = [...SYNC_ALLOWED_STORAGE_KEYS]

const MAX_EVICTION_HISTORY = 20

export interface SyncEvictionNotice {
  devices: EvictedDeviceInfo[]
  detectedAt: string
  selfEvicted: boolean
  currentDeviceId: string | null
}

export type SyncGovernanceEvent =
  | { type: 'devices-evicted'; notice: SyncEvictionNotice }
  | { type: 'conflicts-detected'; conflicts: SyncConflictRecord[]; detectedAt: string }
  | { type: 'conflict-updated'; conflict: SyncConflictRecord }
  | { type: 'conflict-resolved'; result: SyncConflictResolveResult }
  | { type: 'key-rotated'; rotation: SyncPayloadKeyRotationResult }
  | { type: 'key-revoked'; revocation: SyncPayloadKeyRevocationResult }

export type SyncGovernanceEventListener = (event: SyncGovernanceEvent) => void

const governanceListeners = new Set<SyncGovernanceEventListener>()
const evictedDeviceHistory: SyncEvictionNotice[] = []

function emitSyncGovernanceEvent(event: SyncGovernanceEvent): void {
  for (const listener of governanceListeners) {
    try {
      listener(event)
    } catch (error) {
      syncLog.warn('Sync governance listener threw an error', { error, meta: { type: event.type } })
    }
  }
}

export function subscribeSyncGovernanceEvents(listener: SyncGovernanceEventListener): () => void {
  governanceListeners.add(listener)
  return () => {
    governanceListeners.delete(listener)
  }
}

export function getEvictedDevicesState(): SyncEvictionNotice[] {
  return cloneValue(evictedDeviceHistory)
}

export function clearEvictedDevicesState(): void {
  evictedDeviceHistory.length = 0
}

type SyncPreferenceState = typeof appSettingOriginData.sync

type SyncRuntimeStatus = SyncPreferenceState['status']

type SyncBlockedReason = SyncPreferenceState['blockedReason']

const DEFAULT_SYNC_PREFERENCE: SyncPreferenceState = JSON.parse(
  JSON.stringify(appSettingOriginData.sync)
) as SyncPreferenceState

const pollingService = PollingService.getInstance()

const textEncoder = new TextEncoder()
const dirtyStorages = new Set<string>()
const pendingBlobStorages = new Set<string>()
const storageMutationVersion = new Map<string, number>()
const knownPluginQualifiedNames = new Set<string>()
const storageWatchers = new Map<string, () => void>()
const remoteApplyInFlight = new Set<string>()
const lastSyncedSnapshots = new Map<string, unknown>()
const lastSyncedPluginHashes = new Map<string, string>()

let started = false
let sdk: CloudSyncSDK | null = null
let sdkBaseUrl = ''
let sdkController: AbortController | null = null
let sdkSignal: AbortSignal | null = null
let pullPromise: Promise<boolean> | null = null
let pushPromise: Promise<boolean> | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null
let blobBatchTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let pluginStorageListenerBound = false
let conversationMutationCleanup: (() => void) | null = null
let transport: ITuffTransportMain | null = null
let syncEnabledWatcherCleanup: (() => void) | null = null
let authStateCleanup: (() => void) | null = null
let syncPayloadKeyRegistrationPromise: Promise<void> | null = null
let syncPreferenceWriteDepth = 0

function isSyncTestEnvironment(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'
}

export const __syncMigrationTestHooks = {
  resetDirtyStateForTest(): void {
    if (!isSyncTestEnvironment()) return
    dirtyStorages.clear()
    pendingBlobStorages.clear()
    storageMutationVersion.clear()
    clearPushTimers()
    setQueueDepthByBuffers()
  },
  markB64PayloadAppliedForTest(qualifiedName: string): void {
    if (!isSyncTestEnvironment()) return
    markB64MigrationPayloadForRepush(qualifiedName)
  },
  isDirtyForTest(qualifiedName: string): boolean {
    if (!isSyncTestEnvironment()) return false
    return dirtyStorages.has(qualifiedName)
  },
  hasScheduledPushForTest(): boolean {
    if (!isSyncTestEnvironment()) return false
    return Boolean(pushTimer)
  },
  async applyPulledStorageItemsForTest(
    items: SyncItemOutput[],
    client: CloudSyncSDK
  ): Promise<number> {
    if (!isSyncTestEnvironment()) return 0
    return await applyPulledStorageItems(items, client)
  },
  async collectStorageSnapshotsForTest(
    qualifiedNames?: Iterable<string>
  ): Promise<StorageSyncSnapshot[]> {
    if (!isSyncTestEnvironment()) return []
    return await collectStorageSnapshots(qualifiedNames)
  },
  handleDevicesEvictedForTest(
    devices: EvictedDeviceInfo[],
    currentDeviceId: string | null = null
  ): SyncEvictionNotice | null {
    if (!isSyncTestEnvironment()) return null
    return recordDevicesEvicted(devices, currentDeviceId)
  },
  archivePushConflictsForTest(
    conflicts: Array<{
      item_id: string
      server_updated_at: string
      server_device_id: string | null
    }>,
    localPayloads: Map<string, { qualifiedName: string; payload: unknown }>
  ): SyncConflictRecord[] {
    if (!isSyncTestEnvironment()) return []
    return archivePushConflicts(conflicts, localPayloads)
  },
  resetGovernanceStateForTest(): void {
    if (!isSyncTestEnvironment()) return
    syncConflictArchive.clear()
    evictedDeviceHistory.length = 0
    governanceListeners.clear()
  }
}

function isSyncStorageKey(name: string): boolean {
  return SYNC_STORAGE_KEYS.includes(name)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
async function sha256Blob(blob: Blob): Promise<string> {
  return createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // fall through
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

function normalizeStatus(value: unknown): SyncRuntimeStatus {
  if (value === 'idle' || value === 'syncing' || value === 'paused' || value === 'error') {
    return value
  }
  return DEFAULT_SYNC_PREFERENCE.status
}

function normalizeBlockedReason(value: unknown): SyncBlockedReason {
  if (value === '' || value === 'quota' || value === 'device' || value === 'auth') {
    return value
  }
  return DEFAULT_SYNC_PREFERENCE.blockedReason
}

function normalizeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeSyncPreference(value: unknown): SyncPreferenceState {
  if (!value || typeof value !== 'object') {
    return cloneValue(DEFAULT_SYNC_PREFERENCE)
  }
  const sync = value as Partial<SyncPreferenceState>
  return {
    enabled: typeof sync.enabled === 'boolean' ? sync.enabled : DEFAULT_SYNC_PREFERENCE.enabled,
    userOverridden:
      typeof sync.userOverridden === 'boolean'
        ? sync.userOverridden
        : DEFAULT_SYNC_PREFERENCE.userOverridden,
    autoEnabledAt:
      typeof sync.autoEnabledAt === 'string'
        ? sync.autoEnabledAt
        : DEFAULT_SYNC_PREFERENCE.autoEnabledAt,
    lastActivityAt:
      typeof sync.lastActivityAt === 'string'
        ? sync.lastActivityAt
        : DEFAULT_SYNC_PREFERENCE.lastActivityAt,
    lastPushAt:
      typeof sync.lastPushAt === 'string' ? sync.lastPushAt : DEFAULT_SYNC_PREFERENCE.lastPushAt,
    lastPullAt:
      typeof sync.lastPullAt === 'string' ? sync.lastPullAt : DEFAULT_SYNC_PREFERENCE.lastPullAt,
    status: normalizeStatus(sync.status),
    lastSuccessAt:
      typeof sync.lastSuccessAt === 'string'
        ? sync.lastSuccessAt
        : DEFAULT_SYNC_PREFERENCE.lastSuccessAt,
    lastErrorAt:
      typeof sync.lastErrorAt === 'string' ? sync.lastErrorAt : DEFAULT_SYNC_PREFERENCE.lastErrorAt,
    lastErrorCode:
      typeof sync.lastErrorCode === 'string'
        ? sync.lastErrorCode
        : DEFAULT_SYNC_PREFERENCE.lastErrorCode,
    lastErrorMessage:
      typeof sync.lastErrorMessage === 'string'
        ? sync.lastErrorMessage
        : DEFAULT_SYNC_PREFERENCE.lastErrorMessage,
    consecutiveFailures: normalizeNumber(
      sync.consecutiveFailures,
      DEFAULT_SYNC_PREFERENCE.consecutiveFailures
    ),
    queueDepth: normalizeNumber(sync.queueDepth, DEFAULT_SYNC_PREFERENCE.queueDepth),
    nextPullAt:
      typeof sync.nextPullAt === 'string' ? sync.nextPullAt : DEFAULT_SYNC_PREFERENCE.nextPullAt,
    cursor: normalizeNumber(sync.cursor, DEFAULT_SYNC_PREFERENCE.cursor),
    opSeq: normalizeNumber(sync.opSeq, DEFAULT_SYNC_PREFERENCE.opSeq),
    lastConflictAt:
      typeof sync.lastConflictAt === 'string'
        ? sync.lastConflictAt
        : DEFAULT_SYNC_PREFERENCE.lastConflictAt,
    lastConflictCount: normalizeNumber(
      sync.lastConflictCount,
      DEFAULT_SYNC_PREFERENCE.lastConflictCount
    ),
    blockedReason: normalizeBlockedReason(sync.blockedReason)
  }
}

function getSyncPreferenceState(): SyncPreferenceState {
  const appSettings = getMainConfig(StorageList.APP_SETTING) as AppSetting
  return normalizeSyncPreference(appSettings.sync)
}

function updateSyncPreferenceState(patch: Partial<SyncPreferenceState>): SyncPreferenceState {
  const appSettings = getMainConfig(StorageList.APP_SETTING) as AppSetting
  const current = normalizeSyncPreference(appSettings.sync)
  let changed = false
  for (const key in patch) {
    const typedKey = key as keyof SyncPreferenceState
    if (!Object.is(current[typedKey], patch[typedKey])) {
      changed = true
      break
    }
  }
  if (!changed) {
    return current
  }

  const next = { ...current, ...patch }
  appSettings.sync = next
  syncPreferenceWriteDepth += 1
  try {
    saveMainConfig(StorageList.APP_SETTING, appSettings)
  } finally {
    syncPreferenceWriteDepth -= 1
  }
  return next
}

function nowIso(): string {
  return new Date().toISOString()
}

function setSyncStatus(status: SyncRuntimeStatus): void {
  updateSyncPreferenceState({ status })
}

function setSyncQueueDepth(depth: number): void {
  updateSyncPreferenceState({ queueDepth: Math.max(0, Math.floor(depth)) })
}

function setNextPullAt(value: string): void {
  updateSyncPreferenceState({ nextPullAt: value })
}

function setSyncCursor(cursor: number): void {
  updateSyncPreferenceState({ cursor: Math.max(0, Math.floor(cursor)) })
}

function markSyncPushSuccess(): void {
  const stamp = nowIso()
  updateSyncPreferenceState({
    lastPushAt: stamp,
    lastSuccessAt: stamp,
    lastActivityAt: stamp,
    status: 'idle',
    lastErrorAt: '',
    lastErrorCode: '',
    lastErrorMessage: '',
    blockedReason: '',
    consecutiveFailures: 0
  })
}

function markSyncPullSuccess(): void {
  const stamp = nowIso()
  updateSyncPreferenceState({
    lastPullAt: stamp,
    lastSuccessAt: stamp,
    lastActivityAt: stamp,
    status: 'idle',
    lastErrorAt: '',
    lastErrorCode: '',
    lastErrorMessage: '',
    blockedReason: '',
    consecutiveFailures: 0
  })
}

function markSyncConflict(count: number): void {
  if (count <= 0) {
    return
  }
  updateSyncPreferenceState({
    lastConflictAt: nowIso(),
    lastConflictCount: count
  })
}

function clearSyncError(): void {
  updateSyncPreferenceState({
    status: 'idle',
    lastErrorAt: '',
    lastErrorCode: '',
    lastErrorMessage: '',
    blockedReason: '',
    consecutiveFailures: 0
  })
}

function markSyncError(payload: {
  code: string
  message: string
  blockedReason?: SyncBlockedReason
  status?: SyncRuntimeStatus
}): number {
  const sync = getSyncPreferenceState()
  const failures = Math.max(0, Math.floor(sync.consecutiveFailures || 0)) + 1
  updateSyncPreferenceState({
    status: payload.status ?? 'error',
    lastErrorAt: nowIso(),
    lastErrorCode: payload.code,
    lastErrorMessage: payload.message,
    blockedReason: payload.blockedReason ?? sync.blockedReason ?? '',
    consecutiveFailures: failures
  })
  return failures
}

function resolveAuthBaseUrl(): string {
  return getRuntimeNexusBaseUrl()
}

async function resolveAuthToken(): Promise<string | null> {
  return getAuthToken()
}

async function resolveDeviceId(): Promise<string | null> {
  return getDeviceId()
}

function resolveSdk(): CloudSyncSDK {
  const baseUrl = resolveAuthBaseUrl()
  if (sdk && sdkBaseUrl === baseUrl && !sdkSignal?.aborted) {
    return sdk
  }

  sdkController?.abort()
  sdkController = new AbortController()
  const auth = getCloudSyncAuth(baseUrl)
  sdkSignal = AbortSignal.any([auth.signal, sdkController.signal])
  sdkBaseUrl = baseUrl
  sdk = new CloudSyncSDK({
    baseUrl,
    getAuthToken: auth.getAuthToken,
    refreshAuthToken: auth.refreshAuthToken,
    signal: sdkSignal,
    timeoutMs: NORMAL_PULL_TIMEOUT_MS,
    getDeviceId: async () => {
      const deviceId = await resolveDeviceId()
      if (!deviceId) {
        throw new Error('DEVICE_ID_MISSING')
      }
      return deviceId
    },
    onHandshake: (response) => {
      const evicted = Array.isArray(response.evicted_devices)
        ? response.evicted_devices.filter(Boolean)
        : []
      if (evicted.length > 0) {
        void handleDevicesEvicted(evicted, response.device_id ?? null)
      }
    }
  })

  return sdk
}

async function ensureSyncPayloadKeyRegistered(client: CloudSyncSDK): Promise<void> {
  if (syncPayloadKeyRegistrationPromise) {
    return syncPayloadKeyRegistrationPromise
  }

  const operation = (async () => {
    try {
      const registration = await getSyncPayloadKeyRegistration()
      if (!registration) {
        return
      }
      await client.registerKey({
        key_type: registration.keyType,
        encrypted_key: registration.encryptedKey
      })
      await markSyncPayloadKeyRegistered(registration.keyId)
    } catch (error) {
      syncLog.warn('Failed to register sync payload keyring', {
        error
      })
    }
  })()

  syncPayloadKeyRegistrationPromise = operation
  try {
    await operation
  } finally {
    if (syncPayloadKeyRegistrationPromise === operation) syncPayloadKeyRegistrationPromise = null
  }
}

function recordDevicesEvicted(
  devices: EvictedDeviceInfo[],
  currentDeviceId: string | null
): SyncEvictionNotice | null {
  const count = devices.length
  if (!Number.isFinite(count) || count <= 0) {
    return null
  }
  const labels = devices
    .map((device) => {
      const name = typeof device.device_name === 'string' ? device.device_name.trim() : ''
      const platform = typeof device.platform === 'string' ? device.platform.trim() : ''
      return name || platform || 'unknown'
    })
    .filter((label) => label)
  const selfEvicted = Boolean(
    currentDeviceId && devices.some((device) => device.device_id === currentDeviceId)
  )
  const notice: SyncEvictionNotice = {
    devices: cloneValue(devices),
    detectedAt: nowIso(),
    selfEvicted,
    currentDeviceId
  }

  evictedDeviceHistory.unshift(notice)
  if (evictedDeviceHistory.length > MAX_EVICTION_HISTORY) {
    evictedDeviceHistory.length = MAX_EVICTION_HISTORY
  }

  syncLog.warn('Sync evicted device(s)', {
    meta: { count, devices: labels, selfEvicted }
  })

  emitSyncGovernanceEvent({ type: 'devices-evicted', notice: cloneValue(notice) })

  if (selfEvicted) {
    markSyncError({
      code: 'DEVICE_EVICTED',
      message: resolveSyncPublicMessage('device'),
      blockedReason: 'device',
      status: 'paused'
    })
  }

  return notice
}

async function handleDevicesEvicted(
  devices: EvictedDeviceInfo[],
  handshakeDeviceId: string | null
): Promise<SyncEvictionNotice | null> {
  const currentDeviceId = handshakeDeviceId ?? (await resolveDeviceId().catch(() => null))
  return recordDevicesEvicted(devices, currentDeviceId)
}

function archivePushConflicts(
  conflicts: Array<{ item_id: string; server_updated_at: string; server_device_id: string | null }>,
  localPayloads: Map<string, { qualifiedName: string; payload: unknown }>
): SyncConflictRecord[] {
  const recorded: SyncConflictRecord[] = []
  const detectedAt = nowIso()

  for (const conflict of conflicts) {
    const localEntry = localPayloads.get(conflict.item_id)
    const qualifiedName =
      localEntry?.qualifiedName ??
      (conflict.item_id.startsWith(STORAGE_ITEM_PREFIX)
        ? conflict.item_id.slice(STORAGE_ITEM_PREFIX.length)
        : conflict.item_id)
    let localSnapshot: unknown = localEntry?.payload
    if (localSnapshot === undefined && isSyncStorageKey(qualifiedName)) {
      const current = getMainStorageConfig(qualifiedName)
      localSnapshot =
        qualifiedName === StorageList.APP_SETTING && current && typeof current === 'object'
          ? syncableAppSettings(current)
          : current
    }
    const record = syncConflictArchive.recordConflict({
      itemId: conflict.item_id,
      qualifiedName,
      localSnapshot: localSnapshot ?? null,
      remoteSnapshot: null,
      serverUpdatedAt: conflict.server_updated_at,
      serverDeviceId: conflict.server_device_id ?? null,
      detectedAt
    })
    recorded.push(record)
  }

  if (recorded.length > 0) {
    emitSyncGovernanceEvent({
      type: 'conflicts-detected',
      conflicts: cloneValue(recorded),
      detectedAt
    })
  }

  return recorded
}

export function listSyncConflicts(options?: { includeResolved?: boolean }): SyncConflictRecord[] {
  return syncConflictArchive.listConflicts(options)
}

export async function resolveSyncConflict(
  id: string,
  strategy: SyncConflictResolutionStrategy,
  mergedPayload?: unknown
): Promise<SyncConflictResolveResult> {
  const resolution = syncConflictArchive.resolveConflict(id, strategy, mergedPayload)
  const { qualifiedName, resolvedPayload } = resolution

  if (isSyncStorageKey(qualifiedName)) {
    if (resolvedPayload && typeof resolvedPayload === 'object' && !Array.isArray(resolvedPayload)) {
      assertSyncPayloadLocalOnlySafe({
        qualifiedName,
        payload: resolvedPayload,
        allowedStorageKeys: SYNC_STORAGE_KEYS
      })
      const toSave =
        qualifiedName === StorageList.APP_SETTING
          ? restoreLocalAppSettings(
              resolvedPayload as Record<string, unknown>,
              getMainConfig(StorageList.APP_SETTING) as unknown as Record<string, unknown>
            )
          : (resolvedPayload as Record<string, unknown>)

      remoteApplyInFlight.add(qualifiedName)
      try {
        const saved = saveConfig(qualifiedName, toSave, false, true, undefined, undefined)
        if (!saved.success) {
          throw Object.assign(new Error('Storage write failed during conflict resolution'), {
            code: 'SYNC_APPLY_FAILED'
          })
        }
      } finally {
        remoteApplyInFlight.delete(qualifiedName)
      }

      if (strategy === 'accept_remote') {
        lastSyncedSnapshots.set(qualifiedName, cloneValue(toSave))
        dirtyStorages.delete(qualifiedName)
        pendingBlobStorages.delete(qualifiedName)
        setQueueDepthByBuffers()
      } else {
        dirtyStorages.add(qualifiedName)
        storageMutationVersion.set(
          qualifiedName,
          (storageMutationVersion.get(qualifiedName) ?? 0) + 1
        )
        setQueueDepthByBuffers()
        if (started) {
          scheduleDebouncedPush()
        }
      }
    }
  } else if (isPluginStorageQualifiedName(qualifiedName)) {
    const local = getPluginStorageContent(qualifiedName)
    if (local && resolvedPayload && typeof resolvedPayload === 'object') {
      assertSyncPayloadLocalOnlySafe({
        qualifiedName,
        payload: resolvedPayload,
        allowedStorageKeys: SYNC_STORAGE_KEYS
      })
      remoteApplyInFlight.add(qualifiedName)
      try {
        const result = local.plugin.savePluginFile(local.fileName, resolvedPayload, {
          broadcast: false
        })
        if (!result.success) {
          throw Object.assign(new Error(result.error || 'Plugin storage write failed'), {
            code: 'SYNC_APPLY_FAILED'
          })
        }
      } finally {
        remoteApplyInFlight.delete(qualifiedName)
      }

      if (strategy === 'accept_remote') {
        dirtyStorages.delete(qualifiedName)
        pendingBlobStorages.delete(qualifiedName)
        setQueueDepthByBuffers()
      } else {
        dirtyStorages.add(qualifiedName)
        setQueueDepthByBuffers()
        if (started) {
          scheduleDebouncedPush()
        }
      }
    }
  } else if (isConversationQualifiedName(qualifiedName)) {
    const conversationId = parseConversationQualifiedName(qualifiedName)
    if (conversationId && resolvedPayload && typeof resolvedPayload === 'object') {
      const normalized = normalizeConversationSyncSnapshot(resolvedPayload)
      if (normalized) {
        remoteApplyInFlight.add(qualifiedName)
        try {
          await applyConversationSyncSnapshot(normalized)
        } finally {
          remoteApplyInFlight.delete(qualifiedName)
        }
      }
      if (strategy === 'accept_remote') {
        dirtyStorages.delete(qualifiedName)
        pendingBlobStorages.delete(qualifiedName)
        setQueueDepthByBuffers()
      } else {
        dirtyStorages.add(qualifiedName)
        setQueueDepthByBuffers()
        if (started) {
          scheduleDebouncedPush()
        }
      }
    }
  }

  emitSyncGovernanceEvent({ type: 'conflict-resolved', result: cloneValue(resolution) })
  return resolution
}

export async function rotateSyncEncryptionKey(options?: {
  reencryptNow?: boolean
}): Promise<SyncPayloadKeyRotationResult> {
  const rotation = await rotateSyncPayloadKey()

  if (started && (await canRunSync())) {
    const client = resolveSdk()
    const registration = await getSyncPayloadKeyRegistration()
    if (registration) {
      await client.rotateKey({
        key_type: registration.keyType,
        encrypted_key: registration.encryptedKey
      })
      await markSyncPayloadKeyRegistered(registration.keyId)
    }
  }

  for (const key of SYNC_STORAGE_KEYS) {
    dirtyStorages.add(key)
  }
  dirtyStorages.add(PLUGIN_SYNC_ALL_SCOPE)
  dirtyStorages.add(CONVERSATION_SYNC_ALL_SCOPE)
  setQueueDepthByBuffers()

  emitSyncGovernanceEvent({ type: 'key-rotated', rotation: cloneValue(rotation) })

  if (options?.reencryptNow && started) {
    await performPush('manual', true)
  } else if (started) {
    scheduleDebouncedPush()
  }

  return rotation
}

export async function revokeSyncEncryptionKey(
  oldKid: string
): Promise<SyncPayloadKeyRevocationResult> {
  const revocation = await revokeCompromisedKeyId(oldKid)
  emitSyncGovernanceEvent({ type: 'key-revoked', revocation: cloneValue(revocation) })
  return revocation
}

export {
  getSyncPayloadKeyringStatus,
  reencryptSnapshotsBatchWithActiveKey,
  reencryptSnapshotWithActiveKey
}

function markB64MigrationPayloadForRepush(qualifiedName: string): void {
  dirtyStorages.add(qualifiedName)
  setQueueDepthByBuffers()
  scheduleDebouncedPush()
}

function setQueueDepthByBuffers(): void {
  const total = dirtyStorages.size + pendingBlobStorages.size
  setSyncQueueDepth(total)
}

function clearPushTimers(): void {
  if (pushTimer) {
    clearTimeout(pushTimer)
    pushTimer = null
  }
  if (blobBatchTimer) {
    clearTimeout(blobBatchTimer)
    blobBatchTimer = null
  }
}

function clearRetryTimer(): void {
  if (!retryTimer) {
    return
  }
  clearTimeout(retryTimer)
  retryTimer = null
}

function scheduleDebouncedPush(): void {
  if (pushTimer) {
    clearTimeout(pushTimer)
  }
  pushTimer = setTimeout(() => {
    pushTimer = null
    void performPush('debounce')
  }, PUSH_DEBOUNCE_MS)
}

function scheduleBlobBatchPush(): void {
  if (!pendingBlobStorages.size) {
    return
  }
  if (blobBatchTimer) {
    return
  }
  blobBatchTimer = setTimeout(() => {
    blobBatchTimer = null
    void performPush('blob-batch')
  }, LARGE_BLOB_BATCH_MS)
}

function isPluginStorageQualifiedName(value: string): boolean {
  return value.startsWith(PLUGIN_SYNC_QUALIFIED_PREFIX)
}

function isPluginScopeMarker(qualifiedName: string): boolean {
  return qualifiedName === PLUGIN_SYNC_ALL_SCOPE || qualifiedName.endsWith('::')
}

function buildPluginStorageQualifiedName(pluginName: string, fileName?: string): string {
  const normalizedPluginName = pluginName.trim()
  const normalizedFileName = typeof fileName === 'string' ? fileName.trim() : ''
  if (!normalizedPluginName) {
    return ''
  }
  return normalizedFileName
    ? `${PLUGIN_SYNC_QUALIFIED_PREFIX}${normalizedPluginName}::${normalizedFileName}`
    : `${PLUGIN_SYNC_QUALIFIED_PREFIX}${normalizedPluginName}::`
}

function parsePluginStorageQualifiedName(
  qualifiedName: string
): { pluginName: string; fileName?: string } | null {
  const normalized = qualifiedName.trim()
  if (!isPluginStorageQualifiedName(normalized) || normalized === PLUGIN_SYNC_ALL_SCOPE) {
    return null
  }

  const body = normalized.slice(PLUGIN_SYNC_QUALIFIED_PREFIX.length)
  const separatorIndex = body.indexOf('::')
  if (separatorIndex < 0) {
    return null
  }

  const pluginName = body.slice(0, separatorIndex).trim()
  const fileName = body.slice(separatorIndex + 2).trim()
  if (!pluginName) {
    return null
  }

  return {
    pluginName,
    fileName: fileName || undefined
  }
}

function isConversationQualifiedName(value: string): boolean {
  return value.startsWith(CONVERSATION_SYNC_QUALIFIED_PREFIX)
}

function buildConversationQualifiedName(conversationId: string): string {
  const normalized = conversationId.trim()
  return normalized ? `${CONVERSATION_SYNC_QUALIFIED_PREFIX}${encodeURIComponent(normalized)}` : ''
}

function parseConversationQualifiedName(qualifiedName: string): string | null {
  const normalized = qualifiedName.trim()
  if (!isConversationQualifiedName(normalized) || normalized === CONVERSATION_SYNC_ALL_SCOPE) {
    return null
  }
  try {
    const id = decodeURIComponent(
      normalized.slice(CONVERSATION_SYNC_QUALIFIED_PREFIX.length)
    ).trim()
    return id || null
  } catch {
    return null
  }
}

async function resolveConversationDeleteCandidates(
  scope: Set<string>
): Promise<Array<{ qualifiedName: string; conversationId: string; deletedAt: number }>> {
  const states = scope.has(CONVERSATION_SYNC_ALL_SCOPE)
    ? await listConversationSyncStates()
    : (
        await Promise.all(
          [...scope]
            .map(parseConversationQualifiedName)
            .filter((id): id is string => Boolean(id))
            .map((conversationId) => getConversationSyncState(conversationId))
        )
      ).filter((state): state is NonNullable<typeof state> => Boolean(state))

  return states
    .filter((state): state is typeof state & { deletedAt: number } => state.deletedAt !== null)
    .map((state) => ({
      qualifiedName: buildConversationQualifiedName(state.conversationId),
      conversationId: state.conversationId,
      deletedAt: state.deletedAt
    }))
}

function buildDeleteOpHash(qualifiedName: string, updatedAt: string): string {
  return `delete:${qualifiedName}:${updatedAt}`
}

function getPluginManager() {
  return pluginModule.pluginManager
}

function getPluginStorageContent(
  qualifiedName: string
): { plugin: TouchPlugin; fileName: string; content: unknown } | null {
  const parsed = parsePluginStorageQualifiedName(qualifiedName)
  if (!parsed || !parsed.fileName) {
    return null
  }
  const manager = getPluginManager()
  if (!manager) {
    return null
  }
  const plugin = manager.getPluginByName(parsed.pluginName) as TouchPlugin | undefined
  if (!plugin) {
    return null
  }
  if (
    typeof plugin.isPluginStorageSyncFile !== 'function' ||
    !plugin.isPluginStorageSyncFile(parsed.fileName)
  ) {
    syncLog.warn('Rejected non-sync plugin storage file', {
      meta: { pluginName: parsed.pluginName, fileName: parsed.fileName }
    })
    return null
  }
  return {
    plugin,
    fileName: parsed.fileName,
    content: plugin.getPluginFile(parsed.fileName)
  }
}

function collectPluginSyncItems(qualifiedNames?: string[]): Array<{
  pluginName: string
  pluginId: string
  pluginDisplayName: string
  fileName: string
  fileKind: 'settings' | 'data'
  fileDisplayName?: string
  qualifiedName: string
  content: unknown
}> {
  const manager = getPluginManager()
  if (!manager) {
    return []
  }

  const requestedQualifiedNames = Array.isArray(qualifiedNames)
    ? qualifiedNames
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : []

  const requestedByPlugin = new Map<string, Set<string> | null>()
  for (const qualifiedName of requestedQualifiedNames) {
    const parsed = parsePluginStorageQualifiedName(qualifiedName)
    if (!parsed) {
      continue
    }
    if (!requestedByPlugin.has(parsed.pluginName)) {
      requestedByPlugin.set(parsed.pluginName, new Set())
    }
    const targetFiles = requestedByPlugin.get(parsed.pluginName)
    if (!targetFiles) {
      continue
    }
    if (parsed.fileName) {
      targetFiles.add(parsed.fileName)
    } else {
      requestedByPlugin.set(parsed.pluginName, null)
    }
  }

  const shouldReadAllPlugins = !requestedByPlugin.size
  const targetPluginNames = shouldReadAllPlugins
    ? Array.from(manager.plugins.keys())
    : Array.from(requestedByPlugin.keys())

  const items: Array<{
    pluginName: string
    pluginId: string
    pluginDisplayName: string
    fileName: string
    fileKind: 'settings' | 'data'
    fileDisplayName?: string
    qualifiedName: string
    content: unknown
  }> = []

  for (const pluginName of targetPluginNames) {
    const plugin = manager.getPluginByName(pluginName) as TouchPlugin | undefined
    if (!plugin) {
      continue
    }
    const allowedFiles = requestedByPlugin.get(pluginName) ?? null
    const fileNames = plugin.getPluginStorageSyncFiles()
    for (const fileName of fileNames) {
      if (allowedFiles && !allowedFiles.has(fileName)) {
        continue
      }
      const metadata = plugin.getPluginStorageSyncMetadata(fileName)
      items.push({
        pluginName,
        pluginId: plugin.pluginId,
        pluginDisplayName: plugin.displayName?.trim() || plugin.name,
        fileName,
        fileKind: metadata.kind,
        ...(metadata.displayName ? { fileDisplayName: metadata.displayName } : {}),
        qualifiedName: `${PLUGIN_SYNC_QUALIFIED_PREFIX}${pluginName}::${fileName}`,
        content: plugin.getPluginFile(fileName)
      })
    }
  }

  return items
}

async function collectStorageSnapshots(
  qualifiedNames?: Iterable<string>
): Promise<StorageSyncSnapshot[]> {
  const targetNames = qualifiedNames ? Array.from(new Set(qualifiedNames)) : [...SYNC_STORAGE_KEYS]
  const localTargetNames = targetNames.filter(
    (name) => !isPluginStorageQualifiedName(name) && !isConversationQualifiedName(name)
  )
  const includeAllPluginItems = !qualifiedNames || targetNames.includes(PLUGIN_SYNC_ALL_SCOPE)
  const pluginTargetNames = includeAllPluginItems
    ? undefined
    : targetNames.filter((name) => isPluginStorageQualifiedName(name))
  const includeAllConversations =
    !qualifiedNames || targetNames.includes(CONVERSATION_SYNC_ALL_SCOPE)
  const requestedConversationIds = includeAllConversations
    ? await listConversationIdsForSync()
    : targetNames.map(parseConversationQualifiedName).filter((id): id is string => Boolean(id))

  const snapshots: StorageSyncSnapshot[] = []

  for (const qualifiedName of localTargetNames) {
    if (!isSyncStorageKey(qualifiedName)) continue
    const raw = getMainStorageConfig(qualifiedName)
    if (!raw || typeof raw !== 'object') continue

    const syncPayload = qualifiedName === StorageList.APP_SETTING ? syncableAppSettings(raw) : raw
    assertSyncPayloadLocalOnlySafe({
      qualifiedName,
      payload: syncPayload,
      allowedStorageKeys: SYNC_STORAGE_KEYS
    })
    const rawText = JSON.stringify(syncPayload)
    const encrypted = await encryptSyncPayload(rawText)
    snapshots.push({
      qualifiedName,
      itemId: `${STORAGE_ITEM_PREFIX}${qualifiedName}`,
      payloadEnc: encrypted.payloadEnc,
      payloadSize: textEncoder.encode(encrypted.payloadEnc).byteLength,
      contentHash: sha256Hex(rawText),
      cryptoVersion: encrypted.cryptoVersion,
      keyId: encrypted.keyId,
      rawText
    })
  }

  if (includeAllPluginItems || (pluginTargetNames && pluginTargetNames.length > 0)) {
    for (const item of collectPluginSyncItems(pluginTargetNames)) {
      const qualifiedName = item.qualifiedName.trim()
      if (!qualifiedName || !isPluginStorageQualifiedName(qualifiedName)) continue
      const content = item.content && typeof item.content === 'object' ? item.content : {}
      assertSyncPayloadLocalOnlySafe({
        qualifiedName,
        payload: content,
        allowedStorageKeys: SYNC_STORAGE_KEYS
      })
      const rawText = JSON.stringify(content)
      const encrypted = await encryptSyncPayload(rawText)
      snapshots.push({
        qualifiedName,
        itemId: `${STORAGE_ITEM_PREFIX}${qualifiedName}`,
        payloadEnc: encrypted.payloadEnc,
        payloadSize: textEncoder.encode(encrypted.payloadEnc).byteLength,
        contentHash: sha256Hex(rawText),
        cryptoVersion: encrypted.cryptoVersion,
        keyId: encrypted.keyId,
        rawText,
        pluginId: item.pluginId,
        pluginDisplayName: item.pluginDisplayName,
        filePath: item.fileName,
        fileKind: item.fileKind,
        ...(item.fileDisplayName ? { fileDisplayName: item.fileDisplayName } : {})
      })
    }
  }

  for (const conversationId of new Set(requestedConversationIds)) {
    if (!(await isConversationSyncEligible(conversationId))) continue
    const snapshot = await getConversation(conversationId)
    if (!snapshot || snapshot.projectId !== null) continue
    const qualifiedName = buildConversationQualifiedName(conversationId)
    const conversationPayload = toConversationSyncSnapshot(snapshot)
    assertSyncPayloadLocalOnlySafe({
      qualifiedName,
      payload: conversationPayload,
      allowedStorageKeys: SYNC_STORAGE_KEYS
    })
    const rawText = JSON.stringify(conversationPayload)
    const encrypted = await encryptSyncPayload(rawText)
    snapshots.push({
      qualifiedName,
      itemId: `${STORAGE_ITEM_PREFIX}${qualifiedName}`,
      payloadEnc: encrypted.payloadEnc,
      payloadSize: textEncoder.encode(encrypted.payloadEnc).byteLength,
      contentHash: sha256Hex(rawText),
      cryptoVersion: encrypted.cryptoVersion,
      keyId: encrypted.keyId,
      rawText,
      updatedAt: new Date(snapshot.updatedAt).toISOString()
    })
  }

  return snapshots
}

function buildPatch(base: unknown, current: unknown): StoragePatch {
  const patch: StoragePatch = { set: [], unset: [] }
  walkDiff(base, current, [], patch)
  return patch
}

function walkDiff(base: unknown, current: unknown, path: string[], patch: StoragePatch): void {
  if (isPlainObject(base) && isPlainObject(current)) {
    const baseKeys = Object.keys(base)
    const currentKeys = Object.keys(current)
    const currentSet = new Set(currentKeys)

    for (const key of baseKeys) {
      if (!currentSet.has(key) || (current as Record<string, unknown>)[key] === undefined) {
        patch.unset.push([...path, key])
      }
    }

    for (const key of currentKeys) {
      const currentValue = (current as Record<string, unknown>)[key]
      if (currentValue === undefined) {
        continue
      }
      if (!(key in (base as Record<string, unknown>))) {
        patch.set.push({ path: [...path, key], value: cloneValue(currentValue) })
        continue
      }
      walkDiff((base as Record<string, unknown>)[key], currentValue, [...path, key], patch)
    }
    return
  }

  if (isEqual(base, current)) {
    return
  }

  if (path.length > 0) {
    patch.set.push({ path: [...path], value: cloneValue(current) })
  }
}

function applyPatch(target: Record<string, unknown>, patch: StoragePatch): Record<string, unknown> {
  for (const path of patch.unset) {
    unsetByPath(target, path)
  }
  for (const entry of patch.set) {
    setByPath(target, entry.path, cloneValue(entry.value))
  }
  return target
}

function setByPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  if (path.length === 0) {
    return
  }
  let cursor: Record<string, unknown> = target
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]
    if (!key) {
      continue
    }
    const next = cursor[key]
    if (!isPlainObject(next)) {
      cursor[key] = {}
    }
    cursor = cursor[key] as Record<string, unknown>
  }
  const lastKey = path[path.length - 1]
  if (!lastKey) {
    return
  }
  cursor[lastKey] = value
}

function unsetByPath(target: Record<string, unknown>, path: string[]): void {
  if (path.length === 0) {
    return
  }
  let cursor: Record<string, unknown> = target
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]
    if (!key) {
      return
    }
    const next = cursor[key]
    if (!isPlainObject(next)) {
      return
    }
    cursor = next as Record<string, unknown>
  }
  const lastKey = path[path.length - 1]
  if (!lastKey) {
    return
  }
  delete cursor[lastKey]
}

function isEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime()
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false
    }
    for (let i = 0; i < left.length; i++) {
      if (!isEqual(left[i], right[i])) {
        return false
      }
    }
    return true
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) {
      return false
    }
    for (const key of leftKeys) {
      if (
        !isEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
      ) {
        return false
      }
    }
    return true
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

interface StoragePatch {
  set: Array<{ path: string[]; value: unknown }>
  unset: Array<string[]>
}

function mergeLocalPatch(
  qualifiedName: string,
  remoteData: Record<string, unknown>
): {
  merged: Record<string, unknown>
  patched: boolean
} {
  if (!dirtyStorages.has(qualifiedName) && !pendingBlobStorages.has(qualifiedName)) {
    return { merged: remoteData, patched: false }
  }
  const lastSnapshot = lastSyncedSnapshots.get(qualifiedName)
  if (!lastSnapshot || typeof lastSnapshot !== 'object') {
    return { merged: remoteData, patched: false }
  }
  const currentData = getMainStorageConfig(qualifiedName)
  if (!currentData || typeof currentData !== 'object') {
    return { merged: remoteData, patched: false }
  }
  const patch = buildPatch(lastSnapshot, currentData)
  const hasChanges = patch.set.length > 0 || patch.unset.length > 0
  if (!hasChanges) {
    return { merged: remoteData, patched: false }
  }
  const merged = applyPatch(cloneValue(remoteData) as Record<string, unknown>, patch)
  return { merged, patched: true }
}

async function applyPluginStorageSnapshot(
  qualifiedName: string,
  payloadText: string,
  expectedHash: string
): Promise<boolean> {
  const local = getPluginStorageContent(qualifiedName)
  if (!local) {
    return false
  }
  let parsedPayload: unknown
  try {
    parsedPayload = JSON.parse(payloadText)
  } catch (error) {
    syncLog.warn('Failed to parse plugin payload', { error, meta: { qualifiedName } })
    return false
  }

  try {
    const localText = JSON.stringify(
      local.content && typeof local.content === 'object' ? local.content : {}
    )
    if (localText === payloadText) {
      return false
    }
    if (expectedHash) {
      const localHash = sha256Hex(localText)
      if (localHash === expectedHash) {
        return false
      }
    }
  } catch (error) {
    syncLog.warn('Failed to compare local plugin payload', { error, meta: { qualifiedName } })
  }

  const result = local.plugin.savePluginFile(local.fileName, parsedPayload, { broadcast: false })
  if (result.success) {
    return true
  }
  syncLog.warn('Failed to apply plugin snapshot', {
    meta: { qualifiedName, error: result.error }
  })
  return false
}

async function applyPluginStorageDeletion(qualifiedName: string): Promise<boolean> {
  const local = getPluginStorageContent(qualifiedName)
  if (!local) {
    return false
  }
  const result = local.plugin.deletePluginFile(local.fileName, { broadcast: false })
  if (result.success) {
    return true
  }
  if (result.error === 'File not found') {
    return true
  }
  syncLog.warn('Failed to apply plugin deletion', {
    meta: { qualifiedName, error: result.error }
  })
  return false
}

async function applyPulledStorageItems(
  items: SyncItemOutput[],
  client: CloudSyncSDK
): Promise<number> {
  let appliedCount = 0

  for (const item of items) {
    if (item.type !== STORAGE_ITEM_TYPE) continue
    const qualifiedName = extractQualifiedName(item)
    if (!qualifiedName) continue

    if (isConversationQualifiedName(qualifiedName)) {
      const conversationId = parseConversationQualifiedName(qualifiedName)
      if (!conversationId) continue

      try {
        const local = await getConversation(conversationId)
        if (local && local.projectId !== null) continue
        const localState = await getConversationSyncState(conversationId)
        const localUpdatedAt = Math.max(local?.updatedAt ?? 0, localState?.dirtyAt ?? 0)

        if (item.deleted_at) {
          if (syncConflictArchive.hasUnresolvedConflict(item.item_id)) {
            const updatedConflict = syncConflictArchive.updateRemoteSnapshot(
              item.item_id,
              { __deleted: true, deletedAt: item.deleted_at },
              { serverUpdatedAt: item.updated_at, serverDeviceId: item.device_id }
            )
            if (updatedConflict) {
              emitSyncGovernanceEvent({ type: 'conflict-updated', conflict: updatedConflict })
            }
            continue
          }
          const remoteDeletedAt = Date.parse(item.deleted_at)
          if (
            (dirtyStorages.has(qualifiedName) || pendingBlobStorages.has(qualifiedName)) &&
            Number.isFinite(remoteDeletedAt) &&
            localUpdatedAt > remoteDeletedAt
          ) {
            continue
          }
          remoteApplyInFlight.add(qualifiedName)
          await applyConversationSyncDeletion(
            conversationId,
            Number.isFinite(remoteDeletedAt) ? remoteDeletedAt : Date.now()
          )
          remoteApplyInFlight.delete(qualifiedName)
          dirtyStorages.delete(qualifiedName)
          pendingBlobStorages.delete(qualifiedName)
          appliedCount += 1
          setQueueDepthByBuffers()
          continue
        }

        const payload = await resolveEncryptedPayloadText(item, client)
        if (!payload) continue
        const remote = normalizeConversationSyncSnapshot(JSON.parse(payload.rawText))
        if (!remote) {
          syncLog.warn('Rejected invalid remote conversation snapshot', {
            meta: { qualifiedName }
          })
          continue
        }
        if (syncConflictArchive.hasUnresolvedConflict(item.item_id)) {
          const updatedConflict = syncConflictArchive.updateRemoteSnapshot(item.item_id, remote, {
            serverUpdatedAt: item.updated_at,
            serverDeviceId: item.device_id
          })
          if (updatedConflict) {
            emitSyncGovernanceEvent({ type: 'conflict-updated', conflict: updatedConflict })
          }
          continue
        }
        if (
          (dirtyStorages.has(qualifiedName) || pendingBlobStorages.has(qualifiedName)) &&
          localUpdatedAt > remote.updatedAt
        ) {
          continue
        }

        remoteApplyInFlight.add(qualifiedName)
        await applyConversationSyncSnapshot(remote)
        remoteApplyInFlight.delete(qualifiedName)
        if (payload.requiresMigrationRewrite) {
          markB64MigrationPayloadForRepush(qualifiedName)
        } else {
          dirtyStorages.delete(qualifiedName)
          setQueueDepthByBuffers()
        }
        appliedCount += 1
      } catch (error) {
        remoteApplyInFlight.delete(qualifiedName)
        syncLog.warn('Failed to apply remote conversation snapshot', {
          error,
          meta: { qualifiedName }
        })
        throw error
      }
      continue
    }

    if (isPluginStorageQualifiedName(qualifiedName)) {
      if (pendingBlobStorages.has(qualifiedName)) {
        continue
      }
      if (syncConflictArchive.hasUnresolvedConflict(item.item_id)) {
        let remotePluginSnapshot: unknown = item.deleted_at
          ? { __deleted: true, deletedAt: item.deleted_at }
          : null
        if (!item.deleted_at) {
          const conflictPayload = await resolveEncryptedPayloadText(item, client)
          if (conflictPayload) {
            try {
              remotePluginSnapshot = JSON.parse(conflictPayload.rawText)
            } catch {
              remotePluginSnapshot = conflictPayload.rawText
            }
          }
        }
        const updatedConflict = syncConflictArchive.updateRemoteSnapshot(
          item.item_id,
          remotePluginSnapshot,
          { serverUpdatedAt: item.updated_at, serverDeviceId: item.device_id }
        )
        if (updatedConflict) {
          emitSyncGovernanceEvent({ type: 'conflict-updated', conflict: updatedConflict })
        }
        continue
      }
      if (item.deleted_at) {
        if (await applyPluginStorageDeletion(qualifiedName)) appliedCount += 1
        continue
      }
      if (!getPluginStorageContent(qualifiedName)) {
        continue
      }
      const payload = await resolveEncryptedPayloadText(item, client)
      if (!payload) continue
      const applied = await applyPluginStorageSnapshot(
        qualifiedName,
        payload.rawText,
        extractContentHash(item)
      )
      if (payload.requiresMigrationRewrite) markB64MigrationPayloadForRepush(qualifiedName)
      if (applied) appliedCount += 1
      continue
    }

    if (item.deleted_at) continue
    if (!isSyncStorageKey(qualifiedName)) {
      syncLog.warn('Rejected pulled non-sync storage key', {
        meta: { qualifiedName }
      })
      continue
    }
    const payload = await resolveEncryptedPayloadText(item, client)
    if (!payload) continue

    try {
      const parsed = JSON.parse(payload.rawText) as Record<string, unknown>
      if (syncConflictArchive.hasUnresolvedConflict(item.item_id)) {
        const remoteComparable =
          qualifiedName === StorageList.APP_SETTING ? syncableAppSettings(parsed) : parsed
        const updatedConflict = syncConflictArchive.updateRemoteSnapshot(
          item.item_id,
          remoteComparable,
          { serverUpdatedAt: item.updated_at, serverDeviceId: item.device_id }
        )
        if (updatedConflict) {
          emitSyncGovernanceEvent({ type: 'conflict-updated', conflict: updatedConflict })
        }
        continue
      }
      const remoteData =
        qualifiedName === StorageList.APP_SETTING
          ? restoreLocalAppSettings(
              parsed,
              getMainConfig(StorageList.APP_SETTING) as unknown as Record<string, unknown>
            )
          : parsed
      const { merged, patched } = mergeLocalPatch(qualifiedName, remoteData)
      remoteApplyInFlight.add(qualifiedName)
      const result = saveConfig(qualifiedName, merged, false, true, undefined, undefined)
      remoteApplyInFlight.delete(qualifiedName)
      if (!result.success) {
        throw Object.assign(new Error('Storage write failed'), { code: 'SYNC_APPLY_FAILED' })
      }
      lastSyncedSnapshots.set(qualifiedName, cloneValue(patched ? remoteData : merged))
      if (patched || payload.requiresMigrationRewrite) {
        markB64MigrationPayloadForRepush(qualifiedName)
      } else {
        dirtyStorages.delete(qualifiedName)
        pendingBlobStorages.delete(qualifiedName)
        setQueueDepthByBuffers()
      }
      appliedCount += 1
    } catch (error) {
      remoteApplyInFlight.delete(qualifiedName)
      syncLog.warn('Failed to apply remote storage snapshot', {
        error,
        meta: { qualifiedName }
      })
      throw error
    }
  }

  return appliedCount
}

function resolvePluginDeleteCandidates(
  scope: Set<string>,
  currentPluginQualifiedNames: Set<string>
): string[] {
  const deleted = new Set<string>()

  const collectByPlugin = (pluginName: string) => {
    for (const known of knownPluginQualifiedNames) {
      const parsed = parsePluginStorageQualifiedName(known)
      if (!parsed || parsed.pluginName !== pluginName) {
        continue
      }
      if (!currentPluginQualifiedNames.has(known)) {
        deleted.add(known)
      }
    }
  }

  const manager = getPluginManager()
  for (const marker of scope) {
    const normalized = marker.trim()
    if (!isPluginStorageQualifiedName(normalized)) {
      continue
    }

    if (normalized === PLUGIN_SYNC_ALL_SCOPE) {
      for (const known of knownPluginQualifiedNames) {
        const parsedKnown = parsePluginStorageQualifiedName(known)
        if (!parsedKnown || !manager?.getPluginByName(parsedKnown.pluginName)) {
          continue
        }
        if (!currentPluginQualifiedNames.has(known)) {
          deleted.add(known)
        }
      }
      continue
    }

    const parsedMarker = parsePluginStorageQualifiedName(normalized)
    if (!parsedMarker) {
      continue
    }
    if (!manager?.getPluginByName(parsedMarker.pluginName)) {
      continue
    }
    if (parsedMarker.fileName) {
      if (
        knownPluginQualifiedNames.has(normalized) &&
        !currentPluginQualifiedNames.has(normalized)
      ) {
        deleted.add(normalized)
      }
      continue
    }
    collectByPlugin(parsedMarker.pluginName)
  }

  return Array.from(deleted)
}

function mergeKnownPluginQualifiedNamesFromPull(items: SyncItemOutput[]): void {
  for (const item of items) {
    if (!item.item_id.startsWith(STORAGE_ITEM_PREFIX)) {
      continue
    }

    const fromMeta =
      item.meta_plain &&
      typeof item.meta_plain === 'object' &&
      typeof (item.meta_plain as { qualified_name?: unknown }).qualified_name === 'string'
        ? String((item.meta_plain as { qualified_name: string }).qualified_name).trim()
        : ''
    const qualifiedName = fromMeta || item.item_id.slice(STORAGE_ITEM_PREFIX.length).trim()
    if (!isPluginStorageQualifiedName(qualifiedName)) {
      continue
    }

    if (item.deleted_at) {
      knownPluginQualifiedNames.delete(qualifiedName)
      continue
    }
    knownPluginQualifiedNames.add(qualifiedName)
  }
}

function markStorageDirty(qualifiedName: string): void {
  const normalized = qualifiedName.trim()
  if (!normalized) {
    return
  }
  if (remoteApplyInFlight.has(normalized)) {
    return
  }
  if (normalized === StorageList.APP_SETTING && syncPreferenceWriteDepth > 0) {
    return
  }
  if (
    !isSyncStorageKey(normalized) &&
    !isPluginStorageQualifiedName(normalized) &&
    !isConversationQualifiedName(normalized)
  ) {
    return
  }
  if (!started || !getSyncPreferenceState().enabled) {
    return
  }
  dirtyStorages.add(normalized)
  storageMutationVersion.set(normalized, (storageMutationVersion.get(normalized) ?? 0) + 1)
  setQueueDepthByBuffers()
  scheduleDebouncedPush()
}

function registerStorageWatchers(): void {
  for (const key of SYNC_STORAGE_KEYS) {
    if (storageWatchers.has(key)) {
      continue
    }
    let ready = false
    const unsubscribe = storageModule.subscribe(key, () => {
      if (!ready) {
        return
      }
      markStorageDirty(key)
    })
    ready = true
    storageWatchers.set(key, unsubscribe)
  }
}

function cleanupStorageWatchers(): void {
  for (const dispose of storageWatchers.values()) {
    dispose()
  }
  storageWatchers.clear()
}

function registerPluginStorageListener(): void {
  if (pluginStorageListenerBound) {
    return
  }
  touchEventBus.on(TouchEvents.PLUGIN_STORAGE_UPDATED, handlePluginStorageUpdate)
  pluginStorageListenerBound = true
}

function cleanupPluginStorageListener(): void {
  if (!pluginStorageListenerBound) {
    return
  }
  touchEventBus.off(TouchEvents.PLUGIN_STORAGE_UPDATED, handlePluginStorageUpdate)
  pluginStorageListenerBound = false
}

function handlePluginStorageUpdate(event: ITouchEvent<TalexEvents>): void {
  if (!started || !getSyncPreferenceState().enabled) {
    return
  }
  const storageEvent = event as PluginStorageUpdatedEvent
  const pluginName = storageEvent.pluginName?.trim()
  if (!pluginName) {
    markStorageDirty(PLUGIN_SYNC_ALL_SCOPE)
    return
  }
  const plugin = getPluginManager()?.getPluginByName(pluginName) as TouchPlugin | undefined
  if (storageEvent.fileName && plugin && !plugin.isPluginStorageSyncFile(storageEvent.fileName)) {
    return
  }
  const qualifiedName = buildPluginStorageQualifiedName(pluginName, storageEvent.fileName)
  if (qualifiedName) {
    markStorageDirty(qualifiedName)
    return
  }
  markStorageDirty(PLUGIN_SYNC_ALL_SCOPE)
}

function registerConversationMutationListener(): void {
  if (conversationMutationCleanup) return
  conversationMutationCleanup = subscribeConversationMutations((mutation) => {
    if (mutation.source === 'sync') return
    const qualifiedName = buildConversationQualifiedName(mutation.conversationId)
    if (!qualifiedName) return
    if (mutation.projectId !== null) {
      dirtyStorages.delete(qualifiedName)
      pendingBlobStorages.delete(qualifiedName)
      setQueueDepthByBuffers()
      return
    }
    markStorageDirty(qualifiedName)
  })
}

function cleanupConversationMutationListener(): void {
  if (!conversationMutationCleanup) return
  conversationMutationCleanup()
  conversationMutationCleanup = null
}

function warmupKnownStorages(): void {
  for (const key of SYNC_STORAGE_KEYS) {
    try {
      const data = getMainStorageConfig(key)
      if (data && typeof data === 'object') {
        lastSyncedSnapshots.set(key, cloneValue(data))
      }
    } catch (error) {
      syncLog.warn('Failed to warmup sync storage', { error, meta: { key } })
    }
  }
}

async function warmupConversationSyncState(): Promise<void> {
  try {
    for (const state of await listConversationSyncStates()) {
      const qualifiedName = buildConversationQualifiedName(state.conversationId)
      if (qualifiedName) dirtyStorages.add(qualifiedName)
    }
  } catch (error) {
    // Dev HMR can reload sync code before the restarted main process applies a newly added
    // migration. Degrade this one domain instead of turning the migration race into an unhandled
    // startup rejection; the next cold/restarted main applies the forward migration.
    syncLog.warn('Conversation sync state is unavailable until database migrations complete', {
      error
    })
  }
  setQueueDepthByBuffers()
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutCode: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null

  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(timeoutCode), { code: timeoutCode }))
    }, ms)

    promise
      .then((value) => {
        if (timer) {
          clearTimeout(timer)
        }
        resolve(value)
      })
      .catch((error) => {
        if (timer) {
          clearTimeout(timer)
        }
        reject(error)
      })
  })
}

function normalizeSyncErrorCode(value: unknown): string {
  if (typeof value !== 'string') return 'SYNC_RUNTIME_ERROR'
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .slice(0, 96)
  return normalized || 'SYNC_RUNTIME_ERROR'
}

function resolveSyncPublicMessage(blockedReason: SyncBlockedReason): string {
  if (blockedReason === 'auth') return 'Authentication is required to continue syncing.'
  if (blockedReason === 'quota') return 'Sync storage quota has been reached.'
  if (blockedReason === 'device') return 'This device is not authorized for sync.'
  return 'Sync failed. Please retry.'
}

function resolveBlockedReasonFromCode(code: string): SyncBlockedReason {
  if (code.startsWith('QUOTA_')) {
    return 'quota'
  }
  if (code === 'DEVICE_NOT_AUTHORIZED' || code === 'DEVICE_EVICTED') {
    return 'device'
  }
  if (code === 'SYNC_INVALID_TOKEN' || code === 'SYNC_TOKEN_EXPIRED' || code === 'AUTH_MISSING') {
    return 'auth'
  }
  return ''
}

function resolveErrorInfo(error: unknown): {
  code: string
  message: string
  blockedReason: SyncBlockedReason
} {
  if (error instanceof CloudSyncError) {
    const code = normalizeSyncErrorCode(
      error.errorCode ?? (error.status === 401 ? 'AUTH_MISSING' : `SYNC_HTTP_${error.status}`)
    )
    const blockedReason = resolveBlockedReasonFromCode(code)
    return {
      code,
      message: resolveSyncPublicMessage(blockedReason),
      blockedReason
    }
  }

  if (error instanceof Error) {
    const code = normalizeSyncErrorCode((error as Error & { code?: unknown }).code)
    const blockedReason = resolveBlockedReasonFromCode(code)
    return {
      code,
      message: resolveSyncPublicMessage(blockedReason),
      blockedReason
    }
  }

  return {
    code: 'SYNC_RUNTIME_ERROR',
    message: resolveSyncPublicMessage(''),
    blockedReason: ''
  }
}

async function canRunSync(): Promise<boolean> {
  const preference = getSyncPreferenceState()
  if (!preference.enabled) {
    setSyncStatus('paused')
    return false
  }
  const token = await resolveAuthToken()
  if (!token) {
    setSyncStatus('paused')
    return false
  }
  const deviceId = await resolveDeviceId()
  if (!deviceId) {
    return false
  }
  return true
}

function scheduleRetry(stage: 'pull' | 'push', failCount: number): void {
  if (failCount <= 0) {
    return
  }
  const waitMs = RETRY_BACKOFF_MS[Math.min(failCount - 1, RETRY_BACKOFF_MS.length - 1)]
  setNextPullAt(new Date(Date.now() + waitMs).toISOString())
  clearRetryTimer()
  retryTimer = setTimeout(() => {
    retryTimer = null
    if (!started) {
      return
    }
    if (stage === 'pull') {
      void performPull('polling')
      return
    }
    void performPush(pendingBlobStorages.size ? 'blob-batch' : 'debounce')
  }, waitMs)
}

function reportSyncError(stage: 'pull' | 'push', error: unknown): void {
  const info = resolveErrorInfo(error)
  const blockedReason = info.blockedReason
  const dataRisk =
    info.code === SYNC_LOCAL_ONLY_VIOLATION_CODE ||
    /(APPLY|CORRUPT|DECRYPT|INTEGRITY|LOCAL_ONLY_VIOLATION)/.test(info.code)
  const retryable =
    !blockedReason &&
    !dataRisk &&
    (!(error instanceof CloudSyncError) ||
      error.status === 408 ||
      error.status === 429 ||
      error.status >= 500)
  const status: SyncRuntimeStatus = blockedReason ? 'paused' : 'error'
  let code = info.code
  let message = info.message

  if (blockedReason) {
    syncLog.warn('Sync paused by an expected policy failure', {
      error,
      meta: { stage, code, blockedReason }
    })
  } else {
    const report = operationalErrorService.report({
      domain: 'sync',
      operation: stage,
      error,
      code,
      retryable,
      userImpact: dataRisk ? 'data-risk' : 'degraded',
      publicMessage: message
    })
    code = report.code
    message = report.publicMessage
  }

  const failures = markSyncError({ code, message, blockedReason, status })
  if (retryable) scheduleRetry(stage, failures)
}

type AutoPullReason = 'startup' | 'login' | 'online' | 'polling' | 'manual' | 'after-conflict'

type AutoPushReason = 'debounce' | 'startup' | 'manual' | 'blob-batch'

async function performPull(reason: AutoPullReason): Promise<boolean> {
  if (!started) {
    return false
  }

  if (pullPromise) {
    return pullPromise
  }

  const operation = (async () => {
    if (!(await canRunSync()) || !started) {
      return false
    }
    registerStorageWatchers()
    const client = resolveSdk()
    setSyncStatus('syncing')
    clearRetryTimer()

    const timeoutMs = reason === 'startup' ? STARTUP_PULL_TIMEOUT_MS : NORMAL_PULL_TIMEOUT_MS
    const preference = getSyncPreferenceState()
    let cursor = Math.max(0, Math.floor(preference.cursor || 0))
    let page = 0

    try {
      await ensureSyncPayloadKeyRegistered(client)
      while (page < 5) {
        page += 1
        const response = await withTimeout(
          client.pull({ cursor, limit: 200 }),
          timeoutMs,
          'PULL_TIMEOUT'
        )
        if (client !== sdk || sdkSignal?.aborted) return false
        await applyPulledStorageItems(response.items, client)
        if (client !== sdk || sdkSignal?.aborted) return false
        mergeKnownPluginQualifiedNamesFromPull(response.items)
        cursor = response.next_cursor

        if (response.oplog.length < 200) {
          break
        }
      }

      setSyncCursor(cursor)
      markSyncPullSuccess()
      clearSyncError()
      setSyncStatus('idle')
      setNextPullAt(new Date(Date.now() + AUTO_PULL_INTERVAL_MINUTES * 60 * 1000).toISOString())
      return true
    } catch (error) {
      if (client === sdk && !sdkSignal?.aborted) reportSyncError('pull', error)
      return false
    }
  })()

  pullPromise = operation
  try {
    return await operation
  } finally {
    if (pullPromise === operation) pullPromise = null
  }
}

async function performPush(reason: AutoPushReason, forceAll = false): Promise<boolean> {
  if (!started) {
    return false
  }

  if (pushPromise) {
    return pushPromise
  }

  const operation = (async () => {
    if (!(await canRunSync()) || !started) {
      return false
    }

    registerStorageWatchers()
    const client = resolveSdk()
    setSyncStatus('syncing')
    clearRetryTimer()

    const scope = new Set<string>(reason === 'blob-batch' || forceAll ? pendingBlobStorages : [])
    if (forceAll) {
      for (const key of SYNC_STORAGE_KEYS) {
        scope.add(key)
      }
      scope.add(PLUGIN_SYNC_ALL_SCOPE)
      scope.add(CONVERSATION_SYNC_ALL_SCOPE)
    } else {
      for (const key of dirtyStorages) {
        scope.add(key)
      }
    }

    if (!scope.size) {
      setSyncStatus('idle')
      setQueueDepthByBuffers()
      return false
    }

    const scopeMarkers = Array.from(scope).filter(
      (name) => isPluginScopeMarker(name) || name === CONVERSATION_SYNC_ALL_SCOPE
    )
    const capturedVersions = new Map<string, number>()
    for (const key of scope) {
      capturedVersions.set(key, storageMutationVersion.get(key) ?? 0)
    }
    const isUnchangedSinceCapture = (key: string): boolean =>
      (storageMutationVersion.get(key) ?? 0) === (capturedVersions.get(key) ?? 0)

    try {
      await ensureSyncPayloadKeyRegistered(client)
      const snapshots = await collectStorageSnapshots(scope)
      for (const snapshot of snapshots) {
        if (!capturedVersions.has(snapshot.qualifiedName)) {
          capturedVersions.set(
            snapshot.qualifiedName,
            storageMutationVersion.get(snapshot.qualifiedName) ?? 0
          )
        }
      }
      const items: SyncItemInput[] = []
      const processed = new Set<string>()
      const deferredInPass = new Set<string>()
      const currentPluginQualifiedNames = new Set<string>()
      const processedPluginHashes = new Map<string, string>()
      const processedConversationDirtyAt = new Map<string, number>()
      const pushedLocalPayloads = new Map<string, { qualifiedName: string; payload: unknown }>()
      let lastAllocatedOpSeq = Math.max(0, Math.floor(getSyncPreferenceState().opSeq || 0))

      for (const snapshot of snapshots) {
        try {
          pushedLocalPayloads.set(snapshot.itemId, {
            qualifiedName: snapshot.qualifiedName,
            payload: JSON.parse(snapshot.rawText)
          })
        } catch {
          pushedLocalPayloads.set(snapshot.itemId, {
            qualifiedName: snapshot.qualifiedName,
            payload: snapshot.rawText
          })
        }
        if (isPluginStorageQualifiedName(snapshot.qualifiedName)) {
          currentPluginQualifiedNames.add(snapshot.qualifiedName)
        }
        const isPluginSnapshot = isPluginStorageQualifiedName(snapshot.qualifiedName)
        if (
          isPluginSnapshot &&
          lastSyncedPluginHashes.get(snapshot.qualifiedName) === snapshot.contentHash
        ) {
          processed.add(snapshot.qualifiedName)
          continue
        }

        const isLarge = snapshot.payloadSize > LARGE_PAYLOAD_THRESHOLD_BYTES
        if (isLarge && !forceAll && reason !== 'blob-batch') {
          pendingBlobStorages.add(snapshot.qualifiedName)
          deferredInPass.add(snapshot.qualifiedName)
          dirtyStorages.delete(snapshot.qualifiedName)
          continue
        }

        const updatedAt = snapshot.updatedAt ?? new Date().toISOString()
        lastAllocatedOpSeq += 1
        const opSeq = lastAllocatedOpSeq
        if (isLarge) {
          const payloadSha256 = sha256Hex(snapshot.payloadEnc)
          const payloadBlob = new Blob([snapshot.payloadEnc], { type: 'text/plain;charset=utf-8' })
          let blobId = ''
          if (snapshot.payloadSize >= CHUNKED_PAYLOAD_THRESHOLD_BYTES) {
            const chunks: Array<{ index: number; sha256: string; size_bytes: number }> = []
            for (
              let offset = 0, index = 0;
              offset < snapshot.payloadSize;
              offset += SYNC_BLOB_CHUNK_SIZE, index += 1
            ) {
              const chunkBlob = payloadBlob.slice(
                offset,
                Math.min(offset + SYNC_BLOB_CHUNK_SIZE, snapshot.payloadSize)
              )
              chunks.push({
                index,
                sha256: await sha256Blob(chunkBlob),
                size_bytes: chunkBlob.size
              })
            }
            const prepared = await client.prepareChunkedBlob({
              itemId: snapshot.itemId,
              logicalVersion: snapshot.contentHash,
              sha256: payloadSha256,
              sizeBytes: snapshot.payloadSize,
              chunkSize: SYNC_BLOB_CHUNK_SIZE,
              chunks
            })
            if (prepared.action === 'reuse') {
              blobId = prepared.blob_id ?? ''
            } else {
              if (!prepared.session_id) throw new Error('Chunked Blob upload session is missing')
              for (const chunk of prepared.missing) {
                const start = chunk.index * SYNC_BLOB_CHUNK_SIZE
                await client.uploadBlobChunk(payloadBlob.slice(start, start + chunk.size_bytes), {
                  sessionId: prepared.session_id,
                  index: chunk.index,
                  sha256: chunk.sha256,
                  sizeBytes: chunk.size_bytes
                })
              }
              blobId = (await client.commitBlobChunks(prepared.session_id)).blob_id
            }
          } else {
            const prepared = await client.prepareBlob({
              itemId: snapshot.itemId,
              logicalVersion: snapshot.contentHash,
              sha256: payloadSha256,
              sizeBytes: snapshot.payloadSize
            })
            blobId =
              prepared.action === 'reuse'
                ? (prepared.blob_id ?? '')
                : (
                    await client.uploadBlob(payloadBlob, {
                      filename: `${snapshot.qualifiedName}.sync`,
                      contentType: 'text/plain;charset=utf-8',
                      itemId: snapshot.itemId,
                      logicalVersion: snapshot.contentHash,
                      sha256: payloadSha256,
                      sizeBytes: snapshot.payloadSize
                    })
                  ).blob_id
          }
          if (!blobId) throw new Error('Blob upload did not return a blob id')
          items.push(buildBlobSyncItem(snapshot, opSeq, updatedAt, blobId))
        } else {
          items.push(buildSyncItemFromSnapshot(snapshot, opSeq, updatedAt))
        }
        if (isPluginSnapshot) {
          processedPluginHashes.set(snapshot.qualifiedName, snapshot.contentHash)
        }
        processed.add(snapshot.qualifiedName)
        const conversationId = parseConversationQualifiedName(snapshot.qualifiedName)
        const conversationDirtyAt = snapshot.updatedAt ? Date.parse(snapshot.updatedAt) : Number.NaN
        if (conversationId && Number.isFinite(conversationDirtyAt)) {
          processedConversationDirtyAt.set(conversationId, conversationDirtyAt)
        }
      }

      const deletedPluginQualifiedNames = resolvePluginDeleteCandidates(
        scope,
        currentPluginQualifiedNames
      )
      for (const qualifiedName of deletedPluginQualifiedNames) {
        const nowIso = new Date().toISOString()
        lastAllocatedOpSeq += 1
        items.push(
          buildDeletedSyncItem(
            qualifiedName,
            lastAllocatedOpSeq,
            nowIso,
            buildDeleteOpHash(qualifiedName, nowIso)
          )
        )
        processed.add(qualifiedName)
      }

      const deletedConversations = await resolveConversationDeleteCandidates(scope)
      for (const deletion of deletedConversations) {
        const updatedAt = new Date(deletion.deletedAt).toISOString()
        lastAllocatedOpSeq += 1
        items.push(
          buildDeletedSyncItem(
            deletion.qualifiedName,
            lastAllocatedOpSeq,
            updatedAt,
            buildDeleteOpHash(deletion.qualifiedName, updatedAt)
          )
        )
        processed.add(deletion.qualifiedName)
        processedConversationDirtyAt.set(deletion.conversationId, deletion.deletedAt)
      }

      if (!items.length) {
        const manager = getPluginManager()
        for (const marker of scopeMarkers) {
          if (isUnchangedSinceCapture(marker)) {
            dirtyStorages.delete(marker)
            pendingBlobStorages.delete(marker)
          }
        }
        for (const key of processed) {
          if (isUnchangedSinceCapture(key)) {
            dirtyStorages.delete(key)
            pendingBlobStorages.delete(key)
          }
        }
        for (const key of scope) {
          if (
            deferredInPass.has(key) ||
            isPluginScopeMarker(key) ||
            !isUnchangedSinceCapture(key)
          ) {
            continue
          }
          const parsed = parsePluginStorageQualifiedName(key)
          if (
            parsed?.fileName &&
            manager?.getPluginByName(parsed.pluginName) &&
            !currentPluginQualifiedNames.has(key)
          ) {
            dirtyStorages.delete(key)
            pendingBlobStorages.delete(key)
          }
        }
        setSyncStatus('idle')
        scheduleBlobBatchPush()
        setQueueDepthByBuffers()
        return false
      }

      if (client !== sdk || sdkSignal?.aborted) return false
      updateSyncPreferenceState({ opSeq: lastAllocatedOpSeq })
      const result = await client.push(items)
      if (client !== sdk || sdkSignal?.aborted) return false
      markSyncPushSuccess()
      clearSyncError()
      setSyncStatus('idle')

      const conflictedItemIds = new Set(result.conflicts.map((conflict) => conflict.item_id))
      for (const key of processed) {
        if (conflictedItemIds.has(`${STORAGE_ITEM_PREFIX}${key}`)) continue
        const unchanged = isUnchangedSinceCapture(key)
        if (unchanged) {
          pendingBlobStorages.delete(key)
        }

        const conversationId = parseConversationQualifiedName(key)
        const expectedDirtyAt = conversationId
          ? processedConversationDirtyAt.get(conversationId)
          : undefined
        if (conversationId && expectedDirtyAt !== undefined) {
          await clearConversationSyncState(conversationId, expectedDirtyAt)
          const remainingState = await getConversationSyncState(conversationId)
          if (remainingState || !unchanged) dirtyStorages.add(key)
          else dirtyStorages.delete(key)
          continue
        }

        if (unchanged) {
          dirtyStorages.delete(key)
        }
        if (isSyncStorageKey(key)) {
          const data = getMainStorageConfig(key)
          if (data && typeof data === 'object') {
            lastSyncedSnapshots.set(key, cloneValue(data))
          }
        }
        const pluginHash = processedPluginHashes.get(key)
        if (pluginHash && isPluginStorageQualifiedName(key)) {
          lastSyncedPluginHashes.set(key, pluginHash)
        }
      }
      for (const marker of scopeMarkers) {
        if (isUnchangedSinceCapture(marker)) {
          dirtyStorages.delete(marker)
          pendingBlobStorages.delete(marker)
        }
      }
      for (const qualifiedName of currentPluginQualifiedNames) {
        knownPluginQualifiedNames.add(qualifiedName)
      }
      for (const qualifiedName of deletedPluginQualifiedNames) {
        knownPluginQualifiedNames.delete(qualifiedName)
      }

      if (result.conflicts.length > 0) {
        archivePushConflicts(result.conflicts, pushedLocalPayloads)
        markSyncConflict(result.conflicts.length)
        void performPull('after-conflict')
      }

      setQueueDepthByBuffers()
      scheduleBlobBatchPush()
      return true
    } catch (error) {
      if (client === sdk && !sdkSignal?.aborted) reportSyncError('push', error)
      return false
    }
  })()

  pushPromise = operation
  try {
    return await operation
  } finally {
    if (pushPromise === operation) pushPromise = null
  }
}

async function runStartupSync(): Promise<void> {
  const requiresFullBootstrap = getSyncPreferenceState().cursor <= 0
  const pulled = await performPull('startup')
  if (!pulled) {
    return
  }
  await performPush('startup', requiresFullBootstrap)
}

async function triggerManualSync(reason: 'user' | 'focus' | 'online'): Promise<void> {
  if (!started) {
    await startAutoSync()
  }
  if (!started) {
    return
  }

  if (await performPull(reason === 'online' ? 'online' : 'manual')) {
    await performPush('manual', reason === 'user')
  }
}

async function startAutoSync(): Promise<void> {
  if (started) {
    registerStorageWatchers()
    registerPluginStorageListener()
    registerConversationMutationListener()
    return
  }
  if (!(await canRunSync())) {
    return
  }

  warmupKnownStorages()
  started = true
  clearPushTimers()
  clearRetryTimer()
  registerStorageWatchers()
  registerPluginStorageListener()
  registerConversationMutationListener()
  await warmupConversationSyncState()

  setSyncStatus('idle')
  setNextPullAt(new Date(Date.now() + AUTO_PULL_INTERVAL_MINUTES * 60 * 1000).toISOString())

  if (pollingService.isRegistered(AUTO_PULL_TASK_ID)) {
    pollingService.unregister(AUTO_PULL_TASK_ID)
  }
  pollingService.register(
    AUTO_PULL_TASK_ID,
    () => {
      if (!started) {
        return
      }
      void performPull('polling')
    },
    {
      interval: AUTO_PULL_INTERVAL_MINUTES,
      unit: 'minutes'
    }
  )
  pollingService.start()

  await runStartupSync()
}

function stopAutoSync(reason = 'stop'): void {
  if (
    !started &&
    !storageWatchers.size &&
    !pluginStorageListenerBound &&
    !conversationMutationCleanup
  ) {
    return
  }

  started = false
  sdkController?.abort()
  sdkController = null
  sdk = null
  sdkBaseUrl = ''
  pushPromise = null
  pullPromise = null
  syncPayloadKeyRegistrationPromise = null
  clearPushTimers()
  clearRetryTimer()
  dirtyStorages.clear()
  pendingBlobStorages.clear()
  knownPluginQualifiedNames.clear()
  lastSyncedPluginHashes.clear()
  setQueueDepthByBuffers()
  cleanupStorageWatchers()
  cleanupPluginStorageListener()
  cleanupConversationMutationListener()

  if (pollingService.isRegistered(AUTO_PULL_TASK_ID)) {
    pollingService.unregister(AUTO_PULL_TASK_ID)
  }

  if (reason === 'logout' || reason === 'user-disabled') {
    setSyncStatus('paused')
    setNextPullAt('')
  }
}

function handleSyncEnabledChange(next: AppSetting): void {
  const nextBaseUrl = getRuntimeNexusBaseUrl()
  const baseChanged = Boolean(sdkBaseUrl && sdkBaseUrl !== nextBaseUrl)
  if (baseChanged) {
    sdk = null
    sdkBaseUrl = ''
    syncPayloadKeyRegistrationPromise = null
    if (started) {
      stopAutoSync('server-changed')
    }
  }

  const enabled = Boolean(next?.sync?.enabled)
  if (enabled && !started) {
    void startAutoSync()
    return
  }
  if (!enabled && started) {
    stopAutoSync('user-disabled')
  }
}

export class SyncModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('SyncModule')
  name: ModuleKey = SyncModule.key
  private transportDisposers: Array<() => void> = []

  constructor() {
    super(SyncModule.key)
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    const runtime = resolveMainRuntime(ctx, 'SyncModule.onInit')
    const rootPath = runtime.app?.rootPath ?? ''
    if (!rootPath) {
      throw new Error('[SyncModule] App root path unavailable')
    }
    setSyncPayloadCryptoRootPath(rootPath)
    setConflictArchiveRootPath(rootPath)

    const channel = runtime.channel
    if (!channel) {
      throw new Error('[SyncModule] TouchChannel not available on app context')
    }

    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    transport = getTuffTransportMain(channel, keyManager)

    if (transport) {
      const startHandler = async () => {
        await startAutoSync()
        return { success: true }
      }
      const stopHandler = (payload: { reason?: string } | undefined) => {
        const reason = payload?.reason ? String(payload.reason) : 'stop'
        stopAutoSync(reason)
        return { success: true }
      }
      const triggerHandler = async (
        payload: { reason?: 'user' | 'focus' | 'online' } | undefined
      ) => {
        const reason =
          payload?.reason === 'online' || payload?.reason === 'focus' ? payload.reason : 'user'
        await triggerManualSync(reason)
        return { success: true }
      }

      this.transportDisposers.push(
        transport.on(SyncEvents.lifecycle.start, startHandler),
        transport.on(SyncEvents.lifecycle.stop, stopHandler),
        transport.on(SyncEvents.lifecycle.trigger, triggerHandler)
      )
    }

    if (!syncEnabledWatcherCleanup) {
      syncEnabledWatcherCleanup = subscribeMainConfig(StorageList.APP_SETTING, (data) => {
        handleSyncEnabledChange(data as AppSetting)
      })
    }

    if (!authStateCleanup) {
      authStateCleanup = subscribeAuthState((state) => {
        if (!state.isSignedIn) {
          stopAutoSync('logout')
          return
        }
        if (getSyncPreferenceState().enabled) {
          void startAutoSync()
        }
      })
    }
  }

  onDestroy(): MaybePromise<void> {
    stopAutoSync('shutdown')
    if (syncEnabledWatcherCleanup) {
      syncEnabledWatcherCleanup()
      syncEnabledWatcherCleanup = null
    }
    if (authStateCleanup) {
      authStateCleanup()
      authStateCleanup = null
    }
    cleanupPluginStorageListener()
    cleanupStorageWatchers()
    cleanupConversationMutationListener()
    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // ignore
      }
    }
    this.transportDisposers = []
    transport = null
    sdk = null
  }
}

export const syncModule = new SyncModule()
