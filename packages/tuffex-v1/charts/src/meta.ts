import { defineTxVerticalComponentMeta, defineTxVerticalPackageMeta } from '@talex-touch/tuffex-v1-machines'

export const TX_V1_SPARK_CHART_META = defineTxVerticalComponentMeta({
  name: 'TxV1SparkChart',
  tagName: 'tx-v1-spark-chart',
  vertical: 'charts',
  packageName: '@talex-touch/tuffex-v1-charts',
  category: 'charts',
  surfaceRole: 'content',
  parts: ['root', 'svg', 'area', 'line', 'dot'],
  description: 'Pure SVG sparkline chart with optional area fill, dot markers, and semantic --tx-* color tokens.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_BAR_CHART_META = defineTxVerticalComponentMeta({
  name: 'TxV1BarChart',
  tagName: 'tx-v1-bar-chart',
  vertical: 'charts',
  packageName: '@talex-touch/tuffex-v1-charts',
  category: 'charts',
  surfaceRole: 'content',
  parts: ['root', 'svg', 'grid', 'bar', 'value', 'label'],
  description: 'Pure SVG interactive bar chart with keyboard selection, semantic tone per datum, and zero charting runtime deps.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_CHARTS_COMPONENT_META = Object.freeze([
  TX_V1_SPARK_CHART_META,
  TX_V1_BAR_CHART_META,
])

export const TX_V1_CHARTS_PACKAGE_META = defineTxVerticalPackageMeta({
  id: 'charts',
  packageName: '@talex-touch/tuffex-v1-charts',
  layer: 2,
  version: '1.0.0-alpha.0',
  license: 'MIT',
  description: 'Pure SVG zero-heavy-dependency sparkline and bar chart primitives themed via --tx-* CSS tokens.',
  dependencies: [
    '@talex-touch/tuffex-v1-machines',
    '@talex-touch/tuffex-v1-vue',
  ],
  components: TX_V1_CHARTS_COMPONENT_META,
})
