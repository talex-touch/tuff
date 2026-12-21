<script setup lang="ts">
import type {
  SurfaceMenuMorphAlign,
  SurfaceMenuMorphSide,
  SurfaceSubmenuMorphSide,
} from '@talex-touch/tuffex-core'
import type { PopoverPlacement } from '../../popover/src/types'
import type { SurfaceIconPresetSize } from '../../surface-icon/src/types'
import type { SurfaceMenuEmits, SurfaceMenuEntry, SurfaceMenuItem, SurfaceMenuProps } from './types'
import type { MorphGeometry, SubmenuGeometry } from './use-surface-menu-morph'
import {
  SURFACE_MENU_CLOSE_SPRING,
  SURFACE_MENU_OPEN_SPRING,
  SURFACE_SUBMENU_CLOSE_SPRING,
  SURFACE_SUBMENU_OPEN_SPRING,
} from '@talex-touch/tuffex-core'
import { computed, nextTick, onBeforeUnmount, ref, useId, useSlots, watch } from 'vue'
import { hasDocument, hasWindow } from '../../../../utils/env'
import { createRovingFocus } from '../../../../utils/roving-focus'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import { useZIndexAllocator } from '../../../../utils/z-index-manager'
import TxIcon from '../../icon/src/TxIcon.vue'
import TxSurfaceIcon from '../../surface-icon/src/TxSurfaceIcon.vue'
import {
  clearRootMorphDom,
  clearSubmenuMorphDom,
  createMorphSpringDriver,
  measureRootMorphGeometry,
  measureSubmenuGeometry,
  paintRootMorphFrame,
  paintSubmenuMorphFrame,
  resolveInheritedDark,
} from './use-surface-menu-morph'

defineOptions({
  name: 'TxSurfaceMenu',
})

const props = withDefaults(defineProps<SurfaceMenuProps>(), {
  modelValue: undefined,
  items: () => [],
  disabled: false,
  closeOnSelect: true,
  trigger: 'click',
  initialFocus: 'first-item',

  icon: null,
  name: '',
  iconSize: undefined,
  colorful: false,
  surface: 'refraction',
  surfaceMode: 'refraction',
  touch: true,
  touchProps: undefined,
  flowLight: false,
  surfaceProps: undefined,
  size: 'sm',
  radius: undefined,
  tone: 'neutral',
  badge: undefined,
  badgeDot: false,
  badgeVariant: 'default',
  badgeColor: undefined,
  badgePlacement: 'top-right',
  badgeOffset: 0,
  label: '',
  labelPlacement: 'bottom',
  glow: true,
  glowColor: undefined,
  ariaLabel: undefined,
  menuAriaLabel: undefined,

  align: 'end',
  placement: undefined,
  offset: 0,
  width: 0,
  minWidth: 196,
  maxWidth: 320,
  maxHeight: 360,
  animation: undefined,
  panelBackground: 'refraction',
  panelVariant: 'solid',
  panelShadow: 'soft',
  panelRadius: 20,
  panelPadding: 6,
  panelCard: undefined,
  referenceClass: undefined,
  closeOnClickOutside: true,
  closeOnEsc: true,
})

const emit = defineEmits<SurfaceMenuEmits>()
const slots = useSlots()
const reducedMotion = useReducedMotion()
const zIndexAllocator = useZIndexAllocator()

const uid = useId()
const menuId = `tx-surface-menu-${uid}`
const submenuId = `tx-surface-submenu-${uid}`

const PRESET_PX: Record<SurfaceIconPresetSize, number> = { sm: 36, md: 48, lg: 60 }
const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
const FOCUSABLE_TRIGGER_SELECTOR = 'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'
const SUBMENU_HOVER_OPEN_MS = 90
const SUBMENU_HOVER_CLOSE_MS = 180

type MorphPhase = 'closed' | 'open' | 'leaving'

interface HighlightState {
  y: number
  h: number
  destructive: boolean
  visible: boolean
  animated: boolean
}

const EMPTY_HL: HighlightState = { y: 0, h: 0, destructive: false, visible: false, animated: false }

const rootRef = ref<HTMLElement | null>(null)
const triggerWrapRef = ref<HTMLElement | null>(null)
const cardRef = ref<HTMLElement | null>(null)
const surfaceRef = ref<HTMLElement | null>(null)
const glyphRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)

const subCardRef = ref<HTMLElement | null>(null)
const subSurfaceRef = ref<HTMLElement | null>(null)
const subPanelRef = ref<HTMLElement | null>(null)

const internalOpen = ref(false)
const morphPhase = ref<MorphPhase>('closed')
const isPositioned = ref(false)
const isCardPressed = ref(false)
const resolvedSide = ref<SurfaceMenuMorphSide>(props.placement?.startsWith('top') ? 'top' : 'bottom')
const inheritedDark = ref(false)
const zIndex = ref(zIndexAllocator.get())
const cardPosition = ref({ left: 0, top: 0 })

