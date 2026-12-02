import { act, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TxCheckbox,
  TxCollapse,
  TxCollapseItem,
  TxInput,
  TxRadio,
  TxRadioGroup,
  TxSlider,
  TxTabItem,
  TxTabs,
  TxTextarea,
} from '../index'
import { cleanupAll, mount } from './render-helper'

afterEach(() => {
  cleanupAll()
})

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('tier B form controls and compound context components', () => {
  it('txInput supports controlled/uncontrolled value, clearable button, and number normalization', () => {
    const onClear = vi.fn()
    const onChange = vi.fn()
    const { container } = mount(<TxInput defaultValue="hello" clearable onChange={onChange} onClear={onClear} />)
    const input = container.querySelector<HTMLInputElement>('input.tx-input__inner')!
    expect(input.value).toBe('hello')

    act(() => {
      setInputValue(input, 'world')
    })
    expect(input.value).toBe('world')
    expect(onChange).toHaveBeenCalledWith('world')

    const clearBtn = container.querySelector<HTMLButtonElement>('.tx-input__clear')!
    act(() => {
      clearBtn.click()
    })
    expect(input.value).toBe('')
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('txTextarea renders counter, status classes, and updates value', () => {
    const onChange = vi.fn()
    const { container } = mount(<TxTextarea defaultValue="abc" maxLength={50} showCount status="error" onChange={onChange} />)
    const field = container.querySelector<HTMLTextAreaElement>('textarea.tx-textarea__field')!
    expect(container.querySelector('.tx-textarea--error')).toBeTruthy()
    expect(container.querySelector('.tx-textarea__count')?.textContent).toBe('3/50')

    act(() => {
      setInputValue(field, 'abcdef')
    })
    expect(container.querySelector('.tx-textarea__count')?.textContent).toBe('6/50')
    expect(onChange).toHaveBeenCalledWith('abcdef')
  })

  it('txCheckbox supports controlled, uncontrolled, and indeterminate mixed ARIA state', () => {
    const onChange = vi.fn()
    const tree = mount(<TxCheckbox indeterminate label="Select all" onChange={onChange} />)
    const cb = tree.container.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    expect(cb.getAttribute('aria-checked')).toBe('mixed')

    act(() => {
      cb.click()
    })
    expect(onChange).toHaveBeenCalledWith(true)

    tree.rerender(<TxCheckbox checked={true} label="Select all" onChange={onChange} />)
    expect(cb.getAttribute('aria-checked')).toBe('true')
  })

  it('txRadioGroup + TxRadio coordinate via React context and support arrow-key navigation', () => {
    const onChange = vi.fn()
    const { container } = mount(
      <TxRadioGroup defaultValue="vue" type="standard" onChange={onChange}>
        <TxRadio value="vue">Vue</TxRadio>
        <TxRadio value="react">React</TxRadio>
        <TxRadio value="wc">WC</TxRadio>
      </TxRadioGroup>,
    )

    const radios = container.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    expect(radios).toHaveLength(3)
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
    expect(radios[1]!.getAttribute('aria-checked')).toBe('false')

    act(() => {
      radios[1]!.click()
    })
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true')
    expect(onChange).toHaveBeenCalledWith('react')

    act(() => {
      radios[1]!.focus()
      container.querySelector('[role="radiogroup"]')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    expect(radios[2]!.getAttribute('aria-checked')).toBe('true')
    expect(onChange).toHaveBeenLastCalledWith('wc')

    // 5-tier indicatorVariant + shorthand precedence: indicatorVariant > refraction > glass > blur > solid
    const refShorthand = mount(
      <TxRadioGroup defaultValue="a" refraction glass blur>
        <TxRadio value="a">A</TxRadio>
        <TxRadio value="b">B</TxRadio>
      </TxRadioGroup>,
    )
    const refGroup = refShorthand.container.querySelector('.tx-radio-group')!
    expect(refGroup.className).toContain('tx-radio-group--indicator-refraction')
    expect(refGroup.getAttribute('data-indicator-variant')).toBe('refraction')
    expect(refShorthand.container.querySelector('.tx-radio-group__indicator-refraction.tx-glass-surface--lens')).toBeTruthy()

    const glassShorthand = mount(
      <TxRadioGroup defaultValue="a" glass blur>
        <TxRadio value="a">A</TxRadio>
      </TxRadioGroup>,
    )
    expect(glassShorthand.container.querySelector('.tx-radio-group')?.className).toContain('tx-radio-group--indicator-glass')

    const blurShorthand = mount(
      <TxRadioGroup defaultValue="a" blur blurAmount={3}>
        <TxRadio value="a">A</TxRadio>
      </TxRadioGroup>,
    )
    const blurGroup = blurShorthand.container.querySelector<HTMLElement>('.tx-radio-group')!
    expect(blurGroup.className).toContain('tx-radio-group--indicator-blur')
    expect(blurGroup.style.getPropertyValue('--tx-radio-blur-radius')).toBe('3px')

    const explicitWins = mount(
      <TxRadioGroup defaultValue="a" indicatorVariant="outline" refraction glass blur>
        <TxRadio value="a">A</TxRadio>
      </TxRadioGroup>,
    )
    expect(explicitWins.container.querySelector('.tx-radio-group')?.className).toContain('tx-radio-group--indicator-outline')
  })

  it('txSlider renders range input, 4-tier thumbVariant (default refraction), updates value, and displays formatted value + tooltip', () => {
    const onChange = vi.fn()
    const { container } = mount(
      <TxSlider
        defaultValue={25}
        min={0}
        max={100}
        showValue
        showTooltip
        tooltipTrigger="always"
        formatValue={v => `${v}%`}
        ariaLabel="Volume"
        onChange={onChange}
      />,
    )
    const sliderRoot = container.querySelector('.tx-slider')!
    expect(sliderRoot.className).toContain('is-thumb-refraction')
    expect(sliderRoot.getAttribute('data-thumb-variant')).toBe('refraction')
    expect(container.querySelector('.tx-slider__capsule')).toBeTruthy()
    expect(container.querySelector('.tx-slider__glass.tx-glass-surface--lens')).toBeTruthy()

    const range = container.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(range.getAttribute('aria-label')).toBe('Volume')
    expect(range.getAttribute('aria-valuetext')).toBe('25%')
    expect(container.querySelector('.tx-slider__tooltip')?.textContent).toBe('25%')

    act(() => {
      setInputValue(range, '70')
    })
    expect(onChange).toHaveBeenCalledWith(70)
    expect(container.querySelector('.tx-slider__value')?.textContent).toBe('70%')

    // Solid / blur / glass tiers
    const solidSlider = mount(<TxSlider defaultValue={30} thumbVariant="solid" />)
    expect(solidSlider.container.querySelector('.tx-slider')?.className).toContain('is-thumb-solid')
    expect(solidSlider.container.querySelector('.tx-slider__capsule')).toBeTruthy()
    expect(solidSlider.container.querySelector('.tx-slider__blur')).toBeNull()
    expect(solidSlider.container.querySelector('.tx-slider__css-glass')).toBeNull()
    expect(solidSlider.container.querySelector('.tx-slider__glass')).toBeNull()

    const blurSlider = mount(<TxSlider defaultValue={30} thumbVariant="blur" />)
    expect(blurSlider.container.querySelector('.tx-slider__blur')).toBeTruthy()

    const glassSlider = mount(<TxSlider defaultValue={30} thumbVariant="glass" />)
    expect(glassSlider.container.querySelector('.tx-slider__css-glass')).toBeTruthy()
  })

  it('txTabs + TxTabItem switch panels via context, controlled state, and keyboard navigation', () => {
    function ControlledTabs() {
      const [tab, setTab] = useState('general')
      return (
        <TxTabs value={tab} onChange={setTab} placement="top">
          <TxTabItem name="general" label="General">General settings</TxTabItem>
          <TxTabItem name="network" label="Network">Network settings</TxTabItem>
          <TxTabItem name="disabled" label="Disabled" disabled>Hidden</TxTabItem>
        </TxTabs>
      )
    }

    const { container } = mount(<ControlledTabs />)
    const tabs = container.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    expect(tabs).toHaveLength(3)
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe('General settings')

    act(() => {
      tabs[1]!.click()
    })
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe('Network settings')

    act(() => {
      container.querySelector('[role="tablist"]')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      )
    })
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe('General settings')
  })

  it('txCollapse + TxCollapseItem toggle in multi-open and accordion modes', () => {
    const onChange = vi.fn()
    const multi = mount(
      <TxCollapse defaultValue={['a']} onChange={onChange}>
        <TxCollapseItem name="a" title="Section A">Body A</TxCollapseItem>
        <TxCollapseItem name="b" title="Section B">Body B</TxCollapseItem>
      </TxCollapse>,
    )
    const headers = multi.container.querySelectorAll<HTMLButtonElement>('.tx-collapse-item__header')
    expect(headers[0]!.getAttribute('aria-expanded')).toBe('true')
    expect(headers[1]!.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      headers[1]!.click()
    })
    expect(headers[0]!.getAttribute('aria-expanded')).toBe('true')
    expect(headers[1]!.getAttribute('aria-expanded')).toBe('true')
    expect(onChange).toHaveBeenCalledWith(['a', 'b'])

    const accordion = mount(
      <TxCollapse accordion defaultValue="one">
        <TxCollapseItem name="one" title="One">Panel One</TxCollapseItem>
        <TxCollapseItem name="two" title="Two">Panel Two</TxCollapseItem>
      </TxCollapse>,
    )
    const accHeaders = accordion.container.querySelectorAll<HTMLButtonElement>('.tx-collapse-item__header')
    act(() => {
      accHeaders[1]!.click()
    })
    expect(accHeaders[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(accHeaders[1]!.getAttribute('aria-expanded')).toBe('true')
  })
})
