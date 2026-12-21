<script setup lang="ts">
import type {
  TxComponentMeta,
  TxSurfaceMode,
  TxSurfaceScope,
  TxTone,
  TxV1VerticalComponentMeta,
} from '@talex-touch/tuffex-v1-machines'
import type { TxV1BorderBeamVariant, TxV1GlassBlur } from '@talex-touch/tuffex-v1-fx'
import type { TxV1TerminalEntry } from '@talex-touch/tuffex-v1-terminal'
import {
  TX_V1_AI_PACKAGE_META,
  TxV1AiComposer,
  TxV1ChatMessage,
  TxV1ThinkingBlock,
  TxV1ToolCallCard,
} from '@talex-touch/tuffex-v1-ai'
import {
  TX_V1_CHARTS_PACKAGE_META,
  TxV1BarChart,
  TxV1SparkChart,
} from '@talex-touch/tuffex-v1-charts'
import {
  TX_V1_EDITORS_PACKAGE_META,
  TxV1CodeBlock,
  TxV1MarkdownPreview,
} from '@talex-touch/tuffex-v1-editors'
import {
  TX_V1_FX_PACKAGE_META,
  TxV1BorderBeam,
  TxV1GlassPanel,
  TxV1SurfaceProvider,
} from '@talex-touch/tuffex-v1-fx'
import {
  buildTuffexV1Registry,
  composeTuffexV1FullRegistry,
  handleTuffexV1McpToolCall,
  resolveSurface,
  TUFFEX_V1_MCP_TOOLS,
  validateTuffexV1Markup,
} from '@talex-touch/tuffex-v1-machines'
import {
  TX_V1_TERMINAL_PACKAGE_META,
  TxV1TerminalFrame,
} from '@talex-touch/tuffex-v1-terminal'
import {
  TxAlert,
  TxBadge,
  TxButton,
  TxCard,
  TxDivider,
  TxHeading,
  TxInput,
  TxPopover,
  TxSegmentedControl,
  TxSelect,
  TxStatCard,
  TxStatusBadge,
  TxSwitch,
  TxTabs,
  TxText,
  TxTextarea,
} from '@talex-touch/tuffex-v1-vue'
import { computed, ref } from 'vue'
import '@talex-touch/tuffex-v1-tokens/tokens.css'
import '@talex-touch/tuffex-v1-styles/style.css'
import '@talex-touch/tuffex-v1-fx/style.css'
import '@talex-touch/tuffex-v1-ai/style.css'
import '@talex-touch/tuffex-v1-charts/style.css'
import '@talex-touch/tuffex-v1-editors/style.css'
import '@talex-touch/tuffex-v1-terminal/style.css'

definePageMeta({
  layout: false,
})

useHead({
  title: 'TuffEx 1.0 Live Dogfooding — Core 64, L2 Verticals & MCP Guardrails',
  meta: [
    {
      name: 'description',
      content: 'Live TuffEx 1.0 dogfooding workbench powered by @talex-touch/tuffex-v1-vue, 5 L2 vertical packages (fx, ai, charts, editors, terminal), static registry discovery, and live MCP guardrail tools.',
    },
  ],
})

const verticalPackages = [
  TX_V1_FX_PACKAGE_META,
  TX_V1_AI_PACKAGE_META,
  TX_V1_CHARTS_PACKAGE_META,
  TX_V1_EDITORS_PACKAGE_META,
  TX_V1_TERMINAL_PACKAGE_META,
] as const

const coreRegistry = buildTuffexV1Registry()
const fullRegistry = composeTuffexV1FullRegistry(verticalPackages)
const allVerticalComponents: readonly TxV1VerticalComponentMeta[] = fullRegistry.verticals.flatMap(pkg => pkg.components)

// ---------------------------------------------------------------------------
// Global surface isolation & theme controls (dogfooding TxV1SurfaceProvider)
// ---------------------------------------------------------------------------
const themeMode = ref<'dark' | 'light'>('dark')
const surfaceMode = ref<TxSurfaceMode>('refraction')
const surfaceScope = ref<TxSurfaceScope>('all')
const selectedChromePreset = ref('refraction')

const surfaceModeItems = [
  { value: 'refraction', label: 'refraction' },
  { value: 'solid', label: 'solid' },
] as const

const surfaceScopeItems = [
  { value: 'all', label: 'scope: all' },
  { value: 'chrome', label: 'scope: chrome' },
] as const

const themeItems = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
] as const

function setSurfaceMode(next: string): void {
  if (next === 'solid' || next === 'refraction')
    surfaceMode.value = next
}

function setSurfaceScope(next: string): void {
  if (next === 'chrome' || next === 'all')
    surfaceScope.value = next
}

function setThemeMode(next: string): void {
  if (next === 'dark' || next === 'light')
    themeMode.value = next
}

const chromeSelectOptions = [
  { value: 'refraction', label: 'All surfaces refraction (default)' },
  { value: 'chrome', label: 'Chrome overlays only (opt-in isolation)' },
  { value: 'solid', label: 'Solid opaque opt-out' },
] as const

const surfaceIsolationReport = computed(() => {
  const providerConfig = { mode: surfaceMode.value, scope: surfaceScope.value }
  const sampleMarkup = `<TxV1SurfaceProvider mode="${surfaceMode.value}" scope="${surfaceScope.value}"><TxCard /><TxV1GlassPanel role="chrome" /></TxV1SurfaceProvider>`
  const mcpCheck = handleTuffexV1McpToolCall(
    'tuffex_check_surface_isolation',
    { source: sampleMarkup },
    { verticals: verticalPackages },
  )
  return {
    provider: providerConfig,
    resolved: {
      contentCard: resolveSurface(undefined, 'content', providerConfig, 'solid'),
      contentGlassPanel: resolveSurface(undefined, 'content', providerConfig, 'solid'),
      chromeGlassPanel: resolveSurface(undefined, 'chrome', providerConfig, 'elevated'),
      chromeSelect: resolveSurface(undefined, 'chrome', providerConfig, 'elevated'),
    },
    mcpCheck,
  }
})

const surfaceIsolationJson = computed(() => JSON.stringify(surfaceIsolationReport.value, null, 2))

// ---------------------------------------------------------------------------
// L2 Verticals Interactive Studio
// ---------------------------------------------------------------------------
const activeVerticalTab = ref('fx')
const verticalTabs = [
  { value: 'fx', label: 'FX · Refraction' },
  { value: 'ai', label: 'AI · Agent UI' },
  { value: 'charts', label: 'Charts · Pure SVG' },
  { value: 'editors', label: 'Editors · Safe AST' },
  { value: 'terminal', label: 'Terminal · ANSI' },
] as const

