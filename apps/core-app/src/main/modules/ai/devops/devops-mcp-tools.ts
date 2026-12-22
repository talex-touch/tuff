/**
 * DevOps MCP & Unified Tool Catalog registrations (`L099`–`L103`).
 *
 * Exported cleanly for 1-line wiring into `orchestrator-mcp-tools.ts` and
 * `unified-tool-catalog.ts` by `@integrator`, keeping E02's 6-core default surface
 * untouched while exposing full upstream T3 DevOps/PR/CI/Issue/Guide/Preferences parity.
 */

import type { JsonSchema } from '@talex-touch/utils'
import type { UnifiedGatewayToolSpec } from '../unified-tool-catalog'
import type { McpCallOutcome, McpToolDescriptor } from '../../mcp-host/mcp-host-protocol'
import { hostRedactionPipeline } from '../../secret-vault/host-redaction-pipeline'
import {
  formatPullRequestDraft,
  runDevOpsPreflight,
  type DevOpsCallerContext,
  type DevOpsPreferencesPatch,
  type DevOpsPreferencesStore
} from './devops-preflight-service'
import type { GitForgeService } from './git-forge-service'
import type { IssueTrackerService } from './issue-tracker-service'
import type { PrGuideService } from './pr-guide-service'
import type { PrWatchCoordinator } from './pr-watch-coordinator'
import {
  isDevOpsError,
  type PullRequestIncludeSection,
  type PullRequestMergeMethod,
  type PullRequestReviewLineComment,
  type PullRequestReviewVerdict,
  type PullRequestState,
  type PullRequestWatchUntil
} from './types'

/**
 * Exact 1-to-1 mapping from upstream T3 DevOps MCP tool names to Tuff canonical names.
 */
export const T3_TO_TUFF_DEVOPS_TOOL_MAP = Object.freeze({
  pull_request_create: 'tuff_pr_create',
  pull_request_list: 'tuff_pr_list',
  pull_request_read: 'tuff_pr_read',
  pull_request_update: 'tuff_pr_update',
  pull_request_review: 'tuff_pr_review',
  pull_request_respond: 'tuff_pr_respond',
  pull_request_merge: 'tuff_pr_merge',
  link_pull_request: 'tuff_pr_link',
  link_pull_requests: 'tuff_pr_link_many',
  unlink_pull_request: 'tuff_pr_unlink',
  unlink_pull_requests: 'tuff_pr_unlink_many',
  list_thread_pull_requests: 'tuff_pr_list_thread',
  watch_pull_request: 'tuff_pr_watch',
  unwatch_pull_request: 'tuff_pr_unwatch',
  ci_logs: 'tuff_ci_logs',
  ci_rerun: 'tuff_ci_rerun',
  write_pull_request_guides: 'tuff_pr_guide_write',
  read_pull_request_guide: 'tuff_pr_guide_read',
  list_issues: 'tuff_issue_list',
  read_issue: 'tuff_issue_read',
  create_issue: 'tuff_issue_create',
  comment_on_issue: 'tuff_issue_comment',
  set_issue_state: 'tuff_issue_set_state',
  link_issue: 'tuff_issue_link',
  unlink_issue: 'tuff_issue_unlink',
  list_thread_issues: 'tuff_issue_list_thread',
  t3_environment_preferences_update: 'tuff_devops_preferences_update'
} as const)

const PR_LOCATOR_PROPS = {
  environmentId: { type: 'string' },
  host: { type: 'string' },
  repository: { type: 'string' },
  number: { type: 'integer', minimum: 1, description: 'Default: the branch PR.' },
  url: { type: 'string' }
} as const

