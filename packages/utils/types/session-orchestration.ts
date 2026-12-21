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

export const ORCHESTRATION_TRANSFER_ACTIONS = ["fork", "merge_back", "status"] as const;
export type OrchestrationTransferAction = (typeof ORCHESTRATION_TRANSFER_ACTIONS)[number];

export const ORCHESTRATION_INTERACTION_MODES = ["default", "plan"] as const;
export type OrchestrationInteractionMode = (typeof ORCHESTRATION_INTERACTION_MODES)[number];

export const ORCHESTRATION_TASK_ROLES = [
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
] as const;
export type OrchestrationTaskRole = (typeof ORCHESTRATION_TASK_ROLES)[number];

export const ORCHESTRATION_TASK_WORK_STATES = [
  "working",
  "waiting_for_children",
  "result_available",
] as const;
export type OrchestrationTaskWorkState = (typeof ORCHESTRATION_TASK_WORK_STATES)[number];

export const ORCHESTRATION_TASK_RECOVERY_POLICIES = [
  "fail_closed",
  "auto_replay_once",
] as const;
export type OrchestrationTaskRecoveryPolicy =
  (typeof ORCHESTRATION_TASK_RECOVERY_POLICIES)[number];

export const ORCHESTRATION_QUEUE_ACTIONS = [
  "list",
  "read",
  "edit",
  "cancel",
  "reorder",
  "promote_to_steer",
] as const;
export type OrchestrationQueueAction = (typeof ORCHESTRATION_QUEUE_ACTIONS)[number];

export const ORCHESTRATION_ORGANIZE_ACTIONS = [
  "pin",
  "unpin",
  "snooze",
  "unsnooze",
  "settle",
  "unsettle",
  "archive",
  "unarchive",
  "mark_unread",
] as const;
export type OrchestrationOrganizeAction = (typeof ORCHESTRATION_ORGANIZE_ACTIONS)[number];

export const ORCHESTRATION_UPDATE_SESSION_ACTIONS = [
  "rename",
  "regenerate_title",
] as const;
export type OrchestrationUpdateSessionAction =
  (typeof ORCHESTRATION_UPDATE_SESSION_ACTIONS)[number];

export const ORCHESTRATION_WORKTREE_MERGE_STRATEGIES = [
  "ff-only",
  "squash",
  "merge",
  "cherry-pick",
] as const;
export type OrchestrationWorktreeMergeStrategy =
  (typeof ORCHESTRATION_WORKTREE_MERGE_STRATEGIES)[number];

export const ORCHESTRATION_SCHEDULE_TYPES = [
  "interval",
  "fixed_time",
  "once",
  "webhook",
] as const;
export type OrchestrationScheduleType = (typeof ORCHESTRATION_SCHEDULE_TYPES)[number];

export const ORCHESTRATION_PENDING_REQUEST_ACTIONS = [
  "list",
  "read",
  "respond",
] as const;
export type OrchestrationPendingRequestAction =
  (typeof ORCHESTRATION_PENDING_REQUEST_ACTIONS)[number];

export const ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS = [
  "read-only",
  "workspace-write",
  "full",
] as const;
export type OrchestrationEnvironmentAccess =
  (typeof ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS)[number];

