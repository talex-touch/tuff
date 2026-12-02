import type { CSSProperties, MouseEvent } from 'react'
import type { DrawConfig } from './draw'
import type { BotAvatarAttrs, BotAvatarProps, BotAvatarShading, BotAvatarState } from './types'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { cn, mergeRefs } from '../../../utils/cn'
import { autoInk, shade } from './color'
import { draw, OVERSCAN, RISE } from './draw'
import { restPose, Sim } from './engine'
import { warmPlastic } from './plastic'
import { botAvatarPresets, stateLabels } from './presets'
import { SHAPE_PARTS, SHAPE_PATHS } from './shapes'
import { pointer, subscribe } from './ticker'

const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export interface TxBotAvatarProps extends BotAvatarProps, Omit<BotAvatarAttrs, keyof BotAvatarProps> {}

function hashSeed(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++)
    h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return ((h >>> 0) % 1000) / 1000
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 1))
}

const pathCache = new Map<string, Path2D>()
function bodyPath(d: string): Path2D {
  let p = pathCache.get(d)
  if (!p) {
    p = new Path2D(d)
    pathCache.set(d, p)
  }
  return p
}

function isReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

export const TxBotAvatar = forwardRef<HTMLCanvasElement, TxBotAvatarProps>((
  {
    type = 'clover',
    face,
    state = 'default',
    size = 64,
    color,
    ink,
    brightness = 1,
    saturation = 1.5,
    speed = 1,
    paused = false,
    seed,
    shading = 'plastic',
    shadow = 0.35,
    highlight = 1.3,
    depth = 0.65,
    light = 265,
    rim = 0.5,
    spread = 1.55,
    interactive = true,
    theme = 'auto',
    turn = 1,
    whirl = 0,
    whirlSize = 1,
    whirlWidth = 1,
    whirlLength = 1,
    whirlTilt = 1,
    jumpHeight = 26,
    jumpTime = 0.68,
    jumpStretch = 1,
    jumpSpin = 1,
    jumpLean = 6,
    jumpEvery = 8,
    jumpLand = 0,
    jumpSquash = 1.15,
    jumpSquashTime = 0.37,
    jumpSquashEase = 'pulse',
    jumpGroundTime = 0.11,
    jumpGroundEase = 'pulse',
    jumpRiseTime = 0.33,
    jumpRiseEase = 'pulse',
    jumpClickSquashTime = 0.24,
    ariaLabel,
    className,
    style,
    onClick,
    ...rest
  },
  ref,
) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setCanvasRef = useMemo(() => mergeRefs<HTMLCanvasElement>(ref, canvasRef), [ref])

  const reactId = useId()
  const preset = botAvatarPresets[type] ?? botAvatarPresets.clover
  const faceKind = face ?? preset.face
  const picked = color ?? preset.color
  const body = brightness === 1 && saturation === 1
    ? picked
    : shade(
        picked,
        (Math.min(2, Math.max(0, brightness)) - 1) * 0.35,
        (Math.min(2, Math.max(0, saturation)) - 1) * 0.5,
      )
  const inkColor = ink ?? autoInk(body)
  const seedValue = Math.min(1, Math.max(0, seed ?? hashSeed(reactId)))
  const stateKey: BotAvatarState = state in stateLabels ? state : 'default'
  const frozen = paused || !(speed > 0)
  const shadingMode: BotAvatarShading = shading === true ? 'crisp' : shading === false ? 'flat' : shading
  const resolvedAriaLabel = ariaLabel ?? `${preset.label} bot, ${stateLabels[stateKey]}`

  const simRef = useRef<Sim | null>(null)
  const cfgRef = useRef<DrawConfig | null>(null)
  const cssSizeRef = useRef<number>(0)
  const latestRef = useRef({
    interactive,
    speed,
    size,
    stateKey,
    theme,
  })
  latestRef.current = { interactive, speed, size, stateKey, theme }

  const resolveTheme = (el: HTMLElement | null): 'dark' | 'light' => {
    const activeTheme = latestRef.current.theme
    if (activeTheme !== 'auto')
      return activeTheme
    const host = el?.closest('[data-theme], .dark, .light') as HTMLElement | null
    if (host) {
      const v = host.getAttribute('data-theme')
      if (v === 'dark' || v === 'light')
        return v
      if (host.classList.contains('dark'))
        return 'dark'
      if (host.classList.contains('light'))
        return 'light'
    }
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  }

  const paintRef = useRef<() => void>(() => {})
  paintRef.current = () => {
    const canvas = canvasRef.current
    const c = cfgRef.current
    if (!canvas || !c || !c.path)
      return
    const curSize = latestRef.current.size
    const px = canvas.clientWidth / OVERSCAN || cssSizeRef.current || (typeof curSize === 'number' ? curSize : 64)
    if (!px)
      return
    const dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1)
    const want = Math.round(px * OVERSCAN * dpr)
    if (canvas.width !== want || canvas.height !== want) {
      canvas.width = want
      canvas.height = want
    }
    cssSizeRef.current = px
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.dpr = dpr
    const pose = simRef.current ? simRef.current.pose : restPose(latestRef.current.stateKey)
    draw(ctx, px, pose, c)
  }

  useIsomorphicLayoutEffect(() => {
    if (!simRef.current)
      simRef.current = new Sim(seedValue, stateKey)
    else
      simRef.current.setState(stateKey)

    simRef.current.setTurn(clamp(turn, 0, 2))
    simRef.current.setJump({
      height: jumpHeight,
      time: Math.max(0.2, jumpTime),
      stretch: jumpStretch,
      spin: Math.max(0, Math.round(jumpSpin)),
      lean: jumpLean,
      every: jumpEvery,
      land: jumpLand,
      squash: jumpSquash,
      squashTime: Math.max(0.05, jumpSquashTime),
      squashEase: jumpSquashEase,
      groundTime: Math.max(0, jumpGroundTime),
      groundEase: jumpGroundEase,
      riseTime: Math.max(0.05, jumpRiseTime),
      riseEase: jumpRiseEase,
      clickSquashTime: Math.max(0.05, jumpClickSquashTime),
    })

    const nextCfg: DrawConfig = {
      path: typeof Path2D === 'undefined' ? (null as unknown as Path2D) : bodyPath(SHAPE_PATHS[type] ?? SHAPE_PATHS.clover),
      face: faceKind,
      faceX: preset.faceX,
      faceY: preset.faceY,
      faceScale: preset.faceScale,
      color: body,
      ink: inkColor,
      shading: shadingMode,
      shadow: clamp(shadow, 0, 2),
      highlight: clamp(highlight, 0, 2),
      depth: clamp(depth, 0.2, 2),
      light,
      rim: clamp(rim, 0, 2),
      spread: clamp(spread, 0.4, 2.5),
      typeKey: type,
      still: frozen || isReducedMotion(),
      whirl: {
        strength: clamp(whirl, 0, 2),
        size: clamp(whirlSize, 0.6, 1.6),
        width: clamp(whirlWidth, 0.4, 2),
        length: clamp(whirlLength, 0.4, 1.6),
        tilt: clamp(whirlTilt, 0.5, 1.8),
      },
      parts: typeof Path2D !== 'undefined' && SHAPE_PARTS[type] ? bodyPath(SHAPE_PARTS[type]) : undefined,
    }
    const canvas = canvasRef.current
    if (canvas)
      nextCfg.theme = resolveTheme(canvas)
    cfgRef.current = nextCfg

    if (isReducedMotion()) {
      if (canvas && nextCfg.path) {
        const px = canvas.clientWidth / OVERSCAN || cssSizeRef.current || (typeof size === 'number' ? size : 64)
        if (px) {
          cssSizeRef.current = px
          const dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1)
          canvas.width = canvas.height = Math.round(px * OVERSCAN * dpr)
          const ctx = canvas.getContext('2d')
          if (ctx) {
            nextCfg.dpr = dpr
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            draw(ctx, px, restPose(stateKey), nextCfg)
          }
        }
      }
      return
    }

    paintRef.current()
  })

  useEffect(() => {
    if (shadingMode !== 'plastic' || !cfgRef.current?.path)
      return
    const path = cfgRef.current.path
    const dev = (typeof size === 'number' ? size : 64) * Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1)
    const ric = (typeof requestIdleCallback === 'function'
      ? requestIdleCallback
      : (fn: () => void) => setTimeout(fn, 1)) as (fn: () => void) => number
    const id = ric(() => warmPlastic(type, path, dev, depth))
    return () => {
      if (typeof cancelIdleCallback === 'function')
        cancelIdleCallback(id)
      else
        clearTimeout(id)
    }
  }, [shadingMode, type, size, depth])

  useEffect(() => {
    if (frozen || isReducedMotion())
      return
    const canvas = canvasRef.current
    if (!canvas)
      return

    let unsub: (() => void) | null = null
    // Set on cleanup. disconnect() does not drop entries the observer has
    // already queued, so a late entry must not subscribe a stopped loop again.
    let disposed = false
    const REACH = 3

    const tick = (dt: number): void => {
      const s = simRef.current
      if (!s)
        return
      if (latestRef.current.interactive && !Number.isNaN(pointer.x)) {
        const r = canvas.getBoundingClientRect()
        const box = r.width / OVERSCAN || 1
        const dx = (pointer.x - (r.left + r.width / 2)) / box
        const dy = (pointer.y - (r.top + r.height / 2 + RISE * box)) / box
        const d = Math.hypot(dx, dy)
        const strength = d < 1 ? 1 : d > REACH ? 0 : 1 - (d - 1) / (REACH - 1)
        s.setPointer(dx / Math.max(1, d), dy / Math.max(1, d), strength)
      }
      else {
        s.setPointer(0, 0, 0)
      }
      s.update(dt * latestRef.current.speed)
      paintRef.current()
    }

    const run = (): void => {
      if (!unsub && !disposed)
        unsub = subscribe(tick)
    }
    const stop = (): void => {
      if (unsub) {
        unsub()
        unsub = null
      }
    }

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        const onScreen = entries[0]?.isIntersecting ?? true
        if (onScreen)
          run()
        else
          stop()
      })
      io.observe(canvas)
    }
    else {
      run()
    }

    return () => {
      disposed = true
      stop()
      io?.disconnect()
    }
  }, [frozen])

  const canvasStyle = useMemo<CSSProperties>(() => {
    const dim = typeof size === 'number' ? `${size * OVERSCAN}px` : `calc(${size} * ${OVERSCAN})`
    const pull = (k: number) => (typeof size === 'number' ? `${-size * k}px` : `calc(${size} * ${-k})`)
    const side = (OVERSCAN - 1) / 2
    return {
      display: 'inline-block',
      verticalAlign: 'middle',
      width: dim,
      height: dim,
      marginLeft: pull(side),
      marginRight: pull(side),
      marginTop: pull(side + RISE),
      marginBottom: pull(side - RISE),
      flex: 'none',
      ...style,
    }
  }, [size, style])

  const handleClick = (event: MouseEvent<HTMLCanvasElement>): void => {
    if (interactive && !frozen)
      simRef.current?.poke()
    onClick?.(event)
  }

  return (
    <canvas
      ref={setCanvasRef}
      className={cn('tx-bot-avatar', className)}
      data-bot-avatar={type}
      data-face={faceKind}
      data-state={stateKey}
      role="img"
      aria-label={resolvedAriaLabel}
      style={canvasStyle}
      onClick={handleClick}
      {...rest}
    />
  )
})

TxBotAvatar.displayName = 'TxBotAvatar'
