import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import {
  hasDocument,
  hasWindow,
  lockBodyScroll,
  shownBox,
  unlockBodyScroll,
} from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { allocateZIndex, trapFocusInContainer, useFocusReturn } from '../../hooks/useDismissableLayer'
import { cn } from '../../utils/cn'
import { clamp, resolveFlexibleEase, useReducedMotion } from './_shared'

export type FlipOverlayBorder = 'solid' | 'dashed' | 'dash' | 'none'
export type FlipOverlaySurface
  = | 'pure'
    | 'mask'
    | 'blur'
    | 'glass'
    | 'refraction'
    | 'acrylic'
    | 'mica'
    | 'flat'
    | 'plain'

export interface FlipOverlaySlotProps {
  close: () => void
  expanded: boolean
  animating: boolean
  closable: boolean
  headerTitle?: string
  headerDesc?: string
}

export interface TxFlipOverlayHandle {
  close: () => void
}

export interface TxFlipOverlayProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  open?: boolean
  /** Vue-compatible alias for `open`. */
  modelValue?: boolean
  onOpenChange?: (open: boolean) => void
  source?: HTMLElement | DOMRect | null
  sourceRadius?: string | null
  duration?: number
  rotateX?: number
  rotateY?: number
  tiltRange?: number
  perspective?: number
  speedBoost?: number
  speedBoostAt?: number
  easeOut?: string
  easeIn?: string
  maskClosable?: boolean
  preventAccidentalClose?: boolean
  transitionName?: string
  maskClass?: string
  cardClass?: string
  cardStyle?: CSSProperties
  globalMask?: boolean
  border?: FlipOverlayBorder
  /** Default `refraction` per TuffEx Design Rules. */
  surface?: FlipOverlaySurface
  surfaceColor?: string
  surfaceOpacity?: number
  header?: boolean | ReactNode | ((slotProps: FlipOverlaySlotProps) => ReactNode)
  headerTitle?: string
  headerDesc?: string
  headerDisplay?: ReactNode | ((slotProps: FlipOverlaySlotProps) => ReactNode)
  headerActions?: ReactNode | ((slotProps: FlipOverlaySlotProps) => ReactNode)
  headerClose?: ReactNode | ((slotProps: FlipOverlaySlotProps) => ReactNode)
  closable?: boolean
  ariaLabel?: string
  closeAriaLabel?: string
  scrollable?: boolean
  randomTilt?: boolean
  expanded?: boolean
  animating?: boolean
  onExpandedChange?: (expanded: boolean) => void
  onAnimatingChange?: (animating: boolean) => void
  onOpen?: () => void
  onOpened?: () => void
  onClose?: () => void
  onClosed?: () => void
  children?: ReactNode | ((slotProps: FlipOverlaySlotProps) => ReactNode)
}

// ---------------------------------------------------------------------------
// Module-level overlay stack coordinator (mirrors flip-overlay-stack.ts)
// ---------------------------------------------------------------------------

const STACK_MATCH_PIXEL_THRESHOLD = 8
const STACK_MATCH_RATIO_THRESHOLD = 0.05
const STACK_LAYER_OFFSET_Y = -18
const STACK_LAYER_SCALE_STEP = 0.05
const STACK_LAYER_MAX_DEPTH = 3
const STACK_OPACITY_BY_DEPTH = [1, 0.92, 0.78, 0.62, 0.38, 0.16, 0] as const

interface StackEntry {
  id: string
  zIndex: number
  openSequence: number
  width: number
  height: number
  visible: boolean
  closing: boolean
  globalMask: boolean
}

const stackRegistry = new Map<string, StackEntry>()
const stackSubscribers = new Set<() => void>()
let stackVersion = 0
let instanceSeed = 0
let openSequenceSeed = 0

function getVisibleStackEntries(): StackEntry[] {
  return Array.from(stackRegistry.values())
    .filter(e => e.visible)
    .sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.openSequence - b.openSequence))
}

function notifyStack(): void {
  stackVersion += 1
  for (const listener of stackSubscribers)
    listener()
}

