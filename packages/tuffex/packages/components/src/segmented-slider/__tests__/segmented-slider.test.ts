import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { registerTxFxComponent, resetTxFxComponents } from '../../../../utils/surface-provider'
import TxSegmentedSlider from '../src/TxSegmentedSlider.vue'
import sliderSource from '../src/TxSegmentedSlider.vue?raw'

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

const segments = [
  { value: 0, label: 'Small' },
  { value: 1, label: 'Medium' },
  { value: 2, label: 'Large' },
  { value: 'xl', label: 'XL' },
]

function domRect(x: number, y: number, width: number, height: number): DOMRect {
  return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) } as DOMRect
}

function pointerEvent(type: string, x: number, y: number, extra: Record<string, unknown> = {}): Event {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: x,
    clientY: y,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    ctrlKey: false,
  }, extra)
}

function mockTrackLayout(wrapper: ReturnType<typeof mount>, length = 300, vertical = false) {
  const track = wrapper.find('.tx-segmented-slider__track').element as HTMLElement
  track.getBoundingClientRect = () => (vertical
    ? domRect(20, 20, 4, length)
    : domRect(20, 20, length, 4))

  const body = wrapper.find('.tx-segmented-slider__thumb-body').element as HTMLElement | undefined
  if (body) {
    const w = vertical ? 22 : 26
    const h = vertical ? 26 : 22
    body.getBoundingClientRect = () => domRect(107, 11, w, h)
    Object.defineProperty(body, 'offsetWidth', { value: w, configurable: true })
    Object.defineProperty(body, 'offsetHeight', { value: h, configurable: true })
  }
}

describe('txSegmentedSlider', () => {
  it('renders horizontal progress, segment positions, and active state', () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 2,
        segments,
      },
    })

    const progress = wrapper.find('.tx-segmented-slider__progress')
    const items = wrapper.findAll('.tx-segmented-slider__segment')

    expect(progress.attributes('style')).toContain('width: 66.666')
    expect(items).toHaveLength(4)
    expect(items.map(item => item.element.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON', 'BUTTON'])
    expect(items[0]?.attributes('type')).toBe('button')
    expect(items[0]?.attributes('role')).toBe('radio')
    expect(items[0]?.attributes('style')).toContain('left: 0%')
    expect(items[1]?.attributes('style')).toContain('left: 33.333')
    expect(items[2]?.attributes('aria-checked')).toBe('true')
    expect(items[2]?.classes()).toContain('is-active')
    expect(items[0]?.classes()).toContain('is-completed')
    expect(items[1]?.classes()).toContain('is-completed')
    expect(wrapper.text()).toContain('Large')
  })

  it('uses vertical height and bottom positions in vertical mode', () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 'xl',
        segments,
        vertical: true,
      },
    })

    const progress = wrapper.find('.tx-segmented-slider__progress')
    const items = wrapper.findAll('.tx-segmented-slider__segment')

    expect(wrapper.classes()).toContain('is-vertical')
    expect(progress.attributes('style')).toContain('height: 100%')
    expect(progress.attributes('style')).not.toContain('width:')
    expect(items[0]?.attributes('style')).toContain('bottom: 0%')
    expect(items[3]?.attributes('style')).toContain('bottom: 100%')
  })

  it('emits model and change events from segment clicks', async () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 0,
        segments,
      },
    })

    const items = wrapper.findAll('.tx-segmented-slider__segment')

    await items[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([1])
    expect(wrapper.emitted('change')?.[0]).toEqual([1])

    await items[3]?.trigger('click')
    await items[2]?.trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['xl'])
    expect(wrapper.emitted('change')?.[1]).toEqual(['xl'])
    expect(wrapper.emitted('update:modelValue')?.[2]).toEqual([2])
    expect(wrapper.emitted('change')?.[2]).toEqual([2])
  })

  it('does not emit when disabled', async () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 0,
        segments,
        disabled: true,
      },
    })

    const item = wrapper.findAll('.tx-segmented-slider__segment')[1]

    await item?.trigger('click')

    expect(wrapper.classes()).toContain('is-disabled')
    expect(item?.attributes('disabled')).toBeDefined()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('hides labels when showLabels is false', () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 0,
        segments,
        showLabels: false,
      },
    })

    expect(wrapper.find('.tx-segmented-slider__label').exists()).toBe(false)
  })

  it('auto-selects the first segment when mounted with null modelValue', () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: null,
        segments,
      },
    })

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([0])
  })

  it('names every segment via aria-label even when labels are hidden or missing', () => {
    const wrapper = mount(TxSegmentedSlider, {
      props: {
        modelValue: 1,
        showLabels: false,
        segments: [
          { value: 0, label: 'Low' },
          { value: 1, label: 'High' },
          { value: 2 },
        ],
      },
    })

    const buttons = wrapper.findAll('.tx-segmented-slider__segment')
    expect(buttons[0].attributes('aria-label')).toBe('Low')
    expect(buttons[1].attributes('aria-label')).toBe('High')
    expect(buttons[2].attributes('aria-label')).toBe('2')
  })
})