const activeSubmenuKey = ref<string | null>(null)
const activeSubmenuItems = ref<SurfaceMenuEntry[]>([])
const activeSubmenuLabel = ref<string | undefined>(undefined)
const subMorphPhase = ref<MorphPhase>('closed')
const isSubPositioned = ref(false)
const subSide = ref<SurfaceSubmenuMorphSide>('right')
const subPosition = ref({ left: 0, top: 0 })
const subZIndex = ref(zIndexAllocator.get())

const highlight = ref<HighlightState>({ ...EMPTY_HL })
const subHighlight = ref<HighlightState>({ ...EMPTY_HL })

let morphGeo: MorphGeometry | null = null
let subTriggerEl: HTMLElement | null = null
let subGeo: SubmenuGeometry | null = null
let subOpenTimer: ReturnType<typeof setTimeout> | null = null
let subCloseTimer: ReturnType<typeof setTimeout> | null = null
let pendingSubFocus: 'first' | 'last' | null = null
let pendingOpenFocus: 'first' | 'last' | null = null
let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null
let positionRafId = 0
let listenersAttached = false

const isOpen = computed({
  get: () => (typeof props.modelValue === 'boolean' ? props.modelValue : internalOpen.value),
  set: (value: boolean) => {
    if (props.disabled && value)
      return
    const current = typeof props.modelValue === 'boolean' ? props.modelValue : internalOpen.value
    if (current === value)
      return
    internalOpen.value = value
    emit('update:modelValue', value)
    if (value)
      emit('open')
    else
      emit('close')
  },
})

const isMounted = computed(() => morphPhase.value !== 'closed')
const isSubMounted = computed(() => subMorphPhase.value !== 'closed')

const resolvedPlacement = computed<PopoverPlacement>(() => {
  if (props.placement)
    return props.placement
  if (props.align === 'start')
    return 'bottom-start'
  if (props.align === 'center')
    return 'bottom'
  return 'bottom-end'
})

const resolvedAlignment = computed<SurfaceMenuMorphAlign>(() => {
  const part = resolvedPlacement.value.split('-')[1]
  if (part === 'start' || part === 'end')
    return part
  return !props.placement ? props.align : 'center'
})

const prefersTopSide = computed(() => resolvedPlacement.value.startsWith('top'))
const animationsDisabled = computed(() => reducedMotion.value || props.animation?.type === 'none')
const hasCustomTrigger = computed(() => Boolean(slots.trigger))
const hasCustomBody = computed(() => Boolean(slots.default))
const useDefaultEllipsis = computed(() => !props.icon && !props.name?.trim() && !slots['trigger-icon'])

const triggerBoxPx = computed(() =>
  typeof props.size === 'number' && Number.isFinite(props.size)
    ? Math.max(20, Math.round(props.size))
    : (PRESET_PX[props.size as SurfaceIconPresetSize] ?? PRESET_PX.sm),
)

const triggerIconPx = computed(() =>
  typeof props.iconSize === 'number' && props.iconSize > 0
    ? props.iconSize
    : Math.max(14, Math.min(64, Math.round(triggerBoxPx.value * 0.5))),
)

const resolvedTriggerAriaLabel = computed(() => props.ariaLabel || (props.label ? undefined : 'Open menu'))

const panelOrigin = computed(() => {
  const cross = resolvedAlignment.value === 'start' ? '0%' : resolvedAlignment.value === 'end' ? '100%' : '50%'
  return resolvedSide.value === 'top' ? `${cross} 100%` : `${cross} 0%`
})

const cardStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    'left': `${cardPosition.value.left}px`,
    'top': `${cardPosition.value.top}px`,
    'zIndex': String(zIndex.value),
    '--tx-sm-panel-radius': `${Math.max(0, props.panelRadius)}px`,
    '--tx-sm-panel-padding': `${Math.max(0, props.panelPadding)}px`,
    '--tx-sm-origin': panelOrigin.value,
    'visibility': isPositioned.value ? 'visible' : 'hidden',
  }
  if (props.width > 0) {
    style.width = `${props.width}px`
  }
  else {
    if (props.minWidth > 0)
      style.minWidth = `${props.minWidth}px`
    if (props.maxWidth > 0)
      style.maxWidth = `${props.maxWidth}px`
  }
  if (props.maxHeight > 0)
    style['--tx-sm-max-height'] = `${props.maxHeight}px`
  return style
})

const subCardStyle = computed<Record<string, string>>(() => ({
  'left': `${subPosition.value.left}px`,
  'top': `${subPosition.value.top}px`,
  'zIndex': String(subZIndex.value),
  'minWidth': `${Math.max(176, Math.min(props.minWidth, 210))}px`,
  'maxWidth': `${props.maxWidth}px`,
  '--tx-sm-panel-radius': `${Math.max(0, props.panelRadius)}px`,
  '--tx-sm-panel-padding': `${Math.max(0, props.panelPadding)}px`,
  '--tx-sm-max-height': props.maxHeight > 0 ? `${props.maxHeight}px` : 'none',
  'visibility': isSubPositioned.value ? 'visible' : 'hidden',
}))

