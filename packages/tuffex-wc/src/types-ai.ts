import type { TuffexVueCustomElements, TxCustomElement } from './types'

// --- AI Tier A (8 tags) ---

/** Properties of `<tx-bot-avatar>` (TuffEx AI `TxBotAvatar`). */
export interface TxBotAvatarWcProps {
  type?: string
  face?: string
  state?: string
  size?: number | string
  color?: string
  ink?: string
  brightness?: number
  saturation?: number
  speed?: number
  paused?: boolean
  seed?: number
  shading?: string | boolean
  shadow?: number
  highlight?: number
  depth?: number
  light?: number
  rim?: number
  spread?: number
  interactive?: boolean
  theme?: string
  turn?: number
  whirl?: number
  whirlSize?: number
  whirlWidth?: number
  whirlLength?: number
  whirlTilt?: number
  jumpHeight?: number
  jumpTime?: number
  jumpStretch?: number
  jumpSquash?: number
  jumpSquashTime?: number
  jumpSquashEase?: string
  jumpGroundTime?: number
  jumpGroundEase?: string
  jumpRiseTime?: number
  jumpRiseEase?: string
  jumpClickSquashTime?: number
  jumpSpin?: number
  jumpLean?: number
  jumpEvery?: number
  jumpLand?: number
  ariaLabel?: string
}

/** Properties of `<tx-context-indicator>` (TuffEx AI `TxContextIndicator`). */
export interface TxContextIndicatorWcProps {
  usedTokens?: number
  maxTokens?: number
  label?: string
  formatter?: (used: number, max: number) => string
}

/** Properties of `<tx-inline-citation>` (TuffEx AI `TxInlineCitation`). */
export interface TxInlineCitationWcProps {
  source?: Record<string, unknown>
  label?: string
  appear?: boolean
}

/** Properties of `<tx-matrix-loader>` (TuffEx AI `TxMatrixLoader`). */
export interface TxMatrixLoaderWcProps {
  state?: string
  size?: string
  displaySize?: number
  era?: string
  shape?: string
  gridSize?: number
  bulge?: number
  taper?: number
  fill?: number
  speed?: number
  intensity?: number
  noise?: number
  noiseFrequency?: number
  fxStrength?: number
  theme?: string
  color?: string
  transitionDuration?: number
  paused?: boolean
  time?: number
  label?: string
  labels?: Record<string, string>
  showLabel?: boolean
}

/** Properties of `<tx-miko>` (TuffEx AI `TxMiko`). */
export interface TxMikoWcProps {
  state?: string
  size?: string | number
  color?: string
  labels?: Record<string, string>
  ariaLabel?: string
  interactive?: boolean
  random?: boolean
  randomInterval?: number
  demon?: boolean
  mutationChance?: number
}

/** Properties of `<tx-mode-chip>` (TuffEx AI `TxModeChip`). */
export interface TxModeChipWcProps {
  label?: string
  icon?: string
  tone?: string
  disabled?: boolean
}

/** Properties of `<tx-thinking-orb>` (TuffEx AI `TxThinkingOrb`). */
export interface TxThinkingOrbWcProps {
  state?: string
  size?: number
  displaySize?: number
  speed?: number
  paused?: boolean
  theme?: string
  variant?: string
  palette?: string | readonly string[]
  label?: string
}

/** Properties of `<tx-working-indicator>` (TuffEx AI `TxWorkingIndicator`). */
export interface TxWorkingIndicatorWcProps {
  label?: string
  variant?: string
  startedAt?: number
  showElapsed?: boolean
  elapsedFormatter?: (ms: number) => string
  ariaLabel?: string
}

// --- AI Tier B & C (23 tags) ---

/** Properties of `<tx-approval-card>` (TuffEx AI `TxApprovalCard`). */
export interface TxApprovalCardWcProps {
  questions?: unknown[]
  modelValue?: Record<string, unknown>
  /** Alias of `modelValue`. */
  value?: Record<string, unknown>
  index?: number
  sent?: boolean
  open?: boolean
  autoAdvance?: boolean
  autoAdvanceDelay?: number
  dismissible?: boolean
  ariaLabel?: string
  sendLabel?: string
  nextQuestionLabel?: string
  nextLabel?: string
  prevLabel?: string
  dismissLabel?: string
  reopenLabel?: string
  sentLabel?: string
  startOverLabel?: string
  customPlaceholder?: string
  customLabel?: string
  pagerLabelFormatter?: (position: number) => string
  skippable?: boolean
  skipLabel?: string
}

