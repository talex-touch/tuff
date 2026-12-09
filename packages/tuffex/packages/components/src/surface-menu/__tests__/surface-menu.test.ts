import type { SurfaceMenuEntry, SurfaceMenuItem } from '../src/types'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import * as sass from 'sass'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import TxIcon from '../../icon/src/TxIcon.vue'
import TxSurfaceIcon from '../../surface-icon/src/TxSurfaceIcon.vue'
import { SurfaceMenu, TxSurfaceMenu } from '../index'

const here = dirname(fileURLToPath(import.meta.url))
const styleFile = resolve(here, '../style/index.scss')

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
  })
}

function queryCard(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.tx-surface-menu__card')
}

function queryPanel(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.tx-surface-menu__panel[role="menu"]')
}

function queryItems(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel [role="menuitem"]'))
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

    // Icon-only default gets an explicit fallback accessible label and solid default surface.
    const iconOnly = mountMenu()
    expect(iconOnly.findComponent(TxSurfaceIcon).element.getAttribute('aria-label')).toBe('Open menu')
    expect(iconOnly.findComponent(TxSurfaceIcon).props('surface')).toBe('solid')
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
    // Custom trigger omits built-in morph glyph clone.
    expect(document.body.querySelector('.tx-surface-menu__morph-glyph')).toBeNull()

    const customIcon = mountMenu(
      {},
      {
        'trigger-icon': '<span class="custom-glyph">•••</span>',
      },
    )
    expect(customIcon.find('.custom-glyph').text()).toBe('•••')
    expect(customIcon.find('svg.tx-surface-menu__ellipsis').exists()).toBe(false)
  })

  it('maps align/placement, defaults panelBackground to solid with 20px concentric radius, and renders refraction rim when requested', async () => {
    const endDefault = mountMenu({ modelValue: true })
    await nextTick()
    const endCard = queryCard()!
    expect(endCard.classList.contains('is-bg-solid')).toBe(true)
    expect(endCard.getAttribute('data-align')).toBe('end')
    expect(endCard.getAttribute('data-side')).toBe('bottom')
    expect(endCard.style.getPropertyValue('--tx-sm-panel-radius')).toBe('20px')
    expect(endCard.style.getPropertyValue('--tx-sm-panel-padding')).toBe('6px')
    expect(endCard.style.getPropertyValue('--tx-sm-origin')).toBe('100% 0%')
    expect(endCard.querySelector('.tx-surface-menu__refraction-rim')).toBeNull()
    expect(endCard.querySelector('.tx-surface-menu__morph-glyph')).not.toBeNull()
    endDefault.unmount()

    const refractionExplicit = mountMenu({ modelValue: true, panelBackground: 'refraction' })
    await nextTick()
    const refractionCard = queryCard()!
    expect(refractionCard.classList.contains('is-bg-refraction')).toBe(true)
    expect(refractionCard.querySelector('.tx-surface-menu__refraction-rim')).not.toBeNull()
    refractionExplicit.unmount()

    const startAligned = mountMenu({ modelValue: true, align: 'start', panelBackground: 'glass' })
    await nextTick()
    const startCard = queryCard()!
    expect(startCard.classList.contains('is-bg-glass')).toBe(true)
    expect(startCard.getAttribute('data-align')).toBe('start')
    expect(startCard.style.getPropertyValue('--tx-sm-origin')).toBe('0% 0%')
    expect(startCard.querySelector('.tx-surface-menu__refraction-rim')).toBeNull()
    startAligned.unmount()

    const topExplicit = mountMenu({ modelValue: true, align: 'start', placement: 'top-end', panelBackground: 'pure' })
    await nextTick()
    const topCard = queryCard()!
    expect(topCard.classList.contains('is-bg-pure')).toBe(true)
    expect(topCard.getAttribute('data-align')).toBe('end')
    expect(topCard.getAttribute('data-side')).toBe('top')
    expect(topCard.style.getPropertyValue('--tx-sm-origin')).toBe('100% 100%')
    topExplicit.unmount()
  })

  it('supports controlled and uncontrolled modelValue along with exposed controls', async () => {
    const uncontrolled = mountMenu()
    await uncontrolled.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()

    expect(uncontrolled.emitted('update:modelValue')?.[0]).toEqual([true])
    expect(uncontrolled.emitted('open')).toHaveLength(1)
    expect(queryPanel()).not.toBeNull()
    expect(uncontrolled.findComponent(TxSurfaceIcon).element.getAttribute('aria-expanded')).toBe('true')

    ;(uncontrolled.vm as unknown as { close: () => void }).close()
    await nextTick()
    expect(uncontrolled.emitted('update:modelValue')?.[1]).toEqual([false])
    expect(uncontrolled.emitted('close')).toHaveLength(1)
    expect(queryPanel()).toBeNull()

    const controlled = mountMenu({ modelValue: false })
    await controlled.findComponent(TxSurfaceIcon).trigger('click')
    expect(controlled.emitted('update:modelValue')?.[0]).toEqual([true])
    // Still reflects controlled prop until parent updates it.
    expect(queryPanel()).toBeNull()

    await controlled.setProps({ modelValue: true })
    await nextTick()
    expect(queryPanel()).not.toBeNull()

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

    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()

    const panel = queryPanel()!
    expect(panel).not.toBeNull()
    expect(panel.querySelectorAll('[role="separator"]')).toHaveLength(1)

    const menuItems = queryItems()
    expect(menuItems).toHaveLength(4)

    // Icons (both string and TxIconSource) and shortcuts render cleanly.
    const icons = wrapper.findAllComponents(TxIcon)
    expect(icons.length).toBeGreaterThanOrEqual(3)
    expect(menuItems[0]!.querySelector('.tx-surface-menu__item-shortcut')?.textContent).toBe('⌘E')
    expect(menuItems[2]!.classList.contains('is-disabled')).toBe(true)
    expect(menuItems[2]!.getAttribute('aria-disabled')).toBe('true')
    expect(menuItems[3]!.classList.contains('is-destructive')).toBe(true)

    // Disabled item does not fire onSelect, emit select, or close.
    menuItems[2]!.click()
    await nextTick()
    expect(disabledSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(queryPanel()).not.toBeNull()

    // Clicking an enabled item invokes onSelect, emits select(item), and closes by default.
    menuItems[0]!.click()
    await nextTick()
    expect(editSpy).toHaveBeenCalledTimes(1)
    const selectedPayload = wrapper.emitted('select')?.[0]?.[0] as SurfaceMenuItem
    expect(selectedPayload.label).toBe('Edit')
    expect(queryPanel()).toBeNull()

    // closeOnSelect=false keeps menu open on selection.
    await wrapper.setProps({ closeOnSelect: false })
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()
    queryItems()[3]!.click()
    await nextTick()
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(queryPanel()).not.toBeNull()
  })

  it('supports #item scoped slot and #default custom menu body slot', async () => {
    const scoped = mountMenu(
      { modelValue: true },
      {
        item: ({ item, index }: { item: SurfaceMenuItem, index: number }) =>
          `${index}:${item.label}`,
      },
    )
    await nextTick()
    const rendered = queryItems()
    expect(rendered[0]!.textContent?.trim()).toBe('0:Edit')
    expect(rendered[3]!.textContent?.trim()).toBe('4:Delete')
    scoped.unmount()

    mountMenu(
      { modelValue: true },
      {
        default: '<button class="custom-row" role="menuitem" type="button">Custom Body Action</button>',
      },
    )
    await nextTick()
    expect(document.body.querySelector('.custom-row')).not.toBeNull()
    expect(document.body.querySelector('.tx-surface-menu__highlight')).toBeNull()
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
    await nextTick()

    const items = queryItems()
    const editEl = items[0]!
    const dupEl = items[1]!
    const deleteEl = items[3]!

    expect(queryPanel()).not.toBeNull()
    expect(document.activeElement).toBe(editEl)

    // ArrowDown moves Edit -> Duplicate -> Delete (skipping disabled Archive and separator) -> wraps to Edit.
    editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(dupEl)

    dupEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(deleteEl)

    deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(editEl)

    // ArrowUp wraps to last enabled item.
    editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(deleteEl)

    // Home / End jump directly to ends.
    deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(editEl)

    editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(deleteEl)

    // Escape closes and returns focus straight back to the trigger button.
    deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(queryPanel()).toBeNull()
    expect(document.activeElement).toBe(triggerBtn)

    // ArrowUp on closed trigger opens and focuses last enabled item; Enter activates & closes.
    await wrapper.find('.tx-surface-menu__trigger-wrap').trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    await nextTick()
    const lastItem = queryItems()[3]!
    expect(document.activeElement).toBe(lastItem)

    lastItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(queryPanel()).toBeNull()

    // Space also activates an enabled item.
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()
    await nextTick()
    queryItems()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    await nextTick()
    expect(duplicateSpy).toHaveBeenCalledTimes(1)
    expect(queryPanel()).toBeNull()
  })

  it('tracks the sliding concentric highlight pill across items and destructive wash', async () => {
    mountMenu({ modelValue: true })
    await nextTick()

    const items = queryItems()
    Object.defineProperty(items[0]!, 'offsetTop', { value: 0, configurable: true })
    Object.defineProperty(items[0]!, 'offsetHeight', { value: 34, configurable: true })
    Object.defineProperty(items[3]!, 'offsetTop', { value: 112, configurable: true })
    Object.defineProperty(items[3]!, 'offsetHeight', { value: 34, configurable: true })

    // First entry spawns directly at target without swooping from 0.
    items[0]!.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }))
    await nextTick()
    const pill = document.body.querySelector<HTMLElement>('.tx-surface-menu__highlight')!
    expect(pill.classList.contains('is-visible')).toBe(true)
    expect(pill.classList.contains('is-animated')).toBe(false)
    expect(pill.classList.contains('is-destructive')).toBe(false)
    expect(pill.style.getPropertyValue('--_sm-hl-y')).toBe('0px')
    expect(pill.style.getPropertyValue('--_sm-hl-h')).toBe('34px')

    // Subsequent move glides smoothly and flips immediately to destructive tint.
    items[3]!.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }))
    await nextTick()
    expect(pill.classList.contains('is-animated')).toBe(true)
    expect(pill.classList.contains('is-destructive')).toBe(true)
    expect(pill.style.getPropertyValue('--_sm-hl-y')).toBe('112px')

    // Leaving the list hides the pill cleanly.
    document.body.querySelector('.tx-surface-menu__list')!.dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }))
    await nextTick()
    expect(pill.classList.contains('is-visible')).toBe(false)
  })

  it('runs spring shrink-expand morph lifecycle when layout boxes are present and retracts cleanly on close', async () => {
    let nextRafId = 1
    const rafQueue = new Map<number, FrameRequestCallback>()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue.delete(id)
    })

    const flushFrame = (ts: number) => {
      const entries = Array.from(rafQueue.entries())
      rafQueue.clear()
      for (const [, cb] of entries)
        cb(ts)
    }

    const wrapper = mountMenu()
    const frameEl = wrapper.find('.tx-surface-icon__frame').element as HTMLElement
    vi.spyOn(frameEl, 'getBoundingClientRect').mockReturnValue({
      left: 300,
      top: 120,
      right: 348,
      bottom: 168,
      width: 48,
      height: 48,
      x: 300,
      y: 120,
      toJSON: () => ({}),
    })

    // Trigger open
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    const cardEl = queryCard()!
    Object.defineProperty(cardEl, 'offsetWidth', { value: 212, configurable: true })
    Object.defineProperty(cardEl, 'offsetHeight', { value: 220, configurable: true })
    await nextTick()

    // Mid-open frames should squeeze below trigger width before expanding to full panel.
    let sawSqueeze = false
    for (let i = 1; i <= 40; i++) {
      flushFrame(i * 16.67)
      await nextTick()
      const surfaceEl = document.body.querySelector<HTMLElement>('.tx-surface-menu__surface')
      const liveW = Number.parseFloat(surfaceEl?.style.width ?? '')
      if (Number.isFinite(liveW) && liveW < 46)
        sawSqueeze = true
    }
    expect(sawSqueeze).toBe(true)
    expect(cardEl.getAttribute('data-phase')).toBe('open')
    expect(cardEl.getAttribute('data-landed')).toBe('true')

    // Closing transitions to 'leaving' and retracts back to unmount.
    ;(wrapper.vm as unknown as { close: () => void }).close()
    await nextTick()
    expect(queryCard()?.getAttribute('data-phase')).toBe('leaving')

    for (let i = 41; i <= 85; i++) {
      flushFrame(i * 16.67)
      await nextTick()
    }
    expect(queryCard()).toBeNull()
    expect((wrapper.find('.tx-surface-menu__trigger-wrap').element as HTMLElement).style.opacity).toBe('')
  })

  it('closes on outside pointerdown and inherits dark theme from ancestor stage', async () => {
    const darkHost = document.createElement('div')
    darkHost.setAttribute('data-theme', 'dark')
    document.body.appendChild(darkHost)

    const wrapper = mount(TxSurfaceMenu, {
      attachTo: darkHost,
      props: { items: sampleItems() },
    })

    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()

    const card = queryCard()!
    expect(card.classList.contains('is-dark')).toBe(true)
    expect(card.getAttribute('data-theme')).toBe('dark')

    // Outside click closes cleanly.
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(queryCard()).toBeNull()
  })

  it('supports nested Level-2 submenus via click, hover, and keyboard cascade', async () => {
    const pngSpy = vi.fn()
    const svgSpy = vi.fn()
    const nestedItems: SurfaceMenuEntry[] = [
      { id: 'edit', label: 'Edit' },
      {
        id: 'export',
        label: 'Export As',
        icon: 'i-carbon-share',
        children: [
          { id: 'png', label: 'PNG Image', shortcut: '⌘1', onSelect: pngSpy },
          'separator',
          { id: 'pdf', label: 'PDF (Locked)', disabled: true },
          { id: 'svg', label: 'SVG Vector', shortcut: '⌘2', onSelect: svgSpy },
        ],
      },
      {
        id: 'locked-sub',
        label: 'Locked Group',
        disabled: true,
        children: [{ id: 'nope', label: 'Nope' }],
      },
    ]

    const wrapper = mountMenu({ items: nestedItems })
    await wrapper.findComponent(TxSurfaceIcon).trigger('click')
    await nextTick()

    const rootItems = queryItems()
    const exportBtn = rootItems[1]!
    const lockedBtn = rootItems[2]!

    expect(exportBtn.classList.contains('is-submenu-trigger')).toBe(true)
    expect(exportBtn.getAttribute('aria-haspopup')).toBe('menu')
    expect(exportBtn.getAttribute('aria-expanded')).toBe('false')
    expect(exportBtn.querySelector('.tx-surface-menu__item-chevron')).not.toBeNull()
    expect(lockedBtn.classList.contains('is-submenu-trigger')).toBe(false)
    expect(lockedBtn.querySelector('.tx-surface-menu__item-chevron')).toBeNull()

    // ArrowRight opens submenu and focuses first enabled child item.
    exportBtn.focus()
    exportBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    await nextTick()
    await nextTick()

    const subCard = document.body.querySelector<HTMLElement>('.tx-surface-menu__card--sub')
    expect(subCard).not.toBeNull()
    expect(exportBtn.getAttribute('aria-expanded')).toBe('true')
    expect(exportBtn.classList.contains('is-submenu-open')).toBe(true)

    const subPanel = subCard!.querySelector<HTMLElement>('.tx-surface-menu__panel--sub[role="menu"]')!
    expect(subPanel.querySelectorAll('[role="separator"]')).toHaveLength(1)
    const subItems = Array.from(subPanel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(subItems).toHaveLength(3)
    expect(document.activeElement).toBe(subItems[0])

    // ArrowDown skips disabled PDF item and focuses SVG Vector.
    subItems[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(subItems[2])

    // ArrowLeft closes submenu and returns focus to the parent trigger item while root stays open.
    subItems[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.body.querySelector('.tx-surface-menu__card--sub')).toBeNull()
    expect(queryPanel()).not.toBeNull()
    expect(document.activeElement).toBe(exportBtn)

    // Re-open via click on parent row, Escape closes only the submenu first.
    exportBtn.click()
    await nextTick()
    await nextTick()
    const reopenedSubItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel--sub [role="menuitem"]'))
    expect(reopenedSubItems).toHaveLength(3)
    reopenedSubItems[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.body.querySelector('.tx-surface-menu__card--sub')).toBeNull()
    expect(queryPanel()).not.toBeNull()
    expect(document.activeElement).toBe(exportBtn)

    // Re-open via click and select leaf item -> fires leaf callback, emits select, closes full chain.
    exportBtn.click()
    await nextTick()
    await nextTick()
    const finalSubItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel--sub [role="menuitem"]'))
    finalSubItems[2]!.click()
    await nextTick()
    expect(svgSpy).toHaveBeenCalledTimes(1)
    expect(pngSpy).not.toHaveBeenCalled()
    expect((wrapper.emitted('select')?.[0]?.[0] as SurfaceMenuItem).id).toBe('svg')
    expect(document.body.querySelector('.tx-surface-menu__card--sub')).toBeNull()
    expect(queryPanel()).toBeNull()
  })

  it('meets TuffEx stylesheet contracts: concentric radii, immediate hover color, 1:2 shadows, and reduced-motion', () => {
    const css = compiledSurfaceMenuCss()

    // Lean stylesheet well under the 56 KiB per-component CSS budget.
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(14 * 1024)

    // Concentric item radius computed from outer panel radius minus panel padding.
    expect(css).toContain('calc(var(--tx-sm-panel-radius) - var(--tx-sm-panel-padding))')

    // Reduced-motion escape and no-preference gated declaration.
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
