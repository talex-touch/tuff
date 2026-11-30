import type {
  MetricCardAxisTick,
  MetricCardChart,
  MetricCardChartCurve,
  MetricCardChartType,
  MetricCardPoint,
} from './types'

export interface PlotBox {
  viewWidth: number
  viewHeight: number
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

export interface ProjectedPoint {
  index: number
  x: number
  y: number
  value: number
  label?: string
  displayValue?: string
}

export interface ProjectedBar {
  index: number
  x: number
  y: number
  width: number
  height: number
  centerX: number
  value: number
  active: boolean
  path: string
}

export interface ProjectedBand {
  y: number
  height: number
  label?: string
  labelY: number
  tone: 'accent' | 'muted'
}

export interface ProjectedReferenceLine {
  y: number
  dashed: boolean
  label?: string
  labelX: number
  labelAnchor: 'start' | 'end'
  axisLabel?: string
}

export interface ProjectedWindow {
  x: number
  width: number
  label?: string
  labelX: number
  labelY: number
  tone: 'accent' | 'muted'
}

export interface ProjectedCallout {
  index: number
  x: number
  y: number
  label?: string
  labelX: number
  labelY: number
  labelAnchor: 'start' | 'middle' | 'end'
  marker: 'ring' | 'dot' | 'none'
}

export interface ProjectedEvent {
  x: number
  y: number
  shape: 'triangle' | 'dot'
  points: string
  label?: string
}

export interface ProjectedAxisTick {
  position: number
  label: string
  emphasis: boolean
  isReference?: boolean
}

export interface MetricCardChartGeometry {
  box: PlotBox
  domain: [number, number]
  points: ProjectedPoint[]
  secondaryPath: string
  pastPath: string
  pastAreaPath: string
  forecastPath: string
  nowPoint: ProjectedPoint | null
  bars: ProjectedBar[]
  band: ProjectedBand | null
  referenceLines: ProjectedReferenceLine[]
  windows: ProjectedWindow[]
  callouts: ProjectedCallout[]
  events: ProjectedEvent[]
  yTicks: ProjectedAxisTick[]
  xTicks: ProjectedAxisTick[]
}

const VIEW_WIDTH = 248
const VIEW_HEIGHT = 104

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value))
    return ''
  const abs = Math.abs(value)
  if (abs >= 1000)
    return `${round(value / 1000)}k`
  if (Number.isInteger(value))
    return String(value)
  if (abs < 1 && abs > 0)
    return value.toFixed(2).replace(/^0/, '')
  return String(round(value))
}

export function resolvePlotBox(chart: MetricCardChart): PlotBox {
  const hideYAxis = Array.isArray(chart.yTicks) && chart.yTicks.length === 0
    && !(chart.referenceLines?.some(line => Boolean(line.axisLabel)))
  const hideXAxis = Array.isArray(chart.xTicks) && chart.xTicks.length === 0
    && !(chart.events && chart.events.length > 0)
  const left = 4
  const right = hideYAxis ? VIEW_WIDTH - 6 : 210
  const top = 16
  const bottom = hideXAxis ? VIEW_HEIGHT - 8 : 84
  return {
    viewWidth: VIEW_WIDTH,
    viewHeight: VIEW_HEIGHT,
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
  }
}

export function resolveDomain(chart: MetricCardChart): [number, number] {
  if (
    chart.domain
    && Number.isFinite(chart.domain[0])
    && Number.isFinite(chart.domain[1])
    && chart.domain[1] > chart.domain[0]
  ) {
    return [chart.domain[0], chart.domain[1]]
  }

  const values: number[] = []
  for (const point of chart.series) {
    if (Number.isFinite(point.value))
      values.push(point.value)
  }
  if (chart.secondarySeries) {
    for (const point of chart.secondarySeries) {
      if (Number.isFinite(point.value))
        values.push(point.value)
    }
  }
  if (chart.band) {
    if (Number.isFinite(chart.band.min))
      values.push(chart.band.min)
    if (Number.isFinite(chart.band.max))
      values.push(chart.band.max)
  }
  if (chart.referenceLines) {
    for (const line of chart.referenceLines) {
      if (Number.isFinite(line.value))
        values.push(line.value)
    }
  }
  if (chart.yTicks) {
    for (const tick of chart.yTicks) {
      if (Number.isFinite(tick.value))
        values.push(tick.value)
    }
  }

  if (values.length === 0)
    return [0, 100]

  let min = Math.min(...values)
  const max = Math.max(...values)

  if (chart.type === 'bar' && min > 0 && !chart.yTicks?.length)
    min = 0

  if (max === min) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.2 : 1
    return [min - pad, max + pad]
  }

  return [min, max]
}

