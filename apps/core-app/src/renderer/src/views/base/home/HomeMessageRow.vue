<script lang="ts" name="HomeMessageRow" setup>
import { TxAiAssistantTurn, TxAiSandboxUI, formatTokenCount } from '@talex-touch/intelligence-uikit'
import type {
  OpenUIParseDiagnostic,
  SandboxUiExportArtifact,
  TxAiSpeakState,
  TxAiTurnMetrics
} from '@talex-touch/intelligence-uikit'
import { hasWindow } from '@talex-touch/utils/env'
import {
  type SandboxUiBridgeHandlers,
  type SandboxUiSpec
} from '@talex-touch/utils/intelligence/intelligence-ui'
import type {
  CodeRunPayload,
  StreamMarkdownCodePreview
} from '@talex-touch/tuffex-ai/stream-markdown'
import { TxAttachmentTray } from '@talex-touch/tuffex-ai/attachment-tray'
import { TxContextChunk, type ContextChunk } from '@talex-touch/tuffex-ai/context-cards'
import { TxMessageActions } from '@talex-touch/tuffex-ai/message-actions'
import { TxToolCallCard } from '@talex-touch/tuffex-ai/tool-call-card'
import { TxVoiceClip } from '@talex-touch/tuffex-ai/voice-clip'
import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import { computed, inject, nextTick, onBeforeUnmount, ref, unref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  isAllowedSandboxLightboxImageSrc,
  projectSandboxSpecToCoreBoxWidget,
  sharedCoreBoxPinStore,
  sharedDivisionBoxDetachController,
  sharedSandboxStateStore,
  useIntelligenceUiSandbox
} from '~/modules/intelligence-ui-sandbox'
import { useWidgetSandbox } from '~/modules/widget-sandbox/use-widget-sandbox'
import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import { isAwaitingFirstToken } from './composer/send-state'
import { homeMessageContextKey } from './composables/home-message-context'
import { toTurnMetrics } from './composables/turn-metrics-labels'
import {
  addPassageAnnotation,
  formatAnnotationBatchContext,
  formatAskAboutPassage,
  useMessageAnnotations,
  type PassageAnnotation,
  type PendingPassageAnnotation
} from './composables/usePassageSelection'
import {
  describeMcpToolFailurePresentation,
  isMcpFailureToolPart,
  type McpToolFailurePresentation
} from './composables/mcp-tool-failure'
import { describeProviderHandoffChip } from './composables/provider-handoff-chip'
import { useTurnError } from './composables/useTurnError'
import { parseQuotedUserMessage } from './user-message-quote'

/**
 * One message of the thread: the user's bubble with its recording and attachments, or the
 * assistant's turn - reasoning, prose and tool calls in streamed order, then its error or footer.
 *
 * The root keeps the page's DOM contract (`.HomePage-Message`, `[data-message-id]`,
 * `.HomePage-UserBubble`): the send choreography finds the landing bubble and clones the row by
 * those, so they are the stage's names rather than this component's.
 */
const props = defineProps<{
  message: ConversationMessage
  /** Aggregated conversation metrics for the "Session total" tab in the footer card. */
  sessionMetrics?: TxAiTurnMetrics
  /** Arrived this render: held invisible until its spring takes over. */
  entering: boolean
  /** The last message of the thread. */
  latest: boolean
  /** A turn of the thread is streaming. */
  streaming: boolean
  /** The provider is squeezing its context mid-turn. */
  compacting: boolean
  /** The settled footer has timed out and takes no room until hovered. */
  resting: boolean
  branchable: boolean
  branching: boolean
  speakState: TxAiSpeakState
  showMetrics: boolean
  /** Optional owning conversation id for scoped inline annotations. */
  conversationId?: string | null
  /** Optional externally supplied annotations; defaults to reactive store for this message. */
  annotations?: PassageAnnotation[]
  /** Optional externally supplied pending inline annotation draft for this message. */
  pendingAnnotation?: PendingPassageAnnotation | null
}>()

const emit = defineEmits<{
  (event: 'retry'): void
  (event: 'regenerate'): void
  (event: 'speak'): void
  (event: 'branch'): void
  (event: 'code-preview', preview: StreamMarkdownCodePreview): void
  (event: 'code-run', payload: CodeRunPayload): void
  (event: 'annotation-save', annotation: PassageAnnotation): void
  (
    event: 'annotation-ask',
    payload: {
      quote: string
      note: string
      formatted: string
      annotation?: PassageAnnotation
    }
  ): void
  (
    event: 'annotations-send-batch',
    payload: { annotations: PassageAnnotation[]; formatted: string }
  ): void
  (event: 'annotation-remove', annotationId: string): void
  (event: 'sandbox-ui-expand', payload: { spec: SandboxUiSpec; title: string }): void
  (
    event: 'sandbox-ui-dock-canvas',
    payload: { spec: SandboxUiSpec; title: string; conversationId: string; messageId: string }
  ): void
  (
    event: 'sandbox-ui-detach',
    payload: { spec: SandboxUiSpec; title: string; sessionId?: string }
  ): void
  (
    event: 'sandbox-ui-pin-corebox',
    payload: { spec: SandboxUiSpec; title: string; cardId?: string }
  ): void
  (event: 'sandbox-ui-export-artifact', artifact: SandboxUiExportArtifact): void
  (event: 'sandbox-ui-image-click', payload: { src: string; alt?: string }): void
}>()

const i18n = useI18n()
const { t, locale } = i18n

function safeLabel(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (typeof i18n.te === 'function' && i18n.te(key)) {
    return params ? t(key, params) : t(key)
  }
  return fallback
}

