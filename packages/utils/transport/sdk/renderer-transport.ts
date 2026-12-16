/**
 * @fileoverview Renderer-side TuffTransport implementation
 * @module @talex-touch/utils/transport/sdk/renderer-transport
 */

import type { TuffEvent } from '../event/types'
import type {
  TransportBatchRequest,
  TransportBatchResponse,
  TransportPortConfirmPayload,
  TransportPortEnvelope,
  TransportPortScope,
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
import { hasWindow } from '../../env'
import { useChannel } from '../../renderer/hooks/use-channel'
import { findCloneIssue, isCloneError, summarizeClonePayload } from '../../common/utils/clone-diagnostics'
import { assertTuffEvent, isTuffEvent } from '../event/builder'
import { TransportEvents } from '../events'
import {
  isTransportPortConfirmPayload,
  subscribeTransportPortHandoff,
} from '../port-handoff'
import {
  TRANSPORT_BATCH_DISPATCH_EVENT,
  TRANSPORT_MUX_CHANNEL,
  UNIFIED_RPC_INVOKE_CHANNEL,
} from './constants'
import { MuxPortClient } from './mux-client'
import { isMuxPortEnabled, isPortChannelEnabled } from './port-policy'
import { startClientStream } from './stream/client-runtime'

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
    // Same defect as the plugin transport (#880): the old fallback was a constant for every
    // plain object, so distinct circular payloads on one event shared a cache entry and the
    // second send got the first's response. Unkeyable means uncached, not cached-together.
    return null
  }
}

function safeInvoke<T>(reader: () => T): T | undefined {
  try {
    return reader()
  }
  catch {
    return undefined
  }
}

function summarizeInvalidEvent(event: unknown): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    valueType: typeof event,
    objectType: Object.prototype.toString.call(event),
  }

  if (!event || typeof event !== 'object') {
    summary.value = event
    return summary
  }

  const record = event as Record<string, unknown>
  const keys = Object.keys(record)
  summary.keys = keys.slice(0, 20)
  summary.keysCount = keys.length
  summary.brand = record.__brand
  summary.namespace = record.namespace
  summary.module = record.module
  summary.action = record.action
  summary.hasToEventName = typeof record.toEventName === 'function'
  summary.hasToString = typeof record.toString === 'function'

  const candidateEventName = safeInvoke(() => {
    const toEventName = record.toEventName
    return typeof toEventName === 'function' ? String(toEventName.call(event)) : undefined
  })
  if (candidateEventName) {
    summary.candidateEventName = candidateEventName
  }

  return summary
}


function resolveInvokeSender(): ((eventName: string, payload?: unknown) => Promise<unknown>) | null {
  if (typeof globalThis === 'undefined') {
    return null
  }

  const electron = (globalThis as any).electron ?? (globalThis as any).window?.electron
  const invoke = electron?.ipcRenderer?.invoke
  if (typeof invoke !== 'function') {
    return null
  }

  const bound = invoke.bind(electron.ipcRenderer)
  return (eventName: string, payload?: unknown) =>
    bound(UNIFIED_RPC_INVOKE_CHANNEL, { event: eventName, payload })
}

function isValidBatchResponse(
  value: unknown,
  expectedEvent: string,
): value is TransportBatchResponse {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as { event?: unknown, results?: unknown }
  return record.event === expectedEvent && Array.isArray(record.results)
}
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
// Stream ports gate `transport.stream()` resolution, so this budget doubles as the
// worst-case stream start latency. 1500ms did not survive the event loop contention
// of app startup and burned a fresh MessageChannel per stream; 3s absorbs that while
// staying far enough below the main-side reap window that our give-up notice still
// reaches a live record.
const STREAM_PORT_TIMEOUT_MS = 3000
// A confirm can only arrive while the main process still holds the record, so an
// abandoned id is worthless once the main-side reap window has elapsed. Bounding by
// age and count keeps a long session from accumulating one string per failed open.
const ABANDONED_PORT_RETENTION_MS = 30000
const ABANDONED_PORT_MAX_ENTRIES = 64

