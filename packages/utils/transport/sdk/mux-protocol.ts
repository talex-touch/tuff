/**
 * @fileoverview Compact framed protocol for the unified persistent multiplexed MessagePort
 * @module @talex-touch/utils/transport/sdk/mux-protocol
 */

import type {
  TransportBatchMergeStrategy,
  TransportBatchResultItem,
} from '../events/types/transport'

export const MUX_FRAME_VERSION = 1 as const
const AUTO_TRANSFER_MIN_ARRAY_BUFFER_BYTES = 4096
const MAX_TRANSFER_SCAN_DEPTH = 6
const MAX_TRANSFER_SCAN_ITEMS = 64

export interface MuxErrorPayload {
  message: string
  code?: string
}

export interface MuxRequestFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'req'
  id: number
  cid: number
  ch?: string
  p?: unknown
}

export interface MuxResponseFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'res'
  id: number
  ok: boolean
  p?: unknown
  err?: MuxErrorPayload
}

export interface MuxNotifyFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'notify'
  cid: number
  ch?: string
  p?: unknown
}

export interface MuxBatchRequestFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'batch-req'
  id: number
  cid: number
  ch?: string
  strat: TransportBatchMergeStrategy
  items: Array<{ id: string, p?: unknown }>
}

export interface MuxBatchResponseFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'batch-res'
  id: number
  results: TransportBatchResultItem[]
}

export interface MuxStreamStartFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-start'
  sid: string
  cid: number
  ch?: string
  p?: unknown
}

export interface MuxStreamDataFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-data'
  sid: string
  cid?: number
  ch?: string
  p?: unknown
}

export interface MuxStreamEndFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-end'
  sid: string
  cid?: number
  ch?: string
}

export interface MuxStreamErrorFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-err'
  sid: string
  cid?: number
  ch?: string
  err: MuxErrorPayload
}

export interface MuxStreamCancelFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-cancel'
  sid: string
  cid: number
  ch?: string
}

export interface MuxStreamStopFrame {
  v: typeof MUX_FRAME_VERSION
  t: 's-stop'
  sid: string
  cid: number
  ch?: string
}

export interface MuxByeFrame {
  v: typeof MUX_FRAME_VERSION
  t: 'bye'
  reason?: string
}

export type MuxFrame
  = | MuxRequestFrame
    | MuxResponseFrame
    | MuxNotifyFrame
    | MuxBatchRequestFrame
    | MuxBatchResponseFrame
    | MuxStreamStartFrame
    | MuxStreamDataFrame
    | MuxStreamEndFrame
    | MuxStreamErrorFrame
    | MuxStreamCancelFrame
    | MuxStreamStopFrame
    | MuxByeFrame

export function isMuxFrame(value: unknown): value is MuxFrame {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as { v?: unknown, t?: unknown }
  return record.v === MUX_FRAME_VERSION && typeof record.t === 'string'
}

/**
 * Per-port intern table mapping string channel names to compact numeric IDs.
 *
 * The first frame for a channel sends `{ cid, ch }`; subsequent frames carry only `cid`.
 * Inbound tables learn mappings lazily from `{ cid, ch }` headers on arrival.
 */
export class MuxChannelTable {
  private nextId = 1
  private readonly outboundNameToId = new Map<string, number>()
  private readonly inboundIdToName = new Map<number, string>()

  encode(channel: string): { cid: number, ch?: string } {
    const existing = this.outboundNameToId.get(channel)
    if (existing !== undefined) {
      return { cid: existing }
    }
    const cid = this.nextId++
    this.outboundNameToId.set(channel, cid)
    return { cid, ch: channel }
  }

  decode(cid: number | undefined, ch: string | undefined): string | null {
    if (typeof ch === 'string' && ch.length > 0) {
      if (typeof cid === 'number' && Number.isInteger(cid) && cid > 0) {
        this.inboundIdToName.set(cid, ch)
      }
      return ch
    }
    if (typeof cid === 'number') {
      return this.inboundIdToName.get(cid) ?? null
    }
    return null
  }

  clear(): void {
    this.outboundNameToId.clear()
    this.inboundIdToName.clear()
    this.nextId = 1
  }
}

const markedTransferBuffers = new WeakSet<ArrayBuffer>()

function isNodeBufferInstance(value: unknown): boolean {
  return typeof Buffer !== 'undefined' && typeof Buffer.isBuffer === 'function' && Buffer.isBuffer(value)
}

function isSharedArrayBufferInstance(value: unknown): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer
}

/**
 * Marks an `ArrayBuffer` (or full-span non-Node-Buffer `ArrayBufferView`) for automatic
 * zero-copy `Transferable` transfer across a multiplexed `MessagePort`.
 *
 * Callers must not read the marked buffer after handing it to `transport.send(...)` because
 * transfer detaches ownership in the sender realm.
 */
export function markTransferable<T extends ArrayBuffer | ArrayBufferView>(value: T): T {
  if (value instanceof ArrayBuffer) {
    if (value.byteLength > 0) {
      markedTransferBuffers.add(value)
    }
    return value
  }
  if (
    ArrayBuffer.isView(value)
    && !isNodeBufferInstance(value)
    && !isSharedArrayBufferInstance(value.buffer)
    && value.byteOffset === 0
    && value.byteLength === value.buffer.byteLength
    && value.byteLength > 0
  ) {
    markedTransferBuffers.add(value.buffer as ArrayBuffer)
  }
  return value
}

