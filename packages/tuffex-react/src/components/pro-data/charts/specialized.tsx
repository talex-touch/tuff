import type { HTMLAttributes, KeyboardEvent, PointerEvent, WheelEvent } from 'react'
import type { ChartLabels, TooltipRow } from './primitives'
import { forwardRef, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../../utils/cn'
import { buildSmoothPath } from '../metric-card-geometry'
import { clampNumber, useElementSize } from '../shared'
import {
  ChartPalette,
  DEFAULT_MAP_SCALE_VARS,
  describeArcSlice,
  formatChartNumber,
  generateNiceTicks,
  MERCATOR_MAX_LAT,
  rampColor,
  rampGradient,
} from './palette'
import { CHART_DEFAULT_LABELS, TxChartLegendItem, TxChartTooltip, TxTimeseriesSkeleton } from './primitives'

/* ─── TxSankeyChart ────────────────────────────────────────────────────────── */

export interface SankeyNodeData {
  id?: string
  name: string
  color?: string
  value?: number
  tooltipData?: Record<string, number | string>
  isDrillable?: boolean
  childCount?: number
}

export interface SankeyLinkData {
  id?: string
  source: number
  target: number
  value: number
  isDrillable?: boolean
}

export interface SankeyTooltipParams {
  type: 'node' | 'link'
  name: string
  node?: SankeyNodeData
  link?: { source: string, target: string, value: number }
  color?: string
}

export interface SankeyLabels {
  instructions: string
  value: string
  items: (count: number) => string
}

export const SANKEY_DEFAULT_LABELS: SankeyLabels = {
  instructions: 'Press Enter to select a node.',
  value: 'Value',
  items: count => `${count} items`,
}

export interface PositionedSankeyNode {
  index: number
  data: SankeyNodeData
  x0: number
  x1: number
  y0: number
  y1: number
  value: number
  layer: number
  color: string
}

export interface PositionedSankeyLink {
  index: number
  data: SankeyLinkData
  source: PositionedSankeyNode
  target: PositionedSankeyNode
  y0: number
  y1: number
  width: number
  path: string
}

export interface SankeyLayoutResult {
  nodes: PositionedSankeyNode[]
  links: PositionedSankeyLink[]
  hasCycle: boolean
}

export interface SankeyLayoutOptions {
  width: number
  height: number
  nodeWidth?: number
  nodePadding?: number
  left?: number
  right?: number
  defaultNodeColor?: string
}

export function computeSankeyLayout(
  rawNodes: SankeyNodeData[],
  rawLinks: SankeyLinkData[],
  options: SankeyLayoutOptions,
): SankeyLayoutResult {
  const n = rawNodes.length
  if (n === 0)
    return { nodes: [], links: [], hasCycle: false }

  const validLinks = rawLinks.filter(
    l => l.source >= 0 && l.source < n && l.target >= 0 && l.target < n && l.source !== l.target && l.value > 0,
  )

  const inDegree = Array.from({ length: n }, () => 0)
  const outEdges: number[][] = Array.from({ length: n }, () => [])
  for (const l of validLinks) {
    outEdges[l.source]!.push(l.target)
    inDegree[l.target] = (inDegree[l.target] ?? 0) + 1
  }

  // Kahn topological sort to assign columns and detect cycles safely.
  const queue: number[] = []
  const layers = Array.from({ length: n }, () => 0)
  const deg = [...inDegree]
  for (let i = 0; i < n; i += 1) {
    if (deg[i] === 0)
      queue.push(i)
  }

  let visited = 0
  while (queue.length > 0) {
    const u = queue.shift()!
    visited += 1
    for (const v of outEdges[u]!) {
      layers[v] = Math.max(layers[v]!, layers[u]! + 1)
      deg[v] = deg[v]! - 1
      if (deg[v] === 0)
        queue.push(v)
    }
  }

  if (visited < n)
    return { nodes: [], links: [], hasCycle: true }

  const maxLayer = Math.max(...layers, 0)
  const nodeWidth = options.nodeWidth ?? 10
  const nodePadding = options.nodePadding ?? 10
  const left = options.left ?? 20
  const right = options.right ?? 20
  const innerW = Math.max(40, options.width - left - right - nodeWidth)
  const innerH = Math.max(40, options.height - 24)

  const inSums = Array.from({ length: n }, () => 0)
  const outSums = Array.from({ length: n }, () => 0)
  for (const l of validLinks) {
    outSums[l.source] = outSums[l.source]! + l.value
    inSums[l.target] = inSums[l.target]! + l.value
  }
  const values = rawNodes.map((node, i) => Math.max(node.value ?? 0, inSums[i]!, outSums[i]!, 1))

  const byLayer: number[][] = Array.from({ length: maxLayer + 1 }, () => [])
  for (let i = 0; i < n; i += 1)
    byLayer[layers[i]!]!.push(i)

  const kyCandidates = byLayer.map((col) => {
    const colSum = col.reduce((sum, idx) => sum + values[idx]!, 0) || 1
    const avail = Math.max(10, innerH - Math.max(0, col.length - 1) * nodePadding)
    return avail / colSum
  })
  const ky = Math.min(...kyCandidates)

  const positionedNodes: PositionedSankeyNode[] = Array.from({ length: n })
  byLayer.forEach((col, layer) => {
    const x0 = maxLayer === 0 ? left : left + (layer / maxLayer) * innerW
    const totalColH = col.reduce((s, idx) => s + Math.max(8, values[idx]! * ky), 0) + Math.max(0, col.length - 1) * nodePadding
    let cursorY = 12 + Math.max(0, (innerH - totalColH) / 2)
    for (const idx of col) {
      const h = Math.max(8, values[idx]! * ky)
      const node = rawNodes[idx]!
      positionedNodes[idx] = {
        index: idx,
        data: node,
        x0,
        x1: x0 + nodeWidth,
        y0: cursorY,
        y1: cursorY + h,
        value: values[idx]!,
        layer,
        color: node.color ?? options.defaultNodeColor ?? ChartPalette.categoricalVar(idx),
      }
      cursorY += h + nodePadding
    }
  })

  const sourceOffsets = Array.from({ length: n }, () => 0)
  const targetOffsets = Array.from({ length: n }, () => 0)

  const positionedLinks: PositionedSankeyLink[] = validLinks.map((l, idx) => {
    const src = positionedNodes[l.source]!
    const tgt = positionedNodes[l.target]!
    const lw = Math.max(1.5, l.value * ky)
    const y0 = src.y0 + sourceOffsets[l.source]! + lw / 2
    const y1 = tgt.y0 + targetOffsets[l.target]! + lw / 2
    sourceOffsets[l.source] = sourceOffsets[l.source]! + lw
    targetOffsets[l.target] = targetOffsets[l.target]! + lw
    const midX = (src.x1 + tgt.x0) / 2
    const path = `M ${src.x1.toFixed(1)} ${y0.toFixed(1)} C ${midX.toFixed(1)} ${y0.toFixed(1)}, ${midX.toFixed(1)} ${y1.toFixed(1)}, ${tgt.x0.toFixed(1)} ${y1.toFixed(1)}`
    return { index: idx, data: l, source: src, target: tgt, y0, y1, width: lw, path }
  })

  return { nodes: positionedNodes, links: positionedLinks, hasCycle: false }
}

export interface SankeyChartProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  nodes: SankeyNodeData[]
  links: SankeyLinkData[]
  height?: number
  width?: number
  nodeWidth?: number
  nodePadding?: number
  showNodeValues?: boolean | 'auto'
  nodeLabelLayout?: 'stacked' | 'inline'
  formatValue?: (value: number) => string
  showTooltip?: boolean
  defaultNodeColor?: string
  left?: number | string
  right?: number | string
  linkColor?: 'gradient' | 'gray'
  linkOpacity?: number
  labels?: Partial<SankeyLabels>
  onNodeClick?: (node: SankeyNodeData, index: number) => void
  onLinkClick?: (link: SankeyLinkData, index: number) => void
}

function resolvePxInset(val: number | string | undefined, total: number, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val))
    return val
  if (typeof val === 'string' && val.endsWith('%')) {
    const pct = Number.parseFloat(val)
    if (Number.isFinite(pct))
      return (pct / 100) * total
  }
  return fallback
}

