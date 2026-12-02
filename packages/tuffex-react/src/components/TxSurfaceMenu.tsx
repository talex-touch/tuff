import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from 'react'
import type { FloatingPlacement } from '../hooks/useFloating'
import type { TxIconSource } from './base-a/primitives'
import type { TxBaseAnchorAnimationOptions, TxBaseAnchorSide } from './pro-fx/base-anchor'
import type { TxBaseSurfaceMode } from './pro-fx/base-surface'
import type { TxFlowLightVariant } from './pro/flow-light'
import type { TxBadgeVariant } from './TxBadge'
import type { TxCardProps, TxCardShadow, TxCardVariant } from './TxCard'
import type {
  SurfaceIconBadgePlacement,
  SurfaceIconLabelPlacement,
  SurfaceIconPresetSize,
  SurfaceIconSize,
  SurfaceIconSurface,
  SurfaceIconTone,
  SurfaceIconTouchOptions,
} from './TxSurfaceIcon'
import { hasDocument } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../hooks/useControllableState'
import { allocateZIndex, useDismissableLayer } from '../hooks/useDismissableLayer'
import { useFloatingPosition } from '../hooks/useFloating'
import { cn } from '../utils/cn'
import { TxIcon } from './base-a/primitives'
import { useReducedMotion } from './pro-fx/shared/motion'
import { TxCard } from './TxCard'
import { TxSurfaceIcon } from './TxSurfaceIcon'

export type SurfaceMenuAlign = 'start' | 'end' | 'center'
export type TxSurfaceMenuAlign = SurfaceMenuAlign
export type SurfaceMenuPanelBackground = 'refraction' | 'glass' | 'blur' | 'pure'
export type TxSurfaceMenuPanelBackground = SurfaceMenuPanelBackground

export interface SurfaceMenuItem {
  /** Optional stable identifier used as list key. */
  id?: string
  /** Visible action label rendered inside the menu row. */
  label: string
  /** Optional leading icon class name, built-in `TxIcon` name, or structured `TxIconSource`. */
  icon?: TxIconSource | string
  /** Optional trailing keyboard shortcut hint (e.g. `⌘D`). */
  shortcut?: string
  /** Highlights the action with semantic danger ink and soft red hover wash. @default false */
  destructive?: boolean
  /** Prevents pointer/keyboard activation and skips the row during roving focus. @default false */
  disabled?: boolean
  /** Optional callback invoked when the item is selected. */
  onSelect?: () => void
}

export type TxSurfaceMenuItem = SurfaceMenuItem
export type SurfaceMenuEntry = SurfaceMenuItem | 'separator'
export type TxSurfaceMenuEntry = SurfaceMenuEntry

export interface TxSurfaceMenuHandle {
  open: () => void
  close: () => void
  toggle: () => void
  updatePosition: () => Promise<void>
}

export type SurfaceMenuHandle = TxSurfaceMenuHandle

export interface TxSurfaceMenuProps {
  /** Controlled open state. */
  open?: boolean
  /** Initial open state when uncontrolled. @default false */
  defaultOpen?: boolean
  /** Vue-compatible controlled open alias. */
  modelValue?: boolean
  /** Called whenever the open state changes. */
  onOpenChange?: (open: boolean) => void
  /** Vue-compatible open-change alias. */
  onUpdateModelValue?: (open: boolean) => void
  /** Data-driven menu entries; pass `'separator'` for a hairline horizontal divider. */
  items?: SurfaceMenuEntry[]
  /** Disables opening the menu and dims the trigger. @default false */
  disabled?: boolean
  /** Automatically closes the menu after selecting an item. @default true */
  closeOnSelect?: boolean
  /** Trigger interaction mode. @default 'click' */
  trigger?: 'click' | 'hover' | 'manual'
  /** Focus target when opening the menu. @default 'first-item' */
  initialFocus?: 'first-item' | 'none'

