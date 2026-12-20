import type {
  AcpClientCapabilities,
  AcpConfigOption,
  AcpHttpMcpSupportStatus,
  AcpMcpServerConfig,
  AcpPermissionOption,
  AcpPermissionRequestParams,
  AcpPermissionRequestResult,
  AcpPromptContent,
  AcpSessionModeState,
  ClaudePermissionMode,
  CliPermissionDecision,
  CliPermissionRequest,
  CliPermissionRiskKind,
  CliRuntimeClient,
  CliRuntimeKind,
  CliRuntimePermissionMode,
  CliRuntimeProtocol,
  CliRuntimeSession,
  CliRuntimeSteerOptions,
  CliRuntimeStreamEvent
} from '@talex-touch/tuff-intelligence'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import type { WorkspaceExternalCliState } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { DefaultHerdrAcpCapabilityBridge } from '../../herdr-core/acp-capability-bridge'
import type { NativeSessionLeaseRegistry } from '../../local-ai-cli/native-session-lease'
import type { PiWorkspaceAuthority } from '../pi-agent-runtime-host'
import type {
  PiRuntimeRunEvent,
  PiRuntimeRunRecord,
  PiRuntimeStartPayload,
  PiRuntimeUsage
} from '../pi-agent-runtime-protocol'
import type {
  GitWorktreeManager,
  ReleaseWorktreeOptions,
  ReleaseWorktreeResult,
  WorktreeDiffResult,
  WorktreeLease
} from '../worktree'

export type {
  AcpClientCapabilities,
  AcpConfigOption,
  AcpHttpMcpSupportStatus,
  AcpMcpServerConfig,
  AcpPermissionOption,
  AcpPermissionRequestParams,
  AcpPermissionRequestResult,
  AcpPromptContent,
  AcpSessionModeState,
  ClaudePermissionMode,
  CliPermissionDecision,
  CliPermissionRequest,
  CliPermissionRiskKind,
  CliRuntimeClient,
  CliRuntimeKind,
  CliRuntimePermissionMode,
  CliRuntimeProtocol,
  CliRuntimeSession,
  CliRuntimeSteerOptions,
  CliRuntimeStreamEvent,
  ReleaseWorktreeOptions,
  ReleaseWorktreeResult,
  WorktreeDiffResult,
  WorktreeLease
}

export type CliCapabilityReadinessStage = 'binary_found' | 'handshake_ok' | 'http_mcp_ready'

export interface LiveCliProtocolCapabilitySnapshot {
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  readinessStage: CliCapabilityReadinessStage
  supportsSteering?: boolean
  supportsHttpMcp?: boolean
  httpMcpStatus: AcpHttpMcpSupportStatus
  models: string[]
}

export interface LiveCliKindCapabilitySnapshot {
  protocol?: CliRuntimeProtocol
  readinessStage?: CliCapabilityReadinessStage
  supportsSteering?: boolean
  supportsHttpMcp?: boolean
  httpMcpStatus?: AcpHttpMcpSupportStatus
  models: string[]
  byProtocol?: Partial<Record<CliRuntimeProtocol, LiveCliProtocolCapabilitySnapshot>>
}

/** Valid Claude CLI `--permission-mode` values aligned with `@protocol`'s `ClaudeStreamClient`. */
export type ValidClaudePermissionMode = ClaudePermissionMode | 'auto'

export interface CliAvailableCommand {
  name: string
  description?: string
  input?: { hint?: string }
  inputHint?: string
}

export interface CliPlanEntry {
  content: string
  priority?: 'high' | 'medium' | 'low' | (string & {})
  status?: 'pending' | 'in_progress' | 'completed' | (string & {})
}

export type ExtendedCliRuntimeStreamEvent =
  | CliRuntimeStreamEvent
  | { type: 'config_option_update'; configOptions: AcpConfigOption[]; raw?: unknown }
  | {
      type: 'current_mode_update'
      currentModeId: string
      modes?: AcpSessionModeState
      raw?: unknown
    }
  | { type: 'available_commands_update'; availableCommands: CliAvailableCommand[]; raw?: unknown }
  | { type: 'plan'; entries: CliPlanEntry[]; raw?: unknown }

export interface ExtendedCliRuntimeSession extends CliRuntimeSession {
  readonly nativeSessionId?: string
  readonly supportsSteering?: boolean
  steer?: (content: string | AcpPromptContent[], options?: CliRuntimeSteerOptions) => Promise<void>
  getConfigOptions?: () => AcpConfigOption[]
  getModes?: () => AcpSessionModeState | undefined
  getAvailableCommands?: () => CliAvailableCommand[]
  setConfigOption?: (configId: string, value: string | boolean) => Promise<AcpConfigOption[]>
  setMode?: (modeId: string) => Promise<void>
  setModel?: (model: string) => Promise<void>
}

export interface ExtendedCliRuntimeClient extends CliRuntimeClient {
  readonly agentCapabilities?: {
    loadSession?: boolean
    [key: string]: unknown
  }
  loadSession?: (
    sessionIdOrOptions:
      | string
      | {
          sessionId: string
          cwd: string
          mcpServers?: AcpMcpServerConfig[]
          model?: string
          reasoningEffort?: string
          _meta?: Record<string, unknown>
        },
    cwd?: string,
    mcpServers?: AcpMcpServerConfig[]
  ) => Promise<CliRuntimeSession>
}

