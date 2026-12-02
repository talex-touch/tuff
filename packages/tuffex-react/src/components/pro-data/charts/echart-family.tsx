import type { HTMLAttributes, KeyboardEvent, PointerEvent } from 'react'
import type { TooltipRow } from './primitives'
import { forwardRef, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../../utils/cn'
import { buildSmoothPath } from '../metric-card-geometry'
import { clampNumber, useAutoTheme, useElementSize } from '../shared'
import {
  ChartPalette,
  DEFAULT_MAP_SCALE_VARS,
  describeArcSlice,
  describeArcStroke,
  formatChartNumber,
  generateNiceTicks,
  polarToCartesian,
  rampColor,
  rampGradient,
} from './palette'
import { TxChartLegendItem, TxChartTooltip, TxTimeseriesSkeleton } from './primitives'

export type EChartThemePreference = 'auto' | 'light' | 'dark'
export type EChartOption = Record<string, any>

export interface EChartEventParams {
  componentType?: string
  seriesType?: string
  seriesIndex?: number
  seriesName?: string
  name?: string
  dataIndex?: number
  data?: unknown
  value?: unknown
  color?: string
}

export interface EChartSharedProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onClick'> {
  option?: EChartOption
  width?: number
  height?: number | string
  theme?: EChartThemePreference
  ariaLabel?: string
  loading?: boolean
  onChartClick?: (params: EChartEventParams) => void
  onChartHover?: (params: EChartEventParams | null) => void
}

function resolveNumericHeight(height: number | string | undefined, fallback = 320): number {
  if (typeof height === 'number' && Number.isFinite(height))
    return height
  if (typeof height === 'string') {
    const parsed = Number.parseFloat(height)
    if (Number.isFinite(parsed) && parsed > 0)
      return parsed
  }
  return fallback
}

function seriesColor(explicit: string | undefined, index: number): string {
  return explicit ?? ChartPalette.categoricalVar(index)
}

/* ─── TxLineChart ──────────────────────────────────────────────────────────── */

export interface LineChartSeriesInput {
  name: string
  data: number[] | Array<[number, number]>
  color?: string
  area?: boolean
  smooth?: boolean
  stack?: string
  dashed?: boolean
}

export interface LineChartProps extends EChartSharedProps {
  series: LineChartSeriesInput[]
  categories?: string[]
  xAxisName?: string
  yAxisName?: string
  showLegend?: boolean
  grid?: boolean
  zoom?: boolean
  cooperativeWheel?: boolean
}

