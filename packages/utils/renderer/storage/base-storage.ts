import type { UnwrapNestedRefs, WatchHandle } from 'vue'
import type { ITouchClientChannel, ITuffTransport, StreamController } from '../../transport'
import type {
  StorageGetVersionedResponse,
  StorageSaveFailureReason,
  StorageSaveRequest,
  StorageSaveResult,
  StorageUpdateNotification,
} from '../../transport/events/types'
import { useDebounceFn } from '@vueuse/core'
import { isRef, reactive, ref, toRaw, unref, watch } from 'vue'
import { isElectronRenderer } from '../../env'
import { StorageEvents } from '../../transport/events'

/**
 * Interface for hosts that still pass the retired storage channel.
 * The hard-cut storage runtime ignores it; reads, writes, and subscriptions
 * require `initializeRendererStorage()` with TuffTransport.
 */
export interface IStorageChannel extends ITouchClientChannel {
  /**
   * Asynchronous send interface
   * @param event Event name
   * @param payload Event payload
   */
  send: (event: string, payload: unknown) => Promise<unknown>
}

export type StorageInitMode = 'auto' | 'sync' | 'async'

export interface TouchStorageOptions {
  initMode?: StorageInitMode
}

export class TouchStorageSaveError extends Error {
  constructor(
    message: string,
    readonly details: {
      key: string
      /**
       * The failure as it was observed, not as it was bucketed. `transport-uninitialized` and
       * `conflict-reload-failed` are raised here; the rest come from the save result.
       */
      reason: 'transport-uninitialized' | 'conflict-reload-failed' | StorageSaveFailureReason
      version?: number
    },
  ) {
    super(message)
    this.name = 'TouchStorageSaveError'
  }
}

let transport: ITuffTransport | null = null
let hasWarnedStorageChannelIgnored = false

function warnStorageChannelIgnored(): void {
  if (hasWarnedStorageChannelIgnored) {
    return
  }
  hasWarnedStorageChannelIgnored = true
  console.warn(
    '[TouchStorage] Channel storage path is ignored. Initialize renderer storage with StorageEvents.app transport.',
  )
}

/**
 * Accepts a historical channel argument for source stability.
 * Storage hard-cut mode ignores this channel and waits for TuffTransport.
 *
 * @example
 * ```ts
 * import { initializeRendererStorage } from './bootstrap';
 *
 * initializeRendererStorage(transport);
 * ```
 */
export function initStorageChannel(c: IStorageChannel): void {
  void c
  warnStorageChannelIgnored()
}

/**
 * Initializes the global TuffTransport for storage operations.
 */
export function initStorageTransport(t: ITuffTransport): void {
  transport = t
  initializeStorageInstances()
}

/**
 * Global registry of storage instances.
 */
const GLOBAL_STORAGE_MAP_KEY = '__talex_touch_storages__'

type GlobalStorageMap = Map<string, TouchStorage<any>>

function getGlobalStorageMap(): GlobalStorageMap {
  const globalObj = globalThis as typeof globalThis & {
    [GLOBAL_STORAGE_MAP_KEY]?: GlobalStorageMap
  }
  if (!globalObj[GLOBAL_STORAGE_MAP_KEY]) {
    globalObj[GLOBAL_STORAGE_MAP_KEY] = new Map<string, TouchStorage<any>>()
  }
  return globalObj[GLOBAL_STORAGE_MAP_KEY]!
}

export const storages: GlobalStorageMap = getGlobalStorageMap()

function initializeStorageInstances(): void {
  for (const storage of storages.values()) {
    storage.initializeChannel()
  }
}

const GLOBAL_SINGLETON_KEY = '__talex_touch_storage_singletons__'
type StorageSingletonMap = Map<string, unknown>

function getSingletonMap(): StorageSingletonMap {
  const globalObj = globalThis as typeof globalThis & {
    [GLOBAL_SINGLETON_KEY]?: StorageSingletonMap
  }
  if (!globalObj[GLOBAL_SINGLETON_KEY]) {
    globalObj[GLOBAL_SINGLETON_KEY] = new Map<string, unknown>()
  }
  return globalObj[GLOBAL_SINGLETON_KEY]!
}

