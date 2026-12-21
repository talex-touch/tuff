import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type {
  PartialSandboxUiState,
  SandboxUiBridgeHandlers,
  SandboxUiErrorInfo,
  SandboxUiRuntimeFactory,
  SandboxUiRuntimeStatus,
  SandboxUiSpec,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import type { TxAiSegment } from '../types'
import { sandboxUiPrompt as subpathSandboxUiPrompt } from '@talex-touch/intelligence-uikit/openui-prompt'
import {
  formatSandboxUiEnvelope,
  parsePartialSandboxUiArgs,
  SANDBOX_UI_RESULT_PREFIX,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { UI_RESULT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { config, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import TxAiAssistantTurn from '../components/conversation/TxAiAssistantTurn.vue'
import TxAiSandboxUI from '../components/intelligence-ui/TxAiSandboxUI.vue'
import { sandboxUiPrompt as rootSandboxUiPrompt } from '../index'
import { toolFaceOf } from '../utils/tool-payload'

vi.mock('echarts', () => ({ init: () => ({ setOption() {}, resize() {}, dispose() {} }) }))
vi.mock('@talex-touch/tuffex-ai/thinking-orb', () => ({
  TxThinkingOrb: { name: 'TxThinkingOrb', props: ['label'], template: '<span class="mock-thinking-orb">{{ label }}</span>' },
}))

enableAutoUnmount(afterEach)

const originalStubs = { ...config.global.stubs }
beforeAll(() => {
  config.global.stubs = { ...originalStubs, teleport: true }
})
afterAll(() => {
  config.global.stubs = originalStubs
})

function makeTool(overrides: Partial<AiToolCallPart> = {}): AiToolCallPart {
  return {
    type: 'tool-call',
    id: 'call-1',
    name: 'tuff_render_sandbox_ui',
    status: 'done',
    output: '',
    ...overrides,
  }
}

const sampleSpec: SandboxUiSpec = {
  title: 'Interactive loan calculator',
  initialHeight: 340,
  placeholderMessages: ['Preparing inputs…', 'Building amortization chart…'],
  css: '.loan { padding: 12px; color: var(--foreground); }',
  html: '<div class="loan"><button id="calc">Calculate</button></div>',
  jsFunctions: 'function compute() { return 42; }',
  jsExpressions: ['compute();'],
}

function createMockRuntime(initial?: {
  status?: SandboxUiRuntimeStatus
  srcdoc?: string
  height?: number
  errorMessage?: string
  errors?: SandboxUiErrorInfo[]
}) {
  const status = ref<SandboxUiRuntimeStatus>(initial?.status ?? 'ready')
  const srcdoc = ref<string>(initial?.srcdoc ?? '<!DOCTYPE html><body>mock-frame</body>')
  const height = ref<number>(initial?.height ?? 320)
  const errorMessage = ref<string>(initial?.errorMessage ?? '')
  const errors = ref<SandboxUiErrorInfo[]>(initial?.errors ?? [])
  const reload = vi.fn()
  let latestHandlers: SandboxUiBridgeHandlers | undefined
  let callCount = 0

  const factory: SandboxUiRuntimeFactory = (options) => {
    callCount += 1
    latestHandlers = options.handlers
    return {
      status,
      srcdoc,
      height,
      errorMessage,
      errors,
      reload,
    }
  }

  return {
    factory,
    status,
    srcdoc,
    height,
    errorMessage,
    errors,
    reload,
    getHandlers: () => latestHandlers,
    getCallCount: () => callCount,
  }
}

describe('sandboxUiPrompt', () => {
  it('exports the same pure prompt function from root and openui-prompt subpath with dual-track + OIU + T3 rules', () => {
    expect(subpathSandboxUiPrompt).toBeTypeOf('function')
    expect(rootSandboxUiPrompt).toBe(subpathSandboxUiPrompt)

    const text = subpathSandboxUiPrompt()
    expect(text).toBe(subpathSandboxUiPrompt())
    expect(text.length).toBeGreaterThan(200)

    // Dual-track routing
    expect(text).toContain('Track 0')
    expect(text).toContain('Track A')
    expect(text).toContain('Track B')
    expect(text).toContain('```openui')
    expect(text).toContain('tuff_render_ui')
    expect(text).toContain('tuff_render_form')
    expect(text).toContain('tuff_render_chart')
    expect(text).toContain('tuff_render_sandbox_ui')

    // OIU ordered schema contract
    const orderedKeys = ['title', 'initialHeight', 'placeholderMessages', 'css', 'html', 'jsFunctions', 'jsExpressions']
    let lastPos = -1
    for (const key of orderedKeys) {
      const idx = text.indexOf(`\`${key}\``)
      expect(idx, `Expected ordered field ${key}`).toBeGreaterThan(lastPos)
      lastPos = idx
    }

    // T3 + OIU guardrails
    expect(text).toContain('var(--background)')
    expect(text).toContain('var(--foreground)')
    expect(text).toContain('var(--card)')
    expect(text).toContain('var(--muted-foreground)')
    expect(text).toContain('var(--border)')
    expect(text).toContain('var(--primary)')
    expect(text).toContain('var(--accent)')
    expect(text).toContain('var(--chart-1)')
    expect(text).toContain('var(--radius)')
    expect(text).toContain('100vh')
    expect(text).toContain('height: 100%')
    expect(text).toContain('window.tuffUI.sendPrompt({ text })')
    expect(text).toContain('window.tuffUI.openLink({ url })')
    expect(text).toContain('Do not announce or restate the visual in surrounding prose.')
  })
})

describe('toolFaceOf for tuff_render_ui and tuff_render_sandbox_ui', () => {
  it('parses settled tuff_render_ui and prefixed tuff:ui: envelopes into openui faces', () => {
    const part = makeTool({
      name: 'tuff_render_ui',
      status: 'done',
      output: `${UI_RESULT_PREFIX}${JSON.stringify({ title: 'KPI Summary', spec: 'root = Title("OK")' })}`,
    })
    expect(toolFaceOf(part)).toEqual({
      kind: 'openui',
      title: 'KPI Summary',
      spec: 'root = Title("OK")',
    })

    const prefixed = makeTool({
      name: 'custom_ui_tool',
      status: 'done',
      output: `${UI_RESULT_PREFIX}${JSON.stringify({ spec: 'root = Text("Hi")' })}`,
    })
    expect(toolFaceOf(prefixed)).toEqual({
      kind: 'openui',
      title: undefined,
      spec: 'root = Text("Hi")',
    })

    // Rejects running, malformed, or empty spec
    expect(toolFaceOf(makeTool({ name: 'tuff_render_ui', status: 'running', output: part.output }))).toBeNull()
    expect(toolFaceOf(makeTool({ name: 'tuff_render_ui', status: 'done', output: `${UI_RESULT_PREFIX}{broken` }))).toBeNull()
    expect(toolFaceOf(makeTool({ name: 'tuff_render_ui', status: 'done', output: `${UI_RESULT_PREFIX}{"spec":"   "}` }))).toBeNull()
  })

  it('parses settled tuff_render_sandbox_ui envelopes and ignores invalid/errored ones', () => {
    const settled = makeTool({
      name: 'tuff_render_sandbox_ui',
      status: 'done',
      output: formatSandboxUiEnvelope(sampleSpec),
    })
    const face = toolFaceOf(settled)
    expect(face?.kind).toBe('sandbox-ui')
    if (face?.kind === 'sandbox-ui') {
      expect(face.spec?.title).toBe('Interactive loan calculator')
      expect(face.spec?.html).toBe(sampleSpec.html)
      expect(face.streaming).toBeNull()
    }

    const customNamed = makeTool({
      name: 'custom_sandbox',
      status: 'done',
      output: formatSandboxUiEnvelope(sampleSpec),
    })
    expect(toolFaceOf(customNamed)?.kind).toBe('sandbox-ui')

    expect(toolFaceOf(makeTool({ name: 'tuff_render_sandbox_ui', status: 'error', error: 'Invalid' }))).toBeNull()
    expect(toolFaceOf(makeTool({ name: 'tuff_render_sandbox_ui', status: 'done', output: `${SANDBOX_UI_RESULT_PREFIX}{bad` }))).toBeNull()
  })

  it('parses live streaming tuff_render_sandbox_ui from logs and input via parsePartialSandboxUiArgs', () => {
    const phase1 = makeTool({
      name: 'tuff_render_sandbox_ui',
      status: 'running',
      logs: '{"title":"Physics Lab","initialHeight":360,"placeholderMessages":["Setting up canvas…"',
    })
    const face1 = toolFaceOf(phase1)
    expect(face1?.kind).toBe('sandbox-ui')
    if (face1?.kind === 'sandbox-ui') {
      expect(face1.spec).toBeNull()
      expect(face1.streaming?.generating).toBe(true)
      expect(face1.streaming?.title).toBe('Physics Lab')
      expect(face1.streaming?.initialHeight).toBe(360)
      expect(face1.streaming?.placeholderMessages).toEqual(['Setting up canvas…'])
      expect(face1.streaming?.hasPreview).toBe(false)
    }

    const phase2 = makeTool({
      name: 'tuff_render_sandbox_ui',
      status: 'running',
      logs: '{"title":"Physics Lab","initialHeight":360,"css":".box{padding:8px}","html":"<div class=\\"box\\"><p>Running',
    })
    const face2 = toolFaceOf(phase2)
    expect(face2?.kind).toBe('sandbox-ui')
    if (face2?.kind === 'sandbox-ui') {
      expect(face2.streaming?.cssComplete).toBe(true)
      expect(face2.streaming?.hasPreview).toBe(true)
      expect(face2.streaming?.previewHtml).toContain('Running')
      expect(face2.streaming?.previewHtml).toContain('</p></div>')
    }

    // Prefer complete tool.input when longer than logs (after tool-input-end)
    const fromInput = makeTool({
      name: 'tuff_render_sandbox_ui',
      status: 'running',
      logs: '{"title":"Short',
      input: JSON.stringify({ title: 'From Input', css: '.a{}', html: '<p>Ready</p>' }),
    })
    const face3 = toolFaceOf(fromInput)
    expect(face3?.kind).toBe('sandbox-ui')
    if (face3?.kind === 'sandbox-ui') {
      expect(face3.streaming?.title).toBe('From Input')
      expect(face3.streaming?.hasPreview).toBe(true)
    }
  })
})

describe('txAiSandboxUI lifecycle, security, and T3 toolbar', () => {
  it('reserves initialHeight in Phase 1, rotates placeholderMessages every 5s, and jumps immediately to newly appended items', async () => {
    vi.useFakeTimers()
    try {
      const mock = createMockRuntime({ status: 'placeholder', srcdoc: '' })
      const streaming1: PartialSandboxUiState = {
        ...parsePartialSandboxUiArgs('', { generating: true }),
        title: 'Solar simulator',
        initialHeight: 380,
        placeholderMessages: ['Step 1: computing orbits', 'Step 2: drawing trajectories'],
      }
      const wrapper = mount(TxAiSandboxUI, {
        props: {
          streaming: streaming1,
          runtime: mock.factory,
        },
      })

      const placeholder = wrapper.get('[data-testid="sandbox-placeholder"]')
      expect(placeholder.attributes('style')).toContain('min-height: 380px')
      expect(wrapper.get('.tx-ai-sandbox-ui__placeholder-msg').text()).toBe('Step 1: computing orbits')

      await vi.advanceTimersByTimeAsync(5000)
      expect(wrapper.get('.tx-ai-sandbox-ui__placeholder-msg').text()).toBe('Step 2: drawing trajectories')

      // Newly appended placeholder message immediately jumps into view!
      await wrapper.setProps({
        streaming: {
          ...streaming1,
          placeholderMessages: [...streaming1.placeholderMessages, 'Step 3: finalizing controls'],
        },
      })
      expect(wrapper.get('.tx-ai-sandbox-ui__placeholder-msg').text()).toBe('Step 3: finalizing controls')

      // Continues rotating after another 5s
      await vi.advanceTimersByTimeAsync(5000)
      expect(wrapper.get('.tx-ai-sandbox-ui__placeholder-msg').text()).toBe('Step 1: computing orbits')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('transitions Phase 2 streaming preview → Phase 3 ready without remounting the iframe and enforces sandbox="allow-scripts" only', async () => {
    const mock = createMockRuntime({
      status: 'streaming',
      srcdoc: '<!DOCTYPE html><body><p>Preview chunk</p></body>',
      height: 300,
    })
    const streamingPreview: PartialSandboxUiState = {
      ...parsePartialSandboxUiArgs('{"title":"Graph","css":".g{}","html":"<p>Preview chunk</p>"}', { generating: true }),
      generating: true,
      hasPreview: true,
    }
    const wrapper = mount(TxAiSandboxUI, {
      props: {
        streaming: streamingPreview,
        runtime: mock.factory,
      },
    })

    expect(wrapper.find('[data-testid="sandbox-streaming-banner"]').exists()).toBe(true)
    const iframeBefore = wrapper.get('iframe').element as HTMLIFrameElement
    expect(iframeBefore.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframeBefore.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(iframeBefore.classList.contains('is-non-interactive')).toBe(true)

    // Transition to finalized Phase 3
    mock.status.value = 'ready'
    mock.srcdoc.value = '<!DOCTYPE html><body><p>Final interactive</p></body>'
    await wrapper.setProps({ spec: sampleSpec, streaming: null })
    await nextTick()

    const iframeAfter = wrapper.get('iframe').element as HTMLIFrameElement
    expect(iframeAfter).toBe(iframeBefore)
    expect(mock.getCallCount()).toBe(1)
    expect(iframeAfter.classList.contains('is-non-interactive')).toBe(false)
    expect(iframeAfter.getAttribute('sandbox')).toBe('allow-scripts')
    expect(wrapper.find('[data-testid="sandbox-streaming-banner"]').exists()).toBe(false)

    // Forward bridge callbacks to component emits and reject sendPrompt when no host handler is wired
    await expect(mock.getHandlers()?.onSendPrompt?.('Explain these numbers')).rejects.toThrow(
      'Host prompt handler is unavailable.',
    )
    mock.getHandlers()?.onOpenLink?.('https://example.com')
    mock.getHandlers()?.onCopy?.('42')
    mock.getHandlers()?.onImageClick?.({ src: 'data:image/png;base64,AAA', alt: 'Chart' })

    expect(wrapper.emitted('send-prompt')).toEqual([['Explain these numbers']])
    expect(wrapper.emitted('open-link')).toEqual([['https://example.com']])
    expect(wrapper.emitted('copy')).toEqual([['42']])
    expect(wrapper.emitted('image-click')).toEqual([[{ src: 'data:image/png;base64,AAA', alt: 'Chart' }]])
  })

  it('supports centered zoom-out/zoom-in/reset, reload, source tabs (preserving iframe), standalone export, and expand with Esc close', async () => {
    const mock = createMockRuntime({ status: 'ready', height: 400 })
    const wrapper = mount(TxAiSandboxUI, {
      props: {
        spec: sampleSpec,
        runtime: mock.factory,
      },
    })

    const originalIframe = wrapper.get('iframe').element

    // Zoom out: centered transformOrigin: top center, scaled height = 400 * 0.85 = 340px
    expect(wrapper.get('[data-testid="sandbox-zoom-reset"]').text()).toBe('100%')
    await wrapper.get('[data-testid="sandbox-zoom-out"]').trigger('click')
    expect(wrapper.get('[data-testid="sandbox-zoom-reset"]').text()).toBe('85%')
    const scaledLayer = wrapper.get('.tx-ai-sandbox-ui__scaled-layer').attributes('style') ?? ''
    expect(scaledLayer).toContain('translateX(-50%) scale(0.85)')
    expect(scaledLayer).toContain('transform-origin: top center')
    expect(wrapper.get('.tx-ai-sandbox-ui__sizer').attributes('style')).toContain('height: 340px')

    // Zoom in & reset
    await wrapper.get('[data-testid="sandbox-zoom-in"]').trigger('click')
    expect(wrapper.get('[data-testid="sandbox-zoom-reset"]').text()).toBe('100%')
    await wrapper.get('[data-testid="sandbox-zoom-in"]').trigger('click')
    expect(wrapper.get('[data-testid="sandbox-zoom-reset"]').text()).toBe('115%')
    await wrapper.get('[data-testid="sandbox-zoom-reset"]').trigger('click')
    expect(wrapper.get('[data-testid="sandbox-zoom-reset"]').text()).toBe('100%')

    // Toggle Source view -> inspect tabs -> toggle back without remounting iframe
    await wrapper.get('[data-testid="sandbox-toggle-source"]').trigger('click')
    expect(wrapper.find('[data-testid="sandbox-source-view"]').exists()).toBe(true)
    expect(wrapper.get('.tx-ai-sandbox-ui__code').text()).toContain('Calculate')

    await wrapper.get('[data-testid="sandbox-source-tab-css"]').trigger('click')
    expect(wrapper.get('.tx-ai-sandbox-ui__code').text()).toContain('.loan')

    await wrapper.get('[data-testid="sandbox-source-tab-js"]').trigger('click')
    expect(wrapper.get('.tx-ai-sandbox-ui__code').text()).toContain('function compute()')

    await wrapper.get('[data-testid="sandbox-source-tab-standalone"]').trigger('click')
    expect(wrapper.get('.tx-ai-sandbox-ui__code').text()).toContain('Content-Security-Policy')

    await wrapper.get('[data-testid="sandbox-toggle-source"]').trigger('click')
    expect(wrapper.find('[data-testid="sandbox-source-view"]').exists()).toBe(false)
    expect(wrapper.get('iframe').element).toBe(originalIframe)

    // Export standalone HTML emits 'copy' with full CSP standalone document once clipboard succeeds
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    await wrapper.get('[data-testid="sandbox-export"]').trigger('click')
    await nextTick()
    const copiedEvents = wrapper.emitted('copy')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(copiedEvents?.length).toBe(1)
    expect(copiedEvents?.[0]?.[0]).toContain('<!DOCTYPE html>')
    expect(copiedEvents?.[0]?.[0]).toContain('Content-Security-Policy')
    expect(copiedEvents?.[0]?.[0]).toContain('Interactive loan calculator')

    // Reload calls runtime.reload()
    await wrapper.get('[data-testid="sandbox-reload"]').trigger('click')
    expect(mock.reload).toHaveBeenCalledTimes(1)

    // Expand without external @expand listener opens built-in fullscreen dialog & Esc closes it
    await wrapper.get('[data-testid="sandbox-expand"]').trigger('click')
    expect(wrapper.emitted('expand')).toEqual([[{ spec: sampleSpec, title: 'Interactive loan calculator' }]])
    expect(wrapper.find('[data-testid="sandbox-fullscreen-dialog"]').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('[data-testid="sandbox-fullscreen-dialog"]').exists()).toBe(false)
  })

  it('delegates Expand to external @expand listener without opening duplicate fullscreen dialog', async () => {
    const mock = createMockRuntime({ status: 'ready' })
    const onExpand = vi.fn()
    const wrapper = mount(TxAiSandboxUI, {
      props: {
        spec: sampleSpec,
        runtime: mock.factory,
        onExpand,
      },
    })

    await wrapper.get('[data-testid="sandbox-expand"]').trigger('click')
    expect(onExpand).toHaveBeenCalledWith({ spec: sampleSpec, title: 'Interactive loan calculator' })
    expect(wrapper.find('[data-testid="sandbox-fullscreen-dialog"]').exists()).toBe(false)
  })

  it('renders error / blocked / timedOut diagnostics with Ask AI to fix, Reload, and Inspect Source, plus graceful no-runtime fallback', async () => {
    const mock = createMockRuntime({
      status: 'failed',
      srcdoc: '',
      errorMessage: 'TypeError: Cannot read properties of null',
      errors: [{ kind: 'runtime', message: 'TypeError: Cannot read properties of null', line: 14, column: 3 }],
    })
    const wrapper = mount(TxAiSandboxUI, {
      props: {
        spec: sampleSpec,
        runtime: mock.factory,
      },
    })

    const alert = wrapper.get('[data-testid="sandbox-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('TypeError: Cannot read properties of null')

    await wrapper.get('[data-testid="sandbox-ask-fix"]').trigger('click')
    expect(wrapper.emitted('ask-fix')).toEqual([
      [
        {
          error: expect.stringContaining('TypeError: Cannot read properties of null'),
          spec: sampleSpec,
        },
      ],
    ])

    await wrapper.get('[data-testid="sandbox-error-reload"]').trigger('click')
    expect(mock.reload).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="sandbox-error-source"]').trigger('click')
    expect(wrapper.find('[data-testid="sandbox-source-view"]').exists()).toBe(true)

    // No-runtime fallback
    const noRuntimeWrapper = mount(TxAiSandboxUI, {
      props: {
        spec: sampleSpec,
        runtime: null,
        labels: { noRuntimeTitle: 'Host runtime missing' },
      },
    })
    expect(noRuntimeWrapper.get('[data-testid="sandbox-no-runtime"]').text()).toContain('Host runtime missing')
    expect(noRuntimeWrapper.find('iframe').exists()).toBe(false)
    await noRuntimeWrapper.get('[data-testid="sandbox-fallback-source"]').trigger('click')
    expect(noRuntimeWrapper.find('[data-testid="sandbox-source-view"]').exists()).toBe(true)
  })
})

describe('txAiAssistantTurn dual-track integration', () => {
  it('renders tuff_render_ui (Track A) and streaming/settled tuff_render_sandbox_ui (Track B) outside TxAiWorkingPanel and forwards events', async () => {
    const mock = createMockRuntime({ status: 'streaming', srcdoc: '<!DOCTYPE html><body>stream</body>', height: 260 })
    const workPart = makeTool({ id: 'bash-1', name: 'bash', status: 'done', output: 'ok' })
    const openuiPart = makeTool({
      id: 'ui-1',
      name: 'tuff_render_ui',
      status: 'done',
      output: `${UI_RESULT_PREFIX}${JSON.stringify({
        title: 'Revenue overview',
        spec: 'root = Col([Title("Q4 Metrics", "md"), Button("Drill down", @ToAssistant("Show Q4 breakdown"))], 2)',
      })}`,
    })
    const streamingSandboxPart = makeTool({
      id: 'sandbox-1',
      name: 'tuff_render_sandbox_ui',
      status: 'running',
      logs: '{"title":"Physics Sim","initialHeight":280,"css":".s{}","html":"<p>Live sim</p>"',
    })

    const segments: TxAiSegment[] = [
      { kind: 'tool', id: workPart.id, part: workPart },
      { kind: 'tool', id: openuiPart.id, part: openuiPart },
      { kind: 'tool', id: streamingSandboxPart.id, part: streamingSandboxPart },
    ]

    const onSandboxUiExpand = vi.fn()
    const wrapper = mount(TxAiAssistantTurn, {
      props: {
        segments,
        streaming: true,
        groupWork: true,
        motion: 'none',
        sandboxUiRuntime: mock.factory,
        onSandboxUiExpand,
      },
    })
    await flushPromises()

    const working = wrapper.get('.tx-ai-working')
    // Both faces penetrate OUTSIDE TxAiWorkingPanel!
    expect(working.find('.tx-ai-openui').exists()).toBe(false)
    expect(working.find('.tx-ai-sandbox-ui').exists()).toBe(false)
    expect(wrapper.find('.tx-ai-openui').exists()).toBe(true)
    expect(wrapper.get('.tx-ai-turn__openui-title').text()).toBe('Revenue overview')
    expect(wrapper.find('.tx-ai-sandbox-ui').exists()).toBe(true)
    expect(wrapper.get('.tx-ai-sandbox-ui__title').text()).toBe('Physics Sim')

    // Track A OpenUI button forwards @action → openui-action
    await wrapper.get('.tx-ai-openui button').trigger('click')
    expect(wrapper.emitted('openui-action')?.[0]?.[0]).toMatchObject({
      type: 'continue_conversation',
      context: 'Show Q4 breakdown',
    })

    // Transition Track B to settled result
    mock.status.value = 'ready'
    mock.srcdoc.value = '<!DOCTYPE html><body>settled</body>'
    const settledSandboxPart = makeTool({
      id: 'sandbox-1',
      name: 'tuff_render_sandbox_ui',
      status: 'done',
      output: formatSandboxUiEnvelope(sampleSpec),
    })
    await wrapper.setProps({
      streaming: false,
      segments: [
        { kind: 'tool', id: workPart.id, part: workPart },
        { kind: 'tool', id: openuiPart.id, part: openuiPart },
        { kind: 'tool', id: settledSandboxPart.id, part: settledSandboxPart },
      ],
    })
    await nextTick()

    // Bridge callbacks propagate cleanly through TxAiAssistantTurn emits; without awaitable
    // sandboxUiHandlers.onSendPrompt the promise explicitly rejects instead of reporting ok:true.
    await expect(mock.getHandlers()?.onSendPrompt?.('Recalculate for 15 years')).rejects.toThrow(
      'Host prompt handler is unavailable.',
    )
    mock.getHandlers()?.onOpenLink?.('https://tuff.app')
    mock.getHandlers()?.onCopy?.('copied-data')
    mock.getHandlers()?.onImageClick?.({ src: 'data:image/png;base64,BBB', alt: 'Plot' })

    expect(wrapper.emitted('sandbox-ui-send-prompt')).toEqual([['Recalculate for 15 years']])
    expect(wrapper.emitted('sandbox-ui-open-link')).toEqual([['https://tuff.app']])
    expect(wrapper.emitted('sandbox-ui-copy')).toEqual([['copied-data']])
    expect(wrapper.emitted('sandbox-ui-image-click')).toEqual([[{ src: 'data:image/png;base64,BBB', alt: 'Plot' }]])

    // Expand forwards to external handler without opening duplicate built-in fullscreen dialog
    await wrapper.get('[data-testid="sandbox-expand"]').trigger('click')
    expect(onSandboxUiExpand).toHaveBeenCalledWith({ spec: sampleSpec, title: 'Interactive loan calculator' })
    expect(wrapper.find('[data-testid="sandbox-fullscreen-dialog"]').exists()).toBe(false)

    // Error state forwards sandbox-ui-ask-fix
    mock.status.value = 'failed'
    mock.errorMessage.value = 'Script error'
    await nextTick()
    await wrapper.get('[data-testid="sandbox-ask-fix"]').trigger('click')
    expect(wrapper.emitted('sandbox-ui-ask-fix')).toEqual([[{ error: 'Script error', spec: sampleSpec }]])
  })
})
