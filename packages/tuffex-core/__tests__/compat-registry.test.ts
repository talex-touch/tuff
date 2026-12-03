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
const tuffexSrcRoot = resolve(here, '../../tuffex/packages/components/src')

function extractExportedModules(filePath: string, prefix: string): string[] {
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
  const componentIds = extractExportedModules(resolve(tuffexSrcRoot, 'components.ts'), './')
  const baseIds = new Set(extractExportedModules(resolve(tuffexSrcRoot, 'base/index.ts'), '../'))
  const proIds = new Set(extractExportedModules(resolve(tuffexSrcRoot, 'pro/index.ts'), '../'))
  const aiIds = new Set(extractExportedModules(resolve(tuffexSrcRoot, 'ai/index.ts'), '../'))

  it('covers every single module exported by packages/tuffex/packages/components/src/components.ts with zero drift', () => {
    expect(componentIds).toHaveLength(207)
    expect(COMPAT_REGISTRY).toHaveLength(componentIds.length)
    expect(COMPAT_MAP.size).toBe(componentIds.length)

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
