import type {
  CompatCategory,
  CompatEntry,
  CompatSupportStatus,
  CompatTier,
} from '@talex-touch/tuffex-core/compat'
import { COMPAT_REGISTRY } from '@talex-touch/tuffex-core/compat'
import type { PackageManager } from '~/utils/docs-install-command'
import { formatInstallCommand } from '~/utils/docs-install-command'
import type { DocsFramework, DocsFrameworkMeta } from '~/utils/tuffex-component-slug'
import {
  DOCS_FRAMEWORK_META,
  DOCS_FRAMEWORKS,
  extractComponentDocSlugCandidate,
  isDocsFramework,
  normalizeDocsFramework,
} from '~/utils/tuffex-component-slug'

export type { DocsFramework, DocsFrameworkMeta }
export { DOCS_FRAMEWORK_META, DOCS_FRAMEWORKS, isDocsFramework, normalizeDocsFramework }
export type FrameworkSupportStatus = CompatSupportStatus
export type ComponentTier = CompatTier
export type ComponentCategory = CompatCategory

export interface FrameworkCompatEntry {
  id: string
  name: string
  category: ComponentCategory
  tier: ComponentTier
  vue: FrameworkSupportStatus
  react: FrameworkSupportStatus
  wc: FrameworkSupportStatus
  vueExports: readonly string[]
  reactExports: readonly string[]
  wcTag?: string
  wcTags?: readonly string[]
  notes?: string
  notesZh?: string
}

export interface FrameworkCoverageBucket {
  ready: number
  experimental: number
  planned: number
  unsupported: number
  percent: number
}

export interface FrameworkCoverageSummary {
  total: number
  vue: FrameworkCoverageBucket
  react: FrameworkCoverageBucket
  wc: FrameworkCoverageBucket
  byCategory: Record<ComponentCategory, { total: number, reactReady: number, wcReady: number }>
  byTier: Record<ComponentTier, { total: number, reactReady: number, wcReady: number }>
}

/**
 * The 102 modules whose docs showcase is one WC + React pair
 * (all 101 Basics Suite modules + `stream-text`).
 */
export type BasicsReadyComponentId
  // Phase-1 Tier A (18)
  = | 'button'
    | 'badge'
    | 'tag'
    | 'avatar'
    | 'spinner'
    | 'divider'
    | 'alert'
    | 'card'
    | 'kbd'
    | 'progress'
    | 'progress-bar'
    | 'skeleton'
    | 'switch'
    | 'status-badge'
    | 'status-hint'
    | 'dot-indicator'
    | 'empty'
    | 'stat-card'
    // Phase-1 Tier B (12)
    | 'input'
    | 'textarea'
    | 'checkbox'
    | 'radio'
    | 'slider'
    | 'tabs'
    | 'collapse'
    | 'tooltip'
    | 'popover'
    | 'dialog'
    | 'drawer'
    | 'select'
    // Phase-1 Tier C (2)
    | 'stream-text'
    | 'markdown-view'
    // Basics Pack A (36)
    | 'container'
    | 'flex'
    | 'grid'
    | 'grid-layout'
    | 'stack'
    | 'splitter'
    | 'scroll'
    | 'group-block'
    | 'card-item'
    | 'layout-skeleton'
    | 'text'
    | 'icon'
    | 'icon-chip'
    | 'surface-icon'
    | 'cell-link'
    | 'blank-slate'
    | 'empty-state'
    | 'error-state'
    | 'guide-state'
    | 'loading-state'
    | 'no-data'
    | 'no-selection'
    | 'offline-state'
    | 'permission-state'
    | 'search-empty'
    | 'breadcrumb'
    | 'nav-bar'
    | 'sidebar-nav'
    | 'tab-bar'
    | 'pagination'
    | 'steps'
    | 'loading-overlay'
    | 'modal'
    | 'toast'
    | 'toast-panel'
    | 'timeline'
    // Basics Pack B (34)
    | 'number-input'
    | 'search-input'
    | 'sensitive-input'
    | 'tag-input'
    | 'scrub-field'
    | 'segmented-slider'
    | 'rating'
    | 'filter-chips'
    | 'flat-radio'
    | 'flat-select'
    | 'search-select'
    | 'cascader'
    | 'tree'
    | 'tree-select'
    | 'date-picker'
    | 'picker'
    | 'form'
    | 'modal-form'
    | 'drawer-form'
    | 'steps-form'
    | 'context-menu'
    | 'dropdown-menu'
    | 'flat-dropdown'
    | 'surface-menu'
    | 'selection-actions'
    | 'data-table'
    | 'descriptions'
    | 'sortable-list'
    | 'transfer'
    | 'file-uploader'
    | 'image-uploader'
    | 'image-gallery'
    | 'image-preview'
    | 'icon-picker'