describe('txSegmentedSlider stops and keyboard', () => {
  const stopSegments = [
    { value: 's', label: 'S' },
    { value: 'm', label: 'M' },
    { value: 'l', label: 'L' },
  ]

  function mountSlider(props: Record<string, unknown> = {}) {
    return mount(TxSegmentedSlider, { props: { segments: stopSegments, modelValue: 'm', ...props } })
  }

  it('is one radio group with a single tab stop on the current value', () => {
    const wrapper = mountSlider()

    expect(wrapper.attributes('role')).toBe('radiogroup')
    expect(wrapper.attributes('aria-orientation')).toBe('horizontal')

    const stops = wrapper.findAll('.tx-segmented-slider__segment')
    expect(stops.map(stop => stop.attributes('tabindex'))).toEqual(['-1', '0', '-1'])
    expect(stops[1]?.attributes('aria-checked')).toBe('true')
    expect(stops[0]?.attributes('aria-checked')).toBe('false')
  })

  it('moves the value with the arrow keys and clamps at both ends', async () => {
    const wrapper = mountSlider()

    await wrapper.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['l'])
    expect(wrapper.emitted('change')?.[0]).toEqual(['l'])

    await wrapper.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['s'])

    await wrapper.trigger('keydown', { key: 'Home' })
    await wrapper.setProps({ modelValue: 's' })
    await wrapper.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('update:modelValue')).toHaveLength(3)

    await wrapper.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['l'])
  })

  it('reverses the arrow axis when stacked vertically', async () => {
    const wrapper = mountSlider({ vertical: true })

    expect(wrapper.attributes('aria-orientation')).toBe('vertical')
    await wrapper.trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['l'])

    await wrapper.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['s'])
  })

  it('ignores the keyboard while disabled', async () => {
    const wrapper = mountSlider({ disabled: true })

    await wrapper.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.findAll('.tx-segmented-slider__segment').map(s => s.attributes('tabindex')))
      .toEqual(['-1', '-1', '-1'])
  })

  it('draws round stops rather than a bare border stroke', () => {
    const source = sliderSource
    const dot = source.slice(source.indexOf('&__dot {'))
    expect(dot.slice(0, dot.indexOf('}'))).toContain('display: block')
  })
})

