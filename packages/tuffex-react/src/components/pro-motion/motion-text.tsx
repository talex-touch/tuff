import type { CSSProperties, FocusEvent, HTMLAttributes, PointerEvent, ReactNode, SyntheticEvent } from 'react'
import type { MotionTransitionSpec } from './_shared'
import type {
  MotionTextGroup,
  MotionTextItem,
  MotionTextRevealDirection,
  MotionTextSize,
  MotionTextTrigger,
  MotionTextVariant,
  MotionTextVariantInfo,
} from './motion-text-presets'
import { createElement, forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { cssVars, resolveMotionTransition, useMotionActivity } from './_shared'
import {
  MOTION_TEXT_VARIANT_IDS,
  MOTION_TEXT_VARIANTS,
  motionTextPreset,
} from './motion-text-presets'

export { MOTION_TEXT_VARIANT_IDS, MOTION_TEXT_VARIANTS }
export type {
  MotionTextGroup,
  MotionTextItem,
  MotionTextRevealDirection,
  MotionTextSize,
  MotionTextTrigger,
  MotionTextVariant,
  MotionTextVariantInfo,
}

export interface MotionTextMediaSlotProps {
  open: boolean
  active: boolean
}

export interface MotionTextExpose {
  replay: () => void
  animate: () => void
  reset: () => void
}

export interface TxMotionTextProps extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'onSelect' | 'onAnimationStart'> {
  text?: string
  variant?: MotionTextVariant
  size?: MotionTextSize
  tag?: 'span' | 'div' | 'p' | 'h1' | 'h2' | 'h3'
  locale?: string
  paused?: boolean
  trigger?: MotionTextTrigger
  replayKey?: string | number
  durationMs?: number
  staggerMs?: number
  transition?: MotionTransitionSpec
  initialBlur?: number
  yOffset?: number
  scrambleSpeed?: number
  maxIterations?: number
  sequential?: boolean
  revealDirection?: MotionTextRevealDirection
  useOriginalCharsOnly?: boolean
  characters?: string
  firstText?: string
  secondText?: string
  mediaSrc?: string
  mediaType?: 'image' | 'video'
  mediaAlt?: string
  mediaPoster?: string
  mediaWidth?: number
  mediaHeight?: number
  mediaAutoplay?: boolean
  mediaLoop?: boolean
  mediaMuted?: boolean
  mediaPlaysinline?: boolean
  items?: readonly MotionTextItem[]
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
  renderMedia?: (props: MotionTextMediaSlotProps) => ReactNode
  children?: ReactNode
  onAnimationStart?: (variant: MotionTextVariant) => void
  onAnimationComplete?: (variant: MotionTextVariant) => void
  onAnimationCancel?: (variant: MotionTextVariant) => void
  onSelect?: (item: MotionTextItem) => void
  onMediaError?: (event: SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => void
}

export type MotionTextProps = TxMotionTextProps

interface TextUnit {
  text: string
  ws: string
}

function segmentGraphemes(text: string, locale: string): string[] {
  if (!text)
    return []
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
    return Array.from(new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(text), p => p.segment)
  return Array.from(text)
}

function segmentWords(text: string, locale: string): TextUnit[] {
  if (!text)
    return []
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segs = Array.from(new Intl.Segmenter(locale, { granularity: 'word' }).segment(text))
    const out: TextUnit[] = []
    for (let i = 0; i < segs.length; i++) {
      const part = segs[i]!
      if (/^\s+$/u.test(part.segment)) {
        if (out.length > 0)
          out[out.length - 1]!.ws += part.segment
        else
          out.push({ text: '', ws: part.segment })
      }
      else {
        out.push({ text: part.segment, ws: '' })
      }
    }
    return out
  }
  const matches = text.match(/(\S+)(\s*)/gu)
  if (!matches)
    return [{ text, ws: '' }]
  return matches.map((chunk) => {
    const m = /^(\S+)(\s*)$/u.exec(chunk)
    return { text: m?.[1] ?? chunk, ws: m?.[2] ?? '' }
  })
}

export const TxMotionText = forwardRef<MotionTextExpose, TxMotionTextProps>((
  {
    text = '',
    variant = 'txt-dia',
    size = 'md',
    tag = 'span',
    locale = 'en',
    paused = false,
    trigger: triggerProp,
    replayKey,
    durationMs,
    staggerMs,
    transition,
    initialBlur = 8,
    yOffset = 15,
    scrambleSpeed = 40,
    maxIterations = 10,
    sequential = false,
    revealDirection = 'start',
    useOriginalCharsOnly = true,
    characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+',
    firstText = '',
    secondText = '',
    mediaSrc,
    mediaType = 'image',
    mediaAlt = '',
    mediaPoster = '',
    mediaWidth = 70,
    mediaHeight = 40,
    mediaAutoplay = true,
    mediaLoop = true,
    mediaMuted = true,
    mediaPlaysinline = true,
    items = [],
    blurAmount = 4,
    opacityAmount = 0.4,
    showBrackets = true,
    renderMedia,
    children,
    className,
    style,
    onAnimationStart,
    onAnimationComplete,
    onAnimationCancel,
    onSelect,
    onMediaError,
    ...rest
  },
  forwardedRef,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const overlayRef = useRef<HTMLSpanElement | null>(null)
  const caretRef = useRef<HTMLSpanElement | null>(null)
  const mediaRef = useRef<HTMLSpanElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const auraNearRef = useRef<HTMLSpanElement | null>(null)
  const auraFarRef = useRef<HTMLSpanElement | null>(null)

  const { active } = useMotionActivity(rootRef, !paused)
  const preset = useMemo(() => motionTextPreset(variant), [variant])
  const trigger: MotionTextTrigger = triggerProp ?? (['hover', 'scramble', 'media', 'focus'].includes(preset.mode) ? 'hover' : 'in-view')

  const [decorated, setDecorated] = useState(false)
  const [mediaOpen, setMediaOpen] = useState(false)
  const [hoveredItem, setHoveredItem] = useState<string | null>(null)
  const [focusedItem, setFocusedItem] = useState<string | null>(null)
  const [scrambledText, setScrambledText] = useState(text)

  const pointerInsideRef = useRef(false)
  const focusedRef = useRef(false)
  const manualRequestedRef = useRef(false)
  const generationRef = useRef(0)
  const scrambleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const finiteRunningRef = useRef(false)
  const effectVariantRef = useRef<MotionTextVariant>(variant)
  const animationsRef = useRef<Set<Animation>>(new Set())
  const hoverAnimationsRef = useRef<Map<HTMLElement, Animation>>(new Map())
  const bracketsRef = useRef<Map<string, HTMLElement>>(new Map())
  const bracketAnimationsRef = useRef<Map<string, Animation>>(new Map())

  const selectedItem = hoveredItem ?? focusedItem
  const prevSelectedRef = useRef<string | null>(null)

  const graphemes = useMemo(() => segmentGraphemes(text, locale), [text, locale])
  const units = useMemo<TextUnit[]>(() => {
    switch (preset.granularity) {
      case 'word':
        return segmentWords(text, locale)
      case 'line':
        return text.split('\n').map(line => ({ text: line, ws: '' }))
      case 'grapheme':
        return graphemes.map(ch => ({ text: ch, ws: '' }))
      default:
        return [{ text, ws: '' }]
    }
  }, [preset.granularity, text, locale, graphemes])

  const isGeneric = preset.mode !== 'media' && preset.mode !== 'focus'
  const isLoop = preset.mode === 'continuous' || preset.mode === 'shimmer' || preset.mode === 'glow'
  const isHover = preset.mode === 'hover'
  const keyboardInteractive = isHover
    || preset.mode === 'scramble'
    || (preset.mode === 'media' && trigger === 'hover')
    || (isGeneric && trigger === 'hover')

  const resolveTiming = useCallback(() => {
    return resolveMotionTransition(
      transition ?? preset.spring ?? {
        duration: Math.max(1, durationMs ?? preset.durationMs),
        ease: preset.easing ?? 'ease-in-out',
      },
      !active,
    )
  }, [transition, preset, durationMs, active])

  const ownAnimation = useCallback((element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null => {
    if (!active || typeof element.animate !== 'function')
      return null
    const anim = element.animate(frames, options)
    animationsRef.current.add(anim)
    return anim
  }, [active])

  const stopWork = useCallback((announce = true) => {
    generationRef.current += 1
    if (scrambleTimerRef.current !== undefined) {
      clearTimeout(scrambleTimerRef.current)
      scrambleTimerRef.current = undefined
    }
    for (const anim of animationsRef.current) {
      anim.onfinish = null
      anim.oncancel = null
      anim.cancel()
    }
    animationsRef.current.clear()
    hoverAnimationsRef.current.clear()
    bracketAnimationsRef.current.clear()
    mediaRef.current?.querySelectorAll<HTMLVideoElement>('video').forEach(v => v.pause())
    setDecorated(false)
    setScrambledText(text)
    if (finiteRunningRef.current && announce)
      onAnimationCancel?.(effectVariantRef.current)
    finiteRunningRef.current = false
  }, [text, onAnimationCancel])

  const completeEffect = useCallback((token: number, keepDecoration = false) => {
    if (token !== generationRef.current)
      return
    finiteRunningRef.current = false
    if (!keepDecoration)
      stopWork(false)
    onAnimationComplete?.(effectVariantRef.current)
  }, [stopWork, onAnimationComplete])

  const hoverUnit = useCallback((element: HTMLElement, entering: boolean) => {
    if (!active || !isHover)
      return
    const frames = preset.hoverFrames
    if (!frames)
      return
    const prev = hoverAnimationsRef.current.get(element)
    prev?.cancel()
    if (prev)
      animationsRef.current.delete(prev)
    const resolved = resolveTiming()
    const anim = ownAnimation(element, frames, {
      duration: Math.max(1, resolved.duration),
      easing: resolved.easing,
      fill: 'both',
      direction: entering ? 'normal' : 'reverse',
    })
    if (anim)
      hoverAnimationsRef.current.set(element, anim)
  }, [active, isHover, preset.hoverFrames, resolveTiming, ownAnimation])

  const runScramble = useCallback(() => {
    stopWork()
    if (!active || graphemes.length === 0)
      return
    const pool = useOriginalCharsOnly
      ? graphemes.filter(ch => !/^\s+$/u.test(ch))
      : segmentGraphemes(characters, locale)
    if (pool.length === 0)
      return

    const token = generationRef.current
    const count = graphemes.length
    const center = Math.floor(count / 2)
    const total = sequential
      ? (revealDirection === 'center' ? Math.ceil(count / 2) : count)
      : Math.max(0, Math.floor(maxIterations))

    let iteration = 0
    setDecorated(true)
    finiteRunningRef.current = true
    effectVariantRef.current = variant
    onAnimationStart?.(variant)

    const tick = () => {
      if (token !== generationRef.current || !active)
        return
      const next = graphemes.map((ch, idx) => {
        const revealed = sequential && (
          revealDirection === 'start'
            ? idx < iteration
            : revealDirection === 'end'
              ? idx >= count - iteration
              : Math.abs(idx - center) <= iteration
        )
        if (/^\s+$/u.test(ch) || revealed || (!sequential && iteration >= total))
          return ch
        return pool[Math.floor(Math.random() * pool.length)] ?? ch
      }).join('')
      setScrambledText(next)
      iteration += 1
      if (sequential ? iteration >= total : iteration > total) {
        scrambleTimerRef.current = undefined
        setScrambledText(text)
        completeEffect(token)
        return
      }
      scrambleTimerRef.current = setTimeout(tick, Math.max(1, scrambleSpeed))
    }

    scrambleTimerRef.current = setTimeout(tick, Math.max(1, scrambleSpeed))
  }, [
    stopWork,
    active,
    graphemes,
    useOriginalCharsOnly,
    characters,
    locale,
    sequential,
    revealDirection,
    maxIterations,
    variant,
    onAnimationStart,
    text,
    completeEffect,
    scrambleSpeed,
  ])

  const playEffect = useCallback(() => {
    stopWork()
    if (!active || !isGeneric || !text)
      return
    if (preset.mode === 'scramble') {
      runScramble()
      return
    }
    const token = generationRef.current
    setDecorated(true)

    queueMicrotask(() => {
      if (token !== generationRef.current || !active)
        return
      const elements = Array.from(overlayRef.current?.querySelectorAll<HTMLElement>('[data-motion-unit]') ?? [])
      if (elements.length === 0 || typeof elements[0]?.animate !== 'function') {
        setDecorated(false)
        return
      }
      if (isHover) {
        if (focusedRef.current)
          elements.forEach(el => hoverUnit(el, true))
        return
      }
      const resolved = resolveTiming()
      const duration = Math.max(1, resolved.duration)
      const stagger = Math.max(0, staggerMs ?? preset.staggerMs)
      const continuous = isLoop
      finiteRunningRef.current = !continuous
      effectVariantRef.current = variant
      onAnimationStart?.(variant)

      let remaining = elements.length
      const finish = () => {
        if (token !== generationRef.current)
          return
        remaining -= 1
        if (remaining === 0)
          completeEffect(token, preset.mode === 'typewriter')
      }

      elements.forEach((element, index) => {
        let frames = preset.keyframes ?? [{ opacity: 0 }, { opacity: 1 }]
        let delay = index * stagger
        let unitDuration = duration
        let easing = resolved.easing
        if (preset.mode === 'tracking-in' || preset.mode === 'tracking-out') {
          const spread = preset.mode === 'tracking-in' ? 0.6 : -0.2
          const offset = (index - (elements.length - 1) / 2) * spread
          frames = [{ translate: `${offset}em 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }]
        }
        else if (preset.mode === 'typewriter') {
          unitDuration = duration / elements.length
          delay = index * unitDuration
          easing = 'steps(1, end)'
          frames = [{ opacity: 0 }, { opacity: 1 }]
        }
        else if (preset.id === 'registry-blur-text') {
          frames = [
            { opacity: 0, filter: `blur(${Math.max(0, initialBlur)}px)` },
            { opacity: 1, filter: 'blur(0px)' },
          ]
        }
        else if (preset.id === 'character-stagger') {
          frames = [
            { opacity: 0, translate: `0 ${yOffset}px`, scale: 0.8 },
            { opacity: 1, translate: '0 0', scale: 1 },
          ]
        }
        else if (preset.mode === 'glow') {
          return
        }

        const anim = ownAnimation(element, frames, {
          duration: unitDuration,
          delay,
          easing,
          fill: 'both',
          iterations: continuous ? Number.POSITIVE_INFINITY : 1,
        })
        if (anim && !continuous)
          anim.onfinish = finish
        else if (!anim && !continuous)
          finish()
      })

      if (preset.mode === 'typewriter' && caretRef.current && overlayRef.current) {
        const bounds = overlayRef.current.getBoundingClientRect()
        const positions = elements.map((el) => {
          const rect = el.getBoundingClientRect()
          return { x: rect.right - bounds.right, y: rect.top - bounds.top }
        })
        const caretFrames: Keyframe[] = [{ translate: `${-bounds.width}px 0`, offset: 0 }]
        positions.forEach(({ x, y }, index) => {
          caretFrames.push({ translate: `${x}px ${y}px`, offset: (index + 1) / elements.length })
        })
        ownAnimation(caretRef.current, caretFrames, { duration, easing: 'steps(1, end)', fill: 'both' })
        ownAnimation(caretRef.current, [{ opacity: 1 }, { opacity: 0 }], {
          duration: 800,
          easing: 'steps(2, jump-none)',
          iterations: Number.POSITIVE_INFINITY,
        })
      }

      if (preset.mode === 'glow') {
        if (auraNearRef.current) {
          ownAnimation(auraNearRef.current, [{ opacity: 0.5 }, { opacity: 0 }, { opacity: 0.5 }], {
            duration,
            easing: 'ease-in-out',
            iterations: Number.POSITIVE_INFINITY,
          })
        }
        if (auraFarRef.current) {
          ownAnimation(auraFarRef.current, [{ opacity: 0 }, { opacity: 0.9 }, { opacity: 0 }], {
            duration,
            easing: 'ease-in-out',
            iterations: Number.POSITIVE_INFINITY,
          })
        }
      }
    })
  }, [
    stopWork,
    active,
    isGeneric,
    text,
    preset,
    runScramble,
    isHover,
    hoverUnit,
    resolveTiming,
    staggerMs,
    isLoop,
    variant,
    onAnimationStart,
    completeEffect,
    initialBlur,
    yOffset,
    ownAnimation,
  ])

  const syncVideo = useCallback(() => {
    const videos = mediaRef.current?.querySelectorAll<HTMLVideoElement>('video')
    videos?.forEach((video) => {
      if (!active || !mediaOpen || !mediaAutoplay) {
        video.pause()
        return
      }
      void video.play().catch(() => {})
    })
  }, [active, mediaOpen, mediaAutoplay])

  const replay = useCallback(() => {
    manualRequestedRef.current = true
    if (preset.mode === 'media') {
      setMediaOpen(true)
      return
    }
    playEffect()
  }, [preset.mode, playEffect])

  const reset = useCallback(() => {
    manualRequestedRef.current = false
    setMediaOpen(false)
    setHoveredItem(null)
    setFocusedItem(null)
    stopWork()
  }, [stopWork])

  useImperativeHandle(forwardedRef, () => ({
    replay,
    animate: replay,
    reset,
  }), [replay, reset])

  useEffect(() => {
    if (!active) {
      stopWork()
      pointerInsideRef.current = false
      if (paused)
        setMediaOpen(false)
      return
    }
    if (preset.mode === 'media') {
      if (trigger === 'in-view' || manualRequestedRef.current)
        setMediaOpen(true)
      syncVideo()
      return
    }
    if (trigger === 'in-view' || isHover || manualRequestedRef.current)
      playEffect()
  }, [active, paused, preset.mode, trigger, isHover, playEffect, stopWork, syncVideo])

  useEffect(() => {
    if (replayKey !== undefined)
      replay()
  }, [replayKey, replay])

  useEffect(() => {
    const element = mediaRef.current
    if (!element || preset.mode !== 'media')
      return
    for (const anim of animationsRef.current) {
      anim.onfinish = null
      anim.cancel()
    }
    animationsRef.current.clear()
    if (active) {
      const resolved = resolveTiming()
      const anim = ownAnimation(
        element,
        [
          {
            width: mediaOpen ? '0px' : `${Math.max(0, mediaWidth)}px`,
            opacity: mediaOpen ? 0 : 1,
            scale: mediaOpen ? '0.8' : '1',
            marginInline: mediaOpen ? '0' : '0.4em',
          },
          {
            width: mediaOpen ? `${Math.max(0, mediaWidth)}px` : '0px',
            opacity: mediaOpen ? 1 : 0,
            scale: mediaOpen ? '1' : '0.8',
            marginInline: mediaOpen ? '0.4em' : '0',
          },
        ],
        { duration: Math.max(1, resolved.duration), easing: resolved.easing, fill: 'both' },
      )
      if (anim) {
        anim.onfinish = () => {
          animationsRef.current.delete(anim)
          anim.cancel()
        }
      }
    }
    syncVideo()
  }, [mediaOpen, mediaWidth, mediaHeight, preset.mode, active, resolveTiming, ownAnimation, syncVideo])

  useEffect(() => {
    const previous = prevSelectedRef.current
    prevSelectedRef.current = selectedItem
    if (!active || !showBrackets)
      return
    const resolved = resolveMotionTransition({ stiffness: 350, damping: 20 })
    const pairs: readonly [string | null, boolean][] = [
      [previous, false],
      [selectedItem, true],
    ]
    for (const [id, entering] of pairs) {
      if (id === null)
        continue
      const el = bracketsRef.current.get(id)
      if (!el)
        continue
      const prevAnim = bracketAnimationsRef.current.get(id)
      prevAnim?.cancel()
      if (prevAnim)
        animationsRef.current.delete(prevAnim)
      const anim = ownAnimation(el, [{ opacity: 0, scale: 1.3 }, { opacity: 1, scale: 1.1 }], {
        duration: resolved.duration,
        easing: resolved.easing,
        direction: entering ? 'normal' : 'reverse',
        fill: 'both',
      })
      if (anim)
        bracketAnimationsRef.current.set(id, anim)
    }
  }, [selectedItem, active, showBrackets, ownAnimation])

  useEffect(() => {
    if (hoveredItem !== null && !items.some(item => item.id === hoveredItem))
      setHoveredItem(null)
    if (focusedItem !== null && !items.some(item => item.id === focusedItem))
      setFocusedItem(null)
  }, [items, hoveredItem, focusedItem])

  useEffect(() => {
    return () => {
      stopWork(false)
    }
  }, [stopWork])

  const handlePointerEnter = () => {
    pointerInsideRef.current = true
    if (trigger !== 'hover')
      return
    if (preset.mode === 'media' && !paused)
      setMediaOpen(true)
    else if (!decorated || preset.mode === 'scramble')
      playEffect()
  }

  const handlePointerLeave = () => {
    pointerInsideRef.current = false
    if (trigger === 'hover' && !focusedRef.current && preset.mode === 'media')
      setMediaOpen(false)
  }

  const handleFocus = () => {
    focusedRef.current = true
    if (trigger === 'hover') {
      if (preset.mode === 'media' && !paused)
        setMediaOpen(true)
      else if (isHover && decorated)
        overlayRef.current?.querySelectorAll<HTMLElement>('[data-motion-unit]').forEach(el => hoverUnit(el, true))
      else
        playEffect()
    }
  }

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && rootRef.current?.contains(event.relatedTarget))
      return
    focusedRef.current = false
    setFocusedItem(null)
    if (isHover)
      overlayRef.current?.querySelectorAll<HTMLElement>('[data-motion-unit]').forEach(el => hoverUnit(el, false))
    if (!pointerInsideRef.current && trigger === 'hover' && preset.mode === 'media')
      setMediaOpen(false)
  }

  const unitPointer = (event: PointerEvent<HTMLSpanElement>, entering: boolean) => {
    hoverUnit(event.currentTarget, entering)
  }

  const rootStyle: CSSProperties = {
    ...cssVars({
      '--tx-motion-text-media-width': `${Math.max(0, mediaWidth)}px`,
      '--tx-motion-text-media-height': `${Math.max(0, mediaHeight)}px`,
    }),
    ...style,
  }

  const mediaStyle: CSSProperties = {
    width: mediaOpen ? `${Math.max(0, mediaWidth)}px` : '0px',
    opacity: mediaOpen ? 1 : 0,
    scale: mediaOpen ? '1' : '0.8',
    marginInline: mediaOpen ? '0.4em' : '0',
  }

  const itemStyle = (item: MotionTextItem): CSSProperties => {
    const inactive = active && selectedItem !== null && selectedItem !== item.id
    const resolved = active ? resolveTiming() : { duration: 0, easing: 'linear' }
    return {
      filter: inactive ? `blur(${Math.max(0, blurAmount)}px)` : 'none',
      opacity: inactive ? Math.min(1, Math.max(0, opacityAmount)) : 1,
      transition: active
        ? `filter ${resolved.duration}ms ${resolved.easing}, opacity ${resolved.duration}ms ${resolved.easing}`
        : 'none',
    }
  }

  let content: ReactNode
  if (preset.mode === 'media') {
    content = (
      <>
        <span className="tx-motion-text__original">{firstText}</span>
        <span ref={mediaRef} className="tx-motion-text__media" style={mediaStyle} aria-hidden={!mediaOpen}>
          {renderMedia
            ? renderMedia({ open: mediaOpen, active })
            : children ?? (
              mediaSrc && mediaType === 'image'
                ? <img src={mediaSrc} alt={mediaAlt} onError={onMediaError} />
                : mediaSrc && mediaType === 'video'
                  ? (
                      <video
                        ref={videoRef}
                        src={mediaSrc}
                        poster={mediaPoster || undefined}
                        muted={mediaMuted}
                        loop={mediaLoop && active}
                        playsInline={mediaPlaysinline}
                        aria-label={mediaAlt || undefined}
                        preload="metadata"
                        onError={onMediaError}
                      />
                    )
                  : null
            )}
        </span>
        <span className="tx-motion-text__separator"> </span>
        <span className="tx-motion-text__original">{secondText}</span>
      </>
    )
  }
  else if (preset.mode === 'focus') {
    content = (
      <span className="tx-motion-text__items" onPointerLeave={() => setHoveredItem(null)}>
        {items.map((item) => {
          const isSelected = selectedItem === item.id
          const itemCommon = {
            className: cn('tx-motion-text__item', isSelected && 'is-selected'),
            style: itemStyle(item),
            onPointerEnter: () => setHoveredItem(item.id),
            onPointerLeave: () => setHoveredItem(null),
            onFocus: () => {
              setFocusedItem(item.id)
              setHoveredItem(null)
            },
            onClick: () => onSelect?.(item),
          }
          const inner = (
            <>
              <span>{item.label}</span>
              {showBrackets && (
                <span
                  ref={(el) => {
                    if (el) {
                      bracketsRef.current.set(item.id, el)
                    }
                    else {
                      bracketsRef.current.delete(item.id)
                      const anim = bracketAnimationsRef.current.get(item.id)
                      if (anim) {
                        anim.cancel()
                        animationsRef.current.delete(anim)
                        bracketAnimationsRef.current.delete(item.id)
                      }
                    }
                  }}
                  className="tx-motion-text__brackets"
                  aria-hidden="true"
                />
              )}
            </>
          )
          return item.href
            ? <a key={item.id} href={item.href} {...itemCommon}>{inner}</a>
            : <button key={item.id} type="button" {...itemCommon}>{inner}</button>
        })}
      </span>
    )
  }
  else {
    content = (
      <>
        <span className="tx-motion-text__original">{text}</span>
        <span
          ref={overlayRef}
          className={cn(
            'tx-motion-text__visual',
            preset.clipped && 'is-clipped',
            preset.granularity === 'line' && 'is-lines',
            preset.mode === 'shimmer' && 'is-shimmer',
          )}
          aria-hidden="true"
        >
          {preset.mode === 'scramble'
            ? <span>{scrambledText}</span>
            : units.map((unit, index) => (
                <Fragment key={index}>
                  {unit.text === '\n' && preset.granularity === 'grapheme'
                    ? <br />
                    : (
                        <>
                          <span className={cn('tx-motion-text__mask', preset.granularity === 'line' && 'is-line')}>
                            <span
                              className="tx-motion-text__unit"
                              data-motion-unit=""
                              onPointerEnter={e => unitPointer(e, true)}
                              onPointerLeave={e => unitPointer(e, false)}
                            >
                              {unit.text}
                            </span>
                          </span>
                          {unit.ws}
                        </>
                      )}
                </Fragment>
              ))}
          {preset.mode === 'typewriter' && <span ref={caretRef} className="tx-motion-text__caret" />}
          {preset.mode === 'glow' && (
            <>
              <span ref={auraNearRef} className="tx-motion-text__aura tx-motion-text__aura--near">{text}</span>
              <span ref={auraFarRef} className="tx-motion-text__aura tx-motion-text__aura--far">{text}</span>
            </>
          )}
        </span>
      </>
    )
  }

  return createElement(
    tag,
    {
      ...rest,
      'ref': (el: HTMLElement | null) => {
        rootRef.current = el
      },
      'className': cn(
        'tx-motion-text',
        `tx-motion-text--${size}`,
        decorated && 'is-decorated',
        keyboardInteractive && 'is-interactive',
        active && 'is-active',
        preset.mode === 'scramble' && 'is-scramble',
        className,
      ),
      'style': rootStyle,
      'data-variant': variant,
      'tabIndex': keyboardInteractive ? 0 : rest.tabIndex,
      'onPointerEnter': handlePointerEnter,
      'onPointerLeave': handlePointerLeave,
      'onFocus': handleFocus,
      'onBlur': handleBlur,
    },
    content,
  )
})

TxMotionText.displayName = 'TxMotionText'
export const MotionText = TxMotionText
export default TxMotionText