/** Properties of `<tx-attachment-tray>` (TuffEx AI `TxAttachmentTray`). */
export interface TxAttachmentTrayWcProps {
  attachments?: unknown[]
  removable?: boolean
  previewTitle?: string
  previousLabel?: string
  nextLabel?: string
  previousText?: string
  nextText?: string
  closeLabel?: string
  zoomInLabel?: string
  zoomOutLabel?: string
  resetLabel?: string
  failedText?: string
  removeLabel?: string
  cancelLabel?: string
  sizeFormatter?: (bytes: number) => string
  openLabelFormatter?: (name: string) => string
  previewProps?: Record<string, unknown>
}

/** Properties of `<tx-attachment-chip>` (TuffEx AI `TxAttachmentChip`). */
export interface TxAttachmentChipWcProps {
  attachment?: Record<string, unknown>
  removable?: boolean
  removeLabel?: string
  cancelLabel?: string
  sizeFormatter?: (bytes: number) => string
}

/** Properties of `<tx-chain-of-thought>` (TuffEx AI `TxChainOfThought`). */
export interface TxChainOfThoughtWcProps {
  steps?: unknown[]
  streaming?: boolean
  defaultOpen?: boolean
  label?: string
  userOpen?: boolean
  collapseDelayMs?: number
  bullets?: boolean
}

/** Properties of `<tx-choice-card>` (TuffEx AI `TxChoiceCard`). */
export interface TxChoiceCardWcProps {
  steps?: unknown[]
  step?: number
  selected?: string
  loading?: boolean
  loadingRows?: number
  columns?: number
  appear?: boolean
  selectAdvanceDelay?: number
  prevLabel?: string
  nextLabel?: string
  stepLabel?: (current: number, total: number) => string
}

/** Properties of `<tx-code-stream>` (TuffEx AI `TxCodeStream`). */
export interface TxCodeStreamWcProps {
  code?: string
  lang?: string
  filename?: string
  langLabel?: string
  diff?: unknown[]
  diffToggle?: boolean
  defaultView?: string
  diffLabel?: string
  revealedLines?: number
  streaming?: boolean
  reveal?: string
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  reserve?: boolean
  paced?: boolean
  appear?: boolean
  caret?: boolean
  lineNumbers?: boolean
  theme?: string
  copyable?: boolean
  copyLabel?: string
  copiedLabel?: string
  runnable?: boolean
  runLabel?: string
  ranLabel?: string
  runTitle?: string
  previewable?: boolean
  autoPreview?: boolean
  previewScripts?: boolean
  previewLabel?: string
  codeLabel?: string
  frameLabelFormatter?: (lang: string) => string
  minHeight?: number | string
}

/** Properties of `<tx-context-cards>` (TuffEx AI `TxContextCards`). */
export interface TxContextCardsWcProps {
  chunks?: unknown[]
  title?: string
  total?: number | string
  appear?: boolean
  staggerStep?: number
  chipDelay?: number
  chipStaggerStep?: number
}

/** Properties of `<tx-context-chunk>` (TuffEx AI `TxContextChunk`). */
export interface TxContextChunkWcProps {
  chunk?: Record<string, unknown>
  appear?: boolean
  enterDelay?: number
  chipDelay?: number
}

/** Properties of `<tx-fine-tune-card>` (TuffEx AI `TxFineTuneCard`). */
export interface TxFineTuneCardWcProps {
  values?: Record<string, unknown>
  defaults?: Record<string, unknown>
  edited?: boolean
  title?: string
  layoutLabel?: string
  layoutLabels?: Record<string, string>
  typeLabel?: string
  typeOptions?: unknown[]
  typePlaceholder?: string
  adjustLabel?: string
  editedLabel?: string
  fieldLabels?: Record<string, string>
  valueLabelFormatter?: (label: string) => string
  ranges?: Record<string, unknown>
  disabled?: boolean
}

/** Properties of `<tx-insight-cards>` (TuffEx AI `TxInsightCards`). */
export interface TxInsightCardsWcProps {
  pages?: unknown[]
  activeIndex?: number
  title?: string
  showCount?: boolean
  loop?: boolean
  previousLabel?: string
  nextLabel?: string
  renderPage?: (page: unknown, index: number) => unknown
}

