import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { forwardRef } from 'react'
import { cn, toCssUnit } from '../../utils/cn'

export interface TxGradientBorderProps extends HTMLAttributes<HTMLElement> {
  /** Root element. */
  as?: ElementType
  /** Ring thickness, which is also the blur of its glow; a number is in px. */
  borderWidth?: string | number
  /** Corner radius of the ring and the clipped content; a number is in px. */
  borderRadius?: string | number
  /** Space between the ring and the content; a number is in px. */
  padding?: string | number
  /** Seconds per full turn of the gradient. */
  animationDuration?: number
}

/** A rotating brand-gradient ring with a soft glow around its content. */
export const TxGradientBorder = forwardRef<HTMLElement, TxGradientBorderProps>((
  {
    as: Root = 'div',
    borderWidth = '2px',
    borderRadius = '12px',
    padding = '12px',
    animationDuration = 4,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootStyle = {
    '--tx-gradient-border-width': toCssUnit(borderWidth),
    '--tx-gradient-border-radius': toCssUnit(borderRadius),
    '--tx-gradient-inner-padding': toCssUnit(padding),
    '--tx-gradient-duration': `${animationDuration}s`,
    ...style,
  } as CSSProperties

  return (
    <Root ref={ref} {...rest} className={cn('tx-gradient-border', className)} style={rootStyle}>
      <span className="tx-gradient-border__ring" aria-hidden="true" />
      <span className="tx-gradient-border__inner">
        {children}
      </span>
    </Root>
  )
})
TxGradientBorder.displayName = 'TxGradientBorder'
