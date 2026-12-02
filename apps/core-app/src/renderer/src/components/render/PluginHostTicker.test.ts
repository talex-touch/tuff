// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import PluginHostTicker from './PluginHostTicker.vue'
import { getHostClockSubscriberCount, resetHostClockForTests } from './useHostClock'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

describe('PluginHostTicker & useHostClock', () => {
  let rafCallbacks: FrameRequestCallback[] = []
  let rafId = 0

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'))
    rafCallbacks = []
    rafId = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return ++rafId
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    )
    resetHostClockForTests()
  })

  afterEach(() => {
    resetHostClockForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('renders countdown, elapsed, and totp-period with a single shared host clock', async () => {
    const now = Date.now()
    const countdown = mount(PluginHostTicker, {
      props: {
        ticker: {
          kind: 'countdown',
          targetEpochMs: now + 65_000,
          format: 'mm:ss',
          label: 'Focus',
          completedLabel: 'Done!'
        }
      }
    })
    const elapsed = mount(PluginHostTicker, {
      props: {
        ticker: {
          kind: 'elapsed',
          startedAtMs: now - 125_000,
          format: 'mm:ss'
        }
      }
    })
    const totp = mount(PluginHostTicker, {
      props: {
        ticker: {
          kind: 'totp-period',
          periodSec: 30
        }
      }
    })

    // Three tickers share a single rAF subscription loop
    expect(getHostClockSubscriberCount()).toBe(3)
    expect(rafCallbacks).toHaveLength(1)

    expect(countdown.find('.PluginHostTicker-Label').text()).toBe('Focus')
    expect(countdown.find('.PluginHostTicker-Value').text()).toBe('01:05')
    expect(elapsed.find('.PluginHostTicker-Value').text()).toBe('02:05')
    expect(totp.find('svg.PluginHostTicker-Ring').exists()).toBe(true)
    expect(totp.find('.PluginHostTicker-Value').text()).toBe('30s')

    // Advance 66s and fire the single rAF tick
    vi.setSystemTime(now + 66_000)
    const cb = rafCallbacks.shift()
    cb?.(66_000)
    await nextTick()

    expect(countdown.find('.PluginHostTicker-Value').text()).toBe('Done!')
    expect(countdown.classes()).toContain('is-completed')
    expect(elapsed.find('.PluginHostTicker-Value').text()).toBe('03:11')
    expect(totp.find('.PluginHostTicker-Value').text()).toBe('24s')

    countdown.unmount()
    elapsed.unmount()
    totp.unmount()
    expect(getHostClockSubscriberCount()).toBe(0)
  })

  it('uses 1Hz stepped timer instead of rAF under prefers-reduced-motion', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    )

    const now = Date.now()
    const wrapper = mount(PluginHostTicker, {
      props: {
        ticker: {
          kind: 'totp-period',
          periodSec: 30
        }
      }
    })

    expect(rafCallbacks).toHaveLength(0)
    expect(wrapper.find('.PluginHostTicker-Value').text()).toBe('30s')

    vi.setSystemTime(now + 25_000)
    vi.advanceTimersByTime(1000)
    await nextTick()

    expect(wrapper.find('.PluginHostTicker-Value').text()).toBe('4s')
    expect(wrapper.classes()).toContain('is-urgent')

    wrapper.unmount()
  })
})