export const TxLineChart = forwardRef<HTMLDivElement, LineChartProps>((
  {
    series,
    categories,
    xAxisName,
    yAxisName,
    showLegend,
    grid = true,
    width,
    height = 320,
    theme = 'auto',
    ariaLabel = 'Line chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 320)
  const resolvedTheme = useAutoTheme(theme)
  const legendVisible = showLegend ?? series.length > 1
  const svgHeight = Math.max(120, numericHeight - (legendVisible ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 520, svgHeight)

  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const visibleSeries = useMemo(
    () => series.map((s, idx) => ({ ...s, _idx: idx })).filter(s => !hidden[s.name]),
    [series, hidden],
  )

  const pad = { top: 18, right: 18, bottom: xAxisName ? 42 : 30, left: yAxisName ? 56 : 46 }
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, box.height - pad.top - pad.bottom)

  const maxCount = Math.max(
    categories?.length ?? 0,
    ...series.map(s => s.data.length),
    1,
  )
  const paired = series.some(s => Array.isArray(s.data[0]))

  const computed = useMemo(() => {
    const stackAccum = new Map<string, number[]>()
    const resolved = visibleSeries.map((entry) => {
      const pts = entry.data.map((raw, i) => {
        const x = Array.isArray(raw) ? raw[0] : i
        const rawY = Array.isArray(raw) ? raw[1] : raw
        let y = rawY
        if (entry.stack) {
          const acc = stackAccum.get(entry.stack) ?? Array.from({ length: maxCount }, () => 0)
          const base = acc[i] ?? 0
          y = base + rawY
          acc[i] = y
          stackAccum.set(entry.stack, acc)
        }
        return { x, y, rawY }
      })
      return { entry, pts }
    })

    const allX = resolved.flatMap(r => r.pts.map(p => p.x))
    const allY = resolved.flatMap(r => r.pts.map(p => p.y))
    const xMin = paired && allX.length ? Math.min(...allX) : 0
    const xMax = paired && allX.length ? Math.max(...allX) : Math.max(1, maxCount - 1)
    const rawYMin = allY.length ? Math.min(0, ...allY) : 0
    const rawYMax = allY.length ? Math.max(...allY) : 100
    const yTicks = generateNiceTicks(rawYMin, rawYMax, 5)
    const yMin = yTicks[0] ?? 0
    const yMax = yTicks[yTicks.length - 1] ?? 100
    const xSpan = xMax - xMin || 1
    const ySpan = yMax - yMin || 1

    const sx = (x: number) => pad.left + ((x - xMin) / xSpan) * plotW
    const sy = (y: number) => pad.top + plotH - ((y - yMin) / ySpan) * plotH

    const paths = resolved.map(({ entry, pts }) => {
      const coords = pts.map(p => ({ x: sx(p.x), y: sy(p.y), rawY: p.rawY, rawX: p.x }))
      const smooth = entry.smooth ?? true
      const d = smooth
        ? buildSmoothPath(coords)
        : coords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')
      const baseY = pad.top + plotH
      const areaD = entry.area && coords.length >= 2
        ? `${d} L ${coords[coords.length - 1]!.x.toFixed(2)} ${baseY.toFixed(2)} L ${coords[0]!.x.toFixed(2)} ${baseY.toFixed(2)} Z`
        : ''
      return {
        entry,
        color: seriesColor(entry.color, entry._idx),
        coords,
        d,
        areaD,
      }
    })

    return { paths, yTicks, xMin, xMax, sx, sy }
  }, [visibleSeries, maxCount, paired, pad.left, pad.top, plotW, plotH])

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const handleMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    setPointerPos({ x, y })
    const ratio = clampNumber((x - pad.left) / plotW, 0, 1)
    const idx = Math.round(ratio * Math.max(0, maxCount - 1))
    setHoveredIdx(idx)
    const first = computed.paths[0]
    const pt = first?.coords[idx]
    onChartHover?.(pt
      ? {
          componentType: 'series',
          seriesType: 'line',
          seriesName: first.entry.name,
          name: categories?.[idx] ?? String(pt.rawX),
          dataIndex: idx,
          value: pt.rawY,
          color: first.color,
        }
      : null)
  }

  const tooltipRows: TooltipRow[] = hoveredIdx !== null
    ? computed.paths
        .filter(p => p.coords[hoveredIdx] !== undefined)
        .map(p => ({
          name: p.entry.name,
          color: p.color,
          value: formatChartNumber(p.coords[hoveredIdx]!.rawY),
        }))
    : []

  const xLabels = categories ?? Array.from({ length: maxCount }, (_, i) => String(i + 1))
  const labelStep = Math.max(1, Math.ceil(xLabels.length / 7))

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-line-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {legendVisible && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {series.map((s, i) => (
            <TxChartLegendItem
              key={s.name}
              label={s.name}
              color={seriesColor(s.color, i)}
              variant="line"
              active={!hidden[s.name]}
              onToggle={() => setHidden(prev => ({ ...prev, [s.name]: !prev[s.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerMove={handleMove}
          onPointerLeave={() => {
            setHoveredIdx(null)
            onChartHover?.(null)
          }}
        >
          {grid && computed.yTicks.map((t, i) => (
            <line
              key={`g-${i}`}
              className="tx-chart-grid__line"
              x1={pad.left}
              x2={pad.left + plotW}
              y1={computed.sy(t)}
              y2={computed.sy(t)}
            />
          ))}

          <line className="tx-chart-axis__line" x1={pad.left} x2={pad.left + plotW} y1={pad.top + plotH} y2={pad.top + plotH} />

          {computed.yTicks.map((t, i) => (
            <text key={`yt-${i}`} className="tx-chart-axis__tick" x={pad.left - 8} y={computed.sy(t) + 3.5} textAnchor="end">
              {formatChartNumber(t)}
            </text>
          ))}

          {xLabels.map((lbl, i) => (i % labelStep === 0 || i === xLabels.length - 1)
            ? (
                <text
                  key={`xt-${i}`}
                  className="tx-chart-axis__tick"
                  x={computed.sx(i)}
                  y={pad.top + plotH + 16}
                  textAnchor="middle"
                >
                  {lbl}
                </text>
              )
            : null)}

          {xAxisName && (
            <text className="tx-chart-axis__name" x={pad.left + plotW / 2} y={box.height - 4} textAnchor="middle">
              {xAxisName}
            </text>
          )}
          {yAxisName && (
            <text className="tx-chart-axis__name" x={pad.left} y={12} textAnchor="start">
              {yAxisName}
            </text>
          )}

          {computed.paths.map(p => (
            <g key={p.entry.name}>
              {p.areaD && <path d={p.areaD} fill={p.color} fillOpacity={0.16} />}
              {p.d && (
                <path
                  d={p.d}
                  fill="none"
                  stroke={p.color}
                  strokeWidth={2}
                  strokeDasharray={p.entry.dashed ? '5 4' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {hoveredIdx !== null && p.coords[hoveredIdx] && (
                <circle
                  cx={p.coords[hoveredIdx]!.x}
                  cy={p.coords[hoveredIdx]!.y}
                  r={4}
                  fill={p.color}
                  className="tx-echart__point"
                  onClick={() => onChartClick?.({
                    componentType: 'series',
                    seriesType: 'line',
                    seriesName: p.entry.name,
                    dataIndex: hoveredIdx,
                    name: xLabels[hoveredIdx],
                    value: p.coords[hoveredIdx]!.rawY,
                    color: p.color,
                  })}
                />
              )}
            </g>
          ))}

          {hoveredIdx !== null && computed.paths[0]?.coords[hoveredIdx] && (
            <line
              className="tx-echart__crosshair"
              x1={computed.paths[0].coords[hoveredIdx]!.x}
              x2={computed.paths[0].coords[hoveredIdx]!.x}
              y1={pad.top}
              y2={pad.top + plotH}
            />
          )}
        </svg>

        {hoveredIdx !== null && tooltipRows.length > 0 && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={xLabels[hoveredIdx] ?? String(hoveredIdx + 1)}
            rows={tooltipRows}
          />
        )}
      </div>
    </div>
  )
})
TxLineChart.displayName = 'TxLineChart'

/* ─── TxBarChart ───────────────────────────────────────────────────────────── */

export interface BarChartSeriesInput {
  name: string
  data: number[]
  color?: string
  stack?: string
}

export interface BarChartProps extends EChartSharedProps {
  series: BarChartSeriesInput[]
  categories?: string[]
  xAxisName?: string
  yAxisName?: string
  showLegend?: boolean
  grid?: boolean
  stacked?: boolean
  horizontal?: boolean
  barWidth?: number | string
  showLabel?: boolean
  zoom?: boolean
  cooperativeWheel?: boolean
}

export const TxBarChart = forwardRef<HTMLDivElement, BarChartProps>((
  {
    series,
    categories,
    xAxisName,
    yAxisName,
    showLegend,
    grid = true,
    stacked = false,
    horizontal = false,
    barWidth,
    showLabel = false,
    width,
    height = 320,
    theme = 'auto',
    ariaLabel = 'Bar chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 320)
  const resolvedTheme = useAutoTheme(theme)
  const legendVisible = showLegend ?? series.length > 1
  const svgHeight = Math.max(120, numericHeight - (legendVisible ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 520, svgHeight)

  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hoveredCat, setHoveredCat] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const visibleSeries = useMemo(
    () => series.map((s, idx) => ({ ...s, _idx: idx })).filter(s => !hidden[s.name]),
    [series, hidden],
  )

  const catCount = Math.max(categories?.length ?? 0, ...series.map(s => s.data.length), 1)
  const catLabels = categories ?? Array.from({ length: catCount }, (_, i) => String(i + 1))

  const pad = { top: 18, right: 20, bottom: xAxisName ? 42 : 30, left: horizontal ? 72 : 48 }
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, box.height - pad.top - pad.bottom)

  const layout = useMemo(() => {
    const stackKeys = new Map<string, number>()
    const groupIds: string[] = []
    for (const s of visibleSeries) {
      const key = s.stack ?? (stacked ? '__stack__' : `__own_${s._idx}`)
      if (!stackKeys.has(key)) {
        stackKeys.set(key, groupIds.length)
        groupIds.push(key)
      }
    }

    const totalsPerCat = Array.from({ length: catCount }, () => new Map<string, number>())
    for (const s of visibleSeries) {
      const key = s.stack ?? (stacked ? '__stack__' : `__own_${s._idx}`)
      for (let i = 0; i < catCount; i += 1) {
        const val = s.data[i] ?? 0
        const map = totalsPerCat[i]!
        map.set(key, (map.get(key) ?? 0) + val)
      }
    }

    let maxVal = 0
    for (const map of totalsPerCat) {
      for (const v of map.values())
        maxVal = Math.max(maxVal, v)
    }
    const ticks = generateNiceTicks(0, maxVal || 100, 5)
    const domainMax = ticks[ticks.length - 1] ?? 100

    const laneCount = Math.max(1, groupIds.length)
    const slotSize = (horizontal ? plotH : plotW) / catCount
    const explicitW = typeof barWidth === 'number' ? barWidth : undefined
    const barThick = explicitW ?? clampNumber((slotSize * 0.72) / laneCount, 6, 36)

    const runningBases = Array.from({ length: catCount }, () => new Map<string, number>())
    const rects: Array<{
      seriesName: string
      catIdx: number
      value: number
      color: string
      x: number
      y: number
      w: number
      h: number
    }> = []

    for (const s of visibleSeries) {
      const key = s.stack ?? (stacked ? '__stack__' : `__own_${s._idx}`)
      const laneIdx = stackKeys.get(key) ?? 0
      const color = seriesColor(s.color, s._idx)
      for (let i = 0; i < catCount; i += 1) {
        const val = Math.max(0, s.data[i] ?? 0)
        const base = runningBases[i]!.get(key) ?? 0
        runningBases[i]!.set(key, base + val)
        const totalBand = barThick * laneCount + Math.max(0, laneCount - 1) * 3
        const laneOffset = (slotSize - totalBand) / 2 + laneIdx * (barThick + 3)

        if (horizontal) {
          const x = pad.left + (base / domainMax) * plotW
          const w = Math.max(1, (val / domainMax) * plotW)
          const y = pad.top + i * slotSize + laneOffset
          rects.push({ seriesName: s.name, catIdx: i, value: val, color, x, y, w, h: barThick })
        }
        else {
          const x = pad.left + i * slotSize + laneOffset
          const h = Math.max(1, (val / domainMax) * plotH)
          const y = pad.top + plotH - ((base + val) / domainMax) * plotH
          rects.push({ seriesName: s.name, catIdx: i, value: val, color, x, y, w: barThick, h })
        }
      }
    }

    return { rects, ticks, domainMax, slotSize }
  }, [visibleSeries, stacked, horizontal, barWidth, catCount, pad.left, pad.top, plotW, plotH])

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const tooltipRows: TooltipRow[] = hoveredCat !== null
    ? visibleSeries.map(s => ({
        name: s.name,
        color: seriesColor(s.color, s._idx),
        value: formatChartNumber(s.data[hoveredCat] ?? 0),
      }))
    : []

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-bar-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {legendVisible && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {series.map((s, i) => (
            <TxChartLegendItem
              key={s.name}
              label={s.name}
              color={seriesColor(s.color, i)}
              variant="square"
              active={!hidden[s.name]}
              onToggle={() => setHidden(prev => ({ ...prev, [s.name]: !prev[s.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHoveredCat(null)
            onChartHover?.(null)
          }}
        >
          {grid && layout.ticks.map((t, i) => {
            const ratio = t / (layout.domainMax || 1)
            return horizontal
              ? (
                  <line
                    key={`g-${i}`}
                    className="tx-chart-grid__line"
                    x1={pad.left + ratio * plotW}
                    x2={pad.left + ratio * plotW}
                    y1={pad.top}
                    y2={pad.top + plotH}
                  />
                )
              : (
                  <line
                    key={`g-${i}`}
                    className="tx-chart-grid__line"
                    x1={pad.left}
                    x2={pad.left + plotW}
                    y1={pad.top + plotH - ratio * plotH}
                    y2={pad.top + plotH - ratio * plotH}
                  />
                )
          })}

          {layout.ticks.map((t, i) => {
            const ratio = t / (layout.domainMax || 1)
            return horizontal
              ? (
                  <text key={`vt-${i}`} className="tx-chart-axis__tick" x={pad.left + ratio * plotW} y={pad.top + plotH + 16} textAnchor="middle">
                    {formatChartNumber(t)}
                  </text>
                )
              : (
                  <text key={`vt-${i}`} className="tx-chart-axis__tick" x={pad.left - 8} y={pad.top + plotH - ratio * plotH + 3.5} textAnchor="end">
                    {formatChartNumber(t)}
                  </text>
                )
          })}

          {catLabels.map((lbl, i) => (
            horizontal
              ? (
                  <text key={`ct-${i}`} className="tx-chart-axis__tick" x={pad.left - 8} y={pad.top + (i + 0.5) * layout.slotSize + 3.5} textAnchor="end">
                    {lbl}
                  </text>
                )
              : (
                  <text key={`ct-${i}`} className="tx-chart-axis__tick" x={pad.left + (i + 0.5) * layout.slotSize} y={pad.top + plotH + 16} textAnchor="middle">
                    {lbl}
                  </text>
                )
          ))}

          {xAxisName && (
            <text className="tx-chart-axis__name" x={pad.left + plotW / 2} y={box.height - 4} textAnchor="middle">
              {xAxisName}
            </text>
          )}
          {yAxisName && (
            <text className="tx-chart-axis__name" x={pad.left} y={12} textAnchor="start">
              {yAxisName}
            </text>
          )}

          {layout.rects.map((bar, i) => (
            <g key={`${bar.seriesName}-${bar.catIdx}-${i}`}>
              <rect
                className={cn('tx-echart__bar', { 'is-hovered': hoveredCat === bar.catIdx })}
                x={bar.x}
                y={bar.y}
                width={bar.w}
                height={bar.h}
                rx={3}
                fill={bar.color}
                fillOpacity={hoveredCat === null || hoveredCat === bar.catIdx ? 1 : 0.45}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  if (rect)
                    setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                  setHoveredCat(bar.catIdx)
                  onChartHover?.({
                    componentType: 'series',
                    seriesType: 'bar',
                    seriesName: bar.seriesName,
                    name: catLabels[bar.catIdx],
                    dataIndex: bar.catIdx,
                    value: bar.value,
                    color: bar.color,
                  })
                }}
                onClick={() => onChartClick?.({
                  componentType: 'series',
                  seriesType: 'bar',
                  seriesName: bar.seriesName,
                  name: catLabels[bar.catIdx],
                  dataIndex: bar.catIdx,
                  value: bar.value,
                  color: bar.color,
                })}
              />
              {showLabel && (
                <text
                  className="tx-echart__value-label"
                  x={horizontal ? bar.x + bar.w + 4 : bar.x + bar.w / 2}
                  y={horizontal ? bar.y + bar.h / 2 + 3.5 : bar.y - 4}
                  textAnchor={horizontal ? 'start' : 'middle'}
                >
                  {formatChartNumber(bar.value)}
                </text>
              )}
            </g>
          ))}
        </svg>

        {hoveredCat !== null && tooltipRows.length > 0 && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={catLabels[hoveredCat]}
            rows={tooltipRows}
          />
        )}
      </div>
    </div>
  )
})
TxBarChart.displayName = 'TxBarChart'

/* ─── TxPieChart ───────────────────────────────────────────────────────────── */

export interface PieChartDatum {
  name: string
  value: number
  color?: string
}

export interface PieChartProps extends EChartSharedProps {
  data: PieChartDatum[]
  donut?: boolean | number
  roseType?: boolean
  showLegend?: boolean
  labelPosition?: 'outside' | 'inside' | 'center'
  centerLabel?: string
  unit?: string
}

export const TxPieChart = forwardRef<HTMLDivElement, PieChartProps>((
  {
    data,
    donut = false,
    roseType = false,
    showLegend = true,
    centerLabel,
    unit,
    width,
    height = 300,
    theme = 'auto',
    ariaLabel = 'Pie chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 300)
  const resolvedTheme = useAutoTheme(theme)
  const svgHeight = Math.max(120, numericHeight - (showLegend ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 360, svgHeight)

  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const visible = useMemo(
    () => data.map((d, idx) => ({ ...d, _idx: idx })).filter(d => !hidden[d.name] && d.value > 0),
    [data, hidden],
  )
  const total = visible.reduce((sum, d) => sum + d.value, 0) || 1
  const maxVal = Math.max(...visible.map(d => d.value), 1)
  const cx = box.width / 2
  const cy = box.height / 2
  const outerR = Math.max(24, Math.min(box.width, box.height) * 0.38)
  const innerPct = donut === true ? 0.6 : typeof donut === 'number' ? clampNumber(donut, 0, 90) / 100 : 0
  const innerR = outerR * innerPct

  const slices = useMemo(() => {
    let angle = -Math.PI / 2
    return visible.map((d) => {
      const share = d.value / total
      const sweep = share * Math.PI * 2
      const r = roseType ? innerR + (outerR - innerR) * (0.35 + 0.65 * (d.value / maxVal)) : outerR
      const midAngle = angle + sweep / 2
      const path = describeArcSlice(cx, cy, innerR, r, angle, angle + sweep)
      angle += sweep
      return {
        datum: d,
        color: seriesColor(d.color, d._idx),
        path,
        share,
        midAngle,
      }
    })
  }, [visible, total, roseType, innerR, outerR, maxVal, cx, cy])

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const hovered = hoveredIdx !== null ? slices[hoveredIdx] : undefined

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-pie-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {showLegend && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {data.map((d, i) => (
            <TxChartLegendItem
              key={d.name}
              label={d.name}
              color={seriesColor(d.color, i)}
              active={!hidden[d.name]}
              onToggle={() => setHidden(prev => ({ ...prev, [d.name]: !prev[d.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHoveredIdx(null)
            onChartHover?.(null)
          }}
        >
          {slices.map((slice, i) => {
            const isHovered = hoveredIdx === i
            const offset = isHovered ? 5 : 0
            const dx = Math.cos(slice.midAngle) * offset
            const dy = Math.sin(slice.midAngle) * offset
            return (
              <path
                key={slice.datum.name}
                className={cn('tx-echart__slice', { 'is-hovered': isHovered })}
                d={slice.path}
                fill={slice.color}
                fillOpacity={hoveredIdx === null || isHovered ? 1 : 0.5}
                transform={`translate(${dx.toFixed(2)}, ${dy.toFixed(2)})`}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  if (rect)
                    setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                  setHoveredIdx(i)
                  onChartHover?.({
                    componentType: 'series',
                    seriesType: 'pie',
                    name: slice.datum.name,
                    dataIndex: slice.datum._idx,
                    value: slice.datum.value,
                    color: slice.color,
                  })
                }}
                onClick={() => onChartClick?.({
                  componentType: 'series',
                  seriesType: 'pie',
                  name: slice.datum.name,
                  dataIndex: slice.datum._idx,
                  value: slice.datum.value,
                  color: slice.color,
                })}
              />
            )
          })}

          {centerLabel && innerR > 12 && (
            <text className="tx-echart__center-label" x={cx} y={cy + 4} textAnchor="middle">
              {centerLabel}
            </text>
          )}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.datum.name}
            rows={[{
              name: `${Math.round(hovered.share * 100)}%`,
              color: hovered.color,
              value: `${formatChartNumber(hovered.datum.value)}${unit ? ` ${unit}` : ''}`,
            }]}
          />
        )}
      </div>
    </div>
  )
})
TxPieChart.displayName = 'TxPieChart'

/* ─── TxFunnelChart ────────────────────────────────────────────────────────── */

export interface FunnelChartDatum {
  name: string
  value: number
  color?: string
}

export interface FunnelChartProps extends EChartSharedProps {
  data: FunnelChartDatum[]
  sort?: 'descending' | 'ascending' | 'none'
  gap?: number
  minSize?: string
  maxSize?: string
  labelPosition?: 'inside' | 'outside' | 'left' | 'right'
  showLabel?: boolean
  showLegend?: boolean
  unit?: string
}

export const TxFunnelChart = forwardRef<HTMLDivElement, FunnelChartProps>((
  {
    data,
    sort = 'descending',
    gap = 4,
    showLabel = true,
    showLegend = true,
    unit,
    width,
    height = 300,
    theme = 'auto',
    ariaLabel = 'Funnel chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 300)
  const resolvedTheme = useAutoTheme(theme)
  const svgHeight = Math.max(120, numericHeight - (showLegend ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 440, svgHeight)

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const ordered = useMemo(() => {
    const tagged = data.map((d, idx) => ({ ...d, _idx: idx }))
    if (sort === 'descending')
      return [...tagged].sort((a, b) => b.value - a.value)
    if (sort === 'ascending')
      return [...tagged].sort((a, b) => a.value - b.value)
    return tagged
  }, [data, sort])

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const baseVal = ordered[0]?.value || 1
  const maxVal = Math.max(...ordered.map(d => d.value), 1)
  const padX = 28
  const padY = 14
  const usableW = Math.max(40, box.width - padX * 2)
  const usableH = Math.max(40, box.height - padY * 2)
  const count = Math.max(1, ordered.length)
  const rowH = Math.max(12, (usableH - gap * (count - 1)) / count)
  const cx = box.width / 2

  const hovered = hoveredIdx !== null ? ordered[hoveredIdx] : undefined

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-funnel-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {showLegend && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {ordered.map((d, i) => (
            <TxChartLegendItem key={d.name} label={d.name} color={seriesColor(d.color, i)} />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHoveredIdx(null)
            onChartHover?.(null)
          }}
        >
          {ordered.map((item, i) => {
            const topW = Math.max(24, (item.value / maxVal) * usableW)
            const nextItem = ordered[i + 1]
            const botW = nextItem ? Math.max(18, (nextItem.value / maxVal) * usableW) : topW * 0.72
            const y0 = padY + i * (rowH + gap)
            const y1 = y0 + rowH
            const points = [
              `${(cx - topW / 2).toFixed(1)},${y0.toFixed(1)}`,
              `${(cx + topW / 2).toFixed(1)},${y0.toFixed(1)}`,
              `${(cx + botW / 2).toFixed(1)},${y1.toFixed(1)}`,
              `${(cx - botW / 2).toFixed(1)},${y1.toFixed(1)}`,
            ].join(' ')
            const color = seriesColor(item.color, i)
            const pct = Math.round((item.value / baseVal) * 100)
            return (
              <g key={item.name}>
                <polygon
                  className="tx-echart__funnel-stage"
                  points={points}
                  fill={color}
                  fillOpacity={hoveredIdx === null || hoveredIdx === i ? 0.92 : 0.45}
                  onPointerMove={(e) => {
                    const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                    if (rect)
                      setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                    setHoveredIdx(i)
                    onChartHover?.({
                      componentType: 'series',
                      seriesType: 'funnel',
                      name: item.name,
                      dataIndex: i,
                      value: item.value,
                      color,
                    })
                  }}
                  onClick={() => onChartClick?.({
                    componentType: 'series',
                    seriesType: 'funnel',
                    name: item.name,
                    dataIndex: i,
                    value: item.value,
                    color,
                  })}
                />
                {showLabel && (
                  <text className="tx-echart__funnel-label" x={cx} y={y0 + rowH / 2 + 4} textAnchor="middle">
                    {`${item.name} · ${pct}%`}
                  </text>
                )}
              </g>
            )
          })}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.name}
            rows={[{
              name: `${Math.round((hovered.value / baseVal) * 100)}%`,
              color: seriesColor(hovered.color, hoveredIdx ?? 0),
              value: `${formatChartNumber(hovered.value)}${unit ? ` ${unit}` : ''}`,
            }]}
          />
        )}
      </div>
    </div>
  )
})
TxFunnelChart.displayName = 'TxFunnelChart'

/* ─── TxRadarChart ─────────────────────────────────────────────────────────── */

export interface RadarIndicator {
  name: string
  max: number
  min?: number
}

export interface RadarSeriesInput {
  name: string
  data: number[]
  color?: string
  area?: boolean
}

export interface RadarChartProps extends EChartSharedProps {
  indicators: RadarIndicator[]
  series: RadarSeriesInput[]
  shape?: 'polygon' | 'circle'
  splitNumber?: number
  showLegend?: boolean
  showAxisName?: boolean
}

export const TxRadarChart = forwardRef<HTMLDivElement, RadarChartProps>((
  {
    indicators,
    series,
    shape = 'polygon',
    splitNumber = 4,
    showLegend,
    showAxisName = true,
    width,
    height = 300,
    theme = 'auto',
    ariaLabel = 'Radar chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 300)
  const resolvedTheme = useAutoTheme(theme)
  const legendVisible = showLegend ?? series.length > 1
  const svgHeight = Math.max(120, numericHeight - (legendVisible ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 360, svgHeight)

  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hoveredSeries, setHoveredSeries] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const cx = box.width / 2
  const cy = box.height / 2
  const radius = Math.max(24, Math.min(box.width, box.height) * 0.34)
  const n = Math.max(3, indicators.length)
  const angleFor = (idx: number) => -Math.PI / 2 + (idx / n) * Math.PI * 2
  const visible = series.map((s, idx) => ({ ...s, _idx: idx })).filter(s => !hidden[s.name])
  const hovered = hoveredSeries !== null ? visible[hoveredSeries] : undefined

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-radar-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {legendVisible && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {series.map((s, i) => (
            <TxChartLegendItem
              key={s.name}
              label={s.name}
              color={seriesColor(s.color, i)}
              active={!hidden[s.name]}
              onToggle={() => setHidden(prev => ({ ...prev, [s.name]: !prev[s.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHoveredSeries(null)
            onChartHover?.(null)
          }}
        >
          {Array.from({ length: splitNumber }, (_, ringIdx) => {
            const r = radius * ((ringIdx + 1) / splitNumber)
            if (shape === 'circle')
              return <circle key={`r-${ringIdx}`} className="tx-chart-grid__line" cx={cx} cy={cy} r={r} fill="none" />
            const pts = Array.from({ length: n }, (_, k) => {
              const p = polarToCartesian(cx, cy, r, angleFor(k))
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
            }).join(' ')
            return <polygon key={`r-${ringIdx}`} className="tx-chart-grid__line" points={pts} fill="none" />
          })}

          {indicators.map((ind, k) => {
            const p = polarToCartesian(cx, cy, radius, angleFor(k))
            const lbl = polarToCartesian(cx, cy, radius + 14, angleFor(k))
            return (
              <g key={ind.name}>
                <line className="tx-chart-grid__line" x1={cx} y1={cy} x2={p.x} y2={p.y} />
                {showAxisName && (
                  <text className="tx-chart-axis__tick" x={lbl.x} y={lbl.y + 3} textAnchor="middle">
                    {ind.name}
                  </text>
                )}
              </g>
            )
          })}

          {visible.map((s, sIdx) => {
            const color = seriesColor(s.color, s._idx)
            const pts = indicators.map((ind, k) => {
              const min = ind.min ?? 0
              const val = s.data[k] ?? min
              const ratio = clampNumber((val - min) / (ind.max - min || 1), 0, 1)
              return polarToCartesian(cx, cy, ratio * radius, angleFor(k))
            })
            const poly = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
            const active = hoveredSeries === null || hoveredSeries === sIdx
            return (
              <g key={s.name}>
                <polygon
                  points={poly}
                  fill={color}
                  fillOpacity={s.area ? (active ? 0.2 : 0.05) : 0.04}
                  stroke={color}
                  strokeWidth={2}
                  strokeOpacity={active ? 1 : 0.35}
                  onPointerMove={(e) => {
                    const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                    if (rect)
                      setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                    setHoveredSeries(sIdx)
                    onChartHover?.({ componentType: 'series', seriesType: 'radar', seriesName: s.name, value: s.data, color })
                  }}
                  onClick={() => onChartClick?.({ componentType: 'series', seriesType: 'radar', seriesName: s.name, value: s.data, color })}
                />
                {pts.map((p, k) => (
                  <circle key={k} cx={p.x} cy={p.y} r={3} fill={color} fillOpacity={active ? 1 : 0.35} />
                ))}
              </g>
            )
          })}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.name}
            rows={indicators.map((ind, k) => ({
              name: ind.name,
              color: seriesColor(hovered.color, hovered._idx),
              value: formatChartNumber(hovered.data[k] ?? 0),
            }))}
          />
        )}
      </div>
    </div>
  )
})
TxRadarChart.displayName = 'TxRadarChart'

/* ─── TxGaugeChart ─────────────────────────────────────────────────────────── */

export interface GaugeChartProps extends EChartSharedProps {
  value: number
  min?: number
  max?: number
  name?: string
  unit?: string
  precision?: number
  progress?: boolean
  segments?: number
  color?: string
}

export const TxGaugeChart = forwardRef<HTMLDivElement, GaugeChartProps>((
  {
    value,
    min = 0,
    max = 100,
    name,
    unit = '',
    precision = 0,
    progress = false,
    segments = 5,
    color,
    width,
    height = 240,
    theme = 'auto',
    ariaLabel = 'Gauge chart',
    loading = false,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 240)
  const resolvedTheme = useAutoTheme(theme)
  const box = useElementSize(hostRef, width, numericHeight, 260, numericHeight)

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const ratio = clampNumber((value - min) / (max - min || 1), 0, 1)
  const cx = box.width / 2
  const cy = progress ? box.height / 2 : box.height * 0.58
  const radius = Math.max(28, Math.min(box.width, box.height) * (progress ? 0.38 : 0.42))
  const startAngle = progress ? -Math.PI / 2 : (Math.PI * 3) / 4
  const totalSweep = progress ? Math.PI * 2 : (Math.PI * 3) / 2
  const endAngle = startAngle + totalSweep
  const activeEnd = startAngle + totalSweep * ratio
  const accent = color ?? ChartPalette.categoricalVar(0)
  const reading = `${Number.isFinite(value) ? value.toFixed(precision) : '0'}${unit}`

  const needleAngle = activeEnd
  const needleTip = polarToCartesian(cx, cy, radius * 0.72, needleAngle)

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-gauge-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      <svg
        className="tx-echart__svg"
        width={box.width}
        height={box.height}
        viewBox={`0 0 ${box.width} ${box.height}`}
        role="img"
        aria-label={`${ariaLabel}: ${reading}${name ? ` (${name})` : ''}`}
      >
        <path
          className="tx-gauge__track"
          d={describeArcStroke(cx, cy, radius, startAngle, endAngle)}
          fill="none"
          strokeWidth={10}
          strokeLinecap="round"
        />
        {ratio > 0.001 && (
          <path
            className="tx-gauge__fill"
            d={describeArcStroke(cx, cy, radius, startAngle, activeEnd)}
            fill="none"
            stroke={accent}
            strokeWidth={10}
            strokeLinecap="round"
          />
        )}

        {!progress && Array.from({ length: segments + 1 }, (_, i) => {
          const a = startAngle + (i / segments) * totalSweep
          const p1 = polarToCartesian(cx, cy, radius - 10, a)
          const p2 = polarToCartesian(cx, cy, radius - 17, a)
          const lblPos = polarToCartesian(cx, cy, radius - 26, a)
          const tickVal = min + (i / segments) * (max - min)
          return (
            <g key={i}>
              <line className="tx-chart-axis__line" x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />
              <text className="tx-chart-axis__tick" x={lblPos.x} y={lblPos.y + 3} textAnchor="middle">
                {formatChartNumber(tickVal)}
              </text>
            </g>
          )
        })}

        {!progress && (
          <g className="tx-gauge__needle">
            <line x1={cx} y1={cy} x2={needleTip.x} y2={needleTip.y} stroke={accent} strokeWidth={2.5} strokeLinecap="round" />
            <circle cx={cx} cy={cy} r={4.5} fill={accent} />
          </g>
        )}

        <text
          className="tx-gauge__value"
          x={cx}
          y={progress ? cy + 5 : cy + radius * 0.42}
          textAnchor="middle"
          fill={color ?? undefined}
        >
          {reading}
        </text>
        {name && (
          <text
            className="tx-gauge__name"
            x={cx}
            y={progress ? cy + 23 : cy + radius * 0.64}
            textAnchor="middle"
          >
            {name}
          </text>
        )}
      </svg>
    </div>
  )
})
TxGaugeChart.displayName = 'TxGaugeChart'

/* ─── TxHeatmapChart ───────────────────────────────────────────────────────── */

export interface HeatmapCell {
  row: number
  column: number
  rowLabel: string
  columnLabel: string
  value: number
}

export interface HeatmapSelection {
  rows: [number, number]
  columns: [number, number]
  cells: HeatmapCell[]
}

export interface HeatmapLabels {
  instructions: string
  selected: string
  cleared: string
  cell: string
}

export const HEATMAP_DEFAULT_LABELS: HeatmapLabels = {
  instructions: 'Drag across cells to select a region. Press Escape to clear selection.',
  selected: 'Selected {count} of {total} cells from {first} to {last}.',
  cleared: 'Selection cleared.',
  cell: '{column} / {row}: {value}',
}

export function heatmapSelection(
  values: number[][],
  rows: string[],
  columns: string[],
  rowRange: [number, number],
  colRange: [number, number],
): HeatmapSelection {
  const r0 = Math.max(0, Math.min(rowRange[0], rowRange[1]))
  const r1 = Math.min(rows.length - 1, Math.max(rowRange[0], rowRange[1]))
  const c0 = Math.max(0, Math.min(colRange[0], colRange[1]))
  const c1 = Math.min(columns.length - 1, Math.max(colRange[0], colRange[1]))
  const cells: HeatmapCell[] = []
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      const val = values[r]?.[c]
      if (typeof val === 'number' && Number.isFinite(val)) {
        cells.push({
          row: r,
          column: c,
          rowLabel: rows[r] ?? String(r),
          columnLabel: columns[c] ?? String(c),
          value: val,
        })
      }
    }
  }
  return { rows: [r0, r1], columns: [c0, c1], cells }
}

export interface HeatmapChartProps extends Omit<EChartSharedProps, 'onSelect'> {
  values: number[][]
  rows: string[]
  columns: string[]
  xAxisName?: string
  yAxisName?: string
  visualMap?: boolean
  min?: number
  max?: number
  showLabel?: boolean
  cellLabel?: (cell: HeatmapCell) => string
  unit?: string
  selectable?: boolean
  selection?: HeatmapSelection | null
  labels?: Partial<HeatmapLabels>
  onSelect?: (selection: HeatmapSelection | null) => void
}

export const TxHeatmapChart = forwardRef<HTMLDivElement, HeatmapChartProps>((
  {
    values,
    rows,
    columns,
    visualMap = true,
    min,
    max,
    showLabel = false,
    cellLabel,
    unit,
    selectable = true,
    selection: controlledSelection,
    width,
    height = 300,
    theme = 'auto',
    ariaLabel = 'Heatmap chart',
    loading = false,
    onSelect,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 300)
  const resolvedTheme = useAutoTheme(theme)
  const svgHeight = Math.max(120, numericHeight - (visualMap ? 28 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 480, svgHeight)

  const [internalSel, setInternalSel] = useState<HeatmapSelection | null>(null)
  const activeSelection = controlledSelection !== undefined ? controlledSelection : internalSel
  const [hovered, setHovered] = useState<HeatmapCell | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })
  const dragOriginRef = useRef<{ row: number, col: number } | null>(null)

  const flatVals = values.flat().filter(v => Number.isFinite(v))
  const minVal = min ?? (flatVals.length ? Math.min(...flatVals) : 0)
  const maxVal = max ?? (flatVals.length ? Math.max(...flatVals) : 100)
  const span = maxVal - minVal || 1

  const pad = { top: 14, right: 16, bottom: 28, left: 64 }
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, box.height - pad.top - pad.bottom)
  const colW = plotW / Math.max(1, columns.length)
  const rowH = plotH / Math.max(1, rows.length)

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  const commitSelection = (next: HeatmapSelection | null) => {
    if (controlledSelection === undefined)
      setInternalSel(next)
    onSelect?.(next)
  }

  const isSelected = (r: number, c: number) => {
    if (!activeSelection)
      return false
    return r >= activeSelection.rows[0] && r <= activeSelection.rows[1]
      && c >= activeSelection.columns[0] && c <= activeSelection.columns[1]
  }

  const handleKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === 'Escape' && activeSelection) {
      event.preventDefault()
      commitSelection(null)
    }
  }

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-heatmap-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          tabIndex={selectable ? 0 : undefined}
          aria-label={ariaLabel}
          onKeyDown={handleKeyDown}
          onPointerUp={() => { dragOriginRef.current = null }}
          onPointerLeave={() => {
            dragOriginRef.current = null
            setHovered(null)
            onChartHover?.(null)
          }}
        >
          {rows.map((rowLabel, rIdx) => {
            const y = pad.top + (rows.length - 1 - rIdx) * rowH
            return (
              <text key={`rl-${rIdx}`} className="tx-chart-axis__tick" x={pad.left - 8} y={y + rowH / 2 + 3.5} textAnchor="end">
                {rowLabel}
              </text>
            )
          })}

          {columns.map((colLabel, cIdx) => (
            <text key={`cl-${cIdx}`} className="tx-chart-axis__tick" x={pad.left + (cIdx + 0.5) * colW} y={pad.top + plotH + 16} textAnchor="middle">
              {colLabel}
            </text>
          ))}

          {rows.map((rowLabel, rIdx) =>
            columns.map((colLabel, cIdx) => {
              const val = values[rIdx]?.[cIdx]
              if (typeof val !== 'number' || !Number.isFinite(val))
                return null
              const cell: HeatmapCell = { row: rIdx, column: cIdx, rowLabel, columnLabel: colLabel, value: val }
              const ratio = clampNumber((val - minVal) / span, 0, 1)
              const fill = rampColor(ratio, DEFAULT_MAP_SCALE_VARS)
              const x = pad.left + cIdx * colW
              const y = pad.top + (rows.length - 1 - rIdx) * rowH
              const sel = isSelected(rIdx, cIdx)
              return (
                <g key={`${rIdx}-${cIdx}`}>
                  <rect
                    className={cn('tx-heatmap__cell', { 'is-selected': sel })}
                    x={x + 1}
                    y={y + 1}
                    width={Math.max(1, colW - 2)}
                    height={Math.max(1, rowH - 2)}
                    rx={3}
                    fill={fill}
                    onPointerDown={() => {
                      if (!selectable)
                        return
                      dragOriginRef.current = { row: rIdx, col: cIdx }
                      commitSelection(heatmapSelection(values, rows, columns, [rIdx, rIdx], [cIdx, cIdx]))
                    }}
                    onPointerMove={(e) => {
                      const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                      if (rect)
                        setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                      setHovered(cell)
                      onChartHover?.({ componentType: 'series', seriesType: 'heatmap', name: `${colLabel} / ${rowLabel}`, value: val, color: fill })
                      if (selectable && dragOriginRef.current) {
                        commitSelection(heatmapSelection(
                          values,
                          rows,
                          columns,
                          [dragOriginRef.current.row, rIdx],
                          [dragOriginRef.current.col, cIdx],
                        ))
                      }
                    }}
                    onClick={() => onChartClick?.({ componentType: 'series', seriesType: 'heatmap', name: `${colLabel} / ${rowLabel}`, value: val, color: fill })}
                  />
                  {showLabel && (
                    <text className="tx-heatmap__label" x={x + colW / 2} y={y + rowH / 2 + 3.5} textAnchor="middle">
                      {cellLabel ? cellLabel(cell) : formatChartNumber(val)}
                    </text>
                  )}
                </g>
              )
            }),
          )}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={`${hovered.columnLabel} · ${hovered.rowLabel}`}
            rows={[{
              name: 'Value',
              color: rampColor((hovered.value - minVal) / span, DEFAULT_MAP_SCALE_VARS),
              value: `${cellLabel ? cellLabel(hovered) : formatChartNumber(hovered.value)}${unit ? ` ${unit}` : ''}`,
            }]}
          />
        )}
      </div>

      {visualMap && (
        <div className="tx-heatmap__legend">
          <span>{formatChartNumber(minVal)}</span>
          <span className="tx-heatmap__ramp" style={{ background: rampGradient(DEFAULT_MAP_SCALE_VARS) }} />
          <span>{formatChartNumber(maxVal)}</span>
        </div>
      )}
    </div>
  )
})
TxHeatmapChart.displayName = 'TxHeatmapChart'

/* ─── TxTreemapChart ───────────────────────────────────────────────────────── */

export interface TreemapNode {
  name: string
  value?: number
  color?: string
  children?: TreemapNode[]
}

export interface TreemapChartProps extends EChartSharedProps {
  data: TreemapNode[]
  maxDepth?: number
  showBreadcrumb?: boolean
  showLabel?: boolean
  unit?: string
  roam?: boolean
  cooperativeWheel?: boolean
}

function treemapNodeWeight(node: TreemapNode): number {
  if (typeof node.value === 'number' && Number.isFinite(node.value))
    return Math.max(0, node.value)
  if (node.children?.length)
    return node.children.reduce((acc, c) => acc + treemapNodeWeight(c), 0)
  return 0
}

interface TreemapTile {
  node: TreemapNode
  value: number
  color: string
  x: number
  y: number
  w: number
  h: number
}

function layoutTreemap(
  nodes: TreemapNode[],
  x: number,
  y: number,
  w: number,
  h: number,
): TreemapTile[] {
  const items = nodes
    .map((node, idx) => ({ node, value: treemapNodeWeight(node), color: seriesColor(node.color, idx) }))
    .filter(item => item.value > 0)
    .sort((a, b) => b.value - a.value)

  const tiles: TreemapTile[] = []
  let cx = x
  let cy = y
  let cw = w
  let ch = h
  let remaining = items.reduce((sum, i) => sum + i.value, 0) || 1

  for (const item of items) {
    const frac = item.value / remaining
    if (cw >= ch) {
      const tw = cw * frac
      tiles.push({ ...item, x: cx, y: cy, w: tw, h: ch })
      cx += tw
      cw -= tw
    }
    else {
      const th = ch * frac
      tiles.push({ ...item, x: cx, y: cy, w: cw, h: th })
      cy += th
      ch -= th
    }
    remaining -= item.value
  }
  return tiles
}

export const TxTreemapChart = forwardRef<HTMLDivElement, TreemapChartProps>((
  {
    data,
    showBreadcrumb = false,
    showLabel = true,
    unit,
    width,
    height = 300,
    theme = 'auto',
    ariaLabel = 'Treemap chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 300)
  const resolvedTheme = useAutoTheme(theme)
  const [drillPath, setDrillPath] = useState<TreemapNode[]>([])
  const [hovered, setHovered] = useState<TreemapTile | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const activeNodes = drillPath.length > 0 ? (drillPath[drillPath.length - 1]!.children ?? []) : data
  const svgHeight = Math.max(120, numericHeight - (showBreadcrumb || drillPath.length > 0 ? 28 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 480, svgHeight)

  const tiles = useMemo(
    () => layoutTreemap(activeNodes, 4, 4, Math.max(1, box.width - 8), Math.max(1, box.height - 8)),
    [activeNodes, box.width, box.height],
  )

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-treemap-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {(showBreadcrumb || drillPath.length > 0) && (
        <div className="tx-treemap__breadcrumb" role="navigation" aria-label="Treemap breadcrumb">
          <button type="button" className="tx-treemap__crumb" onClick={() => setDrillPath([])}>
            All
          </button>
          {drillPath.map((node, i) => (
            <span key={`${node.name}-${i}`} className="tx-treemap__crumb-wrap">
              <span aria-hidden="true">/</span>
              <button
                type="button"
                className="tx-treemap__crumb"
                onClick={() => setDrillPath(prev => prev.slice(0, i + 1))}
              >
                {node.name}
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHovered(null)
            onChartHover?.(null)
          }}
        >
          {tiles.map((tile, i) => (
            <g key={`${tile.node.name}-${i}`}>
              <rect
                className="tx-treemap__tile"
                x={tile.x + 1.5}
                y={tile.y + 1.5}
                width={Math.max(1, tile.w - 3)}
                height={Math.max(1, tile.h - 3)}
                rx={6}
                fill={tile.color}
                fillOpacity={hovered && hovered.node.name !== tile.node.name ? 0.55 : 0.9}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  if (rect)
                    setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                  setHovered(tile)
                  onChartHover?.({ componentType: 'series', seriesType: 'treemap', name: tile.node.name, value: tile.value, color: tile.color })
                }}
                onClick={() => {
                  onChartClick?.({ componentType: 'series', seriesType: 'treemap', name: tile.node.name, value: tile.value, color: tile.color })
                  if (tile.node.children?.length)
                    setDrillPath(prev => [...prev, tile.node])
                }}
              />
              {showLabel && tile.w > 46 && tile.h > 24 && (
                <text className="tx-treemap__label" x={tile.x + 10} y={tile.y + 20}>
                  {tile.node.name}
                </text>
              )}
              {showLabel && tile.w > 56 && tile.h > 42 && (
                <text className="tx-treemap__value" x={tile.x + 10} y={tile.y + 36}>
                  {`${formatChartNumber(tile.value)}${unit ? ` ${unit}` : ''}`}
                </text>
              )}
            </g>
          ))}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.node.name}
            rows={[{
              name: 'Value',
              color: hovered.color,
              value: `${formatChartNumber(hovered.value)}${unit ? ` ${unit}` : ''}`,
            }]}
          />
        )}
      </div>
    </div>
  )
})
TxTreemapChart.displayName = 'TxTreemapChart'

/* ─── TxScatterChart ───────────────────────────────────────────────────────── */

export interface ScatterSeriesInput {
  name: string
  data: Array<[number, number]>
  color?: string
  symbolSize?: number
}

export interface ScatterChartProps extends EChartSharedProps {
  series: ScatterSeriesInput[]
  xAxisName?: string
  yAxisName?: string
  symbolSize?: number
  showLegend?: boolean
  grid?: boolean
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  zoom?: boolean
  cooperativeWheel?: boolean
}

export const TxScatterChart = forwardRef<HTMLDivElement, ScatterChartProps>((
  {
    series,
    xAxisName,
    yAxisName,
    symbolSize = 8,
    showLegend,
    grid = true,
    xMin,
    xMax,
    yMin,
    yMax,
    width,
    height = 320,
    theme = 'auto',
    ariaLabel = 'Scatter chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const numericHeight = resolveNumericHeight(height, 320)
  const resolvedTheme = useAutoTheme(theme)
  const legendVisible = showLegend ?? series.length > 1
  const svgHeight = Math.max(120, numericHeight - (legendVisible ? 34 : 0))
  const box = useElementSize(hostRef, width, svgHeight, 500, svgHeight)

  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hovered, setHovered] = useState<{ seriesName: string, x: number, y: number, color: string } | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const visible = useMemo(
    () => series.map((s, idx) => ({ ...s, _idx: idx })).filter(s => !hidden[s.name]),
    [series, hidden],
  )

  const pad = { top: 18, right: 20, bottom: xAxisName ? 42 : 30, left: 48 }
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, box.height - pad.top - pad.bottom)

  const allPts = visible.flatMap(s => s.data)
  const xVals = allPts.map(p => p[0])
  const yVals = allPts.map(p => p[1])
  const xTicks = generateNiceTicks(xMin ?? (xVals.length ? Math.min(...xVals) : 0), xMax ?? (xVals.length ? Math.max(...xVals) : 100), 5)
  const yTicks = generateNiceTicks(yMin ?? (yVals.length ? Math.min(...yVals) : 0), yMax ?? (yVals.length ? Math.max(...yVals) : 100), 5)
  const dXMin = xTicks[0] ?? 0
  const dXMax = xTicks[xTicks.length - 1] ?? 100
  const dYMin = yTicks[0] ?? 0
  const dYMax = yTicks[yTicks.length - 1] ?? 100
  const sx = (v: number) => pad.left + ((v - dXMin) / (dXMax - dXMin || 1)) * plotW
  const sy = (v: number) => pad.top + plotH - ((v - dYMin) / (dYMax - dYMin || 1)) * plotH

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={numericHeight} ariaLabel={ariaLabel} className={className} style={style} />

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-scatter-chart', className)}
      data-theme={resolvedTheme}
      style={{ width: width ? `${width}px` : '100%', height: `${numericHeight}px`, ...style }}
      {...rest}
    >
      {legendVisible && (
        <div className="tx-chart-legend" role="group" aria-label="Chart legend">
          {series.map((s, i) => (
            <TxChartLegendItem
              key={s.name}
              label={s.name}
              color={seriesColor(s.color, i)}
              active={!hidden[s.name]}
              onToggle={() => setHidden(prev => ({ ...prev, [s.name]: !prev[s.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={ariaLabel}
          onPointerLeave={() => {
            setHovered(null)
            onChartHover?.(null)
          }}
        >
          {grid && yTicks.map((t, i) => (
            <line key={`gy-${i}`} className="tx-chart-grid__line" x1={pad.left} x2={pad.left + plotW} y1={sy(t)} y2={sy(t)} />
          ))}
          {grid && xTicks.map((t, i) => (
            <line key={`gx-${i}`} className="tx-chart-grid__line" x1={sx(t)} x2={sx(t)} y1={pad.top} y2={pad.top + plotH} />
          ))}
          {xTicks.map((t, i) => (
            <text key={`xt-${i}`} className="tx-chart-axis__tick" x={sx(t)} y={pad.top + plotH + 16} textAnchor="middle">
              {formatChartNumber(t)}
            </text>
          ))}
          {yTicks.map((t, i) => (
            <text key={`yt-${i}`} className="tx-chart-axis__tick" x={pad.left - 8} y={sy(t) + 3.5} textAnchor="end">
              {formatChartNumber(t)}
            </text>
          ))}
          {xAxisName && <text className="tx-chart-axis__name" x={pad.left + plotW / 2} y={box.height - 4} textAnchor="middle">{xAxisName}</text>}
          {yAxisName && <text className="tx-chart-axis__name" x={pad.left} y={12} textAnchor="start">{yAxisName}</text>}

          {visible.map((s) => {
            const color = seriesColor(s.color, s._idx)
            const r = Math.max(3, (s.symbolSize ?? symbolSize) / 2)
            return (
              <g key={s.name}>
                {s.data.map(([px, py], idx) => (
                  <circle
                    key={idx}
                    className="tx-echart__point"
                    cx={sx(px)}
                    cy={sy(py)}
                    r={r}
                    fill={color}
                    fillOpacity={0.82}
                    onPointerMove={(e) => {
                      const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                      if (rect)
                        setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                      setHovered({ seriesName: s.name, x: px, y: py, color })
                      onChartHover?.({ componentType: 'series', seriesType: 'scatter', seriesName: s.name, dataIndex: idx, value: [px, py], color })
                    }}
                    onClick={() => onChartClick?.({ componentType: 'series', seriesType: 'scatter', seriesName: s.name, dataIndex: idx, value: [px, py], color })}
                  />
                ))}
              </g>
            )
          })}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.seriesName}
            rows={[{
              name: `${xAxisName ?? 'X'}, ${yAxisName ?? 'Y'}`,
              color: hovered.color,
              value: `${formatChartNumber(hovered.x)}, ${formatChartNumber(hovered.y)}`,
            }]}
          />
        )}
      </div>
    </div>
  )
})
TxScatterChart.displayName = 'TxScatterChart'

/* ─── TxEChart (native SVG dispatcher — zero echarts dependency) ────────────── */

export interface EChartProps extends EChartSharedProps {
  option: EChartOption
  update?: 'replace' | 'merge'
  cooperativeWheel?: boolean
}

export const TxEChart = forwardRef<HTMLDivElement, EChartProps>((
  {
    option,
    width,
    height = 320,
    theme = 'auto',
    ariaLabel = 'Chart',
    loading = false,
    onChartClick,
    onChartHover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const seriesList: any[] = Array.isArray(option?.series)
    ? option.series
    : option?.series
      ? [option.series]
      : []
  const firstType: string = seriesList[0]?.type ?? 'line'
  const categories: string[] | undefined = Array.isArray(option?.xAxis?.data)
    ? option.xAxis.data.map(String)
    : Array.isArray(option?.yAxis?.data)
      ? option.yAxis.data.map(String)
      : undefined

  if (firstType === 'bar') {
    return (
      <TxBarChart
        ref={ref}
        series={seriesList.map((s, i) => ({
          name: s.name ?? `Series ${i + 1}`,
          data: Array.isArray(s.data) ? s.data.map(Number) : [],
          color: s.itemStyle?.color,
          stack: s.stack,
        }))}
        categories={categories}
        horizontal={option?.yAxis?.type === 'category'}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'pie') {
    const rawData: any[] = Array.isArray(seriesList[0]?.data) ? seriesList[0].data : []
    return (
      <TxPieChart
        ref={ref}
        data={rawData.map((d, i) => ({
          name: d?.name ?? `Slice ${i + 1}`,
          value: Number(d?.value ?? 0),
          color: d?.itemStyle?.color,
        }))}
        donut={Array.isArray(seriesList[0]?.radius)}
        centerLabel={option?.title?.text}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'funnel') {
    const rawData: any[] = Array.isArray(seriesList[0]?.data) ? seriesList[0].data : []
    return (
      <TxFunnelChart
        ref={ref}
        data={rawData.map((d, i) => ({
          name: d?.name ?? `Stage ${i + 1}`,
          value: Number(d?.value ?? 0),
          color: d?.itemStyle?.color,
        }))}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'gauge') {
    const val = Number(seriesList[0]?.data?.[0]?.value ?? seriesList[0]?.data?.[0] ?? 0)
    return (
      <TxGaugeChart
        ref={ref}
        value={val}
        min={seriesList[0]?.min ?? 0}
        max={seriesList[0]?.max ?? 100}
        name={seriesList[0]?.data?.[0]?.name}
        progress={Boolean(seriesList[0]?.progress?.show)}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'scatter') {
    return (
      <TxScatterChart
        ref={ref}
        series={seriesList.map((s, i) => ({
          name: s.name ?? `Series ${i + 1}`,
          data: Array.isArray(s.data) ? s.data : [],
          color: s.itemStyle?.color,
        }))}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'radar') {
    const indicators: RadarIndicator[] = Array.isArray(option?.radar?.indicator) ? option.radar.indicator : []
    return (
      <TxRadarChart
        ref={ref}
        indicators={indicators}
        series={seriesList.map((s, i) => ({
          name: s.name ?? `Series ${i + 1}`,
          data: Array.isArray(s.data?.[0]) ? s.data[0] : (Array.isArray(s.data?.[0]?.value) ? s.data[0].value : []),
          color: s.lineStyle?.color ?? s.itemStyle?.color,
          area: Boolean(s.areaStyle),
        }))}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  if (firstType === 'treemap') {
    const rawData: TreemapNode[] = Array.isArray(seriesList[0]?.data) ? seriesList[0].data : []
    return (
      <TxTreemapChart
        ref={ref}
        data={rawData}
        width={width}
        height={height}
        theme={theme}
        ariaLabel={ariaLabel}
        loading={loading}
        onChartClick={onChartClick}
        onChartHover={onChartHover}
        className={className}
        style={style}
        {...rest}
      />
    )
  }

  return (
    <TxLineChart
      ref={ref}
      series={seriesList.map((s, i) => ({
        name: s.name ?? `Series ${i + 1}`,
        data: Array.isArray(s.data) ? s.data : [],
        color: s.lineStyle?.color ?? s.itemStyle?.color,
        area: Boolean(s.areaStyle),
        smooth: s.smooth ?? true,
        stack: s.stack,
      }))}
      categories={categories}
      width={width}
      height={height}
      theme={theme}
      ariaLabel={ariaLabel}
      loading={loading}
      onChartClick={onChartClick}
      onChartHover={onChartHover}
      className={className}
      style={style}
      {...rest}
    />
  )
})
TxEChart.displayName = 'TxEChart'
