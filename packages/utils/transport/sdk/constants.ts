/**
 * @fileoverview Constants for TuffTransport SDK
 * @module @talex-touch/utils/transport/sdk/constants
 */

/**
 * Default timeout for transport requests (ms)
 */
export const DEFAULT_TIMEOUT = 10_000

/**
 * Stream message types
 */
export const STREAM_MESSAGE_TYPES = {
  DATA: 'data',
  ERROR: 'error',
  END: 'end',
} as const

/**
 * Stream event name suffixes
 */
export const STREAM_SUFFIXES = {
  START: ':stream:start',
  DATA: ':stream:data',
  END: ':stream:end',
  ERROR: ':stream:error',
  CANCEL: ':stream:cancel',
  STOP: ':stream:stop',
} as const

/**
 * Zero-dependency wire event/channel names shared by preloads and transport internals
 * so preload bundles never pull in the full event registry or Vue runtime.
 */
export const TRANSPORT_PORT_CONFIRM_EVENT = 'transport:port:confirm'
export const TRANSPORT_MUX_CHANNEL = 'transport:mux:v1'
export const TRANSPORT_BATCH_DISPATCH_EVENT = 'transport:batch:dispatch'
export const UNIFIED_RPC_INVOKE_CHANNEL = '@tuff-rpc-invoke'
export const APP_STARTUP_EVENT = 'app:system:startup'
export const PLUGIN_BEFORE_CLOSE_EVENT = 'plugin:lifecycle:before-close'