/** All 69 Pro Suite modules with native React & WC support. */
export type ProReactReadyComponentId
  = | 'allocation-bar'
    | 'auto-sizer'
    | 'base-anchor'
    | 'base-surface'
    | 'border-beam'
    | 'card-spread'
    | 'carousel-3d'
    | 'charts'
    | 'code-editor'
    | 'command-palette'
    | 'corner-overlay'
    | 'crystalized-ball'
    | 'data-mosaic'
    | 'deployment-deck'
    | 'device-mockup'
    | 'diff-table'
    | 'distortion-wave'
    | 'edge-fade-mask'
    | 'flip-book'
    | 'flip-overlay'
    | 'floating'
    | 'flow-light'
    | 'fold-page'
    | 'fusion'
    | 'fusion-surface'
    | 'glass-surface'
    | 'glow-text'
    | 'gradient-ascii'
    | 'gradient-border'
    | 'gradual-blur'
    | 'icon-morph'
    | 'image-generation'
    | 'keyframe-stroke-text'
    | 'liquid'
    | 'markdown-editor'
    | 'metal-fx'
    | 'metric-card'
    | 'micro-slats'
    | 'morph'
    | 'motion'
    | 'motion-button'
    | 'motion-control'
    | 'motion-dock'
    | 'motion-form'
    | 'motion-loader'
    | 'motion-metric'
    | 'motion-text'
    | 'motion-transition'
    | 'neon-text'
    | 'outline-border'
    | 'paper-crumple'
    | 'physics-motion'
    | 'pixel-field'
    | 'prism-glow'
    | 'resize-box'
    | 'search-panel'
    | 'signal-meter'
    | 'spark-chart'
    | 'stagger'
    | 'terminal'
    | 'text-morph'
    | 'text-transformer'
    | 'touch-surface'
    | 'transition'
    | 'tuff-logo-stroke'
    | 'version-capsule'
    | 'virtual-list'
    | 'voice-beam'
    | 'voice-ring'

/** All 36 AI Suite modules beyond `stream-text` with native React & WC support. */
export type AiReadyComponentId
  = | 'agent-screen'
    | 'agent-trace'
    | 'agents'
    | 'ai-elements'
    | 'approval-card'
    | 'attachment-tray'
    | 'bot-avatar'
    | 'chain-of-thought'
    | 'chat'
    | 'choice-card'
    | 'code-stream'
    | 'context-cards'
    | 'context-indicator'
    | 'conversation-stream'
    | 'fine-tune-card'
    | 'flowchart'
    | 'inline-citation'
    | 'insight-cards'
    | 'matrix-loader'
    | 'message-actions'
    | 'miko'
    | 'mode-chip'
    | 'prompt-bar'
    | 'reasoning-disclosure'
    | 'recommendation-card'
    | 'sources'
    | 'stream-element'
    | 'stream-markdown'
    | 'suggestion-chips'
    | 'task-rows'
    | 'thinking-orb'
    | 'tool-call-card'
    | 'tool-chips'
    | 'tool-confirmation'
    | 'voice-clip'
    | 'working-indicator'

/**
 * Component IDs adapted across Vue, React, and Web Components (207/207).
 * Derived directly from `@talex-touch/tuffex-core/compat` (Single Source of Truth).
 */
export type ReadyComponentId = BasicsReadyComponentId | ProReactReadyComponentId | AiReadyComponentId

