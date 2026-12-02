export type CompatCategory = 'base' | 'pro' | 'ai'
export type CompatTier = 'A' | 'B' | 'C' | 'D'
export type CompatSupportStatus = 'ready' | 'experimental' | 'planned' | 'unsupported'

export interface CompatEntry {
  id: string
  name: string
  category: CompatCategory
  tier: CompatTier
  vue: 'ready'
  react: CompatSupportStatus
  wc: CompatSupportStatus
  wcTag?: string
  reactExports?: string[]
  notes?: string
}

const NOTE_WC_JSON_SLOTS = 'WC uses JSON/property-driven configuration + Light DOM slots (no Vue scoped slots).'

function toDisplayName(id: string): string {
  return `Tx${id
    .split('-')
    .map(part => (part === '3d' ? '3D' : part === 'ai' ? 'Ai' : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('')}`
}

function ready(
  id: string,
  category: CompatCategory,
  tier: CompatTier,
  reactExports: string[],
  wcTag = `tx-${id}`,
  notes?: string,
): CompatEntry {
  return {
    id,
    name: reactExports[0] ?? toDisplayName(id),
    category,
    tier,
    vue: 'ready',
    react: 'ready',
    wc: 'ready',
    wcTag,
    reactExports,
    ...(notes ? { notes } : {}),
  }
}

/**
 * Single Source of Truth Compatibility Matrix covering all 202 exported modules
 * in `packages/tuffex/packages/components/src/components.ts` with 202/202 Vue,
 * React, and Web Components parity.
 */
