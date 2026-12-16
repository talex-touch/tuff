/**
 * @fileoverview Core SDK types for TuffTransport
 * @module @talex-touch/utils/transport/types
 */

import type { WebFrameMain } from 'electron'
import type { TuffEvent } from './event/types'
import type {
  TransportPortUpgradeRequest,
  TransportPortUpgradeResponse,
} from './events/types/transport'

// Electron types - import from electron package if available
// This allows the package to work in both Electron and non-Electron contexts
type ElectronWebContents = import('electron').WebContents

// ============================================================================
// Send Options
// ============================================================================

/**
 * Options for sending a transport message.
 */
export interface SendOptions {
  /**
   * Skip batching and send immediately.
   * Use this for time-critical requests.
   * @defaultValue false
   */
  immediate?: boolean

  /**
   * Request timeout in milliseconds.
   * @defaultValue 10000
   */
  timeout?: number

  /**
   * Send as a one-way notification without waiting for a reply, allocating a
   * timeout timer, or reporting slow round-trip telemetry.
   * @defaultValue false
   */
  fireAndForget?: boolean

  /**
   * Optional cache control for transport responses.
   * Only used when explicitly enabled.
   */
  cache?:
    | boolean
    | {
      /**
       * Custom cache key override.
       */
      key?: string

      /**
       * Cache mode.
       * - prefer: return cached value when available, otherwise fetch
       * - only: return cached value or throw if missing
       * @defaultValue prefer
       */
      mode?: 'prefer' | 'only'

      /**
       * Cache time-to-live in milliseconds.
       */
      ttlMs?: number
    }

  /**
   * Optional explicit Transferables for zero-copy transfer over the multiplexed MessagePort.
   */
  transfer?: Transferable[]

  /**
   * When true, automatically transfers owned full-span non-Buffer TypedArrays / DataViews
   * across the multiplexed MessagePort without requiring `markTransferable(...)`.
   * @defaultValue false
   */
  autoTransfer?: boolean

  /**
   * Target window ID for main process.
   * If not specified, sends to the default window.
   * @remarks Only applicable in main process context.
   */
  targetWindowId?: number

  /**
   * Target WebContents ID for precise targeting.
   * @remarks Only applicable in main process context.
   */
  targetWebContentsId?: number
}

// ============================================================================
// Stream Types
// ============================================================================

/**
 * Message types for stream communication.
 */
export type StreamMessageType = 'data' | 'error' | 'end'

/**
 * Stable error projection shared by stream transports.
 */
export interface StreamErrorPayload {
  /** Safe error message for display or logging. */
  message: string

  /** Optional stable machine-readable error code. */
  code?: string
}

/**
 * Message structure for stream communication via MessagePort.
 *
 * @typeParam T - Type of the data payload
 */
export interface StreamMessage<T = unknown> {
  /**
   * Type of stream message.
   */
  type: StreamMessageType

  /**
   * Data payload (only for 'data' type).
   */
  chunk?: T

  /**
   * Error projection (only for 'error' type).
   */
  error?: StreamErrorPayload

  /**
   * Stream identifier.
   */
  streamId: string
}

/**
 * Options for stream consumption.
 *
 * @typeParam TChunk - Type of each data chunk
 */
export interface StreamOptions<TChunk> {
  /**
   * Callback invoked for each data chunk.
   * @param chunk - The data chunk
   */
  onData: (chunk: TChunk) => void

  /**
   * Callback invoked when an error occurs.
   * @param error - The error that occurred
   */
  onError?: (error: Error) => void

  /**
   * Callback invoked when the stream ends.
   */
  onEnd?: () => void

  /** Client-local cancellation, including pending stream startup. Never sent over IPC. */
  signal?: AbortSignal

  /**
   * Optional port upgrade settings for stream transport.
   * Set to false to disable MessagePort and use channel fallback.
   */
  port?: TransportPortOpenOptions | false
}

export interface TransportPortHandle {
  portId: string
  channel: string
  port: MessagePort
  close: (reason?: string) => Promise<void>
}

export interface TransportPortOpenOptions extends TransportPortUpgradeRequest {
  force?: boolean
  timeoutMs?: number
}

/**
 * Controller for managing an active stream.
 */
export interface StreamController {
  /**
   * Cancels the stream.
   * After cancellation, no more data/error/end callbacks will be invoked.
   */
  cancel: () => void

