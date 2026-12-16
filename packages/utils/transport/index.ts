/**
 * @fileoverview TuffTransport - Next-generation IPC communication system for Tuff
 * @module @talex-touch/utils/transport
 * @version 2.0.0
 *
 * @description
 * TuffTransport provides a type-safe, high-performance IPC communication layer
 * with support for batching, streaming, and plugin isolation.
 *
 * @example
 * ```typescript
 * import { useTuffTransport, CoreBoxEvents } from '@talex-touch/utils/transport'
 *
 * const transport = useTuffTransport()
 * await transport.send(CoreBoxEvents.ui.hide)
 * ```
 */

// ============================================================================
// Predefined Events (by domain)
// ============================================================================

export {
  TuffTransportError,
  TuffTransportErrorCode,
} from './errors'

// ============================================================================
// SDK Types
// ============================================================================

export {
  assertTuffEvent,
  defineEvent,
  isTuffEvent,
  TuffActionBuilder,
  TuffEventBuilder,
  TuffModuleBuilder,
} from './event/builder'

// ============================================================================
// Error Types
// ============================================================================

export type {
  BatchConfig,
  EventOptions,
  EventRequest,
  EventResponse,
  IsStreamEvent,
  StreamChunk,
  StreamConfig,
  TuffEvent,
} from './event/types'

export {
  ChannelType,
  DataCode,
} from './channel-types'

export type {
  ITouchChannel,
  ITouchClientChannel,
  RawChannelSyncData,
  RawStandardChannelData,
  StandardChannelData,
} from './channel-types'

// ============================================================================
// SDK Functions
// ============================================================================

export * from './events'
export * from './port-handoff'

// ============================================================================
// Current SDK Surface
// ============================================================================

export {
  createPluginTuffTransport,
  createTuffRendererTransport,
  useTuffTransport,
} from './sdk'
export {
  TRANSPORT_BATCH_DISPATCH_EVENT,
  TRANSPORT_MUX_CHANNEL,
  UNIFIED_RPC_INVOKE_CHANNEL,
} from './sdk/constants'
export { markTransferable } from './sdk/mux-protocol'
export { createHerdrSdk } from './sdk/domains/herdr'
export type { HerdrSdk, HerdrStreamHandle, HerdrStreamHandlers } from './sdk/domains/herdr'
export { createTerminalSdk } from './sdk/domains/terminal'
export type { TerminalSdk, TerminalSessionHandle, TerminalSessionHandlers } from './sdk/domains/terminal'

export type {
  // Batch types
  BatchPayload,
  BatchResponse,
  BatchResult,

  // Contexts
  HandlerContext,
  MainInvokeContext,
  IPluginTuffTransport,
  // Transport interfaces
  ITuffTransport,

  ITuffTransportMain,
  PluginKeyManager,

  // Plugin security
  PluginActivationIdentity,
  PluginCallerAuthority,
  PluginCallerIdentity,
  PluginInvokeContext,
  PluginSecurityContext,
  // Options
  SendOptions,
  StreamContext,

  StreamController,
  // Stream types
  StreamMessage,

  StreamMessageType,
  StreamOptions,
  TransportPortHandle,
  TransportPortOpenOptions,
} from './types'

export * from './prelude'