export type Phase1ReadyComponentId = ReadyComponentId

export const PHASE_1_TIER_A_IDS: readonly ReadyComponentId[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.react === 'ready' && entry.wc === 'ready' && entry.tier === 'A')
    .map(entry => entry.id as ReadyComponentId),
)

export const PHASE_1_TIER_B_IDS: readonly ReadyComponentId[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.react === 'ready' && entry.wc === 'ready' && entry.tier === 'B')
    .map(entry => entry.id as ReadyComponentId),
)

export const PHASE_1_TIER_C_IDS: readonly ReadyComponentId[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.react === 'ready' && entry.wc === 'ready' && entry.tier === 'C')
    .map(entry => entry.id as ReadyComponentId),
)

export const PHASE_1_TIER_D_IDS: readonly ReadyComponentId[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.react === 'ready' && entry.wc === 'ready' && entry.tier === 'D')
    .map(entry => entry.id as ReadyComponentId),
)

export const READY_COMPONENT_IDS: readonly ReadyComponentId[] = Object.freeze([
  ...PHASE_1_TIER_A_IDS,
  ...PHASE_1_TIER_B_IDS,
  ...PHASE_1_TIER_C_IDS,
  ...PHASE_1_TIER_D_IDS,
])

export const PHASE_1_READY_IDS: readonly Phase1ReadyComponentId[] = READY_COMPONENT_IDS

/**
 * Tier D components outside the Basics Suite that rely on deep scoped slots,
 * heavy imperative runtimes, Vue transition primitives, or multi-slot AI state
 * and remain intentionally Vue & React scoped (derived from `@talex-touch/tuffex-core/compat`).
 */
export const TIER_D_UNSUPPORTED_WC_IDS: readonly string[] = Object.freeze(
  COMPAT_REGISTRY
    .filter(entry => entry.tier === 'D' && entry.wc === 'unsupported')
    .map(entry => entry.id),
)

const DISPLAY_NAME_OVERRIDES: Record<string, string> = {
  'ai-elements': 'AiElements',
  'carousel-3d': 'Carousel3D',
  'kbd': 'Kbd',
  'metal-fx': 'MetalFx',
}

