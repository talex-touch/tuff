import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { registerTxFxComponent, resetTxFxComponents } from '../../../../utils/surface-provider'
import TxBadge from '../src/TxBadge.vue'
import txBadgeSource from '../src/TxBadge.vue?raw'

interface ResizeObserverControl {
  ResizeObserverMock: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  emitWidth: (width: number) => void
  observe: ReturnType<typeof vi.fn>
}

function installResizeObserver(): ResizeObserverControl {
  let callback: ResizeObserverCallback | undefined
  const observe = vi.fn()
  const disconnect = vi.fn()
  const ResizeObserverMock = vi.fn((nextCallback: ResizeObserverCallback) => {
    callback = nextCallback
    return { disconnect, observe }
  })

  vi.stubGlobal('ResizeObserver', ResizeObserverMock)

  return {
    ResizeObserverMock,
    disconnect,
    observe,
    emitWidth(width: number): void {
      callback?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver)
    },
  }
}

describe('txBadge', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  })

  enableAutoUnmount(afterEach)

  afterEach(() => {
    resetTxFxComponents()
    vi.unstubAllGlobals()
  })

  it('renders value and variant class', () => {
    const wrapper = mount(TxBadge, {
      props: {
        value: 'New',
        variant: 'primary',
      },
    })

    expect(wrapper.text()).toBe('New')
    expect(wrapper.classes()).toContain('tx-badge--primary')
  })

  it('renders default slot as custom pill content', () => {
    const wrapper = mount(TxBadge, {
      props: {
        value: 8,
      },
      slots: {
        default: '<strong>Beta</strong>',
      },
    })

    expect(wrapper.text()).toBe('Beta')
    expect(wrapper.find('strong').exists()).toBe(true)
  })

  it('renders dot mode without value text', () => {
    const wrapper = mount(TxBadge, {
      props: {
        dot: true,
        value: 8,
        variant: 'error',
      },
    })

    expect(wrapper.classes()).toContain('tx-badge--dot')
    expect(wrapper.find('.tx-badge__dot').exists()).toBe(true)
    expect(wrapper.text()).toBe('')
  })

  it('applies custom color variables', () => {
    const wrapper = mount(TxBadge, {
      props: {
        value: 3,
        color: '#111827',
      },
    })

    expect(wrapper.attributes('style')).toContain('--tx-badge-bg: #111827')
    expect(wrapper.attributes('style')).toContain('--tx-badge-text: #ffffff')
  })

  it('keeps a custom-color dot visible via a dedicated dot color variable', () => {
    const wrapper = mount(TxBadge, {
      props: {
        dot: true,
        color: '#22c55e',
      },
    })

    // Before the fix the dot inherited the forced white text color and vanished
    // against the white-filled badge. Its color must derive from the custom color.
    expect(wrapper.attributes('style')).toContain('--tx-badge-dot: #22c55e')
    expect(wrapper.attributes('style')).toContain('--tx-badge-bg: #22c55e')
    expect(wrapper.find('.tx-badge__dot').exists()).toBe(true)
  })

  it('renders numeric values natively by default and upgrades through registered text-morph FX', async () => {
    const numeric = mount(TxBadge, { props: { value: 8 }, attachTo: document.body })
    await nextTick()

    expect(numeric.find('.tx-badge__number').exists()).toBe(true)
    expect(numeric.find('.tx-badge__number').text()).toBe('8')

    const text = mount(TxBadge, { props: { value: 'New' } })
    expect(text.find('.tx-badge__number').exists()).toBe(false)
    expect(text.text()).toBe('New')
    numeric.unmount()

    const MockTextMorph = defineComponent({
      name: 'MockTextMorph',
      props: { text: { type: [String, Number], default: '' }, numbers: { type: Boolean, default: false } },
      setup(props) {
        return () => {
          const str = String(props.text)
          return h('span', { class: 'mock-text-morph', 'data-numbers': String(props.numbers) }, [
            h('span', { 'tx-morph-sr': '' }, str),
            ...str.split('').map((ch, i) => h('span', { key: i, 'tx-morph-slot': '', 'tx-morph-kind': 'digit' }, ch)),
          ])
        }
      },
    })
    registerTxFxComponent('text-morph', MockTextMorph)

    const upgraded = mount(TxBadge, { props: { value: 8 }, attachTo: document.body })
    await nextTick()
    expect(upgraded.find('[tx-morph-sr]').text()).toBe('8')
    expect(upgraded.find('[tx-morph-slot][tx-morph-kind="digit"]').exists()).toBe(true)
    upgraded.unmount()
  })

  it('updates numeric values in place when the value gains a digit', async () => {
    const MockTextMorph = defineComponent({
      name: 'MockTextMorph',
      props: { text: { type: [String, Number], default: '' } },
      setup(props) {
        return () => {
          const str = String(props.text)
          return h('span', { class: 'mock-text-morph' }, [
            h('span', { 'tx-morph-sr': '' }, str),
            ...str.split('').map((ch, i) => h('span', { key: i, 'tx-morph-slot': '' }, ch)),
          ])
        }
      },
    })
    registerTxFxComponent('text-morph', MockTextMorph)

    const wrapper = mount(TxBadge, { props: { value: 9 }, attachTo: document.body })
    await nextTick()

    await wrapper.setProps({ value: 10 })
    await nextTick()

    expect(wrapper.find('[tx-morph-sr]').text()).toBe('10')
    expect(wrapper.findAll('[tx-morph-slot]')).toHaveLength(2)

    wrapper.unmount()
  })

  it('sizes numeric badges from the engine rather than a measured inline width', async () => {
    const observer = installResizeObserver()
    const wrapper = mount(TxBadge, { props: { value: 8 }, attachTo: document.body })
    await nextTick()

    expect(wrapper.classes()).toContain('tx-badge--numeric')
    // The pill follows the morph root's own width animation, so nothing measures
    // the number and nothing writes a width back onto the badge.
    expect(wrapper.element.style.width).toBe('')
    expect(observer.ResizeObserverMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('keeps text, slotted, and dot badges intrinsically sized', async () => {
    const observer = installResizeObserver()
    const text = mount(TxBadge, { props: { value: 'New' } })
    const slotted = mount(TxBadge, {
      props: { value: 8 },
      slots: { default: '<strong>Custom</strong>' },
    })
    const dot = mount(TxBadge, { props: { dot: true, value: 8 } })
    await nextTick()

    for (const wrapper of [text, slotted, dot]) {
      expect(wrapper.classes()).not.toContain('tx-badge--numeric')
      expect(wrapper.element.style.width).toBe('')
    }
    expect(observer.ResizeObserverMock).not.toHaveBeenCalled()
  })

  it('pops closed via open=false and only animates the entrance after a real toggle', async () => {
    const wrapper = mount(TxBadge, { props: { value: 3, open: true } })
    // First mount never plays the entrance.
    expect(wrapper.classes()).not.toContain('is-open')
    expect(wrapper.classes()).not.toContain('is-closed')

    await wrapper.setProps({ open: false })
    expect(wrapper.classes()).toContain('is-closed')

    await wrapper.setProps({ open: true })
    expect(wrapper.classes()).toContain('is-open')
    expect(wrapper.classes()).not.toContain('is-closed')
  })

  it('aligns sizing with inset rings and clears border/ring chrome on dot mode', () => {
    const custom = mount(TxBadge, { props: { value: 3, color: '#111827' } })
    expect(custom.attributes('style')).toContain('--tx-badge-border: transparent')

    expect(txBadgeSource).toContain('--tx-badge-height: 20px;')
    expect(txBadgeSource).toContain('--tx-badge-radius: 999px;')
    expect(txBadgeSource).toContain('box-shadow: inset 0 0 0 1px var(--tx-badge-border, transparent);')
    expect(txBadgeSource).toContain('box-shadow: none;')
  })
})
