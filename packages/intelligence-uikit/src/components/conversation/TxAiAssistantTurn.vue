<script setup lang="ts">
/* eslint-disable vue/custom-event-name-casing -- kebab-case is the form templates listen to (`@form-submit`) */
import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import type { FormFieldValue } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { TxAiAssistantTurnProps, TxAiSegment } from '../../types'
import type { TxAiToolFace } from '../../utils/tool-payload'
import { computed, getCurrentInstance, provide, reactive, ref, useSlots } from 'vue'
import { TxChainOfThought } from '@talex-touch/tuffex-ai/chain-of-thought'
import { TxStreamElement } from '@talex-touch/tuffex-ai/stream-element'
import { TxToolCallCard } from '@talex-touch/tuffex-ai/tool-call-card'
import { TxTextMorph } from '@talex-touch/tuffex-fx/text-morph'
import { TxThinkingOrb } from '@talex-touch/tuffex-ai/thinking-orb'
import { toolFaceOf } from '../../utils/tool-payload'
import { formatToolCallOutput, partitionAssistantSegments } from '../../utils/working-segments'
import { SANDBOX_UI_EXTERNAL_EXPAND_KEY } from '../intelligence-ui/types'
import TxAiSandboxUI from '../intelligence-ui/TxAiSandboxUI.vue'
import TxAiToolChart from '../tool-agent/TxAiToolChart.vue'
import TxAiToolForm from '../tool-agent/TxAiToolForm.vue'
import TxAiToolWidget from '../tool-agent/TxAiToolWidget.vue'
import TxAiTurnFooter from './TxAiTurnFooter.vue'
import TxAiWorkingPanel from './TxAiWorkingPanel.vue'
import TxAiErrorBlock from './TxAiErrorBlock.vue'
import TxAiOpenUI from '../openui/TxAiOpenUI.vue'
import { splitOpenUIFences } from '../openui/fences'
import type { OpenUIAction, OpenUIParseDiagnostic } from '../openui'
import type { SandboxUiExportArtifact } from '../intelligence-ui'

defineOptions({ name: 'TxAiAssistantTurn' })
const props = withDefaults(defineProps<TxAiAssistantTurnProps>(), {
  streaming: false,
  groupWork: false,
  workingStartedAt: undefined,
  workingDurationMs: undefined,
  workingLabels: () => ({}),
  elementProps: () => ({}),
  toolCallProps: () => ({}),
  payloadLabel: 'View payload',
  thinkingVerb: 'Thinking',
  thinkingLabel: 'Thinking…',
  compactingLabel: 'Compacting context…',
  steerLabel: 'Steer',
  motion: 'fade',
  openui: true,
})
const emit = defineEmits<{
  'form-submit': [part: AiToolCallPart, values: Record<string, FormFieldValue>]
  'form-change': [part: AiToolCallPart, values: Record<string, FormFieldValue>]
  'payload': [part: AiToolCallPart]
  'copy': [text: string]
  'regenerate': []
  'speak': []
  'branch': []
  'retry': []
  'error-action': []
  'openui-action': [event: OpenUIAction]
  'openui-ask-fix': [payload: { error: string; content: string; diagnostics: OpenUIParseDiagnostic[] }]
  'sandbox-ui-send-prompt': [text: string]
  'sandbox-ui-open-link': [url: string]
  'sandbox-ui-copy': [text: string]
  'sandbox-ui-expand': [payload: { spec: SandboxUiSpec; title: string }]
  'sandbox-ui-dock-canvas': [payload: { spec: SandboxUiSpec; title: string }]
  'sandbox-ui-detach': [payload: { spec: SandboxUiSpec; title: string }]
  'sandbox-ui-pin-corebox': [payload: { spec: SandboxUiSpec; title: string }]
  'sandbox-ui-export-artifact': [artifact: SandboxUiExportArtifact]
  'sandbox-ui-ask-fix': [payload: { error: string; spec: SandboxUiSpec }]
  'sandbox-ui-image-click': [payload: { src: string; alt?: string }]
}>()
defineSlots<{
  /** When present overrides tools; hasToolFace optionally restricts the override. */
  tool?: (props: { segment: Extract<TxAiSegment, { kind: 'tool' }> }) => unknown
  footer?: () => unknown
  error?: () => unknown
  default?: () => unknown
}>()
const slots = useSlots()
const instance = getCurrentInstance()
const hasExternalSandboxExpand = computed(() => {
  const vnodeProps = instance?.vnode.props
  return Boolean(vnodeProps && (typeof vnodeProps.onSandboxUiExpand === 'function' || Array.isArray(vnodeProps.onSandboxUiExpand)))
})
provide(SANDBOX_UI_EXTERNAL_EXPAND_KEY, hasExternalSandboxExpand)

