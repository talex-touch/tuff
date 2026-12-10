import TxMotionMetric from '@tuffex-charts-src/motion-metric/src/TxMotionMetric.vue'
import TxChartScrubber from '@tuffex-charts-src/spark-chart/src/TxChartScrubber.vue'
import TxSparkChart from '@tuffex-charts-src/spark-chart/src/TxSparkChart.vue'
import TxBaseSurface from '@tuffex-fx-src/base-surface/src/TxBaseSurface.vue'
import TxBorderBeam from '@tuffex-fx-src/border-beam/src/TxBorderBeam.vue'
import TxCornerOverlay from '@tuffex-fx-src/corner-overlay/src/TxCornerOverlay.vue'
import TxFlowLight from '@tuffex-fx-src/flow-light/src/TxFlowLight.vue'
import TxGlowText from '@tuffex-fx-src/glow-text/src/TxGlowText.vue'
import TxGradientBorder from '@tuffex-fx-src/gradient-border/src/TxGradientBorder.vue'
import TxGradualBlur from '@tuffex-fx-src/gradual-blur/src/TxGradualBlur.vue'
import TxKeyframeStrokeText from '@tuffex-fx-src/keyframe-stroke-text/src/TxKeyframeStrokeText.vue'
import TxMotionLoader from '@tuffex-fx-src/motion-loader/src/TxMotionLoader.vue'
import TxMotionText from '@tuffex-fx-src/motion-text/src/TxMotionText.vue'
import TxNeonText from '@tuffex-fx-src/neon-text/src/TxNeonText.vue'
import TxOutlineBorder from '@tuffex-fx-src/outline-border/src/TxOutlineBorder.vue'
import TxPrismGlow from '@tuffex-fx-src/prism-glow/src/TxPrismGlow.vue'
import TxTuffLogoStroke from '@tuffex-fx-src/tuff-logo-stroke/src/TxTuffLogoStroke.vue'
import TxAllocationBar from '@tuffex-src/allocation-bar/src/TxAllocationBar.vue'
import TxEdgeFadeMask from '@tuffex-src/edge-fade-mask/src/TxEdgeFadeMask.vue'
import TxMetricCard from '@tuffex-src/metric-card/src/TxMetricCard.vue'
import TxSignalMeter from '@tuffex-src/signal-meter/src/TxSignalMeter.vue'
import TxVersionCapsule from '@tuffex-src/version-capsule/src/TxVersionCapsule.vue'
import TxVersionDownloadPanel from '@tuffex-src/version-capsule/src/TxVersionDownloadPanel.vue'
import TxVersionHistoryPanel from '@tuffex-src/version-capsule/src/TxVersionHistoryPanel.vue'
import { coerceNullableNumber } from '../runtime/coerce'
import { createTxCustomElement } from '../runtime/factory'

// Pro Suite tier A: 21 modules, 24 tags.

