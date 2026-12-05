import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import type { WebContentsView } from 'electron'
import type { TalexTouch } from '../types'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { PluginChannelKeyRegistry } from './plugin-channel-key-registry'
import { performance } from 'node:perf_hooks'
import { structuredStrictStringify } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { ipcMain } from 'electron'
import { WindowManager } from '../modules/box-tool/core-box/window'
import { perfMonitor, registerPerfReportListener } from '../utils/perf-monitor'
import { enterPerfContext } from '../utils/perf-context'
import { appendWorkflowDebugLog } from '../utils/workflow-debug'
import {
  resolveMissingHandlerPolicy,
  type MissingHandlerPolicy
} from './channel-missing-handler-policy'
import {
  maskPluginViewChannelKey,
  resolvePluginKeyByViewNonce,
  resolvePluginRegistrationByWebContents,
  resolvePluginViewNonce
} from '../modules/plugin/runtime/plugin-view-registry'
import { resolveChannelCallerIdentity } from './channel-caller-identity'
import {
  PLUGIN_VIEW_NONCE_CHANNEL,
  RAW_MAIN_PROCESS_CHANNEL,
  RAW_PLUGIN_PROCESS_CHANNEL,
  resolveRawProcessChannel
} from '../../shared/ipc/raw-channel'

/**
 * Rewrites the outbound channel key to the target surface's alias, in place (#697).
 *
 * Applied at every `webContents.send`, because a missed one is silent in both directions: the
 * plugin view drops a message whose key it does not recognise, and a message that keeps the key
 * hands the credential back to the surface this change took it away from.
 */
function maskOutboundChannelKey(webContents: Electron.WebContents, data: unknown): void {
  if (!data || typeof data !== 'object') return
  const header = (data as { header?: unknown }).header
  if (!header || typeof header !== 'object') return
  const current = (header as Record<string, unknown>).uniqueKey
  if (typeof current !== 'string' || !current) return
  ;(header as Record<string, unknown>).uniqueKey = maskPluginViewChannelKey(webContents.id, current)
}

const CHANNEL_DEFAULT_TIMEOUT = 60_000
const CHANNEL_PAYLOAD_WARN_BYTES = 256 * 1024
const ChannelType = {
  MAIN: 'main',
  PLUGIN: 'plugin'
} as const
const UNVERIFIED_PLUGIN_CALLER = '__unverified_plugin_caller__'
const DataCode = {
  SUCCESS: 200,
  NETWORK_ERROR: 500,
  ERROR: 100
} as const

type ChannelType = (typeof ChannelType)[keyof typeof ChannelType]
type DataCode = (typeof DataCode)[keyof typeof DataCode]
type IChannelData = unknown
type ChannelCallback = (data: StandardChannelData) => unknown

interface RawChannelSyncData {
  timeStamp: number
  timeout: number
  id: string
}

interface RawChannelHeaderData {
  status: 'reply' | 'request'
  type: ChannelType
  noReply?: boolean
  _originData?: unknown
  uniqueKey?: string
  /**
   * Exactly what the sender put on the wire, before the plugin-view alias was resolved (#697).
   *
   * `uniqueKey` above is the real channel key, because every downstream identity check compares
   * against it. Replies have to echo this instead: the plugin view filters on the value it sent,
   * and it never learns the key.
   */
  declaredKey?: string
  event?: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent
  plugin?: string
}

interface RawStandardChannelData {
  name: string
  header: RawChannelHeaderData
  sync?: RawChannelSyncData
  code: DataCode
  data?: IChannelData
  plugin?: string
  pluginIdentity?: PluginActivationIdentity
}

interface StandardChannelData extends RawStandardChannelData {
  reply: (code: DataCode, data: unknown) => void
}

let perfReportListenerRegistered = false
const channelLog = getLogger('channel-core')

type IpcTracer = (eventName: string, durationMs: number, success?: boolean) => void

let ipcTracer: IpcTracer | null = null

export function setIpcTracer(tracer: IpcTracer | null): void {
  ipcTracer = tracer
}

function traceIpc(eventName: string, startedAt: number, success: boolean): void {
  if (!ipcTracer) return
  const duration = performance.now() - startedAt
  ipcTracer(eventName, duration, success)
}

function logLargePayload(eventName: string, direction: string, encoded: string): void {
  const bytes = Buffer.byteLength(encoded, 'utf8')
  if (bytes < CHANNEL_PAYLOAD_WARN_BYTES) return
  channelLog.warn(`[Channel] Large IPC payload for ${eventName}`, {
    meta: { eventName, direction, bytes }
  })
}

