import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type {
  FusionSurfaceProps as FusionSurfaceBaseProps,
  FusionSurfaceBud,
  FusionSurfaceBudShape,
  FusionSurfaceEdge,
  FusionSurfaceGeometry,
  FusionSurfaceGeometryInput,
  FusionSurfaceRect,
  FusionSurfaceSpan,
  FusionSurfaceSplit,
  FusionSurfaceTransition,
} from './fusion-surface/types'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { FusionSurfaceDriver, fusionSurfaceLayerSize, fusionSurfaceOpenTarget } from './fusion-surface/driver'
import { FUSION_SURFACE_BREAK_PINCH, fusionSurfacePath, fusionSurfacePinch } from './fusion-surface/geometry'
import { shadowFilter } from './fusion-surface/shadow'
import { springSteps } from './liquid/spring'
import { useReducedMotion } from './shared/motion'

export { FUSION_SURFACE_BREAK_PINCH, fusionSurfacePath, fusionSurfacePinch, springSteps }
export type {
  FusionSurfaceBud as TxFusionSurfaceBud,
  FusionSurfaceBudShape as TxFusionSurfaceBudShape,
  FusionSurfaceEdge as TxFusionSurfaceEdge,
  FusionSurfaceGeometry as TxFusionSurfaceGeometry,
  FusionSurfaceGeometryInput as TxFusionSurfaceGeometryInput,
  FusionSurfaceRect as TxFusionSurfaceRect,
  FusionSurfaceSpan as TxFusionSurfaceSpan,
  FusionSurfaceSplit as TxFusionSurfaceSplit,
  FusionSurfaceTransition as TxFusionSurfaceTransition,
}

export interface TxFusionSurfaceProps extends FusionSurfaceBaseProps, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: ReactNode
  /** Render callback for each bud (React equivalent of Vue `#bud="{ bud }"` slot). */
  renderBud?: (bud: FusionSurfaceBud) => ReactNode
  /** Fired when a pulled bud's neck snaps into a separate drop. */
  onBreak?: (id: string) => void
  /** Fired when all buds finish settling. */
  onSettle?: () => void
}

const EMPTY_BUDS: FusionSurfaceBud[] = []

export const TxFusionSurface = forwardRef<HTMLDivElement, TxFusionSurfaceProps>((
  {
    buds = EMPTY_BUDS,
    radius = 16,
    fillet = 12,
    breakAt = 28,
    fill,
    stroke,
    strokeWidth,
    shadow,
    transition = 'smooth',
    contentBlur = 6,
    renderBud,
    onBreak,
    onSettle,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])
  const pathRef = useRef<SVGPathElement | null>(null)
  const layersRef = useRef(new Map<string, HTMLElement>())
  const driverRef = useRef<FusionSurfaceDriver | null>(null)
  const callbacksRef = useRef({ onBreak, onSettle })
  callbacksRef.current = { onBreak, onSettle }

  const reducedMotion = useReducedMotion()
  const [leaving, setLeaving] = useState<FusionSurfaceBud[]>([])

  const rendered = useMemo(() => {
    const seen = new Set<string>()
    return [...buds, ...leaving].filter((bud) => {
      if (!bud || seen.has(bud.id))
        return false
      seen.add(bud.id)
      return true
    })
  }, [buds, leaving])

  const rootStyle = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {}
    if (fill)
      vars['--tx-fusion-surface-fill'] = fill
    if (stroke)
      vars['--tx-fusion-surface-stroke'] = stroke
    if (typeof strokeWidth === 'number' && Number.isFinite(strokeWidth))
      vars['--tx-fusion-surface-stroke-width'] = `${Math.max(0, strokeWidth)}px`
    const filter = shadowFilter(shadow)
    if (filter)
      vars['--tx-fusion-surface-filter'] = filter
    return { ...vars, ...style } as CSSProperties
  }, [fill, stroke, strokeWidth, shadow, style])

  const configRef = useRef({ radius, fillet, breakAt, transition, contentBlur, reducedMotion })
  configRef.current = { radius, fillet, breakAt, transition, contentBlur, reducedMotion }

  useEffect(() => {
    const root = rootRef.current
    if (!root)
      return

    const driver = new FusionSurfaceDriver(
      {
        path: () => pathRef.current,
        layer: id => layersRef.current.get(id) ?? null,
        onBreak: id => callbacksRef.current.onBreak?.(id),
        onSettle: () => callbacksRef.current.onSettle?.(),
        onLeave: () => {
          setLeaving(driver.leavingBuds())
        },
      },
      configRef.current,
    )
    driverRef.current = driver

    const measure = () => driver.setSize(root.offsetWidth, root.offsetHeight)
    measure()
    driver.setBuds(buds)

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(root)
    }

    return () => {
      observer?.disconnect()
      driver.destroy()
      driverRef.current = null
    }
    // Mount/unmount lifecycle only; subsequent updates sync via the effects below.
  }, [])

  const budsSignature = useMemo(() => JSON.stringify(buds), [buds])
  useEffect(() => {
    const driver = driverRef.current
    if (!driver)
      return
    driver.setBuds(buds)
    setLeaving(driver.leavingBuds())
  }, [buds, budsSignature])

  const transitionKey = typeof transition === 'string' ? transition : JSON.stringify(transition)
  useEffect(() => {
    driverRef.current?.configure({
      radius,
      fillet,
      breakAt,
      transition,
      contentBlur,
      reducedMotion,
    })
  }, [radius, fillet, breakAt, transition, transitionKey, contentBlur, reducedMotion])

  const setLayerNode = (id: string) => (node: HTMLDivElement | null) => {
    if (node) {
      if (layersRef.current.get(id) !== node) {
        layersRef.current.set(id, node)
        driverRef.current?.draw()
      }
    }
    else {
      layersRef.current.delete(id)
    }
  }

  return (
    <div ref={setRootRef} {...rest} className={cn('tx-fusion-surface', className)} style={rootStyle}>
      <svg className="tx-fusion-surface__silhouette" aria-hidden="true" focusable="false">
        <path ref={pathRef} className="tx-fusion-surface__shape" />
      </svg>
      {children}
      {renderBud
        ? rendered.map((bud) => {
            const [w, h] = fusionSurfaceLayerSize(bud)
            const isOpen = fusionSurfaceOpenTarget(bud.open) > 0 && buds.some(item => item?.id === bud.id)
            return (
              <div
                key={bud.id}
                ref={setLayerNode(bud.id)}
                className="tx-fusion-surface__bud"
                data-bud={bud.id}
                style={{ width: `${w}px`, height: `${h}px` }}
                // React 19 supports boolean `inert`; keep undefined when open so attribute is omitted.
                inert={isOpen ? undefined : true}
              >
                {renderBud(bud)}
              </div>
            )
          })
        : null}
    </div>
  )
})
TxFusionSurface.displayName = 'TxFusionSurface'
