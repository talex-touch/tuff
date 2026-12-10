import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { registerTxFxComponent, resetTxFxComponents } from '../../../../utils/surface-provider'
import TxSlider from '../src/TxSlider.vue'
import txSliderSource from '../src/TxSlider.vue?raw'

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

function setMainMetrics(wrapper: ReturnType<typeof mount>) {
  const main = wrapper.find('.tx-slider__main').element as HTMLElement
  main.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 28,
    width: 200,
    height: 28,
    toJSON: () => ({}),
  } as DOMRect)
}

function mockTouchBodyMetrics(wrapper: ReturnType<typeof mount>, centerX = 80) {
  const bodyEl = wrapper.find('.tx-slider__body').element as HTMLElement | undefined
  if (!bodyEl)
    return
  bodyEl.getBoundingClientRect = () => ({
    x: centerX - 18,
    y: 0,
    left: centerX - 18,
    top: 0,
    right: centerX + 18,
    bottom: 28,
    width: 36,
    height: 28,
    toJSON: () => ({}),
  } as DOMRect)
  Object.defineProperty(bodyEl, 'offsetWidth', { value: 36, configurable: true })
  Object.defineProperty(bodyEl, 'offsetHeight', { value: 28, configurable: true })
}

function pointerEvent(type: string, clientX: number, clientY = 14, extra: Record<string, unknown> = {}): Event {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX,
    clientY,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    ctrlKey: false,
  }, extra)
}