const getWebContents = (
  target?: Electron.BrowserWindow | WebContentsView | null
): Electron.WebContents | undefined => {
  if (!target) return undefined

  try {
    const host = target as {
      isDestroyed?: () => boolean
      webContents?: Electron.WebContents | null
    }
    if (typeof host.isDestroyed === 'function' && host.isDestroyed()) {
      return undefined
    }

    const webContents = host.webContents
    if (!webContents) {
      return undefined
    }
    if (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed()) {
      return undefined
    }

    return webContents
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    if (!errorMessage.includes('Object has been destroyed')) {
      channelLog.warn(`[Channel] Failed to resolve webContents: ${errorMessage}`)
    }
    return undefined
  }
}

const toRecord = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object') {
    return value as Record<string, unknown>
  }
  return {}
}

class TouchChannel {
  channelMap: Map<ChannelType, Map<string, ChannelCallback[]>> = new Map()

  pendingMap: Map<string, (data: RawStandardChannelData) => void> = new Map()

  /**
   * Extracted so the key lifecycle can be tested without standing up Electron (#929).
   * TouchChannel keeps the public methods below as thin delegates.
   */
  private readonly keyRegistry = new PluginChannelKeyRegistry()

  app: TalexTouch.TouchApp

  /**
   * True until the runtime reports that the module chain finished registering handlers.
   *
   * The window is shown and Vue mounts while modules are still loading, so an early renderer
   * request can arrive before its handler exists.
   */
  private startupPending = true

  /** Guards the one-time binding of `startupPending`, which must happen after `initPromise` exists. */
  private startupSettledBound = false

  constructor(app: TalexTouch.TouchApp) {
    this.app = app
    this.channelMap.set(ChannelType.MAIN, new Map())
    this.channelMap.set(ChannelType.PLUGIN, new Map())

    ipcMain.on(RAW_MAIN_PROCESS_CHANNEL, (event, arg) => {
      this.__handle_main(event, arg, ChannelType.MAIN)
    })
    ipcMain.on(RAW_PLUGIN_PROCESS_CHANNEL, (event, arg) => {
      this.__handle_main(event, arg, ChannelType.PLUGIN)
    })
    ipcMain.on(PLUGIN_VIEW_NONCE_CHANNEL, (event) => {
      // The alias belongs to the asking surface and nothing else, so it is looked up by sender id
      // rather than accepted from the payload. An unregistered sender gets null, which the plugin
      // view preload treats as fatal (#697).
      event.returnValue = resolvePluginViewNonce(event.sender?.id) ?? null
    })

    perfMonitor.start()
    if (!perfReportListenerRegistered) {
      perfReportListenerRegistered = true
      registerPerfReportListener()
    }
  }

  requestKey(
    name: string,
    activation?: Pick<PluginActivationIdentity, 'pluginInstanceId' | 'activationGeneration'>
  ): string {
    return this.keyRegistry.requestKey(name, activation)
  }

  revokeKey(key: string): boolean {
    return this.keyRegistry.revokeKey(key)
  }

  resolveKey(key: string): string | undefined {
    return this.keyRegistry.resolveKey(key)
  }

  isValidKey(key: string): boolean {
    return this.keyRegistry.isValidKey(key)
  }

  resolveIdentity(key: string): PluginActivationIdentity | undefined {
    return this.keyRegistry.resolveIdentity(key)
  }

  resolveCurrentIdentity(name: string): PluginActivationIdentity | undefined {
    return this.keyRegistry.resolveCurrentIdentity(name)
  }

  watchIdentityInvalidated(
    listener: (identity: Readonly<PluginActivationIdentity>) => void
  ): () => void {
    return this.keyRegistry.watchIdentityInvalidated(listener)
  }

  resolveSenderIdentity(sender: Electron.WebContents): PluginActivationIdentity | undefined {
    const registration = resolvePluginRegistrationByWebContents(sender.id)
    if (!registration) {
      return undefined
    }
    return {
      name: registration.name,
      pluginInstanceId: registration.pluginInstanceId,
      activationGeneration: registration.activationGeneration,
      key: registration.key
    }
  }

