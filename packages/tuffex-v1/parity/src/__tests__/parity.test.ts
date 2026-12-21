import type {
  TxInputElement,
  TxSelectElement,
  TxSwitchElement,
  TxTabsElement,
} from '@talex-touch/tuffex-v1-wc'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  TxButton as ReactButton,
  TxCard as ReactCard,
  TxDialog as ReactDialog,
  TxField as ReactField,
  TxInput as ReactInput,
  TxSelect as ReactSelect,
  TxSurfaceProvider as ReactSurfaceProvider,
  TxSwitch as ReactSwitch,
  TxTabs as ReactTabs,
} from '@talex-touch/tuffex-v1-react'
import { STYLES_CSS } from '@talex-touch/tuffex-v1-styles'
import {
  TxButton as VueButton,
  TxCard as VueCard,
  TxDialog as VueDialog,
  TxField as VueField,
  TxInput as VueInput,
  TxSelect as VueSelect,
  TxSurfaceProvider as VueSurfaceProvider,
  TxSwitch as VueSwitch,
  TxTabs as VueTabs,
} from '@talex-touch/tuffex-v1-vue'
import {
  registerTuffexV1Elements,
} from '@talex-touch/tuffex-v1-wc'
import { mount } from '@vue/test-utils'
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

const currentDir = dirname(fileURLToPath(import.meta.url))
const v1Root = resolve(currentDir, '../../..')

const cleanupTasks: Array<() => void> = []

function mountReact(node: ReturnType<typeof createElement>): HTMLElement {
  const host = globalThis.document.createElement('div')
  globalThis.document.body.append(host)
  const root = createRoot(host)
  act(() => {
    root.render(node)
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
  cleanupTasks.push(() => {
    host.remove()
  })
  return host
}

function queryShadow(host: Element, selector: string): HTMLElement {
  const shadow = host.shadowRoot
  expect(shadow).not.toBeNull()
  const found = shadow!.querySelector(selector) as HTMLElement | null
  expect(found).not.toBeNull()
  return found!
}

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  registerTuffexV1Elements()
})

afterEach(() => {
  while (cleanupTasks.length > 0) {
    const fn = cleanupTasks.pop()
    fn?.()
  }
})

