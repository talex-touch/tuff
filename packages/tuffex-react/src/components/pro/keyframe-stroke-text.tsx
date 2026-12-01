import type { CSSProperties, SVGAttributes } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn, toCssUnit } from '../../utils/cn'

// Measuring has to land before the first paint, as Vue's post-mount `nextTick` does,
// or the glyph flashes at the placeholder 100×100 viewBox. The server has no layout
// to read, and React 18 warns about `useLayoutEffect` there.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export interface TxKeyframeStrokeTextProps
  extends Omit<SVGAttributes<SVGSVGElement>, 'children' | 'fontFamily' | 'fontSize' | 'fontWeight' | 'strokeWidth'> {
  text?: string
  strokeColor?: string
  fillColor?: string
  durationMs?: number
  strokeWidth?: number
  fontSize?: string | number
  fontWeight?: string | number
  fontFamily?: string
}

interface StrokeMetrics {
  textLength: number
  viewBox: string
  textX: number
  textY: number
  viewHeight: number
}

const INITIAL_METRICS: StrokeMetrics = {
  textLength: 100,
  viewBox: '0 0 100 100',
  textX: 0,
  textY: 0,
  viewHeight: 0,
}

function sameMetrics(a: StrokeMetrics, b: StrokeMetrics): boolean {
  return a.textLength === b.textLength
    && a.viewBox === b.viewBox
    && a.textX === b.textX
    && a.textY === b.textY
    && a.viewHeight === b.viewHeight
}

export const TxKeyframeStrokeText = forwardRef<SVGSVGElement, TxKeyframeStrokeTextProps>((
  {
    text = '',
    strokeColor = '#4C4CFF',
    fillColor = '#111827',
    durationMs = 1800,
    strokeWidth = 2,
    fontSize = 64,
    fontWeight = 700,
    fontFamily = 'inherit',
    className,
    style,
    ...rest
  },
  ref,
) => {
  const measureRef = useRef<SVGTextElement>(null)
  const [metrics, setMetrics] = useState<StrokeMetrics>(INITIAL_METRICS)

  // Written on commit, so the font-ready re-measure never pads for a discarded render's width.
  const strokeWidthRef = useRef(strokeWidth)

  const renderedText = text || '\u00A0'

  const syncMetrics = useCallback(() => {
    const el = measureRef.current
    // DOMs without SVG layout (jsdom) have neither method; keep the placeholder metrics.
    if (!el || typeof el.getBBox !== 'function' || typeof el.getComputedTextLength !== 'function')
      return

    const bbox = el.getBBox()
    const width = Math.max(1, bbox.width)
    const height = Math.max(1, bbox.height)
    const padding = Math.max(4, strokeWidthRef.current * 3)

    const next: StrokeMetrics = {
      textX: padding - bbox.x,
      textY: padding - bbox.y,
      viewBox: `0 0 ${width + padding * 2} ${height + padding * 2}`,
      viewHeight: height + padding * 2,
      textLength: Math.max(1, el.getComputedTextLength()),
    }
    setMetrics(prev => (sameMetrics(prev, next) ? prev : next))
  }, [])

  useIsomorphicLayoutEffect(() => {
    strokeWidthRef.current = strokeWidth
    syncMetrics()
  }, [renderedText, fontSize, fontWeight, fontFamily, strokeWidth, syncMetrics])

  useEffect(() => {
    if (!hasDocument() || !('fonts' in document))
      return
    let active = true
    void document.fonts.ready.then(() => {
      if (active)
        syncMetrics()
    })
    return () => {
      active = false
    }
  }, [syncMetrics])

  const vars: Record<string, string> = {
    '--tx-kf-stroke-color': strokeColor,
    '--tx-kf-fill-color': fillColor,
    '--tx-kf-duration': `${durationMs}ms`,
    '--tx-kf-stroke-width': `${strokeWidth}`,
    '--tx-kf-stroke-length': `${metrics.textLength}`,
    '--tx-kf-font-size': toCssUnit(fontSize),
    '--tx-kf-font-weight': String(fontWeight),
    '--tx-kf-font-family': fontFamily,
  }
  // Size the SVG from the measured viewBox so the glyph renders at font-size whatever
  // the stroke padding; pinning the height to font-size rescaled the whole drawing
  // whenever strokeWidth changed.
  if (metrics.viewHeight > 0)
    vars['--tx-kf-view-height'] = `${metrics.viewHeight}px`

  const rootStyle = { ...vars, ...style } as CSSProperties

  return (
    <svg
      ref={ref}
      className={cn('tx-keyframe-stroke-text', className)}
      style={rootStyle}
      viewBox={metrics.viewBox}
      preserveAspectRatio="xMinYMid meet"
      role="img"
      aria-label={text || undefined}
      {...rest}
    >
      {/* Left at the origin, unlike the two painted layers: given textX/textY it would
          read back its own offset on the next measurement and cancel it. */}
      <text ref={measureRef} className="tx-keyframe-stroke-text__measure">
        {renderedText}
      </text>
      <text className="tx-keyframe-stroke-text__stroke" x={metrics.textX} y={metrics.textY}>
        {renderedText}
      </text>
      <text className="tx-keyframe-stroke-text__fill" x={metrics.textX} y={metrics.textY}>
        {renderedText}
      </text>
    </svg>
  )
})

TxKeyframeStrokeText.displayName = 'TxKeyframeStrokeText'
