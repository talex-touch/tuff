// Adapted from Amicro (MIT). Copyright (c) 2026 SYED  SUBHAN UDDIN.
import { createContext, useContext } from 'react'

export const MOTION_METRIC_CATALOG = [
  'm-cache-bandwidth',
  'm-net-matrix',
  'm-progress-piano',
  'm-server-step',
  'm-overview-scrubber',
  'm-sales-dual',
  'm-sales-arc',
  'm-sales-radial-dash',
  'm-credit-barcode',
  'm-mono-stock',
  'm-users-pill',
  'm-views-wave',
  'm-mono-heatmap',
  'm-timer-prep',
  'm-noise-level',
] as const

export const MOTION_METRIC_COMPOSITES = [
  'animated-metric-card',
  'budget',
  'cache-stats-card',
  'course-progress-card',
  'credit-score-cards',
  'feedback-card',
  'finance-dashboard',
  'growth',
  'growth-calendar',
  'health-cards',
  'marketing-cards',
  'network-telemetry',
  'noise-cards',
  'overview-chart',
  'progress-indicator',
  'prompts-card',
  'real-time-alerts',
  'running-stats-card',
  'sales-dashboard',
  'sales-overview',
  'savings-cards',
  'server-performance',
  'status-cards',
  'stock-chart-card',
  'system-metrics-card',
  'timer-card',
  'user-metrics',
  'users-chart-card',
  'visitors-chart-card',
] as const

export const MOTION_METRIC_INTERACTIONS = [
  'cacheable-bandwidth-cost',
  'sales-analytics-dual-bars',
  'sales-target-segmented-arc',
  'sales-overview-radial-dashboard',
  'users-growth-pill-progress',
  'overview-bar-scrubber-card',
  'network-telemetry-matrix',
  'progress-indicator-piano',
  'server-performance-step-bars',
  'credit-score-barcode-meter',
  'views-hourly-wave-chart',
  'timer-preparation-segmented',
  'noise-decibel-level',
  'mono-stock',
  'mono-revenue',
  'mono-credit',
  'mono-wallet',
  'mono-savings',
  'mono-heatmap',
  'mono-activity-ring',
  'mono-users',
  'mono-kfactor',
  'mono-latency',
  'mono-bandwidth',
  'mono-server',
  'mono-progress',
  'mono-radar',
  'mono-timer-arc',
  'mono-timer-ring',
] as const

export const MOTION_METRIC_VARIANTS = [
  ...MOTION_METRIC_CATALOG,
  ...MOTION_METRIC_COMPOSITES,
  ...MOTION_METRIC_INTERACTIONS,
] as const

export type MotionMetricVariant = typeof MOTION_METRIC_VARIANTS[number]
export type MotionMetricInteraction = typeof MOTION_METRIC_INTERACTIONS[number]
export type MotionMetricTone = 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'neutral'

export interface MotionMetricPoint {
  label: string
  value: number
  description?: string
  level?: number
  tone?: MotionMetricTone
}

export interface MotionMetricSeries {
  id: string
  label: string
  points: MotionMetricPoint[]
  unit?: string
  tone?: MotionMetricTone
}

export interface MotionMetricReadout {
  id: string
  label: string
  value: number | string
  unit?: string
  previous?: number
  target?: number
  description?: string
  status?: string
  tone?: MotionMetricTone
  grade?: string
}

export interface MotionMetricCell {
  id: string
  label: string
  value: number
  description?: string
  selected?: boolean
}

export interface MotionMetricGroup {
  id: string
  label: string
  value?: number
  target?: number
  unit?: string
  columns?: number
  cells?: MotionMetricCell[]
  metrics?: MotionMetricReadout[]
  period?: string
  periods?: MotionMetricPeriod[]
  series?: MotionMetricSeries[]
}

export interface MotionMetricStep {
  id: string
  label: string
  value: number
  status?: string
}

export interface MotionMetricProfile {
  id: string
  name: string
  initials?: string
  status: string
  detail?: string
  value?: number | string
  segments?: MotionMetricPoint[]
  flight?: {
    label: string
    from: string
    to: string
    departure: string
    arrival: string
    progress: number
  }
}

export interface MotionMetricMessage {
  id: string
  author: string
  text: string
  time?: string
}

export interface MotionMetricData {
  title?: string
  description?: string
  value?: number
  target?: number
  min?: number
  max?: number
  unit?: string
  previous?: number
  rank?: string
  status?: string
  remaining?: number
  total?: number
  threshold?: number
  columns?: number
  metrics?: MotionMetricReadout[]
  series?: MotionMetricSeries[]
  groups?: MotionMetricGroup[]
  cells?: MotionMetricCell[]
  weekdays?: string[]
  steps?: MotionMetricStep[]
  profiles?: MotionMetricProfile[]
  messages?: MotionMetricMessage[]
}