function resolveIpcRenderer(): IpcRendererLike | null {
  if (typeof globalThis === 'undefined') {
    return null
  }

  const electron = (globalThis as any).electron ?? (globalThis as any).window?.electron
  const ipcRenderer = electron?.ipcRenderer
  if (!ipcRenderer) {
    return null
  }

  return ipcRenderer as IpcRendererLike
}

interface BatchEntry<TRes> {
  key: string
  payload: unknown
  resolvers: Array<{
    resolve: (value: TRes) => void
    reject: (error: unknown) => void
  }>
}

interface BatchQueue<TRes> {
  timer: ReturnType<typeof setTimeout> | null
  mergeStrategy: 'queue' | 'dedupe' | 'latest'
  windowMs: number
  maxSize: number
  queue: BatchEntry<TRes>[]
  dedupe: Map<string, BatchEntry<TRes>>
  latest: BatchEntry<TRes> | null
}

/**
 * Renderer-side transport implementation.
 * Adapts the current TouchChannel bridge to the TuffTransport interface.
 */
export class TuffRendererTransport implements ITuffTransport {
  private _channel: ReturnType<typeof useChannel> | null = null
  private destroyed = false
  private invokeSender: ((eventName: string, payload?: unknown) => Promise<unknown>) | null = null
  private cache = new Map<string, CacheEntry>()
  private handlers = new Map<string, Set<(payload: any) => any>>()
  /**
   * Channel-level registrations made by on(). The per-handler disposer is returned to the caller,
   * but destroy() has to be able to release the ones the caller never held.
   */
  private channelCleanups = new Set<() => void>()
  private streamControllers = new Map<string, StreamController>()
  /** Distinguishes batch payloads that cannot be serialised into a comparable key. */
  private unkeyableBatchSeq = 0
  private batchQueues = new Map<string, BatchQueue<any>>()
  private portCache = new Map<string, TransportPortHandle>()
  private portEventSubscriptions = new Map<string, PortEventSubscription>()
  private portHandlesById = new Map<string, TransportPortHandle>()
  private pendingPortConfirms = new Map<string, {
    channel: string
    resolve: (record: PortConfirmRecord | null) => void
    timeout?: ReturnType<typeof setTimeout>
  }>()
  private queuedPortConfirms = new Map<string, QueuedPortConfirm>()
  private abandonedPorts = new Map<string, number>()
  private portListenerCleanup: (() => void) | null = null
  private muxClient: MuxPortClient | null = null
  private muxConnecting: Promise<boolean> | null = null
  private muxWarmupAttempted = false

  /**
   * Get the channel instance, initializing it lazily on first access.
   * This ensures TouchChannel is available when accessed.
   */
  private get channel(): ReturnType<typeof useChannel> {
    if (!this._channel) {
      this._channel = useChannel()
    }
    return this._channel
  }

  private getInvokeSender(): ((eventName: string, payload?: unknown) => Promise<unknown>) | null {
    if (!this.invokeSender) {
      this.invokeSender = resolveInvokeSender()
    }
    return this.invokeSender
  }

