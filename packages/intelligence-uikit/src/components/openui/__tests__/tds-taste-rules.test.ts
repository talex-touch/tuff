import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  detectTasteScenario,
  normalizeTasteScenario,
  selectTasteRules,
  TDS_TASTE_DEFAULT_MAX_BYTES,
  TDS_TASTE_RULE_CARDS,
  TDS_TASTE_SCENARIOS,
  TDS_UNIVERSAL_TASTE_GUARDRAILS,
  utf8ByteLength,
} from '../tds-taste-rules'
import {
  detectTasteScenario as detectFromPromptSubpath,
  selectTasteRules as selectFromPromptSubpath,
} from '../prompt'

interface TdsTokensCatalog {
  themes: {
    light: { shell: Record<string, string> }
    dark: { shell: Record<string, string> }
    highContrastLight: { shell: Record<string, string> }
    highContrastDark: { shell: Record<string, string> }
  }
  scales: {
    radius: { shell: Record<string, string> }
    spacing: { shell: Record<string, string> }
    chrome: {
      shell: Record<string, string>
      nonMacOverride: { tokens: Record<string, string> }
    }
    motion: { shell: Record<string, string> }
  }
  typography: {
    sizes: { shell: Record<string, string> }
    families: { shell: Record<string, string> }
    weights: { shell: Record<string, string> }
  }
}

const TOKENS_JSON_PATH = resolve(__dirname, '../../../../../../docs/design/tds/tokens.json')

function loadCanonicalShellTokens(): Set<string> {
  const catalog = JSON.parse(readFileSync(TOKENS_JSON_PATH, 'utf8')) as TdsTokensCatalog
  return new Set<string>([
    ...Object.keys(catalog.themes.light.shell),
    ...Object.keys(catalog.themes.dark.shell),
    ...Object.keys(catalog.themes.highContrastLight.shell),
    ...Object.keys(catalog.themes.highContrastDark.shell),
    ...Object.keys(catalog.scales.radius.shell),
    ...Object.keys(catalog.scales.spacing.shell),
    ...Object.keys(catalog.scales.chrome.shell),
    ...Object.keys(catalog.scales.chrome.nonMacOverride.tokens),
    ...Object.keys(catalog.scales.motion.shell),
    ...Object.keys(catalog.typography.sizes.shell),
    ...Object.keys(catalog.typography.families.shell),
    ...Object.keys(catalog.typography.weights.shell),
  ])
}

describe('tds-taste-rules catalog', () => {
  it('covers all core UI scenarios and universal anti-slop guardrails with canonical tokens', () => {
    expect(detectFromPromptSubpath).toBe(detectTasteScenario)
    expect(selectFromPromptSubpath).toBe(selectTasteRules)
    expect(TDS_TASTE_SCENARIOS).toEqual([
      'landing',
      'dashboard',
      'mobile-app',
      'editorial',
      'creative-portfolio',
      'ecommerce',
      'settings-tool',
    ])

    const canonicalTokens = loadCanonicalShellTokens()
    const universalText = TDS_UNIVERSAL_TASTE_GUARDRAILS.join('\n')
    expect(universalText).toMatch(/purple|indigo/i)
    expect(universalText).toContain('0.85 Refraction')
    expect(universalText).toContain('4.5:1')
    expect(universalText).toContain('Max 1 primary CTA')

    for (const token of universalText.match(/--shell-[a-z0-9-]+/g) ?? []) {
      expect(canonicalTokens.has(token), `Unknown token in universal guardrails: ${token}`).toBe(true)
    }

    for (const scenario of TDS_TASTE_SCENARIOS) {
      const card = TDS_TASTE_RULE_CARDS[scenario]
      expect(card.scenario).toBe(scenario)
      expect(card.rules.length).toBeGreaterThanOrEqual(3)
      expect(card.antiPatterns.length).toBeGreaterThanOrEqual(3)

      const selected = selectTasteRules({ scenario })
      expect(selected.scenario).toBe(scenario)
      expect(selected.matchedBy).toBe('explicit')
      expect(selected.byteLength).toBeLessThanOrEqual(TDS_TASTE_DEFAULT_MAX_BYTES)
      expect(selected.byteLength).toBe(Buffer.byteLength(selected.prompt, 'utf8'))

      for (const token of selected.prompt.match(/--shell-[a-z0-9-]+/g) ?? []) {
        expect(canonicalTokens.has(token), `Unknown token ${token} in ${scenario}`).toBe(true)
      }
    }
  })
})

