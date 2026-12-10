import TxApprovalCard from '@tuffex-ai-src/approval-card/src/TxApprovalCard.vue'
import TxAttachmentChip from '@tuffex-ai-src/attachment-tray/src/TxAttachmentChip.vue'
import TxAttachmentTray from '@tuffex-ai-src/attachment-tray/src/TxAttachmentTray.vue'
import TxChainOfThought from '@tuffex-ai-src/chain-of-thought/src/TxChainOfThought.vue'
import TxChoiceCard from '@tuffex-ai-src/choice-card/src/TxChoiceCard.vue'
import TxCodeStream from '@tuffex-ai-src/code-stream/src/TxCodeStream.vue'
import TxContextCards from '@tuffex-ai-src/context-cards/src/TxContextCards.vue'
import TxContextChunk from '@tuffex-ai-src/context-cards/src/TxContextChunk.vue'
import TxFineTuneCard from '@tuffex-ai-src/fine-tune-card/src/TxFineTuneCard.vue'
import TxInsightCards from '@tuffex-ai-src/insight-cards/src/TxInsightCards.vue'
import TxInsightMetric from '@tuffex-ai-src/insight-cards/src/TxInsightMetric.vue'
import TxMessageActions from '@tuffex-ai-src/message-actions/src/TxMessageActions.vue'
import TxPromptBar from '@tuffex-ai-src/prompt-bar/src/TxPromptBar.vue'
import TxReasoningDisclosure from '@tuffex-ai-src/reasoning-disclosure/src/TxReasoningDisclosure.vue'
import TxRecommendationCard from '@tuffex-ai-src/recommendation-card/src/TxRecommendationCard.vue'
import TxSources from '@tuffex-ai-src/sources/src/TxSources.vue'
import TxSuggestionChips from '@tuffex-ai-src/suggestion-chips/src/TxSuggestionChips.vue'
import TxTaskRows from '@tuffex-ai-src/task-rows/src/TxTaskRows.vue'
import TxToolCallCard from '@tuffex-ai-src/tool-call-card/src/TxToolCallCard.vue'
import TxDiffChips from '@tuffex-ai-src/tool-chips/src/TxDiffChips.vue'
import TxToolChips from '@tuffex-ai-src/tool-chips/src/TxToolChips.vue'
import TxToolConfirmation from '@tuffex-ai-src/tool-confirmation/src/TxToolConfirmation.vue'
import TxVoiceClip from '@tuffex-ai-src/voice-clip/src/TxVoiceClip.vue'
import { createTxCustomElement } from '../runtime/factory'
import { createWcInsightCardsAdapter, withCodeSlotFallback } from './ai-adapters'

// AI Suite tiers B & C: 19 modules (18 tier B + 1 tier C), 23 tags.

// 1. tx-approval-card (approval-card)
const approvalCardBundle = createTxCustomElement({
  tag: 'tx-approval-card',
  component: TxApprovalCard,
  props: {
    questions: 'json',
    modelValue: 'json',
    index: 'number',
    sent: 'boolean',
    open: 'boolean',
    autoAdvance: 'boolean',
    autoAdvanceDelay: 'number',
    dismissible: 'boolean',
    ariaLabel: 'string',
    sendLabel: 'string',
    nextQuestionLabel: 'string',
    nextLabel: 'string',
    prevLabel: 'string',
    dismissLabel: 'string',
    reopenLabel: 'string',
    sentLabel: 'string',
    startOverLabel: 'string',
    customPlaceholder: 'string',
    customLabel: 'string',
    pagerLabelFormatter: 'function',
    skippable: 'boolean',
    skipLabel: 'string',
  },
  propDefaults: { questions: [] },
  emits: ['update:modelValue', 'update:index', 'update:sent', 'update:open', 'answer', 'submit', 'skip', 'dismiss', 'reopen'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'index', event: 'update:index' },
    { prop: 'sent', event: 'update:sent' },
    { prop: 'open', event: 'update:open' },
  ],
  slots: ['question', 'sent', 'footer-extra'],
  teleportSlots: true,
  exposeMethods: ['next', 'prev', 'goTo', 'submit', 'reset'],
})
export const TxApprovalCardElement = approvalCardBundle.ElementClass
export const defineTxApprovalCard = approvalCardBundle.define

