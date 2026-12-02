import type { CSSProperties, HTMLAttributes } from 'react'
import { forwardRef } from 'react'
import { cn } from '../utils/cn'

export type SpinnerVariant = 'ring' | 'spokes'
export type TxSpinnerVariant = SpinnerVariant

export interface TxSpinnerProps extends HTMLAttributes<HTMLSpanElement> {
  size?: number
  strokeWidth?: number
  /** Visual style of the spinner. Defaults to `'ring'`. */
  variant?: SpinnerVariant
  fallback?: boolean
  visible?: boolean
  label?: string
}

const SPOKE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const

export const TxSpinner = forwardRef<HTMLSpanElement, TxSpinnerProps>((
  {
    size = 16,
    strokeWidth = 2,
    variant = 'ring',
    fallback = false,
    visible = true,
    label = 'Loading',
    className,
    style,
    ...rest
  },
  ref,
) => {
  if (!visible)
    return null

  const cssVars = {
    '--tx-spinner-size': `${size}px`,
    '--tx-spinner-stroke': String(strokeWidth),
    ...style,
  } as CSSProperties

  return (
    <span
      ref={ref}
      className={cn(
        'tx-spinner',
        `tx-spinner--${variant}`,
        { 'is-fallback': fallback },
        className,
      )}
      data-variant={variant}
      style={cssVars}
      role="status"
      aria-busy="true"
      aria-live="polite"
      aria-label={label}
      {...rest}
    >
      {fallback
        ? (
            <svg className="tx-spinner__svg" viewBox="0 0 24 24" width={size} height={size}>
              <circle
                className="tx-spinner__circle"
                cx="12"
                cy="12"
                r="10"
                fill="none"
                stroke="currentColor"
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray="31.416"
                strokeDashoffset="31.416"
              />
            </svg>
          )
        : variant === 'spokes'
          ? (
              <svg
                className="tx-spinner__spokes"
                viewBox="0 0 24 24"
                width={size}
                height={size}
                aria-hidden="true"
              >
                {SPOKE_INDICES.map(index => (
                  <rect
                    key={index}
                    className="tx-spinner__spoke"
                    x={10.9}
                    y={1.25}
                    width={2.2}
                    height={6}
                    rx={1.1}
                    fill="currentColor"
                    transform={`rotate(${index * 45} 12 12)`}
                    style={{ '--tx-spoke-i': index } as CSSProperties}
                  />
                ))}
              </svg>
            )
          : (
              <div className="tx-spinner-container">
                <div className="tx-spinner-container-ball" />
                <div className="tx-spinner-container-float" />
              </div>
            )}
    </span>
  )
})
