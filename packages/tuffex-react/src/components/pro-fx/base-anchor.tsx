import type { Middleware, Placement } from '@floating-ui/dom'
import type { HoverBridgeBox } from '@talex-touch/tuffex-core'
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode } from 'react'
import type { TxCardBackground, TxCardProps, TxCardShadow, TxCardVariant } from '../TxCard'
import type { LiquidMetrics } from './base-anchor/base-anchor-liquid'
import { arrow, autoUpdate, computePosition, flip, offset as offsetMw, shift, size as sizeMw } from '@floating-ui/dom'
import { hasDocument, hasWindow, hoverBridgeAt } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../../hooks/useControllableState'
import { allocateZIndex } from '../../hooks/useDismissableLayer'
import { cn } from '../../utils/cn'
import { TxCard } from '../TxCard'
import {
  beadPinchRatio,
  beadSpanAt,
  createLiquidMetrics,
  geometryAt,
  itemOpacityAt,
  LIQUID_DEFAULTS,
  neckClipAt,
  resolveLiquidEase,
} from './base-anchor/base-anchor-liquid'
import { useReducedMotion } from './shared/motion'

export type TxBaseAnchorPlacement = Placement
export type TxBaseAnchorSurfaceMotionAdaptation = 'auto' | 'manual' | 'off'
export type TxBaseAnchorAnimationType = 'transfer' | 'boom' | 'opacity' | 'none' | 'drip' | 'bead' | 'expand'
export type TxBaseAnchorSide = 'top' | 'bottom' | 'left' | 'right'

export interface TxBaseAnchorExitGeometry {
  scale?: number
  distance?: number
  blur?: number
  opacity?: number
}

export interface TxBaseAnchorAnimationOptions {
  type?: TxBaseAnchorAnimationType
  closeType?: TxBaseAnchorAnimationType
  exit?: TxBaseAnchorExitGeometry
  duration?: number
  closeDuration?: number
  ease?: string
  closeEase?: string
  distance?: number
  scale?: number
  blur?: number
  opacity?: number
  gooBlur?: number
  gooThreshold?: number
  gooThresholdOffset?: number
  outlineColor?: string
  triggerRadius?: number
  seedHeight?: number
  itemSelector?: string
  beadPinch?: number
  beadVelocityRef?: number
}

export interface TxBaseAnchorVirtualReference {
  getBoundingClientRect: () => DOMRect
  contextElement?: Element
}

export interface TxBaseAnchorHandle {
  close: () => void
  toggle: () => void
  updatePosition: () => Promise<void>
  getPanelRect: () => DOMRect | null
  containsFloating: (target: Node) => boolean
  getSide: () => TxBaseAnchorSide
}

export interface TxBaseAnchorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Controlled open state. */
  open?: boolean
  /** Vue-compatible controlled open alias. */
  modelValue?: boolean
  /** Initial open state when uncontrolled. */
  defaultOpen?: boolean
  /** Called whenever the open state changes. */
  onOpenChange?: (open: boolean) => void
  onOpen?: () => void
  onClose?: () => void
  onFloatingEnter?: (event: MouseEvent<HTMLDivElement>) => void
  onFloatingLeave?: (event: MouseEvent<HTMLDivElement>) => void
  disabled?: boolean
  eager?: boolean
  placement?: TxBaseAnchorPlacement
  offset?: number
  width?: number
  minWidth?: number
  maxWidth?: number
  maxHeight?: number
  unlimitedHeight?: boolean
  matchReferenceWidth?: boolean
  referenceClass?: string
  virtualReference?: TxBaseAnchorVirtualReference
  disableFlip?: boolean
  animation?: TxBaseAnchorAnimationOptions
  useCard?: boolean
  panelVariant?: TxCardVariant
  /** Panel surface background. Defaults to `'refraction'` per TuffEx design rules. @default 'refraction' */
  panelBackground?: TxCardBackground
  panelShadow?: TxCardShadow
  panelRadius?: number
  panelPadding?: number
  panelCard?: Partial<TxCardProps>
  surfaceMotionAdaptation?: TxBaseAnchorSurfaceMotionAdaptation
  showArrow?: boolean
  arrowSize?: number
  keepAliveContent?: boolean
  closeOnClickOutside?: boolean
  closeOnEsc?: boolean
  toggleOnReferenceClick?: boolean
  hoverBridge?: boolean
  /** Trigger element(s) (Vue `#reference` slot). */
  reference?: ReactNode
  /** Panel body; accepts either ReactNode or a render function receiving `{ side }`. */
  children?: ReactNode | ((ctx: { side: TxBaseAnchorSide }) => ReactNode)
}

