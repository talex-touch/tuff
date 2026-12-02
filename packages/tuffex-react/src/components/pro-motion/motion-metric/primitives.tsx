import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import type {
  MotionMetricCell,
  MotionMetricGroup,
  MotionMetricPoint,
  MotionMetricReadout,
  MotionMetricSeries,
} from './types'
import { useId, useMemo, useState } from 'react'
import { cn } from '../../../utils/cn'
import { TxSlider } from '../../TxSlider'
import { cssVars } from '../_shared'
import { ratio, toneColor, useMetricContext } from './types'

export function MetricValue({
  value,
  unit,
  target,
  previous,
}: {
  value?: number | string
  unit?: string
  target?: number
  previous?: number
}) {
  const ctx = useMetricContext()
  return (
    <div className="tx-mm-value">
      <span>{ctx.format(value, unit)}</span>
      {target !== undefined && (
        <span className="tx-mm-target">
          /
          {' '}
          {ctx.format(target, unit)}
        </span>
      )}
      {previous !== undefined && typeof value === 'number' && (
        <small>
          {ctx.format(value - previous)}
          {previous !== 0 ? ` (${(((value - previous) / Math.abs(previous)) * 100).toFixed(1)}%)` : ''}
        </small>
      )}
    </div>
  )
}

export function MetricReadouts({
  items,
  compact = false,
}: {
  items?: MotionMetricReadout[]
  compact?: boolean
}) {
  const ctx = useMetricContext()
  if (!items?.length)
    return null
  if (compact) {
    return (
      <dl className="tx-mm-readouts tx-mm-readouts--compact">
        {items.map(item => (
          <div key={item.id}>
            <dt>
              {item.label}
              {item.grade && <span className="tx-mm-grade">{item.grade}</span>}
            </dt>
            <dd>
              {ctx.format(item.value, item.unit)}
              {item.status && <small>{item.status}</small>}
            </dd>
            {item.description && <p>{item.description}</p>}
          </div>
        ))}
      </dl>
    )
  }
  return (
    <div className="tx-mm-readouts">
      {items.map((item) => {
        const progress = item.target !== undefined && typeof item.value === 'number'
          ? Math.max(0, Math.min(100, (item.value / (item.target || 1)) * 100))
          : undefined
        const delta = item.previous !== undefined && typeof item.value === 'number'
          ? item.value - item.previous
          : undefined
        return (
          <div key={item.id} className="tx-mm-stat-card">
            <span className="tx-mm-stat-card__label">{item.label}</span>
            <strong className="tx-mm-stat-card__value">{ctx.format(item.value, item.unit)}</strong>
            {(item.description || item.status) && (
              <small className="tx-mm-stat-card__meta">{item.description || item.status}</small>
            )}
            {delta !== undefined && (
              <small
                className="tx-mm-stat-card__delta"
                style={{ color: toneColor(item.tone ?? (delta >= 0 ? 'success' : 'danger')) }}
              >
                {delta >= 0 ? '+' : ''}
                {ctx.format(delta)}
              </small>
            )}
            {progress !== undefined && (
              <progress value={progress} max={100} aria-label={item.label} />
            )}
          </div>
        )
      })}
    </div>
  )
}

export function MetricSegments({
  value,
  target = 100,
  min = 0,
  count = 36,
  rows = 1,
  mode = 'piano',
}: {
  value?: number
  target?: number
  min?: number
  count?: number
  rows?: number
  mode?: 'piano' | 'barcode' | 'budget' | 'quota'
}) {
  const fraction = ratio(value, target, min)
  const filledThreshold = Math.round(fraction * count)
  return (
    <div
      className={cn('tx-mm-segments', `tx-mm-segments--${mode}`)}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      role="meter"
      aria-valuemin={min}
      aria-valuemax={target}
      aria-valuenow={value}
      aria-label={`${value ?? '—'} / ${target}`}
    >
      {Array.from({ length: count * rows }, (_, idx) => (
        <span key={idx} className={cn((idx % count) < filledThreshold && 'is-filled')} />
      ))}
    </div>
  )
}

