import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { forwardRef } from 'react'
import { cn, toCssUnit } from '../../utils/cn'

export type TxOutlineShape = 'circle' | 'rect' | 'squircle'

export type TxOutlineBorderVariant = 'border' | 'ring' | 'ring-offset' | 'ring-inset'

export type TxOutlineClipMode = 'none' | 'overflow' | 'clipPath' | 'mask'

export type TxOutlineClipShape = 'auto' | 'circle' | 'rounded' | 'squircle' | 'hexagon'

type ResolvedClipShape = Exclude<TxOutlineClipShape, 'auto'>

export interface TxOutlineBorderProps extends HTMLAttributes<HTMLElement> {
  /** Root element. */
  as?: ElementType
  variant?: TxOutlineBorderVariant
  shape?: TxOutlineShape

  /** Overrides the radius `shape` implies; a number is in px. */
  borderRadius?: string | number

  borderWidth?: string | number
  borderColor?: string
  borderStyle?: 'solid' | 'dashed' | 'dotted'

  /** Ring thickness for the ring variants; defaults to `borderWidth`. */
  ringWidth?: string | number
  /** Ring colour for the ring variants; defaults to `borderColor`. */
  ringColor?: string

  /** Gap between the content and the ring in `ring-offset`; a number is in px. */
  offset?: string | number
  /** Colour that fills the `ring-offset` gap. */
  offsetBg?: string

  padding?: string | number

  clipMode?: TxOutlineClipMode
  /** Shape the content is clipped to; `auto` follows `shape`. */
  clipShape?: TxOutlineClipShape
}

function radiusForShape(shape: TxOutlineShape): string {
  switch (shape) {
    case 'circle':
      return '9999px'
    case 'squircle':
      return '24%'
    case 'rect':
    default:
      return '12px'
  }
}

function shapeToClipShape(shape: TxOutlineShape): ResolvedClipShape {
  switch (shape) {
    case 'circle':
      return 'circle'
    case 'squircle':
      return 'squircle'
    case 'rect':
    default:
      return 'rounded'
  }
}

function resolveClipPath(shape: ResolvedClipShape): string {
  if (shape === 'circle')
    return 'circle(50% at 50% 50%)'
  if (shape === 'hexagon')
    return 'polygon(50% 1%, 93% 25%, 93% 75%, 50% 99%, 7% 75%, 7% 25%)'
  return 'inset(0 round var(--tx-outline-radius))'
}

function resolveMaskSvg(shape: ResolvedClipShape): string | null {
  if (shape === 'circle')
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="black"/></svg>'

  if (shape === 'hexagon')
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polygon points="50 1 93 25 93 75 50 99 7 75 7 25" fill="black"/></svg>'

  if (shape === 'squircle')
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M50 0C16 0 0 16 0 50s16 50 50 50 50-16 50-50S84 0 50 0Z" fill="black"/></svg>'

  return null
}

function clipStyleFor(mode: TxOutlineClipMode, shape: ResolvedClipShape): CSSProperties | undefined {
  if (mode === 'overflow')
    return { borderRadius: 'var(--tx-outline-radius)', overflow: 'hidden' }

  if (mode === 'clipPath')
    return { clipPath: resolveClipPath(shape) }

  if (mode === 'mask') {
    const svg = resolveMaskSvg(shape)
    if (!svg)
      return undefined

    const url = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`
    return {
      WebkitMaskImage: url,
      maskImage: url,
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskSize: '100% 100%',
      maskSize: '100% 100%',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
    }
  }

  return undefined
}

/** Draws a border or a ring (optionally offset) around its content, and clips the content to a shape. */
export const TxOutlineBorder = forwardRef<HTMLElement, TxOutlineBorderProps>((
  {
    as: Root = 'div',
    variant = 'ring-offset',
    shape = 'circle',
    borderRadius,
    borderWidth = '1px',
    borderColor = 'var(--tx-border-color)',
    borderStyle = 'solid',
    ringWidth,
    ringColor,
    offset = '2px',
    offsetBg = 'var(--tx-bg-color)',
    padding = 0,
    clipMode = 'overflow',
    clipShape = 'auto',
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const radius = borderRadius !== undefined ? toCssUnit(borderRadius) : radiusForShape(shape)
  const ring = toCssUnit(ringWidth ?? borderWidth)
  const ringPaint = ringColor ?? borderColor
  const gap = toCssUnit(offset)

  let boxShadow = ''
  switch (variant) {
    case 'ring':
      boxShadow = `0 0 0 ${ring} ${ringPaint}`
      break
    case 'ring-inset':
      boxShadow = `inset 0 0 0 ${ring} ${ringPaint}`
      break
    case 'ring-offset':
      boxShadow = `0 0 0 ${gap} ${offsetBg}, 0 0 0 calc(${gap} + ${ring}) ${ringPaint}`
      break
  }

  const rootStyle = {
    '--tx-outline-radius': radius,
    '--tx-outline-padding': toCssUnit(padding),
  } as CSSProperties
  if (variant === 'border')
    rootStyle.border = `${toCssUnit(borderWidth)} ${borderStyle} ${borderColor}`
  else if (boxShadow)
    rootStyle.boxShadow = boxShadow

  const resolvedClipShape = clipShape !== 'auto' ? clipShape : shapeToClipShape(shape)

  return (
    <Root
      ref={ref}
      {...rest}
      className={cn('tx-outline-border', className)}
      style={{ ...rootStyle, ...style }}
    >
      <span className="tx-outline-border__content" style={clipStyleFor(clipMode, resolvedClipShape)}>
        <span className="tx-outline-border__inner">
          {children}
        </span>
      </span>
    </Root>
  )
})
TxOutlineBorder.displayName = 'TxOutlineBorder'
