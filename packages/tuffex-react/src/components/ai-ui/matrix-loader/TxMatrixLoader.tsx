import type { HTMLAttributes } from 'react'
import type { MatrixLoaderBlendLayer } from './engine/renderer'
import type { MatrixLoaderProps, MatrixLoaderState } from './types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useRef } from 'react'
import { cn } from '../../../utils/cn'
import { useAutoTheme, useReducedMotion } from '../hooks'
import { easeInOutCubic } from './engine/math'
import { renderMatrixLoaderFrame, resolveInkRgba } from './engine/renderer'
import { MATRIX_LOADER_DEFAULT_LABELS, MATRIX_LOADER_SIZE_PX } from './types'

export interface TxMatrixLoaderProps extends MatrixLoaderProps, Omit<HTMLAttributes<HTMLSpanElement>, keyof MatrixLoaderProps> {}

export const TxMatrixLoader = forwardRef<HTMLSpanElement, TxMatrixLoaderProps>((
  {
    state = 'thinking',
    size = 'md',
    displaySize,
    era = 'oled',
    shape = 'quad',
    gridSize = 5,
    bulge = 1,
    taper = 1,
    fill = 1,
    speed = 1,
    intensity = 1,
    noise = 0,
    noiseFrequency = 1.4,
    fxStrength = 0.65,
    theme = 'auto',
    color,
    transitionDuration = 220,
    paused = false,
    time,
    label,
    labels,
    showLabel = false,
    className,
    ...rest
  },
  ref,
) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const offscreenRef = useRef<HTMLCanvasElement | null>(null)
  const prevStateRef = useRef<MatrixLoaderState>(state)
  const prevLayersRef = useRef<MatrixLoaderBlendLayer[]>([])
  const morphStartMsRef = useRef<number>(0)
  const lastPaintedSecRef = useRef<number | null>(null)

  const resolvedTheme = useAutoTheme(theme)
  const reduced = useReducedMotion()

  const pixelSize = typeof displaySize === 'number' && Number.isFinite(displaySize) && displaySize > 0
    ? Math.max(1, Math.round(displaySize))
    : (MATRIX_LOADER_SIZE_PX[size] ?? MATRIX_LOADER_SIZE_PX.md)

  const effectiveSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1
  const statusLabel = label ?? labels?.[state] ?? MATRIX_LOADER_DEFAULT_LABELS[state]

  useEffect(() => {
    const prev = prevStateRef.current
    prevStateRef.current = state
    const dur = Math.max(0, transitionDuration)
    if (prev && state !== prev && dur > 0 && !reduced && !paused && time === undefined) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : 0
      if (prevLayersRef.current.length > 0) {
        const rawProgress = Math.min(1, Math.max(0, (nowMs - morphStartMsRef.current) / dur))
        const curMix = easeInOutCubic(rawProgress)
        const merged = new Map<MatrixLoaderState, number>()
        for (const layer of prevLayersRef.current) {
          const w = layer.weight * (1 - curMix)
          if (w > 0.004)
            merged.set(layer.state, (merged.get(layer.state) ?? 0) + w)
        }
        if (curMix > 0.004)
          merged.set(prev, (merged.get(prev) ?? 0) + curMix)
        prevLayersRef.current = Array.from(merged, ([s, weight]) => ({ state: s, weight }))
      }
      else {
        prevLayersRef.current = [{ state: prev, weight: 1 }]
      }
      morphStartMsRef.current = nowMs
    }
    else {
      prevLayersRef.current = []
    }
  }, [state, transitionDuration, reduced, paused, time])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas)
      return

    const getOffscreen = (): HTMLCanvasElement | null => {
      if (!hasDocument())
        return null
      if (!offscreenRef.current)
        offscreenRef.current = document.createElement('canvas')
      return offscreenRef.current
    }

    const renderFrame = (explicitSec?: number): void => {
      const ctx = canvas.getContext('2d')
      if (!ctx)
        return

      const dpr = Math.min(2, (hasWindow() && window.devicePixelRatio) || 1)
      const targetW = Math.round(pixelSize * dpr)
      const targetH = Math.round(pixelSize * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }

      const dark = resolvedTheme === 'dark'
      const [ir, ig, ib, inkAlpha] = resolveInkRgba(color, dark)
      const inkRgb: readonly [number, number, number] = [ir, ig, ib]
      const nowMs = typeof performance !== 'undefined' ? performance.now() : 0
      const tSec = typeof explicitSec === 'number' && Number.isFinite(explicitSec)
        ? explicitSec
        : (nowMs / 1000) * effectiveSpeed
      lastPaintedSecRef.current = tSec

      const dur = Math.max(0, transitionDuration)
      let morphMix = 1
      if (prevLayersRef.current.length > 0 && dur > 0 && !reduced && !paused && time === undefined) {
        morphMix = Math.min(1, Math.max(0, (nowMs - morphStartMsRef.current) / dur))
        if (morphMix >= 1)
          prevLayersRef.current = []
      }
      else {
        prevLayersRef.current = []
      }

      renderMatrixLoaderFrame(
        ctx,
        canvas,
        pixelSize,
        dpr,
        tSec,
        {
          state,
          era,
          shape,
          gridSize,
          bulge,
          taper,
          fill,
          intensity,
          noise,
          noiseFrequency,
          fxStrength,
          dark,
          inkRgb,
          inkAlpha,
          prevLayers: prevLayersRef.current.length > 0 ? prevLayersRef.current : undefined,
          morphMix,
        },
        era === 'dither' || era === 'lcd' ? getOffscreen() : null,
      )
    }

    if (typeof time === 'number' && Number.isFinite(time)) {
      renderFrame(time * effectiveSpeed)
      return
    }

    if (reduced) {
      renderFrame(1.0)
      return
    }

    if (paused) {
      renderFrame(lastPaintedSecRef.current ?? undefined)
      return
    }

    let raf = 0
    let running = false
    // Set on cleanup. disconnect() does not drop entries the observer has
    // already queued, so a late entry must not restart a loop that was cleaned up.
    let disposed = false

    const stopLoop = (): void => {
      running = false
      cancelAnimationFrame(raf)
    }

    const loop = (): void => {
      renderFrame()
      if (running)
        raf = requestAnimationFrame(loop)
    }

    const start = (): void => {
      if (running || paused || reduced || time !== undefined || disposed)
        return
      running = true
      raf = requestAnimationFrame(loop)
    }

    renderFrame()

    let visible = true
    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([entry]) => {
        visible = Boolean(entry?.isIntersecting)
        if (visible && (!hasDocument() || document.visibilityState !== 'hidden'))
          start()
        else
          stopLoop()
      })
      io.observe(canvas)
    }

    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden')
        stopLoop()
      else if (visible)
        start()
    }
    if (hasDocument())
      document.addEventListener('visibilitychange', onVisibility)

    if (!io)
      start()

    return () => {
      disposed = true
      stopLoop()
      io?.disconnect()
      if (hasDocument())
        document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [
    state,
    pixelSize,
    era,
    shape,
    gridSize,
    bulge,
    taper,
    fill,
    effectiveSpeed,
    intensity,
    noise,
    noiseFrequency,
    fxStrength,
    color,
    paused,
    time,
    transitionDuration,
    resolvedTheme,
    reduced,
  ])

  return (
    <span
      ref={ref}
      className={cn('tx-matrix-loader', `tx-matrix-loader--${size}`, className)}
      data-state={state}
      data-era={era}
      role="status"
      aria-live="polite"
      aria-label={statusLabel}
      {...rest}
    >
      <canvas
        ref={canvasRef}
        className="tx-matrix-loader__canvas"
        aria-hidden="true"
        style={{ width: `${pixelSize}px`, height: `${pixelSize}px` }}
      />
      <span
        className={cn('tx-matrix-loader__label', { 'tx-matrix-loader__label--sr': !showLabel })}
      >
        {statusLabel}
      </span>
    </span>
  )
})

TxMatrixLoader.displayName = 'TxMatrixLoader'
