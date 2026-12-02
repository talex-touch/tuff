// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn, mergeRefs } from '../../utils/cn'
import { buildSmoothPath } from './metric-card-geometry'
import { clampNumber, useAutoTheme, useElementSize } from './shared'

export type SparkLineCurve = 'monotone' | 'linear' | 'step' | 'stepBefore' | 'stepAfter'

export interface SparkPoint {
  time: number
  value: number
}

export interface SparkSeries {
  id: string
  data: SparkPoint[]
  color?: string
  label?: string
}

export interface SparkChartPadding {
  top: number
  right: number
  bottom: number
  left: number
}

export type SparkChartTheme = 'light' | 'dark' | 'auto'

export interface TxSparkChartProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  series: SparkSeries[]
  theme?: SparkChartTheme
  grid?: boolean
  gridLines?: number
  lineWidth?: number
  curve?: SparkLineCurve
  xAxis?: boolean
  yAxis?: boolean
  xTicks?: number
  yTicks?: number
  xTickFormat?: (time: number) => string
  yTickFormat?: (value: number) => string
  padding?: Partial<SparkChartPadding>
  domain?: [number, number]
  activeIndex?: number | null
  defaultActiveIndex?: number | null
  interactive?: boolean
  baseline?: boolean
  endpoint?: boolean
  animation?: boolean
  width?: number
  height?: number
  ariaLabel?: string
  onActiveIndexChange?: (index: number | null) => void
  onHover?: (index: number) => void
  onLeave?: () => void
}

export interface ChartTooltipRow {
  label: string
  value: string
  color?: string
}

export interface TxChartScrubberProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  pointCount: number
  activeIndex?: number | null
  defaultActiveIndex?: number | null
  rows?: ChartTooltipRow[]
  timeLabel?: string
  tooltip?: boolean
  anchorMargin?: number
  disabled?: boolean
  children?: ReactNode
  renderTooltip?: (context: { index: number, rows?: ChartTooltipRow[] }) => ReactNode
  onActiveIndexChange?: (index: number | null) => void
  onScrub?: (index: number) => void
  onLeave?: () => void
}

const DEFAULT_PADDING: SparkChartPadding = {
  top: 24,
  right: 6,
  bottom: 22,
  left: 6,
}

const SERIES_COLOR_VARS = [
  'var(--tx-bui-accent, var(--tx-chart-categorical-1, #4290f0))',
  'var(--tx-bui-orange, var(--tx-chart-categorical-6, #d37536))',
  'var(--tx-bui-green, var(--tx-chart-semantic-success, #00a63e))',
  'var(--tx-bui-red, var(--tx-chart-semantic-attention, #fc574a))',
  'var(--tx-chart-categorical-4, #8d58ee)',
  'var(--tx-chart-categorical-5, #50c3b6)',
] as const

function resolveValueDomain(series: SparkSeries[], explicit?: [number, number]): [number, number] {
  if (explicit)
    return explicit
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const s of series) {
    for (const pt of s.data) {
      if (!Number.isFinite(pt.value))
        continue
      if (pt.value < min)
        min = pt.value
      if (pt.value > max)
        max = pt.value
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max))
    return [0, 1]
  if (min === max)
    return [min - 1, max + 1]
  return [min, max]
}

function resolveTimeDomain(series: SparkSeries[]): [number, number] {
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const s of series) {
    for (const pt of s.data) {
      if (!Number.isFinite(pt.time))
        continue
      if (pt.time < min)
        min = pt.time
      if (pt.time > max)
        max = pt.time
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max))
    return [0, 0]
  return [min, max]
}

function formatSparkValue(value: number): string {
  if (!Number.isFinite(value))
    return '–'
  const precision = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2
  return Number(value.toFixed(precision)).toString()
}

function formatSparkTime(value: number, span: number): string {
  if (Math.abs(value) < 100000000)
    return formatSparkValue(value)
  const date = new Date(value * 1000)
  const hours = String(date.getUTCHours()).padStart(2, '0')
  const minutes = String(date.getUTCMinutes()).padStart(2, '0')
  return span >= 86400 ? `${date.getUTCMonth() + 1}/${date.getUTCDate()}` : `${hours}:${minutes}`
}

