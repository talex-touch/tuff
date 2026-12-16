/**
 * @fileoverview Lock-free 64-byte cache-line-aligned SharedArrayBuffer SPSC binary ring buffer
 *               with automatic graceful fallback to MessagePort Transferables.
 * @module @talex-touch/utils/transport/sdk/sab-ring
 *
 * @description
 * Memory layout (256-byte header = 4 x 64-byte cache lines; also 128-byte aligned for Apple Silicon):
 *
 *   [0..63]     Cache Line 0 — Immutable metadata (written once on creation):
 *                 i32[0] = MAGIC (0x54534142 = 'TSAB')
 *                 i32[1] = VERSION (1)
 *                 i32[2] = DATA_OFFSET (256)
 *                 i32[3] = CAPACITY (data bytes, multiple of 64, >= 1024)
 *                 i32[4] = MAX_PAYLOAD_BYTES (<= (capacity / 2) - 16)
 *   [64..127]   Cache Line 1 — Producer-owned hot state (written ONLY by SabRingWriter):
 *                 i32[16] = WRITE_POS (16-byte aligned byte offset in [0, capacity))
 *                 i32[17] = CLOSED (0 = open, 1 = eof, 2 = error)
 *                 i32[18] = PRODUCER_SIGNAL (monotonic i32 incremented on write/close for Atomics.waitAsync)
 *                 i32[19] = PRODUCER_WAITING (0/1 flag set while writer awaits space)
 *   [128..191]  Cache Line 2 — Consumer-owned hot state (written ONLY by SabRingReader):
 *                 i32[32] = READ_POS (16-byte aligned byte offset in [0, capacity))
 *                 i32[33] = CONSUMER_WAITING (0/1 flag set while reader awaits data/close)
 *                 i32[34] = CONSUMER_SIGNAL (monotonic i32 incremented when space freed or reader closed)
 *                 i32[35] = READER_CLOSED (0 = open, 1 = closed)
 *   [192..255]  Cache Line 3 — Reserved padding (isolates Consumer line on 128B-line CPUs too)
 *   [256..end]  Data Region  — 16-byte-aligned length-prefixed binary frames:
 *                 +0  u32 LE  payloadLen   (0xFFFFFFFF for wrap sentinel)
 *                 +4  u32 LE  kindAndFlags (bits 0..15: kind, bits 16..30: flags, bit 31: wrap sentinel)
 *                 +8  u64 LE  seq          (monotonic frame sequence number)
 *                 +16 bytes   payload      (padded to 16-byte alignment)
 */

export const SAB_RING_MAGIC = 0x54534142 as const
export const SAB_RING_VERSION = 1 as const
export const SAB_CACHE_LINE_BYTES = 64 as const
export const SAB_RING_HEADER_BYTES = 256 as const
export const SAB_FRAME_HEADER_BYTES = 16 as const
export const SAB_FRAME_ALIGN = 16 as const
export const SAB_MIN_CAPACITY = 1024 as const
export const SAB_MAX_CAPACITY = 256 * 1024 * 1024
export const SAB_DEFAULT_CAPACITY = 256 * 1024

export const SAB_WRAP_SENTINEL_LEN = 0xFFFFFFFF
export const SAB_FLAG_WRAP_SENTINEL = 0x80000000
export const SAB_MAX_KIND = 0xFFFF
export const SAB_MAX_FLAGS = 0x7FFF

// Header Int32 indices (each section starts on its own 64-byte cache line)
export const SAB_CTRL_INDEX = {
  MAGIC: 0,
  VERSION: 1,
  DATA_OFFSET: 2,
  CAPACITY: 3,
  MAX_PAYLOAD: 4,
  WRITE_POS: 16,
  CLOSED: 17,
  PRODUCER_SIGNAL: 18,
  PRODUCER_WAITING: 19,
  READ_POS: 32,
  CONSUMER_WAITING: 33,
  CONSUMER_SIGNAL: 34,
  READER_CLOSED: 35,
} as const

/**
 * Well-known binary frame kind tags for high-frequency streams over `SabStreamChannel`.
 */
export const SAB_FRAME_KIND = {
  RAW: 0,
  PCM_AUDIO: 1,
  BGRA_FRAME: 2,
  OCR_FRAME: 3,
  BULK_PROGRESS: 4,
  METADATA_JSON: 5,
} as const

export type SabFrameKind = (typeof SAB_FRAME_KIND)[keyof typeof SAB_FRAME_KIND] | number

export type SabRingCorruptionCode
  = | 'INVALID_BUFFER'
    | 'INVALID_MAGIC'
    | 'UNSUPPORTED_VERSION'
    | 'INVALID_HEADER'
    | 'CORRUPT_CURSOR'
    | 'CORRUPT_SENTINEL'
    | 'FRAME_OUT_OF_BOUNDS'
    | 'PAYLOAD_EXCEEDS_MAX'

export class SabRingCorruptionError extends Error {
  readonly code: SabRingCorruptionCode

  constructor(code: SabRingCorruptionCode, message: string) {
    super(`[SabRing:${code}] ${message}`)
    this.name = 'SabRingCorruptionError'
    this.code = code
  }
}

export interface SabAvailabilityOptions {
  /** Require `globalThis.crossOriginIsolated === true` (strict browser/renderer check). */
  requireCrossOriginIsolated?: boolean
}

export interface SabRingOptions {
  /** Data region capacity in bytes (rounded up to a 64-byte multiple, min 1024). Default: 256 KiB. */
  capacity?: number
  /** Maximum single-frame payload length in bytes. Default: `(capacity / 2) - 16`. */
  maxPayloadBytes?: number
}

export interface SabRingFrame {
  payload: Uint8Array
  byteLength: number
  kind: number
  flags: number
  seq: number
}

export interface SabRingStats {
  capacity: number
  maxPayloadBytes: number
  usedBytes: number
  freeBytes: number
  framesTransferred: number
  bytesTransferred: number
  droppedFrames: number
  closed: boolean
}

export type SabWaitOutcome = 'data' | 'closed' | 'timeout'
export type SabSpaceOutcome = 'ready' | 'closed' | 'timeout'

const EMPTY_UINT8 = new Uint8Array(0)

// Detect host endianness once (pure check; LE on all x86_64 and Apple Silicon arm64 hosts).
const IS_LITTLE_ENDIAN = (() => {
  const probe = new ArrayBuffer(4)
  new DataView(probe).setUint32(0, 0x01020304, true)
  return new Uint8Array(probe)[0] === 0x04
})()

interface AtomicsWaitAsyncResult {
  async: boolean
  value: 'not-equal' | 'timed-out' | Promise<'ok' | 'timed-out'>
}

type AtomicsWithWaitAsync = typeof Atomics & {
  waitAsync?: (
    typedArray: Int32Array,
    index: number,
    value: number,
    timeout?: number,
  ) => AtomicsWaitAsyncResult
}

function alignUp(value: number, align: number): number {
  const mask = align - 1
  return (value + mask) & ~mask
}

function alignFrameSize(payloadLen: number): number {
  return (SAB_FRAME_HEADER_BYTES + payloadLen + (SAB_FRAME_ALIGN - 1)) & ~(SAB_FRAME_ALIGN - 1)
}

function isSharedArrayBufferInstance(value: unknown): value is SharedArrayBuffer {
  return typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer
}

type WaitAsyncFn = (
  typedArray: Int32Array,
  index: number,
  value: number,
  timeout?: number,
) => AtomicsWaitAsyncResult

function getWaitAsync(): WaitAsyncFn | undefined {
  const atomics = Atomics as AtomicsWithWaitAsync
  return typeof atomics.waitAsync === 'function' ? atomics.waitAsync.bind(atomics) : undefined
}

