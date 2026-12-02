import type { CSSProperties, HTMLAttributes, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import type { DataMosaicFrame } from './data-mosaic/engine'
import type { DataMosaicSampler } from './data-mosaic/sources'
import type {
  DataMosaicProps as DataMosaicBaseProps,
  DataMosaicDigits,
  DataMosaicField,
  DataMosaicHandle,
  DataMosaicLabels,
  DataMosaicLayout,
  DataMosaicPalette,
  DataMosaicRampName,
  DataMosaicSampling,
  DataMosaicSource,
  DataMosaicStage,
} from './data-mosaic/types'
import { createFrameLoop, hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { cssVars, useMotionActivity } from './_shared'
import {
  createDataMosaicRuntime,
  dataMosaicReveal,
  MAX_ACCENTS,
  renderDataMosaicFrame,
  resetDataMosaicDigits,
} from './data-mosaic/engine'
import { defaultRampName, parseColor, prefersDarkInk, resolveDataMosaicRamp } from './data-mosaic/palettes'
import { createFieldSampler, createMediaSampler, createSourceSampler } from './data-mosaic/sources'
import { DATA_MOSAIC_DEFAULT_LABELS } from './data-mosaic/types'

export { DATA_MOSAIC_DEFAULT_LABELS }
export type {
  DataMosaicDigits,
  DataMosaicField,
  DataMosaicHandle,
  DataMosaicLabels,
  DataMosaicLayout,
  DataMosaicPalette,
  DataMosaicRampName,
  DataMosaicSampling,
  DataMosaicSource,
  DataMosaicStage,
}

export interface TxDataMosaicProps
  extends DataMosaicBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: ReactNode
  onSplitChange?: (value: number) => void
}

export type DataMosaicProps = TxDataMosaicProps

const SYSTEM_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const FRAME_SLACK = 0.004

function within(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, n))
}

function cssColour(packed: number): string {
  return `rgb(${(packed >> 16) & 255}, ${(packed >> 8) & 255}, ${packed & 255})`
}

function subscribeThemeChange(callback: () => void): () => void {
  const cleanups: (() => void)[] = []
  if (hasDocument() && typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(callback)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    })
    cleanups.push(() => observer.disconnect())
  }
  if (hasWindow() && typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', callback)
      cleanups.push(() => mq.removeEventListener('change', callback))
    }
  }
  return () => {
    for (const stop of cleanups)
      stop()
  }
}

