import type { CSSProperties, HTMLAttributes, ReactNode, RefObject } from 'react'
import type { BendConfig } from './metal-fx/engine/bend/config'
import type { CursorLightConfig, CursorSprite } from './metal-fx/engine/cursor/light'
import type { GlowConfig } from './metal-fx/engine/glow/config'
import type { GlowHandles, GlowOptions } from './metal-fx/engine/glow/glow'
import type { Preset as MetalFxPresetConfig, PresetMode as MetalFxPresetMode, PresetName as MetalFxPresetName, PresetTheme as MetalFxPresetTheme } from './metal-fx/engine/presets'
import type { ReflectionOccluderConfig } from './metal-fx/engine/reflection/paint'
import type { DeformFn, DeformLayers, MaskFn, MetalFxInstance } from './metal-fx/engine/renderer/core'
import type { RimHandles, RimOptions } from './metal-fx/engine/rim'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { BEND, BEND_DEFAULTS, resetBendConfig, setBendConfig } from './metal-fx/engine/bend/config'
import {
  attachCursorLight,
  CURSOR_LIGHT,
  CURSOR_LIGHT_DEFAULTS,
  detachCursorLight,
  resetCursorLightConfig,
  setCursorLightConfig,
  setCursorSprite,
} from './metal-fx/engine/cursor/light'
import {
  GLOW,
  GLOW_DEFAULTS,
  GLOW_MARKUP_KEYS,
  resetGlowConfig,
  setGlowConfig,
  subscribeGlowConfig,
} from './metal-fx/engine/glow/config'
import { carryGlowState, injectGlow, updateGlowMask } from './metal-fx/engine/glow/glow'
import {
  FIT_CONTAIN,
  FIT_COVER,
  FIT_NONE,
  hexToRgba,
  hexToRgb as metalFxHexToRgb,
  PRESETS as metalFxPresets,
  SHAPE_CIRCLE,
  SHAPE_DAISY,
  SHAPE_DIAMOND,
  SHAPE_METABALLS,
  SHAPE_NONE,
} from './metal-fx/engine/presets'
import {
  addReflectionTarget,
  REFLECTION_OCCLUDER,
  REFLECTION_OCCLUDER_DEFAULTS,
  removeReflectionTarget,
  resetReflectionOccluderConfig,
  setReflectionOccluderConfig,
} from './metal-fx/engine/reflection/paint'
import { scheduleReflectionPaint } from './metal-fx/engine/reflection/reflection-scheduler'
import { isMetalFxSupported } from './metal-fx/engine/renderer/core'
import {
  getSharedPreset,
  createInstance as metalFxCreateInstance,
  destroyInstance as metalFxDestroyInstance,
  pauseShared,
  redrawInstance,
  refreshInstanceDpr,
  registerGlowInstance,
  resumeShared,
  setInstanceDeform,
  setInstanceVisible,
  setSharedPreset,
  setSharedPresetMode,
  unregisterGlowInstance,
  updateInstance,
} from './metal-fx/engine/renderer/loop'
import { injectRim, removeRim, RIM_DEFAULTS, updateRim } from './metal-fx/engine/rim'
import { paintTextRun, textMaskDataUrl } from './metal-fx/engine/text-mask'
import { CANVAS_STYLE, exposeGlowDebug, GLOW_HOST_STYLE, glowHandlesMap, INNER_STYLE, RIM_HOST_STYLE } from './metal-fx/glow-bridge'
import { BARE_CSS, BARE_STYLE_ID, drawInnerShadow } from './metal-fx/text-overlay'