// 2. tx-attachment-tray (attachment-tray)
const attachmentTrayBundle = createTxCustomElement({
  tag: 'tx-attachment-tray',
  component: TxAttachmentTray,
  props: {
    attachments: 'json',
    removable: 'boolean',
    previewTitle: 'string',
    previousLabel: 'string',
    nextLabel: 'string',
    previousText: 'string',
    nextText: 'string',
    closeLabel: 'string',
    zoomInLabel: 'string',
    zoomOutLabel: 'string',
    resetLabel: 'string',
    failedText: 'string',
    removeLabel: 'string',
    cancelLabel: 'string',
    sizeFormatter: 'function',
    openLabelFormatter: 'function',
    previewProps: 'json',
  },
  propDefaults: { attachments: [] },
  emits: ['remove', 'cancel', 'open', 'action'],
})
export const TxAttachmentTrayElement = attachmentTrayBundle.ElementClass
export const defineTxAttachmentTray = attachmentTrayBundle.define

// 3. tx-attachment-chip (attachment-tray companion)
const attachmentChipBundle = createTxCustomElement({
  tag: 'tx-attachment-chip',
  component: TxAttachmentChip,
  props: {
    attachment: 'json',
    removable: 'boolean',
    removeLabel: 'string',
    cancelLabel: 'string',
    sizeFormatter: 'function',
  },
  propDefaults: { attachment: { kind: 'file', id: '', name: '' } },
  emits: ['remove', 'cancel', 'open'],
})
export const TxAttachmentChipElement = attachmentChipBundle.ElementClass
export const defineTxAttachmentChip = attachmentChipBundle.define

// 4. tx-chain-of-thought (chain-of-thought)
const chainOfThoughtBundle = createTxCustomElement({
  tag: 'tx-chain-of-thought',
  component: TxChainOfThought,
  props: {
    steps: 'json',
    streaming: 'boolean',
    defaultOpen: 'boolean',
    label: 'string',
    userOpen: 'boolean',
    collapseDelayMs: 'number',
    bullets: 'boolean',
  },
  propDefaults: { steps: [] },
  emits: ['toggle'],
})
export const TxChainOfThoughtElement = chainOfThoughtBundle.ElementClass
export const defineTxChainOfThought = chainOfThoughtBundle.define

// 5. tx-choice-card (choice-card)
const choiceCardBundle = createTxCustomElement({
  tag: 'tx-choice-card',
  component: TxChoiceCard,
  props: {
    steps: 'json',
    step: 'number',
    selected: 'string',
    loading: 'boolean',
    loadingRows: 'number',
    columns: 'number',
    appear: 'boolean',
    selectAdvanceDelay: 'number',
    prevLabel: 'string',
    nextLabel: 'string',
    stepLabel: 'function',
  },
  propDefaults: { steps: [] },
  emits: ['update:step', 'select'],
  model: { prop: 'step', event: 'update:step' },
  slots: ['header'],
  teleportSlots: true,
})
export const TxChoiceCardElement = choiceCardBundle.ElementClass
export const defineTxChoiceCard = choiceCardBundle.define

