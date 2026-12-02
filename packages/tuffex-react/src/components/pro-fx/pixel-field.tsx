import type { CSSProperties, HTMLAttributes, MouseEvent, PointerEvent } from 'react'
import type { PixelFieldPointerState, PixelFieldPulse, PixelFieldRuntimeState, PixelFieldStepConfig } from './pixel-field/engine'
import type {
  PixelFieldProps as PixelFieldBaseProps,
  PixelFieldHandle,
  PixelFieldInteraction,
  PixelFieldLabels,
  PixelFieldPalette,
  PixelFieldPaletteName,
  PixelFieldParticle,
  PixelFieldPreset,
  PixelFieldStage,
} from './pixel-field/types'
import { createFrameLoop, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { createPixelFieldRuntime, renderPixelFieldFrame } from './pixel-field/engine'
import {
  buildPaletteLut,
  PIXEL_FIELD_DARK_PALETTES,
  PIXEL_FIELD_LIGHT_PALETTES,
  resolvePixelFieldPalette,
} from './pixel-field/palettes'
import { buildPixelFieldParticles, loadImageBitmap, rasterizeTextBitmap } from './pixel-field/presets'
import { PIXEL_FIELD_DEFAULT_LABELS } from './pixel-field/types'
import { useMotionActivity } from './shared/motion'

export {
  buildPaletteLut as buildPixelFieldPaletteLut,
  buildPixelFieldParticles,
  createPixelFieldRuntime,
  loadImageBitmap as loadPixelFieldImageBitmap,
  PIXEL_FIELD_DARK_PALETTES,
  PIXEL_FIELD_DEFAULT_LABELS,
  PIXEL_FIELD_LIGHT_PALETTES,
  rasterizeTextBitmap as rasterizePixelFieldTextBitmap,
  renderPixelFieldFrame,
  resolvePixelFieldPalette,
}

export type {
  PixelFieldPointerState,
  PixelFieldPulse,
  PixelFieldRuntimeState,
  PixelFieldStepConfig,
  PixelFieldHandle as TxPixelFieldHandle,
  PixelFieldInteraction as TxPixelFieldInteraction,
  PixelFieldLabels as TxPixelFieldLabels,
  PixelFieldPalette as TxPixelFieldPalette,
  PixelFieldPaletteName as TxPixelFieldPaletteName,
  PixelFieldParticle as TxPixelFieldParticle,
  PixelFieldPreset as TxPixelFieldPreset,
  PixelFieldStage as TxPixelFieldStage,
}

export interface TxPixelFieldProps extends PixelFieldBaseProps, Omit<HTMLAttributes<HTMLDivElement>, 'onClick'> {
  onClick?: (event: MouseEvent<HTMLDivElement>) => void
  onPulse?: (payload: { nx: number, ny: number }) => void
}

export const TxPixelField = forwardRef<PixelFieldHandle, TxPixelFieldProps>((
  {
    preset = 'leaf',
    src,
    text,
    palette = 'emerald',
    stage = 'adaptive',
    pixelSize = 3,
    gap = 1.6,
    density = 1,
    speed = 1,
    animated = true,
    paused = false,
    interactive = true,
    interaction = 'coalesce',
    pointerRadius = 96,
    pointerStrength = 1,
    parallax = 1,
    rippleOnClick = true,
    aspectRatio,
    radius = 20,
    ariaLabel,
    labels,
    onPulse,
    onPointerEnter,
    onPointerMove,
    onPointerLeave,
    onClick,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const activity = useMotionActivity(rootRef, animated && !paused)

  const [hostDark, setHostDark] = useState(true)
  const [sizeState, setSizeState] = useState({ width: 320, height: 360 })
  const [customBitmap, setCustomBitmap] = useState<{ data: Uint8ClampedArray, width: number, height: number } | null>(null)
  const particleCountRef = useRef(0)

  const isDark = stage === 'obsidian' || hostDark
  const resolvedPalette = useMemo(() => resolvePixelFieldPalette(palette, isDark), [palette, isDark])
  const lut = useMemo(() => buildPaletteLut(resolvedPalette, isDark), [resolvedPalette, isDark])
  const resolvedLabels = useMemo(() => ({ ...PIXEL_FIELD_DEFAULT_LABELS, ...labels }), [labels])
  const computedAriaLabel = ariaLabel ?? resolvedLabels.stage

  const rootStyle = useMemo<CSSProperties>(() => {
    const radiusValue = typeof radius === 'number' ? `${radius}px` : radius
    const next: Record<string, string | number> = {
      '--tx-pixel-field-radius': radiusValue,
    }
    if (aspectRatio !== undefined)
      next.aspectRatio = String(aspectRatio)
    if (stage === 'obsidian' && resolvedPalette.backdrop)
      next['--tx-pixel-field-obsidian-bg'] = resolvedPalette.backdrop
    return { ...next, ...style } as CSSProperties
  }, [radius, aspectRatio, stage, resolvedPalette.backdrop, style])

  const particlesRef = useRef<PixelFieldParticle[]>([])
  const runtimeRef = useRef<PixelFieldRuntimeState>(createPixelFieldRuntime())
  const pointerRef = useRef<PixelFieldPointerState>({ x: 0, y: 0, nx: 0, ny: 0, vx: 0, vy: 0, inside: false })
  const lastPointerTimeRef = useRef(0)
  const dprRef = useRef(1)
  const bitmapReqRef = useRef(0)

  const latestRef = useRef({
    preset,
    pixelSize,
    gap,
    density,
    speed,
    animated,
    paused,
    interactive,
    interaction,
    pointerRadius,
    pointerStrength,
    parallax,
    isDark,
    lut,
    width: sizeState.width,
    height: sizeState.height,
    reduced: activity.reduced,
    active: activity.active,
    customBitmap,
    onPulse,
  })
  latestRef.current = {
    preset,
    pixelSize,
    gap,
    density,
    speed,
    animated,
    paused,
    interactive,
    interaction,
    pointerRadius,
    pointerStrength,
    parallax,
    isDark,
    lut,
    width: sizeState.width,
    height: sizeState.height,
    reduced: activity.reduced,
    active: activity.active,
    customBitmap,
    onPulse,
  }

  const paintOnce = useCallback((dt = 0) => {
    const canvas = canvasRef.current
    if (!canvas)
      return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvas.getContext('2d')
    }
    catch {
      ctx = null
    }
    if (!ctx)
      return
    const cur = latestRef.current
    renderPixelFieldFrame(ctx, particlesRef.current, cur.lut, runtimeRef.current, pointerRef.current, {
      width: cur.width,
      height: cur.height,
      dpr: dprRef.current,
      pixelSize: Math.max(1.5, cur.pixelSize),
      speed: Math.max(0.1, Math.min(3, cur.speed)),
      interactive: cur.interactive,
      interaction: cur.interaction,
      pointerRadius: Math.max(24, cur.pointerRadius),
      pointerStrength: Math.max(0, Math.min(2, cur.pointerStrength)),
      parallax: Math.max(0, Math.min(2, cur.parallax)),
      dark: cur.isDark,
      reduced: cur.reduced || !cur.animated || cur.paused,
    }, dt)
  }, [])

  const rebuild = useCallback(() => {
    const cur = latestRef.current
    const built = buildPixelFieldParticles({
      preset: cur.preset,
      width: cur.width,
      height: cur.height,
      pixelSize: Math.max(1.5, cur.pixelSize),
      gap: Math.max(0.5, cur.gap),
      density: cur.density,
      bitmap: cur.customBitmap,
    })
    particlesRef.current = built
    particleCountRef.current = built.length
    paintOnce(0)
  }, [paintOnce])

  const detectHostDark = useCallback(() => {
    if (!hasWindow())
      return
    let node: Element | null = rootRef.current
    while (node) {
      const attr = node.getAttribute('data-theme')
      if (attr === 'dark') {
        setHostDark(true)
        return
      }
      if (attr === 'light') {
        setHostDark(false)
        return
      }
      if (node.classList.contains('dark')) {
        setHostDark(true)
        return
      }
      if (node.classList.contains('light')) {
        setHostDark(false)
        return
      }
      node = node.parentElement
    }
    setHostDark(typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true)
  }, [])

  const framesRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)
  if (!framesRef.current) {
    framesRef.current = createFrameLoop((dt) => {
      if (!latestRef.current.active)
        return false
      pointerRef.current.vx *= Math.exp(-dt * 12)
      pointerRef.current.vy *= Math.exp(-dt * 12)
      paintOnce(dt)
      return true
    }, { firstStep: 0, maxStep: 0.05 })
  }

  useEffect(() => {
    const reqId = ++bitmapReqRef.current
    if (src && src.trim()) {
      void loadImageBitmap(src).then((bmp) => {
        if (reqId === bitmapReqRef.current)
          setCustomBitmap(bmp)
      })
    }
    else if (text && text.trim()) {
      const aspect = latestRef.current.width / Math.max(1, latestRef.current.height)
      setCustomBitmap(rasterizeTextBitmap(text, 160, aspect))
    }
    else {
      setCustomBitmap(null)
    }
  }, [src, text, sizeState.width, sizeState.height])

  useEffect(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    if (!root || !canvas || !hasWindow())
      return

    detectHostDark()

    const resizeCanvas = () => {
      dprRef.current = Math.min(2, window.devicePixelRatio || 1)
      const nextW = Math.max(80, Math.round(root.clientWidth || latestRef.current.width))
      const nextH = Math.max(80, Math.round(root.clientHeight || latestRef.current.height))
      const backingW = Math.max(1, Math.round(nextW * dprRef.current))
      const backingH = Math.max(1, Math.round(nextH * dprRef.current))
      if (canvas.width !== backingW)
        canvas.width = backingW
      if (canvas.height !== backingH)
        canvas.height = backingH
      setSizeState(prev => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }))
    }

    resizeCanvas()

    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(resizeCanvas)
      ro.observe(root)
    }

    let themeObserver: MutationObserver | undefined
    if (typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver(() => detectHostDark())
      for (let node: Element | null = root; node; node = node.parentElement)
        themeObserver.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    }

    let colorSchemeMq: MediaQueryList | undefined
    if (typeof window.matchMedia === 'function') {
      colorSchemeMq = window.matchMedia('(prefers-color-scheme: dark)')
      colorSchemeMq.addEventListener?.('change', detectHostDark)
    }

    return () => {
      ro?.disconnect()
      themeObserver?.disconnect()
      colorSchemeMq?.removeEventListener?.('change', detectHostDark)
      framesRef.current?.stop()
    }
  }, [detectHostDark])

  useEffect(() => {
    rebuild()
  }, [rebuild, preset, pixelSize, gap, density, sizeState.width, sizeState.height, customBitmap])

  useEffect(() => {
    paintOnce(0)
  }, [paintOnce, lut, stage, isDark])

  useEffect(() => {
    const loop = framesRef.current
    if (!loop)
      return
    if (activity.active) {
      loop.start()
    }
    else {
      loop.stop()
      paintOnce(0)
    }
    return () => {
      loop.stop()
    }
  }, [activity.active, activity.reduced, paintOnce])

  const pulse = useCallback((nx = 0.5, ny = 0.5) => {
    const clampedNx = Math.max(0, Math.min(1, nx))
    const clampedNy = Math.max(0, Math.min(1, ny))
    const cur = latestRef.current
    runtimeRef.current.pulses.push({
      x: clampedNx * cur.width,
      y: clampedNy * cur.height,
      age: 0,
      maxAge: 0.95,
      maxRadius: Math.hypot(cur.width, cur.height) * 0.85,
    })
    cur.onPulse?.({ nx: clampedNx, ny: clampedNy })
    if (!cur.active)
      paintOnce(0)
  }, [paintOnce])

  useImperativeHandle(ref, () => ({
    pulse,
    rebuild,
    get count() {
      return particleCountRef.current
    },
  }), [pulse, rebuild])

  const updatePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!interactive || !rootRef.current)
      return
    const rect = rootRef.current.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    const now = performance.now()
    const dt = lastPointerTimeRef.current > 0 ? Math.max(0.008, (now - lastPointerTimeRef.current) / 1000) : 1 / 60
    const p = pointerRef.current
    if (p.inside) {
      p.vx = Math.max(-1800, Math.min(1800, (x - p.x) / dt))
      p.vy = Math.max(-1800, Math.min(1800, (y - p.y) / dt))
    }
    p.x = x
    p.y = y
    p.nx = Math.max(-1, Math.min(1, (x / rect.width) * 2 - 1))
    p.ny = Math.max(-1, Math.min(1, (y / rect.height) * 2 - 1))
    p.inside = true
    lastPointerTimeRef.current = now
  }

  const handlePointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    onPointerEnter?.(event)
    updatePointer(event)
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(event)
    updatePointer(event)
  }

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    onPointerLeave?.(event)
    const p = pointerRef.current
    p.inside = false
    p.vx = 0
    p.vy = 0
    lastPointerTimeRef.current = 0
  }

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event)
    if (!interactive || !rippleOnClick || !rootRef.current)
      return
    const rect = rootRef.current.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    pulse((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height)
  }

  return (
    <div
      ref={rootRef}
      {...rest}
      className={cn(
        'tx-pixel-field',
        `tx-pixel-field--${stage}`,
        { 'is-interactive': interactive },
        className,
      )}
      style={rootStyle}
      data-preset={preset}
      data-stage={stage}
      data-interaction={interaction}
      data-motion-active={String(activity.active)}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
    >
      <canvas
        ref={canvasRef}
        className="tx-pixel-field__canvas"
        role="img"
        aria-label={computedAriaLabel}
      />
      {children !== undefined && children !== null
        ? <div className="tx-pixel-field__overlay">{children}</div>
        : null}
    </div>
  )
})
TxPixelField.displayName = 'TxPixelField'
