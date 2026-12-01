// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes } from 'react'
import { forwardRef } from 'react'
import { cn } from '../../utils/cn'

export interface TxSignalMeterProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** Number of filled bars. Clamped into `[0, max]`. */
  value: number
  /** Total bar count. @default 3 */
  max?: number
  /**
   * Fill colour for the lit bars, any CSS colour. Defaults to `currentColor`, so an
   * unstyled meter inherits its container's tone.
   */
  tone?: string
  /**
   * Accessible name, e.g. `'High confidence'`. Without it the meter is `aria-hidden`:
   * a meter always sits next to its own visible text label.
   */
  label?: string
  /** Bar height in px. @default 10 */
  barHeight?: number
  /** Bar width in px. @default 4 */
  barWidth?: number
}

export const TxSignalMeter = forwardRef<HTMLSpanElement, TxSignalMeterProps>((
  {
    value,
    max = 3,
    tone = 'currentColor',
    label,
    barHeight = 10,
    barWidth = 4,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const bars = Math.max(0, Math.trunc(max))
  const filled = Math.min(bars, Math.max(0, Math.trunc(value)))

  const rootStyle = {
    '--tx-bui-signal-meter-height': `${barHeight}px`,
    '--tx-bui-signal-meter-width': `${barWidth}px`,
    '--tx-bui-signal-meter-tone': tone,
    ...style,
  } as CSSProperties

  return (
    <span
      ref={ref}
      className={cn('tx-bui-signal-meter', className)}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      style={rootStyle}
      {...rest}
    >
      {Array.from({ length: bars }, (_, index) => index + 1).map(bar => (
        <span
          key={bar}
          className={cn('tx-bui-signal-meter__bar', { 'is-filled': bar <= filled })}
        />
      ))}
    </span>
  )
})

TxSignalMeter.displayName = 'TxSignalMeter'
