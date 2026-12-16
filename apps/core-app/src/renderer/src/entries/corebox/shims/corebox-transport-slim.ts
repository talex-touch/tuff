import type {
  ITuffTransport,
  SendOptions,
  StreamController,
  StreamOptions
} from '@talex-touch/utils/transport/types'
import { hasWindow } from '@talex-touch/utils/env'

// eslint-disable-next-line no-restricted-syntax
const RAW_MAIN_PROCESS_CHANNEL = '@main-process-message'
const DATA_CODE_SUCCESS = 200
const DATA_CODE_ERROR = 100
const DEFAULT_TIMEOUT_MS = 60_000
const STABLE_ERROR_CODE = /^[A-Z][A-Z0-9_]{2,127}$/

interface RawSync {
  timeStamp: number
  timeout: number
  id: string
}

interface RawMessage {
  code?: number
  data?: unknown
  name: string
  plugin?: string
  sync?: RawSync
  header: {
    status: 'request' | 'reply'
    type: 'main' | 'plugin'
    noReply?: boolean
  }
}

export interface SlimIpcRenderer {
  on: (channel: string, listener: (event: unknown, arg: RawMessage) => void) => void
  removeListener?: (channel: string, listener: (event: unknown, arg: RawMessage) => void) => void
  off?: (channel: string, listener: (event: unknown, arg: RawMessage) => void) => void
  send: (channel: string, payload: unknown) => void
  sendSync?: (channel: string, payload: unknown) => unknown
}

interface PendingRequest {
  handle: (msg: RawMessage) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type EventLike = string | { toEventName?: () => string; toString?: () => string }

function resolveEventName(event: EventLike): string {
  if (typeof event === 'string') return event
  if (event && typeof event.toEventName === 'function') return event.toEventName()
  if (event && typeof event.toString === 'function') return String(event.toString())
  throw new Error('[CoreBoxTransport] Invalid event')
}

function getIpcRenderer(): SlimIpcRenderer | undefined {
  if (!hasWindow()) return undefined
  return (window as Window & { electron?: { ipcRenderer?: SlimIpcRenderer } }).electron?.ipcRenderer
}

function isStableErrorCode(value: unknown): value is string {
  return typeof value === 'string' && STABLE_ERROR_CODE.test(value)
}

function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function createChannelReplyError(eventName: string, replyCode: number, data: unknown): Error {
  const rec =
    data && typeof data === 'object'
      ? (data as { message?: unknown; error?: unknown; code?: unknown; reason?: unknown })
      : null
  const message =
    nonEmptyStr(data) ??
    nonEmptyStr(rec?.message) ??
    nonEmptyStr(rec?.error) ??
    `Channel request "${eventName}" failed (${replyCode})`
  const code =
    nonEmptyStr(rec?.code) ?? (isStableErrorCode(message) ? message : 'channel_error_reply')
  const reason = nonEmptyStr(rec?.reason)

  return Object.assign(new Error(message), {
    code,
    eventName,
    replyCode,
    ...(reason ? { reason } : {}),
    payload: data
  })
}

function toSlimStreamError(raw: unknown): Error {
  const rec =
    raw && typeof raw === 'object'
      ? (raw as { error?: unknown; message?: unknown; code?: unknown })
      : null
  const nested =
    rec?.error && typeof rec.error === 'object'
      ? (rec.error as { message?: unknown; code?: unknown })
      : null
  const message =
    (raw instanceof Error ? nonEmptyStr(raw.message) : undefined) ??
    nonEmptyStr(raw) ??
    nonEmptyStr(rec?.error) ??
    nonEmptyStr(nested?.message) ??
    nonEmptyStr(rec?.message) ??
    'Stream error'
  const code =
    (isStableErrorCode(rec?.code) ? rec.code : undefined) ??
    (isStableErrorCode(nested?.code) ? nested.code : undefined) ??
    (isStableErrorCode(message) ? message : undefined)

  return Object.assign(new Error(message), code ? { code } : {})
}

function createStreamAbortError(): Error {
  return new DOMException('Stream aborted', 'AbortError')
}

export class CoreBoxSlimChannel {
  private readonly pending = new Map<string, PendingRequest>()
  private readonly listeners = new Map<
    string,
    Array<(data: RawMessage & { reply: (code: number, data: unknown) => void }) => unknown>
  >()
  private bound = false
  private destroyed = false
  private ipcListener: ((event: unknown, arg: RawMessage) => void) | null = null
  private boundIpc: SlimIpcRenderer | null = null

