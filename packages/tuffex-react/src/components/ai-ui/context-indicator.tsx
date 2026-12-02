import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef } from 'react'
import { cn } from '../../utils/cn'

export interface TxContextIndicatorDetailContext {
  ratio: number
  used: number
  max: number
}

export interface TxContextIndicatorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  usedTokens: number
  maxTokens: number
  /** Accessible label. @default 'Context usage' */
  label?: string
  /** Text next to the ring. @default (used, max) => '12.3K / 200K' */
  formatter?: (used: number, max: number) => string
  /** Optional detail render prop / node (Vue `#detail` slot). */
  detail?: ReactNode | ((ctx: TxContextIndicatorDetailContext) => ReactNode)
}

const RADIUS = 8
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

function compact(value: number): string {
  if (value >= 1_000_000)
    return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000)
    return `${(value / 1000).toFixed(1)}K`
  return `${Math.round(value)}`
}

export const TxContextIndicator = forwardRef<HTMLDivElement, TxContextIndicatorProps>((
  {
    usedTokens,
    maxTokens,
    label = 'Context usage',
    formatter,
    detail,
    className,
    title,
    ...rest
  },
  ref,
) => {
  const ratio = maxTokens <= 0 ? 0 : Math.min(1, Math.max(0, usedTokens / maxTokens))
  const dashOffset = CIRCUMFERENCE * (1 - ratio)
  const level = ratio > 0.95 ? 'danger' : ratio > 0.8 ? 'warning' : 'ok'
  const text = (formatter ?? ((used: number, max: number) => `${compact(used)} / ${compact(max)}`))(usedTokens, maxTokens)
  const percentText = `${Math.round(ratio * 100)}%`
  const detailNode = typeof detail === 'function' ? detail({ ratio, used: usedTokens, max: maxTokens }) : detail

  return (
    <div
      ref={ref}
      className={cn('tx-context-indicator', className)}
      data-level={level}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={maxTokens}
      aria-valuenow={usedTokens}
      title={title ?? `${text} (${percentText})`}
      {...rest}
    >
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
        <circle className="tx-context-indicator__track" cx="10" cy="10" r={RADIUS} />
        <circle
          className="tx-context-indicator__arc"
          cx="10"
          cy="10"
          r={RADIUS}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <span className="tx-context-indicator__text">{text}</span>
      {detailNode}
    </div>
  )
})

TxContextIndicator.displayName = 'TxContextIndicator'
