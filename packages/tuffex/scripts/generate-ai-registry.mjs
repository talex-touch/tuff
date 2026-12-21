#!/usr/bin/env node
/**
 * Generates machine-readable AI registry & LLM reference artifacts for TuffEx.
 *
 * Scans component sources across `@talex-touch/tuffex` AND the 5 modular split packages
 * (`tuffex-fx`, `tuffex-ai`, `tuffex-charts`, `tuffex-editors`, `tuffex-terminal`),
 * gracefully supporting both pre-split and post-split workspace layouts.
 *
 * Outputs:
 *   - packages/tuffex/ai/component-registry.json
 *   - packages/tuffex/ai/component-registry.md
 *   - apps/tuffex-docs/public/llms.txt
 *   - apps/tuffex-docs/public/api/component-registry.json
 *
 * Usage:
 *   node packages/tuffex/scripts/generate-ai-registry.mjs
 *   node packages/tuffex/scripts/generate-ai-registry.mjs --check
 *   node packages/tuffex/scripts/generate-ai-registry.mjs --self-test
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const scriptDir = dirname(fileURLToPath(import.meta.url))
const tuffexDir = resolve(scriptDir, '..')
const repoRoot = resolve(tuffexDir, '..', '..')
const packagesRoot = join(repoRoot, 'packages')

export const OUTPUT_PATHS = {
  registryJson: join(tuffexDir, 'ai', 'component-registry.json'),
  registryMd: join(tuffexDir, 'ai', 'component-registry.md'),
  llmsTxt: join(repoRoot, 'apps', 'tuffex-docs', 'public', 'llms.txt'),
  docsRegistryJson: join(repoRoot, 'apps', 'tuffex-docs', 'public', 'api', 'component-registry.json'),
}

export const PACKAGE_SPECS = [
  {
    tier: 'core',
    dirName: 'tuffex',
    name: '@talex-touch/tuffex',
    layer: 1,
    defaultInstall: true,
    description: 'Base Vue 3 UI primitives and zero-CSS Layout Kit with default refraction surfaces (graceful solid fallback when FX is unregistered) and zero heavy dependencies.',
    candidateRoots: ['packages/components/src'],
  },
  {
    tier: 'fx',
    dirName: 'tuffex-fx',
    name: '@talex-touch/tuffex-fx',
    layer: 2,
    defaultInstall: false,
    description: 'Optical refraction/glass/liquid surfaces, TxSurfaceProvider refraction renderer, motion primitives, 3D, and device mockups.',
    candidateRoots: ['src/components', 'packages/components/src', 'src'],
  },
  {
    tier: 'ai',
    dirName: 'tuffex-ai',
    name: '@talex-touch/tuffex-ai',
    layer: 2,
    defaultInstall: false,
    description: 'AI-native chat lists, streaming markdown/text, tool-call cards, reasoning disclosures, approval cards, and agent traces.',
    candidateRoots: ['src/components', 'packages/components/src', 'src'],
  },
  {
    tier: 'charts',
    dirName: 'tuffex-charts',
    name: '@talex-touch/tuffex-charts',
    layer: 2,
    defaultInstall: false,
    description: 'D3-powered data visualizations and spark charts themed via --tx-* CSS custom properties.',
    candidateRoots: ['src/components', 'packages/components/src', 'src'],
  },
  {
    tier: 'editors',
    dirName: 'tuffex-editors',
    name: '@talex-touch/tuffex-editors',
    layer: 2,
    defaultInstall: false,
    description: 'CodeMirror 6 code editor and rich markdown editor components.',
    candidateRoots: ['src/components', 'packages/components/src', 'src'],
  },
  {
    tier: 'terminal',
    dirName: 'tuffex-terminal',
    name: '@talex-touch/tuffex-terminal',
    layer: 2,
    defaultInstall: false,
    description: 'Xterm.js interactive terminal emulator component.',
    candidateRoots: ['src/components', 'packages/components/src', 'src'],
  },
]

const SKIP_DIRS = new Set([
  '__tests__',
  'base',
  'pro',
  'ai',
  'utils',
  'style',
  'styles',
  'shared',
  'internal',
  'types',
  'dist',
  'node_modules',
])

export const VOCABULARIES = {
  size: {
    typeName: 'TxSize',
    canonical: ['xs', 'sm', 'md', 'lg'],
    legacyMap: {
      mini: 'xs',
      xsmall: 'xs',
      small: 'sm',
      medium: 'md',
      default: 'md',
      large: 'lg',
      xlarge: 'lg',
      xl: 'lg',
    },
  },
  tone: {
    typeName: 'TxTone',
    canonical: ['neutral', 'primary', 'success', 'warning', 'danger', 'info'],
    legacyMap: {
      default: 'neutral',
      secondary: 'neutral',
      muted: 'neutral',
      brand: 'primary',
      accent: 'primary',
      error: 'danger',
      destructive: 'danger',
      warn: 'warning',
    },
  },
  variant: {
    typeName: 'TxVariant',
    canonical: ['solid', 'soft', 'outline', 'ghost'],
    legacyMap: {
      filled: 'solid',
      primary: 'solid',
      default: 'solid',
      subtle: 'soft',
      tinted: 'soft',
      tonal: 'soft',
      light: 'soft',
      secondary: 'soft',
      outlined: 'outline',
      bordered: 'outline',
      plain: 'outline',
      text: 'ghost',
      link: 'ghost',
      bare: 'ghost',
      minimal: 'ghost',
    },
  },
  validationState: {
    typeName: 'TxValidationState',
    canonical: ['default', 'error', 'warning', 'success'],
    legacyMap: {
      valid: 'success',
      invalid: 'error',
      danger: 'error',
      warn: 'warning',
      none: 'default',
    },
  },
  surfaceMode: {
    typeName: 'TxSurfaceMode',
    default: 'refraction',
    core: ['solid', 'elevated', 'recessed', 'plain', 'mask'],
    fx: ['refraction', 'glass', 'blur', 'acrylic', 'mica'],
    legacyMap: {
      pure: 'solid',
      flat: 'solid',
    },
  },
  unocssUtilities: [
    'bg-tx-canvas',
    'bg-tx-base',
    'bg-tx-elevated',
    'bg-tx-recessed',
    'bg-tx-tint',
    'text-tx-primary',
    'text-tx-regular',
    'text-tx-subtle',
    'text-tx-muted',
    'text-tx-danger',
    'text-tx-success',
    'text-tx-warning',
    'text-tx-info',
    'border-tx-line',
    'border-tx-strong',
    'ring-tx-line',
    'ring-tx-focus',
  ],
}

const KNOWN_CORE_TYPES = {
  TxSize: "'xs' | 'sm' | 'md' | 'lg'",
  TxTone: "'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'",
  TxVariant: "'solid' | 'soft' | 'outline' | 'ghost'",
  TxValidationState: "'default' | 'error' | 'warning' | 'success'",
  TxCoreSurfaceMode: "'solid' | 'elevated' | 'recessed' | 'plain' | 'mask'",
  TxFxSurfaceMode: "'refraction' | 'glass' | 'blur' | 'acrylic' | 'mica'",
  TxSurfaceMode: "'solid' | 'elevated' | 'recessed' | 'plain' | 'mask' | 'refraction' | 'glass' | 'blur' | 'acrylic' | 'mica'",
  TxSurfaceModeInput: "'solid' | 'elevated' | 'recessed' | 'plain' | 'mask' | 'refraction' | 'glass' | 'blur' | 'acrylic' | 'mica' | 'pure' | 'flat'",
  TxSurfacePreset: "'default' | 'card' | 'dialog' | 'drawer' | 'modal' | 'overlay' | 'section' | 'panel'",
  TxSurfaceFxIntensity: "'mist' | 'balanced' | 'vivid'",
}

const KNOWN_CORE_DEFAULTS = {
  TX_DEFAULT_SURFACE_MODE: "'refraction'",
}

/**
 * Curated ~45 canonical AI-recommended `core` components (Base + Layout Kit) grouped by role.
 */
export const CORE_RECOMMENDED_CATEGORIES = {
  // Layout Kit (7)
  TxPageShell: 'layout',
  TxPageHeader: 'layout',
  TxSection: 'layout',
  TxField: 'layout',
  TxGrid: 'layout',
  TxStack: 'layout',
  TxFlex: 'layout',

  // Surfaces & Structure (2)
  TxCard: 'surface',
  TxDivider: 'surface',

  // Actions & Menus (4)
  TxButton: 'actions',
  TxIcon: 'actions',
  TxDropdownMenu: 'actions',
  TxContextMenu: 'actions',

  // Forms & Inputs (10)
  TxForm: 'forms',
  TxInput: 'forms',
  TxTextarea: 'forms',
  TxSensitiveInput: 'forms',
  TxSearchInput: 'forms',
  TxSelect: 'forms',
  TxCheckbox: 'forms',
  TxRadioGroup: 'forms',
  TxSwitch: 'forms',
  TxSlider: 'forms',

  // Data Display (8)
  TxDataTable: 'data',
  TxDescriptions: 'data',
  TxStatCard: 'data',
  TxAvatar: 'data',
  TxBadge: 'data',
  TxTag: 'data',
  TxStatusBadge: 'data',
  TxKbd: 'data',

  // Navigation (5)
  TxTabs: 'navigation',
  TxBreadcrumb: 'navigation',
  TxPagination: 'navigation',
  TxSidebarNav: 'navigation',
  TxSteps: 'navigation',

  // Feedback & Overlays (9)
  TxAlert: 'feedback',
  TxModal: 'feedback',
  TxDrawer: 'feedback',
  TxPopover: 'feedback',
  TxTooltip: 'feedback',
  TxToastHost: 'feedback',
  TxEmptyState: 'feedback',
  TxSkeleton: 'feedback',
  TxSpinner: 'feedback',
}

/**
 * Overlapping legacy components marked deprecated with exact canonical replacements.
 */