export interface MotionMetricPeriod {
  value: string
  label: string
  data: MotionMetricData
}

export interface MotionMetricLabels {
  period: string
  empty: string
  details: string
  share: string
  more: string
  scrubber: string
  current: string
  target: string
  remaining: string
  low: string
  high: string
  minimum: string
  maximum: string
  threshold: string
  start: string
  pause: string
  message: string
  send: string
  all: string
  resume: string
  analysis: string
  average: string
}

export const MOTION_METRIC_DEFAULT_LABELS: MotionMetricLabels = {
  period: 'Period',
  empty: 'No data for this period',
  details: 'View details',
  share: 'Share',
  more: 'More actions',
  scrubber: 'Select a data point',
  current: 'Current',
  target: 'Target',
  remaining: 'Remaining',
  low: 'Low',
  high: 'High',
  minimum: 'Minimum',
  maximum: 'Maximum',
  threshold: 'Threshold',
  start: 'Start',
  pause: 'Pause',
  message: 'Message',
  send: 'Send',
  all: 'See all',
  resume: 'Resume',
  analysis: 'Analysis',
  average: 'Average',
}

export const MOTION_METRIC_SOURCE_MAP = [
  { name: 'AnimatedMetricCard', source: 'src/components/metrics/AnimatedMetricCard.tsx:12-1147', variants: ['animated-metric-card'], interactions: MOTION_METRIC_INTERACTIONS, catalog: ['m-cache-bandwidth', 'm-net-matrix', 'm-progress-piano', 'm-server-step', 'm-overview-scrubber', 'm-sales-dual', 'm-sales-arc', 'm-sales-radial-dash', 'm-credit-barcode', 'm-mono-stock', 'm-users-pill', 'm-views-wave', 'm-mono-heatmap', 'm-timer-prep', 'm-noise-level'] },
  { name: 'Budget', source: 'src/components/metrics/Budget.tsx:1-37', variants: ['budget'], catalog: [] },
  { name: 'CacheStatsCard', source: 'src/components/metrics/CacheStatsCard.tsx:3-95', variants: ['cache-stats-card', 'cacheable-bandwidth-cost'], catalog: ['m-cache-bandwidth'] },
  { name: 'CourseProgressCard', source: 'src/components/metrics/CourseProgressCard.tsx:3-91', variants: ['course-progress-card'], catalog: [] },
  { name: 'CreditScoreCards', source: 'src/components/metrics/CreditScoreCards.tsx:10-148', variants: ['credit-score-cards'], catalog: [] },
  { name: 'FeedbackCard', source: 'src/components/metrics/FeedbackCard.tsx:3-78', variants: ['feedback-card'], catalog: [] },
  { name: 'FinanceDashboard', source: 'src/components/metrics/FinanceDashboard.tsx:3-181', variants: ['finance-dashboard'], catalog: ['m-credit-barcode'] },
  { name: 'Growth', source: 'src/components/metrics/Growth.tsx:3-47', variants: ['growth'], catalog: [] },
  { name: 'GrowthCalendar', source: 'src/components/metrics/GrowthCalendar.tsx:3-106', variants: ['growth-calendar', 'users-growth-pill-progress'], catalog: ['m-users-pill'] },
  { name: 'HealthCards', source: 'src/components/metrics/HealthCards.tsx:26-333', variants: ['health-cards'], catalog: [] },
  { name: 'MarketingCards', source: 'src/components/metrics/MarketingCards.tsx:3-76', variants: ['marketing-cards'], catalog: [] },
  { name: 'NetworkTelemetry', source: 'src/components/metrics/NetworkTelemetry.tsx:3-78', variants: ['network-telemetry', 'network-telemetry-matrix'], catalog: ['m-net-matrix'] },
  { name: 'NoiseCards', source: 'src/components/metrics/NoiseCards.tsx:1-67', variants: ['noise-cards', 'noise-decibel-level'], catalog: ['m-noise-level'] },
  { name: 'OverviewChart', source: 'src/components/metrics/OverviewChart.tsx:3-73', variants: ['overview-chart', 'overview-bar-scrubber-card'], catalog: ['m-overview-scrubber'] },
  { name: 'ProgressIndicator', source: 'src/components/metrics/ProgressIndicator.tsx:3-39', variants: ['progress-indicator', 'progress-indicator-piano'], catalog: ['m-progress-piano'] },
  { name: 'PromptsCard', source: 'src/components/metrics/PromptsCard.tsx:1-25', variants: ['prompts-card'], catalog: [] },
  { name: 'RealTimeAlerts', source: 'src/components/metrics/RealTimeAlerts.tsx:1-69', variants: ['real-time-alerts'], catalog: [] },
  { name: 'RunningStatsCard', source: 'src/components/metrics/RunningStatsCard.tsx:1-60', variants: ['running-stats-card'], catalog: [] },
  { name: 'SalesDashboard', source: 'src/components/metrics/SalesDashboard.tsx:3-190', variants: ['sales-dashboard', 'sales-analytics-dual-bars', 'sales-target-segmented-arc'], catalog: ['m-sales-dual', 'm-sales-arc'] },
  { name: 'SalesOverview', source: 'src/components/metrics/SalesOverview.tsx:3-68', variants: ['sales-overview', 'sales-overview-radial-dashboard'], catalog: ['m-sales-radial-dash'] },
  { name: 'SavingsCards', source: 'src/components/metrics/SavingsCards.tsx:14-142', variants: ['savings-cards'], catalog: [] },
  { name: 'ServerPerformance', source: 'src/components/metrics/ServerPerformance.tsx:3-26', variants: ['server-performance', 'server-performance-step-bars'], catalog: ['m-server-step'] },
  { name: 'StatusCards', source: 'src/components/metrics/StatusCards.tsx:3-179', variants: ['status-cards'], catalog: [] },
  { name: 'StockChartCard', source: 'src/components/metrics/StockChartCard.tsx:27-139', variants: ['stock-chart-card', 'mono-stock'], catalog: ['m-mono-stock'] },
  { name: 'SystemMetricsCard', source: 'src/components/metrics/SystemMetricsCard.tsx:3-107', variants: ['system-metrics-card'], catalog: [] },
  { name: 'TimerCard', source: 'src/components/metrics/TimerCard.tsx:3-41', variants: ['timer-card', 'timer-preparation-segmented'], catalog: ['m-timer-prep'] },
  { name: 'UserMetrics', source: 'src/components/metrics/UserMetrics.tsx:3-133', variants: ['user-metrics', 'views-hourly-wave-chart'], catalog: ['m-views-wave'] },
  { name: 'UsersChartCard', source: 'src/components/metrics/UsersChartCard.tsx:22-116', variants: ['users-chart-card'], catalog: [] },
  { name: 'VisitorsChartCard', source: 'src/components/metrics/VisitorsChartCard.tsx:41-170', variants: ['visitors-chart-card'], catalog: [] },
] as const

