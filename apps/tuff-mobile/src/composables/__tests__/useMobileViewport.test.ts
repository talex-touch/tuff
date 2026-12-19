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
})
