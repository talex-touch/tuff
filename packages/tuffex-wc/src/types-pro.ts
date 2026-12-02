import type { TuffexVueCustomElements, TxCustomElement } from './types'

/** Properties of `<tx-allocation-bar>` (TuffEx Pro `TxAllocationBar`). */
export interface TxAllocationBarWcProps {
  segments?: unknown[]
  modelValue?: string
  legend?: boolean
  detail?: boolean
  ariaLabel?: string
  percentFormatter?: (...args: never[]) => unknown
  /** Alias of `modelValue`. */
  value?: string
}

/** Properties of `<tx-base-surface>` (TuffEx Pro `TxBaseSurface`). */
export interface TxBaseSurfaceWcProps {
  mode?: string
  radius?: string | number
  color?: string
  opacity?: number
  fallbackMaskOpacity?: number
  blur?: number
  filterSaturation?: number
  filterContrast?: number
  filterBrightness?: number
  saturation?: number
  brightness?: number
  backgroundOpacity?: number
  borderWidth?: number
  displace?: number
  distortionScale?: number
  refractionStrength?: number
  refractionProfile?: string
  refractionTone?: string
  refractionAngle?: number
  refractionLightX?: number
  refractionLightY?: number
  refractionHaloOpacity?: number
  redOffset?: number
  greenOffset?: number
  blueOffset?: number
  xChannel?: string
  yChannel?: string
  mixBlendMode?: unknown
  moving?: boolean
  fallbackMode?: string
  settleDelay?: number
  autoDetect?: boolean
  transitionDuration?: number
  fake?: boolean
  fakeIndex?: number
  preset?: string
  systemBackdrop?: boolean
  refractionRenderer?: string
  refractionGlassOpacity?: number
  overlayOpacity?: number
  flowLight?: string | boolean
  flowLightIntensity?: number
  tag?: string
}

/** Properties of `<tx-border-beam>` (TuffEx Pro `TxBorderBeam`). */
export interface TxBorderBeamWcProps {
  size?: string
  look?: string
  mood?: string | Record<string, unknown> | null
  done?: boolean
  colorVariant?: string
  theme?: string
  staticColors?: boolean
  duration?: number
  active?: boolean
  borderRadius?: number
  brightness?: number
  saturation?: number
  glowSize?: number
  hueRange?: number
  strength?: number
  css?: string
}

/** Properties of `<tx-corner-overlay>` (TuffEx Pro `TxCornerOverlay`). */
export interface TxCornerOverlayWcProps {
  placement?: string
  offsetX?: string | number
  offsetY?: string | number
  overlayPointerEvents?: string
}

/** Properties of `<tx-edge-fade-mask>` (TuffEx Pro `TxEdgeFadeMask`). */
export interface TxEdgeFadeMaskWcProps {
  as?: string
  axis?: string
  size?: string | number
  threshold?: number
  disabled?: boolean
  observeResize?: boolean
  always?: boolean
}

/** Properties of `<tx-flow-light>` (TuffEx Pro `TxFlowLight`). */
export interface TxFlowLightWcProps {
  variant?: string
  intensity?: number
  colors?: unknown[]
}

/** Properties of `<tx-glow-text>` (TuffEx Pro `TxGlowText`). */
export interface TxGlowTextWcProps {
  tag?: string
  active?: boolean
  durationMs?: number
  delayMs?: number
  angle?: number
  bandSize?: number
  color?: string
  opacity?: number
  blendMode?: string
  mode?: string
  backdrop?: string
  radius?: number
  repeat?: boolean
}

/** Properties of `<tx-gradient-border>` (TuffEx Pro `TxGradientBorder`). */
export interface TxGradientBorderWcProps {
  as?: string
  borderWidth?: string | number
  borderRadius?: string | number
  padding?: string | number
  animationDuration?: number
}

/** Properties of `<tx-gradual-blur>` (TuffEx Pro `TxGradualBlur`). */
export interface TxGradualBlurWcProps {
  position?: string
  strength?: number
  height?: string
  width?: string
  divCount?: number
  exponential?: boolean
  zIndex?: number
  animated?: boolean | string
  duration?: string
  easing?: string
  opacity?: number
  curve?: string
  responsive?: boolean
  mobileHeight?: string
  tabletHeight?: string
  desktopHeight?: string
  mobileWidth?: string
  tabletWidth?: string
  desktopWidth?: string
  preset?: string
  gpuOptimized?: boolean
  hoverIntensity?: number
  target?: string
}

/** Properties of `<tx-keyframe-stroke-text>` (TuffEx Pro `TxKeyframeStrokeText`). */
export interface TxKeyframeStrokeTextWcProps {
  text?: string
  strokeColor?: string
  fillColor?: string
  durationMs?: number
  strokeWidth?: number
  fontSize?: string | number
  fontWeight?: string | number
  fontFamily?: string
}

/** Properties of `<tx-metric-card>` (TuffEx Pro `TxMetricCard`). */
export interface TxMetricCardWcProps {
  title?: string
  value?: number | string
  unit?: string
  meta?: string
  scope?: string
  scopeLegend?: Record<string, unknown>
  icon?: string
  tone?: string
  accentColor?: string
  delta?: Record<string, unknown>
  chart?: Record<string, unknown>
  size?: string
  surface?: string
  shadow?: string
  specular?: boolean
  refractionTone?: string
  refractionStrength?: number
  radius?: number
  clickable?: boolean
  showChevron?: boolean
  disabled?: boolean
  loading?: boolean
  ariaLabel?: string
}

/** Properties of `<tx-motion-loader>` (TuffEx Pro `TxMotionLoader`). */
export interface TxMotionLoaderWcProps {
  variant?: unknown
  playing?: boolean
  size?: string
  speed?: number
  label?: string
  labels?: Record<string, unknown>
  showLabel?: boolean
}

/** Properties of `<tx-motion-metric>` (TuffEx Pro `TxMotionMetric`). */
export interface TxMotionMetricWcProps {
  variant?: unknown
  interaction?: unknown
  data?: Record<string, unknown>
  series?: unknown[]
  metrics?: unknown[]
  status?: string
  period?: string
  periods?: unknown[]
  filterStyle?: string
  activeIndex?: number
  modelValue?: number
  range?: unknown[]
  running?: boolean
  message?: string
  disabled?: boolean
  animated?: boolean
  size?: string
  labels?: Record<string, unknown>
  formatValue?: (...args: never[]) => unknown
  /** Alias of `modelValue`. */
  value?: number
}

/** Properties of `<tx-motion-text>` (TuffEx Pro `TxMotionText`). */
export interface TxMotionTextWcProps {
  text?: string
  variant?: unknown
  size?: string
  tag?: string
  locale?: string
  paused?: boolean
  trigger?: string
  replayKey?: string | number
  durationMs?: number
  staggerMs?: number
  transition?: string | Record<string, unknown>
  initialBlur?: number
  yOffset?: number
  scrambleSpeed?: number
  maxIterations?: number
  sequential?: boolean
  revealDirection?: string
  useOriginalCharsOnly?: boolean
  characters?: string
  firstText?: string
  secondText?: string
  mediaSrc?: string
  mediaType?: string
  mediaAlt?: string
  mediaPoster?: string
  mediaWidth?: number
  mediaHeight?: number
  mediaAutoplay?: boolean
  mediaLoop?: boolean
  mediaMuted?: boolean
  mediaPlaysinline?: boolean
  items?: unknown[]
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
}

/** Properties of `<tx-neon-text>` (TuffEx Pro `TxNeonText`). */
export interface TxNeonTextWcProps {
  text?: string
  color?: string
  powered?: boolean
  ignition?: string
  flicker?: string
  faultyGlyphs?: unknown[]
  glow?: number
  interactive?: boolean
  reach?: number
  backlight?: boolean
  theme?: string
  seed?: number
  tag?: string
  ariaLabel?: string
}

/** Properties of `<tx-outline-border>` (TuffEx Pro `TxOutlineBorder`). */
export interface TxOutlineBorderWcProps {
  as?: string
  variant?: string
  shape?: string
  borderRadius?: string | number
  borderWidth?: string | number
  borderColor?: string
  borderStyle?: string
  ringWidth?: string | number
  ringColor?: string
  offset?: string | number
  offsetBg?: string
  padding?: string | number
  clipMode?: string
  clipShape?: string
}

/** Properties of `<tx-prism-glow>` (TuffEx Pro `TxPrismGlow`). */
export interface TxPrismGlowWcProps {
  active?: boolean
  palette?: string
  placement?: string
  intensity?: number
  duration?: number
  collapseOnGrow?: boolean
  growTarget?: unknown
}

/** Properties of `<tx-signal-meter>` (TuffEx Pro `TxSignalMeter`). */
export interface TxSignalMeterWcProps {
  value?: number
  max?: number
  tone?: string
  label?: string
  barHeight?: number
  barWidth?: number
}

/** Properties of `<tx-spark-chart>` (TuffEx Pro `TxSparkChart`). */
export interface TxSparkChartWcProps {
  series?: unknown[]
  theme?: string
  grid?: boolean
  gridLines?: number
  lineWidth?: number
  curve?: string
  xAxis?: boolean
  yAxis?: boolean
  xTicks?: number
  yTicks?: number
  xTickFormat?: (...args: never[]) => unknown
  yTickFormat?: (...args: never[]) => unknown
  padding?: Record<string, unknown>
  domain?: unknown[]
  activeIndex?: number | null
  interactive?: boolean
  baseline?: boolean
  endpoint?: boolean
  animation?: boolean
  ariaLabel?: string
}