/** Properties of `<tx-insight-metric>` (TuffEx AI `TxInsightMetric`). */
export interface TxInsightMetricWcProps {
  label?: string
  color?: string
  value?: number
  delta?: string
  unit?: string
  precision?: number
  detail?: string
  tone?: string
  formatter?: (value: number) => string
}

/** Properties of `<tx-message-actions>` (TuffEx AI `TxMessageActions`). */
export interface TxMessageActionsWcProps {
  copyText?: string
  regenerable?: boolean
  speakable?: boolean
  speakState?: string
  appear?: boolean
  copyLabel?: string
  copiedLabel?: string
  regenerateLabel?: string
  label?: string
  speakLabel?: string
  stopSpeakLabel?: string
}

/** Properties of `<tx-prompt-bar>` (TuffEx AI `TxPromptBar`). */
export interface TxPromptBarWcProps {
  modelValue?: string
  /** Alias of `modelValue`. */
  value?: string
  variant?: string
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  submitting?: boolean
  sources?: unknown[]
  commands?: unknown[]
  attachments?: unknown[]
  models?: unknown[]
  model?: string
  dictatable?: boolean
  listening?: boolean
  listeningPlaceholder?: string
  minHeight?: number
  maxHeight?: number
  sendOnEnter?: boolean
  allowEmptySend?: boolean
  clearOnSend?: boolean
  sourcesHintText?: string
  commandsHintText?: string
  emptyTextFormatter?: (query: string) => string
  connectText?: string
  connectedText?: string
  sendLabel?: string
  attachLabel?: string
  modelLabel?: string
  startDictationLabel?: string
  stopDictationLabel?: string
  attachmentFallbackLabel?: string
  removeAttachmentLabelFormatter?: (name: string) => string
  surface?: string
  conversing?: boolean
  beamActive?: boolean
  voiceGlow?: boolean
  voiceLevel?: number
  trayPlacement?: string
  trayLabel?: string
  menuPlacement?: string
  contextUsage?: Record<string, unknown>
  runStatus?: Record<string, unknown>
  streaming?: boolean
  sendState?: string
  sendQueues?: boolean
  stopLabel?: string
  stopText?: string
  queueLabel?: string
  dictationState?: string
  dictationBlocked?: boolean
  dictationElapsedMs?: number
  dictationStatusText?: string
  dictationEscHint?: string
  readonlyWhileListening?: boolean
}

/** Properties of `<tx-reasoning-disclosure>` (TuffEx AI `TxReasoningDisclosure`). */
export interface TxReasoningDisclosureWcProps {
  text?: string
  streaming?: boolean
  durationMs?: number
  defaultOpen?: boolean
  label?: string
  thinkingLabel?: string
  durationFormatter?: (ms: number) => string
}

/** Properties of `<tx-recommendation-card>` (TuffEx AI `TxRecommendationCard`). */
export interface TxRecommendationCardWcProps {
  title?: string
  options?: unknown[]
  modelValue?: string
  /** Alias of `modelValue`. */
  value?: string
  open?: boolean
  accepted?: boolean
  alternativesLabel?: string
  otherOptionsLabel?: string
  acceptedLabel?: string
  acceptLabel?: string
}

/** Properties of `<tx-sources>` (TuffEx AI `TxSources`). */
export interface TxSourcesWcProps {
  sources?: unknown[]
  labelFormatter?: (count: number) => string
  defaultOpen?: boolean
  variant?: string
}

/** Properties of `<tx-suggestion-chips>` (TuffEx AI `TxSuggestionChips`). */
export interface TxSuggestionChipsWcProps {
  suggestions?: unknown[]
  layout?: string
}

/** Properties of `<tx-task-rows>` (TuffEx AI `TxTaskRows`). */
export interface TxTaskRowsWcProps {
  rows?: unknown[]
  variant?: string
  defaultOpenIds?: string[]
  openIds?: string[]
  doneText?: string
  errorText?: string
  runningText?: string
  pendingText?: string
}

/** Properties of `<tx-tool-call-card>` (TuffEx AI `TxToolCallCard`). */
export interface TxToolCallCardWcProps {
  toolCall?: Record<string, unknown>
  defaultExpanded?: boolean
  userOpen?: boolean
  autoExpandDelayMs?: number
  retryLabel?: string
  pendingLabel?: string
  runningLabel?: string
  doneLabel?: string
  errorLabel?: string
  inputLabel?: string
  emptyResultLabel?: string
  showRetry?: boolean
  linesToggleFormatter?: (hiddenCount: number, expanded: boolean) => string
}