const COMPOUND_EXPORTS_OVERRIDES: Record<string, {
  vueExports?: readonly string[]
  reactExports?: readonly string[]
  wcTags?: readonly string[]
}> = {
  agents: {
    vueExports: ['TxAgentsList', 'TxAgentItem'],
    wcTags: ['tx-agents-list', 'tx-agent-item'],
  },
  'ai-elements': {
    vueExports: ['TxAiConversation', 'TxAiMessage'],
    wcTags: ['tx-ai-conversation', 'tx-ai-message'],
  },
  'attachment-tray': {
    vueExports: ['TxAttachmentTray', 'TxAttachmentChip'],
    wcTags: ['tx-attachment-tray', 'tx-attachment-chip'],
  },
  avatar: {
    vueExports: ['TxAvatar', 'TxAvatarGroup', 'TxAvatarEditor'],
    wcTags: ['tx-avatar'],
  },
  breadcrumb: {
    vueExports: ['TxBreadcrumb'],
    wcTags: ['tx-breadcrumb', 'tx-breadcrumb-item'],
  },
  button: {
    vueExports: ['TxButton', 'TxIconButton', 'TxCopyButton', 'TxSplitButton'],
    wcTags: ['tx-button'],
  },
  charts: {
    wcTags: [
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
    ],
  },
  chat: {
    vueExports: ['TxChatList', 'TxChatMessage', 'TxChatComposer', 'TxTypingIndicator'],
    wcTags: ['tx-chat-list', 'tx-chat-message', 'tx-chat-composer', 'tx-typing-indicator'],
  },
  'code-editor': {
    wcTags: ['tx-code-editor', 'tx-code-editor-toolbar'],
  },
  collapse: {
    vueExports: ['TxCollapse', 'TxCollapseItem'],
    wcTags: ['tx-collapse', 'tx-collapse-item'],
  },
  container: {
    vueExports: ['TxContainer', 'TxRow', 'TxCol'],
    wcTags: ['tx-container', 'tx-header', 'tx-aside', 'tx-main', 'tx-footer'],
  },
  'context-cards': {
    vueExports: ['TxContextCards', 'TxContextChunk'],
    wcTags: ['tx-context-cards', 'tx-context-chunk'],
  },
  'context-menu': {
    vueExports: ['TxContextMenu', 'TxContextMenuItem'],
    wcTags: ['tx-context-menu', 'tx-context-menu-item'],
  },
  descriptions: {
    vueExports: ['TxDescriptions', 'TxDescriptionsItem'],
    wcTags: ['tx-descriptions', 'tx-descriptions-item'],
  },
  dialog: {
    vueExports: ['TxBlowDialog', 'TxPopperDialog', 'TxBottomDialog', 'TxTouchTip'],
    wcTags: ['tx-dialog'],
  },
  'dropdown-menu': {
    vueExports: ['TxDropdownMenu', 'TxDropdownItem'],
    wcTags: ['tx-dropdown-menu', 'tx-dropdown-item'],
  },
  'flat-radio': {
    vueExports: ['TxFlatRadio', 'TxFlatRadioItem'],
    wcTags: ['tx-flat-radio', 'tx-flat-radio-item'],
  },
  'flat-select': {
    vueExports: ['TxFlatSelect', 'TxFlatSelectItem'],
    wcTags: ['tx-flat-select', 'tx-flat-select-item'],
  },
  floating: {
    wcTags: ['tx-floating', 'tx-floating-element'],
  },
  'fold-page': {
    wcTags: ['tx-fold-page', 'tx-fold-corner'],
  },
  form: {
    vueExports: ['TxForm', 'TxFormItem', 'TxFormRow', 'TxFormErrorSummary'],
    wcTags: ['tx-form', 'tx-form-item', 'tx-form-row', 'tx-form-error-summary'],
  },
  grid: {
    vueExports: ['TxGrid', 'TxGridItem'],
    wcTags: ['tx-grid', 'tx-grid-item'],
  },
  'group-block': {
    vueExports: ['TxGroupBlock', 'TxBlockLine', 'TxBlockSlot', 'TxBlockSwitch'],
    wcTags: ['tx-group-block', 'tx-block-line', 'tx-block-slot', 'tx-block-switch'],
  },
  'insight-cards': {
    vueExports: ['TxInsightCards', 'TxInsightMetric'],
    wcTags: ['tx-insight-cards', 'tx-insight-metric'],
  },
  liquid: {
    wcTags: ['tx-liquid', 'tx-liquid-item'],
  },
  'metal-fx': {
    wcTags: ['tx-metal-fx', 'tx-metal-badge', 'tx-metal-text'],
  },
  progress: {
    vueExports: ['TuffProgress'],
    wcTags: ['tx-progress'],
  },
  radio: {
    vueExports: ['TxRadio', 'TxRadioGroup'],
    wcTags: ['tx-radio', 'tx-radio-group'],
  },
  select: {
    vueExports: ['TxSelect', 'TxSelectItem'],
    wcTags: ['tx-select', 'tx-select-item'],
  },
  'spark-chart': {
    wcTags: ['tx-spark-chart', 'tx-chart-scrubber'],
  },
  steps: {
    vueExports: ['TxSteps', 'TxStep'],
    wcTags: ['tx-steps', 'tx-step'],
  },
  'stream-markdown': {
    vueExports: ['TxStreamMarkdown', 'TxCodeBlock', 'TxMermaidBlock'],
    wcTags: ['tx-stream-markdown', 'tx-code-block', 'tx-mermaid-block'],
  },
  'stream-text': {
    vueExports: ['TxStreamText', 'TxStreamCaret'],
    wcTags: ['tx-stream-text'],
  },
  tabs: {
    vueExports: ['TxTabs', 'TxTabItem'],
    wcTags: ['tx-tabs', 'tx-tab-item'],
  },
  timeline: {
    vueExports: ['TxTimeline', 'TxTimelineItem'],
    wcTags: ['tx-timeline', 'tx-timeline-item'],
  },
  toast: {
    vueExports: ['TxToastHost'],
    wcTags: ['tx-toast'],
  },
  'tool-chips': {
    vueExports: ['TxToolChips', 'TxDiffChips'],
    wcTags: ['tx-tool-chips', 'tx-diff-chips'],
  },
  transition: {
    wcTags: [
      'tx-transition',
      'tx-transition-fade',
      'tx-transition-push',
      'tx-transition-rebound',
      'tx-transition-slide-fade',
      'tx-transition-smooth-size',
    ],
  },
  'version-capsule': {
    wcTags: ['tx-version-capsule', 'tx-version-download-panel', 'tx-version-history-panel'],
  },
}