/**
 * Retrieves an existing storage singleton registered on the global scope,
 * or creates it lazily when missing. Useful to avoid duplicate TouchStorage
 * instantiations under HMR or multi-renderer scenarios.
 */
export function getOrCreateStorageSingleton<T>(key: string, factory: () => T): T {
  const map = getSingletonMap()
  if (map.has(key)) {
    return map.get(key) as T
  }
  const instance = factory()
  map.set(key, instance)
  return instance
}

/**
 * Creates a proxy that lazily initializes a singleton storage instance and
 * ensures all method calls are bound to the real instance so private fields
 * stay accessible (Proxy `this` would otherwise break private member access).
 */
export function createStorageProxy<T extends object>(key: string, factory: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const instance = getOrCreateStorageSingleton(key, factory)
      const property = (instance as Record<PropertyKey, unknown>)[prop as PropertyKey]
      return typeof property === 'function'
        ? property.bind(instance)
        : property
    },
  })
}

export function createStorageDataProxy<TData extends object>(
  storage: { data: TData },
): TData {
  return new Proxy({} as TData, {
    get(_target, prop) {
      const data = storage.data as Record<PropertyKey, unknown>
      const value = data[prop as PropertyKey]
      return typeof value === 'function' ? value.bind(data) : value
    },
    set(_target, prop, value) {
      (storage.data as Record<PropertyKey, unknown>)[prop as PropertyKey] = value
      return true
    },
    has(_target, prop) {
      return prop in (storage.data as Record<PropertyKey, unknown>)
    },
    ownKeys() {
      return Reflect.ownKeys(storage.data as Record<PropertyKey, unknown>)
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Object.getOwnPropertyDescriptor(
        storage.data as Record<PropertyKey, unknown>,
        prop,
      )
    },
  })
}

/**
 * Save result from main process
 */
export type SaveResult = StorageSaveResult

interface LoadRemoteOptions {
  retryDirtySave?: boolean
  throwOnError?: boolean
}

interface LoadRemoteResult {
  shouldRetrySave: boolean
}

interface ExecuteSaveOptions {
  force?: boolean
  conflictRetryDepth?: number
}

const MAX_CONFLICT_RETRY_DEPTH = 2

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * A reactive storage utility with optional auto-save and update subscriptions.
 *
 * @template T Shape of the stored data.
 */
export class TouchStorage<T extends object> {
  readonly #qualifiedName: string
  #autoSave = false
  #autoSaveStopHandle?: WatchHandle
  #assigning = false
  readonly originalData: T
  private readonly _onUpdate: Array<() => void> = []
  #transportInitialized = false
  #currentVersion = 0
  #isRemoteUpdate = false
  #hydrated = false
  readonly #hydratedPromise: Promise<void>
  #resolveHydratedPromise: (() => void) | null = null
  #pendingSave = false
  #localDirty = false
  #lastSyncedSnapshot: T | null = null
  #inFlightSnapshot: unknown = null
  #updateListenerMode: 'transport' | null = null
  #updateListenerToken = 0
  #updateStreamController: StreamController | null = null
  #updateChannelCleanup: (() => void) | null = null

  /**
   * Reactive saving state — true while a save is in flight.
   */
  public readonly savingState = ref(false)

  /**
   * The reactive data exposed to users.
   */
  public data: UnwrapNestedRefs<T>

