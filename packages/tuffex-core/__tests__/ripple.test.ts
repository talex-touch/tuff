import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachRipple, createRippleEffect } from '../src/controllers/ripple'

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('createRippleEffect', () => {
  it('mounts a ripple wave on pointerdown and cleans it up after duration', () => {
    vi.useFakeTimers()
    const button = document.createElement('button')
    document.body.appendChild(button)

    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      toJSON: () => ({}),
    } as DOMRect)

    const ripple = createRippleEffect({ duration: 300 })
    ripple.attach(button)

    button.dispatchEvent(new MouseEvent('pointerdown', { clientX: 60, clientY: 20, button: 0 }))
    expect(button.querySelector('.tx-ripple-container')).not.toBeNull()
    expect(button.querySelector('.tx-ripple-wave')).not.toBeNull()

    vi.advanceTimersByTime(360)
    expect(button.querySelector('.tx-ripple-container')).toBeNull()

    ripple.destroy()
  })

  it('skips ripple on disabled elements and cleans up immediately on destroy', () => {
    vi.useFakeTimers()
    const button = document.createElement('button')
    button.disabled = true
    document.body.appendChild(button)

    const teardown = attachRipple(button, { duration: 400 })
    button.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, button: 0 }))
    expect(button.querySelector('.tx-ripple-container')).toBeNull()

    button.disabled = false
    button.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, button: 0 }))
    expect(button.querySelector('.tx-ripple-container')).not.toBeNull()

    teardown()
    expect(button.querySelector('.tx-ripple-container')).toBeNull()
  })

  it('caps concurrent waves on rapid clicks and cancels WAAPI animations on eviction and destroy', () => {
    const button = document.createElement('button')
    document.body.appendChild(button)

    const cancelSpies: Array<ReturnType<typeof vi.fn>> = []
    const origAnimate = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = vi.fn(() => {
      const cancel = vi.fn()
      cancelSpies.push(cancel)
      return {
        cancel,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as Animation
    })

    try {
      const ripple = createRippleEffect({ duration: 420 })
      ripple.attach(button)

      for (let i = 0; i < 5; i++)
        button.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10 + i, clientY: 10, button: 0 }))

      // At most 2 waves stay mounted at once; the first 3 were evicted and cancelled.
      expect(button.querySelectorAll('.tx-ripple-container')).toHaveLength(2)
      expect(cancelSpies).toHaveLength(5)
      expect(cancelSpies[0]).toHaveBeenCalledTimes(1)
      expect(cancelSpies[1]).toHaveBeenCalledTimes(1)
      expect(cancelSpies[2]).toHaveBeenCalledTimes(1)
      expect(cancelSpies[3]).not.toHaveBeenCalled()
      expect(cancelSpies[4]).not.toHaveBeenCalled()

      ripple.destroy()
      expect(button.querySelectorAll('.tx-ripple-container')).toHaveLength(0)
      expect(cancelSpies[3]).toHaveBeenCalledTimes(1)
      expect(cancelSpies[4]).toHaveBeenCalledTimes(1)
    }
    finally {
      HTMLElement.prototype.animate = origAnimate
    }
  })
})