/**
 * Checks whether `SharedArrayBuffer` + `Atomics` are available and constructible in the current realm.
 */
export function isSabAvailable(options?: SabAvailabilityOptions): boolean {
  if (
    typeof SharedArrayBuffer !== 'function'
    || typeof Atomics !== 'object'
    || Atomics === null
    || typeof Atomics.load !== 'function'
    || typeof Atomics.store !== 'function'
    || typeof Atomics.notify !== 'function'
  ) {
    return false
  }

  if (
    options?.requireCrossOriginIsolated === true
    && (globalThis as { crossOriginIsolated?: unknown }).crossOriginIsolated !== true
  ) {
    return false
  }

  try {
    const probe = new SharedArrayBuffer(SAB_CACHE_LINE_BYTES)
    return probe.byteLength === SAB_CACHE_LINE_BYTES
  }
  catch {
    return false
  }
}

interface ValidatedHeader {
  ctrl: Int32Array
  capacity: number
  maxPayloadBytes: number
  dataOffset: number
}

function validateAndBindHeader(buffer: SharedArrayBuffer): ValidatedHeader {
  if (!isSharedArrayBufferInstance(buffer)) {
    throw new SabRingCorruptionError('INVALID_BUFFER', 'Expected a SharedArrayBuffer instance')
  }
  if (buffer.byteLength < SAB_RING_HEADER_BYTES + SAB_MIN_CAPACITY) {
    throw new SabRingCorruptionError(
      'INVALID_HEADER',
      `SharedArrayBuffer byteLength (${buffer.byteLength}) is smaller than minimum (${SAB_RING_HEADER_BYTES + SAB_MIN_CAPACITY})`,
    )
  }

  const ctrl = new Int32Array(buffer, 0, SAB_RING_HEADER_BYTES >>> 2)
  const magic = Atomics.load(ctrl, SAB_CTRL_INDEX.MAGIC)
  if (magic !== SAB_RING_MAGIC) {
    throw new SabRingCorruptionError(
      'INVALID_MAGIC',
      `Invalid SAB ring magic 0x${(magic >>> 0).toString(16)} (expected 0x${SAB_RING_MAGIC.toString(16)})`,
    )
  }

  const version = Atomics.load(ctrl, SAB_CTRL_INDEX.VERSION)
  if (version !== SAB_RING_VERSION) {
    throw new SabRingCorruptionError(
      'UNSUPPORTED_VERSION',
      `Unsupported SAB ring version ${version} (expected ${SAB_RING_VERSION})`,
    )
  }

  const dataOffset = Atomics.load(ctrl, SAB_CTRL_INDEX.DATA_OFFSET)
  const capacity = Atomics.load(ctrl, SAB_CTRL_INDEX.CAPACITY)
  const maxPayloadBytes = Atomics.load(ctrl, SAB_CTRL_INDEX.MAX_PAYLOAD)

  if (
    dataOffset !== SAB_RING_HEADER_BYTES
    || (dataOffset & (SAB_CACHE_LINE_BYTES - 1)) !== 0
    || capacity < SAB_MIN_CAPACITY
    || capacity > SAB_MAX_CAPACITY
    || (capacity & (SAB_CACHE_LINE_BYTES - 1)) !== 0
    || dataOffset + capacity > buffer.byteLength
  ) {
    throw new SabRingCorruptionError(
      'INVALID_HEADER',
      `Corrupt SAB ring geometry (dataOffset=${dataOffset}, capacity=${capacity}, byteLength=${buffer.byteLength})`,
    )
  }

  const maxAllowedPayload = (capacity >>> 1) - SAB_FRAME_HEADER_BYTES
  if (maxPayloadBytes < 0 || maxPayloadBytes > maxAllowedPayload) {
    throw new SabRingCorruptionError(
      'INVALID_HEADER',
      `Corrupt SAB maxPayloadBytes (${maxPayloadBytes}, max allowed ${maxAllowedPayload})`,
    )
  }

  const writePos = Atomics.load(ctrl, SAB_CTRL_INDEX.WRITE_POS)
  const readPos = Atomics.load(ctrl, SAB_CTRL_INDEX.READ_POS)
  if (
    writePos < 0 || writePos >= capacity || (writePos & (SAB_FRAME_ALIGN - 1)) !== 0
    || readPos < 0 || readPos >= capacity || (readPos & (SAB_FRAME_ALIGN - 1)) !== 0
  ) {
    throw new SabRingCorruptionError(
      'CORRUPT_CURSOR',
      `Corrupt SAB ring cursors (writePos=${writePos}, readPos=${readPos}, capacity=${capacity})`,
    )
  }

  return { ctrl, capacity, maxPayloadBytes, dataOffset }
}

function resolveValidatedRingGeometry(
  options: Pick<SabRingOptions, 'capacity' | 'maxPayloadBytes'> = {},
): { capacity: number, maxPayloadBytes: number } {
  const rawCapacity = options.capacity ?? SAB_DEFAULT_CAPACITY
  if (!Number.isFinite(rawCapacity) || rawCapacity < SAB_MIN_CAPACITY || rawCapacity > SAB_MAX_CAPACITY) {
    throw new RangeError(
      `[SabRing] capacity must be between ${SAB_MIN_CAPACITY} and ${SAB_MAX_CAPACITY} bytes (got ${rawCapacity})`,
    )
  }

  const capacity = alignUp(Math.floor(rawCapacity), SAB_CACHE_LINE_BYTES)
  if (capacity > SAB_MAX_CAPACITY) {
    throw new RangeError(`[SabRing] aligned capacity ${capacity} exceeds limit ${SAB_MAX_CAPACITY}`)
  }

  const maxAllowedPayload = (capacity >>> 1) - SAB_FRAME_HEADER_BYTES
  if (options.maxPayloadBytes === undefined) {
    return { capacity, maxPayloadBytes: maxAllowedPayload }
  }

  const rawMaxPayload = options.maxPayloadBytes
  if (!Number.isInteger(rawMaxPayload) || rawMaxPayload < 0 || rawMaxPayload > maxAllowedPayload) {
    throw new RangeError(
      `[SabRing] maxPayloadBytes must be an integer in [0, ${maxAllowedPayload}] for capacity=${capacity} (got ${rawMaxPayload})`,
    )
  }

  return { capacity, maxPayloadBytes: rawMaxPayload }
}

/**
 * Allocates and initializes a 64-byte cache-line-aligned `SharedArrayBuffer` backing a ring.
 */
export function allocateSabRingBuffer(options: SabRingOptions = {}): SharedArrayBuffer {
  if (!isSabAvailable()) {
    throw new Error('[SabRing] SharedArrayBuffer + Atomics are unavailable in this runtime')
  }

  const { capacity, maxPayloadBytes } = resolveValidatedRingGeometry(options)

  const sab = new SharedArrayBuffer(SAB_RING_HEADER_BYTES + capacity)
  const ctrl = new Int32Array(sab, 0, SAB_RING_HEADER_BYTES >>> 2)
  Atomics.store(ctrl, SAB_CTRL_INDEX.MAGIC, SAB_RING_MAGIC)
  Atomics.store(ctrl, SAB_CTRL_INDEX.VERSION, SAB_RING_VERSION)
  Atomics.store(ctrl, SAB_CTRL_INDEX.DATA_OFFSET, SAB_RING_HEADER_BYTES)
  Atomics.store(ctrl, SAB_CTRL_INDEX.CAPACITY, capacity)
  Atomics.store(ctrl, SAB_CTRL_INDEX.MAX_PAYLOAD, maxPayloadBytes)
  Atomics.store(ctrl, SAB_CTRL_INDEX.WRITE_POS, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.CLOSED, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.PRODUCER_WAITING, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.READ_POS, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, 0)
  Atomics.store(ctrl, SAB_CTRL_INDEX.READER_CLOSED, 0)
  return sab
}

