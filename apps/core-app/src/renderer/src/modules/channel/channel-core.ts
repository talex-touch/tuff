import type { IpcRendererEvent } from 'electron'
import {
  findCloneIssue,
  isCloneError,
  summarizeClonePayload
} from '@talex-touch/utils/common/utils/clone-diagnostics'
import { hasDocument } from '@talex-touch/utils/env'
import { formatPayloadPreview } from '@talex-touch/utils/common/utils/payload-preview'
import { BROWSER_CONNECTION_EVENT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/browser-connection'
import { reportPerfToMain } from '~/modules/perf/perf-report'
import { RAW_MAIN_PROCESS_CHANNEL } from '../../../../shared/ipc/raw-channel'

// Use preload-exposed ipcRenderer via electron-toolkit
const ipcRenderer = window.electron.ipcRenderer
const CHANNEL_DEFAULT_TIMEOUT = 60_000
const CHANNEL_SEND_WARN_MS = 500
const CHANNEL_SEND_ERROR_MS = 2_000
const CHANNEL_SUSPENSION_SKEW_MS = 1_500
const CHANNEL_ROUTE_MAIN = 'main' as const
const DATA_CODE_SUCCESS = 200
const DATA_CODE_ERROR = 100
const SILENT_TELEMETRY_EVENTS = new Set<string>(['app:analytics:perf-report'])

export type ChannelSendSuspensionReason =
  | 'timer-overshoot'
  | 'clock-skew'
  | 'renderer-freeze'
  | 'hidden-background-telemetry'

export interface ChannelSendSuspensionInput {
  eventName: string
  durationMs: number
  wallDurationMs: number
  timeoutMs: number
  startedWhileHidden: boolean
  freezeOccurred: boolean
}

/**
 * Distinguishes OS sleep / renderer timer suspension from a genuinely slow main-process handler.
 *
 * When a laptop sleeps or Chromium freezes a hidden renderer, `performance.now()` and/or
 * `Date.now()` advance across the sleep while the JS timer queue is paused, so `setTimeout` does
 * not fire at `timeoutMs` and a late reply appears to have taken e.g. 147,333ms on a 60,000ms
 * timeout. Emitting `channel.send.slow` in those cases produces false error spikes on wake.
 */
export function detectChannelSendSuspension(
  input: ChannelSendSuspensionInput
): ChannelSendSuspensionReason | null {
  if (input.durationMs > input.timeoutMs + CHANNEL_SUSPENSION_SKEW_MS) {
    return 'timer-overshoot'
  }
  if (Math.abs(input.wallDurationMs - input.durationMs) >= CHANNEL_SUSPENSION_SKEW_MS) {
    return 'clock-skew'
  }
  if (input.freezeOccurred) {
    return 'renderer-freeze'
  }
  if (input.startedWhileHidden && input.eventName === 'sentry:record-performance') {
    return 'hidden-background-telemetry'
  }
  return null
}

let freezeEpoch = 0
let freezeListenerAttached = false

let cachedCaptureIpcStacks: boolean | null = null

function shouldCaptureIpcStacks(): boolean {
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as {
      __TUFF_IPC_CAPTURE_STACKS__?: boolean
      process?: { env?: Record<string, string | undefined> }
    }
    if (typeof g.__TUFF_IPC_CAPTURE_STACKS__ === 'boolean') {
      return g.__TUFF_IPC_CAPTURE_STACKS__
    }
    const envVal = g.process?.env?.TUFF_IPC_CAPTURE_STACKS?.trim().toLowerCase()
    if (envVal !== undefined) {
      return envVal === '1' || envVal === 'true' || envVal === 'yes' || envVal === 'on'
    }
  }
  if (cachedCaptureIpcStacks !== null) {
    return cachedCaptureIpcStacks
  }
  const preloadFlag = (
    typeof window !== 'undefined'
      ? (window as { api?: { captureIpcStacks?: boolean } }).api?.captureIpcStacks
      : undefined
  )
  cachedCaptureIpcStacks = preloadFlag === true
  return cachedCaptureIpcStacks
}

