import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createDustPool, CRYSTALIZED_BALL_PRESETS, parseBallHex, stepDustPool } from '../src/engine'
import TxCrystalizedBall from '../src/TxCrystalizedBall.vue'

class ObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): never[] {
    return []
  }
}

function createRafHarness() {
  let nextId = 1
  const callbacks = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
    callbacks.delete(id)
  }))
  return { pendingCount: () => callbacks.size }
}

const mountedWrappers: Array<{ unmount: () => void }> = []
function mountTracked(...args: Parameters<typeof mount>) {
  const wrapper = mount(...args)
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ObserverStub)
  vi.stubGlobal('IntersectionObserver', ObserverStub)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  while (mountedWrappers.length > 0) mountedWrappers.pop()?.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('txCrystalizedBall', () => {
  it('renders canvas with preset metadata and optional overlay slot', () => {
    const wrapper = mountTracked(TxCrystalizedBall, {
      props: { preset: 'aurora', theme: 'light' },
      slots: { default: '<span class="core">AI</span>' },
    })

    expect(wrapper.attributes('data-preset')).toBe('aurora')
    expect(wrapper.classes()).toContain('is-light')
    expect(wrapper.find('canvas').exists()).toBe(true)
    expect(wrapper.find('.core').text()).toBe('AI')
  })

  it('pauses rAF on paused prop, blur, and cleans up on unmount', async () => {
    const raf = createRafHarness()
    const wrapper = mountTracked(TxCrystalizedBall)
    await nextTick()
    expect(raf.pendingCount()).toBe(1)

    await wrapper.setProps({ paused: true })
    await nextTick()
    expect(wrapper.classes()).toContain('is-paused')
    expect(raf.pendingCount()).toBe(0)

    await wrapper.setProps({ paused: false })
    await nextTick()
    expect(raf.pendingCount()).toBe(1)

    window.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(raf.pendingCount()).toBe(0)

    wrapper.unmount()
    expect(raf.pendingCount()).toBe(0)
  })

  it('keeps dust particles bounded inside the orb across motion modes and hover swirl', () => {
    const pool = createDustPool(400, 0.5)
    expect(pool.count).toBe(400)

    const color = parseBallHex(undefined, CRYSTALIZED_BALL_PRESETS.plasma.color)
    for (const motion of ['rise', 'fall', 'drift', 'orbit'] as const) {
      stepDustPool(pool, 0.032, {
        color,
        isDark: true,
        size: 0.72,
        strands: 6,
        crackle: 0.85,
        flares: 0.65,
        glow: 0.9,
        haze: 0.7,
        sparks: 0.6,
        fill: 0.5,
        motion,
        particleShape: 'square',
        depth: 0.6,
        twinkle: 0.5,
        speed: 1,
        dustSpeed: 1,
        sway: 0.5,
        hoverStrength: 0.9,
        pointer: { nx: 0.1, ny: 0.2, vx: 0.6, vy: -0.4, active: true },
        reducedMotion: false,
      }, 1.5)
    }

    for (let i = 0; i < pool.count; i++) {
      const r = Math.hypot(pool.x[i]!, pool.y[i]!)
      expect(r).toBeLessThanOrEqual(0.96)
    }
  })
})