describe('txSlider', () => {
  it('clamps displayed value and formats visible value', () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 160,
        min: 10,
        max: 120,
        showValue: true,
        showTooltip: false,
        formatValue: value => `${value}%`,
      },
    })

    const input = wrapper.find('input')

    expect(input.element.value).toBe('120')
    expect(wrapper.find('.tx-slider__range').attributes('style')).toContain('width: 100%')
    expect(wrapper.find('.tx-slider__value').text()).toBe('120%')
  })

  it('emits clamped input and change values', async () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 20,
        min: 0,
        max: 100,
        step: 5,
        showTooltip: false,
      },
    })

    const input = wrapper.find('input')
    await input.setValue('140')
    await input.trigger('change')

    expect(wrapper.emitted('update:modelValue')?.[0][0]).toBe(100)
    expect(wrapper.emitted('change')?.[0][0]).toBe(100)
  })

  it('blocks interaction and tooltip when disabled', async () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 40,
        disabled: true,
        tooltipTrigger: 'always',
      },
    })

    await wrapper.find('input').trigger('pointerdown')
    await wrapper.find('input').setValue('60')

    expect(wrapper.classes()).toContain('is-disabled')
    expect(wrapper.find('.tx-slider__tooltip').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('shows hover tooltip with custom formatter and bottom placement', async () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 40,
        tooltipTrigger: 'hover',
        tooltipPlacement: 'bottom',
        tooltipFormatter: value => `Value ${value}`,
        tooltipMotionDuration: -20,
        tooltipMotionBlurPx: -5,
      },
    })
    setMainMetrics(wrapper)

    await wrapper.find('.tx-slider__main').trigger('pointerenter')
    await nextTick()

    const tooltip = wrapper.find('.tx-slider__tooltip')
    expect(tooltip.exists()).toBe(true)
    expect(tooltip.text()).toBe('Value 40')
    expect(tooltip.attributes('data-motion')).toBe('blur')
    expect(tooltip.attributes('style')).toContain('--tx-slider-tooltip-motion-duration: 0ms')
    expect(tooltip.attributes('style')).toContain('--tx-slider-tooltip-motion-blur: 0px')
    expect(tooltip.attributes('style')).toContain('translateY(36px)')

    await wrapper.find('.tx-slider__main').trigger('pointerleave')
    await nextTick()
    expect(wrapper.find('.tx-slider__tooltip').exists()).toBe(false)
  })

  it('shows a non-transition tooltip when tooltipMotion is none', () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 30,
        tooltipTrigger: 'always',
        tooltipMotion: 'none',
      },
    })

    const tooltip = wrapper.find('.tx-slider__tooltip')
    expect(tooltip.exists()).toBe(true)
    expect(tooltip.attributes('data-motion')).toBe('none')
  })

  it('cleans global pointer listeners on unmount', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(TxSlider)

    expect(addSpy).toHaveBeenCalledWith('pointerup', expect.any(Function))
    expect(addSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function))
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('pointerup', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function))

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('paints from the input while the parent has not echoed the value back', async () => {
    const wrapper = mount(TxSlider, {
      props: { modelValue: 0, min: 0, max: 100, showTooltip: false, showValue: true },
    })

    await wrapper.find('input').setValue('80')

    expect(wrapper.props('modelValue')).toBe(0)
    expect(wrapper.find('.tx-slider__range').attributes('style')).toContain('width: 80%')
    expect(wrapper.find('.tx-slider__value').text()).toBe('80')
  })

  it('lets a parent that clamps the value override what was painted', async () => {
    const wrapper = mount(TxSlider, {
      props: { modelValue: 0, min: 0, max: 100, showTooltip: false, showValue: true },
    })

    await wrapper.find('input').setValue('80')
    expect(wrapper.find('.tx-slider__value').text()).toBe('80')

    await wrapper.setProps({ modelValue: 50 })
    expect(wrapper.find('.tx-slider__value').text()).toBe('50')
    expect(wrapper.find('.tx-slider__range').attributes('style')).toContain('width: 50%')
  })

  it('exposes hover and drag as classes that survive the pointer leaving the track', async () => {
    const wrapper = mount(TxSlider, { props: { modelValue: 40 } })

    await wrapper.find('.tx-slider__main').trigger('pointerenter')
    expect(wrapper.classes()).toContain('is-hovering')

    await wrapper.find('input').trigger('pointerdown')
    expect(wrapper.classes()).toContain('is-dragging')

    await wrapper.find('.tx-slider__main').trigger('pointerleave')
    expect(wrapper.classes()).not.toContain('is-hovering')
    expect(wrapper.classes()).toContain('is-dragging')

    window.dispatchEvent(new Event('pointerup'))
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-dragging')
  })

  it('never reports hover or drag while disabled', async () => {
    const wrapper = mount(TxSlider, { props: { modelValue: 40, disabled: true } })

    await wrapper.find('.tx-slider__main').trigger('pointerenter')
    await wrapper.find('input').trigger('pointerdown')

    expect(wrapper.classes()).not.toContain('is-hovering')
    expect(wrapper.classes()).not.toContain('is-dragging')
  })

  it('does not raise the keyboard focus ring for a drag-initiated focus', async () => {
    const wrapper = mount(TxSlider, { props: { modelValue: 40 } })
    const input = wrapper.find('input')

    await input.trigger('pointerdown')
    await input.trigger('focus')

    expect(wrapper.classes()).not.toContain('is-focused')
  })

  it('names the range input and surfaces aria-valuetext only when a formatter is set', () => {
    const wrapper = mount(TxSlider, {
      props: {
        modelValue: 40,
        min: 0,
        max: 100,
        ariaLabel: '音量',
        formatValue: (value: number) => `${value}%`,
      },
    })

    const input = wrapper.find('input')
    expect(input.attributes('aria-label')).toBe('音量')
    expect(input.attributes('aria-valuetext')).toBe('40%')

    const plain = mount(TxSlider, {
      props: { modelValue: 40, min: 0, max: 100 },
    })
    expect(plain.find('input').attributes('aria-valuetext')).toBeUndefined()
  })

  it('uses thumb-center fill with smooth end-cap coverage (0px at min, >10px at Value 1, thumbCenter at 50%/90%, full width at max)', async () => {
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 0, min: 0, max: 100, thumbSurface: true, showTooltip: false },
    })
    setMainMetrics(wrapper)
    const main = wrapper.find('.tx-slider__main').element as HTMLElement
    main.style.setProperty('--tx-slider-thumb-size', '36px')

    const readFillPx = () => {
      const style = wrapper.find('.tx-slider__range').attributes('style') ?? ''
      const match = style.match(/width:\s*([\d.]+)px/)
      return match ? Number(match[1]) : Number.NaN
    }

    const syncValue = async (modelValue: number) => {
      await wrapper.setProps({ active: false, modelValue })
      await wrapper.setProps({ active: true })
      await nextTick()
    }

    await syncValue(0)
    expect(readFillPx()).toBe(0)

    // Value: 1 (1% of 200px, 36px bead) ramps via easeOutCubic to ~11.35px (>10px), never a 2px sliver.
    await syncValue(1)
    expect(readFillPx()).toBeGreaterThan(10)
    expect(readFillPx()).toBeLessThan(18)

    // Midpoint (50%): exact thumbCenterPx = 100px.
    await syncValue(50)
    expect(readFillPx()).toBeCloseTo(100, 1)

    // Near-max (90%): still right at thumbCenterPx = 18 + 164 * 0.9 = 165.6px (not prematurely extended).
    await syncValue(90)
    expect(readFillPx()).toBeCloseTo(165.6, 1)

    // Max (100%): smoothly extends over final 8% to cover full 200px with zero grey stub.
    await syncValue(100)
    expect(readFillPx()).toBe(200)

    wrapper.unmount()
  })

  it('renders the pill by default and drops it on the flat path', () => {
    const pill = mount(TxSlider, { props: { modelValue: 40 } })
    expect(pill.classes()).toContain('has-surface')
    expect(pill.find('.tx-slider__surface').exists()).toBe(true)

    const flat = mount(TxSlider, { props: { modelValue: 40, thumbSurface: false } })
    expect(flat.classes()).not.toContain('has-surface')
    expect(flat.find('.tx-slider__surface').exists()).toBe(false)
  })
})

