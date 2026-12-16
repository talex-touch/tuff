import { RAW_PLUGIN_PROCESS_CHANNEL } from '../shared/ipc/raw-channel'

const DATA_CODE_SUCCESS = 200
const DATA_CODE_ERROR = 100
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_IDENTITY_TIMEOUT_MS = 10_000
const MAX_EARLY_MESSAGES_PER_EVENT = 100
const MAX_PENDING_OUTBOUND_BEFORE_IDENTITY = 256
const MAX_PENDING_INBOUND_BEFORE_IDENTITY = 100

export interface PluginViewIpcAdapter {
  on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void
  removeListener: (channel: string, listener: (event: unknown, payload: unknown) => void) => void
  send: (channel: string, payload: unknown) => void
}

interface RawChannelSync {
  timeStamp: number
  timeout: number
  id: string
}

interface RawPluginChannelMessage {
  name: string
  code: number
  data?: unknown
  plugin?: string
  sync?: RawChannelSync
  header: {
    status: 'request' | 'reply'
    type: 'plugin'
    uniqueKey: string
  }
}

export interface PluginViewChannelEvent {
  name: string
  code: number
  data?: unknown
  plugin?: string
  header: {
    status: 'request'
    type: 'plugin'
    plugin?: string
  }
  reply: (code: number, data: unknown) => void
}

export type PluginViewChannelHandler = (event: PluginViewChannelEvent) => unknown

export interface PluginViewIdentityBinding {
  uniqueKey: string
  port?: MessagePort | null
}

export interface PluginViewChannelApi {
  regChannel: (eventName: string, callback: PluginViewChannelHandler) => () => void
  unRegChannel: (eventName: string, callback: PluginViewChannelHandler) => boolean
  send: (eventName: string, payload?: unknown) => Promise<unknown>
  bindIdentity: (binding: PluginViewIdentityBinding) => void
  failIdentity: (reason: string) => void
  destroy: () => void
}

