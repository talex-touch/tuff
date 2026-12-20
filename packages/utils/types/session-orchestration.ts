import type { AiRuntimeProviderId } from "./ai-orchestrator";

/**
 * Shared domain contracts for Tuffer Session Orchestration v1.
 *
 * Enforces:
 * - Strict total order for monotonic permission ceilings (`read-only < review < workspace-write < full`).
 * - Clear separation between human-only `permission_approval` and `human_question` inbox entries.
 * - Bounded local-only persistence & artifact metadata contracts.
 */

export const SESSION_PERMISSION_LEVELS = [
  "read-only",
  "review",
  "workspace-write",
  "full",
] as const;

export type SessionPermissionLevel = (typeof SESSION_PERMISSION_LEVELS)[number];

const SESSION_PERMISSION_RANK: Readonly<Record<SessionPermissionLevel, number>> = Object.freeze({
  "read-only": 0,
  review: 1,
  "workspace-write": 2,
  full: 3,
});

export function isSessionPermissionLevel(value: unknown): value is SessionPermissionLevel {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SESSION_PERMISSION_RANK, value)
  );
}

export function normalizeSessionPermissionLevel(
  value: unknown,
  fallback: SessionPermissionLevel = "review",
): SessionPermissionLevel {
  return isSessionPermissionLevel(value) ? value : fallback;
}

/**
 * Total-order comparator over {@link SessionPermissionLevel}:
 * `read-only < review < workspace-write < full`.
 */
export function comparePermissionLevel(
  a: SessionPermissionLevel,
  b: SessionPermissionLevel,
): -1 | 0 | 1 {
  const rankA = SESSION_PERMISSION_RANK[a];
  const rankB = SESSION_PERMISSION_RANK[b];
  if (rankA < rankB) return -1;
  if (rankA > rankB) return 1;
  return 0;
}

export function isPermissionWithinCeiling(
  requested: SessionPermissionLevel,
  ceiling: SessionPermissionLevel,
): boolean {
  return comparePermissionLevel(requested, ceiling) <= 0;
}

/**
 * Monotonically clamps a requested permission level so it never exceeds `ceiling`.
 * When `requested` is omitted, inherits `ceiling`.
 */
export function clampPermissionCeiling(
  requested: SessionPermissionLevel | undefined,
  ceiling: SessionPermissionLevel,
): SessionPermissionLevel {
  if (!requested) return ceiling;
  return comparePermissionLevel(requested, ceiling) <= 0 ? requested : ceiling;
}

export const ORCHESTRATION_SESSION_ROLES = ["lead", "worker", "peer"] as const;
export type OrchestrationSessionRole = (typeof ORCHESTRATION_SESSION_ROLES)[number];

export const ORCHESTRATION_SESSION_STATES = [
  "idle",
  "working",
  "waiting_human",
  "handed_off",
  "completed",
  "failed",
  "cancelled",
] as const;
export type OrchestrationSessionState = (typeof ORCHESTRATION_SESSION_STATES)[number];

export const ORCHESTRATION_TASK_STATUSES = [
  "pending",
  "ready",
  "dispatched",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
] as const;
export type OrchestrationTaskStatus = (typeof ORCHESTRATION_TASK_STATUSES)[number];

const TERMINAL_TASK_STATUSES: ReadonlySet<OrchestrationTaskStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export function isTerminalOrchestrationTaskStatus(status: OrchestrationTaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status);
}

export const ORCHESTRATION_INBOX_KINDS = [
  "permission_approval",
  "human_question",
  "budget_escalation",
] as const;
export type OrchestrationInboxKind = (typeof ORCHESTRATION_INBOX_KINDS)[number];

export const ORCHESTRATION_INBOX_STATUSES = [
  "pending",
  "answered",
  "withdrawn",
  "expired",
] as const;
export type OrchestrationInboxStatus = (typeof ORCHESTRATION_INBOX_STATUSES)[number];