function ruleBody(source: string, selector: string, fromIndex = 0): string {
  const start = source.indexOf(selector, fromIndex)
  if (start === -1)
    throw new Error(`selector not found in source: ${selector}`)

  const open = source.indexOf('{', start)
  if (open === -1)
    throw new Error(`selector has no block: ${selector}`)

  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{')
      depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0)
        return source.slice(open + 1, i)
    }
  }
  throw new Error(`unbalanced block for selector: ${selector}`)
}

function varIn(block: string, name: string): string | null {
  const match = block.match(new RegExp(`${name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}:\\s*([^;]+);`))
  return match ? match[1]!.trim() : null
}

function shadowListOf(block: string): string[] {
  const list = block.match(/box-shadow:([^;]+);/)?.[1] ?? ''
  const items: string[] = []
  let depth = 0
  let current = ''
  for (const ch of list) {
    if (ch === '(')
      depth++
    else if (ch === ')')
      depth--
    if (ch === ',' && depth === 0) {
      items.push(current.trim())
      current = ''
    }
    else {
      current += ch
    }
  }
  items.push(current.trim())
  return items.filter(Boolean)
}

describe('txSlider pill thumb & stylesheet contracts', () => {
  const source = txSliderSource
  const base = () => ruleBody(source, '.tx-slider {')

  it('extracts the rules it claims to test', () => {
    expect(base().length).toBeGreaterThan(0)
    expect(ruleBody(source, '&__surface {').length).toBeGreaterThan(0)
    expect(ruleBody(source, '&__capsule {').length).toBeGreaterThan(0)
    expect(ruleBody(source, '&__blur {').length).toBeGreaterThan(0)
    expect(ruleBody(source, '&__css-glass {').length).toBeGreaterThan(0)
    expect(ruleBody(source, '&.is-dragging {').length).toBeGreaterThan(0)
  })

  it('keeps the 36x28 pill proportions and 999px capsule radius', () => {
    expect(varIn(base(), '--tx-slider-surface-size')).toBe('28px')
    expect(varIn(base(), '--tx-slider-height')).toBe('28px')
    expect(varIn(base(), '--tx-slider-surface-radius')).toBe('999px')
    const width = Number.parseFloat(varIn(base(), '--tx-slider-surface-width') ?? '0')
    expect(width).toBeGreaterThan(28)
    expect(width).toBeLessThanOrEqual(40)
  })

  it('wears an opaque white rest capsule with crisp rim, top highlight, and 1:2 shadow', () => {
    const tint = varIn(base(), '--tx-slider-surface-tint') ?? ''
    expect(tint).toBe('var(--tx-color-white, #fff)')
    expect(tint).not.toContain('--tx-color-primary')

    // Rim uses --tx-border-color mixed with slate ink so rest/hover pills remain crisp on pure white cards.
    const rim = varIn(base(), '--tx-slider-surface-rim') ?? ''
    expect(rim).toContain('--tx-border-color')
    expect(rim).toContain('rgb(15 23 42 / 0.16)')

    expect(varIn(base(), '--tx-slider-surface-highlight')).toBe('rgb(255 255 255 / 0.92)')
    expect(varIn(base(), '--tx-slider-surface-shadow')).toBe('1px 2px 8px rgb(15 23 42 / 0.14)')

    const capsule = shadowListOf(ruleBody(source, '&__capsule {'))
    expect(capsule).toEqual([
      'inset 0 0 0 1px var(--tx-slider-surface-rim)',
      'inset 0 1px 0 var(--tx-slider-surface-highlight)',
      'var(--tx-slider-surface-shadow)',
    ])
  })

  it('offers the 4-tier surface-aligned thumbVariant split and defaults to solid', () => {
    const blurBead = ruleBody(source, '&__blur {')
    expect(blurBead).toContain('backdrop-filter: blur(4px) saturate(1.25);')

    const cssGlass = ruleBody(source, '&__css-glass {')
    expect(cssGlass).toContain('backdrop-filter: blur(1.2px) saturate(1.3) brightness(var(--_g-cbr));')
    expect(varIn(base(), '--_g-cbr')).toBe('1.04')
    expect(varIn(ruleBody(source, '&.is-dark {'), '--_g-cbr')).toBe('1.1')

    expect(mount(TxSlider, { props: { modelValue: 40 } }).classes()).toContain('is-thumb-solid')
    expect(mount(TxSlider, { props: { modelValue: 40, thumbVariant: 'refraction' } }).classes()).toContain('is-thumb-refraction')
    expect(mount(TxSlider, { props: { modelValue: 40, thumbVariant: 'glass' } }).classes()).toContain('is-thumb-glass')
    expect(mount(TxSlider, { props: { modelValue: 40, thumbVariant: 'blur' } }).classes()).toContain('is-thumb-blur')
    expect(mount(TxSlider, { props: { modelValue: 40, thumbVariant: 'solid' } }).classes()).toContain('is-thumb-solid')

    const flat = mount(TxSlider, { props: { modelValue: 40, thumbSurface: false } })
    expect(flat.classes().some(name => name.startsWith('is-thumb-'))).toBe(false)
  })

  it('enforces mobile pan-y, overflow visible, crystal non-SVG fallback, coarse hit target, Firefox thumb reset, and high-contrast fallback', () => {
    expect(source).toContain('touch-action: pan-y;')
    expect(source).not.toContain('touch-action: none;')
    expect(source).toContain('overflow: visible;')
    expect(source).toContain('user-select: none;')
    expect(source).toContain('@media (pointer: coarse)')
    expect(source).toContain('::-moz-range-thumb')
    expect(source).toContain('@include tx-when-high-contrast')

    const sharedBead = ruleBody(source, '&__css-glass,')
    expect(sharedBead).toContain('opacity: 0;')
    expect(sharedBead).toContain('inset 0 0 0 1px var(--_g-rim)')
    expect(sharedBead).toContain('inset 0 1.5px 1px var(--_g-top)')
    expect(sharedBead).toContain('background: var(--_g-sheen);')
    expect(varIn(base(), '--_g-sheen')).toContain('linear-gradient(')
    const activeBead = ruleBody(sharedBead, '&.is-active {')
    expect(activeBead).toContain('opacity: 1;')

    const lensRule = ruleBody(source, '& .tx-slider__glass.tx-glass-surface--lens {', source.indexOf('Specificity (0,3,0)'))
    expect(lensRule).toContain('--tx-glass-lift: inherit;')

    const fallback = ruleBody(lensRule, '&:not(.is-refracting) {')
    expect(fallback).toContain('blur(1.2px)')
    expect(fallback).toContain('var(--_g-fb)')
    expect(varIn(base(), '--_g-fb')).toBe('rgb(255 255 255 / 0.18)')

    const rootReducedIdx = source.lastIndexOf('@media (prefers-reduced-motion: reduce)')
    expect(ruleBody(source, '@media (prefers-reduced-motion: reduce)', rootReducedIdx))
      .toContain('--tx-slider-hover-duration: 0ms;')
  })

  it('keeps the pill at one layout size across states and appends focus ring without dropping rim', () => {
    for (const selector of ['&.is-hovering,', '&.is-dragging {']) {
      const block = ruleBody(source, selector)
      expect(varIn(block, '--tx-slider-surface-size')).toBeNull()
      expect(varIn(block, '--tx-slider-surface-width')).toBeNull()
      expect(varIn(block, '--tx-slider-surface-opacity')).toBeNull()
    }
    expect(varIn(base(), '--tx-slider-surface-opacity')).toBe('1')
    expect(ruleBody(source, '&__surface {')).not.toContain('scale(')

    const capsule = shadowListOf(ruleBody(source, '&__capsule {'))
    const focused = shadowListOf(ruleBody(source, '&.is-focused:not(.is-dragging) .tx-slider__capsule'))
    expect(capsule).toHaveLength(3)
    expect(focused.slice(0, capsule.length)).toEqual(capsule)
    expect(focused).toHaveLength(capsule.length + 1)
    expect(focused.at(-1)).toMatch(/^0 0 0 3px var\(--tx-focus-ring-color\b/)
  })

  it('reduces the native thumb to a transparent hit area on the surface path', () => {
    expect(varIn(base(), '--tx-slider-thumb-size')).toBe('var(--tx-slider-surface-width)')
    expect(varIn(ruleBody(source, '&:not(.has-surface) {'), '--tx-slider-thumb-size')).toBe('18px')

    const thumb = ruleBody(source, '&.has-surface .tx-slider__input::-webkit-slider-thumb')
    expect(thumb).toContain('background: transparent;')
    expect(thumb).toContain('border: 0;')
    expect(thumb).toContain('box-shadow: none;')
    expect(thumb).toContain('width: var(--tx-slider-thumb-size);')
    expect(thumb).toContain('height: var(--tx-slider-height);')
  })

  it('does not let hover in/out overshoot', () => {
    const hoverEase = varIn(base(), '--tx-slider-hover-ease') ?? ''
    const bezier = hoverEase.match(/cubic-bezier\(([^)]+)\)/)
    expect(bezier).not.toBeNull()
    const [, y1, , y2] = bezier![1]!.split(',').map(Number)
    expect(y1!).toBeLessThanOrEqual(1)
    expect(y2!).toBeLessThanOrEqual(1)
  })
})