// FX state
const beamActive = ref(true)
const beamVariant = ref<TxV1BorderBeamVariant>('aurora')
const glassBlur = ref<TxV1GlassBlur>('lg')

// AI state
interface DemoChatTurn {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly author: string
  readonly text: string
  readonly timestamp: string
  readonly status?: 'streaming' | 'complete'
}

const aiPrompt = ref('')
const aiStreaming = ref(false)
const aiMessages = ref<DemoChatTurn[]>([
  {
    id: 'msg-1',
    role: 'user',
    author: 'Engineer',
    text: 'Verify how TuffEx 1.0 surfaces resolve with default refraction and opt-in chrome isolation.',
    timestamp: '07:10',
  },
  {
    id: 'msg-2',
    role: 'assistant',
    author: 'TuffEx Guardrail Agent',
    text: 'Verified via tuffex_check_surface_isolation: default surface is refraction (scope="all") when @talex-touch/tuffex-v1-fx is registered, with graceful solid fallback when unregistered and opt-in scope="chrome" isolation.',
    timestamp: '07:10',
    status: 'complete',
  },
])

function handleAiSubmit(promptText: string): void {
  const idx = aiMessages.value.length + 1
  aiMessages.value.push({
    id: `msg-${idx}`,
    role: 'user',
    author: 'You',
    text: promptText,
    timestamp: 'now',
  })
  const check = validateTuffexV1Markup(promptText, allVerticalComponents)
  const errorCount = check.diagnostics.filter(d => d.severity === 'error').length
  const warningCount = check.diagnostics.filter(d => d.severity === 'warning').length
  aiMessages.value.push({
    id: `msg-${idx + 1}`,
    role: 'assistant',
    author: 'TuffEx Guardrail Agent',
    text: check.diagnostics.length === 0
      ? `Checked prompt against ${fullRegistry.totalComponentCount} registered TuffEx 1.0 components: 0 diagnostics (0 errors, 0 warnings).`
      : `Checked prompt (${check.valid ? 'valid with warnings' : 'invalid'} — ${errorCount} error(s), ${warningCount} warning(s)): ${check.diagnostics.map(d => `[${d.severity}] ${d.rule}: ${d.message}`).join(' | ')}`,
    timestamp: 'now',
    status: 'complete',
  })
  aiPrompt.value = ''
}

// Charts state
const sparkData = ref<readonly number[]>([18, 24, 21, 33, 39, 44, 52, 64, 76])
const sparkShowArea = ref(true)
const sparkShowDots = ref(true)
const sparkTone = ref<TxTone>('primary')
const selectedChartBar = ref<string>('core')

const chartBarData = [
  { id: 'core', label: 'Core L1', value: coreRegistry.count, tone: 'primary' as TxTone },
  { id: 'fx', label: 'FX', value: TX_V1_FX_PACKAGE_META.components.length, tone: 'info' as TxTone },
  { id: 'ai', label: 'AI', value: TX_V1_AI_PACKAGE_META.components.length, tone: 'success' as TxTone },
  { id: 'charts', label: 'Charts', value: TX_V1_CHARTS_PACKAGE_META.components.length, tone: 'warning' as TxTone },
  { id: 'editors', label: 'Editors', value: TX_V1_EDITORS_PACKAGE_META.components.length, tone: 'neutral' as TxTone },
  { id: 'terminal', label: 'Term', value: TX_V1_TERMINAL_PACKAGE_META.components.length, tone: 'danger' as TxTone },
] as const

function handleBarSelect(payload: { datum: { id?: string } }): void {
  if (payload.datum.id)
    selectedChartBar.value = payload.datum.id
}

// Editors state
const injectXssDemo = ref(true)
const sampleCodeSnippet = `import { TxV1SurfaceProvider, TxV1GlassPanel } from '@talex-touch/tuffex-v1-fx'
import { TxCard, TxButton } from '@talex-touch/tuffex-v1-vue'

// Refraction is enabled by default across all surfaces; opt into scope: 'chrome' for opaque content cards.
export const surfacePolicy = { mode: 'refraction', scope: 'all' } as const`

const markdownDemoSource = computed(() => {
  const base = [
    '# TuffEx 1.0 Safe Markdown Preview',
    '',
    'Renders strictly via Vue `h()` VNodes with **zero** `v-html` injection.',
    '',
    '- Deterministic AST parser in `@talex-touch/tuffex-v1-editors`',
    '- Strict URL protocol allowlist (`https:`, `http:`, `mailto:`)',
    '- Safe external link: [TuffEx Registry](/v1/registry.json)',
  ]
  if (injectXssDemo.value) {
    base.push(
      '',
      '> Attempted XSS payloads below are rendered inertly as plain text or blocked:',
      '',
      '<script>alert("xss")<' + '/script>',
      '<img src="x" onerror="alert(1)">',
      'Blocked link: [Click javascript: XSS](javascript:alert(document.cookie))',
    )
  }
  return base.join('\n')
})

// Terminal state
const terminalLogs = ref<TxV1TerminalEntry[]>([
  { id: 't1', level: 'command', timestamp: '07:12:01', text: '\u001B[36m$ nice -n 10 pnpm -C packages/tuffex-v1/parity test\u001B[0m' },
  { id: 't2', level: 'stdout', timestamp: '07:12:02', text: '\u001B[1;32mPASS\u001B[0m \u001B[2mpackages/tuffex-v1/parity\u001B[0m 64 core components (Vue 3 / React 19 / Shadow DOM WC)' },
  { id: 't3', level: 'stdout', timestamp: '07:12:02', text: '\u001B[1;32mPASS\u001B[0m L0 -> L1 -> L2 strict DAG: \u001B[35m5 verticals\u001B[0m, 0 cross-vertical imports, 0 cycles' },
  { id: 't4', level: 'info', timestamp: '07:12:03', text: '\u001B[33mINFO\u001B[0m Stripped OSC 8 escape: \u001B]8;;https://evil.example\u0007untrusted-link\u001B]8;;\u0007 rendered as plain text' },
])
const lastCopiedTerminalLog = ref('')

function appendTerminalLog(): void {
  const n = terminalLogs.value.length + 1
  terminalLogs.value.push({
    id: `t-${n}`,
    level: 'stdout',
    timestamp: `07:12:${String(10 + n).padStart(2, '0')}`,
    text: `\u001B[32m✓\u001B[0m Verified static artifact \u001B[1m/v1/registry.json\u001B[0m & \u001B[1m/v1/mcp-tools.json\u001B[0m (check #${n})`,
  })
}