  /**
   * Asks the producer to stop early and finish normally.
   *
   * Unlike {@link cancel}, the stream is *not* aborted: data/end callbacks keep
   * firing, so a producer that is mid-flight can flush its final result. Only
   * producers that read {@link StreamContext.stopSignal} react; for every other
   * handler this is a no-op and the stream runs to its natural end.
   *
   * Optional so existing transport implementations stay assignable.
   */
  stop?: () => void

  /**
   * Whether the stream has been cancelled.
   */
  readonly cancelled: boolean

  /**
   * Unique identifier for this stream.
   */
  readonly streamId: string
}

/**
 * Server-side context for emitting stream data.
 *
 * @typeParam TChunk - Type of data chunks to emit
 */
export interface StreamContext<TChunk> {
  /**
   * Emits a data chunk to the client.
   * @param chunk - The data to send
   */
  emit: (chunk: TChunk) => void

  /**
   * Emits an error and closes the stream.
   * @param err - The error to send
   */
  error: (err: Error) => void

  /**
   * Signals successful completion of the stream.
   */
  end: () => void

  /**
   * Checks if the client has cancelled the stream.
   * @returns `true` if cancelled
   */
  isCancelled: () => boolean

  /**
   * Aborts when the client cancels this stream.
   */
  readonly signal: AbortSignal

  /**
   * Aborts when the client asks the producer to stop early and finish normally.
   *
   * Distinct from {@link signal}: nothing is torn down, so the handler is still
   * expected to emit its remaining chunks and call {@link end}. Handlers that
   * never read this run to their natural end, which is why adding it is safe
   * for every existing stream.
   */
  readonly stopSignal: AbortSignal

  /**
   * Unique identifier for this stream.
   */
  readonly streamId: string

  /**
   * The WebContents that initiated this stream.
   */
  readonly sender?: ElectronWebContents

  /**
   * The event name for this stream.
   */
  readonly eventName?: string

  /**
   * Plugin context if this is a plugin stream request.
   */
  readonly plugin?: PluginSecurityContext
}

// ============================================================================
// Batch Types
// ============================================================================
//
// Wire-level batching (#867): `TuffRendererTransport` packs N queued/deduped sends within a
// window into one `BatchPayload` frame (`transport:batch:dispatch` or multiplexed `batch-req`),
// and `TuffMainTransport` executes `queue` sequentially / `dedupe` concurrently in a single RTT.

/**
 * Payload for a wire-level batched request.
 */
export interface BatchPayload {
  /**
   * Event name.
   */
  event: string

  /**
   * Execution ordering strategy on main (`queue` preserves strict FIFO order; `dedupe` runs concurrently).
   */
  mergeStrategy?: 'queue' | 'dedupe' | 'latest'

  /**
   * Array of individual requests.
   */
  requests: Array<{
    /**
     * Unique request ID for response correlation.
     */
    id: string

    /**
     * Request payload.
     */
    payload: unknown
  }>
}

/**
 * Result for a single request in a batch.
 */
export interface BatchResult {
  /**
   * Request ID (correlates to BatchPayload.requests[].id).
   */
  id: string

  /**
   * Response data (if successful).
   */
  data?: unknown

  /**
   * Error message (if failed).
   */
  error?: string

  /**
   * Optional structured error code (if failed).
   */
  errorCode?: string
}

/**
 * Response for a batched request.
 */
export interface BatchResponse {
  /**
   * Event name.
   */
  event: string

  /**
   * Array of results matching the request order.
   */
  results: BatchResult[]
}

// ============================================================================
// Handler Context
// ============================================================================

/**
 * Context provided to event handlers in the main process.
 */
export interface HandlerContext {
  /**
   * The WebContents that sent this request.
   */
  sender: ElectronWebContents

  /** Actual Electron IPC frame; absent for in-process calls, null after frame destruction. */
  senderFrame?: WebFrameMain | null

  /**
   * The event name being handled.
   */
  eventName: string

  /**
   * Plugin context if this is a plugin request.
   */
  plugin?: PluginSecurityContext
}

export interface MainInvokeContext {
  /**
   * Optional sender override for in-process invocation.
   */
  sender?: ElectronWebContents

  /**
   * Plugin lookup input for in-process invocation.
   *
   * @remarks
   * The transport ignores caller-supplied verification fields and resolves the
   * current activation from PluginKeyManager before issuing a handler context.
   */
  plugin?: PluginInvokeContext
}

// ============================================================================
// Plugin Security
// ============================================================================

export interface PluginActivationIdentity {
  name: string
  pluginInstanceId: string
  activationGeneration: number
  key: string
}

export type PluginCallerAuthority
  = | 'web-contents'
    | 'message-port'
    | 'plugin-host'
    | 'local-host'
    | 'test'

