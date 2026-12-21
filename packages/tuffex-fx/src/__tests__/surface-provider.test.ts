import { TxCard } from '@talex-touch/tuffex/card'
import { getTxFxComponent, getTxSurfaceRenderer, resetTxSurfaceRenderers } from '@talex-touch/tuffex/utils'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { registerTuffexFxSurface, TxSurfaceProvider } from '../surface-provider'

describe('@talex-touch/tuffex-fx TxSurfaceProvider', () => {
  afterEach(() => {
    resetTxSurfaceRenderers()
  })

  it('degrades TxCard cleanly to solid when FX renderer is not registered, and renders refraction by default once registered', () => {
    const unregistered = mount(TxCard, {
      slots: { default: () => 'Degraded Card' },
    })

    expect(getTxSurfaceRenderer('refraction')).toBeNull()
    expect(unregistered.find('.tx-card').classes()).toContain('is-bg-solid')
    expect(unregistered.find('.tx-card').attributes('data-surface-degraded')).toBe('true')
    expect(unregistered.find('.tx-base-surface').exists()).toBe(false)
    unregistered.unmount()

    const dispose = registerTuffexFxSurface()
    const defaultRefraction = mount(TxCard, {
      slots: { default: () => 'Default Refraction Card' },
    })
    expect(defaultRefraction.find('.tx-card').classes()).toContain('is-bg-refraction')
    expect(defaultRefraction.find('.tx-card').attributes('data-surface')).toBe('refraction')
    expect(defaultRefraction.find('.tx-base-surface').exists()).toBe(true)
    defaultRefraction.unmount()
    dispose()
  })

  it('auto-registers refraction renderer and upgrades descendant TxCard under <TxSurfaceProvider mode="refraction">', () => {
    const Host = defineComponent({
      setup() {
        return () => h(TxSurfaceProvider, { mode: 'refraction' }, {
          default: () => h(TxCard, null, { default: () => 'Refraction Card' }),
        })
      },
    })

    const wrapper = mount(Host)

    expect(getTxSurfaceRenderer('refraction')).not.toBeNull()
    expect(getTxFxComponent('glass-surface')).not.toBeNull()
    expect(getTxFxComponent('flow-light')).not.toBeNull()
    expect(wrapper.find('.tx-card').classes()).toContain('is-bg-refraction')
    expect(wrapper.find('.tx-base-surface').exists()).toBe(true)
  })

  it('registerTuffexFxSurface teardown cleanly unregisters renderers', () => {
    const dispose = registerTuffexFxSurface()
    expect(getTxSurfaceRenderer('refraction')).not.toBeNull()
    dispose()
    expect(getTxSurfaceRenderer('refraction')).toBeNull()
  })
})