// ---------------------------------------------------------------------------
// Live AI Guardrail + Interactive MCP Tool Runner
// ---------------------------------------------------------------------------
const markupPresets = [
  {
    id: 'valid',
    label: 'Default Refraction (All)',
    source: `<TxV1SurfaceProvider mode="refraction" scope="all">
  <TxCard>
    <TxHeading :level="2">TuffEx 1.0</TxHeading>
    <TxButton variant="solid" tone="primary" size="md">Launch</TxButton>
  </TxCard>
</TxV1SurfaceProvider>`,
  },
  {
    id: 'chrome-isolation',
    label: 'Opt-In Chrome Isolation',
    source: `<TxV1SurfaceProvider mode="refraction" scope="chrome">
  <TxCard surface="solid">
    <TxHeading :level="2">Opaque content card</TxHeading>
  </TxCard>
  <TxV1GlassPanel role="chrome" />
</TxV1SurfaceProvider>`,
  },
  {
    id: 'escape-hatch',
    label: 'Banned <style> & Hex',
    source: `<TxButton variant="solid" tone="primary">Save</TxButton>
<style scoped>
.btn { color: #ff0000 !important; }
</style>`,
  },
  {
    id: 'verticals',
    label: 'L2 Vertical Composition',
    source: `<TxV1SurfaceProvider mode="refraction" scope="all">
  <TxV1GlassPanel role="chrome" blur="lg">
    <TxV1TerminalFrame title="Build" status="success" />
  </TxV1GlassPanel>
</TxV1SurfaceProvider>`,
  },
] as const

const playgroundSource = ref<string>(markupPresets[0].source)
const validationResult = computed(() => validateTuffexV1Markup(playgroundSource.value, allVerticalComponents))

const mcpToolOptions = TUFFEX_V1_MCP_TOOLS.map(tool => ({
  value: tool.name,
  label: tool.name,
}))

const defaultMcpArgsByTool: Record<string, string> = {
  tuffex_list_components: JSON.stringify({ includeVerticals: true, category: 'fx' }, null, 2),
  tuffex_get_component: JSON.stringify({ name: 'TxV1GlassPanel' }, null, 2),
  tuffex_validate_sfc: JSON.stringify({ source: '<TxCard surface="refraction" />' }, null, 2),
  tuffex_check_surface_isolation: JSON.stringify({
    source: '<TxV1SurfaceProvider mode="refraction" scope="all"><TxCard /><TxV1GlassPanel role="chrome" /></TxV1SurfaceProvider>',
  }, null, 2),
}

const selectedMcpTool = ref<string>(TUFFEX_V1_MCP_TOOLS[0]?.name ?? 'tuffex_list_components')
const mcpArgsJson = ref<string>(defaultMcpArgsByTool[selectedMcpTool.value] ?? '{}')
const mcpOutputJson = ref<string>('')
const mcpParseError = ref<string>('')

function selectMcpTool(name: string): void {
  selectedMcpTool.value = name
  mcpArgsJson.value = defaultMcpArgsByTool[name] ?? '{}'
  runMcpTool()
}

function runMcpTool(): void {
  mcpParseError.value = ''
  try {
    const parsed = JSON.parse(mcpArgsJson.value) as Record<string, unknown>
    const result = handleTuffexV1McpToolCall(selectedMcpTool.value, parsed, {
      verticals: verticalPackages,
    })
    mcpOutputJson.value = JSON.stringify(result, null, 2)
  }
  catch (err) {
    mcpParseError.value = err instanceof Error ? err.message : String(err)
  }
}

runMcpTool()

// ---------------------------------------------------------------------------
// Interactive Component Inspector (64 Core + 12 L2 Verticals = 76)
// ---------------------------------------------------------------------------
interface UnifiedComponentItem {
  readonly name: string
  readonly tagName: string
  readonly category: string
  readonly surfaceRole: 'content' | 'chrome'
  readonly parts: readonly string[]
  readonly layer: 'L1 Core' | 'L2 Vertical'
  readonly packageName: string
  readonly vertical?: string
  readonly description?: string
}

const unifiedComponents: readonly UnifiedComponentItem[] = [
  ...coreRegistry.components.map((c: TxComponentMeta): UnifiedComponentItem => ({
    name: c.name,
    tagName: c.tagName,
    category: c.category,
    surfaceRole: c.surfaceRole,
    parts: c.parts,
    layer: 'L1 Core',
    packageName: '@talex-touch/tuffex-v1-vue',
  })),
  ...allVerticalComponents.map((c: TxV1VerticalComponentMeta): UnifiedComponentItem => ({
    name: c.name,
    tagName: c.tagName,
    category: c.category,
    surfaceRole: c.surfaceRole,
    parts: c.parts,
    layer: 'L2 Vertical',
    packageName: c.packageName,
    vertical: c.vertical,
    description: c.description,
  })),
]

const search = ref('')
const activeLayer = ref<'all' | 'core' | 'verticals'>('all')
const activeCategory = ref<string>('all')
const activeSurface = ref<'all' | 'content' | 'chrome'>('all')
const inspectedName = ref<string>('TxV1GlassPanel')

const categories = computed(() => {
  const unique = new Set(unifiedComponents.map(item => item.category))
  return ['all', ...Array.from(unique).sort()]
})

const filteredComponents = computed(() => {
  const query = search.value.trim().toLowerCase()
  return unifiedComponents.filter((item) => {
    if (activeLayer.value === 'core' && item.layer !== 'L1 Core')
      return false
    if (activeLayer.value === 'verticals' && item.layer !== 'L2 Vertical')
      return false
    if (activeCategory.value !== 'all' && item.category !== activeCategory.value)
      return false
    if (activeSurface.value !== 'all' && item.surfaceRole !== activeSurface.value)
      return false
    if (!query)
      return true
    return (
      item.name.toLowerCase().includes(query)
      || item.tagName.toLowerCase().includes(query)
      || item.category.toLowerCase().includes(query)
      || item.packageName.toLowerCase().includes(query)
      || item.parts.some(part => part.toLowerCase().includes(query))
    )
  })
})

const inspectedResponse = computed(() =>
  handleTuffexV1McpToolCall('tuffex_get_component', { name: inspectedName.value }, { verticals: verticalPackages }),
)

