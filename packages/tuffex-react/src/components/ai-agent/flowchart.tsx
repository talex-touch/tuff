// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, KeyboardEvent, MouseEvent, PointerEvent, ReactNode, WheelEvent } from 'react'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

// ============================================================================
// Flowchart Types
// ============================================================================

export type FlowNodeTone = 'violet' | 'orange' | 'accent' | 'green' | 'red' | 'neutral'
export type FlowNodeStatus = 'idle' | 'active' | 'running' | 'success' | 'warning' | 'error'
export type FlowEdgeType = 'bezier' | 'smoothstep' | 'straight'
export type FlowEdgeMarker = 'none' | 'arrow' | 'dot'
export type FlowDirection = 'vertical' | 'horizontal'
export type FlowBackground = 'dots' | 'lines' | 'cross' | 'none'

export interface FlowViewport {
  x: number
  y: number
  zoom: number
}

export interface FlowchartLabels {
  zoomIn?: string
  zoomOut?: string
  fitView?: string
  resetView?: string
  minimap?: string
}

export interface FlowNode {
  id: string
  label?: string
  tone?: FlowNodeTone
  x: number
  y: number
  width?: number
  draggable?: boolean
  status?: FlowNodeStatus
  selected?: boolean
  ports?: boolean
  title?: string
  description?: string
  meta?: string
  badge?: string
}

export interface FlowEdge {
  id?: string
  from: string
  to: string
  dashed?: boolean
  type?: FlowEdgeType
  tone?: FlowNodeTone
  animated?: boolean
  pulse?: boolean
  active?: boolean
  label?: string
  markerEnd?: FlowEdgeMarker
}

export interface TxFlowchartHandle {
  fitView: (padding?: number) => void
  zoomIn: () => void
  zoomOut: () => void
  resetView: () => void
  centerOn: (nodeId: string) => void
  getViewport: () => FlowViewport
}

export interface TxFlowchartProps extends HTMLAttributes<HTMLDivElement> {
  nodes: FlowNode[]
  edges?: FlowEdge[]
  height?: number
  nodeWidth?: number
  grid?: number
  dots?: boolean
  background?: FlowBackground
  direction?: FlowDirection
  edgeType?: FlowEdgeType
  edgeMarker?: FlowEdgeMarker
  ports?: boolean
  selectedId?: string | null
  draggable?: boolean
  snap?: boolean
  snapGuides?: boolean
  pannable?: boolean
  zoomable?: boolean
  minZoom?: number
  maxZoom?: number
  controls?: boolean
  minimap?: boolean
  ariaLabel?: string
  labels?: FlowchartLabels
  renderNode?: (props: { node: FlowNode, index: number }) => ReactNode
  renderLabel?: (props: { node: FlowNode }) => ReactNode
  renderEdgeLabel?: (props: { edge: FlowEdge, index: number }) => ReactNode
  renderToolbar?: (props: {
    zoom: number
    zoomIn: () => void
    zoomOut: () => void
    fitView: (padding?: number) => void
    resetView: () => void
  }) => ReactNode
  empty?: ReactNode
  onNodeMove?: (payload: { id: string, x: number, y: number }) => void
  onNodeClick?: (payload: { id: string, node: FlowNode }) => void
  onEdgeClick?: (payload: { edge: FlowEdge, index: number }) => void
  onCanvasClick?: () => void
  onViewportChange?: (payload: FlowViewport) => void
}

export type FlowchartProps = TxFlowchartProps

// ============================================================================
// Pure Geometry Helpers
// ============================================================================

export interface NodeBox {
  id: string
  x: number
  y: number
  width: number
  height: number
  cardTopOffset?: number
  cardMidOffsetY?: number
}

export interface EdgeGeometry {
  d: string
  labelX: number
  labelY: number
  markerType: FlowEdgeMarker
  arrowPath?: string
  dot?: { cx: number, cy: number }
}

export interface SnapGuide {
  axis: 'x' | 'y'
  position: number
  from: number
  to: number
}

export interface MinimapProjection {
  viewBox: string
  minX: number
  minY: number
  spanX: number
  spanY: number
  viewportRect: { x: number, y: number, width: number, height: number }
}

const BEZIER_CONTROL_RATIO = 0.55
const STEP_CORNER_RADIUS = 12
const STEP_STUB = 22
const ARROW_LEN = 7
const ARROW_HALF_W = 4.2
const DRAG_CLICK_THRESHOLD = 4
const ZOOM_STEP = 0.15

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

function buildRoundedPolyline(points: readonly [number, number][], maxRadius: number): string {
  if (points.length === 0)
    return ''
  if (points.length === 1)
    return `M ${roundCoord(points[0]![0])} ${roundCoord(points[0]![1])}`

  const pts: [number, number][] = [points[0]!]
  for (let i = 1; i < points.length; i++) {
    const prev = pts[pts.length - 1]!
    const curr = points[i]!
    if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > 0.5)
      pts.push(curr)
  }

  if (pts.length === 2) {
    const [a, b] = pts as [[number, number], [number, number]]
    return `M ${roundCoord(a[0])} ${roundCoord(a[1])} L ${roundCoord(b[0])} ${roundCoord(b[1])}`
  }

  let d = `M ${roundCoord(pts[0]![0])} ${roundCoord(pts[0]![1])}`
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!
    const curr = pts[i]!
    const next = pts[i + 1]!

    const v1x = prev[0] - curr[0]
    const v1y = prev[1] - curr[1]
    const len1 = Math.hypot(v1x, v1y)

    const v2x = next[0] - curr[0]
    const v2y = next[1] - curr[1]
    const len2 = Math.hypot(v2x, v2y)

    const r = Math.min(maxRadius, len1 / 2, len2 / 2)
    if (r < 0.5) {
      d += ` L ${roundCoord(curr[0])} ${roundCoord(curr[1])}`
      continue
    }

    const startX = curr[0] + (v1x / len1) * r
    const startY = curr[1] + (v1y / len1) * r
    const endX = curr[0] + (v2x / len2) * r
    const endY = curr[1] + (v2y / len2) * r

    d += ` L ${roundCoord(startX)} ${roundCoord(startY)} Q ${roundCoord(curr[0])} ${roundCoord(curr[1])}, ${roundCoord(endX)} ${roundCoord(endY)}`
  }

  const last = pts[pts.length - 1]!
  d += ` L ${roundCoord(last[0])} ${roundCoord(last[1])}`
  return d
}

