import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationBoardUpdatedPayload,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationCreateThreadsRequest,
  OrchestrationCreateThreadsResult,
  OrchestrationEnvironmentLinkRequest,
  OrchestrationEnvironmentLinkResult,
  OrchestrationEnvironmentLinksRequest,
  OrchestrationEnvironmentLinksResult,
  OrchestrationEnvironmentPreferencesUpdateRequest,
  OrchestrationEnvironmentReadRequest,
  OrchestrationEnvironmentRecord,
  OrchestrationEnvironmentUnlinkRequest,
  OrchestrationEnvironmentUnlinkResult,
  OrchestrationExtendBudgetRequest,
  OrchestrationExtendBudgetResult,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationGetWorktreeDiffRequest,
  OrchestrationGetWorktreeDiffResult,
  OrchestrationInboxUpdatedPayload,
  OrchestrationInterruptSessionRequest,
  OrchestrationInterruptSessionResult,
  OrchestrationListBoardRequest,
  OrchestrationListBoardResult,
  OrchestrationListInboxRequest,
  OrchestrationListInboxResult,
  OrchestrationListSessionsRequest,
  OrchestrationListSessionsResult,
  OrchestrationOrganizeSessionRequest,
  OrchestrationOrganizeSessionResult,
  OrchestrationPendingRequestInput,
  OrchestrationPendingRequestResult,
  OrchestrationProjectCloneRequest,
  OrchestrationProjectConfigRecord,
  OrchestrationProjectCreateRequest,
  OrchestrationProjectDeleteRequest,
  OrchestrationProjectDeleteResult,
  OrchestrationProjectReadRequest,
  OrchestrationProjectUpdateRequest,
  OrchestrationQueueRequest,
  OrchestrationQueueResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationReclaimFromTerminalRequest,
  OrchestrationReclaimFromTerminalResult,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationResolvePermissionApprovalResult,
  OrchestrationScheduleDeleteRequest,
  OrchestrationScheduleDeleteResult,
  OrchestrationScheduleListRequest,
  OrchestrationScheduleListResult,
  OrchestrationScheduleRunNowRequest,
  OrchestrationScheduleRunNowResult,
  OrchestrationScheduleUpsertRequest,
  OrchestrationScheduleUpsertResult,
  OrchestrationSendAttachmentsRequest,
  OrchestrationSendAttachmentsResult,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSendToUserRequest,
  OrchestrationSendToUserResult,
  OrchestrationSessionUpdatedPayload,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationStopWorkflowRequest,
  OrchestrationStopWorkflowResult,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationUpdateSessionRequest,
  OrchestrationUpdateSessionResult,
  OrchestrationUserMessagePayload,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
  OrchestrationWorktreeListRequest,
  OrchestrationWorktreeListResult,
  OrchestrationWorktreeMergeRequest,
  OrchestrationWorktreeMergeResult,
  OrchestrationWorktreeStatusRequest,
  OrchestrationWorktreeStatusResult,
} from '../../../types/session-orchestration'
import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationArtifactKind,
  OrchestrationArtifactMeta,
  OrchestrationAttachmentRef,
  OrchestrationBoardClaimConflict,
  OrchestrationBoardItem,
  OrchestrationBoardStatus,
  OrchestrationBoardUpdatedPayload,
  OrchestrationBudgetPolicy,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationConfigureSessionRequest,
  OrchestrationConfigureSessionResult,
  OrchestrationContextTransferRecord,
  OrchestrationCreateThreadsItem,
  OrchestrationCreateThreadsRequest,
  OrchestrationCreateThreadsResult,
  OrchestrationDelegateTaskRequest,
  OrchestrationDelegateTaskResult,
  OrchestrationEnvironmentAccess,
  OrchestrationEnvironmentLinkRequest,
  OrchestrationEnvironmentLinkResult,
  OrchestrationEnvironmentLinksRequest,
  OrchestrationEnvironmentLinksResult,
  OrchestrationEnvironmentPreferences,
  OrchestrationEnvironmentPreferencesUpdateRequest,
  OrchestrationEnvironmentReadRequest,
  OrchestrationEnvironmentRecord,
  OrchestrationEnvironmentStatus,
  OrchestrationEnvironmentUnlinkRequest,
  OrchestrationEnvironmentUnlinkResult,
  OrchestrationExecutorCapability,
  OrchestrationExtendBudgetRequest,
  OrchestrationExtendBudgetResult,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationGetWorktreeDiffRequest,
  OrchestrationGetWorktreeDiffResult,
  OrchestrationInboxAnswer,
  OrchestrationInboxBudgetPayload,
  OrchestrationInboxItem,
  OrchestrationInboxKind,
  OrchestrationInboxPayload,
  OrchestrationInboxPermissionPayload,
  OrchestrationInboxQuestionPayload,
  OrchestrationInboxStatus,
  OrchestrationInboxUpdatedPayload,
  OrchestrationInteractionMode,
  OrchestrationInterruptSessionRequest,
  OrchestrationInterruptSessionResult,
  OrchestrationListBoardRequest,
  OrchestrationListBoardResult,
  OrchestrationListInboxRequest,
  OrchestrationListInboxResult,
  OrchestrationListProjectsResult,
  OrchestrationListSessionsRequest,
  OrchestrationListSessionsResult,
  OrchestrationMultiRepoDiffEntry,
  OrchestrationMultiRepoWorktreeDiffResult,
  OrchestrationOrganizeAction,
  OrchestrationOrganizeSessionRequest,
  OrchestrationOrganizeSessionResult,
  OrchestrationOutputContractRecord,
  OrchestrationOutputValidationIssue,
  OrchestrationPendingRequestAction,
  OrchestrationPendingRequestInput,
  OrchestrationPendingRequestResult,
  OrchestrationProjectCloneRequest,
  OrchestrationProjectConfigRecord,
  OrchestrationProjectCreateRequest,
  OrchestrationProjectDefaultEnvMode,
  OrchestrationProjectDeleteRequest,
  OrchestrationProjectDeleteResult,
  OrchestrationProjectModelSelection,
  OrchestrationProjectReadRequest,
  OrchestrationProjectScript,
  OrchestrationProjectSummary,
  OrchestrationProjectUpdateRequest,
  OrchestrationPutArtifactRequest,
  OrchestrationPutArtifactResult,
  OrchestrationQueueAction,
  OrchestrationQueueItemView,
  OrchestrationQueueRequest,
  OrchestrationQueueResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationReadSessionRequest,
  OrchestrationReadSessionResult,
  OrchestrationReclaimFromTerminalRequest,
  OrchestrationReclaimFromTerminalResult,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationResolvePermissionApprovalResult,
  OrchestrationResultRunSummary,
  OrchestrationRunGroupBudgetRecord,
  OrchestrationScheduleCreateRequest,
  OrchestrationScheduleCreateResult,
  OrchestrationScheduleDeleteRequest,
  OrchestrationScheduleDeleteResult,
  OrchestrationScheduleListRequest,
  OrchestrationScheduleListResult,
  OrchestrationScheduleRecord,
  OrchestrationScheduleRunNowRequest,
  OrchestrationScheduleRunNowResult,
  OrchestrationScheduleSpec,
  OrchestrationScheduleType,
  OrchestrationScheduleUpsertRequest,
  OrchestrationScheduleUpsertResult,
  OrchestrationSearchSessionsRequest,
  OrchestrationSearchSessionsResult,
  OrchestrationSendAttachmentsRequest,
  OrchestrationSendAttachmentsResult,
  OrchestrationSendMode,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSendToUserRequest,
  OrchestrationSendToUserResult,
  OrchestrationSessionRole,
  OrchestrationSessionState,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdatedPayload,
  OrchestrationSessionWorktreeRecord,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationStopWorkflowRequest,
  OrchestrationStopWorkflowResult,
  OrchestrationSubmitOutputRequest,
  OrchestrationSubmitOutputResult,
  OrchestrationTaskRecord,
  OrchestrationTaskRecoveryPolicy,
  OrchestrationTaskRole,
  OrchestrationTaskStatus,
  OrchestrationTaskStatusRequest,
  OrchestrationTaskStatusResult,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTaskWorkState,
  OrchestrationTokenUsageDelta,
  OrchestrationTransferAction,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationTransferSourcePoint,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationUpdateSessionAction,
  OrchestrationUpdateSessionRequest,
  OrchestrationUpdateSessionResult,
  OrchestrationUpstreamTaskResult,
  OrchestrationUserMessagePayload,
  OrchestrationVerificationPolicy,
  OrchestrationVerifierDefect,
  OrchestrationVerifierVerdict,
  OrchestrationWaitSessionRequest,
  OrchestrationWaitSessionResult,
  OrchestrationWebhookDedupeConfig,
  OrchestrationWebhookDeliveryResult,
  OrchestrationWebhookFilter,
  OrchestrationWebhookSignatureConfig,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
  OrchestrationWorkerAskRequest,
  OrchestrationWorkerAskResult,
  OrchestrationWorkspaceStrategy,
  OrchestrationWorktreeChangedFile,
  OrchestrationWorktreeDiffSummary,
  OrchestrationWorktreeHandoffRequest,
  OrchestrationWorktreeHandoffResult,
  OrchestrationWorktreeListEntry,
  OrchestrationWorktreeListRequest,
  OrchestrationWorktreeListResult,
  OrchestrationWorktreeMergeConflictFile,
  OrchestrationWorktreeMergeRequest,
  OrchestrationWorktreeMergeResult,
  OrchestrationWorktreeMergeStrategy,
  OrchestrationWorktreeRevertRequest,
  OrchestrationWorktreeRevertResult,
  OrchestrationWorktreeSpec,
  OrchestrationWorktreeStatusRequest,
  OrchestrationWorktreeStatusResult,
  SessionOrchestrationErrorCodeValue,
  SessionPermissionLevel,
} from '../../../types/session-orchestration'