export const ORCHESTRATION_ENVIRONMENT_STATUSES = [
  "pending",
  "online",
  "offline",
  "unlinked",
] as const;
export type OrchestrationEnvironmentStatus =
  (typeof ORCHESTRATION_ENVIRONMENT_STATUSES)[number];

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
  QueueItemAlreadyDispatched: "QUEUE_ITEM_ALREADY_DISPATCHED",
  WorktreeAlreadyAttached: "WORKTREE_ALREADY_ATTACHED",
  WorkflowStopUnsupported: "WORKFLOW_STOP_UNSUPPORTED",
  WorktreeMergeConflict: "WORKTREE_MERGE_CONFLICT",
  WorktreeTargetDirty: "WORKTREE_TARGET_DIRTY",
  ScheduleNotFound: "SCHEDULE_NOT_FOUND",
  ScheduleUnavailable: "ORCHESTRATION_SCHEDULE_UNAVAILABLE",
  WebhookSignatureInvalid: "WEBHOOK_SIGNATURE_INVALID",
  WebhookReplayDetected: "WEBHOOK_REPLAY_DETECTED",
  WebhookDeliveryExpired: "WEBHOOK_DELIVERY_EXPIRED",
  EnvironmentNotFound: "ENVIRONMENT_NOT_FOUND",
  EnvironmentUnreachable: "ENVIRONMENT_UNREACHABLE",
  EnvironmentUnlinked: "ENVIRONMENT_UNLINKED",
  ProjectAlreadyExists: "PROJECT_ALREADY_EXISTS",
  ProjectNotFound: "PROJECT_NOT_FOUND",
  ProjectNotEmpty: "PROJECT_NOT_EMPTY",
  ProjectCloneDestinationNotEmpty: "PROJECT_CLONE_DESTINATION_NOT_EMPTY",
  ProjectCloneUrlForbidden: "PROJECT_CLONE_URL_FORBIDDEN",
  AttachmentInvalid: "ORCHESTRATION_ATTACHMENT_INVALID",
  ScratchWorkspaceConflict: "SCRATCH_WORKSPACE_CONFLICT",
} as const;

export type SessionOrchestrationErrorCodeValue =
  (typeof SessionOrchestrationErrorCode)[keyof typeof SessionOrchestrationErrorCode];

export interface OrchestrationBudgetPolicy {
  maxHopDepth: number;
  maxAutoTurnsWithoutHuman: number;
  maxConcurrentChildren: number;
  maxPingPongTurns: number;
  maxTokensPerRunGroup?: number;
  maxCostUsdPerRunGroup?: number;
}

export const DEFAULT_ORCHESTRATION_COST_LIMITS = Object.freeze({
  maxTokensPerRunGroup: 2_000_000,
  maxCostUsdPerRunGroup: 25,
});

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

export interface OrchestrationVerificationPolicy {
  verifierProfileId: string;
  verifierModel?: string;
  criteria: string;
  outputSchema?: Record<string, unknown>;
  maxFixRounds?: number;
  onRejectTargetTaskId?: string;
}

export interface OrchestrationVerifierDefect {
  file?: string;
  line?: number;
  severity?: "error" | "warning";
  message: string;
  suggestion?: string;
}

export interface OrchestrationVerifierVerdict {
  passed: boolean;
  summary?: string;
  defects?: OrchestrationVerifierDefect[];
}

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
  role?: OrchestrationTaskRole | null;
  deliveredAt?: number | null;
  recoveryPolicy?: OrchestrationTaskRecoveryPolicy;
  verificationPolicy?: OrchestrationVerificationPolicy | null;
  workState?: OrchestrationTaskWorkState;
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
  reason:
    | "hop_depth"
    | "auto_turns"
    | "concurrent_children"
    | "ping_pong"
    | "token_budget"
    | "cost_budget";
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
  providerInstanceId?: string;
  optionsSchema?: Record<string, unknown>;
  interactionModes?: OrchestrationInteractionMode[];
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
  pinned?: boolean;
  settled?: boolean;
  archived?: boolean;
  unread?: boolean;
  snoozedUntil?: number | null;
  pendingSettleOnTurnEnd?: boolean;
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationWorkspaceStrategy {
  type: "root" | "existing_worktree" | "worktree";
  baseRef?: string;
  branch?: string;
  slug?: string;
  worktreePath?: string;
  startFromOrigin?: boolean;
  runSetupScript?: boolean;
  repositories?: string[];
}

export type OrchestrationWorktreeSpec =
  | boolean
  | {
      baseRef?: string;
      slug?: string;
      startFromOrigin?: boolean;
      runSetupScript?: boolean;
      type?: "root" | "existing_worktree" | "worktree";
      branch?: string;
      worktreePath?: string;
      repositories?: string[];
    };

export interface OrchestrationAttachmentRef {
  id: string;
  source: "conversation_attachment" | "orchestration_artifact";
  name?: string;
  mimeType?: string;
  pastedText?: boolean;
}

