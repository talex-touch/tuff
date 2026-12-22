/**
 * Shared types and stable error codes for Tuff DevOps Engineering Loops (`L099`–`L103`):
 * - Native PR lifecycle & thread linking (`L099`)
 * - PR event watch & CI logs/rerun auto-fix (`L100`)
 * - Local isolated PR Review Guides (`L101`)
 * - Issue tracker lifecycle & thread linking (`L102`)
 * - Source control writing style preferences & pre-push CI policy preflight (`L103`)
 */

export const DevOpsErrorCode = {
  PrHeadMoved: 'PR_HEAD_MOVED',
  PrNotFound: 'PR_NOT_FOUND',
  PrInvalidUrl: 'PR_INVALID_URL',
  PrApprovalRequired: 'PR_APPROVAL_REQUIRED',
  PrPrivateUnsupported: 'PR_PRIVATE_UNSUPPORTED',
  PrGuideDisabled: 'PR_GUIDE_DISABLED',
  PrGuideLimitExceeded: 'PR_GUIDE_LIMIT_EXCEEDED',
  CiLogUnavailable: 'CI_LOG_UNAVAILABLE',
  CiRerunFailed: 'CI_RERUN_FAILED',
  IssueNotFound: 'ISSUE_NOT_FOUND',
  IssueInvalidState: 'ISSUE_INVALID_STATE',
  IssueLimitExceeded: 'ISSUE_LIMIT_EXCEEDED',
  PreflightFailed: 'DEVOPS_PREFLIGHT_FAILED',
  PreferencesForbidden: 'DEVOPS_PREFERENCES_FORBIDDEN',
  AuthUnavailable: 'DEVOPS_AUTH_UNAVAILABLE',
  InvalidInput: 'DEVOPS_INVALID_INPUT',
  NetworkError: 'DEVOPS_NETWORK_ERROR',
  GitCommandFailed: 'DEVOPS_GIT_COMMAND_FAILED'
} as const

export type DevOpsErrorCodeValue = (typeof DevOpsErrorCode)[keyof typeof DevOpsErrorCode]

export class DevOpsError extends Error {
  readonly code: DevOpsErrorCodeValue
  readonly details?: Record<string, unknown>

  constructor(code: DevOpsErrorCodeValue, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'DevOpsError'
    this.code = code
    this.details = details
  }
}

export function isDevOpsError(error: unknown): error is DevOpsError {
  return error instanceof DevOpsError
}

export type PullRequestState = 'open' | 'closed' | 'merged'
export type PullRequestMergeMethod = 'merge' | 'squash' | 'rebase' | 'fast-forward'
export type PullRequestReviewVerdict = 'comment' | 'approve' | 'request-changes'
export type PullRequestIncludeSection = 'body' | 'checks' | 'threads' | 'comments' | 'diff'
export type PullRequestWatchUntil = 'checks' | 'merged'

export interface PullRequestLocator {
  readonly host?: string
  readonly repository?: string
  readonly number?: number
  readonly url?: string
  readonly environmentId?: string
}

export interface ParsedPullRequestRef {
  readonly host: string
  readonly repository: string
  readonly number: number
  readonly url: string
}

export interface PullRequestCheckSummary {
  readonly name: string
  readonly status: 'queued' | 'in_progress' | 'completed'
  readonly conclusion:
    | 'success'
    | 'failure'
    | 'neutral'
    | 'cancelled'
    | 'skipped'
    | 'timed_out'
    | 'action_required'
    | null
  readonly required: boolean
  readonly runId?: number
  readonly jobId?: number
  readonly htmlUrl?: string
}

export interface PullRequestReviewThread {
  readonly id: string
  readonly path: string
  readonly line: number | null
  readonly isResolved: boolean
  readonly comments: ReadonlyArray<{
    readonly id: string
    readonly author: string
    readonly body: string
    readonly createdAt: string
  }>
}

export interface PullRequestComment {
  readonly id: string
  readonly author: string
  readonly body: string
  readonly createdAt: string
}