function buildArrowPath(tipX: number, tipY: number, ux: number, uy: number): string {
  const bx = tipX - ux * ARROW_LEN
  const by = tipY - uy * ARROW_LEN
  const px = -uy * ARROW_HALF_W
  const py = ux * ARROW_HALF_W
  return `M ${roundCoord(bx + px)} ${roundCoord(by + py)} L ${roundCoord(tipX)} ${roundCoord(tipY)} L ${roundCoord(bx - px)} ${roundCoord(by - py)}`
}

export function computeEdgeGeometry(
  from: NodeBox,
  to: NodeBox,
  direction: FlowDirection,
  type: FlowEdgeType,
  markerEnd: FlowEdgeMarker,
): EdgeGeometry {
  let x1: number
  let y1: number
  let x2: number
  let y2: number

  if (direction === 'horizontal') {
    const fromMidY = from.cardMidOffsetY ?? (from.height / 2)
    const toMidY = to.cardMidOffsetY ?? (to.height / 2)
    x1 = from.x + from.width / 2
    y1 = from.y + fromMidY
    x2 = to.x - to.width / 2
    y2 = to.y + toMidY
  }
  else {
    x1 = from.x
    y1 = from.y + from.height
    x2 = to.x
    y2 = to.y + (to.cardTopOffset ?? 0)
  }

  let d = ''
  let labelX = (x1 + x2) / 2
  let labelY = (y1 + y2) / 2
  let ux = direction === 'horizontal' ? 1 : 0
  let uy = direction === 'horizontal' ? 0 : 1

  if (type === 'straight') {
    d = `M ${roundCoord(x1)} ${roundCoord(y1)} L ${roundCoord(x2)} ${roundCoord(y2)}`
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.hypot(dx, dy)
    if (len > 0.01) {
      ux = dx / len
      uy = dy / len
    }
  }
  else if (type === 'smoothstep') {
    if (direction === 'horizontal') {
      if (x2 >= x1 + STEP_STUB) {
        const midX = (x1 + x2) / 2
        d = buildRoundedPolyline([[x1, y1], [midX, y1], [midX, y2], [x2, y2]], STEP_CORNER_RADIUS)
        labelX = midX
        labelY = (y1 + y2) / 2
      }
      else {
        const detourY = y1 <= y2
          ? Math.min(from.y, to.y) - STEP_STUB
          : Math.max(from.y + from.height, to.y + to.height) + STEP_STUB
        d = buildRoundedPolyline(
          [[x1, y1], [x1 + STEP_STUB, y1], [x1 + STEP_STUB, detourY], [x2 - STEP_STUB, detourY], [x2 - STEP_STUB, y2], [x2, y2]],
          STEP_CORNER_RADIUS,
        )
        labelX = (x1 + x2) / 2
        labelY = detourY
      }
    }
    else if (y2 >= y1 + STEP_STUB) {
      const midY = (y1 + y2) / 2
      d = buildRoundedPolyline([[x1, y1], [x1, midY], [x2, midY], [x2, y2]], STEP_CORNER_RADIUS)
      labelX = (x1 + x2) / 2
      labelY = midY
    }
    else {
      const detourX = x1 <= x2
        ? Math.max(from.x + from.width / 2, to.x + to.width / 2) + STEP_STUB
        : Math.min(from.x - from.width / 2, to.x - to.width / 2) - STEP_STUB
      d = buildRoundedPolyline(
        [[x1, y1], [x1, y1 + STEP_STUB], [detourX, y1 + STEP_STUB], [detourX, y2 - STEP_STUB], [x2, y2 - STEP_STUB], [x2, y2]],
        STEP_CORNER_RADIUS,
      )
      labelX = detourX
      labelY = (y1 + y2) / 2
    }
  }
  else if (direction === 'horizontal') {
    const span = x2 - x1
    const reach = span >= 0
      ? Math.max(span * BEZIER_CONTROL_RATIO, 28)
      : Math.max(Math.abs(span) * 0.45, 56)
    d = `M ${roundCoord(x1)} ${roundCoord(y1)} C ${roundCoord(x1 + reach)} ${roundCoord(y1)}, ${roundCoord(x2 - reach)} ${roundCoord(y2)}, ${roundCoord(x2)} ${roundCoord(y2)}`
    labelX = (x1 + 3 * (x1 + reach) + 3 * (x2 - reach) + x2) / 8
    labelY = (y1 + 3 * y1 + 3 * y2 + y2) / 8
  }
  else {
    const gap = y2 - y1
    const drop = gap >= 0 ? gap * BEZIER_CONTROL_RATIO : Math.max(Math.abs(gap) * 0.45, 56)
    const c1y = y1 + drop
    const c2y = y2 - drop
    d = `M ${roundCoord(x1)} ${roundCoord(y1)} C ${roundCoord(x1)} ${roundCoord(c1y)}, ${roundCoord(x2)} ${roundCoord(c2y)}, ${roundCoord(x2)} ${roundCoord(y2)}`
    labelX = (x1 + x2) / 2
    labelY = (y1 + 3 * c1y + 3 * c2y + y2) / 8
  }

  const result: EdgeGeometry = {
    d,
    labelX: roundCoord(labelX),
    labelY: roundCoord(labelY),
    markerType: markerEnd,
  }

  if (markerEnd === 'arrow') {
    result.arrowPath = buildArrowPath(x2 - ux * 1.5, y2 - uy * 1.5, ux, uy)
  }
  else if (markerEnd === 'dot') {
    result.dot = {
      cx: roundCoord(x2 - ux * 2.5),
      cy: roundCoord(y2 - uy * 2.5),
    }
  }

  return result
}

