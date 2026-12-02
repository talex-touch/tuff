// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { HTMLAttributes, KeyboardEvent, PointerEvent } from 'react'
import { forwardRef, useCallback, useEffect, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { useMorphWindow } from './shared'

export interface AllocationSegment {
  key: string
  /** Full name, used by the detail panel and the accessible name. */
  label: string
  /** Short code for the legend chip, e.g. 'VAN'. Falls back to `label`. */
  short?: string
  /** Share of the whole, 0–100. */
  percent: number
  /** Headline figure for the segment, e.g. '$51,785'. */
  amount?: string
  /** Fill colour. Falls back to the accent-then-ink ladder by position. */
  color?: string
  /** Body copy for the optional detail panel. */
  description?: string
}

export interface TxAllocationBarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue'> {
  segments: AllocationSegment[]
  /** Controlled selected segment key. */
  value?: string
  /** Alias for Vue `modelValue` parity. */
  modelValue?: string
  /** Initial selected segment key for uncontrolled usage. */
  defaultValue?: string
  /** Legend chips under the bar. @default true */
  legend?: boolean
  /** Panel echoing the active segment's label and description. @default false */
  detail?: boolean
  /** Accessible name for the segment group. @default 'Allocation segments' */
  ariaLabel?: string
  /** @default `${percent}%` */
  percentFormatter?: (percent: number) => string
  /** Called with the new selected segment key. */
  onValueChange?: (key: string) => void
  /** Called with the newly selected segment object. */
  onChange?: (segment: AllocationSegment) => void
}

const TRACK_GAP = 2

const FALLBACK_COLORS = [
  'var(--tx-bui-accent, var(--tx-color-primary, #409eff))',
  'var(--tx-bui-ink, var(--tx-text-color-primary, #303133))',
  'var(--tx-bui-ink-2, var(--tx-text-color-regular, #606266))',
  'var(--tx-bui-ink-3, var(--tx-text-color-secondary, #909399))',
] as const

function colorOf(segment: AllocationSegment, index: number): string {
  return segment.color ?? FALLBACK_COLORS[Math.min(index, FALLBACK_COLORS.length - 1)]!
}

