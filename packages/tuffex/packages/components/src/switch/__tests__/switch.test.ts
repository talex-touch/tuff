import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { compile } from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { registerTxFxComponent, resetTxFxComponents } from '../../../../utils/surface-provider'
import TxForm from '../../form/src/TxForm.vue'
import TxFormItem from '../../form/src/TxFormItem.vue'
import TxSwitch from '../src/TxSwitch.vue'
import { rubberBandSwitchOverdrag } from '../src/use-switch-liquid'

const MockGlassSurface = defineComponent({
  name: 'MockGlassSurface',
  props: [
    'engine', 'width', 'height', 'borderRadius', 'bezel', 'thickness',
    'ior', 'refraction', 'zoom', 'dispersion', 'rimSaturation', 'saturation',
    'rimLight', 'frost', 'backgroundOpacity',
  ],
  setup(_props, { attrs, slots }) {
    return () => h('div', { ...attrs, class: ['mock-glass-surface', attrs.class] }, slots.default?.())
  },
})

const MockTextTransformer = defineComponent({
  name: 'TxTextTransformer',
  props: {
    text: { type: [String, Number], default: '' },
    durationMs: { type: Number, default: 280 },
  },
  setup(props, { attrs }) {
    const chars = () => String(props.text).split('')
    return () => h('span', { ...attrs, class: ['tx-text-transformer', attrs.class] }, [
      h('span', { class: 'tx-text-transformer__morph' }, [
        h('span', { 'tx-morph-sr': '' }, String(props.text)),
        ...chars().map((c, idx) => h('span', { key: idx, 'tx-morph-item': '', 'aria-hidden': 'true' }, c)),
      ]),
    ])
  },
})

