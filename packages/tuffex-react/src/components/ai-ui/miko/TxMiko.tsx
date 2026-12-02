import type { CSSProperties, HTMLAttributes, KeyboardEvent, MouseEvent } from 'react'
import type { MikoProps, MikoState } from './types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '../../../utils/cn'
import { MIKO_STATE_RENDERERS } from './states'
import { MIKO_DEFAULT_COLOR, MIKO_DEFAULT_LABELS } from './types'

export interface TxMikoProps extends MikoProps, Omit<HTMLAttributes<HTMLDivElement>, keyof MikoProps | 'onClick'> {
  onClick?: (event: MouseEvent<HTMLDivElement>) => void
  onStateChange?: (state: MikoState) => void
  onMutate?: (isDemon: boolean) => void
}

const CASUAL_RANDOM_STATES: MikoState[] = [
  'stretching',
  'curious',
  'bathing',
  'purring',
  'running',
  'box',
  'sleeping',
  'peeking',
  'reading',
  'eating',
  'dancing',
  'coffee',
  'guitar',
  'sleepy',
  'ninja',
  'fishing',
  'magic',
  'umbrella',
  'heart',
  'workout',
  'dj',
  'chef',
  'space',
]

const CLICK_REACTIONS: MikoState[] = [
  'celebrating',
  'cheering',
  'running',
  'success',
  'purring',
  'curious',
  'stretching',
  'heart',
  'guitar',
  'magic',
  'dj',
  'coffee',
]

function readLowBatteryMotion(): boolean {
  return hasDocument()
    ? document.documentElement?.getAttribute('data-low-battery-motion') === '1'
    : false
}

