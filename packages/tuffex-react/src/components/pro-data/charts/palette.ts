// Adapted from Cloudflare kumo (https://github.com/cloudflare/kumo), © Cloudflare, Inc., MIT.

const CATEGORICAL_LIGHT = ['#4290F0', '#F5B647', '#E8649D', '#8D58EE', '#50C3B6', '#D37536'] as const
const CATEGORICAL_DARK = ['#4290F0', '#EEB720', '#E8649D', '#8D58EE', '#50C3B6', '#D37536'] as const

export const CHART_LIGHT_COLORS: readonly string[] = CATEGORICAL_LIGHT
export const CHART_DARK_COLORS: readonly string[] = CATEGORICAL_DARK

export type ChartSemanticColorName
  = | 'Attention'
    | 'Warning'
    | 'Success'
    | 'Neutral'
    | 'Disabled'
    | 'Skeleton'

const SEMANTIC_LIGHT: Record<ChartSemanticColorName, string> = {
  Attention: '#FC574A',
  Warning: '#F8A054',
  Success: '#00A63E',
  Neutral: '#B9D6FF',
  Disabled: '#CBCBCB',
  Skeleton: '#DDDDDD',
}

const SEMANTIC_DARK: Record<ChartSemanticColorName, string> = {
  Attention: '#FC574A',
  Warning: '#F8A054',
  Success: '#00A63E',
  Neutral: '#8EC5FF',
  Disabled: '#878787',
  Skeleton: '#5C5C5C',
}

const SEQUENTIAL_LIGHT = {
  blues: ['#E1EAF4', '#8EBCF6', '#4290F0', '#0E58B4', '#03254F'],
} as const

const SEQUENTIAL_DARK = {
  blues: ['#03254F', '#0E58B4', '#4290F0', '#A6BFDD', '#E1EAF4'],
} as const

export type ChartSequentialPaletteName = keyof typeof SEQUENTIAL_LIGHT

const TEXT_COLORS = {
  light: { primary: '#6B7280', secondary: '#9CA3AF' },
  dark: { primary: '#9CA3AF', secondary: '#6B7280' },
} as const

const MAP_AREA = { light: '#E5E7EB', dark: '#2B2C31' } as const

const MAP_SCALE = {
  light: ['#C8DEFB', '#8FBDF6', '#4290F0', '#1E60BE', '#0A3A7A'],
  dark: ['#26456C', '#2C68BE', '#4290F0', '#79AEF4', '#BBD6FA'],
} as const

export interface MapColors {
  area: string
  bubble: string
  scale: string[]
}

export const ChartPalette = {
  semantic(name: ChartSemanticColorName, isDarkMode = false): string {
    return isDarkMode ? SEMANTIC_DARK[name] : SEMANTIC_LIGHT[name]
  },

  categorical(index: number, isDarkMode = false): string {
    const colors = isDarkMode ? CATEGORICAL_DARK : CATEGORICAL_LIGHT
    const idx = ((index % colors.length) + colors.length) % colors.length
    return colors[idx]!
  },

  categoricalVar(index: number): string {
    const slot = (((index % CATEGORICAL_LIGHT.length) + CATEGORICAL_LIGHT.length) % CATEGORICAL_LIGHT.length) + 1
    return `var(--tx-chart-categorical-${slot}, ${CATEGORICAL_LIGHT[slot - 1]})`
  },

  sequential(palette: ChartSequentialPaletteName, isDarkMode = false): string[] {
    return isDarkMode ? [...SEQUENTIAL_DARK[palette]] : [...SEQUENTIAL_LIGHT[palette]]
  },

  text(variant: 'primary' | 'secondary', isDarkMode = false): string {
    return isDarkMode ? TEXT_COLORS.dark[variant] : TEXT_COLORS.light[variant]
  },

  mapColors(isDarkMode = false): MapColors {
    const mode = isDarkMode ? 'dark' : 'light'
    return {
      area: MAP_AREA[mode],
      bubble: ChartPalette.categorical(0, isDarkMode),
      scale: [...MAP_SCALE[mode]],
    }
  },
}

export const DEFAULT_MAP_SCALE_VARS: readonly string[] = [
  'var(--tx-chart-map-scale-1, #c8defb)',
  'var(--tx-chart-map-scale-2, #8fbdf6)',
  'var(--tx-chart-map-scale-3, #4290f0)',
  'var(--tx-chart-map-scale-4, #1e60be)',
  'var(--tx-chart-map-scale-5, #0a3a7a)',
]

export const MERCATOR_MAX_LAT = 85

/**
 * Pure CSS `color-mix(in oklab, ...)` interpolation across an arbitrary color ramp.
 * Keeps choropleth and heatmap ramps 100% theme-reactive without JS color parsing.
 */
