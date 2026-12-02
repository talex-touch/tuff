import type { HTMLAttributes } from 'react'
import type { AsciiRipple } from './gradient-ascii/engine'
import type {
  GradientAsciiProps as GradientAsciiBaseProps,
  GradientAsciiClickEffect,
  GradientAsciiPreset,
  GradientAsciiShape,
  GradientAsciiTheme,
} from './gradient-ascii/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { GRADIENT_ASCII_PRESETS, parseColorList, renderGradientAscii } from './gradient-ascii/engine'
import { useReducedMotion } from './shared/motion'

export type TxGradientAsciiPreset = GradientAsciiPreset
export type TxGradientAsciiShape = GradientAsciiShape
export type TxGradientAsciiClickEffect = GradientAsciiClickEffect
export type TxGradientAsciiTheme = GradientAsciiTheme

export { GRADIENT_ASCII_PRESETS }

export interface TxGradientAsciiProps
  extends GradientAsciiBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: React.ReactNode
}

function detectSystemDark(): boolean {
  if (!hasDocument())
    return true
  const root = document.documentElement
  if (root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark')
    return true
  if (root.classList.contains('light') || root.getAttribute('data-theme') === 'light')
    return false
  return hasWindow() && window.matchMedia?.('(prefers-color-scheme: dark)').matches
}

export const TxGradientAscii = forwardRef<HTMLDivElement, TxGradientAsciiProps>((
  {
    preset = 'atmosphere',
    colors,
    shape = 'horizon',
    characters = ' .:-=+xX0S8#@',
    cellSize = 16,
    density = 0.82,
    glyphOpacity = 0.88,
    gradientOpacity = 0.85,
    glow = 0.28,
    flicker = 0.22,
    softness = 0.52,
    scale = 1,
    flow = 0.55,
    speed = 1,
    grain = 0.08,
    scrambleRadius = 0.14,
    clickEffect = 'wave',
    interactive = true,
    theme = 'dark',
    paused = false,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const isReducedMotion = useReducedMotion()
  const [systemDark, setSystemDark] = useState(detectSystemDark)
  const [isVisible, setIsVisible] = useState(true)
  const [isHidden, setIsHidden] = useState(() => (hasDocument() ? Boolean(document.hidden) : false))
  const [isFocused, setIsFocused] = useState(() => (hasDocument() && typeof document.hasFocus === 'function' ? document.hasFocus() : true))

  const resolvedDark = theme === 'dark' ? true : theme === 'light' ? false : systemDark
  const parsedColors = useMemo(() => parseColorList(colors, preset), [colors, preset])
  const pointerRef = useRef({ x: 0, y: 0, active: false })
  const ripplesRef = useRef<AsciiRipple[]>([])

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

    let mo: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      mo = new MutationObserver(() => setSystemDark(detectSystemDark()))
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      io?.disconnect()
      mo?.disconnect()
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
      renderGradientAscii(ctx, cssW, cssH, {
        colors: parsedColors,
        shape,
        characters,
        cellSize,
        density,
        glyphOpacity,
        gradientOpacity,
        glow,
        flicker,
        softness,
        scale,
        flow,
        grain,
        scrambleRadius,
        pointer: pointerRef.current,
        ripples: ripplesRef.current,
        timeSec: elapsed,
        isDark: resolvedDark,
        reducedMotion: isReducedMotion,
      })
    }

    draw()
    if (isPaused || typeof requestAnimationFrame === 'undefined')
      return

    const tick = (ts: number) => {
      if (lastTs === 0 || ts - lastTs >= FRAME_INTERVAL) {
        const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0
        lastTs = ts
        elapsed += dt * Math.max(0, speed)
        const rips = ripplesRef.current
        for (let i = rips.length - 1; i >= 0; i--) {
          rips[i]!.age += dt
          if (rips[i]!.age >= rips[i]!.duration)
            rips.splice(i, 1)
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
  }, [
    parsedColors,
    shape,
    characters,
    cellSize,
    density,
    glyphOpacity,
    gradientOpacity,
    glow,
    flicker,
    softness,
    scale,
    flow,
    speed,
    grain,
    scrambleRadius,
    resolvedDark,
    isReducedMotion,
    isPaused,
  ])

  return (
    <div
      {...rest}
      ref={setRootRef}
      className={cn('tx-gradient-ascii', resolvedDark ? 'is-dark' : 'is-light', isPaused && 'is-paused', className)}
      data-shape={shape}
      onPointerMove={(e) => {
        if (interactive && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          pointerRef.current.x = e.clientX - rect.left
          pointerRef.current.y = e.clientY - rect.top
          pointerRef.current.active = true
        }
        rest.onPointerMove?.(e)
      }}
      onPointerLeave={(e) => {
        pointerRef.current.active = false
        rest.onPointerLeave?.(e)
      }}
      onPointerDown={(e) => {
        if (interactive && clickEffect !== 'none' && !isReducedMotion && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          ripplesRef.current.push({
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            age: 0,
            duration: clickEffect === 'wave' ? 1.15 : 0.75,
            mode: clickEffect,
          })
          if (ripplesRef.current.length > 6)
            ripplesRef.current.shift()
        }
        rest.onPointerDown?.(e)
      }}
    >
      <canvas ref={canvasRef} className="tx-gradient-ascii__canvas" aria-hidden="true" />
      {children && <div className="tx-gradient-ascii__content">{children}</div>}
    </div>
  )
})

TxGradientAscii.displayName = 'TxGradientAscii'
export default TxGradientAscii