export const DEPRECATED_COMPONENTS = {
  TxBlowDialog: {
    replacement: 'TxModal',
    reason: 'Overlapping legacy dialog; use TxModal with default refraction surface or TxSurfaceProvider.',
  },
  TxBottomDialog: {
    replacement: 'TxDrawer',
    reason: 'Overlapping legacy bottom dialog; use TxDrawer (direction="bottom") or TxModal.',
  },
  TxPopperDialog: {
    replacement: 'TxPopover',
    reason: 'Overlapping legacy anchored dialog; use TxPopover for anchored floating surfaces.',
  },
  TxTouchTip: {
    replacement: 'TxTooltip',
    reason: 'Overlapping legacy tip dialog; use TxTooltip for hints or TxModal for confirmations.',
  },
  TModal: {
    replacement: 'TxModal',
    reason: 'Legacy unprefixed modal alias; use TxModal.',
  },
  TxFlatSelect: {
    replacement: 'TxSelect',
    reason: 'Legacy flat select variant; use canonical TxSelect.',
  },
  TxFlatSelectItem: {
    replacement: 'TxSelectItem',
    reason: 'Legacy flat select item; use TxSelectItem inside TxSelect.',
  },
  TxFlatDropdown: {
    replacement: 'TxDropdownMenu',
    reason: 'Legacy flat dropdown; use canonical TxDropdownMenu with keyboard navigation and activation feedback.',
  },
  TxFlatRadio: {
    replacement: 'TxRadioGroup',
    reason: 'Legacy flat radio group; use canonical TxRadioGroup.',
  },
  TxFlatRadioItem: {
    replacement: 'TxRadio',
    reason: 'Legacy flat radio item; use canonical TxRadio inside TxRadioGroup.',
  },
  TxBlankSlate: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="empty" />.',
  },
  TxEmpty: {
    replacement: 'TxEmptyState',
    reason: 'Legacy empty placeholder superseded by <TxEmptyState preset="empty" />.',
  },
  TxNoData: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="no-data" />.',
  },
  TxNoSelection: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="no-selection" />.',
  },
  TxSearchEmpty: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="search-empty" />.',
  },
  TxErrorState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="error" />.',
  },
  TxOfflineState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="offline" />.',
  },
  TxPermissionState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="permission" />.',
  },
  TxLoadingState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="loading" /> or TxSkeleton.',
  },
  TxGuideState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="guide" />.',
  },
  TuffProgress: {
    replacement: 'TxProgressBar',
    reason: 'Legacy minimal progress component superseded by TxProgressBar.',
  },
  TxProgress: {
    replacement: 'TxProgressBar',
    reason: 'Legacy minimal progress alias superseded by TxProgressBar.',
  },
  TxGridLayout: {
    replacement: 'TxGrid',
    reason: 'Overlapping grid wrapper superseded by TxGrid with CSS-only responsive presets.',
  },
}

/**
 * Logical tier assignment used as fallback in pre-split layout before components
 * physically move into `packages/tuffex-{fx,ai,charts,editors,terminal}`.
 */
const PRE_SPLIT_SLUG_TIER = {
  // charts
  'charts': 'charts',
  'spark-chart': 'charts',
  'motion-metric': 'charts',
  // editors
  'code-editor': 'editors',
  'markdown-editor': 'editors',
  // terminal
  'terminal': 'terminal',
  // ai
  'agent-screen': 'ai',
  'agent-trace': 'ai',
  'agents': 'ai',
  'ai-elements': 'ai',
  'approval-card': 'ai',
  'attachment-tray': 'ai',
  'bot-avatar': 'ai',
  'chain-of-thought': 'ai',
  'chat': 'ai',
  'choice-card': 'ai',
  'code-stream': 'ai',
  'context-cards': 'ai',
  'context-indicator': 'ai',
  'conversation-stream': 'ai',
  'fine-tune-card': 'ai',
  'flowchart': 'ai',
  'inline-citation': 'ai',
  'insight-cards': 'ai',
  'matrix-loader': 'ai',
  'message-actions': 'ai',
  'miko': 'ai',
  'mode-chip': 'ai',
  'prompt-bar': 'ai',
  'reasoning-disclosure': 'ai',
  'recommendation-card': 'ai',
  'sources': 'ai',
  'stream-element': 'ai',
  'stream-markdown': 'ai',
  'stream-text': 'ai',
  'suggestion-chips': 'ai',
  'task-rows': 'ai',
  'thinking-orb': 'ai',
  'tool-call-card': 'ai',
  'tool-chips': 'ai',
  'tool-confirmation': 'ai',
  'voice-clip': 'ai',
  'working-indicator': 'ai',
  // fx (optical/glass/liquid/motion/3d/mockup — matches splitter 6-package partition)
  'base-surface': 'fx',
  'border-beam': 'fx',
  'card-spread': 'fx',
  'carousel-3d': 'fx',
  'corner-overlay': 'fx',
  'crystalized-ball': 'fx',
  'data-mosaic': 'fx',
  'deployment-deck': 'fx',
  'device-mockup': 'fx',
  'distortion-wave': 'fx',
  'flip-book': 'fx',
  'flip-overlay': 'fx',
  'floating': 'fx',
  'flow-light': 'fx',
  'fold-page': 'fx',
  'fusion': 'fx',
  'fusion-surface': 'fx',
  'glass-surface': 'fx',
  'glow-text': 'fx',
  'gradient-ascii': 'fx',
  'gradient-border': 'fx',
  'gradual-blur': 'fx',
  'icon-morph': 'fx',
  'image-generation': 'fx',
  'keyframe-stroke-text': 'fx',
  'liquid': 'fx',
  'metal-fx': 'fx',
  'micro-slats': 'fx',
  'morph': 'fx',
  'motion': 'fx',
  'motion-button': 'fx',
  'motion-control': 'fx',
  'motion-dock': 'fx',
  'motion-form': 'fx',
  'motion-loader': 'fx',
  'motion-text': 'fx',
  'motion-transition': 'fx',
  'neon-text': 'fx',
  'outline-border': 'fx',
  'paper-crumple': 'fx',
  'physics-motion': 'fx',
  'pixel-field': 'fx',
  'prism-glow': 'fx',
  'text-morph': 'fx',
  'text-transformer': 'fx',
  'touch-surface': 'fx',
  'tuff-logo-stroke': 'fx',
  'voice-beam': 'fx',
  'voice-ring': 'fx',
}

const CURATED_DESCRIPTIONS = {
  TxPageShell: 'Top-level page layout frame with header, nav, filters, main content, aside, and footer regions.',
  TxPageHeader: 'Consistent page title, description, breadcrumbs, tabs, and action toolbar band.',
  TxSection: 'Semantic content band defaulting to refraction (degrades cleanly to solid when FX is unregistered) for grouping related UI without nesting cards.',
  TxField: 'Accessible form field wrapper binding label, required indicator, hint, and validation feedback.',
  TxGrid: 'Responsive CSS Grid container with zero-JS layout presets (2up, 3up, 4up, 2-1, 1-2, side-by-side).',
  TxStack: 'Vertical or horizontal flex stack with semantic spacing.',
  TxFlex: 'Flexible layout container with gap, wrap, and alignment controls.',
  TxCard: 'Surface container defaulting to refraction (degrades cleanly to solid with a 1px inset ring when FX is unregistered); inherits overrides from TxSurfaceProvider.',
  TxDivider: 'Hairline separator dividing related content groups.',
  TxButton: 'Canonical action button supporting semantic variants, sizes (sm|md|lg), loading, and progress states.',
  TxIcon: 'Unified icon renderer supporting iconify classes, inline SVG, and color swatches.',
  TxDropdownMenu: 'Accessible anchored dropdown menu with keyboard navigation and pre-close activation feedback.',
  TxContextMenu: 'Pointer/keyboard context menu anchored to the trigger coordinates.',
  TxForm: 'Structured form context providing shared size, validation, and disabled state to descendant fields.',
  TxInput: 'Text, password, email, number, and multiline input with inset ring focus and clear action.',
  TxTextarea: 'Multiline text input with auto-resize and validation status.',
  TxSensitiveInput: 'Secret/API-key input with reveal toggle and one-click copy action.',
  TxSearchInput: 'Dedicated search field with debounced query input and clear button.',
  TxSelect: 'Accessible single/multi select control with searchable option lists.',
  TxCheckbox: 'Semantic checkbox control with indeterminate and label support.',
  TxRadioGroup: 'Mutually exclusive radio group container managing keyboard arrow navigation.',
  TxSwitch: 'Binary toggle switch with accessible labeling and async loading state.',
  TxSlider: 'Range slider control for continuous or stepped numeric input.',
  TxDataTable: 'Feature-rich data table with sorting, column filters, row selection, expansion, and skeleton loading.',
  TxDescriptions: 'Structured key-value metadata grid for detail panels and drawers.',
  TxStatCard: 'Compact KPI/metric card with label, display value, and trend indicator.',
  TxAvatar: 'User/entity avatar supporting image, initials fallback, and presence status.',
  TxBadge: 'Numeric or status counter badge attached to icons or controls.',
  TxTag: 'Compact semantic label chip with outline, soft, and plain variants.',
  TxStatusBadge: 'Semantic status indicator pairing a status dot with an accessible text label.',
  TxKbd: 'Keyboard shortcut keycap display.',
  TxTabs: 'Accessible tabbed view switcher with animated active indicator.',
  TxBreadcrumb: 'Hierarchical navigation breadcrumb trail.',
  TxPagination: 'Page navigation controls for paginated tables and lists.',
  TxSidebarNav: 'Collapsible sidebar navigation tree with grouped sections.',
  TxSteps: 'Multi-step workflow progress indicator.',
  TxAlert: 'Inline feedback banner for info, success, warning, and danger notices.',
  TxModal: 'Teleported modal dialog defaulting to refraction surface (solid fallback when FX is unregistered) with focus trap and guarded close.',
  TxDrawer: 'Slide-over side/bottom panel defaulting to refraction surface (solid fallback when FX is unregistered) with header, body, and footer slots.',
  TxPopover: 'Anchored floating content panel with click/hover trigger and focus management.',
  TxTooltip: 'Accessible hover/focus text hint anchored to a trigger control.',
  TxToastHost: 'Global notification toast viewport host.',
  TxEmptyState: 'Unified empty, no-data, search-empty, error, offline, permission, loading, and guide state component.',
  TxSkeleton: 'Layout-mirroring loading placeholder skeleton.',
  TxSpinner: 'Compact inline loading spinner.',
  TxSurfaceProvider: 'Vue provide/inject surface mode provider. Default is refraction (graceful solid fallback without FX); wrap root with TxSurfaceProvider from @talex-touch/tuffex-fx or override with mode="solid".',
}

/**
 * Hand-verified concise usage examples for key core & provider components.
 */