  /** Structured icon source for the default `TxSurfaceIcon` trigger. */
  icon?: TxIconSource | null
  /** Icon class or built-in `TxIcon` name for the trigger (defaults to inline 3-dot ellipsis SVG). */
  name?: string
  /** Explicit trigger icon glyph size in px. */
  iconSize?: number
  /** Preserves original SVG colors on the trigger icon. @default false */
  colorful?: boolean
  /** Trigger surface material forwarded to `TxSurfaceIcon`. @default 'glass' */
  surface?: SurfaceIconSurface
  /** `TxBaseSurface` mode when `surface="base"`. @default 'refraction' */
  surfaceMode?: TxBaseSurfaceMode
  /** Enables built-in `TxTouchSurface` liquid physics on the trigger. @default true */
  touch?: boolean
  /** Optional spring/physics overrides forwarded to the trigger's built-in `TxTouchSurface`. */
  touchProps?: SurfaceIconTouchOptions
  /** Optional `TxFlowLight` variant forwarded to the trigger surface. @default false */
  flowLight?: TxFlowLightVariant | false
  /** Extra props forwarded to the trigger's underlying surface component. */
  surfaceProps?: Record<string, unknown>
  /** Trigger tile size (`sm`: 36px, `md`: 48px, `lg`: 60px, or custom numeric px). @default 'sm' */
  size?: SurfaceIconSize
  /** Trigger corner radius; numeric values convert to `px`. */
  radius?: number | string
  /** Semantic color tone for the trigger surface and glow halo. @default 'neutral' */
  tone?: SurfaceIconTone
  /** Corner badge value forwarded to `TxSurfaceIcon`. */
  badge?: boolean | number | string
  /** Forces dot indicator mode for the trigger corner badge. @default false */
  badgeDot?: boolean
  /** Semantic variant forwarded to the trigger `TxBadge`. @default 'default' */
  badgeVariant?: TxBadgeVariant
  /** Custom background/dot color forwarded to the trigger `TxBadge`. */
  badgeColor?: string
  /** Corner of the trigger surface box where the badge anchors. @default 'top-right' */
  badgePlacement?: SurfaceIconBadgePlacement
  /** Fine offset `[x, y]` or uniform px nudge for the trigger badge. @default 0 */
  badgeOffset?: number | [number, number]
  /** Optional visible label on the `TxSurfaceIcon` trigger. */
  label?: ReactNode
  /** Label placement relative to the trigger surface box. @default 'bottom' */
  labelPlacement?: SurfaceIconLabelPlacement
  /** Enables pointer-tracking radial glow and click pulse on the trigger. @default true */
  glow?: boolean
  /** Custom glow halo color overriding `tone` on the trigger. */
  glowColor?: string
  /** Accessible name for the default icon-only trigger button. */
  ariaLabel?: string
  /** Optional accessible label applied to the `role="menu"` panel. */
  menuAriaLabel?: string

  /** Horizontal alignment shortcut mapped to `bottom-end` / `bottom-start` / `bottom` when `placement` is omitted. @default 'end' */
  align?: SurfaceMenuAlign
  /** Explicit placement overriding `align`. */
  placement?: FloatingPlacement
  /** Gap between trigger and menu panel in px. @default 6 */
  offset?: number
  /** Fixed panel width in px (`0` sizes to content bounded by `minWidth` / `maxWidth`). @default 0 */
  width?: number
  /** Minimum menu panel width in px. @default 188 */
  minWidth?: number
  /** Maximum menu panel width in px. @default 320 */
  maxWidth?: number
  /** Maximum menu panel height in px before scrolling. @default 360 */
  maxHeight?: number
  /** Optional animation overrides merged onto the spring expand preset. */
  animation?: TxBaseAnchorAnimationOptions
  /** Panel surface material forwarded to `TxCard`. @default 'refraction' */
  panelBackground?: SurfaceMenuPanelBackground
  /** Panel border style forwarded to `TxCard`. @default 'solid' */
  panelVariant?: TxCardVariant
  /** Panel elevation shadow forwarded to `TxCard`. @default 'soft' */
  panelShadow?: TxCardShadow
  /** Panel outer corner radius in px (inner items stay concentric). @default 16 */
  panelRadius?: number
  /** Panel inner padding in px (`panelRadius - panelPadding` drives concentric item corners). @default 6 */
  panelPadding?: number
  /** Extra card props forwarded to the panel `TxCard`. */
  panelCard?: Partial<TxCardProps>
  /** Extra class(es) forwarded to the trigger anchor wrapper. */
  referenceClass?: string
  /** Closes the menu when clicking outside the trigger and panel. @default true */
  closeOnClickOutside?: boolean
  /** Closes the menu and restores focus to the trigger when pressing Escape. @default true */
  closeOnEsc?: boolean

