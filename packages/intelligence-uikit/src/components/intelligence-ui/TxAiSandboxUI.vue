<script setup lang="ts">
/* eslint-disable vue/custom-event-name-casing -- kebab-case emits match Vue template conventions (`@ask-fix`, `@open-link`) */
import type {
  PartialSandboxUiState,
  SandboxUiBridgeHandlers,
  SandboxUiMode,
  SandboxUiRuntimeFactory,
  SandboxUiRuntimeHandle,
  SandboxUiRuntimeStatus,
  SandboxUiSpec,
  SandboxUiThemeSnapshot,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import type { EffectScope } from 'vue'
import type { SandboxUiExportArtifact, SandboxUiExportFormat } from './export-serializers'
import type { TxAiSandboxUiProps } from './types'
import {
  SANDBOX_UI_DEFAULT_HEIGHT,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MIN_HEIGHT,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import {
  computed,
  effectScope,
  getCurrentInstance,
  inject,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue'
import {
  buildExportArtifactPayload,
  buildHardenedStandaloneHtml,
  captureLiveHostThemeSnapshot,
} from './export-serializers'
import { DEFAULT_SANDBOX_UI_LABELS, SANDBOX_UI_EXTERNAL_EXPAND_KEY } from './types'

defineOptions({ name: 'TxAiSandboxUI' })

const props = withDefaults(defineProps<TxAiSandboxUiProps>(), {
  spec: null,
  streaming: null,
  runtime: null,
  handlers: undefined,
  mode: 'inline',
  title: undefined,
  loading: false,
  suspended: false,
  labels: () => ({}),
})

const emit = defineEmits<{
  'expand': [payload: { spec: SandboxUiSpec; title: string }]
  'dock-canvas': [payload: { spec: SandboxUiSpec; title: string }]
  'detach': [payload: { spec: SandboxUiSpec; title: string }]
  'pin-corebox': [payload: { spec: SandboxUiSpec; title: string }]
  'export-artifact': [artifact: SandboxUiExportArtifact]
  'wake': []
  'ask-fix': [payload: { error: string; spec: SandboxUiSpec }]
  'open-link': [url: string]
  'send-prompt': [text: string]
  'copy': [text: string]
  'image-click': [payload: { src: string; alt?: string }]
}>()

const ZOOM_STEPS = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2] as const
const PLACEHOLDER_ROTATE_MS = 5000
const COPIED_FEEDBACK_MS = 1800

type SourceTabId = 'html' | 'css' | 'js' | 'standalone'

const instance = getCurrentInstance()
const injectedExternalExpand = inject(SANDBOX_UI_EXTERNAL_EXPAND_KEY, null)

const frameRef = ref<HTMLIFrameElement | null>(null)
const viewMode = ref<'rendered' | 'source'>('rendered')
const activeSourceTab = ref<SourceTabId>('html')
const zoomIndex = ref<number>(ZOOM_STEPS.indexOf(1))
const expanded = ref(false)
const exportCopied = ref(false)
const codeCopied = ref(false)
const hasSeenPreview = ref(false)

let exportCopyTimer: ReturnType<typeof setTimeout> | undefined
let codeCopyTimer: ReturnType<typeof setTimeout> | undefined
let placeholderTimer: ReturnType<typeof setInterval> | undefined
let runtimeScope: EffectScope | null = null

const resolvedLabels = computed(() => ({
  ...DEFAULT_SANDBOX_UI_LABELS,
  ...props.labels,
}))

const resolvedSpec = computed<SandboxUiSpec | null>(() => props.spec ?? null)
const resolvedStreaming = computed<PartialSandboxUiState | null>(() => props.streaming ?? null)
const resolvedMode = computed<SandboxUiMode>(() => props.mode ?? 'inline')

const displayTitle = computed(() => {
  const explicit = props.title?.trim()
  if (explicit) return explicit
  const specTitle = resolvedSpec.value?.title?.trim()
  if (specTitle) return specTitle
  const streamingTitle = resolvedStreaming.value?.title?.trim()
  if (streamingTitle) return streamingTitle
  return resolvedLabels.value.untitled
})

function hasBoundListener(propKey: string): boolean {
  const vnodeProps = instance?.vnode.props
  return Boolean(vnodeProps && (typeof vnodeProps[propKey] === 'function' || Array.isArray(vnodeProps[propKey])))
}

const canDockCanvas = computed(() => resolvedMode.value === 'inline' && Boolean(resolvedSpec.value) && hasBoundListener('onDockCanvas'))
const canDetach = computed(() => Boolean(resolvedSpec.value) && hasBoundListener('onDetach'))
const canPinCorebox = computed(() => Boolean(resolvedSpec.value) && hasBoundListener('onPinCorebox'))
const canExportBinary = computed(() => Boolean(resolvedSpec.value) && hasBoundListener('onExportArtifact'))

function handleDockCanvas(): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  emit('dock-canvas', { spec: targetSpec, title: displayTitle.value })
}

function handleDetach(): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  emit('detach', { spec: targetSpec, title: displayTitle.value })
}

function handlePinCorebox(): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  emit('pin-corebox', { spec: targetSpec, title: displayTitle.value })
}

function handleExportFormat(format: SandboxUiExportFormat): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  const artifact = buildExportArtifactPayload({
    format,
    spec: targetSpec,
    theme: readHostThemeSnapshot(),
    title: displayTitle.value,
  })
  emit('export-artifact', artifact)
}

function shouldOpenBuiltinFullscreen(): boolean {
  if (injectedExternalExpand !== null) {
    return !injectedExternalExpand.value
  }
  return !hasBoundListener('onExpand')
}

function handleExpand(): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  emit('expand', { spec: targetSpec, title: displayTitle.value })
  if (resolvedMode.value === 'inline' && shouldOpenBuiltinFullscreen()) {
    expanded.value = true
  }
}

function closeExpanded(): void {
  expanded.value = false
}

const mergedHandlers: SandboxUiBridgeHandlers = {
  onSendPrompt: (text) => {
    emit('send-prompt', text)
    if (props.handlers?.onSendPrompt) {
      return props.handlers.onSendPrompt(text)
    }
    return Promise.reject(new Error('Host prompt handler is unavailable.'))
  },
  onOpenLink: (url) => {
    emit('open-link', url)
    return props.handlers?.onOpenLink?.(url)
  },
  onCopy: (text) => {
    emit('copy', text)
    return props.handlers?.onCopy?.(text)
  },
  onImageClick: (payload) => {
    emit('image-click', payload)
    props.handlers?.onImageClick?.(payload)
  },
  onFullscreen: (requested) => {
    if (props.handlers?.onFullscreen) {
      props.handlers.onFullscreen(requested)
      return
    }
    if (requested) {
      handleExpand()
    }
    else {
      expanded.value = false
    }
  },
}