const inspectedSchemaJson = computed(() => JSON.stringify(inspectedResponse.value, null, 2))
const inspectedItem = computed(() =>
  unifiedComponents.find(item => item.name === inspectedName.value) ?? unifiedComponents[0]!,
)

// ---------------------------------------------------------------------------
// 0.x -> 1.0 Convergence Matrix
// ---------------------------------------------------------------------------
const migrationRows = [
  {
    legacyPkg: '@talex-touch/tuffex-core@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-{tokens,styles,machines}',
    status: 'L0 Ready',
    tone: 'success' as TxTone,
    notes: 'W3C DTCG tokens, 12 pure data-attr CSS layers, 64 headless machines, full registry composer & MCP engine.',
  },
  {
    legacyPkg: '@talex-touch/tuffex@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-vue@1.0.0-alpha.0',
    status: 'L1 Core 64',
    tone: 'success' as TxTone,
    notes: '64 Vue 3.5+ components + L1 surface renderer inversion registry (zero L2 imports).',
  },
  {
    legacyPkg: '@talex-touch/tuffex-react@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-react@1.0.0-alpha.0',
    status: 'L1 Core 64',
    tone: 'success' as TxTone,
    notes: 'Pure React 18/19 shell with zero @vue/reactivity runtime dependency.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-wc@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-wc@1.0.0-alpha.0',
    status: 'L1 Core 64',
    tone: 'success' as TxTone,
    notes: 'Native Shadow DOM Custom Elements v1 with adoptedStyleSheets (zero Vue/React runtime).',
  },
  {
    legacyPkg: '@talex-touch/tuffex-fx@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-fx@1.0.0-alpha.0',
    status: 'L2 Ready',
    tone: 'primary' as TxTone,
    notes: 'TxV1SurfaceProvider refraction registration + TxV1BorderBeam + TxV1GlassPanel with chrome/content isolation.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-ai@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-ai@1.0.0-alpha.0',
    status: 'L2 Ready',
    tone: 'primary' as TxTone,
    notes: 'TxV1ChatMessage, TxV1ToolCallCard, TxV1ThinkingBlock, and TxV1AiComposer (0 heavy deps).',
  },
  {
    legacyPkg: '@talex-touch/tuffex-charts@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-charts@1.0.0-alpha.0',
    status: 'L2 Ready',
    tone: 'primary' as TxTone,
    notes: 'Pure SVG TxV1SparkChart and interactive TxV1BarChart with zero ECharts/D3 coupling.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-editors@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-editors@1.0.0-alpha.0',
    status: 'L2 Ready',
    tone: 'primary' as TxTone,
    notes: 'Tokenized TxV1CodeBlock and zero-v-html XSS-safe TxV1MarkdownPreview.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-terminal@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-terminal@1.0.0-alpha.0',
    status: 'L2 Ready',
    tone: 'primary' as TxTone,
    notes: 'TxV1TerminalFrame and safe ANSI SGR TxV1AnsiLine stripping OSC/cursor escapes.',
  },
] as const
</script>