function ensureFreezeListener(): void {
  if (freezeListenerAttached) return
  if (!hasDocument() || typeof document.addEventListener !== 'function') {
    return
  }
  freezeListenerAttached = true
  document.addEventListener('freeze', () => {
    freezeEpoch += 1
  })
}

/**
 * A reply that is not `SUCCESS` is the main process saying the call failed; it never carries result
 * data. Resolving it like one is how a consumer ends up using `{ message, reason }` as if it were
 * the value it asked for, so such a reply rejects instead, keeping the reason the main process gave.
 */
function createChannelReplyError(eventName: string, code: number, payload: unknown): Error {
  const record =
    payload && typeof payload === 'object'
      ? (payload as { message?: unknown; reason?: unknown })
      : null
  const reason = typeof record?.reason === 'string' ? record.reason : undefined
  const message =
    typeof record?.message === 'string' && record.message.trim()
      ? record.message.trim()
      : `Channel request "${eventName}" replied with code ${code}: ${
          eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX)
            ? '[browser connection metadata redacted]'
            : formatPayloadPreview(payload)
        }`

  return Object.assign(new Error(message), {
    code: 'channel_error_reply',
    eventName,
    replyCode: code,
    ...(reason ? { reason } : {}),
    ...(eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX) ? {} : { payload })
  })
}

type ChannelDataCode = number
type ChannelRouteType = typeof CHANNEL_ROUTE_MAIN | 'plugin'

interface RawChannelSyncData {
  timeStamp: number
  timeout: number
  id: string
}

interface RawChannelHeaderData {
  status: 'reply' | 'request'
  type: ChannelRouteType
  noReply?: boolean
  _originData?: unknown
  event?: IpcRendererEvent
}

interface RawStandardChannelData {
  name: string
  header: RawChannelHeaderData
  sync?: RawChannelSyncData
  code: ChannelDataCode
  data?: unknown
  plugin?: string
}

interface StandardChannelData extends RawStandardChannelData {
  reply: (code: ChannelDataCode, data: unknown) => void
}

interface TouchClientChannelLike {
  regChannel: <TRequest = unknown>(
    eventName: string,
    callback: (data: TRequest) => Promise<unknown> | unknown
  ) => () => void
  unRegChannel: <TRequest = unknown>(
    eventName: string,
    callback: (data: TRequest) => Promise<unknown> | unknown
  ) => boolean
  send: <TRequest = unknown, TResponse = unknown>(
    eventName: string,
    arg?: TRequest,
    options?: { timeout?: number; fireAndForget?: boolean }
  ) => Promise<TResponse>
}

class TouchChannel implements TouchClientChannelLike {
  channelMap: Map<string, ((data: StandardChannelData) => unknown)[]> = new Map()

  pendingMap: Map<string, (data: RawStandardChannelData) => void> = new Map()

  constructor() {
    ipcRenderer.on(RAW_MAIN_PROCESS_CHANNEL, this.__handle_main.bind(this))
  }

  __parse_raw_data(e: IpcRendererEvent | null, arg: unknown): RawStandardChannelData | null {
    if (arg && typeof arg === 'object') {
      const { name, header, code, plugin, data, sync } = arg as RawStandardChannelData

      if (header) {
        return {
          header: {
            status: header.status || 'request',
            type: CHANNEL_ROUTE_MAIN,
            _originData: arg,
            event: e || undefined
          },
          sync,
          code,
          data,
          plugin,
          name: name as string
        }
      }
    }

    console.error(e, arg)
    return null
    // throw new Error("Invalid message!");
  }

