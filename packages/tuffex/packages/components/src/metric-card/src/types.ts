import type { BaseSurfaceRefractionTone } from '../../base-surface/src/types'
import type { TxCardBackground, TxCardShadow } from '../../card/src/types'

export type MetricCardSize = 'sm' | 'md' | 'lg'

export type MetricCardTone
  = | 'primary'
    | 'success'
    | 'warning'
    | 'danger'
    | 'info'
    | 'amber'
    | 'lime'
    | 'emerald'
    | 'rose'
    | 'coral'
    | 'violet'

export type MetricCardDeltaDirection = 'up' | 'down' | 'flat'

export type MetricCardDeltaTone = 'positive' | 'negative' | 'warning' | 'neutral'

export type MetricCardChartType = 'area' | 'line' | 'step' | 'bar'

export type MetricCardChartCurve = 'smooth' | 'linear'

export interface MetricCardDelta {
  /** Formatted delta copy, e.g. `'0.5 kW'`, `'57%'`, `'6 pts'`. */
  value: string
  /** Directional arrow glyph. @default 'up' */
  direction?: MetricCardDeltaDirection
  /**
   * Semantic chip colour. Decoupled from `direction` so an upward cost spike
   * (`↑ 57%`) can carry `negative` or `warning` tone.
   * Defaults to `'positive'` for `'up'`, `'negative'` for `'down'`, and `'neutral'` for `'flat'`.
   */
  tone?: MetricCardDeltaTone
  /** Optional explicit screen-reader announcement for the delta badge. */
  ariaLabel?: string
}

export interface MetricCardPoint {
  /** Numeric value along the vertical axis. */
  value: number
  /** Optional horizontal tick or scrub readout label (e.g. `'13:05'`, `'06'`, `'Mon'`). */
  label?: string
  /** Optional formatted value override shown during pointer/keyboard scrubbing. */
  displayValue?: string
}

export interface MetricCardBand {
  min: number
  max: number
  /** Compact inline label drawn inside the band (e.g. `'target'`). */
  label?: string
  /** @default 'accent' */
  tone?: 'accent' | 'muted'
}

export interface MetricCardReferenceLine {
  value: number
  /** Inline label placed near the plot edge (e.g. `'reserve'`). */
  label?: string
  /** Optional label placed in the right Y-axis gutter (e.g. `'avg'`). */
  axisLabel?: string
  /** @default true */
  dashed?: boolean
  /** @default 'left' */
  labelAlign?: 'left' | 'right'
}

export interface MetricCardWindow {
  /** Start index along `series` (supports fractional positions). */
  start: number
  /** End index along `series` (supports fractional positions). */
  end: number
  label?: string
  /** @default 'bottom' */
  labelPosition?: 'top' | 'bottom'
  /** @default 'accent' */
  tone?: 'accent' | 'muted'
}

export interface MetricCardCallout {
  /** Point index in `series` to annotate. */
  index: number
  label?: string
  /** @default 'top' */
  placement?: 'top' | 'bottom' | 'right'
  /** @default 'ring' */
  marker?: 'ring' | 'dot' | 'none'
}

export interface MetricCardEventMarker {
  /** Index along the horizontal span (supports fractional positions). */
  index: number
  /** @default 'triangle' */
  shape?: 'triangle' | 'dot'
  label?: string
}

export interface MetricCardAxisTick {
  /** Data value for `yTicks`, or point index (`0..n-1`) for `xTicks`. */
  value: number
  label: string
  /** Emphasizes this tick label (e.g. active end-hour or average mark). */
  emphasis?: boolean
}

export interface MetricCardScopeLegend {
  shape: 'triangle' | 'dot' | 'dashed'
  label: string
}