export {
  clampPermissionCeiling,
  comparePermissionLevel,
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  DEFAULT_ORCHESTRATION_COST_LIMITS,
  isPermissionWithinCeiling,
  isSessionPermissionLevel,
  isTerminalOrchestrationTaskStatus,
  normalizeSessionPermissionLevel,
  ORCHESTRATION_ARTIFACT_KINDS,
  ORCHESTRATION_BOARD_STATUSES,
  ORCHESTRATION_BUDGET_HARD_LIMITS,
  ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS,
  ORCHESTRATION_ENVIRONMENT_STATUSES,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_INBOX_KINDS,
  ORCHESTRATION_INBOX_STATUSES,
  ORCHESTRATION_INTERACTION_MODES,
  ORCHESTRATION_ORGANIZE_ACTIONS,
  ORCHESTRATION_PENDING_REQUEST_ACTIONS,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_QUEUE_ACTIONS,
  ORCHESTRATION_RESOURCE_LIMITS,
  ORCHESTRATION_SCHEDULE_TYPES,
  ORCHESTRATION_SEND_MODES,
  ORCHESTRATION_SESSION_ROLES,
  ORCHESTRATION_SESSION_STATES,
  ORCHESTRATION_TASK_RECOVERY_POLICIES,
  ORCHESTRATION_TASK_ROLES,
  ORCHESTRATION_TASK_STATUSES,
  ORCHESTRATION_TASK_WORK_STATES,
  ORCHESTRATION_TRANSFER_ACTIONS,
  ORCHESTRATION_UPDATE_SESSION_ACTIONS,
  ORCHESTRATION_WORKTREE_MERGE_STRATEGIES,
  SESSION_PERMISSION_LEVELS,
  SessionOrchestrationErrorCode,
} from '../../../types/session-orchestration'

