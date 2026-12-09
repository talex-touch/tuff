import TxCardSpread from '@tuffex-fx-src/card-spread/src/TxCardSpread.vue'
import TxCarousel3D from '@tuffex-fx-src/carousel-3d/src/TxCarousel3D.vue'
import TxCrystalizedBall from '@tuffex-fx-src/crystalized-ball/src/TxCrystalizedBall.vue'
import TxDataMosaic from '@tuffex-fx-src/data-mosaic/src/TxDataMosaic.vue'
import TxDeploymentDeck from '@tuffex-fx-src/deployment-deck/src/TxDeploymentDeck.vue'
import TxDeviceMockup from '@tuffex-fx-src/device-mockup/src/TxDeviceMockup.vue'
import TxFlipBook from '@tuffex-fx-src/flip-book/src/TxFlipBook.vue'
import TxFoldCorner from '@tuffex-fx-src/fold-page/src/TxFoldCorner.vue'
import TxFoldPage from '@tuffex-fx-src/fold-page/src/TxFoldPage.vue'
import TxFusionSurface from '@tuffex-fx-src/fusion-surface/src/TxFusionSurface.vue'
import TxFusion from '@tuffex-fx-src/fusion/src/TxFusion.vue'
import TxGlassSurface from '@tuffex-fx-src/glass-surface/src/TxGlassSurface.vue'
import TxGradientAscii from '@tuffex-fx-src/gradient-ascii/src/TxGradientAscii.vue'
import TxIconMorph from '@tuffex-fx-src/icon-morph/src/TxIconMorph.vue'
import TxLiquid from '@tuffex-fx-src/liquid/src/TxLiquid.vue'
import TxLiquidItem from '@tuffex-fx-src/liquid/src/TxLiquidItem.vue'
import TxMetalBadge from '@tuffex-fx-src/metal-fx/src/TxMetalBadge.vue'
import TxMetalFx from '@tuffex-fx-src/metal-fx/src/TxMetalFx.vue'
import TxMetalText from '@tuffex-fx-src/metal-fx/src/TxMetalText.vue'
import TxMicroSlats from '@tuffex-fx-src/micro-slats/src/TxMicroSlats.vue'
import TxMotionButton from '@tuffex-fx-src/motion-button/src/TxMotionButton.vue'
import TxMotionControl from '@tuffex-fx-src/motion-control/src/TxMotionControl.vue'
import TxMotionDock from '@tuffex-fx-src/motion-dock/src/TxMotionDock.vue'
import TxPaperCrumple from '@tuffex-fx-src/paper-crumple/src/TxPaperCrumple.vue'
import TxPixelField from '@tuffex-fx-src/pixel-field/src/TxPixelField.vue'
import TxTextMorph from '@tuffex-fx-src/text-morph/src/TxTextMorph.vue'
import TxTextTransformer from '@tuffex-fx-src/text-transformer/src/TxTextTransformer.vue'
import TxTouchSurface from '@tuffex-fx-src/touch-surface/src/TxTouchSurface.vue'
import TxVoiceBeam from '@tuffex-fx-src/voice-beam/src/TxVoiceBeam.vue'
import TxVoiceRing from '@tuffex-fx-src/voice-ring/src/TxVoiceRing.vue'
import { defineAsyncComponent } from 'vue'
import { matchCandidateValue } from '../runtime/coerce'
import { createTxCustomElement } from '../runtime/factory'

// Pro Suite tiers B + C: 22 modules, 26 tags.

// 1. tx-device-mockup (device-mockup)
const deviceMockupBundle = createTxCustomElement({
  tag: 'tx-device-mockup',
  component: TxDeviceMockup,
  props: {
    device: 'string-or-json',
    scene: 'string-or-json',
    orientation: 'string',
    frameStyle: 'string',
    finish: 'string',
    bezelColor: 'string',
    bezelWidth: 'number',
    radius: 'number',
    width: 'number',
    height: 'number',
    fit: 'string',
    scale: 'number',
    maxWidth: 'string-or-number',
    maxHeight: 'string-or-number',
    perspective: 'string',
    interactiveTilt: 'boolean',
    tiltMaxAngle: 'number',
    shadow: 'boolean-or-string',
    framing: 'string',
    screenGlare: 'boolean',
    backdropNoise: 'boolean',
    animated: 'boolean',
    showShell: 'boolean',
    showCutout: 'boolean',
    showStatusBar: 'boolean',
    statusBarTheme: 'string',
    statusBarTime: 'string',
    showHomeIndicator: 'boolean',
    showHardwareButtons: 'boolean',
    browserUrl: 'string',
    browserTitle: 'string',
    browserTheme: 'string',
    backdrop: 'string',
    gradientPreset: 'string',
    backdropValue: 'string',
    stageRatio: 'string',
    stagePadding: 'number',
    src: 'string',
    alt: 'string',
    objectFit: 'string',
    title: 'string',
    watermark: 'string',
    labels: 'json',
  },
  emits: ['metrics-change'],
  slots: ['browser-bar', 'default', 'overlay', 'status-bar', 'caption', 'watermark'],
  exposeMethods: ['getMetrics', 'exportSvg', 'exportImage'],
})
export const TxDeviceMockupElement = deviceMockupBundle.ElementClass
export const defineTxDeviceMockup = deviceMockupBundle.define

