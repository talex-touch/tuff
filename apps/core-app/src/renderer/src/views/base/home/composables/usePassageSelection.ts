import type { SelectionActionItem, SelectionPayload } from '@talex-touch/tuffex/selection-actions'
import { useSelectionAnchor } from '@talex-touch/tuffex/selection-actions'
import { hasWindow } from '@talex-touch/utils/env'
import type { Ref } from 'vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

export const DEFAULT_ANNOTATION_BUCKET = '__draft__'
export const MAX_ANNOTATIONS_PER_CONVERSATION = 50
export const MAX_ANNOTATION_QUOTE_CHARS = 2000
export const MAX_ANNOTATION_NOTE_CHARS = 1000

export interface PassageAnnotation {
  readonly id: string
  readonly conversationId: string
  readonly messageId: string
  readonly quote: string
  readonly note: string
  readonly createdAt: number
}

export interface PendingPassageAnnotation {
  readonly conversationId: string
  readonly messageId: string
  readonly quote: string
  note: string
}

export interface PassageSelectionOptions {
  /** The scrolling transcript column: the subtree a text selection is scoped to. */
  body: Ref<HTMLElement | null>
  /** The floating bar itself; focusing it must not read as a deselection. */
  bar: Ref<unknown>
  /** The composer field a quoted passage lands in. */
  input: Ref<HTMLTextAreaElement | null>
  draft: Ref<string>
  /** Switching thread retracts the bar. */
  conversationId: Ref<string | null>
  autoGrow: () => void
  /** Optional hook invoked after "Ask AI about this" inserts formatted context into the composer. */
  onAskAi?: (formattedText: string) => void | Promise<void>
  /** Maximum saved annotations kept per conversation. Defaults to 50. */
  maxAnnotationsPerConversation?: number
}

type ComposerSink = (text: string, options?: { askNow?: boolean }) => void

const annotationsByConversation = ref<Record<string, PassageAnnotation[]>>({})
const pendingAnnotation = ref<PendingPassageAnnotation | null>(null)
let activeComposerSink: ComposerSink | null = null
let annotationCounter = 0

function normalizeBucket(conversationId?: string | null): string {
  const trimmed = typeof conversationId === 'string' ? conversationId.trim() : ''
  return trimmed || DEFAULT_ANNOTATION_BUCKET
}

