import type { CSSProperties, SVGAttributes } from 'react'
import { forwardRef, useId } from 'react'
import { cn, toCssUnit } from '../../utils/cn'

export interface TxTuffLogoStrokeProps extends Omit<SVGAttributes<SVGSVGElement>, 'children' | 'mode'> {
  size?: string | number
  /** `loop` is an alias of `breathe`. */
  mode?: 'once' | 'breathe' | 'hover' | 'loop'
  durationMs?: number
  strokeColor?: string
  fillStartColor?: string
  fillEndColor?: string
  outerStartColor?: string
  outerEndColor?: string
}

const CORE_PATH = 'M30,70 C35,65 45,65 50,70 Q55,75 60,70 L70,60 C75,55 75,45 70,40 L60,30 Q55,25 50,30 Q45,35 40,30 L30,40 C25,45 25,55 30,60 Z'

export const TxTuffLogoStroke = forwardRef<SVGSVGElement, TxTuffLogoStrokeProps>((
  {
    size = 120,
    mode = 'once',
    durationMs = 2200,
    strokeColor = '#4C4CFF',
    fillStartColor = '#199FFE',
    fillEndColor = '#810DC6',
    outerStartColor = '#D73E4D',
    outerEndColor = '#7F007F',
    className,
    style,
    ...rest
  },
  ref,
) => {
  const resolvedMode = mode === 'loop' ? 'breathe' : mode

  const componentId = `tx-tuff-logo-stroke-${useId()}`
  const fillGradientId = `${componentId}-fill`
  const outerGradientId = `${componentId}-outer`
  const blurFilterId = `${componentId}-blur`

  const rootStyle = {
    'width': toCssUnit(size),
    'height': toCssUnit(size),
    '--tx-tuff-logo-duration': `${durationMs}ms`,
    ...style,
  } as CSSProperties

  return (
    <svg
      ref={ref}
      className={cn(
        'tx-tuff-logo-stroke',
        {
          'is-once': resolvedMode === 'once',
          'is-breathe': resolvedMode === 'breathe',
          'is-hover': resolvedMode === 'hover',
        },
        className,
      )}
      style={rootStyle}
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Tuff logo stroke animation"
      {...rest}
    >
      <defs>
        <linearGradient id={fillGradientId} gradientTransform="rotate(45)">
          <stop offset="0%" stopColor={fillStartColor} />
          <stop offset="100%" stopColor={fillEndColor} />
        </linearGradient>
        <radialGradient id={outerGradientId} cx="50%" cy="50%" r="50%" fx="50%" fy="50%">
          <stop offset="0%" stopColor={outerStartColor} stopOpacity="0.4" />
          <stop offset="100%" stopColor={outerEndColor} stopOpacity="0.4" />
        </radialGradient>
        <filter id={blurFilterId} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.8" />
        </filter>
      </defs>

      <rect
        className="tx-tuff-logo-stroke__outline"
        x="15"
        y="15"
        width="70"
        height="70"
        rx="30"
        fill="none"
        stroke={strokeColor}
        strokeWidth="2"
        pathLength="100"
        filter={`url(#${blurFilterId})`}
      />
      <circle
        className="tx-tuff-logo-stroke__ring"
        cx="50"
        cy="50"
        r="32"
        fill="none"
        stroke={`url(#${outerGradientId})`}
        strokeWidth="3.6"
        pathLength="100"
      />
      <path
        className="tx-tuff-logo-stroke__core-fill"
        d={CORE_PATH}
        fill={`url(#${fillGradientId})`}
        filter={`url(#${blurFilterId})`}
      />
      <path
        className="tx-tuff-logo-stroke__core-stroke"
        d={CORE_PATH}
        fill="none"
        stroke={`url(#${fillGradientId})`}
        strokeWidth="2"
        pathLength="100"
      />
    </svg>
  )
})

TxTuffLogoStroke.displayName = 'TxTuffLogoStroke'