const highlightStyle = computed(() => ({ '--_sm-hl-y': `${highlight.value.y}px`, '--_sm-hl-h': `${highlight.value.h}px` }))
const subHighlightStyle = computed(() => ({ '--_sm-hl-y': `${subHighlight.value.y}px`, '--_sm-hl-h': `${subHighlight.value.h}px` }))

function collectMenuItems(panel: HTMLElement | null) {
  return Array.from(panel?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? [])
    .filter(item => item.closest('[role="menu"]') === panel && !(item as HTMLButtonElement).disabled)
}

const roving = createRovingFocus(() => collectMenuItems(panelRef.value), { skipDisabled: true, editableKeepsHomeEnd: true })
const subRoving = createRovingFocus(() => collectMenuItems(subPanelRef.value), { skipDisabled: true, editableKeepsHomeEnd: true })

const itemKeyFor = (entry: SurfaceMenuItem, index: number) => entry.id ?? `item-${index}`
const hasSubmenu = (entry: SurfaceMenuItem) => Boolean(!entry.disabled && entry.children && entry.children.length > 0)

function rootDomRefs() {
  return {
    card: cardRef.value,
    surface: surfaceRef.value,
    panel: panelRef.value,
    trigger: triggerWrapRef.value,
    glyph: glyphRef.value,
  }
}

function subDomRefs() {
  return {
    card: subCardRef.value,
    surface: subSurfaceRef.value,
    panel: subPanelRef.value,
  }
}

const rootSpring = createMorphSpringDriver({
  openSpring: SURFACE_MENU_OPEN_SPRING,
  closeSpring: SURFACE_MENU_CLOSE_SPRING,
  paint: (progress, closing) => {
    if (morphGeo) {
      paintRootMorphFrame(morphGeo, rootDomRefs(), {
        progress,
        closing,
        panelRadius: props.panelRadius,
        alignment: resolvedAlignment.value,
      })
    }
    else if (!closing && cardRef.value) {
      cardRef.value.setAttribute('data-landed', 'true')
      cardRef.value.style.setProperty('--tx-sm-landed', '1')
    }
  },
  onShown: () => {
    isPositioned.value = true
  },
  onCollapsed: () => {
    morphGeo = null
    isPositioned.value = false
    isCardPressed.value = false
    clearRootMorphDom(rootDomRefs())
    morphPhase.value = 'closed'
  },
})

const subSpring = createMorphSpringDriver({
  openSpring: SURFACE_SUBMENU_OPEN_SPRING,
  closeSpring: SURFACE_SUBMENU_CLOSE_SPRING,
  paint: (progress, closing) => {
    if (subGeo) {
      paintSubmenuMorphFrame(subGeo, subDomRefs(), {
        progress,
        closing,
        panelRadius: props.panelRadius,
      })
    }
    else if (!closing && subCardRef.value) {
      subCardRef.value.setAttribute('data-landed', 'true')
      subCardRef.value.style.setProperty('--tx-sm-landed', '1')
    }
  },
  onShown: () => {
    isSubPositioned.value = true
  },
  onCollapsed: () => {
    subGeo = null
    subTriggerEl = null
    isSubPositioned.value = false
    clearSubmenuMorphDom(subDomRefs())
    clearSubHighlight()
    subMorphPhase.value = 'closed'
    activeSubmenuKey.value = null
    activeSubmenuItems.value = []
    activeSubmenuLabel.value = undefined
  },
})

function measureAndPosition(preserveSide = false): boolean {
  const res = measureRootMorphGeometry({
    triggerWrap: triggerWrapRef.value,
    card: cardRef.value,
    offset: props.offset,
    prefersTopSide: prefersTopSide.value,
    alignment: resolvedAlignment.value,
    preserveSide,
    previousSide: morphGeo?.side ?? null,
  })
  if (!res)
    return false
  resolvedSide.value = res.geo.side
  cardPosition.value = { left: res.left, top: res.top }
  morphGeo = res.geo
  return true
}

function measureAndPositionSubmenu(): boolean {
  const res = measureSubmenuGeometry({
    anchorRow: subTriggerEl,
    parentCard: cardRef.value,
    subCard: subCardRef.value,
    panelPadding: props.panelPadding,
  })
  if (!res)
    return false
  subSide.value = res.geo.side
  subPosition.value = { left: res.left, top: res.top }
  subGeo = res.geo
  return true
}

function clearSubTimers(): void {
  if (subOpenTimer != null) {
    clearTimeout(subOpenTimer)
    subOpenTimer = null
  }
  if (subCloseTimer != null) {
    clearTimeout(subCloseTimer)
    subCloseTimer = null
  }
}

function setHighlight(targetRef: typeof highlight, el: HTMLElement | null, destructive = false): void {
  if (!el || el.offsetHeight <= 0) {
    targetRef.value = { ...EMPTY_HL, destructive }
    return
  }
  targetRef.value = {
    y: el.offsetTop,
    h: el.offsetHeight,
    destructive,
    visible: true,
    animated: targetRef.value.visible && !reducedMotion.value,
  }
}