// 1. tx-allocation-bar (allocation-bar)
const allocationBarBundle = createTxCustomElement({
  tag: 'tx-allocation-bar',
  component: TxAllocationBar,
  props: {
    segments: 'json',
    modelValue: 'string',
    legend: 'boolean',
    detail: 'boolean',
    ariaLabel: 'string',
    percentFormatter: 'function',
  },
  propDefaults: { segments: [] },
  emits: ['update:modelValue', 'change'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
})
export const TxAllocationBarElement = allocationBarBundle.ElementClass
export const defineTxAllocationBar = allocationBarBundle.define

// 2. tx-base-surface (base-surface)
const baseSurfaceBundle = createTxCustomElement({
  tag: 'tx-base-surface',
  component: TxBaseSurface,
  props: {
    mode: 'string',
    radius: 'string-or-number',
    color: 'string',
    opacity: 'number',
    fallbackMaskOpacity: 'number',
    blur: 'number',
    filterSaturation: 'number',
    filterContrast: 'number',
    filterBrightness: 'number',
    saturation: 'number',
    brightness: 'number',
    backgroundOpacity: 'number',
    borderWidth: 'number',
    displace: 'number',
    distortionScale: 'number',
    refractionStrength: 'number',
    refractionProfile: 'string',
    refractionTone: 'string',
    refractionAngle: 'number',
    refractionLightX: 'number',
    refractionLightY: 'number',
    refractionHaloOpacity: 'number',
    redOffset: 'number',
    greenOffset: 'number',
    blueOffset: 'number',
    xChannel: 'string',
    yChannel: 'string',
    mixBlendMode: 'string-or-json',
    moving: 'boolean',
    fallbackMode: 'string',
    settleDelay: 'number',
    autoDetect: 'boolean',
    transitionDuration: 'number',
    fake: 'boolean',
    fakeIndex: 'number',
    preset: 'string',
    systemBackdrop: 'boolean',
    refractionRenderer: 'string',
    refractionGlassOpacity: 'number',
    overlayOpacity: 'number',
    flowLight: 'boolean-or-string',
    flowLightIntensity: 'number',
    tag: 'string',
  },
  slots: ['default'],
})
export const TxBaseSurfaceElement = baseSurfaceBundle.ElementClass
export const defineTxBaseSurface = baseSurfaceBundle.define

// 3. tx-border-beam (border-beam)
const borderBeamBundle = createTxCustomElement({
  tag: 'tx-border-beam',
  component: TxBorderBeam,
  props: {
    size: 'string',
    look: 'string',
    mood: 'string-or-json',
    done: 'boolean',
    colorVariant: 'string',
    theme: 'string',
    staticColors: 'boolean',
    duration: 'number',
    active: 'boolean',
    borderRadius: 'number',
    brightness: 'number',
    saturation: 'number',
    glowSize: 'number',
    hueRange: 'number',
    strength: 'number',
    css: 'string',
  },
  emits: ['activate', 'deactivate'],
  slots: ['default'],
})
export const TxBorderBeamElement = borderBeamBundle.ElementClass
export const defineTxBorderBeam = borderBeamBundle.define

// 4. tx-corner-overlay (corner-overlay)
const cornerOverlayBundle = createTxCustomElement({
  tag: 'tx-corner-overlay',
  component: TxCornerOverlay,
  props: {
    placement: 'string',
    offsetX: 'string-or-number',
    offsetY: 'string-or-number',
    overlayPointerEvents: 'string',
  },
  slots: ['default', 'overlay'],
})
export const TxCornerOverlayElement = cornerOverlayBundle.ElementClass
export const defineTxCornerOverlay = cornerOverlayBundle.define

// 5. tx-edge-fade-mask (edge-fade-mask)
const edgeFadeMaskBundle = createTxCustomElement({
  tag: 'tx-edge-fade-mask',
  component: TxEdgeFadeMask,
  props: {
    as: 'string',
    axis: 'string',
    size: 'string-or-number',
    threshold: 'number',
    disabled: 'boolean',
    observeResize: 'boolean',
    always: 'boolean',
  },
  slots: ['default'],
  exposeMethods: ['viewport', 'refresh'],
})
export const TxEdgeFadeMaskElement = edgeFadeMaskBundle.ElementClass
export const defineTxEdgeFadeMask = edgeFadeMaskBundle.define

// 6. tx-flow-light (flow-light)
const flowLightBundle = createTxCustomElement({
  tag: 'tx-flow-light',
  component: TxFlowLight,
  props: {
    variant: 'string',
    intensity: 'number',
    colors: 'json',
  },
})
export const TxFlowLightElement = flowLightBundle.ElementClass
export const defineTxFlowLight = flowLightBundle.define

// 7. tx-glow-text (glow-text)
const glowTextBundle = createTxCustomElement({
  tag: 'tx-glow-text',
  component: TxGlowText,
  props: {
    tag: 'string',
    active: 'boolean',
    durationMs: 'number',
    delayMs: 'number',
    angle: 'number',
    bandSize: 'number',
    color: 'string',
    opacity: 'number',
    blendMode: 'string',
    mode: 'string',
    backdrop: 'string',
    radius: 'number',
    repeat: 'boolean',
  },
  slots: ['default'],
})
export const TxGlowTextElement = glowTextBundle.ElementClass
export const defineTxGlowText = glowTextBundle.define

// 8. tx-gradient-border (gradient-border)
const gradientBorderBundle = createTxCustomElement({
  tag: 'tx-gradient-border',
  component: TxGradientBorder,
  props: {
    as: 'string',
    borderWidth: 'string-or-number',
    borderRadius: 'string-or-number',
    padding: 'string-or-number',
    animationDuration: 'number',
  },
  slots: ['default'],
})
export const TxGradientBorderElement = gradientBorderBundle.ElementClass
export const defineTxGradientBorder = gradientBorderBundle.define

// 9. tx-gradual-blur (gradual-blur)
const gradualBlurBundle = createTxCustomElement({
  tag: 'tx-gradual-blur',
  component: TxGradualBlur,
  props: {
    position: 'string',
    strength: 'number',
    height: 'string',
    width: 'string',
    divCount: 'number',
    exponential: 'boolean',
    zIndex: 'number',
    animated: 'boolean-or-string',
    duration: 'string',
    easing: 'string',
    opacity: 'number',
    curve: 'string',
    responsive: 'boolean',
    mobileHeight: 'string',
    tabletHeight: 'string',
    desktopHeight: 'string',
    mobileWidth: 'string',
    tabletWidth: 'string',
    desktopWidth: 'string',
    preset: 'string',
    gpuOptimized: 'boolean',
    hoverIntensity: 'number',
    target: 'string',
  },
  slots: ['default'],
})
export const TxGradualBlurElement = gradualBlurBundle.ElementClass
export const defineTxGradualBlur = gradualBlurBundle.define

// 10. tx-keyframe-stroke-text (keyframe-stroke-text)
const keyframeStrokeTextBundle = createTxCustomElement({
  tag: 'tx-keyframe-stroke-text',
  component: TxKeyframeStrokeText,
  props: {
    text: 'string',
    strokeColor: 'string',
    fillColor: 'string',
    durationMs: 'number',
    strokeWidth: 'number',
    fontSize: 'string-or-number',
    fontWeight: 'string-or-number',
    fontFamily: 'string',
  },
})
export const TxKeyframeStrokeTextElement = keyframeStrokeTextBundle.ElementClass
export const defineTxKeyframeStrokeText = keyframeStrokeTextBundle.define

// 11. tx-metric-card (metric-card)
const metricCardBundle = createTxCustomElement({
  tag: 'tx-metric-card',
  component: TxMetricCard,
  props: {
    title: 'string',
    value: 'string-or-number',
    unit: 'string',
    meta: 'string',
    scope: 'string',
    scopeLegend: 'json',
    icon: 'string',
    tone: 'string',
    accentColor: 'string',
    delta: 'json',
    chart: 'json',
    size: 'string',
    surface: 'string',
    shadow: 'string',
    specular: 'boolean',
    refractionTone: 'string',
    refractionStrength: 'number',
    radius: 'number',
    clickable: 'boolean',
    showChevron: 'boolean',
    disabled: 'boolean',
    loading: 'boolean',
    ariaLabel: 'string',
  },
  emits: ['click', 'pointHover', 'pointLeave'],
  slots: ['icon', 'title', 'value', 'unit', 'delta', 'meta', 'scope', 'chart'],
  suppressNativeEvents: ['click'],
})
export const TxMetricCardElement = metricCardBundle.ElementClass
export const defineTxMetricCard = metricCardBundle.define

// 12. tx-motion-loader (motion-loader)
const motionLoaderBundle = createTxCustomElement({
  tag: 'tx-motion-loader',
  component: TxMotionLoader,
  props: {
    variant: 'string-or-json',
    playing: 'boolean',
    size: 'string',
    speed: 'number',
    label: 'string',
    labels: 'json',
    showLabel: 'boolean',
  },
})
export const TxMotionLoaderElement = motionLoaderBundle.ElementClass
export const defineTxMotionLoader = motionLoaderBundle.define

// 13. tx-motion-metric (motion-metric)
const motionMetricBundle = createTxCustomElement({
  tag: 'tx-motion-metric',
  component: TxMotionMetric,
  props: {
    variant: 'string-or-json',
    interaction: 'string-or-json',
    data: 'json',
    series: 'json',
    metrics: 'json',
    status: 'string',
    period: 'string',
    periods: 'json',
    filterStyle: 'string',
    activeIndex: 'number',
    modelValue: 'number',
    range: 'json',
    running: 'boolean',
    message: 'string',
    disabled: 'boolean',
    animated: 'boolean',
    size: 'string',
    labels: 'json',
    formatValue: 'function',
  },
  emits: ['update:period', 'update:activeIndex', 'update:modelValue', 'update:range', 'update:running', 'update:message', 'select', 'filter', 'action', 'send'],
  slots: ['header', 'avatar', 'footer'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'period', event: 'update:period' },
    { prop: 'activeIndex', event: 'update:activeIndex' },
    { prop: 'range', event: 'update:range' },
    { prop: 'running', event: 'update:running' },
    { prop: 'message', event: 'update:message' },
  ],
})
export const TxMotionMetricElement = motionMetricBundle.ElementClass
export const defineTxMotionMetric = motionMetricBundle.define