  /** Callback fired when an enabled menu item is selected. */
  onSelect?: (item: SurfaceMenuItem) => void
  /** Callback fired when the menu opens. */
  onOpen?: () => void
  /** Callback fired when the menu closes. */
  onClose?: () => void

  /** Custom trigger element override (equivalent to Vue `#trigger` slot). */
  triggerSlot?: ReactNode
  /** Render prop for custom trigger receiving `{ open, disabled }`. */
  renderTrigger?: (ctx: { open: boolean, disabled: boolean }) => ReactNode
  /** Custom trigger icon override (equivalent to Vue `#trigger-icon` slot). */
  triggerIcon?: ReactNode
  /** Custom row renderer (equivalent to Vue `#item` scoped slot). */
  renderItem?: (ctx: { item: SurfaceMenuItem, index: number }) => ReactNode
  /** Custom menu body override (equivalent to Vue `#default` slot). */
  children?: ReactNode | ((ctx: { close: () => void, side: TxBaseAnchorSide }) => ReactNode)
  /** Extra class applied to the anchor wrapper. */
  className?: string
  /** Extra inline style applied to the anchor wrapper. */
  style?: CSSProperties
}

export type SurfaceMenuProps = TxSurfaceMenuProps

const PRESET_PX: Record<SurfaceIconPresetSize, number> = {
  sm: 36,
  md: 48,
  lg: 60,
}

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
const FOCUSABLE_TRIGGER_SELECTOR = 'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'

interface HighlightState {
  y: number
  h: number
  destructive: boolean
  visible: boolean
  animated: boolean
}

const INITIAL_HIGHLIGHT: HighlightState = {
  y: 0,
  h: 0,
  destructive: false,
  visible: false,
  animated: false,
}