export const TxSankeyChart = forwardRef<HTMLDivElement, SankeyChartProps>((
  {
    nodes,
    links,
    height = 360,
    width,
    nodeWidth = 10,
    nodePadding = 12,
    showNodeValues = 'auto',
    nodeLabelLayout = 'stacked',
    formatValue = v => v.toLocaleString(),
    showTooltip = true,
    defaultNodeColor,
    left = '5%',
    right = '5%',
    linkColor = 'gradient',
    linkOpacity = 0.45,
    labels,
    onNodeClick,
    onLinkClick,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const hostRef = useRef<HTMLDivElement | null>(null)
  const box = useElementSize(hostRef, width, height, 540, height)
  const [hoveredNode, setHoveredNode] = useState<number | null>(null)
  const [hoveredLink, setHoveredLink] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const mergedLabels = { ...SANKEY_DEFAULT_LABELS, ...labels }
  const leftPx = resolvePxInset(left, box.width, 28)
  const rightPx = resolvePxInset(right, box.width, 28)

  const layout = useMemo(
    () => computeSankeyLayout(nodes, links, {
      width: box.width,
      height: box.height,
      nodeWidth,
      nodePadding,
      left: leftPx,
      right: rightPx,
      defaultNodeColor,
    }),
    [nodes, links, box.width, box.height, nodeWidth, nodePadding, leftPx, rightPx, defaultNodeColor],
  )

  const shouldShowValues = showNodeValues === 'auto'
    ? nodes.some(n => n.value !== undefined)
    : showNodeValues

  const isLinkLit = (l: PositionedSankeyLink) => {
    if (hoveredLink !== null)
      return hoveredLink === l.index
    if (hoveredNode !== null)
      return l.source.index === hoveredNode || l.target.index === hoveredNode
    return true
  }

  const isNodeLit = (idx: number) => {
    if (hoveredNode !== null) {
      if (idx === hoveredNode)
        return true
      return layout.links.some(l => (l.source.index === hoveredNode && l.target.index === idx) || (l.target.index === hoveredNode && l.source.index === idx))
    }
    if (hoveredLink !== null) {
      const l = layout.links[hoveredLink]
      return l ? (l.source.index === idx || l.target.index === idx) : true
    }
    return true
  }

  const activeNode = hoveredNode !== null ? layout.nodes[hoveredNode] : undefined
  const activeLink = hoveredLink !== null ? layout.links[hoveredLink] : undefined

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-sankey-chart', className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={`Sankey diagram. ${mergedLabels.instructions}`}
          onPointerLeave={() => {
            setHoveredNode(null)
            setHoveredLink(null)
          }}
        >
          <defs>
            {linkColor === 'gradient' && layout.links.map(l => (
              <linearGradient
                key={`lg-${l.index}`}
                id={`tx-sk-${uid}-${l.index}`}
                gradientUnits="userSpaceOnUse"
                x1={l.source.x1}
                x2={l.target.x0}
              >
                <stop offset="0%" stopColor={l.source.color} />
                <stop offset="100%" stopColor={l.target.color} />
              </linearGradient>
            ))}
          </defs>

          {layout.links.map((l) => {
            const lit = isLinkLit(l)
            return (
              <path
                key={`link-${l.index}`}
                className="tx-sankey__link"
                d={l.path}
                fill="none"
                stroke={linkColor === 'gradient' ? `url(#tx-sk-${uid}-${l.index})` : 'var(--tx-chart-text-secondary, #9ca3af)'}
                strokeWidth={l.width}
                strokeOpacity={lit ? (hoveredLink === l.index ? Math.min(0.85, linkOpacity + 0.25) : linkOpacity) : 0.1}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  if (rect)
                    setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                  setHoveredNode(null)
                  setHoveredLink(l.index)
                }}
                onClick={() => onLinkClick?.(l.data, l.index)}
              />
            )
          })}

          {layout.nodes.map((node) => {
            const lit = isNodeLit(node.index)
            const labelLeft = node.x0 > box.width / 2
            const labelX = labelLeft ? node.x0 - 8 : node.x1 + 8
            const anchor = labelLeft ? 'end' : 'start'
            const midY = (node.y0 + node.y1) / 2
            return (
              <g
                key={`node-${node.index}`}
                className="tx-sankey__node"
                tabIndex={0}
                role="button"
                aria-label={`${node.data.name}: ${formatValue(node.value)}`}
                onFocus={() => setHoveredNode(node.index)}
                onBlur={() => setHoveredNode(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onNodeClick?.(node.data, node.index)
                  }
                }}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  if (rect)
                    setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top })
                  setHoveredLink(null)
                  setHoveredNode(node.index)
                }}
                onClick={() => onNodeClick?.(node.data, node.index)}
              >
                <rect
                  x={node.x0}
                  y={node.y0}
                  width={node.x1 - node.x0}
                  height={Math.max(4, node.y1 - node.y0)}
                  rx={3}
                  fill={node.color}
                  fillOpacity={lit ? 1 : 0.25}
                />
                {shouldShowValues && nodeLabelLayout === 'stacked'
                  ? (
                      <>
                        <text className="tx-sankey__label" x={labelX} y={midY - 2} textAnchor={anchor} opacity={lit ? 1 : 0.3}>
                          {node.data.name}
                        </text>
                        <text className="tx-sankey__value" x={labelX} y={midY + 11} textAnchor={anchor} opacity={lit ? 0.8 : 0.25}>
                          {formatValue(node.value)}
                        </text>
                      </>
                    )
                  : (
                      <text className="tx-sankey__label" x={labelX} y={midY + 4} textAnchor={anchor} opacity={lit ? 1 : 0.3}>
                        {shouldShowValues ? `${formatValue(node.value)} ${node.data.name}` : node.data.name}
                      </text>
                    )}
              </g>
            )
          })}
        </svg>

        {showTooltip && activeNode && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={activeNode.data.name}
            rows={[
              { name: mergedLabels.value, color: activeNode.color, value: formatValue(activeNode.value) },
              ...Object.entries(activeNode.data.tooltipData ?? {}).map(([k, v]) => ({
                name: k,
                color: activeNode.color,
                value: typeof v === 'number' ? formatValue(v) : v,
              })),
            ]}
            footer={activeNode.data.childCount ? mergedLabels.items(activeNode.data.childCount) : undefined}
          />
        )}

        {showTooltip && activeLink && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={`${activeLink.source.data.name} → ${activeLink.target.data.name}`}
            rows={[{ name: mergedLabels.value, color: activeLink.source.color, value: formatValue(activeLink.data.value) }]}
          />
        )}
      </div>
    </div>
  )
})
TxSankeyChart.displayName = 'TxSankeyChart'

/* ─── TxTimeseriesChart ────────────────────────────────────────────────────── */

export interface TimeseriesChartLabels extends ChartLabels {
  loading: string
  more: (count: number) => string
}

export const TIMESERIES_DEFAULT_LABELS: TimeseriesChartLabels = {
  ...CHART_DEFAULT_LABELS,
  loading: 'Loading chart',
  more: count => `+${count} more`,
}

export interface TimeseriesData {
  name: string
  data: Array<[number, number]>
  color?: string
}

export interface TimeseriesMarker {
  timestamp: number
  label?: string
  description?: string
  color?: string
  lineStyle?: 'solid' | 'dashed' | 'dotted'
}

export interface TimeseriesMarkerCluster {
  timestamp: number
  label?: string
  color?: string
  lineStyle?: TimeseriesMarker['lineStyle']
  markers: TimeseriesMarker[]
}

export interface TimeseriesThreshold {
  value: number
  label?: string
  color: string
}

export interface IncompleteSegments {
  complete: Array<[number, number]>
  incompleteBefore: Array<[number, number]>
  incompleteAfter: Array<[number, number]>
}

