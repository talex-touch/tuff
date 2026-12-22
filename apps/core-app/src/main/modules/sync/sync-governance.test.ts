import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StorageList } from '@talex-touch/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  __esModule: true,
  app: {
    commandLine: { appendSwitch: vi.fn() },
    getAppPath: vi.fn(() => '/tmp/tuff-test-app'),
    getLocale: vi.fn(() => 'en-US'),
    getPath: vi.fn(() => '/tmp/tuff-test'),
    getVersion: vi.fn(() => '0.0.0-test'),
    isPackaged: false,
    setPath: vi.fn(),
    userAgentFallback: ''
  },
  BrowserWindow: { fromId: vi.fn(() => null) },
  clipboard: {},
  dialog: {},
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn() },
  MessageChannelMain: class MessageChannelMain {
    port1 = { close: vi.fn(), on: vi.fn(), postMessage: vi.fn(), start: vi.fn() }
    port2 = { close: vi.fn(), on: vi.fn(), postMessage: vi.fn(), start: vi.fn() }
  },
  crashReporter: { start: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn() }
}))

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('@sentry/electron/main', () => ({
  __esModule: true,
  init: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  setTag: vi.fn(),
  withScope: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn()
}))

vi.mock('../../core/precore', () => ({
  innerRootPath: '/tmp/tuff-sync-gov-test'
}))

vi.mock('../plugin/plugin-module', () => ({
  pluginModule: {
    pluginManager: null
  }
}))

const mockStorageState = vi.hoisted(() => ({
  configs: new Map<string, Record<string, unknown>>()
}))

vi.mock('../storage', async () => {
  const { appSettingOriginData } =
    await import('@talex-touch/utils/common/storage/entity/app-settings')
  const appSetting = structuredClone(appSettingOriginData) as unknown as Record<string, unknown>
  mockStorageState.configs.set('app-setting.ini', appSetting)

  return {
    getConfig: vi.fn((key: string) => mockStorageState.configs.get(key) ?? {}),
    getMainConfig: vi.fn((key: string) => mockStorageState.configs.get(key) ?? appSetting),
    saveConfig: vi.fn((key: string, value: Record<string, unknown>) => {
      mockStorageState.configs.set(key, structuredClone(value))
      return { success: true }
    }),
    saveMainConfig: vi.fn((key: string, value: Record<string, unknown>) => {
      mockStorageState.configs.set(key, structuredClone(value))
    }),
    storageModule: {
      subscribe: vi.fn(() => vi.fn())
    },
    subscribeMainConfig: vi.fn(() => vi.fn())
  }
})

import { saveConfig } from '../storage'
import { SYNC_LOCAL_ONLY_VIOLATION_CODE } from './local-only-guard'
import { encryptSyncPayload, setSyncPayloadCryptoRootPath } from './sync-payload-crypto'
import {
  __syncMigrationTestHooks,
  getEvictedDevicesState,
  listSyncConflicts,
  resolveSyncConflict,
  subscribeSyncGovernanceEvents,
  type SyncGovernanceEvent
} from './index'