/** Properties of `<tx-chart-scrubber>` (TuffEx Pro `TxChartScrubber`). */
export interface TxChartScrubberWcProps {
  pointCount?: number
  activeIndex?: number | null
  rows?: unknown[]
  timeLabel?: string
  tooltip?: boolean
  anchorMargin?: number
  disabled?: boolean
}

/** Properties of `<tx-tuff-logo-stroke>` (TuffEx Pro `TxTuffLogoStroke`). */
export interface TxTuffLogoStrokeWcProps {
  size?: string | number
  mode?: string
  durationMs?: number
  strokeColor?: string
  fillStartColor?: string
  fillEndColor?: string
  outerStartColor?: string
  outerEndColor?: string
}

/** Properties of `<tx-version-capsule>` (TuffEx Pro `TxVersionCapsule`). */
export interface TxVersionCapsuleWcProps {
  version?: string
  channel?: string
  tone?: string
  historyLabel?: string
  showHistoryLabel?: boolean
  downloadLabel?: string
  viewMoreLabel?: string
  backLabel?: string
  showViewMore?: boolean
  panel?: 'download' | 'history' | null
  disabled?: boolean
  closeOnClickOutside?: boolean
  closeOnEsc?: boolean
}

/** Properties of `<tx-version-download-panel>` (TuffEx Pro `TxVersionDownloadPanel`). */
export interface TxVersionDownloadPanelWcProps {
  notice?: Record<string, unknown>
  builds?: unknown[]
  buildsLabel?: string
  downloadLabel?: string
  emptyText?: string
}

/** Properties of `<tx-version-history-panel>` (TuffEx Pro `TxVersionHistoryPanel`). */
export interface TxVersionHistoryPanelWcProps {
  title?: string
  latest?: Record<string, unknown>
  entries?: unknown[]
  latestLabel?: string
  countLabel?: string
  notesLabel?: string
  emptyText?: string
  filters?: unknown[]
  filter?: string
  filterable?: boolean
  allFilterLabel?: string
}

