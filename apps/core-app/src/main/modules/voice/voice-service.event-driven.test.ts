import { Buffer } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeAudioCapturePushEvent } from './voice-service'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: NativeAudioCapturePushEvent) => void>()
  return {
    listeners,
    getNativeAudioSupport: vi.fn(() => ({ supported: true, platform: 'darwin' })),
    startCapture: vi.fn(async () => ({ sessionId: 'native-push-1', deviceName: 'Built-in Mic' })),
    pollCapture: vi.fn(() => ({ active: true, durationMs: 100, stoppedReason: null })),
    drainCapture: vi.fn(() => ({ pcm: Buffer.alloc(0), sampleRate: 16_000, channels: 1 })),
    stopCapture: vi.fn(() => ({
      audio: Buffer.from('RIFF'),
      format: 'wav' as const,
      sampleRate: 16_000,
      channels: 1,
      durationMs: 250,
      stoppedReason: 'silence' as const
    })),
    cancelCapture: vi.fn(),
    subscribeCapture: vi.fn(
      (sessionId: string, listener: (event: NativeAudioCapturePushEvent) => void) => {
        listeners.set(sessionId, listener)
        return () => {
          if (listeners.get(sessionId) === listener) {
            listeners.delete(sessionId)
          }
        }
      }
    ),
    disposeSherpaOnnxWorkers: vi.fn(),
    getConfiguredAsrProvider: vi.fn(),
    audioStt: vi.fn(async () => ({
      result: { text: 'hello event driven' },
      provider: 'local',
      model: 'sense-voice',
      latency: 15
    }))
  }
})

vi.mock('@talex-touch/tuff-native/audio', () => ({
  getNativeAudioSupport: mocks.getNativeAudioSupport,
  startCapture: mocks.startCapture,
  pollCapture: mocks.pollCapture,
  drainCapture: mocks.drainCapture,
  stopCapture: mocks.stopCapture,
  cancelCapture: mocks.cancelCapture,
  subscribeCapture: mocks.subscribeCapture
}))

vi.mock('@talex-touch/tuff-voice', () => ({
  assertVoiceUploadUrl: (url: string) => url,
  disposeSherpaOnnxWorkers: mocks.disposeSherpaOnnxWorkers
}))

vi.mock('./voice-provider-runtime', () => ({
  getConfiguredAsrProvider: mocks.getConfiguredAsrProvider,
  getVoiceRecognitionLocation: () => 'local' as const
}))

vi.mock('../ai/intelligence-sdk', () => ({
  tuffIntelligence: {
    audio: { stt: mocks.audioStt },
    invoke: vi.fn()
  }
}))

vi.mock('../ai/intelligence-tts-service', () => ({
  intelligenceTtsService: { speak: vi.fn() }
}))

vi.mock('../clipboard', () => ({
  clipboardModule: { write: vi.fn(), applyVoiceText: vi.fn() }
}))

vi.mock('../storage', () => ({
  getMainConfig: vi.fn(() => ({ voiceInput: { polishEnabled: false, historyEnabled: false } }))
}))

vi.mock('../system/active-app', () => ({
  activeAppService: { getActiveApp: vi.fn(async () => null) }
}))

vi.mock('./voice-insights-store', () => ({
  voiceInsightsStore: { recordSuccess: vi.fn(), recordPolishPass: vi.fn() }
}))

vi.mock('./voice-recognition-store', () => ({
  voiceRecognitionStore: { record: vi.fn() }
}))

import { VoiceService } from './voice-service'

describe('VoiceService event-driven PCM callbacks', () => {
  let service: VoiceService

  beforeEach(() => {
    mocks.listeners.clear()
    vi.clearAllMocks()
    service = new VoiceService()
  })

  afterEach(() => {
    service.dispose()
  })

  it('streams pushed PCM callbacks and stops immediately without 100ms polling sleeps', async () => {
    const receivedChunks: Buffer[] = []
    let resolveEnd!: () => void
    const ended = new Promise<void>((resolve) => {
      resolveEnd = resolve
    })

    const fakeProvider = {
      id: 'local-offline',
      kind: 'local' as const,
      capabilities: { stream: true, upload: true, formats: ['pcm', 'wav'] as const },
      defaultStreamModel: 'sense-voice',
      createStream: vi.fn(async () => ({
        ready: Promise.resolve(),
        writePcm: vi.fn(async (chunk: Uint8Array) => {
          receivedChunks.push(Buffer.from(chunk))
        }),
        end: vi.fn(async () => {
          resolveEnd()
        }),
        abort: vi.fn(async () => undefined),
        events: (async function* () {
          await ended
          yield { type: 'final' as const, text: 'pushed audio result', requestId: 'r1' }
          yield { type: 'end' as const, requestId: 'r1' }
        })()
      })),
      transcribeUpload: vi.fn()
    }
    mocks.getConfiguredAsrProvider.mockReturnValue({
      provider: fakeProvider,
      model: 'sense-voice',
      location: 'local',
      mode: 'streaming'
    })

    const events: unknown[] = []
    const stream = service.streamDictation({ emitLevel: true, cleanup: false })
    const first = await stream.next()
    expect(first.value).toEqual({ type: 'ready' })

    // Start consuming the rest of the generator so it advances past `yield { type: 'ready' }`
    // and subscribes to the native push callback.
    const consumePromise = (async () => {
      for await (const ev of stream) {
        events.push(ev)
      }
    })()

    await new Promise((resolve) => setTimeout(resolve, 10))
    const pushListener = mocks.listeners.get('native-push-1')
    expect(pushListener).toBeDefined()

    const pcmChunk = Buffer.alloc(640)
    pcmChunk.writeInt16LE(16_000, 0)
    pushListener!({ type: 'pcm', pcm: pcmChunk })
    pushListener!({ type: 'stopped', stoppedReason: 'silence' })

    await consumePromise

    expect(mocks.subscribeCapture).toHaveBeenCalledOnce()
    expect(mocks.pollCapture).not.toHaveBeenCalled()
    expect(receivedChunks).toHaveLength(1)
    expect(receivedChunks[0]).toEqual(pcmChunk)
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'level' }),
        expect.objectContaining({ type: 'final', text: 'pushed audio result' }),
        { type: 'end' }
      ])
    )
  })

  it('wakes waitForAutoStop immediately on native stopped callback without 40ms polling', async () => {
    const dictatePromise = service.dictate({ cleanup: false, maxDurationMs: 60_000 })

    // Allow startSession -> subscribeCapture registration.
    await new Promise((resolve) => setTimeout(resolve, 5))
    const pushListener = mocks.listeners.get('native-push-1')
    expect(pushListener).toBeDefined()
    pushListener!({ type: 'stopped', stoppedReason: 'silence' })

    const result = await dictatePromise
    expect(result.text).toBe('hello event driven')
    expect(mocks.subscribeCapture).toHaveBeenCalledOnce()
    // Initial check only (<= 1 call), never looped on 40ms intervals.
    expect(mocks.pollCapture.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('disposes resident sherpa-onnx ASR workers on VoiceService.dispose()', () => {
    service.dispose()
    expect(mocks.disposeSherpaOnnxWorkers).toHaveBeenCalledOnce()
  })
})