export interface OrchestrationUpstreamTaskResult {
  taskId: string;
  status: OrchestrationTaskStatus;
  summary: string | null;
  structuredOutput: unknown | null;
  artifactIds: string[];
}

export interface OrchestrationGetCapabilitiesRequest {
  environmentId?: string;
  search?: string;
  includeFullCatalog?: boolean;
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
  settled?: boolean | "all";
  snoozed?: boolean | "all";
  includeArchived?: boolean;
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
  workspaceStrategy?: OrchestrationWorkspaceStrategy;
  scratch?: boolean;
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string;
  attachments?: OrchestrationAttachmentRef[];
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
  startedFromOrigin?: boolean;
  setupArtifactId?: string | null;
  scratchDir?: string | null;
  deduplicated?: boolean;
}

export interface OrchestrationResultRunSummary {
  runId: string | null;
  sessionId: string;
  state: OrchestrationSessionState;
  summary: string | null;
  structuredOutput: unknown | null;
  artifactIds: string[];
  completedAt: number | null;
}

export interface OrchestrationDelegateTaskRequest {
  objective: string;
  executorProfileId: string;
  model?: string;
  worktree?: OrchestrationWorktreeSpec;
  workspaceStrategy?: OrchestrationWorkspaceStrategy;
  dependsOn?: string[];
  outputSchema?: Record<string, unknown>;
  permissionMode?: SessionPermissionLevel;
  environmentId?: string;
  clientRequestId?: string;
  mode?: "async" | "wait";
  timeoutMs?: number;
  role?: OrchestrationTaskRole;
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string;
  attachments?: OrchestrationAttachmentRef[];
  verificationPolicy?: OrchestrationVerificationPolicy;
  recoveryPolicy?: OrchestrationTaskRecoveryPolicy;
}

export interface OrchestrationDelegateTaskResult {
  taskId: string;
  childSessionId: string | null;
  status: OrchestrationTaskStatus;
  task: OrchestrationTaskRecord;
  deduplicated?: boolean;
  settled?: boolean;
  timedOut?: boolean;
  waitingReason?: "waiting_human" | "permission_approval" | "timeout" | null;
  resultRun?: OrchestrationResultRunSummary | null;
}

export interface OrchestrationTaskStatusRequest {
  taskId: string;
}

export interface OrchestrationTaskStatusResult {
  task: OrchestrationTaskRecord;
  artifacts: OrchestrationArtifactMeta[];
  workState?: OrchestrationTaskWorkState;
  deliveredAt?: number | null;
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
  attachments?: OrchestrationAttachmentRef[];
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
  untilDelegatedWorkSettled?: boolean;
}

export interface OrchestrationWaitSessionResult {
  settled: boolean;
  state: OrchestrationSessionState;
  runId: string | null;
  latestAssistantSummary: string | null;
  structuredOutput: unknown | null;
  next: string | null;
  resultRun?: OrchestrationResultRunSummary | null;
  delegatedPendingCount?: number;
}

export interface OrchestrationConfigureSessionRequest {
  sessionId?: string;
  executorProfileId?: string;
  model?: string | null;
  reasoningEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max';
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string | null;
}

