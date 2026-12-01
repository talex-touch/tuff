import type { CSSProperties, HTMLAttributes } from 'react'
import { forwardRef } from 'react'
import { cn } from '../../utils/cn'

/**
 * How the flow light is drawn:
 *
 * - `corners` — two soft glows on the top corners, warm on the left and cool on the right.
 * - `rim` — a hairline of the brand gradient along the top edge, fading down the panel.
 * - `aurora` — four blurred blooms around the edges, a faint tint across the whole surface.
 */
export type TxFlowLightVariant = 'corners' | 'rim' | 'aurora'

export interface TxFlowLightProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** How the light is drawn. */
  variant?: TxFlowLightVariant
  /** Multiplies the theme's opacity for the variant; `0` hides the light. */
  intensity?: number
  /**
   * Up to four colours replacing the Tuff brand stops, in order: blue `#0894ff`, purple `#c959dd`,
   * red `#ff2e54`, orange `#ff9004`. A missing entry keeps its default.
   */
  colors?: readonly string[]
}

/**
 * The 流光 surface: a fixed light in the Tuff brand colours, laid over a panel. Place it inside any
 * positioned box; it fills the box and inherits its radius.
 */
export const TxFlowLight = forwardRef<HTMLDivElement, TxFlowLightProps>((
  {
    variant = 'corners',
    intensity = 1,
    colors,
    className,
    style,
    ...rest
  },
  ref,
) => {
  // Only what the host set lands on the element. Colours and opacity are otherwise read where they
  // are used, through `--tx-flow-light-*`, so a host can also set them on any ancestor.
  const vars: Record<string, string> = {}
  if (intensity !== 1)
    vars['--tx-flow-light-intensity'] = String(Number.isFinite(intensity) ? Math.max(0, intensity) : 1)
  colors?.slice(0, 4).forEach((color, index) => {
    if (typeof color === 'string' && color.trim())
      vars[`--tx-flow-light-color-${index + 1}`] = color.trim()
  })

  return (
    <div
      ref={ref}
      aria-hidden="true"
      {...rest}
      className={cn('tx-flow-light', `tx-flow-light--${variant}`, className)}
      style={{ ...vars, ...style } as CSSProperties}
    />
  )
})
TxFlowLight.displayName = 'TxFlowLight'