  private readCache<T>(cacheKey: string): { hit: boolean, value?: T } {
    const entry = this.cache.get(cacheKey)
    if (!entry) {
      return { hit: false }
    }
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.cache.delete(cacheKey)
      return { hit: false }
    }
    return { hit: true, value: entry.value as T }
  }

  private writeCache(cacheKey: string, value: unknown, ttlMs?: number): void {
    const expiresAt = typeof ttlMs === 'number' && Number.isFinite(ttlMs)
      ? Date.now() + Math.max(0, ttlMs)
      : undefined
    this.cache.set(cacheKey, { value, expiresAt })
  }

  private dispatchMuxNotification(eventName: string, payload: unknown): void {
    const handlers = this.handlers.get(eventName)
    if (!handlers || handlers.size === 0) {
      return
    }
    handlers.forEach((handler) => {
      Promise.resolve(handler(payload)).catch((error) => {
        const errorMessage = error instanceof Error ? error.message : String(error)
        console.error(`[TuffTransport] Mux handler error for "${eventName}":`, errorMessage)
      })
    })
  }

  private attachMuxClient(portId: string, port: MessagePort): MuxPortClient {
    if (this.muxClient && this.muxClient.portId !== portId) {
      this.muxClient.close('replaced')
    }
    const client = new MuxPortClient({
      portId,
      port,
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
    return client
  }

  get isMuxPortActive(): boolean {
    return Boolean(this.muxClient?.isAlive)
  }

  /**
   * Establishes (or reuses) this WebContents's single persistent bidirectional multiplexed
   * MessagePort (`transport:mux:v1`). Returns `true` when ready, or `false` on clean fallback.
   */
  async connectMuxPort(options: { timeoutMs?: number; scope?: TransportPortScope } = {}): Promise<boolean> {
    if (this.destroyed || !isMuxPortEnabled()) {
      return false
    }
    if (this.muxClient?.isAlive) {
      return true
    }
    if (this.muxConnecting) {
      return await this.muxConnecting
    }

    const timeoutMs = options.timeoutMs ?? STREAM_PORT_TIMEOUT_MS
    const scope = options.scope ?? 'window'
    this.muxConnecting = (async () => {
      try {
        if (!this.ensurePortListener()) {
          return false
        }
        const response = await this.upgrade({
          channel: TRANSPORT_MUX_CHANNEL,
          scope,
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
        // Wait for the main-side confirm ack before sending the very first mux frame
        // so `record.confirmed === true` is guaranteed on the server side.
        // If confirmation fails, close the unconfirmed port and fall back cleanly instead of
        // attaching a client whose frames main would silently drop.
        try {
          await this.send(TransportEvents.port.confirm, record.payload, { immediate: true })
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
          }, { immediate: true }).catch(() => {})
          return false
        }
        if (this.destroyed) {
          try {
            record.port.close()
          }
          catch {}
          return false
        }
        this.attachMuxClient(record.payload.portId, record.port)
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

  private maybeWarmupMuxPort(): void {
    if (this.destroyed || this.muxWarmupAttempted || this.muxClient?.isAlive || !isMuxPortEnabled()) {
      return
    }
    if (!hasWindow() || !resolveIpcRenderer()) {
      return
    }
    this.muxWarmupAttempted = true
    void this.connectMuxPort().catch(() => {})
  }

  private async sendRaw<TReq, TRes>(
    eventName: string,
    payload?: TReq | void,
    timeout?: number,
    fireAndForget?: boolean,
    transferOptions?: { transfer?: Transferable[], autoTransfer?: boolean },
  ): Promise<TRes> {
    if (this.destroyed) {
      throw new Error(`[TuffTransport] Renderer transport has been destroyed; cannot send "${eventName}".`)
    }

    const isPortControlEvent = eventName.startsWith('transport:port:')
    if (!isPortControlEvent) {
      this.maybeWarmupMuxPort()
    }

    if (!isPortControlEvent && this.muxClient?.isAlive) {
      if (fireAndForget) {
        if (this.muxClient.sendNotify(eventName, payload, transferOptions)) {
          return undefined as TRes
        }
      }
      else {
        try {
          return await this.muxClient.sendRequest<TRes>(eventName, payload, {
            timeoutMs: timeout,
            transfer: transferOptions?.transfer,
            autoTransfer: transferOptions?.autoTransfer,
          })
        }
        catch (muxError) {
          // If the mux port died before delivering, fall back cleanly to the channel bridge.
          if (this.muxClient?.isAlive) {
            throw muxError
          }
        }
      }
    }

    const invoke = fireAndForget ? null : this.getInvokeSender()
    if (invoke) {
      if (payload !== undefined) {
        return await invoke(eventName, payload) as TRes
      }
      return await invoke(eventName) as TRes
    }

    const shouldPassPayload = payload !== undefined
    const channelOptions
      = timeout !== undefined || fireAndForget
        ? {
            ...(timeout !== undefined ? { timeout } : {}),
            ...(fireAndForget ? { fireAndForget: true } : {}),
          }
        : undefined
    return await this.channel.send(
      eventName,
      shouldPassPayload ? payload : undefined,
      channelOptions,
    )
  }

  private unwrapChannelPayload<T>(data: unknown): T {
    if (!data || typeof data !== 'object')
      return data as T

    const record = data as Record<string, unknown>
    if ('data' in record && 'header' in record)
      return record.data as T

    return data as T
  }

  /**
   * Sends a request and waits for response.
   */
  async send<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
    options?: SendOptions,
  ): Promise<TRes>
  async send<TRes>(
    event: TuffEvent<void, TRes>,
    payload?: void,
    options?: SendOptions,
  ): Promise<TRes>
  async send<TReq, TRes>(
    event: TuffEvent<TReq, TRes> | TuffEvent<void, TRes>,
    payload?: TReq | void,
    options?: SendOptions,
  ): Promise<TRes> {
    if (!isTuffEvent(event)) {
      console.error('[TuffRendererTransport.send] Invalid event details', {
        event: summarizeInvalidEvent(event),
        payload: summarizeClonePayload(payload),
        options: summarizeClonePayload(options),
        stack: new Error().stack,
      })
      assertTuffEvent(event, 'TuffRendererTransport.send')
    }

    const eventName = event.toEventName()
    const cacheConfig = normalizeCacheOptions(options)
    const cacheKey = cacheConfig ? buildCacheKey(eventName, payload, cacheConfig.key) : null
    if (cacheConfig) {
      const cached = cacheKey === null
        ? { hit: false as const, value: undefined }
        : this.readCache<TRes>(cacheKey)
      if (cached.hit) {
        return cached.value as TRes
      }
      if (cacheConfig.mode === 'only') {
        throw new Error(`[TuffTransport] Cache miss for "${eventName}"`)
      }
    }

    const isImmediate = options?.immediate === true || options?.fireAndForget === true || Boolean(cacheConfig)

    const batch = event._batch
    if (!isImmediate && batch?.enabled === true) {
      return this.enqueueBatch(eventName, batch, payload)
    }

    try {
      const shouldPassPayload = payload !== undefined
      const result = await this.sendRaw<TReq, TRes>(
        eventName,
        shouldPassPayload ? payload : undefined,
        options?.timeout,
        options?.fireAndForget,
        options?.transfer || options?.autoTransfer
          ? { transfer: options.transfer, autoTransfer: options.autoTransfer }
          : undefined,
      )
      if (cacheConfig && cacheKey !== null) {
        this.writeCache(cacheKey, result, cacheConfig.ttlMs)
      }
      return result
    }
    catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (isCloneError(error)) {
        const issue = findCloneIssue(payload)
        const summary = summarizeClonePayload(payload)
        console.error(`[TuffTransport] Payload not cloneable for "${eventName}"`, {
          issue,
          summary
        })
      }
      throw new Error(`[TuffTransport] Failed to send \"${eventName}\": ${errorMessage}`)
    }
  }

  private enqueueBatch<TReq, TRes>(
    eventName: string,
    batch: NonNullable<TuffEvent<TReq, TRes>['_batch']>,
    payload?: TReq | void,
  ): Promise<TRes> {
    const windowMs = Math.max(0, Number(batch.windowMs ?? 50))
    const maxSize = Math.max(1, Number(batch.maxSize ?? 50))
    const mergeStrategy = (batch.mergeStrategy ?? 'queue') as BatchQueue<TRes>['mergeStrategy']

    let queue = this.batchQueues.get(eventName) as BatchQueue<TRes> | undefined
    if (!queue) {
      queue = {
        timer: null,
        mergeStrategy,
        windowMs,
        maxSize,
        queue: [],
        dedupe: new Map(),
        latest: null,
      }
      this.batchQueues.set(eventName, queue)
    }
    else {
      queue.mergeStrategy = mergeStrategy
      queue.windowMs = windowMs
      queue.maxSize = maxSize
    }

    const key = this.buildBatchKey(payload)

    const promise = new Promise<TRes>((resolve, reject) => {
      const entryResolver = { resolve, reject }

      if (queue!.mergeStrategy === 'latest') {
        if (!queue!.latest) {
          queue!.latest = { key: '__latest__', payload, resolvers: [entryResolver] }
        }
        else {
          queue!.latest.payload = payload
          queue!.latest.resolvers.push(entryResolver)
        }
      }
      else if (queue!.mergeStrategy === 'dedupe') {
        const existing = queue!.dedupe.get(key)
        if (existing) {
          existing.resolvers.push(entryResolver)
        }
        else {
          queue!.dedupe.set(key, { key, payload, resolvers: [entryResolver] })
        }
      }
      else {
        queue!.queue.push({ key, payload, resolvers: [entryResolver] })
      }

      const size = queue!.mergeStrategy === 'latest'
        ? (queue!.latest ? 1 : 0)
        : queue!.mergeStrategy === 'dedupe'
          ? queue!.dedupe.size
          : queue!.queue.length

      if (size >= queue!.maxSize) {
        void this.flushEvent(eventName)
        return
      }

      if (!queue!.timer) {
        queue!.timer = setTimeout(() => {
          queue!.timer = null
          void this.flushEvent(eventName)
        }, queue!.windowMs)
      }
    })

    return promise
  }

  private buildBatchKey(payload: unknown): string {
    if (payload === undefined)
      return '__void__'
    if (payload === null)
      return '__null__'
    if (typeof payload === 'string')
      return `str:${payload}`
    try {
      return `json:${JSON.stringify(payload)}`
    }
    catch {
      // Object.prototype.toString.call is '[object Object]' for every plain object, so under
      // mergeStrategy 'dedupe' two unrelated circular payloads merged into one request and both
      // callers were handed the same response (#865). A payload we cannot serialise is a payload
      // we cannot prove equal to anything, so it gets a key of its own and merges with nothing.
      // Dedupe is an optimisation; answering the wrong question quickly is not one.
      this.unkeyableBatchSeq += 1
      return `ref:${this.unkeyableBatchSeq}`
    }
  }

  private async flushEvent(eventName: string): Promise<void> {
    const queue = this.batchQueues.get(eventName)
    if (!queue)
      return

    if (queue.timer) {
      clearTimeout(queue.timer)
      queue.timer = null
    }

    this.batchQueues.delete(eventName)

    if (queue.mergeStrategy === 'latest') {
      const entry = queue.latest
      if (!entry)
        return
      await this.flushEntry(eventName, entry)
      return
    }

    const entries = queue.mergeStrategy === 'dedupe'
      ? Array.from(queue.dedupe.values())
      : queue.queue
    if (entries.length === 0) {
      return
    }
    if (entries.length === 1) {
      await this.flushEntry(eventName, entries[0])
      return
    }

    // Wire-level BatchFrame dispatch (#867): send all N entries in 1 single wire RTT.
    // Main executes `queue` strictly sequentially and `dedupe` concurrently.
    const batchRequest: TransportBatchRequest = {
      event: eventName,
      mergeStrategy: queue.mergeStrategy,
      requests: entries.map((entry, idx) => ({
        id: String(idx),
        payload: entry.payload,
      })),
    }

    const dispatched = await this.tryDispatchWireBatch(eventName, batchRequest, entries)
    if (dispatched) {
      return
    }

    // Clean fallback when talking to a legacy/minimal mock channel that does not implement
    // `transport:batch:dispatch`: preserve strict sequential ordering for `queue` and
    // concurrent dispatch for `dedupe`.
    if (queue.mergeStrategy === 'dedupe') {
      await Promise.all(entries.map(entry => this.flushEntry(eventName, entry)))
      return
    }

    await entries.reduce<Promise<void>>(
      (promise, entry) => promise.then(() => this.flushEntry(eventName, entry)),
      Promise.resolve(),
    )
  }

  private async tryDispatchWireBatch<TRes>(
    eventName: string,
    batchRequest: TransportBatchRequest,
    entries: BatchEntry<TRes>[],
  ): Promise<boolean> {
    if (this.destroyed) {
      const err = new Error(`[TuffTransport] Renderer transport has been destroyed; cannot send "${eventName}".`)
      for (const entry of entries) {
        for (const { reject } of entry.resolvers) {
          reject(err)
        }
      }
      return true
    }

    let response: unknown
    try {
      if (this.muxClient?.isAlive) {
        response = await this.muxClient.sendBatch(batchRequest)
      }
      else {
        response = await this.sendRaw<TransportBatchRequest, TransportBatchResponse>(
          TRANSPORT_BATCH_DISPATCH_EVENT,
          batchRequest,
        )
      }
    }
    catch {
      return false
    }

    if (!isValidBatchResponse(response, eventName)) {
      return false
    }

    const resultById = new Map<string, (typeof response.results)[number]>()
    for (const item of response.results) {
      resultById.set(item.id, item)
    }

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      const result = resultById.get(String(i))
      if (!result) {
        const missingErr = new Error(`[TuffTransport] Missing batch result for "${eventName}" (#${i})`)
        for (const { reject } of entry.resolvers) {
          reject(missingErr)
        }
        continue
      }
      if (result.error !== undefined) {
        const wrapped = Object.assign(
          new Error(`[TuffTransport] Failed to send "${eventName}": ${result.error}`),
          result.errorCode ? { code: result.errorCode } : {},
        )
        for (const { reject } of entry.resolvers) {
          reject(wrapped)
        }
        continue
      }
      for (const { resolve } of entry.resolvers) {
        resolve(result.data as TRes)
      }
    }

    return true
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
    console.warn(`[TuffTransport] Port issue for "${channelName}": ${reason}${suffix}`)
  }

  private logPortFallback(channel: string, reason: string, error?: unknown): void {
    const channelName = channel.trim() || 'unknown'
    const detail = this.formatPortErrorMessage(error)
    const suffix = detail ? `: ${detail}` : ''
    console.warn(`[TuffTransport] Port fallback for "${channelName}": ${reason}${suffix}`)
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
      // The confirm beat its `openPort` waiter. Expire it if the waiter never shows
      // up (the upgrade round-trip rejected, or the opener was torn down), otherwise
      // a live MessagePort stays pinned here for the lifetime of the transport.
      const queued: QueuedPortConfirm = { ...record }
      queued.timeout = setTimeout(() => {
        this.discardQueuedPortConfirm(portId, 'confirm_unclaimed')
      }, PORT_CONFIRM_TIMEOUT_MS)
      this.queuedPortConfirms.set(portId, queued)
    }

    void this.send(TransportEvents.port.confirm, confirmPayload).catch(() => {})
  }

  /**
   * Records a port the renderer stopped waiting for so a late confirm is rejected
   * instead of building a handle nobody owns. Entries are evicted by age and count
   * because a confirm can never arrive once the main process has reaped the record.
   */
  private rememberAbandonedPort(portId: string): void {
    const now = Date.now()
    // Constant retention means insertion order is expiry order, so the first live
    // entry ends the sweep.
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

  private async waitForPortConfirm(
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
      return queued
    }

    if (timeoutMs <= 0) {
      this.rememberAbandonedPort(portId)
      void this.send(TransportEvents.port.close, { channel, portId, reason: 'confirm_timeout' }).catch(() => {})
      return null
    }

    return await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingPortConfirms.delete(portId)
        this.rememberAbandonedPort(portId)
        void this.send(TransportEvents.port.close, { channel, portId, reason: 'confirm_timeout' }).catch(() => {})
        resolve(null)
      }, timeoutMs)

      this.pendingPortConfirms.set(portId, { channel, resolve, timeout })
    })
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
        this.logPortFallback(channel, 'port_closed')
      }
    }

    const onMessageError = () => {
      this.logPortFallback(channel, 'message_error')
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

  private evictPortHandle(portId: string, channel: string): void {
    this.portHandlesById.delete(portId)
    const cached = this.portCache.get(channel)
    if (cached?.portId === portId) {
      this.portCache.delete(channel)
    }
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
        this.logPortFallback(channel, 'message_error', record.error.message)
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
          this.logPortFallback(channel, 'port_unavailable')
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
          this.logPortFallback(channel, 'port_closed')
          this.dropPortEventSubscription(channel)
        }

        const errorHandler = () => {
          this.logPortFallback(channel, 'message_error')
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
        this.logPortFallback(channel, 'open_failed', error)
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
    const channel = options?.channel?.trim()
    if (!channel) {
      return {
        accepted: false,
        channel: '',
        error: { code: 'invalid_request', message: 'Channel is required' },
      }
    }

    return await this.send(TransportEvents.port.upgrade, {
      channel,
      scope: options.scope,
      windowId: options.windowId,
      plugin: options.plugin,
      permissions: options.permissions,
    })
  }

  async openPort(options: TransportPortOpenOptions): Promise<TransportPortHandle | null> {
    const channel = options?.channel?.trim()
    if (!channel) {
      this.logPortIssue('unknown', 'missing_channel')
      return null
    }

    let portId: string | null = null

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

      const response = await this.upgrade({
        channel,
        scope: options.scope,
        windowId: options.windowId,
        plugin: options.plugin,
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

      portId = response.portId
      const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(0, options.timeoutMs)
        : PORT_CONFIRM_TIMEOUT_MS
      const record = await this.waitForPortConfirm(portId, channel, timeoutMs)
      if (!record) {
        this.logPortIssue(channel, 'confirm_timeout')
        return null
      }

      return this.buildPortHandle(record, useCache)
    }
    catch (error) {
      // Main may already have transferred the port before this failed. Nobody will
      // wait for it now, so release it here rather than leaving it queued forever.
      if (portId) {
        this.discardQueuedPortConfirm(portId, 'open_failed')
      }
      this.logPortIssue(channel, 'open_failed', error)
      return null
    }
  }

  private async flushEntry<TRes>(eventName: string, entry: BatchEntry<TRes>): Promise<void> {
    try {
      const shouldPassPayload = entry.payload !== undefined
      const result = await this.sendRaw(eventName, shouldPassPayload ? entry.payload : undefined)
      for (const { resolve } of entry.resolvers) {
        resolve(result as TRes)
      }
    }
    catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      const wrapped = new Error(`[TuffTransport] Failed to send \"${eventName}\": ${errorMessage}`)
      for (const { reject } of entry.resolvers) {
        reject(wrapped)
      }
    }
  }

  /**
   * Initiates a stream request.
   *
   * @remarks
   * Phase 1 implementation uses IPC events to simulate streaming.
   * Future versions will use MessagePort for true streaming.
   */
  async stream<TReq, TChunk>(
    event: TuffEvent<TReq, AsyncIterable<TChunk>>,
    payload: TReq,
    options: StreamOptions<TChunk>,
  ): Promise<StreamController> {
    if (!isTuffEvent(event)) {
      console.error('[TuffRendererTransport.stream] Invalid event details', {
        event: summarizeInvalidEvent(event),
        payload: summarizeClonePayload(payload),
        options: summarizeClonePayload(options),
        stack: new Error().stack,
      })
      assertTuffEvent(event, 'TuffRendererTransport.stream')
    }
    if (!this.channel.regChannel) {
      throw new Error('[TuffTransport] Channel does not support event registration')
    }

    this.maybeWarmupMuxPort()

    return await startClientStream(
      {
        streamControllers: this.streamControllers,
        send: (eventName: string, streamPayload?: unknown) => this.channel.send(eventName, streamPayload),
        registerChannel: (eventName: string, handler: (raw: unknown) => void) => this.channel.regChannel!(eventName, handler),
        openPort: options.port === false ? undefined : this.openPort.bind(this),
        getActiveMuxStreamBridge: options.port === false
          ? undefined
          : () => (this.muxClient?.isAlive ? this.muxClient.asStreamBridge() : null),
        logPortFallback: this.logPortFallback.bind(this),
        streamPortTimeoutMs: STREAM_PORT_TIMEOUT_MS,
      },
      event.toEventName(),
      payload,
      options,
    )
  }

  /**
   * Registers an event handler (for receiving messages from main process).
   */
  on<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    handler: (payload: TReq) => TRes | Promise<TRes>,
  ): () => void {
    if (!isTuffEvent(event)) {
      console.error('[TuffRendererTransport.on] Invalid event details', {
        event: summarizeInvalidEvent(event),
        handlerType: typeof handler,
        stack: new Error().stack,
      })
      assertTuffEvent(event, 'TuffRendererTransport.on')
    }

    if (!this.channel.regChannel) {
      throw new Error(
        '[TuffTransport] Channel does not support event registration',
      )
    }

    const eventName = event.toEventName()
    const handlerSet = this.handlers.get(eventName) || new Set()
    const isFirstHandler = handlerSet.size === 0
    handlerSet.add(handler)
    this.handlers.set(eventName, handlerSet)
    if (isFirstHandler) {
      this.ensurePortEventSubscription(eventName)
    }

    // Register with channel
    const cleanup = this.channel.regChannel(eventName, async (data: TReq) => {
      try {
        return await handler(this.unwrapChannelPayload<TReq>(data))
      }
      catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        console.error(`[TuffTransport] Handler error for "${eventName}":`, errorMessage)
        throw error
      }
    })

    this.channelCleanups.add(cleanup)

    // Return combined cleanup
    return () => {
      handlerSet.delete(handler)
      if (handlerSet.size === 0) {
        this.handlers.delete(eventName)
        this.releasePortEventSubscription(eventName)
      }
      // Dropping it first keeps destroy() from calling the same cleanup a second time.
      if (this.channelCleanups.delete(cleanup))
        cleanup()
    }
  }

  /**
   * Forces immediate flush of all pending batch requests across all queued events.
   */
  async flush(): Promise<void> {
    const eventNames = Array.from(this.batchQueues.keys())
    await Promise.all(eventNames.map(eventName => this.flushEvent(eventName)))
  }

  /**
   * Destroys the transport instance and cleans up resources.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    // Cancel all active streams
    for (const controller of this.streamControllers.values()) {
      controller.cancel()
    }
    this.streamControllers.clear()

    // Clear pending batch timers and reject queued batch resolvers so no timer/Promise leaks.
    if (this.batchQueues.size > 0) {
      const destroyError = new Error('[TuffTransport] Renderer transport has been destroyed')
      for (const queue of this.batchQueues.values()) {
        if (queue.timer) {
          clearTimeout(queue.timer)
          queue.timer = null
        }
        for (const entry of queue.queue) {
          for (const { reject } of entry.resolvers) {
            reject(destroyError)
          }
        }
        for (const entry of queue.dedupe.values()) {
          for (const { reject } of entry.resolvers) {
            reject(destroyError)
          }
        }
        if (queue.latest) {
          for (const { reject } of queue.latest.resolvers) {
            reject(destroyError)
          }
        }
      }
      this.batchQueues.clear()
    }

    // Clear all handlers. The channel registrations have to go too: on() hands its disposer to the
    // caller, and a caller that only kept the transport left the underlying regChannel attached,
    // still firing handlers against a destroyed transport.
    for (const cleanup of this.channelCleanups) {
      try {
        cleanup()
      }
      catch (error) {
        console.error('[TuffTransport] Channel cleanup failed during destroy:', error)
      }
    }
    this.channelCleanups.clear()
    this.handlers.clear()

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
  }
}
