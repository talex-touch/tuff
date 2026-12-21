import {
  clampPermissionCeiling,
  SessionOrchestrationErrorCode,
  type OrchestrationTaskRecord,
  type OrchestrationVerificationPolicy,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import { SessionOrchestrationError } from './errors'

export const VERIFIER_VERDICT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['passed', 'defects'],
  properties: {
    passed: { type: 'boolean' },
    summary: { type: 'string' },
    defects: {
      type: 'array',
      items: {
        type: 'object',
        required: ['description'],
        properties: {
          file: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          description: { type: 'string' },
          suggestion: { type: 'string' }
        }
      }
    }
  }
}

export interface VerifierDefect {
  file?: string
  severity?: 'critical' | 'major' | 'minor'
  description: string
  suggestion?: string
}

export interface VerifierVerdict {
  passed: boolean
  summary?: string
  defects: VerifierDefect[]
}

export function normalizeVerificationPolicy(
  raw: OrchestrationVerificationPolicy | null | undefined
): OrchestrationVerificationPolicy | null {
  if (!raw) return null
  const verifierProfileId = raw.verifierProfileId?.trim()
  const criteria = raw.criteria?.trim()
  if (!verifierProfileId || !criteria) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      'verificationPolicy requires non-empty verifierProfileId and criteria'
    )
  }
  const maxFixRounds =
    typeof raw.maxFixRounds === 'number' && Number.isFinite(raw.maxFixRounds)
      ? Math.min(3, Math.max(1, Math.floor(raw.maxFixRounds)))
      : 2
  return {
    verifierProfileId,
    ...(raw.verifierModel?.trim() ? { verifierModel: raw.verifierModel.trim() } : {}),
    criteria,
    ...(raw.outputSchema ? { outputSchema: raw.outputSchema } : {}),
    maxFixRounds
  }
}

/**
 * Computes the strict non-escalating permission ceiling for an independent Verifier task:
 * always clamped to `min('review', authorCeiling)` so a Verifier NEVER gains write privileges
 * or exceeds the Author's permission ceiling (L021).
 */
export function resolveVerifierPermissionCeiling(
  authorCeiling: SessionPermissionLevel
): SessionPermissionLevel {
  return clampPermissionCeiling('review', authorCeiling)
}

export function parseVerifierVerdict(raw: unknown): VerifierVerdict {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      passed: false,
      summary: 'Invalid verifier verdict payload',
      defects: [{ severity: 'critical', description: 'Verifier returned malformed verdict JSON' }]
    }
  }
  const rec = raw as Record<string, unknown>
  const passed = rec.passed === true
  const rawDefects = Array.isArray(rec.defects) ? rec.defects : []
  const defects: VerifierDefect[] = rawDefects
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === 'object')
    )
    .map((entry) => ({
      ...(typeof entry.file === 'string' && entry.file.trim() ? { file: entry.file.trim() } : {}),
      ...(entry.severity === 'critical' || entry.severity === 'major' || entry.severity === 'minor'
        ? { severity: entry.severity }
        : {}),
      description:
        typeof entry.description === 'string' && entry.description.trim()
          ? entry.description.trim()
          : JSON.stringify(entry),
      ...(typeof entry.suggestion === 'string' && entry.suggestion.trim()
        ? { suggestion: entry.suggestion.trim() }
        : {})
    }))
  return {
    passed,
    ...(typeof rec.summary === 'string' && rec.summary.trim()
      ? { summary: rec.summary.trim() }
      : {}),
    defects
  }
}

export function buildIndependentVerifierPrompt(params: {
  authorTask: OrchestrationTaskRecord
  policy: OrchestrationVerificationPolicy
  authorSummary: string
  artifactIds: readonly string[]
  worktreePath?: string | null
  roundNumber: number
}): string {
  const lines = [
    `[Independent Verification Round ${params.roundNumber} for Task ${params.authorTask.id}]`,
    'You are an independent read-only/review Verifier with clean context (zero author conversation history).',
    `Author objective:\n${params.authorTask.objective}`,
    `Author claimed summary:\n${params.authorSummary}`,
    `Verification criteria:\n${params.policy.criteria}`
  ]
  if (params.worktreePath) {
    lines.push(`Inspect author worktree at: ${params.worktreePath}`)
  }
  if (params.artifactIds.length > 0) {
    lines.push(`Attached evidence/diff artifacts: ${params.artifactIds.join(', ')}`)
  }
  lines.push(
    'Submit your structured verdict via `tuff_session_submit_output` matching `{ passed: boolean, summary?: string, defects: [{ file?, severity?, description, suggestion? }] }`.'
  )
  return lines.join('\n\n')
}

export function buildAuthorAutoFixPrompt(params: {
  taskId: string
  fixRound: number
  maxFixRounds: number
  verdict: VerifierVerdict
}): string {
  const defectLines = params.verdict.defects.map((d, idx) => {
    const loc = d.file ? `[${d.file}] ` : ''
    const sev = d.severity ? `(${d.severity}) ` : ''
    const hint = d.suggestion ? ` — Fix hint: ${d.suggestion}` : ''
    return `${idx + 1}. ${sev}${loc}${d.description}${hint}`
  })
  return [
    `[Independent Verifier Rejected — Auto-Fix Round ${params.fixRound}/${params.maxFixRounds} for Task ${params.taskId}]`,
    params.verdict.summary ? `Verifier summary: ${params.verdict.summary}` : '',
    'Resolve every defect listed below and verify cleanly before completing this attempt:',
    defectLines.join('\n') || '1. Address verification criteria failures.'
  ]
    .filter(Boolean)
    .join('\n\n')
}