function buildSparkPath(points: Array<{ x: number, y: number }>, curve: SparkLineCurve): string {
  if (points.length === 0)
    return ''
  if (points.length === 1)
    return `M ${points[0]!.x} ${points[0]!.y}`
  if (curve === 'linear')
    return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
  if (curve === 'step' || curve === 'stepAfter') {
    let d = `M ${points[0]!.x} ${points[0]!.y}`
    for (let i = 1; i < points.length; i += 1)
      d += ` H ${points[i]!.x} V ${points[i]!.y}`
    return d
  }
  if (curve === 'stepBefore') {
    let d = `M ${points[0]!.x} ${points[0]!.y}`
    for (let i = 1; i < points.length; i += 1)
      d += ` V ${points[i]!.y} H ${points[i]!.x}`
    return d
  }
  return buildSmoothPath(points)
}

function indexFromPointerX(
  clientX: number,
  rect: { left: number, width: number },
  pointCount: number,
  inset: { left: number, right: number },
): number {
  if (pointCount <= 1)
    return 0
  const width = rect.width - inset.left - inset.right
  if (width <= 0)
    return 0
  const ratio = clampNumber((clientX - rect.left - inset.left) / width, 0, 1)
  return Math.round(ratio * (pointCount - 1))
}

function ratioFromIndex(index: number, pointCount: number): number {
  if (pointCount <= 1)
    return 0
  return clampNumber(index, 0, pointCount - 1) / (pointCount - 1)
}

function clampAnchorCenter(center: number, halfWidth: number, stageWidth: number, margin = 8): number {
  const min = halfWidth + margin
  const max = stageWidth - halfWidth - margin
  if (min >= max)
    return stageWidth / 2
  return clampNumber(center, min, max)
}