const {
  annotations: storeAnnotations,
  activePendingAnnotation: storePendingAnnotation,
  savePendingAnnotation,
  askPendingAnnotation,
  cancelPendingAnnotation,
  removePassageAnnotation,
  clearMessageAnnotations,
  sendAnnotationToComposer,
  sendAnnotationsBatchToComposer
} = useMessageAnnotations(
  () => props.message.id,
  () => props.conversationId
)

const resolvedAnnotations = computed<PassageAnnotation[]>(
  () => props.annotations ?? storeAnnotations.value
)

const activePendingAnnotation = computed<PendingPassageAnnotation | null>(
  () => props.pendingAnnotation ?? storePendingAnnotation.value
)

const annotationNoteDraft = ref('')
const annotationInputRef = ref<HTMLInputElement | null>(null)

watch(
  activePendingAnnotation,
  (next) => {
    if (!next) {
      annotationNoteDraft.value = ''
      return
    }
    annotationNoteDraft.value = next.note ?? ''
    void nextTick(() => {
      annotationInputRef.value?.focus()
    })
  },
  { immediate: true }
)

const annotationNotePlaceholder = computed(() =>
  safeLabel('home.sidePanel.selectionPromptPlaceholder', 'Add a note or ask AI…')
)
const saveNoteLabel = computed(() => safeLabel('home.annotations.saveNote', 'Save note'))
const askAiLabel = computed(() => t('home.sidePanel.selectionSend'))
const sendBatchNotesLabel = computed(() =>
  safeLabel(
    'home.annotations.sendBatch',
    `Send notes to chat (${resolvedAnnotations.value.length})`,
    { count: resolvedAnnotations.value.length }
  )
)

function handleSavePendingAnnotation(): void {
  const current = activePendingAnnotation.value
  if (!current) return
  const saved = props.pendingAnnotation
    ? addPassageAnnotation({
        conversationId: current.conversationId ?? props.conversationId,
        messageId: current.messageId || props.message.id,
        quote: current.quote,
        note: annotationNoteDraft.value
      })
    : savePendingAnnotation(annotationNoteDraft.value)
  if (saved) {
    emit('annotation-save', saved)
  }
}

function handleAskPendingAnnotation(): void {
  const current = activePendingAnnotation.value
  if (!current) return
  const note = annotationNoteDraft.value.trim()
  const formatted = askPendingAnnotation(note) ?? formatAskAboutPassage(current.quote, note)
  emit('annotation-ask', {
    quote: current.quote,
    note,
    formatted
  })
}

function handleAnnotationInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelPendingAnnotation()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      handleAskPendingAnnotation()
    } else {
      handleSavePendingAnnotation()
    }
  }
}

function handleAskSavedAnnotation(annotation: PassageAnnotation): void {
  const formatted = sendAnnotationToComposer(annotation)
  emit('annotation-ask', {
    quote: annotation.quote,
    note: annotation.note,
    formatted,
    annotation
  })
}

function handleRemoveSavedAnnotation(annotationId: string): void {
  removePassageAnnotation(annotationId)
  emit('annotation-remove', annotationId)
}

function handleSendAnnotationsBatch(): void {
  const list = resolvedAnnotations.value
  if (list.length === 0) return
  const formatted = sendAnnotationsBatchToComposer(list) || formatAnnotationBatchContext(list)
  emit('annotations-send-batch', { annotations: [...list], formatted })
}

function handleClearMessageAnnotations(): void {
  const ids = resolvedAnnotations.value.map((item) => item.id)
  clearMessageAnnotations()
  for (const id of ids) emit('annotation-remove', id)
}

const {
  segmentsOf,
  submittedForms,
  formDrafts,
  submitForm,
  handleOpenUIAction,
  handleSandboxUiSendPrompt,
  handleSandboxUiOpenLink,
  handleSandboxUiCopy,
  handleSandboxUiAskFix,
  showToolPayload,
  payloadFor,
  toolCallLabels,
  workingLabels,
  markdownLabels,
  codePartProps,
  chartProps,
  formProps,
  widgetProps,
  sandboxUiLabels,
  footerLabels,
  attachPreviewProps,
  attachOpenLabel,
  thinkingVerb,
  thinkingLabel
} = inject(homeMessageContextKey)!

const resolvedSandboxUiLabels = computed(() =>
  sandboxUiLabels ? unref(sandboxUiLabels) : undefined
)

function isAllowedSandboxImageSrc(src: string): boolean {
  if (typeof src !== 'string') return false
  const trimmed = src.trim()
  if (!trimmed) return false
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return isAllowedSandboxLightboxImageSrc(trimmed, {
    sessionId: props.conversationId ?? undefined
  })
}

const expandedSandboxUi = ref<{ spec: SandboxUiSpec; title: string } | null>(null)
const lightboxImage = ref<{ src: string; alt?: string } | null>(null)
const expandedDialogRef = ref<HTMLElement | null>(null)
const expandedCloseBtnRef = ref<HTMLButtonElement | null>(null)
const lightboxDialogRef = ref<HTMLElement | null>(null)
const lightboxCloseBtnRef = ref<HTMLButtonElement | null>(null)
let prevExpandedFocus: HTMLElement | null = null
let prevLightboxFocus: HTMLElement | null = null

const OVERLAY_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'

const sandboxUiHandlers: SandboxUiBridgeHandlers = {
  onSendPrompt: (text) => {
    if (!handleSandboxUiSendPrompt) {
      return Promise.reject(new Error('Host prompt handler is unavailable.'))
    }
    return handleSandboxUiSendPrompt(text)
  },
  onOpenLink: (url) => {
    handleSandboxUiOpenLink?.(url)
  },
  onCopy: (text) => {
    if (handleSandboxUiCopy) {
      return handleSandboxUiCopy(text)
    }
    return navigator.clipboard.writeText(text)
  }
}

