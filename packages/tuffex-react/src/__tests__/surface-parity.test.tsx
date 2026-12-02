import type { SurfaceMenuEntry, SurfaceMenuItem, TxSurfaceMenuHandle } from '../index'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { act, createRef, useState } from 'react'
import { renderToString } from 'react-dom/server'
import * as sass from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TxSurfaceIcon, TxSurfaceMenu } from '../index'
import { cleanupAll, mount } from './render-helper'

const here = dirname(fileURLToPath(import.meta.url))
const mainStyleFile = resolve(here, '../styles/index.scss')

function createPointerEvent(type: string, extra: Record<string, unknown> = {}): Event {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    button: 0,
    buttons: 0,
    clientX: 0,
    clientY: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    ctrlKey: false,
  }, extra)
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

describe('txSurfaceIcon (native React parity)', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(16)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
  })

  afterEach(() => {
    cleanupAll()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.documentElement.className = ''
    document.documentElement.removeAttribute('data-theme')
  })

  it('renders TxIcon by default and respects iconSlot / children override precedence', () => {
    const basic = mount(<TxSurfaceIcon name="star" size="md" colorful alt="Favorite" />)
    const root = basic.container.querySelector<HTMLElement>('.tx-surface-icon')!
    expect(root.tagName).toBe('BUTTON')
    expect(root.getAttribute('aria-label')).toBe('Favorite')
    expect(basic.container.querySelector('.tuff-icon')).toBeTruthy()

    const withChildren = mount(
      <TxSurfaceIcon>
        <svg className="custom-child-glyph" />
      </TxSurfaceIcon>,
    )
    expect(withChildren.container.querySelector('.custom-child-glyph')).toBeTruthy()
    expect(withChildren.container.querySelector('.tuff-icon')).toBeNull()

    const withIconSlot = mount(
      <TxSurfaceIcon iconSlot={<span className="custom-icon-slot">A</span>}>
        <span className="ignored-child">B</span>
      </TxSurfaceIcon>,
    )
    expect(withIconSlot.container.querySelector('.custom-icon-slot')).toBeTruthy()
    expect(withIconSlot.container.querySelector('.ignored-child')).toBeNull()
  })

  it('applies preset sizes, numeric size, radius, tone, glowColor, built-in TxTouchSurface, and all 7 surface materials', async () => {
    const sm = mount(<TxSurfaceIcon name="search" size="sm" tone="success" surface="tinted" />)
    const smRoot = sm.container.querySelector<HTMLElement>('.tx-surface-icon')!
    expect(smRoot.className).toContain('tx-surface-icon--sm')
    expect(smRoot.className).toContain('tx-surface-icon--tone-success')
    expect(smRoot.className).toContain('tx-surface-icon--touch')
    expect(sm.container.querySelector('.tx-touch-surface.tx-surface-icon__frame')).toBeTruthy()
    expect(sm.container.querySelector('.tx-surface-icon__surface--tinted')).toBeTruthy()

    const custom = mount(
      <TxSurfaceIcon name="search" size={72} iconSize={34} radius="50%" glowColor="rgb(120 80 255)" surface="none" />,
    )
    const customRoot = custom.container.querySelector<HTMLElement>('.tx-surface-icon')!
    expect(customRoot.style.getPropertyValue('--tx-si-size')).toBe('72px')
    expect(customRoot.style.getPropertyValue('--tx-si-radius')).toBe('50%')
    expect(customRoot.style.getPropertyValue('--tx-si-glow')).toBe('rgb(120 80 255)')
    expect(customRoot.className).toContain('tx-surface-icon--round')
    expect(custom.container.querySelector('.tx-surface-icon__surface--none')).toBeTruthy()

    const blur = mount(<TxSurfaceIcon name="star" surface="blur" flowLight="rim" radius={14} />)
    expect(blur.container.querySelector('.tx-base-surface.tx-base-surface--blur')).toBeTruthy()
    expect(blur.container.querySelector('.tx-flow-light')).toBeTruthy()

    const base = mount(<TxSurfaceIcon name="star" surface="base" surfaceMode="acrylic" flowLight="rim" radius={16} />)
    expect(base.container.querySelector('.tx-base-surface.tx-base-surface--acrylic')).toBeTruthy()
    expect(base.container.querySelector('.tx-flow-light')).toBeTruthy()

    const glass = mount(<TxSurfaceIcon name="star" surface="glass" size="md" />)
    expect(glass.container.querySelector('.tx-surface-icon__surface--glass')).toBeTruthy()
    expect(glass.container.querySelector('.tx-glass-surface--lens')).toBeNull()

    const refraction = mount(<TxSurfaceIcon name="star" surface="refraction" size="md" />)
    expect(refraction.container.querySelector('.tx-surface-icon__glass.tx-glass-surface--lens')).toBeTruthy()

    // Ancestor `.dark` mutation updates dark-mode state on refraction lens tiles
    await act(async () => {
      document.documentElement.classList.add('dark')
      await new Promise(r => setTimeout(r, 0))
    })
    expect(refraction.container.querySelector('.tx-surface-icon')?.className).toContain('is-dark')

    const noTouch = mount(<TxSurfaceIcon name="star" surface="glass" touch={false} />)
    expect(noTouch.container.querySelector('.tx-surface-icon')?.className).not.toContain('tx-surface-icon--touch')
    expect(noTouch.container.querySelector('.tx-touch-surface.is-disabled')).toBeTruthy()
  })

  it('anchors status badges across all 4 corners on .tx-surface-icon__frame and handles labels inside & outside', () => {
    const corners = ['top-right', 'bottom-right', 'top-left', 'bottom-left'] as const
    for (const placement of corners) {
      const tree = mount(
        <TxSurfaceIcon
          name="star"
          label="Inbox"
          labelPlacement="bottom"
          badge={9}
          badgeVariant="error"
          badgePlacement={placement}
          badgeOffset={[2, -3]}
        />,
      )
      const frame = tree.container.querySelector('.tx-surface-icon__frame')!
      const badgeHost = frame.querySelector<HTMLElement>('.tx-surface-icon__badge')!
      expect(badgeHost).toBeTruthy()
      expect(badgeHost.className).toContain(`tx-surface-icon__badge--${placement}`)
      expect(badgeHost.style.getPropertyValue('--tx-si-badge-ox')).toBe('2px')
      expect(badgeHost.style.getPropertyValue('--tx-si-badge-oy')).toBe('-3px')
      expect(badgeHost.querySelector('.tx-badge--error')?.textContent).toBe('9')
      expect(frame.querySelector('.tx-surface-icon__label--outside')).toBeNull()
      expect(tree.container.querySelector('.tx-surface-icon__label--outside')?.textContent).toBe('Inbox')
    }

    const dot = mount(<TxSurfaceIcon name="star" badge badgeVariant="success" badgePlacement="bottom-left" badgeOffset={4} />)
    const dotHost = dot.container.querySelector<HTMLElement>('.tx-surface-icon__badge--bottom-left')!
    expect(dotHost.className).toContain('is-dot')
    expect(dotHost.querySelector('.tx-badge--dot')).toBeTruthy()
    expect(dotHost.style.getPropertyValue('--tx-si-badge-ox')).toBe('4px')

    const zeroHidden = mount(<TxSurfaceIcon name="star" badge={0} />)
    expect(zeroHidden.container.querySelector('.tx-surface-icon__badge')).toBeNull()

    const customBadge = mount(
      <TxSurfaceIcon name="star" badgePlacement="top-left" badgeSlot={<span className="custom-badge">PRO</span>} />,
    )
    expect(customBadge.container.querySelector('.tx-surface-icon__badge--top-left .custom-badge')?.textContent).toBe('PRO')

    const insideEnd = mount(<TxSurfaceIcon name="star" label="Explore" labelPlacement="inside-end" surface="glass" />)
    const insideRoot = insideEnd.container.querySelector('.tx-surface-icon')!
    expect(insideRoot.className).toContain('tx-surface-icon--inside-label')
    expect(insideRoot.className).toContain('tx-surface-icon--label-inside-end')
    expect(insideEnd.container.querySelector('.tx-surface-icon__frame .tx-surface-icon__label--inside')?.textContent).toBe('Explore')

    const insideSlot = mount(
      <TxSurfaceIcon name="star" labelPlacement="inside-bottom" labelSlot={<strong className="slot-label">Dock</strong>} />,
    )
    expect(insideSlot.container.querySelector('.tx-surface-icon__frame .slot-label')?.textContent).toBe('Dock')
  })

  it('tracks pointer glow, press release, click pulse replay, interactive/disabled/tag semantics, and SSR', () => {
    const onClick = vi.fn()
    const tree = mount(<TxSurfaceIcon name="star" label="Launch" onClick={onClick} />)
    const root = tree.container.querySelector<HTMLButtonElement>('.tx-surface-icon')!
    const frame = tree.container.querySelector<HTMLElement>('.tx-surface-icon__frame')!

    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 148,
      bottom: 148,
      width: 48,
      height: 48,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    })

    act(() => {
      root.dispatchEvent(createPointerEvent('pointermove', { clientX: 124, clientY: 112 }))
    })
    expect(root.className).toContain('is-hovered')
    expect(frame.style.getPropertyValue('--tx-si-mx')).toBe('50.0%')
    expect(frame.style.getPropertyValue('--tx-si-my')).toBe('25.0%')

    act(() => {
      root.dispatchEvent(createPointerEvent('pointerdown', { clientX: 136, clientY: 136, buttons: 1 }))
    })
    expect(root.className).toContain('is-pressed')

    act(() => {
      window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 1 }))
    })
    expect(root.className).not.toContain('is-pressed')

    act(() => {
      root.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(tree.container.querySelector('.tx-surface-icon__pulse')).toBeNull()
    expect(tree.container.querySelector('.tx-surface-icon__halo')).toBeNull()

    // Non-interactive renders a <div> and suppresses click emission
    const staticClick = vi.fn()
    const staticTile = mount(<TxSurfaceIcon name="star" interactive={false} onClick={staticClick} />)
    const staticRoot = staticTile.container.querySelector<HTMLElement>('.tx-surface-icon')!
    expect(staticRoot.tagName).toBe('DIV')
    act(() => {
      staticRoot.click()
    })
    expect(staticClick).not.toHaveBeenCalled()

    // Disabled blocks click
    const disabledClick = vi.fn()
    const disabledTile = mount(<TxSurfaceIcon name="star" disabled onClick={disabledClick} />)
    expect(disabledTile.container.querySelector('.tx-surface-icon')?.getAttribute('aria-disabled')).toBe('true')
    act(() => {
      disabledTile.container.querySelector<HTMLButtonElement>('.tx-surface-icon')!.click()
    })
    expect(disabledClick).not.toHaveBeenCalled()

    // Custom tag="div" keeps role="button" + tabindex="0" + Enter activation
    const customTagClick = vi.fn()
    const customTag = mount(<TxSurfaceIcon name="star" tag="div" interactive onClick={customTagClick} />)
    const customDiv = customTag.container.querySelector<HTMLDivElement>('.tx-surface-icon')!
    expect(customDiv.tagName).toBe('DIV')
    expect(customDiv.getAttribute('role')).toBe('button')
    expect(customDiv.getAttribute('tabindex')).toBe('0')
    act(() => {
      customDiv.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(customTagClick).toHaveBeenCalledTimes(1)

    // glow=false omits glow layers
    const noGlow = mount(<TxSurfaceIcon name="star" glow={false} />)
    expect(noGlow.container.querySelector('.tx-surface-icon__halo')).toBeNull()
    expect(noGlow.container.querySelector('.tx-surface-icon__glow')).toBeNull()
    expect(noGlow.container.querySelector('.tx-surface-icon__pulse')).toBeNull()

    // SSR smoke
    const html = renderToString(<TxSurfaceIcon name="star" surface="glass" badge={5} label="Apps" />)
    expect(html).toContain('tx-surface-icon')
    expect(html).toContain('Apps')
  })
})