export function computeSnapGuides(active: NodeBox, peers: readonly NodeBox[], threshold = 6): SnapGuide[] {
  const guides: SnapGuide[] = []
  let bestX: SnapGuide | null = null
  let bestXDist = threshold + 1
  let bestY: SnapGuide | null = null
  let bestYDist = threshold + 1

  for (const peer of peers) {
    if (peer.id === active.id)
      continue
    const dx = Math.abs(peer.x - active.x)
    if (dx <= threshold && dx < bestXDist) {
      bestXDist = dx
      bestX = {
        axis: 'x',
        position: peer.x,
        from: Math.min(active.y, peer.y) - 16,
        to: Math.max(active.y + active.height, peer.y + peer.height) + 16,
      }
    }
    const dy = Math.abs(peer.y - active.y)
    if (dy <= threshold && dy < bestYDist) {
      bestYDist = dy
      bestY = {
        axis: 'y',
        position: peer.y,
        from: Math.min(active.x - active.width / 2, peer.x - peer.width / 2) - 16,
        to: Math.max(active.x + active.width / 2, peer.x + peer.width / 2) + 16,
      }
    }
  }

  if (bestX)
    guides.push(bestX)
  if (bestY)
    guides.push(bestY)
  return guides
}

export function computeFitViewport(
  boxes: readonly NodeBox[],
  canvasWidth: number,
  canvasHeight: number,
  minZoom: number,
  maxZoom: number,
  padding = 36,
): FlowViewport {
  if (!boxes.length || canvasWidth <= 0 || canvasHeight <= 0)
    return { x: 0, y: 0, zoom: 1 }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const box of boxes) {
    const left = box.x - box.width / 2
    const right = box.x + box.width / 2
    const top = box.y
    const bottom = box.y + Math.max(box.height, 64)
    if (left < minX)
      minX = left
    if (right > maxX)
      maxX = right
    if (top < minY)
      minY = top
    if (bottom > maxY)
      maxY = bottom
  }

  const contentW = Math.max(maxX - minX, 1)
  const contentH = Math.max(maxY - minY, 1)
  const availW = Math.max(canvasWidth - padding * 2, 40)
  const availH = Math.max(canvasHeight - padding * 2, 40)
  const rawZoom = Math.min(availW / contentW, availH / contentH, 1)
  const zoom = Math.min(maxZoom, Math.max(minZoom, roundCoord(rawZoom)))

  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  return {
    x: roundCoord(canvasWidth / 2 - cx * zoom),
    y: roundCoord(canvasHeight / 2 - cy * zoom),
    zoom,
  }
}

export function computeMinimapProjection(
  boxes: readonly NodeBox[],
  canvasWidth: number,
  canvasHeight: number,
  viewport: FlowViewport,
  margin = 48,
): MinimapProjection {
  const safeW = Math.max(canvasWidth, 320)
  const safeH = Math.max(canvasHeight, 220)
  const safeZoom = Math.max(viewport.zoom, 0.1)

  const vpLeft = -viewport.x / safeZoom
  const vpTop = -viewport.y / safeZoom
  const vpWidth = safeW / safeZoom
  const vpHeight = safeH / safeZoom

  let minX = vpLeft
  let minY = vpTop
  let maxX = vpLeft + vpWidth
  let maxY = vpTop + vpHeight

  for (const box of boxes) {
    const left = box.x - box.width / 2
    const right = box.x + box.width / 2
    const top = box.y
    const bottom = box.y + Math.max(box.height, 64)
    if (left < minX)
      minX = left
    if (right > maxX)
      maxX = right
    if (top < minY)
      minY = top
    if (bottom > maxY)
      maxY = bottom
  }

  minX -= margin
  minY -= margin
  maxX += margin
  maxY += margin

  const spanX = Math.max(maxX - minX, 1)
  const spanY = Math.max(maxY - minY, 1)

  return {
    viewBox: `${roundCoord(minX)} ${roundCoord(minY)} ${roundCoord(spanX)} ${roundCoord(spanY)}`,
    minX,
    minY,
    spanX,
    spanY,
    viewportRect: {
      x: roundCoord(vpLeft),
      y: roundCoord(vpTop),
      width: roundCoord(vpWidth),
      height: roundCoord(vpHeight),
    },
  }
}

// ============================================================================
// TxFlowchart Component
// ============================================================================

interface NodeMetrics {
  height: number
  cardTopOffset: number
  cardMidOffset: number
}

interface RenderedEdge {
  key: string
  index: number
  edge: FlowEdge
  d: string
  dashed: boolean
  animated: boolean
  pulse: boolean
  active: boolean
  tone: FlowNodeTone
  label?: string
  labelX: number
  labelY: number
  markerType: FlowEdgeMarker
  arrowPath?: string
  dot?: { cx: number, cy: number }
}

function minimapNodeTone(node: FlowNode): FlowNodeTone {
  if (node.status === 'error')
    return 'red'
  if (node.status === 'success')
    return 'green'
  if (node.status === 'warning')
    return 'orange'
  if (node.status === 'running' || node.status === 'active')
    return 'accent'
  return node.tone ?? 'neutral'
}