export function projectX(index: number, count: number, type: MetricCardChartType, box: PlotBox): number {
  if (count <= 0)
    return box.left
  if (type === 'bar') {
    const slot = box.width / count
    return round(box.left + (index + 0.5) * slot)
  }
  if (count === 1)
    return round(box.left + box.width / 2)
  return round(box.left + (index / (count - 1)) * box.width)
}

export function projectY(value: number, domain: [number, number], box: PlotBox): number {
  const [min, max] = domain
  const span = max - min || 1
  const ratio = clamp((value - min) / span, 0, 1)
  return round(box.bottom - ratio * box.height)
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline path.
 * Never overshoots local extrema, keeping peaks and zero-baselines faithful.
 */
export function buildSmoothPath(points: ReadonlyArray<{ x: number, y: number }>): string {
  const n = points.length
  if (n === 0)
    return ''
  if (n === 1)
    return `M ${points[0]!.x} ${points[0]!.y}`
  if (n === 2)
    return `M ${points[0]!.x} ${points[0]!.y} L ${points[1]!.x} ${points[1]!.y}`

  const dx: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i += 1) {
    const h = points[i + 1]!.x - points[i]!.x || 1
    dx.push(h)
    slopes.push((points[i + 1]!.y - points[i]!.y) / h)
  }

  const tangents = new Array<number>(n).fill(0)
  tangents[0] = slopes[0]!
  tangents[n - 1] = slopes[n - 2]!

  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slopes[i - 1]!
    const s1 = slopes[i]!
    if (s0 * s1 <= 0) {
      tangents[i] = 0
    }
    else {
      const w1 = 2 * dx[i]! + dx[i - 1]!
      const w2 = dx[i]! + 2 * dx[i - 1]!
      tangents[i] = (w1 + w2) / (w1 / s0 + w2 / s1)
    }
  }

  let d = `M ${points[0]!.x} ${points[0]!.y}`
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!
    const p1 = points[i + 1]!
    const step = dx[i]! / 3
    const cp1x = round(p0.x + step)
    const cp1y = round(p0.y + tangents[i]! * step)
    const cp2x = round(p1.x - step)
    const cp2y = round(p1.y - tangents[i + 1]! * step)
    d += ` C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${p1.x} ${p1.y}`
  }
  return d
}

export function buildLinearPath(points: ReadonlyArray<{ x: number, y: number }>): string {
  if (points.length === 0)
    return ''
  return points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
}

/**
 * Step-after staircase path (`H nextX V nextY`), matching hourly tariff & schedule charts.
 */
export function buildStepPath(points: ReadonlyArray<{ x: number, y: number }>): string {
  if (points.length === 0)
    return ''
  let d = `M ${points[0]!.x} ${points[0]!.y}`
  for (let i = 1; i < points.length; i += 1) {
    const next = points[i]!
    d += ` H ${next.x} V ${next.y}`
  }
  return d
}

export function buildSeriesPath(
  points: ReadonlyArray<{ x: number, y: number }>,
  type: MetricCardChartType,
  curve: MetricCardChartCurve,
): string {
  if (points.length < 2)
    return ''
  if (type === 'step')
    return buildStepPath(points)
  return curve === 'linear' ? buildLinearPath(points) : buildSmoothPath(points)
}

export function closeAreaPath(
  strokePath: string,
  points: ReadonlyArray<{ x: number, y: number }>,
  baselineY: number,
): string {
  if (!strokePath || points.length < 2)
    return ''
  const first = points[0]!
  const last = points[points.length - 1]!
  return `${strokePath} L ${last.x} ${baselineY} L ${first.x} ${baselineY} Z`
}

function resolveDefaultYTicks(domain: [number, number]): MetricCardAxisTick[] {
  const [min, max] = domain
  return [
    { value: max, label: formatCompactNumber(max) },
    { value: min, label: formatCompactNumber(min) },
  ]
}

function resolveDefaultXTicks(series: MetricCardPoint[]): MetricCardAxisTick[] {
  const labeled: MetricCardAxisTick[] = []
  series.forEach((point, index) => {
    if (point.label)
      labeled.push({ value: index, label: point.label })
  })
  if (labeled.length <= 7)
    return labeled
  const step = Math.ceil((labeled.length - 1) / 3)
  const picked: MetricCardAxisTick[] = []
  for (let i = 0; i < labeled.length; i += step)
    picked.push(labeled[i]!)
  const last = labeled[labeled.length - 1]!
  if (picked[picked.length - 1]?.value !== last.value)
    picked.push(last)
  return picked
}

