import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import type { NeonCue } from './neon-text-engine'
import { createFrameLoop, hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import {
  approach,
  createRng,
  faultCue,
  faultyTubes,
  hashText,
  ignitionPlan,
  proximity,
  shutdownCue,
  signWords,
} from './neon-text-engine'
import { useMotionActivity } from './shared/motion'

export type TxNeonTextFlicker = 'none' | 'hum' | 'faulty'
export type TxNeonTextIgnition = 'stutter' | 'fade' | 'instant'
export type TxNeonTextTheme = 'auto' | 'light' | 'dark'

export interface TxNeonTextHandle {
  /** Strikes the tubes again from dark; does nothing while `powered` is false. */
  replay: () => void
  readonly element: HTMLElement | null
}

export interface TxNeonTextProps extends Omit<HTMLAttributes<HTMLElement>, 'color' | 'children'> {
  /** The text drawn as neon tubes. */
  text: string
  /** Tube colour, any CSS colour. Defaults to `--tx-color-primary`. */
  color?: string
  /** Whether the sign is switched on. @default true */
  powered?: boolean
  /** How the tubes come on. @default 'stutter' */
  ignition?: TxNeonTextIgnition
  /** What a lit sign does between switches. @default 'hum' */
  flicker?: TxNeonTextFlicker
  /** Indices of tubes that drop out under `flicker="faulty"`. */
  faultyGlyphs?: number[]
  /** Resting halo strength, 0-1. @default 0.45 */
  glow?: number
  /** Brighten tubes near a mouse/pen pointer. @default true */
  interactive?: boolean
  /** How far the pointer reaches, in em. @default 2.5 */
  reach?: number
  /** Spill light on the wall behind the text. @default true */
  backlight?: boolean
  /** Wall theme. @default 'auto' */
  theme?: TxNeonTextTheme
  /** Seed for stutter pattern; defaults to hash of `text`. */
  seed?: number
  /** Root element tag. @default 'span' */
  tag?: ElementType
  /** Accessible text; defaults to `text`. */
  ariaLabel?: string
  /** Fired when every tube has struck after powering on. */
  onIgnited?: () => void
  /** Fired when the last afterglow fades after powering off. */
  onExtinguished?: () => void
}

function readOpacity(el: HTMLElement | null): number {
  if (!el || !hasWindow())
    return 0
  const value = Number.parseFloat(getComputedStyle(el).opacity)
  return Number.isFinite(value) ? value : 0
}

function cueToKeyframes(cue: NeonCue): Keyframe[] {
  return cue.keyframes.map(({ offset, opacity }) => ({ offset, opacity }))
}

function playCue(el: HTMLElement, cue: NeonCue): Animation {
  return el.animate(cueToKeyframes(cue), {
    delay: cue.delay,
    duration: cue.duration,
    fill: 'both',
    easing: 'linear',
  })
}

export const TxNeonText = forwardRef<TxNeonTextHandle, TxNeonTextProps>((
  {
    text,
    color,
    powered = true,
    ignition = 'stutter',
    flicker = 'hum',
    faultyGlyphs,
    glow: glowProp = 0.45,
    interactive = true,
    reach = 2.5,
    backlight = true,
    theme = 'auto',
    seed: seedProp,
    tag: Tag = 'span',
    ariaLabel,
    onIgnited,
    onExtinguished,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const { present, reduced } = useMotionActivity(rootRef)

  const words = useMemo(() => signWords(text), [text])
  const seed = useMemo(() => seedProp ?? hashText(text), [seedProp, text])
  const glow = useMemo(() => Math.min(1, Math.max(0, Number.isFinite(glowProp) ? glowProp : 0.45)), [glowProp])

  const [lit, setLit] = useState(() => powered && ignition === 'instant')
  const [switching, setSwitching] = useState(false)

  const stateRef = useRef({
    driven: powered && ignition === 'instant',
    generation: 0,
    running: [] as Animation[],
    fault: undefined as Animation | undefined,
    faultTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    faultRng: createRng(seed + 1),
    onIgnited,
    onExtinguished,
    powered,
    ignition,
    reduced,
    present,
    seed,
    faultyGlyphs,
    glow,
    reach,
  })
  stateRef.current.onIgnited = onIgnited
  stateRef.current.onExtinguished = onExtinguished
  stateRef.current.powered = powered
  stateRef.current.ignition = ignition
  stateRef.current.reduced = reduced
  stateRef.current.present = present
  stateRef.current.seed = seed
  stateRef.current.faultyGlyphs = faultyGlyphs
  stateRef.current.glow = glow
  stateRef.current.reach = reach

  const getLights = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('.tx-neon-text__light') ?? [])
  const getHalos = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('.tx-neon-text__halo') ?? [])
  const getWall = () => rootRef.current?.querySelector<HTMLElement>('.tx-neon-text__backlight') ?? null

  const cancelRunning = useCallback(() => {
    const s = stateRef.current
    for (const animation of s.running)
      animation.cancel()
    s.running = []
    s.fault?.cancel()
    s.fault = undefined
  }, [])

  const announce = useCallback((on: boolean) => {
    if (on)
      stateRef.current.onIgnited?.()
    else
      stateRef.current.onExtinguished?.()
  }, [])

  const settle = useCallback((on: boolean, tell: boolean) => {
    const s = stateRef.current
    s.generation++
    cancelRunning()
    s.driven = on
    setLit(on)
    setSwitching(false)
    if (tell)
      announce(on)
  }, [announce, cancelRunning])

  const switchTo = useCallback(async (on: boolean, fromDark = false) => {
    const s = stateRef.current
    const root = rootRef.current
    const tubes = getLights()
    if (!root || s.ignition === 'instant' || s.reduced || typeof root.animate !== 'function') {
      settle(on, true)
      return
    }

    const gen = ++s.generation
    s.driven = on
    const levels = tubes.map(el => (fromDark ? 0 : readOpacity(el)))
    const wall = getWall()
    const wallLevel = fromDark ? 0 : readOpacity(wall)
    cancelRunning()
    setSwitching(true)

    if (on) {
      const plan = ignitionPlan(tubes.length, s.seed, s.ignition === 'fade' ? 'fade' : 'stutter', levels, wallLevel)
      s.running = tubes.map((el, i) => playCue(el, plan.glyphs[i] ?? shutdownCue(0)))
      if (wall)
        s.running.push(playCue(wall, plan.backlight))
    }
    else {
      s.running = tubes.map((el, i) => playCue(el, shutdownCue(levels[i] ?? 0)))
      if (wall)
        s.running.push(playCue(wall, shutdownCue(wallLevel)))
    }

    try {
      await Promise.all(s.running.map(animation => animation.finished))
    }
    catch {
      return
    }
    if (gen !== s.generation)
      return
    setLit(on)
    setSwitching(false)
    await Promise.resolve()
    if (gen !== s.generation)
      return
    cancelRunning()
    announce(on)
  }, [announce, cancelRunning, settle])

  useEffect(() => {
    const s = stateRef.current
    if (powered === s.driven)
      return
    if (present)
      void switchTo(powered)
    else if (!powered)
      settle(false, true)
  }, [powered, present, settle, switchTo])

  useEffect(() => {
    stateRef.current.faultRng = createRng(seed + 1)
  }, [seed])

  const faulting = flicker === 'faulty' && lit && !switching && present && !reduced

  useEffect(() => {
    const s = stateRef.current
    clearTimeout(s.faultTimer)
    s.faultTimer = undefined

    if (!faulting) {
      s.fault?.cancel()
      s.fault = undefined
      return
    }

    const scheduleNext = () => {
      s.faultTimer = setTimeout(() => {
        s.faultTimer = undefined
        const tubes = getLights()
        const candidates = faultyTubes(tubes.length, s.seed, s.faultyGlyphs)
        const el = tubes[candidates[Math.floor(s.faultRng() * candidates.length)] ?? -1]
        if (el && typeof el.animate === 'function' && !s.fault) {
          const cue = faultCue(s.faultRng)
          const animation = el.animate(cueToKeyframes(cue), { duration: cue.duration, easing: 'linear' })
          s.fault = animation
          animation.finished.then(() => {
            if (s.fault === animation)
              s.fault = undefined
          }, () => {})
        }
        scheduleNext()
      }, 2500 + s.faultRng() * 5500)
    }

    scheduleNext()
    return () => {
      clearTimeout(s.faultTimer)
      s.faultTimer = undefined
      s.fault?.cancel()
      s.fault = undefined
    }
  }, [faulting, text])

  // Pointer proximity halo brightening
  const pointerStateRef = useRef({
    pointer: null as { x: number, y: number } | null,
    centres: [] as { x: number, y: number }[],
    haloEls: [] as HTMLElement[],
    near: [] as number[],
    written: [] as string[],
    radius: 0,
    dirty: true,
  })

  const loopRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)
  if (!loopRef.current) {
    loopRef.current = createFrameLoop((dt) => {
      const root = rootRef.current
      if (!root)
        return false
      const p = pointerStateRef.current
      const s = stateRef.current
      if (p.dirty) {
        const box = root.getBoundingClientRect()
        p.centres = Array.from(root.querySelectorAll<HTMLElement>('.tx-neon-text__glyph'), (glyph) => {
          const rect = glyph.getBoundingClientRect()
          return { x: rect.left + rect.width / 2 - box.left, y: rect.top + rect.height / 2 - box.top }
        })
        p.haloEls = getHalos()
        p.radius = Math.max(0, s.reach) * (Number.parseFloat(getComputedStyle(root).fontSize) || 16)
        p.dirty = false
      }
      const box = root.getBoundingClientRect()
      let moving = false
      p.haloEls.forEach((el, i) => {
        const centre = p.centres[i]
        const target = p.pointer && centre
          ? proximity(Math.hypot(p.pointer.x - box.left - centre.x, p.pointer.y - box.top - centre.y), p.radius)
          : 0
        const value = s.reduced ? target : approach(p.near[i] ?? 0, target, dt)
        p.near[i] = value
        if (value !== target)
          moving = true
        const opacity = value > 0 ? (s.glow + (1 - s.glow) * value).toFixed(3) : ''
        if (p.written[i] !== opacity) {
          el.style.opacity = opacity
          p.written[i] = opacity
        }
      })
      return moving
    })
  }

  const tracking = interactive && powered && present

  useEffect(() => {
    const loop = loopRef.current!
    const p = pointerStateRef.current
    const forgetPointerLight = () => {
      loop.stop()
      for (const el of getHalos())
        el.style.opacity = ''
      p.near = []
      p.written = []
    }

    p.pointer = null
    p.dirty = true
    forgetPointerLight()

    if (!tracking || !hasWindow())
      return

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch')
        return
      p.pointer = { x: event.clientX, y: event.clientY }
      loop.start()
    }
    const onPointerOut = (event: PointerEvent) => {
      if (event.relatedTarget)
        return
      p.pointer = null
      loop.start()
    }
    const onBlur = () => {
      p.pointer = null
      loop.start()
    }
    const onScroll = () => {
      if (p.pointer)
        loop.start()
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerout', onPointerOut, { passive: true })
    window.addEventListener('blur', onBlur)
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerout', onPointerOut)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('scroll', onScroll, true)
      forgetPointerLight()
    }
  }, [tracking, text])

  useEffect(() => {
    const p = pointerStateRef.current
    p.dirty = true
    p.written = []
    if (p.pointer)
      loopRef.current?.start()
  }, [glow, reach])

  useEffect(() => {
    const root = rootRef.current
    if (!root || !hasWindow())
      return
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        pointerStateRef.current.dirty = true
      })
      ro.observe(root)
    }
    if (hasDocument()) {
      document.fonts?.ready.then(() => {
        pointerStateRef.current.dirty = true
      }, () => {})
    }
    return () => {
      ro?.disconnect()
    }
  }, [])

  useEffect(() => {
    const s = stateRef.current
    const loop = loopRef.current
    return () => {
      s.generation++
      cancelRunning()
      clearTimeout(s.faultTimer)
      loop?.stop()
    }
  }, [cancelRunning])

  const replay = useCallback(() => {
    const s = stateRef.current
    if (!s.powered)
      return
    if (!s.present) {
      settle(false, false)
      return
    }
    void switchTo(true, true)
  }, [settle, switchTo])

  useImperativeHandle(ref, () => ({
    replay,
    get element() {
      return rootRef.current
    },
  }), [replay])

  const rootStyle = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = { '--tx-neon-glow': String(glow) }
    if (color)
      vars['--tx-neon-tube'] = color
    return { ...vars, ...style } as CSSProperties
  }, [glow, color, style])

  return (
    <Tag
      ref={rootRef}
      {...rest}
      className={cn(
        'tx-neon-text',
        `tx-neon-text--${theme}`,
        {
          'is-lit': lit,
          'is-hum': flicker !== 'none' && lit && !switching && present,
        },
        className,
      )}
      style={rootStyle}
    >
      <span className="tx-neon-text__label">{ariaLabel ?? text}</span>
      <span className="tx-neon-text__sign" aria-hidden="true">
        {backlight ? <span className="tx-neon-text__backlight" /> : null}
        {words.map((word, wordIndex) => (
          <Fragment key={wordIndex}>
            <span className="tx-neon-text__word">
              {word.glyphs.map(glyph => (
                <span
                  key={glyph.index}
                  className="tx-neon-text__glyph"
                  style={{ '--tx-neon-i': glyph.index } as CSSProperties}
                >
                  <span className="tx-neon-text__glass">{glyph.char}</span>
                  <span className="tx-neon-text__light">
                    <span className="tx-neon-text__halo">{glyph.char}</span>
                    <span className="tx-neon-text__tube">{glyph.char}</span>
                  </span>
                </span>
              ))}
            </span>
            {word.ws}
          </Fragment>
        ))}
      </span>
    </Tag>
  )
})
TxNeonText.displayName = 'TxNeonText'