/** Properties of `<tx-tool-chips>` (TuffEx AI `TxToolChips`). */
export interface TxToolChipsWcProps {
  rows?: unknown[]
  diffs?: unknown[]
  summary?: string
  summaryFormatter?: (rowCount: number) => string
  open?: boolean
  defaultOpen?: boolean
  expandedRows?: string[]
  defaultExpandedRows?: string[]
  moreCount?: number
  moreLabelFormatter?: (count: number) => string
}

/** Properties of `<tx-diff-chips>` (TuffEx AI `TxDiffChips`). */
export interface TxDiffChipsWcProps {
  diffs?: unknown[]
  moreCount?: number
  moreLabelFormatter?: (count: number) => string
  staggerStep?: number
  preview?: boolean
}

/** Properties of `<tx-tool-confirmation>` (TuffEx AI `TxToolConfirmation`). */
export interface TxToolConfirmationWcProps {
  toolName?: string
  summary?: string
  input?: string
  risk?: string
  allowLabel?: string
  denyLabel?: string
  rememberLabel?: string
  riskLabels?: Record<string, string>
}

/** Properties of `<tx-voice-clip>` (TuffEx AI `TxVoiceClip`). */
export interface TxVoiceClipWcProps {
  src?: string
  durationMs?: number
  peaks?: readonly number[]
  disabled?: boolean
  playLabel?: string
  pauseLabel?: string
  seekLabel?: string
  unavailableLabel?: string
}

// --- AI Tier D (16 tags) ---

/** Properties of `<tx-agent-screen>` (TuffEx AI `TxAgentScreen`). */
export interface TxAgentScreenWcProps {
  src?: string
  alt?: string
  label?: string
  state?: string
  cursor?: Record<string, unknown>
  ratio?: string
  ariaLabel?: string
  loadingLabel?: string
  expandable?: boolean
  teachable?: boolean
  teaching?: boolean
  expandLabel?: string
  closeLabel?: string
  teachLabel?: string
  stopTeachLabel?: string
}

/** Properties of `<tx-agent-trace>` (TuffEx AI `TxAgentTrace`). */
export interface TxAgentTraceWcProps {
  variant?: string
  rows?: unknown[]
  query?: string
  working?: boolean
  activeLabel?: string
  doneLabel?: string
  moreLabel?: string
  defaultOpen?: boolean
  userOpen?: boolean
  selectedId?: string
}

/** Properties of `<tx-agents-list>` (TuffEx AI `TxAgentsList`). */
export interface TxAgentsListWcProps {
  agents?: unknown[]
  selectedId?: string | null
  loading?: boolean
  enabledTitle?: string
  disabledTitle?: string
  emptyText?: string
}

/** Properties of `<tx-agent-item>` (TuffEx AI `TxAgentItem`). */
export interface TxAgentItemWcProps {
  id?: string
  name?: string
  description?: string
  iconClass?: string
  selected?: boolean
  disabled?: boolean
  badgeText?: string | number
}

/** Properties of `<tx-ai-conversation>` (TuffEx AI `TxAiConversation`). */
export interface TxAiConversationWcProps {
  messages?: unknown[]
  markdown?: boolean
  compact?: boolean
  emptyText?: string
  showAvatar?: boolean
  typingLabel?: string
}

/** Properties of `<tx-ai-message>` (TuffEx AI `TxAiMessage`). */
export interface TxAiMessageWcProps {
  message?: Record<string, unknown>
  markdown?: boolean
  compact?: boolean
  showAvatar?: boolean
  typingLabel?: string
}

/** Properties of `<tx-chat-list>` (TuffEx AI `TxChatList`). */
export interface TxChatListWcProps {
  messages?: unknown[]
  markdown?: boolean
  stagger?: boolean
  attachmentLabel?: string
  mode?: string
  itemKey?: string | ((item: unknown, index: number) => string | number)
  estimatedItemHeight?: number
  overscan?: number
  loadOlder?: () => Promise<{ hasMore: boolean }>
  hasMoreInitial?: boolean
  streaming?: boolean
  topPadding?: number | string
  bottomClearance?: number | string
  itemGap?: number | string
  pillBottom?: number | string
  scrollToBottomLabel?: string
  emptyText?: string
  emptyAlign?: string
  messageVariant?: string
  showAvatar?: boolean
  streamMarkdown?: boolean
  actions?: string
  copyable?: boolean
  regenerable?: boolean
  speakable?: boolean
  speakStateOf?: (message: unknown) => string
  renderItem?: (message: unknown, index: number) => unknown
}