const CURATED_EXAMPLES = {
  TxPageShell: `<script setup lang="ts">\nimport { TxPageHeader, TxPageShell, TxSection } from '@talex-touch/tuffex'\n</script>\n\n<template>\n  <TxPageShell padded>\n    <template #header>\n      <TxPageHeader title="Projects" description="Manage active deployments." />\n    </template>\n    <TxSection title="Overview" padded>\n      Main content\n    </TxSection>\n  </TxPageShell>\n</template>`,
  TxPageHeader: `<TxPageHeader title="API Keys" description="Create and rotate access tokens." spacing="base">\n  <template #actions>\n    <TxButton variant="primary" size="sm">Create key</TxButton>\n  </template>\n</TxPageHeader>`,
  TxSection: `<TxSection title="General" description="Workspace profile settings." padded>\n  <template #actions>\n    <TxButton variant="secondary" size="sm">Edit</TxButton>\n  </template>\n  Section content\n</TxSection>`,
  TxField: `<TxField label="Display name" for-id="display-name" required hint="Visible to teammates.">\n  <TxInput id="display-name" v-model="name" placeholder="Acme Studio" />\n</TxField>`,
  TxGrid: `<TxGrid variant="2up" gap="md">\n  <TxSection title="Left" padded>Column 1</TxSection>\n  <TxSection title="Right" padded>Column 2</TxSection>\n</TxGrid>`,
  TxCard: `<TxCard shadow="none" size="md">\n  <template #header>Summary</template>\n  Default refraction surface card (gracefully degrades to solid when FX is unregistered).\n</TxCard>`,
  TxButton: `<div class="flex items-center gap-2">\n  <TxButton variant="primary" size="sm">Save</TxButton>\n  <TxButton variant="secondary" size="sm">Cancel</TxButton>\n  <TxButton variant="danger" size="sm">Delete</TxButton>\n</div>`,
  TxInput: `<TxInput v-model="query" placeholder="Search items..." clearable />`,
  TxSelect: `<TxSelect v-model="status" :options="[{ label: 'Active', value: 'active' }, { label: 'Archived', value: 'archived' }]" />`,
  TxDataTable: `<TxDataTable :columns="columns" :data="rows" row-key="id" loading-variant="skeleton" selectable />`,
  TxModal: `<TxModal v-model="open" title="Confirm action" width="440px">\n  Are you sure you want to continue?\n</TxModal>`,
  TxDrawer: `<TxDrawer v-model:visible="open" title="Details" size="480px" direction="right" show-footer>\n  Drawer body\n</TxDrawer>`,
  TxEmptyState: `<TxEmptyState preset="no-data" title="No records yet" description="Create your first entry to get started." size="md" />`,
  TxSurfaceProvider: `<script setup lang="ts">\nimport { TxCard } from '@talex-touch/tuffex'\nimport { TxSurfaceProvider } from '@talex-touch/tuffex-fx'\n</script>\n\n<template>\n  <TxSurfaceProvider mode="refraction">\n    <TxCard>Default refraction surface with registered FX renderer</TxCard>\n  </TxSurfaceProvider>\n</template>`,
}

// ---------------------------------------------------------------------------
// SFC & TypeScript AST Extraction Helpers
// ---------------------------------------------------------------------------

/**
 * Extract `<script>` (setup or normal) and `<template>` blocks from a Vue SFC.
 */
