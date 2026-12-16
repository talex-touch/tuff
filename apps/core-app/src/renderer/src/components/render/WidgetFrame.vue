<script lang="ts" name="WidgetFrame" setup>
import type { TuffItem } from '@talex-touch/utils'
import type { PreviewCardPayload } from '@talex-touch/utils/core-box'
import {
  computed,
  createApp,
  h,
  onBeforeUnmount,
  onErrorCaptured,
  onMounted,
  reactive,
  ref,
  watch,
  type Component,
  type VNode
} from 'vue'
import { useI18n } from 'vue-i18n'
import { getCustomRenderer, getCustomRendererVersion } from '~/modules/box/custom-render'
import { useWidgetHostKeyEvent } from '~/modules/plugin/widget-host-key-bridge'
import {
  guardWidgetDomNavigation,
  runWidgetHostAction
} from '~/modules/plugin/widget-sandbox-policy'
import { describePluginIssue } from '~/modules/plugin/plugin-issue-display'
import { getWidgetFailure, getWidgetRuntimeSnippet } from '~/modules/plugin/widget-diagnostics'
import { ensureWidgetRegistryLoaded } from '~/modules/plugin/widget-registry-loader'
import { devLog } from '~/utils/dev-log'
import { createRendererLogger } from '~/utils/renderer-log'

const props = withDefaults(
  defineProps<{
    rendererId: string
    preview?: boolean
    item?: TuffItem
    payload?: PreviewCardPayload | Record<string, unknown>
    renderMode?: 'light' | 'shadow'
    hostAction?: (payload: { actionId: string; payload?: Record<string, unknown> }) => void
  }>(),
  {
    preview: false,
    renderMode: 'light'
  }
)

const emits = defineEmits<{
  (e: 'copy-primary'): void
  (e: 'host-action', payload: { actionId: string; payload?: Record<string, unknown> }): void
  (e: 'render-error', error: Error): void
}>()

const { t, locale } = useI18n()
const renderError = ref<Error | null>(null)
const widgetFrameLog = createRendererLogger('WidgetFrame')
const rendererState = ref<'loading' | 'ready' | 'missing'>('loading')
let missingRendererTimer: ReturnType<typeof setTimeout> | null = null
const shadowHost = ref<HTMLDivElement | null>(null)
const shadowRoot = ref<ShadowRoot | null>(null)
const shadowStyle = ref<HTMLStyleElement | null>(null)
const shadowContainer = ref<HTMLDivElement | null>(null)
const shadowApp = ref<ReturnType<typeof createApp> | null>(null)
const shadowProps = reactive({
  item: props.item,
  payload: props.payload,
  preview: props.preview,
  widgetId: props.rendererId,
  hostKeyEvent: null as unknown,
  onCopyPrimary: handleCopyPrimary,
  onHostAction: handleHostAction
})

const isDev = import.meta.env?.DEV ?? false

function handleCopyPrimary(): void {
  runWidgetHostAction(props.rendererId, 'clipboard.hostAction', () => emits('copy-primary'))
}

function handleHostAction(payload: { actionId: string; payload?: Record<string, unknown> }): void {
  runWidgetHostAction(props.rendererId, 'hostAction.invoke', () => emits('host-action', payload))
}

function resolveRendererName(value: unknown): string {
  if (!value || typeof value !== 'object') return 'anonymous'
  const named = value as { name?: string; __name?: string }
  return named.name || named.__name || 'anonymous'
}

const renderer = computed(() => {
  if (!props.rendererId) return null
  return getCustomRenderer(props.rendererId) ?? null
})

const rendererKey = computed(() => {
  if (!props.rendererId) return 'custom:empty'
  return `${props.rendererId}:${getCustomRendererVersion(props.rendererId)}`
})

const widgetItemId = computed(() => (typeof props.item?.id === 'string' ? props.item.id : null))
const hostKeyEvent = useWidgetHostKeyEvent(widgetItemId)

const useShadowHost = computed(() => props.renderMode === 'shadow')
const canRenderShadow = computed(() => useShadowHost.value && Boolean(renderer.value))
const renderModeLabel = computed(() => (useShadowHost.value ? 'shadow' : 'light'))
const widgetFailure = computed(() => getWidgetFailure(props.rendererId))
const emptyStateText = computed(() => {
  const failure = widgetFailure.value
  if (failure) {
    return describePluginIssue(
      { type: 'error', code: failure.code, message: failure.message },
      t,
      locale.value
    ).title
  }
  if (rendererState.value === 'loading') return t('widgetFrame.loading')
  if (!props.rendererId) return t('widgetFrame.rendererMissing')
  return t('widgetFrame.rendererUnregistered')
})
const emptyStateMessage = computed(() => {
  if (widgetFailure.value) return widgetFailure.value.message
  if (!props.rendererId) return t('widgetFrame.missingRendererId')
  if (rendererState.value === 'loading') return ''
  return props.rendererId
})