export function formatTimestamp(ts: number): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime()))
    return String(ts)
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mm = String(date.getUTCMinutes()).padStart(2, '0')
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${hh}:${mm}`
}

export function clusterTimeseriesMarkers(
  markers: TimeseriesMarker[],
  minGapMs: number,
  clusterLabel: (count: number) => string = n => `${n} changes`,
): TimeseriesMarkerCluster[] {
  if (markers.length === 0)
    return []
  const sorted = [...markers].sort((a, b) => a.timestamp - b.timestamp)
  const clusters: TimeseriesMarkerCluster[] = []
  for (const m of sorted) {
    const last = clusters[clusters.length - 1]
    if (last && m.timestamp - last.timestamp <= minGapMs) {
      last.markers.push(m)
      last.label = clusterLabel(last.markers.length)
    }
    else {
      clusters.push({
        timestamp: m.timestamp,
        label: m.label,
        color: m.color,
        lineStyle: m.lineStyle ?? 'dashed',
        markers: [m],
      })
    }
  }
  return clusters
}

export function splitIncompleteSegments(
  data: Array<[number, number]>,
  incomplete?: { before?: number, after?: number },
): IncompleteSegments {
  if (!incomplete || (incomplete.before === undefined && incomplete.after === undefined))
    return { complete: data, incompleteBefore: [], incompleteAfter: [] }
  const complete: Array<[number, number]> = []
  const incompleteBefore: Array<[number, number]> = []
  const incompleteAfter: Array<[number, number]> = []
  for (const pt of data) {
    if (incomplete.before !== undefined && pt[0] < incomplete.before)
      incompleteBefore.push(pt)
    else if (incomplete.after !== undefined && pt[0] > incomplete.after)
      incompleteAfter.push(pt)
    else
      complete.push(pt)
  }
  if (incompleteBefore.length && complete.length)
    incompleteBefore.push(complete[0]!)
  if (incompleteAfter.length && complete.length)
    incompleteAfter.unshift(complete[complete.length - 1]!)
  return { complete, incompleteBefore, incompleteAfter }
}

export interface TimeseriesChartProps extends HTMLAttributes<HTMLDivElement> {
  type?: 'line' | 'bar'
  data: TimeseriesData[]
  markers?: TimeseriesMarker[]
  thresholds?: TimeseriesThreshold[]
  xAxisName?: string
  xAxisTickCount?: number
  xAxisTickFormat?: (value: number) => string
  yAxisName?: string
  yAxisTickCount?: number
  yAxisMinInterval?: number
  yAxisTickFormat?: (value: number) => string
  tooltipValueFormat?: (value: number) => string
  tooltipMode?: 'all' | 'single'
  tooltipMaxItems?: number
  tooltipFooter?: string
  tooltipFollowCursor?: 'both' | 'x'
  incomplete?: { before?: number, after?: number }
  gradient?: boolean
  loading?: boolean
  height?: number
  width?: number
  ariaDescription?: string
  highlightedSeries?: string | null
  clusterLabel?: (count: number) => string
  timestampFormat?: (ts: number) => string
  zoom?: boolean
  labels?: Partial<TimeseriesChartLabels>
  onTimeRangeChange?: (range: [number, number]) => void
}

export const TxTimeseriesChart = forwardRef<HTMLDivElement, TimeseriesChartProps>((
  {
    type = 'line',
    data,
    markers = [],
    thresholds = [],
    xAxisName,
    xAxisTickCount = 5,
    xAxisTickFormat = formatTimestamp,
    yAxisName,
    yAxisTickCount = 5,
    yAxisMinInterval,
    yAxisTickFormat = formatChartNumber,
    tooltipValueFormat = formatChartNumber,
    tooltipMaxItems = 10,
    tooltipFooter,
    tooltipFollowCursor = 'both',
    incomplete,
    gradient = false,
    loading = false,
    height = 350,
    width,
    ariaDescription,
    highlightedSeries = null,
    clusterLabel,
    timestampFormat = formatTimestamp,
    zoom = true,
    labels,
    onTimeRangeChange,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mergedLabels = { ...TIMESERIES_DEFAULT_LABELS, ...labels }
  const box = useElementSize(hostRef, width, height, 560, height)
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null)
  const [hoverTs, setHoverTs] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })
  const brushStartRef = useRef<number | null>(null)
  const [brushEnd, setBrushEnd] = useState<number | null>(null)

  const visible = useMemo(
    () => data.map((s, idx) => ({ ...s, _idx: idx })).filter(s => !hidden[s.name]),
    [data, hidden],
  )

  const pad = { top: 20, right: 20, bottom: xAxisName ? 44 : 32, left: yAxisName ? 56 : 48 }
  const svgH = Math.max(120, box.height - (data.length > 1 ? 32 : 0))
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, svgH - pad.top - pad.bottom)

  const allTs = visible.flatMap(s => s.data.map(d => d[0]))
  const rawTMin = allTs.length ? Math.min(...allTs) : 0
  const rawTMax = allTs.length ? Math.max(...allTs) : 1000
  const tMin = zoomRange ? zoomRange[0] : rawTMin
  const tMax = zoomRange ? zoomRange[1] : rawTMax
  const tSpan = tMax - tMin || 1

  const allY = [
    ...visible.flatMap(s => s.data.filter(d => d[0] >= tMin && d[0] <= tMax).map(d => d[1])),
    ...thresholds.map(t => t.value),
  ]
  const yTicks = generateNiceTicks(
    allY.length ? Math.min(0, ...allY) : 0,
    allY.length ? Math.max(...allY) : 100,
    yAxisTickCount,
    yAxisMinInterval,
  )
  const yMin = yTicks[0] ?? 0
  const yMax = yTicks[yTicks.length - 1] ?? 100
  const ySpan = yMax - yMin || 1

  const sx = (t: number) => pad.left + ((t - tMin) / tSpan) * plotW
  const sy = (v: number) => pad.top + plotH - ((v - yMin) / ySpan) * plotH
  const invertX = (px: number) => tMin + clampNumber((px - pad.left) / plotW, 0, 1) * tSpan

  const xTicks = Array.from({ length: Math.max(2, xAxisTickCount) }, (_, i) => tMin + (i / Math.max(1, xAxisTickCount - 1)) * tSpan)
  const markerClusters = useMemo(
    () => clusterTimeseriesMarkers(markers.filter(m => m.timestamp >= tMin && m.timestamp <= tMax), tSpan * 0.04, clusterLabel),
    [markers, tMin, tMax, tSpan, clusterLabel],
  )

  if (loading)
    return <TxTimeseriesSkeleton ref={ref} height={height} ariaLabel={mergedLabels.loading} className={className} style={style} />

  const tooltipRows: TooltipRow[] = []
  let snapTs: number | null = null
  if (hoverTs !== null) {
    for (const s of visible) {
      if (!s.data.length)
        continue
      let best = s.data[0]!
      let bestDist = Math.abs(best[0] - hoverTs)
      for (const pt of s.data) {
        const d = Math.abs(pt[0] - hoverTs)
        if (d < bestDist) {
          bestDist = d
          best = pt
        }
      }
      if (snapTs === null)
        snapTs = best[0]
      tooltipRows.push({
        name: s.name,
        color: s.color ?? ChartPalette.categoricalVar(s._idx),
        value: tooltipValueFormat(best[1]),
      })
    }
  }

  const shownRows = tooltipRows.slice(0, tooltipMaxItems)
  const hiddenCount = Math.max(0, tooltipRows.length - shownRows.length)

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-timeseries-chart', className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      {data.length > 1 && (
        <div className="tx-chart-legend" role="group" aria-label="Series legend">
          {data.map((s, i) => (
            <TxChartLegendItem
              key={s.name}
              label={s.name}
              color={s.color ?? ChartPalette.categoricalVar(i)}
              variant={type === 'bar' ? 'square' : 'line'}
              active={!hidden[s.name]}
              muted={Boolean(highlightedSeries && highlightedSeries !== s.name)}
              onToggle={() => setHidden(prev => ({ ...prev, [s.name]: !prev[s.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={svgH}
          viewBox={`0 0 ${box.width} ${svgH}`}
          role="img"
          aria-label={ariaDescription ?? mergedLabels.chart}
          onPointerDown={(e) => {
            if (!zoom)
              return
            const rect = e.currentTarget.getBoundingClientRect()
            brushStartRef.current = e.clientX - rect.left
            setBrushEnd(e.clientX - rect.left)
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const px = e.clientX - rect.left
            const py = e.clientY - rect.top
            setPointerPos({ x: px, y: py })
            setHoverTs(invertX(px))
            if (brushStartRef.current !== null)
              setBrushEnd(px)
          }}
          onPointerUp={() => {
            if (brushStartRef.current !== null && brushEnd !== null && Math.abs(brushEnd - brushStartRef.current) > 16) {
              const a = invertX(Math.min(brushStartRef.current, brushEnd))
              const b = invertX(Math.max(brushStartRef.current, brushEnd))
              setZoomRange([a, b])
              onTimeRangeChange?.([a, b])
            }
            brushStartRef.current = null
            setBrushEnd(null)
          }}
          onDoubleClick={() => {
            if (zoomRange) {
              setZoomRange(null)
              onTimeRangeChange?.([rawTMin, rawTMax])
            }
          }}
          onPointerLeave={() => {
            brushStartRef.current = null
            setBrushEnd(null)
            setHoverTs(null)
          }}
        >
          <defs>
            {gradient && visible.map(s => (
              <linearGradient key={`tg-${s._idx}`} id={`tx-ts-g-${uid}-${s._idx}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color ?? ChartPalette.categoricalVar(s._idx)} stopOpacity={0.28} />
                <stop offset="100%" stopColor={s.color ?? ChartPalette.categoricalVar(s._idx)} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>

          {yTicks.map((t, i) => (
            <g key={`yt-${i}`}>
              <line className="tx-chart-grid__line" x1={pad.left} x2={pad.left + plotW} y1={sy(t)} y2={sy(t)} />
              <text className="tx-chart-axis__tick" x={pad.left - 8} y={sy(t) + 3.5} textAnchor="end">
                {yAxisTickFormat(t)}
              </text>
            </g>
          ))}

          {xTicks.map((t, i) => (
            <text key={`xt-${i}`} className="tx-chart-axis__tick" x={sx(t)} y={pad.top + plotH + 16} textAnchor="middle">
              {xAxisTickFormat(t)}
            </text>
          ))}

          {thresholds.map((th, i) => (
            <g key={`th-${i}`}>
              <line x1={pad.left} x2={pad.left + plotW} y1={sy(th.value)} y2={sy(th.value)} stroke={th.color} strokeDasharray="4 4" strokeWidth={1.25} />
              {th.label && (
                <text x={pad.left + plotW - 4} y={sy(th.value) - 4} textAnchor="end" fill={th.color} fontSize={10}>
                  {th.label}
                </text>
              )}
            </g>
          ))}

          {markerClusters.map((mc, i) => {
            const x = sx(mc.timestamp)
            const dash = mc.lineStyle === 'solid' ? undefined : mc.lineStyle === 'dotted' ? '2 3' : '4 3'
            return (
              <g key={`mc-${i}`}>
                <line x1={x} x2={x} y1={pad.top} y2={pad.top + plotH} stroke={mc.color ?? 'var(--tx-chart-text-secondary, #9ca3af)'} strokeDasharray={dash} strokeWidth={1.2} />
                {mc.label && (
                  <text className="tx-timeseries__marker-label" x={x + 4} y={pad.top + 11}>
                    {mc.label}
                  </text>
                )}
              </g>
            )
          })}

          {visible.map((s) => {
            const color = s.color ?? ChartPalette.categoricalVar(s._idx)
            const dimmed = Boolean(highlightedSeries && highlightedSeries !== s.name)
            const filtered = s.data.filter(pt => pt[0] >= tMin && pt[0] <= tMax)
            if (type === 'bar') {
              const barW = clampNumber(plotW / Math.max(1, filtered.length * visible.length * 1.4), 3, 18)
              return (
                <g key={s.name} opacity={dimmed ? 0.12 : 1}>
                  {filtered.map(([t, v], idx) => {
                    const y = sy(v)
                    return (
                      <rect
                        key={idx}
                        x={sx(t) - barW / 2}
                        y={y}
                        width={barW}
                        height={Math.max(1, pad.top + plotH - y)}
                        rx={2}
                        fill={color}
                      />
                    )
                  })}
                </g>
              )
            }

            const segs = splitIncompleteSegments(filtered, incomplete)
            const toPath = (pts: Array<[number, number]>) => buildSmoothPath(pts.map(([t, v]) => ({ x: sx(t), y: sy(v) })))
            const mainPath = toPath(segs.complete)
            const baseY = pad.top + plotH
            const areaPath = gradient && segs.complete.length >= 2
              ? `${mainPath} L ${sx(segs.complete[segs.complete.length - 1]![0]).toFixed(1)} ${baseY} L ${sx(segs.complete[0]![0]).toFixed(1)} ${baseY} Z`
              : ''
            return (
              <g key={s.name} opacity={dimmed ? 0.12 : 1}>
                {areaPath && <path d={areaPath} fill={`url(#tx-ts-g-${uid}-${s._idx})`} />}
                {mainPath && <path d={mainPath} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" />}
                {segs.incompleteBefore.length >= 2 && (
                  <path d={toPath(segs.incompleteBefore)} fill="none" stroke={color} strokeWidth={1.75} strokeDasharray="4 4" />
                )}
                {segs.incompleteAfter.length >= 2 && (
                  <path d={toPath(segs.incompleteAfter)} fill="none" stroke={color} strokeWidth={1.75} strokeDasharray="4 4" />
                )}
              </g>
            )
          })}

          {brushStartRef.current !== null && brushEnd !== null && (
            <rect
              className="tx-timeseries__brush"
              x={Math.min(brushStartRef.current, brushEnd)}
              y={pad.top}
              width={Math.abs(brushEnd - brushStartRef.current)}
              height={plotH}
            />
          )}

          {snapTs !== null && (
            <line className="tx-echart__crosshair" x1={sx(snapTs)} x2={sx(snapTs)} y1={pad.top} y2={pad.top + plotH} />
          )}
        </svg>

        {snapTs !== null && shownRows.length > 0 && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={svgH}
            follow={tooltipFollowCursor}
            title={timestampFormat(snapTs)}
            rows={shownRows}
            hiddenCount={hiddenCount}
            moreLabel={mergedLabels.more}
            footer={tooltipFooter}
          />
        )}
      </div>
    </div>
  )
})
TxTimeseriesChart.displayName = 'TxTimeseriesChart'

