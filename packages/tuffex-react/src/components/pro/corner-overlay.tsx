import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { forwardRef } from 'react'
import { cn, toCssUnit } from '../../utils/cn'

export type TxCornerOverlayPlacement = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export interface TxCornerOverlayProps extends HTMLAttributes<HTMLSpanElement> {
  /** The corner of the content the overlay is pinned to. */
  placement?: TxCornerOverlayPlacement
  /** Horizontal inset from that corner; a number is in px. */
  offsetX?: string | number
  /** Vertical inset from that corner; a number is in px. */
  offsetY?: string | number
  /** `auto` lets the overlay take clicks and keeps it in the accessibility tree. */
  overlayPointerEvents?: 'none' | 'auto'
  /** What sits on the corner: a status dot, a badge. The Vue component's `overlay` slot. */
  overlay?: ReactNode
}

function overlayStyleFor(
  placement: TxCornerOverlayPlacement,
  offsetX: string | number,
  offsetY: string | number,
  pointerEvents: 'none' | 'auto',
): CSSProperties {
  const x = toCssUnit(offsetX)
  const y = toCssUnit(offsetY)
  const style: CSSProperties = { pointerEvents }

  switch (placement) {
    case 'top-left':
      style.top = y
      style.left = x
      break
    case 'top-right':
      style.top = y
      style.right = x
      break
    case 'bottom-left':
      style.bottom = y
      style.left = x
      break
    case 'bottom-right':
    default:
      style.bottom = y
      style.right = x
      break
  }

  return style
}

/** Pins an overlay (a status dot, a badge) to one corner of its content. */
export const TxCornerOverlay = forwardRef<HTMLSpanElement, TxCornerOverlayProps>((
  {
    placement = 'bottom-right',
    offsetX = 0,
    offsetY = 0,
    overlayPointerEvents = 'none',
    overlay,
    className,
    children,
    ...rest
  },
  ref,
) => {
  // Vue renders the layer whenever the `overlay` slot is passed; `false` and `null` are how a React
  // caller leaves it out.
  const hasOverlay = overlay !== undefined && overlay !== null && typeof overlay !== 'boolean'

  return (
    <span ref={ref} {...rest} className={cn('tx-corner-overlay', className)}>
      {children}
      {hasOverlay && (
        <span
          className="tx-corner-overlay__overlay"
          style={overlayStyleFor(placement, offsetX, offsetY, overlayPointerEvents)}
          // An interactive overlay must stay reachable: a focusable child in an aria-hidden
          // subtree fails WCAG 4.1.2.
          aria-hidden={overlayPointerEvents === 'auto' ? undefined : 'true'}
        >
          {overlay}
        </span>
      )}
    </span>
  )
})
TxCornerOverlay.displayName = 'TxCornerOverlay'
