import type { TuffEvent } from '../event/types'
import type {
  TransportPortConfirmPayload,
  TransportPortEnvelope,
  TransportPortUpgradeRequest,
  TransportPortUpgradeResponse,
} from '../events'
import type {
  ITuffTransport,
  SendOptions,
  StreamController,
  StreamOptions,
  TransportPortHandle,
  TransportPortOpenOptions,
} from '../types'
import { assertTuffEvent } from '../event/builder'
import { TransportEvents } from '../events'
import {
  isTransportPortConfirmPayload,
  subscribeTransportPortHandoff,
} from '../port-handoff'
import { TRANSPORT_MUX_CHANNEL } from './constants'
import { MuxPortClient } from './mux-client'
import { isMuxPortEnabled, isPortChannelEnabled } from './port-policy'
import { startClientStream } from './stream/client-runtime'

interface IpcRendererLike {
  on?: (channel: string, listener: (event: any, ...args: any[]) => void) => void
  removeListener?: (channel: string, listener: (event: any, ...args: any[]) => void) => void
}

interface PortConfirmRecord {
  port: MessagePort
  payload: TransportPortConfirmPayload
}

interface QueuedPortConfirm extends PortConfirmRecord {
  timeout?: ReturnType<typeof setTimeout>
}

const PORT_CONFIRM_TIMEOUT_MS = 10000
// A confirm can only arrive while the main process still holds the record, so an abandoned id is
// worthless once the main-side reap window has elapsed. Bounding by age and count keeps a long
// session from accumulating one string per failed open. Mirrors renderer-transport.ts.
const ABANDONED_PORT_RETENTION_MS = 30000
const ABANDONED_PORT_MAX_ENTRIES = 64

function resolveIpcRenderer(): IpcRendererLike | null {
  if (typeof globalThis === 'undefined') {
    return null
  }

  const g = globalThis as any
  const electron = g.electron ?? g.window?.electron
  if (electron?.ipcRenderer) {
    return electron.ipcRenderer as IpcRendererLike
  }

  const hasInjectedRequire = typeof g.require === 'function'
  const isElectronRuntime = Boolean(
    typeof process !== 'undefined'
    && (process.versions as Record<string, string | undefined> | undefined)?.electron,
  )
  // Guard bare Node `require('electron')` on `process.versions?.electron` so plain Node / Vitest
  // workers never load the npm `electron` package stub (which downloads the Electron binary).
  const requireFn = hasInjectedRequire
    ? g.require
    : isElectronRuntime && typeof require === 'function'
      ? require
      : null
  if (!requireFn) {
    return null
  }

  try {
    const electronModule = requireFn('electron')
    return electronModule?.ipcRenderer as IpcRendererLike
  }
  catch {
    return null
  }
}

function resolvePluginName(): string | undefined {
  const plugin = (globalThis as any)?.$plugin
  const name = plugin?.name
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined
}

interface CacheEntry {
  value: unknown
  expiresAt?: number
}

interface PortEventSubscription {
  refCount: number
  handle: TransportPortHandle | null
  cleanup: (() => void) | null
  opening: Promise<TransportPortHandle | null> | null
  closing: boolean
}

interface CacheConfig {
  key?: string
  mode: 'prefer' | 'only'
  ttlMs?: number
}

function normalizeCacheOptions(options?: SendOptions): CacheConfig | null {
  if (!options?.cache) {
    return null
  }

  if (options.cache === true) {
    return { mode: 'prefer' }
  }

  const mode = options.cache.mode ?? 'prefer'
  return {
    key: options.cache.key,
    mode,
    ttlMs: options.cache.ttlMs,
  }
}

function buildCacheKey(eventName: string, payload: unknown, overrideKey?: string): string | null {
  if (overrideKey) {
    return overrideKey
  }

  if (payload === undefined) {
    return `${eventName}:__void__`
  }

  try {
    return `${eventName}:${JSON.stringify(payload)}`
  }
  catch {
    // A payload JSON.stringify refuses (circular, BigInt, a throwing toJSON) has no
    // distinguishing key. The previous fallback was Object.prototype.toString.call(payload),
    // a constant for every plain object -- so two sends on one event with different circular
    // payloads shared the entry and the second returned the first's response without ever
    // reaching the main process. Refusing to key it makes the caller skip the cache: an
    // uncached round-trip is slower, a wrong cached answer is a bug.
    return null
  }
}