export const DEVOPS_MCP_TOOLS: readonly McpToolDescriptor[] = [
  // --- L099: Pull Request Lifecycle & Thread Links ---
  {
    name: 'tuff_pr_create',
    description:
      'Push this thread branch (after local preflight policy checks), open its PR and link it to the thread, or return its existing open PR.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        base: { type: 'string' },
        draft: { type: 'boolean' },
        private: { type: 'boolean' },
        environmentId: { type: 'string' },
        skipPreflight: { type: 'boolean' }
      },
      required: ['title', 'body'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_list',
    description: 'List pull requests in this thread repository, recently updated first.',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'string' },
        environmentId: { type: 'string' },
        repository: { type: 'string' },
        involvement: { type: 'string', enum: ['all', 'reviewing', 'authored'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        query: { type: 'string' },
        state: { type: 'string', enum: ['all', 'open', 'closed', 'merged'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_read',
    description:
      'Read a PR state, headSha, and check counts. `include` adds body, checks, threads, comments, or redacted diff.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        cursor: { type: 'string' },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['body', 'checks', 'threads', 'comments', 'diff'] }
        },
        includeResolved: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_update',
    description:
      'Edit a PR title, body, labels, reviewers, open/closed state, or draft/ready state.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        title: { type: 'string' },
        body: { type: 'string' },
        addLabels: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 25 },
        removeLabels: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 25 },
        requestReviewers: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 25 },
        ready: { type: 'boolean' },
        state: { type: 'string', enum: ['open', 'closed'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_review',
    description:
      'Submit a PR review (approve, request-changes, or comment) with optional line comments. Approving requires expectedHeadSha and refuses if head moved.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        verdict: { type: 'string', enum: ['comment', 'approve', 'request-changes'] },
        body: { type: 'string' },
        expectedHeadSha: { type: 'string' },
        comments: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              line: { type: 'integer', minimum: 1 },
              startLine: { type: 'integer', minimum: 1 },
              side: { type: 'string', enum: ['new', 'old'] },
              body: { type: 'string' }
            },
            required: ['path', 'line', 'body'],
            additionalProperties: false
          }
        }
      },
      required: ['verdict'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_respond',
    description:
      'Reply to, resolve, or reopen a PR review thread; without reviewThreadId, posts a top-level PR comment.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        reviewThreadId: { type: 'string' },
        body: { type: 'string' },
        resolved: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_merge',
    description:
      'Merge a PR (or open PR stack bottom-to-top). Refuses fail-closed if head moved from expectedHeadSha.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        expectedHeadSha: { type: 'string' },
        method: { type: 'string', enum: ['merge', 'squash', 'rebase', 'fast-forward'] },
        auto: { type: 'boolean' },
        stack: { type: 'boolean' }
      },
      required: ['expectedHeadSha'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_link',
    description: 'Link a PR to a thread so Tuff tracks its status and stack order.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        threadId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_link_many',
    description: 'Link multiple PR URLs to a thread; non-PR URLs return in invalidUrls.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' },
        threadId: { type: 'string' },
        urls: { type: 'array', items: { type: 'string' }, minItems: 1 }
      },
      required: ['urls'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_unlink',
    description: 'Unlink a PR from a thread. Succeeds with wasLinked=false when not linked.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        threadId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_unlink_many',
    description:
      'Unlink a thread PRs whose last known state matches states; PRs with unknown state stay linked.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' },
        threadId: { type: 'string' },
        states: {
          type: 'array',
          items: { type: 'string', enum: ['open', 'closed', 'merged'] },
          minItems: 1
        }
      },
      required: ['states'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_list_thread',
    description:
      'List PRs linked to a thread with last known state and stack order (bottom to top).',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'string' },
        environmentId: { type: 'string' },
        threadId: { type: 'string' },
        states: { type: 'array', items: { type: 'string', enum: ['open', 'closed', 'merged'] } }
      },
      additionalProperties: false
    }
  },
  // --- L100: PR Watch & CI Logs / Rerun ---
  {
    name: 'tuff_pr_watch',
    description:
      'Watch an open PR for this thread (auto-linking it). Wakes on failed checks, passed required checks, new comments/reviews, conflicts, and merge/close.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        threadId: { type: 'string' },
        until: { type: 'string', enum: ['checks', 'merged'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_unwatch',
    description: 'Stop watching a PR for this thread. The PR stays linked.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        threadId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_ci_logs',
    description:
      'Read the redacted tail (1..2000 lines, default 200) of a PR failing check log or named check.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        check: { type: 'string' },
        tailLines: { type: 'integer', minimum: 1, maximum: 2000 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_ci_rerun',
    description: 'Re-run a PR failing checks or one named check.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS,
        check: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  // --- L101: PR Review Guides ---
  {
    name: 'tuff_pr_guide_write',
    description:
      'Generate structured review guides for up to 20 PRs in isolated temporary checkouts; joins concurrent same-head runs.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' },
        pullRequests: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              host: { type: 'string' },
              repository: { type: 'string' },
              number: { type: 'integer', minimum: 1 },
              url: { type: 'string' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['pullRequests'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pr_guide_read',
    description: 'Read a PR stored review guide and run state without starting a new run.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PR_LOCATOR_PROPS
      },
      additionalProperties: false
    }
  },
  // --- L102: Issue Tracker Lifecycle & Thread Links ---
  {
    name: 'tuff_issue_list',
    description: 'List issues in a project tracker (newest updated first) with cursor pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        query: { type: 'string' },
        state: { type: 'string', enum: ['all', 'open', 'closed'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursors: { type: 'object', additionalProperties: { type: 'string' } }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_read',
    description:
      'Read an issue body, state, valid states, labels, assignees, comments, and linked PRs.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        key: { type: 'string' },
        url: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_create',
    description:
      'Create an issue in the project tracker and optionally link it to the active thread.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        scope: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string', maxLength: 65536 },
        labels: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        assignees: { type: 'array', items: { type: 'string' }, maxItems: 25 }
      },
      required: ['title'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_comment',
    description: 'Post a comment on an issue.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        key: { type: 'string' },
        url: { type: 'string' },
        body: { type: 'string', minLength: 1, maxLength: 65536 }
      },
      required: ['body'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_set_state',
    description: 'Transition an issue to one of the valid states returned by tuff_issue_read.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        key: { type: 'string' },
        url: { type: 'string' },
        state: { type: 'string' }
      },
      required: ['state'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_link',
    description: 'Link an issue to a thread so Tuff surfaces it beside the thread.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        threadId: { type: 'string' },
        key: { type: 'string' },
        url: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_unlink',
    description: 'Unlink an issue from a thread without modifying the remote issue.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        threadId: { type: 'string' },
        key: { type: 'string' },
        url: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_issue_list_thread',
    description: 'List issues linked to a thread.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  // --- L103: DevOps Preferences & Pre-Push Policy Preflight ---
  {
    name: 'tuff_devops_preferences_read',
    description:
      'Read current source control writing style and background activity DevOps preferences.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_devops_preferences_update',
    description:
      'Update environment-wide source control writing style and background activity preferences (host / full-access thread only).',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' },
        backgroundActivity: {
          type: 'object',
          properties: {
            profile: { type: 'string', enum: ['balanced', 'performance', 'battery-saver'] }
          },
          required: ['profile'],
          additionalProperties: false
        },
        defaultThreadEnvMode: { type: 'string', enum: ['local', 'worktree'] },
        enableProviderUpdateChecks: { type: 'boolean' },
        newWorktreesStartFromOrigin: { type: 'boolean' },
        sourceControlWritingStyle: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['repo_conventions', 'conventional_commits', 'custom']
            },
            followChangeRequestTemplates: { type: 'boolean' },
            customInstructions: { type: 'string' }
          },
          additionalProperties: false
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_devops_preflight_check',
    description:
      'Run local pre-push CI policy checks (branch-policy, closing-keywords, diff-check, workflow-security) before pushing or opening a PR.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        branch: { type: 'string' },
        baseRef: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        allowClosingIssues: { type: 'boolean' }
      },
      additionalProperties: false
    }
  }
]