describe('txSegmentedSlider Liquid Glass & mobile scrubbing', () => {
  beforeEach(() => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    })
  })

  afterEach(() => {
    resetTxFxComponents()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.documentElement.classList.remove('dark', 'light')
    document.documentElement.removeAttribute('data-theme')
    document.body.classList.remove('dark', 'light')
    document.body.removeAttribute('data-theme')
  })

  it('defaults to solid and configures refraction 26x22 rest capsule + fixed-box engine="lens" droplet cleanly', () => {
    expect(sliderSource).toContain('touch-action: pan-y;')
    expect(sliderSource).toContain('touch-action: pan-x;')
    expect(sliderSource).not.toContain('touch-action: none;')
    expect(sliderSource).toContain('@media (pointer: coarse)')
    expect(sliderSource).toContain('@include tx-when-high-contrast')
    expect(sliderSource).toContain('blur(4px) saturate(1.25)')
    expect(sliderSource).toContain('blur(1.2px) saturate(1.3) brightness(var(--_g-cbr))')
    expect(sliderSource).toContain('blur(1.2px) saturate(1.25) brightness(var(--_g-br))')
    expect(sliderSource).toContain('& .tx-segmented-slider__glass.tx-glass-surface--lens {')
    expect(sliderSource).toContain('--tx-glass-lift: inherit;')
    const sharedStart = sliderSource.indexOf('&__css-glass,')
    const activeIdx = sliderSource.indexOf('&.is-active {', sharedStart)
    expect(activeIdx).toBeGreaterThan(sharedStart)
    expect(sliderSource.slice(activeIdx, sliderSource.indexOf('}', activeIdx))).toContain('opacity: 1;')

    const defaultWrapper = mount(TxSegmentedSlider, {
      props: { modelValue: 1, segments },
    })
    expect(defaultWrapper.classes()).toContain('is-thumb-solid')
    expect(defaultWrapper.findComponent(MockGlassSurface).exists()).toBe(false)
    defaultWrapper.unmount()

    const wrapper = mount(TxSegmentedSlider, {
      props: { modelValue: 1, segments, thumbVariant: 'refraction' },
    })

    expect(wrapper.classes()).toContain('is-thumb-refraction')
    const thumb = wrapper.find('.tx-segmented-slider__thumb')
    const capsule = wrapper.find('.tx-segmented-slider__capsule')
    expect(thumb.exists()).toBe(true)
    expect(thumb.classes()).not.toContain('is-active')
    expect(capsule.exists()).toBe(true)
    expect(capsule.classes()).not.toContain('is-hidden')

    const glass = wrapper.findComponent(MockGlassSurface)
    expect(glass.exists()).toBe(true)
    expect(glass.props('engine')).toBe('lens')
    expect(glass.props('width')).toBe(26)
    expect(glass.props('height')).toBe(22)
    expect(glass.props('borderRadius')).toBe(11)
    expect(glass.props('bezel')).toBe(5.5)
    expect(glass.props('thickness')).toBe(14)
    expect(glass.props('ior')).toBe(1.52)
    expect(glass.props('refraction')).toBe(1.35)
    expect(glass.props('zoom')).toBe(1.1)
    expect(glass.props('dispersion')).toBe(0.025)
    expect(glass.props('rimSaturation')).toBe(1.15)
    expect(glass.props('saturation')).toBe(1.08)
    expect(glass.props('rimLight')).toBe(0.45)
    expect(glass.props('frost')).toBe(0)
    expect(glass.props('backgroundOpacity')).toBe(0)

    const verticalWrapper = mount(TxSegmentedSlider, {
      props: { modelValue: 1, segments, vertical: true, thumbVariant: 'refraction' },
    })
    const verticalGlass = verticalWrapper.findComponent(MockGlassSurface)
    expect(verticalGlass.props('width')).toBe(22)
    expect(verticalGlass.props('height')).toBe(26)
    expect(verticalGlass.props('borderRadius')).toBe(11)

    verticalWrapper.unmount()
    wrapper.unmount()
  })

  it('swells taller vertically (pressGrowY: 0.34) on press/flight and keeps opaque rest capsule on idle hover', async () => {
    const model = ref<number | string>(0)
    const wrapper = mount({
      setup() {
        return () => h(TxSegmentedSlider, {
          'modelValue': model.value,
          'onUpdate:modelValue': (v: number | string) => { model.value = v },
          segments,
          'thumbVariant': 'refraction',
        })
      },
    }, { attachTo: document.body })

    const slider = wrapper.findComponent(TxSegmentedSlider)
    mockTrackLayout(slider, 300, false)
    await nextTick()

    const trackEl = slider.find('.tx-segmented-slider__track').element as HTMLElement
    const bodyEl = slider.find('.tx-segmented-slider__thumb-body').element as HTMLElement
    const thumb = slider.find('.tx-segmented-slider__thumb')
    const capsule = slider.find('.tx-segmented-slider__capsule')

    // Idle hover: lifts/leans gently via useLiquidTouch while keeping the opaque white rest capsule visible.
    trackEl.dispatchEvent(pointerEvent('pointerenter', 130, 22, { buttons: 0 }))
    vi.advanceTimersByTime(320)
    await nextTick()
    expect(thumb.classes()).toContain('is-hovered')
    expect(thumb.classes()).not.toContain('is-active')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(Number(bodyEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)

    // Press crossfades capsule -> tall-swollen (~1.22x X, ~1.34x Y -> ~29.5px tall) refraction droplet.
    trackEl.dispatchEvent(pointerEvent('pointerdown', 20, 22, { buttons: 1 }))
    vi.advanceTimersByTime(400)
    await nextTick()
    expect(thumb.classes()).toContain('is-active')
    expect(thumb.classes()).toContain('is-glass-active')
    expect(capsule.classes()).toContain('is-hidden')
    const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
    expect(sx).toBeGreaterThanOrEqual(1.18)
    expect(sy).toBeGreaterThanOrEqual(1.3)
    expect(sy!).toBeGreaterThan(sx!)

    window.dispatchEvent(pointerEvent('pointerup', 20, 22, { buttons: 0 }))
    trackEl.dispatchEvent(pointerEvent('pointerleave', 0, 0, { buttons: 0 }))
    await nextTick()
    vi.advanceTimersByTime(700)
    await nextTick()
    expect(thumb.classes()).not.toContain('is-active')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(bodyEl.style.getPropertyValue('--tx-glass-lift')).toBe('')

    // Clicking last segment springs smoothly across track.
    await slider.findAll('.tx-segmented-slider__segment')[3]!.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(64)
    await nextTick()
    expect(slider.classes()).toContain('is-springing')
    expect(thumb.classes()).toContain('is-active')
    expect(capsule.classes()).toContain('is-hidden')

    vi.advanceTimersByTime(700)
    await nextTick()
    expect(slider.classes()).not.toContain('is-springing')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(model.value).toBe('xl')

    wrapper.unmount()
  })

  it('splits solid, blur, and CSS glass tiers cleanly without mounting TxGlassSurface', async () => {
    const cases = [
      { variant: 'solid' as const, selector: null, minX: 1.1, minY: 1.1, hidesCapsule: false, glassActive: false },
      { variant: 'blur' as const, selector: '.tx-segmented-slider__blur', minX: 1.18, minY: 1.3, hidesCapsule: true, glassActive: false },
      { variant: 'glass' as const, selector: '.tx-segmented-slider__css-glass', minX: 1.18, minY: 1.3, hidesCapsule: true, glassActive: true },
    ]

    for (const c of cases) {
      const wrapper = mount(TxSegmentedSlider, {
        attachTo: document.body,
        props: { modelValue: 1, segments, thumbVariant: c.variant },
      })
      mockTrackLayout(wrapper, 300, false)
      await nextTick()

      expect(wrapper.classes()).toContain(`is-thumb-${c.variant}`)
      expect(wrapper.findComponent(MockGlassSurface).exists()).toBe(false)

      const thumb = wrapper.find('.tx-segmented-slider__thumb')
      const capsule = wrapper.find('.tx-segmented-slider__capsule')
      const trackEl = wrapper.find('.tx-segmented-slider__track').element as HTMLElement
      expect(capsule.classes()).not.toContain('is-hidden')

      if (c.selector) {
        expect(wrapper.find(c.selector).exists()).toBe(true)
        expect(wrapper.find(c.selector).classes()).not.toContain('is-active')
      }
      else {
        expect(wrapper.find('.tx-segmented-slider__blur').exists()).toBe(false)
        expect(wrapper.find('.tx-segmented-slider__css-glass').exists()).toBe(false)
      }

      // Hover keeps rest capsule 100% visible.
      trackEl.dispatchEvent(pointerEvent('pointerenter', 120, 22, { buttons: 0 }))
      vi.advanceTimersByTime(240)
      await nextTick()
      expect(capsule.classes()).not.toContain('is-hidden')

      // Press activates blur / CSS glass with tall vertical swell (`pressGrowY: 0.34`).
      trackEl.dispatchEvent(pointerEvent('pointerdown', 120, 22, { buttons: 1 }))
      vi.advanceTimersByTime(400)
      await nextTick()

      expect(capsule.classes().includes('is-hidden')).toBe(c.hidesCapsule)
      expect(thumb.classes().includes('is-active')).toBe(c.hidesCapsule)
      expect(thumb.classes().includes('is-glass-active')).toBe(c.glassActive)
      if (c.selector)
        expect(wrapper.find(c.selector).classes()).toContain('is-active')

      const bodyEl = wrapper.find('.tx-segmented-slider__thumb-body').element as HTMLElement
      const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
      expect(sx).toBeGreaterThanOrEqual(c.minX)
      expect(sy).toBeGreaterThanOrEqual(c.minY)
      if (c.hidesCapsule)
        expect(sy!).toBeGreaterThan(sx!)

      window.dispatchEvent(pointerEvent('pointerup', 120, 22, { buttons: 0 }))
      vi.advanceTimersByTime(700)
      await nextTick()
      expect(capsule.classes()).not.toContain('is-hidden')
      wrapper.unmount()
    }
  })

  it('yields vertical mobile touch pan to scrolling and captures horizontal touch scrubbing with edge rubberband', async () => {
    const model = ref<number | string>(0)
    const wrapper = mount({
      setup() {
        return () => h(TxSegmentedSlider, {
          'modelValue': model.value,
          'onUpdate:modelValue': (v: number | string) => { model.value = v },
          segments,
          'thumbVariant': 'refraction',
        })
      },
    }, { attachTo: document.body })

    const slider = wrapper.findComponent(TxSegmentedSlider)
    mockTrackLayout(slider, 300, false)
    await nextTick()

    const trackEl = slider.find('.tx-segmented-slider__track').element as HTMLElement

    // 1. Vertical touch pan yields to native page scrolling.
    trackEl.dispatchEvent(pointerEvent('pointerdown', 60, 22, { pointerType: 'touch', pointerId: 4 }))
    window.dispatchEvent(pointerEvent('pointermove', 62, 56, { pointerType: 'touch', pointerId: 4 }))
    await nextTick()
    expect(slider.classes()).not.toContain('is-dragging')
    window.dispatchEvent(pointerEvent('pointercancel', 62, 56, { pointerType: 'touch', pointerId: 4 }))

    // 2. Horizontal touch drag captures 1:1 scrubbing + tanh rubberband past right edge and commits 'xl'.
    trackEl.dispatchEvent(pointerEvent('pointerdown', 60, 22, { pointerType: 'touch', pointerId: 5 }))
    window.dispatchEvent(pointerEvent('pointermove', 95, 23, { pointerType: 'touch', pointerId: 5 }))
    await nextTick()
    expect(slider.classes()).toContain('is-dragging')

    window.dispatchEvent(pointerEvent('pointermove', 420, 23, { pointerType: 'touch', pointerId: 5 }))
    await nextTick()
    const thumbStyle = slider.find('.tx-segmented-slider__thumb').attributes('style') ?? ''
    expect(thumbStyle).toContain('left: 100%')
    const rubberMatch = thumbStyle.match(/calc\(-50% \+ ([\d.]+)px\)/)
    const rubberPx = Number(rubberMatch?.[1] ?? 0)
    expect(rubberPx).toBeGreaterThan(2)
    expect(rubberPx).toBeLessThanOrEqual(10)

    window.dispatchEvent(pointerEvent('pointerup', 420, 23, { pointerType: 'touch', pointerId: 5 }))
    vi.advanceTimersByTime(600)
    await nextTick()
    expect(slider.classes()).not.toContain('is-dragging')
    expect(model.value).toBe('xl')

    wrapper.unmount()
  })

  it('observes DOM .dark / data-theme and stays instant under prefers-reduced-motion: reduce', async () => {
    const wrapper = mount(TxSegmentedSlider, {
      attachTo: document.body,
      props: { modelValue: 0, segments, thumbVariant: 'refraction' },
    })
    await nextTick()

    const glass = wrapper.findComponent(MockGlassSurface)
    const lightRim = glass.props('rimLight') as number
    document.documentElement.classList.add('dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.classes()).toContain('is-dark')
    expect(glass.props('rimLight') as number).toBeGreaterThan(lightRim)
    wrapper.unmount()

    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList)

    const reduced = mount(TxSegmentedSlider, {
      attachTo: document.body,
      props: { modelValue: 0, segments },
    })
    mockTrackLayout(reduced, 300, false)
    await reduced.setProps({ modelValue: 'xl' })
    await nextTick()

    expect(reduced.classes()).not.toContain('is-springing')
    expect(reduced.find('.tx-segmented-slider__thumb').classes()).not.toContain('is-active')
    expect(reduced.find('.tx-segmented-slider__progress').attributes('style')).toContain('width: 100%')
    reduced.unmount()
  })
})