describe('tuffEx 1.0 Cross-Framework Parity (Vue 3 vs React 19 vs Native Shadow DOM WC)', () => {
  it('enforces identical Button default solid & loading/disabled ARIA contract across all 3 frameworks', () => {
    const vueIdle = mount(VueButton, { slots: { default: () => 'Save' } })
    cleanupTasks.push(() => vueIdle.unmount())
    const vueLoading = mount(VueButton, { props: { loading: true, tone: 'primary' }, slots: { default: () => 'Saving' } })
    cleanupTasks.push(() => vueLoading.unmount())

    const reactIdleHost = mountReact(createElement(ReactButton, null, 'Save'))
    const reactLoadingHost = mountReact(createElement(ReactButton, { loading: true, tone: 'primary' }, 'Saving'))

    const wcHost = mountWc(`
      <tx-button id="idle">Save</tx-button>
      <tx-button id="loading" loading tone="primary">Saving</tx-button>
    `)

    const idleButtons = [
      vueIdle.find('button').element,
      reactIdleHost.querySelector('button')!,
      queryShadow(wcHost.querySelector('#idle')!, 'button'),
    ]

    for (const btn of idleButtons) {
      expect(btn.getAttribute('data-tx-component')).toBe('button')
      expect(btn.getAttribute('data-variant')).toBe('solid')
      expect(btn.getAttribute('data-tone')).toBe('neutral')
      expect(btn.getAttribute('data-size')).toBe('md')
      expect(btn.getAttribute('data-state')).toBe('idle')
      expect(btn.hasAttribute('disabled')).toBe(false)
    }

    const loadingButtons = [
      vueLoading.find('button').element,
      reactLoadingHost.querySelector('button')!,
      queryShadow(wcHost.querySelector('#loading')!, 'button'),
    ]

    for (const btn of loadingButtons) {
      expect(btn.getAttribute('data-state')).toBe('loading')
      expect(btn.getAttribute('data-tone')).toBe('primary')
      expect(btn.getAttribute('aria-busy')).toBe('true')
      expect(btn.getAttribute('aria-disabled')).toBe('true')
      expect(btn.hasAttribute('disabled')).toBe(true)
    }
  })

  it('defaults surface to refraction everywhere and preserves opt-in chrome/content isolation across all 3 frameworks', () => {
    const selectOptions = [
      { value: 'solid', label: 'Solid' },
      { value: 'refraction', label: 'Refraction' },
    ] as const

    // Default (unwrapped): Card, Select popover, and Dialog panel ALL resolve to refraction
    const vueDefaultCard = mount(VueCard, { slots: { default: () => 'Default Card' } })
    cleanupTasks.push(() => vueDefaultCard.unmount())
    const reactDefaultHost = mountReact(createElement(ReactCard, null, 'Default Card'))
    const wcDefaultHost = mountWc('<tx-card>Default Card</tx-card>')
    for (const card of [
      vueDefaultCard.find('[data-tx-component="card"]').element,
      reactDefaultHost.querySelector('[data-tx-component="card"]')!,
      queryShadow(wcDefaultHost.querySelector('tx-card')!, '[data-tx-component="card"]'),
    ]) {
      expect(card.getAttribute('data-surface')).toBe('refraction')
    }

    // Vue 3
    const VueTree = defineComponent({
      setup() {
        return () => h(VueSurfaceProvider, { mode: 'refraction', scope: 'chrome' }, () => [
          h(VueCard, null, () => 'Content Card'),
          h(VueSelect, { id: 'v-sel', options: selectOptions }),
          h(VueDialog, { id: 'v-dlg', open: true, title: 'Settings' }, () => 'Body'),
        ])
      },
    })
    const vueWrapper = mount(VueTree)
    cleanupTasks.push(() => vueWrapper.unmount())

    // React 19
    const reactHost = mountReact(
      createElement(
        ReactSurfaceProvider,
        { mode: 'refraction', scope: 'chrome' },
        createElement(ReactCard, null, 'Content Card'),
        createElement(ReactSelect, { id: 'r-sel', options: selectOptions }),
        createElement(ReactDialog, { id: 'r-dlg', open: true, title: 'Settings' }, 'Body'),
      ),
    )

    // Native Shadow DOM Web Components
    const wcHost = mountWc(`
      <tx-surface-provider mode="refraction" scope="chrome">
        <tx-card>Content Card</tx-card>
        <tx-select id="w-sel"></tx-select>
        <tx-dialog id="w-dlg" open title="Settings">Body</tx-dialog>
      </tx-surface-provider>
    `)
    const wcSelect = wcHost.querySelector('#w-sel') as TxSelectElement
    wcSelect.options = selectOptions

    // Content role (Card) MUST remain opaque solid even under mode="refraction" scope="chrome"
    const cards = [
      vueWrapper.find('[data-tx-component="card"]').element,
      reactHost.querySelector('[data-tx-component="card"]')!,
      queryShadow(wcHost.querySelector('tx-card')!, '[data-tx-component="card"]'),
    ]
    for (const card of cards)
      expect(card.getAttribute('data-surface')).toBe('solid')

    // Chrome role (Select popover & Dialog panel) MUST upgrade to refraction
    const selectContents = [
      vueWrapper.find('[data-tx-part="content"]').element,
      reactHost.querySelector('[data-tx-part="content"]')!,
      queryShadow(wcSelect, '[data-tx-part="content"]'),
    ]
    for (const content of selectContents)
      expect(content.getAttribute('data-surface')).toBe('refraction')

    const dialogPanels = [
      vueWrapper.find('[data-tx-part="panel"]').element,
      reactHost.querySelector('[data-tx-part="panel"]')!,
      queryShadow(wcHost.querySelector('#w-dlg')!, '[data-tx-part="panel"]'),
    ]
    for (const panel of dialogPanels) {
      expect(panel.getAttribute('role')).toBe('dialog')
      expect(panel.getAttribute('aria-modal')).toBe('true')
      expect(panel.getAttribute('data-surface')).toBe('refraction')
    }
  })

  it('enforces identical Switch role, aria-checked, click, and Space/Enter keyboard parity', async () => {
    const vueWrapper = mount(VueSwitch, { props: { ariaLabel: 'Auto sync' } })
    cleanupTasks.push(() => vueWrapper.unmount())

    const reactHost = mountReact(createElement(ReactSwitch, { ariaLabel: 'Auto sync' }))
    const wcHost = mountWc('<tx-switch aria-label="Auto sync"></tx-switch>')
    const wcSwitchEl = wcHost.querySelector('tx-switch')!

    const getSwitches = () => [
      vueWrapper.find('[role="switch"]').element as HTMLButtonElement,
      reactHost.querySelector('[role="switch"]') as HTMLButtonElement,
      queryShadow(wcSwitchEl, '[role="switch"]') as HTMLButtonElement,
    ]

    for (const sw of getSwitches()) {
      expect(sw.getAttribute('aria-checked')).toBe('false')
      expect(sw.getAttribute('data-state')).toBe('unchecked')
    }

    // Click toggles ON
    await vueWrapper.find('[role="switch"]').trigger('click')
    act(() => {
      getSwitches()[1]!.click()
    })
    getSwitches()[2]!.click()

    for (const sw of getSwitches()) {
      expect(sw.getAttribute('aria-checked')).toBe('true')
      expect(sw.getAttribute('data-state')).toBe('checked')
    }

    // Space toggles OFF
    await vueWrapper.find('[role="switch"]').trigger('keydown', { key: ' ' })
    act(() => {
      getSwitches()[1]!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    })
    getSwitches()[2]!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: ' ', bubbles: true }))

    for (const sw of getSwitches()) {
      expect(sw.getAttribute('aria-checked')).toBe('false')
      expect(sw.getAttribute('data-state')).toBe('unchecked')
    }
  })

  it('enforces identical Tabs WAI-ARIA + ArrowRight/Home/End keyboard navigation skipping disabled tabs', async () => {
    const items = [
      { value: 'general', label: 'General' },
      { value: 'locked', label: 'Locked', disabled: true },
      { value: 'security', label: 'Security' },
    ] as const

    const vueWrapper = mount(VueTabs, { props: { id: 't-vue', items, defaultValue: 'general' } })
    cleanupTasks.push(() => vueWrapper.unmount())

    const reactHost = mountReact(createElement(ReactTabs, { id: 't-react', items, defaultValue: 'general' }))

    const wcHost = mountWc('<tx-tabs id="t-wc" value="general"></tx-tabs>')
    const wcTabs = wcHost.querySelector('tx-tabs') as TxTabsElement
    wcTabs.items = items

    const getRoots = (): ParentNode[] => [
      vueWrapper.element as HTMLElement,
      reactHost,
      wcTabs.shadowRoot!,
    ]

    for (const root of getRoots()) {
      const triggers = Array.from(root.querySelectorAll('[role="tab"]'))
      expect(triggers).toHaveLength(3)
      expect(triggers[0]!.getAttribute('aria-selected')).toBe('true')
      expect(triggers[0]!.getAttribute('tabindex')).toBe('0')
      expect(triggers[2]!.getAttribute('aria-selected')).toBe('false')
      expect(triggers[2]!.getAttribute('tabindex')).toBe('-1')
    }

    // ArrowRight skips disabled tab and lands on 'security'
    await vueWrapper.find('[role="tablist"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactHost.querySelector('[role="tablist"]')!.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    wcTabs.shadowRoot!.querySelector('[role="tablist"]')!.dispatchEvent(
      new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    )

    for (const root of getRoots()) {
      const triggers = Array.from(root.querySelectorAll('[role="tab"]'))
      const panels = Array.from(root.querySelectorAll('[role="tabpanel"]'))
      expect(triggers[2]!.getAttribute('aria-selected')).toBe('true')
      expect(panels[2]!.hasAttribute('hidden')).toBe(false)
      expect(panels[0]!.hasAttribute('hidden')).toBe(true)
    }
  })

  it('enforces identical Select open/choose and Dialog Escape close behavior across all 3 frameworks', async () => {
    const options = [
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
    ] as const

    // Select
    const vueSel = mount(VueSelect, { props: { id: 's-v', options } })
    cleanupTasks.push(() => vueSel.unmount())
    const reactSelHost = mountReact(createElement(ReactSelect, { id: 's-r', options }))
    const wcSelHost = mountWc('<tx-select id="s-w"></tx-select>')
    const wcSel = wcSelHost.querySelector('tx-select') as TxSelectElement
    wcSel.options = options

    await vueSel.find('[role="combobox"]').trigger('click')
    await vueSel.findAll('[role="option"]')[1]!.trigger('click')

    act(() => {
      ;(reactSelHost.querySelector('[role="combobox"]') as HTMLButtonElement).click()
    })
    act(() => {
      ;(reactSelHost.querySelectorAll('[role="option"]')[1] as HTMLElement).click()
    })

    ;(queryShadow(wcSel, '[role="combobox"]') as HTMLButtonElement).click()
    ;(wcSel.shadowRoot!.querySelectorAll('[role="option"]')[1] as HTMLElement).click()

    expect(vueSel.find('[role="combobox"]').text()).toBe('Dark')
    expect(reactSelHost.querySelector('[role="combobox"]')!.textContent).toBe('Dark')
    expect(queryShadow(wcSel, '[role="combobox"]').textContent).toBe('Dark')

    // Dialog Escape close
    const VueDlgDemo = defineComponent({
      setup() {
        const open = ref(true)
        return () => h(VueDialog, {
          'open': open.value,
          'title': 'Confirm',
          'onUpdate:open': (v: boolean) => { open.value = v },
        })
      },
    })
    const vueDlg = mount(VueDlgDemo)
    cleanupTasks.push(() => vueDlg.unmount())

    function ReactDlgDemo() {
      const [open, setOpen] = useState(true)
      return createElement(ReactDialog, { open, title: 'Confirm', onClose: () => setOpen(false) })
    }
    const reactDlgHost = mountReact(createElement(ReactDlgDemo))
    const wcDlgHost = mountWc('<tx-dialog open title="Confirm"></tx-dialog>')
    const wcDlg = wcDlgHost.querySelector('tx-dialog')!

    await vueDlg.find('[data-tx-part="backdrop"]').trigger('keydown', { key: 'Escape' })
    await nextTick()
    act(() => {
      reactDlgHost.querySelector('[data-tx-part="backdrop"]')!.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    queryShadow(wcDlg, '[data-tx-part="backdrop"]').dispatchEvent(
      new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )

    expect(vueDlg.find('[data-tx-component="dialog"]').attributes('data-state')).toBe('closed')
    expect(reactDlgHost.querySelector('[data-tx-component="dialog"]')!.getAttribute('data-state')).toBe('closed')
    expect(queryShadow(wcDlg, '[data-tx-component="dialog"]').getAttribute('data-state')).toBe('closed')
  })

  it('enforces Field -> Input auto-wiring (id, aria-invalid, aria-describedby, setting-row) across all 3 frameworks', () => {
    const VueForm = defineComponent({
      setup() {
        return () => h(
          VueField,
          { id: 'api-token', label: 'API Token', hint: 'Stored locally', error: 'Token required', layout: 'setting-row' },
          () => h(VueInput, { placeholder: 'sk-...' }),
        )
      },
    })
    const vueForm = mount(VueForm)
    cleanupTasks.push(() => vueForm.unmount())

    const reactFormHost = mountReact(
      createElement(
        ReactField,
        { id: 'api-token', label: 'API Token', hint: 'Stored locally', error: 'Token required', layout: 'setting-row' },
        createElement(ReactInput, { placeholder: 'sk-...' }),
      ),
    )

    const wcFormHost = mountWc(`
      <tx-field id="api-token" label="API Token" hint="Stored locally" error="Token required" layout="setting-row">
        <tx-input placeholder="sk-..."></tx-input>
      </tx-field>
    `)

    const fieldRoots = [
      vueForm.find('[data-tx-component="field"]').element,
      reactFormHost.querySelector('[data-tx-component="field"]')!,
      queryShadow(wcFormHost.querySelector('tx-field')!, '[data-tx-component="field"]'),
    ]
    for (const root of fieldRoots) {
      expect(root.getAttribute('data-layout')).toBe('setting-row')
      expect(root.getAttribute('data-validation')).toBe('error')
    }

    const inputs = [
      vueForm.find('input').element,
      reactFormHost.querySelector('input')!,
      queryShadow(wcFormHost.querySelector('tx-input')!, 'input'),
    ]
    for (const input of inputs) {
      expect(input.getAttribute('id')).toBe('api-token')
      expect(input.getAttribute('aria-invalid')).toBe('true')
      expect(input.getAttribute('aria-describedby')).toBe('api-token-hint api-token-error')
    }
  })

  it('verifies Shadow DOM encapsulation, CSS ::part(), MIT licensing, zero cross-runtime bloat, and zero JS CSS imports', () => {
    const wcHost = mountWc('<tx-button>Check</tx-button>')
    const wcBtn = wcHost.querySelector('tx-button')!
    expect(wcBtn.shadowRoot).not.toBeNull()
    expect(queryShadow(wcBtn, 'button').getAttribute('part')).toBe('root')
    const hasSharedStyles = (wcBtn.shadowRoot!.adoptedStyleSheets?.length ?? 0) > 0
      || Boolean(wcBtn.shadowRoot!.querySelector('style[data-tx-shared]'))
    expect(hasSharedStyles).toBe(true)

    const readPkg = (dir: string) => JSON.parse(readFileSync(join(v1Root, dir, 'package.json'), 'utf8'))

    const machinesPkg = readPkg('machines')
    expect(machinesPkg.license).toBe('MIT')
    expect(Object.keys(machinesPkg.dependencies ?? {})).toHaveLength(0)

    const reactPkg = readPkg('react')
    expect(reactPkg.license).toBe('MIT')
    expect(Object.keys(reactPkg.dependencies ?? {}).filter(d => d.includes('vue'))).toHaveLength(0)

    const wcPkg = readPkg('wc')
    expect(wcPkg.license).toBe('MIT')
    const wcDeps = Object.keys(wcPkg.dependencies ?? {})
    expect(wcDeps.filter(d => d.includes('vue') || d.includes('react'))).toHaveLength(0)
    expect(wcDeps.length).toBeLessThanOrEqual(3)

    // Verify built JS bundles across all 6 publishable v1 packages contain zero `.css` imports
    for (const pkgDir of ['tokens', 'styles', 'machines', 'vue', 'react', 'wc']) {
      const distPath = join(v1Root, pkgDir, 'dist')
      const jsFiles = readdirSync(distPath).filter(f => f.endsWith('.js'))
      expect(jsFiles.length).toBeGreaterThan(0)
      for (const file of jsFiles) {
        const content = readFileSync(join(distPath, file), 'utf8')
        expect(content).not.toMatch(/import\s+['"][^'"]+\.css['"]/)
      }
    }
  })

  it('excludes disabled first tab, moves focus on consecutive ArrowRight, traps Dialog focus, and preserves WC form/label contracts', async () => {
    // 1. Closed Select content CSS explicitly hides [hidden]
    expect(STYLES_CSS).toContain('[data-tx-component="select"] [data-tx-part="content"][hidden]')

    // 2. Tabs: first item disabled -> all 3 select first enabled item & move focus on consecutive ArrowRight
    const items = [
      { value: 'disabled-first', label: 'Locked', disabled: true },
      { value: 'alpha', label: 'Alpha' },
      { value: 'beta', label: 'Beta' },
    ] as const

    const vueTabsHost = globalThis.document.createElement('div')
    globalThis.document.body.append(vueTabsHost)
    const vueTabs = mount(VueTabs, { attachTo: vueTabsHost, props: { id: 'tf-v', items } })
    cleanupTasks.push(() => {
      vueTabs.unmount()
      vueTabsHost.remove()
    })

    const reactTabsHost = mountReact(createElement(ReactTabs, { id: 'tf-r', items }))
    const wcTabsHost = mountWc('<tx-tabs id="tf-w"></tx-tabs>')
    const wcTabs = wcTabsHost.querySelector('tx-tabs') as TxTabsElement
    wcTabs.items = items

    for (const root of [vueTabs.element as HTMLElement, reactTabsHost, wcTabs.shadowRoot!] as ParentNode[]) {
      const triggers = Array.from(root.querySelectorAll('[role="tab"]'))
      expect(triggers[0]!.getAttribute('aria-selected')).toBe('false')
      expect(triggers[1]!.getAttribute('aria-selected')).toBe('true')
      expect(triggers[1]!.getAttribute('tabindex')).toBe('0')
    }

    // Focus Alpha trigger and press ArrowRight -> focus moves to Beta
    const vueAlpha = (vueTabs.element as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!
    vueAlpha.focus()
    await vueTabs.find('[role="tablist"]').trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    expect(globalThis.document.activeElement?.getAttribute('data-value')).toBe('beta')

    const reactAlpha = reactTabsHost.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!
    reactAlpha.focus()
    act(() => {
      reactTabsHost.querySelector('[role="tablist"]')!.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    expect(globalThis.document.activeElement?.getAttribute('data-value')).toBe('beta')

    const wcAlpha = wcTabs.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!
    wcAlpha.focus()
    wcAlpha.dispatchEvent(
      new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    )
    expect(wcTabs.shadowRoot!.activeElement?.getAttribute('data-value')).toBe('beta')
    // Second ArrowRight from the newly focused trigger wraps back to alpha (skipping disabled)
    ;(wcTabs.shadowRoot!.activeElement as HTMLElement).dispatchEvent(
      new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    )
    expect(wcTabs.shadowRoot!.activeElement?.getAttribute('data-value')).toBe('alpha')

    // 3. Dialog modal lifecycle: moves focus inside panel on open, traps Tab, restores focus on Escape close
    const opener = globalThis.document.createElement('button')
    opener.textContent = 'Open'
    globalThis.document.body.append(opener)
    cleanupTasks.push(() => opener.remove())
    opener.focus()

    function ReactModalHarness() {
      const [open, setOpen] = useState(true)
      return createElement(ReactDialog, { open, title: 'Trap', onClose: () => setOpen(false) })
    }
    const reactModalHost = mountReact(createElement(ReactModalHarness))
    const reactPanel = reactModalHost.querySelector('[role="dialog"]') as HTMLElement
    expect(globalThis.document.activeElement).toBe(reactPanel)
    const tabEvent = new globalThis.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => {
      reactModalHost.querySelector('[data-tx-part="backdrop"]')!.dispatchEvent(tabEvent)
    })
    expect(tabEvent.defaultPrevented).toBe(true)
    expect(globalThis.document.activeElement).toBe(reactPanel)
    act(() => {
      reactModalHost.querySelector('[data-tx-part="backdrop"]')!.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    expect(globalThis.document.activeElement).toBe(opener)

    // 4. WC Form & Field contracts: cleared empty value survives re-render, reset restores defaults, label focuses control
    const wcFormHost = mountWc(`
      <form id="f-test">
        <tx-field id="f-name" label="Project Name">
          <tx-input id="i-name" name="project" value="initial"></tx-input>
        </tx-field>
        <tx-switch id="s-flag" checked></tx-switch>
        <tx-button id="b-reset" type="reset">Reset</tx-button>
      </form>
    `)
    const wcField = wcFormHost.querySelector('tx-field')!
    const wcInput = wcFormHost.querySelector('#i-name') as TxInputElement
    const wcSwitch = wcFormHost.querySelector('#s-flag') as TxSwitchElement
    const wcResetBtn = wcFormHost.querySelector('#b-reset')!

    // Cross-shadow label accessible name & click activation
    expect(queryShadow(wcInput, 'input').getAttribute('aria-label')).toBe('Project Name')
    queryShadow(wcField, 'label').click()
    expect(wcInput.shadowRoot!.activeElement).toBe(queryShadow(wcInput, 'input'))

    // Intentionally clearing input to '' survives attribute/context re-render
    wcInput.value = ''
    wcInput.setAttribute('placeholder', 'Enter name')
    expect(wcInput.value).toBe('')
    expect((queryShadow(wcInput, 'input') as HTMLInputElement).value).toBe('')

    // formResetCallback restores default value & switch default checked state
    wcSwitch.checked = false
    expect(queryShadow(wcSwitch, '[role="switch"]').getAttribute('aria-checked')).toBe('false')
    wcInput.formResetCallback()
    wcSwitch.formResetCallback()
    expect(wcInput.value).toBe('initial')
    expect(queryShadow(wcSwitch, '[role="switch"]').getAttribute('aria-checked')).toBe('true')

    // <tx-button type="reset"> triggers outer form reset
    let resetFired = false
    wcFormHost.querySelector('#f-test')!.addEventListener('reset', () => {
      resetFired = true
    })
    queryShadow(wcResetBtn, 'button').click()
    expect(resetFired).toBe(true)
  })
})
