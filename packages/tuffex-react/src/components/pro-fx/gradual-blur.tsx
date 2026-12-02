import type { CSSProperties, HTMLAttributes, MouseEvent } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

export type TxGradualBlurPosition = 'top' | 'bottom' | 'left' | 'right'
export type TxGradualBlurCurve = 'linear' | 'bezier' | 'ease-in' | 'ease-out' | 'ease-in-out'
export type TxGradualBlurAnimated = boolean | 'scroll'
export type TxGradualBlurTarget = 'parent' | 'page'
export type TxGradualBlurPreset
  = | 'top'
    | 'bottom'
    | 'left'
    | 'right'
    | 'subtle'
    | 'intense'
    | 'smooth'
    | 'sharp'
    | 'header'
    | 'footer'
    | 'sidebar'
    | 'page-header'
    | 'page-footer'

export interface TxGradualBlurProps extends HTMLAttributes<HTMLDivElement> {
  position?: TxGradualBlurPosition
  strength?: number
  height?: string
  width?: string
  divCount?: number
  exponential?: boolean
  zIndex?: number
  animated?: TxGradualBlurAnimated
  duration?: string
  easing?: string
  opacity?: number
  curve?: TxGradualBlurCurve
  responsive?: boolean
  mobileHeight?: string
  tabletHeight?: string
  desktopHeight?: string
  mobileWidth?: string
  tabletWidth?: string
  desktopWidth?: string
  preset?: TxGradualBlurPreset
  gpuOptimized?: boolean
  hoverIntensity?: number
  target?: TxGradualBlurTarget
  onAnimationComplete?: () => void
}

interface GradualBlurResolvedConfig {
  position: TxGradualBlurPosition
  strength: number
  height: string
  width?: string
  divCount: number
  exponential: boolean
  zIndex: number
  animated: TxGradualBlurAnimated
  duration: string
  easing: string
  opacity: number
  curve: TxGradualBlurCurve
  responsive: boolean
  mobileHeight?: string
  tabletHeight?: string
  desktopHeight?: string
  mobileWidth?: string
  tabletWidth?: string
  desktopWidth?: string
  gpuOptimized?: boolean
  hoverIntensity?: number
  target: TxGradualBlurTarget
}

const DEFAULT_CONFIG: GradualBlurResolvedConfig = {
  position: 'bottom',
  strength: 2,
  height: '6rem',
  divCount: 5,
  exponential: false,
  zIndex: 1000,
  animated: false,
  duration: '0.3s',
  easing: 'ease-out',
  opacity: 1,
  curve: 'linear',
  responsive: false,
  target: 'parent',
}

const PRESETS: Record<TxGradualBlurPreset, Partial<GradualBlurResolvedConfig>> = {
  'top': { position: 'top', height: '6rem' },
  'bottom': { position: 'bottom', height: '6rem' },
  'left': { position: 'left', height: '6rem' },
  'right': { position: 'right', height: '6rem' },
  'subtle': { height: '4rem', strength: 1, opacity: 0.8, divCount: 3 },
  'intense': { height: '10rem', strength: 4, divCount: 8, exponential: true },
  'smooth': { height: '8rem', curve: 'bezier', divCount: 10 },
  'sharp': { height: '5rem', curve: 'linear', divCount: 4 },
  'header': { position: 'top', height: '8rem', curve: 'ease-out' },
  'footer': { position: 'bottom', height: '8rem', curve: 'ease-out' },
  'sidebar': { position: 'left', height: '6rem', strength: 2.5 },
  'page-header': { position: 'top', height: '10rem', target: 'page', strength: 3 },
  'page-footer': { position: 'bottom', height: '10rem', target: 'page', strength: 3 },
}

const CURVE_FUNCTIONS: Record<TxGradualBlurCurve, (p: number) => number> = {
  'linear': p => p,
  'bezier': p => p * p * (3 - 2 * p),
  'ease-in': p => p * p,
  'ease-out': p => 1 - (1 - p) ** 2,
  'ease-in-out': p => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2),
}

function getGradientDirection(position: TxGradualBlurPosition): string {
  switch (position) {
    case 'top': return 'to top'
    case 'left': return 'to left'
    case 'right': return 'to right'
    default: return 'to bottom'
  }
}

function parseDurationMs(duration: string): number {
  const value = Number.parseFloat(duration)
  if (Number.isNaN(value))
    return 0
  return /ms$/i.test(duration.trim()) ? value : value * 1000
}

