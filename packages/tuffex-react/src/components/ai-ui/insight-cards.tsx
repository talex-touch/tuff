// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useImperativeHandle, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxButton } from '../TxButton'

export interface InsightPage {
  key: string
  prose?: string
  suggestion?: string
}

export interface InsightCardsProps {
  pages: InsightPage[]
  activeIndex?: number
  defaultActiveIndex?: number
  /** @default 'Insights' */
  title?: string
  /** @default true */
  showCount?: boolean
  /** @default true */
  loop?: boolean
  /** @default 'Previous insight' */
  previousLabel?: string
  /** @default 'Next insight' */
  nextLabel?: string
}

export interface TxInsightCardsHandle {
  previous: () => void
  next: () => void
  goTo: (next: number) => void
}

export interface TxInsightCardsProps
  extends InsightCardsProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof InsightCardsProps | 'children' | 'onChange' | 'title'> {
  onActiveIndexChange?: (index: number) => void
  onChange?: (page: InsightPage, index: number) => void
  onFollowUp?: (page: InsightPage) => void
  children?: ReactNode | ((ctx: { page: InsightPage, index: number }) => ReactNode)
  renderProse?: (ctx: { page: InsightPage, index: number }) => ReactNode
  renderFollowUp?: (ctx: { page: InsightPage, index: number }) => ReactNode
}

export const TxInsightCards = forwardRef<TxInsightCardsHandle, TxInsightCardsProps>((
  {
    pages,
    activeIndex,
    defaultActiveIndex = 0,
    title = 'Insights',
    showCount = true,
    loop = true,
    previousLabel = 'Previous insight',
    nextLabel = 'Next insight',
    onActiveIndexChange,
    onChange,
    onFollowUp,
    children,
    renderProse,
    renderFollowUp,
    className,
    ...rest
  },
  ref,
) => {
  const [internalIndex, setInternalIndex] = useState(defaultActiveIndex)
  const isControlled = activeIndex !== undefined
  const rawIndex = isControlled ? activeIndex : internalIndex
  const index = pages.length === 0 ? 0 : Math.min(Math.max(rawIndex, 0), pages.length - 1)
  const page = pages[index]
  const canGoBack = loop || index > 0
  const canGoForward = loop || index < pages.length - 1

  const goTo = (next: number): void => {
    const total = pages.length
    if (total === 0)
      return

    const wrapped = loop
      ? ((next % total) + total) % total
      : Math.min(Math.max(next, 0), total - 1)

    if (wrapped === index)
      return

    if (!isControlled)
      setInternalIndex(wrapped)

    onActiveIndexChange?.(wrapped)
    const target = pages[wrapped]
    if (target)
      onChange?.(target, wrapped)
  }

  const previous = (): void => goTo(index - 1)
  const next = (): void => goTo(index + 1)

  useImperativeHandle(ref, () => ({ previous, next, goTo }))

  const followUp = (): void => {
    if (page)
      onFollowUp?.(page)
  }

  return (
    <div className={cn('tx-bui-insight-cards', className)} {...rest}>
      <div className="tx-bui-insight-cards__header">
        <span className="tx-bui-insight-cards__heading">
          <span className="tx-bui-insight-cards__title">{title}</span>
          {showCount && <span className="tx-bui-insight-cards__count">{pages.length}</span>}
        </span>
        <span className="tx-bui-insight-cards__pager">
          <TxButton
            className="tx-bui-insight-cards__step"
            size="sm"
            variant="bare"
            aria-label={previousLabel}
            disabled={!canGoBack || pages.length === 0}
            onClick={previous}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </TxButton>
          <TxButton
            className="tx-bui-insight-cards__step"
            size="sm"
            variant="bare"
            aria-label={nextLabel}
            disabled={!canGoForward || pages.length === 0}
            onClick={next}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </TxButton>
        </span>
      </div>

      {page && (
        <div className="tx-bui-insight-cards__body">
          {(renderProse || page.prose) && (
            <p className="tx-bui-insight-cards__prose">
              {renderProse ? renderProse({ page, index }) : page.prose}
            </p>
          )}

          <div className="tx-bui-insight-cards__card">
            {typeof children === 'function' ? children({ page, index }) : children}
          </div>

          {renderFollowUp
            ? renderFollowUp({ page, index })
            : page.suggestion
              ? (
                  <TxButton
                    className="tx-bui-insight-cards__follow-up"
                    size="sm"
                    variant="secondary"
                    round
                    onClick={followUp}
                  >
                    {page.suggestion}
                  </TxButton>
                )
              : null}
        </div>
      )}
    </div>
  )
})

TxInsightCards.displayName = 'TxInsightCards'

export type InsightMetricTone = 'positive' | 'negative' | 'neutral'

export interface InsightMetricProps {
  label: string
  color?: string
  value?: number
  delta?: string
  /** @default '%' */
  unit?: string
  /** @default 2 */
  precision?: number
  detail?: string
  tone?: InsightMetricTone
  formatter?: (value: number) => string
}

export interface TxInsightMetricProps
  extends InsightMetricProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof InsightMetricProps | 'children'> {
  children?: ReactNode
}

export const TxInsightMetric = forwardRef<HTMLDivElement, TxInsightMetricProps>((
  {
    label,
    color,
    value,
    delta,
    unit = '%',
    precision = 2,
    detail,
    tone,
    formatter,
    children,
    className,
    ...rest
  },
  ref,
) => {
  const resolvedTone: InsightMetricTone = tone
    ?? (value === undefined || value === 0 ? 'neutral' : value > 0 ? 'positive' : 'negative')

  const headline = (() => {
    if (delta !== undefined)
      return delta
    if (value === undefined)
      return ''
    if (formatter)
      return formatter(value)
    const magnitude = Math.abs(value).toFixed(precision)
    const sign = value > 0 ? '+' : value < 0 ? '−' : ''
    return `${sign}${magnitude}${unit}`
  })()

  return (
    <div
      ref={ref}
      className={cn('tx-bui-insight-metric', `is-${resolvedTone}`, className)}
      {...rest}
    >
      <span className="tx-bui-insight-metric__label">
        {color && (
          <span
            className="tx-bui-insight-metric__dot"
            aria-hidden="true"
            style={{ background: color }}
          />
        )}
        {label}
      </span>
      {headline && <span className="tx-bui-insight-metric__value">{headline}</span>}
      {(children || detail) && (
        <code className="tx-bui-insight-metric__detail">
          {children ?? detail}
        </code>
      )}
    </div>
  )
})

TxInsightMetric.displayName = 'TxInsightMetric'