export function MetricMatrix({
  cells,
  columns = 7,
  calendar = false,
  monochrome = false,
}: {
  cells?: MotionMetricCell[]
  columns?: number
  calendar?: boolean
  monochrome?: boolean
}) {
  const ctx = useMetricContext()
  const maximum = useMemo(() => Math.max(1, ...(cells ?? []).map(cell => cell.value)), [cells])

  return (
    <div
      className={cn(
        'tx-mm-matrix',
        calendar && 'tx-mm-matrix--calendar',
        monochrome && 'tx-mm-matrix--mono',
      )}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {(cells ?? []).map((cell, index) => (
        <button
          key={cell.id}
          type="button"
          disabled={ctx.disabled}
          title={`${cell.label}: ${ctx.format(cell.value)}${cell.description ? ` · ${cell.description}` : ''}`}
          aria-label={`${cell.label}: ${ctx.format(cell.value)}`}
          aria-pressed={cell.selected || ctx.index === index}
          style={cssVars({
            '--tx-mm-intensity': String(cell.value > 0 ? 0.25 + (0.75 * cell.value) / maximum : 0.08),
          })}
          onClick={() => ctx.select(index, cell.id)}
        >
          {calendar && <span>{cell.label}</span>}
        </button>
      ))}
    </div>
  )
}

export function MetricGauge({
  value,
  target = 100,
  min = 0,
  mode = 'segments',
  items,
  unit,
  label,
  count = 16,
}: {
  value?: number
  target?: number
  min?: number
  mode?: 'segments' | 'arc' | 'ring' | 'rings'
  items?: MotionMetricReadout[]
  unit?: string
  label?: string
  count?: number
}) {
  const ctx = useMetricContext()
  const fraction = ratio(value, target, min)

  const segmentedColors = useMemo(() => {
    let end = 0
    return (items ?? []).map((item, index) => {
      const start = end
      end += typeof item.value === 'number' ? ratio(item.value, target) : 0
      return { start, end, color: toneColor(item.tone, index) }
    })
  }, [items, target])

  const segmentColor = (index: number): string => {
    const pos = index / count
    const part = segmentedColors.find(item => pos >= item.start && pos < item.end)
    return part?.color ?? (pos < fraction ? 'var(--tx-color-primary, #409eff)' : 'var(--tx-fill-color-dark, #dcdfe6)')
  }

  return (
    <figure
      className={cn('tx-mm-gauge', `tx-mm-gauge--${mode}`)}
      aria-label={`${label || ''} ${ctx.format(value, unit)} / ${target}`}
    >
      {mode === 'segments' || mode === 'arc'
        ? (
            <svg viewBox="0 0 220 125" aria-hidden="true">
              {mode === 'segments'
                ? Array.from({ length: count }, (_, idx) => (
                    <rect
                      key={idx}
                      x="18"
                      y="100"
                      width="27"
                      height="12"
                      rx="3"
                      transform={`rotate(${(idx * 180) / Math.max(1, count - 1)} 110 110)`}
                      fill={segmentColor(idx)}
                    />
                  ))
                : (
                    <>
                      <path d="M 20 110 A 90 90 0 0 1 200 110" pathLength={100} className="tx-mm-gauge__track" />
                      <path
                        d="M 20 110 A 90 90 0 0 1 200 110"
                        pathLength={100}
                        strokeDasharray={`${fraction * 100} 100`}
                        className="tx-mm-gauge__fill"
                      />
                    </>
                  )}
            </svg>
          )
        : (
            <svg viewBox="0 0 120 120" aria-hidden="true">
              {mode === 'rings'
                ? (items ?? []).map((item, i) => {
                    const r = Math.max(12, 50 - i * 11)
                    const itemRatio = ratio(typeof item.value === 'number' ? item.value : undefined, item.target)
                    return (
                      <g key={item.id} transform="rotate(-90 60 60)">
                        <circle cx="60" cy="60" r={r} pathLength={100} className="tx-mm-gauge__track" />
                        <circle
                          cx="60"
                          cy="60"
                          r={r}
                          pathLength={100}
                          stroke={toneColor(item.tone, i)}
                          strokeDasharray={`${itemRatio * 100} 100`}
                          className="tx-mm-gauge__fill"
                        />
                      </g>
                    )
                  })
                : (
                    <g transform="rotate(-90 60 60)">
                      <circle cx="60" cy="60" r="48" pathLength={100} className="tx-mm-gauge__track" />
                      <circle
                        cx="60"
                        cy="60"
                        r="48"
                        pathLength={100}
                        strokeDasharray={`${fraction * 100} 100`}
                        className="tx-mm-gauge__fill"
                      />
                    </g>
                  )}
            </svg>
          )}
      <figcaption>
        <MetricValue value={value} unit={unit} />
        <span>{label}</span>
      </figcaption>
    </figure>
  )
}

