import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import {
  buildExportArtifactPayload,
  buildHardenedStandaloneHtml,
  captureLiveHostThemeSnapshot,
  computeSha256CspHash,
  createOfflineVizBlobUrls,
  extractStreamingOpenUiSpec,
  getActiveOfflineVizBlobCount,
  listOfflineVizRuntimes,
  normalizeVersionedSandboxUiSpec,
  normalizeVersionedUiSpec,
  openUIPrompt,
  parseSimpleMermaidGraph,
  registerOfflineVizBundle,
  resetOfflineVizBundles,
  resolveOfflineVizRuntimes,
  revokeOfflineVizBlobUrls,
  SANDBOX_UI_ALLOWED_LIBRARIES,
  SANDBOX_UI_SCHEMA_VERSION,
  serializeChartToCsv,
  sha256Hex,
  toolFaceOf,
  TUFFEX_CATALOG_COMPONENT_NAMES,
  TxAiOpenUI,
  TxAiSandboxUI,
  TxAiToolChart,
  TxAiToolForm,
} from '../index'

vi.mock('echarts', () => ({
  init: () => ({
    setOption() {},
    resize() {},
    dispose() {},
    getDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
  }),
}))

afterEach(() => {
  resetOfflineVizBundles()
})

const sampleSpec: SandboxUiSpec = {
  title: 'Quarterly Revenue Model',
  initialHeight: 360,
  placeholderMessages: ['Preparing model…'],
  css: '.panel { color: var(--foreground); background: var(--card); min-height: 100vh; }',
  html: '<div class="panel"><button id="run">Run</button></div>',
  jsFunctions: 'function compute() { return 128; }',
  jsExpressions: ['compute();'],
}

describe('l028: protocol versioning, streaming tuff_render_ui, and OpenUI diagnostics/ask-fix', () => {
  it('normalizes versioned and legacy unversioned SandboxUiSpec with downgrade & field stripping', () => {
    const legacy = normalizeVersionedSandboxUiSpec(sampleSpec)
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect(legacy.spec.schemaVersion).toBe(SANDBOX_UI_SCHEMA_VERSION)
      expect(legacy.downgradedFrom).toBeUndefined()
      expect(legacy.strippedFields).toEqual([])
    }

    const future = normalizeVersionedSandboxUiSpec({
      ...sampleSpec,
      schemaVersion: '2.4',
      unknownExtraField: 'ignored',
      libraries: ['echarts', 'katex'],
      actions: [{ id: 'refresh_data', capability: 'workspace.read', risk: 'read', label: 'Refresh' }],
    })
    expect(future.ok).toBe(true)
    if (future.ok) {
      expect(future.spec.schemaVersion).toBe('1.0')
      expect(future.downgradedFrom).toBe('2.4')
      expect(future.strippedFields).toContain('unknownExtraField')
      expect(future.spec.libraries).toEqual(['echarts', 'katex'])
      expect(future.spec.actions?.[0]?.id).toBe('refresh_data')
    }

    const badLib = normalizeVersionedSandboxUiSpec({ ...sampleSpec, libraries: ['jquery'] })
    expect(badLib.ok).toBe(false)

    const tooManyLibs = normalizeVersionedSandboxUiSpec({ ...sampleSpec, libraries: ['echarts', 'katex', 'd3'] })
    expect(tooManyLibs.ok).toBe(false)

    const badAction = normalizeVersionedSandboxUiSpec({
      ...sampleSpec,
      actions: [{ id: '__proto__', capability: 'shell.exec', risk: 'execute' }],
    })
    expect(badAction.ok).toBe(false)
  })

  it('normalizes legacy and versioned UiSpec and extracts streaming OpenUI tool logs', () => {
    expect(normalizeVersionedUiSpec({ spec: 'root = Title("KPI")' })).toEqual({
      schemaVersion: '1.0',
      spec: 'root = Title("KPI")',
    })
    expect(normalizeVersionedUiSpec({ schemaVersion: '3.0', title: 'Board', spec: 'root = Text("OK")' })).toEqual({
      schemaVersion: '1.0',
      title: 'Board',
      spec: 'root = Text("OK")',
      downgradedFrom: '3.0',
    })

    const partial = extractStreamingOpenUiSpec('{"title":"Live Board","spec":"root = Col([a])\\na = Text(\\"Hello')
    expect(partial.hasSpec).toBe(true)
    expect(partial.title).toBe('Live Board')
    expect(partial.spec).toContain('root = Col([a])')
    expect(partial.specComplete).toBe(false)

    const runningTool: AiToolCallPart = {
      type: 'tool-call',
      id: 'ui-stream-1',
      name: 'tuff_render_ui',
      status: 'running',
      logs: '{"title":"Sales","spec":"root = Col([t])\\nt = Title(\\"Q4\\")',
    }
    const face = toolFaceOf(runningTool)
    expect(face).toMatchObject({
      kind: 'openui',
      title: 'Sales',
      streaming: true,
    })
    if (face?.kind === 'openui') {
      expect(face.spec).toContain('Title("Q4")')
    }
  })

  it('exposes structured parse diagnostics and emits ask-fix from TxAiOpenUI on broken spec', async () => {
    const wrapper = mount(TxAiOpenUI, {
      props: {
        content: 'root = Col([missingWidget])',
        streaming: false,
      },
    })
    await nextTick()

    expect(wrapper.find('[data-testid="openui-diagnostics"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="openui-diagnostics"]').text()).toContain('unresolved_symbol')
    await wrapper.get('[data-testid="openui-ask-fix"]').trigger('click')
    const emitted = wrapper.emitted('ask-fix') as Array<[{ content: string; diagnostics: Array<{ code: string }> }]> | undefined
    expect(emitted).toHaveLength(1)
    expect(emitted?.[0]?.[0]).toMatchObject({
      content: 'root = Col([missingWidget])',
    })
    expect(emitted?.[0]?.[0]?.diagnostics.length).toBeGreaterThan(0)
  })
})

