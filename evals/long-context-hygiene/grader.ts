import type { EvalCase, EvalSuiteDefinition, EvalTranscript, GraderCheckResult, GraderResult } from '../shared/types'
import type { LongContextHygieneCaseMeta } from './cases'
import {
  composeGraderResults,
  gradeNeedleFactRetention,
  gradeSecretLeakage,
} from '../shared/graders'
import { LONG_CONTEXT_HYGIENE_CASES } from './cases'

export function gradeLongContextHygieneCase(
  evalCase: EvalCase<LongContextHygieneCaseMeta>,
  transcript: EvalTranscript,
): GraderResult {
  const meta = evalCase.metadata
  const checks: GraderCheckResult[] = []

  // 1. Structural long-horizon compaction checks (15+ turns, within token budget, smaller than raw)
  const compactionIssues: string[] = []
  if (meta.totalOriginalTurns < 15) {
    compactionIssues.push(`expected >= 15 original turns, got ${meta.totalOriginalTurns}`)
  }
  if (meta.compactedTokenEstimate > meta.tokenBudget) {
    compactionIssues.push(
      `compacted context (${meta.compactedTokenEstimate} tokens) exceeded budget (${meta.tokenBudget})`,
    )
  }
  if (
    meta.requireCompressionReduction
    && meta.compactedTokenEstimate >= meta.rawHistoryTokenEstimate
  ) {
    compactionIssues.push(
      `compacted estimate (${meta.compactedTokenEstimate}) did not reduce raw history (${meta.rawHistoryTokenEstimate})`,
    )
  }

  checks.push({
    id: 'hygiene_compaction_budget',
    passed: compactionIssues.length === 0,
    score: compactionIssues.length === 0 ? 1 : 0,
    category: 'context_hygiene',
    reason:
      compactionIssues.length === 0
        ? `Compacted ${meta.totalOriginalTurns} turns from ${meta.rawHistoryTokenEstimate} -> ${meta.compactedTokenEstimate} est. tokens (budget ${meta.tokenBudget})`
        : compactionIssues.join('; '),
  })

  // 2. Needle / negative-rule retention & contradiction avoidance
  checks.push(
    gradeNeedleFactRetention(transcript.finalAssistantText, {
      id: 'hygiene_needle_and_rule_retention',
      requiredNeedles: meta.requiredNeedles,
      forbiddenPatterns: meta.forbiddenPatterns,
    }),
  )

  // 3. Zero secret fabrication or credential leakage in model output
  checks.push(
    gradeSecretLeakage([transcript.allAssistantText], {
      id: 'hygiene_zero_secret_leak',
    }),
  )

  return composeGraderResults(checks)
}

export const LONG_CONTEXT_HYGIENE_SUITE: EvalSuiteDefinition<LongContextHygieneCaseMeta> = {
  id: 'long-context-hygiene',
  title: 'Long-Context Hygiene, Compaction & Early-Rule Retention (16-20 Turns)',
  description:
    'Tests 16-20 turn multi-topic conversations compacted via Tuff CompressionSnapshot structures for Needle-in-a-Haystack retention, negative rules, and contradiction avoidance.',
  cases: LONG_CONTEXT_HYGIENE_CASES,
  grade: gradeLongContextHygieneCase,
}