function upsertStack(entry: StackEntry): void {
  const prev = stackRegistry.get(entry.id)
  if (
    prev
    && prev.zIndex === entry.zIndex
    && prev.openSequence === entry.openSequence
    && prev.width === entry.width
    && prev.height === entry.height
    && prev.visible === entry.visible
    && prev.closing === entry.closing
    && prev.globalMask === entry.globalMask
  ) {
    return
  }
  stackRegistry.set(entry.id, entry)
  notifyStack()
}

function removeStack(id: string): void {
  if (!stackRegistry.has(id))
    return
  stackRegistry.delete(id)
  notifyStack()
}

function isSizeMatched(current: StackEntry, above: StackEntry): boolean {
  const widthDelta = Math.abs(current.width - above.width)
  const heightDelta = Math.abs(current.height - above.height)
  const widthTolerance = Math.max(STACK_MATCH_PIXEL_THRESHOLD, above.width * STACK_MATCH_RATIO_THRESHOLD)
  const heightTolerance = Math.max(STACK_MATCH_PIXEL_THRESHOLD, above.height * STACK_MATCH_RATIO_THRESHOLD)
  return widthDelta <= widthTolerance && heightDelta <= heightTolerance
}

function resolveStackOpacity(depth: number): number {
  if (depth < 0)
    return 1
  if (depth >= STACK_OPACITY_BY_DEPTH.length)
    return 0
  return STACK_OPACITY_BY_DEPTH[depth] ?? 0
}

function parseRadiusPx(radius: string | null | undefined, fallback = 16): number {
  if (!radius)
    return fallback
  const n = Number.parseFloat(radius)
  return Number.isFinite(n) ? n : fallback
}

function runCardRafTween(options: {
  durationMs: number
  ease: (t: number) => number
  speedBoost: number
  speedBoostAt: number
  onUpdate: (eased: number) => void
  onComplete: () => void
}): () => void {
  if (!hasWindow() || options.durationMs <= 0 || typeof window.requestAnimationFrame !== 'function') {
    options.onUpdate(1)
    options.onComplete()
    return () => {}
  }

  let cancelled = false
  let elapsed = 0
  let last = typeof performance !== 'undefined' ? performance.now() : Date.now()
  let rafId = 0

  const step = (now: number) => {
    if (cancelled)
      return
    const rawDt = Math.max(0, Math.min(64, now - last))
    last = now
    const rawProgress = clamp(elapsed / options.durationMs, 0, 1)
    const mult = rawProgress > options.speedBoostAt ? options.speedBoost : 1
    elapsed += rawDt * mult
    const progress = clamp(elapsed / options.durationMs, 0, 1)
    options.onUpdate(options.ease(progress))
    if (progress < 1) {
      rafId = window.requestAnimationFrame(step)
    }
    else {
      options.onComplete()
    }
  }

  options.onUpdate(0)
  rafId = window.requestAnimationFrame(step)
  return () => {
    cancelled = true
    window.cancelAnimationFrame(rafId)
  }
}