const expandedChildHandlers = computed<SandboxUiBridgeHandlers>(() => ({
  ...props.handlers,
  onFullscreen: (requested) => {
    if (!requested) {
      closeExpanded()
      return
    }
    props.handlers?.onFullscreen?.(requested)
  },
}))

const runtimeHandle = shallowRef<SandboxUiRuntimeHandle | null>(null)

function mountRuntime(factory: SandboxUiRuntimeFactory | null | undefined): void {
  if (runtimeScope) {
    runtimeScope.stop()
    runtimeScope = null
  }
  if (!factory) {
    runtimeHandle.value = null
    return
  }
  const mountOptions = {
    frame: frameRef,
    spec: resolvedSpec,
    streaming: resolvedStreaming,
    mode: resolvedMode,
    handlers: mergedHandlers,
  }
  // Always mount inside a dedicated replaceable EffectScope (including the initial instance)
  // so swapping or clearing the `runtime` prop cleanly disposes listeners, observers, and watchers.
  const scope = effectScope()
  runtimeScope = scope
  runtimeHandle.value = scope.run(() => factory(mountOptions)) ?? null
}

mountRuntime(props.runtime)

watch(() => props.runtime, (nextFactory, prevFactory) => {
  if (nextFactory === prevFactory) return
  hasSeenPreview.value = false
  mountRuntime(nextFactory)
})

const hasRuntime = computed(() => runtimeHandle.value !== null)
const srcdoc = computed(() => runtimeHandle.value?.srcdoc.value ?? '')

const effectiveStatus = computed<SandboxUiRuntimeStatus>(() => {
  if (runtimeHandle.value) {
    const status = runtimeHandle.value.status.value
    if (props.loading && status === 'placeholder') return 'loading'
    return status
  }
  if (props.streaming?.generating) {
    return props.streaming.hasPreview ? 'streaming' : 'placeholder'
  }
  if (props.loading) return 'loading'
  if (resolvedSpec.value) return 'ready'
  return 'placeholder'
})

watch([effectiveStatus, srcdoc], ([status, doc]) => {
  if ((status === 'streaming' || status === 'ready') && doc.length > 0) {
    hasSeenPreview.value = true
  }
  else if (status === 'failed' || status === 'timedOut' || status === 'blocked') {
    hasSeenPreview.value = false
  }
}, { immediate: true })

const isErrorStatus = computed(() =>
  effectiveStatus.value === 'failed'
  || effectiveStatus.value === 'timedOut'
  || effectiveStatus.value === 'blocked',
)

const isPlaceholderPhase = computed(() => {
  if (isErrorStatus.value) return false
  if (effectiveStatus.value === 'placeholder') return true
  if (props.streaming?.generating && !props.streaming.hasPreview) return true
  return false
})

const isSuspended = computed(() => Boolean(props.suspended) && !isErrorStatus.value && !isPlaceholderPhase.value)

function handleWake(): void {
  emit('wake')
  if (runtimeHandle.value) {
    runtimeHandle.value.reload()
  }
}

const isStreamingPreviewPhase = computed(() => {
  if (isErrorStatus.value || !hasRuntime.value) return false
  if (effectiveStatus.value === 'streaming') return true
  return Boolean(props.streaming?.generating && props.streaming.hasPreview && srcdoc.value.length > 0)
})

const isLoadingOverlay = computed(() => {
  if (isErrorStatus.value || isPlaceholderPhase.value || !hasRuntime.value) return false
  return effectiveStatus.value === 'loading' && !hasSeenPreview.value
})

const isNoRuntimeFallback = computed(() => {
  if (hasRuntime.value || isPlaceholderPhase.value) return false
  return Boolean(resolvedSpec.value || props.streaming?.hasPreview)
})

const showIframe = computed(() => {
  if (isSuspended.value || !hasRuntime.value || isErrorStatus.value || isPlaceholderPhase.value) return false
  if (!srcdoc.value) return false
  return (
    effectiveStatus.value === 'streaming'
    || effectiveStatus.value === 'ready'
    || effectiveStatus.value === 'loading'
  )
})

const maxAllowedHeight = computed(() =>
  resolvedMode.value === 'canvas' ? SANDBOX_UI_MAX_EXPANDED_HEIGHT : SANDBOX_UI_MAX_INLINE_HEIGHT,
)

function clampHeight(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return SANDBOX_UI_DEFAULT_HEIGHT
  }
  return Math.min(maxAllowedHeight.value, Math.max(SANDBOX_UI_MIN_HEIGHT, Math.round(raw)))
}

const reservedHeight = computed(() =>
  clampHeight(resolvedSpec.value?.initialHeight ?? resolvedStreaming.value?.initialHeight ?? SANDBOX_UI_DEFAULT_HEIGHT),
)

const frameHeight = computed(() => {
  const reported = runtimeHandle.value?.height.value
  if (typeof reported === 'number' && Number.isFinite(reported) && reported > 0) {
    return clampHeight(reported)
  }
  return reservedHeight.value
})

// Phase 1 placeholder message rotation: 5s interval, jumping immediately to newly appended items.
const placeholderMessages = computed<string[]>(() => {
  const source = resolvedStreaming.value?.placeholderMessages?.length
    ? resolvedStreaming.value.placeholderMessages
    : (resolvedSpec.value?.placeholderMessages ?? [])
  return source.map(msg => msg.trim()).filter(Boolean)
})

const placeholderIndex = ref(0)

function stopPlaceholderTimer(): void {
  if (placeholderTimer !== undefined) {
    clearInterval(placeholderTimer)
    placeholderTimer = undefined
  }
}

function restartPlaceholderTimer(): void {
  stopPlaceholderTimer()
  if (!isPlaceholderPhase.value || placeholderMessages.value.length <= 1) return
  placeholderTimer = setInterval(() => {
    const count = placeholderMessages.value.length
    if (count <= 1) return
    placeholderIndex.value = (placeholderIndex.value + 1) % count
  }, PLACEHOLDER_ROTATE_MS)
}

