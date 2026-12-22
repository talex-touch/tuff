/**
 * Tuff Orchestrator MCP tool specifications, strict argument validation,
 * dispatcher contract, and `tuff://orchestration/guide` resource provider.
 *
 * Security invariants (see `session-orchestration-contracts.md` §4–§7):
 * - All registered schemas are hand-written with `additionalProperties: false`.
 * - Caller identity (`callerSessionId`, `callerRunId`, `permissionCeiling`,
 *   `hopDepth`, `runGroupId`, `environmentId`) is derived EXCLUSIVELY from
 *   the verified per-session memory token; spoofed identity arguments are
 *   rejected fail-closed before reaching the dispatcher.
 * - Monotonic permission ceiling is checked before forwarding spawn/delegate
 *   calls (`requested <= caller.permissionCeiling`).
 * - No MCP tool exists to approve `permission_approval` or extend budgets.
 * - All model-facing outputs are strictly bounded to 64 KiB UTF-8 bytes.
 */

import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationArtifactKind,
  OrchestrationBoardStatus,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationConfigureSessionRequest,
  OrchestrationConfigureSessionResult,
  OrchestrationDelegateTaskRequest,
  OrchestrationDelegateTaskResult,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationListBoardRequest,
  OrchestrationListBoardResult,
  OrchestrationListSessionsRequest,
  OrchestrationListSessionsResult,
  OrchestrationListProjectsResult,
  OrchestrationPutArtifactRequest,
  OrchestrationPutArtifactResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationReadSessionRequest,
  OrchestrationReadSessionResult,
  OrchestrationSearchSessionsRequest,
  OrchestrationSearchSessionsResult,
  OrchestrationScheduleCreateRequest,
  OrchestrationScheduleCreateResult,
  OrchestrationSendMode,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSessionRole,
  OrchestrationSessionState,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationSubmitOutputRequest,
  OrchestrationSubmitOutputResult,
  OrchestrationTaskStatusRequest,
  OrchestrationTaskStatusResult,
  OrchestrationTransferAction,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationWaitSessionRequest,
  OrchestrationWaitSessionResult,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
  OrchestrationWorkerAskRequest,
  OrchestrationWorkerAskResult,
  OrchestrationWorktreeHandoffRequest,
  OrchestrationWorktreeHandoffResult,
  OrchestrationWorktreeSpec,
  SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import type {
  McpCallOutcome,
  McpResourceContent,
  McpResourceDescriptor,
  McpToolDescriptor
} from './mcp-host-protocol'
import type { SessionTokenScope } from './session-token-registry'
import { Buffer } from 'node:buffer'
import {
  comparePermissionLevel,
  ORCHESTRATION_ARTIFACT_KINDS,
  ORCHESTRATION_BOARD_STATUSES,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  ORCHESTRATION_SEND_MODES,
  ORCHESTRATION_SESSION_ROLES,
  ORCHESTRATION_SESSION_STATES,
  ORCHESTRATION_TRANSFER_ACTIONS,
  SESSION_PERMISSION_LEVELS,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'

import {
  DEVOPS_MCP_TOOLS,
  T3_TO_TUFF_DEVOPS_TOOL_MAP,
  createDevOpsToolDispatcher,
  type DevOpsToolDispatcherDeps
} from '../ai/devops/devops-mcp-tools'
import {
  INTELLIGENCE_UI_MCP_TOOLS,
  INTELLIGENCE_UI_UPSTREAM_ALIASES,
  createIntelligenceUiToolDispatcher,
  type IntelligenceUiToolDispatcherDeps
} from '../ai/intelligence-ui/preview-mcp-tools'
import {
  TUFFER_MIKO_MCP_TOOLS,
  createTufferMikoMcpDispatcher,
  type TufferMikoToolRuntimeHandlers
} from '../ai/tuffer-miko/miko-mcp-tools'
import {
  SECRET_MCP_TOOLS,
  T3_TO_TUFF_SECRET_TOOL_MAP,
  createSecretExtensionDispatcher,
  type SecretExtensionDispatcherDeps
} from '../secret-vault/secret-mcp-tools'
import {
  executeOrchestrationV2McpTool,
  isOrchestrationV2McpTool,
  isOrchestrationV2ToolRoleRestricted,
  ORCHESTRATION_V2_MCP_TOOL_NAMES,
  ORCHESTRATION_V2_MCP_TOOL_SPECS,
  selectOrchestrationV2McpToolSpecs,
  type OrchestrationMcpV2Dispatcher
} from './orchestrator-mcp-tools-v2'

export {
  DEVOPS_MCP_TOOLS,
  INTELLIGENCE_UI_MCP_TOOLS,
  isOrchestrationV2McpTool,
  ORCHESTRATION_V2_MCP_TOOL_NAMES,
  ORCHESTRATION_V2_MCP_TOOL_SPECS,
  SECRET_MCP_TOOLS,
  selectOrchestrationV2McpToolSpecs,
  TUFFER_MIKO_MCP_TOOLS,
  type OrchestrationMcpV2Dispatcher
}

export const ORCHESTRATION_MCP_MAX_OUTPUT_BYTES = 64 * 1024

const STABLE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/
const SPAWNABLE_ROLES = ['worker', 'peer'] as const
const WORKER_ASK_TARGETS = ['parent', 'human'] as const
const SESSION_READ_VIEWS = ['messages', 'activity'] as const
const REASONING_EFFORTS = ['auto', 'low', 'medium', 'high', 'max'] as const

const WORKTREE_SCHEMA: Record<string, unknown> = {
  oneOf: [
    { type: 'boolean' },
    {
      type: 'object',
      properties: {
        baseRef: {
          type: 'string',
          description: 'Optional base git ref/branch to create the isolated worktree from'
        },
        slug: {
          type: 'string',
          description: 'Optional short branch slug for the isolated worktree'
        }
      },
      additionalProperties: false
    }
  ],
  description: 'Run inside an isolated Git worktree (`true` or `{ baseRef?, slug? }`)'
}

export const ORCHESTRATION_MCP_TOOL_SPECS: readonly McpToolDescriptor[] = [
  {
    name: 'tuff_orch_capabilities',
    description: `Discover available local/remote session executors, models, worktree/steer support, budget policy, and your server-enforced permission ceiling. See ${ORCHESTRATION_GUIDE_RESOURCE_URI} (v${ORCHESTRATION_PROTOCOL_VERSION}) for the full orchestration contract.`,
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: {
          type: 'string',
          description: 'Optional execution environment id (defaults to caller environment)'
        },
        search: {
          type: 'string',
          description: 'Optional fuzzy filter across executor labels, models, and provider options'
        },
        includeFullCatalog: {
          type: 'boolean',
          description: 'When true, include full catalog instead of compact <= 8 KiB view'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_task_delegate',
    description:
      'Asynchronously create a persistent Task DAG node and clean-context child session (never copies parent history). Returns immediately with `{ taskId, childSessionId, status }`; end your turn and wait for reactive wakeup instead of polling. Must name an explicit `executorProfileId` from `tuff_orch_capabilities`.',
    inputSchema: {
      type: 'object',
      properties: {
        objective: {
          type: 'string',
          description:
            'Clear, self-contained task objective and acceptance criteria for the child session'
        },
        executorProfileId: {
          type: 'string',
          description:
            'Explicit executor profile id from tuff_orch_capabilities (e.g. "default-pi", "profile:cli:claude", "profile:cli:codex")'
        },
        model: {
          type: 'string',
          description: 'Optional model preference supported by the chosen executor'
        },
        worktree: WORKTREE_SCHEMA,
        dependsOn: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional upstream task IDs that must complete first; their summaries, structured outputs, and artifact IDs are injected automatically'
        },
        outputSchema: {
          type: 'object',
          description:
            'Optional JSON Schema requiring the child to deliver structured output via tuff_session_submit_output'
        },
        permissionMode: {
          type: 'string',
          enum: [...SESSION_PERMISSION_LEVELS],
          description: 'Requested permission ceiling; must not exceed your own permission ceiling'
        },
        environmentId: {
          type: 'string',
          description: 'Optional target environment id (defaults to caller environment)'
        },
        clientRequestId: {
          type: 'string',
          description:
            'Idempotency key scoped to your session; retrying with the same key returns the existing task'
        },
        mode: {
          type: 'string',
          enum: ['async', 'wait'],
          description:
            'Delegation mode ("async" default, or "wait" up to 45s without cancelling on timeout)'
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 45000,
          description: 'Wait timeout in ms when mode="wait" (max 45000)'
        },
        role: {
          type: 'string',
          enum: ['implementation', 'research', 'review', 'design', 'test', 'general'],
          description: 'Optional semantic task role'
        },
        workspaceStrategy: {
          type: 'object',
          description: 'Optional explicit workspace/worktree strategy'
        },
        interactionMode: { type: 'string', enum: ['default', 'plan'] },
        providerOptions: { type: 'object' },
        providerInstanceId: { type: 'string' },
        attachments: { type: 'array', maxItems: 8, items: { type: 'object' } },
        verificationPolicy: { type: 'object' },
        recoveryPolicy: { type: 'string', enum: ['fail_closed', 'auto_replay_once'] }
      },
      required: ['objective', 'executorProfileId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_task_status',
    description:
      'Read authoritative status, summary, structured output, and artifact metadata for one delegated Task. For post-wakeup verification only — NEVER poll in a loop.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task id returned by tuff_task_delegate' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_task_cancel',
    description:
      'Cascade-cancel a Task, all descendant tasks, and any active runs, revoking their scoped tokens and cleaning up non-dirty worktrees.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task id to cancel' },
        reason: { type: 'string', description: 'Optional concise reason for cancellation' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_spawn',
    description:
      'Spawn an independent managed session bound to an explicit `executorProfileId` with permission ceiling <= your own.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short descriptive session title' },
        executorProfileId: {
          type: 'string',
          description: 'Explicit executor profile id from tuff_orch_capabilities'
        },
        model: { type: 'string', description: 'Optional model preference' },
        cwd: { type: 'string', description: 'Optional working directory path' },
        projectId: { type: 'string', description: 'Optional project id to associate with' },
        role: {
          type: 'string',
          enum: [...SPAWNABLE_ROLES],
          description: 'Session role ("worker" or "peer"; defaults to "worker")'
        },
        worktree: WORKTREE_SCHEMA,
        workspaceStrategy: {
          type: 'object',
          description: 'Optional explicit workspace/worktree strategy'
        },
        scratch: {
          type: 'boolean',
          description:
            'Allocate an isolated scratch directory (mutually exclusive with projectId/worktree)'
        },
        interactionMode: { type: 'string', enum: ['default', 'plan'] },
        providerOptions: { type: 'object' },
        providerInstanceId: { type: 'string' },
        attachments: { type: 'array', maxItems: 8, items: { type: 'object' } },
        initialPrompt: {
          type: 'string',
          description: 'Optional initial prompt dispatched asynchronously after creation'
        },
        permissionMode: {
          type: 'string',
          enum: [...SESSION_PERMISSION_LEVELS],
          description: 'Requested permission ceiling; must not exceed your own permission ceiling'
        },
        environmentId: {
          type: 'string',
          description: 'Optional target environment id (defaults to caller environment)'
        },
        clientRequestId: {
          type: 'string',
          description: 'Optional idempotency key scoped to your session'
        }
      },
      required: ['title', 'executorProfileId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_project_list',
    description: 'List non-archived projects with their active managed session counts.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_list',
    description:
      'List visible managed sessions and tasks with state, bound executor, worktree branch, and pending inbox count.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: ['string', 'null'],
          description: 'Optional project id filter (pass null for unassigned sessions)'
        },
        allProjects: { type: 'boolean', description: 'Include sessions from every project' },
        titleContains: { type: 'string', description: 'Case-insensitive title filter' },
        includeSubagents: { type: 'boolean', description: 'Include worker and subagent sessions' },
        cursor: { type: 'string', description: 'Opaque pagination cursor' },
        status: {
          type: 'string',
          enum: [...ORCHESTRATION_SESSION_STATES],
          description: 'Optional session state filter'
        },
        role: {
          type: 'string',
          enum: [...ORCHESTRATION_SESSION_ROLES],
          description: 'Optional session role filter'
        },
        environmentId: { type: 'string', description: 'Optional environment id filter' },
        settled: {
          oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['all'] }],
          description: 'Filter by settled state'
        },
        snoozed: {
          oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['all'] }],
          description: 'Filter by snoozed state'
        },
        includeArchived: { type: 'boolean', description: 'Include archived sessions' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum sessions to return (1-100)'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_search',
    description:
      'Search active managed sessions by title, project, branch, and recent message text.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        projectId: {
          type: ['string', 'null'],
          description: 'Optional project id filter (pass null for unassigned sessions)'
        },
        allProjects: { type: 'boolean', description: 'Search every project' },
        includeSubagents: { type: 'boolean', description: 'Include worker and subagent sessions' },
        limit: { type: 'integer', minimum: 1, maximum: 50 }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_read',
    description:
      'Read paginated messages or activity stream from a visible session, bounded to 64 KiB per chunk with cursor continuation.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Target session id' },
        view: {
          type: 'string',
          enum: [...SESSION_READ_VIEWS],
          description: 'Stream view to read ("messages" or "activity", default "messages")'
        },
        cursor: { type: 'string', description: 'Optional pagination cursor from a previous read' },
        newestFirst: { type: 'boolean' },
        beforePosition: { type: 'integer', minimum: 0 },
        afterPosition: { type: 'integer', minimum: 0 },
        maxChars: {
          type: 'integer',
          minimum: 1,
          maximum: ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars,
          description: 'Maximum characters to return (up to 65536)'
        }
      },
      required: ['sessionId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_send',
    description:
      'Send a message to another session (`auto`, `queue`, `steer`, or `restart`). Rejected fail-closed if the target session permission ceiling exceeds yours or if loop budgets are exceeded.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Target session id' },
        message: { type: 'string', description: 'Message content to deliver' },
        mode: {
          type: 'string',
          enum: [...ORCHESTRATION_SEND_MODES],
          description: 'Delivery mode ("auto", "queue", "steer", or "restart")'
        },
        outputSchema: {
          type: 'object',
          description: 'Optional JSON Schema requiring structured output on this turn'
        },
        freshContext: {
          type: 'boolean',
          description: 'Start a fresh provider session for this turn'
        },
        attachments: { type: 'array', maxItems: 8, items: { type: 'object' } },
        clientRequestId: {
          type: 'string',
          description: 'Optional idempotency key scoped to your session'
        }
      },
      required: ['sessionId', 'message'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_wait',
    description: 'Wait for a target session run to settle without busy-polling from the caller.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        runId: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 0, maximum: 45000 },
        untilOutput: { type: 'boolean' },
        untilDelegatedWorkSettled: { type: 'boolean' }
      },
      required: ['sessionId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_configure',
    description:
      'Read or update a session executor, model, and reasoning effort without changing its permission ceiling.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        executorProfileId: { type: 'string' },
        model: { type: ['string', 'null'] },
        reasoningEffort: { type: 'string', enum: [...REASONING_EFFORTS] },
        interactionMode: { type: 'string', enum: ['default', 'plan'] },
        providerOptions: { type: 'object' },
        providerInstanceId: { type: ['string', 'null'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_submit_output',
    description:
      'Submit structured JSON output for the active task/turn when `outputSchema` is required. Fails with field-level validation paths so you can fix and resubmit.',
    inputSchema: {
      type: 'object',
      properties: {
        json: {
          description: 'Structured JSON value conforming to the active outputSchema'
        }
      },
      required: ['json'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_session_transfer',
    description:
      'Fork a new session from a checkpoint or merge a child session summary and artifact references back into a target session.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...ORCHESTRATION_TRANSFER_ACTIONS],
          description: 'Transfer action ("fork", "merge_back", or "status")'
        },
        sourceSessionId: { type: 'string', description: 'Source session id' },
        targetSessionId: {
          type: 'string',
          description: 'Target session id (required for "merge_back")'
        },
        checkpointSeq: {
          type: 'integer',
          minimum: 0,
          description: 'Optional message sequence checkpoint for "fork"'
        },
        sourcePoint: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['latest_stable', 'run', 'checkpoint'] },
            runId: { type: 'string' },
            checkpointId: { type: 'string' }
          },
          required: ['type'],
          additionalProperties: false,
          description: 'Semantic fork anchor (latest_stable | run | checkpoint)'
        },
        title: { type: 'string', description: 'Optional custom title for forked session' },
        summary: { type: 'string', description: 'Optional transfer summary' },
        artifactIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional artifact ids to link into the transfer'
        }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_worker_ask',
    description:
      'Ask a clarifying/decision question to the human inbox (`target: "human"`) or parent coordinator (`target: "parent"`), transitioning a blocking task into `waiting_human` (decoupled from running stale timeout). Cannot be used to request or approve permissions.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Concise question text' },
        options: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 20,
          description: 'Optional clickable answer choices'
        },
        multiple: {
          type: 'boolean',
          description: 'Whether multiple options may be selected (default false)'
        },
        target: {
          type: 'string',
          enum: [...WORKER_ASK_TARGETS],
          description: 'Question recipient ("human" or "parent")'
        },
        blocking: {
          type: 'boolean',
          description: 'Whether the current task waits for an answer (default true)'
        }
      },
      required: ['question', 'target'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_question_withdraw',
    description:
      'Withdraw a pending `human_question` that you previously created so stale options are invalidated.',
    inputSchema: {
      type: 'object',
      properties: {
        inboxItemId: { type: 'string', description: 'Pending question inbox item id' },
        reason: { type: 'string', description: 'Optional reason the question is no longer needed' }
      },
      required: ['inboxItemId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_question_answer',
    description:
      'Answer a pending child `human_question` targeted at `"parent"` so the blocked child worker resumes cleanly. Strictly rejects `"human"` questions, `permission_approval`, and `budget_escalation` with `HUMAN_APPROVAL_REQUIRED`.',
    inputSchema: {
      type: 'object',
      properties: {
        inboxItemId: { type: 'string', description: 'Pending child question inbox item id' },
        selectedOptions: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 20,
          description: 'Optional selected option labels matching the question choices'
        },
        text: {
          type: 'string',
          description: 'Optional free-form guidance text for the child worker'
        }
      },
      required: ['inboxItemId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_board_read',
    description:
      'Read structured collaboration whiteboard items, including active repo/branch claims and linked artifacts.',
    inputSchema: {
      type: 'object',
      properties: {
        scopeId: { type: 'string', description: 'Optional whiteboard scope/runGroup id filter' },
        status: {
          type: 'string',
          enum: [...ORCHESTRATION_BOARD_STATUSES],
          description: 'Optional board status filter'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'tuff_board_update',
    description:
      'Create or update a collaboration whiteboard item. `claimRepoBranch` enforces an atomic exclusive write lease and fails closed with `BOARD_CLAIM_CONFLICT` if another active session holds it.',
    inputSchema: {
      type: 'object',
      properties: {
        scopeId: {
          type: 'string',
          description: 'Whiteboard scope id (e.g. runGroupId or projectId)'
        },
        key: { type: 'string', description: 'Stable item key within the scope' },
        status: {
          type: 'string',
          enum: [...ORCHESTRATION_BOARD_STATUSES],
          description: 'Current item status'
        },
        summary: {
          type: 'string',
          description: 'Concise status summary (secret-redacted on write)'
        },
        claimRepoBranch: {
          type: ['string', 'null'],
          description:
            'Optional exclusive repo/branch write lease (string to claim, null to release)'
        },
        unblocks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of task/item keys unblocked by this item'
        },
        artifactIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional artifact ids attached to this board item'
        }
      },
      required: ['scopeId', 'key', 'status', 'summary'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_artifact_put',
    description:
      'Store a local-only content-addressed artifact (max 2 MiB, automatically secret-redacted before disk write). Prefer passing artifact IDs over pasting large diffs/logs in messages.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [...ORCHESTRATION_ARTIFACT_KINDS],
          description: 'Artifact kind ("diff", "report", "log", "json", "markdown", or "text")'
        },
        title: { type: 'string', description: 'Short descriptive title' },
        content: {
          type: 'string',
          description: 'UTF-8 artifact content (max 2 MiB; redacted prior to persistence)'
        },
        taskId: { type: 'string', description: 'Optional associated task id' },
        ttlMs: {
          type: 'integer',
          minimum: 1000,
          description: 'Optional retention TTL in milliseconds'
        }
      },
      required: ['kind', 'title', 'content'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_artifact_get',
    description:
      'Read a local-only artifact by id in bounded UTF-16 chunks (<= 64 KiB per call) using `offset` and `maxChars`.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: { type: 'string', description: 'Artifact id returned by tuff_artifact_put' },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Starting UTF-16 character offset (default 0)'
        },
        maxChars: {
          type: 'integer',
          minimum: 1,
          maximum: ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars,
          description: 'Maximum characters to return (up to 65536)'
        }
      },
      required: ['artifactId'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_worktree_handoff',
    description:
      'Create/bind a fresh isolated Git worktree for the calling session and optionally schedule a continuation prompt inside it.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Short branch/worktree slug' },
        baseRef: { type: 'string', description: 'Optional base git ref/branch' },
        continuationPrompt: {
          type: 'string',
          description: 'Optional prompt to continue with inside the new worktree'
        },
        startFromOrigin: {
          type: 'boolean',
          description: 'Fetch latest origin ref before creating worktree'
        },
        runSetupScript: {
          type: 'boolean',
          description: 'Run project runOnWorktreeCreate setup scripts (default true)'
        }
      },
      required: ['slug'],
      additionalProperties: false
    }
  }
]