  /**
   * Creates a new reactive storage instance.
   * NOTE: storage bootstrap can be called later; storage will sync once
   * transport is ready.
   *
   * @param qName Globally unique name for the instance
   * @param initData Initial data to populate the storage
   * @param onUpdate Optional callback when data is updated
   *
   * @throws {Error} If storage with same name already exists
   *
   * @example
   * ```ts
   * // First initialize storage transport
   * initializeRendererStorage(transport);
   *
   * // Then create storage instances
   * const settings = new TouchStorage('settings', { darkMode: false });
   * ```
   */
  constructor(
    qName: string,
    initData: T,
    onUpdate?: () => void,
    options?: TouchStorageOptions,
  ) {
    if (!transport) {
      if (isElectronRenderer()) {
        // Allow lazy initialization; transport can be set later.
      }
    }
    void options

    if (storages.has(qName)) {
      throw new Error(`Storage "${qName}" already exists`)
    }

    this.#qualifiedName = qName
    this.originalData = initData
    this.data = reactive({ ...initData }) as UnwrapNestedRefs<T>
    this.#lastSyncedSnapshot = cloneValue(initData) as T
    this.#hydratedPromise = new Promise((resolve) => {
      this.#resolveHydratedPromise = resolve
    })

    if (onUpdate)
      this._onUpdate.push(onUpdate)

    // Register to storages map immediately
    storages.set(qName, this)

    if (transport) {
      // Initialize transport-dependent operations immediately when ready
      this.#initializeChannel()
    }
  }

  /**
   * Initialize transport-dependent operations.
   * Called immediately in constructor after transport validation.
   */
  #initializeChannel(): void {
    const firstInitialization = !this.#transportInitialized

    this.#transportInitialized = true

    if (firstInitialization) {
      void this.#loadFromRemoteWithVersion()
    }

    this.#registerUpdateListener()

    // Start auto-save watcher AFTER initial data load
    if (firstInitialization && this.#autoSave && !this.#autoSaveStopHandle) {
      this.#startAutoSaveWatcher()
    }
  }

  public initializeChannel(): void {
    this.#initializeChannel()
  }

  #notifyHydrated(): void {
    if (!this.#hydrated)
      return
    if (this.#resolveHydratedPromise) {
      this.#resolveHydratedPromise()
      this.#resolveHydratedPromise = null
    }
  }

  async #getVersionedAsync(): Promise<StorageGetVersionedResponse | null> {
    if (transport) {
      return await transport.send(StorageEvents.app.getVersioned, { key: this.#qualifiedName })
    }
    warnStorageChannelIgnored()
    return null
  }

  async #getAsync(): Promise<Partial<T>> {
    if (transport) {
      const data = await transport.send(StorageEvents.app.get, { key: this.#qualifiedName })
      return (data as Partial<T>) ?? {}
    }
    warnStorageChannelIgnored()
    return {}
  }

  async #saveRemote(request: StorageSaveRequest): Promise<SaveResult> {
    if (transport) {
      try {
        const result = await transport.send(StorageEvents.app.save, request)
        return this.#normalizeSaveResult(result)
      }
      catch (error) {
        // Mirror the main side, which deliberately reports a closed gate as a value rather than a
        // rejection. A `saveDurable` caller gates a lifecycle step on this and has to tell a
        // conflict from "the request never arrived"; an escaping transport error gave it neither,
        // and renderer logs do not reach the main log, so the reason was lost entirely.
        console.warn(`[TouchStorage] save("${this.#qualifiedName}") transport send failed`, error)
        return { success: false, version: this.#currentVersion, reason: 'transport' }
      }
    }
    warnStorageChannelIgnored()
    void request
    return { success: false, version: 0, reason: 'transport' }
  }

  #normalizeSaveResult(result: unknown): SaveResult {
    if (isRecord(result) && typeof result.success === 'boolean') {
      const conflict = result.conflict === true ? true : undefined
      return {
        success: result.success,
        version: typeof result.version === 'number' ? result.version : this.#currentVersion,
        conflict,
        // Main labels its own refusals; a failure it left unlabelled is honestly just `rejected`.
        // Dropping this field here is what let an IPC timeout be reported as a storage-service
        // refusal, so a failure without a reason is the only case that loses detail.
        reason: result.success
          ? undefined
          : conflict
            ? 'conflict'
            : ((result.reason as StorageSaveFailureReason | undefined) ?? 'rejected'),
      }
    }

    console.warn(`[TouchStorage] #executeSave("${this.#qualifiedName}") received invalid save result`, {
      resultType: result === null ? 'null' : typeof result,
    })
    return { success: false, version: this.#currentVersion, reason: 'rejected' }
  }

  #registerUpdateListener(): void {
    if (transport) {
      this.#registerTransportUpdateListener()
    }
  }

  #registerTransportUpdateListener(): void {
    if (!transport || this.#updateListenerMode === 'transport') {
      return
    }

    this.#disposeUpdateListener()
    this.#updateListenerMode = 'transport'
    const token = ++this.#updateListenerToken

    transport.stream(StorageEvents.app.updated, undefined, {
      onData: (payload: StorageUpdateNotification) => {
        this.#handleUpdateNotification(payload.key, payload.version)
      },
    }).then((stream) => {
      if (this.#updateListenerMode !== 'transport' || token !== this.#updateListenerToken) {
        stream.cancel()
        return
      }
      this.#updateStreamController = stream
    }).catch((error) => {
      if (this.#updateListenerMode !== 'transport' || token !== this.#updateListenerToken) {
        return
      }

      this.#updateListenerMode = null
      this.#updateStreamController = null
      console.error('[TouchStorage] Failed to subscribe to storage updates:', error)
    })
  }

  #handleUpdateNotification(name: string, version?: number): void {
    if (name !== this.#qualifiedName) {
      return
    }

    // Only reload if remote version is newer
    if (version === undefined || version > this.#currentVersion) {
      void this.#loadFromRemoteWithVersion()
    }
  }

  #disposeUpdateListener(): void {
    this.#updateListenerToken++
    this.#updateChannelCleanup?.()
    this.#updateChannelCleanup = null
    this.#updateStreamController?.cancel()
    this.#updateStreamController = null
    this.#updateListenerMode = null
  }

  /**
   * Load from remote and update version
   * @private
   */
  async #loadFromRemoteWithVersion(options: LoadRemoteOptions = {}): Promise<LoadRemoteResult> {
    if (!transport) {
      return { shouldRetrySave: false }
    }
    try {
      const versionedResult = await this.#getVersionedAsync()
      if (versionedResult) {
        const shouldApply = versionedResult.version > this.#currentVersion || !this.#hydrated
        if (shouldApply) {
          const patch = this.#localDirty
            ? buildPatch(this.#lastSyncedSnapshot ?? {}, toPlainStorageValue(this.data))
            : null
          const patchHasChanges = Boolean(patch && (patch.set.length > 0 || patch.unset.length > 0))
          const remoteData = (versionedResult.data ?? {}) as Partial<T>

          this.#currentVersion = versionedResult.version
          this.#isRemoteUpdate = true
          this.assignData(remoteData, true, true)
          const remoteSnapshot = cloneValue(toPlainStorageValue(this.data) as T) as T
          if (patchHasChanges && patch) {
            this.#applyPatchSilently(patch)
            this.#localDirty = true
          }
          else {
            this.#localDirty = false
          }
          this.#isRemoteUpdate = false

          this.#lastSyncedSnapshot = patchHasChanges
            ? remoteSnapshot
            : cloneValue(toPlainStorageValue(this.data) as T) as T
          this.#hydrated = true
          this.#notifyHydrated()
          const shouldRetrySave = this.#pendingSave || patchHasChanges
          if (shouldRetrySave) {
            this.#pendingSave = false
            if (options.retryDirtySave !== false) {
              this.#saveToRemoteInBackground({ force: true })
            }
          }
          return { shouldRetrySave }
        }
        return { shouldRetrySave: false }
      }

      const result = await this.#getAsync()
      this.#currentVersion = Math.max(this.#currentVersion, 1)
      this.#isRemoteUpdate = true
      this.assignData(result as Partial<T>, true, true)
      this.#isRemoteUpdate = false
      this.#lastSyncedSnapshot = cloneValue(toPlainStorageValue(this.data) as T) as T
      this.#hydrated = true
      this.#notifyHydrated()
      const shouldRetrySave = this.#pendingSave
      if (shouldRetrySave) {
        this.#pendingSave = false
        if (options.retryDirtySave !== false) {
          this.#saveToRemoteInBackground({ force: true })
        }
      }
      return { shouldRetrySave }
    }
    catch (error) {
      console.error(`[TouchStorage] Failed to load "${this.#qualifiedName}" from remote:`, error)
      this.#hydrated = true
      this.#notifyHydrated()
      if (options.throwOnError) {
        throw error
      }
      return { shouldRetrySave: false }
    }
  }

  /**
   * Returns the unique identifier of this storage.
   *
   * @example
   * ```ts
   * console.log(userStore.getQualifiedName()); // "user"
   * ```
   */
  getQualifiedName(): string {
    return this.#qualifiedName
  }

  isHydrated(): boolean {
    return this.#hydrated
  }

  whenHydrated(): Promise<void> {
    if (this.#hydrated)
      return Promise.resolve()
    return this.#hydratedPromise
  }

  /**
   * Checks whether auto-save is currently enabled.
   *
   * @example
   * ```ts
   * if (store.isAutoSave()) console.log("Auto-save is on!");
   * ```
   */
  isAutoSave(): boolean {
    return this.#autoSave
  }

  /**
   * Saves the current data to remote storage.
   *
   * @param options Optional configuration
   * @param options.force Force save even if data is being assigned
   *
   * @example
   * ```ts
   * await store.saveToRemote();
   * ```
   */
  async #executeSave(options?: ExecuteSaveOptions): Promise<void> {
    if (!transport) {
      console.warn(`[TouchStorage] #executeSave("${this.#qualifiedName}") SKIP: no transport`)
      if (isElectronRenderer()) {
        throw new TouchStorageSaveError('Storage transport is not initialized', {
          key: this.#qualifiedName,
          reason: 'transport-uninitialized',
        })
      }
      return
    }

    if (this.#assigning && !options?.force) {
      console.warn(`[TouchStorage] #executeSave("${this.#qualifiedName}") SKIP: assigning (force=${options?.force})`)
      return
    }

    // Skip save if this is a remote update (to avoid echo)
    if (this.#isRemoteUpdate) {
      console.warn(`[TouchStorage] #executeSave("${this.#qualifiedName}") SKIP: isRemoteUpdate`)
      return
    }
    if (!this.#hydrated) {
      console.warn(`[TouchStorage] #executeSave("${this.#qualifiedName}") SKIP: not hydrated, queueing`)
      this.#pendingSave = true
      this.#localDirty = true
      return
    }

    const rawData = toPlainStorageValue(this.data)
    const hasLocalChanges = !isEqual(this.#lastSyncedSnapshot, rawData)
    if (hasLocalChanges) {
      this.#localDirty = true
    }
    else if (!options?.force) {
      this.#localDirty = false
      return
    }

    this.savingState.value = true
    this.#inFlightSnapshot = rawData
    try {
      const result = await this.#saveRemote({
        key: this.#qualifiedName,
        value: rawData,
        clear: false,
        version: this.#currentVersion,
      })

      if (result.success) {
        this.#currentVersion = result.version
        const currentData = toPlainStorageValue(this.data)
        this.#lastSyncedSnapshot = cloneValue(rawData as T) as T
        this.#localDirty = !isEqual(rawData, currentData)
      }
      else if (result.conflict) {
        console.warn(`[TouchStorage] Conflict detected for "${this.#qualifiedName}", reloading...`)
        const conflictRetryDepth = options?.conflictRetryDepth ?? 0
        if (conflictRetryDepth >= MAX_CONFLICT_RETRY_DEPTH) {
          throw new TouchStorageSaveError('Storage save conflict persisted after reload', {
            key: this.#qualifiedName,
            reason: 'conflict',
            version: result.version,
          })
        }
        try {
          const loadResult = await this.#loadFromRemoteWithVersion({
            retryDirtySave: false,
            throwOnError: true,
          })
          if (loadResult.shouldRetrySave) {
            await this.#executeSave({
              force: true,
              conflictRetryDepth: conflictRetryDepth + 1,
            })
          }
        }
        catch (error) {
          if (error instanceof TouchStorageSaveError) {
            throw error
          }
          throw new TouchStorageSaveError('Storage save conflict reload failed', {
            key: this.#qualifiedName,
            reason: 'conflict-reload-failed',
            version: result.version,
          })
        }
      }
      else {
        throw new TouchStorageSaveError('Storage save returned an unsuccessful result', {
          key: this.#qualifiedName,
          reason: result.reason ?? 'rejected',
          version: result.version,
        })
      }
    }
    finally {
      this.#inFlightSnapshot = null
      this.savingState.value = false
    }
  }

  saveToRemote = useDebounceFn(async (options?: { force?: boolean }): Promise<void> => {
    return this.#executeSave(options)
  }, 300)

  /**
   * Durably persists a detached snapshot, for callers gating a lifecycle step on the write.
   *
   * Such callers must not mutate the reactive state first — its 300 ms debounce would race
   * the write they are waiting on — so they pass the intended snapshot here and apply it
   * locally only after this resolves successfully. Going through the store rather than a raw
   * transport send is what keeps `#currentVersion` in step with the server; a direct send
   * advances the server version behind the store's back and makes the next autosave conflict.
   *
   * @param snapshot Value to persist. Not applied to `data`; the caller owns that.
   * @returns The save result. `success: false` means the caller must keep its gate closed.
   */
  async saveDurable(snapshot: T): Promise<SaveResult> {
    const value = toPlainStorageValue(snapshot)
    const result = await this.#saveRemote({
      key: this.#qualifiedName,
      value,
      clear: false,
      persist: true,
      // An unhydrated store has no trustworthy baseline, and version 0 would read as a stale
      // write and come back as a conflict. Let the server accept it unconditionally instead.
      version: this.#hydrated ? this.#currentVersion : undefined,
    })

    if (result.success) {
      this.#currentVersion = result.version
      // The caller applies this snapshot to `data` next. Recording it as synced keeps that
      // mutation from triggering a redundant autosave of a value the server already holds.
      this.#lastSyncedSnapshot = cloneValue(value as T) as T
      this.#localDirty = false
    }

    return result
  }

  /**
   * Enables or disables auto-saving.
   *
   * @param autoSave Whether to enable auto-saving
   * @returns The current instance for chaining
   *
   * @example
   * ```ts
   * store.setAutoSave(true);
   * ```
   */
  setAutoSave(autoSave: boolean): this {
    this.#autoSave = autoSave

    this.#autoSaveStopHandle?.()
    this.#autoSaveStopHandle = undefined

    if (autoSave && this.#transportInitialized) {
      this.#startAutoSaveWatcher()
    }

    return this
  }

  #startAutoSaveWatcher(): void {
    this.#autoSaveStopHandle = watch(
      this.data,
      () => {
        if (this.#assigning) {
          return
        }

        this.#runAutoSavePipeline()
      },
      { deep: true },
    )
  }

  #runAutoSavePipeline(options?: { force?: boolean }): void {
    this.#localDirty = true
    this._onUpdate.forEach((fn) => {
      try {
        fn()
      }
      catch (e) {
        console.error(`[TouchStorage] onUpdate error in "${this.#qualifiedName}":`, e)
      }
    })

    this.#saveToRemoteInBackground(options)
  }

  #saveToRemoteInBackground(options?: ExecuteSaveOptions): void {
    void this.saveToRemote(options).catch((error) => {
      this.#handleBackgroundSaveError(error)
    })
  }

  #handleBackgroundSaveError(error: unknown): void {
    console.error(`[TouchStorage] Background save failed for "${this.#qualifiedName}":`, error)
  }

  #applyPatchSilently(patch: StoragePatch): void {
    if (patch.set.length === 0 && patch.unset.length === 0) {
      return
    }

    if (this.#autoSave) {
      this.#assigning = true
    }

    applyPatch(this.data as Record<string, unknown>, patch)

    if (this.#autoSave) {
      const resetAssigning = () => {
        this.#assigning = false
      }

      if (typeof queueMicrotask === 'function') {
        queueMicrotask(resetAssigning)
      }
      else {
        Promise.resolve().then(resetAssigning)
      }
    }
  }

  /**
   * Registers a callback that runs when data changes (only triggered in auto-save mode).
   *
   * @param fn Callback function
   *
   * @example
   * ```ts
   * store.onUpdate(() => {
   *   console.log('Data changed');
   * });
   * ```
   */
  onUpdate(fn: () => void): void {
    this._onUpdate.push(fn)
  }

  /**
   * Removes a previously registered update callback.
   *
   * @param fn The same callback used in `onUpdate`
   *
   * @example
   * ```ts
   * const cb = () => console.log("Change!");
   * store.onUpdate(cb);
   * store.offUpdate(cb);
   * ```
   */
  offUpdate(fn: () => void): void {
    const index = this._onUpdate.indexOf(fn)
    if (index !== -1) {
      this._onUpdate.splice(index, 1)
    }
  }

  /**
   * Internal method to assign new values and trigger update events. (Debounced)
   *
   * @param newData Partial update data
   * @param stopWatch Whether to stop the watcher after assignment
   */
  assignDataDebounced = useDebounceFn(this.assignData.bind(this), 100)

  /**
   * Internal method to assign new values and trigger update events.
   *
   * @param newData Partial update data
   * @param stopWatch Whether to stop the watcher during assignment
   * @param skipSave Whether to skip saving (for remote updates)
   */
  private assignData(newData: Partial<T>, stopWatch: boolean = true, skipSave: boolean = false): void {
    if (stopWatch && this.#autoSave) {
      this.#assigning = true
    }

    Object.assign(this.data, newData)

    if (stopWatch && this.#autoSave) {
      const resetAssigning = () => {
        this.#assigning = false
      }

      if (typeof queueMicrotask === 'function') {
        queueMicrotask(resetAssigning)
      }
      else {
        Promise.resolve().then(resetAssigning)
      }

      // Only run auto-save pipeline if not a remote update
      if (!skipSave && !this.#isRemoteUpdate) {
        this.#runAutoSavePipeline({ force: true })
      }
    }
  }

  /**
   * Applies new data to the current storage instance. Use with caution.
   *
   * @param data Partial object to merge into current data
   * @returns The current instance for chaining
   *
   * @example
   * ```ts
   * store.applyData({ theme: 'dark' });
   * ```
   */
  applyData(data: Partial<T>): this {
    this.assignData(data)
    return this
  }

  /**
   * Applies remote snapshot data without triggering local auto-save echo.
   *
   * @param data Snapshot data pulled from remote sync source.
   * @returns The current instance for chaining
   */
  applyRemoteSnapshot(data: Partial<T>): this {
    this.#isRemoteUpdate = true
    try {
      this.assignData(data, true, true)
      this.#lastSyncedSnapshot = cloneValue(toRaw(this.data) as T) as T
      this.#localDirty = false
    }
    finally {
      this.#isRemoteUpdate = false
    }
    return this
  }

  /**
   * Reloads data from remote storage and applies it.
   *
   * @returns The current instance
   *
   * @example
   * ```ts
   * await store.reloadFromRemote();
   * ```
   */
  async reloadFromRemote(): Promise<this> {
    if (!transport) {
      throw new Error('TouchStorage: transport not initialized')
    }

    const versionedResult = await this.#getVersionedAsync()
    if (versionedResult) {
      this.#currentVersion = versionedResult.version
      this.#isRemoteUpdate = true
      this.assignData(versionedResult.data as Partial<T>, true, true)
      this.#isRemoteUpdate = false
      this.#lastSyncedSnapshot = cloneValue(toRaw(this.data) as T) as T
      this.#hydrated = true
      this.#notifyHydrated()
      return this
    }

    const parsed = await this.#getAsync()
    this.#isRemoteUpdate = true
    this.assignData(parsed as Partial<T>, true, true)
    this.#isRemoteUpdate = false
    this.#lastSyncedSnapshot = cloneValue(toRaw(this.data) as T) as T
    this.#hydrated = true
    this.#notifyHydrated()

    return this
  }

  /**
   * Loads data from remote storage and applies it.
   * If transport is not initialized yet, this method will do nothing.
   *
   * @returns The current instance
   *
   * @example
   * ```ts
   * store.loadFromRemote();
   * ```
   */
  loadFromRemote(): this {
    if (!transport) {
      // Transport not initialized yet, data will be loaded when transport is ready
      return this
    }

    void this.#loadFromRemoteWithVersion()
    return this
  }

  /**
   * Get current version number
   * @returns Current version
   */
  getVersion(): number {
    return this.#currentVersion
  }

  /**
   * Flush unsaved changes immediately (for window close / reload).
   * Skips unhydrated, clean, or already-in-flight identical snapshots so
   * `beforeunload` does not blast redundant full-document IPC saves.
   * @returns `true` if a dirty save was dispatched, `false` if skipped.
   */
  saveSync(): boolean {
    if (!transport || this.#isRemoteUpdate || !this.#hydrated)
      return false

    const rawData = toPlainStorageValue(this.data)
    if (!this.#pendingSave && isEqual(this.#lastSyncedSnapshot, rawData)) {
      this.#localDirty = false
      return false
    }
    if (this.savingState.value && isEqual(this.#inFlightSnapshot, rawData))
      return false

    this.#localDirty = true
    void this.#executeSave({ force: true }).catch((error) => {
      this.#handleBackgroundSaveError(error)
    })
    return true
  }

  /**
   * Gets the current data state.
   *
   * @returns Current data
   *
   * @example
   * ```ts
   * const currentData = store.get();
   * ```
   */
  get(): T {
    return this.data as T
  }

  /**
   * Sets the entire data state.
   *
   * @param newData New data to replace current state
   * @returns The current instance for chaining
   *
   * @example
   * ```ts
   * store.set({ theme: 'dark', lang: 'en' });
   * ```
   */
  set(newData: T): this {
    this.assignData(newData as Partial<T>)
    return this
  }
}

