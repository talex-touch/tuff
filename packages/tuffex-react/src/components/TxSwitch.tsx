import type { ButtonHTMLAttributes, CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useRef, useState } from 'react'
import { useControllableState } from '../hooks/useControllableState'
import { cn, mergeRefs } from '../utils/cn'
import { TxGlassSurface } from './pro-fx/glass-surface'

export type TxSwitchVariant = 'default' | 'blur' | 'glass' | 'refraction'
export type SwitchVariant = TxSwitchVariant
export type TxSwitchSize = 'small' | 'default' | 'large'

export interface TxSwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked?: boolean
  defaultChecked?: boolean
  disabled?: boolean
  loading?: boolean
  readOnly?: boolean
  size?: TxSwitchSize
  /** Surface material preset: `'default'` solid, `'blur'` frosted, `'glass'` crystal CSS glass, or `'refraction'` optical SVG lens. */
  variant?: TxSwitchVariant
  label?: ReactNode
  labelPlacement?: 'start' | 'end'
  ariaLabel?: string
  ariaLabelledby?: string
  onChange?: (checked: boolean) => void
}

interface SwitchGlassMetrics {
  trackWidth: number
  trackHeight: number
  thumbWidth: number
  thumbHeight: number
  thumbRadius: number
  inset: number
  travel: number
  bezel: number
  thickness: number
}

const SWITCH_GLASS_METRICS: Record<TxSwitchSize, SwitchGlassMetrics> = {
  small: {
    trackWidth: 44,
    trackHeight: 24,
    thumbWidth: 25,
    thumbHeight: 20,
    thumbRadius: 7,
    inset: 2,
    travel: 15,
    bezel: 4.5,
    thickness: 12,
  },
  default: {
    trackWidth: 52,
    trackHeight: 28,
    thumbWidth: 31,
    thumbHeight: 24,
    thumbRadius: 9,
    inset: 2,
    travel: 17,
    bezel: 5,
    thickness: 13,
  },
  large: {
    trackWidth: 62,
    trackHeight: 34,
    thumbWidth: 38,
    thumbHeight: 30,
    thumbRadius: 11,
    inset: 2,
    travel: 20,
    bezel: 5.5,
    thickness: 14,
  },
}

const RUBBERBAND_MAX_PX = 5
const RUBBERBAND_GIVE = 0.35

function readDarkMode(el: HTMLElement | null): boolean {
  let cursor: Element | null = el?.parentElement ?? null
  while (cursor) {
    const attr = cursor.getAttribute('data-theme')
    if (attr === 'dark')
      return true
    if (attr === 'light')
      return false
    if (cursor.classList.contains('dark'))
      return true
    if (cursor.classList.contains('light'))
      return false
    cursor = cursor.parentElement
  }
  if (hasDocument()) {
    const html = document.documentElement
    const attr = html.getAttribute('data-theme')
    if (attr === 'dark')
      return true
    if (attr === 'light')
      return false
    if (html.classList.contains('dark'))
      return true
    if (html.classList.contains('light'))
      return false
  }
  return false
}

