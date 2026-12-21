// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import type { PreviewCardPayload } from '@talex-touch/utils/core-box'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import PreviewResultCard from './PreviewResultCard.vue'

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    name: 'TxButton',
    props: ['variant', 'nativeType'],
    template: '<button type="button"><slot /></button>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: { value: 'en-US' }
  })
}))

function buildItem(payload: PreviewCardPayload): TuffItem {
  return {
    id: 'preview-provider:test',
    kind: 'preview',
    source: { type: 'system', id: 'preview-provider', name: 'Preview' },
    render: {
      mode: 'custom',
      custom: {
        type: 'vue',
        content: 'core-preview-card',
        data: payload
      }
    }
  } as unknown as TuffItem
}

describe('PreviewResultCard', () => {
  it('renders a live color swatch card with gamut, contrast, and 1-click copy for each format', async () => {
    const payload: PreviewCardPayload = {
      abilityId: 'preview.color',
      title: '#3b82f6',
      subtitle: 'Color',
      primaryValue: '#3B82F6',
      accentColor: '#3B82F6',
      meta: {
        resolvedQuery: '#3b82f6',
        colorPreview: {
          cssColor: 'rgb(59, 130, 246)',
          sourceFormat: 'hex',
          hex: '#3B82F6',
          rgb: 'rgb(59, 130, 246)',
          hsl: 'hsl(217, 91%, 60%)',
          oklch: 'oklch(0.6231 0.188 259.81)',
          alpha: 1,
          inSrgbGamut: true,
          inP3Gamut: true,
          gamut: 'srgb',
          relativeLuminance: 0.214,
          recommendedForeground: '#FFFFFF',
          contrast: {
            onWhite: { ratio: 3.68, grade: 'AA Large' },
            onBlack: { ratio: 5.71, grade: 'AA' }
          },
          formats: [
            { id: 'hex', label: 'HEX', value: '#3B82F6' },
            { id: 'rgb', label: 'RGB', value: 'rgb(59, 130, 246)' },
            { id: 'hsl', label: 'HSL', value: 'hsl(217, 91%, 60%)' },
            { id: 'oklch', label: 'OKLCH', value: 'oklch(0.6231 0.188 259.81)' }
          ]
        }
      }
    }

    const dispatched: Array<CustomEvent<{ value: string }>> = []
    const eventName = CoreBoxEvents.preview.copy.toEventName()
    const listener = (event: Event) => {
      dispatched.push(event as CustomEvent<{ value: string }>)
    }
    window.addEventListener(eventName, listener)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mount(PreviewResultCard, {
      props: { item: buildItem(payload), payload },
      global: {
        stubs: { TxButton: { template: '<button><slot /></button>' } }
      }
    })

    expect(wrapper.find('.gradient-border').exists()).toBe(true)
    expect(
      warnSpy.mock.calls.some((args) =>
        String(args[0] ?? '').includes('Failed to resolve component')
      )
    ).toBe(false)
    warnSpy.mockRestore()
    expect(wrapper.find('[data-testid="color-swatch-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('sRGB')
    expect(wrapper.text()).toContain('5.71:1')

    await wrapper.get('[data-testid="color-copy-oklch"]').trigger('click')
    expect(wrapper.emitted('copy-value')).toEqual([['oklch(0.6231 0.188 259.81)']])
    expect(dispatched[0]?.detail).toEqual({ value: 'oklch(0.6231 0.188 259.81)' })

    window.removeEventListener(eventName, listener)
    wrapper.unmount()
  })

  it('exposes copy-expression button for calculations and emits copy-primary on result button', async () => {
    const payload: PreviewCardPayload = {
      abilityId: 'preview.expression.basic',
      title: '12 * 12',
      subtitle: 'Quick math',
      primaryValue: '144',
      meta: {
        rawQuery: '12 * 12',
        resolvedQuery: '12 * 12'
      }
    }

    const wrapper = mount(PreviewResultCard, {
      props: { item: buildItem(payload), payload },
      global: {
        stubs: { TxButton: { template: '<button><slot /></button>' } }
      }
    })

    await wrapper.get('[data-testid="preview-copy-expression-btn"]').trigger('click')
    expect(wrapper.emitted('copy-value')).toEqual([['12 * 12']])

    await wrapper.get('[data-testid="preview-copy-primary-btn"]').trigger('click')
    expect(wrapper.emitted('copy-primary')).toHaveLength(1)

    wrapper.unmount()
  })
})