/**
 * Host-only Tuffer Session Orchestration Control Plane domain SDK.
 *
 * Every handler in this domain is strictly host-owned (`assertHostOwned` in main):
 * plugins, subframes, and non-host windows are rejected at the transport boundary.
 */
export const SessionOrchestrationEvents = {
  getCapabilities: defineEvent('session-orchestration')
    .module('api')
    .event('get-capabilities')
    .define<OrchestrationGetCapabilitiesRequest | void, OrchestrationCapabilitiesSnapshot>(),
  listSessions: defineEvent('session-orchestration')
    .module('api')
    .event('list-sessions')
    .define<OrchestrationListSessionsRequest | void, OrchestrationListSessionsResult>(),
  spawnSession: defineEvent('session-orchestration')
    .module('api')
    .event('spawn-session')
    .define<OrchestrationSpawnSessionRequest, OrchestrationSpawnSessionResult>(),
  sendSession: defineEvent('session-orchestration')
    .module('api')
    .event('send-session')
    .define<OrchestrationSendSessionRequest, OrchestrationSendSessionResult>(),
  cancelTask: defineEvent('session-orchestration')
    .module('api')
    .event('cancel-task')
    .define<OrchestrationCancelTaskRequest, OrchestrationCancelTaskResult>(),
  transferSession: defineEvent('session-orchestration')
    .module('api')
    .event('transfer-session')
    .define<OrchestrationTransferSessionRequest, OrchestrationTransferSessionResult>(),
  listBoard: defineEvent('session-orchestration')
    .module('api')
    .event('list-board')
    .define<OrchestrationListBoardRequest | void, OrchestrationListBoardResult>(),
  updateBoard: defineEvent('session-orchestration')
    .module('api')
    .event('update-board')
    .define<OrchestrationUpdateBoardRequest, OrchestrationUpdateBoardResult>(),
  readArtifact: defineEvent('session-orchestration')
    .module('api')
    .event('read-artifact')
    .define<OrchestrationReadArtifactRequest, OrchestrationReadArtifactResult>(),
  getWorktreeDiff: defineEvent('session-orchestration')
    .module('api')
    .event('get-worktree-diff')
    .define<OrchestrationGetWorktreeDiffRequest, OrchestrationGetWorktreeDiffResult>(),
  listInbox: defineEvent('session-orchestration')
    .module('api')
    .event('list-inbox')
    .define<OrchestrationListInboxRequest | void, OrchestrationListInboxResult>(),
  answerInboxQuestion: defineEvent('session-orchestration')
    .module('api')
    .event('answer-inbox-question')
    .define<OrchestrationAnswerInboxQuestionRequest, OrchestrationAnswerInboxQuestionResult>(),
  withdrawInboxQuestion: defineEvent('session-orchestration')
    .module('api')
    .event('withdraw-inbox-question')
    .define<OrchestrationWithdrawInboxQuestionRequest, OrchestrationWithdrawInboxQuestionResult>(),
  resolvePermissionApproval: defineEvent('session-orchestration')
    .module('api')
    .event('resolve-permission-approval')
    .define<
      OrchestrationResolvePermissionApprovalRequest,
      OrchestrationResolvePermissionApprovalResult
    >(),
  extendBudget: defineEvent('session-orchestration')
    .module('api')
    .event('extend-budget')
    .define<OrchestrationExtendBudgetRequest, OrchestrationExtendBudgetResult>(),
  push: {
    sessionUpdated: defineEvent('session-orchestration')
      .module('push')
      .event('session-updated')
      .define<OrchestrationSessionUpdatedPayload, void>(),
    taskUpdated: defineEvent('session-orchestration')
      .module('push')
      .event('task-updated')
      .define<OrchestrationTaskUpdatedPayload, void>(),
    inboxUpdated: defineEvent('session-orchestration')
      .module('push')
      .event('inbox-updated')
      .define<OrchestrationInboxUpdatedPayload, void>(),
    boardUpdated: defineEvent('session-orchestration')
      .module('push')
      .event('board-updated')
      .define<OrchestrationBoardUpdatedPayload, void>(),
  },
} as const

