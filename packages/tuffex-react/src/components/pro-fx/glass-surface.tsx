import type { CSSProperties, HTMLAttributes } from 'react'
import { hasDocument, hasNavigator, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { useGlassLens } from './glass-lens/use-glass-lens'

export type TxGlassSurfaceEngine = 'classic' | 'lens'
export type TxGlassSurfaceChannel = 'R' | 'G' | 'B'
export type TxGlassSurfaceProfile = 'squircle' | 'circle'
export type TxGlassSurfaceBlendMode
  = | 'normal'
    | 'multiply'
    | 'screen'
    | 'overlay'
    | 'darken'
    | 'lighten'
    | 'color-dodge'
    | 'color-burn'
    | 'hard-light'
    | 'soft-light'
    | 'difference'
    | 'exclusion'
    | 'hue'
    | 'saturation'
    | 'color'
    | 'luminosity'
    | 'plus-darker'
    | 'plus-lighter'

export interface TxGlassSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  width?: string | number
  height?: string | number
  borderRadius?: number
  /** `classic` displacement-ramp glass or `lens` convex bezel refraction. @default 'classic' */
  engine?: TxGlassSurfaceEngine
  borderWidth?: number
  brightness?: number
  opacity?: number
  blur?: number
  displace?: number
  backgroundOpacity?: number
  /** @default 1 for `classic`, 1.5 for `lens` */
  saturation?: number
  distortionScale?: number
  redOffset?: number
  greenOffset?: number
  blueOffset?: number
  xChannel?: TxGlassSurfaceChannel
  yChannel?: TxGlassSurfaceChannel
  mixBlendMode?: TxGlassSurfaceBlendMode
  /** `lens`: refracting rim width, px. */
  bezel?: number
  /** `lens`: glass depth, px. */
  thickness?: number
  /** `lens`: index of refraction, 1 to 3. @default 1.5 */
  ior?: number
  /** `lens`: refraction scale. @default 1 */
  refraction?: number
  /** `lens`: center magnification. @default 1 */
  zoom?: number
  /** `lens`: bezel cross-section. @default 'squircle' */
  profile?: TxGlassSurfaceProfile
  /** `lens`: highlight strength along the edge. @default 1 */
  rimLight?: number
  /** `lens`: saturation through the edge. @default 1 */
  rimSaturation?: number
  /** `lens`: chromatic dispersion at the edge, 0 to 0.5. @default 0 */
  dispersion?: number
  /** `lens`: backdrop blur frost in px. @default 0 */
  frost?: number
}

const MAP_MAX_SIDE = 256

function supportsSVGFilters(filterId: string): boolean {
  if (!hasWindow() || !hasNavigator() || !hasDocument())
    return false
  const isWebkit = /Safari/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)
  const isFirefox = /Firefox/.test(navigator.userAgent)
  if (isWebkit || isFirefox)
    return false
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function')
    return false
  const value = `url(#${filterId})`
  return CSS.supports('backdrop-filter', value) || CSS.supports('-webkit-backdrop-filter', value)
}

function supportsBackdropFilter(): boolean {
  if (!hasWindow())
    return false
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function')
    return false
  return CSS.supports('backdrop-filter', 'blur(10px)')
}