function clearHighlight() {
  if (highlight.value.visible)
    highlight.value = { ...highlight.value, visible: false, animated: false }
}

function clearSubHighlight() {
  if (subHighlight.value.visible)
    subHighlight.value = { ...subHighlight.value, visible: false, animated: false }
}

async function openSubmenu(entry: SurfaceMenuItem, key: string, rowEl: HTMLElement | null, focusMode: 'first' | 'last' | null = null): Promise<void> {
  if (!hasSubmenu(entry))
    return
  clearSubTimers()
  const switching = activeSubmenuKey.value !== key
  if (subMorphPhase.value === 'open' && !switching) {
    if (focusMode) {
      if (isSubPositioned.value) {
        pendingSubFocus = null
        const list = subRoving.items()
        const target = focusMode === 'last' ? list[list.length - 1] : list[0]
        target?.focus({ preventScroll: true })
        if (target)
          setHighlight(subHighlight, target, target.dataset.destructive === 'true')
      }
      else {
        pendingSubFocus = focusMode
      }
    }
    return
  }

  activeSubmenuKey.value = key
  activeSubmenuItems.value = entry.children!
  activeSubmenuLabel.value = entry.label
  subTriggerEl = rowEl
  subZIndex.value = Math.max(zIndex.value + 1, zIndexAllocator.get())
  pendingSubFocus = focusMode

  if (subMorphPhase.value === 'closed' || switching) {
    subSpring.reset()
    isSubPositioned.value = false
    clearSubHighlight()
  }
  subMorphPhase.value = 'open'

  await nextTick()
  if (subMorphPhase.value !== 'open' || activeSubmenuKey.value !== key)
    return

  const measured = measureAndPositionSubmenu()
  subSpring.runTo(1, false, !measured || animationsDisabled.value)

  if (pendingSubFocus) {
    await nextTick()
    if (subMorphPhase.value !== 'open' || activeSubmenuKey.value !== key)
      return
    const mode = pendingSubFocus
    if (!mode)
      return
    pendingSubFocus = null
    const list = subRoving.items()
    const target = mode === 'last' ? list[list.length - 1] : list[0]
    target?.focus({ preventScroll: true })
    if (target)
      setHighlight(subHighlight, target, target.dataset.destructive === 'true')
  }
}

function closeSubmenu(immediate = false): void {
  clearSubTimers()
  pendingSubFocus = null
  if (subMorphPhase.value === 'closed')
    return
  subMorphPhase.value = 'leaving'
  subSpring.runTo(0, true, immediate || animationsDisabled.value || !subGeo)
}

function scheduleSubmenuClose(): void {
  if (subOpenTimer != null) {
    clearTimeout(subOpenTimer)
    subOpenTimer = null
  }
  if (subMorphPhase.value !== 'open')
    return
  if (subCloseTimer != null)
    clearTimeout(subCloseTimer)
  subCloseTimer = setTimeout(() => {
    subCloseTimer = null
    closeSubmenu()
  }, SUBMENU_HOVER_CLOSE_MS)
}

function syncPositions(): void {
  if (!isMounted.value)
    return
  if (measureAndPosition(true) && morphGeo) {
    paintRootMorphFrame(morphGeo, rootDomRefs(), {
      progress: rootSpring.getPos(),
      closing: rootSpring.isClosing(),
      panelRadius: props.panelRadius,
      alignment: resolvedAlignment.value,
    })
  }
  if (isSubMounted.value && measureAndPositionSubmenu() && subGeo) {
    paintSubmenuMorphFrame(subGeo, subDomRefs(), {
      progress: subSpring.getPos(),
      closing: subSpring.isClosing(),
      panelRadius: props.panelRadius,
    })
  }
}

function schedulePositionSync(): void {
  if (!isMounted.value || !hasWindow() || positionRafId)
    return
  positionRafId = window.requestAnimationFrame(() => {
    positionRafId = 0
    syncPositions()
  })
}

function focusTrigger(): void {
  triggerWrapRef.value?.querySelector<HTMLElement>(FOCUSABLE_TRIGGER_SELECTOR)?.focus({ preventScroll: true })
}

function clearHoverTimer(): void {
  if (hoverCloseTimer != null) {
    clearTimeout(hoverCloseTimer)
    hoverCloseTimer = null
  }
}

const openMenu = () => {
  isOpen.value = true
}
const closeMenu = () => {
  isOpen.value = false
}
const toggleMenu = () => {
  isOpen.value = !isOpen.value
}
function closeAndFocusTrigger(): void {
  closeMenu()
  focusTrigger()
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.closeOnEsc)
    return
  if (subMorphPhase.value === 'open' && subPanelRef.value && document.activeElement && subPanelRef.value.contains(document.activeElement)) {
    event.preventDefault()
    const backTarget = subTriggerEl
    closeSubmenu()
    backTarget?.focus({ preventScroll: true })
    return
  }
  event.preventDefault()
  closeAndFocusTrigger()
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (!props.closeOnClickOutside || props.trigger === 'hover')
    return
  const target = event.target as Node | null
  if (!target || cardRef.value?.contains(target) || subCardRef.value?.contains(target) || triggerWrapRef.value?.contains(target))
    return
  closeMenu()
}