export function extractSfcBlocks(vueSource) {
  const scripts = []
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  for (const match of vueSource.matchAll(scriptRegex)) {
    const attrs = match[1] || ''
    scripts.push({
      setup: /\bsetup\b/i.test(attrs),
      lang: /\blang=["']?tsx?["']?/i.test(attrs) ? 'ts' : 'js',
      content: match[2] || '',
    })
  }

  // Extract outermost <template>...</template>
  let template = ''
  const tplStart = vueSource.search(/<template\b[^>]*>/i)
  if (tplStart !== -1) {
    const openEnd = vueSource.indexOf('>', tplStart)
    const closeIdx = vueSource.lastIndexOf('</template>')
    if (openEnd !== -1 && closeIdx > openEnd)
      template = vueSource.slice(openEnd + 1, closeIdx)
  }

  return { scripts, template }
}

/**
 * Extract `<slot>` names from a Vue `<template>` block.
 */
export function extractSlotsFromTemplate(template) {
  if (!template)
    return []
  const cleaned = template.replace(/<!--[\s\S]*?-->/g, '')
  const slots = new Set()
  const slotTagRegex = /<slot\b([^>]*?)\/?>/gi
  for (const match of cleaned.matchAll(slotTagRegex)) {
    const attrs = match[1] || ''
    const staticName = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs)
    const dynamicName = /(?::|v-bind:)name\s*=\s*["']([^"']+)["']/i.exec(attrs)
    if (staticName)
      slots.add(staticName[1])
    else if (dynamicName)
      slots.add(dynamicName[1].replace(/`/g, '').trim())
    else
      slots.add('default')
  }
  return [...slots].sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)))
}

function getJsDocMeta(node, sourceFile) {
  const jsDocs = node.jsDoc
  if (!Array.isArray(jsDocs) || jsDocs.length === 0)
    return { description: '', defaultTag: undefined, deprecated: false, deprecationMessage: undefined, example: undefined }

  let description = ''
  let defaultTag
  let deprecated = false
  let deprecationMessage
  let example

  for (const doc of jsDocs) {
    if (typeof doc.comment === 'string' && doc.comment.trim())
      description = description ? `${description}\n${doc.comment.trim()}` : doc.comment.trim()
    else if (Array.isArray(doc.comment)) {
      const joined = doc.comment.map(part => part.text ?? '').join('').trim()
      if (joined)
        description = description ? `${description}\n${joined}` : joined
    }

    if (Array.isArray(doc.tags)) {
      for (const tag of doc.tags) {
        const tagName = tag.tagName?.escapedText || tag.tagName?.getText(sourceFile)
        const commentText = typeof tag.comment === 'string'
          ? tag.comment.trim()
          : Array.isArray(tag.comment)
            ? tag.comment.map(p => p.text ?? '').join('').trim()
            : ''
        if (tagName === 'default' && commentText)
          defaultTag = commentText
        else if (tagName === 'deprecated') {
          deprecated = true
          if (commentText)
            deprecationMessage = commentText
        }
        else if (tagName === 'example' && commentText) {
          example = commentText
        }
      }
    }
  }

  return {
    description: collapseWhitespace(description),
    defaultTag,
    deprecated,
    deprecationMessage,
    example,
  }
}

function collapseWhitespace(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

function stripQuotes(raw) {
  const trimmed = raw.trim()
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')))
    return trimmed.slice(1, -1)
  return trimmed
}

function extractStringUnionValues(typeText) {
  if (!typeText)
    return undefined
  // Reject complex object/function types that merely contain string keys
  if (typeText.includes('=>') || typeText.includes('{') || typeText.includes('['))
    return undefined
  const parts = typeText.split('|').map(s => s.trim()).filter(Boolean)
  const literals = []
  for (const part of parts) {
    if ((part.startsWith("'") && part.endsWith("'")) || (part.startsWith('"') && part.endsWith('"'))) {
      const val = part.slice(1, -1)
      if (val !== '')
        literals.push(val)
    }
  }
  return literals.length >= 2 ? [...new Set(literals)] : undefined
}

function resolveTypeText(rawTypeText, typeAliasMap, variantsMap = {}, depth = 0) {
  let cleaned = collapseWhitespace(rawTypeText)
  if (!cleaned || depth > 4)
    return cleaned

  // Expand `keyof typeof TX_*_VARIANTS.group` inline
  cleaned = cleaned.replace(/keyof\s+typeof\s+(TX_[A-Z0-9_]+_VARIANTS)\.([A-Za-z0-9_]+)/g, (match, varName, groupKey) => {
    const opts = variantsMap[varName]?.[groupKey]
    if (Array.isArray(opts) && opts.length > 0)
      return opts.map(v => `'${v}'`).join(' | ')
    return match
  })

  if (KNOWN_CORE_TYPES[cleaned])
    return KNOWN_CORE_TYPES[cleaned]
  if (typeAliasMap.has(cleaned))
    return resolveTypeText(typeAliasMap.get(cleaned), typeAliasMap, variantsMap, depth + 1)
  // Resolve simple union members like `TxSize | number`
  if (cleaned.includes('|') && !cleaned.includes('{') && !cleaned.includes('=>')) {
    const parts = cleaned.split('|').map(p => p.trim()).filter(Boolean)
    let changed = false
    const expanded = parts.map((p) => {
      if (KNOWN_CORE_TYPES[p]) {
        changed = true
        return KNOWN_CORE_TYPES[p]
      }
      if (typeAliasMap.has(p)) {
        changed = true
        return resolveTypeText(typeAliasMap.get(p), typeAliasMap, variantsMap, depth + 1)
      }
      return p
    })
    if (changed)
      return expanded.join(' | ')
  }
  return cleaned
}

function extractObjectLiteralDefaults(expr, sourceFile) {
  const defaults = new Map()
  if (!expr)
    return defaults
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr
  if (!ts.isObjectLiteralExpression(unwrapped))
    return defaults

  for (const prop of unwrapped.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
        ? prop.name.text
        : prop.name.getText(sourceFile)
      let valText = collapseWhitespace(prop.initializer.getText(sourceFile))
      // Unwrap factory arrow functions like `() => []` or `() => ({})`
      if (ts.isArrowFunction(prop.initializer) && prop.initializer.parameters.length === 0) {
        const bodyText = collapseWhitespace(prop.initializer.body.getText(sourceFile))
        valText = bodyText.startsWith('(') && bodyText.endsWith(')')
          ? bodyText.slice(1, -1).trim()
          : bodyText
      }
      if (valText !== 'undefined')
        defaults.set(name, valText)
    }
    else if (ts.isShorthandPropertyAssignment(prop)) {
      defaults.set(prop.name.text, prop.name.text)
    }
  }
  return defaults
}

function extractRuntimePropType(expr, sourceFile) {
  if (!expr)
    return 'unknown'
  if (ts.isAsExpression(expr) && ts.isTypeReferenceNode(expr.type)) {
    const refName = expr.type.typeName.getText(sourceFile)
    if (refName === 'PropType' && expr.type.typeArguments?.length)
      return collapseWhitespace(expr.type.typeArguments[0].getText(sourceFile))
  }
  const raw = collapseWhitespace(expr.getText(sourceFile))
  const constructorMap = {
    String: 'string',
    Number: 'number',
    Boolean: 'boolean',
    Array: 'unknown[]',
    Object: 'Record<string, unknown>',
    Function: '(...args: unknown[]) => unknown',
  }
  return constructorMap[raw] || raw
}

function extractRuntimePropsObject(propsObjExpr, sourceFile, typeAliasMap, variantsMap = {}) {
  if (!propsObjExpr || !ts.isObjectLiteralExpression(propsObjExpr))
    return []
  const result = []
  for (const prop of propsObjExpr.properties) {
    if (!ts.isPropertyAssignment(prop))
      continue
    const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
      ? prop.name.text
      : prop.name.getText(sourceFile)
    if (!name || name.startsWith('_'))
      continue
    const jsDoc = getJsDocMeta(prop, sourceFile)
    let rawType = 'unknown'
    let required = false
    let defVal = jsDoc.defaultTag
    if (ts.isObjectLiteralExpression(prop.initializer)) {
      for (const opt of prop.initializer.properties) {
        if (!ts.isPropertyAssignment(opt))
          continue
        const optKey = ts.isIdentifier(opt.name) || ts.isStringLiteral(opt.name)
          ? opt.name.text
          : opt.name.getText(sourceFile)
        if (optKey === 'type') {
          rawType = extractRuntimePropType(opt.initializer, sourceFile)
        }
        else if (optKey === 'required') {
          required = opt.initializer.getText(sourceFile).trim() === 'true'
        }
        else if (optKey === 'default') {
          let valText = collapseWhitespace(opt.initializer.getText(sourceFile))
          if (ts.isArrowFunction(opt.initializer) && opt.initializer.parameters.length === 0) {
            const bodyText = collapseWhitespace(opt.initializer.body.getText(sourceFile))
            valText = bodyText.startsWith('(') && bodyText.endsWith(')')
              ? bodyText.slice(1, -1).trim()
              : bodyText
          }
          if (KNOWN_CORE_DEFAULTS[valText])
            valText = KNOWN_CORE_DEFAULTS[valText]
          if (valText !== 'undefined')
            defVal = valText
        }
      }
    }
    else {
      rawType = extractRuntimePropType(prop.initializer, sourceFile)
    }
    const resolvedType = resolveTypeText(rawType, typeAliasMap, variantsMap)
    const values = extractStringUnionValues(resolvedType)
    result.push({
      name,
      type: rawType,
      resolvedType: resolvedType !== rawType ? resolvedType : undefined,
      required,
      default: defVal,
      description: jsDoc.description || undefined,
      deprecated: jsDoc.deprecated || undefined,
      deprecationMessage: jsDoc.deprecationMessage,
      values,
    })
  }
  return result
}

function extractDefineComponentProps(parsedFiles, componentName, typeAliasMap, variantsMap) {
  const candidates = []
  for (const { sf } of parsedFiles) {
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.expression.getText(sf) === 'defineComponent' && node.arguments.length > 0) {
        const arg0 = node.arguments[0]
        if (ts.isObjectLiteralExpression(arg0)) {
          let declName = ''
          if (node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name))
            declName = node.parent.name.text
          let compOptName = ''
          let propsExpr = null
          for (const opt of arg0.properties) {
            if (!ts.isPropertyAssignment(opt))
              continue
            const key = ts.isIdentifier(opt.name) || ts.isStringLiteral(opt.name)
              ? opt.name.text
              : opt.name.getText(sf)
            if (key === 'name' && ts.isStringLiteral(opt.initializer))
              compOptName = opt.initializer.text
            else if (key === 'props' && ts.isObjectLiteralExpression(opt.initializer))
              propsExpr = opt.initializer
          }
          if (propsExpr) {
            const matches = !componentName || declName === componentName || compOptName === componentName
            candidates.push({ matches, propsExpr, sf })
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  const chosen = candidates.find(c => c.matches) || candidates[0]
  if (!chosen)
    return []
  return extractRuntimePropsObject(chosen.propsExpr, chosen.sf, typeAliasMap, variantsMap)
}
function extractMembersFromTypeLiteralOrInterface(members, sourceFile, typeAliasMap, variantsMap = {}) {
  const result = []
  for (const member of members) {
    if (!ts.isPropertySignature(member))
      continue
    const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
      ? member.name.text
      : member.name.getText(sourceFile)
    if (!name || name.startsWith('_'))
      continue
    const rawType = member.type ? collapseWhitespace(member.type.getText(sourceFile)) : 'unknown'
    const resolvedType = resolveTypeText(rawType, typeAliasMap, variantsMap)
    const jsDoc = getJsDocMeta(member, sourceFile)
    const values = extractStringUnionValues(resolvedType)
    result.push({
      name,
      type: rawType,
      resolvedType: resolvedType !== rawType ? resolvedType : undefined,
      required: !member.questionToken,
      default: jsDoc.defaultTag,
      description: jsDoc.description || undefined,
      deprecated: jsDoc.deprecated || undefined,
      deprecationMessage: jsDoc.deprecationMessage,
      values,
    })
  }
  return result
}

function extractConstVariantObject(expr, sourceFile) {
  let target = expr
  while (target && (ts.isAsExpression(target) || ts.isSatisfiesExpression(target) || ts.isParenthesizedExpression(target)))
    target = target.expression

  if (target && ts.isCallExpression(target)) {
    const calleeName = target.expression.getText(sourceFile)
    if (calleeName === 'defineTxVariants' && target.arguments.length >= 1) {
      return {
        variants: parseNestedObjectShape(target.arguments[0], sourceFile),
        defaults: target.arguments[1] ? parseFlatObjectValues(target.arguments[1], sourceFile) : undefined,
      }
    }
    if (calleeName === 'Object.freeze' && target.arguments.length >= 1)
      return { variants: parseNestedObjectShape(target.arguments[0], sourceFile), defaults: undefined }
  }

  if (target && ts.isObjectLiteralExpression(target))
    return { variants: parseNestedObjectShape(target, sourceFile), defaults: undefined }

  return null
}

function parseFlatObjectValues(node, sourceFile) {
  let target = node
  while (target && (ts.isAsExpression(target) || ts.isSatisfiesExpression(target) || ts.isParenthesizedExpression(target)))
    target = target.expression
  if (!target || !ts.isObjectLiteralExpression(target))
    return undefined
  const out = {}
  for (const prop of target.properties) {
    if (!ts.isPropertyAssignment(prop))
      continue
    const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
      ? prop.name.text
      : prop.name.getText(sourceFile)
    out[key] = stripQuotes(collapseWhitespace(prop.initializer.getText(sourceFile)))
  }
  return Object.keys(out).length ? out : undefined
}

function parseNestedObjectShape(node, sourceFile) {
  let target = node
  while (target && (ts.isAsExpression(target) || ts.isSatisfiesExpression(target) || ts.isParenthesizedExpression(target)))
    target = target.expression
  if (!target || !ts.isObjectLiteralExpression(target))
    return undefined
  const out = {}
  for (const prop of target.properties) {
    if (!ts.isPropertyAssignment(prop))
      continue
    const groupKey = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
      ? prop.name.text
      : prop.name.getText(sourceFile)
    let val = prop.initializer
    while (val && (ts.isAsExpression(val) || ts.isSatisfiesExpression(val) || ts.isParenthesizedExpression(val)))
      val = val.expression
    if (ts.isObjectLiteralExpression(val)) {
      const optionKeys = []
      for (const opt of val.properties) {
        if (ts.isPropertyAssignment(opt) || ts.isShorthandPropertyAssignment(opt)) {
          const optKey = ts.isIdentifier(opt.name) || ts.isStringLiteral(opt.name)
            ? opt.name.text
            : opt.name.getText(sourceFile)
          optionKeys.push(optKey)
        }
      }
      out[groupKey] = optionKeys
    }
    else if (ts.isArrayLiteralExpression(val)) {
      out[groupKey] = val.elements.map(e => stripQuotes(collapseWhitespace(e.getText(sourceFile))))
    }
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Parse TypeScript sources (component `.ts` files + Vue `<script>` block) to extract
 * props, defaults, emits, slots, `TX_*_VARIANTS` / `TX_*_DEFAULTS`, and JSDoc metadata.
 */
export function parsePropsFromSources({ vueSource = '', tsSources = [], componentName = '' }) {
  const { scripts, template } = extractSfcBlocks(vueSource)
  const typeAliasMap = new Map()
  const interfaceMap = new Map() // name -> { extends: string[], members: [], sourceFile }
  const defineVariantsBindings = new Map() // localConst -> { variants, defaults }
  const variantsMap = {}
  const variantDefaultsMap = {}
  const slotsSet = new Set(extractSlotsFromTemplate(template))
  const emitsSet = new Set()

  const allTsFiles = [
    ...tsSources.map((src, idx) => ({ fileName: `types_${idx}.ts`, text: src, isVueScript: false })),
    ...scripts.map((s, idx) => ({ fileName: `script_${idx}.ts`, text: s.content, isVueScript: true })),
  ]

  // Pass 1: Collect all type aliases, interfaces, defineTxVariants bindings, TX_*_VARIANTS, TX_*_DEFAULTS
  const parsedFiles = allTsFiles.map(({ fileName, text, isVueScript }) => {
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const visit = (node) => {
      if (ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text
        const bodyText = collapseWhitespace(node.type.getText(sf))
        typeAliasMap.set(name, bodyText)
        if (ts.isTypeLiteralNode(node.type)) {
          interfaceMap.set(name, {
            extends: [],
            members: node.type.members,
            sourceFile: sf,
          })
        }
        else if (ts.isIntersectionTypeNode(node.type)) {
          const ext = []
          const members = []
          for (const part of node.type.types) {
            if (ts.isTypeLiteralNode(part))
              members.push(...part.members)
            else if (ts.isTypeReferenceNode(part))
              ext.push(part.typeName.getText(sf))
          }
          interfaceMap.set(name, { extends: ext, members, sourceFile: sf })
        }
      }
      else if (ts.isInterfaceDeclaration(node)) {
        const name = node.name.text
        const ext = []
        if (node.heritageClauses) {
          for (const clause of node.heritageClauses) {
            for (const typeNode of clause.types)
              ext.push(typeNode.expression.getText(sf))
          }
        }
        interfaceMap.set(name, {
          extends: ext,
          members: node.members,
          sourceFile: sf,
        })
      }
      else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name) || !decl.initializer)
            continue
          const varName = decl.name.text
          const init = decl.initializer

          // Track `const fooVariants = defineTxVariants(...)`
          if (ts.isCallExpression(init) && init.expression.getText(sf) === 'defineTxVariants') {
            const parsed = extractConstVariantObject(init, sf)
            if (parsed)
              defineVariantsBindings.set(varName, parsed)
          }

          if (/^TX_[A-Z0-9_]+_VARIANTS$/.test(varName)) {
            if (ts.isPropertyAccessExpression(init) && init.name.text === 'variants') {
              const binding = defineVariantsBindings.get(init.expression.getText(sf))
              if (binding?.variants)
                variantsMap[varName] = binding.variants
            }
            else {
              const parsed = extractConstVariantObject(init, sf)
              if (parsed?.variants) {
                variantsMap[varName] = parsed.variants
                if (parsed.defaults)
                  variantDefaultsMap[varName.replace(/_VARIANTS$/, '_DEFAULTS')] = parsed.defaults
              }
            }
          }
          else if (/^TX_[A-Z0-9_]+_DEFAULTS$/.test(varName)) {
            if (ts.isPropertyAccessExpression(init) && init.name.text === 'defaults') {
              const binding = defineVariantsBindings.get(init.expression.getText(sf))
              if (binding?.defaults)
                variantDefaultsMap[varName] = binding.defaults
            }
            else {
              const flat = parseFlatObjectValues(init, sf)
              if (flat)
                variantDefaultsMap[varName] = flat
            }
          }
          else if (/^TX_[A-Z0-9_]+_VARIANT_DEF$/.test(varName)) {
            const parsed = extractConstVariantObject(init, sf)
            if (parsed?.variants)
              variantsMap[varName] = parsed.variants
            if (parsed?.defaults)
              variantDefaultsMap[varName] = parsed.defaults
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return { sf, isVueScript }
  })

  const collectInterfaceProps = (name, visited = new Set()) => {
    if (!name || visited.has(name))
      return []
    visited.add(name)
    const entry = interfaceMap.get(name)
    if (!entry)
      return []
    const props = []
    for (const parent of entry.extends)
      props.push(...collectInterfaceProps(parent, visited))
    props.push(...extractMembersFromTypeLiteralOrInterface(entry.members, entry.sourceFile, typeAliasMap, variantsMap))
    return props
  }

  let extractedProps = []
  let defaultsMap = new Map()
  let componentDescription = ''
  const componentExample = ''

  // Pass 2: Inspect defineProps / withDefaults / defineEmits / defineSlots in Vue script blocks
  for (const { sf, isVueScript } of parsedFiles) {
    if (!isVueScript)
      continue

    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)

        if (callee === 'withDefaults' && node.arguments.length >= 2) {
          defaultsMap = extractObjectLiteralDefaults(node.arguments[1], sf)
        }
        else if (callee === 'defineProps') {
          if (node.typeArguments && node.typeArguments.length > 0) {
            const typeArg = node.typeArguments[0]
            if (ts.isTypeLiteralNode(typeArg)) {
              extractedProps.push(...extractMembersFromTypeLiteralOrInterface(typeArg.members, sf, typeAliasMap, variantsMap))
            }
            else if (ts.isTypeReferenceNode(typeArg)) {
              const refName = typeArg.typeName.getText(sf)
              extractedProps.push(...collectInterfaceProps(refName))
            }
            else if (ts.isIntersectionTypeNode(typeArg)) {
              for (const part of typeArg.types) {
                if (ts.isTypeLiteralNode(part))
                  extractedProps.push(...extractMembersFromTypeLiteralOrInterface(part.members, sf, typeAliasMap, variantsMap))
                else if (ts.isTypeReferenceNode(part))
                  extractedProps.push(...collectInterfaceProps(part.typeName.getText(sf)))
              }
            }
          }
          else if (node.arguments.length > 0 && ts.isObjectLiteralExpression(node.arguments[0])) {
            // Runtime props object syntax: defineProps({ foo: { type: String, default: 'a' } })
            for (const prop of node.arguments[0].properties) {
              if (!ts.isPropertyAssignment(prop))
                continue
              const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
                ? prop.name.text
                : prop.name.getText(sf)
              let propType = 'unknown'
              let required = false
              let defVal
              if (ts.isObjectLiteralExpression(prop.initializer)) {
                for (const opt of prop.initializer.properties) {
                  if (!ts.isPropertyAssignment(opt))
                    continue
                  const optKey = opt.name.getText(sf)
                  if (optKey === 'type')
                    propType = collapseWhitespace(opt.initializer.getText(sf))
                  else if (optKey === 'required')
                    required = opt.initializer.getText(sf).trim() === 'true'
                  else if (optKey === 'default')
                    defVal = collapseWhitespace(opt.initializer.getText(sf))
                }
              }
              else {
                propType = collapseWhitespace(prop.initializer.getText(sf))
              }
              extractedProps.push({ name, type: propType, required, default: defVal })
            }
          }
        }
        else if (callee === 'defineSlots' && node.typeArguments?.length) {
          const typeArg = node.typeArguments[0]
          if (ts.isTypeLiteralNode(typeArg)) {
            for (const member of typeArg.members) {
              if ((ts.isMethodSignature(member) || ts.isPropertySignature(member)) && member.name) {
                const slotName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
                  ? member.name.text
                  : member.name.getText(sf)
                slotsSet.add(slotName)
              }
            }
          }
        }
        else if (callee === 'defineEmits') {
          if (node.typeArguments?.length) {
            const typeArg = node.typeArguments[0]
            if (ts.isTypeLiteralNode(typeArg)) {
              for (const member of typeArg.members) {
                if (ts.isPropertySignature(member) && member.name) {
                  const evName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
                    ? member.name.text
                    : member.name.getText(sf)
                  emitsSet.add(evName)
                }
                else if (ts.isCallSignatureDeclaration(member) && member.parameters.length > 0) {
                  const firstParam = member.parameters[0]
                  if (firstParam.type && ts.isLiteralTypeNode(firstParam.type) && ts.isStringLiteral(firstParam.type.literal))
                    emitsSet.add(firstParam.type.literal.text)
                }
              }
            }
            else if (ts.isTypeReferenceNode(typeArg)) {
              const refName = typeArg.typeName.getText(sf)
              const iface = interfaceMap.get(refName)
              if (iface) {
                for (const member of iface.members) {
                  if (ts.isPropertySignature(member) && member.name) {
                    const evName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
                      ? member.name.text
                      : member.name.getText(iface.sourceFile)
                    emitsSet.add(evName)
                  }
                  else if (ts.isCallSignatureDeclaration(member) && member.parameters.length > 0) {
                    const firstParam = member.parameters[0]
                    if (firstParam.type && ts.isLiteralTypeNode(firstParam.type) && ts.isStringLiteral(firstParam.type.literal))
                      emitsSet.add(firstParam.type.literal.text)
                  }
                }
              }
            }
          }
          else if (node.arguments.length > 0 && ts.isArrayLiteralExpression(node.arguments[0])) {
            for (const el of node.arguments[0].elements) {
              if (ts.isStringLiteral(el))
                emitsSet.add(el.text)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  // Fallback for non-Vue TypeScript components (e.g. TxSurfaceProvider defined via defineComponent({ props }) or *Props interface)
  if (extractedProps.length === 0) {
    const runtimeProps = extractDefineComponentProps(parsedFiles, componentName, typeAliasMap, variantsMap)
    if (runtimeProps.length > 0) {
      extractedProps = runtimeProps
    }
    else if (componentName) {
      const bare = componentName.replace(/^Tx/, '')
      for (const candidate of [`${componentName}Props`, `${bare}Props`]) {
        if (interfaceMap.has(candidate)) {
          extractedProps = collectInterfaceProps(candidate)
          break
        }
      }
    }
  }

  // Merge defaults and deduplicate props by name (last wins for overrides)
  const dedupedProps = new Map()
  for (const prop of extractedProps) {
    let defaultVal = defaultsMap.has(prop.name) ? defaultsMap.get(prop.name) : prop.default
    if (typeof defaultVal === 'string') {
      const defRef = /^(TX_[A-Z0-9_]+_DEFAULTS)\.([A-Za-z0-9_]+)$/.exec(defaultVal)
      if (defRef && variantDefaultsMap[defRef[1]]?.[defRef[2]] !== undefined)
        defaultVal = `'${variantDefaultsMap[defRef[1]][defRef[2]]}'`
    }
    const cleanProp = {
      name: prop.name,
      type: prop.type,
      required: Boolean(prop.required && defaultVal === undefined),
    }
    if (prop.resolvedType)
      cleanProp.resolvedType = prop.resolvedType
    if (defaultVal !== undefined)
      cleanProp.default = defaultVal
    if (prop.values)
      cleanProp.values = prop.values
    if (prop.description)
      cleanProp.description = prop.description
    if (prop.deprecated)
      cleanProp.deprecated = true
    if (prop.deprecationMessage)
      cleanProp.deprecationMessage = prop.deprecationMessage
    dedupedProps.set(prop.name, cleanProp)
  }

  // Extract component description only from curated list or explicit @component JSDoc / Props interface JSDoc
  if (CURATED_DESCRIPTIONS[componentName]) {
    componentDescription = CURATED_DESCRIPTIONS[componentName]
  }
  else {
    const componentJsDoc = /\/\*\*([\s\S]*?@component[\s\S]*?)\*\//.exec(vueSource)
    if (componentJsDoc) {
      const lines = componentJsDoc[1]
        .split('\n')
        .map(l => l.replace(/^\s*\*\s?/, '').trim())
        .filter(l => l && !l.startsWith('@') && !l.startsWith('```') && !l.startsWith('<'))
      if (lines.length > 0)
        componentDescription = lines.slice(0, 2).join(' ')
    }
    if (!componentDescription && componentName) {
      const bare = componentName.replace(/^Tx/, '')
      for (const { sf, isVueScript } of parsedFiles) {
        if (isVueScript)
          continue
        for (const stmt of sf.statements) {
          if (ts.isInterfaceDeclaration(stmt) && (stmt.name.text === `${componentName}Props` || stmt.name.text === `${bare}Props`)) {
            const doc = getJsDocMeta(stmt, sf)
            if (doc.description)
              componentDescription = doc.description
          }
        }
      }
    }
  }

  return {
    props: [...dedupedProps.values()],
    slots: [...slotsSet].sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b))),
    emits: [...emitsSet].sort(),
    variants: Object.keys(variantsMap).length ? variantsMap : undefined,
    variantDefaults: Object.keys(variantDefaultsMap).length ? variantDefaultsMap : undefined,
    description: componentDescription || undefined,
    example: componentExample || undefined,
  }
}