interface PluginChannelLike {
  send?: (eventName: string, payload?: any) => Promise<any>
  sendToMain?: (eventName: string, payload?: any) => Promise<any>
  regChannel?: (eventName: string, handler: (data: any) => any) => () => void
  onMain?: (eventName: string, handler: (event: any) => any) => () => void
}

function unwrapPayload<T>(raw: unknown): T {
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    if ('data' in record && 'header' in record) {
      return (record as any).data as T
    }
  }
  return raw as T
}

export class TuffPluginTransport implements ITuffTransport {
  private cache = new Map<string, CacheEntry>()
  private handlers = new Map<string, Set<(payload: any) => any>>()
  /**
   * Channel-level registrations made by on(). The per-handler disposer goes to the caller, but
   * destroy() has to be able to release the ones the caller never held.
   */
  private channelCleanups = new Set<() => void>()
  private streamControllers = new Map<string, StreamController>()
  private portCache = new Map<string, TransportPortHandle>()
  private portHandlesById = new Map<string, TransportPortHandle>()
  private pendingPortConfirms = new Map<
    string,
    {
      channel: string
      resolve: (record: PortConfirmRecord | null) => void
      timeout?: ReturnType<typeof setTimeout>
    }
  >()

  private queuedPortConfirms = new Map<string, QueuedPortConfirm>()
  /** portId -> expiry timestamp. A Set here grew for the life of the plugin session. */
  private abandonedPorts = new Map<string, number>()
  private portListenerCleanup: (() => void) | null = null
  private portEventSubscriptions = new Map<string, PortEventSubscription>()
  private muxClient: MuxPortClient | null = null
  private muxConnecting: Promise<boolean> | null = null
  private destroyed = false

  constructor(private readonly channel: PluginChannelLike) {}

  private dispatchMuxNotification(eventName: string, payload: unknown): void {
    const handlers = this.handlers.get(eventName)
    if (!handlers || handlers.size === 0) {
      return
    }
    handlers.forEach((handler) => {
      Promise.resolve(handler(payload)).catch((error) => {
        const errorMessage = error instanceof Error ? error.message : String(error)
        console.error(`[TuffPluginTransport] Mux handler error for "${eventName}":`, errorMessage)
      })
    })
  }

  get isMuxPortActive(): boolean {
    return Boolean(this.muxClient?.isAlive)
  }

  /**
   * Connects a persistent plugin-scoped multiplexed `MessagePort` bound to this surface's
   * authoritative `PluginActivationIdentity`.
   */
  async connectMuxPort(options: { timeoutMs?: number } = {}): Promise<boolean> {
    if (this.destroyed || !isMuxPortEnabled()) {
      return false
    }
    if (this.muxClient?.isAlive) {
      return true
    }
    if (this.muxConnecting) {
      return await this.muxConnecting
    }

    const timeoutMs = options.timeoutMs ?? PORT_CONFIRM_TIMEOUT_MS
    this.muxConnecting = (async () => {
      try {
        if (!this.ensurePortListener()) {
          return false
        }
        const pluginName = resolvePluginName()
        const scope = pluginName ? 'plugin' : 'window'
        const response = await this.upgrade({
          channel: TRANSPORT_MUX_CHANNEL,
          scope,
          plugin: pluginName,
        })
        if (!response.accepted || !response.portId) {
          return false
        }
        const record = await this.waitForPortConfirm(
          response.portId,
          TRANSPORT_MUX_CHANNEL,
          timeoutMs,
        )
        if (!record || this.destroyed) {
          try {
            record?.port.close()
          }
          catch {}
          return false
        }
        try {
          await this.send(TransportEvents.port.confirm, record.payload)
        }
        catch {
          try {
            record.port.close()
          }
          catch {}
          void this.send(TransportEvents.port.close, {
            channel: TRANSPORT_MUX_CHANNEL,
            portId: record.payload.portId,
            reason: 'confirm_failed',
          }).catch(() => {})
          return false
        }
        if (this.destroyed) {
          try {
            record.port.close()
          }
          catch {}
          return false
        }
        const client = new MuxPortClient({
          portId: record.payload.portId,
          port: record.port,
          onNotify: (eventName, payload) => {
            this.dispatchMuxNotification(eventName, payload)
          },
          onClose: () => {
            if (this.muxClient === client) {
              this.muxClient = null
            }
          },
        })
        this.muxClient = client
        return true
      }
      catch {
        return false
      }
      finally {
        this.muxConnecting = null
      }
    })()

    return await this.muxConnecting
  }

