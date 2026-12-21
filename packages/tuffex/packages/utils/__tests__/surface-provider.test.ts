// @vitest-environment jsdom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import TxCard from '../../components/src/card/src/TxCard.vue'
import TxDrawer from '../../components/src/drawer/src/TxDrawer.vue'
import TxModal from '../../components/src/modal/src/TxModal.vue'
import {
  registerTxFxComponent,
  registerTxSurfaceRenderer,
  resetTxFxComponents,
  resetTxSurfaceRenderers,
  resetTxSurfaceWarnings,
  TX_DEFAULT_SURFACE_MODE,
  TxSurfaceLayer,
  TxSurfaceProvider,
  unregisterTxSurfaceRenderer,
  useTxFxComponent,
  useTxSurface,
} from '../surface-provider'

afterEach(() => {
  resetTxSurfaceRenderers()
  resetTxFxComponents()
  resetTxSurfaceWarnings()
  vi.restoreAllMocks()
})

enableAutoUnmount(afterEach)

const MockFxSurface = defineComponent({
  name: 'MockFxSurface',
  props: {
    mode: { type: String, default: 'refraction' },
    radius: { type: [Number, String], default: undefined },
    refractionStrength: { type: Number, default: undefined },
    refractionTone: { type: String, default: undefined },
    preset: { type: String, default: undefined },
  },
  setup(props, { slots, attrs }) {
    return () =>
      h(
        'div',
        {
          ...attrs,
          'class': ['mock-fx-surface', attrs.class],
          'data-mock-fx-mode': props.mode,
          'data-mock-fx-radius': props.radius,
          'data-mock-fx-strength': props.refractionStrength,
          'data-mock-fx-tone': props.refractionTone,
          'data-mock-fx-preset': props.preset,
        },
        slots.default?.(),
      )
  },
})