export interface PluginCallerIdentity {
  pluginName: string
  pluginInstanceId: string
  activationGeneration: number
  authority: PluginCallerAuthority
  senderId?: number
  portId?: string
  hostGeneration?: number
}

export interface PluginInvokeContext {
  name: string
  uniqueKey: string
  sdkapi?: number
  /** @deprecated Caller-supplied booleans are ignored by the main transport. */
  verified?: boolean
}

/**
 * Security context for plugin communication.
 *
 * @remarks
 * `uniqueKey` is retained for bridge compatibility. Privileged handlers must
 * call `isAuthoritativePluginContext`; neither this key nor `verified` is an
 * authorization proof.
 */
export interface PluginSecurityContext {
  name: string
  uniqueKey: string
  identity?: PluginCallerIdentity

  /** @deprecated This compatibility field is never an authorization proof. */
  verified?: boolean

  /**
   * Host-resolved SDK API marker for permission enforcement.
   */
  sdkapi?: number
}

/**
 * Manager for plugin activation identities.
 */
export interface PluginKeyManager {
  requestKey: (
    pluginName: string,
    activation?: Pick<
      PluginActivationIdentity,
      'pluginInstanceId' | 'activationGeneration'
    >,
  ) => string

  revokeKey: (key: string) => boolean
  resolveKey: (key: string) => string | undefined
  isValidKey: (key: string) => boolean

  /** Resolves only current, host-issued activation metadata. */
  resolveIdentity?: (key: string) => PluginActivationIdentity | undefined

  /** Resolves the current activation for a plugin name. */
  resolveCurrentIdentity?: (
    pluginName: string,
  ) => PluginActivationIdentity | undefined

  /** Subscribes to host-owned revocation or rotation of an activation identity. */
  watchIdentityInvalidated?: (
    listener: (identity: Readonly<PluginActivationIdentity>) => void,
  ) => () => void

  /** Resolves a plugin activation from the real Electron sender. */
  resolveSenderIdentity?: (
    sender: ElectronWebContents,
  ) => PluginActivationIdentity | undefined
}

// ============================================================================
// Transport Interfaces
// ============================================================================

/**
 * Renderer-side transport interface.
 *
 * @remarks
 * This is the primary interface for renderer processes and plugins
 * to communicate with the main process.
 */
export interface ITuffTransport {
  /**
   * Sends a request and waits for response.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param event - The TuffEvent to send
   * @param payload - Request payload
   * @param options - Send options
   * @returns Promise resolving to the response
   *
   * @example
   * ```typescript
   * const result = await transport.send(
   *   CoreBoxEvents.search.query,
   *   { text: 'hello' }
   * )
   * ```
   */
  send: (<TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
    options?: SendOptions,
  ) => Promise<TRes>)
  & (<TRes>(
    event: TuffEvent<void, TRes>,
    payload?: void,
    options?: SendOptions,
  ) => Promise<TRes>)

  /**
   * Requests a MessagePort upgrade for a given channel.
   * Returns a response indicating whether the upgrade was accepted.
   */
  upgrade: (
    options: TransportPortUpgradeRequest,
  ) => Promise<TransportPortUpgradeResponse>

  /**
   * Opens (or reuses) a MessagePort transport channel.
   * Returns null when MessagePort is not available.
   */
  openPort: (
    options: TransportPortOpenOptions,
  ) => Promise<TransportPortHandle | null>

  /**
   * Initiates a stream request.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TChunk - Stream chunk type
   * @param event - The stream TuffEvent
   * @param payload - Request payload
   * @param options - Stream callbacks
   * @returns Promise resolving to a StreamController
   *
   * @example
   * ```typescript
   * const controller = await transport.stream(
   *   CoreBoxEvents.search.stream,
   *   { text: 'hello' },
   *   {
   *     onData: (result) => console.log(result),
   *     onEnd: () => console.log('done')
   *   }
   * )
   *
   * // Later: cancel if needed
   * controller.cancel()
   * ```
   */
  stream: <TReq, TChunk>(
    event: TuffEvent<TReq, AsyncIterable<TChunk>>,
    payload: TReq,
    options: StreamOptions<TChunk>,
  ) => Promise<StreamController>

  /**
   * Registers an event handler (for receiving messages from main process).
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param event - The TuffEvent to handle
   * @param handler - Handler function
   * @returns Cleanup function to unregister
   */
  on: <TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    handler: (payload: TReq) => TRes | Promise<TRes>,
  ) => () => void

  /**
   * Forces immediate flush of all pending batch requests.
   * @returns Promise that resolves when all batches are flushed
   */
  flush: () => Promise<void>

  /**
   * Destroys the transport instance and cleans up resources.
   */
  destroy: () => void
}

