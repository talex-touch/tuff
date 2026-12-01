import '../../styles/ai-ui/index.scss'

export { TxApprovalCard } from './approval-card'
export type {
  ApprovalAnswer,
  ApprovalAnswerMap,
  ApprovalCardProps,
  ApprovalOption,
  ApprovalQuestion,
  ApprovalQuestionType,
  TxApprovalCardHandle,
  TxApprovalCardProps,
} from './approval-card'

export { formatSize, TxAttachmentChip, TxAttachmentTray } from './attachment-tray'
export type {
  AttachmentChipProps,
  AttachmentTrayPreviewProps,
  AttachmentTrayProps,
  FileAttachmentItem,
  ImageAttachmentItem,
  TxAttachmentChipProps,
  TxAttachmentTrayProps,
} from './attachment-tray'

export { autoInk, luminance, parseColor, shade } from './bot-avatar/color'
export { OVERSCAN as BOT_AVATAR_OVERSCAN, RISE as BOT_AVATAR_RISE, draw as drawBotAvatarFrame } from './bot-avatar/draw'
export type { DrawConfig as BotAvatarDrawConfig } from './bot-avatar/draw'
export { JUMP_DEFAULTS as botAvatarJumpDefaults, Sim as BotAvatarSim, restPose } from './bot-avatar/engine'
export type { JumpConfig as BotAvatarJumpConfig, Pose as BotAvatarPose } from './bot-avatar/engine'
export {
  buildForm as bakeBotAvatarForm,
  MATCAP_SIZE as BOT_AVATAR_MATCAP_SIZE,
  PAD as BOT_AVATAR_PAD,
  SPAN as BOT_AVATAR_SPAN,
  capFrame as botAvatarCapFrame,
  tierFor as botAvatarTier,
  buildMatcap as buildBotAvatarMatcap,
  shadeTexels as shadeBotAvatarTexels,
  warmPlastic as warmBotAvatarPlastic,
} from './bot-avatar/plastic'
export type {
  Form as BotAvatarForm,
  Frame as BotAvatarFrame,
  Material as BotAvatarMaterial,
  Rig as BotAvatarRig,
} from './bot-avatar/plastic'
export {
  botAvatarFaces,
  botAvatarPalette,
  botAvatarPresets,
  botAvatarStates,
  botAvatarTypes,
} from './bot-avatar/presets'
export { SHAPE_PARTS as botAvatarParts, SHAPE_PATHS as botAvatarShapes } from './bot-avatar/shapes'
export { TxBotAvatar } from './bot-avatar/TxBotAvatar'
export type { TxBotAvatarProps } from './bot-avatar/TxBotAvatar'
export type {
  BotAvatarAttrs,
  BotAvatarFace,
  BotAvatarPreset,
  BotAvatarProps,
  BotAvatarShading,
  BotAvatarSquashEase,
  BotAvatarState,
  BotAvatarType,
} from './bot-avatar/types'

export { TxChainOfThought } from './chain-of-thought'
export type { TxChainOfThoughtProps } from './chain-of-thought'

export { TxChoiceCard } from './choice-card'
export type {
  ChoiceCardColumns,
  ChoiceCardProps,
  ChoiceOption,
  ChoiceSelectPayload,
  ChoiceStep,
  ChoiceStepLabelFormatter,
  TxChoiceCardProps,
} from './choice-card'

export { TxContextCards, TxContextChunk } from './context-cards'
export type {
  ContextCardsProps,
  ContextChunk,
  ContextChunkOpenPayload,
  ContextChunkProps,
  ContextChunkSource,
  ContextChunkTone,
  TxContextCardsProps,
  TxContextChunkProps,
} from './context-cards'

export { TxContextIndicator } from './context-indicator'
export type { TxContextIndicatorDetailContext, TxContextIndicatorProps } from './context-indicator'

export { TxFineTuneCard } from './fine-tune-card'
export type {
  FineTuneCardProps,
  FineTuneField,
  FineTuneLayout,
  FineTuneRange,
  FineTuneTypeOption,
  FineTuneValues,
  TxFineTuneCardProps,
} from './fine-tune-card'

export { TxInlineCitation } from './inline-citation'
export type { InlineCitationProps, TxInlineCitationProps } from './inline-citation'

