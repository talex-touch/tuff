import type { HTMLAttributes, ReactNode } from 'react'
import type {
  MetricContextValue,
  MotionMetricCell,
  MotionMetricData,
  MotionMetricGroup,
  MotionMetricInteraction,
  MotionMetricLabels,
  MotionMetricMessage,
  MotionMetricPeriod,
  MotionMetricPoint,
  MotionMetricProfile,
  MotionMetricReadout,
  MotionMetricSeries,
  MotionMetricStep,
  MotionMetricTone,
  MotionMetricVariant,
} from './motion-metric/types'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { useMotionActivity } from './_shared'
import {
  AudienceMetrics,
  FinanceMetrics,
  InfrastructureMetrics,
  MonoMetrics,
  PersonalMetrics,
} from './motion-metric/families'
import {
  catalogKinds,
  MetricContext,
  MOTION_METRIC_CATALOG,
  MOTION_METRIC_COMPOSITES,
  MOTION_METRIC_DEFAULT_LABELS,
  MOTION_METRIC_INTERACTIONS,
  MOTION_METRIC_SOURCE_MAP,
  MOTION_METRIC_VARIANTS,
} from './motion-metric/types'

export {
  MOTION_METRIC_CATALOG,
  MOTION_METRIC_COMPOSITES,
  MOTION_METRIC_DEFAULT_LABELS,
  MOTION_METRIC_INTERACTIONS,
  MOTION_METRIC_SOURCE_MAP,
  MOTION_METRIC_VARIANTS,
}

export type {
  MotionMetricCell,
  MotionMetricData,
  MotionMetricGroup,
  MotionMetricInteraction,
  MotionMetricLabels,
  MotionMetricMessage,
  MotionMetricPeriod,
  MotionMetricPoint,
  MotionMetricProfile,
  MotionMetricReadout,
  MotionMetricSeries,
  MotionMetricStep,
  MotionMetricTone,
  MotionMetricVariant,
}

export interface TxMotionMetricProps extends Omit<HTMLAttributes<HTMLElement>, 'onSelect' | 'children'> {
  variant?: MotionMetricVariant
  interaction?: MotionMetricInteraction
  data?: MotionMetricData
  series?: MotionMetricSeries[]
  metrics?: MotionMetricReadout[]
  status?: string
  period?: string
  periods?: MotionMetricPeriod[]
  filterStyle?: 'pills' | 'select'
  activeIndex?: number
  value?: number
  modelValue?: number
  range?: [number, number]
  running?: boolean
  message?: string
  disabled?: boolean
  animated?: boolean
  size?: 'xs' | 'sm' | 'md' | 'lg'
  labels?: Partial<MotionMetricLabels>
  formatValue?: (value: number | string, unit?: string) => string
  renderHeader?: (data: MotionMetricData) => ReactNode
  avatar?: ReactNode
  renderPreview?: (data: MotionMetricData) => ReactNode
  renderFooter?: (data: MotionMetricData) => ReactNode
  onPeriodChange?: (value: string) => void
  onActiveIndexChange?: (value: number) => void
  onValueChange?: (value: number) => void
  onRangeChange?: (value: [number, number]) => void
  onRunningChange?: (value: boolean) => void
  onMessageChange?: (value: string) => void
  onSelect?: (value: { id: string, index: number }) => void
  onFilter?: (value: { groupId: string, period: string }) => void
  onAction?: (value: string) => void
  onSend?: (value: string) => void
}

export type MotionMetricProps = TxMotionMetricProps

const INFRASTRUCTURE_KINDS = new Set([
  'cacheable-bandwidth-cost',
  'cache-stats-card',
  'network-telemetry-matrix',
  'network-telemetry',
  'progress-indicator-piano',
  'progress-indicator',
  'server-performance-step-bars',
  'server-performance',
  'budget',
  'growth',
  'prompts-card',
  'real-time-alerts',
  'system-metrics-card',
])

const FINANCE_KINDS = new Set([
  'overview-bar-scrubber-card',
  'overview-chart',
  'sales-analytics-dual-bars',
  'sales-target-segmented-arc',
  'sales-overview-radial-dashboard',
  'sales-overview',
  'credit-score-barcode-meter',
  'stock-chart-card',
  'mono-stock',
  'sales-dashboard',
  'credit-score-cards',
  'finance-dashboard',
  'savings-cards',
])

