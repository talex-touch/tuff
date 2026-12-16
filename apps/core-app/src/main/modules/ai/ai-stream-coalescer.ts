export type AiStreamDeltaKind = 'text_delta' | 'thinking_delta'

export interface AiStreamFrameCoalescerOptions {
  /** Frame flush window in milliseconds (16-33 ms targets ~30-60 fps UI streaming). */
  intervalMs?: number
  /** Ring buffer slot capacity before automatic compaction. */
  ringCapacity?: number
  /** Force immediate flush once buffered characters reach this ceiling. */
  maxBufferedChars?: number
  /** Clock provider for deterministic testing. */
  now?: () => number
}

const DEFAULT_INTERVAL_MS = 20
const DEFAULT_RING_CAPACITY = 64
const DEFAULT_MAX_BUFFERED_CHARS = 16 * 1024

/**
 * 16-33 ms frame-coalescing ring buffer for live AI text/thinking deltas.
 *
 * Guarantees:
 * - Zero latency delay on the first delta (and any delta arriving after a quiet window >= intervalMs).
 * - High-frequency token bursts coalesce into bounded frame batches without unbounded array growth.
 * - Immediate flush on delta kind switches (`thinking_delta` <-> `text_delta`), tool calls,
 *   provider metadata updates, and stream completion.
 */
export class AiStreamFrameCoalescer {
  private readonly intervalMs: number
  private readonly ringCapacity: number
  private readonly maxBufferedChars: number
  private readonly now: () => number
  private readonly ring: Array<string | undefined>
  private head = 0
  private count = 0
  private bufferedChars = 0
  private activeKind: AiStreamDeltaKind | null = null
  private lastFlushAt = Number.NEGATIVE_INFINITY
  private timer: NodeJS.Timeout | undefined
  private disposed = false

  constructor(
    private readonly emitFrame: (kind: AiStreamDeltaKind, delta: string) => void,
    options: AiStreamFrameCoalescerOptions = {}
  ) {
    this.intervalMs = Math.max(1, Math.floor(options.intervalMs ?? DEFAULT_INTERVAL_MS))
    this.ringCapacity = Math.max(4, Math.floor(options.ringCapacity ?? DEFAULT_RING_CAPACITY))
    this.maxBufferedChars = Math.max(
      256,
      Math.floor(options.maxBufferedChars ?? DEFAULT_MAX_BUFFERED_CHARS)
    )
    this.now = options.now ?? (() => Date.now())
    this.ring = new Array<string | undefined>(this.ringCapacity)
  }

  push(kind: AiStreamDeltaKind, delta: string): void {
    if (this.disposed || !delta) return

    // Kind transitions are ordering boundaries: flush prior kind synchronously first.
    if (this.activeKind !== null && this.activeKind !== kind) {
      this.flush()
    }

    const currentNow = this.now()
    // Zero-latency first token (or idle resumption): emit directly when no batch is pending.
    if (this.count === 0 && currentNow - this.lastFlushAt >= this.intervalMs) {
      this.lastFlushAt = currentNow
      this.emitFrame(kind, delta)
      return
    }

    this.activeKind = kind
    this.appendToRing(delta)

    if (this.bufferedChars >= this.maxBufferedChars) {
      this.flush()
      return
    }

    this.ensureFlushTimer(currentNow)
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.disposed || this.count === 0 || this.activeKind === null) {
      this.clearRing()
      return
    }

    const kind = this.activeKind
    const coalesced = this.drainRing()
    this.lastFlushAt = this.now()
    if (coalesced) {
      this.emitFrame(kind, coalesced)
    }
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.disposed = true
    this.clearRing()
  }

  private appendToRing(chunk: string): void {
    if (this.count === this.ringCapacity) {
      // Compact existing ring entries into slot 0 so ring memory stays strictly O(ringCapacity).
      const merged = this.drainRingText()
      this.ring[0] = merged
      this.head = 0
      this.count = 1
      this.bufferedChars = merged.length
    }
    const tail = (this.head + this.count) % this.ringCapacity
    this.ring[tail] = chunk
    this.count += 1
    this.bufferedChars += chunk.length
  }

  private drainRingText(): string {
    if (this.count === 0) return ''
    if (this.count === 1) {
      const single = this.ring[this.head] ?? ''
      this.ring[this.head] = undefined
      this.head = 0
      this.count = 0
      this.bufferedChars = 0
      return single
    }
    const parts: string[] = new Array<string>(this.count)
    for (let index = 0; index < this.count; index += 1) {
      const slot = (this.head + index) % this.ringCapacity
      parts[index] = this.ring[slot] ?? ''
      this.ring[slot] = undefined
    }
    this.head = 0
    this.count = 0
    this.bufferedChars = 0
    return parts.join('')
  }

  private drainRing(): string {
    const text = this.drainRingText()
    this.activeKind = null
    return text
  }

  private clearRing(): void {
    for (let index = 0; index < this.count; index += 1) {
      const slot = (this.head + index) % this.ringCapacity
      this.ring[slot] = undefined
    }
    this.head = 0
    this.count = 0
    this.bufferedChars = 0
    this.activeKind = null
  }

  private ensureFlushTimer(currentNow: number): void {
    if (this.timer) return
    const elapsed = currentNow - this.lastFlushAt
    const delayMs = Math.max(1, Math.min(this.intervalMs, this.intervalMs - Math.max(0, elapsed)))
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, delayMs)
    this.timer.unref?.()
  }
}
