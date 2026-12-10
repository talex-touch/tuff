import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPAT_REGISTRY } from '@talex-touch/tuffex-core/compat'
import * as TuffexReact from '@talex-touch/tuffex-react'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { probeFrameworkRuntimes } from '../../build/tuffex-framework-runtime-plugin'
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
import {
  AI_REACT_SHOWCASES,
  AI_WC_SHOWCASES,
  getFrameworkShowcase,
  getReactShowcase,
  getWcShowcase,
  PRO_REACT_SHOWCASES,
  PRO_WC_SHOWCASES,
  TUFFEX_FRAMEWORK_SHOWCASES,
} from './tuffex-framework-showcases'

const repoRoot = join(import.meta.dirname, '../../../..')
const MODULAR_COMPONENT_BARRELS = [
  join(repoRoot, 'packages/tuffex/packages/components/src/components.ts'),
  join(repoRoot, 'packages/tuffex-fx/src/components.ts'),
  join(repoRoot, 'packages/tuffex-ai/src/components.ts'),
  join(repoRoot, 'packages/tuffex-charts/src/components.ts'),
  join(repoRoot, 'packages/tuffex-editors/src/components.ts'),
  join(repoRoot, 'packages/tuffex-terminal/src/components.ts'),
] as const
const VUE_ONLY_LAYOUT_KIT_SLUGS = new Set(['field', 'page-header', 'page-shell', 'section'])
const componentExportPattern = /export\s+\*\s+from\s+['"]\.\/([^/'"]+)\/index['"]/g

function readBarrelSlugs(filePath: string) {
  const source = readFileSync(filePath, 'utf8')
  return Array.from(source.matchAll(componentExportPattern), match => match[1]!).sort((a, b) => a.localeCompare(b))
}