function computeUsedBytes(writePos: number, readPos: number, capacity: number): number {
  return writePos >= readPos ? writePos - readPos : capacity - readPos + writePos
}

/**
 * Single-Producer writer over a 64-byte-aligned `SharedArrayBuffer` ring buffer.
 */
export class SabRingWriter {
  readonly buffer: SharedArrayBuffer
  readonly capacity: number
  readonly maxPayloadBytes: number

  private readonly ctrl: Int32Array
  private readonly dataU8: Uint8Array
  private readonly dataU32: Uint32Array
  private readonly dataView: DataView

  private writePos: number
  private cachedReadPos: number
  private signalSeq: number
  private nextSeq = 1
  private closed = false
  private framesWritten = 0
  private bytesWritten = 0
  private droppedFrames = 0

  constructor(buffer: SharedArrayBuffer) {
    const header = validateAndBindHeader(buffer)
    this.buffer = buffer
    this.ctrl = header.ctrl
    this.capacity = header.capacity
    this.maxPayloadBytes = header.maxPayloadBytes
    this.dataU8 = new Uint8Array(buffer, header.dataOffset, header.capacity)
    this.dataU32 = new Uint32Array(buffer, header.dataOffset, header.capacity >>> 2)
    this.dataView = new DataView(buffer, header.dataOffset, header.capacity)
    this.writePos = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
    this.cachedReadPos = Atomics.load(this.ctrl, SAB_CTRL_INDEX.READ_POS)
    this.signalSeq = Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL)
    this.closed = Atomics.load(this.ctrl, SAB_CTRL_INDEX.CLOSED) !== 0
  }

  get isClosed(): boolean {
    return this.closed || Atomics.load(this.ctrl, SAB_CTRL_INDEX.READER_CLOSED) !== 0
  }

  /**
   * Non-blocking, zero-allocation write of one length-prefixed binary frame.
   *
   * @returns `true` if written, `false` if the ring is full or closed (backpressure).
   * @throws {RangeError} If `bytes.byteLength > maxPayloadBytes` or `kind`/`flags` exceed bit limits.
   */
  tryWrite(bytes: Uint8Array, kind: SabFrameKind = SAB_FRAME_KIND.RAW, flags = 0): boolean {
    if (this.closed) {
      this.droppedFrames += 1
      return false
    }
    if (Atomics.load(this.ctrl, SAB_CTRL_INDEX.READER_CLOSED) !== 0) {
      this.droppedFrames += 1
      return false
    }

    const payloadLen = bytes.byteLength
    if (payloadLen > this.maxPayloadBytes) {
      throw new RangeError(
        `[SabRingWriter] Frame payload (${payloadLen}B) exceeds maxPayloadBytes (${this.maxPayloadBytes}B)`,
      )
    }
    if (!Number.isInteger(kind) || kind < 0 || kind > SAB_MAX_KIND) {
      throw new RangeError(`[SabRingWriter] Frame kind must be an integer in [0, ${SAB_MAX_KIND}] (got ${kind})`)
    }
    if (!Number.isInteger(flags) || flags < 0 || flags > SAB_MAX_FLAGS) {
      throw new RangeError(`[SabRingWriter] Frame flags must be an integer in [0, ${SAB_MAX_FLAGS}] (got ${flags})`)
    }

    const frameSize = alignFrameSize(payloadLen)
    const w = this.writePos
    const capacity = this.capacity
    let targetOffset = -1
    let needsSentinel = false
    let nextW = 0

    // Fast path using cachedReadPos; refresh via Atomics.load only if cached free space is tight.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const r = this.cachedReadPos
      if (w >= r) {
        const end = w + frameSize
        if (end < capacity) {
          targetOffset = w
          nextW = end
          break
        }
        if (end === capacity) {
          if (r > 0) {
            targetOffset = w
            nextW = 0
            break
          }
        }
        else {
          // Frame does not fit contiguously at tail: place 16B sentinel at `w` and write at 0.
          if (r > frameSize) {
            targetOffset = 0
            needsSentinel = true
            nextW = frameSize
            break
          }
        }
      }
      else {
        // w < r: occupied region wraps around; leave at least 16B gap so nextW !== r.
        if (w + frameSize < r) {
          targetOffset = w
          nextW = w + frameSize
          break
        }
      }

      if (attempt === 0) {
        const freshR = Atomics.load(this.ctrl, SAB_CTRL_INDEX.READ_POS)
        if (freshR < 0 || freshR >= capacity || (freshR & (SAB_FRAME_ALIGN - 1)) !== 0) {
          throw new SabRingCorruptionError(
            'CORRUPT_CURSOR',
            `Corrupt READ_POS observed during write (${freshR}, capacity=${capacity})`,
          )
        }
        if (freshR === this.cachedReadPos) {
          break
        }
        this.cachedReadPos = freshR
      }
    }

    if (targetOffset < 0) {
      this.droppedFrames += 1
      return false
    }

    if (needsSentinel) {
      this.writeHeader(w, SAB_WRAP_SENTINEL_LEN, SAB_FLAG_WRAP_SENTINEL, 0)
    }

    const seq = this.nextSeq++
    const kindAndFlags = ((flags << 16) | (kind & 0xFFFF)) >>> 0
    this.writeHeader(targetOffset, payloadLen, kindAndFlags, seq)

    if (payloadLen > 0) {
      this.dataU8.set(bytes, targetOffset + SAB_FRAME_HEADER_BYTES)
    }

    // Release publication: frame bytes + header are completely written before publishing WRITE_POS.
    this.writePos = nextW
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.WRITE_POS, nextW)

    const nextSig = (this.signalSeq + 1) | 0
    this.signalSeq = nextSig
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, nextSig)

    if (Atomics.load(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING) !== 0) {
      Atomics.notify(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, 1)
    }

    this.framesWritten += 1
    this.bytesWritten += payloadLen
    return true
  }

  /**
   * Asynchronously waits until enough contiguous space exists for a payload of `byteLength` bytes
   * (or the ring closes / times out).
   */
  async waitForSpaceAsync(byteLength: number, timeoutMs?: number): Promise<SabSpaceOutcome> {
    if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > this.maxPayloadBytes) {
      throw new RangeError(
        `[SabRingWriter] Requested payload (${byteLength}B) must be an integer in [0, ${this.maxPayloadBytes}]`,
      )
    }

    const frameSize = alignFrameSize(byteLength)
    const deadline = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
      ? Date.now() + Math.max(0, timeoutMs)
      : Number.POSITIVE_INFINITY

    const waitAsync = getWaitAsync()

    while (true) {
      if (this.isClosed) {
        return 'closed'
      }
      if (this.hasSpaceForFrame(frameSize)) {
        return 'ready'
      }

      const remaining = deadline === Number.POSITIVE_INFINITY
        ? undefined
        : Math.max(0, deadline - Date.now())
      if (remaining !== undefined && remaining <= 0) {
        return 'timeout'
      }

      const seq = Atomics.load(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL)
      Atomics.store(this.ctrl, SAB_CTRL_INDEX.PRODUCER_WAITING, 1)
      if (
        this.isClosed
        || this.hasSpaceForFrame(frameSize)
        || Atomics.load(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL) !== seq
      ) {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.PRODUCER_WAITING, 0)
        continue
      }

      try {
        if (waitAsync) {
          const waitRes = waitAsync(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, seq, remaining)
          const outcome = waitRes.async ? await waitRes.value : waitRes.value
          if (outcome === 'timed-out') {
            return this.hasSpaceForFrame(frameSize) ? 'ready' : (this.isClosed ? 'closed' : 'timeout')
          }
        }
        else {
          const pollMs = remaining === undefined ? 2 : Math.min(2, remaining)
          await new Promise<void>(resolve => setTimeout(resolve, pollMs))
        }
      }
      finally {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.PRODUCER_WAITING, 0)
      }
    }
  }

  /**
   * Marks the ring closed (EOF) and wakes any waiting consumer.
   * Frames already written remain readable until drained.
   */
  close(error = false): void {
    if (this.closed) {
      return
    }
    this.closed = true
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.CLOSED, error ? 2 : 1)
    const nextSig = (this.signalSeq + 1) | 0
    this.signalSeq = nextSig
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, nextSig)
    Atomics.notify(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, 1)
  }

  getStats(): SabRingStats {
    const r = Atomics.load(this.ctrl, SAB_CTRL_INDEX.READ_POS)
    const used = computeUsedBytes(this.writePos, r, this.capacity)
    return {
      capacity: this.capacity,
      maxPayloadBytes: this.maxPayloadBytes,
      usedBytes: used,
      freeBytes: Math.max(0, this.capacity - SAB_FRAME_ALIGN - used),
      framesTransferred: this.framesWritten,
      bytesTransferred: this.bytesWritten,
      droppedFrames: this.droppedFrames,
      closed: this.isClosed,
    }
  }

  private hasSpaceForFrame(frameSize: number): boolean {
    const r = Atomics.load(this.ctrl, SAB_CTRL_INDEX.READ_POS)
    if (r < 0 || r >= this.capacity || (r & (SAB_FRAME_ALIGN - 1)) !== 0) {
      throw new SabRingCorruptionError(
        'CORRUPT_CURSOR',
        `Corrupt READ_POS observed while checking space (${r}, capacity=${this.capacity})`,
      )
    }
    this.cachedReadPos = r
    const w = this.writePos
    if (w >= r) {
      const end = w + frameSize
      if (end < this.capacity) return true
      if (end === this.capacity) return r > 0
      return r > frameSize
    }
    return w + frameSize < r
  }

  private writeHeader(offset: number, payloadLen: number, kindAndFlags: number, seq: number): void {
    const seqLo = seq >>> 0
    const seqHi = Math.floor(seq / 0x100000000) >>> 0
    if (IS_LITTLE_ENDIAN) {
      const idx = offset >>> 2
      this.dataU32[idx] = payloadLen >>> 0
      this.dataU32[idx + 1] = kindAndFlags >>> 0
      this.dataU32[idx + 2] = seqLo
      this.dataU32[idx + 3] = seqHi
    }
    else {
      this.dataView.setUint32(offset, payloadLen >>> 0, true)
      this.dataView.setUint32(offset + 4, kindAndFlags >>> 0, true)
      this.dataView.setUint32(offset + 8, seqLo, true)
      this.dataView.setUint32(offset + 12, seqHi, true)
    }
  }
}

