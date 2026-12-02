import type { AnimationEvent, CSSProperties, HTMLAttributes } from 'react'
import type { DitherConfig, DitherController, MoodWeights } from './border-beam/dither'
import type {
  BorderBeamProps as BorderBeamBaseProps,
  BorderBeamColorVariant,
  BorderBeamLook,
  BorderBeamMood,
  BorderBeamSize,
  BorderBeamSuccess,
  BorderBeamSuccessController,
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
export type TxBorderBeamLook = BorderBeamLook
export type TxBorderBeamMood = BorderBeamMood
export type TxBorderBeamSuccess = BorderBeamSuccess
export type TxBorderBeamSuccessController = BorderBeamSuccessController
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

function resolveMoodWeights(mood: BorderBeamMood | undefined): MoodWeights {
  const name = mood && typeof mood === 'object' ? mood.mood : mood
  const raw = mood && typeof mood === 'object' && typeof mood.reaction === 'number' ? mood.reaction : 1
  const amount = Math.max(0, Math.min(1, raw))
  if (name === 'frustrated')
    return { confused: 0, frustrated: amount }
  if (name === 'confused' || name === 'lost')
    return { confused: amount, frustrated: 0 }
  return { confused: 0, frustrated: 0 }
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
    look = 'glow',
    mood,
    done = false,
    success = null,
    colorVariant = 'colorful',
    theme = 'dark',
    staticColors = false,
    duration,
    active = true,
    borderRadius,
    brightness,
    saturation,
    glowSize = 1,
    hueRange = 30,
    strength = 1,
    css,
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

  const isDither = look === 'dither'
  const wantActive = active && (isDither || !done)

  const isReducedMotion = useReducedMotion()
  const [systemTheme, setSystemTheme] = useState<'dark' | 'light'>(() => {
    if (hasWindow() && typeof window.matchMedia === 'function')
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    return 'dark'
  })
  const [isActive, setIsActive] = useState(wantActive)
  const [isFading, setIsFading] = useState(false)
  const [isVisible, setIsVisible] = useState(true)
  const [isDocumentHidden, setIsDocumentHidden] = useState(readDocumentHidden)
  const [isWindowFocused, setIsWindowFocused] = useState(readWindowFocused)
  const [isLowBatteryMotion, setIsLowBatteryMotion] = useState(readLowBatteryMotion)
  const [detectedRadius, setDetectedRadius] = useState<number | null>(null)
  const [pulseGlowScale, setPulseGlowScale] = useState({ x: 1, y: 1 })

  useEffect(() => {
    if (wantActive && !isActive && !isFading)
      setIsActive(true)
    else if (!wantActive && isActive && !isFading)
      setIsFading(true)
  }, [wantActive, isActive, isFading])

  useEffect(() => {
    if (!isDither || !isFading)
      return
    setIsActive(false)
    setIsFading(false)
    onDeactivate?.()
  }, [isDither, isFading, onDeactivate])

  const firstContentChild = useCallback((): HTMLElement | null => {
    const el = rootRef.current
    if (!el)
      return null
    for (const child of Array.from(el.children)) {
      if (
        child instanceof HTMLElement
        && child.tagName !== 'STYLE'
        && !child.hasAttribute('data-beam-bloom')
        && !child.hasAttribute('data-beam-dither')
      ) {
        return child
      }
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

  useEffect(() => {
    detectRadius()
    const el = rootRef.current
    if (!el || typeof MutationObserver === 'undefined')
      return
    const mo = new MutationObserver(detectRadius)
    mo.observe(el, { childList: true, subtree: false })
    return () => mo.disconnect()
  }, [detectRadius])

  useEffect(() => {
    if (size !== 'pulse-outside') {
      setPulseGlowScale({ x: 1, y: 1 })
      return
    }
    const measure = () => {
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
    }
    measure()
    if (typeof ResizeObserver === 'undefined')
      return
    const child = firstContentChild()
    if (!child)
      return
    const ro = new ResizeObserver(measure)
    ro.observe(child)
    return () => ro.disconnect()
  }, [size, firstContentChild])

  useEffect(() => {
    if (!hasWindow() || !hasDocument())
      return
    const cleanups: Array<() => void> = []

    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      setSystemTheme(mq.matches ? 'dark' : 'light')
      const onScheme = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light')
      mq.addEventListener?.('change', onScheme)
      cleanups.push(() => mq.removeEventListener?.('change', onScheme))
    }

    const onVis = () => setIsDocumentHidden(Boolean(document.hidden))
    const onFocus = () => {
      setIsWindowFocused(true)
      setIsLowBatteryMotion(readLowBatteryMotion())
    }
    const onBlur = () => setIsWindowFocused(false)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    })

    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      const mo = new MutationObserver(() => setIsLowBatteryMotion(readLowBatteryMotion()))
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-low-battery-motion'] })
      cleanups.push(() => mo.disconnect())
    }

    if (typeof IntersectionObserver !== 'undefined' && rootRef.current) {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) setIsVisible(entry.isIntersecting)
        },
        { rootMargin: '256px' },
      )
      io.observe(rootRef.current)
      cleanups.push(() => io.disconnect())
    }

    return () => {
      for (const fn of cleanups) fn()
    }
  }, [])

  const resolvedTheme = theme === 'auto' ? systemTheme : theme
  const themeConfig = sizeThemePresets[size][resolvedTheme]
  const sizeConfig = sizePresets[size]
  const isPulse = size === 'pulse-inner' || size === 'pulse-outside'

  const finalBorderRadius = borderRadius ?? detectedRadius ?? sizeConfig.borderRadius
  const finalDuration = duration ?? (size === 'line' ? 3.1 : isPulse ? 2.3 : 1.96)
  const finalSaturation = saturation ?? themeConfig.saturation
  const finalBrightness = brightness ?? themeConfig.brightness ?? 1.3
  const finalHueRange = size === 'line' ? Math.min(hueRange, 13) : hueRange
  const finalStaticColors = colorVariant === 'mono' ? true : staticColors

  const cssStyles = useMemo(() => {
    const smLayout = size === 'sm' ? `:where([data-beam="${id}"]) {\n  display: inline-block;\n  max-width: 100%;\n}\n` : ''
    const base = isDither
      ? `${smLayout}[data-beam="${id}"] {\n  position: relative;\n  border-radius: ${finalBorderRadius}px;\n  isolation: isolate;\n  overflow: ${size === 'pulse-outside' || success ? 'visible' : 'hidden'};\n}`
      : generateBeamCSS({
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
          glowSize,
        })
    return css ? `${base}\n${css.split('{id}').join(id)}` : base
  }, [
    isDither,
    success,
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
    glowSize,
    css,
  ])

  const driverConfig = useMemo(
    () => (isPulse && !isDither
      ? getPulseDriverConfig(size, resolvedTheme, finalDuration, finalHueRange, finalStaticColors, id)
      : null),
    [isPulse, isDither, size, resolvedTheme, finalDuration, finalHueRange, finalStaticColors, id],
  )

  const isMotionPaused
    = !isVisible
      || isDocumentHidden
      || !isWindowFocused
      || isReducedMotion
      || isLowBatteryMotion

  useEffect(() => {
    if (!driverConfig || !(isActive || isFading) || isMotionPaused || !rootRef.current)
      return
    return registerPulseInstance(rootRef.current, driverConfig)
  }, [driverConfig, isActive, isFading, isMotionPaused])

  // Dither canvas controller lifecycle
  const ditherRef = useRef<DitherController | null>(null)
  const ditherConfig: DitherConfig = useMemo(() => ({
    size,
    theme: resolvedTheme,
    colorVariant,
    strength,
    duration,
    done,
    success,
  }), [size, resolvedTheme, colorVariant, strength, duration, done, success])
  const ditherConfigRef = useRef(ditherConfig)
  ditherConfigRef.current = ditherConfig

  const moodWeights = useMemo(() => resolveMoodWeights(mood), [mood])
  const moodWeightsRef = useRef(moodWeights)
  moodWeightsRef.current = moodWeights
  const pausedRef = useRef(isMotionPaused)
  pausedRef.current = isMotionPaused
  const onActivateRef = useRef(onActivate)
  onActivateRef.current = onActivate

  const ditherOn = isDither && isActive && !isFading

  useEffect(() => {
    if (!ditherOn || !rootRef.current)
      return
    const el = rootRef.current
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    import('./border-beam/dither').then(({ createDither }) => {
      if (cancelled)
        return
      ditherRef.current = createDither(el, ditherConfigRef.current, moodWeightsRef.current, pausedRef.current)
      timer = setTimeout(() => {
        if (!cancelled)
          onActivateRef.current?.()
      }, 600)
    })
    return () => {
      cancelled = true
      if (timer !== undefined)
        clearTimeout(timer)
      ditherRef.current?.destroy()
      ditherRef.current = null
    }
  }, [ditherOn])

  useEffect(() => {
    ditherRef.current?.update(ditherConfig)
  }, [ditherConfig])

  useEffect(() => {
    ditherRef.current?.setMood(moodWeights)
  }, [moodWeights.confused, moodWeights.frustrated])

  useEffect(() => {
    ditherRef.current?.setPaused(isMotionPaused)
  }, [isMotionPaused])

  const handleAnimationEnd = useCallback((e: AnimationEvent<HTMLDivElement>) => {
    if (e.animationName.includes('fade-out')) {
      setIsActive(false)
      setIsFading(false)
      onDeactivate?.()
    }
    else if (e.animationName.includes('fade-in')) {
      onActivate?.()
    }
    onAnimationEnd?.(e)
  }, [onActivate, onDeactivate, onAnimationEnd])

  const rootStyle = useMemo<CSSProperties>(() => ({
    ...style,
    '--beam-strength': String(Math.max(0, Math.min(1, strength))),
    ...(size === 'pulse-outside'
      ? {
          '--pulse-glow-sx': String(pulseGlowScale.x),
          '--pulse-glow-sy': String(pulseGlowScale.y),
        }
      : {}),
  } as CSSProperties), [style, strength, size, pulseGlowScale])

  return (
    <div
      {...rest}
      ref={setRootRef}
      className={cn(className)}
      data-beam={id}
      data-look={isDither ? 'dither' : undefined}
      data-active={isActive && !isFading ? '' : undefined}
      data-fading={isFading ? '' : undefined}
      data-paused={isActive && !isFading && isMotionPaused ? '' : undefined}
      style={rootStyle}
      onAnimationEnd={handleAnimationEnd}
    >
      {children}
      {!isDither && <div data-beam-bloom="" />}
      <style>{cssStyles}</style>
    </div>
  )
})

TxBorderBeam.displayName = 'TxBorderBeam'
export default TxBorderBeam