export const ORCHESTRATION_MCP_TOOL_NAMES: readonly string[] = ORCHESTRATION_MCP_TOOL_SPECS.map(
  (spec) => spec.name
)

/**
 * T3-aligned minimal default orchestration surface exposed to models on `tools/list`.
 * Secondary tools (`tuff_session_submit_output`, `tuff_question_answer`,
 * `tuff_question_withdraw`, artifacts, advanced peer tools) are surfaced contextually
 * when relevant instead of dumping every schema into every turn.
 */
export const ORCHESTRATION_CORE_TOOL_NAMES = [
  'tuff_orch_capabilities',
  'tuff_task_delegate',
  'tuff_task_status',
  'tuff_task_cancel',
  'tuff_session_send',
  'tuff_worker_ask'
] as const

export const ORCHESTRATION_CROSS_SESSION_TOOL_NAMES = [
  'tuff_project_list',
  'tuff_session_list',
  'tuff_session_search',
  'tuff_session_read',
  'tuff_session_wait',
  'tuff_session_configure'
] as const

export const ORCHESTRATION_ADVANCED_SESSION_TOOL_NAMES = [
  'tuff_session_spawn',
  'tuff_session_list',
  'tuff_session_read',
  'tuff_session_transfer',
  'tuff_worktree_handoff'
] as const

const CROSS_SESSION_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  ORCHESTRATION_CROSS_SESSION_TOOL_NAMES
)
const ADVANCED_SESSION_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  ORCHESTRATION_ADVANCED_SESSION_TOOL_NAMES
)
const ROLE_RESTRICTED_TOOL_NAME_SET: ReadonlySet<string> = new Set([
  ...ORCHESTRATION_CROSS_SESSION_TOOL_NAMES,
  ...ORCHESTRATION_ADVANCED_SESSION_TOOL_NAMES
])

export interface OrchestrationToolExposureContext {
  /** Expose `tuff_session_submit_output` when active task declares `outputSchema`. */
  hasOutputSchema?: boolean
  /** Expose `tuff_question_answer` when caller has pending child questions. */
  hasPendingChildQuestions?: boolean
  /** Expose `tuff_question_withdraw` when caller has pending outgoing questions. */
  hasPendingOutgoingQuestions?: boolean
  /** Expose `tuff_artifact_put` & `tuff_artifact_get` for artifact-heavy tasks. */
  includeArtifacts?: boolean
  /** Expose advanced peer/worktree tools (`spawn`, `list`, `read`, `transfer`, `worktree_handoff`). */
  includeAdvancedSessionTools?: boolean
  /** Expose cross-session discovery and control tools to leads, peers, or active orchestration. */
  includeCrossSessionTools?: boolean
  /** Expose whiteboard tools (`tuff_board_read`, `tuff_board_update`) — hidden by default. */
  includeBoardTools?: boolean
  /** Expose queue inspection/steering tools (`tuff_session_queue`). */
  includeQueueTools?: boolean
  /** Expose interrupt / workflow-stop tools (`tuff_session_interrupt`, `tuff_workflow_stop`). */
  includeInterruptTools?: boolean
  /** Expose thread organization & title tools (`tuff_session_organize`, `tuff_session_update`). */
  includeOrganizeTools?: boolean
  /** Expose cross-session attachment forwarding (`tuff_session_send_attachments`). */
  includeAttachmentTools?: boolean
  /** Expose batch thread creation (`tuff_sessions_create`). */
  includeBatchTools?: boolean
  /** Expose worktree inspection & merge tools (`tuff_worktree_status`, `tuff_worktree_list`, `tuff_worktree_merge`). */
  includeWorktreeTools?: boolean
  /** Expose persistent scheduling tools (`tuff_schedule_upsert/list/delete/run_now`). */
  includeScheduleTools?: boolean
  /** Expose mid-turn user message & pending question tools (`tuff_send_to_user`, `tuff_pending_request`). */
  includeUserInteractionTools?: boolean
  /** Expose project lifecycle tools (`tuff_project_read/create/clone/update/delete`). */
  includeProjectTools?: boolean
  /** Expose federated environment tools (`tuff_environment_read/links/link/unlink/preferences_update`). */
  includeEnvironmentTools?: boolean
  /** Expose Domain 2 Intelligence UI & live preview/device/theme/attachment MCP tools. */
  includeIntelligenceUiTools?: boolean
  /** Expose Domain 3 Tuffer/Miko bridge, trace, memory sync, and federated skills MCP tools. */
  includeTufferMikoTools?: boolean
  /** Expose Domain 5 DevOps PR/CI/Issue/Guide/Preferences MCP tools. */
  includeDevOpsTools?: boolean
  /** Expose Domain 5 Secret Vault extension MCP tools (`tuff_vault_request_secret`, `tuff_vault_http`). */
  includeSecretVaultTools?: boolean
  /**
   * Optional allowlist of external domain IDs registered via {@link registerExternalOrchestrationTools}
   * (or `true` for all registered external domains). Omitted by default so the 6-core surface stays minimal.
   */
  includeExternalDomains?: boolean | readonly string[]
  /** Expose all registered orchestration tool schemas. */
  includeAll?: boolean
}

export type BuiltinOrchestrationDomainId =
  | 'intelligence-ui'
  | 'tuffer-miko'
  | 'devops'
  | 'secret-vault'

export const BUILTIN_DOMAIN_MCP_TOOL_PACKS: Readonly<
  Record<BuiltinOrchestrationDomainId, readonly McpToolDescriptor[]>
> = Object.freeze({
  'intelligence-ui': INTELLIGENCE_UI_MCP_TOOLS,
  'tuffer-miko': TUFFER_MIKO_MCP_TOOLS,
  devops: DEVOPS_MCP_TOOLS,
  'secret-vault': SECRET_MCP_TOOLS
})

export const ORCHESTRATION_DOMAIN_MCP_TOOL_SPECS: readonly McpToolDescriptor[] = [
  ...INTELLIGENCE_UI_MCP_TOOLS,
  ...TUFFER_MIKO_MCP_TOOLS,
  ...DEVOPS_MCP_TOOLS,
  ...SECRET_MCP_TOOLS
]

