import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPAT_REGISTRY } from '@talex-touch/tuffex-core/compat'
import { describe, expect, it } from 'vitest'
import enLocale from '../../i18n/locales/en.json'
import zhLocale from '../../i18n/locales/zh.json'
import {
  buildFrameworkImportSnippet,
  buildFrameworkInstallSnippet,
  DOCS_FRAMEWORK_META,
  formatFrameworkStatusLabel,
  formatTierDescription,
  getComponentFrameworkEntry,
  getComponentFrameworkStatus,
  getFrameworkCoverageSummary,
  isComponentReadyInFramework,
  normalizeDocsFramework,
  PHASE_1_READY_IDS,
  PHASE_1_TIER_A_IDS,
  PHASE_1_TIER_B_IDS,
  PHASE_1_TIER_C_IDS,
  PHASE_1_TIER_D_IDS,
  READY_COMPONENT_IDS,
  resolveComponentSlugFromPath,
  TIER_D_UNSUPPORTED_WC_IDS,
  TUFFEX_FRAMEWORK_MAP,
  TUFFEX_FRAMEWORK_MATRIX,
} from './tuffex-framework-matrix'
import { getFrameworkShowcase, getReactShowcase, getWcShowcase, TUFFEX_FRAMEWORK_SHOWCASES } from './tuffex-framework-showcases'

const repoRoot = join(import.meta.dirname, '../../../..')
const componentsIndexPath = join(repoRoot, 'packages/tuffex/packages/components/src/components.ts')
const baseIndexPath = join(repoRoot, 'packages/tuffex/packages/components/src/base/index.ts')
const proIndexPath = join(repoRoot, 'packages/tuffex/packages/components/src/pro/index.ts')
const componentExportPattern = /export\s+\*\s+from\s+['"]\.\/([^/'"]+)\/index['"]/g
const baseExportPattern = /export\s+\*\s+from\s+['"]\.\.\/([^/'"]+)\/index['"]/g

function readExportedComponentSlugs() {
  const source = readFileSync(componentsIndexPath, 'utf8')
  return Array.from(source.matchAll(componentExportPattern), match => match[1]!).sort((a, b) => a.localeCompare(b))
}

function readBaseSuiteSlugs() {
  const source = readFileSync(baseIndexPath, 'utf8')
  return Array.from(source.matchAll(baseExportPattern), match => match[1]!).sort((a, b) => a.localeCompare(b))
}

function readProSuiteSlugs() {
  const source = readFileSync(proIndexPath, 'utf8')
  return Array.from(source.matchAll(baseExportPattern), match => match[1]!).sort((a, b) => a.localeCompare(b))
}

