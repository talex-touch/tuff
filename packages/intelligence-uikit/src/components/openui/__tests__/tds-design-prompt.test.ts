import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditDesignAntiPatterns,
  buildTdsDesignArtifactPrompt,
  buildTdsDesignPrompt,
  buildTdsDirectedDesignPrompt,
  shouldInjectTdsDesignPrompt,
  TDS_DESIGN_PROMPT_MAX_BYTES,
  TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES,
  tdsDesignArtifactPrompt,
} from '../tds-design-prompt'
import {
  auditDesignAntiPatterns as auditFromPromptSubpath,
  buildTdsDesignPrompt as buildAliasFromPromptSubpath,
  buildTdsDirectedDesignPrompt as buildDirectedFromPromptSubpath,
  buildTdsDesignArtifactPrompt as buildFromPromptSubpath,
  tdsDesignArtifactPrompt as constantFromPromptSubpath,
  shouldInjectTdsDesignPrompt as detectFromPromptSubpath,
} from '../prompt'
import { TDS_DESIGN_DIRECTIONS } from '../tds-direction-dealer'
import { TDS_TASTE_SCENARIOS } from '../tds-taste-rules'
import {
  auditDesignAntiPatterns as auditFromRoot,
  buildTdsDirectedDesignPrompt as buildDirectedFromRoot,
  dealDesignDirections as dealFromRoot,
  formatDirectionProposal as formatProposalFromRoot,
  selectTasteRules as selectTasteFromRoot,
} from '../../../index'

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