export interface PullRequestSummary {
  readonly host: string
  readonly repository: string
  readonly number: number
  readonly url: string
  readonly title: string
  readonly state: PullRequestState
  readonly draft: boolean
  readonly headRef: string
  readonly baseRef: string
  readonly headSha: string
  readonly author: string
  readonly mergeable: boolean | null
  readonly mergeStateStatus?: string
  readonly updatedAt: string
  readonly labels: readonly string[]
  readonly checkCounts: {
    readonly total: number
    readonly passed: number
    readonly failed: number
    readonly pending: number
  }
}

export interface PullRequestDetail extends PullRequestSummary {
  readonly body?: string
  readonly checks?: readonly PullRequestCheckSummary[]
  readonly threads?: readonly PullRequestReviewThread[]
  readonly comments?: readonly PullRequestComment[]
  readonly diff?: string
  readonly diffTruncated?: boolean
}

export interface ThreadPullRequestLink {
  readonly threadId: string
  readonly host: string
  readonly repository: string
  readonly number: number
  readonly url: string
  readonly stackOrder: number
  readonly lastKnownState: PullRequestState | null
  readonly lastHeadSha: string | null
  readonly linkedAt: number
  readonly updatedAt: number
}

export interface PullRequestReviewLineComment {
  readonly path: string
  readonly line: number
  readonly startLine?: number
  readonly side?: 'new' | 'old'
  readonly body: string
}

export type BackgroundActivityProfile = 'balanced' | 'performance' | 'battery-saver'
export type SourceControlWritingMode = 'repo_conventions' | 'conventional_commits' | 'custom'

export interface DevOpsEnvironmentPreferences {
  readonly backgroundActivity: {
    readonly profile: BackgroundActivityProfile
  }
  readonly defaultThreadEnvMode: 'local' | 'worktree'
  readonly enableProviderUpdateChecks: boolean
  readonly newWorktreesStartFromOrigin: boolean
  readonly sourceControlWritingStyle: {
    readonly mode: SourceControlWritingMode
    readonly followChangeRequestTemplates: boolean
    readonly customInstructions: string
  }
}

export interface IssueSummary {
  readonly key: string
  readonly url: string
  readonly title: string
  readonly state: string
  readonly stateCategory: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  readonly updatedAt: string
}

export interface IssueDetail extends IssueSummary {
  readonly body: string
  readonly states: readonly string[]
  readonly comments: ReadonlyArray<{
    readonly id: string
    readonly author: string
    readonly body: string
    readonly createdAt: string
  }>
  readonly linkedPullRequests: ReadonlyArray<{
    readonly url: string
    readonly number: number
    readonly state: PullRequestState
  }>
}

export interface ThreadIssueLink {
  readonly threadId: string
  readonly projectId: string
  readonly key: string
  readonly url: string
  readonly title?: string
  readonly lastKnownState?: string
  readonly linkedAt: number
}

export interface PullRequestGuideSection {
  readonly title: string
  readonly intent: string
  readonly riskLevel: 'low' | 'medium' | 'high'
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly additions: number
    readonly deletions: number
    readonly anchorLine: number
    readonly notes: string
  }>
}

export interface PullRequestReviewGuide {
  readonly host: string
  readonly repository: string
  readonly number: number
  readonly url: string
  readonly headSha: string
  readonly summary: string
  readonly generatedAt: string
  readonly sections: readonly PullRequestGuideSection[]
  readonly riskHighlights: readonly string[]
  readonly totalFiles: number
  readonly totalAdditions: number
  readonly totalDeletions: number
}

export interface PullRequestGuideRunRecord {
  readonly key: string
  readonly ref: ParsedPullRequestRef
  readonly headSha: string
  readonly status: 'running' | 'ready' | 'failed'
  readonly startedAt: number
  readonly completedAt: number | null
  readonly errorCode: string | null
  readonly guide: PullRequestReviewGuide | null
}