export const TxSparkChart = forwardRef<HTMLDivElement, TxSparkChartProps>((
  {
    series,
    theme = 'auto',
    grid = false,
    gridLines = 4,
    lineWidth = 2.25,
    curve = 'monotone',
    xAxis = false,
    yAxis = false,
    xTicks = 3,
    yTicks = 4,
    xTickFormat,
    yTickFormat,
    padding,
    domain,
    activeIndex: controlledActiveIndex,
    defaultActiveIndex = null,
    interactive = true,
    baseline = true,
    endpoint = true,
    width,
    height,
    ariaLabel,
    onActiveIndexChange,
    onHover,
    onLeave,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const resolvedTheme = useAutoTheme(theme)
  const box = useElementSize(rootRef, width, height, 320, 120)

  const [activeIndex, setActiveIndex] = useControllableState<number | null>({
    value: controlledActiveIndex,
    defaultValue: defaultActiveIndex,
    onChange: (next) => {
      onActiveIndexChange?.(next)
      if (next === null)
        onLeave?.()
      else
        onHover?.(next)
    },
  })

  const resolvedPadding = useMemo<SparkChartPadding>(() => ({
    top: padding?.top ?? DEFAULT_PADDING.top,
    right: padding?.right ?? DEFAULT_PADDING.right,
    bottom: Math.max(xAxis ? 24 : 0, padding?.bottom ?? DEFAULT_PADDING.bottom),
    left: Math.max(yAxis ? 36 : 0, padding?.left ?? DEFAULT_PADDING.left),
  }), [padding, xAxis, yAxis])

  const timeDomain = useMemo(() => resolveTimeDomain(series), [series])
  const valueDomain = useMemo(() => resolveValueDomain(series, domain), [series, domain])
  const pointCount = useMemo(() => Math.max(0, ...series.map(s => s.data.length)), [series])

  const innerW = Math.max(1, box.width - resolvedPadding.left - resolvedPadding.right)
  const innerH = Math.max(1, box.height - resolvedPadding.top - resolvedPadding.bottom)

  const projectedSeries = useMemo(() => {
    const [tMin, tMax] = timeDomain
    const [vMin, vMax] = valueDomain
    const tSpan = tMax - tMin
    const vSpan = vMax - vMin || 1

    return series.map((item, sIdx) => {
      const color = item.color ?? SERIES_COLOR_VARS[sIdx % SERIES_COLOR_VARS.length]!
      const count = item.data.length
      const points = item.data.map((pt, idx) => {
        const ratio = count <= 1
          ? 0.5
          : tSpan > 0
            ? clampNumber((pt.time - tMin) / tSpan, 0, 1)
            : idx / (count - 1)
        return {
          x: Math.round((resolvedPadding.left + ratio * innerW) * 100) / 100,
          y: Math.round((resolvedPadding.top + (1 - clampNumber((pt.value - vMin) / vSpan, 0, 1)) * innerH) * 100) / 100,
          value: pt.value,
          time: pt.time,
        }
      })
      return {
        id: item.id,
        label: item.label ?? item.id,
        color,
        points,
        path: buildSparkPath(points, curve),
      }
    })
  }, [series, timeDomain, valueDomain, resolvedPadding, innerW, innerH, curve])

  const xAxisTicks = useMemo(() => {
    if (!xAxis)
      return []
    const safeCount = Math.max(2, Math.floor(xTicks))
    const [min, max] = timeDomain
    const span = max - min || 1
    return Array.from({ length: safeCount }, (_, i) => {
      const ratio = i / (safeCount - 1)
      const val = min + ratio * span
      return {
        pos: resolvedPadding.left + ratio * innerW,
        label: xTickFormat ? xTickFormat(val) : formatSparkTime(val, span),
      }
    })
  }, [xAxis, xTicks, timeDomain, resolvedPadding.left, innerW, xTickFormat])

  const yAxisTicks = useMemo(() => {
    if (!yAxis)
      return []
    const safeCount = Math.max(2, Math.floor(yTicks))
    const [min, max] = valueDomain
    const span = max - min || 1
    return Array.from({ length: safeCount }, (_, i) => {
      const ratio = i / (safeCount - 1)
      const val = max - ratio * span
      return {
        pos: resolvedPadding.top + ratio * innerH,
        label: yTickFormat ? yTickFormat(val) : formatSparkValue(val),
      }
    })
  }, [yAxis, yTicks, valueDomain, resolvedPadding.top, innerH, yTickFormat])

  const gridLineYs = useMemo(() => {
    if (!grid)
      return []
    const count = Math.max(2, Math.floor(gridLines))
    return Array.from({ length: count }, (_, i) => resolvedPadding.top + (i / (count - 1)) * innerH)
  }, [grid, gridLines, resolvedPadding.top, innerH])

  const announcement = useMemo(() => {
    if (activeIndex === null)
      return ''
    return series
      .map(s => `${s.label ?? s.id}: ${formatSparkValue(s.data[activeIndex]?.value ?? 0)}`)
      .join(', ')
  }, [activeIndex, series])

  const activeX = useMemo(() => {
    if (activeIndex === null)
      return null
    const firstSeries = projectedSeries[0]
    if (firstSeries?.points[activeIndex])
      return firstSeries.points[activeIndex]!.x
    return resolvedPadding.left + ratioFromIndex(activeIndex, pointCount) * innerW
  }, [activeIndex, projectedSeries, resolvedPadding.left, pointCount, innerW])

  const handlePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!interactive || pointCount === 0 || !rootRef.current)
      return
    const rect = rootRef.current.getBoundingClientRect()
    const effectiveRect = rect.width > 0 ? rect : { left: 0, width: box.width }
    const idx = indexFromPointerX(event.clientX, effectiveRect, pointCount, {
      left: resolvedPadding.left,
      right: resolvedPadding.right,
    })
    setActiveIndex(idx)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive || pointCount === 0)
      return
    const current = activeIndex ?? 0
    let next: number | null | undefined
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      next = clampNumber(current + 1, 0, pointCount - 1)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      next = clampNumber(current - 1, 0, pointCount - 1)
    else if (event.key === 'Home')
      next = 0
    else if (event.key === 'End')
      next = pointCount - 1
    else if (event.key === 'Escape')
      next = null

    if (next === undefined)
      return
    event.preventDefault()
    setActiveIndex(next)
  }

  const plotInsetStyle = {
    '--tx-bui-plot-left': `${resolvedPadding.left}px`,
    '--tx-bui-plot-right': `${resolvedPadding.right}px`,
    'width': width !== undefined ? `${width}px` : undefined,
    'height': height !== undefined ? `${height}px` : undefined,
    ...style,
  } as CSSProperties

  return (
    <div
      ref={mergeRefs(ref, rootRef)}
      className={cn('tx-bui-spark-chart', { 'is-interactive': interactive }, className)}
      data-theme={resolvedTheme}
      style={plotInsetStyle}
      tabIndex={interactive ? 0 : undefined}
      onPointerMove={handlePointer}
      onPointerLeave={() => setActiveIndex(null)}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <svg
        className="tx-bui-spark-chart__svg"
        viewBox={`0 0 ${box.width} ${box.height}`}
        preserveAspectRatio="none"
        role={ariaLabel ? 'img' : undefined}
        aria-label={ariaLabel}
        aria-hidden={ariaLabel ? undefined : true}
      >
        {gridLineYs.map((y, idx) => (
          <line
            key={`g-${idx}`}
            className="tx-bui-spark-chart__grid"
            x1={resolvedPadding.left}
            x2={box.width - resolvedPadding.right}
            y1={y}
            y2={y}
          />
        ))}

        {xAxis && (
          <g className="tx-bui-spark-chart__x-axis">
            <line
              className="tx-bui-spark-chart__axis-line"
              x1={resolvedPadding.left}
              x2={box.width - resolvedPadding.right}
              y1={box.height - resolvedPadding.bottom}
              y2={box.height - resolvedPadding.bottom}
            />
            {xAxisTicks.map((tick, idx) => (
              <text
                key={`xt-${idx}`}
                className="tx-bui-spark-chart__tick"
                x={tick.pos}
                y={box.height - Math.max(4, resolvedPadding.bottom - 14)}
                textAnchor={idx === 0 ? 'start' : idx === xAxisTicks.length - 1 ? 'end' : 'middle'}
              >
                {tick.label}
              </text>
            ))}
          </g>
        )}

        {yAxis && (
          <g className="tx-bui-spark-chart__y-axis">
            <line
              className="tx-bui-spark-chart__axis-line"
              x1={resolvedPadding.left}
              x2={resolvedPadding.left}
              y1={resolvedPadding.top}
              y2={box.height - resolvedPadding.bottom}
            />
            {yAxisTicks.map((tick, idx) => (
              <text
                key={`yt-${idx}`}
                className="tx-bui-spark-chart__tick"
                x={resolvedPadding.left - 6}
                y={tick.pos + 3}
                textAnchor="end"
              >
                {tick.label}
              </text>
            ))}
          </g>
        )}

        {projectedSeries.map((s) => {
          const first = s.points[0]
          const last = s.points[s.points.length - 1]
          const activePt = activeIndex !== null ? s.points[activeIndex] : undefined
          return (
            <g key={s.id} className="tx-bui-spark-chart__series">
              {baseline && first && (
                <line
                  className="tx-bui-spark-chart__baseline"
                  x1={resolvedPadding.left}
                  x2={box.width - resolvedPadding.right}
                  y1={first.y}
                  y2={first.y}
                  stroke={s.color}
                />
              )}
              {s.path && (
                <path
                  className="tx-bui-spark-chart__line"
                  d={s.path}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={lineWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {endpoint && last && (
                <circle
                  className="tx-bui-spark-chart__endpoint"
                  cx={last.x}
                  cy={last.y}
                  r={lineWidth + 0.6}
                  fill={s.color}
                />
              )}
              {activePt && (
                <circle
                  className="tx-bui-spark-chart__active-dot"
                  cx={activePt.x}
                  cy={activePt.y}
                  r={lineWidth + 1.4}
                  fill={s.color}
                />
              )}
            </g>
          )
        })}

        {activeX !== null && (
          <line
            className="tx-bui-spark-chart__crosshair"
            x1={activeX}
            x2={activeX}
            y1={resolvedPadding.top}
            y2={box.height - resolvedPadding.bottom}
          />
        )}
      </svg>
      <span className="tx-bui-spark-chart__announcement" aria-live="polite">{announcement}</span>
    </div>
  )
})

TxSparkChart.displayName = 'TxSparkChart'

export const TxChartScrubber = forwardRef<HTMLDivElement, TxChartScrubberProps>((
  {
    pointCount,
    activeIndex: controlledIndex,
    defaultActiveIndex = null,
    rows,
    timeLabel,
    tooltip = true,
    anchorMargin = 8,
    disabled = false,
    children,
    renderTooltip,
    onActiveIndexChange,
    onScrub,
    onLeave,
    className,
    ...rest
  },
  ref,
) => {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const [stageWidth, setStageWidth] = useState(0)
  const [anchorWidth, setAnchorWidth] = useState(0)
  const [plotInset, setPlotInset] = useState({ left: 0, right: 0 })

  const [activeIndex, setActiveIndex] = useControllableState<number | null>({
    value: controlledIndex,
    defaultValue: defaultActiveIndex,
    onChange: (next) => {
      onActiveIndexChange?.(next)
      if (next === null)
        onLeave?.()
      else
        onScrub?.(next)
    },
  })

  useEffect(() => {
    const stage = stageRef.current
    if (!stage)
      return
    const measure = () => {
      const rect = stage.getBoundingClientRect()
      setStageWidth(rect.width)
      setAnchorWidth(anchorRef.current?.getBoundingClientRect().width ?? 0)
      const chart = stage.firstElementChild as HTMLElement | null
      const offset = chart ? chart.getBoundingClientRect().left - rect.left : 0
      const cs = chart && typeof getComputedStyle === 'function' ? getComputedStyle(chart) : null
      const left = Number.parseFloat(cs?.getPropertyValue('--tx-bui-plot-left') ?? '0') || 0
      const right = Number.parseFloat(cs?.getPropertyValue('--tx-bui-plot-right') ?? '0') || 0
      setPlotInset({ left: offset + left, right })
    }
    measure()
    if (typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    if (anchorRef.current)
      observer.observe(anchorRef.current)
    return () => observer.disconnect()
  }, [activeIndex, rows, pointCount])

  const ratio = ratioFromIndex(activeIndex ?? 0, pointCount)
  const plotWidth = Math.max(0, stageWidth - plotInset.left - plotInset.right)
  const centerPx = plotInset.left + ratio * plotWidth
  const cursorLeft = stageWidth > 0 ? `${centerPx}px` : `${ratio * 100}%`
  const anchorLeft = stageWidth > 0 && anchorWidth > 0
    ? `${clampAnchorCenter(centerPx, anchorWidth / 2, stageWidth, anchorMargin)}px`
    : `${ratio * 100}%`

  const announcement = activeIndex === null
    ? ''
    : [timeLabel, ...(rows ?? []).map(row => `${row.label}: ${row.value}`)]
        .filter((part): part is string => Boolean(part))
        .join(', ')

  const handlePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || pointCount <= 0 || !stageRef.current)
      return
    const rect = stageRef.current.getBoundingClientRect()
    const effective = rect.width > 0 ? rect : { left: 0, width: 320 }
    const idx = indexFromPointerX(event.clientX, effective, pointCount, plotInset)
    setActiveIndex(idx)
  }

  const handleLeave = () => {
    setActiveIndex(null)
  }

  return (
    <div
      ref={mergeRefs(ref, stageRef)}
      className={cn('tx-bui-chart-scrubber', { 'is-active': activeIndex !== null, 'is-disabled': disabled }, className)}
      onPointerDown={handlePointer}
      onPointerMove={handlePointer}
      onPointerUp={handleLeave}
      onPointerLeave={handleLeave}
      onPointerCancel={handleLeave}
      {...rest}
    >
      {children}

      {activeIndex !== null && (
        <>
          <span
            className="tx-bui-chart-scrubber__cursor"
            aria-hidden="true"
            style={{ left: cursorLeft }}
          />
          {tooltip && (
            <span
              ref={anchorRef}
              className="tx-bui-chart-scrubber__anchor"
              role="tooltip"
              style={{ left: anchorLeft }}
            >
              {renderTooltip
                ? renderTooltip({ index: activeIndex, rows })
                : (
                    <span className="tx-bui-chart-scrubber__tooltip">
                      {timeLabel && <span className="tx-bui-chart-scrubber__time">{timeLabel}</span>}
                      {(rows ?? []).map(row => (
                        <span key={row.label} className="tx-bui-chart-scrubber__row">
                          <span className="tx-bui-chart-scrubber__label">
                            {row.color && <span className="tx-bui-chart-scrubber__dot" style={{ background: row.color }} />}
                            {row.label}
                          </span>
                          <span className="tx-bui-chart-scrubber__value">{row.value}</span>
                        </span>
                      ))}
                    </span>
                  )}
            </span>
          )}
          <span className="tx-bui-chart-scrubber__announcement" aria-live="polite">{announcement}</span>
        </>
      )}
    </div>
  )
})

TxChartScrubber.displayName = 'TxChartScrubber'