export {
  BEND,
  BEND_DEFAULTS,
  CURSOR_LIGHT,
  CURSOR_LIGHT_DEFAULTS,
  FIT_CONTAIN,
  FIT_COVER,
  FIT_NONE,
  getSharedPreset,
  GLOW,
  GLOW_DEFAULTS,
  GLOW_MARKUP_KEYS,
  hexToRgba,
  isMetalFxSupported,
  BEND as metalFxBend,
  BEND_DEFAULTS as metalFxBendDefaults,
  metalFxCreateInstance,
  CURSOR_LIGHT as metalFxCursorLight,
  CURSOR_LIGHT_DEFAULTS as metalFxCursorLightDefaults,
  metalFxDestroyInstance,
  GLOW as metalFxGlow,
  GLOW_DEFAULTS as metalFxGlowDefaults,
  metalFxHexToRgb,
  hexToRgba as metalFxHexToRgba,
  metalFxPresets,
  REFLECTION_OCCLUDER as metalFxReflectionOccluder,
  REFLECTION_OCCLUDER_DEFAULTS as metalFxReflectionOccluderDefaults,
  updateInstance as metalFxUpdateInstance,
  paintTextRun,
  pauseShared,
  redrawInstance,
  REFLECTION_OCCLUDER,
  REFLECTION_OCCLUDER_DEFAULTS,
  resetBendConfig,
  resetCursorLightConfig,
  resetGlowConfig,
  resetReflectionOccluderConfig,
  resumeShared,
  RIM_DEFAULTS,
  setBendConfig,
  setCursorLightConfig,
  setCursorSprite,
  setGlowConfig,
  setInstanceDeform,
  setReflectionOccluderConfig,
  setSharedPreset,
  setSharedPresetMode,
  SHAPE_CIRCLE,
  SHAPE_DAISY,
  SHAPE_DIAMOND,
  SHAPE_METABALLS,
  SHAPE_NONE,
  subscribeGlowConfig,
  textMaskDataUrl,
  updateInstance,
}

export type {
  BendConfig,
  CursorLightConfig,
  CursorSprite,
  DeformFn,
  DeformLayers,
  GlowConfig,
  MaskFn,
  MetalFxInstance,
  MetalFxPresetConfig,
  MetalFxPresetMode,
  MetalFxPresetName,
  MetalFxPresetTheme,
  ReflectionOccluderConfig,
  RimOptions,
}

export type TxMetalFxVariant = 'button' | 'circle'
export type TxMetalFxTheme = 'dark' | 'light' | 'auto'
export type TxMetalFxPreset = 'chromatic' | 'silver' | 'gold'

export type TxMetalFxReflectionTarget
  = | HTMLElement
    | RefObject<HTMLElement | null>
    | { ref: RefObject<HTMLElement | null>, strength?: number }

export interface TxMetalFxProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  variant?: TxMetalFxVariant
  preset?: TxMetalFxPreset
  theme?: TxMetalFxTheme
  strength?: number
  glowGain?: number
  paused?: boolean
  borderRadius?: number
  normalizeHostStyles?: boolean
  reflectionTargets?: ReadonlyArray<TxMetalFxReflectionTarget>
  disableGlow?: boolean
  innerShadow?: boolean | { offsetY?: number, blur?: number, alpha?: number, color?: string }
  shaderScale?: number
  ringCssPx?: number
  scale?: number
  mask?: MaskFn
  glowMode?: 'mask' | 'ring'
  children?: ReactNode
}

export interface TextInnerShadow {
  offsetY: number
  blur: number
  alpha: number
}

export const FIGMA_INNER_SHADOW: TextInnerShadow = { offsetY: 1, blur: 0.5, alpha: 0.9 }
export const METAL_TEXT_DEFAULTS = Object.freeze({
  metalOpacity: 0.62,
  shaderScale: 2.8,
  glowGain: 2.5,
  innerShadow: FIGMA_INNER_SHADOW,
})

export interface TxMetalTextProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'color'> {
  children?: string
  font: string
  color: string
  strength?: number
  theme?: TxMetalFxTheme
  reflectionTargets?: ReadonlyArray<TxMetalFxReflectionTarget>
  innerShadow?: TextInnerShadow | null
  glow?: boolean
  glowGain?: number
  metalOpacity?: number
  shaderScale?: number
}

export interface MetalBadgeCore {
  r: number
  blur: number
  a: number
  size: number
}

export const METAL_BADGE_DEFAULTS = Object.freeze({
  metalOpacity: 0.8,
  shaderScale: 1.6,
  core: Object.freeze({ r: 46, blur: 100, a: 0.94, size: 49 }) as MetalBadgeCore,
  gradient: 0,
  glow: 0.41,
})

export interface TxMetalBadgeProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: string
  strength?: number
  theme?: TxMetalFxTheme
  scale?: number
  reflectionTargets?: ReadonlyArray<TxMetalFxReflectionTarget>
  metalOpacity?: number
  shaderScale?: number
  core?: MetalBadgeCore
  gradient?: number
  glow?: number
  textColor?: string
}

function isElementTarget(target: TxMetalFxReflectionTarget): target is HTMLElement {
  return typeof HTMLElement !== 'undefined' && target instanceof HTMLElement
}