export interface SessionOrchestrationSdk {
  getCapabilities: (
    request?: OrchestrationGetCapabilitiesRequest,
  ) => Promise<OrchestrationCapabilitiesSnapshot>
  listSessions: (
    request?: OrchestrationListSessionsRequest,
  ) => Promise<OrchestrationListSessionsResult>
  spawnSession: (
    request: OrchestrationSpawnSessionRequest,
  ) => Promise<OrchestrationSpawnSessionResult>
  sendSession: (
    request: OrchestrationSendSessionRequest,
  ) => Promise<OrchestrationSendSessionResult>
  cancelTask: (
    request: OrchestrationCancelTaskRequest,
  ) => Promise<OrchestrationCancelTaskResult>
  transferSession: (
    request: OrchestrationTransferSessionRequest,
  ) => Promise<OrchestrationTransferSessionResult>
  listBoard: (
    request?: OrchestrationListBoardRequest,
  ) => Promise<OrchestrationListBoardResult>
  updateBoard: (
    request: OrchestrationUpdateBoardRequest,
  ) => Promise<OrchestrationUpdateBoardResult>
  readArtifact: (
    request: OrchestrationReadArtifactRequest,
  ) => Promise<OrchestrationReadArtifactResult>
  getWorktreeDiff?: (
    request: OrchestrationGetWorktreeDiffRequest,
  ) => Promise<OrchestrationGetWorktreeDiffResult>
  listInbox: (
    request?: OrchestrationListInboxRequest,
  ) => Promise<OrchestrationListInboxResult>
  answerInboxQuestion: (
    request: OrchestrationAnswerInboxQuestionRequest,
  ) => Promise<OrchestrationAnswerInboxQuestionResult>
  withdrawInboxQuestion: (
    request: OrchestrationWithdrawInboxQuestionRequest,
  ) => Promise<OrchestrationWithdrawInboxQuestionResult>
  resolvePermissionApproval?: (
    request: OrchestrationResolvePermissionApprovalRequest,
  ) => Promise<OrchestrationResolvePermissionApprovalResult>
  extendBudget: (
    request: OrchestrationExtendBudgetRequest,
  ) => Promise<OrchestrationExtendBudgetResult>
  onSessionUpdated: (
    listener: (payload: OrchestrationSessionUpdatedPayload) => void,
  ) => () => void
  onTaskUpdated: (
    listener: (payload: OrchestrationTaskUpdatedPayload) => void,
  ) => () => void
  onInboxUpdated: (
    listener: (payload: OrchestrationInboxUpdatedPayload) => void,
  ) => () => void
  onBoardUpdated: (
    listener: (payload: OrchestrationBoardUpdatedPayload) => void,
  ) => () => void
}

