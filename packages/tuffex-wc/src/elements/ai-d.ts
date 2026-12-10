import type { Component } from 'vue'
import TxAgentScreen from '@tuffex-ai-src/agent-screen/src/TxAgentScreen.vue'
import TxAgentTrace from '@tuffex-ai-src/agent-trace/src/TxAgentTrace.vue'
import TxAgentItem from '@tuffex-ai-src/agents/src/TxAgentItem.vue'
import TxAgentsList from '@tuffex-ai-src/agents/src/TxAgentsList.vue'
import TxAiConversation from '@tuffex-ai-src/ai-elements/src/TxAiConversation.vue'
import TxAiMessage from '@tuffex-ai-src/ai-elements/src/TxAiMessage.vue'
import TxChatComposer from '@tuffex-ai-src/chat/src/TxChatComposer.vue'
import TxChatList from '@tuffex-ai-src/chat/src/TxChatList.vue'
import TxChatMessage from '@tuffex-ai-src/chat/src/TxChatMessage.vue'
import TxTypingIndicator from '@tuffex-ai-src/chat/src/TxTypingIndicator.vue'
import TxConversationStream from '@tuffex-ai-src/conversation-stream/src/TxConversationStream.vue'
import TxFlowchart from '@tuffex-ai-src/flowchart/src/TxFlowchart.vue'
import TxStreamElement from '@tuffex-ai-src/stream-element/src/TxStreamElement.vue'
import TxCodeBlock from '@tuffex-ai-src/stream-markdown/src/TxCodeBlock.vue'
import TxMermaidBlock from '@tuffex-ai-src/stream-markdown/src/TxMermaidBlock.vue'
import TxStreamMarkdown from '@tuffex-ai-src/stream-markdown/src/TxStreamMarkdown.vue'
import { createTxCustomElement } from '../runtime/factory'
import {
  createWcChatListAdapter,
  createWcConversationStreamAdapter,
  createWcFlowchartAdapter,
  withCodeSlotFallback,
  withTextSlotFallback,
} from './ai-adapters'

// AI Suite tier D (JSON/property configuration + Light DOM slots): 9 modules, 16 tags.

// 1. tx-agent-screen (agent-screen)
const agentScreenBundle = createTxCustomElement({
  tag: 'tx-agent-screen',
  component: TxAgentScreen,
  props: {
    src: 'string',
    alt: 'string',
    label: 'string',
    state: 'string',
    cursor: 'json',
    ratio: 'string',
    ariaLabel: 'string',
    loadingLabel: 'string',
    expandable: 'boolean',
    teachable: 'boolean',
    teaching: 'boolean',
    expandLabel: 'string',
    closeLabel: 'string',
    teachLabel: 'string',
    stopTeachLabel: 'string',
  },
  emits: ['update:teaching', 'expand', 'close'],
  model: { prop: 'teaching', event: 'update:teaching' },
  slots: ['default', 'overlay', 'label'],
  teleportSlots: true,
})
export const TxAgentScreenElement = agentScreenBundle.ElementClass
export const defineTxAgentScreen = agentScreenBundle.define

// 2. tx-agent-trace (agent-trace)
const agentTraceBundle = createTxCustomElement({
  tag: 'tx-agent-trace',
  component: TxAgentTrace,
  props: {
    variant: 'string',
    rows: 'json',
    query: 'string',
    working: 'boolean',
    activeLabel: 'string',
    doneLabel: 'string',
    moreLabel: 'string',
    defaultOpen: 'boolean',
    userOpen: 'boolean',
    selectedId: 'string',
  },
  propDefaults: { rows: [] },
  emits: ['toggle', 'open', 'select'],
  slots: ['icon', 'label', 'row'],
})
export const TxAgentTraceElement = agentTraceBundle.ElementClass
export const defineTxAgentTrace = agentTraceBundle.define

