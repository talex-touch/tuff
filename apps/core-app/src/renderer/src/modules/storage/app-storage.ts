import { StorageList } from '@talex-touch/utils'
import { storages, useStorageSdk } from '@talex-touch/utils/renderer'
import { appSettings, appSettingsData, openersData } from '@talex-touch/utils/renderer/storage'
import { reactive, toRaw, unref } from 'vue'
import { createRendererLogger } from '~/utils/renderer-log'
import { AccountStorage } from './account-storage'

const storageLog = createRendererLogger('StorageManager')

/**
 * Renderer app storage facade.
 *
 * Feature code should import from this module instead of the low-level channel
 * storage bootstrap namespace.
 */
export class StorageManager {
  themeStyle: object = {}
  account: AccountStorage
  private storageSdk = useStorageSdk()

  constructor() {
    this.account = reactive(new AccountStorage())
    void this.loadAccountFromStorage()
  }

  private async loadAccountFromStorage(): Promise<void> {
    const startAt = performance.now()
    try {
      const data = await this.storageSdk.app.get<Parameters<typeof this.account.analyzeFromObj>[0]>(
        StorageList.ACCOUNT
      )
      if (data && typeof data === 'object') {
        this.account.analyzeFromObj(data, { persist: false })
      }
    } catch (error) {
      storageLog.warn('Failed to load account storage:', error)
    } finally {
      const duration = performance.now() - startAt
      if (duration > 200) {
        storageLog.warn(`account.ini load took ${duration.toFixed(1)}ms`)
      }
    }
  }

  async _save(name: string, data: object, clear: boolean = false): Promise<void> {
    await this.storageSdk.app.save({
      key: name,
      value: toRaw(unref(data) as object),
      clear
    })
  }
}

const STORAGE_BEFORE_UNLOAD_LISTENER_KEY = '__talex_touch_storage_beforeunload__'
const BEFORE_UNLOAD_SLOW_FLUSH_MS = 50

function flushDirtyStoragesBeforeUnload(): void {
  const startedAt = performance.now()
  const flushedKeys: string[] = []
  for (const [key, storage] of storages.entries()) {
    if (storage.saveSync()) {
      flushedKeys.push(key)
    }
  }
  const durationMs = performance.now() - startedAt
  if (flushedKeys.length > 0 && durationMs >= BEFORE_UNLOAD_SLOW_FLUSH_MS) {
    storageLog.warn(
      `beforeunload dirty storage flush took ${durationMs.toFixed(1)}ms (${flushedKeys.join(', ')})`
    )
  }
}

const globalScope = globalThis as typeof globalThis & {
  [STORAGE_BEFORE_UNLOAD_LISTENER_KEY]?: () => void
}
if (globalScope[STORAGE_BEFORE_UNLOAD_LISTENER_KEY]) {
  window.removeEventListener('beforeunload', globalScope[STORAGE_BEFORE_UNLOAD_LISTENER_KEY])
}
globalScope[STORAGE_BEFORE_UNLOAD_LISTENER_KEY] = flushDirtyStoragesBeforeUnload
window.addEventListener('beforeunload', flushDirtyStoragesBeforeUnload)

export const storageManager = new StorageManager()
export const appSetting = appSettingsData
export const openers = openersData

/**
 * The settings store behind {@link appSetting}.
 *
 * Reach for this only when the reactive data alone is not enough — durable saves and version
 * bookkeeping live here. Everyday reads and writes should go through {@link appSetting}.
 */
export const appSettingStore = appSettings