function readOsTheme(): 'dark' | 'light' {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export const TxMetalFx = forwardRef<HTMLDivElement, TxMetalFxProps>((
  {
    variant = 'button',
    preset = 'chromatic',
    theme = 'auto',
    strength = 1,
    glowGain = 1,
    paused = false,
    borderRadius,
    normalizeHostStyles = true,
    reflectionTargets,
    disableGlow = false,
    innerShadow,
    shaderScale,
    ringCssPx,
    scale = 1,
    mask,
    glowMode = 'mask',
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const glowHostRef = useRef<HTMLDivElement | null>(null)
  const rimHostRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const instanceRef = useRef<MetalFxInstance | null>(null)
  const glowHandlesRef = useRef<GlowHandles | null>(null)
  const rimHandlesRef = useRef<RimHandles | null>(null)
  const initialWrapperRadiusRef = useRef(0)

  const [ready, setReady] = useState(false)
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>(() => (
    theme === 'auto' ? readOsTheme() : theme
  ))
  const themeRef = useRef<'dark' | 'light'>(resolvedTheme)
  themeRef.current = resolvedTheme

  useEffect(() => {
    if (theme !== 'auto') {
      setResolvedTheme(theme)
      return
    }
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setResolvedTheme(mql.matches ? 'dark' : 'light')
    update()
    mql.addEventListener?.('change', update)
    return () => mql.removeEventListener?.('change', update)
  }, [theme])

  const supported = useMemo(() => isMetalFxSupported(), [])
  const shape: 'pill' | 'circle' = variant === 'circle' ? 'circle' : 'pill'

  const latestRef = useRef({
    borderRadius,
    paused,
    shaderScale,
    ringCssPx,
    scale,
    mask,
    glowMode,
    innerShadow,
    strength,
    glowGain,
  })
  latestRef.current = {
    borderRadius,
    paused,
    shaderScale,
    ringCssPx,
    scale,
    mask,
    glowMode,
    innerShadow,
    strength,
    glowGain,
  }

  const resolveRadius = useCallback((w: number, h: number): number => {
    if (shape === 'circle')
      return Math.min(w, h) / 2
    const curBorderRadius = latestRef.current.borderRadius
    const raw = typeof curBorderRadius === 'number'
      ? curBorderRadius
      : (() => {
          const childEl = contentRef.current?.firstElementChild as HTMLElement | null
          if (childEl && hasWindow()) {
            const parsed = Number.parseFloat(getComputedStyle(childEl).borderTopLeftRadius)
            if (Number.isFinite(parsed) && parsed > 0)
              return parsed
          }
          return initialWrapperRadiusRef.current
        })()
    return Math.min(raw, Math.min(w, h) / 2)
  }, [shape])

  useEffect(() => {
    if (supported)
      setSharedPreset(preset, resolvedTheme)
  }, [supported, preset, resolvedTheme])

  useEffect(() => {
    const canvas = canvasRef.current
    const root = rootRef.current
    const glowHost = glowHostRef.current
    if (!canvas || !root || !supported)
      return

    if (hasWindow()) {
      const parsed = Number.parseFloat(getComputedStyle(root).borderTopLeftRadius)
      initialWrapperRadiusRef.current = Number.isFinite(parsed) ? parsed : 0
    }

    const measure = () => {
      const rect = root.getBoundingClientRect()
      const cssWidth = Math.max(1, Math.round(rect.width))
      const cssHeight = Math.max(1, Math.round(rect.height))
      return { cssWidth, cssHeight, cornerRadius: resolveRadius(cssWidth, cssHeight) }
    }

    const cur = latestRef.current
    const initial = measure()
    const created = metalFxCreateInstance({
      onComposite: () => {
        const inst = instanceRef.current
        if (inst && glowHandlesRef.current)
          updateGlowMask(glowHandlesRef.current, inst.deform)
        if (inst && rimHandlesRef.current)
          updateRim(rimHandlesRef.current, inst.deform)
      },
      hostCanvas: canvas,
      cssWidth: initial.cssWidth,
      cssHeight: initial.cssHeight,
      cornerRadius: initial.cornerRadius,
      kind: shape,
      paused: cur.paused,
      shaderScale: cur.shaderScale,
      ringCssPx: cur.ringCssPx,
      scale: cur.scale,
      mask: cur.mask ?? null,
      onFirstCopy: () => setReady(true),
    })
    instanceRef.current = created
    root.style.setProperty('--mfx-radius', `${initial.cornerRadius}px`)
    root.style.borderRadius = `${initial.cornerRadius}px`

    const glowMaskData = (w: number, h: number): Pick<GlowOptions, 'samplePoints' | 'maskDataUrl'> => {
      const m = latestRef.current.mask
      if (!m || latestRef.current.glowMode === 'ring' || !hasDocument() || !hasWindow())
        return {}
      const dpr = window.devicePixelRatio || 1
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(w * dpr))
      c.height = Math.max(1, Math.round(h * dpr))
      const g = c.getContext('2d')
      if (!g)
        return {}
      g.fillStyle = '#fff'
      m(g, c.width, c.height, dpr)
      const d = g.getImageData(0, 0, c.width, c.height).data
      const pts: Array<{ x: number, y: number }> = []
      const step = Math.max(1, Math.round(2 * dpr))
      for (let y = step >> 1; y < c.height; y += step) {
        for (let x = step >> 1; x < c.width; x += step) {
          if ((d[(y * c.width + x) * 4 + 3] ?? 0) > 128)
            pts.push({ x: x / dpr, y: y / dpr })
        }
      }
      return { samplePoints: pts, maskDataUrl: c.toDataURL('image/png') }
    }

    if (glowHost) {
      glowHandlesRef.current = injectGlow(glowHost, {
        width: initial.cssWidth,
        height: initial.cssHeight,
        cornerRadius: initial.cornerRadius,
        kind: shape,
        scale: cur.scale,
        ...glowMaskData(initial.cssWidth, initial.cssHeight),
      })
    }

    const rebuildGlow = (dims: { cssWidth: number, cssHeight: number, cornerRadius: number }) => {
      if (!glowHost)
        return
      const prev = glowHandlesRef.current
      glowHost.innerHTML = ''
      glowHandlesRef.current = injectGlow(glowHost, {
        width: dims.cssWidth,
        height: dims.cssHeight,
        cornerRadius: dims.cornerRadius,
        kind: shape,
        scale: latestRef.current.scale,
        ...glowMaskData(dims.cssWidth, dims.cssHeight),
      })
      if (prev)
        carryGlowState(prev, glowHandlesRef.current)
      if (instanceRef.current && glowHandlesRef.current)
        glowHandlesMap.set(instanceRef.current, { handles: glowHandlesRef.current, themeRef })
    }

    const rebuildRim = (dims: { cssWidth: number, cssHeight: number, cornerRadius: number }) => {
      const host = rimHostRef.current
      const inst = instanceRef.current
      removeRim(rimHandlesRef.current)
      rimHandlesRef.current = null
      const shadowCfg = latestRef.current.innerShadow
      if (!host || !inst || !shadowCfg)
        return
      const rimOpts: RimOptions = shadowCfg === true ? RIM_DEFAULTS : { ...RIM_DEFAULTS, ...shadowCfg }
      rimHandlesRef.current = injectRim(
        host,
        { width: dims.cssWidth, height: dims.cssHeight, cornerRadius: dims.cornerRadius, kind: shape, ring: inst.ringCssPx },
        rimOpts,
      )
    }
    rebuildRim(initial)

    let resizeRaf = 0
    let builtW = initial.cssWidth
    let builtH = initial.cssHeight
    let builtR = initial.cornerRadius
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (resizeRaf !== 0 || typeof requestAnimationFrame !== 'function')
          return
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0
          const next = measure()
          const inst = instanceRef.current
          if (!inst)
            return
          const same = Math.abs(next.cssWidth - builtW) < 0.5
            && Math.abs(next.cssHeight - builtH) < 0.5
            && Math.abs(next.cornerRadius - builtR) < 0.5
          if (same)
            return
          builtW = next.cssWidth
          builtH = next.cssHeight
          builtR = next.cornerRadius
          updateInstance(inst, { cssWidth: next.cssWidth, cssHeight: next.cssHeight, cornerRadius: next.cornerRadius })
          root.style.setProperty('--mfx-radius', `${next.cornerRadius}px`)
          root.style.borderRadius = `${next.cornerRadius}px`
          rebuildGlow(next)
          rebuildRim(next)
        })
      })
      ro.observe(root)
    }

    let dprMql: MediaQueryList | null = null
    const watchDpr = () => {
      dprMql?.removeEventListener?.('change', onDpr)
      dprMql = hasWindow() && typeof window.matchMedia === 'function'
        ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
        : null
      dprMql?.addEventListener?.('change', onDpr)
    }
    function onDpr() {
      const inst = instanceRef.current
      if (inst && refreshInstanceDpr(inst)) {
        const next = measure()
        rebuildGlow(next)
        rebuildRim(next)
      }
      watchDpr()
    }
    watchDpr()

    const unsubGlow = subscribeGlowConfig((markupChanged) => {
      if (markupChanged && instanceRef.current)
        rebuildGlow(measure())
    })

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const inst = instanceRef.current
          if (!inst)
            return
          for (const e of entries)
            setInstanceVisible(inst, e.isIntersecting)
        },
        { rootMargin: '64px' },
      )
      io.observe(root)
    }

    if (glowHandlesRef.current) {
      glowHandlesMap.set(created, { handles: glowHandlesRef.current, themeRef })
      registerGlowInstance(created)
    }
    attachCursorLight()
    exposeGlowDebug()

    updateInstance(created, {
      opacityMul: Math.max(0, Math.min(1, cur.strength)),
      glowGain: Math.max(0, cur.glowGain),
    })

    return () => {
      detachCursorLight()
      removeRim(rimHandlesRef.current)
      rimHandlesRef.current = null
      ro?.disconnect()
      dprMql?.removeEventListener?.('change', onDpr)
      io?.disconnect()
      unsubGlow()
      if (resizeRaf !== 0 && typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(resizeRaf)
      glowHandlesMap.delete(created)
      unregisterGlowInstance(created)
      metalFxDestroyInstance(created)
      instanceRef.current = null
      glowHandlesRef.current = null
      if (glowHost)
        glowHost.innerHTML = ''
    }
  }, [supported, shape, resolveRadius])

  useEffect(() => {
    if (instanceRef.current)
      updateInstance(instanceRef.current, { paused })
  }, [paused])

  useEffect(() => {
    if (instanceRef.current)
      updateInstance(instanceRef.current, { mask: mask ?? null })
  }, [mask])

  useEffect(() => {
    const inst = instanceRef.current
    if (!inst)
      return
    const patch: Partial<Parameters<typeof updateInstance>[1]> = {}
    if (shaderScale !== undefined)
      patch.shaderScale = shaderScale
    if (ringCssPx !== undefined)
      patch.ringCssPx = ringCssPx
    if (scale !== undefined)
      patch.scale = scale
    if (Object.keys(patch).length > 0)
      updateInstance(inst, patch)
  }, [shaderScale, ringCssPx, scale])

  useEffect(() => {
    if (instanceRef.current) {
      updateInstance(instanceRef.current, {
        opacityMul: Math.max(0, Math.min(1, strength)),
        glowGain: Math.max(0, glowGain),
      })
    }
  }, [strength, glowGain])

  useEffect(() => {
    const root = rootRef.current
    const inst = instanceRef.current
    if (!root || !inst)
      return
    const cornerRadius = resolveRadius(inst.cssWidth, inst.cssHeight)
    updateInstance(inst, { cornerRadius })
    root.style.setProperty('--mfx-radius', `${cornerRadius}px`)
    root.style.borderRadius = `${cornerRadius}px`
  }, [borderRadius, resolvedTheme, variant, resolveRadius])

  useEffect(() => {
    const inst = instanceRef.current
    const root = rootRef.current
    if (!inst || !root || !reflectionTargets || resolvedTheme !== 'dark')
      return

    inst.onAfterFrame = scheduleReflectionPaint
    const live = reflectionTargets.flatMap((target) => {
      const el = isElementTarget(target)
        ? target
        : 'current' in target
          ? target.current
          : target.ref.current
      const s = isElementTarget(target) || 'current' in target ? 1 : (target.strength ?? 1)
      return el ? [{ el, strength: s }] : []
    })
    for (const { el, strength: s } of live)
      addReflectionTarget(el, inst, root, s)
    return () => {
      inst.onAfterFrame = undefined
      for (const { el } of live)
        removeReflectionTarget(el)
    }
  }, [reflectionTargets, resolvedTheme])

  if (!supported) {
    return (
      <div
        ref={setRootRef}
        {...rest}
        className={cn('tx-metal-fx', 'metal-fx-fallback', className)}
        data-metal-fx-unsupported=""
        data-variant={variant}
        data-preset={preset}
        data-theme={resolvedTheme}
        style={{ display: 'inline-flex', ...style }}
      >
        {children}
      </div>
    )
  }

  return (
    <div
      ref={setRootRef}
      {...rest}
      className={cn('tx-metal-fx', 'metal-fx-root', className)}
      data-variant={variant}
      data-preset={preset}
      data-shape={shape}
      data-theme={resolvedTheme}
      data-paused={paused ? 'true' : undefined}
      data-normalize={normalizeHostStyles ? 'true' : 'false'}
      style={{
        ...style,
        '--mfx-strength': String(Math.min(1, Math.max(0, strength))),
        'opacity': ready ? 1 : 0,
        'visibility': ready ? 'visible' : 'hidden',
        'transition': ready ? 'opacity 0.15s ease-out' : 'none',
      } as CSSProperties}
    >
      <canvas ref={canvasRef} className="metal-fx-canvas" style={CANVAS_STYLE} aria-hidden="true" />
      <div className="metal-fx-inner" aria-hidden="true" style={INNER_STYLE} />
      <div
        ref={glowHostRef}
        aria-hidden="true"
        style={{ ...GLOW_HOST_STYLE, display: disableGlow ? 'none' : undefined }}
      />
      {innerShadow ? <div ref={rimHostRef} aria-hidden="true" style={RIM_HOST_STYLE} /> : null}
      <div ref={contentRef} className="metal-fx-content">
        {children}
      </div>
    </div>
  )
})
TxMetalFx.displayName = 'TxMetalFx'