export const TxSurfaceMenu = forwardRef<TxSurfaceMenuHandle, TxSurfaceMenuProps>((
  {
    open,
    defaultOpen = false,
    modelValue,
    onOpenChange,
    onUpdateModelValue,
    items = [],
    disabled = false,
    closeOnSelect = true,
    trigger = 'click',
    initialFocus = 'first-item',

    icon = null,
    name = '',
    iconSize,
    colorful = false,
    surface = 'glass',
    surfaceMode = 'refraction',
    touch = true,
    touchProps,
    flowLight = false,
    surfaceProps,
    size = 'sm',
    radius,
    tone = 'neutral',
    badge,
    badgeDot = false,
    badgeVariant = 'default',
    badgeColor,
    badgePlacement = 'top-right',
    badgeOffset = 0,
    label = '',
    labelPlacement = 'bottom',
    glow = true,
    glowColor,
    ariaLabel,
    menuAriaLabel,

    align = 'end',
    placement,
    offset = 6,
    width = 0,
    minWidth = 188,
    maxWidth = 320,
    maxHeight = 360,
    animation,
    panelBackground = 'refraction',
    panelVariant = 'solid',
    panelShadow = 'soft',
    panelRadius = 16,
    panelPadding = 6,
    panelCard,
    referenceClass,
    closeOnClickOutside = true,
    closeOnEsc = true,

    onSelect,
    onOpen,
    onClose,

    triggerSlot,
    renderTrigger,
    triggerIcon,
    renderItem,
    children,
    className,
    style,
  },
  ref,
) => {
  const uid = useId()
  const menuId = `tx-surface-menu-${uid.replace(/[^\w-]/g, '-')}`
  const reducedMotion = useReducedMotion()

  const controlledOpen = typeof open === 'boolean' ? open : modelValue
  const callbacksRef = useRef({ onOpenChange, onUpdateModelValue, onOpen, onClose })
  callbacksRef.current = { onOpenChange, onUpdateModelValue, onOpen, onClose }

  const [isOpen, setIsOpenRaw] = useControllableState<boolean>({
    value: controlledOpen,
    defaultValue: disabled ? false : defaultOpen,
    onChange: (next) => {
      callbacksRef.current.onOpenChange?.(next)
      callbacksRef.current.onUpdateModelValue?.(next)
      if (next)
        callbacksRef.current.onOpen?.()
      else
        callbacksRef.current.onClose?.()
    },
  })

  const setOpen = useCallback((next: boolean) => {
    if (disabled && next)
      return
    setIsOpenRaw(next)
  }, [disabled, setIsOpenRaw])

  const triggerWrapRef = useRef<HTMLDivElement | null>(null)
  const floatingRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const zIndexRef = useRef<number>(allocateZIndex())
  const pendingOpenFocusRef = useRef<'first' | 'last' | null>(null)
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [morphPhase, setMorphPhase] = useState<'a' | 'b' | null>(null)
  const [highlight, setHighlight] = useState<HighlightState>(INITIAL_HIGHLIGHT)

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }, [])

  useEffect(() => clearHoverTimer, [clearHoverTimer])

  const resolvedPlacement: FloatingPlacement = useMemo(() => {
    if (placement)
      return placement
    if (align === 'start')
      return 'bottom-start'
    if (align === 'center')
      return 'bottom'
    return 'bottom-end'
  }, [placement, align])

  const resolvedAlignment = useMemo<'start' | 'end' | 'center'>(() => {
    const part = resolvedPlacement.split('-')[1]
    if (part === 'start' || part === 'end')
      return part
    return 'center'
  }, [resolvedPlacement])

  const floating = useFloatingPosition(triggerWrapRef, floatingRef, {
    open: isOpen,
    placement: resolvedPlacement,
    offset,
    matchReferenceWidth: false,
  })

  const focusTrigger = useCallback(() => {
    const wrap = triggerWrapRef.current
    if (!wrap)
      return
    const focusable = wrap.querySelector<HTMLElement>(FOCUSABLE_TRIGGER_SELECTOR)
    focusable?.focus()
  }, [])

  const openMenu = useCallback(() => {
    if (disabled)
      return
    zIndexRef.current = allocateZIndex()
    setOpen(true)
  }, [disabled, setOpen])

  const closeMenu = useCallback(() => {
    setOpen(false)
  }, [setOpen])

  const toggleMenu = useCallback(() => {
    if (disabled)
      return
    if (!isOpen)
      zIndexRef.current = allocateZIndex()
    setOpen(!isOpen)
  }, [disabled, isOpen, setOpen])

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false)
    focusTrigger()
  }, [setOpen, focusTrigger])

  useImperativeHandle(ref, () => ({
    open: openMenu,
    close: closeMenu,
    toggle: toggleMenu,
    updatePosition: floating.update,
  }), [openMenu, closeMenu, toggleMenu, floating.update])

  useDismissableLayer({
    open: isOpen,
    onDismiss: (reason) => {
      if (reason === 'escape')
        closeAndFocusTrigger()
      else
        closeMenu()
    },
    closeOnEscape: closeOnEsc,
    closeOnOutsideClick: trigger === 'hover' ? false : closeOnClickOutside,
    containerRefs: [triggerWrapRef, floatingRef],
  })

  const getEnabledItems = useCallback((): HTMLElement[] => {
    const panel = panelRef.current
    if (!panel)
      return []
    return Array.from(panel.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(item =>
      item.closest('[role="menu"]') === panel
      && !(item as HTMLButtonElement).disabled
      && item.getAttribute('aria-disabled') !== 'true',
    )
  }, [])

  const clearHighlight = useCallback(() => {
    setHighlight(prev => (prev.visible ? { ...prev, visible: false, animated: false } : prev))
  }, [])

  const moveHighlightToElement = useCallback((el: HTMLElement | null, destructive = false) => {
    if (!el) {
      clearHighlight()
      return
    }
    const height = el.offsetHeight
    if (height <= 0) {
      setHighlight({ y: 0, h: 0, destructive, visible: false, animated: false })
      return
    }
    setHighlight(prev => ({
      y: el.offsetTop,
      h: height,
      destructive,
      visible: true,
      animated: prev.visible && !reducedMotion,
    }))
  }, [clearHighlight, reducedMotion])

  useEffect(() => {
    if (disabled && isOpen)
      setOpen(false)
  }, [disabled, isOpen, setOpen])

  useEffect(() => {
    if (!isOpen) {
      pendingOpenFocusRef.current = null
      clearHighlight()
      return
    }

    if (!reducedMotion && animation?.type !== 'none')
      setMorphPhase(prev => (prev === 'a' ? 'b' : 'a'))
    else
      setMorphPhase(null)

    const focusRequest = pendingOpenFocusRef.current
    const fromKeyboard = focusRequest === 'first' || focusRequest === 'last'
    const mode = focusRequest ?? (initialFocus === 'none' ? 'none' : 'first')
    pendingOpenFocusRef.current = null

    if (mode !== 'none') {
      const list = getEnabledItems()
      const target = mode === 'last' ? list[list.length - 1] : list[0]
      target?.focus()
      if (fromKeyboard && target)
        moveHighlightToElement(target, target.dataset.destructive === 'true')
    }
  }, [isOpen, initialFocus, reducedMotion, animation?.type, getEnabledItems, clearHighlight, moveHighlightToElement])

  const resolvePanelOrigin = (side?: TxBaseAnchorSide): string => {
    const activeSide = side || (resolvedPlacement.split('-')[0] as TxBaseAnchorSide) || 'bottom'
    const cross = resolvedAlignment === 'start'
      ? '0%'
      : resolvedAlignment === 'end'
        ? '100%'
        : '50%'
    switch (activeSide) {
      case 'top':
        return `${cross} 100%`
      case 'left':
        return `100% ${cross}`
      case 'right':
        return `0% ${cross}`
      default:
        return `${cross} 0%`
    }
  }

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled)
      return
    if (!isOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      pendingOpenFocusRef.current = event.key === 'ArrowUp' ? 'last' : 'first'
      openMenu()
      return
    }
    if (isOpen && event.key === 'Escape' && closeOnEsc) {
      event.preventDefault()
      event.stopPropagation()
      closeAndFocusTrigger()
    }
  }

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const eventTarget = event.target instanceof HTMLElement ? event.target : null
    if (eventTarget?.closest('[role="menu"]') !== panelRef.current)
      return

    if (event.key === 'Escape' && closeOnEsc) {
      event.preventDefault()
      event.stopPropagation()
      closeAndFocusTrigger()
      return
    }

    if (event.key === 'Tab') {
      closeMenu()
      return
    }

    const enabled = getEnabledItems()
    if (!enabled.length)
      return

    const currentItem = eventTarget?.closest<HTMLElement>(MENU_ITEM_SELECTOR) ?? null
    const currentIndex = currentItem ? enabled.indexOf(currentItem) : -1
    let nextTarget: HTMLElement | undefined

    if (event.key === 'ArrowDown') {
      nextTarget = enabled[(currentIndex + 1 + enabled.length) % enabled.length]
    }
    else if (event.key === 'ArrowUp') {
      nextTarget = enabled[currentIndex <= 0 ? enabled.length - 1 : currentIndex - 1]
    }
    else if (event.key === 'Home') {
      nextTarget = enabled[0]
    }
    else if (event.key === 'End') {
      nextTarget = enabled[enabled.length - 1]
    }

    if (nextTarget) {
      event.preventDefault()
      nextTarget.focus()
      moveHighlightToElement(nextTarget, nextTarget.dataset.destructive === 'true')
    }
  }

  const handleItemSelect = (item: SurfaceMenuItem) => {
    if (item.disabled)
      return
    const focusWasInMenu = Boolean(
      hasDocument()
      && panelRef.current
      && document.activeElement
      && panelRef.current.contains(document.activeElement),
    )

    item.onSelect?.()
    onSelect?.(item)

    if (closeOnSelect) {
      closeMenu()
      if (
        focusWasInMenu
        && hasDocument()
        && (!document.activeElement
          || panelRef.current?.contains(document.activeElement)
          || document.activeElement === document.body)
      ) {
        focusTrigger()
      }
    }
  }

  const handleItemKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, item: SurfaceMenuItem) => {
    if (event.repeat || item.disabled)
      return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      handleItemSelect(item)
    }
  }

  const handleItemPointerEnter = (event: ReactMouseEvent<HTMLButtonElement>, item: SurfaceMenuItem) => {
    if (item.disabled)
      return
    moveHighlightToElement(event.currentTarget, Boolean(item.destructive))
  }

  const triggerBoxPx = typeof size === 'number' && Number.isFinite(size)
    ? Math.max(20, Math.round(size))
    : (PRESET_PX[size as SurfaceIconPresetSize] ?? PRESET_PX.sm)

  const triggerIconPx = typeof iconSize === 'number' && iconSize > 0
    ? iconSize
    : Math.max(14, Math.min(64, Math.round(triggerBoxPx * 0.5)))

  const hasCustomTriggerIcon = triggerIcon !== undefined && triggerIcon !== null
  const useDefaultEllipsis = !icon && !name?.trim() && !hasCustomTriggerIcon
  const hasVisibleLabel = label !== undefined && label !== null && label !== ''
  const resolvedTriggerAriaLabel = ariaLabel || (hasVisibleLabel ? undefined : 'Open menu')
  const hasCustomBody = children !== undefined && children !== null

  const defaultEllipsisNode = (
    <svg
      className="tx-surface-menu__ellipsis"
      width={triggerIconPx}
      height={triggerIconPx}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5.5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="18.5" cy="12" r="1.9" />
    </svg>
  )

  const triggerNode = renderTrigger
    ? renderTrigger({ open: isOpen, disabled })
    : triggerSlot !== undefined && triggerSlot !== null
      ? triggerSlot
      : (
          <TxSurfaceIcon
            className={cn('tx-surface-menu__trigger', { 'is-open': isOpen })}
            icon={icon}
            name={name}
            iconSize={iconSize}
            colorful={colorful}
            surface={surface}
            surfaceMode={surfaceMode}
            touch={touch}
            touchProps={touchProps}
            flowLight={flowLight}
            surfaceProps={surfaceProps}
            size={size}
            radius={radius}
            tone={tone}
            badge={badge}
            badgeDot={badgeDot}
            badgeVariant={badgeVariant}
            badgeColor={badgeColor}
            badgePlacement={badgePlacement}
            badgeOffset={badgeOffset}
            label={label}
            labelPlacement={labelPlacement}
            glow={glow}
            glowColor={glowColor}
            disabled={disabled}
            ariaLabel={resolvedTriggerAriaLabel}
            aria-haspopup="menu"
            aria-expanded={isOpen ? 'true' : 'false'}
            aria-controls={isOpen ? menuId : undefined}
            iconSlot={useDefaultEllipsis ? defaultEllipsisNode : hasCustomTriggerIcon ? triggerIcon : undefined}
          />
        )

  const panelBaseStyle = {
    '--tx-sm-panel-radius': `${Math.max(0, panelRadius)}px`,
    '--tx-sm-panel-padding': `${Math.max(0, panelPadding)}px`,
    '--tx-sm-origin': resolvePanelOrigin(floating.side),
  } as CSSProperties

  const highlightStyle = {
    '--_sm-hl-y': `${highlight.y}px`,
    '--_sm-hl-h': `${highlight.h}px`,
  } as CSSProperties

  const floatingStyle: CSSProperties = {
    position: floating.strategy,
    left: `${floating.x}px`,
    top: `${floating.y}px`,
    zIndex: zIndexRef.current,
    width: width > 0 ? `${width}px` : undefined,
    minWidth: minWidth > 0 ? `${minWidth}px` : undefined,
    maxWidth: maxWidth > 0 ? `${maxWidth}px` : undefined,
    maxHeight: maxHeight > 0 ? `${maxHeight}px` : undefined,
    overflowY: maxHeight > 0 ? 'auto' : undefined,
  }

  const renderedCustomBody = typeof children === 'function'
    ? children({ close: closeMenu, side: floating.side })
    : children

  const panelPortal = isOpen && hasDocument()
    ? createPortal(
        <div
          ref={floatingRef}
          className="tx-surface-menu__floating"
          data-side={floating.side}
          style={floatingStyle}
          onMouseEnter={() => {
            if (trigger === 'hover')
              clearHoverTimer()
          }}
          onMouseLeave={() => {
            if (trigger === 'hover') {
              clearHoverTimer()
              hoverCloseTimerRef.current = setTimeout(() => closeMenu(), 80)
            }
          }}
        >
          <TxCard
            {...panelCard}
            variant={panelVariant}
            background={panelBackground}
            shadow={panelShadow}
            radius={panelRadius}
            padding={panelPadding}
            className={cn('tx-surface-menu__card', panelCard?.className)}
          >
            <div
              id={menuId}
              ref={panelRef}
              className={cn('tx-surface-menu__panel', {
                'is-open': isOpen,
                'is-morph-a': morphPhase === 'a',
                'is-morph-b': morphPhase === 'b',
              })}
              style={panelBaseStyle}
              role="menu"
              aria-label={menuAriaLabel}
              data-side={floating.side}
              onKeyDown={handlePanelKeyDown}
            >
              <div
                className={cn('tx-surface-menu__list', { 'has-floating-highlight': highlight.visible })}
                onPointerLeave={clearHighlight}
              >
                {!hasCustomBody && (
                  <span
                    className={cn('tx-surface-menu__highlight', {
                      'is-visible': highlight.visible,
                      'is-animated': highlight.animated,
                      'is-destructive': highlight.destructive,
                    })}
                    style={highlightStyle}
                    aria-hidden="true"
                  />
                )}

                {hasCustomBody
                  ? renderedCustomBody
                  : items.map((entry, index) => {
                      if (entry === 'separator') {
                        return (
                          <div
                            key={`sep-${index}`}
                            className="tx-surface-menu__separator"
                            role="separator"
                          />
                        )
                      }
                      const itemKey = entry.id ?? `item-${index}`
                      return (
                        <button
                          key={itemKey}
                          type="button"
                          role="menuitem"
                          className={cn('tx-surface-menu__item', {
                            'is-destructive': Boolean(entry.destructive),
                            'is-disabled': Boolean(entry.disabled),
                          })}
                          data-destructive={entry.destructive ? 'true' : undefined}
                          disabled={Boolean(entry.disabled)}
                          aria-disabled={entry.disabled ? 'true' : undefined}
                          tabIndex={entry.disabled ? -1 : 0}
                          onPointerEnter={event => handleItemPointerEnter(event, entry)}
                          onClick={() => handleItemSelect(entry)}
                          onKeyDown={event => handleItemKeyDown(event, entry)}
                        >
                          {renderItem
                            ? renderItem({ item: entry, index })
                            : (
                                <>
                                  {entry.icon && (
                                    <span className="tx-surface-menu__item-icon" aria-hidden="true">
                                      <TxIcon
                                        icon={typeof entry.icon === 'object' ? entry.icon : null}
                                        name={typeof entry.icon === 'string' ? entry.icon : ''}
                                        size={16}
                                      />
                                    </span>
                                  )}
                                  <span className="tx-surface-menu__item-label">{entry.label}</span>
                                  {entry.shortcut && (
                                    <span className="tx-surface-menu__item-shortcut" aria-hidden="true">
                                      {entry.shortcut}
                                    </span>
                                  )}
                                </>
                              )}
                        </button>
                      )
                    })}
              </div>
            </div>
          </TxCard>
        </div>,
        document.body,
      )
    : null

  return (
    <>
      <div
        ref={triggerWrapRef}
        className={cn('tx-surface-menu tx-surface-menu__trigger-wrap', referenceClass, className)}
        style={style}
        onClick={(event) => {
          if (event.defaultPrevented || disabled || trigger !== 'click')
            return
          toggleMenu()
        }}
        onMouseEnter={() => {
          if (trigger === 'hover' && !disabled) {
            clearHoverTimer()
            openMenu()
          }
        }}
        onMouseLeave={() => {
          if (trigger === 'hover') {
            clearHoverTimer()
            hoverCloseTimerRef.current = setTimeout(() => closeMenu(), 80)
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {triggerNode}
      </div>
      {panelPortal}
    </>
  )
})

TxSurfaceMenu.displayName = 'TxSurfaceMenu'