/* ─── TxLearningCurve ──────────────────────────────────────────────────────── */

export interface CurvePoint {
  step: number
  raw: number
  smoothed: number
  low?: number
  high?: number
}

export interface RunCurve {
  points: CurvePoint[]
  hasBand: boolean
}

export interface LearningCurveRun {
  name: string
  data?: Array<[number, number]>
  seeds?: Array<Array<[number, number]>>
  color?: string
}

export interface LearningCurveLabels extends ChartLabels {
  step: (step: string) => string
  raw: string
}

export const LEARNING_CURVE_DEFAULT_LABELS: LearningCurveLabels = {
  ...CHART_DEFAULT_LABELS,
  chart: 'Learning curve',
  step: step => `Step ${step}`,
  raw: 'raw',
}

export function smoothEma(values: number[], weight = 0.6): number[] {
  const w = clampNumber(weight, 0, 0.99)
  if (w === 0)
    return [...values]
  let acc = 0
  return values.map((v, i) => {
    acc = w * acc + (1 - w) * v
    const debias = 1 - w ** (i + 1)
    return debias > 0 ? acc / debias : v
  })
}

export function aggregateSeeds(seeds: Array<Array<[number, number]>>, smoothing = 0.6): RunCurve {
  if (seeds.length === 0)
    return { points: [], hasBand: false }
  const stepMap = new Map<number, number[]>()
  for (const seed of seeds) {
    for (const [step, val] of seed) {
      const list = stepMap.get(step)
      if (list)
        list.push(val)
      else
        stepMap.set(step, [val])
    }
  }
  const steps = Array.from(stepMap.keys()).sort((a, b) => a - b)
  const means = steps.map((step) => {
    const vals = stepMap.get(step)!
    return vals.reduce((s, v) => s + v, 0) / vals.length
  })
  const stds = steps.map((step, i) => {
    const vals = stepMap.get(step)!
    if (vals.length < 2)
      return 0
    const mean = means[i]!
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length
    return Math.sqrt(variance)
  })
  const smoothed = smoothEma(means, smoothing)
  const points: CurvePoint[] = steps.map((step, i) => ({
    step,
    raw: means[i]!,
    smoothed: smoothed[i]!,
    low: smoothed[i]! - stds[i]!,
    high: smoothed[i]! + stds[i]!,
  }))
  return { points, hasBand: seeds.length > 1 }
}

export interface LearningCurveProps extends HTMLAttributes<HTMLDivElement> {
  runs: LearningCurveRun[]
  smoothing?: number
  showRaw?: boolean
  showBand?: boolean
  xType?: 'linear' | 'log'
  zoom?: boolean
  highlightedRun?: string | null
  xAxisName?: string
  yAxisName?: string
  xAxisTickFormat?: (step: number) => string
  yAxisTickFormat?: (value: number) => string
  stepFormat?: (step: number) => string
  tooltipValueFormat?: (value: number) => string
  height?: number
  width?: number
  ariaDescription?: string
  labels?: Partial<LearningCurveLabels>
}

export const TxLearningCurve = forwardRef<HTMLDivElement, LearningCurveProps>((
  {
    runs,
    smoothing = 0.6,
    showRaw = true,
    showBand = true,
    xType = 'linear',
    highlightedRun = null,
    xAxisName,
    yAxisName,
    xAxisTickFormat = formatChartNumber,
    yAxisTickFormat = formatChartNumber,
    stepFormat = s => s.toLocaleString(),
    tooltipValueFormat = v => Number(v.toPrecision(4)).toString(),
    height = 300,
    width,
    ariaDescription,
    labels,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mergedLabels = { ...LEARNING_CURVE_DEFAULT_LABELS, ...labels }
  const box = useElementSize(hostRef, width, height, 540, height)
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [hoverStep, setHoverStep] = useState<number | null>(null)
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 })

  const curves = useMemo(() => {
    return runs.map((run, idx) => {
      const seeds = run.seeds?.length ? run.seeds : (run.data ? [run.data] : [])
      const curve = aggregateSeeds(seeds, smoothing)
      const points = xType === 'log' ? curve.points.filter(p => p.step > 0) : curve.points
      return {
        name: run.name,
        color: run.color ?? ChartPalette.categoricalVar(idx),
        points,
        hasBand: curve.hasBand,
      }
    }).filter(r => !hidden[r.name])
  }, [runs, smoothing, xType, hidden])

  const svgH = Math.max(120, box.height - (runs.length > 1 ? 32 : 0))
  const pad = { top: 18, right: 18, bottom: xAxisName ? 42 : 30, left: 52 }
  const plotW = Math.max(1, box.width - pad.left - pad.right)
  const plotH = Math.max(1, svgH - pad.top - pad.bottom)

  const allSteps = curves.flatMap(c => c.points.map(p => p.step))
  const allVals = curves.flatMap(c => c.points.flatMap(p => [p.raw, p.smoothed, p.low ?? p.smoothed, p.high ?? p.smoothed]))
  const xMin = allSteps.length ? Math.min(...allSteps) : 1
  const xMax = allSteps.length ? Math.max(...allSteps) : 100
  const yTicks = generateNiceTicks(allVals.length ? Math.min(...allVals) : 0, allVals.length ? Math.max(...allVals) : 1, 5)
  const yMin = yTicks[0] ?? 0
  const yMax = yTicks[yTicks.length - 1] ?? 1

  const tx = (s: number) => (xType === 'log' ? Math.log10(Math.max(1e-6, s)) : s)
  const txMin = tx(xMin)
  const txMax = tx(xMax)
  const sx = (s: number) => pad.left + ((tx(s) - txMin) / (txMax - txMin || 1)) * plotW
  const sy = (v: number) => pad.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH
  const xTicks = generateNiceTicks(xMin, xMax, 5)

  const rows: TooltipRow[] = []
  let snapStep: number | null = null
  if (hoverStep !== null) {
    for (const c of curves) {
      if (!c.points.length)
        continue
      let best = c.points[0]!
      let bestD = Math.abs(best.step - hoverStep)
      for (const p of c.points) {
        const d = Math.abs(p.step - hoverStep)
        if (d < bestD) {
          bestD = d
          best = p
        }
      }
      if (snapStep === null)
        snapStep = best.step
      rows.push({
        name: c.name,
        color: c.color,
        value: `${tooltipValueFormat(best.smoothed)} (${mergedLabels.raw}: ${tooltipValueFormat(best.raw)})`,
      })
    }
  }

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-learning-curve', className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      {runs.length > 1 && (
        <div className="tx-chart-legend" role="group" aria-label="Runs legend">
          {runs.map((r, i) => (
            <TxChartLegendItem
              key={r.name}
              label={r.name}
              color={r.color ?? ChartPalette.categoricalVar(i)}
              variant="line"
              active={!hidden[r.name]}
              muted={Boolean(highlightedRun && highlightedRun !== r.name)}
              onToggle={() => setHidden(prev => ({ ...prev, [r.name]: !prev[r.name] }))}
            />
          ))}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={svgH}
          viewBox={`0 0 ${box.width} ${svgH}`}
          role="img"
          aria-label={ariaDescription ?? mergedLabels.chart}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const px = e.clientX - rect.left
            const py = e.clientY - rect.top
            setPointerPos({ x: px, y: py })
            const ratio = clampNumber((px - pad.left) / plotW, 0, 1)
            const tVal = txMin + ratio * (txMax - txMin)
            setHoverStep(xType === 'log' ? 10 ** tVal : tVal)
          }}
          onPointerLeave={() => setHoverStep(null)}
        >
          {yTicks.map((t, i) => (
            <g key={`yt-${i}`}>
              <line className="tx-chart-grid__line" x1={pad.left} x2={pad.left + plotW} y1={sy(t)} y2={sy(t)} />
              <text className="tx-chart-axis__tick" x={pad.left - 8} y={sy(t) + 3.5} textAnchor="end">
                {yAxisTickFormat(t)}
              </text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={`xt-${i}`} className="tx-chart-axis__tick" x={sx(t)} y={pad.top + plotH + 16} textAnchor="middle">
              {xAxisTickFormat(t)}
            </text>
          ))}
          {xAxisName && <text className="tx-chart-axis__name" x={pad.left + plotW / 2} y={svgH - 4} textAnchor="middle">{xAxisName}</text>}
          {yAxisName && <text className="tx-chart-axis__name" x={pad.left} y={12} textAnchor="start">{yAxisName}</text>}

          {curves.map((c) => {
            const dimmed = Boolean(highlightedRun && highlightedRun !== c.name)
            const smoothedPath = buildSmoothPath(c.points.map(p => ({ x: sx(p.step), y: sy(p.smoothed) })))
            const rawPath = c.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.step).toFixed(1)} ${sy(p.raw).toFixed(1)}`).join(' ')
            const bandPath = showBand && c.hasBand && c.points.length >= 2
              ? [
                  ...c.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.step).toFixed(1)} ${sy(p.high ?? p.smoothed).toFixed(1)}`),
                  ...[...c.points].reverse().map(p => `L ${sx(p.step).toFixed(1)} ${sy(p.low ?? p.smoothed).toFixed(1)}`),
                  'Z',
                ].join(' ')
              : ''
            return (
              <g key={c.name} opacity={dimmed ? 0.14 : 1}>
                {bandPath && <path d={bandPath} fill={c.color} fillOpacity={0.14} />}
                {showRaw && rawPath && <path d={rawPath} fill="none" stroke={c.color} strokeOpacity={0.28} strokeWidth={1.1} />}
                {smoothedPath && <path d={smoothedPath} fill="none" stroke={c.color} strokeWidth={2} strokeLinecap="round" />}
              </g>
            )
          })}

          {snapStep !== null && (
            <line className="tx-echart__crosshair" x1={sx(snapStep)} x2={sx(snapStep)} y1={pad.top} y2={pad.top + plotH} />
          )}
        </svg>

        {snapStep !== null && rows.length > 0 && (
          <TxChartTooltip
            open
            x={pointerPos.x}
            y={pointerPos.y}
            containerWidth={box.width}
            containerHeight={svgH}
            title={mergedLabels.step(stepFormat(snapStep))}
            rows={rows}
          />
        )}
      </div>
    </div>
  )
})
TxLearningCurve.displayName = 'TxLearningCurve'

