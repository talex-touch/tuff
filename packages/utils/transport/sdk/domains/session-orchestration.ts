import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationBoardUpdatedPayload,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationExtendBudgetRequest,
  OrchestrationExtendBudgetResult,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationGetWorktreeDiffRequest,
  OrchestrationGetWorktreeDiffResult,
  OrchestrationInboxUpdatedPayload,
  OrchestrationListBoardRequest,
  OrchestrationListBoardResult,
  OrchestrationListInboxRequest,
  OrchestrationListInboxResult,
  OrchestrationListSessionsRequest,
  OrchestrationListSessionsResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationResolvePermissionApprovalResult,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSessionUpdatedPayload,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
} from '../../../types/session-orchestration'
import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationArtifactKind,
  OrchestrationArtifactMeta,
  OrchestrationBoardClaimConflict,
  OrchestrationBoardItem,
  OrchestrationBoardStatus,
  OrchestrationBoardUpdatedPayload,
  OrchestrationBudgetPolicy,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationDelegateTaskRequest,
  OrchestrationDelegateTaskResult,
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
  OrchestrationListBoardRequest,
  OrchestrationListBoardResult,
  OrchestrationListInboxRequest,
  OrchestrationListInboxResult,
  OrchestrationListSessionsRequest,
  OrchestrationListSessionsResult,
  OrchestrationOutputValidationIssue,
  OrchestrationPutArtifactRequest,
  OrchestrationPutArtifactResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationReadSessionRequest,
  OrchestrationReadSessionResult,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationResolvePermissionApprovalResult,
  OrchestrationScheduleCreateRequest,
  OrchestrationScheduleCreateResult,
  OrchestrationSendMode,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSessionRole,
  OrchestrationSessionState,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdatedPayload,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationSubmitOutputRequest,
  OrchestrationSubmitOutputResult,
  OrchestrationTaskRecord,
  OrchestrationTaskStatus,
  OrchestrationTaskStatusRequest,
  OrchestrationTaskStatusResult,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferAction,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationUpstreamTaskResult,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
  OrchestrationWorkerAskRequest,
  OrchestrationWorkerAskResult,
  OrchestrationWorktreeChangedFile,
  OrchestrationWorktreeDiffSummary,
  OrchestrationWorktreeHandoffRequest,
  OrchestrationWorktreeHandoffResult,
  OrchestrationWorktreeSpec,
  SessionOrchestrationErrorCodeValue,
  SessionPermissionLevel,
} from '../../../types/session-orchestration'

export {
  clampPermissionCeiling,
  comparePermissionLevel,
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  isPermissionWithinCeiling,
  isSessionPermissionLevel,
  isTerminalOrchestrationTaskStatus,
  normalizeSessionPermissionLevel,
  ORCHESTRATION_ARTIFACT_KINDS,
  ORCHESTRATION_BOARD_STATUSES,
  ORCHESTRATION_BUDGET_HARD_LIMITS,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_INBOX_KINDS,
  ORCHESTRATION_INBOX_STATUSES,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  ORCHESTRATION_SEND_MODES,
  ORCHESTRATION_SESSION_ROLES,
  ORCHESTRATION_SESSION_STATES,
  ORCHESTRATION_TASK_STATUSES,
  ORCHESTRATION_TRANSFER_ACTIONS,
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
