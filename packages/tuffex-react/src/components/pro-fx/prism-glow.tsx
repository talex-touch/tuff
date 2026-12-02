import type { CSSProperties, HTMLAttributes } from 'react'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { readPrefersReducedMotion } from './shared/motion'

export type TxPrismGlowPalette = 'spectrum' | 'accent'
export type TxPrismGlowPlacement = 'bottom' | 'top'

export interface TxPrismGlowCone {
  hue: number
  lightHue: number
  shift: number
  period: number
  phase: number
  breath: number
  size: number
}

export const PRISM_GLOW_CONES: readonly TxPrismGlowCone[] = [
  { hue: 350, lightHue: 350, shift: -40, period: 1.03, phase: -0.06, breath: 0.38, size: 1 },
  { hue: 95, lightHue: 300, shift: 60, period: 1.27, phase: -0.48, breath: 0.52, size: 0.9 },
  { hue: 205, lightHue: 205, shift: -20, period: 0.9, phase: -0.6, breath: 0.45, size: 1.05 },
  { hue: 300, lightHue: 95, shift: 40, period: 1.38, phase: -1.02, breath: 0.58, size: 0.85 },
  { hue: 150, lightHue: 150, shift: 20, period: 1.15, phase: -0.87, breath: 0.42, size: 0.95 },
  { hue: 258, lightHue: 258, shift: 0, period: 0.98, phase: -0.28, breath: 0.48, size: 1 },
]

export interface TxPrismGlowProps extends HTMLAttributes<HTMLDivElement> {
  /** Shows the glow. Turning it off fades the light layer out and unmounts it. @default true */
  active?: boolean
  /** Full spectrum, or hues derived from `--tx-color-primary`. @default 'spectrum' */
  palette?: TxPrismGlowPalette
  /** Edge the light rises from. @default 'bottom' */
  placement?: TxPrismGlowPlacement
  /** Opacity of the light layer, 0-1. @default 1 */
  intensity?: number
  /** Base flow period in seconds. @default 6 */
  duration?: number
  /** Retracts the light when the watched box grows taller by >8px. @default true */
  collapseOnGrow?: boolean
  /** Optional element whose height `collapseOnGrow` watches (defaults to root). */
  growTarget?: HTMLElement | null
}

const DEFAULT_DURATION = 6
const GROW_THRESHOLD_PX = 8
const FADE_LEAVE_MS = 450
const COLLAPSE_MS = 140

const CONE_STYLES: CSSProperties[] = PRISM_GLOW_CONES.map((cone, slot) => ({
  '--tx-pg-hue': cone.hue,
  '--tx-pg-hue-light': cone.lightHue,
  '--tx-pg-shift': cone.shift,
  '--tx-pg-period': cone.period,
  '--tx-pg-phase': cone.phase,
  '--tx-pg-breath': cone.breath,
  '--tx-pg-size': cone.size,
  '--tx-pg-slot': slot,
} as CSSProperties))

function paddingBoxHeight(entry: ResizeObserverEntry): number {
  const style = getComputedStyle(entry.target)
  const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
  return entry.contentRect.height + padding
}