const WRITE_DEVOPS_TOOLS = new Set([
  'tuff_pr_create',
  'tuff_pr_update',
  'tuff_pr_review',
  'tuff_pr_respond',
  'tuff_pr_link',
  'tuff_pr_link_many',
  'tuff_pr_unlink',
  'tuff_pr_unlink_many',
  'tuff_pr_watch',
  'tuff_pr_unwatch',
  'tuff_ci_rerun',
  'tuff_pr_guide_write',
  'tuff_issue_create',
  'tuff_issue_comment',
  'tuff_issue_set_state',
  'tuff_issue_link',
  'tuff_issue_unlink',
  'tuff_devops_preferences_update'
])

const EXECUTE_DEVOPS_TOOLS = new Set(['tuff_pr_merge'])

/**
 * Unified Tool Catalog entries ready for 1-line registration in `unified-tool-catalog.ts`.
 */
export const DEVOPS_CATALOG_TOOLS: readonly UnifiedGatewayToolSpec[] = DEVOPS_MCP_TOOLS.map(
  (tool) => ({
    name: tool.name,
    label: `Tuff DevOps: ${tool.name.replace(/^tuff_/, '').replaceAll('_', ' ')}`,
    description: tool.description,
    inputSchema: tool.inputSchema as unknown as JsonSchema,
    risk: EXECUTE_DEVOPS_TOOLS.has(tool.name)
      ? 'execute'
      : WRITE_DEVOPS_TOOLS.has(tool.name)
        ? 'write'
        : 'read',
    surfaces: ['home-ui', 'workspace', 'headless'] as const
  })
)