function clearMissingRendererTimer(): void {
  if (!missingRendererTimer) return
  clearTimeout(missingRendererTimer)
  missingRendererTimer = null
}

function scheduleMissingRendererState(): void {
  clearMissingRendererTimer()
  rendererState.value = 'loading'

  if (!props.rendererId || renderer.value) {
    rendererState.value = renderer.value ? 'ready' : 'missing'
    return
  }

  void ensureWidgetRegistryLoaded().catch(() => {})

  missingRendererTimer = setTimeout(() => {
    if (!renderer.value) {
      rendererState.value = 'missing'
    }
    missingRendererTimer = null
  }, 250)
}

function logLightLifecycle(phase: string): void {
  if (!isDev || useShadowHost.value || !props.rendererId) return
  devLog(
    `[WidgetFrame] light component ${phase}: ${props.rendererId} (${resolveRendererName(renderer.value)})`
  )
}

function handleVnodeMounted(_vnode: VNode): void {
  logLightLifecycle('mounted')
}

function handleVnodeUpdated(_vnode: VNode): void {
  logLightLifecycle('updated')
}

function handleVnodeUnmounted(_vnode: VNode): void {
  logLightLifecycle('unmounted')
}

function parseEvalLine(error: Error): { line: number; column: number } | null {
  const stack = typeof error.stack === 'string' ? error.stack : ''
  if (!stack) return null
  const match = /<anonymous>:(\d+):(\d+)/.exec(stack)
  if (!match) return null
  const line = Number.parseInt(match[1], 10)
  const column = Number.parseInt(match[2], 10)
  if (!Number.isFinite(line) || !Number.isFinite(column)) return null
  return { line, column }
}

watch(
  () => props.rendererId,
  () => {
    renderError.value = null
    scheduleMissingRendererState()
  }
)

watch(
  () => [props.rendererId, renderer.value],
  ([rendererId, resolved]) => {
    if (resolved) {
      rendererState.value = 'ready'
    } else {
      scheduleMissingRendererState()
    }

    if (!isDev || !rendererId) return
    if (resolved) {
      const componentName = resolveRendererName(resolved)
      devLog(
        `[WidgetFrame] renderer ready: ${rendererId} (${componentName}) mode=${renderModeLabel.value}`
      )
      devLog('[WidgetFrame] props snapshot:', {
        rendererId,
        preview: props.preview,
        item: props.item,
        payload: props.payload
      })
    } else {
      widgetFrameLog.warn('Renderer missing', { rendererId })
    }
  },
  { immediate: true }
)

watch(
  () => props.payload,
  (value) => {
    if (!isDev || !props.rendererId) return
    devLog('[WidgetFrame] payload update:', { rendererId: props.rendererId, payload: value })
  }
)

watch(
  () => props.item,
  (value) => {
    if (!isDev || !props.rendererId) return
    devLog('[WidgetFrame] item update:', { rendererId: props.rendererId, item: value })
  }
)

onErrorCaptured((error) => {
  const resolved = error instanceof Error ? error : new Error(String(error))
  renderError.value = resolved
  unmountShadowApp()
  if (isDev) {
    const evalPosition = parseEvalLine(resolved)
    if (evalPosition && props.rendererId) {
      const snippet = getWidgetRuntimeSnippet(props.rendererId, evalPosition.line, 2)
      if (snippet.length > 0) {
        widgetFrameLog.error('Eval snippet', {
          rendererId: props.rendererId,
          line: evalPosition.line,
          column: evalPosition.column,
          snippet: snippet.map(({ line, text }) => `${line}: ${text}`)
        })
      }
    }
    widgetFrameLog.error('Render error', resolved)
  }
  emits('render-error', resolved)
  return false
})

watch(
  () => props.item,
  (value) => {
    shadowProps.item = value
  }
)

watch(
  () => props.payload,
  (value) => {
    shadowProps.payload = value
  }
)

watch(
  () => props.preview,
  (value) => {
    shadowProps.preview = value
  }
)

