import type { CSSProperties, HTMLAttributes, PointerEvent, ReactNode } from 'react'
import { createContext, forwardRef, useContext, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../../utils/cn'
import { TxSkeleton } from '../../TxSkeleton'
import { buildSmoothPath } from '../metric-card-geometry'
import { clampNumber, useElementSize } from '../shared'
import { ChartPalette, describeArcSlice, formatChartNumber, generateNiceTicks } from './palette'

export interface ChartPadding {
  top: number
  right: number
  bottom: number
  left: number
}

export interface PlotArea {
  x: number
  y: number
  width: number
  height: number
}

export interface ChartPointer {
  inside: boolean
  x: number
  y: number
  plotX: number
  plotY: number
}

export interface ChartLabels {
  chart: string
  instructions: string
}

export const CHART_DEFAULT_LABELS: ChartLabels = {
  chart: 'Chart',
  instructions: 'Hover or use arrow keys to inspect data points.',
}

export interface TxChartContextValue {
  width: number
  height: number
  plot: PlotArea
  xDomain: [number, number]
  yDomain: [number, number]
  scaleX: (val: number) => number
  scaleY: (val: number) => number
  pointer: ChartPointer
  colorFor: (index: number) => string
}

const ChartContext = createContext<TxChartContextValue | null>(null)

export function useChartContext(): TxChartContextValue {
  const ctx = useContext(ChartContext)
  if (!ctx)
    throw new Error('useChartContext must be used inside <TxChart>.')
  return ctx
}

export interface ChartProps extends HTMLAttributes<HTMLDivElement> {
  width?: number
  height?: number
  padding?: Partial<ChartPadding>
  xDomain?: [number, number]
  yDomain?: [number, number]
  ariaDescription?: string
  labels?: Partial<ChartLabels>
  children?: ReactNode
}

export const TxChart = forwardRef<HTMLDivElement, ChartProps>((
  {
    width,
    height = 280,
    padding,
    xDomain = [0, 10],
    yDomain = [0, 100],
    ariaDescription,
    labels,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const box = useElementSize(hostRef, width, height, 480, height)
  const pad: ChartPadding = {
    top: padding?.top ?? 16,
    right: padding?.right ?? 16,
    bottom: padding?.bottom ?? 32,
    left: padding?.left ?? 44,
  }
  const plot: PlotArea = {
    x: pad.left,
    y: pad.top,
    width: Math.max(1, box.width - pad.left - pad.right),
    height: Math.max(1, box.height - pad.top - pad.bottom),
  }
  const [pointer, setPointer] = useState<ChartPointer>({ inside: false, x: 0, y: 0, plotX: 0, plotY: 0 })

  const ctxValue = useMemo<TxChartContextValue>(() => {
    const xSpan = xDomain[1] - xDomain[0] || 1
    const ySpan = yDomain[1] - yDomain[0] || 1
    return {
      width: box.width,
      height: box.height,
      plot,
      xDomain,
      yDomain,
      scaleX: (v: number) => plot.x + ((v - xDomain[0]) / xSpan) * plot.width,
      scaleY: (v: number) => plot.y + plot.height - ((v - yDomain[0]) / ySpan) * plot.height,
      pointer,
      colorFor: (i: number) => ChartPalette.categoricalVar(i),
    }
  }, [box.width, box.height, plot.x, plot.y, plot.width, plot.height, xDomain, yDomain, pointer])

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    setPointer({ inside: true, x, y, plotX: x - plot.x, plotY: y - plot.y })
  }

  return (
    <ChartContext.Provider value={ctxValue}>
      <div
        ref={mergeRefs(ref, hostRef)}
        className={cn('tx-chart', className)}
        style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
        {...rest}
      >
        <svg
          className="tx-chart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaDescription ?? labels?.chart ?? CHART_DEFAULT_LABELS.chart}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setPointer(prev => ({ ...prev, inside: false }))}
        >
          {children}
        </svg>
      </div>
    </ChartContext.Provider>
  )
})
TxChart.displayName = 'TxChart'

export type AxisPosition = 'bottom' | 'left' | 'top' | 'right'

export interface AxisProps {
  position?: AxisPosition
  tickCount?: number
  tickFormat?: (value: number) => string
  label?: string
}

export function TxAxis({ position = 'bottom', tickCount = 5, tickFormat = formatChartNumber, label }: AxisProps) {
  const ctx = useChartContext()
  const isHorizontal = position === 'bottom' || position === 'top'
  const domain = isHorizontal ? ctx.xDomain : ctx.yDomain
  const ticks = generateNiceTicks(domain[0], domain[1], tickCount)

  if (isHorizontal) {
    const y = position === 'bottom' ? ctx.plot.y + ctx.plot.height : ctx.plot.y
    const labelY = position === 'bottom' ? y + 16 : y - 8
    return (
      <g className={cn('tx-chart-axis', `tx-chart-axis--${position}`)}>
        <line className="tx-chart-axis__line" x1={ctx.plot.x} x2={ctx.plot.x + ctx.plot.width} y1={y} y2={y} />
        {ticks.map((t, i) => (
          <text key={i} className="tx-chart-axis__tick" x={ctx.scaleX(t)} y={labelY} textAnchor="middle">
            {tickFormat(t)}
          </text>
        ))}
        {label && (
          <text className="tx-chart-axis__name" x={ctx.plot.x + ctx.plot.width / 2} y={y + 29} textAnchor="middle">
            {label}
          </text>
        )}
      </g>
    )
  }

  const x = position === 'left' ? ctx.plot.x : ctx.plot.x + ctx.plot.width
  const textX = position === 'left' ? x - 8 : x + 8
  const anchor = position === 'left' ? 'end' : 'start'
  return (
    <g className={cn('tx-chart-axis', `tx-chart-axis--${position}`)}>
      <line className="tx-chart-axis__line" x1={x} x2={x} y1={ctx.plot.y} y2={ctx.plot.y + ctx.plot.height} />
      {ticks.map((t, i) => (
        <text key={i} className="tx-chart-axis__tick" x={textX} y={ctx.scaleY(t) + 3.5} textAnchor={anchor}>
          {tickFormat(t)}
        </text>
      ))}
      {label && (
        <text className="tx-chart-axis__name" x={x} y={ctx.plot.y - 6} textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  )
}

export interface ChartGridProps {
  horizontal?: boolean
  vertical?: boolean
  tickCount?: number
}

export function TxChartGrid({ horizontal = true, vertical = false, tickCount = 5 }: ChartGridProps) {
  const ctx = useChartContext()
  const yTicks = horizontal ? generateNiceTicks(ctx.yDomain[0], ctx.yDomain[1], tickCount) : []
  const xTicks = vertical ? generateNiceTicks(ctx.xDomain[0], ctx.xDomain[1], tickCount) : []
  return (
    <g className="tx-chart-grid">
      {yTicks.map((t, i) => (
        <line
          key={`h-${i}`}
          className="tx-chart-grid__line"
          x1={ctx.plot.x}
          x2={ctx.plot.x + ctx.plot.width}
          y1={ctx.scaleY(t)}
          y2={ctx.scaleY(t)}
        />
      ))}
      {xTicks.map((t, i) => (
        <line
          key={`v-${i}`}
          className="tx-chart-grid__line"
          x1={ctx.scaleX(t)}
          x2={ctx.scaleX(t)}
          y1={ctx.plot.y}
          y2={ctx.plot.y + ctx.plot.height}
        />
      ))}
    </g>
  )
}

export type ChartLegendItemVariant = 'dot' | 'line' | 'square'

export interface ChartLegendItemProps extends HTMLAttributes<HTMLButtonElement> {
  label: string
  color: string
  variant?: ChartLegendItemVariant
  active?: boolean
  muted?: boolean
  value?: string
  onToggle?: () => void
}

export const TxChartLegendItem = forwardRef<HTMLButtonElement, ChartLegendItemProps>((
  {
    label,
    color,
    variant = 'dot',
    active = true,
    muted = false,
    value,
    onToggle,
    onClick,
    className,
    ...rest
  },
  ref,
) => (
  <button
    ref={ref}
    type="button"
    className={cn('tx-chart-legend__item', { 'is-inactive': !active, 'is-muted': muted }, className)}
    aria-pressed={active}
    onClick={(e) => {
      onClick?.(e)
      onToggle?.()
    }}
    {...rest}
  >
    <span
      className={cn('tx-chart-legend__swatch', `tx-chart-legend__swatch--${variant}`)}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    />
    <span className="tx-chart-legend__label">{label}</span>
    {value !== undefined && <span className="tx-chart-legend__value">{value}</span>}
  </button>
))
TxChartLegendItem.displayName = 'TxChartLegendItem'

export interface TooltipRow {
  name: string
  color: string
  value: string
}

export interface TooltipPlacementInput {
  x: number
  y: number
  containerWidth: number
  containerHeight: number
  tooltipWidth?: number
  tooltipHeight?: number
  offset?: number
  follow?: 'both' | 'x'
  fixedY?: number
}

export interface TooltipPlacement {
  left: number
  top: number
  flippedX: boolean
  flippedY: boolean
}

export function placeTooltip({
  x,
  y,
  containerWidth,
  containerHeight,
  tooltipWidth = 172,
  tooltipHeight = 84,
  offset = 12,
  follow = 'both',
  fixedY = 8,
}: TooltipPlacementInput): TooltipPlacement {
  let left = x + offset
  let flippedX = false
  if (left + tooltipWidth > containerWidth - 6) {
    left = Math.max(6, x - tooltipWidth - offset)
    flippedX = true
  }
  left = clampNumber(left, 6, Math.max(6, containerWidth - tooltipWidth - 6))

  let top = follow === 'x' ? fixedY : y + offset
  let flippedY = false
  if (follow === 'both' && top + tooltipHeight > containerHeight - 6) {
    top = Math.max(6, y - tooltipHeight - offset)
    flippedY = true
  }
  top = clampNumber(top, 6, Math.max(6, containerHeight - tooltipHeight - 6))
  return { left, top, flippedX, flippedY }
}

export interface ChartTooltipProps extends HTMLAttributes<HTMLDivElement> {
  open?: boolean | 'auto'
  x?: number
  y?: number
  containerWidth?: number
  containerHeight?: number
  follow?: 'both' | 'x'
  offset?: number
  fixedY?: number
  title?: string
  rows?: TooltipRow[]
  hiddenCount?: number
  moreLabel?: (count: number) => string
  footer?: string
}

export const TxChartTooltip = forwardRef<HTMLDivElement, ChartTooltipProps>((
  {
    open = 'auto',
    x = 0,
    y = 0,
    containerWidth = 480,
    containerHeight = 280,
    follow = 'both',
    offset = 12,
    fixedY = 8,
    title,
    rows = [],
    hiddenCount = 0,
    moreLabel = n => `+${n} more`,
    footer,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const visible = open === 'auto' ? (Boolean(title) || rows.length > 0 || Boolean(children)) : open
  if (!visible)
    return null

  const pos = placeTooltip({
    x,
    y,
    containerWidth,
    containerHeight,
    offset,
    follow,
    fixedY,
  })

  const tooltipStyle: CSSProperties = {
    left: `${pos.left}px`,
    top: `${pos.top}px`,
    ...style,
  }

  return (
    <div
      ref={ref}
      role="tooltip"
      className={cn('tx-chart-tooltip', className)}
      style={tooltipStyle}
      {...rest}
    >
      {children ?? (
        <>
          {title && <div className="tx-chart-tooltip__title">{title}</div>}
          {rows.length > 0 && (
            <div className="tx-chart-tooltip__rows">
              {rows.map((row, idx) => (
                <div key={`${row.name}-${idx}`} className="tx-chart-tooltip__row">
                  <span className="tx-chart-tooltip__key">
                    <span className="tx-chart-tooltip__dot" style={{ backgroundColor: row.color }} aria-hidden="true" />
                    <span className="tx-chart-tooltip__name">{row.name}</span>
                  </span>
                  <span className="tx-chart-tooltip__val">{row.value}</span>
                </div>
              ))}
            </div>
          )}
          {hiddenCount > 0 && <div className="tx-chart-tooltip__more">{moreLabel(hiddenCount)}</div>}
          {footer && <div className="tx-chart-tooltip__footer">{footer}</div>}
        </>
      )}
    </div>
  )
})
TxChartTooltip.displayName = 'TxChartTooltip'

export interface TxTimeseriesSkeletonProps extends HTMLAttributes<HTMLDivElement> {
  height?: number
  ariaLabel?: string
}

export const TxTimeseriesSkeleton = forwardRef<HTMLDivElement, TxTimeseriesSkeletonProps>((
  { height = 320, ariaLabel = 'Loading chart', className, style, ...rest },
  ref,
) => (
  <div
    ref={ref}
    className={cn('tx-chart-skeleton', className)}
    style={{ height: `${height}px`, ...style }}
    role="status"
    aria-label={ariaLabel}
    {...rest}
  >
    <TxSkeleton loading width="100%" height={Math.max(80, height - 24)} radius={10} />
  </div>
))
TxTimeseriesSkeleton.displayName = 'TxTimeseriesSkeleton'

export type LineCurve = 'monotone' | 'linear' | 'step'

export interface CartesianSeriesProps {
  data: Array<[number, number]>
  color?: string
  seriesIndex?: number
  dashed?: boolean
}

export interface LineSeriesProps extends CartesianSeriesProps {
  curve?: LineCurve
  strokeWidth?: number
}

export function TxLineSeries({ data, color, seriesIndex = 0, curve = 'monotone', dashed = false, strokeWidth = 2 }: LineSeriesProps) {
  const ctx = useChartContext()
  const stroke = color ?? ctx.colorFor(seriesIndex)
  const pts = data.map(([x, y]) => ({ x: ctx.scaleX(x), y: ctx.scaleY(y) }))
  const d = curve === 'linear'
    ? pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')
    : curve === 'step'
      ? pts.map((p, i) => (i === 0 ? `M ${p.x.toFixed(2)} ${p.y.toFixed(2)}` : `H ${p.x.toFixed(2)} V ${p.y.toFixed(2)}`)).join(' ')
      : buildSmoothPath(pts)
  return (
    <path
      className="tx-chart-series tx-chart-series--line"
      d={d}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeDasharray={dashed ? '5 4' : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
}

export interface AreaSeriesProps extends LineSeriesProps {
  fillOpacity?: number
}

export function TxAreaSeries({ data, color, seriesIndex = 0, curve = 'monotone', fillOpacity = 0.18 }: AreaSeriesProps) {
  const ctx = useChartContext()
  const fill = color ?? ctx.colorFor(seriesIndex)
  const pts = data.map(([x, y]) => ({ x: ctx.scaleX(x), y: ctx.scaleY(y) }))
  if (pts.length < 2)
    return null
  const strokePath = curve === 'linear'
    ? pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')
    : buildSmoothPath(pts)
  const baseY = ctx.plot.y + ctx.plot.height
  const first = pts[0]!
  const last = pts[pts.length - 1]!
  const areaPath = `${strokePath} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`
  return <path className="tx-chart-series tx-chart-series--area" d={areaPath} fill={fill} fillOpacity={fillOpacity} />
}

export interface BarSeriesProps extends CartesianSeriesProps {
  barWidth?: number
}

export function TxBarSeries({ data, color, seriesIndex = 0, barWidth = 14 }: BarSeriesProps) {
  const ctx = useChartContext()
  const fill = color ?? ctx.colorFor(seriesIndex)
  const baseY = ctx.plot.y + ctx.plot.height
  return (
    <g className="tx-chart-series tx-chart-series--bar">
      {data.map(([x, y], i) => {
        const px = ctx.scaleX(x)
        const py = ctx.scaleY(y)
        const h = Math.max(1, baseY - py)
        return (
          <rect
            key={i}
            x={px - barWidth / 2}
            y={py}
            width={barWidth}
            height={h}
            rx={3}
            fill={fill}
          />
        )
      })}
    </g>
  )
}

export interface ScatterSeriesProps extends CartesianSeriesProps {
  radius?: number
}

export function TxScatterSeries({ data, color, seriesIndex = 0, radius = 4 }: ScatterSeriesProps) {
  const ctx = useChartContext()
  const fill = color ?? ctx.colorFor(seriesIndex)
  return (
    <g className="tx-chart-series tx-chart-series--scatter">
      {data.map(([x, y], i) => (
        <circle key={i} cx={ctx.scaleX(x)} cy={ctx.scaleY(y)} r={radius} fill={fill} />
      ))}
    </g>
  )
}

export interface ArcSliceDatum {
  name: string
  value: number
  color?: string
}

export interface ArcSeriesProps {
  data: ArcSliceDatum[]
  innerRadius?: number
  outerRadius?: number
}

export function TxArcSeries({ data, innerRadius = 0, outerRadius }: ArcSeriesProps) {
  const ctx = useChartContext()
  const cx = ctx.plot.x + ctx.plot.width / 2
  const cy = ctx.plot.y + ctx.plot.height / 2
  const rOut = outerRadius ?? Math.min(ctx.plot.width, ctx.plot.height) * 0.42
  const total = data.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1
  let angle = -Math.PI / 2
  return (
    <g className="tx-chart-series tx-chart-series--arc">
      {data.map((item, idx) => {
        const sweep = (Math.max(0, item.value) / total) * Math.PI * 2
        const d = describeArcSlice(cx, cy, innerRadius, rOut, angle, angle + sweep)
        angle += sweep
        return (
          <path
            key={`${item.name}-${idx}`}
            d={d}
            fill={item.color ?? ctx.colorFor(idx)}
          />
        )
      })}
    </g>
  )
}
