import type { AnimationEvent, CSSProperties, HTMLAttributes } from 'react'
import type {
  BorderBeamProps as BorderBeamBaseProps,
  BorderBeamColorVariant,
  BorderBeamSize,
  BorderBeamTheme,
  SizeConfig,
  ThemeColors,
} from './border-beam/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { registerPulseInstance } from './border-beam/pulse-driver'
import { generateBeamCSS, getPulseDriverConfig, sizePresets, sizeThemePresets } from './border-beam/styles'
import { useReducedMotion } from './shared/motion'

export type TxBorderBeamSize = BorderBeamSize
export type TxBorderBeamTheme = BorderBeamTheme
export type TxBorderBeamColorVariant = BorderBeamColorVariant
export type TxBorderBeamSizeConfig = SizeConfig
export type TxBorderBeamThemeColors = ThemeColors

export { sizePresets as borderBeamSizePresets, sizeThemePresets as borderBeamSizeThemePresets }

export interface TxBorderBeamProps extends BorderBeamBaseProps, Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: React.ReactNode
  /** Fired when the fade-in animation completes. */
  onActivate?: () => void
  /** Fired when the fade-out animation completes. */
  onDeactivate?: () => void
}

function readLowBatteryMotion(): boolean {
  return hasDocument()
    ? document.documentElement?.getAttribute('data-low-battery-motion') === '1'
    : false
}

function readDocumentHidden(): boolean {
  return hasDocument() ? Boolean(document.hidden) : false
}

function readWindowFocused(): boolean {
  return hasDocument() && typeof document.hasFocus === 'function'
    ? document.hasFocus()
    : true
}