export interface PluginViewChannelOptions {
  uniqueKey?: string
  /**
   * When true, starts without a synchronous `sendSync` alias and buffers outbound/inbound
   * messages until the host pushes `{ uniqueKey, port }` via `bindIdentity(...)`.
   */
  pendingIdentity?: boolean
  identityTimeoutMs?: number
  timeoutMs?: number
  createRequestId?: (eventName: string) => string
  /**
   * Requests answered with `true` at once while nothing is registered for them, instead of being
   * held for a handler that may never come: their sender is waiting to tear the page down.
   */
  answerUnhandled?: readonly string[]
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

interface QueuedOutboundRequest {
  eventName: string
  payload: unknown
  requestId: string
  sync: RawChannelSync
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseMessage(value: unknown, uniqueKey: string): RawPluginChannelMessage | null {
  if (!isRecord(value) || !isRecord(value.header)) return null
  if (value.header.uniqueKey !== uniqueKey) return null
  if (value.header.type !== 'plugin') return null
  if (value.header.status !== 'request' && value.header.status !== 'reply') return null
  if (typeof value.name !== 'string' || !value.name) return null
  if (typeof value.code !== 'number') return null

  let sync: RawChannelSync | undefined
  if (value.sync !== undefined) {
    if (!isRecord(value.sync) || typeof value.sync.id !== 'string') return null
    sync = {
      id: value.sync.id,
      timeout: typeof value.sync.timeout === 'number' ? value.sync.timeout : DEFAULT_TIMEOUT_MS,
      timeStamp: typeof value.sync.timeStamp === 'number' ? value.sync.timeStamp : Date.now()
    }
  }

  return {
    name: value.name,
    code: value.code,
    data: value.data,
    plugin: typeof value.plugin === 'string' ? value.plugin : undefined,
    sync,
    header: {
      status: value.header.status,
      type: 'plugin',
      uniqueKey
    }
  }
}

function createChannelError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function closePortSafely(port: MessagePort | null | undefined): void {
  if (!port) return
  try {
    port.close()
  } catch {
    // Ignore close errors.
  }
}

export function createPluginViewChannel(
  ipc: PluginViewIpcAdapter,
  options: PluginViewChannelOptions
): PluginViewChannelApi {
  let activeUniqueKey: string | null = null
  if (!options.pendingIdentity) {
    const initialKey = options.uniqueKey?.trim() ?? ''
    if (!initialKey) {
      throw new Error('Plugin view channel unique key is required.')
    }
    activeUniqueKey = initialKey
  } else if (typeof options.uniqueKey === 'string' && options.uniqueKey.trim()) {
    activeUniqueKey = options.uniqueKey.trim()
  }

  const handlers = new Map<string, Set<PluginViewChannelHandler>>()
  const pending = new Map<string, PendingRequest>()
  const earlyMessages = new Map<string, RawPluginChannelMessage[]>()
  const pendingOutbound: QueuedOutboundRequest[] = []
  const pendingRawInbound: unknown[] = []
  const answerUnhandled = new Set(options.answerUnhandled)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const identityTimeoutMs = options.identityTimeoutMs ?? DEFAULT_IDENTITY_TIMEOUT_MS
  let boundPort: MessagePort | null = null
  let cleanupPortListeners: (() => void) | null = null
  let identityTimer: ReturnType<typeof setTimeout> | null = null
  let identityFailedReason: string | null = null
  let destroyed = false

  const clearIdentityTimer = (): void => {
    if (identityTimer !== null) {
      clearTimeout(identityTimer)
      identityTimer = null
    }
  }

  const detachPort = (closePort = false): void => {
    const port = boundPort
    boundPort = null
    cleanupPortListeners?.()
    cleanupPortListeners = null
    if (closePort) {
      closePortSafely(port)
    }
  }

  const sendEnvelope = (envelope: RawPluginChannelMessage): void => {
    if (boundPort) {
      try {
        boundPort.postMessage(envelope)
        return
      } catch {
        // Port failed or closed; drop it and fall back seamlessly to raw plugin channel.
        detachPort(true)
      }
    }
    ipc.send(RAW_PLUGIN_PROCESS_CHANNEL, envelope)
  }

  const sendReply = (message: RawPluginChannelMessage, code: number, data: unknown): void => {
    if (!message.sync || destroyed || !activeUniqueKey) return
    sendEnvelope({
      name: message.name,
      code,
      data,
      plugin: message.plugin,
      sync: {
        id: message.sync.id,
        timeout: message.sync.timeout,
        timeStamp: Date.now()
      },
      header: {
        status: 'reply',
        type: 'plugin',
        uniqueKey: activeUniqueKey
      }
    })
  }

  const dispatch = (message: RawPluginChannelMessage): void => {
    const eventHandlers = handlers.get(message.name)
    if (!eventHandlers?.size) {
      if (answerUnhandled.has(message.name)) {
        sendReply(message, DATA_CODE_SUCCESS, true)
        return
      }
      const queue = earlyMessages.get(message.name) ?? []
      if (queue.length < MAX_EARLY_MESSAGES_PER_EVENT) queue.push(message)
      earlyMessages.set(message.name, queue)
      return
    }

    let replied = false
    const reply = (code: number, data: unknown): void => {
      if (replied) return
      replied = true
      sendReply(message, code, data)
    }
    const event: PluginViewChannelEvent = {
      name: message.name,
      code: message.code,
      data: message.data,
      plugin: message.plugin,
      header: {
        status: 'request',
        type: 'plugin',
        plugin: message.plugin
      },
      reply
    }

    for (const handler of eventHandlers) {
      Promise.resolve()
        .then(() => handler(event))
        .then((result) => reply(DATA_CODE_SUCCESS, result))
        .catch(() => reply(DATA_CODE_ERROR, { message: 'Plugin view handler failed.' }))
    }
  }

  const handleIncomingPayload = (payload: unknown): void => {
    if (destroyed) return
    if (!activeUniqueKey) {
      if (pendingRawInbound.length < MAX_PENDING_INBOUND_BEFORE_IDENTITY) {
        pendingRawInbound.push(payload)
      }
      return
    }

    const message = parseMessage(payload, activeUniqueKey)
    if (!message) return

    if (message.header.status === 'reply' && message.sync) {
      const request = pending.get(message.sync.id)
      if (!request) return
      pending.delete(message.sync.id)
      clearTimeout(request.timeout)
      request.resolve(message.data)
      return
    }

    if (message.header.status === 'request') {
      dispatch(message)
    }
  }

  const onMessage = (_event: unknown, payload: unknown): void => {
    handleIncomingPayload(payload)
  }

  const dispatchOutboundRequest = (item: QueuedOutboundRequest, uniqueKey: string): void => {
    const request = pending.get(item.requestId)
    if (!request) return
    try {
      sendEnvelope({
        name: item.eventName,
        code: DATA_CODE_SUCCESS,
        data: item.payload,
        sync: item.sync,
        header: {
          status: 'request',
          type: 'plugin',
          uniqueKey
        }
      })
    } catch {
      clearTimeout(request.timeout)
      pending.delete(item.requestId)
      request.reject(
        createChannelError(
          'plugin_channel_send_failed',
          `Failed to send plugin channel request "${item.eventName}".`
        )
      )
    }
  }

  const failIdentityInternal = (reason: string): void => {
    if (destroyed || activeUniqueKey) return
    clearIdentityTimer()
    identityFailedReason = reason
    destroyed = true
    detachPort(true)
    ipc.removeListener(RAW_PLUGIN_PROCESS_CHANNEL, onMessage)
    handlers.clear()
    earlyMessages.clear()
    pendingOutbound.length = 0
    pendingRawInbound.length = 0
    for (const request of pending.values()) {
      clearTimeout(request.timeout)
      request.reject(createChannelError('plugin_channel_identity_unavailable', reason))
    }
    pending.clear()
  }

  if (!activeUniqueKey && identityTimeoutMs > 0) {
    identityTimer = setTimeout(() => {
      failIdentityInternal('Trusted plugin views require a channel alias from the host.')
    }, identityTimeoutMs)
  }

  ipc.on(RAW_PLUGIN_PROCESS_CHANNEL, onMessage)

  const channel: PluginViewChannelApi = {
    bindIdentity(binding) {
      const nextKey = typeof binding?.uniqueKey === 'string' ? binding.uniqueKey.trim() : ''
      if (destroyed || activeUniqueKey) {
        closePortSafely(binding?.port)
        return
      }
      if (!nextKey) {
        closePortSafely(binding?.port)
        failIdentityInternal('Trusted plugin views require a channel alias from the host.')
        return
      }

      clearIdentityTimer()
      activeUniqueKey = nextKey

      const port = binding.port ?? null
      if (port) {
        boundPort = port
        const onPortMessage = (event: MessageEvent): void => {
          handleIncomingPayload(event?.data)
        }
        const onPortClosed = (): void => {
          if (boundPort === port) {
            detachPort(false)
          }
        }
        if (typeof port.addEventListener === 'function') {
          port.addEventListener('message', onPortMessage)
          port.addEventListener('close', onPortClosed)
          port.addEventListener('messageerror', onPortClosed)
          port.start?.()
          cleanupPortListeners = () => {
            port.removeEventListener('message', onPortMessage)
            port.removeEventListener('close', onPortClosed)
            port.removeEventListener('messageerror', onPortClosed)
          }
        } else {
          port.onmessage = onPortMessage as never
          cleanupPortListeners = () => {
            port.onmessage = null
          }
        }
      }

      const queuedOut = pendingOutbound.splice(0, pendingOutbound.length)
      for (const item of queuedOut) {
        dispatchOutboundRequest(item, nextKey)
      }

      const queuedIn = pendingRawInbound.splice(0, pendingRawInbound.length)
      for (const raw of queuedIn) {
        handleIncomingPayload(raw)
      }
    },
    failIdentity(reason) {
      failIdentityInternal(reason)
    },
    regChannel(eventName, callback) {
      if (destroyed) {
        throw createChannelError(
          identityFailedReason ? 'plugin_channel_identity_unavailable' : 'plugin_channel_destroyed',
          identityFailedReason ?? 'Plugin view channel is closed.'
        )
      }
      const eventHandlers = handlers.get(eventName) ?? new Set()
      eventHandlers.add(callback)
      handlers.set(eventName, eventHandlers)

      const queued = earlyMessages.get(eventName)
      if (queued?.length) {
        earlyMessages.delete(eventName)
        queued.forEach(dispatch)
      }

      return () => {
        eventHandlers.delete(callback)
        if (!eventHandlers.size) handlers.delete(eventName)
      }
    },
    unRegChannel(eventName, callback) {
      const eventHandlers = handlers.get(eventName)
      if (!eventHandlers?.delete(callback)) return false
      if (!eventHandlers.size) handlers.delete(eventName)
      return true
    },
    send(eventName, payload) {
      if (destroyed) {
        return Promise.reject(
          createChannelError(
            identityFailedReason
              ? 'plugin_channel_identity_unavailable'
              : 'plugin_channel_destroyed',
            identityFailedReason ?? 'Plugin view channel is closed.'
          )
        )
      }

      if (!activeUniqueKey && pendingOutbound.length >= MAX_PENDING_OUTBOUND_BEFORE_IDENTITY) {
        return Promise.reject(
          createChannelError(
            'plugin_channel_queue_overflow',
            `Plugin view channel outbound queue exceeded limit for "${eventName}".`
          )
        )
      }

      const requestId =
        options.createRequestId?.(eventName) ??
        `${Date.now()}#${eventName}@${Math.random().toString(36).slice(2)}`
      const sync: RawChannelSync = {
        id: requestId,
        timeout: timeoutMs,
        timeStamp: Date.now()
      }

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId)
          reject(
            createChannelError(
              'plugin_channel_timeout',
              `Plugin channel request "${eventName}" timed out.`
            )
          )
        }, timeoutMs)
        pending.set(requestId, { resolve, reject, timeout })

        const item: QueuedOutboundRequest = { eventName, payload, requestId, sync }
        if (!activeUniqueKey) {
          pendingOutbound.push(item)
          return
        }

        dispatchOutboundRequest(item, activeUniqueKey)
      })
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      clearIdentityTimer()
      detachPort(true)
      ipc.removeListener(RAW_PLUGIN_PROCESS_CHANNEL, onMessage)
      handlers.clear()
      earlyMessages.clear()
      pendingOutbound.length = 0
      pendingRawInbound.length = 0
      for (const request of pending.values()) {
        clearTimeout(request.timeout)
        request.reject(
          createChannelError('plugin_channel_destroyed', 'Plugin view channel is closed.')
        )
      }
      pending.clear()
    }
  }

  return channel
}
