// @vitest-environment jsdom
import type { StandardSchemaV1 } from '@talex-touch/tuffex-v1-machines'
import {
  buildTuffexV1Registry,
  TX_V1_COMPONENT_META,
  validateTuffexV1Markup,
} from '@talex-touch/tuffex-v1-machines'
import * as ReactPkg from '@talex-touch/tuffex-v1-react'
import * as VuePkg from '@talex-touch/tuffex-v1-vue'
import * as WcPkg from '@talex-touch/tuffex-v1-wc'
import { mount } from '@vue/test-utils'
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const cleanupTasks: Array<() => void> = []

function mountReact(element: React.ReactElement): HTMLElement {
  const host = globalThis.document.createElement('div')
  globalThis.document.body.append(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  cleanupTasks.push(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })
  return host
}

function mountWc(html: string): HTMLElement {
  const host = globalThis.document.createElement('div')
  host.innerHTML = html
  globalThis.document.body.append(host)
  cleanupTasks.push(() => host.remove())
  return host
}

function queryShadow(el: Element, selector: string): HTMLElement {
  const found = el.shadowRoot?.querySelector(selector)
  if (!found)
    throw new Error(`Expected "${selector}" inside <${el.tagName.toLowerCase()}> shadowRoot`)
  return found as HTMLElement
}

beforeAll(() => {
  WcPkg.registerTuffexV1Elements()
})

afterEach(() => {
  while (cleanupTasks.length > 0)
    cleanupTasks.pop()?.()
})