function attachGlobalListeners(): void {
  if (listenersAttached || !hasDocument())
    return
  document.addEventListener('keydown', handleDocumentKeydown)
  document.addEventListener('pointerdown', handleDocumentPointerDown, true)
  if (hasWindow()) {
    window.addEventListener('scroll', schedulePositionSync, { capture: true, passive: true })
    window.addEventListener('resize', schedulePositionSync, { passive: true })
  }
  listenersAttached = true
}

function detachGlobalListeners(): void {
  if (!listenersAttached || !hasDocument())
    return
  document.removeEventListener('keydown', handleDocumentKeydown)
  document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
  if (hasWindow()) {
    window.removeEventListener('scroll', schedulePositionSync, true)
    window.removeEventListener('resize', schedulePositionSync)
  }
  if (positionRafId && hasWindow()) {
    window.cancelAnimationFrame(positionRafId)
    positionRafId = 0
  }
  listenersAttached = false
}

function handleHoverLeave(): void {
  if (props.trigger === 'hover') {
    clearHoverTimer()
    hoverCloseTimer = setTimeout(() => closeMenu(), 95)
  }
}

function handleTriggerClick(): void {
  if (!props.disabled && props.trigger === 'click')
    toggleMenu()
}

function handleTriggerMouseEnter(): void {
  if (!props.disabled && props.trigger === 'hover') {
    clearHoverTimer()
    openMenu()
  }
}

function handlePanelMouseEnter(): void {
  if (props.trigger === 'hover')
    clearHoverTimer()
}

function handlePanelMouseLeave(): void {
  handleHoverLeave()
  scheduleSubmenuClose()
}

function handleSubCardMouseEnter(): void {
  if (props.trigger === 'hover')
    clearHoverTimer()
  if (subCloseTimer != null) {
    clearTimeout(subCloseTimer)
    subCloseTimer = null
  }
}

function handleCardPointerDown(event: PointerEvent): void {
  if (event.button === 0)
    isCardPressed.value = true
}

function handleSubItemPointerEnter(event: MouseEvent, item: SurfaceMenuItem): void {
  if (!item.disabled)
    setHighlight(subHighlight, event.currentTarget as HTMLElement | null, Boolean(item.destructive))
}

function handleTriggerKeydown(event: KeyboardEvent): void {
  if (props.disabled)
    return
  if (!isOpen.value && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault()
    pendingOpenFocus = event.key === 'ArrowUp' ? 'last' : 'first'
    openMenu()
  }
  else if (isOpen.value && event.key === 'Escape' && props.closeOnEsc) {
    event.preventDefault()
    event.stopPropagation()
    closeAndFocusTrigger()
  }
}

function handlePanelKeydown(event: KeyboardEvent): void {
  const eventTarget = event.target instanceof HTMLElement ? event.target : null
  if (eventTarget?.closest('[role="menu"]') !== panelRef.value)
    return
  if (event.key === 'Escape' && props.closeOnEsc) {
    event.preventDefault()
    event.stopPropagation()
    closeAndFocusTrigger()
    return
  }
  if (event.key === 'Tab') {
    closeMenu()
    return
  }
  if (roving.move(event, eventTarget?.closest(MENU_ITEM_SELECTOR))) {
    const active = hasDocument() && document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (active && panelRef.value?.contains(active))
      setHighlight(highlight, active, active.dataset.destructive === 'true')
  }
}

function handleSubPanelKeydown(event: KeyboardEvent): void {
  const eventTarget = event.target instanceof HTMLElement ? event.target : null
  if (eventTarget?.closest('[role="menu"]') !== subPanelRef.value)
    return
  if (event.key === 'ArrowLeft' || (event.key === 'ArrowRight' && subSide.value === 'left') || (event.key === 'Escape' && props.closeOnEsc)) {
    event.preventDefault()
    event.stopPropagation()
    const backTarget = subTriggerEl
    closeSubmenu()
    backTarget?.focus({ preventScroll: true })
    return
  }
  if (event.key === 'Tab') {
    closeMenu()
    return
  }
  if (subRoving.move(event, eventTarget?.closest(MENU_ITEM_SELECTOR))) {
    const active = hasDocument() && document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (active && subPanelRef.value?.contains(active))
      setHighlight(subHighlight, active, active.dataset.destructive === 'true')
  }
}