// 14. tx-motion-text (motion-text)
const motionTextBundle = createTxCustomElement({
  tag: 'tx-motion-text',
  component: TxMotionText,
  props: {
    text: 'string',
    variant: 'string-or-json',
    size: 'string',
    tag: 'string',
    locale: 'string',
    paused: 'boolean',
    trigger: 'string',
    replayKey: 'string-or-number',
    durationMs: 'number',
    staggerMs: 'number',
    transition: 'string-or-json',
    initialBlur: 'number',
    yOffset: 'number',
    scrambleSpeed: 'number',
    maxIterations: 'number',
    sequential: 'boolean',
    revealDirection: 'string',
    useOriginalCharsOnly: 'boolean',
    characters: 'string',
    firstText: 'string',
    secondText: 'string',
    mediaSrc: 'string',
    mediaType: 'string',
    mediaAlt: 'string',
    mediaPoster: 'string',
    mediaWidth: 'number',
    mediaHeight: 'number',
    mediaAutoplay: 'boolean',
    mediaLoop: 'boolean',
    mediaMuted: 'boolean',
    mediaPlaysinline: 'boolean',
    items: 'json',
    blurAmount: 'number',
    opacityAmount: 'number',
    showBrackets: 'boolean',
  },
  emits: ['animation-start', 'animation-complete', 'animation-cancel', 'select', 'media-error'],
  slots: ['media'],
  exposeMethods: ['replay', 'reset'],
})
export const TxMotionTextElement = motionTextBundle.ElementClass
export const defineTxMotionText = motionTextBundle.define