/** Properties of `<tx-chat-message>` (TuffEx AI `TxChatMessage`). */
export interface TxChatMessageWcProps {
  message?: Record<string, unknown>
  markdown?: boolean
  attachmentLabel?: string
  variant?: string
  showAvatar?: boolean
  streaming?: boolean
  streamMarkdown?: boolean
  actions?: string
  copyable?: boolean
  regenerable?: boolean
  speakable?: boolean
  speakState?: string
  copyLabel?: string
  copiedLabel?: string
  regenerateLabel?: string
  speakLabel?: string
  stopSpeakLabel?: string
  retryLabel?: string
}

/** Properties of `<tx-chat-composer>` (TuffEx AI `TxChatComposer`). */
export interface TxChatComposerWcProps {
  modelValue?: string
  /** Alias of `modelValue`. */
  value?: string
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  submitting?: boolean
  allowAttachmentWhileSubmitting?: boolean
  minRows?: number
  maxRows?: number
  sendOnEnter?: boolean
  sendOnMetaEnter?: boolean
  allowEmptySend?: boolean
  sendButtonText?: string
  showAttachmentButton?: boolean
  attachmentButtonText?: string
  attachments?: unknown[]
  attachmentRemovable?: boolean
  removeAttachmentLabelFormatter?: (label: string) => string
  trayPlacement?: string
  trayLabel?: string
  surface?: string
  conversing?: boolean
  beamActive?: boolean
  sendState?: string
  streaming?: boolean
  sendQueues?: boolean
  stopButtonText?: string
  queueButtonText?: string
  dictatable?: boolean
  listening?: boolean
  micState?: string
  micBlocked?: boolean
  micElapsedMs?: number
  micButtonText?: string
  stopMicButtonText?: string
  micStatusText?: string
  micEscHint?: string
  readonlyWhileListening?: boolean
  voiceGlow?: boolean
  voiceLevel?: number
}

/** Properties of `<tx-typing-indicator>` (TuffEx AI `TxTypingIndicator`). */
export interface TxTypingIndicatorWcProps {
  variant?: string
  text?: string
  showText?: boolean
  ariaLabel?: string
  size?: number
  gap?: number
  loaderSize?: number
  pureSize?: number
  ringSize?: number
  ringThickness?: number
  circleDashSize?: number
  circleDashThickness?: number
  circleDashDashDeg?: number
  circleDashGapDeg?: number
  barsSize?: number
}

/** Properties of `<tx-conversation-stream>` (TuffEx AI `TxConversationStream`). */
export interface TxConversationStreamWcProps {
  items?: unknown[]
  itemKey?: string | ((item: unknown, index: number) => string | number)
  estimatedItemHeight?: number
  overscan?: number
  loadOlder?: () => Promise<{ hasMore: boolean }>
  hasMoreInitial?: boolean
  streaming?: boolean
  topPadding?: number | string
  bottomClearance?: number | string
  itemGap?: number | string
  pillBottom?: number | string
  scrollToBottomLabel?: string
  emptyAlign?: string
  renderItem?: (item: unknown, index: number) => unknown
}

/** Properties of `<tx-flowchart>` (TuffEx AI `TxFlowchart`). */
export interface TxFlowchartWcProps {
  nodes?: unknown[]
  edges?: unknown[]
  height?: number
  nodeWidth?: number
  grid?: number
  dots?: boolean
  background?: string
  direction?: string
  edgeType?: string
  edgeMarker?: string
  ports?: boolean
  selectedId?: string | null
  draggable?: boolean
  snap?: boolean
  snapGuides?: boolean
  pannable?: boolean
  zoomable?: boolean
  minZoom?: number
  maxZoom?: number
  controls?: boolean
  minimap?: boolean
  ariaLabel?: string
  labels?: Record<string, string>
  renderNode?: (node: unknown, index: number) => unknown
}