// 6. tx-code-stream (code-stream, tier C)
const codeStreamBundle = createTxCustomElement({
  tag: 'tx-code-stream',
  component: TxCodeStream,
  props: {
    code: 'string',
    lang: 'string',
    filename: 'string',
    langLabel: 'string',
    diff: 'json',
    diffToggle: 'boolean',
    defaultView: 'string',
    diffLabel: 'string',
    revealedLines: 'number',
    streaming: 'boolean',
    reveal: 'string',
    wordMs: 'number',
    maxLagMs: 'number',
    drainMs: 'number',
    pauseMs: 'number',
    reserve: 'boolean',
    paced: 'boolean',
    appear: 'boolean',
    caret: 'boolean',
    lineNumbers: 'boolean',
    theme: 'string',
    copyable: 'boolean',
    copyLabel: 'string',
    copiedLabel: 'string',
    runnable: 'boolean',
    runLabel: 'string',
    ranLabel: 'string',
    runTitle: 'string',
    previewable: 'boolean',
    autoPreview: 'boolean',
    previewScripts: 'boolean',
    previewLabel: 'string',
    codeLabel: 'string',
    frameLabelFormatter: 'function',
    minHeight: 'string-or-number',
  },
  propDefaults: { code: '' },
  transformProps: withCodeSlotFallback('code'),
  emits: ['copy', 'run', 'complete', 'state-change', 'done'],
  slots: ['header', 'actions', 'caret'],
  exposeMethods: ['state', 'replay', 'skip'],
})
export const TxCodeStreamElement = codeStreamBundle.ElementClass
export const defineTxCodeStream = codeStreamBundle.define

// 7. tx-context-cards (context-cards)
const contextCardsBundle = createTxCustomElement({
  tag: 'tx-context-cards',
  component: TxContextCards,
  props: {
    chunks: 'json',
    title: 'string',
    total: 'string-or-number',
    appear: 'boolean',
    staggerStep: 'number',
    chipDelay: 'number',
    chipStaggerStep: 'number',
  },
  propDefaults: { chunks: [] },
  emits: ['open'],
  slots: ['header', 'default', 'chunk', 'chunk-title', 'chunk-body', 'chunk-source'],
})
export const TxContextCardsElement = contextCardsBundle.ElementClass
export const defineTxContextCards = contextCardsBundle.define

// 8. tx-context-chunk (context-cards companion)
const contextChunkBundle = createTxCustomElement({
  tag: 'tx-context-chunk',
  component: TxContextChunk,
  props: {
    chunk: 'json',
    appear: 'boolean',
    enterDelay: 'number',
    chipDelay: 'number',
  },
  propDefaults: { chunk: { id: '', title: '' } },
  emits: ['open'],
  slots: ['title', 'body', 'source'],
})
export const TxContextChunkElement = contextChunkBundle.ElementClass
export const defineTxContextChunk = contextChunkBundle.define

// 9. tx-fine-tune-card (fine-tune-card)
const fineTuneCardBundle = createTxCustomElement({
  tag: 'tx-fine-tune-card',
  component: TxFineTuneCard,
  props: {
    values: 'json',
    defaults: 'json',
    edited: 'boolean',
    title: 'string',
    layoutLabel: 'string',
    layoutLabels: 'json',
    typeLabel: 'string',
    typeOptions: 'json',
    typePlaceholder: 'string',
    adjustLabel: 'string',
    editedLabel: 'string',
    fieldLabels: 'json',
    valueLabelFormatter: 'function',
    ranges: 'json',
    disabled: 'boolean',
  },
  propDefaults: {
    values: {
      layout: 'row',
      width: 320,
      height: 180,
      radius: 12,
      opacity: 100,
      type: null,
    },
  },
  emits: ['update:values', 'change'],
  model: { prop: 'values', event: 'update:values' },
})
export const TxFineTuneCardElement = fineTuneCardBundle.ElementClass
export const defineTxFineTuneCard = fineTuneCardBundle.define

// 10. tx-insight-cards (insight-cards)
const insightCardsBundle = createTxCustomElement({
  tag: 'tx-insight-cards',
  component: createWcInsightCardsAdapter(TxInsightCards),
  props: {
    pages: 'json',
    activeIndex: 'number',
    title: 'string',
    showCount: 'boolean',
    loop: 'boolean',
    previousLabel: 'string',
    nextLabel: 'string',
    renderPage: 'function',
  },
  propDefaults: { pages: [] },
  emits: ['update:activeIndex', 'change', 'followUp'],
  model: { prop: 'activeIndex', event: 'update:activeIndex' },
  slots: ['default', 'prose', 'follow-up'],
  exposeMethods: ['previous', 'next', 'goTo'],
})
export const TxInsightCardsElement = insightCardsBundle.ElementClass
export const defineTxInsightCards = insightCardsBundle.define