function readReducedMotion(): boolean {
  return hasWindow()
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export const TxSwitch = forwardRef<HTMLButtonElement, TxSwitchProps>((
  {
    checked,
    defaultChecked = false,
    disabled = false,
    loading = false,
    readOnly = false,
    size = 'default',
    variant = 'default',
    label,
    labelPlacement = 'end',
    ariaLabel = 'Toggle',
    ariaLabelledby,
    onChange,
    onClick,
    onPointerDown,
    onPointerEnter,
    onPointerLeave,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const [isActive, setIsActive] = useControllableState({
    value: checked,
    defaultValue: defaultChecked,
    onChange,
  })

  const isLiquid = variant !== 'default'
  const isRefraction = variant === 'refraction'
  const metrics = SWITCH_GLASS_METRICS[size]
  const labelId = useId()
  const labelContent = children ?? label
  const hasLabel = labelContent !== undefined && labelContent !== null && labelContent !== ''
  const isBlocked = disabled || loading
  const isLiquidDisabled = !isLiquid || isBlocked || readOnly

  const effectiveAriaLabel = ariaLabelledby || hasLabel ? undefined : ariaLabel

  const rootRef = useRef<HTMLButtonElement | null>(null)
  const trackRef = useRef<HTMLSpanElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)

  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [dragProgress, setDragProgress] = useState(isActive ? 1 : 0)
  const [overshootPx, setOvershootPx] = useState(0)
  const [isDarkMode, setIsDarkMode] = useState(false)
  const [morphing, setMorphing] = useState(false)

  const suppressNextClickRef = useRef(false)
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const morphTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevActiveRef = useRef(isActive)
  const dragStateRef = useRef<{
    pointerId: number
    pendingTouch: boolean
    startX: number
    startY: number
    startProgress: number
    originActive: boolean
    dragging: boolean
    moved: boolean
    progress: number
  } | null>(null)

  useEffect(() => {
    if (!isLiquid) {
      setIsDarkMode(false)
      return
    }
    const sync = () => {
      const dark = readDarkMode(rootRef.current)
      setIsDarkMode(prev => (prev === dark ? prev : dark))
    }
    sync()
    if (typeof MutationObserver === 'undefined')
      return
    const targets = new Set<Element>()
    let cursor: Element | null = rootRef.current?.parentElement ?? null
    while (cursor) {
      targets.add(cursor)
      cursor = cursor.parentElement
    }
    if (hasDocument()) {
      if (document.documentElement)
        targets.add(document.documentElement)
      if (document.body)
        targets.add(document.body)
    }
    const observer = new MutationObserver(sync)
    for (const node of targets)
      observer.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [isLiquid])

  useEffect(() => {
    if (!isLiquid) {
      setMorphing(false)
      return
    }
    if (prevActiveRef.current === isActive)
      return
    prevActiveRef.current = isActive
    if (readReducedMotion()) {
      setMorphing(false)
      return
    }
    setMorphing(true)
    if (morphTimerRef.current !== null)
      clearTimeout(morphTimerRef.current)
    morphTimerRef.current = setTimeout(() => {
      morphTimerRef.current = null
      setMorphing(false)
    }, 220)
  }, [isActive, isLiquid])

  useEffect(() => {
    if (!isLiquidDisabled)
      return
    dragStateRef.current = null
    setHovered(false)
    setPressed(false)
    setDragging(false)
    setOvershootPx(0)
  }, [isLiquidDisabled])

  useEffect(() => () => {
    if (suppressTimerRef.current !== null)
      clearTimeout(suppressTimerRef.current)
    if (morphTimerRef.current !== null)
      clearTimeout(morphTimerRef.current)
  }, [])

  const resolveTravelPx = useCallback(() => {
    const fallback = metrics.travel
    const trackW = trackRef.current?.getBoundingClientRect().width ?? 0
    const thumbW = thumbRef.current?.getBoundingClientRect().width ?? 0
    if (trackW > 0 && thumbW > 0) {
      const measured = trackW - thumbW - metrics.inset * 2
      if (measured > 0)
        return measured
    }
    return fallback
  }, [metrics.inset, metrics.travel])

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(event)
    if (event.defaultPrevented || isLiquidDisabled)
      return
    if (event.isPrimary === false)
      return
    if (event.pointerType !== 'touch' && event.button !== 0)
      return
    if (event.pointerType === 'mouse' && event.ctrlKey)
      return

    const reduced = readReducedMotion()
    setPressed(true)
    const startProgress = isActive ? 1 : 0
    setDragProgress(startProgress)
    setOvershootPx(0)

    dragStateRef.current = {
      pointerId: event.pointerId,
      pendingTouch: event.pointerType === 'touch',
      startX: event.clientX,
      startY: event.clientY,
      startProgress,
      originActive: isActive,
      dragging: false,
      moved: false,
      progress: startProgress,
    }

    if (!hasWindow())
      return

    function cleanup() {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }

    function onMove(moveEvent: PointerEvent) {
      const state = dragStateRef.current
      if (!state || moveEvent.pointerId !== state.pointerId)
        return
      const dx = moveEvent.clientX - state.startX
      const dy = moveEvent.clientY - state.startY
      if (!state.dragging) {
        if (state.pendingTouch) {
          if (Math.abs(dx) < 5 && Math.abs(dy) < 5)
            return
          if (Math.abs(dy) > Math.abs(dx) * 1.15) {
            dragStateRef.current = null
            setPressed(false)
            setDragging(false)
            setOvershootPx(0)
            cleanup()
            return
          }
          state.pendingTouch = false
          state.dragging = true
          state.moved = true
          setDragging(true)
        }
        else {
          if (Math.abs(dx) < 3)
            return
          state.dragging = true
          state.moved = true
          setDragging(true)
        }
      }

      const travel = Math.max(1, resolveTravelPx())
      const raw = state.startProgress + dx / travel
      const clamped = Math.min(1, Math.max(0, raw))
      state.progress = clamped
      setDragProgress(clamped)

      if (!reduced) {
        const overscroll = raw < 0 ? raw * travel : raw > 1 ? (raw - 1) * travel : 0
        const rubber = overscroll === 0
          ? 0
          : Math.sign(overscroll) * RUBBERBAND_MAX_PX * Math.tanh((Math.abs(overscroll) * RUBBERBAND_GIVE) / RUBBERBAND_MAX_PX)
        setOvershootPx(rubber)
      }
    }

    function finish(cancelled: boolean) {
      const state = dragStateRef.current
      dragStateRef.current = null
      cleanup()
      setPressed(false)
      setDragging(false)
      setOvershootPx(0)

      if (!state || !state.dragging)
        return

      if (state.moved) {
        suppressNextClickRef.current = true
        if (suppressTimerRef.current !== null)
          clearTimeout(suppressTimerRef.current)
        suppressTimerRef.current = setTimeout(() => {
          suppressNextClickRef.current = false
          suppressTimerRef.current = null
        }, 0)
      }

      if (!cancelled) {
        const nextActive = state.progress >= 0.5
        if (nextActive !== state.originActive)
          setIsActive(nextActive)
      }
    }

    function onUp(upEvent: PointerEvent) {
      if (dragStateRef.current && upEvent.pointerId !== dragStateRef.current.pointerId)
        return
      finish(false)
    }

    function onCancel(cancelEvent: PointerEvent) {
      if (dragStateRef.current && cancelEvent.pointerId !== dragStateRef.current.pointerId)
        return
      finish(true)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  const handleClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick'] = (event) => {
    onClick?.(event)
    if (event.defaultPrevented || isBlocked || readOnly)
      return
    if (isLiquid && suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      if (suppressTimerRef.current !== null) {
        clearTimeout(suppressTimerRef.current)
        suppressTimerRef.current = null
      }
      return
    }
    setIsActive(!isActive)
  }

  const reducedMotion = isLiquid && readReducedMotion()
  const glassActive = isLiquid && !isBlocked && !readOnly && !reducedMotion && (pressed || dragging)

  const trackStyle: CSSProperties | undefined = isLiquid && dragging
    ? {
        backgroundColor: `color-mix(in srgb, var(--tuff-switch-active-color) ${Math.round(dragProgress * 100)}%, var(--tuff-switch-glass-track-color))`,
      }
    : undefined

  const thumbStyle: CSSProperties | undefined = isLiquid
    ? dragging
      ? {
          transform: `translate3d(${(dragProgress * resolveTravelPx() + overshootPx).toFixed(2)}px, 0, 0)`,
        }
      : {
          transition: reducedMotion ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }
    : undefined

  const bodyStyle: CSSProperties | undefined = isLiquid && !reducedMotion
    ? ({
        '--tx-glass-lift': glassActive ? '1' : hovered && !isBlocked && !readOnly ? '0.28' : '0',
        'scale': glassActive ? '1.24' : hovered && !isBlocked && !readOnly ? '1.05' : '1',
        'transition': 'scale 200ms cubic-bezier(0.22, 1, 0.36, 1)',
      } as CSSProperties)
    : undefined

  return (
    <button
      ref={mergeRefs(ref, rootRef)}
      type="button"
      role="switch"
      aria-checked={isActive}
      aria-disabled={isBlocked}
      aria-readonly={readOnly || undefined}
      aria-busy={loading || undefined}
      aria-label={effectiveAriaLabel}
      aria-labelledby={ariaLabelledby ?? (hasLabel ? labelId : undefined)}
      disabled={isBlocked}
      data-variant={variant}
      className={cn(
        'tuff-switch',
        {
          'is-active': isActive,
          'is-disabled': disabled,
          'is-loading': loading,
          'is-readonly': readOnly,
          'has-label': hasLabel,
          'tuff-switch--liquid': isLiquid,
          [`tuff-switch--${variant}`]: isLiquid,
          'is-dragging': isLiquid && dragging,
          'is-morphing': isLiquid && morphing,
          'is-dark': isLiquid && isDarkMode,
          [`tuff-switch--${size}`]: size !== 'default',
        },
        className,
      )}
      onPointerDown={handlePointerDown}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        if (isLiquid && event.pointerType !== 'touch' && !isBlocked && !readOnly)
          setHovered(true)
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        if (isLiquid)
          setHovered(false)
      }}
      onClick={handleClick}
      {...rest}
    >
      {hasLabel && labelPlacement === 'start' && (
        <span id={labelId} className="tuff-switch__label">{labelContent}</span>
      )}

      <span ref={trackRef} className="tuff-switch__track" style={trackStyle}>
        <span
          ref={thumbRef}
          className={cn('tuff-switch__thumb', { 'is-glass-active': glassActive })}
          style={thumbStyle}
        >
          {isLiquid && (
            <span className="tuff-switch__body" style={bodyStyle}>
              <span className={cn('tuff-switch__capsule', { 'is-hidden': glassActive })} />
              {isRefraction
                ? (
                    <TxGlassSurface
                      className={cn('tuff-switch__surface tuff-switch__glass', {
                        'is-active': glassActive,
                      })}
                      engine="lens"
                      width={metrics.thumbWidth}
                      height={metrics.thumbHeight}
                      borderRadius={metrics.thumbRadius}
                      bezel={metrics.bezel}
                      thickness={metrics.thickness}
                      ior={1.52}
                      refraction={1.35}
                      zoom={1.1}
                      dispersion={0.025}
                      rimLight={isDarkMode ? 0.65 : 0.45}
                      rimSaturation={1.15}
                      saturation={isDarkMode ? 1.14 : 1.08}
                      frost={0}
                      backgroundOpacity={0}
                      aria-hidden="true"
                    />
                  )
                : (
                    <span
                      className={cn('tuff-switch__surface', `tuff-switch__surface--${variant}`, {
                        'is-active': glassActive,
                      })}
                      aria-hidden="true"
                    />
                  )}
            </span>
          )}
        </span>
      </span>

      {hasLabel && labelPlacement === 'end' && (
        <span id={labelId} className="tuff-switch__label">{labelContent}</span>
      )}
    </button>
  )
})