function fmt(value: number): string {
  return Number(value.toFixed(2)).toString()
}

function placementSide(p: Placement): TxBaseAnchorSide {
  const s = p.split('-')[0]
  if (s === 'top' || s === 'right' || s === 'bottom' || s === 'left')
    return s
  return 'bottom'
}

function readColorToken(token: string, fallback: string): string {
  if (!hasWindow() || !hasDocument())
    return fallback
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  return value || fallback
}

function isEventInside(e: Event, el: HTMLElement | null): boolean {
  if (!el)
    return false
  const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined
  if (path && path.length)
    return path.includes(el)
  const target = (e.target ?? null) as Node | null
  return Boolean(target && el.contains(target))
}

const PARKED_FLOATING_STYLE: CSSProperties = {
  position: 'fixed',
  left: 'auto',
  top: 'auto',
  right: '100%',
  bottom: '100%',
  transform: 'none',
  overflow: 'hidden',
  visibility: 'hidden',
}

export const TxBaseAnchor = forwardRef<TxBaseAnchorHandle, TxBaseAnchorProps>((
  {
    open: openProp,
    modelValue,
    defaultOpen = false,
    onOpenChange,
    onOpen,
    onClose,
    onFloatingEnter,
    onFloatingLeave,
    disabled = false,
    eager = false,
    placement = 'bottom-start',
    offset = 8,
    width = 0,
    minWidth = 0,
    maxWidth = 360,
    maxHeight = 420,
    unlimitedHeight = false,
    matchReferenceWidth = false,
    referenceClass,
    virtualReference,
    disableFlip = false,
    animation,
    useCard = true,
    panelVariant = 'plain',
    panelBackground = 'refraction',
    panelShadow = 'soft',
    panelRadius = 18,
    panelPadding = 10,
    panelCard,
    showArrow = false,
    arrowSize = 10,
    keepAliveContent = false,
    closeOnClickOutside = true,
    closeOnEsc = true,
    toggleOnReferenceClick = true,
    hoverBridge = false,
    reference,
    children,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/[^\w-]/g, '-')
  const liquidShapesId = `tx-ba-liquid-shapes-${uid}`
  const liquidGooId = `tx-ba-liquid-goo-${uid}`
  const liquidOutlineId = `tx-ba-liquid-outline-${uid}`
  const liquidMaskId = `tx-ba-liquid-mask-${uid}`

  const controlledOpen = typeof openProp === 'boolean' ? openProp : modelValue
  const callbacksRef = useRef({ onOpenChange, onOpen, onClose })
  callbacksRef.current = { onOpenChange, onOpen, onClose }

  const [open, setOpenRaw] = useControllableState<boolean>({
    value: controlledOpen,
    defaultValue: defaultOpen,
    onChange: (next) => {
      callbacksRef.current.onOpenChange?.(next)
      if (next)
        callbacksRef.current.onOpen?.()
      else
        callbacksRef.current.onClose?.()
    },
  })

  const setOpen = useCallback((next: boolean) => {
    if (disabled && next)
      return
    setOpenRaw(next)
  }, [disabled, setOpenRaw])

  const reducedMotion = useReducedMotion()
  const isUnlimitedHeight = unlimitedHeight || maxHeight <= 0
  const animType = animation?.type ?? 'expand'
  const usesLiquidMotion = (animType === 'drip' || animType === 'bead') && !isUnlimitedHeight
  const usesBeadMotion = animType === 'bead'

  const referenceRef = useRef<HTMLDivElement | null>(null)
  const floatingRef = useRef<HTMLDivElement | null>(null)
  const clipRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const arrowRef = useRef<HTMLSpanElement | null>(null)
  const liquidStageRef = useRef<HTMLDivElement | null>(null)
  const liquidPanelShapeRef = useRef<SVGRectElement | null>(null)
  const liquidShadowRef = useRef<HTMLDivElement | null>(null)
  const lastOpenedAtRef = useRef(0)
  const liquidRafRef = useRef(0)

  const [mounted, setMounted] = useState(open || eager)
  const [closedSettled, setClosedSettled] = useState(!open)
  const [zIndex, setZIndex] = useState(() => allocateZIndex())
  const [pos, setPos] = useState<{
    x: number
    y: number
    placement: Placement
    arrowX?: number
    arrowY?: number
    bridgeBox: HoverBridgeBox | null
  }>({
    x: 0,
    y: 0,
    placement,
    bridgeBox: null,
  })
  const [outlineSize, setOutlineSize] = useState({ w: 0, h: 0 })
  const [liquidRegion, setLiquidRegion] = useState({ x: 0, y: 0, w: 0, h: 0 })
  const [liquidTrigger, setLiquidTrigger] = useState({ x: 0, y: 0, w: 0, h: 0, r: 0 })
  const [liquidColors, setLiquidColors] = useState({
    outline: animation?.outlineColor ?? LIQUID_DEFAULTS.outlineColor,
    surface: '#fafafa',
  })

  const side = placementSide(pos.placement)
  const isParked = closedSettled && !open

  const syncOutlineSize = useCallback(() => {
    const el = contentRef.current
    if (!el) {
      setOutlineSize(prev => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }))
      return
    }
    const w = Math.max(0, el.offsetWidth)
    const h = Math.max(0, el.offsetHeight)
    setOutlineSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }))
  }, [])

  const updatePosition = useCallback(async () => {
    const refTarget = virtualReference ?? referenceRef.current
    const floating = floatingRef.current
    if (!refTarget || !floating)
      return

    const middlewares: Middleware[] = [
      offsetMw(offset),
      ...(disableFlip ? [] : [flip({ padding: 8 })]),
      shift({ padding: 8 }),
      sizeMw({
        padding: 8,
        apply({ rects, availableHeight, elements }) {
          const baseW = rects.reference.width
          const minW = Math.max(0, minWidth)
          const st = elements.floating.style
          st.width = ''
          st.minWidth = ''
          if (width > 0)
            st.width = `${width}px`
          else if (matchReferenceWidth)
            st.width = `${Math.max(baseW, minW)}px`
          else if (minW > 0)
            st.minWidth = `${minW}px`
          st.maxWidth = width > 0 ? '' : `${maxWidth}px`
          if (isUnlimitedHeight) {
            st.setProperty('--tx-ba-max-height', 'none')
          }
          else {
            const maxH = Math.max(0, Math.min(availableHeight, maxHeight))
            st.setProperty('--tx-ba-max-height', `${maxH}px`)
          }
        },
      }),
    ]
    if (showArrow && arrowRef.current)
      middlewares.push(arrow({ element: arrowRef.current, padding: 6 }))
    if (hoverBridge) {
      middlewares.push({
        name: 'hoverBridge',
        fn: state => ({ data: { box: hoverBridgeAt(state, true) } }),
      })
    }

    const result = await computePosition(refTarget, floating, {
      placement,
      strategy: 'absolute',
      middleware: middlewares,
    })

    const arrowData = result.middlewareData.arrow
    const bridgeData = (result.middlewareData as { hoverBridge?: { box?: HoverBridgeBox | null } }).hoverBridge
    setPos({
      x: result.x,
      y: result.y,
      placement: result.placement,
      arrowX: arrowData?.x,
      arrowY: arrowData?.y,
      bridgeBox: bridgeData?.box ?? null,
    })
    syncOutlineSize()
  }, [
    virtualReference,
    offset,
    disableFlip,
    minWidth,
    width,
    matchReferenceWidth,
    maxWidth,
    isUnlimitedHeight,
    maxHeight,
    showArrow,
    hoverBridge,
    placement,
    syncOutlineSize,
  ])

  // Open/close lifecycle & animations
  useEffect(() => {
    if (disabled && open) {
      setOpenRaw(false)
      return
    }
    if (open) {
      setMounted(true)
      setClosedSettled(false)
      setZIndex(allocateZIndex())
      lastOpenedAtRef.current = performance.now()
    }
  }, [open, disabled, setOpenRaw])

  useEffect(() => {
    cancelAnimationFrame(liquidRafRef.current)
    const clip = clipRef.current
    const content = contentRef.current

    if (!open) {
      if (!mounted)
        return
      if (reducedMotion || animType === 'none') {
        if (clip)
          clip.style.visibility = 'hidden'
        setClosedSettled(true)
        if (!keepAliveContent && !eager)
          setMounted(false)
        return
      }
      const closeDuration = Math.max(0, animation?.closeDuration ?? 160)
      if (content) {
        content.style.transition = `opacity ${closeDuration}ms ease-in, transform ${closeDuration}ms ease-in`
        content.style.opacity = '0'
        content.style.transform = animType === 'opacity' ? 'none' : 'scale(0.95)'
      }
      const timer = setTimeout(() => {
        if (clip)
          clip.style.visibility = 'hidden'
        if (content) {
          content.style.transition = ''
          content.style.opacity = ''
          content.style.transform = ''
        }
        setClosedSettled(true)
        if (!keepAliveContent && !eager)
          setMounted(false)
      }, closeDuration)
      return () => clearTimeout(timer)
    }

    // Open path
    if (clip)
      clip.style.visibility = 'visible'

    if (usesLiquidMotion && hasWindow() && content && floatingRef.current) {
      const refTarget = virtualReference ?? referenceRef.current
      const refRect = refTarget?.getBoundingClientRect()
      const floatRect = floatingRef.current.getBoundingClientRect()
      const panelW = Math.max(1, content.offsetWidth)
      const panelH = Math.max(1, content.offsetHeight)
      if (refRect) {
        const triggerX = refRect.left - floatRect.left
        const triggerY = refRect.top - floatRect.top
        const gooBlur = animation?.gooBlur ?? LIQUID_DEFAULTS.gooBlur
        const pad = Math.ceil(gooBlur * 3) + 2
        const minX = Math.min(0, triggerX) - pad
        const minY = Math.min(0, triggerY) - pad
        const maxX = Math.max(panelW, triggerX + refRect.width) + pad
        const maxY = Math.max(panelH, triggerY + refRect.height) + pad

        setLiquidTrigger({ x: triggerX, y: triggerY, w: refRect.width, h: refRect.height, r: animation?.triggerRadius ?? 8 })
        setLiquidRegion({ x: minX, y: minY, w: maxX - minX, h: maxY - minY })
        setLiquidColors({
          outline: animation?.outlineColor ?? readColorToken('--tx-border-color', LIQUID_DEFAULTS.outlineColor),
          surface: readColorToken('--tx-fill-color-lighter', '#fafafa'),
        })

        const metrics: LiquidMetrics = createLiquidMetrics({
          triggerTop: triggerY,
          triggerHeight: refRect.height,
          panelHeight: panelH,
          seedHeight: animation?.seedHeight ?? LIQUID_DEFAULTS.seedHeight,
        })

        const applyFrame = (p: number, velocity = 0) => {
          const geom = geometryAt(p, metrics)
          const span = usesBeadMotion
            ? beadSpanAt(panelW, animation?.beadPinch ?? LIQUID_DEFAULTS.beadPinch, beadPinchRatio(velocity, animation?.beadVelocityRef ?? LIQUID_DEFAULTS.beadVelocityRef))
            : { x: 0, width: panelW }
          const shape = liquidPanelShapeRef.current
          if (shape) {
            shape.setAttribute('y', String(geom.top))
            shape.setAttribute('height', String(geom.height))
            shape.setAttribute('x', String(span.x))
            shape.setAttribute('width', String(span.width))
          }
          const shadow = liquidShadowRef.current
          if (shadow) {
            shadow.style.top = `${geom.top - minY}px`
            shadow.style.height = `${geom.height}px`
            shadow.style.left = `${span.x - minX}px`
            shadow.style.width = `${span.width}px`
            shadow.style.opacity = String(Math.min(1, Math.max(0, (geom.top - (triggerY + refRect.height)) / 6)))
          }
          content.style.clipPath = neckClipAt(span.x)
          const items = Array.from(content.querySelectorAll<HTMLElement>(animation?.itemSelector ?? LIQUID_DEFAULTS.itemSelector))
          for (const el of items)
            el.style.opacity = String(itemOpacityAt(geom.bottom, el.offsetTop + el.offsetHeight))
          if (liquidStageRef.current)
            liquidStageRef.current.style.visibility = 'visible'
        }

        if (reducedMotion) {
          applyFrame(1, 0)
          content.style.clipPath = ''
        }
        else {
          const duration = animation?.duration ?? LIQUID_DEFAULTS.duration
          const ease = resolveLiquidEase(animation?.ease, LIQUID_DEFAULTS.ease)
          const start = performance.now()
          let lastP = 0
          let lastT = start
          const tick = (now: number) => {
            const t = Math.min(1, (now - start) / Math.max(1, duration))
            const p = ease(t)
            const dt = Math.max(0.001, (now - lastT) / Math.max(1, duration))
            const vel = Math.abs((p - lastP) / dt)
            lastP = p
            lastT = now
            applyFrame(p, vel)
            if (t < 1) {
              liquidRafRef.current = requestAnimationFrame(tick)
            }
            else {
              content.style.clipPath = ''
            }
          }
          liquidRafRef.current = requestAnimationFrame(tick)
        }
      }
      return () => cancelAnimationFrame(liquidRafRef.current)
    }

    if (content) {
      if (reducedMotion || animType === 'none') {
        content.style.transition = ''
        content.style.opacity = '1'
        content.style.transform = 'none'
      }
      else {
        const dur = animation?.duration ?? 200
        const startScale = animation?.scale ?? (animType === 'boom' ? 0.94 : animType === 'transfer' ? 0.92 : 0.88)
        content.style.opacity = String(animation?.opacity ?? 0)
        content.style.transform = animType === 'opacity' ? 'none' : `scale(${startScale})`
        const frame = requestAnimationFrame(() => {
          content.style.transition = `opacity ${dur}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${dur}ms cubic-bezier(0.22, 1, 0.36, 1)`
          content.style.opacity = '1'
          content.style.transform = 'none'
        })
        return () => cancelAnimationFrame(frame)
      }
    }
  }, [open, mounted, reducedMotion, animType, animation, keepAliveContent, eager, usesLiquidMotion, usesBeadMotion, virtualReference])

  // Auto-update floating position while open
  useEffect(() => {
    if (!open || !mounted)
      return
    const refTarget = virtualReference ?? referenceRef.current
    const floating = floatingRef.current
    if (!refTarget || !floating)
      return

    void updatePosition()

    if (virtualReference) {
      if (!hasWindow())
        return
      const onUpdate = () => void updatePosition()
      window.addEventListener('resize', onUpdate, { passive: true })
      window.addEventListener('scroll', onUpdate, { passive: true, capture: true })
      return () => {
        window.removeEventListener('resize', onUpdate)
        window.removeEventListener('scroll', onUpdate, true)
      }
    }

    return autoUpdate(refTarget, floating, () => {
      void updatePosition()
    })
  }, [open, mounted, virtualReference, updatePosition])

  // Outside click and Escape key handling
  useEffect(() => {
    if (!open || !hasDocument())
      return

    const handleOutside = (e: Event) => {
      if (!closeOnClickOutside)
        return
      if (performance.now() - lastOpenedAtRef.current < 60)
        return
      if (isEventInside(e, referenceRef.current) || isEventInside(e, floatingRef.current))
        return
      setOpen(false)
    }

    const handleEsc = (e: KeyboardEvent) => {
      if (!closeOnEsc || e.key !== 'Escape')
        return
      e.preventDefault()
      setOpen(false)
    }

    document.addEventListener('pointerdown', handleOutside, true)
    document.addEventListener('keydown', handleEsc, true)
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true)
      document.removeEventListener('keydown', handleEsc, true)
    }
  }, [open, closeOnClickOutside, closeOnEsc, setOpen])

  const close = useCallback(() => setOpen(false), [setOpen])
  const toggle = useCallback(() => {
    if (disabled)
      return
    if (!open)
      lastOpenedAtRef.current = performance.now()
    setOpen(!open)
  }, [disabled, open, setOpen])

  useImperativeHandle(ref, () => ({
    close,
    toggle,
    updatePosition,
    getPanelRect: () => clipRef.current?.getBoundingClientRect() ?? null,
    containsFloating: (target: Node) => Boolean(floatingRef.current?.contains(target)),
    getSide: () => side,
  }), [close, toggle, updatePosition, side])

  const outlinePath = useMemo(() => {
    if (!useCard || usesLiquidMotion)
      return ''
    const { w, h } = outlineSize
    if (!w || !h)
      return ''
    const r = Math.min(Math.max(0, panelRadius), w / 2, h / 2)
    const inset = 0.5
    const right = w - inset
    const bottom = h - inset
    const radius = Math.max(0, r - inset)
    return [
      `M ${fmt(inset + radius)} ${fmt(inset)}`,
      `L ${fmt(right - radius)} ${fmt(inset)}`,
      `Q ${fmt(right)} ${fmt(inset)} ${fmt(right)} ${fmt(inset + radius)}`,
      `L ${fmt(right)} ${fmt(bottom - radius)}`,
      `Q ${fmt(right)} ${fmt(bottom)} ${fmt(right - radius)} ${fmt(bottom)}`,
      `L ${fmt(inset + radius)} ${fmt(bottom)}`,
      `Q ${fmt(inset)} ${fmt(bottom)} ${fmt(inset)} ${fmt(bottom - radius)}`,
      `L ${fmt(inset)} ${fmt(inset + radius)}`,
      `Q ${fmt(inset)} ${fmt(inset)} ${fmt(inset + radius)} ${fmt(inset)}`,
    ].join(' ')
  }, [useCard, usesLiquidMotion, outlineSize, panelRadius])

  const arrowStyle = useMemo<CSSProperties>(() => {
    if (!showArrow || (pos.arrowX == null && pos.arrowY == null))
      return { display: 'none' }
    const staticSideMap = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' } as const
    const staticSide = staticSideMap[side]
    const half = Math.round(arrowSize / 2)
    return {
      'display': 'block',
      'position': 'absolute',
      '--tx-ba-arrow-size': `${arrowSize}px`,
      ...(pos.arrowX != null ? { left: `${pos.arrowX}px` } : {}),
      ...(pos.arrowY != null ? { top: `${pos.arrowY}px` } : {}),
      [staticSide]: `-${half}px`,
    } as CSSProperties
  }, [showArrow, pos.arrowX, pos.arrowY, side, arrowSize])

  const hoverBridgeStyle = useMemo<CSSProperties | null>(() => {
    if (!hoverBridge || !open || !pos.bridgeBox)
      return null
    const box = pos.bridgeBox
    return {
      left: `${fmt(box.left)}px`,
      top: `${fmt(box.top)}px`,
      width: `${fmt(box.width)}px`,
      height: `${fmt(box.height)}px`,
      clipPath: box.clipPath,
    }
  }, [hoverBridge, open, pos.bridgeBox])

  const renderedChildren = typeof children === 'function' ? children({ side }) : children

  const gooBlur = animation?.gooBlur ?? LIQUID_DEFAULTS.gooBlur
  const gooThreshold = animation?.gooThreshold ?? LIQUID_DEFAULTS.gooThreshold
  const gooThresholdOffset = animation?.gooThresholdOffset ?? LIQUID_DEFAULTS.gooThresholdOffset
  const gooMatrix = `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${gooThreshold} ${gooThresholdOffset}`

  const floatingNode = (mounted || open || eager) && hasDocument()
    ? createPortal(
        <div
          ref={floatingRef}
          {...rest}
          className={cn(
            'tx-base-anchor',
            {
              'is-open': open,
              'is-parked': isParked,
              'is-unlimited-height': isUnlimitedHeight,
              'is-liquid': usesLiquidMotion,
            },
            className,
          )}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate3d(${Math.round(pos.x)}px, ${Math.round(pos.y)}px, 0)`,
            ...style,
            ...(isParked ? PARKED_FLOATING_STYLE : {}),
            zIndex,
          }}
          onMouseEnter={onFloatingEnter}
          onMouseLeave={onFloatingLeave}
        >
          {hoverBridgeStyle
            ? <div className="tx-base-anchor__bridge" style={hoverBridgeStyle} aria-hidden="true" />
            : null}

          {usesLiquidMotion
            ? (
                <div
                  ref={liquidStageRef}
                  className="tx-base-anchor__liquid"
                  style={{
                    left: `${liquidRegion.x}px`,
                    top: `${liquidRegion.y}px`,
                    width: `${liquidRegion.w}px`,
                    height: `${liquidRegion.h}px`,
                  }}
                  aria-hidden="true"
                >
                  <div
                    ref={liquidShadowRef}
                    className="tx-base-anchor__liquid-shadow"
                    style={{ borderRadius: `${panelRadius}px` }}
                  />
                  <svg
                    className="tx-base-anchor__liquid-goo"
                    viewBox={`${liquidRegion.x} ${liquidRegion.y} ${liquidRegion.w} ${liquidRegion.h}`}
                    width={liquidRegion.w}
                    height={liquidRegion.h}
                  >
                    <defs>
                      <g id={liquidShapesId}>
                        <rect
                          x={liquidTrigger.x - 1}
                          y={liquidTrigger.y - 1}
                          width={liquidTrigger.w + 2}
                          height={liquidTrigger.h + 2}
                          rx={liquidTrigger.r + 1}
                          ry={liquidTrigger.r + 1}
                        />
                        <rect ref={liquidPanelShapeRef} rx={panelRadius} ry={panelRadius} />
                      </g>
                      <mask
                        id={liquidMaskId}
                        maskUnits="userSpaceOnUse"
                        x={liquidRegion.x}
                        y={liquidRegion.y}
                        width={liquidRegion.w}
                        height={liquidRegion.h}
                      >
                        <rect x={liquidRegion.x} y={liquidRegion.y} width={liquidRegion.w} height={liquidRegion.h} fill="#fff" />
                        <rect
                          x={liquidTrigger.x}
                          y={liquidTrigger.y}
                          width={liquidTrigger.w}
                          height={liquidTrigger.h}
                          rx={liquidTrigger.r}
                          ry={liquidTrigger.r}
                          fill="#000"
                        />
                      </mask>
                      <filter
                        id={liquidGooId}
                        filterUnits="userSpaceOnUse"
                        x={liquidRegion.x}
                        y={liquidRegion.y}
                        width={liquidRegion.w}
                        height={liquidRegion.h}
                        colorInterpolationFilters="sRGB"
                      >
                        <feGaussianBlur in="SourceGraphic" stdDeviation={gooBlur} result="blur" />
                        <feColorMatrix in="blur" type="matrix" values={gooMatrix} result="goo" />
                        <feFlood floodColor={liquidColors.surface} result="paint" />
                        <feComposite in="paint" in2="goo" operator="in" />
                      </filter>
                      <filter
                        id={liquidOutlineId}
                        filterUnits="userSpaceOnUse"
                        x={liquidRegion.x}
                        y={liquidRegion.y}
                        width={liquidRegion.w}
                        height={liquidRegion.h}
                        colorInterpolationFilters="sRGB"
                      >
                        <feGaussianBlur in="SourceGraphic" stdDeviation={gooBlur} result="blur" />
                        <feColorMatrix in="blur" type="matrix" values={gooMatrix} result="goo" />
                        <feMorphology in="goo" operator="erode" radius="1" result="eroded" />
                        <feComposite in="goo" in2="eroded" operator="out" result="ring" />
                        <feFlood floodColor={liquidColors.outline} result="ink" />
                        <feComposite in="ink" in2="ring" operator="in" />
                      </filter>
                    </defs>
                    <use href={`#${liquidShapesId}`} filter={`url(#${liquidGooId})`} mask={`url(#${liquidMaskId})`} />
                    <use href={`#${liquidShapesId}`} filter={`url(#${liquidOutlineId})`} />
                  </svg>
                </div>
              )
            : null}

          <div ref={clipRef} className="tx-base-anchor__clip" data-side={side}>
            <div ref={contentRef} className="tx-base-anchor__content">
              {usesLiquidMotion
                ? (
                    <div
                      className="tx-base-anchor__liquid-panel"
                      style={{ padding: `${panelPadding}px`, borderRadius: `${panelRadius}px` }}
                    >
                      {renderedChildren}
                    </div>
                  )
                : useCard
                  ? (
                      <TxCard
                        {...panelCard}
                        variant={panelVariant}
                        background={panelBackground}
                        shadow={panelShadow}
                        radius={panelRadius}
                        padding={panelPadding}
                        className={cn('tx-base-anchor__card', panelCard?.className)}
                      >
                        <div className="tx-base-anchor__body">{renderedChildren}</div>
                      </TxCard>
                    )
                  : renderedChildren}

              {useCard && outlinePath && !usesLiquidMotion
                ? (
                    <svg
                      className="tx-base-anchor__outline"
                      viewBox={`0 0 ${outlineSize.w} ${outlineSize.h}`}
                      aria-hidden="true"
                    >
                      <path className="tx-base-anchor__outline-path" d={outlinePath} />
                    </svg>
                  )
                : null}

              {showArrow && !usesLiquidMotion
                ? (
                    <span
                      ref={arrowRef}
                      className="tx-base-anchor__arrow"
                      data-side={side}
                      data-bg={panelBackground}
                      style={arrowStyle}
                      aria-hidden="true"
                    />
                  )
                : null}
            </div>
          </div>
        </div>,
        document.body,
      )
    : null

  return (
    <>
      <div
        ref={referenceRef}
        className={cn(
          'tx-base-anchor__reference',
          { 'is-virtual-reference': Boolean(virtualReference) },
          referenceClass,
        )}
        onClickCapture={() => {
          if (toggleOnReferenceClick)
            toggle()
        }}
      >
        {reference}
      </div>
      {floatingNode}
    </>
  )
})
TxBaseAnchor.displayName = 'TxBaseAnchor'