export const ORCHESTRATION_BOARD_STATUSES = [
  "open",
  "in_progress",
  "blocked",
  "completed",
  "cancelled",
] as const;
export type OrchestrationBoardStatus = (typeof ORCHESTRATION_BOARD_STATUSES)[number];

export const ORCHESTRATION_ARTIFACT_KINDS = [
  "diff",
  "report",
  "log",
  "json",
  "markdown",
  "text",
] as const;
export type OrchestrationArtifactKind = (typeof ORCHESTRATION_ARTIFACT_KINDS)[number];

export const ORCHESTRATION_SEND_MODES = ["auto", "queue", "steer", "restart"] as const;
export type OrchestrationSendMode = (typeof ORCHESTRATION_SEND_MODES)[number];

export const ORCHESTRATION_TRANSFER_ACTIONS = ["fork", "merge_back"] as const;
export type OrchestrationTransferAction = (typeof ORCHESTRATION_TRANSFER_ACTIONS)[number];

export const ORCHESTRATION_PROTOCOL_VERSION = "1.0.0";
export const ORCHESTRATION_GUIDE_RESOURCE_URI = "tuff://orchestration/guide";

export const SessionOrchestrationErrorCode = {
  Disabled: "SESSION_ORCHESTRATION_DISABLED",
  PermissionEscalationForbidden: "PERMISSION_ESCALATION_FORBIDDEN",
  HumanApprovalRequired: "HUMAN_APPROVAL_REQUIRED",
  ExecutorProfileInvalid: "EXECUTOR_PROFILE_INVALID",
  ExecutorUnavailable: "EXECUTOR_UNAVAILABLE",
  SessionNotFound: "SESSION_NOT_FOUND",
  TaskNotFound: "TASK_NOT_FOUND",
  InboxItemNotFound: "INBOX_ITEM_NOT_FOUND",
  InboxItemResolved: "INBOX_ITEM_RESOLVED",
  ArtifactNotFound: "ARTIFACT_NOT_FOUND",
  ArtifactTooLarge: "ARTIFACT_TOO_LARGE",
  BoardClaimConflict: "BOARD_CLAIM_CONFLICT",
  BudgetExceeded: "BUDGET_EXCEEDED",
  HopDepthExceeded: "HOP_DEPTH_EXCEEDED",
  ConcurrentChildrenExceeded: "CONCURRENT_CHILDREN_EXCEEDED",
  PingPongDetected: "PING_PONG_DETECTED",
  OutputSchemaValidationFailed: "OUTPUT_SCHEMA_VALIDATION_FAILED",
  InvalidInput: "ORCHESTRATION_INVALID_INPUT",
  UnauthorizedCaller: "ORCHESTRATION_UNAUTHORIZED_CALLER",
  WorktreeError: "WORKTREE_ERROR",
} as const;

export type SessionOrchestrationErrorCodeValue =
  (typeof SessionOrchestrationErrorCode)[keyof typeof SessionOrchestrationErrorCode];

export interface OrchestrationBudgetPolicy {
  maxHopDepth: number;
  maxAutoTurnsWithoutHuman: number;
  maxConcurrentChildren: number;
  maxPingPongTurns: number;
}

export const DEFAULT_ORCHESTRATION_BUDGET_POLICY: Readonly<OrchestrationBudgetPolicy> = Object.freeze({
  maxHopDepth: 4,
  maxAutoTurnsWithoutHuman: 12,
  maxConcurrentChildren: 4,
  maxPingPongTurns: 3,
});

export const ORCHESTRATION_BUDGET_HARD_LIMITS: Readonly<OrchestrationBudgetPolicy> = Object.freeze({
  maxHopDepth: 8,
  maxAutoTurnsWithoutHuman: 64,
  maxConcurrentChildren: 8,
  maxPingPongTurns: 6,
});

export const ORCHESTRATION_RESOURCE_LIMITS = Object.freeze({
  maxArtifactBytes: 2 * 1024 * 1024,
  maxArtifactTotalBytes: 256 * 1024 * 1024,
  maxReadChunkChars: 64 * 1024,
  maxPooledSessions: 8,
  sessionIdleTtlMs: 15 * 60 * 1000,
});

