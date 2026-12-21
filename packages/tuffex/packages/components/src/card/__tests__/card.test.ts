import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import {
  registerTxFxComponent,
  registerTxSurfaceRenderer,
  resetTxFxComponents,
  resetTxSurfaceRenderers,
  resetTxSurfaceWarnings,
  TxSurfaceLayer,
  TxSurfaceProvider,
} from '../../../../utils/surface-provider'
import { TX_CARD_DEFAULTS, TX_CARD_VARIANTS } from '../index'
import TxCard from '../src/TxCard.vue'
import txCardSource from '../src/TxCard.vue?raw'

const MockFxSurface = defineComponent({
  name: 'MockFxSurface',
  props: [
    'mode',
    'moving',
    'fallbackMaskOpacity',
    'radius',
    'color',
    'opacity',
    'blur',
    'overlayOpacity',
    'refractionStrength',
    'refractionProfile',
    'refractionTone',
    'refractionAngle',
    'refractionLightX',
    'refractionLightY',
    'flowLight',
    'flowLightIntensity',
  ],
  template: '<div class="mock-fx-surface" :data-mode="mode" />',
})

const MockFlowLight = defineComponent({
  name: 'MockFlowLight',
  props: {
    variant: { type: [String, Boolean], default: false },
    intensity: { type: Number, default: 1 },
  },
  setup(props) {
    return () => h('span', {
      class: ['tx-flow-light', typeof props.variant === 'string' ? `tx-flow-light--${props.variant}` : ''],
      style: { '--tx-flow-light-intensity': String(props.intensity) },
    })
  },
})

const SpinnerStub = defineComponent({
  name: 'TxSpinner',
  props: {
    size: { type: Number, default: undefined },
  },
  template: '<span class="spinner-stub" :data-size="size" />',
})

function mountCard(options: Parameters<typeof mount<typeof TxCard>>[1] = {}) {
  return mount(TxCard, {
    ...options,
    global: {
      ...(options.global ?? {}),
      stubs: {
        TxSpinner: SpinnerStub,
        ...(options.global?.stubs ?? {}),
      },
    },
  })
}

function registerMockFx() {
  registerTxSurfaceRenderer({
    id: 'mock-fx',
    modes: ['refraction', 'glass'],
    component: MockFxSurface,
  })
}

afterEach(() => {
  resetTxSurfaceRenderers()
  resetTxFxComponents()
  resetTxSurfaceWarnings()
  vi.restoreAllMocks()
})

enableAutoUnmount(afterEach)

