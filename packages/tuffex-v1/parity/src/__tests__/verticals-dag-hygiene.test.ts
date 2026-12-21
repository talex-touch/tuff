import type { TxV1VerticalComponentMeta } from '@talex-touch/tuffex-v1-machines'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  TX_V1_AI_PACKAGE_META,
  TxV1AiComposer,
  TxV1ChatMessage,
  TxV1ThinkingBlock,
  TxV1ToolCallCard,
} from '@talex-touch/tuffex-v1-ai'
import {
  computeBarGeometry,
  computeSparkGeometry,
  TX_V1_CHARTS_PACKAGE_META,
  TxV1BarChart,
  TxV1SparkChart,
} from '@talex-touch/tuffex-v1-charts'
import {
  sanitizeMarkdownUrl,
  tokenizeCodeLine,
  TX_V1_EDITORS_PACKAGE_META,
  TxV1CodeBlock,
  TxV1MarkdownPreview,
} from '@talex-touch/tuffex-v1-editors'
import {
  FX_REFRACTION_RENDERER,
  registerTuffexV1FxSurface,
  TX_V1_FX_PACKAGE_META,
  TxV1BorderBeam,
  TxV1GlassPanel,
  TxV1SurfaceProvider,
} from '@talex-touch/tuffex-v1-fx'
import {
  buildTuffexV1Registry,
  composeTuffexV1FullRegistry,
  handleTuffexV1McpToolCall,
  validateTuffexV1Markup,
} from '@talex-touch/tuffex-v1-machines'
import {
  parseAnsiLine,
  stripAnsi,
  TX_V1_TERMINAL_PACKAGE_META,
  TxV1AnsiLine,
  TxV1TerminalFrame,
} from '@talex-touch/tuffex-v1-terminal'
import {
  getTxV1SurfaceRenderer,
  hasTxV1SurfaceRenderer,
  resetTxV1SurfaceRenderersForTest,
  TxCard,
  TxSurfaceProvider,
} from '@talex-touch/tuffex-v1-vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'

const currentDir = dirname(fileURLToPath(import.meta.url))
const v1Root = resolve(currentDir, '../../..')

const L0_PACKAGES = ['tokens', 'styles', 'machines'] as const
const L1_PACKAGES = ['vue', 'react', 'wc'] as const
const L2_VERTICALS = ['fx', 'ai', 'charts', 'editors', 'terminal'] as const
const ALL_PUBLISHABLE = [...L0_PACKAGES, ...L1_PACKAGES, ...L2_VERTICALS] as const

const ALL_VERTICAL_METAS = [
  TX_V1_FX_PACKAGE_META,
  TX_V1_AI_PACKAGE_META,
  TX_V1_CHARTS_PACKAGE_META,
  TX_V1_EDITORS_PACKAGE_META,
  TX_V1_TERMINAL_PACKAGE_META,
] as const

const BANNED_L1_HEAVY_DEPS = [
  '@xterm/',
  '@codemirror/',
  '@lezer/',
  'd3-',
  'echarts',
  'three',
  'gsap',
  'shiki',
  '@shikijs/',
  'mermaid',
  'katex',
  'yaml',
  '@better-scroll/',
] as const

interface PackageJson {
  name: string
  type?: string
  license?: string
  exports?: Record<string, unknown>
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function readPkgJson(dirName: string): PackageJson {
  return JSON.parse(readFileSync(join(v1Root, dirName, 'package.json'), 'utf8')) as PackageJson
}

function collectFiles(dir: string, ext: string): string[] {
  if (!existsSync(dir))
    return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory())
      out.push(...collectFiles(full, ext))
    else if (entry.name.endsWith(ext))
      out.push(full)
  }
  return out
}

function collectRuntimeSpecifiers(source: string): string[] {
  const specs: string[] = []
  const staticRe = /\bfrom\s+['"]([^'"]+)['"]/g
  const sideEffectRe = /\bimport\s+['"]([^'"]+)['"]/g
  const dynamicRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const re of [staticRe, sideEffectRe, dynamicRe]) {
    for (const match of source.matchAll(re)) {
      if (match[1])
        specs.push(match[1])
    }
  }
  return specs
}