  async send<TReq, TRes>(
    event: TuffEvent<TReq, TRes> | TuffEvent<void, TRes>,
    payload?: TReq | void,
    options?: SendOptions,
  ): Promise<TRes> {
    assertTuffEvent(event as any, 'TuffPluginTransport.send')

    const eventName = (event as any).toEventName() as string
    const cacheConfig = normalizeCacheOptions(options)
    // null when the payload cannot be serialized into a distinguishing key; such a send is
    // uncacheable in both directions rather than sharing an entry with every other one.
    const cacheKey = cacheConfig ? buildCacheKey(eventName, payload, cacheConfig.key) : null
    if (cacheConfig) {
      if (cacheKey !== null) {
        const entry = this.cache.get(cacheKey)
        if (entry) {
          if (entry.expiresAt === undefined || entry.expiresAt > Date.now()) {
            return entry.value as TRes
          }
          this.cache.delete(cacheKey)
        }
      }
      if (cacheConfig.mode === 'only') {
        throw new Error(`[TuffTransport] Cache miss for \"${eventName}\"`)
      }
    }

    const sender = typeof this.channel.sendToMain === 'function'
      ? this.channel.sendToMain.bind(this.channel)
      : typeof this.channel.send === 'function'
        ? this.channel.send.bind(this.channel)
        : null

    if (!sender) {
      throw new Error('[TuffPluginTransport] Channel send function not available')
    }

    const shouldPassPayload = payload !== undefined
    let result: unknown
    const isPortControlEvent = eventName.startsWith('transport:port:')
    if (!isPortControlEvent && this.muxClient?.isAlive) {
      if (options?.fireAndForget && this.muxClient.sendNotify(eventName, shouldPassPayload ? payload : undefined)) {
        result = undefined
      }
      else {
        try {
          result = await this.muxClient.sendRequest(eventName, shouldPassPayload ? payload : undefined, {
            timeoutMs: options?.timeout,
            transfer: options?.transfer,
            autoTransfer: options?.autoTransfer,
          })
        }
        catch (muxError) {
          if (this.muxClient?.isAlive) {
            throw muxError
          }
          result = await sender(eventName, shouldPassPayload ? payload : undefined)
        }
      }
    }
    else {
      result = await sender(eventName, shouldPassPayload ? payload : undefined)
    }
    if (cacheConfig && cacheKey !== null) {
      const expiresAt = typeof cacheConfig.ttlMs === 'number' && Number.isFinite(cacheConfig.ttlMs)
        ? Date.now() + Math.max(0, cacheConfig.ttlMs)
        : undefined
      this.cache.set(cacheKey, { value: result, expiresAt })
    }
    return result as TRes
  }

  private formatPortErrorMessage(error?: unknown): string | null {
    if (!error)
      return null
    const raw = error instanceof Error ? error.message : String(error)
    if (!raw)
      return null
    const normalized = raw.replace(/\s+/g, ' ').trim()
    if (!normalized)
      return null
    return normalized.length > 200 ? `${normalized.slice(0, 200)}...` : normalized
  }

  private logPortIssue(channel: string, reason: string, error?: unknown): void {
    const channelName = channel.trim() || 'unknown'
    const detail = this.formatPortErrorMessage(error)
    const suffix = detail ? `: ${detail}` : ''
    console.warn(`[TuffTransport] Port issue for \"${channelName}\": ${reason}${suffix}`)
  }

  private ensurePortListener(): boolean {
    if (this.portListenerCleanup) {
      return true
    }

    const handoffCleanup = subscribeTransportPortHandoff((port, payload) => {
      this.handlePortConfirm(port, payload)
    })
    if (handoffCleanup) {
      this.portListenerCleanup = handoffCleanup
      return true
    }

    const ipcRenderer = resolveIpcRenderer()
    if (!ipcRenderer?.on || !ipcRenderer.removeListener) {
      return false
    }

    const eventName = TransportEvents.port.confirm.toEventName()
    const handler = (event: any, payload: unknown) => {
      const ports = event?.ports as readonly MessagePort[] | undefined
      this.handlePortConfirm(ports?.length === 1 ? ports[0] : undefined, payload)
    }

    ipcRenderer.on(eventName, handler)
    this.portListenerCleanup = () => {
      ipcRenderer.removeListener?.(eventName, handler)
    }

    return true
  }

