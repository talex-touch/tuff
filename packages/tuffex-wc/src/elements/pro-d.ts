import type { Component } from 'vue'
import TxDitherChart from '@tuffex-charts-src/charts/src/dither-chart/src/TxDitherChart.vue'
import TxBarChart from '@tuffex-charts-src/charts/src/echart/src/TxBarChart.vue'
import TxEChart from '@tuffex-charts-src/charts/src/echart/src/TxEChart.vue'
import TxFunnelChart from '@tuffex-charts-src/charts/src/echart/src/TxFunnelChart.vue'
import TxGaugeChart from '@tuffex-charts-src/charts/src/echart/src/TxGaugeChart.vue'
import TxHeatmapChart from '@tuffex-charts-src/charts/src/echart/src/TxHeatmapChart.vue'
import TxLineChart from '@tuffex-charts-src/charts/src/echart/src/TxLineChart.vue'
import TxPieChart from '@tuffex-charts-src/charts/src/echart/src/TxPieChart.vue'
import TxRadarChart from '@tuffex-charts-src/charts/src/echart/src/TxRadarChart.vue'
import TxScatterChart from '@tuffex-charts-src/charts/src/echart/src/TxScatterChart.vue'
import TxTreemapChart from '@tuffex-charts-src/charts/src/echart/src/TxTreemapChart.vue'
import TxLearningCurve from '@tuffex-charts-src/charts/src/learning-curve/src/TxLearningCurve.vue'
import TxBubbleMap from '@tuffex-charts-src/charts/src/maps/src/TxBubbleMap.vue'
import TxChoroplethMap from '@tuffex-charts-src/charts/src/maps/src/TxChoroplethMap.vue'
import TxMonoChart from '@tuffex-charts-src/charts/src/mono-chart/src/TxMonoChart.vue'
import TxSankeyChart from '@tuffex-charts-src/charts/src/sankey/src/TxSankeyChart.vue'
import TxTimeseriesChart from '@tuffex-charts-src/charts/src/timeseries/src/TxTimeseriesChart.vue'
import TxCodeEditor from '@tuffex-editors-src/code-editor/src/TxCodeEditor.vue'
import TxCodeEditorToolbar from '@tuffex-editors-src/code-editor/src/TxCodeEditorToolbar.vue'
import TxMarkdownEditor from '@tuffex-editors-src/markdown-editor/src/TxMarkdownEditor.vue'
import TxDistortionWave from '@tuffex-fx-src/distortion-wave/src/TxDistortionWave.vue'
import TxFlipOverlay from '@tuffex-fx-src/flip-overlay/src/TxFlipOverlay.vue'
import TxFloating from '@tuffex-fx-src/floating/src/TxFloating.vue'
import TxFloatingElementComponent from '@tuffex-fx-src/floating/src/TxFloatingElement.vue'
import TxMorph from '@tuffex-fx-src/morph/src/TxMorph.vue'
import TxMotionForm from '@tuffex-fx-src/motion-form/src/TxMotionForm.vue'
import TxMotionTransition from '@tuffex-fx-src/motion-transition/src/TxMotionTransition.vue'
import TxMotion from '@tuffex-fx-src/motion/src/TxMotion.vue'
import TxPhysicsMotion from '@tuffex-fx-src/physics-motion/src/TxPhysicsMotion.vue'
import TxAutoSizer from '@tuffex-src/auto-sizer/src/TxAutoSizer.vue'
import TxBaseAnchor from '@tuffex-src/base-anchor/src/TxBaseAnchor.vue'
import TxCommandPalette from '@tuffex-src/command-palette/src/TxCommandPalette.vue'
import TxDiffTable from '@tuffex-src/diff-table/src/TxDiffTable.vue'
import TxResizeBox from '@tuffex-src/resize-box/src/TxResizeBox.vue'
import TxSearchPanel from '@tuffex-src/search-panel/src/TxSearchPanel.vue'
import TxStagger from '@tuffex-src/stagger/src/TxStagger.vue'
import TxTransition from '@tuffex-src/transition/src/TxTransition.vue'
import TxTransitionFade from '@tuffex-src/transition/src/TxTransitionFade.vue'
import TxTransitionPush from '@tuffex-src/transition/src/TxTransitionPush.vue'
import TxTransitionRebound from '@tuffex-src/transition/src/TxTransitionRebound.vue'
import TxTransitionSlideFade from '@tuffex-src/transition/src/TxTransitionSlideFade.vue'
import TxTransitionSmoothSize from '@tuffex-src/transition/src/TxTransitionSmoothSize.vue'
import TxVirtualList from '@tuffex-src/virtual-list/src/TxVirtualList.vue'
import TxTerminal from '@tuffex-terminal-src/terminal/src/TxTerminal.vue'
import { coerceBoolean, coerceNumber, coerceStringOrJson, matchCandidateValue } from '../runtime/coerce'
import { createTxCustomElement } from '../runtime/factory'
import { createWcStaggerAdapter, createWcTransitionAdapter, createWcVirtualListAdapter, withWcHost } from './pro-adapters'
import '@tuffex-charts-src/charts/src/style/index.scss'

// Pro Suite tier D (JSON/property configuration + Light DOM slots): 21 modules, 44 tags.

// 1. tx-auto-sizer (auto-sizer)
const autoSizerBundle = createTxCustomElement({
  tag: 'tx-auto-sizer',
  component: TxAutoSizer,
  props: {
    as: 'string',
    innerAs: 'string',
    width: 'boolean',
    height: 'boolean',
    inline: 'boolean',
    durationMs: 'number',
    easing: 'string',
    outerClass: 'string',
    innerClass: 'string',
    rounding: 'string',
    immediate: 'boolean',
    rafBatch: 'boolean',
    observeTarget: 'string',
  },
  slots: ['default'],
  exposeMethods: ['refresh', 'flip', 'action'],
})
export const TxAutoSizerElement = autoSizerBundle.ElementClass
export const defineTxAutoSizer = autoSizerBundle.define