watch(
  () => [isPlaceholderPhase.value, placeholderMessages.value.length] as const,
  ([active, count], prev) => {
    const prevCount = prev?.[1] ?? 0
    if (!active) {
      stopPlaceholderTimer()
      return
    }
    if (count === 0) {
      placeholderIndex.value = 0
      stopPlaceholderTimer()
      return
    }
    if (prev !== undefined && count > prevCount) {
      // Immediately jump to the newly appended status message.
      placeholderIndex.value = count - 1
    }
    else if (placeholderIndex.value >= count) {
      placeholderIndex.value = 0
    }
    restartPlaceholderTimer()
  },
  { immediate: true },
)

const currentPlaceholderMessage = computed(() => {
  const list = placeholderMessages.value
  if (list.length === 0) return resolvedLabels.value.buildingPlaceholder
  return list[placeholderIndex.value] ?? list[list.length - 1] ?? resolvedLabels.value.buildingPlaceholder
})

// Status chip metadata (semantic tone + visible text label — never color alone).
const statusChip = computed<{ label: string; tone: 'info' | 'neutral' | 'warning' | 'danger' }>(() => {
  if (isSuspended.value) {
    return { label: resolvedLabels.value.statusSuspended, tone: 'neutral' }
  }
  if (isNoRuntimeFallback.value) {
    return { label: resolvedLabels.value.statusBlocked, tone: 'warning' }
  }
  switch (effectiveStatus.value) {
    case 'placeholder':
      return { label: resolvedLabels.value.statusPlaceholder, tone: 'info' }
    case 'streaming':
      return { label: resolvedLabels.value.statusStreaming, tone: 'info' }
    case 'loading':
      return { label: resolvedLabels.value.statusLoading, tone: 'info' }
    case 'blocked':
      return { label: resolvedLabels.value.statusBlocked, tone: 'warning' }
    case 'timedOut':
      return { label: resolvedLabels.value.statusTimedOut, tone: 'danger' }
    case 'failed':
      return { label: resolvedLabels.value.statusError, tone: 'danger' }
    case 'ready':
    default:
      return { label: resolvedLabels.value.statusSandboxed, tone: 'neutral' }
  }
})

// Error / diagnostic summary
const errorTitle = computed(() => {
  if (effectiveStatus.value === 'blocked') return resolvedLabels.value.blockedTitle
  if (effectiveStatus.value === 'timedOut') return resolvedLabels.value.timedOutTitle
  return resolvedLabels.value.errorTitle
})

const runtimeErrors = computed(() => runtimeHandle.value?.errors.value ?? [])

const diagnosticMessage = computed(() => {
  const direct = runtimeHandle.value?.errorMessage.value?.trim()
  if (direct) return direct
  const first = runtimeErrors.value[0]?.message?.trim()
  if (first) return first
  if (effectiveStatus.value === 'timedOut') return resolvedLabels.value.timedOutMessage
  return ''
})

function formatRuntimeErrorPrefix(kind?: string): string {
  return kind ? ['[', kind, '] '].join('') : ''
}

function handleAskFix(): void {
  const targetSpec = resolvedSpec.value
  if (!targetSpec) return
  const details = [
    diagnosticMessage.value,
    ...runtimeErrors.value
      .slice(0, 4)
      .map((err) => {
        const loc = err.line !== undefined ? ` (line ${err.line}${err.column !== undefined ? `:${err.column}` : ''})` : ''
        return `${formatRuntimeErrorPrefix(err.kind)}${err.message}${loc}`
      }),
  ].filter(Boolean)
  const uniqueDetails = [...new Set(details)]
  emit('ask-fix', {
    error: uniqueDetails.join('\n') || errorTitle.value,
    spec: targetSpec,
  })
}

// Zoom controls — centered scale-to-fit transform so zoom-out never crops top-left.
const zoom = computed(() => ZOOM_STEPS[zoomIndex.value] ?? 1)
const zoomPercentText = computed(() => `${Math.round(zoom.value * 100)}%`)
const canZoomOut = computed(() => zoomIndex.value > 0)
const canZoomIn = computed(() => zoomIndex.value < ZOOM_STEPS.length - 1)

function zoomOut(): void {
  if (canZoomOut.value) zoomIndex.value -= 1
}

function zoomIn(): void {
  if (canZoomIn.value) zoomIndex.value += 1
}

function resetZoom(): void {
  zoomIndex.value = ZOOM_STEPS.indexOf(1)
}

const sizerStyle = computed(() => {
  const scale = zoom.value
  const scaledHeight = Math.ceil(frameHeight.value * scale)
  if (scale === 1) {
    return {
      width: '100%',
      height: `${frameHeight.value}px`,
    }
  }
  return {
    width: `${scale * 100}%`,
    height: `${scaledHeight}px`,
  }
})

const scaledLayerStyle = computed(() => {
  const scale = zoom.value
  if (scale === 1) {
    return {
      width: '100%',
      height: `${frameHeight.value}px`,
      transform: 'none',
    }
  }
  return {
    width: `${100 / scale}%`,
    height: `${frameHeight.value}px`,
    left: '50%',
    transform: `translateX(-50%) scale(${scale})`,
    transformOrigin: 'top center',
  }
})

// Reload / Reset
const canReload = computed(() => Boolean(runtimeHandle.value && resolvedSpec.value && !props.streaming?.generating))

function handleReload(): void {
  if (!runtimeHandle.value) return
  zoomIndex.value = ZOOM_STEPS.indexOf(1)
  viewMode.value = 'rendered'
  runtimeHandle.value.reload()
}

// Source view + Standalone HTML export (live host CSS tokens + SHA-256 CSP, zero unsafe-inline)
function readHostThemeSnapshot(): SandboxUiThemeSnapshot {
  return captureLiveHostThemeSnapshot()
}

const sourceHtml = computed(() => resolvedSpec.value?.html ?? resolvedStreaming.value?.html ?? '')
const sourceCss = computed(() => resolvedSpec.value?.css ?? resolvedStreaming.value?.css ?? '')
const sourceJs = computed(() => {
  const fn = (resolvedSpec.value?.jsFunctions ?? resolvedStreaming.value?.jsFunctions ?? '').trim()
  const exprs = (resolvedSpec.value?.jsExpressions ?? resolvedStreaming.value?.jsExpressions ?? [])
    .map(item => item.trim())
    .filter(Boolean)
  const sections: string[] = []
  if (fn) sections.push(fn)
  if (exprs.length > 0) sections.push(exprs.join('\n'))
  return sections.join('\n\n')
})