  __parse_raw_data(
    e: Electron.IpcMainEvent,
    arg: unknown,
    sourceLane?: ChannelType
  ): RawStandardChannelData {
    if (arg && typeof arg === 'object' && arg !== null) {
      const { name, header, code, data, sync } = arg as Record<string, unknown>

      if (header && typeof header === 'object' && header !== null) {
        const rawUniqueKey = (header as Record<string, unknown>).uniqueKey
        const declaredKey = typeof rawUniqueKey === 'string' ? rawUniqueKey : undefined
        // A plugin view sends its per-surface alias; everything else — the app renderer, the
        // plugin host process — still sends the key itself, and passes through untouched (#697).
        const uniqueKey = resolvePluginKeyByViewNonce(declaredKey) ?? declaredKey
        let senderDestroyed = true
        try {
          senderDestroyed = e.sender.isDestroyed()
        } catch {
          senderDestroyed = true
        }
        const caller = resolveChannelCallerIdentity({
          senderId: e.sender?.id,
          senderDestroyed,
          declaredKey: uniqueKey,
          registration: resolvePluginRegistrationByWebContents(e.sender?.id),
          resolveIdentity: (key) => this.resolveIdentity(key)
        })
        const presentsCurrentPluginKey =
          typeof uniqueKey === 'string' && this.resolveIdentity(uniqueKey) !== undefined
        const pluginName =
          caller.pluginName ??
          (sourceLane === ChannelType.PLUGIN || presentsCurrentPluginKey
            ? UNVERIFIED_PLUGIN_CALLER
            : undefined)
        const channelType = pluginName ? ChannelType.PLUGIN : ChannelType.MAIN

        const noReply = (header as Record<string, unknown>).noReply === true ? true : undefined
        const parsed: RawStandardChannelData = {
          header: {
            status:
              ((header as Record<string, unknown>).status as 'reply' | 'request') || 'request',
            type: channelType,
            ...(noReply ? { noReply: true } : {}),
            _originData: arg,
            event: e,
            uniqueKey,
            declaredKey
          },
          sync: sync as RawChannelSyncData | undefined,
          code: code as DataCode,
          data: data as IChannelData,
          plugin: pluginName,
          name: name as string
        }
        if (caller.pluginIdentity) {
          Object.defineProperty(parsed, 'pluginIdentity', {
            configurable: false,
            enumerable: false,
            value: caller.pluginIdentity,
            writable: false
          })
        }
        return parsed
      }
    }

    channelLog.error('[Channel] Invalid message payload', { error: e, payload: arg })
    throw new Error('Invalid message!')
  }

  /**
   * Requests that arrived before their handler existed, held until initialization completes.
   */
  private deferredRequests: Array<{
    e: Electron.IpcMainEvent
    arg: unknown
    sourceLane?: ChannelType
  }> = []

  /**
   * Binds the one-time transition out of `startupPending`, then re-dispatches everything that was
   * deferred while waiting for it.
   *
   * `startupPending` is cleared *before* the replay so a handler that genuinely never registers
   * falls through to the regular no-handler reply instead of deferring itself forever.
   *
   * Bound lazily on the first deferral rather than in the constructor, because `TouchApp` assigns
   * `initPromise` at the end of its own constructor and the channel can be created before that.
   */
  private __bindStartupSettled(): void {
    if (this.startupSettledBound) return
    this.startupSettledBound = true

    const waiters: Promise<unknown>[] = [this.app.waitUntilInitialized().catch(() => undefined)]
    if (typeof this.app.waitUntilForegroundModulesLoaded === 'function') {
      waiters.push(this.app.waitUntilForegroundModulesLoaded().catch(() => undefined))
    }

    void Promise.all(waiters).then(() => {
      this.startupPending = false
      const deferred = this.deferredRequests
      this.deferredRequests = []
      for (const request of deferred) {
        if (request.e.sender.isDestroyed()) continue
        this.__handle_main(request.e, request.arg, request.sourceLane)
      }
    })
  }

  /**
   * Holds a request that arrived before its handler was registered, and re-dispatches it once the
   * runtime reports initialized.
   *
   * The no-handler reply this replaces is not neutral to the caller: the renderer channel resolves
   * it as `undefined` (its `errorReply` branch only warns), so a first-paint consumer commits an
   * undefined snapshot and never retries -- the Home session list stayed broken across a whole
   * session with `sessions is not iterable`. Only asynchronous request/response messages are
   * eligible, because a `sendSync` caller blocks on `e.returnValue` within the same tick and could
   * never be answered after a delay. Policies that exist precisely so a missing handler is ignored
   * stay on the immediate path.
   *
   * @returns `true` when the request was taken over and the caller must stop handling it.
   */
  private __deferUntilInitialized(
    e: Electron.IpcMainEvent,
    arg: unknown,
    sourceLane: ChannelType | undefined,
    rawData: RawStandardChannelData,
    policy: MissingHandlerPolicy
  ): boolean {
    if (!rawData.sync && !rawData.header.noReply) return false
    if (!this.startupPending) return false
    if (policy.suppressWarning || policy.replyAsSuccess) return false

    this.deferredRequests.push({ e, arg, sourceLane })
    this.__bindStartupSettled()
    return true
  }

