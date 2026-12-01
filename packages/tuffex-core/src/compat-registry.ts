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

const REASON_SCOPED_SLOTS = 'Relies on Vue scoped slots and provide/inject composition; use Vue or native React adapter.'
const REASON_RUNTIME_EDITOR = 'Heavy imperative editor/terminal/chart runtime; better served by native Vue or React bindings.'
const REASON_AI_COMPOSITE = 'Multi-slot AI orchestration surface with deep provide/inject state; use Vue or React adapter.'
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

function planned(
  id: string,
  category: CompatCategory,
  tier: 'A' | 'B' | 'C',
  notes?: string,
): CompatEntry {
  return {
    id,
    name: toDisplayName(id),
    category,
    tier,
    vue: 'ready',
    react: 'planned',
    wc: 'planned',
    wcTag: `tx-${id}`,
    ...(notes ? { notes } : {}),
  }
}

/** Shipped as a Web Component; the native React port is still to come. */
function wcReady(
  id: string,
  category: CompatCategory,
  tier: CompatTier,
  wcTag = `tx-${id}`,
  notes?: string,
): CompatEntry {
  return {
    id,
    name: toDisplayName(id),
    category,
    tier,
    vue: 'ready',
    react: 'planned',
    wc: 'ready',
    wcTag,
    ...(notes ? { notes } : {}),
  }
}

function tierD(
  id: string,
  category: CompatCategory,
  notes: string = REASON_SCOPED_SLOTS,
): CompatEntry {
  return {
    id,
    name: toDisplayName(id),
    category,
    tier: 'D',
    vue: 'ready',
    react: 'planned',
    wc: 'unsupported',
    notes,
  }
}

/**
 * Single Source of Truth Compatibility Matrix covering all 200 exported modules
 * in `packages/tuffex/packages/components/src/components.ts`.
 */
