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

interface SlimIpcRenderer {
  on: (channel: string, listener: (event: unknown, arg: RawMessage) => void) => void
  send: (channel: string, payload: unknown) => void
  sendSync?: (channel: string, payload: unknown) => unknown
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

class CoreBoxSlimChannel {
  private readonly pending = new Map<string, (msg: RawMessage) => void>()
  private readonly listeners = new Map<
    string,
    Array<(data: RawMessage & { reply: (code: number, data: unknown) => void }) => unknown>
  >()
  private bound = false

  ensureBound(): void {
    if (this.bound) return
    const ipc = getIpcRenderer()
    if (!ipc || typeof ipc.on !== 'function') return
    this.bound = true
    ipc.on(RAW_MAIN_PROCESS_CHANNEL, (_event: unknown, arg: RawMessage) => {
      if (!arg || typeof arg !== 'object' || !arg.header) return
      if (arg.header.status === 'reply' && arg.sync?.id) {
        const cb = this.pending.get(arg.sync.id)
        if (cb) cb(arg)
        return
      }
      const list = this.listeners.get(arg.name)
      if (!list || list.length === 0) return
      for (const fn of [...list]) {
        let replied = false
        const reply = (code: number, data: unknown) => {
          if (replied || !arg.sync) return
          replied = true
          ipc.send(RAW_MAIN_PROCESS_CHANNEL, {
            code,
            data,
            name: arg.name,
            plugin: arg.plugin,
            sync: { timeStamp: Date.now(), timeout: arg.sync.timeout, id: arg.sync.id },
            header: { status: 'reply', type: arg.header.type }
          })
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
    })
  }

  regChannel(
    eventName: string,
    callback: (data: RawMessage & { reply: (code: number, data: unknown) => void }) => unknown
  ): () => void {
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
    this.ensureBound()
    const ipc = getIpcRenderer()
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
      this.pending.set(id, (reply) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (reply.code !== undefined && reply.code !== DATA_CODE_SUCCESS) {
          const replyData = reply.data as { message?: unknown } | undefined
          const msg =
            typeof replyData?.message === 'string'
              ? replyData.message
              : `Channel request "${eventName}" failed (${reply.code})`
          reject(new Error(msg))
          return
        }
        resolve(reply.data as TRes)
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
    const ipc = getIpcRenderer()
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
  private readonly channel = ensureCoreBoxChannel()
  private readonly streams = new Map<string, StreamController>()

  send<TReq = unknown, TRes = unknown>(
    event: EventLike,
    payload?: TReq,
    options?: SendOptions
  ): Promise<TRes> {
    const name = resolveEventName(event)
    return this.channel.send<TRes>(name, payload, {
      timeout: options?.timeout,
      fireAndForget: options?.fireAndForget
    })
  }

  sendSync<TReq = unknown, TRes = unknown>(event: EventLike, payload?: TReq): TRes {
    return this.channel.sendSync<TRes>(resolveEventName(event), payload)
  }

  on<TReq = unknown, TRes = unknown>(
    event: EventLike,
    handler: (payload: TReq) => TRes | Promise<TRes>
  ): () => void {
    const name = resolveEventName(event)
    return this.channel.regChannel(name, (raw) => {
      const payload =
        raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
      return handler(payload as TReq)
    })
  }

  async stream<TReq = unknown, TChunk = unknown>(
    event: EventLike,
    payload: TReq,
    options: StreamOptions<TChunk>
  ): Promise<StreamController> {
    const eventName = resolveEventName(event)
    const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const signal = options.signal
    if (signal?.aborted) {
      throw new DOMException('Stream aborted', 'AbortError')
    }
    let cancelled = false
    let cleaned = false
    const unsubs: Array<() => void> = []

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      signal?.removeEventListener('abort', cancel)
      for (const fn of unsubs) fn()
      unsubs.length = 0
      this.streams.delete(streamId)
    }

    const cancel = () => {
      if (cancelled) return
      cancelled = true
      if (!cleaned) {
        void this.channel
          .send(`${eventName}:stream:cancel`, { streamId }, { fireAndForget: true })
          .catch(() => {})
      }
      cleanup()
    }

    signal?.addEventListener('abort', cancel, { once: true })

    unsubs.push(
      this.channel.regChannel(`${eventName}:stream:data:${streamId}`, (raw) => {
        if (cancelled) return
        const msg =
          raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
        const chunk =
          msg && typeof msg === 'object' && 'chunk' in msg ? (msg as { chunk: unknown }).chunk : msg
        try {
          options.onData(chunk as TChunk)
        } catch (err) {
          options.onError?.(err instanceof Error ? err : new Error(String(err)))
          cancel()
        }
      }),
      this.channel.regChannel(`${eventName}:stream:end:${streamId}`, () => {
        if (cancelled) return
        cleanup()
        options.onEnd?.()
      }),
      this.channel.regChannel(`${eventName}:stream:error:${streamId}`, (raw) => {
        if (cancelled) return
        const msg =
          raw && typeof raw === 'object' && 'data' in raw && 'header' in raw ? raw.data : raw
        const errObj = msg as { error?: unknown; message?: unknown } | undefined
        const message =
          typeof msg === 'string' ? msg : errObj?.error || errObj?.message || 'Stream error'
        cleanup()
        options.onError?.(new Error(String(message)))
      })
    )

    const controller: StreamController = {
      streamId,
      get cancelled() {
        return cancelled
      },
      cancel
    }
    this.streams.set(streamId, controller)

    const startPayload = {
      ...(payload && typeof payload === 'object' ? (payload as object) : {}),
      streamId
    }
    try {
      await this.channel.send(`${eventName}:stream:start`, startPayload)
    } catch (err) {
      cleanup()
      throw err
    }
    return controller
  }

  async flush(): Promise<void> {}

  destroy(): void {
    for (const s of [...this.streams.values()]) s.cancel()
    this.streams.clear()
  }
}

let transportSingleton: ITuffTransport | null = null

export function useCoreBoxSlimTransport(): ITuffTransport {
  if (!transportSingleton) {
    transportSingleton = new CoreBoxSlimTransport() as unknown as ITuffTransport
  }
  return transportSingleton
}
