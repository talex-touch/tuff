import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Button from '../src/button.vue'

const vibrateMock = vi.hoisted(() => vi.fn())

vi.mock('../../../../utils/vibrate', () => ({
  useVibrate: vibrateMock,
}))

beforeEach(() => {
  vibrateMock.mockClear()
})

describe('txButton', () => {
  it('renders correctly', () => {
    const wrapper = mount(Button, {
      slots: {
        default: 'Test Button',
      },
    })

    expect(wrapper.text()).toBe('Test Button')
    expect(wrapper.classes()).toContain('tx-button')
  })

  it('keeps explicit caller props, attrs, classes, and slot content on the native control', () => {
    const wrapper = mount(Button, {
      props: {
        variant: 'danger',
        size: 'lg',
        block: true,
        nativeType: 'submit',
      },
      attrs: {
        class: 'caller-action',
        'aria-label': 'Remove selected item',
        'data-testid': 'remove-action',
      },
      slots: {
        default: 'Remove',
      },
    })

    expect(wrapper.attributes('type')).toBe('submit')
    expect(wrapper.attributes('aria-label')).toBe('Remove selected item')
    expect(wrapper.attributes('data-testid')).toBe('remove-action')
    expect(wrapper.classes()).toEqual(expect.arrayContaining([
      'caller-action',
      'variant-danger',
      'tx-size-lg',
      'block',
    ]))
    expect(wrapper.text()).toContain('Remove')
  })

  it('maps semantic type to variant when variant is not set', () => {
    const wrapper = mount(Button, {
      props: {
        type: 'primary',
      },
    })

    expect(wrapper.classes()).toContain('variant-primary')
  })

  it('maps text type to ghost variant', () => {
    const wrapper = mount(Button, {
      props: {
        type: 'text',
      },
    })

    expect(wrapper.classes()).toContain('variant-ghost')
    expect(wrapper.classes()).toContain('tone-text')
  })

  it('lets variant override semantic type', () => {
    const wrapper = mount(Button, {
      props: {
        variant: 'flat',
        type: 'danger',
      },
    })

    expect(wrapper.classes()).toContain('variant-flat')
    expect(wrapper.classes()).toContain('tone-danger')
    expect(wrapper.classes()).not.toContain('variant-danger')
  })

  it('maps each size to its tier class', () => {
    for (const [size, expected] of [['sm', 'tx-size-sm'], ['md', 'tx-size-md'], ['lg', 'tx-size-lg']] as const) {
      expect(mount(Button, { props: { size } }).classes()).toContain(expected)
    }

    expect(mount(Button).classes()).toContain('tx-size-md')
  })

  it('keeps published spellings rendering their original tier', () => {
    // `small` / `mini` / `large` are gone from `ButtonSize`, so no callsite in
    // this repo can produce them. Installed consumers compiled against 0.6.0
    // still emit them from plain JS, where the union is erased; dropping the
    // mapping would silently resize their buttons.
    for (const [legacy, expected] of [['small', 'tx-size-sm'], ['mini', 'tx-size-sm'], ['large', 'tx-size-lg']]) {
      const wrapper = mount(Button, { props: { size: legacy } as never })
      expect(wrapper.classes()).toContain(expected)
    }
  })

  it('falls back to the default tier for an unknown size', () => {
    expect(mount(Button, { props: { size: 'enormous' } as never }).classes()).toContain('tx-size-md')
  })

  it('renders flat variant', () => {
    const wrapper = mount(Button, {
      props: {
        variant: 'flat',
      },
    })

    expect(wrapper.classes()).toContain('variant-flat')
  })

  it('handles disabled state', () => {
    const wrapper = mount(Button, {
      props: {
        disabled: true,
      },
    })

    expect(wrapper.classes()).toContain('disabled')
    expect(wrapper.attributes('disabled')).toBeDefined()
  })

  it('handles loading state', () => {
    const wrapper = mount(Button, {
      props: {
        loading: true,
      },
    })

    expect(wrapper.classes()).toContain('loading')
    expect(wrapper.find('.tx-button__spinner').exists()).toBe(true)
  })

  it('renders loading bar for block loading variant', () => {
    const wrapper = mount(Button, {
      props: {
        block: true,
        loading: true,
        loadingVariant: 'bar',
      },
    })

    expect(wrapper.find('.tx-button__loading-layer').exists()).toBe(true)
    expect(wrapper.find('.tx-button__spinner').exists()).toBe(false)
  })

  it('emits click without haptics by default', async () => {
    const wrapper = mount(Button)

    await wrapper.trigger('click')

    expect(wrapper.emitted('click')).toHaveLength(1)
    expect(vibrateMock).not.toHaveBeenCalled()
    expect(wrapper.classes()).not.toContain('is-haptic-shake')
  })

  it('plays the configured haptic preset and visual shake when enabled', async () => {
    const wrapper = mount(Button, {
      props: {
        vibrate: true,
        vibrateType: 'medium',
      },
    })

    await wrapper.trigger('click')

    expect(vibrateMock).toHaveBeenCalledOnce()
    expect(vibrateMock).toHaveBeenCalledWith('medium')
    expect(wrapper.classes()).toContain('is-haptic-shake')
  })

  it('does not emit click when disabled', async () => {
    const wrapper = mount(Button, {
      props: {
        disabled: true,
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.emitted('click')).toBeFalsy()
  })

  it('does not emit click when loading', async () => {
    const wrapper = mount(Button, {
      props: {
        loading: true,
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.emitted('click')).toBeFalsy()
  })

  it('renders with icon', () => {
    const wrapper = mount(Button, {
      props: {
        icon: 'search',
      },
    })

    expect(wrapper.find('.tx-button__icon').exists()).toBe(true)
    expect(wrapper.find('.search').exists()).toBe(true)
  })

  it('renders circle button correctly', () => {
    const wrapper = mount(Button, {
      props: {
        circle: true,
        icon: 'edit',
      },
    })

    expect(wrapper.classes()).toContain('circle')
  })

  it('renders block circle button with regular layout', () => {
    const wrapper = mount(Button, {
      props: {
        block: true,
        circle: true,
      },
      slots: {
        default: 'Block Circle',
      },
    })

    expect(wrapper.classes()).toContain('block')
    expect(wrapper.classes()).toContain('circle')
    expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)
    expect(wrapper.text()).toContain('Block Circle')
  })

  it('renders plain button correctly', () => {
    const wrapper = mount(Button, {
      props: {
        plain: true,
        type: 'primary',
      },
    })

    expect(wrapper.classes()).toContain('plain')
    expect(wrapper.classes()).toContain('variant-primary')
  })

  it('renders round button correctly', () => {
    const wrapper = mount(Button, {
      props: {
        round: true,
      },
    })

    expect(wrapper.classes()).toContain('round')
  })

  it('renders borderless button correctly', () => {
    const wrapper = mount(Button, {
      props: {
        border: false,
      },
    })

    expect(wrapper.classes()).toContain('borderless')
  })

  it('sets correct native type', () => {
    const wrapper = mount(Button, {
      props: {
        nativeType: 'submit',
      },
    })

    expect(wrapper.attributes('type')).toBe('submit')
  })

  it('renders background progress fill and numeric readout, clamping progress to 0-100', async () => {
    const wrapper = mount(Button, {
      props: {
        variant: 'primary',
        progress: 42.4,
      },
      slots: {
        default: 'Uploading',
      },
    })

    expect(wrapper.classes()).toContain('has-progress')
    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.attributes('style')).toContain('--tx-button-progress-scale: 0.424')
    expect(wrapper.find('.tx-button__progress-fill').exists()).toBe(true)
    expect(wrapper.find('.tx-button__progress-value').text()).toContain('42%')

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeFalsy()

    await wrapper.setProps({ progress: 140 })
    expect(wrapper.attributes('style')).toContain('--tx-button-progress-scale: 1')
    expect(wrapper.find('.tx-button__progress-value').text()).toContain('100%')
    expect(wrapper.attributes('disabled')).toBeUndefined()

    await wrapper.setProps({ progress: -12 })
    expect(wrapper.attributes('style')).toContain('--tx-button-progress-scale: 0')
    expect(wrapper.find('.tx-button__progress-value').text()).toContain('0%')
  })

  it('supports custom formatProgress and hiding the progress readout via showProgress=false', async () => {
    const wrapper = mount(Button, {
      props: {
        progress: 64,
        formatProgress: p => `${p}/100`,
      },
      slots: {
        default: 'Syncing',
      },
    })

    expect(wrapper.find('.tx-button__progress-value').text()).toContain('64/100')

    await wrapper.setProps({ showProgress: false })
    expect(wrapper.find('.tx-button__progress-value').exists()).toBe(false)
    expect(wrapper.find('.tx-button__progress-fill').exists()).toBe(true)
  })

  it('transitions continuously from progress to success, warning, and error states with status glyphs', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(Button, {
        props: {
          variant: 'primary',
          progress: 78,
        },
        slots: {
          default: 'Deploying',
        },
      })

      expect(wrapper.find('.tx-button__progress-value').exists()).toBe(true)

      await wrapper.setProps({ status: 'success' })
      expect(wrapper.classes()).toEqual(expect.arrayContaining([
        'has-status',
        'is-status-success',
        'is-morphing',
      ]))
      expect(wrapper.attributes('style')).toContain('--tx-button-progress-scale: 1')
      expect(wrapper.find('.tx-button__progress-value').exists()).toBe(false)
      expect(wrapper.find('.tx-button__status-glyph.is-success').exists()).toBe(true)
      expect(wrapper.attributes('disabled')).toBeUndefined()

      vi.advanceTimersByTime(450)
      await wrapper.vm.$nextTick()
      expect(wrapper.classes()).not.toContain('is-morphing')

      await wrapper.setProps({ status: 'warning' })
      expect(wrapper.classes()).toContain('is-status-warning')
      expect(wrapper.classes()).toContain('is-morphing')
      expect(wrapper.find('.tx-button__status-glyph.is-warning').exists()).toBe(true)

      await wrapper.setProps({ status: 'error' })
      expect(wrapper.classes()).toContain('is-status-error')
      expect(wrapper.find('.tx-button__status-glyph.is-error').exists()).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })
  it('does not set inline style height when loading changes', async () => {
    const wrapper = mount(Button, {
      props: {
        loading: false,
      },
      slots: {
        default: 'Check Updates',
      },
    })

    await wrapper.setProps({ loading: true })
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ loading: false })
    await wrapper.vm.$nextTick()

    const style = wrapper.attributes('style') ?? ''
    expect(style).not.toMatch(/height:\s*\d+px/)
  })

  it('forwards spinnerVariant="spokes" to TxSpinner across inline, lead-icon, and circle buttons', () => {
    const inline = mount(Button, {
      props: { loading: true, spinnerVariant: 'spokes' },
      slots: { default: 'Save' },
    })
    expect(inline.find('.tx-button__spinner-slot .tx-spinner--spokes').exists()).toBe(true)

    const withIcon = mount(Button, {
      props: { icon: 'i-carbon-save', loading: true, spinnerVariant: 'spokes' },
      slots: { default: 'Save' },
    })
    expect(withIcon.find('.tx-button__lead.is-loading').exists()).toBe(true)
    expect(withIcon.find('.tx-button__lead .tx-spinner--spokes').exists()).toBe(true)
    expect(withIcon.find('.tx-button__spinner-slot').exists()).toBe(false)

    const circle = mount(Button, {
      props: { circle: true, icon: 'i-carbon-edit', loading: true, spinnerVariant: 'spokes' },
    })
    expect(circle.find('.tx-button__spinner.is-overlay.tx-spinner--spokes').exists()).toBe(true)
  })

  it('morphs leading icon into spinner in-place without expanding a separate spinner slot', async () => {
    const wrapper = mount(Button, {
      props: {
        icon: 'i-carbon-save',
        loading: false,
      },
      slots: {
        default: 'Save',
      },
    })

    expect(wrapper.find('.tx-button__lead').exists()).toBe(true)
    expect(wrapper.find('.tx-button__lead').classes()).not.toContain('is-loading')
    expect(wrapper.find('.tx-button__spinner').exists()).toBe(false)
    expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)

    await wrapper.setProps({ loading: true })
    expect(wrapper.find('.tx-button__lead').classes()).toContain('is-loading')
    expect(wrapper.find('.tx-button__icon.i-carbon-save').exists()).toBe(true)
    expect(wrapper.find('.tx-button__spinner.is-lead').exists()).toBe(true)
    expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)

    await wrapper.setProps({ loading: false })
    expect(wrapper.find('.tx-button__lead').classes()).not.toContain('is-loading')
    expect(wrapper.find('.tx-button__spinner').exists()).toBe(false)
  })

  it('springs inline spinner slot and button width in lockstep for long labels and unmounts slot after collapse', async () => {
    const rafQueue: FrameRequestCallback[] = []
    let now = 0
    const origRaf = window.requestAnimationFrame
    const origCaf = window.cancelAnimationFrame
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    window.cancelAnimationFrame = vi.fn()

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      let width = 0
      if (this.classList.contains('tx-button')) {
        const inner = this.querySelector('.tx-button__inner') as HTMLElement | null
        const slot = this.querySelector('.tx-button__spinner-slot')
        const rawP = inner?.style.getPropertyValue('--tx-button-spinner-p')
        const p = slot ? (rawP === '' || rawP == null ? 1 : Number.parseFloat(rawP)) : 0
        width = 112 + 24 * p
      }
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, width, height: 32, toJSON: () => ({}) } as DOMRect
    })

    const stepFrames = (count: number, dtMs = 16.666) => {
      for (let i = 0; i < count; i++) {
        const cb = rafQueue.shift()
        if (!cb)
          break
        now += dtMs
        cb(now)
      }
    }

    try {
      const wrapper = mount(Button, {
        props: { loading: false },
        slots: { default: 'Save Changes' },
      })

      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)

      await wrapper.setProps({ loading: true })
      await wrapper.vm.$nextTick()

      // Immediately pinned to pre-expand width with spinner progress starting at 0 (no 1-frame snap).
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(true)
      expect(wrapper.classes()).toContain('is-width-morphing')
      expect((wrapper.element as HTMLElement).style.width).toBe('112px')
      expect((wrapper.find('.tx-button__inner').element as HTMLElement).style.getPropertyValue('--tx-button-spinner-p')).toBe('0')

      // Mid-flight after a few frames: both width and spinner progress advance smoothly in lockstep.
      stepFrames(4)
      const midWidth = Number.parseFloat((wrapper.element as HTMLElement).style.width)
      const midP = Number.parseFloat((wrapper.find('.tx-button__inner').element as HTMLElement).style.getPropertyValue('--tx-button-spinner-p'))
      expect(midWidth).toBeGreaterThan(112)
      expect(midWidth).toBeLessThan(138)
      expect(midP).toBeGreaterThan(0)
      expect(midP).toBeLessThan(1.05)

      // Settle expand: inline width clears back to auto.
      stepFrames(60)
      await wrapper.vm.$nextTick()
      expect(wrapper.classes()).not.toContain('is-width-morphing')
      expect((wrapper.element as HTMLElement).style.width).toBe('')
      expect((wrapper.find('.tx-button__inner').element as HTMLElement).style.getPropertyValue('--tx-button-spinner-p')).toBe('')

      // Collapse back: slot stays mounted while springing 1 -> 0, then unmounts once settled.
      await wrapper.setProps({ loading: false })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(true)
      expect(wrapper.classes()).toContain('is-width-morphing')

      stepFrames(60)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)
      expect(wrapper.classes()).not.toContain('is-width-morphing')
      expect((wrapper.element as HTMLElement).style.width).toBe('')
      expect((wrapper.element as HTMLElement).style.height).toBe('')

      wrapper.unmount()
    }
    finally {
      rectSpy.mockRestore()
      perfSpy.mockRestore()
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCaf
    }
  })

  it('springs spinner slot smoothly for short min-width labels without setting inline width and handles mid-flight reversal', async () => {
    const rafQueue: FrameRequestCallback[] = []
    let now = 0
    const origRaf = window.requestAnimationFrame
    const origCaf = window.cancelAnimationFrame
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    window.cancelAnimationFrame = vi.fn()

    // Short label ("Save") hits min-width: 80px in both idle and loading states.
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('tx-button') ? 80 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, width, height: 32, toJSON: () => ({}) } as DOMRect
    })

    const stepFrames = (count: number, dtMs = 16.666) => {
      for (let i = 0; i < count; i++) {
        const cb = rafQueue.shift()
        if (!cb)
          break
        now += dtMs
        cb(now)
      }
    }

    try {
      const wrapper = mount(Button, {
        props: { loading: false },
        slots: { default: 'Save' },
      })

      await wrapper.setProps({ loading: true })
      await wrapper.vm.$nextTick()

      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(true)
      // Outer width does not change (80px -> 80px), so button stays auto-width while slot springs.
      expect(wrapper.classes()).not.toContain('is-width-morphing')
      expect((wrapper.element as HTMLElement).style.width).toBe('')

      stepFrames(5)
      const inner = wrapper.find('.tx-button__inner').element as HTMLElement
      const midP = Number.parseFloat(inner.style.getPropertyValue('--tx-button-spinner-p'))
      expect(midP).toBeGreaterThan(0.1)
      expect(midP).toBeLessThan(1)

      // Interrupt mid-flight: reverse loading back to false without snapping to 0.
      await wrapper.setProps({ loading: false })
      await wrapper.vm.$nextTick()
      const reversedStartP = Number.parseFloat(inner.style.getPropertyValue('--tx-button-spinner-p'))
      expect(reversedStartP).toBeCloseTo(midP, 2)
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(true)

      stepFrames(60)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)

      wrapper.unmount()
    }
    finally {
      rectSpy.mockRestore()
      perfSpy.mockRestore()
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCaf
    }
  })

  it('snaps loading state immediately without spring animation under prefers-reduced-motion', async () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(),
    }))

    try {
      const wrapper = mount(Button, {
        props: { loading: false },
        slots: { default: 'Save' },
      })

      await wrapper.setProps({ loading: true })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(true)
      expect(wrapper.classes()).not.toContain('is-width-morphing')
      expect((wrapper.element as HTMLElement).style.width).toBe('')

      await wrapper.setProps({ loading: false })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tx-button__spinner-slot').exists()).toBe(false)

      wrapper.unmount()
    }
    finally {
      window.matchMedia = origMatchMedia
    }
  })
})
