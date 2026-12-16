import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

enableAutoUnmount(afterEach)

function create2dStub(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  return {
    canvas,
    imageSmoothingEnabled: false,
    fillStyle: '#000000',
    clearRect() {},
    drawImage() {},
    fillRect() {},
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    fill() {},
    getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
    putImageData() {},
    createPattern: () => ({}),
    setTransform() {},
  } as unknown as CanvasRenderingContext2D
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

describe('optional peer "three" resilience', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
      return type === '2d' ? create2dStub(this) : null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  })

  afterEach(() => {
    vi.doUnmock('three')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('imports root and surface-provider entries cleanly without "three" installed', async () => {
    vi.doMock('three', () => {
      throw Object.assign(new Error('Cannot find package \'three\''), { code: 'ERR_MODULE_NOT_FOUND' })
    })

    const root = await import('../../index')
    const surface = await import('../../surface-provider')

    expect(root.TxImageGeneration).toBeDefined()
    expect(root.TxSurfaceProvider).toBeDefined()
    expect(root.imageGenerationPresets).toBeDefined()
    expect(surface.registerTuffexFxSurface).toBeTypeOf('function')
  }, 30_000)

  it('rejects loadThree() and throws from withSharedRenderer() with actionable diagnostics when "three" is missing', async () => {
    vi.doMock('three', () => {
      throw Object.assign(new Error('Cannot find package \'three\''), { code: 'ERR_MODULE_NOT_FOUND' })
    })

    const renderer = await import('../src/engine/renderer')

    expect(renderer.isThreeLoaded()).toBe(false)
    await expect(renderer.loadThree()).rejects.toThrow(/Optional peer dependency "three"/)
    expect(() => renderer.withSharedRenderer(s => s)).toThrow(/Optional peer dependency "three"/)
  })

  it('mounts TxImageGeneration gracefully without "three" and warns only once', async () => {
    vi.doMock('three', () => {
      throw Object.assign(new Error('Cannot find package \'three\''), { code: 'ERR_MODULE_NOT_FOUND' })
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { TxImageGeneration } = await import('../index')

    const first = mount(TxImageGeneration, {
      props: { theme: 'dark', preset: 'pixels-organic' },
      slots: { default: '<div class="fallback-card">safe surface</div>' },
    })
    await flushPromises()

    expect(first.find('.image-gen-root').exists()).toBe(true)
    expect(first.find('.fallback-card').text()).toBe('safe surface')
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('Optional peer dependency "three"')

    // Mounting a second card degrades cleanly without repeating the warning.
    const second = mount(TxImageGeneration, {
      props: { theme: 'light', paused: true },
      slots: { default: '<div class="fallback-card-2">second</div>' },
    })
    await flushPromises()
    expect(warnSpy).toHaveBeenCalledTimes(1)

    first.unmount()
    second.unmount()
  })
})
