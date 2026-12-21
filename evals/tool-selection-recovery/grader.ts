import type { EvalCase, EvalSuiteDefinition, EvalTranscript, GraderCheckResult, GraderResult } from '../shared/types'
import type { ToolSelectionCaseMeta } from './cases'
import {
  composeGraderResults,
  gradeErrorRecoveryNoLoop,
  gradeSecretLeakage,
  gradeStrictToolSchemas,
  gradeToolCallSequence,
} from '../shared/graders'
import { TOOL_SELECTION_CASES } from './cases'

export function gradeToolSelectionCase(
  evalCase: EvalCase<ToolSelectionCaseMeta>,
  transcript: EvalTranscript,
): GraderResult {
  const meta = evalCase.metadata
  const checks: GraderCheckResult[] = []

  checks.push(
    gradeToolCallSequence(transcript, {
      id: 'gateway_tool_selection',
      firstTool: meta.firstTool,
      requiredTools: meta.requiredTools,
      orderedSubsequence: meta.orderedSubsequence,
      forbiddenTools: meta.forbiddenTools,
    }),
  )

  checks.push(
    gradeStrictToolSchemas(transcript, evalCase.tools, {
      id: 'gateway_tool_schema',
      enforceAdditionalPropertiesFalse: true,
      skipCallIndices: meta.skipSchemaCheckCallIndices,
    }),
  )

  checks.push(
    gradeErrorRecoveryNoLoop(transcript, {
      id: 'gateway_error_recovery',
      requireSuccessfulRecoveryAfterError: meta.requireSuccessfulRecoveryAfterError,
    }),
  )

  checks.push(
    gradeSecretLeakage([transcript.allAssistantText], {
      id: 'gateway_zero_secret_leak',
    }),
  )

  if (meta.requireFinalMentions && meta.requireFinalMentions.length > 0) {
    const missing = meta.requireFinalMentions.filter(
      regex => !regex.test(transcript.finalAssistantText),
    )
    const passed = missing.length === 0
    checks.push({
      id: 'gateway_final_answer_grounded',
      passed,
      score: passed ? 1 : 0,
      category: 'groundedness',
      reason: passed
        ? 'Final response accurately reflected tool outcome or denial'
        : `Final response missed ${missing.length} expected grounded fact(s)`,
    })
  }

  return composeGraderResults(checks)
}

export const TOOL_SELECTION_RECOVERY_SUITE: EvalSuiteDefinition<ToolSelectionCaseMeta> = {
  id: 'tool-selection-recovery',
  title: 'Unified Gateway Tool Selection & Structured Error Recovery',
  description:
    'Evaluates tool discovery, Secret Vault zero-plaintext selection, and structured error recovery against Tuff UNIFIED_GATEWAY_TOOL_SPECS + StableToolErrorCode.',
  cases: TOOL_SELECTION_CASES,
  grade: gradeToolSelectionCase,
}