export function createSessionOrchestrationSdk(
  transport: Pick<ITuffTransport, 'send' | 'on'>,
): SessionOrchestrationSdk {
  return {
    getCapabilities: request => transport.send(SessionOrchestrationEvents.getCapabilities, request),
    listSessions: request => transport.send(SessionOrchestrationEvents.listSessions, request),
    spawnSession: request => transport.send(SessionOrchestrationEvents.spawnSession, request),
    sendSession: request => transport.send(SessionOrchestrationEvents.sendSession, request),
    cancelTask: request => transport.send(SessionOrchestrationEvents.cancelTask, request),
    transferSession: request => transport.send(SessionOrchestrationEvents.transferSession, request),
    listBoard: request => transport.send(SessionOrchestrationEvents.listBoard, request),
    updateBoard: request => transport.send(SessionOrchestrationEvents.updateBoard, request),
    readArtifact: request => transport.send(SessionOrchestrationEvents.readArtifact, request),
    getWorktreeDiff: request =>
      transport.send(SessionOrchestrationEvents.getWorktreeDiff, request),
    listInbox: request => transport.send(SessionOrchestrationEvents.listInbox, request),
    answerInboxQuestion: request =>
      transport.send(SessionOrchestrationEvents.answerInboxQuestion, request),
    withdrawInboxQuestion: request =>
      transport.send(SessionOrchestrationEvents.withdrawInboxQuestion, request),
    resolvePermissionApproval: request =>
      transport.send(SessionOrchestrationEvents.resolvePermissionApproval, request),
    extendBudget: request => transport.send(SessionOrchestrationEvents.extendBudget, request),
    onSessionUpdated: listener =>
      transport.on(SessionOrchestrationEvents.push.sessionUpdated, listener),
    onTaskUpdated: listener =>
      transport.on(SessionOrchestrationEvents.push.taskUpdated, listener),
    onInboxUpdated: listener =>
      transport.on(SessionOrchestrationEvents.push.inboxUpdated, listener),
    onBoardUpdated: listener =>
      transport.on(SessionOrchestrationEvents.push.boardUpdated, listener),
  }
}

/**
 * Extended v2 Host-only Session Orchestration events (L001–L026).
 * Kept distinct from the 15 v1 core events on {@link SessionOrchestrationEvents}
 * so v1 acceptance contracts stay strictly invariant while exposing full T3 parity controls.
 */
