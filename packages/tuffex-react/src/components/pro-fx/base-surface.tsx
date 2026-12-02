import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import type { TxFlowLightVariant } from '../pro/flow-light'
import type { TxBaseSurfaceMode } from './base-surface/surface-environment'
import type { TxGlassSurfaceBlendMode, TxGlassSurfaceChannel, TxGlassSurfaceProps } from './glass-surface'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxFlowLight } from '../pro/flow-light'
import { clamp, easeOutQuad, lerp, normalizeAngleDeg, smoothstep01 } from './base-surface/base-surface-math'
import {
  applySurfacePerformance,
  createSurfaceMotionGuard,
  degradeSurfaceMode,
  SURFACE_MOTION_SETTLE_MS,
  useSurfaceEnvironment,
} from './base-surface/surface-environment'
import { TxGlassSurface } from './glass-surface'

export type { SurfaceFrameTier, SurfacePerformanceMode, TxBaseSurfaceMode } from './base-surface/surface-environment'
export {
  getSurfaceEnvironment,
  getSurfacePerformanceMode,
  notifySurfaceWindowMotion,
  setSurfacePerformanceMode,
  setSurfacePowerSaving,
  SURFACE_LOW_BATTERY_LEVEL,
  SURFACE_MOTION_SETTLE_MS,
  SURFACE_POINTER_SPEED_THRESHOLD,
} from './base-surface/surface-environment'

export type TxBaseSurfacePreset = 'default' | 'card'
export type TxBaseSurfaceRefractionRenderer = 'svg' | 'css'
export type TxBaseSurfaceRefractionProfile = 'soft' | 'filmic' | 'cinematic'
export type TxBaseSurfaceRefractionTone = 'mist' | 'balanced' | 'vivid'

export interface TxBaseSurfaceProps extends Omit<HTMLAttributes<HTMLElement>, 'color'> {
  /** Surface material mode. Defaults to `'refraction'` per TuffEx design rules. @default 'refraction' */
  mode?: TxBaseSurfaceMode
  /** Custom corner radius; inherits parent when omitted. */
  radius?: string | number
  /** Base colour for solid/mask modes. */
  color?: string
  /** Opacity for mask / acrylic / fake modes (0-1). @default 0.75 */
  opacity?: number
  /** Opacity override when degraded to mask during motion (0-1). */
  fallbackMaskOpacity?: number
  /** Blur radius (px); acrylic scales by 3x. @default 10 */
  blur?: number
  filterSaturation?: number
  filterContrast?: number
  filterBrightness?: number
  saturation?: number
  brightness?: number
  backgroundOpacity?: number
  borderWidth?: number
  displace?: number
  distortionScale?: number
  refractionStrength?: number
  refractionProfile?: TxBaseSurfaceRefractionProfile
  refractionTone?: TxBaseSurfaceRefractionTone
  refractionAngle?: number
  refractionLightX?: number
  refractionLightY?: number
  refractionHaloOpacity?: number
  redOffset?: number
  greenOffset?: number
  blueOffset?: number
  xChannel?: TxGlassSurfaceChannel
  yChannel?: TxGlassSurfaceChannel
  mixBlendMode?: TxGlassSurfaceBlendMode
  moving?: boolean
  fallbackMode?: 'pure' | 'mask' | 'flat'
  settleDelay?: number
  autoDetect?: boolean
  transitionDuration?: number
  fake?: boolean
  fakeIndex?: number
  preset?: TxBaseSurfacePreset
  systemBackdrop?: boolean
  refractionRenderer?: TxBaseSurfaceRefractionRenderer
  refractionGlassOpacity?: number
  overlayOpacity?: number
  flowLight?: TxFlowLightVariant | false
  flowLightIntensity?: number
  tag?: ElementType
}

const SURFACE_MOTION_DURATION_MS = 299
const REFRACTION_MASK_PEAK_OPACITY = 0.95
const REFRACTION_MOTION_COVER_OPACITY = 0.55
const REFRACTION_MOVING_PARAM_FLOOR = 0.28

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value))
    return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed))
      return parsed
  }
  return fallback
}

function hasInlineTransform(el: HTMLElement): boolean {
  const transform = el.style.transform || el.style.getPropertyValue('transform')
  return Boolean(transform && transform !== 'none')
}