const expandedSandboxUiHandlers: SandboxUiBridgeHandlers = {
  ...sandboxUiHandlers,
  onFullscreen: (requested) => {
    if (!requested) {
      if (lightboxImage.value) {
        closeLightboxImage()
      } else {
        closeExpandedSandboxUi()
      }
    }
  }
}

function onSandboxUiAskFix(payload: { error: string; spec: SandboxUiSpec }): void {
  lightboxImage.value = null
  expandedSandboxUi.value = null
  handleSandboxUiAskFix?.(payload)
}

function onOpenUiAskFix(payload: {
  error: string
  content: string
  diagnostics: OpenUIParseDiagnostic[]
}): void {
  const summary = payload.error.trim() || 'OpenUI parse/render error'
  const prompt = `Please fix the OpenUI block error and re-render cleanly:\n${summary}`
  void Promise.resolve(handleSandboxUiSendPrompt?.(prompt)).catch((err) => {
    void err
  })
}

function onSandboxUiExpand(payload: { spec: SandboxUiSpec; title: string }): void {
  expandedSandboxUi.value = payload
  emit('sandbox-ui-expand', payload)
}

function onSandboxUiDockCanvas(payload: { spec: SandboxUiSpec; title: string }): void {
  emit('sandbox-ui-dock-canvas', {
    ...payload,
    conversationId: props.conversationId ?? 'default',
    messageId: props.message.id
  })
}

function onSandboxUiDetach(payload: { spec: SandboxUiSpec; title: string }): void {
  const conversationId = props.conversationId ?? 'default'
  void sharedDivisionBoxDetachController
    .detach({
      origin: 'host',
      conversationId,
      messageId: props.message.id,
      toolCallId: `sandbox-${props.message.id}`,
      title: payload.title,
      spec: payload.spec
    })
    .then((res) => {
      emit('sandbox-ui-detach', {
        ...payload,
        ...(res.ok ? { sessionId: res.session.sessionId } : {})
      })
    })
}

function onSandboxUiPinCorebox(payload: { spec: SandboxUiSpec; title: string }): void {
  const conversationId = props.conversationId ?? 'default'
  const toolCallId = `sandbox-${props.message.id}`
  const state = sharedSandboxStateStore.get({
    conversationId,
    messageId: props.message.id,
    toolCallId
  })
  const body = projectSandboxSpecToCoreBoxWidget(payload.spec, state)
  const pinned = sharedCoreBoxPinStore.pin({
    origin: 'host',
    conversationId,
    messageId: props.message.id,
    toolCallId,
    body
  })
  emit('sandbox-ui-pin-corebox', {
    ...payload,
    ...(pinned.ok ? { cardId: pinned.card.id } : {})
  })
}

function onSandboxUiExportArtifact(artifact: SandboxUiExportArtifact): void {
  emit('sandbox-ui-export-artifact', artifact)
}

function onSandboxUiImageClick(payload: { src: string; alt?: string }): void {
  if (!isAllowedSandboxImageSrc(payload.src)) return
  const sanitized = {
    src: payload.src.trim(),
    ...(typeof payload.alt === 'string' && payload.alt.trim() ? { alt: payload.alt.trim() } : {})
  }
  lightboxImage.value = sanitized
  emit('sandbox-ui-image-click', sanitized)
}

function closeExpandedSandboxUi(): void {
  expandedSandboxUi.value = null
}

function closeLightboxImage(): void {
  lightboxImage.value = null
}

function trapOverlayFocus(event: KeyboardEvent, container: HTMLElement | null): void {
  if (!container) return
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(OVERLAY_FOCUSABLE_SELECTOR)
  ).filter((el) => el.offsetParent !== null || el === document.activeElement)
  if (focusables.length === 0) return
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  const active = document.activeElement as HTMLElement | null
  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault()
      last.focus()
    }
  } else if (!active || active === last || !container.contains(active)) {
    event.preventDefault()
    first.focus()
  }
}

function onExpandedSandboxKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (lightboxImage.value) {
      event.preventDefault()
      closeLightboxImage()
      return
    }
    if (expandedSandboxUi.value) {
      event.preventDefault()
      closeExpandedSandboxUi()
    }
    return
  }
  if (event.key === 'Tab') {
    if (lightboxImage.value) {
      trapOverlayFocus(event, lightboxDialogRef.value)
    } else if (expandedSandboxUi.value) {
      trapOverlayFocus(event, expandedDialogRef.value)
    }
  }
}

watch(expandedSandboxUi, (nextVal, prevVal) => {
  if (!hasWindow()) return
  if (nextVal && !prevVal) {
    prevExpandedFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    void nextTick(() => expandedCloseBtnRef.value?.focus())
  } else if (!nextVal && prevVal) {
    const target = prevExpandedFocus
    prevExpandedFocus = null
    if (target && typeof target.focus === 'function') {
      void nextTick(() => target.focus())
    }
  }
})

watch(lightboxImage, (nextVal, prevVal) => {
  if (!hasWindow()) return
  if (nextVal && !prevVal) {
    prevLightboxFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    void nextTick(() => lightboxCloseBtnRef.value?.focus())
  } else if (!nextVal && prevVal) {
    const target = prevLightboxFocus
    prevLightboxFocus = null
    if (target && typeof target.focus === 'function') {
      void nextTick(() => target.focus())
    }
  }
})