function handleItemPointerEnter(event: MouseEvent, item: SurfaceMenuItem, index: number): void {
  if (item.disabled)
    return
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  setHighlight(highlight, target, Boolean(item.destructive))
  clearSubTimers()

  const key = itemKeyFor(item, index)
  if (hasSubmenu(item)) {
    if (subMorphPhase.value === 'open' && activeSubmenuKey.value === key)
      return
    const delay = subMorphPhase.value === 'open' ? 0 : SUBMENU_HOVER_OPEN_MS
    if (delay === 0)
      void openSubmenu(item, key, target, null)
    else
      subOpenTimer = setTimeout(() => {
        subOpenTimer = null
        void openSubmenu(item, key, target, null)
      }, delay)
  }
  else if (subMorphPhase.value === 'open') {
    scheduleSubmenuClose()
  }
}

function handleItemSelect(item: SurfaceMenuItem, index?: number, event?: Event, allowSubmenu = true): void {
  if (item.disabled)
    return
  if (allowSubmenu && hasSubmenu(item)) {
    const target = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
    void openSubmenu(item, itemKeyFor(item, index ?? 0), target, 'first')
    return
  }
  const focusWasInMenu = Boolean(
    hasDocument()
    && document.activeElement
    && (panelRef.value?.contains(document.activeElement) || subPanelRef.value?.contains(document.activeElement)),
  )
  item.onSelect?.()
  emit('select', item)
  if (props.closeOnSelect) {
    closeMenu()
    if (
      focusWasInMenu
      && hasDocument()
      && (!document.activeElement
        || panelRef.value?.contains(document.activeElement)
        || subPanelRef.value?.contains(document.activeElement)
        || document.activeElement === document.body)
    ) {
      focusTrigger()
    }
  }
}

function handleItemKeydown(event: KeyboardEvent, item: SurfaceMenuItem, index: number): void {
  if (event.repeat || item.disabled)
    return
  if (hasSubmenu(item) && (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    void openSubmenu(item, itemKeyFor(item, index), target, 'first')
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    handleItemSelect(item, index, event)
  }
}

function handleSubItemKeydown(event: KeyboardEvent, item: SurfaceMenuItem): void {
  if (event.repeat || item.disabled)
    return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    handleItemSelect(item, undefined, event, false)
  }
}

watch(
  isOpen,
  async (openNow) => {
    if (!openNow) {
      pendingOpenFocus = null
      clearHoverTimer()
      detachGlobalListeners()
      clearHighlight()
      isCardPressed.value = false
      closeSubmenu(false)
      if (morphPhase.value === 'closed')
        return
      morphPhase.value = 'leaving'
      rootSpring.runTo(0, true, animationsDisabled.value || !morphGeo)
      return
    }

    zIndex.value = zIndexAllocator.get()
    inheritedDark.value = resolveInheritedDark(triggerWrapRef.value ?? rootRef.value)
    resolvedSide.value = prefersTopSide.value ? 'top' : 'bottom'
    const reopeningMidFlight = morphPhase.value === 'leaving'
    if (!reopeningMidFlight) {
      rootSpring.reset()
      isPositioned.value = false
    }
    morphPhase.value = 'open'
    attachGlobalListeners()

    const focusRequest = pendingOpenFocus
    const fromKeyboard = focusRequest === 'first' || focusRequest === 'last'
    const focusMode = focusRequest ?? (props.initialFocus === 'none' ? 'none' : 'first')
    pendingOpenFocus = null

    await nextTick()
    if (!isOpen.value)
      return

    const measured = measureAndPosition(reopeningMidFlight)
    if (!measured)
      resolvedSide.value = prefersTopSide.value ? 'top' : 'bottom'
    rootSpring.runTo(1, false, !measured || animationsDisabled.value)

    if (focusMode !== 'none') {
      await nextTick()
      if (!isOpen.value)
        return
      const list = roving.items()
      const target = focusMode === 'last' ? list[list.length - 1] : list[0]
      target?.focus({ preventScroll: true })
      if (fromKeyboard && target)
        setHighlight(highlight, target, target.dataset.destructive === 'true')
    }
  },
  { immediate: true },
)

watch(() => props.disabled, (disabled) => {
  if (disabled)
    isOpen.value = false
})

onBeforeUnmount(() => {
  clearHoverTimer()
  clearSubTimers()
  detachGlobalListeners()
  rootSpring.stop()
  subSpring.stop()
  clearRootMorphDom(rootDomRefs())
  clearSubmenuMorphDom(subDomRefs())
})

defineExpose({
  open: openMenu,
  close: closeMenu,
  toggle: toggleMenu,
  updatePosition: syncPositions,
})
</script>