/** Properties of `<tx-stream-element>` (TuffEx AI `TxStreamElement`). */
export interface TxStreamElementWcProps {
  content?: string
  parts?: unknown[]
  streaming?: boolean
  sources?: unknown[]
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  reveal?: string
  caret?: boolean
  reserve?: boolean
  renderers?: Record<string, unknown>
  copyLabel?: string
  copiedLabel?: string
  runnable?: boolean
  runLabel?: string
  ranLabel?: string
  runTitle?: string
  previewable?: boolean
  autoPreview?: boolean
  previewScripts?: boolean
  previewLabel?: string
  codeLabel?: string
  codeFrameLabelFormatter?: (lang: string) => string
  markdownProps?: Record<string, unknown>
  locale?: string
}

/** Properties of `<tx-stream-markdown>` (TuffEx AI `TxStreamMarkdown`). */
export interface TxStreamMarkdownWcProps {
  content?: string
  streaming?: boolean
  reveal?: string
  paced?: boolean
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  locale?: string
  caret?: boolean
  sanitize?: boolean
  theme?: string
  renderers?: Record<string, unknown>
  blockRemoteImages?: boolean
  blockedImageText?: string
  loadImageOnceText?: string
  allowSessionImagesText?: string
  copyTableText?: string
  copiedTableText?: string
  codePreviewText?: string
  codeSourceText?: string
  inlineCodePreview?: boolean
  codeFrameLabelFormatter?: (lang: string) => string
  copyCodeText?: string
  copiedCodeText?: string
  runnableCode?: boolean
  runCodeText?: string
  ranCodeText?: string
  runCodeTitle?: string
  diagramZoomLabel?: string
  diagramPreviewLabel?: string
  diagramCloseLabel?: string
  diagramErrorText?: string
  diagramDownloadLabel?: string
  diagramCopyFailedText?: string
}

/** Properties of `<tx-code-block>` (TuffEx AI `TxCodeBlock`). */
export interface TxCodeBlockWcProps {
  lang?: string
  code?: string
  closed?: boolean
  streaming?: boolean
  theme?: string
  previewable?: boolean
  inlinePreview?: boolean
  previewLabel?: string
  codeLabel?: string
  frameLabelFormatter?: (lang: string) => string
  copyLabel?: string
  copiedLabel?: string
  runnable?: boolean
  runLabel?: string
  ranLabel?: string
  runTitle?: string
}

/** Properties of `<tx-mermaid-block>` (TuffEx AI `TxMermaidBlock`). */
export interface TxMermaidBlockWcProps {
  lang?: string
  code?: string
  closed?: boolean
  streaming?: boolean
  theme?: string
  zoomLabel?: string
  previewLabel?: string
  closeLabel?: string
  errorText?: string
  copyLabel?: string
  copiedLabel?: string
  downloadLabel?: string
  copyFailedText?: string
  maxHeight?: number
}

export interface TxAiCustomElementPropsMap {
  // AI tier A (8)
  'tx-bot-avatar': TxBotAvatarWcProps
  'tx-context-indicator': TxContextIndicatorWcProps
  'tx-inline-citation': TxInlineCitationWcProps
  'tx-matrix-loader': TxMatrixLoaderWcProps
  'tx-miko': TxMikoWcProps
  'tx-mode-chip': TxModeChipWcProps
  'tx-thinking-orb': TxThinkingOrbWcProps
  'tx-working-indicator': TxWorkingIndicatorWcProps
  // AI tier B & C (23)
  'tx-approval-card': TxApprovalCardWcProps
  'tx-attachment-tray': TxAttachmentTrayWcProps
  'tx-attachment-chip': TxAttachmentChipWcProps
  'tx-chain-of-thought': TxChainOfThoughtWcProps
  'tx-choice-card': TxChoiceCardWcProps
  'tx-code-stream': TxCodeStreamWcProps
  'tx-context-cards': TxContextCardsWcProps
  'tx-context-chunk': TxContextChunkWcProps
  'tx-fine-tune-card': TxFineTuneCardWcProps
  'tx-insight-cards': TxInsightCardsWcProps
  'tx-insight-metric': TxInsightMetricWcProps
  'tx-message-actions': TxMessageActionsWcProps
  'tx-prompt-bar': TxPromptBarWcProps
  'tx-reasoning-disclosure': TxReasoningDisclosureWcProps
  'tx-recommendation-card': TxRecommendationCardWcProps
  'tx-sources': TxSourcesWcProps
  'tx-suggestion-chips': TxSuggestionChipsWcProps
  'tx-task-rows': TxTaskRowsWcProps
  'tx-tool-call-card': TxToolCallCardWcProps
  'tx-tool-chips': TxToolChipsWcProps
  'tx-diff-chips': TxDiffChipsWcProps
  'tx-tool-confirmation': TxToolConfirmationWcProps
  'tx-voice-clip': TxVoiceClipWcProps
  // AI tier D (16)
  'tx-agent-screen': TxAgentScreenWcProps
  'tx-agent-trace': TxAgentTraceWcProps
  'tx-agents-list': TxAgentsListWcProps
  'tx-agent-item': TxAgentItemWcProps
  'tx-ai-conversation': TxAiConversationWcProps
  'tx-ai-message': TxAiMessageWcProps
  'tx-chat-list': TxChatListWcProps
  'tx-chat-message': TxChatMessageWcProps
  'tx-chat-composer': TxChatComposerWcProps
  'tx-typing-indicator': TxTypingIndicatorWcProps
  'tx-conversation-stream': TxConversationStreamWcProps
  'tx-flowchart': TxFlowchartWcProps
  'tx-stream-element': TxStreamElementWcProps
  'tx-stream-markdown': TxStreamMarkdownWcProps
  'tx-code-block': TxCodeBlockWcProps
  'tx-mermaid-block': TxMermaidBlockWcProps
}