describe('txSwitch', () => {
  it('renders active aria state and size class', () => {
    const wrapper = mount(TxSwitch, {
      props: {
        modelValue: true,
        size: 'large',
      },
    })

    expect(wrapper.element.tagName).toBe('BUTTON')
    expect(wrapper.attributes('type')).toBe('button')
    expect(wrapper.attributes('role')).toBe('switch')
    expect(wrapper.attributes('aria-checked')).toBe('true')
    expect(wrapper.attributes('aria-disabled')).toBe('false')
    expect(wrapper.attributes('tabindex')).toBeUndefined()
    expect(wrapper.classes()).toContain('is-active')
    expect(wrapper.classes()).toContain('tuff-switch--large')
    expect(wrapper.attributes('aria-busy')).toBeUndefined()
    // The track is a child now; the root is the flex wrapper that also holds
    // the label. State classes stay on the root.
    expect(wrapper.find('.tuff-switch__track .tuff-switch__thumb').exists()).toBe(true)
  })

  it('renders no label markup when none is given', () => {
    const wrapper = mount(TxSwitch)

    expect(wrapper.find('.tuff-switch__label').exists()).toBe(false)
    expect(wrapper.classes()).not.toContain('has-label')
  })

  afterEach(() => {
    resetTxFxComponents()
  })

  it('renders a label prop natively by default and upgrades through registered text-transformer FX', () => {
    const plain = mount(TxSwitch, {
      props: { label: 'Compact mode' },
    })

    expect(plain.classes()).toContain('has-label')
    expect(plain.text()).toContain('Compact mode')
    expect(plain.findComponent({ name: 'TxTextTransformer' }).exists()).toBe(false)

    registerTxFxComponent('text-transformer', MockTextTransformer)
    const wrapper = mount(TxSwitch, {
      props: { label: 'Compact mode' },
    })

    expect(wrapper.classes()).toContain('has-label')
    expect(wrapper.text()).toContain('Compact mode')
    expect(wrapper.findComponent({ name: 'TxTextTransformer' }).exists()).toBe(true)
  })

  it('drops aria-label once a visible label names the control', () => {
    const wrapper = mount(TxSwitch, {
      props: { label: 'Compact mode', ariaLabel: 'Hidden name' },
    })

    expect(wrapper.attributes('aria-label')).toBeUndefined()

    const slotted = mount(TxSwitch, {
      props: { ariaLabel: 'Hidden name' },
      slots: { default: 'Slotted name' },
    })

    expect(slotted.attributes('aria-label')).toBeUndefined()
    expect(slotted.text()).toContain('Slotted name')
  })

  it('renders slot content directly rather than through the transformer', () => {
    const wrapper = mount(TxSwitch, {
      props: { label: 'ignored' },
      slots: { default: '<strong>Rich label</strong>' },
    })

    // Arbitrary nodes cannot be morphed as text, so the slot wins outright.
    expect(wrapper.find('.tuff-switch__label strong').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'TxTextTransformer' }).exists()).toBe(false)
  })

  it('morphs the label text when the label changes with text-transformer registered', async () => {
    registerTxFxComponent('text-transformer', MockTextTransformer)
    const wrapper = mount(TxSwitch, {
      props: { label: 'Off' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.setProps({ label: 'On' })
    await nextTick()

    // The transformer hands the label to the morph engine, which splits it into
    // aria-hidden segments behind one readable copy. That copy carrying the new
    // value is what proves the engine took the update rather than Vue re-rendering
    // the text in place.
    expect(wrapper.find('.tx-text-transformer__morph').exists()).toBe(true)
    expect(wrapper.find('[tx-morph-sr]').text()).toBe('On')
    expect(wrapper.findAll('[tx-morph-item]').length).toBeGreaterThan(0)
    expect(wrapper.findAll('[tx-morph-item]').every(item => item.attributes('aria-hidden') === 'true')).toBe(true)

    wrapper.unmount()
  })

  it('places the label before the track when labelPlacement is start', () => {
    const wrapper = mount(TxSwitch, {
      props: { label: 'Before', labelPlacement: 'start' },
    })

    expect(wrapper.element.firstElementChild?.classList.contains('tuff-switch__label')).toBe(true)

    const end = mount(TxSwitch, { props: { label: 'After' } })
    expect(end.element.firstElementChild?.classList.contains('tuff-switch__track')).toBe(true)
  })

  it('emits v-model and change events on click', async () => {
    const wrapper = mount(TxSwitch, {
      props: {
        modelValue: false,
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([true])
    expect(wrapper.emitted('change')?.[0]).toEqual([true])
  })

  it('always exposes an accessible name', () => {
    const wrapper = mount(TxSwitch)

    expect(wrapper.attributes('aria-label')).toBe('Toggle')
  })

  it('accepts a custom accessible name', () => {
    const wrapper = mount(TxSwitch, {
      props: { ariaLabel: 'Enable notifications' },
    })

    expect(wrapper.attributes('aria-label')).toBe('Enable notifications')
  })

  it('prefers aria-labelledby over aria-label when a visible label exists', () => {
    const wrapper = mount(TxSwitch, {
      props: { ariaLabelledby: 'notifications-label' },
    })

    expect(wrapper.attributes('aria-labelledby')).toBe('notifications-label')
    expect(wrapper.attributes('aria-label')).toBeUndefined()
  })

  it('does not emit events when disabled', async () => {
    const wrapper = mount(TxSwitch, {
      props: {
        disabled: true,
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.element.tagName).toBe('BUTTON')
    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.classes()).toContain('is-disabled')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.attributes('tabindex')).toBeUndefined()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('does not emit events while loading', async () => {
    const wrapper = mount(TxSwitch, {
      props: {
        modelValue: false,
        loading: true,
      },
    })

    await wrapper.trigger('click')

    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('keeps loading visually distinct from disabled', () => {
    const wrapper = mount(TxSwitch, {
      props: {
        modelValue: true,
        loading: true,
      },
    })

    expect(wrapper.classes()).toContain('is-loading')
    expect(wrapper.classes()).not.toContain('is-disabled')
    // The thumb stays on the active side so the ring marks which state is pending.
    expect(wrapper.classes()).toContain('is-active')
  })

  it('drops the busy state when loading resolves', async () => {
    const wrapper = mount(TxSwitch, {
      props: {
        modelValue: false,
        loading: true,
      },
    })

    await wrapper.setProps({ loading: false })
    await wrapper.trigger('click')

    expect(wrapper.classes()).not.toContain('is-loading')
    expect(wrapper.attributes('aria-busy')).toBeUndefined()
    expect(wrapper.attributes('disabled')).toBeUndefined()
    expect(wrapper.emitted('change')?.[0]).toEqual([true])
  })
})

describe('txSwitch thumb travel', () => {
  // jsdom lays nothing out; these rules hand the component the resting places
  // the real stylesheet gives it (10% and 50% of a 44px track).
  let sheet: HTMLStyleElement
  let originalMatchMedia: typeof window.matchMedia

  beforeEach(() => {
    sheet = document.createElement('style')
    sheet.textContent = '.tuff-switch__thumb { position: absolute; left: 4px; height: 16px; } .tuff-switch.is-active .tuff-switch__thumb { left: 22px; }'
    document.head.appendChild(sheet)
    originalMatchMedia = window.matchMedia
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    sheet.remove()
    window.matchMedia = originalMatchMedia
  })

  function thumbOf(wrapper: ReturnType<typeof mount>) {
    return wrapper.find('.tuff-switch__thumb').element as HTMLElement
  }

  it('holds the thumb where it was in the frame the state flips, then springs it home and lets go', async () => {
    const wrapper = mount(TxSwitch, { props: { modelValue: false }, attachTo: document.body })
    await nextTick()
    const thumb = thumbOf(wrapper)
    expect(thumb.style.translate).toBe('')

    await wrapper.setProps({ modelValue: true })
    await nextTick()
    // The CSS has moved it to 22px; the engine draws it back at 4px until it travels.
    expect(thumb.style.translate).toBe('-18px 0')
    expect(thumb.style.width).toBe('16px')

    vi.advanceTimersByTime(32)
    const midway = Number.parseFloat(thumb.style.translate)
    expect(midway).toBeGreaterThan(-18)
    expect(midway).toBeLessThan(0)
    // The leading end runs ahead: the thumb is longer than at rest on the way.
    expect(Number.parseFloat(thumb.style.width)).toBeGreaterThan(16)

    vi.advanceTimersByTime(2000)
    expect(thumb.style.translate).toBe('')
    expect(thumb.style.width).toBe('')
    wrapper.unmount()
  })

  it('leaves an unrendered thumb to the stylesheet and lands the first move once it shows', async () => {
    // Unrendered, `left` and `height` resolve to the authored percentages, not lengths.
    sheet.textContent = '.tuff-switch__thumb { position: absolute; left: 10%; height: 70%; } .tuff-switch.is-active .tuff-switch__thumb { left: 50%; }'
    const wrapper = mount(TxSwitch, { props: { modelValue: false }, attachTo: document.body })
    await nextTick()
    await wrapper.setProps({ modelValue: true })
    await nextTick()
    expect(thumbOf(wrapper).style.translate).toBe('')
    expect(thumbOf(wrapper).style.width).toBe('')

    // Shown again: nothing to travel from, so the next move lands where the CSS puts it.
    sheet.textContent = '.tuff-switch__thumb { position: absolute; left: 4px; height: 16px; } .tuff-switch.is-active .tuff-switch__thumb { left: 22px; }'
    await wrapper.setProps({ modelValue: false })
    await nextTick()
    expect(thumbOf(wrapper).style.translate).toBe('')
    // And the move after that travels again.
    await wrapper.setProps({ modelValue: true })
    await nextTick()
    expect(thumbOf(wrapper).style.translate).toBe('-18px 0')
    wrapper.unmount()
  })

  it('lands at once under reduced motion', async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
    const wrapper = mount(TxSwitch, { props: { modelValue: false }, attachTo: document.body })
    await nextTick()
    await wrapper.setProps({ modelValue: true })
    await nextTick()
    expect(thumbOf(wrapper).style.translate).toBe('')
    expect(thumbOf(wrapper).style.width).toBe('')
    wrapper.unmount()
  })
})

describe('txSwitch liquid surface variants (blur / glass / refraction)', () => {
  let originalMatchMedia: typeof window.matchMedia

  function pointerEvent(
    type: string,
    clientX: number,
    clientY = 14,
    extra: { pointerId?: number, pointerType?: string, button?: number, buttons?: number, isPrimary?: boolean } = {},
  ): Event {
    const evt = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      button: extra.button ?? 0,
      buttons: extra.buttons ?? (type === 'pointerup' ? 0 : 1),
    })
    Object.defineProperties(evt, {
      pointerId: { value: extra.pointerId ?? 1 },
      pointerType: { value: extra.pointerType ?? 'mouse' },
      isPrimary: { value: extra.isPrimary ?? true },
    })
    return evt
  }

  function mockSwitchRects(wrapper: ReturnType<typeof mount>, trackWidth = 52, trackHeight = 28, thumbWidth = 31, thumbHeight = 24) {
    const track = wrapper.find('.tuff-switch__track').element as HTMLElement
    const thumb = wrapper.find('.tuff-switch__thumb').element as HTMLElement
    const body = wrapper.find('.tuff-switch__body').element as HTMLElement
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: trackWidth,
      bottom: trackHeight,
      width: trackWidth,
      height: trackHeight,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(thumb, 'getBoundingClientRect').mockReturnValue({
      x: 3,
      y: 3,
      left: 3,
      top: 3,
      right: 3 + thumbWidth,
      bottom: 3 + thumbHeight,
      width: thumbWidth,
      height: thumbHeight,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
      x: 3,
      y: 3,
      left: 3,
      top: 3,
      right: 3 + thumbWidth,
      bottom: 3 + thumbHeight,
      width: thumbWidth,
      height: thumbHeight,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(body, 'offsetWidth', { configurable: true, value: thumbWidth })
    Object.defineProperty(body, 'offsetHeight', { configurable: true, value: thumbHeight })
  }

  beforeEach(() => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    originalMatchMedia = window.matchMedia
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    })
  })

  afterEach(() => {
    resetTxFxComponents()
    vi.useRealTimers()
    vi.restoreAllMocks()
    window.matchMedia = originalMatchMedia
    document.documentElement.classList.remove('dark', 'light')
    document.documentElement.removeAttribute('data-theme')
    document.body.classList.remove('dark', 'light')
    document.body.removeAttribute('data-theme')
  })

  it('keeps default variant completely free of liquid DOM and lens overhead', () => {
    const wrapper = mount(TxSwitch, { props: { modelValue: false } })
    expect(wrapper.classes()).not.toContain('tuff-switch--liquid')
    expect(wrapper.classes()).not.toContain('tuff-switch--glass')
    expect(wrapper.classes()).not.toContain('tuff-switch--refraction')
    expect(wrapper.find('.tuff-switch__capsule').exists()).toBe(false)
    expect(wrapper.find('.tuff-switch__surface').exists()).toBe(false)
    expect(wrapper.findComponent(MockGlassSurface).exists()).toBe(false)
  })

  it('renders pure CSS surfaces without TxGlassSurface SVG overhead for blur and glass variants', async () => {
    for (const variant of ['blur', 'glass'] as const) {
      const wrapper = mount(TxSwitch, {
        attachTo: document.body,
        props: { modelValue: false, variant },
      })
      await nextTick()
      mockSwitchRects(wrapper)

      expect(wrapper.classes()).toContain('tuff-switch--liquid')
      expect(wrapper.classes()).toContain(`tuff-switch--${variant}`)
      expect(wrapper.findComponent(MockGlassSurface).exists()).toBe(false)
      expect(wrapper.find(`.tuff-switch__surface--${variant}`).exists()).toBe(true)
      expect(wrapper.find('.tuff-switch__capsule').classes()).not.toContain('is-hidden')
      expect(wrapper.find('.tuff-switch__surface').classes()).not.toContain('is-active')

      // Press-and-hold crossfades into swollen surface with vertical track overhang.
      const rootEl = wrapper.element as HTMLElement
      const bodyEl = wrapper.find('.tuff-switch__body').element as HTMLElement
      rootEl.dispatchEvent(pointerEvent('pointerdown', 18, 14, { buttons: 1 }))
      vi.advanceTimersByTime(360)
      await nextTick()

      expect(wrapper.find('.tuff-switch__capsule').classes()).toContain('is-hidden')
      expect(wrapper.find(`.tuff-switch__surface--${variant}`).classes()).toContain('is-active')
      const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
      expect(sx).toBeCloseTo(1.26, 1)
      expect(sy).toBeCloseTo(33.5 / 24, 1)

      window.dispatchEvent(pointerEvent('pointerup', 18, 14, { buttons: 0 }))
      wrapper.unmount()
    }
  })

  it('mounts fixed calibrated TxGlassSurface lens with TxButton-concentric radii per size tier for refraction', async () => {
    const expectations = [
      { size: 'small' as const, trackW: 44, trackH: 24, width: 25, height: 20, radius: 7, bezel: 4.5, thickness: 12, targetH: 28 },
      { size: 'default' as const, trackW: 52, trackH: 28, width: 31, height: 24, radius: 9, bezel: 5, thickness: 13, targetH: 33.5 },
      { size: 'large' as const, trackW: 62, trackH: 34, width: 38, height: 30, radius: 11, bezel: 5.5, thickness: 14, targetH: 39.5 },
    ]

    for (const item of expectations) {
      const wrapper = mount(TxSwitch, {
        attachTo: document.body,
        props: { modelValue: false, variant: 'refraction', size: item.size },
      })
      await nextTick()
      mockSwitchRects(wrapper, item.trackW, item.trackH, item.width, item.height)

      const glass = wrapper.findComponent(MockGlassSurface)
      expect(wrapper.classes()).toContain('tuff-switch--liquid')
      expect(wrapper.classes()).toContain('tuff-switch--refraction')
      expect(wrapper.find('.tuff-switch__capsule').classes()).not.toContain('is-hidden')
      expect(wrapper.find('.tuff-switch__glass').classes()).not.toContain('is-active')
      expect(glass.exists()).toBe(true)
      expect(glass.props('engine')).toBe('lens')
      expect(glass.props('width')).toBe(item.width)
      expect(glass.props('height')).toBe(item.height)
      expect(glass.props('borderRadius')).toBe(item.radius)
      expect(glass.props('bezel')).toBe(item.bezel)
      expect(glass.props('thickness')).toBe(item.thickness)
      expect(glass.props('ior')).toBe(1.52)
      expect(glass.props('refraction')).toBe(1.35)
      expect(glass.props('zoom')).toBe(1.1)
      expect(glass.props('dispersion')).toBe(0.025)
      expect(glass.props('rimSaturation')).toBe(1.15)
      expect(glass.props('saturation')).toBe(1.08)
      expect(glass.props('rimLight')).toBe(0.45)
      expect(glass.props('frost')).toBe(0)
      expect(glass.props('backgroundOpacity')).toBe(0)

      // Press swells vertically past track height (+7px small / +8px default & large; +3.5-4px each side).
      const rootEl = wrapper.element as HTMLElement
      const bodyEl = wrapper.find('.tuff-switch__body').element as HTMLElement
      rootEl.dispatchEvent(pointerEvent('pointerdown', item.width / 2, item.height / 2, { buttons: 1 }))
      vi.advanceTimersByTime(360)
      await nextTick()
      const [, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
      expect(item.height * (sy ?? 0)).toBeCloseTo(item.targetH, 0)
      expect(item.height * (sy ?? 0)).toBeGreaterThan(item.trackH + 3.5)

      window.dispatchEvent(pointerEvent('pointerup', item.width / 2, item.height / 2, { buttons: 0 }))
      wrapper.unmount()
    }
  })

  it('keeps capsule opaque on idle hover while lifting via useLiquidTouch, then swells into clear refraction on press', async () => {
    const wrapper = mount(TxSwitch, {
      attachTo: document.body,
      props: { modelValue: false, variant: 'refraction' },
    })
    await nextTick()
    mockSwitchRects(wrapper)

    const rootEl = wrapper.element as HTMLElement
    const bodyEl = wrapper.find('.tuff-switch__body').element as HTMLElement
    const capsule = wrapper.find('.tuff-switch__capsule')
    const glassEl = wrapper.find('.tuff-switch__glass')
    const glassCmp = wrapper.findComponent(MockGlassSurface)

    // Idle hover: capsule stays 100% opaque (never vanishes on light pages), body gently lifts & leans.
    rootEl.dispatchEvent(pointerEvent('pointerenter', 26, 14, { buttons: 0 }))
    vi.advanceTimersByTime(360)
    await nextTick()

    expect(capsule.classes()).not.toContain('is-hidden')
    expect(glassEl.classes()).not.toContain('is-active')
    expect(Number(bodyEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)
    expect(bodyEl.style.getPropertyValue('translate')).not.toBe('')

    // Press-and-hold: swells X to ~1.24x and Y to ~1.55x (34px over 28px track) with zero box resize.
    rootEl.dispatchEvent(pointerEvent('pointerdown', 18, 14, { buttons: 1 }))
    vi.advanceTimersByTime(360)
    await nextTick()

    expect(wrapper.find('.tuff-switch__thumb').classes()).toContain('is-glass-active')
    expect(capsule.classes()).toContain('is-hidden')
    expect(glassEl.classes()).toContain('is-active')
    expect(glassCmp.props('width')).toBe(31)
    expect(glassCmp.props('height')).toBe(24)
    const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
    expect(sx).toBeGreaterThanOrEqual(1.22)
    expect(sy).toBeGreaterThanOrEqual(1.35)

    // Release returns cleanly to opaque capsule.
    window.dispatchEvent(pointerEvent('pointerup', 18, 14, { buttons: 0 }))
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(glassEl.classes()).not.toContain('is-active')

    rootEl.dispatchEvent(pointerEvent('pointerleave', 0, 0, { buttons: 0 }))
    vi.advanceTimersByTime(800)
    await nextTick()
    expect(bodyEl.style.getPropertyValue('--tx-glass-lift')).toBe('')
    expect(bodyEl.style.getPropertyValue('scale')).toBe('')

    wrapper.unmount()
  })

  it('supports horizontal drag-to-toggle with live color preview, tanh rubberband, and single commit without double click', async () => {
    const model = ref(false)
    const onChange = vi.fn()
    const Host = defineComponent({
      setup: () => () => h(TxSwitch, {
        'modelValue': model.value,
        'variant': 'refraction',
        'onUpdate:modelValue': (val: boolean) => { model.value = val },
        'onChange': onChange,
      }),
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await nextTick()
    mockSwitchRects(wrapper)

    const rootEl = wrapper.find('.tuff-switch').element as HTMLButtonElement
    rootEl.dispatchEvent(pointerEvent('pointerdown', 10, 14))
    // Drag past midpoint and past the right end to exercise tanh rubberband.
    window.dispatchEvent(pointerEvent('pointermove', 22, 14))
    await nextTick()

    expect(wrapper.find('.tuff-switch').classes()).toContain('is-dragging')
    expect(wrapper.find('.tuff-switch__track').attributes('style')).toContain('color-mix')
    expect(wrapper.find('.tuff-switch__thumb').attributes('style')).toContain('translate3d(')

    window.dispatchEvent(pointerEvent('pointermove', 60, 14))
    await nextTick()
    const match = (wrapper.find('.tuff-switch__thumb').attributes('style') ?? '').match(/translate3d\(([-\d.]+)px/)
    const draggedX = match ? Number(match[1]) : 0
    // Travel is 17px, rubberband caps smoothly under 5px past the end.
    expect(draggedX).toBeGreaterThan(17)
    expect(draggedX).toBeLessThan(22.1)

    window.dispatchEvent(pointerEvent('pointerup', 60, 14))
    // Synthetic click fired by browser right after pointerup must be suppressed!
    await wrapper.find('.tuff-switch').trigger('click')
    await nextTick()

    expect(model.value).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(true)

    vi.advanceTimersByTime(800)
    await nextTick()
    expect(wrapper.find('.tuff-switch__thumb').attributes('style')).toBeUndefined()

    // Dragging slightly right (not past midpoint) when off keeps it off and suppresses synthetic click.
    model.value = false
    await nextTick()
    vi.advanceTimersByTime(800)
    await nextTick()

    rootEl.dispatchEvent(pointerEvent('pointerdown', 10, 14))
    window.dispatchEvent(pointerEvent('pointermove', 15, 14))
    await nextTick()
    window.dispatchEvent(pointerEvent('pointerup', 15, 14))
    await wrapper.find('.tuff-switch').trigger('click')
    await nextTick()

    expect(model.value).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Subsequent normal click still toggles cleanly once.
    vi.advanceTimersByTime(20)
    await wrapper.find('.tuff-switch').trigger('click')
    expect(model.value).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })

  it('yields vertical touch gestures to native page scroll without toggling', async () => {
    const wrapper = mount(TxSwitch, {
      attachTo: document.body,
      props: { modelValue: false, variant: 'glass' },
    })
    await nextTick()
    mockSwitchRects(wrapper)

    const rootEl = wrapper.element as HTMLElement
    rootEl.dispatchEvent(pointerEvent('pointerdown', 18, 14, { pointerType: 'touch' }))
    window.dispatchEvent(pointerEvent('pointermove', 20, 42, { pointerType: 'touch' }))
    await nextTick()

    expect(wrapper.classes()).not.toContain('is-dragging')
    window.dispatchEvent(pointerEvent('pointerup', 20, 42, { pointerType: 'touch' }))
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    wrapper.unmount()
  })

  it('animates spring flight with liquid surface on keyboard/programmatic toggles and settles back to rest', async () => {
    const wrapper = mount(TxSwitch, {
      attachTo: document.body,
      props: { modelValue: false, variant: 'refraction' },
    })
    await nextTick()
    mockSwitchRects(wrapper)

    await wrapper.setProps({ modelValue: true })
    await nextTick()
    expect(wrapper.find('.tuff-switch__thumb').classes()).toContain('is-glass-active')
    expect(wrapper.classes()).toContain('is-morphing')

    vi.advanceTimersByTime(64)
    await nextTick()
    const midStyle = wrapper.find('.tuff-switch__thumb').attributes('style') ?? ''
    expect(midStyle).toContain('translate3d(')

    vi.advanceTimersByTime(900)
    await nextTick()
    expect(wrapper.find('.tuff-switch__thumb').classes()).not.toContain('is-glass-active')
    expect(wrapper.find('.tuff-switch__thumb').attributes('style')).toBeUndefined()

    wrapper.unmount()
  })

  it('blocks press, drag, and liquid swell when disabled, loading, or readonly', async () => {
    for (const props of [
      { modelValue: false, variant: 'refraction' as const, disabled: true },
      { modelValue: true, variant: 'glass' as const, loading: true },
      { modelValue: false, variant: 'blur' as const, disabled: true },
    ]) {
      const wrapper = mount(TxSwitch, { attachTo: document.body, props })
      await nextTick()
      mockSwitchRects(wrapper)
      const rootEl = wrapper.element as HTMLElement

      rootEl.dispatchEvent(pointerEvent('pointerdown', 10, 14))
      window.dispatchEvent(pointerEvent('pointermove', 35, 14))
      vi.advanceTimersByTime(200)
      await nextTick()

      expect(wrapper.classes()).not.toContain('is-dragging')
      expect(wrapper.find('.tuff-switch__thumb').classes()).not.toContain('is-glass-active')
      expect(wrapper.find('.tuff-switch__capsule').classes()).not.toContain('is-hidden')
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()

      window.dispatchEvent(pointerEvent('pointerup', 35, 14))
      wrapper.unmount()
    }

    // Readonly inside TxForm
    const ReadonlyHost = defineComponent({
      setup: () => () => h(TxForm, { readonly: true }, {
        default: () => h(TxFormItem, { label: 'Feature' }, {
          default: () => h(TxSwitch, { modelValue: false, variant: 'refraction' }),
        }),
      }),
    })
    const roWrapper = mount(ReadonlyHost, { attachTo: document.body })
    await nextTick()
    const sw = roWrapper.find('.tuff-switch')
    expect(sw.classes()).toContain('is-readonly')
    sw.element.dispatchEvent(pointerEvent('pointerdown', 10, 14))
    window.dispatchEvent(pointerEvent('pointermove', 40, 14))
    vi.advanceTimersByTime(200)
    await nextTick()

    expect(sw.classes()).not.toContain('is-dragging')
    expect(roWrapper.find('.tuff-switch__thumb').classes()).not.toContain('is-glass-active')
    window.dispatchEvent(pointerEvent('pointerup', 40, 14))
    roWrapper.unmount()
  })

  it('syncs dark mode live via MutationObserver and updates refraction lens saturation and rimLight', async () => {
    const wrapper = mount(TxSwitch, {
      attachTo: document.body,
      props: { modelValue: true, variant: 'refraction' },
    })
    await nextTick()

    const glass = wrapper.findComponent(MockGlassSurface)
    expect(wrapper.classes()).not.toContain('is-dark')
    expect(glass.props('saturation')).toBe(1.08)
    expect(glass.props('rimLight')).toBe(0.45)

    document.documentElement.classList.add('dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.classes()).toContain('is-dark')
    expect(glass.props('saturation')).toBe(1.14)
    expect(glass.props('rimLight')).toBe(0.65)

    document.documentElement.setAttribute('data-theme', 'light')
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.classes()).not.toContain('is-dark')
    expect(glass.props('rimLight')).toBe(0.45)

    wrapper.unmount()
  })

  it('disables swell, liquid surface, spring overshoot, and rubberband under prefers-reduced-motion: reduce', async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia

    const wrapper = mount(TxSwitch, {
      attachTo: document.body,
      props: { modelValue: false, variant: 'refraction' },
    })
    await nextTick()
    mockSwitchRects(wrapper)

    const rootEl = wrapper.element as HTMLElement
    rootEl.dispatchEvent(pointerEvent('pointerdown', 10, 14))
    window.dispatchEvent(pointerEvent('pointermove', 50, 14))
    vi.advanceTimersByTime(200)
    await nextTick()

    expect(wrapper.classes()).toContain('is-dragging')
    expect(wrapper.find('.tuff-switch__thumb').classes()).not.toContain('is-glass-active')
    expect((wrapper.find('.tuff-switch__body').element as HTMLElement).style.getPropertyValue('scale')).toBe('')
    // Clamped strictly to travel (17px) with zero rubberband overshoot.
    expect(wrapper.find('.tuff-switch__thumb').attributes('style')).toBe('transform: translate3d(17.00px, 0, 0);')

    window.dispatchEvent(pointerEvent('pointerup', 50, 14))
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([true])

    await wrapper.setProps({ modelValue: true })
    await nextTick()
    expect(wrapper.find('.tuff-switch__thumb').classes()).not.toContain('is-glass-active')
    expect(wrapper.find('.tuff-switch__thumb').attributes('style')).toBeUndefined()

    wrapper.unmount()
  })

  it('bounds rubberBandSwitchOverdrag asymptotically with tanh', () => {
    expect(rubberBandSwitchOverdrag(0)).toBe(0)
    const smallPull = rubberBandSwitchOverdrag(10)
    const bigPull = rubberBandSwitchOverdrag(100)
    expect(smallPull).toBeGreaterThan(2)
    expect(bigPull).toBeGreaterThan(smallPull)
    expect(bigPull).toBeLessThan(5.01)
    expect(rubberBandSwitchOverdrag(-10)).toBeCloseTo(-smallPull, 4)
  })

  it('satisfies TxButton radii, lens specificity, 1:2 shadow light source, and morph-gated track colour transition', () => {
    const scssPath = resolve(__dirname, '../style/index.scss')
    const rawScss = readFileSync(scssPath, 'utf8')
    const compiled = compile(scssPath, { style: 'expanded' }).css

    // 1C border-radius: zero 999px pill radius; proportional ~38% TxButton curvature across all sizes + concentric thumb.
    expect(rawScss).not.toContain('999px')
    expect(compiled).toContain('--tuff-switch-track-radius: calc(var(--tx-button-radius, 12px) * 0.75);')
    expect(compiled).toContain('--tuff-switch-thumb-radius: calc(var(--tuff-switch-track-radius) - 3px);')
    expect(compiled).toContain('--tuff-switch-track-radius: 11px;')
    expect(compiled).toContain('--tuff-switch-track-radius: 13px;')
    // Override `.tx-glass-surface--lens { --tx-glass-lift: 0 }` with higher specificity (0,3,0).
    expect(compiled).toMatch(/\.tuff-switch--liquid\s+\.tuff-switch__glass\.tx-glass-surface--lens\s*\{[\s\S]*--tx-glass-lift:\s*inherit;/)
    // Keep overflow visible on liquid track so the swollen bead overhang is never clipped.
    expect(compiled).toMatch(/\.tuff-switch--liquid\s+\.tuff-switch__track\s*\{[\s\S]*overflow:\s*visible;/)
    // Distinct blur & crystal CSS glass backdrop filters.
    expect(compiled).toContain('backdrop-filter: blur(4px) saturate(1.25);')
    expect(compiled).toContain('backdrop-filter: blur(1.2px) saturate(1.3) brightness(var(--_g-gbr));')
    // Only `.is-morphing` transitions `background-color` (hover stays immediate).
    const bgColorTransitions = [...compiled.matchAll(/([^{}]+)\{[^}]*transition[^;]*background-color[^;]*;/g)]
      .map(m => m[1]!.trim())
    expect(bgColorTransitions.length).toBeGreaterThan(0)
    expect(bgColorTransitions.every(sel => sel.includes('.is-morphing'))).toBe(true)
    // No straight-down cast shadows (`0 <y>=2px ...`) in switch stylesheet.
    expect(rawScss).not.toMatch(/(?:box-shadow|--[\w-]*cs):[^;]*(?<!inset\s)\b0\s+[2-9](?:\.\d+)?px\b/)
  })
})