watch(
  () => props.rendererId,
  (value) => {
    shadowProps.widgetId = value
  }
)

watch(
  hostKeyEvent,
  (value) => {
    shadowProps.hostKeyEvent = value
  },
  { immediate: true }
)

function handleWidgetNavigationEvent(event: Event): void {
  if (!props.rendererId) return
  guardWidgetDomNavigation(props.rendererId, event)
}

function ensureShadowRoot(): ShadowRoot | null {
  const host = shadowHost.value
  if (!host) return null
  if (shadowRoot.value && shadowRoot.value.host !== host) {
    unmountShadowApp()
  }
  if (!shadowRoot.value) {
    shadowRoot.value = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    shadowRoot.value.addEventListener('click', handleWidgetNavigationEvent, true)
    shadowRoot.value.addEventListener('submit', handleWidgetNavigationEvent, true)
    if (isDev) {
      devLog('[WidgetFrame] shadow root created', { rendererId: props.rendererId })
    }
  }
  if (!shadowContainer.value) {
    shadowContainer.value = document.createElement('div')
    shadowContainer.value.className = 'WidgetFrame-ShadowContainer'
    shadowContainer.value.dataset.widgetScope = props.rendererId
    shadowRoot.value.appendChild(shadowContainer.value)
    if (isDev) {
      devLog('[WidgetFrame] shadow container created', { rendererId: props.rendererId })
    }
  } else {
    shadowContainer.value.dataset.widgetScope = props.rendererId
  }
  return shadowRoot.value
}

function findWidgetStyleElement(widgetId: string): HTMLStyleElement | null {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return document.querySelector<HTMLStyleElement>(
      `style[data-widget-id="${CSS.escape(widgetId)}"]`
    )
  }
  const styles = document.querySelectorAll<HTMLStyleElement>('style[data-widget-id]')
  for (const style of styles) {
    if (style.dataset.widgetId === widgetId) return style
  }
  return null
}

function syncShadowStyles(): void {
  if (!shadowRoot.value || !props.rendererId) return
  const sourceStyle = findWidgetStyleElement(props.rendererId)
  const cssText = sourceStyle?.textContent ?? ''
  if (!shadowStyle.value) {
    shadowStyle.value = document.createElement('style')
    shadowRoot.value.prepend(shadowStyle.value)
  }
  shadowStyle.value.textContent = cssText
}

function unmountShadowApp(): void {
  if (shadowApp.value) {
    shadowApp.value.unmount()
    shadowApp.value = null
  }
  if (shadowRoot.value) {
    shadowRoot.value.removeEventListener('click', handleWidgetNavigationEvent, true)
    shadowRoot.value.removeEventListener('submit', handleWidgetNavigationEvent, true)
    shadowRoot.value.innerHTML = ''
  }
  shadowRoot.value = null
  shadowStyle.value = null
  shadowContainer.value = null
}

function mountShadowApp(): void {
  if (!renderer.value || renderError.value) return
  const root = ensureShadowRoot()
  if (!root || !shadowContainer.value) return
  syncShadowStyles()
  if (shadowApp.value) {
    shadowApp.value.unmount()
    shadowApp.value = null
  }
  if (isDev) {
    devLog('[WidgetFrame] shadow app creating', {
      rendererId: props.rendererId,
      component: resolveRendererName(renderer.value),
      mode: props.renderMode
    })
  }
  const app = createApp({
    render: () =>
      h(renderer.value as Component, {
        item: shadowProps.item,
        payload: shadowProps.payload,
        preview: shadowProps.preview,
        'widget-id': shadowProps.widgetId,
        'host-key-event': shadowProps.hostKeyEvent,
        onCopyPrimary: shadowProps.onCopyPrimary,
        onHostAction: shadowProps.onHostAction
      })
  })
  app.config.errorHandler = (error) => {
    const resolved = error instanceof Error ? error : new Error(String(error))
    renderError.value = resolved
    unmountShadowApp()
    emits('render-error', resolved)
    if (isDev) {
      widgetFrameLog.error('Shadow render error', resolved)
    }
  }
  shadowApp.value = app
  try {
    app.mount(shadowContainer.value)
  } catch (error) {
    const resolved = error instanceof Error ? error : new Error(String(error))
    renderError.value = resolved
    unmountShadowApp()
    emits('render-error', resolved)
    return
  }
  if (renderError.value) {
    unmountShadowApp()
    return
  }
  if (isDev) {
    devLog('[WidgetFrame] shadow app mounted', {
      rendererId: props.rendererId,
      mode: props.renderMode
    })
  }
}

