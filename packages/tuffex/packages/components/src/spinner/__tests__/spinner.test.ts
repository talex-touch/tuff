import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import TxSpinner from '../src/TxSpinner.vue'

describe('txSpinner', () => {
  it('renders default animated spinner with accessibility attributes', () => {
    const wrapper = mount(TxSpinner)
    const spinner = wrapper.find('.tx-spinner')

    expect(spinner.exists()).toBe(true)
    expect(spinner.attributes('aria-busy')).toBe('true')
    expect(spinner.attributes('aria-live')).toBe('polite')
    expect(wrapper.find('.tx-spinner-container').exists()).toBe(true)
    expect(wrapper.find('.tx-spinner__svg').exists()).toBe(false)
  })

  it('forwards size and stroke width through CSS variables', () => {
    const wrapper = mount(TxSpinner, {
      props: {
        size: 32,
        strokeWidth: 4,
      },
    })
    const style = wrapper.find('.tx-spinner').attributes('style')

    expect(style).toContain('--tx-spinner-size: 32px')
    expect(style).toContain('--tx-spinner-stroke: 4')
  })

  it('renders SVG fallback when requested', () => {
    const wrapper = mount(TxSpinner, {
      props: {
        fallback: true,
        size: 24,
        strokeWidth: 3,
      },
    })
    const svg = wrapper.find('.tx-spinner__svg')
    const circle = wrapper.find('.tx-spinner__circle')

    expect(svg.exists()).toBe(true)
    expect(svg.attributes('width')).toBe('24')
    expect(svg.attributes('height')).toBe('24')
    expect(circle.attributes('stroke-width')).toBe('3')
    expect(wrapper.find('.tx-spinner-container').exists()).toBe(false)
  })

  it('renders 8-spoke radial spinner when variant="spokes"', () => {
    const wrapper = mount(TxSpinner, {
      props: {
        variant: 'spokes',
        size: 20,
      },
    })
    const spinner = wrapper.find('.tx-spinner')
    const svg = wrapper.find('.tx-spinner__spokes')
    const spokes = wrapper.findAll('.tx-spinner__spoke')

    expect(spinner.classes()).toContain('tx-spinner--spokes')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('width')).toBe('20')
    expect(svg.attributes('height')).toBe('20')
    expect(spokes).toHaveLength(8)
    expect(spokes[0]!.attributes('transform')).toBe('rotate(0 12 12)')
    expect(spokes[1]!.attributes('transform')).toBe('rotate(45 12 12)')
    expect(spokes[7]!.attributes('transform')).toBe('rotate(315 12 12)')
    expect(spokes[0]!.attributes('fill')).toBe('currentColor')
    expect(spokes[3]!.attributes('style')).toContain('--tx-spoke-i: 3')
    expect(wrapper.find('.tx-spinner-container').exists()).toBe(false)
    expect(wrapper.find('.tx-spinner__svg').exists()).toBe(false)
  })

  it('prefers fallback SVG circle when fallback is true even if variant="spokes"', () => {
    const wrapper = mount(TxSpinner, {
      props: {
        variant: 'spokes',
        fallback: true,
        size: 24,
      },
    })

    expect(wrapper.find('.tx-spinner__svg').exists()).toBe(true)
    expect(wrapper.find('.tx-spinner__spokes').exists()).toBe(false)
  })

  it('does not render when visible is false', () => {
    const wrapper = mount(TxSpinner, {
      props: {
        visible: false,
      },
    })

    expect(wrapper.find('.tx-spinner').exists()).toBe(false)
  })
})
