<script setup lang="ts">
/* eslint-disable vue/custom-event-name-casing -- kebab-case emits match Vue template conventions (`@ask-fix`, `@state-change`) */
import type { ActionPlan, ASTNode, ElementNode, EvaluationContext, ParseResult } from '@openuidev/lang-core'
import type { VNodeChild } from 'vue'
import type { OpenUIAction, OpenUIParseDiagnostic } from './context'
import { ACTION_STEPS, createStore, createStreamingParser, evaluate } from '@openuidev/lang-core'
import { computed, defineComponent, h, onBeforeUnmount, onErrorCaptured, provide, ref, shallowRef, toRef, watch } from 'vue'
import { OPENUI_CONTEXT } from './context'
import { library } from './library'
import { createReactiveStoreBridge, evaluateElementOwnProps, isElementNode, resolveRootElement } from './reactive-runtime'
import './openui.css'

const props = withDefaults(defineProps<{
  content: string
  streaming?: boolean
  labels?: Record<string, string>
  allowRemoteImages?: boolean
  initialState?: Record<string, unknown>
  resolveImage?: (query: string) => Promise<string | null>
}>(), { streaming: false, labels: () => ({}), allowRemoteImages: false, initialState: undefined })

const emit = defineEmits<{
  'action': [event: OpenUIAction]
  'ask-fix': [payload: { error: string; content: string; diagnostics: OpenUIParseDiagnostic[] }]
  'state-change': [state: Record<string, unknown>]
}>()
const sessionRemoteImagesAllowed = ref(false)
const effectiveAllowRemoteImages = computed(() => props.allowRemoteImages || sessionRemoteImagesAllowed.value)

const schema = library.toJSONSchema()
const parser = createStreamingParser(schema)
const store = createStore()
const stateBridge = createReactiveStoreBridge(store)
const result = shallowRef<ParseResult | null>(null)
const error = ref('')
const parseDiagnostics = ref<OpenUIParseDiagnostic[]>([])

const functions: NonNullable<EvaluationContext['functions']> = {}
for (const [name, definition] of Object.entries(library.functions)) {
  functions[name] = { ...schema.functions?.[name], params: schema.functions![name]!.params, fn: definition.fn }
}

/** Reactive context used inside computed/render scopes for per-key dependency tracking. */
const reactiveEvaluationContext: EvaluationContext = {
  getState: name => stateBridge.get(name),
  resolveRef: () => null,
  functions,
  actions: schema.actions,
}

/** Non-reactive context used inside event handlers and action execution. */
const imperativeEvaluationContext: EvaluationContext = {
  getState: name => store.get(name),
  resolveRef: () => null,
  functions,
  actions: schema.actions,
}

function evaluateNode(node: ASTNode, extraScope?: Record<string, unknown>) {
  return evaluate(node, { ...imperativeEvaluationContext, extraScope })
}

function evaluateProps(typeName: string, rawProps: Record<string, unknown>) {
  return evaluateElementOwnProps(typeName, rawProps, reactiveEvaluationContext, library)
}

function notice(message: string) {
  error.value = message
}

const formFields = new Map<string, Set<() => { label: string, value: unknown }>>()
function registerField(form: string, read: () => { label: string, value: unknown }) {
  const fields = formFields.get(form) ?? new Set()
  fields.add(read)
  formFields.set(form, fields)
  return () => {
    fields.delete(read)
    if (!fields.size)
      formFields.delete(form)
  }
}

