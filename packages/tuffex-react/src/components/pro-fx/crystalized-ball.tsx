import type { HTMLAttributes } from 'react'
import type { CrystalizedBallFrameConfig, DustPool } from './crystalized-ball/engine'
import type {
  CrystalizedBallProps as CrystalizedBallBaseProps,
  CrystalizedBallMotion,
  CrystalizedBallParticleShape,
  CrystalizedBallPreset,
  CrystalizedBallTheme,
} from './crystalized-ball/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import {
  createDustPool,
  CRYSTALIZED_BALL_PRESETS,
  parseBallHex,
  renderCrystalizedBall,
  stepDustPool,
} from './crystalized-ball/engine'
import { useReducedMotion } from './shared/motion'

export type TxCrystalizedBallPreset = CrystalizedBallPreset
export type TxCrystalizedBallMotion = CrystalizedBallMotion
export type TxCrystalizedBallParticleShape = CrystalizedBallParticleShape
export type TxCrystalizedBallTheme = CrystalizedBallTheme

export { CRYSTALIZED_BALL_PRESETS }

export interface TxCrystalizedBallProps
  extends CrystalizedBallBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'color' | 'children'> {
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

export const TxCrystalizedBall = forwardRef<HTMLDivElement, TxCrystalizedBallProps>((
  {
    preset = 'plasma',
    color,
    theme = 'dark',
    size = 0.72,
    strands,
    crackle,
    flares,
    glow,
    haze,
    sparks,
    particleCount,
    fill,
    motion,
    particleShape,
    depth,
    twinkle,
    speed = 1,
    dustSpeed = 1,
    sway,
    interactive = true,
    hoverStrength = 0.75,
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

  const presetCfg = CRYSTALIZED_BALL_PRESETS[preset] ?? CRYSTALIZED_BALL_PRESETS.plasma
  const resolvedDark = theme === 'dark' ? true : theme === 'light' ? false : systemDark
  const resolvedParticleCount = particleCount ?? presetCfg.particleCount
  const resolvedFill = fill ?? presetCfg.fill

  const pointerRef = useRef({ nx: 0, ny: 0, vx: 0, vy: 0, active: false })
  const poolRef = useRef<DustPool>(createDustPool(resolvedParticleCount, resolvedFill))

  useEffect(() => {
    poolRef.current = createDustPool(resolvedParticleCount, resolvedFill)
  }, [resolvedParticleCount, resolvedFill])

  const frameCfg = useMemo<CrystalizedBallFrameConfig>(() => ({
    color: parseBallHex(color, presetCfg.color),
    isDark: resolvedDark,
    size,
    strands: strands ?? presetCfg.strands,
    crackle: crackle ?? presetCfg.crackle,
    flares: flares ?? presetCfg.flares,
    glow: glow ?? presetCfg.glow,
    haze: haze ?? presetCfg.haze,
    sparks: sparks ?? presetCfg.sparks,
    fill: resolvedFill,
    motion: motion ?? presetCfg.motion,
    particleShape: particleShape ?? presetCfg.particleShape,
    depth: depth ?? presetCfg.depth,
    twinkle: twinkle ?? presetCfg.twinkle,
    speed,
    dustSpeed,
    sway: sway ?? presetCfg.sway,
    hoverStrength,
    pointer: pointerRef.current,
    reducedMotion: isReducedMotion,
  }), [
    color,
    presetCfg,
    resolvedDark,
    size,
    strands,
    crackle,
    flares,
    glow,
    haze,
    sparks,
    resolvedFill,
    motion,
    particleShape,
    depth,
    twinkle,
    speed,
    dustSpeed,
    sway,
    hoverStrength,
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

    const draw = (dt: number) => {
      const ctx = canvas.getContext('2d')
      if (!ctx)
        return
      const rect = host.getBoundingClientRect()
      const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || 300))
      const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || 300))
      const dpr = hasWindow() ? Math.min(2, window.devicePixelRatio || 1) : 1
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr)
        canvas.height = Math.round(cssH * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      stepDustPool(poolRef.current, dt, frameCfg, elapsed)
      pointerRef.current.vx *= 0.85
      pointerRef.current.vy *= 0.85
      renderCrystalizedBall(ctx, cssW, cssH, poolRef.current, frameCfg, elapsed)
    }

    draw(0)
    if (isPaused || typeof requestAnimationFrame === 'undefined')
      return

    const tick = (ts: number) => {
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0
      lastTs = ts
      elapsed += dt
      draw(dt)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId)
        cancelAnimationFrame(rafId)
    }
  }, [frameCfg, isPaused])

  return (
    <div
      {...rest}
      ref={setRootRef}
      className={cn('tx-crystalized-ball', resolvedDark ? 'is-dark' : 'is-light', isPaused && 'is-paused', className)}
      data-preset={preset}
      onPointerMove={(e) => {
        if (interactive && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          const orbR = Math.max(1, Math.min(rect.width, rect.height) * Math.max(0.25, Math.min(0.92, size)) * 0.5)
          const nx = (e.clientX - (rect.left + rect.width * 0.5)) / orbR
          const ny = (e.clientY - (rect.top + rect.height * 0.5)) / orbR
          pointerRef.current.vx = Math.max(-2.5, Math.min(2.5, (nx - pointerRef.current.nx) * 18))
          pointerRef.current.vy = Math.max(-2.5, Math.min(2.5, (ny - pointerRef.current.ny) * 18))
          pointerRef.current.nx = nx
          pointerRef.current.ny = ny
          pointerRef.current.active = true
        }
        rest.onPointerMove?.(e)
      }}
      onPointerLeave={(e) => {
        pointerRef.current.active = false
        pointerRef.current.vx = 0
        pointerRef.current.vy = 0
        rest.onPointerLeave?.(e)
      }}
    >
      <canvas ref={canvasRef} className="tx-crystalized-ball__canvas" aria-hidden="true" />
      {children && <div className="tx-crystalized-ball__overlay">{children}</div>}
    </div>
  )
})

TxCrystalizedBall.displayName = 'TxCrystalizedBall'
export default TxCrystalizedBall