describe('surface-provider inversion layer', () => {
  it('defaults to refraction and degrades silently to solid when no FX renderer is registered', () => {
    expect(TX_DEFAULT_SURFACE_MODE).toBe('refraction')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    let snapshot: ReturnType<typeof useTxSurface> | null = null
    const Probe = defineComponent({
      setup() {
        snapshot = useTxSurface()
        return () => h('div', { 'data-mode': snapshot!.mode.value })
      },
    })

    const wrapper = mount(Probe)
    expect(wrapper.attributes('data-mode')).toBe('solid')
    expect(snapshot!.mode.value).toBe('solid')
    expect(snapshot!.requestedMode.value).toBe('refraction')
    expect(snapshot!.degraded.value).toBe(true)
    expect(snapshot!.rendererComponent.value).toBeNull()
    // Implicit default degradation must NOT spam console warnings in non-FX hosts/tests.
    expect(warn).not.toHaveBeenCalled()

    // Registering FX renderer immediately resolves default to refraction without needing a provider.
    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction'],
      component: MockFxSurface,
    })
    expect(snapshot!.mode.value).toBe('refraction')
    expect(snapshot!.degraded.value).toBe(false)
    expect(snapshot!.rendererComponent.value).toBe(MockFxSurface)
  })

  it('degrades cleanly to solid with a deduped dev warning when refraction is requested without FX registered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const wrapper = mount(TxCard, {
      props: { surface: 'refraction' },
      slots: { default: () => 'Degraded card' },
    })

    const surfaceEl = wrapper.find('.tx-card__surface')
    expect(wrapper.attributes('data-surface')).toBe('solid')
    expect(surfaceEl.attributes('data-surface')).toBe('solid')
    expect(surfaceEl.attributes('data-surface-requested')).toBe('refraction')
    expect(surfaceEl.attributes('data-surface-degraded')).toBe('true')
    expect(wrapper.classes()).toContain('is-bg-solid')
    expect(wrapper.find('.tx-surface-layer--degraded').exists()).toBe(true)
    expect(wrapper.find('.mock-fx-surface').exists()).toBe(false)
    expect(wrapper.text()).toContain('Degraded card')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('tuffex-fx')

    // Second mount with same component & mode should not spam warnings.
    mount(TxCard, { props: { background: 'refraction' } })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('does not spam console warnings when mounting default TxCard without FX registered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const wrapper = mount(TxCard, {
      slots: { default: () => 'Default card' },
    })

    const surfaceEl = wrapper.find('.tx-card__surface')
    expect(wrapper.attributes('data-surface')).toBe('solid')
    expect(surfaceEl.attributes('data-surface-requested')).toBe('refraction')
    expect(surfaceEl.attributes('data-surface-degraded')).toBe('true')
    expect(warn).not.toHaveBeenCalled()
  })

  it('upgrades descendant TxCard, TxModal, and TxDrawer automatically under <TxSurfaceProvider mode="refraction"> when FX renderer is registered', async () => {
    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction', 'glass'],
      component: MockFxSurface,
    })

    const App = defineComponent({
      setup() {
        return () =>
          h(TxSurfaceProvider, { mode: 'refraction', fx: { tone: 'vivid', strength: 72 } }, {
            default: () => [
              h(TxCard, null, { default: () => 'Card body' }),
              h(TxModal, { modelValue: true, title: 'Modal title' }, { default: () => 'Modal body' }),
              h(TxDrawer, { visible: true, title: 'Drawer title' }, { default: () => 'Drawer body' }),
            ],
          })
      },
    })

    const wrapper = mount(App, {
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })
    await nextTick()

    const card = wrapper.find('.tx-card')
    expect(card.attributes('data-surface')).toBe('refraction')
    expect(card.classes()).toContain('is-bg-refraction')
    const cardFx = card.find('.mock-fx-surface')
    expect(cardFx.exists()).toBe(true)
    expect(cardFx.attributes('data-mock-fx-mode')).toBe('refraction')
    expect(cardFx.attributes('data-mock-fx-tone')).toBe('vivid')
    expect(cardFx.attributes('data-mock-fx-strength')).toBe('72')

    const modalSurface = wrapper.find('.tx-modal__surface.mock-fx-surface')
    expect(modalSurface.exists()).toBe(true)
    expect(modalSurface.attributes('data-mock-fx-mode')).toBe('refraction')

    const drawerSurface = wrapper.find('.tx-drawer__surface.mock-fx-surface')
    expect(drawerSurface.exists()).toBe(true)
    expect(drawerSurface.attributes('data-mock-fx-mode')).toBe('refraction')
  })

  it('supports nested TxSurfaceProvider overrides and local TxCard surface/fx overrides', () => {
    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction', 'glass'],
      component: MockFxSurface,
    })

    const App = defineComponent({
      setup() {
        return () =>
          h(TxSurfaceProvider, { mode: 'refraction', fx: 'mist' }, {
            default: () => [
              h(TxCard, { class: 'outer-card' }, { default: () => 'Outer' }),
              h(TxCard, { class: 'local-solid-card', surface: 'solid' }, { default: () => 'Local solid' }),
              h(TxCard, { class: 'local-fx-card', fx: { strength: 88, tone: 'vivid' } }, { default: () => 'Custom fx' }),
              h(TxSurfaceProvider, { mode: 'elevated' }, {
                default: () => h(TxCard, { class: 'nested-card' }, { default: () => 'Nested elevated' }),
              }),
            ],
          })
      },
    })

    const wrapper = mount(App)
    expect(wrapper.find('.outer-card .mock-fx-surface').attributes('data-mock-fx-tone')).toBe('mist')
    expect(wrapper.find('.local-solid-card').attributes('data-surface')).toBe('solid')
    expect(wrapper.find('.local-solid-card .mock-fx-surface').exists()).toBe(false)
    expect(wrapper.find('.local-fx-card .mock-fx-surface').attributes('data-mock-fx-strength')).toBe('88')
    expect(wrapper.find('.local-fx-card .mock-fx-surface').attributes('data-mock-fx-tone')).toBe('vivid')
    expect(wrapper.find('.nested-card').attributes('data-surface')).toBe('elevated')
    expect(wrapper.find('.nested-card .mock-fx-surface').exists()).toBe(false)
  })

  it('reactively upgrades already-mounted TxSurfaceLayer when FX renderer is registered later', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const wrapper = mount(TxSurfaceLayer, {
      props: { mode: 'refraction' },
      slots: { default: () => 'Live content' },
    })

    expect(wrapper.attributes('data-surface')).toBe('solid')
    expect(wrapper.attributes('data-surface-degraded')).toBe('true')
    expect(wrapper.find('.mock-fx-surface').exists()).toBe(false)

    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction'],
      component: MockFxSurface,
    })
    await nextTick()

    expect(wrapper.classes()).toContain('mock-fx-surface')
    expect(wrapper.attributes('data-mock-fx-mode')).toBe('refraction')

    unregisterTxSurfaceRenderer('mock-fx')
    await nextTick()

    expect(wrapper.attributes('data-surface')).toBe('solid')
  })

  it('reactively resolves optional FX components via registerTxFxComponent/useTxFxComponent', async () => {
    const MockMorph = defineComponent({
      name: 'MockMorph',
      props: { text: { type: String, default: '' } },
      setup(props) {
        return () => h('span', { class: 'mock-morph' }, props.text)
      },
    })

    const Consumer = defineComponent({
      setup() {
        const comp = useTxFxComponent('text-morph')
        return () => (comp.value ? h(comp.value, { text: 'FX' }) : h('span', { class: 'native-fallback' }, 'Plain'))
      },
    })

    const wrapper = mount(Consumer)
    expect(wrapper.find('.native-fallback').text()).toBe('Plain')

    registerTxFxComponent('text-morph', MockMorph)
    await nextTick()
    expect(wrapper.find('.mock-morph').text()).toBe('FX')
  })

  it('exposes radius via --tx-surface-radius CSS var without inline border-radius in core mode, while forwarding radius to FX renderers', async () => {
    const core = mount(TxSurfaceLayer, {
      props: { mode: 'solid', radius: 18 },
    })

    const el = core.element as HTMLElement
    expect(el.style.borderRadius).toBe('')
    expect(el.style.getPropertyValue('--tx-surface-radius')).toBe('18px')

    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction'],
      component: MockFxSurface,
    })

    const fx = mount(TxSurfaceLayer, {
      props: { mode: 'refraction', radius: 18 },
    })
    expect(fx.attributes('data-mock-fx-radius')).toBe('18')
  })
})
