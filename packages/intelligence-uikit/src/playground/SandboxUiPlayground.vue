<script setup lang="ts">
import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type {
  PartialSandboxUiState,
  SandboxUiRuntimeFactory,
  SandboxUiRuntimeStatus,
  SandboxUiSpec,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import type { TxAiSegment } from '../types'
import {
  assembleStandaloneSandboxHtml,
  formatSandboxUiEnvelope,
  parsePartialSandboxUiArgs,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { UI_RESULT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { TxAiAssistantTurn } from '../components/conversation'
import { TxAiSandboxUI } from '../components/intelligence-ui'
import '../style/index.scss'

type DemoStage = 'placeholder' | 'streaming' | 'ready' | 'error' | 'no-runtime'

const dark = ref(false)
const stage = ref<DemoStage>('ready')
const lastEvent = ref<{ kind: string; payload: unknown } | null>(null)
const replayActive = ref(false)
const streamedChunks = ref('')
let replayTimer: ReturnType<typeof setInterval> | undefined

const initialTheme = document.documentElement.dataset.theme
const initialDark = document.documentElement.classList.contains('dark')
watch(dark, (value) => {
  document.documentElement.dataset.theme = value ? 'dark' : 'light'
  document.documentElement.classList.toggle('dark', value)
}, { immediate: true })

const demoSpec: SandboxUiSpec = {
  title: 'Compound interest visualizer',
  initialHeight: 320,
  placeholderMessages: [
    'Laying out parameter sliders…',
    'Preparing projection SVG chart…',
    'Wiring live compounding math…',
  ],
  css: [
    '.calc { display: grid; gap: 14px; font-family: var(--font-sans); }',
    '.controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }',
    '.card { padding: 14px; border-radius: var(--radius); background: var(--card); border: 1px solid var(--border); }',
    '.label { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted-foreground); margin-bottom: 6px; }',
    '.value { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--foreground); }',
    '.bars { display: flex; align-items: flex-end; gap: 6px; height: 120px; padding-top: 8px; }',
    '.bar { flex: 1; border-radius: 6px 6px 2px 2px; background: var(--chart-1); min-height: 8px; }',
  ].join('\n'),
  html: [
    '<div class="calc">',
    '  <div class="controls">',
    '    <div class="card"><div class="label"><span>Principal</span><strong id="p-val">$10,000</strong></div><input id="p" type="range" min="1000" max="50000" step="1000" value="10000" style="width:100%"></div>',
    '    <div class="card"><div class="label"><span>Annual rate</span><strong id="r-val">7%</strong></div><input id="r" type="range" min="1" max="15" step="0.5" value="7" style="width:100%"></div>',
    '    <div class="card"><div class="label"><span>Projected total (10y)</span></div><div id="total" class="value">$19,672</div></div>',
    '  </div>',
    '  <div class="card"><div id="bars" class="bars" aria-label="10-year projection"></div></div>',
    '</div>',
  ].join('\n'),
  jsFunctions: [
    'function recalc() {',
    '  var p = Number(document.getElementById("p").value);',
    '  var r = Number(document.getElementById("r").value) / 100;',
    '  document.getElementById("p-val").textContent = "$" + p.toLocaleString();',
    '  document.getElementById("r-val").textContent = (r * 100).toFixed(1) + "%";',
    '  var vals = [];',
    '  for (var y = 1; y <= 10; y++) vals.push(Math.round(p * Math.pow(1 + r, y)));',
    '  var max = vals[vals.length - 1] || 1;',
    '  document.getElementById("total").textContent = "$" + max.toLocaleString();',
    '  var bars = document.getElementById("bars");',
    '  bars.innerHTML = vals.map(function (v) { return "<div class=\\"bar\\" style=\\"height:" + Math.max(8, Math.round((v / max) * 100)) + "%\\" title=\\"$"+v.toLocaleString()+"\\"></div>"; }).join("");',
    '}',
  ].join('\n'),
  jsExpressions: [
    'document.getElementById("p").addEventListener("input", recalc);',
    'document.getElementById("r").addEventListener("input", recalc);',
    'recalc();',
  ],
}

const fullArgsJson = JSON.stringify(demoSpec)

const placeholderStreamingState: PartialSandboxUiState = parsePartialSandboxUiArgs(
  JSON.stringify({
    title: demoSpec.title,
    initialHeight: demoSpec.initialHeight,
    placeholderMessages: demoSpec.placeholderMessages,
  }).slice(0, -1),
  { generating: true },
)

const previewStreamingState: PartialSandboxUiState = parsePartialSandboxUiArgs(
  fullArgsJson.slice(0, Math.floor(fullArgsJson.length * 0.65)),
  { generating: true },
)

const activeStreaming = computed<PartialSandboxUiState | null>(() => {
  if (replayActive.value) {
    return parsePartialSandboxUiArgs(streamedChunks.value, { generating: true })
  }
  if (stage.value === 'placeholder') return placeholderStreamingState
  if (stage.value === 'streaming') return previewStreamingState
  return null
})

const activeSpec = computed<SandboxUiSpec | null>(() => {
  if (replayActive.value) return null
  if (stage.value === 'placeholder' || stage.value === 'streaming') return null
  return demoSpec
})

const playgroundRuntime: SandboxUiRuntimeFactory = (options) => {
  const status = ref<SandboxUiRuntimeStatus>('placeholder')
  const srcdoc = ref('')
  const height = ref(demoSpec.initialHeight ?? 320)
  const errorMessage = ref('')
  const errors = ref<Array<{ message: string; kind?: 'runtime' | 'csp' | 'timeout' | 'rejection' }>>([])

  const sync = () => {
    const theme = { appearance: dark.value ? 'dark' as const : 'light' as const, reducedMotion: false, vars: {} }
    if (!replayActive.value && stage.value === 'error') {
      status.value = 'failed'
      srcdoc.value = ''
      errorMessage.value = 'ReferenceError: renderChart is not defined at line 12:5'
      errors.value = [{ kind: 'runtime', message: errorMessage.value }]
      return
    }
    const streaming = options.streaming?.value ?? null
    const spec = options.spec.value
    if (streaming?.generating) {
      height.value = streaming.initialHeight
      if (!streaming.hasPreview) {
        status.value = 'placeholder'
        srcdoc.value = ''
      }
      else {
        status.value = 'streaming'
        srcdoc.value = `<!DOCTYPE html><html><head><style>${streaming.css}</style></head><body>${streaming.previewHtml}</body></html>`
      }
      errorMessage.value = ''
      errors.value = []
      return
    }
    if (spec) {
      status.value = 'ready'
      height.value = spec.initialHeight ?? 320
      srcdoc.value = assembleStandaloneSandboxHtml(spec, theme)
      errorMessage.value = ''
      errors.value = []
      return
    }
    status.value = 'placeholder'
    srcdoc.value = ''
  }

  watch([() => options.spec.value, () => options.streaming?.value, stage, dark, replayActive], sync, { immediate: true })

  return {
    srcdoc,
    status,
    height,
    errorMessage,
    errors,
    reload: () => {
      if (stage.value === 'error') stage.value = 'ready'
      sync()
    },
  }
}

const activeRuntime = computed<SandboxUiRuntimeFactory | null>(() =>
  stage.value === 'no-runtime' ? null : playgroundRuntime,
)

const openuiToolPart: AiToolCallPart = {
  type: 'tool-call',
  id: 'tool-openui-1',
  name: 'tuff_render_ui',
  status: 'done',
  output: `${UI_RESULT_PREFIX}${JSON.stringify({
    title: 'Track A · Native OpenUI summary',
    spec: 'root = Col([Title("Portfolio snapshot", "md"), Row([Badge("Verified", "success"), Badge("Native TuffEx", "info")], 2), Text("Track A stays native in Vue for cards, KPIs, forms, and standard charts.")], 2)',
  })}`,
}

const dualTrackSegments = computed<TxAiSegment[]>(() => {
  const sandboxPart: AiToolCallPart = replayActive.value
    ? {
        type: 'tool-call',
        id: 'tool-sandbox-1',
        name: 'tuff_render_sandbox_ui',
        status: 'running',
        logs: streamedChunks.value,
      }
    : {
        type: 'tool-call',
        id: 'tool-sandbox-1',
        name: 'tuff_render_sandbox_ui',
        status: 'done',
        output: formatSandboxUiEnvelope(demoSpec),
      }
  return [
    { kind: 'tool', id: openuiToolPart.id, part: openuiToolPart },
    { kind: 'tool', id: sandboxPart.id, part: sandboxPart },
  ]
})

function record(kind: string, payload: unknown) {
  lastEvent.value = { kind, payload }
}

function stopReplay() {
  if (replayTimer !== undefined) {
    clearInterval(replayTimer)
    replayTimer = undefined
  }
  replayActive.value = false
}

function replayLifecycle() {
  stopReplay()
  stage.value = 'ready'
  replayActive.value = true
  streamedChunks.value = ''
  let cursor = 0
  replayTimer = setInterval(() => {
    cursor = Math.min(fullArgsJson.length, cursor + 36)
    streamedChunks.value = fullArgsJson.slice(0, cursor)
    if (cursor >= fullArgsJson.length) {
      stopReplay()
    }
  }, 40)
}

onBeforeUnmount(() => {
  stopReplay()
  document.documentElement.classList.toggle('dark', initialDark)
  if (initialTheme === undefined) delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = initialTheme
})
</script>

<template>
  <main class="sandbox-playground" :class="{ 'is-dark': dark }">
    <header class="sandbox-playground__header">
      <div>
        <a href="/">intelligence-uikit</a>
        <h1>TuffIntelligenceUI · Sandbox UI Playground</h1>
        <p>Inspect Phase 1 Placeholder → Phase 2 Streaming Preview → Phase 3 Interactive Sandbox, Error/Ask-Fix, and Dual-Track turns.</p>
      </div>
      <div class="sandbox-playground__controls">
        <button type="button" @click="replayLifecycle">
          {{ replayActive ? 'Restart stream replay' : 'Replay streaming lifecycle' }}
        </button>
        <button type="button" :aria-pressed="dark" @click="dark = !dark">
          {{ dark ? 'Light mode' : 'Dark mode' }}
        </button>
      </div>
    </header>

    <nav class="sandbox-playground__stages" aria-label="Sandbox lifecycle state">
      <button
        v-for="item in (['placeholder', 'streaming', 'ready', 'error', 'no-runtime'] as DemoStage[])"
        :key="item"
        type="button"
        :class="{ 'is-active': !replayActive && stage === item }"
        @click="stopReplay(); stage = item"
      >
        {{ item }}
      </button>
    </nav>

    <aside class="sandbox-playground__log" role="status" aria-live="polite">
      <strong>Last event</strong>
      <code>{{ lastEvent ? `${lastEvent.kind}: ${JSON.stringify(lastEvent.payload)}` : 'Interact with toolbar controls or buttons above.' }}</code>
    </aside>

    <section class="sandbox-playground__section">
      <h2>Standalone TxAiSandboxUI</h2>
      <TxAiSandboxUI
        :spec="activeSpec"
        :streaming="activeStreaming"
        :runtime="activeRuntime"
        @expand="record('expand', { title: $event.title })"
        @ask-fix="record('ask-fix', { error: $event.error })"
        @open-link="record('open-link', $event)"
        @send-prompt="record('send-prompt', $event)"
        @copy="record('copy', { chars: $event.length })"
        @image-click="record('image-click', $event)"
      />
    </section>

    <section class="sandbox-playground__section">
      <h2>Dual-track TxAiAssistantTurn (Track A OpenUI + Track B Sandbox UI)</h2>
      <TxAiAssistantTurn
        :segments="dualTrackSegments"
        :streaming="replayActive"
        :group-work="true"
        :sandbox-ui-runtime="activeRuntime"
        @openui-action="record('openui-action', $event)"
        @sandbox-ui-send-prompt="record('sandbox-ui-send-prompt', $event)"
        @sandbox-ui-open-link="record('sandbox-ui-open-link', $event)"
        @sandbox-ui-copy="record('sandbox-ui-copy', { chars: $event.length })"
        @sandbox-ui-ask-fix="record('sandbox-ui-ask-fix', { error: $event.error })"
      />
    </section>
  </main>
</template>

<style scoped>
.sandbox-playground {
  max-width: 980px;
  margin: 0 auto;
  padding: 32px 24px 64px;
  color: var(--tx-text-color-primary, #1f2329);
  font-family: var(--tx-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
}

.sandbox-playground__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 20px;
}

.sandbox-playground__header a {
  color: var(--tx-color-primary, #3b82f6);
  font-size: 13px;
  text-decoration: none;
}

.sandbox-playground h1 {
  margin: 8px 0 6px;
  font-size: 24px;
  font-weight: 600;
}

.sandbox-playground h2 {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 600;
}

.sandbox-playground__header p {
  margin: 0;
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 13px;
}

.sandbox-playground__controls,
.sandbox-playground__stages {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sandbox-playground__stages {
  margin-bottom: 16px;
}

.sandbox-playground button {
  padding: 6px 12px;
  border: 0;
  border-radius: 8px;
  background: var(--tx-bg-color, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color, #dcdfe6);
  color: var(--tx-text-color-primary, #1f2329);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.sandbox-playground button.is-active {
  background: var(--tx-color-primary-light-9, #ecf5ff);
  box-shadow: inset 0 0 0 1px var(--tx-color-primary, #3b82f6);
}

.sandbox-playground__log {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 20px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--tx-fill-color-light, #f4f5f9);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.sandbox-playground__section {
  margin-bottom: 28px;
}
</style>