export interface MetricContextValue {
  data: MotionMetricData
  labels: MotionMetricLabels
  active: boolean
  disabled: boolean
  index: number
  value: number | undefined
  range: [number, number]
  running: boolean
  message: string
  format: (value: number | string | undefined, unit?: string) => string
  select: (index: number, id?: string) => void
  setValue: (value: number) => void
  setRange: (value: [number, number]) => void
  setRunning: (value: boolean) => void
  setMessage: (value: string) => void
  action: (value: string) => void
  filterGroup: (groupId: string, period: string) => void
  send: () => void
}

export const MetricContext = createContext<MetricContextValue | null>(null)

export function useMetricContext(): MetricContextValue {
  const ctx = useContext(MetricContext)
  if (!ctx)
    throw new Error('Metric presentation requires TxMotionMetric')
  return ctx
}

export function ratio(value: number | undefined, target = 100, min = 0): number {
  if (value === undefined || !Number.isFinite(value) || target <= min)
    return 0
  return Math.max(0, Math.min(1, (value - min) / (target - min)))
}

export function toneColor(tone?: MotionMetricTone, index = 0): string {
  if (tone === 'neutral')
    return 'var(--tx-text-color-primary, #1f2329)'
  if (tone)
    return `var(--tx-color-${tone}, #409eff)`
  return `var(--tx-chart-categorical-${(index % 6) + 1}, var(--tx-color-primary, #409eff))`
}

export const catalogKinds: Partial<Record<MotionMetricVariant, string>> = {
  'm-cache-bandwidth': 'cacheable-bandwidth-cost',
  'm-net-matrix': 'network-telemetry-matrix',
  'm-progress-piano': 'progress-indicator-piano',
  'm-server-step': 'server-performance-step-bars',
  'm-overview-scrubber': 'overview-bar-scrubber-card',
  'm-sales-dual': 'sales-analytics-dual-bars',
  'm-sales-arc': 'sales-target-segmented-arc',
  'm-sales-radial-dash': 'sales-overview-radial-dashboard',
  'm-credit-barcode': 'credit-score-barcode-meter',
  'm-mono-stock': 'mono-stock',
  'm-users-pill': 'users-growth-pill-progress',
  'm-views-wave': 'views-hourly-wave-chart',
  'm-mono-heatmap': 'mono-heatmap',
  'm-timer-prep': 'timer-preparation-segmented',
  'm-noise-level': 'noise-decibel-level',
}
