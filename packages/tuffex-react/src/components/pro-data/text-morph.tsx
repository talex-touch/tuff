// Adapted from torph (https://github.com/lochie/torph), MIT License © lochie.
import type { ElementType, HTMLAttributes } from 'react'
import { hasDocument, hasWindow, resolveCssEase, solveSpring } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

export type MorphSegmentKind = 'digit' | 'symbol'

export interface MorphSegment {
  id: string
  string: string
  kind?: MorphSegmentKind
}

export type MorphSpringPreset = 'smooth' | 'snappy' | 'bouncy' | 'gentle'

export interface MorphSpringConfig {
  stiffness: number
  damping: number
  mass?: number
}

export type MorphSpring = MorphSpringPreset | MorphSpringConfig

export interface TextMorphEngineOptions {
  element: HTMLElement
  durationMs?: number
  easing?: string
  spring?: MorphSpring
  locale?: string
  disabled?: boolean
  respectReducedMotion?: boolean
  debug?: boolean
  scale?: boolean
  numbers?: boolean
  decimals?: number
  onAnimationStart?: () => void
  onAnimationComplete?: () => void
  onAnimationCancel?: () => void
}

export interface MorphControllerOptions extends Omit<TextMorphEngineOptions, 'element'> {}

export const MORPH_DEFAULTS = {
  locale: 'en',
  durationMs: 400,
  easing: 'cubic-bezier(0.19, 1, 0.22, 1)',
  disabled: false,
  respectReducedMotion: true,
  debug: false,
  scale: true,
  numbers: true,
} as const

const SPRING_PRESETS: Record<MorphSpringPreset, MorphSpringConfig> = {
  smooth: { stiffness: 260, damping: 28, mass: 1 },
  snappy: { stiffness: 420, damping: 32, mass: 1 },
  bouncy: { stiffness: 320, damping: 18, mass: 1 },
  gentle: { stiffness: 180, damping: 24, mass: 1 },
}

function compileSpringCurve(spring: MorphSpring): { durationMs: number, easing: string } {
  const cfg = typeof spring === 'string' ? (SPRING_PRESETS[spring] ?? SPRING_PRESETS.smooth) : spring
  // Find settle duration using tuffex-core's closed-form `solveSpring`
  let settleS = 0.45
  for (let t = 0.2; t <= 1.8; t += 0.05) {
    const [pos, vel] = solveSpring(0, 0, 1, cfg, t)
    if (Math.abs(1 - pos) < 0.004 && Math.abs(vel) < 0.01) {
      settleS = t
      break
    }
  }
  const steps = 28
  const stops: string[] = []
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * settleS
    const [pos] = solveSpring(0, 0, 1, cfg, t)
    stops.push(Number(pos.toFixed(4)).toString())
  }
  stops[0] = '0'
  stops[stops.length - 1] = '1'
  return {
    durationMs: Math.round(settleS * 1000),
    easing: `linear(${stops.join(', ')})`,
  }
}

function isReducedMotionPreferred(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function formatMorphValue(value: string | number, locale: string, decimals?: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof decimals === 'number' && decimals >= 0) {
      return new Intl.NumberFormat(locale, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(value)
    }
    return new Intl.NumberFormat(locale).format(value)
  }
  return String(value)
}

function segmentText(text: string, locale: string, numbers: boolean): MorphSegment[] {
  if (!text)
    return []
  const counts = new Map<string, number>()
  const alloc = (key: string, str: string, kind?: MorphSegmentKind): MorphSegment => {
    const next = (counts.get(key) ?? 0) + 1
    counts.set(key, next)
    return { id: `${key}#${next}`, string: str, kind }
  }

  const isNumericOnly = numbers && /^[-+]?[\d,.\s%$€£¥]+$/.test(text) && /\d/.test(text)
  if (isNumericOnly) {
    const chars = Array.from(text)
    const dotIdx = chars.indexOf('.')
    const intEnd = dotIdx === -1 ? chars.length : dotIdx
    let digitsRight = 0
    for (let i = intEnd - 1; i >= 0; i -= 1) {
      if (/\d/.test(chars[i]!))
        digitsRight += 1
    }
    let place = digitsRight
    return chars.map((ch, idx) => {
      if (/\d/.test(ch)) {
        const key = idx < intEnd ? `d-int-${place--}` : `d-frac-${idx - intEnd}`
        return alloc(key, ch, 'digit')
      }
      return alloc(`sym-${ch}`, ch, 'symbol')
    })
  }

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter(locale, { granularity: 'grapheme' })
    const out: MorphSegment[] = []
    for (const part of seg.segment(text))
      out.push(alloc(`g-${part.segment}`, part.segment))
    return out
  }

  return Array.from(text).map(ch => alloc(`g-${ch}`, ch))
}

