import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  allocateSabRingBuffer,
  createSabRingPair,
  isSabAvailable,
  SAB_CACHE_LINE_BYTES,
  SAB_CTRL_INDEX,
  SAB_FLAG_WRAP_SENTINEL,
  SAB_FRAME_ALIGN,
  SAB_FRAME_HEADER_BYTES,
  SAB_FRAME_KIND,
  SAB_RING_HEADER_BYTES,
  SAB_RING_MAGIC,
  SAB_RING_VERSION,
  SAB_WRAP_SENTINEL_LEN,
  SabRingCorruptionError,
  SabRingReader,
  SabRingWriter,
  SabStreamChannel,
  type SabStreamPortLike,
} from '../../transport/sdk/sab-ring'

function fillPattern(buf: Uint8Array, seed: number): Uint8Array {
  for (let i = 0; i < buf.length; i += 1) {
    buf[i] = (seed * 31 + i * 17 + 7) & 0xFF
  }
  return buf
}

function assertPattern(buf: Uint8Array, seed: number, expectedLen: number): void {
  expect(buf.byteLength).toBe(expectedLen)
  for (let i = 0; i < expectedLen; i += 1) {
    const expected = (seed * 31 + i * 17 + 7) & 0xFF
    if (buf[i] !== expected) {
      throw new Error(`Byte mismatch at index ${i} for seed ${seed}: got ${buf[i]}, expected ${expected}`)
    }
  }
}