function trigger(plan: unknown, label = '', form = '') {
  if (props.streaming)
    return
  try {
    const formState = form
      ? Object.fromEntries([...(formFields.get(form) ?? [])].map((read) => {
          const field = read()
          return [field.label, field.value]
        }))
      : undefined
    const params = formState ? { formState } : undefined
    if (!plan) {
      emit('action', { type: 'continue_conversation', context: label, params })
      return
    }
    if (typeof plan !== 'object')
      return
    if ('steps' in plan && Array.isArray(plan.steps)) {
      for (const step of (plan as ActionPlan).steps) {
        switch (step.type) {
          case ACTION_STEPS.Set:
            if (step.valueAST)
              stateBridge.set(step.target, evaluateNode(step.valueAST))
            break
          case ACTION_STEPS.Reset:
            for (const target of step.targets)
              stateBridge.set(target, result.value?.stateDeclarations[target] ?? null, { pristine: true })
            break
          case ACTION_STEPS.ToAssistant:
            emit('action', {
              type: 'continue_conversation',
              context: step.message,
              params: { ...params, ...(step.context === undefined ? {} : { context: step.context }) },
            })
            break
          case ACTION_STEPS.OpenUrl:
            if (/^https?:\/\//i.test(step.url))
              emit('action', { type: 'open_url', params: { url: step.url } })
            break
          case ACTION_STEPS.Run:
            emit('action', { type: 'run', params: { statementId: step.statementId, refType: step.refType } })
            break
          case 'custom_action':
            emit('action', {
              type: step.name === 'CopyToClipboard' ? 'copy_to_clipboard' : step.name,
              params: step.params,
            })
            break
        }
      }
    }
    else if ('type' in plan && typeof plan.type === 'string') {
      const action = plan as OpenUIAction
      if (action.type !== 'open_url' || /^https?:\/\//i.test(String(action.params?.url)))
        emit('action', action)
    }
  }
  catch {
    notice(props.labels.actionError ?? 'This action could not be completed.')
  }
}

function renderNode(node: unknown, path = 'root'): VNodeChild {
  if (node == null || typeof node === 'boolean')
    return null
  if (Array.isArray(node))
    return node.map((child, i) => renderNode(child, `${path}.${i}`))
  if (typeof node === 'string' || typeof node === 'number')
    return String(node)
  if (!isElementNode(node))
    return null
  const element = node as ElementNode
  const definition = library.components[element.typeName]
  if (!definition)
    return null
  const key = element.statementId ? `${path}:${element.statementId}` : `${path}:${element.typeName}`
  return h(definition.component, {
    key,
    typeName: element.typeName,
    props: element.props,
    nodePath: path,
    statementId: element.statementId ?? path,
    'data-openui-node': element.statementId ?? path,
  })
}

function writeTrackedState(name: string, value: unknown, options?: { pristine?: boolean }) {
  stateBridge.set(name, value, options)
  const snapshot: Record<string, unknown> = {}
  const declared = result.value?.stateDeclarations ?? {}
  for (const key of Object.keys(declared)) {
    snapshot[key] = store.get(key)
  }
  snapshot[name] = store.get(name)
  emit('state-change', snapshot)
}

function handleAskFix() {
  const details = parseDiagnostics.value.length > 0
    ? parseDiagnostics.value.map(d => `[${d.code}] ${d.message}`).join('\n')
    : (error.value || 'OpenUI render failure')
  emit('ask-fix', {
    error: details,
    content: props.content,
    diagnostics: [...parseDiagnostics.value],
  })
}

provide(OPENUI_CONTEXT, {
  store,
  readState: name => stateBridge.get(name),
  writeState: writeTrackedState,
  evaluateProps,
  renderNode,
  streaming: toRef(props, 'streaming'),
  labels: toRef(props, 'labels'),
  allowRemoteImages: effectiveAllowRemoteImages,
  allowSessionRemoteImages: () => {
    sessionRemoteImagesAllowed.value = true
  },
  resolveImage: query => props.resolveImage?.(query) ?? Promise.resolve(null),
  trigger,
  registerField,
  evaluate: evaluateNode,
  notice,
})

watch(() => [props.content, props.streaming] as const, ([content, streaming]) => {
  error.value = ''
  parseDiagnostics.value = []
  try {
    const parsed = parser.set(content, !streaming)
    stateBridge.initialize(parsed.stateDeclarations, props.initialState ?? {})
    result.value = parsed
    if (!streaming && (parsed.meta.errors.length || parsed.meta.incomplete || parsed.meta.unresolved.length)) {
      const diags: OpenUIParseDiagnostic[] = []
      for (const errItem of parsed.meta.errors) {
        const message = typeof errItem === 'string'
          ? errItem
          : (errItem && typeof errItem === 'object' && 'message' in errItem ? String(errItem.message) : String(errItem))
        const line = errItem && typeof errItem === 'object' && 'line' in errItem && typeof errItem.line === 'number'
          ? errItem.line
          : undefined
        diags.push({ code: 'parse_error', message, ...(line !== undefined ? { line } : {}) })
      }
      if (parsed.meta.unresolved.length > 0) {
        diags.push({
          code: 'unresolved_symbol',
          message: `Unresolved references: ${parsed.meta.unresolved.join(', ')}`,
        })
      }
      if (parsed.meta.incomplete) {
        diags.push({
          code: 'truncated_stream',
          message: 'OpenUI program appears truncated before completion.',
        })
      }
      parseDiagnostics.value = diags
      notice(props.labels.parseError ?? 'Some parts of this answer could not be rendered.')
    }
  }
  catch (caught) {
    result.value = null
    if (!streaming) {
      const msg = caught instanceof Error ? caught.message : String(caught)
      parseDiagnostics.value = [{ code: 'parse_exception', message: msg }]
      notice(props.labels.parseError ?? 'This answer could not be rendered.')
    }
  }
}, { immediate: true })

const root = computed(() => resolveRootElement(result.value, reactiveEvaluationContext, library))

const Tree = defineComponent({
  name: 'OpenUITree',
  setup: () => () => renderNode(root.value),
})

onErrorCaptured((caught) => {
  const msg = caught instanceof Error ? caught.message : String(caught)
  parseDiagnostics.value = [...parseDiagnostics.value, { code: 'render_error', message: msg }]
  notice(props.labels.renderError ?? 'Some parts of this answer could not be rendered.')
  return false
})

onBeforeUnmount(() => {
  stateBridge.dispose()
})
</script>

<template>
  <div class="tx-ai-openui" :aria-busy="streaming">
    <Tree />
    <div v-if="error" class="tx-ai-openui__notice-bar">
      <p class="tx-ai-openui__notice" role="status" aria-live="polite">
        {{ error }}
      </p>
      <ul v-if="parseDiagnostics.length > 0 && !streaming" class="tx-ai-openui__diagnostics" data-testid="openui-diagnostics">
        <li v-for="(diag, idx) in parseDiagnostics.slice(0, 4)" :key="idx">
          <code>[{{ diag.code }}]</code> {{ diag.message }}
        </li>
      </ul>
      <button
        v-if="!streaming && content.trim().length > 0"
        type="button"
        class="tx-ai-openui__image-btn"
        data-testid="openui-ask-fix"
        @click="handleAskFix"
      >
        {{ labels.askFix ?? 'Ask AI to fix' }}
      </button>
    </div>
  </div>
</template>