// ---------------------------------------------------------------------------
// Workspace Component Discovery (Pre-Split & Post-Split)
// ---------------------------------------------------------------------------

function walkFiles(dir, predicate) {
  const results = []
  if (!existsSync(dir))
    return results
  for (const entry of readdirSync(dir).sort()) {
    if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist')
      continue
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory())
      results.push(...walkFiles(full, predicate))
    else if (predicate(full))
      results.push(full)
  }
  return results
}

function findPackageComponentsRoot(pkgDir, candidateRoots) {
  for (const rel of candidateRoots) {
    const abs = join(pkgDir, rel)
    if (!existsSync(abs) || !statSync(abs).isDirectory())
      continue
    const entries = readdirSync(abs)
    const hasComponentDirs = entries.some((entry) => {
      if (SKIP_DIRS.has(entry))
        return false
      const child = join(abs, entry)
      if (!statSync(child).isDirectory())
        return false
      return existsSync(join(child, 'index.ts'))
        || existsSync(join(child, 'src'))
        || readdirSync(child).some(f => f.endsWith('.vue'))
    })
    if (hasComponentDirs)
      return abs
  }
  return null
}

/**
 * Inspect a component directory (`index.ts` + `.vue` + `.ts` files) and return one or more
 * component entries (so multi-component dirs like `dialog/`, `chat/`, `form/` expose each
 * primary `Tx*` component accurately).
 */