describe('tds-design-prompt', () => {
  it('stays strictly under the 1200-byte UTF-8 budget and caches once per process', () => {
    const first = buildTdsDesignArtifactPrompt()
    const second = buildTdsDesignArtifactPrompt()

    expect(Object.is(first, second)).toBe(true)
    expect(Object.is(first, tdsDesignArtifactPrompt)).toBe(true)
    expect(Object.is(first, buildFromPromptSubpath())).toBe(true)
    expect(Object.is(first, constantFromPromptSubpath)).toBe(true)
    expect(detectFromPromptSubpath).toBe(shouldInjectTdsDesignPrompt)

    const byteLength = Buffer.byteLength(first, 'utf8')
    expect(byteLength).toBeGreaterThan(200)
    expect(byteLength).toBeLessThan(1200)
    expect(byteLength).toBeLessThan(TDS_DESIGN_PROMPT_MAX_BYTES)
    expect(new TextEncoder().encode(first).length).toBe(byteLength)
  })

  it('aligns every referenced --shell-* token and canvas hex with docs/design/tds/tokens.json', () => {
    const catalog = JSON.parse(readFileSync(TOKENS_JSON_PATH, 'utf8')) as TdsTokensCatalog
    const catalogShellTokens = new Set<string>([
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

    const prompt = buildTdsDesignArtifactPrompt()
    const referencedTokens = [...new Set(prompt.match(/--shell-[a-z0-9-]+/g) ?? [])]
    expect(referencedTokens.length).toBeGreaterThanOrEqual(6)

    for (const token of referencedTokens) {
      expect(catalogShellTokens.has(token), `Unknown token in prompt: ${token}`).toBe(true)
    }

    for (const requiredToken of [
      '--shell-bg',
      '--shell-surface',
      '--shell-text-primary',
      '--shell-text-secondary',
      '--shell-border',
      '--shell-primary',
    ]) {
      expect(prompt).toContain(requiredToken)
    }

    // Single-source canvas neutrals from tokens.json
    expect(catalog.themes.dark.shell['--shell-bg']).toBe('#141414')
    expect(catalog.themes.light.shell['--shell-bg']).toBe('#ffffff')
    expect(prompt).toContain('#141414')
    expect(prompt).toContain('#000000')
    expect(prompt).toContain('#ffffff')
  })

  it('encodes offline-safe asset, layout hygiene, contrast, and anti-slop rules', () => {
    const prompt = buildTdsDesignArtifactPrompt()

    // Offline-safe assets
    expect(prompt).toContain('http://')
    expect(prompt).toContain('https://')
    expect(prompt).toContain('<svg>')
    expect(prompt.toLowerCase()).toContain('system font')

    // Layout & contrast hygiene
    expect(prompt).toContain('100vh')
    expect(prompt).toContain('100vw')
    expect(prompt).toContain('100%')
    expect(prompt).toContain('4.5:1')
    expect(prompt).toContain('tabular-nums')

    // Anti-slop craft
    expect(prompt.toLowerCase()).toContain('gradient')
    expect(prompt.toLowerCase()).toContain('glow')
    expect(prompt).toContain('border-width >= 3px')
    expect(prompt.toLowerCase()).toContain('placeholder metrics')
    expect(prompt).toContain('Card-in-Card')
  })
})

describe('shouldInjectTdsDesignPrompt', () => {
  it('detects English and Chinese UI/HTML/SVG/prototype/design draft requests', () => {
    const positivePrompts = [
      'Build an HTML landing page for a developer tool',
      'Create a standalone SVG architecture diagram',
      'Design a mobile UI mockup for a podcast player',
      'Generate an interactive prototype for account settings',
      'Make a dark mode dashboard UI with tabular metrics',
      'Draft a wireframe and design draft for the onboarding flow',
      'Create a pricing card in HTML',
      'Draw an SVG badge icon for verified plugins',
      'Please fix the following TDS visual lint issues in `demo/page.html`',
      '帮我用 HTML 写一个产品落地页',
      '画一个 SVG 架构图展示数据流',
      '帮我设计一个移动端高保真原型',
      '生成一个暗黑模式的数据看板界面',
      '做一个简洁的登录页设计稿',
      '帮我生成一个交互原型和页面预览',
      '用 HTML 和 CSS 做一个仪表盘卡片',
      `${'Background context. '.repeat(220)}\nPlease design a standalone HTML mockup for this app.`,
    ]

    for (const text of positivePrompts) {
      expect(shouldInjectTdsDesignPrompt(text), `Expected true for: ${text.slice(0, 80)}`).toBe(true)
    }
  })

  it('stays silent on plain chat, git, math, and non-visual coding prompts', () => {
    const negativePrompts = [
      '',
      '   \n\t  ',
      'hello',
      '你好，今天怎么样？',
      'How do I rebase my feature branch onto origin/master?',
      'Why does git push --force-with-lease reject my commit?',
      'What is 2 + 2 * 10?',
      'Solve the quadratic equation x^2 - 5x + 6 = 0',
      'Explain TypeScript conditional types and infer keyword',
      'Fix the failing unit test in auth-service.test.ts',
      'Write a Python script to parse HTML and extract all links',
      'How do I strip HTML tags safely in JavaScript?',
      'Write a unit test for the dashboard store reducer',
      'Create an API endpoint for dashboard billing metrics',
      '帮我修一下 git rebase 冲突',
      '帮我写一个 Python 脚本解析 HTML 字符串',
      '写一个单元测试验证卡片排序逻辑',
      '解释一下 Rust 里的生命周期和借用检查器',
      '1+1 等于几？',
      'Plain non-visual server log line. '.repeat(220),
    ]

    for (const text of negativePrompts) {
      expect(shouldInjectTdsDesignPrompt(text), `Expected false for: ${text.slice(0, 80)}`).toBe(false)
    }
  })
})

describe('buildTdsDirectedDesignPrompt & backward-compatible options', () => {
  it('re-exports directed prompt, dealer, taste, and auditor APIs across root and openui-prompt subpaths', () => {
    expect(buildTdsDesignPrompt).toBe(buildTdsDesignArtifactPrompt)
    expect(buildAliasFromPromptSubpath).toBe(buildTdsDesignArtifactPrompt)
    expect(buildDirectedFromPromptSubpath).toBe(buildTdsDirectedDesignPrompt)
    expect(auditFromPromptSubpath).toBe(auditDesignAntiPatterns)
    expect(buildDirectedFromRoot).toBe(buildTdsDirectedDesignPrompt)
    expect(auditFromRoot).toBe(auditDesignAntiPatterns)
    expect(dealFromRoot).toBeTypeOf('function')
    expect(formatProposalFromRoot).toBeTypeOf('function')
    expect(selectTasteFromRoot).toBeTypeOf('function')

    // Passing empty options keeps the exact process-cached < 1.2 KB compact contract.
    const base = buildTdsDesignArtifactPrompt()
    expect(Object.is(buildTdsDesignArtifactPrompt({}), base)).toBe(true)
    expect(Object.is(buildTdsDesignPrompt(), base)).toBe(true)
  })

  it('layers direction + scenario Taste card on top of base prompt while staying strictly <= 2.6 KB across every combination', () => {
    const catalog = JSON.parse(readFileSync(TOKENS_JSON_PATH, 'utf8')) as TdsTokensCatalog
    const catalogShellTokens = new Set<string>([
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

    expect(TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES).toBe(2600)

    for (const direction of TDS_DESIGN_DIRECTIONS) {
      for (const scenario of TDS_TASTE_SCENARIOS) {
        const directed = buildTdsDirectedDesignPrompt({
          directionId: direction.id,
          scenario,
          includeTasteRules: true,
        })
        const byteLength = Buffer.byteLength(directed, 'utf8')
        expect(byteLength, `${direction.id}+${scenario} exceeded 2600B`).toBeLessThanOrEqual(
          TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES,
        )
        expect(directed).toContain('[TDS Visual Artifact Contract]')
        expect(directed).toContain(`[TDS Visual Direction: ${direction.name} (${direction.id})]`)
        expect(directed).toContain('[TDS Taste Guide:')

        for (const token of directed.match(/--shell-[a-z0-9-]+/g) ?? []) {
          expect(
            catalogShellTokens.has(token),
            `Unknown --shell-* token ${token} in ${direction.id}+${scenario}`,
          ).toBe(true)
        }
      }
    }
  })

  it('supports opt-in options on buildTdsDesignArtifactPrompt, includeTasteRules: false, prompt detection, and tight maxBytes', () => {
    const withPrompt = buildTdsDesignArtifactPrompt({
      directionId: 'warm-paper-studio',
      prompt: '帮我做一个博客文章阅读页原型',
    })
    expect(withPrompt).toContain('[TDS Visual Direction: Warm Paper Studio (warm-paper-studio)]')
    expect(withPrompt).toContain('[TDS Taste Guide: Editorial / Docs]')
    expect(Buffer.byteLength(withPrompt, 'utf8')).toBeLessThanOrEqual(TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES)

    const withoutTaste = buildTdsDirectedDesignPrompt({
      directionId: 'obsidian-instrument',
      scenario: 'dashboard',
      includeTasteRules: false,
    })
    expect(withoutTaste).toContain('[TDS Visual Direction: Obsidian Instrument (obsidian-instrument)]')
    expect(withoutTaste).not.toContain('[TDS Taste Guide:')
    expect(withoutTaste).not.toContain('[TDS Taste Guardrails]')

    const explicitDirection = TDS_DESIGN_DIRECTIONS.find(d => d.id === 'botanical-organic')!
    const precedence = buildTdsDirectedDesignPrompt({
      directionId: 'editorial-swiss',
      direction: explicitDirection,
      includeTasteRules: false,
    })
    expect(precedence).toContain('Botanical Organic (botanical-organic)')
    expect(precedence).not.toContain('Editorial Swiss')

    const tight = buildTdsDirectedDesignPrompt({
      directionId: 'kinetic-poster',
      scenario: 'landing',
      maxBytes: 1500,
    })
    expect(Buffer.byteLength(tight, 'utf8')).toBeLessThanOrEqual(1500)
    expect(tight).toContain('[TDS Visual Artifact Contract]')

    expect(buildTdsDirectedDesignPrompt({ maxBytes: 0 })).toBe('')
  })
})

describe('auditDesignAntiPatterns', () => {
  it('passes clean TDS-aligned standalone HTML/SVG without penalizing token fallbacks or SVG xmlns', () => {
    const cleanArtifact = `<!doctype html>
<html lang="en">
<head>
  <style>
    :root {
      --shell-bg: #141414;
      --shell-surface: #1c1c1e;
      --shell-border: #333335;
      --shell-text-primary: #f5f5f7;
      --shell-text-secondary: #aeaeb2;
      --shell-primary: #4e9ae6;
      --shell-on-primary: #0a2540;
    }
    body {
      margin: 0;
      min-height: 100%;
      background: var(--shell-bg, #141414);
      color: var(--shell-text-primary, #f5f5f7);
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 14px;
    }
    .panel {
      background: var(--shell-surface, #1c1c1e);
      border: 1px solid var(--shell-border, #333335);
      border-radius: 10px;
      padding: 16px;
    }
    .cta {
      background: var(--shell-primary, #4e9ae6);
      color: var(--shell-on-primary, #0a2540);
      font-variant-numeric: tabular-nums;
    }
  </style>
</head>
<body>
  <main class="panel">
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="6" fill="currentColor" />
    </svg>
    <h1>Cluster Latency</h1>
    <p>Median p50 response time: 42ms</p>
    <button class="cta">Export Report</button>
  </main>
</body>
</html>`

    const report = auditDesignAntiPatterns(cleanArtifact)
    expect(report.passed).toBe(true)
    expect(report.score).toBe(100)
    expect(report.findings).toEqual([])
    expect(report.counts).toEqual({ total: 0, errors: 0, warnings: 0, infos: 0 })

    expect(auditDesignAntiPatterns('').passed).toBe(true)
  })

  it('flags AI-slop purple gradients, missing semantic tokens, raw hex clutter, #000000, 100vh, remote URLs, thick borders, and placeholder/emoji slop', () => {
    const slopArtifact = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />
  <style>
    body {
      height: 100vh;
      background: #000000;
      color: #eeeeee;
    }
    .hero-title {
      background: linear-gradient(135deg, #6366f1, #a855f7, #ec4899);
      -webkit-background-clip: text;
      color: transparent;
    }
    .card {
      background: #111222;
      border: 4px solid #334455;
      box-shadow: 0 0 36px rgba(168, 85, 247, 0.7);
      color: #667788;
      outline-color: #99aabb;
      caret-color: #ccddee;
      accent-color: #ff1122;
    }
  </style>
</head>
<body>
  <h1 class="hero-title">🚀 Next-Gen AI Platform</h1>
  <p>Lorem ipsum dolor sit amet for Acme Corp.</p>
</body>
</html>`

    const report = auditDesignAntiPatterns(slopArtifact)
    const ruleIds = new Set(report.findings.map(f => f.ruleId))

    expect(report.passed).toBe(false)
    expect(report.score).toBeLessThan(30)
    expect(ruleIds.has('purple-slop-gradient')).toBe(true)
    expect(ruleIds.has('gradient-clip-text')).toBe(true)
    expect(ruleIds.has('pure-black-canvas')).toBe(true)
    expect(ruleIds.has('viewport-unit-canvas')).toBe(true)
    expect(ruleIds.has('remote-asset-url')).toBe(true)
    expect(ruleIds.has('heavy-glow-or-thick-border')).toBe(true)
    expect(ruleIds.has('missing-semantic-tokens')).toBe(true)
    expect(ruleIds.has('excessive-inline-hex')).toBe(true)
    expect(ruleIds.has('placeholder-slop')).toBe(true)
    expect(ruleIds.has('emoji-ui-icon')).toBe(true)
    expect(report.counts.errors).toBe(2)
    expect(report.counts.warnings).toBeGreaterThanOrEqual(6)
    expect(report.counts.infos).toBe(2)

    // Supports Tailwind purple-to-pink slop and fixedFrame opt-out.
    const tailwindSlop = `<div class="h-screen bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 bg-clip-text">Hero</div>`
    const twReport = auditDesignAntiPatterns(tailwindSlop, { fixedFrame: false })
    const twIds = new Set(twReport.findings.map(f => f.ruleId))
    expect(twIds.has('purple-slop-gradient')).toBe(true)
    expect(twIds.has('gradient-clip-text')).toBe(true)
    expect(twIds.has('viewport-unit-canvas')).toBe(false)

    // Flags remote SVG <image>/<use> href/xlink:href and does not exempt w3.org asset URLs,
    // while keeping xmlns namespace declarations and local fragment references exempt.
    const svgRemoteImage = `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://cdn.example.com/photo.png"/></svg>`
    expect(auditDesignAntiPatterns(svgRemoteImage).findings.some(f => f.ruleId === 'remote-asset-url')).toBe(true)

    const svgRemoteUse = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://cdn.example.com/sprite.svg#icon"/></svg>`
    expect(auditDesignAntiPatterns(svgRemoteUse).findings.some(f => f.ruleId === 'remote-asset-url')).toBe(true)

    const w3Asset = `<img src="https://www.w3.org/2000/svg/logo.svg" />`
    expect(auditDesignAntiPatterns(w3Asset).findings.some(f => f.ruleId === 'remote-asset-url')).toBe(true)

    const svgLocalUse = `<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="icon"/></defs><use href="#icon"/></svg>`
    expect(auditDesignAntiPatterns(svgLocalUse).findings.some(f => f.ruleId === 'remote-asset-url')).toBe(false)
  })
})