afterEach(() => {
  resetTxV1SurfaceRenderersForTest()
})

describe('tuffex-v1 L2 vertical architecture, DAG, and bundle hygiene', () => {
  it('ships valid MIT ESM manifests and compiled dist artifacts for all 5 L2 vertical packages', () => {
    for (const vertical of L2_VERTICALS) {
      const pkg = readPkgJson(vertical)
      expect(pkg.name).toBe(`@talex-touch/tuffex-v1-${vertical}`)
      expect(pkg.type).toBe('module')
      expect(pkg.license).toBe('MIT')
      expect(pkg.exports?.['.']).toBeDefined()
      expect(pkg.exports?.['./style.css']).toBe('./dist/style.css')

      const distDir = join(v1Root, vertical, 'dist')
      expect(existsSync(join(distDir, 'index.js')), `${vertical}/dist/index.js must exist`).toBe(true)
      expect(existsSync(join(distDir, 'index.d.ts')), `${vertical}/dist/index.d.ts must exist`).toBe(true)
      expect(existsSync(join(distDir, 'style.css')), `${vertical}/dist/style.css must exist`).toBe(true)
    }
  })

  it('enforces strict L0 -> L1 -> L2 layer DAG with zero cross-vertical imports and zero cycles', () => {
    const graph = new Map<string, string[]>()
    const verticalPkgNames = new Set(L2_VERTICALS.map(v => `@talex-touch/tuffex-v1-${v}`))
    const l1PkgNames = new Set(L1_PACKAGES.map(p => `@talex-touch/tuffex-v1-${p}`))

    for (const dirName of ALL_PUBLISHABLE) {
      const pkg = readPkgJson(dirName)
      const runtimeDeps = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
      ]
      const internalDeps = runtimeDeps.filter(dep => dep.startsWith('@talex-touch/tuffex-v1-'))
      graph.set(pkg.name, internalDeps)

      if ((L0_PACKAGES as readonly string[]).includes(dirName)) {
        for (const dep of internalDeps) {
          expect(l1PkgNames.has(dep), `L0 ${pkg.name} must not depend on L1 ${dep}`).toBe(false)
          expect(verticalPkgNames.has(dep), `L0 ${pkg.name} must not depend on L2 ${dep}`).toBe(false)
        }
      }

      if ((L1_PACKAGES as readonly string[]).includes(dirName)) {
        for (const dep of internalDeps) {
          expect(verticalPkgNames.has(dep), `L1 ${pkg.name} must not depend on L2 ${dep}`).toBe(false)
        }
        const allDeps = [
          ...runtimeDeps,
          ...Object.keys(pkg.devDependencies ?? {}),
        ]
        for (const dep of allDeps) {
          for (const banned of BANNED_L1_HEAVY_DEPS) {
            expect(dep.startsWith(banned), `L1 ${pkg.name} must not pull banned heavy dep ${dep}`).toBe(false)
          }
        }
      }

      if ((L2_VERTICALS as readonly string[]).includes(dirName)) {
        // Check package.json dependencies
        for (const dep of internalDeps) {
          expect(verticalPkgNames.has(dep), `L2 ${pkg.name} must not depend on sibling vertical ${dep}`).toBe(false)
        }
        // Check source imports for zero cross-vertical coupling
        const srcFiles = collectFiles(join(v1Root, dirName, 'src'), '.ts')
        expect(srcFiles.length).toBeGreaterThan(0)
        for (const file of srcFiles) {
          const specs = collectRuntimeSpecifiers(readFileSync(file, 'utf8'))
          for (const spec of specs) {
            expect(
              verticalPkgNames.has(spec) || /(?:\.\.\/)+(?:fx|ai|charts|editors|terminal)(?:\/|$)/.test(spec),
              `${file} must not import another L2 vertical (${spec})`,
            ).toBe(false)
          }
        }
      }
    }

    // Formal DFS cycle detection across the entire workspace graph
    const visiting = new Set<string>()
    const visited = new Set<string>()
    function dfs(node: string): void {
      if (visited.has(node))
        return
      expect(visiting.has(node), `Cycle detected at ${node}`).toBe(false)
      visiting.add(node)
      for (const next of graph.get(node) ?? [])
        dfs(next)
      visiting.delete(node)
      visited.add(node)
    }

    for (const node of graph.keys())
      dfs(node)
  })

  it('enforces zero CSS imports in built JS and strict token CSS contract across all 5 verticals', () => {
    for (const dirName of ALL_PUBLISHABLE) {
      const jsFiles = collectFiles(join(v1Root, dirName, 'dist'), '.js')
      for (const file of jsFiles) {
        const content = readFileSync(file, 'utf8')
        expect(content, `${file} must not contain runtime CSS imports`).not.toMatch(/import\s+['"][^'"]+\.css['"]/)
      }
    }

    // Extract every defined --tx-* token from tokens/dist/tokens.css
    const tokensCss = readFileSync(join(v1Root, 'tokens/dist/tokens.css'), 'utf8')
    const definedTokens = new Set<string>()
    for (const match of tokensCss.matchAll(/(--tx-[a-z0-9-]+)\s*:/g)) {
      if (match[1])
        definedTokens.add(match[1])
    }
    expect(definedTokens.size).toBeGreaterThan(40)

    for (const vertical of L2_VERTICALS) {
      const css = readFileSync(join(v1Root, vertical, 'dist/style.css'), 'utf8')
      const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')

      expect(withoutComments, `${vertical}/dist/style.css must use @layer components.tuffex`).toMatch(
        /@layer\s+components\.tuffex\s*\{/,
      )
      expect(withoutComments).not.toMatch(/@layer\s[^;]+\butilities\b/)
      expect(withoutComments).not.toMatch(/#[0-9a-f]{3,8}\b/i)
      expect(withoutComments).not.toMatch(/\brgba?\s*\(/i)
      expect(withoutComments).not.toContain('!important')
      expect(withoutComments).not.toMatch(/\[data-v-|:deep\(/)
      expect(withoutComments).not.toMatch(/\bfont-weight:\s*(?:700|bold)\b/i)

      for (const match of withoutComments.matchAll(/\bz-index\s*:\s*(\d+)/g)) {
        expect(Number(match[1])).toBeLessThan(100)
      }

      for (const match of withoutComments.matchAll(/\btransition\s*:([^;]+);/g)) {
        expect(match[1]).not.toMatch(/\b(?:background-color|border-color|color|all)\b/i)
      }

      // Every var(--tx-...) without an explicit fallback must exist in tokens.css
      for (const match of withoutComments.matchAll(/var\(\s*(--tx-[a-z0-9-]+)\s*(,?)/g)) {
        const tokenName = match[1]
        const hasFallback = match[2] === ','
        if (tokenName && !hasFallback) {
          expect(
            definedTokens.has(tokenName),
            `${vertical}/dist/style.css references undefined token ${tokenName}`,
          ).toBe(true)
        }
      }
    }
  })

  it('composes core 64-component registry with all 5 L2 verticals and powers MCP discovery/validation', () => {
    const core = buildTuffexV1Registry()
    expect(core.count).toBe(64)

    const full = composeTuffexV1FullRegistry(ALL_VERTICAL_METAS)
    expect(full.count).toBe(64)
    expect(full.verticalPackageCount).toBe(5)
    expect(full.verticalComponentCount).toBe(13)
    expect(full.totalComponentCount).toBe(77)

    const allNames = new Set<string>([
      ...full.components.map(c => c.name),
      ...full.verticals.flatMap(v => v.components.map(c => c.name)),
    ])
    expect(allNames.size).toBe(77)

    const listed = handleTuffexV1McpToolCall(
      'tuffex_list_components',
      { includeVerticals: true, category: 'fx' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(listed.total).toBe(3)
    const listedComponents = listed.components as readonly { name: string }[]
    expect(listedComponents.map(c => c.name)).toEqual([
      'TxV1SurfaceProvider',
      'TxV1BorderBeam',
      'TxV1GlassPanel',
    ])

    const fetched = handleTuffexV1McpToolCall(
      'tuffex_get_component',
      { name: 'TxV1TerminalFrame' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(fetched.found).toBe(true)
    expect((fetched.component as { packageName?: string }).packageName).toBe('@talex-touch/tuffex-v1-terminal')

    const allVerticalComps = full.verticals.flatMap(v => v.components)
    const validReport = validateTuffexV1Markup(
      '<TxV1GlassPanel role="chrome"><TxV1ChatMessage role="assistant">ok</TxV1ChatMessage></TxV1GlassPanel>',
      allVerticalComps,
    )
    expect(validReport.valid).toBe(true)
  })
})

describe('tuffex-v1 L2 vertical component behavior and surface isolation', () => {
  it('fx: registers refraction via L1 inversion registry, enforces chrome vs content isolation, and degrades cleanly', () => {
    // Before registration, chrome glass panel degrades gracefully to solid
    expect(hasTxV1SurfaceRenderer('refraction')).toBe(false)
    const degraded = mount(defineComponent({
      setup: () => () => h(TxSurfaceProvider, { mode: 'refraction', scope: 'chrome' }, () => [
        h(TxV1GlassPanel, { role: 'chrome' }, () => 'Unregistered chrome'),
      ]),
    }))
    const degradedPanel = degraded.find('[data-tx-component="glass-panel"]')
    expect(degradedPanel.attributes('data-surface')).toBe('elevated')
    expect(degradedPanel.attributes('data-fx-degraded')).toBe('true')
    degraded.unmount()

    // Default TxV1SurfaceProvider (mode="refraction", scope="all"): both chrome and content adopt refraction
    const defaultAll = mount(defineComponent({
      setup: () => () => h(TxV1SurfaceProvider, null, () => [
        h(TxV1GlassPanel, { role: 'chrome' }, () => 'Default Chrome'),
        h(TxV1GlassPanel, { role: 'content' }, () => 'Default Content'),
        h(TxCard, null, () => 'Default Card'),
        h(TxV1BorderBeam, { active: true }, () => 'Default Beam'),
      ]),
    }))
    const defaultPanels = defaultAll.findAll('[data-tx-component="glass-panel"]')
    expect(defaultPanels[0]?.attributes('data-surface')).toBe('refraction')
    expect(defaultPanels[1]?.attributes('data-surface')).toBe('refraction')
    expect(defaultAll.find('[data-tx-component="card"]').attributes('data-surface')).toBe('refraction')
    expect(defaultAll.find('[data-tx-component="border-beam"]').attributes('data-surface')).toBe('refraction')
    defaultAll.unmount()

    // With TxV1SurfaceProvider (refraction registered, explicit scope="chrome"): chrome adopts refraction, content stays solid
    const active = mount(defineComponent({
      setup: () => () => h(TxV1SurfaceProvider, { mode: 'refraction', scope: 'chrome' }, () => [
        h(TxV1GlassPanel, { role: 'chrome', blur: 'lg' }, () => 'Floating HUD'),
        h(TxV1GlassPanel, { role: 'content' }, () => 'Content Panel'),
        h(TxCard, null, () => 'Core Solid Card'),
        h(TxV1BorderBeam, { active: true }, () => 'Streaming Container'),
      ]),
    }))

    // Provider-scoped registration must not leak into global SSR registry state
    expect(hasTxV1SurfaceRenderer('refraction')).toBe(false)
    expect(FX_REFRACTION_RENDERER.id).toBe('@talex-touch/tuffex-v1-fx/refraction')

    const panels = active.findAll('[data-tx-component="glass-panel"]')
    expect(panels[0]?.attributes('data-surface')).toBe('refraction')
    expect(panels[0]?.attributes('data-fx-renderer')).toBe('@talex-touch/tuffex-v1-fx/refraction')
    expect(panels[0]?.attributes('data-fx-degraded')).toBeUndefined()
    expect(panels[1]?.attributes('data-surface')).toBe('solid')

    expect(active.find('[data-tx-component="card"]').attributes('data-surface')).toBe('solid')
    const beam = active.find('[data-tx-component="border-beam"]')
    expect(beam.attributes('data-surface')).toBe('solid')
    expect(beam.attributes('data-active')).toBe('true')
    expect(beam.find('[data-tx-part="beam"]').exists()).toBe(true)
    active.unmount()

    // Explicit registration helper returns idempotent unregister
    resetTxV1SurfaceRenderersForTest()
    const unregister = registerTuffexV1FxSurface()
    expect(hasTxV1SurfaceRenderer('refraction')).toBe(true)
    unregister()
    expect(hasTxV1SurfaceRenderer('refraction')).toBe(false)
  })

  it('ai: renders chat message streaming cursor, collapsible tool call/thinking cards, and keyboard composer', async () => {
    const submitted: string[] = []
    let stopped = 0

    const wrapper = mount(defineComponent({
      setup: () => () => h('div', [
        h(TxV1ChatMessage, {
          role: 'assistant',
          author: 'Tuff Agent',
          status: 'streaming',
          timestamp: '07:10',
        }, () => 'Running diagnostics...'),
        h(TxV1ToolCallCard, {
          name: 'tuffex_validate_sfc',
          status: 'success',
          durationMs: 142,
          input: { source: '<TxCard />' },
          output: { valid: true },
        }),
        h(TxV1ThinkingBlock, {
          status: 'thinking',
          steps: ['Inspect L2 DAG', 'Verify CSS contract'],
        }),
        h(TxV1AiComposer, {
          modelValue: 'Audit surface isolation',
          onSubmit: (val: string) => submitted.push(val),
          onStop: () => { stopped += 1 },
        }),
      ]),
    }))

    expect(wrapper.find('[data-tx-component="chat-message"] [data-tx-part="cursor"]').exists()).toBe(true)

    const toolTrigger = wrapper.find('[data-tx-component="tool-call-card"] [data-tx-part="trigger"]')
    expect(toolTrigger.attributes('aria-expanded')).toBe('false')
    await toolTrigger.trigger('click')
    expect(toolTrigger.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-tx-component="tool-call-card"] [data-tx-part="payload"]').text()).toContain('TxCard')

    const thinkingTrigger = wrapper.find('[data-tx-component="thinking-block"] [data-tx-part="trigger"]')
    expect(thinkingTrigger.attributes('aria-expanded')).toBe('false')
    await thinkingTrigger.trigger('click')
    expect(thinkingTrigger.attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('[data-tx-component="thinking-block"] li').length).toBe(2)

    const textarea = wrapper.find('[data-tx-component="ai-composer"] textarea')
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(submitted).toEqual([])
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false })
    expect(submitted).toEqual(['Audit surface isolation'])

    wrapper.unmount()

    const streamingComposer = mount(TxV1AiComposer, {
      props: {
        modelValue: '',
        streaming: true,
        onStop: () => { stopped += 1 },
      },
    })
    await streamingComposer.find('button').trigger('click')
    expect(stopped).toBe(1)
    streamingComposer.unmount()
  })

  it('charts: computes pure SVG spark & bar geometry and handles interactive selection', async () => {
    const single = computeSparkGeometry([42], { width: 120, height: 40 })
    expect(single.points.length).toBe(1)
    expect(computeSparkGeometry([], { width: 120, height: 40 }).points.length).toBe(0)

    const bars = computeBarGeometry([
      { id: 'fx', label: 'FX', value: 3 },
      { id: 'ai', label: 'AI', value: 4 },
    ], { width: 320, height: 180 })
    expect(bars.bars.length).toBe(2)
    expect(bars.max).toBe(4)

    const selected: string[] = []
    const wrapper = mount(defineComponent({
      setup: () => () => h('div', [
        h(TxV1SparkChart, {
          data: [12, 24, 18, 36, 48],
          showArea: true,
          showDots: true,
          tone: 'success',
        }),
        h(TxV1BarChart, {
          data: [
            { id: 'core', label: 'Core', value: 64, tone: 'primary' },
            { id: 'verticals', label: 'Verticals', value: 12, tone: 'info' },
          ],
          onSelect: (payload: { datum: { id?: string } }) => {
            if (payload.datum.id)
              selected.push(payload.datum.id)
          },
        }),
      ]),
    }))

    expect(wrapper.find('[data-tx-component="spark-chart"] [data-tx-part="line"]').exists()).toBe(true)
    expect(wrapper.find('[data-tx-component="spark-chart"] [data-tx-part="area"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-tx-component="spark-chart"] [data-tx-part="dot"]').length).toBe(5)

    const barRects = wrapper.findAll('[data-tx-component="bar-chart"] [data-tx-part="bar"]')
    expect(barRects.length).toBe(2)
    await barRects[1]!.trigger('click')
    await nextTick()
    expect(selected).toEqual(['verticals'])
    expect(barRects[1]!.attributes('data-selected')).toBe('true')
    wrapper.unmount()
  })

  it('editors: tokenizes code safely and neutralizes raw HTML and javascript: XSS in markdown preview', async () => {
    const tokens = tokenizeCodeLine('export const mode = "solid" // ok', 'ts')
    expect(tokens.some(t => t.kind === 'keyword' && t.text === 'export')).toBe(true)
    expect(tokens.some(t => t.kind === 'string' && t.text === '"solid"')).toBe(true)
    expect(tokens.some(t => t.kind === 'comment')).toBe(true)

    expect(sanitizeMarkdownUrl('https://tuffex.tagzxia.com')).toBe('https://tuffex.tagzxia.com')
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBeNull()

    const copied: string[] = []
    const xssMarkdown = [
      '# Safe Title',
      '',
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '',
      'Try [blocked link](javascript:alert(1)) and [safe link](https://tuffex.tagzxia.com).',
    ].join('\n')

    const wrapper = mount(defineComponent({
      setup: () => () => h('div', [
        h(TxV1CodeBlock, {
          code: 'const x = 1\nconst y = 2',
          language: 'ts',
          filename: 'demo.ts',
          highlightLines: [2],
          onCopy: (text: string) => copied.push(text),
        }),
        h(TxV1MarkdownPreview, {
          source: xssMarkdown,
        }),
      ]),
    }))

    expect(wrapper.findAll('[data-tx-component="code-block"] [data-highlighted="true"]').length).toBe(1)
    await wrapper.find('[data-tx-component="code-block"] button').trigger('click')
    expect(copied).toEqual(['const x = 1\nconst y = 2'])

    const md = wrapper.find('[data-tx-component="markdown-preview"]')
    expect(md.find('script').exists()).toBe(false)
    expect(md.find('img').exists()).toBe(false)
    expect(md.find('a[href^="javascript:"]').exists()).toBe(false)
    expect(md.find('[data-sanitized-href="true"]').exists()).toBe(true)
    expect(md.find('a[href="https://tuffex.tagzxia.com"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('terminal: parses ANSI SGR colors, strips OSC/cursor escapes, stays solid under chrome refraction, and copies clean text', async () => {
    const rawLine = '\u001B[1;32mPASS\u001B[0m \u001B]8;;https://evil.example\u0007link\u001B]8;;\u0007 \u001B[2K\u001B[31merr\u001B[0m'
    const spans = parseAnsiLine(rawLine)
    expect(spans[0]).toMatchObject({ text: 'PASS', fg: 'green', bold: true })
    expect(spans.some(s => s.text === 'err' && s.fg === 'red')).toBe(true)
    expect(stripAnsi(rawLine)).toBe('PASS link err')

    const copiedLogs: string[] = []
    const wrapper = mount(defineComponent({
      setup: () => () => h(TxV1SurfaceProvider, { mode: 'refraction', scope: 'chrome' }, () => [
        h(TxV1TerminalFrame, {
          title: 'Parity Runner',
          cwd: 'packages/tuffex-v1/parity',
          status: 'success',
          showLineNumbers: true,
          lines: [
            { text: '\u001B[36m$ vitest run\u001B[0m', level: 'command' },
            rawLine,
          ],
          onCopy: (plain: string) => copiedLogs.push(plain),
        }),
        h(TxV1AnsiLine, { text: '\u001B[33mwarn\u001B[0m' }),
      ]),
    }))

    const frame = wrapper.find('[data-tx-component="terminal-frame"]')
    expect(frame.attributes('data-surface')).toBe('solid')
    expect(frame.find('[role="log"]').exists()).toBe(true)
    expect(frame.find('[data-fg="green"][data-bold="true"]').text()).toBe('PASS')

    await frame.find('button').trigger('click')
    expect(copiedLogs).toEqual(['$ vitest run\nPASS link err'])
    wrapper.unmount()
  })

  it('prevents SSR surface renderer leaks, keeps sibling disposers independent, enforces component prop enums/roles/MCP schemas, and bounds dense bar charts', async () => {
    resetTxV1SurfaceRenderersForTest()

    // 1. Subtree-scoped provider never leaks across sequential mounts (autoRegister=false -> true -> false).
    const renderMode = (autoRegister: boolean): string | undefined => {
      const w = mount(defineComponent({
        setup: () => () => h(TxV1SurfaceProvider, { mode: 'refraction', scope: 'chrome', autoRegister }, () => [
          h(TxV1GlassPanel, { role: 'chrome' }, () => 'Panel'),
        ]),
      }))
      const surface = w.find('[data-tx-component="glass-panel"]').attributes('data-surface')
      w.unmount()
      return surface
    }

    expect(renderMode(false)).toBe('elevated')
    expect(renderMode(true)).toBe('refraction')
    expect(renderMode(false)).toBe('elevated')
    expect(getTxV1SurfaceRenderer('refraction')).toBeUndefined()

    // 2. Sibling registerTuffexV1FxSurface() handles own independent tokens.
    const disposeA = registerTuffexV1FxSurface()
    const disposeB = registerTuffexV1FxSurface()
    expect(getTxV1SurfaceRenderer('refraction')?.id).toBe('@talex-touch/tuffex-v1-fx/refraction')
    disposeA()
    expect(getTxV1SurfaceRenderer('refraction')?.id).toBe('@talex-touch/tuffex-v1-fx/refraction')
    disposeB()
    expect(getTxV1SurfaceRenderer('refraction')).toBeUndefined()

    // 3. Component-specific prop enums accept TxV1BorderBeam variant="aurora" and reject invalid values.
    const allVerticals: readonly TxV1VerticalComponentMeta[] = ALL_VERTICAL_METAS.flatMap(
      (pkg): readonly TxV1VerticalComponentMeta[] => pkg.components,
    )
    const beamValid = validateTuffexV1Markup('<TxV1BorderBeam variant="aurora" />', allVerticals)
    expect(beamValid.valid).toBe(true)
    expect(beamValid.diagnostics).toEqual([])
    const beamInvalid = validateTuffexV1Markup('<TxV1BorderBeam variant="neon" />', allVerticals)
    expect(beamInvalid.valid).toBe(false)
    expect(beamInvalid.diagnostics[0]?.rule).toBe('invalid-enum-value')

    // 4. Quote-aware attribute parsing ignores quoted inner strings and data-role prefixes,
    //    and restricts role overrides to components declaring propEnums.role.
    const contentGlass = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<TxV1GlassPanel data-role="chrome" role="content" surface="refraction">Content</TxV1GlassPanel>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(contentGlass.isolated).toBe(false)
    expect((contentGlass.violations as unknown[]).length).toBe(1)

    const quotedTitleGlass = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<TxV1GlassPanel title=\'Use role="chrome"\' role="content" surface="refraction"/>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(quotedTitleGlass.isolated).toBe(false)
    expect((quotedTitleGlass.violations as unknown[]).length).toBe(1)

    const fixedContentBeam = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<TxV1BorderBeam role="chrome" surface="refraction">Content</TxV1BorderBeam>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(fixedContentBeam.isolated).toBe(false)
    expect((fixedContentBeam.violations as unknown[]).length).toBe(1)

    const wrappedInCommentAttrDiv = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<div title="<!--"><TxV1BorderBeam role="chrome" surface="refraction"/></div>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(wrappedInCommentAttrDiv.isolated).toBe(false)
    expect((wrappedInCommentAttrDiv.violations as unknown[]).length).toBe(1)

    const afterInterpolationLessThan = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<div>{{a<b}}<TxV1BorderBeam role="chrome" surface="refraction"/></div>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(afterInterpolationLessThan.isolated).toBe(false)
    expect((afterInterpolationLessThan.violations as unknown[]).length).toBe(1)

    const afterQuotedMustache = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<div>{{ /\'/.test(a) }}<TxV1BorderBeam role="chrome" surface="refraction"/>{{ /\'/.test(a) }}</div>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(afterQuotedMustache.isolated).toBe(false)
    expect((afterQuotedMustache.violations as unknown[]).length).toBe(1)

    const afterCommentQuoteMustache = handleTuffexV1McpToolCall(
      'tuffex_check_surface_isolation',
      { source: '<div>{{ a /* \' */ }}<TxV1BorderBeam role="chrome" surface="refraction"/></div>' },
      { verticals: ALL_VERTICAL_METAS },
    )
    expect(afterCommentQuoteMustache.isolated).toBe(false)
    expect((afterCommentQuoteMustache.violations as unknown[]).length).toBe(1)

    // 5. MCP handler validates schemas and handles null/missing/non-string inputs without throwing.
    expect(handleTuffexV1McpToolCall('tuffex_validate_sfc', null as unknown as Record<string, unknown>)).toHaveProperty('error')
    const missingSource = handleTuffexV1McpToolCall('tuffex_validate_sfc', {})
    expect(missingSource.valid).toBe(false)
    expect(missingSource).toHaveProperty('error')
    const numericSource = handleTuffexV1McpToolCall('tuffex_check_surface_isolation', { source: 123 })
    expect(numericSource.isolated).toBe(false)
    expect(numericSource).toHaveProperty('error')

    // 6. Dense bar & spark charts (including 200,000 points) stay strictly within bounds without stack overflow.
    for (const barCount of [20, 200]) {
      const denseBars = computeBarGeometry(
        Array.from({ length: barCount }, (_, idx) => ({ label: `B${idx}`, value: idx + 1 })),
        { width: 100, height: 120 },
      )
      expect(denseBars.bars).toHaveLength(barCount)
      for (const bar of denseBars.bars) {
        expect(bar.x).toBeGreaterThanOrEqual(12)
        expect(bar.width).toBeGreaterThanOrEqual(0)
        expect(bar.x + bar.width).toBeLessThanOrEqual(88)
      }
    }

    const hugeBars = computeBarGeometry(
      Array.from({ length: 200_000 }, (_, idx) => ({ label: `H${idx}`, value: (idx % 100) + 1 })),
      { width: 100, height: 120 },
    )
    expect(hugeBars.bars).toHaveLength(200_000)
    expect(hugeBars.max).toBe(100)
    expect(hugeBars.bars[0]!.x).toBeGreaterThanOrEqual(12)
    expect(hugeBars.bars[199_999]!.x + hugeBars.bars[199_999]!.width).toBeLessThanOrEqual(88)

    const hugeSpark = computeSparkGeometry(
      Array.from({ length: 200_000 }, (_, idx) => idx % 50),
      { width: 160, height: 44 },
    )
    expect(hugeSpark.points).toHaveLength(200_000)
    expect(hugeSpark.min).toBe(0)
    expect(hugeSpark.max).toBe(49)
  })
})