function clampText(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`
}

export function formatQuoteBlock(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

export function formatAskAboutPassage(quote: string, note?: string): string {
  const block = formatQuoteBlock(quote)
  const trimmedNote = typeof note === 'string' ? note.trim() : ''
  if (!trimmedNote) return block
  return `${block}\n\n${trimmedNote}`
}

export function formatAnnotationBatchContext(annotations: readonly PassageAnnotation[]): string {
  if (annotations.length === 0) return ''
  if (annotations.length === 1) {
    const item = annotations[0]!
    const block = formatQuoteBlock(item.quote)
    return item.note.trim() ? `${block}\nNote: ${item.note.trim()}` : block
  }

  return annotations
    .map((item, index) => {
      const block = formatQuoteBlock(item.quote)
      const noteLine = item.note.trim() ? `\nNote: ${item.note.trim()}` : ''
      return `${index + 1}.\n${block}${noteLine}`
    })
    .join('\n\n')
}

function closestMessageId(node: Node | null | undefined): string | null {
  if (!node) return null
  const element = node instanceof Element ? node : node.parentElement
  const messageEl = element?.closest<HTMLElement>('[data-message-id]')
  const id = messageEl?.getAttribute('data-message-id')?.trim()
  return id || null
}

/**
 * Resolves the owning `[data-message-id]` for a highlighted transcript passage,
 * inspecting the cloned range first and falling back to the live DOM selection.
 */
export function resolveSelectionMessageId(selection: SelectionPayload): string | null {
  if (selection.range) {
    const startId = closestMessageId(selection.range.startContainer)
    const endId = closestMessageId(selection.range.endContainer)
    if (startId && endId) {
      return startId === endId ? startId : null
    }
    if (startId || endId) {
      return null
    }
    return closestMessageId(selection.range.commonAncestorContainer)
  }

  if (hasWindow() && typeof window.getSelection === 'function') {
    const live = window.getSelection()
    const anchorId = closestMessageId(live?.anchorNode)
    const focusId = closestMessageId(live?.focusNode)
    if (anchorId && focusId) {
      return anchorId === focusId ? anchorId : null
    }
    return null
  }
  return null
}

let activeMaxAnnotationsPerConversation = MAX_ANNOTATIONS_PER_CONVERSATION

export function resetPassageAnnotations(): void {
  annotationsByConversation.value = {}
  pendingAnnotation.value = null
  activeComposerSink = null
  annotationCounter = 0
  activeMaxAnnotationsPerConversation = MAX_ANNOTATIONS_PER_CONVERSATION
}

export function getAnnotationsForConversation(conversationId?: string | null): PassageAnnotation[] {
  const bucket = normalizeBucket(conversationId)
  return annotationsByConversation.value[bucket] ?? []
}

export function getAnnotationsForMessage(
  messageId: string,
  conversationId?: string | null
): PassageAnnotation[] {
  if (!messageId) return []
  if (conversationId !== undefined) {
    return getAnnotationsForConversation(conversationId).filter(
      (item) => item.messageId === messageId
    )
  }
  const results: PassageAnnotation[] = []
  for (const list of Object.values(annotationsByConversation.value)) {
    for (const item of list) {
      if (item.messageId === messageId) results.push(item)
    }
  }
  return results
}

export function addPassageAnnotation(
  input: {
    conversationId?: string | null
    messageId: string
    quote: string
    note?: string
  },
  maxPerConversation: number = activeMaxAnnotationsPerConversation
): PassageAnnotation | null {
  const messageId = input.messageId.trim()
  const quote = clampText(input.quote, MAX_ANNOTATION_QUOTE_CHARS)
  if (!messageId || !quote) return null

  const conversationId = normalizeBucket(input.conversationId)
  const note = clampText(input.note ?? '', MAX_ANNOTATION_NOTE_CHARS)
  const annotation: PassageAnnotation = {
    id: `ann-${Date.now()}-${++annotationCounter}`,
    conversationId,
    messageId,
    quote,
    note,
    createdAt: Date.now()
  }

  const limit = Math.max(1, Math.floor(maxPerConversation))
  const existing = annotationsByConversation.value[conversationId] ?? []
  const nextList = [...existing, annotation].slice(-limit)
  annotationsByConversation.value = {
    ...annotationsByConversation.value,
    [conversationId]: nextList
  }

  return annotation
}

export function updatePassageAnnotationNote(annotationId: string, note: string): boolean {
  const clamped = clampText(note, MAX_ANNOTATION_NOTE_CHARS)
  for (const [bucket, list] of Object.entries(annotationsByConversation.value)) {
    const index = list.findIndex((item) => item.id === annotationId)
    if (index < 0) continue
    const updated: PassageAnnotation = { ...list[index]!, note: clamped }
    const nextList = [...list]
    nextList[index] = updated
    annotationsByConversation.value = {
      ...annotationsByConversation.value,
      [bucket]: nextList
    }
    return true
  }
  return false
}

export function removePassageAnnotation(annotationId: string): boolean {
  for (const [bucket, list] of Object.entries(annotationsByConversation.value)) {
    const nextList = list.filter((item) => item.id !== annotationId)
    if (nextList.length === list.length) continue
    const nextMap = { ...annotationsByConversation.value }
    if (nextList.length === 0) {
      delete nextMap[bucket]
    } else {
      nextMap[bucket] = nextList
    }
    annotationsByConversation.value = nextMap
    return true
  }
  return false
}

export function clearMessageAnnotations(messageId: string, conversationId?: string | null): void {
  if (!messageId) return
  const nextMap: Record<string, PassageAnnotation[]> = {}
  const targetBucket = conversationId !== undefined ? normalizeBucket(conversationId) : null
  let changed = false

  for (const [bucket, list] of Object.entries(annotationsByConversation.value)) {
    if (targetBucket !== null && bucket !== targetBucket) {
      nextMap[bucket] = list
      continue
    }
    const filtered = list.filter((item) => item.messageId !== messageId)
    if (filtered.length !== list.length) changed = true
    if (filtered.length > 0) nextMap[bucket] = filtered
  }

  if (changed) {
    annotationsByConversation.value = nextMap
  }
}

export function clearConversationAnnotations(conversationId: string | null): void {
  const bucket = normalizeBucket(conversationId)
  if (!annotationsByConversation.value[bucket]) return
  const nextMap = { ...annotationsByConversation.value }
  delete nextMap[bucket]
  annotationsByConversation.value = nextMap
}

export function beginPendingAnnotation(input: {
  conversationId?: string | null
  messageId: string
  quote: string
  note?: string
}): PendingPassageAnnotation | null {
  const messageId = input.messageId.trim()
  const quote = clampText(input.quote, MAX_ANNOTATION_QUOTE_CHARS)
  if (!messageId || !quote) return null

  const draft: PendingPassageAnnotation = {
    conversationId: normalizeBucket(input.conversationId),
    messageId,
    quote,
    note: clampText(input.note ?? '', MAX_ANNOTATION_NOTE_CHARS)
  }
  pendingAnnotation.value = draft
  return draft
}

export function cancelPendingAnnotation(): void {
  pendingAnnotation.value = null
}

export function savePendingAnnotation(
  noteOverride?: string,
  maxPerConversation: number = activeMaxAnnotationsPerConversation
): PassageAnnotation | null {
  const current = pendingAnnotation.value
  if (!current) return null
  const saved = addPassageAnnotation(
    {
      conversationId: current.conversationId,
      messageId: current.messageId,
      quote: current.quote,
      note: noteOverride !== undefined ? noteOverride : current.note
    },
    maxPerConversation
  )
  pendingAnnotation.value = null
  return saved
}

export function askPendingAnnotation(noteOverride?: string): string | null {
  const current = pendingAnnotation.value
  if (!current) return null
  const note = noteOverride !== undefined ? noteOverride : current.note
  const formatted = formatAskAboutPassage(current.quote, note)
  pendingAnnotation.value = null
  activeComposerSink?.(formatted, { askNow: true })
  return formatted
}

export function sendAnnotationToComposer(annotation: PassageAnnotation): string {
  const formatted = formatAskAboutPassage(annotation.quote, annotation.note)
  activeComposerSink?.(formatted, { askNow: true })
  return formatted
}

export function sendAnnotationsBatchToComposer(annotations: readonly PassageAnnotation[]): string {
  const formatted = formatAnnotationBatchContext(annotations)
  if (!formatted) return ''
  activeComposerSink?.(formatted, { askNow: false })
  return formatted
}

export function useMessageAnnotations(
  getMessageId: () => string,
  getConversationId?: () => string | null | undefined
) {
  const annotations = computed<PassageAnnotation[]>(() => {
    const messageId = getMessageId()
    const conversationId = getConversationId ? getConversationId() : undefined
    return getAnnotationsForMessage(messageId, conversationId)
  })

  const activePendingAnnotation = computed<PendingPassageAnnotation | null>(() => {
    const current = pendingAnnotation.value
    if (!current || current.messageId !== getMessageId()) return null
    if (getConversationId) {
      const convId = getConversationId()
      if (convId !== undefined && normalizeBucket(convId) !== current.conversationId) {
        return null
      }
    }
    return current
  })

  return {
    annotations,
    activePendingAnnotation,
    savePendingAnnotation,
    askPendingAnnotation,
    cancelPendingAnnotation,
    removePassageAnnotation,
    clearMessageAnnotations: () =>
      clearMessageAnnotations(getMessageId(), getConversationId ? getConversationId() : undefined),
    sendAnnotationToComposer,
    sendAnnotationsBatchToComposer
  }
}

function extractDomNode(value: unknown): Node | null {
  if (value instanceof Node) return value
  if (value && typeof value === 'object') {
    if ('$el' in value && value.$el instanceof Node) return value.$el
    if ('el' in value && value.el instanceof Node) return value.el
  }
  return null
}

/**
 * Highlighting a passage in the transcript raises a bar over it: copy it, quote it into the
 * composer, attach an inline annotation note to the message bubble, or ask AI about it directly.
 * The bar is about one passage in one thread, so it must not outlive either.
 */
export function usePassageSelection(options: PassageSelectionOptions) {
  const { t } = useI18n()
  const maxAnnotations = options.maxAnnotationsPerConversation ?? MAX_ANNOTATIONS_PER_CONVERSATION
  activeMaxAnnotationsPerConversation = maxAnnotations

  /**
   * A snapshot of what the reader highlighted inside the transcript. Scoped to the
   * scrolling column so a selection in the composer or the side panel never raises the bar,
   * and kept as a snapshot because focusing the bar collapses the live range.
   */
  const { selection: passageSelection, clear: clearPassageSelection } = useSelectionAnchor({
    root: options.body,
    ignore: () => {
      const node = extractDomNode(options.bar.value)
      return node instanceof Element ? [node] : []
    },
    minLength: 2
  })

  const passageActions = computed<SelectionActionItem[]>(() => [
    { id: 'copy', label: t('home.copy') },
    { id: 'quote', label: t('home.quote') },
    { id: 'annotate', label: t('home.sidePanel.selectionComment') },
    { id: 'ask-ai', label: t('home.sidePanel.selectionSend') }
  ])

  const conversationAnnotations = computed<PassageAnnotation[]>(() =>
    getAnnotationsForConversation(options.conversationId.value)
  )

  /** Drops the live highlight as well as the snapshot: the bar is gone, the mark should go too. */
  function dismissPassage(): void {
    clearPassageSelection()
    window.getSelection()?.removeAllRanges()
  }

  function appendToComposer(formatted: string, sinkOptions?: { askNow?: boolean }): void {
    const trimmed = formatted.trim()
    if (!trimmed) return
    const existing = options.draft.value.replace(/\s+$/, '')
    const suffix = sinkOptions?.askNow ? '' : '\n\n'
    options.draft.value = existing ? `${existing}\n\n${trimmed}${suffix}` : `${trimmed}${suffix}`
    void nextTick(() => {
      const input = options.input.value
      if (!input) return
      input.focus()
      input.selectionStart = input.value.length
      input.selectionEnd = input.value.length
      options.autoGrow()
    })
    if (sinkOptions?.askNow && options.onAskAi) {
      void options.onAskAi(trimmed)
    }
  }

  /** Quotes the passage into the composer as a blockquote, leaving the caret after it. */
  function quotePassage(text: string): void {
    appendToComposer(formatQuoteBlock(text))
  }

  function askAboutPassage(text: string, note?: string): void {
    appendToComposer(formatAskAboutPassage(text, note), { askNow: true })
  }

  async function runPassageAction(payload: {
    id: string
    selection: SelectionPayload
  }): Promise<void> {
    if (payload.id === 'copy') {
      try {
        await navigator.clipboard.writeText(payload.selection.text)
      } catch {
        // A denied clipboard is not worth an error state in the transcript.
      }
    } else if (payload.id === 'quote') {
      quotePassage(payload.selection.text)
    } else if (payload.id === 'ask-ai') {
      askAboutPassage(payload.selection.text)
    } else if (payload.id === 'annotate') {
      const messageId = resolveSelectionMessageId(payload.selection)
      if (messageId) {
        beginPendingAnnotation({
          conversationId: options.conversationId.value,
          messageId,
          quote: payload.selection.text
        })
      } else {
        quotePassage(payload.selection.text)
      }
    }
    dismissPassage()
  }

  function runPassageSubmit(payload: { prompt: string; selection: SelectionPayload }): void {
    const messageId = resolveSelectionMessageId(payload.selection)
    if (messageId) {
      addPassageAnnotation(
        {
          conversationId: options.conversationId.value,
          messageId,
          quote: payload.selection.text,
          note: payload.prompt
        },
        maxAnnotations
      )
    }
    askAboutPassage(payload.selection.text, payload.prompt)
    dismissPassage()
  }

  function sendAllConversationAnnotations(): string {
    const all = conversationAnnotations.value
    if (all.length === 0) return ''
    const formatted = formatAnnotationBatchContext(all)
    appendToComposer(formatted)
    return formatted
  }

  /**
   * The bar is about one passage in one thread, so it must not outlive either:
   * a click anywhere outside the highlight retracts it, and switching
   * conversation retracts it outright. Without this it stayed pinned over the
   * new thread's messages, still holding a snapshot of text that is no longer
   * on screen.
   *
   * `pointerdown`, not `click`: pressing a message's own action button would
   * otherwise collapse the highlight first and the click would land on nothing.
   */
  function onDocumentPointerDown(event: PointerEvent): void {
    if (!passageSelection.value) return
    const target = event.target
    if (!(target instanceof Node)) return
    const barNode = extractDomNode(options.bar.value)
    if (barNode?.contains(target)) return

    // Any press outside the floating bar retracts the previous passage highlight.
    // If the reader starts a new drag, selectionchange will resolve the fresh range.
    dismissPassage()
  }

  function onWindowBlur(): void {
    if (passageSelection.value) {
      dismissPassage()
    }
  }

  function onDocumentKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      if (passageSelection.value) {
        dismissPassage()
      } else if (pendingAnnotation.value) {
        cancelPendingAnnotation()
      }
    }
  }

  function onSelectionChange(): void {
    if (!passageSelection.value) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.toString().trim()) {
      clearPassageSelection()
    }
  }

  onMounted(() => {
    activeComposerSink = appendToComposer
    document.addEventListener('pointerdown', onDocumentPointerDown, true)
    document.addEventListener('keydown', onDocumentKeyDown)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('blur', onWindowBlur)
  })
  onBeforeUnmount(() => {
    if (activeComposerSink === appendToComposer) {
      activeComposerSink = null
    }
    document.removeEventListener('pointerdown', onDocumentPointerDown, true)
    document.removeEventListener('keydown', onDocumentKeyDown)
    document.removeEventListener('selectionchange', onSelectionChange)
    window.removeEventListener('blur', onWindowBlur)
  })
  watch(options.conversationId, () => {
    dismissPassage()
    cancelPendingAnnotation()
  })

  return {
    passageSelection,
    passageActions,
    runPassageAction,
    runPassageSubmit,
    pendingAnnotation,
    conversationAnnotations,
    savePendingAnnotation: (note?: string) => savePendingAnnotation(note, maxAnnotations),
    askPendingAnnotation,
    cancelPendingAnnotation,
    sendAllConversationAnnotations
  }
}