declare global {
  interface HTMLElementTagNameMap {
    'tx-bot-avatar': TxCustomElement<'tx-bot-avatar'>
    'tx-context-indicator': TxCustomElement<'tx-context-indicator'>
    'tx-inline-citation': TxCustomElement<'tx-inline-citation'>
    'tx-matrix-loader': TxCustomElement<'tx-matrix-loader'>
    'tx-miko': TxCustomElement<'tx-miko'>
    'tx-mode-chip': TxCustomElement<'tx-mode-chip'>
    'tx-thinking-orb': TxCustomElement<'tx-thinking-orb'>
    'tx-working-indicator': TxCustomElement<'tx-working-indicator'>
    'tx-approval-card': TxCustomElement<'tx-approval-card'>
    'tx-attachment-tray': TxCustomElement<'tx-attachment-tray'>
    'tx-attachment-chip': TxCustomElement<'tx-attachment-chip'>
    'tx-chain-of-thought': TxCustomElement<'tx-chain-of-thought'>
    'tx-choice-card': TxCustomElement<'tx-choice-card'>
    'tx-code-stream': TxCustomElement<'tx-code-stream'>
    'tx-context-cards': TxCustomElement<'tx-context-cards'>
    'tx-context-chunk': TxCustomElement<'tx-context-chunk'>
    'tx-fine-tune-card': TxCustomElement<'tx-fine-tune-card'>
    'tx-insight-cards': TxCustomElement<'tx-insight-cards'>
    'tx-insight-metric': TxCustomElement<'tx-insight-metric'>
    'tx-message-actions': TxCustomElement<'tx-message-actions'>
    'tx-prompt-bar': TxCustomElement<'tx-prompt-bar'>
    'tx-reasoning-disclosure': TxCustomElement<'tx-reasoning-disclosure'>
    'tx-recommendation-card': TxCustomElement<'tx-recommendation-card'>
    'tx-sources': TxCustomElement<'tx-sources'>
    'tx-suggestion-chips': TxCustomElement<'tx-suggestion-chips'>
    'tx-task-rows': TxCustomElement<'tx-task-rows'>
    'tx-tool-call-card': TxCustomElement<'tx-tool-call-card'>
    'tx-tool-chips': TxCustomElement<'tx-tool-chips'>
    'tx-diff-chips': TxCustomElement<'tx-diff-chips'>
    'tx-tool-confirmation': TxCustomElement<'tx-tool-confirmation'>
    'tx-voice-clip': TxCustomElement<'tx-voice-clip'>
    'tx-agent-screen': TxCustomElement<'tx-agent-screen'>
    'tx-agent-trace': TxCustomElement<'tx-agent-trace'>
    'tx-agents-list': TxCustomElement<'tx-agents-list'>
    'tx-agent-item': TxCustomElement<'tx-agent-item'>
    'tx-ai-conversation': TxCustomElement<'tx-ai-conversation'>
    'tx-ai-message': TxCustomElement<'tx-ai-message'>
    'tx-chat-list': TxCustomElement<'tx-chat-list'>
    'tx-chat-message': TxCustomElement<'tx-chat-message'>
    'tx-chat-composer': TxCustomElement<'tx-chat-composer'>
    'tx-typing-indicator': TxCustomElement<'tx-typing-indicator'>
    'tx-conversation-stream': TxCustomElement<'tx-conversation-stream'>
    'tx-flowchart': TxCustomElement<'tx-flowchart'>
    'tx-stream-element': TxCustomElement<'tx-stream-element'>
    'tx-stream-markdown': TxCustomElement<'tx-stream-markdown'>
    'tx-code-block': TxCustomElement<'tx-code-block'>
    'tx-mermaid-block': TxCustomElement<'tx-mermaid-block'>
  }
}