describe('txSurfaceMenu (native React parity)', () => {
  afterEach(() => {
    cleanupAll()
    vi.restoreAllMocks()
  })

  it('renders TxSurfaceIcon trigger with default 3-dot ellipsis SVG, forwards trigger props, and supports slot overrides', () => {
    const tree = mount(
      <TxSurfaceMenu
        items={sampleItems()}
        surface="refraction"
        touch={false}
        size="md"
        radius={999}
        tone="primary"
        badge={3}
        badgePlacement="top-right"
        label="Actions"
        labelPlacement="end"
        glow={false}
      />,
    )
    const triggerBtn = tree.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!
    expect(triggerBtn).toBeTruthy()
    expect(triggerBtn.className).toContain('tx-surface-icon--surface-refraction')
    expect(triggerBtn.className).not.toContain('tx-surface-icon--touch')
    expect(triggerBtn.className).toContain('tx-surface-icon--tone-primary')
    expect(triggerBtn.getAttribute('aria-haspopup')).toBe('menu')
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('false')
    expect(triggerBtn.getAttribute('aria-label')).toBeNull()

    const ellipsis = tree.container.querySelector('svg.tx-surface-menu__ellipsis')!
    expect(ellipsis).toBeTruthy()
    expect(ellipsis.querySelectorAll('circle')).toHaveLength(3)

    // Icon-only default gets fallback "Open menu" aria-label
    const iconOnly = mount(<TxSurfaceMenu items={sampleItems()} />)
    const iconOnlyBtn = iconOnly.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!
    expect(iconOnlyBtn.getAttribute('aria-label')).toBe('Open menu')
    expect(iconOnlyBtn.className).toContain('tx-surface-icon--surface-glass')
    expect(iconOnlyBtn.className).toContain('tx-surface-icon--sm')

    // renderTrigger & triggerIcon overrides
    const customTrigger = mount(
      <TxSurfaceMenu
        items={sampleItems()}
        renderTrigger={({ open }) => (
          <button className="custom-trigger" type="button">
            {open ? 'Opened' : 'Closed'}
          </button>
        )}
      />,
    )
    expect(customTrigger.container.querySelector('.custom-trigger')?.textContent).toBe('Closed')
    expect(customTrigger.container.querySelector('.tx-surface-menu__trigger')).toBeNull()

    const customIcon = mount(<TxSurfaceMenu items={sampleItems()} triggerIcon={<span className="custom-glyph">•••</span>} />)
    expect(customIcon.container.querySelector('.custom-glyph')?.textContent).toBe('•••')
    expect(customIcon.container.querySelector('svg.tx-surface-menu__ellipsis')).toBeNull()
  })

  it('opens/closes via click, controlled open/modelValue, imperative ref, outside click, and selects items cleanly', () => {
    const editSpy = vi.fn()
    const disabledSpy = vi.fn()
    const removeSpy = vi.fn()
    const onSelect = vi.fn()
    const onOpen = vi.fn()
    const onClose = vi.fn()
    const menuRef = createRef<TxSurfaceMenuHandle>()

    const tree = mount(
      <TxSurfaceMenu
        ref={menuRef}
        items={sampleItems({ edit: editSpy, disabled: disabledSpy, remove: removeSpy })}
        panelBackground="glass"
        align="start"
        onSelect={onSelect}
        onOpen={onOpen}
        onClose={onClose}
      />,
    )

    const triggerBtn = tree.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!
    act(() => {
      triggerBtn.click()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('true')

    const panel = document.body.querySelector<HTMLElement>('.tx-surface-menu__panel[role="menu"]')!
    expect(panel).toBeTruthy()
    expect(panel.style.getPropertyValue('--tx-sm-origin')).toBe('0% 0%')
    expect(document.body.querySelector('.tx-surface-menu__card.is-bg-glass')).toBeTruthy()
    expect(panel.querySelectorAll('[role="separator"]')).toHaveLength(1)

    const menuItems = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems).toHaveLength(4)
    expect(menuItems[0]!.querySelector('.tx-surface-menu__item-shortcut')?.textContent).toBe('⌘E')
    expect(menuItems[2]!.className).toContain('is-disabled')
    expect(menuItems[2]!.getAttribute('aria-disabled')).toBe('true')
    expect(menuItems[3]!.className).toContain('is-destructive')

    // Disabled item does nothing
    act(() => {
      menuItems[2]!.click()
    })
    expect(disabledSpy).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="menu"]')).toBeTruthy()

    // Clicking enabled item invokes item.onSelect + onSelect and closes menu
    act(() => {
      menuItems[0]!.click()
    })
    expect(editSpy).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'edit', label: 'Edit' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Imperative open + outside pointerdown closes cleanly
    act(() => {
      menuRef.current!.open()
    })
    expect(document.body.querySelector('[role="menu"]')).toBeTruthy()
    act(() => {
      document.body.dispatchEvent(createPointerEvent('pointerdown'))
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Controlled modelValue + onUpdateModelValue + closeOnSelect=false
    const onUpdateModelValue = vi.fn()
    function ControlledMenu() {
      const [mv, setMv] = useState(false)
      return (
        <TxSurfaceMenu
          modelValue={mv}
          onUpdateModelValue={(next) => {
            onUpdateModelValue(next)
            setMv(next)
          }}
          closeOnSelect={false}
          items={sampleItems({ remove: removeSpy })}
        />
      )
    }
    const controlled = mount(<ControlledMenu />)
    act(() => {
      controlled.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!.click()
    })
    expect(onUpdateModelValue).toHaveBeenCalledWith(true)
    const deleteItem = document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[3]!
    act(() => {
      deleteItem.click()
    })
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[role="menu"]')).toBeTruthy()
  })

  it('supports keyboard navigation (ArrowDown/ArrowUp/Home/End/Enter/Space/Escape with focus return), highlight pill, custom slots & SSR', () => {
    const editSpy = vi.fn()
    const duplicateSpy = vi.fn()
    const removeSpy = vi.fn()

    const tree = mount(
      <TxSurfaceMenu
        items={sampleItems({ edit: editSpy, duplicate: duplicateSpy, remove: removeSpy })}
      />,
    )

    const triggerWrap = tree.container.querySelector<HTMLElement>('.tx-surface-menu__trigger-wrap')!
    const triggerBtn = tree.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!

    // ArrowDown on closed trigger opens and focuses first enabled item
    triggerBtn.focus()
    act(() => {
      triggerWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    const editEl = items[0]!
    const dupEl = items[1]!
    const deleteEl = items[3]!
    expect(document.activeElement).toBe(editEl)

    // ArrowDown moves Edit -> Duplicate -> Delete (skipping disabled Archive + separator) -> wraps to Edit
    act(() => {
      editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(dupEl)

    act(() => {
      dupEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(deleteEl)

    act(() => {
      deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(editEl)

    // ArrowUp wraps to last enabled item; Home/End jump to ends
    act(() => {
      editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(document.activeElement).toBe(deleteEl)

    act(() => {
      deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(document.activeElement).toBe(editEl)

    act(() => {
      editEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(document.activeElement).toBe(deleteEl)

    // Sliding highlight pill tracks pointerenter + destructive wash + pointerleave
    Object.defineProperty(editEl, 'offsetTop', { value: 0, configurable: true })
    Object.defineProperty(editEl, 'offsetHeight', { value: 34, configurable: true })
    Object.defineProperty(deleteEl, 'offsetTop', { value: 112, configurable: true })
    Object.defineProperty(deleteEl, 'offsetHeight', { value: 34, configurable: true })

    act(() => {
      editEl.dispatchEvent(createPointerEvent('pointerover'))
    })
    const pill = document.body.querySelector<HTMLElement>('.tx-surface-menu__highlight')!
    expect(pill.className).toContain('is-visible')
    expect(pill.className).not.toContain('is-animated')
    expect(pill.className).not.toContain('is-destructive')
    expect(pill.style.getPropertyValue('--_sm-hl-y')).toBe('0px')
    expect(pill.style.getPropertyValue('--_sm-hl-h')).toBe('34px')

    act(() => {
      deleteEl.dispatchEvent(createPointerEvent('pointerover'))
    })
    expect(pill.className).toContain('is-animated')
    expect(pill.className).toContain('is-destructive')
    expect(pill.style.getPropertyValue('--_sm-hl-y')).toBe('112px')

    act(() => {
      document.body.querySelector('.tx-surface-menu__list')!.dispatchEvent(createPointerEvent('pointerout', { relatedTarget: document.body }))
    })
    expect(pill.className).not.toContain('is-visible')

    // Escape closes and restores focus to trigger button
    act(() => {
      deleteEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(triggerBtn)

    // ArrowUp on closed trigger opens and focuses last enabled item; Enter activates & closes
    act(() => {
      triggerWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    const reopenedItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(document.activeElement).toBe(reopenedItems[3])
    act(() => {
      reopenedItems[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Space also activates an item
    act(() => {
      triggerBtn.click()
    })
    const spaceItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    act(() => {
      spaceItems[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(duplicateSpy).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // renderItem & custom children body slots
    const customItemMenu = mount(
      <TxSurfaceMenu
        defaultOpen
        items={sampleItems()}
        renderItem={({ item, index }: { item: SurfaceMenuItem, index: number }) => `${index}:${item.label}`}
      />,
    )
    expect(document.body.querySelectorAll('[role="menuitem"]')[0]?.textContent).toBe('0:Edit')
    customItemMenu.unmount()

    const customBodyMenu = mount(
      <TxSurfaceMenu defaultOpen>
        {({ close }) => (
          <button className="custom-body-row" role="menuitem" type="button" onClick={close}>
            Custom Action
          </button>
        )}
      </TxSurfaceMenu>,
    )
    expect(document.body.querySelector('.custom-body-row')?.textContent).toBe('Custom Action')
    expect(document.body.querySelector('.tx-surface-menu__highlight')).toBeNull()
    act(() => {
      document.body.querySelector<HTMLButtonElement>('.custom-body-row')!.click()
    })
    expect(document.body.querySelector('.custom-body-row')).toBeNull()
    customBodyMenu.unmount()

    // SSR smoke
    const html = renderToString(<TxSurfaceMenu items={sampleItems()} />)
    expect(html).toContain('tx-surface-menu')
  })

  it('supports nested Level-2 submenus via ArrowRight/ArrowLeft/Escape and leaf selection', () => {
    const pngSpy = vi.fn()
    const svgSpy = vi.fn()
    const onSelect = vi.fn()

    const nestedItems: SurfaceMenuEntry[] = [
      { id: 'edit', label: 'Edit' },
      {
        id: 'export',
        label: 'Export As',
        children: [
          { id: 'png', label: 'PNG Image', shortcut: '⌘1', onSelect: pngSpy },
          'separator',
          { id: 'pdf', label: 'PDF (Locked)', disabled: true },
          { id: 'svg', label: 'SVG Vector', shortcut: '⌘2', onSelect: svgSpy },
        ],
      },
    ]

    const tree = mount(<TxSurfaceMenu items={nestedItems} onSelect={onSelect} />)
    act(() => {
      tree.container.querySelector<HTMLButtonElement>('.tx-surface-menu__trigger')!.click()
    })

    const rootItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel:not(.tx-surface-menu__panel--sub) [role="menuitem"]'))
    const exportBtn = rootItems[1]!
    expect(exportBtn.className).toContain('is-submenu-trigger')
    expect(exportBtn.getAttribute('aria-haspopup')).toBe('menu')
    expect(exportBtn.querySelector('.tx-surface-menu__item-chevron')).toBeTruthy()

    act(() => {
      exportBtn.focus()
      exportBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })

    const subCard = document.body.querySelector<HTMLElement>('.tx-surface-menu__card--sub')
    expect(subCard).toBeTruthy()
    expect(exportBtn.getAttribute('aria-expanded')).toBe('true')
    const subItems = Array.from(subCard!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(subItems).toHaveLength(3)
    expect(document.activeElement).toBe(subItems[0])

    act(() => {
      subItems[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(subItems[2])

    act(() => {
      subItems[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.tx-surface-menu__card--sub')).toBeNull()
    expect(document.activeElement).toBe(exportBtn)

    // Re-open via click and select leaf item
    act(() => {
      exportBtn.click()
    })
    const leafItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-surface-menu__panel--sub [role="menuitem"]'))
    act(() => {
      leafItems[2]!.click()
    })
    expect(svgSpy).toHaveBeenCalledTimes(1)
    expect(pngSpy).not.toHaveBeenCalled()
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'svg', label: 'SVG Vector' }))
    expect(document.body.querySelector('.tx-surface-menu__card--sub')).toBeNull()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })
})

describe('compiled stylesheet parity contracts', () => {
  it('compiles src/styles/index.scss with proportional switch/radio radii (zero 999px pill), spokes keyframes, and surface-icon/menu rules', () => {
    const source = readFileSync(mainStyleFile, 'utf8')
    const css = sass.compileString(source, { url: pathToFileURL(mainStyleFile), syntax: 'scss' }).css

    // Switch proportional curvature radii (zero 999px)
    expect(css).toContain('--tuff-switch-track-radius: calc(var(--tx-button-radius, 12px) * 0.75)')
    expect(css).toContain('--tuff-switch-thumb-radius: calc(var(--tuff-switch-track-radius) - 3px)')
    expect(css).toContain('.tuff-switch--liquid')
    expect(css).toContain('.tuff-switch__surface--blur')
    expect(css).toContain('.tuff-switch__surface--glass')

    // Radio button-group concentric radii (zero 999px)
    expect(css).toContain('.tx-radio-group--button')
    expect(css).toMatch(/\.tx-radio-group--button\s*\{[^}]*border-radius:\s*calc\(var\(--tx-button-radius,\s*12px\)\s*\+\s*3px\)/)
    expect(css).toMatch(/\.tx-radio--button\s*\{[^}]*border-radius:\s*var\(--tx-button-radius,\s*12px\)/)
    expect(css).not.toMatch(/\.tx-radio-group--button\s*\{[^}]*999px/)
    expect(css).not.toMatch(/\.tx-radio--button\s*\{[^}]*999px/)

    // Spinner spokes + reduced-motion fallback
    expect(css).toContain('@keyframes tx-spinner-spoke')
    expect(css).toContain('.tx-spinner--spokes:not(.is-fallback)')
    expect(css).toContain('.tx-spinner__spoke')

    // SurfaceIcon & SurfaceMenu bundled into main stylesheet
    expect(css).toContain('.tx-surface-icon__frame')
    expect(css).toContain('.tx-surface-icon__badge--top-right')
    expect(css).toContain('.tx-surface-menu__highlight')
    expect(css).toContain('calc(var(--tx-sm-panel-radius) - var(--tx-sm-panel-padding))')
  })
})
