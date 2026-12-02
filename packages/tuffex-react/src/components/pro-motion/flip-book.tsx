import type { VelocityTracker } from '@talex-touch/tuffex-core'
import type { HTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import {
  createVelocityTracker,
  hasWindow,
  projectMomentum,
  rubberband,
  stepSpring,
} from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import {
  clamp,
  cssVars,
  MOTION_SPRING_PRESETS,
  resolveMotionTransition,
  useMotionActivity,
} from './_shared'

export interface FlipBookPage {
  id?: string | number
  title?: string
  src?: string
  alt?: string
  content?: string
}

export interface FlipBookSettings {
  padding: number
  imageRadius: number
  creaseOpacity: number
  paperColor: string
  shadowIntensity: number
}

export interface FlipBookLabels {
  previous?: string
  next?: string
  settings?: string
  padding?: string
  imageRadius?: string
  creaseOpacity?: string
  paperColor?: string
  shadowIntensity?: string
  intro?: string
}

export interface FlipBookSlotProps {
  page: FlipBookPage
  index: number
  side: 'left' | 'right' | 'front' | 'back'
}

export interface TxFlipBookHandle {
  previous: () => void
  next: () => void
  goTo: (index: number, direction?: 1 | -1) => void
  replayIntro: () => void
}

export interface TxFlipBookProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  pages: FlipBookPage[]
  value?: number
  modelValue?: number
  defaultValue?: number
  onValueChange?: (index: number) => void
  onChange?: (page: FlipBookPage, index: number) => void
  onSettingsChange?: (settings: FlipBookSettings) => void
  onFlipStart?: (from: number, to: number, direction: 1 | -1) => void
  onFlipEnd?: (index: number) => void
  mode?: 'book' | 'dither-book' | 'extracted-book'
  compact?: boolean
  settings?: Partial<FlipBookSettings>
  padding?: number
  imageRadius?: number
  creaseOpacity?: number
  paperColor?: string
  shadowIntensity?: number
  loop?: boolean
  controls?: boolean
  settingsPanel?: boolean
  intro?: boolean
  introFlips?: number
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  duration?: number
  size?: 'xs' | 'sm' | 'md' | 'lg'
  ariaLabel?: string
  labels?: FlipBookLabels
  renderPage?: (props: FlipBookSlotProps) => ReactNode
  empty?: ReactNode
}

interface FlipState {
  from: number
  to: number
  direction: 1 | -1
}

interface TurnState {
  progress: number
  velocity: number
  target?: 0 | 1
  spring?: { stiffness: number, damping: number }
  lift: boolean
}

interface DragState {
  pointerId: number
  x: number
  y: number
  moved: boolean
  spine: number
  page: number
  side: 1 | -1
  start: number
  span: number
  resume?: 0 | 1
  tracker: VelocityTracker
}

const DRAG_SLOP = 4
const FLICK = 100
const MAX_TURN_SPEED = 8