export const TxBorderBeam = forwardRef<HTMLDivElement, TxBorderBeamProps>((
  {
    size = 'md',
    colorVariant = 'colorful',
    theme = 'dark',
    staticColors = false,
    duration,
    active = true,
    borderRadius,
    brightness,
    saturation,
    hueRange = 30,
    strength = 1,
    onActivate,
    onDeactivate,
    onAnimationEnd,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rawId = useId()
  const id = useMemo(() => `tx-beam-${rawId.replace(/[^\w-]/g, '-')}`, [rawId])

  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const isReducedMotion = useReducedMotion()
  const [systemTheme, setSystemTheme] = useState<'dark' | 'light'>(() => {
    if (hasWindow() && typeof window.matchMedia === 'function')
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    return 'dark'
  })
  const [isActive, setIsActive] = useState(active)
  const [isFading, setIsFading] = useState(false)
  const [isVisible, setIsVisible] = useState(true)
  const [isDocumentHidden, setIsDocumentHidden] = useState(readDocumentHidden)
  const [isWindowFocused, setIsWindowFocused] = useState(readWindowFocused)
  const [isLowBatteryMotion, setIsLowBatteryMotion] = useState(readLowBatteryMotion)
  const [detectedRadius, setDetectedRadius] = useState<number | null>(null)
  const [pulseGlowScale, setPulseGlowScale] = useState({ x: 1, y: 1 })

  useEffect(() => {
    if (active && !isActive && !isFading)
      setIsActive(true)
    else if (!active && isActive && !isFading)
      setIsFading(true)
  }, [active, isActive, isFading])

  const firstContentChild = useCallback((): HTMLElement | null => {
    const el = rootRef.current
    if (!el)
      return null
    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement && child.tagName !== 'STYLE' && !child.hasAttribute('data-beam-bloom'))
        return child
    }
    return null
  }, [])

  const detectRadius = useCallback(() => {
    if (borderRadius != null || !hasWindow())
      return
    const child = firstContentChild()
    if (!child)
      return
    const raw = Number.parseFloat(getComputedStyle(child).borderTopLeftRadius)
    if (!Number.isNaN(raw) && raw > 0)
      setDetectedRadius(raw)
  }, [borderRadius, firstContentChild])

  const measureGlow = useCallback(() => {
    if (size !== 'pulse-outside') {
      setPulseGlowScale(prev => (prev.x === 1 && prev.y === 1 ? prev : { x: 1, y: 1 }))
      return
    }
    const child = firstContentChild()
    if (!child)
      return
    const rect = child.getBoundingClientRect()
    if (!rect.width || !rect.height)
      return
    const clamp = (value: number) => Math.max(0.35, Math.min(4, value))
    const x = +clamp(rect.width / 350).toFixed(3)
    const y = +clamp(rect.height / 140).toFixed(3)
    setPulseGlowScale(prev => (prev.x === x && prev.y === y ? prev : { x, y }))
  }, [size, firstContentChild])

  useEffect(() => {
    const cleanups: Array<() => void> = []

    if (hasWindow() && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      setSystemTheme(mq.matches ? 'dark' : 'light')
      const onThemeChange = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light')
      mq.addEventListener?.('change', onThemeChange)
      cleanups.push(() => mq.removeEventListener?.('change', onThemeChange))
    }

    if (hasDocument() && hasWindow()) {
      const onVisibilityChange = () => {
        setIsDocumentHidden(Boolean(document.hidden))
        if (!document.hidden) {
          if (typeof document.hasFocus === 'function' && !document.hasFocus())
            setIsWindowFocused(false)
          setIsLowBatteryMotion(readLowBatteryMotion())
        }
      }
      const onWindowFocus = () => {
        setIsWindowFocused(true)
        setIsLowBatteryMotion(readLowBatteryMotion())
      }
      const onWindowBlur = () => setIsWindowFocused(false)

      document.addEventListener('visibilitychange', onVisibilityChange)
      window.addEventListener('focus', onWindowFocus)
      window.addEventListener('blur', onWindowBlur)
      cleanups.push(() => {
        document.removeEventListener('visibilitychange', onVisibilityChange)
        window.removeEventListener('focus', onWindowFocus)
        window.removeEventListener('blur', onWindowBlur)
      })

      if (typeof MutationObserver !== 'undefined' && document.documentElement) {
        const lowBatteryMo = new MutationObserver(() => {
          setIsLowBatteryMotion(readLowBatteryMotion())
        })
        lowBatteryMo.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-low-battery-motion'],
        })
        cleanups.push(() => lowBatteryMo.disconnect())
      }
    }

    const root = rootRef.current
    if (root && typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            setIsVisible(entry.isIntersecting)
        },
        { rootMargin: '256px' },
      )
      io.observe(root)
      cleanups.push(() => io.disconnect())
    }

    return () => {
      for (const cleanup of cleanups)
        cleanup()
    }
  }, [])

  useEffect(() => {
    detectRadius()
    measureGlow()

    const root = rootRef.current
    const cleanups: Array<() => void> = []

    if (size === 'pulse-outside' && typeof ResizeObserver !== 'undefined') {
      const child = firstContentChild()
      if (child) {
        const ro = new ResizeObserver(measureGlow)
        ro.observe(child)
        cleanups.push(() => ro.disconnect())
      }
    }

    if (root && typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(() => {
        detectRadius()
        measureGlow()
      })
      mo.observe(root, { childList: true, subtree: false })
      cleanups.push(() => mo.disconnect())
    }

    return () => {
      for (const cleanup of cleanups)
        cleanup()
    }
  }, [detectRadius, firstContentChild, measureGlow, size])

  const resolvedTheme: 'dark' | 'light' = theme === 'auto' ? systemTheme : theme
  const themeConfig = sizeThemePresets[size][resolvedTheme]
  const sizeConfig = sizePresets[size]
  const isPulse = size === 'pulse-inner' || size === 'pulse-outside'

  const finalBorderRadius = borderRadius ?? detectedRadius ?? sizeConfig.borderRadius
  const finalDuration = duration ?? (size === 'line' ? 3.1 : isPulse ? 2.3 : 1.96)
  const finalSaturation = saturation ?? themeConfig.saturation
  const finalBrightness = brightness ?? themeConfig.brightness ?? 1.3
  const finalHueRange = size === 'line' ? Math.min(hueRange, 13) : hueRange
  const finalStaticColors = colorVariant === 'mono' ? true : staticColors

  const cssStyles = useMemo(() => generateBeamCSS({
    id,
    borderRadius: finalBorderRadius,
    borderWidth: sizeConfig.borderWidth,
    duration: finalDuration,
    strokeOpacity: themeConfig.strokeOpacity,
    innerOpacity: themeConfig.innerOpacity,
    bloomOpacity: themeConfig.bloomOpacity,
    innerShadow: themeConfig.innerShadow,
    size,
    colorVariant,
    staticColors: finalStaticColors,
    brightness: finalBrightness,
    saturation: finalSaturation,
    hueRange: finalHueRange,
    theme: resolvedTheme,
    hairlineOpacity: themeConfig.hairlineOpacity,
  }), [
    id,
    finalBorderRadius,
    sizeConfig.borderWidth,
    finalDuration,
    themeConfig.strokeOpacity,
    themeConfig.innerOpacity,
    themeConfig.bloomOpacity,
    themeConfig.innerShadow,
    themeConfig.hairlineOpacity,
    size,
    colorVariant,
    finalStaticColors,
    finalBrightness,
    finalSaturation,
    finalHueRange,
    resolvedTheme,
  ])

  const driverConfig = useMemo(() => (
    isPulse
      ? getPulseDriverConfig(size, resolvedTheme, finalDuration, finalStaticColors, id)
      : null
  ), [isPulse, size, resolvedTheme, finalDuration, finalStaticColors, id])

  const isMotionPaused = !isVisible
    || isDocumentHidden
    || !isWindowFocused
    || isReducedMotion
    || isLowBatteryMotion

  useEffect(() => {
    if (!driverConfig || !(isActive || isFading) || isMotionPaused)
      return
    const el = rootRef.current
    if (!el)
      return
    return registerPulseInstance(el, driverConfig)
  }, [driverConfig, isActive, isFading, isMotionPaused])

  const handleAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    onAnimationEnd?.(event)
    if (event.animationName.includes('fade-out')) {
      setIsActive(false)
      setIsFading(false)
      onDeactivate?.()
    }
    else if (event.animationName.includes('fade-in')) {
      onActivate?.()
    }
  }

  const rootStyle = useMemo<CSSProperties>(() => ({
    '--beam-strength': String(Math.max(0, Math.min(1, strength))),
    ...(size === 'pulse-outside'
      ? {
          '--pulse-glow-sx': String(pulseGlowScale.x),
          '--pulse-glow-sy': String(pulseGlowScale.y),
        }
      : {}),
    ...style,
  } as CSSProperties), [strength, size, pulseGlowScale.x, pulseGlowScale.y, style])

  return (
    <div
      ref={setRootRef}
      {...rest}
      className={cn('tx-border-beam', className)}
      data-beam={id}
      data-active={isActive && !isFading ? '' : undefined}
      data-fading={isFading ? '' : undefined}
      data-paused={isActive && !isFading && isMotionPaused ? '' : undefined}
      style={rootStyle}
      onAnimationEnd={handleAnimationEnd}
    >
      {children}
      <div data-beam-bloom="" aria-hidden="true" />
      <style>{cssStyles}</style>
    </div>
  )
})
TxBorderBeam.displayName = 'TxBorderBeam'
