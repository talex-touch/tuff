import type { ElementType, ReactNode } from 'react'
import type { TxBaseSurfaceProps } from './base-surface'
import type { TxGlassSurfaceProps } from './glass-surface'
import type { LiquidTouchOptions } from './use-liquid-touch'
import { forwardRef, useMemo, useRef } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxBaseSurface } from './base-surface'
import { TxGlassSurface } from './glass-surface'
import { useLiquidTouch } from './use-liquid-touch'

export type TxTouchSurfaceBase = 'base' | 'glass'

export interface TxTouchSurfaceProps
  extends LiquidTouchOptions,
  Omit<TxBaseSurfaceProps, 'children'>,
  Partial<Pick<TxGlassSurfaceProps, 'engine' | 'width' | 'height' | 'borderRadius' | 'bezel' | 'thickness' | 'ior' | 'refraction' | 'zoom' | 'profile' | 'rimLight' | 'rimSaturation' | 'dispersion' | 'frost'>> {
  /** Underlying surface: `'base'` (`TxBaseSurface`), `'glass'` (`TxGlassSurface`), or a custom component. @default 'base' */
  surface?: TxTouchSurfaceBase | ElementType
  /**
   * Allows text selection inside the surface. Disabled by default so pressing or sweeping
   * across the surface does not accidentally highlight text.
   * @default false
   */
  selectable?: boolean
  children?: ReactNode
}

export const TxTouchSurface = forwardRef<HTMLElement, TxTouchSurfaceProps>((
  {
    surface = 'base',
    disabled,
    selectable = false,
    lean,
    maxLean,
    hoverLift,
    pressGrow,
    stretch,
    maxStretch,
    swell,
    stiffness,
    damping,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const surfaceRef = useRef<HTMLElement | null>(null)
  const setSurfaceRef = useMemo(() => mergeRefs(ref, surfaceRef), [ref])

  const { hovered, pressed } = useLiquidTouch(surfaceRef, {
    disabled,
    lean,
    maxLean,
    hoverLift,
    pressGrow,
    stretch,
    maxStretch,
    swell,
    stiffness,
    damping,
  })

  const SurfaceComponent: ElementType = surface === 'base'
    ? TxBaseSurface
    : surface === 'glass'
      ? TxGlassSurface
      : surface

  return (
    <SurfaceComponent
      ref={setSurfaceRef}
      {...rest}
      className={cn(
        'tx-touch-surface',
        { 'is-hovered': hovered, 'is-pressed': pressed, 'is-disabled': disabled, 'is-selectable': selectable },
        className,
      )}
    >
      {children}
    </SurfaceComponent>
  )
})
TxTouchSurface.displayName = 'TxTouchSurface'