/**
 * Single-Consumer reader over a 64-byte-aligned `SharedArrayBuffer` ring buffer.
 */
export class SabRingReader {
  readonly buffer: SharedArrayBuffer
  readonly capacity: number
  readonly maxPayloadBytes: number

  private readonly ctrl: Int32Array
  private readonly dataU8: Uint8Array
  private readonly dataU32: Uint32Array
  private readonly dataView: DataView

  private readPos: number
  private cachedWritePos: number
  private consumerSignalSeq: number
  private readerClosed = false
  private framesRead = 0
  private bytesRead = 0

  constructor(buffer: SharedArrayBuffer) {
    const header = validateAndBindHeader(buffer)
    this.buffer = buffer
    this.ctrl = header.ctrl
    this.capacity = header.capacity
    this.maxPayloadBytes = header.maxPayloadBytes
    this.dataU8 = new Uint8Array(buffer, header.dataOffset, header.capacity)
    this.dataU32 = new Uint32Array(buffer, header.dataOffset, header.capacity >>> 2)
    this.dataView = new DataView(buffer, header.dataOffset, header.capacity)
    this.readPos = Atomics.load(this.ctrl, SAB_CTRL_INDEX.READ_POS)
    this.cachedWritePos = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
    this.consumerSignalSeq = Atomics.load(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL)
  }

  /** Whether the producer has closed the ring (there may still be buffered frames to drain). */
  get isProducerClosed(): boolean {
    return Atomics.load(this.ctrl, SAB_CTRL_INDEX.CLOSED) !== 0
  }

  /** Whether the producer closed with an error flag (`CLOSED === 2`). */
  get isProducerErrored(): boolean {
    return Atomics.load(this.ctrl, SAB_CTRL_INDEX.CLOSED) === 2
  }

  /** Whether this reader is closed OR the producer closed and all buffered frames are drained. */
  get isEof(): boolean {
    if (this.readerClosed) {
      return true
    }
    if (!this.isProducerClosed) {
      return false
    }
    return !this.hasData()
  }

  /** Fast check whether at least one unread frame is currently queued. */
  hasData(): boolean {
    if (this.readPos !== this.cachedWritePos) {
      return true
    }
    const w = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
    if (w < 0 || w >= this.capacity || (w & (SAB_FRAME_ALIGN - 1)) !== 0) {
      throw new SabRingCorruptionError(
        'CORRUPT_CURSOR',
        `Corrupt WRITE_POS observed during hasData (${w}, capacity=${this.capacity})`,
      )
    }
    this.cachedWritePos = w
    return this.readPos !== w
  }

  /**
   * Non-blocking read of the next binary frame.
   *
   * When `scratch` is supplied and `scratch.byteLength >= frame.byteLength`, payload bytes are
   * copied into `scratch` with zero heap allocation and returned as `scratch.subarray(0, byteLength)`.
   * Otherwise a freshly allocated `Uint8Array` of exact length is returned.
   *
   * @returns The decoded frame, or `null` when the ring is currently empty.
   * @throws {SabRingCorruptionError} Fail-closed on corrupt cursors, sentinels, or out-of-bounds lengths.
   */
  readNext(scratch?: Uint8Array): SabRingFrame | null {
    if (this.readerClosed) {
      return null
    }

    const decoded = this.peekValidatedHeader()
    if (!decoded) {
      return null
    }

    const { payloadOffset, payloadLen, kind, flags, seq, nextReadPos } = decoded
    let payload: Uint8Array
    if (payloadLen === 0) {
      payload = scratch ? scratch.subarray(0, 0) : EMPTY_UINT8
    }
    else if (scratch && scratch.byteLength >= payloadLen) {
      scratch.set(this.dataU8.subarray(payloadOffset, payloadOffset + payloadLen), 0)
      payload = scratch.subarray(0, payloadLen)
    }
    else {
      payload = new Uint8Array(payloadLen)
      payload.set(this.dataU8.subarray(payloadOffset, payloadOffset + payloadLen), 0)
    }

    this.commitRead(nextReadPos, payloadLen)
    return {
      payload,
      byteLength: payloadLen,
      kind,
      flags,
      seq,
    }
  }

  /**
   * Zero-copy, zero-allocation frame consumer.
   *
   * Passes a direct `Uint8Array` view into the `SharedArrayBuffer` to `visitor`, then advances
   * `READ_POS` once `visitor` returns. Callers MUST NOT retain references to `payloadView` after
   * `visitor` returns because the producer may overwrite those bytes once `READ_POS` advances.
   *
   * @returns `true` if a frame was consumed, `false` if the ring was empty.
   */
  readNextZeroCopy(
    visitor: (payloadView: Uint8Array, kind: number, flags: number, seq: number) => void,
  ): boolean {
    if (this.readerClosed) {
      return false
    }

    const decoded = this.peekValidatedHeader()
    if (!decoded) {
      return false
    }

    const { payloadOffset, payloadLen, kind, flags, seq, nextReadPos } = decoded
    const view = payloadLen === 0
      ? EMPTY_UINT8
      : this.dataU8.subarray(payloadOffset, payloadOffset + payloadLen)

    try {
      visitor(view, kind, flags, seq)
    }
    finally {
      this.commitRead(nextReadPos, payloadLen)
    }
    return true
  }

