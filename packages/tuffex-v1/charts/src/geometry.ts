import type { TxTone } from '@talex-touch/tuffex-v1-machines'

export interface TxV1SparkPoint {
  readonly x: number
  readonly y: number
  readonly value: number
  readonly index: number
}

export interface TxV1SparkGeometry {
  readonly points: readonly TxV1SparkPoint[]
  readonly linePath: string
  readonly areaPath: string
  readonly min: number
  readonly max: number
  readonly delta: number
}

export interface SparkGeometryOptions {
  readonly width: number
  readonly height: number
  readonly padding?: number
  readonly min?: number
  readonly max?: number
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

export function computeSparkGeometry(
  rawValues: readonly number[],
  options: SparkGeometryOptions,
): TxV1SparkGeometry {
  const values = rawValues.filter(v => Number.isFinite(v))
  const width = Math.max(16, Number.isFinite(options.width) ? options.width : 160)
  const height = Math.max(16, Number.isFinite(options.height) ? options.height : 44)
  const padding = Math.max(2, Math.min(options.padding ?? 4, Math.min(width, height) / 3))

  if (values.length === 0) {
    return {
      points: [],
      linePath: '',
      areaPath: '',
      min: 0,
      max: 0,
      delta: 0,
    }
  }

  let computedMin = values[0]!
  let computedMax = values[0]!
  for (let i = 1; i < values.length; i++) {
    const v = values[i]!
    if (v < computedMin)
      computedMin = v
    if (v > computedMax)
      computedMax = v
  }
  const min = options.min !== undefined && Number.isFinite(options.min) ? options.min : computedMin
  const max = options.max !== undefined && Number.isFinite(options.max) ? options.max : computedMax
  const span = max - min
  const plotW = Math.max(1, width - padding * 2)
  const plotH = Math.max(1, height - padding * 2)
  const baselineY = roundCoord(height - padding)

  const points: TxV1SparkPoint[] = values.map((value, index) => {
    const ratioX = values.length === 1 ? 0.5 : index / (values.length - 1)
    const ratioY = span === 0 ? 0.5 : (value - min) / span
    const clampedY = Math.max(0, Math.min(1, ratioY))
    return {
      x: roundCoord(padding + ratioX * plotW),
      y: roundCoord(padding + (1 - clampedY) * plotH),
      value,
      index,
    }
  })

  const first = points[0]!
  const last = points[points.length - 1]!
  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`)
    .join(' ')
  const areaPath = points.length >= 2
    ? `${linePath} L${last.x} ${baselineY} L${first.x} ${baselineY} Z`
    : ''

  return {
    points,
    linePath,
    areaPath,
    min,
    max,
    delta: values[values.length - 1]! - values[0]!,
  }
}

export interface TxV1BarDatum {
  readonly id?: string
  readonly label: string
  readonly value: number
  readonly tone?: TxTone
}

export interface TxV1BarRect {
  readonly id: string
  readonly label: string
  readonly value: number
  readonly tone: TxTone
  readonly index: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly labelX: number
  readonly labelY: number
  readonly valueY: number
}

export interface TxV1BarGeometry {
  readonly bars: readonly TxV1BarRect[]
  readonly gridLines: readonly number[]
  readonly baselineY: number
  readonly max: number
}

export interface BarGeometryOptions {
  readonly width: number
  readonly height: number
  readonly gap?: number
  readonly defaultTone?: TxTone
  readonly gridSteps?: number
}

export function computeBarGeometry(
  data: readonly TxV1BarDatum[],
  options: BarGeometryOptions,
): TxV1BarGeometry {
  const width = Math.max(60, Number.isFinite(options.width) ? options.width : 360)
  const height = Math.max(60, Number.isFinite(options.height) ? options.height : 180)
  const topPad = 22
  const bottomPad = 26
  const sidePad = 12
  const plotW = Math.max(1, width - sidePad * 2)
  const plotH = Math.max(1, height - topPad - bottomPad)
  const baselineY = roundCoord(topPad + plotH)
  const gridSteps = Math.max(2, options.gridSteps ?? 4)
  const gridLines = Array.from({ length: gridSteps }, (_, idx) =>
    roundCoord(topPad + (plotH * idx) / (gridSteps - 1)))

  if (data.length === 0) {
    return {
      bars: [],
      gridLines,
      baselineY,
      max: 0,
    }
  }

  let maxVal = 0
  for (let i = 0; i < data.length; i++) {
    const value = data[i]!.value
    if (Number.isFinite(value) && value > maxVal) {
      maxVal = value
    }
  }
  const safeMax = maxVal > 0 ? maxVal : 1
  const count = data.length
  const requestedGap = Math.max(0, Number.isFinite(options.gap) ? (options.gap as number) : 10)
  const maxTotalGap = count > 1 ? Math.max(0, plotW - count) : 0
  const gap = count > 1
    ? Math.min(requestedGap, plotW / Math.max(2, count * 2), maxTotalGap / (count - 1))
    : 0
  const totalGap = gap * Math.max(0, count - 1)
  const rawBarW = Math.max(0, (plotW - totalGap) / count)
  const plotLeft = sidePad
  const plotRight = roundCoord(sidePad + plotW)
  const plotLeftCenti = Math.round(plotLeft * 100)
  const plotRightCenti = Math.round(plotRight * 100)
  const fallbackTone = options.defaultTone ?? 'primary'

  const bars: TxV1BarRect[] = data.map((datum, index) => {
    const safeVal = Number.isFinite(datum.value) ? Math.max(0, datum.value) : 0
    const barH = safeVal === 0 ? 0 : Math.max(2, (safeVal / safeMax) * plotH)
    const rawLeft = plotLeft + index * (rawBarW + gap)
    const rawRight = index === count - 1
      ? plotRight
      : Math.min(plotRight, rawLeft + rawBarW)
    const leftCenti = Math.min(plotRightCenti, Math.max(plotLeftCenti, Math.round(rawLeft * 100)))
    const rightCenti = Math.min(plotRightCenti, Math.max(leftCenti, Math.round(rawRight * 100)))
    let widthCenti = rightCenti - leftCenti
    const x = leftCenti / 100
    let barWidth = widthCenti / 100
    if (x + barWidth > plotRight && widthCenti > 0) {
      widthCenti -= 1
      barWidth = widthCenti / 100
    }
    const y = roundCoord(baselineY - barH)
    return {
      id: datum.id ?? `${datum.label}-${index}`,
      label: datum.label,
      value: safeVal,
      tone: datum.tone ?? fallbackTone,
      index,
      x,
      y,
      width: barWidth,
      height: roundCoord(barH),
      labelX: roundCoord(x + barWidth / 2),
      labelY: roundCoord(height - 8),
      valueY: roundCoord(Math.max(12, y - 6)),
    }
  })

  return {
    bars,
    gridLines,
    baselineY,
    max: maxVal,
  }
}