/** Properties of `<tx-device-mockup>` (TuffEx Pro `TxDeviceMockup`). */
export interface TxDeviceMockupWcProps {
  device?: Record<string, unknown> | string
  scene?: string | Record<string, unknown>
  orientation?: string
  frameStyle?: string
  finish?: string
  bezelColor?: string
  bezelWidth?: number
  radius?: number
  width?: number
  height?: number
  fit?: string
  scale?: number
  maxWidth?: number | string
  maxHeight?: number | string
  perspective?: string
  interactiveTilt?: boolean
  tiltMaxAngle?: number
  shadow?: boolean | string
  framing?: string
  screenGlare?: boolean
  backdropNoise?: boolean
  animated?: boolean
  showShell?: boolean
  showCutout?: boolean
  showStatusBar?: boolean
  statusBarTheme?: string
  statusBarTime?: string
  showHomeIndicator?: boolean
  showHardwareButtons?: boolean
  browserUrl?: string
  browserTitle?: string
  browserTheme?: string
  backdrop?: string
  gradientPreset?: string
  backdropValue?: string
  stageRatio?: string
  stagePadding?: number
  src?: string
  alt?: string
  objectFit?: string
  title?: string
  watermark?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-motion-button>` (TuffEx Pro `TxMotionButton`). */
export interface TxMotionButtonWcProps {
  sourceId?: string | number
  variant?: unknown
  label?: string
  activeLabel?: string
  ariaLabel?: string
  icon?: unknown
  activeIcon?: unknown
  iconColor?: string
  activeIconColor?: string
  activeFill?: boolean
  size?: string
  disabled?: boolean
  animated?: boolean
  selected?: boolean
  count?: number
  burst?: boolean
  href?: string
  target?: string
  rel?: string
  type?: string
  iconOnly?: boolean
  hoverBackground?: string
  holdDuration?: number
  spring?: string | Record<string, unknown>
  magneticStrength?: number
  magneticRange?: number
  magneticSpring?: Record<string, unknown>
  items?: unknown[]
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
}

/** Properties of `<tx-motion-control>` (TuffEx Pro `TxMotionControl`). */
export interface TxMotionControlWcProps {
  variant?: unknown
  modelValue?: string | number | boolean
  options?: unknown[]
  items?: unknown[]
  count?: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  size?: string
  status?: string
  progress?: number
  open?: boolean
  animated?: boolean
  label?: string
  tooltip?: string
  href?: string
  target?: string
  newItem?: Record<string, unknown>
  maxItems?: number
  minItems?: number
  canBack?: boolean
  canForward?: boolean
  labels?: Record<string, unknown>
  /** Alias of `modelValue`. */
  value?: string | number | boolean
}

/** Properties of `<tx-motion-dock>` (TuffEx Pro `TxMotionDock`). */
export interface TxMotionDockWcProps {
  items?: unknown[]
  activeId?: string | number
  reorderable?: boolean
  disabled?: boolean
  paused?: boolean
  size?: string
  itemSize?: number
  magnifiedSize?: number
  distance?: number
  showLabels?: boolean
  surface?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-card-spread>` (TuffEx Pro `TxCardSpread`). */
export interface TxCardSpreadWcProps {
  items?: unknown[]
  modelValue?: number
  variant?: unknown
  expanded?: boolean
  angle?: number
  gap?: number
  yOffset?: number
  hoverIntensity?: number
  duration?: number
  colorful?: boolean
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  size?: string
  ariaLabel?: string
  expandLabel?: string
  collapseLabel?: string
  /** Alias of `modelValue`. */
  value?: number
}

/** Properties of `<tx-carousel-3d>` (TuffEx Pro `TxCarousel3D`). */
export interface TxCarousel3DWcProps {
  items?: unknown[]
  modelValue?: number
  variant?: unknown
  expanded?: boolean
  loop?: boolean
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  controls?: boolean
  dots?: boolean
  timeline?: boolean
  timelineHover?: boolean
  duration?: number
  size?: string
  ariaLabel?: string
  previousLabel?: string
  nextLabel?: string
  itemLabel?: string
  timelineLabel?: string
  /** Alias of `modelValue`. */
  value?: number
}

/** Properties of `<tx-data-mosaic>` (TuffEx Pro `TxDataMosaic`). */
export interface TxDataMosaicWcProps {
  source?: string
  src?: string
  media?: unknown
  field?: (x: number, y: number, t: number) => number
  palette?: string | string[]
  stage?: string
  cell?: number
  gap?: number
  tileRadius?: number
  digits?: string
  layout?: string
  shrink?: number
  threshold?: number
  accents?: number
  split?: number
  intro?: boolean
  cycle?: number
  speed?: number
  animated?: boolean
  paused?: boolean
  fps?: number
  aspectRatio?: string | number
  radius?: number | string
  ariaLabel?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-flip-book>` (TuffEx Pro `TxFlipBook`). */
export interface TxFlipBookWcProps {
  pages?: unknown[]
  modelValue?: number
  mode?: string
  compact?: boolean
  settings?: Record<string, unknown>
  padding?: number
  imageRadius?: number
  creaseOpacity?: number
  paperColor?: string
  shadowIntensity?: number
  loop?: boolean
  controls?: boolean
  settingsPanel?: boolean
  intro?: boolean
  introFlips?: number
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  duration?: number
  size?: string
  ariaLabel?: string
  labels?: Record<string, unknown>
  /** Alias of `modelValue`. */
  value?: number
}

/** Properties of `<tx-fold-page>` (TuffEx Pro `TxFoldPage`). */
export interface TxFoldPageWcProps {
  modelValue?: boolean
  progress?: number
  panels?: unknown[]
  count?: number
  direction?: string
  foldStyle?: string
  foldAngle?: number
  perspective?: number
  creaseOpacity?: number
  surface?: string
  surfaceColor?: string
  surfaceOpacity?: number
  size?: string
  radius?: number
  draggable?: boolean
  clickToToggle?: boolean
  stiffness?: number
  damping?: number
  disabled?: boolean
  ariaLabel?: string
  labels?: Record<string, unknown>
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-fold-corner>` (TuffEx Pro `TxFoldCorner`). */
export interface TxFoldCornerWcProps {
  modelValue?: boolean
  progress?: number
  corner?: string
  trigger?: string
  restPeel?: number
  hoverPeel?: number
  openPeel?: number
  surface?: string
  surfaceColor?: string
  surfaceOpacity?: number
  size?: string
  radius?: number
  creaseOpacity?: number
  stiffness?: number
  damping?: number
  disabled?: boolean
  ariaLabel?: string
  labels?: Record<string, unknown>
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-fusion>` (TuffEx Pro `TxFusion`). */
export interface TxFusionWcProps {
  modelValue?: boolean
  disabled?: boolean
  trigger?: string
  direction?: string
  gap?: number
  duration?: number
  easing?: string
  blur?: number
  alpha?: number
  alphaOffset?: number
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-fusion-surface>` (TuffEx Pro `TxFusionSurface`). */
export interface TxFusionSurfaceWcProps {
  buds?: unknown[]
  radius?: number
  fillet?: number
  breakAt?: number
  fill?: string
  stroke?: string
  strokeWidth?: number
  shadow?: string
  transition?: string | Record<string, unknown>
  contentBlur?: number
}

/** Properties of `<tx-glass-surface>` (TuffEx Pro `TxGlassSurface`). */
export interface TxGlassSurfaceWcProps {
  width?: string | number
  height?: string | number
  borderRadius?: number
  engine?: string
  borderWidth?: number
  brightness?: number
  opacity?: number
  blur?: number
  displace?: number
  backgroundOpacity?: number
  saturation?: number
  distortionScale?: number
  redOffset?: number
  greenOffset?: number
  blueOffset?: number
  xChannel?: string
  yChannel?: string
  mixBlendMode?: string
  bezel?: number
  thickness?: number
  ior?: number
  refraction?: number
  zoom?: number
  profile?: string
  rimLight?: number
  rimSaturation?: number
  dispersion?: number
  frost?: number
}

/** Properties of `<tx-icon-morph>` (TuffEx Pro `TxIconMorph`). */
export interface TxIconMorphWcProps {
  icon?: unknown
  from?: unknown
  to?: unknown
  progress?: number
  spring?: unknown
  reducedMotion?: 'never' | 'user' | 'always'
  size?: number | string
  color?: string
  strokeWidth?: number | string
  absoluteStrokeWidth?: boolean
  viewBox?: string
  label?: string
}

/** Properties of `<tx-image-generation>` (TuffEx Pro `TxImageGeneration`). */
export interface TxImageGenerationWcProps {
  preset?: unknown
  theme?: string
  strength?: number
  speed?: number
  pixelScale?: number
  cardBg?: string
  colors?: unknown[]
  images?: string | unknown[]
  autoReveal?: boolean
  revealDelayRange?: unknown[]
  revealInitialDelay?: number | unknown[]
  revealHoldMs?: number | unknown[]
  revealFadeOutMs?: number
  borderRadius?: number
  paused?: boolean
  fragmentShader?: string
  excludeSrcs?: (...args: never[]) => unknown
}

/** Properties of `<tx-liquid>` (TuffEx Pro `TxLiquid`). */
export interface TxLiquidWcProps {
  blur?: number
  contrast?: number
  fill?: string
  shadow?: string
  filterPadding?: number
}

/** Properties of `<tx-liquid-item>` (TuffEx Pro `TxLiquidItem`). */
export interface TxLiquidItemWcProps {
  effect?: string
  morph?: Record<string, unknown>
  move?: Record<string, unknown>
  dissolve?: boolean | number | Record<string, unknown>
  x?: number
  y?: number
  scale?: number
  transition?: string | Record<string, unknown>
  delay?: number
  observe?: boolean
  radius?: number | unknown[]
}

/** Properties of `<tx-metal-fx>` (TuffEx Pro `TxMetalFx`). */
export interface TxMetalFxWcProps {
  variant?: string
  preset?: string
  theme?: string
  strength?: number
  glowGain?: number
  paused?: boolean
  borderRadius?: number
  normalizeHostStyles?: boolean
  reflectionTargets?: unknown[]
  disableGlow?: boolean
  innerShadow?: boolean | Record<string, unknown>
  shaderScale?: number
  ringCssPx?: number
  scale?: number
  mask?: (...args: never[]) => unknown
  glowMode?: string
}

/** Properties of `<tx-metal-badge>` (TuffEx Pro `TxMetalBadge`). */
export interface TxMetalBadgeWcProps {
  children?: string
  strength?: number
  theme?: string
  scale?: number
  reflectionTargets?: unknown[]
  metalOpacity?: number
  shaderScale?: number
  core?: Record<string, unknown>
  gradient?: number
  glow?: number
  textColor?: string
}

/** Properties of `<tx-metal-text>` (TuffEx Pro `TxMetalText`). */
export interface TxMetalTextWcProps {
  children?: string
  font?: string
  color?: string
  strength?: number
  theme?: string
  reflectionTargets?: unknown[]
  innerShadow?: Record<string, unknown> | null
  glow?: boolean
  glowGain?: number
  metalOpacity?: number
  shaderScale?: number
}

/** Properties of `<tx-pixel-field>` (TuffEx Pro `TxPixelField`). */
export interface TxPixelFieldWcProps {
  preset?: string
  src?: string
  text?: string
  palette?: string | Record<string, unknown>
  stage?: string
  pixelSize?: number
  gap?: number
  density?: number
  speed?: number
  animated?: boolean
  paused?: boolean
  interactive?: boolean
  interaction?: string
  pointerRadius?: number
  pointerStrength?: number
  parallax?: number
  rippleOnClick?: boolean
  aspectRatio?: string | number
  radius?: number | string
  ariaLabel?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-text-morph>` (TuffEx Pro `TxTextMorph`). */
export interface TxTextMorphWcProps {
  text?: string | number
  tag?: string
  durationMs?: number
  easing?: string
  spring?: unknown
  scale?: boolean
  numbers?: boolean
  decimals?: number
  locale?: string
  cursorIndex?: number
  disabled?: boolean
  respectReducedMotion?: boolean
  debug?: boolean
}

/** Properties of `<tx-text-transformer>` (TuffEx Pro `TxTextTransformer`). */
export interface TxTextTransformerWcProps {
  text?: string | number
  mode?: string
  durationMs?: number
  blurPx?: number
  tag?: string
  wrap?: boolean
}

/** Properties of `<tx-touch-surface>` (TuffEx Pro `TxTouchSurface`). */
export interface TxTouchSurfaceWcProps {
  surface?: unknown
  disabled?: boolean
  selectable?: boolean
  lean?: number
  maxLean?: number
  hoverLift?: number
  pressGrow?: number
  stretch?: number
  maxStretch?: number
  swell?: number
  stiffness?: number
  damping?: number
  mode?: string
  radius?: string | number
  color?: string
  opacity?: number
  fallbackMaskOpacity?: number
  blur?: number
  filterSaturation?: number
  filterContrast?: number
  filterBrightness?: number
  saturation?: number
  brightness?: number
  backgroundOpacity?: number
  borderWidth?: number
  displace?: number
  distortionScale?: number
  refractionStrength?: number
  refractionProfile?: string
  refractionTone?: string
  refractionAngle?: number
  refractionLightX?: number
  refractionLightY?: number
  refractionHaloOpacity?: number
  redOffset?: number
  greenOffset?: number
  blueOffset?: number
  xChannel?: string
  yChannel?: string
  mixBlendMode?: unknown
  moving?: boolean
  fallbackMode?: string
  settleDelay?: number
  autoDetect?: boolean
  transitionDuration?: number
  fake?: boolean
  fakeIndex?: number
  preset?: string
  systemBackdrop?: boolean
  refractionRenderer?: string
  refractionGlassOpacity?: number
  overlayOpacity?: number
  flowLight?: string | boolean
  flowLightIntensity?: number
  tag?: string
  width?: string | number
  height?: string | number
  borderRadius?: number
  engine?: string
  bezel?: number
  thickness?: number
  ior?: number
  refraction?: number
  zoom?: number
  profile?: string
  rimLight?: number
  rimSaturation?: number
  dispersion?: number
  frost?: number
}

/** Properties of `<tx-voice-beam>` (TuffEx Pro `TxVoiceBeam`). */
export interface TxVoiceBeamWcProps {
  type?: string
  scale?: number
  stream?: unknown
  level?: number | ((...args: never[]) => unknown)
  sensitivity?: number
  threshold?: number
  attack?: number
  release?: number
  idle?: number
  breatheDuration?: number
  reach?: number
  spread?: number
  bands?: boolean
  flow?: number
  organic?: number
  processing?: boolean
  processingDuration?: number
  processingLevel?: number
  processingEase?: number
  processingTravel?: number
  processingCurve?: number
  cornerFollow?: number
  colorVariant?: string
  colors?: unknown[]
  bandColors?: Record<string, unknown>
  theme?: string
  staticColors?: boolean
  hueRange?: number
  hueDuration?: number
  active?: boolean
  paused?: boolean
  borderRadius?: number
  brightness?: number
  saturation?: number
  glowSize?: number
  strokeOpacity?: number
  innerOpacity?: number
  bloomOpacity?: number
  bend?: number
  bandStrength?: number
  bandWidth?: number
  bandPosition?: number
  bandCurve?: number
  bandSpread?: number
  bandSkew?: number
  bandOffset?: number
  bandTail?: number
  bandTailPosition?: number
  bandTailCurve?: number
  bandTailOverflow?: number
  bandAberration?: number
  distortion?: number
  distortionDetail?: number
  glowWidth?: number
  glowHeight?: number
  lobeSpacing?: number
  rangeWidth?: number
  rangeHeight?: number
  softness?: number
  coreSize?: number
  coreLight?: number
  coreLightWidth?: number
  coreLightHeight?: number
  strokeScale?: number
  innerScale?: number
  innerHeight?: number
  bloomScale?: number
  bloomHeight?: number
  strength?: number
  css?: string
}

/** Properties of `<tx-voice-ring>` (TuffEx Pro `TxVoiceRing`). */
export interface TxVoiceRingWcProps {
  type?: string
  state?: string
  size?: number
  stream?: unknown
  analyser?: unknown
  level?: number | ((...args: never[]) => unknown)
  sensitivity?: number
  threshold?: number
  attack?: number
  release?: number
  idle?: number
  calm?: number
  voiceSpeed?: number
  emotion?: string | null
  emotionColors?: Record<string, unknown>
  saturation?: number
  accent?: string | null
  gradientAngle?: number
  gradientSpin?: number
  neutral?: number
  colorBrightness?: number
  colorHue?: number
  gradientStart?: number
  gradientWidth?: number
  direction?: number | ((...args: never[]) => unknown)
  directionMove?: number
  directionPull?: number
  directionDeform?: number
  directionSquash?: number
  directionLens?: number
  directionStretch?: number
  directionSplit?: number
  directionBlur?: number
  directionBounce?: number
  directionMargin?: number
  directionBounds?: unknown
  hoverBend?: boolean | number
  theme?: string
  speed?: number
  paused?: boolean
  color?: string
  dots?: number
  dotSize?: number
  opts?: Record<string, unknown>
  frame?: (...args: never[]) => unknown
  ariaLabel?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-auto-sizer>` (TuffEx Pro `TxAutoSizer`). */
export interface TxAutoSizerWcProps {
  as?: string
  innerAs?: string
  width?: boolean
  height?: boolean
  inline?: boolean
  durationMs?: number
  easing?: string
  outerClass?: string
  innerClass?: string
  rounding?: string
  immediate?: boolean
  rafBatch?: boolean
  observeTarget?: string
}

/** Properties of `<tx-base-anchor>` (TuffEx Pro `TxBaseAnchor`). */
export interface TxBaseAnchorWcProps {
  modelValue?: boolean
  disabled?: boolean
  eager?: boolean
  placement?: string
  offset?: number
  width?: number
  minWidth?: number
  maxWidth?: number
  maxHeight?: number
  unlimitedHeight?: boolean
  matchReferenceWidth?: boolean
  referenceClass?: string | Record<string, unknown> | unknown[]
  virtualReference?: Record<string, unknown>
  disableFlip?: boolean
  animation?: Record<string, unknown>
  useCard?: boolean
  panelVariant?: string
  panelBackground?: string
  panelShadow?: string
  panelRadius?: number
  panelPadding?: number
  panelCard?: Record<string, unknown>
  surfaceMotionAdaptation?: string
  showArrow?: boolean
  arrowSize?: number
  keepAliveContent?: boolean
  closeOnClickOutside?: boolean
  closeOnEsc?: boolean
  toggleOnReferenceClick?: boolean
  hoverBridge?: boolean
  delayNode?: Record<string, unknown> | null
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-line-chart>` (TuffEx Pro `TxLineChart`). */
export interface TxLineChartWcProps {
  series?: unknown[]
  categories?: unknown[]
  xAxisName?: string
  yAxisName?: string
  showLegend?: boolean
  grid?: boolean
  zoom?: boolean
  cooperativeWheel?: boolean
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-echart>` (TuffEx Pro `TxEChart`). */
export interface TxEChartWcProps {
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  update?: string
  ariaLabel?: string
  loading?: boolean
  cooperativeWheel?: boolean
}

/** Properties of `<tx-bar-chart>` (TuffEx Pro `TxBarChart`). */
export interface TxBarChartWcProps {
  series?: unknown[]
  categories?: unknown[]
  xAxisName?: string
  yAxisName?: string
  showLegend?: boolean
  grid?: boolean
  stacked?: boolean
  horizontal?: boolean
  barWidth?: number | string
  showLabel?: boolean
  zoom?: boolean
  cooperativeWheel?: boolean
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-pie-chart>` (TuffEx Pro `TxPieChart`). */
export interface TxPieChartWcProps {
  data?: unknown[]
  donut?: boolean | number
  roseType?: boolean
  showLegend?: boolean
  labelPosition?: string
  centerLabel?: string
  unit?: string
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-funnel-chart>` (TuffEx Pro `TxFunnelChart`). */
export interface TxFunnelChartWcProps {
  data?: unknown[]
  sort?: string
  gap?: number
  minSize?: string
  maxSize?: string
  labelPosition?: string
  showLabel?: boolean
  showLegend?: boolean
  unit?: string
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-radar-chart>` (TuffEx Pro `TxRadarChart`). */
export interface TxRadarChartWcProps {
  indicators?: unknown[]
  series?: unknown[]
  shape?: string
  splitNumber?: number
  showLegend?: boolean
  showAxisName?: boolean
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-gauge-chart>` (TuffEx Pro `TxGaugeChart`). */
export interface TxGaugeChartWcProps {
  value?: number
  min?: number
  max?: number
  name?: string
  unit?: string
  precision?: number
  progress?: boolean
  segments?: number
  color?: string
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-heatmap-chart>` (TuffEx Pro `TxHeatmapChart`). */
export interface TxHeatmapChartWcProps {
  values?: unknown[]
  rows?: unknown[]
  columns?: unknown[]
  xAxisName?: string
  yAxisName?: string
  visualMap?: boolean
  min?: number
  max?: number
  showLabel?: boolean
  cellLabel?: (...args: never[]) => unknown
  unit?: string
  selectable?: boolean
  labels?: Record<string, unknown>
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-treemap-chart>` (TuffEx Pro `TxTreemapChart`). */
export interface TxTreemapChartWcProps {
  data?: unknown[]
  maxDepth?: number
  showBreadcrumb?: boolean
  showLabel?: boolean
  unit?: string
  roam?: boolean
  cooperativeWheel?: boolean
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-scatter-chart>` (TuffEx Pro `TxScatterChart`). */
export interface TxScatterChartWcProps {
  series?: unknown[]
  xAxisName?: string
  yAxisName?: string
  symbolSize?: number
  showLegend?: boolean
  grid?: boolean
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  zoom?: boolean
  cooperativeWheel?: boolean
  option?: Record<string, unknown>
  height?: number | string
  theme?: string
  ariaLabel?: string
  loading?: boolean
}

/** Properties of `<tx-sankey-chart>` (TuffEx Pro `TxSankeyChart`). */
export interface TxSankeyChartWcProps {
  nodes?: unknown[]
  links?: unknown[]
  height?: number
  width?: number
  nodeWidth?: number
  nodePadding?: number
  showNodeValues?: boolean | string
  nodeLabelLayout?: string
  formatValue?: (...args: never[]) => unknown
  showTooltip?: boolean
  defaultNodeColor?: string
  left?: number | string
  right?: number | string
  linkColor?: string
  linkOpacity?: number
  labels?: Record<string, unknown>
}

/** Properties of `<tx-timeseries-chart>` (TuffEx Pro `TxTimeseriesChart`). */
export interface TxTimeseriesChartWcProps {
  type?: string
  data?: unknown[]
  markers?: unknown[]
  thresholds?: unknown[]
  xAxisName?: string
  xAxisTickCount?: number
  xAxisTickFormat?: (...args: never[]) => unknown
  yAxisName?: string
  yAxisTickCount?: number
  yAxisMinInterval?: number
  yAxisTickFormat?: (...args: never[]) => unknown
  tooltipValueFormat?: (...args: never[]) => unknown
  tooltipMode?: string
  tooltipMaxItems?: number
  tooltipFooter?: string
  tooltipBoundary?: unknown
  tooltipFollowCursor?: string
  incomplete?: Record<string, unknown>
  gradient?: boolean
  loading?: boolean
  height?: number
  width?: number
  ariaDescription?: string
  highlightedSeries?: string | null
  clusterLabel?: (...args: never[]) => unknown
  timestampFormat?: (...args: never[]) => unknown
  zoom?: boolean
  labels?: Record<string, unknown>
}

/** Properties of `<tx-learning-curve>` (TuffEx Pro `TxLearningCurve`). */
export interface TxLearningCurveWcProps {
  runs?: unknown[]
  smoothing?: number
  showRaw?: boolean
  showBand?: boolean
  xType?: string
  zoom?: boolean
  highlightedRun?: string | null
  xAxisName?: string
  yAxisName?: string
  yAxisNameGap?: number
  xAxisTickFormat?: (...args: never[]) => unknown
  yAxisTickFormat?: (...args: never[]) => unknown
  stepFormat?: (...args: never[]) => unknown
  tooltipValueFormat?: (...args: never[]) => unknown
  height?: number
  width?: number
  ariaDescription?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-mono-chart>` (TuffEx Pro `TxMonoChart`). */
export interface TxMonoChartWcProps {
  variant?: unknown
  data?: Record<string, unknown>
  width?: number
  height?: number
  title?: string
  ariaLabel?: string
  compact?: boolean
  seriesMode?: string
  layout?: string
  curve?: string
  showLine?: boolean
  controls?: boolean
  periods?: unknown[]
  period?: string
  periodData?: Record<string, unknown>
  centerMetric?: string | number
  centerLabel?: string
  showTooltip?: boolean
  showLegend?: boolean
  showMonths?: boolean
  months?: number
  cellSize?: number
  accent?: string | unknown[]
  accentColor?: string
  open?: boolean
  defaultOpen?: boolean
  year?: number
  username?: string
  activityLoader?: (...args: never[]) => unknown
  labels?: Record<string, unknown>
  locale?: string
  formatValue?: (...args: never[]) => unknown
  formatX?: (...args: never[]) => unknown
}

/** Properties of `<tx-dither-chart>` (TuffEx Pro `TxDitherChart`). */
export interface TxDitherChartWcProps {
  variant?: unknown
  pattern?: unknown
  periods?: unknown[]
  period?: string
  activeKeys?: unknown[]
  selectedSeries?: string
  hover?: Record<string, unknown> | null
  dateCursor?: number | null
  title?: string
  description?: string
  labels?: Record<string, unknown>
  height?: number
  compact?: boolean
  animated?: boolean
  size?: string
  maxValue?: number
  showLegend?: boolean
  indicator?: string
  formatValue?: (...args: never[]) => unknown
  series?: unknown[]
  nodes?: unknown[]
  cells?: unknown[]
}

/** Properties of `<tx-bubble-map>` (TuffEx Pro `TxBubbleMap`). */
export interface TxBubbleMapWcProps {
  data?: unknown[]
  lng?: string | ((...args: never[]) => unknown)
  lat?: string | ((...args: never[]) => unknown)
  value?: string | ((...args: never[]) => unknown)
  name?: string | ((...args: never[]) => unknown)
  minRadius?: number
  maxRadius?: number
  bubbleSize?: (...args: never[]) => unknown
  bubbleColor?: string | ((...args: never[]) => unknown)
  bubbleBorderColor?: string | ((...args: never[]) => unknown)
  bubbleBorderWidth?: number | ((...args: never[]) => unknown)
  geoJson?: Record<string, unknown>
  center?: unknown[]
  zoom?: number
  roam?: boolean
  projection?: ((...args: never[]) => unknown) | Record<string, unknown> | null
  showTooltip?: boolean
  valueFormat?: (...args: never[]) => unknown
  aspectRatio?: number | string
  height?: number
  width?: number
  labels?: Record<string, unknown>
}

/** Properties of `<tx-choropleth-map>` (TuffEx Pro `TxChoroplethMap`). */
export interface TxChoroplethMapWcProps {
  data?: unknown[]
  name?: string | ((...args: never[]) => unknown)
  value?: string | ((...args: never[]) => unknown)
  nameProperty?: string
  colorRange?: unknown[]
  min?: number
  max?: number
  noDataColor?: string
  showLegend?: boolean
  geoJson?: Record<string, unknown>
  center?: unknown[]
  zoom?: number
  roam?: boolean
  projection?: ((...args: never[]) => unknown) | Record<string, unknown> | null
  showTooltip?: boolean
  valueFormat?: (...args: never[]) => unknown
  aspectRatio?: number | string
  height?: number
  width?: number
  labels?: Record<string, unknown>
}

/** Properties of `<tx-code-editor>` (TuffEx Pro `TxCodeEditor`). */
export interface TxCodeEditorWcProps {
  modelValue?: string
  language?: string
  theme?: string
  viewMode?: string
  viewModeToggle?: boolean
  readOnly?: boolean
  lineNumbers?: boolean
  lineWrapping?: boolean
  placeholder?: string
  tabSize?: number
  formatOnBlur?: boolean
  formatOnInit?: boolean
  lint?: boolean
  search?: boolean
  completion?: boolean
  extensions?: unknown[]
  /** Alias of `modelValue`. */
  value?: string
}

/** Properties of `<tx-code-editor-toolbar>` (TuffEx Pro `TxCodeEditorToolbar`). */
export interface TxCodeEditorToolbarWcProps {
  actions?: unknown[]
  compact?: boolean
}

/** Properties of `<tx-command-palette>` (TuffEx Pro `TxCommandPalette`). */
export interface TxCommandPaletteWcProps {
  modelValue?: boolean
  commands?: unknown[]
  placeholder?: string
  emptyText?: string
  maxHeight?: number
  autoFocus?: boolean
  closeOnSelect?: boolean
  overlayClass?: string | unknown[] | Record<string, unknown>
  panelClass?: string | unknown[] | Record<string, unknown>
  query?: string
  ariaLabel?: string
  surface?: string
  surfaceColor?: string
  surfaceOpacity?: number
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-diff-table>` (TuffEx Pro `TxDiffTable`). */
export interface TxDiffTableWcProps {
  columns?: unknown[]
  rows?: unknown[]
  title?: string
  play?: string
  stageDelays?: unknown[]
  duration?: number
  selectable?: boolean
  modelValue?: unknown[]
  footer?: boolean
  hint?: string
  summaryFormatter?: (...args: never[]) => unknown
  applyLabelFormatter?: (...args: never[]) => unknown
  rowToggleLabelFormatter?: (...args: never[]) => unknown
  /** Alias of `modelValue`. */
  value?: unknown[]
}

/** Properties of `<tx-distortion-wave>` (TuffEx Pro `TxDistortionWave`). */
export interface TxDistortionWaveWcProps {
  revealed?: boolean
  type?: string
  source?: unknown
  focus?: Record<string, unknown> | null
  waveStyle?: Record<string, unknown>
  palette?: string | Record<string, unknown>
  scale?: number | string
  cornerRadius?: number
  scrub?: number | null
  capture?: boolean | ((...args: never[]) => unknown)
  live?: boolean | string
  prewarm?: boolean
  resolution?: number
  reducedMotion?: string
}

/** Properties of `<tx-flip-overlay>` (TuffEx Pro `TxFlipOverlay`). */
export interface TxFlipOverlayWcProps {
  modelValue?: boolean
  source?: unknown
  sourceRadius?: string | null
  duration?: number
  rotateX?: number
  rotateY?: number
  tiltRange?: number
  perspective?: number
  speedBoost?: number
  speedBoostAt?: number
  easeOut?: string
  easeIn?: string
  maskClosable?: boolean
  preventAccidentalClose?: boolean
  transitionName?: string
  maskClass?: string
  cardClass?: string
  cardStyle?: unknown
  globalMask?: boolean
  border?: string
  surface?: string
  surfaceColor?: string
  surfaceOpacity?: number
  header?: boolean
  headerTitle?: string
  headerDesc?: string
  closable?: boolean
  closeAriaLabel?: string
  scrollable?: boolean
  randomTilt?: boolean
  expanded?: boolean
  animating?: boolean
  /** Alias of `modelValue`. */
  open?: boolean
}

/** Properties of `<tx-floating>` (TuffEx Pro `TxFloating`). */
export interface TxFloatingWcProps {
  sensitivity?: number
  easingFactor?: number
  disabled?: boolean
}

/** Properties of `<tx-floating-element>` (TuffEx Pro `TxFloatingElement`). */
export interface TxFloatingElementWcProps {
  depth?: number
}

/** Properties of `<tx-markdown-editor>` (TuffEx Pro `TxMarkdownEditor`). */
export interface TxMarkdownEditorWcProps {
  modelValue?: string
  placeholder?: string
  mode?: string
  defaultMode?: string
  disabled?: boolean
  readonly?: boolean
  sanitize?: boolean
  theme?: string
  toolbar?: boolean
  toolbarActions?: unknown[]
  minHeight?: string | number
  maxHeight?: string | number
  ariaLabel?: string
  linkPrompt?: (...args: never[]) => unknown
  math?: boolean
  emoji?: boolean
  emojiPacks?: unknown[]
  highlight?: boolean
  callouts?: boolean
  codeTheme?: unknown
  slash?: boolean
  bubble?: boolean
  ai?: (...args: never[]) => unknown
  uploadImage?: (...args: never[]) => unknown
  comments?: unknown[]
  commentsOpen?: boolean
  user?: Record<string, unknown>
  collaboration?: Record<string, unknown>
  statusBar?: boolean
  labels?: Record<string, unknown>
  /** Alias of `modelValue`. */
  value?: string
}

/** Properties of `<tx-morph>` (TuffEx Pro `TxMorph`). */
export interface TxMorphWcProps {
  morphKey?: string | number
  radius?: number | string
  fill?: string
  inset?: number | string
  spring?: string | Record<string, unknown>
  width?: boolean
  height?: boolean
  tag?: string
}

/** Properties of `<tx-motion>` (TuffEx Pro `TxMotion`). */
export interface TxMotionWcProps {
  variant?: unknown
  as?: string
  enabled?: boolean
  disabled?: boolean
  label?: string
  duration?: number
  delay?: number
  xOffset?: number
  yOffset?: number
  initialScale?: number
  initialBlur?: number
  maxTilt?: number
  range?: number
  strength?: number
  spring?: Record<string, unknown>
  glowColor?: string
  glowSize?: number
  cursorSize?: number
  cursorCount?: number
  global?: boolean
  scrollContainer?: unknown
  progressHeight?: number
  stickyTop?: number
  items?: unknown[]
  once?: boolean
  rootMargin?: string
  stateKey?: string | number | boolean
  transition?: string | Record<string, unknown>
}

/** Properties of `<tx-motion-form>` (TuffEx Pro `TxMotionForm`). */
export interface TxMotionFormWcProps {
  variant?: unknown
  modelValue?: string | number | boolean | unknown[]
  label?: string
  placeholder?: string
  description?: string
  size?: string
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  status?: string
  error?: string
  validationKey?: string | number
  labels?: Record<string, unknown>
  options?: unknown[]
  inputType?: string
  autocomplete?: string
  passwordVisible?: boolean
  rows?: number
  maxRows?: number
  maxLength?: number
  accept?: string
  multiple?: boolean
  maxFiles?: number
  min?: number
  max?: number
  step?: number
  formatValue?: (...args: never[]) => unknown
  nativeType?: string
  motion?: boolean
  /** Alias of `modelValue`. */
  value?: string | number | boolean | unknown[]
}

/** Properties of `<tx-motion-transition>` (TuffEx Pro `TxMotionTransition`). */
export interface TxMotionTransitionWcProps {
  modelValue?: string | number
  variant?: unknown
  mode?: string
  open?: boolean
  transition?: string | Record<string, unknown>
  duration?: number
  speed?: number
  replayKey?: string | number
  disabled?: boolean
  title?: string
  ariaLabel?: string
  closeLabel?: string
  closable?: boolean
  maskClosable?: boolean
  escapeClosable?: boolean
  width?: string
  size?: string
}

/** Properties of `<tx-physics-motion>` (TuffEx Pro `TxPhysicsMotion`). */
export interface TxPhysicsMotionWcProps {
  variant?: unknown
  trigger?: string
  loop?: boolean
  paused?: boolean
  disabled?: boolean
  draggable?: boolean
  replayKey?: string | number
  speed?: number
  size?: string
  ariaLabel?: string
  labels?: Record<string, unknown>
}

/** Properties of `<tx-resize-box>` (TuffEx Pro `TxResizeBox`). */
export interface TxResizeBoxWcProps {
  as?: string
  width?: number | string
  height?: number | string
  duration?: number
  easing?: string
  disabled?: boolean
  clip?: boolean
}

/** Properties of `<tx-search-panel>` (TuffEx Pro `TxSearchPanel`). */
export interface TxSearchPanelWcProps {
  modelValue?: string
  items?: unknown[]
  placeholder?: string
  ariaLabel?: string
  idleCount?: number
  emptyThreshold?: number
  emptyTitle?: string
  emptyDescription?: string
  clearLabel?: string
  listLabel?: string
  minHeight?: number | string
  filter?: (...args: never[]) => unknown
  clearable?: boolean
  disabled?: boolean
  /** Alias of `modelValue`. */
  value?: string
}

/** Properties of `<tx-stagger>` (TuffEx Pro `TxStagger`). */
export interface TxStaggerWcProps {
  tag?: string
  appear?: boolean
  name?: string
  duration?: number
  delayStep?: number
  delayBase?: number
  easing?: string
}

/** Properties of `<tx-terminal>` (TuffEx Pro `TxTerminal`). */
export interface TxTerminalWcProps {
  readOnly?: boolean
  autoFocus?: boolean
  autoScroll?: boolean
  lines?: unknown[]
  cols?: number
  rows?: number
  fontSize?: number
  fontFamily?: string
  theme?: unknown
  screenReaderMode?: boolean
  labels?: Record<string, unknown>
}

/** Properties of `<tx-transition>` (TuffEx Pro `TxTransition`). */
export interface TxTransitionWcProps {
  preset?: string
  group?: boolean
  tag?: string
  appear?: boolean
  mode?: string
  duration?: number
  easing?: string
  show?: boolean
}

/** Properties of `<tx-transition-fade>` (TuffEx Pro `TxTransitionFade`). */
export interface TxTransitionFadeWcProps {
  group?: boolean
  tag?: string
  appear?: boolean
  mode?: string
  duration?: number
  easing?: string
  show?: boolean
}

/** Properties of `<tx-transition-push>` (TuffEx Pro `TxTransitionPush`). */
export interface TxTransitionPushWcProps {
  direction?: string
  duration?: number
  easing?: string
  height?: boolean
  appear?: boolean
  show?: boolean
}

/** Properties of `<tx-transition-rebound>` (TuffEx Pro `TxTransitionRebound`). */
export interface TxTransitionReboundWcProps {
  group?: boolean
  tag?: string
  appear?: boolean
  mode?: string
  duration?: number
  easing?: string
  show?: boolean
}

/** Properties of `<tx-transition-slide-fade>` (TuffEx Pro `TxTransitionSlideFade`). */
export interface TxTransitionSlideFadeWcProps {
  group?: boolean
  tag?: string
  appear?: boolean
  mode?: string
  duration?: number
  easing?: string
  show?: boolean
}

/** Properties of `<tx-transition-smooth-size>` (TuffEx Pro `TxTransitionSmoothSize`). */
export interface TxTransitionSmoothSizeWcProps {
  appear?: boolean
  mode?: string
  duration?: number
  easing?: string
  width?: boolean
  height?: boolean
  motion?: string
  show?: boolean
}

/** Properties of `<tx-virtual-list>` (TuffEx Pro `TxVirtualList`). */
export interface TxVirtualListWcProps {
  items?: unknown[]
  itemHeight?: number
  height?: number | string
  overscan?: number
  itemKey?: string | ((...args: never[]) => unknown)
  renderItem?: (item: unknown, index: number) => string | Node | null | undefined
}

/** Properties of `<tx-crystalized-ball>` (TuffEx Pro `TxCrystalizedBall`). */
export interface TxCrystalizedBallWcProps {
  preset?: string
  color?: string
  theme?: string
  size?: number
  strands?: number
  crackle?: number
  flares?: number
  glow?: number
  haze?: number
  sparks?: number
  particleCount?: number
  fill?: number
  motion?: string
  particleShape?: string
  depth?: number
  twinkle?: number
  speed?: number
  dustSpeed?: number
  sway?: number
  interactive?: boolean
  hoverStrength?: number
  paused?: boolean
}

/** Properties of `<tx-deployment-deck>` (TuffEx Pro `TxDeploymentDeck`). */
export interface TxDeploymentDeckWcProps {
  stages?: unknown[]
  activeIndex?: number
  maxVisibleStack?: number
  stackOffset?: number
  matrixRows?: number
  matrixHeight?: number
  showMatrix?: boolean
  interactive?: boolean
  theme?: string
  paused?: boolean
  ariaLabel?: string
}

/** Properties of `<tx-gradient-ascii>` (TuffEx Pro `TxGradientAscii`). */
export interface TxGradientAsciiWcProps {
  preset?: string
  colors?: string[]
  shape?: string
  characters?: string
  cellSize?: number
  density?: number
  glyphOpacity?: number
  gradientOpacity?: number
  glow?: number
  flicker?: number
  softness?: number
  scale?: number
  flow?: number
  speed?: number
  grain?: number
  scrambleRadius?: number
  clickEffect?: string
  interactive?: boolean
  theme?: string
  paused?: boolean
}

/** Properties of `<tx-micro-slats>` (TuffEx Pro `TxMicroSlats`). */
export interface TxMicroSlatsWcProps {
  preset?: string
  color?: string
  glintColor?: string
  backgroundColor?: string
  slatWidth?: number
  slatHeight?: number
  gap?: number
  roundness?: number
  scale?: number
  speed?: number
  direction?: number
  chop?: number
  stretch?: number
  glint?: number
  contrast?: number
  perspective?: number
  fog?: number
  interactive?: boolean
  cursorStrength?: number
  cursorSize?: number
  trail?: number
  paused?: boolean
}

/** Properties of `<tx-paper-crumple>` (TuffEx Pro `TxPaperCrumple`). */
export interface TxPaperCrumpleWcProps {
  src?: string
  alt?: string
  releaseMode?: string
  crumpleAmount?: number
  holdDuration?: number
  releaseDuration?: number
  creaseStrength?: number
  foldDensity?: number
  foldSharpness?: number
  wrinkleDepth?: number
  paperGrain?: number
  roughness?: number
  paperBack?: string
  lightStrength?: number
  lightAngle?: number
  shadows?: boolean
  shadowOpacity?: number
  draggable?: boolean
  dragTilt?: number
  dropRadius?: number
  returnToCenter?: boolean
  imageFit?: string
  width?: number
  height?: number
  rotation?: number
  foldSeed?: number
  disabled?: boolean
}

export interface TxProCustomElementPropsMap {
  'tx-allocation-bar': TxAllocationBarWcProps
  'tx-base-surface': TxBaseSurfaceWcProps
  'tx-border-beam': TxBorderBeamWcProps
  'tx-corner-overlay': TxCornerOverlayWcProps
  'tx-edge-fade-mask': TxEdgeFadeMaskWcProps
  'tx-flow-light': TxFlowLightWcProps
  'tx-glow-text': TxGlowTextWcProps
  'tx-gradient-border': TxGradientBorderWcProps
  'tx-gradual-blur': TxGradualBlurWcProps
  'tx-keyframe-stroke-text': TxKeyframeStrokeTextWcProps
  'tx-metric-card': TxMetricCardWcProps
  'tx-motion-loader': TxMotionLoaderWcProps
  'tx-motion-metric': TxMotionMetricWcProps
  'tx-motion-text': TxMotionTextWcProps
  'tx-neon-text': TxNeonTextWcProps
  'tx-outline-border': TxOutlineBorderWcProps
  'tx-prism-glow': TxPrismGlowWcProps
  'tx-signal-meter': TxSignalMeterWcProps
  'tx-spark-chart': TxSparkChartWcProps
  'tx-chart-scrubber': TxChartScrubberWcProps
  'tx-tuff-logo-stroke': TxTuffLogoStrokeWcProps
  'tx-version-capsule': TxVersionCapsuleWcProps
  'tx-version-download-panel': TxVersionDownloadPanelWcProps
  'tx-version-history-panel': TxVersionHistoryPanelWcProps
  'tx-device-mockup': TxDeviceMockupWcProps
  'tx-motion-button': TxMotionButtonWcProps
  'tx-motion-control': TxMotionControlWcProps
  'tx-motion-dock': TxMotionDockWcProps
  'tx-card-spread': TxCardSpreadWcProps
  'tx-carousel-3d': TxCarousel3DWcProps
  'tx-data-mosaic': TxDataMosaicWcProps
  'tx-flip-book': TxFlipBookWcProps
  'tx-fold-page': TxFoldPageWcProps
  'tx-fold-corner': TxFoldCornerWcProps
  'tx-fusion': TxFusionWcProps
  'tx-fusion-surface': TxFusionSurfaceWcProps
  'tx-glass-surface': TxGlassSurfaceWcProps
  'tx-gradient-ascii': TxGradientAsciiWcProps
  'tx-icon-morph': TxIconMorphWcProps
  'tx-image-generation': TxImageGenerationWcProps
  'tx-liquid': TxLiquidWcProps
  'tx-liquid-item': TxLiquidItemWcProps
  'tx-metal-fx': TxMetalFxWcProps
  'tx-metal-badge': TxMetalBadgeWcProps
  'tx-metal-text': TxMetalTextWcProps
  'tx-micro-slats': TxMicroSlatsWcProps
  'tx-paper-crumple': TxPaperCrumpleWcProps
  'tx-pixel-field': TxPixelFieldWcProps
  'tx-crystalized-ball': TxCrystalizedBallWcProps
  'tx-deployment-deck': TxDeploymentDeckWcProps
  'tx-text-morph': TxTextMorphWcProps
  'tx-text-transformer': TxTextTransformerWcProps
  'tx-touch-surface': TxTouchSurfaceWcProps
  'tx-voice-beam': TxVoiceBeamWcProps
  'tx-voice-ring': TxVoiceRingWcProps
  'tx-auto-sizer': TxAutoSizerWcProps
  'tx-base-anchor': TxBaseAnchorWcProps
  'tx-line-chart': TxLineChartWcProps
  'tx-echart': TxEChartWcProps
  'tx-bar-chart': TxBarChartWcProps
  'tx-pie-chart': TxPieChartWcProps
  'tx-funnel-chart': TxFunnelChartWcProps
  'tx-radar-chart': TxRadarChartWcProps
  'tx-gauge-chart': TxGaugeChartWcProps
  'tx-heatmap-chart': TxHeatmapChartWcProps
  'tx-treemap-chart': TxTreemapChartWcProps
  'tx-scatter-chart': TxScatterChartWcProps
  'tx-sankey-chart': TxSankeyChartWcProps
  'tx-timeseries-chart': TxTimeseriesChartWcProps
  'tx-learning-curve': TxLearningCurveWcProps
  'tx-mono-chart': TxMonoChartWcProps
  'tx-dither-chart': TxDitherChartWcProps
  'tx-bubble-map': TxBubbleMapWcProps
  'tx-choropleth-map': TxChoroplethMapWcProps
  'tx-code-editor': TxCodeEditorWcProps
  'tx-code-editor-toolbar': TxCodeEditorToolbarWcProps
  'tx-command-palette': TxCommandPaletteWcProps
  'tx-diff-table': TxDiffTableWcProps
  'tx-distortion-wave': TxDistortionWaveWcProps
  'tx-flip-overlay': TxFlipOverlayWcProps
  'tx-floating': TxFloatingWcProps
  'tx-floating-element': TxFloatingElementWcProps
  'tx-markdown-editor': TxMarkdownEditorWcProps
  'tx-morph': TxMorphWcProps
  'tx-motion': TxMotionWcProps
  'tx-motion-form': TxMotionFormWcProps
  'tx-motion-transition': TxMotionTransitionWcProps
  'tx-physics-motion': TxPhysicsMotionWcProps
  'tx-resize-box': TxResizeBoxWcProps
  'tx-search-panel': TxSearchPanelWcProps
  'tx-stagger': TxStaggerWcProps
  'tx-terminal': TxTerminalWcProps
  'tx-transition': TxTransitionWcProps
  'tx-transition-fade': TxTransitionFadeWcProps
  'tx-transition-push': TxTransitionPushWcProps
  'tx-transition-rebound': TxTransitionReboundWcProps
  'tx-transition-slide-fade': TxTransitionSlideFadeWcProps
  'tx-transition-smooth-size': TxTransitionSmoothSizeWcProps
  'tx-virtual-list': TxVirtualListWcProps
}

declare global {
  interface HTMLElementTagNameMap {
    'tx-allocation-bar': TxCustomElement<'tx-allocation-bar'>
    'tx-base-surface': TxCustomElement<'tx-base-surface'>
    'tx-border-beam': TxCustomElement<'tx-border-beam'>
    'tx-corner-overlay': TxCustomElement<'tx-corner-overlay'>
    'tx-edge-fade-mask': TxCustomElement<'tx-edge-fade-mask'>
    'tx-flow-light': TxCustomElement<'tx-flow-light'>
    'tx-glow-text': TxCustomElement<'tx-glow-text'>
    'tx-gradient-border': TxCustomElement<'tx-gradient-border'>
    'tx-gradual-blur': TxCustomElement<'tx-gradual-blur'>
    'tx-keyframe-stroke-text': TxCustomElement<'tx-keyframe-stroke-text'>
    'tx-metric-card': TxCustomElement<'tx-metric-card'>
    'tx-motion-loader': TxCustomElement<'tx-motion-loader'>
    'tx-motion-metric': TxCustomElement<'tx-motion-metric'>
    'tx-motion-text': TxCustomElement<'tx-motion-text'>
    'tx-neon-text': TxCustomElement<'tx-neon-text'>
    'tx-outline-border': TxCustomElement<'tx-outline-border'>
    'tx-prism-glow': TxCustomElement<'tx-prism-glow'>
    'tx-signal-meter': TxCustomElement<'tx-signal-meter'>
    'tx-spark-chart': TxCustomElement<'tx-spark-chart'>
    'tx-chart-scrubber': TxCustomElement<'tx-chart-scrubber'>
    'tx-tuff-logo-stroke': TxCustomElement<'tx-tuff-logo-stroke'>
    'tx-version-capsule': TxCustomElement<'tx-version-capsule'>
    'tx-version-download-panel': TxCustomElement<'tx-version-download-panel'>
    'tx-version-history-panel': TxCustomElement<'tx-version-history-panel'>
    'tx-device-mockup': TxCustomElement<'tx-device-mockup'>
    'tx-motion-button': TxCustomElement<'tx-motion-button'>
    'tx-motion-control': TxCustomElement<'tx-motion-control'>
    'tx-motion-dock': TxCustomElement<'tx-motion-dock'>
    'tx-card-spread': TxCustomElement<'tx-card-spread'>
    'tx-carousel-3d': TxCustomElement<'tx-carousel-3d'>
    'tx-crystalized-ball': TxCustomElement<'tx-crystalized-ball'>
    'tx-data-mosaic': TxCustomElement<'tx-data-mosaic'>
    'tx-deployment-deck': TxCustomElement<'tx-deployment-deck'>
    'tx-flip-book': TxCustomElement<'tx-flip-book'>
    'tx-fold-page': TxCustomElement<'tx-fold-page'>
    'tx-fold-corner': TxCustomElement<'tx-fold-corner'>
    'tx-fusion': TxCustomElement<'tx-fusion'>
    'tx-fusion-surface': TxCustomElement<'tx-fusion-surface'>
    'tx-glass-surface': TxCustomElement<'tx-glass-surface'>
    'tx-gradient-ascii': TxCustomElement<'tx-gradient-ascii'>
    'tx-icon-morph': TxCustomElement<'tx-icon-morph'>
    'tx-image-generation': TxCustomElement<'tx-image-generation'>
    'tx-liquid': TxCustomElement<'tx-liquid'>
    'tx-liquid-item': TxCustomElement<'tx-liquid-item'>
    'tx-metal-fx': TxCustomElement<'tx-metal-fx'>
    'tx-metal-badge': TxCustomElement<'tx-metal-badge'>
    'tx-metal-text': TxCustomElement<'tx-metal-text'>
    'tx-micro-slats': TxCustomElement<'tx-micro-slats'>
    'tx-paper-crumple': TxCustomElement<'tx-paper-crumple'>
    'tx-pixel-field': TxCustomElement<'tx-pixel-field'>
    'tx-text-morph': TxCustomElement<'tx-text-morph'>
    'tx-text-transformer': TxCustomElement<'tx-text-transformer'>
    'tx-touch-surface': TxCustomElement<'tx-touch-surface'>
    'tx-voice-beam': TxCustomElement<'tx-voice-beam'>
    'tx-voice-ring': TxCustomElement<'tx-voice-ring'>
    'tx-auto-sizer': TxCustomElement<'tx-auto-sizer'>
    'tx-base-anchor': TxCustomElement<'tx-base-anchor'>
    'tx-line-chart': TxCustomElement<'tx-line-chart'>
    'tx-echart': TxCustomElement<'tx-echart'>
    'tx-bar-chart': TxCustomElement<'tx-bar-chart'>
    'tx-pie-chart': TxCustomElement<'tx-pie-chart'>
    'tx-funnel-chart': TxCustomElement<'tx-funnel-chart'>
    'tx-radar-chart': TxCustomElement<'tx-radar-chart'>
    'tx-gauge-chart': TxCustomElement<'tx-gauge-chart'>
    'tx-heatmap-chart': TxCustomElement<'tx-heatmap-chart'>
    'tx-treemap-chart': TxCustomElement<'tx-treemap-chart'>
    'tx-scatter-chart': TxCustomElement<'tx-scatter-chart'>
    'tx-sankey-chart': TxCustomElement<'tx-sankey-chart'>
    'tx-timeseries-chart': TxCustomElement<'tx-timeseries-chart'>
    'tx-learning-curve': TxCustomElement<'tx-learning-curve'>
    'tx-mono-chart': TxCustomElement<'tx-mono-chart'>
    'tx-dither-chart': TxCustomElement<'tx-dither-chart'>
    'tx-bubble-map': TxCustomElement<'tx-bubble-map'>
    'tx-choropleth-map': TxCustomElement<'tx-choropleth-map'>
    'tx-code-editor': TxCustomElement<'tx-code-editor'>
    'tx-code-editor-toolbar': TxCustomElement<'tx-code-editor-toolbar'>
    'tx-command-palette': TxCustomElement<'tx-command-palette'>
    'tx-diff-table': TxCustomElement<'tx-diff-table'>
    'tx-distortion-wave': TxCustomElement<'tx-distortion-wave'>
    'tx-flip-overlay': TxCustomElement<'tx-flip-overlay'>
    'tx-floating': TxCustomElement<'tx-floating'>
    'tx-floating-element': TxCustomElement<'tx-floating-element'>
    'tx-markdown-editor': TxCustomElement<'tx-markdown-editor'>
    'tx-morph': TxCustomElement<'tx-morph'>
    'tx-motion': TxCustomElement<'tx-motion'>
    'tx-motion-form': TxCustomElement<'tx-motion-form'>
    'tx-motion-transition': TxCustomElement<'tx-motion-transition'>
    'tx-physics-motion': TxCustomElement<'tx-physics-motion'>
    'tx-resize-box': TxCustomElement<'tx-resize-box'>
    'tx-search-panel': TxCustomElement<'tx-search-panel'>
    'tx-stagger': TxCustomElement<'tx-stagger'>
    'tx-terminal': TxCustomElement<'tx-terminal'>
    'tx-transition': TxCustomElement<'tx-transition'>
    'tx-transition-fade': TxCustomElement<'tx-transition-fade'>
    'tx-transition-push': TxCustomElement<'tx-transition-push'>
    'tx-transition-rebound': TxCustomElement<'tx-transition-rebound'>
    'tx-transition-slide-fade': TxCustomElement<'tx-transition-slide-fade'>
    'tx-transition-smooth-size': TxCustomElement<'tx-transition-smooth-size'>
    'tx-virtual-list': TxCustomElement<'tx-virtual-list'>
  }
}

declare module 'vue' {
  interface GlobalComponents {
    'tx-allocation-bar': TuffexVueCustomElements['tx-allocation-bar']
    'tx-base-surface': TuffexVueCustomElements['tx-base-surface']
    'tx-border-beam': TuffexVueCustomElements['tx-border-beam']
    'tx-corner-overlay': TuffexVueCustomElements['tx-corner-overlay']
    'tx-edge-fade-mask': TuffexVueCustomElements['tx-edge-fade-mask']
    'tx-flow-light': TuffexVueCustomElements['tx-flow-light']
    'tx-glow-text': TuffexVueCustomElements['tx-glow-text']
    'tx-gradient-border': TuffexVueCustomElements['tx-gradient-border']
    'tx-gradual-blur': TuffexVueCustomElements['tx-gradual-blur']
    'tx-keyframe-stroke-text': TuffexVueCustomElements['tx-keyframe-stroke-text']
    'tx-metric-card': TuffexVueCustomElements['tx-metric-card']
    'tx-motion-loader': TuffexVueCustomElements['tx-motion-loader']
    'tx-motion-metric': TuffexVueCustomElements['tx-motion-metric']
    'tx-motion-text': TuffexVueCustomElements['tx-motion-text']
    'tx-neon-text': TuffexVueCustomElements['tx-neon-text']
    'tx-outline-border': TuffexVueCustomElements['tx-outline-border']
    'tx-prism-glow': TuffexVueCustomElements['tx-prism-glow']
    'tx-signal-meter': TuffexVueCustomElements['tx-signal-meter']
    'tx-spark-chart': TuffexVueCustomElements['tx-spark-chart']
    'tx-chart-scrubber': TuffexVueCustomElements['tx-chart-scrubber']
    'tx-tuff-logo-stroke': TuffexVueCustomElements['tx-tuff-logo-stroke']
    'tx-version-capsule': TuffexVueCustomElements['tx-version-capsule']
    'tx-version-download-panel': TuffexVueCustomElements['tx-version-download-panel']
    'tx-version-history-panel': TuffexVueCustomElements['tx-version-history-panel']
    'tx-device-mockup': TuffexVueCustomElements['tx-device-mockup']
    'tx-motion-button': TuffexVueCustomElements['tx-motion-button']
    'tx-motion-control': TuffexVueCustomElements['tx-motion-control']
    'tx-motion-dock': TuffexVueCustomElements['tx-motion-dock']
    'tx-card-spread': TuffexVueCustomElements['tx-card-spread']
    'tx-carousel-3d': TuffexVueCustomElements['tx-carousel-3d']
    'tx-crystalized-ball': TuffexVueCustomElements['tx-crystalized-ball']
    'tx-data-mosaic': TuffexVueCustomElements['tx-data-mosaic']
    'tx-deployment-deck': TuffexVueCustomElements['tx-deployment-deck']
    'tx-flip-book': TuffexVueCustomElements['tx-flip-book']
    'tx-fold-page': TuffexVueCustomElements['tx-fold-page']
    'tx-fold-corner': TuffexVueCustomElements['tx-fold-corner']
    'tx-fusion': TuffexVueCustomElements['tx-fusion']
    'tx-fusion-surface': TuffexVueCustomElements['tx-fusion-surface']
    'tx-glass-surface': TuffexVueCustomElements['tx-glass-surface']
    'tx-gradient-ascii': TuffexVueCustomElements['tx-gradient-ascii']
    'tx-icon-morph': TuffexVueCustomElements['tx-icon-morph']
    'tx-image-generation': TuffexVueCustomElements['tx-image-generation']
    'tx-liquid': TuffexVueCustomElements['tx-liquid']
    'tx-liquid-item': TuffexVueCustomElements['tx-liquid-item']
    'tx-metal-fx': TuffexVueCustomElements['tx-metal-fx']
    'tx-metal-badge': TuffexVueCustomElements['tx-metal-badge']
    'tx-metal-text': TuffexVueCustomElements['tx-metal-text']
    'tx-micro-slats': TuffexVueCustomElements['tx-micro-slats']
    'tx-paper-crumple': TuffexVueCustomElements['tx-paper-crumple']
    'tx-pixel-field': TuffexVueCustomElements['tx-pixel-field']
    'tx-text-morph': TuffexVueCustomElements['tx-text-morph']
    'tx-text-transformer': TuffexVueCustomElements['tx-text-transformer']
    'tx-touch-surface': TuffexVueCustomElements['tx-touch-surface']
    'tx-voice-beam': TuffexVueCustomElements['tx-voice-beam']
    'tx-voice-ring': TuffexVueCustomElements['tx-voice-ring']
    'tx-auto-sizer': TuffexVueCustomElements['tx-auto-sizer']
    'tx-base-anchor': TuffexVueCustomElements['tx-base-anchor']
    'tx-line-chart': TuffexVueCustomElements['tx-line-chart']
    'tx-echart': TuffexVueCustomElements['tx-echart']
    'tx-bar-chart': TuffexVueCustomElements['tx-bar-chart']
    'tx-pie-chart': TuffexVueCustomElements['tx-pie-chart']
    'tx-funnel-chart': TuffexVueCustomElements['tx-funnel-chart']
    'tx-radar-chart': TuffexVueCustomElements['tx-radar-chart']
    'tx-gauge-chart': TuffexVueCustomElements['tx-gauge-chart']
    'tx-heatmap-chart': TuffexVueCustomElements['tx-heatmap-chart']
    'tx-treemap-chart': TuffexVueCustomElements['tx-treemap-chart']
    'tx-scatter-chart': TuffexVueCustomElements['tx-scatter-chart']
    'tx-sankey-chart': TuffexVueCustomElements['tx-sankey-chart']
    'tx-timeseries-chart': TuffexVueCustomElements['tx-timeseries-chart']
    'tx-learning-curve': TuffexVueCustomElements['tx-learning-curve']
    'tx-mono-chart': TuffexVueCustomElements['tx-mono-chart']
    'tx-dither-chart': TuffexVueCustomElements['tx-dither-chart']
    'tx-bubble-map': TuffexVueCustomElements['tx-bubble-map']
    'tx-choropleth-map': TuffexVueCustomElements['tx-choropleth-map']
    'tx-code-editor': TuffexVueCustomElements['tx-code-editor']
    'tx-code-editor-toolbar': TuffexVueCustomElements['tx-code-editor-toolbar']
    'tx-command-palette': TuffexVueCustomElements['tx-command-palette']
    'tx-diff-table': TuffexVueCustomElements['tx-diff-table']
    'tx-distortion-wave': TuffexVueCustomElements['tx-distortion-wave']
    'tx-flip-overlay': TuffexVueCustomElements['tx-flip-overlay']
    'tx-floating': TuffexVueCustomElements['tx-floating']
    'tx-floating-element': TuffexVueCustomElements['tx-floating-element']
    'tx-markdown-editor': TuffexVueCustomElements['tx-markdown-editor']
    'tx-morph': TuffexVueCustomElements['tx-morph']
    'tx-motion': TuffexVueCustomElements['tx-motion']
    'tx-motion-form': TuffexVueCustomElements['tx-motion-form']
    'tx-motion-transition': TuffexVueCustomElements['tx-motion-transition']
    'tx-physics-motion': TuffexVueCustomElements['tx-physics-motion']
    'tx-resize-box': TuffexVueCustomElements['tx-resize-box']
    'tx-search-panel': TuffexVueCustomElements['tx-search-panel']
    'tx-stagger': TuffexVueCustomElements['tx-stagger']
    'tx-terminal': TuffexVueCustomElements['tx-terminal']
    'tx-transition': TuffexVueCustomElements['tx-transition']
    'tx-transition-fade': TuffexVueCustomElements['tx-transition-fade']
    'tx-transition-push': TuffexVueCustomElements['tx-transition-push']
    'tx-transition-rebound': TuffexVueCustomElements['tx-transition-rebound']
    'tx-transition-slide-fade': TuffexVueCustomElements['tx-transition-slide-fade']
    'tx-transition-smooth-size': TuffexVueCustomElements['tx-transition-smooth-size']
    'tx-virtual-list': TuffexVueCustomElements['tx-virtual-list']
  }
}