<template>
  <div class="v1-shell" :data-theme="themeMode">
    <TxV1SurfaceProvider :mode="surfaceMode" :scope="surfaceScope">
      <header class="v1-topbar">
        <div class="v1-container v1-topbar__inner">
          <div class="v1-topbar__brand">
            <TxBadge tone="primary" variant="soft" size="sm">
              TuffEx 1.0 Live Dogfooding
            </TxBadge>
            <TxStatusBadge status="online" size="sm" :label="`${fullRegistry.totalComponentCount} components`" />
            <TxText size="xs" tone="neutral" as="span">
              schema {{ fullRegistry.schemaVersion }}
            </TxText>
          </div>

          <div class="v1-topbar__controls">
            <TxSegmentedControl
              :model-value="surfaceMode"
              :items="surfaceModeItems"
              size="xs"
              aria-label="Global surface mode"
              @update:model-value="setSurfaceMode"
            />
            <TxSegmentedControl
              :model-value="surfaceScope"
              :items="surfaceScopeItems"
              size="xs"
              aria-label="Global surface scope"
              @update:model-value="setSurfaceScope"
            />
            <TxSegmentedControl
              :model-value="themeMode"
              :items="themeItems"
              size="xs"
              aria-label="Color theme"
              @update:model-value="setThemeMode"
            />
            <nav class="v1-topbar__links" aria-label="TuffEx discovery and docs links">
              <a href="/v1/registry.json" target="_blank" rel="noopener noreferrer" class="v1-link-pill">
                /v1/registry.json
              </a>
              <a href="/v1/mcp-tools.json" target="_blank" rel="noopener noreferrer" class="v1-link-pill">
                /v1/mcp-tools.json
              </a>
              <NuxtLink to="/en" class="v1-link-pill">
                0.x Docs
              </NuxtLink>
            </nav>
          </div>
        </div>
      </header>

      <main class="v1-container v1-main">
        <!-- Hero + Live Metrics -->
        <section class="v1-section">
          <div class="v1-hero">
            <TxHeading :level="1">
              TuffEx 1.0 Shared-Engine &amp; L2 Verticals Workbench
            </TxHeading>
            <TxText size="md" tone="neutral">
              This page dogfoods real <code>@talex-touch/tuffex-v1-vue</code> and all 5 independent L2 vertical
              packages (<code>fx</code>, <code>ai</code>, <code>charts</code>, <code>editors</code>,
              <code>terminal</code>) with pure W3C DTCG tokens, static SSG discovery JSONs, and in-browser MCP
              guardrail execution.
            </TxText>
          </div>

          <div class="v1-stat-grid">
            <TxStatCard
              label="L1 Core Components"
              :value="fullRegistry.count"
              delta="Vue 3 · React 19 · WC"
              tone="primary"
            />
            <TxStatCard
              label="L2 Vertical Packages"
              :value="fullRegistry.verticalPackageCount"
              :delta="`${fullRegistry.verticalComponentCount} vertical primitives`"
              tone="info"
            />
            <TxStatCard
              label="L0 Runtime Deps"
              :value="0"
              delta="Pure MIT · Zero CSS-in-JS"
              tone="success"
            />
            <TxStatCard
              label="Static MCP Tools"
              :value="TUFFEX_V1_MCP_TOOLS.length"
              delta="CORS * · Pure SSG"
              tone="warning"
            />
          </div>
        </section>

        <!-- Section 1: Live Surface Isolation Playground -->
        <section class="v1-section">
          <div class="v1-section__head">
            <TxHeading :level="2">
              1. Surface Policy &amp; Optical Refraction (default refraction · opt-in chrome isolation)
            </TxHeading>
            <TxText size="sm" tone="neutral">
              Default surface is <code>refraction</code> with <code>scope: all</code>. Toggle <code>refraction</code> /
              <code>solid</code> and <code>scope: all</code> / <code>chrome</code> in the top bar to compare full-surface
              refraction against opt-in opaque content isolation.
            </TxText>
          </div>

          <div class="v1-isolation-stage">
            <div class="v1-isolation-backdrop">
              <div class="v1-isolation-grid">
                <TxCard padding="lg">
                  <div class="v1-row-between">
                    <TxHeading :level="3">
                      TxCard (role="content")
                    </TxHeading>
                    <TxBadge tone="success" variant="soft" size="xs">
                      {{ surfaceScope === 'chrome' ? 'solid (isolated)' : surfaceMode }}
                    </TxBadge>
                  </div>
                  <TxText size="sm" tone="neutral">
                    Adopts default <code>refraction</code> under <code>scope="all"</code> and cleanly degrades to opaque
                    <code>solid</code> when unregistered or when opting into <code>scope="chrome"</code>.
                  </TxText>
                  <TxV1GlassPanel role="content" padding="md">
                    <TxText size="xs">
                      <code>TxV1GlassPanel role="content"</code> renders <code>{{ surfaceIsolationReport.resolved.contentGlassPanel }}</code>
                      under the active provider configuration.
                    </TxText>
                  </TxV1GlassPanel>
                </TxCard>

                <TxV1GlassPanel role="chrome" :blur="glassBlur" padding="lg">
                  <div class="v1-row-between">
                    <TxHeading :level="3">
                      TxV1GlassPanel (role="chrome")
                    </TxHeading>
                    <TxBadge tone="primary" variant="soft" size="xs">
                      {{ surfaceMode }}
                    </TxBadge>
                  </div>
                  <TxText size="sm" tone="neutral">
                    Floating chrome surfaces opt into refraction when <code>TxV1SurfaceProvider</code> registers the
                    <code>@talex-touch/tuffex-v1-fx</code> renderer.
                  </TxText>
                  <div class="v1-inline-controls">
                    <TxSelect
                      v-model="selectedChromePreset"
                      :options="chromeSelectOptions"
                      aria-label="Chrome select preview"
                    />
                    <TxPopover trigger-label="Inspect Chrome Popover">
                      <div class="v1-popover-body">
                        <strong>Floating Chrome Popover</strong>
                        <p>Adopts provider mode: <code>{{ surfaceMode }}</code>.</p>
                      </div>
                    </TxPopover>
                  </div>
                </TxV1GlassPanel>
              </div>
            </div>

            <TxV1CodeBlock
              :code="surfaceIsolationJson"
              language="json"
              filename="tuffex_check_surface_isolation(live)"
              :show-line-numbers="false"
            />
          </div>
        </section>

        <!-- Section 2: L2 Verticals Interactive Studio -->
        <section class="v1-section">
          <div class="v1-section__head">
            <TxHeading :level="2">
              2. Five Independent L2 Vertical Packages
            </TxHeading>
            <TxText size="sm" tone="neutral">
              Strict DAG enforced by parity tests: each L2 vertical depends only on L0/L1, never on sibling verticals.
            </TxText>
          </div>

          <TxTabs v-model="activeVerticalTab" :items="verticalTabs">
            <template #panel-fx>
              <div class="v1-studio-grid">
                <TxV1BorderBeam :active="beamActive" :variant="beamVariant" tone="primary" padding="lg">
                  <div class="v1-stack-sm">
                    <div class="v1-row-between">
                      <strong>TxV1BorderBeam</strong>
                      <TxBadge tone="primary" variant="soft" size="xs">
                        @talex-touch/tuffex-v1-fx
                      </TxBadge>
                    </div>
                    <TxText size="sm" tone="neutral">
                      Animated aurora or semantic-tone border accent around an opaque solid content container.
                    </TxText>
                    <div class="v1-inline-controls">
                      <label class="v1-switch-label">
                        <TxSwitch v-model="beamActive" aria-label="Toggle border beam animation" />
                        <span>Active beam</span>
                      </label>
                      <TxButton
                        size="xs"
                        :variant="beamVariant === 'aurora' ? 'solid' : 'outline'"
                        tone="primary"
                        @click="beamVariant = 'aurora'"
                      >
                        aurora
                      </TxButton>
                      <TxButton
                        size="xs"
                        :variant="beamVariant === 'tone' ? 'solid' : 'outline'"
                        tone="primary"
                        @click="beamVariant = 'tone'"
                      >
                        tone
                      </TxButton>
                    </div>
                  </div>
                </TxV1BorderBeam>

                <div class="v1-isolation-backdrop">
                  <TxV1GlassPanel role="chrome" :blur="glassBlur" padding="lg">
                    <div class="v1-stack-sm">
                      <div class="v1-row-between">
                        <strong>TxV1GlassPanel · blur="{{ glassBlur }}"</strong>
                        <TxBadge tone="info" variant="soft" size="xs">
                          role="chrome"
                        </TxBadge>
                      </div>
                      <TxText size="sm" tone="neutral">
                        Degrades gracefully to elevated solid when <code>@talex-touch/tuffex-v1-fx</code> is not
                        registered.
                      </TxText>
                      <div class="v1-inline-controls">
                        <TxButton
                          v-for="blurOpt in (['sm', 'md', 'lg'] as const)"
                          :key="blurOpt"
                          size="xs"
                          :variant="glassBlur === blurOpt ? 'solid' : 'outline'"
                          tone="primary"
                          @click="glassBlur = blurOpt"
                        >
                          blur: {{ blurOpt }}
                        </TxButton>
                      </div>
                    </div>
                  </TxV1GlassPanel>
                </div>
              </div>
            </template>

            <template #panel-ai>
              <div class="v1-stack-md">
                <TxV1ThinkingBlock
                  title="Guardrail & DAG Reasoning"
                  status="done"
                  :duration-ms="184"
                  :default-expanded="true"
                  :steps="[
                    'Load 64 core components + 5 L2 vertical manifests via composeTuffexV1FullRegistry()',
                    'Confirm zero cross-vertical imports and zero CSS-in-JS runtime coupling',
                    'Execute in-browser validation with validateTuffexV1Markup()',
                  ]"
                />
                <TxV1ToolCallCard
                  name="tuffex_check_surface_isolation"
                  call-id="call_v1_01"
                  status="success"
                  :duration-ms="12"
                  :input="{ mode: surfaceMode, scope: surfaceScope }"
                  :output="surfaceIsolationReport"
                />
                <div class="v1-stack-sm">
                  <TxV1ChatMessage
                    v-for="msg in aiMessages"
                    :key="msg.id"
                    :role="msg.role"
                    :author="msg.author"
                    :timestamp="msg.timestamp"
                    :status="aiStreaming && msg.id === aiMessages[aiMessages.length - 1]?.id ? 'streaming' : msg.status"
                    model="tuffex-v1-local"
                  >
                    {{ msg.text }}
                  </TxV1ChatMessage>
                </div>
                <TxV1AiComposer
                  v-model="aiPrompt"
                  :streaming="aiStreaming"
                  placeholder="Type TuffEx markup (e.g. <TxCard surface=&quot;refraction&quot; />) and press Enter…"
                  :max-length="240"
                  @submit="handleAiSubmit"
                  @stop="aiStreaming = false"
                >
                  <template #tools>
                    <label class="v1-switch-label">
                      <TxSwitch v-model="aiStreaming" aria-label="Simulate streaming state" />
                      <span>Simulate streaming</span>
                    </label>
                  </template>
                </TxV1AiComposer>
              </div>
            </template>

            <template #panel-charts>
              <div class="v1-studio-grid">
                <TxCard padding="lg">
                  <div class="v1-stack-sm">
                    <div class="v1-row-between">
                      <strong>TxV1SparkChart (Pure SVG)</strong>
                      <TxBadge :tone="sparkTone" variant="soft" size="xs">
                        0 chart libs
                      </TxBadge>
                    </div>
                    <TxV1SparkChart
                      :data="sparkData"
                      :show-area="sparkShowArea"
                      :show-dots="sparkShowDots"
                      :tone="sparkTone"
                      :width="320"
                      :height="72"
                    />
                    <div class="v1-inline-controls">
                      <label class="v1-switch-label">
                        <TxSwitch v-model="sparkShowArea" aria-label="Toggle area fill" />
                        <span>Area</span>
                      </label>
                      <label class="v1-switch-label">
                        <TxSwitch v-model="sparkShowDots" aria-label="Toggle data point dots" />
                        <span>Dots</span>
                      </label>
                      <TxButton
                        v-for="t in (['primary', 'success', 'warning', 'danger'] as const)"
                        :key="t"
                        size="xs"
                        :variant="sparkTone === t ? 'solid' : 'outline'"
                        :tone="t"
                        @click="sparkTone = t"
                      >
                        {{ t }}
                      </TxButton>
                    </div>
                  </div>
                </TxCard>

                <div class="v1-stack-sm">
                  <TxV1BarChart
                    :data="chartBarData"
                    aria-label="Component count per TuffEx 1.0 package"
                    @select="handleBarSelect"
                  />
                  <TxText size="xs" tone="neutral">
                    Click or press Enter on any bar · Selected package: <code>{{ selectedChartBar }}</code>
                  </TxText>
                </div>
              </div>
            </template>

            <template #panel-editors>
              <div class="v1-studio-grid">
                <TxV1CodeBlock
                  :code="sampleCodeSnippet"
                  language="ts"
                  filename="surface-policy.ts"
                  :highlight-lines="[5]"
                />
                <div class="v1-stack-sm">
                  <div class="v1-row-between">
                    <strong>TxV1MarkdownPreview (Zero v-html)</strong>
                    <label class="v1-switch-label">
                      <TxSwitch v-model="injectXssDemo" aria-label="Toggle XSS payload test" />
                      <span>Include XSS test</span>
                    </label>
                  </div>
                  <TxV1MarkdownPreview :source="markdownDemoSource" />
                </div>
              </div>
            </template>

            <template #panel-terminal>
              <div class="v1-stack-sm">
                <TxV1TerminalFrame
                  title="TuffEx 1.0 Parity & Hygiene Runner"
                  cwd="packages/tuffex-v1/parity"
                  status="success"
                  :lines="terminalLogs"
                  :show-line-numbers="true"
                  @copy="(plain: string) => { lastCopiedTerminalLog = plain }"
                >
                  <template #toolbar>
                    <TxButton size="xs" variant="outline" tone="primary" @click="appendTerminalLog">
                      Append ANSI line
                    </TxButton>
                  </template>
                  <template #footer>
                    Pure character-by-character ANSI SGR parser · strips OSC 8/52 and non-SGR CSI cursor codes safely.
                  </template>
                </TxV1TerminalFrame>
                <TxText v-if="lastCopiedTerminalLog" size="xs" tone="success">
                  Copied {{ lastCopiedTerminalLog.split('\n').length }} ANSI-stripped plain-text lines.
                </TxText>
              </div>
            </template>
          </TxTabs>
        </section>

        <!-- Section 3: Live AI Guardrail Validator & MCP Tool Runner -->
        <section class="v1-section">
          <div class="v1-section__head">
            <TxHeading :level="2">
              3. Live AI Guardrail Validator &amp; In-Browser MCP Tool Runner
            </TxHeading>
            <TxText size="sm" tone="neutral">
              Directly calls <code>validateTuffexV1Markup()</code> and <code>handleTuffexV1McpToolCall()</code> from
              <code>@talex-touch/tuffex-v1-machines</code> with zero server round-trip. Static discovery schema is
              published at <a href="/v1/mcp-tools.json" target="_blank" rel="noopener noreferrer"><code>/v1/mcp-tools.json</code></a>.
            </TxText>
          </div>

          <div class="v1-studio-grid">
            <TxCard padding="lg">
              <div class="v1-stack-sm">
                <div class="v1-row-between">
                  <strong>Markup Guardrail Validator</strong>
                  <TxBadge :tone="validationResult.valid ? 'success' : 'danger'" variant="soft" size="xs">
                    {{ validationResult.valid ? 'VALID' : `${validationResult.diagnostics.length} ISSUE(S)` }}
                  </TxBadge>
                </div>

                <div class="v1-inline-controls">
                  <TxButton
                    v-for="preset in markupPresets"
                    :key="preset.id"
                    size="xs"
                    variant="outline"
                    tone="neutral"
                    @click="playgroundSource = preset.source"
                  >
                    {{ preset.label }}
                  </TxButton>
                </div>

                <TxTextarea
                  v-model="playgroundSource"
                  :rows="6"
                  aria-label="TuffEx 1.0 markup guardrail input"
                />

                <TxAlert
                  v-if="validationResult.diagnostics.length === 0"
                  tone="success"
                  title="0 errors, 0 warnings"
                  description="Markup obeys TuffEx 1.0 closed token vocabularies, CSS hygiene, and chrome/content surface isolation."
                />
                <div v-else class="v1-stack-xs">
                  <TxAlert
                    v-for="(diag, index) in validationResult.diagnostics"
                    :key="`${diag.rule}-${index}`"
                    :tone="diag.severity === 'error' ? 'danger' : 'warning'"
                    :title="`[${diag.severity}] ${diag.rule}`"
                    :description="diag.message"
                  />
                </div>
              </div>
            </TxCard>

            <TxCard padding="lg">
              <div class="v1-stack-sm">
                <div class="v1-row-between">
                  <strong>Interactive MCP Tool Runner</strong>
                  <TxBadge tone="info" variant="soft" size="xs">
                    {{ TUFFEX_V1_MCP_TOOLS.length }} tools
                  </TxBadge>
                </div>

                <div class="v1-inline-controls">
                  <TxSelect
                    :model-value="selectedMcpTool"
                    :options="mcpToolOptions"
                    aria-label="Select MCP tool"
                    @update:model-value="selectMcpTool"
                  />
                  <TxButton size="sm" variant="solid" tone="primary" @click="runMcpTool">
                    Run Tool
                  </TxButton>
                </div>

                <TxTextarea
                  v-model="mcpArgsJson"
                  :rows="4"
                  aria-label="MCP tool JSON arguments"
                />

                <TxAlert
                  v-if="mcpParseError"
                  tone="danger"
                  title="Invalid JSON arguments"
                  :description="mcpParseError"
                />

                <TxV1CodeBlock
                  :code="mcpOutputJson"
                  language="json"
                  :filename="`${selectedMcpTool} → result`"
                  :show-line-numbers="false"
                />
              </div>
            </TxCard>
          </div>
        </section>

        <!-- Section 4: Interactive 76-Component Inspector -->
        <section class="v1-section">
          <div class="v1-section__head">
            <TxHeading :level="2">
              4. Interactive Component Inspector ({{ filteredComponents.length }} / {{ fullRegistry.totalComponentCount }})
            </TxHeading>
            <TxText size="sm" tone="neutral">
              Combines {{ fullRegistry.count }} L1 core components + {{ fullRegistry.verticalComponentCount }} L2 vertical primitives from
              <a href="/v1/registry.json" target="_blank" rel="noopener noreferrer"><code>/v1/registry.json</code></a>.
              Click any card to inspect its live MCP schema.
            </TxText>
          </div>

          <div class="v1-stack-sm">
            <div class="v1-inline-controls">
              <div class="v1-search-box">
                <TxInput
                  v-model="search"
                  type="search"
                  placeholder="Search by component name, tag, package, category, or part…"
                  aria-label="Filter TuffEx 1.0 components"
                />
              </div>
              <TxButton
                v-for="layerOpt in (['all', 'core', 'verticals'] as const)"
                :key="layerOpt"
                size="xs"
                :variant="activeLayer === layerOpt ? 'solid' : 'outline'"
                tone="primary"
                @click="activeLayer = layerOpt"
              >
                layer: {{ layerOpt }}
              </TxButton>
              <TxButton
                v-for="role in (['all', 'content', 'chrome'] as const)"
                :key="role"
                size="xs"
                :variant="activeSurface === role ? 'solid' : 'outline'"
                tone="info"
                @click="activeSurface = role"
              >
                surface: {{ role }}
              </TxButton>
            </div>

            <div class="v1-inline-controls">
              <TxButton
                v-for="cat in categories"
                :key="cat"
                size="xs"
                :variant="activeCategory === cat ? 'solid' : 'ghost'"
                tone="neutral"
                @click="activeCategory = cat"
              >
                {{ cat }}
              </TxButton>
            </div>
          </div>

          <div class="v1-inspector-layout">
            <div class="v1-component-grid">
              <button
                v-for="item in filteredComponents"
                :key="item.name"
                type="button"
                class="v1-component-tile"
                :data-selected="inspectedName === item.name ? 'true' : undefined"
                @click="inspectedName = item.name"
              >
                <div class="v1-row-between">
                  <strong>{{ item.name }}</strong>
                  <TxBadge
                    :tone="item.surfaceRole === 'chrome' ? 'primary' : 'success'"
                    variant="soft"
                    size="xs"
                  >
                    {{ item.surfaceRole }}
                  </TxBadge>
                </div>
                <div class="v1-tile-meta">
                  <code>&lt;{{ item.tagName }}&gt;</code>
                  <span>{{ item.layer === 'L2 Vertical' ? `L2 · ${item.vertical}` : item.category }}</span>
                </div>
                <div v-if="item.parts.length" class="v1-tile-parts">
                  parts: {{ item.parts.join(', ') }}
                </div>
              </button>
            </div>

            <TxCard padding="lg" class="v1-inspector-detail">
              <div class="v1-stack-sm">
                <div class="v1-row-between">
                  <TxHeading :level="3">
                    {{ inspectedItem.name }}
                  </TxHeading>
                  <TxBadge tone="primary" variant="soft" size="xs">
                    {{ inspectedItem.layer }}
                  </TxBadge>
                </div>
                <TxText size="xs" tone="neutral">
                  Package: <code>{{ inspectedItem.packageName }}</code> · Tag: <code>&lt;{{ inspectedItem.tagName }}&gt;</code>
                </TxText>
                <TxText v-if="inspectedItem.description" size="sm">
                  {{ inspectedItem.description }}
                </TxText>
                <TxDivider />
                <TxV1CodeBlock
                  :code="`import { ${inspectedItem.name} } from '${inspectedItem.packageName}'`"
                  language="ts"
                  filename="import-example.ts"
                  :show-line-numbers="false"
                />
                <TxV1CodeBlock
                  :code="inspectedSchemaJson"
                  language="json"
                  :filename="`tuffex_get_component('${inspectedItem.name}')`"
                  :show-line-numbers="false"
                />
              </div>
            </TxCard>
          </div>
        </section>

        <!-- Section 5: Convergence & Vertical Migration Matrix -->
        <section class="v1-section">
          <div class="v1-section__head">
            <TxHeading :level="2">
              5. 0.x → 1.0 Package Convergence &amp; L2 Vertical Matrix
            </TxHeading>
            <TxText size="sm" tone="neutral">
              All L0 foundations, L1 64-component multi-framework shells, and all 5 L2 vertical packages now coexist cleanly
              alongside frozen 0.9.x production consumers.
            </TxText>
          </div>

          <TxCard padding="none">
            <div class="v1-table-wrap">
              <table class="v1-table">
                <thead>
                  <tr>
                    <th>Active 0.x Package</th>
                    <th>TuffEx 1.0 Package</th>
                    <th>Status</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in migrationRows" :key="row.legacyPkg">
                    <td><code>{{ row.legacyPkg }}</code></td>
                    <td><code>{{ row.v1Target }}</code></td>
                    <td>
                      <TxBadge :tone="row.tone" variant="soft" size="xs">
                        {{ row.status }}
                      </TxBadge>
                    </td>
                    <td>{{ row.notes }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </TxCard>
        </section>
      </main>
    </TxV1SurfaceProvider>
  </div>
</template>

<style scoped>
.v1-shell {
  min-height: 100vh;
  background-color: var(--tx-color-surface-recessed);
  color: var(--tx-color-text-primary);
  font-family: var(--tx-font-sans);
  line-height: 1.5;
}

.v1-container {
  max-width: 1200px;
  margin-inline: auto;
  padding-inline: var(--tx-space-lg);
}

.v1-topbar {
  position: sticky;
  top: 0;
  z-index: var(--tx-z-sticky);
  background-color: color-mix(in oklch, var(--tx-color-surface-chrome) 84%, transparent);
  backdrop-filter: blur(14px);
  box-shadow: inset 0 -1px 0 var(--tx-color-border-subtle);
}

.v1-topbar__inner {
  padding-block: var(--tx-space-sm);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--tx-space-md);
  flex-wrap: wrap;
}