export interface DevOpsToolDispatcherDeps {
  readonly forgeService: GitForgeService
  readonly watchCoordinator: PrWatchCoordinator
  readonly guideService: PrGuideService
  readonly issueService: IssueTrackerService
  readonly preferencesStore: DevOpsPreferencesStore
  readonly getDefaultContext: () => {
    threadId: string
    cwd: string
    projectId?: string
    repository?: string
    caller: DevOpsCallerContext
  }
}

function toJsonOutcome(data: unknown): McpCallOutcome {
  const serialized = JSON.stringify(data)
  const safe = hostRedactionPipeline.redactText(serialized, { channel: 'tool-gateway' })
  return { output: safe.text, isError: false }
}

function toErrorOutcome(error: unknown): McpCallOutcome {
  const code = isDevOpsError(error) ? error.code : 'DEVOPS_TOOL_ERROR'
  const message = error instanceof Error ? error.message : String(error)
  const safe = hostRedactionPipeline.redactText(JSON.stringify({ errorCode: code, message }), {
    channel: 'tool-gateway'
  })
  return { output: safe.text, isError: true }
}

export function createDevOpsToolDispatcher(deps: DevOpsToolDispatcherDeps): {
  canHandle: (name: string) => boolean
  dispatch: (name: string, args: Record<string, unknown>) => Promise<McpCallOutcome>
} {
  const known = new Set(DEVOPS_MCP_TOOLS.map((t) => t.name))

  return {
    canHandle: (name: string) => known.has(name),
    async dispatch(name: string, args: Record<string, unknown>): Promise<McpCallOutcome> {
      const ctx = deps.getDefaultContext()
      const defaultRepo = ctx.repository
        ? { host: 'github.com', repository: ctx.repository }
        : undefined
      const threadId =
        typeof args.threadId === 'string' && args.threadId ? args.threadId : ctx.threadId

      try {
        switch (name) {
          case 'tuff_pr_create': {
            const prefs = deps.preferencesStore.read()
            const formatted = await formatPullRequestDraft({
              cwd: ctx.cwd,
              title: String(args.title ?? ''),
              body: String(args.body ?? ''),
              preferences: prefs
            })
            if (!args.skipPreflight) {
              const preflight = await runDevOpsPreflight({
                cwd: ctx.cwd,
                baseRef: typeof args.base === 'string' ? args.base : undefined,
                title: formatted.title,
                body: formatted.body
              })
              if (!preflight.ok) {
                return toErrorOutcome(
                  new Error(
                    `DEVOPS_PREFLIGHT_FAILED: ${preflight.violations.map((v) => v.message).join('; ')}`
                  )
                )
              }
            }
            const res = await deps.forgeService.createPullRequest({
              threadId,
              cwd: ctx.cwd,
              title: formatted.title,
              body: formatted.body,
              base: typeof args.base === 'string' ? args.base : undefined,
              draft: typeof args.draft === 'boolean' ? args.draft : undefined,
              private: typeof args.private === 'boolean' ? args.private : undefined
            })
            return toJsonOutcome(res)
          }
          case 'tuff_pr_list':
            return toJsonOutcome(
              await deps.forgeService.listPullRequests({
                cwd: ctx.cwd,
                repository: typeof args.repository === 'string' ? args.repository : ctx.repository,
                state: args.state as 'all' | PullRequestState | undefined,
                involvement: args.involvement as 'all' | 'reviewing' | 'authored' | undefined,
                query: typeof args.query === 'string' ? args.query : undefined,
                limit: typeof args.limit === 'number' ? args.limit : undefined,
                cursor: typeof args.cursor === 'string' ? args.cursor : undefined
              })
            )
          case 'tuff_pr_read':
            return toJsonOutcome(
              await deps.forgeService.readPullRequest({
                threadId,
                locator: args,
                include: args.include as readonly PullRequestIncludeSection[] | undefined,
                includeResolved:
                  typeof args.includeResolved === 'boolean' ? args.includeResolved : undefined,
                cursor: typeof args.cursor === 'string' ? args.cursor : undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_update':
            return toJsonOutcome(
              await deps.forgeService.updatePullRequest({
                threadId,
                locator: args,
                title: typeof args.title === 'string' ? args.title : undefined,
                body: typeof args.body === 'string' ? args.body : undefined,
                addLabels: args.addLabels as readonly string[] | undefined,
                removeLabels: args.removeLabels as readonly string[] | undefined,
                requestReviewers: args.requestReviewers as readonly string[] | undefined,
                state: args.state as 'open' | 'closed' | undefined,
                ready: typeof args.ready === 'boolean' ? args.ready : undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_review':
            return toJsonOutcome(
              await deps.forgeService.reviewPullRequest({
                locator: args,
                verdict: args.verdict as PullRequestReviewVerdict,
                body: typeof args.body === 'string' ? args.body : undefined,
                expectedHeadSha:
                  typeof args.expectedHeadSha === 'string' ? args.expectedHeadSha : undefined,
                comments: args.comments as readonly PullRequestReviewLineComment[] | undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_respond':
            return toJsonOutcome(
              await deps.forgeService.respondToPullRequest({
                locator: args,
                reviewThreadId:
                  typeof args.reviewThreadId === 'string' ? args.reviewThreadId : undefined,
                body: typeof args.body === 'string' ? args.body : undefined,
                resolved: typeof args.resolved === 'boolean' ? args.resolved : undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_merge':
            return toJsonOutcome(
              await deps.forgeService.mergePullRequest({
                threadId,
                locator: args,
                expectedHeadSha: String(args.expectedHeadSha ?? ''),
                method: args.method as PullRequestMergeMethod | undefined,
                auto: typeof args.auto === 'boolean' ? args.auto : undefined,
                stack: typeof args.stack === 'boolean' ? args.stack : undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_link':
            return toJsonOutcome(deps.forgeService.linkPullRequest(threadId, args, defaultRepo))
          case 'tuff_pr_link_many':
            return toJsonOutcome(
              deps.forgeService.linkPullRequests(threadId, (args.urls as string[]) ?? [])
            )
          case 'tuff_pr_unlink':
            return toJsonOutcome(deps.forgeService.unlinkPullRequest(threadId, args, defaultRepo))
          case 'tuff_pr_unlink_many':
            return toJsonOutcome(
              deps.forgeService.unlinkPullRequests(
                threadId,
                (args.states as PullRequestState[]) ?? []
              )
            )
          case 'tuff_pr_list_thread':
            return toJsonOutcome(
              deps.forgeService.listThreadPullRequests(threadId, {
                states: args.states as readonly PullRequestState[] | undefined,
                cursor: typeof args.cursor === 'string' ? args.cursor : undefined
              })
            )
          case 'tuff_pr_watch':
            return toJsonOutcome(
              await deps.watchCoordinator.watchPullRequest({
                threadId,
                locator: args,
                until: args.until as PullRequestWatchUntil | undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_unwatch':
            return toJsonOutcome(
              await deps.watchCoordinator.unwatchPullRequest({
                threadId,
                locator: args,
                defaultRepo
              })
            )
          case 'tuff_ci_logs':
            return toJsonOutcome(
              await deps.watchCoordinator.readCiLogs({
                locator: args,
                check: typeof args.check === 'string' ? args.check : undefined,
                tailLines: typeof args.tailLines === 'number' ? args.tailLines : undefined,
                defaultRepo
              })
            )
          case 'tuff_ci_rerun':
            return toJsonOutcome(
              await deps.watchCoordinator.rerunCi({
                locator: args,
                check: typeof args.check === 'string' ? args.check : undefined,
                defaultRepo
              })
            )
          case 'tuff_pr_guide_write':
            return toJsonOutcome(
              await deps.guideService.writePullRequestGuides({
                pullRequests: (args.pullRequests as Array<Record<string, unknown>>) ?? [],
                defaultRepo
              })
            )
          case 'tuff_pr_guide_read':
            return toJsonOutcome(
              deps.guideService.readPullRequestGuide({
                locator: args,
                defaultRepo
              })
            )
          case 'tuff_issue_list':
            return toJsonOutcome(
              await deps.issueService.listIssues({
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                state: args.state as 'all' | 'open' | 'closed' | undefined,
                query: typeof args.query === 'string' ? args.query : undefined,
                limit: typeof args.limit === 'number' ? args.limit : undefined,
                cursors: args.cursors as Record<string, string> | undefined
              })
            )
          case 'tuff_issue_read':
            return toJsonOutcome(
              await deps.issueService.readIssue({
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                key: typeof args.key === 'string' ? args.key : undefined,
                url: typeof args.url === 'string' ? args.url : undefined
              })
            )
          case 'tuff_issue_create':
            return toJsonOutcome(
              await deps.issueService.createIssue({
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                title: String(args.title ?? ''),
                body: typeof args.body === 'string' ? args.body : undefined,
                labels: args.labels as readonly string[] | undefined,
                assignees: args.assignees as readonly string[] | undefined,
                threadId
              })
            )
          case 'tuff_issue_comment':
            return toJsonOutcome(
              await deps.issueService.commentOnIssue({
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                key: typeof args.key === 'string' ? args.key : undefined,
                url: typeof args.url === 'string' ? args.url : undefined,
                body: String(args.body ?? '')
              })
            )
          case 'tuff_issue_set_state':
            return toJsonOutcome(
              await deps.issueService.setIssueState({
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                key: typeof args.key === 'string' ? args.key : undefined,
                url: typeof args.url === 'string' ? args.url : undefined,
                state: String(args.state ?? '')
              })
            )
          case 'tuff_issue_link':
            return toJsonOutcome(
              deps.issueService.linkIssue({
                threadId,
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                key: typeof args.key === 'string' ? args.key : undefined,
                url: typeof args.url === 'string' ? args.url : undefined
              })
            )
          case 'tuff_issue_unlink':
            return toJsonOutcome(
              deps.issueService.unlinkIssue({
                threadId,
                projectId: typeof args.projectId === 'string' ? args.projectId : ctx.projectId,
                repository: ctx.repository,
                key: typeof args.key === 'string' ? args.key : undefined,
                url: typeof args.url === 'string' ? args.url : undefined
              })
            )
          case 'tuff_issue_list_thread':
            return toJsonOutcome({ issues: deps.issueService.listThreadIssues(threadId) })
          case 'tuff_devops_preferences_read':
            return toJsonOutcome(deps.preferencesStore.read())
          case 'tuff_devops_preferences_update':
            return toJsonOutcome(
              await deps.preferencesStore.update(args as DevOpsPreferencesPatch, ctx.caller)
            )
          case 'tuff_devops_preflight_check':
            return toJsonOutcome(
              await runDevOpsPreflight({
                cwd: typeof args.cwd === 'string' && args.cwd ? args.cwd : ctx.cwd,
                branch: typeof args.branch === 'string' ? args.branch : undefined,
                baseRef: typeof args.baseRef === 'string' ? args.baseRef : undefined,
                title: typeof args.title === 'string' ? args.title : undefined,
                body: typeof args.body === 'string' ? args.body : undefined,
                allowClosingIssues:
                  typeof args.allowClosingIssues === 'boolean' ? args.allowClosingIssues : undefined
              })
            )
          default:
            return toErrorOutcome(new Error(`Unknown DevOps tool: ${name}`))
        }
      } catch (error) {
        return toErrorOutcome(error)
      }
    }
  }
}