interface StoragePatch {
  set: Array<{ path: string[], value: unknown }>
  unset: Array<string[]>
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
    if (!key)
      continue
    const next = cursor[key]
    if (!isPlainObject(next)) {
      cursor[key] = {}
    }
    cursor = cursor[key] as Record<string, unknown>
  }
  const lastKey = path[path.length - 1]
  if (!lastKey)
    return
  cursor[lastKey] = value
}

function unsetByPath(target: Record<string, unknown>, path: string[]): void {
  if (path.length === 0) {
    return
  }
  let cursor: Record<string, unknown> = target
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]
    if (!key)
      return
    const next = cursor[key]
    if (!isPlainObject(next)) {
      return
    }
    cursor = next as Record<string, unknown>
  }
  const lastKey = path[path.length - 1]
  if (!lastKey)
    return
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
      if (!isEqual(left[key], right[key])) {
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

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    }
    catch {
      // fall through
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T
  }
  catch {
    return value
  }
}

function toPlainStorageValue(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  const unwrapped = isRef(value) ? unref(value) : value
  if (!unwrapped || typeof unwrapped !== 'object') {
    return unwrapped
  }

  const raw = toRaw(unwrapped)
  if (!raw || typeof raw !== 'object') {
    return raw
  }
  if (seen.has(raw)) {
    return seen.get(raw)
  }
  if (Array.isArray(raw)) {
    const output: unknown[] = []
    seen.set(raw, output)
    for (const item of raw) {
      output.push(toPlainStorageValue(item, seen))
    }
    return output
  }
  if (isPlainObject(raw)) {
    const output: Record<string, unknown> = {}
    seen.set(raw, output)
    for (const [key, item] of Object.entries(raw)) {
      output[key] = toPlainStorageValue(item, seen)
    }
    return output
  }
  return cloneValue(raw)
}
