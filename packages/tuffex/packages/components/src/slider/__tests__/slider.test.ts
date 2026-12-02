import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import TxGlassSurface from '../../glass-surface/src/TxGlassSurface.vue'
import txRadioSource from '../../radio/src/TxRadio.vue?raw'
import txRadioGroupSource from '../../radio/src/TxRadioGroup.vue?raw'
import TxSlider from '../src/TxSlider.vue'
import txSliderSource from '../src/TxSlider.vue?raw'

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
    expect(ruleBody(source, '&.is-dragging {').length).toBeGreaterThan(0)
    expect(ruleBody(txRadioSource, '&--button').length).toBeGreaterThan(0)
    expect(ruleBody(txRadioGroupSource, '.tx-radio-group__indicator-plain {').length).toBeGreaterThan(0)
  })

  it('is as tall as a Radio button and as tall as its own row', () => {
    const radioButton = ruleBody(txRadioSource, '&--button')
    const radioHeight = radioButton.match(/height:\s*(\d+px);/)?.[1]
    expect(radioHeight).toBe('28px')

    expect(varIn(base(), '--tx-slider-surface-size')).toBe(radioHeight)
    expect(varIn(base(), '--tx-slider-height')).toBe(radioHeight)
    expect(varIn(base(), '--tx-slider-surface-radius')).toBe('999px')
    const width = Number.parseFloat(varIn(base(), '--tx-slider-surface-width') ?? '0')
    expect(width).toBeGreaterThan(28)
    expect(width).toBeLessThanOrEqual(40)
  })

  it('wears a crisp rest capsule recipe with visible light-mode rim, 17% top highlight, and 1:2 shadow', () => {
    const indicator = ruleBody(txRadioGroupSource, '.tx-radio-group__indicator-plain {')

    const indicatorFill = indicator.match(/background:\s*color-mix\(in srgb, var\(--tx-bg-color-overlay[^)]*\)\s*(\d+)%/)?.[1]
    const tint = varIn(base(), '--tx-slider-surface-tint') ?? ''
    expect(indicatorFill).toBe('88')
    expect(tint).toContain('--tx-bg-color-overlay')
    expect(tint).toMatch(new RegExp(`\\b${indicatorFill}%`))
    expect(tint).not.toContain('--tx-color-primary')

    // Rim uses --tx-border-color mixed with primary ink so rest/hover pills remain crisp on pure white cards.
    const rim = varIn(base(), '--tx-slider-surface-rim') ?? ''
    expect(rim).toContain('--tx-border-color')
    expect(rim).toContain('--tx-text-color-primary')

    expect(indicator).toMatch(/inset 0 1px 0 (?:rgba\(255, 255, 255, 0\.17\)|rgb\(255 255 255 \/ 0\.17\))/)
    expect(varIn(base(), '--tx-slider-surface-highlight')).toContain('17%')
    expect(varIn(base(), '--tx-slider-surface-shadow')).toBe('1px 2px 8px rgb(15 23 42 / 0.12)')

    const capsule = shadowListOf(ruleBody(source, '&__capsule {'))
    expect(capsule).toEqual([
      'inset 0 0 0 1px var(--tx-slider-surface-rim)',
      'inset 0 1px 0 var(--tx-slider-surface-highlight)',
      'var(--tx-slider-surface-shadow)',
    ])
  })

  it('offers the Radio indicator three bodies and defaults to crystal-clear Liquid Glass', () => {
    const blur = ruleBody(source, '&.is-thumb-blur {')
    expect(varIn(blur, '--tx-slider-surface-tint')).toContain('22%')
    expect(varIn(blur, '--tx-slider-surface-blur')).toBe('8px')
    const blurCapsule = ruleBody(source, '&.is-thumb-blur .tx-slider__capsule')
    expect(blurCapsule).toContain('backdrop-filter: blur(var(--tx-slider-surface-blur)) saturate(var(--tx-slider-surface-saturate));')

    expect(mount(TxSlider, { props: { modelValue: 40 } }).classes()).toContain('is-thumb-glass')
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

    const glassRule = ruleBody(source, '& .tx-slider__glass.tx-glass-surface--lens {')
    expect(glassRule).toContain('--tx-glass-lift: inherit;')
    expect(glassRule).toContain('opacity: 0;')
    expect(glassRule).toContain('inset 0 0 0 1px rgb(15 23 42 / 0.22)')
    expect(glassRule).toContain('inset 0 1.5px 1px rgb(255 255 255 / 0.92)')
    expect(glassRule).toContain('linear-gradient(')
    const activeGlassRule = ruleBody(glassRule, '&.is-active {')
    expect(activeGlassRule).toContain('opacity: 1;')

    const fallback = ruleBody(source, '&:not(.is-refracting) {')
    expect(fallback).toContain('blur(1.2px)')
    expect(fallback).toContain('rgb(255 255 255 / 0.18)')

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
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.documentElement.classList.remove('dark', 'light')
    document.documentElement.removeAttribute('data-theme')
    document.body.classList.remove('dark', 'light')
    document.body.removeAttribute('data-theme')
  })

  it('wires crystal-clear engine="lens" with clean rest capsule and zero per-frame box resize', async () => {
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false },
    })
    setMainMetrics(wrapper)
    await nextTick()

    const surface = wrapper.find('.tx-slider__surface')
    const capsule = wrapper.find('.tx-slider__capsule')
    const glass = wrapper.findComponent(TxGlassSurface)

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
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false },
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

    // Press / Drag: capsule hands off cleanly to the swollen (~1.22x) crystal glass droplet.
    inputEl.dispatchEvent(pointerEvent('pointerdown', 80, 14, { buttons: 1 }))
    vi.advanceTimersByTime(400)
    await nextTick()

    expect(surface.classes()).toContain('is-glass-active')
    expect(capsule.classes()).toContain('is-hidden')
    expect(glassEl.classes()).toContain('is-active')
    expect(Number(bodyEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(1, 1)
    const [pressScaleX, pressScaleY] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
    expect(pressScaleX).toBeGreaterThanOrEqual(1.18)
    expect(pressScaleY).toBeGreaterThanOrEqual(1.18)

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
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 20, min: 0, max: 100, showTooltip: false },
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

  it('gives blur and solid variants smooth useLiquidTouch press swell without mounting TxGlassSurface', async () => {
    for (const [variant, minScale] of [['blur', 1.13], ['solid', 1.1]] as const) {
      const wrapper = mount(TxSlider, {
        attachTo: document.body,
        props: { modelValue: 40, showTooltip: false, thumbVariant: variant },
      })
      setMainMetrics(wrapper)
      await nextTick()
      mockTouchBodyMetrics(wrapper, 80)

      expect(wrapper.findComponent(TxGlassSurface).exists()).toBe(false)
      wrapper.find('input').element.dispatchEvent(pointerEvent('pointerdown', 80, 14, { buttons: 1 }))
      vi.advanceTimersByTime(400)
      await nextTick()

      const bodyEl = wrapper.find('.tx-slider__body').element as HTMLElement
      const [sx, sy] = bodyEl.style.getPropertyValue('scale').split(' ').map(Number)
      expect(sx).toBeGreaterThanOrEqual(minScale)
      expect(sy).toBeGreaterThanOrEqual(minScale)

      window.dispatchEvent(pointerEvent('pointerup', 80, 14, { buttons: 0 }))
      vi.advanceTimersByTime(700)
      wrapper.unmount()
    }
  })

  it('detects live DOM .dark / data-theme changes via MutationObserver and updates lens rimLight', async () => {
    const wrapper = mount(TxSlider, {
      attachTo: document.body,
      props: { modelValue: 40, showTooltip: false },
    })
    await nextTick()

    const glass = wrapper.findComponent(TxGlassSurface)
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