<template>
  <div ref="rootRef" class="tx-surface-menu" :class="referenceClass">
    <span
      ref="triggerWrapRef"
      class="tx-surface-menu__trigger-wrap"
      @click="handleTriggerClick"
      @mouseenter="handleTriggerMouseEnter"
      @mouseleave="handleHoverLeave"
      @keydown="handleTriggerKeydown"
    >
      <slot name="trigger" :open="isOpen" :disabled="disabled">
        <TxSurfaceIcon
          class="tx-surface-menu__trigger"
          :class="{ 'is-open': isOpen }"
          :icon="icon"
          :name="name"
          :icon-size="iconSize"
          :colorful="colorful"
          :surface="surface"
          :surface-mode="surfaceMode"
          :touch="touch"
          :touch-props="touchProps"
          :flow-light="flowLight"
          :surface-props="surfaceProps"
          :size="size"
          :radius="radius"
          :tone="tone"
          :badge="badge"
          :badge-dot="badgeDot"
          :badge-variant="badgeVariant"
          :badge-color="badgeColor"
          :badge-placement="badgePlacement"
          :badge-offset="badgeOffset"
          :label="label"
          :label-placement="labelPlacement"
          :glow="glow"
          :glow-color="glowColor"
          :disabled="disabled"
          :aria-label="resolvedTriggerAriaLabel"
          aria-haspopup="menu"
          :aria-expanded="isOpen ? 'true' : 'false'"
          :aria-controls="isOpen ? menuId : undefined"
        >
          <template v-if="useDefaultEllipsis" #icon>
            <svg class="tx-surface-menu__ellipsis" :width="triggerIconPx" :height="triggerIconPx" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5.5" cy="12" r="1.9" />
              <circle cx="12" cy="12" r="1.9" />
              <circle cx="18.5" cy="12" r="1.9" />
            </svg>
          </template>
          <template v-else-if="$slots['trigger-icon']" #icon>
            <slot name="trigger-icon" />
          </template>
        </TxSurfaceIcon>
      </slot>
    </span>

    <Teleport to="body">
      <div
        v-if="isMounted"
        ref="cardRef"
        class="tx-surface-menu__card"
        :class="[
          `is-bg-${panelBackground}`,
          `is-variant-${panelVariant}`,
          `is-shadow-${panelShadow}`,
          { 'is-open': isOpen, 'is-leaving': morphPhase === 'leaving', 'is-pressed': isCardPressed, 'is-dark': inheritedDark },
        ]"
        :data-theme="inheritedDark ? 'dark' : 'light'"
        :data-phase="morphPhase"
        :data-side="resolvedSide"
        :data-align="resolvedAlignment"
        :style="cardStyle"
        @mouseenter="handlePanelMouseEnter"
        @mouseleave="handlePanelMouseLeave"
        @pointerdown="handleCardPointerDown"
        @pointerup="isCardPressed = false"
        @pointercancel="isCardPressed = false"
      >
        <div ref="surfaceRef" class="tx-surface-menu__surface" :class="`tx-surface-menu__surface--${panelBackground}`" aria-hidden="true">
          <span v-if="panelBackground === 'refraction'" class="tx-surface-menu__refraction-rim" aria-hidden="true" />
          <span class="tx-surface-menu__surface-rim" aria-hidden="true" />
        </div>

        <span v-if="!hasCustomTrigger" ref="glyphRef" class="tx-surface-menu__morph-glyph" aria-hidden="true">
          <svg v-if="useDefaultEllipsis" class="tx-surface-menu__ellipsis" :width="triggerIconPx" :height="triggerIconPx" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5.5" cy="12" r="1.9" />
            <circle cx="12" cy="12" r="1.9" />
            <circle cx="18.5" cy="12" r="1.9" />
          </svg>
          <slot v-else-if="$slots['trigger-icon']" name="trigger-icon" />
          <TxIcon v-else :icon="icon" :name="name" :size="triggerIconPx" :colorful="colorful" />
        </span>

        <div
          :id="menuId"
          ref="panelRef"
          class="tx-surface-menu__panel"
          :class="{ 'is-open': isOpen }"
          role="menu"
          :aria-label="menuAriaLabel"
          :aria-hidden="morphPhase === 'leaving' ? 'true' : undefined"
          :data-side="resolvedSide"
          @keydown="handlePanelKeydown"
        >
          <div class="tx-surface-menu__list" :class="{ 'has-floating-highlight': highlight.visible }" @pointerleave="clearHighlight">
            <span
              v-if="!hasCustomBody"
              class="tx-surface-menu__highlight"
              :class="{ 'is-visible': highlight.visible, 'is-animated': highlight.animated, 'is-destructive': highlight.destructive }"
              :style="highlightStyle"
              aria-hidden="true"
            />
            <slot v-if="hasCustomBody" :close="closeMenu" :side="resolvedSide" />
            <template v-else>
              <template v-for="(entry, index) in items" :key="entry === 'separator' ? `sep-${index}` : itemKeyFor(entry, index)">
                <div v-if="entry === 'separator'" class="tx-surface-menu__separator" role="separator" />
                <button
                  v-else
                  type="button"
                  role="menuitem"
                  class="tx-surface-menu__item"
                  :class="{
                    'is-destructive': entry.destructive,
                    'is-disabled': entry.disabled,
                    'is-submenu-trigger': hasSubmenu(entry),
                    'is-submenu-open': hasSubmenu(entry) && subMorphPhase === 'open' && activeSubmenuKey === itemKeyFor(entry, index),
                  }"
                  :data-destructive="entry.destructive ? 'true' : undefined"
                  :disabled="Boolean(entry.disabled)"
                  :aria-disabled="entry.disabled ? 'true' : undefined"
                  :aria-haspopup="hasSubmenu(entry) ? 'menu' : undefined"
                  :aria-expanded="hasSubmenu(entry) ? (subMorphPhase === 'open' && activeSubmenuKey === itemKeyFor(entry, index) ? 'true' : 'false') : undefined"
                  :aria-controls="hasSubmenu(entry) && subMorphPhase === 'open' && activeSubmenuKey === itemKeyFor(entry, index) ? submenuId : undefined"
                  :tabindex="entry.disabled ? -1 : 0"
                  @pointerenter="handleItemPointerEnter($event, entry, index)"
                  @click="handleItemSelect(entry, index, $event)"
                  @keydown="handleItemKeydown($event, entry, index)"
                >
                  <slot name="item" :item="entry" :index="index">
                    <span v-if="entry.icon" class="tx-surface-menu__item-icon" aria-hidden="true">
                      <TxIcon :icon="typeof entry.icon === 'object' ? entry.icon : null" :name="typeof entry.icon === 'string' ? entry.icon : ''" :size="16" />
                    </span>
                    <span class="tx-surface-menu__item-label">{{ entry.label }}</span>
                    <span v-if="entry.shortcut && !hasSubmenu(entry)" class="tx-surface-menu__item-shortcut" aria-hidden="true">{{ entry.shortcut }}</span>
                    <svg v-if="hasSubmenu(entry)" class="tx-surface-menu__item-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M6 3.5L10.5 8L6 12.5" />
                    </svg>
                  </slot>
                </button>
              </template>
            </template>
          </div>
        </div>
      </div>

      <div
        v-if="isSubMounted"
        ref="subCardRef"
        class="tx-surface-menu__card tx-surface-menu__card--sub"
        :class="[
          `is-bg-${panelBackground}`,
          `is-variant-${panelVariant}`,
          `is-shadow-${panelShadow}`,
          { 'is-open': subMorphPhase === 'open', 'is-leaving': subMorphPhase === 'leaving', 'is-dark': inheritedDark },
        ]"
        :data-theme="inheritedDark ? 'dark' : 'light'"
        :data-phase="subMorphPhase"
        :data-sub-side="subSide"
        :style="subCardStyle"
        @mouseenter="handleSubCardMouseEnter"
        @mouseleave="handlePanelMouseLeave"
      >
        <div ref="subSurfaceRef" class="tx-surface-menu__surface" :class="`tx-surface-menu__surface--${panelBackground}`" aria-hidden="true">
          <span v-if="panelBackground === 'refraction'" class="tx-surface-menu__refraction-rim" aria-hidden="true" />
          <span class="tx-surface-menu__surface-rim" aria-hidden="true" />
        </div>

        <div
          :id="submenuId"
          ref="subPanelRef"
          class="tx-surface-menu__panel tx-surface-menu__panel--sub"
          role="menu"
          :aria-label="activeSubmenuLabel"
          :aria-hidden="subMorphPhase === 'leaving' ? 'true' : undefined"
          @keydown="handleSubPanelKeydown"
        >
          <div class="tx-surface-menu__list" :class="{ 'has-floating-highlight': subHighlight.visible }" @pointerleave="clearSubHighlight">
            <span
              class="tx-surface-menu__highlight"
              :class="{ 'is-visible': subHighlight.visible, 'is-animated': subHighlight.animated, 'is-destructive': subHighlight.destructive }"
              :style="subHighlightStyle"
              aria-hidden="true"
            />
            <template v-for="(entry, index) in activeSubmenuItems" :key="entry === 'separator' ? `sub-sep-${index}` : itemKeyFor(entry, index)">
              <div v-if="entry === 'separator'" class="tx-surface-menu__separator" role="separator" />
              <button
                v-else
                type="button"
                role="menuitem"
                class="tx-surface-menu__item"
                :class="{ 'is-destructive': entry.destructive, 'is-disabled': entry.disabled }"
                :data-destructive="entry.destructive ? 'true' : undefined"
                :disabled="Boolean(entry.disabled)"
                :aria-disabled="entry.disabled ? 'true' : undefined"
                :tabindex="entry.disabled ? -1 : 0"
                @pointerenter="handleSubItemPointerEnter($event, entry)"
                @click="handleItemSelect(entry, undefined, $event, false)"
                @keydown="handleSubItemKeydown($event, entry)"
              >
                <span v-if="entry.icon" class="tx-surface-menu__item-icon" aria-hidden="true">
                  <TxIcon :icon="typeof entry.icon === 'object' ? entry.icon : null" :name="typeof entry.icon === 'string' ? entry.icon : ''" :size="16" />
                </span>
                <span class="tx-surface-menu__item-label">{{ entry.label }}</span>
                <span v-if="entry.shortcut" class="tx-surface-menu__item-shortcut" aria-hidden="true">{{ entry.shortcut }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style lang="scss">
@use '../style/index.scss';

.tx-surface-menu__item {
  cursor: pointer;
}
</style>
