import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { registerTxFxComponent, resetTxFxComponents } from '../../../../utils/surface-provider'
import TxRadio from '../src/TxRadio.vue'
import TxRadioGroup from '../src/TxRadioGroup.vue'

const MockGlassSurface = defineComponent({
  name: 'MockGlassSurface',
  props: [
    'engine', 'width', 'height', 'borderRadius', 'bezel', 'thickness',
    'ior', 'refraction', 'zoom', 'dispersion', 'rimSaturation', 'saturation',
    'rimLight', 'frost', 'backgroundOpacity',
  ],
  setup(_props, { slots }) {
    return () => h('div', { class: 'mock-glass-surface' }, slots.default?.())
  },
})

const here = dirname(fileURLToPath(import.meta.url))
const groupSfcSource = readFileSync(resolve(here, '../src/TxRadioGroup.vue'), 'utf8')
const radioSfcSource = readFileSync(resolve(here, '../src/TxRadio.vue'), 'utf8')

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

interface MockButtonLayout {
  value: string
  label: string
  left: number
  width: number
}

function setupGroupLayout(wrapper: ReturnType<typeof mount>, buttons: MockButtonLayout[]) {
  const root = wrapper.element as HTMLElement
  const totalWidth = Math.max(200, ...buttons.map(b => b.left + b.width + 6))
  root.getBoundingClientRect = () => domRect(100, 50, totalWidth, 36)
  Object.defineProperty(root, 'clientLeft', { value: 1, configurable: true })
  Object.defineProperty(root, 'clientTop', { value: 1, configurable: true })
  Object.defineProperty(root, 'clientWidth', { value: totalWidth - 2, configurable: true })
  Object.defineProperty(root, 'clientHeight', { value: 34, configurable: true })

  const els = wrapper.findAll('button.tx-radio')
  buttons.forEach((btn, idx) => {
    const el = els[idx]?.element as HTMLElement | undefined
    if (!el)
      return
    el.getBoundingClientRect = () => domRect(101 + btn.left, 54, btn.width, 28)
  })
}