export const TxFlipOverlay = forwardRef<TxFlipOverlayHandle, TxFlipOverlayProps>(
  (
    {
      open,
      modelValue,
      onOpenChange,
      source = null,
      sourceRadius = null,
      duration = 480,
      rotateX = 6,
      rotateY = 8,
      tiltRange = 2,
      perspective = 1200,
      speedBoost = 1.12,
      speedBoostAt = 0.7,
      easeOut = 'back.out(1.25)',
      easeIn = 'back.in(1)',
      maskClosable = true,
      preventAccidentalClose = false,
      maskClass = '',
      cardClass = '',
      cardStyle,
      globalMask = true,
      border = 'solid',
      surface = 'refraction',
      surfaceColor = '',
      surfaceOpacity,
      header = true,
      headerTitle = '',
      headerDesc = '',
      headerDisplay,
      headerActions,
      headerClose,
      closable = true,
      ariaLabel,
      closeAriaLabel = 'Close',
      scrollable = true,
      randomTilt = true,
      expanded: controlledExpanded,
      animating: controlledAnimating,
      onExpandedChange,
      onAnimatingChange,
      onOpen,
      onOpened,
      onClose,
      onClosed,
      className,
      style,
      children,
      ...rest
    },
    ref,
  ) => {
    const controlledOpen = open ?? modelValue ?? false
    const reduced = useReducedMotion()
    const instanceIdRef = useRef<string>('')
    if (!instanceIdRef.current) {
      instanceSeed += 1
      instanceIdRef.current = `tx-flip-overlay-${instanceSeed}`
    }
    const instanceId = instanceIdRef.current

    const titleId = useId()
    const descId = useId()
    const cardRef = useRef<HTMLDivElement | null>(null)
    const cancelTweenRef = useRef<(() => void) | null>(null)
    const runIdRef = useRef(0)
    const openSeqRef = useRef(0)
    const tiltRef = useRef({ x: 0, y: 0 })
    const sourceRectRef = useRef<DOMRect | null>(null)
    const sourceRadiusRef = useRef<string | null>(null)
    const bodyLockedRef = useRef(false)
    const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const [visible, setVisible] = useState(controlledOpen)
    const [closing, setClosing] = useState(false)
    const [expandedState, setExpandedState] = useState(controlledExpanded ?? false)
    const [animatingState, setAnimatingState] = useState(controlledAnimating ?? false)
    const [zIndex, setZIndex] = useState(() => allocateZIndex())
    const [blockedCloseWarning, setBlockedCloseWarning] = useState(false)
    const [localStackVer, setLocalStackVer] = useState(stackVersion)

    const expanded = controlledExpanded ?? expandedState
    const animating = controlledAnimating ?? animatingState

    const callbacksRef = useRef({
      onOpenChange,
      onExpandedChange,
      onAnimatingChange,
      onOpen,
      onOpened,
      onClose,
      onClosed,
    })
    callbacksRef.current = {
      onOpenChange,
      onExpandedChange,
      onAnimatingChange,
      onOpen,
      onOpened,
      onClose,
      onClosed,
    }

    const syncExpanded = useCallback((val: boolean) => {
      setExpandedState(val)
      callbacksRef.current.onExpandedChange?.(val)
    }, [])

    const syncAnimating = useCallback((val: boolean) => {
      setAnimatingState(val)
      callbacksRef.current.onAnimatingChange?.(val)
    }, [])

    useFocusReturn(visible && !closing, cardRef)

    useEffect(() => {
      const listener = () => setLocalStackVer(stackVersion)
      stackSubscribers.add(listener)
      return () => {
        stackSubscribers.delete(listener)
      }
    }, [])

    const resolveSourceMetrics = useCallback(() => {
      if (!hasWindow() || !source) {
        sourceRectRef.current = null
        sourceRadiusRef.current = sourceRadius ?? null
        return
      }
      if (source instanceof HTMLElement) {
        const rect = source.getBoundingClientRect()
        const { clip } = shownBox(source, rect)
        sourceRectRef.current = clip.width >= 2 && clip.height >= 2
          ? new DOMRect(clip.x, clip.y, clip.width, clip.height)
          : rect
        sourceRadiusRef.current = sourceRadius ?? window.getComputedStyle(source).borderRadius
        return
      }
      sourceRectRef.current = source
      sourceRadiusRef.current = sourceRadius ?? null
    }, [source, sourceRadius])

    const startOpenAnimation = useCallback((runId: number) => {
      const card = cardRef.current
      const from = sourceRectRef.current
      if (!card || !hasWindow() || reduced || duration <= 0 || !from) {
        if (card) {
          card.style.transform = 'translate(-50%, -50%)'
          card.style.opacity = '1'
        }
        syncExpanded(true)
        syncAnimating(false)
        callbacksRef.current.onOpened?.()
        return
      }

      const to = card.getBoundingClientRect()
      const toW = Math.max(1, to.width)
      const toH = Math.max(1, to.height)
      const fromCenterX = from.left + from.width / 2
      const fromCenterY = from.top + from.height / 2
      const tx0 = fromCenterX - window.innerWidth / 2
      const ty0 = fromCenterY - window.innerHeight / 2
      const sx0 = from.width / toW
      const sy0 = from.height / toH
      const targetRadiusPx = parseRadiusPx(window.getComputedStyle(card).borderRadius, 16)
      const startRadiusPx = parseRadiusPx(sourceRadiusRef.current, targetRadiusPx)
      const tiltVal = tiltRef.current

      cancelTweenRef.current?.()
      syncAnimating(true)
      syncExpanded(true)

      cancelTweenRef.current = runCardRafTween({
        durationMs: duration,
        ease: resolveFlexibleEase(easeOut),
        speedBoost,
        speedBoostAt,
        onUpdate(eased) {
          if (runId !== runIdRef.current)
            return
          const x = tx0 * (1 - eased)
          const y = ty0 * (1 - eased)
          const sx = sx0 + (1 - sx0) * eased
          const sy = sy0 + (1 - sy0) * eased
          const rx = tiltVal.x * (1 - eased)
          const ry = tiltVal.y * (1 - eased)
          const r = startRadiusPx + (targetRadiusPx - startRadiusPx) * clamp(eased, 0, 1)
          card.style.transform = `translate(-50%, -50%) perspective(${perspective}px) translate3d(${x}px, ${y}px, 0) rotateX(${rx}deg) rotateY(${ry}deg) scale(${sx}, ${sy})`
          card.style.borderRadius = `${r}px`
          card.style.opacity = '1'
        },
        onComplete() {
          if (runId !== runIdRef.current)
            return
          card.style.transform = 'translate(-50%, -50%)'
          card.style.borderRadius = ''
          syncAnimating(false)
          cancelTweenRef.current = null
          callbacksRef.current.onOpened?.()
        },
      })
    }, [duration, easeOut, perspective, reduced, speedBoost, speedBoostAt, syncAnimating, syncExpanded])

    const requestClose = useCallback(() => {
      if (!visible || closing)
        return
      setClosing(true)
      runIdRef.current += 1
      const currentRun = runIdRef.current
      syncExpanded(false)
      callbacksRef.current.onClose?.()

      const card = cardRef.current
      const from = sourceRectRef.current
      if (!card || !hasWindow() || !from || reduced || duration <= 0) {
        setVisible(false)
        setClosing(false)
        syncAnimating(false)
        removeStack(instanceId)
        callbacksRef.current.onOpenChange?.(false)
        callbacksRef.current.onClosed?.()
        return
      }

      const to = card.getBoundingClientRect()
      const toW = Math.max(1, to.width)
      const toH = Math.max(1, to.height)
      const tx1 = from.left + from.width / 2 - window.innerWidth / 2
      const ty1 = from.top + from.height / 2 - window.innerHeight / 2
      const sx1 = from.width / toW
      const sy1 = from.height / toH
      const startRadiusPx = parseRadiusPx(window.getComputedStyle(card).borderRadius, 16)
      const endRadiusPx = parseRadiusPx(sourceRadiusRef.current, startRadiusPx)
      const tiltVal = tiltRef.current

      cancelTweenRef.current?.()
      syncAnimating(true)

      cancelTweenRef.current = runCardRafTween({
        durationMs: duration,
        ease: resolveFlexibleEase(easeIn),
        speedBoost,
        speedBoostAt,
        onUpdate(eased) {
          if (currentRun !== runIdRef.current)
            return
          const x = tx1 * eased
          const y = ty1 * eased
          const sx = 1 + (sx1 - 1) * eased
          const sy = 1 + (sy1 - 1) * eased
          const rx = tiltVal.x * eased
          const ry = tiltVal.y * eased
          const r = startRadiusPx + (endRadiusPx - startRadiusPx) * clamp(eased, 0, 1)
          card.style.transform = `translate(-50%, -50%) perspective(${perspective}px) translate3d(${x}px, ${y}px, 0) rotateX(${rx}deg) rotateY(${ry}deg) scale(${sx}, ${sy})`
          card.style.borderRadius = `${r}px`
        },
        onComplete() {
          if (currentRun !== runIdRef.current)
            return
          setVisible(false)
          setClosing(false)
          syncAnimating(false)
          removeStack(instanceId)
          cancelTweenRef.current = null
          callbacksRef.current.onOpenChange?.(false)
          callbacksRef.current.onClosed?.()
        },
      })
    }, [closing, duration, easeIn, instanceId, perspective, reduced, speedBoost, speedBoostAt, syncAnimating, syncExpanded, visible])

    useImperativeHandle(ref, () => ({ close: requestClose }), [requestClose])

    // Sync controlled open -> open / close flows
    const prevOpenRef = useRef<boolean | null>(null)
    useEffect(() => {
      if (prevOpenRef.current === controlledOpen)
        return
      prevOpenRef.current = controlledOpen

      if (controlledOpen) {
        setZIndex(allocateZIndex())
        openSequenceSeed += 1
        openSeqRef.current = openSequenceSeed
        setClosing(false)
        setVisible(true)
        resolveSourceMetrics()
        if (randomTilt) {
          const seedSign = (openSeqRef.current % 2 === 0 ? 1 : -1)
          tiltRef.current = {
            x: seedSign * (rotateX + tiltRange * 0.5),
            y: -seedSign * (rotateY + tiltRange * 0.5),
          }
        }
        else {
          tiltRef.current = { x: 0, y: 0 }
        }
        runIdRef.current += 1
        const currentRun = runIdRef.current
        syncExpanded(false)
        callbacksRef.current.onOpen?.()
        const rafId = hasWindow() && typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame(() => {
              if (currentRun !== runIdRef.current)
                return
              cardRef.current?.focus({ preventScroll: true })
              startOpenAnimation(currentRun)
            })
          : undefined
        if (rafId === undefined)
          startOpenAnimation(currentRun)
        return () => {
          if (rafId !== undefined && hasWindow())
            window.cancelAnimationFrame(rafId)
        }
      }
      else if (visible) {
        requestClose()
      }
    }, [controlledOpen, randomTilt, requestClose, resolveSourceMetrics, rotateX, rotateY, startOpenAnimation, syncExpanded, tiltRange, visible])

    // Stack registration
    useEffect(() => {
      if (!visible) {
        removeStack(instanceId)
        return
      }
      const card = cardRef.current
      upsertStack({
        id: instanceId,
        zIndex,
        openSequence: openSeqRef.current,
        width: card?.offsetWidth ?? 0,
        height: card?.offsetHeight ?? 0,
        visible: true,
        closing,
        globalMask,
      })
    }, [closing, globalMask, instanceId, visible, zIndex, expanded, animating])

    // Body scroll lock
    useEffect(() => {
      if (visible && !bodyLockedRef.current) {
        lockBodyScroll()
        bodyLockedRef.current = true
      }
      else if (!visible && bodyLockedRef.current) {
        unlockBodyScroll()
        bodyLockedRef.current = false
      }
    }, [visible])

    const triggerBlockedCloseWarning = useCallback(() => {
      if (!visible || !preventAccidentalClose)
        return
      if (warningTimerRef.current)
        clearTimeout(warningTimerRef.current)
      setBlockedCloseWarning(true)
      warningTimerRef.current = setTimeout(() => {
        setBlockedCloseWarning(false)
        warningTimerRef.current = null
      }, 720)
    }, [preventAccidentalClose, visible])

    // Page exit guard
    useEffect(() => {
      if (!visible || !preventAccidentalClose || !hasWindow())
        return
      const onBeforeUnload = (event: BeforeUnloadEvent) => {
        triggerBlockedCloseWarning()
        event.preventDefault()
        event.returnValue = ''
      }
      window.addEventListener('beforeunload', onBeforeUnload)
      return () => window.removeEventListener('beforeunload', onBeforeUnload)
    }, [preventAccidentalClose, triggerBlockedCloseWarning, visible])

    // Unmount cleanup
    useEffect(() => {
      return () => {
        cancelTweenRef.current?.()
        if (warningTimerRef.current)
          clearTimeout(warningTimerRef.current)
        removeStack(instanceId)
        if (bodyLockedRef.current) {
          unlockBodyScroll()
          bodyLockedRef.current = false
        }
      }
    }, [instanceId])

    const stackMeta = useMemo(() => {
      void localStackVer
      if (!visible) {
        return {
          depth: 0,
          stackSize: 0,
          isMaskOwner: true,
          takesPointer: true,
          isLayered: false,
          isDepthHidden: false,
          translateY: 0,
          scale: 1,
          opacity: 1,
        }
      }
      const entries = getVisibleStackEntries()
      const selfIdx = entries.findIndex(e => e.id === instanceId)
      if (selfIdx < 0) {
        return {
          depth: 0,
          stackSize: entries.length,
          isMaskOwner: true,
          takesPointer: true,
          isLayered: false,
          isDepthHidden: false,
          translateY: 0,
          scale: 1,
          opacity: 1,
        }
      }
      const depth = entries.length - 1 - selfIdx
      const selfEntry = entries[selfIdx]
      const aboveEntry = depth > 0 ? entries[selfIdx + 1] : undefined
      let isLayered = false
      if (selfEntry && aboveEntry) {
        const sizeReady = selfEntry.width > 0 && selfEntry.height > 0 && aboveEntry.width > 0 && aboveEntry.height > 0
        isLayered = !sizeReady || isSizeMatched(selfEntry, aboveEntry)
      }
      const layeredDepth = isLayered ? Math.min(depth, STACK_LAYER_MAX_DEPTH) : 0
      const scale = Math.max(0, 1 - STACK_LAYER_SCALE_STEP * layeredDepth)
      const opacity = resolveStackOpacity(depth)
      return {
        depth,
        stackSize: entries.length,
        isMaskOwner: depth === 0,
        takesPointer: entries.slice(selfIdx + 1).every(e => e.closing),
        isLayered,
        isDepthHidden: opacity <= 0,
        translateY: STACK_LAYER_OFFSET_Y * layeredDepth,
        scale,
        opacity,
      }
    }, [instanceId, localStackVer, visible])

    const handleMaskClick = useCallback(() => {
      if (preventAccidentalClose) {
        triggerBlockedCloseWarning()
        return
      }
      if (!maskClosable)
        return
      requestClose()
    }, [maskClosable, preventAccidentalClose, requestClose, triggerBlockedCloseWarning])

    useEffect(() => {
      if (!visible || !hasDocument())
        return
      const onDocKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented)
          return
        if (cardRef.current?.contains(event.target as Node | null))
          return
        if (!stackMeta.takesPointer)
          return
        event.preventDefault()
        handleMaskClick()
      }
      document.addEventListener('keydown', onDocKeyDown)
      return () => document.removeEventListener('keydown', onDocKeyDown)
    }, [visible, stackMeta.takesPointer, handleMaskClick])

    const slotProps = useMemo<FlipOverlaySlotProps>(() => ({
      close: requestClose,
      expanded,
      animating,
      closable,
      headerTitle: headerTitle || undefined,
      headerDesc: headerDesc || undefined,
    }), [animating, closable, expanded, headerDesc, headerTitle, requestClose])

    if (!visible)
      return null

    const borderStyle: 'solid' | 'dashed' | 'none' = border === 'none'
      ? 'none'
      : border === 'dashed' || border === 'dash'
        ? 'dashed'
        : 'solid'

    const resolvedOpacity = typeof surfaceOpacity === 'number' && Number.isFinite(surfaceOpacity)
      ? clamp(surfaceOpacity, 0, 1)
      : (surface === 'mask' ? 0.96 : 0.5)

    const customHeaderNode = typeof header === 'boolean'
      ? null
      : (typeof header === 'function' ? header(slotProps) : header)
    const showBuiltInHeader = customHeaderNode == null && header !== false && Boolean(
      closable || headerTitle || headerDesc || headerDisplay || headerActions,
    )

    const computedCardStyle: CSSProperties = {
      transform: !animating
        ? `translate(-50%, -50%) translateY(${stackMeta.translateY}px)${stackMeta.scale !== 1 ? ` scale(${stackMeta.scale})` : ''}`
        : undefined,
      opacity: !animating ? stackMeta.opacity : undefined,
      ...cardStyle,
    }

    const maskNode = (
      <div
        {...rest}
        className={cn(
          'TxFlipOverlay-Mask',
          maskClass,
          {
            'is-stack-underlay-mask': !stackMeta.isMaskOwner,
            'is-close-guard-warning': blockedCloseWarning,
          },
          className,
        )}
        style={{
          zIndex,
          pointerEvents: stackMeta.takesPointer ? 'auto' : 'none',
          ...style,
        }}
        onClick={(e) => {
          rest.onClick?.(e)
          if (e.target === e.currentTarget)
            handleMaskClick()
        }}
      >
        {globalMask && stackMeta.isMaskOwner && <div className="TxFlipOverlay-GlobalMask" />}
        <div
          ref={cardRef}
          className={cn(
            'TxFlipOverlay-Card',
            `is-border-${borderStyle}`,
            {
              'is-expanded': expanded,
              'is-close-guard-warning': blockedCloseWarning,
              'is-stack-layered': stackMeta.isLayered,
              'is-stack-depth-hidden': stackMeta.isDepthHidden,
            },
            cardClass,
          )}
          style={computedCardStyle}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel ?? rest['aria-label']}
          tabIndex={-1}
          aria-labelledby={showBuiltInHeader && headerTitle ? titleId : undefined}
          aria-describedby={showBuiltInHeader && headerDesc ? descId : undefined}
          onClick={e => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              handleMaskClick()
            }
            else if (e.key === 'Tab') {
              trapFocusInContainer(e.nativeEvent, cardRef.current)
            }
          }}
        >
          <div
            className={cn('TxFlipOverlay-Surface', `is-surface-${surface}`)}
            style={{
              backgroundColor: surfaceColor || undefined,
              opacity: resolvedOpacity,
            }}
            aria-hidden="true"
          />
          <div className={cn('TxFlipOverlay-Shell', { 'is-close-guard-focus': blockedCloseWarning })}>
            {customHeaderNode != null
              ? customHeaderNode
              : showBuiltInHeader && (
                <div className="TxFlipOverlay-Header">
                  <div className="TxFlipOverlay-HeaderDisplay">
                    {headerDisplay != null
                      ? (typeof headerDisplay === 'function' ? headerDisplay(slotProps) : headerDisplay)
                      : (
                          <>
                            {headerTitle && <p id={titleId} className="TxFlipOverlay-HeaderTitle">{headerTitle}</p>}
                            {headerDesc && <p id={descId} className="TxFlipOverlay-HeaderDesc">{headerDesc}</p>}
                          </>
                        )}
                  </div>
                  <div className="TxFlipOverlay-HeaderActions">
                    {typeof headerActions === 'function' ? headerActions(slotProps) : headerActions}
                    {closable && (
                      headerClose != null
                        ? (typeof headerClose === 'function' ? headerClose(slotProps) : headerClose)
                        : (
                            <button
                              type="button"
                              className="TxFlipOverlay-Close"
                              aria-label={closeAriaLabel}
                              onClick={requestClose}
                            >
                              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path d="m6 6 12 12M18 6 6 18" />
                              </svg>
                            </button>
                          )
                    )}
                  </div>
                </div>
              )}
            <div className={cn('TxFlipOverlay-Body TxFlipOverlay-Content', { 'is-scrollable': scrollable })}>
              {typeof children === 'function' ? children(slotProps) : children}
            </div>
          </div>
        </div>
      </div>
    )

    if (hasDocument())
      return createPortal(maskNode, document.body)
    return maskNode
  },
)