// 2. tx-motion-button (motion-button)
const motionButtonBundle = createTxCustomElement({
  tag: 'tx-motion-button',
  component: TxMotionButton,
  props: {
    sourceId: 'string-or-number',
    variant: 'string-or-json',
    label: 'string',
    activeLabel: 'string',
    ariaLabel: 'string',
    icon: 'string-or-json',
    activeIcon: 'string-or-json',
    iconColor: 'string',
    activeIconColor: 'string',
    activeFill: 'boolean',
    size: 'string',
    disabled: 'boolean',
    animated: 'boolean',
    selected: 'boolean',
    count: 'number',
    burst: 'boolean',
    href: 'string',
    target: 'string',
    rel: 'string',
    type: 'string',
    iconOnly: 'boolean',
    hoverBackground: 'string',
    holdDuration: 'number',
    spring: 'string-or-json',
    magneticStrength: 'number',
    magneticRange: 'number',
    magneticSpring: 'json',
    items: 'json',
    blurAmount: 'number',
    opacityAmount: 'number',
    showBrackets: 'boolean',
  },
  emits: ['click', 'select'],
  slots: ['default', 'icon', 'active-icon', 'reveal'],
  suppressNativeEvents: ['click'],
  exposeMethods: ['replay', 'focus'],
})
export const TxMotionButtonElement = motionButtonBundle.ElementClass
export const defineTxMotionButton = motionButtonBundle.define

// 3. tx-motion-control (motion-control)
const motionControlBundle = createTxCustomElement({
  tag: 'tx-motion-control',
  component: TxMotionControl,
  props: {
    variant: 'string-or-json',
    modelValue: 'scalar',
    options: 'json',
    items: 'json',
    count: 'number',
    min: 'number',
    max: 'number',
    step: 'number',
    disabled: 'boolean',
    size: 'string',
    status: 'string',
    progress: 'number',
    open: 'boolean',
    animated: 'boolean',
    label: 'string',
    tooltip: 'string',
    href: 'string',
    target: 'string',
    newItem: 'json',
    maxItems: 'number',
    minItems: 'number',
    canBack: 'boolean',
    canForward: 'boolean',
    labels: 'json',
  },
  emits: ['update:modelValue', 'change', 'select', 'update:items', 'update:open', 'close', 'add', 'action', 'navigate', 'download'],
  slots: ['default', 'preview'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'items', event: 'update:items' },
    { prop: 'open', event: 'update:open' },
  ],
})
export const TxMotionControlElement = motionControlBundle.ElementClass
export const defineTxMotionControl = motionControlBundle.define

// 4. tx-motion-dock (motion-dock)
const motionDockBundle = createTxCustomElement({
  tag: 'tx-motion-dock',
  component: TxMotionDock,
  props: {
    items: 'json',
    activeId: 'any',
    reorderable: 'boolean',
    disabled: 'boolean',
    paused: 'boolean',
    size: 'string',
    itemSize: 'number',
    magnifiedSize: 'number',
    distance: 'number',
    showLabels: 'boolean',
    surface: 'string',
    labels: 'json',
  },
  propDefaults: { items: [] },
  // The dock matches IDs strictly, so an `active-id` string resolves against the item IDs.
  transformProps: (coerced) => {
    if (typeof coerced.activeId !== 'string')
      return coerced
    const items = Array.isArray(coerced.items) ? coerced.items : []
    const ids = items.map(item => (item as { id?: unknown } | null)?.id)
    return { ...coerced, activeId: matchCandidateValue(coerced.activeId, ids) }
  },
  emits: ['update:items', 'reorder', 'update:activeId', 'select'],
  model: { prop: 'items', event: 'update:items' },
  models: [
    { prop: 'activeId', event: 'update:activeId' },
  ],
})
export const TxMotionDockElement = motionDockBundle.ElementClass
export const defineTxMotionDock = motionDockBundle.define

