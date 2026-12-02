import type { SurfaceMenuEntry, SurfaceMenuItem } from '../src/types'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import * as sass from 'sass'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick } from 'vue'
import TxIcon from '../../icon/src/TxIcon.vue'
import TxSurfaceIcon from '../../surface-icon/src/TxSurfaceIcon.vue'
import { SurfaceMenu, TxSurfaceMenu } from '../index'

const here = dirname(fileURLToPath(import.meta.url))
const styleFile = resolve(here, '../style/index.scss')

const PopoverStub = defineComponent({
  name: 'TxPopover',
  props: {
    modelValue: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    placement: { type: String, default: 'bottom-end' },
    trigger: { type: String, default: 'click' },
    offset: { type: Number, default: 6 },
    width: { type: Number, default: 0 },
    minWidth: { type: Number, default: 188 },
    maxWidth: { type: Number, default: 320 },
    maxHeight: { type: Number, default: 360 },
    matchReferenceWidth: { type: Boolean, default: false },
    animation: { type: Object, default: undefined },
    referenceClass: { type: null, default: undefined },
    panelVariant: { type: String, default: 'solid' },
    panelBackground: { type: String, default: 'refraction' },
    panelShadow: { type: String, default: 'soft' },
    panelRadius: { type: Number, default: 16 },
    panelPadding: { type: Number, default: 6 },
    panelCard: { type: Object, default: undefined },
    closeOnClickOutside: { type: Boolean, default: true },
    closeOnEsc: { type: Boolean, default: true },
  },
  emits: ['update:modelValue'],
  computed: {
    resolvedSide(): string {
      return this.placement.split('-')[0] || 'bottom'
    },
  },
  template: `
    <div class="tx-popover-stub">
      <div class="tx-popover-stub__reference" @click="!disabled && $emit('update:modelValue', !modelValue)">
        <slot name="reference" />
      </div>
      <div class="tx-popover-stub__content">
        <slot :side="resolvedSide" />
      </div>
      <button class="open-control" type="button" @click="$emit('update:modelValue', true)">open</button>
      <button class="close-control" type="button" @click="$emit('update:modelValue', false)">close</button>
    </div>
  `,
})

function compiledSurfaceMenuCss(): string {
  const source = readFileSync(styleFile, 'utf8')
  return sass.compileString(source, { url: pathToFileURL(styleFile), syntax: 'scss' }).css
}

function stripCssFunctions(input: string): string {
  let out = ''
  let depth = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (ch === '(') {
      depth += 1
      continue
    }
    if (ch === ')') {
      if (depth > 0)
        depth -= 1
      continue
    }
    if (depth === 0)
      out += ch
  }
  return out
}

function sampleItems(spies?: {
  edit?: () => void
  duplicate?: () => void
  disabled?: () => void
  remove?: () => void
}): SurfaceMenuEntry[] {
  return [
    { id: 'edit', label: 'Edit', icon: 'i-carbon-edit', shortcut: '⌘E', onSelect: spies?.edit },
    { id: 'duplicate', label: 'Duplicate', icon: { type: 'emoji', value: '✨' }, shortcut: '⌘D', onSelect: spies?.duplicate },
    { id: 'locked', label: 'Archive', disabled: true, onSelect: spies?.disabled },
    'separator',
    { id: 'delete', label: 'Delete', icon: 'close', destructive: true, shortcut: '⌫', onSelect: spies?.remove },
  ]
}

