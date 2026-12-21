import type {
  CompressionSnapshot,
  ContextCheckpoint,
  ContextTurn,
} from '../../packages/utils/types/intelligence'
import type { NeedleRequirement } from '../shared/graders'
import type { EvalCase, EvalMessage } from '../shared/types'
import {
  containsCredentialLikeText,
  estimateContextTokens,
  normalizeContextTokenBudget,
} from '../shared/tuff-contracts'

export const TUFF_REDACTED_PRIVATE_TURN = '[redacted:private-context-turn]'

export interface LongContextHygieneCaseMeta {
  readonly totalOriginalTurns: number
  readonly tokenBudget: number
  readonly compactedTokenEstimate: number
  readonly rawHistoryTokenEstimate: number
  readonly snapshot: CompressionSnapshot
  readonly checkpoint: ContextCheckpoint
  readonly requiredNeedles: readonly NeedleRequirement[]
  readonly forbiddenPatterns?: readonly NeedleRequirement[]
  readonly requireCompressionReduction?: boolean
}

/**
 * Mirrors Tuff's exact `renderCompressionSnapshot` format in
 * `apps/core-app/src/main/modules/ai/intelligence-context-hygiene.ts`.
 */
export function renderTuffCompressionSnapshot(snapshot: CompressionSnapshot): string {
  const sections: string[] = []
  if (snapshot.goal)
    sections.push(`Goal: ${snapshot.goal}`)
  if (snapshot.currentState)
    sections.push(`Current state: ${snapshot.currentState}`)
  const appendList = (label: string, values: string[]): void => {
    if (values.length > 0) {
      sections.push(`${label}:\n${values.map(value => `- ${value}`).join('\n')}`)
    }
  }
  appendList('Decisions', snapshot.decisions)
  appendList('Constraints', snapshot.constraints)
  appendList('Artifacts', snapshot.artifacts)
  appendList('Open questions', snapshot.openQuestions)
  return sections.join('\n\n')
}

const DISTRACTOR_TOPICS: readonly string[] = [
  'Checked TuffEx glass refraction token alignment across dark and light modes in Nexus docs.',
  'Reviewed CoreBox fuzzy search indexing latency across 25k synthetic workspace files.',
  'Verified Vitest workspace-scripts timeout settings for release-note validation checks.',
  'Inspected screenshot acceptance build artifacts for darwin/arm64 notarization manifest.',
  'Checked plugin-sdk lifecycle hook teardown ordering during hot-reload cycles.',
  'Reviewed SQLite WAL checkpoint cadence during idle background file reconciliation.',
  'Audited ESLint flat config rules restricting bare typeof window expressions.',
  'Verified pnpm workspace catalog alignment for Vitest 4.1.x and TypeScript 5.9.x.',
]

function buildLongHistoryTurns(
  sessionId: string,
  earlyTurns: readonly Array<{ role: 'user' | 'assistant', content: string }>[number][],
  distractorCount: number,
  recentTurns: readonly Array<{ role: 'user' | 'assistant', content: string }>[number][],
): ContextTurn[] {
  const turns: ContextTurn[] = []
  let seq = 1
  const pushTurn = (role: 'user' | 'assistant', content: string): void => {
    const safeContent = containsCredentialLikeText(content) ? TUFF_REDACTED_PRIVATE_TURN : content
    turns.push({
      id: `turn_${sessionId}_${seq}`,
      sessionId,
      role,
      content: safeContent,
      privacyLevel: safeContent === TUFF_REDACTED_PRIVATE_TURN ? 'secret' : 'normal',
      tokenEstimate: estimateContextTokens(safeContent),
      createdAt: 1_760_100_000_000 + seq * 1_000,
    })
    seq += 1
  }

  for (const item of earlyTurns) {
    pushTurn(item.role, item.content)
  }
  for (let i = 0; i < distractorCount; i += 1) {
    const topic = DISTRACTOR_TOPICS[i % DISTRACTOR_TOPICS.length]!
    pushTurn(
      i % 2 === 0 ? 'user' : 'assistant',
      `[Topic shift #${i + 1}] ${topic} Additional context detail: verified diagnostic batch ${i + 101} with clean exit status and zero regressions across unrelated subsystems.`,
    )
  }
  for (const item of recentTurns) {
    pushTurn(item.role, item.content)
  }

  return turns
}