// 2. tx-base-anchor (base-anchor)
const baseAnchorBundle = createTxCustomElement({
  tag: 'tx-base-anchor',
  component: TxBaseAnchor,
  props: {
    modelValue: 'boolean',
    disabled: 'boolean',
    eager: 'boolean',
    placement: 'string',
    offset: 'number',
    width: 'number',
    minWidth: 'number',
    maxWidth: 'number',
    maxHeight: 'number',
    unlimitedHeight: 'boolean',
    matchReferenceWidth: 'boolean',
    referenceClass: 'string-or-json',
    virtualReference: 'json',
    disableFlip: 'boolean',
    animation: 'json',
    useCard: 'boolean',
    panelVariant: 'string',
    panelBackground: 'string',
    panelShadow: 'string',
    panelRadius: 'number',
    panelPadding: 'number',
    panelCard: 'json',
    surfaceMotionAdaptation: 'string',
    showArrow: 'boolean',
    arrowSize: 'number',
    keepAliveContent: 'boolean',
    closeOnClickOutside: 'boolean',
    closeOnEsc: 'boolean',
    toggleOnReferenceClick: 'boolean',
    hoverBridge: 'boolean',
    delayNode: 'json',
  },
  emits: ['update:modelValue', 'open', 'close', 'floating-enter', 'floating-leave'],
  slots: ['reference', 'default'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
  exposeMethods: ['close', 'toggle', 'updatePosition'],
  teleportSlots: true,
})
export const TxBaseAnchorElement = baseAnchorBundle.ElementClass
export const defineTxBaseAnchor = baseAnchorBundle.define

// 3. tx-line-chart (charts)
const lineChartBundle = createTxCustomElement({
  tag: 'tx-line-chart',
  component: TxLineChart,
  props: {
    series: 'json',
    categories: 'json',
    xAxisName: 'string',
    yAxisName: 'string',
    showLegend: 'boolean',
    grid: 'boolean',
    zoom: 'boolean',
    cooperativeWheel: 'boolean',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { series: [] },
})
export const TxLineChartElement = lineChartBundle.ElementClass
export const defineTxLineChart = lineChartBundle.define

// 4. tx-echart (charts)
const eChartBundle = createTxCustomElement({
  tag: 'tx-echart',
  component: TxEChart,
  props: {
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    update: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
    cooperativeWheel: 'boolean',
  },
  propDefaults: { option: {} },
  emits: ['ready', 'click', 'dblclick', 'mouseover', 'mouseout', 'legendselectchanged', 'datazoom'],
  suppressNativeEvents: ['click', 'dblclick', 'mouseover', 'mouseout'],
  exposeMethods: ['resize', 'redraw'],
})
export const TxEChartElement = eChartBundle.ElementClass
export const defineTxEChart = eChartBundle.define

// 5. tx-bar-chart (charts)
const barChartBundle = createTxCustomElement({
  tag: 'tx-bar-chart',
  component: TxBarChart,
  props: {
    series: 'json',
    categories: 'json',
    xAxisName: 'string',
    yAxisName: 'string',
    showLegend: 'boolean',
    grid: 'boolean',
    stacked: 'boolean',
    horizontal: 'boolean',
    barWidth: 'string-or-number',
    showLabel: 'boolean',
    zoom: 'boolean',
    cooperativeWheel: 'boolean',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { series: [] },
})
export const TxBarChartElement = barChartBundle.ElementClass
export const defineTxBarChart = barChartBundle.define

// 6. tx-pie-chart (charts)
const pieChartBundle = createTxCustomElement({
  tag: 'tx-pie-chart',
  component: TxPieChart,
  props: {
    data: 'json',
    donut: 'boolean-or-number',
    roseType: 'boolean',
    showLegend: 'boolean',
    labelPosition: 'string',
    centerLabel: 'string',
    unit: 'string',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { data: [] },
})
export const TxPieChartElement = pieChartBundle.ElementClass
export const defineTxPieChart = pieChartBundle.define

// 7. tx-funnel-chart (charts)
const funnelChartBundle = createTxCustomElement({
  tag: 'tx-funnel-chart',
  component: TxFunnelChart,
  props: {
    data: 'json',
    sort: 'string',
    gap: 'number',
    minSize: 'string',
    maxSize: 'string',
    labelPosition: 'string',
    showLabel: 'boolean',
    showLegend: 'boolean',
    unit: 'string',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { data: [] },
})
export const TxFunnelChartElement = funnelChartBundle.ElementClass
export const defineTxFunnelChart = funnelChartBundle.define

// 8. tx-radar-chart (charts)
const radarChartBundle = createTxCustomElement({
  tag: 'tx-radar-chart',
  component: TxRadarChart,
  props: {
    indicators: 'json',
    series: 'json',
    shape: 'string',
    splitNumber: 'number',
    showLegend: 'boolean',
    showAxisName: 'boolean',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { indicators: [], series: [] },
})
export const TxRadarChartElement = radarChartBundle.ElementClass
export const defineTxRadarChart = radarChartBundle.define

// 9. tx-gauge-chart (charts)
const gaugeChartBundle = createTxCustomElement({
  tag: 'tx-gauge-chart',
  component: TxGaugeChart,
  props: {
    value: 'number',
    min: 'number',
    max: 'number',
    name: 'string',
    unit: 'string',
    precision: 'number',
    progress: 'boolean',
    segments: 'number',
    color: 'string',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { value: 0 },
})
export const TxGaugeChartElement = gaugeChartBundle.ElementClass
export const defineTxGaugeChart = gaugeChartBundle.define

// 10. tx-heatmap-chart (charts)
const heatmapChartBundle = createTxCustomElement({
  tag: 'tx-heatmap-chart',
  component: TxHeatmapChart,
  props: {
    values: 'json',
    rows: 'json',
    columns: 'json',
    xAxisName: 'string',
    yAxisName: 'string',
    visualMap: 'boolean',
    min: 'number',
    max: 'number',
    showLabel: 'boolean',
    cellLabel: 'function',
    unit: 'string',
    selectable: 'boolean',
    labels: 'json',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { values: [], rows: [], columns: [] },
  emits: ['ready', 'click', 'dblclick', 'mouseover', 'mouseout', 'legendselectchanged', 'datazoom', 'select'],
  suppressNativeEvents: ['click', 'dblclick', 'mouseover', 'mouseout'],
  exposeMethods: ['clearSelection'],
})
export const TxHeatmapChartElement = heatmapChartBundle.ElementClass
export const defineTxHeatmapChart = heatmapChartBundle.define

// 11. tx-treemap-chart (charts)
const treemapChartBundle = createTxCustomElement({
  tag: 'tx-treemap-chart',
  component: TxTreemapChart,
  props: {
    data: 'json',
    maxDepth: 'number',
    showBreadcrumb: 'boolean',
    showLabel: 'boolean',
    unit: 'string',
    roam: 'boolean',
    cooperativeWheel: 'boolean',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { data: [] },
})
export const TxTreemapChartElement = treemapChartBundle.ElementClass
export const defineTxTreemapChart = treemapChartBundle.define

// 12. tx-scatter-chart (charts)
const scatterChartBundle = createTxCustomElement({
  tag: 'tx-scatter-chart',
  component: TxScatterChart,
  props: {
    series: 'json',
    xAxisName: 'string',
    yAxisName: 'string',
    symbolSize: 'number',
    showLegend: 'boolean',
    grid: 'boolean',
    xMin: 'number',
    xMax: 'number',
    yMin: 'number',
    yMax: 'number',
    zoom: 'boolean',
    cooperativeWheel: 'boolean',
    option: 'json',
    height: 'string-or-number',
    theme: 'string',
    ariaLabel: 'string',
    loading: 'boolean',
  },
  propDefaults: { series: [] },
})
export const TxScatterChartElement = scatterChartBundle.ElementClass
export const defineTxScatterChart = scatterChartBundle.define

// 13. tx-sankey-chart (charts)
const sankeyChartBundle = createTxCustomElement({
  tag: 'tx-sankey-chart',
  component: TxSankeyChart,
  props: {
    nodes: 'json',
    links: 'json',
    height: 'number',
    width: 'number',
    nodeWidth: 'number',
    nodePadding: 'number',
    showNodeValues: 'boolean-or-string',
    nodeLabelLayout: 'string',
    formatValue: 'function',
    showTooltip: 'boolean',
    defaultNodeColor: 'string',
    left: 'string-or-number',
    right: 'string-or-number',
    linkColor: 'string',
    linkOpacity: 'number',
    labels: 'json',
  },
  propDefaults: { nodes: [], links: [] },
  emits: ['nodeClick', 'linkClick'],
})
export const TxSankeyChartElement = sankeyChartBundle.ElementClass
export const defineTxSankeyChart = sankeyChartBundle.define

// 14. tx-timeseries-chart (charts)
const timeseriesChartBundle = createTxCustomElement({
  tag: 'tx-timeseries-chart',
  component: TxTimeseriesChart,
  props: {
    type: 'string',
    data: 'json',
    markers: 'json',
    thresholds: 'json',
    xAxisName: 'string',
    xAxisTickCount: 'number',
    xAxisTickFormat: 'function',
    yAxisName: 'string',
    yAxisTickCount: 'number',
    yAxisMinInterval: 'number',
    yAxisTickFormat: 'function',
    tooltipValueFormat: 'function',
    tooltipMode: 'string',
    tooltipMaxItems: 'number',
    tooltipFooter: 'string',
    tooltipBoundary: 'string-or-json',
    tooltipFollowCursor: 'string',
    incomplete: 'json',
    gradient: 'boolean',
    loading: 'boolean',
    height: 'number',
    width: 'number',
    ariaDescription: 'string',
    highlightedSeries: 'string',
    clusterLabel: 'function',
    timestampFormat: 'function',
    zoom: 'boolean',
    labels: 'json',
  },
  propDefaults: { data: [] },
  emits: ['timeRangeChange'],
})
export const TxTimeseriesChartElement = timeseriesChartBundle.ElementClass
export const defineTxTimeseriesChart = timeseriesChartBundle.define

// 15. tx-learning-curve (charts)
const learningCurveBundle = createTxCustomElement({
  tag: 'tx-learning-curve',
  component: TxLearningCurve,
  props: {
    runs: 'json',
    smoothing: 'number',
    showRaw: 'boolean',
    showBand: 'boolean',
    xType: 'string',
    zoom: 'boolean',
    highlightedRun: 'string',
    xAxisName: 'string',
    yAxisName: 'string',
    yAxisNameGap: 'number',
    xAxisTickFormat: 'function',
    yAxisTickFormat: 'function',
    stepFormat: 'function',
    tooltipValueFormat: 'function',
    height: 'number',
    width: 'number',
    ariaDescription: 'string',
    labels: 'json',
  },
  propDefaults: { runs: [] },
  emits: ['update:hiddenRuns', 'update:window'],
})
export const TxLearningCurveElement = learningCurveBundle.ElementClass
export const defineTxLearningCurve = learningCurveBundle.define

// 16. tx-mono-chart (charts)
const monoChartBundle = createTxCustomElement({
  tag: 'tx-mono-chart',
  component: TxMonoChart,
  props: {
    variant: 'string-or-json',
    data: 'json',
    width: 'number',
    height: 'number',
    title: 'string',
    ariaLabel: 'string',
    compact: 'boolean',
    seriesMode: 'string',
    layout: 'string',
    curve: 'string',
    showLine: 'boolean',
    controls: 'boolean',
    periods: 'json',
    period: 'string',
    periodData: 'json',
    centerMetric: 'string-or-number',
    centerLabel: 'string',
    showTooltip: 'boolean',
    showLegend: 'boolean',
    showMonths: 'boolean',
    months: 'number',
    cellSize: 'number',
    accent: 'string-or-json',
    accentColor: 'string',
    open: 'boolean',
    defaultOpen: 'boolean',
    year: 'number',
    username: 'string',
    activityLoader: 'function',
    labels: 'json',
    locale: 'string',
    formatValue: 'function',
    formatX: 'function',
  },
  emits: ['update:seriesMode', 'update:layout', 'update:curve', 'update:showLine', 'update:period', 'update:open', 'hover', 'select', 'load', 'error'],
  slots: ['header', 'center', 'avatar', 'footer'],
  model: { prop: 'seriesMode', event: 'update:seriesMode' },
  models: [
    { prop: 'layout', event: 'update:layout' },
    { prop: 'curve', event: 'update:curve' },
    { prop: 'showLine', event: 'update:showLine' },
    { prop: 'period', event: 'update:period' },
    { prop: 'open', event: 'update:open' },
  ],
})
export const TxMonoChartElement = monoChartBundle.ElementClass
export const defineTxMonoChart = monoChartBundle.define

// 17. tx-dither-chart (charts)
const ditherChartBundle = createTxCustomElement({
  tag: 'tx-dither-chart',
  component: TxDitherChart,
  props: {
    variant: 'string-or-json',
    pattern: 'string-or-json',
    periods: 'json',
    period: 'string',
    activeKeys: 'json',
    selectedSeries: 'string',
    hover: 'json',
    dateCursor: 'number',
    title: 'string',
    description: 'string',
    labels: 'json',
    height: 'number',
    compact: 'boolean',
    animated: 'boolean',
    size: 'string',
    maxValue: 'number',
    showLegend: 'boolean',
    indicator: 'string',
    formatValue: 'function',
    series: 'json',
    nodes: 'json',
    cells: 'json',
  },
  emits: ['update:period', 'update:activeKeys', 'update:selectedSeries', 'update:hover', 'update:dateCursor', 'period-change', 'select'],
  slots: ['header', 'footer'],
  model: { prop: 'period', event: 'update:period' },
  models: [
    { prop: 'activeKeys', event: 'update:activeKeys' },
    { prop: 'selectedSeries', event: 'update:selectedSeries' },
    { prop: 'hover', event: 'update:hover' },
    { prop: 'dateCursor', event: 'update:dateCursor' },
  ],
})
export const TxDitherChartElement = ditherChartBundle.ElementClass
export const defineTxDitherChart = ditherChartBundle.define

// 18. tx-bubble-map (charts)
const bubbleMapBundle = createTxCustomElement({
  tag: 'tx-bubble-map',
  component: TxBubbleMap,
  props: {
    data: 'json',
    lng: 'any',
    lat: 'any',
    value: 'any',
    name: 'any',
    minRadius: 'number',
    maxRadius: 'number',
    bubbleSize: 'function',
    bubbleColor: 'string-or-json',
    bubbleBorderColor: 'string-or-json',
    bubbleBorderWidth: 'json',
    geoJson: 'json',
    center: 'json',
    zoom: 'number',
    roam: 'boolean',
    projection: 'json',
    showTooltip: 'boolean',
    valueFormat: 'function',
    aspectRatio: 'string-or-number',
    height: 'number',
    width: 'number',
    labels: 'json',
  },
  propDefaults: {
    data: [],
    lng: () => undefined,
    lat: () => undefined,
    value: () => undefined,
    geoJson: { type: 'FeatureCollection', features: [] },
  },
  emits: ['bubbleHover', 'bubbleClick'],
})
export const TxBubbleMapElement = bubbleMapBundle.ElementClass
export const defineTxBubbleMap = bubbleMapBundle.define

// 19. tx-choropleth-map (charts)
const choroplethMapBundle = createTxCustomElement({
  tag: 'tx-choropleth-map',
  component: TxChoroplethMap,
  props: {
    data: 'json',
    name: 'any',
    value: 'any',
    nameProperty: 'string',
    colorRange: 'json',
    min: 'number',
    max: 'number',
    noDataColor: 'string',
    showLegend: 'boolean',
    geoJson: 'json',
    center: 'json',
    zoom: 'number',
    roam: 'boolean',
    projection: 'json',
    showTooltip: 'boolean',
    valueFormat: 'function',
    aspectRatio: 'string-or-number',
    height: 'number',
    width: 'number',
    labels: 'json',
  },
  propDefaults: {
    data: [],
    name: () => undefined,
    value: () => undefined,
    geoJson: { type: 'FeatureCollection', features: [] },
  },
  emits: ['regionHover', 'regionClick'],
})
export const TxChoroplethMapElement = choroplethMapBundle.ElementClass
export const defineTxChoroplethMap = choroplethMapBundle.define

// 20. tx-code-editor (code-editor)
const codeEditorBundle = createTxCustomElement({
  tag: 'tx-code-editor',
  component: TxCodeEditor,
  props: {
    modelValue: 'string',
    language: 'string',
    theme: 'string',
    viewMode: 'string',
    viewModeToggle: 'boolean',
    readOnly: 'boolean',
    lineNumbers: 'boolean',
    lineWrapping: 'boolean',
    placeholder: 'string',
    tabSize: 'number',
    formatOnBlur: 'boolean',
    formatOnInit: 'boolean',
    lint: 'boolean',
    search: 'boolean',
    completion: 'boolean',
    extensions: 'json',
  },
  emits: ['update:modelValue', 'update:viewMode', 'change', 'focus', 'blur', 'format'],
  slots: ['toolbar'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'viewMode', event: 'update:viewMode' },
  ],
  exposeMethods: ['focus', 'blur', 'format', 'openSearch', 'foldAll', 'unfoldAll', 'copy', 'getValue', 'getView', 'getViewMode', 'setViewMode'],
  teleportSlots: true,
})
export const TxCodeEditorElement = codeEditorBundle.ElementClass
export const defineTxCodeEditor = codeEditorBundle.define

// 21. tx-code-editor-toolbar (code-editor)
const codeEditorToolbarBundle = createTxCustomElement({
  tag: 'tx-code-editor-toolbar',
  component: TxCodeEditorToolbar,
  props: {
    actions: 'json',
    compact: 'boolean',
  },
  emits: ['action'],
  slots: ['leading', 'trailing'],
})
export const TxCodeEditorToolbarElement = codeEditorToolbarBundle.ElementClass
export const defineTxCodeEditorToolbar = codeEditorToolbarBundle.define

// 22. tx-command-palette (command-palette)
const commandPaletteBundle = createTxCustomElement({
  tag: 'tx-command-palette',
  component: TxCommandPalette,
  props: {
    modelValue: 'boolean',
    commands: 'json',
    placeholder: 'string',
    emptyText: 'string',
    maxHeight: 'number',
    autoFocus: 'boolean',
    closeOnSelect: 'boolean',
    overlayClass: 'string-or-json',
    panelClass: 'string-or-json',
    query: 'string',
    ariaLabel: 'string',
    surface: 'string',
    surfaceColor: 'string',
    surfaceOpacity: 'number',
  },
  propDefaults: { modelValue: false },
  emits: ['update:modelValue', 'select', 'open', 'close', 'update:query'],
  slots: ['empty', 'footer'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
  models: [
    { prop: 'query', event: 'update:query' },
  ],
  teleportSlots: true,
})
export const TxCommandPaletteElement = commandPaletteBundle.ElementClass
export const defineTxCommandPalette = commandPaletteBundle.define

// 23. tx-diff-table (diff-table)
const diffTableBundle = createTxCustomElement({
  tag: 'tx-diff-table',
  component: TxDiffTable as unknown as Component,
  props: {
    columns: 'json',
    rows: 'json',
    title: 'string',
    play: 'string',
    stageDelays: 'json',
    duration: 'number',
    selectable: 'boolean',
    modelValue: 'json',
    footer: 'boolean',
    hint: 'string',
    summaryFormatter: 'function',
    applyLabelFormatter: 'function',
    rowToggleLabelFormatter: 'function',
  },
  emits: ['stageChange', 'settled', 'update:modelValue', 'toggle', 'apply'],
  slots: ['title', 'hint', 'footer'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  exposeMethods: ['reset', 'settle'],
  exposeAliases: { playSequence: 'play' },
})
export const TxDiffTableElement = diffTableBundle.ElementClass
export const defineTxDiffTable = diffTableBundle.define

// 24. tx-distortion-wave (distortion-wave)
const distortionWaveBundle = createTxCustomElement({
  tag: 'tx-distortion-wave',
  component: TxDistortionWave,
  props: {
    revealed: 'boolean',
    type: 'string',
    source: 'string-or-json',
    focus: 'json',
    waveStyle: 'json',
    palette: 'string-or-json',
    scale: 'string-or-number',
    cornerRadius: 'number',
    scrub: 'number',
    capture: 'boolean-or-json',
    live: 'boolean-or-string',
    prewarm: 'boolean',
    resolution: 'number',
    reducedMotion: 'string',
  },
  emits: ['finish'],
  slots: ['default', 'revealed', 'overlay'],
  exposeMethods: ['play', 'reverse', 'reset', 'prepare'],
})
export const TxDistortionWaveElement = distortionWaveBundle.ElementClass
export const defineTxDistortionWave = distortionWaveBundle.define

// 25. tx-flip-overlay (flip-overlay)
const flipOverlayBundle = createTxCustomElement({
  tag: 'tx-flip-overlay',
  component: TxFlipOverlay,
  props: {
    modelValue: 'boolean',
    source: 'string-or-json',
    sourceRadius: 'string',
    duration: 'number',
    rotateX: 'number',
    rotateY: 'number',
    tiltRange: 'number',
    perspective: 'number',
    speedBoost: 'number',
    speedBoostAt: 'number',
    easeOut: 'string',
    easeIn: 'string',
    maskClosable: 'boolean',
    preventAccidentalClose: 'boolean',
    transitionName: 'string',
    maskClass: 'string',
    cardClass: 'string',
    cardStyle: 'string-or-json',
    globalMask: 'boolean',
    border: 'string',
    surface: 'string',
    surfaceColor: 'string',
    surfaceOpacity: 'number',
    header: 'boolean',
    headerTitle: 'string',
    headerDesc: 'string',
    closable: 'boolean',
    closeAriaLabel: 'string',
    scrollable: 'boolean',
    randomTilt: 'boolean',
    expanded: 'boolean',
    animating: 'boolean',
  },
  emits: ['update:modelValue', 'update:expanded', 'update:animating', 'open', 'opened', 'close', 'closed'],
  slots: ['header', 'header-display', 'header-actions', 'header-close', 'default'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
  models: [
    { prop: 'expanded', event: 'update:expanded' },
    { prop: 'animating', event: 'update:animating' },
  ],
  exposeMethods: ['close'],
  teleportSlots: true,
})
export const TxFlipOverlayElement = flipOverlayBundle.ElementClass
export const defineTxFlipOverlay = flipOverlayBundle.define

// 26. tx-floating (floating)
const floatingBundle = createTxCustomElement({
  tag: 'tx-floating',
  component: TxFloating,
  props: {
    sensitivity: 'number',
    easingFactor: 'number',
    disabled: 'boolean',
  },
  slots: ['default'],
  promoteProvides: true,
})
export const TxFloatingElement = floatingBundle.ElementClass
export const defineTxFloating = floatingBundle.define

// 27. tx-floating-element (floating)
const floatingElementBundle = createTxCustomElement({
  tag: 'tx-floating-element',
  component: TxFloatingElementComponent,
  props: {
    depth: 'number',
  },
  slots: ['default'],
})
export const TxFloatingElementElement = floatingElementBundle.ElementClass
export const defineTxFloatingElement = floatingElementBundle.define

// 28. tx-markdown-editor (markdown-editor)
const markdownEditorBundle = createTxCustomElement({
  tag: 'tx-markdown-editor',
  component: TxMarkdownEditor,
  props: {
    modelValue: 'string',
    placeholder: 'string',
    mode: 'string',
    defaultMode: 'string',
    disabled: 'boolean',
    readonly: 'boolean',
    sanitize: 'boolean',
    theme: 'string',
    toolbar: 'boolean',
    toolbarActions: 'json',
    minHeight: 'string-or-number',
    maxHeight: 'string-or-number',
    ariaLabel: 'string',
    linkPrompt: 'function',
    math: 'boolean',
    emoji: 'boolean',
    emojiPacks: 'json',
    highlight: 'boolean',
    callouts: 'boolean',
    codeTheme: 'string-or-json',
    slash: 'boolean',
    bubble: 'boolean',
    ai: 'function',
    uploadImage: 'function',
    comments: 'json',
    commentsOpen: 'boolean',
    user: 'json',
    collaboration: 'json',
    statusBar: 'boolean',
    labels: 'json',
  },
  emits: ['update:modelValue', 'change', 'update:mode', 'mode-change', 'focus', 'blur', 'update:comments', 'update:commentsOpen', 'comment-create', 'comment-reply', 'comment-resolve', 'comment-delete', 'upload-error', 'ai-error'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'mode', event: 'update:mode' },
    { prop: 'comments', event: 'update:comments' },
    { prop: 'commentsOpen', event: 'update:commentsOpen' },
  ],
  exposeMethods: ['focus', 'blur', 'setMode', 'getMode', 'openComments', 'getValue', 'setValue'],
})
export const TxMarkdownEditorElement = markdownEditorBundle.ElementClass
export const defineTxMarkdownEditor = markdownEditorBundle.define

// 29. tx-morph (morph)
const morphBundle = createTxCustomElement({
  tag: 'tx-morph',
  component: TxMorph,
  props: {
    morphKey: 'string-or-number',
    radius: 'string-or-number',
    fill: 'string',
    inset: 'string-or-number',
    spring: 'string-or-json',
    width: 'boolean',
    height: 'boolean',
    tag: 'string',
  },
  emits: ['settle'],
  slots: ['default'],
})
export const TxMorphElement = morphBundle.ElementClass
export const defineTxMorph = morphBundle.define

// 30. tx-motion (motion)
const motionBundle = createTxCustomElement({
  tag: 'tx-motion',
  component: TxMotion,
  props: {
    variant: 'string-or-json',
    as: 'string',
    enabled: 'boolean',
    disabled: 'boolean',
    label: 'string',
    duration: 'number',
    delay: 'number',
    xOffset: 'number',
    yOffset: 'number',
    initialScale: 'number',
    initialBlur: 'number',
    maxTilt: 'number',
    range: 'number',
    strength: 'number',
    spring: 'json',
    glowColor: 'string',
    glowSize: 'number',
    cursorSize: 'number',
    cursorCount: 'number',
    global: 'boolean',
    scrollContainer: 'string-or-json',
    progressHeight: 'number',
    stickyTop: 'number',
    items: 'json',
    once: 'boolean',
    rootMargin: 'string',
    stateKey: 'scalar',
    transition: 'string-or-json',
  },
  emits: ['complete', 'progress', 'active-change', 'select', 'visible-change'],
  slots: ['default'],
  exposeMethods: ['replay'],
})
export const TxMotionElement = motionBundle.ElementClass
export const defineTxMotion = motionBundle.define

// 31. tx-motion-form (motion-form)
/**
 * The model's type follows the variant, so a string is read per variant: text stays as written
 * (`"false"`, the OTP `"0123"`), a checkbox takes a flag, a range a number, the chips and files
 * a JSON list, and a choice the option value it names.
 */
function coerceMotionFormValue(value: unknown, variant: unknown, options: unknown): unknown {
  if (typeof value !== 'string')
    return value
  switch (variant) {
    case 'checkbox-draw':
      return coerceBoolean(value)
    case 'range-slider':
      return coerceNumber(value)
    case 'multi-select-chips':
    case 'file-upload-dropzone':
      return coerceStringOrJson(value)
    case 'select-dropdown':
    case 'radio-scale':
      return matchCandidateValue(value, Array.isArray(options)
        ? options.map(option => (option as { value?: unknown } | null)?.value)
        : [])
    default:
      return value
  }
}

const motionFormBundle = createTxCustomElement({
  tag: 'tx-motion-form',
  component: TxMotionForm,
  props: {
    variant: 'string-or-json',
    modelValue: 'any',
    label: 'string',
    placeholder: 'string',
    description: 'string',
    size: 'string',
    disabled: 'boolean',
    readonly: 'boolean',
    required: 'boolean',
    status: 'string',
    error: 'string',
    validationKey: 'string-or-number',
    labels: 'json',
    options: 'json',
    inputType: 'string',
    autocomplete: 'string',
    passwordVisible: 'boolean',
    rows: 'number',
    maxRows: 'number',
    maxLength: 'number',
    accept: 'string',
    multiple: 'boolean',
    maxFiles: 'number',
    min: 'number',
    max: 'number',
    step: 'number',
    formatValue: 'function',
    nativeType: 'string',
    motion: 'boolean',
  },
  transformProps: (coerced) => {
    const next = { ...coerced }
    for (const key of ['modelValue', 'value']) {
      if (next[key] === undefined)
        continue
      const value = coerceMotionFormValue(next[key], next.variant, next.options)
      if (value === undefined)
        delete next[key]
      else
        next[key] = value
    }
    return next
  },
  emits: ['update:modelValue', 'update:passwordVisible', 'change', 'focus', 'blur', 'search', 'validate', 'submit', 'otpComplete', 'filesSelected', 'fileRemove'],
  slots: ['label', 'prefix', 'suffix', 'submit', 'status'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'passwordVisible', event: 'update:passwordVisible' },
  ],
  suppressNativeEvents: ['submit'],
  exposeMethods: ['focus', 'blur'],
})
export const TxMotionFormElement = motionFormBundle.ElementClass
export const defineTxMotionForm = motionFormBundle.define

// 32. tx-motion-transition (motion-transition)
const motionTransitionBundle = createTxCustomElement({
  tag: 'tx-motion-transition',
  component: TxMotionTransition,
  props: {
    modelValue: 'string-or-number',
    variant: 'string-or-json',
    mode: 'string',
    open: 'boolean',
    transition: 'string-or-json',
    duration: 'number',
    speed: 'number',
    replayKey: 'string-or-number',
    disabled: 'boolean',
    title: 'string',
    ariaLabel: 'string',
    closeLabel: 'string',
    closable: 'boolean',
    maskClosable: 'boolean',
    escapeClosable: 'boolean',
    width: 'string',
    size: 'string',
  },
  propDefaults: { modelValue: '' },
  emits: ['update:open', 'start', 'completed', 'interrupted', 'close'],
  slots: ['default', 'header', 'footer'],
  model: { prop: 'open', event: 'update:open' },
  exposeMethods: ['replay', 'finish', 'close'],
  teleportSlots: true,
})
export const TxMotionTransitionElement = motionTransitionBundle.ElementClass
export const defineTxMotionTransition = motionTransitionBundle.define

// 33. tx-physics-motion (physics-motion)
const physicsMotionBundle = createTxCustomElement({
  tag: 'tx-physics-motion',
  component: TxPhysicsMotion,
  props: {
    variant: 'string-or-json',
    trigger: 'string',
    loop: 'boolean',
    paused: 'boolean',
    disabled: 'boolean',
    draggable: 'boolean',
    replayKey: 'string-or-number',
    speed: 'number',
    size: 'string',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['play', 'finish', 'covered'],
  slots: ['default'],
  exposeMethods: ['replay', 'reset'],
})
export const TxPhysicsMotionElement = physicsMotionBundle.ElementClass
export const defineTxPhysicsMotion = physicsMotionBundle.define

// 34. tx-resize-box (resize-box)
const resizeBoxBundle = createTxCustomElement({
  tag: 'tx-resize-box',
  component: TxResizeBox,
  props: {
    as: 'string',
    width: 'string-or-number',
    height: 'string-or-number',
    duration: 'number',
    easing: 'string',
    disabled: 'boolean',
    clip: 'boolean',
  },
  emits: ['resize-start', 'resize-end'],
  slots: ['default'],
})
export const TxResizeBoxElement = resizeBoxBundle.ElementClass
export const defineTxResizeBox = resizeBoxBundle.define

// 35. tx-search-panel (search-panel)
const searchPanelBundle = createTxCustomElement({
  tag: 'tx-search-panel',
  component: TxSearchPanel,
  props: {
    modelValue: 'string',
    items: 'json',
    placeholder: 'string',
    ariaLabel: 'string',
    idleCount: 'number',
    emptyThreshold: 'number',
    emptyTitle: 'string',
    emptyDescription: 'string',
    clearLabel: 'string',
    listLabel: 'string',
    minHeight: 'string-or-number',
    filter: 'function',
    clearable: 'boolean',
    disabled: 'boolean',
  },
  emits: ['update:modelValue', 'queryChange', 'select', 'clear'],
  slots: ['empty', 'footer'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  exposeMethods: ['focus', 'blur', 'clear'],
})
export const TxSearchPanelElement = searchPanelBundle.ElementClass
export const defineTxSearchPanel = searchPanelBundle.define

// 36. tx-stagger (stagger)
const staggerBundle = createTxCustomElement({
  tag: 'tx-stagger',
  component: createWcStaggerAdapter(TxStagger),
  props: {
    tag: 'string',
    appear: 'boolean',
    name: 'string',
    duration: 'number',
    delayStep: 'number',
    delayBase: 'number',
    easing: 'string',
  },
  transformProps: withWcHost,
})
export const TxStaggerElement = staggerBundle.ElementClass
export const defineTxStagger = staggerBundle.define

// 37. tx-terminal (terminal)
const terminalBundle = createTxCustomElement({
  tag: 'tx-terminal',
  component: TxTerminal,
  props: {
    readOnly: 'boolean',
    autoFocus: 'boolean',
    autoScroll: 'boolean',
    lines: 'json',
    cols: 'number',
    rows: 'number',
    fontSize: 'number',
    fontFamily: 'string',
    theme: 'string-or-json',
    screenReaderMode: 'boolean',
    labels: 'json',
  },
  emits: ['data', 'resize', 'ready'],
})
export const TxTerminalElement = terminalBundle.ElementClass
export const defineTxTerminal = terminalBundle.define

// 38. tx-transition (transition)
const transitionBundle = createTxCustomElement({
  tag: 'tx-transition',
  component: createWcTransitionAdapter(TxTransition, 'WcTxTransition'),
  props: {
    preset: 'string',
    group: 'boolean',
    tag: 'string',
    appear: 'boolean',
    mode: 'string',
    duration: 'number',
    easing: 'string',
    show: 'boolean',
  },
  transformProps: withWcHost,
})
export const TxTransitionElement = transitionBundle.ElementClass
export const defineTxTransition = transitionBundle.define

// 39. tx-transition-fade (transition)
const transitionFadeBundle = createTxCustomElement({
  tag: 'tx-transition-fade',
  component: createWcTransitionAdapter(TxTransitionFade, 'WcTxTransitionFade'),
  props: {
    group: 'boolean',
    tag: 'string',
    appear: 'boolean',
    mode: 'string',
    duration: 'number',
    easing: 'string',
    show: 'boolean',
  },
  transformProps: withWcHost,
})
export const TxTransitionFadeElement = transitionFadeBundle.ElementClass
export const defineTxTransitionFade = transitionFadeBundle.define

// 40. tx-transition-push (transition)
const transitionPushBundle = createTxCustomElement({
  tag: 'tx-transition-push',
  component: createWcTransitionAdapter(TxTransitionPush, 'WcTxTransitionPush'),
  props: {
    direction: 'string',
    duration: 'number',
    easing: 'string',
    height: 'boolean',
    appear: 'boolean',
    show: 'boolean',
  },
  emits: ['before-enter', 'after-enter', 'after-leave'],
  transformProps: withWcHost,
})
export const TxTransitionPushElement = transitionPushBundle.ElementClass
export const defineTxTransitionPush = transitionPushBundle.define

// 41. tx-transition-rebound (transition)
const transitionReboundBundle = createTxCustomElement({
  tag: 'tx-transition-rebound',
  component: createWcTransitionAdapter(TxTransitionRebound, 'WcTxTransitionRebound'),
  props: {
    group: 'boolean',
    tag: 'string',
    appear: 'boolean',
    mode: 'string',
    duration: 'number',
    easing: 'string',
    show: 'boolean',
  },
  transformProps: withWcHost,
})
export const TxTransitionReboundElement = transitionReboundBundle.ElementClass
export const defineTxTransitionRebound = transitionReboundBundle.define

// 42. tx-transition-slide-fade (transition)
const transitionSlideFadeBundle = createTxCustomElement({
  tag: 'tx-transition-slide-fade',
  component: createWcTransitionAdapter(TxTransitionSlideFade, 'WcTxTransitionSlideFade'),
  props: {
    group: 'boolean',
    tag: 'string',
    appear: 'boolean',
    mode: 'string',
    duration: 'number',
    easing: 'string',
    show: 'boolean',
  },
  transformProps: withWcHost,
})
export const TxTransitionSlideFadeElement = transitionSlideFadeBundle.ElementClass
export const defineTxTransitionSlideFade = transitionSlideFadeBundle.define

// 43. tx-transition-smooth-size (transition)
const transitionSmoothSizeBundle = createTxCustomElement({
  tag: 'tx-transition-smooth-size',
  component: createWcTransitionAdapter(TxTransitionSmoothSize, 'WcTxTransitionSmoothSize'),
  props: {
    appear: 'boolean',
    mode: 'string',
    duration: 'number',
    easing: 'string',
    width: 'boolean',
    height: 'boolean',
    motion: 'string',
    show: 'boolean',
  },
  transformProps: withWcHost,
})
export const TxTransitionSmoothSizeElement = transitionSmoothSizeBundle.ElementClass
export const defineTxTransitionSmoothSize = transitionSmoothSizeBundle.define

// 44. tx-virtual-list (virtual-list)
const virtualListBundle = createTxCustomElement({
  tag: 'tx-virtual-list',
  component: createWcVirtualListAdapter(TxVirtualList),
  props: {
    items: 'json',
    itemHeight: 'number',
    height: 'string-or-number',
    overscan: 'number',
    itemKey: 'any',
    renderItem: 'function',
  },
  // Rows need a height before any are laid out; `item-height` replaces this once set.
  propDefaults: { itemHeight: 36 },
  emits: ['scroll'],
  exposeMethods: ['scrollToIndex', 'scrollToTop', 'scrollToBottom'],
})
export const TxVirtualListElement = virtualListBundle.ElementClass
export const defineTxVirtualList = virtualListBundle.define

export const PRO_D_BUNDLES = [
  autoSizerBundle,
  baseAnchorBundle,
  lineChartBundle,
  eChartBundle,
  barChartBundle,
  pieChartBundle,
  funnelChartBundle,
  radarChartBundle,
  gaugeChartBundle,
  heatmapChartBundle,
  treemapChartBundle,
  scatterChartBundle,
  sankeyChartBundle,
  timeseriesChartBundle,
  learningCurveBundle,
  monoChartBundle,
  ditherChartBundle,
  bubbleMapBundle,
  choroplethMapBundle,
  codeEditorBundle,
  codeEditorToolbarBundle,
  commandPaletteBundle,
  diffTableBundle,
  distortionWaveBundle,
  flipOverlayBundle,
  floatingBundle,
  floatingElementBundle,
  markdownEditorBundle,
  morphBundle,
  motionBundle,
  motionFormBundle,
  motionTransitionBundle,
  physicsMotionBundle,
  resizeBoxBundle,
  searchPanelBundle,
  staggerBundle,
  terminalBundle,
  transitionBundle,
  transitionFadeBundle,
  transitionPushBundle,
  transitionReboundBundle,
  transitionSlideFadeBundle,
  transitionSmoothSizeBundle,
  virtualListBundle,
] as const