const standaloneHtml = computed(() => {
  if (!resolvedSpec.value) return ''
  return buildHardenedStandaloneHtml(resolvedSpec.value, readHostThemeSnapshot()).html
})

const hasAnySource = computed(() =>
  Boolean(sourceHtml.value || sourceCss.value || sourceJs.value || standaloneHtml.value),
)

const sourceTabs = computed<Array<{ id: SourceTabId; label: string; content: string }>>(() => {
  const tabs: Array<{ id: SourceTabId; label: string; content: string }> = []
  if (sourceHtml.value) tabs.push({ id: 'html', label: resolvedLabels.value.tabHtml, content: sourceHtml.value })
  if (sourceCss.value) tabs.push({ id: 'css', label: resolvedLabels.value.tabCss, content: sourceCss.value })
  if (sourceJs.value) tabs.push({ id: 'js', label: resolvedLabels.value.tabJs, content: sourceJs.value })
  if (standaloneHtml.value) tabs.push({ id: 'standalone', label: resolvedLabels.value.tabStandalone, content: standaloneHtml.value })
  return tabs
})

watch(sourceTabs, (tabs) => {
  if (tabs.length > 0 && !tabs.some(tab => tab.id === activeSourceTab.value)) {
    activeSourceTab.value = tabs[0]!.id
  }
}, { immediate: true })

const activeSourceContent = computed(() =>
  sourceTabs.value.find(tab => tab.id === activeSourceTab.value)?.content ?? '',
)

function toggleSourceView(): void {
  viewMode.value = viewMode.value === 'source' ? 'rendered' : 'source'
}

function openSourceInspector(): void {
  viewMode.value = 'source'
}

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    }
    catch {
      return false
    }
  }
  return false
}

async function handleExportHtml(): Promise<void> {
  const html = standaloneHtml.value
  if (!html) return
  if (resolvedSpec.value) {
    handleExportFormat('html')
  }
  let copied = await writeClipboard(html)
  if (!copied && props.handlers?.onCopy) {
    try {
      await props.handlers.onCopy(html)
      copied = true
    }
    catch (error) {
      void error
      copied = false
    }
  }
  if (!copied) return
  emit('copy', html)
  exportCopied.value = true
  if (exportCopyTimer !== undefined) clearTimeout(exportCopyTimer)
  exportCopyTimer = setTimeout(() => {
    exportCopied.value = false
  }, COPIED_FEEDBACK_MS)
}

async function handleCopyActiveSource(): Promise<void> {
  const content = activeSourceContent.value
  if (!content) return
  let copied = await writeClipboard(content)
  if (!copied && props.handlers?.onCopy) {
    try {
      await props.handlers.onCopy(content)
      copied = true
    }
    catch {
      copied = false
    }
  }
  if (!copied) return
  emit('copy', content)
  codeCopied.value = true
  if (codeCopyTimer !== undefined) clearTimeout(codeCopyTimer)
  codeCopyTimer = setTimeout(() => {
    codeCopied.value = false
  }, COPIED_FEEDBACK_MS)
}