// 5. tx-card-spread (card-spread)
const cardSpreadBundle = createTxCustomElement({
  tag: 'tx-card-spread',
  component: TxCardSpread,
  props: {
    items: 'json',
    modelValue: 'number',
    variant: 'string-or-json',
    expanded: 'boolean',
    angle: 'number',
    gap: 'number',
    yOffset: 'number',
    hoverIntensity: 'number',
    duration: 'number',
    colorful: 'boolean',
    blurAmount: 'number',
    opacityAmount: 'number',
    showBrackets: 'boolean',
    animated: 'boolean',
    disabled: 'boolean',
    draggable: 'boolean',
    size: 'string',
    ariaLabel: 'string',
    expandLabel: 'string',
    collapseLabel: 'string',
  },
  propDefaults: { items: [] },
  emits: ['update:modelValue', 'update:expanded', 'select'],
  slots: ['empty'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'expanded', event: 'update:expanded' },
  ],
  exposeMethods: ['select', 'toggle'],
})
export const TxCardSpreadElement = cardSpreadBundle.ElementClass
export const defineTxCardSpread = cardSpreadBundle.define

// 6. tx-carousel-3d (carousel-3d)
const carousel3DBundle = createTxCustomElement({
  tag: 'tx-carousel-3d',
  component: TxCarousel3D,
  props: {
    items: 'json',
    modelValue: 'number',
    variant: 'string-or-json',
    expanded: 'boolean',
    loop: 'boolean',
    animated: 'boolean',
    disabled: 'boolean',
    draggable: 'boolean',
    controls: 'boolean',
    dots: 'boolean',
    timeline: 'boolean',
    timelineHover: 'boolean',
    duration: 'number',
    size: 'string',
    ariaLabel: 'string',
    previousLabel: 'string',
    nextLabel: 'string',
    itemLabel: 'string',
    timelineLabel: 'string',
  },
  propDefaults: { items: [] },
  emits: ['update:modelValue', 'change'],
  slots: ['empty'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  exposeMethods: ['previous', 'next', 'select'],
})
export const TxCarousel3DElement = carousel3DBundle.ElementClass
export const defineTxCarousel3D = carousel3DBundle.define

// 7. tx-flip-book (flip-book)
const flipBookBundle = createTxCustomElement({
  tag: 'tx-flip-book',
  component: TxFlipBook,
  props: {
    pages: 'json',
    modelValue: 'number',
    mode: 'string',
    compact: 'boolean',
    settings: 'json',
    padding: 'number',
    imageRadius: 'number',
    creaseOpacity: 'number',
    paperColor: 'string',
    shadowIntensity: 'number',
    loop: 'boolean',
    controls: 'boolean',
    settingsPanel: 'boolean',
    intro: 'boolean',
    introFlips: 'number',
    animated: 'boolean',
    disabled: 'boolean',
    draggable: 'boolean',
    duration: 'number',
    size: 'string',
    ariaLabel: 'string',
    labels: 'json',
  },
  propDefaults: { pages: [] },
  emits: ['update:modelValue', 'update:settings', 'change', 'flip-start', 'flip-end'],
  slots: ['empty'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'settings', event: 'update:settings' },
  ],
  exposeMethods: ['previous', 'next', 'goTo', 'replayIntro'],
})
export const TxFlipBookElement = flipBookBundle.ElementClass
export const defineTxFlipBook = flipBookBundle.define

