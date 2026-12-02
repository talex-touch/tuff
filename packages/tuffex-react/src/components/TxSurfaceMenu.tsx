import type {
  SurfaceMenuMorphAlign,
  SurfaceMenuMorphSide,
  SurfaceSubmenuMorphSide,
} from '@talex-touch/tuffex-core'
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
import {
  computeSurfaceMenuMorphFrame,
  computeSurfaceSubmenuMorphFrame,
  hasDocument,
  hasWindow,
  stepSpring,
  SURFACE_MENU_CLOSE_SPRING,
  SURFACE_MENU_OPEN_SPRING,
  SURFACE_SUBMENU_CLOSE_SPRING,
  SURFACE_SUBMENU_OPEN_SPRING,
} from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../hooks/useControllableState'
import { allocateZIndex, useDismissableLayer } from '../hooks/useDismissableLayer'
import { cn } from '../utils/cn'
import { TxIcon } from './base-a/primitives'
import { useReducedMotion } from './pro-fx/shared/motion'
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
  /** Optional nested Level-2 submenu entries opened on hover, click, or ArrowRight. */
  children?: SurfaceMenuEntry[]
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
  /** Enables pointer-tracking radial glow on the trigger. @default true */
  glow?: boolean
  /** Custom glow halo color overriding `tone` on the trigger. */
  glowColor?: string
  /** Accessible name for the default icon-only trigger button. */
  ariaLabel?: string
  /** Optional accessible label applied to the `role="menu"` panel. */
  menuAriaLabel?: string

  /** Horizontal alignment relative to the trigger (`end` aligns right edges, `start` aligns left edges). @default 'end' */
  align?: SurfaceMenuAlign
  /** Explicit placement overriding `align`. */
  placement?: FloatingPlacement
  /** Optional vertical offset shifting the settled panel from the trigger edge in px (`0` morphs directly over the trigger). @default 0 */
  offset?: number
  /** Fixed panel width in px (`0` sizes to content bounded by `minWidth` / `maxWidth`). @default 0 */
  width?: number
  /** Minimum menu panel width in px. @default 196 */
  minWidth?: number
  /** Maximum menu panel width in px. @default 320 */
  maxWidth?: number
  /** Maximum menu panel height in px before scrolling. @default 360 */
  maxHeight?: number
  /** Optional animation override (pass `{ type: 'none' }` to disable spring morphing). */
  animation?: TxBaseAnchorAnimationOptions
  /** Panel surface material. @default 'refraction' */
  panelBackground?: SurfaceMenuPanelBackground
  /** Panel border style. @default 'solid' */
  panelVariant?: TxCardVariant
  /** Panel elevation shadow. @default 'soft' */
  panelShadow?: TxCardShadow
  /** Panel outer corner radius in px (inner items stay concentric). @default 20 */
  panelRadius?: number
  /** Panel inner padding in px (`panelRadius - panelPadding` drives concentric item corners). @default 6 */
  panelPadding?: number
  /** Extra card props forwarded to the settled panel card wrapper. */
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
const VIEWPORT_MARGIN = 8
const SUBMENU_GAP = 6
const SUBMENU_HOVER_OPEN_MS = 90
const SUBMENU_HOVER_CLOSE_MS = 180

type MorphPhase = 'closed' | 'open' | 'leaving'

interface MorphGeometry {
  triggerWidth: number
  triggerHeight: number
  triggerRadius: number
  panelWidth: number
  panelHeight: number
  anchorLocalX: number
  anchorLocalY: number
  side: SurfaceMenuMorphSide
}

interface SubmenuGeometry {
  panelWidth: number
  panelHeight: number
  side: SurfaceSubmenuMorphSide
  originYRatio: number
}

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

function itemKeyFor(entry: SurfaceMenuItem, index: number): string {
  return entry.id ?? `item-${index}`
}

function hasSubmenu(entry: SurfaceMenuItem): boolean {
  return Boolean(!entry.disabled && entry.children && entry.children.length > 0)
}

function readElementTheme(el: Element | null): 'dark' | 'light' | null {
  if (!el)
    return null
  const attr = el.getAttribute('data-theme')
  if (attr === 'dark' || attr === 'light')
    return attr
  if (el.classList.contains('dark'))
    return 'dark'
  if (el.classList.contains('light'))
    return 'light'
  return null
}