// 11. tx-insight-metric (insight-cards companion)
const insightMetricBundle = createTxCustomElement({
  tag: 'tx-insight-metric',
  component: TxInsightMetric,
  props: {
    label: 'string',
    color: 'string',
    value: 'number',
    delta: 'string',
    unit: 'string',
    precision: 'number',
    detail: 'string',
    tone: 'string',
    formatter: 'function',
  },
  propDefaults: { label: '' },
  slots: ['detail'],
})
export const TxInsightMetricElement = insightMetricBundle.ElementClass
export const defineTxInsightMetric = insightMetricBundle.define

// 12. tx-message-actions (message-actions)
const messageActionsBundle = createTxCustomElement({
  tag: 'tx-message-actions',
  component: TxMessageActions,
  props: {
    copyText: 'string',
    regenerable: 'boolean',
    speakable: 'boolean',
    speakState: 'string',
    appear: 'boolean',
    copyLabel: 'string',
    copiedLabel: 'string',
    regenerateLabel: 'string',
    label: 'string',
    speakLabel: 'string',
    stopSpeakLabel: 'string',
  },
  emits: ['copy', 'regenerate', 'speak'],
  slots: ['default'],
})
export const TxMessageActionsElement = messageActionsBundle.ElementClass
export const defineTxMessageActions = messageActionsBundle.define

// 13. tx-prompt-bar (prompt-bar)
const promptBarBundle = createTxCustomElement({
  tag: 'tx-prompt-bar',
  component: TxPromptBar,
  props: {
    modelValue: 'string',
    variant: 'string',
    placeholder: 'string',
    ariaLabel: 'string',
    disabled: 'boolean',
    submitting: 'boolean',
    sources: 'json',
    commands: 'json',
    attachments: 'json',
    models: 'json',
    model: 'string',
    dictatable: 'boolean',
    listening: 'boolean',
    listeningPlaceholder: 'string',
    minHeight: 'number',
    maxHeight: 'number',
    sendOnEnter: 'boolean',
    allowEmptySend: 'boolean',
    clearOnSend: 'boolean',
    sourcesHintText: 'string',
    commandsHintText: 'string',
    emptyTextFormatter: 'function',
    connectText: 'string',
    connectedText: 'string',
    sendLabel: 'string',
    attachLabel: 'string',
    modelLabel: 'string',
    startDictationLabel: 'string',
    stopDictationLabel: 'string',
    attachmentFallbackLabel: 'string',
    removeAttachmentLabelFormatter: 'function',
    surface: 'string',
    conversing: 'boolean',
    beamActive: 'boolean',
    voiceGlow: 'boolean',
    voiceLevel: 'number',
    trayPlacement: 'string',
    trayLabel: 'string',
    menuPlacement: 'string',
    contextUsage: 'json',
    runStatus: 'json',
    streaming: 'boolean',
    sendState: 'string',
    sendQueues: 'boolean',
    stopLabel: 'string',
    stopText: 'string',
    queueLabel: 'string',
    dictationState: 'string',
    dictationBlocked: 'boolean',
    dictationElapsedMs: 'number',
    dictationStatusText: 'string',
    dictationEscHint: 'string',
    readonlyWhileListening: 'boolean',
  },
  emits: [
    'update:modelValue',
    'update:model',
    'update:listening',
    'send',
    'stop',
    'dictationCancel',
    'attach',
    'attachmentRemove',
    'attachmentAdd',
    'sourceSelect',
    'commandSelect',
    'connectToggle',
    'paste',
    'focus',
    'blur',
  ],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'model', event: 'update:model' },
    { prop: 'listening', event: 'update:listening' },
  ],
  suppressNativeEvents: ['paste'],
  slots: ['source-icon', 'attachments', 'tray', 'status', 'voice-draft', 'voice-beam', 'toolbar-left', 'mode', 'model', 'actions'],
  teleportSlots: true,
  exposeMethods: ['focus', 'blur', 'launch', 'box', 'input', 'insert', 'closeMenus', 'menuOpen'],
})
export const TxPromptBarElement = promptBarBundle.ElementClass
export const defineTxPromptBar = promptBarBundle.define