export interface MetricCardChart {
  type: MetricCardChartType
  series: MetricCardPoint[]
  /** Interpolation mode for `'area'` and `'line'`. @default 'smooth' */
  curve?: MetricCardChartCurve
  /**
   * Index representing the present ("now") point.
   * Segments up to `nowIndex` render solid (and filled when area fill is active);
   * segments after `nowIndex` render dashed as a forecast, anchored by a vertical
   * hairline and beacon at `nowIndex`. Pass `0` when the entire series is a forward plan.
   */
  nowIndex?: number
  /** Optional muted comparison series rendered behind the primary series (e.g. overnight tariff). */
  secondarySeries?: MetricCardPoint[]
  /** @default 'step' */
  secondaryType?: 'line' | 'step'
  /** Explicit `[min, max]` Y-axis bounds; inferred from data and annotations when omitted. */
  domain?: [number, number]
  /** Horizontal shaded target or operating range. */
  band?: MetricCardBand
  /** Horizontal threshold or average reference lines. */
  referenceLines?: MetricCardReferenceLine[]
  /** Vertical shaded time/schedule windows. */
  windows?: MetricCardWindow[]
  /** Point callouts (peak ring, trough ring, or highlighted bar value). */
  callouts?: MetricCardCallout[]
  /** Discrete markers anchored along the plot baseline (e.g. defrost events). */
  events?: MetricCardEventMarker[]
  /** Right-gutter Y-axis ticks; auto-generated when omitted. Pass `[]` to hide Y ticks. */
  yTicks?: MetricCardAxisTick[]
  /** Bottom X-axis ticks; inferred from point labels when omitted. Pass `[]` to hide X ticks. */
  xTicks?: MetricCardAxisTick[]
  /** Highlighted column index for `type: 'bar'`. Defaults to the last column. */
  activeBarIndex?: number
  /** Enables gradient fill under the past segment. Defaults to `true` for `'area'` and `'step'`. */
  fill?: boolean
  /** Enables pointer & keyboard scrubbing across data points. @default true */
  interactive?: boolean
  /** Accessible description for the micro-chart `<svg>`. */
  ariaLabel?: string
}

export interface MetricCardProps {
  /** Primary metric title shown at the top-left. */
  title: string
  /** Hero metric value (rendered with `tabular-nums`). */
  value: number | string
  /** Unit suffix placed on the value baseline (e.g. `'kW'`, `'COP'`, `'%'`, `'€/kWh'`). */
  unit?: string
  /** Compact single-line summary beneath the value. */
  meta?: string
  /** Scope/range caption shown at the top-right (e.g. `'Today · kW'`). */
  scope?: string
  /** Optional inline glyph legend appended to the scope caption (e.g. `▲ defrost`). */
  scopeLegend?: MetricCardScopeLegend
  /** Icon class rendered beside `title` (e.g. `'i-carbon-sun'`). */
  icon?: string
  /** Accent palette controlling the icon, chart stroke, active highlight, and bands. @default 'primary' */
  tone?: MetricCardTone
  /** Optional explicit CSS colour or token overriding `tone`. */
  accentColor?: string
  /** Optional trend/delta pill aligned on the hero figure baseline. */
  delta?: MetricCardDelta
  /** Annotated micro-chart specification rendered in the right column. */
  chart?: MetricCardChart
  /** Density tier. @default 'md' */
  size?: MetricCardSize
  /** Surface material forwarded to `TxCard`. @default 'refraction' */
  surface?: TxCardBackground
  /** Elevation shadow forwarded to `TxCard`. @default 'none' */
  shadow?: TxCardShadow
  /** Dark-mode pointer specular edge glint forwarded to `TxCard`. Defaults to `clickable`. */
  specular?: boolean
  /** Refraction tone preset when `surface="refraction"`. @default 'mist' */
  refractionTone?: BaseSurfaceRefractionTone
  /** Refraction intensity (0–100) when `surface="refraction"`. @default 44 */
  refractionStrength?: number
  /** Outer corner radius in pixels. @default 20 */
  radius?: number
  /** Enables card-level click/keyboard activation and press feedback. @default false */
  clickable?: boolean
  /** Shows or hides the top-right drill-down chevron. Defaults to `clickable`. */
  showChevron?: boolean
  /** Disables card activation and chart scrubbing. @default false */
  disabled?: boolean
  /** Renders a layout-matching skeleton placeholder. @default false */
  loading?: boolean
  /** Explicit accessible label for the card region/button. */
  ariaLabel?: string
}

export interface MetricCardHoverPayload {
  index: number
  point: MetricCardPoint
}

export interface MetricCardEmits {
  (e: 'click', ev: MouseEvent | KeyboardEvent): void
  (e: 'pointHover', payload: MetricCardHoverPayload): void
  (e: 'pointLeave'): void
}