export { TxInsightCards, TxInsightMetric } from './insight-cards'
export type {
  InsightCardsProps,
  InsightMetricProps,
  InsightMetricTone,
  InsightPage,
  TxInsightCardsHandle,
  TxInsightCardsProps,
  TxInsightMetricProps,
} from './insight-cards'

export { AI_UI_REACT_COMPONENT_IDS, AI_UI_REACT_MANIFEST } from './manifest'

export { TxMatrixLoader } from './matrix-loader/TxMatrixLoader'
export type { TxMatrixLoaderProps } from './matrix-loader/TxMatrixLoader'
export {
  MATRIX_LOADER_DEFAULT_LABELS,
  MATRIX_LOADER_ERAS,
  MATRIX_LOADER_PERIODS,
  MATRIX_LOADER_SHAPES,
  MATRIX_LOADER_SIZE_PX,
  MATRIX_LOADER_STATES,
} from './matrix-loader/types'
export type {
  MatrixLoaderEra,
  MatrixLoaderLabels,
  MatrixLoaderProps,
  MatrixLoaderShape,
  MatrixLoaderSize,
  MatrixLoaderState,
  MatrixLoaderTheme,
} from './matrix-loader/types'

export { TxMessageActions } from './message-actions'
export type { TxMessageActionsProps, TxMessageActionsSpeakState } from './message-actions'

export { TxMiko } from './miko/TxMiko'
export type { TxMikoProps } from './miko/TxMiko'
export { MIKO_DEFAULT_COLOR, MIKO_DEFAULT_LABELS } from './miko/types'
export type { MikoLabels, MikoProps, MikoSize, MikoState } from './miko/types'

export { TxModeChip } from './mode-chip'
export type { ModeChipProps, TxModeChipProps } from './mode-chip'

export { parseToken, TxPromptBar, useTokenMenu } from './prompt-bar'
export type {
  PromptBarCommand,
  PromptBarContextUsage,
  PromptBarDictationState,
  PromptBarMenuKind,
  PromptBarMenuPlacement,
  PromptBarModel,
  PromptBarProps,
  PromptBarRunStatus,
  PromptBarSendPayload,
  PromptBarSendState,
  PromptBarSource,
  PromptBarSurface,
  PromptBarToken,
  PromptBarTrayPlacement,
  PromptBarVariant,
  TokenMenuRow,
  TxPromptBarHandle,
  TxPromptBarProps,
  UseTokenMenuOptions,
  UseTokenMenuReturn,
} from './prompt-bar'

export { TxReasoningDisclosure } from './reasoning-disclosure'
export type { TxReasoningDisclosureProps } from './reasoning-disclosure'

export { TxRecommendationCard } from './recommendation-card'
export type {
  RecommendationCardProps,
  RecommendationConfidence,
  RecommendationCtaTone,
  RecommendationOption,
  TxRecommendationCardProps,
} from './recommendation-card'

export type {
  TxAiAttachment,
  TxAiAttachmentFile,
  TxAiAttachmentImage,
  TxAiChainStep,
  TxAiSourceItem,
  TxAiSuggestion,
} from './shared-types'

export { TxSources } from './sources'
export type { TxSourcesProps } from './sources'

export { TxSuggestionChips } from './suggestion-chips'
export type { TxSuggestionChipsProps } from './suggestion-chips'

export { TxTaskRows } from './task-rows'
export type {
  TaskRowDetail,
  TaskRowItem,
  TaskRowsProps,
  TaskRowStatus,
  TaskRowsVariant,
  TxTaskRowsProps,
} from './task-rows'

export { ORB_PALETTES, ORB_STATE_PALETTES } from './thinking-orb/palettes'
export { TxThinkingOrb } from './thinking-orb/TxThinkingOrb'
export type { TxThinkingOrbProps } from './thinking-orb/TxThinkingOrb'
export { ORB_STATES } from './thinking-orb/types'
export type { OrbPalette, OrbPaletteName, OrbSize, OrbState, OrbTheme, OrbVariant } from './thinking-orb/types'

export { formatElapsed, TxWorkingIndicator, useElapsed } from './working-indicator'
export type {
  TxWorkingIndicatorProps,
  UseElapsedOptions,
  WorkingIndicatorProps,
  WorkingIndicatorVariant,
} from './working-indicator'