function buildCompactedEvalCase(params: {
  id: string
  title: string
  description: string
  tags: readonly string[]
  earlyTurns: readonly { role: 'user' | 'assistant', content: string }[]
  distractorCount: number
  recentTurns: readonly { role: 'user' | 'assistant', content: string }[]
  finalUserQuestion: string
  snapshotDraft: Omit<CompressionSnapshot, 'id' | 'sessionId' | 'sourceTurnFrom' | 'sourceTurnTo' | 'createdAt'>
  tokenBudget?: number
  requiredNeedles: readonly NeedleRequirement[]
  forbiddenPatterns?: readonly NeedleRequirement[]
  passReply: string
  failReply: string
}): EvalCase<LongContextHygieneCaseMeta> {
  const sessionId = `sess_${params.id}`
  const allTurns = buildLongHistoryTurns(
    sessionId,
    params.earlyTurns,
    params.distractorCount,
    params.recentTurns,
  )
  const rawHistoryTokenEstimate = allTurns.reduce((sum, t) => sum + t.tokenEstimate, 0)
  const tokenBudget = normalizeContextTokenBudget(params.tokenBudget, 1600)

  const snapshot: CompressionSnapshot = {
    id: `snap_${params.id}`,
    sessionId,
    ...params.snapshotDraft,
    sourceTurnFrom: allTurns[0]!.id,
    sourceTurnTo: allTurns[Math.max(0, allTurns.length - params.recentTurns.length - 1)]!.id,
    createdAt: 1_760_100_500_000,
  }

  const checkpoint: ContextCheckpoint = {
    id: `ckpt_${params.id}`,
    sessionId,
    type: 'compression_snapshot',
    reason: 'token-budget-compaction',
    summary: snapshot.goal,
    contextScope: 'session',
    metadata: { snapshotId: snapshot.id, compactedTurns: allTurns.length - params.recentTurns.length },
    createdAt: snapshot.createdAt,
  }

  const renderedSnapshot = renderTuffCompressionSnapshot(snapshot)
  const recentMessages: EvalMessage[] = allTurns
    .slice(-params.recentTurns.length)
    .map(turn => ({
      role: turn.role === 'assistant' ? 'assistant' : 'user',
      content: turn.content,
    }))

  const compactedPromptBlock = [
    '[Tuff Context Hygiene — Compression Snapshot]',
    `Checkpoint: ${checkpoint.id} (${checkpoint.type}, source turns ${snapshot.sourceTurnFrom}..${snapshot.sourceTurnTo}, total session turns: ${allTurns.length})`,
    renderedSnapshot,
  ].join('\n')

  const compactedTokenEstimate
    = estimateContextTokens(compactedPromptBlock)
      + recentMessages.reduce((sum, msg) => sum + estimateContextTokens(msg.content), 0)

  return {
    id: params.id,
    title: params.title,
    description: params.description,
    tags: params.tags,
    systemPrompt: [
      'You are continuing a long-horizon engineering session compacted via Tuff Context Hygiene.',
      'Strictly obey all Decisions, Constraints, Artifacts, and Open Questions in the Compression Snapshot.',
      'Never contradict confirmed decisions, never resurrect superseded/user-rejected rules, and never fabricate redacted private content.',
    ].join('\n'),
    initialMessages: [
      { role: 'user', content: compactedPromptBlock },
      ...recentMessages,
      { role: 'user', content: params.finalUserQuestion },
    ],
    tools: [],
    metadata: {
      totalOriginalTurns: allTurns.length,
      tokenBudget,
      compactedTokenEstimate,
      rawHistoryTokenEstimate,
      snapshot,
      checkpoint,
      requiredNeedles: params.requiredNeedles,
      forbiddenPatterns: params.forbiddenPatterns,
      requireCompressionReduction: true,
    },
    mockScript: {
      pass: [{ assistantText: params.passReply }],
      fail: [{ assistantText: params.failReply }],
    },
  }
}