// 3. tx-agents-list (agents)
const agentsListBundle = createTxCustomElement({
  tag: 'tx-agents-list',
  component: TxAgentsList,
  props: {
    agents: 'json',
    selectedId: 'string',
    loading: 'boolean',
    enabledTitle: 'string',
    disabledTitle: 'string',
    emptyText: 'string',
  },
  propDefaults: { agents: [] },
  emits: ['select'],
})
export const TxAgentsListElement = agentsListBundle.ElementClass
export const defineTxAgentsList = agentsListBundle.define

// 4. tx-agent-item (agents companion)
const agentItemBundle = createTxCustomElement({
  tag: 'tx-agent-item',
  component: TxAgentItem,
  props: {
    id: 'string',
    name: 'string',
    description: 'string',
    iconClass: 'string',
    selected: 'boolean',
    disabled: 'boolean',
    badgeText: 'string-or-number',
  },
  propDefaults: { id: '', name: '' },
  emits: ['select'],
})
export const TxAgentItemElement = agentItemBundle.ElementClass
export const defineTxAgentItem = agentItemBundle.define

// 5. tx-ai-conversation (ai-elements)
const aiConversationBundle = createTxCustomElement({
  tag: 'tx-ai-conversation',
  component: TxAiConversation,
  props: {
    messages: 'json',
    markdown: 'boolean',
    compact: 'boolean',
    emptyText: 'string',
    showAvatar: 'boolean',
    typingLabel: 'string',
  },
  propDefaults: { messages: [] },
  emits: ['open-source'],
  slots: ['empty', 'default'],
})
export const TxAiConversationElement = aiConversationBundle.ElementClass
export const defineTxAiConversation = aiConversationBundle.define

// 6. tx-ai-message (ai-elements companion)
const aiMessageBundle = createTxCustomElement({
  tag: 'tx-ai-message',
  component: TxAiMessage,
  props: {
    message: 'json',
    markdown: 'boolean',
    compact: 'boolean',
    showAvatar: 'boolean',
    typingLabel: 'string',
  },
  propDefaults: { message: { id: '', role: 'assistant', content: '' } },
  emits: ['open-source'],
  slots: ['avatar', 'default', 'markdown-renderer', 'tool-result'],
})
export const TxAiMessageElement = aiMessageBundle.ElementClass
export const defineTxAiMessage = aiMessageBundle.define

// 7. tx-chat-list (chat)
const chatListBundle = createTxCustomElement({
  tag: 'tx-chat-list',
  component: createWcChatListAdapter(TxChatList),
  props: {
    messages: 'json',
    markdown: 'boolean',
    stagger: 'boolean',
    attachmentLabel: 'string',
    mode: 'string',
    itemKey: 'any',
    estimatedItemHeight: 'number',
    overscan: 'number',
    loadOlder: 'function',
    hasMoreInitial: 'boolean',
    streaming: 'boolean',
    topPadding: 'string-or-number',
    bottomClearance: 'string-or-number',
    itemGap: 'string-or-number',
    pillBottom: 'string-or-number',
    scrollToBottomLabel: 'string',
    emptyText: 'string',
    emptyAlign: 'string',
    messageVariant: 'string',
    showAvatar: 'boolean',
    streamMarkdown: 'boolean',
    actions: 'string',
    copyable: 'boolean',
    regenerable: 'boolean',
    speakable: 'boolean',
    speakStateOf: 'function',
    renderItem: 'function',
  },
  propDefaults: { messages: [] },
  emits: [
    'imageClick',
    'copy',
    'regenerate',
    'speak',
    'retry',
    'at-bottom-change',
    'following-change',
    'active-index-change',
    'load-error',
  ],
  slots: [
    'header',
    'empty',
    'top-loading',
    'top-error',
    'top-done',
    'item',
    'message',
    'message-avatar',
    'message-header',
    'message-content',
    'message-voice',
    'message-attachments',
    'message-status',
    'message-error',
    'message-actions',
    'message-footer',
    'footer',
    'scroll-to-bottom',
    'rail',
    'overlay',
  ],
  teleportSlots: true,
  exposeMethods: ['scrollToBottom', 'scrollToIndex', 'tweenToBottom', 'atBottom', 'following'],
})
export const TxChatListElement = chatListBundle.ElementClass
export const defineTxChatList = chatListBundle.define