  __handle_main(e: Electron.IpcMainEvent, arg: unknown, sourceLane?: ChannelType) {
    // ipcMain.on listeners run inside an EventEmitter, so anything thrown here becomes an
    // uncaught main-process exception -- and the only uncaughtException handler in the tree
    // (dev-process-manager) returns early when app.isPackaged. Before this guard, any renderer
    // or plugin view could end the app with `ipcRenderer.send('@main-process-message', 'x')`
    // (#784).
    let rawData: RawStandardChannelData
    try {
      rawData = this.__parse_raw_data(e, arg, sourceLane)
    } catch (error) {
      channelLog.error('[Channel] Dropped an unparseable message', { error })
      // A sendSync caller would otherwise block waiting for a value nobody sets. Guarded the
      // same way as the returnValue assignment further down, which can throw on a gone sender.
      try {
        e.returnValue = null
      } catch {
        // The sender is already gone; there is nothing to unblock.
      }
      return
    }

    if (rawData.header.status === 'reply' && rawData.sync) {
      const { id } = rawData.sync

      return this.pendingMap.get(id)?.(rawData)
    }

    // Ignore stray "reply" messages without sync correlation (common for broadcast handlers).
    // Without this, replies from renderer broadcast listeners could be misinterpreted as requests.
    if (rawData.header.status === 'reply' && !rawData.sync) {
      return
    }

    const map = this.channelMap.get(rawData.header.type)

    if (!map) throw new Error('Invalid channel type!')

    const handlers = map.get(rawData.name)

    if (!handlers || handlers.length === 0) {
      const missingHandlerPolicy = resolveMissingHandlerPolicy({
        eventName: rawData.name,
        channelType: rawData.header.type
      })

      // Handlers are registered by the module chain, which finishes after the window is shown, so
      // an early renderer request can legitimately arrive first. Answering it here is not a no-op:
      // the renderer channel resolves the reply's `data` (undefined) instead of rejecting, so a
      // first-paint consumer commits an undefined snapshot and never retries. Replay after startup
      // instead, and fall back to the reply below for handlers that truly never register.
      if (this.__deferUntilInitialized(e, arg, sourceLane, rawData, missingHandlerPolicy)) {
        return
      }

      if (!missingHandlerPolicy.suppressWarning) {
        perfMonitor.recordIpcNoHandler(rawData.name, {
          channelType: rawData.header.type,
          status: rawData.header.status,
          plugin: rawData.plugin || undefined
        })
      }

      if (rawData.header.noReply) {
        if (!missingHandlerPolicy.suppressWarning) {
          channelLog.warn(`[Channel] No handler registered for "${rawData.name}"`)
        }
        return
      }

      const rData = this.__parse_sender(
        missingHandlerPolicy.replyAsSuccess ? DataCode.SUCCESS : DataCode.ERROR,
        rawData,
        missingHandlerPolicy.payload,
        rawData.sync
      )
      delete rData.header.event
      if (rawData.header.uniqueKey) {
        rData.header.uniqueKey = rawData.header.declaredKey ?? rawData.header.uniqueKey
      }

      let finalData: RawStandardChannelData
      try {
        finalData = JSON.parse(structuredStrictStringify(rData))
      } catch (error) {
        channelLog.error(
          `[Channel] Failed to serialize no-handler reply for ${rawData.name}:`,
          error
        )
        return
      }

      if (rawData.sync) {
        try {
          if (e.sender.isDestroyed()) {
            if (!missingHandlerPolicy.suppressWarning) {
              channelLog.warn(
                `[Channel] Cannot send no-handler reply for ${rawData.name} to destroyed webContents.`
              )
            }
            return
          }
          e.sender.send(
            `@${rawData.header.type === ChannelType.MAIN ? 'main' : 'plugin'}-process-message`,
            finalData
          )
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error)
          if (!missingHandlerPolicy.suppressWarning) {
            channelLog.warn(
              `[Channel] Failed to send no-handler reply for ${rawData.name}: ${errorMessage}`
            )
          }
        }
      } else {
        try {
          e.returnValue = finalData
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error)
          channelLog.warn(
            `[Channel] Error setting returnValue for ${rawData.name}: ${errorMessage}`
          )
        }
      }