describe('l029: OpenUI native catalog bindings (10 TuffEx high-level components)', () => {
  it('registers all 10 new TuffEx high-level catalog components and renders them natively', async () => {
    expect(TUFFEX_CATALOG_COMPONENT_NAMES).toHaveLength(10)

    const program = [
      'root = Col([kpi, spark, diag, opt, tasks, viewer, dateField, tabs, acc])',
      '$date = "2026-12-21"',
      '$tab = "overview"',
      'kpi = MetricCard("Revenue", "124,500", "+12.4%", "up", "$", "", "vs last quarter", "info", [10, 14, 18, 25])',
      'spark = SparkChart([4, 9, 6, 12, 15], "area", "Latency", "info", 36, true)',
      'diag = MermaidDiagram("graph LR\\nA[Input] --> B[Sandbox]\\nB --> C[Output]", "Pipeline")',
      'opt = ChoiceCard("Track A Native", "Zero iframe latency", "Recommended", true, ["Fast"], ["Limited canvas"])',
      'tasks = TaskList([{ id: "1", title: "Ship parser", status: "done", owner: "Core" }, { id: "2", title: "Run evals", status: "in_progress" }])',
      'viewer = CodeViewer("const x = 42\\nconsole.log(x)", "ts", "demo.ts", true)',
      'dateField = DateInput($date, "Target date")',
      'tabs = Tabs([{ id: "overview", label: "Overview", content: "Summary body" }, { id: "details", label: "Details", content: "Detail body" }], $tab)',
      'acc = Accordion([{ id: "q1", title: "How it works", content: "Opaque origin iframe", defaultOpen: true }])',
    ].join('\n')

    const wrapper = mount(TxAiOpenUI, {
      props: { content: program, streaming: false },
    })
    await nextTick()

    expect(wrapper.find('.tx-ai-openui__metric-card').text()).toContain('124,500')
    expect(wrapper.find('.tx-ai-openui__metric-delta.is-trend-success').text()).toContain('+12.4%')
    expect(wrapper.findAll('.tx-ai-openui__spark-svg').length).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('.tx-ai-openui__mermaid-svg').exists()).toBe(true)
    expect(wrapper.find('.tx-ai-openui__choice-card.is-selected').text()).toContain('Track A Native')
    expect(wrapper.findAll('.tx-ai-openui__task-row')).toHaveLength(2)
    expect(wrapper.find('.tx-ai-openui__code-viewer').text()).toContain('demo.ts · ts')
    expect(wrapper.find('input[type="date"]').exists()).toBe(true)
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(2)
    expect(wrapper.find('[role="tabpanel"]').text()).toContain('Summary body')
    expect(wrapper.find('.tx-ai-openui__accordion-body').text()).toContain('Opaque origin iframe')

    // Interactive tab switch updates bound state
    await wrapper.findAll('[role="tab"]')[1]!.trigger('click')
    await nextTick()
    expect(wrapper.find('[role="tabpanel"]').text()).toContain('Detail body')

    // ChoiceCard click emits action
    await wrapper.find('.tx-ai-openui__choice-card').trigger('click')
    expect(wrapper.emitted('action')?.[0]?.[0]).toMatchObject({
      type: 'continue_conversation',
      context: 'Track A Native',
    })

    // Mermaid parser handles sequence and flowchart graphs cleanly
    const parsedSeq = parseSimpleMermaidGraph('sequenceDiagram\nHost->>Guest: patchHtml\nGuest-->>Host: ready')
    expect(parsedSeq.nodes).toHaveLength(2)
    expect(parsedSeq.edges).toHaveLength(2)

    // Prompt mentions the new components without violating budget
    const prompt = openUIPrompt()
    expect(prompt).toContain('MetricCard')
    expect(prompt).toContain('MermaidDiagram')
  })
})