.v1-topbar__brand,
.v1-topbar__controls,
.v1-topbar__links {
  display: flex;
  align-items: center;
  gap: var(--tx-space-sm);
  flex-wrap: wrap;
}

.v1-link-pill {
  display: inline-flex;
  align-items: center;
  padding: var(--tx-space-xs) var(--tx-space-sm);
  border-radius: var(--tx-radius-full);
  box-shadow: inset 0 0 0 var(--tx-ring-width) var(--tx-color-border-default);
  color: var(--tx-color-text-regular);
  font-size: var(--tx-font-size-caption);
  text-decoration: none;
}

.v1-link-pill:hover {
  background-color: var(--tx-color-surface-subtle);
  color: var(--tx-color-text-primary);
}

.v1-main {
  padding-block: var(--tx-space-xl);
  display: flex;
  flex-direction: column;
  gap: 40px;
}

.v1-hero {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-sm);
  max-width: 820px;
}

.v1-section {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-md);
}

.v1-section__head {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-xs);
}

.v1-stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: var(--tx-space-md);
}

.v1-isolation-stage {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-md);
}

.v1-isolation-backdrop {
  padding: var(--tx-space-lg);
  border-radius: var(--tx-radius-xl);
  background:
    radial-gradient(circle at 18% 22%, color-mix(in oklch, var(--tx-color-ai-aurora-start) 28%, transparent), transparent 48%),
    radial-gradient(circle at 82% 78%, color-mix(in oklch, var(--tx-color-ai-aurora-end) 24%, transparent), transparent 52%),
    var(--tx-color-surface-recessed);
  box-shadow: inset 0 0 0 var(--tx-ring-width) var(--tx-color-border-subtle);
}