describe('detectTasteScenario (EN + ZH)', () => {
  it('matches English and Chinese prompts accurately across all scenarios', () => {
    const cases: Array<[string, string | null]> = [
      ['Build a SaaS landing page with hero section and pricing', 'landing'],
      ['帮我设计一个产品官网首页和定价页落地页', 'landing'],
      ['Create an observability analytics dashboard with KPI cards', 'dashboard'],
      ['做一个暗黑模式的数据看板和监控面板', 'dashboard'],
      ['Design a mobile app screen with bottom tab bar for iOS', 'mobile-app'],
      ['帮我画一个移动端手机 App 首页界面', 'mobile-app'],
      ['Draft an editorial documentation page for our API guide', 'editorial'],
      ['写一个技术文档站和博客文章阅读页', 'editorial'],
      ['Build a creative studio portfolio and case study showcase', 'creative-portfolio'],
      ['做一个独立设计师的个人作品集展示页', 'creative-portfolio'],
      ['Design an ecommerce product detail and checkout page', 'ecommerce'],
      ['帮我做一个电商商品详情页和购物车结算页', 'ecommerce'],
      ['Create an account settings panel with shortcut preferences', 'settings-tool'],
      ['做一个系统设置页和快捷键配置面板', 'settings-tool'],
      ['', null],
      ['Make something clean and readable', null],
    ]

    for (const [prompt, expected] of cases) {
      expect(detectTasteScenario(prompt), `Scenario mismatch for "${prompt}"`).toBe(expected)
    }
  })

  it('normalizes explicit scenario aliases cleanly', () => {
    expect(normalizeTasteScenario('marketing')).toBe('landing')
    expect(normalizeTasteScenario('SaaS')).toBe('dashboard')
    expect(normalizeTasteScenario('docs')).toBe('editorial')
    expect(normalizeTasteScenario('portfolio')).toBe('creative-portfolio')
    expect(normalizeTasteScenario('store')).toBe('ecommerce')
    expect(normalizeTasteScenario('preferences')).toBe('settings-tool')
    expect(normalizeTasteScenario('mobile')).toBe('mobile-app')
    expect(normalizeTasteScenario('unknown-kind')).toBeNull()
    expect(normalizeTasteScenario('constructor')).toBeNull()
    expect(normalizeTasteScenario('__proto__')).toBeNull()
    expect(selectTasteRules({ scenario: 'constructor', prompt: 'Create a dashboard' }).scenario).toBe('dashboard')
  })
})

describe('selectTasteRules byte budget & options', () => {
  it('enforces strict UTF-8 byte limits and never emits broken code points', () => {
    for (const budget of [900, 600, 360, 180, 64, 16, 0]) {
      const result = selectTasteRules({
        prompt: '帮我做一个 SaaS 数据分析仪表盘页面',
        maxBytes: budget,
      })

      expect(result.byteLength).toBe(Buffer.byteLength(result.prompt, 'utf8'))
      expect(result.byteLength).toBe(utf8ByteLength(result.prompt))
      expect(result.byteLength).toBeLessThanOrEqual(budget)
      expect(result.prompt).not.toContain('\uFFFD')

      if (budget === 0) {
        expect(result.prompt).toBe('')
        expect(result.truncated).toBe(true)
      }
      else if (budget <= 180) {
        expect(result.truncated).toBe(true)
        expect(result.prompt.length).toBeGreaterThan(0)
      }
    }
  })

  it('lets explicit scenario override prompt detection and supports universal-only fallback', () => {
    const overridden = selectTasteRules({
      prompt: 'Build an ecommerce storefront',
      scenario: 'editorial',
    })
    expect(overridden.scenario).toBe('editorial')
    expect(overridden.matchedBy).toBe('explicit')
    expect(overridden.prompt).toContain('[TDS Taste Guide: Editorial / Docs]')

    const universalOnly = selectTasteRules({
      prompt: 'Make a simple clean card',
    })
    expect(universalOnly.scenario).toBeNull()
    expect(universalOnly.matchedBy).toBe('universal-only')
    expect(universalOnly.card).toBeNull()
    expect(universalOnly.prompt).toContain('[TDS Taste Guardrails]')
    expect(universalOnly.byteLength).toBeLessThanOrEqual(TDS_TASTE_DEFAULT_MAX_BYTES)

    const noUniversalNoScenario = selectTasteRules({
      prompt: 'Make a simple clean card',
      includeUniversal: false,
    })
    expect(noUniversalNoScenario.prompt).toBe('')
    expect(noUniversalNoScenario.byteLength).toBe(0)
  })
})