export class TextMorphEngine {
  private element: HTMLElement
  private options: Required<Pick<TextMorphEngineOptions, 'durationMs' | 'easing' | 'locale' | 'disabled' | 'respectReducedMotion' | 'debug' | 'scale' | 'numbers'>> & Pick<TextMorphEngineOptions, 'spring' | 'decimals' | 'onAnimationStart' | 'onAnimationComplete' | 'onAnimationCancel'>
  private previousSegments: MorphSegment[] = []
  private isInitialRender = true
  private activeAnimations: Animation[] = []

  constructor(options: TextMorphEngineOptions) {
    this.element = options.element
    this.options = {
      durationMs: options.durationMs ?? MORPH_DEFAULTS.durationMs,
      easing: options.easing ?? MORPH_DEFAULTS.easing,
      locale: options.locale ?? MORPH_DEFAULTS.locale,
      disabled: options.disabled ?? MORPH_DEFAULTS.disabled,
      respectReducedMotion: options.respectReducedMotion ?? MORPH_DEFAULTS.respectReducedMotion,
      debug: options.debug ?? MORPH_DEFAULTS.debug,
      scale: options.scale ?? MORPH_DEFAULTS.scale,
      numbers: options.numbers ?? MORPH_DEFAULTS.numbers,
      spring: options.spring,
      decimals: options.decimals,
      onAnimationStart: options.onAnimationStart,
      onAnimationComplete: options.onAnimationComplete,
      onAnimationCancel: options.onAnimationCancel,
    }
    this.element.setAttribute('tx-morph-root', '')
    if (this.options.debug)
      this.element.setAttribute('tx-morph-debug', '')
    else
      this.element.removeAttribute('tx-morph-debug')
  }

  private cancelActive(): void {
    if (this.activeAnimations.length === 0)
      return
    for (const anim of this.activeAnimations)
      anim.cancel()
    this.activeAnimations = []
    this.element.removeAttribute('tx-morph-animating')
    this.options.onAnimationCancel?.()
  }

  update(value: string | number, _cursorIndex?: number): void {
    if (!hasDocument())
      return
    const formatted = formatMorphValue(value, this.options.locale, this.options.decimals)
    const skipAnimation = this.options.disabled || (this.options.respectReducedMotion && isReducedMotionPreferred())

    this.cancelActive()

    if (skipAnimation) {
      this.previousSegments = []
      this.isInitialRender = true
      this.element.textContent = formatted
      return
    }

    const nextSegments = segmentText(formatted, this.options.locale, this.options.numbers)
    const prevIds = new Set(this.previousSegments.map(s => s.id))
    const prevRects = new Map<string, DOMRect>()

    if (!this.isInitialRender) {
      for (const child of Array.from(this.element.children)) {
        const id = child.getAttribute('tx-morph-id')
        if (id)
          prevRects.set(id, child.getBoundingClientRect())
      }
    }

    const fragment = document.createDocumentFragment()
    const sr = document.createElement('span')
    sr.setAttribute('tx-morph-sr', '')
    sr.textContent = formatted
    fragment.appendChild(sr)

    const built: Array<{ el: HTMLSpanElement, seg: MorphSegment, existed: boolean }> = []
    for (const seg of nextSegments) {
      const span = document.createElement('span')
      span.setAttribute('tx-morph-item', '')
      span.setAttribute('tx-morph-id', seg.id)
      span.setAttribute('aria-hidden', 'true')
      if (seg.kind) {
        span.setAttribute('tx-morph-kind', seg.kind)
        span.setAttribute('tx-morph-slot', '')
      }
      span.textContent = seg.string
      fragment.appendChild(span)
      built.push({ el: span, seg, existed: prevIds.has(seg.id) })
    }

    this.element.replaceChildren(fragment)

    if (this.isInitialRender) {
      this.isInitialRender = false
      this.previousSegments = nextSegments
      return
    }

    const timing = this.options.spring
      ? compileSpringCurve(this.options.spring)
      : { durationMs: this.options.durationMs, easing: this.options.easing }

    // Validate CSS easing through tuffex-core's single easing evaluator
    resolveCssEase(timing.easing)

    const anims: Animation[] = []
    for (const { el, seg, existed } of built) {
      if (typeof el.animate !== 'function')
        continue
      const prevRect = prevRects.get(seg.id)
      if (existed && prevRect) {
        const nextRect = el.getBoundingClientRect()
        const dx = prevRect.left - nextRect.left
        const dy = prevRect.top - nextRect.top
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          anims.push(el.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
            { duration: timing.durationMs, easing: timing.easing },
          ))
        }
      }
      else {
        const enterFrom = seg.kind === 'digit'
          ? { opacity: 0, transform: 'translateY(0.55em)' }
          : { opacity: 0, transform: this.options.scale ? 'scale(0.9)' : 'translateY(0.15em)' }
        anims.push(el.animate(
          [enterFrom, { opacity: 1, transform: 'none' }],
          { duration: timing.durationMs, easing: timing.easing },
        ))
      }
    }

    this.previousSegments = nextSegments

    if (anims.length > 0) {
      this.activeAnimations = anims
      this.element.setAttribute('tx-morph-animating', '')
      this.options.onAnimationStart?.()
      Promise.allSettled(anims.map(a => a.finished)).then(() => {
        if (this.activeAnimations === anims) {
          this.activeAnimations = []
          this.element.removeAttribute('tx-morph-animating')
          this.options.onAnimationComplete?.()
        }
      })
    }
  }

  destroy(): void {
    this.cancelActive()
    this.previousSegments = []
    this.isInitialRender = true
  }
}