declare module 'vue' {
  interface GlobalComponents {
    'tx-bot-avatar': TuffexVueCustomElements['tx-bot-avatar']
    'tx-context-indicator': TuffexVueCustomElements['tx-context-indicator']
    'tx-inline-citation': TuffexVueCustomElements['tx-inline-citation']
    'tx-matrix-loader': TuffexVueCustomElements['tx-matrix-loader']
    'tx-miko': TuffexVueCustomElements['tx-miko']
    'tx-mode-chip': TuffexVueCustomElements['tx-mode-chip']
    'tx-thinking-orb': TuffexVueCustomElements['tx-thinking-orb']
    'tx-working-indicator': TuffexVueCustomElements['tx-working-indicator']
    'tx-approval-card': TuffexVueCustomElements['tx-approval-card']
    'tx-attachment-tray': TuffexVueCustomElements['tx-attachment-tray']
    'tx-attachment-chip': TuffexVueCustomElements['tx-attachment-chip']
    'tx-chain-of-thought': TuffexVueCustomElements['tx-chain-of-thought']
    'tx-choice-card': TuffexVueCustomElements['tx-choice-card']
    'tx-code-stream': TuffexVueCustomElements['tx-code-stream']
    'tx-context-cards': TuffexVueCustomElements['tx-context-cards']
    'tx-context-chunk': TuffexVueCustomElements['tx-context-chunk']
    'tx-fine-tune-card': TuffexVueCustomElements['tx-fine-tune-card']
    'tx-insight-cards': TuffexVueCustomElements['tx-insight-cards']
    'tx-insight-metric': TuffexVueCustomElements['tx-insight-metric']
    'tx-message-actions': TuffexVueCustomElements['tx-message-actions']
    'tx-prompt-bar': TuffexVueCustomElements['tx-prompt-bar']
    'tx-reasoning-disclosure': TuffexVueCustomElements['tx-reasoning-disclosure']
    'tx-recommendation-card': TuffexVueCustomElements['tx-recommendation-card']
    'tx-sources': TuffexVueCustomElements['tx-sources']
    'tx-suggestion-chips': TuffexVueCustomElements['tx-suggestion-chips']
    'tx-task-rows': TuffexVueCustomElements['tx-task-rows']
    'tx-tool-call-card': TuffexVueCustomElements['tx-tool-call-card']
    'tx-tool-chips': TuffexVueCustomElements['tx-tool-chips']
    'tx-diff-chips': TuffexVueCustomElements['tx-diff-chips']
    'tx-tool-confirmation': TuffexVueCustomElements['tx-tool-confirmation']
    'tx-voice-clip': TuffexVueCustomElements['tx-voice-clip']
    'tx-agent-screen': TuffexVueCustomElements['tx-agent-screen']
    'tx-agent-trace': TuffexVueCustomElements['tx-agent-trace']
    'tx-agents-list': TuffexVueCustomElements['tx-agents-list']
    'tx-agent-item': TuffexVueCustomElements['tx-agent-item']
    'tx-ai-conversation': TuffexVueCustomElements['tx-ai-conversation']
    'tx-ai-message': TuffexVueCustomElements['tx-ai-message']
    'tx-chat-list': TuffexVueCustomElements['tx-chat-list']
    'tx-chat-message': TuffexVueCustomElements['tx-chat-message']
    'tx-chat-composer': TuffexVueCustomElements['tx-chat-composer']
    'tx-typing-indicator': TuffexVueCustomElements['tx-typing-indicator']
    'tx-conversation-stream': TuffexVueCustomElements['tx-conversation-stream']
    'tx-flowchart': TuffexVueCustomElements['tx-flowchart']
    'tx-stream-element': TuffexVueCustomElements['tx-stream-element']
    'tx-stream-markdown': TuffexVueCustomElements['tx-stream-markdown']
    'tx-code-block': TuffexVueCustomElements['tx-code-block']
    'tx-mermaid-block': TuffexVueCustomElements['tx-mermaid-block']
  }
}