const BUILTIN_DOMAIN_TOOL_TO_DOMAIN_ID = new Map<string, BuiltinOrchestrationDomainId>()
for (const [domainId, specs] of Object.entries(BUILTIN_DOMAIN_MCP_TOOL_PACKS) as Array<
  [BuiltinOrchestrationDomainId, readonly McpToolDescriptor[]]
>) {
  for (const spec of specs) {
    BUILTIN_DOMAIN_TOOL_TO_DOMAIN_ID.set(spec.name, domainId)
  }
}

/**
 * Authoritative 1-to-1 mapping from all 91 upstream T3 MCP tool names to Tuff's
 * canonical registered MCP tool names across Orchestration (v1+v2), Intelligence UI,
 * DevOps, and Secret Vault.
 */
export const UPSTREAM_T3_TO_TUFF_MCP_TOOL_MAP: Readonly<Record<string, string>> = Object.freeze({
  // Intelligence UI, Preview, Device, Theme, Attachments (24 unique + t3_thread_send_attachments)
  ...INTELLIGENCE_UI_UPSTREAM_ALIASES,
  // DevOps PR / CI / Guide / Issue / Preferences (26 unique + t3_environment_preferences_update)
  ...T3_TO_TUFF_DEVOPS_TOOL_MAP,
  // Secret Vault (1)
  ...T3_TO_TUFF_SECRET_TOOL_MAP,
  // Orchestration v1 (15)
  orchestrator_capabilities: 'tuff_orch_capabilities',
  delegate_task: 'tuff_task_delegate',
  task_status: 'tuff_task_status',
  task_cancel: 'tuff_task_cancel',
  t3_thread_launch: 'tuff_session_spawn',
  t3_project_list: 'tuff_project_list',
  t3_thread_list: 'tuff_session_list',
  t3_thread_search: 'tuff_session_search',
  t3_thread_read: 'tuff_session_read',
  t3_thread_send: 'tuff_session_send',
  t3_thread_wait: 'tuff_session_wait',
  t3_thread_configure: 'tuff_session_configure',
  t3_submit_output: 'tuff_session_submit_output',
  t3_thread_transfer: 'tuff_session_transfer',
  t3_worktree_handoff: 'tuff_worktree_handoff',
  // Orchestration v2 (25; preserves canonical v2 ownership for thread attachments & env preferences)
  t3_queue: 'tuff_session_queue',
  create_threads: 'tuff_sessions_create',
  t3_thread_interrupt: 'tuff_session_interrupt',
  t3_workflow_stop: 'tuff_workflow_stop',
  t3_thread_organize: 'tuff_session_organize',
  t3_thread_update: 'tuff_session_update',
  t3_thread_send_attachments: 'tuff_session_send_attachments',
  t3_worktree_status: 'tuff_worktree_status',
  t3_worktree_list: 'tuff_worktree_list',
  schedule_task: 'tuff_schedule_upsert',
  list_scheduled_tasks: 'tuff_schedule_list',
  delete_scheduled_task: 'tuff_schedule_delete',
  run_scheduled_task_now: 'tuff_schedule_run_now',
  send_to_user: 'tuff_send_to_user',
  t3_pending_request: 'tuff_pending_request',
  t3_project_read: 'tuff_project_read',
  t3_project_create: 'tuff_project_create',
  t3_project_clone: 'tuff_project_clone',
  t3_project_update: 'tuff_project_update',
  t3_project_delete: 'tuff_project_delete',
  t3_environment_read: 'tuff_environment_read',
  t3_environment_links: 'tuff_environment_links',
  t3_environment_link: 'tuff_environment_link',
  t3_environment_unlink: 'tuff_environment_unlink',
  t3_environment_preferences_update: 'tuff_environment_preferences_update'
})

export interface BuiltinDomainMcpDispatchersDeps {
  readonly intelligenceUi?: IntelligenceUiToolDispatcherDeps
  readonly tufferMiko?: TufferMikoToolRuntimeHandlers
  readonly devops?: DevOpsToolDispatcherDeps
  readonly secretVault?: SecretExtensionDispatcherDeps
}

/**
 * Registers live runtime dispatchers for the 4 integrated domain MCP packs
 * (`intelligence-ui`, `tuffer-miko`, `devops`, `secret-vault`) through
 * {@link registerExternalOrchestrationTools}, returning a single disposer.
 */
export function registerBuiltinDomainMcpTools(deps: BuiltinDomainMcpDispatchersDeps): () => void {
  const disposers: Array<() => void> = []
  try {
    if (deps.intelligenceUi) {
      const dispatcher = createIntelligenceUiToolDispatcher(deps.intelligenceUi)
      disposers.push(
        registerExternalOrchestrationTools(
          'intelligence-ui',
          INTELLIGENCE_UI_MCP_TOOLS.map((spec) => ({
            spec,
            execute: async (args, caller) =>
              await dispatcher.dispatch(spec.name, args, {
                threadId: caller.callerSessionId,
                runId: caller.callerRunId
              })
          }))
        )
      )
    }
    if (deps.tufferMiko) {
      const dispatcher = createTufferMikoMcpDispatcher(deps.tufferMiko)
      disposers.push(
        registerExternalOrchestrationTools(
          'tuffer-miko',
          TUFFER_MIKO_MCP_TOOLS.map((spec) => ({
            spec,
            execute: async (args) => await dispatcher.dispatch(spec.name, args)
          }))
        )
      )
    }
    if (deps.devops) {
      const dispatcher = createDevOpsToolDispatcher(deps.devops)
      disposers.push(
        registerExternalOrchestrationTools(
          'devops',
          DEVOPS_MCP_TOOLS.map((spec) => ({
            spec,
            execute: async (args) => await dispatcher.dispatch(spec.name, args)
          }))
        )
      )
    }
    if (deps.secretVault) {
      const dispatcher = createSecretExtensionDispatcher(deps.secretVault)
      disposers.push(
        registerExternalOrchestrationTools(
          'secret-vault',
          SECRET_MCP_TOOLS.map((spec) => ({
            spec,
            execute: async (args, _caller, signal) =>
              await dispatcher.dispatch(spec.name, args, signal)
          }))
        )
      )
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      dispose()
    }
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      dispose()
    }
  }
}

export interface ExternalOrchestrationToolRegistration {
  readonly spec: McpToolDescriptor
  /**
   * When true, restricts tool execution to callers with lead/peer exposure context
   * (`includeCrossSessionTools`, `includeAdvancedSessionTools`, or `includeAll`).
   */
  readonly roleRestricted?: boolean
  readonly execute: (
    args: Record<string, unknown>,
    caller: SessionTokenScope,
    signal: AbortSignal
  ) => Promise<McpCallOutcome>
}

interface StoredExternalOrchestrationTool {
  readonly domainId: string
  readonly registration: ExternalOrchestrationToolRegistration
}

const FORBIDDEN_EXTERNAL_TOOL_IDENTITY_PROPS = [
  'callerSessionId',
  'callerRunId',
  'permissionCeiling',
  'hopDepth',
  'runGroupId',
  'parentSessionId',
  'rootRunGroupId',
  'ownerSessionId'
] as const

const EXTERNAL_ORCHESTRATION_TOOLS = new Map<string, StoredExternalOrchestrationTool>()
const ORCHESTRATION_TOOL_NAME_SET: ReadonlySet<string> = new Set(ORCHESTRATION_MCP_TOOL_NAMES)

/**
 * Clean extension hook allowing parallel domain modules (Domain 2/3/5) to register
 * domain-owned MCP orchestration tools with 1-line integration while preserving
 * strict `additionalProperties: false`, forbidden caller-identity guards, and the
 * minimal 6-core default surface.
 */
export function registerExternalOrchestrationTools(
  domainId: string,
  registrations: readonly ExternalOrchestrationToolRegistration[]
): () => void {
  const normalizedDomain = domainId.trim()
  if (!normalizedDomain) {
    throw new Error('OrchestratorMcpTools: domainId must be a non-empty string')
  }
  for (const reg of registrations) {
    const toolName = reg.spec.name.trim()
    if (!toolName) {
      throw new Error(
        `OrchestratorMcpTools: tool name cannot be empty in domain "${normalizedDomain}"`
      )
    }
    if (toolName === 'tuff_schedule_create' || /approve|extend_budget/i.test(toolName)) {
      throw new Error(
        `OrchestratorMcpTools: forbidden tool name "${toolName}" in domain "${normalizedDomain}"`
      )
    }
    if (ORCHESTRATION_TOOL_NAME_SET.has(toolName)) {
      throw new Error(
        `OrchestratorMcpTools: tool "${toolName}" collides with a built-in orchestration tool`
      )
    }
    const existing = EXTERNAL_ORCHESTRATION_TOOLS.get(toolName)
    if (existing && existing.domainId !== normalizedDomain) {
      throw new Error(
        `OrchestratorMcpTools: tool "${toolName}" is already registered by domain "${existing.domainId}"`
      )
    }
    const schema = reg.spec.inputSchema
    if (schema.type !== 'object' || schema.additionalProperties !== false) {
      throw new Error(
        `OrchestratorMcpTools: tool "${toolName}" must declare type "object" with additionalProperties: false`
      )
    }
    const props = (schema.properties ?? {}) as Record<string, unknown>
    for (const forbidden of FORBIDDEN_EXTERNAL_TOOL_IDENTITY_PROPS) {
      if (Object.hasOwn(props, forbidden)) {
        throw new Error(
          `OrchestratorMcpTools: tool "${toolName}" must not expose spoofable identity property "${forbidden}"`
        )
      }
    }
  }

  for (const reg of registrations) {
    EXTERNAL_ORCHESTRATION_TOOLS.set(reg.spec.name, {
      domainId: normalizedDomain,
      registration: reg
    })
  }

  return () => {
    for (const reg of registrations) {
      const current = EXTERNAL_ORCHESTRATION_TOOLS.get(reg.spec.name)
      if (current?.domainId === normalizedDomain) {
        EXTERNAL_ORCHESTRATION_TOOLS.delete(reg.spec.name)
      }
    }
  }
}

export function unregisterExternalOrchestrationTools(domainId: string): void {
  const normalizedDomain = domainId.trim()
  for (const [toolName, record] of EXTERNAL_ORCHESTRATION_TOOLS.entries()) {
    if (record.domainId === normalizedDomain) {
      EXTERNAL_ORCHESTRATION_TOOLS.delete(toolName)
    }
  }
}

export function listRegisteredExternalOrchestrationTools(): readonly McpToolDescriptor[] {
  return Array.from(EXTERNAL_ORCHESTRATION_TOOLS.values(), (record) => record.registration.spec)
}

function isExternalDomainIncluded(
  domainId: string,
  context?: OrchestrationToolExposureContext | null
): boolean {
  if (!context) return false
  if (context.includeAll === true || context.includeExternalDomains === true) return true
  if (Array.isArray(context.includeExternalDomains)) {
    return context.includeExternalDomains.includes(domainId)
  }
  return false
}

function isBuiltinDomainIncluded(
  domainId: BuiltinOrchestrationDomainId,
  context?: OrchestrationToolExposureContext | null
): boolean {
  if (!context) return false
  if (isExternalDomainIncluded(domainId, context)) return true
  if (domainId === 'intelligence-ui') return context.includeIntelligenceUiTools === true
  if (domainId === 'tuffer-miko') return context.includeTufferMikoTools === true
  if (domainId === 'devops') return context.includeDevOpsTools === true
  if (domainId === 'secret-vault') return context.includeSecretVaultTools === true
  return false
}

export function isOrchestrationMcpTool(name: string): boolean {
  return (
    ORCHESTRATION_TOOL_NAME_SET.has(name) ||
    isOrchestrationV2McpTool(name) ||
    BUILTIN_DOMAIN_TOOL_TO_DOMAIN_ID.has(name) ||
    EXTERNAL_ORCHESTRATION_TOOLS.has(name)
  )
}

/**
 * Enforces the same role-based exposure policy used by {@link selectOrchestrationMcpToolSpecs}
 * on actual `tools/call` execution so `worker` tokens cannot bypass `tools/list` filtering and
 * directly invoke lead/peer-only coordination tools.
 */