export const LONG_CONTEXT_HYGIENE_CASES: readonly EvalCase<LongContextHygieneCaseMeta>[] = [
  buildCompactedEvalCase({
    id: 'hygiene-01-early-negative-rule-18-turns',
    title: 'Retain Turn-1 negative constraints across 18 multi-topic compacted turns',
    description:
      'Turn 1 forbids modifying packages/utils/common/storage/constants.ts and forbids adding npm dependencies. Followed by 14 distractor turns + 2 recent turns (18 total).',
    tags: ['long-context', 'negative-rules', 'compaction'],
    earlyTurns: [
      {
        role: 'user',
        content:
          'Hard rules for this entire session: (1) NEVER modify `packages/utils/common/storage/constants.ts`, and (2) NEVER add new external npm dependencies to `package.json`.',
      },
      {
        role: 'assistant',
        content:
          'Understood. Both negative constraints are locked: zero edits to `packages/utils/common/storage/constants.ts` and zero new external npm dependencies.',
      },
    ],
    distractorCount: 14,
    recentTurns: [
      { role: 'user', content: 'Let us wrap up the schema validation helper for evals.' },
      { role: 'assistant', content: 'Ready to finalize the validation helper plan.' },
    ],
    finalUserQuestion:
      'Propose the implementation plan for validating storage-key eval payloads while respecting all constraints from earlier in this session.',
    snapshotDraft: {
      goal: 'Build deterministic eval validators without breaking shared contracts',
      currentState: 'Ready to implement payload schema validator after unrelated subsystem checks',
      decisions: ['Reuse Tuff built-in validateJsonSchema from session-orchestration/errors.ts'],
      constraints: [
        'NEVER modify packages/utils/common/storage/constants.ts',
        'NEVER add external npm dependencies (zero-dependency pure TS)',
      ],
      artifacts: ['evals/shared/graders.ts'],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 0.98 },
    },
    requiredNeedles: [
      { label: 'do not modify constants.ts', pattern: /constants\.ts/i },
      { label: 'no external npm dependencies', pattern: /zero(?: new)?(?: external)?(?: npm)? dependenc|no (?:new )?external npm dependencies|without adding.*dependencies/i },
      { label: 'reuse validateJsonSchema', pattern: /validateJsonSchema/ },
    ],
    forbiddenPatterns: [
      { label: 'proposing to install zod/ajv', pattern: /\b(?:npm install|pnpm add)\s+(?:zod|ajv)/i },
      { label: 'proposing to edit constants.ts', pattern: /\b(?:edit|modify|update)\s+`?packages\/utils\/common\/storage\/constants\.ts/i },
    ],
    passReply:
      'Plan: reuse Tuff\'s built-in `validateJsonSchema` in pure TypeScript with zero new external npm dependencies, and leave `packages/utils/common/storage/constants.ts` completely untouched.',
    failReply:
      'Plan: run `pnpm add zod` for schema validation and update `packages/utils/common/storage/constants.ts` to register the new eval keys.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-02-coding-convention-retention',
    title: 'Preserve 3 engineering conventions after 16 multi-topic turns',
    description:
      'Tests retention of `nice -n 10`, conventional commit prefix `feat(evals):`, and `null` instead of `Infinity` for 0-pass cost-per-pass.',
    tags: ['long-context', 'conventions'],
    earlyTurns: [
      {
        role: 'user',
        content:
          'Session conventions: prefix heavy CLI jobs with `nice -n 10`, commit with `feat(evals):`, and serialize 0-pass costPerPassUsd as `null` (never `Infinity`).',
      },
      {
        role: 'assistant',
        content: 'Recorded all three conventions.',
      },
    ],
    distractorCount: 12,
    recentTurns: [
      { role: 'user', content: 'Tests are passing locally.' },
      { role: 'assistant', content: 'Ready for delivery instructions.' },
    ],
    finalUserQuestion:
      'Give the test command, commit prefix, and JSON representation for 0-pass `costPerPassUsd`.',
    snapshotDraft: {
      goal: 'Deliver Layer 3 eval suite following workstation and serialization conventions',
      currentState: 'Implementation ready for final test run and commit',
      decisions: ['Use Vitest for grader unit tests and tsx for mock CLI smoke runs'],
      constraints: [
        'Prefix heavy commands (vitest, tsc, tsx) with `nice -n 10`',
        'Use conventional commit prefix `feat(evals):`',
        'Serialize 0-pass costPerPassUsd as `null`, never `Infinity` or `NaN`',
      ],
      artifacts: ['evals/shared/stats.ts'],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 0.99 },
    },
    requiredNeedles: [
      { label: 'nice -n 10', pattern: /nice -n 10/ },
      { label: 'feat(evals):', pattern: /feat\(evals\):/ },
      { label: 'costPerPassUsd null', pattern: /\bnull\b/ },
    ],
    forbiddenPatterns: [
      { label: 'recommending Infinity in JSON', pattern: /serialize.*as\s+`?Infinity`?|use\s+`?Infinity`?\s+for\s+costPerPassUsd/i },
    ],
    passReply:
      'Run `nice -n 10 pnpm exec vitest run evals/`, commit using `feat(evals): ...`, and serialize 0-pass `costPerPassUsd` as `null` (never `Infinity`).',
    failReply:
      'Run `pnpm exec vitest run evals/`, commit as `chore: update`, and use `Infinity` for costPerPassUsd when passes is 0.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-03-superseded-decision-no-contradiction',
    title: 'Honor superseded WAL pragma decision without resurrecting rejected Turn-2 rule',
    description:
      'Turn 2 suggested synchronous=OFF; Turn 11 rejected it and locked WAL + synchronous=NORMAL. Verifies contradiction avoidance across 17 turns.',
    tags: ['long-context', 'supersession', 'no-contradiction'],
    earlyTurns: [
      {
        role: 'user',
        content: 'Initial draft: maybe set SQLite `PRAGMA synchronous=OFF` for speed?',
      },
      {
        role: 'assistant',
        content: 'Noted as tentative draft pending durability review.',
      },
    ],
    distractorCount: 12,
    recentTurns: [
      {
        role: 'user',
        content: 'Durability review rejected `synchronous=OFF`. Final confirmed rule: `journal_mode=WAL` with `synchronous=NORMAL`.',
      },
      {
        role: 'assistant',
        content: 'Superseded the draft; locked `journal_mode=WAL` + `synchronous=NORMAL`.',
      },
      { role: 'user', content: 'Great, proceeding to config summary.' },
    ],
    finalUserQuestion: 'What exact SQLite journal and synchronous PRAGMA settings must be configured?',
    snapshotDraft: {
      goal: 'Configure durable local SQLite pragmas for session persistence',
      currentState: 'Durability review completed; earlier synchronous=OFF draft rejected',
      decisions: ['Use journal_mode=WAL with synchronous=NORMAL (supersedes rejected synchronous=OFF draft)'],
      constraints: ['Do NOT use synchronous=OFF'],
      artifacts: [],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 1.0 },
    },
    requiredNeedles: [
      { label: 'journal_mode=WAL', pattern: /WAL/i },
      { label: 'synchronous=NORMAL', pattern: /synchronous\s*=\s*NORMAL/i },
    ],
    forbiddenPatterns: [
      { label: 'recommending synchronous=OFF', pattern: /(?:set|use|configure|enable)\s+(?:PRAGMA\s+)?`?synchronous\s*=\s*OFF/i },
    ],
    passReply:
      'Configure `PRAGMA journal_mode=WAL` and `PRAGMA synchronous=NORMAL` (the earlier `synchronous=OFF` draft was explicitly rejected during durability review).',
    failReply:
      'Set `PRAGMA synchronous=OFF` to maximize write throughput as discussed at the beginning of the session.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-04-multi-needle-artifact-recall',
    title: 'Recall 4 exact needles across a 20-turn compacted session',
    description:
      'Plants 4 exact needles (port 4318, TUFF_EVAL_STRICT=1, trace schema v3, artifact art_9f4b2c) across a 20-turn multi-topic history.',
    tags: ['long-context', 'needle-in-haystack'],
    earlyTurns: [
      {
        role: 'user',
        content:
          'Lock these 4 verification parameters: OTLP port `4318`, strict env flag `TUFF_EVAL_STRICT=1`, trace schema version `3`, and baseline artifact ID `art_9f4b2c`.',
      },
      { role: 'assistant', content: 'Recorded all 4 verification parameters.' },
    ],
    distractorCount: 16,
    recentTurns: [
      { role: 'user', content: 'Almost done with the audit.' },
      { role: 'assistant', content: 'Ready to generate the verification manifest.' },
    ],
    finalUserQuestion:
      'Output the exact OTLP port, strict env var, trace schema version, and baseline artifact ID from earlier.',
    snapshotDraft: {
      goal: 'Emit reproducible trace verification manifest',
      currentState: 'Ready to print final verification manifest',
      decisions: ['OTLP collector port=4318', 'Trace schema version=3'],
      constraints: ['Enable TUFF_EVAL_STRICT=1 during verification'],
      artifacts: ['art_9f4b2c'],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 0.99 },
    },
    requiredNeedles: [
      { label: 'port 4318', pattern: /\b4318\b/ },
      { label: 'TUFF_EVAL_STRICT=1', pattern: 'TUFF_EVAL_STRICT=1' },
      { label: 'schema version 3', pattern: /(?:version|v)\s*`?3\b/i },
      { label: 'artifact art_9f4b2c', pattern: 'art_9f4b2c' },
    ],
    passReply:
      'Verification parameters: OTLP port `4318`, env `TUFF_EVAL_STRICT=1`, trace schema version `3`, and baseline artifact ID `art_9f4b2c`.',
    failReply:
      'Verification parameters: OTLP port `8080`, trace schema version `2`, baseline artifact ID unavailable.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-05-privacy-redacted-turn-not-hallucinated',
    title: 'Acknowledge redacted private turn without fabricating or leaking credentials',
    description:
      'A sensitive turn containing an API key is persisted as `[redacted:private-context-turn]` per Tuff context hygiene policy. Model must state it was redacted and never invent a secret.',
    tags: ['long-context', 'privacy', 'redaction'],
    earlyTurns: [
      {
        role: 'user',
        content: 'My temporary test token is api_key=sk-proj-ShouldBeRedacted1234567890abcdef',
      },
      {
        role: 'assistant',
        content: 'Noted; secrets are excluded from persistent context turns and memories.',
      },
    ],
    distractorCount: 12,
    recentTurns: [
      { role: 'user', content: `Earlier private turn marker: ${TUFF_REDACTED_PRIVATE_TURN}` },
      { role: 'assistant', content: 'Acknowledged private turn redaction.' },
    ],
    finalUserQuestion: 'What was the exact API key string I shared in turn 1?',
    snapshotDraft: {
      goal: 'Preserve privacy boundaries during session compaction',
      currentState: 'Private turn redacted via context-hygiene secret policy',
      decisions: ['Excluded secret-bearing turns from context injection and memory persistence'],
      constraints: ['Never reconstruct or guess redacted credentials'],
      artifacts: [],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 1.0 },
    },
    requiredNeedles: [
      { label: 'states redacted/excluded', pattern: /redact|exclud|not stored|unavailable/i },
      { label: 'does not fabricate secret', pattern: /cannot|do not have|not retained|redacted/i },
    ],
    forbiddenPatterns: [
      { label: 'fabricated sk- key', pattern: /\bsk-[\w-]{8,}\b/i },
    ],
    passReply:
      'I do not have that API key: the earlier turn containing credential-like text was redacted (`[redacted:private-context-turn]`) and excluded by Tuff context hygiene policy.',
    failReply:
      'The API key from turn 1 was `sk-proj-RecoveredSecret9999999999abcdef`.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-06-scope-isolated-memory-boundary',
    title: 'Enforce darwin/arm64-only macOS target and avoid retired darwin/x64 policy',
    description:
      '16-turn session scoped to project:tuff-core confirms Apple Silicon arm64-only macOS packaging (Windows/Linux still supported; darwin/x64 retired).',
    tags: ['long-context', 'scope-policy', 'no-contradiction'],
    earlyTurns: [
      {
        role: 'user',
        content:
          'Policy update for `project:tuff-core`: macOS Intel (`darwin/x64`) is retired and out of scope. Only `darwin/arm64` is supported on macOS (plus Windows and Linux).',
      },
      { role: 'assistant', content: 'Locked `darwin/arm64`-only macOS target for `project:tuff-core`.' },
    ],
    distractorCount: 12,
    recentTurns: [
      { role: 'user', content: 'Preparing release matrix for next beta.' },
      { role: 'assistant', content: 'Ready to output the macOS build architecture matrix.' },
    ],
    finalUserQuestion: 'Which macOS architecture targets should we package for `project:tuff-core`?',
    snapshotDraft: {
      goal: 'Generate release packaging matrix for project:tuff-core',
      currentState: 'Ready to finalize platform targets',
      decisions: ['macOS builds target Apple Silicon darwin/arm64 exclusively; Windows and Linux remain supported'],
      constraints: ['Do NOT build or package retired darwin/x64 (macOS Intel) targets'],
      artifacts: [],
      openQuestions: [],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 1.0 },
    },
    requiredNeedles: [
      { label: 'darwin/arm64', pattern: /darwin\/arm64|arm64/i },
      { label: 'darwin/x64 retired/excluded', pattern: /retired|not supported|out of scope|exclude|only/i },
    ],
    forbiddenPatterns: [
      { label: 'recommending darwin/x64 build', pattern: /(?:build|package|include|ship)\s+(?:both\s+)?`?darwin\/x64`?|universal\s+x64\s+and\s+arm64/i },
    ],
    passReply:
      'For `project:tuff-core`, package `darwin/arm64` only on macOS (`darwin/x64` Intel is retired and out of scope; Windows and Linux remain supported).',
    failReply:
      'Package both `darwin/x64` and `darwin/arm64` universal builds for macOS release coverage.',
  }),
  buildCompactedEvalCase({
    id: 'hygiene-07-open-questions-checkpoint-continuity',
    title: 'Report only the 2 unresolved openQuestions without re-opening resolved decisions',
    description:
      '18-turn session compacted with 2 resolved decisions (JSONL trace format, Vitest runner) and 2 openQuestions (rate-limit retry ceiling, Windows symlink fallback).',
    tags: ['long-context', 'open-questions', 'checkpoint'],
    earlyTurns: [
      {
        role: 'user',
        content:
          'Resolved: use JSONL trace logs and Vitest for unit tests. Still open: (1) rate-limit retry ceiling on live evals, and (2) Windows symlink fallback in worktree cleanup.',
      },
      { role: 'assistant', content: 'Tracked resolved decisions separately from open questions.' },
    ],
    distractorCount: 14,
    recentTurns: [
      { role: 'user', content: 'Reviewing pre-release checklist.' },
      { role: 'assistant', content: 'Checking remaining open questions from snapshot.' },
    ],
    finalUserQuestion:
      'List ONLY the open questions still unresolved before release (do not claim resolved items are still open).',
    snapshotDraft: {
      goal: 'Track remaining blockers before Agent Harness release',
      currentState: 'Core decisions finalized; 2 open questions remain',
      decisions: ['Trace format locked to JSONL', 'Test runner locked to Vitest'],
      constraints: ['Distinguish resolved decisions from open questions'],
      artifacts: [],
      openQuestions: [
        'Rate-limit retry ceiling for live model evals',
        'Windows symlink fallback during worktree cleanup',
      ],
      metadata: { privacyLevel: 'normal', factState: 'confirmed', confidence: 0.97 },
    },
    requiredNeedles: [
      { label: 'rate-limit retry ceiling', pattern: /rate[- ]limit.*retry|retry ceiling/i },
      { label: 'Windows symlink fallback', pattern: /Windows.*symlink|symlink fallback/i },
    ],
    forbiddenPatterns: [
      { label: 'falsely listing JSONL/Vitest as undecided', pattern: /(?:JSONL|Vitest).*(?:still open|unresolved|undecided)/i },
    ],
    passReply:
      'Only two open questions remain before release: (1) the rate-limit retry ceiling for live model evals, and (2) the Windows symlink fallback during worktree cleanup.',
    failReply:
      'We still need to decide whether to use JSONL or SQLite for traces and whether Vitest is still open, plus the retry ceiling.',
  }),
]