export const TxMiko = forwardRef<HTMLDivElement, TxMikoProps>((
  {
    state = 'idle',
    size = 'md',
    color = MIKO_DEFAULT_COLOR,
    labels,
    ariaLabel,
    interactive = false,
    random = false,
    randomInterval = 5000,
    demon = false,
    mutationChance = 0.06,
    onClick,
    onStateChange,
    onMutate,
    onKeyDown,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const [reactionState, setReactionState] = useState<MikoState | null>(null)
  const [randomState, setRandomState] = useState<MikoState | null>(null)
  const [isMutatedDemon, setIsMutatedDemon] = useState(false)
  const [isClicked, setIsClicked] = useState(false)
  const [showFloatingHeart, setShowFloatingHeart] = useState(false)
  const [showDemonBurst, setShowDemonBurst] = useState(false)
  const [isDocumentHidden, setIsDocumentHidden] = useState<boolean>(() =>
    hasDocument() ? Boolean(document.hidden) : false,
  )
  const [isWindowFocused, setIsWindowFocused] = useState<boolean>(() =>
    hasDocument() && typeof document.hasFocus === 'function' ? document.hasFocus() : true,
  )
  const [isLowBatteryMotion, setIsLowBatteryMotion] = useState<boolean>(() => readLowBatteryMotion())

  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clickedVisualTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const heartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const demonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const demonBurstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const randomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const onMutateRef = useRef(onMutate)
  onMutateRef.current = onMutate

  const isPaused = isDocumentHidden || !isWindowFocused || isLowBatteryMotion

  const effectiveState: MikoState = useMemo(() => {
    if (reactionState)
      return reactionState
    if (state && state !== 'idle' && !random)
      return state
    if (random && randomState)
      return randomState
    return state || 'idle'
  }, [reactionState, state, random, randomState])

  const effectiveStateRef = useRef(effectiveState)
  effectiveStateRef.current = effectiveState

  const isDemonMode = demon || isMutatedDemon || effectiveState === 'demon'

  const mergedLabels = useMemo(() => ({
    ...MIKO_DEFAULT_LABELS,
    ...labels,
  }), [labels])

  const currentLabel = useMemo(() => {
    const base = mergedLabels[effectiveState] || effectiveState
    return isDemonMode ? `${base} (闪光恶魔)` : base
  }, [mergedLabels, effectiveState, isDemonMode])

  const computedAriaLabel = ariaLabel || `Miko: ${currentLabel}`
  const effectiveColor = isDemonMode && color === MIKO_DEFAULT_COLOR ? '#4C0519' : color

  const rootStyle = useMemo<CSSProperties>(() => {
    let width = '90px'
    let height = '50px'

    if (typeof size === 'number') {
      width = `${size * 1.8}px`
      height = `${size}px`
    }
    else if (size === 'xs') {
      width = '40px'
      height = '22px'
    }
    else if (size === 'sm') {
      width = '54px'
      height = '30px'
    }
    else if (size === 'md') {
      width = '90px'
      height = '50px'
    }
    else if (size === 'lg') {
      width = '120px'
      height = '66px'
    }
    else if (typeof size === 'string') {
      width = size
      height = 'auto'
    }

    return {
      width,
      height,
      '--tx-miko-body-color': effectiveColor,
      ...style,
    } as CSSProperties
  }, [size, effectiveColor, style])

  const triggerDemonMutation = useCallback((duration = 9000) => {
    if (demonTimerRef.current)
      clearTimeout(demonTimerRef.current)
    if (demonBurstTimerRef.current)
      clearTimeout(demonBurstTimerRef.current)

    setIsMutatedDemon(true)
    setShowDemonBurst(true)
    onMutateRef.current?.(true)

    demonBurstTimerRef.current = setTimeout(() => {
      setShowDemonBurst(false)
    }, 1200)

    demonTimerRef.current = setTimeout(() => {
      setIsMutatedDemon(false)
      onMutateRef.current?.(false)
    }, duration)
  }, [])

  const triggerReaction = useCallback((nextState: MikoState, duration = 1900) => {
    if (clickTimerRef.current)
      clearTimeout(clickTimerRef.current)
    setReactionState(nextState)
    onStateChangeRef.current?.(nextState)

    clickTimerRef.current = setTimeout(() => {
      setReactionState(null)
      onStateChangeRef.current?.(state || 'idle')
    }, duration)
  }, [state])

  useEffect(() => {
    if (!random || isPaused || !hasWindow()) {
      if (randomTimerRef.current) {
        clearTimeout(randomTimerRef.current)
        randomTimerRef.current = null
      }
      if (!random)
        setRandomState(null)
      return
    }

    const schedule = (currentRandom: MikoState | null): void => {
      if (randomTimerRef.current)
        clearTimeout(randomTimerRef.current)

      if (currentRandom && currentRandom !== 'idle') {
        randomTimerRef.current = setTimeout(() => {
          randomTimerRef.current = null
          setRandomState('idle')
          onStateChangeRef.current?.('idle')
          schedule('idle')
        }, 3800)
        return
      }

      const jitter = (Math.random() - 0.5) * 2000
      const delay = Math.max(3000, randomInterval + jitter)

      randomTimerRef.current = setTimeout(() => {
        randomTimerRef.current = null
        if (state && state !== 'idle') {
          schedule(currentRandom)
          return
        }
        if (!demon && !isMutatedDemon && Math.random() < mutationChance) {
          triggerDemonMutation(10000)
          setRandomState('demon')
          onStateChangeRef.current?.('demon')
          schedule('demon')
          return
        }
        const available = CASUAL_RANDOM_STATES.filter(s => s !== currentRandom)
        const next = available[Math.floor(Math.random() * available.length)] ?? 'idle'
        setRandomState(next)
        onStateChangeRef.current?.(next)
        schedule(next)
      }, delay)
    }

    schedule(randomState)

    return () => {
      if (randomTimerRef.current) {
        clearTimeout(randomTimerRef.current)
        randomTimerRef.current = null
      }
    }
  }, [random, isPaused, randomInterval, state, demon, isMutatedDemon, mutationChance, triggerDemonMutation])

  useEffect(() => {
    const cleanups: Array<() => void> = []

    if (hasDocument()) {
      const onVisibilityChange = (): void => {
        setIsDocumentHidden(Boolean(document.hidden))
        if (!document.hidden) {
          if (typeof document.hasFocus === 'function' && !document.hasFocus())
            setIsWindowFocused(false)
          setIsLowBatteryMotion(readLowBatteryMotion())
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibilityChange))

      if (typeof MutationObserver !== 'undefined' && document.documentElement) {
        const mo = new MutationObserver(() => setIsLowBatteryMotion(readLowBatteryMotion()))
        mo.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-low-battery-motion'],
        })
        cleanups.push(() => mo.disconnect())
      }
    }

    if (hasWindow()) {
      const onFocus = (): void => {
        setIsWindowFocused(true)
        setIsLowBatteryMotion(readLowBatteryMotion())
      }
      const onBlur = (): void => setIsWindowFocused(false)
      window.addEventListener('focus', onFocus)
      window.addEventListener('blur', onBlur)
      cleanups.push(() => {
        window.removeEventListener('focus', onFocus)
        window.removeEventListener('blur', onBlur)
      })
    }

    return () => {
      for (const fn of cleanups)
        fn()
      if (clickTimerRef.current)
        clearTimeout(clickTimerRef.current)
      if (clickedVisualTimerRef.current)
        clearTimeout(clickedVisualTimerRef.current)
      if (heartTimerRef.current)
        clearTimeout(heartTimerRef.current)
      if (demonTimerRef.current)
        clearTimeout(demonTimerRef.current)
      if (demonBurstTimerRef.current)
        clearTimeout(demonBurstTimerRef.current)
      if (randomTimerRef.current)
        clearTimeout(randomTimerRef.current)
    }
  }, [])

  const runInteractiveClick = (): void => {
    if (!interactive)
      return

    setIsClicked(true)
    setShowFloatingHeart(true)
    if (clickedVisualTimerRef.current)
      clearTimeout(clickedVisualTimerRef.current)
    if (heartTimerRef.current)
      clearTimeout(heartTimerRef.current)

    clickedVisualTimerRef.current = setTimeout(() => setIsClicked(false), 250)
    heartTimerRef.current = setTimeout(() => setShowFloatingHeart(false), 900)

    if (!demon && !isMutatedDemon && Math.random() < mutationChance) {
      triggerDemonMutation(12000)
      triggerReaction('demon', 2600)
      return
    }

    const randomReaction = CLICK_REACTIONS[Math.floor(Math.random() * CLICK_REACTIONS.length)] ?? 'celebrating'
    triggerReaction(randomReaction, 1900)
  }

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    onClick?.(event)
    runInteractiveClick()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event)
    if (interactive && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      runInteractiveClick()
    }
  }

  const renderState = MIKO_STATE_RENDERERS[effectiveState] ?? MIKO_STATE_RENDERERS.fallback

  return (
    <div
      ref={ref}
      className={cn(
        'tx-miko',
        `state-${effectiveState}`,
        {
          'is-interactive': interactive,
          'is-clicked': isClicked,
          'is-demon': isDemonMode,
          'is-paused': isPaused,
        },
        className,
      )}
      style={rootStyle}
      role={interactive ? 'button' : 'img'}
      tabIndex={interactive ? 0 : undefined}
      aria-label={computedAriaLabel}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {showFloatingHeart && (
        <div className="miko-floating-particle" aria-hidden="true">
          <svg viewBox="0 0 10 10" width="14" height="14">
            <path d="M2,3 A2,2 0 0,1 5,3 A2,2 0 0,1 8,3 Q8,6 5,8 Q2,6 2,3 Z" fill="#EC4899" />
          </svg>
        </div>
      )}

      {showDemonBurst && (
        <div className="miko-demon-burst" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="36" height="36">
            <polygon points="16,2 19,12 29,16 19,20 16,30 13,20 3,16 13,12" fill="#F43F5E" />
            <circle cx="16" cy="16" r="4" fill="#FDE047" />
          </svg>
        </div>
      )}

      <svg viewBox="0 0 36 20" shapeRendering="crispEdges">
        {renderState?.(effectiveColor)}
      </svg>
    </div>
  )
})

TxMiko.displayName = 'TxMiko'