/* ─── TxMonoChart ──────────────────────────────────────────────────────────── */

export const MONO_CHART_VARIANTS = [
  'mono-activity-green',
  'mono-activity-blue',
  'mono-activity-purple',
  'mono-rounded-line',
  'mono-rounded-bar',
  'mono-rounded-area',
  'mono-rounded-donut',
  'mono-rounded-composed',
  'mono-rounded-scatter',
  'mono-rounded-candlestick',
  'mono-rounded-kpi',
  'mono-rounded-pyramid',
  'mono-rounded-radial-group',
  'mono-rounded-gauge-arc',
  'mono-rounded-bullet',
  'mono-rounded-sankey',
  'mono-rounded-step',
  'mono-rounded-stacked-bar',
  'mono-rounded-radar',
  'mono-rounded-radial-gauge',
  'mono-rounded-funnel',
  'mono-rounded-heatmap',
  'mono-rounded-sparkline',
  'mono-rounded-bubble',
  'mono-rounded-treemap',
  'mono-rounded-stream',
  'mono-rounded-meter',
  'mono-rounded-waterfall',
  'mono-rounded-polar',
  'mono-rounded-range',
] as const

export type MonoChartVariant = typeof MONO_CHART_VARIANTS[number] | 'github-activity'
export type MonoChartSeriesMode = 'single' | 'dual'
export type MonoChartLayout = 'col' | 'row'
export type MonoChartCurve = 'monotone' | 'natural'
export type MonoChartAccent = 'green' | 'blue' | 'purple' | 'mono'

export interface MonoChartPoint { x: string | number, value: number }
export interface MonoChartSeries { id?: string, name: string, data: MonoChartPoint[], metric?: string | number, opacity?: number }
export interface MonoChartItem { label: string, value: number, max?: number, target?: number, opacity?: number }
export interface MonoChartContribution { date: string, count: number, level: 0 | 1 | 2 | 3 | 4 }
export interface MonoChartData {
  categories?: Array<string | number>
  series?: MonoChartSeries[]
  items?: MonoChartItem[]
  contributions?: MonoChartContribution[]
  metric?: string | number
  metricLabel?: string
  change?: string
}
export interface MonoChartPeriod { value: string, label: string }
export interface MonoChartHit { key: string, label: string, rows: Array<{ name: string, value: number | string }>, value?: number, x: number, y: number }

export interface MonoChartProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  variant?: MonoChartVariant
  data?: MonoChartData
  width?: number
  height?: number
  title?: string
  ariaLabel?: string
  compact?: boolean
  controls?: boolean
  periods?: MonoChartPeriod[]
  period?: string
  periodData?: Record<string, MonoChartData>
  centerMetric?: string | number
  centerLabel?: string
  showTooltip?: boolean
  showLegend?: boolean
  accentColor?: MonoChartAccent
  formatValue?: (value: number) => string
  onPeriodChange?: (period: string) => void
  onHover?: (hit: MonoChartHit | null) => void
  onSelect?: (hit: MonoChartHit) => void
}