  /**
   * Non-blocking consumer wakeup using `Atomics.waitAsync` (or short timer fallback if unavailable).
   * Guarantees buffered frames written before `writer.close()` are reported as `'data'` before `'closed'`.
   */
  async waitForDataAsync(timeoutMs?: number): Promise<SabWaitOutcome> {
    if (this.readerClosed) {
      return 'closed'
    }

    const deadline = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
      ? Date.now() + Math.max(0, timeoutMs)
      : Number.POSITIVE_INFINITY

    const waitAsync = getWaitAsync()

    while (true) {
      if (this.readerClosed) {
        return 'closed'
      }
      if (this.hasData()) {
        return 'data'
      }
      if (this.isProducerClosed) {
        // Re-check data after observing CLOSED so frames written right before close() are never lost.
        return this.hasData() ? 'data' : 'closed'
      }

      const remaining = deadline === Number.POSITIVE_INFINITY
        ? undefined
        : Math.max(0, deadline - Date.now())
      if (remaining !== undefined && remaining <= 0) {
        return 'timeout'
      }

      const seq = Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL)
      Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 1)

      if (
        this.readerClosed
        || this.hasData()
        || this.isProducerClosed
        || Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL) !== seq
      ) {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 0)
        continue
      }

      try {
        if (waitAsync) {
          const waitRes = waitAsync(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, seq, remaining)
          const outcome = waitRes.async ? await waitRes.value : waitRes.value
          if (outcome === 'timed-out') {
            if (this.hasData()) return 'data'
            if (this.isProducerClosed || this.readerClosed) return 'closed'
            return 'timeout'
          }
        }
        else {
          const pollMs = remaining === undefined ? 2 : Math.min(2, remaining)
          await new Promise<void>(resolve => setTimeout(resolve, pollMs))
        }
      }
      finally {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 0)
      }
    }
  }

  /**
   * Blocking consumer wakeup using `Atomics.wait` — for `worker_threads` / Web Workers only.
   */
  waitForDataSync(timeoutMs?: number): SabWaitOutcome {
    if (this.readerClosed) {
      return 'closed'
    }

    const deadline = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
      ? Date.now() + Math.max(0, timeoutMs)
      : Number.POSITIVE_INFINITY

    while (true) {
      if (this.readerClosed) {
        return 'closed'
      }
      if (this.hasData()) {
        return 'data'
      }
      if (this.isProducerClosed) {
        return this.hasData() ? 'data' : 'closed'
      }

      const remaining = deadline === Number.POSITIVE_INFINITY
        ? undefined
        : Math.max(0, deadline - Date.now())
      if (remaining !== undefined && remaining <= 0) {
        return 'timeout'
      }

      const seq = Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL)
      Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 1)

      if (
        this.readerClosed
        || this.hasData()
        || this.isProducerClosed
        || Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL) !== seq
      ) {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 0)
        continue
      }

      try {
        const outcome = Atomics.wait(this.ctrl, SAB_CTRL_INDEX.PRODUCER_SIGNAL, seq, remaining)
        if (outcome === 'timed-out') {
          if (this.hasData()) return 'data'
          if (this.isProducerClosed || this.readerClosed) return 'closed'
          return 'timeout'
        }
      }
      finally {
        Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_WAITING, 0)
      }
    }
  }

  /**
   * Closes the reader side and notifies any writer waiting for space.
   */
  close(): void {
    if (this.readerClosed) {
      return
    }
    this.readerClosed = true
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.READER_CLOSED, 1)
    const nextSig = (this.consumerSignalSeq + 1) | 0
    this.consumerSignalSeq = nextSig
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, nextSig)
    Atomics.notify(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, 1)
  }

  getStats(): SabRingStats {
    const w = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
    const used = computeUsedBytes(w, this.readPos, this.capacity)
    return {
      capacity: this.capacity,
      maxPayloadBytes: this.maxPayloadBytes,
      usedBytes: used,
      freeBytes: Math.max(0, this.capacity - SAB_FRAME_ALIGN - used),
      framesTransferred: this.framesRead,
      bytesTransferred: this.bytesRead,
      droppedFrames: 0,
      closed: this.isEof,
    }
  }

  private peekValidatedHeader(): {
    payloadOffset: number
    payloadLen: number
    kind: number
    flags: number
    seq: number
    nextReadPos: number
  } | null {
    const capacity = this.capacity
    let r = this.readPos
    let w = this.cachedWritePos

    if (r === w) {
      w = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
      this.cachedWritePos = w
      if (r === w) {
        return null
      }
    }

    if (w < 0 || w >= capacity || (w & (SAB_FRAME_ALIGN - 1)) !== 0) {
      throw new SabRingCorruptionError(
        'CORRUPT_CURSOR',
        `Corrupt WRITE_POS observed during read (${w}, capacity=${capacity})`,
      )
    }

    let wrapped = false
    while (true) {
      if (r + SAB_FRAME_HEADER_BYTES > capacity) {
        throw new SabRingCorruptionError(
          'FRAME_OUT_OF_BOUNDS',
          `Frame header at offset ${r} exceeds capacity ${capacity}`,
        )
      }

      const payloadLen = this.readU32(r)
      const kindAndFlags = this.readU32(r + 4)

      if ((kindAndFlags & SAB_FLAG_WRAP_SENTINEL) !== 0) {
        if (wrapped) {
          throw new SabRingCorruptionError('CORRUPT_SENTINEL', 'Duplicate wrap sentinel at offset 0')
        }
        if (payloadLen !== SAB_WRAP_SENTINEL_LEN || kindAndFlags !== SAB_FLAG_WRAP_SENTINEL) {
          throw new SabRingCorruptionError(
            'CORRUPT_SENTINEL',
            `Malformed wrap sentinel (len=0x${payloadLen.toString(16)}, flags=0x${kindAndFlags.toString(16)})`,
          )
        }
        if (w >= r || w === 0) {
          // Refresh w once in case cachedWritePos predated wrap publication.
          w = Atomics.load(this.ctrl, SAB_CTRL_INDEX.WRITE_POS)
          this.cachedWritePos = w
          if (w < 0 || w >= capacity || (w & (SAB_FRAME_ALIGN - 1)) !== 0 || w >= r || w === 0) {
            throw new SabRingCorruptionError(
              'CORRUPT_SENTINEL',
              `Wrap sentinel at offset ${r} inconsistent with WRITE_POS=${w}`,
            )
          }
        }
        r = 0
        wrapped = true
        continue
      }

      if (payloadLen > this.maxPayloadBytes) {
        throw new SabRingCorruptionError(
          'PAYLOAD_EXCEEDS_MAX',
          `Frame payloadLen (${payloadLen}) exceeds maxPayloadBytes (${this.maxPayloadBytes})`,
        )
      }

      const frameSize = alignFrameSize(payloadLen)
      const frameEnd = r + frameSize
      if (frameEnd > capacity) {
        throw new SabRingCorruptionError(
          'FRAME_OUT_OF_BOUNDS',
          `Frame [${r}, ${frameEnd}) exceeds ring capacity ${capacity}`,
        )
      }
      if (r < w && frameEnd > w) {
        throw new SabRingCorruptionError(
          'FRAME_OUT_OF_BOUNDS',
          `Frame [${r}, ${frameEnd}) overruns WRITE_POS (${w})`,
        )
      }

      const seqLo = this.readU32(r + 8)
      const seqHi = this.readU32(r + 12)
      const seq = seqHi * 0x100000000 + seqLo
      const nextReadPos = frameEnd === capacity ? 0 : frameEnd

      return {
        payloadOffset: r + SAB_FRAME_HEADER_BYTES,
        payloadLen,
        kind: kindAndFlags & 0xFFFF,
        flags: (kindAndFlags >>> 16) & SAB_MAX_FLAGS,
        seq,
        nextReadPos,
      }
    }
  }

  private commitRead(nextReadPos: number, payloadLen: number): void {
    this.readPos = nextReadPos
    Atomics.store(this.ctrl, SAB_CTRL_INDEX.READ_POS, nextReadPos)

    if (Atomics.load(this.ctrl, SAB_CTRL_INDEX.PRODUCER_WAITING) !== 0) {
      const nextSig = (this.consumerSignalSeq + 1) | 0
      this.consumerSignalSeq = nextSig
      Atomics.store(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, nextSig)
      Atomics.notify(this.ctrl, SAB_CTRL_INDEX.CONSUMER_SIGNAL, 1)
    }

    this.framesRead += 1
    this.bytesRead += payloadLen
  }

  private readU32(offset: number): number {
    if (IS_LITTLE_ENDIAN) {
      return this.dataU32[offset >>> 2] >>> 0
    }
    return this.dataView.getUint32(offset, true) >>> 0
  }
}