const chainOpen = reactive(new Map<string, boolean>())
const toolOpen = reactive(new Map<string, boolean>())
const workingOpen = ref<boolean | undefined>(undefined)
const workingRowOpen = reactive(new Map<string, boolean>())
// Parse result envelopes once per update, never repeatedly in a template branch.
const toolFaces = computed(() => new Map(props.segments.flatMap(segment =>
  segment.kind === 'tool' ? [[segment.id, toolFaceOf(segment.part)] as const] : [],
)))

function faceOf<K extends TxAiToolFace['kind']>(id: string, kind: K): Extract<TxAiToolFace, { kind: K }> | null {
  const face = toolFaces.value.get(id)
  return face && face.kind === kind ? (face as Extract<TxAiToolFace, { kind: K }>) : null
}

function isExternalToolPart(part: AiToolCallPart): boolean {
  if (slots.tool && (!props.hasToolFace || props.hasToolFace(part))) return true
  const face = toolFaces.value.get(part.id)
  return Boolean(face && (face.kind !== 'widget' || props.widgetSandbox))
}

const partitioned = computed(() => {
  if (!props.groupWork) {
    return { workSegments: [] as TxAiSegment[], externalSegments: props.segments, hasActiveWork: false }
  }
  return partitionAssistantSegments({
    segments: props.segments,
    streaming: props.streaming,
    isExternalTool: isExternalToolPart,
  })
})

const renderedSegments = computed(() => partitioned.value.externalSegments)

function displayToolCall(part: AiToolCallPart): AiToolCallPart {
  if (part.status !== 'done' || !part.output) return part
  const formatted = formatToolCallOutput(part.name, part.output)
  return formatted === part.output ? part : { ...part, output: formatted }
}

// Prose and ```openui fences, split once per delta. Keys are `segment:index`, so a settled
// block is never re-mounted by the text that streams in after it.
const textParts = computed(() => new Map(renderedSegments.value.flatMap(segment =>
  segment.kind === 'text' && props.openui ? [[segment.id, splitOpenUIFences(segment.text)] as const] : [],
)))
</script>

