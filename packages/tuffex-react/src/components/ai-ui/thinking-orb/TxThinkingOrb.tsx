import type { CanvasHTMLAttributes } from 'react'
import type { OrbPalette, OrbSize, OrbState, OrbTheme, OrbVariant } from './types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../../utils/cn'
import { useAutoTheme, useReducedMotion } from '../hooks'
import { gradientInk, monoInk } from './engine/ink'
import { MODE_DRAWS } from './engine/registry'
import { resolvePalette } from './palettes'
import { DEFAULT_ORB_STATE, resolveOrbSize, resolveOrbState, resolvePreset } from './presets'
import { ORB_STATES } from './types'

export interface TxThinkingOrbProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'children'> {
  /** `'random'` draws a different orb on every mount — one per thought. @default 'random' */
  state?: OrbState | 'random'
  /** Preset geometry size; presets are hand-tuned for 20 and 64 only. @default 20 */
  size?: OrbSize
  /** Rendered CSS size in px. Defaults to `size`. */
  displaySize?: number
  /** @default 1 */
  speed?: number
  /** @default false */
  paused?: boolean
  /** @default 'auto' */
  theme?: OrbTheme
  /** `gradient` colours the dots with `palette`; depth shading is kept. @default 'mono' */
  variant?: OrbVariant
  /** Gradient stops, left → right; only read by `variant="gradient"`. */
  palette?: OrbPalette
  /** Accessible label. Defaults to an English label for the state. */
  label?: string
}

const LABELS: Record<OrbState, string> = {
  working: 'Working…',
  searching: 'Searching…',
  solving: 'Solving…',
  listening: 'Listening…',
  connecting: 'Connecting…',
  weaving: 'Weaving…',
  composing: 'Composing…',
  breathing: 'Thinking…',
  shaping: 'Shaping…',
}

export const TxThinkingOrb = forwardRef<HTMLCanvasElement, TxThinkingOrbProps>((
  {
    state = 'random',
    size = 20,
    displaySize,
    speed = 1,
    paused = false,
    theme = 'auto',
    variant = 'mono',
    palette,
    label,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setCanvasRef = useMemo(() => mergeRefs<HTMLCanvasElement>(ref, canvasRef), [ref])

  const [rolled] = useState<OrbState>(
    () => ORB_STATES[Math.floor(Math.random() * ORB_STATES.length)] ?? DEFAULT_ORB_STATE,
  )

  const resolvedState: OrbState = state === 'random' ? rolled : resolveOrbState(state)
  const presetSize: OrbSize = resolveOrbSize(size)
  const ariaLabel = label ?? LABELS[resolvedState]
  const sizeValue: unknown = size
  const rawSize = typeof sizeValue === 'number'
    ? sizeValue
    : typeof sizeValue === 'string' && sizeValue.trim() !== ''
      ? Number(sizeValue)
      : Number.NaN
  const fallbackCssSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : presetSize
  const cssSize = typeof displaySize === 'number' && Number.isFinite(displaySize) && displaySize > 0
    ? displaySize
    : fallbackCssSize
  const resolvedTheme = useAutoTheme(theme)
  const reduced = useReducedMotion()

  const paletteKey = typeof palette === 'string' || palette === undefined ? palette : palette.join('|')
  const paletteRef = useRef(palette)
  paletteRef.current = palette

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas)
      return

    const dark = resolvedTheme === 'dark'
    const dpr = Math.min(2, (hasWindow() && window.devicePixelRatio) || 1)
    canvas.width = Math.round(presetSize * dpr)
    canvas.height = Math.round(presetSize * dpr)

    const ctx = canvas.getContext('2d')
    if (!ctx)
      return

    const { mode, speed: baseSpeed, opts } = resolvePreset(resolvedState, presetSize)
    const draw = MODE_DRAWS[mode]
    const effSpeed = baseSpeed * (Number.isFinite(speed) ? speed : 1)
    const ink = variant === 'gradient'
      ? gradientInk(dark, presetSize, resolvePalette(paletteRef.current, resolvedState))
      : monoInk(dark)

    const frame = (tSec: number): void => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, presetSize, presetSize)
      draw(ctx, presetSize, tSec, ink, opts)
    }

    if (reduced) {
      frame(0.6)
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
      frame((performance.now() / 1000) * effSpeed)
      if (running)
        raf = requestAnimationFrame(loop)
    }

    const start = (): void => {
      if (running || paused || disposed)
        return
      running = true
      raf = requestAnimationFrame(loop)
    }

    frame((performance.now() / 1000) * effSpeed)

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
  }, [resolvedState, presetSize, resolvedTheme, speed, paused, variant, paletteKey, reduced])

  return (
    <canvas
      ref={setCanvasRef}
      className={cn('tx-thinking-orb', className)}
      role="img"
      aria-label={ariaLabel}
      style={{ width: `${cssSize}px`, height: `${cssSize}px`, ...style }}
      {...rest}
    />
  )
})

TxThinkingOrb.displayName = 'TxThinkingOrb'