// 15. tx-neon-text (neon-text)
const neonTextBundle = createTxCustomElement({
  tag: 'tx-neon-text',
  component: TxNeonText,
  props: {
    text: 'string',
    color: 'string',
    powered: 'boolean',
    ignition: 'string',
    flicker: 'string',
    faultyGlyphs: 'json',
    glow: 'number',
    interactive: 'boolean',
    reach: 'number',
    backlight: 'boolean',
    theme: 'string',
    seed: 'number',
    tag: 'string',
    ariaLabel: 'string',
  },
  propDefaults: { text: '' },
  emits: ['ignited', 'extinguished'],
  exposeMethods: ['replay'],
})
export const TxNeonTextElement = neonTextBundle.ElementClass
export const defineTxNeonText = neonTextBundle.define

// 16. tx-outline-border (outline-border)
const outlineBorderBundle = createTxCustomElement({
  tag: 'tx-outline-border',
  component: TxOutlineBorder,
  props: {
    as: 'string',
    variant: 'string',
    shape: 'string',
    borderRadius: 'string-or-number',
    borderWidth: 'string-or-number',
    borderColor: 'string',
    borderStyle: 'string',
    ringWidth: 'string-or-number',
    ringColor: 'string',
    offset: 'string-or-number',
    offsetBg: 'string',
    padding: 'string-or-number',
    clipMode: 'string',
    clipShape: 'string',
  },
  slots: ['default'],
})
export const TxOutlineBorderElement = outlineBorderBundle.ElementClass
export const defineTxOutlineBorder = outlineBorderBundle.define