<template>
  <div class="tx-ai-turn" :data-motion="motion">
    <TxAiWorkingPanel
      v-if="partitioned.workSegments.length > 0"
      class="tx-ai-turn__working"
      :segments="partitioned.workSegments"
      :streaming="streaming"
      :started-at="workingStartedAt"
      :duration-ms="workingDurationMs"
      :user-open="workingOpen"
      :row-open-map="workingRowOpen"
      :tool-call-props="toolCallProps"
      :steer-label="steerLabel"
      :labels="workingLabels"
      @toggle="workingOpen = $event"
      @toggle-row="(id, next) => workingRowOpen.set(id, next)"
    />
    <template v-for="segment in renderedSegments" :key="segment.id">
      <TxChainOfThought
        v-if="segment.kind === 'reasoning'"
        class="tx-ai-turn__chain"
        :steps="[segment.step]"
        :streaming="streaming"
        :default-open="false"
        :bullets="false"
        :user-open="chainOpen.get(segment.id)"
        :label="segment.step.title"
        @toggle="chainOpen.set(segment.id, $event)"
      />
      <div v-else-if="segment.kind === 'text' && openui" class="tx-ai-turn__text-flow">
        <template v-for="(part, index) in textParts.get(segment.id)" :key="`${segment.id}:${index}`">
          <TxStreamElement
            v-if="part.kind === 'markdown'"
            class="tx-ai-turn__text"
            v-bind="elementProps"
            :content="part.text"
            :streaming="segment.streaming && index === (textParts.get(segment.id)?.length ?? 1) - 1"
          />
          <TxAiOpenUI
            v-else
            class="tx-ai-turn__openui"
            :content="part.text"
            :streaming="segment.streaming && !part.complete"
            :labels="openuiLabels"
            :resolve-image="resolveOpenuiImage"
            @action="emit('openui-action', $event)"
            @ask-fix="emit('openui-ask-fix', $event)"
          />
        </template>
      </div>
      <TxStreamElement
        v-else-if="segment.kind === 'text'"
        class="tx-ai-turn__text"
        v-bind="elementProps"
        :content="segment.text"
        :streaming="segment.streaming"
      />
      <div
        v-else-if="segment.kind === 'steer'"
        class="tx-ai-turn__steer"
        role="note"
      >
        <span class="tx-ai-turn__steer-badge">
          <span class="i-ri-corner-down-right-line" aria-hidden="true" />
          <span>{{ steerLabel }}</span>
        </span>
        <span class="tx-ai-turn__steer-text">{{ segment.text }}</span>
      </div>
      <slot v-else-if="$slots.tool && (!hasToolFace || hasToolFace(segment.part))" name="tool" :segment="segment" />
      <div
        v-else-if="toolFaces.get(segment.id) && (toolFaces.get(segment.id)?.kind !== 'widget' || widgetSandbox)"
        class="tx-ai-turn__face"
        :class="{ 'tx-ai-turn__face--sandbox': toolFaces.get(segment.id)?.kind === 'sandbox-ui' }"
      >
        <TxAiToolChart
          v-if="faceOf(segment.id, 'chart')"
          v-bind="chartProps"
          :spec="faceOf(segment.id, 'chart')!.spec"
          :animate="streaming"
          :motion="motion === 'none' ? 'none' : 'fade'"
        />
        <TxAiToolForm
          v-else-if="faceOf(segment.id, 'form')"
          v-bind="formProps"
          :spec="faceOf(segment.id, 'form')!.spec"
          :submitted="submittedForms?.has(segment.part.id) || segment.part.submitted === true"
          :initial-values="formDrafts?.get(segment.part.id)"
          @submit="emit('form-submit', segment.part, $event)"
          @change="emit('form-change', segment.part, $event)"
        />
        <TxAiToolWidget
          v-else-if="widgetSandbox && faceOf(segment.id, 'widget')"
          v-bind="widgetProps"
          :source="faceOf(segment.id, 'widget')!.spec.source"
          :title="faceOf(segment.id, 'widget')!.spec.title"
          :fallback="segment.part.output"
          :sandbox="widgetSandbox"
        />
        <div v-else-if="faceOf(segment.id, 'openui')" class="tx-ai-turn__openui-face">
          <p v-if="faceOf(segment.id, 'openui')!.title" class="tx-ai-turn__openui-title">
            {{ faceOf(segment.id, 'openui')!.title }}
          </p>
          <TxAiOpenUI
            class="tx-ai-turn__openui"
            :content="faceOf(segment.id, 'openui')!.spec"
            :streaming="Boolean(faceOf(segment.id, 'openui')!.streaming)"
            :labels="openuiLabels"
            :resolve-image="resolveOpenuiImage"
            @action="emit('openui-action', $event)"
            @ask-fix="emit('openui-ask-fix', $event)"
          />
        </div>
        <TxAiSandboxUI
          v-else-if="faceOf(segment.id, 'sandbox-ui')"
          :spec="faceOf(segment.id, 'sandbox-ui')!.spec"
          :streaming="faceOf(segment.id, 'sandbox-ui')!.streaming"
          :runtime="sandboxUiRuntime"
          :handlers="sandboxUiHandlers"
          mode="inline"
          :title="faceOf(segment.id, 'sandbox-ui')!.spec?.title ?? faceOf(segment.id, 'sandbox-ui')!.streaming?.title"
          :labels="sandboxUiLabels"
          @send-prompt="emit('sandbox-ui-send-prompt', $event)"
          @open-link="emit('sandbox-ui-open-link', $event)"
          @copy="emit('sandbox-ui-copy', $event)"
          @expand="emit('sandbox-ui-expand', $event)"
          @dock-canvas="emit('sandbox-ui-dock-canvas', $event)"
          @detach="emit('sandbox-ui-detach', $event)"
          @pin-corebox="emit('sandbox-ui-pin-corebox', $event)"
          @export-artifact="emit('sandbox-ui-export-artifact', $event)"
          @ask-fix="emit('sandbox-ui-ask-fix', $event)"
          @image-click="emit('sandbox-ui-image-click', $event)"
        />
        <button v-if="showToolPayload" class="tx-ai-turn__payload" type="button" @click="emit('payload', segment.part)">
          <span class="i-ri-braces-line" aria-hidden="true" />{{ payloadLabel }}
        </button>
      </div>
      <TxToolCallCard
        v-else
        class="tx-ai-turn__tool"
        v-bind="toolCallProps"
        :tool-call="displayToolCall(segment.part)"
        :user-open="toolOpen.get(segment.id)"
        @toggle="toolOpen.set(segment.id, $event)"
      />
    </template>
    <div v-if="waiting" class="tx-ai-turn__thinking" role="status">
      <TxThinkingOrb :size="64" :display-size="28" variant="gradient" :label="thinkingVerb" :paused="motion === 'none'" />
      <TxTextMorph :text="thinkingLabel" :duration-ms="motion === 'none' ? 0 : 320" />
    </div>
    <p v-if="streaming && compacting" class="tx-ai-turn__compacting" role="status">
      <span class="i-ri-archive-2-line" aria-hidden="true" />{{ compactingLabel }}
    </p>
    <slot name="error">
      <TxAiErrorBlock v-if="error" v-bind="error" @retry="emit('retry')" @action="emit('error-action')" />
    </slot>
    <slot name="footer">
      <TxAiTurnFooter v-if="footer" v-bind="footer" :motion="motion" @copy="emit('copy', $event)" @regenerate="emit('regenerate')" @speak="emit('speak')" @branch="emit('branch')" />
    </slot>
    <slot />
  </div>