watch(
  () => Boolean(expandedSandboxUi.value || lightboxImage.value),
  (hasOverlay) => {
    if (!hasWindow()) return
    if (hasOverlay) {
      window.addEventListener('keydown', onExpandedSandboxKeydown)
    } else {
      window.removeEventListener('keydown', onExpandedSandboxKeydown)
    }
  }
)

onBeforeUnmount(() => {
  if (hasWindow()) {
    window.removeEventListener('keydown', onExpandedSandboxKeydown)
  }
})

const codePreviewLabels = computed(() => ({
  ...unref(markdownLabels),
  inlineCodePreview: false,
  runnableCode: true,
  onCodePreview: (preview: StreamMarkdownCodePreview) => emit('code-preview', preview),
  onCodeRun: (payload: CodeRunPayload) => emit('code-run', payload)
}))

const { errorDisplay, activateErrorAction } = useTurnError()
const turnFooterMetrics = computed(() => toTurnMetrics(props.message.meta, t))
const turnFooter = computed(() =>
  props.message.status === 'complete'
    ? {
        content: props.message.content,
        metrics: turnFooterMetrics.value,
        sessionMetrics: props.sessionMetrics,
        resting: props.resting,
        regenerable: props.latest && !props.streaming,
        speakState: props.speakState,
        branchable: props.branchable,
        branching: props.branching,
        showMetrics: props.showMetrics,
        labels: {
          ...footerLabels.value,
          cache: t('home.workspace.activity.cache', {
            tokens: formatTokenCount(props.message.meta?.cacheReadTokens ?? 0)
          }),
          cacheTitle: t('home.workspace.activity.cacheTitle', {
            tokens: props.message.meta?.cacheReadTokens ?? 0
          })
        }
      }
    : undefined
)

const parsedUserQuote = computed(() =>
  props.message.role === 'user' ? parseQuotedUserMessage(props.message.content) : null
)

const userQuoteChunk = computed<ContextChunk | null>(() => {
  const parsed = parsedUserQuote.value
  if (!parsed) return null
  const isZh = String(locale?.value ?? '')
    .toLowerCase()
    .startsWith('zh')
  return {
    id: `user-quote-${props.message.id}`,
    title: t('home.quote'),
    body: parsed.quoteText,
    chars: isZh ? `${parsed.charCount} 字` : `${parsed.charCount} chars`,
    ...(parsed.sourceName
      ? {
          source: {
            name: parsed.sourcePath || parsed.sourceName,
            ...(parsed.badge ? { badge: parsed.badge, tone: 'neutral' as const } : {})
          }
        }
      : {})
  }
})

const handoffBoundary = computed(() =>
  props.message.role === 'assistant' ? describeProviderHandoffChip(props.message.meta, t) : null
)

function copyReply(text: string): void {
  void navigator.clipboard.writeText(text).catch((err) => {
    void err
  })
}

function mcpToolFaceCheck(part: AiToolCallPart): boolean {
  return isMcpFailureToolPart(part, props.message.parts, t)
}

function mcpFailureOf(part: AiToolCallPart): McpToolFailurePresentation | undefined {
  if (part.status !== 'error') return undefined
  const rawPart = props.message.parts?.find(
    (entry) => entry.type === 'tool-call' && entry.id === part.id
  )
  const rawError = rawPart && 'error' in rawPart ? rawPart.error : undefined
  return describeMcpToolFailurePresentation(rawError, part.error, t)
}
</script>