// 17. tx-prism-glow (prism-glow)
const prismGlowBundle = createTxCustomElement({
  tag: 'tx-prism-glow',
  component: TxPrismGlow,
  props: {
    active: 'boolean',
    palette: 'string',
    placement: 'string',
    intensity: 'number',
    duration: 'number',
    collapseOnGrow: 'boolean',
    growTarget: 'string-or-json',
  },
  slots: ['default'],
})
export const TxPrismGlowElement = prismGlowBundle.ElementClass
export const defineTxPrismGlow = prismGlowBundle.define

// 18. tx-signal-meter (signal-meter)
const signalMeterBundle = createTxCustomElement({
  tag: 'tx-signal-meter',
  component: TxSignalMeter,
  props: {
    value: 'number',
    max: 'number',
    tone: 'string',
    label: 'string',
    barHeight: 'number',
    barWidth: 'number',
  },
  propDefaults: { value: 0 },
})
export const TxSignalMeterElement = signalMeterBundle.ElementClass
export const defineTxSignalMeter = signalMeterBundle.define

// 19. tx-spark-chart (spark-chart)
const sparkChartBundle = createTxCustomElement({
  tag: 'tx-spark-chart',
  component: TxSparkChart,
  props: {
    series: 'json',
    theme: 'string',
    grid: 'boolean',
    gridLines: 'number',
    lineWidth: 'number',
    curve: 'string',
    xAxis: 'boolean',
    yAxis: 'boolean',
    xTicks: 'number',
    yTicks: 'number',
    xTickFormat: 'function',
    yTickFormat: 'function',
    padding: 'json',
    domain: 'json',
    activeIndex: coerceNullableNumber,
    interactive: 'boolean',
    baseline: 'boolean',
    endpoint: 'boolean',
    animation: 'boolean',
    ariaLabel: 'string',
  },
  propDefaults: { series: [] },
  emits: ['update:activeIndex', 'hover', 'leave'],
  model: { prop: 'activeIndex', event: 'update:activeIndex' },
  exposeMethods: ['redraw'],
})
export const TxSparkChartElement = sparkChartBundle.ElementClass
export const defineTxSparkChart = sparkChartBundle.define

// 20. tx-chart-scrubber (spark-chart)
const chartScrubberBundle = createTxCustomElement({
  tag: 'tx-chart-scrubber',
  component: TxChartScrubber,
  props: {
    pointCount: 'number',
    activeIndex: coerceNullableNumber,
    rows: 'json',
    timeLabel: 'string',
    tooltip: 'boolean',
    anchorMargin: 'number',
    disabled: 'boolean',
  },
  propDefaults: { pointCount: 0 },
  emits: ['update:activeIndex', 'scrub', 'leave'],
  slots: ['default'],
  model: { prop: 'activeIndex', event: 'update:activeIndex' },
})
export const TxChartScrubberElement = chartScrubberBundle.ElementClass
export const defineTxChartScrubber = chartScrubberBundle.define