describe('Lock-Free SharedArrayBuffer SPSC Binary Ring Buffer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('enforces 64-byte cache-line-aligned layout and exact binary frame header format', () => {
    const pair = createSabRingPair({ capacity: 4096 })
    const ctrl = new Int32Array(pair.buffer, 0, SAB_RING_HEADER_BYTES >>> 2)

    // Cache-line alignment guarantees (producer @ 64B, consumer @ 128B, data @ 256B)
    expect(SAB_RING_HEADER_BYTES).toBe(256)
    expect(SAB_RING_HEADER_BYTES % SAB_CACHE_LINE_BYTES).toBe(0)
    expect(SAB_CTRL_INDEX.WRITE_POS * 4).toBe(64)
    expect(SAB_CTRL_INDEX.READ_POS * 4).toBe(128)
    expect(ctrl[SAB_CTRL_INDEX.MAGIC]).toBe(SAB_RING_MAGIC)
    expect(ctrl[SAB_CTRL_INDEX.VERSION]).toBe(SAB_RING_VERSION)
    expect(ctrl[SAB_CTRL_INDEX.DATA_OFFSET]).toBe(256)
    expect(ctrl[SAB_CTRL_INDEX.CAPACITY]).toBe(4096)
    expect(ctrl[SAB_CTRL_INDEX.MAX_PAYLOAD]).toBe(4096 / 2 - SAB_FRAME_HEADER_BYTES)

    // Verify exact frame layout: [u32 payloadLen][u32 kindAndFlags][u64 seq][payload bytes]
    const payload = new Uint8Array([0xDE, 0xAD, 0xBE, 0xEF, 0x42])
    expect(pair.writer.tryWrite(payload, SAB_FRAME_KIND.BGRA_FRAME, 0x1234)).toBe(true)

    const view = new DataView(pair.buffer, SAB_RING_HEADER_BYTES, 64)
    expect(view.getUint32(0, true)).toBe(5)
    expect(view.getUint32(4, true)).toBe(((0x1234 << 16) | SAB_FRAME_KIND.BGRA_FRAME) >>> 0)
    expect(view.getBigUint64(8, true)).toBe(1n)
    expect(Array.from(new Uint8Array(pair.buffer, SAB_RING_HEADER_BYTES + 16, 5))).toEqual([
      0xDE,
      0xAD,
      0xBE,
      0xEF,
      0x42,
    ])
    // Cursor advanced to 16-byte aligned boundary: align16(16 + 5) = 32
    expect(Atomics.load(ctrl, SAB_CTRL_INDEX.WRITE_POS)).toBe(32)
  })

  it('round-trips variable-sized frames (0B to maxPayloadBytes), scratch zero-alloc, and readNextZeroCopy', () => {
    const pair = createSabRingPair({ capacity: 4096 })
    const sizes = [0, 1, 7, 15, 16, 17, 63, 64, 255, 1024, pair.writer.maxPayloadBytes]
    const scratch = new Uint8Array(pair.writer.maxPayloadBytes)

    for (let i = 0; i < sizes.length; i += 1) {
      const size = sizes[i]
      const src = fillPattern(new Uint8Array(size), i + 1)
      const kind = (i * 137) & 0xFFFF
      const flags = (i * 53) & 0x7FFF

      expect(pair.writer.tryWrite(src, kind, flags)).toBe(true)

      const frame = pair.reader.readNext(scratch)
      expect(frame).not.toBeNull()
      expect(frame!.byteLength).toBe(size)
      expect(frame!.kind).toBe(kind)
      expect(frame!.flags).toBe(flags)
      expect(frame!.seq).toBe(i + 1)
      // Zero-allocation scratch reuse verified!
      expect(frame!.payload.buffer).toBe(scratch.buffer)
      assertPattern(frame!.payload, i + 1, size)
    }

    // Small scratch gracefully allocates an exact buffer instead of truncating
    const smallScratch = new Uint8Array(4)
    const medium = fillPattern(new Uint8Array(100), 999)
    expect(pair.writer.tryWrite(medium, SAB_FRAME_KIND.PCM_AUDIO, 7)).toBe(true)
    const fallbackAlloc = pair.reader.readNext(smallScratch)
    expect(fallbackAlloc).not.toBeNull()
    expect(fallbackAlloc!.payload.buffer).not.toBe(smallScratch.buffer)
    assertPattern(fallbackAlloc!.payload, 999, 100)

    // Zero-copy direct SAB view visitor
    const zcSrc = fillPattern(new Uint8Array(77), 1234)
    expect(pair.writer.tryWrite(zcSrc, SAB_FRAME_KIND.OCR_FRAME, 99)).toBe(true)
    let visited = false
    const consumed = pair.reader.readNextZeroCopy((view, kind, flags, seq) => {
      visited = true
      expect(view.buffer).toBe(pair.buffer)
      expect(kind).toBe(SAB_FRAME_KIND.OCR_FRAME)
      expect(flags).toBe(99)
      expect(seq).toBe(sizes.length + 2)
      assertPattern(view, 1234, 77)
    })
    expect(consumed).toBe(true)
    expect(visited).toBe(true)
    expect(pair.reader.readNext()).toBeNull()
  })

  it('handles exact tail boundary, sentinel wrap-around, full backpressure, and maxPayloadBytes at every cursor offset', () => {
    const capacity = 1024
    const pair = createSabRingPair({ capacity })
    const ctrl = new Int32Array(pair.buffer, 0, SAB_RING_HEADER_BYTES >>> 2)

    // 1. Advance cursor to 960 (64 bytes remaining at tail)
    const chunk = fillPattern(new Uint8Array(304), 1) // frameSize = 16 + 304 = 320
    expect(pair.writer.tryWrite(chunk, 1)).toBe(true) // W=320
    expect(pair.writer.tryWrite(chunk, 2)).toBe(true) // W=640
    expect(pair.writer.tryWrite(chunk, 3)).toBe(true) // W=960
    expect(Atomics.load(ctrl, SAB_CTRL_INDEX.WRITE_POS)).toBe(960)

    // Ring cannot fit 320B at tail (64B left) and R=0 so cannot wrap yet -> backpressure!
    expect(pair.writer.tryWrite(chunk, 4)).toBe(false)
    expect(pair.writer.getStats().droppedFrames).toBe(1)

    // Drain 1 frame (R=320): still R (320) <= frameSize (320) so cannot wrap without colliding R==W
    const f1 = pair.reader.readNext()
    expect(f1?.kind).toBe(1)
    expect(pair.writer.tryWrite(chunk, 4)).toBe(false)

    // Drain 2nd frame (R=640): now R (640) > frameSize (320) -> sentinel placed at 960, frame written at 0!
    const f2 = pair.reader.readNext()
    expect(f2?.kind).toBe(2)
    expect(pair.writer.tryWrite(fillPattern(new Uint8Array(304), 4), 4)).toBe(true)
    expect(Atomics.load(ctrl, SAB_CTRL_INDEX.WRITE_POS)).toBe(320)

    // Inspect raw sentinel bytes at offset 960
    const sentinelView = new DataView(pair.buffer, SAB_RING_HEADER_BYTES + 960, 16)
    expect(sentinelView.getUint32(0, true)).toBe(SAB_WRAP_SENTINEL_LEN)
    expect(sentinelView.getUint32(4, true)).toBe(SAB_FLAG_WRAP_SENTINEL)

    // Reader drains frame 3 (at 640..960), then transparently skips sentinel at 960 and reads frame 4 at 0..320
    const f3 = pair.reader.readNext()
    expect(f3?.kind).toBe(3)
    const f4 = pair.reader.readNext()
    expect(f4?.kind).toBe(4)
    assertPattern(f4!.payload, 4, 304)
    expect(pair.reader.readNext()).toBeNull()

    // 2. Exact end boundary (w + frameSize === capacity -> wraps to 0 without sentinel!)
    const step = fillPattern(new Uint8Array(336), 6) // frameSize = 352; 320 + 352 = 672, + 352 = 1024!
    expect(pair.writer.tryWrite(step, 6)).toBe(true) // W=672
    expect(pair.writer.tryWrite(step, 7)).toBe(true) // W=1024 -> 0 (exact wrap, no sentinel!)
    expect(Atomics.load(ctrl, SAB_CTRL_INDEX.WRITE_POS)).toBe(0)
    expect(pair.reader.readNext()?.kind).toBe(6)
    expect(pair.reader.readNext()?.kind).toBe(7)
    expect(Atomics.load(ctrl, SAB_CTRL_INDEX.READ_POS)).toBe(0)

    // 3. Mathematical invariant: maxPayloadBytes ALWAYS fits when empty at EVERY 16-byte cursor offset!
    const maxBuf = fillPattern(new Uint8Array(pair.writer.maxPayloadBytes), 42)
    const scratch = new Uint8Array(pair.writer.maxPayloadBytes)
    const nudge = new Uint8Array(0) // advances by 16B each time
    for (let pos = 0; pos < capacity; pos += SAB_FRAME_ALIGN) {
      expect(pair.writer.tryWrite(maxBuf, 100)).toBe(true)
      const got = pair.reader.readNext(scratch)
      expect(got?.byteLength).toBe(maxBuf.byteLength)
      assertPattern(got!.payload, 42, maxBuf.byteLength)
      // Advance cursor by 16 bytes
      expect(pair.writer.tryWrite(nudge, 101)).toBe(true)
      expect(pair.reader.readNext(scratch)?.byteLength).toBe(0)
    }
  })

  it('drains trailing frames before EOF and wakes waiters cleanly via Atomics.waitAsync', async () => {
    const pair = createSabRingPair({ capacity: 2048 })

    // 1. Write 3 frames then close -> reader must drain all 3 before isEof becomes true
    for (let i = 1; i <= 3; i += 1) {
      expect(pair.writer.tryWrite(new Uint8Array([i, i + 1]), i)).toBe(true)
    }
    pair.writer.close()
    expect(pair.writer.tryWrite(new Uint8Array([99]), 99)).toBe(false)
    expect(pair.reader.isProducerClosed).toBe(true)
    expect(pair.reader.isEof).toBe(false)
    expect(await pair.reader.waitForDataAsync(100)).toBe('data')

    const drained: number[] = []
    while (true) {
      const f = pair.reader.readNext()
      if (!f) break
      drained.push(f.kind)
    }
    expect(drained).toEqual([1, 2, 3])
    expect(pair.reader.isEof).toBe(true)
    expect(await pair.reader.waitForDataAsync(100)).toBe('closed')

    // 2. Async wakeup on data arrival, timeout, and close
    const pair2 = createSabRingPair({ capacity: 2048 })
    expect(await pair2.reader.waitForDataAsync(10)).toBe('timeout')

    const dataWake = pair2.reader.waitForDataAsync(2000)
    setTimeout(() => {
      pair2.writer.tryWrite(new Uint8Array([7, 8, 9]), SAB_FRAME_KIND.BULK_PROGRESS)
    }, 10)
    expect(await dataWake).toBe('data')
    expect(Array.from(pair2.reader.readNext()!.payload)).toEqual([7, 8, 9])

    const closeWake = pair2.reader.waitForDataAsync(2000)
    setTimeout(() => {
      pair2.writer.close(true)
    }, 10)
    expect(await closeWake).toBe('closed')
    expect(pair2.reader.isProducerErrored).toBe(true)

    // 3. Producer waitForSpaceAsync wakes when consumer frees space
    const pair3 = createSabRingPair({ capacity: 1024 })
    const big = new Uint8Array(400)
    expect(pair3.writer.tryWrite(big, 1)).toBe(true)
    expect(pair3.writer.tryWrite(big, 2)).toBe(true)
    expect(pair3.writer.tryWrite(big, 3)).toBe(false) // full!

    const spaceWake = pair3.writer.waitForSpaceAsync(400, 2000)
    setTimeout(() => {
      pair3.reader.readNext()
      pair3.reader.readNext()
    }, 10)
    expect(await spaceWake).toBe('ready')
    expect(pair3.writer.tryWrite(big, 3)).toBe(true)
  })

  it('fails closed on invalid arguments, bad headers, and runtime memory corruption', () => {
    // Constructor / allocation bounds
    expect(() => allocateSabRingBuffer({ capacity: 128 })).toThrow(RangeError)
    expect(() => allocateSabRingBuffer({ capacity: 1024, maxPayloadBytes: 900 })).toThrow(RangeError)

    expect(() => new SabRingReader({} as SharedArrayBuffer)).toThrow(SabRingCorruptionError)
    expect(() => new SabRingReader(new SharedArrayBuffer(128))).toThrow(SabRingCorruptionError)

    const badMagic = allocateSabRingBuffer({ capacity: 1024 })
    new Int32Array(badMagic)[SAB_CTRL_INDEX.MAGIC] = 0x12345678
    expect(() => new SabRingReader(badMagic)).toThrow(/INVALID_MAGIC/)

    const badVersion = allocateSabRingBuffer({ capacity: 1024 })
    new Int32Array(badVersion)[SAB_CTRL_INDEX.VERSION] = 99
    expect(() => new SabRingReader(badVersion)).toThrow(/UNSUPPORTED_VERSION/)

    // Oversized / invalid writer args
    const pair = createSabRingPair({ capacity: 1024 })
    expect(() => pair.writer.tryWrite(new Uint8Array(pair.writer.maxPayloadBytes + 1))).toThrow(RangeError)
    expect(() => pair.writer.tryWrite(new Uint8Array(4), -1)).toThrow(RangeError)
    expect(() => pair.writer.tryWrite(new Uint8Array(4), 0x10000)).toThrow(RangeError)
    expect(() => pair.writer.tryWrite(new Uint8Array(4), 0, 0x8000)).toThrow(RangeError)

    // Corrupt payloadLen > maxPayloadBytes
    expect(pair.writer.tryWrite(new Uint8Array(16), 1)).toBe(true)
    const dataView = new DataView(pair.buffer, SAB_RING_HEADER_BYTES, 1024)
    dataView.setUint32(0, pair.reader.maxPayloadBytes + 100, true)
    expect(() => pair.reader.readNext()).toThrow(/PAYLOAD_EXCEEDS_MAX/)

    // Corrupt payloadLen overrunning WRITE_POS
    const pair2 = createSabRingPair({ capacity: 1024 })
    expect(pair2.writer.tryWrite(new Uint8Array(16), 1)).toBe(true) // W=32
    new DataView(pair2.buffer, SAB_RING_HEADER_BYTES, 1024).setUint32(0, 128, true) // needs 144B > W(32)
    expect(() => pair2.reader.readNext()).toThrow(/FRAME_OUT_OF_BOUNDS/)

    // Corrupt unaligned WRITE_POS
    const pair3 = createSabRingPair({ capacity: 1024 })
    Atomics.store(new Int32Array(pair3.buffer), SAB_CTRL_INDEX.WRITE_POS, 13)
    expect(() => pair3.reader.readNext()).toThrow(/CORRUPT_CURSOR/)

    // Corrupt wrap sentinel (wrong len)
    const pair4 = createSabRingPair({ capacity: 1024 })
    expect(pair4.writer.tryWrite(new Uint8Array(16), 1)).toBe(true)
    const dv4 = new DataView(pair4.buffer, SAB_RING_HEADER_BYTES, 1024)
    dv4.setUint32(0, 12345, true)
    dv4.setUint32(4, SAB_FLAG_WRAP_SENTINEL, true)
    expect(() => pair4.reader.readNext()).toThrow(/CORRUPT_SENTINEL/)

    // Corrupt wrap sentinel with W >= R (inconsistent)
    const pair5 = createSabRingPair({ capacity: 1024 })
    expect(pair5.writer.tryWrite(new Uint8Array(16), 1)).toBe(true)
    const dv5 = new DataView(pair5.buffer, SAB_RING_HEADER_BYTES, 1024)
    dv5.setUint32(0, SAB_WRAP_SENTINEL_LEN, true)
    dv5.setUint32(4, SAB_FLAG_WRAP_SENTINEL, true)
    expect(() => pair5.reader.readNext()).toThrow(/CORRUPT_SENTINEL/)

    // Direct SabRingWriter attach + fail-closed CORRUPT_CURSOR on bad READ_POS
    const rawBuf = allocateSabRingBuffer({ capacity: 1024 })
    const directWriter = new SabRingWriter(rawBuf)
    const big = new Uint8Array(400)
    expect(directWriter.tryWrite(big, 1)).toBe(true)
    expect(directWriter.tryWrite(big, 2)).toBe(true)
    // Next write refreshes READ_POS from SAB; corrupting READ_POS to unaligned 7 must fail closed!
    Atomics.store(new Int32Array(rawBuf), SAB_CTRL_INDEX.READ_POS, 7)
    expect(() => directWriter.tryWrite(big, 3)).toThrow(/CORRUPT_CURSOR/)

    // Reader hasData() also fails closed on corrupt WRITE_POS
    const pair6 = createSabRingPair({ capacity: 1024 })
    Atomics.store(new Int32Array(pair6.buffer), SAB_CTRL_INDEX.WRITE_POS, 2048)
    expect(() => pair6.reader.hasData()).toThrow(/CORRUPT_CURSOR/)
  })

  it('enforces fail-closed bounds in waitForSpaceAsync, hasSpaceForFrame, and SabStreamChannel fallback geometry', async () => {
    // 1. Regression: hasSpaceForFrame must validate READ_POS before caching it (never poison cachedReadPos)
    const pair = createSabRingPair({ capacity: 1024 })
    const chunk = new Uint8Array(304) // frameSize = 320
    expect(pair.writer.tryWrite(chunk, 1)).toBe(true) // W=320
    expect(pair.writer.tryWrite(chunk, 2)).toBe(true) // W=640
    expect(pair.writer.tryWrite(chunk, 3)).toBe(true) // W=960
    Atomics.store(new Int32Array(pair.buffer), SAB_CTRL_INDEX.READ_POS, 2048) // >= capacity
    await expect(pair.writer.waitForSpaceAsync(304, 10)).rejects.toThrow(/CORRUPT_CURSOR/)
    // Subsequent tryWrite must STILL fail closed (cachedReadPos was never poisoned to 2048)
    expect(() => pair.writer.tryWrite(new Uint8Array(48), 4)).toThrow(/CORRUPT_CURSOR/)

    // 2. Regression: waitForSpaceAsync rejects NaN, negative, non-integer, and oversized byteLength
    const pair2 = createSabRingPair({ capacity: 1024 })
    for (const badLen of [Number.NaN, -1, -100, 1.5, Number.POSITIVE_INFINITY, pair2.writer.maxPayloadBytes + 1]) {
      await expect(pair2.writer.waitForSpaceAsync(badLen, 10)).rejects.toThrow(RangeError)
    }
    const fallbackPair = SabStreamChannel.createPair({ capacity: 1024, forceFallback: true })
    await expect(fallbackPair.sender.waitForSpace!(Number.NaN, 10)).rejects.toThrow(RangeError)
    await expect(fallbackPair.sender.waitForSpace!(-10, 10)).rejects.toThrow(RangeError)
    fallbackPair.sender.close()
    fallbackPair.receiver.close()

    // 3. Regression: SabStreamChannel validates capacity & maxPayloadBytes consistently in fallback mode
    expect(() => SabStreamChannel.createPair({ capacity: Number.NaN, forceFallback: true })).toThrow(RangeError)
    expect(() => SabStreamChannel.createPair({ capacity: 128, forceFallback: true })).toThrow(RangeError)
    expect(() => SabStreamChannel.createPair({ capacity: 1024, maxPayloadBytes: Number.NaN, forceFallback: true })).toThrow(RangeError)
    expect(() => SabStreamChannel.createPair({ capacity: 1024, maxPayloadBytes: 900, forceFallback: true })).toThrow(RangeError)
    expect(() => SabStreamChannel.createPair({ capacity: 1024, maxPayloadBytes: -1, forceFallback: true })).toThrow(RangeError)
    expect(() => SabStreamChannel.createPair({ capacity: 1024, maxPayloadBytes: 12.5, forceFallback: true })).toThrow(RangeError)

    const mcBad = new MessageChannel()
    expect(() => SabStreamChannel.fromPortSender(mcBad.port1, { capacity: Number.NaN })).toThrow(RangeError)
    expect(() => SabStreamChannel.fromPortReceiver(mcBad.port2, { capacity: 1024, maxPayloadBytes: Number.NaN })).toThrow(RangeError)
    expect(() => SabStreamChannel.negotiateOverPort(mcBad.port1, { capacity: 1024, maxPayloadBytes: 900, forceFallback: true })).toThrow(RangeError)
    mcBad.port1.close()
    mcBad.port2.close()

    // 4. Regression: acceptOverPort rejects corrupt tuff-sab-fallback envelopes with INVALID_HEADER
    const badFallbacks = [
      { t: 'tuff-sab-fallback', capacity: Number.NaN, maxPayloadBytes: Number.NaN },
      { t: 'tuff-sab-fallback', capacity: 1024, maxPayloadBytes: Number.NaN },
      { t: 'tuff-sab-fallback', capacity: 512, maxPayloadBytes: 128 }, // below SAB_MIN_CAPACITY
      { t: 'tuff-sab-fallback', capacity: 1025, maxPayloadBytes: 128 }, // unaligned
      { t: 'tuff-sab-fallback', capacity: 1024, maxPayloadBytes: 900 }, // > (capacity/2) - 16
      { t: 'tuff-sab-fallback', capacity: 1024, maxPayloadBytes: -1 },
    ]
    for (const payload of badFallbacks) {
      const mc = new MessageChannel()
      const accepting = SabStreamChannel.acceptOverPort(mc.port2, { timeoutMs: 1000 })
      mc.port1.postMessage(payload)
      await expect(accepting).rejects.toThrow(/INVALID_HEADER/)
      mc.port1.close()
      mc.port2.close()
    }
  })

  it('transfers 12,000+ variable-sized frames across real worker_threads with zero byte corruption and heavy wrap-around', async () => {
    const frameCount = 12_000
    const ringCapacity = 64 * 1024 // small ring forces ~450+ wrap-arounds & real backpressure!

    // Direction A: Worker thread producer -> Main thread SabRingReader (Atomics.waitAsync)
    const pairA = createSabRingPair({ capacity: ringCapacity })
    const producerWorkerCode = `
      const { workerData, parentPort } = require('node:worker_threads');
      const { buffer, frameCount, sizes } = workerData;
      const HEADER = 256;
      const ctrl = new Int32Array(buffer, 0, HEADER >>> 2);
      const capacity = Atomics.load(ctrl, 3);
      const dataU8 = new Uint8Array(buffer, HEADER, capacity);
      const dataU32 = new Uint32Array(buffer, HEADER, capacity >>> 2);
      const IDX_W = 16, IDX_CLOSED = 17, IDX_PSIG = 18, IDX_PWAIT = 19;
      const IDX_R = 32, IDX_CWAIT = 33, IDX_CSIG = 34;

      let w = 0;
      let cachedR = 0;
      let sig = 0;
      let totalBytes = 0;

      for (let seq = 1; seq <= frameCount; seq += 1) {
        const len = sizes[seq % sizes.length];
        const frameSize = (16 + len + 15) & ~15;
        let target = -1;
        let needsSentinel = false;
        let nextW = 0;

        while (true) {
          let r = cachedR;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            if (w >= r) {
              const end = w + frameSize;
              if (end < capacity) { target = w; nextW = end; break; }
              if (end === capacity) { if (r > 0) { target = w; nextW = 0; break; } }
              else if (r > frameSize) { target = 0; needsSentinel = true; nextW = frameSize; break; }
            } else if (w + frameSize < r) {
              target = w; nextW = w + frameSize; break;
            }
            if (attempt === 0) {
              r = Atomics.load(ctrl, IDX_R);
              cachedR = r;
            }
          }
          if (target >= 0) break;

          const csig = Atomics.load(ctrl, IDX_CSIG);
          Atomics.store(ctrl, IDX_PWAIT, 1);
          cachedR = Atomics.load(ctrl, IDX_R);
          if (Atomics.load(ctrl, IDX_CSIG) === csig) {
            Atomics.wait(ctrl, IDX_CSIG, csig, 5);
          }
          Atomics.store(ctrl, IDX_PWAIT, 0);
        }

        if (needsSentinel) {
          const si = w >>> 2;
          dataU32[si] = 0xFFFFFFFF;
          dataU32[si + 1] = 0x80000000;
          dataU32[si + 2] = 0;
          dataU32[si + 3] = 0;
        }

        const kind = seq % 6;
        const flags = seq & 0x7FFF;
        const idx = target >>> 2;
        dataU32[idx] = len >>> 0;
        dataU32[idx + 1] = ((flags << 16) | kind) >>> 0;
        dataU32[idx + 2] = seq >>> 0;
        dataU32[idx + 3] = 0;

        const base = target + 16;
        for (let i = 0; i < len; i += 1) {
          dataU8[base + i] = (seq * 31 + i * 17 + 7) & 0xFF;
        }

        w = nextW;
        Atomics.store(ctrl, IDX_W, nextW);
        sig = (sig + 1) | 0;
        Atomics.store(ctrl, IDX_PSIG, sig);
        if (Atomics.load(ctrl, IDX_CWAIT) !== 0) {
          Atomics.notify(ctrl, IDX_PSIG, 1);
        }
        totalBytes += len;
      }

      Atomics.store(ctrl, IDX_CLOSED, 1);
      sig = (sig + 1) | 0;
      Atomics.store(ctrl, IDX_PSIG, sig);
      Atomics.notify(ctrl, IDX_PSIG, 1);
      parentPort.postMessage({ produced: frameCount, totalBytes });
    `

    const sizes = [0, 1, 7, 13, 64, 255, 1024, 3333, 8192]
    const workerA = new Worker(producerWorkerCode, {
      eval: true,
      workerData: { buffer: pairA.buffer, frameCount, sizes },
    })

    const workerADone = new Promise<{ produced: number, totalBytes: number }>((resolve, reject) => {
      workerA.once('message', resolve)
      workerA.once('error', reject)
    })

    const scratch = new Uint8Array(8192)
    let receivedCount = 0
    let receivedBytes = 0

    while (true) {
      let frame = pairA.reader.readNext(scratch)
      while (frame !== null) {
        receivedCount += 1
        const expectedLen = sizes[receivedCount % sizes.length]
        expect(frame.seq).toBe(receivedCount)
        expect(frame.kind).toBe(receivedCount % 6)
        expect(frame.flags).toBe(receivedCount & 0x7FFF)
        assertPattern(frame.payload, receivedCount, expectedLen)
        receivedBytes += frame.byteLength
        frame = pairA.reader.readNext(scratch)
      }
      const outcome = await pairA.reader.waitForDataAsync(5000)
      if (outcome === 'closed') {
        break
      }
      if (outcome === 'timeout') {
        throw new Error(`Timed out waiting for worker producer at frame ${receivedCount}/${frameCount}`)
      }
    }

    const reportA = await workerADone
    await workerA.terminate()
    expect(receivedCount).toBe(frameCount)
    expect(receivedBytes).toBe(reportA.totalBytes)

    // Direction B: Main thread SabRingWriter -> Worker thread consumer (Atomics.wait)
    const pairB = createSabRingPair({ capacity: ringCapacity })
    const consumerWorkerCode = `
      const { workerData, parentPort } = require('node:worker_threads');
      const { buffer, sizes } = workerData;
      const HEADER = 256;
      const ctrl = new Int32Array(buffer, 0, HEADER >>> 2);
      const capacity = Atomics.load(ctrl, 3);
      const dataU8 = new Uint8Array(buffer, HEADER, capacity);
      const dataU32 = new Uint32Array(buffer, HEADER, capacity >>> 2);
      const IDX_W = 16, IDX_CLOSED = 17, IDX_PSIG = 18, IDX_PWAIT = 19;
      const IDX_R = 32, IDX_CWAIT = 33, IDX_CSIG = 34;

      let r = 0;
      let csig = 0;
      let verified = 0;
      let totalBytes = 0;
      let errors = 0;

      while (true) {
        let w = Atomics.load(ctrl, IDX_W);
        if (r === w) {
          if (Atomics.load(ctrl, IDX_CLOSED) !== 0) {
            w = Atomics.load(ctrl, IDX_W);
            if (r === w) break;
          } else {
            const psig = Atomics.load(ctrl, IDX_PSIG);
            Atomics.store(ctrl, IDX_CWAIT, 1);
            if (Atomics.load(ctrl, IDX_W) === r && Atomics.load(ctrl, IDX_CLOSED) === 0 && Atomics.load(ctrl, IDX_PSIG) === psig) {
              Atomics.wait(ctrl, IDX_PSIG, psig, 10);
            }
            Atomics.store(ctrl, IDX_CWAIT, 0);
            continue;
          }
        }

        let idx = r >>> 2;
        let len = dataU32[idx] >>> 0;
        let kaf = dataU32[idx + 1] >>> 0;
        if (kaf === 0x80000000 && len === 0xFFFFFFFF) {
          r = 0;
          idx = 0;
          len = dataU32[0] >>> 0;
          kaf = dataU32[1] >>> 0;
        }
        const seq = dataU32[idx + 2] >>> 0;
        verified += 1;
        const expectedLen = sizes[verified % sizes.length];
        if (seq !== verified || len !== expectedLen || (kaf & 0xFFFF) !== (verified % 6)) {
          errors += 1;
        } else {
          const base = r + 16;
          for (let i = 0; i < len; i += 1) {
            if (dataU8[base + i] !== ((verified * 31 + i * 17 + 7) & 0xFF)) {
              errors += 1;
              break;
            }
          }
        }

        const frameSize = (16 + len + 15) & ~15;
        r = r + frameSize === capacity ? 0 : r + frameSize;
        Atomics.store(ctrl, IDX_R, r);
        if (Atomics.load(ctrl, IDX_PWAIT) !== 0) {
          csig = (csig + 1) | 0;
          Atomics.store(ctrl, IDX_CSIG, csig);
          Atomics.notify(ctrl, IDX_CSIG, 1);
        }
        totalBytes += len;
      }

      parentPort.postMessage({ verified, totalBytes, errors });
    `

    const workerB = new Worker(consumerWorkerCode, {
      eval: true,
      workerData: { buffer: pairB.buffer, sizes },
    })
    const workerBDone = new Promise<{ verified: number, totalBytes: number, errors: number }>((resolve, reject) => {
      workerB.once('message', resolve)
      workerB.once('error', reject)
    })

    let expectedBytesB = 0
    for (let seq = 1; seq <= 10_000; seq += 1) {
      const len = sizes[seq % sizes.length]
      const payload = fillPattern(new Uint8Array(len), seq)
      while (!pairB.writer.tryWrite(payload, seq % 6, seq & 0x7FFF)) {
        const res = await pairB.writer.waitForSpaceAsync(len, 5000)
        if (res !== 'ready') {
          throw new Error(`Writer failed waiting for space at seq=${seq}: ${res}`)
        }
      }
      expectedBytesB += len
    }
    pairB.writer.close()

    const reportB = await workerBDone
    await workerB.terminate()
    expect(reportB).toEqual({
      verified: 10_000,
      totalBytes: expectedBytesB,
      errors: 0,
    })
  })

  it('provides SabStreamChannel in SAB mode and gracefully falls back to MessagePort Transferables when SAB is unavailable or uncloneable', async () => {
    // 1. Default SAB mode + AsyncIterable consumption
    const sabPair = SabStreamChannel.createPair({ capacity: 16 * 1024 })
    expect(sabPair.mode).toBe('sab')
    expect(sabPair.buffer).toBeInstanceOf(SharedArrayBuffer)

    const pcm = fillPattern(new Uint8Array(640), 10)
    const bgra = fillPattern(new Uint8Array(2048), 20)
    expect(sabPair.sender.send(pcm, SAB_FRAME_KIND.PCM_AUDIO, 1)).toBe(true)
    expect(sabPair.sender.send(bgra, SAB_FRAME_KIND.BGRA_FRAME, 2)).toBe(true)
    sabPair.sender.close()

    const receivedSab: Array<{ kind: number, flags: number, len: number, seq: number }> = []
    for await (const frame of sabPair.receiver) {
      receivedSab.push({ kind: frame.kind, flags: frame.flags, len: frame.byteLength, seq: frame.seq })
      assertPattern(frame.payload, frame.kind === SAB_FRAME_KIND.PCM_AUDIO ? 10 : 20, frame.byteLength)
    }
    expect(receivedSab).toEqual([
      { kind: SAB_FRAME_KIND.PCM_AUDIO, flags: 1, len: 640, seq: 1 },
      { kind: SAB_FRAME_KIND.BGRA_FRAME, flags: 2, len: 2048, seq: 2 },
    ])

    // 2. Automatic fallback when SharedArrayBuffer is unavailable (`typeof SharedArrayBuffer === 'undefined'`)
    vi.stubGlobal('SharedArrayBuffer', undefined)
    expect(isSabAvailable()).toBe(false)

    const fallbackPair = SabStreamChannel.createPair({ capacity: 16 * 1024 })
    expect(fallbackPair.mode).toBe('message-port')
    expect(fallbackPair.buffer).toBeUndefined()

    expect(fallbackPair.sender.send(pcm, SAB_FRAME_KIND.PCM_AUDIO, 3)).toBe(true)
    expect(fallbackPair.sender.send(bgra, SAB_FRAME_KIND.BGRA_FRAME, 4)).toBe(true)
    fallbackPair.sender.close()

    const receivedFallback: Array<{ kind: number, flags: number, len: number, seq: number }> = []
    for await (const frame of fallbackPair.receiver) {
      receivedFallback.push({ kind: frame.kind, flags: frame.flags, len: frame.byteLength, seq: frame.seq })
      assertPattern(frame.payload, frame.kind === SAB_FRAME_KIND.PCM_AUDIO ? 10 : 20, frame.byteLength)
    }
    expect(receivedFallback).toEqual([
      { kind: SAB_FRAME_KIND.PCM_AUDIO, flags: 3, len: 640, seq: 1 },
      { kind: SAB_FRAME_KIND.BGRA_FRAME, flags: 4, len: 2048, seq: 2 },
    ])
    vi.unstubAllGlobals()

    // 3. requireCrossOriginIsolated check
    vi.stubGlobal('crossOriginIsolated', false)
    expect(isSabAvailable({ requireCrossOriginIsolated: true })).toBe(false)
    vi.stubGlobal('crossOriginIsolated', true)
    expect(isSabAvailable({ requireCrossOriginIsolated: true })).toBe(true)
    vi.unstubAllGlobals()

    // 4. negotiateOverPort: upgrades to SAB on real MessageChannel, and degrades to Transferables on DataCloneError!
    const mcSab = new MessageChannel()
    const acceptSab = SabStreamChannel.acceptOverPort(mcSab.port2)
    const negSab = SabStreamChannel.negotiateOverPort(mcSab.port1, { capacity: 16 * 1024 })
    const recvSab = await acceptSab
    expect(negSab.mode).toBe('sab')
    expect(recvSab.mode).toBe('sab')
    expect(negSab.sender.send(pcm, SAB_FRAME_KIND.PCM_AUDIO)).toBe(true)
    negSab.sender.close()
    const gotSab = await recvSab.readNext()
    expect(gotSab?.byteLength).toBe(640)
    assertPattern(gotSab!.payload, 10, 640)
    expect(await recvSab.readNext()).toBeNull()
    mcSab.port1.close()
    mcSab.port2.close()

    // Cross-process DataCloneError rejection of SharedArrayBuffer -> seamless MessagePort Transferable fallback
    const mcCloneErr = new MessageChannel()
    const rejectingPort1: SabStreamPortLike = {
      postMessage(message: unknown, transfer?: Transferable[]) {
        if (
          message
          && typeof message === 'object'
          && 'buffer' in message
          && (message as { buffer: unknown }).buffer instanceof SharedArrayBuffer
        ) {
          throw new DOMException('SharedArrayBuffer cannot be transferred cross-process', 'DataCloneError')
        }
        if (transfer && transfer.length > 0) {
          mcCloneErr.port1.postMessage(message, transfer)
        }
        else {
          mcCloneErr.port1.postMessage(message)
        }
      },
      close() {
        mcCloneErr.port1.close()
      },
    }

    const acceptFallback = SabStreamChannel.acceptOverPort(mcCloneErr.port2)
    const negFallback = SabStreamChannel.negotiateOverPort(rejectingPort1, { capacity: 16 * 1024 })
    expect(negFallback.mode).toBe('message-port')
    expect(negFallback.sender.send(bgra, SAB_FRAME_KIND.BGRA_FRAME, 77)).toBe(true)
    negFallback.sender.close()

    const recvFallback = await acceptFallback
    expect(recvFallback.mode).toBe('message-port')
    const gotFallback = await recvFallback.readNext()
    expect(gotFallback?.kind).toBe(SAB_FRAME_KIND.BGRA_FRAME)
    expect(gotFallback?.flags).toBe(77)
    assertPattern(gotFallback!.payload, 20, 2048)
    expect(await recvFallback.readNext()).toBeNull()
    recvFallback.close()
  })

  it('achieves multi-GB/s throughput on 64 KiB binary frames (microbenchmark)', () => {
    const frameBytes = 64 * 1024
    const totalFrames = 8192 // 512 MiB total payload
    const pair = createSabRingPair({ capacity: 1024 * 1024 }) // 1 MiB ring -> 512 wrap-arounds
    const src = fillPattern(new Uint8Array(frameBytes), 7)
    const scratch = new Uint8Array(frameBytes)

    // Warmup JIT
    for (let i = 0; i < 64; i += 1) {
      pair.writer.tryWrite(src, SAB_FRAME_KIND.BGRA_FRAME)
      pair.reader.readNext(scratch)
    }

    // 1. Copy-out to reusable scratch (zero allocation)
    const t0 = performance.now()
    for (let i = 0; i < totalFrames; i += 1) {
      if (!pair.writer.tryWrite(src, SAB_FRAME_KIND.BGRA_FRAME)) {
        throw new Error('Unexpected ring full in lockstep benchmark')
      }
      const frame = pair.reader.readNext(scratch)
      if (!frame || frame.byteLength !== frameBytes) {
        throw new Error('Unexpected read failure in benchmark')
      }
    }
    const elapsedScratchMs = Math.max(0.001, performance.now() - t0)
    const totalGiB = (totalFrames * frameBytes) / (1024 * 1024 * 1024)
    const gbPerSecScratch = totalGiB / (elapsedScratchMs / 1000)

    // 2. Zero-copy direct SAB view consumer
    let checksum = 0
    const t1 = performance.now()
    for (let i = 0; i < totalFrames; i += 1) {
      pair.writer.tryWrite(src, SAB_FRAME_KIND.BGRA_FRAME)
      pair.reader.readNextZeroCopy((view) => {
        checksum ^= view[0] ^ view[view.length - 1]
      })
    }
    const elapsedZeroCopyMs = Math.max(0.001, performance.now() - t1)
    const gbPerSecZeroCopy = totalGiB / (elapsedZeroCopyMs / 1000)

    console.info(
      `[SabRing Bench 512 MiB @ 64 KiB frames] scratch=${gbPerSecScratch.toFixed(2)} GiB/s (${elapsedScratchMs.toFixed(1)} ms), zeroCopy=${gbPerSecZeroCopy.toFixed(2)} GiB/s (${elapsedZeroCopyMs.toFixed(1)} ms), checksum=${checksum}`,
    )

    expect(gbPerSecScratch).toBeGreaterThan(0.5)
    expect(gbPerSecZeroCopy).toBeGreaterThan(1.0)
  })
})