// 8. tx-fold-page (fold-page)
const foldPageBundle = createTxCustomElement({
  tag: 'tx-fold-page',
  component: TxFoldPage,
  props: {
    modelValue: 'boolean',
    progress: 'number',
    panels: 'json',
    count: 'number',
    direction: 'string',
    foldStyle: 'string',
    foldAngle: 'number',
    perspective: 'number',
    creaseOpacity: 'number',
    surface: 'string',
    surfaceColor: 'string',
    surfaceOpacity: 'number',
    size: 'string',
    radius: 'number',
    draggable: 'boolean',
    clickToToggle: 'boolean',
    stiffness: 'number',
    damping: 'number',
    disabled: 'boolean',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['update:modelValue', 'update:progress', 'change', 'fold-start', 'fold-end'],
  slots: ['cover'],
  slotPrefixes: ['panel-'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
  models: [
    { prop: 'progress', event: 'update:progress' },
  ],
  exposeMethods: ['close', 'toggle', 'setProgress'],
})
export const TxFoldPageElement = foldPageBundle.ElementClass
export const defineTxFoldPage = foldPageBundle.define

// 9. tx-fold-corner (fold-page)
const foldCornerBundle = createTxCustomElement({
  tag: 'tx-fold-corner',
  component: TxFoldCorner,
  props: {
    modelValue: 'boolean',
    progress: 'number',
    corner: 'string',
    trigger: 'string',
    restPeel: 'number',
    hoverPeel: 'number',
    openPeel: 'number',
    surface: 'string',
    surfaceColor: 'string',
    surfaceOpacity: 'number',
    size: 'string',
    radius: 'number',
    creaseOpacity: 'number',
    stiffness: 'number',
    damping: 'number',
    disabled: 'boolean',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['update:modelValue', 'update:progress', 'change', 'peel-start', 'peel-end'],
  slots: ['under', 'reveal', 'default', 'flap'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
  models: [
    // Fed back, a dragged `progress` would make the corner controlled and end its hover preview.
    { prop: 'progress', event: 'update:progress', innerStateWhenUnset: true },
  ],
  exposeMethods: ['peel', 'flatten', 'toggle', 'setProgress'],
})
export const TxFoldCornerElement = foldCornerBundle.ElementClass
export const defineTxFoldCorner = foldCornerBundle.define

// 10. tx-fusion (fusion)
const fusionBundle = createTxCustomElement({
  tag: 'tx-fusion',
  component: TxFusion,
  props: {
    modelValue: 'boolean',
    disabled: 'boolean',
    trigger: 'string',
    direction: 'string',
    gap: 'number',
    duration: 'number',
    easing: 'string',
    blur: 'number',
    alpha: 'number',
    alphaOffset: 'number',
  },
  emits: ['update:modelValue', 'change'],
  slots: ['a', 'b'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'open' },
})
export const TxFusionElement = fusionBundle.ElementClass
export const defineTxFusion = fusionBundle.define

// 11. tx-fusion-surface (fusion-surface)
const fusionSurfaceBundle = createTxCustomElement({
  tag: 'tx-fusion-surface',
  component: TxFusionSurface,
  props: {
    buds: 'json',
    radius: 'number',
    fillet: 'number',
    breakAt: 'number',
    fill: 'string',
    stroke: 'string',
    strokeWidth: 'number',
    shadow: 'string',
    transition: 'string-or-json',
    contentBlur: 'number',
  },
  emits: ['break', 'settle'],
  slots: ['default'],
})
export const TxFusionSurfaceElement = fusionSurfaceBundle.ElementClass
export const defineTxFusionSurface = fusionSurfaceBundle.define

// 12. tx-glass-surface (glass-surface)
const glassSurfaceBundle = createTxCustomElement({
  tag: 'tx-glass-surface',
  component: TxGlassSurface,
  props: {
    width: 'string-or-number',
    height: 'string-or-number',
    borderRadius: 'number',
    engine: 'string',
    borderWidth: 'number',
    brightness: 'number',
    opacity: 'number',
    blur: 'number',
    displace: 'number',
    backgroundOpacity: 'number',
    saturation: 'number',
    distortionScale: 'number',
    redOffset: 'number',
    greenOffset: 'number',
    blueOffset: 'number',
    xChannel: 'string',
    yChannel: 'string',
    mixBlendMode: 'string',
    bezel: 'number',
    thickness: 'number',
    ior: 'number',
    refraction: 'number',
    zoom: 'number',
    profile: 'string',
    rimLight: 'number',
    rimSaturation: 'number',
    dispersion: 'number',
    frost: 'number',
  },
  slots: ['default'],
})
export const TxGlassSurfaceElement = glassSurfaceBundle.ElementClass
export const defineTxGlassSurface = glassSurfaceBundle.define

// 13. tx-icon-morph (icon-morph)
const iconMorphBundle = createTxCustomElement({
  tag: 'tx-icon-morph',
  component: TxIconMorph,
  props: {
    icon: 'string-or-json',
    from: 'string-or-json',
    to: 'string-or-json',
    progress: 'number',
    spring: 'string-or-json',
    reducedMotion: 'string',
    size: 'string-or-number',
    color: 'string',
    strokeWidth: 'string-or-number',
    absoluteStrokeWidth: 'boolean',
    viewBox: 'string',
    label: 'string',
  },
  exposeMethods: ['getMorph'],
})
export const TxIconMorphElement = iconMorphBundle.ElementClass
export const defineTxIconMorph = iconMorphBundle.define

// 14. tx-image-generation (image-generation)
const imageGenerationBundle = createTxCustomElement({
  tag: 'tx-image-generation',
  component: defineAsyncComponent(() => import('@tuffex-fx-src/image-generation/src/TxImageGeneration.vue')),
  props: {
    preset: 'string-or-json',
    theme: 'string',
    strength: 'number',
    speed: 'number',
    pixelScale: 'number',
    cardBg: 'string',
    colors: 'json',
    images: 'string-or-json',
    autoReveal: 'boolean',
    revealDelayRange: 'json',
    revealInitialDelay: 'json',
    revealHoldMs: 'json',
    revealFadeOutMs: 'number',
    borderRadius: 'number',
    paused: 'boolean',
    fragmentShader: 'string',
    excludeSrcs: 'function',
  },
  emits: ['cycle'],
  slots: ['default'],
})
export const TxImageGenerationElement = imageGenerationBundle.ElementClass
export const defineTxImageGeneration = imageGenerationBundle.define

// 15. tx-liquid (liquid)
const liquidBundle = createTxCustomElement({
  tag: 'tx-liquid',
  component: TxLiquid,
  props: {
    blur: 'number',
    contrast: 'number',
    fill: 'string',
    shadow: 'string',
    filterPadding: 'number',
  },
  slots: ['default'],
  promoteProvides: true,
})
export const TxLiquidElement = liquidBundle.ElementClass
export const defineTxLiquid = liquidBundle.define

// 16. tx-liquid-item (liquid)
const liquidItemBundle = createTxCustomElement({
  tag: 'tx-liquid-item',
  component: TxLiquidItem,
  props: {
    effect: 'string',
    morph: 'json',
    move: 'json',
    dissolve: 'boolean-or-json',
    x: 'number',
    y: 'number',
    scale: 'number',
    transition: 'string-or-json',
    delay: 'number',
    observe: 'boolean',
    radius: 'json',
  },
  slots: ['default'],
})
export const TxLiquidItemElement = liquidItemBundle.ElementClass
export const defineTxLiquidItem = liquidItemBundle.define

// 17. tx-metal-fx (metal-fx)
const metalFxBundle = createTxCustomElement({
  tag: 'tx-metal-fx',
  component: TxMetalFx,
  props: {
    variant: 'string',
    preset: 'string',
    theme: 'string',
    strength: 'number',
    glowGain: 'number',
    paused: 'boolean',
    borderRadius: 'number',
    normalizeHostStyles: 'boolean',
    reflectionTargets: 'json',
    disableGlow: 'boolean',
    innerShadow: 'boolean-or-json',
    shaderScale: 'number',
    ringCssPx: 'number',
    scale: 'number',
    mask: 'function',
    glowMode: 'string',
  },
  slots: ['default'],
})
export const TxMetalFxElement = metalFxBundle.ElementClass
export const defineTxMetalFx = metalFxBundle.define

// 18. tx-metal-badge (metal-fx)
const metalBadgeBundle = createTxCustomElement({
  tag: 'tx-metal-badge',
  component: TxMetalBadge,
  props: {
    children: 'string',
    strength: 'number',
    theme: 'string',
    scale: 'number',
    reflectionTargets: 'json',
    metalOpacity: 'number',
    shaderScale: 'number',
    core: 'json',
    gradient: 'number',
    glow: 'number',
    textColor: 'string',
  },
})
export const TxMetalBadgeElement = metalBadgeBundle.ElementClass
export const defineTxMetalBadge = metalBadgeBundle.define

// 19. tx-metal-text (metal-fx)
const metalTextBundle = createTxCustomElement({
  tag: 'tx-metal-text',
  component: TxMetalText,
  props: {
    children: 'string',
    font: 'string',
    color: 'string',
    strength: 'number',
    theme: 'string',
    reflectionTargets: 'json',
    innerShadow: 'json',
    glow: 'boolean',
    glowGain: 'number',
    metalOpacity: 'number',
    shaderScale: 'number',
  },
  propDefaults: { font: '', color: '' },
})
export const TxMetalTextElement = metalTextBundle.ElementClass
export const defineTxMetalText = metalTextBundle.define

// 20. tx-pixel-field (pixel-field)
const pixelFieldBundle = createTxCustomElement({
  tag: 'tx-pixel-field',
  component: TxPixelField,
  props: {
    preset: 'string',
    src: 'string',
    text: 'string',
    palette: 'string-or-json',
    stage: 'string',
    pixelSize: 'number',
    gap: 'number',
    density: 'number',
    speed: 'number',
    animated: 'boolean',
    paused: 'boolean',
    interactive: 'boolean',
    interaction: 'string',
    pointerRadius: 'number',
    pointerStrength: 'number',
    parallax: 'number',
    rippleOnClick: 'boolean',
    aspectRatio: 'string-or-number',
    radius: 'string-or-number',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['pulse'],
  slots: ['default'],
})
export const TxPixelFieldElement = pixelFieldBundle.ElementClass
export const defineTxPixelField = pixelFieldBundle.define

// 20b. tx-data-mosaic (data-mosaic)
const dataMosaicBundle = createTxCustomElement({
  tag: 'tx-data-mosaic',
  component: TxDataMosaic,
  props: {
    source: 'string',
    src: 'string',
    media: 'any',
    field: 'function',
    palette: 'string-or-json',
    stage: 'string',
    cell: 'number',
    gap: 'number',
    tileRadius: 'number',
    digits: 'string',
    layout: 'string',
    shrink: 'number',
    threshold: 'number',
    accents: 'number',
    split: 'number',
    intro: 'boolean',
    cycle: 'number',
    speed: 'number',
    animated: 'boolean',
    paused: 'boolean',
    fps: 'number',
    aspectRatio: 'string-or-number',
    radius: 'string-or-number',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['update:split'],
  models: [{ prop: 'split', event: 'update:split', innerStateWhenUnset: true }],
  slots: ['default'],
  exposeMethods: ['replay', 'rebuild'],
})
export const TxDataMosaicElement = dataMosaicBundle.ElementClass
export const defineTxDataMosaic = dataMosaicBundle.define

// 21. tx-text-morph (text-morph)
const textMorphBundle = createTxCustomElement({
  tag: 'tx-text-morph',
  component: TxTextMorph,
  props: {
    text: 'string-or-number',
    tag: 'string',
    durationMs: 'number',
    easing: 'string',
    spring: 'string-or-json',
    scale: 'boolean',
    numbers: 'boolean',
    decimals: 'number',
    locale: 'string',
    cursorIndex: 'number',
    disabled: 'boolean',
    respectReducedMotion: 'boolean',
    debug: 'boolean',
  },
  propDefaults: { text: '' },
  emits: ['animation-start', 'animation-complete', 'animation-cancel'],
})
export const TxTextMorphElement = textMorphBundle.ElementClass
export const defineTxTextMorph = textMorphBundle.define

// 22. tx-text-transformer (text-transformer)
const textTransformerBundle = createTxCustomElement({
  tag: 'tx-text-transformer',
  component: TxTextTransformer,
  props: {
    text: 'string-or-number',
    mode: 'string',
    durationMs: 'number',
    blurPx: 'number',
    tag: 'string',
    wrap: 'boolean',
  },
  propDefaults: { text: '' },
})
export const TxTextTransformerElement = textTransformerBundle.ElementClass
export const defineTxTextTransformer = textTransformerBundle.define

// 23. tx-touch-surface (touch-surface)
const touchSurfaceBundle = createTxCustomElement({
  tag: 'tx-touch-surface',
  component: TxTouchSurface,
  props: {
    surface: 'string-or-json',
    disabled: 'boolean',
    selectable: 'boolean',
    lean: 'number',
    maxLean: 'number',
    hoverLift: 'number',
    pressGrow: 'number',
    stretch: 'number',
    maxStretch: 'number',
    swell: 'number',
    stiffness: 'number',
    damping: 'number',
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
    width: 'string-or-number',
    height: 'string-or-number',
    borderRadius: 'number',
    engine: 'string',
    bezel: 'number',
    thickness: 'number',
    ior: 'number',
    refraction: 'number',
    zoom: 'number',
    profile: 'string',
    rimLight: 'number',
    rimSaturation: 'number',
    dispersion: 'number',
    frost: 'number',
  },
  slots: ['default'],
})
export const TxTouchSurfaceElement = touchSurfaceBundle.ElementClass
export const defineTxTouchSurface = touchSurfaceBundle.define

// 24. tx-voice-beam (voice-beam)
const voiceBeamBundle = createTxCustomElement({
  tag: 'tx-voice-beam',
  component: TxVoiceBeam,
  props: {
    type: 'string',
    scale: 'number',
    stream: 'string-or-json',
    level: 'json',
    sensitivity: 'number',
    threshold: 'number',
    attack: 'number',
    release: 'number',
    idle: 'number',
    breatheDuration: 'number',
    reach: 'number',
    spread: 'number',
    bands: 'boolean',
    flow: 'number',
    organic: 'number',
    processing: 'boolean',
    processingDuration: 'number',
    processingLevel: 'number',
    processingEase: 'number',
    processingTravel: 'number',
    processingCurve: 'number',
    cornerFollow: 'number',
    colorVariant: 'string',
    colors: 'json',
    bandColors: 'json',
    theme: 'string',
    staticColors: 'boolean',
    hueRange: 'number',
    hueDuration: 'number',
    active: 'boolean',
    paused: 'boolean',
    borderRadius: 'number',
    brightness: 'number',
    saturation: 'number',
    glowSize: 'number',
    strokeOpacity: 'number',
    innerOpacity: 'number',
    bloomOpacity: 'number',
    bend: 'number',
    bandStrength: 'number',
    bandWidth: 'number',
    bandPosition: 'number',
    bandCurve: 'number',
    bandSpread: 'number',
    bandSkew: 'number',
    bandOffset: 'number',
    bandTail: 'number',
    bandTailPosition: 'number',
    bandTailCurve: 'number',
    bandTailOverflow: 'number',
    bandAberration: 'number',
    distortion: 'number',
    distortionDetail: 'number',
    glowWidth: 'number',
    glowHeight: 'number',
    lobeSpacing: 'number',
    rangeWidth: 'number',
    rangeHeight: 'number',
    softness: 'number',
    coreSize: 'number',
    coreLight: 'number',
    coreLightWidth: 'number',
    coreLightHeight: 'number',
    strokeScale: 'number',
    innerScale: 'number',
    innerHeight: 'number',
    bloomScale: 'number',
    bloomHeight: 'number',
    strength: 'number',
    css: 'string',
  },
  emits: ['level', 'activate', 'deactivate'],
  slots: ['default'],
})
export const TxVoiceBeamElement = voiceBeamBundle.ElementClass
export const defineTxVoiceBeam = voiceBeamBundle.define

// 25. tx-voice-ring (voice-ring)
const voiceRingBundle = createTxCustomElement({
  tag: 'tx-voice-ring',
  component: TxVoiceRing,
  props: {
    type: 'string',
    state: 'string',
    size: 'number',
    stream: 'string-or-json',
    analyser: 'string-or-json',
    level: 'json',
    sensitivity: 'number',
    threshold: 'number',
    attack: 'number',
    release: 'number',
    idle: 'number',
    calm: 'number',
    voiceSpeed: 'number',
    emotion: 'string',
    emotionColors: 'json',
    saturation: 'number',
    accent: 'string',
    gradientAngle: 'number',
    gradientSpin: 'number',
    neutral: 'number',
    colorBrightness: 'number',
    colorHue: 'number',
    gradientStart: 'number',
    gradientWidth: 'number',
    direction: 'json',
    directionMove: 'number',
    directionPull: 'number',
    directionDeform: 'number',
    directionSquash: 'number',
    directionLens: 'number',
    directionStretch: 'number',
    directionSplit: 'number',
    directionBlur: 'number',
    directionBounce: 'number',
    directionMargin: 'number',
    directionBounds: 'string-or-json',
    hoverBend: 'boolean-or-number',
    theme: 'string',
    speed: 'number',
    paused: 'boolean',
    color: 'string',
    dots: 'number',
    dotSize: 'number',
    opts: 'json',
    frame: 'function',
    ariaLabel: 'string',
    labels: 'json',
  },
  emits: ['level'],
})
export const TxVoiceRingElement = voiceRingBundle.ElementClass
export const defineTxVoiceRing = voiceRingBundle.define

// 27. tx-crystalized-ball (crystalized-ball)
const crystalizedBallBundle = createTxCustomElement({
  tag: 'tx-crystalized-ball',
  component: TxCrystalizedBall,
  props: {
    preset: 'string',
    color: 'string',
    theme: 'string',
    size: 'number',
    strands: 'number',
    crackle: 'number',
    flares: 'number',
    glow: 'number',
    haze: 'number',
    sparks: 'number',
    particleCount: 'number',
    fill: 'number',
    motion: 'string',
    particleShape: 'string',
    depth: 'number',
    twinkle: 'number',
    speed: 'number',
    dustSpeed: 'number',
    sway: 'number',
    interactive: 'boolean',
    hoverStrength: 'number',
    paused: 'boolean',
  },
  slots: ['default'],
})
export const TxCrystalizedBallElement = crystalizedBallBundle.ElementClass
export const defineTxCrystalizedBall = crystalizedBallBundle.define

// 28. tx-deployment-deck (deployment-deck)
const deploymentDeckBundle = createTxCustomElement({
  tag: 'tx-deployment-deck',
  component: TxDeploymentDeck,
  props: {
    stages: 'json',
    activeIndex: 'number',
    maxVisibleStack: 'number',
    stackOffset: 'number',
    matrixRows: 'number',
    matrixHeight: 'number',
    showMatrix: 'boolean',
    interactive: 'boolean',
    theme: 'string',
    paused: 'boolean',
    ariaLabel: 'string',
  },
  emits: ['update:active-index', 'select'],
  slots: ['badge', 'footer', 'actions'],
})
export const TxDeploymentDeckElement = deploymentDeckBundle.ElementClass
export const defineTxDeploymentDeck = deploymentDeckBundle.define

// 29. tx-gradient-ascii (gradient-ascii)
const gradientAsciiBundle = createTxCustomElement({
  tag: 'tx-gradient-ascii',
  component: TxGradientAscii,
  props: {
    preset: 'string',
    colors: 'json',
    shape: 'string',
    characters: 'string',
    cellSize: 'number',
    density: 'number',
    glyphOpacity: 'number',
    gradientOpacity: 'number',
    glow: 'number',
    flicker: 'number',
    softness: 'number',
    scale: 'number',
    flow: 'number',
    speed: 'number',
    grain: 'number',
    scrambleRadius: 'number',
    clickEffect: 'string',
    interactive: 'boolean',
    theme: 'string',
    paused: 'boolean',
  },
  slots: ['default'],
})
export const TxGradientAsciiElement = gradientAsciiBundle.ElementClass
export const defineTxGradientAscii = gradientAsciiBundle.define

// 30. tx-micro-slats (micro-slats)
const microSlatsBundle = createTxCustomElement({
  tag: 'tx-micro-slats',
  component: TxMicroSlats,
  props: {
    preset: 'string',
    color: 'string',
    glintColor: 'string',
    backgroundColor: 'string',
    slatWidth: 'number',
    slatHeight: 'number',
    gap: 'number',
    roundness: 'number',
    scale: 'number',
    speed: 'number',
    direction: 'number',
    chop: 'number',
    stretch: 'number',
    glint: 'number',
    contrast: 'number',
    perspective: 'number',
    fog: 'number',
    interactive: 'boolean',
    cursorStrength: 'number',
    cursorSize: 'number',
    trail: 'number',
    paused: 'boolean',
  },
  slots: ['default'],
})
export const TxMicroSlatsElement = microSlatsBundle.ElementClass
export const defineTxMicroSlats = microSlatsBundle.define

// 31. tx-paper-crumple (paper-crumple)
const paperCrumpleBundle = createTxCustomElement({
  tag: 'tx-paper-crumple',
  component: TxPaperCrumple,
  props: {
    src: 'string',
    alt: 'string',
    releaseMode: 'string',
    crumpleAmount: 'number',
    holdDuration: 'number',
    releaseDuration: 'number',
    creaseStrength: 'number',
    foldDensity: 'number',
    foldSharpness: 'number',
    wrinkleDepth: 'number',
    paperGrain: 'number',
    roughness: 'number',
    paperBack: 'string',
    lightStrength: 'number',
    lightAngle: 'number',
    shadows: 'boolean',
    shadowOpacity: 'number',
    draggable: 'boolean',
    dragTilt: 'number',
    dropRadius: 'number',
    returnToCenter: 'boolean',
    imageFit: 'string',
    width: 'number',
    height: 'number',
    rotation: 'number',
    foldSeed: 'number',
    disabled: 'boolean',
  },
  emits: ['crumple-start', 'crumple-end', 'release'],
  exposeMethods: ['crumple', 'reset'],
})
export const TxPaperCrumpleElement = paperCrumpleBundle.ElementClass
export const defineTxPaperCrumple = paperCrumpleBundle.define

export const PRO_BC_BUNDLES = [
  deviceMockupBundle,
  motionButtonBundle,
  motionControlBundle,
  motionDockBundle,
  cardSpreadBundle,
  carousel3DBundle,
  crystalizedBallBundle,
  dataMosaicBundle,
  deploymentDeckBundle,
  flipBookBundle,
  foldPageBundle,
  foldCornerBundle,
  fusionBundle,
  fusionSurfaceBundle,
  glassSurfaceBundle,
  gradientAsciiBundle,
  iconMorphBundle,
  imageGenerationBundle,
  liquidBundle,
  liquidItemBundle,
  metalFxBundle,
  metalBadgeBundle,
  metalTextBundle,
  microSlatsBundle,
  paperCrumpleBundle,
  pixelFieldBundle,
  textMorphBundle,
  textTransformerBundle,
  touchSurfaceBundle,
  voiceBeamBundle,
  voiceRingBundle,
] as const