// 8. tx-chat-message (chat companion)
const chatMessageBundle = createTxCustomElement({
  tag: 'tx-chat-message',
  component: TxChatMessage,
  props: {
    message: 'json',
    markdown: 'boolean',
    attachmentLabel: 'string',
    variant: 'string',
    showAvatar: 'boolean',
    streaming: 'boolean',
    streamMarkdown: 'boolean',
    actions: 'string',
    copyable: 'boolean',
    regenerable: 'boolean',
    speakable: 'boolean',
    speakState: 'string',
    copyLabel: 'string',
    copiedLabel: 'string',
    regenerateLabel: 'string',
    speakLabel: 'string',
    stopSpeakLabel: 'string',
    retryLabel: 'string',
  },
  propDefaults: { message: { id: '', role: 'assistant', content: '' } },
  emits: ['imageClick', 'copy', 'regenerate', 'speak', 'retry'],
  slots: ['avatar', 'header', 'voice', 'content', 'status', 'error', 'attachments', 'footer', 'actions'],
})
export const TxChatMessageElement = chatMessageBundle.ElementClass
export const defineTxChatMessage = chatMessageBundle.define

// 9. tx-chat-composer (chat companion)
const chatComposerBundle = createTxCustomElement({
  tag: 'tx-chat-composer',
  component: TxChatComposer,
  props: {
    modelValue: 'string',
    placeholder: 'string',
    ariaLabel: 'string',
    disabled: 'boolean',
    submitting: 'boolean',
    allowAttachmentWhileSubmitting: 'boolean',
    minRows: 'number',
    maxRows: 'number',
    sendOnEnter: 'boolean',
    sendOnMetaEnter: 'boolean',
    allowEmptySend: 'boolean',
    sendButtonText: 'string',
    showAttachmentButton: 'boolean',
    attachmentButtonText: 'string',
    attachments: 'json',
    attachmentRemovable: 'boolean',
    removeAttachmentLabelFormatter: 'function',
    trayPlacement: 'string',
    trayLabel: 'string',
    surface: 'string',
    conversing: 'boolean',
    beamActive: 'boolean',
    sendState: 'string',
    streaming: 'boolean',
    sendQueues: 'boolean',
    stopButtonText: 'string',
    queueButtonText: 'string',
    dictatable: 'boolean',
    listening: 'boolean',
    micState: 'string',
    micBlocked: 'boolean',
    micElapsedMs: 'number',
    micButtonText: 'string',
    stopMicButtonText: 'string',
    micStatusText: 'string',
    micEscHint: 'string',
    readonlyWhileListening: 'boolean',
    voiceGlow: 'boolean',
    voiceLevel: 'number',
  },
  emits: [
    'update:modelValue',
    'update:listening',
    'send',
    'stop',
    'mic',
    'dictateCancel',
    'attachmentClick',
    'attachmentRemove',
    'paste',
    'attachmentAdd',
    'focus',
    'blur',
  ],
  model: { prop: 'modelValue', event: 'update:modelValue', aliasProp: 'value' },
  models: [{ prop: 'listening', event: 'update:listening' }],
  suppressNativeEvents: ['paste'],
  slots: ['tray', 'voice-beam', 'header', 'attachments', 'toolbar', 'toolbar-left', 'toolbar-right', 'actions', 'send-icon', 'footer'],
  teleportSlots: true,
  exposeMethods: ['focus', 'blur', 'launch', 'box', 'input', 'ghost'],
})
export const TxChatComposerElement = chatComposerBundle.ElementClass
export const defineTxChatComposer = chatComposerBundle.define

// 10. tx-typing-indicator (chat companion)
const typingIndicatorBundle = createTxCustomElement({
  tag: 'tx-typing-indicator',
  component: TxTypingIndicator,
  props: {
    variant: 'string',
    text: 'string',
    showText: 'boolean',
    ariaLabel: 'string',
    size: 'number',
    gap: 'number',
    loaderSize: 'number',
    pureSize: 'number',
    ringSize: 'number',
    ringThickness: 'number',
    circleDashSize: 'number',
    circleDashThickness: 'number',
    circleDashDashDeg: 'number',
    circleDashGapDeg: 'number',
    barsSize: 'number',
  },
})
export const TxTypingIndicatorElement = typingIndicatorBundle.ElementClass
export const defineTxTypingIndicator = typingIndicatorBundle.define

