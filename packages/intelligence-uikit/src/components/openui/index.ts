export { default as TxAiOpenUI } from './TxAiOpenUI.vue'
export { OPENUI_FENCE_LANG, splitOpenUIFences } from './fences'
export type { OpenUIFenceSegment } from './fences'
export type { OpenUIAction } from './context'
export { openUIPrompt } from './prompt'
export {
  auditDesignAntiPatterns,
  buildTdsDesignArtifactPrompt,
  buildTdsDesignPrompt,
  buildTdsDirectedDesignPrompt,
  shouldInjectTdsDesignPrompt,
  TDS_DESIGN_PROMPT_MAX_BYTES,
  TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES,
  tdsDesignArtifactPrompt,
} from './tds-design-prompt'
export type {
  AuditDesignAntiPatternsOptions,
  TdsAntiPatternAuditCounts,
  TdsAntiPatternAuditReport,
  TdsAntiPatternFinding,
  TdsAntiPatternRuleId,
  TdsAntiPatternSeverity,
  TdsDirectedDesignPromptOptions,
} from './tds-design-prompt'
export {
  dealDesignDirections,
  formatDirectionPromptBlock,
  formatDirectionProposal,
  getDesignDirectionById,
  listDesignDirectionIds,
  TDS_DESIGN_DIRECTIONS,
} from './tds-direction-dealer'
export type {
  DealDesignDirectionsOptions,
  FormatDirectionProposalOptions,
  TdsDesignDirection,
  TdsDesignDirectionId,
  TdsDirectionProposal,
  TdsDirectionProposalData,
  TdsDirectionProposalOption,
  TdsLayoutArchetype,
  TdsPaletteHint,
  TdsSurfaceStyle,
  TdsThemePackId,
  TdsTypographyPairing,
} from './tds-direction-dealer'
export {
  detectTasteScenario,
  normalizeTasteScenario,
  selectTasteRules,
  TDS_TASTE_DEFAULT_MAX_BYTES,
  TDS_TASTE_RULE_CARDS,
  TDS_TASTE_SCENARIOS,
  TDS_UNIVERSAL_TASTE_GUARDRAILS,
  utf8ByteLength,
} from './tds-taste-rules'
export type {
  SelectTasteRulesOptions,
  TdsTasteRuleCard,
  TdsTasteScenario,
  TdsTasteSelectionResult,
} from './tds-taste-rules'