function readAllExportedComponentSlugs() {
  return MODULAR_COMPONENT_BARRELS
    .flatMap(filePath => readBarrelSlugs(filePath))
    .sort((a, b) => a.localeCompare(b))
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

const AI_TIER_D_SLUGS = [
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

describe('tuffex-framework-matrix', () => {
  it('covers every exported multi-framework module across all 6 modular TuffEx packages', () => {
    const allExportedSlugs = readAllExportedComponentSlugs()
    const exportedCompatSlugs = allExportedSlugs.filter(slug => !VUE_ONLY_LAYOUT_KIT_SLUGS.has(slug))
    const matrixSlugs = TUFFEX_FRAMEWORK_MATRIX.map(entry => entry.id).sort((a, b) => a.localeCompare(b))

    expect(allExportedSlugs).toHaveLength(211)
    expect(exportedCompatSlugs).toHaveLength(207)
    expect(matrixSlugs).toEqual(exportedCompatSlugs)
    expect(TUFFEX_FRAMEWORK_MAP.size).toBe(exportedCompatSlugs.length)
  })

  it('achieves 207/207 Vue, React, and Web Components parity across Base (101), Pro (69), and AI (37) suites', () => {
    const expectedAll = readAllExportedComponentSlugs().filter(slug => !VUE_ONLY_LAYOUT_KIT_SLUGS.has(slug))
    expect(expectedAll).toHaveLength(207)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[0])).toHaveLength(119)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[1])).toHaveLength(49)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[2])).toHaveLength(37)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[3])).toHaveLength(3)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[4])).toHaveLength(2)
    expect(readBarrelSlugs(MODULAR_COMPONENT_BARRELS[5])).toHaveLength(1)

    expect(READY_COMPONENT_IDS).toHaveLength(207)
    expect(PHASE_1_READY_IDS).toHaveLength(207)
    expect(
      PHASE_1_TIER_A_IDS.length
      + PHASE_1_TIER_B_IDS.length
      + PHASE_1_TIER_C_IDS.length
      + PHASE_1_TIER_D_IDS.length,
    ).toBe(207)
    expect(PHASE_1_TIER_D_IDS).toHaveLength(44)
    expect([...READY_COMPONENT_IDS].sort((a, b) => a.localeCompare(b))).toEqual(expectedAll)

    const reactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.react === 'ready').map(entry => entry.id).sort()
    const wcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.wc === 'ready').map(entry => entry.id).sort()
    const baseReactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'base' && entry.react === 'ready')
    const baseWcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'base' && entry.wc === 'ready')
    const proReactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'pro' && entry.react === 'ready')
    const proWcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'pro' && entry.wc === 'ready')
    const aiReactReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'ai' && entry.react === 'ready')
    const aiWcReady = TUFFEX_FRAMEWORK_MATRIX.filter(entry => entry.category === 'ai' && entry.wc === 'ready')

    expect(baseReactReady).toHaveLength(101)
    expect(baseWcReady).toHaveLength(101)
    expect(proReactReady).toHaveLength(69)
    expect(proWcReady).toHaveLength(69)
    expect(aiReactReady).toHaveLength(37)
    expect(aiWcReady).toHaveLength(37)
    expect(reactReady).toEqual(expectedAll)
    expect(wcReady).toEqual(expectedAll)
  })

  it('keeps JSON/Light-DOM notes on every Base, Pro, and AI Tier D module with zero WC-unsupported entries', () => {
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
      expect(entry.react).toBe('ready')
      expect(entry.wc).toBe('ready')
      expect(entry.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      expect(entry.notes).toContain('JSON/property-driven')
      expect(entry.notesZh).toBeTruthy()
    }

    expect(AI_TIER_D_SLUGS).toHaveLength(9)
    for (const slug of AI_TIER_D_SLUGS) {
      const entry = getComponentFrameworkEntry(slug)
      expect(entry, `${slug} should exist in matrix`).toBeTruthy()
      expect(entry!.category).toBe('ai')
      expect(entry!.tier).toBe('D')
      expect(entry!.vue).toBe('ready')
      expect(entry!.react).toBe('ready')
      expect(entry!.wc).toBe('ready')
      expect(entry!.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      expect(entry!.notes).toContain('JSON/property-driven')
      expect(entry!.notesZh).toBeTruthy()
    }

    expect(TIER_D_UNSUPPORTED_WC_IDS).toEqual([])
  })

  it('ships complete WC tags, React exports, and interactive SSR-safe showcases for all 207 ready modules', () => {
    expect(Object.keys(TUFFEX_FRAMEWORK_SHOWCASES)).toHaveLength(102)
    expect(Object.keys(PRO_WC_SHOWCASES)).toHaveLength(69)
    expect(Object.keys(PRO_REACT_SHOWCASES)).toHaveLength(69)
    expect(Object.keys(AI_WC_SHOWCASES)).toHaveLength(36)
    expect(Object.keys(AI_REACT_SHOWCASES)).toHaveLength(36)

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

    for (const entry of TUFFEX_FRAMEWORK_MATRIX) {
      const showcase = getWcShowcase(entry.id)
      expect(showcase, `WC showcase missing for ${entry.id}`).toBeTruthy()
      expect(showcase!.wcTag).toMatch(/^tx-[a-z0-9-]+$/)
      for (const locale of ['en', 'zh'] as const) {
        expect(showcase!.wcCode(locale).trim().length).toBeGreaterThan(10)
        expect(showcase!.wcCode(locale)).toContain(`<${showcase!.wcTag}`)
      }
      expect(typeof showcase!.mountWc).toBe('function')
    }

    for (const entry of TUFFEX_FRAMEWORK_MATRIX) {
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

  it('computes dynamic coverage summary counters accurately at 207/207 (100%)', () => {
    const summary = getFrameworkCoverageSummary()
    expect(summary.total).toBe(207)
    expect(summary.vue.ready).toBe(207)
    expect(summary.vue.percent).toBe(100)
    expect(summary.react.ready).toBe(207)
    expect(summary.react.percent).toBe(100)
    expect(summary.wc.ready).toBe(207)
    expect(summary.wc.percent).toBe(100)
    expect(summary.wc.unsupported).toBe(0)
    expect(summary.byCategory.base).toEqual({ total: 101, reactReady: 101, wcReady: 101 })
    expect(summary.byCategory.pro).toEqual({ total: 69, reactReady: 69, wcReady: 69 })
    expect(summary.byCategory.ai).toEqual({ total: 37, reactReady: 37, wcReady: 37 })
    expect(summary.react.ready + summary.react.planned + summary.react.experimental + summary.react.unsupported).toBe(207)
    expect(summary.wc.ready + summary.wc.planned + summary.wc.experimental + summary.wc.unsupported).toBe(207)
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

    const glass = getComponentFrameworkEntry('glass-surface')!
    const streamMd = getComponentFrameworkEntry('stream-markdown')!
    const charts = getComponentFrameworkEntry('charts')!
    const codeEditor = getComponentFrameworkEntry('code-editor')!
    const terminal = getComponentFrameworkEntry('terminal')!
    const commandPalette = getComponentFrameworkEntry('command-palette')!
    expect(buildFrameworkImportSnippet(glass, 'vue')).toContain("from '@talex-touch/tuffex-fx/glass-surface'")
    expect(buildFrameworkImportSnippet(glass, 'vue')).toContain("import '@talex-touch/tuffex-fx/glass-surface/style.css'")
    expect(buildFrameworkImportSnippet(streamMd, 'vue')).toContain("from '@talex-touch/tuffex-ai/stream-markdown'")
    expect(buildFrameworkImportSnippet(charts, 'vue')).toContain("from '@talex-touch/tuffex-charts/charts'")
    expect(buildFrameworkImportSnippet(codeEditor, 'vue')).toContain("from '@talex-touch/tuffex-editors/code-editor'")
    expect(buildFrameworkImportSnippet(terminal, 'vue')).toContain("from '@talex-touch/tuffex-terminal/terminal'")
    expect(buildFrameworkImportSnippet(commandPalette, 'vue')).toContain("from '@talex-touch/tuffex/command-palette'")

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
    expect(isComponentReadyInFramework('conversation-stream', 'react')).toBe(true)
    expect(isComponentReadyInFramework('conversation-stream', 'wc')).toBe(true)
    expect(getComponentFrameworkStatus('conversation-stream', 'wc')).toBe('ready')
    expect(normalizeDocsFramework('web-components')).toBe('wc')
    expect(normalizeDocsFramework('tsx')).toBe('react')
    expect(normalizeDocsFramework('unknown')).toBe('vue')
  })

  it('derives all 207 entries directly from @talex-touch/tuffex-core/compat Single Source of Truth', () => {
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

  it('links live WC and React runtimes and SSR-renders all 105 Pro & AI React showcases without error', () => {
    const probe = probeFrameworkRuntimes(join(import.meta.dirname, '../..'))
    expect(probe.wcAvailable).toBe(true)
    expect(probe.reactAvailable).toBe(true)

    const newShowcases = {
      ...PRO_REACT_SHOWCASES,
      ...AI_REACT_SHOWCASES,
    }
    expect(Object.keys(newShowcases)).toHaveLength(105)

    for (const [id, showcase] of Object.entries(newShowcases)) {
      const el = showcase.renderReact(React as any, TuffexReact as unknown as Record<string, unknown>, 'en') as React.ReactElement
      const html = renderToStaticMarkup(el)
      expect(typeof html, `SSR output for ${id}`).toBe('string')
      expect(html.length, `non-empty SSR output for ${id}`).toBeGreaterThan(0)
    }
  })
})