export class MorphController {
  private engine: TextMorphEngine | null = null

  static serializeConfig(options: MorphControllerOptions): string {
    return JSON.stringify({
      durationMs: options.durationMs,
      easing: options.easing,
      spring: options.spring,
      locale: options.locale,
      disabled: options.disabled,
      respectReducedMotion: options.respectReducedMotion,
      debug: options.debug,
      scale: options.scale,
      numbers: options.numbers,
      decimals: options.decimals,
    })
  }

  attach(element: HTMLElement, options: MorphControllerOptions = {}): void {
    this.destroy()
    this.engine = new TextMorphEngine({ element, ...options })
  }

  update(text: string | number, cursorIndex?: number): void {
    this.engine?.update(text, cursorIndex)
  }

  destroy(): void {
    this.engine?.destroy()
    this.engine = null
  }
}

export interface TxTextMorphProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  text: string | number
  tag?: ElementType
  durationMs?: number
  easing?: string
  spring?: MorphSpring
  scale?: boolean
  numbers?: boolean
  decimals?: number
  locale?: string
  cursorIndex?: number
  disabled?: boolean
  respectReducedMotion?: boolean
  debug?: boolean
  onAnimationStart?: () => void
  onAnimationComplete?: () => void
  onAnimationCancel?: () => void
}

export const TxTextMorph = forwardRef<HTMLElement, TxTextMorphProps>((
  {
    text,
    tag: Tag = 'span',
    durationMs = MORPH_DEFAULTS.durationMs,
    easing = MORPH_DEFAULTS.easing,
    spring,
    scale = MORPH_DEFAULTS.scale,
    numbers = MORPH_DEFAULTS.numbers,
    decimals,
    locale = MORPH_DEFAULTS.locale,
    cursorIndex,
    disabled = MORPH_DEFAULTS.disabled,
    respectReducedMotion = MORPH_DEFAULTS.respectReducedMotion,
    debug = MORPH_DEFAULTS.debug,
    onAnimationStart,
    onAnimationComplete,
    onAnimationCancel,
    className,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const controllerRef = useRef<MorphController | null>(null)
  const callbacksRef = useRef({ onAnimationStart, onAnimationComplete, onAnimationCancel })
  callbacksRef.current = { onAnimationStart, onAnimationComplete, onAnimationCancel }

  const configKey = useMemo(
    () => MorphController.serializeConfig({
      durationMs,
      easing,
      spring,
      scale,
      numbers,
      decimals,
      locale,
      disabled,
      respectReducedMotion,
      debug,
    }),
    [durationMs, easing, spring, scale, numbers, decimals, locale, disabled, respectReducedMotion, debug],
  )

  useEffect(() => {
    const el = rootRef.current
    if (!el)
      return
    const ctrl = controllerRef.current ?? new MorphController()
    controllerRef.current = ctrl
    ctrl.attach(el, {
      durationMs,
      easing,
      spring,
      scale,
      numbers,
      decimals,
      locale,
      disabled,
      respectReducedMotion,
      debug,
      onAnimationStart: () => callbacksRef.current.onAnimationStart?.(),
      onAnimationComplete: () => callbacksRef.current.onAnimationComplete?.(),
      onAnimationCancel: () => callbacksRef.current.onAnimationCancel?.(),
    })
    ctrl.update(text, cursorIndex)
    return () => {
      ctrl.destroy()
    }
  }, [configKey])

  useEffect(() => {
    controllerRef.current?.update(text, cursorIndex)
  }, [text, cursorIndex])

  return (
    <Tag
      ref={mergeRefs(ref, rootRef)}
      className={cn('tx-text-morph', className)}
      {...rest}
    />
  )
})

TxTextMorph.displayName = 'TxTextMorph'