</template>

<style scoped>
.tx-ai-turn { --tx-ai-turn-gap: 10px; display: flex; flex-direction: column; gap: var(--tx-ai-turn-gap); width: 100%; min-width: 0; }
.tx-ai-turn__face { display: flex; flex-direction: column; gap: 8px; width: 100%; padding: 14px; box-sizing: border-box; border-radius: var(--tx-border-radius-large, 12px); box-shadow: inset 0 0 0 1px var(--tx-border-color-light); background: var(--tx-bg-color); }
.tx-ai-turn__face--sandbox { padding: 0; border-radius: 0; box-shadow: none; background: transparent; }
.tx-ai-turn__openui-face { display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; }
.tx-ai-turn__openui-title { margin: 0; color: var(--tx-text-color-primary); font-size: 13px; font-weight: 600; }
.tx-ai-turn__payload { display: inline-flex; align-items: center; align-self: flex-start; gap: 5px; padding: 2px 6px; border: none; border-radius: 4px; background: transparent; color: var(--tx-text-color-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.tx-ai-turn__payload:hover { background: var(--tx-fill-color-light); }
.tx-ai-turn__payload:focus-visible { outline: 2px solid var(--tx-color-primary); outline-offset: 2px; }
.tx-ai-turn__thinking { display: inline-flex; align-items: center; gap: 10px; margin: 4px 0; color: var(--tx-text-color-secondary); font-style: italic; }
.tx-ai-turn__compacting { display: inline-flex; gap: 6px; align-items: center; margin: 2px 0 0; color: var(--tx-text-color-secondary); font-size: 12px; }
.tx-ai-turn__steer { display: flex; align-items: baseline; gap: 8px; padding: 7px 12px; border-radius: var(--tx-border-radius-base, 10px); background: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 8%, var(--tx-fill-color-lighter, transparent)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-primary, #3b82f6) 24%, transparent); font-size: 13px; line-height: 1.5; }
.tx-ai-turn__steer-badge { display: inline-flex; flex: none; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 14%, transparent); color: var(--tx-color-primary, #3b82f6); font-size: 11px; font-weight: 500; line-height: 1.4; }
.tx-ai-turn__steer-text { min-width: 0; color: var(--tx-text-color-primary); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