.v1-isolation-grid,
.v1-studio-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: var(--tx-space-md);
  align-items: start;
}

.v1-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--tx-space-sm);
  flex-wrap: wrap;
}

.v1-inline-controls {
  display: flex;
  align-items: center;
  gap: var(--tx-space-xs);
  flex-wrap: wrap;
}

.v1-switch-label {
  display: inline-flex;
  align-items: center;
  gap: var(--tx-space-xs);
  font-size: var(--tx-font-size-caption);
  color: var(--tx-color-text-secondary);
  cursor: pointer;
}

.v1-stack-xs {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-xs);
}

.v1-stack-sm {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-sm);
}

.v1-stack-md {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-md);
}

.v1-popover-body {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-xs);
  min-width: 220px;
  font-size: var(--tx-font-size-body-sm);
}

.v1-popover-body p {
  margin: 0;
  color: var(--tx-color-text-secondary);
}

.v1-search-box {
  flex: 1 1 280px;
  max-width: 420px;
}

.v1-inspector-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
  gap: var(--tx-space-md);
  align-items: start;
}

@media (max-width: 960px) {
  .v1-inspector-layout {
    grid-template-columns: 1fr;
  }
}

.v1-component-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(215px, 1fr));
  gap: var(--tx-space-sm);
}

.v1-component-tile {
  display: flex;
  flex-direction: column;
  gap: var(--tx-space-xs);
  padding: var(--tx-space-sm) var(--tx-space-md);
  border: 0;
  border-radius: var(--tx-radius-lg);
  background-color: var(--tx-color-surface-solid);
  color: var(--tx-color-text-primary);
  box-shadow: inset 0 0 0 var(--tx-ring-width) var(--tx-color-border-subtle);
  text-align: start;
  font-family: inherit;
  cursor: pointer;
}