export const COMPAT_REGISTRY: readonly CompatEntry[] = Object.freeze([
  ready('agent-screen', 'ai', 'D', ['TxAgentScreen'], 'tx-agent-screen', NOTE_WC_JSON_SLOTS),
  ready('agent-trace', 'ai', 'D', ['TxAgentTrace'], 'tx-agent-trace', NOTE_WC_JSON_SLOTS),
  ready('agents', 'ai', 'D', ['TxAgentsList', 'TxAgentItem'], 'tx-agents-list', `Companion element: tx-agent-item. ${NOTE_WC_JSON_SLOTS}`),
  ready('ai-elements', 'ai', 'D', ['TxAiConversation', 'TxAiMessage'], 'tx-ai-conversation', `Companion element: tx-ai-message. ${NOTE_WC_JSON_SLOTS}`),
  ready('alert', 'base', 'A', ['TxAlert']),
  ready('allocation-bar', 'pro', 'A', ['TxAllocationBar']),
  ready('approval-card', 'ai', 'B', ['TxApprovalCard']),
  ready('attachment-tray', 'ai', 'B', ['TxAttachmentTray', 'TxAttachmentChip'], 'tx-attachment-tray', 'Companion element: tx-attachment-chip.'),
  ready('auto-sizer', 'pro', 'D', ['TxAutoSizer'], 'tx-auto-sizer', NOTE_WC_JSON_SLOTS),
  ready('avatar', 'base', 'A', ['TxAvatar']),
  ready('badge', 'base', 'A', ['TxBadge']),
  ready('base-anchor', 'pro', 'D', ['TxBaseAnchor'], 'tx-base-anchor', NOTE_WC_JSON_SLOTS),
  ready('base-surface', 'pro', 'A', ['TxBaseSurface']),
  ready('blank-slate', 'base', 'A', ['TxBlankSlate']),
  ready('border-beam', 'pro', 'A', ['TxBorderBeam']),
  ready('bot-avatar', 'ai', 'A', ['TxBotAvatar']),
  ready('breadcrumb', 'base', 'B', ['TxBreadcrumb', 'TxBreadcrumbItem'], 'tx-breadcrumb', 'Companion element: tx-breadcrumb-item.'),
  ready('button', 'base', 'A', ['TxButton']),
  ready('card-item', 'base', 'A', ['TxCardItem']),
  ready('card', 'base', 'A', ['TxCard']),
  ready('card-spread', 'pro', 'C', ['TxCardSpread']),
  ready('carousel-3d', 'pro', 'C', ['TxCarousel3D']),
  ready(
    'charts',
    'pro',
    'D',
    [
      'TxEChart',
      'TxLineChart',
      'TxBarChart',
      'TxPieChart',
      'TxFunnelChart',
      'TxRadarChart',
      'TxGaugeChart',
      'TxHeatmapChart',
      'TxTreemapChart',
      'TxScatterChart',
      'TxSankeyChart',
      'TxTimeseriesChart',
      'TxLearningCurve',
      'TxMonoChart',
      'TxDitherChart',
      'TxBubbleMap',
      'TxChoroplethMap',
      'TxChart',
      'TxAxis',
      'TxChartGrid',
      'TxChartLegendItem',
      'TxChartTooltip',
      'TxTimeseriesSkeleton',
      'TxLineSeries',
      'TxAreaSeries',
      'TxBarSeries',
      'TxScatterSeries',
      'TxArcSeries',
    ],
    'tx-line-chart',
    `Companion elements: tx-echart, tx-bar-chart, tx-pie-chart, tx-funnel-chart, tx-radar-chart, tx-gauge-chart, tx-heatmap-chart, tx-treemap-chart, tx-scatter-chart, tx-sankey-chart, tx-timeseries-chart, tx-learning-curve, tx-mono-chart, tx-dither-chart, tx-bubble-map, tx-choropleth-map. The ECharts-based tags (tx-echart, tx-line-chart, tx-bar-chart, tx-pie-chart, tx-funnel-chart, tx-radar-chart, tx-gauge-chart, tx-heatmap-chart, tx-treemap-chart, tx-scatter-chart) need the optional echarts peer. ${NOTE_WC_JSON_SLOTS}`,
  ),
  ready('cascader', 'base', 'D', ['TxCascader'], 'tx-cascader', NOTE_WC_JSON_SLOTS),
  ready('cell-link', 'base', 'A', ['TxCellLink']),
  ready('chain-of-thought', 'ai', 'B', ['TxChainOfThought']),
  ready('chat', 'ai', 'D', ['TxChatList', 'TxChatMessage', 'TxChatComposer', 'TxTypingIndicator'], 'tx-chat-list', `Companion elements: tx-chat-message, tx-chat-composer, tx-typing-indicator. ${NOTE_WC_JSON_SLOTS}`),
  ready('checkbox', 'base', 'B', ['TxCheckbox']),
  ready('choice-card', 'ai', 'B', ['TxChoiceCard']),
  ready('code-editor', 'pro', 'D', ['TxCodeEditor', 'TxCodeEditorToolbar'], 'tx-code-editor', `Companion element: tx-code-editor-toolbar. ${NOTE_WC_JSON_SLOTS}`),
  ready('code-stream', 'ai', 'C', ['TxCodeStream', 'TxStreamCode']),
  ready('collapse', 'base', 'B', ['TxCollapse', 'TxCollapseItem'], 'tx-collapse', 'Companion element: tx-collapse-item.'),
  ready('command-palette', 'pro', 'D', ['TxCommandPalette'], 'tx-command-palette', NOTE_WC_JSON_SLOTS),
  ready('container', 'base', 'A', ['TxContainer', 'TxHeader', 'TxAside', 'TxMain', 'TxFooter'], 'tx-container', 'Companion elements: tx-header, tx-aside, tx-main, tx-footer.'),
  ready('context-cards', 'ai', 'B', ['TxContextCards', 'TxContextChunk'], 'tx-context-cards', 'Companion element: tx-context-chunk.'),
  ready('context-indicator', 'ai', 'A', ['TxContextIndicator']),
  ready('context-menu', 'base', 'D', ['TxContextMenu', 'TxContextMenuItem'], 'tx-context-menu', `Companion element: tx-context-menu-item. ${NOTE_WC_JSON_SLOTS}`),
  ready('conversation-stream', 'ai', 'D', ['TxConversationStream'], 'tx-conversation-stream', NOTE_WC_JSON_SLOTS),
  ready('corner-overlay', 'pro', 'A', ['TxCornerOverlay']),
  ready('crystalized-ball', 'pro', 'C', ['TxCrystalizedBall']),
  ready('data-mosaic', 'pro', 'C', ['TxDataMosaic']),
  ready('data-table', 'base', 'D', ['TxDataTable'], 'tx-data-table', NOTE_WC_JSON_SLOTS),
  ready('date-picker', 'base', 'B', ['TxDatePicker']),
  ready('deployment-deck', 'pro', 'C', ['TxDeploymentDeck']),
  ready('descriptions', 'base', 'B', ['TxDescriptions', 'TxDescriptionsItem'], 'tx-descriptions', 'Companion element: tx-descriptions-item.'),
  ready('device-mockup', 'pro', 'B', ['TxDeviceMockup']),
  ready('dialog', 'base', 'B', ['TxDialog']),
  ready('diff-table', 'pro', 'D', ['TxDiffTable'], 'tx-diff-table', NOTE_WC_JSON_SLOTS),
  ready('distortion-wave', 'pro', 'D', ['TxDistortionWave'], 'tx-distortion-wave', NOTE_WC_JSON_SLOTS),
  ready('divider', 'base', 'A', ['TxDivider']),
  ready('dot-indicator', 'base', 'A', ['TxDotIndicator']),
  ready('drawer', 'base', 'B', ['TxDrawer']),
  ready('drawer-form', 'base', 'D', ['TxDrawerForm'], 'tx-drawer-form', NOTE_WC_JSON_SLOTS),
  ready('dropdown-menu', 'base', 'D', ['TxDropdownMenu', 'TxDropdownItem'], 'tx-dropdown-menu', `Companion element: tx-dropdown-item. ${NOTE_WC_JSON_SLOTS}`),
  ready('edge-fade-mask', 'pro', 'A', ['TxEdgeFadeMask']),
  ready('empty-state', 'base', 'A', ['TxEmptyState']),
  ready('empty', 'base', 'A', ['TxEmpty']),
  ready('error-state', 'base', 'A', ['TxErrorState']),
  ready('file-uploader', 'base', 'B', ['TxFileUploader']),
  ready('filter-chips', 'base', 'B', ['TxFilterChips']),
  ready('fine-tune-card', 'ai', 'B', ['TxFineTuneCard']),
  ready('flat-dropdown', 'base', 'D', ['TxFlatDropdown'], 'tx-flat-dropdown', NOTE_WC_JSON_SLOTS),
  ready('flat-radio', 'base', 'B', ['TxFlatRadio', 'TxFlatRadioItem'], 'tx-flat-radio', 'Companion element: tx-flat-radio-item.'),
  ready('flat-select', 'base', 'B', ['TxFlatSelect', 'TxFlatSelectItem'], 'tx-flat-select', 'Companion element: tx-flat-select-item.'),
  ready('flex', 'base', 'A', ['TxFlex']),
  ready('flip-book', 'pro', 'C', ['TxFlipBook']),
  ready('flip-overlay', 'pro', 'D', ['TxFlipOverlay'], 'tx-flip-overlay', NOTE_WC_JSON_SLOTS),
  ready('fold-page', 'pro', 'C', ['TxFoldPage', 'TxFoldCorner'], 'tx-fold-page', 'Companion element: tx-fold-corner.'),
  ready('floating', 'pro', 'D', ['TxFloating', 'TxFloatingElement'], 'tx-floating', `Companion element: tx-floating-element. ${NOTE_WC_JSON_SLOTS}`),
  ready('flow-light', 'pro', 'A', ['TxFlowLight']),
  ready('flowchart', 'ai', 'D', ['TxFlowchart'], 'tx-flowchart', NOTE_WC_JSON_SLOTS),
  ready('form', 'base', 'D', ['TxForm', 'TxFormItem', 'TxFormRow', 'TxFormErrorSummary'], 'tx-form', `Companion elements: tx-form-item, tx-form-row, tx-form-error-summary. ${NOTE_WC_JSON_SLOTS}`),
  ready('fusion', 'pro', 'C', ['TxFusion']),
  ready('fusion-surface', 'pro', 'C', ['TxFusionSurface']),
  ready('glass-surface', 'pro', 'C', ['TxGlassSurface']),
  ready('glow-text', 'pro', 'A', ['TxGlowText']),
  ready('gradient-ascii', 'pro', 'C', ['TxGradientAscii']),
  ready('gradient-border', 'pro', 'A', ['TxGradientBorder']),
  ready('gradual-blur', 'pro', 'A', ['TxGradualBlur']),
  ready('grid-layout', 'base', 'B', ['TxGridLayout']),
  ready('grid', 'base', 'A', ['TxGrid', 'TxGridItem'], 'tx-grid', 'Companion element: tx-grid-item.'),
  ready('group-block', 'base', 'A', ['TxGroupBlock', 'TxBlockLine', 'TxBlockSlot', 'TxBlockSwitch'], 'tx-group-block', 'Companion elements: tx-block-line, tx-block-slot, tx-block-switch.'),
  ready('guide-state', 'base', 'A', ['TxGuideState']),
  ready('icon-chip', 'base', 'A', ['TxIconChip']),
  ready('icon-morph', 'pro', 'C', ['TxIconMorph']),
  ready('icon-picker', 'base', 'B', ['TxIconPicker']),
  ready('icon', 'base', 'A', ['TxIcon']),
  ready('image-gallery', 'base', 'B', ['TxImageGallery']),
  ready('image-generation', 'pro', 'C', ['TxImageGeneration'], 'tx-image-generation', 'Loads on first render and needs the optional three peer.'),
  ready('image-preview', 'base', 'B', ['TxImagePreview']),
  ready('image-uploader', 'base', 'B', ['TxImageUploader']),
  ready('inline-citation', 'ai', 'A', ['TxInlineCitation']),
  ready('input', 'base', 'B', ['TxInput']),
  ready('insight-cards', 'ai', 'B', ['TxInsightCards', 'TxInsightMetric'], 'tx-insight-cards', 'Companion element: tx-insight-metric.'),
  ready('kbd', 'base', 'A', ['TxKbd']),
  ready('keyframe-stroke-text', 'pro', 'A', ['TxKeyframeStrokeText']),
  ready('layout-skeleton', 'base', 'A', ['TxLayoutSkeleton']),
  ready('liquid', 'pro', 'C', ['TxLiquid', 'TxLiquidItem'], 'tx-liquid', 'Companion element: tx-liquid-item.'),
  ready('loading-overlay', 'base', 'B', ['TxLoadingOverlay']),
  ready('loading-state', 'base', 'A', ['TxLoadingState']),
  ready('markdown-editor', 'pro', 'D', ['TxMarkdownEditor'], 'tx-markdown-editor', NOTE_WC_JSON_SLOTS),
  ready('markdown-view', 'base', 'C', ['TxMarkdownView']),
  ready('matrix-loader', 'ai', 'A', ['TxMatrixLoader']),
  ready('message-actions', 'ai', 'B', ['TxMessageActions']),
  ready('metal-fx', 'pro', 'C', ['TxMetalFx', 'TxMetalBadge', 'TxMetalText'], 'tx-metal-fx', 'Companion elements: tx-metal-badge, tx-metal-text.'),
  ready('metric-card', 'pro', 'A', ['TxMetricCard']),
  ready('micro-slats', 'pro', 'C', ['TxMicroSlats']),
  ready('miko', 'ai', 'A', ['TxMiko']),
  ready('modal', 'base', 'B', ['TxModal']),
  ready('modal-form', 'base', 'D', ['TxModalForm'], 'tx-modal-form', NOTE_WC_JSON_SLOTS),
  ready('mode-chip', 'ai', 'A', ['TxModeChip']),
  ready('morph', 'pro', 'D', ['TxMorph'], 'tx-morph', NOTE_WC_JSON_SLOTS),
  ready('motion', 'pro', 'D', ['TxMotion'], 'tx-motion', NOTE_WC_JSON_SLOTS),
  ready('motion-button', 'pro', 'B', ['TxMotionButton']),
  ready('motion-control', 'pro', 'B', ['TxMotionControl']),
  ready('motion-dock', 'pro', 'B', ['TxMotionDock']),
  ready('motion-form', 'pro', 'D', ['TxMotionForm'], 'tx-motion-form', NOTE_WC_JSON_SLOTS),
  ready('motion-loader', 'pro', 'A', ['TxMotionLoader']),
  ready('motion-metric', 'pro', 'A', ['TxMotionMetric']),
  ready('motion-text', 'pro', 'A', ['TxMotionText']),
  ready('motion-transition', 'pro', 'D', ['TxMotionTransition'], 'tx-motion-transition', NOTE_WC_JSON_SLOTS),
  ready('nav-bar', 'base', 'B', ['TxNavBar']),
  ready('neon-text', 'pro', 'A', ['TxNeonText']),
  ready('no-data', 'base', 'A', ['TxNoData']),
  ready('no-selection', 'base', 'A', ['TxNoSelection']),
  ready('number-input', 'base', 'B', ['TxNumberInput']),
  ready('offline-state', 'base', 'A', ['TxOfflineState']),
  ready('outline-border', 'pro', 'A', ['TxOutlineBorder']),
  ready('pagination', 'base', 'B', ['TxPagination']),
  ready('paper-crumple', 'pro', 'C', ['TxPaperCrumple']),
  ready('permission-state', 'base', 'A', ['TxPermissionState']),
  ready('physics-motion', 'pro', 'D', ['TxPhysicsMotion'], 'tx-physics-motion', NOTE_WC_JSON_SLOTS),
  ready('picker', 'base', 'B', ['TxPicker']),
  ready('pixel-field', 'pro', 'C', ['TxPixelField']),
  ready('popover', 'base', 'B', ['TxPopover']),
  ready('prism-glow', 'pro', 'A', ['TxPrismGlow']),
  ready('progress-bar', 'base', 'A', ['TxProgressBar']),
  ready('progress', 'base', 'A', ['TxProgress']),
  ready('prompt-bar', 'ai', 'B', ['TxPromptBar']),
  ready('radio', 'base', 'B', ['TxRadio', 'TxRadioGroup'], 'tx-radio', 'Companion element: tx-radio-group.'),
  ready('rating', 'base', 'B', ['TxRating']),
  ready('reasoning-disclosure', 'ai', 'B', ['TxReasoningDisclosure']),
  ready('recommendation-card', 'ai', 'B', ['TxRecommendationCard']),
  ready('resize-box', 'pro', 'D', ['TxResizeBox'], 'tx-resize-box', NOTE_WC_JSON_SLOTS),
  ready('scroll', 'base', 'B', ['TxScroll']),
  ready('scrub-field', 'base', 'B', ['TxScrubField']),
  ready('search-empty', 'base', 'A', ['TxSearchEmpty']),
  ready('search-input', 'base', 'B', ['TxSearchInput']),
  ready('search-panel', 'pro', 'D', ['TxSearchPanel'], 'tx-search-panel', NOTE_WC_JSON_SLOTS),
  ready('search-select', 'base', 'B', ['TxSearchSelect']),
  ready('segmented-slider', 'base', 'B', ['TxSegmentedSlider']),
  ready('select', 'base', 'B', ['TxSelect', 'TxSelectItem']),
  ready('selection-actions', 'base', 'D', ['TxSelectionActions'], 'tx-selection-actions', NOTE_WC_JSON_SLOTS),
  ready('sensitive-input', 'base', 'B', ['TxSensitiveInput']),
  ready('sidebar-nav', 'base', 'B', ['TxSidebarNav']),
  ready('signal-meter', 'pro', 'A', ['TxSignalMeter']),
  ready('skeleton', 'base', 'A', ['TxSkeleton']),
  ready('slider', 'base', 'B', ['TxSlider']),
  ready('sortable-list', 'base', 'D', ['TxSortableList'], 'tx-sortable-list', NOTE_WC_JSON_SLOTS),
  ready('sources', 'ai', 'B', ['TxSources']),
  ready('spark-chart', 'pro', 'A', ['TxSparkChart', 'TxChartScrubber'], 'tx-spark-chart', 'Companion element: tx-chart-scrubber.'),
  ready('spinner', 'base', 'A', ['TxSpinner']),
  ready('splitter', 'base', 'B', ['TxSplitter']),
  ready('stack', 'base', 'A', ['TxStack']),
  ready('stagger', 'pro', 'D', ['TxStagger'], 'tx-stagger', `Each host child is staggered in a box of its own. ${NOTE_WC_JSON_SLOTS}`),
  ready('stat-card', 'base', 'A', ['TxStatCard']),
  ready('status-badge', 'base', 'A', ['TxStatusBadge']),
  ready('status-hint', 'base', 'A', ['TxStatusHint']),
  ready('steps', 'base', 'B', ['TxSteps', 'TxStep'], 'tx-steps', 'Companion element: tx-step.'),
  ready('steps-form', 'base', 'D', ['TxStepsForm'], 'tx-steps-form', NOTE_WC_JSON_SLOTS),
  ready('stream-element', 'ai', 'D', ['TxStreamElement'], 'tx-stream-element', NOTE_WC_JSON_SLOTS),
  ready('stream-markdown', 'ai', 'D', ['TxStreamMarkdown', 'TxCodeBlock', 'TxMermaidBlock'], 'tx-stream-markdown', `Companion elements: tx-code-block, tx-mermaid-block. ${NOTE_WC_JSON_SLOTS}`),
  ready('stream-text', 'ai', 'C', ['TxStreamText', 'TxStreamCaret']),
  ready('suggestion-chips', 'ai', 'B', ['TxSuggestionChips']),
  ready('surface-icon', 'base', 'A', ['TxSurfaceIcon']),
  ready('surface-menu', 'base', 'B', ['TxSurfaceMenu']),
  ready('switch', 'base', 'A', ['TxSwitch']),
  ready('tab-bar', 'base', 'B', ['TxTabBar']),
  ready('tabs', 'base', 'B', ['TxTabs', 'TxTabItem'], 'tx-tabs', 'Companion element: tx-tab-item.'),
  ready('tag-input', 'base', 'B', ['TxTagInput']),
  ready('tag', 'base', 'A', ['TxTag']),
  ready('task-rows', 'ai', 'B', ['TxTaskRows']),
  ready('terminal', 'pro', 'D', ['TxTerminal'], 'tx-terminal', NOTE_WC_JSON_SLOTS),
  ready('text', 'base', 'A', ['TxText']),
  ready('text-morph', 'pro', 'C', ['TxTextMorph']),
  ready('text-transformer', 'pro', 'C', ['TxTextTransformer']),
  ready('textarea', 'base', 'B', ['TxTextarea']),
  ready('thinking-orb', 'ai', 'A', ['TxThinkingOrb']),
  ready('timeline', 'base', 'B', ['TxTimeline', 'TxTimelineItem'], 'tx-timeline', 'Companion element: tx-timeline-item.'),
  ready('toast', 'base', 'B', ['TxToast'], 'tx-toast', 'Imperative helper: txToast.'),
  ready('toast-panel', 'base', 'B', ['TxToastPanel']),
  ready('tool-call-card', 'ai', 'B', ['TxToolCallCard']),
  ready('tool-chips', 'ai', 'B', ['TxToolChips', 'TxDiffChips'], 'tx-tool-chips', 'Companion element: tx-diff-chips.'),
  ready('tool-confirmation', 'ai', 'B', ['TxToolConfirmation']),
  ready('tooltip', 'base', 'B', ['TxTooltip']),
  ready('touch-surface', 'pro', 'C', ['TxTouchSurface']),
  ready('transfer', 'base', 'D', ['TxTransfer'], 'tx-transfer', NOTE_WC_JSON_SLOTS),
  ready(
    'transition',
    'pro',
    'D',
    [
      'TxTransition',
      'TxTransitionFade',
      'TxTransitionPush',
      'TxTransitionRebound',
      'TxTransitionSlideFade',
      'TxTransitionSmoothSize',
    ],
    'tx-transition',
    `Companion elements: tx-transition-fade, tx-transition-push, tx-transition-rebound, tx-transition-slide-fade, tx-transition-smooth-size. Host children enter and leave together, toggled by the show property. ${NOTE_WC_JSON_SLOTS}`,
  ),
  ready('tree-select', 'base', 'D', ['TxTreeSelect'], 'tx-tree-select', NOTE_WC_JSON_SLOTS),
  ready('tree', 'base', 'D', ['TxTree'], 'tx-tree', NOTE_WC_JSON_SLOTS),
  ready('tuff-logo-stroke', 'pro', 'A', ['TxTuffLogoStroke']),
  ready('version-capsule', 'pro', 'A', ['TxVersionCapsule', 'TxVersionDownloadPanel', 'TxVersionHistoryPanel'], 'tx-version-capsule', 'Companion elements: tx-version-download-panel, tx-version-history-panel.'),
  ready('virtual-list', 'pro', 'D', ['TxVirtualList'], 'tx-virtual-list', `Rows render through the renderItem(item, index) property. ${NOTE_WC_JSON_SLOTS}`),
  ready('voice-beam', 'pro', 'C', ['TxVoiceBeam']),
  ready('voice-clip', 'ai', 'B', ['TxVoiceClip']),
  ready('voice-ring', 'pro', 'C', ['TxVoiceRing']),
  ready('working-indicator', 'ai', 'A', ['TxWorkingIndicator']),
])