      if (!missingHandlerPolicy.suppressWarning) {
        channelLog.warn(`[Channel] No handler registered for "${rawData.name}"`)
      }
      return
    }

    handlers.forEach((func) => {
      const handlerStartedAt = performance.now()
      const isNoReply = rawData.header.noReply === true
      let _replied = false
      const handInData: StandardChannelData = {
        reply: (code: DataCode, data: unknown) => {
          if (_replied) {
            if (!isNoReply) {
              channelLog.warn(`[Channel] Attempted to reply twice for ${rawData.name}`)
            }
            return
          }
          _replied = true

          const durationMs = performance.now() - handlerStartedAt
          perfMonitor.recordIpcHandler(rawData.name, durationMs, {
            channelType: rawData.header.type,
            plugin: rawData.plugin || undefined,
            sync: Boolean(rawData.sync),
            code
          })

          if (isNoReply) {
            return
          }

          const rData = this.__parse_sender(code, rawData, data, rawData.sync)

          delete rData.header.event

          if (rawData.header.uniqueKey) {
            rData.header.uniqueKey = rawData.header.declaredKey ?? rawData.header.uniqueKey
          }

          let finalData: unknown
          if (rawData.name === 'tuff:dashboard') {
            const encodeStartedAt = performance.now()
            const encoded = structuredStrictStringify(rData)
            const encodeDurationMs = performance.now() - encodeStartedAt
            const parseStartedAt = performance.now()
            finalData = JSON.parse(encoded)
            const parseDurationMs = performance.now() - parseStartedAt

            appendWorkflowDebugLog({
              hid: 'H3',
              loc: 'channel-core.reply',
              msg: 'reply.serialize',
              data: {
                eventName: rawData.name,
                requestId: rawData.sync?.id ?? null,
                code,
                encodeDurationMs,
                parseDurationMs,
                bytes: Buffer.byteLength(encoded, 'utf8')
              }
            })
          } else {
            const disposeSerialize = enterPerfContext(
              `Channel.reply.serialize:${rawData.name}`,
              {
                code,
                sync: Boolean(rawData.sync),
                channelType: rawData.header.type
              },
              { mode: 'blocking' }
            )
            try {
              const encoded = structuredStrictStringify(rData)
              logLargePayload(rawData.name, 'reply', encoded)
              finalData = JSON.parse(encoded)
            } finally {
              disposeSerialize()
            }
          }

          if (rawData.sync) {
            try {
              // Check if sender is still valid before sending
              if (e.sender.isDestroyed()) {
                channelLog.warn(
                  `[Channel] Cannot send reply for ${rawData.name} to destroyed webContents.`
                )
                return
              }
              e.sender.send(
                `@${rawData.header.type === ChannelType.MAIN ? 'main' : 'plugin'}-process-message`,
                finalData
              )
            } catch (error) {
              // Handle EPIPE and other write errors
              const errorMessage = error instanceof Error ? error.message : String(error)
              if (errorMessage.includes('EPIPE') || errorMessage.includes('write')) {
                channelLog.warn(
                  `[Channel] EPIPE error when sending reply for ${rawData.name}: ${errorMessage}. WebContents may have crashed.`
                )
              } else {
                channelLog.error(`[Channel] Error sending reply for ${rawData.name}:`, error)
              }
            }
          } else {
            try {
              e.returnValue = finalData
            } catch (error) {
              // Handle sync IPC errors
              const errorMessage = error instanceof Error ? error.message : String(error)
              channelLog.warn(
                `[Channel] Error setting returnValue for ${rawData.name}: ${errorMessage}`
              )
            }
          }
        },
        ...rawData
      }
      if (rawData.pluginIdentity) {
        Object.defineProperty(handInData, 'pluginIdentity', {
          configurable: false,
          enumerable: false,
          value: rawData.pluginIdentity,
          writable: false
        })
      }

      let res: unknown
      const disposeSyncHandler = enterPerfContext(
        `Channel.handler.sync:${rawData.name}`,
        {
          channelType: rawData.header.type,
          noReply: isNoReply || undefined
        },
        { mode: 'blocking' }
      )
      try {
        res = func(handInData)
      } catch (error) {
        if (!_replied) {
          handInData.reply(DataCode.ERROR, {
            message: error instanceof Error ? error.message : String(error),
            reason: 'handler_throw',
            eventName: rawData.name
          })
        }
        channelLog.error(`[Channel] Handler threw for ${rawData.name}:`, error)
        return
      } finally {
        disposeSyncHandler()
      }

      if (res && res instanceof Promise) {
        res
          .then((data) => {
            if (!_replied) {
              handInData.reply(DataCode.SUCCESS, data)
            }
          })
          .catch((err) => {
            if (!_replied) {
              handInData.reply(DataCode.ERROR, err)
            }
          })
        return
      }

      // Only auto-reply if the handler hasn't already replied
      if (!_replied) {
        handInData.reply(DataCode.SUCCESS, res)
      }
    })
  }

  __parse_sender(
    code: DataCode,
    rawData: RawStandardChannelData,
    data: unknown,
    sync?: RawChannelSyncData
  ): RawStandardChannelData {
    if (!rawData || !rawData.header) throw new Error(`Invalid data!${JSON.stringify(rawData)}`)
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
      plugin: rawData.header.plugin || void 0,
      header: {
        event: rawData.header.event,
        status: 'reply',
        type: rawData.header.type
      }
    }
  }

  /**
   * Register a channel handler.
   * @deprecated Use `TuffTransport.on()` instead.
   * This method will be removed in a future version.
   */
  regChannel(type: ChannelType, eventName: string, callback: ChannelCallback): () => void {
    const map = this.channelMap.get(type)!

    const listeners = map.get(eventName) || []

    if (listeners.includes(callback)) {
      return () => void 0
    }

    listeners.push(callback)

    map.set(eventName, listeners)

    return () => {
      const index = listeners.indexOf(callback)

      if (index !== -1) {
        listeners.splice(index, 1)
      }
    }
  }

  unregChannel(type: ChannelType, eventName: string, callback: ChannelCallback): boolean {
    const map = this.channelMap.get(type)

    if (!map) {
      return false
    }

    const listeners = map.get(eventName)

    if (!listeners) {
      return false
    }

    const index = listeners.indexOf(callback)

    if (index === -1) {
      return false
    }

    listeners.splice(index, 1)

    // If no listeners remain for this event, remove the event from the map
    if (listeners.length === 0) {
      map.delete(eventName)
    }

    return true
  }

  /**
   * @param options.timeoutMs How long to wait for the reply before resolving with a `timeout`
   *   error. Defaults to a minute.
   */
  _sendTo(
    win: Electron.BrowserWindow | WebContentsView | undefined,
    type: ChannelType,
    eventName: string,
    arg: unknown,
    header: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {}
  ): Promise<unknown> {
    const startedAt = performance.now()
    const webContents = getWebContents(win)

    if (!webContents) {
      channelLog.warn(
        `[Channel] Skip sending "${eventName}" because the target webContents is unavailable.`
      )

      traceIpc(eventName, startedAt, false)
      return Promise.resolve()
    }

    const uniqueId = `${new Date().getTime()}#${eventName}@${randomBytes(8).toString('hex')}`

    const data = {
      code: DataCode.SUCCESS,
      data: arg,
      sync: {
        timeStamp: new Date().getTime(),
        timeout: options.timeoutMs ?? CHANNEL_DEFAULT_TIMEOUT,
        id: uniqueId
      },
      name: eventName,
      header: {
        status: 'request',
        type,
        ...header
      }
    } as RawStandardChannelData

    let _channelCategory = RAW_MAIN_PROCESS_CHANNEL

    let finalData: RawStandardChannelData
    const disposeSerialize = enterPerfContext(
      `Channel.send.serialize:${eventName}`,
      {
        channelType: type
      },
      { mode: 'blocking' }
    )
    try {
      const encoded = structuredStrictStringify(data)
      logLargePayload(eventName, 'send', encoded)
      finalData = JSON.parse(encoded)
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      channelLog.error(
        `[Channel] Failed to serialize payload for "${eventName}": ${errorMessage}`,
        {
          eventName,
          type,
          argSummary: this.__safePreview(arg)
        }
      )
      traceIpc(eventName, startedAt, false)
      return Promise.resolve({
        code: DataCode.ERROR,
        data: {
          message: errorMessage,
          reason: 'serialize_failed',
          eventName
        }
      })
    } finally {
      disposeSerialize()
    }

    if (type === ChannelType.PLUGIN) {
      const argRecord = toRecord(arg)
      if (argRecord.plugin === void 0) {
        // Resolved, not thrown. This is the only path in a Promise-returning function that threw
        // synchronously, so `_sendTo(...).catch(handler)` could not catch it: the exception left
        // before the promise existed, and the main process has no production uncaughtException
        // handler to stop it terminating (#808).
        channelLog.error(`[Channel] Cannot send "${eventName}" without a plugin name.`)
        traceIpc(eventName, startedAt, false)
        return Promise.resolve({
          code: DataCode.ERROR,
          data: {
            message: 'Invalid plugin name',
            reason: 'invalid_plugin',
            eventName
          }
        })
      }
      _channelCategory = RAW_PLUGIN_PROCESS_CHANNEL
      if (webContents.isDestroyed()) {
        channelLog.error(
          `[Channel] Plugin process message for ${JSON.stringify(argRecord)} | ${JSON.stringify(header)} has been destroyed(webContentsView).`
        )
        return Promise.resolve()
      }
    }

    return new Promise((resolve) => {
      try {
        // Check if webContents is still valid before sending
        if (webContents.isDestroyed()) {
          channelLog.warn(`[Channel] Cannot send "${eventName}" to destroyed webContents.`)
          traceIpc(eventName, startedAt, false)
          resolve({ code: DataCode.ERROR, data: 'WebContents destroyed' })
          return
        }

        maskOutboundChannelKey(webContents, finalData)
        webContents.send(_channelCategory, finalData)

        const timeoutMs = finalData.sync?.timeout ?? CHANNEL_DEFAULT_TIMEOUT
        const cleanupDestroyListener = () => {
          if (typeof webContents.removeListener === 'function') {
            webContents.removeListener('destroyed', onWebContentsDestroyed)
          }
        }
        const onWebContentsDestroyed = () => {
          if (!this.pendingMap.has(uniqueId)) {
            return
          }
          clearTimeout(timeoutHandle)
          this.pendingMap.delete(uniqueId)
          channelLog.warn(
            `[Channel] Request "${eventName}" aborted because target webContents was destroyed.`
          )
          traceIpc(eventName, startedAt, false)
          resolve({
            code: DataCode.ERROR,
            data: {
              message: `WebContents destroyed while waiting for "${eventName}"`,
              reason: 'webcontents_destroyed',
              eventName
            }
          })
        }

        const timeoutHandle = setTimeout(() => {
          if (!this.pendingMap.has(uniqueId)) {
            return
          }
          cleanupDestroyListener()
          this.pendingMap.delete(uniqueId)
          channelLog.warn(`[Channel] Request "${eventName}" timed out after ${timeoutMs}ms.`)
          traceIpc(eventName, startedAt, false)
          resolve({
            code: DataCode.ERROR,
            data: {
              message: `Channel request "${eventName}" timed out after ${timeoutMs}ms`,
              reason: 'timeout',
              eventName
            }
          })
        }, timeoutMs)

        if (typeof webContents.once === 'function') {
          webContents.once('destroyed', onWebContentsDestroyed)
        }

        this.pendingMap.set(uniqueId, (res) => {
          clearTimeout(timeoutHandle)
          cleanupDestroyListener()
          this.pendingMap.delete(uniqueId)

          traceIpc(eventName, startedAt, res.code === DataCode.SUCCESS)
          resolve(res)
        })
      } catch (error) {
        // Handle EPIPE and other write errors
        const errorMessage = error instanceof Error ? error.message : String(error)
        if (errorMessage.includes('EPIPE') || errorMessage.includes('write')) {
          channelLog.warn(
            `[Channel] EPIPE error when sending "${eventName}": ${errorMessage}. WebContents may have crashed.`
          )
        } else {
          channelLog.error(`[Channel] Error sending "${eventName}":`, error)
        }

        // Clean up pending map
        this.pendingMap.delete(uniqueId)
        traceIpc(eventName, startedAt, false)
        resolve({
          code: DataCode.ERROR,
          data: {
            message: errorMessage,
            reason: 'send_failed',
            eventName
          }
        })
      }
    })
  }

  sendTo(
    win: Electron.BrowserWindow,
    type: ChannelType,
    eventName: string,
    arg: unknown
  ): Promise<unknown> {
    return this._sendTo(win, type, eventName, arg)
  }

  _sendToPlugin(
    win: Electron.BrowserWindow | WebContentsView | undefined,
    type: ChannelType,
    eventName: string,
    pluginName: string,
    arg: unknown
  ): Promise<unknown> {
    if (!win) {
      // UI view not ready yet, silently skip
      return Promise.resolve()
    }

    const key = this.keyRegistry.keyForName(pluginName)

    const payload = { ...toRecord(arg), plugin: pluginName }

    return this._sendTo(win, type, eventName, payload, { uniqueKey: key })
  }

  send(type: ChannelType, eventName: string, arg: unknown): Promise<unknown> {
    return this.sendTo(this.app.window.window, type, eventName, arg)
  }

  sendMain(eventName: string, arg?: unknown): Promise<unknown> {
    return this.sendTo(this.app.window.window, ChannelType.MAIN, eventName, arg)
  }

  /**
   * Send a message to the main window without waiting for a response; no other window gets it.
   * Use for notification-style messages that don't need acknowledgment.
   * @deprecated Use `TuffMainTransport.broadcast()` instead.
   * This method will be removed in a future version.
   */
  broadcast(type: ChannelType, eventName: string, arg: unknown): void {
    this.broadcastTo(this.app.window.window, type, eventName, arg)
  }

  /**
   * Broadcast a message to a specific window without waiting for a response.
   * @deprecated Use `TuffMainTransport.broadcastToWindow()` instead.
   * This method will be removed in a future version.
   */
  broadcastTo(
    win: Electron.BrowserWindow | WebContentsView | undefined,
    type: ChannelType,
    eventName: string,
    arg: unknown,
    plugin?: PluginActivationIdentity
  ): void {
    const webContents = getWebContents(win)

    if (!webContents || webContents.isDestroyed()) {
      return
    }

    const data = {
      code: DataCode.SUCCESS,
      data: plugin ? { ...toRecord(arg), plugin: plugin.name } : arg,
      name: eventName,
      ...(plugin ? { plugin: plugin.name } : {}),
      header: {
        status: 'request',
        type,
        ...(plugin ? { uniqueKey: plugin.key } : {})
      }
    } as RawStandardChannelData

    let finalData: RawStandardChannelData
    const disposeSerialize = enterPerfContext(
      `Channel.broadcast.serialize:${eventName}`,
      {
        channelType: type
      },
      { mode: 'blocking' }
    )
    try {
      const encoded = structuredStrictStringify(data)
      logLargePayload(eventName, 'broadcast', encoded)
      finalData = JSON.parse(encoded)
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      channelLog.error(
        `[Channel] Failed to serialize broadcast for "${eventName}": ${errorMessage}`
      )
      return
    } finally {
      disposeSerialize()
    }

    const channel = resolveRawProcessChannel(type)

    try {
      maskOutboundChannelKey(webContents, finalData)
      webContents.send(channel, finalData)
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (!errorMessage.includes('EPIPE') && !errorMessage.includes('write')) {
        channelLog.error(`[Channel] Error broadcasting "${eventName}":`, error)
      }
    }
  }

  sendToMain(win: Electron.BrowserWindow, eventName: string, arg?: unknown): Promise<unknown> {
    return this.sendTo(win, ChannelType.MAIN, eventName, arg)
  }

  /**
   * Broadcast a message to a plugin without waiting for a response.
   * @deprecated Use `TuffMainTransport.broadcastPlugin()` instead.
   * This method will be removed in a future version.
   */
  broadcastPlugin(pluginName: string, eventName: string, arg?: unknown): void {
    const uiView = WindowManager.getInstance().getUIView()
    if (!uiView) return

    const key = this.keyRegistry.keyForName(pluginName)
    const webContents = getWebContents(uiView)
    if (!webContents || webContents.isDestroyed()) return

    const payload = { ...toRecord(arg), plugin: pluginName }
    const data = {
      code: DataCode.SUCCESS,
      data: payload,
      name: eventName,
      header: {
        status: 'request',
        type: ChannelType.PLUGIN,
        uniqueKey: key
      }
    } as RawStandardChannelData

    let finalData: RawStandardChannelData
    const disposeSerialize = enterPerfContext(
      `Channel.broadcast.serialize:${eventName}`,
      {
        channelType: ChannelType.PLUGIN
      },
      { mode: 'blocking' }
    )
    try {
      const encoded = structuredStrictStringify(data)
      logLargePayload(eventName, 'plugin-broadcast', encoded)
      finalData = JSON.parse(encoded)
    } catch {
      return
    } finally {
      disposeSerialize()
    }

    try {
      maskOutboundChannelKey(webContents, finalData)
      webContents.send(RAW_PLUGIN_PROCESS_CHANNEL, finalData)
    } catch {
      // Ignore send errors for broadcasts
    }
  }

  sendPlugin(pluginName: string, eventName: string, arg?: unknown): Promise<unknown> {
    return this._sendToPlugin(
      WindowManager.getInstance().getUIView(),
      ChannelType.PLUGIN,
      eventName,
      pluginName,
      arg
    )
  }

  sendToPlugin(pluginName: string, eventName: string, arg?: unknown): Promise<unknown> {
    return this._sendToPlugin(
      WindowManager.getInstance().getUIView(),
      ChannelType.PLUGIN,
      eventName,
      pluginName,
      arg
    )
  }

  /**
   * Safely preview payload for logging/debugging purposes.
   * Truncates long strings and handles circular references.
   *
   * @param payload - The payload to preview
   * @returns A safely serializable preview of the payload
   */
  private __safePreview(payload: unknown): unknown {
    if (payload === null || payload === undefined) return payload
    if (typeof payload === 'string')
      return payload.length > 200 ? `${payload.slice(0, 200)}…` : payload
    try {
      return JSON.parse(structuredStrictStringify(payload))
    } catch {
      return '[unserializable-payload]'
    }
  }
}

let touchChannel: TouchChannel | null = null

export function genTouchChannel(app?: TalexTouch.TouchApp): TouchChannel {
  if (app && !touchChannel) touchChannel = new TouchChannel(app)

  return touchChannel!
}
