import type { CSSProperties, HTMLAttributes, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import type { TxCardBackground, TxCardShadow } from '../TxCard'
import type {
  MetricCardChart,
  MetricCardDelta,
  MetricCardDeltaDirection,
  MetricCardDeltaTone,
  MetricCardPoint,
  MetricCardScopeLegend,
  MetricCardSize,
  MetricCardTone,
} from './metric-card-geometry'
import { forwardRef, useId, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxCard } from '../TxCard'
import { TxSkeleton } from '../TxSkeleton'
import { buildChartGeometry, formatCompactNumber, nearestPointIndex } from './metric-card-geometry'

export interface MetricCardHoverPayload {
  index: number
  point: MetricCardPoint
}

export interface TxMetricCardProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'onClick'> {
  /** Primary metric title shown at the top-left. */
  title: string
  /** Hero metric value (rendered with tabular-nums). */
  value: number | string
  /** Unit suffix placed on the value baseline. */
  unit?: string
  /** Compact single-line summary beneath the value. */
  meta?: string
  /** Scope/range caption shown at the top-right. */
  scope?: string
  /** Optional inline glyph legend appended to the scope caption. */
  scopeLegend?: MetricCardScopeLegend
  /** Icon class rendered beside title. */
  icon?: string
  /** Custom icon node overriding `icon` class. */
  iconNode?: ReactNode
  /** Accent palette controlling the icon, chart stroke, active highlight, and bands. @default 'primary' */
  tone?: MetricCardTone
  /** Optional explicit CSS colour or token overriding tone. */
  accentColor?: string
  /** Optional trend/delta pill aligned on the hero figure baseline. */
  delta?: MetricCardDelta
  /** Annotated micro-chart specification rendered in the right column. */
  chart?: MetricCardChart
  /** Custom chart node overriding `chart`. */
  chartSlot?: ReactNode
  /** Density tier. @default 'md' */
  size?: MetricCardSize
  /** Surface material forwarded to `TxCard`. @default 'refraction' */
  surface?: TxCardBackground
  /** Elevation shadow forwarded to `TxCard`. @default 'none' */
  shadow?: TxCardShadow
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
  /** Card click handler when `clickable` is true. */
  onClick?: (event: MouseEvent<HTMLDivElement>) => void
  /** Fired when pointer/keyboard scrubs onto a chart sample. */
  onPointHover?: (payload: MetricCardHoverPayload) => void
  /** Fired when pointer/keyboard leaves chart scrubbing. */
  onPointLeave?: () => void
}

export const TxMetricCard = forwardRef<HTMLElement, TxMetricCardProps>((
  {
    title,
    value,
    unit,
    meta,
    scope,
    scopeLegend,
    icon,
    iconNode,
    tone = 'primary',
    accentColor,
    delta,
    chart,
    chartSlot,
    size = 'md',
    surface = 'refraction',
    shadow = 'none',
    radius = 20,
    clickable = false,
    showChevron,
    disabled = false,
    loading = false,
    ariaLabel,
    onClick,
    onPointHover,
    onPointLeave,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const titleId = `tx-mc-title-${uid}`
  const gradId = `tx-mc-grad-${uid}`

  const svgRef = useRef<SVGSVGElement | null>(null)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)

  const isInteractiveCard = clickable && !disabled && !loading
  const showDrillChevron = showChevron ?? clickable

  const resolvedDeltaDirection: MetricCardDeltaDirection = delta?.direction ?? 'up'
  const resolvedDeltaTone: MetricCardDeltaTone = delta?.tone
    ?? (resolvedDeltaDirection === 'down'
      ? 'negative'
      : resolvedDeltaDirection === 'flat'
        ? 'neutral'
        : 'positive')

  const chartGeometry = useMemo(() => (chart ? buildChartGeometry(chart) : null), [chart])
  const isChartInteractive = Boolean(
    chart && (chart.interactive ?? true) && !disabled && !loading && chart.series.length > 0,
  )

  const activePoint = hoveredIndex !== null && chartGeometry
    ? (chartGeometry.points[hoveredIndex] ?? null)
    : null

  const activeReadout = useMemo(() => {
    if (!activePoint)
      return ''
    const valText = activePoint.displayValue ?? formatCompactNumber(activePoint.value)
    const unitSuffix = unit ? (unit === '%' ? '%' : ` ${unit}`) : ''
    return activePoint.label ? `${activePoint.label} · ${valText}${unitSuffix}` : `${valText}${unitSuffix}`
  }, [activePoint, unit])

  const updateHover = (index: number | null) => {
    if (hoveredIndex === index)
      return
    setHoveredIndex(index)
    if (index === null || !chart) {
      onPointLeave?.()
      return
    }
    const point = chart.series[index]
    if (point)
      onPointHover?.({ index, point })
  }

  const handleChartPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!isChartInteractive || !svgRef.current || !chartGeometry)
      return
    const rect = svgRef.current.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : chartGeometry.box.viewWidth
    const svgX = ((event.clientX - rect.left) / width) * chartGeometry.box.viewWidth
    const idx = nearestPointIndex(svgX, chartGeometry.points)
    updateHover(idx)
  }

  const handleChartKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!isChartInteractive || !chart)
      return
    const count = chart.series.length
    if (count === 0)
      return
    if (event.key === 'Escape') {
      event.stopPropagation()
      updateHover(null)
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End')
      return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Home') {
      updateHover(0)
      return
    }
    if (event.key === 'End') {
      updateHover(count - 1)
      return
    }
    const current = hoveredIndex ?? chart.nowIndex ?? count - 1
    const step = event.key === 'ArrowRight' ? 1 : -1
    const next = Math.max(0, Math.min(count - 1, current + step))
    updateHover(next)
  }

  const xTickAnchor = (position: number): 'start' | 'middle' | 'end' => {
    const box = chartGeometry?.box
    if (!box)
      return 'middle'
    if (position <= box.left + 8)
      return 'start'
    if (position >= box.right - 8)
      return 'end'
    return 'middle'
  }

  const cardStyle = {
    '--tx-mc-radius': `${radius}px`,
    ...(accentColor ? { '--tx-mc-accent': accentColor } : {}),
    ...style,
  } as CSSProperties

  return (
    <article
      ref={ref}
      className={cn(
        'tx-metric-card',
        `tx-metric-card--${size}`,
        `tx-metric-card--tone-${tone}`,
        `tx-metric-card--surface-${surface}`,
        {
          'is-clickable': clickable,
          'is-disabled': disabled,
          'is-loading': loading,
          'has-chart': Boolean(chart || chartSlot),
        },
        className,
      )}
      style={cardStyle}
      aria-busy={loading ? 'true' : undefined}
      aria-label={ariaLabel || undefined}
      aria-labelledby={ariaLabel ? undefined : titleId}
      {...rest}
    >
      <TxCard
        className="tx-metric-card__card"
        variant="solid"
        background={surface}
        shadow={shadow}
        radius={radius}
        padding={0}
        clickable={isInteractiveCard}
        disabled={disabled}
        aria-label={isInteractiveCard ? (ariaLabel || title) : undefined}
        onClick={isInteractiveCard ? onClick : undefined}
      >
        {loading
          ? (
              <div className="tx-metric-card__grid tx-metric-card__grid--skeleton" aria-hidden="true">
                <div className="tx-metric-card__primary">
                  <TxSkeleton loading width="42%" height="14px" radius={6} />
                  <TxSkeleton loading width="58%" height="30px" radius={8} />
                  <TxSkeleton loading width="76%" height="12px" radius={6} />
                </div>
                <div className="tx-metric-card__visual">
                  <TxSkeleton loading width="48%" height="12px" radius={6} />
                  <TxSkeleton loading width="100%" height="76px" radius={10} />
                </div>
              </div>
            )
          : (
              <div className="tx-metric-card__grid">
                <div className="tx-metric-card__primary">
                  <div className="tx-metric-card__identity">
                    {(iconNode || icon) && (
                      <span className="tx-metric-card__icon" aria-hidden="true">
                        {iconNode ?? <i className={icon} />}
                      </span>
                    )}
                    <span id={titleId} className="tx-metric-card__title">
                      {title}
                    </span>
                  </div>

                  <div className="tx-metric-card__metric-row">
                    <span className="tx-metric-card__figure">
                      <span className="tx-metric-card__value">{String(value)}</span>
                      {unit && <span className="tx-metric-card__unit">{unit}</span>}
                    </span>

                    {delta && (
                      <span
                        className={cn('tx-metric-card__delta', `tx-metric-card__delta--${resolvedDeltaTone}`)}
                        aria-label={delta.ariaLabel || undefined}
                      >
                        <svg className="tx-metric-card__delta-arrow" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          {resolvedDeltaDirection === 'up' && (
                            <path d="M6 9.5V2.5M6 2.5L3 5.5M6 2.5L9 5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                          )}
                          {resolvedDeltaDirection === 'down' && (
                            <path d="M6 2.5V9.5M6 9.5L3 6.5M6 9.5L9 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                          )}
                          {resolvedDeltaDirection === 'flat' && (
                            <path d="M2.5 6H9.5M7 3.5L9.5 6L7 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                          )}
                        </svg>
                        <span>{delta.value}</span>
                      </span>
                    )}
                  </div>

                  {meta && <div className="tx-metric-card__meta">{meta}</div>}
                </div>

                {(chart || chartSlot || scope || showDrillChevron) && (
                  <div className="tx-metric-card__visual">
                    <div className="tx-metric-card__scope-bar">
                      {activeReadout
                        ? (
                            <span className="tx-metric-card__readout" role="status" aria-live="polite">
                              {activeReadout}
                            </span>
                          )
                        : (scope || scopeLegend)
                            ? (
                                <span className="tx-metric-card__scope">
                                  <span>{scope}</span>
                                  {scopeLegend && (
                                    <span className="tx-metric-card__scope-legend">
                                      <span className="tx-metric-card__scope-sep" aria-hidden="true">·</span>
                                      <svg className="tx-metric-card__scope-glyph" viewBox="0 0 10 10" aria-hidden="true">
                                        {scopeLegend.shape === 'triangle'
                                          ? <polygon points="5,2 1.5,8.5 8.5,8.5" fill="currentColor" />
                                          : scopeLegend.shape === 'dot'
                                            ? <circle cx="5" cy="5" r="2.8" fill="currentColor" />
                                            : <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 1.8" />}
                                      </svg>
                                      <span>{scopeLegend.label}</span>
                                    </span>
                                  )}
                                </span>
                              )
                            : null}

                      {showDrillChevron && (
                        <svg className="tx-metric-card__chevron" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                          <path d="M5.25 3.25L9 7L5.25 10.75" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </div>

                    {chartSlot
                      ? <div className="tx-metric-card__chart-slot">{chartSlot}</div>
                      : chart && chartGeometry
                        ? (
                            <div className={cn('tx-metric-card__chart', { 'is-interactive': isChartInteractive })}>
                              <svg
                                ref={svgRef}
                                className="tx-metric-card__svg"
                                viewBox={`0 0 ${chartGeometry.box.viewWidth} ${chartGeometry.box.viewHeight}`}
                                preserveAspectRatio="xMidYMid meet"
                                role="img"
                                tabIndex={isChartInteractive ? 0 : undefined}
                                aria-label={chart.ariaLabel || `${title} ${scope || ''}`.trim()}
                                onPointerMove={handleChartPointerMove}
                                onPointerLeave={() => updateHover(null)}
                                onKeyDown={handleChartKeyDown}
                                onBlur={() => updateHover(null)}
                              >
                                <defs>
                                  <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" className="tx-metric-card__area-stop-top" />
                                    <stop offset="100%" className="tx-metric-card__area-stop-bottom" />
                                  </linearGradient>
                                </defs>

                                {chartGeometry.yTicks.filter(t => !t.isReference).map((tick, idx) => (
                                  <line
                                    key={`grid-${idx}`}
                                    className="tx-metric-card__grid-line"
                                    x1={chartGeometry.box.left}
                                    x2={chartGeometry.box.right}
                                    y1={tick.position}
                                    y2={tick.position}
                                  />
                                ))}

                                {chartGeometry.windows.map((win, idx) => (
                                  <g key={`win-${idx}`}>
                                    <rect
                                      className={cn('tx-metric-card__window', `tx-metric-card__window--${win.tone}`)}
                                      x={win.x}
                                      y={chartGeometry.box.top}
                                      width={win.width}
                                      height={chartGeometry.box.height}
                                      rx="2"
                                    />
                                    {win.label && (
                                      <text
                                        className={cn('tx-metric-card__annotation', `tx-metric-card__annotation--${win.tone}`)}
                                        x={win.labelX}
                                        y={win.labelY}
                                        textAnchor="middle"
                                      >
                                        {win.label}
                                      </text>
                                    )}
                                  </g>
                                ))}

                                {chartGeometry.band && (
                                  <g>
                                    <rect
                                      className={cn('tx-metric-card__band', `tx-metric-card__band--${chartGeometry.band.tone}`)}
                                      x={chartGeometry.box.left}
                                      y={chartGeometry.band.y}
                                      width={chartGeometry.box.width}
                                      height={chartGeometry.band.height}
                                      rx="2"
                                    />
                                    {chartGeometry.band.label && (
                                      <text
                                        className={cn('tx-metric-card__annotation', `tx-metric-card__annotation--${chartGeometry.band.tone}`)}
                                        x={chartGeometry.box.left + 4}
                                        y={chartGeometry.band.labelY}
                                        textAnchor="start"
                                      >
                                        {chartGeometry.band.label}
                                      </text>
                                    )}
                                  </g>
                                )}

                                {chartGeometry.referenceLines.map((line, idx) => (
                                  <g key={`ref-${idx}`}>
                                    <line
                                      className={cn('tx-metric-card__ref-line', { 'is-dashed': line.dashed })}
                                      x1={chartGeometry.box.left}
                                      x2={chartGeometry.box.right}
                                      y1={line.y}
                                      y2={line.y}
                                    />
                                    {line.label && (
                                      <text
                                        className="tx-metric-card__annotation tx-metric-card__annotation--accent"
                                        x={line.labelX}
                                        y={line.y - 3.5}
                                        textAnchor={line.labelAnchor}
                                      >
                                        {line.label}
                                      </text>
                                    )}
                                  </g>
                                ))}

                                <line
                                  className="tx-metric-card__baseline"
                                  x1={chartGeometry.box.left}
                                  x2={chartGeometry.box.right}
                                  y1={chartGeometry.box.bottom}
                                  y2={chartGeometry.box.bottom}
                                />

                                {chartGeometry.secondaryPath && (
                                  <path className="tx-metric-card__secondary-line" d={chartGeometry.secondaryPath} fill="none" />
                                )}

                                {chart.type === 'bar'
                                  ? (
                                      <g>
                                        {chartGeometry.bars.map(bar => (
                                          <path
                                            key={`bar-${bar.index}`}
                                            className={cn('tx-metric-card__bar', {
                                              'is-active': bar.active,
                                              'is-hovered': hoveredIndex === bar.index,
                                            })}
                                            d={bar.path}
                                          />
                                        ))}
                                      </g>
                                    )
                                  : (
                                      <g>
                                        {chartGeometry.pastAreaPath && (
                                          <path className="tx-metric-card__area" d={chartGeometry.pastAreaPath} fill={`url(#${gradId})`} />
                                        )}
                                        {chartGeometry.pastPath && (
                                          <path className="tx-metric-card__line" d={chartGeometry.pastPath} fill="none" />
                                        )}
                                        {chartGeometry.forecastPath && (
                                          <path className="tx-metric-card__forecast" d={chartGeometry.forecastPath} fill="none" />
                                        )}
                                      </g>
                                    )}

                                {chartGeometry.events.map((evt, idx) => (
                                  <g key={`evt-${idx}`}>
                                    {evt.shape === 'triangle'
                                      ? <polygon className="tx-metric-card__event" points={evt.points} />
                                      : <circle className="tx-metric-card__event" cx={evt.x} cy={evt.y - 2} r="2.2" />}
                                  </g>
                                ))}

                                {chartGeometry.callouts.map((callout, idx) => (
                                  <g key={`callout-${idx}`}>
                                    {callout.marker === 'ring' && (
                                      <circle className="tx-metric-card__callout-ring" cx={callout.x} cy={callout.y} r="2.8" />
                                    )}
                                    {callout.marker === 'dot' && (
                                      <circle className="tx-metric-card__callout-dot" cx={callout.x} cy={callout.y} r="2.6" />
                                    )}
                                    {callout.label && (
                                      <text
                                        className="tx-metric-card__callout-label"
                                        x={callout.labelX}
                                        y={callout.labelY}
                                        textAnchor={callout.labelAnchor}
                                      >
                                        {callout.label}
                                      </text>
                                    )}
                                  </g>
                                ))}

                                {chartGeometry.nowPoint && activePoint === null && (
                                  <g>
                                    <line
                                      className="tx-metric-card__cursor-line"
                                      x1={chartGeometry.nowPoint.x}
                                      x2={chartGeometry.nowPoint.x}
                                      y1={chartGeometry.box.top}
                                      y2={chartGeometry.box.bottom}
                                    />
                                    <circle className="tx-metric-card__beacon-halo" cx={chartGeometry.nowPoint.x} cy={chartGeometry.nowPoint.y} r="8" />
                                    <circle className="tx-metric-card__beacon-core" cx={chartGeometry.nowPoint.x} cy={chartGeometry.nowPoint.y} r="3.2" />
                                  </g>
                                )}

                                {activePoint && (
                                  <g>
                                    <line
                                      className="tx-metric-card__cursor-line is-active"
                                      x1={activePoint.x}
                                      x2={activePoint.x}
                                      y1={chartGeometry.box.top}
                                      y2={chartGeometry.box.bottom}
                                    />
                                    {chart.type !== 'bar' && (
                                      <>
                                        <circle className="tx-metric-card__beacon-halo" cx={activePoint.x} cy={activePoint.y} r="7.5" />
                                        <circle className="tx-metric-card__beacon-core" cx={activePoint.x} cy={activePoint.y} r="3.2" />
                                      </>
                                    )}
                                  </g>
                                )}

                                {chartGeometry.yTicks.map((tick, idx) => tick.label
                                  ? (
                                      <text
                                        key={`ytick-${idx}`}
                                        className={cn('tx-metric-card__axis-tick', { 'is-emphasis': tick.emphasis })}
                                        x={chartGeometry.box.right + 7}
                                        y={tick.position + 3.2}
                                        textAnchor="start"
                                      >
                                        {tick.label}
                                      </text>
                                    )
                                  : null)}

                                {chartGeometry.xTicks.map((tick, idx) => tick.label
                                  ? (
                                      <text
                                        key={`xtick-${idx}`}
                                        className={cn('tx-metric-card__axis-tick', { 'is-emphasis': tick.emphasis })}
                                        x={tick.position}
                                        y={chartGeometry.box.bottom + 14}
                                        textAnchor={xTickAnchor(tick.position)}
                                      >
                                        {tick.label}
                                      </text>
                                    )
                                  : null)}
                              </svg>
                            </div>
                          )
                        : null}
                  </div>
                )}
              </div>
            )}
      </TxCard>
    </article>
  )
})

TxMetricCard.displayName = 'TxMetricCard'

export { buildChartGeometry, nearestPointIndex }
export type {
  MetricCardAxisTick,
  MetricCardBand,
  MetricCardCallout,
  MetricCardChart,
  MetricCardChartCurve,
  MetricCardChartType,
  MetricCardDelta,
  MetricCardDeltaDirection,
  MetricCardDeltaTone,
  MetricCardEventMarker,
  MetricCardPoint,
  MetricCardReferenceLine,
  MetricCardScopeLegend,
  MetricCardSize,
  MetricCardTone,
  MetricCardWindow,
} from './metric-card-geometry'