  constructor(private readonly ipcResolver: () => SlimIpcRenderer | undefined = getIpcRenderer) {}

  ensureBound(): void {
    if (this.destroyed || this.bound) return
    const ipc = this.ipcResolver()
    if (!ipc || typeof ipc.on !== 'function') return
    this.bound = true
    this.boundIpc = ipc
    this.ipcListener = (_event: unknown, arg: RawMessage) => {
      if (this.destroyed || !arg || typeof arg !== 'object' || !arg.header) return
      if (arg.header.status === 'reply' && arg.sync?.id) {
        const entry = this.pending.get(arg.sync.id)
        if (entry) entry.handle(arg)
        return
      }
      const list = this.listeners.get(arg.name)
      if (!list || list.length === 0) return
      for (const fn of [...list]) {
        let replied = false
        const reply = (code: number, data: unknown) => {
          if (replied || !arg.sync) return
          replied = true
          try {
            ipc.send(RAW_MAIN_PROCESS_CHANNEL, {
              code,
              data,
              name: arg.name,
              plugin: arg.plugin,
              sync: { timeStamp: Date.now(), timeout: arg.sync.timeout, id: arg.sync.id },
              header: { status: 'reply', type: arg.header.type }
            })
          } catch {
            // Ignore reply send failures if IPC bridge is already torn down.
          }
        }
        try {
          const result = fn({ ...arg, reply })
          if (result instanceof Promise) {
            result.then(
              (data) => reply(DATA_CODE_SUCCESS, data),
              (err) => reply(DATA_CODE_ERROR, err instanceof Error ? err.message : err)
            )
          } else {
            reply(DATA_CODE_SUCCESS, result)
          }
        } catch (err) {
          reply(DATA_CODE_ERROR, err instanceof Error ? err.message : err)
        }
      }
    }
    ipc.on(RAW_MAIN_PROCESS_CHANNEL, this.ipcListener)
  }

  regChannel(
    eventName: string,
    callback: (data: RawMessage & { reply: (code: number, data: unknown) => void }) => unknown
  ): () => void {
    if (this.destroyed) return () => {}
    this.ensureBound()
    const list = this.listeners.get(eventName) ?? []
    if (!list.includes(callback)) list.push(callback)
    this.listeners.set(eventName, list)
    return () => {
      const idx = list.indexOf(callback)
      if (idx !== -1) list.splice(idx, 1)
    }
  }

