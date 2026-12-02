import type { HTMLAttributes } from 'react'
import type { PaperMesh } from './paper-crumple/engine'
import type {
  PaperCrumpleProps as PaperCrumpleBaseProps,
  PaperCrumpleImageFit,
  PaperCrumpleReleaseMode,
} from './paper-crumple/types'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { useReducedMotion } from '../pro-fx/shared/motion'
import { createPaperMesh, parsePaperHex, renderPaperCrumple } from './paper-crumple/engine'

export type TxPaperCrumpleReleaseMode = PaperCrumpleReleaseMode
export type TxPaperCrumpleImageFit = PaperCrumpleImageFit

export interface TxPaperCrumpleHandle {
  crumple: (amount?: number) => void
  reset: () => void
}

export interface TxPaperCrumpleProps
  extends PaperCrumpleBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'draggable'> {
  onCrumpleStart?: () => void
  onCrumpleEnd?: (amount: number) => void
  onRelease?: (amount: number) => void
}

export const TxPaperCrumple = forwardRef<TxPaperCrumpleHandle, TxPaperCrumpleProps>((
  {
    src,
    alt = 'Interactive crumple paper sheet',
    releaseMode = 'restore',
    crumpleAmount = 0.85,
    holdDuration = 0.55,
    releaseDuration = 0.42,
    creaseStrength = 0.22,
    foldDensity = 6,
    foldSharpness = 0.62,
    wrinkleDepth = 0.65,
    paperGrain = 0.08,
    roughness = 0.9,
    paperBack = '#f4f0e8',
    lightStrength = 1.75,
    lightAngle = -35,
    shadows = true,
    shadowOpacity = 0.18,
    draggable = true,
    dragTilt = 10,
    dropRadius = 140,
    returnToCenter = true,
    imageFit = 'contain',
    width = 320,
    height = 260,
    rotation = 0,
    foldSeed = 7,
    disabled = false,
    onCrumpleStart,
    onCrumpleEnd,
    onRelease,
    className,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const isReducedMotion = useReducedMotion()

  const [isHolding, setIsHolding] = useState(false)
  const [crumpleLevel, setCrumpleLevel] = useState(0)

  const meshRef = useRef<PaperMesh>(createPaperMesh(foldDensity, foldSeed))
  const imgRef = useRef<HTMLImageElement | null>(null)
  const stateRef = useRef({
    holding: false,
    crumple: 0,
    targetCrumple: 0,
    offsetX: 0,
    offsetY: 0,
    targetOffsetX: 0,
    targetOffsetY: 0,
    tiltX: 0,
    tiltY: 0,
    targetTiltX: 0,
    targetTiltY: 0,
    dragStartX: 0,
    dragStartY: 0,
    originOffsetX: 0,
    originOffsetY: 0,
    pointerId: null as number | null,
    rafId: 0,
    lastTs: 0,
  })

  const parsedPaperBack = useMemo(() => parsePaperHex(paperBack, { r: 244, g: 240, b: 232 }), [paperBack])

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current
    const host = rootRef.current
    if (!canvas || !host)
      return
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return
    const rect = host.getBoundingClientRect()
    const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || width + 80))
    const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || height + 80))
    const dpr = hasWindow() ? Math.min(2, window.devicePixelRatio || 1) : 1
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr)
      canvas.height = Math.round(cssH * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const st = stateRef.current
    renderPaperCrumple(ctx, cssW, cssH, meshRef.current, {
      crumple: st.crumple,
      foldSharpness,
      wrinkleDepth,
      paperGrain,
      roughness,
      paperBack: parsedPaperBack,
      lightStrength,
      lightAngle,
      shadows,
      shadowOpacity,
      offsetX: st.offsetX,
      offsetY: st.offsetY,
      tiltX: st.tiltX,
      tiltY: st.tiltY,
      rotation,
      sheetWidth: width,
      sheetHeight: height,
      imageFit,
      image: imgRef.current,
    })
  }, [
    foldSharpness,
    wrinkleDepth,
    paperGrain,
    roughness,
    parsedPaperBack,
    lightStrength,
    lightAngle,
    shadows,
    shadowOpacity,
    rotation,
    width,
    height,
    imageFit,
  ])

  const kickAnimation = useCallback(() => {
    const st = stateRef.current
    if (isReducedMotion || typeof requestAnimationFrame === 'undefined') {
      st.crumple = st.targetCrumple
      st.offsetX = st.targetOffsetX
      st.offsetY = st.targetOffsetY
      st.tiltX = st.targetTiltX
      st.tiltY = st.targetTiltY
      setCrumpleLevel(st.crumple)
      drawNow()
      onCrumpleEnd?.(st.crumple)
      return
    }
    if (st.rafId)
      return
    st.lastTs = 0
    const tick = (ts: number) => {
      st.rafId = 0
      const dt = st.lastTs ? Math.min(0.05, (ts - st.lastTs) / 1000) : 1 / 60
      st.lastTs = ts
      const dur = st.holding ? Math.max(0.08, holdDuration) : Math.max(0.08, releaseDuration)
      const cRate = 1 - Math.exp((-dt * 4.2) / dur)
      const pRate = 1 - Math.exp(-dt * 12)

      st.crumple += (st.targetCrumple - st.crumple) * cRate
      st.offsetX += (st.targetOffsetX - st.offsetX) * pRate
      st.offsetY += (st.targetOffsetY - st.offsetY) * pRate
      st.tiltX += (st.targetTiltX - st.tiltX) * pRate
      st.tiltY += (st.targetTiltY - st.tiltY) * pRate

      const settled
        = Math.abs(st.crumple - st.targetCrumple) < 0.002
          && Math.abs(st.offsetX - st.targetOffsetX) < 0.25
          && Math.abs(st.offsetY - st.targetOffsetY) < 0.25
          && Math.abs(st.tiltX - st.targetTiltX) < 0.1
          && Math.abs(st.tiltY - st.targetTiltY) < 0.1

      if (settled) {
        st.crumple = st.targetCrumple
        st.offsetX = st.targetOffsetX
        st.offsetY = st.targetOffsetY
        st.tiltX = st.targetTiltX
        st.tiltY = st.targetTiltY
        setCrumpleLevel(st.crumple)
        drawNow()
        onCrumpleEnd?.(st.crumple)
        return
      }

      setCrumpleLevel(st.crumple)
      drawNow()
      st.rafId = requestAnimationFrame(tick)
    }
    st.rafId = requestAnimationFrame(tick)
  }, [isReducedMotion, holdDuration, releaseDuration, drawNow, onCrumpleEnd])

  const reset = useCallback(() => {
    const st = stateRef.current
    st.holding = false
    st.pointerId = null
    setIsHolding(false)
    st.targetCrumple = 0
    st.targetOffsetX = 0
    st.targetOffsetY = 0
    st.targetTiltX = 0
    st.targetTiltY = 0
    kickAnimation()
  }, [kickAnimation])

  const crumple = useCallback((amount = crumpleAmount) => {
    stateRef.current.targetCrumple = Math.max(0, Math.min(1, amount))
    kickAnimation()
  }, [crumpleAmount, kickAnimation])

  useImperativeHandle(ref, () => ({ crumple, reset }), [crumple, reset])

  useEffect(() => {
    meshRef.current = createPaperMesh(foldDensity, foldSeed)
    drawNow()
  }, [foldDensity, foldSeed, drawNow])

  useEffect(() => {
    if (!src || typeof Image === 'undefined') {
      imgRef.current = null
      drawNow()
      return
    }
    let alive = true
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (alive) {
        imgRef.current = img
        drawNow()
      }
    }
    img.onerror = () => {
      if (alive) {
        imgRef.current = null
        drawNow()
      }
    }
    img.src = src
    return () => {
      alive = false
    }
  }, [src, drawNow])

  useEffect(() => {
    drawNow()
    const st = stateRef.current
    return () => {
      if (st.rafId) {
        cancelAnimationFrame(st.rafId)
        st.rafId = 0
      }
    }
  }, [drawNow])

  const startHold = () => {
    if (disabled)
      return
    const st = stateRef.current
    st.holding = true
    setIsHolding(true)
    st.targetCrumple = Math.max(0, Math.min(1, crumpleAmount))
    onCrumpleStart?.()
    kickAnimation()
  }

  const endHold = () => {
    const st = stateRef.current
    if (!st.holding)
      return
    st.holding = false
    setIsHolding(false)
    st.targetTiltX = 0
    st.targetTiltY = 0
    if (returnToCenter) {
      st.targetOffsetX = 0
      st.targetOffsetY = 0
    }
    if (releaseMode === 'restore')
      st.targetCrumple = 0
    else if (releaseMode === 'creased')
      st.targetCrumple = Math.max(0, Math.min(0.6, creaseStrength))
    else
      st.targetCrumple = Math.max(st.crumple, Math.max(0, Math.min(1, crumpleAmount)))
    onRelease?.(st.targetCrumple)
    kickAnimation()
  }

  return (
    <div
      {...rest}
      ref={rootRef}
      className={cn('tx-paper-crumple', isHolding && 'is-holding', disabled && 'is-disabled', className)}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label={alt}
      aria-pressed={isHolding || crumpleLevel > 0.1}
      aria-disabled={disabled ? true : undefined}
      data-crumple={crumpleLevel.toFixed(2)}
      onPointerDown={(e) => {
        if (!disabled) {
          const st = stateRef.current
          st.pointerId = e.pointerId
          st.dragStartX = e.clientX
          st.dragStartY = e.clientY
          st.originOffsetX = st.offsetX
          st.originOffsetY = st.offsetY
          ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
          startHold()
        }
        rest.onPointerDown?.(e)
      }}
      onPointerMove={(e) => {
        const st = stateRef.current
        if (st.holding && draggable && st.pointerId === e.pointerId) {
          const rawX = st.originOffsetX + (e.clientX - st.dragStartX)
          const rawY = st.originOffsetY + (e.clientY - st.dragStartY)
          const maxR = Math.max(0, dropRadius)
          const dist = Math.hypot(rawX, rawY)
          st.targetOffsetX = dist > maxR && maxR > 0 ? (rawX / dist) * maxR : rawX
          st.targetOffsetY = dist > maxR && maxR > 0 ? (rawY / dist) * maxR : rawY
          const lim = Math.max(0, Math.min(30, dragTilt))
          st.targetTiltY = Math.max(-lim, Math.min(lim, (rawX - st.offsetX) * 0.25))
          st.targetTiltX = Math.max(-lim, Math.min(lim, -(rawY - st.offsetY) * 0.25))
          kickAnimation()
        }
        rest.onPointerMove?.(e)
      }}
      onPointerUp={(e) => {
        if (stateRef.current.pointerId === e.pointerId) {
          stateRef.current.pointerId = null
          endHold()
        }
        rest.onPointerUp?.(e)
      }}
      onPointerCancel={(e) => {
        if (stateRef.current.pointerId === e.pointerId) {
          stateRef.current.pointerId = null
          endHold()
        }
        rest.onPointerCancel?.(e)
      }}
      onKeyDown={(e) => {
        if (!disabled) {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault()
            if (!e.repeat)
              startHold()
          }
          else if (e.key === 'Escape') {
            e.preventDefault()
            reset()
          }
        }
        rest.onKeyDown?.(e)
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          endHold()
        }
        rest.onKeyUp?.(e)
      }}
    >
      <canvas ref={canvasRef} className="tx-paper-crumple__canvas" aria-hidden="true" />
    </div>
  )
})

TxPaperCrumple.displayName = 'TxPaperCrumple'
export default TxPaperCrumple