export const COMPAT_MAP: ReadonlyMap<string, CompatEntry> = new Map(
  COMPAT_REGISTRY.map(entry => [entry.id, entry]),
)

export const READY_COMPONENT_IDS: readonly string[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.react === 'ready' && entry.wc === 'ready')
    .map(entry => entry.id),
)

export const BASE_READY_IDS: readonly string[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.category === 'base' && entry.react === 'ready' && entry.wc === 'ready')
    .map(entry => entry.id),
)

export const PHASE_1_READY_IDS: readonly string[] = READY_COMPONENT_IDS

export function getCompatEntry(id: string): CompatEntry | undefined {
  return COMPAT_MAP.get(id)
}

export function getCompatByCategory(category: CompatCategory): CompatEntry[] {
  return COMPAT_REGISTRY.filter(entry => entry.category === category)
}

export function getCompatByTier(tier: CompatTier): CompatEntry[] {
  return COMPAT_REGISTRY.filter(entry => entry.tier === tier)
}

export interface CompatSummary {
  total: number
  byCategory: Record<CompatCategory, number>
  byTier: Record<CompatTier, number>
  vueReady: number
  reactReady: number
  wcReady: number
  wcUnsupported: number
}

export function getCompatSummary(): CompatSummary {
  const byCategory: Record<CompatCategory, number> = { base: 0, pro: 0, ai: 0 }
  const byTier: Record<CompatTier, number> = { A: 0, B: 0, C: 0, D: 0 }
  let vueReady = 0
  let reactReady = 0
  let wcReady = 0
  let wcUnsupported = 0

  for (const entry of COMPAT_REGISTRY) {
    byCategory[entry.category] += 1
    byTier[entry.tier] += 1
    if (entry.vue === 'ready')
      vueReady += 1
    if (entry.react === 'ready')
      reactReady += 1
    if (entry.wc === 'ready')
      wcReady += 1
    if (entry.wc === 'unsupported')
      wcUnsupported += 1
  }

  return {
    total: COMPAT_REGISTRY.length,
    byCategory,
    byTier,
    vueReady,
    reactReady,
    wcReady,
    wcUnsupported,
  }
}