describe('txCard', () => {
  it('defaults to refraction (degrading cleanly to solid without FX registered), renders canonical md size, dimensions, and default slot', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mountCard({
      slots: {
        default: '<p>Card body</p>',
      },
    })

    expect(wrapper.classes()).toEqual(expect.arrayContaining([
      'tx-card',
      'is-solid',
      'is-bg-solid',
      'is-shadow-none',
      'is-md',
    ]))
    expect(wrapper.attributes('data-surface')).toBe('solid')
    expect(wrapper.attributes('data-surface-degraded')).toBe('true')
    expect(wrapper.text()).toContain('Card body')
    expect(wrapper.attributes('style')).toContain('--tx-card-radius: 18px')
    expect(wrapper.attributes('style')).toContain('--tx-card-padding: 12px')
    expect(wrapper.findComponent(TxSurfaceLayer).attributes('data-surface')).toBe('solid')
    expect(wrapper.findComponent(TxSurfaceLayer).attributes('data-surface-requested')).toBe('refraction')
    expect(TX_CARD_DEFAULTS.surface).toBe('refraction')
    expect(TX_CARD_DEFAULTS.size).toBe('md')
    expect(TX_CARD_VARIANTS.surface.refraction).toBeDefined()
    expect(warn).not.toHaveBeenCalled()
  })

  it('renders refraction by default without a provider when FX renderer is registered', () => {
    registerMockFx()

    const wrapper = mountCard({
      slots: {
        default: '<p>Refraction default body</p>',
      },
    })

    expect(wrapper.classes()).toContain('is-bg-refraction')
    expect(wrapper.attributes('data-surface')).toBe('refraction')
    expect(wrapper.attributes('data-surface-degraded')).toBeUndefined()
    const fx = wrapper.findComponent(MockFxSurface)
    expect(fx.exists()).toBe(true)
    expect(fx.props('mode')).toBe('refraction')
  })

  it('upgrades automatically under <TxSurfaceProvider mode="refraction"> when FX renderer is registered', () => {
    registerMockFx()

    const wrapper = mount(defineComponent({
      setup: () => () => h(TxSurfaceProvider, { mode: 'refraction', fx: 'balanced' }, {
        default: () => h(TxCard, null, { default: () => 'Upgraded body' }),
      }),
    }))

    const card = wrapper.find('.tx-card')
    expect(card.classes()).toContain('is-bg-refraction')
    expect(card.attributes('data-surface')).toBe('refraction')
    const fx = wrapper.findComponent(MockFxSurface)
    expect(fx.exists()).toBe(true)
    expect(fx.props('mode')).toBe('refraction')
    expect(fx.props('refractionTone')).toBe('balanced')
  })

  it('renders structural slots and normalizes canonical and legacy sizes', () => {
    const wrapper = mountCard({
      props: {
        size: 'large',
        radius: 24,
      },
      slots: {
        cover: '<img alt="cover" />',
        header: '<strong>Header</strong>',
        default: '<span>Body</span>',
        footer: '<small>Footer</small>',
      },
    })

    expect(wrapper.classes()).toContain('is-lg')
    expect(wrapper.find('.tx-card__cover').exists()).toBe(true)
    expect(wrapper.find('.tx-card__header').text()).toContain('Header')
    expect(wrapper.find('.tx-card__body').text()).toContain('Body')
    expect(wrapper.find('.tx-card__footer').text()).toContain('Footer')
    expect(wrapper.attributes('style')).toContain('--tx-card-radius: 24px')
    expect(wrapper.attributes('style')).toContain('--tx-card-padding: 16px')

    const compact = mountCard({ props: { size: 'xs' } })
    expect(compact.classes()).toContain('is-xs')
    expect(compact.attributes('style')).toContain('--tx-card-padding: 8px')
  })

  it('emits click only when clickable and enabled', async () => {
    const wrapper = mountCard({
      props: {
        clickable: true,
      },
    })

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)

    await wrapper.setProps({ disabled: true })
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)

    await wrapper.setProps({ clickable: false, disabled: false })
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
  })

  it('exposes button semantics and keyboard activation when clickable', async () => {
    const wrapper = mountCard({
      props: { clickable: true },
    })

    // A clickable card must be tab-reachable and announce button semantics.
    expect(wrapper.attributes('role')).toBe('button')
    expect(wrapper.attributes('tabindex')).toBe('0')

    // Enter and Space both activate through the same guard as a mouse click.
    await wrapper.trigger('keydown', { key: 'Enter' })
    await wrapper.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('click')).toHaveLength(2)

    // Disabled leaves the tab order and blocks keyboard activation.
    await wrapper.setProps({ disabled: true })
    expect(wrapper.attributes('tabindex')).toBeUndefined()
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    await wrapper.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('click')).toHaveLength(2)
  })

  it('does not turn a non-clickable card into a button or hijack nested keys', async () => {
    const wrapper = mountCard({
      props: { clickable: true },
      slots: { default: '<input class="inner" />' },
    })

    // Space typed inside a focusable child must not activate the card.
    await wrapper.find('.inner').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('click')).toBeUndefined()

    // A plain card carries no interactive semantics (no over-blocking).
    const plain = mountCard()
    expect(plain.attributes('role')).toBeUndefined()
    expect(plain.attributes('tabindex')).toBeUndefined()
  })

  it('renders loading overlay and forwards spinner size', () => {
    const wrapper = mountCard({
      props: {
        loading: true,
        loadingSpinnerSize: 20,
      },
    })

    expect(wrapper.classes()).toContain('is-loading')
    expect(wrapper.find('.tx-card__loading').exists()).toBe(true)
    expect(wrapper.find('.spinner-stub').attributes('data-size')).toBe('20')
  })

  it('maps mask and glass backgrounds to TxSurfaceLayer and registered FX renderers', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerMockFx()

    const mask = mountCard({
      props: {
        background: 'mask',
        maskOpacity: 1.4,
      },
    })

    expect(mask.findComponent(TxSurfaceLayer).props()).toMatchObject({
      mode: 'mask',
      opacity: 1,
      color: 'var(--tx-card-fake-background, var(--tx-bg-color-overlay, #fff))',
    })

    const glass = mountCard({
      props: {
        background: 'glass',
        glassBlur: false,
        glassOverlay: false,
      },
    })

    expect(glass.findComponent(MockFxSurface).props()).toMatchObject({
      mode: 'glass',
      blur: 0,
      overlayOpacity: 0,
    })
  })

  it('maps refraction props, canonical fx options, and light-follow state to registered FX surface', async () => {
    registerMockFx()

    const wrapper = mountCard({
      props: {
        surface: 'refraction',
        fx: {
          strength: 140,
          profile: 'cinematic',
          tone: 'balanced',
          angle: 540,
          lightFollowMouse: true,
          lightSpring: false,
        },
      },
    })

    const root = wrapper.element as HTMLElement
    root.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    } as DOMRect)

    await wrapper.trigger('mousemove', {
      clientX: 100,
      clientY: 100,
    })

    const surfaceProps = wrapper.findComponent(MockFxSurface).props()
    expect(surfaceProps).toMatchObject({
      mode: 'refraction',
      refractionStrength: 100,
      refractionProfile: 'cinematic',
      refractionTone: 'balanced',
      refractionLightX: 1,
      refractionLightY: 1,
    })
    expect(surfaceProps.refractionAngle).toBeCloseTo(119.25)
  })

  it('does not start surface motion on mouseleave when disabled', async () => {
    registerMockFx()
    const wrapper = mountCard({
      props: {
        disabled: true,
        inertial: true,
        background: 'glass',
      },
    })

    await wrapper.trigger('mouseleave')

    // A disabled card must stay fully inert: no moving=true flash to the surface.
    expect(wrapper.findComponent(MockFxSurface).props('moving')).toBe(false)
  })

  it('still starts return motion on mouseleave when enabled', async () => {
    registerMockFx()
    const wrapper = mountCard({
      props: {
        inertial: true,
        background: 'glass',
      },
    })

    await wrapper.trigger('mouseleave')

    // Guard must not over-block: an enabled inertial card still returns to rest.
    expect(wrapper.findComponent(MockFxSurface).props('moving')).toBe(true)
  })

  it('delegates flowLight to registered flow-light FX component and draws none by default', () => {
    registerTxFxComponent('flow-light', MockFlowLight)

    const lit = mountCard({
      props: { surface: 'solid', flowLight: 'aurora', flowLightIntensity: 0.6 },
      slots: { default: 'Body' },
    })
    const light = lit.find('.tx-card__surface .tx-flow-light--aurora')
    expect(light.exists()).toBe(true)
    expect((light.element as HTMLElement).style.getPropertyValue('--tx-flow-light-intensity')).toBe('0.6')

    const plain = mountCard({ props: { surface: 'solid' }, slots: { default: 'Body' } })
    expect(plain.find('.tx-flow-light').exists()).toBe(false)
  })

  it('keeps concentric squircle radius unclobbered and insets surface/specular layers inside the solid 1px inset ring', () => {
    const wrapper = mountCard({ props: { radius: 24 } })
    const surfaceEl = wrapper.find('.tx-card__surface').element as HTMLElement

    // Core TxSurfaceLayer must not emit inline border-radius (which would override @include tx-squircle).
    expect(surfaceEl.style.borderRadius).toBe('')
    expect(surfaceEl.style.getPropertyValue('--tx-surface-radius')).toBe('24px')

    // Solid variant must inset background/specular/loading/cover by 1px so the inset ring is never covered,
    // and reset the surface inset to 0px in forced-colors mode where a real 1px border takes over.
    expect(txCardSource).toMatch(/&\.is-solid\s*\{[\s\S]*?--tx-card-surface-inset:\s*1px;[\s\S]*?@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?--tx-card-surface-inset:\s*0px;[\s\S]*?border:\s*1px solid CanvasText;/)
    expect(txCardSource).toMatch(/\.tx-card__surface\s*\{[\s\S]*?inset:\s*var\(--tx-card-surface-inset,\s*0px\);/)
    expect(txCardSource).toMatch(/\.tx-card__specular\s*\{[\s\S]*?inset:\s*var\(--tx-card-surface-inset,\s*0px\);/)
    expect(txCardSource).toMatch(/\.tx-card__loading\s*\{[\s\S]*?inset:\s*var\(--tx-card-surface-inset,\s*0px\);/)
    expect(txCardSource).toContain('margin: calc(var(--tx-card-padding, 12px) * -1 + var(--tx-card-surface-inset, 0px));')
  })
})