export const COMPAT_REGISTRY: readonly CompatEntry[] = Object.freeze([
  tierD('agent-screen', 'ai', REASON_AI_COMPOSITE),
  tierD('agent-trace', 'ai', REASON_AI_COMPOSITE),
  tierD('agents', 'ai', REASON_AI_COMPOSITE),
  tierD('ai-elements', 'ai', REASON_AI_COMPOSITE),
  ready('alert', 'base', 'A', ['TxAlert']),
  wcReady('allocation-bar', 'pro', 'A'),
  planned('approval-card', 'ai', 'B'),
  planned('attachment-tray', 'ai', 'B'),
  ready('auto-sizer', 'pro', 'D', ['TxAutoSizer'], 'tx-auto-sizer', NOTE_WC_JSON_SLOTS),
  ready('avatar', 'base', 'A', ['TxAvatar']),
  ready('badge', 'base', 'A', ['TxBadge']),
  wcReady('base-anchor', 'pro', 'D', 'tx-base-anchor', NOTE_WC_JSON_SLOTS),
  wcReady('base-surface', 'pro', 'A'),
  ready('blank-slate', 'base', 'A', ['TxBlankSlate']),
  wcReady('border-beam', 'pro', 'A'),
  planned('bot-avatar', 'ai', 'A'),
  ready('breadcrumb', 'base', 'B', ['TxBreadcrumb', 'TxBreadcrumbItem'], 'tx-breadcrumb', 'Companion element: tx-breadcrumb-item.'),
  ready('button', 'base', 'A', ['TxButton']),
  ready('card-item', 'base', 'A', ['TxCardItem']),
  ready('card', 'base', 'A', ['TxCard']),
  wcReady('card-spread', 'pro', 'C'),
  wcReady('carousel-3d', 'pro', 'C'),
  wcReady('charts', 'pro', 'D', 'tx-line-chart', `Companion elements: tx-echart, tx-bar-chart, tx-pie-chart, tx-funnel-chart, tx-radar-chart, tx-gauge-chart, tx-heatmap-chart, tx-treemap-chart, tx-scatter-chart, tx-sankey-chart, tx-timeseries-chart, tx-learning-curve, tx-mono-chart, tx-dither-chart, tx-bubble-map, tx-choropleth-map. The ECharts-based tags (tx-echart, tx-line-chart, tx-bar-chart, tx-pie-chart, tx-funnel-chart, tx-radar-chart, tx-gauge-chart, tx-heatmap-chart, tx-treemap-chart, tx-scatter-chart) need the optional echarts peer. ${NOTE_WC_JSON_SLOTS}`),
  ready('cascader', 'base', 'D', ['TxCascader'], 'tx-cascader', NOTE_WC_JSON_SLOTS),
  ready('cell-link', 'base', 'A', ['TxCellLink']),
  planned('chain-of-thought', 'ai', 'B'),
  tierD('chat', 'ai', REASON_AI_COMPOSITE),
  ready('checkbox', 'base', 'B', ['TxCheckbox']),
  planned('choice-card', 'ai', 'B'),
  wcReady('code-editor', 'pro', 'D', 'tx-code-editor', `Companion element: tx-code-editor-toolbar. ${NOTE_WC_JSON_SLOTS}`),
  planned('code-stream', 'ai', 'C'),
  ready('collapse', 'base', 'B', ['TxCollapse', 'TxCollapseItem'], 'tx-collapse', 'Companion element: tx-collapse-item.'),
  wcReady('command-palette', 'pro', 'D', 'tx-command-palette', NOTE_WC_JSON_SLOTS),
  ready('container', 'base', 'A', ['TxContainer', 'TxHeader', 'TxAside', 'TxMain', 'TxFooter'], 'tx-container', 'Companion elements: tx-header, tx-aside, tx-main, tx-footer.'),
  planned('context-cards', 'ai', 'B'),
  planned('context-indicator', 'ai', 'A'),
  ready('context-menu', 'base', 'D', ['TxContextMenu', 'TxContextMenuItem'], 'tx-context-menu', `Companion element: tx-context-menu-item. ${NOTE_WC_JSON_SLOTS}`),
  tierD('conversation-stream', 'ai', REASON_AI_COMPOSITE),
  ready('corner-overlay', 'pro', 'A', ['TxCornerOverlay']),
  wcReady('data-mosaic', 'pro', 'C'),
  ready('data-table', 'base', 'D', ['TxDataTable'], 'tx-data-table', NOTE_WC_JSON_SLOTS),
  ready('date-picker', 'base', 'B', ['TxDatePicker']),
  ready('descriptions', 'base', 'B', ['TxDescriptions', 'TxDescriptionsItem'], 'tx-descriptions', 'Companion element: tx-descriptions-item.'),
  wcReady('device-mockup', 'pro', 'B'),
  ready('dialog', 'base', 'B', ['TxDialog']),
  wcReady('diff-table', 'pro', 'D', 'tx-diff-table', NOTE_WC_JSON_SLOTS),
  wcReady('distortion-wave', 'pro', 'D', 'tx-distortion-wave', NOTE_WC_JSON_SLOTS),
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
  planned('fine-tune-card', 'ai', 'B'),
  ready('flat-dropdown', 'base', 'D', ['TxFlatDropdown'], 'tx-flat-dropdown', NOTE_WC_JSON_SLOTS),
  ready('flat-radio', 'base', 'B', ['TxFlatRadio', 'TxFlatRadioItem'], 'tx-flat-radio', 'Companion element: tx-flat-radio-item.'),
  ready('flat-select', 'base', 'B', ['TxFlatSelect', 'TxFlatSelectItem'], 'tx-flat-select', 'Companion element: tx-flat-select-item.'),
  ready('flex', 'base', 'A', ['TxFlex']),
  wcReady('flip-book', 'pro', 'C'),
  wcReady('flip-overlay', 'pro', 'D', 'tx-flip-overlay', NOTE_WC_JSON_SLOTS),
  wcReady('fold-page', 'pro', 'C', 'tx-fold-page', 'Companion element: tx-fold-corner.'),
  ready('floating', 'pro', 'D', ['TxFloating', 'TxFloatingElement'], 'tx-floating', `Companion element: tx-floating-element. ${NOTE_WC_JSON_SLOTS}`),
  ready('flow-light', 'pro', 'A', ['TxFlowLight']),
  tierD('flowchart', 'ai', REASON_RUNTIME_EDITOR),
  ready('form', 'base', 'D', ['TxForm', 'TxFormItem', 'TxFormRow', 'TxFormErrorSummary'], 'tx-form', `Companion elements: tx-form-item, tx-form-row, tx-form-error-summary. ${NOTE_WC_JSON_SLOTS}`),
  ready('fusion', 'pro', 'C', ['TxFusion']),
  wcReady('fusion-surface', 'pro', 'C'),
  wcReady('glass-surface', 'pro', 'C'),
  ready('glow-text', 'pro', 'A', ['TxGlowText']),
  ready('gradient-border', 'pro', 'A', ['TxGradientBorder']),
  wcReady('gradual-blur', 'pro', 'A'),
  ready('grid-layout', 'base', 'B', ['TxGridLayout']),
  ready('grid', 'base', 'A', ['TxGrid', 'TxGridItem'], 'tx-grid', 'Companion element: tx-grid-item.'),
  ready('group-block', 'base', 'A', ['TxGroupBlock', 'TxBlockLine', 'TxBlockSlot', 'TxBlockSwitch'], 'tx-group-block', 'Companion elements: tx-block-line, tx-block-slot, tx-block-switch.'),
  ready('guide-state', 'base', 'A', ['TxGuideState']),
  ready('icon-chip', 'base', 'A', ['TxIconChip']),
  wcReady('icon-morph', 'pro', 'C'),
  ready('icon-picker', 'base', 'B', ['TxIconPicker']),
  ready('icon', 'base', 'A', ['TxIcon']),
  ready('image-gallery', 'base', 'B', ['TxImageGallery']),
  wcReady('image-generation', 'pro', 'C', 'tx-image-generation', 'Loads on first render and needs the optional three peer.'),
  ready('image-preview', 'base', 'B', ['TxImagePreview']),
  ready('image-uploader', 'base', 'B', ['TxImageUploader']),
  planned('inline-citation', 'ai', 'A'),
  ready('input', 'base', 'B', ['TxInput']),
  planned('insight-cards', 'ai', 'B'),
  ready('kbd', 'base', 'A', ['TxKbd']),
  ready('keyframe-stroke-text', 'pro', 'A', ['TxKeyframeStrokeText']),
  ready('layout-skeleton', 'base', 'A', ['TxLayoutSkeleton']),
  wcReady('liquid', 'pro', 'C', 'tx-liquid', 'Companion element: tx-liquid-item.'),
  ready('loading-overlay', 'base', 'B', ['TxLoadingOverlay']),
  ready('loading-state', 'base', 'A', ['TxLoadingState']),
  wcReady('markdown-editor', 'pro', 'D', 'tx-markdown-editor', NOTE_WC_JSON_SLOTS),
  ready('markdown-view', 'base', 'C', ['TxMarkdownView']),
  planned('matrix-loader', 'ai', 'A'),
  planned('message-actions', 'ai', 'B'),
  wcReady('metal-fx', 'pro', 'C', 'tx-metal-fx', 'Companion elements: tx-metal-badge, tx-metal-text.'),
  wcReady('metric-card', 'pro', 'A'),
  planned('miko', 'ai', 'A'),
  ready('modal', 'base', 'B', ['TxModal']),
  ready('modal-form', 'base', 'D', ['TxModalForm'], 'tx-modal-form', NOTE_WC_JSON_SLOTS),
  planned('mode-chip', 'ai', 'A'),
  ready('morph', 'pro', 'D', ['TxMorph'], 'tx-morph', NOTE_WC_JSON_SLOTS),
  wcReady('motion', 'pro', 'D', 'tx-motion', NOTE_WC_JSON_SLOTS),
  wcReady('motion-button', 'pro', 'B'),
  wcReady('motion-control', 'pro', 'B'),
  wcReady('motion-dock', 'pro', 'B'),
  wcReady('motion-form', 'pro', 'D', 'tx-motion-form', NOTE_WC_JSON_SLOTS),
  wcReady('motion-loader', 'pro', 'A'),
  wcReady('motion-metric', 'pro', 'A'),
  wcReady('motion-text', 'pro', 'A'),
  wcReady('motion-transition', 'pro', 'D', 'tx-motion-transition', NOTE_WC_JSON_SLOTS),
  ready('nav-bar', 'base', 'B', ['TxNavBar']),
  wcReady('neon-text', 'pro', 'A'),
  ready('no-data', 'base', 'A', ['TxNoData']),
  ready('no-selection', 'base', 'A', ['TxNoSelection']),
  ready('number-input', 'base', 'B', ['TxNumberInput']),
  ready('offline-state', 'base', 'A', ['TxOfflineState']),
  ready('outline-border', 'pro', 'A', ['TxOutlineBorder']),
  ready('pagination', 'base', 'B', ['TxPagination']),
  ready('permission-state', 'base', 'A', ['TxPermissionState']),
  wcReady('physics-motion', 'pro', 'D', 'tx-physics-motion', NOTE_WC_JSON_SLOTS),
  ready('picker', 'base', 'B', ['TxPicker']),
  wcReady('pixel-field', 'pro', 'C'),
  ready('popover', 'base', 'B', ['TxPopover']),
  wcReady('prism-glow', 'pro', 'A'),
  ready('progress-bar', 'base', 'A', ['TxProgressBar']),
  ready('progress', 'base', 'A', ['TxProgress']),
  planned('prompt-bar', 'ai', 'B'),
  ready('radio', 'base', 'B', ['TxRadio', 'TxRadioGroup'], 'tx-radio', 'Companion element: tx-radio-group.'),
  ready('rating', 'base', 'B', ['TxRating']),
  planned('reasoning-disclosure', 'ai', 'B'),
  planned('recommendation-card', 'ai', 'B'),
  ready('resize-box', 'pro', 'D', ['TxResizeBox'], 'tx-resize-box', NOTE_WC_JSON_SLOTS),
  ready('scroll', 'base', 'B', ['TxScroll']),
  ready('scrub-field', 'base', 'B', ['TxScrubField']),
  ready('search-empty', 'base', 'A', ['TxSearchEmpty']),
  ready('search-input', 'base', 'B', ['TxSearchInput']),
  wcReady('search-panel', 'pro', 'D', 'tx-search-panel', NOTE_WC_JSON_SLOTS),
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
  planned('sources', 'ai', 'B'),
  wcReady('spark-chart', 'pro', 'A', 'tx-spark-chart', 'Companion element: tx-chart-scrubber.'),
  ready('spinner', 'base', 'A', ['TxSpinner']),
  ready('splitter', 'base', 'B', ['TxSplitter']),
  ready('stack', 'base', 'A', ['TxStack']),
  ready('stagger', 'pro', 'D', ['TxStagger'], 'tx-stagger', `Each host child is staggered in a box of its own. ${NOTE_WC_JSON_SLOTS}`),
  ready('stat-card', 'base', 'A', ['TxStatCard']),
  ready('status-badge', 'base', 'A', ['TxStatusBadge']),
  ready('status-hint', 'base', 'A', ['TxStatusHint']),
  ready('steps', 'base', 'B', ['TxSteps', 'TxStep'], 'tx-steps', 'Companion element: tx-step.'),
  ready('steps-form', 'base', 'D', ['TxStepsForm'], 'tx-steps-form', NOTE_WC_JSON_SLOTS),
  tierD('stream-element', 'ai', REASON_AI_COMPOSITE),
  tierD('stream-markdown', 'ai', REASON_AI_COMPOSITE),
  ready('stream-text', 'ai', 'C', ['TxStreamText', 'TxStreamCaret']),
  planned('suggestion-chips', 'ai', 'B'),
  ready('switch', 'base', 'A', ['TxSwitch']),
  ready('tab-bar', 'base', 'B', ['TxTabBar']),
  ready('tabs', 'base', 'B', ['TxTabs', 'TxTabItem'], 'tx-tabs', 'Companion element: tx-tab-item.'),
  ready('tag-input', 'base', 'B', ['TxTagInput']),
  ready('tag', 'base', 'A', ['TxTag']),
  planned('task-rows', 'ai', 'B'),
  wcReady('terminal', 'pro', 'D', 'tx-terminal', NOTE_WC_JSON_SLOTS),
  ready('text', 'base', 'A', ['TxText']),
  wcReady('text-morph', 'pro', 'C'),
  ready('text-transformer', 'pro', 'C', ['TxTextTransformer'], 'tx-text-transformer', 'React renders mode="morph" as a cross-fade until TxTextMorph has a React port.'),
  ready('textarea', 'base', 'B', ['TxTextarea']),
  planned('thinking-orb', 'ai', 'A'),
  ready('timeline', 'base', 'B', ['TxTimeline', 'TxTimelineItem'], 'tx-timeline', 'Companion element: tx-timeline-item.'),
  ready('toast', 'base', 'B', ['TxToast'], 'tx-toast', 'Imperative helper: txToast.'),
  ready('toast-panel', 'base', 'B', ['TxToastPanel']),
  planned('tool-call-card', 'ai', 'B'),
  planned('tool-chips', 'ai', 'B'),
  planned('tool-confirmation', 'ai', 'B'),
  ready('tooltip', 'base', 'B', ['TxTooltip']),
  wcReady('touch-surface', 'pro', 'C'),
  ready('transfer', 'base', 'D', ['TxTransfer'], 'tx-transfer', NOTE_WC_JSON_SLOTS),
  wcReady('transition', 'pro', 'D', 'tx-transition', `Companion elements: tx-transition-fade, tx-transition-push, tx-transition-rebound, tx-transition-slide-fade, tx-transition-smooth-size. Host children enter and leave together, toggled by the show property. ${NOTE_WC_JSON_SLOTS}`),
  ready('tree-select', 'base', 'D', ['TxTreeSelect'], 'tx-tree-select', NOTE_WC_JSON_SLOTS),
  ready('tree', 'base', 'D', ['TxTree'], 'tx-tree', NOTE_WC_JSON_SLOTS),
  ready('tuff-logo-stroke', 'pro', 'A', ['TxTuffLogoStroke']),
  wcReady('version-capsule', 'pro', 'A', 'tx-version-capsule', 'Companion elements: tx-version-download-panel, tx-version-history-panel.'),
  ready('virtual-list', 'pro', 'D', ['TxVirtualList'], 'tx-virtual-list', `Rows render through the renderItem(item, index) property. ${NOTE_WC_JSON_SLOTS}`),
  wcReady('voice-beam', 'pro', 'C'),
  planned('voice-clip', 'ai', 'B'),
  wcReady('voice-ring', 'pro', 'C'),
  planned('working-indicator', 'ai', 'A'),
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