<template>
  <div
    class="HomePage-Message"
    :class="[message.role, { 'HomePage-Message--enter': entering }]"
    :data-message-id="message.id"
    :aria-busy="message.status === 'streaming'"
  >
    <template v-if="message.role === 'user'">
      <!-- A voice message: its recording, then its transcript as the bubble. -->
      <TxVoiceClip
        v-if="message.voice"
        class="HomePage-MsgVoice"
        :src="message.voice.url"
        :duration-ms="message.voice.durationMs"
        :play-label="t('home.voiceClip.play')"
        :pause-label="t('home.voiceClip.pause')"
        :seek-label="t('home.voiceClip.seek')"
        :unavailable-label="t('home.voiceClip.unavailable')"
      />
      <TxAttachmentTray
        v-if="message.attachments?.length"
        class="HomePage-MsgAttachments"
        :attachments="message.attachments"
        :preview-title="t('home.attachPreview')"
        :previous-label="t('home.attachPrevious')"
        :next-label="t('home.attachNext')"
        :previous-text="t('home.attachPreviousText')"
        :next-text="t('home.attachNextText')"
        :close-label="t('common.close')"
        :zoom-in-label="t('home.attachViewer.zoomIn')"
        :zoom-out-label="t('home.attachViewer.zoomOut')"
        :reset-label="t('home.attachViewer.reset')"
        :failed-text="t('home.attachViewer.failed')"
        :open-label-formatter="attachOpenLabel"
        :preview-props="attachPreviewProps"
      />
      <div class="HomePage-UserBubble" :class="{ 'is-quoted': Boolean(userQuoteChunk) }">
        <template v-if="userQuoteChunk && parsedUserQuote">
          <TxContextChunk
            class="HomePage-UserQuoteChunk"
            :chunk="userQuoteChunk"
            :appear="false"
            :chip-delay="0"
            data-testid="home-user-quote-chunk"
          />
          <div v-if="parsedUserQuote.prompt" class="HomePage-UserBubblePrompt">
            {{ parsedUserQuote.prompt }}
          </div>
        </template>
        <template v-else>{{ message.content }}</template>
      </div>
      <div class="HomePage-MsgActionsSlot">
        <div class="HomePage-MsgActionsSlotInner">
          <TxMessageActions
            class="HomePage-MsgActions"
            :appear="false"
            :copy-text="message.content"
            :copy-label="t('home.copy')"
            :copied-label="t('home.copied')"
          />
        </div>
      </div>
    </template>

    <template v-else>
      <div
        v-if="handoffBoundary"
        class="HomeMessageRow-HandoffBoundary"
        role="separator"
        :aria-label="handoffBoundary.label"
        :title="handoffBoundary.title"
        :data-handoff-mode="handoffBoundary.mode"
        :data-handoff-kind="handoffBoundary.kind"
        data-testid="home-message-handoff-boundary"
      >
        <span class="HomeMessageRow-HandoffRule" aria-hidden="true" />
        <span class="HomeMessageRow-HandoffChip">
          <span
            :class="
              handoffBoundary.kind === 'cli_recovery'
                ? 'i-ri-refresh-line'
                : 'i-ri-arrow-left-right-line'
            "
            class="HomeMessageRow-HandoffIcon"
            aria-hidden="true"
          />
          <span class="HomeMessageRow-HandoffText">{{ handoffBoundary.label }}</span>
          <span
            v-if="handoffBoundary.modeBadge"
            class="HomeMessageRow-HandoffBadge"
            data-testid="home-message-handoff-mode"
          >
            {{ handoffBoundary.modeBadge }}
          </span>
        </span>
        <span class="HomeMessageRow-HandoffRule" aria-hidden="true" />
      </div>
      <!-- The host supplies domain data, localized labels and effect handlers only. -->
      <TxAiAssistantTurn
        :segments="segmentsOf(message)"
        :streaming="message.status === 'streaming'"
        :element-props="{
          class: 'HomePage-Reply',
          locale,
          reveal: 'blur',
          wordMs: 26,
          drainMs: 420,
          copyLabel: t('home.copy'),
          copiedLabel: t('home.copied'),
          runnable: true,
          onCodeRun: (payload: CodeRunPayload) => emit('code-run', payload),
          markdownProps: { ...codePreviewLabels, reveal: 'blur' },
          ...codePartProps
        }"
        :tool-call-props="{ class: 'HomePage-Tool', ...toolCallLabels }"
        :has-tool-face="mcpToolFaceCheck"
        :group-work="true"
        :working-started-at="message.createdAt"
        :working-duration-ms="message.meta?.latencyMs"
        :working-labels="workingLabels ? unref(workingLabels) : undefined"
        :chart-props="chartProps"
        :form-props="formProps"
        :widget-props="widgetProps"
        :widget-sandbox="useWidgetSandbox"
        :sandbox-ui-runtime="useIntelligenceUiSandbox"
        :sandbox-ui-handlers="sandboxUiHandlers"
        :sandbox-ui-labels="resolvedSandboxUiLabels"
        :submitted-forms="submittedForms"
        :form-drafts="formDrafts"
        :show-tool-payload="showToolPayload"
        :payload-label="t('home.toolPayload')"
        :waiting="isAwaitingFirstToken(message)"
        :thinking-verb="thinkingVerb"
        :thinking-label="thinkingLabel"
        :compacting="compacting"
        :compacting-label="t('home.compacting')"
        :steer-label="t('home.workspace.queue.steerInjected')"
        :footer="turnFooter"
        :error="message.status === 'failed' ? errorDisplay(message.error, latest) : undefined"
        @form-submit="submitForm"
        @openui-action="handleOpenUIAction"
        @openui-ask-fix="onOpenUiAskFix"
        @sandbox-ui-expand="onSandboxUiExpand"
        @sandbox-ui-dock-canvas="onSandboxUiDockCanvas"
        @sandbox-ui-detach="onSandboxUiDetach"
        @sandbox-ui-pin-corebox="onSandboxUiPinCorebox"
        @sandbox-ui-export-artifact="onSandboxUiExportArtifact"
        @sandbox-ui-ask-fix="onSandboxUiAskFix"
        @sandbox-ui-image-click="onSandboxUiImageClick"
        @form-change="(part, values) => formDrafts.set(part.id, values)"
        @payload="payloadFor = $event"
        @copy="copyReply"
        @regenerate="emit('regenerate')"
        @speak="emit('speak')"
        @branch="emit('branch')"
        @retry="emit('retry')"
        @error-action="activateErrorAction(message.error)"
      >
        <template #tool="{ segment }">
          <div
            v-if="mcpFailureOf(segment.part)"
            class="HomeMessageRow-McpToolFailure"
            :class="`is-${mcpFailureOf(segment.part)?.reason}`"
            :data-mcp-failure-reason="mcpFailureOf(segment.part)?.reason"
            data-testid="home-message-mcp-tool-failure"
          >
            <TxToolCallCard
              class="HomePage-Tool"
              v-bind="{ ...toolCallLabels }"
              :tool-call="segment.part"
              :default-expanded="true"
            />
            <div
              class="HomeMessageRow-McpFailureNote"
              role="note"
              data-testid="home-message-mcp-failure-hint"
            >
              <span class="HomeMessageRow-McpFailureBadge">
                {{ mcpFailureOf(segment.part)?.badge }}
              </span>
              <span class="HomeMessageRow-McpFailureHint">
                {{ mcpFailureOf(segment.part)?.hint }}
              </span>
            </div>
          </div>
        </template>
      </TxAiAssistantTurn>

      <!-- Expanded canvas preview modal for TuffIntelligenceUI (`@sandbox-ui-expand`) -->
      <Teleport to="body">
        <div
          v-if="expandedSandboxUi && TxAiSandboxUI"
          class="HomeMessageRow-SandboxExpandedBackdrop"
          role="dialog"
          aria-modal="true"
          :aria-label="expandedSandboxUi.title || t('home.sandboxUi.untitled')"
          data-testid="home-message-sandbox-ui-expanded"
          @click.self="closeExpandedSandboxUi"
        >
          <div ref="expandedDialogRef" class="HomeMessageRow-SandboxExpandedDialog">
            <div class="HomeMessageRow-SandboxExpandedHeader">
              <span class="HomeMessageRow-SandboxExpandedTitle">
                {{ expandedSandboxUi.title || t('home.sandboxUi.untitled') }}
              </span>
              <button
                ref="expandedCloseBtnRef"
                type="button"
                class="HomeMessageRow-SandboxExpandedClose"
                data-testid="home-message-sandbox-ui-expanded-close"
                :aria-label="t('home.sandboxUi.close')"
                :title="t('home.sandboxUi.close')"
                @click="closeExpandedSandboxUi"
              >
                <span class="i-ri-close-line" aria-hidden="true" />
              </button>
            </div>
            <div class="HomeMessageRow-SandboxExpandedBody">
              <TxAiSandboxUI
                :spec="expandedSandboxUi.spec"
                :title="expandedSandboxUi.title"
                mode="canvas"
                :runtime="useIntelligenceUiSandbox"
                :handlers="expandedSandboxUiHandlers"
                :labels="resolvedSandboxUiLabels"
                @ask-fix="onSandboxUiAskFix"
                @image-click="onSandboxUiImageClick"
              />
            </div>
          </div>
        </div>
      </Teleport>

      <!-- Image click-to-lightbox modal for TuffIntelligenceUI (`@sandbox-ui-image-click`) -->
      <Teleport to="body">
        <div
          v-if="lightboxImage"
          class="HomeMessageRow-SandboxLightboxBackdrop"
          role="dialog"
          aria-modal="true"
          :aria-label="lightboxImage.alt || t('home.sandboxUi.imagePreview')"
          data-testid="home-message-sandbox-ui-lightbox"
          @click.self="closeLightboxImage"
        >
          <div ref="lightboxDialogRef" class="HomeMessageRow-SandboxLightboxDialog">
            <button
              ref="lightboxCloseBtnRef"
              type="button"
              class="HomeMessageRow-SandboxLightboxClose"
              data-testid="home-message-sandbox-ui-lightbox-close"
              :aria-label="t('home.sandboxUi.close')"
              :title="t('home.sandboxUi.close')"
              @click="closeLightboxImage"
            >
              <span class="i-ri-close-line" aria-hidden="true" />
            </button>
            <img
              class="HomeMessageRow-SandboxLightboxImg"
              :src="lightboxImage.src"
              :alt="lightboxImage.alt || t('home.sandboxUi.imagePreview')"
            />
            <p v-if="lightboxImage.alt" class="HomeMessageRow-SandboxLightboxCaption">
              {{ lightboxImage.alt }}
            </p>
          </div>
        </div>
      </Teleport>
    </template>

    <!-- Inline annotation composer opened when the reader chooses "Comment" on a highlighted span -->
    <div
      v-if="activePendingAnnotation"
      class="HomeMessageRow-AnnotationEditor"
      data-testid="home-message-annotation-editor"
    >
      <blockquote class="HomeMessageRow-AnnotationQuote">
        {{ activePendingAnnotation.quote }}
      </blockquote>
      <input
        ref="annotationInputRef"
        v-model="annotationNoteDraft"
        type="text"
        class="HomeMessageRow-AnnotationInput"
        data-testid="home-message-annotation-input"
        :placeholder="annotationNotePlaceholder"
        :aria-label="annotationNotePlaceholder"
        @keydown="handleAnnotationInputKeydown"
      />
      <div class="HomeMessageRow-AnnotationEditorActions">
        <button
          type="button"
          class="HomeMessageRow-AnnotationBtn is-primary"
          data-testid="home-message-annotation-save"
          @click="handleSavePendingAnnotation"
        >
          <span class="i-ri-bookmark-line" aria-hidden="true" />
          <span>{{ saveNoteLabel }}</span>
        </button>
        <button
          type="button"
          class="HomeMessageRow-AnnotationBtn"
          data-testid="home-message-annotation-ask"
          @click="handleAskPendingAnnotation"
        >
          <span class="i-ri-sparkling-line" aria-hidden="true" />
          <span>{{ askAiLabel }}</span>
        </button>
        <button
          type="button"
          class="HomeMessageRow-AnnotationBtn is-ghost"
          data-testid="home-message-annotation-cancel"
          @click="cancelPendingAnnotation"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <!-- Saved inline annotation chips attached to this message row -->
    <div
      v-if="resolvedAnnotations.length > 0"
      class="HomeMessageRow-Annotations"
      data-testid="home-message-annotations"
    >
      <div class="HomeMessageRow-AnnotationChipList">
        <div
          v-for="annotation in resolvedAnnotations"
          :key="annotation.id"
          class="HomeMessageRow-AnnotationChip"
          data-testid="home-message-annotation-chip"
          :data-annotation-id="annotation.id"
        >
          <div class="HomeMessageRow-AnnotationChipBody">
            <span class="HomeMessageRow-AnnotationChipQuote">“{{ annotation.quote }}”</span>
            <span v-if="annotation.note" class="HomeMessageRow-AnnotationChipNote">
              {{ annotation.note }}
            </span>
          </div>
          <div class="HomeMessageRow-AnnotationChipActions">
            <button
              type="button"
              class="HomeMessageRow-AnnotationIconBtn"
              data-testid="home-message-annotation-chip-ask"
              :title="askAiLabel"
              :aria-label="askAiLabel"
              @click="handleAskSavedAnnotation(annotation)"
            >
              <span class="i-ri-sparkling-line" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="HomeMessageRow-AnnotationIconBtn"
              data-testid="home-message-annotation-chip-remove"
              :title="t('common.remove')"
              :aria-label="t('common.remove')"
              @click="handleRemoveSavedAnnotation(annotation.id)"
            >
              <span class="i-ri-close-line" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div class="HomeMessageRow-AnnotationBatchBar">
        <button
          type="button"
          class="HomeMessageRow-AnnotationBtn is-primary"
          data-testid="home-message-annotations-send-batch"
          @click="handleSendAnnotationsBatch"
        >
          <span class="i-ri-send-plane-2-line" aria-hidden="true" />
          <span>{{ sendBatchNotesLabel }}</span>
        </button>
        <button
          type="button"
          class="HomeMessageRow-AnnotationBtn is-ghost"
          data-testid="home-message-annotations-clear"
          @click="handleClearMessageAnnotations"
        >
          {{ t('common.clear') }}
        </button>
      </div>
    </div>
  </div>