export const TxPrismGlow = forwardRef<HTMLDivElement, TxPrismGlowProps>((
  {
    active = true,
    palette = 'spectrum',
    placement = 'bottom',
    intensity = 1,
    duration = DEFAULT_DURATION,
    collapseOnGrow = true,
    growTarget = null,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])
  const fieldRef = useRef<HTMLDivElement | null>(null)

  const [collapsed, setCollapsed] = useState(false)
  const [collapsing, setCollapsing] = useState(false)
  const [rendered, setRendered] = useState(active)
  const [leaving, setLeaving] = useState(false)
  const [pinnedHeight, setPinnedHeight] = useState<number | null>(null)

  const stateRef = useRef({
    active,
    collapsed,
    collapsing,
    collapseOnGrow,
    leaving,
    lastHeight: null as number | null,
    baseline: null as number | null,
    rootHeight: null as number | null,
    collapseHeight: null as number | null,
    leaveTimer: null as ReturnType<typeof setTimeout> | null,
  })
  stateRef.current.active = active
  stateRef.current.collapsed = collapsed
  stateRef.current.collapsing = collapsing
  stateRef.current.collapseOnGrow = collapseOnGrow
  stateRef.current.leaving = leaving

  const showField = active && !collapsed

  useEffect(() => {
    const s = stateRef.current
    if (!active)
      setCollapsed(false)
    else
      s.baseline = s.lastHeight
  }, [active])

  useEffect(() => {
    stateRef.current.baseline = stateRef.current.lastHeight
  }, [collapseOnGrow])

  useEffect(() => {
    const s = stateRef.current
    if (s.leaveTimer != null) {
      clearTimeout(s.leaveTimer)
      s.leaveTimer = null
    }

    if (showField) {
      setRendered(true)
      setLeaving(false)
      setPinnedHeight(null)
      return
    }

    if (!rendered)
      return

    const pinH = s.collapseHeight ?? s.rootHeight
    s.collapseHeight = null
    setPinnedHeight(pinH)
    setLeaving(true)

    const reduced = readPrefersReducedMotion()
    const waitMs = reduced ? 0 : (s.collapsing ? COLLAPSE_MS : FADE_LEAVE_MS)
    if (waitMs === 0) {
      setRendered(false)
      setLeaving(false)
      setCollapsing(false)
      setPinnedHeight(null)
      if (!s.active)
        s.baseline = null
      return
    }

    s.leaveTimer = setTimeout(() => {
      s.leaveTimer = null
      setRendered(false)
      setLeaving(false)
      setCollapsing(false)
      setPinnedHeight(null)
      if (!s.active)
        s.baseline = null
    }, waitMs)

    return () => {
      if (s.leaveTimer != null) {
        clearTimeout(s.leaveTimer)
        s.leaveTimer = null
      }
    }
  }, [showField, rendered])

  useEffect(() => {
    const s = stateRef.current
    s.lastHeight = null
    s.baseline = null
    s.rootHeight = null
    s.collapseHeight = null

    const root = rootRef.current
    const target = growTarget ?? root
    if (!root || !target || typeof ResizeObserver === 'undefined')
      return

    const handleHeight = (height: number): boolean => {
      s.lastHeight = height
      if (!s.collapseOnGrow)
        return false
      const lit = s.active && !s.collapsed
      const fading = s.leaving && !s.collapsing
      if (!lit && !fading)
        return false
      if (s.baseline === null) {
        s.baseline = height
        return false
      }
      if (height > s.baseline + GROW_THRESHOLD_PX) {
        s.collapsing = true
        setCollapsing(true)
        if (lit) {
          s.collapsed = true
          setCollapsed(true)
        }
        else if (s.leaveTimer != null) {
          clearTimeout(s.leaveTimer)
          s.leaveTimer = setTimeout(() => {
            s.leaveTimer = null
            setRendered(false)
            setLeaving(false)
            setCollapsing(false)
            setPinnedHeight(null)
            if (!s.active)
              s.baseline = null
          }, COLLAPSE_MS)
        }
        return lit
      }
      s.baseline = Math.min(s.baseline, height)
      return false
    }

    const observer = new ResizeObserver((entries) => {
      const heightBefore = s.rootHeight
      let targetHeight: number | undefined
      for (const entry of entries) {
        if (entry.target === target)
          targetHeight = entry.contentRect.height
        if (entry.target === root)
          s.rootHeight = paddingBoxHeight(entry)
      }
      if (targetHeight !== undefined && handleHeight(targetHeight))
        s.collapseHeight = heightBefore
    })

    if (target !== root)
      observer.observe(target)
    observer.observe(root, { box: 'border-box' })

    return () => {
      observer.disconnect()
    }
  }, [growTarget])

  const rootStyle = useMemo<CSSProperties>(() => {
    const numericIntensity = Number(intensity)
    const numericDuration = Number(duration)
    return {
      '--tx-prism-glow-intensity': String(Number.isFinite(numericIntensity) ? Math.min(1, Math.max(0, numericIntensity)) : 1),
      '--tx-prism-glow-duration': `${Number.isFinite(numericDuration) && numericDuration > 0 ? numericDuration : DEFAULT_DURATION}s`,
      ...style,
    } as CSSProperties
  }, [intensity, duration, style])

  const fieldStyle = useMemo<CSSProperties | undefined>(() => {
    if (pinnedHeight === null)
      return undefined
    return {
      top: '0px',
      bottom: 'auto',
      height: `${pinnedHeight}px`,
    }
  }, [pinnedHeight])

  return (
    <div
      ref={setRootRef}
      {...rest}
      className={cn(
        'tx-prism-glow',
        `tx-prism-glow--${palette}`,
        `tx-prism-glow--${placement}`,
        { 'is-collapsing': collapsing },
        className,
      )}
      style={rootStyle}
    >
      {rendered
        ? (
            <div
              ref={fieldRef}
              className={cn('tx-prism-glow__field', {
                'tx-prism-glow-leave-active': leaving,
                'tx-prism-glow-leave-to': leaving,
              })}
              style={fieldStyle}
              aria-hidden="true"
            >
              {CONE_STYLES.map((coneStyle, index) => (
                <span key={index} className="tx-prism-glow__cone" style={coneStyle}>
                  <span className="tx-prism-glow__beam" />
                  <span className="tx-prism-glow__rays" />
                </span>
              ))}
            </div>
          )
        : null}
      {children}
    </div>
  )
})
TxPrismGlow.displayName = 'TxPrismGlow'