function discoverComponentsInDir(compDir, slug, owningSpec, isPostSplit) {
  const vueFiles = walkFiles(compDir, f => f.endsWith('.vue'))
  const tsFiles = walkFiles(compDir, f => f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.endsWith('.test.ts') && !f.endsWith('.spec.ts'))
  const indexPath = join(compDir, 'index.ts')
  const indexSource = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : ''

  // Parse explicit component imports in index.ts: `import Foo from './src/TxBar.vue'`
  const exportedVueEntries = new Map() // absVuePath -> exportedComponentName
  const importMap = new Map() // localIdent -> relativeVuePath
  for (const m of indexSource.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]+\.vue)['"]/g))
    importMap.set(m[1], m[2])

  // Find withInstall(LocalIdent) aliases
  const wrappedMap = new Map() // wrapperIdent -> localIdent
  for (const m of indexSource.matchAll(/const\s+(\w+)(?:\s*:\s*[^=]+)?\s*=\s*withInstall\(\s*(\w+)\s*\)/g))
    wrappedMap.set(m[1], m[2])

  // Find named exports in index.ts
  const exportedIdents = new Set()
  for (const m of indexSource.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim()
      if (!cleaned || cleaned.startsWith('type '))
        continue
      const [local, alias] = cleaned.split(/\s+as\s+/).map(s => s.trim())
      exportedIdents.add(alias || local)
    }
  }

  for (const [localIdent, relVue] of importMap) {
    const absVue = resolve(compDir, relVue)
    if (!existsSync(absVue))
      continue
    const fileStem = basename(absVue, '.vue')
    // Prefer exported `Tx*` name, then file stem if exported, then wrapper name
    let chosenName = fileStem
    if (exportedIdents.has(fileStem))
      chosenName = fileStem
    else if (exportedIdents.has(localIdent))
      chosenName = localIdent
    else {
      for (const [wrapperIdent, targetLocal] of wrappedMap) {
        if (targetLocal === localIdent && exportedIdents.has(wrapperIdent)) {
          chosenName = wrapperIdent
          break
        }
      }
    }
    exportedVueEntries.set(absVue, chosenName)
  }

  // Parse explicit `export { Orig as Alias } from './subpath'` re-export renames in index.ts
  const reexportAliases = new Map() // origName -> aliasName (e.g. TxGrid -> TxChartGrid in charts/index.ts)
  for (const m of indexSource.matchAll(/export\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim()
      if (!cleaned || cleaned.startsWith('type '))
        continue
      const parts = cleaned.split(/\s+as\s+/).map(s => s.trim())
      if (parts.length === 2 && parts[0] !== parts[1])
        reexportAliases.set(parts[0], parts[1])
    }
  }

  // Fallback if index.ts re-exports via `export *` or has no direct .vue imports
  if (exportedVueEntries.size === 0) {
    for (const vuePath of vueFiles) {
      const stem = basename(vuePath, '.vue')
      if (/^(?:Tx|Tuff)[A-Z]/.test(stem)) {
        const publicName = reexportAliases.get(stem) || stem
        exportedVueEntries.set(vuePath, publicName)
      }
    }
  }

  const tsSources = tsFiles
    .filter(f => f !== indexPath)
    .map(f => readFileSync(f, 'utf8'))
  if (indexSource)
    tsSources.push(indexSource)

  const tierInfo = resolveTierAndPackage({ slug, owningSpec, isPostSplit })

  const results = []
  for (const [vuePath, compName] of exportedVueEntries) {
    const vueSource = readFileSync(vuePath, 'utf8')
    const parsed = parsePropsFromSources({
      vueSource,
      tsSources,
      componentName: compName,
    })

    const depInfo = DEPRECATED_COMPONENTS[compName]
    const deprecated = Boolean(depInfo)
    const isCoreRecommended = tierInfo.tier === 'core' && !deprecated && Boolean(CORE_RECOMMENDED_CATEGORIES[compName])
    const isOptionalPrimary = tierInfo.tier !== 'core' && !deprecated && exportedVueEntries.size <= 3
    const category = CORE_RECOMMENDED_CATEGORIES[compName] || inferCategory(slug, tierInfo.tier)

    const aliases = buildAliases(compName, slug)
    const example = CURATED_EXAMPLES[compName] || parsed.example || synthesizeExample(compName, tierInfo.packageName, parsed.props, parsed.slots)

    const entry = {
      name: compName,
      slug,
      package: tierInfo.packageName,
      importPath: tierInfo.importPath,
      tier: tierInfo.tier,
      category,
      recommended: isCoreRecommended || isOptionalPrimary,
      deprecated,
      ...(depInfo ? { replacement: depInfo.replacement, deprecationReason: depInfo.reason } : {}),
      ...(tierInfo.plannedPackage && tierInfo.plannedPackage !== tierInfo.packageName
        ? { plannedPackage: tierInfo.plannedPackage }
        : {}),
      sourcePath: relative(repoRoot, vuePath).replace(/\\/g, '/'),
      ...(parsed.description ? { description: parsed.description } : {}),
      aliases,
      props: parsed.props,
      ...(parsed.variants ? { variants: parsed.variants } : {}),
      ...(parsed.variantDefaults ? { variantDefaults: parsed.variantDefaults } : {}),
      slots: parsed.slots,
      emits: parsed.emits,
      examples: [example],
    }

    results.push(entry)
  }

  return results
}

export function resolveTierAndPackage({ slug, owningSpec, isPostSplit }) {
  // Post-split: physical package ownership is the single source of truth
  if (owningSpec.tier !== 'core') {
    return {
      tier: owningSpec.tier,
      packageName: owningSpec.name,
      importPath: owningSpec.name,
      plannedPackage: owningSpec.name,
    }
  }

  // Inside packages/tuffex: check if pre-split logical tier maps to a Layer 2 package
  const logicalTier = PRE_SPLIT_SLUG_TIER[slug] || 'core'
  if (logicalTier !== 'core' && !isPostSplit) {
    const targetSpec = PACKAGE_SPECS.find(s => s.tier === logicalTier)
    return {
      tier: logicalTier,
      packageName: '@talex-touch/tuffex',
      importPath: '@talex-touch/tuffex',
      plannedPackage: targetSpec?.name || '@talex-touch/tuffex',
    }
  }

  return {
    tier: 'core',
    packageName: '@talex-touch/tuffex',
    importPath: '@talex-touch/tuffex',
    plannedPackage: '@talex-touch/tuffex',
  }
}

function inferCategory(slug, tier) {
  if (tier !== 'core')
    return tier
  if (/page|grid|stack|flex|container|section|layout|splitter|scroll/.test(slug))
    return 'layout'
  if (/input|select|field|form|checkbox|radio|switch|slider|picker|upload|cascader|transfer|rating|scrub|tag-input/.test(slug))
    return 'forms'
  if (/table|tree|description|stat|metric|avatar|badge|tag|timeline|kbd|card|image|markdown/.test(slug))
    return 'data'
  if (/tab|nav|breadcrumb|pagination|step|menu|dropdown/.test(slug))
    return 'navigation'
  if (/modal|drawer|dialog|popover|tooltip|toast|alert|empty|skeleton|spinner|loading|progress|status/.test(slug))
    return 'feedback'
  if (/button|icon|filter|selection/.test(slug))
    return 'actions'
  return 'general'
}

function buildAliases(compName, slug) {
  const aliases = new Set()
  if (compName.startsWith('Tx'))
    aliases.add(compName.slice(2))
  aliases.add(slug)
  // kebab-case of compName
  const kebab = compName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
  aliases.add(kebab)
  aliases.delete(compName)
  return [...aliases].sort()
}

function synthesizeExample(compName, pkgName, props, slots) {
  const attrParts = []
  for (const prop of props.slice(0, 6)) {
    if (prop.deprecated)
      continue
    if (prop.name === 'modelValue') {
      attrParts.push('v-model="value"')
      continue
    }
    if (prop.name === 'visible' && prop.required) {
      attrParts.push('v-model:visible="open"')
      continue
    }
    if (prop.required) {
      if (prop.type === 'string')
        attrParts.push(`${toKebab(prop.name)}="Example"`)
      else if (prop.type === 'boolean')
        attrParts.push(toKebab(prop.name))
      else
        attrParts.push(`:${toKebab(prop.name)}="${prop.name}"`)
    }
    else if (prop.name === 'size' && prop.values?.includes('md')) {
      attrParts.push('size="md"')
    }
    else if (prop.name === 'variant' && prop.values?.length) {
      const preferred = prop.values.find(v => v === 'solid' || v === 'primary') || prop.values[0]
      attrParts.push(`variant="${preferred}"`)
    }
  }

  const attrs = attrParts.length ? ` ${attrParts.join(' ')}` : ''
  const tag = slots.includes('default')
    ? `<${compName}${attrs}>Content</${compName}>`
    : `<${compName}${attrs} />`

  return `import { ${compName} } from '${pkgName}'\n\n// Template:\n${tag}`
}