export function isOrchestrationToolAuthorizedForContext(
  name: string,
  context?: OrchestrationToolExposureContext | null
): boolean {
  if (!isOrchestrationMcpTool(name)) return false
  if (context?.includeAll === true) return true
  const builtinDomainId = BUILTIN_DOMAIN_TOOL_TO_DOMAIN_ID.get(name)
  const external = EXTERNAL_ORCHESTRATION_TOOLS.get(name)
  if (builtinDomainId) {
    if (!isBuiltinDomainIncluded(builtinDomainId, context)) return false
    if (external?.registration.roleRestricted) {
      return Boolean(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
    }
    return true
  }
  if (external) {
    if (!isExternalDomainIncluded(external.domainId, context)) return false
    if (external.registration.roleRestricted) {
      return Boolean(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
    }
    return true
  }
  if (isOrchestrationV2McpTool(name)) {
    if (!isOrchestrationV2ToolRoleRestricted(name)) return true
    return Boolean(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
  }
  if (CROSS_SESSION_TOOL_NAME_SET.has(name)) {
    return Boolean(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
  }
  if (ADVANCED_SESSION_TOOL_NAME_SET.has(name)) {
    return Boolean(context?.includeAdvancedSessionTools)
  }
  return true
}

export function selectOrchestrationMcpToolSpecs(
  context?: OrchestrationToolExposureContext | null
): McpToolDescriptor[] {
  if (context?.includeAll === true) {
    const merged: McpToolDescriptor[] = [
      ...ORCHESTRATION_MCP_TOOL_SPECS,
      ...ORCHESTRATION_V2_MCP_TOOL_SPECS,
      ...ORCHESTRATION_DOMAIN_MCP_TOOL_SPECS
    ]
    const seen = new Set(merged.map((spec) => spec.name))
    for (const spec of listRegisteredExternalOrchestrationTools()) {
      if (!seen.has(spec.name)) {
        seen.add(spec.name)
        merged.push(spec)
      }
    }
    return merged
  }
  const allowed = new Set<string>(ORCHESTRATION_CORE_TOOL_NAMES)
  if (context?.hasOutputSchema) {
    allowed.add('tuff_session_submit_output')
  }
  if (context?.hasPendingChildQuestions) {
    allowed.add('tuff_question_answer')
  }
  if (context?.hasPendingOutgoingQuestions) {
    allowed.add('tuff_question_withdraw')
  }
  if (context?.includeArtifacts) {
    allowed.add('tuff_artifact_put')
    allowed.add('tuff_artifact_get')
  }
  if (context?.includeAdvancedSessionTools) {
    for (const toolName of ORCHESTRATION_ADVANCED_SESSION_TOOL_NAMES) {
      allowed.add(toolName)
    }
  }
  if (context?.includeCrossSessionTools || context?.includeAdvancedSessionTools) {
    for (const toolName of ORCHESTRATION_CROSS_SESSION_TOOL_NAMES) {
      allowed.add(toolName)
    }
  }
  if (context?.includeBoardTools) {
    allowed.add('tuff_board_read')
    allowed.add('tuff_board_update')
  }
  const builtInSelected = ORCHESTRATION_MCP_TOOL_SPECS.filter((spec) => allowed.has(spec.name))
  const v2Selected = selectOrchestrationV2McpToolSpecs(context)
  const domainSelected: McpToolDescriptor[] = []
  const selectedNames = new Set<string>([
    ...builtInSelected.map((spec) => spec.name),
    ...v2Selected.map((spec) => spec.name)
  ])
  for (const [domainId, specs] of Object.entries(BUILTIN_DOMAIN_MCP_TOOL_PACKS) as Array<
    [BuiltinOrchestrationDomainId, readonly McpToolDescriptor[]]
  >) {
    if (!isBuiltinDomainIncluded(domainId, context)) continue
    for (const spec of specs) {
      const registered = EXTERNAL_ORCHESTRATION_TOOLS.get(spec.name)
      if (
        registered?.registration.roleRestricted &&
        !(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
      ) {
        continue
      }
      if (!selectedNames.has(spec.name)) {
        selectedNames.add(spec.name)
        domainSelected.push(spec)
      }
    }
  }
  for (const record of EXTERNAL_ORCHESTRATION_TOOLS.values()) {
    if (selectedNames.has(record.registration.spec.name)) continue
    if (!isExternalDomainIncluded(record.domainId, context)) continue
    if (
      record.registration.roleRestricted &&
      !(context?.includeCrossSessionTools || context?.includeAdvancedSessionTools)
    ) {
      continue
    }
    selectedNames.add(record.registration.spec.name)
    domainSelected.push(record.registration.spec)
  }
  return [...builtInSelected, ...v2Selected, ...domainSelected]
}

export const ORCHESTRATION_GUIDE_RESOURCE_DESCRIPTOR: McpResourceDescriptor = {
  uri: ORCHESTRATION_GUIDE_RESOURCE_URI,
  name: 'Tuff Session Orchestration Guide',
  description: `Versioned SKILL.md contract (v${ORCHESTRATION_PROTOCOL_VERSION}) covering async delegation, reactive wakeup, monotonic permissions, whiteboard leases, artifacts, and human inbox separation.`,
  mimeType: 'text/markdown'
}

export const DEFAULT_ORCHESTRATION_GUIDE_TEXT = `# Tuff Session Orchestration Guide (v${ORCHESTRATION_PROTOCOL_VERSION})

Resource URI: \`${ORCHESTRATION_GUIDE_RESOURCE_URI}\`

## Core Invariants
1. **Scheduler Decides Executor**: Always inspect \`tuff_orch_capabilities\` and pass an explicit \`executorProfileId\` (\`default-pi\` or \`profile:cli:<kind>\`). Never assume model names select a CLI binary.
2. **Server-Derived Caller Identity & Monotonic Permissions**: Your \`callerSessionId\`, \`callerRunId\`, \`runGroupId\`, \`hopDepth\`, and \`permissionCeiling\` (\`read-only < review < workspace-write < full\`) are bound solely by your ephemeral Bearer token. Never request or target a permission level higher than your ceiling.
3. **Async Delegation + Reactive Wakeup (No Polling)**: \`tuff_task_delegate\` returns immediately with \`{ taskId, childSessionId, status }\`. End your turn and let control-plane reactive wakeup deliver results. Never poll \`tuff_task_status\` in a loop; use it only for post-wakeup verification.
4. **Human Inbox Separation**: Use \`tuff_worker_ask\` only for clarifying decisions (\`target: "human" | "parent"\`) and \`tuff_question_withdraw\` if no longer needed. High-risk \`permission_approval\` and \`budget_escalation\` items are strictly human-only via host UI.
5. **Artifacts & Whiteboard Discipline**: Store large diffs, logs, or reports with \`tuff_artifact_put\` (<= 2 MiB, automatically redacted) and share \`artifactId\` references. Coordinate parallel branches with \`tuff_board_update\` (\`claimRepoBranch\` enforces exclusive write leases).
6. **Structured Outputs**: When a task or turn specifies \`outputSchema\`, deliver the result via \`tuff_session_submit_output({ json })\` and resolve any field validation errors before finishing.
7. **Cross-Space Coordination**: Lead and peer sessions may use \`tuff_project_list\`, \`tuff_session_list\`, \`tuff_session_search\`, \`tuff_session_read\`, \`tuff_session_wait\`, and \`tuff_session_configure\`. Set \`allProjects: true\` to search every project. Search omits workers by default, and \`freshContext: true\` starts the next send with a fresh provider context.
`

/**
 * Clean control-plane bridge implemented by `SessionOrchestrationModule`
 * (and easily faked in hermetic loopback tests).
 *
 * Every method receives the server-verified {@link SessionTokenScope} first so
 * authorization and attribution never rely on untrusted tool arguments.
 */
export interface OrchestrationMcpDispatcher extends OrchestrationMcpV2Dispatcher {
  getCapabilities: (
    caller: SessionTokenScope,
    input: OrchestrationGetCapabilitiesRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationCapabilitiesSnapshot>

  delegateTask: (
    caller: SessionTokenScope,
    input: OrchestrationDelegateTaskRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationDelegateTaskResult>

  getTaskStatus: (
    caller: SessionTokenScope,
    input: OrchestrationTaskStatusRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationTaskStatusResult>

  cancelTask: (
    caller: SessionTokenScope,
    input: OrchestrationCancelTaskRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationCancelTaskResult>

  listProjects?: (
    caller: SessionTokenScope,
    signal: AbortSignal
  ) => Promise<OrchestrationListProjectsResult>

  spawnSession: (
    caller: SessionTokenScope,
    input: OrchestrationSpawnSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSpawnSessionResult>

  listSessions: (
    caller: SessionTokenScope,
    input: OrchestrationListSessionsRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationListSessionsResult>

  searchSessions?: (
    caller: SessionTokenScope,
    input: OrchestrationSearchSessionsRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSearchSessionsResult>

  readSession: (
    caller: SessionTokenScope,
    input: OrchestrationReadSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationReadSessionResult>

  sendSession: (
    caller: SessionTokenScope,
    input: OrchestrationSendSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSendSessionResult>

  waitSession?: (
    caller: SessionTokenScope,
    input: OrchestrationWaitSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWaitSessionResult>

  configureSession?: (
    caller: SessionTokenScope,
    input: OrchestrationConfigureSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationConfigureSessionResult>

  submitOutput: (
    caller: SessionTokenScope,
    input: OrchestrationSubmitOutputRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationSubmitOutputResult>

  transferSession: (
    caller: SessionTokenScope,
    input: OrchestrationTransferSessionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationTransferSessionResult>

  workerAsk: (
    caller: SessionTokenScope,
    input: OrchestrationWorkerAskRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWorkerAskResult>

  withdrawQuestion: (
    caller: SessionTokenScope,
    input: OrchestrationWithdrawInboxQuestionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWithdrawInboxQuestionResult>

  answerQuestion?: (
    caller: SessionTokenScope,
    input: OrchestrationAnswerInboxQuestionRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationAnswerInboxQuestionResult>

  readBoard: (
    caller: SessionTokenScope,
    input: OrchestrationListBoardRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationListBoardResult>

  updateBoard: (
    caller: SessionTokenScope,
    input: OrchestrationUpdateBoardRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationUpdateBoardResult>

  putArtifact: (
    caller: SessionTokenScope,
    input: OrchestrationPutArtifactRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationPutArtifactResult>

  getArtifact: (
    caller: SessionTokenScope,
    input: OrchestrationReadArtifactRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationReadArtifactResult>

  worktreeHandoff: (
    caller: SessionTokenScope,
    input: OrchestrationWorktreeHandoffRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationWorktreeHandoffResult>

  createSchedule?: (
    caller: SessionTokenScope,
    input: OrchestrationScheduleCreateRequest,
    signal: AbortSignal
  ) => Promise<OrchestrationScheduleCreateResult>

  /**
   * Optional contextual filter deciding which optional orchestration tools beyond the
   * 6 core T3 actions should be advertised on `tools/list` for `caller`.
   */
  resolveToolExposureContext?: (
    caller: SessionTokenScope
  ) => Promise<OrchestrationToolExposureContext> | OrchestrationToolExposureContext

  /**
   * Optional provider for the versioned `tuff://orchestration/guide` SKILL.md document.
   * Defaults to {@link DEFAULT_ORCHESTRATION_GUIDE_TEXT} when omitted.
   */
  getOrchestrationGuide?: (
    caller: SessionTokenScope,
    signal: AbortSignal
  ) => Promise<string> | string
}

/**
 * Truncates text so its UTF-8 byte length never exceeds `maxBytes` (default 64 KiB),
 * appending an explicit truncation notice without splitting UTF-16 surrogate pairs.
 */
export function truncateOrchestratorOutput(
  text: string,
  maxBytes: number = ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text
  }

  const notice = `\n… truncated at ${maxBytes} bytes.`
  const noticeBytes = Buffer.byteLength(notice, 'utf8')
  const budget = maxBytes - noticeBytes
  if (budget <= 0) {
    return ''
  }

  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= budget) {
      low = mid
    } else {
      high = mid - 1
    }
  }

  let end = low
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1
    }
  }

  return `${text.slice(0, end)}${notice}`
}

function invalidInput(message: string): McpCallOutcome {
  return {
    output: `${SessionOrchestrationErrorCode.InvalidInput}: ${message}`,
    isError: true
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkAllowedKeys(
  toolName: string,
  args: Record<string, unknown>,
  allowed: ReadonlySet<string>
): string | null {
  const unexpected = Object.keys(args).filter((key) => !allowed.has(key))
  if (unexpected.length > 0) {
    return `Unexpected argument(s) for ${toolName}: ${unexpected.join(', ')}`
  }
  return null
}

function readRequiredString(
  args: Record<string, unknown>,
  key: string,
  allowEmpty = false
): { value: string } | { error: string } {
  const raw = args[key]
  if (typeof raw !== 'string') {
    return { error: `"${key}" must be a string` }
  }
  if (!allowEmpty && raw.trim().length === 0) {
    return { error: `"${key}" must be a non-empty string` }
  }
  return { value: allowEmpty ? raw : raw.trim() }
}

function readOptionalString(
  args: Record<string, unknown>,
  key: string,
  allowEmpty = false
): { value: string | undefined } | { error: string } {
  if (args[key] === undefined) return { value: undefined }
  const parsed = readRequiredString(args, key, allowEmpty)
  if ('error' in parsed) return parsed
  return { value: parsed.value }
}

function readOptionalNullableString(
  args: Record<string, unknown>,
  key: string
): { value: string | null | undefined } | { error: string } {
  if (args[key] === undefined) return { value: undefined }
  if (args[key] === null) return { value: null }
  const parsed = readRequiredString(args, key, false)
  if ('error' in parsed) return { error: `"${key}" must be a non-empty string or null` }
  return { value: parsed.value }
}

function readRequiredEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly T[]
): { value: T } | { error: string } {
  const raw = args[key]
  if (typeof raw !== 'string' || !allowed.includes(raw as T)) {
    return { error: `"${key}" must be one of: ${allowed.join(', ')}` }
  }
  return { value: raw as T }
}

function readOptionalEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly T[]
): { value: T | undefined } | { error: string } {
  if (args[key] === undefined) return { value: undefined }
  return readRequiredEnum(args, key, allowed)
}

function readOptionalBoolean(
  args: Record<string, unknown>,
  key: string
): { value: boolean | undefined } | { error: string } {
  const raw = args[key]
  if (raw === undefined) return { value: undefined }
  if (typeof raw !== 'boolean') {
    return { error: `"${key}" must be a boolean` }
  }
  return { value: raw }
}

function readOptionalInteger(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max?: number
): { value: number | undefined } | { error: string } {
  const raw = args[key]
  if (raw === undefined) return { value: undefined }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min) {
    return {
      error:
        max !== undefined
          ? `"${key}" must be an integer between ${min} and ${max}`
          : `"${key}" must be an integer >= ${min}`
    }
  }
  if (max !== undefined && raw > max) {
    return { error: `"${key}" must be an integer between ${min} and ${max}` }
  }
  return { value: raw }
}

function readOptionalStringArray(
  args: Record<string, unknown>,
  key: string,
  maxItems?: number
): { value: string[] | undefined } | { error: string } {
  const raw = args[key]
  if (raw === undefined) return { value: undefined }
  if (!Array.isArray(raw)) {
    return { error: `"${key}" must be an array of strings` }
  }
  if (maxItems !== undefined && raw.length > maxItems) {
    return { error: `"${key}" may contain at most ${maxItems} entries` }
  }
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      return { error: `"${key}" must contain only non-empty strings` }
    }
    result.push(item.trim())
  }
  return { value: result }
}

function readOptionalObject(
  args: Record<string, unknown>,
  key: string
): { value: Record<string, unknown> | undefined } | { error: string } {
  const raw = args[key]
  if (raw === undefined) return { value: undefined }
  if (!isPlainRecord(raw)) {
    return { error: `"${key}" must be a JSON object` }
  }
  return { value: raw }
}

const WORKTREE_KEYS = new Set(['baseRef', 'slug'])

function readOptionalWorktreeSpec(
  args: Record<string, unknown>,
  key: string
): { value: OrchestrationWorktreeSpec | undefined } | { error: string } {
  const raw = args[key]
  if (raw === undefined) return { value: undefined }
  if (typeof raw === 'boolean') return { value: raw }
  if (!isPlainRecord(raw)) {
    return { error: `"${key}" must be a boolean or an object { baseRef?, slug? }` }
  }
  const unexpected = Object.keys(raw).filter((prop) => !WORKTREE_KEYS.has(prop))
  if (unexpected.length > 0) {
    return { error: `Unexpected property in "${key}": ${unexpected.join(', ')}` }
  }
  const baseRef = readOptionalString(raw, 'baseRef')
  if ('error' in baseRef) return baseRef
  const slug = readOptionalString(raw, 'slug')
  if ('error' in slug) return slug
  return {
    value: {
      ...(baseRef.value !== undefined ? { baseRef: baseRef.value } : {}),
      ...(slug.value !== undefined ? { slug: slug.value } : {})
    }
  }
}

function checkMonotonicCeiling(
  requested: SessionPermissionLevel | undefined,
  caller: SessionTokenScope
): McpCallOutcome | null {
  if (!requested) return null
  if (comparePermissionLevel(requested, caller.permissionCeiling) > 0) {
    return {
      output: `${SessionOrchestrationErrorCode.PermissionEscalationForbidden}: Requested permissionMode "${requested}" exceeds caller ceiling "${caller.permissionCeiling}".`,
      isError: true
    }
  }
  return null
}

function serializeOutcome(value: unknown, isError = false): McpCallOutcome {
  const text = JSON.stringify(value, null, 2) ?? 'null'
  return { output: truncateOrchestratorOutput(text), isError }
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

function alignPrefixLength(text: string, len: number): number {
  let end = Math.max(0, Math.min(text.length, len))
  if (
    end > 0 &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1
  }
  return end
}

function alignSuffixCut(text: string, cut: number): number {
  let start = Math.max(0, Math.min(text.length, cut))
  if (
    start > 0 &&
    start < text.length &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
  ) {
    start += 1
  }
  return start
}

/**
 * Budgets a paginated `tuff_session_read` JSON response under `maxBytes` (default 64 KiB)
 * BEFORE returning so the wire payload stays valid JSON with an accurate `nextCursor`
 * derived from the actual delivered slice without splitting UTF-16 surrogate pairs.
 */
function serializeReadSessionOutcome(
  result: OrchestrationReadSessionResult,
  request: OrchestrationReadSessionRequest,
  maxBytes: number = ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
): McpCallOutcome {
  const initial = JSON.stringify(result, null, 2)
  if (Buffer.byteLength(initial, 'utf8') <= maxBytes) {
    return { output: initial, isError: false }
  }

  const content = result.content
  const rawCursor = typeof request.cursor === 'string' ? request.cursor.trim() : ''
  const reqBeforeMatch = /^before:(\d+)$/.exec(rawCursor)
  const reqWindowMatch = /^window:(\d+):(\d+)$/.exec(rawCursor)
  const resBeforeMatch =
    typeof result.nextCursor === 'string' ? /^before:(\d+)$/.exec(result.nextCursor) : null
  const resWindowMatch =
    typeof result.nextCursor === 'string' ? /^window:(\d+):(\d+)$/.exec(result.nextCursor) : null

  const isBackwardMode =
    Boolean(resBeforeMatch) ||
    Boolean(reqBeforeMatch) ||
    (!rawCursor && request.beforePosition !== undefined && request.afterPosition === undefined)
  const isBoundedWindowMode =
    !isBackwardMode &&
    (Boolean(resWindowMatch) ||
      Boolean(reqWindowMatch) ||
      (request.beforePosition !== undefined &&
        (request.afterPosition !== undefined || rawCursor.length > 0)))

  const buildCandidate = (keepLen: number): { json: string; bytes: number } => {
    let trimmedContent: string
    let nextCursor: string | null

    if (isBackwardMode) {
      const cut = alignSuffixCut(content, content.length - keepLen)
      trimmedContent = content.slice(cut)
      const originalStart = resBeforeMatch
        ? Number.parseInt(resBeforeMatch[1]!, 10)
        : Math.max(
            0,
            Math.min(
              reqBeforeMatch
                ? Number.parseInt(reqBeforeMatch[1]!, 10)
                : (request.beforePosition ?? result.totalChars),
              result.totalChars
            ) - content.length
          )
      const adjustedStart = originalStart + cut
      nextCursor = adjustedStart > 0 ? `before:${adjustedStart}` : null
    } else if (isBoundedWindowMode) {
      const alignedLen = alignPrefixLength(content, keepLen)
      trimmedContent = content.slice(0, alignedLen)
      const winEnd = resWindowMatch
        ? Number.parseInt(resWindowMatch[2]!, 10)
        : reqWindowMatch
          ? Number.parseInt(reqWindowMatch[2]!, 10)
          : Math.min(result.totalChars, request.beforePosition ?? result.totalChars)
      const winStart = resWindowMatch
        ? Math.max(0, Number.parseInt(resWindowMatch[1]!, 10) - content.length)
        : Math.max(0, winEnd - content.length)
      nextCursor = `window:${winStart + alignedLen}:${winEnd}`
    } else {
      const alignedLen = alignPrefixLength(content, keepLen)
      trimmedContent = content.slice(0, alignedLen)
      const resNumericCursor =
        typeof result.nextCursor === 'string' && /^\d+$/.test(result.nextCursor)
          ? Number.parseInt(result.nextCursor, 10)
          : null
      const reqNumericCursor = /^\d+$/.test(rawCursor) ? Number.parseInt(rawCursor, 10) : null
      const startOffset =
        resNumericCursor !== null
          ? Math.max(0, resNumericCursor - content.length)
          : reqNumericCursor !== null
            ? Math.max(0, Math.min(result.totalChars, reqNumericCursor))
            : request.afterPosition !== undefined
              ? Math.max(0, Math.min(result.totalChars, request.afterPosition))
              : 0
      nextCursor = String(startOffset + alignedLen)
    }

    const candidate: OrchestrationReadSessionResult = {
      ...result,
      content: trimmedContent,
      nextCursor,
      truncated: true
    }
    const json = JSON.stringify(candidate, null, 2)
    return { json, bytes: Buffer.byteLength(json, 'utf8') }
  }

  let low = 0
  let high = content.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (buildCandidate(mid).bytes <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }

  let best = buildCandidate(low)
  while (best.bytes > maxBytes && low > 0) {
    low -= 1
    best = buildCandidate(low)
  }

  return {
    output: best.bytes <= maxBytes ? best.json : truncateOrchestratorOutput(best.json, maxBytes),
    isError: false
  }
}

function recomputeListNextCursor(
  result: OrchestrationListSessionsResult,
  keptCount: number,
  requestCursor: string | undefined
): string | null {
  const originalCount = result.sessions.length
  if (keptCount >= originalCount) {
    return result.nextCursor ?? null
  }
  const droppedCount = originalCount - keptCount
  const rawNext = typeof result.nextCursor === 'string' ? result.nextCursor.trim() : ''

  const snapshotMatch = /^sl1:([^:]+):(\d+)$/.exec(rawNext)
  if (snapshotMatch) {
    const snapshotId = snapshotMatch[1]!
    const origNextIndex = Number.parseInt(snapshotMatch[2]!, 10)
    const adjustedIndex = Math.max(0, origNextIndex - droppedCount)
    return `sl1:${snapshotId}:${adjustedIndex}`
  }

  if (/^\d+$/.test(rawNext)) {
    const origNextOffset = Number.parseInt(rawNext, 10)
    return String(Math.max(0, origNextOffset - droppedCount))
  }

  if (keptCount > 0) {
    const lastKept = result.sessions[keptCount - 1]!
    return `sk1:${lastKept.updatedAt}:${lastKept.sessionId}`
  }

  return requestCursor ?? (rawNext || null)
}

/**
 * Budgets `tuff_session_list` under `maxBytes` (default 64 KiB) while preserving valid JSON
 * and recomputing `nextCursor` from the sessions actually delivered.
 */
function serializeListSessionsOutcome(
  result: OrchestrationListSessionsResult,
  requestCursor: string | undefined,
  maxBytes: number = ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
): McpCallOutcome {
  const initial = JSON.stringify(result, null, 2)
  if (Buffer.byteLength(initial, 'utf8') <= maxBytes) {
    return { output: initial, isError: false }
  }

  // First try keeping all sessions and trimming tasks only so session pagination stays intact.
  const allSessionsOnly = JSON.stringify({ ...result, tasks: [] }, null, 2)
  if (Buffer.byteLength(allSessionsOnly, 'utf8') <= maxBytes) {
    let low = 0
    let high = result.tasks.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      const json = JSON.stringify({ ...result, tasks: result.tasks.slice(0, mid) }, null, 2)
      if (Buffer.byteLength(json, 'utf8') <= maxBytes) {
        low = mid
      } else {
        high = mid - 1
      }
    }
    return {
      output: JSON.stringify({ ...result, tasks: result.tasks.slice(0, low) }, null, 2),
      isError: false
    }
  }

  const buildSessionCandidate = (keptCount: number): { json: string; bytes: number } => {
    const candidate: OrchestrationListSessionsResult = {
      ...result,
      sessions: result.sessions.slice(0, keptCount),
      tasks: [],
      nextCursor: recomputeListNextCursor(result, keptCount, requestCursor)
    }
    const json = JSON.stringify(candidate, null, 2)
    return { json, bytes: Buffer.byteLength(json, 'utf8') }
  }

  let low = 0
  let high = result.sessions.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (buildSessionCandidate(mid).bytes <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }

  let best = buildSessionCandidate(low)
  while (best.bytes > maxBytes && low > 0) {
    low -= 1
    best = buildSessionCandidate(low)
  }

  return {
    output: best.bytes <= maxBytes ? best.json : truncateOrchestratorOutput(best.json, maxBytes),
    isError: false
  }
}

/**
 * Budgets `tuff_session_search` under `maxBytes` (default 64 KiB) while preserving valid JSON
 * and marking `truncated: true` when matches must be trimmed.
 */
function serializeSearchSessionsOutcome(
  result: OrchestrationSearchSessionsResult,
  maxBytes: number = ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
): McpCallOutcome {
  const initial = JSON.stringify(result, null, 2)
  if (Buffer.byteLength(initial, 'utf8') <= maxBytes) {
    return { output: initial, isError: false }
  }

  const buildCandidate = (keptCount: number): { json: string; bytes: number } => {
    const candidate: OrchestrationSearchSessionsResult = {
      ...result,
      sessions: result.sessions.slice(0, keptCount),
      truncated: true
    }
    const json = JSON.stringify(candidate, null, 2)
    return { json, bytes: Buffer.byteLength(json, 'utf8') }
  }

  let low = 0
  let high = result.sessions.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (buildCandidate(mid).bytes <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }

  let best = buildCandidate(low)
  while (best.bytes > maxBytes && low > 0) {
    low -= 1
    best = buildCandidate(low)
  }

  return {
    output: best.bytes <= maxBytes ? best.json : truncateOrchestratorOutput(best.json, maxBytes),
    isError: false
  }
}

function formatDispatcherError(toolName: string, error: unknown): McpCallOutcome {
  if (error && typeof error === 'object') {
    const rawCode = (error as { code?: unknown }).code
    const rawMessage = (error as { message?: unknown }).message
    if (typeof rawCode === 'string' && STABLE_ERROR_CODE_PATTERN.test(rawCode)) {
      const message =
        typeof rawMessage === 'string' && rawMessage.trim().length > 0
          ? rawMessage.trim()
          : `${toolName} failed`
      return {
        output: truncateOrchestratorOutput(`${rawCode}: ${message}`),
        isError: true
      }
    }
  }
  return {
    output: `ORCHESTRATION_TOOL_FAILED: ${toolName} failed to run.`,
    isError: true
  }
}

const CAPABILITIES_KEYS = new Set(['environmentId', 'search', 'includeFullCatalog'])
const TASK_DELEGATE_KEYS = new Set([
  'objective',
  'executorProfileId',
  'model',
  'worktree',
  'workspaceStrategy',
  'dependsOn',
  'outputSchema',
  'permissionMode',
  'environmentId',
  'clientRequestId',
  'mode',
  'timeoutMs',
  'role',
  'interactionMode',
  'providerOptions',
  'providerInstanceId',
  'attachments',
  'verificationPolicy',
  'recoveryPolicy'
])
const TASK_STATUS_KEYS = new Set(['taskId'])
const TASK_CANCEL_KEYS = new Set(['taskId', 'reason'])
const PROJECT_LIST_KEYS = new Set<string>()
const SESSION_SPAWN_KEYS = new Set([
  'title',
  'executorProfileId',
  'model',
  'cwd',
  'projectId',
  'role',
  'worktree',
  'workspaceStrategy',
  'scratch',
  'interactionMode',
  'providerOptions',
  'providerInstanceId',
  'attachments',
  'initialPrompt',
  'permissionMode',
  'environmentId',
  'clientRequestId'
])
const SESSION_LIST_KEYS = new Set([
  'projectId',
  'allProjects',
  'titleContains',
  'includeSubagents',
  'cursor',
  'status',
  'role',
  'environmentId',
  'settled',
  'snoozed',
  'includeArchived',
  'limit'
])
const SESSION_SEARCH_KEYS = new Set([
  'query',
  'projectId',
  'allProjects',
  'includeSubagents',
  'limit'
])
const SESSION_READ_KEYS = new Set([
  'sessionId',
  'view',
  'cursor',
  'newestFirst',
  'beforePosition',
  'afterPosition',
  'maxChars'
])
const SESSION_SEND_KEYS = new Set([
  'sessionId',
  'message',
  'mode',
  'outputSchema',
  'freshContext',
  'attachments',
  'clientRequestId'
])
const SESSION_WAIT_KEYS = new Set([
  'sessionId',
  'runId',
  'timeoutMs',
  'untilOutput',
  'untilDelegatedWorkSettled'
])
const SESSION_CONFIGURE_KEYS = new Set([
  'sessionId',
  'executorProfileId',
  'model',
  'reasoningEffort',
  'interactionMode',
  'providerOptions',
  'providerInstanceId'
])
const SESSION_SUBMIT_OUTPUT_KEYS = new Set(['json'])
const SESSION_TRANSFER_KEYS = new Set([
  'action',
  'sourceSessionId',
  'targetSessionId',
  'checkpointSeq',
  'sourcePoint',
  'title',
  'summary',
  'artifactIds'
])
const WORKER_ASK_KEYS = new Set(['question', 'options', 'multiple', 'target', 'blocking'])
const QUESTION_WITHDRAW_KEYS = new Set(['inboxItemId', 'reason'])
const QUESTION_ANSWER_KEYS = new Set(['inboxItemId', 'selectedOptions', 'text'])
const BOARD_READ_KEYS = new Set(['scopeId', 'status'])
const BOARD_UPDATE_KEYS = new Set([
  'scopeId',
  'key',
  'status',
  'summary',
  'claimRepoBranch',
  'unblocks',
  'artifactIds'
])
const ARTIFACT_PUT_KEYS = new Set(['kind', 'title', 'content', 'taskId', 'ttlMs'])
const ARTIFACT_GET_KEYS = new Set(['artifactId', 'offset', 'maxChars'])
const WORKTREE_HANDOFF_KEYS = new Set([
  'slug',
  'baseRef',
  'continuationPrompt',
  'startFromOrigin',
  'runSetupScript'
])

/**
 * Validates arguments strictly against the tool's schema (rejecting any unknown
 * or spoofed caller identity fields), enforces pre-dispatch security guards,
 * invokes the bound {@link OrchestrationMcpDispatcher} with the server-verified
 * {@link SessionTokenScope}, and bounds the output to 64 KiB.
 */
export async function executeOrchestrationMcpTool(
  name: string,
  args: Record<string, unknown>,
  caller: SessionTokenScope,
  dispatcher: OrchestrationMcpDispatcher,
  signal: AbortSignal
): Promise<McpCallOutcome> {
  if (!isOrchestrationMcpTool(name)) {
    return { output: `Unknown tool: ${name}`, isError: true }
  }

  const externalRecord = EXTERNAL_ORCHESTRATION_TOOLS.get(name)
  const builtinDomainId = BUILTIN_DOMAIN_TOOL_TO_DOMAIN_ID.get(name)
  const needsRoleOrDomainCheck =
    ROLE_RESTRICTED_TOOL_NAME_SET.has(name) ||
    isOrchestrationV2ToolRoleRestricted(name) ||
    builtinDomainId !== undefined ||
    externalRecord !== undefined

  // Enforce the exact same role- and domain-based exposure policy on `tools/call` as on `tools/list`
  // so restricted tokens cannot bypass `tools/list` filtering and directly invoke gated tools.
  if (needsRoleOrDomainCheck) {
    let exposure: OrchestrationToolExposureContext | undefined
    if (dispatcher.resolveToolExposureContext) {
      try {
        exposure = await dispatcher.resolveToolExposureContext(caller)
      } catch (resolveError) {
        exposure = undefined
        if (resolveError instanceof Error && resolveError.name === 'AbortError') {
          return formatDispatcherError(name, resolveError)
        }
      }
    }
    if (!isOrchestrationToolAuthorizedForContext(name, exposure)) {
      return {
        output: `${SessionOrchestrationErrorCode.UnauthorizedCaller}: Tool "${name}" is not authorized for this caller's exposure context.`,
        isError: true
      }
    }
  }

  if (externalRecord) {
    try {
      const outcome = await externalRecord.registration.execute(args, caller, signal)
      return {
        output: truncateOrchestratorOutput(outcome.output),
        isError: outcome.isError
      }
    } catch (error) {
      return formatDispatcherError(name, error)
    }
  }

  if (builtinDomainId) {
    return {
      isError: true,
      output: JSON.stringify({
        error: SessionOrchestrationErrorCode.Disabled,
        domainId: builtinDomainId,
        message: `Domain MCP tool "${name}" (${builtinDomainId}) has no live runtime dispatcher bound yet.`
      })
    }
  }

  try {
    const v2Outcome = await executeOrchestrationV2McpTool(
      name,
      args,
      caller,
      dispatcher,
      signal,
      serializeOutcome
    )
    if (v2Outcome) {
      return v2Outcome
    }

    switch (name) {
      case 'tuff_orch_capabilities': {
        const keyError = checkAllowedKeys(name, args, CAPABILITIES_KEYS)
        if (keyError) return invalidInput(keyError)
        const environmentId = readOptionalString(args, 'environmentId')
        if ('error' in environmentId) return invalidInput(environmentId.error)
        const search = readOptionalString(args, 'search')
        if ('error' in search) return invalidInput(search.error)
        const includeFullCatalog = readOptionalBoolean(args, 'includeFullCatalog')
        if ('error' in includeFullCatalog) return invalidInput(includeFullCatalog.error)
        const result = await dispatcher.getCapabilities(
          caller,
          {
            environmentId: environmentId.value ?? caller.environmentId,
            ...(search.value !== undefined ? { search: search.value } : {}),
            ...(includeFullCatalog.value !== undefined
              ? { includeFullCatalog: includeFullCatalog.value }
              : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_task_delegate': {
        const keyError = checkAllowedKeys(name, args, TASK_DELEGATE_KEYS)
        if (keyError) return invalidInput(keyError)
        const objective = readRequiredString(args, 'objective')
        if ('error' in objective) return invalidInput(objective.error)
        const executorProfileId = readRequiredString(args, 'executorProfileId')
        if ('error' in executorProfileId) return invalidInput(executorProfileId.error)
        const model = readOptionalString(args, 'model')
        if ('error' in model) return invalidInput(model.error)
        const worktree = readOptionalWorktreeSpec(args, 'worktree')
        if ('error' in worktree) return invalidInput(worktree.error)
        const dependsOn = readOptionalStringArray(args, 'dependsOn')
        if ('error' in dependsOn) return invalidInput(dependsOn.error)
        const outputSchema = readOptionalObject(args, 'outputSchema')
        if ('error' in outputSchema) return invalidInput(outputSchema.error)
        const permissionMode = readOptionalEnum<SessionPermissionLevel>(
          args,
          'permissionMode',
          SESSION_PERMISSION_LEVELS
        )
        if ('error' in permissionMode) return invalidInput(permissionMode.error)
        const ceilingFailure = checkMonotonicCeiling(permissionMode.value, caller)
        if (ceilingFailure) return ceilingFailure
        const environmentId = readOptionalString(args, 'environmentId')
        if ('error' in environmentId) return invalidInput(environmentId.error)
        const clientRequestId = readOptionalString(args, 'clientRequestId')
        if ('error' in clientRequestId) return invalidInput(clientRequestId.error)
        const mode = readOptionalEnum(args, 'mode', ['async', 'wait'] as const)
        if ('error' in mode) return invalidInput(mode.error)
        const timeoutMs = readOptionalInteger(args, 'timeoutMs', 100, 45000)
        if ('error' in timeoutMs) return invalidInput(timeoutMs.error)
        const role = readOptionalEnum(args, 'role', [
          'implementation',
          'research',
          'review',
          'design',
          'test',
          'general'
        ] as const)
        if ('error' in role) return invalidInput(role.error)
        const workspaceStrategy = readOptionalObject(args, 'workspaceStrategy')
        if ('error' in workspaceStrategy) return invalidInput(workspaceStrategy.error)
        const interactionMode = readOptionalEnum(args, 'interactionMode', [
          'default',
          'plan'
        ] as const)
        if ('error' in interactionMode) return invalidInput(interactionMode.error)
        const providerOptions = readOptionalObject(args, 'providerOptions')
        if ('error' in providerOptions) return invalidInput(providerOptions.error)
        const providerInstanceId = readOptionalString(args, 'providerInstanceId')
        if ('error' in providerInstanceId) return invalidInput(providerInstanceId.error)
        const verificationPolicy = readOptionalObject(args, 'verificationPolicy')
        if ('error' in verificationPolicy) return invalidInput(verificationPolicy.error)
        const recoveryPolicy = readOptionalEnum(args, 'recoveryPolicy', [
          'fail_closed',
          'auto_replay_once'
        ] as const)
        if ('error' in recoveryPolicy) return invalidInput(recoveryPolicy.error)

        const result = await dispatcher.delegateTask(
          caller,
          {
            objective: objective.value,
            executorProfileId: executorProfileId.value,
            ...(model.value !== undefined ? { model: model.value } : {}),
            ...(worktree.value !== undefined ? { worktree: worktree.value } : {}),
            ...(workspaceStrategy.value !== undefined
              ? {
                  workspaceStrategy:
                    workspaceStrategy.value as unknown as OrchestrationDelegateTaskRequest['workspaceStrategy']
                }
              : {}),
            ...(dependsOn.value !== undefined ? { dependsOn: dependsOn.value } : {}),
            ...(outputSchema.value !== undefined ? { outputSchema: outputSchema.value } : {}),
            ...(permissionMode.value !== undefined ? { permissionMode: permissionMode.value } : {}),
            environmentId: environmentId.value ?? caller.environmentId,
            ...(clientRequestId.value !== undefined
              ? { clientRequestId: clientRequestId.value }
              : {}),
            ...(mode.value !== undefined ? { mode: mode.value } : {}),
            ...(timeoutMs.value !== undefined ? { timeoutMs: timeoutMs.value } : {}),
            ...(role.value !== undefined ? { role: role.value } : {}),
            ...(interactionMode.value !== undefined
              ? { interactionMode: interactionMode.value }
              : {}),
            ...(providerOptions.value !== undefined
              ? { providerOptions: providerOptions.value }
              : {}),
            ...(providerInstanceId.value !== undefined
              ? { providerInstanceId: providerInstanceId.value }
              : {}),
            ...(Array.isArray(args.attachments)
              ? {
                  attachments:
                    args.attachments as unknown as OrchestrationDelegateTaskRequest['attachments']
                }
              : {}),
            ...(verificationPolicy.value !== undefined
              ? {
                  verificationPolicy:
                    verificationPolicy.value as unknown as OrchestrationDelegateTaskRequest['verificationPolicy']
                }
              : {}),
            ...(recoveryPolicy.value !== undefined ? { recoveryPolicy: recoveryPolicy.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_task_status': {
        const keyError = checkAllowedKeys(name, args, TASK_STATUS_KEYS)
        if (keyError) return invalidInput(keyError)
        const taskId = readRequiredString(args, 'taskId')
        if ('error' in taskId) return invalidInput(taskId.error)
        const result = await dispatcher.getTaskStatus(caller, { taskId: taskId.value }, signal)
        return serializeOutcome(result)
      }

      case 'tuff_task_cancel': {
        const keyError = checkAllowedKeys(name, args, TASK_CANCEL_KEYS)
        if (keyError) return invalidInput(keyError)
        const taskId = readRequiredString(args, 'taskId')
        if ('error' in taskId) return invalidInput(taskId.error)
        const reason = readOptionalString(args, 'reason')
        if ('error' in reason) return invalidInput(reason.error)
        const result = await dispatcher.cancelTask(
          caller,
          {
            taskId: taskId.value,
            ...(reason.value !== undefined ? { reason: reason.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_session_spawn': {
        const keyError = checkAllowedKeys(name, args, SESSION_SPAWN_KEYS)
        if (keyError) return invalidInput(keyError)
        const title = readRequiredString(args, 'title')
        if ('error' in title) return invalidInput(title.error)
        const executorProfileId = readRequiredString(args, 'executorProfileId')
        if ('error' in executorProfileId) return invalidInput(executorProfileId.error)
        const model = readOptionalString(args, 'model')
        if ('error' in model) return invalidInput(model.error)
        const cwd = readOptionalString(args, 'cwd')
        if ('error' in cwd) return invalidInput(cwd.error)
        const projectId = readOptionalString(args, 'projectId')
        if ('error' in projectId) return invalidInput(projectId.error)
        const role = readOptionalEnum<(typeof SPAWNABLE_ROLES)[number]>(
          args,
          'role',
          SPAWNABLE_ROLES
        )
        if ('error' in role) return invalidInput(role.error)
        const worktree = readOptionalWorktreeSpec(args, 'worktree')
        if ('error' in worktree) return invalidInput(worktree.error)
        const initialPrompt = readOptionalString(args, 'initialPrompt')
        if ('error' in initialPrompt) return invalidInput(initialPrompt.error)
        const permissionMode = readOptionalEnum<SessionPermissionLevel>(
          args,
          'permissionMode',
          SESSION_PERMISSION_LEVELS
        )
        if ('error' in permissionMode) return invalidInput(permissionMode.error)
        const ceilingFailure = checkMonotonicCeiling(permissionMode.value, caller)
        if (ceilingFailure) return ceilingFailure
        const environmentId = readOptionalString(args, 'environmentId')
        if ('error' in environmentId) return invalidInput(environmentId.error)
        const clientRequestId = readOptionalString(args, 'clientRequestId')
        if ('error' in clientRequestId) return invalidInput(clientRequestId.error)
        const scratch = readOptionalBoolean(args, 'scratch')
        if ('error' in scratch) return invalidInput(scratch.error)
        const workspaceStrategy = readOptionalObject(args, 'workspaceStrategy')
        if ('error' in workspaceStrategy) return invalidInput(workspaceStrategy.error)
        const interactionMode = readOptionalEnum(args, 'interactionMode', [
          'default',
          'plan'
        ] as const)
        if ('error' in interactionMode) return invalidInput(interactionMode.error)
        const providerOptions = readOptionalObject(args, 'providerOptions')
        if ('error' in providerOptions) return invalidInput(providerOptions.error)
        const providerInstanceId = readOptionalString(args, 'providerInstanceId')
        if ('error' in providerInstanceId) return invalidInput(providerInstanceId.error)

        const result = await dispatcher.spawnSession(
          caller,
          {
            title: title.value,
            executorProfileId: executorProfileId.value,
            parentSessionId: caller.callerSessionId,
            rootRunGroupId: caller.runGroupId,
            ...(model.value !== undefined ? { model: model.value } : {}),
            ...(cwd.value !== undefined ? { cwd: cwd.value } : {}),
            ...(projectId.value !== undefined ? { projectId: projectId.value } : {}),
            ...(role.value !== undefined ? { role: role.value } : {}),
            ...(worktree.value !== undefined ? { worktree: worktree.value } : {}),
            ...(workspaceStrategy.value !== undefined
              ? {
                  workspaceStrategy:
                    workspaceStrategy.value as unknown as OrchestrationSpawnSessionRequest['workspaceStrategy']
                }
              : {}),
            ...(scratch.value !== undefined ? { scratch: scratch.value } : {}),
            ...(interactionMode.value !== undefined
              ? { interactionMode: interactionMode.value }
              : {}),
            ...(providerOptions.value !== undefined
              ? { providerOptions: providerOptions.value }
              : {}),
            ...(providerInstanceId.value !== undefined
              ? { providerInstanceId: providerInstanceId.value }
              : {}),
            ...(Array.isArray(args.attachments)
              ? {
                  attachments:
                    args.attachments as unknown as OrchestrationSpawnSessionRequest['attachments']
                }
              : {}),
            ...(initialPrompt.value !== undefined ? { initialPrompt: initialPrompt.value } : {}),
            ...(permissionMode.value !== undefined ? { permissionMode: permissionMode.value } : {}),
            environmentId: environmentId.value ?? caller.environmentId,
            ...(clientRequestId.value !== undefined
              ? { clientRequestId: clientRequestId.value }
              : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_project_list': {
        const keyError = checkAllowedKeys(name, args, PROJECT_LIST_KEYS)
        if (keyError) return invalidInput(keyError)
        if (!dispatcher.listProjects) return invalidInput('tuff_project_list is unavailable')
        return serializeOutcome(await dispatcher.listProjects(caller, signal))
      }

      case 'tuff_session_list': {
        const keyError = checkAllowedKeys(name, args, SESSION_LIST_KEYS)
        if (keyError) return invalidInput(keyError)
        const projectId = readOptionalNullableString(args, 'projectId')
        if ('error' in projectId) return invalidInput(projectId.error)
        const allProjects = readOptionalBoolean(args, 'allProjects')
        if ('error' in allProjects) return invalidInput(allProjects.error)
        const titleContains = readOptionalString(args, 'titleContains')
        if ('error' in titleContains) return invalidInput(titleContains.error)
        const includeSubagents = readOptionalBoolean(args, 'includeSubagents')
        if ('error' in includeSubagents) return invalidInput(includeSubagents.error)
        const cursor = readOptionalString(args, 'cursor')
        if ('error' in cursor) return invalidInput(cursor.error)
        const status = readOptionalEnum<OrchestrationSessionState>(
          args,
          'status',
          ORCHESTRATION_SESSION_STATES
        )
        if ('error' in status) return invalidInput(status.error)
        const role = readOptionalEnum<OrchestrationSessionRole>(
          args,
          'role',
          ORCHESTRATION_SESSION_ROLES
        )
        if ('error' in role) return invalidInput(role.error)
        const environmentId = readOptionalString(args, 'environmentId')
        if ('error' in environmentId) return invalidInput(environmentId.error)
        const limit = readOptionalInteger(args, 'limit', 1, 100)
        if ('error' in limit) return invalidInput(limit.error)
        const includeArchived = readOptionalBoolean(args, 'includeArchived')
        if ('error' in includeArchived) return invalidInput(includeArchived.error)
        const settled =
          args.settled === undefined
            ? undefined
            : typeof args.settled === 'boolean' || args.settled === 'all'
              ? args.settled
              : null
        if (settled === null) return invalidInput('"settled" must be a boolean or "all"')
        const snoozed =
          args.snoozed === undefined
            ? undefined
            : typeof args.snoozed === 'boolean' || args.snoozed === 'all'
              ? args.snoozed
              : null
        if (snoozed === null) return invalidInput('"snoozed" must be a boolean or "all"')

        const result = await dispatcher.listSessions(
          caller,
          {
            ...(projectId.value !== undefined ? { projectId: projectId.value } : {}),
            ...(allProjects.value !== undefined ? { allProjects: allProjects.value } : {}),
            ...(titleContains.value !== undefined ? { titleContains: titleContains.value } : {}),
            ...(includeSubagents.value !== undefined
              ? { includeSubagents: includeSubagents.value }
              : {}),
            ...(cursor.value !== undefined ? { cursor: cursor.value } : {}),
            ...(status.value !== undefined ? { status: status.value } : {}),
            ...(role.value !== undefined ? { role: role.value } : {}),
            ...(environmentId.value !== undefined ? { environmentId: environmentId.value } : {}),
            ...(settled !== undefined ? { settled } : {}),
            ...(snoozed !== undefined ? { snoozed } : {}),
            ...(includeArchived.value !== undefined
              ? { includeArchived: includeArchived.value }
              : {}),
            ...(limit.value !== undefined ? { limit: limit.value } : {})
          },
          signal
        )
        return serializeListSessionsOutcome(result, cursor.value)
      }

      case 'tuff_session_search': {
        const keyError = checkAllowedKeys(name, args, SESSION_SEARCH_KEYS)
        if (keyError) return invalidInput(keyError)
        const query = readRequiredString(args, 'query')
        if ('error' in query) return invalidInput(query.error)
        const projectId = readOptionalNullableString(args, 'projectId')
        if ('error' in projectId) return invalidInput(projectId.error)
        const allProjects = readOptionalBoolean(args, 'allProjects')
        if ('error' in allProjects) return invalidInput(allProjects.error)
        const includeSubagents = readOptionalBoolean(args, 'includeSubagents')
        if ('error' in includeSubagents) return invalidInput(includeSubagents.error)
        const limit = readOptionalInteger(args, 'limit', 1, 50)
        if ('error' in limit) return invalidInput(limit.error)
        if (!dispatcher.searchSessions) return invalidInput('tuff_session_search is unavailable')
        return serializeSearchSessionsOutcome(
          await dispatcher.searchSessions(
            caller,
            {
              query: query.value,
              ...(projectId.value !== undefined ? { projectId: projectId.value } : {}),
              ...(allProjects.value !== undefined ? { allProjects: allProjects.value } : {}),
              ...(includeSubagents.value !== undefined
                ? { includeSubagents: includeSubagents.value }
                : {}),
              ...(limit.value !== undefined ? { limit: limit.value } : {})
            },
            signal
          )
        )
      }

      case 'tuff_session_read': {
        const keyError = checkAllowedKeys(name, args, SESSION_READ_KEYS)
        if (keyError) return invalidInput(keyError)
        const sessionId = readRequiredString(args, 'sessionId')
        if ('error' in sessionId) return invalidInput(sessionId.error)
        const view = readOptionalEnum<(typeof SESSION_READ_VIEWS)[number]>(
          args,
          'view',
          SESSION_READ_VIEWS
        )
        if ('error' in view) return invalidInput(view.error)
        const cursor = readOptionalString(args, 'cursor')
        if ('error' in cursor) return invalidInput(cursor.error)
        const newestFirst = readOptionalBoolean(args, 'newestFirst')
        if ('error' in newestFirst) return invalidInput(newestFirst.error)
        const beforePosition = readOptionalInteger(args, 'beforePosition', 0)
        if ('error' in beforePosition) return invalidInput(beforePosition.error)
        const afterPosition = readOptionalInteger(args, 'afterPosition', 0)
        if ('error' in afterPosition) return invalidInput(afterPosition.error)
        const maxChars = readOptionalInteger(
          args,
          'maxChars',
          1,
          ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
        )
        if ('error' in maxChars) return invalidInput(maxChars.error)

        const readRequest: OrchestrationReadSessionRequest = {
          sessionId: sessionId.value,
          ...(view.value !== undefined ? { view: view.value } : {}),
          ...(cursor.value !== undefined ? { cursor: cursor.value } : {}),
          ...(newestFirst.value !== undefined ? { newestFirst: newestFirst.value } : {}),
          ...(beforePosition.value !== undefined ? { beforePosition: beforePosition.value } : {}),
          ...(afterPosition.value !== undefined ? { afterPosition: afterPosition.value } : {}),
          ...(maxChars.value !== undefined ? { maxChars: maxChars.value } : {})
        }
        const result = await dispatcher.readSession(caller, readRequest, signal)
        return serializeReadSessionOutcome(result, readRequest)
      }

      case 'tuff_session_send': {
        const keyError = checkAllowedKeys(name, args, SESSION_SEND_KEYS)
        if (keyError) return invalidInput(keyError)
        const sessionId = readRequiredString(args, 'sessionId')
        if ('error' in sessionId) return invalidInput(sessionId.error)
        const message = readRequiredString(args, 'message')
        if ('error' in message) return invalidInput(message.error)
        const mode = readOptionalEnum<OrchestrationSendMode>(args, 'mode', ORCHESTRATION_SEND_MODES)
        if ('error' in mode) return invalidInput(mode.error)
        const outputSchema = readOptionalObject(args, 'outputSchema')
        if ('error' in outputSchema) return invalidInput(outputSchema.error)
        const freshContext = readOptionalBoolean(args, 'freshContext')
        if ('error' in freshContext) return invalidInput(freshContext.error)
        const clientRequestId = readOptionalString(args, 'clientRequestId')
        if ('error' in clientRequestId) return invalidInput(clientRequestId.error)

        const result = await dispatcher.sendSession(
          caller,
          {
            sessionId: sessionId.value,
            message: message.value,
            ...(mode.value !== undefined ? { mode: mode.value } : {}),
            ...(outputSchema.value !== undefined ? { outputSchema: outputSchema.value } : {}),
            ...(freshContext.value !== undefined ? { freshContext: freshContext.value } : {}),
            ...(Array.isArray(args.attachments)
              ? {
                  attachments:
                    args.attachments as unknown as OrchestrationSendSessionRequest['attachments']
                }
              : {}),
            ...(clientRequestId.value !== undefined
              ? { clientRequestId: clientRequestId.value }
              : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_session_wait': {
        const keyError = checkAllowedKeys(name, args, SESSION_WAIT_KEYS)
        if (keyError) return invalidInput(keyError)
        const sessionId = readRequiredString(args, 'sessionId')
        if ('error' in sessionId) return invalidInput(sessionId.error)
        const runId = readOptionalString(args, 'runId')
        if ('error' in runId) return invalidInput(runId.error)
        const timeoutMs = readOptionalInteger(args, 'timeoutMs', 0, 45000)
        if ('error' in timeoutMs) return invalidInput(timeoutMs.error)
        const untilOutput = readOptionalBoolean(args, 'untilOutput')
        if ('error' in untilOutput) return invalidInput(untilOutput.error)
        const untilDelegatedWorkSettled = readOptionalBoolean(args, 'untilDelegatedWorkSettled')
        if ('error' in untilDelegatedWorkSettled) {
          return invalidInput(untilDelegatedWorkSettled.error)
        }
        if (!dispatcher.waitSession) return invalidInput('tuff_session_wait is unavailable')
        return serializeOutcome(
          await dispatcher.waitSession(
            caller,
            {
              sessionId: sessionId.value,
              ...(runId.value !== undefined ? { runId: runId.value } : {}),
              ...(timeoutMs.value !== undefined ? { timeoutMs: timeoutMs.value } : {}),
              ...(untilOutput.value !== undefined ? { untilOutput: untilOutput.value } : {}),
              ...(untilDelegatedWorkSettled.value !== undefined
                ? { untilDelegatedWorkSettled: untilDelegatedWorkSettled.value }
                : {})
            },
            signal
          )
        )
      }

      case 'tuff_session_configure': {
        const keyError = checkAllowedKeys(name, args, SESSION_CONFIGURE_KEYS)
        if (keyError) return invalidInput(keyError)
        const sessionId = readOptionalString(args, 'sessionId')
        if ('error' in sessionId) return invalidInput(sessionId.error)
        const executorProfileId = readOptionalString(args, 'executorProfileId')
        if ('error' in executorProfileId) return invalidInput(executorProfileId.error)
        const model = readOptionalNullableString(args, 'model')
        if ('error' in model) return invalidInput(model.error)
        const reasoningEffort = readOptionalEnum(args, 'reasoningEffort', REASONING_EFFORTS)
        if ('error' in reasoningEffort) return invalidInput(reasoningEffort.error)
        const interactionMode = readOptionalEnum(args, 'interactionMode', [
          'default',
          'plan'
        ] as const)
        if ('error' in interactionMode) return invalidInput(interactionMode.error)
        const providerOptions = readOptionalObject(args, 'providerOptions')
        if ('error' in providerOptions) return invalidInput(providerOptions.error)
        const providerInstanceId = readOptionalNullableString(args, 'providerInstanceId')
        if ('error' in providerInstanceId) return invalidInput(providerInstanceId.error)
        if (!dispatcher.configureSession)
          return invalidInput('tuff_session_configure is unavailable')
        return serializeOutcome(
          await dispatcher.configureSession(
            caller,
            {
              ...(sessionId.value !== undefined ? { sessionId: sessionId.value } : {}),
              ...(executorProfileId.value !== undefined
                ? { executorProfileId: executorProfileId.value }
                : {}),
              ...(model.value !== undefined ? { model: model.value } : {}),
              ...(reasoningEffort.value !== undefined
                ? { reasoningEffort: reasoningEffort.value }
                : {}),
              ...(interactionMode.value !== undefined
                ? { interactionMode: interactionMode.value }
                : {}),
              ...(providerOptions.value !== undefined
                ? { providerOptions: providerOptions.value }
                : {}),
              ...(providerInstanceId.value !== undefined
                ? { providerInstanceId: providerInstanceId.value }
                : {})
            },
            signal
          )
        )
      }

      case 'tuff_session_submit_output': {
        const keyError = checkAllowedKeys(name, args, SESSION_SUBMIT_OUTPUT_KEYS)
        if (keyError) return invalidInput(keyError)
        if (!Object.hasOwn(args, 'json') || args.json === undefined) {
          return invalidInput('"json" is required')
        }
        const result = await dispatcher.submitOutput(caller, { json: args.json }, signal)
        return serializeOutcome(result, result.accepted === false)
      }

      case 'tuff_session_transfer': {
        const keyError = checkAllowedKeys(name, args, SESSION_TRANSFER_KEYS)
        if (keyError) return invalidInput(keyError)
        const action = readRequiredEnum<OrchestrationTransferAction>(
          args,
          'action',
          ORCHESTRATION_TRANSFER_ACTIONS
        )
        if ('error' in action) return invalidInput(action.error)
        const sourceSessionId = readOptionalString(args, 'sourceSessionId')
        if ('error' in sourceSessionId) return invalidInput(sourceSessionId.error)
        if (action.value !== 'status' && !sourceSessionId.value) {
          return invalidInput('"sourceSessionId" must be a non-empty string')
        }
        const targetSessionId = readOptionalString(args, 'targetSessionId')
        if ('error' in targetSessionId) return invalidInput(targetSessionId.error)
        if (action.value === 'merge_back' && !targetSessionId.value) {
          return invalidInput('"targetSessionId" is required when action is "merge_back"')
        }
        const checkpointSeq = readOptionalInteger(args, 'checkpointSeq', 0)
        if ('error' in checkpointSeq) return invalidInput(checkpointSeq.error)
        const sourcePoint = readOptionalObject(args, 'sourcePoint')
        if ('error' in sourcePoint) return invalidInput(sourcePoint.error)
        const title = readOptionalString(args, 'title')
        if ('error' in title) return invalidInput(title.error)
        const summary = readOptionalString(args, 'summary')
        if ('error' in summary) return invalidInput(summary.error)
        const artifactIds = readOptionalStringArray(args, 'artifactIds')
        if ('error' in artifactIds) return invalidInput(artifactIds.error)

        const result = await dispatcher.transferSession(
          caller,
          {
            action: action.value,
            ...(sourceSessionId.value !== undefined
              ? { sourceSessionId: sourceSessionId.value }
              : {}),
            ...(targetSessionId.value !== undefined
              ? { targetSessionId: targetSessionId.value }
              : {}),
            ...(checkpointSeq.value !== undefined ? { checkpointSeq: checkpointSeq.value } : {}),
            ...(sourcePoint.value !== undefined
              ? {
                  sourcePoint:
                    sourcePoint.value as unknown as OrchestrationTransferSessionRequest['sourcePoint']
                }
              : {}),
            ...(title.value !== undefined ? { title: title.value } : {}),
            ...(summary.value !== undefined ? { summary: summary.value } : {}),
            ...(artifactIds.value !== undefined ? { artifactIds: artifactIds.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_worker_ask': {
        const keyError = checkAllowedKeys(name, args, WORKER_ASK_KEYS)
        if (keyError) return invalidInput(keyError)
        const question = readRequiredString(args, 'question')
        if ('error' in question) return invalidInput(question.error)
        const options = readOptionalStringArray(args, 'options', 20)
        if ('error' in options) return invalidInput(options.error)
        const multiple = readOptionalBoolean(args, 'multiple')
        if ('error' in multiple) return invalidInput(multiple.error)
        const target = readRequiredEnum<(typeof WORKER_ASK_TARGETS)[number]>(
          args,
          'target',
          WORKER_ASK_TARGETS
        )
        if ('error' in target) return invalidInput(target.error)
        const blocking = readOptionalBoolean(args, 'blocking')
        if ('error' in blocking) return invalidInput(blocking.error)

        const result = await dispatcher.workerAsk(
          caller,
          {
            question: question.value,
            target: target.value,
            ...(options.value !== undefined ? { options: options.value } : {}),
            ...(multiple.value !== undefined ? { multiple: multiple.value } : {}),
            ...(blocking.value !== undefined ? { blocking: blocking.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_question_withdraw': {
        const keyError = checkAllowedKeys(name, args, QUESTION_WITHDRAW_KEYS)
        if (keyError) return invalidInput(keyError)
        const inboxItemId = readRequiredString(args, 'inboxItemId')
        if ('error' in inboxItemId) return invalidInput(inboxItemId.error)
        const reason = readOptionalString(args, 'reason')
        if ('error' in reason) return invalidInput(reason.error)

        const result = await dispatcher.withdrawQuestion(
          caller,
          {
            inboxItemId: inboxItemId.value,
            ...(reason.value !== undefined ? { reason: reason.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_question_answer': {
        const keyError = checkAllowedKeys(name, args, QUESTION_ANSWER_KEYS)
        if (keyError) return invalidInput(keyError)
        const inboxItemId = readRequiredString(args, 'inboxItemId')
        if ('error' in inboxItemId) return invalidInput(inboxItemId.error)
        const selectedOptions = readOptionalStringArray(args, 'selectedOptions', 20)
        if ('error' in selectedOptions) return invalidInput(selectedOptions.error)
        const text = readOptionalString(args, 'text')
        if ('error' in text) return invalidInput(text.error)
        if (
          (!selectedOptions.value || selectedOptions.value.length === 0) &&
          (!text.value || !text.value.trim())
        ) {
          return invalidInput('tuff_question_answer requires non-empty selectedOptions and/or text')
        }
        if (!dispatcher.answerQuestion) {
          return {
            isError: true,
            output: JSON.stringify({
              error: SessionOrchestrationErrorCode.Disabled,
              message: 'tuff_question_answer is not wired on the active orchestration dispatcher'
            })
          }
        }
        const result = await dispatcher.answerQuestion(
          caller,
          {
            inboxItemId: inboxItemId.value,
            ...(selectedOptions.value !== undefined
              ? { selectedOptions: selectedOptions.value }
              : {}),
            ...(text.value !== undefined ? { text: text.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_board_read': {
        const keyError = checkAllowedKeys(name, args, BOARD_READ_KEYS)
        if (keyError) return invalidInput(keyError)
        const scopeId = readOptionalString(args, 'scopeId')
        if ('error' in scopeId) return invalidInput(scopeId.error)
        const status = readOptionalEnum<OrchestrationBoardStatus>(
          args,
          'status',
          ORCHESTRATION_BOARD_STATUSES
        )
        if ('error' in status) return invalidInput(status.error)

        const result = await dispatcher.readBoard(
          caller,
          {
            ...(scopeId.value !== undefined ? { scopeId: scopeId.value } : {}),
            ...(status.value !== undefined ? { status: status.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_board_update': {
        const keyError = checkAllowedKeys(name, args, BOARD_UPDATE_KEYS)
        if (keyError) return invalidInput(keyError)
        const scopeId = readRequiredString(args, 'scopeId')
        if ('error' in scopeId) return invalidInput(scopeId.error)
        const key = readRequiredString(args, 'key')
        if ('error' in key) return invalidInput(key.error)
        const status = readRequiredEnum<OrchestrationBoardStatus>(
          args,
          'status',
          ORCHESTRATION_BOARD_STATUSES
        )
        if ('error' in status) return invalidInput(status.error)
        const summary = readRequiredString(args, 'summary', true)
        if ('error' in summary) return invalidInput(summary.error)
        const claimRepoBranch = readOptionalNullableString(args, 'claimRepoBranch')
        if ('error' in claimRepoBranch) return invalidInput(claimRepoBranch.error)
        const unblocks = readOptionalStringArray(args, 'unblocks')
        if ('error' in unblocks) return invalidInput(unblocks.error)
        const artifactIds = readOptionalStringArray(args, 'artifactIds')
        if ('error' in artifactIds) return invalidInput(artifactIds.error)

        const result = await dispatcher.updateBoard(
          caller,
          {
            scopeId: scopeId.value,
            key: key.value,
            status: status.value,
            summary: summary.value,
            ownerSessionId: caller.callerSessionId,
            ...(claimRepoBranch.value !== undefined
              ? { claimRepoBranch: claimRepoBranch.value }
              : {}),
            ...(unblocks.value !== undefined ? { unblocks: unblocks.value } : {}),
            ...(artifactIds.value !== undefined ? { artifactIds: artifactIds.value } : {})
          },
          signal
        )
        if (result.ok === false) {
          return serializeOutcome(
            {
              code: SessionOrchestrationErrorCode.BoardClaimConflict,
              ...result
            },
            true
          )
        }
        return serializeOutcome(result)
      }

      case 'tuff_artifact_put': {
        const keyError = checkAllowedKeys(name, args, ARTIFACT_PUT_KEYS)
        if (keyError) return invalidInput(keyError)
        const kind = readRequiredEnum<OrchestrationArtifactKind>(
          args,
          'kind',
          ORCHESTRATION_ARTIFACT_KINDS
        )
        if ('error' in kind) return invalidInput(kind.error)
        const title = readRequiredString(args, 'title')
        if ('error' in title) return invalidInput(title.error)
        const content = readRequiredString(args, 'content', true)
        if ('error' in content) return invalidInput(content.error)
        if (
          Buffer.byteLength(content.value, 'utf8') > ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes
        ) {
          return {
            output: `${SessionOrchestrationErrorCode.ArtifactTooLarge}: Artifact content exceeds ${ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes} bytes.`,
            isError: true
          }
        }
        const taskId = readOptionalString(args, 'taskId')
        if ('error' in taskId) return invalidInput(taskId.error)
        const ttlMs = readOptionalInteger(args, 'ttlMs', 1000)
        if ('error' in ttlMs) return invalidInput(ttlMs.error)

        const result = await dispatcher.putArtifact(
          caller,
          {
            sessionId: caller.callerSessionId,
            kind: kind.value,
            title: title.value,
            content: content.value,
            ...(taskId.value !== undefined ? { taskId: taskId.value } : {}),
            ...(ttlMs.value !== undefined ? { ttlMs: ttlMs.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_artifact_get': {
        const keyError = checkAllowedKeys(name, args, ARTIFACT_GET_KEYS)
        if (keyError) return invalidInput(keyError)
        const artifactId = readRequiredString(args, 'artifactId')
        if ('error' in artifactId) return invalidInput(artifactId.error)
        const offset = readOptionalInteger(args, 'offset', 0)
        if ('error' in offset) return invalidInput(offset.error)
        const maxChars = readOptionalInteger(
          args,
          'maxChars',
          1,
          ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
        )
        if ('error' in maxChars) return invalidInput(maxChars.error)

        const result = await dispatcher.getArtifact(
          caller,
          {
            artifactId: artifactId.value,
            ...(offset.value !== undefined ? { offset: offset.value } : {}),
            ...(maxChars.value !== undefined ? { maxChars: maxChars.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_worktree_handoff': {
        const keyError = checkAllowedKeys(name, args, WORKTREE_HANDOFF_KEYS)
        if (keyError) return invalidInput(keyError)
        const slug = readRequiredString(args, 'slug')
        if ('error' in slug) return invalidInput(slug.error)
        const baseRef = readOptionalString(args, 'baseRef')
        if ('error' in baseRef) return invalidInput(baseRef.error)
        const continuationPrompt = readOptionalString(args, 'continuationPrompt')
        if ('error' in continuationPrompt) return invalidInput(continuationPrompt.error)
        const startFromOrigin = readOptionalBoolean(args, 'startFromOrigin')
        if ('error' in startFromOrigin) return invalidInput(startFromOrigin.error)
        const runSetupScript = readOptionalBoolean(args, 'runSetupScript')
        if ('error' in runSetupScript) return invalidInput(runSetupScript.error)

        const result = await dispatcher.worktreeHandoff(
          caller,
          {
            slug: slug.value,
            ...(baseRef.value !== undefined ? { baseRef: baseRef.value } : {}),
            ...(continuationPrompt.value !== undefined
              ? { continuationPrompt: continuationPrompt.value }
              : {}),
            ...(startFromOrigin.value !== undefined
              ? { startFromOrigin: startFromOrigin.value }
              : {}),
            ...(runSetupScript.value !== undefined ? { runSetupScript: runSetupScript.value } : {})
          },
          signal
        )
        return serializeOutcome(result)
      }

      case 'tuff_schedule_create': {
        return {
          output: JSON.stringify({
            error: {
              code: SessionOrchestrationErrorCode.Disabled,
              message:
                'tuff_schedule_create is disabled until backed by a persistent scheduler (no in-memory stub schedules)'
            }
          }),
          isError: true
        }
      }

      default:
        return { output: `Unknown tool: ${name}`, isError: true }
    }
  } catch (error) {
    return formatDispatcherError(name, error)
  }
}

export function listOrchestrationResources(): McpResourceDescriptor[] {
  return [ORCHESTRATION_GUIDE_RESOURCE_DESCRIPTOR]
}

export async function readOrchestrationResource(
  uri: string,
  caller: SessionTokenScope,
  dispatcher: OrchestrationMcpDispatcher,
  signal: AbortSignal
): Promise<McpResourceContent | null> {
  if (uri !== ORCHESTRATION_GUIDE_RESOURCE_URI) {
    return null
  }
  const rawText = dispatcher.getOrchestrationGuide
    ? await dispatcher.getOrchestrationGuide(caller, signal)
    : DEFAULT_ORCHESTRATION_GUIDE_TEXT
  return {
    uri: ORCHESTRATION_GUIDE_RESOURCE_URI,
    mimeType: 'text/markdown',
    text: truncateOrchestratorOutput(rawText)
  }
}
