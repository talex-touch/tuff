import { resetTxSurfaceWarnings } from '@talex-touch/tuffex-core'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import {
  registerTxSurfaceRenderer,
  resetTxSurfaceRenderers,
} from '../../../../utils/surface-provider'
import { TX_SECTION_DEFAULTS, TX_SECTION_VARIANTS, TxSection } from '../index'
import txSectionSource from '../src/TxSection.vue?raw'

const MockFxSurface = defineComponent({
  name: 'MockFxSurface',
  props: ['mode'],
  template: '<div class="mock-fx-surface" :data-mode="mode" />',
})

describe('txSection', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetTxSurfaceRenderers()
    resetTxSurfaceWarnings()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    resetTxSurfaceRenderers()
    warnSpy.mockRestore()
  })

  it('defaults surface to refraction (degrading cleanly to solid without FX registered) and exports Kumo-style variant schema', () => {
    expect(TX_SECTION_DEFAULTS).toEqual({ surface: 'refraction', spacing: 'base' })
    expect(Object.keys(TX_SECTION_VARIANTS.surface)).toEqual(['refraction', 'solid', 'elevated', 'recessed', 'plain'])

    const wrapper = mount(TxSection, {
      props: {
        title: 'Notifications',
        description: 'Choose which alerts reach your inbox.',
      },
      slots: {
        actions: '<button type="button">Mute all</button>',
        default: '<p>Notification toggles</p>',
        footer: '<span>Saved automatically</span>',
      },
    })

    const section = wrapper.find('section.tx-section')
    expect(section.attributes('data-surface')).toBe('solid')
    expect(section.attributes('data-surface-requested')).toBe('refraction')
    expect(section.attributes('data-surface-degraded')).toBe('true')
    expect(section.attributes('data-padded')).toBe('true')
    expect(section.classes()).toContain('tx-section--surface-solid')
    expect(section.classes()).toContain('tx-section--padded')

    const title = wrapper.find('h2.tx-section__title')
    expect(title.text()).toBe('Notifications')
    expect(title.attributes('id')).toBeTruthy()
    expect(section.attributes('aria-labelledby')).toBe(title.attributes('id'))
    expect(wrapper.find('.tx-section__description').text()).toBe('Choose which alerts reach your inbox.')
    expect(wrapper.find('.tx-section__actions button').text()).toBe('Mute all')
    expect(wrapper.find('.tx-section__body p').text()).toBe('Notification toggles')
    expect(wrapper.find('footer.tx-section__footer').text()).toBe('Saved automatically')
    expect(warnSpy).not.toHaveBeenCalled()

    // When FX renderer is registered, default TxSection renders refraction automatically.
    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction'],
      component: MockFxSurface,
    })
    const upgraded = mount(TxSection, { props: { title: 'Glass Section' } })
    expect(upgraded.find('section.tx-section').attributes('data-surface')).toBe('refraction')
    expect(upgraded.find('section.tx-section').classes()).toContain('tx-section--surface-refraction')
    expect(upgraded.find('.mock-fx-surface').exists()).toBe(true)
  })

  it('supports plain/recessed/elevated surfaces, unpadded mode, and normalizes legacy pure/refraction cleanly', () => {
    const plain = mount(TxSection, {
      props: { surface: 'plain', padded: false, divided: true, headingLevel: 3, title: 'Details' },
    })
    expect(plain.find('section').classes()).toContain('tx-section--surface-plain')
    expect(plain.find('section').classes()).toContain('tx-section--unpadded')
    expect(plain.find('section').classes()).toContain('tx-section--divided')
    expect(plain.find('h3.tx-section__title').exists()).toBe(true)

    const legacy = mount(TxSection, { props: { surface: 'pure' } })
    expect(legacy.find('section').attributes('data-surface')).toBe('solid')
    expect(warnSpy).toHaveBeenCalledTimes(1)

    const fxFallback = mount(TxSection, { props: { surface: 'refraction' } })
    expect(fxFallback.find('section').attributes('data-surface')).toBe('solid')
    expect(fxFallback.find('section').classes()).toContain('tx-section--surface-solid')
  })

  it('provides forced-colors outline fallback for inset-ring surfaces', () => {
    expect(txSectionSource).toMatch(
      /@media \(forced-colors: active\)\s*\{[\s\S]*\.tx-section--surface-solid[\s\S]*\.tx-section--surface-elevated[\s\S]*\.tx-section--surface-recessed[\s\S]*outline:\s*1px solid ButtonBorder;/,
    )
  })

  it('registers through install()', () => {
    const app = { component: vi.fn() }
    TxSection.install?.(app as any)
    expect(app.component).toHaveBeenCalledWith('TxSection', TxSection)
  })
})