export interface SabRingPair {
  buffer: SharedArrayBuffer
  writer: SabRingWriter
  reader: SabRingReader
}

/**
 * Creates a matched `(SabRingWriter, SabRingReader)` pair backed by a single 64-byte-aligned
 * `SharedArrayBuffer`.
 */
export function createSabRingPair(options?: SabRingOptions): SabRingPair {
  const buffer = allocateSabRingBuffer(options)
  return {
    buffer,
    writer: new SabRingWriter(buffer),
    reader: new SabRingReader(buffer),
  }
}

// ============================================================================
// SabStreamChannel — High-Frequency Binary Stream with Automatic MessagePort Fallback
// ============================================================================

export type SabStreamChannelMode = 'sab' | 'message-port'

export interface SabStreamChannelOptions extends SabRingOptions {
  /** Force MessagePort Transferable fallback even when SharedArrayBuffer is available (for tests/debugging). */
  forceFallback?: boolean
  /** Require `crossOriginIsolated === true` before selecting SAB mode. */
  requireCrossOriginIsolated?: boolean
  /** Maximum queued frames in MessagePort fallback receiver before applying drop/backpressure. Default: 1024. */
  fallbackMaxQueuedFrames?: number
}

export interface SabStreamPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void
  addEventListener?(type: string, listener: (event: MessageEvent) => void): void
  removeEventListener?(type: string, listener: (event: MessageEvent) => void): void
  onmessage?: ((event: MessageEvent) => void) | null
  start?(): void
  close?(): void
}

export interface SabStreamSender {
  readonly mode: SabStreamChannelMode
  readonly isClosed: boolean
  /** Sends a binary frame. Returns `false` on backpressure or closed channel. */
  send(bytes: Uint8Array, kind?: SabFrameKind, flags?: number): boolean
  /** Asynchronously waits until space is available (SAB mode) or resolves immediately in fallback mode. */
  waitForSpace?(byteLength: number, timeoutMs?: number): Promise<SabSpaceOutcome>
  close(error?: boolean): void
  getStats(): SabRingStats
}

export interface SabStreamReceiver extends AsyncIterable<SabRingFrame> {
  readonly mode: SabStreamChannelMode
  readonly isClosed: boolean
  /** Non-blocking poll for the next frame; returns `null` if none ready. */
  tryRead(scratch?: Uint8Array): SabRingFrame | null
  /** Awaits the next frame, resolving to `null` on EOF or timeout. */
  readNext(options?: { scratch?: Uint8Array, timeoutMs?: number }): Promise<SabRingFrame | null>
  close(): void
  getStats(): SabRingStats
}

export interface SabStreamPair {
  mode: SabStreamChannelMode
  buffer?: SharedArrayBuffer
  sender: SabStreamSender
  receiver: SabStreamReceiver
}

interface PortFallbackFrameEnvelope {
  t: 'tuff-sab-frame'
  kind: number
  flags: number
  seq: number
  buf: ArrayBuffer
}

interface PortFallbackEofEnvelope {
  t: 'tuff-sab-eof'
  error?: boolean
}

interface PortNegotiateInitEnvelope {
  t: 'tuff-sab-init'
  buffer: SharedArrayBuffer
}

interface PortNegotiateFallbackEnvelope {
  t: 'tuff-sab-fallback'
  maxPayloadBytes: number
  capacity: number
}

type PortEnvelope
  = | PortFallbackFrameEnvelope
    | PortFallbackEofEnvelope
    | PortNegotiateInitEnvelope
    | PortNegotiateFallbackEnvelope

function isPortEnvelope(value: unknown): value is PortEnvelope {
  if (!value || typeof value !== 'object') {
    return false
  }
  const t = (value as { t?: unknown }).t
  return (
    t === 'tuff-sab-frame'
    || t === 'tuff-sab-eof'
    || t === 'tuff-sab-init'
    || t === 'tuff-sab-fallback'
  )
}

function attachPortMessageListener(
  port: SabStreamPortLike,
  listener: (event: MessageEvent) => void,
): () => void {
  if (typeof port.addEventListener === 'function') {
    port.addEventListener('message', listener)
    port.start?.()
    return () => {
      port.removeEventListener?.('message', listener)
    }
  }
  port.onmessage = listener
  return () => {
    if (port.onmessage === listener) {
      port.onmessage = null
    }
  }
}

function createSabSenderAdapter(writer: SabRingWriter): SabStreamSender {
  return {
    mode: 'sab',
    get isClosed() {
      return writer.isClosed
    },
    send(bytes, kind = SAB_FRAME_KIND.RAW, flags = 0) {
      return writer.tryWrite(bytes, kind, flags)
    },
    waitForSpace(byteLength, timeoutMs) {
      return writer.waitForSpaceAsync(byteLength, timeoutMs)
    },
    close(error = false) {
      writer.close(error)
    },
    getStats() {
      return writer.getStats()
    },
  }
}

function createSabReceiverAdapter(reader: SabRingReader): SabStreamReceiver {
  const receiver: SabStreamReceiver = {
    mode: 'sab',
    get isClosed() {
      return reader.isEof
    },
    tryRead(scratch) {
      return reader.readNext(scratch)
    },
    async readNext(options) {
      const immediate = reader.readNext(options?.scratch)
      if (immediate !== null) {
        return immediate
      }
      const outcome = await reader.waitForDataAsync(options?.timeoutMs)
      if (outcome !== 'data') {
        return null
      }
      return reader.readNext(options?.scratch)
    },
    close() {
      reader.close()
    },
    getStats() {
      return reader.getStats()
    },
    async *[Symbol.asyncIterator](): AsyncIterableIterator<SabRingFrame> {
      while (true) {
        const frame = await receiver.readNext()
        if (frame === null) {
          return
        }
        yield frame
      }
    },
  }
  return receiver
}

