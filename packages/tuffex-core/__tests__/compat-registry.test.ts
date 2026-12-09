import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BASE_READY_IDS,
  COMPAT_MAP,
  COMPAT_REGISTRY,
  getCompatByCategory,
  getCompatEntry,
  getCompatSummary,
  PHASE_1_READY_IDS,
  READY_COMPONENT_IDS,
} from '../src/compat-registry'

const here = dirname(fileURLToPath(import.meta.url))
const packagesRoot = resolve(here, '../..')

const MODULAR_BARRELS = [
  resolve(packagesRoot, 'tuffex/packages/components/src/components.ts'),
  resolve(packagesRoot, 'tuffex-fx/src/components.ts'),
  resolve(packagesRoot, 'tuffex-ai/src/components.ts'),
  resolve(packagesRoot, 'tuffex-charts/src/components.ts'),
  resolve(packagesRoot, 'tuffex-editors/src/components.ts'),
  resolve(packagesRoot, 'tuffex-terminal/src/components.ts'),
] as const

const LAYER1_LAYOUT_KIT_IDS = new Set([
  'field',
  'page-header',
  'page-shell',
  'section',
])

const LAYER1_PROMOTED_PRO_IDS = new Set([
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

function extractExportedModules(filePath: string, prefix = './'): string[] {
  const source = readFileSync(filePath, 'utf-8')
  const re = new RegExp(`export \\* from ['"]${prefix.replaceAll('.', '\\.')}([^/]+)/index['"]`, 'g')
  return Array.from(source.matchAll(re), m => m[1]!)
}

const BASE_TIER_D_IDS = [
  'data-table',
  'form',
  'modal-form',
  'drawer-form',
  'steps-form',
  'tree',
  'tree-select',
  'cascader',
  'transfer',
  'sortable-list',
  'context-menu',
  'dropdown-menu',
  'flat-dropdown',
  'selection-actions',
] as const

const AI_TIER_D_IDS = [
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

describe('compat-registry Single Source of Truth', () => {
  const layer1Ids = extractExportedModules(MODULAR_BARRELS[0])
  const fxIds = extractExportedModules(MODULAR_BARRELS[1])
  const aiList = extractExportedModules(MODULAR_BARRELS[2])
  const chartsIds = extractExportedModules(MODULAR_BARRELS[3])
  const editorsIds = extractExportedModules(MODULAR_BARRELS[4])
  const terminalIds = extractExportedModules(MODULAR_BARRELS[5])

  const allModularIds = [...layer1Ids, ...fxIds, ...aiList, ...chartsIds, ...editorsIds, ...terminalIds]
  const componentIds = allModularIds.filter(id => !LAYER1_LAYOUT_KIT_IDS.has(id))
  const baseIds = new Set(layer1Ids.filter(id => !LAYER1_LAYOUT_KIT_IDS.has(id) && !LAYER1_PROMOTED_PRO_IDS.has(id)))
  const proIds = new Set([...LAYER1_PROMOTED_PRO_IDS, ...fxIds, ...chartsIds, ...editorsIds, ...terminalIds])
  const aiIds = new Set(aiList)

  it('covers every multi-framework module exported across all 6 modular TuffEx packages with zero drift', () => {
    expect(allModularIds).toHaveLength(211)
    expect(componentIds).toHaveLength(207)
    expect(COMPAT_REGISTRY).toHaveLength(componentIds.length)
    expect(COMPAT_MAP.size).toBe(componentIds.length)

    const lifecycle = JSON.parse(readFileSync(resolve(packagesRoot, 'tuffex/components-lifecycle.json'), 'utf-8')) as {
      components: Record<string, { package?: string }>
    }
    expect(Object.keys(lifecycle.components).sort()).toEqual([...allModularIds].sort())

    const registryIds = COMPAT_REGISTRY.map(entry => entry.id)
    const missing = componentIds.filter(id => !COMPAT_MAP.has(id))
    const extra = registryIds.filter(id => !componentIds.includes(id))

    expect(missing).toEqual([])
    expect(extra).toEqual([])
  })

  it('matches TuffEx base/pro/ai suite taxonomy exactly', () => {
    expect(baseIds.size).toBe(101)
    expect(proIds.size).toBe(69)
    expect(aiIds.size).toBe(37)

    for (const entry of COMPAT_REGISTRY) {
      const expectedCategory = baseIds.has(entry.id)
        ? 'base'
        : proIds.has(entry.id)
          ? 'pro'
          : aiIds.has(entry.id)
            ? 'ai'
            : null
      expect(expectedCategory, `category for ${entry.id}`).not.toBeNull()
      expect(entry.category, `category mismatch for ${entry.id}`).toBe(expectedCategory)
      expect(entry.vue).toBe('ready')
    }
  })

  it('achieves 207/207 Vue, React, and Web Components parity across Base (101), Pro (69), and AI (37) suites', () => {
    const baseEntries = getCompatByCategory('base')
    const proEntries = getCompatByCategory('pro')
    const aiEntries = getCompatByCategory('ai')

    expect(baseEntries).toHaveLength(101)
    expect(proEntries).toHaveLength(69)
    expect(aiEntries).toHaveLength(37)
    expect(BASE_READY_IDS).toHaveLength(101)
    expect(READY_COMPONENT_IDS).toHaveLength(207)
    expect(PHASE_1_READY_IDS).toHaveLength(207)

    expect([...READY_COMPONENT_IDS].sort()).toEqual([...componentIds].sort())

    for (const entry of COMPAT_REGISTRY) {
      expect(entry.vue, `vue ready for ${entry.id}`).toBe('ready')
      expect(entry.react, `react ready for ${entry.id}`).toBe('ready')
      expect(entry.wc, `wc ready for ${entry.id}`).toBe('ready')
      expect(entry.wcTag, `wcTag for ${entry.id}`).toMatch(/^tx-[a-z0-9-]+$/)
      expect(entry.reactExports?.length, `reactExports for ${entry.id}`).toBeGreaterThan(0)
      for (const sym of entry.reactExports ?? [])
        expect(sym, `symbol format for ${entry.id}`).toMatch(/^Tx[A-Z]/)
    }

    expect(getCompatEntry('surface-icon')?.reactExports).toEqual(['TxSurfaceIcon'])
    expect(getCompatEntry('surface-icon')?.wcTag).toBe('tx-surface-icon')
    expect(getCompatEntry('surface-menu')?.reactExports).toEqual(['TxSurfaceMenu'])
    expect(getCompatEntry('surface-menu')?.wcTag).toBe('tx-surface-menu')
    expect(getCompatEntry('stream-text')?.reactExports).toEqual(['TxStreamText', 'TxStreamCaret'])
    expect(getCompatEntry('container')?.reactExports).toEqual(['TxContainer', 'TxHeader', 'TxAside', 'TxMain', 'TxFooter'])
    expect(getCompatEntry('form')?.reactExports).toEqual(['TxForm', 'TxFormItem', 'TxFormRow', 'TxFormErrorSummary'])
    expect(getCompatEntry('group-block')?.reactExports).toEqual(['TxGroupBlock', 'TxBlockLine', 'TxBlockSlot', 'TxBlockSwitch'])
    expect(getCompatEntry('data-table')?.reactExports).toEqual(['TxDataTable'])
    expect(getCompatEntry('charts')?.wcTag).toBe('tx-line-chart')
    expect(getCompatEntry('agents')?.wcTag).toBe('tx-agents-list')
    expect(getCompatEntry('ai-elements')?.wcTag).toBe('tx-ai-conversation')
    expect(getCompatEntry('chat')?.wcTag).toBe('tx-chat-list')
    expect(getCompatEntry('text-transformer')?.notes).toBeUndefined()
  })

  it('documents JSON/property + Light DOM slot notes on all Tier D modules across Base (14), Pro (21), and AI (9)', () => {
    expect(BASE_TIER_D_IDS).toHaveLength(14)
    for (const id of BASE_TIER_D_IDS) {
      const entry = getCompatEntry(id)
      expect(entry, `missing base Tier D entry ${id}`).toBeDefined()
      expect(entry?.category).toBe('base')
      expect(entry?.tier).toBe('D')
      expect(entry?.react).toBe('ready')
      expect(entry?.wc).toBe('ready')
      expect(entry?.wcTag).toBe(`tx-${id}`)
      expect(entry?.notes).toContain('JSON/property-driven')
      expect(entry?.notes).toContain('Light DOM slots')
    }

    const proTierD = getCompatByCategory('pro').filter(entry => entry.tier === 'D')
    expect(proTierD).toHaveLength(21)
    for (const entry of proTierD) {
      expect(entry.react).toBe('ready')
      expect(entry.wc).toBe('ready')
      expect(entry.notes, `notes for ${entry.id}`).toContain('Light DOM slots')
    }

    expect(AI_TIER_D_IDS).toHaveLength(9)
    for (const id of AI_TIER_D_IDS) {
      const entry = getCompatEntry(id)
      expect(entry, `missing ai Tier D entry ${id}`).toBeDefined()
      expect(entry?.category).toBe('ai')
      expect(entry?.tier).toBe('D')
      expect(entry?.react).toBe('ready')
      expect(entry?.wc).toBe('ready')
      expect(entry?.notes, `notes for ${id}`).toContain('JSON/property-driven')
      expect(entry?.notes, `notes for ${id}`).toContain('Light DOM slots')
    }

    const summary = getCompatSummary()
    expect(summary.total).toBe(207)
    expect(summary.byCategory).toEqual({ base: 101, pro: 69, ai: 37 })
    expect(summary.vueReady).toBe(207)
    expect(summary.reactReady).toBe(207)
    expect(summary.wcReady).toBe(207)
    expect(summary.wcUnsupported).toBe(0)
    expect(summary.byTier.D).toBe(BASE_TIER_D_IDS.length + proTierD.length + AI_TIER_D_IDS.length)
  })

  it('keeps compat-registry.ts header documentation counts aligned with exported module counts', () => {
    const source = readFileSync(resolve(here, '../src/compat-registry.ts'), 'utf-8')
    const count = componentIds.length
    expect(source).toContain(`covering all ${count} exported modules`)
    expect(source).toContain(`with ${count}/${count} Vue,`)
  })
})