describe('txSlider Liquid Glass & useLiquidTouch motion', () => {
  beforeEach(() => {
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

  it('wires crystal-clear engine="lens" with clean rest capsule and zero per-frame box resize', async () => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false, thumbVariant: 'refraction' },
    })
    setMainMetrics(wrapper)
    await nextTick()

    const surface = wrapper.find('.tx-slider__surface')
    const capsule = wrapper.find('.tx-slider__capsule')
    const glass = wrapper.findComponent(MockGlassSurface)

    // Rest state: clean capsule visible, glass lens dormant (opacity driven by --tx-glass-lift = 0).
    expect(surface.classes()).not.toContain('is-glass-active')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(glass.exists()).toBe(true)
    expect(glass.props('engine')).toBe('lens')
    expect(glass.props('width')).toBe(36)
    expect(glass.props('height')).toBe(28)
    expect(glass.props('borderRadius')).toBe(14)
    expect(glass.props('bezel')).toBe(6)
    expect(glass.props('thickness')).toBe(15)
    expect(glass.props('ior')).toBe(1.52)
    expect(glass.props('refraction')).toBe(1.35)
    expect(glass.props('zoom')).toBe(1.1)
    expect(glass.props('dispersion')).toBe(0.025)
    expect(glass.props('rimSaturation')).toBe(1.15)
    expect(glass.props('saturation')).toBe(1.08)
    expect(glass.props('rimLight')).toBe(0.45)
    expect(glass.props('frost')).toBe(0)
    expect(glass.props('backgroundOpacity')).toBe(0)

    // Mid-drag: lens layout box stays strictly fixed (36x28) while droplet swells cleanly.
    wrapper.find('input').element.dispatchEvent(pointerEvent('pointerdown', 80))
    vi.advanceTimersByTime(120)
    window.dispatchEvent(pointerEvent('pointermove', 160))
    vi.advanceTimersByTime(120)
    await nextTick()

    expect(surface.classes()).toContain('is-glass-active')
    expect(capsule.classes()).toContain('is-hidden')
    expect(glass.props('width')).toBe(36)
    expect(glass.props('height')).toBe(28)

    window.dispatchEvent(pointerEvent('pointerup', 160))
    vi.advanceTimersByTime(800)
    await nextTick()
    expect(surface.classes()).not.toContain('is-glass-active')
    expect(capsule.classes()).not.toContain('is-hidden')

    wrapper.unmount()
  })

  it('integrates useLiquidTouch for PC hover lift/lean and ~1.22x press/drag loupe swell', async () => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false, thumbVariant: 'refraction' },
    })
    setMainMetrics(wrapper)
    await nextTick()
    mockTouchBodyMetrics(wrapper, 80)

    const inputEl = wrapper.find('input').element as HTMLElement
    const bodyEl = wrapper.find('.tx-slider__body').element as HTMLElement
    const surface = wrapper.find('.tx-slider__surface')
    const capsule = wrapper.find('.tx-slider__capsule')
    const glassEl = wrapper.find('.tx-slider__glass')

    // Idle hover: visible capsule stays opacity 1 (never vanishes on white cards!), while
    // useLiquidTouch gently lifts (--tx-glass-lift ~ 0.28) and leans toward pointer.
    inputEl.dispatchEvent(pointerEvent('pointerenter', 96, 14, { buttons: 0 }))
    vi.advanceTimersByTime(320)
    await nextTick()

    expect(surface.classes()).toContain('is-hovered')
    expect(surface.classes()).not.toContain('is-glass-active')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(glassEl.classes()).not.toContain('is-active')
    expect(Number(bodyEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)
    expect(bodyEl.style.getPropertyValue('translate')).not.toBe('')

    // Press / Drag: capsule hands off cleanly to the tall-swollen (~1.22x X, ~1.28x Y) refraction droplet.
    inputEl.dispatchEvent(pointerEvent('pointerdown', 80, 14, { buttons: 1 }))
    vi.advanceTimersByTime(400)
    await nextTick()

    expect(surface.classes()).toContain('is-glass-active')
    expect(capsule.classes()).toContain('is-hidden')
    expect(glassEl.classes()).toContain('is-active')
    expect(Number(bodyEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(1, 1)
    const [pressScaleX, pressScaleY] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
    expect(pressScaleX).toBeGreaterThanOrEqual(1.18)
    expect(pressScaleY).toBeGreaterThanOrEqual(1.24)
    expect(pressScaleY!).toBeGreaterThan(pressScaleX!)

    // Release while still hovering: returns cleanly to the visible capsule (never stuck transparent).
    window.dispatchEvent(pointerEvent('pointerup', 80, 14, { buttons: 0 }))
    vi.advanceTimersByTime(500)
    await nextTick()

    expect(surface.classes()).not.toContain('is-glass-active')
    expect(capsule.classes()).not.toContain('is-hidden')
    expect(glassEl.classes()).not.toContain('is-active')

    // Leaving completely clears inline touch styles.
    inputEl.dispatchEvent(pointerEvent('pointerleave', 0, 0, { buttons: 0 }))
    vi.advanceTimersByTime(800)
    await nextTick()

    expect(surface.classes()).not.toContain('is-glass-active')
    expect(bodyEl.style.getPropertyValue('--tx-glass-lift')).toBe('')
    expect(bodyEl.style.getPropertyValue('scale')).toBe('')

    wrapper.unmount()
  })

  it('tracks direct drag 1:1 with zero lag while springing smoothly on click-to-jump and keyboard steps', async () => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 20, min: 0, max: 100, showTooltip: false, thumbVariant: 'refraction' },
    })
    setMainMetrics(wrapper)
    await nextTick()
    const input = wrapper.find('input')
    const xOf = () => {
      const m = (wrapper.find('.tx-slider__surface').attributes('style') ?? '').match(/translate3d\(([-\d.]+)px/)
      return m ? Number(m[1]) : Number.NaN
    }

    // 1. Keyboard step (not dragging): springs smoothly rather than teleporting on frame 0.
    // Prime metrics via a quick inactive/active toggle (simulating ResizeObserver reporting layout width=200).
    await wrapper.setProps({ active: false })
    await wrapper.setProps({ active: true })
    await nextTick()
    const startX = xOf()
    expect(Number.isFinite(startX)).toBe(true)
    await input.setValue('80')
    await nextTick()
    const immediateX = xOf()
    expect(immediateX).toBeCloseTo(startX, 1)
    expect(wrapper.find('.tx-slider__surface').classes()).toContain('is-glass-active')

    vi.advanceTimersByTime(64)
    await nextTick()
    const midX = xOf()
    expect(midX).toBeGreaterThan(startX + 10)

    vi.advanceTimersByTime(600)
    await nextTick()
    const settledX = xOf()
    expect(settledX).toBeGreaterThan(midX)
    expect(wrapper.find('.tx-slider__surface').classes()).not.toContain('is-glass-active')

    // 2. Direct thumb grab & drag: updates 1:1 on the same frame with zero spring lag.
    input.element.dispatchEvent(pointerEvent('pointerdown', settledX))
    await nextTick()
    await input.setValue('50')
    await nextTick()
    const scrubbedX = xOf()
    expect(scrubbedX).toBeCloseTo(100, 1)

    window.dispatchEvent(pointerEvent('pointerup', scrubbedX))
    vi.advanceTimersByTime(600)
    await nextTick()

    // 3. Click-to-jump far from current thumb (x=100 -> x=190): springs smoothly rather than snapping on frame 0.
    input.element.dispatchEvent(pointerEvent('pointerdown', 190))
    await nextTick()
    await input.setValue('95')
    await nextTick()
    expect(xOf()).toBeCloseTo(100, 1)
    vi.advanceTimersByTime(64)
    await nextTick()
    expect(xOf()).toBeGreaterThan(120)
    window.dispatchEvent(pointerEvent('pointerup', 190))
    vi.advanceTimersByTime(600)
    await nextTick()
    expect(xOf()).toBeGreaterThan(175)
    wrapper.unmount()
  })

  it('splits solid, blur, and CSS glass cleanly without mounting TxGlassSurface and swells vertically on blur/glass', async () => {
    const cases = [
      { variant: 'solid' as const, selector: null, minX: 1.1, minY: 1.1, hidesCapsule: false, glassActive: false },
      { variant: 'blur' as const, selector: '.tx-slider__blur', minX: 1.18, minY: 1.24, hidesCapsule: true, glassActive: false },
      { variant: 'glass' as const, selector: '.tx-slider__css-glass', minX: 1.18, minY: 1.24, hidesCapsule: true, glassActive: true },
    ]

    for (const c of cases) {
      const wrapper = mount(TxSlider, {
        attachTo: document.body,
        props: { modelValue: 40, showTooltip: false, thumbVariant: c.variant },
      })
      setMainMetrics(wrapper)
      await nextTick()
      mockTouchBodyMetrics(wrapper, 80)

      expect(wrapper.findComponent(MockGlassSurface).exists()).toBe(false)
      const capsule = wrapper.find('.tx-slider__capsule')
      const surface = wrapper.find('.tx-slider__surface')
      expect(capsule.classes()).not.toContain('is-hidden')
      if (c.selector) {
        expect(wrapper.find(c.selector).exists()).toBe(true)
        expect(wrapper.find(c.selector).classes()).not.toContain('is-active')
      }
      else {
        expect(wrapper.find('.tx-slider__blur').exists()).toBe(false)
        expect(wrapper.find('.tx-slider__css-glass').exists()).toBe(false)
      }

      // Idle hover keeps opaque white capsule 100% visible across every tier.
      wrapper.find('input').element.dispatchEvent(pointerEvent('pointerenter', 92, 14, { buttons: 0 }))
      vi.advanceTimersByTime(240)
      await nextTick()
      expect(capsule.classes()).not.toContain('is-hidden')

      // Press activates blur / CSS glass bead with tall vertical swell (`pressGrowY: 0.28`),
      // while `solid` stays an opaque white capsule with subtle uniform press grow.
      wrapper.find('input').element.dispatchEvent(pointerEvent('pointerdown', 80, 14, { buttons: 1 }))
      vi.advanceTimersByTime(400)
      await nextTick()

      expect(capsule.classes().includes('is-hidden')).toBe(c.hidesCapsule)
      expect(surface.classes().includes('is-glass-active')).toBe(c.glassActive)
      if (c.selector)
        expect(wrapper.find(c.selector).classes()).toContain('is-active')

      const bodyEl = wrapper.find('.tx-slider__body').element as HTMLElement
      const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
      expect(sx).toBeGreaterThanOrEqual(c.minX)
      expect(sy).toBeGreaterThanOrEqual(c.minY)
      if (c.hidesCapsule)
        expect(sy!).toBeGreaterThan(sx!)

      window.dispatchEvent(pointerEvent('pointerup', 80, 14, { buttons: 0 }))
      vi.advanceTimersByTime(700)
      await nextTick()
      expect(capsule.classes()).not.toContain('is-hidden')
      wrapper.unmount()
    }
  })

  it('detects live DOM .dark / data-theme changes via MutationObserver and updates lens rimLight', async () => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false, thumbVariant: 'refraction' },
    })
    await nextTick()

    const glass = wrapper.findComponent(MockGlassSurface)
    expect(wrapper.classes()).not.toContain('is-dark')
    const lightRim = glass.props('rimLight') as number

    document.documentElement.classList.add('dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.classes()).toContain('is-dark')
    expect(glass.props('rimLight') as number).toBeGreaterThan(lightRim)

    document.documentElement.setAttribute('data-theme', 'light')
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-dark')

    document.documentElement.setAttribute('data-theme', 'dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.classes()).toContain('is-dark')

    wrapper.unmount()
  })

  it('never deforms or activates lens under prefers-reduced-motion: reduce', async () => {
    const matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    vi.stubGlobal('matchMedia', matchMedia)

    try {
      const wrapper = mount(TxSlider, { props: { modelValue: 40, showTooltip: false } })
      setMainMetrics(wrapper)
      await wrapper.find('input').trigger('pointerdown')
      vi.advanceTimersByTime(200)
      await nextTick()

      expect(wrapper.classes()).toContain('is-dragging')
      expect(wrapper.find('.tx-slider__surface').classes()).not.toContain('is-glass-active')
      expect((wrapper.find('.tx-slider__body').element as HTMLElement).style.getPropertyValue('scale')).toBe('')
      expect(wrapper.find('.tx-slider__surface').attributes('style') ?? '').not.toContain('scale(')

      window.dispatchEvent(new Event('pointerup'))
      await nextTick()
      wrapper.unmount()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('stops frame loops cleanly on unmount', async () => {
    const wrapper = mount(TxSlider, { props: { modelValue: 40, showTooltip: false } })
    await wrapper.find('input').trigger('pointerdown')
    vi.advanceTimersByTime(32)

    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame')
    wrapper.unmount()
    expect(cancelSpy).toHaveBeenCalled()
    cancelSpy.mockRestore()
  })
})

describe('txSlider tanh overdrag', () => {
  const xOf = (wrapper: ReturnType<typeof mount>) => {
    const match = (wrapper.find('.tx-slider__surface').attributes('style') ?? '').match(/translate3d\(([-\d.]+)px/)
    return match ? Number(match[1]) : Number.NaN
  }
  const pointerMove = (clientX: number) => window.dispatchEvent(new MouseEvent('pointermove', { clientX }))

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function pullPastTheEnd(overdrag: boolean) {
    const wrapper = mount(TxSlider, { props: { modelValue: 100, overdrag, showTooltip: false }, attachTo: document.body })
    setMainMetrics(wrapper)
    await wrapper.find('input').trigger('pointerdown')
    await nextTick()
    const rest = xOf(wrapper)
    vi.advanceTimersByTime(16)
    pointerMove(260)
    await nextTick()
    const near = xOf(wrapper) - rest
    vi.advanceTimersByTime(16)
    pointerMove(400)
    await nextTick()
    const far = xOf(wrapper) - rest
    return { wrapper, rest, near, far }
  }

  it('gives past the end with smooth tanh resistance, keeps the value clamped, and springs home on release', async () => {
    const { wrapper, rest, near, far } = await pullPastTheEnd(true)
    expect(near).toBeGreaterThan(8)
    expect(far).toBeGreaterThan(near)
    expect(far - near).toBeLessThan(near)
    expect(far).toBeLessThan(18)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    window.dispatchEvent(new Event('pointerup'))
    await nextTick()
    vi.advanceTimersByTime(16)
    await nextTick()
    expect(xOf(wrapper) - rest).toBeGreaterThan(0)
    vi.advanceTimersByTime(1000)
    await nextTick()
    expect(xOf(wrapper)).toBe(rest)
    wrapper.unmount()
  })

  it('lands at once when overdrag is turned off on the way back', async () => {
    const { wrapper, rest } = await pullPastTheEnd(true)
    window.dispatchEvent(new Event('pointerup'))
    await nextTick()
    vi.advanceTimersByTime(16)
    await nextTick()
    expect(xOf(wrapper) - rest).toBeGreaterThan(0)
    await wrapper.setProps({ overdrag: false })
    expect(xOf(wrapper)).toBe(rest)
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(xOf(wrapper)).toBe(rest)
    wrapper.unmount()
  })

  it('stops dead at the end when overdrag is off', async () => {
    const { wrapper, near, far } = await pullPastTheEnd(false)
    expect(near).toBe(0)
    expect(far).toBe(0)
    window.dispatchEvent(new Event('pointerup'))
    wrapper.unmount()
  })
})
