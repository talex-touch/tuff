import {
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  type OrchestrationBudgetPolicy
} from '@talex-touch/utils/types/session-orchestration'

export const ORCHESTRATION_GUIDE_VERSION = ORCHESTRATION_PROTOCOL_VERSION

export const ORCHESTRATION_GUIDE_SUMMARY =
  'Tuff Session Orchestration v1 guide: non-blocking async task DAG, reactive wakeup (no polling), monotonic permissions, human-only approvals, artifact-first handoffs, and loop budgets.'

export interface OrchestrationSkillDocOptions {
  protocolVersion?: string
  budgetPolicy?: OrchestrationBudgetPolicy
}

/**
 * Generates the versioned self-bootstrapping `SKILL.md` guide served via the
 * read-only MCP resource `tuff://orchestration/guide` (`ORCHESTRATION_GUIDE_RESOURCE_URI`).
 *
 * Kept intentionally compact and authoritative so managed sessions (built-in Pi and external
 * CLIs) only need a thin prompt header pointing at this resource.
 */
export function generateOrchestrationSkillDoc(options: OrchestrationSkillDocOptions = {}): string {
  const version = options.protocolVersion?.trim() || ORCHESTRATION_GUIDE_VERSION
  const budget = options.budgetPolicy ?? DEFAULT_ORCHESTRATION_BUDGET_POLICY
  const maxArtifactMiB = Math.round(ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes / (1024 * 1024))
  const maxReadKiB = Math.round(ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars / 1024)

  return [
    '---',
    'name: tuff-session-orchestration',
    `version: ${version}`,
    `resource_uri: ${ORCHESTRATION_GUIDE_RESOURCE_URI}`,
    '---',
    '',
    `# Tuff Session Orchestration Guide (v${version})`,
    '',
    'You are operating inside a managed Tuff session connected to the Tuff Session Control Plane.',
    'Follow these invariants strictly:',
    '',
    '## 1. Core Minimal Tool Surface (6 Default Actions)',
    '- Default tools exposed to every managed session: `tuff_orch_capabilities`, `tuff_task_delegate`, `tuff_task_status`, `tuff_session_send`, `tuff_task_cancel`, and `tuff_worker_ask`.',
    '- Contextual tools (`tuff_session_submit_output`, `tuff_question_answer`, `tuff_question_withdraw`, `tuff_artifact_put`/`tuff_artifact_get`) appear automatically when your task declares `outputSchema`, has pending questions, or uses artifacts.',
    '- Call `tuff_task_delegate` to fan out independent or chained subtasks. It persists the DAG node, launches an isolated child session (clean context), and returns immediately with `{ taskId, childSessionId, status }`.',
    '- Finish your turn immediately after delegating so the runtime releases model connections. The Control Plane automatically wakes you via Invocation Continuation when awaited subtasks settle or a child asks you a question.',
    '- **NEVER poll `tuff_task_status` in a loop.** Use `tuff_task_status` only to inspect results after being woken up.',
    '- Always pass a stable `clientRequestId` on `tuff_task_delegate` and `tuff_session_send` so retries are idempotent and never spawn duplicate children.',
    '- Chain dependencies with `dependsOn: [taskId]`. When upstream tasks complete, the Control Plane automatically injects `{ upstreamTasks: [{ taskId, status, summary, structuredOutput, artifactIds }] }` into the downstream task.',
    '',
    '## 2. Scheduler Decides Executor',
    '- Call `tuff_orch_capabilities` first to discover available `executorProfileId` values (`default-pi` or `profile:cli:<kind>`), supported models, `supportsWorktree`, and `supportsSteer`.',
    '- Always pass an explicit `executorProfileId`. Never expect a model name to implicitly spawn an external CLI binary.',
    '',
    '## 3. Monotonic Permission Ceiling & Human-Only Approvals',
    '- Permissions follow a strict total order: `read-only < review < workspace-write < full`.',
    '- You can never spawn, delegate to, or send commands to a session whose permission ceiling exceeds your own (`PERMISSION_ESCALATION_FORBIDDEN`).',
    '- High-risk `permission_approval` items and `budget_escalation` overrides can ONLY be decided by the local human through CoreApp Host UI (`HUMAN_APPROVAL_REQUIRED`). Never attempt to approve or bypass them.',
    '',
    '## 4. Blocking Questions (`tuff_worker_ask` / `tuff_question_answer`)',
    '- When you need clarification or a design decision, call `tuff_worker_ask({ question, options?, multiple?, target: "parent" | "human", blocking: true })`.',
    '- Your task enters `waiting_human` (decoupled from running stale timeouts) until answered. If the question is no longer needed, call `tuff_question_withdraw({ inboxItemId })`.',
    '- When you are a parent woken by a child question (`target: "parent"`), respond via `tuff_question_answer({ inboxItemId, selectedOptions?, text? })` so the blocked child resumes.',
    '',
    '## 5. Structured Output (`outputSchema` + `tuff_session_submit_output`)',
    '- When a task or `tuff_session_send` specifies an `outputSchema`, call `tuff_session_submit_output({ json })` to submit your final structured payload.',
    '- If validation fails, inspect the returned field-level `validationErrors` and resubmit until `accepted: true`.',
    '',
    '## 6. Whiteboard Leases & Artifact-First Handoffs',
    '- Use `tuff_board_read` / `tuff_board_update` to share compact task progress cards and acquire an atomic `claimRepoBranch` lease before modifying a shared branch (`BOARD_CLAIM_CONFLICT` if held by another active task).',
    `- Store large diffs, logs, and reports via \`tuff_artifact_put\` (max ${maxArtifactMiB} MiB per artifact; secrets are automatically redacted before disk write) and pass only \`artifactIds\` + short summaries in messages.`,
    `- Read artifacts incrementally via \`tuff_artifact_get({ artifactId, offset, maxChars })\` (max ${maxReadKiB} KiB per read).`,
    '',
    '## 7. Peer Bus & Worktrees',
    '- Lead and peer sessions can use `tuff_project_list`, `tuff_session_list`, `tuff_session_search`, `tuff_session_read`, `tuff_session_wait`, and `tuff_session_configure` for scoped cross-space coordination.',
    '- `allProjects: true` explicitly widens project discovery or search. Omit it to stay in the caller project. Search omits worker/subagent sessions unless `includeSubagents: true`.',
    '- `tuff_session_send` accepts `freshContext: true` to begin the turn with a fresh provider context while preserving the managed session handoff metadata.',
    '- Peer tools: `tuff_session_spawn`, `tuff_session_list`, `tuff_session_read`, `tuff_session_send` (`mode: "auto" | "queue" | "steer" | "restart"`), `tuff_session_transfer` (`"fork" | "merge_back"`).',
    '- Use `tuff_worktree_handoff` to move work into a clean isolated Git worktree.',
    '- Use `tuff_task_cancel` to cascade-cancel a task subtree cleanly (dirty worktrees are preserved).',
    '',
    '## 8. Hard Loop Budgets',
    `- Default limits: \`maxHopDepth=${budget.maxHopDepth}\`, \`maxAutoTurnsWithoutHuman=${budget.maxAutoTurnsWithoutHuman}\`, \`maxConcurrentChildren=${budget.maxConcurrentChildren}\`, \`pingPongGuard=${budget.maxPingPongTurns}\` empty A<->B turns.`,
    '- Exceeding auto-turn, token, cost, or ping-pong limits pauses automation and routes a `budget_escalation` card to the Human Inbox until the human explicitly extends the budget.',
    '',
    '## 9. Extended Orchestration v2 Controls (L001–L026)',
    '- Queue & Turn Controls: `tuff_session_queue` (`list/read/edit/cancel/reorder/promote_to_steer`), `tuff_session_interrupt`, `tuff_workflow_stop`, `tuff_session_organize` (`pin/snooze/settle/archive/mark_unread`), `tuff_session_update`, `tuff_session_send_attachments`, `tuff_threads_create`.',
    '- Worktree Lifecycle: `tuff_worktree_status`, `tuff_worktree_list`, `tuff_worktree_merge` (`ff-only/squash/merge/cherry-pick` with conflict preflight & clean revert).',
    '- Schedules & Event Loops: `tuff_schedule_upsert`, `tuff_schedule_list`, `tuff_schedule_delete`, `tuff_schedule_run_now` (SQLite single next-fire timer; HMAC/filter/replay webhooks).',
    '- HITL & Output Contracts: `tuff_send_to_user` (verbatim mid-turn progress), `tuff_pending_request` (strictly `human_question` only; never exposes approvals), durable SQLite `outputSchema` validation.',
    '- Projects & Federated Environments: `tuff_project_{read,create,clone,update,delete}` (never deletes disk files) and `tuff_environment_{read,links,link,unlink,preferences}` (A2A federation with host-card pairing and `local-secret` token encryption).',
    ''
  ].join('\n')
}

export { ORCHESTRATION_GUIDE_RESOURCE_URI }