export interface OrchestrationConfigureSessionResult {
  session: OrchestrationSessionSummary;
  executorProfileId: string;
  model: string | null;
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high' | 'max' | null;
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string | null;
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

export interface OrchestrationTransferSourcePoint {
  type: "latest_stable" | "run" | "checkpoint";
  runId?: string;
  checkpointId?: string;
}

export interface OrchestrationContextTransferRecord {
  id: string;
  action: OrchestrationTransferAction;
  sourceSessionId: string;
  targetSessionId: string;
  sourcePoint: OrchestrationTransferSourcePoint | null;
  checkpointSeq: number | null;
  status: "completed" | "failed";
  summary: string | null;
  artifactIds: string[];
  createdAt: number;
}

export interface OrchestrationTransferSessionRequest {
  action: OrchestrationTransferAction;
  sourceSessionId?: string;
  targetSessionId?: string;
  checkpointSeq?: number;
  sourcePoint?: OrchestrationTransferSourcePoint;
  title?: string;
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
  transferId?: string;
  transferredMessageCount?: number;
  resolvedCheckpointSeq?: number | null;
  forkMode?: "native_cloned" | "portable_watermark" | "standard";
  summary?: string;
  artifactIds?: string[];
  worktreeDiff?: OrchestrationWorktreeDiffSummary | null;
  transfers?: OrchestrationContextTransferRecord[];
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
  startFromOrigin?: boolean;
  runSetupScript?: boolean;
}

export interface OrchestrationWorktreeHandoffResult {
  sessionId: string;
  worktreeId: string;
  worktreePath: string;
  branch: string;
  startedFromOrigin?: boolean;
  setupArtifactId?: string | null;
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

// =============================================================================
// Session Orchestration v2 Contracts (L001–L026)
// =============================================================================

export interface OrchestrationQueueItemView {
  id: string;
  sessionId: string;
  position: number;
  priority: number | null;
  textPreview: string;
  text?: string;
  truncated?: boolean;
  createdAt: number;
}

export interface OrchestrationQueueRequest {
  sessionId?: string;
  action: OrchestrationQueueAction;
  queuedRunId?: string;
  beforeRunId?: string | null;
  targetRunId?: string;
  text?: string;
  cursor?: string;
  limit?: number;
}

export interface OrchestrationQueueResult {
  sessionId: string;
  action: OrchestrationQueueAction;
  items?: OrchestrationQueueItemView[];
  item?: OrchestrationQueueItemView | null;
  nextCursor?: string | null;
  promotedToRunId?: string | null;
  cancelled?: boolean;
}

export interface OrchestrationCreateThreadsItem {
  title: string;
  executorProfileId: string;
  model?: string;
  cwd?: string;
  projectId?: string | null;
  role?: OrchestrationSessionRole;
  worktree?: OrchestrationWorktreeSpec;
  workspaceStrategy?: OrchestrationWorkspaceStrategy;
  scratch?: boolean;
  interactionMode?: OrchestrationInteractionMode;
  providerOptions?: Record<string, unknown>;
  providerInstanceId?: string;
  initialPrompt?: string;
  permissionMode?: SessionPermissionLevel;
  environmentId?: string;
}

export interface OrchestrationCreateThreadsRequest {
  threads: OrchestrationCreateThreadsItem[];
  clientRequestId?: string;
}

export interface OrchestrationCreateThreadsResult {
  sessions: OrchestrationSpawnSessionResult[];
  deduplicated?: boolean;
}

export interface OrchestrationInterruptSessionRequest {
  sessionId: string;
  runId?: string;
  stop?: boolean;
  reason?: string;
  clientRequestId?: string;
}

export interface OrchestrationInterruptSessionResult {
  sessionId: string;
  interrupted: boolean;
  runId: string | null;
  state: OrchestrationSessionState;
  warmPoolPreserved: boolean;
}

export interface OrchestrationStopWorkflowRequest {
  sessionId: string;
  subagentId: string;
}

export interface OrchestrationStopWorkflowResult {
  sessionId: string;
  subagentId: string;
  stopped: boolean;
  parentSessionInterrupted: false;
}

export interface OrchestrationOrganizeSessionRequest {
  sessionId?: string;
  action: OrchestrationOrganizeAction;
  snoozedUntil?: number | null;
}

export interface OrchestrationOrganizeSessionResult {
  sessionId: string;
  action: OrchestrationOrganizeAction;
  pinned: boolean;
  settled: boolean;
  archived: boolean;
  unread: boolean;
  snoozedUntil: number | null;
  pendingSettleOnTurnEnd: boolean;
}

export interface OrchestrationUpdateSessionRequest {
  sessionId?: string;
  action: OrchestrationUpdateSessionAction;
  title?: string;
}

export interface OrchestrationUpdateSessionResult {
  sessionId: string;
  action: OrchestrationUpdateSessionAction;
  title: string;
}

export interface OrchestrationSendAttachmentsRequest {
  sessionId: string;
  message?: string;
  attachments: OrchestrationAttachmentRef[];
  mode?: OrchestrationSendMode;
  clientRequestId?: string;
}

export interface OrchestrationSendAttachmentsResult {
  sessionId: string;
  accepted: boolean;
  attachmentCount: number;
  runId?: string | null;
  queueId?: string | null;
  degradedToTextRefs?: boolean;
}

export interface OrchestrationWorktreeStatusRequest {
  sessionId?: string;
}

export interface OrchestrationWorktreeStatusResult {
  sessionId: string;
  attached: boolean;
  worktreeId: string | null;
  worktreePath: string | null;
  branch: string | null;
  projectRoot: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  defaultStartFromOrigin: boolean;
  multiRepoCount?: number;
}

export interface OrchestrationWorktreeListRequest {
  sessionId?: string;
  projectId?: string;
  query?: string;
  refKind?: "all" | "local" | "remote";
  includeMatchingRemoteRefs?: boolean;
  cursor?: string;
  limit?: number;
}

export interface OrchestrationWorktreeListEntry {
  kind: "worktree" | "branch";
  refKind: "local" | "remote";
  name: string;
  branch: string | null;
  worktreePath: string | null;
  worktreeId: string | null;
  ownerSessionId: string | null;
  headCommit: string | null;
  dirty?: boolean;
}

export interface OrchestrationWorktreeListResult {
  projectRoot: string;
  entries: OrchestrationWorktreeListEntry[];
  nextCursor: string | null;
  totalCount: number;
}

export interface OrchestrationWorktreeMergeConflictFile {
  path: string;
  reason: string;
  hunkSummary?: string;
}

export interface OrchestrationWorktreeMergeRequest {
  sourceSessionId: string;
  targetBranch?: string;
  strategy: OrchestrationWorktreeMergeStrategy;
  dryRun?: boolean;
  cleanupWorktree?: boolean;
  spawnConflictTask?: boolean;
}

export interface OrchestrationWorktreeMergeResult {
  sourceSessionId: string;
  targetBranch: string;
  strategy: OrchestrationWorktreeMergeStrategy;
  dryRun: boolean;
  ok: boolean;
  merged: boolean;
  hasConflicts: boolean;
  conflicts: OrchestrationWorktreeMergeConflictFile[];
  conflictArtifactId?: string | null;
  conflictTaskId?: string | null;
  preMergeHead?: string | null;
  mergeCommit?: string | null;
  cleanedUpWorktree?: boolean;
}

export interface OrchestrationWorktreeRevertRequest {
  projectRoot: string;
  preMergeHead: string;
}

export interface OrchestrationWorktreeRevertResult {
  reverted: boolean;
  restoredHead: string;
}

export interface OrchestrationSessionWorktreeRecord {
  sessionId: string;
  repoRoot: string;
  worktreeId: string;
  worktreePath: string;
  branch: string;
  primaryFlag: boolean;
  createdAt: number;
}

export interface OrchestrationMultiRepoDiffEntry {
  repoRoot: string;
  worktreeId: string;
  branch: string;
  dirty: boolean;
  changedFiles: OrchestrationWorktreeChangedFile[];
  patch: string;
  truncated: boolean;
}

export interface OrchestrationMultiRepoWorktreeDiffResult {
  sessionId: string;
  repositories: OrchestrationMultiRepoDiffEntry[];
  totalChangedFiles: number;
}

export interface OrchestrationReclaimFromTerminalRequest {
  sessionId: string;
  force?: boolean;
}

export interface OrchestrationReclaimFromTerminalResult {
  sessionId: string;
  reclaimed: boolean;
  importedMessages: number;
  syncedThroughMessageSeq: number | null;
  state: OrchestrationSessionState;
}

export interface OrchestrationWebhookSignatureConfig {
  header: string;
  algorithm?: "sha256" | "sha1";
  encoding: "hex" | "base64";
  prefix?: string;
  secretRef: string;
}

export interface OrchestrationWebhookFilter {
  path: string;
  operator: "equals" | "notEquals" | "startsWith" | "in" | "exists";
  value?: string | number | boolean | Array<string | number | boolean>;
}

export interface OrchestrationWebhookDedupeConfig {
  replayKey?: string;
  coalesceKey?: string;
  coalesceWindowSeconds?: number;
}

export type OrchestrationScheduleSpec =
  | {
      type: "interval";
      intervalSeconds: number;
    }
  | {
      type: "fixed_time";
      timeOfDay: string;
      weekdays?: number[];
      timezoneOffsetMinutes?: number;
    }
  | {
      type: "once";
      runAt: number;
    }
  | {
      type: "webhook";
      signature?: OrchestrationWebhookSignatureConfig;
      filters?: OrchestrationWebhookFilter[];
      dedupe?: OrchestrationWebhookDedupeConfig;
      maxDeliveryAgeMinutes?: number;
    };

export interface OrchestrationScheduleRecord {
  id: string;
  projectId: string | null;
  boundSessionId: string | null;
  title: string;
  prompt: string;
  scheduleType: OrchestrationScheduleType;
  schedule: OrchestrationScheduleSpec;
  bindToCurrentThread: boolean;
  freshSession: boolean;
  enabled: boolean;
  executorProfileId: string;
  modelPreference: string | null;
  permissionCeiling: SessionPermissionLevel;
  environmentId: string;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunSessionId: string | null;
  webhookId: string | null;
  clientRequestId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationScheduleUpsertRequest {
  scheduleId?: string;
  projectId?: string | null;
  title: string;
  prompt: string;
  schedule: OrchestrationScheduleSpec;
  bindToCurrentThread?: boolean;
  freshSession?: boolean;
  enabled?: boolean;
  executorProfileId?: string;
  model?: string | null;
  permissionMode?: SessionPermissionLevel;
  environmentId?: string;
  clientRequestId?: string;
}

export interface OrchestrationScheduleUpsertResult {
  schedule: OrchestrationScheduleRecord;
  webhookUrl?: string | null;
  deduplicated?: boolean;
}

export interface OrchestrationScheduleListRequest {
  projectId?: string | null;
  enabledOnly?: boolean;
}

export interface OrchestrationScheduleListResult {
  schedules: OrchestrationScheduleRecord[];
}

export interface OrchestrationScheduleDeleteRequest {
  scheduleId: string;
}

export interface OrchestrationScheduleDeleteResult {
  scheduleId: string;
  deleted: boolean;
}

export interface OrchestrationScheduleRunNowRequest {
  scheduleId: string;
}

export interface OrchestrationScheduleRunNowResult {
  scheduleId: string;
  sessionId: string;
  runId: string | null;
  triggeredAt: number;
}

export interface OrchestrationWebhookDeliveryResult {
  accepted: boolean;
  statusCode: number;
  reason?: string;
  coalesced?: boolean;
  scheduleId?: string;
  sessionId?: string | null;
}

export interface OrchestrationRunGroupBudgetRecord {
  runGroupId: string;
  epoch: number;
  autoTurnCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedCostUsd: number;
  maxTokens: number | null;
  maxCostUsd: number | null;
  updatedAt: number;
}

export interface OrchestrationTokenUsageDelta {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
}

export interface OrchestrationSendToUserRequest {
  message: string;
}

export interface OrchestrationSendToUserResult {
  sessionId: string;
  messageId: string;
  deliveredAt: number;
  redacted: boolean;
}

export interface OrchestrationUserMessagePayload {
  sessionId: string;
  messageId: string;
  message: string;
  deliveredAt: number;
}

export interface OrchestrationPendingRequestInput {
  action: OrchestrationPendingRequestAction;
  sessionId?: string;
  requestId?: string;
  answers?: {
    selectedOptions?: string[];
    text?: string;
  };
}

export interface OrchestrationPendingRequestResult {
  action: OrchestrationPendingRequestAction;
  items?: OrchestrationInboxItem[];
  item?: OrchestrationInboxItem | null;
  resumedTaskId?: string | null;
}

export interface OrchestrationOutputContractRecord {
  id: string;
  sessionId: string;
  runId: string | null;
  taskId: string | null;
  schema: Record<string, unknown>;
  submitted: unknown | null;
  accepted: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationProjectScript {
  id: string;
  name: string;
  command: string;
  runOnWorktreeCreate?: boolean;
  runOnSettle?: boolean;
  stopOnSettle?: boolean;
  autoOpenPreview?: boolean;
}

export type OrchestrationProjectDefaultEnvMode = "local" | "worktree";

export interface OrchestrationProjectModelSelection {
  executorProfileId?: string;
  model?: string | null;
  reasoningEffort?: "auto" | "low" | "medium" | "high" | "max";
}

export interface OrchestrationProjectConfigRecord {
  id: string;
  name: string;
  rootPath: string;
  pinned: boolean;
  archived: boolean;
  scripts: OrchestrationProjectScript[];
  trackedFolders: string[];
  defaultThreadEnvMode: OrchestrationProjectDefaultEnvMode;
  defaultModelSelection: OrchestrationProjectModelSelection | null;
  autoPull: boolean;
  projectIcon: { type: "emoji" | "icon"; value: string } | null;
  activeSessionCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationProjectReadRequest {
  projectId: string;
}

export interface OrchestrationProjectCreateRequest {
  title: string;
  workspaceRoot?: string;
  initGit?: boolean;
  trackedFolders?: string[];
  scripts?: OrchestrationProjectScript[];
  defaultThreadEnvMode?: OrchestrationProjectDefaultEnvMode;
  defaultModelSelection?: OrchestrationProjectModelSelection | null;
  autoPull?: boolean;
  projectIcon?: { type: "emoji" | "icon"; value: string } | null;
}

export interface OrchestrationProjectCloneRequest {
  repoUrl: string;
  destinationPath: string;
  title?: string;
  branch?: string;
}

export interface OrchestrationProjectUpdateRequest {
  projectId: string;
  name?: string;
  scripts?: OrchestrationProjectScript[];
  trackedFolders?: string[];
  defaultThreadEnvMode?: OrchestrationProjectDefaultEnvMode;
  defaultModelSelection?: OrchestrationProjectModelSelection | null;
  autoPull?: boolean;
  projectIcon?: { type: "emoji" | "icon"; value: string } | null;
}

export interface OrchestrationProjectDeleteRequest {
  projectId: string;
  force?: boolean;
}

export interface OrchestrationProjectDeleteResult {
  projectId: string;
  deleted: boolean;
  diskPreserved: true;
}

export interface OrchestrationEnvironmentPreferences {
  defaultStartFromOrigin?: boolean;
  defaultThreadEnvMode?: OrchestrationProjectDefaultEnvMode;
  maxConcurrentRemoteTasks?: number;
}

export interface OrchestrationEnvironmentRecord {
  environmentId: string;
  label: string;
  endpointUrl: string | null;
  accessCeiling: OrchestrationEnvironmentAccess;
  status: OrchestrationEnvironmentStatus;
  preferences: OrchestrationEnvironmentPreferences;
  isLocal: boolean;
  lastSeenAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationEnvironmentReadRequest {
  environmentId?: string;
}

export interface OrchestrationEnvironmentLinksRequest {
  includeUnlinked?: boolean;
}

export interface OrchestrationEnvironmentLinksResult {
  environments: OrchestrationEnvironmentRecord[];
}

export interface OrchestrationEnvironmentLinkRequest {
  label?: string;
  hint?: string;
  url: string;
  requestedAccess?: OrchestrationEnvironmentAccess;
}

export interface OrchestrationEnvironmentLinkResult {
  environment: OrchestrationEnvironmentRecord;
  pairingCardId: string;
  status: "pending";
}

export interface OrchestrationEnvironmentUnlinkRequest {
  environmentId: string;
}

export interface OrchestrationEnvironmentUnlinkResult {
  environmentId: string;
  unlinked: boolean;
  terminatedRemoteSessions: number;
}

export interface OrchestrationEnvironmentPreferencesUpdateRequest {
  environmentId?: string;
  preferences: OrchestrationEnvironmentPreferences;
}