function resolveInheritedDark(el: HTMLElement | null): boolean {
  let cursor: Element | null = el
  while (cursor) {
    const theme = readElementTheme(cursor)
    if (theme)
      return theme === 'dark'
    cursor = cursor.parentElement
  }
  if (hasDocument()) {
    const htmlTheme = readElementTheme(document.documentElement)
    if (htmlTheme)
      return htmlTheme === 'dark'
    const bodyTheme = readElementTheme(document.body)
    if (bodyTheme)
      return bodyTheme === 'dark'
  }
  if (hasWindow() && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  return false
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
    offset = 0,
    width = 0,
    minWidth = 196,
    maxWidth = 320,
    maxHeight = 360,
    animation,
    panelBackground = 'refraction',
    panelVariant = 'solid',
    panelShadow = 'soft',
    panelRadius = 20,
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
  const safeUid = uid.replace(/[^\w-]/g, '-')
  const menuId = `tx-surface-menu-${safeUid}`
  const submenuId = `tx-surface-submenu-${safeUid}`
  const reducedMotion = useReducedMotion()
  const animationsDisabled = reducedMotion || animation?.type === 'none'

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
  const cardRef = useRef<HTMLDivElement | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const glyphRef = useRef<HTMLSpanElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const subCardRef = useRef<HTMLDivElement | null>(null)
  const subSurfaceRef = useRef<HTMLDivElement | null>(null)
  const subPanelRef = useRef<HTMLDivElement | null>(null)
  const zIndexRef = useRef<number>(allocateZIndex())
  const subZIndexRef = useRef<number>(allocateZIndex())
  const pendingOpenFocusRef = useRef<'first' | 'last' | null>(null)
  const pendingRootFocusRef = useRef<{ mode: 'first' | 'last', fromKeyboard: boolean } | null>(null)
  const pendingSubFocusRef = useRef<'first' | 'last' | null>(null)
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const subOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const subCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const subTriggerElRef = useRef<HTMLElement | null>(null)

  const morphGeoRef = useRef<MorphGeometry | null>(null)
  const springRef = useRef({ pos: 0, vel: 0, target: 0, closing: false, rafId: 0, lastTs: 0 })
  const subGeoRef = useRef<SubmenuGeometry | null>(null)
  const subSpringRef = useRef({ pos: 0, vel: 0, target: 0, closing: false, rafId: 0, lastTs: 0 })

  const resolvedPlacement: FloatingPlacement = useMemo(() => {
    if (placement)
      return placement
    if (align === 'start')
      return 'bottom-start'
    if (align === 'center')
      return 'bottom'
    return 'bottom-end'
  }, [placement, align])

  const resolvedAlignment = useMemo<SurfaceMenuMorphAlign>(() => {
    const part = resolvedPlacement.split('-')[1]
    if (part === 'start' || part === 'end')
      return part
    if (!placement)
      return align
    return 'center'
  }, [resolvedPlacement, placement, align])

  const prefersTopSide = resolvedPlacement.startsWith('top')

  const [morphPhase, setMorphPhase] = useState<MorphPhase>(() => (isOpen ? 'open' : 'closed'))
  const [isPositioned, setIsPositioned] = useState(false)
  const [isCardPressed, setIsCardPressed] = useState(false)
  const [resolvedSide, setResolvedSide] = useState<SurfaceMenuMorphSide>(() => (prefersTopSide ? 'top' : 'bottom'))
  const [inheritedDark, setInheritedDark] = useState(false)
  const [cardPosition, setCardPosition] = useState({ left: 0, top: 0 })
  const [highlight, setHighlight] = useState<HighlightState>(INITIAL_HIGHLIGHT)

  // Level-2 nested submenu state
  const [activeSubmenuKey, setActiveSubmenuKey] = useState<string | null>(null)
  const [activeSubmenuItems, setActiveSubmenuItems] = useState<SurfaceMenuEntry[]>([])
  const [activeSubmenuLabel, setActiveSubmenuLabel] = useState<string | undefined>(undefined)
  const [subMorphPhase, setSubMorphPhase] = useState<MorphPhase>('closed')
  const [isSubPositioned, setIsSubPositioned] = useState(false)
  const [subFocusSeq, setSubFocusSeq] = useState(0)
  const [subSide, setSubSide] = useState<SurfaceSubmenuMorphSide>('right')
  const [subPosition, setSubPosition] = useState({ left: 0, top: 0 })
  const [subHighlight, setSubHighlight] = useState<HighlightState>(INITIAL_HIGHLIGHT)

  const isMounted = morphPhase !== 'closed'
  const isSubMounted = subMorphPhase !== 'closed'

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }, [])

  const clearSubTimers = useCallback(() => {
    if (subOpenTimerRef.current !== null) {
      clearTimeout(subOpenTimerRef.current)
      subOpenTimerRef.current = null
    }
    if (subCloseTimerRef.current !== null) {
      clearTimeout(subCloseTimerRef.current)
      subCloseTimerRef.current = null
    }
  }, [])

  const stopSpring = useCallback(() => {
    const s = springRef.current
    if (s.rafId && hasWindow())
      window.cancelAnimationFrame(s.rafId)
    s.rafId = 0
    s.lastTs = 0
  }, [])

  const stopSubSpring = useCallback(() => {
    const s = subSpringRef.current
    if (s.rafId && hasWindow())
      window.cancelAnimationFrame(s.rafId)
    s.rafId = 0
    s.lastTs = 0
  }, [])

  const clearMorphDomStyles = useCallback(() => {
    const triggerEl = triggerWrapRef.current
    if (triggerEl) {
      triggerEl.style.opacity = ''
      triggerEl.style.pointerEvents = ''
    }
    const cardEl = cardRef.current
    if (cardEl) {
      cardEl.removeAttribute('data-morphing')
      cardEl.removeAttribute('data-landed')
      cardEl.style.removeProperty('--tx-sm-landed')
    }
    const surfaceEl = surfaceRef.current
    if (surfaceEl) {
      surfaceEl.style.width = ''
      surfaceEl.style.height = ''
      surfaceEl.style.transform = ''
      surfaceEl.style.borderRadius = ''
      surfaceEl.style.opacity = ''
    }
    const glyphEl = glyphRef.current
    if (glyphEl) {
      glyphEl.style.width = ''
      glyphEl.style.height = ''
      glyphEl.style.opacity = ''
      glyphEl.style.transform = ''
      glyphEl.style.filter = ''
    }
    const panelEl = panelRef.current
    if (panelEl) {
      panelEl.style.opacity = ''
      panelEl.style.transform = ''
      panelEl.style.filter = ''
      panelEl.style.clipPath = ''
    }
  }, [])

  const clearSubDomStyles = useCallback(() => {
    const cardEl = subCardRef.current
    if (cardEl) {
      cardEl.removeAttribute('data-morphing')
      cardEl.removeAttribute('data-landed')
      cardEl.style.removeProperty('--tx-sm-landed')
    }
    const surfaceEl = subSurfaceRef.current
    if (surfaceEl) {
      surfaceEl.style.width = ''
      surfaceEl.style.height = ''
      surfaceEl.style.transform = ''
      surfaceEl.style.borderRadius = ''
      surfaceEl.style.opacity = ''
    }
    const panelEl = subPanelRef.current
    if (panelEl) {
      panelEl.style.opacity = ''
      panelEl.style.transform = ''
      panelEl.style.filter = ''
      panelEl.style.clipPath = ''
    }
  }, [])

  const resolveTriggerAnchorEl = useCallback((): HTMLElement | null => {
    const wrap = triggerWrapRef.current
    if (!wrap)
      return null
    const frame = wrap.querySelector<HTMLElement>('.tx-surface-icon__frame')
    if (frame)
      return frame
    return (wrap.firstElementChild as HTMLElement | null) ?? wrap
  }, [])

  const measureAndPosition = useCallback((preserveSide = false): boolean => {
    const anchorEl = resolveTriggerAnchorEl()
    const cardEl = cardRef.current
    if (!anchorEl || !cardEl || !hasWindow())
      return false

    const triggerRect = anchorEl.getBoundingClientRect()
    const panelW = Math.max(cardEl.offsetWidth, triggerRect.width)
    const panelH = Math.max(cardEl.offsetHeight, triggerRect.height)
    if (triggerRect.width <= 0 || triggerRect.height <= 0 || panelW <= 0 || panelH <= 0)
      return false

    const vw = window.innerWidth || 1280
    const vh = window.innerHeight || 720
    const gap = Math.max(0, offset)

    let side: SurfaceMenuMorphSide
    if (preserveSide && morphGeoRef.current) {
      side = morphGeoRef.current.side
    }
    else if (prefersTopSide) {
      side = 'top'
    }
    else {
      const spaceBelow = vh - triggerRect.top - gap - VIEWPORT_MARGIN
      const spaceAbove = triggerRect.bottom - gap - VIEWPORT_MARGIN
      side = spaceBelow < panelH && spaceAbove > spaceBelow ? 'top' : 'bottom'
    }
    setResolvedSide(side)

    let rawLeft: number
    if (resolvedAlignment === 'start')
      rawLeft = triggerRect.left
    else if (resolvedAlignment === 'center')
      rawLeft = triggerRect.left + (triggerRect.width - panelW) / 2
    else
      rawLeft = triggerRect.right - panelW

    const cardLeft = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vw - panelW - VIEWPORT_MARGIN, rawLeft)))
    const rawTop = side === 'top' ? triggerRect.bottom - panelH - gap : triggerRect.top + gap
    const cardTop = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vh - panelH - VIEWPORT_MARGIN, rawTop)))

    setCardPosition({ left: cardLeft, top: cardTop })

    const surfaceNode = anchorEl.querySelector<HTMLElement>('.tx-surface-icon__surface') ?? anchorEl
    const rawRadius = window.getComputedStyle(surfaceNode).borderTopLeftRadius
    const cap = Math.min(triggerRect.width, triggerRect.height) / 2
    let triggerRadius = Math.min(cap, Math.round(Math.min(triggerRect.width, triggerRect.height) * 0.25))
    if (rawRadius.endsWith('%')) {
      const pct = Number.parseFloat(rawRadius)
      if (Number.isFinite(pct))
        triggerRadius = Math.min(cap, (pct / 100) * Math.min(triggerRect.width, triggerRect.height))
    }
    else {
      const px = Number.parseFloat(rawRadius)
      if (Number.isFinite(px) && px > 0)
        triggerRadius = Math.min(cap, px)
    }

    morphGeoRef.current = {
      triggerWidth: triggerRect.width,
      triggerHeight: triggerRect.height,
      triggerRadius,
      panelWidth: panelW,
      panelHeight: panelH,
      anchorLocalX: triggerRect.left - cardLeft,
      anchorLocalY: triggerRect.top - cardTop,
      side,
    }
    return true
  }, [resolveTriggerAnchorEl, offset, prefersTopSide, resolvedAlignment])

  const paintMorphFrame = useCallback((progress: number, closing: boolean) => {
    const geo = morphGeoRef.current
    const cardEl = cardRef.current
    const surfaceEl = surfaceRef.current
    const panelEl = panelRef.current
    const triggerEl = triggerWrapRef.current
    if (!geo || !cardEl || !surfaceEl || !panelEl)
      return

    const frame = computeSurfaceMenuMorphFrame({
      progress,
      closing,
      triggerWidth: geo.triggerWidth,
      triggerHeight: geo.triggerHeight,
      triggerRadius: geo.triggerRadius,
      panelWidth: geo.panelWidth,
      panelHeight: geo.panelHeight,
      panelRadius,
      anchorLocalX: geo.anchorLocalX,
      anchorLocalY: geo.anchorLocalY,
      align: resolvedAlignment,
      side: geo.side,
    })

    // Write DOM attributes directly — zero React re-renders during 60/120fps motion.
    cardEl.toggleAttribute('data-morphing', frame.morphing)
    if (frame.settled)
      cardEl.setAttribute('data-landed', 'true')
    else
      cardEl.removeAttribute('data-landed')
    cardEl.style.setProperty('--tx-sm-landed', String(frame.landed))

    if (frame.settled) {
      surfaceEl.style.width = ''
      surfaceEl.style.height = ''
      surfaceEl.style.transform = ''
      surfaceEl.style.borderRadius = ''
      surfaceEl.style.opacity = '1'
    }
    else {
      surfaceEl.style.width = `${frame.width}px`
      surfaceEl.style.height = `${frame.height}px`
      surfaceEl.style.transform = frame.surfaceTransform
      surfaceEl.style.borderRadius = frame.surfaceBorderRadius
      surfaceEl.style.opacity = String(frame.surfaceOpacity)
    }

    if (triggerEl) {
      triggerEl.style.opacity = frame.collapsed ? '' : String(frame.triggerOpacity)
      triggerEl.style.pointerEvents = frame.collapsed || closing ? '' : 'none'
    }

    const glyphEl = glyphRef.current
    if (glyphEl) {
      glyphEl.style.width = `${geo.triggerWidth}px`
      glyphEl.style.height = `${geo.triggerHeight}px`
      glyphEl.style.opacity = String(frame.glyphOpacity)
      glyphEl.style.transform = frame.glyphTransform
      glyphEl.style.filter = frame.glyphFilter
    }

    panelEl.style.opacity = frame.settled ? '' : String(frame.contentOpacity)
    panelEl.style.transform = frame.contentTransform
    panelEl.style.filter = frame.contentFilter
    panelEl.style.clipPath = frame.contentClipPath
  }, [panelRadius, resolvedAlignment])

  const finishCollapse = useCallback(() => {
    stopSpring()
    const s = springRef.current
    s.pos = 0
    s.vel = 0
    s.target = 0
    s.closing = false
    morphGeoRef.current = null
    setIsPositioned(false)
    setIsCardPressed(false)
    clearMorphDomStyles()
    setMorphPhase('closed')
  }, [stopSpring, clearMorphDomStyles])

  const runSpringTo = useCallback((target: number, closing: boolean) => {
    const s = springRef.current
    s.target = target
    s.closing = closing

    if (animationsDisabled || !hasWindow() || !morphGeoRef.current) {
      stopSpring()
      if (closing) {
        finishCollapse()
      }
      else {
        s.pos = 1
        s.vel = 0
        setIsPositioned(true)
        if (morphGeoRef.current) {
          paintMorphFrame(1, false)
        }
        else if (cardRef.current) {
          cardRef.current.setAttribute('data-landed', 'true')
          cardRef.current.style.setProperty('--tx-sm-landed', '1')
        }
      }
      return
    }

    paintMorphFrame(s.pos, closing)
    setIsPositioned(true)

    if (!s.rafId) {
      s.lastTs = 0
      const tick = (ts: number) => {
        s.rafId = 0
        const dt = s.lastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - s.lastTs) / 1000)) : 1 / 60
        s.lastTs = ts

        const spring = s.closing ? SURFACE_MENU_CLOSE_SPRING : SURFACE_MENU_OPEN_SPRING
        ;[s.pos, s.vel] = stepSpring(s.pos, s.vel, s.target, spring, dt)

        if (s.closing && (s.pos <= 0 || (s.pos <= 0.002 && Math.abs(s.vel) < 0.02))) {
          finishCollapse()
          return
        }

        if (!s.closing && Math.abs(s.target - s.pos) < 0.002 && Math.abs(s.vel) < 0.02) {
          s.pos = 1
          s.vel = 0
          paintMorphFrame(1, false)
          s.lastTs = 0
          return
        }

        paintMorphFrame(s.pos, s.closing)
        if (hasWindow())
          s.rafId = window.requestAnimationFrame(tick)
      }
      s.rafId = window.requestAnimationFrame(tick)
    }
  }, [animationsDisabled, stopSpring, finishCollapse, paintMorphFrame])

  // ---- Level-2 nested submenu engine ----
  const clearSubHighlight = useCallback(() => {
    setSubHighlight(prev => (prev.visible ? { ...prev, visible: false, animated: false } : prev))
  }, [])

  const moveSubHighlightToElement = useCallback((el: HTMLElement | null, destructive = false) => {
    if (!el) {
      clearSubHighlight()
      return
    }
    const height = el.offsetHeight
    if (height <= 0) {
      setSubHighlight({ y: 0, h: 0, destructive, visible: false, animated: false })
      return
    }
    setSubHighlight(prev => ({
      y: el.offsetTop,
      h: height,
      destructive,
      visible: true,
      animated: prev.visible && !reducedMotion,
    }))
  }, [clearSubHighlight, reducedMotion])

  const finishSubCollapse = useCallback(() => {
    stopSubSpring()
    const s = subSpringRef.current
    s.pos = 0
    s.vel = 0
    s.target = 0
    s.closing = false
    subGeoRef.current = null
    subTriggerElRef.current = null
    setIsSubPositioned(false)
    clearSubDomStyles()
    clearSubHighlight()
    setSubMorphPhase('closed')
    setActiveSubmenuKey(null)
    setActiveSubmenuItems([])
    setActiveSubmenuLabel(undefined)
  }, [stopSubSpring, clearSubDomStyles, clearSubHighlight])

  const measureAndPositionSubmenu = useCallback((): boolean => {
    const anchorRow = subTriggerElRef.current
    const parentCard = cardRef.current
    const cardEl = subCardRef.current
    if (!anchorRow || !parentCard || !cardEl || !hasWindow())
      return false

    const rowRect = anchorRow.getBoundingClientRect()
    const parentRect = parentCard.getBoundingClientRect()
    const panelW = cardEl.offsetWidth
    const panelH = cardEl.offsetHeight
    if (rowRect.width <= 0 || rowRect.height <= 0 || panelW <= 0 || panelH <= 0)
      return false

    const vw = window.innerWidth || 1280
    const vh = window.innerHeight || 720

    const rightCandidate = parentRect.right + SUBMENU_GAP
    const leftCandidate = parentRect.left - SUBMENU_GAP - panelW
    const fitsRight = rightCandidate + panelW + VIEWPORT_MARGIN <= vw
    const fitsLeft = leftCandidate >= VIEWPORT_MARGIN
    const side: SurfaceSubmenuMorphSide = fitsRight || !fitsLeft ? 'right' : 'left'
    setSubSide(side)

    const rawLeft = side === 'right' ? rightCandidate : leftCandidate
    const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vw - panelW - VIEWPORT_MARGIN, rawLeft)))
    const rawTop = rowRect.top - panelPadding
    const top = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vh - panelH - VIEWPORT_MARGIN, rawTop)))
    setSubPosition({ left, top })

    const originYRatio = Math.max(0, Math.min(1, (rowRect.top + rowRect.height / 2 - top) / panelH))

    subGeoRef.current = { panelWidth: panelW, panelHeight: panelH, side, originYRatio }
    return true
  }, [panelPadding])

  const paintSubMorphFrame = useCallback((progress: number, closing: boolean) => {
    const geo = subGeoRef.current
    const cardEl = subCardRef.current
    const surfaceEl = subSurfaceRef.current
    const panelEl = subPanelRef.current
    if (!geo || !cardEl || !surfaceEl || !panelEl)
      return

    const frame = computeSurfaceSubmenuMorphFrame({
      progress,
      closing,
      panelWidth: geo.panelWidth,
      panelHeight: geo.panelHeight,
      panelRadius,
      side: geo.side,
      originYRatio: geo.originYRatio,
    })

    cardEl.toggleAttribute('data-morphing', frame.morphing)
    if (frame.settled)
      cardEl.setAttribute('data-landed', 'true')
    else
      cardEl.removeAttribute('data-landed')
    cardEl.style.setProperty('--tx-sm-landed', String(frame.landed))

    if (frame.settled) {
      surfaceEl.style.width = ''
      surfaceEl.style.height = ''
      surfaceEl.style.transform = ''
      surfaceEl.style.borderRadius = ''
      surfaceEl.style.opacity = '1'
    }
    else {
      surfaceEl.style.width = `${frame.width}px`
      surfaceEl.style.height = `${frame.height}px`
      surfaceEl.style.transform = frame.surfaceTransform
      surfaceEl.style.borderRadius = frame.surfaceBorderRadius
      surfaceEl.style.opacity = String(frame.surfaceOpacity)
    }

    panelEl.style.opacity = frame.settled ? '' : String(frame.contentOpacity)
    panelEl.style.transform = frame.contentTransform
    panelEl.style.filter = frame.contentFilter
    panelEl.style.clipPath = frame.contentClipPath
  }, [panelRadius])

  const runSubSpringTo = useCallback((target: number, closing: boolean) => {
    const s = subSpringRef.current
    s.target = target
    s.closing = closing

    if (animationsDisabled || !hasWindow() || !subGeoRef.current) {
      stopSubSpring()
      if (closing) {
        finishSubCollapse()
      }
      else {
        s.pos = 1
        s.vel = 0
        setIsSubPositioned(true)
        if (subGeoRef.current) {
          paintSubMorphFrame(1, false)
        }
        else if (subCardRef.current) {
          subCardRef.current.setAttribute('data-landed', 'true')
          subCardRef.current.style.setProperty('--tx-sm-landed', '1')
        }
      }
      return
    }

    paintSubMorphFrame(s.pos, closing)
    setIsSubPositioned(true)

    if (!s.rafId) {
      s.lastTs = 0
      const tick = (ts: number) => {
        s.rafId = 0
        const dt = s.lastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - s.lastTs) / 1000)) : 1 / 60
        s.lastTs = ts

        const spring = s.closing ? SURFACE_SUBMENU_CLOSE_SPRING : SURFACE_SUBMENU_OPEN_SPRING
        ;[s.pos, s.vel] = stepSpring(s.pos, s.vel, s.target, spring, dt)

        if (s.closing && (s.pos <= 0 || (s.pos <= 0.002 && Math.abs(s.vel) < 0.02))) {
          finishSubCollapse()
          return
        }

        if (!s.closing && Math.abs(s.target - s.pos) < 0.002 && Math.abs(s.vel) < 0.02) {
          s.pos = 1
          s.vel = 0
          paintSubMorphFrame(1, false)
          s.lastTs = 0
          return
        }

        paintSubMorphFrame(s.pos, s.closing)
        if (hasWindow())
          s.rafId = window.requestAnimationFrame(tick)
      }
      s.rafId = window.requestAnimationFrame(tick)
    }
  }, [animationsDisabled, stopSubSpring, finishSubCollapse, paintSubMorphFrame])

  const openSubmenu = useCallback((
    entry: SurfaceMenuItem,
    key: string,
    rowEl: HTMLElement | null,
    focusMode: 'first' | 'last' | null = null,
  ) => {
    if (!hasSubmenu(entry))
      return
    clearSubTimers()

    const switching = activeSubmenuKey !== key
    const alreadyOpen = subMorphPhase === 'open' && !switching
    subTriggerElRef.current = rowEl
    subZIndexRef.current = Math.max(zIndexRef.current + 1, allocateZIndex())
    if (focusMode) {
      pendingSubFocusRef.current = focusMode
      setSubFocusSeq(seq => seq + 1)
    }
    else if (!alreadyOpen) {
      pendingSubFocusRef.current = null
    }

    if (alreadyOpen)
      return

    if (subMorphPhase === 'closed' || switching) {
      stopSubSpring()
      subSpringRef.current.pos = 0
      subSpringRef.current.vel = 0
      setIsSubPositioned(false)
      clearSubHighlight()
    }

    setActiveSubmenuKey(key)
    setActiveSubmenuItems(entry.children!)
    setActiveSubmenuLabel(entry.label)
    setSubMorphPhase('open')
  }, [activeSubmenuKey, subMorphPhase, clearSubTimers, stopSubSpring, clearSubHighlight])

  const closeSubmenu = useCallback((immediate = false) => {
    clearSubTimers()
    pendingSubFocusRef.current = null
    if (subMorphPhase === 'closed')
      return
    if (immediate || animationsDisabled || !subGeoRef.current) {
      finishSubCollapse()
      return
    }
    setSubMorphPhase('leaving')
    runSubSpringTo(0, true)
  }, [clearSubTimers, subMorphPhase, animationsDisabled, finishSubCollapse, runSubSpringTo])

  const scheduleSubmenuClose = useCallback(() => {
    if (subOpenTimerRef.current !== null) {
      clearTimeout(subOpenTimerRef.current)
      subOpenTimerRef.current = null
    }
    if (subMorphPhase !== 'open')
      return
    if (subCloseTimerRef.current !== null)
      clearTimeout(subCloseTimerRef.current)
    subCloseTimerRef.current = setTimeout(() => {
      subCloseTimerRef.current = null
      closeSubmenu()
    }, SUBMENU_HOVER_CLOSE_MS)
  }, [subMorphPhase, closeSubmenu])

  const getEnabledSubItems = useCallback((): HTMLElement[] => {
    const panel = subPanelRef.current
    if (!panel)
      return []
    return Array.from(panel.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(item =>
      item.closest('[role="menu"]') === panel
      && !(item as HTMLButtonElement).disabled
      && item.getAttribute('aria-disabled') !== 'true',
    )
  }, [])

  // Position & animate submenu once mounted in 'open' phase
  useLayoutEffect(() => {
    if (subMorphPhase !== 'open' || !activeSubmenuKey)
      return

    const measured = measureAndPositionSubmenu()
    if (!measured) {
      setIsSubPositioned(true)
      if (subCardRef.current) {
        subCardRef.current.setAttribute('data-landed', 'true')
        subCardRef.current.style.setProperty('--tx-sm-landed', '1')
      }
    }
    else {
      runSubSpringTo(1, false)
    }
  }, [subMorphPhase, activeSubmenuKey, measureAndPositionSubmenu, runSubSpringTo])

  // Apply deferred submenu focus only after isSubPositioned commits visibility: visible,
  // and also re-run when a new focus request targets an already-open submenu.
  useLayoutEffect(() => {
    if (subMorphPhase !== 'open' || !activeSubmenuKey || !isSubPositioned)
      return
    const mode = pendingSubFocusRef.current
    if (!mode)
      return
    pendingSubFocusRef.current = null
    const list = getEnabledSubItems()
    const target = mode === 'last' ? list[list.length - 1] : list[0]
    target?.focus({ preventScroll: true })
    if (target)
      moveSubHighlightToElement(target, target.dataset.destructive === 'true')
  }, [subMorphPhase, activeSubmenuKey, isSubPositioned, subFocusSeq, getEnabledSubItems, moveSubHighlightToElement])

  const updatePosition = useCallback(async () => {
    if (!isMounted)
      return
    if (measureAndPosition(true))
      paintMorphFrame(springRef.current.pos, springRef.current.closing)
    if (isSubMounted && measureAndPositionSubmenu())
      paintSubMorphFrame(subSpringRef.current.pos, subSpringRef.current.closing)
  }, [isMounted, isSubMounted, measureAndPosition, paintMorphFrame, measureAndPositionSubmenu, paintSubMorphFrame])

  useEffect(() => {
    return () => {
      clearHoverTimer()
      clearSubTimers()
      stopSpring()
      stopSubSpring()
      clearMorphDomStyles()
      clearSubDomStyles()
    }
  }, [clearHoverTimer, clearSubTimers, stopSpring, stopSubSpring, clearMorphDomStyles, clearSubDomStyles])

  useEffect(() => {
    if (!isMounted || !hasWindow())
      return
    let syncRaf = 0
    const onViewportChange = () => {
      if (syncRaf)
        return
      syncRaf = window.requestAnimationFrame(() => {
        syncRaf = 0
        if (measureAndPosition(true))
          paintMorphFrame(springRef.current.pos, springRef.current.closing)
        if (isSubMounted && measureAndPositionSubmenu())
          paintSubMorphFrame(subSpringRef.current.pos, subSpringRef.current.closing)
      })
    }
    window.addEventListener('scroll', onViewportChange, { capture: true, passive: true })
    window.addEventListener('resize', onViewportChange, { passive: true })
    return () => {
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
      if (syncRaf)
        window.cancelAnimationFrame(syncRaf)
    }
  }, [isMounted, isSubMounted, measureAndPosition, paintMorphFrame, measureAndPositionSubmenu, paintSubMorphFrame])

  const focusTrigger = useCallback(() => {
    const wrap = triggerWrapRef.current
    if (!wrap)
      return
    const focusable = wrap.querySelector<HTMLElement>(FOCUSABLE_TRIGGER_SELECTOR)
    focusable?.focus({ preventScroll: true })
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
    updatePosition,
  }), [openMenu, closeMenu, toggleMenu, updatePosition])

  useDismissableLayer({
    open: isOpen,
    onDismiss: (reason) => {
      if (reason === 'escape') {
        if (
          subMorphPhase === 'open'
          && hasDocument()
          && subPanelRef.current
          && document.activeElement
          && subPanelRef.current.contains(document.activeElement)
        ) {
          const backTarget = subTriggerElRef.current
          closeSubmenu()
          backTarget?.focus({ preventScroll: true })
          return
        }
        closeAndFocusTrigger()
      }
      else {
        closeMenu()
      }
    },
    closeOnEscape: closeOnEsc,
    closeOnOutsideClick: trigger === 'hover' ? false : closeOnClickOutside,
    containerRefs: [triggerWrapRef, cardRef, subCardRef],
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

  // Drive mount/unmount morph stage from `isOpen` without re-running on submenu phase transitions.
  const prevOpenRef = useRef(isOpen)
  const closeSubmenuRef = useRef(closeSubmenu)
  closeSubmenuRef.current = closeSubmenu
  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = isOpen

    if (isOpen) {
      if (!wasOpen || morphPhase !== 'open') {
        zIndexRef.current = allocateZIndex()
        setInheritedDark(resolveInheritedDark(triggerWrapRef.current))
        setResolvedSide(prefersTopSide ? 'top' : 'bottom')
        if (morphPhase === 'closed') {
          springRef.current.pos = 0
          springRef.current.vel = 0
          setIsPositioned(false)
          setMorphPhase('open')
        }
        else if (morphPhase === 'leaving') {
          setMorphPhase('open')
        }
      }
    }
    else if (wasOpen || morphPhase === 'open') {
      pendingOpenFocusRef.current = null
      clearHighlight()
      setIsCardPressed(false)
      closeSubmenuRef.current(false)
      if (!morphGeoRef.current || animationsDisabled) {
        finishCollapse()
      }
      else {
        setMorphPhase('leaving')
        runSpringTo(0, true)
      }
    }
  }, [isOpen, morphPhase, prefersTopSide, animationsDisabled, clearHighlight, finishCollapse, runSpringTo])

  // Once the card portal is mounted in 'open' phase, measure & run spring open.
  useLayoutEffect(() => {
    if (morphPhase !== 'open' || !isOpen)
      return

    const measured = measureAndPosition(false)
    if (!measured) {
      setResolvedSide(prefersTopSide ? 'top' : 'bottom')
      setIsPositioned(true)
      if (cardRef.current) {
        cardRef.current.setAttribute('data-landed', 'true')
        cardRef.current.style.setProperty('--tx-sm-landed', '1')
      }
    }
    else {
      runSpringTo(1, false)
    }

    const focusRequest = pendingOpenFocusRef.current
    const fromKeyboard = focusRequest === 'first' || focusRequest === 'last'
    const mode = focusRequest ?? (initialFocus === 'none' ? 'none' : 'first')
    pendingOpenFocusRef.current = null
    pendingRootFocusRef.current = mode !== 'none' ? { mode, fromKeyboard } : null
  }, [morphPhase, isOpen, measureAndPosition, prefersTopSide, runSpringTo, initialFocus])

  // Apply deferred root focus only after isPositioned commits visibility: visible.
  useLayoutEffect(() => {
    if (morphPhase !== 'open' || !isOpen) {
      pendingRootFocusRef.current = null
      return
    }
    if (!isPositioned)
      return
    const request = pendingRootFocusRef.current
    if (!request)
      return
    pendingRootFocusRef.current = null
    const list = getEnabledItems()
    const target = request.mode === 'last' ? list[list.length - 1] : list[0]
    target?.focus({ preventScroll: true })
    if (request.fromKeyboard && target)
      moveHighlightToElement(target, target.dataset.destructive === 'true')
  }, [morphPhase, isOpen, isPositioned, getEnabledItems, moveHighlightToElement])

  const panelOrigin = useMemo(() => {
    const cross = resolvedAlignment === 'start'
      ? '0%'
      : resolvedAlignment === 'end'
        ? '100%'
        : '50%'
    return resolvedSide === 'top' ? `${cross} 100%` : `${cross} 0%`
  }, [resolvedAlignment, resolvedSide])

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

    if (event.key === 'ArrowDown')
      nextTarget = enabled[(currentIndex + 1 + enabled.length) % enabled.length]
    else if (event.key === 'ArrowUp')
      nextTarget = enabled[currentIndex <= 0 ? enabled.length - 1 : currentIndex - 1]
    else if (event.key === 'Home')
      nextTarget = enabled[0]
    else if (event.key === 'End')
      nextTarget = enabled[enabled.length - 1]

    if (nextTarget) {
      event.preventDefault()
      nextTarget.focus()
      moveHighlightToElement(nextTarget, nextTarget.dataset.destructive === 'true')
    }
  }

  const handleSubPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const eventTarget = event.target instanceof HTMLElement ? event.target : null
    if (eventTarget?.closest('[role="menu"]') !== subPanelRef.current)
      return

    if (
      event.key === 'ArrowLeft'
      || (event.key === 'ArrowRight' && subSide === 'left')
      || (event.key === 'Escape' && closeOnEsc)
    ) {
      event.preventDefault()
      event.stopPropagation()
      const backTarget = subTriggerElRef.current
      closeSubmenu()
      backTarget?.focus({ preventScroll: true })
      return
    }

    if (event.key === 'Tab') {
      closeMenu()
      return
    }

    const enabled = getEnabledSubItems()
    if (!enabled.length)
      return

    const currentItem = eventTarget?.closest<HTMLElement>(MENU_ITEM_SELECTOR) ?? null
    const currentIndex = currentItem ? enabled.indexOf(currentItem) : -1
    let nextTarget: HTMLElement | undefined

    if (event.key === 'ArrowDown')
      nextTarget = enabled[(currentIndex + 1 + enabled.length) % enabled.length]
    else if (event.key === 'ArrowUp')
      nextTarget = enabled[currentIndex <= 0 ? enabled.length - 1 : currentIndex - 1]
    else if (event.key === 'Home')
      nextTarget = enabled[0]
    else if (event.key === 'End')
      nextTarget = enabled[enabled.length - 1]

    if (nextTarget) {
      event.preventDefault()
      nextTarget.focus()
      moveSubHighlightToElement(nextTarget, nextTarget.dataset.destructive === 'true')
    }
  }

  const handleItemSelect = (item: SurfaceMenuItem, index?: number, rowEl?: HTMLElement | null, allowSubmenu = true) => {
    if (item.disabled)
      return
    if (allowSubmenu && hasSubmenu(item)) {
      openSubmenu(item, itemKeyFor(item, index ?? 0), rowEl ?? null, 'first')
      return
    }

    const focusWasInMenu = Boolean(
      hasDocument()
      && document.activeElement
      && (panelRef.current?.contains(document.activeElement) || subPanelRef.current?.contains(document.activeElement)),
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
          || subPanelRef.current?.contains(document.activeElement)
          || document.activeElement === document.body)
      ) {
        focusTrigger()
      }
    }
  }

  const handleItemKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, item: SurfaceMenuItem, index: number) => {
    if (event.repeat || item.disabled)
      return
    if (hasSubmenu(item) && (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      event.stopPropagation()
      openSubmenu(item, itemKeyFor(item, index), event.currentTarget, 'first')
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      handleItemSelect(item, index, event.currentTarget)
    }
  }

  const handleSubItemKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, item: SurfaceMenuItem) => {
    if (event.repeat || item.disabled)
      return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      handleItemSelect(item, undefined, null, false)
    }
  }

  const handleItemPointerEnter = (event: ReactMouseEvent<HTMLButtonElement>, item: SurfaceMenuItem, index: number) => {
    if (item.disabled)
      return
    const target = event.currentTarget
    moveHighlightToElement(target, Boolean(item.destructive))

    if (subCloseTimerRef.current !== null) {
      clearTimeout(subCloseTimerRef.current)
      subCloseTimerRef.current = null
    }
    if (subOpenTimerRef.current !== null) {
      clearTimeout(subOpenTimerRef.current)
      subOpenTimerRef.current = null
    }

    const key = itemKeyFor(item, index)
    if (hasSubmenu(item)) {
      if (subMorphPhase === 'open' && activeSubmenuKey === key)
        return
      const delay = subMorphPhase === 'open' ? 0 : SUBMENU_HOVER_OPEN_MS
      if (delay === 0) {
        openSubmenu(item, key, target, null)
      }
      else {
        subOpenTimerRef.current = setTimeout(() => {
          subOpenTimerRef.current = null
          openSubmenu(item, key, target, null)
        }, delay)
      }
    }
    else if (subMorphPhase === 'open') {
      scheduleSubmenuClose()
    }
  }

  const handleSubItemPointerEnter = (event: ReactMouseEvent<HTMLButtonElement>, item: SurfaceMenuItem) => {
    if (item.disabled)
      return
    moveSubHighlightToElement(event.currentTarget, Boolean(item.destructive))
  }

  const triggerBoxPx = typeof size === 'number' && Number.isFinite(size)
    ? Math.max(20, Math.round(size))
    : (PRESET_PX[size as SurfaceIconPresetSize] ?? PRESET_PX.sm)

  const triggerIconPx = typeof iconSize === 'number' && iconSize > 0
    ? iconSize
    : Math.max(14, Math.min(64, Math.round(triggerBoxPx * 0.5)))

  const hasCustomTrigger = Boolean(renderTrigger) || (triggerSlot !== undefined && triggerSlot !== null)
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
    '--tx-sm-origin': panelOrigin,
  } as CSSProperties

  const highlightStyle = {
    '--_sm-hl-y': `${highlight.y}px`,
    '--_sm-hl-h': `${highlight.h}px`,
  } as CSSProperties

  const subHighlightStyle = {
    '--_sm-hl-y': `${subHighlight.y}px`,
    '--_sm-hl-h': `${subHighlight.h}px`,
  } as CSSProperties

  const cardStyle = {
    'left': `${cardPosition.left}px`,
    'top': `${cardPosition.top}px`,
    'zIndex': zIndexRef.current,
    'width': width > 0 ? `${width}px` : undefined,
    'minWidth': width <= 0 && minWidth > 0 ? `${minWidth}px` : undefined,
    'maxWidth': width <= 0 && maxWidth > 0 ? `${maxWidth}px` : undefined,
    'visibility': isPositioned ? 'visible' : 'hidden',
    '--tx-sm-panel-radius': `${Math.max(0, panelRadius)}px`,
    '--tx-sm-panel-padding': `${Math.max(0, panelPadding)}px`,
    '--tx-sm-origin': panelOrigin,
    '--tx-sm-max-height': maxHeight > 0 ? `${maxHeight}px` : 'none',
  } as CSSProperties

  const subCardStyle = {
    'left': `${subPosition.left}px`,
    'top': `${subPosition.top}px`,
    'zIndex': subZIndexRef.current,
    'minWidth': `${Math.max(176, Math.min(minWidth, 210))}px`,
    'maxWidth': `${maxWidth}px`,
    'visibility': isSubPositioned ? 'visible' : 'hidden',
    '--tx-sm-panel-radius': `${Math.max(0, panelRadius)}px`,
    '--tx-sm-panel-padding': `${Math.max(0, panelPadding)}px`,
    '--tx-sm-max-height': maxHeight > 0 ? `${maxHeight}px` : 'none',
  } as CSSProperties

  const renderedCustomBody = typeof children === 'function'
    ? children({ close: closeMenu, side: resolvedSide })
    : children

  const panelPortal = isMounted && hasDocument()
    ? createPortal(
        <>
          <div
            ref={cardRef}
            className={cn(
              'tx-surface-menu__card',
              `is-bg-${panelBackground}`,
              `is-variant-${panelVariant}`,
              `is-shadow-${panelShadow}`,
              {
                'is-open': isOpen,
                'is-leaving': morphPhase === 'leaving',
                'is-pressed': isCardPressed,
                'is-dark': inheritedDark,
              },
              panelCard?.className,
            )}
            data-theme={inheritedDark ? 'dark' : 'light'}
            data-phase={morphPhase}
            data-side={resolvedSide}
            data-align={resolvedAlignment}
            style={cardStyle}
            onMouseEnter={() => {
              if (trigger === 'hover')
                clearHoverTimer()
            }}
            onMouseLeave={() => {
              if (trigger === 'hover') {
                clearHoverTimer()
                hoverCloseTimerRef.current = setTimeout(() => closeMenu(), 95)
              }
              scheduleSubmenuClose()
            }}
            onPointerDown={(event) => {
              if (event.button === 0)
                setIsCardPressed(true)
            }}
            onPointerUp={() => setIsCardPressed(false)}
            onPointerCancel={() => setIsCardPressed(false)}
          >
            <div
              ref={surfaceRef}
              className={cn('tx-surface-menu__surface', `tx-surface-menu__surface--${panelBackground}`)}
              aria-hidden="true"
            >
              {panelBackground === 'refraction' && (
                <span className="tx-surface-menu__refraction-rim" aria-hidden="true" />
              )}
              <span className="tx-surface-menu__surface-rim" aria-hidden="true" />
            </div>

            {!hasCustomTrigger && (
              <span ref={glyphRef} className="tx-surface-menu__morph-glyph" aria-hidden="true">
                {useDefaultEllipsis
                  ? defaultEllipsisNode
                  : hasCustomTriggerIcon
                    ? triggerIcon
                    : (
                        <TxIcon
                          icon={icon}
                          name={name}
                          size={triggerIconPx}
                          colorful={colorful}
                        />
                      )}
              </span>
            )}

            <div
              id={menuId}
              ref={panelRef}
              className={cn('tx-surface-menu__panel', { 'is-open': isOpen })}
              style={panelBaseStyle}
              role="menu"
              aria-label={menuAriaLabel}
              aria-hidden={morphPhase === 'leaving' ? 'true' : undefined}
              data-side={resolvedSide}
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
                      const itemKey = itemKeyFor(entry, index)
                      const isSubTrigger = hasSubmenu(entry)
                      const isSubOpen = isSubTrigger && subMorphPhase === 'open' && activeSubmenuKey === itemKey
                      return (
                        <button
                          key={itemKey}
                          type="button"
                          role="menuitem"
                          className={cn('tx-surface-menu__item', {
                            'is-destructive': Boolean(entry.destructive),
                            'is-disabled': Boolean(entry.disabled),
                            'is-submenu-trigger': isSubTrigger,
                            'is-submenu-open': isSubOpen,
                          })}
                          data-destructive={entry.destructive ? 'true' : undefined}
                          disabled={Boolean(entry.disabled)}
                          aria-disabled={entry.disabled ? 'true' : undefined}
                          aria-haspopup={isSubTrigger ? 'menu' : undefined}
                          aria-expanded={isSubTrigger ? (isSubOpen ? 'true' : 'false') : undefined}
                          aria-controls={isSubOpen ? submenuId : undefined}
                          tabIndex={entry.disabled ? -1 : 0}
                          onPointerEnter={event => handleItemPointerEnter(event, entry, index)}
                          onClick={event => handleItemSelect(entry, index, event.currentTarget)}
                          onKeyDown={event => handleItemKeyDown(event, entry, index)}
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
                                  {entry.shortcut && !isSubTrigger && (
                                    <span className="tx-surface-menu__item-shortcut" aria-hidden="true">
                                      {entry.shortcut}
                                    </span>
                                  )}
                                  {isSubTrigger && (
                                    <svg
                                      className="tx-surface-menu__item-chevron"
                                      width="12"
                                      height="12"
                                      viewBox="0 0 16 16"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      aria-hidden="true"
                                    >
                                      <path d="M6 3.5L10.5 8L6 12.5" />
                                    </svg>
                                  )}
                                </>
                              )}
                        </button>
                      )
                    })}
              </div>
            </div>
          </div>

          {isSubMounted && (
            <div
              ref={subCardRef}
              className={cn(
                'tx-surface-menu__card tx-surface-menu__card--sub',
                `is-bg-${panelBackground}`,
                `is-variant-${panelVariant}`,
                `is-shadow-${panelShadow}`,
                {
                  'is-open': subMorphPhase === 'open',
                  'is-leaving': subMorphPhase === 'leaving',
                  'is-dark': inheritedDark,
                },
              )}
              data-theme={inheritedDark ? 'dark' : 'light'}
              data-phase={subMorphPhase}
              data-sub-side={subSide}
              style={subCardStyle}
              onMouseEnter={() => {
                if (trigger === 'hover')
                  clearHoverTimer()
                if (subCloseTimerRef.current !== null) {
                  clearTimeout(subCloseTimerRef.current)
                  subCloseTimerRef.current = null
                }
              }}
              onMouseLeave={() => {
                if (trigger === 'hover') {
                  clearHoverTimer()
                  hoverCloseTimerRef.current = setTimeout(() => closeMenu(), 95)
                }
                scheduleSubmenuClose()
              }}
            >
              <div
                ref={subSurfaceRef}
                className={cn('tx-surface-menu__surface', `tx-surface-menu__surface--${panelBackground}`)}
                aria-hidden="true"
              >
                {panelBackground === 'refraction' && (
                  <span className="tx-surface-menu__refraction-rim" aria-hidden="true" />
                )}
                <span className="tx-surface-menu__surface-rim" aria-hidden="true" />
              </div>

              <div
                id={submenuId}
                ref={subPanelRef}
                className="tx-surface-menu__panel tx-surface-menu__panel--sub"
                role="menu"
                aria-label={activeSubmenuLabel}
                aria-hidden={subMorphPhase === 'leaving' ? 'true' : undefined}
                onKeyDown={handleSubPanelKeyDown}
              >
                <div
                  className={cn('tx-surface-menu__list', { 'has-floating-highlight': subHighlight.visible })}
                  onPointerLeave={clearSubHighlight}
                >
                  <span
                    className={cn('tx-surface-menu__highlight', {
                      'is-visible': subHighlight.visible,
                      'is-animated': subHighlight.animated,
                      'is-destructive': subHighlight.destructive,
                    })}
                    style={subHighlightStyle}
                    aria-hidden="true"
                  />

                  {activeSubmenuItems.map((entry, index) => {
                    if (entry === 'separator') {
                      return (
                        <div
                          key={`sub-sep-${index}`}
                          className="tx-surface-menu__separator"
                          role="separator"
                        />
                      )
                    }
                    const itemKey = itemKeyFor(entry, index)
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
                        onPointerEnter={event => handleSubItemPointerEnter(event, entry)}
                        onClick={() => handleItemSelect(entry, undefined, null, false)}
                        onKeyDown={event => handleSubItemKeyDown(event, entry)}
                      >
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
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </>,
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
            hoverCloseTimerRef.current = setTimeout(() => closeMenu(), 95)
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
