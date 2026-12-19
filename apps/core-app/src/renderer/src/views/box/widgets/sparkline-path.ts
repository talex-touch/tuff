export interface SparklineGeometry {
  linePoints: string
  areaPoints: string
  hasData: boolean
}

export interface SparklinePathOptions {
  width?: number
  height?: number
  paddingY?: number
  min?: number
  max?: number
}

const DEFAULT_WIDTH = 100
const DEFAULT_HEIGHT = 28
const DEFAULT_PADDING_Y = 2

/**
 * Computes normalized SVG `<polyline>` and filled `<polygon>` points for a numeric sparkline
 * series. Resilient to empty, single-point, constant, or non-finite values.
 */
export function buildSparklineGeometry(
  samples: readonly number[],
  options: SparklinePathOptions = {}
): SparklineGeometry {
  const width =
    typeof options.width === 'number' && options.width > 0 ? options.width : DEFAULT_WIDTH
  const height =
    typeof options.height === 'number' && options.height > 0 ? options.height : DEFAULT_HEIGHT
  const paddingY =
    typeof options.paddingY === 'number' && options.paddingY >= 0
      ? Math.min(options.paddingY, height / 3)
      : DEFAULT_PADDING_Y

  const clean = samples.filter((value) => typeof value === 'number' && Number.isFinite(value))
  if (clean.length === 0) {
    return { linePoints: '', areaPoints: '', hasData: false }
  }

  let min =
    typeof options.min === 'number' && Number.isFinite(options.min)
      ? options.min
      : Math.min(...clean)
  let max =
    typeof options.max === 'number' && Number.isFinite(options.max)
      ? options.max
      : Math.max(...clean)

  if (max < min) {
    const swap = min
    min = max
    max = swap
  }

  const range = max - min
  const usableHeight = Math.max(1, height - paddingY * 2)
  const bottomY = height - paddingY

  const coords: Array<{ x: number; y: number }> = []
  if (clean.length === 1) {
    const ratio = range > 0 ? (clean[0]! - min) / range : 0.5
    const y = bottomY - Math.max(0, Math.min(1, ratio)) * usableHeight
    coords.push({ x: 0, y }, { x: width, y })
  } else {
    const stepX = width / (clean.length - 1)
    for (let i = 0; i < clean.length; i += 1) {
      const value = clean[i]!
      const ratio = range > 0 ? (value - min) / range : 0.5
      const clampedRatio = Math.max(0, Math.min(1, ratio))
      coords.push({
        x: i * stepX,
        y: bottomY - clampedRatio * usableHeight
      })
    }
  }

  const linePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')
  const areaPoints = `0,${height.toFixed(1)} ${linePoints} ${width.toFixed(1)},${height.toFixed(1)}`

  return {
    linePoints,
    areaPoints,
    hasData: true
  }
}

export interface RingGaugeGeometry {
  radius: number
  circumference: number
  dashOffset: number
  clampedPercent: number | null
}

/**
 * Computes SVG stroke-dasharray geometry for a circular gauge.
 * Preserves `null` when no limit is configured (never fabricates a percentage).
 */
export function buildRingGaugeGeometry(
  percent: number | null | undefined,
  radius = 14
): RingGaugeGeometry {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 14
  const circumference = 2 * Math.PI * safeRadius
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    return {
      radius: safeRadius,
      circumference,
      dashOffset: circumference,
      clampedPercent: null
    }
  }
  const clamped = Math.max(0, Math.min(100, percent))
  return {
    radius: safeRadius,
    circumference,
    dashOffset: circumference * (1 - clamped / 100),
    clampedPercent: clamped
  }
}