describe('SyncModule governance integration (L118)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    __syncMigrationTestHooks.resetDirtyStateForTest()
    __syncMigrationTestHooks.resetGovernanceStateForTest()
    setSyncPayloadCryptoRootPath('')
    vi.mocked(saveConfig).mockClear()
    mockStorageState.configs.delete(StorageList.IntelligenceConfig)
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blocks outbound collection before encryption when plaintext credential leaks into storage', async () => {
    mockStorageState.configs.set(StorageList.IntelligenceConfig, {
      providers: [
        {
          id: 'leaked-provider',
          apiKey: 'sk-live-SHOULDNEVERBEENCRYPTEDORPUSHED123456'
        }
      ]
    })

    await expect(
      __syncMigrationTestHooks.collectStorageSnapshotsForTest([StorageList.IntelligenceConfig])
    ).rejects.toMatchObject({
      code: SYNC_LOCAL_ONLY_VIOLATION_CODE
    })
  })

  it('archives push conflicts instead of silently clobbering local state on subsequent pull', async () => {
    const events: SyncGovernanceEvent[] = []
    const unsubscribe = subscribeSyncGovernanceEvents((event) => events.push(event))

    const localPayload = { openers: ['vscode-local'] }
    mockStorageState.configs.set(StorageList.OPENERS, structuredClone(localPayload))

    const recorded = __syncMigrationTestHooks.archivePushConflictsForTest(
      [
        {
          item_id: `storage::${StorageList.OPENERS}`,
          server_updated_at: '2026-12-21T10:00:00.000Z',
          server_device_id: 'device-remote-b'
        }
      ],
      new Map([
        [
          `storage::${StorageList.OPENERS}`,
          { qualifiedName: StorageList.OPENERS, payload: localPayload }
        ]
      ])
    )

    expect(recorded).toHaveLength(1)
    expect(events.some((e) => e.type === 'conflicts-detected')).toBe(true)

    // Subsequent pull for the conflicted item decrypts and attaches remoteSnapshot without overwriting local storage
    const tempRoot = mkdtempSync(join(tmpdir(), 'tuff-sync-gov-crypto-'))
    tempDirs.push(tempRoot)
    setSyncPayloadCryptoRootPath(tempRoot)

    const remotePayload = { openers: ['cursor-remote'] }
    const encryptedRemote = await encryptSyncPayload(JSON.stringify(remotePayload))
    const appliedCount = await __syncMigrationTestHooks.applyPulledStorageItemsForTest(
      [
        {
          item_id: `storage::${StorageList.OPENERS}`,
          type: 'storage.snapshot',
          schema_version: 1,
          payload_enc: encryptedRemote.payloadEnc,
          payload_ref: null,
          meta_plain: { qualified_name: StorageList.OPENERS },
          payload_size: encryptedRemote.payloadEnc.length,
          updated_at: '2026-12-21T10:00:00.000Z',
          deleted_at: null,
          device_id: 'device-remote-b'
        }
      ],
      {} as never
    )

    expect(appliedCount).toBe(0)
    expect(saveConfig).not.toHaveBeenCalled()
    expect(events.some((e) => e.type === 'conflict-updated')).toBe(true)

    const pending = listSyncConflicts()
    expect(pending).toHaveLength(1)
    expect(pending[0]?.localSnapshot).toEqual(localPayload)
    expect(pending[0]?.remoteSnapshot).toEqual(remotePayload)

    const merged = { openers: ['vscode-local', 'cursor-remote'] }
    const resolution = await resolveSyncConflict(pending[0]!.id, 'merge', merged)
    expect(resolution.strategy).toBe('merge')
    expect(resolution.resolvedPayload).toEqual(merged)
    expect(saveConfig).toHaveBeenCalledWith(
      StorageList.OPENERS,
      merged,
      false,
      true,
      undefined,
      undefined
    )
    expect(__syncMigrationTestHooks.isDirtyForTest(StorageList.OPENERS)).toBe(true)
    expect(listSyncConflicts()).toHaveLength(0)
    expect(events.some((e) => e.type === 'conflict-resolved')).toBe(true)

    unsubscribe()
  })

  it('surfaces evicted_devices through structured state and governance events and pauses on self-eviction', () => {
    const events: SyncGovernanceEvent[] = []
    const unsubscribe = subscribeSyncGovernanceEvents((event) => events.push(event))

    const notice = __syncMigrationTestHooks.handleDevicesEvictedForTest(
      [
        {
          device_id: 'dev-old-1',
          device_name: 'Old MacBook',
          platform: 'darwin',
          last_seen_at: '2026-10-01T00:00:00.000Z'
        },
        {
          device_id: 'dev-self',
          device_name: 'Current Laptop',
          platform: 'darwin',
          last_seen_at: '2026-12-20T00:00:00.000Z'
        }
      ],
      'dev-self'
    )

    expect(notice).not.toBeNull()
    expect(notice?.selfEvicted).toBe(true)
    expect(notice?.devices).toHaveLength(2)

    const state = getEvictedDevicesState()
    expect(state).toHaveLength(1)
    expect(state[0]?.devices[0]?.device_id).toBe('dev-old-1')
    expect(events.some((e) => e.type === 'devices-evicted' && e.notice.selfEvicted)).toBe(true)

    const appSetting = mockStorageState.configs.get('app-setting.ini') as {
      sync?: { status?: string; blockedReason?: string; lastErrorCode?: string }
    }
    expect(appSetting.sync?.status).toBe('paused')
    expect(appSetting.sync?.blockedReason).toBe('device')
    expect(appSetting.sync?.lastErrorCode).toBe('DEVICE_EVICTED')

    unsubscribe()
  })
})
