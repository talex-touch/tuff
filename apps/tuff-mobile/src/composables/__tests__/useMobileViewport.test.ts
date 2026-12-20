import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import {
  applyKeyboardHeightCssVar,
  computeKeyboardHeight,
  useMobileViewport,
} from '@/composables/useMobileViewport'

describe('useMobileViewport keyboard & foreground resume', () => {
  it('filters URL-bar jitter below 60px and reports real keyboard heights', () => {
    expect(computeKeyboardHeight(852, 818, 0)).toBe(0)
    expect(computeKeyboardHeight(852, 516, 0)).toBe(336)
    expect(computeKeyboardHeight(852, 500, 12)).toBe(340)
  })

  it('sets --tx-kb-height CSS variable and dataset attribute cleanly', () => {
    applyKeyboardHeightCssVar(312)
    expect(document.documentElement.style.getPropertyValue('--tx-kb-height')).toBe('312px')
    expect(document.documentElement.dataset.keyboardOpen).toBe('true')

    applyKeyboardHeightCssVar(0)
    expect(document.documentElement.style.getPropertyValue('--tx-kb-height')).toBe('0px')
    expect(document.documentElement.dataset.keyboardOpen).toBe('false')
  })

  it('invokes onForegroundResume when visibilityState returns to visible', () => {
    const onForegroundResume = vi.fn()
    const Host = defineComponent({
      setup() {
        useMobileViewport({ onForegroundResume })
        return () => h('div')
      },
    })

    const wrapper = mount(Host)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    expect(onForegroundResume).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('registers singleton viewport and visibility listeners once across multiple consumers and cleans up on last unmount', () => {
    const addWinSpy = vi.spyOn(window, 'addEventListener')
    const removeWinSpy = vi.spyOn(window, 'removeEventListener')
    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const removeDocSpy = vi.spyOn(document, 'removeEventListener')

    const onResumeA = vi.fn()
    const onResumeB = vi.fn()

    const HostA = defineComponent({
      setup() {
        useMobileViewport({ onForegroundResume: onResumeA })
        return () => h('div')
      },
    })
    const HostB = defineComponent({
      setup() {
        useMobileViewport({ onForegroundResume: onResumeB })
        return () => h('div')
      },
    })

    const wrapperA = mount(HostA)
    const wrapperB = mount(HostB)

    const resizeAdds = addWinSpy.mock.calls.filter(([evt]) => evt === 'resize')
    const visAdds = addDocSpy.mock.calls.filter(([evt]) => evt === 'visibilitychange')
    expect(resizeAdds).toHaveLength(1)
    expect(visAdds).toHaveLength(1)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(onResumeA).toHaveBeenCalledTimes(1)
    expect(onResumeB).toHaveBeenCalledTimes(1)

    // Unmounting first consumer keeps singleton listeners alive for second consumer
    wrapperA.unmount()
    expect(removeWinSpy.mock.calls.filter(([evt]) => evt === 'resize')).toHaveLength(0)

    document.dispatchEvent(new Event('visibilitychange'))
    expect(onResumeA).toHaveBeenCalledTimes(1)
    expect(onResumeB).toHaveBeenCalledTimes(2)

    // Unmounting last consumer tears down all singleton listeners
    wrapperB.unmount()
    expect(removeWinSpy.mock.calls.filter(([evt]) => evt === 'resize')).toHaveLength(1)
    expect(removeDocSpy.mock.calls.filter(([evt]) => evt === 'visibilitychange')).toHaveLength(1)

    addWinSpy.mockRestore()
    removeWinSpy.mockRestore()
    addDocSpy.mockRestore()
    removeDocSpy.mockRestore()
  })
})