</template>

<!-- Global on purpose: the page's send-lift ghost is typeset as this same bubble, so the landing
     swap to the real row is invisible. The class is namespaced; nothing else claims it. -->
<style lang="scss">
.HomePage-UserBubble {
  max-width: 78%;
  padding: 10px 14px;
  border-radius: var(--shell-radius-lg);
  background: var(--shell-surface-2);
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;

  &.is-quoted {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: min(320px, 100%);
    padding: 10px 11px 11px;
    white-space: normal;
  }
}

.HomePage-UserQuoteChunk {
  --tx-bui-surface: color-mix(in srgb, var(--shell-bg) 72%, var(--shell-surface));
  --tx-bui-inset: color-mix(in srgb, var(--shell-surface-2) 86%, var(--shell-bg));
  --tx-bui-hover: var(--shell-surface-2);
  --tx-bui-line: color-mix(in srgb, var(--shell-border) 88%, transparent);
  --tx-bui-ink: var(--shell-text-primary);
  --tx-bui-ink-2: var(--shell-text-secondary);
  --tx-bui-ink-3: var(--shell-text-muted);
  --tx-bui-radius-card: 10px;
  --tx-bui-shadow-card: 0 0 0 1px color-mix(in srgb, var(--shell-border) 92%, transparent);
  --tx-bui-shadow-btn: 0 0 0 1px color-mix(in srgb, var(--shell-border) 92%, transparent);
  width: 100%;

  .tx-bui-context-chunk__bar {
    padding: 7px 11px;
  }

  .tx-bui-context-chunk__body {
    margin: 8px 11px 9px;
    padding: 0;
    white-space: pre-wrap;
    display: -webkit-box;
    -webkit-line-clamp: 6;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .tx-bui-context-chunk__footer {
    padding: 0 11px 10px;
  }
}

.HomePage-UserBubblePrompt {
  padding: 0 3px;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.HomeMessageRow-SandboxExpandedBackdrop {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--shell-scrim, rgba(0, 0, 0, 0.45));
}

.HomeMessageRow-SandboxExpandedDialog {
  display: flex;
  flex-direction: column;
  width: min(1120px, 94vw);
  max-height: 90vh;
  border-radius: var(--shell-radius-lg, 14px);
  background: var(--shell-bg, var(--tx-bg-color, #ffffff));
  box-shadow:
    0 20px 60px rgba(0, 0, 0, 0.24),
    inset 0 0 0 1px var(--shell-border, var(--tx-border-color, #e5e5e5));
  overflow: hidden;
}

.HomeMessageRow-SandboxExpandedHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--shell-border, var(--tx-border-color, #e5e5e5));
  background: var(--shell-surface, var(--tx-bg-color-page, #f7f7f8));
}

.HomeMessageRow-SandboxExpandedTitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--shell-text-primary, var(--tx-text-color-primary));
  font-size: 13px;
  font-weight: 600;
}

.HomeMessageRow-SandboxExpandedClose {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm, 6px);
  background: transparent;
  color: var(--shell-text-secondary, var(--tx-text-color-secondary));
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2, var(--tx-fill-color-light));
    color: var(--shell-text-primary, var(--tx-text-color-primary));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring, var(--tx-color-primary));
    outline-offset: 1px;
  }
}

.HomeMessageRow-SandboxExpandedBody {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 16px;
}

.HomeMessageRow-SandboxLightboxBackdrop {
  position: fixed;
  inset: 0;
  z-index: 2300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--shell-scrim, rgba(0, 0, 0, 0.6));
}