export function MetricPlot({
  series,
  mode = 'area',
  height = 160,
  average = false,
  threshold,
  scrubber = true,
  monochrome = false,
}: {
  series?: MotionMetricSeries[]
  mode?: 'line' | 'area' | 'bar' | 'dual' | 'stacked' | 'step' | 'striped' | 'pixel' | 'signal'
  height?: number
  average?: boolean
  threshold?: number
  scrubber?: boolean
  monochrome?: boolean
}) {
  const ctx = useMetricContext()
  const rawId = useId()
  const patternId = `metric-pattern-${rawId.replace(/[^\w-]/g, '-')}`

  const rows = useMemo(() => (series ?? []).map((item, seriesIndex) => ({
    ...item,
    color: monochrome ? 'var(--tx-text-color-primary, #1f2329)' : toneColor(item.tone, seriesIndex),
    points: item.points.map((pt, idx) => ({ ...pt, x: idx })),
  })), [series, monochrome])

  const points = rows[0]?.points ?? []
  const count = Math.max(1, ...rows.map(row => row.points.length))
  const index = Math.max(0, Math.min(count - 1, ctx.index))

  const reference = useMemo(() => {
    if (threshold !== undefined)
      return threshold
    if (average && points.length > 0)
      return points.reduce((sum, pt) => sum + pt.value, 0) / points.length
    return undefined
  }, [threshold, average, points])

  const maximum = useMemo(() => {
    const stackedMax = mode === 'stacked'
      ? Array.from({ length: count }, (_, i) => rows.reduce((sum, row) => sum + (row.points[i]?.value ?? 0), 0))
      : rows.flatMap(row => row.points.map(pt => pt.value))
    return Math.max(1, reference ?? 0, ...stackedMax)
  }, [mode, count, rows, reference])

  const minimum = useMemo(() => Math.min(0, ...rows.flatMap(row => row.points.map(pt => pt.value))), [rows])
  const span = Math.max(1e-6, maximum - minimum)

  const handlePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (ctx.disabled || points.length === 0)
      return
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0)
      return
    const idx = Math.max(0, Math.min(count - 1, Math.floor(((event.clientX - bounds.left) / bounds.width) * count)))
    ctx.select(idx)
  }

  const pointTitle = (pt: MotionMetricPoint): string => `${pt.label}: ${ctx.format(pt.value)}`
  const barHeight = (val: number): number => Math.max(0, (val / maximum) * 116)
  const xFor = (i: number): number => count <= 1 ? 300 : 12 + (i / (count - 1)) * 576
  const yFor = (val: number): number => 130 - ((val - minimum) / span) * 114

  const isSpecial = mode === 'step' || mode === 'striped' || mode === 'pixel' || mode === 'signal'
  const isBarMode = mode === 'bar' || mode === 'dual' || mode === 'stacked'

  return (
    <figure className={cn('tx-mm-plot', `tx-mm-plot--${mode}`)}>
      {rows.length > 1 && (
        <div className="tx-mm-legend">
          {rows.map(row => (
            <span key={row.id}>
              <i style={{ background: row.color }} />
              {row.label}
            </span>
          ))}
        </div>
      )}
      {points.length > 0
        ? (
            <div className="tx-mm-plot__canvas" onPointerMove={handlePointer}>
              <svg
                viewBox="0 0 600 148"
                style={{ height: `${height}px` } as CSSProperties}
                role="img"
                aria-label={rows.map(row => row.label).join(', ')}
              >
                <defs>
                  <pattern id={patternId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="8" stroke="currentColor" strokeWidth="2" />
                  </pattern>
                </defs>
                {[20, 65, 110].map(y => (
                  <line key={y} x1="0" y1={y} x2="600" y2={y} className="tx-mm-plot__grid" />
                ))}

                {isSpecial && points.map((point, i) => {
                  const slotW = 600 / count
                  const h = barHeight(point.value)
                  return (
                    <g key={`${point.label}-${i}`} className={cn(i === index && 'is-selected')}>
                      {mode === 'pixel'
                        ? Array.from({ length: Math.max(0, Math.round(h / 5) * 4) }, (_, idx) => {
                            const col = idx % 4
                            const rowIdx = Math.floor(idx / 4) + 1
                            return (
                              <rect
                                key={idx}
                                x={i * slotW + col * ((slotW - 8) / 4)}
                                y={130 - rowIdx * 5}
                                width={Math.max(1, (slotW - 8) / 4 - 2)}
                                height="3"
                                fill={rows[0]?.color}
                                opacity={0.3 + rowIdx / 30}
                              >
                                <title>{pointTitle(point)}</title>
                              </rect>
                            )
                          })
                        : (
                            <>
                              <rect
                                x={i * slotW + 4}
                                y={130 - h}
                                width={Math.max(1, slotW - 8)}
                                height={h}
                                rx="4"
                                fill={
                                  mode === 'step'
                                    ? 'var(--tx-fill-color-dark, #dcdfe6)'
                                    : mode === 'signal'
                                      ? toneColor(point.tone, 0)
                                      : i === index
                                        ? rows[0]?.color
                                        : 'var(--tx-fill-color, #f0f2f5)'
                                }
                              />
                              {mode === 'step' && (
                                <rect
                                  x={i * slotW + 4}
                                  y={130 - h}
                                  width={Math.max(1, slotW - 8)}
                                  height="4"
                                  fill={rows[0]?.color}
                                />
                              )}
                              {mode === 'striped' && (
                                <rect
                                  x={i * slotW + 4}
                                  y={130 - h}
                                  width={Math.max(1, slotW - 8)}
                                  height={h}
                                  rx="4"
                                  fill={`url(#${patternId})`}
                                  opacity="0.25"
                                />
                              )}
                            </>
                          )}
                    </g>
                  )
                })}

                {!isSpecial && isBarMode && Array.from({ length: count }, (_, i) => {
                  const slotW = 600 / count
                  const innerW = Math.max(4, slotW - 10)
                  if (mode === 'stacked') {
                    let accY = 130
                    return (
                      <g key={i}>
                        {rows.map((row) => {
                          const val = row.points[i]?.value ?? 0
                          const h = barHeight(val)
                          accY -= h
                          return (
                            <rect
                              key={row.id}
                              x={i * slotW + 5}
                              y={accY}
                              width={innerW}
                              height={h}
                              rx="3"
                              fill={row.color}
                              opacity={i === index ? 1 : 0.78}
                            />
                          )
                        })}
                      </g>
                    )
                  }
                  const barW = Math.max(2, (innerW - (rows.length - 1) * 3) / Math.max(1, rows.length))
                  return (
                    <g key={i}>
                      {rows.map((row, rIdx) => {
                        const val = row.points[i]?.value ?? 0
                        const h = barHeight(val)
                        return (
                          <rect
                            key={row.id}
                            x={i * slotW + 5 + rIdx * (barW + 3)}
                            y={130 - h}
                            width={barW}
                            height={h}
                            rx="4"
                            fill={row.color}
                            opacity={i === index ? 1 : 0.76}
                          />
                        )
                      })}
                    </g>
                  )
                })}

                {!isSpecial && !isBarMode && rows.map((row) => {
                  if (row.points.length === 0)
                    return null
                  const linePath = row.points
                    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(pt.value).toFixed(1)}`)
                    .join(' ')
                  const areaPath = `${linePath} L ${xFor(row.points.length - 1).toFixed(1)} 130 L ${xFor(0).toFixed(1)} 130 Z`
                  const activePt = row.points[index]
                  return (
                    <g key={row.id}>
                      {mode === 'area' && (
                        <path d={areaPath} fill={row.color} fillOpacity="0.16" />
                      )}
                      <path d={linePath} fill="none" stroke={row.color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                      {count < 8 && row.points.map((pt, i) => (
                        <circle key={i} cx={xFor(i)} cy={yFor(pt.value)} r="3" fill={row.color} />
                      ))}
                      {activePt && (
                        <circle cx={xFor(index)} cy={yFor(activePt.value)} r="5" fill={row.color} />
                      )}
                    </g>
                  )
                })}

                {!isSpecial && (
                  <line
                    x1={isBarMode ? (index + 0.5) * (600 / count) : xFor(index)}
                    y1="14"
                    x2={isBarMode ? (index + 0.5) * (600 / count) : xFor(index)}
                    y2="132"
                    stroke="var(--tx-text-color-regular, #606266)"
                    strokeDasharray="4 4"
                  />
                )}

                {reference !== undefined && (
                  <line
                    x1="0"
                    y1={isSpecial || isBarMode ? 130 - barHeight(reference) : yFor(reference)}
                    x2="600"
                    y2={isSpecial || isBarMode ? 130 - barHeight(reference) : yFor(reference)}
                    stroke="var(--tx-color-warning, #e6a23c)"
                    strokeDasharray="4 4"
                  />
                )}
              </svg>
              <output
                className="tx-mm-plot__tooltip"
                style={{ left: `${Math.max(12, Math.min(88, ((index + 0.5) / count) * 100))}%` }}
              >
                <span>{points[index]?.label}</span>
                {rows.map(row => (
                  <span key={row.id}>
                    {row.label}
                    :
                    {' '}
                    {ctx.format(row.points[index]?.value, row.unit)}
                  </span>
                ))}
              </output>
            </div>
          )
        : <p className="tx-mm-empty">{ctx.labels.empty}</p>}

      <div className="tx-mm-plot__ticks">
        <span>{points[0]?.label}</span>
        {reference !== undefined && (
          <span>
            {ctx.labels.average}
            {' '}
            {ctx.format(reference)}
          </span>
        )}
        <span>{points[points.length - 1]?.label}</span>
      </div>

      {points.length > 0 && scrubber && (
        <TxSlider
          value={index}
          min={0}
          max={Math.max(0, count - 1)}
          ariaLabel={ctx.labels.scrubber}
          disabled={ctx.disabled}
          showTooltip={false}
          onChange={v => ctx.select(v)}
        />
      )}
    </figure>
  )
}

export function MetricGroup({
  group,
  select = false,
  children,
}: {
  group: MotionMetricGroup
  select?: boolean
  children: (group: MotionMetricGroup) => ReactNode
}) {
  const ctx = useMetricContext()
  const [localPeriod, setLocalPeriod] = useState<string | undefined>(undefined)
  const period = group.period ?? localPeriod ?? group.periods?.[0]?.value ?? ''
  const current = useMemo<MotionMetricGroup>(
    () => ({
      ...group,
      ...group.periods?.find(option => option.value === period)?.data,
    }),
    [group, period],
  )

  const choose = (val: string) => {
    if (ctx.disabled)
      return
    setLocalPeriod(val)
    ctx.filterGroup(group.id, val)
  }

  return (
    <section className="tx-mm-section">
      {group.periods?.length
        ? (
            <div className="tx-mm-filters">
              {select
                ? (
                    <select
                      value={period}
                      aria-label={`${group.label}: ${ctx.labels.period}`}
                      disabled={ctx.disabled}
                      onChange={e => choose(e.target.value)}
                    >
                      {group.periods.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  )
                : (
                    <div className="tx-mm-periods" role="group" aria-label={`${group.label}: ${ctx.labels.period}`}>
                      {group.periods.map(option => (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={option.value === period}
                          disabled={ctx.disabled}
                          onClick={() => choose(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  )}
            </div>
          )
        : null}
      {children(current)}
    </section>
  )
}