// 14. tx-reasoning-disclosure (reasoning-disclosure)
const reasoningDisclosureBundle = createTxCustomElement({
  tag: 'tx-reasoning-disclosure',
  component: TxReasoningDisclosure,
  props: {
    text: 'string',
    streaming: 'boolean',
    durationMs: 'number',
    defaultOpen: 'boolean',
    label: 'string',
    thinkingLabel: 'string',
    durationFormatter: 'function',
  },
  emits: ['toggle'],
})
export const TxReasoningDisclosureElement = reasoningDisclosureBundle.ElementClass
export const defineTxReasoningDisclosure = reasoningDisclosureBundle.define

// 15. tx-recommendation-card (recommendation-card)
const recommendationCardBundle = createTxCustomElement({
  tag: 'tx-recommendation-card',
  component: TxRecommendationCard,
  props: {
    title: 'string',
    options: 'json',
    modelValue: 'string',
    open: 'boolean',
    accepted: 'boolean',
    alternativesLabel: 'string',
    otherOptionsLabel: 'string',
    acceptedLabel: 'string',
    acceptLabel: 'string',
  },
  propDefaults: { title: '', options: [] },
  emits: ['update:modelValue', 'update:open', 'update:accepted', 'accept', 'select'],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [
    { prop: 'open', event: 'update:open' },
    { prop: 'accepted', event: 'update:accepted' },
  ],
  slots: ['body', 'meter', 'footer-extra'],
  teleportSlots: true,
})
export const TxRecommendationCardElement = recommendationCardBundle.ElementClass
export const defineTxRecommendationCard = recommendationCardBundle.define

// 16. tx-sources (sources)
const sourcesBundle = createTxCustomElement({
  tag: 'tx-sources',
  component: TxSources,
  props: {
    sources: 'json',
    labelFormatter: 'function',
    defaultOpen: 'boolean',
    variant: 'string',
  },
  propDefaults: { sources: [] },
  emits: ['open'],
})
export const TxSourcesElement = sourcesBundle.ElementClass
export const defineTxSources = sourcesBundle.define

// 17. tx-suggestion-chips (suggestion-chips)
const suggestionChipsBundle = createTxCustomElement({
  tag: 'tx-suggestion-chips',
  component: TxSuggestionChips,
  props: {
    suggestions: 'json',
    layout: 'string',
  },
  propDefaults: { suggestions: [] },
  emits: ['select'],
})
export const TxSuggestionChipsElement = suggestionChipsBundle.ElementClass
export const defineTxSuggestionChips = suggestionChipsBundle.define

// 18. tx-task-rows (task-rows)
const taskRowsBundle = createTxCustomElement({
  tag: 'tx-task-rows',
  component: TxTaskRows,
  props: {
    rows: 'json',
    variant: 'string',
    defaultOpenIds: 'json',
    openIds: 'json',
    doneText: 'string',
    errorText: 'string',
    runningText: 'string',
    pendingText: 'string',
  },
  propDefaults: { rows: [] },
  emits: ['toggle', 'update:openIds'],
  model: { prop: 'openIds', event: 'update:openIds' },
  slots: ['badge', 'detail', 'trailing'],
})
export const TxTaskRowsElement = taskRowsBundle.ElementClass
export const defineTxTaskRows = taskRowsBundle.define

// 19. tx-tool-call-card (tool-call-card)
const toolCallCardBundle = createTxCustomElement({
  tag: 'tx-tool-call-card',
  component: TxToolCallCard,
  props: {
    toolCall: 'json',
    defaultExpanded: 'boolean',
    userOpen: 'boolean',
    autoExpandDelayMs: 'number',
    retryLabel: 'string',
    pendingLabel: 'string',
    runningLabel: 'string',
    doneLabel: 'string',
    errorLabel: 'string',
    inputLabel: 'string',
    emptyResultLabel: 'string',
    showRetry: 'boolean',
    linesToggleFormatter: 'function',
  },
  propDefaults: { toolCall: { type: 'tool-call', id: '', name: '', status: 'pending' } },
  emits: ['retry', 'toggle'],
  slots: ['icon', 'summary', 'result'],
})
export const TxToolCallCardElement = toolCallCardBundle.ElementClass
export const defineTxToolCallCard = toolCallCardBundle.define