.HomeMessageRow-SandboxLightboxDialog {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: min(92vw, 1080px);
  max-height: 90vh;
  padding: 16px;
  border-radius: var(--shell-radius-lg, 14px);
  background: var(--shell-bg, var(--tx-bg-color, #ffffff));
  box-shadow:
    0 20px 60px rgba(0, 0, 0, 0.32),
    inset 0 0 0 1px var(--shell-border, var(--tx-border-color, #e5e5e5));
}

.HomeMessageRow-SandboxLightboxClose {
  position: absolute;
  top: 10px;
  right: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm, 6px);
  background: var(--shell-surface, var(--tx-bg-color-page, #f7f7f8));
  color: var(--shell-text-secondary, var(--tx-text-color-secondary));
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2, var(--tx-fill-color-light));
    color: var(--shell-text-primary, var(--tx-text-color-primary));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring, var(--tx-color-primary));
    outline-offset: 1px;
  }
}

.HomeMessageRow-SandboxLightboxImg {
  display: block;
  max-width: 100%;
  max-height: calc(90vh - 84px);
  border-radius: var(--shell-radius-md, 10px);
  object-fit: contain;
}

.HomeMessageRow-SandboxLightboxCaption {
  margin: 0;
  color: var(--shell-text-secondary, var(--tx-text-color-secondary));
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
}
</style>

<style lang="scss" scoped>
.HomePage-Message {
  display: flex;
  flex-direction: column;
  gap: 10px;
  /* All arrival physics deform from the bottom edge — where hits land and
     where bubbles rise from. The motion itself runs on WAAPI springs. */
  transform-origin: 50% 100%;

  /* Holds a freshly appended row invisible for the frame between render and
     its spring taking over; the animation's own opacity replaces this. */
  &.HomePage-Message--enter {
    opacity: 0;
  }

  &.user {
    align-items: flex-end;
  }

  &.assistant {
    align-items: flex-start;
  }
}

/**
 * The stand-in that flies from the composer to the landing row. It is a message,
 * so it obeys the message rule: one layer under the composer, which means the
 * bubble rises out from behind the box instead of sliding across its face.
 */
.HomePage-FlightClone {
  z-index: var(--home-z-flight);
}

.HomePage-MsgAttachments {
  max-width: 78%;
}

.HomePage-MsgVoice {
  max-width: 78%;
}

.HomeMessageRow-HandoffBoundary {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  margin-bottom: 4px;
  color: var(--shell-text-muted);
}

.HomeMessageRow-HandoffRule {
  flex: 1;
  height: 1px;
  background: var(--shell-border);
}

.HomeMessageRow-HandoffChip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  max-width: 100%;
  padding: 2px 10px;
  border-radius: var(--shell-radius-pill, 999px);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  line-height: 1.4;
}

.HomeMessageRow-HandoffIcon {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--shell-text-muted);
}