export function buildRoundedTopBarPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius = 2.5,
): string {
  const r = round(Math.min(radius, width / 2, height))
  const right = round(x + width)
  const bottom = round(y + height)
  return `M ${x} ${bottom} V ${round(y + r)} Q ${x} ${y} ${round(x + r)} ${y} H ${round(right - r)} Q ${right} ${y} ${right} ${round(y + r)} V ${bottom} Z`
}

export function buildChartGeometry(chart: MetricCardChart): MetricCardChartGeometry {
  const box = resolvePlotBox(chart)
  const domain = resolveDomain(chart)
  const curve: MetricCardChartCurve = chart.curve ?? 'smooth'
  const count = chart.series.length

  const points: ProjectedPoint[] = chart.series.map((point, index) => ({
    index,
    x: projectX(index, count, chart.type, box),
    y: projectY(point.value, domain, box),
    value: point.value,
    label: point.label,
    displayValue: point.displayValue,
  }))

  // Secondary background series (e.g. tariff curve behind EV charge plan)
  let secondaryPath = ''
  if (chart.secondarySeries && chart.secondarySeries.length >= 2) {
    const secCount = chart.secondarySeries.length
    const secPoints = chart.secondarySeries.map((point, index) => ({
      x: projectX(index, secCount, 'line', box),
      y: projectY(point.value, domain, box),
    }))
    secondaryPath = (chart.secondaryType ?? 'step') === 'step'
      ? buildStepPath(secPoints)
      : buildLinearPath(secPoints)
  }

  // Primary paths / bars
  let pastPath = ''
  let pastAreaPath = ''
  let forecastPath = ''
  let nowPoint: ProjectedPoint | null = null
  const bars: ProjectedBar[] = []

  if (chart.type === 'bar') {
    const slot = count > 0 ? box.width / count : box.width
    const barWidth = round(clamp(slot * 0.44, 6, 16))
    const activeIdx = chart.activeBarIndex != null
      ? clamp(Math.round(chart.activeBarIndex), 0, Math.max(0, count - 1))
      : Math.max(0, count - 1)
    for (const point of points) {
      const height = Math.max(2, round(box.bottom - point.y))
      const barX = round(point.x - barWidth / 2)
      const barY = round(box.bottom - height)
      bars.push({
        index: point.index,
        x: barX,
        y: barY,
        width: barWidth,
        height,
        centerX: point.x,
        value: point.value,
        active: point.index === activeIdx,
        path: buildRoundedTopBarPath(barX, barY, barWidth, height, 2.5),
      })
    }
  }
  else if (points.length > 0) {
    const hasNow = typeof chart.nowIndex === 'number' && Number.isFinite(chart.nowIndex)
    const clampedNow = hasNow ? clamp(Math.round(chart.nowIndex!), 0, points.length - 1) : points.length - 1
    nowPoint = hasNow ? (points[clampedNow] ?? null) : null

    const pastSlice = points.slice(0, clampedNow + 1)
    const forecastSlice = hasNow && clampedNow < points.length - 1
      ? points.slice(clampedNow)
      : []

    pastPath = buildSeriesPath(pastSlice, chart.type, curve)
    const shouldFill = chart.fill ?? (chart.type === 'area' || chart.type === 'step')
    if (shouldFill && pastPath)
      pastAreaPath = closeAreaPath(pastPath, pastSlice, box.bottom)
    if (forecastSlice.length >= 2)
      forecastPath = buildSeriesPath(forecastSlice, chart.type, curve)
  }

  // Horizontal target band
  let band: ProjectedBand | null = null
  if (chart.band) {
    const yTop = projectY(Math.max(chart.band.min, chart.band.max), domain, box)
    const yBottom = projectY(Math.min(chart.band.min, chart.band.max), domain, box)
    const height = Math.max(2, round(yBottom - yTop))
    band = {
      y: yTop,
      height,
      label: chart.band.label,
      labelY: round(yBottom - 4),
      tone: chart.band.tone ?? 'accent',
    }
  }

  // Horizontal reference lines
  const referenceLines: ProjectedReferenceLine[] = (chart.referenceLines ?? []).map((line) => {
    const y = projectY(line.value, domain, box)
    const alignRight = line.labelAlign === 'right'
    return {
      y,
      dashed: line.dashed ?? true,
      label: line.label,
      labelX: alignRight ? box.right - 3 : box.left + 3,
      labelAnchor: alignRight ? 'end' : 'start',
      axisLabel: line.axisLabel,
    }
  })

  // Vertical time windows
  const windows: ProjectedWindow[] = (chart.windows ?? []).map((win) => {
    const x1 = projectX(clamp(win.start, 0, Math.max(0, count - 1)), count, chart.type, box)
    const x2 = projectX(clamp(win.end, 0, Math.max(0, count - 1)), count, chart.type, box)
    const leftX = Math.min(x1, x2)
    const width = Math.max(4, round(Math.abs(x2 - x1)))
    const topLabel = win.labelPosition === 'top'
    return {
      x: leftX,
      width,
      label: win.label,
      labelX: round(leftX + width / 2),
      labelY: topLabel ? box.top + 11 : box.bottom - 5,
      tone: win.tone ?? 'accent',
    }
  })

  // Point callouts (clamped inside viewBox so text never clips)
  const callouts: ProjectedCallout[] = []
  for (const item of chart.callouts ?? []) {
    const point = points[clamp(Math.round(item.index), 0, Math.max(0, points.length - 1))]
    if (!point)
      continue
    const placement = item.placement ?? 'top'
    let labelX = point.x
    let labelY = point.y - 7
    let labelAnchor: 'start' | 'middle' | 'end' = 'middle'

    if (placement === 'bottom') {
      labelY = Math.min(box.bottom - 1.5, point.y + 11.5)
    }
    else if (placement === 'right') {
      labelX = Math.min(box.right - 2, point.x + 7)
      labelY = point.y + 3
      labelAnchor = 'start'
    }
    else {
      labelY = Math.max(10, point.y - 7)
    }

    if (labelAnchor === 'middle')
      labelX = clamp(labelX, box.left + 12, box.right - 12)

    callouts.push({
      index: point.index,
      x: point.x,
      y: point.y,
      label: item.label,
      labelX: round(labelX),
      labelY: round(labelY),
      labelAnchor,
      marker: item.marker ?? 'ring',
    })
  }

  // Baseline event markers (▲ / ●)
  const events: ProjectedEvent[] = (chart.events ?? []).map((evt) => {
    const x = projectX(clamp(evt.index, 0, Math.max(0, count - 1)), count, chart.type, box)
    const y = box.bottom - 1
    const size = 3.2
    const pts = `${round(x)},${round(y - size * 1.45)} ${round(x - size)},${round(y)} ${round(x + size)},${round(y)}`
    return {
      x,
      y,
      shape: evt.shape ?? 'triangle',
      points: pts,
      label: evt.label,
    }
  })

  // Y ticks (+ optional reference axis labels)
  const rawYTicks = chart.yTicks !== undefined ? chart.yTicks : resolveDefaultYTicks(domain)
  const yTicks: ProjectedAxisTick[] = rawYTicks.map(tick => ({
    position: projectY(tick.value, domain, box),
    label: tick.label,
    emphasis: Boolean(tick.emphasis),
  }))
  for (const refLine of referenceLines) {
    if (refLine.axisLabel) {
      yTicks.push({
        position: refLine.y,
        label: refLine.axisLabel,
        emphasis: false,
        isReference: true,
      })
    }
  }

  // X ticks
  const rawXTicks = chart.xTicks !== undefined ? chart.xTicks : resolveDefaultXTicks(chart.series)
  const xTicks: ProjectedAxisTick[] = rawXTicks.map(tick => ({
    position: projectX(clamp(tick.value, 0, Math.max(0, count - 1)), count, chart.type, box),
    label: tick.label,
    emphasis: Boolean(tick.emphasis),
  }))

  return {
    box,
    domain,
    points,
    secondaryPath,
    pastPath,
    pastAreaPath,
    forecastPath,
    nowPoint,
    bars,
    band,
    referenceLines,
    windows,
    callouts,
    events,
    yTicks,
    xTicks,
  }
}

export function nearestPointIndex(svgX: number, points: ReadonlyArray<ProjectedPoint>): number | null {
  if (points.length === 0)
    return null
  let bestIndex = 0
  let bestDistance = Math.abs(svgX - points[0]!.x)
  for (let i = 1; i < points.length; i += 1) {
    const distance = Math.abs(svgX - points[i]!.x)
    if (distance < bestDistance) {
      bestDistance = distance
      bestIndex = i
    }
  }
  return bestIndex
}