// 20. tx-tool-chips (tool-chips)
const toolChipsBundle = createTxCustomElement({
  tag: 'tx-tool-chips',
  component: TxToolChips,
  props: {
    rows: 'json',
    diffs: 'json',
    summary: 'string',
    summaryFormatter: 'function',
    open: 'boolean',
    defaultOpen: 'boolean',
    expandedRows: 'json',
    defaultExpandedRows: 'json',
    moreCount: 'number',
    moreLabelFormatter: 'function',
  },
  propDefaults: { rows: [] },
  emits: ['update:open', 'update:expandedRows', 'toggle', 'rowClick', 'diffClick', 'more'],
  model: { prop: 'open', event: 'update:open' },
  models: [{ prop: 'expandedRows', event: 'update:expandedRows' }],
  slots: ['row-icon', 'chip', 'detail', 'diffs'],
  exposeMethods: ['expand', 'collapse', 'expandAll', 'collapseAll'],
})
export const TxToolChipsElement = toolChipsBundle.ElementClass
export const defineTxToolChips = toolChipsBundle.define

// 21. tx-diff-chips (tool-chips companion)
const diffChipsBundle = createTxCustomElement({
  tag: 'tx-diff-chips',
  component: TxDiffChips,
  props: {
    diffs: 'json',
    moreCount: 'number',
    moreLabelFormatter: 'function',
    staggerStep: 'number',
    preview: 'boolean',
  },
  propDefaults: { diffs: [] },
  emits: ['select', 'more'],
  slots: ['chip'],
})
export const TxDiffChipsElement = diffChipsBundle.ElementClass
export const defineTxDiffChips = diffChipsBundle.define

// 22. tx-tool-confirmation (tool-confirmation)
const toolConfirmationBundle = createTxCustomElement({
  tag: 'tx-tool-confirmation',
  component: TxToolConfirmation,
  props: {
    toolName: 'string',
    summary: 'string',
    input: 'string',
    risk: 'string',
    allowLabel: 'string',
    denyLabel: 'string',
    rememberLabel: 'string',
    riskLabels: 'json',
  },
  propDefaults: { toolName: '' },
  emits: ['approve', 'deny'],
})
export const TxToolConfirmationElement = toolConfirmationBundle.ElementClass
export const defineTxToolConfirmation = toolConfirmationBundle.define

// 23. tx-voice-clip (voice-clip)
const voiceClipBundle = createTxCustomElement({
  tag: 'tx-voice-clip',
  component: TxVoiceClip,
  props: {
    src: 'string',
    durationMs: 'number',
    peaks: 'json',
    disabled: 'boolean',
    playLabel: 'string',
    pauseLabel: 'string',
    seekLabel: 'string',
    unavailableLabel: 'string',
  },
  emits: ['play', 'pause', 'ended', 'error'],
  exposeMethods: ['play', 'pause', 'toggle'],
})
export const TxVoiceClipElement = voiceClipBundle.ElementClass
export const defineTxVoiceClip = voiceClipBundle.define

export const AI_BC_BUNDLES = [
  approvalCardBundle,
  attachmentTrayBundle,
  attachmentChipBundle,
  chainOfThoughtBundle,
  choiceCardBundle,
  codeStreamBundle,
  contextCardsBundle,
  contextChunkBundle,
  fineTuneCardBundle,
  insightCardsBundle,
  insightMetricBundle,
  messageActionsBundle,
  promptBarBundle,
  reasoningDisclosureBundle,
  recommendationCardBundle,
  sourcesBundle,
  suggestionChipsBundle,
  taskRowsBundle,
  toolCallCardBundle,
  toolChipsBundle,
  diffChipsBundle,
  toolConfirmationBundle,
  voiceClipBundle,
] as const