const BASE_TIER_D_SLUGS = [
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

/** Pro Suite modules with a native React port. */
const PRO_REACT_READY_SLUGS = [
  'auto-sizer',
  'corner-overlay',
  'edge-fade-mask',
  'floating',
  'flow-light',
  'fusion',
  'glow-text',
  'gradient-border',
  'keyframe-stroke-text',
  'morph',
  'outline-border',
  'resize-box',
  'signal-meter',
  'stagger',
  'text-transformer',
  'tuff-logo-stroke',
  'virtual-list',
] as const

describe('tuffex-framework-matrix', () => {
  it('covers every single exported module in packages/tuffex/packages/components/src/components.ts', () => {
    const exportedSlugs = readExportedComponentSlugs()
    const matrixSlugs = TUFFEX_FRAMEWORK_MATRIX.map(entry => entry.id).sort((a, b) => a.localeCompare(b))

    expect(exportedSlugs).toHaveLength(199)
    expect(matrixSlugs).toEqual(exportedSlugs)
    expect(TUFFEX_FRAMEWORK_MAP.size).toBe(exportedSlugs.length)
  })

  it('covers 99/99 Basics Suite modules, stream-text and 17 Pro modules (117/199) in React, and all 63 Pro modules in WC', () => {
    const baseSlugs = readBaseSuiteSlugs()
    expect(baseSlugs).toHaveLength(99)
    const proSlugs = readProSuiteSlugs()
    expect(proSlugs).toHaveLength(63)

    const expectedReady = [...baseSlugs, 'stream-text', ...PRO_REACT_READY_SLUGS].sort((a, b) => a.localeCompare(b))
    expect(expectedReady).toHaveLength(117)
    const expectedWcReady = [...baseSlugs, 'stream-text', ...proSlugs].sort((a, b) => a.localeCompare(b))
    expect(expectedWcReady).toHaveLength(163)

    expect(READY_COMPONENT_IDS).toHaveLength(117)
    expect(PHASE_1_READY_IDS).toHaveLength(117)
    expect(
      PHASE_1_TIER_A_IDS.length
      + PHASE_1_TIER_B_IDS.length
      + PHASE_1_TIER_C_IDS.length
      + PHASE_1_TIER_D_IDS.length,
    ).toBe(117)
    expect(PHASE_1_TIER_D_IDS).toHaveLength(20)
    expect([...READY_COMPONENT_IDS].sort((a, b) => a.localeCompare(b))).toEqual(expectedReady)

    const reactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.react === 'ready').map(entry => entry.id).sort()
    const wcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.wc === 'ready').map(entry => entry.id).sort()
    const baseReactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'base' && entry.react === 'ready')
    const baseWcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'base' && entry.wc === 'ready')

    expect(baseReactReady).toHaveLength(99)
    expect(baseWcReady).toHaveLength(99)
    expect(reactReady).toEqual(expectedReady)
    expect(wcReady).toEqual(expectedWcReady)
  })

  it('keeps JSON/Light-DOM notes on every Base and Pro Tier D module and marks AI Tier D modules as WC unsupported', () => {
    for (const slug of BASE_TIER_D_SLUGS) {
      const entry = getComponentFrameworkEntry(slug)
      expect(entry, `${slug} should exist in matrix`).toBeTruthy()
      expect(entry!.category).toBe('base')
      expect(entry!.tier).toBe('D')
      expect(entry!.vue).toBe('ready')
      expect(entry!.react).toBe('ready')
      expect(entry!.wc).toBe('ready')
      expect(entry!.wcTag).toBe(`tx-${slug}`)
      expect(entry!.notes).toContain('JSON/property-driven')
      expect(entry!.notesZh).toBeTruthy()
    }

    const proTierD = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'pro' && entry.tier === 'D')
    expect(proTierD).toHaveLength(21)
    for (const entry of proTierD) {
      expect(entry.vue).toBe('ready')
      expect(entry.wc).toBe('ready')
      expect(entry.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      expect(entry.notes).toContain('JSON/property-driven')
      expect(entry.notesZh).toBeTruthy()
    }

    expect(TIER_D_UNSUPPORTED_WC_IDS).toContain('conversation-stream')
    for (const slug of TIER_D_UNSUPPORTED_WC_IDS) {
      const entry = getComponentFrameworkEntry(slug)
      expect(entry, `${slug} should exist in matrix`).toBeTruthy()
      expect(entry!.category).toBe('ai')
      expect(entry!.tier).toBe('D')
      expect(entry!.vue).toBe('ready')
      expect(entry!.react).toBe('planned')
      expect(entry!.wc).toBe('unsupported')
      expect(entry!.wcTag).toBeUndefined()
      expect(entry!.notes).toBeTruthy()
      expect(entry!.notesZh).toBeTruthy()
    }
  })

  it('ships complete WC tags, React exports, and interactive SSR-safe showcases for every ready module', () => {
    expect(Object.keys(TUFFEX_FRAMEWORK_SHOWCASES)).toHaveLength(100)
    for (const id of Object.keys(TUFFEX_FRAMEWORK_SHOWCASES))
      expect(getFrameworkShowcase(id)!.id).toBe(id)

    const fakeReact = {
      Fragment: Symbol.for('react.fragment'),
      useState: <T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => [
        typeof initial === 'function' ? (initial as () => T)() : initial,
        () => {},
      ],
      createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ({
        type,
        props: props ?? null,
        children,
      }),
    }

    for (const id of READY_COMPONENT_IDS) {
      const entry = getComponentFrameworkEntry(id)
      expect(entry).toBeTruthy()
      expect(entry!.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      expect(entry!.reactExports.length).toBeGreaterThan(0)
      for (const symbol of entry!.reactExports)
        expect(symbol).toMatch(/^Tx[A-Z]/)
    }

    for (const entry of TUFFEX_FRAMEWORK_MATRIX.filter(item => item.wc === 'ready')) {
      const showcase = getWcShowcase(entry.id)
      expect(showcase, `WC showcase missing for ${entry.id}`).toBeTruthy()
      expect(showcase!.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      for (const locale of ['en', 'zh'] as const) {
        expect(showcase!.wcCode(locale).trim().length).toBeGreaterThan(10)
        expect(showcase!.wcCode(locale)).toContain(`<${showcase!.wcTag}`)
      }
      expect(typeof showcase!.mountWc).toBe('function')
    }

    for (const entry of TUFFEX_FRAMEWORK_MATRIX.filter(item => item.react === 'ready')) {
      const showcase = getReactShowcase(entry.id)
      expect(showcase, `React showcase missing for ${entry.id}`).toBeTruthy()
      const mockLib = Object.fromEntries(entry.reactExports.map(sym => [sym, sym]))
      for (const locale of ['en', 'zh'] as const) {
        const code = showcase!.reactCode(locale)
        expect(code.trim().length).toBeGreaterThan(10)
        expect(code).toContain('@talex-touch/tuffex-react')
        expect(code).toContain(entry.reactExports[0]!)

        const rendered = showcase!.renderReact(fakeReact, mockLib, locale) as { type?: unknown }
        expect(rendered).toBeTruthy()
        if (typeof rendered.type === 'function')
          expect((rendered.type as () => unknown)()).toBeTruthy()
      }
    }
  })

  it('computes dynamic coverage summary counters accurately', () => {
    const summary = getFrameworkCoverageSummary()
    expect(summary.total).toBe(199)
    expect(summary.vue.ready).toBe(199)
    expect(summary.vue.percent).toBe(100)
    expect(summary.react.ready).toBe(117)
    expect(summary.wc.ready).toBe(163)
    expect(summary.byCategory.base).toEqual({ total: 99, reactReady: 99, wcReady: 99 })
    expect(summary.byCategory.pro).toEqual({ total: 63, reactReady: 17, wcReady: 63 })
    expect(summary.byCategory.ai).toEqual({ total: 37, reactReady: 1, wcReady: 1 })
    expect(summary.wc.unsupported).toBeGreaterThanOrEqual(8)
    expect(summary.react.ready + summary.react.planned + summary.react.experimental + summary.react.unsupported).toBe(199)
    expect(summary.wc.ready + summary.wc.planned + summary.wc.experimental + summary.wc.unsupported).toBe(199)
  })

  it('resolves component slugs from localized and unprefixed docs paths while ignoring overview/template pages', () => {
    expect(resolveComponentSlugFromPath('/docs/dev/components/button')).toBe('button')
    expect(resolveComponentSlugFromPath('/zh/docs/dev/components/stream-text')).toBe('stream-text')
    expect(resolveComponentSlugFromPath('/en/docs/dev/components/markdown-view.en.mdc')).toBe('markdown-view')
    expect(resolveComponentSlugFromPath('/docs/dev/components/data-table?framework=wc#api')).toBe('data-table')
    expect(resolveComponentSlugFromPath('/zh/docs/dev/components/index')).toBeNull()
    expect(resolveComponentSlugFromPath('/en/docs/dev/components/base-suite')).toBeNull()
    expect(resolveComponentSlugFromPath('/en/docs/dev/components/template-shell')).toBeNull()
    expect(resolveComponentSlugFromPath('/en/docs/guide/start')).toBeNull()
  })

  it('generates framework-accurate install/import snippets and localized labels', () => {
    const button = getComponentFrameworkEntry('button')!
    expect(buildFrameworkInstallSnippet('vue', 'pnpm')).toBe('pnpm add @talex-touch/tuffex')
    expect(buildFrameworkInstallSnippet('react', 'npm')).toBe('npm install @talex-touch/tuffex-react')
    expect(buildFrameworkInstallSnippet('wc', 'bun')).toBe('bun add @talex-touch/tuffex-wc')

    expect(buildFrameworkImportSnippet(button, 'vue')).toContain("from '@talex-touch/tuffex/button'")
    expect(buildFrameworkImportSnippet(button, 'react')).toContain("import { TxButton } from '@talex-touch/tuffex-react'")
    expect(buildFrameworkImportSnippet(button, 'wc')).toContain("from '@talex-touch/tuffex-wc'")
    expect(buildFrameworkImportSnippet(button, 'wc')).toContain('<tx-button>')

    expect(DOCS_FRAMEWORK_META.vue.packageName).toBe('@talex-touch/tuffex')
    expect(DOCS_FRAMEWORK_META.react.packageName).toBe('@talex-touch/tuffex-react')
    expect(DOCS_FRAMEWORK_META.wc.packageName).toBe('@talex-touch/tuffex-wc')

    expect(formatFrameworkStatusLabel('ready', 'zh')).toBe('已适配')
    expect(formatFrameworkStatusLabel('ready', 'en')).toBe('Ready')
    expect(formatFrameworkStatusLabel('unsupported', 'zh', 'wc')).toBe('暂不适配 WC')
    expect(formatFrameworkStatusLabel('unsupported', 'en', 'wc')).toBe('Vue & React Only')
    expect(formatTierDescription('A', 'en')).toContain('Tier A')
    expect(formatTierDescription('D', 'zh')).toContain('Tier D')

    expect(isComponentReadyInFramework('button', 'react')).toBe(true)
    expect(isComponentReadyInFramework('data-table', 'react')).toBe(true)
    expect(isComponentReadyInFramework('data-table', 'wc')).toBe(true)
    expect(isComponentReadyInFramework('conversation-stream', 'wc')).toBe(false)
    expect(getComponentFrameworkStatus('conversation-stream', 'wc')).toBe('unsupported')
    expect(normalizeDocsFramework('web-components')).toBe('wc')
    expect(normalizeDocsFramework('tsx')).toBe('react')
    expect(normalizeDocsFramework('unknown')).toBe('vue')
  })

  it('derives all 199 entries directly from @talex-touch/tuffex-core/compat Single Source of Truth', () => {
    expect(TUFFEX_FRAMEWORK_MATRIX).toHaveLength(COMPAT_REGISTRY.length)
    for (const coreEntry of COMPAT_REGISTRY) {
      const nexusEntry = getComponentFrameworkEntry(coreEntry.id)
      expect(nexusEntry, `missing ${coreEntry.id}`).toBeTruthy()
      expect(nexusEntry!.category).toBe(coreEntry.category)
      expect(nexusEntry!.tier).toBe(coreEntry.tier)
      expect(nexusEntry!.vue).toBe(coreEntry.vue)
      expect(nexusEntry!.react).toBe(coreEntry.react)
      expect(nexusEntry!.wc).toBe(coreEntry.wc)
      expect(nexusEntry!.wcTag).toBe(coreEntry.wcTag)
      if (coreEntry.reactExports)
        expect(nexusEntry!.reactExports).toEqual(coreEntry.reactExports)
    }
    expect(getComponentFrameworkEntry('stream-text')?.reactExports).toEqual(['TxStreamText', 'TxStreamCaret'])
  })

  it('keeps docs.framework i18n keys synchronized between en and zh locales', () => {
    const flattenKeys = (obj: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(obj).flatMap(([key, value]) => {
        const next = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value))
          return flattenKeys(value as Record<string, unknown>, next)
        return [next]
      })

    const enKeys = flattenKeys((enLocale as any).docs.framework).sort()
    const zhKeys = flattenKeys((zhLocale as any).docs.framework).sort()
    expect(enKeys.length).toBeGreaterThan(20)
    expect(zhKeys).toEqual(enKeys)

    const flattenValues = (obj: Record<string, unknown>): string[] =>
      Object.values(obj).flatMap(value =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? flattenValues(value as Record<string, unknown>)
          : [String(value)],
      )

    for (const msg of [...flattenValues((enLocale as any).docs.framework), ...flattenValues((zhLocale as any).docs.framework)]) {
      expect(msg, `HTML angle bracket in vue-i18n message: ${msg}`).not.toMatch(/[<>]/)
    }
  })
})