  __handle_main(e: IpcRendererEvent, arg: unknown): void {
    const rawData = this.__parse_raw_data(e, arg)
    if (!rawData?.header) {
      console.error('Invalid message: ', arg)
      return
    }

    if (rawData.header.status === 'reply' && rawData.sync) {
      const { id } = rawData.sync

      return this.pendingMap.get(id)?.(rawData)
    }

    const expectsReply = Boolean(rawData.sync)

    this.channelMap.get(rawData.name)?.forEach((func) => {
      let replySent = false
      const handInData: StandardChannelData & { replySent?: boolean } = {
        reply: (code: ChannelDataCode, data: unknown) => {
          if (replySent) return
          replySent = true
          if (!rawData.sync) return
          ipcRenderer.send(
            RAW_MAIN_PROCESS_CHANNEL,
            this.__parse_sender(code, rawData, data, rawData.sync)
          )
        },
        ...rawData
      }

      const res = func(handInData)

      // One-way main->renderer broadcasts / notifications carry no `sync` correlation;
      // never emit phantom echo replies back to the main process.
      if (!expectsReply) {
        if (res instanceof Promise) {
          void res.catch(() => {})
        }
        return
      }

      if (res instanceof Promise) {
        res
          .then((data) => {
            if (!replySent) {
              handInData.reply(DATA_CODE_SUCCESS, data)
            }
          })
          .catch((err) => {
            if (!replySent) {
              handInData.reply(DATA_CODE_ERROR, err)
            }
          })
        return
      }

      if (!replySent) {
        handInData.reply(DATA_CODE_SUCCESS, res)
      }
    })
  }

  __parse_sender(
    code: ChannelDataCode,
    rawData: RawStandardChannelData,
    data: unknown,
    sync?: RawChannelSyncData
  ): RawStandardChannelData {
    return {
      code,
      data,
      sync: !sync
        ? undefined
        : {
            timeStamp: new Date().getTime(),
            // reply sync timeout should follow the request timeout, unless user set it.
            timeout: sync.timeout,
            id: sync.id
          },
      name: rawData.name,
      plugin: rawData.plugin,
      header: {
        status: 'reply',
        type: rawData.header.type
      }
    }
  }

  regChannel<TRequest = unknown>(
    eventName: string,
    callback: (data: TRequest) => Promise<unknown> | unknown
  ): () => void {
    const typedCallback = callback as (data: StandardChannelData) => unknown
    const listeners = this.channelMap.get(eventName) || []

    if (!listeners.includes(typedCallback)) {
      listeners.push(typedCallback)
    } else {
      return () => {}
    }

    this.channelMap.set(eventName, listeners)

    return () => {
      const index = listeners.indexOf(typedCallback)

      if (index !== -1) {
        listeners.splice(index, 1)
      }
    }
  }