export const TxGradualBlur = forwardRef<HTMLDivElement, TxGradualBlurProps>((
  props,
  ref,
) => {
  const {
    position,
    strength,
    height,
    width,
    divCount,
    exponential,
    zIndex,
    animated,
    duration,
    easing,
    opacity,
    curve,
    responsive,
    mobileHeight,
    tabletHeight,
    desktopHeight,
    mobileWidth,
    tabletWidth,
    desktopWidth,
    preset,
    gpuOptimized,
    hoverIntensity,
    target,
    onAnimationComplete,
    onMouseEnter,
    onMouseLeave,
    className,
    style,
    children,
    ...rest
  } = props

  const config = useMemo<GradualBlurResolvedConfig>(() => {
    const presetConfig = preset ? (PRESETS[preset] ?? {}) : {}
    const merged: GradualBlurResolvedConfig = {
      ...DEFAULT_CONFIG,
      ...presetConfig,
    }
    if (position !== undefined)
      merged.position = position
    if (strength !== undefined)
      merged.strength = strength
    if (height !== undefined)
      merged.height = height
    if (width !== undefined)
      merged.width = width
    if (divCount !== undefined)
      merged.divCount = divCount
    if (exponential !== undefined)
      merged.exponential = exponential
    if (zIndex !== undefined)
      merged.zIndex = zIndex
    if (animated !== undefined)
      merged.animated = animated
    if (duration !== undefined)
      merged.duration = duration
    if (easing !== undefined)
      merged.easing = easing
    if (opacity !== undefined)
      merged.opacity = opacity
    if (curve !== undefined)
      merged.curve = curve
    if (responsive !== undefined)
      merged.responsive = responsive
    if (mobileHeight !== undefined)
      merged.mobileHeight = mobileHeight
    if (tabletHeight !== undefined)
      merged.tabletHeight = tabletHeight
    if (desktopHeight !== undefined)
      merged.desktopHeight = desktopHeight
    if (mobileWidth !== undefined)
      merged.mobileWidth = mobileWidth
    if (tabletWidth !== undefined)
      merged.tabletWidth = tabletWidth
    if (desktopWidth !== undefined)
      merged.desktopWidth = desktopWidth
    if (gpuOptimized !== undefined)
      merged.gpuOptimized = gpuOptimized
    if (hoverIntensity !== undefined)
      merged.hoverIntensity = hoverIntensity
    if (target !== undefined)
      merged.target = target
    return merged
  }, [
    position,
    strength,
    height,
    width,
    divCount,
    exponential,
    zIndex,
    animated,
    duration,
    easing,
    opacity,
    curve,
    responsive,
    mobileHeight,
    tabletHeight,
    desktopHeight,
    mobileWidth,
    tabletWidth,
    desktopWidth,
    preset,
    gpuOptimized,
    hoverIntensity,
    target,
  ])

  const containerRef = useRef<HTMLDivElement | null>(null)
  const setContainerRef = useMemo(() => mergeRefs(ref, containerRef), [ref])
  const [isHovered, setIsHovered] = useState(false)
  const [isVisible, setIsVisible] = useState(config.animated !== 'scroll')
  const [responsiveHeight, setResponsiveHeight] = useState(config.height)
  const [responsiveWidth, setResponsiveWidth] = useState(config.width)

  const updateResponsiveDimensions = useCallback(() => {
    if (!config.responsive || !hasWindow())
      return
    const w = window.innerWidth
    let nextHeight = config.height
    if (w <= 480 && config.mobileHeight)
      nextHeight = config.mobileHeight
    else if (w <= 768 && config.tabletHeight)
      nextHeight = config.tabletHeight
    else if (w <= 1024 && config.desktopHeight)
      nextHeight = config.desktopHeight
    setResponsiveHeight(nextHeight)

    let nextWidth = config.width
    if (w <= 480 && config.mobileWidth)
      nextWidth = config.mobileWidth
    else if (w <= 768 && config.tabletWidth)
      nextWidth = config.tabletWidth
    else if (w <= 1024 && config.desktopWidth)
      nextWidth = config.desktopWidth
    setResponsiveWidth(nextWidth)
  }, [config])

  useEffect(() => {
    if (!config.responsive || !hasWindow())
      return
    updateResponsiveDimensions()
    let timer: ReturnType<typeof setTimeout> | undefined
    const handleResize = () => {
      if (timer)
        clearTimeout(timer)
      timer = setTimeout(updateResponsiveDimensions, 100)
    }
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
      if (timer)
        clearTimeout(timer)
    }
  }, [config.responsive, updateResponsiveDimensions])

  useEffect(() => {
    if (config.animated !== 'scroll') {
      setIsVisible(true)
      return
    }
    setIsVisible(false)
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined')
      return
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (entry)
          setIsVisible(entry.isIntersecting)
      },
      { threshold: 0.1 },
    )
    io.observe(el)
    return () => {
      io.disconnect()
    }
  }, [config.animated])

  useEffect(() => {
    if (!isVisible || config.animated !== 'scroll' || !onAnimationComplete)
      return
    const timer = setTimeout(() => {
      onAnimationComplete()
    }, parseDurationMs(config.duration))
    return () => clearTimeout(timer)
  }, [isVisible, config.animated, config.duration, onAnimationComplete])

  const blurLayers = useMemo<CSSProperties[]>(() => {
    const layers: CSSProperties[] = []
    const count = Math.max(1, Math.floor(config.divCount))
    const increment = 100 / count
    const currentStrength = isHovered && config.hoverIntensity
      ? config.strength * config.hoverIntensity
      : config.strength
    const curveFunc = CURVE_FUNCTIONS[config.curve] ?? CURVE_FUNCTIONS.linear
    const direction = getGradientDirection(config.position)

    for (let i = 1; i <= count; i++) {
      const progress = curveFunc(i / count)
      const blurValue = config.exponential
        ? 2 ** (progress * 4) * 0.0625 * currentStrength
        : 0.0625 * (progress * count + 1) * currentStrength

      const p1 = Math.round((increment * i - increment) * 10) / 10
      const p2 = Math.round(increment * i * 10) / 10
      const p3 = Math.round((increment * i + increment) * 10) / 10
      const p4 = Math.round((increment * i + increment * 2) * 10) / 10

      let gradient = `transparent ${p1}%, black ${p2}%`
      if (p3 <= 100)
        gradient += `, black ${p3}%`
      if (p4 <= 100)
        gradient += `, transparent ${p4}%`

      layers.push({
        maskImage: `linear-gradient(${direction}, ${gradient})`,
        WebkitMaskImage: `linear-gradient(${direction}, ${gradient})`,
        backdropFilter: `blur(${blurValue.toFixed(3)}rem)`,
        WebkitBackdropFilter: `blur(${blurValue.toFixed(3)}rem)`,
        opacity: config.opacity,
        transition: config.animated && config.animated !== 'scroll'
          ? `backdrop-filter ${config.duration} ${config.easing}`
          : undefined,
      })
    }
    return layers
  }, [config, isHovered])

  const containerStyle = useMemo<CSSProperties>(() => {
    const isVertical = config.position === 'top' || config.position === 'bottom'
    const isHorizontal = config.position === 'left' || config.position === 'right'
    const isPageTarget = config.target === 'page'

    const baseStyle: CSSProperties = {
      position: isPageTarget ? 'fixed' : 'absolute',
      pointerEvents: config.hoverIntensity ? 'auto' : 'none',
      opacity: isVisible ? 1 : 0,
      transition: config.animated
        ? `opacity ${config.duration} ${config.easing}`
        : undefined,
      zIndex: isPageTarget ? config.zIndex + 100 : config.zIndex,
      willChange: config.gpuOptimized ? 'backdrop-filter, opacity' : undefined,
      transform: config.gpuOptimized ? 'translateZ(0)' : undefined,
      ...style,
    }

    if (isVertical) {
      baseStyle.height = config.responsive ? responsiveHeight : config.height
      baseStyle.width = (config.responsive ? responsiveWidth : config.width) || (isPageTarget ? '100vw' : '100%')
      if (isPageTarget)
        baseStyle.maxWidth = '100vw'
      baseStyle[config.position] = '0'
      baseStyle.left = '0'
      baseStyle.right = isPageTarget ? 'auto' : '0'
    }
    else if (isHorizontal) {
      baseStyle.width = (config.responsive ? responsiveWidth : config.width) || config.height
      baseStyle.height = '100%'
      baseStyle[config.position] = '0'
      baseStyle.top = '0'
      baseStyle.bottom = '0'
    }

    return baseStyle
  }, [config, isVisible, responsiveHeight, responsiveWidth, style])

  const handleMouseEnter = (event: MouseEvent<HTMLDivElement>) => {
    onMouseEnter?.(event)
    if (config.hoverIntensity)
      setIsHovered(true)
  }

  const handleMouseLeave = (event: MouseEvent<HTMLDivElement>) => {
    onMouseLeave?.(event)
    if (config.hoverIntensity)
      setIsHovered(false)
  }

  return (
    <div
      ref={setContainerRef}
      {...rest}
      className={cn(
        'tx-gradual-blur',
        config.target === 'page' ? 'tx-gradual-blur--page' : 'tx-gradual-blur--parent',
        className,
      )}
      style={containerStyle}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div className="tx-gradual-blur__inner" aria-hidden="true">
        {blurLayers.map((layerStyle, index) => (
          <div key={index} className="tx-gradual-blur__layer" style={layerStyle} />
        ))}
      </div>
      {children !== undefined && children !== null
        ? <div className="tx-gradual-blur__slot">{children}</div>
        : null}
    </div>
  )
})
TxGradualBlur.displayName = 'TxGradualBlur'