function syncShadowApp(): void {
  if (!canRenderShadow.value || renderError.value) {
    unmountShadowApp()
    return
  }
  mountShadowApp()
}

/**
 * Both halves are needed, and neither is redundant. Measured against this repo's Vue:
 *
 * | when                                     | is `shadowHost` populated? |
 * |------------------------------------------|----------------------------|
 * | `immediate` callback, `flush: 'pre'`      | no                         |
 * | `immediate` callback, `flush: 'post'`     | no                         |
 * | `onMounted`, node rendered at mount       | yes                        |
 * | pre-flush watcher, enabled flips later    | no                         |
 * | post-flush watcher, enabled flips later   | yes                        |
 *
 * The watcher was `{ immediate: true }` with the default pre flush, so the only run that ever
 * happened read the ref before the `v-else-if` div existed: ensureShadowRoot returned null,
 * mountShadowApp bailed, and nothing re-triggered it — shadow mode could never mount (#833).
 *
 * `immediate` cannot be salvaged by switching flush: Vue calls that first invocation directly
 * rather than through the scheduler, so it stays pre-mount either way.
 */
onMounted(syncShadowApp)

watch(() => [canRenderShadow.value, rendererKey.value, Boolean(renderError.value)], syncShadowApp, {
  flush: 'post'
})

onBeforeUnmount(() => {
  clearMissingRendererTimer()
  unmountShadowApp()
})
</script>

<template>
  <div
    class="WidgetFrame"
    :class="{ 'is-preview': preview, 'is-empty': !renderer, 'has-error': !!renderError }"
    :data-widget-scope="rendererId"
    @click.capture="handleWidgetNavigationEvent"
    @submit.capture="handleWidgetNavigationEvent"
  >
    <div v-if="renderError" class="WidgetFrame-Error text-xs text-[var(--tx-color-danger)]">
      <div class="WidgetFrame-ErrorTitle">
        {{ t('widgetFrame.renderFailed') }}
      </div>
      <div class="WidgetFrame-ErrorMessage">{{ renderError.message }}</div>
    </div>
    <div v-else-if="canRenderShadow" ref="shadowHost" class="WidgetFrame-ShadowHost" />
    <component
      :is="renderer"
      v-else-if="renderer"
      :key="rendererKey"
      :item="item"
      :payload="payload"
      :preview="preview"
      :widget-id="rendererId"
      :host-key-event="hostKeyEvent ?? undefined"
      :on-vnode-mounted="handleVnodeMounted"
      :on-vnode-updated="handleVnodeUpdated"
      :on-vnode-unmounted="handleVnodeUnmounted"
      @copy-primary="handleCopyPrimary"
      @host-action="handleHostAction"
    />
    <div
      v-else
      class="WidgetFrame-Empty text-xs text-[var(--tx-text-color-secondary)]"
      :class="{ 'is-failed': !!widgetFailure }"
      :data-state="rendererState"
    >
      <div class="WidgetFrame-EmptyTitle">{{ emptyStateText }}</div>
      <div v-if="emptyStateMessage" class="WidgetFrame-EmptyMessage">
        {{ emptyStateMessage }}
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.WidgetFrame {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: stretch;
  justify-content: stretch;

  :deep(> *) {
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
  }
}

.WidgetFrame-Empty {
  width: 100%;
  height: 100%;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px;
  background: var(--tx-bg-color-page);
}

.WidgetFrame-Empty.is-failed {
  background: var(--tx-color-danger-light-9);
  color: var(--tx-color-danger);
}

.WidgetFrame-EmptyTitle {
  font-weight: 600;
}

.WidgetFrame-EmptyMessage {
  max-width: 100%;
  color: var(--tx-text-color-secondary);
  text-align: center;
  word-break: break-word;
}

.WidgetFrame-ShadowHost {
  width: 100%;
  height: 100%;
}

.WidgetFrame-ShadowContainer {
  width: 100%;
  height: 100%;
}

.WidgetFrame-Error {
  width: 100%;
  height: 100%;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px;
  text-align: center;
  background: var(--tx-color-danger-light-9);
}

.WidgetFrame-ErrorTitle {
  font-weight: 600;
}

.WidgetFrame-ErrorMessage {
  max-width: 100%;
  word-break: break-word;
  color: var(--tx-text-color-secondary);
}
</style>
