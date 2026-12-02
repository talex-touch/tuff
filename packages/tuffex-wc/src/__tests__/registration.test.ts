import { describe, expect, it } from 'vitest'
import {
  ALL_TUFFEX_ELEMENT_BUNDLES,
  defineTxButton,
  defineTxDataTable,
  defineTxModal,
  defineTxPromptBar,
  defineTxStreamMarkdown,
  defineTxSurfaceIcon,
  defineTxSurfaceMenu,
  NATIVE_ELEMENT_PROP_KEYS,
  registerTuffexElements,
  WC_ELEMENT_TAGS,
  WC_ELEMENTS_MANIFEST,
  WC_READY_COMPONENT_IDS,
} from '../index'

const LOCKED_BASE_IDS = [
  // Tier A (18)
  'button',
  'badge',
  'tag',
  'avatar',
  'spinner',
  'divider',
  'alert',
  'card',
  'kbd',
  'progress',
  'progress-bar',
  'skeleton',
  'switch',
  'status-badge',
  'status-hint',
  'dot-indicator',
  'empty',
  'stat-card',
  // Tier B (12)
  'input',
  'textarea',
  'checkbox',
  'radio',
  'slider',
  'tabs',
  'collapse',
  'tooltip',
  'popover',
  'dialog',
  'drawer',
  'select',
  // Tier C (2: markdown-view is Base Suite, stream-text is AI Suite)
  'stream-text',
  'markdown-view',
  // Base Pack A (36)
  'container',
  'flex',
  'grid',
  'grid-layout',
  'stack',
  'splitter',
  'scroll',
  'group-block',
  'card-item',
  'layout-skeleton',
  'text',
  'icon',
  'icon-chip',
  'surface-icon',
  'cell-link',
  'blank-slate',
  'empty-state',
  'error-state',
  'guide-state',
  'loading-state',
  'no-data',
  'no-selection',
  'offline-state',
  'permission-state',
  'search-empty',
  'breadcrumb',
  'nav-bar',
  'sidebar-nav',
  'tab-bar',
  'pagination',
  'steps',
  'loading-overlay',
  'modal',
  'toast',
  'toast-panel',
  'timeline',
  // Base Pack B (34)
  'number-input',
  'search-input',
  'sensitive-input',
  'tag-input',
  'scrub-field',
  'segmented-slider',
  'rating',
  'filter-chips',
  'flat-radio',
  'flat-select',
  'search-select',
  'cascader',
  'tree',
  'tree-select',
  'date-picker',
  'picker',
  'form',
  'modal-form',
  'drawer-form',
  'steps-form',
  'context-menu',
  'dropdown-menu',
  'flat-dropdown',
  'surface-menu',
  'selection-actions',
  'data-table',
  'descriptions',
  'sortable-list',
  'transfer',
  'file-uploader',
  'image-uploader',
  'image-gallery',
  'image-preview',
  'icon-picker',
] as const

const LOCKED_PRO_IDS = [
  // Pro tier A (21)
  'allocation-bar',
  'base-surface',
  'border-beam',
  'corner-overlay',
  'edge-fade-mask',
  'flow-light',
  'glow-text',
  'gradient-border',
  'gradual-blur',
  'keyframe-stroke-text',
  'metric-card',
  'motion-loader',
  'motion-metric',
  'motion-text',
  'neon-text',
  'outline-border',
  'prism-glow',
  'signal-meter',
  'spark-chart',
  'tuff-logo-stroke',
  'version-capsule',
  // Pro tier B (4)
  'device-mockup',
  'motion-button',
  'motion-control',
  'motion-dock',
  // Pro tier C (23)
  'card-spread',
  'carousel-3d',
  'crystalized-ball',
  'data-mosaic',
  'deployment-deck',
  'flip-book',
  'fold-page',
  'fusion',
  'fusion-surface',
  'glass-surface',
  'gradient-ascii',
  'icon-morph',
  'image-generation',
  'liquid',
  'metal-fx',
  'micro-slats',
  'paper-crumple',
  'pixel-field',
  'text-morph',
  'text-transformer',
  'touch-surface',
  'voice-beam',
  'voice-ring',
  // Pro tier D (21: JSON/property configuration + Light DOM slots)
  'auto-sizer',
  'base-anchor',
  'charts',
  'code-editor',
  'command-palette',
  'diff-table',
  'distortion-wave',
  'flip-overlay',
  'floating',
  'markdown-editor',
  'morph',
  'motion',
  'motion-form',
  'motion-transition',
  'physics-motion',
  'resize-box',
  'search-panel',
  'stagger',
  'terminal',
  'transition',
  'virtual-list',
] as const

