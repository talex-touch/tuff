import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiStreamFrameCoalescer, type AiStreamDeltaKind } from './ai-stream-coalescer'

describe('AiStreamFrameCoalescer', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits the first token with zero delay and coalesces subsequent bursts into frame batches', () => {
    vi.useFakeTimers()
    const frames: Array<[AiStreamDeltaKind, string]> = []
    const coalescer = new AiStreamFrameCoalescer(
      (kind, delta) => {
        frames.push([kind, delta])
      },
      { intervalMs: 20, now: () => Date.now() }
    )

    coalescer.push('text_delta', 'Hello')
    expect(frames).toEqual([['text_delta', 'Hello']])

    coalescer.push('text_delta', ', ')
    coalescer.push('text_delta', 'world')
    coalescer.push('text_delta', '!')
    expect(frames).toHaveLength(1)

    vi.advanceTimersByTime(20)
    expect(frames).toEqual([
      ['text_delta', 'Hello'],
      ['text_delta', ', world!']
    ])

    coalescer.dispose()
  })

  it('flushes immediately on kind boundary switches and explicit flush', () => {
    vi.useFakeTimers()
    const frames: Array<[AiStreamDeltaKind, string]> = []
    const coalescer = new AiStreamFrameCoalescer(
      (kind, delta) => {
        frames.push([kind, delta])
      },
      { intervalMs: 25, now: () => Date.now() }
    )

    coalescer.push('thinking_delta', 'step 1')
    coalescer.push('thinking_delta', ' -> step 2')
    coalescer.push('text_delta', 'Final')
    coalescer.push('text_delta', ' answer')
    coalescer.flush()

    expect(frames).toEqual([
      ['thinking_delta', 'step 1'],
      ['thinking_delta', ' -> step 2'],
      ['text_delta', 'Final answer']
    ])

    coalescer.dispose()
  })

  it('compacts ring buffer slots cleanly when a burst exceeds ring capacity', () => {
    vi.useFakeTimers()
    const frames: Array<[AiStreamDeltaKind, string]> = []
    const coalescer = new AiStreamFrameCoalescer(
      (kind, delta) => {
        frames.push([kind, delta])
      },
      { intervalMs: 20, ringCapacity: 4, now: () => Date.now() }
    )

    coalescer.push('text_delta', '0')
    for (let i = 1; i <= 10; i += 1) {
      coalescer.push('text_delta', String(i))
    }
    coalescer.flush()

    expect(frames).toEqual([
      ['text_delta', '0'],
      ['text_delta', '12345678910']
    ])
    coalescer.dispose()
  })
})