export const TxMonoChart = forwardRef<HTMLDivElement, MonoChartProps>((
  {
    variant = 'mono-rounded-bar',
    data,
    width,
    height = 240,
    title,
    ariaLabel,
    compact = false,
    controls = false,
    periods,
    period: controlledPeriod,
    periodData,
    centerMetric,
    centerLabel,
    showTooltip = true,
    accentColor = 'mono',
    formatValue = formatChartNumber,
    onPeriodChange,
    onHover,
    onSelect,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [internalPeriod, setInternalPeriod] = useState(controlledPeriod ?? periods?.[0]?.value ?? '')
  const activePeriod = controlledPeriod ?? internalPeriod
  const resolvedData = (activePeriod && periodData?.[activePeriod]) || data || {}
  const [hovered, setHovered] = useState<MonoChartHit | null>(null)

  const svgH = Math.max(100, height - (title || (controls && periods?.length) ? 34 : 0))
  const box = useElementSize(hostRef, width, svgH, 420, svgH)

  const accentVar = variant.includes('green') || accentColor === 'green'
    ? 'var(--tx-color-success, #67c23a)'
    : variant.includes('blue') || accentColor === 'blue'
      ? 'var(--tx-color-primary, #409eff)'
      : variant.includes('purple') || accentColor === 'purple'
        ? 'var(--tx-chart-categorical-4, #8d58ee)'
        : 'var(--tx-text-color-primary, #303133)'

  const isActivity = variant.startsWith('mono-activity') || variant === 'github-activity'
  const isDonut = variant === 'mono-rounded-donut' || variant === 'mono-rounded-radial-gauge' || variant === 'mono-rounded-gauge-arc'
  const isLine = variant === 'mono-rounded-line' || variant === 'mono-rounded-area' || variant === 'mono-rounded-step' || variant === 'mono-rounded-sparkline'

  const series = resolvedData.series ?? []
  const items = resolvedData.items ?? []
  const contributions = resolvedData.contributions ?? []
  const isEmpty = !series.length && !items.length && !contributions.length && resolvedData.metric === undefined

  const triggerHit = (hit: MonoChartHit | null) => {
    setHovered(hit)
    onHover?.(hit)
  }

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-mono-chart', `tx-mono-chart--${variant}`, { 'is-compact': compact }, className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      {(title || (controls && periods?.length)) && (
        <div className="tx-mono-chart__header">
          {title && <span className="tx-mono-chart__title">{title}</span>}
          {controls && periods && periods.length > 0 && (
            <div className="tx-mono-chart__periods" role="tablist">
              {periods.map(p => (
                <button
                  key={p.value}
                  type="button"
                  role="tab"
                  className={cn('tx-mono-chart__period', { 'is-active': activePeriod === p.value })}
                  aria-selected={activePeriod === p.value}
                  onClick={() => {
                    setInternalPeriod(p.value)
                    onPeriodChange?.(p.value)
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {isEmpty
        ? <div className="tx-chart-empty" role="status">No data</div>
        : (
            <div className="tx-echart__stage">
              <svg
                className="tx-echart__svg"
                width={box.width}
                height={box.height}
                viewBox={`0 0 ${box.width} ${box.height}`}
                role="img"
                aria-label={ariaLabel ?? title ?? `Mono chart (${variant})`}
                onPointerLeave={() => triggerHit(null)}
              >
                {isActivity && contributions.length > 0 && (() => {
                  const cols = Math.max(1, Math.ceil(contributions.length / 7))
                  const cell = clampNumber(Math.min((box.width - 20) / cols, (box.height - 20) / 7) - 3, 6, 16)
                  return contributions.map((c, idx) => {
                    const col = Math.floor(idx / 7)
                    const row = idx % 7
                    const x = 10 + col * (cell + 3)
                    const y = 10 + row * (cell + 3)
                    const opacity = c.level === 0 ? 0.1 : 0.25 + c.level * 0.18
                    const hit: MonoChartHit = { key: c.date, label: c.date, rows: [{ name: 'Activity', value: c.count }], value: c.count, x, y }
                    return (
                      <rect
                        key={c.date}
                        x={x}
                        y={y}
                        width={cell}
                        height={cell}
                        rx={3}
                        fill={accentVar}
                        fillOpacity={opacity}
                        onPointerMove={() => triggerHit(hit)}
                        onClick={() => onSelect?.(hit)}
                      />
                    )
                  })
                })()}

                {isDonut && items.length > 0 && (() => {
                  const total = items.reduce((s, it) => s + Math.max(0, it.value), 0) || 1
                  const cx = box.width / 2
                  const cy = box.height / 2
                  const rOut = Math.max(24, Math.min(box.width, box.height) * 0.38)
                  const rIn = rOut * 0.62
                  let angle = -Math.PI / 2
                  return (
                    <>
                      {items.map((it, idx) => {
                        const sweep = (Math.max(0, it.value) / total) * Math.PI * 2
                        const d = describeArcSlice(cx, cy, rIn, rOut, angle, angle + sweep)
                        angle += sweep
                        const hit: MonoChartHit = { key: it.label, label: it.label, rows: [{ name: it.label, value: formatValue(it.value) }], value: it.value, x: cx, y: cy }
                        return (
                          <path
                            key={it.label}
                            d={d}
                            fill={accentVar}
                            fillOpacity={it.opacity ?? Math.max(0.2, 1 - idx * 0.18)}
                            onPointerMove={() => triggerHit(hit)}
                            onClick={() => onSelect?.(hit)}
                          />
                        )
                      })}
                      {(centerMetric !== undefined || resolvedData.metric !== undefined) && (
                        <text className="tx-echart__center-label" x={cx} y={cy + 4} textAnchor="middle">
                          {String(centerMetric ?? resolvedData.metric)}
                        </text>
                      )}
                      {(centerLabel || resolvedData.metricLabel) && (
                        <text className="tx-chart-axis__tick" x={cx} y={cy + 20} textAnchor="middle">
                          {centerLabel ?? resolvedData.metricLabel}
                        </text>
                      )}
                    </>
                  )
                })()}

                {isLine && series.length > 0 && (() => {
                  const pad = { top: 14, right: 14, bottom: 24, left: 32 }
                  const pw = Math.max(1, box.width - pad.left - pad.right)
                  const ph = Math.max(1, box.height - pad.top - pad.bottom)
                  const allV = series.flatMap(s => s.data.map(p => p.value))
                  const minV = Math.min(0, ...allV)
                  const maxV = Math.max(...allV, 1)
                  const spanV = maxV - minV || 1
                  return series.map((s, sIdx) => {
                    const pts = s.data.map((pt, i) => ({
                      x: pad.left + (i / Math.max(1, s.data.length - 1)) * pw,
                      y: pad.top + ph - ((pt.value - minV) / spanV) * ph,
                      pt,
                    }))
                    const d = buildSmoothPath(pts)
                    const area = variant === 'mono-rounded-area' && pts.length >= 2
                      ? `${d} L ${pts[pts.length - 1]!.x} ${pad.top + ph} L ${pts[0]!.x} ${pad.top + ph} Z`
                      : ''
                    return (
                      <g key={s.id ?? s.name}>
                        {area && <path d={area} fill={accentVar} fillOpacity={0.14} />}
                        {d && <path d={d} fill="none" stroke={accentVar} strokeOpacity={s.opacity ?? Math.max(0.3, 1 - sIdx * 0.25)} strokeWidth={2.2} strokeLinecap="round" />}
                        {pts.map((p, idx) => {
                          const hit: MonoChartHit = { key: `${s.name}-${idx}`, label: String(p.pt.x), rows: [{ name: s.name, value: formatValue(p.pt.value) }], value: p.pt.value, x: p.x, y: p.y }
                          return (
                            <circle
                              key={idx}
                              cx={p.x}
                              cy={p.y}
                              r={3.5}
                              fill={accentVar}
                              fillOpacity={0.85}
                              onPointerMove={() => triggerHit(hit)}
                              onClick={() => onSelect?.(hit)}
                            />
                          )
                        })}
                      </g>
                    )
                  })
                })()}

                {!isActivity && !isDonut && !isLine && (() => {
                  const entries: Array<{ label: string, value: number }> = items.length > 0
                    ? items.map(it => ({ label: it.label, value: it.value }))
                    : (series[0]?.data.map(pt => ({ label: String(pt.x), value: pt.value })) ?? [])
                  const pad = { top: 14, right: 14, bottom: 26, left: 24 }
                  const pw = Math.max(1, box.width - pad.left - pad.right)
                  const ph = Math.max(1, box.height - pad.top - pad.bottom)
                  const maxV = Math.max(...entries.map(e => e.value), 1)
                  const slot = pw / Math.max(1, entries.length)
                  const barW = clampNumber(slot * 0.62, 6, 36)
                  return entries.map((entry, idx) => {
                    const h = Math.max(3, (entry.value / maxV) * ph)
                    const x = pad.left + idx * slot + (slot - barW) / 2
                    const y = pad.top + ph - h
                    const hit: MonoChartHit = { key: entry.label, label: entry.label, rows: [{ name: entry.label, value: formatValue(entry.value) }], value: entry.value, x: x + barW / 2, y }
                    return (
                      <g key={`${entry.label}-${idx}`}>
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={h}
                          rx={Math.min(6, barW / 2)}
                          fill={accentVar}
                          fillOpacity={hovered?.key === entry.label ? 1 : 0.78}
                          onPointerMove={() => triggerHit(hit)}
                          onClick={() => onSelect?.(hit)}
                        />
                        <text className="tx-chart-axis__tick" x={x + barW / 2} y={pad.top + ph + 15} textAnchor="middle">
                          {entry.label}
                        </text>
                      </g>
                    )
                  })
                })()}
              </svg>

              {showTooltip && hovered && (
                <TxChartTooltip
                  open
                  x={hovered.x}
                  y={hovered.y}
                  containerWidth={box.width}
                  containerHeight={box.height}
                  title={hovered.label}
                  rows={hovered.rows.map(r => ({ name: r.name, color: accentVar, value: String(r.value) }))}
                />
              )}
            </div>
          )}
    </div>
  )
})
TxMonoChart.displayName = 'TxMonoChart'

/* ─── TxDitherChart ────────────────────────────────────────────────────────── */

export const DITHER_CHART_VARIANTS = [
  'dither-donut',
  'dither-stacked',
  'dither-growth',
  'dither-heatmap',
  'dither-gauge',
  'dither-traffic',
  'dither-funnel',
  'dither-device',
  'dither-storage',
  'dither-revenue',
  'dither-uptime',
  'dither-bar',
  'dither-radial',
  'dither-scatter',
  'dither-heatmap-grid',
  'dither-sparkline-matrix',
  'members-growth',
  'payments',
  'plan-card',
] as const

export type DitherChartVariant = typeof DITHER_CHART_VARIANTS[number]

export const DITHER_PATTERNS = [
  'pixel',
  'ordered',
  'dot',
  'hatched',
  'duotone',
  'striped',
  'dotted',
  'area-gradient',
  'primary-gradient',
  'noise',
] as const

export type DitherPattern = typeof DITHER_PATTERNS[number]

export interface DitherPoint { label: string, value: number }
export interface DitherSeries {
  id: string
  label: string
  value?: number
  capacity?: number
  data?: readonly DitherPoint[]
  color?: string
  unit?: string
  change?: string
}
export interface DitherNode { id: string, label: string, x: number, y: number, radius?: number, value: number, color?: string }
export interface DitherCell { id: string, label: string, row: number, column: number, value: number, status?: 'up' | 'degraded' | 'down' }
export interface DitherPeriod { id: string, label: string, series?: readonly DitherSeries[], nodes?: readonly DitherNode[], cells?: readonly DitherCell[] }
export interface DitherHover { id: string, seriesId?: string, label: string, value: number }

export interface DitherChartProps extends HTMLAttributes<HTMLDivElement> {
  variant?: DitherChartVariant
  pattern?: DitherPattern
  series?: readonly DitherSeries[]
  nodes?: readonly DitherNode[]
  cells?: readonly DitherCell[]
  periods?: readonly DitherPeriod[]
  period?: string
  title?: string
  description?: string
  width?: number
  height?: number
  compact?: boolean
  showLegend?: boolean
  maxValue?: number
  formatValue?: (value: number, label: string, series?: DitherSeries) => string
  onPeriodChange?: (id: string) => void
  onHoverChange?: (hover: DitherHover | null) => void
}

export const TxDitherChart = forwardRef<HTMLDivElement, DitherChartProps>((
  {
    variant = 'dither-bar',
    pattern = 'dot',
    series = [],
    nodes = [],
    cells = [],
    periods,
    period: controlledPeriod,
    title,
    description,
    width,
    height = 240,
    compact = false,
    showLegend = true,
    formatValue = v => formatChartNumber(v),
    onPeriodChange,
    onHoverChange,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [internalPeriod, setInternalPeriod] = useState(controlledPeriod ?? periods?.[0]?.id ?? '')
  const activePeriodId = controlledPeriod ?? internalPeriod
  const activePeriodObj = periods?.find(p => p.id === activePeriodId)
  const activeSeries = activePeriodObj?.series ?? series
  const activeCells = activePeriodObj?.cells ?? cells
  const activeNodes = activePeriodObj?.nodes ?? nodes

  const [hovered, setHovered] = useState<{ item: DitherHover, x: number, y: number, color: string } | null>(null)
  const svgH = Math.max(100, height - (title || periods?.length ? 34 : 0) - (showLegend && activeSeries.length ? 30 : 0))
  const box = useElementSize(hostRef, width, svgH, 440, svgH)

  const patId = (i: number) => `tx-dp-${uid}-${pattern}-${i}`

  const setHover = (next: { item: DitherHover, x: number, y: number, color: string } | null) => {
    setHovered(next)
    onHoverChange?.(next?.item ?? null)
  }

  return (
    <div
      ref={mergeRefs(ref, hostRef)}
      className={cn('tx-echart tx-dither-chart', `tx-dither-chart--${variant}`, { 'is-compact': compact }, className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      {(title || periods?.length) && (
        <div className="tx-mono-chart__header">
          <div>
            {title && <span className="tx-mono-chart__title">{title}</span>}
            {description && <span className="tx-dither-chart__desc">{description}</span>}
          </div>
          {periods && periods.length > 0 && (
            <div className="tx-mono-chart__periods" role="tablist">
              {periods.map(p => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  className={cn('tx-mono-chart__period', { 'is-active': activePeriodId === p.id })}
                  aria-selected={activePeriodId === p.id}
                  onClick={() => {
                    setInternalPeriod(p.id)
                    onPeriodChange?.(p.id)
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          aria-label={title ?? `Dither chart (${variant})`}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            {(activeSeries.length ? activeSeries : [{ id: 'default', label: 'Default' }]).map((s, i) => {
              const color = s.color ?? ChartPalette.categoricalVar(i)
              return (
                <pattern key={s.id} id={patId(i)} width="6" height="6" patternUnits="userSpaceOnUse">
                  <rect width="6" height="6" fill={color} fillOpacity={0.18} />
                  {pattern === 'striped' || pattern === 'hatched'
                    ? <path d="M 0 6 L 6 0" stroke={color} strokeWidth="1.5" />
                    : pattern === 'pixel' || pattern === 'ordered'
                      ? <rect x="0" y="0" width="3" height="3" fill={color} fillOpacity={0.85} />
                      : <circle cx="3" cy="3" r="1.4" fill={color} />}
                </pattern>
              )
            })}
          </defs>

          {variant === 'dither-donut' && activeSeries.length > 0 && (() => {
            const total = activeSeries.reduce((sum, s) => sum + (s.value ?? s.data?.reduce((a, b) => a + b.value, 0) ?? 0), 0) || 1
            const cx = box.width / 2
            const cy = box.height / 2
            const rOut = Math.max(24, Math.min(box.width, box.height) * 0.4)
            const rIn = rOut * 0.58
            let angle = -Math.PI / 2
            return activeSeries.map((s, i) => {
              const val = s.value ?? s.data?.reduce((a, b) => a + b.value, 0) ?? 0
              const sweep = (val / total) * Math.PI * 2
              const d = describeArcSlice(cx, cy, rIn, rOut, angle, angle + sweep)
              angle += sweep
              const color = s.color ?? ChartPalette.categoricalVar(i)
              return (
                <path
                  key={s.id}
                  d={d}
                  fill={`url(#${patId(i)})`}
                  stroke={color}
                  strokeWidth={1.5}
                  onPointerMove={() => setHover({ item: { id: s.id, seriesId: s.id, label: s.label, value: val }, x: cx, y: cy, color })}
                />
              )
            })
          })()}

          {(variant === 'dither-heatmap' || variant === 'dither-heatmap-grid' || variant === 'dither-uptime') && activeCells.length > 0 && (() => {
            const maxRow = Math.max(...activeCells.map(c => c.row), 0) + 1
            const maxCol = Math.max(...activeCells.map(c => c.column), 0) + 1
            const cw = Math.max(8, (box.width - 16) / maxCol)
            const ch = Math.max(8, (box.height - 16) / maxRow)
            return activeCells.map((cell) => {
              const x = 8 + cell.column * cw
              const y = 8 + cell.row * ch
              const fill = cell.status === 'down'
                ? 'var(--tx-chart-semantic-attention, #fc574a)'
                : cell.status === 'degraded'
                  ? 'var(--tx-chart-semantic-warning, #f8a054)'
                  : rampColor(clampNumber(cell.value, 0, 1), DEFAULT_MAP_SCALE_VARS)
              return (
                <rect
                  key={cell.id}
                  x={x + 1}
                  y={y + 1}
                  width={Math.max(2, cw - 2)}
                  height={Math.max(2, ch - 2)}
                  rx={3}
                  fill={fill}
                  onPointerMove={() => setHover({ item: { id: cell.id, label: cell.label, value: cell.value }, x, y, color: fill })}
                />
              )
            })
          })()}

          {activeNodes.length > 0 && (variant === 'dither-scatter' || variant === 'dither-traffic') && activeNodes.map((node, i) => {
            const cx = 16 + (clampNumber(node.x, 0, 100) / 100) * Math.max(1, box.width - 32)
            const cy = 16 + (1 - clampNumber(node.y, 0, 100) / 100) * Math.max(1, box.height - 32)
            const color = node.color ?? ChartPalette.categoricalVar(i)
            return (
              <circle
                key={node.id}
                cx={cx}
                cy={cy}
                r={node.radius ?? 8}
                fill={color}
                fillOpacity={0.75}
                onPointerMove={() => setHover({ item: { id: node.id, label: node.label, value: node.value }, x: cx, y: cy, color })}
              />
            )
          })}

          {variant !== 'dither-donut' && !(activeCells.length > 0 && (variant === 'dither-heatmap' || variant === 'dither-heatmap-grid' || variant === 'dither-uptime')) && !(activeNodes.length > 0 && (variant === 'dither-scatter' || variant === 'dither-traffic')) && (() => {
            const bars = activeSeries.flatMap((s, sIdx) => {
              if (s.data?.length)
                return s.data.map((pt, i) => ({ id: `${s.id}-${i}`, label: pt.label, value: pt.value, sIdx, color: s.color ?? ChartPalette.categoricalVar(sIdx) }))
              return [{ id: s.id, label: s.label, value: s.value ?? 0, sIdx, color: s.color ?? ChartPalette.categoricalVar(sIdx) }]
            })
            const maxV = Math.max(...bars.map(b => b.value), 1)
            const pad = { top: 12, right: 12, bottom: 24, left: 12 }
            const pw = Math.max(1, box.width - pad.left - pad.right)
            const ph = Math.max(1, box.height - pad.top - pad.bottom)
            const slot = pw / Math.max(1, bars.length)
            const bw = clampNumber(slot * 0.68, 6, 40)
            return bars.map((b, i) => {
              const bh = Math.max(3, (b.value / maxV) * ph)
              const x = pad.left + i * slot + (slot - bw) / 2
              const y = pad.top + ph - bh
              return (
                <g key={b.id}>
                  <rect
                    x={x}
                    y={y}
                    width={bw}
                    height={bh}
                    rx={4}
                    fill={`url(#${patId(b.sIdx)})`}
                    stroke={b.color}
                    strokeWidth={1.25}
                    onPointerMove={() => setHover({ item: { id: b.id, label: b.label, value: b.value }, x: x + bw / 2, y, color: b.color })}
                  />
                  <text className="tx-chart-axis__tick" x={x + bw / 2} y={pad.top + ph + 15} textAnchor="middle">
                    {b.label}
                  </text>
                </g>
              )
            })
          })()}
        </svg>

        {hovered && (
          <TxChartTooltip
            open
            x={hovered.x}
            y={hovered.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.item.label}
            rows={[{ name: hovered.item.label, color: hovered.color, value: formatValue(hovered.item.value, hovered.item.label) }]}
          />
        )}
      </div>

      {showLegend && activeSeries.length > 0 && (
        <div className="tx-chart-legend" role="group" aria-label="Dither legend">
          {activeSeries.map((s, i) => (
            <TxChartLegendItem key={s.id} label={s.label} color={s.color ?? ChartPalette.categoricalVar(i)} variant="square" />
          ))}
        </div>
      )}
    </div>
  )
})
TxDitherChart.displayName = 'TxDitherChart'

/* ─── TxBubbleMap & TxChoroplethMap ────────────────────────────────────────── */

export interface MapGeoJsonFeature {
  type: 'Feature'
  id?: string | number
  properties?: Record<string, unknown> | null
  geometry: {
    type?: string
    coordinates?: unknown
  } | unknown
}

export interface MapGeoJson {
  type: 'FeatureCollection'
  features: MapGeoJsonFeature[]
}

export type MapAccessor<T, V> = keyof T | ((row: T) => V)
export type MapStyle<T, V> = V | ((row: T) => V)

export interface MapLabels {
  map: string
  instructions: string
}

export const MAP_DEFAULT_LABELS: MapLabels = {
  map: 'Map',
  instructions: 'Drag or use arrow keys to pan. Press + / - to zoom, 0 or double-click to reset.',
}

export interface RoamState {
  scale: number
  tx: number
  ty: number
}

export interface MapBaseProps extends HTMLAttributes<HTMLDivElement> {
  geoJson: MapGeoJson
  center?: [number, number]
  zoom?: number
  roam?: boolean
  showTooltip?: boolean
  valueFormat?: (value: number) => string
  height?: number
  width?: number
  labels?: Partial<MapLabels>
}

function readAccessor<T, V>(row: T, accessor: MapAccessor<T, V>): V {
  return typeof accessor === 'function' ? accessor(row) : (row[accessor] as unknown as V)
}

function resolveMapStyle<T, V>(row: T, style: MapStyle<T, V> | undefined, fallback: V): V {
  if (style === undefined)
    return fallback
  return typeof style === 'function' ? (style as (r: T) => V)(row) : style
}

function projectMercator(lng: number, lat: number, width: number, height: number): [number, number] {
  const clampedLat = clampNumber(lat, -MERCATOR_MAX_LAT, MERCATOR_MAX_LAT)
  const x = ((lng + 180) / 360) * width
  const rad = (clampedLat * Math.PI) / 180
  const mercN = Math.log(Math.tan(Math.PI / 4 + rad / 2))
  const maxMerc = Math.log(Math.tan(Math.PI / 4 + (MERCATOR_MAX_LAT * Math.PI) / 360))
  const y = height / 2 - (mercN / (2 * maxMerc)) * height
  return [x, y]
}

function geometryToSvgPath(geometry: unknown, width: number, height: number): string {
  if (!geometry || typeof geometry !== 'object')
    return ''
  const g = geometry as { type?: string, coordinates?: unknown }
  const ringToPath = (ring: number[][]) =>
    `${ring.map((coord, i) => {
      const [x, y] = projectMercator(coord[0] ?? 0, coord[1] ?? 0, width, height)
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
    }).join(' ')} Z`

  if (g.type === 'Polygon' && Array.isArray(g.coordinates))
    return (g.coordinates as number[][][]).map(ringToPath).join(' ')
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates))
    return (g.coordinates as number[][][][]).flatMap(poly => poly.map(ringToPath)).join(' ')
  return ''
}

function useMapRoam(initialZoom = 1, enabled = true) {
  const [roam, setRoam] = useState<RoamState>({ scale: initialZoom, tx: 0, ty: 0 })
  const dragRef = useRef<{ x: number, y: number, tx: number, ty: number } | null>(null)

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!enabled)
      return
    dragRef.current = { x: e.clientX, y: e.clientY, tx: roam.tx, ty: roam.ty }
  }
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!enabled || !dragRef.current)
      return
    const dx = e.clientX - dragRef.current.x
    const dy = e.clientY - dragRef.current.y
    setRoam(prev => ({ ...prev, tx: dragRef.current!.tx + dx, ty: dragRef.current!.ty + dy }))
  }
  const onPointerUp = () => {
    dragRef.current = null
  }
  const onWheel = (e: WheelEvent<SVGSVGElement>) => {
    if (!enabled || (!e.ctrlKey && !e.metaKey))
      return
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.15 : 0.87
    setRoam(prev => ({ ...prev, scale: clampNumber(prev.scale * factor, 0.75, 8) }))
  }
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!enabled)
      return
    if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, scale: clampNumber(prev.scale * 1.2, 0.75, 8) }))
    }
    else if (e.key === '-') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, scale: clampNumber(prev.scale / 1.2, 0.75, 8) }))
    }
    else if (e.key === '0') {
      e.preventDefault()
      setRoam({ scale: initialZoom, tx: 0, ty: 0 })
    }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, tx: prev.tx + 24 }))
    }
    else if (e.key === 'ArrowRight') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, tx: prev.tx - 24 }))
    }
    else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, ty: prev.ty + 24 }))
    }
    else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setRoam(prev => ({ ...prev, ty: prev.ty - 24 }))
    }
  }
  const reset = () => setRoam({ scale: initialZoom, tx: 0, ty: 0 })

  return { roam, onPointerDown, onPointerMove, onPointerUp, onWheel, onKeyDown, reset }
}

