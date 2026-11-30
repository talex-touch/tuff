import type {
  MetricCardAxisTick,
  MetricCardBand,
  MetricCardCallout,
  MetricCardChart,
  MetricCardChartCurve,
  MetricCardChartType,
  MetricCardDelta,
  MetricCardDeltaDirection,
  MetricCardDeltaTone,
  MetricCardEmits,
  MetricCardEventMarker,
  MetricCardHoverPayload,
  MetricCardPoint,
  MetricCardProps,
  MetricCardReferenceLine,
  MetricCardScopeLegend,
  MetricCardSize,
  MetricCardTone,
  MetricCardWindow,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxMetricCard from './src/TxMetricCard.vue'

/**
 * TxMetricCard — a horizontal split telemetry card pairing a hero metric,
 * baseline delta pill, and summary footnote with an annotated inline micro-chart.
 *
 * @public
 */
const MetricCard = withInstall(TxMetricCard)

export { MetricCard, TxMetricCard }
export { buildChartGeometry, nearestPointIndex } from './src/geometry'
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
  MetricCardEmits,
  MetricCardEventMarker,
  MetricCardHoverPayload,
  MetricCardPoint,
  MetricCardProps,
  MetricCardReferenceLine,
  MetricCardScopeLegend,
  MetricCardSize,
  MetricCardTone,
  MetricCardWindow,
}
export type TxMetricCardInstance = InstanceType<typeof TxMetricCard>

export default MetricCard