export interface CollectTransferOptions {
  /** Automatically transfer standalone `ArrayBuffer` instances >= 4 KiB. Default: true. */
  autoTransferArrayBuffers?: boolean
  /** Automatically transfer owned full-span non-Buffer TypedArrays / DataViews. Default: false. */
  autoTransferOwnedViews?: boolean
  /** Explicit caller-provided transferables. */
  explicit?: readonly Transferable[]
}

/**
 * Collects unique, safe `Transferable` objects from a payload without ever detaching
 * Node.js's shared `Buffer` slab pool or `SharedArrayBuffer`s.
 */
export function collectTransferableBuffers(
  payload: unknown,
  options: CollectTransferOptions = {},
): Transferable[] {
  const autoTransferArrayBuffers = options.autoTransferArrayBuffers !== false
  const autoTransferOwnedViews = options.autoTransferOwnedViews === true
  const collected = new Set<Transferable>()

  if (options.explicit) {
    for (const item of options.explicit) {
      if (item && !isSharedArrayBufferInstance(item)) {
        if (item instanceof ArrayBuffer && item.byteLength === 0) {
          continue
        }
        collected.add(item)
      }
    }
  }

  if (payload === null || payload === undefined || typeof payload !== 'object') {
    return collected.size > 0 ? Array.from(collected) : []
  }

  const visited = new WeakSet<object>()

  const scan = (value: unknown, depth: number): void => {
    if (depth > MAX_TRANSFER_SCAN_DEPTH || !value || typeof value !== 'object') {
      return
    }

    if (value instanceof ArrayBuffer) {
      if (
        value.byteLength > 0
        && (markedTransferBuffers.has(value)
          || (autoTransferArrayBuffers && value.byteLength >= AUTO_TRANSFER_MIN_ARRAY_BUFFER_BYTES))
      ) {
        collected.add(value)
      }
      return
    }

    if (isSharedArrayBufferInstance(value)) {
      return
    }

    if (ArrayBuffer.isView(value)) {
      if (isNodeBufferInstance(value) || isSharedArrayBufferInstance(value.buffer)) {
        return
      }
      const backing = value.buffer as ArrayBuffer
      if (backing.byteLength === 0) {
        return
      }
      const fullSpan = value.byteOffset === 0 && value.byteLength === backing.byteLength
      if (fullSpan && (markedTransferBuffers.has(backing) || autoTransferOwnedViews)) {
        collected.add(backing)
      }
      return
    }

    if (visited.has(value)) {
      return
    }
    visited.add(value)

    if (Array.isArray(value)) {
      const limit = Math.min(value.length, MAX_TRANSFER_SCAN_ITEMS)
      for (let i = 0; i < limit; i += 1) {
        scan(value[i], depth + 1)
      }
      return
    }

    if (value instanceof Date || value instanceof RegExp || value instanceof Error) {
      return
    }

    if (value instanceof Map) {
      let count = 0
      for (const entry of value.values()) {
        if (count++ >= MAX_TRANSFER_SCAN_ITEMS) break
        scan(entry, depth + 1)
      }
      return
    }

    if (value instanceof Set) {
      let count = 0
      for (const entry of value.values()) {
        if (count++ >= MAX_TRANSFER_SCAN_ITEMS) break
        scan(entry, depth + 1)
      }
      return
    }

    const keys = Object.keys(value)
    const limit = Math.min(keys.length, MAX_TRANSFER_SCAN_ITEMS)
    for (let i = 0; i < limit; i += 1) {
      scan((value as Record<string, unknown>)[keys[i]], depth + 1)
    }
  }

  scan(payload, 0)
  return collected.size > 0 ? Array.from(collected) : []
}

export interface MuxPostablePort {
  postMessage(message: any): void
  postMessage(message: any, transfer: any[]): void
}

/**
 * Posts a multiplexed frame over a `MessagePort` or `MessagePortMain`.
 *
 * Uses zero-copy `transferables` when supported (Web/Blink `MessagePort` & Node `MessagePort`),
 * and transparently falls back to direct Mojo structured clone when Electron's `MessagePortMain`
 * rejects non-port transfer entries.
 */
export function postMuxFrame(
  port: MuxPostablePort,
  frame: MuxFrame,
  transferables?: Transferable[],
): boolean {
  if (transferables && transferables.length > 0) {
    try {
      port.postMessage(frame, transferables)
      return true
    }
    catch (error) {
      // Electron's `MessagePortMain.postMessage` only accepts `MessagePortMain[]` in `transfer`;
      // fall back to direct structured-clone posting without losing the message.
      const msg = error instanceof Error ? error.message : String(error)
      if (
        error instanceof TypeError
        || msg.includes('transfer')
        || msg.includes('MessagePort')
      ) {
        try {
          port.postMessage(frame)
          return true
        }
        catch {
          return false
        }
      }
      return false
    }
  }

  try {
    port.postMessage(frame)
    return true
  }
  catch {
    return false
  }
}
