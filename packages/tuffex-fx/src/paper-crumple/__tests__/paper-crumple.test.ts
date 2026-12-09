import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPaperMesh, parsePaperHex } from '../src/engine'
import TxPaperCrumple from '../src/TxPaperCrumple.vue'

class ObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): never[] {
    return []
  }
}

const mountedWrappers: Array<{ unmount: () => void }> = []
function mountTracked(...args: Parameters<typeof mount>) {
  const wrapper = mount(...args)
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ObserverStub)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  while (mountedWrappers.length > 0) mountedWrappers.pop()?.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('txPaperCrumple', () => {
  it('supports keyboard hold-to-crumple, release modes, and Escape reset', async () => {
    const wrapper = mountTracked(TxPaperCrumple, {
      props: { releaseMode: 'creased', crumpleAmount: 0.85, creaseStrength: 0.25 },
    })

    expect(wrapper.attributes('role')).toBe('button')
    expect(wrapper.attributes('tabindex')).toBe('0')

    await wrapper.trigger('keydown', { key: ' ' })
    await nextTick()
    expect(wrapper.emitted('crumple-start')).toHaveLength(1)
    expect(wrapper.attributes('data-crumple')).toBe('0.85')

    await wrapper.trigger('keyup', { key: ' ' })
    await nextTick()
    expect(wrapper.emitted('release')?.[0]).toEqual([0.25])
    expect(wrapper.attributes('data-crumple')).toBe('0.25')

    await wrapper.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(wrapper.attributes('data-crumple')).toBe('0.00')
  })

  it('respects disabled state and exposed imperative crumple/reset methods', async () => {
    const wrapper = mountTracked(TxPaperCrumple, {
      props: { disabled: true },
    })

    expect(wrapper.attributes('tabindex')).toBe('-1')
    await wrapper.trigger('pointerdown', { pointerId: 1, clientX: 50, clientY: 50 })
    expect(wrapper.emitted('crumple-start')).toBeUndefined()

    const vm = wrapper.vm as unknown as { crumple: (n?: number) => void, reset: () => void }
    vm.crumple(0.7)
    await nextTick()
    expect(wrapper.attributes('data-crumple')).toBe('0.70')
    vm.reset()
    await nextTick()
    expect(wrapper.attributes('data-crumple')).toBe('0.00')
  })

  it('builds deterministic triangulated paper meshes and parses paper back colors', () => {
    const m1 = createPaperMesh(6, 7)
    const m2 = createPaperMesh(6, 7)
    expect(m1.cols).toBe(10)
    expect(m1.rows).toBe(9)
    expect(Array.from(m1.ridge)).toEqual(Array.from(m2.ridge))
    expect(parsePaperHex('#f4f0e8', { r: 0, g: 0, b: 0 })).toEqual({ r: 244, g: 240, b: 232 })
  })
})