export interface BubbleMapProps<T = Record<string, unknown>> extends MapBaseProps {
  data: T[]
  lng: MapAccessor<T, number>
  lat: MapAccessor<T, number>
  value: MapAccessor<T, number>
  name?: MapAccessor<T, string>
  minRadius?: number
  maxRadius?: number
  bubbleSize?: (value: number) => number
  bubbleColor?: MapStyle<T, string>
  bubbleBorderColor?: MapStyle<T, string>
  bubbleBorderWidth?: MapStyle<T, number>
}

export function TxBubbleMap<T = Record<string, unknown>>({
  geoJson,
  data,
  lng,
  lat,
  value,
  name,
  minRadius = 6,
  maxRadius = 24,
  bubbleSize,
  bubbleColor,
  bubbleBorderColor = 'transparent',
  bubbleBorderWidth = 0,
  zoom = 1,
  roam = true,
  showTooltip = true,
  valueFormat = v => v.toLocaleString(),
  height = 320,
  width,
  labels,
  className,
  style,
  ...rest
}: BubbleMapProps<T>) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const box = useElementSize(hostRef, width, height, 560, height)
  const mergedLabels = { ...MAP_DEFAULT_LABELS, ...labels }
  const panZoom = useMapRoam(zoom, roam)
  const [hovered, setHovered] = useState<{ label: string, val: number, color: string, x: number, y: number } | null>(null)

  const featurePaths = useMemo(
    () => (geoJson?.features ?? []).map((f, idx) => ({ key: String(f.id ?? idx), d: geometryToSvgPath(f.geometry, box.width, box.height) })),
    [geoJson, box.width, box.height],
  )

  const vals = data.map(r => readAccessor(r, value)).filter(Number.isFinite)
  const minV = vals.length ? Math.min(...vals) : 0
  const maxV = vals.length ? Math.max(...vals) : 1
  const spanV = maxV - minV || 1

  return (
    <div
      ref={hostRef}
      className={cn('tx-echart tx-bubble-map', className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg tx-map__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          tabIndex={roam ? 0 : undefined}
          aria-label={`${mergedLabels.map}. ${mergedLabels.instructions}`}
          onPointerDown={panZoom.onPointerDown}
          onPointerMove={panZoom.onPointerMove}
          onPointerUp={panZoom.onPointerUp}
          onPointerLeave={() => {
            panZoom.onPointerUp()
            setHovered(null)
          }}
          onWheel={panZoom.onWheel}
          onKeyDown={panZoom.onKeyDown}
          onDoubleClick={panZoom.reset}
        >
          <g transform={`translate(${panZoom.roam.tx.toFixed(1)}, ${panZoom.roam.ty.toFixed(1)}) scale(${panZoom.roam.scale.toFixed(3)})`}>
            {featurePaths.map(f => (
              <path key={f.key} className="tx-map__land" d={f.d} />
            ))}
            {data.map((row, idx) => {
              const rLng = readAccessor(row, lng)
              const rLat = readAccessor(row, lat)
              const rVal = readAccessor(row, value)
              const rName = name ? readAccessor(row, name) : `${rLat.toFixed(1)}, ${rLng.toFixed(1)}`
              const [cx, cy] = projectMercator(rLng, rLat, box.width, box.height)
              const norm = Math.sqrt(clampNumber((rVal - minV) / spanV, 0, 1))
              const r = bubbleSize ? bubbleSize(rVal) : minRadius + norm * (maxRadius - minRadius)
              const fill = resolveMapStyle(row, bubbleColor, ChartPalette.categoricalVar(0))
              const stroke = resolveMapStyle(row, bubbleBorderColor, 'transparent')
              const strokeWidth = resolveMapStyle(row, bubbleBorderWidth, 0)
              return (
                <circle
                  key={`${rName}-${idx}`}
                  className="tx-map__bubble"
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={fill}
                  fillOpacity={0.72}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  onPointerMove={() => setHovered({ label: rName, val: rVal, color: fill, x: cx, y: cy })}
                />
              )
            })}
          </g>
        </svg>

        {showTooltip && hovered && (
          <TxChartTooltip
            open
            x={hovered.x}
            y={hovered.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.label}
            rows={[{ name: 'Value', color: hovered.color, value: valueFormat(hovered.val) }]}
          />
        )}
      </div>
    </div>
  )
}
TxBubbleMap.displayName = 'TxBubbleMap'

export interface ChoroplethMapProps<T = Record<string, unknown>> extends MapBaseProps {
  data: T[]
  name: MapAccessor<T, string>
  value: MapAccessor<T, number>
  nameProperty?: string
  colorRange?: string[]
  min?: number
  max?: number
  noDataColor?: string
  showLegend?: boolean
}

export function TxChoroplethMap<T = Record<string, unknown>>({
  geoJson,
  data,
  name,
  value,
  nameProperty = 'name',
  colorRange,
  min,
  max,
  noDataColor = 'var(--tx-chart-map-area, #e5e7eb)',
  showLegend = false,
  zoom = 1,
  roam = true,
  showTooltip = true,
  valueFormat = v => v.toLocaleString(),
  height = 320,
  width,
  labels,
  className,
  style,
  ...rest
}: ChoroplethMapProps<T>) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const svgH = Math.max(120, height - (showLegend ? 28 : 0))
  const box = useElementSize(hostRef, width, svgH, 560, svgH)
  const mergedLabels = { ...MAP_DEFAULT_LABELS, ...labels }
  const panZoom = useMapRoam(zoom, roam)
  const [hovered, setHovered] = useState<{ label: string, val?: number, color: string, x: number, y: number } | null>(null)

  const stops = colorRange?.length ? colorRange : DEFAULT_MAP_SCALE_VARS

  const valueByRegion = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of data) {
      const k = String(readAccessor(row, name))
      const v = readAccessor(row, value)
      if (Number.isFinite(v))
        map.set(k, v)
    }
    return map
  }, [data, name, value])

  const vals = Array.from(valueByRegion.values())
  const minV = min ?? (vals.length ? Math.min(...vals) : 0)
  const maxV = max ?? (vals.length ? Math.max(...vals) : 100)
  const spanV = maxV - minV || 1

  const features = useMemo(() => {
    return (geoJson?.features ?? []).map((f, idx) => {
      const regionName = String(f.properties?.[nameProperty] ?? f.id ?? idx)
      const val = valueByRegion.get(regionName)
      const fill = val !== undefined ? rampColor((val - minV) / spanV, stops) : noDataColor
      return {
        key: `${regionName}-${idx}`,
        regionName,
        val,
        fill,
        d: geometryToSvgPath(f.geometry, box.width, box.height),
      }
    })
  }, [geoJson, nameProperty, valueByRegion, minV, spanV, stops, noDataColor, box.width, box.height])

  return (
    <div
      ref={hostRef}
      className={cn('tx-echart tx-choropleth-map', className)}
      style={{ width: width ? `${width}px` : '100%', height: `${height}px`, ...style }}
      {...rest}
    >
      <div className="tx-echart__stage">
        <svg
          className="tx-echart__svg tx-map__svg"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${box.width} ${box.height}`}
          role="img"
          tabIndex={roam ? 0 : undefined}
          aria-label={`${mergedLabels.map}. ${mergedLabels.instructions}`}
          onPointerDown={panZoom.onPointerDown}
          onPointerMove={panZoom.onPointerMove}
          onPointerUp={panZoom.onPointerUp}
          onPointerLeave={() => {
            panZoom.onPointerUp()
            setHovered(null)
          }}
          onWheel={panZoom.onWheel}
          onKeyDown={panZoom.onKeyDown}
          onDoubleClick={panZoom.reset}
        >
          <g transform={`translate(${panZoom.roam.tx.toFixed(1)}, ${panZoom.roam.ty.toFixed(1)}) scale(${panZoom.roam.scale.toFixed(3)})`}>
            {features.map(f => (
              <path
                key={f.key}
                className="tx-map__region"
                d={f.d}
                fill={f.fill}
                fillOpacity={hovered && hovered.label !== f.regionName ? 0.55 : 1}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect()
                  const x = rect ? e.clientX - rect.left : box.width / 2
                  const y = rect ? e.clientY - rect.top : box.height / 2
                  setHovered({ label: f.regionName, val: f.val, color: f.fill, x, y })
                }}
              />
            ))}
          </g>
        </svg>

        {showTooltip && hovered && (
          <TxChartTooltip
            open
            x={hovered.x}
            y={hovered.y}
            containerWidth={box.width}
            containerHeight={box.height}
            title={hovered.label}
            rows={[{
              name: 'Value',
              color: hovered.color,
              value: hovered.val !== undefined ? valueFormat(hovered.val) : 'No data',
            }]}
          />
        )}
      </div>

      {showLegend && (
        <div className="tx-heatmap__legend">
          <span>{valueFormat(minV)}</span>
          <span className="tx-heatmap__ramp" style={{ background: rampGradient(stops) }} />
          <span>{valueFormat(maxV)}</span>
        </div>
      )}
    </div>
  )
}
TxChoroplethMap.displayName = 'TxChoroplethMap'
