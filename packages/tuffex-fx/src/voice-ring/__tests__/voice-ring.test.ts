import { mount } from '@vue/test-utils'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref, shallowRef } from 'vue'
import {
  TxVoiceRing,
  VOICE_RING_DEFAULT_LABELS,
  VOICE_RING_EMOTION_COLORS,
  VoiceFollower,
  resolveVoiceRingPreset,
} from '../index'

const audio = vi.hoisted(() => ({
  /** Every lease the component took, in order; its `release()` marks it released. */
  leases: [] as Array<{ stream: MediaStream, released: boolean }>,
  /** A low sample-rate analyser that reads constant samples. */
  analyser: () => ({
    fftSize: 1024,
    frequencyBinCount: 512,
    context: { sampleRate: 8000 },
    getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0.1),
    getByteFrequencyData: (arr: Uint8Array) => arr.fill(64),
  }) as unknown as AnalyserNode,
}))

// jsdom has no Web Audio, so each lease is recorded instead of wired to a context.
vi.mock('../src/audio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/audio')>()
  return {
    ...actual,
    acquireAnalyser: (stream: MediaStream) => {
      const lease = { stream, released: false }
      audio.leases.push(lease)
      return {
        analyser: audio.analyser(),
        release: () => {
          lease.released = true
        },
      }
    },
  }
})

/** Streams whose analyser lease is still open. */
function heldStreams(): MediaStream[] {
  return audio.leases.filter(lease => !lease.released).map(lease => lease.stream)
}

const originalGetContext = HTMLCanvasElement.prototype.getContext

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
})

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext
  vi.restoreAllMocks()
})

describe('TxVoiceRing engine', () => {
  it('resolves aura and aura-mono presets and tracks voice energy + pan', () => {
    const ringPreset = resolveVoiceRingPreset('aura', 180, 1, 1)
    const monoPreset = resolveVoiceRingPreset('aura-mono', 180, 1, 1)
    expect(typeof ringPreset.frame).toBe('function')
    expect(typeof monoPreset.frame).toBe('function')
    expect(VOICE_RING_EMOTION_COLORS.positive).toBeDefined()

    const follower = new VoiceFollower()
    let voice = follower.step(1 / 60, {
      sensitivity: 0.85,
      threshold: 0.04,
      attack: 0.06,
      release: 0.32,
      idle: 0.1,
      driveGain: 1,
      calm: 0.4,
      rate: 1,
      processing: false,
      direction: -0.65,
    }, false)

    for (let i = 0; i < 20; i++) {
      follower.readLevel(0.85, 1)
      voice = follower.step(1 / 60, {
        sensitivity: 0.85,
        threshold: 0.04,
        attack: 0.06,
        release: 0.32,
        idle: 0.1,
        driveGain: 1,
        calm: 0.4,
        rate: 1,
        processing: false,
        direction: -0.65,
      }, false)
    }

    expect(voice.level).toBeGreaterThan(0.2)
    expect(voice.pan).toBeLessThan(-0.05)
  })

  it('bounds non-finite density multipliers and handles low sample-rate analysers without NaN', () => {
    const bounded = resolveVoiceRingPreset('sash', 200, Number.POSITIVE_INFINITY, Number.NaN)
    expect(Number.isFinite(bounded.opts.segs as number)).toBe(true)
    expect(Number.isFinite(bounded.opts.ghostN as number)).toBe(true)

    const huge = resolveVoiceRingPreset('sash', 200, 1_000_000, 1)
    expect((huge.opts.ghostN as number)).toBeLessThan(1000)

    const follower = new VoiceFollower()
    follower.readAnalyser(audio.analyser(), 0.85, 1 / 60)
    const stepped = follower.step(1 / 60, {
      sensitivity: 0.85,
      threshold: 0.04,
      attack: 0.06,
      release: 0.32,
      idle: 0.1,
      driveGain: 1,
      calm: 0.4,
      rate: 1,
      processing: false,
      direction: null,
    }, true)

    for (const v of stepped.spectrum) {
      expect(Number.isFinite(v)).toBe(true)
    }
    for (const v of stepped.bands) {
      expect(Number.isFinite(v)).toBe(true)
    }
  })
})

describe('TxVoiceRing component', () => {
  it('mounts canvas with accessible state labels and data attributes', () => {
    const wrapper = mount(TxVoiceRing, {
      props: {
        type: 'ring',
        state: 'listening',
        size: 180,
        paused: true,
        labels: { listening: '正在倾听' },
      },
    })

    const canvas = wrapper.find('canvas.tx-voice-ring')
    expect(canvas.exists()).toBe(true)
    expect(canvas.attributes('role')).toBe('img')
    expect(canvas.attributes('aria-label')).toBe('正在倾听')
    expect(canvas.attributes('data-voice-ring-type')).toBe('ring')
    expect(canvas.attributes('data-voice-ring-state')).toBe('listening')
    expect(VOICE_RING_DEFAULT_LABELS.processing).toBe('Thinking')
    wrapper.unmount()
  })

  it('expands horizontal reach when direction is provided and supports mono variant', () => {
    const onLevel = vi.fn()
    const wrapper = mount(TxVoiceRing, {
      props: {
        type: 'mono',
        state: 'speaking',
        size: 160,
        level: 0.5,
        direction: 0.6,
        paused: true,
        onLevel,
      },
    })

    const canvas = wrapper.find('canvas.tx-voice-ring')
    expect(canvas.attributes('data-voice-ring-type')).toBe('mono')
    const widthPx = Number.parseFloat((canvas.element as HTMLCanvasElement).style.width)
    expect(widthPx).toBeGreaterThan(160)
    wrapper.unmount()
  })
})

describe('TxVoiceRing under KeepAlive', () => {
  beforeEach(() => {
    audio.leases.length = 0
  })

  it('releases the analyser while cached and takes the current stream again on activation', async () => {
    const first = { id: 'first' } as unknown as MediaStream
    const second = { id: 'second' } as unknown as MediaStream
    const shown = ref(true)
    // A shallow ref hands the component the stream object itself, not a reactive proxy.
    const stream = shallowRef(first)
    const wrapper = mount(defineComponent({
      setup: () => () => h(KeepAlive, null, {
        default: () => shown.value ? h(TxVoiceRing, { stream: stream.value, paused: true }) : null,
      }),
    }))
    expect(heldStreams()).toEqual([first])

    shown.value = false
    await nextTick()
    expect(heldStreams(), 'deactivating releases the lease').toEqual([])

    shown.value = true
    await nextTick()
    expect(heldStreams(), 'activating takes the same stream again').toEqual([first])

    shown.value = false
    await nextTick()
    // A cached child receives new props with the patch that activates it.
    stream.value = second
    shown.value = true
    await nextTick()
    expect(heldStreams(), 'activating takes the stream it was given while cached').toEqual([second])

    wrapper.unmount()
    expect(heldStreams(), 'unmounting releases the lease').toEqual([])
  })
})