function toKebab(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

function loadBlocksCatalog() {
  const blocksDir = join(tuffexDir, 'packages', 'blocks')
  const manifestPath = join(blocksDir, 'blocks.json')
  if (!existsSync(manifestPath))
    return []
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return (manifest.blocks || []).map((block) => {
    const files = (block.files || []).map((relFile) => {
      const abs = join(blocksDir, relFile)
      const exists = existsSync(abs)
      const content = exists ? readFileSync(abs, 'utf8') : ''
      const hasStyleBlock = /<style\b/i.test(content)
      return {
        path: relFile,
        lines: exists ? content.split('\n').length : 0,
        hasCustomStyle: hasStyleBlock,
      }
    })
    return {
      ...block,
      filesMeta: files,
    }
  })
}

function discoverSurfaceProviderEntry(isPostSplit) {
  const candidates = [
    { path: join(packagesRoot, 'tuffex-fx', 'src', 'surface-provider.ts'), pkg: '@talex-touch/tuffex-fx', tier: 'fx' },
    { path: join(tuffexDir, 'packages', 'utils', 'surface-provider.ts'), pkg: '@talex-touch/tuffex', tier: 'core' },
  ]
  const found = candidates.find(c => existsSync(c.path))
  if (!found)
    return null

  const source = readFileSync(found.path, 'utf8')
  const parsed = parsePropsFromSources({
    tsSources: [source],
    componentName: 'TxSurfaceProvider',
  })

  const pkgName = isPostSplit && existsSync(join(packagesRoot, 'tuffex-fx', 'package.json'))
    ? '@talex-touch/tuffex-fx'
    : found.pkg

  const defaultMode = "'refraction'"
  const props = parsed.props.length > 0
    ? parsed.props
    : [
        { name: 'mode', type: 'TxSurfaceModeInput', resolvedType: KNOWN_CORE_TYPES.TxSurfaceModeInput, required: false, default: defaultMode, values: [...VOCABULARIES.surfaceMode.core, ...VOCABULARIES.surfaceMode.fx, 'pure', 'flat'], description: 'Surface mode provided to descendant containers.' },
        { name: 'preset', type: 'TxSurfacePreset', resolvedType: KNOWN_CORE_TYPES.TxSurfacePreset, required: false, description: 'Optional surface preset hint.' },
        { name: 'fx', type: 'TxSurfaceFxIntensity | TxSurfaceFxOptions', required: false, description: 'Optional optical FX intensity or configuration.' },
        { name: 'fallbackMode', type: 'TxCoreSurfaceMode', resolvedType: KNOWN_CORE_TYPES.TxCoreSurfaceMode, required: false, values: [...VOCABULARIES.surfaceMode.core], description: 'Core fallback mode when an FX mode is requested without a registered renderer.' },
      ]

  return {
    name: 'TxSurfaceProvider',
    slug: 'surface-provider',
    package: pkgName,
    importPath: pkgName,
    tier: found.tier,
    category: 'surface',
    recommended: true,
    deprecated: false,
    sourcePath: relative(repoRoot, found.path).replace(/\\/g, '/'),
    description: 'Vue provide/inject surface mode provider. Default surface is refraction (auto-degrades cleanly to solid when FX is unregistered); wrap root in <TxSurfaceProvider> from @talex-touch/tuffex-fx to register the optical renderer or pass mode="solid" to override.',
    aliases: ['SurfaceProvider', 'surface-provider'],
    props,
    slots: ['default'],
    emits: [],
    examples: [CURATED_EXAMPLES.TxSurfaceProvider],
  }
}

/**
 * Build the complete AI registry object from workspace sources.
 */
export function buildRegistry() {
  const tuffexPkg = JSON.parse(readFileSync(join(tuffexDir, 'package.json'), 'utf8'))

  // Detect whether split packages physically contain components (post-split vs pre-split)
  const splitPackageRoots = new Map()
  for (const spec of PACKAGE_SPECS) {
    if (spec.tier === 'core')
      continue
    const pkgDir = join(packagesRoot, spec.dirName)
    const root = findPackageComponentsRoot(pkgDir, spec.candidateRoots)
    if (root)
      splitPackageRoots.set(spec.tier, { spec, root, pkgDir })
  }
  const isPostSplit = splitPackageRoots.size > 0

  const byComponentName = new Map()

  // 1. Scan split packages first (post-split physical ownership takes precedence)
  for (const [, { spec, root }] of splitPackageRoots) {
    for (const slug of readdirSync(root).sort()) {
      if (SKIP_DIRS.has(slug))
        continue
      const compDir = join(root, slug)
      if (!statSync(compDir).isDirectory())
        continue
      for (const comp of discoverComponentsInDir(compDir, slug, spec, isPostSplit))
        byComponentName.set(comp.name, comp)
    }
  }

  // 2. Scan primary @talex-touch/tuffex components root
  const coreSpec = PACKAGE_SPECS[0]
  const coreRoot = findPackageComponentsRoot(tuffexDir, coreSpec.candidateRoots)
  if (coreRoot) {
    for (const slug of readdirSync(coreRoot).sort()) {
      if (SKIP_DIRS.has(slug))
        continue
      const compDir = join(coreRoot, slug)
      if (!statSync(compDir).isDirectory())
        continue
      for (const comp of discoverComponentsInDir(compDir, slug, coreSpec, isPostSplit)) {
        if (!byComponentName.has(comp.name))
          byComponentName.set(comp.name, comp)
      }
    }
  }

  // 3. Include TxSurfaceProvider if present
  const surfaceProvider = discoverSurfaceProviderEntry(isPostSplit)
  if (surfaceProvider && !byComponentName.has('TxSurfaceProvider'))
    byComponentName.set('TxSurfaceProvider', surfaceProvider)

  const components = [...byComponentName.values()].sort((a, b) => a.name.localeCompare(b.name))
  const blocks = loadBlocksCatalog()

  // Compute package summaries
  const packages = {}
  for (const spec of PACKAGE_SPECS) {
    const pkgJsonPath = join(packagesRoot, spec.dirName, 'package.json')
    const pkgExists = existsSync(pkgJsonPath)
    const pkgVersion = pkgExists
      ? JSON.parse(readFileSync(pkgJsonPath, 'utf8')).version
      : tuffexPkg.version
    const tierComponents = components.filter(c => c.tier === spec.tier)
    packages[spec.name] = {
      name: spec.name,
      tier: spec.tier,
      layer: spec.layer,
      version: pkgVersion,
      defaultInstall: spec.defaultInstall,
      presentInWorkspace: pkgExists,
      description: spec.description,
      componentCount: tierComponents.length,
      recommendedCount: tierComponents.filter(c => c.recommended && !c.deprecated).length,
    }
  }

  // Build search indices
  const byName = {}
  const byAlias = {}
  const byTier = { core: [], fx: [], ai: [], charts: [], editors: [], terminal: [] }
  const byCategory = {}
  const deprecations = {}

  for (const comp of components) {
    byName[comp.name.toLowerCase()] = comp.name
    for (const alias of comp.aliases) {
      const key = alias.toLowerCase()
      if (!byAlias[key])
        byAlias[key] = comp.name
    }
    if (byTier[comp.tier])
      byTier[comp.tier].push(comp.name)
    if (!byCategory[comp.category])
      byCategory[comp.category] = []
    byCategory[comp.category].push(comp.name)
    if (comp.deprecated) {
      deprecations[comp.name] = {
        replacement: comp.replacement,
        reason: comp.deprecationReason,
      }
    }
  }

  // Ensure every entry in DEPRECATED_COMPONENTS is also in deprecations map
  for (const [legacyName, info] of Object.entries(DEPRECATED_COMPONENTS)) {
    if (!deprecations[legacyName]) {
      deprecations[legacyName] = {
        replacement: info.replacement,
        reason: info.reason,
      }
    }
  }

  const coreRecommended = components.filter(c => c.tier === 'core' && c.recommended && !c.deprecated)

  return {
    schemaVersion: 2,
    library: tuffexPkg.name,
    version: tuffexPkg.version,
    defaultSurface: 'refraction',
    layoutMode: isPostSplit ? 'post-split' : 'pre-split',
    summary: {
      totalComponents: components.length,
      coreRecommended: coreRecommended.length,
      deprecated: components.filter(c => c.deprecated).length,
      blocks: blocks.length,
      byTier: Object.fromEntries(Object.entries(byTier).map(([k, v]) => [k, v.length])),
    },
    packages,
    vocabularies: VOCABULARIES,
    deprecations,
    blocks,
    components,
    search: {
      byName,
      byAlias,
      byTier,
      byCategory,
    },
  }
}

// ---------------------------------------------------------------------------
// Markdown & llms.txt Renderers
// ---------------------------------------------------------------------------

export function renderRegistryMarkdown(registry) {
  const coreRecommended = registry.components.filter(c => c.tier === 'core' && c.recommended && !c.deprecated)
  const categoryOrder = ['layout', 'surface', 'actions', 'forms', 'data', 'navigation', 'feedback']
  const categoryTitles = {
    layout: 'Layout Kit',
    surface: 'Surfaces & Structure',
    actions: 'Actions & Menus',
    forms: 'Forms & Inputs',
    data: 'Data Display',
    navigation: 'Navigation',
    feedback: 'Feedback & Overlays',
  }

  const lines = [
    '# TuffEx AI Component Registry (Core Quick Reference)',
    '',
    `> Library: \`${registry.library}\` v${registry.version} | Default Surface: \`refraction\` | Core Recommended: ${coreRecommended.length} | Total Indexed: ${registry.summary.totalComponents}`,
    '',
    '## Core Rules',
    '',
    '- **Default surface is `refraction`**: all surface containers default to `refraction` and degrade cleanly to semantic `solid` (`fallbackMode: \'solid\'`) when `@talex-touch/tuffex-fx` is not registered.',
    '- **Live optical refraction**: call `registerTuffexFxSurface()` or wrap the app root in `<TxSurfaceProvider mode="refraction">` from `@talex-touch/tuffex-fx`; pass `surface="solid"` or `<TxSurfaceProvider mode="solid">` when an opaque surface is required.',
    '- **Canonical vocabularies**:',
    `  - \`TxSize\`: \`${registry.vocabularies.size.canonical.join(' | ')}\` (never \`small | medium | large | default | xlarge\`)`,
    `  - \`TxTone\`: \`${registry.vocabularies.tone.canonical.join(' | ')}\``,
    `  - \`TxVariant\`: \`${registry.vocabularies.variant.canonical.join(' | ')}\``,
    `  - \`TxValidationState\`: \`${registry.vocabularies.validationState.canonical.join(' | ')}\``,
    '- **Zero custom CSS**: compose pages with `TxPageShell`, `TxPageHeader`, `TxSection`, `TxField`, `TxGrid` + `presetTuffex()` semantic UnoCSS utilities (`bg-tx-*`, `text-tx-*`, `border-tx-*`, `ring-tx-*`). Never use `dark:` prefixes or raw Tailwind colors.',
    '- **Never nest `TxCard` inside `TxCard`**: group content with `TxSection` and whitespace.',
    '- **Inspect full props on demand**: run `npx tuffex doc <ComponentName>` or `npx tuffex ls --tier <core|fx|ai|charts|editors|terminal|all>`.',
    '',
    '## Modular Packages',
    '',
    '| Package | Tier | Layer | Components | Purpose |',
    '| --- | --- | --- | --- | --- |',
  ]

  for (const pkg of Object.values(registry.packages)) {
    lines.push(`| \`${pkg.name}\` | \`${pkg.tier}\` | L${pkg.layer} | ${pkg.componentCount} | ${pkg.description} |`)
  }

  lines.push('', '## Core Recommended Components', '')

  for (const cat of categoryOrder) {
    const items = coreRecommended.filter(c => c.category === cat)
    if (items.length === 0)
      continue
    lines.push(`### ${categoryTitles[cat] || cat}`, '')
    lines.push('| Component | Key Props | Slots |')
    lines.push('| --- | --- | --- |')
    for (const comp of items) {
      const keyProps = comp.props
        .filter(p => !p.deprecated)
        .slice(0, 6)
        .map(p => `\`${p.name}\`${p.values ? ` (${p.values.slice(0, 4).join('\\|')}${p.values.length > 4 ? '\\|…' : ''})` : ''}`)
        .join(', ') || '—'
      const slots = comp.slots.length ? comp.slots.slice(0, 5).map(s => `\`${s}\``).join(', ') : '—'
      lines.push(`| \`${comp.name}\` | ${keyProps} | ${slots} |`)
    }
    lines.push('')
  }

  if (registry.blocks.length > 0) {
    lines.push('## Copy-Paste Layout Blocks (`npx tuffex add <block>`)', '')
    lines.push('| Block | File | Description |')
    lines.push('| --- | --- | --- |')
    for (const block of registry.blocks)
      lines.push(`| \`${block.name}\` | \`${block.entry}\` | ${block.description} |`)
    lines.push('')
  }

  lines.push('## Deprecated Components (Do Not Use)', '')
  lines.push('| Deprecated | Use Instead | Reason |')
  lines.push('| --- | --- | --- |')
  for (const [legacy, info] of Object.entries(registry.deprecations).sort((a, b) => a[0].localeCompare(b[0])))
    lines.push(`| \`${legacy}\` | \`${info.replacement}\` | ${info.reason} |`)
  lines.push('')

  return lines.join('\n')
}

export function renderLlmsTxt(registry) {
  const coreRecommended = registry.components.filter(c => c.tier === 'core' && c.recommended && !c.deprecated)
  const lines = [
    '# TuffEx',
    '',
    `> TuffEx v${registry.version} is a modular Vue 3 UI component library with semantic \`--tx-*\` design tokens, default \`refraction\` surfaces (with automatic \`solid\` fallback when \`@talex-touch/tuffex-fx\` is unregistered), and a zero-CSS Layout Kit.`,
    '',
    '## Key Architectural Rules',
    '',
    '- Default surface is `refraction` (with graceful semantic `solid` fallback when `@talex-touch/tuffex-fx` is unregistered). Register the optical renderer via `registerTuffexFxSurface()` or `<TxSurfaceProvider mode="refraction">` from `@talex-touch/tuffex-fx`.',
    '- Use canonical vocabularies: `TxSize` (`xs | sm | md | lg`), `TxTone` (`neutral | primary | success | warning | danger | info`), `TxVariant` (`solid | soft | outline | ghost`), `TxValidationState` (`default | error | warning | success`).',
    '- Use semantic UnoCSS utilities from `presetTuffex()` (`bg-tx-*`, `text-tx-*`, `border-tx-*`, `ring-tx-*`). Avoid primitive color palettes, hex literals, and `dark:` prefixes.',
    '- Never nest `<TxCard>` inside `<TxCard>`; group content with `<TxSection>`.',
    '',
    '## Packages',
    '',
  ]

  for (const pkg of Object.values(registry.packages))
    lines.push(`- \`${pkg.name}\` (${pkg.tier}, ${pkg.componentCount} components): ${pkg.description}`)

  lines.push(
    '',
    '## Machine-Readable Registry & CLI',
    '',
    '- [Full Component Registry JSON](/api/component-registry.json): Versioned schema with props, defaults, variants, slots, deprecations, blocks, and search indices.',
    '- `npx tuffex ls [--tier core|fx|ai|charts|editors|terminal|all] [--json]` — List components (defaults to the curated core tier).',
    '- `npx tuffex doc <ComponentName> [--json]` — Inspect exact import path, props, variants, slots, deprecation warnings, and examples.',
    '- `npx tuffex blocks` — List zero-CSS copy-paste layout blocks.',
    '- `npx tuffex add <block-name> [--dir src/components/tuffex-blocks]` — Copy a layout block into your project.',
    '',
    `## Core Recommended Components (${coreRecommended.length})`,
    '',
    coreRecommended.map(c => `- \`${c.name}\` (${c.category}) — \`import { ${c.name} } from '${c.importPath}'\``).join('\n'),
    '',
    '## Copy-Paste Layout Blocks',
    '',
    ...registry.blocks.map(b => `- \`${b.name}\` (\`${b.entry}\`): ${b.description}`),
    '',
  )

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Self-Test
// ---------------------------------------------------------------------------

function runSelfTest() {
  const failures = []
  const assert = (cond, label, detail = '') => {
    if (!cond)
      failures.push(`${label}${detail ? `: ${detail}` : ''}`)
  }

  // Case 1: inline defineProps + withDefaults + slots + emits
  const sfc1 = `
<script setup lang="ts">
const props = withDefaults(defineProps<{
  /** Primary title */
  title: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  disabled?: boolean
}>(), {
  size: 'md',
  disabled: false,
})
const emit = defineEmits<{ save: [value: string]; 'update:modelValue': [val: string] }>()
</script>
<template>
  <div>
    <slot name="header" />
    <slot />
    <!-- <slot name="commented-out" /> -->
  </div>
</template>
`
  const r1 = parsePropsFromSources({ vueSource: sfc1, tsSources: [], componentName: 'TxDemo' })
  assert(r1.props.length === 3, 'inline defineProps count', `got ${r1.props.length}`)
  assert(r1.props.find(p => p.name === 'title')?.required === true, 'required prop detected')
  assert(r1.props.find(p => p.name === 'size')?.default === "'md'", 'withDefaults extracted')
  assert(JSON.stringify(r1.props.find(p => p.name === 'size')?.values) === JSON.stringify(['xs', 'sm', 'md', 'lg']), 'union values extracted')
  assert(JSON.stringify(r1.slots) === JSON.stringify(['default', 'header']), 'template slots ignore comments', JSON.stringify(r1.slots))
  assert(r1.emits.includes('save') && r1.emits.includes('update:modelValue'), 'defineEmits extracted', JSON.stringify(r1.emits))

  // Case 2: external types.ts interface inheritance + defineTxVariants indirect binding + keyof typeof
  const ts2 = `
export type DemoSurface = 'solid' | 'elevated'
export interface BaseProps {
  /** @default 'solid' */
  surface?: DemoSurface
}
const demoVariantDef = defineTxVariants({
  size: { sm: { classes: 'tx-demo--sm' }, md: { classes: 'tx-demo--md' } },
  padding: { none: { classes: 'tx-demo--p0' }, md: { classes: 'tx-demo--pmd' } },
}, { size: 'md', padding: 'md' })
export const TX_DEMO_VARIANTS = demoVariantDef.variants
export const TX_DEMO_DEFAULTS = demoVariantDef.defaults
export type DemoPadding = keyof typeof TX_DEMO_VARIANTS.padding
export interface CardDemoProps extends BaseProps {
  size?: TxSize
  padding?: DemoPadding
  /** @deprecated Use surface instead */
  legacyBg?: string
}
`
  const sfc2 = `
<script setup lang="ts">
import type { CardDemoProps } from './types'
withDefaults(defineProps<CardDemoProps>(), { padding: TX_DEMO_DEFAULTS.padding })
</script>
<template><slot /><slot name="footer" /></template>
`
  const r2 = parsePropsFromSources({ vueSource: sfc2, tsSources: [ts2], componentName: 'TxCardDemo' })
  assert(r2.props.length === 4, 'extended interface props count', `got ${r2.props.length}`)
  assert(r2.props.find(p => p.name === 'surface')?.default === "'solid'", 'JSDoc @default extracted')
  assert(r2.props.find(p => p.name === 'padding')?.default === "'md'", 'TX_*_DEFAULTS reference resolved')
  assert(JSON.stringify(r2.props.find(p => p.name === 'padding')?.values) === JSON.stringify(['none', 'md']), 'keyof typeof TX_*_VARIANTS resolved')
  assert(JSON.stringify(r2.props.find(p => p.name === 'size')?.values) === JSON.stringify(['xs', 'sm', 'md', 'lg']), 'TxSize core alias resolved')
  assert(r2.props.find(p => p.name === 'legacyBg')?.deprecated === true, 'JSDoc @deprecated extracted')
  assert(JSON.stringify(r2.variants?.TX_DEMO_VARIANTS?.size) === JSON.stringify(['sm', 'md']), 'TX_*_VARIANTS extracted')
  assert(r2.variantDefaults?.TX_DEMO_DEFAULTS?.size === 'md', 'TX_*_DEFAULTS extracted')

  // Case 3: pre-split vs post-split tier/package resolution
  const fxPre = resolveTierAndPackage({ slug: 'glass-surface', owningSpec: PACKAGE_SPECS[0], isPostSplit: false })
  assert(fxPre.tier === 'fx' && fxPre.packageName === '@talex-touch/tuffex' && fxPre.plannedPackage === '@talex-touch/tuffex-fx', 'pre-split fx tier resolution')
  const fxPost = resolveTierAndPackage({ slug: 'glass-surface', owningSpec: PACKAGE_SPECS[1], isPostSplit: true })
  assert(fxPost.tier === 'fx' && fxPost.packageName === '@talex-touch/tuffex-fx', 'post-split fx package resolution')
  const corePost = resolveTierAndPackage({ slug: 'button', owningSpec: PACKAGE_SPECS[0], isPostSplit: true })
  assert(corePost.tier === 'core' && corePost.packageName === '@talex-touch/tuffex', 'core resolution')

  // Case 4: defineComponent({ props }) runtime props + PropType<...> extraction
  const runtimeTs = `
export const TxSurfaceProvider = defineComponent({
  name: 'TxFxSurfaceProvider',
  props: {
    mode: {
      type: String as PropType<TxSurfaceModeInput>,
      default: 'refraction',
    },
    preset: {
      type: String as PropType<TxSurfacePreset>,
      default: undefined,
    },
    fx: {
      type: [String, Object] as PropType<TxSurfaceFxIntensity | TxSurfaceFxOptions>,
      default: undefined,
    },
    fallbackMode: {
      type: String as PropType<TxCoreSurfaceMode>,
      default: undefined,
    },
  },
})
`
  const r4 = parsePropsFromSources({ tsSources: [runtimeTs], componentName: 'TxSurfaceProvider' })
  assert(r4.props.length === 4, 'defineComponent runtime props count', `got ${r4.props.length}`)
  assert(r4.props.find(p => p.name === 'mode')?.default === "'refraction'", 'defineComponent mode default extracted')
  assert(r4.props.find(p => p.name === 'mode')?.type === 'TxSurfaceModeInput', 'PropType<T> unwrapped')
  assert(Boolean(r4.props.find(p => p.name === 'fallbackMode')), 'fallbackMode prop extracted')
  assert(JSON.stringify(r4.props.find(p => p.name === 'fallbackMode')?.values) === JSON.stringify(['solid', 'elevated', 'recessed', 'plain', 'mask']), 'TxCoreSurfaceMode values resolved')

  // Case 5: deprecation catalog coverage
  for (const name of ['TxBlowDialog', 'TxBottomDialog', 'TxPopperDialog', 'TxFlatSelect', 'TxFlatDropdown', 'TxBlankSlate', 'TxNoData']) {
    assert(Boolean(DEPRECATED_COMPONENTS[name]?.replacement), `deprecation mapped for ${name}`)
  }

  if (failures.length > 0) {
    console.error(`generate-ai-registry self-test FAILED (${failures.length} failures):`)
    for (const f of failures)
      console.error(`  - ${f}`)
    return 1
  }

  console.log('generate-ai-registry self-test: PASS')
  return 0
}

// ---------------------------------------------------------------------------
// CLI Entry
// ---------------------------------------------------------------------------

function generateArtifacts({ check = false } = {}) {
  const registry = buildRegistry()
  const outputs = [
    { path: OUTPUT_PATHS.registryJson, content: `${JSON.stringify(registry, null, 2)}\n` },
    { path: OUTPUT_PATHS.docsRegistryJson, content: `${JSON.stringify(registry, null, 2)}\n` },
    { path: OUTPUT_PATHS.registryMd, content: renderRegistryMarkdown(registry) },
    { path: OUTPUT_PATHS.llmsTxt, content: renderLlmsTxt(registry) },
  ]

  if (check) {
    const stale = []
    for (const { path, content } of outputs) {
      if (!existsSync(path) || readFileSync(path, 'utf8') !== content)
        stale.push(relative(repoRoot, path))
    }
    if (stale.length > 0) {
      console.error('AI registry artifacts are out of date:')
      for (const file of stale)
        console.error(`  - ${file}`)
      console.error('Run: node packages/tuffex/scripts/generate-ai-registry.mjs')
      return 1
    }
    console.log(
      `AI registry check: PASS (${registry.summary.totalComponents} components, ${registry.summary.coreRecommended} core recommended, ${registry.summary.blocks} blocks, mode=${registry.layoutMode})`,
    )
    return 0
  }

  for (const { path, content } of outputs) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content, 'utf8')
  }

  console.log(
    `Generated AI registry (${registry.summary.totalComponents} components, ${registry.summary.coreRecommended} core recommended, ${registry.summary.deprecated} deprecated, ${registry.summary.blocks} blocks, mode=${registry.layoutMode}):`,
  )
  for (const { path } of outputs)
    console.log(`  - ${relative(repoRoot, path)}`)
  return 0
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  if (process.argv.includes('--self-test'))
    process.exit(runSelfTest())
  process.exit(generateArtifacts({ check: process.argv.includes('--check') }))
}