.v1-component-tile:hover {
  box-shadow: inset 0 0 0 var(--tx-ring-width) var(--tx-color-border-strong);
}

.v1-component-tile[data-selected='true'] {
  box-shadow: inset 0 0 0 2px var(--tx-color-primary);
  background-color: color-mix(in oklch, var(--tx-color-primary) 7%, var(--tx-color-surface-solid));
}

.v1-tile-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--tx-space-xs);
  font-size: var(--tx-font-size-caption);
  color: var(--tx-color-text-secondary);
}

.v1-tile-parts {
  font-size: 11px;
  color: var(--tx-color-text-muted);
  word-break: break-word;
}

.v1-inspector-detail {
  position: sticky;
  top: 72px;
}

.v1-table-wrap {
  overflow-x: auto;
}

.v1-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--tx-font-size-body-sm);
}

.v1-table th,
.v1-table td {
  padding: var(--tx-space-sm) var(--tx-space-md);
  text-align: start;
  box-shadow: inset 0 -1px 0 var(--tx-color-border-subtle);
  vertical-align: top;
}

.v1-table th {
  color: var(--tx-color-text-secondary);
  font-weight: var(--tx-font-weight-medium);
}

code {
  font-family: var(--tx-font-mono);
  font-size: 0.9em;
}
</style>
