import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { Cycle, CycleEvent, CycleOptions, CyclePhase } from './image-generation/engine/cycle'
import type { SampledPalette } from './image-generation/engine/palette'
import type { CreateInstanceOptions, Instance } from './image-generation/engine/renderer'
import type { CreateRevealOptions, RevealStartOptions, RevealState } from './image-generation/engine/reveal'
import type { EaseFn } from './image-generation/engine/tween'
import type {
  EasingKey,
  MaskShape,
  MosaicConfig,
  Preset,
  PresetMode,
  PresetName,
  PresetTheme,
  RevealConfig,
} from './image-generation/presets'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { createCycle } from './image-generation/engine/cycle'
import { samplePaletteFromCanvas } from './image-generation/engine/palette'
import {
  createInstance,
  destroyInstance,
  effectiveCardBg,
  getFrameRate,
  getMaxDpr,
  IMAGE_FRAGMENT_SHADER,
  renderInstanceOnce,
  setFrameRate,
  setInstanceCardBg,
  setInstanceColors,
  setInstancePaused,
  setInstancePixelScale,
  setInstancePreset,
  setInstanceSpeed,
  setInstanceStrength,
  setInstanceVisible,
  setMaxDpr,
  setSharedFragmentShader,
  updateInstanceSize,
} from './image-generation/engine/renderer'
import { createReveal, loadImage, pickRandomImage } from './image-generation/engine/reveal'
import { ease } from './image-generation/engine/tween'
import { hexToRgb, parseCssColor, PRESETS } from './image-generation/presets'

export {
  createCycle,
  createReveal,
  ease,
  effectiveCardBg,
  getFrameRate,
  getMaxDpr,
  IMAGE_FRAGMENT_SHADER,
  createInstance as imageGenerationCreateInstance,
  destroyInstance as imageGenerationDestroyInstance,
  hexToRgb as imageGenerationHexToRgb,
  PRESETS as imageGenerationPresets,
  loadImage,
  parseCssColor,
  pickRandomImage,
  samplePaletteFromCanvas,
  setFrameRate,
  setInstanceCardBg,
  setInstanceColors,
  setInstancePaused,
  setInstancePreset,
  setInstanceStrength,
  setInstanceVisible,
  setMaxDpr,
  setSharedFragmentShader,
  updateInstanceSize,
}

export type {
  CreateInstanceOptions,
  CreateRevealOptions,
  Cycle,
  CycleEvent,
  CycleOptions,
  CyclePhase,
  EaseFn,
  EasingKey as ImageGenerationEasingKey,
  Instance as ImageGenerationInstance,
  MaskShape as ImageGenerationMaskShape,
  Preset as ImageGenerationPresetConfig,
  PresetMode as ImageGenerationPresetMode,
  PresetName as ImageGenerationPresetName,
  PresetTheme as ImageGenerationPresetTheme,
  MosaicConfig,
  RevealConfig,
  RevealStartOptions,
  RevealState,
  SampledPalette,
}

export type TxImageGenerationTheme = 'auto' | 'dark' | 'light'
export type TxImageGenerationPreset = PresetName
export type TxImageGenerationCycleEvent = CycleEvent
export type TxImageGenerationCycleHandler = (event: CycleEvent) => void

export interface TxImageGenerationHandle {
  readonly element: HTMLDivElement | null
  triggerReveal: (opts?: { hold?: 'auto' | 'manual' }) => void
  triggerHide: () => void
  triggerRegenerate: (opts?: {
    durationMs?: number
    tintFromImage?: boolean
    autoReveal?: boolean
  }) => void
  isImageActive: () => boolean
}

export interface TxImageGenerationProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  preset?: TxImageGenerationPreset
  theme?: TxImageGenerationTheme
  strength?: number
  speed?: number
  pixelScale?: number
  cardBg?: string
  colors?: Array<string | null | undefined>
  images?: string | string[]
  autoReveal?: boolean
  revealDelayRange?: [number, number]
  revealInitialDelay?: number | [number, number]
  revealHoldMs?: number | [number, number]
  revealFadeOutMs?: number
  borderRadius?: number
  paused?: boolean
  fragmentShader?: string
  excludeSrcs?: () => string[] | Set<string> | null | undefined
  onCycle?: TxImageGenerationCycleHandler
  children?: ReactNode
}

const PIXEL_CHURN_PRESETS = ['pixels-mechanic', 'pixels-organic'] as const
type PixelChurnPreset = (typeof PIXEL_CHURN_PRESETS)[number]