function canvasBlendOperation(mode: TxGlassSurfaceBlendMode | undefined): GlobalCompositeOperation | null {
  if (!mode || mode === 'normal')
    return 'source-over'
  if (mode === 'plus-lighter')
    return 'lighter'
  if (mode === 'plus-darker')
    return null
  return mode
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

export const TxGlassSurface = forwardRef<HTMLDivElement, TxGlassSurfaceProps>((
  {
    width = '200px',
    height = '200px',
    borderRadius = 20,
    engine = 'classic',
    frost = 0,
    borderWidth = 0.07,
    brightness = 70,
    opacity = 0.93,
    blur = 11,
    displace = 0.5,
    backgroundOpacity = 0,
    saturation,
    distortionScale = -180,
    redOffset = 0,
    greenOffset = 10,
    blueOffset = 20,
    xChannel = 'R',
    yChannel = 'G',
    mixBlendMode = 'difference',
    bezel,
    thickness,
    ior,
    refraction,
    zoom,
    profile,
    rimLight,
    rimSaturation,
    dispersion,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rawId = useId()
  const uniqueId = useMemo(() => rawId.replace(/[^\w-]/g, '-'), [rawId])
  const filterId = `tx-glass-filter-${uniqueId}`
  const redGradId = `tx-glass-red-grad-${uniqueId}`
  const blueGradId = `tx-glass-blue-grad-${uniqueId}`
  const lensId = `tx-glass-lens-${uniqueId}`

  const containerRef = useRef<HTMLDivElement | null>(null)
  const setContainerRef = useMemo(() => mergeRefs(ref, containerRef), [ref])
  const feImageRef = useRef<SVGFEImageElement | null>(null)
  const redChannelRef = useRef<SVGFEDisplacementMapElement | null>(null)
  const greenChannelRef = useRef<SVGFEDisplacementMapElement | null>(null)
  const blueChannelRef = useRef<SVGFEDisplacementMapElement | null>(null)
  const gaussianBlurRef = useRef<SVGFEGaussianBlurElement | null>(null)

  const isLens = engine === 'lens'

  const lens = useGlassLens(containerRef, isLens, {
    borderRadius,
    bezel,
    thickness,
    ior,
    refraction,
    zoom,
    profile,
    rimLight,
    rimSaturation,
    dispersion,
  })

  const drawDisplacementMap = useCallback((w: number, h: number): string | null => {
    const blend = canvasBlendOperation(mixBlendMode)
    if (!blend || !supportsSVGFilters(filterId) || !hasDocument())
      return null
    const scale = Math.min(1, MAP_MAX_SIDE / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvas.getContext('2d')
    }
    catch {
      ctx = null
    }
    if (!ctx)
      return null

    ctx.scale(canvas.width / w, canvas.height / h)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)

    const red = ctx.createLinearGradient(w, 0, 0, 0)
    red.addColorStop(0, 'rgba(0, 0, 0, 0)')
    red.addColorStop(1, '#f00')
    roundedRectPath(ctx, 0, 0, w, h, borderRadius)
    ctx.fillStyle = red
    ctx.fill()

    const blue = ctx.createLinearGradient(0, 0, 0, h)
    blue.addColorStop(0, 'rgba(0, 0, 0, 0)')
    blue.addColorStop(1, '#00f')
    ctx.globalCompositeOperation = blend
    roundedRectPath(ctx, 0, 0, w, h, borderRadius)
    ctx.fillStyle = blue
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'

    const edgeSize = Math.min(w, h) * (borderWidth * 0.5)
    ctx.filter = `blur(${blur * scale}px)`
    ctx.fillStyle = `hsl(0 0% ${brightness}% / ${opacity})`
    roundedRectPath(ctx, edgeSize, edgeSize, w - edgeSize * 2, h - edgeSize * 2, borderRadius)
    ctx.fill()

    return canvas.toDataURL('image/png')
  }, [mixBlendMode, filterId, borderRadius, borderWidth, blur, brightness, opacity])

  const svgDisplacementMap = useCallback((actualWidth: number, actualHeight: number): string => {
    const edgeSize = Math.min(actualWidth, actualHeight) * (borderWidth * 0.5)
    const svgContent = `<svg viewBox="0 0 ${actualWidth} ${actualHeight}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="${redGradId}" x1="100%" y1="0%" x2="0%" y2="0%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="red"/></linearGradient><linearGradient id="${blueGradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="blue"/></linearGradient></defs><rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" fill="black"></rect><rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" rx="${borderRadius}" fill="url(#${redGradId})" /><rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" rx="${borderRadius}" fill="url(#${blueGradId})" style="mix-blend-mode: ${mixBlendMode}" /><rect x="${edgeSize}" y="${edgeSize}" width="${actualWidth - edgeSize * 2}" height="${actualHeight - edgeSize * 2}" rx="${borderRadius}" fill="hsl(0 0% ${brightness}% / ${opacity})" style="filter:blur(${blur}px)" /></svg>`
    return `data:image/svg+xml,${encodeURIComponent(svgContent)}`
  }, [borderWidth, redGradId, blueGradId, borderRadius, mixBlendMode, brightness, opacity, blur])

  const updateClassicFilter = useCallback(() => {
    if (isLens)
      return
    if (feImageRef.current) {
      const rect = containerRef.current?.getBoundingClientRect()
      const w = rect?.width || 400
      const h = rect?.height || 200
      feImageRef.current.setAttribute('href', drawDisplacementMap(w, h) ?? svgDisplacementMap(w, h))
    }
    const elements = [
      { el: redChannelRef.current, offset: redOffset },
      { el: greenChannelRef.current, offset: greenOffset },
      { el: blueChannelRef.current, offset: blueOffset },
    ]
    for (const { el, offset } of elements) {
      if (el) {
        el.setAttribute('scale', String(distortionScale + offset))
        el.setAttribute('xChannelSelector', xChannel)
        el.setAttribute('yChannelSelector', yChannel)
      }
    }
    if (gaussianBlurRef.current)
      gaussianBlurRef.current.setAttribute('stdDeviation', String(displace))
  }, [
    isLens,
    drawDisplacementMap,
    svgDisplacementMap,
    redOffset,
    greenOffset,
    blueOffset,
    distortionScale,
    xChannel,
    yChannel,
    displace,
  ])

  useEffect(() => {
    if (isLens)
      return
    updateClassicFilter()

    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined')
      return

    let timer: ReturnType<typeof setTimeout> | null = null
    const ro = new ResizeObserver(() => {
      if (timer)
        clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        updateClassicFilter()
      }, 0)
    })
    ro.observe(container)

    return () => {
      ro.disconnect()
      if (timer)
        clearTimeout(timer)
    }
  }, [isLens, updateClassicFilter])

  const lensFilter = useMemo(() => {
    if (!isLens || !lens.field || !lens.params)
      return null
    const split = lens.params.dispersion
    return {
      href: lens.field.href,
      width: lens.params.shape.width,
      height: lens.params.shape.height,
      zoom: lens.zoom,
      source: lens.zoom ? 'magnified' : 'SourceGraphic',
      displacement: lens.field.displacement,
      channels: split > 0
        ? {
            r: lens.field.displacement * (1 - split),
            g: lens.field.displacement,
            b: lens.field.displacement * (1 + split),
          }
        : null,
      saturation: String(Math.max(0, saturation ?? 1.5)),
      rimSaturation: lens.params.rimSaturation > 1 ? String(lens.params.rimSaturation) : null,
    }
  }, [isLens, lens, saturation])

  const computedRootStyle = useMemo<CSSProperties>(() => {
    const mask = 'var(--tx-surface-refraction-mask-rgb, 255 255 255)'
    const baseDims: Record<string, string | number> = {
      width: typeof width === 'number' ? `${width}px` : width,
      height: typeof height === 'number' ? `${height}px` : height,
      borderRadius: `${borderRadius}px`,
    }

    if (isLens) {
      const refracting = lensFilter !== null
      const safeFrost = Math.max(0, frost)
      const lensStyle: Record<string, string | number> = {
        ...baseDims,
        '--tx-glass-frost': `${safeFrost}px`,
      }
      if (lens.params) {
        lensStyle['--tx-glass-unit'] = Math.min(
          1,
          Math.max(0.3, Math.min(lens.params.shape.width, lens.params.shape.height) / 150),
        ).toFixed(3)
      }
      const tint = refracting ? backgroundOpacity : Math.max(backgroundOpacity, 0.22)
      if (tint > 0)
        lensStyle.backgroundColor = `rgb(${mask} / ${tint})`
      if (refracting) {
        lensStyle.backdropFilter = `${safeFrost > 0 ? `blur(${safeFrost}px) ` : ''}url(#${lensId})`
        if (lens.rim)
          lensStyle.backgroundImage = `url("${lens.rim}")`
      }
      return { ...lensStyle, ...style } as CSSProperties
    }

    const fallbackBlur = Math.max(0, blur)
    const svgSupported = supportsSVGFilters(filterId)
    const backdropSupported = supportsBackdropFilter()

    if (svgSupported) {
      return {
        ...baseDims,
        background: `rgb(${mask} / ${backgroundOpacity})`,
        backdropFilter: `url(#${filterId}) saturate(${saturation ?? 1})`,
        ...style,
      } as CSSProperties
    }

    if (!backdropSupported) {
      return {
        ...baseDims,
        background: `rgb(${mask} / 0.4)`,
        border: `1px solid rgb(${mask} / 0.24)`,
        ...style,
      } as CSSProperties
    }

    return {
      ...baseDims,
      background: `rgb(${mask} / 0.22)`,
      backdropFilter: `blur(${fallbackBlur}px) saturate(1.8) brightness(1.06)`,
      WebkitBackdropFilter: `blur(${fallbackBlur}px) saturate(1.8) brightness(1.06)`,
      border: `1px solid rgb(${mask} / 0.24)`,
      ...style,
    } as CSSProperties
  }, [
    width,
    height,
    borderRadius,
    isLens,
    lensFilter,
    frost,
    lens.params,
    lens.rim,
    backgroundOpacity,
    lensId,
    blur,
    filterId,
    saturation,
    style,
  ])

  return (
    <div
      ref={setContainerRef}
      {...rest}
      className={cn(
        'tx-glass-surface',
        {
          'tx-glass-surface--lens': isLens,
          'is-refracting': isLens && lensFilter !== null,
        },
        className,
      )}
      style={computedRootStyle}
    >
      {lensFilter
        ? (
            <svg
              className="tx-glass-surface__svg tx-glass-surface__svg--lens"
              width="0"
              height="0"
              aria-hidden="true"
              focusable="false"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <filter
                  id={lensId}
                  filterUnits="userSpaceOnUse"
                  primitiveUnits="userSpaceOnUse"
                  colorInterpolationFilters="sRGB"
                  x="0"
                  y="0"
                  width={lensFilter.width}
                  height={lensFilter.height}
                >
                  {lensFilter.zoom
                    ? (
                        <>
                          <feImage
                            href={lensFilter.zoom.href}
                            x="0"
                            y="0"
                            width={lensFilter.width}
                            height={lensFilter.height}
                            preserveAspectRatio="none"
                            result="zoomMap"
                          />
                          <feDisplacementMap
                            in="SourceGraphic"
                            in2="zoomMap"
                            scale={lensFilter.zoom.displacement}
                            xChannelSelector="R"
                            yChannelSelector="G"
                            result="magnified"
                          />
                        </>
                      )
                    : null}
                  <feImage
                    href={lensFilter.href}
                    x="0"
                    y="0"
                    width={lensFilter.width}
                    height={lensFilter.height}
                    preserveAspectRatio="none"
                    result="map"
                  />
                  {lensFilter.channels
                    ? (
                        <>
                          <feDisplacementMap
                            in={lensFilter.source}
                            in2="map"
                            scale={lensFilter.channels.r}
                            xChannelSelector="R"
                            yChannelSelector="G"
                            result="dispRed"
                          />
                          <feColorMatrix
                            in="dispRed"
                            type="matrix"
                            values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                            result="red"
                          />
                          <feDisplacementMap
                            in={lensFilter.source}
                            in2="map"
                            scale={lensFilter.channels.g}
                            xChannelSelector="R"
                            yChannelSelector="G"
                            result="dispGreen"
                          />
                          <feColorMatrix
                            in="dispGreen"
                            type="matrix"
                            values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                            result="green"
                          />
                          <feDisplacementMap
                            in={lensFilter.source}
                            in2="map"
                            scale={lensFilter.channels.b}
                            xChannelSelector="R"
                            yChannelSelector="G"
                            result="dispBlue"
                          />
                          <feColorMatrix
                            in="dispBlue"
                            type="matrix"
                            values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                            result="blue"
                          />
                          <feBlend in="red" in2="green" mode="screen" result="redGreen" />
                          <feBlend in="redGreen" in2="blue" mode="screen" result="refracted" />
                        </>
                      )
                    : (
                        <feDisplacementMap
                          in={lensFilter.source}
                          in2="map"
                          scale={lensFilter.displacement}
                          xChannelSelector="R"
                          yChannelSelector="G"
                          result="refracted"
                        />
                      )}
                  <feGaussianBlur in="refracted" stdDeviation="0.4" result={lensFilter.zoom ? 'settled' : 'soft'} />
                  {!lensFilter.zoom
                    ? (
                        <>
                          <feComponentTransfer in="map" result="bent">
                            <feFuncR type="table" tableValues="1 0 1" />
                            <feFuncG type="table" tableValues="1 0 1" />
                          </feComponentTransfer>
                          <feColorMatrix
                            in="bent"
                            type="matrix"
                            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  16 16 0 0 -0.1"
                            result="bentMask"
                          />
                          <feComposite in="soft" in2="bentMask" operator="in" result="softBent" />
                          <feComposite in="refracted" in2="bentMask" operator="out" result="sharpFlat" />
                          <feComposite in="softBent" in2="sharpFlat" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="settled" />
                        </>
                      )
                    : null}
                  <feColorMatrix in="settled" type="saturate" values={lensFilter.saturation} result="face" />
                  {lensFilter.rimSaturation
                    ? (
                        <>
                          <feColorMatrix in="settled" type="saturate" values={lensFilter.rimSaturation} result="vivid" />
                          <feColorMatrix
                            in="map"
                            type="matrix"
                            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0"
                            result="rimMask"
                          />
                          <feComposite in="vivid" in2="rimMask" operator="in" result="vividRim" />
                          <feMerge>
                            <feMergeNode in="face" />
                            <feMergeNode in="vividRim" />
                          </feMerge>
                        </>
                      )
                    : null}
                </filter>
              </defs>
            </svg>
          )
        : !isLens
            ? (
                <svg className="tx-glass-surface__svg" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
                  <defs>
                    <filter id={filterId} colorInterpolationFilters="sRGB" x="0%" y="0%" width="100%" height="100%">
                      <feImage
                        ref={feImageRef}
                        x="0"
                        y="0"
                        width="100%"
                        height="100%"
                        preserveAspectRatio="none"
                        result="map"
                      />
                      <feDisplacementMap ref={redChannelRef} in="SourceGraphic" in2="map" result="dispRed" />
                      <feColorMatrix
                        in="dispRed"
                        type="matrix"
                        values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                        result="red"
                      />
                      <feDisplacementMap ref={greenChannelRef} in="SourceGraphic" in2="map" result="dispGreen" />
                      <feColorMatrix
                        in="dispGreen"
                        type="matrix"
                        values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                        result="green"
                      />
                      <feDisplacementMap ref={blueChannelRef} in="SourceGraphic" in2="map" result="dispBlue" />
                      <feColorMatrix
                        in="dispBlue"
                        type="matrix"
                        values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                        result="blue"
                      />
                      <feBlend in="red" in2="green" mode="screen" result="rg" />
                      <feBlend in="rg" in2="blue" mode="screen" result="output" />
                      <feGaussianBlur ref={gaussianBlurRef} in="output" stdDeviation="0.7" />
                    </filter>
                  </defs>
                </svg>
              )
            : null}
      <div className="tx-glass-surface__content">
        {children}
      </div>
    </div>
  )
})
TxGlassSurface.displayName = 'TxGlassSurface'