function mockElementMetrics(el: HTMLElement | undefined, fallbackWidth = 56, fallbackHeight = 28) {
  if (!el)
    return
  const width = Number.parseFloat(el.style.width) || fallbackWidth
  const height = Number.parseFloat(el.style.height) || fallbackHeight
  el.getBoundingClientRect = () => domRect(104, 54, width, height)
  Object.defineProperty(el, 'offsetWidth', { value: width, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { value: height, configurable: true })
}

function parseTranslateX(style: string): number {
  const match = style.match(/translate3d\(([-\d.]+)px/)
  return Number(match?.[1] ?? 0)
}

function parseScalePair(value: string): [number, number] {
  const parts = value.trim().split(/\s+/).map(Number)
  return [parts[0] || 1, parts[1] || parts[0] || 1]
}

/**
 * The indicator is absolutely positioned inside the group's padding box, but
 * its target is measured from `getBoundingClientRect`, a border box. The
 * group's 1px border therefore has to come off the measurement, or the
 * indicator lands 1px down and right of the button it covers — which is how
 * it shipped until 2026-09-06.
 */
describe('txRadioGroup indicator placement', () => {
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

  it('measures the checked button from inside the group border', async () => {
    const wrapper = mount(TxRadioGroup, {
      props: { modelValue: 'week', type: 'button' },
      slots: {
        default: () => [
          h(TxRadio, { value: 'day', label: 'Day' }),
          h(TxRadio, { value: 'week', label: 'Week' }),
        ],
      },
    })

    // Group border box at (100, 50), 1px border on every side.
    const root = wrapper.element as HTMLElement
    root.getBoundingClientRect = () => domRect(100, 50, 180, 36)
    Object.defineProperty(root, 'clientLeft', { value: 1 })
    Object.defineProperty(root, 'clientTop', { value: 1 })
    // The checked button, 55px in from the padding-box origin and 3px down (the group's padding).
    const checked = wrapper.find('.tx-radio.is-checked').element as HTMLElement
    checked.getBoundingClientRect = () => domRect(156, 54, 55, 28)

    // onMounted queues the measurement on the next frame.
    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const style = wrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? ''
    // 156 − 100 − 1 = 55, 54 − 50 − 1 = 3: the border is not part of the offset.
    expect(style).toMatch(/translate3d\(55px, 3px, 0\)/)
    expect(style).toContain('width: 55px')
    expect(style).toContain('height: 28px')

    wrapper.unmount()
  })

  it('resolves indicatorVariant precedence (indicatorVariant > refraction > glass > blur > solid) and enforces 1C button radii', () => {
    // 1C border-radius contract: zero 999px pill radius; inner button 12px (`--tx-button-radius`) and concentric 15px outer bar.
    expect(groupSfcSource).not.toContain('999px')
    expect(radioSfcSource).not.toContain('999px')
    expect(groupSfcSource).toContain('border-radius: calc(var(--tx-button-radius, 12px) + 3px);')
    expect(groupSfcSource).toContain('border-radius: var(--tx-button-radius, 12px);')
    expect(radioSfcSource).toContain('border-radius: var(--tx-button-radius, 12px);')

    const mountWith = (props: Record<string, unknown>) => mount(TxRadioGroup, {
      props: { modelValue: 'a', type: 'button', ...props },
      slots: { default: () => [h(TxRadio, { value: 'a', label: 'A' })] },
    })

    const wDefault = mountWith({})
    expect(wDefault.classes()).toContain('tx-radio-group--indicator-solid')
    wDefault.unmount()

    const wBlur = mountWith({ blur: true })
    expect(wBlur.classes()).toContain('tx-radio-group--indicator-blur')
    wBlur.unmount()

    const wGlassWinsBlur = mountWith({ glass: true, blur: true })
    expect(wGlassWinsBlur.classes()).toContain('tx-radio-group--indicator-glass')
    wGlassWinsBlur.unmount()

    const wRefractionWinsAll = mountWith({ refraction: true, glass: true, blur: true })
    expect(wRefractionWinsAll.classes()).toContain('tx-radio-group--indicator-refraction')
    wRefractionWinsAll.unmount()

    const wExplicitWins = mountWith({ indicatorVariant: 'outline', refraction: true, glass: true, blur: true })
    expect(wExplicitWins.classes()).toContain('tx-radio-group--indicator-outline')
    wExplicitWins.unmount()
  })

  it('preserves clean rest visuals while wiring crystal-clear high-refraction engine="lens" with 12px TxButton radius for refraction', async () => {
    const wrapper = mount(TxRadioGroup, {
      props: { modelValue: 'focus', type: 'button', indicatorVariant: 'refraction' },
      slots: {
        default: () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
          h(TxRadio, { value: 'ship', label: 'Ship' }),
        ],
      },
    })

    setupGroupLayout(wrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 58 },
      { value: 'review', label: 'Review', left: 65, width: 66 },
      { value: 'ship', label: 'Ship', left: 135, width: 52 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    // Rest state restores the original clean plain + outline pill (optical lens emerges only on hover/press/motion).
    const plainStyle = wrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? ''
    const outlineStyle = wrapper.find('.tx-radio-group__indicator-outline').attributes('style') ?? ''
    expect(plainStyle).toContain('opacity: 1')
    expect(outlineStyle).toContain('opacity: 1')

    const carrier = wrapper.find('.tx-radio-group__indicator-refraction-carrier')
    expect(carrier.exists()).toBe(true)
    expect(carrier.classes()).not.toContain('is-active')
    expect(wrapper.find('.tx-radio-group__indicator-glass-carrier').exists()).toBe(false)

    // TxGlassSurface uses engine="lens" with 9px concentric borderRadius and calibrated edge optics.
    const glassSurface = wrapper.findComponent(MockGlassSurface)
    expect(glassSurface.exists()).toBe(true)
    expect(glassSurface.props('engine')).toBe('lens')
    expect(glassSurface.props('width')).toBe(58)
    expect(glassSurface.props('height')).toBe(28)
    expect(glassSurface.props('borderRadius')).toBe(12)
    expect(glassSurface.props('bezel')).toBe(6)
    expect(glassSurface.props('thickness')).toBe(15)
    expect(glassSurface.props('ior')).toBe(1.52)
    expect(glassSurface.props('refraction')).toBe(1.35)
    expect(glassSurface.props('zoom')).toBe(1.1)
    expect(glassSurface.props('dispersion')).toBe(0.025)
    expect(glassSurface.props('rimSaturation')).toBe(1.15)
    expect(glassSurface.props('saturation')).toBe(1.08)
    expect(glassSurface.props('rimLight')).toBe(0.45)
    expect(glassSurface.props('frost')).toBe(0)
    expect(glassSurface.props('backgroundOpacity')).toBe(0)

    // Overflow stays visible so enlarged pressed/traveling loupe never clips against the track,
    // and Safari/Firefox fallback stays ultra-transparent rather than milky.
    expect(groupSfcSource).toContain('overflow: visible;')
    expect(groupSfcSource).toContain('background-color: rgb(255 255 255 / 0.04) !important;')
    expect(groupSfcSource).toContain('@include tx-when-high-contrast')

    wrapper.unmount()
  })

  it('keeps TxGlassSurface layout width stable mid-flight with tall pressGrowY overhang and updates once after settling', async () => {
    const value = ref('day')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
          'indicatorVariant': 'refraction',
        }, () => [
          h(TxRadio, { value: 'day', label: 'Day' }),
          h(TxRadio, { value: 'quarter', label: 'Quarterly' }),
        ])
      },
    })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'day', label: 'Day', left: 3, width: 44 },
      { value: 'quarter', label: 'Quarterly', left: 51, width: 96 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const glassSurface = groupWrapper.findComponent(MockGlassSurface)
    const refractionEl = groupWrapper.find('.tx-radio-group__indicator-refraction').element as HTMLElement
    expect(glassSurface.props('width')).toBe(44)

    // Click the wider option to start animated flight.
    await groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(144)
    await nextTick()

    // Mid-flight: optical lens emerges cleanly with tall vertical overhang (~1.5x+), plain fades out, and TxGlassSurface width stays fixed at 44!
    const carrier = groupWrapper.find('.tx-radio-group__indicator-refraction-carrier')
    expect(carrier.classes()).toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 0')
    expect(glassSurface.props('width')).toBe(44)
    expect(carrier.attributes('style') ?? '').toMatch(/scale\(1\.[0-9]+,/)
    const [, flightScaleY] = parseScalePair(refractionEl.style.getPropertyValue('scale'))
    expect(flightScaleY).toBeGreaterThanOrEqual(1.36)

    // Advance until settled: TxGlassSurface updates once to the new settled width (96) and returns to clean rest.
    vi.advanceTimersByTime(700)
    await nextTick()
    expect(carrier.classes()).not.toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(refractionEl.style.getPropertyValue('--tx-glass-lift')).toBe('')
    expect(glassSurface.props('width')).toBe(96)
    expect(value.value).toBe('quarter')

    wrapper.unmount()
  })

  it('integrates useLiquidTouch for PC hover lift/lean and asymmetric pressGrowY overhang on refraction', async () => {
    const wrapper = mount(TxRadioGroup, {
      attachTo: document.body,
      props: { modelValue: 'focus', type: 'button', indicatorVariant: 'refraction' },
      slots: {
        default: () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
        ],
      },
    })

    setupGroupLayout(wrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 60 },
      { value: 'review', label: 'Review', left: 67, width: 64 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()
    mockElementMetrics(wrapper.find('.tx-radio-group__indicator-refraction').element as HTMLElement | undefined, 60, 28)

    const hit = wrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement
    const refractionEl = wrapper.find('.tx-radio-group__indicator-refraction').element as HTMLElement
    const carrier = wrapper.find('.tx-radio-group__indicator-refraction-carrier')

    // Hovering active pill with mouse lifts --tx-glass-lift and leans toward pointer.
    hit.dispatchEvent(pointerEvent('pointerenter', 160, 68, { buttons: 0 }))
    vi.advanceTimersByTime(320)
    await nextTick()

    expect(carrier.classes()).toContain('is-hovered')
    expect(carrier.classes()).toContain('is-active')
    expect(Number(refractionEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)
    expect(refractionEl.style.getPropertyValue('translate')).not.toBe('')
    expect(refractionEl.style.getPropertyValue('scale')).not.toBe('')

    // Pressing swells X sleek (~1.20x) while Y clearly overhangs the 36px bar (~1.58x -> ~44px).
    hit.dispatchEvent(pointerEvent('pointerdown', 134, 68, { buttons: 1 }))
    vi.advanceTimersByTime(360)
    await nextTick()

    expect(carrier.classes()).toContain('is-active')
    expect(Number(refractionEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(1, 1)
    const [pressScaleX, pressScaleY] = parseScalePair(refractionEl.style.getPropertyValue('scale'))
    expect(pressScaleX).toBeCloseTo(1.22, 1)
    expect(pressScaleY).toBeGreaterThanOrEqual(1.44)
    expect(28 * pressScaleY).toBeGreaterThan(40)

    // Dragging halfway onto "Review" splits active blue ink pixel-accurately across both overlapping labels.
    const buttons = wrapper.findAll('button.tx-radio')
    window.dispatchEvent(pointerEvent('pointermove', 166, 68, { buttons: 1 }))
    await nextTick()
    const firstBtn = buttons[0]!.element as HTMLElement
    const secondBtn = buttons[1]!.element as HTMLElement
    expect(firstBtn.classList.contains('is-lens-split')).toBe(true)
    expect(secondBtn.classList.contains('is-lens-split')).toBe(true)
    expect(Number.parseFloat(secondBtn.style.getPropertyValue('--tx-lens-s'))).toBeCloseTo(0, 1)
    expect(Number.parseFloat(secondBtn.style.getPropertyValue('--tx-lens-e'))).toBeGreaterThan(10)

    // Releasing outside returns cleanly to rest and clears inline touch & lens-split styles.
    window.dispatchEvent(pointerEvent('pointerup', 166, 68, { buttons: 0 }))
    hit.dispatchEvent(pointerEvent('pointerleave', 10, 10, { buttons: 0 }))
    vi.advanceTimersByTime(1000)
    await nextTick()

    expect(carrier.classes()).not.toContain('is-active')
    expect(refractionEl.style.getPropertyValue('--tx-glass-lift')).toBe('')
    expect(firstBtn.classList.contains('is-lens-split')).toBe(false)
    expect(secondBtn.classList.contains('is-lens-split')).toBe(false)
    expect(secondBtn.style.getPropertyValue('--tx-lens-e')).toBe('')

    wrapper.unmount()
  })

  it('renders lightweight pure-CSS crystal glass loupe without TxGlassSurface SVG overhead and tall pressGrowY overhang', async () => {
    const value = ref('focus')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
          'indicatorVariant': 'glass',
        }, () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
        ])
      },
    }, { attachTo: document.body })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 58 },
      { value: 'review', label: 'Review', left: 65, width: 72 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    // Pure CSS glass: NO TxGlassSurface SVG displacement filter!
    expect(groupWrapper.findComponent(MockGlassSurface).exists()).toBe(false)
    expect(groupWrapper.find('.tx-radio-group__indicator-refraction-carrier').exists()).toBe(false)
    expect(groupSfcSource).toContain('backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.03);')
    expect(groupSfcSource).toContain('backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.08);')

    const carrier = groupWrapper.find('.tx-radio-group__indicator-glass-carrier')
    const glassEl = groupWrapper.find('.tx-radio-group__indicator-glass').element as HTMLElement
    const hit = groupWrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement
    mockElementMetrics(glassEl, 58, 28)

    // Hover lifts subtly (~0.28) while keeping rest pill crisp.
    hit.dispatchEvent(pointerEvent('pointerenter', 132, 68, { buttons: 0 }))
    vi.advanceTimersByTime(240)
    await nextTick()
    expect(carrier.classes()).toContain('is-hovered')
    expect(carrier.classes()).not.toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(Number(glassEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)

    // Press swells cleanly past the outer 36px bar (~1.58x Y vs ~1.20x X) and hides plain pill.
    hit.dispatchEvent(pointerEvent('pointerdown', 132, 68, { buttons: 1 }))
    vi.advanceTimersByTime(360)
    await nextTick()
    expect(carrier.classes()).toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 0')
    const [gx, gy] = parseScalePair(glassEl.style.getPropertyValue('scale'))
    expect(gx).toBeCloseTo(1.22, 1)
    expect(gy).toBeGreaterThanOrEqual(1.44)

    window.dispatchEvent(pointerEvent('pointerup', 132, 68, { buttons: 0 }))
    hit.dispatchEvent(pointerEvent('pointerleave', 10, 10, { buttons: 0 }))
    vi.advanceTimersByTime(500)
    await nextTick()

    // Click-slide updates on settle and returns cleanly to rest.
    await groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(120)
    await nextTick()
    expect(carrier.classes()).toContain('is-active')
    vi.advanceTimersByTime(650)
    await nextTick()
    expect(value.value).toBe('review')
    expect(carrier.classes()).not.toContain('is-active')

    wrapper.unmount()
  })

  it('upgrades blur indicator to continuous lift emergence, GPU carrier, asymmetric pressGrowY swell, and clean rest', async () => {
    const value = ref('focus')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
          'indicatorVariant': 'blur',
          'blurAmount': 1,
        }, () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
          h(TxRadio, { value: 'ship', label: 'Ship' }),
        ])
      },
    }, { attachTo: document.body })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 52 },
      { value: 'review', label: 'Review', left: 59, width: 84 },
      { value: 'ship', label: 'Ship', left: 147, width: 52 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const carrier = groupWrapper.find('.tx-radio-group__indicator-blur-carrier')
    const blurEl = groupWrapper.find('.tx-radio-group__indicator-blur').element as HTMLElement
    const hit = groupWrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement
    mockElementMetrics(blurEl, 52, 28)

    // 1. Rest: plain & outline crisp (opacity 1), blur inactive (--tx-glass-lift unset), direct 1px blur token set, zero SVG filter.
    expect(groupWrapper.findComponent(MockGlassSurface).exists()).toBe(false)
    expect(carrier.exists()).toBe(true)
    expect(carrier.classes()).not.toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(groupWrapper.find('.tx-radio-group__indicator-outline').attributes('style') ?? '').toContain('opacity: 1')
    expect(blurEl.style.getPropertyValue('--tx-radio-blur-radius')).toBe('1px')
    // No legacy 40ms/55ms pop transition and no fragile nested blur(calc(... * clamp(...))) syntax.
    expect(groupSfcSource).not.toContain('backdrop-filter 55ms ease')
    expect(groupSfcSource).not.toContain('blur(calc(var(--tx-radio-blur-radius')
    expect(groupSfcSource).toContain('opacity: clamp(0, var(--tx-glass-lift, 0) * 1.25, 1);')
    expect(groupSfcSource).toContain('backdrop-filter: blur(var(--tx-radio-blur-radius, 1px)) saturate(1.2);')

    // 2. Hover: subtle faint mist (~0.28 lift => ~0.35 veil opacity) while keeping plain pill crisp & visible.
    hit.dispatchEvent(pointerEvent('pointerenter', 142, 68, { buttons: 0 }))
    vi.advanceTimersByTime(240)
    await nextTick()

    expect(carrier.classes()).toContain('is-hovered')
    expect(carrier.classes()).not.toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').classes()).not.toContain('is-hidden')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(groupWrapper.find('.tx-radio-group__indicator-outline').attributes('style') ?? '').toContain('opacity: 1')
    expect(Number(blurEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)

    // 3. Press: swells blur droplet (~1.18x X, ~1.50x Y overhang over 36px bar), lifts --tx-glass-lift -> 1, hides plain pill.
    hit.dispatchEvent(pointerEvent('pointerdown', 128, 68, { buttons: 1 }))
    vi.advanceTimersByTime(320)
    await nextTick()

    expect(carrier.classes()).toContain('is-active')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').classes()).toContain('is-hidden')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 0')
    expect(Number(blurEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(1, 1)
    const [blurPressX, blurPressY] = parseScalePair(blurEl.style.getPropertyValue('scale'))
    expect(blurPressX).toBeGreaterThanOrEqual(1.16)
    expect(blurPressY).toBeGreaterThanOrEqual(1.38)

    // Release while still hovered eases smoothly back to faint hover mist (~0.28 lift) with crisp plain pill restored.
    window.dispatchEvent(pointerEvent('pointerup', 128, 68, { buttons: 0 }))
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(carrier.classes()).not.toContain('is-active')
    expect(carrier.classes()).toContain('is-hovered')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').classes()).not.toContain('is-hidden')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(Number(blurEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(0.28, 1)

    // Leave hover cleanly back to 0 rest before click flight check.
    hit.dispatchEvent(pointerEvent('pointerleave', 10, 10, { buttons: 0 }))
    vi.advanceTimersByTime(400)
    await nextTick()
    expect(blurEl.style.getPropertyValue('--tx-glass-lift')).toBe('')

    // 4. Click-slide to wider option: full frosted veil + vertical overhang, fixed 52px layout width mid-flight, then clean rest at 84px.
    await groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(144)
    await nextTick()

    expect(carrier.classes()).toContain('is-active')
    expect(carrier.attributes('style') ?? '').toContain('width: 52px')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 0')
    expect(Number(blurEl.style.getPropertyValue('--tx-glass-lift'))).toBeGreaterThanOrEqual(0.8)
    const [, blurFlightY] = parseScalePair(blurEl.style.getPropertyValue('scale'))
    expect(blurFlightY).toBeGreaterThanOrEqual(1.32)

    vi.advanceTimersByTime(650)
    await nextTick()
    expect(value.value).toBe('review')
    expect(carrier.classes()).not.toContain('is-active')
    expect(carrier.attributes('style') ?? '').toContain('width: 84px')
    expect(groupWrapper.find('.tx-radio-group__indicator-plain').attributes('style') ?? '').toContain('opacity: 1')
    expect(blurEl.style.getPropertyValue('--tx-glass-lift')).toBe('')

    wrapper.unmount()
  })

  it('gives elastic=false a critically-damped glide with zero overshoot/stretch, subtle press lift, and clamped drag', async () => {
    const value = ref('focus')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
          'elastic': false,
        }, () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
          h(TxRadio, { value: 'ship', label: 'Ship' }),
        ])
      },
    }, { attachTo: document.body })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 58 },
      { value: 'review', label: 'Review', left: 65, width: 58 },
      { value: 'ship', label: 'Ship', left: 127, width: 58 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const plainEl = groupWrapper.find('.tx-radio-group__indicator-plain').element as HTMLElement
    const hit = groupWrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement
    mockElementMetrics(plainEl, 58, 28)

    // Subtle press lift (~1.045x) with zero elastic lean.
    hit.dispatchEvent(pointerEvent('pointerdown', 148, 68, { buttons: 1 }))
    vi.advanceTimersByTime(280)
    await nextTick()

    expect(Number(plainEl.style.getPropertyValue('--tx-glass-lift'))).toBeCloseTo(1, 1)
    expect(plainEl.style.getPropertyValue('translate')).toBe('0px 0px')
    const [pressX, pressY] = parseScalePair(plainEl.style.getPropertyValue('scale'))
    expect(pressX).toBeGreaterThan(1.03)
    expect(pressX).toBeLessThan(1.06)
    expect(pressY).toBeCloseTo(pressX, 3)

    // Drag past right edge: strictly clamped (NO elastic rubberband overscroll past maxX=127).
    window.dispatchEvent(pointerEvent('pointermove', 340, 68, { buttons: 1 }))
    await nextTick()
    expect(parseTranslateX(plainEl.getAttribute('style') ?? '')).toBeLessThanOrEqual(127.01)

    // Release settles on 'ship' cleanly.
    window.dispatchEvent(pointerEvent('pointerup', 340, 68, { buttons: 0 }))
    await nextTick()
    vi.advanceTimersByTime(600)
    await nextTick()
    expect(value.value).toBe('ship')
    expect(parseTranslateX(plainEl.getAttribute('style') ?? '')).toBeCloseTo(127, 1)

    // Click back to 'focus' (x=3): track every frame — must smoothly glide with ZERO overshoot (< 3) and ZERO elastic scale distortion.
    await groupWrapper.findAll('button.tx-radio')[0]!.trigger('click')
    await nextTick()
    await nextTick()
    const samples: number[] = []
    for (let step = 0; step < 32; step++) {
      vi.advanceTimersByTime(16)
      await nextTick()
      const style = plainEl.getAttribute('style') ?? ''
      samples.push(parseTranslateX(style))
      // Equal-width buttons with elastic=false must never stretch/squash transform scale.
      expect(style).not.toContain('scale(')
    }

    expect(Math.min(...samples)).toBeGreaterThanOrEqual(2.99)
    // Smooth critically-damped glide: starts near 127 without jumping >50% on frame 1, reaches ~3 cleanly.
    expect(samples[2]!).toBeGreaterThan(80)
    expect(samples[samples.length - 1]!).toBeCloseTo(3, 1)

    wrapper.unmount()
  })

  it('keeps solid elastic character while sharing pan-y touch scrub and fixed mid-flight layout width', async () => {
    const value = ref('day')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
        }, () => [
          h(TxRadio, { value: 'day', label: 'Day' }),
          h(TxRadio, { value: 'quarter', label: 'Quarterly' }),
        ])
      },
    }, { attachTo: document.body })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'day', label: 'Day', left: 3, width: 44 },
      { value: 'quarter', label: 'Quarterly', left: 51, width: 96 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const plainEl = groupWrapper.find('.tx-radio-group__indicator-plain').element as HTMLElement
    expect(plainEl.style.width).toBe('44px')

    // Click wider button: width stays fixed at 44px mid-flight while GPU scale carries elastic deformation + width morph.
    await groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await nextTick()
    vi.advanceTimersByTime(120)
    await nextTick()

    expect(plainEl.style.width).toBe('44px')
    expect(plainEl.getAttribute('style') ?? '').toContain('scale(')

    // After settle, width updates once to 96px.
    vi.advanceTimersByTime(1400)
    await nextTick()
    expect(plainEl.style.width).toBe('96px')

    wrapper.unmount()
  })

  it('detects active theme from DOM (.dark / data-theme) via MutationObserver with matchMedia fallback', async () => {
    const wrapper = mount(TxRadioGroup, {
      attachTo: document.body,
      props: { modelValue: 'a', type: 'button', indicatorVariant: 'refraction' },
      slots: {
        default: () => [
          h(TxRadio, { value: 'a', label: 'A' }),
          h(TxRadio, { value: 'b', label: 'B' }),
        ],
      },
    })

    setupGroupLayout(wrapper, [
      { value: 'a', label: 'A', left: 3, width: 44 },
      { value: 'b', label: 'B', left: 51, width: 44 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const glassSurface = wrapper.findComponent(MockGlassSurface)
    expect(wrapper.classes()).not.toContain('is-dark')
    const lightRim = glassSurface.props('rimLight')

    // Toggle .dark on documentElement: MutationObserver updates state & lens optics immediately.
    document.documentElement.classList.add('dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(wrapper.classes()).toContain('is-dark')
    expect(wrapper.find('.tx-radio-group__indicator-refraction-carrier').classes()).toContain('is-dark')
    expect(glassSurface.props('rimLight')).toBeGreaterThan(lightRim as number)

    // Explicit data-theme="light" on documentElement overrides class.
    document.documentElement.setAttribute('data-theme', 'light')
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-dark')

    // Explicit data-theme="dark" switches back to dark.
    document.documentElement.setAttribute('data-theme', 'dark')
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.classes()).toContain('is-dark')

    wrapper.unmount()
  })

  it('preserves mobile vertical page scrolling (pan-y) and supports horizontal touch scrub with edge rubberband', async () => {
    // Verify stylesheet contract: button group uses pan-y (never global touch-action: none) and honors reduced motion.
    expect(groupSfcSource).toContain('touch-action: pan-y;')
    expect(groupSfcSource).not.toContain('touch-action: none;')
    expect(groupSfcSource).toContain('@media (prefers-reduced-motion: reduce)')

    const value = ref('focus')
    const wrapper = mount({
      components: { TxRadio, TxRadioGroup },
      setup() {
        return () => h(TxRadioGroup, {
          'modelValue': value.value,
          'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
          'indicatorVariant': 'refraction',
        }, () => [
          h(TxRadio, { value: 'focus', label: 'Focus' }),
          h(TxRadio, { value: 'review', label: 'Review' }),
          h(TxRadio, { value: 'ship', label: 'Ship' }),
        ])
      },
    }, { attachTo: document.body })

    const groupWrapper = wrapper.findComponent(TxRadioGroup)
    setupGroupLayout(groupWrapper, [
      { value: 'focus', label: 'Focus', left: 3, width: 58 },
      { value: 'review', label: 'Review', left: 65, width: 62 },
      { value: 'ship', label: 'Ship', left: 131, width: 54 },
    ])

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    const hit = groupWrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement

    // 1. Vertical touch pan yields to native scrolling (does NOT engage drag).
    hit.dispatchEvent(pointerEvent('pointerdown', 132, 68, { pointerType: 'touch', pointerId: 7 }))
    window.dispatchEvent(pointerEvent('pointermove', 134, 96, { pointerType: 'touch', pointerId: 7 }))
    await nextTick()
    expect(groupWrapper.classes()).not.toContain('is-dragging')
    window.dispatchEvent(pointerEvent('pointercancel', 134, 96, { pointerType: 'touch', pointerId: 7 }))
    await nextTick()

    // 2. Horizontal touch drag captures and scrubs across options + past right edge (rubberband) and selects 'ship'.
    hit.dispatchEvent(pointerEvent('pointerdown', 132, 68, { pointerType: 'touch', pointerId: 8 }))
    window.dispatchEvent(pointerEvent('pointermove', 160, 69, { pointerType: 'touch', pointerId: 8 }))
    await nextTick()
    expect(groupWrapper.classes()).toContain('is-dragging')

    // Push past the right track edge: rubberband allows subtle overscroll past maxX without escaping wildly.
    window.dispatchEvent(pointerEvent('pointermove', 340, 69, { pointerType: 'touch', pointerId: 8 }))
    await nextTick()
    const draggedX = parseTranslateX(groupWrapper.find('.tx-radio-group__indicator-refraction-carrier').attributes('style') ?? '')
    // Track right-most button starts around x=131 (maxX ≈ 131); rubberband pulls past it by < 12px.
    expect(draggedX).toBeGreaterThan(128)
    expect(draggedX).toBeLessThan(150)

    // Release commits closest enabled radio ('ship') after settling.
    window.dispatchEvent(pointerEvent('pointerup', 340, 69, { pointerType: 'touch', pointerId: 8 }))
    vi.advanceTimersByTime(600)
    await nextTick()
    expect(value.value).toBe('ship')

    wrapper.unmount()
  })

  it('settles instantaneously without lens/glass/blur activation, lean, or stretch under prefers-reduced-motion: reduce', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as MediaQueryList)

    for (const variant of ['refraction', 'glass', 'blur'] as const) {
      const value = ref('focus')
      const wrapper = mount({
        components: { TxRadio, TxRadioGroup },
        setup() {
          return () => h(TxRadioGroup, {
            'modelValue': value.value,
            'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
            'indicatorVariant': variant,
          }, () => [
            h(TxRadio, { value: 'focus', label: 'Focus' }),
            h(TxRadio, { value: 'ship', label: 'Ship' }),
          ])
        },
      }, { attachTo: document.body })

      const groupWrapper = wrapper.findComponent(TxRadioGroup)
      setupGroupLayout(groupWrapper, [
        { value: 'focus', label: 'Focus', left: 3, width: 58 },
        { value: 'ship', label: 'Ship', left: 65, width: 58 },
      ])

      await nextTick()
      vi.advanceTimersByTime(32)
      await nextTick()

      const hit = groupWrapper.find('.tx-radio-group__indicator-hit').element as HTMLElement
      hit.dispatchEvent(pointerEvent('pointerenter', 130, 68, { buttons: 0 }))
      vi.advanceTimersByTime(64)
      await nextTick()

      await groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
      await nextTick()
      vi.advanceTimersByTime(32)
      await nextTick()

      const carrier = groupWrapper.find(`.tx-radio-group__indicator-${variant}-carrier`)
      expect(value.value).toBe('ship')
      expect(carrier.classes()).not.toContain('is-active')
      expect(carrier.attributes('style') ?? '').toContain('translate3d(65.00px, 3.00px, 0) scale(1.0000, 1.0000)')

      wrapper.unmount()
    }
  })

  it('honors explicit stiffness/damping overrides while using snappier defaults for refraction, glass, and blur', async () => {
    const mountVariant = (props: Record<string, unknown>) => {
      const value = ref('a')
      const wrapper = mount({
        components: { TxRadio, TxRadioGroup },
        setup() {
          return () => h(TxRadioGroup, {
            'modelValue': value.value,
            'onUpdate:modelValue': (v: string | number) => { value.value = String(v) },
            ...props,
          }, () => [
            h(TxRadio, { value: 'a', label: 'A' }),
            h(TxRadio, { value: 'b', label: 'B' }),
          ])
        },
      })
      const groupWrapper = wrapper.findComponent(TxRadioGroup)
      setupGroupLayout(groupWrapper, [
        { value: 'a', label: 'A', left: 3, width: 50 },
        { value: 'b', label: 'B', left: 120, width: 50 },
      ])
      return { wrapper, groupWrapper, value }
    }

    const fastRefraction = mountVariant({ indicatorVariant: 'refraction' })
    const fastGlass = mountVariant({ indicatorVariant: 'glass' })
    const fastBlur = mountVariant({ indicatorVariant: 'blur' })
    const customSlow = mountVariant({ indicatorVariant: 'refraction', stiffness: 60, damping: 8 })

    await nextTick()
    vi.advanceTimersByTime(32)
    await nextTick()

    await fastRefraction.groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await fastGlass.groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await fastBlur.groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await customSlow.groupWrapper.findAll('button.tx-radio')[1]!.trigger('click')
    await nextTick()
    await nextTick()

    // Mid-flight at 200ms: default liquid springs (360/30) travel much further than explicit slow override (60/8).
    vi.advanceTimersByTime(200)
    await nextTick()

    const fastRefractionX = parseTranslateX(fastRefraction.groupWrapper.find('.tx-radio-group__indicator-refraction-carrier').attributes('style') ?? '')
    const fastGlassX = parseTranslateX(fastGlass.groupWrapper.find('.tx-radio-group__indicator-glass-carrier').attributes('style') ?? '')
    const fastBlurX = parseTranslateX(fastBlur.groupWrapper.find('.tx-radio-group__indicator-blur-carrier').attributes('style') ?? '')
    const slowX = parseTranslateX(customSlow.groupWrapper.find('.tx-radio-group__indicator-refraction-carrier').attributes('style') ?? '')

    expect(fastRefractionX).toBeGreaterThan(slowX + 20)
    expect(fastGlassX).toBeGreaterThan(slowX + 20)
    expect(fastBlurX).toBeGreaterThan(slowX + 20)
    expect(customSlow.value.value).toBe('a')

    // After another 300ms (total 500ms), default liquid springs (360/30) have settled while explicit slow (60/8) is still moving.
    vi.advanceTimersByTime(300)
    await nextTick()

    expect(fastRefraction.value.value).toBe('b')
    expect(fastGlass.value.value).toBe('b')
    expect(fastBlur.value.value).toBe('b')
    expect(customSlow.value.value).toBe('a')

    // Given enough time, the explicit slow spring finishes settling too.
    vi.advanceTimersByTime(2000)
    await nextTick()
    expect(customSlow.value.value).toBe('b')

    fastRefraction.wrapper.unmount()
    fastGlass.wrapper.unmount()
    fastBlur.wrapper.unmount()
    customSlow.wrapper.unmount()
  })
})