function isPixelChurnPreset(name: TxImageGenerationPreset): name is PixelChurnPreset {
  return (PIXEL_CHURN_PRESETS as readonly string[]).includes(name)
}

function detectTheme(): 'dark' | 'light' {
  if (!hasDocument())
    return 'dark'
  const html = document.documentElement
  const dataTheme = html.getAttribute('data-theme')
  if (dataTheme === 'dark' || dataTheme === 'light')
    return dataTheme
  if (html.classList.contains('dark'))
    return 'dark'
  if (html.classList.contains('light'))
    return 'light'
  const colorScheme = html.style.colorScheme || (hasWindow() ? getComputedStyle(html).colorScheme : '')
  if (colorScheme === 'dark')
    return 'dark'
  if (colorScheme === 'light')
    return 'light'
  if (hasWindow() && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  return 'dark'
}

function useResolvedTheme(theme: TxImageGenerationTheme): 'dark' | 'light' {
  const [resolved, setResolved] = useState<'dark' | 'light'>(() => (theme !== 'auto' ? theme : detectTheme()))

  useEffect(() => {
    if (theme !== 'auto') {
      setResolved(theme)
      return
    }
    if (!hasWindow())
      return
    const update = () => setResolved(detectTheme())
    update()

    const mql = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
    mql?.addEventListener?.('change', update)

    let mo: MutationObserver | null = null
    if (hasDocument() && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(update)
      mo.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      })
    }

    return () => {
      mql?.removeEventListener?.('change', update)
      mo?.disconnect()
    }
  }, [theme])

  return resolved
}

function normaliseImages(input: string | string[] | undefined): string[] {
  if (!input)
    return []
  return typeof input === 'string' ? [input] : input.slice()
}