export const TxBaseSurface = forwardRef<HTMLElement, TxBaseSurfaceProps>((
  {
    mode = 'refraction',
    radius,
    color,
    opacity = 0.75,
    fallbackMaskOpacity,
    blur = 10,
    filterSaturation = 1.5,
    filterContrast = 1,
    filterBrightness = 1,
    saturation = 1.8,
    brightness = 70,
    backgroundOpacity = 0,
    borderWidth = 0.07,
    displace = 0.5,
    distortionScale = -180,
    refractionStrength,
    refractionProfile,
    refractionTone = 'balanced',
    refractionAngle,
    refractionLightX,
    refractionLightY,
    refractionHaloOpacity,
    redOffset = 0,
    greenOffset = 10,
    blueOffset = 20,
    xChannel = 'R',
    yChannel = 'G',
    mixBlendMode = 'difference',
    moving = false,
    fallbackMode = 'mask',
    settleDelay = 150,
    autoDetect = false,
    transitionDuration = SURFACE_MOTION_DURATION_MS,
    fake = false,
    fakeIndex = 0,
    preset = 'default',
    systemBackdrop = false,
    refractionRenderer = 'css',
    refractionGlassOpacity = 0.3,
    overlayOpacity = 0,
    flowLight = false,
    flowLightIntensity = 1,
    tag: Tag = 'div',
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const autoEnabled = Boolean(autoDetect) && !systemBackdrop
  const environment = useSurfaceEnvironment(autoEnabled)

  const surfaceMode = useMemo<TxBaseSurfaceMode>(() => {
    const degraded = autoEnabled
      ? degradeSurfaceMode(mode, environment.frameTier, environment.powerSaving)
      : mode
    return systemBackdrop ? degraded : applySurfacePerformance(degraded, environment.performanceMode)
  }, [autoEnabled, mode, environment.frameTier, environment.powerSaving, environment.performanceMode, systemBackdrop])

  const needsFallback = surfaceMode === 'blur' || surfaceMode === 'glass' || surfaceMode === 'acrylic'
  const effectiveMovingProp = Boolean(moving) && !systemBackdrop
  const settleDelayMs = Math.max(
    toFiniteNumber(transitionDuration, SURFACE_MOTION_DURATION_MS),
    toFiniteNumber(settleDelay, 150),
  )

  const [localMoving, setLocalMoving] = useState(false)
  const [settling, setSettling] = useState(false)
  const prevMovingRef = useRef(false)
  const prevModeRef = useRef<TxBaseSurfaceMode>(surfaceMode)

  useEffect(() => {
    if (!autoEnabled || !hasWindow() || !rootRef.current) {
      setLocalMoving(false)
      return
    }

    const guard = createSurfaceMotionGuard(setLocalMoving, { settleMs: SURFACE_MOTION_SETTLE_MS })
    const targets: HTMLElement[] = []
    let current: HTMLElement | null = rootRef.current
    while (current) {
      targets.push(current)
      current = current.parentElement
    }

    const runningTransitions = new Map<EventTarget, Set<string>>()
    let inlineTransforming = false

    const syncLocalMotion = () => {
      if (runningTransitions.size > 0 || inlineTransforming)
        guard.onMotionStart()
      else
        guard.onMotionEnd()
    }

    const isOwnTransformTransition = (e: TransitionEvent) =>
      e.target === e.currentTarget && (e.propertyName === 'transform' || e.propertyName === 'translate')

    const handleTransitionStart = (e: Event) => {
      const te = e as TransitionEvent
      if (!isOwnTransformTransition(te) || !te.target)
        return
      const propsSet = runningTransitions.get(te.target) ?? new Set<string>()
      propsSet.add(te.propertyName)
      runningTransitions.set(te.target, propsSet)
      syncLocalMotion()
    }

    const handleTransitionEnd = (e: Event) => {
      const te = e as TransitionEvent
      if (!isOwnTransformTransition(te) || !te.target)
        return
      const propsSet = runningTransitions.get(te.target)
      propsSet?.delete(te.propertyName)
      if (!propsSet?.size)
        runningTransitions.delete(te.target)
      syncLocalMotion()
    }

    for (const target of targets) {
      target.addEventListener('transitionstart', handleTransitionStart)
      target.addEventListener('transitionend', handleTransitionEnd)
      target.addEventListener('transitioncancel', handleTransitionEnd)
    }

    let mo: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
            const target = mutation.target as HTMLElement
            if (hasInlineTransform(target)) {
              inlineTransforming = true
              syncLocalMotion()
            }
            else if (inlineTransforming && !targets.some(hasInlineTransform)) {
              inlineTransforming = false
              syncLocalMotion()
            }
          }
        }
      })
      for (const target of targets)
        mo.observe(target, { attributes: true, attributeFilter: ['style'] })
    }

    return () => {
      for (const target of targets) {
        target.removeEventListener('transitionstart', handleTransitionStart)
        target.removeEventListener('transitionend', handleTransitionEnd)
        target.removeEventListener('transitioncancel', handleTransitionEnd)
      }
      mo?.disconnect()
      guard.dispose()
      setLocalMoving(false)
    }
  }, [autoEnabled])

  const envMoving = autoEnabled && (environment.pointerMoving || environment.windowMoving)
  const isMoving = effectiveMovingProp || (autoEnabled && (localMoving || envMoving))

  useEffect(() => {
    const wasMoving = prevMovingRef.current
    const prevMode = prevModeRef.current
    prevMovingRef.current = isMoving
    prevModeRef.current = surfaceMode

    if (prevMode !== surfaceMode) {
      setSettling(false)
      return
    }

    if (wasMoving && !isMoving && needsFallback) {
      setSettling(true)
      const timer = setTimeout(() => setSettling(false), settleDelayMs)
      return () => clearTimeout(timer)
    }
    if (isMoving)
      setSettling(false)
  }, [isMoving, needsFallback, settleDelayMs, surfaceMode])

  const fallbackActive = needsFallback && (isMoving || settling)
  const activeMode: TxBaseSurfaceMode = surfaceMode === 'refraction'
    ? 'refraction'
    : fallbackActive
      ? fallbackMode
      : surfaceMode

  const refractionParamProgress = surfaceMode === 'refraction' && isMoving
    ? REFRACTION_MOVING_PARAM_FLOOR
    : 1
  const easedRefractionParamProgress = easeOutQuad(refractionParamProgress)

  const showLayerGlass = !systemBackdrop && (
    activeMode === 'glass'
    || (activeMode === 'refraction' && refractionRenderer === 'svg')
  )
  const showLayerFilter = activeMode === 'blur' || activeMode === 'refraction' || activeMode === 'acrylic'

  const glassBorderRadius = useMemo(() => {
    if (typeof radius === 'number')
      return radius
    if (typeof radius === 'string') {
      const parsed = Number.parseFloat(radius)
      if (Number.isFinite(parsed))
        return parsed
    }
    return 0
  }, [radius])

  const normalizedBrightness = useMemo(() => {
    const raw = toFiniteNumber(brightness, 70)
    return raw <= 3 ? Math.round(raw * 100) : raw
  }, [brightness])

  const shouldUseRefractionModel = refractionStrength != null || refractionAngle != null || refractionProfile != null
  const resolvedRefractionProfile: TxBaseSurfaceRefractionProfile = refractionProfile ?? 'filmic'
  const resolvedRefractionTone: TxBaseSurfaceRefractionTone = refractionTone ?? 'balanced'

  const filmicRefractionStrength = useMemo(() => {
    const raw = clamp(toFiniteNumber(refractionStrength, 62), 0, 100) / 100
    const eased = smoothstep01(raw)
    if (resolvedRefractionProfile === 'soft')
      return 1 - (1 - eased) ** 1.15
    if (resolvedRefractionProfile === 'cinematic')
      return 1 - (1 - eased) ** 2.2
    return 1 - (1 - eased) ** 1.65
  }, [refractionStrength, resolvedRefractionProfile])

  const normalizedRefractionAngleDeg = normalizeAngleDeg(toFiniteNumber(refractionAngle, -24))
  const normalizedRefractionAngleRad = normalizedRefractionAngleDeg * (Math.PI / 180)

  const refractionModel = useMemo(() => {
    const s = filmicRefractionStrength
    const angle = normalizedRefractionAngleRad
    const p = resolvedRefractionProfile

    const spectralAmplitude = p === 'soft' ? lerp(4, 24, s) : p === 'cinematic' ? lerp(8, 44, s) : lerp(5, 34, s)
    const spectralSeparation = p === 'soft' ? lerp(0.58, 0.92, s) : p === 'cinematic' ? lerp(0.7, 1.32, s) : lerp(0.62, 1.15, s)
    const baseScale = p === 'soft' ? lerp(-90, -240, s) : p === 'cinematic' ? lerp(-140, -460, s) : lerp(-110, -360, s)
    const modelDisplace = p === 'soft' ? lerp(0.14, 0.98, s) : p === 'cinematic' ? lerp(0.28, 1.85, s) : lerp(0.22, 1.45, s)
    const greenAngle = angle + Math.PI * (p === 'soft' ? lerp(0.22, 0.38, s) : p === 'cinematic' ? lerp(0.34, 0.54, s) : lerp(0.28, 0.46, s))
    const blueAngle = angle - Math.PI * (p === 'soft' ? lerp(0.18, 0.32, s) : p === 'cinematic' ? lerp(0.28, 0.48, s) : lerp(0.22, 0.4, s))
    const greenGain = p === 'soft' ? 0.62 : p === 'cinematic' ? 0.84 : 0.72

    return {
      displace: modelDisplace,
      distortionScale: Math.round(baseScale),
      redOffset: Math.round(spectralAmplitude * Math.cos(angle)),
      greenOffset: Math.round(spectralAmplitude * greenGain * Math.cos(greenAngle)),
      blueOffset: Math.round(spectralAmplitude * spectralSeparation * Math.cos(blueAngle)),
    }
  }, [filmicRefractionStrength, normalizedRefractionAngleRad, resolvedRefractionProfile])

  const refractionToneModel = useMemo(() => {
    const tone = resolvedRefractionTone
    const p = resolvedRefractionProfile
    const s = filmicRefractionStrength

    const base = tone === 'mist'
      ? {
          filterPrimaryTint: 24,
          filterSecondaryTint: 16,
          filterVeilTint: 42,
          filterBaseTint: 16,
          filterSaturationBoost: 1.22,
          filterContrastBase: 1.04,
          filterContrastGain: 0.07,
          filterBrightnessBoost: 1.01,
          maskPrimaryTint: 28,
          maskSecondaryTint: 21,
          maskVeilTint: 22,
          maskStrengthGain: 0.06,
          glassOpacityFrom: 0.66,
          glassOpacityTo: 0.58,
          glassSaturationBoost: 1.02,
          glassBrightnessBoost: 4,
          haloOpacityGain: 1.1,
          streakTint: 20,
        }
      : tone === 'vivid'
        ? {
            filterPrimaryTint: 44,
            filterSecondaryTint: 34,
            filterVeilTint: 18,
            filterBaseTint: 6,
            filterSaturationBoost: 1.58,
            filterContrastBase: 1.08,
            filterContrastGain: 0.12,
            filterBrightnessBoost: 1.07,
            maskPrimaryTint: 48,
            maskSecondaryTint: 38,
            maskVeilTint: 8,
            maskStrengthGain: 0.04,
            glassOpacityFrom: 0.54,
            glassOpacityTo: 0.42,
            glassSaturationBoost: 1.22,
            glassBrightnessBoost: 10,
            haloOpacityGain: 0.82,
            streakTint: 30,
          }
        : {
            filterPrimaryTint: 34,
            filterSecondaryTint: 24,
            filterVeilTint: 28,
            filterBaseTint: 10,
            filterSaturationBoost: 1.4,
            filterContrastBase: 1.06,
            filterContrastGain: 0.1,
            filterBrightnessBoost: 1.04,
            maskPrimaryTint: 38,
            maskSecondaryTint: 30,
            maskVeilTint: 14,
            maskStrengthGain: 0.05,
            glassOpacityFrom: 0.62,
            glassOpacityTo: 0.5,
            glassSaturationBoost: 1.12,
            glassBrightnessBoost: 7,
            haloOpacityGain: 0.94,
            streakTint: 24,
          }

    const profileFactor = p === 'soft' ? 0.92 : p === 'cinematic' ? 1.1 : 1
    return {
      filterPrimaryTint: clamp(base.filterPrimaryTint * lerp(0.86, 1.18, s) * profileFactor, 10, 64),
      filterSecondaryTint: clamp(base.filterSecondaryTint * lerp(0.88, 1.16, s) * profileFactor, 8, 56),
      filterVeilTint: clamp(base.filterVeilTint - s * (tone === 'vivid' ? 8 : 5), 6, 56),
      filterBaseTint: clamp(base.filterBaseTint - s * (tone === 'vivid' ? 2.4 : 1.4), 2, 26),
      filterSaturationBoost: clamp(base.filterSaturationBoost * lerp(0.96, 1.1, s) * (p === 'soft' ? 0.96 : 1), 1, 2.2),
      filterContrastBase: clamp(base.filterContrastBase + (p === 'cinematic' ? 0.02 : 0), 1, 1.2),
      filterContrastGain: clamp(base.filterContrastGain + (p === 'cinematic' ? 0.02 : 0), 0.04, 0.18),
      filterBrightnessBoost: clamp(base.filterBrightnessBoost + (p === 'cinematic' ? 0.02 : 0) + s * 0.03, 1, 1.18),
      maskPrimaryTint: clamp(base.maskPrimaryTint * lerp(0.9, 1.16, s) * profileFactor, 12, 68),
      maskSecondaryTint: clamp(base.maskSecondaryTint * lerp(0.9, 1.14, s) * profileFactor, 10, 62),
      maskVeilTint: clamp(base.maskVeilTint - s * (tone === 'vivid' ? 4 : 2), 3, 28),
      maskStrengthGain: clamp(base.maskStrengthGain + (p === 'cinematic' ? 0.008 : 0), 0.03, 0.09),
      glassOpacity: clamp(lerp(base.glassOpacityFrom, base.glassOpacityTo, s), 0.36, 0.72),
      glassSaturationBoost: clamp(base.glassSaturationBoost * lerp(0.96, 1.08, s), 0.9, 1.5),
      glassBrightnessBoost: clamp(base.glassBrightnessBoost + s * 8 + (p === 'cinematic' ? 2 : 0), 2, 18),
      haloOpacityGain: clamp(base.haloOpacityGain * lerp(0.92, 1.06, s), 0.72, 1.2),
      streakTint: clamp(base.streakTint * lerp(0.9, 1.15, s), 12, 46),
    }
  }, [resolvedRefractionTone, resolvedRefractionProfile, filmicRefractionStrength])

  const baseRefractionMaskOpacity = useMemo(() => {
    const base = clamp(toFiniteNumber(overlayOpacity, 0), 0, 1)
    if (base <= 0)
      return 0
    const toneBoost = resolvedRefractionTone === 'mist' ? 0.11 : resolvedRefractionTone === 'vivid' ? 0.05 : 0.08
    const profileBoost = resolvedRefractionProfile === 'soft' ? -0.012 : resolvedRefractionProfile === 'cinematic' ? 0.022 : 0
    const boost = clamp(toneBoost + profileBoost, 0.03, 0.16)
    const blendedStrength = lerp(0, filmicRefractionStrength, easedRefractionParamProgress)
    return clamp(base + blendedStrength * boost, 0, 0.62)
  }, [overlayOpacity, resolvedRefractionTone, resolvedRefractionProfile, filmicRefractionStrength, easedRefractionParamProgress])

  const layerMaskOpacity = useMemo(() => {
    if (activeMode === 'mask') {
      const triggeredByFallback = (fallbackActive || (surfaceMode === 'refraction' && isMoving)) && fallbackMode === 'mask'
      if (triggeredByFallback)
        return clamp(toFiniteNumber(fallbackMaskOpacity, REFRACTION_MASK_PEAK_OPACITY), 0, 1)
      return clamp(toFiniteNumber(opacity, 0.75), 0, 1)
    }
    if (activeMode === 'acrylic')
      return clamp(toFiniteNumber(opacity, 0.75), 0, 1) * 0.8
    if (activeMode === 'refraction')
      return baseRefractionMaskOpacity
    return clamp(toFiniteNumber(overlayOpacity, 0), 0, 1)
  }, [activeMode, fallbackActive, surfaceMode, isMoving, fallbackMode, fallbackMaskOpacity, opacity, baseRefractionMaskOpacity, overlayOpacity])

  const refractionMotionCoverOpacity = activeMode === 'refraction' && isMoving ? REFRACTION_MOTION_COVER_OPACITY : 0
  const showLayerMotionCover = refractionMotionCoverOpacity > 0
  const showLayerRefractionEdge = activeMode === 'refraction'
  const refractionEdgeOpacity = showLayerRefractionEdge && !isMoving
    ? clamp(baseRefractionMaskOpacity * 0.36 + 0.008, 0.018, 0.065)
    : 0

  const showLayerMask = !(activeMode === 'pure' || activeMode === 'flat' || activeMode === 'mica' || activeMode === 'plain')
    && (activeMode === 'mask' || activeMode === 'acrylic' || layerMaskOpacity > 0)

  const glassSurfaceProps = useMemo<TxGlassSurfaceProps>(() => {
    const base: TxGlassSurfaceProps = {
      width: '100%',
      height: '100%',
      borderRadius: glassBorderRadius,
      blur: Math.max(0, toFiniteNumber(blur, 10)),
      saturation: Math.max(0, toFiniteNumber(saturation, 1.8)),
      brightness: normalizedBrightness,
      opacity: 0.93,
      backgroundOpacity: clamp(toFiniteNumber(backgroundOpacity, 0), 0, 1),
      borderWidth: Math.max(0, toFiniteNumber(borderWidth, 0.07)),
    }

    if (activeMode === 'refraction') {
      const parameterBlend = easedRefractionParamProgress
      const targetSaturation = clamp(Math.max(0, toFiniteNumber(saturation, 1.8)) * refractionToneModel.glassSaturationBoost, 0.6, 3.2)
      const targetBrightness = clamp(normalizedBrightness + refractionToneModel.glassBrightnessBoost, 24, 100)
      const targetDisplace = shouldUseRefractionModel ? refractionModel.displace : toFiniteNumber(displace, 0.5)
      const targetDistortionScale = shouldUseRefractionModel ? refractionModel.distortionScale : toFiniteNumber(distortionScale, -180)
      const targetRedOffset = shouldUseRefractionModel ? refractionModel.redOffset : toFiniteNumber(redOffset, 0)
      const targetGreenOffset = shouldUseRefractionModel ? refractionModel.greenOffset : toFiniteNumber(greenOffset, 10)
      const targetBlueOffset = shouldUseRefractionModel ? refractionModel.blueOffset : toFiniteNumber(blueOffset, 20)

      return {
        ...base,
        saturation: lerp(1.02, targetSaturation, parameterBlend),
        brightness: lerp(Math.max(24, normalizedBrightness), targetBrightness, parameterBlend),
        opacity: lerp(0.18, refractionToneModel.glassOpacity, parameterBlend),
        displace: lerp(0.06, targetDisplace, parameterBlend),
        distortionScale: Math.round(lerp(-90, targetDistortionScale, parameterBlend)),
        redOffset: Math.round(lerp(0, targetRedOffset, parameterBlend)),
        greenOffset: Math.round(lerp(0, targetGreenOffset, parameterBlend)),
        blueOffset: Math.round(lerp(0, targetBlueOffset, parameterBlend)),
        xChannel,
        yChannel,
        mixBlendMode,
      }
    }

    return {
      ...base,
      displace: 0.5,
      distortionScale: -180,
      redOffset: 0,
      greenOffset: 10,
      blueOffset: 20,
      xChannel: 'R',
      yChannel: 'G',
      mixBlendMode: 'difference',
    }
  }, [
    glassBorderRadius,
    blur,
    saturation,
    normalizedBrightness,
    backgroundOpacity,
    borderWidth,
    activeMode,
    easedRefractionParamProgress,
    refractionToneModel,
    shouldUseRefractionModel,
    refractionModel,
    displace,
    distortionScale,
    redOffset,
    greenOffset,
    blueOffset,
    xChannel,
    yChannel,
    mixBlendMode,
  ])

  const cssVars = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {
      '--tx-surface-transition': `${Math.max(0, toFiniteNumber(transitionDuration, SURFACE_MOTION_DURATION_MS))}ms`,
    }

    if (radius != null)
      vars['--tx-surface-radius'] = typeof radius === 'number' ? `${radius}px` : radius
    if (color)
      vars['--tx-surface-color'] = color

    if (showLayerFilter) {
      const blurScale = activeMode === 'acrylic' ? 3 : 1
      vars['--tx-surface-filter-blur'] = `${Math.max(0, toFiniteNumber(blur, 10)) * blurScale}px`
      vars['--tx-surface-filter-saturation'] = `${Math.max(0, toFiniteNumber(filterSaturation, 1.5))}`
      vars['--tx-surface-filter-contrast'] = `${Math.max(0, toFiniteNumber(filterContrast, 1))}`
      vars['--tx-surface-filter-brightness'] = `${Math.max(0, toFiniteNumber(filterBrightness, 1))}`
    }

    if (showLayerMask) {
      vars['--tx-surface-mask-opacity'] = `${layerMaskOpacity}`
      vars['--tx-surface-mask-opacity-percent'] = `${Math.round(layerMaskOpacity * 100)}%`
    }
    if (showLayerMotionCover)
      vars['--tx-surface-motion-cover-opacity'] = `${refractionMotionCoverOpacity}`
    if (showLayerRefractionEdge)
      vars['--tx-surface-refraction-edge-opacity'] = `${refractionEdgeOpacity}`

    if (activeMode === 'refraction') {
      const parameterBlend = easedRefractionParamProgress
      const blendedStrength = lerp(0, filmicRefractionStrength, parameterBlend)
      const fallbackLightX = clamp(50 + Math.cos(normalizedRefractionAngleRad) * 24, 0, 100)
      const fallbackLightY = clamp(50 + Math.sin(normalizedRefractionAngleRad) * 22, 0, 100)
      const lightX = refractionLightX == null ? fallbackLightX : clamp(toFiniteNumber(refractionLightX, 0.5), 0, 1) * 100
      const lightY = refractionLightY == null ? fallbackLightY : clamp(toFiniteNumber(refractionLightY, 0.5), 0, 1) * 100

      vars['--tx-surface-refraction-strength'] = `${blendedStrength}`
      vars['--tx-surface-refraction-light-x'] = `${lightX}%`
      vars['--tx-surface-refraction-light-y'] = `${lightY}%`
      vars['--tx-surface-refraction-streak-angle'] = `${normalizedRefractionAngleDeg + 92}deg`
      vars['--tx-surface-refraction-filter-primary-weight'] = `${Math.round(lerp(10, clamp(refractionToneModel.filterPrimaryTint, 8, 76), parameterBlend))}%`
      vars['--tx-surface-refraction-filter-secondary-weight'] = `${Math.round(lerp(8, clamp(refractionToneModel.filterSecondaryTint, 6, 68), parameterBlend))}%`
      vars['--tx-surface-refraction-filter-veil-weight'] = `${Math.round(lerp(6, clamp(refractionToneModel.filterVeilTint, 4, 52), parameterBlend))}%`
      vars['--tx-surface-refraction-filter-base-weight'] = `${Math.round(lerp(2, clamp(refractionToneModel.filterBaseTint, 2, 32), parameterBlend))}%`
      vars['--tx-surface-refraction-filter-saturation-boost'] = `${lerp(1, refractionToneModel.filterSaturationBoost, parameterBlend)}`
      vars['--tx-surface-refraction-filter-contrast-base'] = `${lerp(1, refractionToneModel.filterContrastBase, parameterBlend)}`
      vars['--tx-surface-refraction-filter-contrast-gain'] = `${lerp(0, refractionToneModel.filterContrastGain, parameterBlend)}`
      vars['--tx-surface-refraction-filter-brightness-boost'] = `${lerp(1, refractionToneModel.filterBrightnessBoost, parameterBlend)}`
      vars['--tx-surface-refraction-mask-primary-weight'] = `${Math.round(lerp(12, clamp(refractionToneModel.maskPrimaryTint, 8, 78), parameterBlend))}%`
      vars['--tx-surface-refraction-mask-secondary-weight'] = `${Math.round(lerp(10, clamp(refractionToneModel.maskSecondaryTint, 6, 72), parameterBlend))}%`
      vars['--tx-surface-refraction-mask-veil-weight'] = `${Math.round(lerp(4, clamp(refractionToneModel.maskVeilTint, 3, 36), parameterBlend))}%`
      vars['--tx-surface-refraction-mask-strength-gain'] = `${lerp(0.01, refractionToneModel.maskStrengthGain, parameterBlend)}`
      vars['--tx-surface-refraction-mask-effective-opacity'] = `${layerMaskOpacity}`
      vars['--tx-surface-refraction-streak-weight'] = `${Math.round(lerp(8, clamp(refractionToneModel.streakTint, 8, 52), parameterBlend))}%`
      vars['--tx-surface-refraction-halo-opacity-gain'] = `${lerp(0.72, refractionToneModel.haloOpacityGain, parameterBlend)}`

      const modelHaloMin = resolvedRefractionProfile === 'soft' ? 0.16 : resolvedRefractionProfile === 'cinematic' ? 0.28 : 0.22
      const modelHaloMax = resolvedRefractionProfile === 'soft' ? 0.34 : resolvedRefractionProfile === 'cinematic' ? 0.58 : 0.48
      const modelHaloOpacity = lerp(modelHaloMin, modelHaloMax, blendedStrength) * lerp(0.72, refractionToneModel.haloOpacityGain, parameterBlend)
      const haloOpacity = refractionHaloOpacity == null
        ? modelHaloOpacity
        : clamp(toFiniteNumber(refractionHaloOpacity, modelHaloOpacity), 0, 1)
      vars['--tx-surface-refraction-halo-opacity'] = `${haloOpacity}`
    }

    if (showLayerGlass) {
      vars['--tx-surface-glass-opacity'] = activeMode === 'refraction'
        ? `${clamp(toFiniteNumber(refractionGlassOpacity, 0.3), 0, 1)}`
        : '1'
    }

    if (fake) {
      vars['--tx-surface-fake-index'] = String(fakeIndex)
      vars['--tx-surface-fake-bg'] = color || 'var(--tx-fill-color-lighter, #fafafa)'
      if (activeMode === 'pure' || activeMode === 'flat')
        vars['--tx-surface-fake-opacity'] = '1'
      else if (activeMode === 'mica' || activeMode === 'plain')
        vars['--tx-surface-fake-opacity'] = '0'
      else if (activeMode === 'mask')
        vars['--tx-surface-fake-opacity'] = String(layerMaskOpacity)
      else
        vars['--tx-surface-fake-opacity'] = String(clamp(toFiniteNumber(opacity, 0.75), 0, 1))
    }

    return { ...vars, ...style } as CSSProperties
  }, [
    transitionDuration,
    radius,
    color,
    showLayerFilter,
    activeMode,
    blur,
    filterSaturation,
    filterContrast,
    filterBrightness,
    showLayerMask,
    layerMaskOpacity,
    showLayerMotionCover,
    refractionMotionCoverOpacity,
    showLayerRefractionEdge,
    refractionEdgeOpacity,
    easedRefractionParamProgress,
    filmicRefractionStrength,
    normalizedRefractionAngleRad,
    normalizedRefractionAngleDeg,
    refractionLightX,
    refractionLightY,
    refractionToneModel,
    resolvedRefractionProfile,
    refractionHaloOpacity,
    showLayerGlass,
    refractionGlassOpacity,
    fake,
    fakeIndex,
    opacity,
    style,
  ])

  return (
    <Tag
      ref={setRootRef}
      {...rest}
      className={cn(
        'tx-base-surface',
        `tx-base-surface--preset-${preset}`,
        `tx-base-surface--${activeMode}`,
        {
          'tx-base-surface--own-radius': radius != null,
          'tx-base-surface--with-glass': showLayerGlass,
          'tx-base-surface--with-filter': showLayerFilter,
          'tx-base-surface--with-mask': showLayerMask,
          'tx-base-surface--with-motion-cover': showLayerMotionCover,
          'tx-base-surface--refraction-motion': activeMode === 'refraction' && isMoving,
          'tx-base-surface--with-refraction-edge': showLayerRefractionEdge,
          [`tx-base-surface--refraction-renderer-${refractionRenderer}`]: activeMode === 'refraction',
          [`tx-base-surface--refraction-profile-${resolvedRefractionProfile}`]: activeMode === 'refraction',
          [`tx-base-surface--refraction-tone-${resolvedRefractionTone}`]: activeMode === 'refraction',
          'tx-base-surface--fake': fake,
          'tx-base-surface--system-backdrop': systemBackdrop,
          'tx-base-surface--settling': settling,
        },
        className,
      )}
      style={cssVars}
    >
      {showLayerGlass
        ? (
            <TxGlassSurface
              {...glassSurfaceProps}
              className="tx-base-surface__layer tx-base-surface__layer--glass"
            />
          )
        : null}
      {showLayerFilter ? <div className="tx-base-surface__layer tx-base-surface__layer--filter" aria-hidden="true" /> : null}
      {showLayerMotionCover ? <div className="tx-base-surface__layer tx-base-surface__layer--motion-cover" aria-hidden="true" /> : null}
      {showLayerMask ? <div className="tx-base-surface__layer tx-base-surface__layer--mask" aria-hidden="true" /> : null}
      {flowLight
        ? (
            <TxFlowLight
              className="tx-base-surface__layer tx-base-surface__layer--flow-light"
              variant={flowLight}
              intensity={flowLightIntensity}
            />
          )
        : null}
      {showLayerRefractionEdge ? <div className="tx-base-surface__layer tx-base-surface__layer--refraction-edge" aria-hidden="true" /> : null}
      <div className="tx-base-surface__content">
        {children}
      </div>
    </Tag>
  )
})
TxBaseSurface.displayName = 'TxBaseSurface'