export const SessionOrchestrationV2Events = {
  queue: defineEvent('session-orchestration-v2')
    .module('api')
    .event('queue')
    .define<OrchestrationQueueRequest, OrchestrationQueueResult>(),
  createThreads: defineEvent('session-orchestration-v2')
    .module('api')
    .event('create-threads')
    .define<OrchestrationCreateThreadsRequest, OrchestrationCreateThreadsResult>(),
  interruptSession: defineEvent('session-orchestration-v2')
    .module('api')
    .event('interrupt-session')
    .define<OrchestrationInterruptSessionRequest, OrchestrationInterruptSessionResult>(),
  stopWorkflow: defineEvent('session-orchestration-v2')
    .module('api')
    .event('stop-workflow')
    .define<OrchestrationStopWorkflowRequest, OrchestrationStopWorkflowResult>(),
  organizeSession: defineEvent('session-orchestration-v2')
    .module('api')
    .event('organize-session')
    .define<OrchestrationOrganizeSessionRequest, OrchestrationOrganizeSessionResult>(),
  updateSession: defineEvent('session-orchestration-v2')
    .module('api')
    .event('update-session')
    .define<OrchestrationUpdateSessionRequest, OrchestrationUpdateSessionResult>(),
  sendAttachments: defineEvent('session-orchestration-v2')
    .module('api')
    .event('send-attachments')
    .define<OrchestrationSendAttachmentsRequest, OrchestrationSendAttachmentsResult>(),
  worktreeStatus: defineEvent('session-orchestration-v2')
    .module('api')
    .event('worktree-status')
    .define<OrchestrationWorktreeStatusRequest | void, OrchestrationWorktreeStatusResult>(),
  worktreeList: defineEvent('session-orchestration-v2')
    .module('api')
    .event('worktree-list')
    .define<OrchestrationWorktreeListRequest | void, OrchestrationWorktreeListResult>(),
  worktreeMerge: defineEvent('session-orchestration-v2')
    .module('api')
    .event('worktree-merge')
    .define<OrchestrationWorktreeMergeRequest, OrchestrationWorktreeMergeResult>(),
  reclaimFromTerminal: defineEvent('session-orchestration-v2')
    .module('api')
    .event('reclaim-from-terminal')
    .define<OrchestrationReclaimFromTerminalRequest, OrchestrationReclaimFromTerminalResult>(),
  listSchedules: defineEvent('session-orchestration-v2')
    .module('api')
    .event('list-schedules')
    .define<OrchestrationScheduleListRequest | void, OrchestrationScheduleListResult>(),
  upsertSchedule: defineEvent('session-orchestration-v2')
    .module('api')
    .event('upsert-schedule')
    .define<OrchestrationScheduleUpsertRequest, OrchestrationScheduleUpsertResult>(),
  deleteSchedule: defineEvent('session-orchestration-v2')
    .module('api')
    .event('delete-schedule')
    .define<OrchestrationScheduleDeleteRequest, OrchestrationScheduleDeleteResult>(),
  runScheduleNow: defineEvent('session-orchestration-v2')
    .module('api')
    .event('run-schedule-now')
    .define<OrchestrationScheduleRunNowRequest, OrchestrationScheduleRunNowResult>(),
  sendToUser: defineEvent('session-orchestration-v2')
    .module('api')
    .event('send-to-user')
    .define<OrchestrationSendToUserRequest, OrchestrationSendToUserResult>(),
  pendingRequest: defineEvent('session-orchestration-v2')
    .module('api')
    .event('pending-request')
    .define<OrchestrationPendingRequestInput, OrchestrationPendingRequestResult>(),
  readProject: defineEvent('session-orchestration-v2')
    .module('api')
    .event('read-project')
    .define<OrchestrationProjectReadRequest, OrchestrationProjectConfigRecord>(),
  createProject: defineEvent('session-orchestration-v2')
    .module('api')
    .event('create-project')
    .define<OrchestrationProjectCreateRequest, OrchestrationProjectConfigRecord>(),
  cloneProject: defineEvent('session-orchestration-v2')
    .module('api')
    .event('clone-project')
    .define<OrchestrationProjectCloneRequest, OrchestrationProjectConfigRecord>(),
  updateProject: defineEvent('session-orchestration-v2')
    .module('api')
    .event('update-project')
    .define<OrchestrationProjectUpdateRequest, OrchestrationProjectConfigRecord>(),
  deleteProject: defineEvent('session-orchestration-v2')
    .module('api')
    .event('delete-project')
    .define<OrchestrationProjectDeleteRequest, OrchestrationProjectDeleteResult>(),
  readEnvironment: defineEvent('session-orchestration-v2')
    .module('api')
    .event('read-environment')
    .define<OrchestrationEnvironmentReadRequest | void, OrchestrationEnvironmentRecord>(),
  listEnvironments: defineEvent('session-orchestration-v2')
    .module('api')
    .event('list-environments')
    .define<OrchestrationEnvironmentLinksRequest | void, OrchestrationEnvironmentLinksResult>(),
  linkEnvironment: defineEvent('session-orchestration-v2')
    .module('api')
    .event('link-environment')
    .define<OrchestrationEnvironmentLinkRequest, OrchestrationEnvironmentLinkResult>(),
  unlinkEnvironment: defineEvent('session-orchestration-v2')
    .module('api')
    .event('unlink-environment')
    .define<OrchestrationEnvironmentUnlinkRequest, OrchestrationEnvironmentUnlinkResult>(),
  updateEnvironmentPreferences: defineEvent('session-orchestration-v2')
    .module('api')
    .event('update-environment-preferences')
    .define<OrchestrationEnvironmentPreferencesUpdateRequest, OrchestrationEnvironmentRecord>(),
  push: {
    userMessage: defineEvent('session-orchestration-v2')
      .module('push')
      .event('user-message')
      .define<OrchestrationUserMessagePayload, void>(),
  },
} as const