export const TxFlowchart = forwardRef<TxFlowchartHandle, TxFlowchartProps>((
  {
    nodes,
    edges = [],
    height = 333,
    nodeWidth = 290,
    grid = 22,
    dots = true,
    background,
    direction = 'vertical',
    edgeType = 'bezier',
    edgeMarker = 'none',
    ports = false,
    selectedId = null,
    draggable = false,
    snap = true,
    snapGuides = true,
    pannable = false,
    zoomable = false,
    minZoom = 0.45,
    maxZoom = 1.75,
    controls = false,
    minimap = false,
    ariaLabel = 'Workflow',
    labels,
    renderNode,
    renderLabel,
    renderEdgeLabel,
    renderToolbar,
    empty,
    onNodeMove,
    onNodeClick,
    onEdgeClick,
    onCanvasClick,
    onViewportChange,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const canvasElRef = useRef<HTMLDivElement | null>(null)
  const [canvasWidth, setCanvasWidth] = useState(0)
  const [canvasHeight, setCanvasHeight] = useState(height)
  const [viewport, setViewport] = useState<FlowViewport>({ x: 0, y: 0, zoom: 1 })
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport

  const [isPanning, setIsPanning] = useState(false)
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null)
  const [metrics, setMetrics] = useState<Record<string, NodeMetrics>>({})
  const [dragOffset, setDragOffset] = useState<Record<string, { dx: number, dy: number }>>({})
  const dragOffsetRef = useRef(dragOffset)
  dragOffsetRef.current = dragOffset
  const [draggingId, setDraggingId] = useState<string | null>(null)

  const suppressNextNodeClickRef = useRef(false)
  const suppressNextCanvasClickRef = useRef(false)
  const nodeObserverRef = useRef<ResizeObserver | null>(null)
  const observedElsRef = useRef<Map<string, HTMLElement>>(new Map())

  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  const resolvedBackground: FlowBackground = background ?? (dots ? 'dots' : 'none')
  const hudLabels = useMemo(() => ({
    zoomIn: labels?.zoomIn ?? 'Zoom in',
    zoomOut: labels?.zoomOut ?? 'Zoom out',
    fitView: labels?.fitView ?? 'Fit view',
    resetView: labels?.resetView ?? 'Reset zoom',
    minimap: labels?.minimap ?? 'Workflow minimap',
  }), [labels])

  const clampZoom = useCallback((value: number) => {
    const clamped = Math.min(maxZoom, Math.max(minZoom, value))
    return Math.round(clamped * 100) / 100
  }, [minZoom, maxZoom])

  const updateViewport = useCallback((next: Partial<FlowViewport>) => {
    setViewport((prev) => {
      const updated: FlowViewport = {
        x: next.x !== undefined ? Math.round(next.x * 100) / 100 : prev.x,
        y: next.y !== undefined ? Math.round(next.y * 100) / 100 : prev.y,
        zoom: next.zoom !== undefined ? clampZoom(next.zoom) : prev.zoom,
      }
      viewportRef.current = updated
      onViewportChange?.(updated)
      return updated
    })
  }, [clampZoom, onViewportChange])

  // Canvas & node ResizeObservers
  useEffect(() => {
    const el = canvasElRef.current
    if (!el)
      return
    setCanvasWidth(el.clientWidth)
    setCanvasHeight(el.clientHeight || height)
    if (typeof ResizeObserver === 'undefined')
      return

    const canvasObs = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry)
        return
      setCanvasWidth(entry.contentRect.width)
      setCanvasHeight(entry.contentRect.height || height)
    })
    canvasObs.observe(el)

    const nodeObs = new ResizeObserver((entries) => {
      setMetrics((prev) => {
        let changed = false
        const next = { ...prev }
        for (const entry of entries) {
          const target = entry.target as HTMLElement
          const key = target.dataset.flowNode
          if (!key)
            continue
          const h = entry.contentRect.height
          const card = target.querySelector<HTMLElement>('.tx-bui-flowchart__card')
          const cardTopOffset = card && card.offsetHeight > 0 ? card.offsetTop : 0
          const cardMidOffset = card && card.offsetHeight > 0 ? card.offsetTop + card.offsetHeight / 2 : h / 2
          const cur = prev[key]
          if (!cur || cur.height !== h || cur.cardTopOffset !== cardTopOffset || cur.cardMidOffset !== cardMidOffset) {
            next[key] = { height: h, cardTopOffset, cardMidOffset }
            changed = true
          }
        }
        return changed ? next : prev
      })
    })
    nodeObserverRef.current = nodeObs
    for (const nodeEl of observedElsRef.current.values())
      nodeObs.observe(nodeEl)

    return () => {
      canvasObs.disconnect()
      nodeObs.disconnect()
      nodeObserverRef.current = null
    }
  }, [height])

  const bindNodeEl = useCallback((el: HTMLDivElement | null, id: string) => {
    const prevEl = observedElsRef.current.get(id)
    if (prevEl && prevEl !== el) {
      nodeObserverRef.current?.unobserve(prevEl)
      observedElsRef.current.delete(id)
    }
    if (!el)
      return
    observedElsRef.current.set(id, el)
    nodeObserverRef.current?.observe(el)
  }, [])

  // Clean up removed nodes from metrics
  const nodeIdsKey = nodes.map(n => n.id).join('\u0000')
  useEffect(() => {
    const live = new Set(nodesRef.current.map(n => n.id))
    setMetrics((prev) => {
      let changed = false
      const next: Record<string, NodeMetrics> = {}
      for (const [id, m] of Object.entries(prev)) {
        if (live.has(id))
          next[id] = m
        else
          changed = true
      }
      return changed ? next : prev
    })
  }, [nodeIdsKey])

  const nodeWidthOf = useCallback((node: FlowNode) => node.width ?? nodeWidth, [nodeWidth])
  const nodeX = useCallback((node: FlowNode) => node.x + (dragOffset[node.id]?.dx ?? 0), [dragOffset])
  const nodeY = useCallback((node: FlowNode) => node.y + (dragOffset[node.id]?.dy ?? 0), [dragOffset])

  const nodeBoxes = useMemo<NodeBox[]>(() => {
    return nodes.map((node) => {
      const m = metrics[node.id]
      const h = m?.height ?? 0
      return {
        id: node.id,
        x: nodeX(node),
        y: nodeY(node),
        width: nodeWidthOf(node),
        height: h,
        cardTopOffset: m?.cardTopOffset ?? 0,
        cardMidOffsetY: m?.cardMidOffset ?? h / 2,
      }
    })
  }, [nodes, metrics, nodeX, nodeY, nodeWidthOf])

  const nodeBoxById = useMemo(() => {
    const map = new Map<string, NodeBox>()
    for (const box of nodeBoxes)
      map.set(box.id, box)
    return map
  }, [nodeBoxes])

  const renderedEdges = useMemo<RenderedEdge[]>(() => {
    const out: RenderedEdge[] = []
    for (let index = 0; index < edges.length; index++) {
      const edge = edges[index]!
      const from = nodeBoxById.get(edge.from)
      const to = nodeBoxById.get(edge.to)
      if (!from || !to)
        continue
      const curveType = edge.type ?? edgeType
      const marker = edge.markerEnd ?? edgeMarker
      const geom = computeEdgeGeometry(from, to, direction, curveType, marker)
      const tone: FlowNodeTone = edge.tone ?? (edge.pulse || edge.active ? 'accent' : 'neutral')
      out.push({
        key: edge.id ?? `${edge.from}\u0000${edge.to}\u0000${index}`,
        index,
        edge,
        d: geom.d,
        dashed: Boolean(edge.dashed || edge.animated),
        animated: Boolean(edge.animated),
        pulse: Boolean(edge.pulse),
        active: Boolean(edge.active),
        tone,
        label: edge.label,
        labelX: geom.labelX,
        labelY: geom.labelY,
        markerType: geom.markerType,
        arrowPath: geom.arrowPath,
        dot: geom.dot,
      })
    }
    return out
  }, [edges, nodeBoxById, edgeType, edgeMarker, direction])

  const portMetaByNode = useMemo(() => {
    const map = new Map<string, { inTone: FlowNodeTone | null, outTone: FlowNodeTone | null, inLive: boolean, outLive: boolean }>()
    for (const edge of renderedEdges) {
      const live = edge.pulse || edge.animated || edge.active
      const fromEntry = map.get(edge.edge.from) ?? { inTone: null, outTone: null, inLive: false, outLive: false }
      if (!fromEntry.outTone || live)
        fromEntry.outTone = edge.tone
      if (live)
        fromEntry.outLive = true
      map.set(edge.edge.from, fromEntry)

      const toEntry = map.get(edge.edge.to) ?? { inTone: null, outTone: null, inLive: false, outLive: false }
      if (!toEntry.inTone || live)
        toEntry.inTone = edge.tone
      if (live)
        toEntry.inLive = true
      map.set(edge.edge.to, toEntry)
    }
    return map
  }, [renderedEdges])

  const activeSnapGuides = useMemo(() => {
    if (!snapGuides || !draggingId)
      return []
    const active = nodeBoxById.get(draggingId)
    if (!active)
      return []
    return computeSnapGuides(active, nodeBoxes)
  }, [snapGuides, draggingId, nodeBoxById, nodeBoxes])

  const minimapData = useMemo(() => {
    if (!minimap)
      return null
    return computeMinimapProjection(
      nodeBoxes,
      canvasWidth || 640,
      canvasHeight || height,
      viewport,
    )
  }, [minimap, nodeBoxes, canvasWidth, canvasHeight, height, viewport])

  const isSelected = (node: FlowNode) => Boolean(node.selected || (selectedId !== null && selectedId === node.id))
  const canDrag = (node: FlowNode) => draggable && (node.draggable ?? true)
  const hasPorts = (node: FlowNode) => node.ports ?? ports
  const hasDefaultCardContent = (node: FlowNode) => Boolean(node.title || node.description || node.meta || node.badge)

  const zoomAtCenter = useCallback((delta: number) => {
    const vp = viewportRef.current
    const nextZoom = clampZoom(vp.zoom + delta)
    if (nextZoom === vp.zoom)
      return
    const w = canvasWidth || 640
    const h = canvasHeight || height
    const worldX = (w / 2 - vp.x) / vp.zoom
    const worldY = (h / 2 - vp.y) / vp.zoom
    updateViewport({
      zoom: nextZoom,
      x: w / 2 - worldX * nextZoom,
      y: h / 2 - worldY * nextZoom,
    })
  }, [clampZoom, canvasWidth, canvasHeight, height, updateViewport])

  const zoomIn = useCallback(() => zoomAtCenter(ZOOM_STEP), [zoomAtCenter])
  const zoomOut = useCallback(() => zoomAtCenter(-ZOOM_STEP), [zoomAtCenter])
  const resetView = useCallback(() => updateViewport({ x: 0, y: 0, zoom: 1 }), [updateViewport])

  const fitView = useCallback((padding = 36) => {
    const w = canvasWidth || canvasElRef.current?.clientWidth || 640
    const h = canvasHeight || height
    const next = computeFitViewport(nodeBoxes, w, h, minZoom, maxZoom, padding)
    updateViewport(next)
  }, [canvasWidth, canvasHeight, height, nodeBoxes, minZoom, maxZoom, updateViewport])

  const centerOn = useCallback((nodeId: string) => {
    const box = nodeBoxById.get(nodeId)
    if (!box)
      return
    const vp = viewportRef.current
    const w = canvasWidth || 640
    const h = canvasHeight || height
    const cy = box.y + Math.max(box.height, 64) / 2
    updateViewport({
      x: w / 2 - box.x * vp.zoom,
      y: h / 2 - cy * vp.zoom,
    })
  }, [nodeBoxById, canvasWidth, canvasHeight, height, updateViewport])

  useImperativeHandle(
    ref,
    () => ({
      fitView,
      zoomIn,
      zoomOut,
      resetView,
      centerOn,
      getViewport: () => ({ ...viewportRef.current }),
    }),
    [fitView, zoomIn, zoomOut, resetView, centerOn],
  )

  const onNodePointerDown = useCallback((event: PointerEvent<HTMLDivElement>, node: FlowNode) => {
    if (!canDrag(node) || event.button !== 0)
      return
    event.stopPropagation()

    const startX = event.clientX
    const startY = event.clientY
    const target = event.currentTarget
    target.setPointerCapture?.(event.pointerId)
    setDraggingId(node.id)
    let moved = false

    const move = (moveEvent: globalThis.PointerEvent) => {
      const rawDx = moveEvent.clientX - startX
      const rawDy = moveEvent.clientY - startY
      if (!moved && Math.hypot(rawDx, rawDy) > DRAG_CLICK_THRESHOLD)
        moved = true
      const scale = Math.max(viewportRef.current.zoom, 0.1)
      let dx = rawDx / scale
      let dy = rawDy / scale
      if (snap) {
        dx = Math.round(dx / grid) * grid
        dy = Math.round(dy / grid) * grid
      }
      setDragOffset(prev => ({ ...prev, [node.id]: { dx, dy } }))
    }

    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
      const offset = dragOffsetRef.current[node.id]
      setDraggingId(null)
      setDragOffset((prev) => {
        const next = { ...prev }
        delete next[node.id]
        return next
      })
      if (moved) {
        suppressNextNodeClickRef.current = true
        setTimeout(() => {
          suppressNextNodeClickRef.current = false
        }, 0)
      }
      if (offset) {
        const current = nodesRef.current.find(n => n.id === node.id)
        if (current)
          onNodeMove?.({ id: current.id, x: Math.round(current.x + offset.dx), y: Math.round(current.y + offset.dy) })
      }
    }

    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }, [draggable, snap, grid, onNodeMove])

  const onCanvasPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!pannable || event.button !== 0)
      return
    const target = event.target as HTMLElement | null
    if (target?.closest('.tx-bui-flowchart__node, .tx-bui-flowchart__hud, .tx-bui-flowchart__minimap, .tx-bui-flowchart__edge-label, .tx-bui-flowchart__edge-hit'))
      return

    const startX = event.clientX
    const startY = event.clientY
    const originX = viewportRef.current.x
    const originY = viewportRef.current.y
    const host = event.currentTarget
    host.setPointerCapture?.(event.pointerId)
    setIsPanning(true)
    let moved = false

    const move = (moveEvent: globalThis.PointerEvent) => {
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY
      if (!moved && Math.hypot(dx, dy) > DRAG_CLICK_THRESHOLD)
        moved = true
      updateViewport({ x: originX + dx, y: originY + dy })
    }

    const up = () => {
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', up)
      host.removeEventListener('pointercancel', up)
      setIsPanning(false)
      if (moved) {
        suppressNextCanvasClickRef.current = true
        setTimeout(() => {
          suppressNextCanvasClickRef.current = false
        }, 0)
      }
    }

    host.addEventListener('pointermove', move)
    host.addEventListener('pointerup', up)
    host.addEventListener('pointercancel', up)
  }, [pannable, updateViewport])

  const onCanvasWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (!zoomable || (!event.ctrlKey && !event.metaKey))
      return
    event.preventDefault()
    const host = canvasElRef.current
    if (!host)
      return
    const rect = host.getBoundingClientRect()
    const pointerX = event.clientX - rect.left
    const pointerY = event.clientY - rect.top
    const vp = viewportRef.current
    const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP
    const nextZoom = clampZoom(vp.zoom + delta)
    if (nextZoom === vp.zoom)
      return
    const worldX = (pointerX - vp.x) / vp.zoom
    const worldY = (pointerY - vp.y) / vp.zoom
    updateViewport({
      zoom: nextZoom,
      x: pointerX - worldX * nextZoom,
      y: pointerY - worldY * nextZoom,
    })
  }, [zoomable, clampZoom, updateViewport])

  const handleCanvasClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (suppressNextCanvasClickRef.current)
      return
    const target = event.target as HTMLElement | null
    if (target?.closest('.tx-bui-flowchart__node, .tx-bui-flowchart__hud, .tx-bui-flowchart__minimap, .tx-bui-flowchart__edge-label, .tx-bui-flowchart__edge-hit'))
      return
    onCanvasClick?.()
  }, [onCanvasClick])

  const onMinimapClick = useCallback((event: MouseEvent<SVGSVGElement>) => {
    if (!minimapData)
      return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    const ratioX = (event.clientX - rect.left) / rect.width
    const ratioY = (event.clientY - rect.top) / rect.height
    const targetX = minimapData.minX + ratioX * minimapData.spanX
    const targetY = minimapData.minY + ratioY * minimapData.spanY
    const w = canvasWidth || 640
    const h = canvasHeight || height
    const vp = viewportRef.current
    updateViewport({
      x: w / 2 - targetX * vp.zoom,
      y: h / 2 - targetY * vp.zoom,
    })
  }, [minimapData, canvasWidth, canvasHeight, height, updateViewport])

  const onMinimapKeydown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const step = 48
    const vp = viewportRef.current
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault()
        updateViewport({ x: vp.x + step })
        break
      case 'ArrowRight':
        event.preventDefault()
        updateViewport({ x: vp.x - step })
        break
      case 'ArrowUp':
        event.preventDefault()
        updateViewport({ y: vp.y + step })
        break
      case 'ArrowDown':
        event.preventDefault()
        updateViewport({ y: vp.y - step })
        break
      case 'Home':
      case '0':
        event.preventDefault()
        fitView()
        break
    }
  }, [updateViewport, fitView])

  const hasViewportTransform = viewport.x !== 0 || viewport.y !== 0 || viewport.zoom !== 1
  const scaledGrid = Math.max(6, Math.round(grid * viewport.zoom * 100) / 100)
  const canvasStyle: CSSProperties = {
    '--tx-bui-flow-grid': `${grid}px`,
    '--tx-bui-flow-grid-scaled': `${scaledGrid}px`,
    '--tx-bui-flow-bg-x': `${viewport.x}px`,
    '--tx-bui-flow-bg-y': `${viewport.y}px`,
    'height': `${height}px`,
    ...style,
  } as CSSProperties

  const stageStyle: CSSProperties | undefined = hasViewportTransform
    ? { transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})` }
    : undefined

  const zoomPercent = `${Math.round(viewport.zoom * 100)}%`

  return (
    <div
      ref={canvasElRef}
      className={cn(
        'tx-bui-flowchart',
        `tx-bui-flowchart--bg-${resolvedBackground}`,
        `tx-bui-flowchart--${direction}`,
        {
          'is-dotted': resolvedBackground === 'dots',
          'is-pannable': pannable,
          'is-panning': isPanning,
        },
        className,
      )}
      style={canvasStyle}
      role="group"
      aria-label={ariaLabel}
      onPointerDown={onCanvasPointerDown}
      onWheel={onCanvasWheel}
      onClick={handleCanvasClick}
      {...rest}
    >
      <div className="tx-bui-flowchart__stage" style={stageStyle}>
        <svg className="tx-bui-flowchart__edges" aria-hidden="true">
          {activeSnapGuides.map(guide => (
            <line
              key={`${guide.axis}:${guide.position}`}
              className="tx-bui-flowchart__guide"
              x1={guide.axis === 'x' ? guide.position : guide.from}
              y1={guide.axis === 'x' ? guide.from : guide.position}
              x2={guide.axis === 'x' ? guide.position : guide.to}
              y2={guide.axis === 'x' ? guide.to : guide.position}
            />
          ))}

          {renderedEdges.map(item => (
            <g
              key={item.key}
              className={cn(
                'tx-bui-flowchart__edge-group',
                `tx-bui-flowchart__edge-group--${item.tone}`,
                {
                  'is-active': item.active,
                  'is-hovered': hoveredEdgeKey === item.key,
                  'is-pulse': item.pulse,
                },
              )}
            >
              <path
                className={cn(
                  'tx-bui-flowchart__edge',
                  `tx-bui-flowchart__edge--${item.tone}`,
                  {
                    'is-dashed': item.dashed,
                    'is-animated': item.animated,
                    'is-active': item.active,
                    'is-pulse': item.pulse,
                  },
                )}
                d={item.d}
              />

              {item.pulse && (
                <>
                  <path
                    className={cn('tx-bui-flowchart__edge-glow', `tx-bui-flowchart__edge-glow--${item.tone}`)}
                    d={item.d}
                    pathLength={100}
                  />
                  <path
                    className={cn('tx-bui-flowchart__edge-beam', `tx-bui-flowchart__edge-beam--${item.tone}`)}
                    d={item.d}
                    pathLength={100}
                  />
                </>
              )}

              {item.markerType === 'arrow' && item.arrowPath && (
                <path
                  className={cn('tx-bui-flowchart__edge-arrow', `tx-bui-flowchart__edge-arrow--${item.tone}`)}
                  d={item.arrowPath}
                />
              )}
              {item.markerType === 'dot' && item.dot && (
                <circle
                  className={cn('tx-bui-flowchart__edge-dot', `tx-bui-flowchart__edge-dot--${item.tone}`)}
                  cx={item.dot.cx}
                  cy={item.dot.cy}
                  r={3}
                />
              )}

              <path
                className="tx-bui-flowchart__edge-hit"
                d={item.d}
                onMouseEnter={() => setHoveredEdgeKey(item.key)}
                onMouseLeave={() => setHoveredEdgeKey(null)}
                onClick={(event) => {
                  event.stopPropagation()
                  onEdgeClick?.({ edge: item.edge, index: item.index })
                }}
              />
            </g>
          ))}
        </svg>

        {renderedEdges.map(item => (item.label || renderEdgeLabel) && (
          <button
            key={`lbl-${item.key}`}
            type="button"
            className={cn(
              'tx-bui-flowchart__edge-label',
              `tx-bui-flowchart__edge-label--${item.tone}`,
              { 'is-active': item.active || item.pulse || hoveredEdgeKey === item.key },
            )}
            style={{ left: `${item.labelX}px`, top: `${item.labelY}px` }}
            onMouseEnter={() => setHoveredEdgeKey(item.key)}
            onMouseLeave={() => setHoveredEdgeKey(null)}
            onClick={(event) => {
              event.stopPropagation()
              onEdgeClick?.({ edge: item.edge, index: item.index })
            }}
          >
            {renderEdgeLabel ? renderEdgeLabel({ edge: item.edge, index: item.index }) : item.label}
          </button>
        ))}

        {nodes.map((node, index) => {
          const selected = isSelected(node)
          const portMeta = portMetaByNode.get(node.id)
          return (
            <div
              key={node.id}
              ref={el => bindNodeEl(el, node.id)}
              data-flow-node={node.id}
              className={cn(
                'tx-bui-flowchart__node',
                node.status && node.status !== 'idle' ? `is-status-${node.status}` : undefined,
                {
                  'is-draggable': canDrag(node),
                  'is-dragging': draggingId === node.id,
                  'is-selected': selected,
                },
              )}
              style={{
                left: `${nodeX(node)}px`,
                top: `${nodeY(node)}px`,
                width: `${nodeWidthOf(node)}px`,
              }}
              tabIndex={0}
              aria-selected={selected ? 'true' : undefined}
              onPointerDown={event => onNodePointerDown(event, node)}
              onClick={() => {
                if (!suppressNextNodeClickRef.current)
                  onNodeClick?.({ id: node.id, node })
              }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget)
                  return
                if (event.key !== 'Enter' && event.key !== ' ')
                  return
                event.preventDefault()
                onNodeClick?.({ id: node.id, node })
              }}
            >
              {renderLabel
                ? renderLabel({ node })
                : node.label && (
                  <span className={cn('tx-bui-flowchart__chip', `tx-bui-flowchart__chip--${node.tone ?? 'neutral'}`)}>
                    {node.label}
                  </span>
                )}

              <div className="tx-bui-flowchart__card">
                {hasPorts(node) && portMeta?.inTone && (
                  <span
                    className={cn(
                      'tx-bui-flowchart__port tx-bui-flowchart__port--in',
                      `tx-bui-flowchart__port--${portMeta.inTone}`,
                      { 'is-live': portMeta.inLive },
                    )}
                    aria-hidden="true"
                  />
                )}
                {hasPorts(node) && portMeta?.outTone && (
                  <span
                    className={cn(
                      'tx-bui-flowchart__port tx-bui-flowchart__port--out',
                      `tx-bui-flowchart__port--${portMeta.outTone}`,
                      { 'is-live': portMeta.outLive },
                    )}
                    aria-hidden="true"
                  />
                )}

                {renderNode
                  ? renderNode({ node, index })
                  : hasDefaultCardContent(node) && (
                    <div className="tx-bui-flowchart__body">
                      <div className="tx-bui-flowchart__head">
                        {node.status && node.status !== 'idle' && (
                          <span className={cn('tx-bui-flowchart__status-dot', `is-${node.status}`)} aria-hidden="true" />
                        )}
                        {node.title && <strong className="tx-bui-flowchart__title">{node.title}</strong>}
                        {node.badge && (
                          <span className={cn('tx-bui-flowchart__badge', `tx-bui-flowchart__badge--${node.tone ?? 'neutral'}`)}>
                            {node.badge}
                          </span>
                        )}
                      </div>
                      {node.description && <small className="tx-bui-flowchart__desc">{node.description}</small>}
                      {node.meta && <span className="tx-bui-flowchart__meta">{node.meta}</span>}
                    </div>
                  )}
              </div>
            </div>
          )
        })}
      </div>

      {nodes.length === 0 && empty && <div className="tx-bui-flowchart__empty">{empty}</div>}

      {minimap && minimapData && (
        <div
          className="tx-bui-flowchart__minimap"
          role="region"
          tabIndex={0}
          aria-label={hudLabels.minimap}
          onKeyDown={onMinimapKeydown}
        >
          <svg
            className="tx-bui-flowchart__minimap-svg"
            viewBox={minimapData.viewBox}
            preserveAspectRatio="xMidYMid meet"
            onClick={(event) => {
              event.stopPropagation()
              onMinimapClick(event)
            }}
          >
            {renderedEdges.map(item => (
              <path
                key={`mm-e-${item.key}`}
                className={cn('tx-bui-flowchart__minimap-edge', `tx-bui-flowchart__minimap-edge--${item.tone}`)}
                d={item.d}
              />
            ))}
            {nodes.map(node => (
              <rect
                key={`mm-n-${node.id}`}
                className={cn(
                  'tx-bui-flowchart__minimap-node',
                  `tx-bui-flowchart__minimap-node--${minimapNodeTone(node)}`,
                  { 'is-selected': isSelected(node) },
                )}
                x={nodeX(node) - nodeWidthOf(node) / 2}
                y={nodeY(node)}
                width={nodeWidthOf(node)}
                height={Math.max(metrics[node.id]?.height ?? 68, 44)}
                rx={14}
              />
            ))}
            <rect
              className="tx-bui-flowchart__minimap-viewport"
              x={minimapData.viewportRect.x}
              y={minimapData.viewportRect.y}
              width={minimapData.viewportRect.width}
              height={minimapData.viewportRect.height}
              rx={8}
            />
          </svg>
        </div>
      )}

      {(controls || renderToolbar) && (
        <div className="tx-bui-flowchart__hud">
          {renderToolbar
            ? renderToolbar({ zoom: viewport.zoom, zoomIn, zoomOut, fitView, resetView })
            : (
                <>
                  <button
                    type="button"
                    className="tx-bui-flowchart__hud-btn"
                    aria-label={hudLabels.zoomOut}
                    disabled={viewport.zoom <= minZoom}
                    onClick={(event) => {
                      event.stopPropagation()
                      zoomOut()
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                      <path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="tx-bui-flowchart__hud-btn tx-bui-flowchart__hud-readout"
                    aria-label={hudLabels.resetView}
                    onClick={(event) => {
                      event.stopPropagation()
                      resetView()
                    }}
                  >
                    {zoomPercent}
                  </button>
                  <button
                    type="button"
                    className="tx-bui-flowchart__hud-btn"
                    aria-label={hudLabels.zoomIn}
                    disabled={viewport.zoom >= maxZoom}
                    onClick={(event) => {
                      event.stopPropagation()
                      zoomIn()
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                      <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                  <span className="tx-bui-flowchart__hud-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="tx-bui-flowchart__hud-btn"
                    aria-label={hudLabels.fitView}
                    onClick={(event) => {
                      event.stopPropagation()
                      fitView()
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                      <path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    </svg>
                  </button>
                </>
              )}
        </div>
      )}
    </div>
  )
})

TxFlowchart.displayName = 'TxFlowchart'
