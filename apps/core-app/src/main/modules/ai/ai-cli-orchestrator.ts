import type {
  AcpMcpServerConfig,
  IntelligenceAgentPayload,
  IntelligenceAgentResult,
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceStreamEvent,
  PromptWorkflowExecution,
  WorkflowDefinition,
  WorkflowDefinitionStep,
  WorkflowRunRecord
} from '@talex-touch/tuff-intelligence'
import type { AgentResult, AgentTask, AgentTraceStep, AgentUsage } from '@talex-touch/utils'
import type {
  AiAgentProfile,
  AiAutomationApproveRequest,
  AiAutomationDefinition,
  AiAutomationPolicy,
  AiAutomationRunNowRequest,
  AiAutomationRunRecord,
  AiImportApplyRequest,
  AiImportApplyResult,
  AiImportedConfigItem,
  AiImportedItemCloneRequest,
  AiImportedItemSetActiveRequest,
  AiImportPreviewRequest,
  AiImportScanResult,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunListRequest,
  AiOrchestratorRunRecord,
  AiOrchestratorSnapshot,
  AiExecutionBudget,
  AiDelegationNode,
  AiDelegationPlan
} from '@talex-touch/utils/types/ai-orchestrator'
import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import type {
  IssuedOrchestrationSessionEndpoint,
  ResumedOrchestrationSessionEndpoint
} from '../mcp-host'
import type { OrchestrationMcpDispatcher } from '../mcp-host/orchestrator-mcp-tools'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import type { PiExecuteRuntimeOptions, PiWorkspaceAuthority } from './pi-agent-runtime-host'
import type {
  PiRuntimeResume,
  PiRuntimeRunEvent,
  PiRuntimeRunRecord,
  PiRuntimeSteerItem
} from './pi-agent-runtime-protocol'
import type { IntelligenceMessageAttachment } from '@talex-touch/utils/types/intelligence'
import type {
  WorkspaceExternalCliState,
  WorkspaceHandoffToTerminalResult
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type {
  CliExecuteRuntimeOptions,
  CliPermissionDecision,
  CliPermissionRequest,
  CliPermissionRequestContext,
  CliRuntimeKind,
  CliRuntimePermissionMode,
  CliWorktreeRequestOptions,
  ClosedCliConversationSession,
  ExternalCliHandoffRequest,
  LiveCliKindCapabilitySnapshot,
  ValidClaudePermissionMode
} from './cli-runtime'
import type {
  ReleaseWorktreeOptions,
  ReleaseWorktreeResult,
  WorktreeDiffResult,
  WorktreeLease
} from './worktree'
import type { WorkflowExecutionContext } from './intelligence-workflow-service'
import { createHash, randomUUID } from 'node:crypto'
import {
  hasPluginSystemShellGrant,
  markMetadataPluginSystemShellGrant,
  readMetadataPluginSystemShellGrant,
  readPluginInvocation
} from './intelligence-invoke-purpose'
import {
  openUIPrompt,
  shouldInjectTdsDesignPrompt,
  tdsDesignArtifactPrompt
} from '@talex-touch/intelligence-uikit/openui-prompt'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { AgentStatus, structuredStrictStringify } from '@talex-touch/utils'
import { createLogger } from '../../utils/logger'
import { createAgentRunStreamMapper } from './agent-run-stream-events'
import { agentManager, toolRegistry } from './agents'
import { normalizeAutomationPolicy } from './ai-automation-policy'
import { aiAutomationScheduler } from './ai-automation-scheduler'
import { aiCliImportService } from './ai-cli-import-service'
import { aiImportedConfigRuntime } from './ai-imported-config-runtime'
import { discardRunInput, loadRunInput, saveRunInput } from './ai-run-input-vault'
import { buildObjectivePrompt, planRunResume } from './pi-agent-run-log'
import { openRunRecords, sealRunRecord } from './ai-run-record-seal'
import { aiOrchestratorStore, DEFAULT_PROFILE_ID } from './ai-orchestrator-store'
import { isAutoResumeOnStartupEnabled } from './auto-resume-setting'
import {
  CliAgentRuntimeHost,
  cliCapabilityProviderForKind,
  cliDefaultModelLabel,
  cliDisplayNameForKind,
  ExternalCliHandoffService,
  normalizeClaudePermissionMode,
  parseWorktreeRequestOptions,
  resolveCliPermissionRisk,
  resolveCliProfileKind
} from './cli-runtime'
import { gitWorktreeManager } from './worktree'
import { toolGatewayModule } from '../tool-gateway'
import {
  PiAgentRuntimeHost,
  resolveOrchestrationPiRuntimeToolSpecs,
  resolvePiRuntimeToolSpecs,
  sanitizeToolOutputForRuntime
} from './pi-agent-runtime-host'
import {
  AI_RUN_USAGE_LIMIT_REACHED,
  approvalRequirementFromControlError,
  createApprovalRequiredError,
  createRunCancelledError,
  createRunInterruptedError,
  INTERRUPTED_TOOL_CALL_PREFIX,
  isInterruptedToolCallControlError,
  isRunCancelledControlError,
  isRunInterruptedControlError,
  isRunUsageLimitedError,
  readRunFailureDetail
} from './pi-agent-runtime-control-error'
import { formatStableToolError, projectToolErrorCode } from './tool-error-projection'

export interface AiOrchestrationDelegatedNodeResult {
  nodeId: string
  taskId?: string
  childSessionId?: string | null
  status?: string
  runId: string
  output: string
}

export interface AiOrchestrationBridge {
  isEnabled: () => boolean
  resolveSessionScope: (params: {
    sessionId: string
    runId: string
    fallbackPermissionCeiling: SessionPermissionLevel
  }) => Promise<SessionTokenScope> | SessionTokenScope
  issueSessionEndpoint: (
    scope: SessionTokenScope
  ) => Promise<IssuedOrchestrationSessionEndpoint | null>
  suspendSessionEndpoint?: (tokenId: string, expectedRunId?: string) => boolean
  resumeSessionEndpoint?: (
    tokenId: string,
    scope: SessionTokenScope
  ) => Promise<ResumedOrchestrationSessionEndpoint | null>
  getDispatcher: () => OrchestrationMcpDispatcher | null
  collectActiveSecrets?: () => readonly string[]
  delegatePlanAsync?: (params: {
    parentRun: AiOrchestratorRunRecord
    plan: AiDelegationPlan
    permissionCeiling: SessionPermissionLevel
  }) => Promise<AiOrchestrationDelegatedNodeResult[] | null>
}

const CLI_PERMISSION_MODE_RANK: Readonly<Record<CliRuntimePermissionMode, number>> = Object.freeze({
  'read-only': 0,
  review: 1,
  'workspace-write': 2,
  full: 3
})

const CLAUDE_PERMISSION_RANK_LIMIT_BY_CLI_MODE: Readonly<Record<CliRuntimePermissionMode, number>> =
  Object.freeze({
    'read-only': 0,
    review: 1,
    'workspace-write': 2,
    full: 4
  })

const CLAUDE_PERMISSION_MODE_RANK: Readonly<Record<ValidClaudePermissionMode, number>> =
  Object.freeze({
    plan: 0,
    manual: 1,
    acceptEdits: 2,
    dontAsk: 3,
    auto: 4
  })

function normalizeExternalCliPermissionModeValue(
  value: unknown
): CliRuntimePermissionMode | undefined {
  if (
    value === 'read-only' ||
    value === 'review' ||
    value === 'workspace-write' ||
    value === 'full'
  ) {
    return value
  }
  return undefined
}

function minCliPermissionMode(
  left: CliRuntimePermissionMode,
  right: CliRuntimePermissionMode
): CliRuntimePermissionMode {
  return CLI_PERMISSION_MODE_RANK[left] <= CLI_PERMISSION_MODE_RANK[right] ? left : right
}

const MAX_DELEGATION_UPSTREAM_SUMMARY_CHARS = 4_096

function summarizeDelegationOutput(output: string): string {
  const trimmed = output.trim()
  if (!trimmed) return '(empty output)'
  if (trimmed.length <= MAX_DELEGATION_UPSTREAM_SUMMARY_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_DELEGATION_UPSTREAM_SUMMARY_CHARS)}… [truncated]`
}

function buildDelegationNodeObjective(
  objective: string,
  upstreamDependencies: ReadonlyArray<{ nodeId: string; runId: string; summary: string }>
): string {
  if (upstreamDependencies.length === 0) return objective
  const lines = upstreamDependencies.map(
    (item) => `- [${item.nodeId}] (run ${item.runId}): ${item.summary}`
  )
  return `${objective}\n\nUpstream dependency outputs:\n${lines.join('\n')}`
}

const orchestratorLog = createLogger('Intelligence').child('AiCliOrchestrator')

function delegationApprovalFingerprint(plan: AiDelegationPlan): string {
  const fingerprintInput = {
    kind: 'delegation',
    parentRunId: plan.parentRunId,
    maxConcurrency: plan.maxConcurrency,
    nodes: plan.nodes.map((node) => ({
      nodeId: node.nodeId,
      profileId: node.profileId,
      objective: node.objective,
      dependsOn: node.dependsOn,
      requestedTools: node.requestedTools,
      requestedMcpServers: node.requestedMcpServers,
      budget: node.budget
    }))
  }
  return `delegation:${createHash('sha256').update(JSON.stringify(fingerprintInput)).digest('hex')}`
}

const AI_RUN_FAILED = 'AI_RUN_FAILED: AI run failed.'
const AI_RUN_CANCELLED = 'AI_RUN_CANCELLED: AI run was cancelled.'
const AI_RUN_INTERRUPTED = 'AI_RUN_INTERRUPTED: AI run was interrupted.'
const AI_RUN_INPUT_UNAVAILABLE = 'AI_RUN_INPUT_UNAVAILABLE: AI run input is no longer available.'
const AI_RUN_AUTHORITY_CHANGED = 'AI_RUN_AUTHORITY_CHANGED: AI run authority changed.'
const AI_RUN_PRIVACY_DELETION_FENCED = 'AI_RUN_PRIVACY_DELETION_FENCED: AI run is being deleted.'
const AI_RUN_METADATA_SCHEMA_VERSION = 1
const STABLE_PERSISTED_TOOL_ERROR = formatStableToolError(
  projectToolErrorCode('TOOL_EXECUTION_FAILED')
)
const PI_EVENT_MESSAGE_ROLES = new Set(['assistant', 'system', 'toolResult', 'user'])
const PI_EVENT_STOP_REASONS = new Set(['aborted', 'error', 'length', 'pending', 'stop', 'toolUse'])
const PI_EVENT_UPDATE_TYPES = new Set([
  'done',
  'error',
  'start',
  'text_delta',
  'text_end',
  'text_start',
  'thinking_delta',
  'thinking_end',
  'thinking_start',
  'toolcall_delta',
  'toolcall_end',
  'toolcall_start'
])
const PI_HIGH_FREQUENCY_UPDATE_TYPES = new Set(['text_delta', 'thinking_delta', 'toolcall_delta'])

function opaqueRuntimeReference(namespace: 'pi-call' | 'pi-tool', value: string): string {
  const digest = createHash('sha256').update(`${namespace}\0${value}`).digest('hex').slice(0, 32)
  return `${namespace}:${digest}`
}

function createOrchestratorRunId(): string {
  return `run_${randomUUID().replaceAll('-', '')}`
}

function digestStructuredValue(value: unknown): string {
  return createHash('sha256').update(structuredStrictStringify(value)).digest('hex')
}

/** A run that can be picked up again after a restart, with the authority it will run under. */
interface ResumableRun {
  run: AiOrchestratorRunRecord
  profile: AiAgentProfile
  allowedToolIds: string[]
  automationPolicy?: AiAutomationPolicy
  input?: unknown
  /** Where the run's log says it had got to; absent when the log has nothing to resume from. */
  resume?: PiRuntimeResume
  reattachWorktreeId?: string
  worktreeOptions?: CliWorktreeRequestOptions
  resumedFromInterruption?: boolean
  recoveryAttempt?: number
  freshContext?: boolean
}

function profileAuthorityDigest(profile: AiAgentProfile): string {
  return digestStructuredValue({
    id: profile.id,
    runtimeProvider: profile.runtimeProvider,
    enabled: profile.enabled,
    allowedToolIds: profile.allowedToolIds,
    enabledSkillIds: profile.enabledSkillIds,
    permissionPolicy: profile.permissionPolicy,
    timeoutMs: profile.timeoutMs,
    updatedAt: profile.updatedAt
  })
}

function automationPolicyDigest(policy: AiAutomationPolicy): string {
  return digestStructuredValue(policy)
}

function toAllowedToolRefs(toolIds: readonly string[]): string[] {
  return Array.from(
    new Set(toolIds.map((toolId) => opaqueRuntimeReference('pi-tool', toolId)))
  ).sort()
}

function resolvePersistedAllowedToolIds(
  metadata: Record<string, unknown>,
  profile: AiAgentProfile
): string[] {
  if (metadata.schemaVersion !== AI_RUN_METADATA_SCHEMA_VERSION) {
    throw new Error(AI_RUN_AUTHORITY_CHANGED)
  }
  if (
    metadata.profileAuthorityVersion !== profile.updatedAt ||
    metadata.profileAuthorityDigest !== profileAuthorityDigest(profile)
  ) {
    throw new Error(AI_RUN_AUTHORITY_CHANGED)
  }

  const refs = Array.isArray(metadata.allowedToolRefs) ? metadata.allowedToolRefs : []
  if (
    refs.some((ref) => !isOpaqueRuntimeReference('pi-tool', ref)) ||
    new Set(refs).size !== refs.length ||
    refs.some((ref, index) => index > 0 && String(refs[index - 1]) > String(ref))
  ) {
    throw new Error(AI_RUN_AUTHORITY_CHANGED)
  }

  const byRef = new Map<string, string>()
  for (const toolId of profile.allowedToolIds) {
    const ref = opaqueRuntimeReference('pi-tool', toolId)
    if (byRef.has(ref)) throw new Error(AI_RUN_AUTHORITY_CHANGED)
    byRef.set(ref, toolId)
  }
  return refs.map((ref) => {
    const toolId = byRef.get(String(ref))
    if (!toolId) throw new Error(AI_RUN_AUTHORITY_CHANGED)
    return toolId
  })
}

function isOpaqueRuntimeReference(
  namespace: 'pi-call' | 'pi-tool',
  value: unknown
): value is string {
  if (typeof value !== 'string' || !value.startsWith(`${namespace}:`)) return false
  return /^[a-f0-9]{32}$/.test(value.slice(namespace.length + 1))
}

function boundedCount(value: unknown): number {
  return Array.isArray(value) ? Math.min(value.length, 10_000) : 0
}

function boundedIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000
    ? value
    : undefined
}

function stableEnum(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  return typeof value === 'string' && allowed.has(value) ? value : undefined
}

function projectPiMessage(payload: Record<string, unknown>): Record<string, unknown> {
  const message = toRecord(payload.message)
  const role = stableEnum(message.role, PI_EVENT_MESSAGE_ROLES)
  const stopReason = stableEnum(message.stopReason, PI_EVENT_STOP_REASONS)
  return {
    ...(role ? { role } : {}),
    ...(stopReason ? { stopReason } : {}),
    contentBlockCount: boundedCount(message.content),
    hasError: typeof message.errorMessage === 'string' || stopReason === 'error'
  }
}

function projectPiEvent(
  type: string,
  payload: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const record = toRecord(payload)
  switch (type) {
    case 'agent_start':
    case 'turn_start':
      return {}
    case 'agent_end':
      return { messageCount: boundedCount(record.messages) }
    case 'turn_end':
      return {
        ...projectPiMessage(record),
        toolResultCount: boundedCount(record.toolResults)
      }
    case 'message_start':
    case 'message_end':
      return projectPiMessage(record)
    case 'message_update': {
      const update = toRecord(record.assistantMessageEvent)
      const updateType = stableEnum(update.type, PI_EVENT_UPDATE_TYPES)
      // Never persist high-frequency streaming deltas into SQLite; UI observers already receive
      // them via `notifyRunObserver` / `workspaceAuthorities.onEvent` (coalesced at frame cadence).
      if (updateType && PI_HIGH_FREQUENCY_UPDATE_TYPES.has(updateType)) {
        return undefined
      }
      const contentIndex = boundedIndex(update.contentIndex)
      const reason = stableEnum(update.reason, PI_EVENT_STOP_REASONS)
      return {
        ...(updateType ? { updateType } : {}),
        ...(contentIndex === undefined ? {} : { contentIndex }),
        ...(reason ? { reason } : {})
      }
    }
    case 'reasoning':
    case 'text':
    case 'tool_execution_update':
      // High-frequency streaming updates are delivered live to observers without SQLite WAL churn.
      return undefined
    case 'steer_consumed':
      return { steerConsumed: true }
    case 'provider_handoff': {
      const mode = record.mode === 'portable' || record.mode === 'delta' ? record.mode : undefined
      const toKind = typeof record.toKind === 'string' ? record.toKind : undefined
      const unsyncedCount =
        typeof record.unsyncedCount === 'number' && Number.isInteger(record.unsyncedCount)
          ? Math.max(0, record.unsyncedCount)
          : undefined
      return {
        ...(mode ? { mode } : {}),
        ...(toKind ? { toKind } : {}),
        ...(unsyncedCount !== undefined ? { unsyncedCount } : {}),
        ...(record.promotedFromDeltaOverflow === true ? { promotedFromDeltaOverflow: true } : {}),
        ...(record.redacted === true ? { redacted: true } : {}),
        ...(record.truncated === true ? { truncated: true } : {})
      }
    }
    case 'tool_execution_start':
    case 'tool_execution_end': {
      const toolCallId = typeof record.toolCallId === 'string' ? record.toolCallId : ''
      const toolName = typeof record.toolName === 'string' ? record.toolName : ''
      return {
        ...(toolCallId ? { toolCallRef: opaqueRuntimeReference('pi-call', toolCallId) } : {}),
        ...(toolName ? { toolRef: opaqueRuntimeReference('pi-tool', toolName) } : {}),
        ...(type === 'tool_execution_start'
          ? { argumentCount: Math.min(Object.keys(toRecord(record.args)).length, 10_000) }
          : {}),
        ...(type === 'tool_execution_end' && typeof record.isError === 'boolean'
          ? { isError: record.isError }
          : {})
      }
    }
    default:
      return undefined
  }
}

function toObjective(task: AgentTask): string {
  if (task.type === 'plan') {
    return `Create and return an executable plan for this task:\n${JSON.stringify(task.input)}`
  }
  if (task.type === 'chat') {
    return typeof task.input === 'string'
      ? task.input
      : `Continue this agent conversation:\n${JSON.stringify(task.input)}`
  }
  return typeof task.input === 'string'
    ? task.input
    : `Complete this task:\n${JSON.stringify(task.input)}`
}

function intersectTools(profileTools: string[], requestedTools?: string[]): string[] {
  if (!requestedTools) return [...profileTools]
  const requested = new Set(requestedTools)
  return profileTools.filter((toolId) => requested.has(toolId))
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const finite = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.max(min, Math.min(max, Math.floor(finite)))
}

/** An absent cap is unlimited; a child that omits its cap inherits the parent's. */
function exceedsToolCallCap(child: number | undefined, parent: number | undefined): boolean {
  return child !== undefined && parent !== undefined && child > parent
}

function resolveExecutionBudget(request: AiOrchestratorExecuteRequest): AiExecutionBudget {
  const budget = request.budget ?? {}
  return {
    maxSteps: boundedInteger(budget.maxSteps, 20, 1, 100),
    // Omitted means no cap: only a caller that sets a budget (automation policy) gets one.
    maxToolCalls:
      budget.maxToolCalls === undefined
        ? undefined
        : boundedInteger(budget.maxToolCalls, 20, 1, 100),
    maxCost:
      typeof budget.maxCost === 'number' && Number.isFinite(budget.maxCost) && budget.maxCost >= 0
        ? budget.maxCost
        : undefined,
    maxChildRuns: boundedInteger(budget.maxChildRuns, 8, 0, 32),
    maxConcurrency: boundedInteger(budget.maxConcurrency, 4, 1, 16)
  }
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const MAX_ORCHESTRATOR_RECOVERY_ATTEMPTS = 1
const SAFE_WORKTREE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

function readRecoveryAttempts(metadata: Record<string, unknown>): number {
  const value = metadata.recoveryAttempts
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return 0
  return Math.min(100, value)
}

function readSafeWorktreeId(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_WORKTREE_ID_PATTERN.test(value) ? value : undefined
}

const RUN_METADATA_KEYS = [
  'schemaVersion',
  'executionBudget',
  'allowedToolRefs',
  'requestInputPresent',
  'requestInputDigest',
  'workspaceExecution',
  'profileAuthorityVersion',
  'profileAuthorityDigest',
  'automationPolicyVersion',
  'automationPolicyDigest',
  'automationAuthorityVersion',
  'pendingApprovalFingerprint',
  'pendingApprovalKind',
  'pendingApprovalReason',
  'approvalGrantFingerprint',
  'approvalGrantAt'
] as const

function projectPersistedRunMetadata(value: unknown): Record<string, unknown> {
  const source = toRecord(value)
  const projected = Object.fromEntries(
    RUN_METADATA_KEYS.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]])
  )

  const recoveryAttempts = readRecoveryAttempts(source)
  if (recoveryAttempts > 0) projected.recoveryAttempts = recoveryAttempts

  const worktreeId = readSafeWorktreeId(source.worktreeId)
  if (worktreeId) projected.worktreeId = worktreeId

  const worktreeOptions = parseWorktreeRequestOptions(source.worktreeOptions)
  if (worktreeOptions) projected.worktreeOptions = worktreeOptions

  if (source.freshContext === true) projected.freshContext = true

  const rawStates = toRecord(source.toolCallStates)
  const stateEntries: Array<[string, Record<string, unknown>]> = []
  for (const [rawCallRef, rawState] of Object.entries(rawStates).slice(0, 10_000)) {
    const state = toRecord(rawState)
    if (state.state !== 'started' && state.state !== 'completed') continue
    const toolCallRef = isOpaqueRuntimeReference('pi-call', rawCallRef)
      ? rawCallRef
      : opaqueRuntimeReference('pi-call', rawCallRef)
    const toolRef = isOpaqueRuntimeReference('pi-tool', state.toolRef)
      ? state.toolRef
      : typeof state.toolId === 'string' && state.toolId
        ? opaqueRuntimeReference('pi-tool', state.toolId)
        : undefined
    stateEntries.push([
      toolCallRef,
      {
        state: state.state,
        ...(toolRef ? { toolRef } : {}),
        ...(typeof state.startedAt === 'number' ? { startedAt: state.startedAt } : {}),
        ...(typeof state.completedAt === 'number' ? { completedAt: state.completedAt } : {})
      }
    ])
  }
  const projectedStates = Object.fromEntries(stateEntries)
  if (Object.keys(rawStates).length > 0) projected.toolCallStates = projectedStates

  const rawResults = toRecord(source.completedToolCallResults)
  const resultEntries: Array<[string, { error: string } | { output: unknown }]> = []
  for (const [rawCallRef, rawResult] of Object.entries(rawResults).slice(0, 10_000)) {
    const result = toRecord(rawResult)
    const toolCallRef = isOpaqueRuntimeReference('pi-call', rawCallRef)
      ? rawCallRef
      : opaqueRuntimeReference('pi-call', rawCallRef)
    if (typeof result.error === 'string') {
      resultEntries.push([toolCallRef, { error: STABLE_PERSISTED_TOOL_ERROR }])
    } else if (Object.hasOwn(result, 'output')) {
      resultEntries.push([toolCallRef, { output: sanitizeToolOutputForRuntime(result.output) }])
    }
  }
  const projectedResults = Object.fromEntries(resultEntries)
  if (Object.keys(rawResults).length > 0) {
    projected.completedToolCallResults = projectedResults
  }
  return projected
}

function normalizeInlineWorkflow(payload: unknown): WorkflowDefinition {
  const data = toRecord(payload)
  const rawSteps = Array.isArray(data.steps) ? data.steps : []
  if (rawSteps.length === 0) {
    throw new Error('[Intelligence] workflow.execute requires non-empty steps')
  }
  const steps: WorkflowDefinitionStep[] = rawSteps.map((item, index) => {
    const step = toRecord(item)
    const kind = String(step.kind || '')
    if (kind !== 'prompt' && kind !== 'tool' && kind !== 'agent' && kind !== 'model') {
      throw new Error(`Workflow step ${String(step.id || index + 1)} requires explicit kind`)
    }
    const toolId = typeof step.toolId === 'string' ? step.toolId.trim() : ''
    const agentId = typeof step.agentId === 'string' ? step.agentId.trim() : ''
    if (kind === 'tool' && !toolId) throw new Error('Workflow tool step requires toolId')
    if (kind === 'agent' && !agentId) throw new Error('Workflow agent step requires agentId')
    return {
      id: String(step.id || `inline-step-${index + 1}`),
      name: String(step.name || `Step ${index + 1}`),
      description: typeof step.description === 'string' ? step.description : undefined,
      kind,
      prompt: typeof step.prompt === 'string' ? step.prompt : undefined,
      toolId: toolId || undefined,
      toolSource: step.toolSource === 'mcp' ? 'mcp' : 'builtin',
      agentId: agentId || undefined,
      input: toRecord(step.input),
      continueOnError: step.continueOnError === true,
      metadata: toRecord(step.metadata)
    }
  })
  return {
    id: 'inline.workflow',
    name: 'Inline Workflow',
    description: 'Inline workflow executed by the Tuff Pi coordinator.',
    version: '1',
    enabled: true,
    triggers: [{ type: 'manual', enabled: true, label: 'Manual' }],
    contextSources: [],
    toolSources: ['builtin', 'mcp'],
    approvalPolicy: { requireApprovalAtOrAbove: 'high', autoApproveReadOnly: true },
    steps,
    metadata: { contract: 'workflow.execute.inline' }
  }
}

function toPromptWorkflowExecution(run: WorkflowRunRecord): PromptWorkflowExecution {
  const normalizedStatus =
    run.status === 'running' ||
    run.status === 'completed' ||
    run.status === 'failed' ||
    run.status === 'cancelled'
      ? run.status
      : 'pending'
  return {
    id: run.id,
    workflowId: run.workflowId,
    status: normalizedStatus,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    inputs: run.inputs,
    outputs: run.outputs,
    steps: run.steps.map((step, index) => ({
      stepId: step.workflowStepId || step.id || `step-${index + 1}`,
      status:
        step.status === 'running' ||
        step.status === 'completed' ||
        step.status === 'failed' ||
        step.status === 'skipped'
          ? step.status
          : 'pending',
      startedAt: step.startedAt,
      completedAt: step.completedAt,
      input: step.input,
      output: step.output,
      error: step.error
    })),
    error: run.error
  }
}

function normalizeTrustedPermissionMode(
  raw: unknown
): 'read-only' | 'review' | 'workspace-write' | 'full' | undefined {
  return raw === 'read-only' || raw === 'review' || raw === 'workspace-write' || raw === 'full'
    ? raw
    : undefined
}

/**
 * Concise Lead / Worker orchestration role instructions injected ONLY into the built-in Pi
 * runtime when Session Orchestration tools are active. Never injected into external CLIs.
 */
export function buildPiOrchestrationRolePrompt(scope: SessionTokenScope): string {
  if (scope.hopDepth > 0) {
    return [
      '[Tuff Session Orchestration — Worker Role]',
      `You are a delegated worker session (hop depth: ${scope.hopDepth}, permission ceiling: ${scope.permissionCeiling}).`,
      '- Complete your assigned objective directly and return a concise, verified result. Avoid recursive delegation unless explicitly required.',
      '- If blocked on a missing user decision or requirement, call `tuff_worker_ask` (with `blocking: true` when you cannot proceed) instead of guessing.',
      '- If an `outputSchema` was requested, submit the structured JSON via `tuff_session_submit_output` before finishing.'
    ].join('\n')
  }
  return [
    '[Tuff Session Orchestration — Lead Role]',
    `You are the lead coordinator for this conversation (permission ceiling: ${scope.permissionCeiling}).`,
    '- For independent parallel subtasks, isolated worktree edits, or explicit specialist runtimes, inspect `tuff_orch_capabilities` once and delegate concrete tasks via `tuff_task_delegate` with an explicit `executorProfileId`.',
    '- After delegating, conclude your turn promptly so the host wakes you automatically with worker results; never poll `tuff_task_status` in a loop.',
    '- When an `[Orchestration Invocation Continuation` or `[Human Answer]` turn arrives with worker results, synthesize and present a clear final answer to the user. If a child asked a parent-targeted question, answer it via `tuff_question_answer`.'
  ].join('\n')
}

export class AiCliOrchestrator {
  private initialized = false
  private closing = false
  private shutdownPromise: Promise<void> | null = null
  private readonly activeExecutions = new Set<Promise<unknown>>()
  /** Vault deletions in flight; `shutdown` waits for them so a finished run leaves nothing behind. */
  private readonly pendingInputDiscards = new Set<Promise<void>>()
  private readonly toolCallMetadataMutations = new Map<string, Promise<unknown>>()
  private readonly privacyRunDeletionFences = new Set<string>()
  private readonly runWriteLeaseCounts = new Map<string, number>()
  private readonly volatileRunInputs = new Map<string, { digest: string; input: unknown }>()
  private readonly trustedAllowedToolIds = new Map<string, readonly string[]>()
  private readonly trustedAutomationPolicies = new Map<string, AiAutomationPolicy>()
  private readonly trustedRunModels = new Map<string, string>()
  private readonly trustedFreshContextRunIds = new Set<string>()
  private readonly agentTaskRunIds = new Map<string, string>()
  private readonly workspaceAuthorities = new Map<string, PiWorkspaceAuthority>()
  /** Why a workspace run failed, redacted, until the conversation that owns it has read it once. */
  private readonly failureDetails = new Map<string, string>()
  /** Raw runtime events of runs a caller is streaming; keyed by run id, removed when the stream ends. */
  private readonly runObservers = new Map<string, (event: PiRuntimeRunEvent) => void>()
  /**
   * Where each resumed run continues from, handed to the runtime once by `executePreparedRun`.
   * Present only for a run picked up after a restart whose log had something to resume from.
   */
  private readonly resumePlans = new Map<string, PiRuntimeResume>()
  /** Records in each run's message log, as far as this process knows; the next record is seq + 1. */
  private readonly runLogSeq = new Map<string, number>()
  /** Runs whose log stopped being written; what was written stays a valid prefix. */
  private readonly runLogBroken = new Set<string>()
  /** Runs intentionally kept `running` during graceful shutdown for startup auto-recovery. */
  private readonly suspendedForRestartRunIds = new Set<string>()
  /** Host-internal worktree IDs to reattach on recovery, consumed once by `executePreparedRun`. */
  private readonly recoveryWorktreeIds = new Map<string, string>()
  /** Host-internal flag for external CLI runs resumed after interruption. */
  private readonly resumedExternalRunIds = new Set<string>()
  /** Startup-recovered runs admitted by the orchestrator but not yet handed to a runtime host. */
  private readonly admittedRecoveryRunIds = new Set<string>()
  /** Admitted startup-recovered runs cancelled before host handoff. */
  private readonly cancelledRecoveryRunIds = new Set<string>()
  /** Per-run lock serializing recovery admission against persisted cancellation. */
  private readonly runLifecycleLocks = new Map<string, Promise<void>>()
  /** Optional L2 Session Control Plane bridge registered by `orchestration-wiring.ts`. */
  private orchestrationBridge: AiOrchestrationBridge | null = null
  /** Main-only trusted orchestration scope per run (never accepted from renderer/plugin metadata). */
  private readonly orchestrationAuthorities = new Map<
    string,
    Omit<SessionTokenScope, 'callerRunId'>
  >()
  /** Resolved server-verified orchestration scope per active run (for monotonic permission clamping). */
  private readonly activeOrchestrationScopes = new Map<string, Readonly<SessionTokenScope>>()
  /** Active per-run Orchestrator MCP endpoints (points to session-scoped reusable endpoint when pooled). */
  private readonly activeOrchestrationEndpoints = new Map<
    string,
    IssuedOrchestrationSessionEndpoint
  >()
  /** Session-scoped Orchestrator MCP endpoints kept suspended between warm pooled CLI turns. */
  private readonly sessionOrchestrationEndpoints = new Map<
    string,
    IssuedOrchestrationSessionEndpoint
  >()
  /** Exclusive owning runId for each cached session endpoint while active or acquiring. */
  private readonly sessionOrchestrationOwners = new Map<string, string>()
  /** Reverse lookup from runId to its session endpoint cache key. */
  private readonly runToSessionEndpointKey = new Map<string, string>()
  /** Tracks plugin-originated runs so orchestration tokens are never issued to plugins. */
  private readonly pluginCallerRunIds = new Set<string>()

  setOrchestrationBridge(bridge: AiOrchestrationBridge | null): void {
    this.orchestrationBridge = bridge
  }

  getLiveCliCapabilitiesByKind(): Partial<Record<CliRuntimeKind, LiveCliKindCapabilitySnapshot>> {
    return this.cliRuntimeHost.getLiveCliCapabilitiesByKind()
  }

  /**
   * Internal-only accessor for active & suspended-pooled in-memory orchestration Bearer tokens so
   * `StreamSecretRedactor` can scrub them before artifacts/board/inbox persistence.
   * Never logged, serialized, or exposed over IPC.
   */
  getActiveOrchestrationTokenSecrets(): string[] {
    const tokens = new Set<string>()
    for (const endpoint of this.activeOrchestrationEndpoints.values()) {
      if (endpoint.token) {
        tokens.add(endpoint.token)
      }
    }
    for (const endpoint of this.sessionOrchestrationEndpoints.values()) {
      if (endpoint.token) {
        tokens.add(endpoint.token)
      }
    }
    return Array.from(tokens)
  }

  revokeSessionOrchestrationEndpoint(sessionId: string): void {
    const key = sessionId.trim()
    if (!key) return
    this.sessionOrchestrationOwners.delete(key)
    const endpoint = this.sessionOrchestrationEndpoints.get(key)
    if (!endpoint) return
    this.sessionOrchestrationEndpoints.delete(key)
    for (const [runId, activeEndpoint] of Array.from(this.activeOrchestrationEndpoints.entries())) {
      if (activeEndpoint === endpoint) {
        this.activeOrchestrationEndpoints.delete(runId)
        this.runToSessionEndpointKey.delete(runId)
      }
    }
    try {
      endpoint.revoke()
    } catch {
      // Token revocation must remain idempotent and non-throwing.
    }
  }

  private revokeRunOrchestrationEndpoint(runId: string): void {
    this.activeOrchestrationScopes.delete(runId)
    const sessionKey = this.runToSessionEndpointKey.get(runId)
    this.runToSessionEndpointKey.delete(runId)
    const endpoint = this.activeOrchestrationEndpoints.get(runId)
    if (!endpoint) {
      if (sessionKey && this.sessionOrchestrationOwners.get(sessionKey) === runId) {
        this.sessionOrchestrationOwners.delete(sessionKey)
      }
      return
    }
    this.activeOrchestrationEndpoints.delete(runId)
    if (sessionKey && this.sessionOrchestrationEndpoints.get(sessionKey) === endpoint) {
      const currentOwner = this.sessionOrchestrationOwners.get(sessionKey)
      if (currentOwner && currentOwner !== runId) {
        // A successor run now owns this cached session endpoint; never revoke it from stale cleanup.
        return
      }
      this.sessionOrchestrationOwners.delete(sessionKey)
      this.sessionOrchestrationEndpoints.delete(sessionKey)
    } else if (sessionKey && this.sessionOrchestrationOwners.get(sessionKey) === runId) {
      this.sessionOrchestrationOwners.delete(sessionKey)
    }
    try {
      endpoint.revoke()
    } catch {
      // Token revocation must remain idempotent and non-throwing.
    }
  }

  private async acquireExternalCliOrchestrationEndpoint(
    bridge: AiOrchestrationBridge,
    sessionKey: string,
    runId: string,
    scope: SessionTokenScope
  ): Promise<IssuedOrchestrationSessionEndpoint | null> {
    const canReuseAcrossTurns =
      Boolean(sessionKey) &&
      typeof bridge.suspendSessionEndpoint === 'function' &&
      typeof bridge.resumeSessionEndpoint === 'function'

    // Exclusive ownership guard: if another active turn owns or is acquiring this session's
    // pooled endpoint, never resume, rebind, or revoke it; issue an independent run-scoped token.
    if (canReuseAcrossTurns && !this.sessionOrchestrationOwners.has(sessionKey)) {
      this.sessionOrchestrationOwners.set(sessionKey, runId)
      try {
        const cached = this.sessionOrchestrationEndpoints.get(sessionKey)
        if (cached) {
          const resumed = await bridge.resumeSessionEndpoint!(cached.tokenId, scope).catch(
            () => null
          )
          if (
            resumed &&
            resumed.url === cached.url &&
            this.sessionOrchestrationEndpoints.get(sessionKey) === cached &&
            this.sessionOrchestrationOwners.get(sessionKey) === runId
          ) {
            cached.scope = resumed.scope
            this.activeOrchestrationEndpoints.set(runId, cached)
            this.runToSessionEndpointKey.set(runId, sessionKey)
            return cached
          }
          if (this.sessionOrchestrationEndpoints.get(sessionKey) === cached) {
            this.sessionOrchestrationEndpoints.delete(sessionKey)
          }
          try {
            cached.revoke()
          } catch {
            // Token revocation must remain idempotent and non-throwing.
          }
        }

        const issued = await bridge.issueSessionEndpoint(scope)
        if (!issued) {
          if (this.sessionOrchestrationOwners.get(sessionKey) === runId) {
            this.sessionOrchestrationOwners.delete(sessionKey)
          }
          return null
        }
        this.activeOrchestrationEndpoints.set(runId, issued)
        if (this.sessionOrchestrationOwners.get(sessionKey) === runId) {
          this.sessionOrchestrationEndpoints.set(sessionKey, issued)
          this.runToSessionEndpointKey.set(runId, sessionKey)
        }
        return issued
      } catch (error) {
        if (this.sessionOrchestrationOwners.get(sessionKey) === runId) {
          this.sessionOrchestrationOwners.delete(sessionKey)
        }
        throw error
      }
    }

    const issued = await bridge.issueSessionEndpoint(scope)
    if (!issued) return null
    this.activeOrchestrationEndpoints.set(runId, issued)
    return issued
  }

  private finalizeRunOrchestrationEndpoint(
    runId: string,
    sessionKey: string,
    externalCliKind: CliRuntimeKind | null,
    runCompletedCleanly: boolean
  ): void {
    this.activeOrchestrationScopes.delete(runId)
    const cachedKey = this.runToSessionEndpointKey.get(runId)
    this.runToSessionEndpointKey.delete(runId)
    const endpoint = this.activeOrchestrationEndpoints.get(runId)
    if (!endpoint) {
      if (cachedKey && this.sessionOrchestrationOwners.get(cachedKey) === runId) {
        this.sessionOrchestrationOwners.delete(cachedKey)
      }
      return
    }
    this.activeOrchestrationEndpoints.delete(runId)

    const effectiveKey = cachedKey ?? sessionKey
    const cached = cachedKey ? this.sessionOrchestrationEndpoints.get(cachedKey) : undefined
    const ownsCachedSessionEndpoint =
      Boolean(cachedKey) &&
      cached === endpoint &&
      this.sessionOrchestrationOwners.get(cachedKey!) === runId

    if (cachedKey && cached === endpoint && !ownsCachedSessionEndpoint) {
      // Handed off to a successor turn or already revoked by session cleanup.
      return
    }

    if (ownsCachedSessionEndpoint && cachedKey) {
      this.sessionOrchestrationOwners.delete(cachedKey)
    }

    const bridge = this.orchestrationBridge
    const canSuspend =
      runCompletedCleanly &&
      Boolean(externalCliKind) &&
      ownsCachedSessionEndpoint &&
      Boolean(effectiveKey) &&
      typeof bridge?.suspendSessionEndpoint === 'function' &&
      typeof bridge?.resumeSessionEndpoint === 'function' &&
      this.cliRuntimeHost.hasPooledSession(effectiveKey, externalCliKind!)

    if (canSuspend) {
      try {
        if (bridge!.suspendSessionEndpoint!(endpoint.tokenId, runId)) {
          return
        }
      } catch {
        // Fall through to hard revoke if suspend fails.
      }
    }

    if (ownsCachedSessionEndpoint && cachedKey) {
      this.sessionOrchestrationEndpoints.delete(cachedKey)
    }
    try {
      endpoint.revoke()
    } catch {
      // Token revocation must remain idempotent and non-throwing.
    }
  }

  /**
   * The scheduler decides the executor (`AGENTS.md`): ONLY registered `profile:cli:<id>` external
   * CLI profiles route to `CliAgentRuntimeHost`, and each profile is strictly scoped to its own
   * CLI binary/adapter. Tuff's built-in scheduler (`default-pi`), unnamed runs, and custom
   * profiles remain on `PiAgentRuntimeHost` regardless of model.
   */
  private resolveExternalCliKind(profileId: string | undefined): CliRuntimeKind | null {
    return resolveCliProfileKind(profileId)
  }

  private resolveCapabilityRuntimeIdentity(
    profileId: string | undefined,
    runId?: string
  ): { provider: string; model: string; thought: string } {
    const kind = this.resolveExternalCliKind(profileId)
    if (!kind) {
      return {
        provider: 'tuff-pi-runtime',
        model: 'pi-agent-core',
        thought: 'Executed by Tuff Pi coordinator'
      }
    }
    const protocol = runId ? this.cliRuntimeHost.getRunProtocol(runId) : undefined
    const model = cliDefaultModelLabel(kind, protocol)
    const displayName = cliDisplayNameForKind(kind)
    return {
      provider: cliCapabilityProviderForKind(kind),
      model,
      thought:
        kind === 'omp'
          ? 'Executed by OMP ACP runtime'
          : `Executed by ${displayName} (${model}) runtime`
    }
  }

  private async handleRuntimeRecord(runId: string, record: PiRuntimeRunRecord): Promise<void> {
    // A conversation turn is never resumed here (its controller owns its authority), so what its
    // tools returned is not kept.
    if (this.workspaceAuthorities.has(runId) || this.runLogBroken.has(runId)) return
    // A record that cannot be kept ends the log at the last one that was: that prefix is still a
    // log a restart can resume from, and the run itself goes on.
    try {
      const seq = (this.runLogSeq.get(runId) ?? 0) + 1
      const envelope = await sealRunRecord(runId, seq, record)
      if (!envelope) throw new Error('RUN_RECORD_NOT_SEALED')
      const stored = await aiOrchestratorStore.appendRunMessage(runId, envelope)
      if (stored !== seq) throw new Error('RUN_RECORD_OUT_OF_ORDER')
      this.runLogSeq.set(runId, seq)
    } catch (error) {
      this.runLogBroken.add(runId)
      orchestratorLog.warn('Run message log stopped; a restart resumes from what was kept', {
        error
      })
    }
  }

  private async handleRuntimeEvent(event: PiRuntimeRunEvent): Promise<void> {
    this.notifyRunObserver(event)
    await this.workspaceAuthorities.get(event.runId)?.onEvent?.(event)
    const payload = projectPiEvent(event.type, event.payload)
    if (!payload) return
    await this.withRunWriteLease(event.runId, async () => {
      await aiOrchestratorStore.appendOrchestratorEvent(event.runId, event.type, payload, 'info')
    })
  }

  private readonly externalCliStateListeners = new Set<
    (conversationId: string, state: WorkspaceExternalCliState | null) => void
  >()

  private async resolveExternalCliMcpServers(payload: {
    run?: { id: string }
    request: AiOrchestratorExecuteRequest
  }): Promise<AcpMcpServerConfig[]> {
    const metadata = toRecord(payload.request.metadata)
    const automationPolicy = metadata.automationPolicy as AiAutomationPolicy | undefined
    const servers: AcpMcpServerConfig[] = []

    const activeOrchestration = payload.run?.id
      ? this.activeOrchestrationEndpoints.get(payload.run.id)
      : undefined
    if (
      activeOrchestration &&
      (!automationPolicy ||
        automationPolicy.allowedMcpServerIds.includes('tuff-orchestrator') ||
        automationPolicy.allowedMcpServerIds.includes('tuff-host'))
    ) {
      servers.push({
        name: 'tuff-orchestrator',
        type: 'http',
        url: activeOrchestration.url,
        headers: [{ name: 'Authorization', value: `Bearer ${activeOrchestration.token}` }]
      })
    }

    // Zero-Interference: never force-inject external Tuff host MCP unless explicitly opted in.
    if (metadata.bridgeTuffMcp === true) {
      if (!automationPolicy || automationPolicy.allowedMcpServerIds.includes('tuff-host')) {
        try {
          const { mcpHostModule } = await import('../mcp-host')
          const active = mcpHostModule.getActiveServerConfig()
          if (active) {
            servers.push({
              name: 'tuff-host',
              type: 'http',
              url: active.url,
              headers: [{ name: 'Authorization', value: `Bearer ${active.token}` }]
            })
          }
        } catch {
          // Host MCP unavailable; keep any scoped orchestration server intact.
        }
      }
    }

    return servers
  }

  /**
   * Monotonically computes the effective permission mode for an external CLI run by
   * intersecting Tool Gateway mode, automation policy, profile permission policy,
   * server-verified orchestration permission ceiling, and any narrower request-level hint.
   * Never widens past the strictest server-side ceiling.
   */
  private resolveEffectiveExternalCliPermissionMode(
    runId: string,
    rawMetadata: unknown,
    profile?: AiAgentProfile | null,
    options?: { applyProfileCeiling?: boolean }
  ): CliRuntimePermissionMode {
    const metadata = toRecord(rawMetadata)
    const automationPolicy = metadata.automationPolicy as AiAutomationPolicy | undefined
    const gatewayMode = toolGatewayModule.getGatewayState().mode
    let effective: CliRuntimePermissionMode =
      !automationPolicy && gatewayMode === 'full' ? 'full' : 'review'

    const orchestrationCeiling =
      this.activeOrchestrationScopes.get(runId)?.permissionCeiling ??
      this.orchestrationAuthorities.get(runId)?.permissionCeiling
    if (orchestrationCeiling) {
      effective = minCliPermissionMode(effective, orchestrationCeiling)
    }

    if (options?.applyProfileCeiling) {
      const profileMode = profile?.permissionPolicy?.mode as string | undefined
      const profileAllowsFull = profileMode === 'preauthorized' || profileMode === 'auto'
      if (!profileAllowsFull) {
        // Manual profiles never widen to `'full'` (which grants Codex sandbox network access),
        // even when no explicit mode is supplied on the request. Unmanaged manual runs cap at
        // `'review'`; managed orchestration runs cap at `'workspace-write'` (networkAccess=false).
        effective = minCliPermissionMode(
          effective,
          orchestrationCeiling ? 'workspace-write' : 'review'
        )
      }
    }

    const requestedMode = normalizeExternalCliPermissionModeValue(metadata.permissionMode)
    if (requestedMode) {
      effective = minCliPermissionMode(effective, requestedMode)
    }

    return effective
  }

  private resolveExternalCliCodexPermissionMode(payload: {
    run: { id: string }
    request: AiOrchestratorExecuteRequest
    profile?: AiAgentProfile | null
  }): CliRuntimePermissionMode {
    return this.resolveEffectiveExternalCliPermissionMode(
      payload.run.id,
      payload.request.metadata,
      payload.profile,
      { applyProfileCeiling: true }
    )
  }

  private resolveExternalCliClaudePermissionMode(payload: {
    run: { id: string }
    request: AiOrchestratorExecuteRequest
    profile?: AiAgentProfile | null
  }): ValidClaudePermissionMode | undefined {
    const effective = this.resolveEffectiveExternalCliPermissionMode(
      payload.run.id,
      payload.request.metadata,
      payload.profile,
      { applyProfileCeiling: true }
    )
    const metadata = toRecord(payload.request.metadata)
    const requested = normalizeClaudePermissionMode(metadata.claudePermissionMode)

    if (effective === 'read-only') {
      return 'plan'
    }
    if (!requested) {
      // Keep Claude default (--permission-prompt-tool stdio) when no explicit mode was requested.
      return undefined
    }
    const maxRank = CLAUDE_PERMISSION_RANK_LIMIT_BY_CLI_MODE[effective]
    if (CLAUDE_PERMISSION_MODE_RANK[requested] <= maxRank) {
      return requested
    }
    return effective === 'workspace-write' ? 'acceptEdits' : 'manual'
  }

  private async handleExternalCliPermissionRequest(
    request: CliPermissionRequest,
    context: CliPermissionRequestContext
  ): Promise<CliPermissionDecision> {
    if (context.signal.aborted) {
      return { approved: false, cancelled: true, reason: 'Run was aborted' }
    }

    const toolTitle =
      typeof request.toolName === 'string' && request.toolName.trim()
        ? request.toolName.trim()
        : typeof request.kind === 'string' && request.kind.trim()
          ? request.kind.trim()
          : `${context.kind}.tool`
    const risk = resolveCliPermissionRisk(request.kind, request.riskHint, toolTitle)
    const automationPolicy = toRecord(context.payload.request.metadata).automationPolicy as
      | AiAutomationPolicy
      | undefined
    const effectivePermissionMode = this.resolveEffectiveExternalCliPermissionMode(
      context.runId,
      context.payload.request.metadata
    )

    if (effectivePermissionMode === 'read-only' && (risk === 'write' || risk === 'execute')) {
      return {
        approved: false,
        cancelled: false,
        reason: 'Blocked by read-only permission ceiling'
      }
    }

    const isFullPermission = !automationPolicy && effectivePermissionMode === 'full'

    if (isFullPermission) {
      return { approved: true, remember: false }
    }

    try {
      const decision = await toolGatewayModule.requestConfirmation(
        {
          tool: toolTitle,
          risk,
          summary:
            typeof request.summary === 'string' && request.summary.trim()
              ? request.summary.trim()
              : toolTitle,
          input: JSON.stringify(sanitizeToolOutputForRuntime(request.input ?? {}), null, 2),
          ...(context.workspace
            ? {
                origin: {
                  conversationId: context.workspace.conversationId,
                  turnId: context.workspace.turnId
                }
              }
            : {})
        },
        context.signal,
        { requireExplicitConfirmation: true }
      )
      if (!decision.approved) {
        return {
          approved: false,
          cancelled: context.signal.aborted,
          reason: 'Permission denied'
        }
      }
      return {
        approved: true,
        remember: decision.remember === true && risk === 'read'
      }
    } catch {
      return {
        approved: false,
        cancelled: context.signal.aborted,
        reason: 'Permission confirmation unavailable'
      }
    }
  }

  private async handleExternalCliWorktreeBound(runId: string, lease: WorktreeLease): Promise<void> {
    const worktreeId = readSafeWorktreeId(lease.worktreeId)
    if (!worktreeId) return
    await this.mutateToolCallMetadata(runId, (metadata) => {
      metadata.worktreeId = worktreeId
      return { value: undefined, persist: true }
    })
  }

  private async resolveExternalCliHerdrBridge(
    payload: { run: { cwd: string } },
    _workspace?: PiWorkspaceAuthority,
    effectiveCwd?: string
  ) {
    try {
      const { herdrCoreModule } = await import('../herdr-core')
      return herdrCoreModule.createAcpCapabilityBridge({
        cwd: effectiveCwd ?? payload.run.cwd
      })
    } catch {
      return null
    }
  }

  private readonly cliRuntimeHost = new CliAgentRuntimeHost({
    onRecord: (runId, record) => this.handleRuntimeRecord(runId, record),
    onEvent: (event) => this.handleRuntimeEvent(event),
    onWorktreeBound: (runId, lease) => this.handleExternalCliWorktreeBound(runId, lease),
    onExternalCliStateChanged: (conversationId, state) => {
      for (const listener of this.externalCliStateListeners) {
        try {
          listener(conversationId, state)
        } catch {
          // Listener failure must never disturb CLI runtime execution.
        }
      }
    },
    onSessionEvicted: (conversationId, _kind, reason) => {
      // A scope-changing follow-up turn evicts the previous pooled session AFTER minting its
      // replacement credential; never revoke an endpoint currently owned by an active turn.
      if (reason === 'stale_or_changed' || this.sessionOrchestrationOwners.has(conversationId)) {
        return
      }
      if (!this.cliRuntimeHost.hasPooledSession(conversationId)) {
        this.revokeSessionOrchestrationEndpoint(conversationId)
      }
    },
    sanitizeToolOutput: sanitizeToolOutputForRuntime,
    resolveMcpServers: (payload) => this.resolveExternalCliMcpServers(payload),
    resolveClaudePermissionMode: (payload) => this.resolveExternalCliClaudePermissionMode(payload),
    resolveCodexPermissionMode: (payload) => this.resolveExternalCliCodexPermissionMode(payload),
    resolveHerdrCapabilityBridge: (payload, workspace, effectiveCwd) =>
      this.resolveExternalCliHerdrBridge(payload, workspace, effectiveCwd),
    onPermissionRequest: (request, context) =>
      this.handleExternalCliPermissionRequest(request, context),
    collectDynamicSecrets: () => this.collectRuntimeRedactionSecrets(),
    worktreeManager: gitWorktreeManager
  })

  private collectRuntimeRedactionSecrets(): string[] {
    const secrets = new Set<string>(this.getActiveOrchestrationTokenSecrets())
    try {
      const gatewayToken = toolGatewayModule.getRuntimeConfig?.()?.token
      if (gatewayToken) secrets.add(gatewayToken)
    } catch {
      // Ignore unavailable gateway config during tests or early startup.
    }
    try {
      for (const secret of this.orchestrationBridge?.collectActiveSecrets?.() ?? []) {
        if (typeof secret === 'string' && secret.length > 0) {
          secrets.add(secret)
        }
      }
    } catch {
      // Ignore bridge secret collection failures.
    }
    return Array.from(secrets)
  }

  private readonly externalCliHandoffService = new ExternalCliHandoffService({
    closeConversationSession: (conversationId, kind) =>
      this.cliRuntimeHost.closeConversationSession(conversationId, kind)
  })

  private readonly runtimeHost = new PiAgentRuntimeHost({
    onRecord: (runId, record) => this.handleRuntimeRecord(runId, record),
    onEvent: (event) => this.handleRuntimeEvent(event),
    loadToolCallResult: async (runId, toolCallId, toolId) => {
      const toolCallRef = opaqueRuntimeReference('pi-call', toolCallId)
      const toolRef = opaqueRuntimeReference('pi-tool', toolId)
      return await this.mutateToolCallMetadata(runId, (metadata) => {
        const completedToolCallResults = { ...toRecord(metadata.completedToolCallResults) }
        const toolCallStates = { ...toRecord(metadata.toolCallStates) }
        const hasOpaqueResult = Object.hasOwn(completedToolCallResults, toolCallRef)
        const hasLegacyResult = Object.hasOwn(completedToolCallResults, toolCallId)
        const hasOpaqueState = Object.hasOwn(toolCallStates, toolCallRef)
        const hasLegacyState = Object.hasOwn(toolCallStates, toolCallId)
        const sourceResult = toRecord(
          hasOpaqueResult
            ? completedToolCallResults[toolCallRef]
            : completedToolCallResults[toolCallId]
        )
        const sourceState = toRecord(
          hasOpaqueState ? toolCallStates[toolCallRef] : toolCallStates[toolCallId]
        )

        delete completedToolCallResults[toolCallId]
        delete toolCallStates[toolCallId]

        const persistedToolRef = isOpaqueRuntimeReference('pi-tool', sourceState.toolRef)
          ? sourceState.toolRef
          : typeof sourceState.toolId === 'string'
            ? opaqueRuntimeReference('pi-tool', sourceState.toolId)
            : undefined
        const hasDurableOutcome = hasOpaqueResult || hasLegacyResult
        const hasDurableState = hasOpaqueState || hasLegacyState
        const toolIdentityMatches = persistedToolRef === toolRef
        const projectedResult =
          typeof sourceResult.error === 'string'
            ? { error: STABLE_PERSISTED_TOOL_ERROR }
            : Object.hasOwn(sourceResult, 'output')
              ? { output: sanitizeToolOutputForRuntime(sourceResult.output) }
              : undefined

        if ((hasDurableOutcome || hasDurableState) && !toolIdentityMatches) {
          if (hasDurableOutcome) {
            completedToolCallResults[toolCallRef] = { error: STABLE_PERSISTED_TOOL_ERROR }
          }
          metadata.completedToolCallResults = completedToolCallResults
          metadata.toolCallStates = toolCallStates
          return {
            value: { error: STABLE_PERSISTED_TOOL_ERROR },
            event: {
              type: 'tool.call.replay_rejected',
              payload: { toolCallRef, toolRef, reason: 'tool_identity_mismatch' }
            }
          }
        }

        if (hasDurableState) {
          toolCallStates[toolCallRef] = {
            state: sourceState.state === 'completed' ? 'completed' : 'started',
            toolRef,
            ...(typeof sourceState.startedAt === 'number'
              ? { startedAt: sourceState.startedAt }
              : {}),
            ...(typeof sourceState.completedAt === 'number'
              ? { completedAt: sourceState.completedAt }
              : {})
          }
        }
        if (projectedResult) completedToolCallResults[toolCallRef] = projectedResult
        metadata.completedToolCallResults = completedToolCallResults
        metadata.toolCallStates = toolCallStates

        const value =
          sourceState.state === 'started'
            ? { error: `${INTERRUPTED_TOOL_CALL_PREFIX}${toolCallId}` }
            : sourceState.state === 'completed' && projectedResult
              ? projectedResult
              : hasDurableOutcome || hasDurableState
                ? { error: STABLE_PERSISTED_TOOL_ERROR }
                : undefined
        return {
          value,
          persist: hasDurableOutcome || hasDurableState,
          event:
            hasLegacyResult || hasLegacyState
              ? {
                  type: 'tool.call.legacy_migrated',
                  payload: { toolCallRef, toolRef }
                }
              : undefined
        }
      })
    },
    persistToolCallResult: async (runId, toolCallId, result) => {
      const toolCallRef = opaqueRuntimeReference('pi-call', toolCallId)
      await this.mutateToolCallMetadata(runId, (metadata) => {
        const completedToolCallResults = { ...toRecord(metadata.completedToolCallResults) }
        const toolCallStates = { ...toRecord(metadata.toolCallStates) }
        const currentState = toRecord(
          Object.hasOwn(toolCallStates, toolCallRef)
            ? toolCallStates[toolCallRef]
            : toolCallStates[toolCallId]
        )
        if (
          currentState.state !== 'started' ||
          !isOpaqueRuntimeReference('pi-tool', currentState.toolRef)
        ) {
          throw new Error('Tool call result has no matching durable start state')
        }
        delete completedToolCallResults[toolCallId]
        delete toolCallStates[toolCallId]
        completedToolCallResults[toolCallRef] =
          typeof toRecord(result).error === 'string'
            ? { error: STABLE_PERSISTED_TOOL_ERROR }
            : { output: sanitizeToolOutputForRuntime(toRecord(result).output) }
        metadata.completedToolCallResults = completedToolCallResults
        toolCallStates[toolCallRef] = {
          state: 'completed',
          ...(isOpaqueRuntimeReference('pi-tool', currentState.toolRef)
            ? { toolRef: currentState.toolRef }
            : {}),
          ...(typeof currentState.startedAt === 'number'
            ? { startedAt: currentState.startedAt }
            : {}),
          completedAt: Date.now()
        }
        metadata.toolCallStates = toolCallStates
        return {
          value: undefined,
          event: {
            type: 'tool.call.completed',
            payload: { toolCallRef, hasError: typeof toRecord(result).error === 'string' }
          }
        }
      })
    },
    beginToolCall: async (runId, toolCallId, toolId) => {
      const toolCallRef = opaqueRuntimeReference('pi-call', toolCallId)
      const toolRef = opaqueRuntimeReference('pi-tool', toolId)
      return await this.mutateToolCallMetadata(runId, (metadata) => {
        const toolCallStates = { ...toRecord(metadata.toolCallStates) }
        const currentState = toRecord(
          Object.hasOwn(toolCallStates, toolCallRef)
            ? toolCallStates[toolCallRef]
            : toolCallStates[toolCallId]
        )
        delete toolCallStates[toolCallId]
        if (currentState.state === 'started' || currentState.state === 'completed') {
          const persistedToolRef = isOpaqueRuntimeReference('pi-tool', currentState.toolRef)
            ? currentState.toolRef
            : typeof currentState.toolId === 'string'
              ? opaqueRuntimeReference('pi-tool', currentState.toolId)
              : undefined
          if (persistedToolRef !== toolRef) {
            metadata.toolCallStates = toolCallStates
            return {
              value: 'interrupted' as const,
              event: {
                type: 'tool.call.replay_rejected',
                payload: { toolCallRef, toolRef, reason: 'tool_identity_mismatch' }
              }
            }
          }
          toolCallStates[toolCallRef] = {
            state: currentState.state,
            toolRef,
            ...(typeof currentState.startedAt === 'number'
              ? { startedAt: currentState.startedAt }
              : {}),
            ...(typeof currentState.completedAt === 'number'
              ? { completedAt: currentState.completedAt }
              : {})
          }
          metadata.toolCallStates = toolCallStates
          return {
            value: 'interrupted' as const,
            event: { type: 'tool.call.replay_blocked', payload: { toolCallRef, toolRef } }
          }
        }
        toolCallStates[toolCallRef] = { state: 'started', toolRef, startedAt: Date.now() }
        metadata.toolCallStates = toolCallStates
        return {
          value: 'execute' as const,
          event: { type: 'tool.call.started', payload: { toolCallRef, toolRef } }
        }
      })
    },
    onApprovalConsumed: async (runId, fingerprint) => {
      const run = await aiOrchestratorStore.getOrchestratorRun(runId)
      if (!run) throw new Error(`Orchestrator run ${runId} not found`)
      await this.consumeApprovalGrant(run, fingerprint)
    }
  })

  private async mutateToolCallMetadata<T>(
    runId: string,
    mutate: (metadata: Record<string, unknown>) => {
      value: T
      persist?: boolean
      event?: { type: string; payload: Record<string, unknown> }
    }
  ): Promise<T> {
    const releaseWriteLease = this.acquireRunWriteLease(runId)
    const previous = this.toolCallMetadataMutations.get(runId) ?? Promise.resolve()
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        const run = await aiOrchestratorStore.getOrchestratorRun(runId)
        if (!run) throw new Error(`Orchestrator run ${runId} not found`)
        const metadata = projectPersistedRunMetadata(run.metadata)
        const { value, persist = true, event } = mutate(metadata)
        if (persist) {
          await aiOrchestratorStore.updateOrchestratorRun(runId, {
            metadata,
            updatedAt: Date.now()
          })
        }
        if (event) {
          await aiOrchestratorStore.appendOrchestratorEvent(runId, event.type, event.payload)
        }
        return value
      })
    this.toolCallMetadataMutations.set(runId, operation)
    try {
      return await operation
    } finally {
      if (this.toolCallMetadataMutations.get(runId) === operation)
        this.toolCallMetadataMutations.delete(runId)
      releaseWriteLease()
    }
  }

  private trackExecution<T>(operation: () => Promise<T>): Promise<T> {
    const unavailableReason = this.closing
      ? 'AI CLI orchestrator is shutting down'
      : 'AI CLI orchestrator is not initialized'
    if (this.closing || !this.initialized) return Promise.reject(new Error(unavailableReason))

    const execution = Promise.resolve().then(async () => {
      if (this.closing) throw new Error('AI CLI orchestrator is shutting down')
      return await operation()
    })
    this.activeExecutions.add(execution)
    const release = (): void => {
      this.activeExecutions.delete(execution)
    }
    void execution.then(release, release)
    return execution
  }

  private async drainExecutions(): Promise<void> {
    while (this.activeExecutions.size > 0) {
      await Promise.allSettled(Array.from(this.activeExecutions))
    }
    while (this.toolCallMetadataMutations.size > 0) {
      await Promise.allSettled(Array.from(this.toolCallMetadataMutations.values()))
    }
    while (this.pendingInputDiscards.size > 0) {
      await Promise.allSettled(Array.from(this.pendingInputDiscards))
    }
  }

  private assertPrivacyRunWritable(runId: string): void {
    if (this.privacyRunDeletionFences.has(runId)) {
      throw new Error(AI_RUN_PRIVACY_DELETION_FENCED)
    }
  }

  private acquireRunWriteLease(runId: string): () => void {
    this.assertPrivacyRunWritable(runId)
    this.runWriteLeaseCounts.set(runId, (this.runWriteLeaseCounts.get(runId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = (this.runWriteLeaseCounts.get(runId) ?? 1) - 1
      if (remaining > 0) this.runWriteLeaseCounts.set(runId, remaining)
      else this.runWriteLeaseCounts.delete(runId)
    }
  }

  private async withRunWriteLease<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const release = this.acquireRunWriteLease(runId)
    try {
      return await operation()
    } finally {
      release()
    }
  }

  private async withRunLifecycleLock<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.runLifecycleLocks.get(runId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const chain = previous.catch(() => undefined).then(() => current)
    this.runLifecycleLocks.set(runId, chain)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.runLifecycleLocks.get(runId) === chain) {
        this.runLifecycleLocks.delete(runId)
      }
    }
  }

  async initialize(): Promise<void> {
    if (this.shutdownPromise) {
      await this.shutdownPromise
      this.shutdownPromise = null
    }
    if (this.initialized) return
    this.closing = false
    for (const runId of Array.from(this.activeOrchestrationEndpoints.keys())) {
      this.revokeRunOrchestrationEndpoint(runId)
    }
    for (const sessionId of Array.from(this.sessionOrchestrationEndpoints.keys())) {
      this.revokeSessionOrchestrationEndpoint(sessionId)
    }
    this.activeOrchestrationScopes.clear()
    this.sessionOrchestrationOwners.clear()
    this.runToSessionEndpointKey.clear()
    this.orchestrationAuthorities.clear()
    this.pluginCallerRunIds.clear()
    this.suspendedForRestartRunIds.clear()
    await aiOrchestratorStore.initialize()
    await aiImportedConfigRuntime.initialize()
    const resumable = await this.recoverPersistedRuns()
    const pendingApprovalRuns = await aiOrchestratorStore
      .listOrchestratorRuns({ status: 'pending_approval', limit: 200 })
      .catch(() => [])
    const activeRunIds = new Set<string>([
      ...resumable.map((item) => item.run.id),
      ...pendingApprovalRuns.map((run) => run.id)
    ])
    await gitWorktreeManager.reapOrphans?.({ activeRunIds }).catch((error) => {
      orchestratorLog.warn('Failed to reap orphaned worktrees during startup', { error })
    })
    this.registerDelegationTool()
    this.registerImportedRuntimeTools()
    aiAutomationScheduler.setExecutor((request, automationId) =>
      this.execute(request, automationId)
    )
    try {
      if (this.closing) throw new Error('AI CLI orchestrator is shutting down')
      this.initialized = true
      await aiAutomationScheduler.initialize()
      orchestratorLog.info('AI CLI orchestrator control plane initialized')
    } catch (error) {
      this.initialized = false
      aiAutomationScheduler.stopTriggers?.()
      await this.runtimeHost.stop().catch(() => undefined)
      await this.cliRuntimeHost.stop().catch(() => undefined)
      await aiAutomationScheduler.stop().catch(() => undefined)
      throw error
    }
    // Only now: a resumed run is an execution, and the orchestrator admits none before it is up.
    // Each candidate persists its recoveryAttempts increment inside its admitted execution under
    // the per-run lifecycle lock so a failed per-run write cannot skip other candidates and
    // shutdown/cancellation never consumes a recovery budget or launches a cancelled run.
    for (const item of resumable) {
      if (this.closing) {
        if (item.reattachWorktreeId && !this.cancelledRecoveryRunIds.has(item.run.id)) {
          this.suspendedForRestartRunIds.add(item.run.id)
        }
        this.clearInMemoryRunState(item.run.id)
        continue
      }
      this.resumeInBackground(item)
    }
  }

  /**
   * A run that was `queued` or `running` when the app last stopped is picked up again when
   * `autoResumeOnStartup` is enabled and its persisted `recoveryAttempts` cap has not been hit.
   * It resumes only when everything it needs is still there - the profile and tools it was
   * granted, its input (matching the digest on the run row), and any bound managed worktree.
   * Anything less and it is interrupted cleanly with the reason recorded; nothing is guessed.
   *
   * Returns the runs to resume; `initialize` starts them once it is ready to admit executions.
   * Workspace (conversation) runs are left to their own controller, which owns their authority.
   */
  private async recoverPersistedRuns(): Promise<ResumableRun[]> {
    const recoverable = new Map<string, AiOrchestratorRunRecord>()
    for (const status of ['queued', 'running'] as const) {
      const runs = await aiOrchestratorStore.listOrchestratorRuns({ status, limit: 200 })
      for (const run of runs) {
        if (run.status === status) recoverable.set(run.id, run)
      }
    }
    if (!isAutoResumeOnStartupEnabled()) {
      for (const run of recoverable.values()) {
        await this.interruptForRestart(run, 'auto_resume_disabled')
      }
      return []
    }
    const resumable: ResumableRun[] = []
    for (const run of recoverable.values()) {
      const priorAttempts = readRecoveryAttempts(toRecord(run.metadata))
      if (priorAttempts >= MAX_ORCHESTRATOR_RECOVERY_ATTEMPTS) {
        await this.interruptForRestart(run, 'recovery_limit_reached', priorAttempts)
        continue
      }
      const prepared = await this.prepareResume(run)
      if (!prepared) {
        await this.interruptForRestart(run, 'application_restart')
        continue
      }
      prepared.recoveryAttempt = priorAttempts + 1
      resumable.push(prepared)
    }
    return resumable
  }

  private async interruptForRestart(
    run: AiOrchestratorRunRecord,
    reason:
      | 'application_restart'
      | 'auto_resume_disabled'
      | 'recovery_limit_reached' = 'application_restart',
    recoveryAttempt?: number
  ): Promise<void> {
    const interruptedAt = Date.now()
    const error =
      reason === 'auto_resume_disabled'
        ? `Run was interrupted by application restart while ${run.status} (auto-resume disabled)`
        : reason === 'recovery_limit_reached'
          ? `Run exceeded automatic startup recovery limit while ${run.status}`
          : `Run was interrupted by application restart while ${run.status}`
    await this.withRunWriteLease(run.id, async () => {
      await aiOrchestratorStore.updateOrchestratorRun(run.id, {
        status: 'interrupted',
        error,
        metadata: projectPersistedRunMetadata(run.metadata),
        completedAt: interruptedAt,
        updatedAt: interruptedAt
      })
      await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.interrupted', {
        reason,
        previousStatus: run.status,
        ...(recoveryAttempt !== undefined && recoveryAttempt > 0 ? { recoveryAttempt } : {})
      })
    })
    this.clearVolatileRunState(run.id)
  }

  /**
   * The run, with the authority it was granted and the input it was given, when it can be resumed;
   * null when it cannot. The stored input is put where `restoreRunAuthority` looks for it, and that
   * check - the same one an approved run goes through - is what compares it with the recorded
   * digest, so an input that was altered or replaced is refused there, not trusted here.
   */
  private async prepareResume(run: AiOrchestratorRunRecord): Promise<ResumableRun | null> {
    const metadata = toRecord(run.metadata)
    // A conversation turn belongs to the conversation controller, which no longer holds its
    // authority after a restart; resuming it here would run it without one.
    if (metadata.workspaceExecution === true || run.automationId || run.parentRunId) return null
    const externalCliKind = this.resolveExternalCliKind(run.profileId)
    if (metadata.requestInputPresent === true) {
      const stored = await loadRunInput(run.id)
      if (!stored) return null
      const digest =
        typeof metadata.requestInputDigest === 'string' ? metadata.requestInputDigest : ''
      this.volatileRunInputs.set(run.id, { digest, input: stored.input })
    }
    try {
      const authority = await this.restoreRunAuthority(run)
      if (externalCliKind) {
        const worktreeOptions = parseWorktreeRequestOptions(metadata.worktreeOptions) ?? undefined
        const hasRawWorktreeId =
          Object.hasOwn(metadata, 'worktreeId') && metadata.worktreeId !== undefined
        const boundWorktreeId = readSafeWorktreeId(metadata.worktreeId)
        if (hasRawWorktreeId && !boundWorktreeId) {
          this.clearVolatileRunState(run.id)
          return null
        }
        let reattachWorktreeId: string | undefined
        if (boundWorktreeId) {
          const lease = await gitWorktreeManager.reattachWorktree(boundWorktreeId, run.id)
          reattachWorktreeId = lease.worktreeId
        } else if (run.status === 'running') {
          const legacyLease = await gitWorktreeManager.findPersistedLeaseByRunId?.(run.id)
          if (legacyLease) {
            const lease = await gitWorktreeManager.reattachWorktree(legacyLease.worktreeId, run.id)
            reattachWorktreeId = lease.worktreeId
          }
        }
        return {
          run,
          ...authority,
          ...(reattachWorktreeId ? { reattachWorktreeId } : {}),
          ...(worktreeOptions ? { worktreeOptions } : {}),
          resumedFromInterruption: run.status === 'running'
        }
      }
      // Only after the authority check passed: a run that is refused never has its log read.
      const resume = await this.loadResume(run, authority.input)
      return { run, ...authority, ...(resume ? { resume } : {}) }
    } catch {
      this.clearVolatileRunState(run.id)
      return null
    }
  }

  /**
   * Where the run's log says it can continue from, or undefined when it has nothing to resume from.
   * A log that cannot be trusted - an envelope that does not open for its run and position, a
   * message out of order, a prompt that is not this run's - is deleted and the run starts over; a
   * log that can be used is cut back to the messages the resumed run keeps, and the run goes on
   * appending after them.
   */
  private async loadResume(
    run: AiOrchestratorRunRecord,
    input: unknown
  ): Promise<PiRuntimeResume | undefined> {
    try {
      const rows = await aiOrchestratorStore.listRunMessages(run.id)
      if (rows.length === 0) return undefined
      const records = await openRunRecords(run.id, rows)
      const plan = records
        ? planRunResume(records, buildObjectivePrompt(run.objective, input))
        : null
      if (!plan) {
        await aiOrchestratorStore.deleteRunMessages(run.id)
        return undefined
      }
      await aiOrchestratorStore.truncateRunMessages(run.id, plan.keepCount)
      this.runLogSeq.set(run.id, plan.keepCount)
      return { messages: plan.messages, replay: plan.replay, counters: plan.counters }
    } catch (error) {
      orchestratorLog.warn('A run message log could not be read; the run starts over', { error })
      return undefined
    }
  }

  /** Forgets everything stored for a run that is over: its input and its message log. */
  private async discardStoredRunState(runId: string): Promise<void> {
    try {
      await discardRunInput(runId)
    } catch (error) {
      orchestratorLog.warn('A run input could not be deleted', { error })
    }
    try {
      await aiOrchestratorStore.deleteRunMessages(runId)
    } catch (error) {
      orchestratorLog.warn('A run message log could not be deleted', { error })
    }
  }

  /**
   * Runs it in the background, on the same path an approved run takes. The result is recorded on the
   * run row by `executePreparedRun`; nothing here waits for it or reports it to a caller, because
   * the caller that started the run is gone.
   */
  private resumeInBackground(resumable: ResumableRun): void {
    if (this.closing || !this.initialized) return
    const {
      run,
      profile,
      allowedToolIds,
      input,
      automationPolicy,
      resume,
      reattachWorktreeId,
      worktreeOptions,
      resumedFromInterruption,
      freshContext
    } = resumable
    this.admittedRecoveryRunIds.add(run.id)
    this.cancelledRecoveryRunIds.delete(run.id)
    if (resume) this.resumePlans.set(run.id, resume)
    if (reattachWorktreeId) this.recoveryWorktreeIds.set(run.id, reattachWorktreeId)
    if (resumedFromInterruption) this.resumedExternalRunIds.add(run.id)
    const budget = resolveExecutionBudget({
      objective: run.objective,
      budget: toRecord(toRecord(run.metadata).executionBudget) as Partial<AiExecutionBudget>
    })
    const effectiveWorktreeOptions =
      worktreeOptions ?? (reattachWorktreeId ? { enabled: true } : undefined)
    const requestMetadata: Record<string, unknown> | undefined =
      automationPolicy || effectiveWorktreeOptions || freshContext
        ? {
            ...(automationPolicy ? { automationPolicy } : {}),
            ...(effectiveWorktreeOptions ? { worktree: effectiveWorktreeOptions } : {}),
            ...(freshContext ? { freshContext: true } : {})
          }
        : undefined
    const execution = this.trackExecution(async () => {
      const admittedRun = await this.withRunLifecycleLock(run.id, async () =>
        this.withRunWriteLease(run.id, async () => {
          const persistCancelled = async (metadata: Record<string, unknown>): Promise<null> => {
            const now = Date.now()
            await aiOrchestratorStore.updateOrchestratorRun(run.id, {
              status: 'cancelled',
              error: AI_RUN_CANCELLED,
              metadata,
              completedAt: now,
              updatedAt: now
            })
            this.suspendedForRestartRunIds.delete(run.id)
            try {
              await aiOrchestratorStore.appendOrchestratorEvent(
                run.id,
                'run.cancelled',
                { reason: 'Cancelled by user' },
                'warn'
              )
            } finally {
              this.clearVolatileRunState(run.id)
            }
            return null
          }

          const deferForShutdown = async (
            previousMetadata: Record<string, unknown>,
            restoreMetadata: boolean
          ): Promise<null> => {
            if (this.cancelledRecoveryRunIds.has(run.id)) {
              return await persistCancelled(previousMetadata)
            }
            if (restoreMetadata) {
              await aiOrchestratorStore.updateOrchestratorRun(run.id, {
                metadata: previousMetadata,
                updatedAt: Date.now()
              })
              if (this.cancelledRecoveryRunIds.has(run.id)) {
                return await persistCancelled(previousMetadata)
              }
            }
            if (reattachWorktreeId) {
              this.suspendedForRestartRunIds.add(run.id)
            }
            this.clearInMemoryRunState(run.id)
            return null
          }

          const latest = await aiOrchestratorStore.getOrchestratorRun(run.id)
          if (!latest || (latest.status !== 'queued' && latest.status !== 'running')) {
            this.clearInMemoryRunState(run.id)
            return null
          }
          const previousMetadata = projectPersistedRunMetadata(latest.metadata)
          if (this.cancelledRecoveryRunIds.has(run.id)) {
            return await persistCancelled(previousMetadata)
          }
          if (this.closing) {
            return await deferForShutdown(previousMetadata, false)
          }
          const currentAttempts = readRecoveryAttempts(toRecord(latest.metadata))
          if (currentAttempts >= MAX_ORCHESTRATOR_RECOVERY_ATTEMPTS) {
            this.clearInMemoryRunState(run.id)
            return null
          }
          const nextAttempt = currentAttempts + 1
          const updatedMetadata: Record<string, unknown> = {
            ...previousMetadata,
            recoveryAttempts: nextAttempt
          }
          await aiOrchestratorStore.updateOrchestratorRun(run.id, {
            metadata: updatedMetadata,
            updatedAt: Date.now()
          })
          if (this.cancelledRecoveryRunIds.has(run.id)) {
            return await persistCancelled(previousMetadata)
          }
          if (this.closing) {
            return await deferForShutdown(previousMetadata, true)
          }
          try {
            await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.resumed', {
              reason: 'application_restart',
              previousStatus: latest.status,
              recoveryAttempt: nextAttempt,
              ...(reattachWorktreeId
                ? { reusedWorktree: true, worktreeId: reattachWorktreeId }
                : {})
            })
          } catch (appendError) {
            if (this.cancelledRecoveryRunIds.has(run.id)) {
              await persistCancelled(previousMetadata).catch(() => undefined)
              return null
            }
            await aiOrchestratorStore
              .updateOrchestratorRun(run.id, {
                metadata: previousMetadata,
                updatedAt: Date.now()
              })
              .catch(() => undefined)
            if (this.cancelledRecoveryRunIds.has(run.id)) {
              await persistCancelled(previousMetadata).catch(() => undefined)
              return null
            }
            if (this.closing && reattachWorktreeId) {
              this.suspendedForRestartRunIds.add(run.id)
            }
            this.clearInMemoryRunState(run.id)
            throw appendError
          }
          if (this.cancelledRecoveryRunIds.has(run.id)) {
            return await persistCancelled(updatedMetadata)
          }
          if (this.closing) {
            return await deferForShutdown(previousMetadata, true)
          }
          return { ...latest, metadata: updatedMetadata }
        })
      )
      if (!admittedRun) return null
      return await this.executePreparedRun(
        admittedRun,
        {
          objective: admittedRun.objective,
          input,
          profileId: admittedRun.profileId,
          cwd: admittedRun.cwd,
          approved: false,
          allowedToolIds,
          sessionId: admittedRun.sessionId,
          metadata: requestMetadata,
          budget
        },
        profile,
        allowedToolIds,
        budget
      )
    })
    void execution
      .catch((error) => {
        if (this.closing && reattachWorktreeId && !this.cancelledRecoveryRunIds.has(run.id)) {
          this.suspendedForRestartRunIds.add(run.id)
        }
        this.clearInMemoryRunState(run.id)
        orchestratorLog.warn('A resumed run did not finish', { error })
      })
      .finally(() => {
        this.admittedRecoveryRunIds.delete(run.id)
        this.cancelledRecoveryRunIds.delete(run.id)
      })
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.closing = true
    this.initialized = false
    this.shutdownPromise = this.performShutdown()
    return this.shutdownPromise
  }

  private async performShutdown(): Promise<void> {
    const failures: unknown[] = []
    try {
      aiAutomationScheduler.stopTriggers?.()
    } catch (error) {
      failures.push(error)
    }
    try {
      await this.runtimeHost.stop()
    } catch (error) {
      failures.push(error)
    }
    try {
      await this.cliRuntimeHost.stop()
    } catch (error) {
      failures.push(error)
    }
    try {
      await aiAutomationScheduler.stop()
    } catch (error) {
      failures.push(error)
    }
    await this.drainExecutions()
    try {
      await gitWorktreeManager.disposeAll(
        this.suspendedForRestartRunIds.size > 0
          ? { force: false, preserveRunIds: new Set(this.suspendedForRestartRunIds) }
          : { force: false }
      )
    } catch (error) {
      failures.push(error)
    }
    for (const runId of Array.from(this.activeOrchestrationEndpoints.keys())) {
      this.revokeRunOrchestrationEndpoint(runId)
    }
    for (const sessionId of Array.from(this.sessionOrchestrationEndpoints.keys())) {
      this.revokeSessionOrchestrationEndpoint(sessionId)
    }
    this.activeOrchestrationScopes.clear()
    this.sessionOrchestrationOwners.clear()
    this.runToSessionEndpointKey.clear()
    this.orchestrationAuthorities.clear()
    this.pluginCallerRunIds.clear()
    this.suspendedForRestartRunIds.clear()
    this.recoveryWorktreeIds.clear()
    this.resumedExternalRunIds.clear()
    this.admittedRecoveryRunIds.clear()
    this.cancelledRecoveryRunIds.clear()
    this.volatileRunInputs.clear()
    this.resumePlans.clear()
    this.runLogSeq.clear()
    this.runLogBroken.clear()
    this.trustedAllowedToolIds.clear()
    this.trustedAutomationPolicies.clear()
    this.agentTaskRunIds.clear()
    if (failures.length > 0) throw failures[0]
  }

  isReady(): boolean {
    return this.initialized && (this.runtimeHost.isReady() || this.cliRuntimeHost.isReady())
  }

  isPrivacyRunProtected(runId: string): boolean {
    return (
      this.privacyRunDeletionFences.has(runId) ||
      this.runtimeHost.isRunActive(runId) ||
      this.cliRuntimeHost.isRunActive(runId) ||
      this.toolCallMetadataMutations.has(runId) ||
      (this.runWriteLeaseCounts.get(runId) ?? 0) > 0
    )
  }

  acquirePrivacyRunDeletionFence(runId: string): (() => void) | null {
    if (this.isPrivacyRunProtected(runId)) return null
    this.privacyRunDeletionFences.add(runId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.privacyRunDeletionFences.delete(runId)
    }
  }

  private clearInMemoryRunState(
    runId: string,
    options?: { preserveOrchestrationEndpoint?: boolean }
  ): void {
    if (options?.preserveOrchestrationEndpoint !== true) {
      this.revokeRunOrchestrationEndpoint(runId)
    }
    this.orchestrationAuthorities.delete(runId)
    this.pluginCallerRunIds.delete(runId)
    this.volatileRunInputs.delete(runId)
    this.trustedAllowedToolIds.delete(runId)
    this.trustedAutomationPolicies.delete(runId)
    this.trustedRunModels.delete(runId)
    this.trustedFreshContextRunIds.delete(runId)
    this.workspaceAuthorities.delete(runId)
    this.resumePlans.delete(runId)
    this.runLogSeq.delete(runId)
    this.runLogBroken.delete(runId)
    this.recoveryWorktreeIds.delete(runId)
    this.resumedExternalRunIds.delete(runId)
  }

  private clearVolatileRunState(
    runId: string,
    options?: { preserveOrchestrationEndpoint?: boolean }
  ): void {
    this.clearInMemoryRunState(runId, options)
    // The stored copies go wherever the in-memory ones do: every terminal path calls this.
    const discard = this.discardStoredRunState(runId)
    this.pendingInputDiscards.add(discard)
    void discard.finally(() => this.pendingInputDiscards.delete(discard))
  }

  private async interruptPendingRun(
    run: AiOrchestratorRunRecord,
    publicError: string
  ): Promise<AiOrchestratorRunRecord> {
    const workspace = this.workspaceAuthorities.get(run.id)
    const interruptedAt = Date.now()
    const metadata = projectPersistedRunMetadata(run.metadata)
    delete metadata.pendingApprovalFingerprint
    delete metadata.pendingApprovalKind
    delete metadata.pendingApprovalReason
    delete metadata.approvalGrantFingerprint
    delete metadata.approvalGrantAt
    const interrupted: AiOrchestratorRunRecord = {
      ...run,
      status: 'interrupted',
      error: publicError,
      approvalReason: undefined,
      metadata,
      completedAt: interruptedAt,
      updatedAt: interruptedAt
    }
    await this.withRunWriteLease(run.id, async () => {
      await aiOrchestratorStore.updateOrchestratorRun(run.id, interrupted)
      await aiOrchestratorStore.appendOrchestratorEvent(
        run.id,
        'run.interrupted',
        {
          reason:
            publicError === AI_RUN_INPUT_UNAVAILABLE ? 'input_unavailable' : 'authority_changed'
        },
        'warn'
      )
    })
    this.clearVolatileRunState(run.id)
    await workspace?.onRunResult?.(interrupted)
    return interrupted
  }

  private async restoreRunAuthority(run: AiOrchestratorRunRecord): Promise<{
    profile: AiAgentProfile
    allowedToolIds: string[]
    automationPolicy?: AiAutomationPolicy
    input?: unknown
    model?: string
    freshContext?: boolean
  }> {
    const metadata = toRecord(run.metadata)
    if (metadata.workspaceExecution === true) {
      const workspace = this.workspaceAuthorities.get(run.id)
      if (!workspace) throw new Error(AI_RUN_AUTHORITY_CHANGED)
      await workspace.assertAuthority()
    }
    const profile = await aiOrchestratorStore.getProfile(run.profileId)
    if (!profile || !profile.enabled) throw new Error(AI_RUN_AUTHORITY_CHANGED)
    const allowedToolIds = resolvePersistedAllowedToolIds(metadata, profile)

    let automationPolicy = this.trustedAutomationPolicies.get(run.id)
    const expectedPolicyDigest =
      typeof metadata.automationPolicyDigest === 'string'
        ? metadata.automationPolicyDigest
        : undefined
    if (run.automationId) {
      const definition = await aiOrchestratorStore.getAutomation(run.automationId)
      if (!definition || !definition.enabled) throw new Error(AI_RUN_AUTHORITY_CHANGED)
      const currentPolicy = normalizeAutomationPolicy(definition, definition.policy)
      if (
        metadata.automationAuthorityVersion !== definition.updatedAt ||
        metadata.automationPolicyVersion !== currentPolicy.version ||
        expectedPolicyDigest !== automationPolicyDigest(currentPolicy)
      ) {
        throw new Error(AI_RUN_AUTHORITY_CHANGED)
      }
      automationPolicy = currentPolicy
    } else if (expectedPolicyDigest) {
      if (
        !automationPolicy ||
        metadata.automationPolicyVersion !== automationPolicy.version ||
        expectedPolicyDigest !== automationPolicyDigest(automationPolicy)
      ) {
        throw new Error(AI_RUN_AUTHORITY_CHANGED)
      }
    } else if (automationPolicy) {
      throw new Error(AI_RUN_AUTHORITY_CHANGED)
    }

    const inputPresent = metadata.requestInputPresent
    if (typeof inputPresent !== 'boolean') throw new Error(AI_RUN_AUTHORITY_CHANGED)
    let input: unknown
    if (inputPresent) {
      const expectedInputDigest =
        typeof metadata.requestInputDigest === 'string' ? metadata.requestInputDigest : ''
      if (!/^[a-f0-9]{64}$/.test(expectedInputDigest)) {
        throw new Error(AI_RUN_AUTHORITY_CHANGED)
      }
      const volatileInput = this.volatileRunInputs.get(run.id)
      if (
        volatileInput &&
        volatileInput.digest === expectedInputDigest &&
        digestStructuredValue(volatileInput.input) === expectedInputDigest
      ) {
        input = volatileInput.input
      } else if (run.automationId) {
        const definition = await aiOrchestratorStore.getAutomation(run.automationId)
        if (
          !definition ||
          definition.input === undefined ||
          digestStructuredValue(definition.input) !== expectedInputDigest
        ) {
          throw new Error(AI_RUN_INPUT_UNAVAILABLE)
        }
        input = definition.input
        this.volatileRunInputs.set(run.id, { digest: expectedInputDigest, input })
      } else {
        throw new Error(AI_RUN_INPUT_UNAVAILABLE)
      }
    } else if (metadata.requestInputDigest !== undefined) {
      throw new Error(AI_RUN_AUTHORITY_CHANGED)
    }

    const rawTrustedModel = metadata.trustedModel
    let trustedModel: string | undefined
    if (rawTrustedModel !== undefined) {
      if (typeof rawTrustedModel !== 'string' || !rawTrustedModel.trim()) {
        throw new Error(AI_RUN_AUTHORITY_CHANGED)
      }
      trustedModel = rawTrustedModel.trim()
      this.trustedRunModels.set(run.id, trustedModel)
    }

    const rawFreshContext = metadata.freshContext
    let freshContext = false
    if (rawFreshContext !== undefined) {
      if (typeof rawFreshContext !== 'boolean') {
        throw new Error(AI_RUN_AUTHORITY_CHANGED)
      }
      freshContext = rawFreshContext
      if (freshContext) this.trustedFreshContextRunIds.add(run.id)
    }

    this.trustedAllowedToolIds.set(run.id, Object.freeze([...allowedToolIds]))
    if (automationPolicy) this.trustedAutomationPolicies.set(run.id, automationPolicy)
    return {
      profile,
      allowedToolIds,
      automationPolicy,
      input,
      model: trustedModel,
      ...(freshContext ? { freshContext: true } : {})
    }
  }

  /** Main-only orchestrated session dispatch with authoritative server-derived scope. */
  executeOrchestrated(
    request: AiOrchestratorExecuteRequest,
    scope: Omit<SessionTokenScope, 'callerRunId'>,
    options?: { runId?: string }
  ): Promise<AiOrchestratorRunRecord> {
    if (request.sessionId && request.sessionId !== scope.callerSessionId) {
      throw new Error(AI_RUN_AUTHORITY_CHANGED)
    }
    return this.trackExecution(() =>
      this.executeWithAuthority(
        { ...request, sessionId: scope.callerSessionId },
        undefined,
        undefined,
        undefined,
        options?.runId,
        undefined,
        scope
      )
    )
  }

  /** Workspace authority is supplied only by the Main conversation controller. */
  executeWorkspace(
    request: AiOrchestratorExecuteRequest,
    workspace: PiWorkspaceAuthority,
    options?: {
      runId?: string
      orchestrationScope?: Omit<SessionTokenScope, 'callerRunId'>
    }
  ): Promise<AiOrchestratorRunRecord> {
    if (request.sessionId && request.sessionId !== workspace.conversationId) {
      throw new Error(AI_RUN_AUTHORITY_CHANGED)
    }
    if (
      options?.orchestrationScope &&
      options.orchestrationScope.callerSessionId !== workspace.conversationId
    ) {
      throw new Error(AI_RUN_AUTHORITY_CHANGED)
    }
    return this.trackExecution(() =>
      this.executeWithAuthority(
        { ...request, sessionId: workspace.conversationId },
        undefined,
        undefined,
        undefined,
        options?.runId,
        workspace,
        options?.orchestrationScope
      )
    )
  }

  execute(
    request: AiOrchestratorExecuteRequest,
    automationId?: string
  ): Promise<AiOrchestratorRunRecord> {
    return this.trackExecution(() => this.executeInternal(request, automationId))
  }

  private async executeInternal(
    request: AiOrchestratorExecuteRequest,
    automationId?: string
  ): Promise<AiOrchestratorRunRecord> {
    if (!automationId) return await this.executeWithAuthority(request)
    const definition = await aiOrchestratorStore.getAutomation(automationId)
    if (!definition || !definition.enabled) {
      throw new Error(`Automation ${automationId} is unavailable`)
    }
    const policy = normalizeAutomationPolicy(definition, definition.policy)
    return await this.executeWithAuthority(
      {
        ...request,
        objective: definition.objective,
        input: definition.input,
        profileId: definition.profileId,
        cwd: definition.cwd,
        timeoutMs: Math.min(definition.timeoutMs ?? policy.timeoutMs, policy.timeoutMs),
        allowedToolIds: policy.allowedToolIds,
        budget: policy.budget
      },
      automationId,
      policy,
      definition.updatedAt
    )
  }

  private async executeWithAuthority(
    request: AiOrchestratorExecuteRequest,
    automationId?: string,
    automationPolicy?: AiAutomationPolicy,
    automationAuthorityVersion?: number,
    admittedRunId?: string,
    workspace?: PiWorkspaceAuthority,
    orchestrationScope?: Omit<SessionTokenScope, 'callerRunId'>
  ): Promise<AiOrchestratorRunRecord> {
    if (this.closing) throw createRunInterruptedError()
    if (!this.initialized) throw new Error('AI CLI orchestrator is not initialized')
    const objective = String(request.objective || '').trim()
    if (!objective) throw new Error('Objective is required')
    const rawMetadata = toRecord(request.metadata)
    const isPluginCaller =
      typeof rawMetadata.caller === 'string' && rawMetadata.caller.trim().startsWith('plugin:')
    const pluginHasSystemShell = readMetadataPluginSystemShellGrant(rawMetadata)
    if (isPluginCaller && request.profileId && request.profileId.startsWith('profile:cli:')) {
      throw new Error('AGENT_PROFILE_FORBIDDEN')
    }
    const effectiveProfileId = isPluginCaller
      ? DEFAULT_PROFILE_ID
      : request.profileId || DEFAULT_PROFILE_ID
    const profile = await aiOrchestratorStore.getProfile(effectiveProfileId)
    if (!profile || !profile.enabled) {
      throw new Error(`Agent profile ${effectiveProfileId} is unavailable`)
    }
    await workspace?.assertAuthority()
    const runtimeProvider = profile.runtimeProvider
    const authorityToolIds = automationPolicy
      ? intersectTools(automationPolicy.allowedToolIds, request.allowedToolIds)
      : request.allowedToolIds
    const SHELL_TOOL_IDS = new Set(['system.exec', 'bash'])
    const baseAllowedToolIds = intersectTools(profile.allowedToolIds, authorityToolIds)
    const allowedToolIds =
      isPluginCaller && !pluginHasSystemShell
        ? baseAllowedToolIds.filter((toolId) => !SHELL_TOOL_IDS.has(toolId))
        : baseAllowedToolIds
    const requestedCwd = resolve((isPluginCaller ? undefined : request.cwd) || process.cwd())
    const cwd = await realpath(requestedCwd).catch(() => requestedCwd)
    await aiImportedConfigRuntime.assertAgentProfileVisible(profile.id, cwd)
    const budget = resolveExecutionBudget(request)
    const now = Date.now()
    const runId = admittedRunId ?? createOrchestratorRunId()
    const requestInputPresent = request.input !== undefined
    const requestInputDigest = requestInputPresent
      ? digestStructuredValue(request.input)
      : undefined
    const worktreeOption = parseWorktreeRequestOptions(toRecord(request.metadata).worktree)
    const requestedModel =
      !isPluginCaller && typeof rawMetadata.model === 'string' && rawMetadata.model.trim()
        ? rawMetadata.model.trim()
        : undefined
    const freshContext = !isPluginCaller && rawMetadata.freshContext === true
    const authorizedWorkspaceRoot =
      workspace?.worktreeRoot && workspace.worktreeRoot.trim()
        ? workspace.worktreeRoot.trim()
        : undefined
    const run: AiOrchestratorRunRecord = {
      id: runId,
      automationId,
      sessionId: request.sessionId || randomUUID(),
      objective,
      profileId: profile.id,
      runtimeProvider,
      cwd,
      status: 'queued',
      metadata: {
        schemaVersion: AI_RUN_METADATA_SCHEMA_VERSION,
        ...(workspace ? { workspaceExecution: true } : {}),
        ...(authorizedWorkspaceRoot ? { authorizedWorkspaceRoot } : {}),
        ...(requestedModel ? { trustedModel: requestedModel } : {}),
        ...(freshContext ? { freshContext: true } : {}),
        executionBudget: budget,
        allowedToolRefs: toAllowedToolRefs(allowedToolIds),
        requestInputPresent,
        ...(requestInputDigest ? { requestInputDigest } : {}),
        ...(worktreeOption ? { worktreeOptions: worktreeOption } : {}),
        profileAuthorityVersion: profile.updatedAt,
        profileAuthorityDigest: profileAuthorityDigest(profile),
        ...(automationPolicy
          ? {
              automationPolicyVersion: automationPolicy.version,
              automationPolicyDigest: automationPolicyDigest(automationPolicy),
              ...(automationAuthorityVersion === undefined ? {} : { automationAuthorityVersion })
            }
          : {})
      },
      parentRunId: request.parentRunId,
      createdAt: now,
      updatedAt: now
    }
    if (requestInputPresent && requestInputDigest) {
      this.volatileRunInputs.set(run.id, { digest: requestInputDigest, input: request.input })
      // Written before the run is announced, so a crash at any later point finds it. A run whose
      // input cannot be stored still executes; it just cannot be resumed after a restart.
      if (!(await saveRunInput(run.id, request.input))) {
        orchestratorLog.warn('Run input was not stored; this run cannot resume after a restart')
      }
    }
    this.trustedAllowedToolIds.set(run.id, Object.freeze([...allowedToolIds]))
    if (automationPolicy) this.trustedAutomationPolicies.set(run.id, automationPolicy)
    if (workspace) this.workspaceAuthorities.set(run.id, workspace)
    if (isPluginCaller) this.pluginCallerRunIds.add(run.id)
    else if (orchestrationScope) {
      this.orchestrationAuthorities.set(run.id, { ...orchestrationScope })
    }
    await this.withRunWriteLease(run.id, async () => {
      try {
        await aiOrchestratorStore.createOrchestratorRun(run)
      } catch (error) {
        this.clearVolatileRunState(run.id)
        throw error
      }
      await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.queued', {
        runtimeProvider,
        profileId: profile.id,
        automationId
      })
    })
    await workspace?.onRunCreated?.(run)

    const bridgeTuffMcp = !isPluginCaller && rawMetadata.bridgeTuffMcp === true
    const permissionMode = !isPluginCaller
      ? normalizeTrustedPermissionMode(rawMetadata.permissionMode)
      : undefined
    const claudePermissionMode = !isPluginCaller
      ? normalizeClaudePermissionMode(rawMetadata.claudePermissionMode)
      : undefined
    if (requestedModel) {
      this.trustedRunModels.set(run.id, requestedModel)
    }
    if (freshContext) {
      this.trustedFreshContextRunIds.add(run.id)
    }
    const worktreeId =
      !isPluginCaller && typeof rawMetadata.worktreeId === 'string' && rawMetadata.worktreeId.trim()
        ? rawMetadata.worktreeId.trim()
        : undefined
    const taskId =
      !isPluginCaller && typeof rawMetadata.taskId === 'string' && rawMetadata.taskId.trim()
        ? rawMetadata.taskId.trim()
        : undefined
    const dispatchKind =
      !isPluginCaller &&
      typeof rawMetadata.dispatchKind === 'string' &&
      rawMetadata.dispatchKind.trim()
        ? rawMetadata.dispatchKind.trim()
        : undefined
    const upstreamTasks =
      !isPluginCaller && Array.isArray(rawMetadata.upstreamTasks)
        ? rawMetadata.upstreamTasks
        : undefined
    const outputSchema =
      !isPluginCaller &&
      rawMetadata.outputSchema &&
      typeof rawMetadata.outputSchema === 'object' &&
      !Array.isArray(rawMetadata.outputSchema)
        ? (rawMetadata.outputSchema as Record<string, unknown>)
        : undefined
    const preparedMetadataObj: Record<string, unknown> = {
      ...(automationPolicy ? { automationPolicy } : {}),
      ...(worktreeOption ? { worktree: worktreeOption } : {}),
      ...(bridgeTuffMcp ? { bridgeTuffMcp: true } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(claudePermissionMode ? { claudePermissionMode } : {}),
      ...(requestedModel ? { model: requestedModel } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(dispatchKind ? { dispatchKind } : {}),
      ...(upstreamTasks ? { upstreamTasks } : {}),
      ...(outputSchema ? { outputSchema } : {}),
      ...(freshContext ? { freshContext: true } : {})
    }
    const preparedMetadata: Record<string, unknown> | undefined =
      Object.keys(preparedMetadataObj).length > 0 ? preparedMetadataObj : undefined
    const result = await this.executePreparedRun(
      run,
      {
        ...request,
        objective,
        cwd,
        approved: false,
        allowedToolIds,
        budget,
        metadata: preparedMetadata
      },
      profile,
      allowedToolIds,
      budget
    )
    const failureDetail = this.failureDetails.get(result.id)
    this.failureDetails.delete(result.id)
    await workspace?.onRunResult?.(result, failureDetail)
    return result
  }

  approveRun(runId: string): Promise<AiOrchestratorRunRecord> {
    return this.trackExecution(() => this.approveRunInternal(runId))
  }

  private async approveRunInternal(runId: string): Promise<AiOrchestratorRunRecord> {
    const run = await aiOrchestratorStore.getOrchestratorRun(runId)
    if (!run) throw new Error(`Orchestrator run ${runId} not found`)
    if (run.status !== 'pending_approval')
      throw new Error(`Orchestrator run ${runId} is not pending approval`)
    const workspace = this.workspaceAuthorities.get(runId)
    let authority: {
      profile: AiAgentProfile
      allowedToolIds: string[]
      automationPolicy?: AiAutomationPolicy
      input?: unknown
      model?: string
      freshContext?: boolean
    }
    try {
      authority = await this.restoreRunAuthority(run)
    } catch (error) {
      const publicError =
        error instanceof Error && error.message === AI_RUN_INPUT_UNAVAILABLE
          ? AI_RUN_INPUT_UNAVAILABLE
          : AI_RUN_AUTHORITY_CHANGED
      return await this.interruptPendingRun(run, publicError)
    }
    const pendingFingerprint =
      typeof run.metadata?.pendingApprovalFingerprint === 'string'
        ? run.metadata.pendingApprovalFingerprint
        : ''
    if (!pendingFingerprint)
      throw new Error(`Orchestrator run ${runId} has no approvable pending requirement`)
    const approvedAt = Date.now()
    const metadata = projectPersistedRunMetadata(run.metadata)
    delete metadata.approved
    delete metadata.approvalGranted
    delete metadata.approvedAt
    delete metadata.pendingApprovalFingerprint
    delete metadata.pendingApprovalKind
    delete metadata.pendingApprovalReason
    metadata.approvalGrantFingerprint = pendingFingerprint
    metadata.approvalGrantAt = approvedAt
    const budget = resolveExecutionBudget({
      objective: run.objective,
      budget: toRecord(metadata.executionBudget) as Partial<AiExecutionBudget>
    })
    const allowedToolIds = authority.allowedToolIds
    const pendingKind =
      typeof run.metadata?.pendingApprovalKind === 'string' ? run.metadata.pendingApprovalKind : ''
    const approvedRun: AiOrchestratorRunRecord = {
      ...run,
      status: 'queued',
      error: undefined,
      approvalReason: undefined,
      delegationPlan:
        pendingKind === 'delegation' && run.delegationPlan
          ? { ...run.delegationPlan, status: 'approved', approvedAt }
          : run.delegationPlan,
      metadata,
      updatedAt: approvedAt
    }
    await this.withRunWriteLease(run.id, async () => {
      await aiOrchestratorStore.updateOrchestratorRun(run.id, approvedRun)
      await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.approved', {
        approvalFingerprint: pendingFingerprint,
        approvalKind: pendingKind || 'unknown',
        delegationPlanId: approvedRun.delegationPlan?.planId
      })
    })
    const trustedModel = authority.model ?? this.trustedRunModels.get(run.id)
    const freshContext =
      authority.freshContext === true || this.trustedFreshContextRunIds.has(run.id)
    const result = await this.executePreparedRun(
      approvedRun,
      {
        objective: run.objective,
        input: authority.input,
        profileId: run.profileId,
        cwd: run.cwd,
        approved: false,
        allowedToolIds,
        sessionId: run.sessionId,
        metadata: {
          ...(authority.automationPolicy ? { automationPolicy: authority.automationPolicy } : {}),
          ...(trustedModel ? { model: trustedModel } : {}),
          ...(freshContext ? { freshContext: true } : {}),
          approvalGrantFingerprint: pendingFingerprint
        },
        parentRunId: run.parentRunId,
        budget
      },
      authority.profile,
      allowedToolIds,
      budget
    )
    const failureDetail = this.failureDetails.get(result.id)
    this.failureDetails.delete(result.id)
    await workspace?.onRunResult?.(result, failureDetail)
    return result
  }

  private async executePreparedRun(
    run: AiOrchestratorRunRecord,
    request: AiOrchestratorExecuteRequest,
    profile: AiAgentProfile,
    allowedToolIds: string[],
    budget: AiExecutionBudget
  ): Promise<AiOrchestratorRunRecord> {
    const releaseWriteLease = this.acquireRunWriteLease(run.id)
    const workspace = this.workspaceAuthorities.get(run.id)
    const sessionEndpointKey = workspace?.conversationId?.trim() || run.sessionId
    let runCompletedCleanly = false
    let resolvedExternalCliKind: CliRuntimeKind | null = null
    try {
      const startedAt = Date.now()
      try {
        if (this.cancelledRecoveryRunIds.has(run.id)) throw createRunCancelledError()
        await aiOrchestratorStore.updateOrchestratorRun(run.id, {
          status: 'running',
          startedAt,
          metadata: run.metadata,
          delegationPlan: run.delegationPlan
        })
        await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.started')

        await workspace?.assertAuthority()
        const externalCliKind = this.resolveExternalCliKind(profile.id)
        resolvedExternalCliKind = externalCliKind
        const useExternalCliRuntime = externalCliKind !== null
        const requestMeta = toRecord(request.metadata)
        const isPluginRun = this.pluginCallerRunIds.has(run.id)
        const freshContext = !isPluginRun && requestMeta.freshContext === true
        const history = freshContext
          ? []
          : (workspace?.history ??
            (await aiOrchestratorStore.listSessionHistory(run.sessionId, run.id)))
        let runtimeProfile: AiAgentProfile
        if (useExternalCliRuntime) {
          // Strict Zero-Interference Boundary: external CLIs (`profile:cli:*`) run with their own
          // native prompts & config — never inject Tuff/Pi system prompts, OpenUI, or TDS prompts.
          runtimeProfile = {
            ...profile,
            systemPrompt: undefined
          }
        } else {
          const importedSystemPrompt = await aiImportedConfigRuntime.buildSystemPrompt(
            profile,
            run.cwd,
            run.objective
          )
          runtimeProfile = {
            ...profile,
            // Workspace authority is Main-owned; renderer/plugin metadata cannot opt into Home UI.
            systemPrompt: [
              profile.systemPrompt,
              importedSystemPrompt,
              workspace ? openUIPrompt() : '',
              workspace && shouldInjectTdsDesignPrompt(run.objective) ? tdsDesignArtifactPrompt : ''
            ]
              .filter(Boolean)
              .join('\n\n')
          }
        }
        if (this.closing) throw createRunInterruptedError()
        if (this.cancelledRecoveryRunIds.has(run.id)) throw createRunCancelledError()
        this.admittedRecoveryRunIds.delete(run.id)
        const resume = !useExternalCliRuntime ? this.resumePlans.get(run.id) : undefined
        this.resumePlans.delete(run.id)
        const reattachWorktreeId = this.recoveryWorktreeIds.get(run.id)
        this.recoveryWorktreeIds.delete(run.id)
        const resumedFromInterruption = this.resumedExternalRunIds.delete(run.id)
        const cliRuntimeOptions: CliExecuteRuntimeOptions | undefined =
          reattachWorktreeId || resumedFromInterruption || freshContext
            ? {
                ...(reattachWorktreeId ? { reattachWorktreeId } : {}),
                ...(resumedFromInterruption ? { resumedFromInterruption } : {}),
                ...(freshContext ? { freshContext: true } : {})
              }
            : undefined

        let orchestrationScope: SessionTokenScope | null = null
        let piRuntimeOptions: PiExecuteRuntimeOptions | undefined
        const bridge = this.orchestrationBridge
        const requestedModel =
          typeof requestMeta.model === 'string' && requestMeta.model.trim()
            ? requestMeta.model.trim()
            : undefined
        if (requestedModel && !workspace?.model) {
          runtimeProfile = {
            ...runtimeProfile,
            modelPreference: [
              requestedModel,
              ...(runtimeProfile.modelPreference ?? []).filter((entry) => entry !== requestedModel)
            ]
          }
        }
        const activeAutomationPolicy = requestMeta.automationPolicy as
          | AiAutomationPolicy
          | undefined
        const automationAllowsOrchestration =
          !activeAutomationPolicy ||
          activeAutomationPolicy.allowedMcpServerIds.includes('tuff-orchestrator') ||
          activeAutomationPolicy.allowedMcpServerIds.includes('tuff-host')
        if (
          !isPluginRun &&
          automationAllowsOrchestration &&
          bridge &&
          (bridge.isEnabled() || requestMeta.bridgeTuffMcp === true)
        ) {
          const explicitAuthority = this.orchestrationAuthorities.get(run.id)
          const fallbackCeiling: SessionPermissionLevel =
            toolGatewayModule.getGatewayState().mode === 'full' ? 'full' : 'review'
          orchestrationScope = explicitAuthority
            ? { ...explicitAuthority, callerRunId: run.id }
            : await bridge.resolveSessionScope({
                sessionId: sessionEndpointKey,
                runId: run.id,
                fallbackPermissionCeiling: fallbackCeiling
              })
          this.activeOrchestrationScopes.set(run.id, orchestrationScope)

          // Only external CLI subprocesses require an HTTP loopback Orchestrator MCP endpoint.
          // Built-in Pi invokes orchestration tools directly in-process via `dispatcher`.
          if (useExternalCliRuntime) {
            await this.acquireExternalCliOrchestrationEndpoint(
              bridge,
              sessionEndpointKey,
              run.id,
              orchestrationScope
            )
          }
        }

        const piTools = useExternalCliRuntime ? [] : resolvePiRuntimeToolSpecs(allowedToolIds)
        if (!useExternalCliRuntime && orchestrationScope && bridge) {
          const dispatcher = bridge.getDispatcher()
          if (dispatcher) {
            // Avoid exposing legacy synchronous `agent.delegate` alongside the canonical
            // async Task DAG `tuff_task_delegate` tool on the same Pi turn.
            for (let i = piTools.length - 1; i >= 0; i -= 1) {
              if (piTools[i]?.id === 'agent.delegate') {
                piTools.splice(i, 1)
              }
            }
            const exposureContext = dispatcher.resolveToolExposureContext
              ? await dispatcher.resolveToolExposureContext(orchestrationScope)
              : undefined
            const existingIds = new Set(piTools.map((tool) => tool.id))
            for (const spec of resolveOrchestrationPiRuntimeToolSpecs(exposureContext)) {
              if (!existingIds.has(spec.id)) {
                piTools.push(spec)
                existingIds.add(spec.id)
              }
            }
            piRuntimeOptions = {
              orchestration: {
                scope: orchestrationScope,
                dispatcher
              }
            }
            const rolePrompt = buildPiOrchestrationRolePrompt(orchestrationScope)
            runtimeProfile = {
              ...runtimeProfile,
              systemPrompt: [runtimeProfile.systemPrompt, rolePrompt].filter(Boolean).join('\n\n')
            }
          }
        }

        const startPayload = {
          run: { ...run, status: 'running' as const, startedAt, updatedAt: startedAt },
          request,
          profile: runtimeProfile,
          tools: piTools,
          history,
          ...(resume ? { resume } : {}),
          budget
        }
        const result = useExternalCliRuntime
          ? await this.cliRuntimeHost.execute(startPayload, workspace, cliRuntimeOptions)
          : await this.runtimeHost.execute(startPayload, workspace, piRuntimeOptions)
        runCompletedCleanly = true
        const completedAt = Date.now()
        const persisted = await aiOrchestratorStore.getOrchestratorRun(run.id)
        const metadata = projectPersistedRunMetadata(persisted?.metadata ?? run.metadata)
        delete metadata.approvalGrantFingerprint
        delete metadata.approvalGrantAt
        await aiOrchestratorStore.updateOrchestratorRun(run.id, {
          status: 'completed',
          output: result.output,
          usage: result.usage,
          metadata,
          completedAt
        })
        await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.completed', {
          outputLength: result.output.length,
          usage: result.usage
        })
        this.clearVolatileRunState(run.id, { preserveOrchestrationEndpoint: true })
        return {
          ...run,
          status: 'completed',
          output: result.output,
          usage: result.usage,
          startedAt,
          completedAt,
          updatedAt: completedAt
        }
      } catch (error) {
        const approvalRequirement = approvalRequirementFromControlError(error)
        const status = approvalRequirement
          ? 'pending_approval'
          : isRunCancelledControlError(error)
            ? 'cancelled'
            : isInterruptedToolCallControlError(error) || isRunInterruptedControlError(error)
              ? 'interrupted'
              : 'failed'
        const approvalReason =
          status === 'pending_approval' ? approvalRequirement?.reason : undefined
        const publicError = approvalRequirement
          ? approvalRequirement.reason
          : status === 'cancelled'
            ? AI_RUN_CANCELLED
            : status === 'interrupted'
              ? AI_RUN_INTERRUPTED
              : isRunUsageLimitedError(error)
                ? AI_RUN_USAGE_LIMIT_REACHED
                : AI_RUN_FAILED
        // The record keeps the fixed code; the cause goes to the conversation that started the run
        // (in memory, redacted) and to the local log, so a failed turn says why it failed.
        if (status === 'failed' && publicError === AI_RUN_FAILED) {
          const detail = readRunFailureDetail(error)
          orchestratorLog.error(`Agent run ${run.id} failed: ${detail ?? 'no reason reported'}`)
          if (workspace && detail) this.failureDetails.set(run.id, detail)
        }
        const persisted = await aiOrchestratorStore.getOrchestratorRun(run.id)
        const metadata = projectPersistedRunMetadata(persisted?.metadata ?? run.metadata)
        const preserveForRestart =
          this.closing &&
          isRunInterruptedControlError(error) &&
          !isInterruptedToolCallControlError(error) &&
          isAutoResumeOnStartupEnabled() &&
          metadata.workspaceExecution !== true &&
          !run.automationId &&
          !run.parentRunId &&
          readRecoveryAttempts(metadata) < MAX_ORCHESTRATOR_RECOVERY_ATTEMPTS

        if (preserveForRestart) {
          const worktreeId = readSafeWorktreeId(metadata.worktreeId)
          this.suspendedForRestartRunIds.add(run.id)
          await aiOrchestratorStore.appendOrchestratorEvent(
            run.id,
            'run.suspended_for_restart',
            {
              reason: 'application_restart',
              previousStatus: 'running',
              recoveryAttempt: readRecoveryAttempts(metadata),
              ...(worktreeId ? { worktreeId } : {})
            },
            'info'
          )
          this.clearInMemoryRunState(run.id)
          const suspendedAt = Date.now()
          return {
            ...run,
            status: 'interrupted',
            error: AI_RUN_INTERRUPTED,
            delegationPlan: persisted?.delegationPlan,
            startedAt,
            completedAt: suspendedAt,
            updatedAt: suspendedAt
          }
        }

        const completedAt = status === 'pending_approval' ? undefined : Date.now()
        delete metadata.approved
        delete metadata.approvalGranted
        delete metadata.approvedAt
        delete metadata.approvalGrantFingerprint
        if (approvalRequirement && status === 'pending_approval') {
          metadata.pendingApprovalFingerprint = approvalRequirement.fingerprint
          metadata.pendingApprovalKind = approvalRequirement.kind
          metadata.pendingApprovalReason = approvalRequirement.reason
        } else {
          delete metadata.pendingApprovalFingerprint
          delete metadata.pendingApprovalKind
          delete metadata.pendingApprovalReason
        }
        await aiOrchestratorStore.updateOrchestratorRun(run.id, {
          status,
          error: publicError,
          approvalReason,
          metadata,
          delegationPlan: persisted?.delegationPlan,
          ...(completedAt ? { completedAt } : {})
        })
        await aiOrchestratorStore.appendOrchestratorEvent(
          run.id,
          `run.${status}`,
          {
            error: publicError,
            approvalReason,
            approvalFingerprint: approvalRequirement?.fingerprint,
            approvalKind: approvalRequirement?.kind
          },
          status === 'failed' ? 'error' : 'warn'
        )
        if (status !== 'pending_approval') this.clearVolatileRunState(run.id)
        return {
          ...run,
          status,
          error: publicError,
          approvalReason,
          delegationPlan: persisted?.delegationPlan,
          startedAt,
          completedAt,
          updatedAt: completedAt ?? Date.now()
        }
      }
    } finally {
      this.finalizeRunOrchestrationEndpoint(
        run.id,
        sessionEndpointKey,
        resolvedExternalCliKind,
        runCompletedCleanly
      )
      this.orchestrationAuthorities.delete(run.id)
      this.pluginCallerRunIds.delete(run.id)
      releaseWriteLease()
    }
  }

  async cancelSessionRuns(sessionId: string): Promise<number> {
    this.revokeSessionOrchestrationEndpoint(sessionId)
    const runs = await this.listRuns({ limit: 200 })
    const cancellable = runs.filter(
      (run) =>
        run.sessionId === sessionId &&
        (run.status === 'running' || run.status === 'queued' || run.status === 'pending_approval')
    )
    const results = await Promise.all(cancellable.map((run) => this.cancelPersistedRun(run.id)))
    return results.filter(Boolean).length
  }
  cancel(runId: string): boolean {
    this.revokeRunOrchestrationEndpoint(runId)
    if (this.cliRuntimeHost.cancel(runId) || this.runtimeHost.cancel(runId)) {
      return true
    }
    if (this.admittedRecoveryRunIds.has(runId)) {
      this.cancelledRecoveryRunIds.add(runId)
      return true
    }
    return false
  }

  async cancelRun(runId: string): Promise<boolean> {
    this.revokeRunOrchestrationEndpoint(runId)
    const cancelledPersisted = await this.cancelPersistedRun(runId)
    if (cancelledPersisted) return true
    return this.cancel(runId)
  }

  /**
   * Sync pending mid-turn steer items into an active run.
   * Routes to `CliAgentRuntimeHost` when the run is active on an external CLI,
   * otherwise delegates to `PiAgentRuntimeHost`.
   */
  syncRunSteers(
    runId: string,
    items: PiRuntimeSteerItem[],
    attachmentsById?: ReadonlyMap<string, IntelligenceMessageAttachment[]>
  ): boolean {
    if (this.cliRuntimeHost.isRunActive(runId)) {
      return this.cliRuntimeHost.syncSteers(runId, items, attachmentsById)
    }
    return this.runtimeHost.syncSteers(runId, items, attachmentsById)
  }

  /**
   * Append a single mid-turn steer item to an active run without overwriting
   * earlier unconsumed steers.
   */
  appendRunSteer(
    runId: string,
    item: PiRuntimeSteerItem,
    attachments?: IntelligenceMessageAttachment[]
  ): boolean {
    if (this.cliRuntimeHost.isRunActive(runId)) {
      return this.cliRuntimeHost.appendSteer(runId, item, attachments)
    }
    return this.runtimeHost.appendSteer(runId, item, attachments)
  }

  getRunWorktreeLease(runId: string): WorktreeLease | undefined {
    return this.cliRuntimeHost.getRunWorktreeLease(runId)
  }

  async getRunWorktreeDiff(
    runId: string,
    options?: { maxBytes?: number }
  ): Promise<WorktreeDiffResult | null> {
    return await this.cliRuntimeHost.getRunWorktreeDiff(runId, options)
  }

  async releaseRunWorktree(
    runId: string,
    options?: ReleaseWorktreeOptions
  ): Promise<ReleaseWorktreeResult | null> {
    return await this.cliRuntimeHost.releaseRunWorktree(runId, options)
  }

  subscribeExternalCliState(
    listener: (conversationId: string, state: WorkspaceExternalCliState | null) => void
  ): () => void {
    this.externalCliStateListeners.add(listener)
    return () => {
      this.externalCliStateListeners.delete(listener)
    }
  }

  getExternalCliState(conversationId: string): WorkspaceExternalCliState | null {
    return this.cliRuntimeHost.getExternalCliState(conversationId)
  }

  async setExternalCliConfigOption(
    conversationId: string,
    configId: string,
    value: string | boolean
  ): Promise<WorkspaceExternalCliState> {
    return await this.cliRuntimeHost.setExternalCliConfigOption(conversationId, configId, value)
  }

  async setExternalCliMode(
    conversationId: string,
    modeId: string
  ): Promise<WorkspaceExternalCliState> {
    return await this.cliRuntimeHost.setExternalCliMode(conversationId, modeId)
  }

  async closeExternalCliSession(
    conversationId: string,
    kind?: CliRuntimeKind
  ): Promise<ClosedCliConversationSession | null> {
    return await this.cliRuntimeHost.closeConversationSession(conversationId, kind)
  }

  async handoffExternalCliToTerminal(
    request: ExternalCliHandoffRequest
  ): Promise<WorkspaceHandoffToTerminalResult> {
    return await this.externalCliHandoffService.handoffToTerminal(request)
  }

  async cancelPersistedRun(runId: string): Promise<boolean> {
    return await this.cancelPersistedRunTree(runId, new Set<string>())
  }

  private async cancelPersistedRunTree(runId: string, visited: Set<string>): Promise<boolean> {
    if (visited.has(runId)) return false
    visited.add(runId)
    this.revokeRunOrchestrationEndpoint(runId)
    let cancelledAdmittedRecovery = this.admittedRecoveryRunIds.has(runId)
    if (cancelledAdmittedRecovery) {
      this.cancelledRecoveryRunIds.add(runId)
    }
    const initialRun = await aiOrchestratorStore.getOrchestratorRun(runId)
    const workspace = this.workspaceAuthorities.get(runId)
    if (!initialRun) return false
    const descendants = (await this.listRuns({ limit: 200 })).filter(
      (candidate) => candidate.parentRunId === runId
    )
    await Promise.all(descendants.map((child) => this.cancelPersistedRunTree(child.id, visited)))
    if (this.cliRuntimeHost.cancel(runId) || this.runtimeHost.cancel(runId)) return true
    if (this.admittedRecoveryRunIds.has(runId)) {
      cancelledAdmittedRecovery = true
      this.cancelledRecoveryRunIds.add(runId)
    }
    return await this.withRunLifecycleLock(runId, async () => {
      if (this.cliRuntimeHost.cancel(runId) || this.runtimeHost.cancel(runId)) return true
      const run = await aiOrchestratorStore.getOrchestratorRun(runId)
      if (!run) return false
      if (run.status !== 'pending_approval' && run.status !== 'queued') {
        return (
          cancelledAdmittedRecovery &&
          (run.status === 'cancelled' || this.admittedRecoveryRunIds.has(runId))
        )
      }
      const now = Date.now()
      await this.withRunWriteLease(runId, async () => {
        await aiOrchestratorStore.updateOrchestratorRun(runId, {
          status: 'cancelled',
          error: AI_RUN_CANCELLED,
          metadata: projectPersistedRunMetadata(run.metadata),
          completedAt: now,
          updatedAt: now
        })
        await aiOrchestratorStore.appendOrchestratorEvent(
          runId,
          'run.cancelled',
          { reason: 'Cancelled by user' },
          'warn'
        )
      })
      this.clearVolatileRunState(runId)
      await workspace?.onRunResult?.({
        ...run,
        status: 'cancelled',
        completedAt: now,
        updatedAt: now
      })
      return true
    })
  }

  async listRuns(options?: AiOrchestratorRunListRequest): Promise<AiOrchestratorRunRecord[]> {
    return await aiOrchestratorStore.listOrchestratorRuns(options)
  }

  async getRun(runId: string): Promise<AiOrchestratorRunRecord | null> {
    return await aiOrchestratorStore.getOrchestratorRun(runId)
  }

  async listProfiles(): Promise<AiAgentProfile[]> {
    return await aiOrchestratorStore.listProfiles()
  }

  async saveProfile(profile: AiAgentProfile): Promise<AiAgentProfile> {
    return await aiOrchestratorStore.saveProfile(profile)
  }

  async previewImport(request?: AiImportPreviewRequest): Promise<AiImportScanResult> {
    return await aiCliImportService.preview(request)
  }

  async applyImport(request: AiImportApplyRequest): Promise<AiImportApplyResult> {
    return await aiCliImportService.apply(request)
  }

  async setImportedItemActive(
    request: AiImportedItemSetActiveRequest
  ): Promise<AiImportedConfigItem> {
    return await aiImportedConfigRuntime.setActive(request.itemId, request.active)
  }

  async cloneImportedItem(request: AiImportedItemCloneRequest): Promise<AiImportedConfigItem> {
    return await aiImportedConfigRuntime.clone(request.itemId, request.alias)
  }

  async deleteImportedItem(itemId: string): Promise<boolean> {
    return await aiImportedConfigRuntime.delete(itemId)
  }

  async listAutomations(): Promise<AiAutomationDefinition[]> {
    return await aiAutomationScheduler.list()
  }

  async saveAutomation(definition: AiAutomationDefinition): Promise<AiAutomationDefinition> {
    return await aiAutomationScheduler.save(definition)
  }

  async deleteAutomation(automationId: string): Promise<boolean> {
    return await aiAutomationScheduler.delete(automationId)
  }

  async runAutomation(request: AiAutomationRunNowRequest): Promise<AiAutomationRunRecord> {
    return await aiAutomationScheduler.runNow(
      request.automationId,
      request.approved ?? true,
      request.payload
    )
  }

  async approveAutomation(request: AiAutomationApproveRequest): Promise<AiAutomationRunRecord> {
    return await aiAutomationScheduler.approve(request.runId)
  }

  async getSnapshot(): Promise<AiOrchestratorSnapshot> {
    const [profiles, automations, recentRuns, importedItems] = await Promise.all([
      this.listProfiles(),
      this.listAutomations(),
      this.listRuns({ limit: 25 }),
      aiOrchestratorStore.listImportedItems()
    ])
    return {
      runtimeReady: this.isReady(),
      activeRunIds: recentRuns.filter((run) => run.status === 'running').map((run) => run.id),
      profiles,
      automations,
      recentRuns,
      importedItems
    }
  }

  async executeAgentCapability(
    payload: IntelligenceAgentPayload,
    options: IntelligenceInvokeOptions = {}
  ): Promise<IntelligenceInvokeResult<IntelligenceAgentResult>> {
    const startedAt = Date.now()
    const run = await this.execute(this.agentCapabilityRequest(payload, options))
    if (run.status !== 'completed') throw new Error(run.error || 'Pi agent execution failed')
    const output = run.output || ''
    const runtimeIdentity = this.resolveCapabilityRuntimeIdentity(run.profileId, run.id)
    return {
      result: {
        result: output,
        steps: [
          {
            thought: runtimeIdentity.thought,
            observation: output.slice(0, 500)
          }
        ],
        toolCalls: [],
        iterations: 1
      },
      usage: {
        promptTokens: run.usage?.promptTokens ?? 0,
        completionTokens: run.usage?.completionTokens ?? 0,
        totalTokens: run.usage?.totalTokens ?? 0
      },
      model: runtimeIdentity.model,
      latency: Date.now() - startedAt,
      traceId: run.id,
      provider: runtimeIdentity.provider
    }
  }

  private agentCapabilityRequest(
    payload: IntelligenceAgentPayload,
    options: IntelligenceInvokeOptions
  ): AiOrchestratorExecuteRequest {
    const pluginName = readPluginInvocation(options)
    const isPluginCaller =
      Boolean(pluginName) ||
      (typeof options.metadata?.caller === 'string' &&
        options.metadata.caller.trim().startsWith('plugin:'))
    let metadata = options.metadata ? { ...options.metadata } : {}
    delete metadata._pluginSystemShell
    if (isPluginCaller) {
      delete metadata.profileId
      delete metadata.workingDirectory
      delete metadata.approved
      delete metadata.approvalGranted
      delete metadata.approvedAt
      delete metadata.automationPolicy
      metadata.caller = pluginName ? `plugin:${pluginName}` : String(options.metadata?.caller)
      metadata = markMetadataPluginSystemShellGrant(metadata, hasPluginSystemShellGrant(options))
    }
    return {
      objective: payload.task,
      input: { task: payload.task },
      profileId:
        !isPluginCaller && typeof metadata.profileId === 'string' ? metadata.profileId : undefined,
      cwd:
        !isPluginCaller && typeof metadata.workingDirectory === 'string'
          ? metadata.workingDirectory
          : undefined,
      approved: !isPluginCaller && metadata.approved === true,
      allowedToolIds: Array.isArray(metadata.allowedToolIds)
        ? metadata.allowedToolIds.filter((item): item is string => typeof item === 'string')
        : undefined,
      sessionId: typeof metadata.sessionId === 'string' ? metadata.sessionId : undefined,
      metadata
    }
  }

  private notifyRunObserver(event: PiRuntimeRunEvent): void {
    const observer = this.runObservers.get(event.runId)
    if (!observer) return
    try {
      observer(event)
    } catch {
      // A caller's listener must never fail the run it is watching.
    }
  }

  /**
   * `stream('agent.run')`: the same run `executeAgentCapability` performs, reported as it happens.
   * Text, reasoning and tool calls arrive as the runtime executes them; `end` carries the settled
   * result. Aborting the signal - or closing the stream early - cancels the run.
   */
  async *streamAgentCapability(
    payload: IntelligenceAgentPayload,
    options: IntelligenceInvokeOptions & { signal?: AbortSignal } = {}
  ): AsyncGenerator<IntelligenceStreamEvent<IntelligenceAgentResult>> {
    const capabilityId = 'agent.run'
    const { signal } = options
    const startedAt = Date.now()
    const runId = createOrchestratorRunId()
    const mapper = createAgentRunStreamMapper(capabilityId, sanitizeToolOutputForRuntime)
    const queue: IntelligenceStreamEvent<IntelligenceAgentResult>[] = []
    let wake: (() => void) | undefined
    let settled = false
    const signalWake = (): void => {
      const resume = wake
      wake = undefined
      resume?.()
    }
    this.runObservers.set(runId, (event) => {
      queue.push(...mapper.map(event))
      signalWake()
    })
    const cancelRun = (): void => {
      if (!this.cancel(runId)) void this.cancelPersistedRun(runId).catch(() => undefined)
    }
    signal?.addEventListener('abort', cancelRun, { once: true })
    const execution = this.trackExecution(() =>
      this.executeWithAuthority(
        this.agentCapabilityRequest(payload, options),
        undefined,
        undefined,
        undefined,
        runId
      )
    )
    const settle = (): void => {
      settled = true
      signalWake()
    }
    void execution.then(settle, settle)

    try {
      yield { type: 'start', capabilityId, traceId: runId }
      while (true) {
        while (queue.length > 0) yield queue.shift()!
        if (settled) break
        await new Promise<void>((resolve) => {
          wake = resolve
          if (queue.length > 0 || settled) signalWake()
        })
      }
      const run = await execution
      if (run.status !== 'completed') throw new Error(run.error || 'Pi agent execution failed')
      const output = run.output || ''
      const runtimeIdentity = this.resolveCapabilityRuntimeIdentity(run.profileId, run.id)
      yield {
        type: 'end',
        capabilityId,
        traceId: run.id,
        result: mapper.result(output),
        content: output,
        usage: {
          promptTokens: run.usage?.promptTokens ?? 0,
          completionTokens: run.usage?.completionTokens ?? 0,
          totalTokens: run.usage?.totalTokens ?? 0
        },
        provider: runtimeIdentity.provider,
        model: runtimeIdentity.model,
        metadata: { latency: Date.now() - startedAt }
      }
    } finally {
      signal?.removeEventListener('abort', cancelRun)
      this.runObservers.delete(runId)
      if (!settled) cancelRun()
    }
  }

  async executeWorkflowRun(context: WorkflowExecutionContext): Promise<WorkflowRunRecord> {
    const startedAt = Date.now()
    const running: WorkflowRunRecord = {
      ...context.run,
      status: 'running',
      steps: context.workflow.steps.map((step) => ({
        workflowStepId: step.id,
        kind: step.kind,
        name: step.name,
        status: 'running',
        toolId: step.toolId,
        toolSource: step.toolSource,
        input: step.input ?? {},
        startedAt
      }))
    }
    await context.onUpdate(running)
    const metadata = context.metadata ? { ...context.metadata } : {}
    delete metadata._pluginSystemShell
    const run = await this.execute({
      objective: [
        `Execute workflow: ${context.workflow.name}`,
        context.workflow.description || '',
        `Steps: ${JSON.stringify(context.workflow.steps)}`
      ]
        .filter(Boolean)
        .join('\n\n'),
      input: context.inputs,
      profileId: typeof metadata.profileId === 'string' ? metadata.profileId : undefined,
      cwd: typeof metadata.workingDirectory === 'string' ? metadata.workingDirectory : undefined,
      approved: metadata.approved === true,
      allowedToolIds: [
        ...context.workflow.steps
          .map((step) => step.toolId)
          .filter((toolId): toolId is string => Boolean(toolId)),
        ...(context.workflow.steps.some((step) => step.kind === 'agent') ? ['agent.delegate'] : [])
      ],
      sessionId: context.sessionId,
      metadata: {
        ...metadata,
        workflowId: context.workflow.id,
        workflowRunId: context.run.id
      }
    })
    const completed = run.status === 'completed'
    const completedAt = Date.now()
    return {
      ...running,
      status: completed ? 'completed' : run.status === 'cancelled' ? 'cancelled' : 'failed',
      outputs: {
        result: run.output,
        orchestratorRunId: run.id,
        usage: run.usage
      },
      error: run.error,
      steps: running.steps.map((step, index) => ({
        ...step,
        status: completed ? 'completed' : 'failed',
        output: index === running.steps.length - 1 ? run.output : undefined,
        error: completed ? undefined : run.error,
        completedAt
      })),
      completedAt,
      metadata: {
        ...(running.metadata ?? {}),
        orchestratorRunId: run.id
      }
    }
  }

  async executeWorkflowCapability(
    payload: unknown,
    options: IntelligenceInvokeOptions = {}
  ): Promise<IntelligenceInvokeResult<PromptWorkflowExecution>> {
    const workflow = normalizeInlineWorkflow(payload)
    const startedAt = Date.now()
    const pluginName = readPluginInvocation(options)
    const isPluginCaller =
      Boolean(pluginName) ||
      (typeof options.metadata?.caller === 'string' &&
        options.metadata.caller.trim().startsWith('plugin:'))
    let workflowMetadata = options.metadata ? { ...options.metadata } : {}
    delete workflowMetadata._pluginSystemShell
    if (isPluginCaller) {
      delete workflowMetadata.profileId
      delete workflowMetadata.workingDirectory
      delete workflowMetadata.approved
      delete workflowMetadata.approvalGranted
      delete workflowMetadata.approvedAt
      delete workflowMetadata.automationPolicy
      workflowMetadata.caller = pluginName
        ? `plugin:${pluginName}`
        : String(options.metadata?.caller)
      workflowMetadata = markMetadataPluginSystemShellGrant(
        workflowMetadata,
        hasPluginSystemShellGrant(options)
      )
    }
    const run = await this.executeWorkflowRun({
      workflow,
      run: {
        id: `inline_${randomUUID()}`,
        workflowId: workflow.id,
        workflowName: workflow.name,
        status: 'pending',
        triggerType: 'manual',
        inputs: toRecord(toRecord(payload).inputs),
        steps: [],
        startedAt,
        metadata: workflowMetadata
      },
      inputs: toRecord(toRecord(payload).inputs),
      sessionId:
        typeof workflowMetadata.sessionId === 'string' ? workflowMetadata.sessionId : undefined,
      triggerType: 'manual',
      continueOnError: toRecord(payload).continueOnError === true,
      metadata: workflowMetadata,
      onUpdate: async () => undefined
    })
    const usage = toRecord(run.outputs?.usage)
    const orchestratorRunId =
      typeof run.outputs?.orchestratorRunId === 'string' ? run.outputs.orchestratorRunId : undefined
    const runtimeIdentity = this.resolveCapabilityRuntimeIdentity(
      typeof options.metadata?.profileId === 'string' ? options.metadata.profileId : undefined,
      orchestratorRunId
    )
    return {
      result: toPromptWorkflowExecution(run),
      usage: {
        promptTokens: typeof usage.promptTokens === 'number' ? usage.promptTokens : 0,
        completionTokens: typeof usage.completionTokens === 'number' ? usage.completionTokens : 0,
        totalTokens: typeof usage.totalTokens === 'number' ? usage.totalTokens : 0
      },
      model: runtimeIdentity.model,
      latency: Date.now() - startedAt,
      traceId: run.id,
      provider: runtimeIdentity.provider
    }
  }

  executeAgentTask(task: AgentTask): Promise<AgentResult> {
    return this.trackExecution(() => this.executeAgentTaskInternal(task))
  }

  private async executeAgentTaskInternal(task: AgentTask): Promise<AgentResult> {
    const taskId = task.id || randomUUID()
    const descriptor = agentManager.getAgent(task.agentId)
    if (!descriptor) {
      return this.agentError(taskId, task.agentId, `Agent ${task.agentId} not found`)
    }
    if (descriptor.enabled === false) {
      return this.agentError(taskId, task.agentId, `Agent ${task.agentId} is disabled`)
    }

    const metadata = task.context?.metadata ? { ...task.context.metadata } : {}
    delete metadata._pluginSystemShell
    const isPluginCaller =
      (typeof task.caller === 'string' && task.caller.trim().startsWith('plugin:')) ||
      (typeof metadata.caller === 'string' && metadata.caller.trim().startsWith('plugin:'))
    if (isPluginCaller) {
      delete metadata.profileId
      delete metadata.workingDirectory
      delete metadata.approved
      delete metadata.approvalGranted
      delete metadata.approvedAt
      delete metadata.automationPolicy
      metadata.caller =
        typeof task.caller === 'string' && task.caller.trim().startsWith('plugin:')
          ? task.caller.trim()
          : String(metadata.caller).trim()
    }
    if (this.agentTaskRunIds.has(taskId)) {
      return this.agentError(taskId, task.agentId, 'Agent task is already running')
    }
    const runId = createOrchestratorRunId()
    this.agentTaskRunIds.set(taskId, runId)
    try {
      const run = await this.executeWithAuthority(
        {
          objective: `${descriptor.description}\n\n${toObjective(task)}`,
          input: task.input,
          profileId:
            !isPluginCaller && typeof metadata.profileId === 'string'
              ? metadata.profileId
              : undefined,
          cwd: isPluginCaller ? undefined : task.context?.workingDirectory,
          timeoutMs: task.timeout || descriptor.config?.timeout,
          approved: !isPluginCaller && metadata.approved === true,
          allowedToolIds: descriptor.tools ? descriptor.tools.map((tool) => tool.toolId) : [],
          sessionId: task.context?.sessionId,
          metadata
        },
        undefined,
        undefined,
        undefined,
        runId
      )

      const duration = (run.completedAt ?? Date.now()) - (run.startedAt ?? run.createdAt)
      const usage: AgentUsage = {
        promptTokens: run.usage?.promptTokens ?? 0,
        completionTokens: run.usage?.completionTokens ?? 0,
        totalTokens: run.usage?.totalTokens ?? 0,
        toolCalls: 0,
        duration,
        cost: run.usage?.cost
      }
      const trace: AgentTraceStep[] = [
        {
          type: run.status === 'completed' ? 'output' : 'thought',
          timestamp: run.completedAt ?? Date.now(),
          content: run.output || run.error || run.status
        }
      ]
      return {
        success: run.status === 'completed',
        taskId,
        agentId: task.agentId,
        output: run.output,
        error: run.error,
        status:
          run.status === 'completed'
            ? AgentStatus.COMPLETED
            : run.status === 'cancelled'
              ? AgentStatus.CANCELLED
              : AgentStatus.FAILED,
        usage,
        trace,
        timestamp: Date.now()
      }
    } finally {
      if (this.agentTaskRunIds.get(taskId) === runId) this.agentTaskRunIds.delete(taskId)
    }
  }

  cancelAgentTask(taskId: string): boolean {
    const runId = this.agentTaskRunIds.get(taskId)
    return runId ? this.cancel(runId) : false
  }

  private registerImportedRuntimeTools(): void {
    if (!toolRegistry.hasTool('skill.read')) {
      toolRegistry.registerTool(
        {
          id: 'skill.read',
          name: 'Read Imported Skill',
          description:
            'Load one imported skill by its host-provided ID after selecting it from metadata.',
          category: 'intelligence',
          inputSchema: {
            type: 'object',
            properties: { skillId: { type: 'string' } },
            required: ['skillId']
          },
          permissions: []
        },
        async (input, context) => {
          const skillId =
            typeof toRecord(input).skillId === 'string' ? String(toRecord(input).skillId) : ''
          if (!skillId) throw new Error('skillId is required')
          return await aiImportedConfigRuntime.readSkill(
            skillId,
            context.workingDirectory || process.cwd()
          )
        }
      )
    }
    if (!toolRegistry.hasTool('mcp.listTools')) {
      toolRegistry.registerTool(
        {
          id: 'mcp.listTools',
          name: 'List MCP Tools',
          description: 'Lazily connect to one approved MCP profile and list its available tools.',
          category: 'intelligence',
          inputSchema: {
            type: 'object',
            properties: { profileId: { type: 'string' } },
            required: ['profileId']
          },
          permissions: []
        },
        async (input, context) => {
          const profileId =
            typeof toRecord(input).profileId === 'string' ? String(toRecord(input).profileId) : ''
          if (!profileId) throw new Error('profileId is required')
          return await aiImportedConfigRuntime.listMcpTools(
            profileId,
            context.workingDirectory || process.cwd()
          )
        }
      )
    }
    if (!toolRegistry.hasTool('mcp.call')) {
      toolRegistry.registerTool(
        {
          id: 'mcp.call',
          name: 'Call MCP Tool',
          description:
            'Call one tool on an approved MCP profile through the host-owned lazy MCP registry.',
          category: 'intelligence',
          inputSchema: {
            type: 'object',
            properties: {
              profileId: { type: 'string' },
              toolName: { type: 'string' },
              input: { type: 'object' }
            },
            required: ['profileId', 'toolName']
          },
          permissions: []
        },
        async (input, context) => {
          const payload = toRecord(input)
          const profileId = typeof payload.profileId === 'string' ? payload.profileId : ''
          const toolName = typeof payload.toolName === 'string' ? payload.toolName : ''
          if (!profileId || !toolName) throw new Error('profileId and toolName are required')
          return await aiImportedConfigRuntime.callMcpTool(
            profileId,
            toolName,
            payload.input,
            context.workingDirectory || process.cwd()
          )
        }
      )
    }
  }

  private registerDelegationTool(): void {
    if (toolRegistry.hasTool('agent.delegate')) return
    toolRegistry.registerTool(
      {
        id: 'agent.delegate',
        name: 'Delegate to Tuff Agents',
        description:
          'Submit one explicit dependency-aware child-agent plan. The host validates profiles, tools, budgets, approval, and concurrency before creating child runs.',
        category: 'intelligence',
        inputSchema: {
          type: 'object',
          properties: {
            maxConcurrency: { type: 'number' },
            nodes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  nodeId: { type: 'string' },
                  profileId: { type: 'string' },
                  objective: { type: 'string' },
                  dependsOn: { type: 'array', items: { type: 'string' } },
                  requestedTools: { type: 'array', items: { type: 'string' } },
                  requestedMcpServers: { type: 'array', items: { type: 'string' } },
                  budget: { type: 'object' }
                },
                required: ['nodeId', 'profileId', 'objective']
              }
            }
          },
          required: ['nodes']
        },
        permissions: []
      },
      async (input, context) => {
        const releaseWriteLease = this.acquireRunWriteLease(context.taskId)
        try {
          const parentRun = await aiOrchestratorStore.getOrchestratorRun(context.taskId)
          if (!parentRun) throw new Error(`Parent orchestrator run ${context.taskId} not found`)
          await this.restoreRunAuthority(parentRun)
          const plan = this.normalizeDelegationPlan(input, parentRun)
          await this.assertRemainingChildBudget(plan, parentRun)
          await aiOrchestratorStore.updateOrchestratorRun(parentRun.id, { delegationPlan: plan })
          await aiOrchestratorStore.appendOrchestratorEvent(
            parentRun.id,
            'delegation.plan.proposed',
            {
              planId: plan.planId,
              nodes: plan.nodes,
              maxConcurrency: plan.maxConcurrency
            }
          )

          const fingerprint = delegationApprovalFingerprint(plan)
          const policyViolation = this.delegationPolicyViolation(plan, parentRun)
          const hasApprovalGrant = this.hasApprovalGrant(parentRun, fingerprint)
          const approvalReason =
            policyViolation ??
            (hasApprovalGrant ? undefined : 'Interactive delegation plan requires user approval')
          if (approvalReason) {
            throw createApprovalRequiredError('delegation', fingerprint)
          }

          const approvedParentRun = hasApprovalGrant
            ? await this.consumeApprovalGrant(parentRun, fingerprint)
            : parentRun
          const executingPlan: AiDelegationPlan = {
            ...plan,
            status: 'executing',
            approvedAt: Date.now()
          }
          await aiOrchestratorStore.updateOrchestratorRun(parentRun.id, {
            delegationPlan: executingPlan
          })
          try {
            const execution = await this.executeDelegationPlan(executingPlan, approvedParentRun)
            if (execution.mode === 'async_dag') {
              await aiOrchestratorStore.updateOrchestratorRun(parentRun.id, {
                delegationPlan: { ...executingPlan, status: 'executing' }
              })
              await aiOrchestratorStore.appendOrchestratorEvent(
                parentRun.id,
                'delegation.plan.dispatched',
                {
                  planId: plan.planId,
                  taskIds: execution.results.map((result) => result.taskId ?? result.runId)
                }
              )
              return {
                planId: plan.planId,
                mode: 'async_dag',
                async: true,
                note: 'Delegation tasks were dispatched asynchronously to the Session Orchestration Task DAG. End this turn cleanly; the host will automatically wake you when all delegated tasks settle.',
                results: execution.results
              }
            }
            await aiOrchestratorStore.updateOrchestratorRun(parentRun.id, {
              delegationPlan: { ...executingPlan, status: 'completed' }
            })
            await aiOrchestratorStore.appendOrchestratorEvent(
              parentRun.id,
              'delegation.plan.completed',
              { planId: plan.planId, childRunIds: execution.results.map((result) => result.runId) }
            )
            return { planId: plan.planId, results: execution.results }
          } catch (error) {
            await aiOrchestratorStore.updateOrchestratorRun(parentRun.id, {
              delegationPlan: { ...executingPlan, status: 'failed' }
            })
            throw error
          }
        } finally {
          releaseWriteLease()
        }
      }
    )
  }

  private delegationPolicyViolation(
    plan: AiDelegationPlan,
    parentRun: AiOrchestratorRunRecord
  ): string | undefined {
    const policy = this.trustedAutomationPolicies.get(parentRun.id)
    if (!policy) return undefined
    const allowedProfiles = new Set(policy.allowedAgentProfileIds)
    const allowedTools = new Set(policy.allowedToolIds)
    const allowedMcpServers = new Set(policy.allowedMcpServerIds)
    const policyBudget = resolveExecutionBudget({
      objective: parentRun.objective,
      budget: policy.budget
    })
    if (plan.maxConcurrency > policyBudget.maxConcurrency) {
      return `Delegation concurrency exceeds automation policy maxConcurrency=${policyBudget.maxConcurrency}`
    }
    for (const node of plan.nodes) {
      if (!allowedProfiles.has(node.profileId))
        return `Agent profile ${node.profileId} is not preauthorized`
      const deniedTool = node.requestedTools.find((toolId) => !allowedTools.has(toolId))
      if (deniedTool) return `Tool ${deniedTool} is not preauthorized for delegation`
      if (
        node.budget.maxSteps > policyBudget.maxSteps ||
        exceedsToolCallCap(node.budget.maxToolCalls, policyBudget.maxToolCalls) ||
        node.budget.maxChildRuns > policyBudget.maxChildRuns ||
        node.budget.maxConcurrency > policyBudget.maxConcurrency ||
        (policyBudget.maxCost !== undefined &&
          (node.budget.maxCost === undefined || node.budget.maxCost > policyBudget.maxCost))
      ) {
        return `Delegation node ${node.nodeId} exceeds the automation policy budget`
      }
      const deniedMcp = node.requestedMcpServers.find(
        (serverId) => !allowedMcpServers.has(serverId)
      )
      if (deniedMcp) return `MCP server ${deniedMcp} is not preauthorized for delegation`
    }
    return undefined
  }

  private hasApprovalGrant(run: AiOrchestratorRunRecord, fingerprint: string): boolean {
    return run.metadata?.approvalGrantFingerprint === fingerprint
  }

  private async consumeApprovalGrant(
    run: AiOrchestratorRunRecord,
    fingerprint: string
  ): Promise<AiOrchestratorRunRecord> {
    if (!this.hasApprovalGrant(run, fingerprint)) {
      throw new Error('Approval grant does not match the requested operation')
    }
    const metadata = projectPersistedRunMetadata(run.metadata)
    delete metadata.approvalGrantFingerprint
    delete metadata.approvalGrantAt
    const updated = { ...run, metadata, updatedAt: Date.now() }
    await this.withRunWriteLease(run.id, async () => {
      await aiOrchestratorStore.updateOrchestratorRun(run.id, {
        metadata,
        updatedAt: updated.updatedAt
      })
      await aiOrchestratorStore.appendOrchestratorEvent(run.id, 'run.approval_grant_consumed', {
        approvalFingerprint: fingerprint
      })
    })
    return updated
  }

  private async assertRemainingChildBudget(
    plan: AiDelegationPlan,
    parentRun: AiOrchestratorRunRecord
  ): Promise<void> {
    const parentBudget = resolveExecutionBudget({
      objective: parentRun.objective,
      budget: toRecord(parentRun.metadata?.executionBudget) as Partial<AiExecutionBudget>
    })
    const policy = this.trustedAutomationPolicies.get(parentRun.id)
    const policyBudget = policy
      ? resolveExecutionBudget({ objective: parentRun.objective, budget: policy.budget })
      : parentBudget
    const maxChildRuns = Math.min(parentBudget.maxChildRuns, policyBudget.maxChildRuns)
    const existingChildren = (await this.listRuns({ limit: 200 })).filter(
      (run) => run.parentRunId === parentRun.id && run.status !== 'cancelled'
    ).length
    const remaining = Math.max(0, maxChildRuns - existingChildren)
    if (plan.nodes.length > remaining) {
      throw new Error(
        `Delegation plan exceeds maxChildRuns=${maxChildRuns} (remaining=${remaining}, existingChildren=${existingChildren})`
      )
    }
  }

  private childAutomationPolicy(
    parentRun: AiOrchestratorRunRecord,
    node: AiDelegationNode
  ): Record<string, unknown> {
    const parentPolicy = this.trustedAutomationPolicies.get(parentRun.id)
    const parentBudget = resolveExecutionBudget({
      objective: parentRun.objective,
      budget: toRecord(parentRun.metadata?.executionBudget) as Partial<AiExecutionBudget>
    })
    const policyBudget = parentPolicy
      ? resolveExecutionBudget({ objective: parentRun.objective, budget: parentPolicy.budget })
      : parentBudget
    return Object.freeze({
      version: parentPolicy?.version ?? 1,
      allowedToolIds: Object.freeze([...node.requestedTools]),
      allowedMcpServerIds: Object.freeze([...node.requestedMcpServers]),
      allowedAgentProfileIds: Object.freeze([node.profileId]),
      allowedPaths: Object.freeze(parentPolicy ? parentPolicy.allowedPaths : []),
      allowedNetworkTargets: Object.freeze(parentPolicy ? parentPolicy.allowedNetworkTargets : []),
      budget: Object.freeze({
        maxSteps: Math.min(node.budget.maxSteps, policyBudget.maxSteps),
        ...(() => {
          const caps = [
            node.budget.maxToolCalls,
            policyBudget.maxToolCalls ?? parentBudget.maxToolCalls
          ].filter((cap): cap is number => cap !== undefined)
          return caps.length > 0 ? { maxToolCalls: Math.min(...caps) } : {}
        })(),
        ...(node.budget.maxCost !== undefined && policyBudget.maxCost !== undefined
          ? { maxCost: Math.min(node.budget.maxCost, policyBudget.maxCost) }
          : node.budget.maxCost !== undefined
            ? { maxCost: node.budget.maxCost }
            : policyBudget.maxCost !== undefined
              ? { maxCost: policyBudget.maxCost }
              : {}),
        maxChildRuns: Math.min(node.budget.maxChildRuns, policyBudget.maxChildRuns),
        maxConcurrency: Math.min(node.budget.maxConcurrency, policyBudget.maxConcurrency)
      }),
      timeoutMs: parentPolicy && parentPolicy.timeoutMs > 0 ? parentPolicy.timeoutMs : 0,
      maxRunsPerWindow:
        parentPolicy && parentPolicy.maxRunsPerWindow > 0 ? parentPolicy.maxRunsPerWindow : 1,
      windowMs: parentPolicy && parentPolicy.windowMs > 0 ? parentPolicy.windowMs : 1
    })
  }

  private normalizeDelegationPlan(
    input: unknown,
    parentRun: AiOrchestratorRunRecord
  ): AiDelegationPlan {
    const payload = toRecord(input)
    const rawNodes = Array.isArray(payload.nodes) ? payload.nodes : []
    const parentBudget = resolveExecutionBudget({
      objective: parentRun.objective,
      budget: toRecord(parentRun.metadata?.executionBudget) as Partial<AiExecutionBudget>
    })
    if (rawNodes.length === 0) throw new Error('Delegation plan must contain at least one node')
    if (rawNodes.length > parentBudget.maxChildRuns) {
      throw new Error(`Delegation plan exceeds maxChildRuns=${parentBudget.maxChildRuns}`)
    }

    const parentAllowedTools = new Set(this.trustedAllowedToolIds.get(parentRun.id) ?? [])
    const nodes: AiDelegationNode[] = rawNodes.map((rawNode) => {
      const node = toRecord(rawNode)
      const nodeId = typeof node.nodeId === 'string' ? node.nodeId.trim() : ''
      const profileId = typeof node.profileId === 'string' ? node.profileId.trim() : ''
      const objective = typeof node.objective === 'string' ? node.objective.trim() : ''
      if (!nodeId || !profileId || !objective)
        throw new Error('Delegation nodeId, profileId, and objective are required')
      const requestedTools = Array.isArray(node.requestedTools)
        ? node.requestedTools.filter((value): value is string => typeof value === 'string')
        : []
      const outsideParentScope = requestedTools.filter((toolId) => !parentAllowedTools.has(toolId))
      if (outsideParentScope.length > 0) {
        throw new Error(`Delegation tools exceed parent scope: ${outsideParentScope.join(', ')}`)
      }
      const budget = resolveExecutionBudget({
        objective,
        budget: toRecord(node.budget) as Partial<AiExecutionBudget>
      })
      if (
        budget.maxSteps > parentBudget.maxSteps ||
        exceedsToolCallCap(budget.maxToolCalls, parentBudget.maxToolCalls) ||
        budget.maxChildRuns > parentBudget.maxChildRuns ||
        budget.maxConcurrency > parentBudget.maxConcurrency ||
        (parentBudget.maxCost !== undefined &&
          (budget.maxCost === undefined || budget.maxCost > parentBudget.maxCost))
      ) {
        throw new Error(`Delegation node ${nodeId} exceeds the parent execution budget`)
      }
      return {
        nodeId,
        profileId,
        objective,
        dependsOn: Array.isArray(node.dependsOn)
          ? node.dependsOn.filter((value): value is string => typeof value === 'string')
          : [],
        requestedTools,
        requestedMcpServers: Array.isArray(node.requestedMcpServers)
          ? node.requestedMcpServers.filter((value): value is string => typeof value === 'string')
          : [],
        budget
      }
    })
    const nodeIds = new Set(nodes.map((node) => node.nodeId))
    if (nodeIds.size !== nodes.length) throw new Error('Delegation node IDs must be unique')
    for (const node of nodes) {
      const unknownDependencies = node.dependsOn.filter((dependency) => !nodeIds.has(dependency))
      if (unknownDependencies.length > 0) {
        throw new Error(`Delegation node ${node.nodeId} has unknown dependencies`)
      }
      if (node.dependsOn.includes(node.nodeId))
        throw new Error(`Delegation node ${node.nodeId} cannot depend on itself`)
    }
    const unresolved = new Set(nodeIds)
    const resolved = new Set<string>()
    while (unresolved.size > 0) {
      const ready = nodes.filter(
        (node) => unresolved.has(node.nodeId) && node.dependsOn.every((id) => resolved.has(id))
      )
      if (ready.length === 0) throw new Error('Delegation plan contains a dependency cycle')
      for (const node of ready) {
        unresolved.delete(node.nodeId)
        resolved.add(node.nodeId)
      }
    }
    return {
      planId: randomUUID(),
      parentRunId: parentRun.id,
      nodes,
      maxConcurrency: Math.min(
        parentBudget.maxConcurrency,
        Math.max(1, Math.floor(Number(payload.maxConcurrency) || 1))
      ),
      status: 'pending_approval',
      createdAt: Date.now()
    }
  }

  private async executeDelegationPlan(
    plan: AiDelegationPlan,
    parentRun: AiOrchestratorRunRecord
  ): Promise<{
    mode: 'async_dag' | 'sync_legacy'
    results: AiOrchestrationDelegatedNodeResult[]
  }> {
    const bridge = this.orchestrationBridge
    const canBridgeToTaskDag =
      Boolean(bridge?.isEnabled() && bridge.delegatePlanAsync) &&
      !this.trustedAutomationPolicies.has(parentRun.id) &&
      plan.nodes.every(
        (node) =>
          node.profileId === DEFAULT_PROFILE_ID ||
          node.profileId === 'default-pi' ||
          resolveCliProfileKind(node.profileId) !== null
      )

    if (canBridgeToTaskDag && bridge?.delegatePlanAsync) {
      for (const node of plan.nodes) {
        const profile = await aiOrchestratorStore.getProfile(node.profileId)
        if (!profile || !profile.enabled) {
          throw new Error(`Delegation profile ${node.profileId} is unavailable`)
        }
        const disallowedTools = node.requestedTools.filter(
          (toolId) => !profile.allowedToolIds.includes(toolId)
        )
        if (disallowedTools.length > 0) {
          throw new Error(`Delegation profile ${node.profileId} disallows requested tools`)
        }
      }
      const authority = this.orchestrationAuthorities.get(parentRun.id)
      const permissionCeiling: SessionPermissionLevel =
        authority?.permissionCeiling ??
        (toolGatewayModule.getGatewayState().mode === 'full' ? 'full' : 'review')
      const delegated = await bridge.delegatePlanAsync({
        parentRun,
        plan,
        permissionCeiling
      })
      if (delegated) {
        return { mode: 'async_dag', results: delegated }
      }
    }

    const pending = new Map(plan.nodes.map((node) => [node.nodeId, node]))
    const completedOutputs = new Map<
      string,
      { nodeId: string; runId: string; output: string; summary: string }
    >()
    const results: AiOrchestrationDelegatedNodeResult[] = []
    while (pending.size > 0) {
      const ready = Array.from(pending.values())
        .filter((node) => node.dependsOn.every((dependency) => completedOutputs.has(dependency)))
        .slice(0, plan.maxConcurrency)
      if (ready.length === 0) throw new Error('Delegation plan cannot make progress')
      const batch = await Promise.all(
        ready.map(async (node) => {
          const profile = await aiOrchestratorStore.getProfile(node.profileId)
          if (!profile || !profile.enabled)
            throw new Error(`Delegation profile ${node.profileId} is unavailable`)
          const disallowedTools = node.requestedTools.filter(
            (toolId) => !profile.allowedToolIds.includes(toolId)
          )
          if (disallowedTools.length > 0) {
            throw new Error(`Delegation profile ${node.profileId} disallows requested tools`)
          }
          const childPolicy = normalizeAutomationPolicy(
            { profileId: node.profileId, cwd: parentRun.cwd },
            this.childAutomationPolicy(parentRun, node) as Partial<AiAutomationPolicy>
          )
          const upstreamDependencies = node.dependsOn
            .map((dependencyId) => completedOutputs.get(dependencyId))
            .filter(
              (
                entry
              ): entry is { nodeId: string; runId: string; output: string; summary: string } =>
                Boolean(entry)
            )
          const childObjective = buildDelegationNodeObjective(node.objective, upstreamDependencies)
          const child = await this.executeWithAuthority(
            {
              objective: childObjective,
              ...(upstreamDependencies.length > 0
                ? {
                    input: {
                      upstreamDependencies: upstreamDependencies.map((entry) => ({
                        nodeId: entry.nodeId,
                        runId: entry.runId,
                        summary: entry.summary,
                        output: entry.output
                      }))
                    }
                  }
                : {}),
              profileId: node.profileId,
              cwd: parentRun.cwd,
              approved: false,
              allowedToolIds: node.requestedTools,
              parentRunId: parentRun.id,
              budget: node.budget
            },
            undefined,
            childPolicy
          )
          if (child.status !== 'completed')
            throw new Error(child.error || `Delegation node ${node.nodeId} failed`)
          return { nodeId: node.nodeId, runId: child.id, output: child.output ?? '' }
        })
      )
      for (const result of batch) {
        pending.delete(result.nodeId)
        completedOutputs.set(result.nodeId, {
          nodeId: result.nodeId,
          runId: result.runId,
          output: result.output,
          summary: summarizeDelegationOutput(result.output)
        })
        results.push(result)
      }
    }
    return { mode: 'sync_legacy', results }
  }

  private agentError(taskId: string, agentId: string, error: string): AgentResult {
    return {
      success: false,
      taskId,
      agentId,
      error,
      status: AgentStatus.FAILED,
      timestamp: Date.now()
    }
  }
}

export const aiCliOrchestrator = new AiCliOrchestrator()