export const TxDataMosaic = forwardRef<DataMosaicHandle, TxDataMosaicProps>((
  {
    source = 'fluid',
    src,
    media,
    field,
    palette,
    stage = 'adaptive',
    cell = 22,
    gap = 2,
    tileRadius = 2.5,
    digits = 'horizontal',
    layout = 'grid',
    shrink = 0,
    threshold = 0.04,
    accents = 0,
    split,
    intro = true,
    cycle = 0,
    speed = 1,
    animated = true,
    paused = false,
    fps = 30,
    aspectRatio,
    radius = 20,
    ariaLabel,
    labels,
    children,
    className,
    style,
    onSplitChange,
    ...rest
  },
  forwardedRef,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const activity = useMotionActivity(rootRef, animated && !paused)

  const [hostDark, setHostDark] = useState(true)
  const [localSplit, setLocalSplit] = useState(() => within(split, 0.5, 0, 1))
  const localSplitRef = useRef(localSplit)
  localSplitRef.current = localSplit

  useEffect(() => {
    if (typeof split === 'number')
      setLocalSplit(prev => within(split, prev, 0, 1))
  }, [split])

  const sampling = useMemo<DataMosaicSampling>(() => {
    if (media || src?.trim())
      return 'image'
    if (field)
      return 'field'
    return source === 'globe' || source === 'bloom' ? source : 'fluid'
  }, [media, src, field, source])

  const isDark = stage === 'obsidian' || hostDark
  const sourceColours = palette === 'source' || (palette === undefined && sampling === 'image')
  const warnedRef = useRef(new Set<string>())
  const warnOnce = useCallback((kind: string, message: string) => {
    if (warnedRef.current.has(kind))
      return
    warnedRef.current.add(kind)
    console.warn(`[TxDataMosaic] ${message}`)
  }, [])

  const ramp = useMemo(
    () => resolveDataMosaicRamp(palette, isDark, defaultRampName(sampling), (color) => {
      warnOnce('palette', `palette colour "${color}" could not be read and is skipped.`)
    }),
    [palette, isDark, sampling, warnOnce],
  )

  const hasSplit = typeof split === 'number'
  const splitPercent = Math.round(localSplit * 100)
  const resolvedLabels = useMemo<DataMosaicLabels>(() => ({
    ...DATA_MOSAIC_DEFAULT_LABELS,
    ...labels,
  }), [labels])
  const computedAriaLabel = ariaLabel ?? resolvedLabels.stage

  const rootStyle: CSSProperties = {
    ...cssVars({
      '--tx-data-mosaic-radius': typeof radius === 'number' ? `${radius}px` : radius,
    }),
    ...(aspectRatio !== undefined ? { aspectRatio: String(aspectRatio) } : {}),
    ...style,
  }

  const runtimeRef = useRef(createDataMosaicRuntime())
  const mediaSamplerRef = useRef(createMediaSampler(() => {
    warnOnce('cors', 'the media refused to be read: serve it from the same origin or with CORS headers.')
  }))
  const stateRef = useRef<{
    sampler: DataMosaicSampler | null
    builtIn: { name: DataMosaicSource, sampler: DataMosaicSampler } | null
    fieldSampler: DataMosaicSampler | null
    currentField: DataMosaicField | undefined
    fieldFailed: boolean
    mediaSource: CanvasImageSource | null
    mediaLive: boolean
    loadedImage: HTMLImageElement | null
    loadedUrl: string
    imageRequest: number
    ctx: CanvasRenderingContext2D | null
    mounted: boolean
    width: number
    height: number
    dpr: number
    elapsed: number
    fieldTime: number
    pending: number
    skipIntro: boolean
    drawnCount: number
    dragId: number | null
  }>({
    sampler: null,
    builtIn: null,
    fieldSampler: null,
    currentField: undefined,
    fieldFailed: false,
    mediaSource: null,
    mediaLive: false,
    loadedImage: null,
    loadedUrl: '',
    imageRequest: 0,
    ctx: null,
    mounted: false,
    width: 320,
    height: 240,
    dpr: 1,
    elapsed: 0,
    fieldTime: 0,
    pending: 0,
    skipIntro: false,
    drawnCount: 0,
    dragId: null,
  })

  const frameRef = useRef<DataMosaicFrame>({
    width: 320,
    height: 240,
    dpr: 1,
    time: 0,
    reveal: 0,
    cell: 22,
    gap: 2,
    tileRadius: 2.5,
    digits: 'horizontal',
    layout: 'grid',
    shrink: 0,
    threshold: 0.04,
    accents: 0,
    split: -1,
    ramp,
    sourceColours: false,
    accentFill: 'rgb(230, 162, 60)',
    accentDarkInk: true,
    inkFill: 'rgb(48, 49, 51)',
    inkDarkInk: false,
    fontFamily: SYSTEM_FONT,
  })

  const propsRef = useRef({
    source,
    src,
    media,
    field,
    stage,
    cell,
    gap,
    tileRadius,
    digits,
    layout,
    shrink,
    threshold,
    accents,
    hasSplit,
    localSplit,
    intro,
    cycle,
    speed,
    animated,
    paused,
    fps,
    sampling,
    ramp,
    sourceColours,
    isDark,
    active: activity.active,
    reduced: activity.reduced,
  })
  propsRef.current = {
    source,
    src,
    media,
    field,
    stage,
    cell,
    gap,
    tileRadius,
    digits,
    layout,
    shrink,
    threshold,
    accents,
    hasSplit,
    localSplit,
    intro,
    cycle,
    speed,
    animated,
    paused,
    fps,
    sampling,
    ramp,
    sourceColours,
    isDark,
    active: activity.active,
    reduced: activity.reduced,
  }

  const frameInterval = useCallback(() => 1 / within(propsRef.current.fps, 30, 8, 60), [])

  const detectHostDark = useCallback(() => {
    if (!hasWindow())
      return
    let node: Element | null = rootRef.current
    while (node) {
      const attr = node.getAttribute('data-theme')
      if (attr === 'dark') {
        setHostDark(true)
        return
      }
      if (attr === 'light') {
        setHostDark(false)
        return
      }
      if (node.classList.contains('dark')) {
        setHostDark(true)
        return
      }
      if (node.classList.contains('light')) {
        setHostDark(false)
        return
      }
      node = node.parentElement
    }
    setHostDark(
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true,
    )
  }, [])

  const readTokens = useCallback(() => {
    const root = rootRef.current
    if (!root || typeof getComputedStyle !== 'function')
      return
    const computed = getComputedStyle(root)
    const pick = (fallback: number, ...names: string[]): number => {
      for (const name of names) {
        const packed = parseColor(computed.getPropertyValue(name))
        if (packed >= 0)
          return packed
      }
      return fallback
    }
    const accent = pick(0xE6A23C, '--tx-data-mosaic-accent', '--tx-color-warning')
    const ink = propsRef.current.stage === 'obsidian'
      ? pick(0xF5F6FA, '--tx-data-mosaic-ink')
      : pick(propsRef.current.isDark ? 0xF5F6FA : 0x303133, '--tx-data-mosaic-ink', '--tx-text-color-primary')
    frameRef.current.accentFill = cssColour(accent)
    frameRef.current.accentDarkInk = prefersDarkInk(accent)
    frameRef.current.inkFill = cssColour(ink)
    frameRef.current.inkDarkInk = prefersDarkInk(ink)
    frameRef.current.fontFamily = computed.fontFamily || SYSTEM_FONT
  }, [])

  const readField = useCallback((x: number, y: number, t: number): number => {
    const st = stateRef.current
    if (!st.currentField || st.fieldFailed)
      return -1
    try {
      return st.currentField(x, y, t)
    }
    catch (error) {
      st.fieldFailed = true
      warnOnce('field', `field threw, so the mosaic is left empty: ${String(error)}`)
      return -1
    }
  }, [warnOnce])

  const syncSampler = useCallback(() => {
    const st = stateRef.current
    const p = propsRef.current
    if (p.sampling === 'image') {
      const live = Boolean(p.media)
      const next = p.media ?? st.loadedImage
      if (next !== st.mediaSource || live !== st.mediaLive) {
        st.mediaSource = next
        st.mediaLive = live
        mediaSamplerRef.current.setSource(next, live)
      }
      st.sampler = mediaSamplerRef.current
    }
    else if (p.sampling === 'field') {
      st.fieldSampler ??= createFieldSampler(readField)
      st.sampler = st.fieldSampler
    }
    else {
      if (st.builtIn?.name !== p.sampling)
        st.builtIn = { name: p.sampling, sampler: createSourceSampler(p.sampling) }
      st.sampler = st.builtIn.sampler
    }
  }, [readField])

  const paint = useCallback(() => {
    const st = stateRef.current
    if (!st.mounted || !st.ctx || !st.sampler)
      return
    const p = propsRef.current
    const reveal = (p.reduced || !p.animated || (p.paused && st.elapsed === 0))
      ? 1
      : dataMosaicReveal(st.elapsed, p.intro && !st.skipIntro, within(p.cycle, 0, 0, 86400))
    if (st.elapsed === 0 && reveal >= 1)
      st.skipIntro = true
    const resolvedCell = within(p.cell, 22, 8, 96)
    const f = frameRef.current
    f.width = st.width
    f.height = st.height
    f.dpr = st.dpr
    f.time = st.fieldTime
    f.reveal = reveal
    f.cell = resolvedCell
    f.gap = within(p.gap, 2, 0, resolvedCell / 3)
    f.tileRadius = within(p.tileRadius, 2.5, 0, resolvedCell / 2)
    f.digits = p.digits
    f.layout = p.layout
    f.shrink = within(p.shrink, 0, 0, 1)
    f.threshold = within(p.threshold, 0.04, 0, 1)
    f.accents = Math.round(within(p.accents, 0, 0, MAX_ACCENTS))
    f.split = p.hasSplit ? p.localSplit : -1
    f.ramp = p.ramp
    f.sourceColours = p.sourceColours
    st.currentField = p.field
    st.drawnCount = renderDataMosaicFrame(st.ctx, runtimeRef.current, st.sampler, f)
  }, [])

  const onFrameRef = useRef<(dt: number) => boolean>(() => false)
  onFrameRef.current = (dt: number) => {
    const st = stateRef.current
    const p = propsRef.current
    if (!st.mounted || !p.active)
      return false
    st.elapsed += dt
    st.fieldTime += dt * within(p.speed, 1, 0, 4)
    st.pending += dt
    const interval = frameInterval()
    if (st.pending + FRAME_SLACK >= interval) {
      st.pending = Math.min(st.pending - interval, interval)
      paint()
    }
    return true
  }

  const loopRef = useRef(createFrameLoop(dt => onFrameRef.current(dt), { firstStep: 0, maxStep: 0.05 }))

  const requestPaint = useCallback(() => {
    const st = stateRef.current
    if (!st.mounted)
      return
    if (loopRef.current.running())
      st.pending = Math.max(st.pending, frameInterval())
    else
      paint()
  }, [frameInterval, paint])

  const refresh = useCallback(() => {
    syncSampler()
    requestPaint()
  }, [syncSampler, requestPaint])

  const needsImage = useCallback(() => {
    const url = propsRef.current.src?.trim() ?? ''
    return url !== '' && url !== stateRef.current.loadedUrl
  }, [])

  const loadImage = useCallback(() => {
    const st = stateRef.current
    const request = ++st.imageRequest
    const url = propsRef.current.src?.trim() ?? ''
    if (!url || typeof Image === 'undefined') {
      st.loadedImage = null
      st.loadedUrl = ''
      refresh()
      return
    }
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      if (request !== st.imageRequest)
        return
      st.loadedImage = image
      st.loadedUrl = url
      refresh()
    }
    image.onerror = () => {
      if (request !== st.imageRequest)
        return
      st.loadedImage = null
      st.loadedUrl = ''
      warnOnce('image', `could not load "${url}"; an image from another origin also needs CORS headers.`)
      refresh()
    }
    image.src = url
  }, [refresh, warnOnce])

  const measure = useCallback(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    const st = stateRef.current
    if (!root || !canvas || !hasWindow())
      return
    st.dpr = Math.min(2, window.devicePixelRatio || 1)
    st.width = Math.max(80, Math.round(root.clientWidth || st.width))
    st.height = Math.max(80, Math.round(root.clientHeight || st.height))
    const backingW = Math.max(1, Math.round(st.width * st.dpr))
    const backingH = Math.max(1, Math.round(st.height * st.dpr))
    if (canvas.width !== backingW)
      canvas.width = backingW
    if (canvas.height !== backingH)
      canvas.height = backingH
    paint()
  }, [paint])

  const syncLoop = useCallback(() => {
    const st = stateRef.current
    if (!st.mounted)
      return
    if (propsRef.current.active) {
      if (!loopRef.current.running())
        st.pending = frameInterval()
      loopRef.current.start()
    }
    else {
      loopRef.current.stop()
      paint()
    }
  }, [frameInterval, paint])

  useEffect(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    const st = stateRef.current
    if (!root || !canvas || !hasWindow())
      return
    st.mounted = true
    st.ctx = canvas.getContext('2d')
    detectHostDark()
    readTokens()
    const stopTheme = subscribeThemeChange(() => {
      detectHostDark()
      readTokens()
      requestPaint()
    })
    let resizeObserver: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(measure)
      resizeObserver.observe(root)
    }
    syncSampler()
    measure()
    if (needsImage())
      loadImage()
    if (hasDocument()) {
      document.fonts?.ready.then(() => {
        if (!st.mounted)
          return
        resetDataMosaicDigits(runtimeRef.current)
        requestPaint()
      }, () => {})
    }
    syncLoop()

    return () => {
      st.mounted = false
      loopRef.current.stop()
      resizeObserver?.disconnect()
      stopTheme()
      st.dragId = null
      st.imageRequest += 1
    }
  }, [detectHostDark, readTokens, requestPaint, measure, syncSampler, needsImage, loadImage, syncLoop])

  useEffect(() => {
    if (stateRef.current.mounted)
      loadImage()
  }, [src, loadImage])

  useEffect(() => {
    stateRef.current.fieldFailed = false
    if (stateRef.current.mounted)
      refresh()
  }, [media, field, sampling, refresh])

  useEffect(() => {
    requestPaint()
  }, [
    cell,
    gap,
    tileRadius,
    digits,
    layout,
    shrink,
    threshold,
    accents,
    cycle,
    intro,
    animated,
    paused,
    hasSplit,
    localSplit,
    ramp,
    sourceColours,
    requestPaint,
  ])

  useEffect(() => {
    readTokens()
    requestPaint()
  }, [stage, isDark, readTokens, requestPaint])

  useEffect(() => {
    syncLoop()
  }, [activity.active, activity.reduced, syncLoop])

  const setSplitValue = useCallback((value: number) => {
    const next = Math.round(within(value, localSplitRef.current, 0, 1) * 1000) / 1000
    if (next === localSplitRef.current)
      return
    localSplitRef.current = next
    setLocalSplit(next)
    onSplitChange?.(next)
  }, [onSplitChange])

  const followPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (rect && rect.width > 0)
      setSplitValue((event.clientX - rect.left) / rect.width)
  }

  const handleDividerPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0)
      return
    stateRef.current.dragId = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    followPointer(event)
  }

  const handleDividerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId === stateRef.current.dragId)
      followPointer(event)
  }

  const handleDividerPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== stateRef.current.dragId)
      return
    stateRef.current.dragId = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const handleDividerKeydown = (event: KeyboardEvent<HTMLDivElement>) => {
    const value = localSplitRef.current
    let next: number
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = value - 0.01
        break
      case 'ArrowRight':
      case 'ArrowUp':
        next = value + 0.01
        break
      case 'PageDown':
        next = value - 0.1
        break
      case 'PageUp':
        next = value + 0.1
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = 1
        break
      default:
        return
    }
    event.preventDefault()
    setSplitValue(next)
  }

  const replay = useCallback(() => {
    const st = stateRef.current
    st.elapsed = 0
    st.skipIntro = false
    st.pending = frameInterval()
    requestPaint()
  }, [frameInterval, requestPaint])

  const rebuild = useCallback(() => {
    const st = stateRef.current
    if (!st.mounted)
      return
    readTokens()
    resetDataMosaicDigits(runtimeRef.current)
    st.mediaSource = null
    syncSampler()
    if (needsImage())
      loadImage()
    measure()
  }, [readTokens, syncSampler, needsImage, loadImage, measure])

  useImperativeHandle(forwardedRef, () => ({
    replay,
    rebuild,
    get count() {
      return stateRef.current.drawnCount
    },
  }), [replay, rebuild])

  return (
    <div
      ref={rootRef}
      className={cn('tx-data-mosaic', `tx-data-mosaic--${stage}`, className)}
      style={rootStyle}
      data-source={sampling}
      data-stage={stage}
      data-layout={layout}
      data-motion-active={String(activity.active)}
      {...rest}
    >
      <canvas
        ref={canvasRef}
        className="tx-data-mosaic__canvas"
        role="img"
        aria-label={computedAriaLabel}
      />
      {children && <div className="tx-data-mosaic__overlay">{children}</div>}
      {hasSplit && (
        <div
          className="tx-data-mosaic__divider"
          role="slider"
          tabIndex={0}
          aria-label={resolvedLabels.split}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={splitPercent}
          aria-valuetext={`${splitPercent}%`}
          style={{ left: `${localSplit * 100}%` }}
          onPointerDown={handleDividerPointerDown}
          onPointerMove={handleDividerPointerMove}
          onPointerUp={handleDividerPointerEnd}
          onPointerCancel={handleDividerPointerEnd}
          onLostPointerCapture={handleDividerPointerEnd}
          onKeyDown={handleDividerKeydown}
        />
      )}
    </div>
  )
})

TxDataMosaic.displayName = 'TxDataMosaic'
export const DataMosaic = TxDataMosaic
export default TxDataMosaic