/**
 * Main process transport interface.
 *
 * @remarks
 * This interface is used in the main process to handle incoming
 * requests and send messages to renderer processes.
 */
export interface ITuffTransportMain {
  /**
   * Registers an event handler.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param event - The TuffEvent to handle
   * @param handler - Handler function
   * @returns Cleanup function to unregister
   */
  on: <TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    handler: (payload: TReq, context: HandlerContext) => TRes | Promise<TRes>,
  ) => () => void

  /**
   * Registers a stream handler.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TChunk - Stream chunk type
   * @param event - The stream TuffEvent
   * @param handler - Handler function
   * @returns Cleanup function to unregister
   */
  onStream: <TReq, TChunk>(
    event: TuffEvent<TReq, AsyncIterable<TChunk>>,
    handler: (
      payload: TReq,
      context: StreamContext<TChunk>,
    ) => void | Promise<void>,
  ) => () => void

  /**
   * Invokes handlers in the main process directly without IPC roundtrip.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param event - The TuffEvent to invoke
   * @param payload - Request payload
   * @param context - Optional invocation context
   * @returns Promise resolving to the last handler response
   */
  invoke: <TReq, TRes>(
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
    context?: MainInvokeContext,
  ) => Promise<TRes>

  /**
   * Sends a message to a specific window.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param windowId - Target window ID
   * @param event - The TuffEvent to send
   * @param payload - Request payload
   * @returns Promise resolving to the response
   */
  sendToWindow: <TReq, TRes>(
    windowId: number,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ) => Promise<TRes>

  /**
   * Broadcasts a message to a specific window (fire-and-forget).
   *
   * @typeParam TReq - Request payload type
   * @param windowId - Target window ID
   * @param event - The TuffEvent to send
   * @param payload - Request payload
   */
  broadcastToWindow: <TReq>(
    windowId: number,
    event: TuffEvent<TReq, void>,
    payload: TReq,
  ) => void

  /**
   * Sends a message to a specific WebContents.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param webContents - Target WebContents
   * @param event - The TuffEvent to send
   * @param payload - Request payload
   * @returns Promise resolving to the response
   */
  sendTo: <TReq, TRes>(
    webContents: ElectronWebContents,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ) => Promise<TRes>

  /** Notify one concrete recipient without an RPC acknowledgement. Stale plugin owners drop. */
  notifyTo: <TReq>(
    webContents: ElectronWebContents,
    event: TuffEvent<TReq, void>,
    payload: TReq,
    plugin?: PluginSecurityContext,
  ) => boolean

  /**
   * Sends a message to a plugin's renderer.
   *
   * @typeParam TReq - Request payload type
   * @typeParam TRes - Response payload type
   * @param pluginName - Target plugin name
   * @param event - The TuffEvent to send
   * @param payload - Request payload
   * @returns Promise resolving to the response
   */
  sendToPlugin: <TReq, TRes>(
    pluginName: string,
    event: TuffEvent<TReq, TRes>,
    payload: TReq,
  ) => Promise<TRes>

  /**
   * Sends a message to the main window only (fire-and-forget), despite the name: CoreBox, the
   * OmniPanel and other windows do not receive it. Reach those with `broadcastToWindow`.
   *
   * @typeParam TReq - Request payload type
   * @param event - The TuffEvent to broadcast
   * @param payload - Request payload
   */
  broadcast: <TReq>(event: TuffEvent<TReq, void>, payload: TReq) => void

  /**
   * Broadcasts a message to a specific plugin's renderer (fire-and-forget).
   *
   * @typeParam TReq - Request payload type
   * @param pluginName - Name of the target plugin
   * @param event - Type-safe event definition or string event name
   * @param payload - Request payload
   */
  broadcastPlugin: <TReq>(
    pluginName: string,
    event: TuffEvent<TReq, void> | string,
    payload: TReq,
  ) => void

  /**
   * Plugin key manager for security.
   */
  readonly keyManager: PluginKeyManager
}

/**
 * Plugin-specific transport interface.
 *
 * @remarks
 * Extends the base transport with plugin-specific functionality
 * and automatic plugin context injection.
 */
export interface IPluginTuffTransport extends ITuffTransport {
  /**
   * The plugin name this transport belongs to.
   */
  readonly pluginName: string

  /**
   * The plugin's unique security key.
   */
  readonly pluginKey: string
}