const TIER_D_NOTES = {
  en: 'Relies on scoped slots or provide/inject form context; available in Vue and planned for React (not planned for Web Components).',
  zh: '依赖复杂作用域插槽或 Provide/Inject 表单上下文，仅面向 Vue 与 React 适配（暂不适配 Web Components）。',
} as const

function resolveTierDNotesZh(notesEn?: string): string {
  if (!notesEn)
    return TIER_D_NOTES.zh
  if (notesEn.includes('JSON/property-driven'))
    return 'Web Components 版本采用 JSON / 属性配置与 Light DOM 插槽模式（不支持 Vue 作用域插槽）。'
  if (notesEn.includes('editor/terminal/chart'))
    return '重度命令式编辑器 / 终端 / 图表运行时，仅面向 Vue 与 React 原生绑定适配（暂不适配 Web Components）。'
  if (notesEn.includes('transition/slot orchestration'))
    return '强依赖 Vue 过渡与插槽编排原语，仅面向 Vue 与 React 适配（暂不适配 Web Components）。'
  if (notesEn.includes('AI orchestration'))
    return '多插槽 AI 编排界面且深度依赖 Provide/Inject 状态，仅面向 Vue 与 React 适配（暂不适配 Web Components）。'
  return TIER_D_NOTES.zh
}