  send<TRes = unknown>(
    eventName: string,
    arg?: unknown,
    options?: { timeout?: number; fireAndForget?: boolean }
  ): Promise<TRes> {
    if (this.destroyed) {
      return Promise.reject(
        new Error(`[CoreBoxTransport] Channel has been destroyed; cannot send "${eventName}".`)
      )
    }
    this.ensureBound()
    const ipc = this.ipcResolver()
    if (!ipc) return Promise.resolve(undefined as TRes)
    if (options?.fireAndForget) {
      ipc.send(RAW_MAIN_PROCESS_CHANNEL, {
        code: DATA_CODE_SUCCESS,
        data: arg,
        name: eventName,
        header: { status: 'request', type: 'main', noReply: true }
      })
      return Promise.resolve(undefined as TRes)
    }
    const id = `${Date.now()}#${eventName}@${Math.random().toString(12)}`
    const timeoutMs =
      typeof options?.timeout === 'number' && Number.isFinite(options.timeout)
        ? Math.max(1, options.timeout)
        : DEFAULT_TIMEOUT_MS
    return new Promise<TRes>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(new Error(`Channel request "${eventName}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        timer,
        reject,
        handle: (reply) => {
          clearTimeout(timer)
          this.pending.delete(id)
          if (reply.code !== undefined && reply.code !== DATA_CODE_SUCCESS) {
            reject(createChannelReplyError(eventName, reply.code, reply.data))
            return
          }
          resolve(reply.data as TRes)
        }
      })
      try {
        ipc.send(RAW_MAIN_PROCESS_CHANNEL, {
          code: DATA_CODE_SUCCESS,
          data: arg,
          name: eventName,
          sync: { timeStamp: Date.now(), timeout: timeoutMs, id },
          header: { status: 'request', type: 'main' }
        })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  sendSync<TRes = unknown>(eventName: string, arg?: unknown): TRes {
    if (this.destroyed) return undefined as TRes
    const ipc = this.ipcResolver()
    if (!ipc || typeof ipc.sendSync !== 'function') return undefined as TRes
    const res = ipc.sendSync(RAW_MAIN_PROCESS_CHANNEL, {
      code: DATA_CODE_SUCCESS,
      data: arg,
      name: eventName,
      header: { status: 'request', type: 'main' }
    })
    return (
      res && typeof res === 'object' && 'data' in res ? (res as { data: unknown }).data : res
    ) as TRes
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    const ipc = this.boundIpc ?? this.ipcResolver()
    if (ipc && this.ipcListener) {
      if (typeof ipc.removeListener === 'function') {
        ipc.removeListener(RAW_MAIN_PROCESS_CHANNEL, this.ipcListener)
      } else if (typeof ipc.off === 'function') {
        ipc.off(RAW_MAIN_PROCESS_CHANNEL, this.ipcListener)
      }
    }
    this.ipcListener = null
    this.boundIpc = null
    this.bound = false

    const destroyError = new Error('[CoreBoxTransport] Channel destroyed')
    for (const entry of [...this.pending.values()]) {
      clearTimeout(entry.timer)
      entry.reject(destroyError)
    }
    this.pending.clear()
    this.listeners.clear()
  }
}

let channelSingleton: CoreBoxSlimChannel | null = null

export function ensureCoreBoxChannel(): CoreBoxSlimChannel {
  if (!channelSingleton) {
    channelSingleton = new CoreBoxSlimChannel()
    channelSingleton.ensureBound()
    if (hasWindow()) {
      const win = window as Window & { $channel?: CoreBoxSlimChannel }
      if (!win.$channel) {
        win.$channel = channelSingleton
      }
    }
  }
  return channelSingleton
}

export class CoreBoxSlimTransport {
  private readonly channel: CoreBoxSlimChannel
  private readonly streams = new Map<string, StreamController>()
  private readonly channelCleanups = new Set<() => void>()
  private destroyed = false

  constructor(channel: CoreBoxSlimChannel = ensureCoreBoxChannel()) {
    this.channel = channel
  }

  send<TReq = unknown, TRes = unknown>(
    event: EventLike,
    payload?: TReq,
    options?: SendOptions
  ): Promise<TRes> {
    const name = resolveEventName(event)
    if (this.destroyed) {
      return Promise.reject(
        new Error(`[TuffTransport] Renderer transport has been destroyed; cannot send "${name}".`)
      )
    }
    return this.channel.send<TRes>(name, payload, {
      timeout: options?.timeout,
      fireAndForget: options?.fireAndForget
    })
  }

  sendSync<TReq = unknown, TRes = unknown>(event: EventLike, payload?: TReq): TRes {
    if (this.destroyed) return undefined as TRes
    return this.channel.sendSync<TRes>(resolveEventName(event), payload)
  }

  on<TReq = unknown, TRes = unknown>(
    event: EventLike,
    handler: (payload: TReq) => TRes | Promise<TRes>
  ): () => void {
    if (this.destroyed) return () => {}
    const name = resolveEventName(event)
    const unsub = this.channel.regChannel(name, (raw) => {
      const payload =
        raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
      return handler(payload as TReq)
    })
    this.channelCleanups.add(unsub)
    return () => {
      if (this.channelCleanups.delete(unsub)) {
        unsub()
      }
    }
  }

  async stream<TReq = unknown, TChunk = unknown>(
    event: EventLike,
    payload: TReq,
    options: StreamOptions<TChunk>
  ): Promise<StreamController> {
    const eventName = resolveEventName(event)
    if (this.destroyed) {
      throw new Error(
        `[TuffTransport] Renderer transport has been destroyed; cannot start stream "${eventName}".`
      )
    }
    const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const signal = options.signal
    if (signal?.aborted) {
      throw createStreamAbortError()
    }
    let cancelled = false
    let stopped = false
    let cleaned = false
    let startSent = false
    let resolveStartup!: () => void
    const startupFinished = new Promise<void>((resolve) => {
      resolveStartup = resolve
    })
    const unsubs: Array<() => void> = []

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      resolveStartup()
      signal?.removeEventListener('abort', cancel)
      for (const fn of unsubs) fn()
      unsubs.length = 0
      this.streams.delete(streamId)
    }

    const cancel = () => {
      if (cancelled) return
      cancelled = true
      if (startSent && !cleaned && !this.destroyed) {
        void this.channel
          .send(`${eventName}:stream:cancel`, { streamId }, { fireAndForget: true })
          .catch(() => {})
      }
      cleanup()
    }

    const stop = () => {
      if (cancelled || stopped || this.destroyed) return
      stopped = true
      void this.channel
        .send(`${eventName}:stream:stop`, { streamId }, { fireAndForget: true })
        .catch(() => {})
    }

    signal?.addEventListener('abort', cancel, { once: true })

    unsubs.push(
      this.channel.regChannel(`${eventName}:stream:data:${streamId}`, (raw) => {
        if (cancelled || cleaned) return
        const msg =
          raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
        if (
          msg &&
          typeof msg === 'object' &&
          'error' in msg &&
          (msg as { error?: unknown }).error !== undefined
        ) {
          try {
            options.onError?.(toSlimStreamError(msg))
          } finally {
            cleanup()
          }
          return
        }
        const chunk =
          msg && typeof msg === 'object' && 'chunk' in msg ? (msg as { chunk: unknown }).chunk : msg
        if (chunk === undefined && msg && typeof msg === 'object' && 'chunk' in msg) {
          return
        }
        try {
          options.onData(chunk as TChunk)
        } catch (err) {
          try {
            options.onError?.(toSlimStreamError(err))
          } finally {
            cancel()
          }
        }
      }),
      this.channel.regChannel(`${eventName}:stream:end:${streamId}`, () => {
        if (cancelled || cleaned) return
        try {
          options.onEnd?.()
        } finally {
          cleanup()
        }
      }),
      this.channel.regChannel(`${eventName}:stream:error:${streamId}`, (raw) => {
        if (cancelled || cleaned) return
        const msg =
          raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
        try {
          options.onError?.(toSlimStreamError(msg))
        } finally {
          cleanup()
        }
      })
    )

    const controller: StreamController = {
      streamId,
      get cancelled() {
        return cancelled
      },
      cancel,
      stop
    }
    this.streams.set(streamId, controller)

    const startPayload = {
      ...(payload && typeof payload === 'object' ? (payload as object) : {}),
      streamId
    }
    try {
      if (cancelled) {
        throw createStreamAbortError()
      }
      startSent = true
      const started = this.channel.send(`${eventName}:stream:start`, startPayload)
      void started.catch(() => {})
      await Promise.race([started, startupFinished])
      if (cancelled || signal?.aborted) {
        cancel()
        throw createStreamAbortError()
      }
      resolveStartup()
      return controller
    } catch (err) {
      cancel()
      if (signal?.aborted) {
        throw createStreamAbortError()
      }
      throw err
    }
  }

  async flush(): Promise<void> {}

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const s of [...this.streams.values()]) s.cancel()
    this.streams.clear()
    for (const unsub of [...this.channelCleanups]) {
      try {
        unsub()
      } catch {
        // ignore listener cleanup errors
      }
    }
    this.channelCleanups.clear()
    this.channel.destroy()
  }
}

let transportSingleton: ITuffTransport | null = null

export function useCoreBoxSlimTransport(): ITuffTransport {
  if (!transportSingleton) {
    transportSingleton = new CoreBoxSlimTransport() as unknown as ITuffTransport
  }
  return transportSingleton
}