export const TxFlipBook = forwardRef<TxFlipBookHandle, TxFlipBookProps>((
  {
    pages,
    value,
    modelValue,
    defaultValue = 0,
    onValueChange,
    onChange,
    onSettingsChange,
    onFlipStart,
    onFlipEnd,
    mode = 'dither-book',
    compact = false,
    settings: settingsProp,
    padding,
    imageRadius,
    creaseOpacity,
    paperColor,
    shadowIntensity,
    loop = true,
    controls = true,
    settingsPanel = true,
    intro = false,
    introFlips = 10,
    animated = true,
    disabled = false,
    draggable = true,
    duration = 450,
    size = 'md',
    ariaLabel = 'Flip book',
    labels,
    renderPage,
    empty,
    className,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const leafRef = useRef<HTMLDivElement | null>(null)
  const bindingRef = useRef<HTMLDivElement | null>(null)
  const { active, reduced } = useMotionActivity(rootRef, animated)
  const extracted = mode === 'extracted-book'

  const normalize = useCallback((index: number) => {
    const count = pages.length
    if (!count || !Number.isFinite(index))
      return 0
    const rounded = Math.round(index)
    return loop ? ((rounded % count) + count) % count : Math.max(0, Math.min(count - 1, rounded))
  }, [loop, pages.length])

  const controlledIndex = value ?? modelValue
  const [localIndex, setLocalIndex] = useState(() => normalize(controlledIndex ?? defaultValue))
  const current = normalize(controlledIndex ?? localIndex)
  const [displayedIndex, setDisplayedIndex] = useState(current)
  const [flip, setFlip] = useState<FlipState | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [introRemaining, setIntroRemaining] = useState(intro ? introFlips : 0)

  const [bookSettings, setBookSettings] = useState<FlipBookSettings>(() => ({
    padding: padding ?? settingsProp?.padding ?? (compact ? 6 : extracted ? 14 : 10),
    imageRadius: imageRadius ?? settingsProp?.imageRadius ?? (compact ? 8 : extracted ? 32 : 20),
    creaseOpacity: creaseOpacity ?? settingsProp?.creaseOpacity ?? 11,
    paperColor: paperColor ?? settingsProp?.paperColor ?? 'var(--tx-bg-color-overlay, var(--tx-bg-color, #fff))',
    shadowIntensity: shadowIntensity ?? settingsProp?.shadowIntensity ?? (compact ? 10 : extracted ? 34 : 24),
  }))

  useEffect(() => {
    setBookSettings({
      padding: padding ?? settingsProp?.padding ?? (compact ? 6 : extracted ? 14 : 10),
      imageRadius: imageRadius ?? settingsProp?.imageRadius ?? (compact ? 8 : extracted ? 32 : 20),
      creaseOpacity: creaseOpacity ?? settingsProp?.creaseOpacity ?? 11,
      paperColor: paperColor ?? settingsProp?.paperColor ?? 'var(--tx-bg-color-overlay, var(--tx-bg-color, #fff))',
      shadowIntensity: shadowIntensity ?? settingsProp?.shadowIntensity ?? (compact ? 10 : extracted ? 34 : 24),
    })
  }, [compact, creaseOpacity, extracted, imageRadius, padding, paperColor, settingsProp, shadowIntensity])

  const copy = useMemo(() => ({
    previous: 'Previous',
    next: 'Next',
    settings: 'Book settings',
    padding: 'Image padding',
    imageRadius: 'Image radius',
    creaseOpacity: 'Crease opacity',
    paperColor: 'Paper color',
    shadowIntensity: 'Shadow intensity',
    intro: 'Replay opening',
    ...labels,
  }), [labels])

  const flipRef = useRef<FlipState | null>(null)
  flipRef.current = flip
  const directionRef = useRef<1 | -1>(1)
  const animationsRef = useRef<Animation[]>([])
  const turnRef = useRef<TurnState | undefined>(undefined)
  const dragRef = useRef<DragState | undefined>(undefined)
  const turnRafRef = useRef<number | undefined>(undefined)
  const turnTimeRef = useRef<number | undefined>(undefined)
  const introTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const suppressClickRef = useRef(false)
  const mountedRef = useRef(true)

  const clearIntroTimer = useCallback(() => {
    if (introTimerRef.current !== undefined) {
      clearTimeout(introTimerRef.current)
      introTimerRef.current = undefined
    }
  }, [])

  const stopTurn = useCallback(() => {
    if (turnRafRef.current !== undefined && hasWindow()) {
      window.cancelAnimationFrame(turnRafRef.current)
      turnRafRef.current = undefined
    }
    turnTimeRef.current = undefined
  }, [])

  const cancelAnimations = useCallback(() => {
    for (const anim of animationsRef.current) {
      anim.onfinish = null
      anim.cancel()
    }
    animationsRef.current = []
  }, [])

  const finishFlip = useCallback(() => {
    const state = flipRef.current
    if (!state)
      return
    cancelAnimations()
    const lift = turnRef.current?.lift ?? false
    const heading = turnRef.current ? (turnRef.current.target ?? dragRef.current?.resume ?? 0) : 1
    const settled = lift || !heading ? state.from : state.to
    stopTurn()
    turnRef.current = undefined
    leafRef.current?.style.removeProperty('transform')
    leafRef.current?.querySelectorAll<HTMLElement>('.tx-flip-book__shade').forEach(s => s.style.removeProperty('opacity'))
    setDisplayedIndex(settled)
    setFlip(null)
    flipRef.current = null
    if (!lift)
      onFlipEnd?.(settled)
  }, [cancelAnimations, onFlipEnd, stopTurn])

  const startFlip = useCallback((to: number, from: number, dir: 1 | -1) => {
    if (flipRef.current)
      finishFlip()
    clearIntroTimer()
    const nextFlip: FlipState = { from, to, direction: dir }
    flipRef.current = nextFlip
    setFlip(nextFlip)
    onFlipStart?.(from, to, dir)
  }, [clearIntroTimer, finishFlip, onFlipStart])

  // Run WAAPI leaf animation when a non-drag flip starts
  useEffect(() => {
    if (!flip || turnRef.current)
      return
    const element = leafRef.current
    if (!active || !element || typeof element.animate !== 'function') {
      finishFlip()
      return
    }
    const spring = resolveMotionTransition('smooth', false)
    const fastIntro = introRemaining > 0
    const effDuration = fastIntro ? (extracted ? 120 : 140) : duration
    const opts: KeyframeAnimationOptions = {
      duration: effDuration,
      easing: fastIntro ? 'linear' : spring.easing,
      fill: 'both',
    }
    const anim = element.animate(
      [
        { transform: `rotateY(${flip.direction === 1 ? 0 : -180}deg)` },
        { transform: `rotateY(${flip.direction === 1 ? -180 : 0}deg)` },
      ],
      opts,
    )
    const started: Animation[] = [anim]
    element.querySelectorAll<HTMLElement>('.tx-flip-book__shade').forEach((shade, idx) => {
      const startOp = (flip.direction === 1) === (idx === 0) ? 0 : 0.4
      started.push(shade.animate([{ opacity: startOp }, { opacity: 0.4 - startOp }], opts))
    })
    animationsRef.current = started
    anim.onfinish = () => {
      if (mountedRef.current)
        finishFlip()
    }
    return () => {
      for (const a of started) {
        a.onfinish = null
        a.cancel()
      }
    }
  }, [active, duration, extracted, finishFlip, flip, introRemaining])

  // Sync external value changes to flip
  useEffect(() => {
    if (current === displayedIndex && !flipRef.current)
      return
    if (turnRef.current?.target !== undefined)
      return
    const dir: 1 | -1 = current === normalize(displayedIndex + directionRef.current)
      ? directionRef.current
      : current > displayedIndex
        ? 1
        : -1
    startFlip(current, displayedIndex, dir)
  }, [current, displayedIndex, normalize, startFlip])

  const goTo = useCallback((index: number, requestedDirection?: 1 | -1) => {
    if (disabled || flipRef.current || !pages.length || !Number.isFinite(index))
      return
    const to = normalize(index)
    if (to === current)
      return
    const dir: 1 | -1 = requestedDirection ?? (to > current ? 1 : -1)
    directionRef.current = dir
    setLocalIndex(to)
    onValueChange?.(to)
    const pg = pages[to]
    if (pg)
      onChange?.(pg, to)
  }, [current, disabled, normalize, onChange, onValueChange, pages])

  const previous = useCallback(() => {
    clearIntroTimer()
    setIntroRemaining(0)
    goTo(current - 1, -1)
  }, [clearIntroTimer, current, goTo])

  const next = useCallback(() => {
    clearIntroTimer()
    setIntroRemaining(0)
    goTo(current + 1, 1)
  }, [clearIntroTimer, current, goTo])

  const replayIntro = useCallback(() => {
    if (disabled || !animated || reduced)
      return
    setIntroRemaining(introFlips)
  }, [animated, disabled, introFlips, reduced])

  useImperativeHandle(ref, () => ({ previous, next, goTo, replayIntro }), [goTo, next, previous, replayIntro])

  // Intro flip scheduler
  useEffect(() => {
    clearIntroTimer()
    if (!active || disabled || flip || introRemaining <= 0 || pages.length < 2)
      return
    const delayMs = introRemaining === introFlips ? (extracted ? 800 : 300) : (extracted ? 20 : 70)
    introTimerRef.current = setTimeout(() => {
      introTimerRef.current = undefined
      setIntroRemaining(r => Math.max(0, r - 1))
      const target = normalize(current + 1)
      if (target !== current)
        goTo(target, 1)
    }, delayMs)
    return clearIntroTimer
  }, [active, clearIntroTimer, current, disabled, extracted, flip, goTo, introFlips, introRemaining, normalize, pages.length])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearIntroTimer()
      stopTurn()
      cancelAnimations()
    }
  }, [cancelAnimations, clearIntroTimer, stopTurn])

  const paintTurn = useCallback(() => {
    const el = leafRef.current
    const st = flipRef.current
    const tr = turnRef.current
    if (!el || !st || !tr)
      return
    const lying = st.direction === 1 ? tr.progress : 1 - tr.progress
    el.style.transform = `rotateY(${-180 * lying}deg)`
    el.querySelectorAll<HTMLElement>('.tx-flip-book__shade').forEach((shade, idx) => {
      shade.style.opacity = String(0.4 * (idx === 0 ? lying : 1 - lying))
    })
  }, [])

  const releaseSpring = useCallback((flick: boolean) => {
    const nat = resolveMotionTransition('smooth', false).duration
    const omega = Math.sqrt(MOTION_SPRING_PRESETS.smooth.stiffness / MOTION_SPRING_PRESETS.smooth.mass) * (duration > 0 ? nat / duration : 1)
    return { stiffness: omega * omega, damping: 2 * (flick ? 0.8 : 1) * omega }
  }, [duration])

  const releaseTurn = useCallback((target: 0 | 1, velocity: number, flick: boolean) => {
    const st = flipRef.current
    const tr = turnRef.current
    if (!tr || !st)
      return
    tr.target = target
    tr.velocity = velocity
    tr.spring = releaseSpring(flick)
    const destination = target ? st.to : st.from
    if (!tr.lift && destination !== current) {
      directionRef.current = st.direction
      setLocalIndex(destination)
      onValueChange?.(destination)
      const pg = pages[destination]
      if (pg)
        onChange?.(pg, destination)
    }
    stopTurn()
    if (!active || !(duration > 0) || !hasWindow()) {
      finishFlip()
      return
    }
    const step = (time: number) => {
      turnRafRef.current = undefined
      const tState = turnRef.current
      if (!tState || tState.target === undefined)
        return
      const dt = turnTimeRef.current === undefined ? 1 / 60 : Math.min(0.1, Math.max(0, (time - turnTimeRef.current) / 1000))
      turnTimeRef.current = time
      const [prog, vel] = stepSpring(tState.progress, tState.velocity, tState.target, tState.spring ?? releaseSpring(false), dt)
      if (Math.abs(prog - tState.target) < 1e-3 || (tState.target === 1 ? prog > 1 : prog < 0)) {
        finishFlip()
        return
      }
      tState.progress = prog
      tState.velocity = vel
      paintTurn()
      turnRafRef.current = window.requestAnimationFrame(step)
    }
    turnRafRef.current = window.requestAnimationFrame(step)
  }, [active, current, duration, finishFlip, onChange, onValueChange, pages, paintTurn, releaseSpring, stopTurn])

  const endDrag = useCallback(() => {
    const st = dragRef.current
    dragRef.current = undefined
    setDragging(false)
    if (st && bindingRef.current?.hasPointerCapture?.(st.pointerId))
      bindingRef.current.releasePointerCapture(st.pointerId)
  }, [])

  const cancelDrag = useCallback(() => {
    const st = dragRef.current
    if (!st)
      return
    endDrag()
    if (!st.moved)
      return
    suppressClickRef.current = true
    releaseTurn(st.resume ?? 0, 0, false)
  }, [endDrag, releaseTurn])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggable || disabled || dragRef.current?.moved || event.button !== 0 || !event.isPrimary || !pages.length)
      return
    const bounds = bindingRef.current?.getBoundingClientRect()
    if (!bounds)
      return
    suppressClickRef.current = false
    const spine = bounds.left + bounds.width / 2
    const pageEl = (event.target as Element).closest('.tx-flip-book__page')
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      spine,
      page: bounds.width / 2,
      side: pageEl ? (pageEl.classList.contains('is-left') ? -1 : 1) : (event.clientX < spine ? -1 : 1),
      start: 0,
      span: Math.max(1, bounds.width),
      tracker: createVelocityTracker(),
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragRef.current
    if (!st || st.pointerId !== event.pointerId)
      return
    const begins = !st.moved
    if (begins) {
      const dx = Math.abs(event.clientX - st.x)
      const dy = Math.abs(event.clientY - st.y)
      if (Math.hypot(dx, dy) < DRAG_SLOP)
        return
      if (event.pointerType !== 'mouse' && dy > dx) {
        dragRef.current = undefined
        return
      }
      st.moved = true
      setDragging(true)
      clearIntroTimer()
      setIntroRemaining(0)
      if (!flipRef.current) {
        const to = displayedIndex + st.side
        const lift = pages.length < 2 || (!loop && (to < 0 || to >= pages.length))
        directionRef.current = st.side
        const nf: FlipState = { from: displayedIndex, to: lift ? to : normalize(to), direction: st.side }
        flipRef.current = nf
        setFlip(nf)
        turnRef.current = { progress: 0, velocity: 0, lift }
        if (!lift)
          onFlipStart?.(nf.from, nf.to, st.side)
        st.span = Math.max(1, 2 * Math.max(st.page / 3, Math.min(st.page, Math.abs(st.x - st.spine))))
      }
      else {
        cancelAnimations()
        stopTurn()
        const progress = clamp(turnRef.current?.progress ?? 0.5, 0, 1)
        st.resume = turnRef.current ? turnRef.current.target : 1
        turnRef.current = { progress, velocity: 0, lift: false }
        st.start = (1 - Math.cos(Math.PI * progress)) / 2
      }
      try {
        bindingRef.current?.setPointerCapture?.(event.pointerId)
      }
      catch {
        // Ignore synthetic pointer ids
      }
    }
    event.preventDefault()
    const tr = turnRef.current
    const fl = flipRef.current
    if (!tr || !fl)
      return
    const pulled = (event.clientX - st.x) * -fl.direction
    const travel = tr.lift
      ? Math.max(0, rubberband(pulled, Math.max(1, st.page / 4))) / st.span
      : clamp(st.start + pulled / st.span, 0, 1)
    tr.progress = Math.acos(1 - 2 * travel) / Math.PI
    paintTurn()
    if (begins)
      st.tracker.reset(event.timeStamp, travel * st.span)
    else
      st.tracker.push(event.timeStamp, travel * st.span)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragRef.current
    if (!st || st.pointerId !== event.pointerId)
      return
    endDrag()
    if (!st.moved || !turnRef.current)
      return
    suppressClickRef.current = true
    const [speed] = st.tracker.velocity(event.timeStamp)
    const travel = (1 - Math.cos(Math.PI * turnRef.current.progress)) / 2
    const commit = !turnRef.current.lift && travel + projectMomentum(speed) / st.span > 0.5
    const turnSpeed = ((speed / st.span) * 2) / (Math.PI * Math.max(1e-3, Math.sin(Math.PI * turnRef.current.progress)))
    releaseTurn(commit ? 1 : 0, clamp(turnSpeed, -MAX_TURN_SPEED, MAX_TURN_SPEED), Math.abs(speed) >= FLICK)
  }

  const pageAt = (index: number): FlipBookPage | undefined => {
    if (!pages.length || (!loop && (index < 0 || index >= pages.length)))
      return undefined
    return pages[normalize(index)]
  }

  const leftIndex = flip ? (flip.direction === 1 ? flip.from - 1 : flip.to - 1) : displayedIndex - 1
  const rightIndex = flip ? (flip.direction === 1 ? flip.to : flip.from) : displayedIndex
  const frontIndex = flip?.direction === -1 ? flip.to : (flip?.from ?? current)
  const backIndex = flip?.direction === -1 ? flip.from - 1 : (flip?.to ?? current) - 1

  const bookStyle = cssVars({
    '--tx-book-padding': `${bookSettings.padding}px`,
    '--tx-book-radius': `${bookSettings.imageRadius}px`,
    '--tx-book-crease': `${clamp(bookSettings.creaseOpacity, 0, 100)}%`,
    '--tx-book-crease-soft': `${clamp(bookSettings.creaseOpacity, 0, 100) / 4}%`,
    '--tx-book-paper': bookSettings.paperColor,
    '--tx-book-shadow': `${bookSettings.shadowIntensity}px`,
    '--tx-book-crease-width': extracted ? '64px' : '48px',
    '--tx-book-pose': extracted ? 'rotateX(8deg) rotateY(-6deg)' : 'rotateX(6deg) rotateY(-4deg)',
  }, {
    aspectRatio: extracted ? '16 / 9' : '16 / 10',
    perspective: extracted ? '3000px' : '2400px',
    maxWidth: `${({ xs: 300, sm: 400, md: 512, lg: 640 })[size]}px`,
  })

  const updateSetting = (key: keyof FlipBookSettings, raw: string) => {
    if (disabled)
      return
    setBookSettings((prev) => {
      const nextSettings: FlipBookSettings = key === 'paperColor'
        ? { ...prev, paperColor: raw }
        : { ...prev, [key]: Number(raw) }
      onSettingsChange?.(nextSettings)
      return nextSettings
    })
  }

  const renderFaceContent = (idx: number, side: FlipBookSlotProps['side']) => {
    const pg = pageAt(idx)
    if (!pg)
      return null
    if (renderPage)
      return renderPage({ page: pg, index: normalize(idx), side })
    if (pg.src)
      return <img src={pg.src} alt={pg.alt ?? pg.title ?? ''} draggable={false} />
    return (
      <div className="tx-flip-book__text">
        <strong>{pg.title}</strong>
        <p>{pg.content}</p>
      </div>
    )
  }

  const handleTurnClick = (side: 'left' | 'right', event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current && event.detail > 0) {
      suppressClickRef.current = false
      return
    }
    if (side === 'left')
      previous()
    else
      next()
  }

  const atStart = !loop && current === 0
  const atEnd = !loop && current === pages.length - 1

  return (
    <div
      {...rest}
      ref={rootRef}
      className={cn(
        'tx-flip-book',
        {
          'is-compact': compact,
          'is-flipping': Boolean(flip),
          'is-draggable': draggable && !disabled,
          'is-dragging': dragging,
        },
        className,
      )}
      data-mode={mode}
      role="group"
      aria-label={ariaLabel}
      onKeyDown={(e) => {
        rest.onKeyDown?.(e)
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
          return
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          previous()
        }
        else if (e.key === 'ArrowRight') {
          e.preventDefault()
          next()
        }
        else if (e.key === 'Home') {
          e.preventDefault()
          goTo(0)
        }
        else if (e.key === 'End') {
          e.preventDefault()
          goTo(pages.length - 1)
        }
        else if (e.key === 'Escape' && dragRef.current?.moved) {
          e.preventDefault()
          cancelDrag()
        }
      }}
    >
      {pages.length === 0
        ? empty ?? null
        : (
            <>
              <div className="tx-flip-book__perspective" style={bookStyle}>
                {extracted && controls && (
                  <>
                    <button
                      type="button"
                      className="tx-flip-book__side is-previous"
                      disabled={disabled || Boolean(flip) || atStart}
                      aria-label={copy.previous}
                      onClick={previous}
                    >
                      <svg viewBox="0 0 14 44" width="14" height="44" fill="none" aria-hidden="true">
                        <polyline points="11,3 3,22 11,41" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="tx-flip-book__side is-next"
                      disabled={disabled || Boolean(flip) || atEnd}
                      aria-label={copy.next}
                      onClick={next}
                    >
                      <svg viewBox="0 0 14 44" width="14" height="44" fill="none" aria-hidden="true">
                        <polyline points="3,3 11,22 3,41" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                  </>
                )}

                <div
                  ref={bindingRef}
                  className="tx-flip-book__binding"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={e => dragRef.current?.pointerId === e.pointerId && cancelDrag()}
                >
                  {([
                    { index: leftIndex, side: 'left' as const },
                    { index: rightIndex, side: 'right' as const },
                  ]).map(entry => (
                    <div key={entry.side} className={cn('tx-flip-book__page', `is-${entry.side}`)}>
                      <div className="tx-flip-book__paper">
                        <div className="tx-flip-book__content">
                          {renderFaceContent(entry.index, entry.side)}
                        </div>
                      </div>
                      <div className="tx-flip-book__crease" aria-hidden="true" />
                      <button
                        className="tx-flip-book__turn"
                        type="button"
                        aria-label={entry.side === 'left' ? copy.previous : copy.next}
                        disabled={disabled || Boolean(flip) || (entry.side === 'left' ? atStart : atEnd)}
                        onClick={e => handleTurnClick(entry.side, e)}
                      >
                        {entry.side === 'left' ? '‹' : '›'}
                      </button>
                    </div>
                  ))}

                  {flip && (
                    <div ref={leafRef} className="tx-flip-book__leaf" aria-hidden="true">
                      {([
                        { index: frontIndex, side: 'front' as const },
                        { index: backIndex, side: 'back' as const },
                      ]).map(entry => (
                        <div key={entry.side} className={cn('tx-flip-book__face', `is-${entry.side}`)}>
                          <div className="tx-flip-book__paper">
                            <div className="tx-flip-book__content">
                              {renderFaceContent(entry.index, entry.side)}
                            </div>
                          </div>
                          <div className="tx-flip-book__crease" />
                          <div className="tx-flip-book__shade" />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {mode !== 'book' && controls && (
                <div className="tx-flip-book__controls">
                  <button
                    type="button"
                    className="tx-flip-book__bottom-turn"
                    disabled={disabled || Boolean(flip) || atStart}
                    onClick={previous}
                  >
                    {copy.previous}
                  </button>
                  <span aria-live="polite" aria-atomic="true">
                    {pages[current]?.title || `${current + 1} / ${pages.length}`}
                  </span>
                  {settingsPanel && (
                    <button
                      type="button"
                      disabled={disabled}
                      aria-expanded={settingsOpen}
                      onClick={() => setSettingsOpen(o => !o)}
                    >
                      {copy.settings}
                    </button>
                  )}
                  <button
                    type="button"
                    className="tx-flip-book__bottom-turn"
                    disabled={disabled || Boolean(flip) || atEnd}
                    onClick={next}
                  >
                    {copy.next}
                  </button>
                </div>
              )}

              {mode !== 'book' && settingsPanel && settingsOpen && (
                <div className="tx-flip-book__settings">
                  {(['padding', 'imageRadius', 'creaseOpacity', 'shadowIntensity'] as const).map(field => (
                    <label key={field} className="tx-flip-book__field">
                      <span>
                        {copy[field]}
                        {' '}
                        <output>
                          {bookSettings[field]}
                          {field === 'creaseOpacity' ? '%' : 'px'}
                        </output>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={extracted
                          ? (field === 'imageRadius' ? 32 : field === 'shadowIntensity' ? 50 : 100)
                          : (field === 'padding' ? 30 : field === 'shadowIntensity' ? 48 : 40)}
                        value={bookSettings[field]}
                        disabled={disabled}
                        onChange={e => updateSetting(field, e.target.value)}
                      />
                    </label>
                  ))}
                  <label className="tx-flip-book__field">
                    <span>{copy.paperColor}</span>
                    <input
                      type="text"
                      value={bookSettings.paperColor}
                      disabled={disabled}
                      onChange={e => updateSetting('paperColor', e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={disabled || !animated || reduced || Boolean(flip)}
                    onClick={replayIntro}
                  >
                    {copy.intro}
                  </button>
                </div>
              )}
            </>
          )}
    </div>
  )
})