  private handlePortConfirm(port: MessagePort | undefined, payload: unknown): void {
    const confirmPayload = isTransportPortConfirmPayload(payload) ? payload : null
    if (!confirmPayload || !port) {
      if (port) {
        try {
          port.close()
        }
        catch {}
      }
      this.logPortIssue(confirmPayload?.channel ?? 'unknown', 'confirm_payload_invalid')
      return
    }

    const { portId, channel } = confirmPayload
    if (this.abandonedPorts.delete(portId)) {
      try {
        port.close()
      }
      catch {}
      void this.send(TransportEvents.port.close, { channel, portId, reason: 'confirm_timeout' }).catch(() => {})
      return
    }

    if (this.queuedPortConfirms.has(portId) || this.portHandlesById.has(portId)) {
      try {
        port.close()
      }
      catch {}
      return
    }

    const record: PortConfirmRecord = { port, payload: confirmPayload }
    const pending = this.pendingPortConfirms.get(portId)
    if (pending) {
      this.pendingPortConfirms.delete(portId)
      if (pending.timeout) {
        clearTimeout(pending.timeout)
      }
      pending.resolve(record)
    }
    else {
      // The confirm beat its `openPort` waiter. Expire it if the waiter never shows up (the
      // upgrade round-trip rejected, or the opener was torn down), otherwise a live MessagePort
      // stays pinned here for the lifetime of the transport.
      const queued: QueuedPortConfirm = { ...record }
      queued.timeout = setTimeout(() => {
        this.discardQueuedPortConfirm(portId, 'confirm_unclaimed')
      }, PORT_CONFIRM_TIMEOUT_MS)
      this.queuedPortConfirms.set(portId, queued)
    }

    void this.send(TransportEvents.port.confirm, confirmPayload).catch(() => {})
  }

