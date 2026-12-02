import type { HTMLAttributes, ReactNode } from 'react'
import type { BlobBox, CornerRadii } from './liquid/geometry'
import type { BlendConfig, EvolveOptions, ItemDynamics, MoveOptions } from './liquid/observer'
import type { ResolvedTransition, SpringConfig, Transition, TransitionPreset } from './liquid/spring'
import type { DissolveOptions, GooeyEffect, LiquidEffect, LiquidItemProps, LiquidProps, MorphTuning, MoveTuning } from './liquid/types'
import { hasDocument, resolveCssEase } from '@talex-touch/tuffex-core'
import { createContext, forwardRef, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { buildGooFilter } from './liquid/filter-primitives'
import { measureRadius, normalizeRadius, offsetTo, roundedRectPath } from './liquid/geometry'
import { EVOLVE_DEFAULTS, MOVE_DEFAULTS, ObserveEngine } from './liquid/observer'
import { parseShadow } from './liquid/shadow'
import { presets as liquidTransitionPresets, resolveTransition } from './liquid/spring'
import { mapDissolve, mapMorphSprings, mapMove } from './liquid/tuning'
import { useReducedMotion } from './shared/motion'

export type {
  CornerRadii,
  DissolveOptions,
  EvolveOptions,
  LiquidEffect,
  Transition as LiquidTransition,
  TransitionPreset as LiquidTransitionPreset,
  MorphTuning,
  MoveOptions,
  MoveTuning,
  ResolvedTransition,
  SpringConfig,
}
export { EVOLVE_DEFAULTS, liquidTransitionPresets, MOVE_DEFAULTS, resolveTransition }

export interface TxLiquidProps extends LiquidProps, HTMLAttributes<HTMLDivElement> {
  children?: ReactNode
}

export interface TxLiquidItemProps extends LiquidItemProps, HTMLAttributes<HTMLDivElement> {
  children?: ReactNode
}

interface LiquidContextValue {
  portal: SVGGElement | null
  meltPortal: SVGGElement | null
  fill: string
  getGroup: () => HTMLDivElement | null
  engine: ObserveEngine
}

const LiquidContext = createContext<LiquidContextValue | null>(null)
const SVG_NS = 'http://www.w3.org/2000/svg'

export const TxLiquid = forwardRef<HTMLDivElement, TxLiquidProps>((
  {
    blur = 6,
    contrast = 18,
    fill = '#fff',
    shadow,
    filterPadding = 24,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const rawId = useId()
  const filterId = useMemo(() => `tx-liquid-${rawId.replace(/[^\w-]/g, '-')}`, [rawId])

  const groupRef = useRef<HTMLDivElement | null>(null)
  const setGroupRef = useMemo(() => mergeRefs(ref, groupRef), [ref])
  const filterRef = useRef<SVGFilterElement | null>(null)
  const [portal, setPortal] = useState<SVGGElement | null>(null)
  const [meltPortal, setMeltPortal] = useState<SVGGElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  const engineRef = useRef<ObserveEngine | null>(null)
  if (!engineRef.current)
    engineRef.current = new ObserveEngine(() => groupRef.current)
  const engine = engineRef.current

  useEffect(() => {
    engine.gooBlur = blur
  }, [engine, blur])

  useEffect(() => {
    return () => {
      engine.dispose()
    }
  }, [engine])

  const shadows = useMemo(() => parseShadow(shadow), [shadow])
  const svgShadows = useMemo(() => shadows.filter(s => s.inset || s.spread !== 0), [shadows])
  const cssShadowFilter = useMemo(
    () => shadows
      .filter(s => !s.inset && s.spread === 0)
      .map(s => `drop-shadow(${s.x}px ${s.y}px ${s.blur}px ${s.color})`)
      .join(' '),
    [shadows],
  )
  const shadowExtent = useMemo(
    () => svgShadows.reduce(
      (m, s) => Math.max(m, Math.max(Math.abs(s.x), Math.abs(s.y)) + s.blur * 1.5 + Math.max(0, s.spread)),
      0,
    ),
    [svgShadows],
  )
  const pad = Math.ceil(blur * 3 + shadowExtent + filterPadding)

  useEffect(() => {
    const filterEl = filterRef.current
    if (!filterEl || !hasDocument())
      return
    buildGooFilter(filterEl, blur, contrast, svgShadows)
  }, [blur, contrast, svgShadows])

  useEffect(() => {
    const el = groupRef.current
    if (!el)
      return
    const measure = () => {
      setSize(prev => (prev.w === el.offsetWidth && prev.h === el.offsetHeight
        ? prev
        : { w: el.offsetWidth, h: el.offsetHeight }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined')
      return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const contextValue = useMemo<LiquidContextValue>(() => ({
    portal,
    meltPortal,
    fill,
    getGroup: () => groupRef.current,
    engine,
  }), [portal, meltPortal, fill, engine])

  return (
    <LiquidContext.Provider value={contextValue}>
      <div ref={setGroupRef} {...rest} className={cn('tx-liquid', className)}>
        <svg
          aria-hidden="true"
          focusable="false"
          data-gooey-svg=""
          className="tx-liquid__silhouette"
          style={cssShadowFilter ? { filter: cssShadowFilter } : undefined}
        >
          <defs>
            <filter
              id={filterId}
              ref={filterRef}
              filterUnits="userSpaceOnUse"
              x={-pad}
              y={-pad}
              width={size.w + pad * 2}
              height={size.h + pad * 2}
              colorInterpolationFilters="sRGB"
            />
          </defs>
          <g id={`${filterId}-sil`} ref={setPortal} filter={`url(#${filterId})`} style={{ fill }} />
        </svg>

        <svg
          aria-hidden="true"
          focusable="false"
          data-gooey-overlay=""
          className="tx-liquid__overlay"
        >
          <defs>
            <mask
              id={`${filterId}-meltmask`}
              maskUnits="userSpaceOnUse"
              x={-pad}
              y={-pad}
              width={size.w + pad * 2}
              height={size.h + pad * 2}
            >
              <use href={`#${filterId}-sil`} />
            </mask>
          </defs>
          <g mask={`url(#${filterId}-meltmask)`}>
            <g ref={setMeltPortal} />
          </g>
        </svg>
        {children}
      </div>
    </LiquidContext.Provider>
  )
})
TxLiquid.displayName = 'TxLiquid'

interface LiquidObservedInternalProps {
  effects: GooeyEffect[]
  evolve?: EvolveOptions
  move?: MoveOptions
  contactBlur?: DissolveOptions
  radius?: number | CornerRadii
  blobInset?: number
  bridgeGrow?: number
  children?: ReactNode
}

function LiquidObservedItem({
  effects,
  evolve,
  move,
  contactBlur,
  radius,
  blobInset,
  bridgeGrow,
  children,
}: LiquidObservedInternalProps) {
  const ctx = useContext(LiquidContext)
  const hostRef = useRef<HTMLSpanElement | null>(null)
  const liveBlendRef = useRef<BlendConfig | null>(null)

  const blend = useMemo(() => {
    if (!contactBlur)
      return null
    return {
      blur: contactBlur.blur ?? 8,
      warp: contactBlur.warp ?? 26,
      pull: contactBlur.pull ?? 4,
      range: contactBlur.range,
      zone: contactBlur.zone,
      mix: contactBlur.mix ?? 0,
      gravity: contactBlur.gravity ?? 60,
      taper: contactBlur.taper ?? 1,
      warpFreq: contactBlur.warpFreq ?? 1.7,
      flowSpeed: contactBlur.flowSpeed ?? 22,
      warpStyle: contactBlur.warpStyle ?? ('fractalNoise' as const),
      detail: contactBlur.detail ?? 2,
      active: contactBlur.active !== false,
      releaseMs: contactBlur.releaseMs ?? 240,
      fadeMs: contactBlur.fadeMs,
      strength: contactBlur.strength ?? 1,
      sink: contactBlur.sink,
    }
  }, [contactBlur])

  const dynamics = useMemo<ItemDynamics | undefined>(() => {
    const hasEvolve = effects.includes('evolve')
    const hasMove = effects.includes('move')
    if (!hasEvolve && !hasMove)
      return undefined
    return {
      evolve: hasEvolve,
      move: hasMove,
      evolveOpts: { ...EVOLVE_DEFAULTS, ...evolve },
      moveOpts: { ...MOVE_DEFAULTS, ...move },
    }
  }, [effects, evolve, move])

  const radiusKey = radius == null ? '' : JSON.stringify(radius)
  const blendKey = blend
    ? `${blend.blur}/${blend.warp}/${blend.pull}/${blend.range ?? 'auto'}/${blend.zone ?? 'auto'}/${blend.mix}/${blend.gravity}/${blend.taper}/${blend.warpFreq}/${blend.flowSpeed}/${blend.warpStyle}/${blend.detail}`
    : ''
  const effectKey = effects.join(',')
    + (dynamics?.evolve ? JSON.stringify(dynamics.evolveOpts) : '')
    + (dynamics?.move ? JSON.stringify(dynamics.moveOpts) : '')

  const latestRef = useRef({ blend, dynamics, radius, blobInset, bridgeGrow })
  latestRef.current = { blend, dynamics, radius, blobInset, bridgeGrow }

  useEffect(() => {
    if (!ctx || !hasDocument())
      return
    const host = hostRef.current
    const target = (host?.firstElementChild as HTMLElement | null) ?? null
    const portal = ctx.portal
    if (!target || !portal)
      return

    const { blend: resolvedBlend, dynamics: resolvedDynamics, radius: resolvedRadius, blobInset: inset, bridgeGrow: grow } = latestRef.current

    const blobEl = document.createElementNS(SVG_NS, 'rect')
    blobEl.setAttribute('x', '0')
    blobEl.setAttribute('y', '0')
    blobEl.setAttribute('width', '0')
    blobEl.setAttribute('height', '0')
    blobEl.style.willChange = 'transform'
    blobEl.style.transformBox = 'fill-box'
    blobEl.style.transformOrigin = 'center'
    portal.appendChild(blobEl)

    let meltEl: SVGGElement | null = null
    let engineBlend: BlendConfig | undefined
    if (resolvedBlend && ctx.meltPortal) {
      meltEl = document.createElementNS(SVG_NS, 'g')
      meltEl.setAttribute('opacity', '0')
      ctx.meltPortal.appendChild(meltEl)
      engineBlend = { host: meltEl, ...resolvedBlend }
    }
    liveBlendRef.current = engineBlend ?? null

    const dispose = ctx.engine.add({
      target,
      blob: blobEl,
      radius: resolvedRadius == null ? undefined : normalizeRadius(resolvedRadius)[0],
      blobInset: inset,
      bridgeGrow: grow,
      blend: engineBlend,
      dynamics: resolvedDynamics,
    })

    return () => {
      dispose()
      liveBlendRef.current = null
      blobEl.remove()
      meltEl?.remove()
    }
  }, [ctx, radiusKey, blendKey, effectKey, blobInset, bridgeGrow])

  useEffect(() => {
    const live = liveBlendRef.current
    if (!blend || !live || !ctx)
      return
    live.active = blend.active
    live.releaseMs = blend.releaseMs
    live.fadeMs = blend.fadeMs
    live.strength = blend.strength
    live.sink = blend.sink
    ctx.engine.wake()
  }, [blend?.active, blend?.releaseMs, blend?.fadeMs, blend?.strength, blend?.sink, blend, ctx])

  return (
    <span ref={hostRef} className="tx-liquid-item--observed">
      {children}
    </span>
  )
}

interface LiquidMirroredInternalProps extends HTMLAttributes<HTMLDivElement> {
  x: number
  y: number
  scale: number
  transition: Transition
  delay: number
  radius?: number | CornerRadii
}

function sameBox(a: BlobBox | null, b: BlobBox): boolean {
  return Boolean(
    a
    && a.x === b.x
    && a.y === b.y
    && a.w === b.w
    && a.h === b.h
    && a.r.every((v, i) => v === b.r[i]),
  )
}

function transformOf(x: number, y: number, s: number): string {
  return `translate(${x}px, ${y}px)${s !== 1 ? ` scale(${s})` : ''}`
}

const LiquidMirroredItem = forwardRef<HTMLDivElement, LiquidMirroredInternalProps>((
  {
    x,
    y,
    scale,
    transition,
    delay,
    radius,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const ctx = useContext(LiquidContext)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const setWrapRef = useMemo(() => mergeRefs(ref, wrapRef), [ref])
  const reduced = useReducedMotion()

  const resolved = useMemo(() => resolveTransition(transition, reduced), [transition, reduced])
  const radiusKey = radius == null ? '' : JSON.stringify(radius)

  const stateRef = useRef({
    box: null as BlobBox | null,
    blobEl: null as SVGGraphicsElement | null,
    cur: null as { x: number, y: number, s: number } | null,
    rafId: 0,
    x,
    y,
    scale,
    radius,
  })
  stateRef.current.x = x
  stateRef.current.y = y
  stateRef.current.scale = scale
  stateRef.current.radius = radius

  useEffect(() => {
    const s = stateRef.current
    const portal = ctx?.portal ?? null
    const el = wrapRef.current
    const group = ctx?.getGroup() ?? null

    const removeBlob = () => {
      s.blobEl?.remove()
      s.blobEl = null
    }

    const syncBlob = () => {
      if (!portal || !s.box || !hasDocument()) {
        removeBlob()
        return
      }
      const [tl, tr, br, bl] = s.box.r
      const uniform = tl === tr && tr === br && br === bl
      const tag = uniform ? 'rect' : 'path'
      if (!s.blobEl || s.blobEl.tagName !== tag || s.blobEl.parentNode !== portal) {
        removeBlob()
        s.blobEl = document.createElementNS(SVG_NS, tag)
        s.blobEl.style.transformBox = 'fill-box'
        s.blobEl.style.transformOrigin = 'center'
        s.blobEl.style.willChange = 'transform'
        const c = s.cur ?? { x: s.x, y: s.y, s: s.scale }
        s.blobEl.style.transform = transformOf(c.x, c.y, c.s)
        portal.appendChild(s.blobEl)
      }
      if (uniform) {
        const rx = Math.max(0, Math.min(tl, Math.min(s.box.w, s.box.h) / 2))
        s.blobEl.setAttribute('x', String(s.box.x))
        s.blobEl.setAttribute('y', String(s.box.y))
        s.blobEl.setAttribute('width', String(s.box.w))
        s.blobEl.setAttribute('height', String(s.box.h))
        s.blobEl.setAttribute('rx', String(rx))
      }
      else {
        s.blobEl.setAttribute('d', roundedRectPath(s.box.x, s.box.y, s.box.w, s.box.h, s.box.r))
      }
    }

    const measure = () => {
      if (!el || !group)
        return
      const base = offsetTo(el, group)
      const w = el.offsetWidth
      const h = el.offsetHeight
      const target = (el.firstElementChild as HTMLElement | null) ?? el
      const r: CornerRadii = s.radius != null ? normalizeRadius(s.radius) : measureRadius(target, w, h)
      const next: BlobBox = { x: base.x, y: base.y, w, h, r }
      if (!sameBox(s.box, next)) {
        s.box = next
        syncBlob()
      }
    }

    if (!s.cur) {
      s.cur = { x: s.x, y: s.y, s: s.scale }
      const t = transformOf(s.x, s.y, s.scale)
      if (el)
        el.style.transform = t
    }
    measure()
    syncBlob()

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && el && group) {
      ro = new ResizeObserver(measure)
      ro.observe(el)
      ro.observe(group)
    }

    return () => {
      ro?.disconnect()
      removeBlob()
    }
  }, [ctx, ctx?.portal, radiusKey])

  useEffect(() => {
    const s = stateRef.current
    cancelAnimationFrame(s.rafId)

    const writeTransform = (px: number, py: number, ps: number) => {
      const t = transformOf(px, py, ps)
      if (wrapRef.current)
        wrapRef.current.style.transform = t
      if (s.blobEl)
        s.blobEl.style.transform = t
    }

    const { duration, easing } = resolved
    const from = s.cur
    if (!from || duration <= 0 || (from.x === x && from.y === y && from.s === scale)) {
      s.cur = { x, y, s: scale }
      writeTransform(x, y, scale)
      return
    }

    const f = { ...from }
    const ease = resolveCssEase(easing)
    const start = performance.now() + delay
    const tick = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / duration))
      const e = ease(p)
      const cx = f.x + (x - f.x) * e
      const cy = f.y + (y - f.y) * e
      const cs = f.s + (scale - f.s) * e
      s.cur = { x: cx, y: cy, s: cs }
      writeTransform(cx, cy, cs)
      if (p < 1)
        s.rafId = requestAnimationFrame(tick)
    }
    s.rafId = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(s.rafId)
    }
  }, [x, y, scale, resolved, delay])

  return (
    <div ref={setWrapRef} {...rest} className={cn('tx-liquid-item', className)}>
      {children}
    </div>
  )
})
LiquidMirroredItem.displayName = 'LiquidMirroredItem'

export const TxLiquidItem = forwardRef<HTMLDivElement, TxLiquidItemProps>((
  {
    effect = 'morph',
    morph,
    move,
    dissolve,
    x = 0,
    y = 0,
    scale = 1,
    transition = 'smooth',
    delay = 0,
    observe = false,
    radius,
    children,
    ...rest
  },
  ref,
) => {
  const isMove = effect === 'move'
  const shape = Boolean(morph?.shape)
  const wantsDissolve = dissolve !== undefined && dissolve !== false

  const contactBlur = useMemo<DissolveOptions | undefined>(() => {
    if (isMove || !wantsDissolve)
      return undefined
    return typeof dissolve === 'object'
      ? { ...mapDissolve(true), ...dissolve }
      : mapDissolve(dissolve as boolean | number)
  }, [isMove, wantsDissolve, dissolve])

  const evolve = useMemo(
    () => (shape ? { ...mapMorphSprings(morph), ...morph?.advanced?.evolve } : undefined),
    [shape, morph],
  )
  const mappedMove = useMemo(() => (isMove ? mapMove(move) : undefined), [isMove, move])
  const effects = useMemo<GooeyEffect[]>(() => {
    if (isMove)
      return ['move']
    return shape ? ['evolve'] : []
  }, [isMove, shape])

  const observed = isMove || observe || shape || Boolean(contactBlur)

  if (observed) {
    return (
      <LiquidObservedItem
        effects={effects}
        evolve={evolve}
        move={mappedMove}
        contactBlur={contactBlur}
        radius={radius}
        blobInset={morph?.advanced?.blobInset}
        bridgeGrow={morph?.advanced?.bridgeGrow}
      >
        {children}
      </LiquidObservedItem>
    )
  }

  return (
    <LiquidMirroredItem
      ref={ref}
      x={x}
      y={y}
      scale={scale}
      transition={transition}
      delay={delay}
      radius={radius}
      {...rest}
    >
      {children}
    </LiquidMirroredItem>
  )
})
TxLiquidItem.displayName = 'TxLiquidItem'