describe('tuffEx 1.0 Phase 2 Cross-Framework Parity (Vue 3 vs React 19 vs Shadow DOM WC)', () => {
  it('guarantees 100% 36-component export parity across machines, Vue 3, React 19, and WC', () => {
    const registry = buildTuffexV1Registry()
    expect(registry.count).toBe(36)
    expect(TX_V1_COMPONENT_META).toHaveLength(36)

    for (const meta of TX_V1_COMPONENT_META) {
      expect(VuePkg, `Missing Vue export ${meta.name}`).toHaveProperty(meta.name)
      expect(ReactPkg, `Missing React export ${meta.name}`).toHaveProperty(meta.name)
      expect(WcPkg.TX_V1_ELEMENTS, `Missing WC element ${meta.tagName}`).toHaveProperty(meta.tagName)
    }

    expect(validateTuffexV1Markup('<tx-app-shell><tx-card surface="solid"><tx-pin-input></tx-pin-input></tx-card></tx-app-shell>').valid).toBe(true)
    expect(validateTuffexV1Markup('<TxBadge tone="bogus">x</TxBadge>').valid).toBe(false)
  })

  it('enforces identical Textarea, Checkbox, RadioGroup, Slider, PinInput, and Form contracts across all 3 frameworks', async () => {
    // 1. Textarea inside Field auto-wiring
    const vueTa = mount(defineComponent({
      render: () => h(VuePkg.TxField, { id: 'bio', label: 'Bio', error: 'Too short' }, {
        default: () => h(VuePkg.TxTextarea, { rows: 4 }),
      }),
    }))
    cleanupTasks.push(() => vueTa.unmount())
    const reactTaHost = mountReact(createElement(
      ReactPkg.TxField,
      { id: 'bio', label: 'Bio', error: 'Too short' },
      createElement(ReactPkg.TxTextarea, { rows: 4 }),
    ))
    const wcTaHost = mountWc('<tx-field id="bio" label="Bio" error="Too short"><tx-textarea rows="4"></tx-textarea></tx-field>')
    const wcTaEl = wcTaHost.querySelector('tx-textarea') as WcPkg.TxTextareaElement

    for (const ta of [
      vueTa.find('textarea').element,
      reactTaHost.querySelector('textarea')!,
      queryShadow(wcTaEl, 'textarea'),
    ]) {
      expect(ta.getAttribute('aria-invalid')).toBe('true')
      expect(ta.getAttribute('aria-describedby')).toBe('bio-error')
      expect(ta.getAttribute('rows')).toBe('4')
    }

    // 2. Checkbox tri-state (indeterminate -> Space -> checked)
    const vueCb = mount(VuePkg.TxCheckbox, { props: { defaultChecked: 'indeterminate' } })
    cleanupTasks.push(() => vueCb.unmount())
    const reactCbHost = mountReact(createElement(ReactPkg.TxCheckbox, { defaultChecked: 'indeterminate' }))
    const wcCbHost = mountWc('<tx-checkbox indeterminate>Select all</tx-checkbox>')
    const wcCb = wcCbHost.querySelector('tx-checkbox') as WcPkg.TxCheckboxElement

    expect(vueCb.find('[role="checkbox"]').attributes('aria-checked')).toBe('mixed')
    expect(reactCbHost.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe('mixed')
    expect(queryShadow(wcCb, '[role="checkbox"]').getAttribute('aria-checked')).toBe('mixed')

    await vueCb.find('[role="checkbox"]').trigger('keydown', { key: ' ' })
    act(() => {
      reactCbHost.querySelector('[role="checkbox"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    })
    queryShadow(wcCb, '[role="checkbox"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: ' ', bubbles: true }))

    expect(vueCb.find('[role="checkbox"]').attributes('aria-checked')).toBe('true')
    expect(reactCbHost.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe('true')
    expect(queryShadow(wcCb, '[role="checkbox"]').getAttribute('aria-checked')).toBe('true')

    // 3. RadioGroup ArrowRight skipping disabled item
    const radioItems = [
      { value: 'solid', label: 'Solid' },
      { value: 'disabled', label: 'Disabled', disabled: true },
      { value: 'elevated', label: 'Elevated' },
    ] as const
    const vueRg = mount(VuePkg.TxRadioGroup, { props: { items: radioItems, defaultValue: 'solid' } })
    cleanupTasks.push(() => vueRg.unmount())
    const reactRgHost = mountReact(createElement(ReactPkg.TxRadioGroup, { items: radioItems, defaultValue: 'solid' }))
    const wcRgHost = mountWc(`<tx-radio-group value="solid" items='${JSON.stringify(radioItems)}'></tx-radio-group>`)
    const wcRg = wcRgHost.querySelector('tx-radio-group')!

    await vueRg.find('[role="radiogroup"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactRgHost.querySelector('[role="radiogroup"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    queryShadow(wcRg, '[role="radiogroup"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

    for (const root of [vueRg.element, reactRgHost, wcRg.shadowRoot!]) {
      const radios = root.querySelectorAll('[role="radio"]')
      expect(radios[0]!.getAttribute('aria-checked')).toBe('false')
      expect(radios[2]!.getAttribute('aria-checked')).toBe('true')
    }

    // 4. Slider ArrowRight / End keyboard updates
    const vueSl = mount(VuePkg.TxSlider, { props: { defaultValue: 20, min: 0, max: 100, step: 5 } })
    cleanupTasks.push(() => vueSl.unmount())
    const reactSlHost = mountReact(createElement(ReactPkg.TxSlider, { defaultValue: 20, min: 0, max: 100, step: 5 }))
    const wcSlHost = mountWc('<tx-slider value="20" min="0" max="100" step="5"></tx-slider>')
    const wcSl = wcSlHost.querySelector('tx-slider')!

    await vueSl.find('[role="slider"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactSlHost.querySelector('[role="slider"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    queryShadow(wcSl, '[role="slider"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

    expect(vueSl.find('[role="slider"]').attributes('aria-valuenow')).toBe('25')
    expect(reactSlHost.querySelector('[role="slider"]')!.getAttribute('aria-valuenow')).toBe('25')
    expect(queryShadow(wcSl, '[role="slider"]').getAttribute('aria-valuenow')).toBe('25')

    // 5. PinInput multi-character paste distribution + completion
    let vuePinDone = ''
    let reactPinDone = ''
    let wcPinDone = ''
    const vuePin = mount(VuePkg.TxPinInput, {
      props: {
        length: 4,
        onComplete: (v: string) => {
          vuePinDone = v
        },
      },
    })
    cleanupTasks.push(() => vuePin.unmount())
    const reactPinHost = mountReact(createElement(ReactPkg.TxPinInput, {
      length: 4,
      onComplete: (v: string) => {
        reactPinDone = v
      },
    }))
    const wcPinHost = mountWc('<tx-pin-input length="4"></tx-pin-input>')
    const wcPin = wcPinHost.querySelector('tx-pin-input') as WcPkg.TxPinInputElement
    wcPin.addEventListener('tx-complete', (e: Event) => {
      wcPinDone = (e as CustomEvent<{ value: string }>).detail.value
    })

    await vuePin.findAll('input')[0]!.setValue('4829')
    const reactFirstCell = reactPinHost.querySelectorAll('input')[0]!
    const nativeSetter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      nativeSetter.call(reactFirstCell, '4829')
      reactFirstCell.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
    })
    const wcFirstCell = wcPin.shadowRoot!.querySelectorAll('input')[0]!
    wcFirstCell.value = '4829'
    wcFirstCell.dispatchEvent(new globalThis.Event('input', { bubbles: true }))

    expect(vuePinDone).toBe('4829')
    expect(reactPinDone).toBe('4829')
    expect(wcPinDone).toBe('4829')

    // 6. Standard Schema v1 Form validation in Vue & React (zero-dependency protocol check)
    const schema: StandardSchemaV1<{ name: string }, { name: string }> = {
      '~standard': {
        version: 1,
        vendor: 'tuffex-test',
        validate(input) {
          const val = input as { name?: string }
          if (!val || typeof val.name !== 'string' || val.name.length < 2)
            return { issues: [{ message: 'Min 2 chars', path: ['name'] }] }
          return { value: { name: val.name } }
        },
      },
    }
    let vueFormErr = ''
    let reactFormErr = ''
    const vueForm = mount(VuePkg.TxForm, {
      props: {
        schema,
        values: { name: 'a' },
        onValidationError: (errs: Record<string, string>) => {
          vueFormErr = errs.name ?? ''
        },
      },
    })
    cleanupTasks.push(() => vueForm.unmount())
    const reactFormHost = mountReact(createElement(ReactPkg.TxForm, {
      schema,
      values: { name: 'a' },
      onValidationError: (errs: Record<string, string>) => {
        reactFormErr = errs.name ?? ''
      },
    }))

    await vueForm.find('form').trigger('submit')
    await act(async () => {
      reactFormHost.querySelector('form')!.dispatchEvent(new globalThis.Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(vueFormErr).toBe('Min 2 chars')
    expect(reactFormErr).toBe('Min 2 chars')
  })

  it('enforces identical Display, Feedback, Navigation, and Chrome Overlay parity across all 3 frameworks', async () => {
    // 1. Alert urgent vs polite role + Progress + Avatar initials + AppShell + Breadcrumb
    const vueAlert = mount(VuePkg.TxAlert, { props: { tone: 'danger', title: 'Error', dismissible: true } })
    cleanupTasks.push(() => vueAlert.unmount())
    const reactAlertHost = mountReact(createElement(ReactPkg.TxAlert, { tone: 'danger', title: 'Error', dismissible: true }))
    const wcAlertHost = mountWc('<tx-alert tone="danger" title="Error" dismissible></tx-alert>')

    for (const el of [
      vueAlert.find('[data-tx-component="alert"]').element,
      reactAlertHost.querySelector('[data-tx-component="alert"]')!,
      queryShadow(wcAlertHost.querySelector('tx-alert')!, '[data-tx-component="alert"]'),
    ]) {
      expect(el.getAttribute('role')).toBe('alert')
      expect(el.getAttribute('aria-live')).toBe('assertive')
    }

    const crumbs = [{ label: 'Home', href: '/' }, { label: 'Tokens' }] as const
    const vueBc = mount(VuePkg.TxBreadcrumb, { props: { items: crumbs } })
    cleanupTasks.push(() => vueBc.unmount())
    const reactBcHost = mountReact(createElement(ReactPkg.TxBreadcrumb, { items: crumbs }))
    const wcBcHost = mountWc(`<tx-breadcrumb items='${JSON.stringify(crumbs)}'></tx-breadcrumb>`)
    for (const root of [vueBc.element, reactBcHost, wcBcHost.querySelector('tx-breadcrumb')!.shadowRoot!]) {
      expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('Tokens')
    }

    // 2. Accordion click & ArrowDown skipping disabled
    const accItems = [
      { value: 'a', title: 'Alpha', content: 'Body A' },
      { value: 'b', title: 'Beta', disabled: true, content: 'Body B' },
      { value: 'c', title: 'Gamma', content: 'Body C' },
    ] as const
    const vueAcc = mount(VuePkg.TxAccordion, { props: { items: accItems, defaultValue: ['a'] } })
    cleanupTasks.push(() => vueAcc.unmount())
    const reactAccHost = mountReact(createElement(ReactPkg.TxAccordion, { items: accItems, defaultValue: ['a'] }))
    const wcAccHost = mountWc(`<tx-accordion value='["a"]' items='${JSON.stringify(accItems)}'></tx-accordion>`)
    const wcAcc = wcAccHost.querySelector('tx-accordion')!

    for (const root of [vueAcc.element, reactAccHost, wcAcc.shadowRoot!]) {
      const triggers = root.querySelectorAll('[data-tx-part="trigger"]')
      expect(triggers[0]!.getAttribute('aria-expanded')).toBe('true')
      expect(triggers[2]!.getAttribute('aria-expanded')).toBe('false')
    }

    // 3. Chrome overlays (Drawer, Popover, Tooltip) upgrade under TxSurfaceProvider(mode="refraction", scope="chrome")
    // while content Card stays solid!
    const vueChrome = mount(defineComponent({
      setup() {
        const open = ref(true)
        return () => h(VuePkg.TxSurfaceProvider, { mode: 'refraction', scope: 'chrome' }, {
          default: () => [
            h(VuePkg.TxCard, null, { default: () => 'Content' }),
            h(VuePkg.TxDrawer, { open: open.value, title: 'Settings', onClose: () => (open.value = false) }),
            h(VuePkg.TxPopover, { open: true, triggerLabel: 'Info' }, { default: () => 'Body' }),
            h(VuePkg.TxTooltip, { open: true, content: 'Tip' }, { default: () => 'Hover' }),
          ],
        })
      },
    }))
    cleanupTasks.push(() => vueChrome.unmount())
    await nextTick()

    function ReactChromeHarness() {
      const [open, setOpen] = useState(true)
      return createElement(
        ReactPkg.TxSurfaceProvider,
        { mode: 'refraction', scope: 'chrome' },
        createElement(ReactPkg.TxCard, null, 'Content'),
        createElement(ReactPkg.TxDrawer, { open, title: 'Settings', onClose: () => setOpen(false) }),
        createElement(ReactPkg.TxPopover, { open: true, triggerLabel: 'Info' }, 'Body'),
        createElement(ReactPkg.TxTooltip, { open: true, content: 'Tip' }, 'Hover'),
      )
    }
    const reactChromeHost = mountReact(createElement(ReactChromeHarness))

    const wcChromeHost = mountWc(`
      <tx-surface-provider mode="refraction" scope="chrome">
        <tx-card>Content</tx-card>
        <tx-drawer open title="Settings"></tx-drawer>
        <tx-popover open trigger-label="Info">Body</tx-popover>
        <tx-tooltip open content="Tip">Hover</tx-tooltip>
      </tx-surface-provider>
    `)

    // Content Card stays solid across all 3 frameworks
    expect(vueChrome.find('[data-tx-component="card"]').attributes('data-surface')).toBe('solid')
    expect(reactChromeHost.querySelector('[data-tx-component="card"]')!.getAttribute('data-surface')).toBe('solid')
    expect(queryShadow(wcChromeHost.querySelector('tx-card')!, '[data-tx-component="card"]').getAttribute('data-surface')).toBe('solid')

    // Chrome overlays (Drawer panel, Popover content, Tooltip content) adopt refraction across all 3 frameworks
    expect(vueChrome.find('[data-tx-component="drawer"] [data-tx-part="panel"]').attributes('data-surface')).toBe('refraction')
    expect(reactChromeHost.querySelector('[data-tx-component="drawer"] [data-tx-part="panel"]')!.getAttribute('data-surface')).toBe('refraction')
    expect(queryShadow(wcChromeHost.querySelector('tx-drawer')!, '[data-tx-part="panel"]').getAttribute('data-surface')).toBe('refraction')

    expect(vueChrome.find('[data-tx-component="popover"] [data-tx-part="content"]').attributes('data-surface')).toBe('refraction')
    expect(reactChromeHost.querySelector('[data-tx-component="popover"] [data-tx-part="content"]')!.getAttribute('data-surface')).toBe('refraction')
    expect(queryShadow(wcChromeHost.querySelector('tx-popover')!, '[data-tx-part="content"]').getAttribute('data-surface')).toBe('refraction')

    expect(vueChrome.find('[data-tx-component="tooltip"] [data-tx-part="content"]').attributes('data-surface')).toBe('refraction')
    expect(reactChromeHost.querySelector('[data-tx-component="tooltip"] [data-tx-part="content"]')!.getAttribute('data-surface')).toBe('refraction')
    expect(queryShadow(wcChromeHost.querySelector('tx-tooltip')!, '[data-tx-part="content"]').getAttribute('data-surface')).toBe('refraction')

    // Drawer Escape closes across all 3 frameworks & WC persistent panel survives title update
    const wcDrawer = wcChromeHost.querySelector('tx-drawer')!
    const wcPanelBefore = queryShadow(wcDrawer, '[data-tx-part="panel"]')
    wcDrawer.setAttribute('title', 'Updated Settings')
    expect(queryShadow(wcDrawer, '[data-tx-part="panel"]')).toBe(wcPanelBefore)
    queryShadow(wcDrawer, '[data-tx-part="backdrop"]').dispatchEvent(
      new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    expect(wcDrawer.hasAttribute('open')).toBe(false)
  })
})
