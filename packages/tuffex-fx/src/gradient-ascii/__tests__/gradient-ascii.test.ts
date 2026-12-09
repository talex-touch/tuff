import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { parseColorList, sampleAsciiField, sampleRamp } from '../src/engine'
import TxGradientAscii from '../src/TxGradientAscii.vue'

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

describe('txGradientAscii', () => {
  it('renders canvas and optional foreground slot with shape/theme classes', () => {
    const wrapper = mountTracked(TxGradientAscii, {
      props: { shape: 'eclipse', theme: 'light' },
      slots: { default: '<span class="hero">Hello</span>' },
    })

    expect(wrapper.attributes('data-shape')).toBe('eclipse')
    expect(wrapper.classes()).toContain('is-light')
    expect(wrapper.find('canvas').exists()).toBe(true)
    expect(wrapper.find('.hero').text()).toBe('Hello')
  })

  it('pauses rAF on paused prop, window blur, and cleans up on unmount', async () => {
    const raf = createRafHarness()
    const wrapper = mountTracked(TxGradientAscii)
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

  it('evaluates bounded scalar fields across all four shapes and parses color ramps', () => {
    for (const shape of ['horizon', 'pinch', 'rise', 'eclipse'] as const) {
      const val = sampleAsciiField(0.5, 0.5, shape, 1.2, 1, 0.5, 0.6)
      expect(val).toBeGreaterThanOrEqual(0)
      expect(val).toBeLessThanOrEqual(1)
    }

    const ramp = parseColorList(['#112233', '#ffffff'], 'atmosphere')
    expect(ramp).toHaveLength(2)
    expect(sampleRamp(ramp, 0)).toEqual({ r: 17, g: 34, b: 51 })
    expect(sampleRamp(ramp, 1)).toEqual({ r: 255, g: 255, b: 255 })
  })
})
