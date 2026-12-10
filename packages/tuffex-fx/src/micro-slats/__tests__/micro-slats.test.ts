import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { MICRO_SLATS_PRESETS, parseSlatHex, sampleSlatWave } from '../src/engine'
import TxMicroSlats from '../src/TxMicroSlats.vue'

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

describe('txMicroSlats', () => {
  it('renders canvas with preset metadata, custom background, and overlay slot', () => {
    const wrapper = mountTracked(TxMicroSlats, {
      props: { preset: 'storm', backgroundColor: 'transparent' },
      slots: { default: '<span class="overlay">Sea</span>' },
    })

    expect(wrapper.attributes('data-preset')).toBe('storm')
    expect((wrapper.element as HTMLElement).style.getPropertyValue('--tx-ms-bg')).toBe('transparent')
    expect(wrapper.find('canvas').exists()).toBe(true)
    expect(wrapper.find('.overlay').text()).toBe('Sea')
  })

  it('pauses rAF on paused prop, blur, and cleans up on unmount', async () => {
    const raf = createRafHarness()
    const wrapper = mountTracked(TxMicroSlats)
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

  it('evaluates bounded directional wave heights across presets and parses colors', () => {
    for (const preset of Object.values(MICRO_SLATS_PRESETS)) {
      const h = sampleSlatWave(0.25, -0.4, 2.3, preset.direction, preset.scale, preset.chop)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThanOrEqual(1)
    }

    expect(parseSlatHex('#a855f7', { r: 0, g: 0, b: 0 })).toEqual({ r: 168, g: 85, b: 247 })
    expect(parseSlatHex('not-a-color', { r: 10, g: 20, b: 30 })).toEqual({ r: 10, g: 20, b: 30 })
  })
})