export const TxImageGeneration = forwardRef<TxImageGenerationHandle, TxImageGenerationProps>((
  {
    preset = 'pixels-organic',
    theme = 'auto',
    strength = 1,
    speed = 1,
    pixelScale = 1,
    cardBg: cardBgProp,
    colors,
    images,
    autoReveal = false,
    revealDelayRange = [2, 4],
    revealInitialDelay,
    revealHoldMs = 2000,
    revealFadeOutMs = 300,
    borderRadius,
    paused = false,
    fragmentShader,
    excludeSrcs,
    onCycle,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const shaderCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const instanceRef = useRef<Instance | null>(null)
  const cycleRef = useRef<Cycle | null>(null)

  const [regenTint, setRegenTint] = useState<SampledPalette | null>(null)
  const [regenPresetName, setRegenPresetName] = useState<TxImageGenerationPreset | null>(null)

  const resolvedTheme = useResolvedTheme(theme)
  const presetMode = PRESETS[preset].modes[resolvedTheme]
  const cardBg = cardBgProp ?? presetMode.cardBg
  const imagesArr = useMemo(() => normaliseImages(images), [images])

  const initialDelayMsRef = useRef<number | undefined>(undefined)
  if (initialDelayMsRef.current === undefined && revealInitialDelay != null) {
    if (typeof revealInitialDelay === 'number') {
      initialDelayMsRef.current = Math.max(0, revealInitialDelay) * 1000
    }
    else {
      const [min, max] = revealInitialDelay
      const lo = Math.max(0, Math.min(min, max))
      const hi = Math.max(0, Math.max(min, max))
      initialDelayMsRef.current = (lo + Math.random() * (hi - lo)) * 1000
    }
  }

  const latestRef = useRef({
    preset,
    resolvedTheme,
    presetMode,
    paused,
    borderRadius,
    excludeSrcs,
    onCycle,
    fragmentShader,
  })
  latestRef.current = {
    preset,
    resolvedTheme,
    presetMode,
    paused,
    borderRadius,
    excludeSrcs,
    onCycle,
    fragmentShader,
  }

  const triggerRegenerate = useCallback((opts?: {
    durationMs?: number
    tintFromImage?: boolean
    autoReveal?: boolean
  }) => {
    const activeCycle = cycleRef.current
    const cur = latestRef.current
    if (!activeCycle || cur.paused)
      return
    const phase = activeCycle.getPhase()
    if (phase !== 'reveal' && phase !== 'visible')
      return

    const churnName = isPixelChurnPreset(cur.preset)
      ? null
      : PIXEL_CHURN_PRESETS[Math.floor(Math.random() * PIXEL_CHURN_PRESETS.length)]!

    if (opts?.tintFromImage ?? true) {
      const overlay = overlayCanvasRef.current
      if (overlay) {
        const churnColors = churnName
          ? PRESETS[churnName].modes[cur.resolvedTheme].colors
          : cur.presetMode.colors
        const sampled = samplePaletteFromCanvas(overlay, churnColors)
        if (sampled)
          setRegenTint(sampled)
      }
    }
    if (churnName)
      setRegenPresetName(churnName)
    const shouldAutoReveal = opts?.autoReveal ?? true
    activeCycle.triggerBoil(
      shouldAutoReveal ? { autoRevealAfterMs: opts?.durationMs ?? 4000 } : undefined,
    )
  }, [])

  useImperativeHandle(ref, () => ({
    get element() {
      return rootRef.current
    },
    triggerReveal(opts) {
      cycleRef.current?.triggerOnce(opts)
    },
    triggerHide() {
      cycleRef.current?.triggerHide()
    },
    triggerRegenerate,
    isImageActive() {
      const phase = cycleRef.current?.getPhase() ?? 'idle'
      return phase === 'reveal' || phase === 'visible' || phase === 'hide'
    },
  }), [triggerRegenerate])

  useEffect(() => {
    const root = rootRef.current
    const shader = shaderCanvasRef.current
    const overlay = overlayCanvasRef.current
    if (!root || !shader || !overlay)
      return

    const measure = () => {
      const rect = root.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width || 220))
      const h = Math.max(1, Math.round(rect.height || 220))
      let r = 0
      if (typeof latestRef.current.borderRadius === 'number') {
        r = latestRef.current.borderRadius
      }
      else if (hasWindow()) {
        const childEl = contentRef.current?.firstElementChild as HTMLElement | null
        if (childEl) {
          const parsed = Number.parseFloat(getComputedStyle(childEl).borderTopLeftRadius)
          if (Number.isFinite(parsed) && parsed > 0)
            r = parsed
        }
        if (r === 0) {
          const parsed = Number.parseFloat(getComputedStyle(root).borderTopLeftRadius)
          if (Number.isFinite(parsed) && parsed > 0)
            r = parsed
        }
      }
      return { w, h, r }
    }

    const initial = measure()
    const inst = createInstance({
      canvas: shader,
      cssWidth: initial.w,
      cssHeight: initial.h,
      preset: presetMode,
      strength,
      speed,
      cardBg: cardBgProp ?? null,
      pixelScale,
    })
    instanceRef.current = inst
    inst.canvas.style.opacity = String(Math.max(0, Math.min(1, strength)))

    const reveal = createReveal({
      canvas: overlay,
      cssWidth: initial.w,
      cssHeight: initial.h,
      shaderCanvas: shader,
    })
    inst.reveal = reveal

    const cyc = createCycle({
      reveal,
      images: imagesArr,
      delayRange: revealDelayRange,
      holdMs: revealHoldMs,
      fadeOutMs: revealFadeOutMs,
      initialDelayMs: initialDelayMsRef.current,
      onPhase: (event) => {
        if (event.phase === 'visible') {
          setRegenTint(null)
          setRegenPresetName(null)
        }
        latestRef.current.onCycle?.(event)
      },
      excludeSrcs: () => latestRef.current.excludeSrcs?.() ?? null,
    })
    cycleRef.current = cyc

    setInstancePaused(inst, paused)
    if (fragmentShader)
      setSharedFragmentShader(fragmentShader)
    if (paused) {
      inst.accumulatedTime = 0
      renderInstanceOnce(inst)
    }
    cyc.setPaused(paused)
    if (autoReveal)
      cyc.start()

    root.style.setProperty('--image-gen-radius', `${initial.r}px`)
    root.style.borderRadius = `${initial.r}px`

    let resizeRaf = 0
    let lastW = initial.w
    let lastH = initial.h
    let lastR = initial.r
    const applyMeasure = () => {
      resizeRaf = 0
      const i = instanceRef.current
      if (!i)
        return
      const next = measure()
      if (next.w !== lastW || next.h !== lastH) {
        updateInstanceSize(i, next.w, next.h)
        lastW = next.w
        lastH = next.h
      }
      if (next.r !== lastR) {
        root.style.setProperty('--image-gen-radius', `${next.r}px`)
        root.style.borderRadius = `${next.r}px`
        lastR = next.r
      }
    }
    const scheduleMeasure = () => {
      if (resizeRaf !== 0 || typeof requestAnimationFrame !== 'function')
        return
      resizeRaf = requestAnimationFrame(applyMeasure)
    }

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleMeasure)
      ro.observe(root)
      const childEl = contentRef.current?.firstElementChild as HTMLElement | null
      if (childEl)
        ro.observe(childEl)
    }

    let mo: MutationObserver | null = null
    const childEl = contentRef.current?.firstElementChild as HTMLElement | null
    if (childEl && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(scheduleMeasure)
      mo.observe(childEl, { attributes: true, attributeFilter: ['class', 'style'] })
    }

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const i = instanceRef.current
          if (!i)
            return
          for (const e of entries)
            setInstanceVisible(i, e.isIntersecting)
        },
        { rootMargin: '64px' },
      )
      io.observe(root)
    }

    return () => {
      ro?.disconnect()
      mo?.disconnect()
      io?.disconnect()
      if (resizeRaf !== 0 && typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(resizeRaf)
      cyc.dispose()
      cycleRef.current = null
      reveal.dispose()
      destroyInstance(inst)
      instanceRef.current = null
      if (latestRef.current.fragmentShader)
        setSharedFragmentShader(null)
    }
    // Mount-only lifecycle; subsequent updates sync via effects below.
  }, [])

  useEffect(() => {
    const i = instanceRef.current
    if (!i)
      return
    const effectiveMode = regenPresetName
      ? PRESETS[regenPresetName].modes[resolvedTheme]
      : presetMode
    setInstancePreset(i, effectiveMode)
    renderInstanceOnce(i)
  }, [presetMode, regenPresetName, resolvedTheme])

  useEffect(() => {
    const i = instanceRef.current
    if (!i)
      return
    setInstanceCardBg(i, regenTint?.cardBg ?? cardBgProp ?? null)
    renderInstanceOnce(i)
  }, [cardBgProp, regenTint])

  useEffect(() => {
    const i = instanceRef.current
    if (!i)
      return
    setInstanceColors(i, regenTint?.colors ?? colors ?? null)
    renderInstanceOnce(i)
  }, [colors, regenTint])

  useEffect(() => {
    const i = instanceRef.current
    if (!i)
      return
    setInstanceStrength(i, strength)
    i.canvas.style.opacity = String(Math.max(0, Math.min(1, strength)))
  }, [strength])

  useEffect(() => {
    const i = instanceRef.current
    if (i)
      setInstanceSpeed(i, speed)
  }, [speed])

  useEffect(() => {
    const i = instanceRef.current
    if (!i)
      return
    setInstancePixelScale(i, pixelScale)
    renderInstanceOnce(i)
  }, [pixelScale])

  useEffect(() => {
    setSharedFragmentShader(fragmentShader ?? null)
    const i = instanceRef.current
    if (i && paused)
      renderInstanceOnce(i)
  }, [fragmentShader, paused])

  useEffect(() => {
    const i = instanceRef.current
    if (i)
      setInstancePaused(i, paused)
    cycleRef.current?.setPaused(paused)
  }, [paused])

  useEffect(() => {
    cycleRef.current?.setImages(imagesArr)
  }, [imagesArr])

  useEffect(() => {
    cycleRef.current?.setOptions({
      delayRange: revealDelayRange,
      holdMs: revealHoldMs,
      fadeOutMs: revealFadeOutMs,
    })
  }, [revealDelayRange, revealHoldMs, revealFadeOutMs])

  useEffect(() => {
    const c = cycleRef.current
    if (!c)
      return
    if (autoReveal)
      c.start()
    else
      c.stop()
  }, [autoReveal])

  return (
    <div
      ref={rootRef}
      {...rest}
      className={cn('tx-image-generation', 'image-gen-root', className)}
      data-preset={preset}
      data-theme={resolvedTheme}
      data-paused={paused ? 'true' : undefined}
      style={{ background: regenTint?.cardBg ?? cardBg, ...style } as CSSProperties}
    >
      <canvas ref={shaderCanvasRef} className="image-gen-shader" aria-hidden="true" />
      <canvas ref={overlayCanvasRef} className="image-gen-overlay" aria-hidden="true" />
      <div ref={contentRef} className="image-gen-child">
        {children}
      </div>
    </div>
  )
})
TxImageGeneration.displayName = 'TxImageGeneration'