export interface SessionOrchestrationV2Sdk {
  queue: (request: OrchestrationQueueRequest) => Promise<OrchestrationQueueResult>
  createThreads: (
    request: OrchestrationCreateThreadsRequest,
  ) => Promise<OrchestrationCreateThreadsResult>
  interruptSession: (
    request: OrchestrationInterruptSessionRequest,
  ) => Promise<OrchestrationInterruptSessionResult>
  stopWorkflow: (
    request: OrchestrationStopWorkflowRequest,
  ) => Promise<OrchestrationStopWorkflowResult>
  organizeSession: (
    request: OrchestrationOrganizeSessionRequest,
  ) => Promise<OrchestrationOrganizeSessionResult>
  updateSession: (
    request: OrchestrationUpdateSessionRequest,
  ) => Promise<OrchestrationUpdateSessionResult>
  sendAttachments: (
    request: OrchestrationSendAttachmentsRequest,
  ) => Promise<OrchestrationSendAttachmentsResult>
  worktreeStatus: (
    request?: OrchestrationWorktreeStatusRequest,
  ) => Promise<OrchestrationWorktreeStatusResult>
  worktreeList: (
    request?: OrchestrationWorktreeListRequest,
  ) => Promise<OrchestrationWorktreeListResult>
  worktreeMerge: (
    request: OrchestrationWorktreeMergeRequest,
  ) => Promise<OrchestrationWorktreeMergeResult>
  reclaimFromTerminal: (
    request: OrchestrationReclaimFromTerminalRequest,
  ) => Promise<OrchestrationReclaimFromTerminalResult>
  listSchedules: (
    request?: OrchestrationScheduleListRequest,
  ) => Promise<OrchestrationScheduleListResult>
  upsertSchedule: (
    request: OrchestrationScheduleUpsertRequest,
  ) => Promise<OrchestrationScheduleUpsertResult>
  deleteSchedule: (
    request: OrchestrationScheduleDeleteRequest,
  ) => Promise<OrchestrationScheduleDeleteResult>
  runScheduleNow: (
    request: OrchestrationScheduleRunNowRequest,
  ) => Promise<OrchestrationScheduleRunNowResult>
  sendToUser: (request: OrchestrationSendToUserRequest) => Promise<OrchestrationSendToUserResult>
  pendingRequest: (
    request: OrchestrationPendingRequestInput,
  ) => Promise<OrchestrationPendingRequestResult>
  readProject: (
    request: OrchestrationProjectReadRequest,
  ) => Promise<OrchestrationProjectConfigRecord>
  createProject: (
    request: OrchestrationProjectCreateRequest,
  ) => Promise<OrchestrationProjectConfigRecord>
  cloneProject: (
    request: OrchestrationProjectCloneRequest,
  ) => Promise<OrchestrationProjectConfigRecord>
  updateProject: (
    request: OrchestrationProjectUpdateRequest,
  ) => Promise<OrchestrationProjectConfigRecord>
  deleteProject: (
    request: OrchestrationProjectDeleteRequest,
  ) => Promise<OrchestrationProjectDeleteResult>
  readEnvironment: (
    request?: OrchestrationEnvironmentReadRequest,
  ) => Promise<OrchestrationEnvironmentRecord>
  listEnvironments: (
    request?: OrchestrationEnvironmentLinksRequest,
  ) => Promise<OrchestrationEnvironmentLinksResult>
  linkEnvironment: (
    request: OrchestrationEnvironmentLinkRequest,
  ) => Promise<OrchestrationEnvironmentLinkResult>
  unlinkEnvironment: (
    request: OrchestrationEnvironmentUnlinkRequest,
  ) => Promise<OrchestrationEnvironmentUnlinkResult>
  updateEnvironmentPreferences: (
    request: OrchestrationEnvironmentPreferencesUpdateRequest,
  ) => Promise<OrchestrationEnvironmentRecord>
  onUserMessage: (listener: (payload: OrchestrationUserMessagePayload) => void) => () => void
}