// 21. tx-tuff-logo-stroke (tuff-logo-stroke)
const tuffLogoStrokeBundle = createTxCustomElement({
  tag: 'tx-tuff-logo-stroke',
  component: TxTuffLogoStroke,
  props: {
    size: 'string-or-number',
    mode: 'string',
    durationMs: 'number',
    strokeColor: 'string',
    fillStartColor: 'string',
    fillEndColor: 'string',
    outerStartColor: 'string',
    outerEndColor: 'string',
  },
})
export const TxTuffLogoStrokeElement = tuffLogoStrokeBundle.ElementClass
export const defineTxTuffLogoStroke = tuffLogoStrokeBundle.define

// 22. tx-version-capsule (version-capsule)
const versionCapsuleBundle = createTxCustomElement({
  tag: 'tx-version-capsule',
  component: TxVersionCapsule,
  props: {
    version: 'string',
    channel: 'string',
    tone: 'string',
    historyLabel: 'string',
    showHistoryLabel: 'boolean',
    downloadLabel: 'string',
    viewMoreLabel: 'string',
    backLabel: 'string',
    showViewMore: 'boolean',
    panel: 'string',
    disabled: 'boolean',
    closeOnClickOutside: 'boolean',
    closeOnEsc: 'boolean',
  },
  propDefaults: { version: '' },
  emits: ['update:panel', 'download', 'history'],
  slots: ['download', 'history'],
  model: { prop: 'panel', event: 'update:panel' },
  exposeMethods: ['close', 'openDownload', 'openHistory'],
  teleportSlots: true,
})
export const TxVersionCapsuleElement = versionCapsuleBundle.ElementClass
export const defineTxVersionCapsule = versionCapsuleBundle.define

// 23. tx-version-download-panel (version-capsule)
const versionDownloadPanelBundle = createTxCustomElement({
  tag: 'tx-version-download-panel',
  component: TxVersionDownloadPanel,
  props: {
    notice: 'json',
    builds: 'json',
    buildsLabel: 'string',
    downloadLabel: 'string',
    emptyText: 'string',
  },
  emits: ['select'],
  slots: ['footer'],
})
export const TxVersionDownloadPanelElement = versionDownloadPanelBundle.ElementClass
export const defineTxVersionDownloadPanel = versionDownloadPanelBundle.define

// 24. tx-version-history-panel (version-capsule)
const versionHistoryPanelBundle = createTxCustomElement({
  tag: 'tx-version-history-panel',
  component: TxVersionHistoryPanel,
  props: {
    title: 'string',
    latest: 'json',
    entries: 'json',
    latestLabel: 'string',
    countLabel: 'string',
    notesLabel: 'string',
    emptyText: 'string',
    filters: 'json',
    filter: 'string',
    filterable: 'boolean',
    allFilterLabel: 'string',
  },
  emits: ['select', 'update:filter'],
  slots: ['footer'],
  model: { prop: 'filter', event: 'update:filter' },
})
export const TxVersionHistoryPanelElement = versionHistoryPanelBundle.ElementClass
export const defineTxVersionHistoryPanel = versionHistoryPanelBundle.define

export const PRO_A_BUNDLES = [
  allocationBarBundle,
  baseSurfaceBundle,
  borderBeamBundle,
  cornerOverlayBundle,
  edgeFadeMaskBundle,
  flowLightBundle,
  glowTextBundle,
  gradientBorderBundle,
  gradualBlurBundle,
  keyframeStrokeTextBundle,
  metricCardBundle,
  motionLoaderBundle,
  motionMetricBundle,
  motionTextBundle,
  neonTextBundle,
  outlineBorderBundle,
  prismGlowBundle,
  signalMeterBundle,
  sparkChartBundle,
  chartScrubberBundle,
  tuffLogoStrokeBundle,
  versionCapsuleBundle,
  versionDownloadPanelBundle,
  versionHistoryPanelBundle,
] as const
