import '../../styles/ai-agent/index.scss'

// 1. agent-screen
export { TxAgentScreen } from './agent-screen'
export type {
  AgentScreenCursor,
  AgentScreenProps,
  AgentScreenState,
  TxAgentScreenProps,
} from './agent-screen'

// 2. agent-trace
export { TxAgentTrace } from './agent-trace'
export type {
  AgentTraceProps,
  AgentTraceRow,
  AgentTraceRowStatus,
  AgentTraceVariant,
  TxAgentTraceProps,
} from './agent-trace'

// 3. agents
export { TxAgentItem, TxAgentsList } from './agents'
export type {
  AgentItemProps,
  AgentsListGroup,
  AgentsListProps,
  TxAgentItemProps,
  TxAgentsListProps,
} from './agents'

// 4. ai-elements
export { TxAiConversation, TxAiMessage } from './ai-elements'
export type {
  AiAttachment,
  AiAttachmentFile,
  AiAttachmentImage,
  AiAttachmentPart,
  AiChainStep,
  AiConversationProps,
  AiElementMessage,
  AiElementMessageRole,
  AiMessagePart,
  AiMessageProps,
  AiReasoningPart,
  AiSourceItem,
  AiSourcesPart,
  AiSuggestion,
  AiTextPart,
  AiToolCallPart,
  TxAiConversationProps,
  TxAiMessageProps,
} from './ai-elements'

// 5. chat
export {
  TxChatComposer,
  TxChatList,
  TxChatMessage,
  TxTypingIndicator,
} from './chat'
export type {
  ChatComposerAttachment,
  ChatComposerMicState,
  ChatComposerProps,
  ChatComposerSendState,
  ChatComposerSurface,
  ChatComposerTrayPlacement,
  ChatListMode,
  ChatListProps,
  ChatMessageActionsMode,
  ChatMessageAttachment,
  ChatMessageAttachmentImage,
  ChatMessageModel,
  ChatMessageProps,
  ChatMessageRole,
  ChatMessageSpeakState,
  ChatMessageStatus,
  ChatMessageVariant,
  ChatMessageVoice,
  TxChatComposerHandle,
  TxChatComposerProps,
  TxChatListHandle,
  TxChatListProps,
  TxChatMessageProps,
  TxTypingIndicatorProps,
  TypingIndicatorProps,
} from './chat'

// 6. code-stream
export { codeWordEnds, TxCodeStream, TxStreamCode } from './code-stream'
export type {
  CodeDiffKind,
  CodeDiffRow,
  CodeStreamProps,
  TxCodeStreamHandle,
  TxCodeStreamProps,
} from './code-stream'

// 7. conversation-stream
export {
  createPositionCache,
  TxConversationStream,
  useStickToBottom,
} from './conversation-stream'
export type {
  ConversationStreamEmptyAlign,
  ConversationStreamItemKey,
  ConversationStreamKey,
  ConversationStreamLoadResult,
  ConversationStreamProps,
  PositionCache,
  StickToBottomOptions,
  StickToBottomReturn,
  TxConversationStreamHandle,
  TxConversationStreamProps,
} from './conversation-stream'

// 8. flowchart
export {
  computeEdgeGeometry,
  computeFitViewport,
  computeMinimapProjection,
  computeSnapGuides,
  TxFlowchart,
} from './flowchart'
export type {
  EdgeGeometry,
  FlowBackground,
  FlowchartLabels,
  FlowchartProps,
  FlowDirection,
  FlowEdge,
  FlowEdgeMarker,
  FlowEdgeType,
  FlowNode,
  FlowNodeStatus,
  FlowNodeTone,
  FlowViewport,
  MinimapProjection,
  NodeBox,
  SnapGuide,
  TxFlowchartHandle,
  TxFlowchartProps,
} from './flowchart'

// Manifest
export { AI_AGENT_REACT_COMPONENT_IDS, AI_AGENT_REACT_MANIFEST } from './manifest'

// 9. stream-element
export { lineEnds, parseStreamMarkdown, planParts, TxStreamElement } from './stream-element'
export type {
  PlanCache,
  PlanItem,
  PlanNode,
  StreamElementParseOptions,
  StreamElementProps,
  StreamListItem,
  StreamPart,
  StreamPlan,
  TxStreamElementHandle,
  TxStreamElementProps,
} from './stream-element'

// 10. stream-markdown
export { TxCodeBlock, TxMermaidBlock, TxStreamMarkdown } from './stream-markdown'
export type {
  StreamMarkdownBlockContext,
  StreamMarkdownBlockRenderer,
  StreamMarkdownCodePreview,
  StreamMarkdownProps,
  TxCodeBlockProps,
  TxMermaidBlockProps,
  TxStreamMarkdownProps,
} from './stream-markdown'
export {
  allowRemoteImageOnce,
  allowRemoteImagesForSession,
  cjkEmphasisExtension,
  completeInlineMarkup,
  completeTable,
  createBlockStream,
  createFreshChunks,
  createMathExtension,
  escapeCsvField,
  hardenHtmlExtension,
  isRemoteImage,
  isRemoteImageAllowed,
  isRunnableShellLanguage,
  looksLikeInlineMath,
  mathExtension,
  MAX_TEX_LENGTH,
  resetRemoteImagePolicy,
  RUNNABLE_SHELL_LANGUAGES,
  tableToCsv,
  trimIncompleteBlockMarker,
} from './stream-markdown-utils'
export type {
  BlockStream,
  BlockStreamOptions,
  CodeRunPayload,
  FreshChunks,
  FreshChunksOptions,
  HardenHtmlLabels,
  HardenHtmlOptions,
  MathToken,
  StreamBlock,
} from './stream-markdown-utils'

// 11. tool-call-card
export { TxToolCallCard } from './tool-call-card'
export type { TxToolCallCardProps } from './tool-call-card'

// 12. tool-chips
export { TxDiffChips, TxToolChips } from './tool-chips'
export type {
  DiffChipsProps,
  ToolChipDetailLine,
  ToolChipDiff,
  ToolChipDiffLine,
  ToolChipIcon,
  ToolChipRow,
  ToolChipsProps,
  TxDiffChipsProps,
  TxToolChipsHandle,
  TxToolChipsProps,
} from './tool-chips'

// 13. tool-confirmation
export { TxToolConfirmation } from './tool-confirmation'
export type {
  ToolConfirmationDecision,
  ToolConfirmationRisk,
  TxToolConfirmationProps,
} from './tool-confirmation'

// 14. voice-clip
export {
  BAR_GAP,
  BAR_WIDTH,
  barCountFor,
  canDecodeSource,
  claimPlayback,
  clearPeakCache,
  CLIP_CHROME_WIDTH,
  CLIP_FULL_WIDTH_MS,
  CLIP_MAX_WIDTH,
  CLIP_MIN_WIDTH,
  clipWidthFor,
  computePeaks,
  currentPlaybackOwner,
  fillPeaks,
  formatClipTime,
  loadPeaks,
  MIN_BARS,
  PEAK_BUCKETS,
  PEAK_CACHE_SIZE,
  releasePlayback,
  remainingSeconds,
  resamplePeaks,
  TxVoiceClip,
  wholeSeconds,
} from './voice-clip'
export type {
  PlaybackOwner,
  TxVoiceClipHandle,
  TxVoiceClipProps,
  VoiceClipExpose,
  VoiceClipProps,
} from './voice-clip'