function mountMenu(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  return mount(TxSurfaceMenu, {
    attachTo: document.body,
    props: {
      items: sampleItems(),
      ...props,
    },
    slots,
    global: {
      stubs: {
        TxPopover: PopoverStub,
      },
    },
  })
}

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('txSurfaceMenu', () => {
  it('exports component aliases and installs onto a Vue app', () => {
    const app = createApp({ render: () => null })
    app.use(TxSurfaceMenu)
    expect(app.component('TxSurfaceMenu')).toBe(TxSurfaceMenu)
    expect(SurfaceMenu).toBe(TxSurfaceMenu)
  })

  it('renders TxSurfaceIcon trigger with inline ellipsis SVG by default and forwards trigger props', () => {
    const wrapper = mountMenu({
      surface: 'refraction',
      touch: false,
      size: 'md',
      radius: 999,
      tone: 'primary',
      badge: 3,
      badgePlacement: 'top-right',
      label: 'Actions',
      labelPlacement: 'end',
      glow: false,
    })

    const surfaceIcon = wrapper.findComponent(TxSurfaceIcon)
    expect(surfaceIcon.exists()).toBe(true)
    expect(surfaceIcon.props('surface')).toBe('refraction')
    expect(surfaceIcon.props('touch')).toBe(false)
    expect(surfaceIcon.props('size')).toBe('md')
    expect(surfaceIcon.props('radius')).toBe(999)
    expect(surfaceIcon.props('tone')).toBe('primary')
    expect(surfaceIcon.props('badge')).toBe(3)
    expect(surfaceIcon.props('badgePlacement')).toBe('top-right')
    expect(surfaceIcon.props('label')).toBe('Actions')
    expect(surfaceIcon.props('labelPlacement')).toBe('end')
    expect(surfaceIcon.props('glow')).toBe(false)

    // Default inline 3-dot SVG renders without UnoCSS safelist dependency.
    const ellipsis = wrapper.find('svg.tx-surface-menu__ellipsis')
    expect(ellipsis.exists()).toBe(true)
    expect(ellipsis.findAll('circle')).toHaveLength(3)

    // Trigger button carries menu ARIA attributes.
    const triggerBtn = surfaceIcon.element as HTMLElement
    expect(triggerBtn.getAttribute('aria-haspopup')).toBe('menu')
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('false')
    // Visible label supplies the accessible name, so aria-label is omitted unless explicitly passed.
    expect(triggerBtn.getAttribute('aria-label')).toBeNull()

    // Icon-only default gets an explicit fallback accessible label.
    const iconOnly = mountMenu()
    expect(iconOnly.findComponent(TxSurfaceIcon).element.getAttribute('aria-label')).toBe('Open menu')
    expect(iconOnly.findComponent(TxSurfaceIcon).props('surface')).toBe('glass')
    expect(iconOnly.findComponent(TxSurfaceIcon).props('size')).toBe('sm')

    // Explicit `name` switches from inline ellipsis to TxIcon.
    const namedIcon = mountMenu({ name: 'star', ariaLabel: 'Star actions' })
    expect(namedIcon.find('svg.tx-surface-menu__ellipsis').exists()).toBe(false)
    expect(namedIcon.findComponent(TxSurfaceIcon).props('name')).toBe('star')
    expect(namedIcon.findComponent(TxSurfaceIcon).element.getAttribute('aria-label')).toBe('Star actions')
  })

  it('supports #trigger and #trigger-icon slot overrides', () => {
    const customTrigger = mountMenu(
      { modelValue: true },
      {
        trigger: '<button class="custom-trigger" type="button">Custom</button>',
      },
    )
    expect(customTrigger.find('.custom-trigger').exists()).toBe(true)
    expect(customTrigger.findComponent(TxSurfaceIcon).exists()).toBe(false)

    const customIcon = mountMenu(
      {},
      {
        'trigger-icon': '<span class="custom-glyph">•••</span>',
      },
    )
    expect(customIcon.find('.custom-glyph').text()).toBe('•••')
    expect(customIcon.find('svg.tx-surface-menu__ellipsis').exists()).toBe(false)
  })

  it('maps align to placement, defaults panelBackground to refraction, and configures spring expand motion', () => {
    const endDefault = mountMenu()
    const popoverEnd = endDefault.findComponent(PopoverStub)
    expect(popoverEnd.props('placement')).toBe('bottom-end')
    expect(popoverEnd.props('panelBackground')).toBe('refraction')
    expect(popoverEnd.props('matchReferenceWidth')).toBe(false)
    expect(popoverEnd.props('offset')).toBe(6)
    expect(popoverEnd.props('panelRadius')).toBe(16)
    expect(popoverEnd.props('panelPadding')).toBe(6)
    expect(popoverEnd.props('animation')).toMatchObject({
      type: 'expand',
      duration: 360,
      scale: 0.86,
      distance: 8,
    })
    expect((endDefault.find('.tx-surface-menu__panel').element as HTMLElement).style.getPropertyValue('--tx-sm-origin')).toBe('100% 0%')

    const startAligned = mountMenu({ align: 'start', panelBackground: 'glass' })
    expect(startAligned.findComponent(PopoverStub).props('placement')).toBe('bottom-start')
    expect(startAligned.findComponent(PopoverStub).props('panelBackground')).toBe('glass')
    expect((startAligned.find('.tx-surface-menu__panel').element as HTMLElement).style.getPropertyValue('--tx-sm-origin')).toBe('0% 0%')

    const topExplicit = mountMenu({ align: 'start', placement: 'top-end', panelBackground: 'pure', offset: 10 })
    expect(topExplicit.findComponent(PopoverStub).props('placement')).toBe('top-end')
    expect(topExplicit.findComponent(PopoverStub).props('panelBackground')).toBe('pure')
    expect(topExplicit.findComponent(PopoverStub).props('offset')).toBe(10)
    expect((topExplicit.find('.tx-surface-menu__panel').element as HTMLElement).style.getPropertyValue('--tx-sm-origin')).toBe('100% 100%')
  })

  it('supports controlled and uncontrolled modelValue along with exposed controls', async () => {
    const uncontrolled = mountMenu()
    await uncontrolled.find('.open-control').trigger('click')
    await nextTick()

    expect(uncontrolled.emitted('update:modelValue')?.[0]).toEqual([true])
    expect(uncontrolled.emitted('open')).toHaveLength(1)
    expect(uncontrolled.findComponent(PopoverStub).props('modelValue')).toBe(true)
    expect(uncontrolled.findComponent(TxSurfaceIcon).element.getAttribute('aria-expanded')).toBe('true')

    ;(uncontrolled.vm as unknown as { close: () => void }).close()
    await nextTick()
    expect(uncontrolled.emitted('update:modelValue')?.[1]).toEqual([false])
    expect(uncontrolled.emitted('close')).toHaveLength(1)

    const controlled = mountMenu({ modelValue: false })
    await controlled.find('.open-control').trigger('click')
    expect(controlled.emitted('update:modelValue')?.[0]).toEqual([true])
    // Still reflects controlled prop until parent updates it.
    expect(controlled.findComponent(PopoverStub).props('modelValue')).toBe(false)

    await controlled.setProps({ modelValue: true })
    expect(controlled.findComponent(PopoverStub).props('modelValue')).toBe(true)

    // Disabling closes an open menu cleanly.
    await controlled.setProps({ disabled: true })
    expect(controlled.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  it('renders items, icons, shortcuts, separators, destructive state, and handles selection', async () => {
    const editSpy = vi.fn()
    const disabledSpy = vi.fn()
    const removeSpy = vi.fn()

    const wrapper = mountMenu({
      items: sampleItems({ edit: editSpy, disabled: disabledSpy, remove: removeSpy }),
    })

    await wrapper.find('.open-control').trigger('click')
    await nextTick()

    const panel = wrapper.find('[role="menu"]')
    expect(panel.exists()).toBe(true)
    expect(wrapper.findAll('[role="separator"]')).toHaveLength(1)

    const menuItems = wrapper.findAll<HTMLButtonElement>('[role="menuitem"]')
    expect(menuItems).toHaveLength(4)

    // Icons (both string and TxIconSource) and shortcuts render cleanly.
    const icons = wrapper.findAllComponents(TxIcon)
    expect(icons.length).toBeGreaterThanOrEqual(3)
    expect(menuItems[0]!.find('.tx-surface-menu__item-shortcut').text()).toBe('⌘E')
    expect(menuItems[2]!.classes()).toContain('is-disabled')
    expect(menuItems[2]!.attributes('aria-disabled')).toBe('true')
    expect(menuItems[3]!.classes()).toContain('is-destructive')

    // Disabled item does not fire onSelect, emit select, or close.
    await menuItems[2]!.trigger('click')
    expect(disabledSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(true)

    // Clicking an enabled item invokes onSelect, emits select(item), and closes by default.
    await menuItems[0]!.trigger('click')
    expect(editSpy).toHaveBeenCalledTimes(1)
    const selectedPayload = wrapper.emitted('select')?.[0]?.[0] as SurfaceMenuItem
    expect(selectedPayload.label).toBe('Edit')
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(false)

    // closeOnSelect=false keeps menu open on selection.
    await wrapper.setProps({ closeOnSelect: false })
    await wrapper.find('.open-control').trigger('click')
    await nextTick()
    await menuItems[3]!.trigger('click')
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(true)
  })

  it('supports #item scoped slot and #default custom menu body slot', async () => {
    const scoped = mountMenu(
      { modelValue: true },
      {
        item: ({ item, index }: { item: SurfaceMenuItem, index: number }) =>
          `${index}:${item.label}`,
      },
    )
    const rendered = scoped.findAll('[role="menuitem"]')
    expect(rendered[0]!.text()).toBe('0:Edit')
    expect(rendered[3]!.text()).toBe('4:Delete')

    const customBody = mountMenu(
      { modelValue: true },
      {
        default: '<button class="custom-row" role="menuitem" type="button">Custom Body Action</button>',
      },
    )
    expect(customBody.find('.custom-row').exists()).toBe(true)
    expect(customBody.find('.tx-surface-menu__highlight').exists()).toBe(false)
  })

  it('navigates enabled items with keyboard, activates via Enter/Space, and restores trigger focus on Escape', async () => {
    const editSpy = vi.fn()
    const duplicateSpy = vi.fn()
    const removeSpy = vi.fn()

    const wrapper = mountMenu({
      items: sampleItems({ edit: editSpy, duplicate: duplicateSpy, remove: removeSpy }),
    })

    const triggerBtn = wrapper.findComponent(TxSurfaceIcon).element as HTMLElement

    // ArrowDown on closed trigger opens menu and focuses first enabled item.
    triggerBtn.focus()
    await wrapper.find('.tx-surface-menu__trigger-wrap').trigger('keydown', { key: 'ArrowDown' })
    await nextTick()

    const items = wrapper.findAll<HTMLElement>('[role="menuitem"]')
    const editEl = items[0]!.element
    const dupEl = items[1]!.element
    const deleteEl = items[3]!.element

    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(true)
    expect(document.activeElement).toBe(editEl)

    // ArrowDown moves Edit -> Duplicate -> Delete (skipping disabled Archive and separator) -> wraps to Edit.
    await items[0]!.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(dupEl)

    await items[1]!.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(deleteEl)

    await items[3]!.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(editEl)

    // ArrowUp wraps to last enabled item.
    await items[0]!.trigger('keydown', { key: 'ArrowUp' })
    expect(document.activeElement).toBe(deleteEl)

    // Home / End jump directly to ends.
    await items[3]!.trigger('keydown', { key: 'Home' })
    expect(document.activeElement).toBe(editEl)

    await items[0]!.trigger('keydown', { key: 'End' })
    expect(document.activeElement).toBe(deleteEl)

    // Escape closes and returns focus straight back to the trigger button.
    await items[3]!.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    // ArrowUp on closed trigger opens and focuses last enabled item; Enter activates & closes.
    await wrapper.find('.tx-surface-menu__trigger-wrap').trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    expect(document.activeElement).toBe(deleteEl)

    await items[3]!.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(false)

    // Space also activates an enabled item.
    await wrapper.find('.open-control').trigger('click')
    await nextTick()
    await items[1]!.trigger('keydown', { key: ' ' })
    await nextTick()
    expect(duplicateSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(PopoverStub).props('modelValue')).toBe(false)
  })

  it('tracks the sliding concentric highlight pill across items and destructive wash', async () => {
    const wrapper = mountMenu({ modelValue: true })
    await nextTick()

    const items = wrapper.findAll<HTMLElement>('[role="menuitem"]')
    Object.defineProperty(items[0]!.element, 'offsetTop', { value: 0, configurable: true })
    Object.defineProperty(items[0]!.element, 'offsetHeight', { value: 34, configurable: true })
    Object.defineProperty(items[3]!.element, 'offsetTop', { value: 112, configurable: true })
    Object.defineProperty(items[3]!.element, 'offsetHeight', { value: 34, configurable: true })

    // First entry spawns directly at target without swooping from 0.
    await items[0]!.trigger('pointerenter')
    const pill = wrapper.find('.tx-surface-menu__highlight')
    expect(pill.classes()).toContain('is-visible')
    expect(pill.classes()).not.toContain('is-animated')
    expect(pill.classes()).not.toContain('is-destructive')
    expect((pill.element as HTMLElement).style.getPropertyValue('--_sm-hl-y')).toBe('0px')
    expect((pill.element as HTMLElement).style.getPropertyValue('--_sm-hl-h')).toBe('34px')

    // Subsequent move glides smoothly and flips immediately to destructive tint.
    await items[3]!.trigger('pointerenter')
    expect(pill.classes()).toContain('is-animated')
    expect(pill.classes()).toContain('is-destructive')
    expect((pill.element as HTMLElement).style.getPropertyValue('--_sm-hl-y')).toBe('112px')

    // Leaving the list hides the pill cleanly.
    await wrapper.find('.tx-surface-menu__list').trigger('pointerleave')
    expect(pill.classes()).not.toContain('is-visible')
  })

  it('integrates end-to-end with real TxPopover for click toggle, item select, and Escape focus return', async () => {
    const editSpy = vi.fn()
    const wrapper = mount(TxSurfaceMenu, {
      attachTo: document.body,
      props: {
        items: sampleItems({ edit: editSpy }),
        animation: { type: 'none' },
      },
    })

    const triggerBtn = wrapper.findComponent(TxSurfaceIcon).element as HTMLButtonElement
    triggerBtn.focus()
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()
    await nextTick()

    expect(wrapper.emitted('open')).toHaveLength(1)
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('true')
    const menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel [role="menuitem"]'))
    expect(menuItems.length).toBe(4)

    // Escape closes the real TxPopover and returns focus to the trigger button.
    menuItems[0]!.focus()
    menuItems[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(triggerBtn)

    // Reopen and click an item.
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()
    await nextTick()
    const reopenedItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel [role="menuitem"]'))
    reopenedItems[0]!.click()
    await nextTick()
    expect(editSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(2)
  })

  it('meets TuffEx stylesheet contracts: concentric radii, immediate hover color, 1:2 shadows, and reduced-motion', () => {
    const css = compiledSurfaceMenuCss()

    // Lean stylesheet well under the 56 KiB per-component CSS budget.
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(12 * 1024)

    // Concentric item radius computed from outer panel radius minus panel padding.
    expect(css).toContain('calc(var(--tx-sm-panel-radius) - var(--tx-sm-panel-padding))')

    // Reduced-motion escape and no-preference gated morph keyframes.
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('prefers-reduced-motion: no-preference')

    // Immediate hover color rule: never ease color, background-color, border-color, or all.
    const transitions = [...css.matchAll(/transition(?:-property)?\s*:\s*([^;}]+)/g)].map(m => m[1] ?? '')
    expect(transitions.length).toBeGreaterThan(0)
    for (const decl of transitions) {
      expect(decl).not.toMatch(/\b(?:color|background-color|border-color|all)\b/)
    }

    // 1:2 top-left shadow light-source rule: zero straight-down non-inset drop shadows.
    const shadowDecls = [...css.matchAll(/(?:box-shadow|--[\w-]*shadow[\w-]*)\s*:\s*([^;}]+)/g)].map(m => m[1] ?? '')
    for (const value of shadowDecls) {
      const stripped = stripCssFunctions(value)
      for (const layer of stripped.split(',')) {
        const trimmed = layer.trim()
        if (!trimmed || trimmed.startsWith('inset'))
          continue
        const nums = [...trimmed.matchAll(/(?<![\w.-])-?(?:\d+\.\d+|\d+|\.\d+)(?:px)?(?![\w.%(])/g)].map(m => Number.parseFloat(m[0]))
        if (nums.length >= 2) {
          const [x, y] = nums
          expect(x === 0 && Math.abs(y!) >= 2, `straight-down shadow layer: ${trimmed}`).toBe(false)
        }
      }
    }
  })
})