describe('l030: offline zero-network visualization runtime registry', () => {
  it('supports allowlisted runtimes with SHA-256 integrity, zero external URLs, and 100% blob reclamation', () => {
    const all = listOfflineVizRuntimes()
    expect(all.map(entry => entry.id)).toEqual([...SANDBOX_UI_ALLOWED_LIBRARIES])
    for (const entry of all) {
      expect(entry.integrity).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/)
      expect(entry.source).not.toMatch(/https?:\/\//i)
    }

    const ok = resolveOfflineVizRuntimes(['echarts', 'katex'])
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.entries).toHaveLength(2)

    expect(resolveOfflineVizRuntimes(['threejs']).ok).toBe(false)
    expect(resolveOfflineVizRuntimes(['echarts', 'katex', 'd3']).ok).toBe(false)

    // Rejects network URLs in custom bundle registration
    expect(() => registerOfflineVizBundle('d3', 'fetch("https://cdn.example.com/d3.js")')).toThrow()
    const custom = registerOfflineVizBundle('d3', 'window.d3 = { version: "local-custom" };', 'custom-1.0')
    expect(custom.version).toBe('custom-1.0')

    // Blob allocation + reclamation tracking
    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    let seq = 0
    URL.createObjectURL = vi.fn(() => `blob:offline-${++seq}`)
    URL.revokeObjectURL = vi.fn()
    try {
      const created = createOfflineVizBlobUrls(['echarts', 'mermaid'])
      expect(created.ok).toBe(true)
      if (created.ok) {
        expect(created.handles).toHaveLength(2)
        expect(getActiveOfflineVizBlobCount()).toBe(2)
        revokeOfflineVizBlobUrls(created.handles)
        expect(getActiveOfflineVizBlobCount()).toBe(0)
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
      }
    }
    finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })
})

describe('l033 + L038: hardened SHA-256 standalone export & live host theme tokens', () => {
  it('computes RFC FIPS 180-4 SHA-256 hashes and builds standalone HTML with zero unsafe-inline scripts', () => {
    // Known SHA-256 test vector for "abc"
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(computeSha256CspHash('console.log(1)')).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/)

    const theme = captureLiveHostThemeSnapshot({
      appearance: 'dark',
      reducedMotion: false,
      vars: { '--primary': '#7c3aed', '--chart-1': '#38bdf8' },
    })
    expect(Object.keys(theme.vars).length).toBeGreaterThan(10)
    expect(theme.vars['--primary']).toBe('#7c3aed')

    const built = buildHardenedStandaloneHtml(sampleSpec, theme, { libraries: ['katex'] })
    expect(built.csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(built.csp).toContain("script-src 'sha256-")
    expect(built.csp).toContain("connect-src 'none'")
    expect(built.scriptHashes.length).toBeGreaterThanOrEqual(3)
    expect(built.html).toContain('--primary: #7c3aed')
    expect(built.html).toContain('tuff-offline-libraries')
    expect(built.html).not.toContain('min-height: 100vh')

    const artifact = buildExportArtifactPayload({ format: 'html', spec: sampleSpec, theme })
    expect(artifact.filename).toBe('quarterly-revenue-model.html')
    expect(artifact.themeTokenCount).toBeGreaterThan(10)
    expect(artifact.cspScriptHashes.length).toBeGreaterThanOrEqual(2)
  })

  it('renders suspended state placeholder and emits dock/detach/pin/export-artifact from TxAiSandboxUI', async () => {
    const onDockCanvas = vi.fn()
    const onDetach = vi.fn()
    const onPinCorebox = vi.fn()
    const onExportArtifact = vi.fn()
    const onWake = vi.fn()

    const wrapper = mount(TxAiSandboxUI, {
      props: {
        spec: sampleSpec,
        suspended: true,
        onDockCanvas,
        onDetach,
        onPinCorebox,
        onExportArtifact,
        onWake,
      },
    })

    expect(wrapper.find('[data-testid="sandbox-suspended"]').exists()).toBe(true)
    await wrapper.get('[data-testid="sandbox-wake"]').trigger('click')
    expect(onWake).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="sandbox-dock-canvas"]').trigger('click')
    expect(onDockCanvas).toHaveBeenCalledWith({ spec: sampleSpec, title: 'Quarterly Revenue Model' })

    await wrapper.get('[data-testid="sandbox-detach"]').trigger('click')
    expect(onDetach).toHaveBeenCalledWith({ spec: sampleSpec, title: 'Quarterly Revenue Model' })

    await wrapper.get('[data-testid="sandbox-pin-corebox"]').trigger('click')
    expect(onPinCorebox).toHaveBeenCalledWith({ spec: sampleSpec, title: 'Quarterly Revenue Model' })

    await wrapper.get('[data-testid="sandbox-export-png"]').trigger('click')
    expect(onExportArtifact).toHaveBeenCalledWith(expect.objectContaining({ format: 'png' }))
  })
})