export interface CliPermissionDecisionWithOption extends CliPermissionDecision {
  selectedOptionId?: string
}

export interface CliNativeSessionRecord {
  conversationId: string
  provider: LocalAiCliProviderId
  projectRoot: string
  nativeSessionId: string
  syncedThroughMessageSeq?: number | null
}

export interface CliNativeSessionStore {
  getForConversation: (
    conversationId: string,
    provider: LocalAiCliProviderId
  ) => Promise<CliNativeSessionRecord | null>
  upsertForConversation: (input: {
    conversationId: string
    projectId: string | null
    provider: LocalAiCliProviderId
    projectRoot: string
    nativeSessionId: string
    prompt: string
    syncedThroughMessageSeq?: number | null
  }) => Promise<void>
}

export interface CliAuditRecord {
  runId: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  provider: string
  model: string
  caller: string
  usage: PiRuntimeUsage
  latencyMs: number
  success: boolean
  errorCode?: string
}

export interface ClosedCliConversationSession {
  conversationId: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  cwd: string
  nativeSessionId?: string
}

export interface CliDriverResolution {
  readonly kind: CliRuntimeKind
  readonly protocol: CliRuntimeProtocol
  readonly executablePath: string
  readonly args?: readonly string[]
  readonly adapterName: string
}

export interface CliDriverCandidateSpec {
  readonly protocol: CliRuntimeProtocol
  readonly resolveExecutable: () => Promise<string | null>
  readonly resolveArgs?: () => readonly string[]
  readonly adapterName: string
}

export interface CliDriverDescriptor {
  readonly kind: CliRuntimeKind
  readonly displayName: string
  readonly profileId: string
  readonly providerId: string
  readonly capabilityProvider: string
  readonly notFoundCode: string
  readonly notFoundMessage: string
  readonly defaultModelByProtocol: Readonly<Partial<Record<CliRuntimeProtocol, string>>>
  readonly fallbackModelLabel: string
  readonly candidates: readonly CliDriverCandidateSpec[]
}

export interface CliWorktreeRequestOptions {
  enabled?: boolean
  baseRef?: string
  branchPrefix?: string
  detached?: boolean
  cleanupOnComplete?: boolean
  forceCleanup?: boolean
}

/**
 * Host-internal execution options owned by Main (`AiCliOrchestrator`).
 * Never parsed from untrusted renderer/plugin `request.metadata`.
 */
export interface CliExecuteRuntimeOptions {
  reattachWorktreeId?: string
  resumedFromInterruption?: boolean
  /** When true, bypass warm pooled & persisted native CLI sessions and start a fresh context. */
  freshContext?: boolean
}

export interface CliPermissionRequestContext {
  runId: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  payload: PiRuntimeStartPayload
  workspace?: PiWorkspaceAuthority
  signal: AbortSignal
}

export interface CliAgentRuntimeHostOptions {
  onEvent?: (event: PiRuntimeRunEvent) => void | Promise<void>
  onRecord?: (runId: string, record: PiRuntimeRunRecord) => void | Promise<void>
  onWorktreeBound?: (runId: string, lease: WorktreeLease) => void | Promise<void>
  onExternalCliStateChanged?: (
    conversationId: string,
    state: WorkspaceExternalCliState | null
  ) => void
  onAuditRecord?: (record: CliAuditRecord) => void | Promise<void>
  resolveMcpServers?: (
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority
  ) => AcpMcpServerConfig[] | Promise<AcpMcpServerConfig[]>
  onPermissionRequest?: (
    request: CliPermissionRequest,
    context: CliPermissionRequestContext
  ) => CliPermissionDecisionWithOption | Promise<CliPermissionDecisionWithOption>
  resolveHerdrCapabilityBridge?: (
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority,
    effectiveCwd?: string
  ) => DefaultHerdrAcpCapabilityBridge | null | Promise<DefaultHerdrAcpCapabilityBridge | null>
  resolveClaudePermissionMode?: (
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority
  ) => ValidClaudePermissionMode | undefined | Promise<ValidClaudePermissionMode | undefined>
  resolveCodexPermissionMode?: (
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority
  ) => CliRuntimePermissionMode | undefined | Promise<CliRuntimePermissionMode | undefined>
  onSessionEvicted?: (
    conversationId: string,
    kind: CliRuntimeKind,
    reason: string,
    info?: { mcpFingerprint?: string }
  ) => void
  maxPersistentCodexClients?: number
  sessionStore?: CliNativeSessionStore | null
  sessionIdleTtlMs?: number
  leaseRegistry?: NativeSessionLeaseRegistry
  sanitizeToolOutput?: (value: unknown) => unknown
  worktreeManager?: GitWorktreeManager
  resolveDriver?: (kind: CliRuntimeKind) => Promise<CliDriverResolution>
  /** Active in-memory secret tokens for redact-before-truncate Portable/Delta Handoff scrubbing. */
  collectDynamicSecrets?: () => readonly string[]
  /** Injectable git state collector for Portable/Delta Handoff (defaults to read-only `git` probe). */
  collectGitStateDigest?: (cwd: string) => Promise<string | null>
}