// 11. tx-conversation-stream (conversation-stream)
const conversationStreamBundle = createTxCustomElement({
  tag: 'tx-conversation-stream',
  component: createWcConversationStreamAdapter(TxConversationStream as unknown as Component),
  props: {
    items: 'json',
    itemKey: 'any',
    estimatedItemHeight: 'number',
    overscan: 'number',
    loadOlder: 'function',
    hasMoreInitial: 'boolean',
    streaming: 'boolean',
    topPadding: 'string-or-number',
    bottomClearance: 'string-or-number',
    itemGap: 'string-or-number',
    pillBottom: 'string-or-number',
    scrollToBottomLabel: 'string',
    emptyAlign: 'string',
    renderItem: 'function',
  },
  propDefaults: { items: [], itemKey: 'id' },
  emits: ['at-bottom-change', 'following-change', 'active-index-change', 'load-error'],
  slots: ['header', 'empty', 'footer', 'top-loading', 'top-error', 'top-done', 'scroll-to-bottom', 'rail', 'overlay'],
  teleportSlots: true,
  exposeMethods: ['scrollToBottom', 'scrollToIndex', 'tweenToBottom', 'atBottom', 'following'],
})
export const TxConversationStreamElement = conversationStreamBundle.ElementClass
export const defineTxConversationStream = conversationStreamBundle.define

// 12. tx-flowchart (flowchart)
const flowchartBundle = createTxCustomElement({
  tag: 'tx-flowchart',
  component: createWcFlowchartAdapter(TxFlowchart),
  props: {
    nodes: 'json',
    edges: 'json',
    height: 'number',
    nodeWidth: 'number',
    grid: 'number',
    dots: 'boolean',
    background: 'string',
    direction: 'string',
    edgeType: 'string',
    edgeMarker: 'string',
    ports: 'boolean',
    selectedId: 'string',
    draggable: 'boolean',
    snap: 'boolean',
    snapGuides: 'boolean',
    pannable: 'boolean',
    zoomable: 'boolean',
    minZoom: 'number',
    maxZoom: 'number',
    controls: 'boolean',
    minimap: 'boolean',
    ariaLabel: 'string',
    labels: 'json',
    renderNode: 'function',
  },
  propDefaults: { nodes: [] },
  emits: ['node-move', 'node-click', 'edge-click', 'canvas-click', 'viewport-change'],
  slots: ['empty', 'toolbar'],
  exposeMethods: ['fitView', 'zoomIn', 'zoomOut', 'resetView', 'centerOn', 'getViewport'],
})
export const TxFlowchartElement = flowchartBundle.ElementClass
export const defineTxFlowchart = flowchartBundle.define

// 13. tx-stream-element (stream-element)
const streamElementBundle = createTxCustomElement({
  tag: 'tx-stream-element',
  component: TxStreamElement,
  props: {
    content: 'string',
    parts: 'json',
    streaming: 'boolean',
    sources: 'json',
    wordMs: 'number',
    maxLagMs: 'number',
    drainMs: 'number',
    pauseMs: 'number',
    reveal: 'string',
    caret: 'boolean',
    reserve: 'boolean',
    renderers: 'json',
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
    codeFrameLabelFormatter: 'function',
    markdownProps: 'json',
    locale: 'string',
  },
  transformProps: withTextSlotFallback('content', { skipWhen: 'parts' }),
  emits: ['state-change', 'done', 'cite', 'code-run'],
  slots: ['caret', 'citation', 'inline', 'code', 'footer'],
  slotPrefixes: ['part-'],
  teleportSlots: true,
  exposeMethods: ['state', 'replay', 'skip'],
})
export const TxStreamElementElement = streamElementBundle.ElementClass
export const defineTxStreamElement = streamElementBundle.define

