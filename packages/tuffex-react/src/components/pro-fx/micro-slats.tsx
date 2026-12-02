import type { CSSProperties, HTMLAttributes } from 'react'
import type { MicroSlatsFrameConfig, SlatTrailPoint } from './micro-slats/engine'
import type { MicroSlatsProps as MicroSlatsBaseProps, MicroSlatsPreset } from './micro-slats/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { MICRO_SLATS_PRESETS, parseSlatHex, renderMicroSlats } from './micro-slats/engine'
import { useReducedMotion } from './shared/motion'

export type TxMicroSlatsPreset = MicroSlatsPreset

export { MICRO_SLATS_PRESETS }

export interface TxMicroSlatsProps
  extends MicroSlatsBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'color' | 'children'> {
  children?: React.ReactNode
}

export const TxMicroSlats = forwardRef<HTMLDivElement, TxMicroSlatsProps>((
  {
    preset = 'swell',
    color = '#a855f7',
    glintColor = '#ffffff',
    backgroundColor = '#120f17',
    slatWidth = 10,
    slatHeight = 24,
    gap = 3,
    roundness = 0.75,
    scale,
    speed,
    direction,
    chop,
    stretch,
    glint,
    contrast,
    perspective,
    fog,
    interactive = true,
    cursorStrength = 1,
    cursorSize = 54,
    trail = 1.4,
    paused = false,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const isReducedMotion = useReducedMotion()
  const [isVisible, setIsVisible] = useState(true)
  const [isHidden, setIsHidden] = useState(() => (hasDocument() ? Boolean(document.hidden) : false))
  const [isFocused, setIsFocused] = useState(() => (hasDocument() && typeof document.hasFocus === 'function' ? document.hasFocus() : true))

  const presetCfg = MICRO_SLATS_PRESETS[preset] ?? MICRO_SLATS_PRESETS.swell
  const resolvedSpeed = speed ?? presetCfg.speed
  const trailRef = useRef<SlatTrailPoint[]>([])

  const frameCfg = useMemo<MicroSlatsFrameConfig>(() => ({
    color: parseSlatHex(color, { r: 168, g: 85, b: 247 }),
    glintColor: parseSlatHex(glintColor, { r: 255, g: 255, b: 255 }),
    slatWidth,
    slatHeight,
    gap,
    roundness,
    scale: scale ?? presetCfg.scale,
    direction: direction ?? presetCfg.direction,
    chop: chop ?? presetCfg.chop,
    stretch: stretch ?? presetCfg.stretch,
    glint: glint ?? presetCfg.glint,
    contrast: contrast ?? presetCfg.contrast,
    perspective: perspective ?? presetCfg.perspective,
    fog: fog ?? presetCfg.fog,
    cursorStrength,
    cursorSize,
    trailPoints: trailRef.current,
    reducedMotion: isReducedMotion,
  }), [
    color,
    glintColor,
    slatWidth,
    slatHeight,
    gap,
    roundness,
    scale,
    direction,
    chop,
    stretch,
    glint,
    contrast,
    perspective,
    fog,
    presetCfg,
    cursorStrength,
    cursorSize,
    isReducedMotion,
  ])

  const isPaused = paused || !isVisible || isHidden || !isFocused || isReducedMotion

  useEffect(() => {
    if (!hasWindow() || !hasDocument())
      return
    const onVis = () => setIsHidden(Boolean(document.hidden))
    const onFocus = () => setIsFocused(true)
    const onBlur = () => setIsFocused(false)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined' && rootRef.current) {
      io = new IntersectionObserver((entries) => {
        for (const entry of entries) setIsVisible(entry.isIntersecting)
      }, { rootMargin: '160px' })
      io.observe(rootRef.current)
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      io?.disconnect()
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const host = rootRef.current
    if (!canvas || !host)
      return

    let rafId = 0
    let lastTs = 0
    let elapsed = 0
    const FRAME_INTERVAL = 1000 / 30 - 2

    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!ctx)
        return
      const rect = host.getBoundingClientRect()
      const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || 320))
      const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || 220))
      const dpr = hasWindow() ? Math.min(2, window.devicePixelRatio || 1) : 1
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr)
        canvas.height = Math.round(cssH * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      renderMicroSlats(ctx, cssW, cssH, frameCfg, elapsed)
    }

    draw()
    if (isPaused || typeof requestAnimationFrame === 'undefined')
      return

    const tick = (ts: number) => {
      if (lastTs === 0 || ts - lastTs >= FRAME_INTERVAL) {
        const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0
        lastTs = ts
        elapsed += dt * Math.max(0, resolvedSpeed)
        const pts = trailRef.current
        for (let i = pts.length - 1; i >= 0; i--) {
          pts[i]!.age += dt
          if (pts[i]!.age >= pts[i]!.ttl)
            pts.splice(i, 1)
        }
        draw()
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId)
        cancelAnimationFrame(rafId)
    }
  }, [frameCfg, resolvedSpeed, isPaused])

  return (
    <div
      {...rest}
      ref={setRootRef}
      className={cn('tx-micro-slats', isPaused && 'is-paused', className)}
      data-preset={preset}
      style={{ ...style, '--tx-ms-bg': backgroundColor } as CSSProperties}
      onPointerMove={(e) => {
        if (interactive && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          trailRef.current.push({
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            age: 0,
            ttl: Math.max(0.2, trail),
          })
          if (trailRef.current.length > 24)
            trailRef.current.shift()
        }
        rest.onPointerMove?.(e)
      }}
    >
      <canvas ref={canvasRef} className="tx-micro-slats__canvas" aria-hidden="true" />
      {children && <div className="tx-micro-slats__content">{children}</div>}
    </div>
  )
})

TxMicroSlats.displayName = 'TxMicroSlats'
export default TxMicroSlats
