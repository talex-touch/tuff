import type { WcElementManifestEntry } from './manifest'

export type WcProComponentId
  = | 'allocation-bar'
    | 'base-surface'
    | 'border-beam'
    | 'corner-overlay'
    | 'edge-fade-mask'
    | 'flow-light'
    | 'glow-text'
    | 'gradient-border'
    | 'gradual-blur'
    | 'keyframe-stroke-text'
    | 'metric-card'
    | 'motion-loader'
    | 'motion-metric'
    | 'motion-text'
    | 'neon-text'
    | 'outline-border'
    | 'prism-glow'
    | 'signal-meter'
    | 'spark-chart'
    | 'tuff-logo-stroke'
    | 'version-capsule'
    | 'device-mockup'
    | 'motion-button'
    | 'motion-control'
    | 'motion-dock'
    | 'card-spread'
    | 'carousel-3d'
    | 'crystalized-ball'
    | 'data-mosaic'
    | 'deployment-deck'
    | 'flip-book'
    | 'fold-page'
    | 'fusion'
    | 'fusion-surface'
    | 'glass-surface'
    | 'gradient-ascii'
    | 'icon-morph'
    | 'image-generation'
    | 'liquid'
    | 'metal-fx'
    | 'micro-slats'
    | 'paper-crumple'
    | 'pixel-field'
    | 'text-morph'
    | 'text-transformer'
    | 'touch-surface'
    | 'voice-beam'
    | 'voice-ring'
    | 'auto-sizer'
    | 'base-anchor'
    | 'charts'
    | 'code-editor'
    | 'command-palette'
    | 'diff-table'
    | 'distortion-wave'
    | 'flip-overlay'
    | 'floating'
    | 'markdown-editor'
    | 'morph'
    | 'motion'
    | 'motion-form'
    | 'motion-transition'
    | 'physics-motion'
    | 'resize-box'
    | 'search-panel'
    | 'stagger'
    | 'terminal'
    | 'transition'
    | 'virtual-list'

export type TuffexProElementTagName
  = | 'tx-allocation-bar'
    | 'tx-base-surface'
    | 'tx-border-beam'
    | 'tx-corner-overlay'
    | 'tx-edge-fade-mask'
    | 'tx-flow-light'
    | 'tx-glow-text'
    | 'tx-gradient-border'
    | 'tx-gradual-blur'
    | 'tx-keyframe-stroke-text'
    | 'tx-metric-card'
    | 'tx-motion-loader'
    | 'tx-motion-metric'
    | 'tx-motion-text'
    | 'tx-neon-text'
    | 'tx-outline-border'
    | 'tx-prism-glow'
    | 'tx-signal-meter'
    | 'tx-spark-chart'
    | 'tx-chart-scrubber'
    | 'tx-tuff-logo-stroke'
    | 'tx-version-capsule'
    | 'tx-version-download-panel'
    | 'tx-version-history-panel'
    | 'tx-device-mockup'
    | 'tx-motion-button'
    | 'tx-motion-control'
    | 'tx-motion-dock'
    | 'tx-card-spread'
    | 'tx-carousel-3d'
    | 'tx-crystalized-ball'
    | 'tx-data-mosaic'
    | 'tx-deployment-deck'
    | 'tx-flip-book'
    | 'tx-fold-page'
    | 'tx-fold-corner'
    | 'tx-fusion'
    | 'tx-fusion-surface'
    | 'tx-glass-surface'
    | 'tx-gradient-ascii'
    | 'tx-icon-morph'
    | 'tx-image-generation'
    | 'tx-liquid'
    | 'tx-liquid-item'
    | 'tx-metal-fx'
    | 'tx-metal-badge'
    | 'tx-metal-text'
    | 'tx-micro-slats'
    | 'tx-paper-crumple'
    | 'tx-pixel-field'
    | 'tx-text-morph'
    | 'tx-text-transformer'
    | 'tx-touch-surface'
    | 'tx-voice-beam'
    | 'tx-voice-ring'
    | 'tx-auto-sizer'
    | 'tx-base-anchor'
    | 'tx-line-chart'
    | 'tx-echart'
    | 'tx-bar-chart'
    | 'tx-pie-chart'
    | 'tx-funnel-chart'
    | 'tx-radar-chart'
    | 'tx-gauge-chart'
    | 'tx-heatmap-chart'
    | 'tx-treemap-chart'
    | 'tx-scatter-chart'
    | 'tx-sankey-chart'
    | 'tx-timeseries-chart'
    | 'tx-learning-curve'
    | 'tx-mono-chart'
    | 'tx-dither-chart'
    | 'tx-bubble-map'
    | 'tx-choropleth-map'
    | 'tx-code-editor'
    | 'tx-code-editor-toolbar'
    | 'tx-command-palette'
    | 'tx-diff-table'
    | 'tx-distortion-wave'
    | 'tx-flip-overlay'
    | 'tx-floating'
    | 'tx-floating-element'
    | 'tx-markdown-editor'
    | 'tx-morph'
    | 'tx-motion'
    | 'tx-motion-form'
    | 'tx-motion-transition'
    | 'tx-physics-motion'
    | 'tx-resize-box'
    | 'tx-search-panel'
    | 'tx-stagger'
    | 'tx-terminal'
    | 'tx-transition'
    | 'tx-transition-fade'
    | 'tx-transition-push'
    | 'tx-transition-rebound'
    | 'tx-transition-slide-fade'
    | 'tx-transition-smooth-size'
    | 'tx-virtual-list'