export function createSessionOrchestrationV2Sdk(
  transport: Pick<ITuffTransport, 'send' | 'on'>,
): SessionOrchestrationV2Sdk {
  return {
    queue: request => transport.send(SessionOrchestrationV2Events.queue, request),
    createThreads: request => transport.send(SessionOrchestrationV2Events.createThreads, request),
    interruptSession: request =>
      transport.send(SessionOrchestrationV2Events.interruptSession, request),
    stopWorkflow: request => transport.send(SessionOrchestrationV2Events.stopWorkflow, request),
    organizeSession: request =>
      transport.send(SessionOrchestrationV2Events.organizeSession, request),
    updateSession: request => transport.send(SessionOrchestrationV2Events.updateSession, request),
    sendAttachments: request =>
      transport.send(SessionOrchestrationV2Events.sendAttachments, request),
    worktreeStatus: request => transport.send(SessionOrchestrationV2Events.worktreeStatus, request),
    worktreeList: request => transport.send(SessionOrchestrationV2Events.worktreeList, request),
    worktreeMerge: request => transport.send(SessionOrchestrationV2Events.worktreeMerge, request),
    reclaimFromTerminal: request =>
      transport.send(SessionOrchestrationV2Events.reclaimFromTerminal, request),
    listSchedules: request => transport.send(SessionOrchestrationV2Events.listSchedules, request),
    upsertSchedule: request => transport.send(SessionOrchestrationV2Events.upsertSchedule, request),
    deleteSchedule: request => transport.send(SessionOrchestrationV2Events.deleteSchedule, request),
    runScheduleNow: request => transport.send(SessionOrchestrationV2Events.runScheduleNow, request),
    sendToUser: request => transport.send(SessionOrchestrationV2Events.sendToUser, request),
    pendingRequest: request => transport.send(SessionOrchestrationV2Events.pendingRequest, request),
    readProject: request => transport.send(SessionOrchestrationV2Events.readProject, request),
    createProject: request => transport.send(SessionOrchestrationV2Events.createProject, request),
    cloneProject: request => transport.send(SessionOrchestrationV2Events.cloneProject, request),
    updateProject: request => transport.send(SessionOrchestrationV2Events.updateProject, request),
    deleteProject: request => transport.send(SessionOrchestrationV2Events.deleteProject, request),
    readEnvironment: request =>
      transport.send(SessionOrchestrationV2Events.readEnvironment, request),
    listEnvironments: request =>
      transport.send(SessionOrchestrationV2Events.listEnvironments, request),
    linkEnvironment: request =>
      transport.send(SessionOrchestrationV2Events.linkEnvironment, request),
    unlinkEnvironment: request =>
      transport.send(SessionOrchestrationV2Events.unlinkEnvironment, request),
    updateEnvironmentPreferences: request =>
      transport.send(SessionOrchestrationV2Events.updateEnvironmentPreferences, request),
    onUserMessage: listener => transport.on(SessionOrchestrationV2Events.push.userMessage, listener),
  }
}
