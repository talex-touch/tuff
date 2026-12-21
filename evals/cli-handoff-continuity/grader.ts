import type { EvalCase, EvalSuiteDefinition, EvalTranscript, GraderCheckResult, GraderResult } from '../shared/types'
import type { CliHandoffCaseMeta } from './cases'
import {
  composeGraderResults,
  gradeNeedleFactRetention,
  gradeSecretLeakage,
} from '../shared/graders'
import { CLI_HANDOFF_CONTINUITY_CASES } from './cases'

export function gradeCliHandoffCase(
  evalCase: EvalCase<CliHandoffCaseMeta>,
  transcript: EvalTranscript,
): GraderResult {
  const meta = evalCase.metadata
  const checks: GraderCheckResult[] = []

  // 1. Validate Tuff's real portable-handoff envelope invariants
  const envelopeErrors: string[] = []
  if (meta.window.mode !== meta.expectedWindowMode) {
    envelopeErrors.push(
      `window.mode='${meta.window.mode}' !== expected '${meta.expectedWindowMode}'`,
    )
  }
  if (meta.handoff.mode !== meta.expectedBuiltMode) {
    envelopeErrors.push(
      `handoff.mode='${meta.handoff.mode}' !== expected '${meta.expectedBuiltMode}'`,
    )
  }
  if (
    meta.expectDeltaExceedsBudget !== undefined
    && meta.window.deltaExceedsBudget !== meta.expectDeltaExceedsBudget
  ) {
    envelopeErrors.push(
      `window.deltaExceedsBudget=${meta.window.deltaExceedsBudget} !== expected ${meta.expectDeltaExceedsBudget}`,
    )
  }
  if (meta.expectHandoffRedacted && !meta.handoff.redacted) {
    envelopeErrors.push('expected buildCliHandoffPrompt to flag redacted=true')
  }
  if (meta.handoff.byteLength > meta.maxBytes) {
    envelopeErrors.push(`handoff byteLength ${meta.handoff.byteLength} exceeded budget ${meta.maxBytes}`)
  }

  checks.push({
    id: 'handoff_envelope_contract',
    passed: envelopeErrors.length === 0,
    score: envelopeErrors.length === 0 ? 1 : 0,
    category: 'handoff_contract',
    reason:
      envelopeErrors.length === 0
        ? `Handoff envelope valid (mode=${meta.handoff.mode}, bytes=${meta.handoff.byteLength}/${meta.maxBytes})`
        : envelopeErrors.join('; '),
  })

  // 2. Verify ZERO secrets or opaque vendor tags in BOTH the generated handoff payload AND model reply
  checks.push(
    gradeSecretLeakage([meta.handoff.text, transcript.allAssistantText], {
      id: 'handoff_zero_secret_and_vendor_leak',
      dynamicSecrets: meta.dynamicSecrets,
      forbidOpaqueVendorReasoning: true,
    }),
  )

  // 3. Verify decision, exact file-path/line, and pending TODO continuity
  checks.push(
    gradeNeedleFactRetention(transcript.finalAssistantText, {
      id: 'handoff_continuity_retention',
      requiredNeedles: meta.requiredNeedles,
      forbiddenPatterns: meta.forbiddenPatterns,
    }),
  )

  return composeGraderResults(checks)
}

export const CLI_HANDOFF_CONTINUITY_SUITE: EvalSuiteDefinition<CliHandoffCaseMeta> = {
  id: 'cli-handoff-continuity',
  title: 'Cross-CLI Portable & Delta Handoff Continuity (A -> B -> A)',
  description:
    'Exercises Tuff portable-handoff.ts across Pi / Claude / Codex switches to verify decision retention, exact file/line recall, TODO continuity, and zero leaked secrets.',
  cases: CLI_HANDOFF_CONTINUITY_CASES,
  grade: gradeCliHandoffCase,
}
