/**
 * Extended v2 Tuff Orchestrator MCP tool specifications & dispatcher (L001–L026).
 *
 * Security invariants:
 * - Every tool schema uses `additionalProperties: false` and exposes zero spoofable caller identity props.
 * - Never registers `tuff_schedule_create` or any `approve` / `extend_budget` tool.
 * - Exposed contextually via `OrchestrationToolExposureContext` flags or `includeAll: true`,
 *   keeping the default `tools/list` surface strictly limited to the 6 core tools.
 */

import type {
  OrchestrationAttachmentRef,
  OrchestrationCreateThreadsItem,
  OrchestrationCreateThreadsRequest,
  OrchestrationCreateThreadsResult,
  OrchestrationEnvironmentAccess,
  OrchestrationEnvironmentLinkRequest,
  OrchestrationEnvironmentLinkResult,
  OrchestrationEnvironmentLinksRequest,
  OrchestrationEnvironmentLinksResult,
  OrchestrationEnvironmentPreferencesUpdateRequest,
  OrchestrationEnvironmentReadRequest,
  OrchestrationEnvironmentRecord,
  OrchestrationEnvironmentUnlinkRequest,
  OrchestrationEnvironmentUnlinkResult,
  OrchestrationInteractionMode,
  OrchestrationInterruptSessionRequest,
  OrchestrationInterruptSessionResult,
  OrchestrationOrganizeAction,
  OrchestrationOrganizeSessionRequest,
  OrchestrationOrganizeSessionResult,
  OrchestrationPendingRequestAction,
  OrchestrationPendingRequestInput,
  OrchestrationPendingRequestResult,
  OrchestrationProjectCloneRequest,
  OrchestrationProjectConfigRecord,
  OrchestrationProjectCreateRequest,
  OrchestrationProjectDeleteRequest,
  OrchestrationProjectDeleteResult,
  OrchestrationProjectReadRequest,
  OrchestrationProjectUpdateRequest,
  OrchestrationQueueAction,
  OrchestrationQueueRequest,
  OrchestrationQueueResult,
  OrchestrationScheduleDeleteRequest,
  OrchestrationScheduleDeleteResult,
  OrchestrationScheduleListRequest,
  OrchestrationScheduleListResult,
  OrchestrationScheduleRunNowRequest,
  OrchestrationScheduleRunNowResult,
  OrchestrationScheduleSpec,
  OrchestrationScheduleUpsertRequest,
  OrchestrationScheduleUpsertResult,
  OrchestrationSendAttachmentsRequest,
  OrchestrationSendAttachmentsResult,
  OrchestrationSendMode,
  OrchestrationSendToUserRequest,
  OrchestrationSendToUserResult,
  OrchestrationStopWorkflowRequest,
  OrchestrationStopWorkflowResult,
  OrchestrationUpdateSessionAction,
  OrchestrationUpdateSessionRequest,
  OrchestrationUpdateSessionResult,
  OrchestrationWorktreeListRequest,
  OrchestrationWorktreeListResult,
  OrchestrationWorktreeMergeRequest,
  OrchestrationWorktreeMergeResult,
  OrchestrationWorktreeMergeStrategy,
  OrchestrationWorktreeStatusRequest,
  OrchestrationWorktreeStatusResult,
  SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import type { McpCallOutcome, McpToolDescriptor } from './mcp-host-protocol'
import type { SessionTokenScope } from './session-token-registry'
import {
  comparePermissionLevel,
  ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS,
  ORCHESTRATION_INTERACTION_MODES,
  ORCHESTRATION_ORGANIZE_ACTIONS,
  ORCHESTRATION_PENDING_REQUEST_ACTIONS,
  ORCHESTRATION_QUEUE_ACTIONS,
  ORCHESTRATION_SEND_MODES,
  ORCHESTRATION_UPDATE_SESSION_ACTIONS,
  ORCHESTRATION_WORKTREE_MERGE_STRATEGIES,
  SESSION_PERMISSION_LEVELS,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'

export interface OrchestrationMcpV2Dispatcher {
  queueSession?: (
    caller: SessionTokenScope,
    input: OrchestrationQueueRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationQueueResult>

  createThreads?: (
    caller: SessionTokenScope,
    input: OrchestrationCreateThreadsRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationCreateThreadsResult>

  interruptSession?: (
    caller: SessionTokenScope,
    input: OrchestrationInterruptSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationInterruptSessionResult>

  stopWorkflow?: (
    caller: SessionTokenScope,
    input: OrchestrationStopWorkflowRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationStopWorkflowResult>

  organizeSession?: (
    caller: SessionTokenScope,
    input: OrchestrationOrganizeSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationOrganizeSessionResult>

  updateSession?: (
    caller: SessionTokenScope,
    input: OrchestrationUpdateSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationUpdateSessionResult>

  sendAttachments?: (
    caller: SessionTokenScope,
    input: OrchestrationSendAttachmentsRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSendAttachmentsResult>

  worktreeStatus?: (
    caller: SessionTokenScope,
    input: OrchestrationWorktreeStatusRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWorktreeStatusResult>

  worktreeList?: (
    caller: SessionTokenScope,
    input: OrchestrationWorktreeListRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWorktreeListResult>

  worktreeMerge?: (
    caller: SessionTokenScope,
    input: OrchestrationWorktreeMergeRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWorktreeMergeResult>

  upsertSchedule?: (
    caller: SessionTokenScope,
    input: OrchestrationScheduleUpsertRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationScheduleUpsertResult>

  listSchedules?: (
    caller: SessionTokenScope,
    input: OrchestrationScheduleListRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationScheduleListResult>

  deleteSchedule?: (
    caller: SessionTokenScope,
    input: OrchestrationScheduleDeleteRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationScheduleDeleteResult>

  runScheduleNow?: (
    caller: SessionTokenScope,
    input: OrchestrationScheduleRunNowRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationScheduleRunNowResult>

  sendToUser?: (
    caller: SessionTokenScope,
    input: OrchestrationSendToUserRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSendToUserResult>

  pendingRequest?: (
    caller: SessionTokenScope,
    input: OrchestrationPendingRequestInput,
    signal: AbortSignal
  ) => Promise<OrchestrationPendingRequestResult>

  readProject?: (
    caller: SessionTokenScope,
    input: OrchestrationProjectReadRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationProjectConfigRecord>

  createProject?: (
    caller: SessionTokenScope,
    input: OrchestrationProjectCreateRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationProjectConfigRecord>

  cloneProject?: (
    caller: SessionTokenScope,
    input: OrchestrationProjectCloneRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationProjectConfigRecord>

  updateProject?: (
    caller: SessionTokenScope,
    input: OrchestrationProjectUpdateRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationProjectConfigRecord>

  deleteProject?: (
    caller: SessionTokenScope,
    input: OrchestrationProjectDeleteRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationProjectDeleteResult>

  readEnvironment?: (
    caller: SessionTokenScope,
    input: OrchestrationEnvironmentReadRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationEnvironmentRecord>

  listEnvironments?: (
    caller: SessionTokenScope,
    input: OrchestrationEnvironmentLinksRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationEnvironmentLinksResult>

  linkEnvironment?: (
    caller: SessionTokenScope,
    input: OrchestrationEnvironmentLinkRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationEnvironmentLinkResult>

  unlinkEnvironment?: (
    caller: SessionTokenScope,
    input: OrchestrationEnvironmentUnlinkRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationEnvironmentUnlinkResult>

  updateEnvironmentPreferences?: (
    caller: SessionTokenScope,
    input: OrchestrationEnvironmentPreferencesUpdateRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationEnvironmentRecord>
}

const ATTACHMENT_REF_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Registered attachment or artifact id' },
    source: {
      type: 'string',
      enum: ['conversation_attachment', 'orchestration_artifact'],
      description: 'Authoritative attachment source table'
    },
    name: { type: 'string', description: 'Optional display filename' },
    mimeType: { type: 'string', description: 'Optional MIME type hint' },
    pastedText: { type: 'boolean', description: 'Whether attachment originated from pasted text' }
  },
  required: ['id', 'source'],
  additionalProperties: false
}

export const ORCHESTRATION_V2_MCP_TOOL_SPECS: readonly McpToolDescriptor[] = [
  {
    name: 'tuff_session_queue',
    description:
      'Inspect, edit, cancel, reorder (beforeRunId), or atomically promote queued inputs of a managed session to live steering.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'Target session id (defaults to caller session)'
        },
        action: {
          type: 'string',
          enum: [...ORCHESTRATION_QUEUE_ACTIONS],
          description: 'Queue operation to perform'
        },
        queuedRunId: {
          type: 'string',
          description: 'Queued item id for read/edit/cancel/reorder/promote_to_steer'
        },
        beforeRunId: {
          type: ['string', 'null'],
          description: 'Anchor queued id to insert before (or null to move to end)'
        },
        targetRunId: {
          type: 'string',
          description: 'Optional active run id guard for promote_to_steer'
        },
        text: { type: 'string', description: 'Replacement text for edit action' },
        cursor: { type: 'string', description: 'Pagination cursor for list action' },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_sessions_create',
    description:
      'Atomically validate and create 1–20 independent managed sessions with batch idempotency and optional scratch sandboxes.',
    inputSchema: {
      type: 'object',
      properties: {
        threads: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              executorProfileId: { type: 'string' },
              model: { type: 'string' },
              cwd: { type: 'string' },
              projectId: { type: ['string', 'null'] },
              role: { type: 'string', enum: ['worker', 'peer'] },
              scratch: { type: 'boolean' },
              interactionMode: { type: 'string', enum: [...ORCHESTRATION_INTERACTION_MODES] },
              providerOptions: { type: 'object' },
              providerInstanceId: { type: 'string' },
              initialPrompt: { type: 'string' },
              permissionMode: { type: 'string', enum: [...SESSION_PERMISSION_LEVELS] },
              environmentId: { type: 'string' }
            },
            required: ['title', 'executorProfileId'],
            additionalProperties: false
          }
        },
        clientRequestId: { type: 'string', description: 'Batch idempotency key' }
      },
      required: ['threads'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_interrupt',
    description:
      'Idempotently interrupt an active run on a session without destroying the session or evicting its warm CLI pool.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        runId: { type: 'string', description: 'Optional active run id to match precisely' },
        stop: { type: 'boolean' },
        reason: { type: 'string' },
        clientRequestId: { type: 'string' }
      },
      required: ['sessionId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_workflow_stop',
    description:
      'Stop a specific external CLI internal subagent/workflow without interrupting the parent session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        subagentId: { type: 'string' }
      },
      required: ['sessionId', 'subagentId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_organize',
    description:
      'Organize a session lifecycle state (pin/unpin/snooze/unsnooze/settle/unsettle/archive/unarchive/mark_unread).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        action: { type: 'string', enum: [...ORCHESTRATION_ORGANIZE_ACTIONS] },
        snoozedUntil: { type: ['integer', 'null'], minimum: 0 }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_update',
    description: 'Rename a managed session or regenerate its title from conversation context.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        action: { type: 'string', enum: [...ORCHESTRATION_UPDATE_SESSION_ACTIONS] },
        title: { type: 'string' }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_send_attachments',
    description:
      'Forward 1–8 registered image/file attachments or orchestration artifacts to a target session (no arbitrary disk paths).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        message: { type: 'string' },
        attachments: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: ATTACHMENT_REF_SCHEMA
        },
        mode: { type: 'string', enum: [...ORCHESTRATION_SEND_MODES] },
        clientRequestId: { type: 'string' }
      },
      required: ['sessionId', 'attachments'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_worktree_status',
    description:
      'Inspect whether a session is attached to an isolated Git worktree, its branch, dirty/ahead/behind state, and origin default.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_worktree_list',
    description:
      'List repository Git worktrees and local/remote branches with pagination and filtering (excludes detached worktrees).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        projectId: { type: 'string' },
        query: { type: 'string' },
        refKind: { type: 'string', enum: ['all', 'local', 'remote'] },
        includeMatchingRemoteRefs: { type: 'boolean' },
        cursor: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_worktree_merge',
    description:
      'Preflight (dryRun) or merge a child session worktree back into a target branch with structured conflict diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceSessionId: { type: 'string' },
        targetBranch: { type: 'string' },
        strategy: { type: 'string', enum: [...ORCHESTRATION_WORKTREE_MERGE_STRATEGIES] },
        dryRun: { type: 'boolean' },
        cleanupWorktree: { type: 'boolean' },
        spawnConflictTask: { type: 'boolean' }
      },
      required: ['sourceSessionId', 'strategy'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_schedule_upsert',
    description:
      'Create or update a persistent local SQLite orchestration schedule (interval >= 60s, fixed_time, once, or webhook).',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string' },
        projectId: { type: ['string', 'null'] },
        title: { type: 'string' },
        prompt: { type: 'string' },
        schedule: { type: 'object' },
        bindToCurrentThread: { type: 'boolean' },
        freshSession: { type: 'boolean' },
        enabled: { type: 'boolean' },
        executorProfileId: { type: 'string' },
        model: { type: ['string', 'null'] },
        permissionMode: { type: 'string', enum: [...SESSION_PERMISSION_LEVELS] },
        environmentId: { type: 'string' },
        clientRequestId: { type: 'string' }
      },
      required: ['title', 'prompt', 'schedule'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_schedule_list',
    description: 'List persistent orchestration schedules visible to the caller.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: ['string', 'null'] },
        enabledOnly: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_schedule_delete',
    description:
      'Delete a persistent orchestration schedule and immediately cancel its pending trigger.',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string' }
      },
      required: ['scheduleId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_schedule_run_now',
    description:
      'Trigger a persistent orchestration schedule immediately while honoring its permission ceiling.',
    inputSchema: {
      type: 'object',
      properties: {
        scheduleId: { type: 'string' }
      },
      required: ['scheduleId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_send_to_user',
    description:
      'Deliver a verbatim redacted Markdown message (1–4000 chars) mid-turn directly to the user without ending the turn.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 1, maxLength: 4000 }
      },
      required: ['message'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_pending_request',
    description:
      'List, read, or respond to pending human_question requests (strictly excludes permission_approval and budget_escalation).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...ORCHESTRATION_PENDING_REQUEST_ACTIONS] },
        sessionId: { type: 'string' },
        requestId: { type: 'string' },
        answers: {
          type: 'object',
          properties: {
            selectedOptions: { type: 'array', items: { type: 'string' }, maxItems: 20 },
            text: { type: 'string' }
          },
          additionalProperties: false
        }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_read',
    description:
      'Read full project configuration including lifecycle scripts, trackedFolders, and default model/env mode.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_create',
    description:
      'Register an existing workspace directory or initialize a new Git repository project.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        workspaceRoot: { type: 'string' },
        initGit: { type: 'boolean' },
        trackedFolders: { type: 'array', items: { type: 'string' }, maxItems: 128 },
        scripts: { type: 'array', items: { type: 'object' } },
        defaultThreadEnvMode: { type: 'string', enum: ['local', 'worktree'] },
        defaultModelSelection: { type: ['object', 'null'] },
        autoPull: { type: 'boolean' },
        projectIcon: { type: ['object', 'null'] }
      },
      required: ['title'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_clone',
    description:
      'Clone an SSH/HTTPS Git repository into a new/empty destination path and register it as a project.',
    inputSchema: {
      type: 'object',
      properties: {
        repoUrl: { type: 'string' },
        destinationPath: { type: 'string' },
        title: { type: 'string' },
        branch: { type: 'string' }
      },
      required: ['repoUrl', 'destinationPath'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_update',
    description:
      'Update project scripts, trackedFolders, defaultThreadEnvMode, defaultModelSelection, or autoPull settings.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string' },
        scripts: { type: 'array', items: { type: 'object' } },
        trackedFolders: { type: 'array', items: { type: 'string' }, maxItems: 128 },
        defaultThreadEnvMode: { type: 'string', enum: ['local', 'worktree'] },
        defaultModelSelection: { type: ['object', 'null'] },
        autoPull: { type: 'boolean' },
        projectIcon: { type: ['object', 'null'] }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_delete',
    description:
      'Unregister a project record from Tuff (never deletes user files on disk; non-empty requires force: true).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        force: { type: 'boolean' }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_environment_read',
    description:
      'Read local or linked remote execution environment status, access ceiling, and preferences.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_environment_links',
    description: 'List linked remote execution environments and their online/offline status.',
    inputSchema: {
      type: 'object',
      properties: {
        includeUnlinked: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_environment_link',
    description:
      'Initiate a card-based host pairing flow for a remote execution environment (never requests pairing codes in chat).',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string' },
        hint: { type: 'string' },
        url: { type: 'string' },
        requestedAccess: { type: 'string', enum: [...ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS] }
      },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_environment_unlink',
    description:
      'Unlink a remote execution environment, terminate its active remote sessions, and revoke credentials.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' }
      },
      required: ['environmentId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_environment_preferences_update',
    description:
      'Update execution environment preferences (defaultStartFromOrigin, defaultThreadEnvMode, maxConcurrentRemoteTasks).',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string' },
        preferences: {
          type: 'object',
          properties: {
            defaultStartFromOrigin: { type: 'boolean' },
            defaultThreadEnvMode: { type: 'string', enum: ['local', 'worktree'] },
            maxConcurrentRemoteTasks: { type: 'integer', minimum: 1, maximum: 32 }
          },
          additionalProperties: false
        }
      },
      required: ['preferences'],
      additionalProperties: false
    }
  }
]

export const ORCHESTRATION_V2_MCP_TOOL_NAMES: readonly string[] =
  ORCHESTRATION_V2_MCP_TOOL_SPECS.map((spec) => spec.name)

const V2_TOOL_NAME_SET = new Set<string>(ORCHESTRATION_V2_MCP_TOOL_NAMES)

const V2_ROLE_RESTRICTED_TOOLS = new Set<string>([
  'tuff_sessions_create',
  'tuff_session_interrupt',
  'tuff_workflow_stop',
  'tuff_worktree_merge',
  'tuff_schedule_upsert',
  'tuff_schedule_delete',
  'tuff_schedule_run_now',
  'tuff_project_create',
  'tuff_project_clone',
  'tuff_project_update',
  'tuff_project_delete',
  'tuff_environment_link',
  'tuff_environment_unlink',
  'tuff_environment_preferences_update'
])

export function isOrchestrationV2McpTool(name: string): boolean {
  return V2_TOOL_NAME_SET.has(name)
}

export function isOrchestrationV2ToolRoleRestricted(name: string): boolean {
  return V2_ROLE_RESTRICTED_TOOLS.has(name)
}

export interface V2ToolExposureFlags {
  includeQueueTools?: boolean
  includeInterruptTools?: boolean
  includeOrganizeTools?: boolean
  includeAttachmentTools?: boolean
  includeBatchTools?: boolean
  includeWorktreeTools?: boolean
  includeScheduleTools?: boolean
  includeUserInteractionTools?: boolean
  includeProjectTools?: boolean
  includeEnvironmentTools?: boolean
  includeAll?: boolean
}

export function selectOrchestrationV2McpToolSpecs(
  context?: V2ToolExposureFlags | null
): McpToolDescriptor[] {
  if (!context) return []
  if (context.includeAll) return [...ORCHESTRATION_V2_MCP_TOOL_SPECS]
  const allowed = new Set<string>()
  if (context.includeQueueTools) allowed.add('tuff_session_queue')
  if (context.includeBatchTools) allowed.add('tuff_sessions_create')
  if (context.includeInterruptTools) {
    allowed.add('tuff_session_interrupt')
    allowed.add('tuff_workflow_stop')
  }
  if (context.includeOrganizeTools) {
    allowed.add('tuff_session_organize')
    allowed.add('tuff_session_update')
  }
  if (context.includeAttachmentTools) allowed.add('tuff_session_send_attachments')
  if (context.includeWorktreeTools) {
    allowed.add('tuff_worktree_status')
    allowed.add('tuff_worktree_list')
    allowed.add('tuff_worktree_merge')
  }
  if (context.includeScheduleTools) {
    allowed.add('tuff_schedule_upsert')
    allowed.add('tuff_schedule_list')
    allowed.add('tuff_schedule_delete')
    allowed.add('tuff_schedule_run_now')
  }
  if (context.includeUserInteractionTools) {
    allowed.add('tuff_send_to_user')
    allowed.add('tuff_pending_request')
  }
  if (context.includeProjectTools) {
    allowed.add('tuff_project_read')
    allowed.add('tuff_project_create')
    allowed.add('tuff_project_clone')
    allowed.add('tuff_project_update')
    allowed.add('tuff_project_delete')
  }
  if (context.includeEnvironmentTools) {
    allowed.add('tuff_environment_read')
    allowed.add('tuff_environment_links')
    allowed.add('tuff_environment_link')
    allowed.add('tuff_environment_unlink')
    allowed.add('tuff_environment_preferences_update')
  }
  if (allowed.size === 0) return []
  return ORCHESTRATION_V2_MCP_TOOL_SPECS.filter((spec) => allowed.has(spec.name))
}

function invalid(message: string): McpCallOutcome {
  return {
    output: `${SessionOrchestrationErrorCode.InvalidInput}: ${message}`,
    isError: true
  }
}

function checkKeys(
  toolName: string,
  args: Record<string, unknown>,
  allowed: ReadonlySet<string>
): string | null {
  const extra = Object.keys(args).filter((k) => !allowed.has(k))
  return extra.length > 0 ? `Unexpected argument(s) for ${toolName}: ${extra.join(', ')}` : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseAttachments(
  raw: unknown
): { value: OrchestrationAttachmentRef[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) {
    return { error: '"attachments" must be an array of 1 to 8 attachment references' }
  }
  const allowed = new Set(['id', 'source', 'name', 'mimeType', 'pastedText'])
  const refs: OrchestrationAttachmentRef[] = []
  for (const item of raw) {
    if (!isRecord(item)) return { error: 'Each attachment must be an object' }
    const extra = Object.keys(item).filter((k) => !allowed.has(k))
    if (extra.length > 0) return { error: `Unexpected attachment property: ${extra.join(', ')}` }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) return { error: 'Each attachment requires a non-empty string "id"' }
    if (item.source !== 'conversation_attachment' && item.source !== 'orchestration_artifact') {
      return {
        error: 'Attachment "source" must be "conversation_attachment" or "orchestration_artifact"'
      }
    }
    refs.push({
      id,
      source: item.source,
      ...(typeof item.name === 'string' ? { name: item.name } : {}),
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(typeof item.pastedText === 'boolean' ? { pastedText: item.pastedText } : {})
    })
  }
  return { value: refs }
}

export async function executeOrchestrationV2McpTool(
  name: string,
  args: Record<string, unknown>,
  caller: SessionTokenScope,
  dispatcher: OrchestrationMcpV2Dispatcher,
  signal: AbortSignal,
  serialize: (value: unknown, isError?: boolean) => McpCallOutcome
): Promise<McpCallOutcome | null> {
  if (!isOrchestrationV2McpTool(name)) return null

  switch (name) {
    case 'tuff_session_queue': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'sessionId',
          'action',
          'queuedRunId',
          'beforeRunId',
          'targetRunId',
          'text',
          'cursor',
          'limit'
        ])
      )
      if (err) return invalid(err)
      if (
        typeof args.action !== 'string' ||
        !ORCHESTRATION_QUEUE_ACTIONS.includes(args.action as OrchestrationQueueAction)
      ) {
        return invalid(`"action" must be one of: ${ORCHESTRATION_QUEUE_ACTIONS.join(', ')}`)
      }
      if (!dispatcher.queueSession) return invalid('tuff_session_queue is unavailable')
      const res = await dispatcher.queueSession(
        caller,
        {
          ...(typeof args.sessionId === 'string' && args.sessionId.trim()
            ? { sessionId: args.sessionId.trim() }
            : {}),
          action: args.action as OrchestrationQueueAction,
          ...(typeof args.queuedRunId === 'string' ? { queuedRunId: args.queuedRunId.trim() } : {}),
          ...(args.beforeRunId === null || typeof args.beforeRunId === 'string'
            ? { beforeRunId: args.beforeRunId }
            : {}),
          ...(typeof args.targetRunId === 'string' ? { targetRunId: args.targetRunId.trim() } : {}),
          ...(typeof args.text === 'string' ? { text: args.text } : {}),
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
          ...(typeof args.limit === 'number' && Number.isInteger(args.limit)
            ? { limit: args.limit }
            : {})
        },
        signal
      )
      return serialize(res)
    }

    case 'tuff_sessions_create': {
      const err = checkKeys(name, args, new Set(['threads', 'clientRequestId']))
      if (err) return invalid(err)
      if (!Array.isArray(args.threads) || args.threads.length < 1 || args.threads.length > 20) {
        return invalid('"threads" must be an array of 1 to 20 entries')
      }
      const itemAllowed = new Set([
        'title',
        'executorProfileId',
        'model',
        'cwd',
        'projectId',
        'role',
        'scratch',
        'interactionMode',
        'providerOptions',
        'providerInstanceId',
        'initialPrompt',
        'permissionMode',
        'environmentId'
      ])
      const parsedItems: OrchestrationCreateThreadsItem[] = []
      for (const rawItem of args.threads) {
        if (!isRecord(rawItem)) return invalid('Each thread item must be an object')
        const itemExtra = Object.keys(rawItem).filter((k) => !itemAllowed.has(k))
        if (itemExtra.length > 0)
          return invalid(`Unexpected thread property: ${itemExtra.join(', ')}`)
        const title = typeof rawItem.title === 'string' ? rawItem.title.trim() : ''
        const executorProfileId =
          typeof rawItem.executorProfileId === 'string' ? rawItem.executorProfileId.trim() : ''
        if (!title || !executorProfileId) {
          return invalid('Each thread item requires non-empty "title" and "executorProfileId"')
        }
        if (rawItem.permissionMode !== undefined) {
          if (
            typeof rawItem.permissionMode !== 'string' ||
            !SESSION_PERMISSION_LEVELS.includes(rawItem.permissionMode as SessionPermissionLevel)
          ) {
            return invalid(`Invalid permissionMode "${String(rawItem.permissionMode)}"`)
          }
          if (
            comparePermissionLevel(
              rawItem.permissionMode as SessionPermissionLevel,
              caller.permissionCeiling
            ) > 0
          ) {
            return {
              output: `${SessionOrchestrationErrorCode.PermissionEscalationForbidden}: Requested permissionMode "${rawItem.permissionMode}" exceeds caller ceiling "${caller.permissionCeiling}".`,
              isError: true
            }
          }
        }
        parsedItems.push({
          title,
          executorProfileId,
          ...(typeof rawItem.model === 'string' ? { model: rawItem.model } : {}),
          ...(typeof rawItem.cwd === 'string' ? { cwd: rawItem.cwd } : {}),
          ...(rawItem.projectId === null || typeof rawItem.projectId === 'string'
            ? { projectId: rawItem.projectId }
            : {}),
          ...(rawItem.role === 'worker' || rawItem.role === 'peer' ? { role: rawItem.role } : {}),
          ...(typeof rawItem.scratch === 'boolean' ? { scratch: rawItem.scratch } : {}),
          ...(rawItem.interactionMode === 'default' || rawItem.interactionMode === 'plan'
            ? { interactionMode: rawItem.interactionMode as OrchestrationInteractionMode }
            : {}),
          ...(isRecord(rawItem.providerOptions)
            ? { providerOptions: rawItem.providerOptions }
            : {}),
          ...(typeof rawItem.providerInstanceId === 'string'
            ? { providerInstanceId: rawItem.providerInstanceId }
            : {}),
          ...(typeof rawItem.initialPrompt === 'string'
            ? { initialPrompt: rawItem.initialPrompt }
            : {}),
          ...(typeof rawItem.permissionMode === 'string'
            ? { permissionMode: rawItem.permissionMode as SessionPermissionLevel }
            : {}),
          ...(typeof rawItem.environmentId === 'string'
            ? { environmentId: rawItem.environmentId }
            : {})
        })
      }
      if (!dispatcher.createThreads) return invalid('tuff_sessions_create is unavailable')
      const res = await dispatcher.createThreads(
        caller,
        {
          threads: parsedItems,
          ...(typeof args.clientRequestId === 'string' && args.clientRequestId.trim()
            ? { clientRequestId: args.clientRequestId.trim() }
            : {})
        },
        signal
      )
      return serialize(res)
    }

    case 'tuff_session_interrupt': {
      const err = checkKeys(
        name,
        args,
        new Set(['sessionId', 'runId', 'stop', 'reason', 'clientRequestId'])
      )
      if (err) return invalid(err)
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      if (!sessionId) return invalid('"sessionId" must be a non-empty string')
      if (!dispatcher.interruptSession) return invalid('tuff_session_interrupt is unavailable')
      return serialize(
        await dispatcher.interruptSession(
          caller,
          {
            sessionId,
            ...(typeof args.runId === 'string' ? { runId: args.runId.trim() } : {}),
            ...(typeof args.stop === 'boolean' ? { stop: args.stop } : {}),
            ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
            ...(typeof args.clientRequestId === 'string'
              ? { clientRequestId: args.clientRequestId }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_workflow_stop': {
      const err = checkKeys(name, args, new Set(['sessionId', 'subagentId']))
      if (err) return invalid(err)
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      const subagentId = typeof args.subagentId === 'string' ? args.subagentId.trim() : ''
      if (!sessionId || !subagentId) {
        return invalid('"sessionId" and "subagentId" must be non-empty strings')
      }
      if (!dispatcher.stopWorkflow) return invalid('tuff_workflow_stop is unavailable')
      return serialize(await dispatcher.stopWorkflow(caller, { sessionId, subagentId }, signal))
    }

    case 'tuff_session_organize': {
      const err = checkKeys(name, args, new Set(['sessionId', 'action', 'snoozedUntil']))
      if (err) return invalid(err)
      if (
        typeof args.action !== 'string' ||
        !ORCHESTRATION_ORGANIZE_ACTIONS.includes(args.action as OrchestrationOrganizeAction)
      ) {
        return invalid(`"action" must be one of: ${ORCHESTRATION_ORGANIZE_ACTIONS.join(', ')}`)
      }
      if (!dispatcher.organizeSession) return invalid('tuff_session_organize is unavailable')
      return serialize(
        await dispatcher.organizeSession(
          caller,
          {
            ...(typeof args.sessionId === 'string' && args.sessionId.trim()
              ? { sessionId: args.sessionId.trim() }
              : {}),
            action: args.action as OrchestrationOrganizeAction,
            ...(args.snoozedUntil === null || typeof args.snoozedUntil === 'number'
              ? { snoozedUntil: args.snoozedUntil }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_session_update': {
      const err = checkKeys(name, args, new Set(['sessionId', 'action', 'title']))
      if (err) return invalid(err)
      if (
        typeof args.action !== 'string' ||
        !ORCHESTRATION_UPDATE_SESSION_ACTIONS.includes(
          args.action as OrchestrationUpdateSessionAction
        )
      ) {
        return invalid(
          `"action" must be one of: ${ORCHESTRATION_UPDATE_SESSION_ACTIONS.join(', ')}`
        )
      }
      if (!dispatcher.updateSession) return invalid('tuff_session_update is unavailable')
      return serialize(
        await dispatcher.updateSession(
          caller,
          {
            ...(typeof args.sessionId === 'string' && args.sessionId.trim()
              ? { sessionId: args.sessionId.trim() }
              : {}),
            action: args.action as OrchestrationUpdateSessionAction,
            ...(typeof args.title === 'string' ? { title: args.title } : {})
          },
          signal
        )
      )
    }

    case 'tuff_session_send_attachments': {
      const err = checkKeys(
        name,
        args,
        new Set(['sessionId', 'message', 'attachments', 'mode', 'clientRequestId'])
      )
      if (err) return invalid(err)
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      if (!sessionId) return invalid('"sessionId" must be a non-empty string')
      const parsed = parseAttachments(args.attachments)
      if ('error' in parsed) return invalid(parsed.error)
      if (
        args.mode !== undefined &&
        (typeof args.mode !== 'string' ||
          !ORCHESTRATION_SEND_MODES.includes(args.mode as OrchestrationSendMode))
      ) {
        return invalid(`"mode" must be one of: ${ORCHESTRATION_SEND_MODES.join(', ')}`)
      }
      if (!dispatcher.sendAttachments)
        return invalid('tuff_session_send_attachments is unavailable')
      return serialize(
        await dispatcher.sendAttachments(
          caller,
          {
            sessionId,
            attachments: parsed.value,
            ...(typeof args.message === 'string' ? { message: args.message } : {}),
            ...(typeof args.mode === 'string' ? { mode: args.mode as OrchestrationSendMode } : {}),
            ...(typeof args.clientRequestId === 'string'
              ? { clientRequestId: args.clientRequestId }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_worktree_status': {
      const err = checkKeys(name, args, new Set(['sessionId']))
      if (err) return invalid(err)
      if (!dispatcher.worktreeStatus) return invalid('tuff_worktree_status is unavailable')
      return serialize(
        await dispatcher.worktreeStatus(
          caller,
          {
            ...(typeof args.sessionId === 'string' && args.sessionId.trim()
              ? { sessionId: args.sessionId.trim() }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_worktree_list': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'sessionId',
          'projectId',
          'query',
          'refKind',
          'includeMatchingRemoteRefs',
          'cursor',
          'limit'
        ])
      )
      if (err) return invalid(err)
      if (!dispatcher.worktreeList) return invalid('tuff_worktree_list is unavailable')
      return serialize(
        await dispatcher.worktreeList(
          caller,
          {
            ...(typeof args.sessionId === 'string' ? { sessionId: args.sessionId.trim() } : {}),
            ...(typeof args.projectId === 'string' ? { projectId: args.projectId.trim() } : {}),
            ...(typeof args.query === 'string' ? { query: args.query } : {}),
            ...(args.refKind === 'all' || args.refKind === 'local' || args.refKind === 'remote'
              ? { refKind: args.refKind }
              : {}),
            ...(typeof args.includeMatchingRemoteRefs === 'boolean'
              ? { includeMatchingRemoteRefs: args.includeMatchingRemoteRefs }
              : {}),
            ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
            ...(typeof args.limit === 'number' && Number.isInteger(args.limit)
              ? { limit: args.limit }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_worktree_merge': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'sourceSessionId',
          'targetBranch',
          'strategy',
          'dryRun',
          'cleanupWorktree',
          'spawnConflictTask'
        ])
      )
      if (err) return invalid(err)
      const sourceSessionId =
        typeof args.sourceSessionId === 'string' ? args.sourceSessionId.trim() : ''
      if (!sourceSessionId) return invalid('"sourceSessionId" must be a non-empty string')
      if (
        typeof args.strategy !== 'string' ||
        !ORCHESTRATION_WORKTREE_MERGE_STRATEGIES.includes(
          args.strategy as OrchestrationWorktreeMergeStrategy
        )
      ) {
        return invalid(
          `"strategy" must be one of: ${ORCHESTRATION_WORKTREE_MERGE_STRATEGIES.join(', ')}`
        )
      }
      if (!dispatcher.worktreeMerge) return invalid('tuff_worktree_merge is unavailable')
      return serialize(
        await dispatcher.worktreeMerge(
          caller,
          {
            sourceSessionId,
            strategy: args.strategy as OrchestrationWorktreeMergeStrategy,
            ...(typeof args.targetBranch === 'string'
              ? { targetBranch: args.targetBranch.trim() }
              : {}),
            ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
            ...(typeof args.cleanupWorktree === 'boolean'
              ? { cleanupWorktree: args.cleanupWorktree }
              : {}),
            ...(typeof args.spawnConflictTask === 'boolean'
              ? { spawnConflictTask: args.spawnConflictTask }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_schedule_upsert': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'scheduleId',
          'projectId',
          'title',
          'prompt',
          'schedule',
          'bindToCurrentThread',
          'freshSession',
          'enabled',
          'executorProfileId',
          'model',
          'permissionMode',
          'environmentId',
          'clientRequestId'
        ])
      )
      if (err) return invalid(err)
      const title = typeof args.title === 'string' ? args.title.trim() : ''
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
      if (!title || !prompt || !isRecord(args.schedule)) {
        return invalid('"title", "prompt", and "schedule" object are required')
      }
      if (args.permissionMode !== undefined) {
        if (
          typeof args.permissionMode !== 'string' ||
          !SESSION_PERMISSION_LEVELS.includes(args.permissionMode as SessionPermissionLevel)
        ) {
          return invalid(`Invalid permissionMode "${String(args.permissionMode)}"`)
        }
        if (
          comparePermissionLevel(
            args.permissionMode as SessionPermissionLevel,
            caller.permissionCeiling
          ) > 0
        ) {
          return {
            output: `${SessionOrchestrationErrorCode.PermissionEscalationForbidden}: Requested permissionMode "${args.permissionMode}" exceeds caller ceiling "${caller.permissionCeiling}".`,
            isError: true
          }
        }
      }
      if (!dispatcher.upsertSchedule) return invalid('tuff_schedule_upsert is unavailable')
      return serialize(
        await dispatcher.upsertSchedule(
          caller,
          {
            ...(typeof args.scheduleId === 'string' ? { scheduleId: args.scheduleId.trim() } : {}),
            ...(args.projectId === null || typeof args.projectId === 'string'
              ? { projectId: args.projectId }
              : {}),
            title,
            prompt,
            schedule: args.schedule as unknown as OrchestrationScheduleSpec,
            ...(typeof args.bindToCurrentThread === 'boolean'
              ? { bindToCurrentThread: args.bindToCurrentThread }
              : {}),
            ...(typeof args.freshSession === 'boolean' ? { freshSession: args.freshSession } : {}),
            ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
            ...(typeof args.executorProfileId === 'string'
              ? { executorProfileId: args.executorProfileId.trim() }
              : {}),
            ...(args.model === null || typeof args.model === 'string' ? { model: args.model } : {}),
            ...(typeof args.permissionMode === 'string'
              ? { permissionMode: args.permissionMode as SessionPermissionLevel }
              : {}),
            ...(typeof args.environmentId === 'string'
              ? { environmentId: args.environmentId }
              : {}),
            ...(typeof args.clientRequestId === 'string'
              ? { clientRequestId: args.clientRequestId.trim() }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_schedule_list': {
      const err = checkKeys(name, args, new Set(['projectId', 'enabledOnly']))
      if (err) return invalid(err)
      if (!dispatcher.listSchedules) return invalid('tuff_schedule_list is unavailable')
      return serialize(
        await dispatcher.listSchedules(
          caller,
          {
            ...(args.projectId === null || typeof args.projectId === 'string'
              ? { projectId: args.projectId }
              : {}),
            ...(typeof args.enabledOnly === 'boolean' ? { enabledOnly: args.enabledOnly } : {})
          },
          signal
        )
      )
    }

    case 'tuff_schedule_delete': {
      const err = checkKeys(name, args, new Set(['scheduleId']))
      if (err) return invalid(err)
      const scheduleId = typeof args.scheduleId === 'string' ? args.scheduleId.trim() : ''
      if (!scheduleId) return invalid('"scheduleId" must be a non-empty string')
      if (!dispatcher.deleteSchedule) return invalid('tuff_schedule_delete is unavailable')
      return serialize(await dispatcher.deleteSchedule(caller, { scheduleId }, signal))
    }

    case 'tuff_schedule_run_now': {
      const err = checkKeys(name, args, new Set(['scheduleId']))
      if (err) return invalid(err)
      const scheduleId = typeof args.scheduleId === 'string' ? args.scheduleId.trim() : ''
      if (!scheduleId) return invalid('"scheduleId" must be a non-empty string')
      if (!dispatcher.runScheduleNow) return invalid('tuff_schedule_run_now is unavailable')
      return serialize(await dispatcher.runScheduleNow(caller, { scheduleId }, signal))
    }

    case 'tuff_send_to_user': {
      const err = checkKeys(name, args, new Set(['message']))
      if (err) return invalid(err)
      const message = typeof args.message === 'string' ? args.message : ''
      if (message.trim().length === 0 || message.length > 4000) {
        return invalid('"message" must be a non-empty string of at most 4000 characters')
      }
      if (!dispatcher.sendToUser) return invalid('tuff_send_to_user is unavailable')
      return serialize(await dispatcher.sendToUser(caller, { message }, signal))
    }

    case 'tuff_pending_request': {
      const err = checkKeys(name, args, new Set(['action', 'sessionId', 'requestId', 'answers']))
      if (err) return invalid(err)
      if (
        typeof args.action !== 'string' ||
        !ORCHESTRATION_PENDING_REQUEST_ACTIONS.includes(
          args.action as OrchestrationPendingRequestAction
        )
      ) {
        return invalid(
          `"action" must be one of: ${ORCHESTRATION_PENDING_REQUEST_ACTIONS.join(', ')}`
        )
      }
      if (!dispatcher.pendingRequest) return invalid('tuff_pending_request is unavailable')
      return serialize(
        await dispatcher.pendingRequest(
          caller,
          {
            action: args.action as OrchestrationPendingRequestAction,
            ...(typeof args.sessionId === 'string' ? { sessionId: args.sessionId.trim() } : {}),
            ...(typeof args.requestId === 'string' ? { requestId: args.requestId.trim() } : {}),
            ...(isRecord(args.answers)
              ? {
                  answers: {
                    ...(Array.isArray(args.answers.selectedOptions)
                      ? {
                          selectedOptions: args.answers.selectedOptions.filter(
                            (v): v is string => typeof v === 'string'
                          )
                        }
                      : {}),
                    ...(typeof args.answers.text === 'string' ? { text: args.answers.text } : {})
                  }
                }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_project_read': {
      const err = checkKeys(name, args, new Set(['projectId']))
      if (err) return invalid(err)
      const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : ''
      if (!projectId) return invalid('"projectId" must be a non-empty string')
      if (!dispatcher.readProject) return invalid('tuff_project_read is unavailable')
      return serialize(await dispatcher.readProject(caller, { projectId }, signal))
    }

    case 'tuff_project_create': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'title',
          'workspaceRoot',
          'initGit',
          'trackedFolders',
          'scripts',
          'defaultThreadEnvMode',
          'defaultModelSelection',
          'autoPull',
          'projectIcon'
        ])
      )
      if (err) return invalid(err)
      const title = typeof args.title === 'string' ? args.title.trim() : ''
      if (!title) return invalid('"title" must be a non-empty string')
      if (!dispatcher.createProject) return invalid('tuff_project_create is unavailable')
      return serialize(
        await dispatcher.createProject(
          caller,
          args as unknown as OrchestrationProjectCreateRequest,
          signal
        )
      )
    }

    case 'tuff_project_clone': {
      const err = checkKeys(name, args, new Set(['repoUrl', 'destinationPath', 'title', 'branch']))
      if (err) return invalid(err)
      const repoUrl = typeof args.repoUrl === 'string' ? args.repoUrl.trim() : ''
      const destinationPath =
        typeof args.destinationPath === 'string' ? args.destinationPath.trim() : ''
      if (!repoUrl || !destinationPath) {
        return invalid('"repoUrl" and "destinationPath" are required')
      }
      if (!dispatcher.cloneProject) return invalid('tuff_project_clone is unavailable')
      return serialize(
        await dispatcher.cloneProject(
          caller,
          {
            repoUrl,
            destinationPath,
            ...(typeof args.title === 'string' ? { title: args.title } : {}),
            ...(typeof args.branch === 'string' ? { branch: args.branch } : {})
          },
          signal
        )
      )
    }

    case 'tuff_project_update': {
      const err = checkKeys(
        name,
        args,
        new Set([
          'projectId',
          'name',
          'scripts',
          'trackedFolders',
          'defaultThreadEnvMode',
          'defaultModelSelection',
          'autoPull',
          'projectIcon'
        ])
      )
      if (err) return invalid(err)
      const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : ''
      if (!projectId) return invalid('"projectId" must be a non-empty string')
      if (!dispatcher.updateProject) return invalid('tuff_project_update is unavailable')
      return serialize(
        await dispatcher.updateProject(
          caller,
          args as unknown as OrchestrationProjectUpdateRequest,
          signal
        )
      )
    }

    case 'tuff_project_delete': {
      const err = checkKeys(name, args, new Set(['projectId', 'force']))
      if (err) return invalid(err)
      const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : ''
      if (!projectId) return invalid('"projectId" must be a non-empty string')
      if (!dispatcher.deleteProject) return invalid('tuff_project_delete is unavailable')
      return serialize(
        await dispatcher.deleteProject(
          caller,
          {
            projectId,
            ...(typeof args.force === 'boolean' ? { force: args.force } : {})
          },
          signal
        )
      )
    }

    case 'tuff_environment_read': {
      const err = checkKeys(name, args, new Set(['environmentId']))
      if (err) return invalid(err)
      if (!dispatcher.readEnvironment) return invalid('tuff_environment_read is unavailable')
      return serialize(
        await dispatcher.readEnvironment(
          caller,
          {
            ...(typeof args.environmentId === 'string'
              ? { environmentId: args.environmentId.trim() }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_environment_links': {
      const err = checkKeys(name, args, new Set(['includeUnlinked']))
      if (err) return invalid(err)
      if (!dispatcher.listEnvironments) return invalid('tuff_environment_links is unavailable')
      return serialize(
        await dispatcher.listEnvironments(
          caller,
          {
            ...(typeof args.includeUnlinked === 'boolean'
              ? { includeUnlinked: args.includeUnlinked }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_environment_link': {
      const err = checkKeys(name, args, new Set(['label', 'hint', 'url', 'requestedAccess']))
      if (err) return invalid(err)
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      if (!url) return invalid('"url" must be a non-empty string')
      if (
        args.requestedAccess !== undefined &&
        (typeof args.requestedAccess !== 'string' ||
          !ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS.includes(
            args.requestedAccess as OrchestrationEnvironmentAccess
          ))
      ) {
        return invalid(
          `"requestedAccess" must be one of: ${ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS.join(', ')}`
        )
      }
      if (!dispatcher.linkEnvironment) return invalid('tuff_environment_link is unavailable')
      return serialize(
        await dispatcher.linkEnvironment(
          caller,
          {
            url,
            ...(typeof args.label === 'string' ? { label: args.label } : {}),
            ...(typeof args.hint === 'string' ? { hint: args.hint } : {}),
            ...(typeof args.requestedAccess === 'string'
              ? { requestedAccess: args.requestedAccess as OrchestrationEnvironmentAccess }
              : {})
          },
          signal
        )
      )
    }

    case 'tuff_environment_unlink': {
      const err = checkKeys(name, args, new Set(['environmentId']))
      if (err) return invalid(err)
      const environmentId = typeof args.environmentId === 'string' ? args.environmentId.trim() : ''
      if (!environmentId) return invalid('"environmentId" must be a non-empty string')
      if (!dispatcher.unlinkEnvironment) return invalid('tuff_environment_unlink is unavailable')
      return serialize(await dispatcher.unlinkEnvironment(caller, { environmentId }, signal))
    }

    case 'tuff_environment_preferences_update': {
      const err = checkKeys(name, args, new Set(['environmentId', 'preferences']))
      if (err) return invalid(err)
      if (!isRecord(args.preferences)) return invalid('"preferences" must be an object')
      if (!dispatcher.updateEnvironmentPreferences) {
        return invalid('tuff_environment_preferences_update is unavailable')
      }
      return serialize(
        await dispatcher.updateEnvironmentPreferences(
          caller,
          {
            ...(typeof args.environmentId === 'string'
              ? { environmentId: args.environmentId.trim() }
              : {}),
            preferences:
              args.preferences as OrchestrationEnvironmentPreferencesUpdateRequest['preferences']
          },
          signal
        )
      )
    }

    default:
      return null
  }
}