  private waitForPortConfirm(
    portId: string,
    channel: string,
    timeoutMs: number,
  ): Promise<PortConfirmRecord | null> {
    const queued = this.queuedPortConfirms.get(portId)
    if (queued) {
      this.queuedPortConfirms.delete(portId)
      if (queued.timeout) {
        clearTimeout(queued.timeout)
      }
      return Promise.resolve(queued)
    }

    if (timeoutMs <= 0) {
      this.rememberAbandonedPort(portId)
      void this.send(TransportEvents.port.close, { channel, portId, reason: 'confirm_timeout' }).catch(() => {})
      return Promise.resolve(null)
    }

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingPortConfirms.delete(portId)
        this.rememberAbandonedPort(portId)
        void this.send(TransportEvents.port.close, { channel, portId, reason: 'confirm_timeout' }).catch(() => {})
        resolve(null)
      }, timeoutMs)

      this.pendingPortConfirms.set(portId, { channel, resolve, timeout })
    })
  }

  /**
   * Records a port the plugin stopped waiting for so a late confirm is rejected instead of
   * building a handle nobody owns. Entries are evicted by age and count because a confirm can
   * never arrive once the main process has reaped the record.
   */
  private rememberAbandonedPort(portId: string): void {
    const now = Date.now()
    // Constant retention means insertion order is expiry order, so the first live entry ends
    // the sweep.
    for (const [id, expiresAt] of this.abandonedPorts) {
      if (expiresAt > now) {
        break
      }
      this.abandonedPorts.delete(id)
    }

    while (this.abandonedPorts.size >= ABANDONED_PORT_MAX_ENTRIES) {
      const oldest = this.abandonedPorts.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.abandonedPorts.delete(oldest)
    }

    this.abandonedPorts.set(portId, now + ABANDONED_PORT_RETENTION_MS)
  }

  private discardQueuedPortConfirm(portId: string, reason: string): void {
    const queued = this.queuedPortConfirms.get(portId)
    if (!queued) {
      return
    }

    this.queuedPortConfirms.delete(portId)
    if (queued.timeout) {
      clearTimeout(queued.timeout)
    }
    try {
      queued.port.close()
    }
    catch {}
    void this.send(TransportEvents.port.close, {
      channel: queued.payload.channel,
      portId,
      reason,
    }).catch(() => {})
  }

  private evictPortHandle(portId: string, channel?: string): void {
    this.portHandlesById.delete(portId)
    if (channel) {
      const cached = this.portCache.get(channel)
      if (cached?.portId === portId) {
        this.portCache.delete(channel)
      }
    }
  }

  private buildPortHandle(record: PortConfirmRecord, cache: boolean): TransportPortHandle {
    const { port, payload } = record
    const portId = payload.portId
    const channel = payload.channel

    let closing = false

    const handle: TransportPortHandle = {
      portId,
      channel,
      port,
      close: async (reason?: string) => {
        closing = true
        this.evictPortHandle(portId, channel)
        try {
          port.close()
        }
        catch {}
        await this.send(TransportEvents.port.close, {
          channel,
          portId,
          reason,
        }).catch(() => {})
      },
    }

    this.portHandlesById.set(portId, handle)
    if (cache) {
      this.portCache.set(channel, handle)
    }

    const onClose = () => {
      this.evictPortHandle(portId, channel)
      if (!closing) {
        this.logPortIssue(channel, 'port_closed')
      }
    }

    const onMessageError = () => {
      this.logPortIssue(channel, 'message_error')
      this.evictPortHandle(portId, channel)
      void this.send(TransportEvents.port.error, {
        channel,
        portId,
        error: { code: 'message_error', message: 'MessagePort messageerror' },
      }).catch(() => {})
    }

    if (typeof port.addEventListener === 'function') {
      port.addEventListener('close', onClose)
      port.addEventListener('messageerror', onMessageError)
    }
    if (typeof port.start === 'function') {
      port.start()
    }

    return handle
  }

  private normalizePortEventMessage<TReq>(raw: unknown, channel: string): TReq | null {
    if (!raw || typeof raw !== 'object') {
      return null
    }

    const record = raw as TransportPortEnvelope<TReq> & { payload?: TReq }
    if (record.channel && record.channel !== channel) {
      return null
    }

    if (record.type && record.type !== 'data') {
      if (record.type === 'error' && record.error?.message) {
        this.logPortIssue(channel, 'message_error', record.error.message)
      }
      return null
    }

    if (record.payload !== undefined) {
      return record.payload as TReq
    }

    return null
  }

  private dropPortEventSubscription(channel: string): void {
    const subscription = this.portEventSubscriptions.get(channel)
    if (!subscription)
      return
    subscription.cleanup?.()
    subscription.cleanup = null
    subscription.handle = null
    subscription.opening = null
    subscription.closing = true
    this.portEventSubscriptions.delete(channel)
  }

  private ensurePortEventSubscription(channel: string): void {
    if (!isPortChannelEnabled(channel)) {
      return
    }
    const existing = this.portEventSubscriptions.get(channel)
    if (existing) {
      existing.refCount += 1
      return
    }

    const subscription: PortEventSubscription = {
      refCount: 1,
      handle: null,
      cleanup: null,
      opening: null,
      closing: false,
    }

    this.portEventSubscriptions.set(channel, subscription)

    subscription.opening = this.openPort({ channel })
      .then((handle) => {
        if (!handle) {
          this.logPortIssue(channel, 'port_unavailable')
          this.dropPortEventSubscription(channel)
          return null
        }

        if (subscription.closing) {
          void handle.close('subscription_closed')
          this.dropPortEventSubscription(channel)
          return null
        }

        subscription.handle = handle
        const port = handle.port

        const messageHandler = (event: MessageEvent) => {
          const payload = this.normalizePortEventMessage<any>(event?.data, channel)
          if (payload === null)
            return
          const handlers = this.handlers.get(channel)
          if (!handlers || handlers.size === 0)
            return
          handlers.forEach((handler) => {
            Promise.resolve(handler(payload)).catch((error) => {
              const errorMessage = error instanceof Error ? error.message : String(error)
              console.error(`[TuffTransport] Handler error for \"${channel}\":`, errorMessage)
            })
          })
        }

        const closeHandler = () => {
          this.logPortIssue(channel, 'port_closed')
          this.dropPortEventSubscription(channel)
        }

        const errorHandler = () => {
          this.logPortIssue(channel, 'message_error')
          this.dropPortEventSubscription(channel)
        }

        if (typeof port.addEventListener === 'function') {
          port.addEventListener('message', messageHandler)
          port.addEventListener('messageerror', errorHandler)
          port.addEventListener('close', closeHandler)
          port.start?.()
          subscription.cleanup = () => {
            port.removeEventListener('message', messageHandler)
            port.removeEventListener('messageerror', errorHandler)
            port.removeEventListener('close', closeHandler)
          }
        }
        else {
          port.onmessage = messageHandler as any
          subscription.cleanup = () => {
            port.onmessage = null
          }
        }

        return handle
      })
      .catch((error) => {
        this.logPortIssue(channel, 'open_failed', error)
        this.dropPortEventSubscription(channel)
        return null
      })
  }

  private releasePortEventSubscription(channel: string): void {
    const subscription = this.portEventSubscriptions.get(channel)
    if (!subscription)
      return
    subscription.refCount -= 1
    if (subscription.refCount > 0)
      return

    subscription.closing = true
    subscription.cleanup?.()
    subscription.cleanup = null
    if (subscription.handle) {
      void subscription.handle.close('no_handlers')
    }
    this.portEventSubscriptions.delete(channel)
  }

  async upgrade(options: TransportPortUpgradeRequest): Promise<TransportPortUpgradeResponse> {
    return await this.send(TransportEvents.port.upgrade, options)
  }

  async openPort(options: TransportPortOpenOptions): Promise<TransportPortHandle | null> {
    const channel = options?.channel?.trim()
    if (!channel) {
      this.logPortIssue('unknown', 'missing_channel')
      return null
    }

    try {
      const useCache = options.force !== true
      if (useCache) {
        const cached = this.portCache.get(channel)
        if (cached) {
          return cached
        }
      }

      if (!this.ensurePortListener()) {
        this.logPortIssue(channel, 'ipc_unavailable')
        return null
      }

      const pluginName = options.plugin ?? resolvePluginName()
      const scope = options.scope ?? (pluginName ? 'plugin' : 'window')
      if (scope === 'plugin' && !pluginName) {
        this.logPortIssue(channel, 'plugin_required')
        return null
      }

      const response = await this.upgrade({
        channel,
        scope,
        windowId: options.windowId,
        plugin: scope === 'plugin' ? pluginName : options.plugin,
        permissions: options.permissions,
      })

      if (!response.accepted || !response.portId) {
        if (response.error) {
          const reason = response.error.code ? `upgrade_rejected:${response.error.code}` : 'upgrade_rejected'
          this.logPortIssue(channel, reason, response.error.message)
        }
        else {
          this.logPortIssue(channel, 'upgrade_rejected')
        }
        return null
      }

      const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(0, options.timeoutMs)
        : PORT_CONFIRM_TIMEOUT_MS
      const record = await this.waitForPortConfirm(response.portId, channel, timeoutMs)
      if (!record) {
        this.logPortIssue(channel, 'confirm_timeout')
        return null
      }

      return this.buildPortHandle(record, useCache)
    }
    catch (error) {
      this.logPortIssue(channel, 'open_failed', error)
      return null
    }
  }

  async stream<TReq, TChunk>(
    event: TuffEvent<TReq, AsyncIterable<TChunk>>,
    payload: TReq,
    options: StreamOptions<TChunk>,
  ): Promise<StreamController> {
    assertTuffEvent(event, 'TuffPluginTransport.stream')

    const sender = typeof this.channel.sendToMain === 'function'
      ? this.channel.sendToMain.bind(this.channel)
      : typeof this.channel.send === 'function'
        ? this.channel.send.bind(this.channel)
        : null

    if (!sender) {
      throw new Error('[TuffPluginTransport] Channel send function not available')
    }

    const registerChannel = (channelName: string, handler: (raw: unknown) => void): (() => void) => {
      if (typeof this.channel.onMain === 'function') {
        return this.channel.onMain(channelName, handler)
      }
      if (typeof this.channel.regChannel === 'function') {
        return this.channel.regChannel(channelName, handler)
      }
      throw new TypeError('[TuffPluginTransport] Channel on function not available')
    }

    return await startClientStream(
      {
        streamControllers: this.streamControllers,
        send: (eventName: string, streamPayload?: unknown) => sender(eventName, streamPayload),
        registerChannel,
        openPort: options.port === false ? undefined : this.openPort.bind(this),
        getActiveMuxStreamBridge: options.port === false
          ? undefined
          : () => (this.muxClient?.isAlive ? this.muxClient.asStreamBridge() : null),
        logPortFallback: this.logPortIssue.bind(this),
      },
      event.toEventName(),
      payload,
      options,
    )
  }

  on<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    handler: (payload: TReq) => TRes | Promise<TRes>,
  ): () => void {
    assertTuffEvent(event, 'TuffPluginTransport.on')

    const eventName = event.toEventName()
    const handlerSet = this.handlers.get(eventName) || new Set()
    const isFirstHandler = handlerSet.size === 0
    handlerSet.add(handler)
    this.handlers.set(eventName, handlerSet)
    if (isFirstHandler) {
      this.ensurePortEventSubscription(eventName)
    }

    let cleanupChannel: (() => void) | null = null
    if (typeof this.channel.onMain === 'function') {
      cleanupChannel = this.channel.onMain(eventName, raw => handler(unwrapPayload<TReq>(raw)))
    }
    else if (typeof this.channel.regChannel === 'function') {
      cleanupChannel = this.channel.regChannel(eventName, raw => handler(unwrapPayload<TReq>(raw)))
    }
    else {
      throw new TypeError('[TuffPluginTransport] Channel on function not available')
    }

    const releaseChannel = cleanupChannel
    this.channelCleanups.add(releaseChannel)

    return () => {
      handlerSet.delete(handler)
      if (handlerSet.size === 0) {
        this.handlers.delete(eventName)
        this.releasePortEventSubscription(eventName)
      }
      // Dropping it first keeps destroy() from calling the same cleanup a second time.
      if (this.channelCleanups.delete(releaseChannel))
        releaseChannel()
    }
  }

  async flush(): Promise<void> {

  }

  destroy(): void {
    this.destroyed = true
    if (this.muxClient) {
      const muxPortId = this.muxClient.portId
      this.muxClient.close('transport_destroy')
      this.muxClient = null
      void this.send(TransportEvents.port.close, {
        channel: TRANSPORT_MUX_CHANNEL,
        portId: muxPortId,
        reason: 'transport_destroy',
      }).catch(() => {})
    }
    this.muxConnecting = null

    for (const controller of Array.from(this.streamControllers.values())) {
      controller.cancel()
    }
    this.streamControllers.clear()
    // The channel registrations go too: on() hands its disposer to the caller, and a caller that
    // only kept the transport left the underlying onMain/regChannel attached, still firing
    // handlers against a destroyed transport.
    for (const cleanup of this.channelCleanups) {
      try {
        cleanup()
      }
      catch (error) {
        console.error('[TuffPluginTransport] Channel cleanup failed during destroy:', error)
      }
    }
    this.channelCleanups.clear()
    this.handlers.clear()

    if (this.portListenerCleanup) {
      this.portListenerCleanup()
      this.portListenerCleanup = null
    }

    for (const subscription of this.portEventSubscriptions.values()) {
      subscription.cleanup?.()
      subscription.cleanup = null
      if (subscription.handle) {
        void subscription.handle.close('transport_destroy').catch(() => {})
      }
    }
    this.portEventSubscriptions.clear()

    for (const handle of this.portHandlesById.values()) {
      void handle.close('transport_destroy').catch(() => {})
    }
    this.portHandlesById.clear()
    this.portCache.clear()

    for (const [portId, pending] of this.pendingPortConfirms) {
      if (pending.timeout) {
        clearTimeout(pending.timeout)
      }
      pending.resolve(null)
      void this.send(TransportEvents.port.close, {
        channel: pending.channel,
        portId,
        reason: 'transport_destroy',
      }).catch(() => {})
    }
    this.pendingPortConfirms.clear()

    for (const [portId, record] of this.queuedPortConfirms) {
      if (record.timeout) {
        clearTimeout(record.timeout)
      }
      try {
        record.port.close()
      }
      catch {}
      void this.send(TransportEvents.port.close, {
        channel: record.payload.channel,
        portId,
        reason: 'transport_destroy',
      }).catch(() => {})
    }
    this.queuedPortConfirms.clear()
    this.abandonedPorts.clear()
    this.cache.clear()
  }
}

export function createPluginTuffTransport(channel: PluginChannelLike): ITuffTransport {
  return new TuffPluginTransport(channel)
}