export interface OrchestrationTaskRecord {
  id: string;
  runGroupId: string;
  parentSessionId: string;
  childSessionId: string | null;
  awaitsParentSessionId: string | null;
  objective: string;
  executorProfileId: string;
  modelPreference: string | null;
  dependsOn: string[];
  outputSchema: Record<string, unknown> | null;
  structuredOutput: unknown | null;
  summary: string | null;
  artifactIds: string[];
  status: OrchestrationTaskStatus;
  hopDepth: number;
  clientRequestId: string | null;
  latestRunId: string | null;
  attemptCount: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface OrchestrationInboxPermissionPayload {
  toolName: string;
  risk: "read" | "write" | "execute";
  summary: string;
  workspaceRoot?: string;
  confirmationId?: string;
  origin?: string;
}

export interface OrchestrationInboxQuestionPayload {
  question: string;
  options?: string[];
  multiple?: boolean;
  target: "parent" | "human";
  blocking: boolean;
}

export interface OrchestrationInboxBudgetPayload {
  runGroupId: string;
  reason: "hop_depth" | "auto_turns" | "concurrent_children" | "ping_pong";
  currentCount: number;
  limit: number;
  summary: string;
}

export type OrchestrationInboxPayload =
  | OrchestrationInboxPermissionPayload
  | OrchestrationInboxQuestionPayload
  | OrchestrationInboxBudgetPayload
  | Record<string, unknown>;

export interface OrchestrationInboxAnswer {
  approved?: boolean;
  selectedOptions?: string[];
  text?: string;
  additionalAutoTurns?: number;
  answeredBy: "human" | "parent";
}

export interface OrchestrationInboxItem {
  id: string;
  sessionId: string;
  taskId: string | null;
  kind: OrchestrationInboxKind;
  status: OrchestrationInboxStatus;
  payload: OrchestrationInboxPayload;
  answer: OrchestrationInboxAnswer | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface OrchestrationBoardItem {
  scopeId: string;
  key: string;
  status: OrchestrationBoardStatus;
  summary: string;
  ownerSessionId: string | null;
  claimRepoBranch: string | null;
  unblocks: string[];
  artifactIds: string[];
  updatedAt: number;
}

export interface OrchestrationArtifactMeta {
  id: string;
  sessionId: string;
  taskId: string | null;
  kind: OrchestrationArtifactKind;
  title: string;
  relativePath: string;
  byteSize: number;
  sha256: string;
  createdAt: number;
  expiresAt: number | null;
}

export type OrchestrationExecutorReadinessStage =
  | 'unavailable'
  | 'binary_found'
  | 'handshake_ok'
  | 'http_mcp_ready';

export interface OrchestrationExecutorCapability {
  profileId: string;
  label: string;
  executorKind: string;
  runtimeProvider: AiRuntimeProviderId;
  available: boolean;
  unavailableReason?: string;
  readinessStage?: OrchestrationExecutorReadinessStage;
  protocol?: string;
  supportsHttpMcp?: boolean;
  models: string[];
  supportsWorktree: boolean;
  supportsSteer: boolean;
  environmentId: string;
}

export interface OrchestrationCapabilitiesSnapshot {
  protocolVersion: string;
  guideResourceUri: string;
  guideSummary: string;
  enabled: boolean;
  environmentId: string;
  defaultLeadExecutorProfileId?: string;
  callerPermissionCeiling: SessionPermissionLevel;
  budgetPolicy: OrchestrationBudgetPolicy;
  executors: OrchestrationExecutorCapability[];
  generatedAt: number;
}

export interface OrchestrationSessionSummary {
  sessionId: string;
  title: string;
  projectId: string | null;
  role: OrchestrationSessionRole;
  parentSessionId: string | null;
  rootRunGroupId: string | null;
  executorProfileId: string;
  executorKind: string;
  runtimeProvider: AiRuntimeProviderId;
  permissionCeiling: SessionPermissionLevel;
  worktreeId: string | null;
  worktreeBranch: string | null;
  worktreePath: string | null;
  environmentId: string;
  state: OrchestrationSessionState;
  activeTaskId: string | null;
  activeRunId: string | null;
  pendingInboxCount: number;
  /** Monotonic host projection revision covering session, task, inbox, and handoff state. */
  summaryRevision?: number;
  createdAt: number;
  updatedAt: number;
}

export type OrchestrationWorktreeSpec =
  | boolean
  | {
      baseRef?: string;
      slug?: string;
    };

export interface OrchestrationUpstreamTaskResult {
  taskId: string;
  status: OrchestrationTaskStatus;
  summary: string | null;
  structuredOutput: unknown | null;
  artifactIds: string[];
}

export interface OrchestrationGetCapabilitiesRequest {
  environmentId?: string;
}

export interface OrchestrationListSessionsRequest {
  projectId?: string | null;
  allProjects?: boolean;
  titleContains?: string;
  includeSubagents?: boolean;
  cursor?: string;
  rootRunGroupId?: string;
  parentSessionId?: string;
  status?: OrchestrationSessionState;
  role?: OrchestrationSessionRole;
  environmentId?: string;
  limit?: number;
}

export interface OrchestrationListSessionsResult {
  sessions: OrchestrationSessionSummary[];
  tasks: OrchestrationTaskRecord[];
  nextCursor?: string | null;
}

export interface OrchestrationProjectSummary {
  id: string;
  name: string;
  rootPath: string;
  activeSessionCount: number;
}

export interface OrchestrationListProjectsResult {
  projects: OrchestrationProjectSummary[];
}

export interface OrchestrationSearchSessionsRequest {
  query: string;
  projectId?: string | null;
  allProjects?: boolean;
  includeSubagents?: boolean;
  limit?: number;
}

export interface OrchestrationSearchSessionsResult {
  sessions: OrchestrationSessionSummary[];
  truncated?: boolean;
}

export interface OrchestrationSpawnSessionRequest {
  title: string;
  executorProfileId: string;
  model?: string;
  cwd?: string;
  projectId?: string | null;
  role?: OrchestrationSessionRole;
  parentSessionId?: string | null;
  rootRunGroupId?: string | null;
  worktree?: OrchestrationWorktreeSpec;
  initialPrompt?: string;
  permissionMode?: SessionPermissionLevel;
  environmentId?: string;
  clientRequestId?: string;
}

export interface OrchestrationSpawnSessionResult {
  sessionId: string;
  session: OrchestrationSessionSummary;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  deduplicated?: boolean;
}

export interface OrchestrationDelegateTaskRequest {
  objective: string;
  executorProfileId: string;
  model?: string;
  worktree?: OrchestrationWorktreeSpec;
  dependsOn?: string[];
  outputSchema?: Record<string, unknown>;
  permissionMode?: SessionPermissionLevel;
  environmentId?: string;
  clientRequestId?: string;
}

export interface OrchestrationDelegateTaskResult {
  taskId: string;
  childSessionId: string | null;
  status: OrchestrationTaskStatus;
  task: OrchestrationTaskRecord;
  deduplicated?: boolean;
}

export interface OrchestrationTaskStatusRequest {
  taskId: string;
}

export interface OrchestrationTaskStatusResult {
  task: OrchestrationTaskRecord;
  artifacts: OrchestrationArtifactMeta[];
}

export interface OrchestrationCancelTaskRequest {
  taskId: string;
  reason?: string;
}

export interface OrchestrationCancelTaskResult {
  taskId: string;
  cancelledTaskIds: string[];
  cancelledRunIds: string[];
}

export interface OrchestrationReadSessionRequest {
  sessionId: string;
  view?: "messages" | "activity";
  cursor?: string;
  newestFirst?: boolean;
  beforePosition?: number;
  afterPosition?: number;
  maxChars?: number;
}

export interface OrchestrationReadSessionResult {
  sessionId: string;
  view: "messages" | "activity";
  content: string;
  nextCursor: string | null;
  truncated: boolean;
  totalChars: number;
}

export interface OrchestrationSendSessionRequest {
  sessionId: string;
  message: string;
  mode?: OrchestrationSendMode;
  outputSchema?: Record<string, unknown>;
  freshContext?: boolean;
  clientRequestId?: string;
}

export interface OrchestrationSendSessionResult {
  sessionId: string;
  accepted: boolean;
  mode: OrchestrationSendMode;
  runId?: string | null;
  queueId?: string | null;
  deduplicated?: boolean;
}

export interface OrchestrationWaitSessionRequest {
  sessionId: string;
  runId?: string;
  timeoutMs?: number;
  untilOutput?: boolean;
}

export interface OrchestrationWaitSessionResult {
  settled: boolean;
  state: OrchestrationSessionState;
  runId: string | null;
  latestAssistantSummary: string | null;
  structuredOutput: unknown | null;
  next: string | null;
}

export interface OrchestrationConfigureSessionRequest {
  sessionId?: string;
  executorProfileId?: string;
  model?: string | null;
  reasoningEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max';
}

export interface OrchestrationConfigureSessionResult {
  session: OrchestrationSessionSummary;
  executorProfileId: string;
  model: string | null;
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high' | 'max' | null;
  permissionCeiling: SessionPermissionLevel;
}

export interface OrchestrationSubmitOutputRequest {
  json: unknown;
}

export interface OrchestrationOutputValidationIssue {
  path: string;
  message: string;
}

export interface OrchestrationSubmitOutputResult {
  accepted: boolean;
  validationErrors?: OrchestrationOutputValidationIssue[];
}

export interface OrchestrationTransferSessionRequest {
  action: OrchestrationTransferAction;
  sourceSessionId: string;
  targetSessionId?: string;
  checkpointSeq?: number;
  summary?: string;
  artifactIds?: string[];
}

export interface OrchestrationWorktreeChangedFile {
  path: string;
  status: string;
  untracked: boolean;
}

export interface OrchestrationWorktreeDiffSummary {
  worktreeId: string;
  branch: string;
  dirty: boolean;
  changedFileCount: number;
  changedFiles: OrchestrationWorktreeChangedFile[];
}

export interface OrchestrationGetWorktreeDiffRequest {
  sessionId: string;
  maxBytes?: number;
}

export interface OrchestrationGetWorktreeDiffResult {
  sessionId: string;
  worktreeId: string;
  branch: string;
  dirty: boolean;
  changedFiles: OrchestrationWorktreeChangedFile[];
  patch: string;
  truncated: boolean;
  byteLength: number;
}

export interface OrchestrationTransferSessionResult {
  action: OrchestrationTransferAction;
  sourceSessionId: string;
  targetSessionId: string;
  transferredMessageCount?: number;
  summary?: string;
  artifactIds?: string[];
  worktreeDiff?: OrchestrationWorktreeDiffSummary | null;
}

export interface OrchestrationListBoardRequest {
  scopeId?: string;
  status?: OrchestrationBoardStatus;
}

export interface OrchestrationListBoardResult {
  items: OrchestrationBoardItem[];
}

export interface OrchestrationBoardClaimConflict {
  existingScopeId: string;
  existingKey: string;
  existingOwnerSessionId: string | null;
  claimRepoBranch: string;
}

export interface OrchestrationUpdateBoardRequest {
  scopeId: string;
  key: string;
  status: OrchestrationBoardStatus;
  summary: string;
  ownerSessionId?: string | null;
  claimRepoBranch?: string | null;
  unblocks?: string[];
  artifactIds?: string[];
}

export interface OrchestrationUpdateBoardResult {
  ok: boolean;
  item?: OrchestrationBoardItem;
  conflict?: OrchestrationBoardClaimConflict;
}

export interface OrchestrationPutArtifactRequest {
  sessionId?: string;
  taskId?: string | null;
  kind: OrchestrationArtifactKind;
  title: string;
  content: string;
  ttlMs?: number;
}

export interface OrchestrationPutArtifactResult {
  artifact: OrchestrationArtifactMeta;
  redacted: boolean;
}

export interface OrchestrationReadArtifactRequest {
  artifactId: string;
  offset?: number;
  maxChars?: number;
}

export interface OrchestrationReadArtifactResult {
  artifact: OrchestrationArtifactMeta;
  content: string;
  offset: number;
  nextOffset: number | null;
  totalChars: number;
  truncated: boolean;
}

export interface OrchestrationWorkerAskRequest {
  question: string;
  options?: string[];
  multiple?: boolean;
  target: "parent" | "human";
  blocking?: boolean;
}

export interface OrchestrationWorkerAskResult {
  inboxItem: OrchestrationInboxItem;
}

export interface OrchestrationListInboxRequest {
  sessionId?: string;
  taskId?: string;
  kind?: OrchestrationInboxKind;
  status?: OrchestrationInboxStatus;
  limit?: number;
  offset?: number;
  /** Stable keyset continuation token from a previous `listInbox` response. */
  cursor?: string;
}

export interface OrchestrationListInboxResult {
  items: OrchestrationInboxItem[];
  pendingCount: number;
  totalCount?: number;
  hasMore?: boolean;
  nextOffset?: number | null;
  nextCursor?: string | null;
}

export interface OrchestrationAnswerInboxQuestionRequest {
  inboxItemId: string;
  selectedOptions?: string[];
  text?: string;
}

export interface OrchestrationAnswerInboxQuestionResult {
  item: OrchestrationInboxItem;
  resumedTaskId?: string | null;
}

export interface OrchestrationWithdrawInboxQuestionRequest {
  inboxItemId: string;
  reason?: string;
}

export interface OrchestrationWithdrawInboxQuestionResult {
  item: OrchestrationInboxItem;
}

export interface OrchestrationResolvePermissionApprovalRequest {
  inboxItemId: string;
  approved: boolean;
  remember?: boolean;
}

export interface OrchestrationResolvePermissionApprovalResult {
  item: OrchestrationInboxItem;
  liveConfirmationSettled: boolean;
  status: "settled_live" | "expired_no_live_request";
}

export interface OrchestrationExtendBudgetRequest {
  runGroupId: string;
  inboxItemId?: string;
  additionalAutoTurns?: number;
  maxHopDepth?: number;
  maxConcurrentChildren?: number;
}

export interface OrchestrationExtendBudgetResult {
  runGroupId: string;
  policy: OrchestrationBudgetPolicy;
  resumedTaskIds: string[];
}

export interface OrchestrationWorktreeHandoffRequest {
  slug: string;
  baseRef?: string;
  continuationPrompt?: string;
}

export interface OrchestrationWorktreeHandoffResult {
  sessionId: string;
  worktreeId: string;
  worktreePath: string;
  branch: string;
}

export interface OrchestrationScheduleCreateRequest {
  targetSessionId: string;
  memo: string;
  runAt?: number;
  cron?: string;
}

export interface OrchestrationScheduleCreateResult {
  scheduleId: string;
  targetSessionId: string;
  nextRunAt: number | null;
}

export interface OrchestrationSessionUpdatedPayload {
  session: OrchestrationSessionSummary;
  reason: "created" | "updated" | "state_changed" | "removed";
}

export interface OrchestrationTaskUpdatedPayload {
  task: OrchestrationTaskRecord;
  reason: "created" | "status_changed" | "completed" | "cancelled";
}

export interface OrchestrationInboxUpdatedPayload {
  item: OrchestrationInboxItem;
  pendingCount: number;
  reason: "created" | "answered" | "withdrawn" | "expired";
}

export interface OrchestrationBoardUpdatedPayload {
  item: OrchestrationBoardItem;
  reason: "created" | "updated" | "claimed" | "released";
}