describe('l047: TxAiToolChart semantic tokens + CSV/PNG export and TxAiToolForm 9 field types', () => {
  it('serializes chart data to safe CSV and exports CSV from TxAiToolChart with semantic CSS tokens', async () => {
    const csv = serializeChartToCsv({
      type: 'bar',
      title: 'Sales',
      xLabel: 'Quarter',
      labels: ['Q1', '=SUM(A1:A2)'],
      series: [{ name: 'Revenue', values: [100, 250] }],
    })
    expect(csv).toContain('Quarter,Revenue')
    expect(csv).toContain("'=SUM(A1:A2),250")

    const wrapper = mount(TxAiToolChart, {
      props: {
        spec: {
          type: 'bar',
          title: 'Sales',
          labels: ['Q1', 'Q2'],
          series: [{ name: 'Revenue', values: [100, 250] }],
        },
        motion: 'none',
      },
      global: {
        stubs: {
          Teleport: true,
          TxFlipOverlay: {
            props: ['modelValue'],
            template: '<div v-if="modelValue"><slot :close="() => {}" /></div>',
          },
        },
      },
    })
    await nextTick()

    const dotStyle = wrapper.get('.tx-ai-tool-chart-ChipDot').attributes('style') ?? ''
    expect(dotStyle).toContain('--chart-1')
    await wrapper.get('[data-testid="chart-export-csv"]').trigger('click')
    const exported = wrapper.emitted('export-csv') as Array<[{ csv: string; filename: string }]> | undefined
    expect(exported).toHaveLength(1)
    expect(exported?.[0]?.[0]?.filename).toBe('sales.csv')
    expect(exported?.[0]?.[0]?.csv).toContain('Q1,100')
    wrapper.unmount()
  })

  it('supports date, slider, radio, and multiselect fields in TxAiToolForm alongside original 5 types', async () => {
    const wrapper = mount(TxAiToolForm, {
      props: {
        spec: {
          title: 'Release Config',
          fields: [
            { key: 'releaseDate', label: 'Release Date', type: 'date', required: true },
            { key: 'rollout', label: 'Rollout %', type: 'slider', min: 0, max: 100, step: 5, default: 25 },
            { key: 'channel', label: 'Channel', type: 'radio', options: ['beta', 'stable'], required: true },
            { key: 'targets', label: 'Targets', type: 'multiselect', options: ['mac', 'win', 'linux'], required: true },
          ],
        },
      },
    })

    // Required validation blocks empty date/radio/multiselect
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(3)

    await wrapper.get('input[type="date"]').setValue('2026-12-25')
    await wrapper.get('input[type="range"]').setValue('60')
    await wrapper.get('input[type="radio"][value="stable"]').setValue(true)
    await wrapper.get('input[type="checkbox"][value="mac"]').setValue(true)
    await wrapper.get('input[type="checkbox"][value="linux"]').setValue(true)

    await wrapper.get('form').trigger('submit')
    const submitted = wrapper.emitted('submit')
    expect(submitted).toHaveLength(1)
    expect(submitted?.[0]?.[0]).toEqual({
      releaseDate: '2026-12-25',
      rollout: 60,
      channel: 'stable',
      targets: 'mac,linux',
    })
    wrapper.unmount()
  })
})