function toPascalCase(slug: string): string {
  if (DISPLAY_NAME_OVERRIDES[slug])
    return DISPLAY_NAME_OVERRIDES[slug]!
  return slug
    .split('-')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

function buildEntryFromCompat(coreEntry: CompatEntry): FrameworkCompatEntry {
  const name = toPascalCase(coreEntry.id)
  const override = COMPOUND_EXPORTS_OVERRIDES[coreEntry.id]
  const defaultSymbol = `Tx${name}`
  const isWcUnsupported = coreEntry.wc === 'unsupported'

  const reactExports = coreEntry.reactExports?.length
    ? coreEntry.reactExports
    : (override?.reactExports ?? [defaultSymbol])
  const vueExports = override?.vueExports ?? [defaultSymbol]
  const wcTags = isWcUnsupported
    ? undefined
    : (override?.wcTags ?? (coreEntry.wcTag ? [coreEntry.wcTag] : [`tx-${coreEntry.id}`]))
  const wcTag = isWcUnsupported ? undefined : (coreEntry.wcTag ?? wcTags?.[0])

  return {
    id: coreEntry.id,
    name,
    category: coreEntry.category,
    tier: coreEntry.tier,
    vue: coreEntry.vue,
    react: coreEntry.react,
    wc: coreEntry.wc,
    vueExports,
    reactExports,
    wcTag,
    wcTags,
    ...(isWcUnsupported || coreEntry.notes
      ? {
          notes: coreEntry.notes ?? TIER_D_NOTES.en,
          ...(isWcUnsupported || coreEntry.notes?.includes('JSON/property-driven')
            ? { notesZh: resolveTierDNotesZh(coreEntry.notes) }
            : {}),
        }
      : {}),
  }
}

export const TUFFEX_FRAMEWORK_MATRIX: readonly FrameworkCompatEntry[] = Object.freeze(
  COMPAT_REGISTRY
    .map(buildEntryFromCompat)
    .sort((a, b) => a.id.localeCompare(b.id)),
)

export const TUFFEX_FRAMEWORK_MAP: ReadonlyMap<string, FrameworkCompatEntry> = new Map(
  TUFFEX_FRAMEWORK_MATRIX.map(entry => [entry.id, entry]),
)

export function getComponentFrameworkEntry(slug: string | null | undefined): FrameworkCompatEntry | null {
  if (!slug)
    return null
  const normalized = slug.trim().toLowerCase()
  return TUFFEX_FRAMEWORK_MAP.get(normalized) ?? null
}

/**
 * Resolves a TuffEx component slug from a docs route path (localized or unprefixed).
 * Returns `null` for overview/concept/template pages that are not component modules.
 */
export function resolveComponentSlugFromPath(path: string | null | undefined): string | null {
  const candidate = extractComponentDocSlugCandidate(path)
  if (!candidate)
    return null
  return TUFFEX_FRAMEWORK_MAP.has(candidate) ? candidate : null
}

export function getComponentFrameworkStatus(
  slug: string | null | undefined,
  framework: DocsFramework,
): FrameworkSupportStatus {
  const entry = getComponentFrameworkEntry(slug)
  if (!entry)
    return framework === 'vue' ? 'ready' : 'planned'
  return entry[framework]
}

export function isComponentReadyInFramework(
  slug: string | null | undefined,
  framework: DocsFramework,
): boolean {
  return getComponentFrameworkStatus(slug, framework) === 'ready'
}

function summarizeBucket(
  entries: readonly FrameworkCompatEntry[],
  framework: DocsFramework,
): FrameworkCoverageBucket {
  let ready = 0
  let experimental = 0
  let planned = 0
  let unsupported = 0

  for (const entry of entries) {
    const status = entry[framework]
    if (status === 'ready')
      ready += 1
    else if (status === 'experimental')
      experimental += 1
    else if (status === 'planned')
      planned += 1
    else
      unsupported += 1
  }

  const total = entries.length || 1
  return {
    ready,
    experimental,
    planned,
    unsupported,
    percent: Math.round((ready / total) * 1000) / 10,
  }
}

export function getFrameworkCoverageSummary(): FrameworkCoverageSummary {
  const byCategory: FrameworkCoverageSummary['byCategory'] = {
    base: { total: 0, reactReady: 0, wcReady: 0 },
    pro: { total: 0, reactReady: 0, wcReady: 0 },
    ai: { total: 0, reactReady: 0, wcReady: 0 },
  }
  const byTier: FrameworkCoverageSummary['byTier'] = {
    A: { total: 0, reactReady: 0, wcReady: 0 },
    B: { total: 0, reactReady: 0, wcReady: 0 },
    C: { total: 0, reactReady: 0, wcReady: 0 },
    D: { total: 0, reactReady: 0, wcReady: 0 },
  }

  for (const entry of TUFFEX_FRAMEWORK_MATRIX) {
    const catBucket = byCategory[entry.category]
    catBucket.total += 1
    if (entry.react === 'ready')
      catBucket.reactReady += 1
    if (entry.wc === 'ready')
      catBucket.wcReady += 1

    const tierBucket = byTier[entry.tier]
    tierBucket.total += 1
    if (entry.react === 'ready')
      tierBucket.reactReady += 1
    if (entry.wc === 'ready')
      tierBucket.wcReady += 1
  }

  return {
    total: TUFFEX_FRAMEWORK_MATRIX.length,
    vue: summarizeBucket(TUFFEX_FRAMEWORK_MATRIX, 'vue'),
    react: summarizeBucket(TUFFEX_FRAMEWORK_MATRIX, 'react'),
    wc: summarizeBucket(TUFFEX_FRAMEWORK_MATRIX, 'wc'),
    byCategory,
    byTier,
  }
}

const CHARTS_PACKAGE_MODULES = new Set(['charts', 'spark-chart', 'motion-metric'])
const EDITORS_PACKAGE_MODULES = new Set(['code-editor', 'markdown-editor'])
const TERMINAL_PACKAGE_MODULES = new Set(['terminal'])
const LAYER1_PROMOTED_PRO_MODULES = new Set([
  'allocation-bar',
  'auto-sizer',
  'base-anchor',
  'command-palette',
  'diff-table',
  'edge-fade-mask',
  'metric-card',
  'resize-box',
  'search-panel',
  'signal-meter',
  'stagger',
  'transition',
  'version-capsule',
  'virtual-list',
])

export function resolveVuePackageForComponent(entry: Pick<FrameworkCompatEntry, 'id' | 'category'>): string {
  if (entry.category === 'ai')
    return '@talex-touch/tuffex-ai'
  if (CHARTS_PACKAGE_MODULES.has(entry.id))
    return '@talex-touch/tuffex-charts'
  if (EDITORS_PACKAGE_MODULES.has(entry.id))
    return '@talex-touch/tuffex-editors'
  if (TERMINAL_PACKAGE_MODULES.has(entry.id))
    return '@talex-touch/tuffex-terminal'
  if (entry.category === 'pro' && !LAYER1_PROMOTED_PRO_MODULES.has(entry.id))
    return '@talex-touch/tuffex-fx'
  return '@talex-touch/tuffex'
}

export function buildFrameworkInstallSnippet(
  framework: DocsFramework,
  manager: PackageManager = 'pnpm',
  entry?: Pick<FrameworkCompatEntry, 'id' | 'category'>,
): string {
  const pkg = framework === 'vue' && entry
    ? resolveVuePackageForComponent(entry)
    : DOCS_FRAMEWORK_META[framework].packageName
  return formatInstallCommand({ kind: 'add', dev: false, rest: pkg }, manager)
}

export function buildFrameworkImportSnippet(
  entry: FrameworkCompatEntry,
  framework: DocsFramework,
): string {
  if (framework === 'vue') {
    const symbols = entry.vueExports.join(', ')
    const pkg = resolveVuePackageForComponent(entry)
    return [
      `import { ${symbols} } from '${pkg}/${entry.id}'`,
      `import '${pkg}/${entry.id}/style.css'`,
      `import '@talex-touch/tuffex/base.css'`,
    ].join('\n')
  }

  if (framework === 'react') {
    const symbols = entry.reactExports.join(', ')
    return [
      `import { ${symbols} } from '@talex-touch/tuffex-react'`,
      `import '@talex-touch/tuffex-react/style.css'`,
    ].join('\n')
  }

  const primaryTag = entry.wcTag ?? `tx-${entry.id}`
  return [
    `import { registerTuffexElements } from '@talex-touch/tuffex-wc'`,
    `import '@talex-touch/tuffex-wc/style.css'`,
    `registerTuffexElements() // <${primaryTag}>`,
  ].join('\n')
}

export function formatFrameworkStatusLabel(
  status: FrameworkSupportStatus,
  locale: 'zh' | 'en',
  framework?: DocsFramework,
): string {
  if (locale === 'zh') {
    if (status === 'ready')
      return '已适配'
    if (status === 'experimental')
      return '实验性'
    if (status === 'unsupported')
      return framework === 'wc' ? '暂不适配 WC' : '暂不适配'
    return '规划中'
  }

  if (status === 'ready')
    return 'Ready'
  if (status === 'experimental')
    return 'Experimental'
  if (status === 'unsupported')
    return framework === 'wc' ? 'Vue & React Only' : 'Unsupported'
  return 'Planned'
}

export function formatTierDescription(tier: ComponentTier, locale: 'zh' | 'en'): string {
  if (locale === 'zh') {
    switch (tier) {
      case 'A':
        return 'Tier A · 基础原子与展示组件'
      case 'B':
        return 'Tier B · 交互控件与浮层原语'
      case 'C':
        return 'Tier C · AI 流式与富内容组件'
      case 'D':
        return 'Tier D · 高复杂作用域插槽 / 表单上下文组件'
    }
  }

  switch (tier) {
    case 'A':
      return 'Tier A · Core primitives & display'
    case 'B':
      return 'Tier B · Interactive controls & overlays'
    case 'C':
      return 'Tier C · AI streaming & rich content'
    case 'D':
      return 'Tier D · Scoped-slot & form-context heavy'
  }
}