// Built-in fullscreen modal focus management & Esc key handler.
const modalPanelRef = ref<HTMLElement | null>(null)
const modalCloseBtnRef = ref<HTMLButtonElement | null>(null)
let previouslyFocusedElement: HTMLElement | null = null

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (!expanded.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    expanded.value = false
    return
  }
  if (event.key === 'Tab' && modalPanelRef.value) {
    const focusables = Array.from(modalPanelRef.value.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter(el => el.offsetParent !== null || el === document.activeElement)
    if (focusables.length === 0) return
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement as HTMLElement | null
    if (event.shiftKey) {
      if (!active || active === first || !modalPanelRef.value.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    }
    else if (!active || active === last || !modalPanelRef.value.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }
}

watch(expanded, (isOpen) => {
  if (typeof window === 'undefined') return
  if (isOpen) {
    previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.addEventListener('keydown', handleGlobalKeydown)
    void nextTick(() => {
      modalCloseBtnRef.value?.focus()
    })
  }
  else {
    window.removeEventListener('keydown', handleGlobalKeydown)
    const target = previouslyFocusedElement
    previouslyFocusedElement = null
    if (target && typeof target.focus === 'function') {
      void nextTick(() => target.focus())
    }
  }
})

onBeforeUnmount(() => {
  stopPlaceholderTimer()
  if (exportCopyTimer !== undefined) clearTimeout(exportCopyTimer)
  if (codeCopyTimer !== undefined) clearTimeout(codeCopyTimer)
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
  if (runtimeScope) {
    runtimeScope.stop()
    runtimeScope = null
  }
})
</script>

<template>
  <section
    class="tx-ai-sandbox-ui"
    :class="`tx-ai-sandbox-ui--${resolvedMode}`"
    :data-status="effectiveStatus"
    :aria-busy="isPlaceholderPhase || isStreamingPreviewPhase || effectiveStatus === 'loading' ? 'true' : undefined"
  >
    <!--
      Out-of-frame provenance strip and toolbar. Lives outside the opaque-origin iframe
      so model-authored HTML/CSS/JS can never spoof or obscure origin chrome or host controls.
    -->
    <header class="tx-ai-sandbox-ui__bar">
      <div class="tx-ai-sandbox-ui__provenance">
        <span class="tx-ai-sandbox-ui__ai-badge">
          <span class="i-ri-sparkling-2-line tx-ai-sandbox-ui__ai-icon" aria-hidden="true" />
          <span>{{ resolvedLabels.aiGenerated }}</span>
        </span>
        <span class="tx-ai-sandbox-ui__title" :title="displayTitle">{{ displayTitle }}</span>
        <span
          class="tx-ai-sandbox-ui__status-chip"
          :class="`is-tone-${statusChip.tone}`"
          role="status"
          aria-live="polite"
        >
          {{ statusChip.label }}
        </span>
      </div>

      <div class="tx-ai-sandbox-ui__toolbar" role="toolbar" :aria-label="displayTitle">
        <div
          v-if="viewMode === 'rendered' && hasRuntime && !isPlaceholderPhase && !isErrorStatus"
          class="tx-ai-sandbox-ui__zoom"
        >
          <button
            type="button"
            class="tx-ai-sandbox-ui__tool-btn"
            data-testid="sandbox-zoom-out"
            :disabled="!canZoomOut"
            :aria-label="resolvedLabels.zoomOut"
            :title="resolvedLabels.zoomOut"
            @click="zoomOut"
          >
            −
          </button>
          <button
            type="button"
            class="tx-ai-sandbox-ui__tool-btn tx-ai-sandbox-ui__zoom-value"
            data-testid="sandbox-zoom-reset"
            :aria-label="resolvedLabels.zoomReset"
            :title="resolvedLabels.zoomReset"
            @click="resetZoom"
          >
            {{ zoomPercentText }}
          </button>
          <button
            type="button"
            class="tx-ai-sandbox-ui__tool-btn"
            data-testid="sandbox-zoom-in"
            :disabled="!canZoomIn"
            :aria-label="resolvedLabels.zoomIn"
            :title="resolvedLabels.zoomIn"
            @click="zoomIn"
          >
            +
          </button>
        </div>

        <button
          v-if="hasRuntime"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-reload"
          :disabled="!canReload"
          :aria-label="resolvedLabels.reload"
          :title="resolvedLabels.reload"
          @click="handleReload"
        >
          <span class="i-ri-refresh-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.reload }}</span>
        </button>

        <button
          v-if="hasAnySource"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          :class="{ 'is-active': viewMode === 'source' }"
          data-testid="sandbox-toggle-source"
          :aria-pressed="viewMode === 'source'"
          :aria-label="viewMode === 'source' ? resolvedLabels.viewRendered : resolvedLabels.viewSource"
          :title="viewMode === 'source' ? resolvedLabels.viewRendered : resolvedLabels.viewSource"
          @click="toggleSourceView"
        >
          <span
            class="tx-ai-sandbox-ui__btn-icon"
            :class="viewMode === 'source' ? 'i-ri-eye-line' : 'i-ri-code-s-slash-line'"
            aria-hidden="true"
          />
          <span class="tx-ai-sandbox-ui__btn-label">
            {{ viewMode === 'source' ? resolvedLabels.viewRendered : resolvedLabels.viewSource }}
          </span>
        </button>

        <button
          v-if="standaloneHtml"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-export"
          :aria-label="exportCopied ? resolvedLabels.copiedHtml : resolvedLabels.exportHtml"
          :title="exportCopied ? resolvedLabels.copiedHtml : resolvedLabels.exportHtml"
          @click="handleExportHtml"
        >
          <span
            class="tx-ai-sandbox-ui__btn-icon"
            :class="exportCopied ? 'i-ri-check-line' : 'i-ri-download-2-line'"
            aria-hidden="true"
          />
          <span class="tx-ai-sandbox-ui__btn-label">
            {{ exportCopied ? resolvedLabels.copiedHtml : resolvedLabels.exportHtml }}
          </span>
        </button>

        <button
          v-if="canExportBinary"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-export-png"
          :aria-label="resolvedLabels.exportPng"
          :title="resolvedLabels.exportPng"
          @click="handleExportFormat('png')"
        >
          <span class="i-ri-image-2-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.exportPng }}</span>
        </button>

        <button
          v-if="canExportBinary"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-export-pdf"
          :aria-label="resolvedLabels.exportPdf"
          :title="resolvedLabels.exportPdf"
          @click="handleExportFormat('pdf')"
        >
          <span class="i-ri-file-pdf-2-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.exportPdf }}</span>
        </button>

        <button
          v-if="canDockCanvas"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-dock-canvas"
          :aria-label="resolvedLabels.dockCanvas"
          :title="resolvedLabels.dockCanvas"
          @click="handleDockCanvas"
        >
          <span class="i-ri-layout-right-2-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.dockCanvas }}</span>
        </button>

        <button
          v-if="canDetach"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-detach"
          :aria-label="resolvedLabels.detachWindow"
          :title="resolvedLabels.detachWindow"
          @click="handleDetach"
        >
          <span class="i-ri-picture-in-picture-exit-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.detachWindow }}</span>
        </button>

        <button
          v-if="canPinCorebox"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-pin-corebox"
          :aria-label="resolvedLabels.pinCorebox"
          :title="resolvedLabels.pinCorebox"
          @click="handlePinCorebox"
        >
          <span class="i-ri-pushpin-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.pinCorebox }}</span>
        </button>

        <button
          v-if="resolvedMode === 'inline' && resolvedSpec"
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-expand"
          :aria-label="resolvedLabels.expand"
          :title="resolvedLabels.expand"
          @click="handleExpand"
        >
          <span class="i-ri-fullscreen-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
          <span class="tx-ai-sandbox-ui__btn-label">{{ resolvedLabels.expand }}</span>
        </button>
      </div>
    </header>

    <!-- Rendered view kept mounted via v-show so toggling Source preserves live iframe state. -->
    <div v-show="viewMode === 'rendered'" class="tx-ai-sandbox-ui__stage">
      <!-- Phase 1: Placeholder reserving initialHeight with rotating status messages. -->
      <div
        v-if="isPlaceholderPhase"
        class="tx-ai-sandbox-ui__placeholder"
        data-testid="sandbox-placeholder"
        :style="{ minHeight: `${reservedHeight}px` }"
      >
        <div class="tx-ai-sandbox-ui__placeholder-skeleton" aria-hidden="true">
          <TxSkeleton :loading="true" variant="text" :lines="3" :gap="10" />
        </div>
        <p class="tx-ai-sandbox-ui__placeholder-msg" role="status" aria-live="polite">
          {{ currentPlaceholderMessage }}
        </p>
      </div>

      <!-- Error / Timeout / Blocked inline alert banner -->
      <div
        v-else-if="isErrorStatus"
        class="tx-ai-sandbox-ui__alert"
        :class="`is-${effectiveStatus}`"
        data-testid="sandbox-error"
        role="alert"
      >
        <div class="tx-ai-sandbox-ui__alert-header">
          <span class="i-ri-error-warning-line tx-ai-sandbox-ui__alert-icon" aria-hidden="true" />
          <p class="tx-ai-sandbox-ui__alert-title">
            {{ errorTitle }}
          </p>
        </div>
        <p v-if="diagnosticMessage" class="tx-ai-sandbox-ui__alert-detail">
          {{ diagnosticMessage }}
        </p>
        <ul v-if="runtimeErrors.length > 1" class="tx-ai-sandbox-ui__error-list">
          <li v-for="(err, idx) in runtimeErrors.slice(0, 5)" :key="idx">
            {{ formatRuntimeErrorPrefix(err.kind) }}{{ err.message }}
          </li>
        </ul>
        <div class="tx-ai-sandbox-ui__alert-actions">
          <button
            v-if="resolvedSpec"
            type="button"
            class="tx-ai-sandbox-ui__action-btn is-primary"
            data-testid="sandbox-ask-fix"
            @click="handleAskFix"
          >
            {{ resolvedLabels.askFix }}
          </button>
          <button
            v-if="hasRuntime"
            type="button"
            class="tx-ai-sandbox-ui__action-btn"
            data-testid="sandbox-error-reload"
            @click="handleReload"
          >
            {{ resolvedLabels.reload }}
          </button>
          <button
            v-if="hasAnySource"
            type="button"
            class="tx-ai-sandbox-ui__action-btn"
            data-testid="sandbox-error-source"
            @click="openSourceInspector"
          >
            {{ resolvedLabels.inspectSource }}
          </button>
        </div>
      </div>

      <!-- Offscreen idle suspension snapshot preserving exact cached height (L048) -->
      <div
        v-else-if="isSuspended"
        class="tx-ai-sandbox-ui__fallback"
        data-testid="sandbox-suspended"
        role="status"
        :style="{ minHeight: `${frameHeight}px` }"
      >
        <p class="tx-ai-sandbox-ui__fallback-title">
          {{ resolvedLabels.suspendedTitle }}
        </p>
        <p class="tx-ai-sandbox-ui__fallback-detail">
          {{ resolvedLabels.suspendedMessage }}
        </p>
        <div class="tx-ai-sandbox-ui__alert-actions">
          <button
            type="button"
            class="tx-ai-sandbox-ui__action-btn is-primary"
            data-testid="sandbox-wake"
            @click="handleWake"
          >
            {{ resolvedLabels.resumeView }}
          </button>
        </div>
      </div>

      <!-- Graceful fallback when host did not supply a sandbox runtime -->
      <div
        v-else-if="isNoRuntimeFallback"
        class="tx-ai-sandbox-ui__fallback"
        data-testid="sandbox-no-runtime"
        role="status"
      >
        <p class="tx-ai-sandbox-ui__fallback-title">
          {{ resolvedLabels.noRuntimeTitle }}
        </p>
        <p class="tx-ai-sandbox-ui__fallback-detail">
          {{ resolvedLabels.noRuntimeMessage }}
        </p>
        <div class="tx-ai-sandbox-ui__alert-actions">
          <button
            v-if="hasAnySource"
            type="button"
            class="tx-ai-sandbox-ui__action-btn"
            data-testid="sandbox-fallback-source"
            @click="openSourceInspector"
          >
            {{ resolvedLabels.inspectSource }}
          </button>
          <button
            v-if="standaloneHtml"
            type="button"
            class="tx-ai-sandbox-ui__action-btn"
            data-testid="sandbox-fallback-export"
            @click="handleExportHtml"
          >
            {{ exportCopied ? resolvedLabels.copiedHtml : resolvedLabels.exportHtml }}
          </button>
        </div>
      </div>

      <!-- Phase 2 (Streaming Preview) & Phase 3 (Finalized Interactive Sandbox) -->
      <div
        v-if="hasRuntime"
        v-show="showIframe"
        class="tx-ai-sandbox-ui__frame-shell"
        :class="{
          'is-streaming-preview': isStreamingPreviewPhase,
          'is-cold-loading': isLoadingOverlay,
        }"
      >
        <div
          v-if="isStreamingPreviewPhase"
          class="tx-ai-sandbox-ui__streaming-strip"
          data-testid="sandbox-streaming-banner"
          role="status"
          aria-live="polite"
        >
          <span class="tx-ai-sandbox-ui__streaming-dot" aria-hidden="true" />
          <span>{{ resolvedLabels.streamingPreview }}</span>
        </div>

        <div class="tx-ai-sandbox-ui__viewport" :style="{ minHeight: isLoadingOverlay ? `${reservedHeight}px` : undefined }">
          <div
            v-if="isLoadingOverlay"
            class="tx-ai-sandbox-ui__loading-overlay"
            data-testid="sandbox-loading-overlay"
            :style="{ minHeight: `${reservedHeight}px` }"
          >
            <div class="tx-ai-sandbox-ui__placeholder-skeleton" aria-hidden="true">
              <TxSkeleton :loading="true" variant="text" :lines="3" :gap="10" />
            </div>
          </div>

          <div class="tx-ai-sandbox-ui__sizer" :style="sizerStyle">
            <div class="tx-ai-sandbox-ui__scaled-layer" :style="scaledLayerStyle">
              <iframe
                ref="frameRef"
                class="tx-ai-sandbox-ui__frame"
                :class="{
                  'is-non-interactive': isStreamingPreviewPhase,
                  'is-visually-pending': isLoadingOverlay,
                }"
                :title="displayTitle"
                sandbox="allow-scripts"
                :srcdoc="srcdoc"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Source / HTML / CSS / JS / Standalone code inspector -->
    <div v-if="viewMode === 'source'" class="tx-ai-sandbox-ui__source" data-testid="sandbox-source-view">
      <div class="tx-ai-sandbox-ui__source-bar">
        <div class="tx-ai-sandbox-ui__source-tabs" role="tablist" :aria-label="resolvedLabels.viewSource">
          <button
            v-for="tab in sourceTabs"
            :key="tab.id"
            type="button"
            role="tab"
            class="tx-ai-sandbox-ui__source-tab"
            :class="{ 'is-active': activeSourceTab === tab.id }"
            :aria-selected="activeSourceTab === tab.id"
            :data-testid="`sandbox-source-tab-${tab.id}`"
            @click="activeSourceTab = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
        <button
          type="button"
          class="tx-ai-sandbox-ui__tool-btn"
          data-testid="sandbox-copy-code"
          @click="handleCopyActiveSource"
        >
          {{ codeCopied ? resolvedLabels.copiedCode : resolvedLabels.copyCode }}
        </button>
      </div>
      <pre class="tx-ai-sandbox-ui__code"><code>{{ activeSourceContent }}</code></pre>
    </div>

    <!-- Built-in fullscreen modal fallback when no external `@expand` handler is bound. -->
    <Teleport to="body">
      <Transition name="tx-ai-sandbox-ui-modal">
        <div
          v-if="expanded && resolvedSpec"
          class="tx-ai-sandbox-ui__modal-backdrop"
          data-testid="sandbox-fullscreen-dialog"
          role="dialog"
          aria-modal="true"
          :aria-label="displayTitle"
          @click.self="closeExpanded"
        >
          <div ref="modalPanelRef" class="tx-ai-sandbox-ui__modal-panel">
            <div class="tx-ai-sandbox-ui__modal-header">
              <span class="tx-ai-sandbox-ui__modal-title">{{ displayTitle }}</span>
              <button
                ref="modalCloseBtnRef"
                type="button"
                class="tx-ai-sandbox-ui__tool-btn"
                data-testid="sandbox-fullscreen-close"
                :aria-label="resolvedLabels.close"
                @click="closeExpanded"
              >
                <span class="i-ri-close-line tx-ai-sandbox-ui__btn-icon" aria-hidden="true" />
                <span>{{ resolvedLabels.close }}</span>
              </button>
            </div>
            <div class="tx-ai-sandbox-ui__modal-body">
              <TxAiSandboxUI
                :spec="resolvedSpec"
                :runtime="runtime"
                :handlers="expandedChildHandlers"
                mode="canvas"
                :title="displayTitle"
                :labels="labels"
                @ask-fix="emit('ask-fix', $event)"
                @open-link="emit('open-link', $event)"
                @send-prompt="emit('send-prompt', $event)"
                @copy="emit('copy', $event)"
                @image-click="emit('image-click', $event)"
              />
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>