const LOCKED_AI_IDS = [
  // AI tier A (8)
  'bot-avatar',
  'context-indicator',
  'inline-citation',
  'matrix-loader',
  'miko',
  'mode-chip',
  'thinking-orb',
  'working-indicator',
  // AI tier B (18)
  'approval-card',
  'attachment-tray',
  'chain-of-thought',
  'choice-card',
  'context-cards',
  'fine-tune-card',
  'insight-cards',
  'message-actions',
  'prompt-bar',
  'reasoning-disclosure',
  'recommendation-card',
  'sources',
  'suggestion-chips',
  'task-rows',
  'tool-call-card',
  'tool-chips',
  'tool-confirmation',
  'voice-clip',
  // AI tier C (1)
  'code-stream',
  // AI tier D (9)
  'agent-screen',
  'agent-trace',
  'agents',
  'ai-elements',
  'chat',
  'conversation-stream',
  'flowchart',
  'stream-element',
  'stream-markdown',
] as const

const LOCKED_IDS = [...LOCKED_BASE_IDS, ...LOCKED_PRO_IDS, ...LOCKED_AI_IDS]

describe('registerTuffexElements & WC_ELEMENTS_MANIFEST (207 modules / 271 tags)', () => {
  it('locks the exact 207 component IDs (101 Base Suite + stream-text + 69 Pro Suite + 36 AI Suite) in WC_ELEMENTS_MANIFEST', () => {
    expect(WC_READY_COMPONENT_IDS).toHaveLength(207)
    expect([...WC_READY_COMPONENT_IDS].sort()).toEqual([...LOCKED_IDS].sort())

    for (const id of LOCKED_IDS) {
      const entry = WC_ELEMENTS_MANIFEST[id]
      expect(entry, `Missing manifest entry for ${id}`).toBeDefined()
      expect(entry.id).toBe(id)
      expect(entry.status).toBe('ready')
      expect(entry.tag).toMatch(/^tx-/)
      expect(entry.sampleHtml).toContain(`<${entry.tag}`)
    }
  })

  it('registers all 271 custom element tags cleanly and idempotently', () => {
    expect(ALL_TUFFEX_ELEMENT_BUNDLES).toHaveLength(271)
    expect(WC_ELEMENT_TAGS).toHaveLength(271)

    const bundleTags = ALL_TUFFEX_ELEMENT_BUNDLES.map(b => b.tag).sort()
    expect(bundleTags).toEqual([...WC_ELEMENT_TAGS].sort())

    const first = registerTuffexElements()
    expect(Object.keys(first)).toHaveLength(271)

    for (const tag of WC_ELEMENT_TAGS) {
      const ctor = customElements.get(tag)
      expect(ctor, `Expected ${tag} to be registered`).toBeDefined()
      expect(first[tag]).toBe(ctor)
    }

    // Re-running registration must be completely idempotent and never throw
    const second = registerTuffexElements()
    expect(Object.keys(second)).toHaveLength(271)
    for (const tag of WC_ELEMENT_TAGS) {
      expect(second[tag]).toBe(first[tag])
    }

    // Individual defineTx* calls are also idempotent
    expect(defineTxButton()).toBe(first['tx-button'])
    expect(defineTxModal()).toBe(first['tx-modal'])
    expect(defineTxDataTable()).toBe(first['tx-data-table'])
    expect(defineTxPromptBar()).toBe(first['tx-prompt-bar'])
    expect(defineTxStreamMarkdown()).toBe(first['tx-stream-markdown'])
    expect(defineTxSurfaceIcon()).toBe(first['tx-surface-icon'])
    expect(defineTxSurfaceMenu()).toBe(first['tx-surface-menu'])
  })

  it('guards every single registered bundle against colliding with all HTMLElement.prototype properties', () => {
    expect(NATIVE_ELEMENT_PROP_KEYS.size).toBeGreaterThanOrEqual(323)

    for (const bundle of ALL_TUFFEX_ELEMENT_BUNDLES) {
      const rawProps = Object.keys((bundle.ElementClass.def?.props ?? {}) as Record<string, unknown>)
      for (const propKey of rawProps) {
        expect(
          NATIVE_ELEMENT_PROP_KEYS.has(propKey),
          `${bundle.tag} prop "${propKey}" collides with NATIVE_ELEMENT_PROP_KEYS`,
        ).toBe(false)
        expect(
          propKey in HTMLElement.prototype,
          `${bundle.tag} prop "${propKey}" collides with HTMLElement.prototype`,
        ).toBe(false)
      }
    }
  })

  it('supports custom tag prefix and include/exclude filters', () => {
    const subset = registerTuffexElements({
      prefix: 'demo',
      include: ['tx-button', 'tx-kbd', 'tx-data-table'],
    })

    expect(Object.keys(subset)).toEqual(['demo-button', 'demo-kbd', 'demo-data-table'])
    expect(customElements.get('demo-button')).toBeDefined()
    expect(customElements.get('demo-kbd')).toBeDefined()
    expect(customElements.get('demo-data-table')).toBeDefined()
    expect(customElements.get('demo-card')).toBeUndefined()
  })
})
