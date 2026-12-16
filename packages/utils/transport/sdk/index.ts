/**
 * @fileoverview TuffTransport SDK entry point
 * @module @talex-touch/utils/transport/sdk
 */

import type { ITuffTransport } from '../types'
import { createPluginTuffTransport } from './plugin-transport'
import { TuffRendererTransport } from './renderer-transport'

export * from './domains'

// Singleton instance for renderer transport
let rendererTransportInstance: ITuffTransport | null = null

/**
 * Gets or creates the singleton TuffTransport instance for renderer processes.
 *
 * @returns The TuffTransport instance
 *
 * @example
 * ```typescript
 * import { useTuffTransport } from '@talex-touch/utils/transport'
 * import { ClipboardEvents } from '@talex-touch/utils/transport/events'
 *
 * const transport = useTuffTransport()
 * const latest = await transport.send(ClipboardEvents.getLatest)
 * ```
 */
export function useTuffTransport(): ITuffTransport {
  if (!rendererTransportInstance) {
    rendererTransportInstance = new TuffRendererTransport()
  }
  return rendererTransportInstance
}

/**
 * Creates a new TuffTransport instance for renderer processes.
 *
 * @param module - Optional module name for namespacing (currently unused, reserved for future use)
 * @returns A new TuffTransport instance
 *
 * @remarks
 * In most cases, you should use `useTuffTransport()` instead to get the singleton instance.
 * This function is useful when you need multiple isolated transport instances.
 *
 * @example
 * ```typescript
 * import { createTuffRendererTransport } from '@talex-touch/utils/transport'
 *
 * const transport = createTuffRendererTransport('clipboard')
 * ```
 */
export function createTuffRendererTransport(module?: string): ITuffTransport {
  // Module parameter is reserved for future namespacing
  void module
  // For now, we create a new instance
  return new TuffRendererTransport()
}

export { createPluginTuffTransport }
export {
  allocateSabRingBuffer,
  createSabRingPair,
  isSabAvailable,
  SAB_CACHE_LINE_BYTES,
  SAB_CTRL_INDEX,
  SAB_DEFAULT_CAPACITY,
  SAB_FLAG_WRAP_SENTINEL,
  SAB_FRAME_ALIGN,
  SAB_FRAME_HEADER_BYTES,
  SAB_FRAME_KIND,
  SAB_MAX_CAPACITY,
  SAB_MAX_FLAGS,
  SAB_MAX_KIND,
  SAB_MIN_CAPACITY,
  SAB_RING_HEADER_BYTES,
  SAB_RING_MAGIC,
  SAB_RING_VERSION,
  SAB_WRAP_SENTINEL_LEN,
  SabRingCorruptionError,
  SabRingReader,
  SabRingWriter,
  SabStreamChannel,
} from './sab-ring'
export type {
  SabAvailabilityOptions,
  SabFrameKind,
  SabRingCorruptionCode,
  SabRingFrame,
  SabRingOptions,
  SabRingPair,
  SabRingStats,
  SabSpaceOutcome,
  SabStreamChannelMode,
  SabStreamChannelOptions,
  SabStreamPair,
  SabStreamPortLike,
  SabStreamReceiver,
  SabStreamSender,
  SabWaitOutcome,
} from './sab-ring'
export {
  DYNAMIC_CHANNEL_ID_START,
  getStaticChannelId,
  getStaticChannelName,
  isStaticChannelId,
  isStaticChannelName,
  STATIC_CHANNEL_COUNT,
  STATIC_CHANNEL_ID_MAX,
  STATIC_CHANNEL_ID_MIN,
  STATIC_CHANNEL_TABLE,
} from './static-channel-ids'
export type { StaticChannelEntry } from './static-channel-ids'
