import type { ButtonHTMLAttributes } from 'react'
import type { TxStatusTone } from '../TxStatusBadge'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxTextTransformer } from '../pro/text-transformer'
import { readReducedMotion } from './hooks'

const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

const LABEL_DELAY_MS = 50
const LABEL_FADE_MS = 280
const LABEL_BLUR_PX = 6
const WIDTH_MS = 300
const MORPH_MS = LABEL_DELAY_MS + Math.max(LABEL_FADE_MS, WIDTH_MS)
const EASE_OUT_STRONG = 'cubic-bezier(0.23, 1, 0.32, 1)'

export interface ModeChipProps {
  /** Visible text, and the button's accessible name. */
  label: string
  /** Leading icon class. @default '' */
  icon?: string
  /** Visual tone. @default 'muted' */
  tone?: TxStatusTone
  /** @default false */
  disabled?: boolean
}

export interface TxModeChipProps
  extends ModeChipProps,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof ModeChipProps | 'children'> {}

function layoutWidth(el: HTMLElement): number {
  const width = Number.parseFloat(getComputedStyle(el).width)
  return Number.isNaN(width) ? el.getBoundingClientRect().width : width
}

export const TxModeChip = forwardRef<HTMLButtonElement, TxModeChipProps>((
  {
    label,
    icon = '',
    tone = 'muted',
    disabled = false,
    className,
    type = 'button',
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLButtonElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs<HTMLButtonElement>(ref, rootRef), [ref])

  const [displayLabel, setDisplayLabel] = useState(label)
  const [morphing, setMorphing] = useState(false)
  const [resizing, setResizing] = useState(false)

  const prevKeyRef = useRef({ label, icon, tone })
  const prevWidthRef = useRef<number | null>(null)
  const labelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const widthAnimRef = useRef<Animation | null>(null)

  const stopWidth = (): void => {
    const running = widthAnimRef.current
    widthAnimRef.current = null
    running?.cancel()
    setResizing(false)
  }

  const clearTimers = (): void => {
    if (labelTimerRef.current !== null) {
      clearTimeout(labelTimerRef.current)
      labelTimerRef.current = null
    }
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
  }

  const runWidthFlip = (first: number | null): void => {
    const el = rootRef.current
    if (!el || first === null || typeof el.animate !== 'function' || readReducedMotion())
      return
    const last = layoutWidth(el)
    if (Math.abs(last - first) < 0.5)
      return
    stopWidth()
    const animation = el.animate(
      [{ width: `${first}px` }, { width: `${last}px` }],
      { duration: WIDTH_MS, easing: EASE_OUT_STRONG },
    )
    widthAnimRef.current = animation
    setResizing(true)
    animation.onfinish = () => {
      if (widthAnimRef.current !== animation)
        return
      widthAnimRef.current = null
      setResizing(false)
    }
  }

  useIsomorphicLayoutEffect(() => {
    const prev = prevKeyRef.current
    const changed = prev.label !== label || prev.icon !== icon || prev.tone !== tone
    if (!changed)
      return
    prevKeyRef.current = { label, icon, tone }

    clearTimers()
    if (readReducedMotion()) {
      stopWidth()
      setMorphing(false)
      setDisplayLabel(label)
      prevWidthRef.current = null
      return
    }

    setMorphing(true)
    runWidthFlip(prevWidthRef.current)

    if (displayLabel !== label) {
      labelTimerRef.current = setTimeout(() => {
        labelTimerRef.current = null
        const el = rootRef.current
        prevWidthRef.current = el ? layoutWidth(el) : null
        setDisplayLabel(label)
      }, LABEL_DELAY_MS)
    }

    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null
      setMorphing(false)
    }, MORPH_MS)
  }, [label, icon, tone])

  useIsomorphicLayoutEffect(() => {
    const el = rootRef.current
    if (!el)
      return
    if (prevWidthRef.current !== null) {
      const first = prevWidthRef.current
      prevWidthRef.current = null
      runWidthFlip(first)
    }
    prevWidthRef.current = layoutWidth(el)
  }, [displayLabel, icon])

  useEffect(() => {
    return () => {
      clearTimers()
      stopWidth()
    }
  }, [])

  return (
    <button
      ref={setRootRef}
      type={type}
      className={cn(
        'tx-mode-chip',
        `is-${tone}`,
        {
          'has-icon': Boolean(icon),
          'is-morphing': morphing,
          'is-resizing': resizing,
        },
        className,
      )}
      disabled={disabled}
      {...rest}
    >
      {icon && (
        <span className="tx-mode-chip__icon" aria-hidden="true">
          <i key={icon} className={cn('tx-mode-chip__glyph', icon)} />
        </span>
      )}
      <TxTextTransformer
        className="tx-mode-chip__label"
        mode="fade"
        text={displayLabel}
        durationMs={LABEL_FADE_MS}
        blurPx={LABEL_BLUR_PX}
      />
    </button>
  )
})

TxModeChip.displayName = 'TxModeChip'