// ---- TxMetalBadge ----

const BADGE_RADIUS = 55.556
const BADGE_W = 45
const BADGE_H = 25
const BADGE_TEXT_W = 26.667
const BADGE_PAD_X = (BADGE_W - BADGE_TEXT_W) / 2
const BADGE_LAYER: CSSProperties = { position: 'absolute', inset: 0, pointerEvents: 'none' }

function badgeShadowFor(k: number, glow: number): string {
  return `inset 0px 0px ${8.333 * k}px 0px rgba(255,255,255,${glow}), `
    + `inset 0px 0px ${8.333 * k}px 0px rgba(255,255,255,${glow}), `
    + `inset 0px 0px 0px ${0.833 * k}px rgba(255,255,255,0.5), `
    + `inset 0px ${0.833 * k}px 0px 0px rgba(255,255,255,0.78)`
}

const badgeMask: MaskFn = (ctx, w, h, dpr) => {
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function')
    ctx.roundRect(0, 0, w, h, BADGE_RADIUS * dpr)
  else
    ctx.rect(0, 0, w, h)
  ctx.fill()
}

export const TxMetalBadge = forwardRef<HTMLDivElement, TxMetalBadgeProps>((
  {
    children = 'New',
    strength = 1,
    theme,
    scale = 1,
    reflectionTargets,
    metalOpacity = METAL_BADGE_DEFAULTS.metalOpacity,
    shaderScale = METAL_BADGE_DEFAULTS.shaderScale,
    core = METAL_BADGE_DEFAULTS.core,
    gradient = METAL_BADGE_DEFAULTS.gradient,
    glow = METAL_BADGE_DEFAULTS.glow,
    textColor = '#323232',
    className,
    style,
    ...rest
  },
  ref,
) => {
  const radiusNum = BADGE_RADIUS * scale
  const radiusPx = `${radiusNum}px`
  const minWidthPx = `${BADGE_W * scale}px`
  const heightPx = `${BADGE_H * scale}px`
  const padXPx = `${Math.max(10, BADGE_PAD_X) * scale}px`

  return (
    <TxMetalFx
      ref={ref}
      {...rest}
      preset="chromatic"
      theme={theme}
      strength={strength * metalOpacity}
      shaderScale={shaderScale}
      mask={badgeMask}
      glowMode="ring"
      reflectionTargets={reflectionTargets}
      borderRadius={radiusNum}
      className={cn('tx-metal-badge', className)}
      style={{ background: '#ffffff', borderRadius: radiusPx, ...style }}
    >
      <div
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: minWidthPx,
          height: heightPx,
          borderRadius: radiusPx,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            ...BADGE_LAYER,
            borderRadius: radiusPx,
            background: `radial-gradient(ellipse ${core.size}% ${core.size}% at 50% 50%, rgba(255,255,255,1) ${core.r}%, rgba(255,255,255,0) ${Math.min(100, core.r + core.blur)}%)`,
            opacity: core.a,
          }}
        />
        <div
          aria-hidden="true"
          style={{
            ...BADGE_LAYER,
            borderRadius: radiusPx,
            background: `linear-gradient(to bottom, rgba(255,255,255,${gradient}), rgba(255,255,255,0))`,
            boxShadow: badgeShadowFor(scale, glow),
          }}
        />
        <span
          aria-label={children}
          style={{
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxSizing: 'border-box',
            minWidth: minWidthPx,
            height: heightPx,
            paddingLeft: padXPx,
            paddingRight: padXPx,
            font: `600 ${12.222 * scale}px/1.4 Inter, sans-serif`,
            color: textColor,
            letterSpacing: 0,
            whiteSpace: 'nowrap',
          }}
        >
          {children}
        </span>
      </div>
    </TxMetalFx>
  )
})
TxMetalBadge.displayName = 'TxMetalBadge'