  private formatPayloadPreview(payload: unknown, eventName: string): string {
    return eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX)
      ? '[browser connection metadata redacted]'
      : formatPayloadPreview(payload)
  }

  send<TRequest = unknown, TResponse = unknown>(
    eventName: string,
    arg?: TRequest,
    options?: { timeout?: number; fireAndForget?: boolean }
  ): Promise<TResponse> {
    if (options?.fireAndForget) {
      const oneWayData = {
        code: DATA_CODE_SUCCESS,
        data: arg,
        name: eventName,
        header: {
          status: 'request',
          type: CHANNEL_ROUTE_MAIN,
          noReply: true
        }
      } as RawStandardChannelData
      try {
        ipcRenderer.send(RAW_MAIN_PROCESS_CHANNEL, oneWayData)
        return Promise.resolve(undefined as TResponse)
      } catch (error) {
        const errorMessage = eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX)
          ? 'BROWSER_CONNECTION_SEND_FAILED'
          : error instanceof Error
            ? error.message
            : String(error)
        const meta: Record<string, unknown> = {
          payloadPreview: this.formatPayloadPreview(arg, eventName)
        }
        if (!eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX) && isCloneError(error)) {
          meta.cloneIssue = findCloneIssue(arg)
          meta.payloadSummary = summarizeClonePayload(arg)
        }
        console.error(`[Channel] Failed to send \"${eventName}\": ${errorMessage}`, meta)
        return Promise.reject(
          Object.assign(
            new Error(`Failed to send channel message \"${eventName}\": ${errorMessage}`),
            { code: 'channel_send_failed' }
          )
        )
      }
    }

    ensureFreezeListener()
    const uniqueId = `${new Date().getTime()}#${eventName}@${Math.random().toString(12)}`
    const requestTimeoutMs =
      typeof options?.timeout === 'number' && Number.isFinite(options.timeout)
        ? Math.max(1, options.timeout)
        : CHANNEL_DEFAULT_TIMEOUT
    const startedAt = performance.now()
    const startedWallAt = Date.now()
    const startedFreezeEpoch = freezeEpoch
    const startedWhileHidden = hasDocument() && Boolean(document.hidden)
    const stackHolder = shouldCaptureIpcStacks() ? new Error() : null
    let formattedStack: string | undefined
    const getStack = () => {
      if (!stackHolder) return undefined
      if (formattedStack === undefined) {
        formattedStack = stackHolder.stack
      }
      return formattedStack
    }
    const suppressTelemetry = SILENT_TELEMETRY_EVENTS.has(eventName)

    const data = {
      code: DATA_CODE_SUCCESS,
      data: arg,
      sync: {
        timeStamp: new Date().getTime(),
        timeout: requestTimeoutMs,
        id: uniqueId
      },
      name: eventName,
      header: {
        status: 'request',
        type: CHANNEL_ROUTE_MAIN
      }
    } as RawStandardChannelData

    return new Promise<TResponse>((resolve, reject) => {
      try {
        ipcRenderer.send(RAW_MAIN_PROCESS_CHANNEL, data)
      } catch (error) {
        const errorMessage = eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX)
          ? 'BROWSER_CONNECTION_SEND_FAILED'
          : error instanceof Error
            ? error.message
            : String(error)
        const meta: Record<string, unknown> = {
          payloadPreview: this.formatPayloadPreview(arg, eventName)
        }
        if (!eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX) && isCloneError(error)) {
          meta.cloneIssue = findCloneIssue(arg)
          meta.payloadSummary = summarizeClonePayload(arg)
        }
        console.error(`[Channel] Failed to send \"${eventName}\": ${errorMessage}`, meta)
        reject(
          Object.assign(
            new Error(`Failed to send channel message \"${eventName}\": ${errorMessage}`),
            { code: 'channel_send_failed' }
          )
        )
        return
      }

      const timeoutMs = data.sync?.timeout ?? CHANNEL_DEFAULT_TIMEOUT
      const timeoutHandle = setTimeout(() => {
        if (!this.pendingMap.has(uniqueId)) return
        this.pendingMap.delete(uniqueId)
        const error = Object.assign(
          new Error(`Channel request \"${eventName}\" timed out after ${timeoutMs}ms`),
          { code: 'channel_timeout' }
        )
        if (!suppressTelemetry) {
          const stack = getStack()
          console.warn(error.message, {
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack
          })
          reportPerfToMain({
            kind: 'channel.send.timeout',
            eventName,
            durationMs: timeoutMs,
            at: Date.now(),
            level: 'error',
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack,
            meta: {
              timeoutMs,
              syncId: uniqueId,
              wallDurationMs: Math.round(Date.now() - startedWallAt),
              startedWhileHidden,
              endedWhileHidden: hasDocument() && Boolean(document.hidden),
              pendingCount: this.pendingMap.size
            }
          })
        }
        reject(error)
      }, timeoutMs)

      this.pendingMap.set(uniqueId, (res) => {
        clearTimeout(timeoutHandle)
        this.pendingMap.delete(uniqueId)

        const duration = performance.now() - startedAt
        const wallDurationMs = Date.now() - startedWallAt
        const suspensionReason = suppressTelemetry
          ? null
          : detectChannelSendSuspension({
              eventName,
              durationMs: duration,
              wallDurationMs,
              timeoutMs,
              startedWhileHidden,
              freezeOccurred: freezeEpoch !== startedFreezeEpoch
            })
        if (!suppressTelemetry && suspensionReason === null && duration >= CHANNEL_SEND_ERROR_MS) {
          const stack = getStack()
          const logSlow = eventName === 'store:http-request' ? console.warn : console.error
          logSlow(`[Channel][send][slow] \"${eventName}\" took ${duration.toFixed(1)}ms`, {
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack
          })
          reportPerfToMain({
            kind: 'channel.send.slow',
            eventName,
            durationMs: duration,
            at: Date.now(),
            level: 'error',
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack,
            meta: {
              threshold: CHANNEL_SEND_ERROR_MS,
              syncId: uniqueId,
              wallDurationMs: Math.round(wallDurationMs),
              startedWhileHidden,
              endedWhileHidden: hasDocument() && Boolean(document.hidden),
              pendingCount: this.pendingMap.size
            }
          })
        } else if (
          !suppressTelemetry &&
          suspensionReason === null &&
          duration >= CHANNEL_SEND_WARN_MS
        ) {
          const stack = getStack()
          console.warn(`[Channel][send][slow] \"${eventName}\" took ${duration.toFixed(1)}ms`, {
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack
          })
          reportPerfToMain({
            kind: 'channel.send.slow',
            eventName,
            durationMs: duration,
            at: Date.now(),
            level: 'warn',
            payloadPreview: this.formatPayloadPreview(arg, eventName),
            stack,
            meta: {
              threshold: CHANNEL_SEND_WARN_MS,
              syncId: uniqueId,
              wallDurationMs: Math.round(wallDurationMs),
              startedWhileHidden,
              endedWhileHidden: hasDocument() && Boolean(document.hidden),
              pendingCount: this.pendingMap.size
            }
          })
        }

        if (res.code !== DATA_CODE_SUCCESS) {
          if (!suppressTelemetry) {
            const stack = getStack()
            console.warn(`[Channel][send][errorReply] "${eventName}" replied with ERROR`, {
              payloadPreview: this.formatPayloadPreview(arg, eventName),
              replyPreview: this.formatPayloadPreview(res.data, eventName),
              stack
            })
            reportPerfToMain({
              kind: 'channel.send.errorReply',
              eventName,
              durationMs: duration,
              at: Date.now(),
              level: 'error',
              payloadPreview: this.formatPayloadPreview(arg, eventName),
              stack,
              meta: {
                replyPreview: this.formatPayloadPreview(res.data, eventName),
                syncId: uniqueId
              }
            })
          }
          reject(createChannelReplyError(eventName, res.code, res.data))
          return
        }

        resolve(res.data as TResponse)
      })
    })
  }

  unRegChannel<TRequest = unknown>(
    eventName: string,
    callback: (data: TRequest) => Promise<unknown> | unknown
  ): boolean {
    const typedCallback = callback as (data: StandardChannelData) => unknown
    const callbacks = this.channelMap.get(eventName)
    if (callbacks) {
      const index = callbacks.indexOf(typedCallback)
      if (index > -1) {
        callbacks.splice(index, 1)
        return true
      }
    }
    return false
  }
}

const rendererTouchChannel: TouchClientChannelLike = new TouchChannel()

Object.defineProperty(window, 'touchChannel', {
  configurable: false,
  enumerable: false,
  get() {
    return rendererTouchChannel
  },
  set() {
    console.warn(
      '[TouchChannel] window.touchChannel is a deprecated bootstrap bridge; use TuffTransport/domain SDKs.'
    )
  }
})
export const touchChannel: TouchClientChannelLike = rendererTouchChannel