export const TxAllocationBar = forwardRef<HTMLDivElement, TxAllocationBarProps>((
  {
    segments,
    value,
    modelValue,
    defaultValue,
    legend = true,
    detail = false,
    ariaLabel = 'Allocation segments',
    percentFormatter,
    onValueChange,
    onChange,
    className,
    ...rest
  },
  ref,
) => {
  const controlled = value ?? modelValue
  const fallbackKey = defaultValue ?? segments[0]?.key ?? ''
  const [selectedKey, setSelectedKey] = useControllableState<string>({
    value: controlled,
    defaultValue: fallbackKey,
    onChange: onValueChange,
  })

  const activeIndex = (() => {
    const idx = segments.findIndex(seg => seg.key === selectedKey)
    return idx === -1 ? 0 : idx
  })()

  const activeSegment = segments[activeIndex]
  const activeKey = activeSegment?.key ?? selectedKey
  const activeColor = activeSegment ? colorOf(activeSegment, activeIndex) : undefined
  const morphing = useMorphWindow(activeKey, 150)

  const controlRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const sweepRef = useRef<{ origin: string | undefined, current: string | undefined, pointerId: number } | null>(null)

  const totalGap = Math.max(0, segments.length - 1) * TRACK_GAP

  const widthOf = (percent: number): string => {
    const gapShare = totalGap * (percent / 100)
    return gapShare === 0 ? `${percent}%` : `calc(${percent}% - ${+gapShare.toFixed(4)}px)`
  }

  const formatPercent = (percent: number): string => {
    return percentFormatter ? percentFormatter(percent) : `${percent}%`
  }

  const selectSegment = useCallback((segment: AllocationSegment) => {
    if (segment.key === activeKey)
      return
    setSelectedKey(segment.key)
    onChange?.(segment)
  }, [activeKey, onChange, setSelectedKey])

  const selectAndFocus = useCallback((index: number, set: 'segment' | 'chip' = 'segment') => {
    const segment = segments[index]
    if (!segment)
      return
    if (controlRef.current?.contains(document.activeElement)) {
      controlRef.current
        .querySelector<HTMLElement>(`[data-tx-set="${set}"][data-tx-index="${index}"]`)
        ?.focus({ preventScroll: true })
    }
    selectSegment(segment)
  }, [segments, selectSegment])

  const onArrowKey = (event: KeyboardEvent<HTMLButtonElement>, index: number, set: 'segment' | 'chip') => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
    if (step === 0 || segments.length === 0)
      return
    event.preventDefault()
    const count = segments.length
    const next = (index + step + count) % count
    controlRef.current
      ?.querySelector<HTMLElement>(`[data-tx-set="${set}"][data-tx-index="${next}"]`)
      ?.focus()
    const seg = segments[next]
    if (seg)
      selectSegment(seg)
  }

  const segmentAt = useCallback((clientX: number): number => {
    let nearest = -1
    let distance = Number.POSITIVE_INFINITY
    trackRef.current?.querySelectorAll<HTMLElement>('[data-tx-set="segment"]').forEach((element, index) => {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0)
        return
      const gap = Math.max(rect.left - clientX, 0, clientX - rect.right)
      if (gap < distance) {
        distance = gap
        nearest = index
      }
    })
    return nearest
  }, [])

  const sweepTo = useCallback((clientX: number) => {
    const sweep = sweepRef.current
    if (!sweep)
      return
    const index = segmentAt(clientX)
    const seg = segments[index]
    if (!seg || seg.key === sweep.current)
      return
    sweep.current = seg.key
    selectAndFocus(index, 'segment')
  }, [segmentAt, segments, selectAndFocus])

  const cancelSweep = useCallback(() => {
    const sweep = sweepRef.current
    sweepRef.current = null
    setScrubbing(false)
    if (!sweep?.origin)
      return
    const originIdx = segments.findIndex(seg => seg.key === sweep.origin)
    if (originIdx >= 0)
      selectAndFocus(originIdx, 'segment')
  }, [segments, selectAndFocus])

  useEffect(() => {
    if (!scrubbing)
      return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelSweep()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [scrubbing, cancelSweep])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse')
      return
    sweepRef.current = { origin: activeKey, current: activeKey, pointerId: event.pointerId }
    setScrubbing(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      catch {
        // jsdom / synthetic pointer events may not support capture
      }
    }
    sweepTo(event.clientX)
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!sweepRef.current || sweepRef.current.pointerId !== event.pointerId)
      return
    sweepTo(event.clientX)
  }

  const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!sweepRef.current || sweepRef.current.pointerId !== event.pointerId)
      return
    sweepRef.current = null
    setScrubbing(false)
  }

  return (
    <div
      ref={ref}
      className={cn('tx-bui-allocation-bar', { 'is-morphing': morphing }, className)}
      {...rest}
    >
      <div
        ref={controlRef}
        className="tx-bui-allocation-bar__control"
        role="radiogroup"
        aria-label={ariaLabel}
      >
        <div
          ref={trackRef}
          className={cn('tx-bui-allocation-bar__track', { 'is-scrubbing': scrubbing })}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={cancelSweep}
          onLostPointerCapture={handlePointerEnd}
        >
          {segments.map((segment, index) => {
            const isActive = segment.key === activeKey
            return (
              <button
                key={segment.key}
                type="button"
                role="radio"
                className={cn('tx-bui-allocation-bar__segment', { 'is-active': isActive })}
                style={{ width: widthOf(segment.percent), background: colorOf(segment, index) }}
                aria-checked={isActive}
                aria-label={`${segment.label}: ${formatPercent(segment.percent)}`}
                tabIndex={isActive ? 0 : -1}
                data-tx-set="segment"
                data-tx-index={index}
                onClick={() => selectSegment(segment)}
                onKeyDown={e => onArrowKey(e, index, 'segment')}
              >
                <span className="tx-bui-allocation-bar__sheen" aria-hidden="true" />
              </button>
            )
          })}
        </div>

        {legend && (
          <div className="tx-bui-allocation-bar__legend">
            {segments.map((segment, index) => {
              const isActive = segment.key === activeKey
              return (
                <button
                  key={segment.key}
                  type="button"
                  role="radio"
                  className={cn('tx-bui-allocation-bar__chip', { 'is-active': isActive })}
                  aria-checked={isActive}
                  tabIndex={isActive ? 0 : -1}
                  data-tx-set="chip"
                  data-tx-index={index}
                  onClick={() => selectSegment(segment)}
                  onKeyDown={e => onArrowKey(e, index, 'chip')}
                >
                  <span
                    className="tx-bui-allocation-bar__dot"
                    aria-hidden="true"
                    style={{ background: colorOf(segment, index) }}
                  />
                  {segment.short ?? segment.label}
                  <span className="tx-bui-allocation-bar__percent">{formatPercent(segment.percent)}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {detail && activeSegment && (
        <div className="tx-bui-allocation-bar__detail">
          <div className="tx-bui-allocation-bar__detail-head">
            <span className="tx-bui-allocation-bar__detail-title">
              <span
                className="tx-bui-allocation-bar__detail-dot"
                aria-hidden="true"
                style={{ background: activeColor }}
              />
              <span
                className="tx-bui-allocation-bar__detail-label"
                style={{ color: activeColor }}
              >
                {activeSegment.label}
              </span>
            </span>
            <span className="tx-bui-allocation-bar__detail-percent">
              {formatPercent(activeSegment.percent)}
            </span>
          </div>
          {activeSegment.description && (
            <span className="tx-bui-allocation-bar__detail-body">
              {activeSegment.description}
            </span>
          )}
        </div>
      )}
    </div>
  )
})

TxAllocationBar.displayName = 'TxAllocationBar'