.HomeMessageRow-HandoffText {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.HomeMessageRow-HandoffBadge {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: var(--shell-radius-pill, 999px);
  background: var(--shell-surface-2);
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  line-height: 1.35;
}

:deep(.HomePage-Tool),
:deep(.HomePage-Chain) {
  width: 100%;
}

/**
 * No fill on replies: in v2 the raised look comes from strokes, and body copy is not a
 * raised surface. The class now sits on TxStreamMarkdown — no `pre-wrap` here, markdown
 * owns its own whitespace; colour and size align the markdown body with the shell.
 */
:deep(.HomePage-Reply) {
  width: 100%;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  word-break: break-word;
}

.HomePage-MsgActions {
  margin-top: 0;
  padding-top: 16px;
}

// Same treatment for the user bubble's own copy button.
.HomePage-MsgActionsSlot {
  display: grid;
  grid-template-rows: 0fr;
  /* Cancels the 10px row gap while folded; the inner padding restores it when open. */
  margin-top: -10px;
  opacity: 0;
  pointer-events: none;
  transition:
    grid-template-rows 0.28s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.2s ease;

  &.is-open,
  &:focus-within {
    grid-template-rows: 1fr;
    opacity: 1;
    pointer-events: auto;
  }
}

.HomePage-Message:hover .HomePage-MsgActionsSlot {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}

.HomePage-MsgActionsSlotInner {
  min-height: 0;
  overflow: hidden;
}

.HomeMessageRow-AnnotationEditor,
.HomeMessageRow-Annotations {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;

  .HomePage-Message.user & {
    max-width: 78%;
  }
}

.HomeMessageRow-AnnotationEditor {
  padding: 10px 12px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-primary-border);
}

.HomeMessageRow-AnnotationQuote {
  margin: 0;
  padding-left: 8px;
  border-left: 2px solid var(--shell-primary);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.HomeMessageRow-AnnotationInput {
  width: 100%;
  box-sizing: border-box;
  height: 30px;
  padding: 0 9px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-sm);
  outline: none;

  &:focus {
    box-shadow: inset 0 0 0 1.5px var(--shell-primary);
  }

  &::placeholder {
    color: var(--shell-text-muted);
  }
}

.HomeMessageRow-AnnotationEditorActions,
.HomeMessageRow-AnnotationBatchBar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.HomeMessageRow-AnnotationBtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-regular);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: 500;
  cursor: pointer;

  &.is-primary {
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &.is-ghost {
    background: transparent;
    color: var(--shell-text-muted);

    &:hover {
      background: var(--shell-surface-2);
      color: var(--shell-text-regular);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.HomeMessageRow-AnnotationChipList {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.HomeMessageRow-AnnotationChip {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.HomeMessageRow-AnnotationChipBody {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.HomeMessageRow-AnnotationChipQuote {
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeMessageRow-AnnotationChipNote {
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  word-break: break-word;
}

.HomeMessageRow-AnnotationChipActions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.HomeMessageRow-AnnotationIconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 13px;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

@media (prefers-reduced-motion: reduce) {
  /* The watcher never marks rows under reduced motion; this guards a marked
     row against ever being stranded invisible if it does slip through. */
  .HomePage-Message.HomePage-Message--enter {
    opacity: 1;
  }
}

.HomeMessageRow-McpToolFailure {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.HomeMessageRow-McpFailureNote {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--shell-radius-md);
  background: color-mix(in srgb, var(--shell-danger, #ef4444) 8%, var(--shell-surface));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--shell-danger, #ef4444) 24%, transparent);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  line-height: 1.45;
}

.HomeMessageRow-McpFailureBadge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--shell-danger, #ef4444) 14%, transparent);
  color: var(--shell-danger, #ef4444);
  font-weight: 600;
}

.HomeMessageRow-McpFailureHint {
  min-width: 0;
  color: var(--shell-text-secondary);
}
</style>