// ---- TxMetalText ----

export const TxMetalText = forwardRef<HTMLDivElement, TxMetalTextProps>((
  {
    children = '',
    font,
    color,
    strength = 1,
    theme,
    reflectionTargets,
    innerShadow = FIGMA_INNER_SHADOW,
    glow = false,
    glowGain = METAL_TEXT_DEFAULTS.glowGain,
    metalOpacity = METAL_TEXT_DEFAULTS.metalOpacity,
    shaderScale = METAL_TEXT_DEFAULTS.shaderScale,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const fxRootRef = useRef<HTMLDivElement | null>(null)
  const setFxRootRef = useMemo(() => mergeRefs(ref, fxRootRef), [ref])
  const textRef = useRef<HTMLSpanElement | null>(null)

  const mask = useCallback<MaskFn>((ctx, _w, _h, dpr) => {
    const root = fxRootRef.current
    const t = textRef.current
    if (root && t)
      paintTextRun(ctx, root, t, dpr)
  }, [])

  useEffect(() => {
    if (!hasDocument())
      return
    if (!document.getElementById(BARE_STYLE_ID)) {
      const st = document.createElement('style')
      st.id = BARE_STYLE_ID
      st.textContent = BARE_CSS
      document.head.appendChild(st)
    }
    const root = fxRootRef.current
    if (!root)
      return
    root.setAttribute('data-mfx-bare', '')
    const cv = root.querySelector<HTMLCanvasElement>('canvas.metal-fx-canvas')
    if (cv)
      cv.style.zIndex = '6'
    const host = root.querySelector<HTMLElement>('.metal-fx-glow-svg')?.parentElement
    if (host)
      host.style.zIndex = '7'
  }, [])

  useEffect(() => {
    const root = fxRootRef.current
    const t = textRef.current
    if (!root || !t || !innerShadow || !hasDocument())
      return

    const cv = document.createElement('canvas')
    cv.className = 'metal-fx-text-rim'
    cv.setAttribute('aria-hidden', 'true')
    cv.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:8'
    root.appendChild(cv)

    let alive = true
    const draw = () => {
      if (alive)
        drawInnerShadow(cv, root, t, innerShadow)
    }
    draw()
    document.fonts?.ready.then(draw, () => {})

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(draw)
      ro.observe(root)
    }

    let mql: MediaQueryList | null = null
    const watchDpr = () => {
      mql?.removeEventListener?.('change', onDpr)
      mql = hasWindow() && typeof window.matchMedia === 'function'
        ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
        : null
      mql?.addEventListener?.('change', onDpr)
    }
    function onDpr() {
      draw()
      watchDpr()
    }
    watchDpr()

    return () => {
      alive = false
      ro?.disconnect()
      mql?.removeEventListener?.('change', onDpr)
      cv.remove()
    }
  }, [innerShadow, children, font])

  return (
    <TxMetalFx
      ref={setFxRootRef}
      preset="chromatic"
      theme={theme}
      strength={strength * metalOpacity}
      glowGain={glowGain}
      disableGlow={!glow}
      mask={mask}
      reflectionTargets={reflectionTargets}
      shaderScale={shaderScale}
      borderRadius={4}
      className="tx-metal-text"
      style={{ background: 'transparent', borderRadius: 4 }}
    >
      <span
        ref={textRef}
        {...rest}
        className={className}
        aria-label={children}
        style={{
          font,
          color,
          letterSpacing: 0,
          whiteSpace: 'nowrap',
          ...style,
        }}
      >
        {children}
      </span>
    </TxMetalFx>
  )
})
TxMetalText.displayName = 'TxMetalText'