export const WC_PRO_ELEMENTS_MANIFEST: Record<WcProComponentId, WcElementManifestEntry> = {
  'allocation-bar': {
    id: 'allocation-bar',
    tag: 'tx-allocation-bar',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxAllocationBarElement',
    defineHelper: 'defineTxAllocationBar',
    props: ['segments', 'modelValue', 'legend', 'detail', 'ariaLabel', 'percentFormatter', 'value'],
    events: ['update:model-value', 'change'],
    slots: [],
    sampleHtml: `<tx-allocation-bar
  value="van"
  detail
  aria-label="Inventory value by flavor"
  segments='[
    {"key":"van","label":"Vanilla","short":"VAN","percent":72.5,"amount":"$51,785","description":"Contribution snapshot across current inventory value. Selecting a segment changes the inspected group without moving the card."},
    {"key":"choc","label":"Chocolate","short":"CHOC","percent":22.8,"amount":"$16,278","description":"The second position, swinging with the season."},
    {"key":"mint","label":"Mint","short":"MINT","percent":4.7,"amount":"$3,357","description":"The tail share, mostly limited runs."}
  ]'
></tx-allocation-bar>`,
  },
  'base-surface': {
    id: 'base-surface',
    tag: 'tx-base-surface',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxBaseSurfaceElement',
    defineHelper: 'defineTxBaseSurface',
    props: ['mode', 'radius', 'color', 'opacity', 'fallbackMaskOpacity', 'blur', 'filterSaturation', 'filterContrast', 'filterBrightness', 'saturation', 'brightness', 'backgroundOpacity', 'borderWidth', 'displace', 'distortionScale', 'refractionStrength', 'refractionProfile', 'refractionTone', 'refractionAngle', 'refractionLightX', 'refractionLightY', 'refractionHaloOpacity', 'redOffset', 'greenOffset', 'blueOffset', 'xChannel', 'yChannel', 'mixBlendMode', 'moving', 'fallbackMode', 'settleDelay', 'autoDetect', 'transitionDuration', 'fake', 'fakeIndex', 'preset', 'systemBackdrop', 'refractionRenderer', 'refractionGlassOpacity', 'overlayOpacity', 'flowLight', 'flowLightIntensity', 'tag'],
    events: [],
    slots: ['default'],
    sampleHtml: `<div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; padding: 20px; border-radius: 16px; background: linear-gradient(135deg, #e0e7ff, #fce7f3 55%, #fef3c7)">
  <tx-base-surface mode="pure" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">pure</div>
  </tx-base-surface>
  <tx-base-surface mode="blur" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">blur</div>
  </tx-base-surface>
  <tx-base-surface mode="refraction" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">refraction</div>
  </tx-base-surface>
</div>`,
  },
  'border-beam': {
    id: 'border-beam',
    tag: 'tx-border-beam',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxBorderBeamElement',
    defineHelper: 'defineTxBorderBeam',
    props: ['size', 'look', 'mood', 'done', 'colorVariant', 'theme', 'staticColors', 'duration', 'active', 'borderRadius', 'brightness', 'saturation', 'glowSize', 'hueRange', 'strength', 'css'],
    events: ['activate', 'deactivate'],
    slots: ['default'],
    sampleHtml: `<tx-border-beam theme="auto" border-radius="16" style="display: inline-block">
  <tx-card radius="16" padding="24" shadow="none" style="width: 220px">
    <strong>Syncing workspace</strong>
    <div style="font-size: 12px; color: var(--tx-text-color-secondary)">Uploading 24 changed files</div>
  </tx-card>
</tx-border-beam>`,
  },
  'corner-overlay': {
    id: 'corner-overlay',
    tag: 'tx-corner-overlay',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxCornerOverlayElement',
    defineHelper: 'defineTxCornerOverlay',
    props: ['placement', 'offsetX', 'offsetY', 'overlayPointerEvents'],
    events: [],
    slots: ['default', 'overlay'],
    sampleHtml: `<tx-corner-overlay placement="bottom-right" offset-x="-2" offset-y="-2">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-color-primary); color: #fff; font-size: 13px; font-weight: 700">TD</span>
  <span slot="overlay" style="display: block; width: 12px; height: 12px; border: 2px solid var(--tx-bg-color); border-radius: 999px; background: #22c55e"></span>
</tx-corner-overlay>
<tx-corner-overlay placement="top-right" offset-x="-4" offset-y="-4">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-fill-color-dark, #dcdfe6); color: var(--tx-text-color-primary); font-size: 13px; font-weight: 700">NX</span>
  <span slot="overlay" style="display: inline-flex; padding: 2px; border-radius: 999px; background: var(--tx-bg-color); color: var(--tx-color-primary); box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12); font-size: 18px"><tx-icon name="i-carbon-checkmark-filled"></tx-icon></span>
</tx-corner-overlay>`,
  },
  'edge-fade-mask': {
    id: 'edge-fade-mask',
    tag: 'tx-edge-fade-mask',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxEdgeFadeMaskElement',
    defineHelper: 'defineTxEdgeFadeMask',
    props: ['as', 'axis', 'size', 'threshold', 'disabled', 'observeResize', 'always'],
    events: [],
    slots: ['default'],
    sampleHtml: `<div style="width: 420px; max-width: 100%; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <tx-edge-fade-mask size="32" style="display: grid; height: 220px">
    <div style="padding: 14px 16px; line-height: 1.7; color: var(--tx-text-color-secondary)">
      <div style="font-weight: 600; color: var(--tx-text-color); margin-bottom: 8px">Scrollable Content</div>
      The fade appears only when there is hidden content above or below the viewport.
      <div style="height: 12px"></div>
      This keeps scrolling blocks visually soft instead of hard-clipped at boundaries.
      <div style="height: 12px"></div>
      Keep your own border, radius, and background styles on the wrapper.
      <div style="height: 180px"></div>
      End
    </div>
  </tx-edge-fade-mask>
</div>`,
  },
  'flow-light': {
    id: 'flow-light',
    tag: 'tx-flow-light',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxFlowLightElement',
    defineHelper: 'defineTxFlowLight',
    props: ['variant', 'intensity', 'colors'],
    events: [],
    slots: [],
    sampleHtml: `<div style="position: relative; max-width: 220px; padding: 8px; overflow: hidden; border: 1px solid var(--tx-border-color-lighter, #ebeef5); border-radius: 14px; background: var(--tx-bg-color-overlay, #fff); font-size: 13px">
  <tx-flow-light variant="rim" colors='["#06b6d4","#14b8a6","#22c55e","#84cc16"]'></tx-flow-light>
  <div style="position: relative; padding: 7px 10px">New chat</div>
  <div style="position: relative; padding: 7px 10px">Rename</div>
  <div style="position: relative; padding: 7px 10px">Archive</div>
</div>`,
  },
  'glow-text': {
    id: 'glow-text',
    tag: 'tx-glow-text',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxGlowTextElement',
    defineHelper: 'defineTxGlowText',
    props: ['tag', 'active', 'durationMs', 'delayMs', 'angle', 'bandSize', 'color', 'opacity', 'blendMode', 'mode', 'backdrop', 'radius', 'repeat'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-glow-text mode="text-clip" angle="18" band-size="30" duration-ms="1400" color="rgba(99, 102, 241, 0.9)">Sweep highlight over text</tx-glow-text>`,
  },
  'gradient-border': {
    id: 'gradient-border',
    tag: 'tx-gradient-border',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxGradientBorderElement',
    defineHelper: 'defineTxGradientBorder',
    props: ['as', 'borderWidth', 'borderRadius', 'padding', 'animationDuration'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-gradient-border padding="16" border-radius="16">
  <div style="padding: 16px; border-radius: 12px; background: var(--tx-bg-color)">
    <strong>Pro plan</strong>
    <div>Shared workspaces and priority sync.</div>
  </div>
</tx-gradient-border>`,
  },
  'gradual-blur': {
    id: 'gradual-blur',
    tag: 'tx-gradual-blur',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxGradualBlurElement',
    defineHelper: 'defineTxGradualBlur',
    props: ['position', 'strength', 'height', 'width', 'divCount', 'exponential', 'zIndex', 'animated', 'duration', 'easing', 'opacity', 'curve', 'responsive', 'mobileHeight', 'tabletHeight', 'desktopHeight', 'mobileWidth', 'tabletWidth', 'desktopWidth', 'preset', 'gpuOptimized', 'hoverIntensity', 'target'],
    events: [],
    slots: ['default'],
    sampleHtml: `<section style="position: relative; height: 320px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="height: 100%; overflow-y: auto; padding: 2rem 1rem; line-height: 1.7">
    <div style="font-weight: 600; margin-bottom: 8px">Scrollable Content</div>
    <p>The blur builds up toward the bottom edge, so text fades out instead of being cut off.</p>
    <p>Five stacked layers on a bezier curve keep the ramp smooth.</p>
    <p>The overlay ignores the pointer, so the content underneath still scrolls and selects.</p>
    <p>Scroll down to watch the last lines come out from under the blur.</p>
    <div style="height: 120px"></div>
    <p>Bottom.</p>
  </div>
  <tx-gradual-blur target="parent" position="bottom" height="6rem" strength="2" div-count="5" curve="bezier" exponential opacity="1"></tx-gradual-blur>
</section>`,
  },
  'keyframe-stroke-text': {
    id: 'keyframe-stroke-text',
    tag: 'tx-keyframe-stroke-text',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxKeyframeStrokeTextElement',
    defineHelper: 'defineTxKeyframeStrokeText',
    props: ['text', 'strokeColor', 'fillColor', 'durationMs', 'strokeWidth', 'fontSize', 'fontWeight', 'fontFamily'],
    events: [],
    slots: [],
    sampleHtml: `<tx-keyframe-stroke-text text="Stroke + Fill" stroke-color="#0ea5e9" fill-color="#0f172a" duration-ms="2400" stroke-width="1.8" font-size="42" font-weight="600"></tx-keyframe-stroke-text>`,
  },
  'metric-card': {
    id: 'metric-card',
    tag: 'tx-metric-card',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMetricCardElement',
    defineHelper: 'defineTxMetricCard',
    props: ['title', 'value', 'unit', 'meta', 'scope', 'scopeLegend', 'icon', 'tone', 'accentColor', 'delta', 'chart', 'size', 'surface', 'shadow', 'specular', 'refractionTone', 'refractionStrength', 'radius', 'clickable', 'showChevron', 'disabled', 'loading', 'ariaLabel'],
    events: ['click', 'point-hover', 'point-leave'],
    slots: ['icon', 'title', 'value', 'unit', 'delta', 'meta', 'scope', 'chart'],
    sampleHtml: `<tx-metric-card
  title="Solar"
  value="1.9"
  unit="kW"
  meta="Peak 3.1 kW at 13:05"
  scope="Today · kW"
  icon="i-carbon-solar-panel"
  tone="amber"
  delta='{"value":"0.5 kW","direction":"up","tone":"positive"}'
  chart='{
    "type":"area","domain":[0,3.3],"nowIndex":7,
    "series":[{"value":0.02,"label":"06"},{"value":0.55,"label":"08"},{"value":1.45,"label":"10"},{"value":2.42,"label":"11"},{"value":3.1,"label":"13:05","displayValue":"3.1"},{"value":2.95,"label":"14"},{"value":2.48,"label":"16"},{"value":1.9,"label":"18"},{"value":0.92,"label":"19:30"},{"value":0.05,"label":"21"}],
    "callouts":[{"index":4,"label":"3.1","placement":"top","marker":"ring"}],
    "yTicks":[{"value":3,"label":"3"},{"value":1.5,"label":""},{"value":0,"label":"0"}],
    "xTicks":[{"value":0,"label":"06"},{"value":4,"label":"12"},{"value":7,"label":"18"},{"value":9,"label":"21"}]
  }'
></tx-metric-card>`,
  },
  'motion-loader': {
    id: 'motion-loader',
    tag: 'tx-motion-loader',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMotionLoaderElement',
    defineHelper: 'defineTxMotionLoader',
    props: ['variant', 'playing', 'size', 'speed', 'label', 'labels', 'showLabel'],
    events: [],
    slots: [],
    sampleHtml: `<tx-motion-loader variant="ios-spinner" label="Loading"></tx-motion-loader>
<tx-motion-loader variant="apple-pulse-dots" label="Thinking"></tx-motion-loader>
<tx-motion-loader variant="apple-sound-wave" label="Wait"></tx-motion-loader>`,
  },
  'motion-metric': {
    id: 'motion-metric',
    tag: 'tx-motion-metric',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMotionMetricElement',
    defineHelper: 'defineTxMotionMetric',
    props: ['variant', 'interaction', 'data', 'series', 'metrics', 'status', 'period', 'periods', 'filterStyle', 'activeIndex', 'modelValue', 'range', 'running', 'message', 'disabled', 'animated', 'size', 'labels', 'formatValue', 'value'],
    events: ['update:period', 'update:active-index', 'update:model-value', 'update:range', 'update:running', 'update:message', 'select', 'filter', 'action', 'send'],
    slots: ['header', 'avatar', 'footer'],
    sampleHtml: `<tx-motion-metric
  variant="m-sales-arc"
  labels='{"period":"Period","empty":"No data for this period"}'
  data='{"title":"Sales target","description":"Listings delivered against plan","target":100,"unit":"%"}'
  periods='[
    {"value":"monthly","label":"This month","data":{"value":70,"metrics":[{"id":"listed","label":"Listed","value":30,"unit":"%"},{"id":"delivered","label":"Delivered","value":40,"unit":"%"}]}},
    {"value":"yearly","label":"This year","data":{"value":85,"metrics":[{"id":"listed","label":"Listed","value":35,"unit":"%"},{"id":"delivered","label":"Delivered","value":50,"unit":"%"}]}}
  ]'
></tx-motion-metric>`,
  },
  'motion-text': {
    id: 'motion-text',
    tag: 'tx-motion-text',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMotionTextElement',
    defineHelper: 'defineTxMotionText',
    props: ['text', 'variant', 'size', 'tag', 'locale', 'paused', 'trigger', 'replayKey', 'durationMs', 'staggerMs', 'transition', 'initialBlur', 'yOffset', 'scrambleSpeed', 'maxIterations', 'sequential', 'revealDirection', 'useOriginalCharsOnly', 'characters', 'firstText', 'secondText', 'mediaSrc', 'mediaType', 'mediaAlt', 'mediaPoster', 'mediaWidth', 'mediaHeight', 'mediaAutoplay', 'mediaLoop', 'mediaMuted', 'mediaPlaysinline', 'items', 'blurAmount', 'opacityAmount', 'showBrackets'],
    events: ['animation-start', 'animation-complete', 'animation-cancel', 'select', 'media-error'],
    slots: ['media'],
    sampleHtml: `<tx-motion-text variant="txt-blurup-word" locale="en" text="Design motion, keep the original text"></tx-motion-text>`,
  },
  'neon-text': {
    id: 'neon-text',
    tag: 'tx-neon-text',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxNeonTextElement',
    defineHelper: 'defineTxNeonText',
    props: ['text', 'color', 'powered', 'ignition', 'flicker', 'faultyGlyphs', 'glow', 'interactive', 'reach', 'backlight', 'theme', 'seed', 'tag', 'ariaLabel'],
    events: ['ignited', 'extinguished'],
    slots: [],
    sampleHtml: `<div style="display: grid; place-items: center; min-height: 180px; padding: 32px 24px; border-radius: 16px; background: radial-gradient(120% 90% at 50% 40%, #1b1d27, #0b0c11)">
  <tx-neon-text text="Open Late" color="#ff3d8b" theme="dark" style="font-size: clamp(36px, 7vw, 60px); font-weight: 600; letter-spacing: 0.04em"></tx-neon-text>
</div>`,
  },
  'outline-border': {
    id: 'outline-border',
    tag: 'tx-outline-border',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxOutlineBorderElement',
    defineHelper: 'defineTxOutlineBorder',
    props: ['as', 'variant', 'shape', 'borderRadius', 'borderWidth', 'borderColor', 'borderStyle', 'ringWidth', 'ringColor', 'offset', 'offsetBg', 'padding', 'clipMode', 'clipShape'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-outline-border ring-width="2" ring-color="var(--tx-color-primary)" offset="2" offset-bg="var(--tx-bg-color)">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 999px; background: linear-gradient(135deg, #409eff, #7c3aed); color: #fff; font-size: 13px; font-weight: 700">TX</div>
</tx-outline-border>
<tx-outline-border variant="border" border-width="2" border-color="var(--tx-border-color)" padding="2" shape="rect" border-radius="12">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 10px; background: linear-gradient(135deg, #0f172a, #475569); color: #fff; font-size: 13px; font-weight: 700">UI</div>
</tx-outline-border>`,
  },
  'prism-glow': {
    id: 'prism-glow',
    tag: 'tx-prism-glow',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxPrismGlowElement',
    defineHelper: 'defineTxPrismGlow',
    props: ['active', 'palette', 'placement', 'intensity', 'duration', 'collapseOnGrow', 'growTarget'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-prism-glow style="display: grid; max-width: 480px; min-height: 200px; overflow: hidden; border-radius: 16px; background: var(--tx-bg-color-overlay, #fff); box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5)">
  <div style="display: flex; flex-direction: column; gap: 4px; padding: 18px 20px">
    <strong style="font-size: 14px">Generating canvas</strong>
    <span style="font-size: 13px; color: var(--tx-text-color-regular, #606266)">Building 3 layers from your prompt</span>
  </div>
</tx-prism-glow>`,
  },
  'signal-meter': {
    id: 'signal-meter',
    tag: 'tx-signal-meter',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxSignalMeterElement',
    defineHelper: 'defineTxSignalMeter',
    props: ['value', 'max', 'tone', 'label', 'barHeight', 'barWidth'],
    events: [],
    slots: [],
    sampleHtml: `<div><tx-signal-meter value="3" tone="var(--tx-bui-green)" label="High confidence"></tx-signal-meter> High confidence</div>
<div><tx-signal-meter value="2" tone="var(--tx-bui-orange)" label="Needs review"></tx-signal-meter> Needs review</div>
<div><tx-signal-meter value="1" tone="var(--tx-bui-red)" label="Weak evidence"></tx-signal-meter> Weak evidence</div>
<div><tx-signal-meter value="0" tone="var(--tx-bui-ink-3)" label="No signal"></tx-signal-meter> No signal</div>`,
  },
  'spark-chart': {
    id: 'spark-chart',
    tag: 'tx-spark-chart',
    relatedTags: ['tx-chart-scrubber'],
    status: 'ready',
    tier: 'A',
    elementClass: 'TxSparkChartElement',
    defineHelper: 'defineTxSparkChart',
    props: ['series', 'theme', 'grid', 'gridLines', 'lineWidth', 'curve', 'xAxis', 'yAxis', 'xTicks', 'yTicks', 'xTickFormat', 'yTickFormat', 'padding', 'domain', 'activeIndex', 'interactive', 'baseline', 'endpoint', 'animation', 'ariaLabel'],
    events: ['update:active-index', 'hover', 'leave'],
    slots: [],
    sampleHtml: `<tx-spark-chart
  grid
  x-axis
  y-axis
  aria-label="Trend snapshot"
  style="display: block; max-width: 356px; height: 178px"
  series='[
    {"id":"mint","label":"Mint Chip","color":"var(--tx-bui-orange)","data":[{"time":1780315200,"value":-2.9},{"time":1780315800,"value":-3.18},{"time":1780316400,"value":-3.23},{"time":1780317000,"value":-3.12},{"time":1780317600,"value":-3.86},{"time":1780318200,"value":-3.52},{"time":1780318800,"value":-3.93},{"time":1780319400,"value":-3.96},{"time":1780320000,"value":-3.95},{"time":1780320600,"value":-4.41},{"time":1780321200,"value":-4.12},{"time":1780321800,"value":-4.04}]},
    {"id":"pistachio","label":"Pistachio","color":"var(--tx-bui-accent)","data":[{"time":1780315200,"value":0.22},{"time":1780315800,"value":0.45},{"time":1780316400,"value":0.51},{"time":1780317000,"value":0.55},{"time":1780317600,"value":0.91},{"time":1780318200,"value":0.76},{"time":1780318800,"value":1.02},{"time":1780319400,"value":1.01},{"time":1780320000,"value":1.05},{"time":1780320600,"value":1.15},{"time":1780321200,"value":1.16},{"time":1780321800,"value":1.35}]}
  ]'
></tx-spark-chart>`,
  },
  'tuff-logo-stroke': {
    id: 'tuff-logo-stroke',
    tag: 'tx-tuff-logo-stroke',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxTuffLogoStrokeElement',
    defineHelper: 'defineTxTuffLogoStroke',
    props: ['size', 'mode', 'durationMs', 'strokeColor', 'fillStartColor', 'fillEndColor', 'outerStartColor', 'outerEndColor'],
    events: [],
    slots: [],
    sampleHtml: `<tx-tuff-logo-stroke size="128" mode="breathe" duration-ms="2800" stroke-color="#3b82f6" fill-start-color="#0ea5e9" fill-end-color="#8b5cf6" outer-start-color="#fb7185" outer-end-color="#7e22ce"></tx-tuff-logo-stroke>`,
  },
  'version-capsule': {
    id: 'version-capsule',
    tag: 'tx-version-capsule',
    relatedTags: ['tx-version-download-panel', 'tx-version-history-panel'],
    status: 'ready',
    tier: 'A',
    elementClass: 'TxVersionCapsuleElement',
    defineHelper: 'defineTxVersionCapsule',
    props: ['version', 'channel', 'tone', 'historyLabel', 'showHistoryLabel', 'downloadLabel', 'viewMoreLabel', 'backLabel', 'showViewMore', 'panel', 'disabled', 'closeOnClickOutside', 'closeOnEsc'],
    events: ['update:panel', 'download', 'history'],
    slots: ['download', 'history'],
    sampleHtml: `<tx-version-capsule version="v2.4.13-beta.19" channel="BETA" tone="preview" history-label="History" download-label="Download this build">
  <tx-version-download-panel slot="download"
    builds-label="Choose a build"
    download-label="Download"
    notice='{"tone":"warning","title":"Preview channel build","description":"Heads up: this build is not fully signed or regression-tested yet.","points":["Features may change without notice","Not fully regression-tested","Recommended for early adopters only"]}'
    builds='[
      {"id":"mac-arm","name":"macOS · Apple silicon","meta":".dmg · 126 MB","href":"#mac-arm","recommended":true,"icon":"i-carbon-apple"},
      {"id":"mac-x64","name":"macOS · Intel","meta":".dmg · 131 MB","href":"#mac-x64","icon":"i-carbon-apple"},
      {"id":"win","name":"Windows · x64","meta":".exe · 118 MB","href":"#win","icon":"i-carbon-grid"},
      {"id":"linux","name":"Linux · x64","meta":".AppImage · 140 MB","href":"#linux","icon":"i-carbon-linux-alt"}
    ]'
  ></tx-version-download-panel>
  <tx-version-history-panel slot="history"
    title="Version history"
    count-label="6 releases"
    notes-label="What's new"
    latest='{"id":"1","tag":"v2.4.13-beta.19","channel":"BETA","tone":"preview","date":"Jul 21","note":"Hardened app icon self-healing and fixed several build issues."}'
    entries='[
      {"id":"2","tag":"v2.4.13-beta.18","channel":"BETA","tone":"preview","date":"Jul 21","href":"#b18"},
      {"id":"3","tag":"v2.4.12","channel":"RELEASE","tone":"stable","date":"Jul 12","href":"#v2412"},
      {"id":"4","tag":"v2.4.11","channel":"RELEASE","tone":"stable","date":"Jul 3","href":"#v2411"}
    ]'
  ></tx-version-history-panel>
</tx-version-capsule>`,
  },
  'device-mockup': {
    id: 'device-mockup',
    tag: 'tx-device-mockup',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxDeviceMockupElement',
    defineHelper: 'defineTxDeviceMockup',
    props: ['device', 'scene', 'orientation', 'frameStyle', 'finish', 'bezelColor', 'bezelWidth', 'radius', 'width', 'height', 'fit', 'scale', 'maxWidth', 'maxHeight', 'perspective', 'interactiveTilt', 'tiltMaxAngle', 'shadow', 'framing', 'screenGlare', 'backdropNoise', 'animated', 'showShell', 'showCutout', 'showStatusBar', 'statusBarTheme', 'statusBarTime', 'showHomeIndicator', 'showHardwareButtons', 'browserUrl', 'browserTitle', 'browserTheme', 'backdrop', 'gradientPreset', 'backdropValue', 'stageRatio', 'stagePadding', 'src', 'alt', 'objectFit', 'title', 'watermark', 'labels'],
    events: ['metrics-change'],
    slots: ['browser-bar', 'default', 'overlay', 'status-bar', 'caption', 'watermark'],
    sampleHtml: `<tx-device-mockup device="iphone-17-pro" finish="titanium" shadow="elevated" fit="contain" max-height="372" show-status-bar show-cutout status-bar-theme="dark" status-bar-time="9:41" animated>
  <div style="height: 100%; box-sizing: border-box; padding: 72px 24px 24px; background: #0f172a; color: #f8fafc">
    <small>Tuff Workspace</small>
    <h3>99.8% uptime</h3>
    <p>3 builds running · last deploy 4 min ago</p>
  </div>
</tx-device-mockup>`,
  },
  'motion-button': {
    id: 'motion-button',
    tag: 'tx-motion-button',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxMotionButtonElement',
    defineHelper: 'defineTxMotionButton',
    props: ['sourceId', 'variant', 'label', 'activeLabel', 'ariaLabel', 'icon', 'activeIcon', 'iconColor', 'activeIconColor', 'activeFill', 'size', 'disabled', 'animated', 'selected', 'count', 'burst', 'href', 'target', 'rel', 'type', 'iconOnly', 'hoverBackground', 'holdDuration', 'spring', 'magneticStrength', 'magneticRange', 'magneticSpring', 'items', 'blurAmount', 'opacityAmount', 'showBrackets'],
    events: ['click', 'select'],
    slots: ['default', 'icon', 'active-icon', 'reveal'],
    sampleHtml: `<tx-motion-button source-id="2" label="Star on GitHub"></tx-motion-button>
<tx-motion-button source-id="4" label="Copy hash" active-label="Copied" selected></tx-motion-button>
<tx-motion-button variant="morph" icon="menu" active-icon="close" label="Open menu" active-label="Close menu"></tx-motion-button>
<tx-motion-button source-id="20" label="Like" count="12" burst></tx-motion-button>
<tx-motion-button variant="focus-blur" aria-label="Project links" items='[{"label":"Docs","href":"#docs"},{"label":"Changelog","href":"#changelog"},{"label":"Community","href":"#community"}]'></tx-motion-button>`,
  },
  'motion-control': {
    id: 'motion-control',
    tag: 'tx-motion-control',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxMotionControlElement',
    defineHelper: 'defineTxMotionControl',
    props: ['variant', 'modelValue', 'options', 'items', 'count', 'min', 'max', 'step', 'disabled', 'size', 'status', 'progress', 'open', 'animated', 'label', 'tooltip', 'href', 'target', 'newItem', 'maxItems', 'minItems', 'canBack', 'canForward', 'labels', 'value'],
    events: ['update:model-value', 'change', 'select', 'update:items', 'update:open', 'close', 'add', 'action', 'navigate', 'download'],
    slots: ['default', 'preview'],
    sampleHtml: `<tx-motion-control variant="frequency-selector" value="weekly" labels='{"frequency":"Frequency","confirm":"Confirm selection"}' options='[{"value":"daily","label":"Daily"},{"value":"weekly","label":"Weekly"},{"value":"monthly","label":"Monthly"},{"value":"yearly","label":"Yearly"}]'></tx-motion-control>
<tx-motion-control variant="yui-category-select" value="design" labels='{"choose":"Choose an option"}' options='[{"value":"design","label":"Design"},{"value":"dev","label":"Development"},{"value":"test","label":"Testing"}]'></tx-motion-control>
<tx-motion-control variant="quantity-counter" value="3" min="1" max="20" labels='{"increase":"Increase","decrease":"Decrease"}'></tx-motion-control>`,
  },
  'motion-dock': {
    id: 'motion-dock',
    tag: 'tx-motion-dock',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxMotionDockElement',
    defineHelper: 'defineTxMotionDock',
    props: ['items', 'activeId', 'reorderable', 'disabled', 'paused', 'size', 'itemSize', 'magnifiedSize', 'distance', 'showLabels', 'surface', 'labels'],
    events: ['update:items', 'reorder', 'update:active-id', 'select'],
    slots: [],
    sampleHtml: `<tx-motion-dock active-id="files" reorderable
  labels='{"dock":"Application dock","reordered":"Moved {label} to position {position} of {total}."}'
  items='[{"id":"files","label":"Files"},{"id":"search","label":"Search"},{"id":"calendar","label":"Calendar"},{"id":"terminal","label":"Terminal"},{"id":"settings","label":"Settings"},{"id":"locked","label":"Locked","disabled":true}]'></tx-motion-dock>`,
  },
  'card-spread': {
    id: 'card-spread',
    tag: 'tx-card-spread',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxCardSpreadElement',
    defineHelper: 'defineTxCardSpread',
    props: ['items', 'modelValue', 'variant', 'expanded', 'angle', 'gap', 'yOffset', 'hoverIntensity', 'duration', 'colorful', 'blurAmount', 'opacityAmount', 'showBrackets', 'animated', 'disabled', 'draggable', 'size', 'ariaLabel', 'expandLabel', 'collapseLabel', 'value'],
    events: ['update:model-value', 'update:expanded', 'select'],
    slots: ['empty'],
    sampleHtml: `<tx-card-spread variant="card-arc-5" value="0" size="sm" colorful
  aria-label="Original cards" expand-label="Expand cards" collapse-label="Collapse cards"
  items='[{"id":"c1","title":"Original card 1","description":"Lake study"},{"id":"c2","title":"Original card 2","description":"Ridge line"},{"id":"c3","title":"Original card 3","description":"Valley light"},{"id":"c4","title":"Original card 4","description":"Coastal mist"},{"id":"c5","title":"Original card 5","description":"Night sky"}]'></tx-card-spread>`,
  },
  'carousel-3d': {
    id: 'carousel-3d',
    tag: 'tx-carousel-3d',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxCarousel3DElement',
    defineHelper: 'defineTxCarousel3D',
    props: ['items', 'modelValue', 'variant', 'expanded', 'loop', 'animated', 'disabled', 'draggable', 'controls', 'dots', 'timeline', 'timelineHover', 'duration', 'size', 'ariaLabel', 'previousLabel', 'nextLabel', 'itemLabel', 'timelineLabel', 'value'],
    events: ['update:model-value', 'change'],
    slots: ['empty'],
    sampleHtml: `<tx-carousel-3d variant="card-cover-flow" value="2" size="sm"
  aria-label="Original landscapes" previous-label="Previous" next-label="Next" item-label="Original landscape" timeline-label="Timeline"
  items='[{"id":0,"title":"Lake at dawn","date":"Today","description":"Original landscape 1"},{"id":1,"title":"Forest path","date":"Yesterday","description":"Original landscape 2"},{"id":2,"title":"Valley sunset","date":"Last week","description":"Original landscape 3"},{"id":3,"title":"Ridge at dusk","date":"Last month","description":"Original landscape 4"},{"id":4,"title":"Coastal mist","date":"Last year","description":"Original landscape 5"}]'></tx-carousel-3d>`,
  },
  'crystalized-ball': {
    id: 'crystalized-ball',
    tag: 'tx-crystalized-ball',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxCrystalizedBallElement',
    defineHelper: 'defineTxCrystalizedBall',
    props: ['preset', 'color', 'theme', 'size', 'strands', 'crackle', 'flares', 'glow', 'haze', 'sparks', 'particleCount', 'fill', 'motion', 'particleShape', 'depth', 'twinkle', 'speed', 'dustSpeed', 'sway', 'interactive', 'hoverStrength', 'paused'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-crystalized-ball preset="plasma" style="display: block; width: 320px; height: 260px; border-radius: 16px; background: #09090d"></tx-crystalized-ball>`,
  },
  'data-mosaic': {
    id: 'data-mosaic',
    tag: 'tx-data-mosaic',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxDataMosaicElement',
    defineHelper: 'defineTxDataMosaic',
    props: ['source', 'src', 'media', 'field', 'palette', 'stage', 'cell', 'gap', 'tileRadius', 'digits', 'layout', 'shrink', 'threshold', 'accents', 'split', 'intro', 'cycle', 'speed', 'animated', 'paused', 'fps', 'aspectRatio', 'radius', 'ariaLabel', 'labels'],
    events: ['update:split'],
    slots: ['default'],
    sampleHtml: `<tx-data-mosaic source="globe" cell="16" accents="3" radius="16" aspect-ratio="4 / 3"
  aria-label="A turning globe made of numbered tiles" style="display: block; width: 320px"></tx-data-mosaic>`,
  },
  'deployment-deck': {
    id: 'deployment-deck',
    tag: 'tx-deployment-deck',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxDeploymentDeckElement',
    defineHelper: 'defineTxDeploymentDeck',
    props: ['stages', 'activeIndex', 'maxVisibleStack', 'stackOffset', 'matrixRows', 'matrixHeight', 'showMatrix', 'interactive', 'theme', 'paused', 'ariaLabel'],
    events: ['update:active-index', 'select'],
    slots: ['badge', 'footer', 'actions'],
    sampleHtml: `<tx-deployment-deck style="display: block; max-width: 380px"
  stages='[{"id":"init","title":"Initializing","status":"success","duration":2.4,"log":"Build container ready"},{"id":"build","title":"Building","status":"running","duration":4,"progress":0.64,"timestamp":"11:54:36.892","log":"Compiling bundles...","tone":"warning"}]'></tx-deployment-deck>`,
  },
  'gradient-ascii': {
    id: 'gradient-ascii',
    tag: 'tx-gradient-ascii',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxGradientAsciiElement',
    defineHelper: 'defineTxGradientAscii',
    props: ['preset', 'colors', 'shape', 'characters', 'cellSize', 'density', 'glyphOpacity', 'gradientOpacity', 'glow', 'flicker', 'softness', 'scale', 'flow', 'speed', 'grain', 'scrambleRadius', 'clickEffect', 'interactive', 'theme', 'paused'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-gradient-ascii preset="atmosphere" shape="horizon" style="display: block; width: 360px; height: 220px; border-radius: 16px"></tx-gradient-ascii>`,
  },
  'micro-slats': {
    id: 'micro-slats',
    tag: 'tx-micro-slats',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxMicroSlatsElement',
    defineHelper: 'defineTxMicroSlats',
    props: ['preset', 'color', 'glintColor', 'backgroundColor', 'slatWidth', 'slatHeight', 'gap', 'roundness', 'scale', 'speed', 'direction', 'chop', 'stretch', 'glint', 'contrast', 'perspective', 'fog', 'interactive', 'cursorStrength', 'cursorSize', 'trail', 'paused'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-micro-slats preset="swell" style="display: block; width: 360px; height: 220px; border-radius: 16px"></tx-micro-slats>`,
  },
  'paper-crumple': {
    id: 'paper-crumple',
    tag: 'tx-paper-crumple',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxPaperCrumpleElement',
    defineHelper: 'defineTxPaperCrumple',
    props: ['src', 'alt', 'releaseMode', 'crumpleAmount', 'holdDuration', 'releaseDuration', 'creaseStrength', 'foldDensity', 'foldSharpness', 'wrinkleDepth', 'paperGrain', 'roughness', 'paperBack', 'lightStrength', 'lightAngle', 'shadows', 'shadowOpacity', 'draggable', 'dragTilt', 'dropRadius', 'returnToCenter', 'imageFit', 'width', 'height', 'rotation', 'foldSeed', 'disabled'],
    events: ['crumple-start', 'crumple-end', 'release'],
    slots: [],
    sampleHtml: `<tx-paper-crumple release-mode="creased" width="240" height="190" style="display: block; width: 340px; height: 280px"></tx-paper-crumple>`,
  },
  'flip-book': {
    id: 'flip-book',
    tag: 'tx-flip-book',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxFlipBookElement',
    defineHelper: 'defineTxFlipBook',
    props: ['pages', 'modelValue', 'mode', 'compact', 'settings', 'padding', 'imageRadius', 'creaseOpacity', 'paperColor', 'shadowIntensity', 'loop', 'controls', 'settingsPanel', 'intro', 'introFlips', 'animated', 'disabled', 'draggable', 'duration', 'size', 'ariaLabel', 'labels', 'value'],
    events: ['update:model-value', 'update:settings', 'change', 'flip-start', 'flip-end'],
    slots: ['empty'],
    sampleHtml: `<tx-flip-book mode="book" value="1" size="sm" padding="14" image-radius="8" crease-opacity="20" aria-label="Original paper studies"
  labels='{"previous":"Previous","next":"Next","settings":"Book settings","padding":"Image padding","imageRadius":"Image radius","creaseOpacity":"Crease opacity","paperColor":"Paper color","shadowIntensity":"Shadow intensity","intro":"Replay opening flips"}'
  pages='[{"id":0,"title":"Page 1","content":"Morning light from the left warms the paper."},{"id":1,"title":"Page 2","content":"Pencil first: the ridge line, the sky left blank."},{"id":2,"title":"Page 3","content":"Watercolor in layers, each one left to dry."},{"id":3,"title":"Page 4","content":"The shadow in the crease runs deeper than expected."},{"id":4,"title":"Page 5","content":"The last page is saved for quick notes."},{"id":5,"title":"Page 6","content":"Closed again, the edges already soft with use."}]'></tx-flip-book>`,
  },
  'fold-page': {
    id: 'fold-page',
    tag: 'tx-fold-page',
    relatedTags: ['tx-fold-corner'],
    status: 'ready',
    tier: 'C',
    elementClass: 'TxFoldPageElement',
    defineHelper: 'defineTxFoldPage',
    props: ['modelValue', 'progress', 'panels', 'count', 'direction', 'foldStyle', 'foldAngle', 'perspective', 'creaseOpacity', 'surface', 'surfaceColor', 'surfaceOpacity', 'size', 'radius', 'draggable', 'clickToToggle', 'stiffness', 'damping', 'disabled', 'ariaLabel', 'labels', 'open'],
    events: ['update:model-value', 'update:progress', 'change', 'fold-start', 'fold-end'],
    slots: ['cover', 'panel-*'],
    sampleHtml: `<tx-fold-page fold-style="gate" direction="horizontal" size="md"
  panels='[{"id":"surface","badge":"01 · Surface","title":"Refraction Base","subtitle":"Follows default refraction spec","content":"Each facet pairs TxBaseSurface specular highlights with crisp theme tokens."},{"id":"crease","badge":"02 · Lighting","title":"Crease Shading","subtitle":"Continuous angle-driven sheen","content":"Panels share exact 3D seam coordinates while bevel shading tracks fold angle."},{"id":"spring","badge":"03 · Physics","title":"Spring Momentum","subtitle":"Driven by shared stepSpring","content":"Pointer drags track live with rubberbanding and settle smoothly on release."}]'>
  <div slot="cover">
    <small>TUFFEX PRO · FOLD</small>
    <p><strong>Refraction Tri-Fold Brochure</strong></p>
    <p>Click or pull outward to open</p>
  </div>
</tx-fold-page>
<tx-fold-corner corner="bottom-right" trigger="hover-drag" size="lg">
  <div>
    <small>DRAFT #204</small>
    <p><strong>Tuff Workspace Manifest</strong></p>
    <p>Hover to curl the corner, or drag diagonally across the sheet to reveal the token.</p>
  </div>
  <div slot="under">
    <small>UNDERLAY · SECRET KEY</small>
    <p><strong>Signing Token Unlocked</strong></p>
    <code>tx_demo_fold_preview</code>
  </div>
</tx-fold-corner>`,
  },
  'fusion': {
    id: 'fusion',
    tag: 'tx-fusion',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxFusionElement',
    defineHelper: 'defineTxFusion',
    props: ['modelValue', 'disabled', 'trigger', 'direction', 'gap', 'duration', 'easing', 'blur', 'alpha', 'alphaOffset', 'open'],
    events: ['update:model-value', 'change'],
    slots: ['a', 'b'],
    sampleHtml: `<tx-fusion trigger="hover" gap="54" duration="260" alpha="29" alpha-offset="-10">
  <div slot="a" style="padding: 10px 16px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">Synced</div>
  <div slot="b" role="img" aria-label="Done" style="display: grid; place-items: center; width: 40px; height: 40px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">✓</div>
</tx-fusion>`,
  },
  'fusion-surface': {
    id: 'fusion-surface',
    tag: 'tx-fusion-surface',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxFusionSurfaceElement',
    defineHelper: 'defineTxFusionSurface',
    props: ['buds', 'radius', 'fillet', 'breakAt', 'fill', 'stroke', 'strokeWidth', 'shadow', 'transition', 'contentBlur'],
    events: ['break', 'settle'],
    slots: ['default'],
    sampleHtml: `<tx-fusion-surface radius="18" fillet="12" stroke="var(--tx-border-color-lighter)"
  buds='[{"id":"top","edge":"top","width":64,"height":24},{"id":"right","edge":"right","width":40,"height":24},{"id":"bottom","edge":"bottom","width":64,"height":24,"center":60},{"id":"left","edge":"left","width":40,"height":24,"open":false}]'>
  <div style="display: grid; place-items: center; width: 220px; height: 120px">Buds grow from every edge</div>
</tx-fusion-surface>`,
  },
  'glass-surface': {
    id: 'glass-surface',
    tag: 'tx-glass-surface',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxGlassSurfaceElement',
    defineHelper: 'defineTxGlassSurface',
    props: ['width', 'height', 'borderRadius', 'engine', 'borderWidth', 'brightness', 'opacity', 'blur', 'displace', 'backgroundOpacity', 'saturation', 'distortionScale', 'redOffset', 'greenOffset', 'blueOffset', 'xChannel', 'yChannel', 'mixBlendMode', 'bezel', 'thickness', 'ior', 'refraction', 'zoom', 'profile', 'rimLight', 'rimSaturation', 'dispersion', 'frost'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-glass-surface width="360" height="160" border-radius="20" background-opacity="0.08">
  <div>
    <strong>Glass Journal</strong>
    <p>Layered clarity with visible depth</p>
  </div>
</tx-glass-surface>`,
  },
  'icon-morph': {
    id: 'icon-morph',
    tag: 'tx-icon-morph',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxIconMorphElement',
    defineHelper: 'defineTxIconMorph',
    props: ['icon', 'from', 'to', 'progress', 'spring', 'reducedMotion', 'size', 'color', 'strokeWidth', 'absoluteStrokeWidth', 'viewBox', 'label'],
    events: [],
    slots: [],
    sampleHtml: `<tx-icon-morph icon="menu" size="48" spring="snappy" label="Menu"></tx-icon-morph>
<tx-icon-morph from="play" to="pause" progress="0.5" size="48" label="Play, halfway to pause"></tx-icon-morph>`,
  },
  'image-generation': {
    id: 'image-generation',
    tag: 'tx-image-generation',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxImageGenerationElement',
    defineHelper: 'defineTxImageGeneration',
    props: ['preset', 'theme', 'strength', 'speed', 'pixelScale', 'cardBg', 'colors', 'images', 'autoReveal', 'revealDelayRange', 'revealInitialDelay', 'revealHoldMs', 'revealFadeOutMs', 'borderRadius', 'paused', 'fragmentShader', 'excludeSrcs'],
    events: ['cycle'],
    slots: ['default'],
    sampleHtml: `<tx-image-generation preset="pixels-organic">
  <div role="img" aria-label="Generating image" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>
<tx-image-generation preset="sweep-gradient" speed="0.8">
  <div role="img" aria-label="Generating image" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>`,
  },
  'liquid': {
    id: 'liquid',
    tag: 'tx-liquid',
    relatedTags: ['tx-liquid-item'],
    status: 'ready',
    tier: 'C',
    elementClass: 'TxLiquidElement',
    defineHelper: 'defineTxLiquid',
    props: ['blur', 'contrast', 'fill', 'shadow', 'filterPadding'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-liquid fill="var(--tx-bg-color, #fff)" shadow="0 2px 8px rgba(0, 0, 0, 0.14)">
  <tx-liquid-item transition="bouncy">
    <span role="img" aria-label="Star" style="display: inline-grid; place-items: center; width: 48px; height: 48px">✦</span>
  </tx-liquid-item>
  <tx-liquid-item y="-14" transition="bouncy" delay="40">
    <span role="img" aria-label="Moon" style="display: inline-grid; place-items: center; width: 48px; height: 48px">☾</span>
  </tx-liquid-item>
  <tx-liquid-item transition="bouncy" delay="80">
    <span role="img" aria-label="Note" style="display: inline-grid; place-items: center; width: 48px; height: 48px">♪</span>
  </tx-liquid-item>
  <tx-liquid-item x="18" scale="1.1">
    <span role="img" aria-label="Add" style="display: inline-grid; place-items: center; width: 48px; height: 48px">＋</span>
  </tx-liquid-item>
</tx-liquid>`,
  },
  'metal-fx': {
    id: 'metal-fx',
    tag: 'tx-metal-fx',
    relatedTags: ['tx-metal-badge', 'tx-metal-text'],
    status: 'ready',
    tier: 'C',
    elementClass: 'TxMetalFxElement',
    defineHelper: 'defineTxMetalFx',
    props: ['variant', 'preset', 'theme', 'strength', 'glowGain', 'paused', 'borderRadius', 'normalizeHostStyles', 'reflectionTargets', 'disableGlow', 'innerShadow', 'shaderScale', 'ringCssPx', 'scale', 'mask', 'glowMode'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-metal-fx preset="chromatic">
  <a href="#pricing" style="display: inline-flex; align-items: center; height: 36px; padding: 0 18px">Upgrade to Pro</a>
</tx-metal-fx>
<tx-metal-fx variant="circle" preset="chromatic" inner-shadow strength="0.9">
  <button type="button" aria-label="Send" style="width: 40px; height: 40px; border: 0; border-radius: 999px">↑</button>
</tx-metal-fx>
<span>Plan <tx-metal-text font="500 28px/1.2 Inter, system-ui, sans-serif" color="#e2e2e2" children="Pro"></tx-metal-text></span>
<span>Live mode <tx-metal-badge children="New"></tx-metal-badge></span>`,
  },
  'pixel-field': {
    id: 'pixel-field',
    tag: 'tx-pixel-field',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxPixelFieldElement',
    defineHelper: 'defineTxPixelField',
    props: ['preset', 'src', 'text', 'palette', 'stage', 'pixelSize', 'gap', 'density', 'speed', 'animated', 'paused', 'interactive', 'interaction', 'pointerRadius', 'pointerStrength', 'parallax', 'rippleOnClick', 'aspectRatio', 'radius', 'ariaLabel', 'labels'],
    events: ['pulse'],
    slots: ['default'],
    sampleHtml: `<tx-pixel-field preset="orb" palette="violet" stage="obsidian" interaction="repel" pixel-size="3" gap="1.6" radius="20" aspect-ratio="4 / 3"
  aria-label="Violet orb particle field" style="display: block; width: 320px">
  <div>
    <strong>Orb</strong>
    <p>Move the pointer across the field to push the particles away.</p>
  </div>
</tx-pixel-field>`,
  },
  'text-morph': {
    id: 'text-morph',
    tag: 'tx-text-morph',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxTextMorphElement',
    defineHelper: 'defineTxTextMorph',
    props: ['text', 'tag', 'durationMs', 'easing', 'spring', 'scale', 'numbers', 'decimals', 'locale', 'cursorIndex', 'disabled', 'respectReducedMotion', 'debug'],
    events: ['animation-start', 'animation-complete', 'animation-cancel'],
    slots: [],
    sampleHtml: `<tx-text-morph text="Hello world" duration-ms="400"></tx-text-morph>
<tx-text-morph text="$1,318" numbers></tx-text-morph>`,
  },
  'text-transformer': {
    id: 'text-transformer',
    tag: 'tx-text-transformer',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxTextTransformerElement',
    defineHelper: 'defineTxTextTransformer',
    props: ['text', 'mode', 'durationMs', 'blurPx', 'tag', 'wrap'],
    events: [],
    slots: [],
    sampleHtml: `<tx-text-transformer text="Hello world"></tx-text-transformer>
<tx-text-transformer text="Operational" mode="fade" duration-ms="260" blur-px="10"></tx-text-transformer>`,
  },
  'touch-surface': {
    id: 'touch-surface',
    tag: 'tx-touch-surface',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxTouchSurfaceElement',
    defineHelper: 'defineTxTouchSurface',
    props: ['surface', 'disabled', 'selectable', 'lean', 'maxLean', 'hoverLift', 'pressGrow', 'stretch', 'maxStretch', 'swell', 'stiffness', 'damping', 'mode', 'radius', 'color', 'opacity', 'fallbackMaskOpacity', 'blur', 'filterSaturation', 'filterContrast', 'filterBrightness', 'saturation', 'brightness', 'backgroundOpacity', 'borderWidth', 'displace', 'distortionScale', 'refractionStrength', 'refractionProfile', 'refractionTone', 'refractionAngle', 'refractionLightX', 'refractionLightY', 'refractionHaloOpacity', 'redOffset', 'greenOffset', 'blueOffset', 'xChannel', 'yChannel', 'mixBlendMode', 'moving', 'fallbackMode', 'settleDelay', 'autoDetect', 'transitionDuration', 'fake', 'fakeIndex', 'preset', 'systemBackdrop', 'refractionRenderer', 'refractionGlassOpacity', 'overlayOpacity', 'flowLight', 'flowLightIntensity', 'tag', 'width', 'height', 'borderRadius', 'engine', 'bezel', 'thickness', 'ior', 'refraction', 'zoom', 'profile', 'rimLight', 'rimSaturation', 'dispersion', 'frost'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-touch-surface lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span style="display: grid; place-items: center; width: 176px; height: 64px">Base</span>
</tx-touch-surface>
<tx-touch-surface surface="glass" lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span>Glass</span>
</tx-touch-surface>`,
  },
  'voice-beam': {
    id: 'voice-beam',
    tag: 'tx-voice-beam',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxVoiceBeamElement',
    defineHelper: 'defineTxVoiceBeam',
    props: ['type', 'scale', 'stream', 'level', 'sensitivity', 'threshold', 'attack', 'release', 'idle', 'breatheDuration', 'reach', 'spread', 'bands', 'flow', 'organic', 'processing', 'processingDuration', 'processingLevel', 'processingEase', 'processingTravel', 'processingCurve', 'cornerFollow', 'colorVariant', 'colors', 'bandColors', 'theme', 'staticColors', 'hueRange', 'hueDuration', 'active', 'paused', 'borderRadius', 'brightness', 'saturation', 'glowSize', 'strokeOpacity', 'innerOpacity', 'bloomOpacity', 'bend', 'bandStrength', 'bandWidth', 'bandPosition', 'bandCurve', 'bandSpread', 'bandSkew', 'bandOffset', 'bandTail', 'bandTailPosition', 'bandTailCurve', 'bandTailOverflow', 'bandAberration', 'distortion', 'distortionDetail', 'glowWidth', 'glowHeight', 'lobeSpacing', 'rangeWidth', 'rangeHeight', 'softness', 'coreSize', 'coreLight', 'coreLightWidth', 'coreLightHeight', 'strokeScale', 'innerScale', 'innerHeight', 'bloomScale', 'bloomHeight', 'strength', 'css'],
    events: ['level', 'activate', 'deactivate'],
    slots: ['default'],
    sampleHtml: `<tx-voice-beam border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">Ask anything…</tx-card>
</tx-voice-beam>
<tx-voice-beam processing border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">Transcribing…</tx-card>
</tx-voice-beam>`,
  },
  'voice-ring': {
    id: 'voice-ring',
    tag: 'tx-voice-ring',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxVoiceRingElement',
    defineHelper: 'defineTxVoiceRing',
    props: ['type', 'state', 'size', 'stream', 'analyser', 'level', 'sensitivity', 'threshold', 'attack', 'release', 'idle', 'calm', 'voiceSpeed', 'emotion', 'emotionColors', 'saturation', 'accent', 'gradientAngle', 'gradientSpin', 'neutral', 'colorBrightness', 'colorHue', 'gradientStart', 'gradientWidth', 'direction', 'directionMove', 'directionPull', 'directionDeform', 'directionSquash', 'directionLens', 'directionStretch', 'directionSplit', 'directionBlur', 'directionBounce', 'directionMargin', 'directionBounds', 'hoverBend', 'theme', 'speed', 'paused', 'color', 'dots', 'dotSize', 'opts', 'frame', 'ariaLabel', 'labels'],
    events: ['level'],
    slots: [],
    sampleHtml: `<tx-voice-ring type="ring" state="listening" size="172" emotion="calm" theme="dark"
  aria-label="Voice assistant" labels='{"idle":"Idle","listening":"Listening","speaking":"Speaking","processing":"Processing"}'></tx-voice-ring>`,
  },
  'auto-sizer': {
    id: 'auto-sizer',
    tag: 'tx-auto-sizer',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxAutoSizerElement',
    defineHelper: 'defineTxAutoSizer',
    props: ['as', 'innerAs', 'width', 'height', 'inline', 'durationMs', 'easing', 'outerClass', 'innerClass', 'rounding', 'immediate', 'rafBatch', 'observeTarget'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-auto-sizer height width="false" duration-ms="250" style="display: block; max-width: 420px; padding: 12px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="font-weight: 600; margin-bottom: 8px">Tab A</div>
  <div style="color: var(--tx-text-color-secondary)">Short content.</div>
</tx-auto-sizer>`,
  },
  'base-anchor': {
    id: 'base-anchor',
    tag: 'tx-base-anchor',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxBaseAnchorElement',
    defineHelper: 'defineTxBaseAnchor',
    props: ['modelValue', 'disabled', 'eager', 'placement', 'offset', 'width', 'minWidth', 'maxWidth', 'maxHeight', 'unlimitedHeight', 'matchReferenceWidth', 'referenceClass', 'virtualReference', 'disableFlip', 'animation', 'useCard', 'panelVariant', 'panelBackground', 'panelShadow', 'panelRadius', 'panelPadding', 'panelCard', 'surfaceMotionAdaptation', 'showArrow', 'arrowSize', 'keepAliveContent', 'closeOnClickOutside', 'closeOnEsc', 'toggleOnReferenceClick', 'hoverBridge', 'delayNode', 'open'],
    events: ['update:model-value', 'open', 'close', 'floating-enter', 'floating-leave'],
    slots: ['reference', 'default'],
    sampleHtml: `<tx-base-anchor placement="bottom-start" show-arrow>
  <tx-button slot="reference">Click</tx-button>
  <div style="width: 220px">Popover content with anchor-positioned motion and a placement-following arrow.</div>
</tx-base-anchor>`,
  },
  'charts': {
    id: 'charts',
    tag: 'tx-line-chart',
    relatedTags: ['tx-echart', 'tx-bar-chart', 'tx-pie-chart', 'tx-funnel-chart', 'tx-radar-chart', 'tx-gauge-chart', 'tx-heatmap-chart', 'tx-treemap-chart', 'tx-scatter-chart', 'tx-sankey-chart', 'tx-timeseries-chart', 'tx-learning-curve', 'tx-mono-chart', 'tx-dither-chart', 'tx-bubble-map', 'tx-choropleth-map'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxLineChartElement',
    defineHelper: 'defineTxLineChart',
    props: ['series', 'categories', 'xAxisName', 'yAxisName', 'showLegend', 'grid', 'zoom', 'cooperativeWheel', 'option', 'height', 'theme', 'ariaLabel', 'loading'],
    events: [],
    slots: [],
    sampleHtml: `<tx-line-chart height="260" y-axis-name="Count" categories='["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]' series='[{"name":"Installs","data":[420,468,512,494,548,610,586],"area":true},{"name":"Sessions","data":[820,932,901,934,1290,1330,1320]}]'></tx-line-chart>
<tx-pie-chart height="260" donut="60" center-label="Traffic share" unit="views" data='[{"name":"Docs","value":4820},{"name":"Blog","value":3160},{"name":"Store","value":2140},{"name":"Pricing","value":980},{"name":"Other","value":640}]'></tx-pie-chart>`,
  },
  'code-editor': {
    id: 'code-editor',
    tag: 'tx-code-editor',
    relatedTags: ['tx-code-editor-toolbar'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxCodeEditorElement',
    defineHelper: 'defineTxCodeEditor',
    props: ['modelValue', 'language', 'theme', 'viewMode', 'viewModeToggle', 'readOnly', 'lineNumbers', 'lineWrapping', 'placeholder', 'tabSize', 'formatOnBlur', 'formatOnInit', 'lint', 'search', 'completion', 'extensions', 'value'],
    events: ['update:model-value', 'update:view-mode', 'change', 'focus', 'blur', 'format'],
    slots: ['toolbar'],
    sampleHtml: `<div style="display: grid; gap: 16px">
  <tx-code-editor language="json" placeholder="JSON config" value='{"name":"Tuffex","version":1,"features":["lint","format","search"]}'></tx-code-editor>
  <tx-code-editor language="yaml" placeholder="YAML config" value="name: Tuffex
version: 1
features:
  - lint
  - format
  - search
"></tx-code-editor>
</div>`,
  },
  'command-palette': {
    id: 'command-palette',
    tag: 'tx-command-palette',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxCommandPaletteElement',
    defineHelper: 'defineTxCommandPalette',
    props: ['modelValue', 'commands', 'placeholder', 'emptyText', 'maxHeight', 'autoFocus', 'closeOnSelect', 'overlayClass', 'panelClass', 'query', 'ariaLabel', 'surface', 'surfaceColor', 'surfaceOpacity', 'open'],
    events: ['update:model-value', 'select', 'open', 'close', 'update:query'],
    slots: ['empty', 'footer'],
    sampleHtml: `<tx-button variant="primary">Open command palette</tx-button>
<tx-command-palette open="false" placeholder="Search commands, plugins, or settings..." empty-text="No matching commands" max-height="280" commands='[
  {"id":"search-files","title":"Search Files","description":"Find local files across Documents, Downloads, and Desktop","keywords":["file","finder","everything"],"icon":"i-carbon-search","shortcut":"⌘ K"},
  {"id":"quick-note","title":"Save Quick Note","description":"Save clipboard text into the snippets library","keywords":["snippet","note","clipboard"],"icon":"i-carbon-notebook","shortcut":"⌘ ⇧ N"},
  {"id":"browser-open","title":"Open In Browser","description":"Open the typed URL in the default browser","keywords":["url","link","browser"],"icon":"i-carbon-launch","shortcut":"⌘ ↵"},
  {"id":"sync-settings","title":"Sync Settings","description":"Open account sync and device management","keywords":["sync","account","device"],"icon":"i-carbon-cloud","shortcut":"⌘ ,"},
  {"id":"locked-admin","title":"Admin Script","description":"Requires administrator permission before running","keywords":["admin","shell","script"],"icon":"i-carbon-locked","shortcut":"⌘ ⇧ S","disabled":true}
]'></tx-command-palette>`,
  },
  'diff-table': {
    id: 'diff-table',
    tag: 'tx-diff-table',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxDiffTableElement',
    defineHelper: 'defineTxDiffTable',
    props: ['columns', 'rows', 'title', 'play', 'stageDelays', 'duration', 'selectable', 'modelValue', 'footer', 'hint', 'summaryFormatter', 'applyLabelFormatter', 'rowToggleLabelFormatter', 'value'],
    events: ['stage-change', 'settled', 'update:model-value', 'toggle', 'apply'],
    slots: ['title', 'hint', 'footer'],
    sampleHtml: `<tx-diff-table play="auto" stage-delays='[800,1000,1000]' selectable footer hint="Click changed rows to toggle" columns='[{"key":"flavor","title":"Flavor","width":"34%"},{"key":"category","title":"Category","width":"30%"},{"key":"supplier","title":"Supplier","width":"36%","strikeOnRemove":true}]' rows='[
  {"key":"rocky-road","change":"removed","data":{"flavor":"Rocky Road","category":"Classic","supplier":"aurora-scoops"}},
  {"key":"bubblegum","change":"removed","data":{"flavor":"Bubblegum","category":"Retro","supplier":"kumo-creamery"}},
  {"key":"mint-chip","data":{"flavor":"Mint Chip","category":"Classic","supplier":"maple-orbit"}},
  {"key":"pistachio","change":"added","data":{"flavor":"Pistachio","category":"Seasonal","supplier":"maple-orbit"}}
]'>
  <span slot="title">Proposed menu cleanup</span>
</tx-diff-table>`,
  },
  'distortion-wave': {
    id: 'distortion-wave',
    tag: 'tx-distortion-wave',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxDistortionWaveElement',
    defineHelper: 'defineTxDistortionWave',
    props: ['revealed', 'type', 'source', 'focus', 'waveStyle', 'palette', 'scale', 'cornerRadius', 'scrub', 'capture', 'live', 'prewarm', 'resolution', 'reducedMotion'],
    events: ['finish'],
    slots: ['default', 'revealed', 'overlay'],
    sampleHtml: `<tx-distortion-wave type="vertical" palette="colorful" corner-radius="24" style="display: block; width: min(360px, 100%); border-radius: 24px; overflow: hidden">
  <div style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>Sending to <strong>Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>From: Everyday ·· 4821 · Arrives: In seconds</p>
    <p>Fee: Free · Note: Studio rent</p>
  </div>
  <div slot="revealed" style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>Sent to <strong>Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>From: Everyday ·· 4821 · Arrived: Just now</p>
    <p>Fee: Free · Note: Studio rent</p>
  </div>
  <div slot="overlay" style="display: flex; align-items: flex-end; height: 100%; padding: 20px; box-sizing: border-box">
    <tx-button variant="primary" block>Confirm</tx-button>
  </div>
</tx-distortion-wave>`,
  },
  'flip-overlay': {
    id: 'flip-overlay',
    tag: 'tx-flip-overlay',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxFlipOverlayElement',
    defineHelper: 'defineTxFlipOverlay',
    props: ['modelValue', 'source', 'sourceRadius', 'duration', 'rotateX', 'rotateY', 'tiltRange', 'perspective', 'speedBoost', 'speedBoostAt', 'easeOut', 'easeIn', 'maskClosable', 'preventAccidentalClose', 'transitionName', 'maskClass', 'cardClass', 'cardStyle', 'globalMask', 'border', 'surface', 'surfaceColor', 'surfaceOpacity', 'header', 'headerTitle', 'headerDesc', 'closable', 'closeAriaLabel', 'scrollable', 'randomTilt', 'expanded', 'animating', 'open'],
    events: ['update:model-value', 'update:expanded', 'update:animating', 'open', 'opened', 'close', 'closed'],
    slots: ['header', 'header-display', 'header-actions', 'header-close', 'default'],
    sampleHtml: `<tx-button variant="primary">Open Overlay</tx-button>
<tx-flip-overlay header-title="Detail View" header-desc="Header supports title, description, and default round close button.">
  <p>The content flips in from the trigger, ideal for previews or detail views.</p>
</tx-flip-overlay>`,
  },
  'floating': {
    id: 'floating',
    tag: 'tx-floating',
    relatedTags: ['tx-floating-element'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxFloatingElement',
    defineHelper: 'defineTxFloating',
    props: ['sensitivity', 'easingFactor', 'disabled'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-floating sensitivity="0.55" easing-factor="0.08" style="display: block; position: relative; max-width: 560px; height: 260px; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 16px">
  <tx-floating-element depth="-0.06" style="position: absolute; right: 32px; bottom: 28px; width: 190px; height: 72px">
    <div style="width: 190px; box-sizing: border-box; padding: 14px; border-radius: 14px; background: var(--tx-fill-color-light)">
      <div style="height: 8px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 72%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 46%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
    </div>
  </tx-floating-element>
  <tx-floating-element depth="0.14" style="position: absolute; top: 44px; right: 44px; width: 150px">
    <span style="display: inline-block; padding: 8px 11px; border: 1px solid var(--tx-border-color-light); border-radius: 999px; white-space: nowrap; color: var(--tx-color-primary); font-size: 12px; font-weight: 700">Pointer-aware</span>
  </tx-floating-element>
  <tx-floating-element depth="0.04" style="position: absolute; top: 78px; left: clamp(24px, 18%, 96px); width: min(78%, 360px)">
    <div style="padding: 20px; border: 1px solid var(--tx-border-color-light); border-radius: 16px; background: var(--tx-bg-color-overlay)">
      <div style="color: var(--tx-color-primary); font-size: 12px; font-weight: 700">Interaction layer</div>
      <strong style="display: block; margin-top: 10px">Elements ease by depth as the pointer moves</strong>
      <div style="margin-top: 8px; color: var(--tx-text-color-secondary); font-size: 13px">Useful for subtle parallax, status cards, and background accents.</div>
    </div>
  </tx-floating-element>
</tx-floating>`,
  },
  'markdown-editor': {
    id: 'markdown-editor',
    tag: 'tx-markdown-editor',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxMarkdownEditorElement',
    defineHelper: 'defineTxMarkdownEditor',
    props: ['modelValue', 'placeholder', 'mode', 'defaultMode', 'disabled', 'readonly', 'sanitize', 'theme', 'toolbar', 'toolbarActions', 'minHeight', 'maxHeight', 'ariaLabel', 'linkPrompt', 'math', 'emoji', 'emojiPacks', 'highlight', 'callouts', 'codeTheme', 'slash', 'bubble', 'ai', 'uploadImage', 'comments', 'commentsOpen', 'user', 'collaboration', 'statusBar', 'labels', 'value'],
    events: ['update:model-value', 'change', 'update:mode', 'mode-change', 'focus', 'blur', 'update:comments', 'update:comments-open', 'comment-create', 'comment-reply', 'comment-resolve', 'comment-delete', 'upload-error', 'ai-error'],
    slots: [],
    sampleHtml: `<tx-markdown-editor min-height="320" max-height="560" placeholder="Write something, or type : for emoji…" labels='{"wysiwyg":"Rich text","source":"Markdown","preview":"Preview","words":"{count} words","characters":"{count} characters"}' value="# Tuff 2.5 release notes :tada:

This release rewrites the CoreBox search pipeline: ==cold start is 38% faster==.

## What's new

- [x] Incremental writes for the file index :rocket:
- [x] Images and rich text on the clipboard
- [ ] HiDPI tray icon on Windows

> [!TIP]
> Press ⌥Space to open CoreBox from anywhere.

| Metric | 2.4 | 2.5 |
| --- | --- | --- |
| Cold start | 820 ms | 510 ms |
| Index 100k files | 46 s | 19 s |
"></tx-markdown-editor>`,
  },
  'morph': {
    id: 'morph',
    tag: 'tx-morph',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxMorphElement',
    defineHelper: 'defineTxMorph',
    props: ['morphKey', 'radius', 'fill', 'inset', 'spring', 'width', 'height', 'tag'],
    events: ['settle'],
    slots: ['default'],
    sampleHtml: `<tx-morph morph-key="idle" radius="12" fill="var(--tx-color-primary)">
  <button type="button" style="height: 38px; padding: 0 18px; border: 0; background: none; color: #fff; font: inherit; font-weight: 500">Connect earbuds</button>
</tx-morph>`,
  },
  'motion': {
    id: 'motion',
    tag: 'tx-motion',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxMotionElement',
    defineHelper: 'defineTxMotion',
    props: ['variant', 'as', 'enabled', 'disabled', 'label', 'duration', 'delay', 'xOffset', 'yOffset', 'initialScale', 'initialBlur', 'maxTilt', 'range', 'strength', 'spring', 'glowColor', 'glowSize', 'cursorSize', 'cursorCount', 'global', 'scrollContainer', 'progressHeight', 'stickyTop', 'items', 'once', 'rootMargin', 'stateKey', 'transition'],
    events: ['complete', 'progress', 'active-change', 'select', 'visible-change'],
    slots: ['default'],
    sampleHtml: `<div class="tuff-fw-stage__row">
  <tx-motion variant="fade-up"><span>fade-up</span></tx-motion>
  <tx-motion variant="slide-left" delay="45"><span>slide-left</span></tx-motion>
  <tx-motion variant="scale-in" delay="90"><span>scale-in</span></tx-motion>
  <tx-motion variant="glow-button">Publish now</tx-motion>
</div>
<tx-motion variant="card-hover" items='[
  {"id":0,"title":"Draft","description":"Gather what you plan to post."},
  {"id":1,"title":"Review","description":"Check the copy and images."},
  {"id":2,"title":"Publish","description":"Publish once it all looks right."}
]'></tx-motion>`,
  },
  'motion-form': {
    id: 'motion-form',
    tag: 'tx-motion-form',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxMotionFormElement',
    defineHelper: 'defineTxMotionForm',
    props: ['variant', 'modelValue', 'label', 'placeholder', 'description', 'size', 'disabled', 'readonly', 'required', 'status', 'error', 'validationKey', 'labels', 'options', 'inputType', 'autocomplete', 'passwordVisible', 'rows', 'maxRows', 'maxLength', 'accept', 'multiple', 'maxFiles', 'min', 'max', 'step', 'formatValue', 'nativeType', 'motion', 'value'],
    events: ['update:model-value', 'update:password-visible', 'change', 'focus', 'blur', 'search', 'validate', 'submit', 'otp-complete', 'files-selected', 'file-remove'],
    slots: ['label', 'prefix', 'suffix', 'submit', 'status'],
    sampleHtml: `<div class="tuff-fw-stage__stack">
  <tx-motion-form variant="floating-label-input" label="Floating label" placeholder="Enter a value…"></tx-motion-form>
  <tx-motion-form variant="password-toggle" label="Password reveal" value="correct-horse-battery" labels='{"showPassword":"Show password","hidePassword":"Hide password","capsLock":"CapsLock is on"}'></tx-motion-form>
  <tx-motion-form variant="radio-scale" label="Radio spring scale" value="vue" options='[{"value":"vue","label":"Vue"},{"value":"react","label":"React"},{"value":"svelte","label":"Svelte"}]'></tx-motion-form>
  <tx-motion-form variant="checkbox-draw" label="Checkbox path draw"></tx-motion-form>
</div>`,
  },
  'motion-transition': {
    id: 'motion-transition',
    tag: 'tx-motion-transition',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxMotionTransitionElement',
    defineHelper: 'defineTxMotionTransition',
    props: ['modelValue', 'variant', 'mode', 'open', 'transition', 'duration', 'speed', 'replayKey', 'disabled', 'title', 'ariaLabel', 'closeLabel', 'closable', 'maskClosable', 'escapeClosable', 'width', 'size'],
    events: ['update:open', 'start', 'completed', 'interrupted', 'close'],
    slots: ['default', 'header', 'footer'],
    sampleHtml: `<tx-motion-transition model-value="0" variant="spatial-door-portal">
  <div style="padding: 16px; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
    <small>Content revision 0</small>
    <h4>Project overview</h4>
    <p>Organize requirements, owners and pending decisions.</p>
  </div>
</tx-motion-transition>`,
  },
  'physics-motion': {
    id: 'physics-motion',
    tag: 'tx-physics-motion',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxPhysicsMotionElement',
    defineHelper: 'defineTxPhysicsMotion',
    props: ['variant', 'trigger', 'loop', 'paused', 'disabled', 'draggable', 'replayKey', 'speed', 'size', 'ariaLabel', 'labels'],
    events: ['play', 'finish', 'covered'],
    slots: ['default'],
    sampleHtml: `<tx-physics-motion variant="anim-card-peel" trigger="auto" aria-label="Card stack peel" labels='{"replay":"Replay animation","content":"TuffEx","north":"N","south":"S"}'></tx-physics-motion>`,
  },
  'resize-box': {
    id: 'resize-box',
    tag: 'tx-resize-box',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxResizeBoxElement',
    defineHelper: 'defineTxResizeBox',
    props: ['as', 'width', 'height', 'duration', 'easing', 'disabled', 'clip'],
    events: ['resize-start', 'resize-end'],
    slots: ['default'],
    sampleHtml: `<tx-resize-box as="section" width="220" height="132" duration="360" easing="cubic-bezier(0.22, 1, 0.36, 1)" style="display: inline-block; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
  <div style="padding: 14px">
    <small>RC.04</small>
    <strong style="display: block; margin: 4px 0 8px">Deployment overview</strong>
    <div>Release candidate <b>1.0.0-beta.4</b></div>
    <div>Checks <b>Ready</b></div>
    <div style="margin-top: 12px">Overflow content beyond the compact target · Queued</div>
  </div>
</tx-resize-box>`,
  },
  'search-panel': {
    id: 'search-panel',
    tag: 'tx-search-panel',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxSearchPanelElement',
    defineHelper: 'defineTxSearchPanel',
    props: ['modelValue', 'items', 'placeholder', 'ariaLabel', 'idleCount', 'emptyThreshold', 'emptyTitle', 'emptyDescription', 'clearLabel', 'listLabel', 'minHeight', 'filter', 'clearable', 'disabled', 'value'],
    events: ['update:model-value', 'query-change', 'select', 'clear'],
    slots: ['empty', 'footer'],
    sampleHtml: `<tx-search-panel placeholder="Search flavors…" empty-title="No results found" empty-description="Adjust your search to try again" items='[
  {"id":"a","label":"Forecast summer demand"},
  {"id":"b","label":"Find waffle cone suppliers","keywords":["vendor"]},
  {"id":"c","label":"Compare seasonal flavors"},
  {"id":"d","label":"Draft flavor launch plan"},
  {"id":"e","label":"Check cold-chain status"},
  {"id":"f","label":"Audit sugar costs"},
  {"id":"g","label":"Retire low sellers","disabled":true}
]'></tx-search-panel>`,
  },
  'stagger': {
    id: 'stagger',
    tag: 'tx-stagger',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxStaggerElement',
    defineHelper: 'defineTxStagger',
    props: ['tag', 'appear', 'name', 'duration', 'delayStep', 'delayBase', 'easing'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-stagger tag="div" delay-step="30" duration="180">
  <div>First</div>
  <div>Second</div>
  <div>Third</div>
</tx-stagger>`,
  },
  'terminal': {
    id: 'terminal',
    tag: 'tx-terminal',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxTerminalElement',
    defineHelper: 'defineTxTerminal',
    props: ['readOnly', 'autoFocus', 'autoScroll', 'lines', 'cols', 'rows', 'fontSize', 'fontFamily', 'theme', 'screenReaderMode', 'labels'],
    events: ['data', 'resize', 'ready'],
    slots: [],
    sampleHtml: `<tx-terminal read-only labels='{"ariaLabel":"Read-only log demo"}' lines='["\\u001b[32m[info]\\u001b[0m TuffEx · 中文日志 ✓","\\u001b[36m[001]\\u001b[0m Appended record","\\u001b[36m[002]\\u001b[0m Appended record","\\u001b[34m[history]\\u001b[0m Historical records"]' style="display: block; height: 224px"></tx-terminal>`,
  },
  'transition': {
    id: 'transition',
    tag: 'tx-transition',
    relatedTags: ['tx-transition-fade', 'tx-transition-push', 'tx-transition-rebound', 'tx-transition-slide-fade', 'tx-transition-smooth-size'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxTransitionElement',
    defineHelper: 'defineTxTransition',
    props: ['preset', 'group', 'tag', 'appear', 'mode', 'duration', 'easing', 'show'],
    events: [],
    slots: ['default'],
    sampleHtml: `<tx-transition preset="slide-fade" duration="220" mode="out-in">
  <div style="padding: 10px 12px">
    <div style="font-weight: 600; margin-bottom: 8px">Panel A</div>
    <div style="height: 90px; border-radius: 12px; background: color-mix(in srgb, var(--tx-color-primary, #409eff) 12%, transparent)"></div>
  </div>
</tx-transition>
<div class="tuff-fw-stage__row">
  <tx-transition-fade><span>Fade A</span></tx-transition-fade>
  <tx-transition-slide-fade><span>SlideFade A</span></tx-transition-slide-fade>
  <tx-transition-rebound><span>Rebound A</span></tx-transition-rebound>
</div>`,
  },
  'virtual-list': {
    id: 'virtual-list',
    tag: 'tx-virtual-list',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxVirtualListElement',
    defineHelper: 'defineTxVirtualList',
    props: ['items', 'itemHeight', 'height', 'overscan', 'itemKey', 'renderItem'],
    events: ['scroll'],
    slots: [],
    sampleHtml: `<tx-virtual-list item-height="36" height="240px" items='[
  "Item 1","Item 2","Item 3","Item 4","Item 5","Item 6","Item 7","Item 8","Item 9","Item 10",
  "Item 11","Item 12","Item 13","Item 14","Item 15","Item 16","Item 17","Item 18","Item 19","Item 20",
  "Item 21","Item 22","Item 23","Item 24","Item 25","Item 26","Item 27","Item 28","Item 29","Item 30",
  "Item 31","Item 32","Item 33","Item 34","Item 35","Item 36","Item 37","Item 38","Item 39","Item 40",
  "Item 41","Item 42","Item 43","Item 44","Item 45","Item 46","Item 47","Item 48","Item 49","Item 50"
]'></tx-virtual-list>`,
  },
}

export const WC_PRO_ELEMENT_TAGS: readonly TuffexProElementTagName[] = [
  // allocation-bar
  'tx-allocation-bar',
  // base-surface
  'tx-base-surface',
  // border-beam
  'tx-border-beam',
  // corner-overlay
  'tx-corner-overlay',
  // edge-fade-mask
  'tx-edge-fade-mask',
  // flow-light
  'tx-flow-light',
  // glow-text
  'tx-glow-text',
  // gradient-border
  'tx-gradient-border',
  // gradual-blur
  'tx-gradual-blur',
  // keyframe-stroke-text
  'tx-keyframe-stroke-text',
  // metric-card
  'tx-metric-card',
  // motion-loader
  'tx-motion-loader',
  // motion-metric
  'tx-motion-metric',
  // motion-text
  'tx-motion-text',
  // neon-text
  'tx-neon-text',
  // outline-border
  'tx-outline-border',
  // prism-glow
  'tx-prism-glow',
  // signal-meter
  'tx-signal-meter',
  // spark-chart
  'tx-spark-chart',
  'tx-chart-scrubber',
  // tuff-logo-stroke
  'tx-tuff-logo-stroke',
  // version-capsule
  'tx-version-capsule',
  'tx-version-download-panel',
  'tx-version-history-panel',
  // device-mockup
  'tx-device-mockup',
  // motion-button
  'tx-motion-button',
  // motion-control
  'tx-motion-control',
  // motion-dock
  'tx-motion-dock',
  // card-spread
  'tx-card-spread',
  // carousel-3d
  'tx-carousel-3d',
  // crystalized-ball
  'tx-crystalized-ball',
  // data-mosaic
  'tx-data-mosaic',
  // deployment-deck
  'tx-deployment-deck',
  // flip-book
  'tx-flip-book',
  // fold-page
  'tx-fold-page',
  'tx-fold-corner',
  // fusion
  'tx-fusion',
  // fusion-surface
  'tx-fusion-surface',
  // glass-surface
  'tx-glass-surface',
  // gradient-ascii
  'tx-gradient-ascii',
  // icon-morph
  'tx-icon-morph',
  // image-generation
  'tx-image-generation',
  // liquid
  'tx-liquid',
  'tx-liquid-item',
  // metal-fx
  'tx-metal-fx',
  'tx-metal-badge',
  'tx-metal-text',
  // micro-slats
  'tx-micro-slats',
  // paper-crumple
  'tx-paper-crumple',
  // pixel-field
  'tx-pixel-field',
  // text-morph
  'tx-text-morph',
  // text-transformer
  'tx-text-transformer',
  // touch-surface
  'tx-touch-surface',
  // voice-beam
  'tx-voice-beam',
  // voice-ring
  'tx-voice-ring',
  // auto-sizer
  'tx-auto-sizer',
  // base-anchor
  'tx-base-anchor',
  // charts
  'tx-line-chart',
  'tx-echart',
  'tx-bar-chart',
  'tx-pie-chart',
  'tx-funnel-chart',
  'tx-radar-chart',
  'tx-gauge-chart',
  'tx-heatmap-chart',
  'tx-treemap-chart',
  'tx-scatter-chart',
  'tx-sankey-chart',
  'tx-timeseries-chart',
  'tx-learning-curve',
  'tx-mono-chart',
  'tx-dither-chart',
  'tx-bubble-map',
  'tx-choropleth-map',
  // code-editor
  'tx-code-editor',
  'tx-code-editor-toolbar',
  // command-palette
  'tx-command-palette',
  // diff-table
  'tx-diff-table',
  // distortion-wave
  'tx-distortion-wave',
  // flip-overlay
  'tx-flip-overlay',
  // floating
  'tx-floating',
  'tx-floating-element',
  // markdown-editor
  'tx-markdown-editor',
  // morph
  'tx-morph',
  // motion
  'tx-motion',
  // motion-form
  'tx-motion-form',
  // motion-transition
  'tx-motion-transition',
  // physics-motion
  'tx-physics-motion',
  // resize-box
  'tx-resize-box',
  // search-panel
  'tx-search-panel',
  // stagger
  'tx-stagger',
  // terminal
  'tx-terminal',
  // transition
  'tx-transition',
  'tx-transition-fade',
  'tx-transition-push',
  'tx-transition-rebound',
  'tx-transition-slide-fade',
  'tx-transition-smooth-size',
  // virtual-list
  'tx-virtual-list',
] as const