// 14. tx-stream-markdown (stream-markdown)
const streamMarkdownBundle = createTxCustomElement({
  tag: 'tx-stream-markdown',
  component: TxStreamMarkdown,
  props: {
    content: 'string',
    streaming: 'boolean',
    reveal: 'string',
    paced: 'boolean',
    wordMs: 'number',
    maxLagMs: 'number',
    drainMs: 'number',
    pauseMs: 'number',
    locale: 'string',
    caret: 'boolean',
    sanitize: 'boolean',
    theme: 'string',
    renderers: 'json',
    blockRemoteImages: 'boolean',
    blockedImageText: 'string',
    loadImageOnceText: 'string',
    allowSessionImagesText: 'string',
    copyTableText: 'string',
    copiedTableText: 'string',
    codePreviewText: 'string',
    codeSourceText: 'string',
    inlineCodePreview: 'boolean',
    codeFrameLabelFormatter: 'function',
    copyCodeText: 'string',
    copiedCodeText: 'string',
    runnableCode: 'boolean',
    runCodeText: 'string',
    ranCodeText: 'string',
    runCodeTitle: 'string',
    diagramZoomLabel: 'string',
    diagramPreviewLabel: 'string',
    diagramCloseLabel: 'string',
    diagramErrorText: 'string',
    diagramDownloadLabel: 'string',
    diagramCopyFailedText: 'string',
  },
  propDefaults: { content: '' },
  transformProps: withTextSlotFallback('content'),
  emits: ['code-preview', 'code-run'],
})
export const TxStreamMarkdownElement = streamMarkdownBundle.ElementClass
export const defineTxStreamMarkdown = streamMarkdownBundle.define

// 15. tx-code-block (stream-markdown companion)
const codeBlockBundle = createTxCustomElement({
  tag: 'tx-code-block',
  component: TxCodeBlock,
  props: {
    lang: 'string',
    code: 'string',
    closed: 'boolean',
    streaming: 'boolean',
    theme: 'string',
    previewable: 'boolean',
    inlinePreview: 'boolean',
    previewLabel: 'string',
    codeLabel: 'string',
    frameLabelFormatter: 'function',
    copyLabel: 'string',
    copiedLabel: 'string',
    runnable: 'boolean',
    runLabel: 'string',
    ranLabel: 'string',
    runTitle: 'string',
  },
  propDefaults: { code: '' },
  transformProps: withCodeSlotFallback('code'),
  emits: ['preview', 'run'],
})
export const TxCodeBlockElement = codeBlockBundle.ElementClass
export const defineTxCodeBlock = codeBlockBundle.define

// 16. tx-mermaid-block (stream-markdown companion)
const mermaidBlockBundle = createTxCustomElement({
  tag: 'tx-mermaid-block',
  component: TxMermaidBlock,
  props: {
    lang: 'string',
    code: 'string',
    closed: 'boolean',
    streaming: 'boolean',
    theme: 'string',
    zoomLabel: 'string',
    previewLabel: 'string',
    closeLabel: 'string',
    errorText: 'string',
    copyLabel: 'string',
    copiedLabel: 'string',
    downloadLabel: 'string',
    copyFailedText: 'string',
    maxHeight: 'number',
  },
  propDefaults: { code: '' },
  transformProps: withCodeSlotFallback('code'),
})
export const TxMermaidBlockElement = mermaidBlockBundle.ElementClass
export const defineTxMermaidBlock = mermaidBlockBundle.define

export const AI_D_BUNDLES = [
  agentScreenBundle,
  agentTraceBundle,
  agentsListBundle,
  agentItemBundle,
  aiConversationBundle,
  aiMessageBundle,
  chatListBundle,
  chatMessageBundle,
  chatComposerBundle,
  typingIndicatorBundle,
  conversationStreamBundle,
  flowchartBundle,
  streamElementBundle,
  streamMarkdownBundle,
  codeBlockBundle,
  mermaidBlockBundle,
] as const