const AUDIENCE_KINDS = new Set([
  'users-growth-pill-progress',
  'growth-calendar',
  'mono-heatmap',
  'views-hourly-wave-chart',
  'user-metrics',
  'users-chart-card',
  'visitors-chart-card',
  'marketing-cards',
])

const SELECT_DEFAULT_KINDS = new Set([
  'credit-score-barcode-meter',
  'finance-dashboard',
  'marketing-cards',
  'overview-chart',
  'growth-calendar',
])

export const TxMotionMetric = forwardRef<HTMLElement, TxMotionMetricProps>((
  {
    variant = 'm-progress-piano',
    interaction,
    data: dataProp,
    series: seriesProp,
    metrics: metricsProp,
    status: statusProp,
    period: periodProp,
    periods,
    filterStyle,
    activeIndex: activeIndexProp,
    value: valueProp,
    modelValue,
    range: rangeProp,
    running: runningProp,
    message: messageProp,
    disabled = false,
    animated = true,
    size = 'md',
    labels: labelsProp,
    formatValue,
    renderHeader,
    avatar,
    renderPreview,
    renderFooter,
    onPeriodChange,
    onActiveIndexChange,
    onValueChange,
    onRangeChange,
    onRunningChange,
    onMessageChange,
    onSelect,
    onFilter,
    onAction,
    onSend,
    className,
    style,
    ...rest
  },
  forwardedRef,
) => {
  const internalRef = useRef<HTMLElement | null>(null)
  const headingId = useId()
  const { active } = useMotionActivity(internalRef, animated)

  const [localPeriod, setLocalPeriod] = useState<string | undefined>(undefined)
  const [localIndex, setLocalIndex] = useState(0)
  const [localValue, setLocalValue] = useState<number | undefined>(undefined)
  const [localRange, setLocalRange] = useState<[number, number] | undefined>(undefined)
  const [localRunning, setLocalRunning] = useState(false)
  const [localMessage, setLocalMessage] = useState('')

  const controlledValue = valueProp ?? modelValue
  const labels = useMemo<MotionMetricLabels>(() => ({
    ...MOTION_METRIC_DEFAULT_LABELS,
    ...labelsProp,
  }), [labelsProp])

  const kind = variant === 'animated-metric-card'
    ? (interaction ?? 'progress-indicator-piano')
    : (catalogKinds[variant] ?? variant)

  const period = periodProp ?? localPeriod ?? periods?.[0]?.value ?? ''

  const data = useMemo<MotionMetricData>(() => {
    const selected = periods?.find(option => option.value === period)?.data
    const merged: MotionMetricData = { ...dataProp, ...selected }
    return {
      ...merged,
      value: kind === 'real-time-alerts' ? merged.value : (controlledValue ?? localValue ?? merged.value),
      threshold: kind === 'real-time-alerts' ? (controlledValue ?? localValue ?? merged.threshold) : merged.threshold,
      series: seriesProp ?? merged.series,
      metrics: metricsProp ?? merged.metrics,
      status: statusProp ?? merged.status,
    }
  }, [periods, period, dataProp, kind, controlledValue, localValue, seriesProp, metricsProp, statusProp])

  const index = activeIndexProp ?? localIndex
  const currentValue = controlledValue ?? localValue ?? (kind === 'real-time-alerts' ? data.threshold : data.value)
  const currentRange: [number, number] = rangeProp ?? localRange ?? [data.min ?? 30, data.max ?? 120]
  const currentRunning = runningProp ?? localRunning
  const currentMessage = messageProp ?? localMessage

  const selectFilter = filterStyle === 'select' || (filterStyle === undefined && SELECT_DEFAULT_KINDS.has(kind))
  const hasData = data.value !== undefined
    || Boolean(
      data.metrics?.length
      || data.series?.length
      || data.groups?.length
      || data.cells?.length
      || data.steps?.length
      || data.profiles?.length
      || data.messages?.length
      || data.remaining !== undefined,
    )

  useEffect(() => {
    setLocalIndex(0)
    setLocalValue(undefined)
    setLocalRange(undefined)
  }, [period, kind])

  const format = useCallback((val: number | string | undefined, unit?: string): string => {
    if (val === undefined)
      return '—'
    if (formatValue)
      return formatValue(val, unit)
    return `${typeof val === 'number' ? String(Number(val.toFixed(2))) : val}${unit ? ` ${unit}` : ''}`
  }, [formatValue])

  const choosePeriod = (val: string) => {
    if (disabled)
      return
    setLocalPeriod(val)
    onPeriodChange?.(val)
  }

  const contextValue = useMemo<MetricContextValue>(() => ({
    data,
    labels,
    active,
    disabled,
    index,
    value: currentValue,
    range: currentRange,
    running: currentRunning,
    message: currentMessage,
    format,
    select(nextIndex, id = '') {
      if (disabled)
        return
      setLocalIndex(nextIndex)
      onActiveIndexChange?.(nextIndex)
      onSelect?.({ id, index: nextIndex })
    },
    setValue(nextVal) {
      if (disabled)
        return
      setLocalValue(nextVal)
      onValueChange?.(nextVal)
    },
    setRange(nextRange) {
      if (disabled)
        return
      setLocalRange(nextRange)
      onRangeChange?.(nextRange)
    },
    setRunning(nextRun) {
      if (disabled)
        return
      setLocalRunning(nextRun)
      onRunningChange?.(nextRun)
    },
    setMessage(nextMsg) {
      if (disabled)
        return
      setLocalMessage(nextMsg)
      onMessageChange?.(nextMsg)
    },
    action(actionName) {
      if (!disabled)
        onAction?.(actionName)
    },
    filterGroup(groupId, groupPeriod) {
      if (!disabled)
        onFilter?.({ groupId, period: groupPeriod })
    },
    send() {
      if (!disabled && currentMessage.trim())
        onSend?.(currentMessage.trim())
    },
  }), [
    data,
    labels,
    active,
    disabled,
    index,
    currentValue,
    currentRange,
    currentRunning,
    currentMessage,
    format,
    onActiveIndexChange,
    onSelect,
    onValueChange,
    onRangeChange,
    onRunningChange,
    onMessageChange,
    onAction,
    onFilter,
    onSend,
  ])

  const setRefs = (el: HTMLElement | null) => {
    internalRef.current = el
    if (typeof forwardedRef === 'function')
      forwardedRef(el)
    else if (forwardedRef)
      forwardedRef.current = el
  }

  const renderFamily = () => {
    if (INFRASTRUCTURE_KINDS.has(kind))
      return <InfrastructureMetrics kind={kind} />
    if (FINANCE_KINDS.has(kind))
      return <FinanceMetrics kind={kind} />
    if (AUDIENCE_KINDS.has(kind))
      return <AudienceMetrics kind={kind} />
    if (kind.startsWith('mono-'))
      return <MonoMetrics kind={kind} />
    return <PersonalMetrics kind={kind} preview={renderPreview?.(data)} />
  }

  return (
    <MetricContext.Provider value={contextValue}>
      <article
        ref={setRefs}
        className={cn(
          'tx-motion-metric',
          `tx-motion-metric--${size}`,
          active && 'is-active',
          disabled && 'is-disabled',
          kind.startsWith('mono-') && 'is-monochrome',
          className,
        )}
        style={style}
        data-variant={variant}
        data-interaction={kind}
        aria-labelledby={renderHeader ? undefined : headingId}
        aria-label={renderHeader ? (data.title ?? variant) : undefined}
        {...rest}
      >
        <header className="tx-mm-header">
          {renderHeader
            ? renderHeader(data)
            : (
                <div>
                  <h2 id={headingId}>{data.title ?? variant}</h2>
                  {data.description && kind !== 'feedback-card' && <p>{data.description}</p>}
                </div>
              )}
          {avatar}
        </header>

        {periods?.length
          ? (
              <div className="tx-mm-filters">
                {selectFilter
                  ? (
                      <select
                        value={period}
                        aria-label={labels.period}
                        disabled={disabled}
                        onChange={e => choosePeriod(e.target.value)}
                      >
                        {periods.map(option => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    )
                  : (
                      <div role="group" aria-label={labels.period} className="tx-mm-periods">
                        {periods.map(option => (
                          <button
                            key={option.value}
                            type="button"
                            aria-pressed={option.value === period}
                            disabled={disabled}
                            onClick={() => choosePeriod(option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    )}
              </div>
            )
          : null}

        {data.status && (
          <div className="tx-mm-status-label" role="status">
            {data.status}
          </div>
        )}

        {hasData ? renderFamily() : <p className="tx-mm-empty">{labels.empty}</p>}

        {renderFooter && <footer>{renderFooter(data)}</footer>}
      </article>
    </MetricContext.Provider>
  )
})

TxMotionMetric.displayName = 'TxMotionMetric'
export const MotionMetric = TxMotionMetric
export default TxMotionMetric