export function rampColor(ratio: number, stops: readonly string[] = DEFAULT_MAP_SCALE_VARS): string {
  if (stops.length === 0)
    return 'var(--tx-chart-categorical-1, #4290f0)'
  if (stops.length === 1)
    return stops[0]!
  const t = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const scaled = t * (stops.length - 1)
  const low = Math.floor(scaled)
  const high = Math.min(stops.length - 1, low + 1)
  if (low === high)
    return stops[low]!
  const frac = Math.round((scaled - low) * 100)
  if (frac <= 0)
    return stops[low]!
  if (frac >= 100)
    return stops[high]!
  return `color-mix(in oklab, ${stops[high]} ${frac}%, ${stops[low]})`
}

export function rampGradient(stops: readonly string[] = DEFAULT_MAP_SCALE_VARS): string {
  if (stops.length === 0)
    return 'var(--tx-chart-categorical-1, #4290f0)'
  if (stops.length === 1)
    return stops[0]!
  return `linear-gradient(to right, ${stops.join(', ')})`
}

export function projectedAspect(bounds: [[number, number], [number, number]]): number {
  const [[minLng, minLat], [maxLng, maxLat]] = bounds
  const dx = Math.max(1, maxLng - minLng)
  const clampLat = (lat: number) => Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat))
  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (clampLat(lat) * Math.PI) / 360))
  const dy = Math.max(0.01, Math.abs(mercY(maxLat) - mercY(minLat)))
  const radX = (dx * Math.PI) / 180
  return Math.max(0.5, Math.min(3.2, radX / dy))
}

export function generateNiceTicks(min: number, max: number, count = 5, minInterval?: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max))
    return [0, 1]
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.2
    min -= pad
    max += pad
  }
  const span = max - min
  const safeCount = Math.max(2, Math.floor(count))
  const rawStep = span / (safeCount - 1)
  const magnitude = 10 ** Math.floor(Math.log10(Math.abs(rawStep) || 1))
  const residual = rawStep / magnitude
  let niceStep = magnitude
  if (residual > 5)
    niceStep = 10 * magnitude
  else if (residual > 2)
    niceStep = 5 * magnitude
  else if (residual > 1)
    niceStep = 2 * magnitude

  if (minInterval && niceStep < minInterval)
    niceStep = minInterval

  const start = Math.floor(min / niceStep) * niceStep
  const end = Math.ceil(max / niceStep) * niceStep
  const ticks: number[] = []
  for (let v = start; v <= end + niceStep * 0.001; v += niceStep) {
    ticks.push(Number(v.toFixed(6)))
    if (ticks.length > 20)
      break
  }
  return ticks.length >= 2 ? ticks : [min, max]
}

export function formatChartNumber(value: number): string {
  if (!Number.isFinite(value))
    return '0'
  const abs = Math.abs(value)
  if (abs >= 1_000_000)
    return `${Number((value / 1_000_000).toFixed(1))}M`
  if (abs >= 1_000)
    return `${Number((value / 1_000).toFixed(1))}k`
  if (Number.isInteger(value))
    return String(value)
  return Number(value.toFixed(2)).toString()
}

export function polarToCartesian(cx: number, cy: number, radius: number, angleRad: number): { x: number, y: number } {
  return {
    x: cx + radius * Math.cos(angleRad),
    y: cy + radius * Math.sin(angleRad),
  }
}

export function describeArcSlice(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = Math.min(Math.PI * 2 - 0.0001, Math.max(0.0001, endAngle - startAngle))
  const end = startAngle + sweep
  const largeArc = sweep > Math.PI ? 1 : 0
  const p1 = polarToCartesian(cx, cy, outerRadius, startAngle)
  const p2 = polarToCartesian(cx, cy, outerRadius, end)

  if (innerRadius <= 0.1) {
    return `M ${cx} ${cy} L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${outerRadius.toFixed(2)} ${outerRadius.toFixed(2)} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} Z`
  }

  const p3 = polarToCartesian(cx, cy, innerRadius, end)
  const p4 = polarToCartesian(cx, cy, innerRadius, startAngle)
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerRadius.toFixed(2)} ${outerRadius.toFixed(2)} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ')
}

export function describeArcStroke(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = Math.min(Math.PI * 2 - 0.0001, Math.max(0.0001, endAngle - startAngle))
  const end = startAngle + sweep
  const largeArc = sweep > Math.PI ? 1 : 0
  const p1 = polarToCartesian(cx, cy, radius, startAngle)
  const p2 = polarToCartesian(cx, cy, radius, end)
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
}