<style lang="scss" scoped>
.tx-ai-sandbox-ui {
  --tx-sandbox-radius: var(--tx-border-radius-large, 12px);
  --tx-sandbox-surface: var(--tx-bg-color-overlay, var(--tx-bg-color, #ffffff));
  --tx-sandbox-surface-subtle: var(--tx-fill-color-lighter, #f7f8fb);
  --tx-sandbox-surface-hover: var(--tx-fill-color-light, #f1f3f7);
  --tx-sandbox-border: var(--tx-border-color-light, #e5e7eb);
  --tx-sandbox-text-primary: var(--tx-text-color-primary, #1f2329);
  --tx-sandbox-text-regular: var(--tx-text-color-regular, #42464f);
  --tx-sandbox-text-secondary: var(--tx-text-color-secondary, #6b7280);

  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  border-radius: var(--tx-sandbox-radius);
  background: var(--tx-sandbox-surface);
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  color: var(--tx-sandbox-text-primary);
  font-family: var(--tx-font-family, inherit);
  font-size: 13px;
  line-height: 1.45;
}

.tx-ai-sandbox-ui__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--tx-sandbox-border);
  background: var(--tx-sandbox-surface-subtle);
  min-width: 0;
}

.tx-ai-sandbox-ui__provenance {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 180px;
}

.tx-ai-sandbox-ui__ai-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--tx-color-primary-light-9, color-mix(in srgb, var(--tx-color-primary, #3b82f6) 12%, transparent));
  color: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 50%, var(--tx-sandbox-text-primary));
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
}

.tx-ai-sandbox-ui__ai-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
}

.tx-ai-sandbox-ui__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tx-sandbox-text-primary);
  font-size: 13px;
  font-weight: 600;
  min-width: 0;
}

/* Status chip: AA-compliant tinted ink mixed toward primary ink + visible text label. */
.tx-ai-sandbox-ui__status-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  background: var(--tx-sandbox-surface);
  color: var(--tx-sandbox-text-regular);
}

.tx-ai-sandbox-ui__status-chip.is-tone-info {
  background: var(--tx-color-primary-light-9, color-mix(in srgb, var(--tx-color-primary, #3b82f6) 12%, transparent));
  color: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 50%, var(--tx-sandbox-text-primary));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-primary, #3b82f6) 26%, transparent);
}

.tx-ai-sandbox-ui__status-chip.is-tone-warning {
  background: var(--tx-color-warning-light-9, color-mix(in srgb, var(--tx-color-warning, #e6a23c) 12%, transparent));
  color: color-mix(in srgb, var(--tx-color-warning, #e6a23c) 45%, var(--tx-sandbox-text-primary));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-warning, #e6a23c) 28%, transparent);
}

.tx-ai-sandbox-ui__status-chip.is-tone-danger {
  background: var(--tx-color-danger-light-9, color-mix(in srgb, var(--tx-color-danger, #f56c6c) 12%, transparent));
  color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 55%, var(--tx-sandbox-text-primary));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-danger, #f56c6c) 28%, transparent);
}

.tx-ai-sandbox-ui__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.tx-ai-sandbox-ui__zoom {
  display: inline-flex;
  align-items: center;
  border-radius: 6px;
  background: var(--tx-sandbox-surface);
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  overflow: hidden;
}

.tx-ai-sandbox-ui__tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 26px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-sandbox-text-regular);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
}

.tx-ai-sandbox-ui__zoom .tx-ai-sandbox-ui__tool-btn {
  border-radius: 0;
  padding: 4px 7px;
}

.tx-ai-sandbox-ui__zoom-value {
  min-width: 44px;
  font-variant-numeric: tabular-nums;
}

/* Hover color changes are immediate (zero color/background transition). */
.tx-ai-sandbox-ui__tool-btn:hover:not(:disabled) {
  background: var(--tx-sandbox-surface-hover);
  color: var(--tx-sandbox-text-primary);
}

.tx-ai-sandbox-ui__tool-btn.is-active {
  background: var(--tx-color-primary-light-9, color-mix(in srgb, var(--tx-color-primary, #3b82f6) 14%, transparent));
  color: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 50%, var(--tx-sandbox-text-primary));
}

.tx-ai-sandbox-ui__tool-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.tx-ai-sandbox-ui__tool-btn:focus-visible,
.tx-ai-sandbox-ui__source-tab:focus-visible,
.tx-ai-sandbox-ui__action-btn:focus-visible {
  outline: 2px solid var(--tx-color-primary, #3b82f6);
  outline-offset: 2px;
}

.tx-ai-sandbox-ui__btn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
}

.tx-ai-sandbox-ui__stage {
  position: relative;
  width: 100%;
  min-width: 0;
}

.tx-ai-sandbox-ui__placeholder {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  padding: 20px 18px;
  box-sizing: border-box;
}

.tx-ai-sandbox-ui__placeholder-skeleton {
  width: 100%;
}

.tx-ai-sandbox-ui__placeholder-msg {
  margin: 0;
  color: var(--tx-sandbox-text-secondary);
  font-size: 12px;
  text-wrap: pretty;
}

.tx-ai-sandbox-ui__frame-shell {
  position: relative;
  width: 100%;
  min-width: 0;
}

.tx-ai-sandbox-ui__streaming-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--tx-sandbox-border);
  background: var(--tx-color-primary-light-9, color-mix(in srgb, var(--tx-color-primary, #3b82f6) 10%, transparent));
  color: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 50%, var(--tx-sandbox-text-primary));
  font-size: 12px;
  font-weight: 500;
}

.tx-ai-sandbox-ui__streaming-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 999px;
  background: var(--tx-color-primary, #3b82f6);
}

@media (prefers-reduced-motion: no-preference) {
  .tx-ai-sandbox-ui__streaming-dot {
    animation: tx-sandbox-pulse 1.4s ease-in-out infinite;
  }
}

@keyframes tx-sandbox-pulse {
  0%, 100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

.tx-ai-sandbox-ui__viewport {
  position: relative;
  display: block;
  width: 100%;
  overflow: auto;
}

.tx-ai-sandbox-ui__loading-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 20px 18px;
  box-sizing: border-box;
  background: var(--tx-sandbox-surface);
}

.tx-ai-sandbox-ui__sizer {
  position: relative;
  margin-inline: auto;
}

.tx-ai-sandbox-ui__scaled-layer {
  position: relative;
  top: 0;
}

.tx-ai-sandbox-ui__frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
}

.tx-ai-sandbox-ui__frame.is-non-interactive {
  pointer-events: none;
}

.tx-ai-sandbox-ui__frame.is-visually-pending {
  opacity: 0;
  pointer-events: none;
}

.tx-ai-sandbox-ui__alert,
.tx-ai-sandbox-ui__fallback {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 12px;
  padding: 12px 14px;
  border-radius: calc(var(--tx-sandbox-radius) - 4px);
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  background: var(--tx-sandbox-surface-subtle);
}

.tx-ai-sandbox-ui__alert {
  background: var(--tx-color-danger-light-9, color-mix(in srgb, var(--tx-color-danger, #f56c6c) 10%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-danger, #f56c6c) 30%, transparent);
}

.tx-ai-sandbox-ui__alert.is-blocked {
  background: var(--tx-color-warning-light-9, color-mix(in srgb, var(--tx-color-warning, #e6a23c) 10%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-warning, #e6a23c) 32%, transparent);
}

.tx-ai-sandbox-ui__alert-header {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tx-ai-sandbox-ui__alert-icon {
  display: inline-flex;
  flex: none;
  color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 55%, var(--tx-sandbox-text-primary));
  font-size: 15px;
}

.tx-ai-sandbox-ui__alert.is-blocked .tx-ai-sandbox-ui__alert-icon,
.tx-ai-sandbox-ui__alert.is-blocked .tx-ai-sandbox-ui__alert-title {
  color: color-mix(in srgb, var(--tx-color-warning, #e6a23c) 45%, var(--tx-sandbox-text-primary));
}

.tx-ai-sandbox-ui__alert-title,
.tx-ai-sandbox-ui__fallback-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 55%, var(--tx-sandbox-text-primary));
}

.tx-ai-sandbox-ui__fallback-title {
  color: var(--tx-sandbox-text-primary);
}

.tx-ai-sandbox-ui__alert-detail,
.tx-ai-sandbox-ui__fallback-detail {
  margin: 0;
  color: var(--tx-sandbox-text-regular);
  font-size: 12px;
  word-break: break-word;
  text-wrap: pretty;
}

.tx-ai-sandbox-ui__error-list {
  margin: 0;
  padding-inline-start: 18px;
  color: var(--tx-sandbox-text-regular);
  font-family: var(--tx-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
}

.tx-ai-sandbox-ui__alert-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.tx-ai-sandbox-ui__action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 5px 10px;
  border: 0;
  border-radius: 6px;
  background: var(--tx-sandbox-surface);
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  color: var(--tx-sandbox-text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.tx-ai-sandbox-ui__action-btn:hover {
  background: var(--tx-sandbox-surface-hover);
}

.tx-ai-sandbox-ui__action-btn.is-primary {
  background: var(--tx-color-primary-light-9, color-mix(in srgb, var(--tx-color-primary, #3b82f6) 14%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-primary, #3b82f6) 35%, transparent);
  color: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 50%, var(--tx-sandbox-text-primary));
}

.tx-ai-sandbox-ui__source {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
}

.tx-ai-sandbox-ui__source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--tx-sandbox-border);
  background: var(--tx-sandbox-surface-subtle);
}

.tx-ai-sandbox-ui__source-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.tx-ai-sandbox-ui__source-tab {
  padding: 4px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-sandbox-text-regular);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.tx-ai-sandbox-ui__source-tab:hover {
  background: var(--tx-sandbox-surface-hover);
  color: var(--tx-sandbox-text-primary);
}

.tx-ai-sandbox-ui__source-tab.is-active {
  background: var(--tx-sandbox-surface);
  box-shadow: inset 0 0 0 1px var(--tx-sandbox-border);
  color: var(--tx-sandbox-text-primary);
}

.tx-ai-sandbox-ui__code {
  margin: 0;
  padding: 12px 14px;
  max-height: 420px;
  overflow: auto;
  background: var(--tx-sandbox-surface-subtle);
  color: var(--tx-sandbox-text-primary);
  font-family: var(--tx-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 0.9em;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.tx-ai-sandbox-ui__modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: color-mix(in srgb, var(--tx-text-color-primary, #000000) 48%, transparent);
}

.tx-ai-sandbox-ui__modal-panel {
  display: flex;
  flex-direction: column;
  width: min(1160px, 100%);
  max-height: calc(100vh - 40px);
  overflow: hidden;
  border-radius: var(--tx-border-radius-large, 12px);
  background: var(--tx-bg-color-overlay, var(--tx-bg-color, #ffffff));
  box-shadow: inset 0 0 0 1px var(--tx-border-color, #dcdfe6);
}

.tx-ai-sandbox-ui__modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--tx-border-color-light, #e5e7eb);
}

.tx-ai-sandbox-ui__modal-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary, #1f2329);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tx-ai-sandbox-ui__modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 12px;
}

.tx-ai-sandbox-ui-modal-enter-active,
.tx-ai-sandbox-ui-modal-leave-active {
  transition: opacity 140ms ease;
}

.tx-ai-sandbox-ui-modal-enter-from,
.tx-ai-sandbox-ui-modal-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .tx-ai-sandbox-ui-modal-enter-active,
  .tx-ai-sandbox-ui-modal-leave-active {
    transition: none;
  }
}

@media (max-width: 560px) {
  .tx-ai-sandbox-ui__btn-label {
    display: none;
  }
}
</style>