function createPortSenderAdapter(
  port: SabStreamPortLike,
  capacity: number,
  maxPayloadBytes: number,
): SabStreamSender {
  let closed = false
  let nextSeq = 1
  let framesSent = 0
  let bytesSent = 0
  let droppedFrames = 0

  return {
    mode: 'message-port',
    get isClosed() {
      return closed
    },
    send(bytes, kind = SAB_FRAME_KIND.RAW, flags = 0) {
      if (closed) {
        droppedFrames += 1
        return false
      }
      const payloadLen = bytes.byteLength
      if (payloadLen > maxPayloadBytes) {
        throw new RangeError(
          `[SabStreamChannel] Frame payload (${payloadLen}B) exceeds maxPayloadBytes (${maxPayloadBytes}B)`,
        )
      }
      if (!Number.isInteger(kind) || kind < 0 || kind > SAB_MAX_KIND) {
        throw new RangeError(`[SabStreamChannel] Frame kind must be in [0, ${SAB_MAX_KIND}]`)
      }
      if (!Number.isInteger(flags) || flags < 0 || flags > SAB_MAX_FLAGS) {
        throw new RangeError(`[SabStreamChannel] Frame flags must be in [0, ${SAB_MAX_FLAGS}]`)
      }

      // Copy into an owned standalone ArrayBuffer so caller views stay safe and transfer is zero-copy across MessagePort.
      const copy = new Uint8Array(payloadLen)
      if (payloadLen > 0) {
        copy.set(bytes)
      }
      const transferableBuf = copy.buffer
      const envelope: PortFallbackFrameEnvelope = {
        t: 'tuff-sab-frame',
        kind,
        flags,
        seq: nextSeq++,
        buf: transferableBuf,
      }

      try {
        if (payloadLen > 0) {
          port.postMessage(envelope, [transferableBuf])
        }
        else {
          port.postMessage(envelope)
        }
        framesSent += 1
        bytesSent += payloadLen
        return true
      }
      catch {
        // Fallback without transfer list (e.g., Electron MessagePortMain).
        try {
          port.postMessage(envelope)
          framesSent += 1
          bytesSent += payloadLen
          return true
        }
        catch {
          droppedFrames += 1
          closed = true
          return false
        }
      }
    },
    async waitForSpace(byteLength: number) {
      if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > maxPayloadBytes) {
        throw new RangeError(
          `[SabStreamChannel] Requested payload (${byteLength}B) must be an integer in [0, ${maxPayloadBytes}]`,
        )
      }
      return closed ? 'closed' : 'ready'
    },
    close(error = false) {
      if (closed) return
      closed = true
      try {
        const eof: PortFallbackEofEnvelope = { t: 'tuff-sab-eof', ...(error ? { error: true } : {}) }
        port.postMessage(eof)
      }
      catch {}
      try {
        port.close?.()
      }
      catch {}
    },
    getStats() {
      return {
        capacity,
        maxPayloadBytes,
        usedBytes: 0,
        freeBytes: capacity,
        framesTransferred: framesSent,
        bytesTransferred: bytesSent,
        droppedFrames,
        closed,
      }
    },
  }
}

function createPortReceiverAdapter(
  port: SabStreamPortLike,
  capacity: number,
  maxPayloadBytes: number,
  maxQueuedFrames = 1024,
): SabStreamReceiver {
  const queue: SabRingFrame[] = []
  let queueHead = 0
  let queuedBytes = 0
  let remoteClosed = false
  let localClosed = false
  let framesRead = 0
  let bytesRead = 0
  let droppedFrames = 0

  let waiter: {
    resolve: (frame: SabRingFrame | null) => void
    scratch?: Uint8Array
    timer?: ReturnType<typeof setTimeout>
  } | null = null

  const applyScratch = (frame: SabRingFrame, scratch?: Uint8Array): SabRingFrame => {
    if (!scratch || frame.byteLength === 0) {
      return frame
    }
    if (scratch.byteLength >= frame.byteLength) {
      scratch.set(frame.payload, 0)
      return {
        ...frame,
        payload: scratch.subarray(0, frame.byteLength),
      }
    }
    return frame
  }

  const popQueued = (scratch?: Uint8Array): SabRingFrame | null => {
    if (queueHead >= queue.length) {
      return null
    }
    const frame = queue[queueHead++]
    queuedBytes -= frame.byteLength
    if (queueHead > 64 && queueHead * 2 >= queue.length) {
      queue.splice(0, queueHead)
      queueHead = 0
    }
    else if (queueHead === queue.length) {
      queue.length = 0
      queueHead = 0
    }
    framesRead += 1
    bytesRead += frame.byteLength
    return applyScratch(frame, scratch)
  }

  const resolveWaiter = (frame: SabRingFrame | null) => {
    const active = waiter
    if (!active) return
    waiter = null
    if (active.timer !== undefined) {
      clearTimeout(active.timer)
    }
    active.resolve(frame ? applyScratch(frame, active.scratch) : null)
  }

  const detach = attachPortMessageListener(port, (event: MessageEvent) => {
    if (localClosed) return
    const data = event?.data
    if (!isPortEnvelope(data)) return

    if (data.t === 'tuff-sab-eof') {
      remoteClosed = true
      if (queueHead >= queue.length) {
        resolveWaiter(null)
      }
      return
    }

    if (data.t === 'tuff-sab-frame') {
      if (
        !(data.buf instanceof ArrayBuffer)
        || typeof data.kind !== 'number'
        || !Number.isInteger(data.kind)
        || data.kind < 0
        || data.kind > SAB_MAX_KIND
        || typeof data.flags !== 'number'
        || !Number.isInteger(data.flags)
        || data.flags < 0
        || data.flags > SAB_MAX_FLAGS
        || typeof data.seq !== 'number'
        || !Number.isInteger(data.seq)
        || data.seq < 0
      ) {
        droppedFrames += 1
        return
      }
      const payload = new Uint8Array(data.buf)
      if (payload.byteLength > maxPayloadBytes) {
        droppedFrames += 1
        return
      }
      const frame: SabRingFrame = {
        payload,
        byteLength: payload.byteLength,
        kind: data.kind,
        flags: data.flags,
        seq: data.seq,
      }
      if (waiter) {
        framesRead += 1
        bytesRead += frame.byteLength
        resolveWaiter(frame)
        return
      }
      const pendingCount = queue.length - queueHead
      if (pendingCount >= maxQueuedFrames) {
        droppedFrames += 1
        return
      }
      queue.push(frame)
      queuedBytes += frame.byteLength
    }
  })

  const receiver: SabStreamReceiver = {
    mode: 'message-port',
    get isClosed() {
      return localClosed || (remoteClosed && queueHead >= queue.length)
    },
    tryRead(scratch) {
      if (localClosed) return null
      return popQueued(scratch)
    },
    readNext(options) {
      if (localClosed) {
        return Promise.resolve(null)
      }
      const immediate = popQueued(options?.scratch)
      if (immediate !== null) {
        return Promise.resolve(immediate)
      }
      if (remoteClosed) {
        return Promise.resolve(null)
      }
      if (options?.timeoutMs !== undefined && options.timeoutMs <= 0) {
        return Promise.resolve(null)
      }
      return new Promise<SabRingFrame | null>((resolve) => {
        const entry: NonNullable<typeof waiter> = {
          resolve,
          scratch: options?.scratch,
        }
        if (typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)) {
          entry.timer = setTimeout(() => {
            if (waiter === entry) {
              waiter = null
              resolve(null)
            }
          }, Math.max(0, options.timeoutMs))
        }
        waiter = entry
      })
    },
    close() {
      if (localClosed) return
      localClosed = true
      detach()
      resolveWaiter(null)
      queue.length = 0
      queueHead = 0
      queuedBytes = 0
      try {
        port.close?.()
      }
      catch {}
    },
    getStats() {
      return {
        capacity,
        maxPayloadBytes,
        usedBytes: queuedBytes,
        freeBytes: Math.max(0, capacity - queuedBytes),
        framesTransferred: framesRead,
        bytesTransferred: bytesRead,
        droppedFrames,
        closed: receiver.isClosed,
      }
    },
    async *[Symbol.asyncIterator](): AsyncIterableIterator<SabRingFrame> {
      while (true) {
        const frame = await receiver.readNext()
        if (frame === null) {
          return
        }
        yield frame
      }
    },
  }

  return receiver
}

