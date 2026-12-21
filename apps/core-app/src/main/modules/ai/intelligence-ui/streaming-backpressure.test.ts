import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDiskUiPayloadBlobBackend,
  DeltaBatchCoalescer,
  IncrementalUiStreamRedactor,
  UI_PAYLOAD_OFFLOAD_THRESHOLD_BYTES,
  UiPayloadOffloadStore,
  type DeltaBatchFlushEvent
} from './streaming-backpressure'

describe('streaming-backpressure', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('IncrementalUiStreamRedactor redacts dynamic and inline secrets split across arbitrary chunk boundaries', () => {
    const dynamicSecret = 'TuffDynamicSuperSecretValue_987654321'
    const encodedSecret = Buffer.from(dynamicSecret, 'utf8').toString('base64')
    const inlineApiKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456'
    const inlineGhToken = 'ghp_1234567890abcdefghij1234567890'
    const inlineBearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_abcdef123456'
    const inlineAws = 'AKIAIOSFODNN7EXAMPLE'

    const payload = [
      `{"title":"Demo","html":"<p>dyn=${dynamicSecret}</p>`,
      `<p>b64=${encodedSecret}</p>`,
      `<p>openai=${inlineApiKey}</p>`,
      `<p>gh=${inlineGhToken}</p>`,
      `<p>Authorization: Bearer ${inlineBearer}</p>`,
      `<p>aws=${inlineAws}</p>"}`
    ].join('')

    const redactor = new IncrementalUiStreamRedactor({
      dynamicSecrets: [dynamicSecret],
      maxUtf8Bytes: 64 * 1024
    })

    // Feed in tiny 7-char chunks so every secret is split across multiple chunk boundaries
    let streamed = ''
    for (let i = 0; i < payload.length; i += 7) {
      streamed += redactor.write(payload.slice(i, i + 7))
    }
    streamed += redactor.flush()

    expect(streamed).toBe(redactor.getAccumulatedText())
    expect(streamed).not.toContain(dynamicSecret)
    expect(streamed).not.toContain(encodedSecret)
    expect(streamed).not.toContain(inlineApiKey)
    expect(streamed).not.toContain(inlineGhToken)
    expect(streamed).not.toContain(inlineBearer)
    expect(streamed).not.toContain(inlineAws)
    expect(streamed).toContain('Authorization: Bearer [REDACTED]')
    expect(redactor.getStats().redactedCount).toBeGreaterThanOrEqual(6)
    expect(redactor.getStats().flushed).toBe(true)
    expect(redactor.getStats().truncated).toBe(false)
  })

  it('IncrementalUiStreamRedactor enforces UTF-8 byte cap safely without splitting multi-byte chars and runs O(N) on 512 KiB / 4096 chunks', () => {
    // 1. Multi-byte UTF-8 boundary check (emoji = 4 UTF-8 bytes, 2 UTF-16 code units)
    const emojiRedactor = new IncrementalUiStreamRedactor({ maxUtf8Bytes: 10 })
    emojiRedactor.write('😀😀😀😀')
    emojiRedactor.flush()
    const emojiOut = emojiRedactor.getAccumulatedText()
    expect(Buffer.byteLength(emojiOut, 'utf8')).toBeLessThanOrEqual(10)
    expect(emojiOut).toBe('😀😀')
    expect(emojiRedactor.getStats().truncated).toBe(true)

    // 2. O(N) performance benchmark: 512 KiB streamed in 4096 x 128B chunks
    const chunk = '<div>'.padEnd(122, 'a') + '</div>'
    expect(Buffer.byteLength(chunk, 'utf8')).toBe(128)
    const perfRedactor = new IncrementalUiStreamRedactor({
      dynamicSecrets: ['VaultRuntimeSecret_ABCDEFGHIJKLMNOP'],
      maxUtf8Bytes: 512 * 1024
    })

    const start = performance.now()
    for (let i = 0; i < 4096; i += 1) {
      perfRedactor.write(chunk)
    }
    perfRedactor.flush()
    const elapsedMs = performance.now() - start

    expect(perfRedactor.getStats().utf8Bytes).toBe(512 * 1024)
    expect(perfRedactor.getStats().truncated).toBe(false)
    // Strict linear scaling should stay well below 250ms even on loaded CI machines
    expect(elapsedMs).toBeLessThan(250)
  })

  it('DeltaBatchCoalescer batches deltas over 50ms and flushes immediately on phase boundaries with zero idle timers', () => {
    vi.useFakeTimers()
    const flushes: DeltaBatchFlushEvent[] = []
    const coalescer = new DeltaBatchCoalescer({
      flushIntervalMs: 50,
      onFlush: (ev) => flushes.push(ev),
      timers: {
        setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
        clearTimeout: (h) => globalThis.clearTimeout(h)
      }
    })

    expect(coalescer.hasPendingTimer()).toBe(false)

    coalescer.push('a')
    coalescer.push('b')
    coalescer.push('c')
    expect(coalescer.hasPendingTimer()).toBe(true)
    expect(flushes).toHaveLength(0)

    vi.advanceTimersByTime(50)
    expect(flushes).toHaveLength(1)
    expect(flushes[0]!.delta).toBe('abc')
    expect(flushes[0]!.chunkCount).toBe(3)
    expect(flushes[0]!.reason).toBe('interval')
    expect(coalescer.hasPendingTimer()).toBe(false)

    // Phase boundary triggers immediate flush and clears pending timer
    coalescer.push('css-part-1;')
    coalescer.push('css-part-2;', { phaseBoundary: 'cssComplete' })
    expect(flushes).toHaveLength(2)
    expect(flushes[1]!.delta).toBe('css-part-1;css-part-2;')
    expect(flushes[1]!.reason).toBe('cssComplete')
    expect(coalescer.hasPendingTimer()).toBe(false)

    coalescer.push('html-tail', { phaseBoundary: 'htmlComplete' })
    expect(flushes).toHaveLength(3)
    expect(flushes[2]!.reason).toBe('htmlComplete')

    coalescer.push('pending-before-dispose')
    expect(coalescer.hasPendingTimer()).toBe(true)
    coalescer.dispose()
    expect(coalescer.hasPendingTimer()).toBe(false)
  })

  it('UiPayloadOffloadStore keeps <= 64 KiB inline, offloads > 64 KiB to content-addressed disk blobs, hydrates, and evicts LRU', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-ui-offload-'))
    tempDirs.push(dir)

    const store = new UiPayloadOffloadStore({
      backend: createDiskUiPayloadBlobBackend(dir),
      thresholdBytes: UI_PAYLOAD_OFFLOAD_THRESHOLD_BYTES,
      maxEntries: 2
    })

    // Small payload stays inline
    const small = await store.store('<div>small</div>', 'Small Card')
    expect(small.offloaded).toBe(false)
    if (!small.offloaded) {
      expect(small.payload).toBe('<div>small</div>')
    }

    // Payloads > 64 KiB offload to SHA-256 blobs
    const payloadA = 'A'.repeat(70 * 1024)
    const payloadB = 'B'.repeat(70 * 1024)
    const payloadC = 'C'.repeat(70 * 1024)

    const refA = await store.store(payloadA, 'Card A')
    expect(refA.offloaded).toBe(true)
    if (!refA.offloaded) throw new Error('expected offloaded A')
    expect(refA.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(refA.bytes).toBe(70 * 1024)

    // Deduplicates identical payload
    const refADup = await store.store(payloadA, 'Card A Copy')
    expect(refADup.offloaded).toBe(true)
    if (refADup.offloaded) {
      expect(refADup.digest).toBe(refA.digest)
    }
    expect(store.getStats().entries).toBe(1)

    const refB = await store.store(payloadB, 'Card B')
    expect(refB.offloaded).toBe(true)
    if (!refB.offloaded) throw new Error('expected offloaded B')

    // Hydrating A refreshes its LRU recency, so B becomes the eviction victim when C arrives!
    expect(await store.hydrate(refA.digest)).toBe(payloadA)

    const refC = await store.store(payloadC, 'Card C')
    expect(refC.offloaded).toBe(true)
    if (!refC.offloaded) throw new Error('expected offloaded C')

    expect(store.getStats().entries).toBe(2)
    expect(store.getStats().evictions).toBe(1)
    expect(store.has(refA.digest)).toBe(true)
    expect(store.has(refB.digest)).toBe(false)
    expect(store.has(refC.digest)).toBe(true)
    expect(await store.hydrate(refB.digest)).toBeNull()
    expect(await store.hydrate(refC.digest)).toBe(payloadC)

    expect(await store.delete(refA.digest)).toBe(true)
    expect(await store.hydrate(refA.digest)).toBeNull()
  })
})