/**
 * High-frequency binary stream helper (PCM audio, raw BGRA screenshot/OCR frames, bulk progress).
 *
 * Uses the lock-free `SharedArrayBuffer` SPSC ring buffer when available and automatically
 * degrades to zero-copy `MessagePort` `Transferable` `ArrayBuffer` frames when
 * `SharedArrayBuffer` is unavailable or rejected by cross-process `postMessage`.
 */
export const SabStreamChannel = {
  /**
   * Creates an in-realm or cross-thread binary stream pair.
   * Automatically falls back to `MessageChannel` Transferables when SAB is unavailable.
   */
  createPair(options: SabStreamChannelOptions = {}): SabStreamPair {
    const { capacity, maxPayloadBytes } = resolveValidatedRingGeometry(options)

    if (
      options.forceFallback !== true
      && isSabAvailable({ requireCrossOriginIsolated: options.requireCrossOriginIsolated })
    ) {
      const pair = createSabRingPair({ capacity, maxPayloadBytes })
      return {
        mode: 'sab',
        buffer: pair.buffer,
        sender: createSabSenderAdapter(pair.writer),
        receiver: createSabReceiverAdapter(pair.reader),
      }
    }

    if (typeof MessageChannel !== 'function') {
      throw new Error('[SabStreamChannel] Neither SharedArrayBuffer nor MessageChannel is available')
    }
    const channel = new MessageChannel()
    return {
      mode: 'message-port',
      sender: createPortSenderAdapter(channel.port1, capacity, maxPayloadBytes),
      receiver: createPortReceiverAdapter(
        channel.port2,
        capacity,
        maxPayloadBytes,
        options.fallbackMaxQueuedFrames,
      ),
    }
  },

  /** Attaches a `SabStreamSender` to an already-allocated `SharedArrayBuffer` ring. */
  attachWriter(buffer: SharedArrayBuffer): SabStreamSender {
    return createSabSenderAdapter(new SabRingWriter(buffer))
  },

  /** Attaches a `SabStreamReceiver` to an already-allocated `SharedArrayBuffer` ring. */
  attachReader(buffer: SharedArrayBuffer): SabStreamReceiver {
    return createSabReceiverAdapter(new SabRingReader(buffer))
  },

  /** Wraps an existing `MessagePort` as a transferable fallback sender. */
  fromPortSender(
    port: SabStreamPortLike,
    options: Pick<SabRingOptions, 'capacity' | 'maxPayloadBytes'> = {},
  ): SabStreamSender {
    const { capacity, maxPayloadBytes } = resolveValidatedRingGeometry(options)
    return createPortSenderAdapter(port, capacity, maxPayloadBytes)
  },

  /** Wraps an existing `MessagePort` as a transferable fallback receiver. */
  fromPortReceiver(
    port: SabStreamPortLike,
    options: Pick<SabStreamChannelOptions, 'capacity' | 'maxPayloadBytes' | 'fallbackMaxQueuedFrames'> = {},
  ): SabStreamReceiver {
    const { capacity, maxPayloadBytes } = resolveValidatedRingGeometry(options)
    return createPortReceiverAdapter(port, capacity, maxPayloadBytes, options.fallbackMaxQueuedFrames)
  },

  /**
   * Negotiates a `SharedArrayBuffer` ring over an existing `MessagePort`.
   *
   * Attempts to transfer `{ t: 'tuff-sab-init', buffer }` across `port`. If `SharedArrayBuffer`
   * is unavailable or `port.postMessage` throws (e.g. `DataCloneError` across non-COI processes),
   * transparently sends `{ t: 'tuff-sab-fallback' }` and returns a Transferable `MessagePort` sender.
   */
  negotiateOverPort(
    port: SabStreamPortLike,
    options: SabStreamChannelOptions = {},
  ): { mode: SabStreamChannelMode, sender: SabStreamSender, buffer?: SharedArrayBuffer } {
    const { capacity, maxPayloadBytes } = resolveValidatedRingGeometry(options)

    if (
      options.forceFallback !== true
      && isSabAvailable({ requireCrossOriginIsolated: options.requireCrossOriginIsolated })
    ) {
      const buffer = allocateSabRingBuffer({ capacity, maxPayloadBytes })
      try {
        const initMsg: PortNegotiateInitEnvelope = { t: 'tuff-sab-init', buffer }
        port.postMessage(initMsg)
        return {
          mode: 'sab',
          buffer,
          sender: createSabSenderAdapter(new SabRingWriter(buffer)),
        }
      }
      catch {
        // Cross-process postMessage rejected SharedArrayBuffer (e.g. DataCloneError): degrade gracefully.
      }
    }

    const fallbackMsg: PortNegotiateFallbackEnvelope = {
      t: 'tuff-sab-fallback',
      capacity,
      maxPayloadBytes,
    }
    port.postMessage(fallbackMsg)
    return {
      mode: 'message-port',
      sender: createPortSenderAdapter(port, capacity, maxPayloadBytes),
    }
  },

  /**
   * Receiver half of `negotiateOverPort`: awaits the init envelope and returns either a
   * lock-free `SharedArrayBuffer` receiver or a Transferable `MessagePort` receiver.
   */
  acceptOverPort(
    port: SabStreamPortLike,
    options: { timeoutMs?: number, fallbackMaxQueuedFrames?: number } = {},
  ): Promise<SabStreamReceiver> {
    const timeoutMs = options.timeoutMs ?? 5000
    return new Promise<SabStreamReceiver>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        detach()
        reject(new Error(`[SabStreamChannel] Timed out awaiting SAB negotiation after ${timeoutMs}ms`))
      }, Math.max(1, timeoutMs))

      const detach = attachPortMessageListener(port, (event: MessageEvent) => {
        if (settled) return
        const data = event?.data
        if (!isPortEnvelope(data)) return

        if (data.t === 'tuff-sab-init') {
          settled = true
          clearTimeout(timer)
          detach()
          try {
            resolve(createSabReceiverAdapter(new SabRingReader(data.buffer)))
          }
          catch (err) {
            reject(err)
          }
          return
        }

        if (data.t === 'tuff-sab-fallback') {
          settled = true
          clearTimeout(timer)
          detach()
          const cap = data.capacity
          const maxPayload = data.maxPayloadBytes
          const maxAllowedPayload
            = typeof cap === 'number' && Number.isInteger(cap)
              ? (cap >>> 1) - SAB_FRAME_HEADER_BYTES
              : -1
          if (
            typeof cap !== 'number'
            || !Number.isInteger(cap)
            || cap < SAB_MIN_CAPACITY
            || cap > SAB_MAX_CAPACITY
            || (cap & (SAB_CACHE_LINE_BYTES - 1)) !== 0
            || typeof maxPayload !== 'number'
            || !Number.isInteger(maxPayload)
            || maxPayload < 0
            || maxPayload > maxAllowedPayload
          ) {
            reject(
              new SabRingCorruptionError(
                'INVALID_HEADER',
                `Corrupt fallback geometry (capacity=${String(cap)}, maxPayloadBytes=${String(maxPayload)})`,
              ),
            )
            return
          }
          resolve(
            createPortReceiverAdapter(
              port,
              cap,
              maxPayload,
              options.fallbackMaxQueuedFrames,
            ),
          )
        }
      })
    })
  },
}
